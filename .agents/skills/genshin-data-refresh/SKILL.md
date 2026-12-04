---
name: genshin-data-refresh
description: Check for and pull new Genshin Impact patch data (characters, weapons, banners, achievements) from MadeBaruna/paimon-moe for colintan.dev/genshin/, mirror compressed WebP character and weapon icons, validate the rebuilt datasets and tests, and prepare for GitHub Pages publishing.
---
# Genshin Tracker Data Refresh Skill

Use this skill when the user asks to refresh, update, or check for a new Genshin Impact patch on the Genshin Tracker (`/genshin/`): new characters, new weapons, new event/chronicled banners, or new achievements.

All commands run from the `tzm41.github.io` repo root.

## Data Sources & Outputs

| Dataset / Asset | Upstream source (`MadeBaruna/paimon-moe`, MIT) | Script | Output (committed) |
| :--- | :--- | :--- | :--- |
| Characters & Weapons catalog (EN + ZH names) | `src/data/characters.js`, `weaponList.js`, `data/weapons/zh.json`, `locales/items/zh.json` | `scripts/genshin/sync_paimon_data.py` | `genshin/data/catalog.json` |
| Banner schedule & featured pools | `src/data/banners.js`, `src/data/bannersDual.js` | same | `genshin/data/banners.json` |
| Achievements database (EN & Simplified Chinese) | `src/data/achievement/en.json`, `src/data/achievement/zh.json` | same | `genshin/data/achievements.json`, `genshin/data/achievements.zh.json` |
| Character icons (96×96 WebP) | `static/images/characters/*.png` | same | `genshin/img/characters/*.webp` |
| Weapon icons (96×96 WebP) | `static/images/weapons/*.png` | same | `genshin/img/weapons/*.webp` |
| UI currency icons (64×64 WebP) | `static/images/primogem.png`, `intertwined_fate.png` | same | `genshin/img/*.webp` |

The upstream sparse shallow checkout is cached in `scripts/genshin/.cache/paimon-moe` (gitignored). Running `sync_paimon_data.py` fetches only the sparse paths listed above (~10 MB instead of the full 550+ MB upstream repo) and converts PNGs to compressed RGBA WebP (max 96×96, quality 80, method 6) via Pillow.

## Workflow

### 1. Sync the repo
```bash
git pull --rebase origin master
```

### 2. Check whether upstream `MadeBaruna/paimon-moe` has a newer commit
Compare the recorded `meta.upstream_commit` in `genshin/data/catalog.json` against `MadeBaruna/paimon-moe` `main`:
```bash
python3 -c 'import json; m=json.load(open("genshin/data/catalog.json"))["meta"]; print("Local:", m["upstream_commit"], m["upstream_date"], "patch", m["latest_version"])'
gh api "repos/MadeBaruna/paimon-moe/commits/main" --jq '"Upstream: \(.sha[:12])  \(.commit.committer.date)  \(.commit.message | split("\n")[0])"'
```
If the commit hashes match and no data change is needed, tell the user it is already up to date and stop.

### 3. Pull upstream patch data & mirror compressed WebP icons
Prerequisites: Python 3 with `Pillow` (WebP support) and `node` (for evaluating upstream JS modules without `npm install`).
```bash
python3 -m scripts.genshin.sync_paimon_data
```
Review the summary output:
- **Latest patch detected** (e.g. `7.2` → `7.3`)
- **Characters / Weapons counts** and `0 missing` WebP icons (if any new character/weapon shows missing icon, check whether upstream named the PNG differently in `scripts/genshin/.cache/paimon-moe/static/images/{characters,weapons}/`)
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
- Never hand-edit generated files in `genshin/data/`; fix `scripts/genshin/sync_paimon_data.py` and re-run with `--no-fetch` so fixes survive future refreshes.
- Keep MIT attribution to `MadeBaruna/paimon-moe` intact in `genshin/data/catalog.json` and `genshin/index.html`.
- Keep icon sizes compact (`<= 96×96` WebP) and avoid mirroring `static/images/characters/full/` splash art into the repo.
