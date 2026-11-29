# Daily Briefing — UX & Design Specification

Consolidated UX, visual, and interaction requirements for `tzm41.github.io/briefing/`.

---

## 1. Theme & Appearance
- **System Light/Dark Mode Support:** The website must follow the user's system light/dark mode preference (`prefers-color-scheme`) by default and react live to OS theme changes when set to Auto.
- **Single Icon-Only Theme Toggle:** A compact `32×32` icon-only button in the titlebar cycles through **Auto (System)** (half-filled contrast circle) → **Light** (sun) → **Dark** (moon) → **Auto**, with tooltips indicating the current and next mode.
- **Dark Theme Styling:** Slate-blue dark palette (`#161b24` background, `#1d2430` surfaces). All hover tooltips (graph sparklines, company cards, location maps, source bias popovers) adopt a dark surface (`#0f141c` with subtle border) in dark mode rather than inverting to bright white.
- **Adaptive Branding:** Light/dark adaptive SVG favicon, PWA manifest, and iOS touch icon.

---

## 2. Titlebar, Navigation & Footer
- **Titlebar Controls:**
  - Compact `32px`-height control row: **Expand All / Collapse All** button, **Archive date navigator** (`‹` / dropdown / `›`), icon-only **Refresh** button (spins while re-fetching index, current edition, and live markets with `cache: "no-store"`), and icon-only **Theme** toggle.
  - Titlebar `Updated ...` timestamp reflects the latest update time across both Morning Brief and Afternoon Brief, formatted in the viewer's local timezone.
- **Sticky Section Tab Bar:**
  - Horizontal sticky nav with scroll-spy and centered auto-scroll on narrow screens.
  - Market section tab is labeled **`Market`** (not `Markets & Sectors`).
  - No section fetch status dots in the tab bar.
- **Section Headers:**
  - Clean titles only — **no** small uppercase `.kicker` subtitles above section titles.
  - Top two brief cards are titled **`Morning Brief`** and **`Afternoon Brief`**.
  - Section summary paragraphs (`.section-narrative`) span **`90%`** max-width.
- **Footer / Footnote:**
  - Houses the 4 section fetch status indicators (`News`, `Markets`, `Conflicts`, `Politics`) moved out of the tab bar.
  - Displays the local timestamp of the latest company facts refresh (`Company facts updated ...`).

---

## 3. Overview, Briefs & Collapsible Sections
- **KPI Strip (Signals):**
  - 4 cards: **S&P 500**, **VIX Volatility**, **US 10Y Yield**, and **Highest Conflict Activity** (no Top Politics Market card).
  - On mobile (`<= 680px`), collapsed by default behind a toggle bar that displays **`S&P 500 <price> (<change>)`** when collapsed and **`Signals`** when expanded.
- **Morning Brief & Afternoon Brief:**
  - Symmetric `{ generated_at, bullets }` structure (`briefing.morning_brief`, `briefing.afternoon_brief`).
  - Each panel displays its own local generation time tag in the top-right corner (replacing any model/Gemini label).
  - Each brief is limited to **at most one item primarily about the stock market**.
  - Each bullet stacks its 7-level sentiment half-ring SVG gauge + category pill above the text.
- **Default Collapsed State & Clickable Titles:**
  - **Stock Market Trends**, **S&P 500 GICS Sector Heatmap**, **Global Conflict Tracker**, **US Politics Pulse**, and **Local News** all load **collapsed by default**.
  - Clicking any collapsible section's **title** (`h2` / `h3`) toggles expand/collapse in sync with its Expand/Collapse button and the titlebar **Expand All / Collapse All** control.
- **Positive News Placement:**
  - User-toggleable placement between **below Brief** and **bottom of the entire page** (below all other sections, including Local News).

---

## 4. Top News & Local News
- **Category Filter Bar:**
  - Categories: `World`, `Economy`, `Tech`, `Policy`, `Science` (**no `All` button**).
  - All news displays when no filter is active; clicking the currently active category resets the filter to show all news.
- **Edition & Continuation Badges:**
  - Top News cards display a **`Morning`** badge (terracotta accent) or **`Afternoon`** badge (warm amber) to distinguish morning vs afternoon-added breaking stories.
  - Stories substantially similar to the prior day's edition load **collapsed** with a `From yesterday` pill and an `Expand ▾` button.
- **Source Bias Tooltips:**
  - Color-coded half-ring bias gauge popover for each source chip (hover on desktop; tap popover with `Open ↗` link on touch).
- **Local News:**
  - Collapsible regional digest (**Bay Area** and **China**), with **China** defaulting to **`EN`** and toggling cleanly to **`中文`**.
- **AI Tech Coverage:**
  - Tech feeds include dedicated AI news sources (TechCrunch AI, MIT Technology Review AI, The Verge AI, Google News AI).

---

## 5. Stock Market Trends & Interactive Graphs
- **Freshness Indicator:**
  - Colored dot beside the market update timestamp indicates data freshness: **Green** (`< 45m`), **Amber** (`45m–3h`), **Red** (`> 3h`).
  - Hover text shows status and relative age only (e.g., `stale · 7h ago`, `fresh · 12m ago`), without repeating the timestamp.
- **Timeframe Selector:**
  - Options: **`1D`**, **`7D`** (backed by 5-trading-day data), **`30D`**.
  - Defaults to **`1D`** on weekdays and **`7D`** on weekends.
- **1D Chart Windows & Visuals:**
  - **US Equities & Indices:** Maps onto the US trading day (`9:30 AM – 4:00 PM ET`, extending to `8:00 PM ET` when extended-hours bars exist). Un-traded future hours remain empty on the right; after-hours segments render dimmer (`0.45` opacity) with a dotted 4:00 PM ET close divider.
  - **US 10Y Yield (`^TNX`):** Native `9:30 AM – 3:00 PM ET` window (final 30m bar at `2:30 PM ET`).
  - **WTI Crude (`CL=F`) & Gold (`GC=F`):** Full calendar day `00:00 – 24:00 ET` with future hours left empty.
  - **Bitcoin (`BTC-USD`):** Rolling 24-hour window plotted edge-to-edge.
- **Stock Tile Layout & Tap-to-Expand:**
  - Compact 2-column grid on mobile portrait (`repeat(2, minmax(0, 1fr))`), dense auto-flow packing.
  - Clicking/tapping a stock card expands it to **2×2 (4 tiles)** with a taller `112px` chart and `1D / 7D / 30D / Low / High` stats; tapping again shrinks it. Only **one** tile can be expanded at a time.
  - Sparkline uses `vector-effect: non-scaling-stroke` so the line stays thin when enlarged, and an HTML overlay `.spark-dot` so the hover marker stays perfectly circular at every card size.
  - Dragging horizontally to scrub chart values does not accidentally collapse the card.
- **Magnificent 7 Cards:**
  - Display high-resolution company logos beside the company name (using Google's logo for Alphabet).
  - Hovering (desktop) or tapping (mobile) the company name shows the **company facts tooltip** instead of expanding/shrinking the card.

---

## 6. US Politics Pulse
- **Prediction Markets:** Aggregates both **Polymarket** and **Kalshi** (supplementing/falling back automatically), showing the source name (`Polymarket` / `Kalshi`) and volume in each card footer.
- **Legislative & Executive Tracker:** Stacks the branch/chamber tag **above** the card title so titles span the full card width.
- **Title Treatments:** Prediction Market questions, Legislative & Executive Tracker titles, and Trending Topic titles all receive italicized human names, country/region underlines & flags, US party badges, and company logos.

---

## 7. Inline Entity Recognition & Hover/Tap Tooltips
- **Text Formatting:**
  - Semantic `**bold**` key takeaways (supporting nested `*italic*` names without markdown artifacts).
  - Human person names rendered in `*italics*` across both body text and titles, while excluding non-person Title-Case phrases (e.g., `Nvidia CEO Reinstatement`).
- **Countries, Territories & Demonyms (~203 regions, 464+ aliases):**
  - Recognizes country/region names, Chinese names, and adjectives/demonyms (e.g., `Israeli`, `Russian`, `Salvadoran`, `Malian`).
  - Displays a uniform `16×12px` vector flag icon (`lipis/flag-icons`) vertically centered with text, plus a shared dashed underline across flag and name.
  - **Per-paragraph flag deduplication:** Each country's flag renders at most once per paragraph; repeat mentions keep the dashed underline without repeating the flag.
  - **Hover/tap map tooltip:** Lazy-loads world TopoJSON and highlights the country's real contour (or all 27 EU states for EU, pinpoint marker for small territories) inside its continent map, showing the flag, name, **capital** (without a `Capital:` prefix), and continent.
- **Sub-National Places (US States, Chinese Provinces, California & Guangdong Cities):**
  - Recognizes all **50 US states + DC**, **31 mainland Chinese provinces**, **21 Guangdong cities**, and **32 California cities/regions** with the same dashed underline.
  - **States & Provinces:** Hover/tap shows the state/province highlighted inside the US or China map, with its capital on bottom-left and country on bottom-right.
  - **Cities (CA & GD):** Hover/tap zooms directly onto the parent state/province contour (`California` or `Guangdong`) with a pinpoint marker, and displays a single-line footer with flag + city name on the left and state/province name on the right (nothing else on bottom-left).
- **US Political Parties:**
  - Recognizes Democratic and Republican party phrases (`Democrats`, `Democratic Party`, `Senate Democrats`, `GOP`, `Republicans`, `Republican Party`, `DNC`, `RNC`, etc.).
  - Renders crisp blue **`D`** / red **`R`** vector badges with color-tinted dashed underlines and per-paragraph icon deduplication.
- **Companies & Frontier AI Labs (81 domains):**
  - High-resolution (`128px`) company logos vertically centered with text, deduplicated per paragraph.
  - Publicly traded stocks render in green/red performance pills; non-publicly-traded companies and frontier AI labs (`OpenAI`, `DeepSeek`, `Mistral`, `Perplexity`, `Cohere`, `Hugging Face`, `Safe Superintelligence`, `Huawei`, `ByteDance`, `Stripe`, etc.) render in matching neutral **gray** pills.
  - **Rich Company Facts Tooltip:** Shows logo, company name, live quote (if public), flag + country, valuation/market cap, and CEO/leader — backed by `briefing/data/company_facts.json` (refreshed daily via GitHub Actions for public market caps & CEOs, weekly via Antigravity for private labs, and immediately on breaking CEO/valuation news).
- **Touch Device Tooltip Rule:**
  - On touch devices, company and location tooltips **only** appear on a completed tap (`click` — tap down + release) and never on `pointerdown` or scroll gestures; they dismiss on outside tap or scroll.
