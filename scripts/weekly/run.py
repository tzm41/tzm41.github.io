"""Main orchestrator for the Weekly Briefing pipeline."""

from __future__ import annotations

import argparse
import asyncio
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx

from ..common.entity_store import finalize_edition_entities
from .config import ARCHIVE_DIR, DATA_DIR, INDEX_PATH, LATEST_PATH, MAX_ARCHIVE_WEEKS
from .fetchers import (
    fetch_all_weekly_sources,
    load_recent_daily_pulse,
)
from .memory import (
    filter_raw_candidates,
    format_memory_headlines,
    load_recent_weekly_memory,
    record_shown_weekly,
)
from .schema import EntityIdentity, WeeklyBriefing, WeeklySourceHealth, WeeklySynthesis


def _format_week_label(target_date: str) -> str:
    """Format a human-readable 7-day range like 'Nov 20 – Nov 26, 2026'."""
    end_dt = datetime.strptime(target_date, "%Y-%m-%d")
    start_dt = end_dt - timedelta(days=6)
    if start_dt.year != end_dt.year:
        return f"{start_dt.strftime('%b %-d, %Y')} – {end_dt.strftime('%b %-d, %Y')}"
    if start_dt.month == end_dt.month:
        return f"{start_dt.strftime('%b %-d')} – {end_dt.strftime('%-d, %Y')}"
    return f"{start_dt.strftime('%b %-d')} – {end_dt.strftime('%b %-d, %Y')}"


def _prune_archive() -> None:
    if not ARCHIVE_DIR.exists():
        return
    files = sorted(ARCHIVE_DIR.glob("*.json"), reverse=True)
    for stale in files[MAX_ARCHIVE_WEEKS:]:
        try:
            stale.unlink()
        except OSError:
            pass


def rebuild_index() -> dict[str, Any]:
    """Rebuild weekly/data/index.json from the archive directory."""
    ARCHIVE_DIR.mkdir(parents=True, exist_ok=True)
    archive_files = sorted(ARCHIVE_DIR.glob("*.json"), reverse=True)
    dates = [p.stem for p in archive_files]

    editions: list[dict[str, Any]] = []
    for path in archive_files:
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            editions.append(
                {
                    "date": data.get("date", path.stem),
                    "week_label": data.get("week_label", _format_week_label(path.stem)),
                    "theme_title": data.get("theme_title", ""),
                }
            )
        except Exception:
            continue

    payload = {
        "updated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "latest_date": dates[0] if dates else None,
        "archive_ttl_days": MAX_ARCHIVE_WEEKS * 7,
        "max_archive_weeks": MAX_ARCHIVE_WEEKS,
        "dates": dates,
        "editions": editions,
    }
    INDEX_PATH.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    return payload


def _write_weekly_files(briefing: WeeklyBriefing) -> Path:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    ARCHIVE_DIR.mkdir(parents=True, exist_ok=True)

    serialized = briefing.model_dump_json(indent=2) + "\n"
    archive_file = ARCHIVE_DIR / f"{briefing.date}.json"
    archive_file.write_text(serialized, encoding="utf-8")
    LATEST_PATH.write_text(serialized, encoding="utf-8")

    _prune_archive()
    record_shown_weekly(briefing.model_dump())
    rebuild_index()
    try:
        from ..common.og_preview import generate_weekly_og
        generate_weekly_og(briefing.model_dump())
    except Exception as exc:
        print(f"[weekly] OG preview update skipped: {exc}")
    rel = archive_file.relative_to(Path.cwd()) if archive_file.is_relative_to(Path.cwd()) else archive_file
    print(f"[weekly] Wrote {rel}")
    return archive_file


def _build_synthesis_instructions(target_date: str, week_label: str) -> str:
    return (
        f"You are editing the Sunday Weekly Briefing for {week_label} (edition date {target_date}). "
        "Unlike the Daily Briefing, this publication prioritizes enduring intellectual curiosity: "
        "scientific breakthroughs, mathematical & natural discoveries, visual arts, architecture, literature, "
        "music, cultural essays, archaeology, and deep historical context. Avoid stocks, geopolitics, and "
        "partisan politics.\n\n"
        "Editorial rules:\n"
        "1. Ground EVERY item in science, culture, history, and long_reads strictly in the fetched articles in this bundle. "
        "Copy source URLs verbatim—never fabricate URLs or sources.\n"
        "2. Avoid repeating any story, place, dish, or quote listed in recently_shown_3_editions (items featured in the last 3 weekly editions).\n"
        "3. Use **double asterisks** around the single most illuminating takeaway/finding in each bullet or summary, "
        "and *single asterisks* around human names (scientists, artists, historians, authors, leaders) and named creative/titled works (books, films, games, albums, artworks, missions), giving every distinct italic mention one top-level `entities` entry {mention, type: person|work, canonical_name, wiki_title}. "
        "For every item in 'digest', cover 1-3 same-category stories in 'text' and populate the required 'points' array as an exact 1-to-1 breakdown of 'text' — strictly ONE story per `{text, category, sentiment}` object, never combining two stories into one point and never adding extra stories absent from 'text'.\n"
        "4. Populate 'this_week_in_history' with 4 genuine, well-verified historical, scientific, or artistic anniversaries "
        f"that occurred during the calendar dates covered by {week_label}.\n"
        "5. Populate 'around_the_world' with 12-14 geographically well-spaced entries across all continents: "
        "4-5 surprising geological fun facts (kind='geology'), 4 iconic regional dishes/culinary traditions (kind='cuisine'), "
        "and 4 notable art or music pieces/traditions (kind='art' — iconic paintings, sculptures, architecture, compositions, or regional musical genres), "
        "each with accurate decimal lat/lon coordinates, ISO 2-letter country_code, exact English wiki_title, and no places/dishes/works listed in recently_shown_3_editions.\n"
        "6. Populate 'featured_quote' with a real, accurately attributed quote from a scientist, artist, historian, or writer "
        "that resonates with this week's theme_title.\n"
        "7. Output raw JSON conforming strictly to synthesis_schema."
    )


async def fetch_only(out_path_str: str, date_str: str | None = None) -> None:
    now_utc = datetime.now(timezone.utc)
    target_date = date_str or now_utc.strftime("%Y-%m-%d")
    generated_at = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")
    week_label = _format_week_label(target_date)

    print(f"[weekly] Fetching Weekly Briefing sources for {target_date} ({week_label})...")
    fetched = await fetch_all_weekly_sources()
    daily_pulse = load_recent_daily_pulse(target_date, days=7)
    memory_3ed = load_recent_weekly_memory(target_date, include_same_date=False)

    raw_science = filter_raw_candidates(fetched["science"], memory_3ed, label="science", min_keep=6)
    raw_culture = filter_raw_candidates(fetched["culture"], memory_3ed, label="culture", min_keep=6)
    raw_history = filter_raw_candidates(fetched["history"], memory_3ed, label="history", min_keep=5)
    raw_long_reads = filter_raw_candidates(fetched["long_reads"], memory_3ed, label="long_reads", min_keep=6)
    recent_3ed_lines = format_memory_headlines(memory_3ed, limit=100, include_section=True)

    health = fetched["source_health"]
    print(
        f"[weekly] Fetch complete — science={len(raw_science)} ({health['science']}), "
        f"culture={len(raw_culture)} ({health['culture']}), "
        f"history={len(raw_history)} ({health['history']}), "
        f"long_reads={len(raw_long_reads)} ({health['long_reads']}), "
        f"daily_pulse_days={len(daily_pulse)}, memory_items={len(memory_3ed)}"
    )

    bundle = {
        "date": target_date,
        "week_label": week_label,
        "generated_at": generated_at,
        "source_health": health,
        "raw_science": raw_science,
        "raw_culture": raw_culture,
        "raw_history": raw_history,
        "raw_long_reads": raw_long_reads,
        "daily_pulse_7d": daily_pulse,
        "recently_shown_3_editions": recent_3ed_lines,
        "instructions": _build_synthesis_instructions(target_date, week_label),
        "synthesis_schema": WeeklySynthesis.model_json_schema(),
    }

    out_path = Path(out_path_str)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(bundle, indent=2) + "\n", encoding="utf-8")
    print(f"[weekly] Wrote raw bundle to {out_path}")


WIKI_SUMMARY_URL = "https://en.wikipedia.org/api/rest_v1/page/summary/{title}"
WIKI_THUMB_SIZE_RE = re.compile(r"/(\d+)px-")


async def _fetch_wiki_thumbnail(client: httpx.AsyncClient, wiki_title: str) -> str:
    title = str(wiki_title or "").strip().replace(" ", "_")
    if not title:
        return ""
    try:
        resp = await client.get(WIKI_SUMMARY_URL.format(title=quote(title, safe="()_'-")))
        if resp.status_code != 200:
            return ""
        data = resp.json()
        thumb = ((data.get("thumbnail") or {}).get("source") or "").split("?")[0].strip()
        if not thumb or not thumb.startswith("https://"):
            return ""
        # Skip SVG/icon placeholders (e.g. map pins or coats of arms)
        if ".svg" in thumb.lower():
            return ""
        # Upgrade to Wikimedia's standard 960px (or 500px) thumbnail bucket for crisp Retina & share cards
        orig_w = int((data.get("originalimage") or {}).get("width") or 0)
        if WIKI_THUMB_SIZE_RE.search(thumb):
            for target_w in (960, 500):
                if orig_w and orig_w < target_w:
                    continue
                candidate = WIKI_THUMB_SIZE_RE.sub(f"/{target_w}px-", thumb, count=1)
                if candidate == thumb:
                    break
                head = await client.head(candidate)
                if head.status_code == 200:
                    return candidate
        return thumb
    except Exception:
        return ""


async def _enrich_around_the_world_images_async(items: list[Any]) -> int:
    targets = [it for it in items if not getattr(it, "image_url", "") and getattr(it, "wiki_title", "")]
    if not targets:
        return 0
    headers = {"User-Agent": "ColinTanWeeklyBriefing/1.0 (https://colintan.dev/weekly/)"}
    async with httpx.AsyncClient(headers=headers, timeout=12.0, follow_redirects=True) as client:
        urls = await asyncio.gather(*[_fetch_wiki_thumbnail(client, it.wiki_title) for it in targets])
    enriched = 0
    for it, url in zip(targets, urls):
        if url:
            it.image_url = url
            enriched += 1
    return enriched


def enrich_around_the_world_images(items: list[Any]) -> int:
    """Populate `image_url` on Around the World items from Wikipedia REST summary thumbnails."""
    if not items:
        return 0
    return asyncio.run(_enrich_around_the_world_images_async(items))


def apply_synthesis(raw_path_str: str, synthesis_path_str: str, dry_run: bool = False) -> WeeklyBriefing:
    raw_bundle = json.loads(Path(raw_path_str).read_text(encoding="utf-8"))
    synth_raw = json.loads(Path(synthesis_path_str).read_text(encoding="utf-8"))
    synthesis = WeeklySynthesis.model_validate(synth_raw)

    health = WeeklySourceHealth.model_validate(raw_bundle.get("source_health", {}))
    briefing = WeeklyBriefing(
        date=raw_bundle["date"],
        week_label=raw_bundle.get("week_label") or _format_week_label(raw_bundle["date"]),
        generated_at=raw_bundle["generated_at"],
        theme_title=synthesis.theme_title,
        digest=synthesis.digest,
        featured_quote=synthesis.featured_quote,
        science=synthesis.science,
        culture=synthesis.culture,
        history=synthesis.history,
        this_week_in_history=synthesis.this_week_in_history,
        around_the_world=synthesis.around_the_world,
        long_reads=synthesis.long_reads,
        source_health=health,
        entities=synthesis.entities,
    )
    enriched = enrich_around_the_world_images(briefing.around_the_world)
    if enriched:
        print(f"[weekly] Enriched {enriched}/{len(briefing.around_the_world)} Around the World thumbnails.")
    finalize_edition_entities(briefing, EntityIdentity, label=f"weekly {briefing.date}")

    if dry_run:
        print(briefing.model_dump_json(indent=2))
    else:
        _write_weekly_files(briefing)
    return briefing


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate the Weekly Briefing JSON artifacts.")
    parser.add_argument("--date", help="Override edition date (YYYY-MM-DD, defaults to UTC today)")
    parser.add_argument("--dry-run", action="store_true", help="Print JSON output without writing files")
    parser.add_argument("--rebuild-index", action="store_true", help="Only rebuild weekly/data/index.json")
    parser.add_argument(
        "--fetch-only",
        metavar="RAW_JSON_PATH",
        help="Fetch live cultural/scientific/historical feeds and write raw bundle to RAW_JSON_PATH.",
    )
    parser.add_argument(
        "--apply-synthesis",
        nargs=2,
        metavar=("RAW_JSON_PATH", "SYNTHESIS_JSON_PATH"),
        help="Validate WeeklySynthesis JSON and write weekly/data/latest.json + archive + index.",
    )
    args = parser.parse_args()

    if args.rebuild_index:
        idx = rebuild_index()
        print(f"[weekly] Rebuilt index with {len(idx['dates'])} editions.")
        return

    if args.fetch_only:
        asyncio.run(fetch_only(args.fetch_only, date_str=args.date))
        return

    if args.apply_synthesis:
        apply_synthesis(args.apply_synthesis[0], args.apply_synthesis[1], dry_run=args.dry_run)
        return

    parser.error("Specify --fetch-only, --apply-synthesis, or --rebuild-index.")


if __name__ == "__main__":
    main()
