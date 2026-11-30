"""Build public offline geocoding reference tables for Transit Explorer CSV imports.

Strictly public reference data (zero personal travel logs):
  - transit/data/reference/airports.json : Global scheduled commercial airports (IATA/ICAO)
                                           sourced from public-domain OurAirports + legacy codes (TXL, ISL).
  - transit/data/reference/stations.json : Major China, Hong Kong, Japan, Taiwan, Europe, and US
                                           rail & ferry stations (WGS-84) for geocoding CSV rows
                                           that omit coordinates.

Usage:
  python3 -m scripts.transit.build_reference_data
"""

from __future__ import annotations

import csv
import json
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
CACHE_DIR = Path(__file__).resolve().parent / ".cache"
REF_DIR = REPO_ROOT / "transit" / "data" / "reference"

OURAIRPORTS_URL = "https://davidmegginson.github.io/ourairports-data/airports.csv"

# Historic / closed or special airports that may be filtered out of active scheduled lists
LEGACY_AIRPORTS = {
    "TXL": [52.5597, 13.2877, "Berlin (Tegel)", "DE", "EDDT"],
    "ISL": [40.9769, 28.8146, "Istanbul (Atatürk)", "TR", "LTBA"],
    "SXF": [52.3800, 13.5225, "Berlin (Schönefeld)", "DE", "EDDB"],
    "FUO": [23.0833, 113.0700, "Foshan", "CN", "ZGFS"],
    "DLU": [25.6500, 100.3194, "Dali", "CN", "ZPDL"],
    "JDZ": [29.3386, 117.1764, "Jingdezhen", "CN", "ZSJD"],
    "LJG": [26.6792, 100.2460, "Lijiang", "CN", "ZPLJ"],
    "NGB": [29.8267, 121.4619, "Ningbo", "CN", "ZSNB"],
    "TFU": [30.3125, 104.4413, "Chengdu (Tianfu)", "CN", "ZUTF"],
    "CTU": [30.5785, 103.9471, "Chengdu (Shuangliu)", "CN", "ZUUU"],
    "KMG": [25.1019, 102.9292, "Kunming", "CN", "ZPPP"],
    "KWE": [26.5385, 106.8007, "Guiyang", "CN", "ZUGY"],
    "SYX": [18.3029, 109.4123, "Sanya", "CN", "ZJSY"],
    "HAK": [19.9349, 110.4590, "Haikou", "CN", "ZJHK"],
    "TAO": [36.3661, 120.0972, "Qingdao", "CN", "ZSQD"],
    "RAP": [44.0453, -103.0574, "Rapid City", "US", "KRAP"],
    "BDA": [32.3640, -64.6787, "Bermuda", "BM", "TXKF"],
    "SJU": [18.4394, -66.0018, "San Juan", "PR", "TJSJ"],
    "LGB": [33.8177, -118.1516, "Long Beach", "US", "KLGB"],
    "OGG": [20.8986, -156.4305, "Kahului (Maui)", "US", "PHOG"],
    "KOA": [19.7388, -156.0456, "Kona", "US", "PHKO"],
}

# Major public rail & ferry stations (WGS-84): key -> [lat, lon, display_en, country]
RAIL_STATIONS: dict[str, list] = {
    # Mainland China & Hong Kong
    "广州南": [22.9890, 113.2691, "Guangzhou South", "CN"],
    "广州东": [23.1506, 113.3249, "Guangzhou East", "CN"],
    "广州": [23.1494, 113.2577, "Guangzhou", "CN"],
    "广州白云": [23.1986, 113.2378, "Guangzhou Baiyun", "CN"],
    "广州北": [23.3770, 113.2030, "Guangzhou North", "CN"],
    "白云机场北": [23.4017, 113.3075, "Baiyun Airport North", "CN"],
    "白云机场东": [23.3905, 113.3186, "Baiyun Airport East", "CN"],
    "顺德北": [22.9631, 113.1494, "Shunde North", "CN"],
    "佛山": [23.0479, 113.1095, "Foshan", "CN"],
    "佛山西": [23.0815, 113.0297, "Foshan West", "CN"],
    "春湾": [22.3901, 111.9647, "Chunwan", "CN"],
    "深圳": [22.5320, 114.1178, "Shenzhen (Luohu)", "CN"],
    "深圳北": [22.6097, 114.0295, "Shenzhen North", "CN"],
    "福田": [22.5393, 114.0566, "Futian", "CN"],
    "虎门": [22.8602, 113.6736, "Humen", "CN"],
    "东莞": [23.0950, 113.8570, "Dongguan", "CN"],
    "珠海": [22.2156, 113.5504, "Zhuhai", "CN"],
    "中山": [22.5484, 113.4310, "Zhongshan", "CN"],
    "肇庆东": [23.2266, 112.6462, "Zhaoqing East", "CN"],
    "惠州北": [23.1806, 114.3792, "Huizhou North", "CN"],
    "香港西九龙": [22.3036, 114.1649, "Hong Kong West Kowloon", "HK"],
    "香港西九龍": [22.3036, 114.1649, "Hong Kong West Kowloon", "HK"],
    "蛇口邮轮中心": [22.4712, 113.9103, "Shekou Cruise Homeport", "CN"],
    "海天客运码头": [22.3181, 113.9447, "HKIA Skypier", "HK"],
    "北京西": [39.8949, 116.3220, "Beijing West", "CN"],
    "北京南": [39.8651, 116.3789, "Beijing South", "CN"],
    "北京": [39.9028, 116.4270, "Beijing", "CN"],
    "北京朝阳": [39.9462, 116.5065, "Beijing Chaoyang", "CN"],
    "上海虹桥": [31.1941, 121.3204, "Shanghai Hongqiao", "CN"],
    "上海": [31.2496, 121.4557, "Shanghai", "CN"],
    "上海南": [31.1544, 121.4293, "Shanghai South", "CN"],
    "宁波": [29.8617, 121.5364, "Ningbo", "CN"],
    "杭州东": [30.2912, 120.2127, "Hangzhou East", "CN"],
    "杭州": [30.2435, 120.1818, "Hangzhou", "CN"],
    "南京南": [31.9690, 118.7977, "Nanjing South", "CN"],
    "苏州": [31.3296, 120.6105, "Suzhou", "CN"],
    "武汉": [30.6075, 114.4243, "Wuhan", "CN"],
    "汉口": [30.6194, 114.2546, "Hankou", "CN"],
    "长沙南": [28.1466, 113.0652, "Changsha South", "CN"],
    "成都": [30.6969, 104.0736, "Chengdu", "CN"],
    "成都东": [30.6295, 104.1415, "Chengdu East", "CN"],
    "重庆": [29.5493, 106.5477, "Chongqing", "CN"],
    "重庆北": [29.6095, 106.5498, "Chongqing North", "CN"],
    "重庆西": [29.5015, 106.4375, "Chongqing West", "CN"],
    "贵阳": [26.5515, 106.7052, "Guiyang", "CN"],
    "贵阳北": [26.6186, 106.6736, "Guiyang North", "CN"],
    "镇远": [27.0539, 108.4317, "Zhenyuan", "CN"],
    "吉首": [28.3133, 109.7406, "Jishou", "CN"],
    "西安北": [34.3765, 108.9388, "Xi'an North", "CN"],
    "郑州东": [34.7590, 113.7787, "Zhengzhou East", "CN"],
    "厦门北": [24.6365, 118.0740, "Xiamen North", "CN"],
    "福州": [26.1157, 119.3208, "Fuzhou", "CN"],
    "昆明南": [24.8645, 102.8624, "Kunming South", "CN"],
    "昆明": [25.0160, 102.7243, "Kunming", "CN"],
    "大理": [25.5880, 100.2446, "Dali", "CN"],
    "丽江": [26.8172, 100.2484, "Lijiang", "CN"],
    "桂林": [25.2610, 110.2839, "Guilin", "CN"],
    "南宁东": [22.8421, 108.4264, "Nanning East", "CN"],
    "青岛": [36.0642, 120.3125, "Qingdao", "CN"],
    "天津": [39.1355, 117.2098, "Tianjin", "CN"],

    # Taiwan
    "南港": [25.0532, 121.6071, "Nangang", "TW"],
    "臺北": [25.0478, 121.5170, "Taipei Main", "TW"],
    "台北": [25.0478, 121.5170, "Taipei Main", "TW"],
    "台北車站": [25.0485, 121.5149, "Taipei Main", "TW"],
    "板橋": [25.0142, 121.4637, "Banqiao", "TW"],
    "八堵": [25.1084, 121.7290, "Badu", "TW"],
    "三坑": [25.1231, 121.7420, "Sankeng", "TW"],
    "基隆": [25.1342, 121.7399, "Keelung", "TW"],
    "瑞芳": [25.1089, 121.8062, "Ruifang", "TW"],
    "花蓮": [23.9928, 121.6012, "Hualien", "TW"],
    "花莲": [23.9928, 121.6012, "Hualien", "TW"],
    "新城": [24.1275, 121.6407, "Xincheng (Taroko)", "TW"],
    "宜蘭": [24.7545, 121.7582, "Yilan", "TW"],
    "羅東": [24.6779, 121.7745, "Luodong", "TW"],
    "臺中": [24.1368, 120.6850, "Taichung", "TW"],
    "左營": [22.6874, 120.3075, "Zuoying", "TW"],
    "高雄": [22.6396, 120.3021, "Kaohsiung", "TW"],
    "機場第一航廈": [25.0815, 121.2377, "Taoyuan Airport T1", "TW"],
    "機場第二航廈": [25.0770, 121.2324, "Taoyuan Airport T2", "TW"],

    # Japan
    "東京": [35.6812, 139.7671, "Tokyo", "JP"],
    "东京": [35.6812, 139.7671, "Tokyo", "JP"],
    "上野": [35.7138, 139.7773, "Ueno", "JP"],
    "品川": [35.6285, 139.7388, "Shinagawa", "JP"],
    "新宿": [35.6896, 139.7006, "Shinjuku", "JP"],
    "新宿三丁目": [35.6907, 139.7048, "Shinjuku-sanchome", "JP"],
    "渋谷": [35.6580, 139.7016, "Shibuya", "JP"],
    "涩谷": [35.6580, 139.7016, "Shibuya", "JP"],
    "池袋": [35.7295, 139.7109, "Ikebukuro", "JP"],
    "新橋": [35.6664, 139.7583, "Shimbashi", "JP"],
    "大宮": [35.9063, 139.6240, "Omiya", "JP"],
    "大宮（埼玉県）": [35.9063, 139.6240, "Omiya", "JP"],
    "横浜": [35.4658, 139.6223, "Yokohama", "JP"],
    "新横浜": [35.5075, 139.6176, "Shin-Yokohama", "JP"],
    "桜木町": [35.4508, 139.6313, "Sakuragicho", "JP"],
    "大船": [35.3541, 139.5313, "Ofuna", "JP"],
    "鎌倉": [35.3190, 139.5504, "Kamakura", "JP"],
    "八王子": [35.6556, 139.3389, "Hachioji", "JP"],
    "高尾山口": [35.6323, 139.2699, "Takaosanguchi", "JP"],
    "河口湖": [35.4983, 138.7688, "Kawaguchiko", "JP"],
    "東武日光": [36.7475, 139.6194, "Tobu-Nikko", "JP"],
    "日光": [36.7479, 139.6221, "Nikko", "JP"],
    "成田空港": [35.7647, 140.3864, "Narita Airport T1", "JP"],
    "成田空港（第1旅客ターミナル）": [35.7647, 140.3864, "Narita Airport T1", "JP"],
    "空港第2ビル": [35.7731, 140.3874, "Narita Airport T2", "JP"],
    "空港第2ビル（第2旅客ターミナル）": [35.7731, 140.3874, "Narita Airport T2", "JP"],
    "名古屋": [35.1709, 136.8815, "Nagoya", "JP"],
    "京都": [34.9858, 135.7588, "Kyoto", "JP"],
    "新大阪": [34.7335, 135.5003, "Shin-Osaka", "JP"],
    "大阪": [34.7025, 135.4959, "Osaka", "JP"],
    "近鉄奈良": [34.6841, 135.8276, "Kintetsu-Nara", "JP"],
    "近鉄日本橋": [34.6666, 135.5067, "Kintetsu-Nippombashi", "JP"],
    "博多": [33.5897, 130.4207, "Hakata", "JP"],
    "広島": [34.3977, 132.4754, "Hiroshima", "JP"],
    "仙台": [38.2601, 140.8824, "Sendai", "JP"],
    "金沢": [36.5781, 136.6481, "Kanazawa", "JP"],
    "札幌": [43.0687, 141.3508, "Sapporo", "JP"],

    # Europe & US fallbacks (in case a CSV omits coordinates)
    "Berlin Hbf": [52.5251, 13.3694, "Berlin Hbf", "DE"],
    "Nürnberg Hbf": [49.4456, 11.0829, "Nuremberg Hbf", "DE"],
    "Stuttgart Hbf": [48.7840, 9.1817, "Stuttgart Hbf", "DE"],
    "Paris Gare de l'Est": [48.8768, 2.3592, "Paris Gare de l'Est", "FR"],
    "Paris Gare de Lyon": [48.8443, 2.3744, "Paris Gare de Lyon", "FR"],
    "Zürich HB": [47.3779, 8.5402, "Zurich HB", "CH"],
    "Genève": [46.2102, 6.1424, "Geneva", "CH"],
    "Bern": [46.9488, 7.4391, "Bern", "CH"],
    "Lausanne": [46.5168, 6.6291, "Lausanne", "CH"],
    "Zermatt": [46.0245, 7.7480, "Zermatt", "CH"],
    "New York City": [40.7506, -73.9935, "New York Penn", "US"],
    "Boston South": [42.3519, -71.0552, "Boston South", "US"],
    "Washington DC": [38.8978, -77.0063, "Washington Union", "US"],
}


def build_airports() -> dict:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    csv_path = CACHE_DIR / "ourairports.csv"
    if not csv_path.is_file():
        print("Downloading OurAirports public dataset...")
        subprocess.run(["curl", "-sSL", "--fail", OURAIRPORTS_URL, "-o", str(csv_path)], check=True)

    by_iata: dict[str, list] = {}
    icao_to_iata: dict[str, str] = {}

    with csv_path.open("r", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            iata = (row.get("iata_code") or "").strip().upper()
            if len(iata) != 3 or not iata.isalpha():
                continue
            atype = (row.get("type") or "").strip()
            sched = (row.get("scheduled_service") or "").strip().lower()
            if atype not in ("large_airport", "medium_airport") and not (atype == "small_airport" and sched == "yes"):
                continue
            try:
                lat = round(float(row["latitude_deg"]), 4)
                lon = round(float(row["longitude_deg"]), 4)
            except (TypeError, ValueError):
                continue

            city = (row.get("municipality") or row.get("name") or iata).strip()
            country = (row.get("iso_country") or "").strip().upper()
            icao = (row.get("icao_code") or row.get("ident") or "").strip().upper()

            # Prefer large_airport over duplicate IATA entries if any
            if iata not in by_iata or atype == "large_airport":
                by_iata[iata] = [lat, lon, city, country]
                if len(icao) == 4:
                    icao_to_iata[icao] = iata

    # Merge legacy/closed/fallback airports without overwriting active ones unless missing
    for iata, (lat, lon, city, country, icao) in LEGACY_AIRPORTS.items():
        if iata not in by_iata:
            by_iata[iata] = [round(lat, 4), round(lon, 4), city, country]
        if icao and icao not in icao_to_iata:
            icao_to_iata[icao] = iata

    return {"byIata": dict(sorted(by_iata.items())), "icaoToIata": dict(sorted(icao_to_iata.items()))}


NE_LAND_URL = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_land.geojson"


def build_world_land() -> list:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    land_path = CACHE_DIR / "ne_110m_land.geojson"
    if not land_path.is_file():
        subprocess.run(["curl", "-sSL", "--fail", NE_LAND_URL, "-o", str(land_path)], check=True)
    raw = json.loads(land_path.read_text(encoding="utf-8"))
    rings = []
    for feat in raw.get("features", []):
        geom = feat.get("geometry") or {}
        gtype = geom.get("type")
        polys = geom.get("coordinates", []) if gtype == "MultiPolygon" else [geom.get("coordinates", [])]
        for poly in polys:
            if not poly or not poly[0]:
                continue
            outer = [[round(pt[0], 1), round(pt[1], 1)] for pt in poly[0]]
            # Drop Antarctica for cleaner travel map framing
            if max(pt[1] for pt in outer) < -60:
                continue
            rings.append(outer)
    return rings


def build_stations() -> dict:
    out = {}
    for name, (lat, lon, en, cc) in sorted(RAIL_STATIONS.items()):
        out[name] = [round(lat, 4), round(lon, 4), en, cc]
    return {"byName": out}


def main() -> None:
    REF_DIR.mkdir(parents=True, exist_ok=True)
    airports = build_airports()
    airports_path = REF_DIR / "airports.json"
    airports_path.write_text(json.dumps(airports, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Wrote {airports_path.relative_to(REPO_ROOT)} ({airports_path.stat().st_size / 1024:.1f} KB) — {len(airports['byIata'])} airports")

    stations = build_stations()
    stations_path = REF_DIR / "stations.json"
    stations_path.write_text(json.dumps(stations, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Wrote {stations_path.relative_to(REPO_ROOT)} ({stations_path.stat().st_size / 1024:.1f} KB) — {len(stations['byName'])} stations")

    world_land = build_world_land()
    land_out = REF_DIR / "world-land.json"
    land_out.write_text(json.dumps(world_land, separators=(",", ":")), encoding="utf-8")
    print(f"Wrote {land_out.relative_to(REPO_ROOT)} ({land_out.stat().st_size / 1024:.1f} KB) — {len(world_land)} rings")


if __name__ == "__main__":
    main()
