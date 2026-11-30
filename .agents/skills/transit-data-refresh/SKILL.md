---
name: transit-data-refresh
description: Check for and pull updated metro schematic (railmapgen/rmp-gallery) and geographic rail-line (OpenStreetMap) data for colintan.dev/transit/, re-apply the clutter-cleanup rules, verify the rebuilt datasets, and publish to GitHub Pages.
---
# Transit Explorer Data Refresh Skill

Use this skill when the user asks to refresh, update, or check for new data on the Transit Explorer (`/transit/`): new metro lines or stations, renamed stations, new rail openings, or a cluttered or broken schematic after an upstream change.

All commands run from the `tzm41.github.io` repo root.

## Data Sources & Outputs

| Dataset | Upstream source | Build script | Output (committed) |
| :--- | :--- | :--- | :--- |
| GZ–Foshan Metro + Guangdong Intercity schematic | `railmapgen/rmp-gallery` → `guangzhou.json` (GPL-3.0) | `scripts/transit/build_systems.py` | `transit/data/systems/gz-foshan.json` |
| Shenzhen Metro schematic | `rmp-gallery` → `shenzhen.json` | same | `transit/data/systems/shenzhen.json` |
| Hong Kong MTR schematic | `rmp-gallery` → `hongkong.json` | same | `transit/data/systems/hong-kong.json` |
| System index (switcher tabs, stats) | derived | same | `transit/data/index.json` |
| PRD geographic rail lines (HSR, intercity, metros, mainlines, hubs) | OpenStreetMap Overpass API (ODbL) | `scripts/transit/fetch_prd_osm.py` | `transit/data/region-prd.json` |
| Airports / stations / world land (My Travel geocoding + share image) | OurAirports, curated station table, Natural Earth 110m | `scripts/transit/build_reference_data.py` | `transit/data/reference/*.json` |

Upstream raw downloads are cached in `scripts/transit/.cache/` (gitignored). **The cache is never refreshed automatically.** To pick up upstream changes you must delete the cached file (or pass `--force` for OSM) first.

> [!IMPORTANT]
> Only `gz-foshan`, `shenzhen`, and `hong-kong` are active systems. Do **not** re-add `prd-hsr` or `gd-intercity` tabs: the user removed them because Guangdong Intercity is already drawn inside the GZ–Foshan map. `build_prd_hsr_system()`, `classify_gd_intercity_edge()`, and the `gd-intercity` branch of `is_in_static_legend()` are leftover dead code. Leave them alone unless the user asks.

## Workflow

### 1. Sync the repo
```bash
git pull --rebase origin master
```

### 2. Check whether upstream changed (before rebuilding anything)

**rmp-gallery schematics.** Compare the latest upstream commit date for each file against the cache:
```bash
for f in guangzhou shenzhen hongkong; do
  echo "== $f"
  gh api "repos/railmapgen/rmp-gallery/commits?path=public/resources/real_world/$f.json&per_page=1" \
    --jq '.[0] | "\(.commit.committer.date)  \(.commit.message | split("\n")[0])"'
  ls -l "scripts/transit/.cache/$f.json" 2>/dev/null || echo "  (not cached)"
done
```
Also check for **new** PRD-relevant gallery files (e.g. `dongguan.json`, `foshan.json`, `guangdongintercity.json`):
```bash
gh api repos/railmapgen/rmp-gallery/contents/public/resources/real_world --jq '.[].name' | grep -iE 'guang|shen|hong|dong|fo|zhu|macau|intercity'
```

**OSM geographic lines.** OSM changes continuously, so refresh when the user reports a new opening or every few months.

If nothing relevant changed, tell the user and stop.

### 3. Re-download and rebuild the schematics
```bash
rm -f scripts/transit/.cache/{guangzhou,shenzhen,hongkong,osm_stations}.json
python3 -m scripts.transit.build_systems
```
The script prints `lines`, `stations`, and `[geocode]` match counts per system (attaching WGS-84 coordinates to `stations[].geo` and `schematic.nodeGeo` for the schematic ↔ geographic morph transition). Compare them to the current baselines:

| System | Lines | Stations |
| :--- | :--- | :--- |
| gz-foshan | 26 | 506 |
| shenzhen | 16 | 364 |
| hong-kong | 12 | 100 |

Big jumps (e.g. +20 stations with no known opening) usually mean a legend or inset box has moved and is leaking through the clutter filter (see step 5).

**New lines** appear as edges whose `lineId` is not in `LINE_META[sys_id]`. They render grey and are missing from the sidebar. Add an entry to `LINE_META` with `code`, `name_en`, `name_zh`, `color` (official hex), `category`, `opened`, `length_km`, `max_speed_kmh`. Find the upstream `lineId` like this:
```bash
python3 -c '
import json,collections
d=json.load(open("scripts/transit/.cache/shenzhen.json"))
c=collections.Counter()
for e in d["graph"]["edges"]:
    a=e["attributes"]; s=a.get(a.get("style","single-color")) or {}
    col=s.get("color") or (a.get("single-color") or {}).get("color")
    if isinstance(col,list) and len(col)>=3: c[(col[1].lower(),col[2])]+=1
print(c.most_common())'
```

### 4. Refresh geographic rail lines (optional)
```bash
python3 -m scripts.transit.fetch_prd_osm --force
```
This hits the Overpass API with automatic mirror fallback. If every endpoint rate-limits, wait and retry; do not hammer the API. New openings appear automatically if they are tagged correctly in OSM (`railway=rail|subway|light_rail`, `highspeed=yes`, `usage`, `service`). Keep `PRD_HUBS` coordinates and `systems` links in sync if a new hub station opens.

### 5. Re-check map clutter (critical: the rmp-gallery maps are poster designs)

rmp-gallery files are designed as printable posters. They include titles, legends, notices, compass roses, frames, insets, and decorative nodes that must **not** appear in the interactive schematic. All cleanup lives in `scripts/transit/build_systems.py`.

**Current cleanup rules:**

1. **Coordinate exclusion zones: `is_in_static_legend(sys_id, x, y)`.** Every node inside a zone is dropped, and so is every edge touching such a node. Coordinates are in the upstream RMP canvas space.
   - `hong-kong`: `x < -120 and y > 335` removes the bottom-left legend.
   - `shenzhen`: `y > 585` (bottom legend + disclaimers), `y < -760` (title), `x < -1245` / `x > 655` (outer black frame), `x > -450 and y > 540` (bottom notices), `x > -10 and y > 290` (Tram & Pingshan Skyshuttle inset boxes, which also removes their 29 unlinked duplicate inset stations).
   - `gz-foshan`: `y > 1130` (bottom "Key to Lines & Symbols" legend, including fake sample stations 换乘站 / 城际站 / 需出闸换乘 / 车站), `y < -1040` (title 线网示意图 / Transport System Map), `x > 850 and y < -680` (top-right service-notice text box), `-980 ≤ x ≤ -890, -1060 ≤ y ≤ -900` (北/N compass rose).
2. **Node types always dropped:** `image`, `master`, `london-arrow`.
3. **Zero-length self-loop edges** (source and target at the same point) are skipped because they render as stray round dots.
4. **Text annotations** are kept only as large district / water watermarks (`fontSize ≥ 13` and `≤ 22` chars). Footnotes, split parenthesis/terminal fragments (`（ ） ( ) [ ] T1–T3`), and text already used as a station label are dropped.
5. **Unnamed station labels** are recovered by proximity (`match_nearby_labels`, ≤ 52px) from nearby small text nodes, e.g. Lo Wu, Lok Ma Chau, Shenzhen North. Status/callout strings in `SKIP_LABEL_TEXTS` (`停止对外服务`, `Service Suspended`, `地铁`, `Metro`, …) are never used as station names.
6. **Orphan duplicate stations** (0 lines, same Chinese name as a real station) are dropped.
7. **`clean_name`** strips stray leading `\` / `/` (e.g. `\香港西九龍`) and collapses whitespace and newlines.

**How to verify after a rebuild:**
- Upstream poster edits often shift a legend or title slightly, so a fixed exclusion zone can stop covering it. Dump suspicious nodes near the edges of the canvas:
  ```bash
  python3 -c '
  import json
  d=json.load(open("scripts/transit/.cache/guangzhou.json"))
  for n in d["graph"]["nodes"]:
      a=n["attributes"]
      if a.get("visible") is False: continue
      t=a.get("type"); x,y=a.get("x",0),a.get("y",0)
      if t=="text":
          c=(a.get("text") or {}).get("content","").replace("\n"," / ")
          print(f"TEXT ({x:7.1f},{y:7.1f}) fs={(a.get(\"text\") or {}).get(\"fontSize\")}: {c[:70]}")'
  ```
  Then compute the bounding box of real stations versus legend/inset nodes, and adjust the `is_in_static_legend` thresholds so they cover only the clutter and never a real terminus. Check the outermost stations of every line, e.g. GZ: 万顷沙 / 南沙客运港 / 深圳机场; SZ: 左炮台东 / 蛇口港.
- Search the rebuilt station list for fake or status entries:
  ```bash
  python3 -c '
  import json
  for s in ("gz-foshan","shenzhen","hong-kong"):
      d=json.load(open(f"transit/data/systems/{s}.json"))
      bad=[x["name_zh"] for x in d["stations"] if not x["lines"] or any(k in x["name_zh"] for k in ("换乘站","普通站","车站","停止","服务","地铁","Metro"))]
      print(s, len(d["stations"]), "suspicious:", bad[:20])'
  ```
- **Visually verify in the browser** (required). Start `python3 -m http.server 8767 --bind 127.0.0.1`, open `http://127.0.0.1:8767/transit/`, and inspect each system tab in Light and Dark. Look for leftover titles, legends, empty white boxes, dashed stems, misaligned parentheses, stray dots, and grey (unmapped) lines. Kill the server afterwards.

### 6. Cross-system hubs
Transfers between systems are defined in `CROSS_SYSTEM_HUBS` (matched by Chinese station-name substring) and resolved to station IDs by `resolve_cross_system_station_ids`. Current links: Lo Wu ↔ 罗湖, Lok Ma Chau ↔ 福田口岸, and 深圳机场 / 深圳机场北 (GZ–Foshan intercity) ↔ 机场 / 机场北 (Shenzhen Metro). If a station is renamed upstream, update the key and `station_name` here. `tests/test_transit.mjs` fails if any transfer is unresolved.

### 7. Validate, version, and publish
```bash
python3 -m scripts.common.bump_assets
python3 -m scripts.common.bump_assets --check
node --test tests/test_entities.mjs tests/test_ui_security.mjs tests/test_transit.mjs tests/test_travel_importer.mjs tests/test_worker_travel.mjs
python3 -m unittest discover -s tests
git status --short   # confirm only transit/data/*, scripts/transit/*, sw.js / index.html version bumps changed
```
Commit with a message naming the upstream change (e.g. `Refresh Shenzhen schematic: add Line 8 phase 3`). Push only when the user asks. No Cloudflare Worker deploy is needed for data-only changes.

## Guardrails
- Never commit `scripts/transit/.cache/` or any personal travel CSV/JSON.
- Keep the GPL-3.0 rmp-gallery attribution (`attribution` in `SYSTEM_OVERVIEW`) and the ODbL OpenStreetMap attribution in the outputs.
- Python's `urllib` hits macOS SSL certificate errors, so the scripts shell out to `curl`. Keep that pattern for new fetches.
- Do not hand-edit the generated JSON in `transit/data/`. Fix the build script and rebuild, so cleanups survive the next refresh.
