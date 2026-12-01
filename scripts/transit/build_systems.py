"""Compile normalized, compact Pearl River Delta system JSON datasets for /transit/.

Reads cached `railmapgen/rmp-gallery` JSON graphs (GPL-3.0) for Hong Kong, Guangzhou-Foshan,
and Shenzhen, strips static legend boxes & unused editor metadata (>70% size reduction),
enriches lines & cross-system hubs with curated metadata, and generates the custom editorial
schematic for Pearl River Delta High-Speed & Intercity Rail.

Outputs:
  - transit/data/index.json
  - transit/data/systems/hong-kong.json
  - transit/data/systems/gz-foshan.json
  - transit/data/systems/shenzhen.json
  - transit/data/systems/prd-hsr.json

Usage:
  python3 -m scripts.transit.build_systems
"""

from __future__ import annotations

import json
import re
import subprocess
from collections import defaultdict
from pathlib import Path

from scripts.transit.fetch_prd_osm import overpass_query

REPO_ROOT = Path(__file__).resolve().parents[2]
CACHE_DIR = Path(__file__).resolve().parent / ".cache"
OUT_DIR = REPO_ROOT / "transit" / "data"
SYS_DIR = OUT_DIR / "systems"

RMP_BASE = "https://raw.githubusercontent.com/railmapgen/rmp-gallery/main/public/resources/real_world"

# Curated line metadata per system (bilingual names, opening year, length, max speed, category)
LINE_META: dict[str, dict[str, dict]] = {
    "hong-kong": {
        "isl": {"code": "ISL", "name_en": "Island Line", "name_zh": "港島綫", "color": "#0071CE", "category": "metro", "opened": 1985, "length_km": 16.3, "max_speed_kmh": 80},
        "twl": {"code": "TWL", "name_en": "Tsuen Wan Line", "name_zh": "荃灣綫", "color": "#E2231A", "category": "metro", "opened": 1982, "length_km": 16.0, "max_speed_kmh": 80},
        "ktl": {"code": "KTL", "name_en": "Kwun Tong Line", "name_zh": "觀塘綫", "color": "#00AF41", "category": "metro", "opened": 1979, "length_km": 17.4, "max_speed_kmh": 80},
        "tkl": {"code": "TKL", "name_en": "Tseung Kwan O Line", "name_zh": "將軍澳綫", "color": "#A35EB5", "category": "metro", "opened": 2002, "length_km": 12.3, "max_speed_kmh": 80},
        "tcl": {"code": "TCL", "name_en": "Tung Chung Line", "name_zh": "東涌綫", "color": "#F38B00", "category": "metro", "opened": 1998, "length_km": 31.1, "max_speed_kmh": 135},
        "ael": {"code": "AEL", "name_en": "Airport Express", "name_zh": "機場快綫", "color": "#007078", "category": "airport", "opened": 1998, "length_km": 35.3, "max_speed_kmh": 135},
        "drl": {"code": "DRL", "name_en": "Disneyland Resort Line", "name_zh": "迪士尼綫", "color": "#E777CB", "category": "metro", "opened": 2005, "length_km": 3.3, "max_speed_kmh": 70},
        "eal": {"code": "EAL", "name_en": "East Rail Line", "name_zh": "東鐵綫", "color": "#61B4E4", "category": "commuter", "opened": 1910, "length_km": 47.5, "max_speed_kmh": 120},
        "mol": {"code": "TML", "name_en": "Tuen Ma Line", "name_zh": "屯馬綫", "color": "#9A3820", "category": "metro", "opened": 2021, "length_km": 56.4, "max_speed_kmh": 130},
        "sile": {"code": "SIL", "name_en": "South Island Line", "name_zh": "南港島綫", "color": "#B6BD00", "category": "metro", "opened": 2016, "length_km": 7.4, "max_speed_kmh": 80},
        "hsr": {"code": "XRL", "name_en": "High Speed Rail (XRL)", "name_zh": "廣深港高速鐵路", "color": "#9D968D", "category": "hsr", "opened": 2018, "length_km": 26.0, "max_speed_kmh": 200},
        "lrl": {"code": "LR", "name_en": "Light Rail", "name_zh": "輕鐵", "color": "#CD9700", "category": "light-rail", "opened": 1988, "length_km": 36.2, "max_speed_kmh": 70},
    },
    "gz-foshan": {
        "gz1": {"code": "1", "name_en": "Guangzhou Line 1", "name_zh": "广州地铁1号线", "color": "#F3D03E", "category": "metro", "opened": 1997, "length_km": 18.5, "max_speed_kmh": 80},
        "gz2": {"code": "2", "name_en": "Guangzhou Line 2", "name_zh": "广州地铁2号线", "color": "#00629B", "category": "metro", "opened": 2002, "length_km": 31.8, "max_speed_kmh": 80},
        "gz3": {"code": "3", "name_en": "Guangzhou Line 3", "name_zh": "广州地铁3号线", "color": "#ECA154", "category": "metro", "opened": 2005, "length_km": 74.9, "max_speed_kmh": 120},
        "gz4": {"code": "4", "name_en": "Guangzhou Line 4", "name_zh": "广州地铁4号线", "color": "#00843D", "category": "metro", "opened": 2005, "length_km": 56.3, "max_speed_kmh": 90},
        "gz5": {"code": "5", "name_en": "Guangzhou Line 5", "name_zh": "广州地铁5号线", "color": "#C5003E", "category": "metro", "opened": 2009, "length_km": 41.7, "max_speed_kmh": 90},
        "gz6": {"code": "6", "name_en": "Guangzhou Line 6", "name_zh": "广州地铁6号线", "color": "#80225F", "category": "metro", "opened": 2013, "length_km": 41.7, "max_speed_kmh": 90},
        "gz7": {"code": "7", "name_en": "Guangzhou Line 7", "name_zh": "广州地铁7号线", "color": "#97D700", "category": "metro", "opened": 2016, "length_km": 54.2, "max_speed_kmh": 80},
        "gz8": {"code": "8", "name_en": "Guangzhou Line 8", "name_zh": "广州地铁8号线", "color": "#008C95", "category": "metro", "opened": 2003, "length_km": 33.9, "max_speed_kmh": 80},
        "gz9": {"code": "9", "name_en": "Guangzhou Line 9", "name_zh": "广州地铁9号线", "color": "#71CC98", "category": "metro", "opened": 2017, "length_km": 20.1, "max_speed_kmh": 120},
        "gz10": {"code": "10", "name_en": "Guangzhou Line 10", "name_zh": "广州地铁10号线", "color": "#7D9CC0", "category": "metro", "opened": 2025, "length_km": 19.2, "max_speed_kmh": 80},
        "gz11": {"code": "11", "name_en": "Guangzhou Line 11 (Loop)", "name_zh": "广州地铁11号线 (环线)", "color": "#FFB00A", "category": "metro", "opened": 2024, "length_km": 44.2, "max_speed_kmh": 80},
        "gz12": {"code": "12", "name_en": "Guangzhou Line 12", "name_zh": "广州地铁12号线", "color": "#59621D", "category": "metro", "opened": 2025, "length_km": 37.6, "max_speed_kmh": 80},
        "gz13": {"code": "13", "name_en": "Guangzhou Line 13", "name_zh": "广州地铁13号线", "color": "#8E8C13", "category": "metro", "opened": 2017, "length_km": 28.3, "max_speed_kmh": 100},
        "gz14": {"code": "14", "name_en": "Guangzhou Line 14", "name_zh": "广州地铁14号线", "color": "#81312F", "category": "metro", "opened": 2017, "length_km": 75.4, "max_speed_kmh": 120},
        "gz18": {"code": "18", "name_en": "Guangzhou Line 18 (Express)", "name_zh": "广州地铁18号线 (市域快线)", "color": "#3040B6", "category": "express", "opened": 2021, "length_km": 58.3, "max_speed_kmh": 160},
        "gz21": {"code": "21", "name_en": "Guangzhou Line 21", "name_zh": "广州地铁21号线", "color": "#211747", "category": "express", "opened": 2018, "length_km": 61.5, "max_speed_kmh": 120},
        "gz22": {"code": "22", "name_en": "Guangzhou Line 22 (Express)", "name_zh": "广州地铁22号线 (市域快线)", "color": "#D24C1E", "category": "express", "opened": 2022, "length_km": 18.2, "max_speed_kmh": 160},
        "apm": {"code": "APM", "name_en": "Zhujiang New Town APM", "name_zh": "珠江新城旅客自动输送系统", "color": "#00B5E2", "category": "apm", "opened": 2010, "length_km": 3.9, "max_speed_kmh": 60},
        "fs1": {"code": "GF", "name_en": "Guangfo Line", "name_zh": "广佛线", "color": "#BBD501", "category": "metro", "opened": 2010, "length_km": 39.6, "max_speed_kmh": 80},
        "fs2": {"code": "F2", "name_en": "Foshan Line 2", "name_zh": "佛山地铁2号线", "color": "#F6112E", "category": "metro", "opened": 2021, "length_km": 32.4, "max_speed_kmh": 100},
        "fs3": {"code": "F3", "name_en": "Foshan Line 3", "name_zh": "佛山地铁3号线", "color": "#002DA0", "category": "metro", "opened": 2022, "length_km": 61.3, "max_speed_kmh": 100},
        "ir": {"code": "IR", "name_en": "Guangdong Intercity", "name_zh": "广东城际铁路", "color": "#2559A8", "category": "intercity", "opened": 2020, "length_km": 258.0, "max_speed_kmh": 200},
        "thz1": {"code": "THZ1", "name_en": "Haizhu Tram 1", "name_zh": "海珠有轨电车1号线", "color": "#61C013", "category": "tram", "opened": 2014, "length_km": 7.7, "max_speed_kmh": 70},
        "thp1": {"code": "THP1", "name_en": "Huangpu Tram 1", "name_zh": "黄埔有轨电车1号线", "color": "#C11B20", "category": "tram", "opened": 2020, "length_km": 14.3, "max_speed_kmh": 70},
        "thp2": {"code": "THP2", "name_en": "Huangpu Tram 2", "name_zh": "黄埔有轨电车2号线", "color": "#E50083", "category": "tram", "opened": 2025, "length_km": 4.9, "max_speed_kmh": 70},
        "tnh1": {"code": "TNH1", "name_en": "Nanhai Tram 1", "name_zh": "南海有轨电车1号线", "color": "#60B5E5", "category": "tram", "opened": 2021, "length_km": 14.3, "max_speed_kmh": 70},
    },
    "shenzhen": {
        "sz1": {"code": "1", "name_en": "Shenzhen Line 1 (Luobao)", "name_zh": "深圳地铁1号线", "color": "#00B140", "category": "metro", "opened": 2004, "length_km": 41.0, "max_speed_kmh": 80},
        "sz2": {"code": "2/8", "name_en": "Shenzhen Line 2 / 8", "name_zh": "深圳地铁2号线 / 8号线", "color": "#B94700", "category": "metro", "opened": 2010, "length_km": 60.1, "max_speed_kmh": 80},
        "sz3": {"code": "3", "name_en": "Shenzhen Line 3 (Longgang)", "name_zh": "深圳地铁3号线", "color": "#00A9E0", "category": "metro", "opened": 2010, "length_km": 52.3, "max_speed_kmh": 100},
        "sz4": {"code": "4", "name_en": "Shenzhen Line 4 (Longhua)", "name_zh": "深圳地铁4号线", "color": "#DA291C", "category": "metro", "opened": 2004, "length_km": 31.3, "max_speed_kmh": 80},
        "sz5": {"code": "5", "name_en": "Shenzhen Line 5 (Huanzhong)", "name_zh": "深圳地铁5号线", "color": "#A05EB5", "category": "metro", "opened": 2011, "length_km": 47.4, "max_speed_kmh": 80},
        "sz6": {"code": "6", "name_en": "Shenzhen Line 6 (Guangming)", "name_zh": "深圳地铁6号线", "color": "#00C7B1", "category": "metro", "opened": 2020, "length_km": 49.4, "max_speed_kmh": 100},
        "sz6b": {"code": "6B", "name_en": "Shenzhen Line 6 Branch", "name_zh": "深圳地铁6号线支线", "color": "#168773", "category": "metro", "opened": 2022, "length_km": 6.1, "max_speed_kmh": 120},
        "sz7": {"code": "7", "name_en": "Shenzhen Line 7 (Xili)", "name_zh": "深圳地铁7号线", "color": "#0033A0", "category": "metro", "opened": 2016, "length_km": 32.4, "max_speed_kmh": 80},
        "sz9": {"code": "9", "name_en": "Shenzhen Line 9 (Meilin)", "name_zh": "深圳地铁9号线", "color": "#7B6469", "category": "metro", "opened": 2016, "length_km": 36.2, "max_speed_kmh": 80},
        "sz10": {"code": "10", "name_en": "Shenzhen Line 10", "name_zh": "深圳地铁10号线", "color": "#F8779E", "category": "metro", "opened": 2020, "length_km": 29.3, "max_speed_kmh": 80},
        "sz11": {"code": "11", "name_en": "Shenzhen Line 11 (Airport Express)", "name_zh": "深圳地铁11号线 (机场快线)", "color": "#672146", "category": "express", "opened": 2016, "length_km": 57.3, "max_speed_kmh": 120},
        "sz12": {"code": "12", "name_en": "Shenzhen Line 12", "name_zh": "深圳地铁12号线", "color": "#A192B2", "category": "metro", "opened": 2022, "length_km": 48.6, "max_speed_kmh": 80},
        "sz13": {"code": "13", "name_en": "Shenzhen Line 13", "name_zh": "深圳地铁13号线", "color": "#DE7C00", "category": "express", "opened": 2024, "length_km": 22.4, "max_speed_kmh": 100},
        "sz14": {"code": "14", "name_en": "Shenzhen Line 14 (Express)", "name_zh": "深圳地铁14号线 (东部快线)", "color": "#F2C75C", "category": "express", "opened": 2022, "length_km": 50.3, "max_speed_kmh": 120},
        "sz16": {"code": "16", "name_en": "Shenzhen Line 16", "name_zh": "深圳地铁16号线", "color": "#1E22AA", "category": "metro", "opened": 2022, "length_km": 29.2, "max_speed_kmh": 80},
        "sz20": {"code": "20", "name_en": "Shenzhen Line 20", "name_zh": "深圳地铁20号线", "color": "#88DBDF", "category": "metro", "opened": 2021, "length_km": 8.4, "max_speed_kmh": 120},
    },
}

# Cross-system hub links matched by Chinese station name substring
CROSS_SYSTEM_HUBS: dict[str, dict[str, list[dict]]] = {
    "hong-kong": {
        "羅湖": [{"system": "shenzhen", "station_name": "罗湖", "label": "Cross-border to Shenzhen Metro Line 1 (Luohu)", "lon": 114.1133, "lat": 22.5283}],
        "落馬洲": [{"system": "shenzhen", "station_name": "福田口岸", "label": "Cross-border to Shenzhen Metro Line 4/10 (Futian Checkpoint)", "lon": 114.0659, "lat": 22.5145}],
    },
    "gz-foshan": {
        "深圳机场": [{"system": "shenzhen", "station_name": "机场", "label": "Shenzhen Metro Line 11 (Airport)", "lon": 113.8123, "lat": 22.6393}],
        "深圳机场北": [{"system": "shenzhen", "station_name": "机场北", "label": "Shenzhen Metro Lines 11/20 (Airport North)", "lon": 113.8030, "lat": 22.6606}],
    },
    "shenzhen": {
        "罗湖": [{"system": "hong-kong", "station_name": "羅湖", "label": "Cross-border to HK MTR East Rail Line (Lo Wu)", "lon": 114.1133, "lat": 22.5283}],
        "福田口岸": [{"system": "hong-kong", "station_name": "落馬洲", "label": "Cross-border to HK MTR East Rail Line (Lok Ma Chau)", "lon": 114.0659, "lat": 22.5145}],
        "机场": [{"system": "gz-foshan", "station_name": "深圳机场", "label": "Guangdong Intercity Suishen (Shenzhen Airport)", "lon": 113.8123, "lat": 22.6393}],
        "机场北": [{"system": "gz-foshan", "station_name": "深圳机场北", "label": "Guangdong Intercity Suishen (Shenzhen Airport North)", "lon": 113.8030, "lat": 22.6606}],
    },
}

SYSTEM_OVERVIEW = {
    "gz-foshan": {
        "id": "gz-foshan",
        "name_en": "Guangzhou–Foshan Metro",
        "name_zh": "广佛地铁与广东城际",
        "short_en": "GZ–Foshan",
        "operator": "Guangzhou Metro · FMetro · Guangdong Intercity",
        "type": "metro",
        "opened": 1997,
        "length_km": 845.0,
        "geo_center": [113.2644, 23.1291],
        "geo_zoom": 10.6,
        "attribution": "rmp-gallery data updated on 2026-07-31",
    },
    "shenzhen": {
        "id": "shenzhen",
        "name_en": "Shenzhen Metro",
        "name_zh": "深圳地铁",
        "short_en": "Shenzhen",
        "operator": "Shenzhen Metro Group · MTR (Shenzhen)",
        "type": "metro",
        "opened": 2004,
        "length_km": 595.1,
        "geo_center": [114.0579, 22.5850],
        "geo_zoom": 10.9,
        "attribution": "rmp-gallery data updated on 2026-06-29",
    },
    "hong-kong": {
        "id": "hong-kong",
        "name_en": "Hong Kong MTR",
        "name_zh": "香港港鐵",
        "short_en": "Hong Kong",
        "operator": "MTR Corporation",
        "type": "metro",
        "opened": 1979,
        "length_km": 240.6,
        "geo_center": [114.1450, 22.3350],
        "geo_zoom": 11.1,
        "attribution": "rmp-gallery data updated on 2024-05-18",
    },
    "gd-intercity": {
        "id": "gd-intercity",
        "name_en": "Guangdong Intercity",
        "name_zh": "广东城际铁路",
        "short_en": "GD Intercity",
        "operator": "Guangdong Intercity Railway Operation Co. (Guangzhou Metro Group)",
        "type": "intercity",
        "opened": 2016,
        "length_km": 533.9,
        "geo_center": [113.55, 23.02],
        "geo_zoom": 8.8,
        "attribution": "Schematic topology adapted from railmapgen/rmp-gallery (GPL-3.0).",
    },
}

STATION_NODE_TYPES = {
    "mtr",
    "gzmtr-basic",
    "gzmtr-int",
    "gzmtr-int-2024",
    "foshan-metro-basic",
    "guangdong-intercity-rwy",
    "suzhourt-basic",
    "suzhourt-int",
    "shmetro-int",
}

BADGE_NODE_TYPES = {
    "gzmtr-line-badge",
    "gd-intercity-rwy-line-badge",
    "suzhourt-num-line-badge",
    "shmetro-text-line-badge",
}


def classify_gd_intercity_edge(sx: float, sy: float, tx: float, ty: float) -> str:
    """Assign each Guangdong Intercity segment to one of the 5 operational corridors."""
    mx = (sx + tx) / 2.0
    my = (sy + ty) / 2.0
    if 40 <= mx <= 225 and my <= 570:
        return "gq"
    if (mx <= 120 and my >= 300) or (mx <= 545 and my >= 850):
        return "gzhao"
    if (805 < mx <= 1250 and my < 320) or (1150 <= mx <= 1240 and 300 <= my <= 920) or my > 915:
        return "ss"
    if my < 905 and mx <= 1060:
        return "gzer"
    return "ghui"


def ensure_rmp_file(rmp_name: str) -> dict:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    path = CACHE_DIR / f"{rmp_name}.json"
    if not path.is_file():
        subprocess.run(
            ["curl", "-sSL", "--fail", f"{RMP_BASE}/{rmp_name}.json", "-o", str(path)],
            check=True,
        )
    return json.loads(path.read_text(encoding="utf-8"))


# Bounding boxes (west, south, east, north) for scoping OSM station matches per system
SYSTEM_GEO_BBOX: dict[str, tuple[float, float, float, float]] = {
    "hong-kong": (113.82, 22.15, 114.42, 22.56),
    "shenzhen": (113.72, 22.44, 114.55, 22.86),
    "gz-foshan": (112.35, 22.50, 114.68, 23.98),
}

# Verified WGS-84 coordinates for a few major stations whose OSM representation is a relation/building
# rather than a single railway=station node
STATION_GEO_OVERRIDES: dict[str, dict[str, tuple[float, float]]] = {
    "hong-kong": {
        "香港": (114.1582, 22.2850),
        "葵芳": (114.1279, 22.3570),
        "鑽石山": (114.2016, 22.3400),
    },
    "shenzhen": {
        "落马洲": (114.0659, 22.5145),
        "福田口岸": (114.0659, 22.5145),
    },
}

_OSM_STATIONS_CACHE: list[dict] | None = None


def ensure_osm_stations() -> list[dict]:
    """Load cached Pearl River Delta OSM station/halt elements, fetching via Overpass if absent."""
    global _OSM_STATIONS_CACHE
    if _OSM_STATIONS_CACHE is not None:
        return _OSM_STATIONS_CACHE

    query = """[out:json][timeout:60];
(
  node["railway"~"^(station|halt|tram_stop)$"](22.12,112.35,23.98,114.68);
  way["railway"~"^(station|halt)$"](22.12,112.35,23.98,114.68);
  node["public_transport"="station"]["station"~"^(subway|light_rail|monorail|tram|train)$"](22.12,112.35,23.98,114.68);
);
out center tags;"""
    data = overpass_query(query, "osm_stations.json", force=False)
    _OSM_STATIONS_CACHE = data.get("elements", [])
    return _OSM_STATIONS_CACHE


def _norm_zh(s: str, strip_parens: bool = False) -> str:
    if not s:
        return ""
    if strip_parens:
        s = re.sub(r"[\(（][^)）]*[\)）]", "", s)
    s = re.sub(r"[\s\(\)（）·•\-_/\\]+", "", s)
    s = re.sub(r"(地铁站|地鐵站|轻轨站|輕鐵站|火车站|火車站|高铁站|高鐵站|城际站|城際站|站)$", "", s)
    return s


def _norm_en(s: str, strip_parens: bool = False) -> str:
    if not s:
        return ""
    s = s.lower()
    if strip_parens:
        s = re.sub(r"\([^)]*\)", "", s)
    s = re.sub(r"\b(station|mtr|metro|railway|rail|stop|tram|light rail)\b", "", s)
    s = re.sub(r"[^a-z0-9]+", "", s)
    return s


def _fit_affine(samples: list[tuple[float, float, float, float]]) -> tuple[tuple[float, float, float], tuple[float, float, float]] | None:
    """Fit least-squares 2D affine model (x, y) -> (lon, lat) from (x, y, lon, lat) samples."""
    if len(samples) < 4:
        return None
    # Normal equations for A * c = b where row is [x, y, 1]
    sxx = sxy = sx = syy = sy = n = 0.0
    b_lon = [0.0, 0.0, 0.0]
    b_lat = [0.0, 0.0, 0.0]
    for x, y, lon, lat in samples:
        sxx += x * x
        sxy += x * y
        sx += x
        syy += y * y
        sy += y
        n += 1.0
        b_lon[0] += x * lon
        b_lon[1] += y * lon
        b_lon[2] += lon
        b_lat[0] += x * lat
        b_lat[1] += y * lat
        b_lat[2] += lat

    def solve3(mat: list[list[float]], rhs: list[float]) -> tuple[float, float, float] | None:
        m = [row[:] + [rhs[i]] for i, row in enumerate(mat)]
        for col in range(3):
            piv = max(range(col, 3), key=lambda r: abs(m[r][col]))
            if abs(m[piv][col]) < 1e-12:
                return None
            m[col], m[piv] = m[piv], m[col]
            div = m[col][col]
            for j in range(col, 4):
                m[col][j] /= div
            for r in range(3):
                if r != col:
                    factor = m[r][col]
                    for j in range(col, 4):
                        m[r][j] -= factor * m[col][j]
        return (m[0][3], m[1][3], m[2][3])

    A = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]]
    c_lon = solve3(A, b_lon)
    c_lat = solve3(A, b_lat)
    if not c_lon or not c_lat:
        return None
    return (c_lon, c_lat)


def geocode_system_nodes(
    sys_id: str,
    compact_nodes: list,
    compact_edges: list,
    stations: list[dict],
) -> list[list[float] | None]:
    """Attach WGS-84 [lon, lat] to every station and interpolate virtual bend nodes for morphing."""
    bbox = SYSTEM_GEO_BBOX.get(sys_id)
    if not bbox:
        return [None] * len(compact_nodes)

    w, s, e, n = bbox
    osm_elements = ensure_osm_stations()
    overrides = STATION_GEO_OVERRIDES.get(sys_id, {})

    by_zh: dict[str, list[dict]] = defaultdict(list)
    by_en: dict[str, list[dict]] = defaultdict(list)
    for el in osm_elements:
        lon = el.get("lon") if "lon" in el else (el.get("center") or {}).get("lon")
        lat = el.get("lat") if "lat" in el else (el.get("center") or {}).get("lat")
        if lon is None or lat is None or not (w <= lon <= e and s <= lat <= n):
            continue
        tags = el.get("tags") or {}
        is_tram = tags.get("railway") == "tram_stop" or tags.get("station") == "tram"
        pt = {"lon": float(lon), "lat": float(lat), "is_tram": is_tram}
        seen_zh: set[str] = set()
        seen_en: set[str] = set()
        for k in ("name", "name:zh", "name:zh-Hans", "name:zh-Hant", "name:yue", "alt_name", "official_name", "short_name"):
            val = tags.get(k, "")
            if not val:
                continue
            for part in re.split(r"[;/|]", val):
                for strip_p in (False, True):
                    nz = _norm_zh(part, strip_parens=strip_p)
                    if nz and nz not in seen_zh and any("\u4e00" <= ch <= "\u9fff" for ch in nz):
                        seen_zh.add(nz)
                        by_zh[nz].append(pt)
        for k in ("name:en", "int_name", "name", "alt_name:en"):
            val = tags.get(k, "")
            if not val:
                continue
            for part in re.split(r"[;/|]", val):
                for strip_p in (False, True):
                    ne = _norm_en(part, strip_parens=strip_p)
                    if ne and ne not in seen_en:
                        seen_en.add(ne)
                        by_en[ne].append(pt)

    st_by_id = {st["id"]: st for st in stations}

    def lookup_candidates(zh: str, en: str) -> list[dict]:
        for strip_p in (False, True):
            nz = _norm_zh(zh, strip_parens=strip_p)
            if nz and nz in by_zh:
                return by_zh[nz]
        for strip_p in (False, True):
            ne = _norm_en(en, strip_parens=strip_p)
            if ne and ne in by_en:
                return by_en[ne]
        return []

    # Pass 1: collect unambiguous anchors to fit affine (x, y) -> (lon, lat)
    affine_samples: list[tuple[float, float, float, float]] = []
    node_candidates: dict[int, list[dict]] = {}
    pinned: dict[int, tuple[float, float]] = {}

    for idx, node in enumerate(compact_nodes):
        if node[2] != 1 or not node[3]:
            continue
        x, y = float(node[0]), float(node[1])
        st_id, zh, en, line_list = node[3][0], node[3][1], node[3][2], node[3][3]
        st_obj = st_by_id.get(st_id)
        if st_obj and st_obj.get("geo"):
            lon, lat = float(st_obj["geo"][0]), float(st_obj["geo"][1])
            pinned[idx] = (lon, lat)
            affine_samples.append((x, y, lon, lat))
            continue
        ov = overrides.get(_norm_zh(zh)) or overrides.get(_norm_zh(zh, strip_parens=True))
        if ov:
            pinned[idx] = ov
            affine_samples.append((x, y, ov[0], ov[1]))
            continue
        cands = lookup_candidates(zh, en)
        if not cands:
            continue
        node_candidates[idx] = cands
        # Check if all candidates are tightly clustered (< ~0.01 deg ~ 1 km)
        lons = [c["lon"] for c in cands]
        lats = [c["lat"] for c in cands]
        if max(lons) - min(lons) < 0.015 and max(lats) - min(lats) < 0.015:
            mlon = sum(lons) / len(lons)
            mlat = sum(lats) / len(lats)
            pinned[idx] = (mlon, mlat)
            affine_samples.append((x, y, mlon, mlat))

    affine = _fit_affine(affine_samples)

    def predict(x: float, y: float) -> tuple[float, float] | None:
        if not affine:
            return None
        (a, b, c), (d, e_c, f) = affine
        return (a * x + b * y + c, d * x + e_c * y + f)

    # Pass 2: disambiguate remaining multi-candidate stations using affine prediction + rail type
    for idx, cands in node_candidates.items():
        if idx in pinned:
            continue
        node = compact_nodes[idx]
        x, y = float(node[0]), float(node[1])
        line_list = node[3][3] if node[3] else []
        is_tram_station = bool(line_list) and all(lid.startswith("th") or lid.startswith("tnh") or lid == "lrl" for lid in line_list)
        pred = predict(x, y)
        if pred:
            plon, plat = pred
            best = min(
                cands,
                key=lambda c: ((c["lon"] - plon) ** 2 + (c["lat"] - plat) ** 2)
                + (0.002 if (c["is_tram"] != is_tram_station) else 0.0),
            )
            pinned[idx] = (best["lon"], best["lat"])
        else:
            pinned[idx] = (cands[0]["lon"], cands[0]["lat"])

    # Pass 3: harmonic relaxation on rail + transfer graph for virtual bend nodes & unmatched stations
    adj: dict[int, set[int]] = defaultdict(set)
    rail_nodes: set[int] = set()
    for edge in compact_edges:
        si, ti, _, st_code = edge[0], edge[1], edge[2], edge[3]
        if st_code == "r":
            continue
        adj[si].add(ti)
        adj[ti].add(si)
        rail_nodes.add(si)
        rail_nodes.add(ti)

    coords: dict[int, tuple[float, float]] = dict(pinned)
    unpinned_rail = [idx for idx in rail_nodes if idx not in pinned]

    # Seed unpinned nodes with affine prediction before relaxation so convergence is fast & clean
    for idx in unpinned_rail:
        pred = predict(float(compact_nodes[idx][0]), float(compact_nodes[idx][1]))
        if pred:
            coords[idx] = pred

    for _ in range(120):
        max_delta = 0.0
        for idx in unpinned_rail:
            nbrs = [coords[nb] for nb in adj[idx] if nb in coords]
            if not nbrs:
                continue
            nl = sum(p[0] for p in nbrs) / len(nbrs)
            na = sum(p[1] for p in nbrs) / len(nbrs)
            old = coords.get(idx)
            if old:
                delta = abs(nl - old[0]) + abs(na - old[1])
                if delta > max_delta:
                    max_delta = delta
            coords[idx] = (nl, na)
        if max_delta < 1e-6:
            break

    # Populate station.geo and parallel schematic.nodeGeo
    node_geo: list[list[float] | None] = [None] * len(compact_nodes)
    for idx, (lon, lat) in coords.items():
        node_geo[idx] = [round(lon, 5), round(lat, 5)]

    # Ensure every station node (even isolated ones) has a geo point via affine fallback
    for idx, node in enumerate(compact_nodes):
        if node[2] == 1 and node[3]:
            if node_geo[idx] is None:
                pred = predict(float(node[0]), float(node[1]))
                if pred:
                    node_geo[idx] = [round(pred[0], 5), round(pred[1], 5)]
            st_obj = st_by_id.get(node[3][0])
            if st_obj and node_geo[idx] is not None:
                st_obj["geo"] = node_geo[idx]

    matched_st = sum(1 for idx in pinned if compact_nodes[idx][2] == 1)
    total_st = len(stations)
    print(f"  [geocode] {sys_id}: {matched_st}/{total_st} stations matched directly, {len(unpinned_rail)} bend/infill nodes interpolated")
    return node_geo


def is_in_static_legend(sys_id: str, x: float, y: float) -> bool:
    if sys_id == "hong-kong":
        return x < -120 and y > 335
    if sys_id == "shenzhen":
        return (
            y > 585
            or y < -760
            or x < -1245
            or x > 655
            or (x > -450 and y > 540)
            or (x > -10 and y > 290)
        )
    if sys_id == "gz-foshan":
        return (
            y > 1130
            or y < -1040
            or (x > 850 and y < -680)
            or (-980 <= x <= -890 and -1060 <= y <= -900)
        )
    if sys_id == "gd-intercity":
        return (
            y > 1490
            or y < -200
            or (x > 1340 and y < 60)
        )
    return False


def clean_name(raw: str) -> str:
    text = " ".join(str(raw or "").replace("\u3000", " ").replace("\n", " ").split()).strip()
    return text.lstrip("\\/").strip()


def compile_rmp_system(sys_id: str, rmp_name: str) -> dict:
    raw = ensure_rmp_file(rmp_name)
    graph = raw["graph"]
    meta_lines = LINE_META[sys_id]
    cross_hubs = CROSS_SYSTEM_HUBS.get(sys_id, {})

    # First pass: keep non-legend visible nodes
    kept_nodes = []
    node_idx_by_key: dict[str, int] = {}
    node_by_key: dict[str, dict] = {}

    for n in graph["nodes"]:
        a = n["attributes"]
        if a.get("visible") is False:
            continue
        x = round(float(a.get("x", 0)), 1)
        y = round(float(a.get("y", 0)), 1)
        if is_in_static_legend(sys_id, x, y):
            continue
        ntype = a.get("type", "virtual")
        if ntype in ("image", "master", "london-arrow"):
            continue
        # Snap displaced intersection stations to their exact line crossing
        if sys_id == "gz-foshan":
            if n["key"] == "stn_ok5AHQ_NZM":  # Chebei: Line 4 (x=285) x Line 13 (y=55)
                a["x"], a["y"] = 285.0, 55.0
            elif n["key"] == "stn_-3ksaMGIGj":  # Chen Clan Academy: Line 8 (x=-735) x Line 1 (y=105)
                a["x"], a["y"] = -735.0, 105.0
            elif n["key"] == "stn_6Gwp2cTliz":  # Ouzhuang: Line 6 (x+y=-335) x Line 5 (y=15)
                a["x"], a["y"] = -350.0, 15.0
            elif n["key"] == "stn_HP46Dvzzsm":  # Shahe: Line 6 (x+y=-335) x Line 11 (y=-60)
                a["x"], a["y"] = -275.0, -60.0
            elif n["key"] == "stn_JzELH1Cql-":  # HEMC South: Line 12 (y-x=191.2) x Line 7 (x+y=895)
                a["x"], a["y"] = 351.9, 543.1
            elif n["key"] == "stn_Z_99dO_KBe":  # Hanxi Changlong: Line 3 (y-x=710) x Line 7 (y=621.6)
                a["x"], a["y"] = -88.4, 621.6
            elif n["key"] == "stn_Sz60J4IGVT":  # Nancun Wanbo: Line 18 (y-x=530) x Line 7 (y=621.6)
                a["x"], a["y"] = 91.6, 621.6
            elif n["key"] == "stn_CePIkVI_Ow":  # Chisha: Line 11 (x+y=425) x Line 12 (y=355)
                a["x"], a["y"] = 70.0, 355.0
            elif n["key"] == "stn_Uu9iH2oCyF":  # Yuzhu: Line 13 (y-x=-295) x Line 5 (y=155)
                a["x"], a["y"] = 450.0, 155.0
            elif n["key"] == "stn_B4JpXeSXcf":  # Guangzhou East: snap to Line 3 (x=-150) x Line 11 (y=-60)
                a["x"], a["y"] = -150.0, -60.0
            elif n["key"] == "stn_JxPdnuD096":  # Wuyangcun: snap to Line 5 (y=155) x Line 10 (x+y=-135)
                a["x"], a["y"] = -290.0, 155.0
            elif n["key"] == "stn_yoBD7mLfYi":  # Cultural Park: snap to Line 6 (y=220) x Line 8 (y-x=870)
                a["x"], a["y"] = -650.0, 220.0
            elif n["key"] == "stn_npL9nw9TJM":  # Haizhu Square: snap to Line 6 (y=220) x Line 2 (y-x=750)
                a["x"], a["y"] = -530.0, 220.0
            elif n["key"] == "stn_-xSvEcF72g":  # Haibang: snap to Line 3 (y=683) x Line 4 (y-x=170)
                a["x"], a["y"] = 513.0, 683.0
            elif n["key"] == "stn_Ah59zdNbxH":  # Panyu Square: snap to Line 3 (y=683) x Line 18 (y-x=530)
                a["x"], a["y"] = 153.0, 683.0
            elif n["key"] == "stn_MDB_bzL20d":  # Pazhou: snap to Line 8 (y=290) x Line 11 (x+y=425)
                a["x"], a["y"] = 135.0, 290.0
            elif n["key"] == "stn_vChm3FOteS":  # Fangcun: snap to Line 1 (x=-760) x Line 11 (y-x=1075)
                a["x"], a["y"] = -760.0, 315.0
            elif n["key"] == "misc_node_YkwAMjofcP":  # Line 22 bend south of Fangcun: keep vertical shaft + 45° bend
                a["x"], a["y"] = -820.0, 380.0
            elif n["key"] == "stn_IUqd4mcnlQ":  # Xilang: snap to Guangfo (y=435) x Line 22 (y-x=1205.5)
                a["x"], a["y"] = -770.5, 435.0
            elif n["key"] == "stn_iQ8VDrwUkp":  # Julong: snap to Line 8 (x=-735) x Line 12 (y=-194)
                a["x"], a["y"] = -735.0, -194.0
            elif n["key"] == "stn_aCySd9fBG9":  # Yantang: snap to Line 3 (x=-150) x Line 6 (y=-100)
                a["x"], a["y"] = -150.0, -100.0
            elif n["key"] == "stn_pBE687APug":  # Tiyu Xilu: snap to Line 3 (x=-150) x Line 1 (y=61)
                a["x"], a["y"] = -150.0, 61.0
            elif n["key"] == "stn_TuWf7zn6ek":  # Zhujiang New Town: snap to Line 3 (x=-150) x Line 5 (y=155)
                a["x"], a["y"] = -150.0, 155.0
            elif n["key"] == "stn__dMImEHLt_":  # Dongxiaonan: snap to Line 2 (x=-435) x Line 10 (y=450)
                a["x"], a["y"] = -435.0, 450.0
            elif n["key"] == "stn_3baT5Uo5nM":  # Nanzhou: snap to Line 2 (x=-435) x Guangfo (y=490)
                a["x"], a["y"] = -435.0, 490.0
            elif n["key"] == "stn_nR3BRVpkYJ":  # Gongyuanqian: snap to Line 2 (x=-620) x Line 1 (y=105)
                a["x"], a["y"] = -620.0, 105.0
            elif n["key"] == "stn_2pw5xzTaIq":  # Changgang: snap to Line 2 (x=-435) x Line 8 (y=345)
                a["x"], a["y"] = -435.0, 345.0
            elif n["key"] == "stn_L8_-_8fygk":  # Dongping: snap to Foshan Line 3 (x=-915) x Guangfo (y=790)
                a["x"], a["y"] = -915.0, 790.0
            elif n["key"] == "stn_LXb1bx8_Fo":  # Chebeinan: snap to Line 4 (x=285) x Line 5 (y=155)
                a["x"], a["y"] = 285.0, 155.0
            elif n["key"] == "stn_zGMatHAfZh":  # Xiangxue Tram: center directly above Xiangxue Metro (725, -135)
                a["x"], a["y"] = 725.0, -145.0
            elif n["key"] == "stn_exHDoc-E9j":  # Luogang Children's Palace: nudge left to clear Xiangxue Tram label
                a["x"] = 674.0
        node_idx_by_key[n["key"]] = len(kept_nodes)
        node_by_key[n["key"]] = n
        kept_nodes.append(n)

    if sys_id == "gz-foshan":
        v_node = {"key": "misc_node_l1_gze_bend", "attributes": {"type": "virtual", "x": -100.0, "y": -49.0}}
        node_idx_by_key[v_node["key"]] = len(kept_nodes)
        node_by_key[v_node["key"]] = v_node
        kept_nodes.append(v_node)

    # Second pass: compile compact edges and infer station -> line membership
    # Redirect unnamed tram/APM terminus stubs directly onto their real station nodes
    EDGE_NODE_REDIRECTS: dict[str, dict[str, str]] = {
        "gz-foshan": {
            "stn_FF5Gi753Ce": "stn_zGMatHAfZh",  # THP2 -> Xiangxue Subway Station (unified with THP1)
            "stn_TXWHeFePu1": "stn_d4DJZXxiy0",  # APM north terminus -> Linhexi
            "stn_9FKkTB8us9": "stn_c3R6pBNnAj",  # APM south terminus -> Canton Tower
        },
    }
    redirects = EDGE_NODE_REDIRECTS.get(sys_id, {})

    # Pre-count parallel track edges between the same unordered node pair so we can preserve
    # compact parallel separation while stripping oversized gzmtr-int-2024 box offsets.
    pair_track_counts: dict[tuple[str, str], int] = defaultdict(int)
    node_edge_deg: dict[str, int] = defaultdict(int)
    for e in graph["edges"]:
        a = e["attributes"]
        if a.get("visible") is False:
            continue
        src_k = redirects.get(e["source"], e["source"])
        tgt_k = redirects.get(e["target"], e["target"])
        if src_k == tgt_k:
            continue
        if src_k not in node_idx_by_key or tgt_k not in node_idx_by_key:
            continue
        sa_pos = node_by_key[src_k]["attributes"]
        ta_pos = node_by_key[tgt_k]["attributes"]
        if abs(float(sa_pos.get("x", 0)) - float(ta_pos.get("x", 0))) < 0.5 and abs(float(sa_pos.get("y", 0)) - float(ta_pos.get("y", 0))) < 0.5:
            continue
        style = a.get("style", "single-color")
        if style in ("mtr-paid-area", "mtr-unpaid-area", "gzmtr-virtual-int"):
            if sa_pos.get("type", "virtual") not in STATION_NODE_TYPES or ta_pos.get("type", "virtual") not in STATION_NODE_TYPES:
                continue
        node_edge_deg[src_k] += 1
        node_edge_deg[tgt_k] += 1
        if style not in ("river", "mtr-paid-area", "mtr-unpaid-area", "gzmtr-virtual-int"):
            pair_track_counts[(min(src_k, tgt_k), max(src_k, tgt_k))] += 1

    station_lines: dict[str, set[str]] = defaultdict(set)
    line_edge_counts: dict[str, int] = defaultdict(int)
    line_node_pts: dict[str, list[tuple[float, float]]] = defaultdict(list)
    compact_edges = []

    for e in graph["edges"]:
        a = e["attributes"]
        if a.get("visible") is False:
            continue
        src_k = redirects.get(e["source"], e["source"])
        tgt_k = redirects.get(e["target"], e["target"])
        if src_k == tgt_k:
            continue
        if src_k not in node_idx_by_key or tgt_k not in node_idx_by_key:
            continue
        sa_pos = node_by_key[src_k]["attributes"]
        ta_pos = node_by_key[tgt_k]["attributes"]
        if abs(float(sa_pos.get("x", 0)) - float(ta_pos.get("x", 0))) < 0.5 and abs(float(sa_pos.get("y", 0)) - float(ta_pos.get("y", 0))) < 0.5:
            # Drop zero-length self-loop artifact edges (render as stray round dots)
            continue

        geom = a.get("type", "diagonal")
        gcfg = a.get(geom) or {}
        style = a.get("style", "single-color")
        scfg = a.get(style) or {}

        # Drop orphaned transfer stubs whose source or target is not a real station node
        # (e.g., intercity out-of-station connectors to filtered-out Dongguan/Shenzhen metro nodes)
        if style in ("mtr-paid-area", "mtr-unpaid-area", "gzmtr-virtual-int"):
            if sa_pos.get("type", "virtual") not in STATION_NODE_TYPES or ta_pos.get("type", "virtual") not in STATION_NODE_TYPES:
                continue

        # Normalize edge style & lineId
        color_arr = scfg.get("color") or (a.get("single-color") or {}).get("color")
        raw_lid = color_arr[1].lower() if isinstance(color_arr, list) and len(color_arr) >= 3 else ""
        hex_col = color_arr[2] if isinstance(color_arr, list) and len(color_arr) >= 3 else ""

        # Classify compact style code:
        # 'm'=metro, 'r'=river, 't'=tram/light-rail, 'i'=intercity, 'l'=loop, 'p'=paid-transfer, 'u'=unpaid-transfer, 'd'=dashed-race
        if style == "river":
            st_code = "r"
            lid = ""
            hex_col = ""
            width = round(float(scfg.get("width", 20)), 1)
        elif style == "mtr-paid-area":
            if sys_id == "gd-intercity":
                # GD Intercity uses mtr-paid-area rectangles as Metro/Airport callout frames
                # whose inner Metro badges aren't part of the Intercity line list.
                continue
            st_code = "p"
            lid = ""
            hex_col = ""
            width = 0
        elif style in ("mtr-unpaid-area", "gzmtr-virtual-int"):
            if sys_id == "gd-intercity":
                continue
            st_code = "u"
            lid = ""
            hex_col = ""
            width = 0
        elif style == "gd-intercity-rwy":
            st_code = "i"
            lid = "ir" if "ir" in meta_lines else raw_lid
            hex_col = meta_lines.get(lid, {}).get("color", hex_col or "#2559A8")
            width = 0
        elif style == "gzmtr-loop":
            st_code = "l"
            lid = raw_lid if raw_lid in meta_lines else "gz11"
            hex_col = meta_lines.get(lid, {}).get("color", hex_col or "#FFB00A")
            width = 0
        elif style in ("mtr-light-rail", "chongqingrt-line-badge"):
            st_code = "t"
            lid = raw_lid if raw_lid in meta_lines else ""
            hex_col = meta_lines.get(lid, {}).get("color", hex_col or "#999999")
            width = 0
        elif style == "mtr-race-days":
            st_code = "d"
            lid = raw_lid if raw_lid in meta_lines else "eal"
            hex_col = meta_lines.get(lid, {}).get("color", hex_col or "#61B4E4")
            width = 0
        else:
            st_code = "m"
            if sys_id == "gd-intercity" and raw_lid == "gdcj":
                sa = node_by_key[src_k]["attributes"]
                ta = node_by_key[tgt_k]["attributes"]
                lid = classify_gd_intercity_edge(
                    float(sa.get("x", 0)), float(sa.get("y", 0)),
                    float(ta.get("x", 0)), float(ta.get("y", 0)),
                )
            else:
                lid = raw_lid if raw_lid in meta_lines else ""
            hex_col = meta_lines.get(lid, {}).get("color", hex_col or "#999999")
            width = 0

        if lid and lid in meta_lines:
            line_edge_counts[lid] += 1
            station_lines[src_k].add(lid)
            station_lines[tgt_k].add(lid)
            line_node_pts[lid].append((float(sa_pos.get("x", 0)), float(sa_pos.get("y", 0))))
            line_node_pts[lid].append((float(ta_pos.get("x", 0)), float(ta_pos.get("y", 0))))

        sf = 0 if (gcfg.get("startFrom") or "from") == "from" else 1
        of1 = round(float(gcfg.get("offsetFrom", 0)), 1)
        of2 = round(float(gcfg.get("offsetTo", 0)), 1)
        # Targeted upstream RMP Guangzhou offset typos (kinks/spurs at Gongyuanqian, Xilang, Dongping, HEMC S.)
        if sys_id == "gz-foshan":
            if src_k == "stn_JNVkF-NEmT" and tgt_k == "stn_nR3BRVpkYJ":
                of2 = 0.0  # Sun Yat-sen Memorial Hall -> Gongyuanqian (Line 2)
            elif src_k == "stn_ZFScI8fEPI" and tgt_k == "stn_IUqd4mcnlQ":
                of2 = 0.0  # Huadiwan/Huwei -> Xilang (Line 10)
            elif src_k == "stn_IUqd4mcnlQ" and tgt_k == "stn_tVVkZmeXIb":
                sf = 1
                of1 = 0.0
                of2 = 0.0  # Xilang -> Kengkou (Line 1 terminates cleanly at Xilang)
            elif src_k == "stn_ZVIOJC9UrG" and tgt_k == "stn_bWOjlfO8XO":
                of2 = 0.0  # Shibi -> Guangzhou South (remove Line 2 -8px jog)
            elif src_k == "stn_JzELH1Cql-" and tgt_k in ("stn_JGNw1piaSN", "stn_YpuZNtyKA-"):
                if lid == "gz12":
                    sf = 0
                    of1 = 0.0
                    of2 = -15.0  # HEMC South -> HEMC North (Line 12: exact 45° continuation)
                else:
                    sf = 1
                    of1 = 15.0
                    of2 = 0.0  # HEMC South <-> HEMC North / Xinzao (Line 4: straight 45° parallel 15px from Line 12)
            elif src_k == "stn_JzELH1Cql-" and tgt_k in ("stn_6QA2icKp5t", "stn_pIlbz1L9oL"):
                of1 = 0.0  # HEMC South Line 7 centered on (351.9, 543.1)
            elif src_k == "stn_wl4LydvWgs" and tgt_k == "stn_p5YfiILhAo":
                of1 = 0.0  # Jiahewanggang: terminate Line 2 cleanly at pill without overshoot
            elif src_k in ("stn_ok5AHQ_NZM", "stn_-3ksaMGIGj", "stn_6Gwp2cTliz", "stn_HP46Dvzzsm", "stn__dMImEHLt_", "stn_3baT5Uo5nM", "stn_nR3BRVpkYJ", "stn_2pw5xzTaIq", "stn_L8_-_8fygk", "stn_LXb1bx8_Fo"):
                of1 = 0.0  # Snapped exact vertical x horizontal intersections
                of2 = 0.0
            elif tgt_k in ("stn_ok5AHQ_NZM", "stn_-3ksaMGIGj", "stn_6Gwp2cTliz", "stn_HP46Dvzzsm", "stn__dMImEHLt_", "stn_3baT5Uo5nM", "stn_nR3BRVpkYJ", "stn_2pw5xzTaIq", "stn_L8_-_8fygk", "stn_LXb1bx8_Fo"):
                of1 = 0.0
                of2 = 0.0
            elif src_k == "stn_B4JpXeSXcf":
                of1 = 0.0  # Guangzhou East snapped to (-150, -60)
            elif tgt_k == "stn_B4JpXeSXcf":
                of1 = 0.0
                of2 = 0.0  # Line 1, Line 3 & Line 11 all terminate/cross centered at (-150, -60)
            elif src_k in ("stn_JxPdnuD096", "stn_yoBD7mLfYi", "stn_npL9nw9TJM", "stn_-xSvEcF72g", "stn_Ah59zdNbxH", "stn_MDB_bzL20d", "stn_vChm3FOteS", "stn_IUqd4mcnlQ", "stn_iQ8VDrwUkp", "stn_aCySd9fBG9", "stn_pBE687APug", "stn_TuWf7zn6ek", "stn_Z_99dO_KBe", "stn_Sz60J4IGVT", "stn_CePIkVI_Ow", "stn_Uu9iH2oCyF"):
                of1 = 0.0  # Snapped intersection stations: zero outgoing offset
                if tgt_k in ("stn_Z_99dO_KBe", "stn_Sz60J4IGVT", "stn_CePIkVI_Ow", "stn_Uu9iH2oCyF"):
                    of2 = 0.0
            elif tgt_k in ("stn_JxPdnuD096", "stn_yoBD7mLfYi", "stn_npL9nw9TJM", "stn_-xSvEcF72g", "stn_Ah59zdNbxH", "stn_MDB_bzL20d", "stn_vChm3FOteS", "stn_IUqd4mcnlQ", "stn_iQ8VDrwUkp", "stn_aCySd9fBG9", "stn_pBE687APug", "stn_TuWf7zn6ek", "stn_Z_99dO_KBe", "stn_Sz60J4IGVT", "stn_CePIkVI_Ow", "stn_Uu9iH2oCyF"):
                of2 = 0.0
        if st_code in ("p", "u"):
            # Transfer connectors should always join station-center to station-center
            of1 = 0.0
            of2 = 0.0
        rcf = round(float(gcfg.get("roundCornerFactor", 10)), 1)
        geom_code = {"diagonal": "d", "perpendicular": "p", "ro-perp": "r"}.get(geom, "s")
        if sys_id == "gz-foshan" and src_k == "stn_9GIywIX0hz" and tgt_k == "stn_B4JpXeSXcf":
            # Line 1: go up past Tianhe Sports Center with a smooth rounded 90° corner to y=-49,
            # then bend 45° up-left into Guangzhou East (-150, -60)
            v_idx = node_idx_by_key["misc_node_l1_gze_bend"]
            compact_edges.append([node_idx_by_key[src_k], v_idx, "p", st_code, lid, hex_col, 1, 0.0, 0.0, 12.0, width])
            compact_edges.append([v_idx, node_idx_by_key[tgt_k], "d", st_code, lid, hex_col, 0, 0.0, 0.0, 10.0, width])
            continue
        if st_code in ("p", "u") and (geom_code == "r" or src_k == "stn_MDB_bzL20d"):
            # Avoid 45-degree rotated-perpendicular arches on short dashed transfer connectors
            geom_code = "s"
        # Guangzhou South -> Panyu dashed transfer: attach straight from right end of GZ South L-pill (+21, 0)
        if sys_id == "gz-foshan" and src_k == "stn_bWOjlfO8XO" and tgt_k == "stn_eSrI9lA5rf":
            geom_code = "p"
            sf = 1
            of1 = 0.0
            of2 = 21.0

        compact_edges.append([
            node_idx_by_key[src_k],
            node_idx_by_key[tgt_k],
            geom_code,
            st_code,
            lid,
            hex_col,
            sf,
            of1,
            of2,
            rcf,
            width,
        ])

    # Inherit line ID on any metro edge whose upstream color used another city's swatch (e.g. Foshan Line 3
    # Dunhou <-> Foshan Railway Station accidentally tagged with Shenzhen Line 7's swatch)
    key_by_node_idx = {idx: k for k, idx in node_idx_by_key.items()}
    for ce in compact_edges:
        if ce[3] == "m" and not ce[4]:
            sk = key_by_node_idx.get(ce[0], "")
            tk = key_by_node_idx.get(ce[1], "")
            shared = station_lines.get(sk, set()) & station_lines.get(tk, set())
            if len(shared) == 1:
                inferred_lid = next(iter(shared))
                ce[4] = inferred_lid
                ce[5] = meta_lines.get(inferred_lid, {}).get("color", ce[5])

    # Third pass: build compact schematic nodes + canonical stations list
    # Pre-index small/medium text nodes so unnamed station nodes (whose labels were
    # placed as separate text elements to dodge dense tracks, e.g. Lo Wu, Shenzhen North)
    # inherit their exact Chinese/English names automatically.
    SKIP_LABEL_TEXTS = {"停止对外服务", "Service Suspended", "暂停服务", "未开通", "地铁", "Metro", "(", ")", "（", "）", "[", "]"}
    text_candidates = []
    for idx_n, n in enumerate(kept_nodes):
        a = n["attributes"]
        if a.get("type") != "text":
            continue
        cfg = a.get("text") or {}
        content = clean_name(cfg.get("content", ""))
        fsize = float(cfg.get("fontSize", 10))
        if content and fsize < 14 and len(content) <= 32 and content not in SKIP_LABEL_TEXTS:
            text_candidates.append({
                "idx": idx_n,
                "x": round(float(a.get("x", 0)), 1),
                "y": round(float(a.get("y", 0)), 1),
                "content": content,
                "is_cjk": any("\u4e00" <= ch <= "\u9fff" for ch in content),
                "used": False,
            })

    def match_nearby_labels(sx: float, sy: float, max_dist: float = 52.0) -> tuple[str, str]:
        near = []
        for tc in text_candidates:
            if tc["used"]:
                continue
            d = ((tc["x"] - sx) ** 2 + (tc["y"] - sy) ** 2) ** 0.5
            if d <= max_dist:
                near.append((d, tc))
        near.sort(key=lambda item: item[0])
        zh_found, en_found = "", ""
        for _, tc in near:
            if tc["is_cjk"] and not zh_found:
                zh_found = tc["content"]
                tc["used"] = True
            elif not tc["is_cjk"] and not en_found:
                en_found = tc["content"]
                tc["used"] = True
            if zh_found and en_found:
                break
        return zh_found, en_found

    # Merge 0-edge dummy label station nodes into their nearest unnamed connected station node
    # (RMP Guangzhou uses 0-edge basic nodes as displaced labels for gzmtr-int-2024 & intercity nodes
    # like Kuiqi Lu, Jiufo, Panyu, Guicheng, Shayuan, Modiesha, Yuancun, Wanshengwei, etc.)
    unnamed_connected_stations = []
    zero_edge_named_stations = []
    for n in kept_nodes:
        a = n["attributes"]
        ntype = a.get("type", "virtual")
        if ntype not in STATION_NODE_TYPES:
            continue
        cfg = a.get(ntype) or {}
        names = cfg.get("names") or ["", ""]
        zh = clean_name(names[0]) if len(names) > 0 else ""
        en = clean_name(names[1]) if len(names) > 1 else ""
        x = round(float(a.get("x", 0)), 1)
        y = round(float(a.get("y", 0)), 1)
        if node_edge_deg.get(n["key"], 0) == 0 and (zh or en):
            zero_edge_named_stations.append((n["key"], x, y, zh, en, cfg.get("nameOffsetX"), cfg.get("nameOffsetY")))
        elif node_edge_deg.get(n["key"], 0) > 0 and not zh and not en:
            unnamed_connected_stations.append((n["key"], x, y))

    adopted_labels: dict[str, tuple[str, str, str | None, str | None]] = {}
    dropped_proxy_keys: set[str] = set()
    used_unnamed: set[str] = set()
    for pkey, px, py, zh, en, pox, poy in zero_edge_named_stations:
        best_key = None
        best_dist = 65.0
        for ukey, ux, uy in unnamed_connected_stations:
            if ukey in used_unnamed:
                continue
            d = ((px - ux) ** 2 + (py - uy) ** 2) ** 0.5
            if d < best_dist:
                best_dist = d
                best_key = ukey
        if best_key is not None:
            adopted_labels[best_key] = (zh, en, pox, poy)
            used_unnamed.add(best_key)
            dropped_proxy_keys.add(pkey)

    # Compact node format: [x, y, kind, payload]
    # kind: 0=virtual, 1=station, 2=line-badge, 3=annotation-text
    compact_nodes = []
    stations = []
    min_x, max_x = float("inf"), float("-inf")
    min_y, max_y = float("inf"), float("-inf")

    for idx_n, n in enumerate(kept_nodes):
        a = n["attributes"]
        x = round(float(a.get("x", 0)), 1)
        y = round(float(a.get("y", 0)), 1)
        min_x, max_x = min(min_x, x), max(max_x, x)
        min_y, max_y = min(min_y, y), max(max_y, y)
        ntype = a.get("type", "virtual")
        cfg = a.get(ntype) or {}

        if n["key"] in dropped_proxy_keys:
            compact_nodes.append([x, y, 0, None])
            continue

        if ntype in STATION_NODE_TYPES:
            names = cfg.get("names") or ["", ""]
            zh = clean_name(names[0]) if len(names) > 0 else ""
            en = clean_name(names[1]) if len(names) > 1 else ""
            adopted_ox, adopted_oy = None, None

            if not zh and not en and n["key"] in adopted_labels:
                zh, en, adopted_ox, adopted_oy = adopted_labels[n["key"]]

            if not zh and not en:
                zh, en = match_nearby_labels(x, y)

            if not zh and not en:
                # Unnamed decorative / turn dot
                compact_nodes.append([x, y, 0, None])
                continue

            # Gather line membership from both incident edges and node transfer/color attrs
            lset = set(station_lines.get(n["key"], set()))
            col_attr = cfg.get("color")
            if isinstance(col_attr, list) and len(col_attr) >= 2 and col_attr[1].lower() in meta_lines:
                lset.add(col_attr[1].lower())
            if ntype == "guangdong-intercity-rwy" and "ir" in meta_lines:
                lset.add("ir")
            for tgrp in cfg.get("transfer") or []:
                if not isinstance(tgrp, list):
                    continue
                for item in tgrp:
                    if isinstance(item, list) and len(item) >= 2:
                        cand = str(item[1]).lower()
                        if cand in meta_lines:
                            lset.add(cand)

            # Sort lines deterministically according to LINE_META order
            order = list(meta_lines.keys())
            line_list = sorted(lset, key=lambda lid: order.index(lid) if lid in order else 999)
            is_interchange = (
                len(line_list) > 1
                or ntype in ("gzmtr-int", "gzmtr-int-2024", "suzhourt-int")
                or bool(cfg.get("interchange"))
            )
            is_ir = ntype == "guangdong-intercity-rwy"

            # Attach cross-system hub links if station matches
            transfers = []
            geo_pt = None
            for match_zh, links in cross_hubs.items():
                if match_zh == zh or (len(match_zh) >= 3 and match_zh in zh):
                    for lk in links:
                        transfers.append({k: v for k, v in lk.items() if k not in ("lon", "lat")})
                        if not geo_pt and "lon" in lk and "lat" in lk:
                            geo_pt = [lk["lon"], lk["lat"]]

            st_id = n["key"]
            st_record = {
                "id": st_id,
                "name_en": en or zh,
                "name_zh": zh,
                "lines": line_list,
                "interchange": is_interchange,
                "x": x,
                "y": y,
            }
            if cfg.get("stationCode"):
                st_record["code"] = f"{cfg.get('lineCode', '')}{cfg.get('stationCode', '')}"
            if transfers:
                st_record["transfers"] = transfers
            if geo_pt:
                st_record["geo"] = geo_pt
            stations.append(st_record)

            ox = adopted_ox or cfg.get("nameOffsetX") or "right"
            oy = adopted_oy or cfg.get("nameOffsetY") or "middle"
            if sys_id == "gz-foshan":
                if n["key"] == "stn_9f9AmP7nYr":
                    ox = "left"  # Xiankeng: shift label left to clear Luogang Children's Palace
                elif n["key"] == "stn_IwxKyUeD0H":
                    ox, oy = "right", "top"  # Civic Square: shift label up to clear Xiankeng
                elif n["key"] in ("stn_1TmNB1EQuF", "stn_O8Gy7l3fPw"):
                    ox, oy = "left", "middle"  # Changshou Lu & Shachong: left of station pill
                elif n["key"] == "stn_9Deqr3cwXC":
                    ox, oy = "right", "top"  # Shayuan: top-right corner clear of Line 8
                elif n["key"] == "stn_npL9nw9TJM":
                    ox, oy = "right", "top"  # Haizhu Square: shifted right a bit
                elif n["key"] == "stn_B4JpXeSXcf":
                    ox, oy = "left", "top"  # Guangzhou East: top-left corner of intersection
                elif n["key"] == "stn_5xz00gb4Dx":
                    ox, oy = "right", "bottom"  # Subway Chencun: bottom-right corner
                elif n["key"] == "stn_jtZ5VBN81W":
                    ox, oy = "left", "top"  # IC Guangzhoubaiyun: left (above dashed line)
                elif n["key"] in ("stn_ScFTIzMKo7", "stn_Vo3ZByLr2A", "stn_6Gwp2cTliz", "stn_JxPdnuD096"):
                    ox, oy = "right", "bottom"  # Metro Guangzhou Baiyun Station, Guicheng, Ouzhuang, Wuyangcun: bottom-right
                elif n["key"] in ("stn_Uu9iH2oCyF", "stn_yoBD7mLfYi", "stn_Z_99dO_KBe", "stn_Sz60J4IGVT", "stn_vChm3FOteS", "stn_aCySd9fBG9", "stn__dMImEHLt_", "stn_3baT5Uo5nM", "stn_nR3BRVpkYJ", "stn_L8_-_8fygk", "stn_LXb1bx8_Fo"):
                    ox, oy = "right", "top"  # Top-right off tracks
                elif n["key"] in ("stn_iQ8VDrwUkp", "stn_pBE687APug", "stn_TuWf7zn6ek", "stn_MDB_bzL20d", "stn_HP46Dvzzsm", "stn_2pw5xzTaIq"):
                    ox, oy = "left", "top"  # Top-left off tracks
                elif n["key"] in ("stn_Ry9-eC1ZNM", "stn_uQKE2wPPZ0", "stn_mlgedV8gsh"):
                    ox, oy = "left", "bottom"  # Jiangtai Road, Wufeng, Huadiwan: bottom-left clear of tracks
            rot = int(cfg.get("rotate") or 0)
            # Payload: [st_id, zh, en, line_list, is_interchange, ox, oy, rot, is_ir]
            compact_nodes.append([
                x, y, 1,
                [st_id, zh, en, line_list, 1 if is_interchange else 0, ox[0], oy[0], rot, 1 if is_ir else 0],
            ])
        elif ntype in BADGE_NODE_TYPES:
            col_attr = cfg.get("color") or []
            lid = col_attr[1].lower() if len(col_attr) >= 2 else ""
            hex_col = meta_lines.get(lid, {}).get("color") or (col_attr[2] if len(col_attr) >= 3 else "#666666")
            if ntype == "suzhourt-num-line-badge":
                label = str(cfg.get("num", "")).strip()
            elif ntype == "gd-intercity-rwy-line-badge":
                names = cfg.get("names") or [""]
                raw_lbl = clean_name(names[0])
                # Compact intercity corridor tags (e.g. 广州东环城际 -> 东环, 广惠城际 -> 广惠)
                label = raw_lbl.replace("广州", "").replace("城际", "").strip() or raw_lbl[:2]
            else:
                # Proposal 3: compact line codes (1–22, GF, F2, F3, APM, THP1, etc.)
                label = meta_lines.get(lid, {}).get("code", "")
                if not label:
                    names = cfg.get("names") or [""]
                    label = clean_name(names[0])[:4]
            # Drop orphaned footnote/legend badges stranded far (>100px) from any node of their own line
            pts = line_node_pts.get(lid) or []
            min_line_dist = min((((x - px) ** 2 + (y - py) ** 2) ** 0.5 for px, py in pts), default=9999.0)
            if label and lid in meta_lines and min_line_dist <= 100.0:
                bx, by = x, y
                # Nudge overlapping badges across GZ-Foshan and Shenzhen
                BADGE_POS_OVERRIDES = {
                    "gz-foshan": {
                        "misc_node_1jXEkjOUeH": (-855.0, 492.0),   # TNH1 above tram line
                        "misc_node_GV_MtyCBid": (-782.5, 474.0),   # Line 1 stacked above Line 10
                        "misc_node_MRm3YM4jZJ": (-782.5, 496.0),   # Line 10 stacked below Line 1
                        "misc_node_eBNpaVB4bC": (82.5, 69.0),      # Line 13 stacked above Line 21
                        "misc_node_3lGsTLWh3s": (82.5, 91.0),      # Line 21 stacked below Line 13
                        "misc_node_5Ot70iIjg5": (-485.0, 722.0),   # Foshan Line 2 below red line near GZ South
                        "misc_node_UH4PH47WI1": (-455.0, 677.0),   # Line 2 above Line 22 near GZ South
                        "misc_node_AWuOCHdTuG": (330.0, 272.0),    # THZ1 above Wanshengwei tram label
                        "misc_node_BacbXj6-PT": (-240.1, 86.0),    # Line 10 above Yangjidong label
                        "misc_node_ui676fkCTY": (194.0, 326.0),    # Palian Intercity clear of Pazhou label
                        "misc_node_p2qLqACeoO": (-145.0, 987.0),   # Foshan Line 3 up above Shunde College Station
                        "misc_node_w55fIdkVMv": (-340.0, 654.0),   # Guanghui IC down below dashed line
                        "misc_node_Or7zkl3g4v": (-362.0, 725.0),   # Guangzhao IC right of dashed line
                        "misc_node_kxtMN76Q4X": (-628.0, -332.0),  # Guangqing IC right of dashed IC line
                        "misc_node_TfIqjn4H9_": (182.0, 670.0),    # Line 22 above Panyu Square a bit right
                        "misc_node_k1Caad2CiC": (1120.0, 1098.0),  # Suishen IC below Shenzhen Airport further down
                        "misc_node_Wn8XLkV4Vf": (955.0, 977.0),    # Line 4 above Nansha Passenger Port a bit up
                        "misc_node_f1G1rWgnu_": (625.0, 1007.0),   # Line 18 above Wanqingsha a bit up
                        "misc_node_7oOluXbbbw": (316.0, 325.0),    # Line 8 near Wanshengwei a bit right
                        "misc_node_Y_w0_PmYRv": (1160.0, 7.0),     # Line 13 above Xinsha a bit up
                        "misc_node_ajZ3PnUl9w": (218.0, -592.0),   # Suishen IC near Zhuliao right of Line 14
                        "misc_node_7n574qrI1h": (-176.0, -44.0),   # Line 1 left of GZ East, lower clear of Line 11
                        "misc_node_ZknnZ0jRIN": (-305.0, 212.0),   # Line 12 above Ersha Island a bit up
                        "misc_node_2fQlK0Dr25": (486.0, 697.0),    # Line 3 left of Haibang below Line 3 terminus
                    },
                    "shenzhen": {
                        "misc_node_tYfqEH1b1W": (-519.5, 366.0),   # Line 3 below Fubao label
                        "misc_node_2weXoQ8zsf": (446.0, -573.7),   # Line 3 right of Pingdi Liulian label
                        "misc_node_JsmAnU2RHk": (-412.7, 366.0),   # Line 10 below Futian Checkpoint label
                        "misc_node_KmaXaaGKhI": (-149.8, -315.0),  # Line 10 below Shuangyong St label
                        "misc_node_nFZ5NIbhfR": (-29.0, -4.0),     # Line 7 above Tai'an label
                        "misc_node_JzI2iyW8Jo": (-230.1, 260.0),   # Line 11 below Hongling South label
                        "misc_node_zsxBk1-ecD": (-732.0, -714.4),  # Line 13 right of Lisonglang label
                        "misc_node_8KhJD23IX9": (-470.0, -715.4),  # Line 6B right of SIAT label
                        "misc_node_PxL5dZzQVM": (232.5, -45.0),    # Line 16 below Yuanshan Xikeng label
                    },
                }
                ov_pos = BADGE_POS_OVERRIDES.get(sys_id, {}).get(n["key"])
                if ov_pos:
                    bx, by = ov_pos
                compact_nodes.append([bx, by, 2, [lid, label, hex_col]])
            else:
                compact_nodes.append([x, y, 0, None])
        elif ntype == "text":
            content = clean_name(cfg.get("content", ""))
            fsize = float(cfg.get("fontSize", 10))
            used_as_station = any(tc["idx"] == idx_n and tc["used"] for tc in text_candidates)
            is_split_fragment = content in {"（", "）", "(", ")", "[", "]", "T1", "T2", "T3", "(T1)", "(T2)", "(T3)"}
            min_fsize = 15 if sys_id == "gd-intercity" else 13
            # Keep only large district / sea water annotations (skip footnotes, brackets & terminal fragments)
            if content and not used_as_station and not is_split_fragment and fsize >= min_fsize and len(content) <= 22:
                compact_nodes.append([x, y, 3, [content, round(fsize, 1)]])
            else:
                compact_nodes.append([x, y, 0, None])
        else:
            compact_nodes.append([x, y, 0, None])

    # Drop any transfer connector whose endpoint ended up non-station (kind != 1)
    compact_edges = [
        e for e in compact_edges
        if e[3] not in ("p", "u") or (compact_nodes[e[0]][2] == 1 and compact_nodes[e[1]][2] == 1)
    ]

    # Drop orphan 0-line duplicate stations (e.g., tram stop sharing name with a metro station)
    named_with_lines = {st["name_zh"] for st in stations if st.get("name_zh") and st.get("lines")}
    stations = [
        st for st in stations
        if st.get("lines") or not (st.get("name_zh") and st["name_zh"] in named_with_lines)
    ]

    # Build canonical lines list with station counts
    stations_per_line: dict[str, list[str]] = defaultdict(list)
    for st in stations:
        for lid in st["lines"]:
            stations_per_line[lid].append(st["id"])

    lines_out = []
    for lid, m in meta_lines.items():
        st_ids = stations_per_line.get(lid, [])
        if not st_ids and line_edge_counts.get(lid, 0) == 0:
            continue
        lines_out.append({
            "id": lid,
            **m,
            "station_count": len(st_ids),
            "station_ids": st_ids,
        })

    pad = 70
    vb = [
        round(min_x - pad, 1),
        round(min_y - pad, 1),
        round(max_x - min_x + pad * 2, 1),
        round(max_y - min_y + pad * 2, 1),
    ]

    node_geo = geocode_system_nodes(sys_id, compact_nodes, compact_edges, stations)

    overview = SYSTEM_OVERVIEW[sys_id]
    return {
        **overview,
        "renderer": "rmp",
        "stats": {
            "lines": len(lines_out),
            "stations": len(stations),
            "length_km": overview["length_km"],
            "opened": overview["opened"],
        },
        "lines": lines_out,
        "stations": stations,
        "schematic": {
            "viewBox": vb,
            "nodes": compact_nodes,
            "nodeGeo": node_geo,
            "edges": compact_edges,
        },
    }


def build_prd_hsr_system() -> dict:
    """Build curated custom editorial schematic for Pearl River Delta High-Speed & Intercity Rail."""
    lines = [
        {
            "id": "xrl",
            "code": "XRL",
            "name_en": "Guangzhou–Shenzhen–Hong Kong HSR",
            "name_zh": "广深港高速铁路",
            "color": "#C43E2F",
            "category": "hsr",
            "opened": 2011,
            "length_km": 141.0,
            "max_speed_kmh": 350,
            "waypoints": ["gz-south", "qingsheng", "dg-humen", "guangmingcheng", "sz-north", "sz-futian", "hk-west-kowloon"],
        },
        {
            "id": "jg-hsr",
            "code": "G",
            "name_en": "Beijing–Guangzhou HSR",
            "name_zh": "京广高速铁路",
            "color": "#D96B27",
            "category": "hsr",
            "opened": 2009,
            "length_km": 2298.0,
            "max_speed_kmh": 350,
            "waypoints": ["qingyuan", "gz-north", "gz-baiyun", "gz-south"],
        },
        {
            "id": "gn-hsr",
            "code": "D/G",
            "name_en": "Guiyang & Nanning–Guangzhou HSR",
            "name_zh": "贵广 / 南广高速铁路",
            "color": "#2E7D6B",
            "category": "hsr",
            "opened": 2014,
            "length_km": 857.0,
            "max_speed_kmh": 300,
            "waypoints": ["zhaoqing-east", "sanshui-south", "fs-west", [420, 350], "gz-south"],
        },
        {
            "id": "gs-hsr",
            "code": "G",
            "name_en": "Ganzhou–Shenzhen HSR",
            "name_zh": "赣深高速铁路",
            "color": "#3B6EB5",
            "category": "hsr",
            "opened": 2021,
            "length_km": 436.0,
            "max_speed_kmh": 350,
            "waypoints": ["huizhou-north", "dg-south", "guangmingcheng", "sz-north"],
            "offset": {"guangmingcheng": [7, 0], "sz-north": [7, 0]},
        },
        {
            "id": "xs-hsr",
            "code": "G/D",
            "name_en": "Guangzhou–Shanwei & Xiamen–Shenzhen HSR",
            "name_zh": "广汕 / 厦深高速铁路",
            "color": "#6E56CF",
            "category": "hsr",
            "opened": 2013,
            "length_km": 502.0,
            "max_speed_kmh": 350,
            "waypoints": ["gz-east", "xintang", "huizhou-south", "sz-pingshan", "sz-north"],
        },
        {
            "id": "sm-hsr",
            "code": "D/G",
            "name_en": "Shenzhen–Maoming Coastal HSR",
            "name_zh": "深湛高速铁路",
            "color": "#0D9488",
            "category": "hsr",
            "opened": 2018,
            "length_km": 388.0,
            "max_speed_kmh": 250,
            "waypoints": ["jiangmen", "xiaolan", "gz-south"],
        },
        {
            "id": "gd-ew",
            "code": "C",
            "name_en": "Guangdong Intercity Spine (Fozhao–Guangfo–Guanghui)",
            "name_zh": "广东城际东西大动脉 (佛肇–广佛南环–广惠)",
            "color": "#2559A8",
            "category": "intercity",
            "opened": 2024,
            "length_km": 258.0,
            "max_speed_kmh": 200,
            "dashed": True,
            "waypoints": ["zhaoqing", "fs-west", "panyu", "dg-west", "huizhou-west"],
        },
        {
            "id": "gz-zh",
            "code": "C",
            "name_en": "Guangzhou–Zhuhai & Zhuji Intercity",
            "name_zh": "广珠 / 珠机城际铁路",
            "color": "#0891B2",
            "category": "intercity",
            "opened": 2011,
            "length_km": 177.0,
            "max_speed_kmh": 200,
            "dashed": True,
            "waypoints": ["gz-south", "shunde", "xiaolan", "zhongshan", "zhuhai", "zhuhai-airport"],
        },
        {
            "id": "gs-ic",
            "code": "C",
            "name_en": "Guangzhou–Shenzhen Conventional Express",
            "name_zh": "广深城际铁路 (Ⅰ/Ⅱ线)",
            "color": "#7C6F64",
            "category": "conventional",
            "opened": 1911,
            "length_km": 147.0,
            "max_speed_kmh": 200,
            "waypoints": ["gz-station", "gz-east", "xintang", "dg-station", "sz-luohu"],
            "offset": {"gz-east": [0, 7], "xintang": [0, 7]},
        },
    ]

    stations = [
        {"id": "qingyuan", "name_en": "Qingyuan", "name_zh": "清远站", "x": 470, "y": 75, "label": "right", "geo": [113.105, 23.694]},
        {"id": "gz-north", "name_en": "Guangzhou North", "name_zh": "广州北站", "x": 470, "y": 145, "label": "right", "geo": [113.203, 23.377]},
        {"id": "gz-baiyun", "name_en": "Guangzhou Baiyun", "name_zh": "广州白云站", "x": 470, "y": 215, "label": "left", "geo": [113.2378, 23.1986], "transfers": [{"system": "gz-foshan", "station_name": "广州白云站", "label": "Guangzhou Metro (Line 8 / 12 / 22)"}]},
        {"id": "gz-station", "name_en": "Guangzhou Railway Station", "name_zh": "广州站", "x": 545, "y": 240, "label": "top-left", "geo": [113.2577, 23.1494], "transfers": [{"system": "gz-foshan", "station_name": "广州火车站", "label": "Guangzhou Metro (Line 2 / 5 / 11)"}]},
        {"id": "gz-east", "name_en": "Guangzhou East", "name_zh": "广州东站", "x": 640, "y": 240, "label": "top", "interchange": True, "hub": True, "geo": [113.3249, 23.1506], "transfers": [{"system": "gz-foshan", "station_name": "广州东站", "label": "Guangzhou Metro (Line 1 / 3 / 11)"}]},
        {"id": "xintang", "name_en": "Xintang", "name_zh": "新塘站", "x": 770, "y": 240, "label": "top", "interchange": True, "geo": [113.611, 23.133], "transfers": [{"system": "gz-foshan", "station_name": "新塘", "label": "Guangzhou Metro Line 13"}]},

        {"id": "zhaoqing", "name_en": "Zhaoqing", "name_zh": "肇庆站", "x": 115, "y": 395, "label": "bottom", "geo": [112.448, 23.066]},
        {"id": "zhaoqing-east", "name_en": "Zhaoqing East", "name_zh": "肇庆东站", "x": 165, "y": 290, "label": "top", "geo": [112.6462, 23.2266]},
        {"id": "sanshui-south", "name_en": "Sanshui South", "name_zh": "三水南站", "x": 270, "y": 290, "label": "top", "geo": [112.885, 23.128]},
        {"id": "fs-west", "name_en": "Foshan West", "name_zh": "佛山西站", "x": 360, "y": 350, "label": "top-left", "interchange": True, "hub": True, "geo": [113.0297, 23.0815], "transfers": [{"system": "gz-foshan", "station_name": "佛山西站", "label": "Foshan Metro Line 3 & Guangdong Intercity"}]},

        {"id": "gz-south", "name_en": "Guangzhou South", "name_zh": "广州南站", "x": 470, "y": 350, "label": "top-right", "interchange": True, "hub": True, "geo": [113.2691, 22.9890], "transfers": [{"system": "gz-foshan", "station_name": "广州南站", "label": "GZ Metro (Lines 2, 7, 22) & Foshan Line 2"}]},
        {"id": "panyu", "name_en": "Panyu (Intercity)", "name_zh": "番禺站", "x": 515, "y": 395, "label": "bottom-left", "geo": [113.2695, 22.9870], "transfers": [{"system": "gz-foshan", "station_name": "广州南站", "label": "Connected underground to Guangzhou South"}]},
        {"id": "qingsheng", "name_en": "Qingsheng", "name_zh": "庆盛站", "x": 585, "y": 420, "label": "bottom-left", "geo": [113.489, 22.867], "transfers": [{"system": "gz-foshan", "station_name": "庆盛", "label": "Guangzhou Metro Line 4"}]},

        {"id": "dg-west", "name_en": "Dongguan West", "name_zh": "东莞西站", "x": 700, "y": 395, "label": "top", "geo": [113.658, 22.981]},
        {"id": "dg-station", "name_en": "Dongguan", "name_zh": "东莞站", "x": 850, "y": 310, "label": "right", "geo": [113.857, 23.095]},
        {"id": "dg-humen", "name_en": "Humen", "name_zh": "虎门站", "x": 670, "y": 485, "label": "bottom-left", "interchange": True, "geo": [113.6736, 22.8602]},
        {"id": "dg-south", "name_en": "Dongguan South", "name_zh": "东莞南站", "x": 910, "y": 370, "label": "right", "geo": [114.088, 22.796]},

        {"id": "huizhou-north", "name_en": "Huizhou North", "name_zh": "惠州北站", "x": 1030, "y": 175, "label": "right", "hub": True, "geo": [114.3792, 23.1806]},
        {"id": "huizhou-south", "name_en": "Huizhou South", "name_zh": "惠阳站", "x": 1055, "y": 295, "label": "right", "geo": [114.496, 22.789]},
        {"id": "huizhou-west", "name_en": "Xiaojinkou (Huizhou)", "name_zh": "小金口站 (惠州)", "x": 1090, "y": 395, "label": "right", "geo": [114.432, 23.153]},

        {"id": "guangmingcheng", "name_en": "Guangmingcheng", "name_zh": "光明城站", "x": 775, "y": 540, "label": "bottom-left", "interchange": True, "geo": [113.952, 22.735]},
        {"id": "sz-pingshan", "name_en": "Shenzhen Pingshan", "name_zh": "深圳坪山站", "x": 1020, "y": 520, "label": "right", "geo": [114.331, 22.704], "transfers": [{"system": "shenzhen", "station_name": "坪山围", "label": "Shenzhen Metro Line 14 / 16"}]},
        {"id": "sz-north", "name_en": "Shenzhen North", "name_zh": "深圳北站", "x": 850, "y": 595, "label": "right", "interchange": True, "hub": True, "geo": [114.0295, 22.6097], "transfers": [{"system": "shenzhen", "station_name": "深圳北", "label": "Shenzhen Metro (Lines 4, 5, 6)"}]},
        {"id": "sz-futian", "name_en": "Futian", "name_zh": "福田站", "x": 850, "y": 665, "label": "left", "interchange": True, "hub": True, "geo": [114.0566, 22.5393], "transfers": [{"system": "shenzhen", "station_name": "福田", "label": "Shenzhen Metro (Lines 2, 3, 11, 14)"}]},
        {"id": "sz-luohu", "name_en": "Shenzhen (Luohu)", "name_zh": "深圳站 (罗湖)", "x": 965, "y": 655, "label": "right", "hub": True, "geo": [114.1178, 22.5320], "transfers": [{"system": "shenzhen", "station_name": "罗湖", "label": "Shenzhen Metro Line 1"}, {"system": "hong-kong", "station_name": "羅湖", "label": "HK MTR East Rail Line (Lo Wu)"}]},
        {"id": "hk-west-kowloon", "name_en": "Hong Kong West Kowloon", "name_zh": "香港西九龍", "x": 850, "y": 755, "label": "right", "interchange": True, "hub": True, "geo": [114.1649, 22.3036], "transfers": [{"system": "hong-kong", "station_name": "香港西九龍", "label": "HK MTR (Kowloon / Austin / XRL)"}]},

        {"id": "shunde", "name_en": "Shunde", "name_zh": "顺德站", "x": 470, "y": 470, "label": "left", "geo": [113.310, 22.847]},
        {"id": "xiaolan", "name_en": "Xiaolan", "name_zh": "小榄站", "x": 470, "y": 540, "label": "right", "interchange": True, "geo": [113.255, 22.660]},
        {"id": "jiangmen", "name_en": "Jiangmen", "name_zh": "江门站", "x": 310, "y": 595, "label": "left", "hub": True, "geo": [113.062, 22.501]},
        {"id": "zhongshan", "name_en": "Zhongshan", "name_zh": "中山站", "x": 510, "y": 620, "label": "right", "geo": [113.4310, 22.5484]},
        {"id": "zhuhai", "name_en": "Zhuhai (Gongbei / Macau)", "name_zh": "珠海站", "x": 545, "y": 725, "label": "right", "hub": True, "geo": [113.5504, 22.2156]},
        {"id": "zhuhai-airport", "name_en": "Zhuhai Airport", "name_zh": "珠海机场站", "x": 430, "y": 765, "label": "left", "geo": [113.376, 22.008]},
    ]

    # Populate station -> lines & line -> station_ids
    st_lines: dict[str, list[str]] = defaultdict(list)
    for ln in lines:
        ids = [wp for wp in ln["waypoints"] if isinstance(wp, str)]
        ln["station_ids"] = ids
        ln["station_count"] = len(ids)
        for sid in ids:
            if ln["id"] not in st_lines[sid]:
                st_lines[sid].append(ln["id"])

    for st in stations:
        st["lines"] = st_lines.get(st["id"], [])
        st["interchange"] = bool(st.get("interchange") or len(st["lines"]) > 1)

    overview = SYSTEM_OVERVIEW["prd-hsr"]
    return {
        **overview,
        "renderer": "custom",
        "stats": {
            "lines": len(lines),
            "stations": len(stations),
            "length_km": overview["length_km"],
            "opened": overview["opened"],
        },
        "lines": lines,
        "stations": stations,
        "schematic": {
            "viewBox": [40, 20, 1180, 800],
            "water": [
                {
                    "label": "Pearl River Estuary · 珠江口",
                    "labelPos": [665, 680],
                    "path": "M 565 445 L 620 445 L 650 535 L 745 640 L 795 795 L 580 795 L 555 660 L 535 555 Z",
                }
            ],
        },
    }


def resolve_cross_system_station_ids(systems: dict[str, dict]) -> None:
    """Resolve transfer targets specified by `station_name` into exact station IDs in target systems."""
    by_zh: dict[str, dict[str, str]] = {}
    for sid, sys_obj in systems.items():
        by_zh[sid] = {}
        for st in sys_obj["stations"]:
            zh = st.get("name_zh", "")
            if zh and zh not in by_zh[sid]:
                by_zh[sid][zh] = st["id"]

    for sys_obj in systems.values():
        for st in sys_obj["stations"]:
            for tr in st.get("transfers") or []:
                target_sys = tr.get("system")
                if not tr.get("station_id") and tr.get("station_name") and target_sys in by_zh:
                    wanted = tr["station_name"]
                    exact = by_zh[target_sys].get(wanted)
                    if not exact:
                        for zh, candidate_id in by_zh[target_sys].items():
                            if wanted in zh:
                                exact = candidate_id
                                break
                    if exact:
                        tr["station_id"] = exact
                tr.pop("station_name", None)


def main() -> None:
    SYS_DIR.mkdir(parents=True, exist_ok=True)
    systems = {
        "gz-foshan": compile_rmp_system("gz-foshan", "guangzhou"),
        "shenzhen": compile_rmp_system("shenzhen", "shenzhen"),
        "hong-kong": compile_rmp_system("hong-kong", "hongkong"),
    }
    resolve_cross_system_station_ids(systems)

    index_items = []
    for sid in ("gz-foshan", "shenzhen", "hong-kong"):
        obj = systems[sid]
        out_path = SYS_DIR / f"{sid}.json"
        out_path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        size_kb = out_path.stat().st_size / 1024
        print(f"Wrote {out_path.relative_to(REPO_ROOT)} ({size_kb:.1f} KB) — {obj['stats']['lines']} lines, {obj['stats']['stations']} stations")
        index_items.append({
            "id": obj["id"],
            "name_en": obj["name_en"],
            "name_zh": obj["name_zh"],
            "short_en": obj["short_en"],
            "type": obj["type"],
            "operator": obj["operator"],
            "stats": obj["stats"],
            "geo_center": obj["geo_center"],
            "geo_zoom": obj["geo_zoom"],
        })

    index_payload = {
        "region": {
            "id": "prd",
            "name_en": "Pearl River Delta",
            "name_zh": "珠江三角洲 / 粤港澳大湾区",
            "center": [113.55, 22.88],
            "zoom": 8.6,
            "bounds": [[112.40, 22.05], [114.72, 23.98]],
        },
        "default_system": "gz-foshan",
        "systems": index_items,
    }
    (OUT_DIR / "index.json").write_text(json.dumps(index_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Wrote {(OUT_DIR / 'index.json').relative_to(REPO_ROOT)}")


if __name__ == "__main__":
    main()
