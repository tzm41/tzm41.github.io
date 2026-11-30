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
import subprocess
from collections import defaultdict
from pathlib import Path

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
        "attribution": "Schematic topology adapted from railmapgen/rmp-gallery (GPL-3.0).",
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
        "attribution": "Schematic topology adapted from railmapgen/rmp-gallery (GPL-3.0).",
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
        "attribution": "Schematic topology adapted from railmapgen/rmp-gallery (GPL-3.0).",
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
        node_idx_by_key[n["key"]] = len(kept_nodes)
        node_by_key[n["key"]] = n
        kept_nodes.append(n)

    # Second pass: compile compact edges and infer station -> line membership
    station_lines: dict[str, set[str]] = defaultdict(set)
    line_edge_counts: dict[str, int] = defaultdict(int)
    compact_edges = []

    for e in graph["edges"]:
        a = e["attributes"]
        if a.get("visible") is False:
            continue
        src_k = e["source"]
        tgt_k = e["target"]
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

        sf = 0 if (gcfg.get("startFrom") or "from") == "from" else 1
        of1 = round(float(gcfg.get("offsetFrom", 0)), 1)
        of2 = round(float(gcfg.get("offsetTo", 0)), 1)
        rcf = round(float(gcfg.get("roundCornerFactor", 10)), 1)
        geom_code = {"diagonal": "d", "perpendicular": "p", "ro-perp": "r"}.get(geom, "s")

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

    # Third pass: build compact schematic nodes + canonical stations list
    # Pre-index small/medium text nodes so unnamed station nodes (whose labels were
    # placed as separate text elements to dodge dense tracks, e.g. Lo Wu, Shenzhen North)
    # inherit their exact Chinese/English names automatically.
    SKIP_LABEL_TEXTS = {"停止对外服务", "Service Suspended", "暂停服务", "未开通", "地铁", "Metro"}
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

        if ntype in STATION_NODE_TYPES:
            names = cfg.get("names") or ["", ""]
            zh = clean_name(names[0]) if len(names) > 0 else ""
            en = clean_name(names[1]) if len(names) > 1 else ""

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

            ox = cfg.get("nameOffsetX") or "right"
            oy = cfg.get("nameOffsetY") or "middle"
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
            else:
                names = cfg.get("names") or [""]
                label = clean_name(names[0])
                if len(label) > 6:
                    label = meta_lines.get(lid, {}).get("code", label[:4])
            if label and lid in meta_lines:
                compact_nodes.append([x, y, 2, [lid, label, hex_col]])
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
