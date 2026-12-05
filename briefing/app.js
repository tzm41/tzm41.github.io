/**
 * Daily Briefing Dashboard — Client Application (Zero-Build ES Module)
 */

import {
  escapeHtml,
  safeUrl,
  escapeRegex,
  fmtReadableDate,
  fmtLocalTimestamp,
  fetchJson,
} from "../shared/utils.js";
import {
  initTheme,
  initMasthead,
  renderEditionDate,
  initScrollSpy,
  focusCardById,
  focusSharedCardFromUrl,
  attachCollapseToHeading,
  anchorCollapsedSection,
  createCollapsibleManager,
  renderSourceChip,
  showToast,
  syncButtonGroup,
  renderSourceHealth as renderSourceHealthStrip,
} from "../shared/ui.js";
import {
  buildPersonNameRegexFromTexts,
  createEntityFormatter,
  initEntityOverlays,
  loadSharedEntityData,
} from "../shared/entities.js";
import {
  createBookmarkRegistry,
  bindBookmarkCountBadge,
  bindBookmarkToggle,
  renderShareButton,
  syncPageShareButton,
  makeShareSlug,
} from "../shared/bookmarks.js";
import {
  initAuth,
  getLocalPreferences,
  setPreference,
} from "../shared/auth.js";
import { initSectionSettings } from "../shared/section-settings.js";
import { createArchiveController } from "../shared/archive-nav.js";
import { initPwa } from "../shared/pwa.js";
import {
  createBriefCardMatcher,
  renderBriefBullets as renderSharedBriefBullets,
  renderDailyStoryCard,
  resolveLocalStoryTag,
} from "../shared/cards.js";
import {
  initTts,
  setTtsEnabled,
  tts,
  buildReaderText,
  renderTtsCardButton,
  createTtsRegistry,
  bindTtsTriggers,
} from "../shared/tts-loader.js";
import {
  fmtPct,
  fmtPrice,
  deltaClass,
  buildSparklineSvg,
  createMarketsController,
} from "./markets.js";

const DATA_BASE = "./data";



const state = {
  index: null,
  currentDate: null,
  viewingLatest: true,
  briefing: null,
  priorBriefing: null,
  tickerMap: new Map(),
  inlineTickerRe: null,
  newsCategory: "All",
  marketTimeframe: [0, 6].includes(new Date().getDay()) ? "5d" : "1d",
  expandedQuoteSymbol: null,
  localRegionId: null,
  localLang: "en",
  localExpanded: false,
  briefStyle: getLocalPreferences().brief_style === "bullets" ? "bullets" : "regular",
  companyFacts: null,
  countryLeaders: null,
};

const els = {
  editionDate: document.getElementById("edition-date"),
  generatedMeta: document.getElementById("generated-meta"),
  dateSelect: document.getElementById("date-select"),
  btnPrevDay: document.getElementById("btn-prev-day"),
  btnNextDay: document.getElementById("btn-next-day"),
  btnExpandAll: document.getElementById("btn-expand-all"),
  btnSharePage: document.getElementById("btn-share-page"),
  btnRefresh: document.getElementById("btn-refresh"),
  themeToggle: document.getElementById("theme-toggle"),
  authMount: document.getElementById("auth-mount"),
  navBookmarksCount: document.getElementById("nav-bookmarks-count"),
  sourceHealth: document.getElementById("source-health"),
  statusBanner: document.getElementById("status-banner"),
  kpiWrapper: document.getElementById("kpi-wrapper"),
  btnToggleKpi: document.getElementById("btn-toggle-kpi"),
  kpiToggleSummary: document.getElementById("kpi-toggle-summary"),
  kpiStrip: document.getElementById("kpi-strip"),
  morningPanel: document.getElementById("morning-panel"),
  synthesisModeTag: document.getElementById("synthesis-mode-tag"),
  executiveList: document.getElementById("executive-list"),
  afternoonPanel: document.getElementById("afternoon-panel"),
  afternoonTimeTag: document.getElementById("afternoon-time-tag"),
  afternoonList: document.getElementById("afternoon-list"),
  newsFilters: document.getElementById("news-filters"),
  newsGrid: document.getElementById("news-grid"),
  marketsLivePill: document.getElementById("markets-live-pill"),
  marketNarrative: document.getElementById("market-narrative"),
  fearGreedCard: document.getElementById("fear-greed-card"),
  watchlistGrid: document.getElementById("watchlist-grid"),
  big7Block: document.getElementById("big7-block"),
  big7Grid: document.getElementById("big7-grid"),
  big7Label: document.getElementById("big7-label"),
  sectorHeatmap: document.getElementById("sector-heatmap"),
  heatmapLabel: document.getElementById("heatmap-label"),
  btnTf1d: document.getElementById("btn-tf-1d"),
  btnTf5d: document.getElementById("btn-tf-5d"),
  btnTf30d: document.getElementById("btn-tf-30d"),
  conflictsOverview: document.getElementById("conflicts-overview"),
  conflictsGrid: document.getElementById("conflicts-grid"),
  politicsPulse: document.getElementById("politics-pulse"),
  polymarketList: document.getElementById("polymarket-list"),
  policyList: document.getElementById("policy-list"),
  topicsList: document.getElementById("topics-list"),
  positiveSection: document.getElementById("positive"),
  positiveNewsSlot: document.getElementById("positive-news-slot"),
  btnSectionSettings: document.getElementById("btn-section-settings"),
  localSection: document.getElementById("local-news"),
  localLocationToggle: document.getElementById("local-location-toggle"),
  localLangToggle: document.getElementById("local-lang-toggle"),
  btnToggleLocal: document.getElementById("btn-toggle-local"),
  localNewsBody: document.getElementById("local-news-body"),
  localNewsGrid: document.getElementById("local-news-grid"),
  companyFactsMeta: document.getElementById("company-facts-meta"),
};

/* ---------- Utilities ---------- */

function fmtUsdCompact(amount) {
  const num = Number(amount ?? 0);
  if (num >= 1e6) return `$${(num / 1e6).toFixed(1)}M vol`;
  if (num >= 1e3) return `$${(num / 1e3).toFixed(0)}K vol`;
  return `$${num.toFixed(0)} vol`;
}

const TICKER_ALIASES = [
  ["S&P 500", "^GSPC"],
  ["Nasdaq", "^IXIC"],
  ["Dow Jones", "^DJI"],
  ["Dow", "^DJI"],
  ["Russell 2000", "^RUT"],
  ["VIX", "^VIX"],
  ["WTI crude", "CL=F"],
  ["Bitcoin", "BTC-USD"],
  ["Nvidia", "NVDA"],
  ["Apple", "AAPL"],
  ["Microsoft", "MSFT"],
  ["Alphabet", "GOOGL"],
  ["Amazon", "AMZN"],
  ["Meta", "META"],
  ["Tesla", "TSLA"],
];

function buildTickerMap(markets = {}) {
  const map = new Map();
  const bySym = new Map();
  for (const q of [...(markets.watchlist || []), ...(markets.big7 || [])]) {
    if (!q?.symbol) continue;
    const info = {
      symbol: q.symbol,
      name: q.name,
      price: q.price,
      change_pct: q.change_pct,
      currency: q.symbol.startsWith("^") ? "" : "$",
      hasPrice: true,
    };
    bySym.set(q.symbol, info);
    map.set(q.symbol.replace(/^\^/, ""), info);
  }
  for (const s of markets.sectors || []) {
    if (!s?.symbol) continue;
    const info = {
      symbol: s.symbol,
      name: s.name,
      price: null,
      change_pct: s.change_pct,
      currency: "",
      hasPrice: false,
    };
    bySym.set(s.symbol, info);
    map.set(s.symbol, info);
  }
  for (const [alias, sym] of TICKER_ALIASES) {
    const info = bySym.get(sym);
    if (info) map.set(alias, info);
  }
  for (const mq of markets.mentioned_quotes || []) {
    if (!mq?.symbol) continue;
    const info = {
      symbol: mq.symbol,
      name: mq.name,
      price: mq.price,
      change_pct: mq.change_pct,
      currency: mq.currency ?? "$",
      hasPrice: true,
    };
    map.set(mq.symbol.replace(/^\^/, ""), info);
    for (const alias of mq.aliases || []) {
      if (alias) map.set(alias, info);
    }
  }
  state.tickerMap = map;

  const keys = [...map.keys()].sort((a, b) => b.length - a.length);
  if (keys.length) {
    const parts = keys.map((k) => {
      const esc = escapeRegex(k);
      return /^[\x00-\x7F]+$/.test(k) ? `\\b${esc}\\b` : esc;
    });
    state.inlineTickerRe = new RegExp(`(${parts.join("|")})`, "g");
  } else {
    state.inlineTickerRe = null;
  }
}

function formatTickerTip(info) {
  const pct = fmtPct(info.change_pct);
  const cleanSym = info.symbol.replace(/^\^/, "");
  if (info.hasPrice) {
    const cur = info.currency || "";
    return `${cleanSym} · ${cur}${fmtPrice(info.price, info.symbol)} (1D: ${pct})`;
  }
  return `${cleanSym} · ${info.name} (1D: ${pct})`;
}

function buildPersonNameRegex(briefing, companyFacts) {
  const texts = [];
  const asArr = (v) => (Array.isArray(v) ? v : []);
  const pushStr = (v) => {
    if (typeof v === "string" && v.includes("*")) texts.push(v);
  };
  for (const it of asArr(briefing?.morning_brief?.bullets)) pushStr(it?.text ?? it);
  for (const it of asArr(briefing?.afternoon_brief?.bullets)) pushStr(it?.text ?? it);
  for (const s of asArr(briefing?.top_news)) pushStr(s?.summary);
  pushStr(briefing?.markets?.narrative);
  pushStr(briefing?.conflicts?.overview);
  for (const t of asArr(briefing?.conflicts?.theaters)) pushStr(t?.summary);
  pushStr(briefing?.us_politics?.pulse_summary);
  for (const p of asArr(briefing?.us_politics?.legislative_and_executive)) pushStr(p?.summary);
  for (const t of asArr(briefing?.us_politics?.trending_topics)) pushStr(t?.framing_note ?? t?.note);
  if (Array.isArray(briefing?.positive_news)) {
    for (const s of briefing.positive_news) pushStr(s?.summary);
  } else if (briefing?.positive_news && typeof briefing.positive_news === "object") {
    pushStr(briefing.positive_news.summary);
  }
  const localRegions = Array.isArray(briefing?.local_news)
    ? briefing.local_news
    : asArr(briefing?.local_news?.regions);
  for (const r of localRegions) {
    for (const s of [...asArr(r?.stories), ...asArr(r?.stories_en)]) pushStr(s?.summary);
  }
  state.personNameRe = buildPersonNameRegexFromTexts(texts, companyFacts);
}

const { formatEntitiesInPlain, highlightSummaryHtml } = createEntityFormatter({
  getPersonRe: () => state.personNameRe,
  getTickerMap: () => state.tickerMap,
  getInlineTickerRe: () => state.inlineTickerRe,
  getEntities: () => state.briefing?.entities || null,
  formatTickerTip,
  deltaClass,
  pillCompaniesInSummary: true,
});

const bookmarkRegistry = createBookmarkRegistry({
  edition: "daily",
  getDate: () => state.briefing?.date || state.currentDate || "",
});

const ttsRegistry = createTtsRegistry();

function stopTtsIfSection(...sectionIds) {
  const snap = tts.getState();
  if (snap.status === "idle") return;
  if (snap.sectionId && sectionIds.includes(snap.sectionId)) {
    tts.stop();
    return;
  }
  if (snap.currentId && sectionIds.some((sec) => snap.currentId.startsWith(`${sec}:`))) {
    tts.stop();
  }
}

const entityFormatter = { formatEntitiesInPlain, highlightSummaryHtml };

const marketsCtrl = createMarketsController({
  state,
  els,
  dataBase: DATA_BASE,
  highlightSummaryHtml,
  buildTickerMap,
  formatTickerTip,
  onQuotesPatched: () => renderKpiStrip(state.briefing),
});
const { renderMarkets, renderSectorHeatmap, refreshLiveMarkets, initSparklineHover } = marketsCtrl;

function resolveLocalHealth(health, localRegions) {
  if (health?.local_news) return health.local_news;
  if (!Array.isArray(localRegions) || !localRegions.length) return "failed";
  const nonEmpty = localRegions.filter((r) => (r?.stories || []).length > 0).length;
  if (nonEmpty === localRegions.length) return "ok";
  return nonEmpty > 0 ? "partial" : "failed";
}

function renderSourceHealth(health = {}, localRegions = []) {
  renderSourceHealthStrip(els.sourceHealth, [
    ["News", health.news],
    ["Markets", health.markets],
    ["Conflicts", health.conflicts],
    ["Politics", health.politics],
    ["Local", resolveLocalHealth(health, localRegions)],
  ]);
}

function renderKpiStrip(briefing) {
  const watchlist = briefing.markets?.watchlist || [];
  const bySym = Object.fromEntries(watchlist.map((q) => [q.symbol, q]));
  const sp = bySym["^GSPC"];
  const vix = bySym["^VIX"];
  const tnx = bySym["^TNX"];
  const theaters = briefing.conflicts?.theaters || [];
  const topTheater = theaters.length
    ? [...theaters].sort((a, b) => (b.intensity_score || 0) - (a.intensity_score || 0))[0]
    : null;

  const cards = [];
  if (sp) {
    cards.push(`
      <div class="kpi-card">
        <div class="kpi-label">S&amp;P 500</div>
        <div class="kpi-value-row">
          <span class="kpi-value">${fmtPrice(sp.price, sp.symbol)}</span>
          <span class="delta-pill ${deltaClass(sp.change_pct)}">${fmtPct(sp.change_pct)}</span>
        </div>
        <div class="kpi-sub">5D: ${fmtPct(sp.change_5d_pct)}</div>
      </div>
    `);
  }
  if (vix) {
    cards.push(`
      <div class="kpi-card">
        <div class="kpi-label">VIX Volatility</div>
        <div class="kpi-value-row">
          <span class="kpi-value">${fmtPrice(vix.price, vix.symbol)}</span>
          <span class="delta-pill ${deltaClass(-vix.change_pct)}">${fmtPct(vix.change_pct)}</span>
        </div>
        <div class="kpi-sub">Regime: ${escapeHtml(briefing.markets?.regime_tag || "Mixed")}</div>
      </div>
    `);
  }
  if (tnx) {
    cards.push(`
      <div class="kpi-card">
        <div class="kpi-label">US 10Y Yield</div>
        <div class="kpi-value-row">
          <span class="kpi-value">${fmtPrice(tnx.price, tnx.symbol)}</span>
          <span class="delta-pill ${deltaClass(tnx.change_pct)}">${fmtPct(tnx.change_pct)}</span>
        </div>
        <div class="kpi-sub">Benchmark Treasury</div>
      </div>
    `);
  }
  if (topTheater) {
    cards.push(`
      <div class="kpi-card">
        <div class="kpi-label">Highest Conflict Activity</div>
        <div class="kpi-value-row">
          <span class="kpi-value" style="font-size:15px;">${escapeHtml(topTheater.region)}</span>
          <span class="status-badge ${escapeHtml(topTheater.status)}">${escapeHtml(topTheater.status)}</span>
        </div>
        <div class="kpi-sub">${escapeHtml(topTheater.name)}</div>
      </div>
    `);
  }
  els.kpiStrip.innerHTML = cards.join("");
  if (els.kpiToggleSummary) {
    const collapsedLabel = sp
      ? `S&P 500 ${fmtPrice(sp.price, sp.symbol)} (${fmtPct(sp.change_pct)})`
      : "Signals";
    els.kpiToggleSummary.dataset.collapsedText = collapsedLabel;
    const isExpanded = els.kpiWrapper?.classList.contains("is-expanded");
    els.kpiToggleSummary.textContent = isExpanded ? "Signals" : collapsedLabel;
  }
}

function fmtLocalTimeOnly(isoStr) {
  if (!isoStr) return "";
  const dt = new Date(isoStr);
  if (Number.isNaN(dt.getTime())) return isoStr;
  return dt.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
}

function collectDailyBriefCards(briefing) {
  if (!briefing) return [];
  const cards = [];
  for (const s of briefing.top_news || []) {
    if (s?.id) cards.push({ id: s.id, section: "Top News", headline: s.headline, summary: s.summary });
  }
  for (const s of briefing.positive_news || []) {
    if (s?.id) cards.push({ id: s.id, section: "Positive", headline: s.headline, summary: s.summary });
  }
  (briefing.conflicts?.theaters || []).forEach((t, idx) => {
    const id = t.id || makeShareSlug(t.name || `theater-${idx + 1}`, "conflict");
    cards.push({ id, section: "Conflicts", headline: t.name, summary: t.summary });
  });
  (briefing.us_politics?.legislative_and_executive || []).forEach((p, idx) => {
    const id = p.id || makeShareSlug(p.title || `policy-${idx + 1}`, "policy");
    cards.push({ id, section: "Politics", headline: p.title, summary: p.summary });
  });
  (briefing.us_politics?.trending_topics || []).forEach((t, idx) => {
    const id = t.id || makeShareSlug(t.topic || `topic-${idx + 1}`, "topic");
    cards.push({ id, section: "Politics", headline: t.topic, summary: t.framing_note });
  });
  for (const reg of briefing.local_news || []) {
    const list = reg?.stories || [];
    for (const s of list) {
      if (s?.id) cards.push({ id: s.id, section: reg.name || "Local", headline: s.headline, summary: s.summary });
    }
  }
  return cards;
}

function renderBriefBullets(bullets = [], sectionId = "morning_brief", cardMatcher = null) {
  ttsRegistry.clearSection(sectionId);
  return renderSharedBriefBullets(bullets, {
    highlightSummaryHtml,
    resolveCategory: inferCategoryFromText,
    bulletStyle: state.briefStyle,
    getTtsId: (_item, idx) => `${sectionId}:${idx}`,
    getTtsButtonHtml: (item, _idx, ttsId) => {
      const built = buildReaderText(item, { kind: "bullet", bulletStyle: state.briefStyle });
      if (!built.text) return "";
      ttsRegistry.register(sectionId, ttsId, built);
      return renderTtsCardButton(ttsId, { title: built.title, variant: "inline" });
    },
    getCardLinks: cardMatcher ? (item) => cardMatcher(item) : null,
  });
}

function ensurePanelShareButton(panelEl, { date, id, title, enabled = true }) {
  if (!panelEl) return;
  panelEl.querySelector(":scope > .share-btn")?.remove();
  if (!enabled || !date) return;
  const html = renderShareButton({
    edition: "daily",
    date,
    id,
    title,
    extraClass: "share-btn-solo",
  });
  if (html) panelEl.insertAdjacentHTML("afterbegin", html);
}

function renderExecutiveBrief(briefing) {
  const morning = briefing.morning_brief || {
    generated_at: briefing.generated_at,
    bullets: briefing.executive_brief || [],
  };
  const morningTs = morning.generated_at || briefing.generated_at;
  els.synthesisModeTag.textContent = fmtLocalTimeOnly(morningTs);
  els.synthesisModeTag.title = `Generated ${fmtLocalTimestamp(morningTs)}`;

  const cardMatcher = createBriefCardMatcher(collectDailyBriefCards(briefing));
  const bullets = morning.bullets || [];
  if (!bullets.length) {
    ttsRegistry.clearSection("morning_brief");
    els.executiveList.innerHTML = `<li>No executive summary items available for this edition.</li>`;
    ensurePanelShareButton(els.morningPanel, { date: briefing.date, id: "morning-brief", title: "Morning Brief", enabled: false });
  } else {
    els.executiveList.innerHTML = renderBriefBullets(bullets, "morning_brief", cardMatcher);
    ensurePanelShareButton(els.morningPanel, { date: briefing.date, id: "morning-brief", title: "Morning Brief", enabled: true });
  }

  const afternoon = briefing.afternoon_brief;
  if (els.afternoonPanel && els.afternoonList) {
    if (afternoon && Array.isArray(afternoon.bullets) && afternoon.bullets.length) {
      els.afternoonPanel.classList.remove("hidden");
      if (els.afternoonTimeTag) {
        els.afternoonTimeTag.textContent = fmtLocalTimeOnly(afternoon.generated_at);
        els.afternoonTimeTag.title = `Generated ${fmtLocalTimestamp(afternoon.generated_at)}`;
      }
      els.afternoonList.innerHTML = renderBriefBullets(afternoon.bullets, "afternoon_brief", cardMatcher);
      ensurePanelShareButton(els.afternoonPanel, { date: briefing.date, id: "afternoon-brief", title: "Afternoon Brief", enabled: true });
    } else {
      ttsRegistry.clearSection("afternoon_brief");
      els.afternoonPanel.classList.add("hidden");
      els.afternoonList.innerHTML = "";
      ensurePanelShareButton(els.afternoonPanel, { date: briefing.date, id: "afternoon-brief", title: "Afternoon Brief", enabled: false });
    }
  }
  tts.syncUi();
}

const SIMILAR_STOPWORDS = new Set([
  "about", "after", "again", "against", "amid", "because", "before", "being",
  "between", "could", "first", "from", "have", "into", "more", "most", "over",
  "said", "says", "since", "some", "still", "than", "that", "their", "them",
  "then", "there", "these", "they", "this", "through", "today", "under",
  "very", "were", "what", "when", "where", "which", "while", "will", "with",
  "would", "year", "years",
]);

function contentTokens(text) {
  const raw = String(text || "").toLowerCase();
  const set = new Set();
  for (const w of raw.match(/[a-z0-9]{4,}/g) || []) {
    if (!SIMILAR_STOPWORDS.has(w) && !/^\d{4}$/.test(w)) set.add(w);
  }
  for (const run of raw.match(/[\u4e00-\u9fff]{2,}/g) || []) {
    for (let i = 0; i < run.length - 1; i++) {
      set.add(run.slice(i, i + 2));
    }
  }
  return set;
}

function jaccard(setA, setB) {
  if (setA.size < 2 || setB.size < 2) return 0;
  let inter = 0;
  for (const w of setA) {
    if (setB.has(w)) inter += 1;
  }
  return inter / (setA.size + setB.size - inter);
}

function isContinuedFromPrior(story, priorStories = []) {
  if (story.continued_from_prior) return true;
  if (!Array.isArray(priorStories) || !priorStories.length) return false;
  const hCur = contentTokens(story.headline);
  const fCur = contentTokens(`${story.headline || ""} ${story.summary || ""}`);
  for (const prev of priorStories) {
    if (jaccard(hCur, contentTokens(prev.headline)) >= 0.42) return true;
    if (jaccard(fCur, contentTokens(`${prev.headline || ""} ${prev.summary || ""}`)) >= 0.35) {
      return true;
    }
  }
  return false;
}

function inferCategoryFromText(text) {
  const s = String(text || "");
  if (/\b(nasdaq|s&p|dow|russell|market|stock|tariff|inflation|yield|bitcoin|oil|fed)\b/i.test(s)) return "Economy";
  if (/\b(nvidia|huawei|microsoft|apple|ai\b|chip|tech|cloud|cyber)\b/i.test(s)) return "Tech";
  if (/\b(congress|senate|house|lawmaker|white house|trump|rep\.|doj|court|deport)\b/i.test(s)) return "Policy";
  if (/\b(science|trial|bacteria|virus|climate|space|health)\b/i.test(s)) return "Science";
  return "World";
}

function renderNewsCard(story, badgeLabel, continued, showEditionTag = false, bookmarkCtx = null) {
  const sectionId = bookmarkCtx?.section || "top_news";
  const bookmarkHtml = bookmarkCtx
    ? bookmarkRegistry.register({
        section: bookmarkCtx.section,
        id: story?.id || story?.headline,
        region: bookmarkCtx.region || null,
        lang: bookmarkCtx.lang || null,
        title: story.headline || "",
        badge: bookmarkCtx.badge || badgeLabel || story.category || "News",
        source: story.sources?.[0]?.name || "",
        url: story.sources?.[0]?.url || "",
      })
    : "";
  const ttsLang =
    bookmarkCtx?.lang === "en"
      ? "en-US"
      : bookmarkCtx?.region === "china" && bookmarkCtx?.lang === "native"
      ? "zh-CN"
      : "";
  const ttsId = `${sectionId}:${bookmarkCtx?.region ? `${bookmarkCtx.region}:` : ""}${story?.id || story?.headline || ""}`;
  const built = buildReaderText(story, { kind: "story", lang: ttsLang });
  if (built.text) {
    ttsRegistry.register(sectionId, ttsId, built);
  }
  const ttsHtml = built.text ? renderTtsCardButton(ttsId, { title: built.title, variant: "card" }) : "";
  return renderDailyStoryCard(story, {
    section: sectionId,
    badgeLabel,
    formatter: entityFormatter,
    bookmarkHtml,
    ttsHtml,
    continued,
    showEditionTag,
  });
}

const COLLAPSED_STACK_SIZE = 3;

function getGridColumnCount(gridEl) {
  if (!gridEl || gridEl.offsetParent === null) return 0;
  const tracks = getComputedStyle(gridEl).gridTemplateColumns;
  if (!tracks || tracks === "none") return 1;
  return Math.max(1, tracks.trim().split(/\s+/).length);
}

/**
 * Pack collapsed ("From yesterday") cards into `.news-stack` wrappers ONLY for
 * open slots in a row that also contains a full-height fresh card. Any collapsed
 * cards on a row with no full-height card stay as direct grid items so they flow
 * across separate columns on desktop.
 */
function layoutCollapsedStacks(gridEl, force = false) {
  const cols = getGridColumnCount(gridEl);
  if (!cols) return;
  if (!force && gridEl.dataset.packedCols === String(cols)) return;
  gridEl.dataset.packedCols = String(cols);

  const cards = [];
  for (const child of [...gridEl.children]) {
    if (child.classList.contains("news-stack")) {
      cards.push(...child.querySelectorAll(":scope > article.news-card"));
    } else if (child.matches("article.news-card")) {
      cards.push(child);
    }
  }
  if (!cards.length) return;

  const fresh = [];
  const collapsed = [];
  for (const card of cards) {
    if (card.querySelector(".continued-pill")) {
      collapsed.push(card);
    } else {
      fresh.push(card);
    }
  }

  const frag = document.createDocumentFragment();
  for (const card of fresh) frag.appendChild(card);

  const remainder = fresh.length % cols;
  const openSlots = remainder > 0 ? cols - remainder : 0;

  if (cols > 1 && openSlots > 0 && collapsed.length > openSlots) {
    const packCount = Math.min(collapsed.length, openSlots * COLLAPSED_STACK_SIZE);
    let cursor = 0;
    for (let slot = 0; slot < openSlots; slot += 1) {
      const remainingSlots = openSlots - slot;
      const take = Math.ceil((packCount - cursor) / remainingSlots);
      const slice = collapsed.slice(cursor, cursor + take);
      cursor += take;
      if (slice.length > 1) {
        const stack = document.createElement("div");
        stack.className = "news-stack";
        for (const c of slice) stack.appendChild(c);
        frag.appendChild(stack);
      } else if (slice.length === 1) {
        frag.appendChild(slice[0]);
      }
    }
    for (let i = cursor; i < collapsed.length; i += 1) {
      frag.appendChild(collapsed[i]);
    }
  } else {
    for (const card of collapsed) frag.appendChild(card);
  }

  gridEl.replaceChildren(frag);
}

const newsGridResizeObserver =
  typeof ResizeObserver === "function"
    ? new ResizeObserver((entries) => {
        for (const entry of entries) {
          layoutCollapsedStacks(entry.target);
        }
      })
    : null;

/**
 * Render story cards with "From yesterday" (collapsed) cards sorted last.
 */
function renderStoryGrid(stories, renderOne, isContinued) {
  const fresh = [];
  const continued = [];
  for (const story of stories) {
    (isContinued(story) ? continued : fresh).push(story);
  }
  return (
    fresh.map((s) => renderOne(s, false)).join("") +
    continued.map((s) => renderOne(s, true)).join("")
  );
}

function renderNews(stories = []) {
  ttsRegistry.clearSection("top_news");
  const filtered =
    state.newsCategory === "All"
      ? stories
      : stories.filter((s) => s.category === state.newsCategory);

  if (!filtered.length) {
    els.newsGrid.innerHTML = `<div class="empty-state">No stories in the "${escapeHtml(state.newsCategory)}" category for this edition.</div>`;
    return;
  }

  const priorTop = state.priorBriefing?.top_news || [];
  els.newsGrid.innerHTML = renderStoryGrid(
    filtered,
    (story, continued) =>
      renderNewsCard(story, story.category, continued, true, {
        section: "top_news",
        badge: story.category || "News",
      }),
    (story) => isContinuedFromPrior(story, priorTop)
  );
  layoutCollapsedStacks(els.newsGrid, true);
  tts.syncUi();
}

function renderConflicts(conflicts = {}) {
  ttsRegistry.clearSection("conflicts");
  els.conflictsOverview.innerHTML = highlightSummaryHtml(conflicts.overview || "");
  const theaters = conflicts.theaters || [];
  if (!theaters.length) {
    els.conflictsGrid.innerHTML = `<div class="empty-state">No conflict tracker data available for this edition.</div>`;
    return;
  }

  const trendArrow = { up: "↑ Rising", flat: "→ Steady", down: "↓ Cooling" };
  const editionDate = state.currentDate || state.briefing?.date || "";

  els.conflictsGrid.innerHTML = theaters
    .map((t, idx) => {
      const cardId = t.id || makeShareSlug(t.name || `theater-${idx + 1}`, "conflict");
      const shareHtml = renderShareButton({
        edition: "daily",
        date: editionDate,
        id: cardId,
        title: t.name || "Conflict Tracker",
        extraClass: "share-btn-solo",
      });
      const ttsId = `conflicts:${cardId}`;
      const built = buildReaderText({ headline: t.name, summary: t.summary }, { kind: "story" });
      if (built.text) {
        ttsRegistry.register("conflicts", ttsId, built);
      }
      const ttsHtml = built.text
        ? renderTtsCardButton(ttsId, { title: built.title || t.name, variant: "inline" })
        : "";
      const sparkColor =
        t.status === "escalating"
          ? "var(--neg)"
          : t.status === "elevated"
          ? "var(--warn)"
          : "var(--ink-muted)";

      const eventsHtml = (t.timeline_events || [])
        .map(
          (ev) => `
            <li>
              <a href="${safeUrl(ev.url)}" target="_blank" rel="noopener noreferrer">${formatEntitiesInPlain(ev.headline)}</a>
              <span class="timeline-src">${escapeHtml(ev.source)}</span>
            </li>
          `
        )
        .join("");

      return `
        <article class="conflict-card" data-card-id="${escapeHtml(cardId)}">
          ${shareHtml}
          <div class="conflict-head">
            <div>
              <span class="conflict-region">${escapeHtml(t.region)}</span>
              <h3>${formatEntitiesInPlain(t.name)}</h3>
            </div>
            <div class="conflict-head-right">
              <span class="status-badge ${escapeHtml(t.status)}">${escapeHtml(t.status)}</span>
              ${ttsHtml}
            </div>
          </div>

          <div class="intensity-row">
            <div class="intensity-meta">
              14D GDELT: <strong>${Number(t.intensity_score || 0).toFixed(0)}</strong>
              &middot; 7D: <strong>${trendArrow[t.trend_7d] || "→ Steady"}</strong>
            </div>
            <div class="sparkline-wrap intensity-spark-wrap" data-kind="gdelt" data-values="${escapeHtml(JSON.stringify(t.intensity_series_14d || []))}" data-times="${escapeHtml(JSON.stringify(t.intensity_dates_14d || []))}">
              <div class="spark-tooltip hidden"></div>
              ${buildSparklineSvg(t.intensity_series_14d, sparkColor, "intensity-spark", true)}
            </div>
          </div>

          <p class="conflict-summary">${highlightSummaryHtml(t.summary)}</p>

          ${eventsHtml ? `<ul class="timeline-list">${eventsHtml}</ul>` : ""}
        </article>
      `;
    })
    .join("");
  tts.syncUi();
}

const NON_US_PREDICTION_RE =
  /\b(taipei|taiwan|french|france|prime minister|u\.?k\.?|britain|british|canada|canadian|germany|german|spain|spanish|italy|italian|japan|japanese|korea|korean|china|chinese|brazil|brazilian|mexico|mexican|israel|israeli|ukraine|ukrainian|russia|russian|australia|australian|india|indian|iran|iranian|european|poland|polish|turkey|turkish|argentina|colombia|peru|chile|netherlands|dutch|sweden|norway|ireland|scotland|hungary|romania|greece|pope)\b/i;

function isNonUsPredictionMarket(m) {
  if (m?.region === "global") return true;
  if (m?.region === "us") return false;
  return NON_US_PREDICTION_RE.test(String(m?.question || ""));
}

function renderPredictionCard(m) {
  const pct = Math.round((m.yes_prob || 0) * 100);
  const deltaPts = (m.delta_24h || 0) * 100;
  const dCls = deltaClass(deltaPts);
  const sourceLabel =
    m.source ||
    (String(m.url || "").includes("kalshi.com") ? "Kalshi" : "Polymarket");

  const rawHist = Array.isArray(m.history_30d) ? m.history_30d.filter((v) => Number.isFinite(Number(v))).map(Number) : [];
  const rawDates = Array.isArray(m.history_dates_30d) ? m.history_dates_30d : [];
  const curPct = Number(((m.yes_prob || 0) * 100).toFixed(1));
  const series =
    rawHist.length >= 2
      ? rawHist
      : [Math.max(0, Math.min(100, Number((curPct - deltaPts).toFixed(1)))), curPct];
  const times = rawHist.length >= 2 && rawDates.length === rawHist.length ? rawDates : [];

  const trendDelta = series.length >= 2 ? series[series.length - 1] - series[0] : deltaPts;
  const strokeColor =
    trendDelta > 0.5 ? "var(--pos)" : trendDelta < -0.5 ? "var(--neg)" : "var(--accent)";
  const editionDate = state.currentDate || state.briefing?.date || "";
  const cardId = m.id || makeShareSlug(m.question || "market", "poly");
  const shareHtml = renderShareButton({
    edition: "daily",
    date: editionDate,
    id: cardId,
    title: m.question || "Prediction Market",
    extraClass: "share-btn-solo",
  });

  return `
    <div class="poly-card" data-card-id="${escapeHtml(cardId)}">
      ${shareHtml}
      <div class="poly-top">
        <a class="poly-q poly-q-link" href="${safeUrl(m.url)}" target="_blank" rel="noopener noreferrer">${formatEntitiesInPlain(m.question)}</a>
        <div class="poly-odds">
          <div class="poly-pct">${pct}%</div>
        </div>
      </div>
      <div class="sparkline-wrap poly-spark-wrap" data-kind="prob" data-values="${escapeHtml(JSON.stringify(series))}" data-times="${escapeHtml(JSON.stringify(times))}">
        <div class="spark-tooltip hidden"></div>
        ${buildSparklineSvg(series, strokeColor, "poly-spark", true)}
      </div>
      <div class="poly-foot">
        <span>${escapeHtml(sourceLabel)} &middot; ${fmtUsdCompact(m.volume_usd)}</span>
        <span class="delta-pill ${dCls}">24h: ${deltaPts >= 0 ? "+" : ""}${deltaPts.toFixed(1)} pts</span>
      </div>
    </div>
  `;
}

function renderPolitics(politics = {}) {
  els.politicsPulse.innerHTML = highlightSummaryHtml(politics.pulse_summary || "");

  const markets = politics.prediction_markets || [];
  if (!markets.length) {
    els.polymarketList.innerHTML = `<div class="empty-state">No prediction market quotes captured for this edition.</div>`;
  } else {
    const usMarkets = [];
    const nonUsMarkets = [];
    for (const m of markets) {
      if (isNonUsPredictionMarket(m)) nonUsMarkets.push(m);
      else usMarkets.push(m);
    }

    const usHtml = usMarkets.length
      ? usMarkets.map(renderPredictionCard).join("")
      : `<div class="empty-state">No US prediction market quotes captured for this edition.</div>`;

    const nonUsHtml = nonUsMarkets.length
      ? `
        <div class="poly-nonus-block">
          <button type="button" class="poly-nonus-toggle" aria-expanded="false" aria-controls="poly-nonus-list">
            <span class="poly-nonus-title">Non-US Markets <span class="poly-nonus-count">(${nonUsMarkets.length})</span></span>
            <span class="collapse-chevron" aria-hidden="true">&#9662;</span>
          </button>
          <div class="polymarket-list poly-nonus-list hidden" id="poly-nonus-list">
            ${nonUsMarkets.map(renderPredictionCard).join("")}
          </div>
        </div>
      `
      : "";

    els.polymarketList.innerHTML = usHtml + nonUsHtml;
    const nonUsBtn = els.polymarketList.querySelector(".poly-nonus-toggle");
    const nonUsList = els.polymarketList.querySelector("#poly-nonus-list");
    if (nonUsBtn && nonUsList) {
      nonUsBtn.addEventListener("click", () => {
        const nextOpen = nonUsList.classList.contains("hidden");
        nonUsList.classList.toggle("hidden", !nextOpen);
        nonUsBtn.setAttribute("aria-expanded", String(nextOpen));
      });
    }
  }

  ttsRegistry.clearSection("politics");
  const editionDate = state.currentDate || state.briefing?.date || "";
  const policies = politics.legislative_and_executive || [];
  if (!policies.length) {
    els.policyList.innerHTML = `<div class="empty-state">No legislative or executive updates listed.</div>`;
  } else {
    els.policyList.innerHTML = policies
      .map((p, idx) => {
        const cardId = p.id || makeShareSlug(p.title || `policy-${idx + 1}`, "policy");
        const shareHtml = renderShareButton({
          edition: "daily",
          date: editionDate,
          id: cardId,
          title: p.title || "Politics Update",
          extraClass: "share-btn-solo",
        });
        const ttsId = `politics:policy:${cardId}`;
        const built = buildReaderText({ headline: p.title, summary: p.summary }, { kind: "story" });
        if (built.text) {
          ttsRegistry.register("politics", ttsId, built);
        }
        const ttsHtml = built.text
          ? renderTtsCardButton(ttsId, { title: built.title || p.title, variant: "inline" })
          : "";
        return `
          <article class="policy-card" data-card-id="${escapeHtml(cardId)}">
            ${shareHtml}
            <div class="policy-head">
              <div class="policy-head-top">
                <span class="branch-tag">${escapeHtml(p.chamber_or_branch)}</span>
                ${ttsHtml}
              </div>
              <a class="policy-title" href="${safeUrl(p.url)}" target="_blank" rel="noopener noreferrer">${formatEntitiesInPlain(p.title)}</a>
            </div>
            <p class="policy-summary">${highlightSummaryHtml(p.summary)}</p>
          </article>
        `;
      })
      .join("");
  }

  const topics = politics.trending_topics || [];
  if (!topics.length) {
    els.topicsList.innerHTML = `<div class="empty-state">No trending topic notes available.</div>`;
  } else {
    els.topicsList.innerHTML = topics
      .map((t, idx) => {
        const cardId = t.id || makeShareSlug(t.topic || `topic-${idx + 1}`, "topic");
        const shareHtml = renderShareButton({
          edition: "daily",
          date: editionDate,
          id: cardId,
          title: t.topic || "Politics Pulse",
          extraClass: "share-btn-solo",
        });
        const ttsId = `politics:topic:${cardId}`;
        const built = buildReaderText({ headline: t.topic, summary: t.framing_note }, { kind: "story" });
        if (built.text) {
          ttsRegistry.register("politics", ttsId, built);
        }
        const ttsHtml = built.text
          ? renderTtsCardButton(ttsId, { title: built.title || t.topic, variant: "inline" })
          : "";
        return `
          <article class="topic-card" data-card-id="${escapeHtml(cardId)}">
            ${shareHtml}
            <div class="topic-top">
              <span class="topic-name">${formatEntitiesInPlain(t.topic)}</span>
              <div class="topic-top-right">
                <span class="momentum-pill ${escapeHtml(t.momentum)}">${escapeHtml(t.momentum)}</span>
                ${ttsHtml}
              </div>
            </div>
            <p class="topic-note">${highlightSummaryHtml(t.framing_note)}</p>
          </article>
        `;
      })
      .join("");
  }
  tts.syncUi();
}

function renderPositiveNews(positiveNews) {
  if (!els.positiveSection || !els.positiveNewsSlot) return;
  ttsRegistry.clearSection("positive_news");
  const stories = Array.isArray(positiveNews)
    ? positiveNews.filter((s) => s && s.headline)
    : positiveNews && positiveNews.headline
    ? [positiveNews]
    : [];

  if (!stories.length) {
    els.positiveSection.classList.add("hidden");
    els.positiveNewsSlot.innerHTML = "";
    return;
  }

  els.positiveSection.classList.remove("hidden");
  const cardsHtml = stories
    .map((story) => {
      const bookmarkHtml = bookmarkRegistry.register({
        section: "positive_news",
        id: story?.id || story?.headline,
        title: story.headline || "",
        badge: story.category || "Progress",
        source: story.sources?.[0]?.name || "",
        url: story.sources?.[0]?.url || "",
      });
      const ttsId = `positive_news:${story?.id || story?.headline || ""}`;
      const built = buildReaderText(story, { kind: "story" });
      if (built.text) {
        ttsRegistry.register("positive_news", ttsId, built);
      }
      const ttsHtml = built.text ? renderTtsCardButton(ttsId, { title: built.title, variant: "card" }) : "";
      return renderDailyStoryCard(story, {
        section: "positive_news",
        badgeLabel: story.category || "Progress",
        formatter: entityFormatter,
        bookmarkHtml,
        ttsHtml,
      });
    })
    .join("");

  els.positiveNewsSlot.innerHTML = `<div class="positive-grid${stories.length === 1 ? " is-single" : ""}">${cardsHtml}</div>`;
  tts.syncUi();
}

let syncExpandAllButton = () => {};

function setLocalExpanded(expanded, { anchor = false } = {}) {
  state.localExpanded = Boolean(expanded);
  if (els.localNewsBody) {
    els.localNewsBody.classList.toggle("hidden", !state.localExpanded);
  }
  if (els.btnToggleLocal) {
    els.btnToggleLocal.setAttribute("aria-expanded", String(state.localExpanded));
    els.btnToggleLocal.setAttribute("aria-label", state.localExpanded ? "Collapse section" : "Expand section");
    els.btnToggleLocal.title = state.localExpanded ? "Collapse" : "Expand";
    const lbl = els.btnToggleLocal.querySelector(".collapse-label");
    if (lbl) lbl.textContent = state.localExpanded ? "Collapse" : "Expand";
  }
  if (!state.localExpanded && anchor) {
    anchorCollapsedSection(els.localSection);
  }
  syncExpandAllButton();
}

function renderLocalNews(regions = []) {
  if (!els.localSection || !els.localLocationToggle || !els.localNewsGrid) return;
  ttsRegistry.clearSection("local_news");
  if (!Array.isArray(regions) || !regions.length) {
    els.localSection.classList.add("hidden");
    els.localLocationToggle.innerHTML = "";
    els.localNewsGrid.innerHTML = "";
    return;
  }

  els.localSection.classList.remove("hidden");
  if (!state.localRegionId || !regions.some((r) => r.id === state.localRegionId)) {
    state.localRegionId = regions[0].id;
  }

  els.localLocationToggle.innerHTML = regions
    .map((r) => {
      const active = r.id === state.localRegionId;
      return `<button type="button" class="seg-btn${active ? " active" : ""}" data-region-id="${escapeHtml(r.id)}" aria-pressed="${active}">${escapeHtml(r.name)}</button>`;
    })
    .join("");

  const activeRegion = regions.find((r) => r.id === state.localRegionId) || regions[0];
  const hasTranslation = Array.isArray(activeRegion.stories_en) && activeRegion.stories_en.length > 0;
  if (els.localLangToggle) {
    els.localLangToggle.classList.toggle("hidden", !hasTranslation);
    els.localLangToggle.querySelectorAll(".seg-btn").forEach((btn) => {
      const active = btn.dataset.lang === state.localLang;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
  }

  const useEn = hasTranslation && state.localLang === "en";
  const stories = useEn ? activeRegion.stories_en : activeRegion.stories || [];
  const priorRegion = (state.priorBriefing?.local_news || []).find((r) => r.id === activeRegion.id);
  const priorLocal = useEn ? priorRegion?.stories_en || [] : priorRegion?.stories || [];
  if (!stories.length) {
    els.localNewsGrid.innerHTML = `<div class="empty-state">No local news stories available for ${escapeHtml(activeRegion.name)} in this edition.</div>`;
  } else {
    els.localNewsGrid.innerHTML = renderStoryGrid(
      stories,
      (story, continued) => {
        const tag = resolveLocalStoryTag(story);
        return renderNewsCard(story, tag, continued, false, {
          section: "local_news",
          region: activeRegion.id,
          lang: useEn ? "en" : "native",
          badge: tag,
        });
      },
      (story) => isContinuedFromPrior(story, priorLocal)
    );
  }

  setLocalExpanded(state.localExpanded);
  if (state.localExpanded) layoutCollapsedStacks(els.localNewsGrid, true);
  tts.syncUi();
}

function renderAll(briefing) {
  state.briefing = briefing;
  bookmarkRegistry.clear();
  ttsRegistry.clear();
  buildTickerMap(briefing.markets);
  buildPersonNameRegex(briefing, state.companyFacts);
  renderEditionDate(els.editionDate, briefing.date);
  const candidates = [
    briefing.generated_at,
    briefing.morning_brief?.generated_at,
    briefing.afternoon_brief?.generated_at,
  ].filter(Boolean);
  const latestUpdateTs = candidates.reduce((best, cur) =>
    !best || new Date(cur) > new Date(best) ? cur : best,
    ""
  );
  els.generatedMeta.textContent = `Updated ${fmtLocalTimestamp(latestUpdateTs)}`;
  syncPageShareButton(els.btnSharePage, {
    edition: "daily",
    date: briefing.date,
    title: `Daily Briefing (${briefing.date})`,
  });
  renderSourceHealth(briefing.source_health, briefing.local_news);
  renderKpiStrip(briefing);
  renderExecutiveBrief(briefing);
  renderNews(briefing.top_news);
  renderMarkets(briefing.markets);
  renderConflicts(briefing.conflicts);
  renderPolitics(briefing.us_politics);
  renderPositiveNews(briefing.positive_news);
  renderLocalNews(briefing.local_news);

  focusSharedCardFromUrl({
    onBeforeFind: (cardId) => prepareDailyCardForFocus(cardId, briefing),
  });
}

function prepareDailyCardForFocus(cardId, briefing) {
  if (!briefing || !cardId) return;
  const expand = (bodyId, btnId) => {
    document.getElementById(bodyId)?.classList.remove("hidden");
    const btn = document.getElementById(btnId);
    if (btn) {
      btn.setAttribute("aria-expanded", "true");
      const lbl = btn.querySelector(".collapse-label");
      if (lbl) lbl.textContent = "Collapse";
    }
  };
  if ((briefing.top_news || []).some((s) => s?.id === cardId)) {
    expand("news-body", "btn-toggle-news");
    if (state.newsCategory !== "All") {
      state.newsCategory = "All";
      renderNews(briefing.top_news);
    }
  } else if ((briefing.positive_news || []).some((s) => s?.id === cardId)) {
    expand("positive-news-slot", "btn-toggle-positive");
  }
  if (cardId === "morning-brief" || cardId === "afternoon-brief") {
    expand("executive-body", "btn-toggle-executive");
  } else if (cardId.startsWith("conflict-")) {
    expand("conflicts-body", "btn-toggle-conflicts");
  } else if (cardId.startsWith("poly-") || cardId.startsWith("policy-") || cardId.startsWith("topic-")) {
    expand("politics-body", "btn-toggle-politics");
    const nonUsList = document.getElementById("poly-nonus-list");
    if (nonUsList?.querySelector(`[data-card-id="${CSS.escape(cardId)}"]`)) {
      nonUsList.classList.remove("hidden");
      els.polymarketList?.querySelector(".poly-nonus-toggle")?.setAttribute("aria-expanded", "true");
    }
  } else if (cardId.startsWith("quote-")) {
    expand("markets-body", "btn-toggle-markets");
    const qCard = document.querySelector(`.quote-card[data-card-id="${CSS.escape(cardId)}"]`);
    if (qCard?.dataset?.symbol) {
      state.expandedQuoteSymbol = qCard.dataset.symbol;
      document.querySelectorAll("#markets-body .quote-card").forEach((el) => {
        const expanded = el.dataset.symbol === state.expandedQuoteSymbol;
        el.classList.toggle("is-expanded", expanded);
        el.setAttribute("aria-expanded", String(expanded));
      });
    }
  }
  const localReg = (briefing.local_news || []).find(
    (r) =>
      (r?.stories || []).some((s) => s?.id === cardId) ||
      (r?.stories_en || []).some((s) => s?.id === cardId)
  );
  if (localReg) {
    state.localRegionId = localReg.id;
    state.localExpanded = true;
    renderLocalNews(briefing.local_news);
  }
}

/* ---------- Archive Navigation & Data Loading ---------- */

const archiveNav = createArchiveController({
  dateSelectEl: els.dateSelect,
  prevBtnEl: els.btnPrevDay,
  nextBtnEl: els.btnNextDay,
  refreshBtnEl: els.btnRefresh,
  indexUrl: `${DATA_BASE}/index.json`,
  getDates: () => state.index?.dates || [],
  getCurrentDate: () => state.currentDate,
  isViewingLatest: () => state.viewingLatest,
  onIndexLoaded: (idxData) => {
    state.index = idxData;
  },
  onSelectDate: (dateStr) => loadBriefingForDate(dateStr),
  onRefresh: async () => {
    await loadBriefingForDate(state.viewingLatest ? "latest" : state.currentDate || "latest");
    if (state.viewingLatest) {
      await refreshLiveMarkets(true);
    }
  },
});

async function loadBriefingForDate(dateStr) {
  tts.stop();
  els.statusBanner.classList.add("hidden");
  const isLatest = !dateStr || dateStr === "latest";
  state.viewingLatest = isLatest;
  const url = isLatest
    ? `${DATA_BASE}/latest.json`
    : `${DATA_BASE}/archive/${encodeURIComponent(dateStr)}.json`;

  try {
    const data = await fetchJson(url);
    state.currentDate = data.date;
    archiveNav.syncUrlDate(data.date, isLatest);
    archiveNav.updateControls();

    state.priorBriefing = null;
    renderAll(data);
    if (isLatest) {
      refreshLiveMarkets();
    } else {
      els.marketsLivePill?.classList.add("hidden");
    }

    // Load yesterday's edition in the background (non-blocking) only to supplement
    // "From yesterday" pills on older editions that lack precomputed flags.
    const dates = state.index?.dates || [];
    const curIdx = dates.indexOf(data.date);
    if (curIdx !== -1 && curIdx + 1 < dates.length) {
      const targetDate = data.date;
      fetchJson(`${DATA_BASE}/archive/${encodeURIComponent(dates[curIdx + 1])}.json`)
        .then((priorData) => {
          if (!priorData || state.currentDate !== targetDate || state.briefing !== data) return;
          state.priorBriefing = priorData;
          const priorTop = priorData.top_news || [];
          const hasNewTopMatch = (data.top_news || []).some(
            (s) => !s.continued_from_prior && isContinuedFromPrior(s, priorTop)
          );
          if (hasNewTopMatch) renderNews(data.top_news);
          if (state.localExpanded) renderLocalNews(data.local_news);
        })
        .catch(() => {});
    }
  } catch (err) {
    els.statusBanner.textContent = `Could not load briefing (${dateStr || "latest"}): ${err.message}`;
    els.statusBanner.classList.remove("hidden");
  }
}

async function bootstrap() {
  const initialPrefs = getLocalPreferences();
  if (initialPrefs?.local_region) state.localRegionId = initialPrefs.local_region;
  if (initialPrefs?.local_lang === "en" || initialPrefs?.local_lang === "native") {
    state.localLang = initialPrefs.local_lang;
  }
  if (["1d", "5d", "30d"].includes(initialPrefs?.market_tf)) {
    state.marketTimeframe = initialPrefs.market_tf;
  }

  initMasthead({ currentPage: "daily" });
  initPwa();
  initTts();
  state.showListen = Boolean(initialPrefs?.show_listen);
  setTtsEnabled(state.showListen);
  state.showBriefLinks = initialPrefs?.show_brief_links !== false;
  document.documentElement.classList.toggle("hide-brief-links", !state.showBriefLinks);
  els.navBookmarksCount = document.getElementById("nav-bookmarks-count");
  const themeCtrl = initTheme(els.themeToggle, (_resolved, pref) => {
    setPreference("theme", pref);
    if (state.briefing) renderSectorHeatmap(state.briefing.markets);
  });

  initScrollSpy();
  initSparklineHover();
  if (newsGridResizeObserver) {
    if (els.newsGrid) newsGridResizeObserver.observe(els.newsGrid);
    if (els.localNewsGrid) newsGridResizeObserver.observe(els.localNewsGrid);
  }
  initEntityOverlays({
    getCompanyFacts: () => state.companyFacts,
    getCountryLeaders: () => state.countryLeaders,
  });

  bindBookmarkToggle(
    document.getElementById("app-root"),
    (key) => bookmarkRegistry.get(key),
    {
      onLimitReached: () =>
        showToast("Bookmark limit reached. Remove an older bookmark to save more."),
    }
  );
  bindBookmarkCountBadge(els.navBookmarksCount, { syncButtons: true });

  // Mobile KPI strip collapse toggle (collapsed by default on narrow screens)
  const setKpiOpen = (open) => {
    if (!els.kpiWrapper || !els.btnToggleKpi) return;
    els.kpiWrapper.classList.toggle("is-expanded", open);
    els.btnToggleKpi.setAttribute("aria-expanded", String(open));
    const lbl = els.btnToggleKpi.querySelector(".collapse-label");
    if (lbl) lbl.textContent = open ? "Collapse" : "Expand";
    if (els.kpiToggleSummary) {
      els.kpiToggleSummary.textContent = open
        ? "Signals"
        : els.kpiToggleSummary.dataset.collapsedText || "Signals";
    }
  };
  els.btnToggleKpi?.addEventListener("click", () => {
    const next = !els.kpiWrapper?.classList.contains("is-expanded");
    setKpiOpen(next);
  });

  // Collapsible sections: Overview, Top News, Markets, Global Conflicts, US Politics, Local News, Positive News
  let sectionSettingsRef = null;
  const { wireCollapsible, syncExpandAllButton: syncAll, areAllExpanded, toggleAll } = createCollapsibleManager(els.btnExpandAll, {
    onUserToggle: (secId, isOpen) => {
      sectionSettingsRef?.setSectionCollapsed(secId, !isOpen);
    },
    extraIsOpen: () => {
      const localVisible =
        els.localSection &&
        !els.localSection.classList.contains("hidden") &&
        !els.localSection.classList.contains("section-user-hidden");
      return !localVisible || state.localExpanded;
    },
    extraSetOpen: (open) => {
      setKpiOpen(open);
      if (
        els.localSection &&
        !els.localSection.classList.contains("hidden") &&
        !els.localSection.classList.contains("section-user-hidden")
      ) {
        setLocalExpanded(open);
      }
    },
  });
  syncExpandAllButton = syncAll;
  const setExecutiveOpen = wireCollapsible("btn-toggle-executive", "executive-body", "#executive");
  const setNewsOpen = wireCollapsible("btn-toggle-news", "news-body", "#news");
  const setMarketsOpen = wireCollapsible("btn-toggle-markets", "markets-body", "#markets");
  wireCollapsible("btn-toggle-heatmap", "sector-heatmap");
  const setConflictsOpen = wireCollapsible("btn-toggle-conflicts", "conflicts-body", "#conflicts");
  const setPoliticsOpen = wireCollapsible("btn-toggle-politics", "politics-body", "#politics");
  const setPositiveOpen = wireCollapsible("btn-toggle-positive", "positive-news-slot", "#positive");

  const sectionSettings = initSectionSettings({
    prefKey: "daily_sections",
    pageLabel: "Daily Briefing",
    triggerBtn: els.btnSectionSettings,
    getInitialLayout: () => initialPrefs?.daily_sections || null,
    onSave: (layout) => setPreference("daily_sections", layout),
    onApplied: () => syncExpandAllButton(),
    areAllExpanded,
    onToggleAll: toggleAll,
    getBriefStyle: () => state.briefStyle,
    onBriefStyleChange: (nextStyle) => {
      state.briefStyle = nextStyle === "bullets" ? "bullets" : "regular";
      setPreference("brief_style", state.briefStyle);
      stopTtsIfSection("morning_brief", "afternoon_brief");
      if (state.briefing) renderExecutiveBrief(state.briefing);
    },
    getShowListen: () => state.showListen,
    onShowListenChange: (nextOn) => {
      state.showListen = Boolean(nextOn);
      setPreference("show_listen", state.showListen);
      setTtsEnabled(state.showListen);
    },
    getShowBriefLinks: () => state.showBriefLinks,
    onShowBriefLinksChange: (nextOn) => {
      state.showBriefLinks = Boolean(nextOn);
      setPreference("show_brief_links", state.showBriefLinks);
      document.documentElement.classList.toggle("hide-brief-links", !state.showBriefLinks);
    },
    sections: [
      { id: "executive", label: "Overview & Briefs", defaultCollapsed: false, setOpen: setExecutiveOpen },
      { id: "news", label: "Top News", defaultCollapsed: false, setOpen: setNewsOpen },
      { id: "markets", label: "Stock Market Trends", defaultCollapsed: true, setOpen: setMarketsOpen },
      { id: "conflicts", label: "Global Conflict Tracker", defaultCollapsed: true, setOpen: setConflictsOpen },
      { id: "politics", label: "US Politics Pulse", defaultCollapsed: true, setOpen: setPoliticsOpen },
      { id: "local-news", label: "Local News", defaultCollapsed: true, setOpen: (open) => setLocalExpanded(open) },
      { id: "positive", label: "Positive News", defaultCollapsed: true, setOpen: setPositiveOpen },
    ],
  });
  sectionSettingsRef = sectionSettings;
  syncExpandAllButton();

  bindTtsTriggers(document.getElementById("app-root"), {
    resolveItem: (id) => ttsRegistry.get(id),
    resolveSection: (secId) => ttsRegistry.getSectionQueue(secId),
    onBeforePlaySection: (secId) => {
      if (secId === "morning_brief" || secId === "afternoon_brief") setExecutiveOpen?.(true);
      else if (secId === "top_news") setNewsOpen?.(true);
      else if (secId === "local_news") {
        if (!state.localExpanded) setLocalExpanded(true);
      } else if (secId === "positive_news") setPositiveOpen?.(true);
    },
  });

  // Delegated expand/collapse for continued-from-yesterday news cards
  document.getElementById("app-root")?.addEventListener("click", (e) => {
    const btn = e.target.closest(".card-toggle-btn");
    if (!btn) return;
    const card = btn.closest(".news-card");
    if (!card) return;
    const collapsed = card.classList.toggle("is-collapsed");
    btn.setAttribute("aria-expanded", String(!collapsed));
    btn.innerHTML = collapsed ? "More &#9662;" : "Less &#9652;";
  });

  // News category filters (click active filter again to reset to All)
  els.newsFilters.addEventListener("click", (e) => {
    const btn = e.target.closest(".filter-btn");
    if (!btn) return;
    const clicked = btn.dataset.category;
    state.newsCategory = state.newsCategory === clicked ? "All" : clicked;
    syncButtonGroup(els.newsFilters, (b) => b.dataset.category === state.newsCategory, "aria-selected");
    stopTtsIfSection("top_news");
    if (state.briefing) renderNews(state.briefing.top_news);
  });

  // Market timeframe toggle (1D / 7D / 30D; defaults to 1D on weekdays, 7D on weekends)
  const tfBtns = [els.btnTf1d, els.btnTf5d, els.btnTf30d].filter(Boolean);
  const syncTfButtons = () => {
    syncButtonGroup(tfBtns, (b) => b.dataset.tf === state.marketTimeframe, null);
  };
  syncTfButtons();
  tfBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      state.marketTimeframe = btn.dataset.tf;
      setPreference("market_tf", state.marketTimeframe);
      syncTfButtons();
      setMarketsOpen?.(true);
      if (state.briefing) renderMarkets(state.briefing.markets);
    });
  });

  // Expand/shrink stock tile (2x2 = 4 tiles, single active expanded tile at a time)
  const marketsBody = document.getElementById("markets-body");
  let sparkDragStartX = null;
  let sparkDragged = false;
  marketsBody?.addEventListener("pointerdown", (e) => {
    sparkDragged = false;
    sparkDragStartX = e.target.closest(".sparkline-wrap") ? e.clientX : null;
  });
  marketsBody?.addEventListener("pointermove", (e) => {
    if (sparkDragStartX !== null && Math.abs(e.clientX - sparkDragStartX) > 8) {
      sparkDragged = true;
    }
  });
  const toggleQuoteCard = (card) => {
    const sym = card?.dataset?.symbol;
    if (!sym) return;
    state.expandedQuoteSymbol = state.expandedQuoteSymbol === sym ? null : sym;
    marketsBody?.querySelectorAll(".quote-card").forEach((el) => {
      const expanded = el.dataset.symbol === state.expandedQuoteSymbol;
      el.classList.toggle("is-expanded", expanded);
      el.setAttribute("aria-expanded", String(expanded));
    });
  };
  marketsBody?.addEventListener("click", (e) => {
    if (sparkDragged) {
      sparkDragged = false;
      return;
    }
    if (e.target.closest(".quote-name[data-company-domain], .quote-prev-badge[data-tooltip], .share-btn")) {
      return;
    }
    const card = e.target.closest(".quote-card");
    if (card) toggleQuoteCard(card);
  });
  marketsBody?.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const card = e.target.closest(".quote-card");
    if (!card) return;
    e.preventDefault();
    toggleQuoteCard(card);
  });

  // Local news expand/collapse & location toggle
  const toggleLocalFromUser = () => {
    const nextOpen = !state.localExpanded;
    setLocalExpanded(nextOpen, { anchor: true });
    sectionSettings.setSectionCollapsed("local-news", !nextOpen);
  };
  els.btnToggleLocal?.addEventListener("click", toggleLocalFromUser);
  const localHeading = els.localSection?.querySelector(".section-header h2");
  if (localHeading) {
    localHeading.classList.add("collapsible-title");
    localHeading.addEventListener("click", toggleLocalFromUser);
    attachCollapseToHeading(els.btnToggleLocal, localHeading);
  }

  const visitedLocalRegions = new Set();
  els.localLocationToggle?.addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    const nextRegion = btn.dataset.regionId;
    if (!nextRegion || nextRegion === state.localRegionId) return;
    if (state.localRegionId) visitedLocalRegions.add(state.localRegionId);
    const isFirstVisit = !visitedLocalRegions.has(nextRegion);
    visitedLocalRegions.add(nextRegion);
    state.localRegionId = nextRegion;
    setPreference("local_region", state.localRegionId);
    if (!state.localExpanded) setLocalExpanded(true);
    stopTtsIfSection("local_news");
    if (state.briefing) renderLocalNews(state.briefing.local_news);
    if (isFirstVisit) {
      anchorCollapsedSection(els.localSection);
    }
  });

  els.localLangToggle?.addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    state.localLang = btn.dataset.lang || "native";
    setPreference("local_lang", state.localLang);
    if (!state.localExpanded) setLocalExpanded(true);
    stopTtsIfSection("local_news");
    if (state.briefing) renderLocalNews(state.briefing.local_news);
  });

  initAuth({
    mountEl: els.authMount,
    bookmarksHref: "../bookmarks/",
    onPreferencesApplied(prefs) {
      if (!prefs || typeof prefs !== "object") return;
      if (prefs.theme && ["system", "light", "dark"].includes(prefs.theme)) {
        themeCtrl.apply(prefs.theme, { silent: true, persist: true });
        if (state.briefing) renderSectorHeatmap(state.briefing.markets);
      }
      if (prefs.daily_sections !== undefined) {
        sectionSettings.applyLayout(prefs.daily_sections, { applyCollapse: true });
      }
      let localChanged = false;
      if (prefs.local_region && prefs.local_region !== state.localRegionId) {
        state.localRegionId = prefs.local_region;
        localChanged = true;
      }
      if (
        (prefs.local_lang === "en" || prefs.local_lang === "native") &&
        prefs.local_lang !== state.localLang
      ) {
        state.localLang = prefs.local_lang;
        localChanged = true;
      }
      if (localChanged && state.briefing) {
        stopTtsIfSection("local_news");
        renderLocalNews(state.briefing.local_news);
      }
      if (
        (prefs.brief_style === "regular" || prefs.brief_style === "bullets") &&
        prefs.brief_style !== state.briefStyle
      ) {
        state.briefStyle = prefs.brief_style;
        sectionSettings.syncBriefStyle(state.briefStyle);
        stopTtsIfSection("morning_brief", "afternoon_brief");
        if (state.briefing) renderExecutiveBrief(state.briefing);
      }
      if (typeof prefs.show_listen === "boolean" && prefs.show_listen !== state.showListen) {
        state.showListen = prefs.show_listen;
        sectionSettings.syncShowListen(state.showListen);
        setTtsEnabled(state.showListen);
      }
      if (typeof prefs.show_brief_links === "boolean" && prefs.show_brief_links !== state.showBriefLinks) {
        state.showBriefLinks = prefs.show_brief_links;
        sectionSettings.syncShowBriefLinks(state.showBriefLinks);
        document.documentElement.classList.toggle("hide-brief-links", !state.showBriefLinks);
      }
      if (
        ["1d", "5d", "30d"].includes(prefs.market_tf) &&
        prefs.market_tf !== state.marketTimeframe
      ) {
        state.marketTimeframe = prefs.market_tf;
        syncTfButtons();
        if (state.briefing) renderMarkets(state.briefing.markets);
      }
    },
  });

  archiveNav.bind();

  document.getElementById("executive")?.addEventListener("click", (e) => {
    const btn = e.target.closest?.(".brief-jump-link");
    const cardId = btn?.dataset?.jumpCardId;
    if (!cardId) return;
    focusCardById(cardId, {
      onBeforeFind: (id) => prepareDailyCardForFocus(id, state.briefing),
      showReturn: true,
      returnScrollY: window.scrollY,
      returnLabel: "Back to brief",
    });
  });

  // Fetch company facts, country leaders & archive manifest in parallel
  const [entityData, idxRes] = await Promise.all([
    loadSharedEntityData(DATA_BASE),
    fetchJson(`${DATA_BASE}/index.json`).then(
      (value) => ({ ok: true, value }),
      () => ({ ok: false, value: null })
    ),
  ]);

  if (entityData.companyFacts) {
    state.companyFacts = entityData.companyFacts;
    if (els.companyFactsMeta && entityData.companyFacts.updated_at) {
      els.companyFactsMeta.textContent = ` · Company facts updated ${fmtLocalTimestamp(entityData.companyFacts.updated_at)}.`;
    }
  }
  if (entityData.countryLeaders) {
    state.countryLeaders = entityData.countryLeaders;
  }
  if (idxRes.ok && idxRes.value) {
    state.index = idxRes.value;
    archiveNav.populateDateSelect(idxRes.value.dates || []);
  }

  const initialDate = archiveNav.resolveRequestedDate(state.index?.dates || []);
  await loadBriefingForDate(initialDate);

  // Periodically poll markets_live.json every 5 min while tab is visible on Latest
  window.setInterval(() => {
    if (!document.hidden && state.viewingLatest) {
      refreshLiveMarkets();
    }
  }, 5 * 60 * 1000);
}

bootstrap();
