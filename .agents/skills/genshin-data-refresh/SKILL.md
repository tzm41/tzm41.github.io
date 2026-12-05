---
name: genshin-data-refresh
description: Check for and pull new Genshin Impact patch data (characters, weapons, banners, achievements) from MadeBaruna/paimon-moe plus gi.nanoka.cc IDs and character birthdays for colintan.dev/genshin/, mirror compressed WebP icons, validate the rebuilt datasets and tests, and prepare for GitHub Pages publishing.
---
# Genshin Tracker Data Refresh Skill

Use this skill when the user asks to refresh, update, or check for a new Genshin Impact patch on the Genshin Tracker (`/genshin/`): new characters, new weapons, new event/chronicled banners, new achievements, or updated `gi.nanoka.cc` IDs and character birthdays.

All commands run from the `tzm41.github.io` repo root.

## Data Sources & Outputs

| Dataset / Asset | Upstream source | Script | Output (committed) |
| :--- | :--- | :--- | :--- |
| Characters & Weapons catalog (EN + ZH names, stats) | `MadeBaruna/paimon-moe` (MIT): `src/data/characters.js`, `weaponList.js`, `data/weapons/zh.json`, `locales/items/zh.json` | `scripts/genshin/sync_paimon_data.py` | `genshin/data/catalog.json` |
| Nanoka out-link IDs (`nanokaId`) & character `birthday` (`[m, d]`) | `gi.nanoka.cc`: `https://static.nanoka.cc/manifest.json` → `gi/<live>/{character,weapon}.json` (Aether `10000005-*` for Travelers; Traveler placeholder birthdays omitted) | same | `genshin/data/catalog.json` |
| Banner schedule & featured pools | `MadeBaruna/paimon-moe`: `src/data/banners.js`, `src/data/bannersDual.js` | same | `genshin/data/banners.json` |
| Achievements database (EN & Simplified Chinese) | `MadeBaruna/paimon-moe`: `src/data/achievement/en.json`, `src/data/achievement/zh.json` | same | `genshin/data/achievements.json`, `genshin/data/achievements.zh.json` |
| Character icons (256×256 WebP) | `gi.nanoka.cc`: `static.nanoka.cc/assets/gi/<icon>.webp` (fallback: `MadeBaruna/paimon-moe` `static/images/characters/*.png`) | same | `genshin/img/characters/*.webp` |
| Weapon icons (96×96 WebP) | `MadeBaruna/paimon-moe`: `static/images/weapons/*.png` | same | `genshin/img/weapons/*.webp` |
| Element & weapon-type icons (64×64 WebP) | `MadeBaruna/paimon-moe`: `static/images/elements/*.png`, `static/images/weapons/*.png` | same | `genshin/img/elements/*.webp`, `genshin/img/weapon-types/*.webp` |
| UI currency icons (64×64 WebP) | `MadeBaruna/paimon-moe`: `static/images/primogem.png`, `intertwined_fate.png` | same | `genshin/img/*.webp` |

The upstream sparse shallow checkout is cached in `scripts/genshin/.cache/paimon-moe` and downloaded Nanoka avatars in `scripts/genshin/.cache/nanoka-icons` (both gitignored). Running `sync_paimon_data.py` fetches only the sparse paths listed above (~10 MB instead of the full 550+ MB upstream repo), queries `static.nanoka.cc` via `curl` for `nanokaId`, `birthday`, and `256×256` character portraits, and compresses icons to RGBA WebP (256×256 quality 84 for characters; 96×96 quality 80 for weapons; 64×64 for UI/element/weapon-type icons) via Pillow.

## Workflow

### 1. Sync the repo
```bash
git pull --rebase origin master
```

### 2. Check whether upstream `MadeBaruna/paimon-moe` or `gi.nanoka.cc` has newer data
Compare the recorded `meta.upstream_commit` in `genshin/data/catalog.json` against `MadeBaruna/paimon-moe` `main`, and check Nanoka's live version:
```bash
python3 -c 'import json; m=json.load(open("genshin/data/catalog.json"))["meta"]; print("Local:", m["upstream_commit"], m["upstream_date"], "patch", m["latest_version"])'
gh api "repos/MadeBaruna/paimon-moe/commits/main" --jq '"Upstream: \(.sha[:12])  \(.commit.committer.date)  \(.commit.message | split("\n")[0])"'
curl -fsSL "https://static.nanoka.cc/manifest.json" | python3 -c 'import json,sys; print("Nanoka GI live:", json.load(sys.stdin).get("gi", {}).get("live"))'
```
If both `paimon-moe` and `gi.nanoka.cc` are already reflected in `catalog.json` (and no missing `nanokaId` or `birthday` entries exist), tell the user it is already up to date and stop.

### 3. Pull upstream patch data, Nanoka IDs/birthdays & mirror compressed WebP icons
Prerequisites: Python 3 with `Pillow` (WebP support), `node` (for evaluating upstream JS modules without `npm install`), and `curl` (for fetching `static.nanoka.cc` JSON & avatars).
```bash
python3 -m scripts.genshin.sync_paimon_data
```
Review the summary output:
- **Latest patch detected** (e.g. `7.2` → `7.3`)
- **Characters counts**: verify `webp` matches total characters (with `[129 @ 256px]` hi-res Nanoka portraits), `nanoka` matches **100%** of characters, and `birthdays` matches **100%** of non-Traveler characters (total minus 7 Traveler elements).
- **Weapons counts**: verify `webp` and `nanoka` both match **100%** of weapons.
- If any new character or weapon is missing a `nanokaId` or `birthday`, check for an EN/ZH spelling discrepancy between `paimon-moe` and `https://static.nanoka.cc/gi/<live>/{character,weapon}.json` (or check if a new character was added to `paimon-moe` before Nanoka published it).
- If any new character/weapon is missing a WebP icon, check whether upstream named the PNG differently in `scripts/genshin/.cache/paimon-moe/static/images/{characters,weapons}/`.
- **Banners counts** (`char`, `weapon`, `chronicled`)
- **Achievements count** and total primogems
- **WebP compression** savings and pruned stale files

### 4. Validate datasets, bump asset hashes, and run tests
```bash
python3 -m scripts.common.bump_assets
python3 -m scripts.common.bump_assets --check
node --test tests/test_genshin.mjs tests/test_worker_genshin.mjs tests/test_ui_security.mjs
git status --short
```
Verify that `git status --short` only shows changes under `genshin/data/`, `genshin/img/`, and (if needed) `sw.js` / `genshin/index.html` asset hashes. Never commit `scripts/genshin/.cache/`.

### 5. Commit and publish
Commit with a concise message naming the patch and upstream commit (e.g., `Refresh Genshin patch 7.3 data & WebP icons (paimon-moe <sha>)`). Push only when the user asks. No Cloudflare Worker deploy is needed for static data/icon refreshes.

## Guardrails
- Never commit `scripts/genshin/.cache/` or any personal `paimon-moe-local-data.json` export.
- Never hand-edit generated files in `genshin/data/`; fix `scripts/genshin/sync_paimon_data.py` and re-run with `--no-fetch` (or full fetch for Nanoka updates) so fixes survive future refreshes.
- Keep MIT attribution to `MadeBaruna/paimon-moe` intact in `genshin/data/catalog.json` and `genshin/index.html`.
- Keep icon sizes compact (`<= 256×256` WebP for characters, `<= 96×96` for weapons) and avoid mirroring `static/images/characters/full/` splash art into the repo.
