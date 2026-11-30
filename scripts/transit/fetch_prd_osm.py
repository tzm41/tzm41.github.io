"""Fetch and simplify Pearl River Delta geographic rail data from OpenStreetMap Overpass API.

Outputs `transit/data/region-prd.json` (compact WGS-84 GeoJSON FeatureCollection) with layers:
  - hsr            : High-Speed Rail trunks (highspeed=yes)
  - intercity      : Pearl River Delta / Guangdong Intercity rail
  - metro-gz-foshan: Guangzhou & Foshan Metro geographic tracks
  - metro-shenzhen : Shenzhen Metro geographic tracks
  - metro-hong-kong: Hong Kong MTR geographic tracks
  - conventional   : Selected mainline conventional passenger rail

Usage:
  python3 -m scripts.transit.fetch_prd_osm
"""

from __future__ import annotations

import json
import math
import subprocess
import sys
import time
from collections import defaultdict
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
CACHE_DIR = Path(__file__).resolve().parent / ".cache"
OUT_FILE = REPO_ROOT / "transit" / "data" / "region-prd.json"

# Pearl River Delta / Greater Bay Area bounding box: (south, west, north, east)
PRD_BBOX = (22.12, 112.45, 23.95, 114.68)

OVERPASS_ENDPOINTS = (
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
)

# Canonical major PRD hubs (WGS-84) linking Geographic Region Explorer <-> System Explorer
PRD_HUBS = [
    {
        "id": "gz-south",
        "name_en": "Guangzhou South",
        "name_zh": "广州南站",
        "lon": 113.2691,
        "lat": 22.9890,
        "tier": "major",
        "systems": ["gd-intercity", "gz-foshan"],
        "role": "Primary GBA HSR super-hub (XRL, Beijing–Guangzhou, Guiyang, Nanning, Guangzhu Intercity)",
    },
    {
        "id": "gz-east",
        "name_en": "Guangzhou East",
        "name_zh": "广州东站",
        "lon": 113.3249,
        "lat": 23.1506,
        "tier": "major",
        "systems": ["gd-intercity", "gz-foshan"],
        "role": "Guangshen Intercity & Cross-border XRL hub in Tianhe CBD",
    },
    {
        "id": "gz-baiyun",
        "name_en": "Guangzhou Baiyun",
        "name_zh": "广州白云站",
        "lon": 113.2378,
        "lat": 23.1986,
        "tier": "major",
        "systems": ["gd-intercity", "gz-foshan"],
        "role": "Modern northern trunk station serving Beijing–Guangzhou & intercity lines",
    },
    {
        "id": "gz-station",
        "name_en": "Guangzhou Railway Station",
        "name_zh": "广州站",
        "lon": 113.2577,
        "lat": 23.1494,
        "tier": "secondary",
        "systems": ["gd-intercity", "gz-foshan"],
        "role": "Historic central conventional & intercity gateway",
    },
    {
        "id": "fs-west",
        "name_en": "Foshan West",
        "name_zh": "佛山西站",
        "lon": 113.0297,
        "lat": 23.0815,
        "tier": "major",
        "systems": ["gd-intercity", "gz-foshan"],
        "role": "Western GBA HSR & Guangfo–Fozhao Intercity hub",
    },
    {
        "id": "sz-north",
        "name_en": "Shenzhen North",
        "name_zh": "深圳北站",
        "lon": 114.0295,
        "lat": 22.6097,
        "tier": "major",
        "systems": ["gd-intercity", "shenzhen"],
        "role": "Shenzhen primary HSR hub (XRL, Xiamen–Shenzhen, Ganzhou–Shenzhen)",
    },
    {
        "id": "sz-futian",
        "name_en": "Futian",
        "name_zh": "福田站",
        "lon": 114.0566,
        "lat": 22.5393,
        "tier": "major",
        "systems": ["gd-intercity", "shenzhen"],
        "role": "Underground CBD HSR terminal, 14 min to Hong Kong West Kowloon",
    },
    {
        "id": "sz-luohu",
        "name_en": "Shenzhen (Luohu)",
        "name_zh": "深圳站 (罗湖)",
        "lon": 114.1178,
        "lat": 22.5320,
        "tier": "secondary",
        "systems": ["gd-intercity", "shenzhen", "hong-kong"],
        "role": "Guangshen rail terminus & pedestrian port to Hong Kong MTR Lo Wu",
    },
    {
        "id": "hk-west-kowloon",
        "name_en": "Hong Kong West Kowloon",
        "name_zh": "香港西九龍",
        "lon": 114.1649,
        "lat": 22.3036,
        "tier": "major",
        "systems": ["gd-intercity", "hong-kong"],
        "role": "Hong Kong XRL High-Speed Rail terminus linked to MTR Kowloon & Austin",
    },
    {
        "id": "hk-admiralty",
        "name_en": "Admiralty",
        "name_zh": "金鐘",
        "lon": 114.1653,
        "lat": 22.2790,
        "tier": "secondary",
        "systems": ["hong-kong"],
        "role": "Four-line MTR mega-interchange (Island, Tsuen Wan, East Rail, South Island)",
    },
    {
        "id": "dg-humen",
        "name_en": "Humen",
        "name_zh": "虎门站",
        "lon": 113.6736,
        "lat": 22.8602,
        "tier": "secondary",
        "systems": ["gd-intercity"],
        "role": "Dongguan HSR & Suishen Intercity interchange along the XRL corridor",
    },
    {
        "id": "zhuhai",
        "name_en": "Zhuhai",
        "name_zh": "珠海站",
        "lon": 113.5504,
        "lat": 22.2156,
        "tier": "major",
        "systems": ["gd-intercity"],
        "role": "Guangzhu & Zhuji Intercity terminus adjacent to Gongbei / Macau border",
    },
    {
        "id": "zhongshan",
        "name_en": "Zhongshan",
        "name_zh": "中山站",
        "lon": 113.4310,
        "lat": 22.5484,
        "tier": "secondary",
        "systems": ["gd-intercity"],
        "role": "Guangzhu Intercity key station on the west bank of the Pearl River",
    },
    {
        "id": "huizhou-north",
        "name_en": "Huizhou North",
        "name_zh": "惠州北站",
        "lon": 114.3792,
        "lat": 23.1806,
        "tier": "secondary",
        "systems": ["gd-intercity"],
        "role": "Ganzhou–Shenzhen HSR hub in eastern Greater Bay Area",
    },
    {
        "id": "zhaoqing-east",
        "name_en": "Zhaoqing East",
        "name_zh": "肇庆东站",
        "lon": 112.6462,
        "lat": 23.2266,
        "tier": "secondary",
        "systems": ["gd-intercity"],
        "role": "Western GBA gateway on Guiyang–Guangzhou & Nanning–Guangzhou HSR",
    },
]

INTERCITY_KEYWORDS = (
    "城际",
    "城際",
    "intercity",
    "广珠",
    "廣珠",
    "广佛环",
    "佛肇",
    "莞惠",
    "广惠",
    "穗深",
    "穗莞深",
    "广清",
    "珠机",
    "新白广",
    "广深城际",
    "广深铁路",
)

HSR_KEYWORDS = (
    "高速",
    "高铁",
    "高鐵",
    "客专",
    "客專",
    "广深港",
    "廣深港",
    "京广",
    "贵广",
    "南广",
    "赣深",
    "广汕",
    "深茂",
    "深湛",
    "厦深",
    "express rail link",
    "high speed",
)


def overpass_query(query: str, cache_name: str, *, force: bool = False) -> dict:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cache_path = CACHE_DIR / cache_name
    if cache_path.is_file() and not force:
        return json.loads(cache_path.read_text(encoding="utf-8"))

    last_err = None
    for endpoint in OVERPASS_ENDPOINTS:
        try:
            proc = subprocess.run(
                [
                    "curl",
                    "-sSL",
                    "--fail",
                    "--max-time",
                    "90",
                    "-A",
                    "colintan-dev-rail-builder/1.0 (https://colintan.dev)",
                    "--data-urlencode",
                    f"data={query}",
                    endpoint,
                ],
                capture_output=True,
                text=True,
                check=True,
            )
            data = json.loads(proc.stdout)
            if "elements" in data:
                cache_path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
                return data
            last_err = f"No elements in response from {endpoint}"
        except Exception as exc:
            last_err = f"{endpoint}: {exc}"
            time.sleep(1.5)

    raise RuntimeError(f"Overpass query failed for {cache_name}: {last_err}")


def _point_line_dist(pt: tuple[float, float], a: tuple[float, float], b: tuple[float, float]) -> float:
    ax, ay = a
    bx, by = b
    px, py = pt
    dx, dy = bx - ax, by - ay
    if dx == 0.0 and dy == 0.0:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def simplify_rdp(coords: list[tuple[float, float]], eps: float) -> list[tuple[float, float]]:
    if len(coords) <= 2:
        return coords
    # Iterative Ramer-Douglas-Peucker to avoid recursion limits
    keep = [False] * len(coords)
    keep[0] = True
    keep[-1] = True
    stack = [(0, len(coords) - 1)]
    while stack:
        lo, hi = stack.pop()
        max_d = -1.0
        idx = -1
        for i in range(lo + 1, hi):
            d = _point_line_dist(coords[i], coords[lo], coords[hi])
            if d > max_d:
                max_d = d
                idx = i
        if max_d > eps and idx != -1:
            keep[idx] = True
            stack.append((lo, idx))
            stack.append((idx, hi))
    return [c for c, k in zip(coords, keep) if k]


def round_coords(coords: list[tuple[float, float]], digits: int = 4) -> list[list[float]]:
    out = []
    for lon, lat in coords:
        p = [round(lon, digits), round(lat, digits)]
        if not out or out[-1] != p:
            out.append(p)
    return out


def stitch_polylines(segments: list[list[tuple[float, float]]]) -> list[list[tuple[float, float]]]:
    """Merge connected OpenStreetMap way segments sharing exact endpoints into longer chains."""
    if not segments:
        return []
    # Quantize endpoints to 5 decimal places (~1.1m) for stitching
    def key(pt: tuple[float, float]) -> tuple[int, int]:
        return (round(pt[0] * 100000), round(pt[1] * 100000))

    unused = set(range(len(segments)))
    endpoint_map: dict[tuple[int, int], set[int]] = defaultdict(set)
    for i, seg in enumerate(segments):
        if len(seg) < 2:
            unused.discard(i)
            continue
        endpoint_map[key(seg[0])].add(i)
        endpoint_map[key(seg[-1])].add(i)

    merged: list[list[tuple[float, float]]] = []
    while unused:
        seed = unused.pop()
        chain = list(segments[seed])
        endpoint_map[key(chain[0])].discard(seed)
        endpoint_map[key(chain[-1])].discard(seed)

        # Extend forward and backward
        for forward in (True, False):
            while True:
                end_k = key(chain[-1] if forward else chain[0])
                candidates = endpoint_map.get(end_k)
                if not candidates:
                    break
                nxt_idx = next(iter(candidates))
                if nxt_idx not in unused:
                    candidates.discard(nxt_idx)
                    continue
                unused.discard(nxt_idx)
                seg = segments[nxt_idx]
                endpoint_map[key(seg[0])].discard(nxt_idx)
                endpoint_map[key(seg[-1])].discard(nxt_idx)

                if forward:
                    if key(seg[0]) == end_k:
                        chain.extend(seg[1:])
                    else:
                        chain.extend(reversed(seg[:-1]))
                else:
                    if key(seg[-1]) == end_k:
                        chain = seg[:-1] + chain
                    else:
                        chain = list(reversed(seg[1:])) + chain
        merged.append(chain)
    return merged


def classify_rail_way(tags: dict, mid_lon: float, mid_lat: float) -> str | None:
    rw = tags.get("railway", "")
    if tags.get("service") in ("yard", "siding", "spur", "crossover", "depot"):
        return None
    if rw in ("construction", "proposed", "abandoned", "disused", "platform", "miniature"):
        return None

    name_all = " ".join(
        str(tags.get(k, "")) for k in ("name", "name:en", "name:zh", "operator", "network", "ref")
    ).lower()

    # Metro / Subway detection
    is_hk_mtr = (
        mid_lat < 22.555
        and mid_lon > 113.82
        and (rw == "subway" or "mtr" in name_all or "港鐵" in name_all or "港铁" in name_all or "line" in name_all)
    )
    if rw == "subway" or (is_hk_mtr and "express rail link" not in name_all and "高鐵" not in name_all and "高铁" not in name_all):
        if mid_lat < 22.545 and mid_lon > 113.82 and not ("深圳" in name_all or "shenzhen" in name_all):
            return "metro-hong-kong"
        if mid_lat < 22.84 and mid_lon > 113.75 and ("深圳" in name_all or "shenzhen" in name_all or mid_lat >= 22.52):
            return "metro-shenzhen"
        return "metro-gz-foshan"

    if rw != "rail":
        return None

    # High-Speed Rail detection
    maxspeed = 0
    raw_speed = str(tags.get("maxspeed", "")).split(";")[0].strip()
    if raw_speed.isdigit():
        maxspeed = int(raw_speed)

    if tags.get("highspeed") == "yes" or maxspeed >= 200 or any(k in name_all for k in HSR_KEYWORDS):
        # Distinguish intercity lines running at 200 km/h if explicitly named intercity
        if any(k in name_all for k in INTERCITY_KEYWORDS) and "广深港" not in name_all and "廣深港" not in name_all:
            return "intercity"
        return "hsr"

    if any(k in name_all for k in INTERCITY_KEYWORDS):
        return "intercity"

    if tags.get("usage") == "main":
        return "conventional"

    return None


def dedupe_parallel_tracks(chains: list[list[tuple[float, float]]], grid_deg: float = 0.0022) -> list[list[tuple[float, float]]]:
    """Suppress duplicate parallel double-track centerlines at regional zoom to keep lines razor-clean."""
    seen_cells: set[tuple[int, int, int, int]] = set()
    kept: list[list[tuple[float, float]]] = []
    # Keep longest chains first so major continuous lines take precedence
    for chain in sorted(chains, key=len, reverse=True):
        if len(chain) < 2:
            continue
        # Sample segments along the chain and check overlap ratio
        total_segs = 0
        dup_segs = 0
        chain_cells = []
        for a, b in zip(chain[:-1], chain[1:]):
            c1 = (round(a[0] / grid_deg), round(a[1] / grid_deg))
            c2 = (round(b[0] / grid_deg), round(b[1] / grid_deg))
            edge_key = (c1[0], c1[1], c2[0], c2[1]) if c1 <= c2 else (c2[0], c2[1], c1[0], c1[1])
            chain_cells.append(edge_key)
            total_segs += 1
            if edge_key in seen_cells:
                dup_segs += 1
        if total_segs > 0 and (dup_segs / total_segs) > 0.72:
            continue
        seen_cells.update(chain_cells)
        kept.append(chain)
    return kept


def build_prd_region_geojson(*, force: bool = False) -> dict:
    s, w, n, e = PRD_BBOX
    # Query 1: Mainline rail (HSR, Intercity, Conventional mainlines)
    q_rail = f"""
    [out:json][timeout:85];
    (
      way["railway"="rail"]["highspeed"="yes"]["service"!~"yard|siding|spur|crossover"]({s},{w},{n},{e});
      way["railway"="rail"]["usage"="main"]["service"!~"yard|siding|spur|crossover"]({s},{w},{n},{e});
      way["railway"="rail"]["name"~"城际|城際|Intercity|高速|高铁|高鐵|广深|廣深"]({s},{w},{n},{e});
    );
    out tags geom;
    """

    # Query 2: Subway / Metro networks in PRD (GZ, Foshan, Shenzhen, Hong Kong)
    q_metro = f"""
    [out:json][timeout:85];
    (
      way["railway"="subway"]["service"!~"yard|siding|spur|crossover"]({s},{w},{n},{e});
      way["railway"="rail"]["operator"~"MTR|港鐵|港铁"]["service"!~"yard|siding|spur|crossover"](22.15,113.82,22.56,114.42);
    );
    out tags geom;
    """

    print("Fetching PRD mainline rail (HSR, Intercity, Conventional) from Overpass...")
    rail_data = overpass_query(q_rail, "overpass_prd_rail.json", force=force)
    print(f"  Received {len(rail_data.get('elements', []))} rail ways")

    print("Fetching PRD metro networks (GZ-Foshan, Shenzhen, Hong Kong) from Overpass...")
    metro_data = overpass_query(q_metro, "overpass_prd_metro.json", force=force)
    print(f"  Received {len(metro_data.get('elements', []))} metro ways")

    # Group ways by (layer, normalized_name) so labels stay intact when stitching
    grouped: dict[tuple[str, str], list[list[tuple[float, float]]]] = defaultdict(list)
    meta_by_group: dict[tuple[str, str], dict] = {}
    seen_way_ids: set[int] = set()

    for dataset in (rail_data, metro_data):
        for el in dataset.get("elements", []):
            if el.get("type") != "way":
                continue
            wid = el.get("id")
            if wid in seen_way_ids:
                continue
            seen_way_ids.add(wid)

            geom = el.get("geometry") or []
            if len(geom) < 2:
                continue
            pts = [(float(p["lon"]), float(p["lat"])) for p in geom]
            mid = pts[len(pts) // 2]
            tags = el.get("tags") or {}
            layer = classify_rail_way(tags, mid[0], mid[1])
            if not layer:
                continue

            name_zh = (tags.get("name:zh") or tags.get("name") or "").strip()
            name_en = (tags.get("name:en") or "").strip()
            colour = (tags.get("colour") or tags.get("color") or "").strip()
            group_name = name_zh or name_en or layer

            gk = (layer, group_name)
            grouped[gk].append(pts)
            if gk not in meta_by_group:
                meta_by_group[gk] = {
                    "layer": layer,
                    "name_zh": name_zh,
                    "name_en": name_en,
                    "colour": colour,
                    "maxspeed": tags.get("maxspeed", ""),
                }
            else:
                if not meta_by_group[gk]["colour"] and colour:
                    meta_by_group[gk]["colour"] = colour
                if not meta_by_group[gk]["name_en"] and name_en:
                    meta_by_group[gk]["name_en"] = name_en

    # Simplify, stitch, and deduplicate parallel double tracks per layer
    features = []
    counts_by_layer: dict[str, int] = defaultdict(int)

    # First stitch within each (layer, name), then dedupe parallel tracks per layer
    by_layer_named: dict[str, list[tuple[list[tuple[float, float]], dict]]] = defaultdict(list)
    for (layer, _), segs in grouped.items():
        eps = 0.00075 if layer in ("hsr", "intercity", "conventional") else 0.00035
        stitched = stitch_polylines(segs)
        info = meta_by_group[(layer, _)]
        for ch in stitched:
            simp = simplify_rdp(ch, eps)
            if len(simp) >= 2:
                by_layer_named[layer].append((simp, info))

    for layer, items in by_layer_named.items():
        grid = 0.0022 if layer in ("hsr", "intercity", "conventional") else 0.0009
        chains = [it[0] for it in items]
        # Track info alongside chains by matching object id
        info_by_id = {id(it[0]): it[1] for it in items}
        kept_chains = dedupe_parallel_tracks(chains, grid_deg=grid)

        for ch in kept_chains:
            coords = round_coords(ch, 4)
            if len(coords) < 2:
                continue
            info = info_by_id[id(ch)]
            props = {
                "layer": layer,
                "name_zh": info["name_zh"],
                "name_en": info["name_en"],
            }
            if info["colour"]:
                props["colour"] = info["colour"]
            if info["maxspeed"]:
                props["maxspeed"] = info["maxspeed"]
            features.append(
                {
                    "type": "Feature",
                    "properties": props,
                    "geometry": {"type": "LineString", "coordinates": coords},
                }
            )
            counts_by_layer[layer] += 1

    # Add PRD hub points
    for hub in PRD_HUBS:
        features.append(
            {
                "type": "Feature",
                "properties": {
                    "layer": "hub",
                    "id": hub["id"],
                    "name_en": hub["name_en"],
                    "name_zh": hub["name_zh"],
                    "tier": hub["tier"],
                    "systems": hub["systems"],
                    "role": hub["role"],
                },
                "geometry": {"type": "Point", "coordinates": [hub["lon"], hub["lat"]]},
            }
        )

    out = {
        "type": "FeatureCollection",
        "metadata": {
            "region": "Pearl River Delta / Greater Bay Area",
            "crs": "WGS-84",
            "bbox": [w, s, e, n],
            "attribution": "© OpenStreetMap contributors (ODbL)",
            "counts": dict(counts_by_layer),
        },
        "features": features,
    }

    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUT_FILE.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    size_kb = OUT_FILE.stat().st_size / 1024
    print(f"Wrote {OUT_FILE.relative_to(REPO_ROOT)} ({size_kb:.1f} KB)")
    print("Layer feature counts:", dict(counts_by_layer))
    return out


if __name__ == "__main__":
    force = "--force" in sys.argv
    build_prd_region_geojson(force=force)
