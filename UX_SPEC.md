# colintan.dev Briefings — Unified UX & Design Specification

Consolidated UX, visual, interaction, and architectural requirements across the entire **colintan.dev** site:
- **Home** (`/`)
- **Daily Briefing** (`/briefing/`)
- **Weekly Briefing** (`/weekly/`)
- **Bookmarks** (`/bookmarks/`)

---

## 1. Shared Design System, Theme & PWA
- **Editorial Typography & Palette (`shared/tokens.css`, `shared/briefing-base.css`):**
  - Serif display headlines (`Newsreader`), sans-serif body (`Inter`), and tabular monospace metadata (`JetBrains Mono`).
  - Terracotta accent (`--accent`) on Daily Briefing; teal/slate accent (`--weekly-accent`) on Weekly Briefing.
- **System Light/Dark Mode:**
  - Follows `prefers-color-scheme` by default and reacts live to OS changes when set to **Auto**.
  - Single `32×32` icon-only theme toggle in the titlebar cycles **Auto (System)** → **Light** → **Dark** → **Auto**, synced to `<meta name="theme-color">` and user preferences.
  - Dark mode uses a slate-blue palette (`#161b24` background, `#1d2430` surfaces). All popovers/tooltips (sparklines, company cards, location maps, source bias, share popover) use dark surfaces (`#0f141c` with subtle border) rather than inverting to white.
- **PWA, Icons & Offline Caching (`manifest.json`, `sw.js`):**
  - Adaptive light/dark `favicon.svg`, transparent 8-bit RGBA `180×180` `apple-touch-icon.png` / `apple-touch-icon-precomposed.png`, and `192`/`512`/maskable icons.
  - Root Service Worker (`sw.js`) precaches shell CSS/JS and icons, serves mutable JSON (`latest.json`, `index.json`, `markets_live.json`, `country_leaders.json`, `shared/data/entities.json`, `shared/data/places.json`) network-first with cache fallback, caches immutable archive editions (LRU cap `56`: 30 Daily + 26 Weekly), and bypasses `/auth/*`, `/user/*`, `/markets*`, and `/s/*`.
  - Asset versions (`?v=<8-char-sha256>`) and `SW_VERSION` are synchronized automatically via `python3 -m scripts.common.bump_assets` without altering `<!-- og:start -->...<!-- og:end -->` blocks.

---

## 2. Titlebar, Navigation, Settings & Auth
- **Shared Masthead (`shared/ui.js`):**
  - Breadcrumb row linking Home, Daily Briefing, Weekly Briefing, and Bookmarks (with live bookmark count badge).
  - Compact `32px`-height icon control row: **Page Share** (`#btn-share-page`), **Refresh** (spins during reload), **Customize Sections** (Daily/Weekly), **Theme Toggle**, and **Google SSO Auth** (`#auth-mount`).
  - Sticky shrunken titlebar on scroll with zero-layout-shift spacer; on narrow mobile portrait screens, secondary controls collapse into a three-dot overflow menu.
- **Customize Sections Drawer (`shared/section-settings.js`):**
  - Drag-and-drop section reordering, visibility toggles, **Expand All / Collapse All**, **Brief Style** (`Regular` prose vs `Bullets` point list), and **Show Listen (TTS)** toggle.
  - Section expand/collapse states persist across reloads and sync across devices when signed in.
- **Google SSO & Cloud Sync (`shared/auth.js`, Cloudflare Worker KV):**
  - Optional Google sign-in via Cloudflare Worker (`/auth/*`, `/user/state`).
  - Syncs bookmarks (LWW merge with tombstones) and preferences (theme, section order/collapse, brief style, TTS visibility, Around the World filter) across devices; works fully offline via `localStorage` when signed out.
- **Sticky Section Tab Bar & Footer:**
  - Horizontal sticky section nav with scroll-spy and centered auto-scroll on narrow screens; no fetch status dots in the tab bar.
  - Clean section titles (`h2` / `h3`) with minimalist inline collapse chevrons; clicking a collapsible section's title toggles expand/collapse. No uppercase `.kicker` subtitles above section headers.
  - Footer displays section data-source health indicators and back-to-top anchor.

---

## 3. Sharing (Links & 2× Retina Card/Page Images)
- **Unified Share Popover (`shared/bookmarks.js`, `shared/share-card.js`):**
  - Clicking any card or titlebar Share button opens a compact icon-only popover with **Share Link** and **Share as Image**.
  - On touch/iOS devices: Link uses `navigator.share({ title, url })`; Image uses image-only `navigator.share({ files: [file] })` so iOS Photos/Messages save/send cleanly without extra text. On desktop: copies link or PNG image to clipboard (falling back to `.png` download).
  - Share buttons stay clipped cleanly inside card boundaries (`overflow: hidden`), peeking from the top inner edge on hover (desktop) or card tap (mobile).
  - `shared/share-card.js` is lazy-loaded when the share popover opens.
- **Mobile-Portrait Share Image Format (`shared/share-card.js`):**
  - `440px` logical width (`880px` at 2× Retina), `1:1` square minimum (`440×440`), growing naturally into portrait (`~4:5`+) for longer cards.
  - Preserves light/dark theme palette, bolding, italics, country flags, company logos (routed through same-origin `/logo?domain=...` CORS proxy to prevent canvas tainting), vector US party badges (`D`/`R`), and native canvas vector sparklines for stocks, conflicts, and prediction markets.
  - Cards shared from `/bookmarks/` automatically resolve and display their original edition date.
- **Sharable Surfaces:**
  - **Daily Briefing:** Top News, Positive News, Local News (EN & 中文), Morning Brief, Afternoon Brief, Conflict Trackers, US Politics Pulse (Prediction Markets, Legislative & Executive Tracker, Trending Topics), and **Expanded Stock Cards only** (collapsed stock tiles are not sharable).
  - **Weekly Briefing:** Sunday Digest, Quote of the Week, Science/Culture/History cards, This Week in History milestones, Around the World popover/docked cards, and Long Reads.
  - **Titlebar Page Share (`#btn-share-page`):**
    - Link shares the dated edition URL (`/briefing/?date=...` or `/weekly/?date=...`).
    - **Daily Image:** Renders **Overview (2×2 KPI strip) & Morning/Afternoon Brief** only.
    - **Weekly Image:** Renders **Sunday Digest & Quote of the Week** only.
  - **Deep Links (`/s/<d|w>/<YYYY-MM-DD>/<card-id>`):** Opening a shared card link automatically expands collapsed parent sections (and the matching expanded stock card, Local News region, or Non-US Markets list) and highlights the target card.

---

## 4. Text-to-Speech Reader Mode (`shared/tts-loader.js`, `shared/tts.js`)
- Opt-in via **Customize Sections → Show Listen** (`show_listen` preference).
- `shared/tts.js` is deferred behind the lightweight `shared/tts-loader.js` facade until enabled or triggered.
- Supports section-level queues (Briefs, Digest, Top News, Science, Culture, History, Long Reads, Local News, Positive News) and per-card/per-bullet play buttons, with floating playback bar (play/pause, skip, speed, voice selection, and English/Chinese language routing for Local News).

---

## 5. Inline Entity Recognition & Interactive Tooltips (`shared/entities.js`, `shared/places.js`, `shared/country-map.js`)
- **Data Architecture:**
  - Single-file entity registry (`shared/data/entities.json`: 173 companies/orgs/labs, 146 people, 14 US party aliases) and extracted place registry (`shared/data/places.json`: 736 places, 1,463 aliases) hydrated in parallel on page load.
  - Edition-level `{ entityMap, overlayTrie }` is memoized per edition; `shared/country-map.js` (TopoJSON/GeoJSON decoders & SVG builder) is lazy-loaded on first place hover/tap.
  - Tier-1 LLM `entities[]` canonical identities (`person`, `company`, `place`, `work`, `none`) take precedence over static registries; `wiki_title` values are URL-decoded before display.
- **Formatting & Badges:**
  - Semantic `**bold**` key takeaways, `*italic*` human names (`.person-mention`) and titled creative works (`.work-mention`), excluding non-person Title-Case phrases.
  - **Countries & Demonyms (203 regions):** `16×12px` vector flags (`flagcdn`), shared dashed underline, deduplicated per paragraph.
  - **Sub-National Places & Cities:** 7 continents, 50 US states + DC, 31 Chinese provinces, 13 Canadian provinces/territories, 22 Guangdong cities/regions (including `Greater Bay Area` / `大湾区`), 32 California cities/regions (`Bay Area` / `湾区`, `Silicon Valley`), 49 US state capitals, 26 Chinese provincial capitals, 17 Canadian cities, 31 major US cities, 11 major Chinese cities, and 243 global cities.
  - **US Political Parties:** Crisp blue **`D`** / red **`R`** vector badges with tinted underlines, deduplicated per paragraph.
  - **Companies & AI Labs (173 domains):** High-res logos deduplicated per paragraph; live public tickers render in green/red performance pills; private companies/AI labs render in neutral pills when pill mode is active.
- **Hover / Tap Tooltip Rules:**
  - **Desktop:** Hover shows company facts (logo, live quote, country, valuation/status, budget, bias gauge, leader), place contour map (with pinpoint marker for cities and tiny regions like PEI, plus country leader when available), or person/work Wikipedia title; click opens Wikipedia in a new tab.
  - **Touch Devices:** Tooltips open **only** on a completed tap (`click`), never on `pointerdown` or scroll, and include an explicit `Wikipedia ↗` link; dismiss on outside tap or scroll.
- **Source Bias Popovers (`shared/ui.js`):**
  - Every source chip displays a color-coded half-ring bias gauge popover on hover (desktop) or tap with `Open ↗` (touch), with an explicit `Source · Unrated` fallback for unknown outlets.

---

## 6. Home Page (`/`)
- Landing portal (`index.html`, `home.js`) introducing Daily Briefing, Weekly Briefing, and Bookmarks with quick-launch cards, live theme toggle, Google SSO mount, and bookmark count badge.

---

## 7. Daily Briefing (`/briefing/`)
- **Archive Retention:** 30-day rolling archive (`latest.json` + `archive/YYYY-MM-DD.json`), navigable via `‹` / date dropdown / `›`.
- **Overview & Briefs (`#executive`):**
  - **KPI Strip (Signals):** 4 cards — **S&P 500**, **VIX Volatility**, **US 10Y Yield**, and **Highest Conflict Activity**. Collapsed behind a summary toggle (`S&P 500 <price> (<change>)`) on mobile (`<= 680px`).
  - **Morning Brief & Afternoon Brief:** Symmetric `{ generated_at, bullets }` panels with local generation timestamps, sentiment half-rings, category pills, optional Listen buttons, and individual Share buttons. At most one stock-market-focused bullet per brief.
- **Top News (`#news`):**
  - Category filter pills (`World`, `Economy`, `Tech`, `Policy`, `Science`, no `All` button — clicking the active filter resets to all).
  - `Morning` / `Afternoon` edition badges.
  - Stories substantially similar to yesterday's edition (evaluated via Latin words + CJK character bigrams, ignoring bare 4-digit years) load collapsed with a `From yesterday` pill and a fixed-width `More ▾` / `Less ▴` toggle (equal widths so the badge row never re-wraps on expand). Collapsed cards keep the exact padding of regular cards (tag row and headline align), are sorted after all fresh stories, and on desktop only stack into `.news-stack` cells (up to 3 per cell) when sharing a row with a full-height card; otherwise they flow across separate columns. Same behavior applies to Local News.
- **Stock Market Trends (`#markets`, collapsed by default):**
  - Freshness dot beside live market timestamp: Green (`< 45m`), Amber (`45m–3h`), Red (`> 3h`); live updates served exclusively via first-party Cloudflare Worker (`/markets`) + static `markets_live.json` (no untrusted public CORS relays).
  - **Fear & Greed Index:** Compact bar gauge (`FEAR & GREED`, `Prev Close`, `1W Ago`, `1M Ago`).
  - **Timeframes:** `1D`, `7D`, `30D` (defaults to `1D` on weekdays, `7D` on weekends); native trading-day windows for US equities/indices (with dimmed extended hours + 4 PM close divider), `^TNX`, `CL=F`/`GC=F`, and rolling 24h `BTC-USD`.
  - **Watchlist & Magnificent 7 Tiles:** 2-column mobile portrait grid; tapping expands a single tile to `2×2` with taller chart, `1D / 7D / 30D / Low / High` stats, and an expanded-only Share button. Horizontal chart scrubbing never collapses the tile; tapping a Mag 7 company name opens its company tooltip.
  - **S&P 500 GICS Sector Heatmap:** Collapsible sub-block sorted by active timeframe return.
- **Global Conflict Tracker (`#conflicts`, collapsed by default):**
  - Per-theater cards with region, status badge (`escalating` / `elevated` / `stable` / `de-escalating`), `14D GDELT` intensity score + 7D trend + interactive 14-day sparkline, summary, linked timeline events, and Share button.
- **US Politics Pulse (`#politics`, collapsed by default):**
  - **Prediction Markets:** Aggregates Polymarket & Kalshi with interactive 30-day probability sparklines (3×/day 8h UTC buckets), 24h delta pills, volume, and a collapsible **Non-US Markets** subsection.
  - **Legislative & Executive Tracker:** Full-width titles with stacked branch/chamber tags.
  - **Trending Topics & Framing Shifts:** Momentum pills (`surging` / `rising` / `steady` / `fading`) and framing notes.
- **Local News (`#local-news`, collapsed by default):**
  - Regional switcher (**Bay Area** and **China**, with **China** defaulting to **`EN`** and toggling cleanly to **`中文`**).
  - First-visit region switch scrolls cleanly to the top of the section.
- **Positive News (`#positive`, collapsed by default):**
  - Uplifting stories with bookmark, TTS, and share controls; reorderable via Customize Sections.

---

## 8. Weekly Briefing (`/weekly/`)
- **Archive Retention:** 26-week (182-day) rolling Sunday edition archive.
- **Sunday Digest & Quote of the Week (`#overview`):**
  - Curated weekly digest bullets (Regular / Bullets toggle, TTS, Share) followed by the **Idea & Quote of the Week** callout card (Share).
- **Editorial Learning Sections (`#science`, `#culture`, `#history`):**
  - Section narrative + curated story cards with discipline/category pills, takeaway callouts, source bias chips, bookmarks, TTS, and Share.
  - **This Week in History** sub-block under History: anniversary timeline cards with year/date badges and Share buttons.
- **Around the World (`#around-world`):**
  - Interactive world map (lazy-loaded TopoJSON) with filterable **All / Geology / Cuisine** pins and legend chips.
  - Desktop floating hovercard / mobile docked card displaying country flag, place & region (no raw lat/long), fun fact/dish summary, Wikipedia link, bookmark, TTS, and Share; hovercard stays open while interacting with the Share popover.
- **Long Reads & Essays (`#longreads`, collapsed by default):**
  - Curated deep-dive essays with reading-time tags, bookmarks, TTS, and Share.

---

## 9. Bookmarks (`/bookmarks/`)
- **Saved Collection (`bookmarks/index.html`, `bookmarks/app.js`):**
  - Stores up to **100** bookmarks (`MAX_BOOKMARKS`) across Daily (30-day TTL) and Weekly (182-day TTL) editions, with LWW cloud sync when signed in and automatic pruning of expired tombstones.
  - Filter by **All / Daily / Weekly / Around the World**, search by title/source/badge, and view expiry status (`Active`, `Expiring soon`, `Expired`) with one-click cleanup for stale items.
  - Hydrates full original cards from edition archives (with bilingual EN/中文 toggle for saved China Local News stories), supporting inline entity tooltips, source bias popovers, TTS playback, link sharing, and 2× Retina card image sharing (including original edition date).
