"""Sync Genshin Impact reference datasets, gi.nanoka.cc metadata, and WebP icons.

Upstream sources:
  - https://github.com/MadeBaruna/paimon-moe (MIT License)
      Characters, weapons, banners, achievements (EN + Simplified Chinese), and weapon/UI PNG icons.
  - https://static.nanoka.cc/manifest.json -> gi/<live>/{character,weapon}.json & assets/gi/*.webp (gi.nanoka.cc)
      Numeric `nanokaId` out-links (Aether 10000005-* for Traveler variants),
      character `birthday` ([month, day], omitted for player-chosen Travelers), and
      native 256x256 character portrait avatars (with paimon-moe PNG fallback).

Cache directories (gitignored):
  - scripts/genshin/.cache/paimon-moe    Sparse shallow clone
  - scripts/genshin/.cache/nanoka-icons  Cached 256x256 Nanoka WebP character avatars

Outputs:
  - genshin/data/catalog.json         Compact characters + weapons catalog (EN/ZH names, stats, nanokaId, birthday) + metadata
  - genshin/data/banners.json         Banner history (characters, weapons, chronicled, standard, beginners, dual)
  - genshin/data/achievements.json    Achievement database (en.json) matching Paimon.moe IDs 1:1
  - genshin/data/achievements.zh.json Achievement database (zh.json) matching Paimon.moe IDs 1:1
  - genshin/img/characters/*.webp     Crisp 256x256 WebP character portraits (from Nanoka, paimon-moe fallback)
  - genshin/img/weapons/*.webp        Compressed 96x96 WebP weapon icons
  - genshin/img/elements/*.webp       Compressed 64x64 WebP element icons
  - genshin/img/weapon-types/*.webp   Compressed 64x64 WebP weapon-type icons
  - genshin/img/primogem.webp         Compressed 64x64 WebP primogem icon
  - genshin/img/intertwined_fate.webp Compressed 64x64 WebP fate icon

Usage:
  python3 -m scripts.genshin.sync_paimon_data
  python3 -m scripts.genshin.sync_paimon_data --no-fetch   # Offline rebuild using cached clone, icons & catalog metadata
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[2]
CACHE_DIR = REPO_ROOT / "scripts" / "genshin" / ".cache" / "paimon-moe"
NANOKA_ICON_CACHE_DIR = REPO_ROOT / "scripts" / "genshin" / ".cache" / "nanoka-icons"
OUT_DATA_DIR = REPO_ROOT / "genshin" / "data"
OUT_IMG_DIR = REPO_ROOT / "genshin" / "img"

UPSTREAM_REPO = "MadeBaruna/paimon-moe"
UPSTREAM_URL = f"https://github.com/{UPSTREAM_REPO}.git"

SPARSE_PATHS = [
    "/LICENSE",
    "/src/data/achievement/en.json",
    "/src/data/achievement/zh.json",
    "/src/data/weapons/zh.json",
    "/src/locales/items/zh.json",
    "/src/data/characters.js",
    "/src/data/weaponList.js",
    "/src/data/banners.js",
    "/src/data/bannersDual.js",
    "/src/data/bannerTypes.js",
    "/src/data/elements.js",
    "/src/data/weapons.js",
    "/src/data/itemList.js",
    "/static/images/characters/*.png",
    "/static/images/elements/*.png",
    "/static/images/weapons/*.png",
    "/static/images/primogem.png",
    "/static/images/intertwined_fate.png",
]

CHAR_ICON_MAX_PX = 256
CHAR_WEBP_QUALITY = 84
ICON_MAX_PX = 96
UI_ICON_MAX_PX = 64
WEBP_QUALITY = 80
WEBP_METHOD = 6

# Persistent Simplified Chinese character name overrides applied during sync so
# local fixes survive future upstream paimon-moe patch refreshes.
CHARACTER_ZH_OVERRIDES: dict[str, str] = {
    "traveler_cryo": "旅行者 (冰元素)",
    "traveler_dendro": "旅行者 (草元素)",
    "traveler_hydro": "旅行者 (水元素)",
    "traveler_pyro": "旅行者 (火元素)",
}

# Fallback character entries injected ONLY when upstream paimon-moe does not yet
# include them; automatically superseded once upstream adds the matching ID.
CUSTOM_CHARACTER_FALLBACKS: dict[str, dict] = {
    "traveler_cryo": {
        "id": "traveler_cryo",
        "name": "Traveler (Cryo)",
        "rarity": 5,
        "element": "cryo",
        "weapon": "sword",
        "stats": {"hp": 10875, "atk": 212, "def": 683},
    },
}

# Fallback upstream PNG basenames used only when <id>.png is not yet in upstream.
CHARACTER_ICON_FALLBACKS: dict[str, str] = {
    "traveler_cryo": "traveler",
}

TRAVELER_LV90_STATS: dict[str, int] = {"hp": 10875, "atk": 212, "def": 683}

NANOKA_MANIFEST_URL = "https://static.nanoka.cc/manifest.json"
NANOKA_GI_BASE_URL = "https://static.nanoka.cc/gi"
NANOKA_ASSET_BASE_URL = "https://static.nanoka.cc/assets/gi"
AETHER_TRAVELER_NANOKA_IDS: dict[str, str] = {
    "traveler_pyro": "10000005-2",
    "traveler_hydro": "10000005-3",
    "traveler_anemo": "10000005-4",
    "traveler_cryo": "10000005-5",
    "traveler_geo": "10000005-6",
    "traveler_electro": "10000005-7",
    "traveler_dendro": "10000005-8",
}

IMPORT_RE = re.compile(r"""(from\s+['"])(\./[^'"]+)(['"])""")


def _run(cmd: list[str], *, cwd: Path | None = None, capture: bool = False) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        cmd,
        cwd=str(cwd) if cwd else None,
        check=True,
        text=True,
        capture_output=capture,
    )


def ensure_upstream_cache(*, no_fetch: bool = False) -> tuple[str, str]:
    """Ensure sparse shallow checkout of MadeBaruna/paimon-moe exists and is up to date."""
    if not (CACHE_DIR / ".git").exists():
        if no_fetch:
            raise FileNotFoundError(f"Cache not found at {CACHE_DIR}. Run without --no-fetch first.")
        CACHE_DIR.parent.mkdir(parents=True, exist_ok=True)
        gh_bin = shutil.which("gh")
        if gh_bin:
            _run(
                [
                    gh_bin,
                    "repo",
                    "clone",
                    UPSTREAM_REPO,
                    str(CACHE_DIR),
                    "--",
                    "--depth=1",
                    "--filter=blob:none",
                    "--no-checkout",
                ]
            )
        else:
            _run(["git", "clone", "--depth=1", "--filter=blob:none", "--no-checkout", UPSTREAM_URL, str(CACHE_DIR)])

    _run(["git", "-C", str(CACHE_DIR), "sparse-checkout", "set", "--no-cone", *SPARSE_PATHS])

    if not no_fetch:
        _run(["git", "-C", str(CACHE_DIR), "fetch", "--depth=1", "origin", "main"])
        _run(["git", "-C", str(CACHE_DIR), "checkout", "-B", "main", "origin/main"])
    else:
        _run(["git", "-C", str(CACHE_DIR), "checkout", "main"])

    commit = _run(["git", "-C", str(CACHE_DIR), "rev-parse", "--short=12", "HEAD"], capture=True).stdout.strip()
    commit_date = _run(["git", "-C", str(CACHE_DIR), "log", "-1", "--format=%cI"], capture=True).stdout.strip()
    return commit, commit_date


def _add_js_extensions(src: str) -> str:
    def _repl(match: re.Match[str]) -> str:
        spec = match.group(2)
        if spec.endswith(".js") or spec.endswith(".json"):
            return match.group(0)
        return f"{match.group(1)}{spec}.js{match.group(3)}"

    return IMPORT_RE.sub(_repl, src)


def extract_upstream_js_data() -> dict:
    """Evaluate upstream ES modules safely in Node after fixing extensionless relative imports."""
    src_data = CACHE_DIR / "src" / "data"
    js_files = [
        "elements.js",
        "weapons.js",
        "itemList.js",
        "characters.js",
        "weaponList.js",
        "banners.js",
        "bannersDual.js",
    ]

    with tempfile.TemporaryDirectory(prefix="paimon-eval-") as tmp:
        tmp_dir = Path(tmp)
        (tmp_dir / "package.json").write_text('{"type":"module"}\n', encoding="utf-8")
        for name in js_files:
            raw = (src_data / name).read_text(encoding="utf-8")
            (tmp_dir / name).write_text(_add_js_extensions(raw), encoding="utf-8")

        driver = tmp_dir / "_extract.mjs"
        driver.write_text(
            """
import { characters } from './characters.js';
import { weaponList } from './weaponList.js';
import { banners } from './banners.js';
import { bannersDual } from './bannersDual.js';

const compactChars = {};
for (const [k, c] of Object.entries(characters)) {
  if (!c || !c.id || !c.name) continue;
  const entry = {
    id: String(c.id),
    name: String(c.name),
    rarity: Number(c.rarity) || 4,
    element: c.element?.id ? String(c.element.id) : '',
    weapon: c.weapon?.id ? String(c.weapon.id) : '',
  };
  if (c.stats && typeof c.stats === 'object') {
    const hp = Number(c.stats.hp) || 0;
    const atk = Number(c.stats.atk) || 0;
    const def = Number(c.stats.def) || 0;
    if (hp || atk || def) entry.stats = { hp, atk, def };
  }
  if (c.new === true) entry.new = true;
  compactChars[k] = entry;
}

const compactWeapons = {};
for (const [k, w] of Object.entries(weaponList)) {
  if (!w || !w.id || !w.name) continue;
  compactWeapons[k] = {
    id: String(w.id),
    name: String(w.name),
    rarity: Number(w.rarity) || 3,
    type: w.type?.id ? String(w.type.id) : '',
    source: w.source ? String(w.source) : '',
  };
}

function cleanBanner(b) {
  const out = {
    name: String(b.name || ''),
    shortName: String(b.shortName || b.name || ''),
    start: String(b.start || ''),
    end: String(b.end || ''),
  };
  if (b.color) out.color = String(b.color);
  if (Array.isArray(b.featured) && b.featured.length) out.featured = b.featured.map(String);
  if (Array.isArray(b.featuredRare) && b.featuredRare.length) out.featuredRare = b.featuredRare.map(String);
  if (b.timezoneDependent) out.timezoneDependent = true;
  if (b.version) out.version = String(b.version);
  return out;
}

const compactBanners = {};
for (const [group, list] of Object.entries(banners)) {
  if (Array.isArray(list)) {
    compactBanners[group] = list.map(cleanBanner);
  }
}

const compactDual = {};
for (const [key, list] of Object.entries(bannersDual || {})) {
  if (Array.isArray(list)) {
    compactDual[key] = list.map(cleanBanner);
  }
}

process.stdout.write(JSON.stringify({
  characters: compactChars,
  weapons: compactWeapons,
  banners: compactBanners,
  bannersDual: compactDual,
}));
""",
            encoding="utf-8",
        )
        res = _run(["node", str(driver)], capture=True)
        return json.loads(res.stdout)


def convert_png_to_webp(
    src_path: Path,
    dst_path: Path,
    *,
    max_px: int,
    quality: int = WEBP_QUALITY,
) -> tuple[int, int]:
    """Convert PNG or WebP icon to compressed WebP, preserving alpha channel."""
    dst_path.parent.mkdir(parents=True, exist_ok=True)
    raw_bytes = src_path.stat().st_size
    with Image.open(src_path) as img:
        rgba = img.convert("RGBA")
        if max(rgba.size) > max_px:
            rgba.thumbnail((max_px, max_px), Image.Resampling.LANCZOS)
        rgba.save(dst_path, format="WEBP", quality=quality, method=WEBP_METHOD)
    return raw_bytes, dst_path.stat().st_size


def _fetch_nanoka_icon(icon_name: str, *, no_fetch: bool = False) -> Path | None:
    """Return local cached path for a Nanoka 256x256 WebP avatar, downloading if needed."""
    if not icon_name or not re.fullmatch(r"[A-Za-z0-9_.-]+", icon_name):
        return None
    NANOKA_ICON_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cached = NANOKA_ICON_CACHE_DIR / f"{icon_name}.webp"
    if cached.is_file() and cached.stat().st_size > 0:
        return cached
    if no_fetch:
        return None
    url = f"{NANOKA_ASSET_BASE_URL}/{icon_name}.webp"
    tmp = cached.with_suffix(".tmp")
    try:
        _run(["curl", "-fsSL", "--retry", "2", "--retry-delay", "1", "--max-time", "20", "-o", str(tmp), url])
        if tmp.is_file() and tmp.stat().st_size > 0:
            tmp.replace(cached)
            return cached
    except Exception:
        pass
    finally:
        if tmp.exists():
            tmp.unlink(missing_ok=True)
    return None


def mirror_webp_icons(
    characters: dict,
    weapons: dict,
    *,
    nanoka_icon_names: dict[str, str] | None = None,
    no_fetch: bool = False,
    prune: bool = True,
) -> dict[str, int]:
    """Mirror character (256x256 from Nanoka, paimon-moe fallback), weapon, and UI icons to WebP."""
    stats = {
        "char_icons": 0,
        "char_hires": 0,
        "char_missing": 0,
        "weapon_icons": 0,
        "weapon_missing": 0,
        "raw_bytes": 0,
        "webp_bytes": 0,
        "pruned": 0,
    }

    char_src_dir = CACHE_DIR / "static" / "images" / "characters"
    char_dst_dir = OUT_IMG_DIR / "characters"
    char_dst_dir.mkdir(parents=True, exist_ok=True)
    keep_char_files: set[str] = set()

    icon_names = nanoka_icon_names or {}
    unique_nanoka_names = sorted({n for n in icon_names.values() if n})
    nanoka_paths: dict[str, Path] = {}
    if unique_nanoka_names:
        with ThreadPoolExecutor(max_workers=4) as pool:
            fetched = list(pool.map(lambda nm: (nm, _fetch_nanoka_icon(nm, no_fetch=no_fetch)), unique_nanoka_names))
        for nm, path in fetched:
            if path is not None:
                nanoka_paths[nm] = path

    char_jobs: list[tuple[str, dict, Path, Path, int, int, bool]] = []
    for cid, entry in characters.items():
        nano_name = icon_names.get(entry["id"]) or icon_names.get(cid)
        nano_src = nanoka_paths.get(nano_name) if nano_name else None
        if nano_src and nano_src.is_file():
            dst = char_dst_dir / f"{entry['id']}.webp"
            char_jobs.append((cid, entry, nano_src, dst, CHAR_ICON_MAX_PX, CHAR_WEBP_QUALITY, True))
            continue

        # Fallback to paimon-moe PNG: <id>.png -> <cid>.png -> CHARACTER_ICON_FALLBACKS
        src = char_src_dir / f"{entry['id']}.png"
        if not src.is_file():
            src = char_src_dir / f"{cid}.png"
        if not src.is_file():
            fallback_name = CHARACTER_ICON_FALLBACKS.get(entry["id"]) or CHARACTER_ICON_FALLBACKS.get(cid)
            if fallback_name:
                src = char_src_dir / f"{fallback_name}.png"
        if src.is_file():
            dst = char_dst_dir / f"{entry['id']}.webp"
            char_jobs.append((cid, entry, src, dst, CHAR_ICON_MAX_PX, CHAR_WEBP_QUALITY, False))
        else:
            entry["hasIcon"] = False
            stats["char_missing"] += 1

    weapon_src_dir = CACHE_DIR / "static" / "images" / "weapons"
    weapon_dst_dir = OUT_IMG_DIR / "weapons"
    weapon_dst_dir.mkdir(parents=True, exist_ok=True)
    keep_weapon_files: set[str] = set()

    weapon_jobs: list[tuple[dict, Path, Path]] = []
    for wid, entry in weapons.items():
        src = weapon_src_dir / f"{entry['id']}.png"
        if not src.is_file():
            src = weapon_src_dir / f"{wid}.png"
        if src.is_file():
            dst = weapon_dst_dir / f"{entry['id']}.webp"
            weapon_jobs.append((entry, src, dst))
        else:
            entry["hasIcon"] = False
            stats["weapon_missing"] += 1

    def _run_char_job(job: tuple[str, dict, Path, Path, int, int, bool]) -> tuple[dict, str, int, int, bool]:
        _, entry, src, dst, max_px, quality, is_hires = job
        raw_b, webp_b = convert_png_to_webp(src, dst, max_px=max_px, quality=quality)
        return entry, dst.name, raw_b, webp_b, is_hires

    def _run_weapon_job(job: tuple[dict, Path, Path]) -> tuple[dict, str, int, int]:
        entry, src, dst = job
        raw_b, webp_b = convert_png_to_webp(src, dst, max_px=ICON_MAX_PX)
        return entry, dst.name, raw_b, webp_b

    with ThreadPoolExecutor(max_workers=8) as pool:
        for entry, fname, raw_b, webp_b, is_hires in pool.map(_run_char_job, char_jobs):
            entry["hasIcon"] = True
            keep_char_files.add(fname)
            stats["char_icons"] += 1
            if is_hires:
                stats["char_hires"] += 1
            stats["raw_bytes"] += raw_b
            stats["webp_bytes"] += webp_b

        for entry, fname, raw_b, webp_b in pool.map(_run_weapon_job, weapon_jobs):
            entry["hasIcon"] = True
            keep_weapon_files.add(fname)
            stats["weapon_icons"] += 1
            stats["raw_bytes"] += raw_b
            stats["webp_bytes"] += webp_b

    # UI icons (primogem + intertwined fate)
    for ui_name in ("primogem", "intertwined_fate"):
        src = CACHE_DIR / "static" / "images" / f"{ui_name}.png"
        if src.is_file():
            raw_b, webp_b = convert_png_to_webp(src, OUT_IMG_DIR / f"{ui_name}.webp", max_px=UI_ICON_MAX_PX)
            stats["raw_bytes"] += raw_b
            stats["webp_bytes"] += webp_b

    # Element icons (pyro, hydro, anemo, electro, dendro, cryo, geo)
    elem_src_dir = CACHE_DIR / "static" / "images" / "elements"
    elem_dst_dir = OUT_IMG_DIR / "elements"
    elem_dst_dir.mkdir(parents=True, exist_ok=True)
    for elem in ("pyro", "hydro", "anemo", "electro", "dendro", "cryo", "geo"):
        src = elem_src_dir / f"{elem}.png"
        if src.is_file():
            raw_b, webp_b = convert_png_to_webp(src, elem_dst_dir / f"{elem}.webp", max_px=UI_ICON_MAX_PX)
            stats["raw_bytes"] += raw_b
            stats["webp_bytes"] += webp_b

    # Weapon type icons (sword, claymore, polearm, catalyst, bow)
    wtype_dst_dir = OUT_IMG_DIR / "weapon-types"
    wtype_dst_dir.mkdir(parents=True, exist_ok=True)
    for wtype in ("sword", "claymore", "polearm", "catalyst", "bow"):
        src = weapon_src_dir / f"{wtype}.png"
        if src.is_file():
            raw_b, webp_b = convert_png_to_webp(src, wtype_dst_dir / f"{wtype}.webp", max_px=UI_ICON_MAX_PX)
            stats["raw_bytes"] += raw_b
            stats["webp_bytes"] += webp_b

    if prune:
        for existing in char_dst_dir.glob("*.webp"):
            if existing.name not in keep_char_files:
                existing.unlink()
                stats["pruned"] += 1
        for existing in weapon_dst_dir.glob("*.webp"):
            if existing.name not in keep_weapon_files:
                existing.unlink()
                stats["pruned"] += 1

    return stats


def _detect_latest_version(banners: dict, achievements: dict) -> str:
    versions: list[tuple[int, int, str]] = []
    ver_re = re.compile(r"^(\d+)\.(\d+)$")

    for group in banners.values():
        if not isinstance(group, list):
            continue
        for b in group:
            v = str(b.get("version") or "").strip()
            m = ver_re.match(v)
            if m:
                versions.append((int(m.group(1)), int(m.group(2)), v))

    for cat in achievements.values():
        for item in cat.get("achievements", []):
            entries = item if isinstance(item, list) else [item]
            for e in entries:
                v = str(e.get("ver") or "").strip()
                m = ver_re.match(v)
                if m:
                    versions.append((int(m.group(1)), int(m.group(2)), v))

    if not versions:
        return "unknown"
    versions.sort()
    return versions[-1][2]


def _count_achievements(achievements: dict) -> tuple[int, int]:
    total = 0
    primos = 0
    for cat in achievements.values():
        for item in cat.get("achievements", []):
            entries = item if isinstance(item, list) else [item]
            for e in entries:
                total += 1
                primos += int(e.get("reward") or 0)
    return total, primos


def _valid_birthday(raw: object) -> list[int] | None:
    if not isinstance(raw, (list, tuple)) or len(raw) != 2:
        return None
    try:
        m, d = int(raw[0]), int(raw[1])
    except (TypeError, ValueError):
        return None
    if 1 <= m <= 12 and 1 <= d <= 31:
        return [m, d]
    return None


def _load_existing_nanoka_cache() -> tuple[dict[str, str], dict[str, str], dict[str, list[int]]]:
    """Read previously cached nanokaId and birthday mappings from genshin/data/catalog.json."""
    cat_path = OUT_DATA_DIR / "catalog.json"
    if not cat_path.is_file():
        return {}, {}, {}
    try:
        existing = json.loads(cat_path.read_text(encoding="utf-8"))
        c_ids = {
            cid: str(entry["nanokaId"])
            for cid, entry in (existing.get("characters") or {}).items()
            if isinstance(entry, dict) and entry.get("nanokaId")
        }
        w_ids = {
            wid: str(entry["nanokaId"])
            for wid, entry in (existing.get("weapons") or {}).items()
            if isinstance(entry, dict) and entry.get("nanokaId")
        }
        c_bdays: dict[str, list[int]] = {}
        for cid, entry in (existing.get("characters") or {}).items():
            if isinstance(entry, dict):
                b = _valid_birthday(entry.get("birthday"))
                if b:
                    c_bdays[cid] = b
        return c_ids, w_ids, c_bdays
    except Exception:
        return {}, {}, {}


def _curl_json(url: str) -> dict:
    res = _run(["curl", "-fsSL", "--max-time", "15", url], capture=True)
    return json.loads(res.stdout)


def _load_cached_nanoka_icon_index() -> dict[str, str]:
    idx_path = NANOKA_ICON_CACHE_DIR / "index.json"
    if not idx_path.is_file():
        return {}
    try:
        data = json.loads(idx_path.read_text(encoding="utf-8"))
        return {str(k): str(v) for k, v in data.items() if k and v} if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_cached_nanoka_icon_index(mapping: dict[str, str]) -> None:
    if not mapping:
        return
    try:
        NANOKA_ICON_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        (NANOKA_ICON_CACHE_DIR / "index.json").write_text(
            json.dumps(mapping, ensure_ascii=False, sort_keys=True) + "\n",
            encoding="utf-8",
        )
    except Exception:
        pass


def attach_nanoka_ids(characters: dict, weapons: dict, *, no_fetch: bool = False) -> dict:
    """Attach gi.nanoka.cc numeric IDs (`nanokaId`), character birthdays (`birthday`),
    and resolve Nanoka `icon` basenames for 256x256 character portraits.

    Uses https://static.nanoka.cc/manifest.json -> gi/<live>/{character,weapon}.json,
    maps Traveler variants to Aether (10000005-*), omits Traveler placeholder [1, 1]
    birthdays, and falls back to cached catalog/icon values when --no-fetch is passed or
    static.nanoka.cc is temporarily unreachable.
    """
    cached_chars, cached_weapons, cached_bdays = _load_existing_nanoka_cache()
    cached_icons = _load_cached_nanoka_icon_index()
    char_by_en: dict[str, str] = {}
    char_by_zh: dict[str, str] = {}
    birth_by_nid: dict[str, list[int]] = {}
    icon_by_nid: dict[str, str] = {}
    weap_by_en: dict[str, str] = {}
    weap_by_zh: dict[str, str] = {}

    if not no_fetch:
        try:
            manifest = _curl_json(NANOKA_MANIFEST_URL)
            gi_meta = manifest.get("gi") or {}
            ver = str(gi_meta.get("live") or gi_meta.get("latest") or "").strip()
            if ver:
                n_chars = _curl_json(f"{NANOKA_GI_BASE_URL}/{ver}/character.json")
                for nid, meta in n_chars.items():
                    if not isinstance(meta, dict):
                        continue
                    nid_str = str(nid)
                    ic_name = str(meta.get("icon") or "").strip()
                    if ic_name:
                        icon_by_nid[nid_str] = ic_name
                    if nid_str.startswith("10000005-") or nid_str.startswith("10000007-"):
                        continue
                    en = str(meta.get("en") or "").strip().lower()
                    zh = str(meta.get("zh") or "").strip()
                    if en and en not in char_by_en:
                        char_by_en[en] = nid_str
                    if zh and zh not in char_by_zh:
                        char_by_zh[zh] = nid_str
                    b = _valid_birthday(meta.get("birth"))
                    if b:
                        birth_by_nid[nid_str] = b

                n_weaps = _curl_json(f"{NANOKA_GI_BASE_URL}/{ver}/weapon.json")
                for nid, meta in n_weaps.items():
                    if not isinstance(meta, dict):
                        continue
                    nid_str = str(nid)
                    en = str(meta.get("en") or "").strip().lower()
                    zh = str(meta.get("zh") or "").strip()
                    if en and en not in weap_by_en:
                        weap_by_en[en] = nid_str
                    if zh and zh not in weap_by_zh:
                        weap_by_zh[zh] = nid_str
        except Exception as exc:
            print(f"[warn] Nanoka metadata lookup skipped ({exc}); using cached catalog values.", file=sys.stderr)

    char_matched = 0
    bday_matched = 0
    char_icon_names: dict[str, str] = {}
    for cid, entry in characters.items():
        en = str(entry.get("name") or "").strip().lower()
        zh = str(entry.get("name_zh") or "").strip()
        is_traveler = cid in AETHER_TRAVELER_NANOKA_IDS or entry["id"] in AETHER_TRAVELER_NANOKA_IDS
        nid = (
            AETHER_TRAVELER_NANOKA_IDS.get(entry["id"])
            or AETHER_TRAVELER_NANOKA_IDS.get(cid)
            or char_by_en.get(en)
            or (char_by_zh.get(zh) if zh else None)
            or cached_chars.get(cid)
            or cached_chars.get(entry["id"])
        )
        if nid:
            entry["nanokaId"] = str(nid)
            char_matched += 1
            ic_name = icon_by_nid.get(str(nid)) or cached_icons.get(entry["id"]) or cached_icons.get(cid)
            if ic_name:
                char_icon_names[entry["id"]] = ic_name
        if not is_traveler:
            bday = (
                (birth_by_nid.get(str(nid)) if nid else None)
                or cached_bdays.get(cid)
                or cached_bdays.get(entry["id"])
            )
            if bday:
                entry["birthday"] = bday
                bday_matched += 1

    if char_icon_names and not no_fetch:
        _save_cached_nanoka_icon_index(char_icon_names)

    weap_matched = 0
    for wid, entry in weapons.items():
        en = str(entry.get("name") or "").strip().lower()
        zh = str(entry.get("name_zh") or "").strip()
        nid = (
            weap_by_en.get(en)
            or (weap_by_zh.get(zh) if zh else None)
            or cached_weapons.get(wid)
            or cached_weapons.get(entry["id"])
        )
        if nid:
            entry["nanokaId"] = str(nid)
            weap_matched += 1

    return {
        "characters": char_matched,
        "weapons": weap_matched,
        "birthdays": bday_matched,
        "char_icon_names": char_icon_names,
    }


def sync(*, no_fetch: bool = False, prune: bool = True) -> dict:
    commit, commit_date = ensure_upstream_cache(no_fetch=no_fetch)
    extracted = extract_upstream_js_data()

    ach_src = CACHE_DIR / "src" / "data" / "achievement" / "en.json"
    achievements = json.loads(ach_src.read_text(encoding="utf-8"))
    if not isinstance(achievements, dict) or not achievements:
        raise ValueError("Upstream achievement/en.json is empty or invalid.")

    ach_zh_src = CACHE_DIR / "src" / "data" / "achievement" / "zh.json"
    achievements_zh = json.loads(ach_zh_src.read_text(encoding="utf-8"))
    if not isinstance(achievements_zh, dict) or not achievements_zh:
        raise ValueError("Upstream achievement/zh.json is empty or invalid.")

    items_zh_src = CACHE_DIR / "src" / "locales" / "items" / "zh.json"
    items_zh = json.loads(items_zh_src.read_text(encoding="utf-8")) if items_zh_src.is_file() else {}
    weapons_zh_src = CACHE_DIR / "src" / "data" / "weapons" / "zh.json"
    weapons_zh = json.loads(weapons_zh_src.read_text(encoding="utf-8")) if weapons_zh_src.is_file() else {}

    merged_chars = dict(extracted["characters"])
    for fallback_id, fallback_entry in CUSTOM_CHARACTER_FALLBACKS.items():
        if fallback_id not in merged_chars:
            merged_chars[fallback_id] = json.loads(json.dumps(fallback_entry))

    characters = dict(sorted(merged_chars.items()))
    for cid, entry in characters.items():
        override_zh = CHARACTER_ZH_OVERRIDES.get(entry["id"]) or CHARACTER_ZH_OVERRIDES.get(cid)
        zh_name = override_zh or items_zh.get(entry["name"])
        if zh_name:
            entry["name_zh"] = str(zh_name)
        if cid in AETHER_TRAVELER_NANOKA_IDS or entry["id"] in AETHER_TRAVELER_NANOKA_IDS:
            entry["stats"] = dict(TRAVELER_LV90_STATS)

    weapons = dict(sorted(extracted["weapons"].items()))
    for wid, entry in weapons.items():
        zh_name = (weapons_zh.get(entry["id"]) or weapons_zh.get(wid) or {}).get("name") or items_zh.get(entry["name"])
        if zh_name:
            entry["name_zh"] = str(zh_name)

    nanoka_stats = attach_nanoka_ids(characters, weapons, no_fetch=no_fetch)

    banners = extracted["banners"]
    banners_dual = extracted["bannersDual"]

    icon_stats = mirror_webp_icons(
        characters,
        weapons,
        nanoka_icon_names=nanoka_stats.get("char_icon_names"),
        no_fetch=no_fetch,
        prune=prune,
    )

    latest_version = _detect_latest_version(banners, achievements)
    ach_count, ach_primos = _count_achievements(achievements)

    OUT_DATA_DIR.mkdir(parents=True, exist_ok=True)

    meta = {
        "source": f"https://github.com/{UPSTREAM_REPO}",
        "license": "MIT",
        "upstream_commit": commit,
        "upstream_date": commit_date,
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "latest_version": latest_version,
        "counts": {
            "characters": len(characters),
            "weapons": len(weapons),
            "achievement_categories": len(achievements),
            "achievements": ach_count,
            "achievement_primogems": ach_primos,
            "character_banners": len(banners.get("characters", [])),
            "weapon_banners": len(banners.get("weapons", [])),
            "chronicled_banners": len(banners.get("chronicled", [])),
        },
    }

    catalog_payload = {
        "meta": meta,
        "characters": characters,
        "weapons": weapons,
    }
    banners_payload = {
        "meta": {
            "upstream_commit": commit,
            "latest_version": latest_version,
        },
        **banners,
        "dual": banners_dual,
    }

    (OUT_DATA_DIR / "catalog.json").write_text(
        json.dumps(catalog_payload, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    (OUT_DATA_DIR / "banners.json").write_text(
        json.dumps(banners_payload, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    (OUT_DATA_DIR / "achievements.json").write_text(
        json.dumps(achievements, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    (OUT_DATA_DIR / "achievements.zh.json").write_text(
        json.dumps(achievements_zh, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )

    return {"meta": meta, "icons": icon_stats, "nanoka": nanoka_stats}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Sync Genshin data & compressed WebP icons from paimon-moe.")
    parser.add_argument("--no-fetch", action="store_true", help="Rebuild from local sparse cache without git fetch.")
    parser.add_argument("--no-prune", action="store_true", help="Do not delete stale WebP icons in genshin/img/.")
    args = parser.parse_args(argv)

    result = sync(no_fetch=args.no_fetch, prune=not args.no_prune)
    m = result["meta"]
    ic = result["icons"]
    nk = result["nanoka"]
    c = m["counts"]

    raw_kb = ic["raw_bytes"] / 1024
    webp_kb = ic["webp_bytes"] / 1024
    ratio = (1 - (ic["webp_bytes"] / ic["raw_bytes"])) * 100 if ic["raw_bytes"] else 0

    print(f"Synced MadeBaruna/paimon-moe @ {m['upstream_commit']} ({m['upstream_date']})")
    print(f"Latest patch detected : {m['latest_version']}")
    print(
        f"Characters            : {c['characters']} "
        f"({ic['char_icons']} webp [{ic['char_hires']} @ 256px], {nk['characters']} nanoka, {nk['birthdays']} birthdays)"
    )
    print(f"Weapons               : {c['weapons']} ({ic['weapon_icons']} webp, {nk['weapons']} nanoka)")
    print(
        f"Banners               : {c['character_banners']} char, {c['weapon_banners']} weapon, "
        f"{c['chronicled_banners']} chronicled"
    )
    print(
        f"Achievements          : {c['achievements']} across {c['achievement_categories']} categories "
        f"({c['achievement_primogems']:,} primogems)"
    )
    print(
        f"WebP compression      : {raw_kb:,.1f} KiB PNG -> {webp_kb:,.1f} KiB WebP "
        f"({ratio:.1f}% smaller, {ic['pruned']} pruned)"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
