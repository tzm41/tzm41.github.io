"""US politics fetcher: Polymarket Gamma prediction markets + political/legislative RSS."""

from __future__ import annotations

import asyncio
import json
import time
from datetime import datetime, timezone
from typing import Any

import feedparser
import httpx

from ..config import (
    HTTP_TIMEOUT_SECONDS,
    KALSHI_EVENTS_URL,
    POLITICS_FEEDS,
    POLYMARKET_GAMMA_URL,
    USER_AGENT,
)
from .news import clean_text

US_POLITICS_KEYWORDS = (
    "trump",
    "biden",
    "congress",
    "senate",
    "house",
    "president",
    "us ",
    "u.s.",
    "fed ",
    "federal reserve",
    "tariff",
    "supreme court",
    "election",
    "democrat",
    "republican",
    "gop",
    "white house",
    "shutdown",
    "cabinet",
    "midterm",
    "governor",
)

NON_US_POLITICS_KEYWORDS = (
    "taipei",
    "taiwan",
    "french",
    "france",
    "prime minister",
    "uk ",
    "u.k.",
    "britain",
    "british",
    "canada",
    "canadian",
    "germany",
    "german",
    "spain",
    "spanish",
    "italy",
    "italian",
    "japan",
    "japanese",
    "korea",
    "korean",
    "china",
    "chinese",
    "brazil",
    "brazilian",
    "mexico",
    "mexican",
    "israel",
    "israeli",
    "ukraine",
    "ukrainian",
    "russia",
    "russian",
    "australia",
    "australian",
    "india",
    "indian",
    "iran",
    "iranian",
    "european",
    "eu ",
    "poland",
    "polish",
    "turkey",
    "turkish",
    "argentina",
    "colombia",
    "peru",
    "chile",
    "netherlands",
    "dutch",
    "sweden",
    "norway",
    "ireland",
    "scotland",
    "hungary",
    "romania",
    "greece",
    "pope",
)

POLYMARKET_CLOB_HISTORY_URL = "https://clob.polymarket.com/prices-history"
KALSHI_BASE_URL = "https://api.elections.kalshi.com/trade-api/v2"


def classify_market_region(question: str, title: str = "") -> str:
    """Return 'us' for US political markets and 'global' for non-US markets."""
    blob = f" {question} {title} ".lower()
    if any(kw in blob for kw in NON_US_POLITICS_KEYWORDS):
        return "global"
    return "us"


async def _fetch_polymarket_history_30d(
    client: httpx.AsyncClient, token_id: str, end_ts: int | None = None
) -> tuple[list[float], list[str]]:
    if not token_id:
        return [], []
    try:
        # Use interval="1m" (or "max" for historical backfills) and slice to [end_ts-30d, end_ts]
        now_ts = int(time.time())
        use_max = end_ts is not None and (now_ts - end_ts) > 86400
        params: dict[str, Any] = {
            "market": token_id,
            "interval": "max" if use_max else "1m",
            "fidelity": 480,
        }
        resp = await client.get(POLYMARKET_CLOB_HISTORY_URL, params=params)
        resp.raise_for_status()
        history = resp.json().get("history") or []
        cutoff_hi = end_ts if end_ts is not None else now_ts + 3600
        cutoff_lo = cutoff_hi - 30 * 86400
        by_bucket: dict[str, float] = {}
        for pt in history:
            ts = pt.get("t")
            p = pt.get("p")
            if ts is None or p is None:
                continue
            ts_int = int(ts)
            if ts_int < cutoff_lo or ts_int > cutoff_hi:
                continue
            dt = datetime.fromtimestamp(ts_int, tz=timezone.utc)
            slot = (dt.hour // 8) * 8
            bucket = f"{dt.strftime('%Y-%m-%d')}T{slot:02d}:00Z"
            by_bucket[bucket] = round(float(p) * 100.0, 1)
        items = sorted(by_bucket.items())[-90:]
        return [v for _, v in items], [d for d, _ in items]
    except Exception:
        return [], []


async def _fetch_kalshi_history_30d(
    client: httpx.AsyncClient, series_ticker: str, market_ticker: str, end_ts: int | None = None
) -> tuple[list[float], list[str]]:
    if not series_ticker or not market_ticker:
        return [], []
    now_ts = end_ts if end_ts is not None else int(time.time())
    start_ts = now_ts - 30 * 86400
    try:
        # Kalshi supports 60-min (hourly) candlesticks; downsample hourly to 8h buckets (3/day)
        resp = await client.get(
            f"{KALSHI_BASE_URL}/series/{series_ticker}/markets/{market_ticker}/candlesticks",
            params={"start_ts": start_ts, "end_ts": now_ts, "period_interval": 60},
        )
        resp.raise_for_status()
        candles = resp.json().get("candlesticks") or []
        by_bucket: dict[str, float] = {}
        for c in candles:
            c_ts = c.get("end_period_ts")
            if not c_ts:
                continue
            price_obj = c.get("price") or {}
            p = _parse_kalshi_float(price_obj.get("close_dollars"))
            if p is None:
                p = _parse_kalshi_float(price_obj.get("previous_dollars"))
            if p is None:
                bid = _parse_kalshi_float((c.get("yes_bid") or {}).get("close_dollars"))
                ask = _parse_kalshi_float((c.get("yes_ask") or {}).get("close_dollars"))
                if bid is not None and ask is not None:
                    p = (bid + ask) / 2.0
            if p is None:
                continue
            dt = datetime.fromtimestamp(int(c_ts), tz=timezone.utc)
            slot = (dt.hour // 8) * 8
            bucket = f"{dt.strftime('%Y-%m-%d')}T{slot:02d}:00Z"
            by_bucket[bucket] = round(p * 100.0, 1)
        items = sorted(by_bucket.items())[-90:]
        return [v for _, v in items], [d for d, _ in items]
    except Exception:
        return [], []


def _parse_yes_probability(market: dict[str, Any]) -> float | None:
    prices = market.get("outcomePrices")
    if isinstance(prices, str):
        try:
            prices = json.loads(prices)
        except json.JSONDecodeError:
            return None
    if isinstance(prices, list) and prices:
        try:
            val = float(prices[0])
            if 0.0 <= val <= 1.0:
                return round(val, 4)
        except (TypeError, ValueError):
            return None
    return None


async def _fetch_polymarket(client: httpx.AsyncClient) -> list[dict[str, Any]]:
    """Fetch top active US politics prediction markets from Polymarket Gamma API."""
    params = {
        "active": "true",
        "closed": "false",
        "order": "volume24hr",
        "ascending": "false",
        "limit": 40,
        "tag_slug": "politics",
    }
    try:
        resp = await client.get(POLYMARKET_GAMMA_URL, params=params)
        resp.raise_for_status()
        events = resp.json()
        if not isinstance(events, list):
            return []

        results: list[dict[str, Any]] = []
        for event in events:
            title = (event.get("title") or "").strip()
            slug = (event.get("slug") or "").strip()
            if not title:
                continue
            lower_title = title.lower()
            if not any(kw in lower_title for kw in US_POLITICS_KEYWORDS):
                continue

            markets = event.get("markets") or []
            best_market = None
            best_vol = -1.0
            for m in markets:
                if m.get("closed"):
                    continue
                prob = _parse_yes_probability(m)
                if prob is None or prob <= 0.01 or prob >= 0.99:
                    continue
                vol = float(m.get("volumeNum") or m.get("volume") or 0.0)
                if vol > best_vol:
                    best_vol = vol
                    best_market = (m, prob)

            if not best_market:
                continue

            m_obj, prob = best_market
            question = (m_obj.get("question") or title).strip()
            delta_24h = 0.0
            try:
                delta_24h = round(float(m_obj.get("oneDayPriceChange") or 0.0), 4)
            except (TypeError, ValueError):
                delta_24h = 0.0

            tids = m_obj.get("clobTokenIds")
            if isinstance(tids, str):
                try:
                    tids = json.loads(tids)
                except json.JSONDecodeError:
                    tids = []
            yes_token = str(tids[0]) if isinstance(tids, list) and tids else ""

            results.append(
                {
                    "question": question,
                    "yes_prob": prob,
                    "delta_24h": delta_24h,
                    "volume_usd": round(float(event.get("volume") or best_vol or 0.0), 2),
                    "url": f"https://polymarket.com/event/{slug}" if slug else "https://polymarket.com",
                    "source": "Polymarket",
                    "region": classify_market_region(question, title),
                    "_poly_token": yes_token,
                }
            )
            if len(results) >= 10:
                break
        return results
    except Exception as exc:
        print(f"[politics] Polymarket fetch failed: {exc}")
        return []


def _parse_kalshi_float(val: Any) -> float | None:
    try:
        return float(val)
    except (TypeError, ValueError):
        return None


async def _fetch_kalshi(client: httpx.AsyncClient) -> list[dict[str, Any]]:
    """Fetch active US politics prediction markets from Kalshi's public elections API."""
    params = {
        "status": "open",
        "with_nested_markets": "true",
        "limit": 100,
    }
    try:
        resp = await client.get(KALSHI_EVENTS_URL, params=params)
        resp.raise_for_status()
        payload = resp.json()
        events = payload.get("events") if isinstance(payload, dict) else []
        if not isinstance(events, list):
            return []

        candidates: list[dict[str, Any]] = []
        for event in events:
            cat = str(event.get("category") or "").lower()
            title = (event.get("title") or "").strip()
            if not title:
                continue
            lower_title = title.lower()
            if cat != "politics" and not any(kw in lower_title for kw in US_POLITICS_KEYWORDS):
                continue
            if not any(kw in lower_title for kw in US_POLITICS_KEYWORDS):
                continue

            markets = event.get("markets") or []
            best_market = None
            best_vol = -1.0
            for m in markets:
                prob = _parse_kalshi_float(m.get("last_price_dollars"))
                if prob is None:
                    bid = _parse_kalshi_float(m.get("yes_bid_dollars"))
                    ask = _parse_kalshi_float(m.get("yes_ask_dollars"))
                    if bid is not None and ask is not None:
                        prob = (bid + ask) / 2.0
                if prob is None or prob <= 0.01 or prob >= 0.99:
                    continue
                vol = _parse_kalshi_float(m.get("volume_24h_fp")) or _parse_kalshi_float(m.get("volume_fp")) or 0.0
                if vol > best_vol:
                    best_vol = vol
                    best_market = (m, round(prob, 4))

            if not best_market:
                continue

            m_obj, prob = best_market
            question = (m_obj.get("title") or title).strip()
            prev_prob = _parse_kalshi_float(m_obj.get("previous_price_dollars"))
            delta_24h = round(prob - prev_prob, 4) if prev_prob is not None else 0.0
            total_vol = _parse_kalshi_float(m_obj.get("volume_fp")) or best_vol
            series_raw = (event.get("series_ticker") or "").strip()
            series = (series_raw or event.get("event_ticker") or "").strip().lower()
            market_ticker = (m_obj.get("ticker") or "").strip()
            url = f"https://kalshi.com/markets/{series}" if series else "https://kalshi.com/markets"

            candidates.append(
                {
                    "question": question,
                    "yes_prob": prob,
                    "delta_24h": delta_24h,
                    "volume_usd": round(total_vol, 2),
                    "url": url,
                    "source": "Kalshi",
                    "region": classify_market_region(question, title),
                    "_kalshi_series": series_raw,
                    "_kalshi_ticker": market_ticker,
                }
            )

        candidates.sort(key=lambda x: x["volume_usd"], reverse=True)
        return candidates[:8]
    except Exception as exc:
        print(f"[politics] Kalshi fetch failed: {exc}")
        return []


async def _fetch_politics_feed(client: httpx.AsyncClient, cfg: dict[str, str]) -> list[dict[str, str]]:
    try:
        resp = await client.get(cfg["url"], follow_redirects=True)
        resp.raise_for_status()
        parsed = feedparser.parse(resp.text)
        items: list[dict[str, str]] = []
        for entry in parsed.entries[:10]:
            title = clean_text(entry.get("title", ""), max_len=200)
            link = (entry.get("link") or "").strip()
            summary = clean_text(entry.get("summary") or entry.get("description") or "", max_len=280)
            if title and link:
                items.append(
                    {
                        "title": title,
                        "summary": summary,
                        "source": cfg["name"],
                        "url": link,
                    }
                )
        return items
    except Exception as exc:
        print(f"[politics] Failed to fetch {cfg['name']}: {exc}")
        return []


GOOGLE_POLITICS_FALLBACK_FEEDS: list[dict[str, str]] = [
    {
        "name": "Google News Congress & White House",
        "url": "https://news.google.com/rss/search?q=%28Congress+OR+%22White+House%22+OR+%22Supreme+Court%22%29+when:2d&hl=en-US&gl=US&ceid=US:en",
    },
    {
        "name": "Google News US Polls & Odds",
        "url": "https://news.google.com/rss/search?q=%28%22US+politics%22+OR+poll+OR+tariffs+OR+legislation%29+when:2d&hl=en-US&gl=US&ceid=US:en",
    },
]


async def fetch_politics() -> tuple[dict[str, Any], str]:
    """Fetch US politics prediction markets (Polymarket + Kalshi) and political headlines."""
    async with httpx.AsyncClient(
        timeout=HTTP_TIMEOUT_SECONDS,
        headers={"User-Agent": USER_AGENT},
    ) as client:
        poly_task = _fetch_polymarket(client)
        kalshi_task = _fetch_kalshi(client)
        feed_tasks = [_fetch_politics_feed(client, cfg) for cfg in POLITICS_FEEDS]
        poly_markets, kalshi_markets, *feed_results = await asyncio.gather(
            poly_task, kalshi_task, *feed_tasks
        )

        # Merge Polymarket (primary) + Kalshi (supplement): up to 6 US + up to 4 non-US
        seen_questions: set[str] = set()
        us_markets: list[dict[str, Any]] = []
        global_markets: list[dict[str, Any]] = []

        def _add_candidate(m: dict[str, Any]) -> None:
            norm = m["question"].strip().lower()
            if norm in seen_questions:
                return
            bucket = global_markets if m.get("region") == "global" else us_markets
            cap = 4 if m.get("region") == "global" else 6
            if len(bucket) >= cap:
                return
            seen_questions.add(norm)
            bucket.append(m)

        poly_limit = 6 if kalshi_markets else 10
        for m in poly_markets[:poly_limit]:
            _add_candidate(m)
        for m in kalshi_markets:
            _add_candidate(m)
        for m in poly_markets[poly_limit:]:
            _add_candidate(m)

        combined_markets = us_markets + global_markets

        # Fetch 30-day probability history in parallel for all selected markets
        async def _enrich_history(m: dict[str, Any]) -> dict[str, Any]:
            if m.get("source") == "Polymarket":
                vals, dates = await _fetch_polymarket_history_30d(client, m.pop("_poly_token", ""))
            else:
                vals, dates = await _fetch_kalshi_history_30d(
                    client, m.pop("_kalshi_series", ""), m.pop("_kalshi_ticker", "")
                )
            m.pop("_poly_token", None)
            m.pop("_kalshi_series", None)
            m.pop("_kalshi_ticker", None)
            m["history_30d"] = vals
            m["history_dates_30d"] = dates
            return m

        if combined_markets:
            combined_markets = list(
                await asyncio.gather(*[_enrich_history(m) for m in combined_markets])
            )

        articles = [item for batch in feed_results for item in batch]
        feeds_ok = sum(1 for r in feed_results if r)

        if not combined_markets or feeds_ok < 2:
            print("[politics] Supplementing with Google News public politics RSS.")
            fb_results = await asyncio.gather(
                *[_fetch_politics_feed(client, cfg) for cfg in GOOGLE_POLITICS_FALLBACK_FEEDS]
            )
            articles.extend(item for batch in fb_results for item in batch)
            feeds_ok += sum(1 for r in fb_results if r)

    articles = articles[:35]
    if not combined_markets and not articles:
        return {"prediction_markets": [], "articles": []}, "failed"

    health = "ok" if (feeds_ok >= 2 and (combined_markets or feeds_ok >= 3)) else "partial"
    return {"prediction_markets": combined_markets, "articles": articles}, health
