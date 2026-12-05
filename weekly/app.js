/**
 * Weekly Briefing — Client Application (Zero-Build ES Module)
 * Inherits UI, theme, entity, Wikipedia link, and tooltip engines from ../shared/
 */

import { loadWorldAtlas } from "../shared/country-map.js";
import {
  escapeHtml,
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
  createCollapsibleManager,
  showToast,
  syncButtonGroup,
  renderSourceHealth as renderSourceHealthStrip,
  initGeoMediaLightbox,
} from "../shared/ui.js";
import {
  DEFAULT_PERSON_NAME_RE,
  buildPersonNameRegexFromTexts,
  createEntityFormatter,
  renderCountryFlagImg,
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
  renderWeeklyStoryCard,
  renderAroundTheWorldCard,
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

const DATA_BASE = "./data";
const SHARED_DATA_BASE = "../briefing/data";

const state = {
  index: null,
  currentDate: null,
  viewingLatest: true,
  edition: null,
  companyFacts: null,
  countryLeaders: null,
  personNameRe: null,
  briefStyle: getLocalPreferences().brief_style === "bullets" ? "bullets" : "regular",
};

const bookmarkRegistry = createBookmarkRegistry({
  edition: "weekly",
  getDate: () => state.currentDate || state.edition?.date || "",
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

const els = {
  editionDate: document.getElementById("edition-date"),
  generatedMeta: document.getElementById("generated-meta"),
  dateSelect: document.getElementById("date-select"),
  btnPrevWeek: document.getElementById("btn-prev-week"),
  btnNextWeek: document.getElementById("btn-next-week"),
  btnExpandAll: document.getElementById("btn-expand-all"),
  btnSharePage: document.getElementById("btn-share-page"),
  btnRefresh: document.getElementById("btn-refresh"),
  themeToggle: document.getElementById("theme-toggle"),
  authMount: document.getElementById("auth-mount"),
  navBookmarksCount: document.getElementById("nav-bookmarks-count"),
  statusBanner: document.getElementById("status-banner"),
  digestPanel: document.getElementById("sunday-digest-panel"),
  digestList: document.getElementById("weekly-digest-list"),
  featuredQuoteCard: document.getElementById("featured-quote-card"),
  scienceNarrative: document.getElementById("science-narrative"),
  scienceGrid: document.getElementById("science-grid"),
  cultureNarrative: document.getElementById("culture-narrative"),
  cultureGrid: document.getElementById("culture-grid"),
  historyNarrative: document.getElementById("history-narrative"),
  historyGrid: document.getElementById("history-grid"),
  milestonesBlock: document.getElementById("milestones-block"),
  milestonesNote: document.getElementById("milestones-note"),
  historyTimeline: document.getElementById("history-timeline"),
  aroundWorldSection: document.getElementById("around-world"),
  worldKindFilter: document.getElementById("world-kind-filter"),
  worldMapStage: document.getElementById("world-map-stage"),
  worldMapSvg: document.getElementById("world-map-svg"),
  worldMapPins: document.getElementById("world-map-pins"),
  worldMapPopover: document.getElementById("world-map-popover"),
  worldMapMobileSlot: document.getElementById("world-map-mobile-slot"),
  worldMapLegend: document.getElementById("world-map-legend"),
  longreadsGrid: document.getElementById("longreads-grid"),
  sourceHealth: document.getElementById("source-health"),
};

const entityFormatter = createEntityFormatter({
  getPersonRe: () => state.personNameRe || DEFAULT_PERSON_NAME_RE,
  getEntities: () => state.briefing?.entities || null,
  pillCompaniesInSummary: false,
});
const { formatEntitiesInPlain, highlightSummaryHtml } = entityFormatter;

let sectionSettingsRef = null;
const collapsibles = createCollapsibleManager(els.btnExpandAll, {
  onUserToggle: (secId, isOpen) => {
    sectionSettingsRef?.setSectionCollapsed(secId, !isOpen);
  },
});

/* ---------- Status & Helpers ---------- */

function showBanner(msg, type = "info") {
  if (!els.statusBanner) return;
  if (!msg) {
    els.statusBanner.classList.add("hidden");
    els.statusBanner.textContent = "";
    return;
  }
  els.statusBanner.textContent = msg;
  els.statusBanner.className = `status-banner ${type}`;
}

function collectEditionTexts(ed) {
  const texts = [];
  for (const b of ed.digest || []) {
    texts.push(typeof b === "string" ? b : b?.text || "");
  }
  if (ed.featured_quote) {
    texts.push(ed.featured_quote.quote || "", ed.featured_quote.author || "", ed.featured_quote.context || "");
  }
  for (const key of ["science", "culture", "history"]) {
    const sec = ed[key];
    if (!sec) continue;
    texts.push(sec.narrative || "");
    for (const item of sec.items || []) {
      texts.push(item.headline || "", item.summary || "", item.takeaway || "");
    }
  }
  for (const m of ed.this_week_in_history || []) {
    texts.push(m.title || "", m.summary || "");
  }
  for (const g of ed.around_the_world || []) {
    texts.push(g.place || "", g.region || "", g.title || "", g.fact || "");
  }
  for (const lr of ed.long_reads || []) {
    texts.push(lr.headline || "", lr.summary || "");
  }
  return texts;
}

/* ---------- Renderers ---------- */

function ensurePanelShareButton(panelEl, { date, id, title, enabled = true }) {
  if (!panelEl) return;
  panelEl.querySelector(":scope > .share-btn")?.remove();
  if (!enabled || !date) return;
  const html = renderShareButton({
    edition: "weekly",
    date,
    id,
    title,
    extraClass: "share-btn-solo",
  });
  if (html) panelEl.insertAdjacentHTML("afterbegin", html);
}

function renderHeader(ed) {
  renderEditionDate(els.editionDate, ed.date);
  els.generatedMeta.textContent = `Published ${fmtLocalTimestamp(ed.generated_at)}`;
  syncPageShareButton(els.btnSharePage, {
    edition: "weekly",
    date: ed.date,
    title: ed.theme_title ? `Weekly Briefing — ${ed.theme_title}` : `Weekly Briefing (${ed.date})`,
  });
}

function collectWeeklyDigestCards(ed) {
  if (!ed) return [];
  const cards = [];
  for (const s of ed.science?.items || []) {
    if (s?.id) cards.push({ id: s.id, section: "Science", headline: s.headline, summary: s.summary });
  }
  for (const s of ed.culture?.items || []) {
    if (s?.id) cards.push({ id: s.id, section: "Culture", headline: s.headline, summary: s.summary });
  }
  for (const s of ed.history?.items || []) {
    if (s?.id) cards.push({ id: s.id, section: "History", headline: s.headline, summary: s.summary });
  }
  for (const s of ed.long_reads || []) {
    if (s?.id) cards.push({ id: s.id, section: "Long Reads", headline: s.headline || s.title, summary: s.summary });
  }
  (ed.this_week_in_history || []).forEach((m, idx) => {
    const id = m.id || makeShareSlug(`${m.year || ""}-${m.headline || idx + 1}`, "milestone");
    cards.push({ id, section: "History", headline: m.headline, summary: m.summary });
  });
  return cards;
}

function renderBriefBullets(bullets = [], sectionId = "digest", cardMatcher = null) {
  ttsRegistry.clearSection(sectionId);
  return renderSharedBriefBullets(bullets, {
    highlightSummaryHtml,
    resolveCategory: () => "Weekly",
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

function renderDigest(ed) {
  const bullets = ed.digest || [];
  if (!bullets.length) {
    ttsRegistry.clearSection("digest");
    els.digestList.innerHTML = `<li class="empty-state">No weekly digest bullets available for this edition.</li>`;
    ensurePanelShareButton(els.digestPanel, { date: ed.date, id: "sunday-digest", title: "Sunday Digest", enabled: false });
    return;
  }
  const cardMatcher = createBriefCardMatcher(collectWeeklyDigestCards(ed));
  els.digestList.innerHTML = renderBriefBullets(bullets, "digest", cardMatcher);
  ensurePanelShareButton(els.digestPanel, { date: ed.date, id: "sunday-digest", title: "Sunday Digest", enabled: true });
  tts.syncUi();
}

function renderFeaturedQuote(ed) {
  const q = ed.featured_quote;
  if (!q || !q.quote) {
    els.featuredQuoteCard.classList.add("hidden");
    els.featuredQuoteCard.innerHTML = "";
    return;
  }
  els.featuredQuoteCard.classList.remove("hidden");
  const shareHtml = renderShareButton({
    edition: "weekly",
    date: ed.date,
    id: "featured-quote",
    title: q.author ? `Quote of the Week — ${q.author}` : "Quote of the Week",
    extraClass: "share-btn-solo",
  });
  const contextHtml = q.context
    ? `<span class="quote-card-context">&mdash; ${formatEntitiesInPlain(q.context)}</span>`
    : "";
  els.featuredQuoteCard.innerHTML = `
    ${shareHtml}
    <span class="quote-card-kicker">Idea &amp; Quote of the Week</span>
    <blockquote>&ldquo;${formatEntitiesInPlain(q.quote)}&rdquo;</blockquote>
    <div class="quote-card-meta">
      <span class="quote-card-author">${formatEntitiesInPlain(q.author || "")}</span>
      ${contextHtml}
    </div>
  `;
}

const LEARNING_SECTION_TITLES = {
  science: "Science & Discovery",
  culture: "Culture & Arts",
  history: "History & Archaeology",
};

function renderLearningCard(item, sectionName) {
  const bookmarkHtml = bookmarkRegistry.register({
    section: sectionName,
    id: item.id || item.headline,
    title: item.headline || "",
    badge: item.category || item.discipline || sectionName,
    source: item.sources?.[0]?.name || "",
    url: item.sources?.[0]?.url || "",
    label: "item",
  });
  const ttsId = `${sectionName}:${item.id || item.headline || ""}`;
  const built = buildReaderText(item, { kind: "weekly" });
  if (built.text) {
    ttsRegistry.register(sectionName, ttsId, built);
  }
  const ttsHtml = built.text ? renderTtsCardButton(ttsId, { title: built.title, variant: "card" }) : "";

  return renderWeeklyStoryCard(item, {
    section: sectionName,
    formatter: entityFormatter,
    bookmarkHtml,
    ttsHtml,
    showSubtypeTag: true,
  });
}

function renderLearningSection(secData, narrativeEl, gridEl, emptyMsg, sectionName) {
  ttsRegistry.clearSection(sectionName);
  const narrative = secData?.narrative || "";
  const items = secData?.items || [];
  narrativeEl.innerHTML = narrative ? highlightSummaryHtml(narrative) : "";
  if (narrative) {
    const builtNarr = buildReaderText(
      { title: LEARNING_SECTION_TITLES[sectionName] || sectionName, narrative },
      { kind: "narrative" }
    );
    if (builtNarr.text) {
      ttsRegistry.register(sectionName, `${sectionName}:narrative`, builtNarr);
    }
  }
  if (!items.length) {
    gridEl.innerHTML = `<p class="empty-state">${escapeHtml(emptyMsg)}</p>`;
    return;
  }
  gridEl.innerHTML = items.map((item) => renderLearningCard(item, sectionName)).join("");
  tts.syncUi();
}

function parseMilestoneYear(raw) {
  const s = String(raw ?? "").trim();
  const m = s.match(/(-?\d{1,4})/);
  if (!m) return null;
  let num = Number(m[1]);
  if (/\b(?:BCE|BC)\b/i.test(s) && num > 0) num = -num;
  return Number.isFinite(num) ? num : null;
}

let historyConnectorObserver = null;
let lastHistoryBoxKey = "";

function drawHistoryTimelineConnectors(force = false) {
  const container = els.historyTimeline;
  if (!container) return;
  const svg = container.querySelector(".history-connectors-svg");
  if (!svg) return;
  const cRect = container.getBoundingClientRect();
  if (!cRect.width || !cRect.height) {
    svg.innerHTML = "";
    lastHistoryBoxKey = "";
    return;
  }
  const boxKey = `${Math.round(cRect.width)}x${Math.round(cRect.height)}`;
  if (!force && boxKey === lastHistoryBoxKey) return;
  lastHistoryBoxKey = boxKey;

  svg.setAttribute("viewBox", `0 0 ${cRect.width.toFixed(1)} ${cRect.height.toFixed(1)}`);
  const isVertical = window.matchMedia?.("(max-width: 780px)").matches;
  const paths = [];

  container.querySelectorAll(".history-dot-node[data-milestone-idx]").forEach((dotNode) => {
    const idx = dotNode.dataset.milestoneIdx;
    const card = container.querySelector(`.history-milestone[data-milestone-idx="${idx}"]`);
    const dotEl = dotNode.querySelector(".history-dot");
    if (!card || !dotEl) return;

    const dRect = dotEl.getBoundingClientRect();
    const kRect = card.getBoundingClientRect();
    if (!dRect.width || !kRect.width) return;

    const dx = dRect.left + dRect.width / 2 - cRect.left;
    const dy = dRect.top + dRect.height / 2 - cRect.top;
    const cardLeft = kRect.left - cRect.left;
    const cardRight = kRect.right - cRect.left;
    const cardTop = kRect.top - cRect.top;
    const cardBottom = kRect.bottom - cRect.top;

    if (isVertical) {
      const startX = dx + dRect.width / 2 + 2;
      const endX = cardLeft;
      const endY = Math.max(cardTop + 18, Math.min(cardBottom - 18, dy));
      const midX = (startX + endX) / 2;
      paths.push(
        `<path class="history-connector-line" data-milestone-idx="${idx}" d="M${startX.toFixed(1)},${dy.toFixed(1)} C${midX.toFixed(1)},${dy.toFixed(1)} ${midX.toFixed(1)},${endY.toFixed(1)} ${endX.toFixed(1)},${endY.toFixed(1)}"/>` +
        `<circle class="history-connector-anchor" data-milestone-idx="${idx}" cx="${endX.toFixed(1)}" cy="${endY.toFixed(1)}" r="2.5"/>`
      );
      return;
    }

    const isTop = card.dataset.row === "top";
    const startY = isTop ? dy - dRect.height / 2 - 2 : dy + dRect.height / 2 + 2;
    const endY = isTop ? cardBottom : cardTop;
    const padX = Math.min(34, (cardRight - cardLeft) * 0.25);
    const endX = Math.max(cardLeft + padX, Math.min(cardRight - padX, dx));
    const midY = (startY + endY) / 2;

    paths.push(
      `<path class="history-connector-line" data-milestone-idx="${idx}" d="M${dx.toFixed(1)},${startY.toFixed(1)} C${dx.toFixed(1)},${midY.toFixed(1)} ${endX.toFixed(1)},${midY.toFixed(1)} ${endX.toFixed(1)},${endY.toFixed(1)}"/>` +
      `<circle class="history-connector-anchor" data-milestone-idx="${idx}" cx="${endX.toFixed(1)}" cy="${endY.toFixed(1)}" r="2.5"/>`
    );
  });

  svg.innerHTML = paths.join("");
}

function renderHistoryMilestones(ed) {
  const rawMilestones = ed.this_week_in_history || [];
  if (!rawMilestones.length) {
    els.milestonesBlock.classList.add("hidden");
    els.historyTimeline.innerHTML = "";
    return;
  }
  els.milestonesBlock.classList.remove("hidden");
  if (ed.week_label) {
    els.milestonesNote.textContent = `Anniversaries for ${ed.week_label}`;
  }

  const todayYear = Number(String(ed.date || "").slice(0, 4)) || new Date().getFullYear();
  const sorted = rawMilestones
    .map((m, origIdx) => ({
      m,
      origIdx,
      numYear: parseMilestoneYear(m.year),
    }))
    .sort((a, b) => {
      if (a.numYear !== null && b.numYear !== null) return a.numYear - b.numYear;
      return a.origIdx - b.origIdx;
    });

  // Compute timeline axis positions (left buffer before earliest year, ending at Today)
  const validYears = sorted.map((s) => s.numYear).filter((n) => n !== null);
  const minYear = validYears.length ? Math.min(...validYears) : todayYear - 100;
  const rawSpan = Math.max(10, todayYear - minYear);
  const leftBuffer = Math.max(8, rawSpan * 0.16);
  const axisStart = minYear - leftBuffer;
  const axisSpan = Math.max(1, todayYear - axisStart);

  // Map years into [10%, 90%] so there's breathing room on the left buffer and before the Today endpoint
  const rawPcts = sorted.map((s, idx) => {
    if (s.numYear === null) {
      return 16 + (sorted.length > 1 ? (idx / (sorted.length - 1)) * 68 : 34);
    }
    const frac = (s.numYear - axisStart) / axisSpan;
    return Math.max(10, Math.min(88, frac * 94));
  });

  // Ensure adjacent dots never overlap visually
  const minGap = 9;
  for (let i = 1; i < rawPcts.length; i++) {
    if (rawPcts[i] - rawPcts[i - 1] < minGap) {
      rawPcts[i] = Math.min(89, rawPcts[i - 1] + minGap);
    }
  }
  for (let i = rawPcts.length - 2; i >= 0; i--) {
    if (rawPcts[i + 1] - rawPcts[i] < minGap) {
      rawPcts[i] = Math.max(9, rawPcts[i + 1] - minGap);
    }
  }

  ttsRegistry.clearSection("week_in_history");
  const renderCard = (entry, idx, row) => {
    const { m } = entry;
    const cardId = m.id || makeShareSlug(`${m.year || idx + 1}-${m.title || ""}`, "milestone");
    const shareHtml = renderShareButton({
      edition: "weekly",
      date: ed.date,
      id: cardId,
      title: m.title ? `${m.year} — ${m.title}` : "This Week in History",
      extraClass: "share-btn-solo",
    });
    const ttsId = `week_in_history:${cardId}`;
    const built = buildReaderText(
      { headline: m.year ? `${m.year}, ${m.title || ""}` : m.title || "", summary: m.summary || "" },
      { kind: "story" }
    );
    if (built.text) {
      ttsRegistry.register("week_in_history", ttsId, built);
    }
    const ttsHtml = built.text
      ? renderTtsCardButton(ttsId, { title: m.title || built.title, variant: "inline" })
      : "";
    return `
      <article class="history-milestone" data-card-id="${escapeHtml(cardId)}" data-milestone-idx="${idx}" data-row="${row}" style="--m-order: ${idx + 1};">
        ${shareHtml}
        <div class="milestone-year-col">
          <span class="milestone-year">${escapeHtml(String(m.year ?? ""))}</span>
          ${m.date_label ? `<span class="milestone-date">${escapeHtml(m.date_label)}</span>` : ""}
        </div>
        <div class="milestone-body">
          <div class="milestone-head">
            <h4 class="milestone-title">${formatEntitiesInPlain(m.title)}</h4>
            ${ttsHtml}
          </div>
          <p class="milestone-summary">${highlightSummaryHtml(m.summary)}</p>
        </div>
      </article>
    `;
  };

  // Alternate top/bottom so chronological dots never produce crossing connector lines
  const topCards = [];
  const bottomCards = [];
  sorted.forEach((entry, idx) => {
    if (idx % 2 === 0) topCards.push(renderCard(entry, idx, "top"));
    else bottomCards.push(renderCard(entry, idx, "bottom"));
  });

  const dotsHtml = sorted
    .map((entry, idx) => {
      const pct = rawPcts[idx].toFixed(2);
      const labelPos = idx % 2 === 0 ? "below" : "above";
      return `
        <button type="button" class="history-dot-node label-${labelPos}" data-milestone-idx="${idx}" style="--dot-pos: ${pct}%;" aria-label="${escapeHtml(String(entry.m.year ?? ""))}: ${escapeHtml(entry.m.title || "")}" title="${escapeHtml(String(entry.m.year ?? ""))} — ${escapeHtml(entry.m.title || "")}">
          <span class="history-dot" aria-hidden="true"></span>
          <span class="history-dot-year">${escapeHtml(String(entry.m.year ?? ""))}</span>
        </button>
      `;
    })
    .join("");

  lastHistoryBoxKey = "";
  els.historyTimeline.style.setProperty("--m-count", String(sorted.length));
  els.historyTimeline.innerHTML = `
    <svg class="history-connectors-svg" aria-hidden="true"></svg>
    <div class="history-cards-row history-cards-top">${topCards.join("")}</div>
    <div class="history-axis-band" aria-label="Chronological timeline of anniversaries">
      <div class="history-axis-track">
        <span class="history-axis-buffer" aria-hidden="true"></span>
        <span class="history-axis-line" aria-hidden="true"></span>
        ${dotsHtml}
        <div class="history-today-node" title="Today (${todayYear})">
          <span class="history-today-dot" aria-hidden="true"></span>
          <span class="history-today-label">Today</span>
        </div>
      </div>
    </div>
    <div class="history-cards-row history-cards-bottom">${bottomCards.join("")}</div>
  `;

  // Interactive hover/focus highlight linking dot, dashed connector, and card
  const setActive = (idx) => {
    els.historyTimeline.querySelectorAll("[data-milestone-idx]").forEach((el) => {
      el.classList.toggle("is-highlighted", idx !== null && el.dataset.milestoneIdx === String(idx));
    });
  };
  els.historyTimeline.querySelectorAll(".history-milestone, .history-dot-node").forEach((el) => {
    el.addEventListener("pointerenter", () => setActive(el.dataset.milestoneIdx));
    el.addEventListener("pointerleave", () => setActive(null));
    el.addEventListener("focusin", () => setActive(el.dataset.milestoneIdx));
    el.addEventListener("focusout", () => setActive(null));
  });
  els.historyTimeline.querySelectorAll(".history-dot-node").forEach((btn) => {
    btn.addEventListener("click", () => {
      const card = els.historyTimeline.querySelector(`.history-milestone[data-milestone-idx="${btn.dataset.milestoneIdx}"]`);
      card?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      setActive(btn.dataset.milestoneIdx);
    });
  });

  if (historyConnectorObserver) historyConnectorObserver.disconnect();
  if (typeof ResizeObserver !== "undefined") {
    historyConnectorObserver = new ResizeObserver(() => {
      window.requestAnimationFrame(drawHistoryTimelineConnectors);
    });
    historyConnectorObserver.observe(els.historyTimeline);
  }
  window.requestAnimationFrame(() => drawHistoryTimelineConnectors(true));
  tts.syncUi();
}

/* ---------- Around the World — Interactive Geological Map ---------- */

const WORLD_MAP_W = 960;
const WORLD_MAP_H = 440;
const WORLD_LON_MIN = -170;
const WORLD_LON_MAX = 180;
const WORLD_LAT_MIN = -56;
const WORLD_LAT_MAX = 78;

function projectWorld(lon, lat) {
  const x = ((lon - WORLD_LON_MIN) / (WORLD_LON_MAX - WORLD_LON_MIN)) * WORLD_MAP_W;
  const y = ((WORLD_LAT_MAX - lat) / (WORLD_LAT_MAX - WORLD_LAT_MIN)) * WORLD_MAP_H;
  return [x, y];
}

function buildWorldBaseSvg(features) {
  const ringToPath = (ring) => {
    let d = "";
    for (let i = 0; i < ring.length; i++) {
      const [lon, lat] = ring[i];
      const [x, y] = projectWorld(lon, lat);
      if (i > 0 && Math.abs(lon - ring[i - 1][0]) > 180) {
        d += `M${x.toFixed(1)},${y.toFixed(1)}`;
        continue;
      }
      d += `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    }
    return d ? `${d}Z` : "";
  };

  let landPaths = "";
  for (const f of features) {
    if (f.id === "010") continue; // Skip Antarctica for cleaner inhabited-world framing
    for (const r of f.rings) {
      const p = ringToPath(r);
      if (p) landPaths += p;
    }
  }

  const latLines = [-30, 0, 30, 60]
    .map((lat) => {
      const [, y] = projectWorld(0, lat);
      const cls = lat === 0 ? "world-map-equator" : "world-map-graticule";
      return `<line class="${cls}" x1="0" y1="${y.toFixed(1)}" x2="${WORLD_MAP_W}" y2="${y.toFixed(1)}"/>`;
    })
    .join("");

  const lonLines = [-120, -60, 0, 60, 120]
    .map((lon) => {
      const [x] = projectWorld(lon, 0);
      return `<line class="world-map-graticule" x1="${x.toFixed(1)}" y1="0" x2="${x.toFixed(1)}" y2="${WORLD_MAP_H}"/>`;
    })
    .join("");

  return `
    <svg class="world-map-svg" viewBox="0 0 ${WORLD_MAP_W} ${WORLD_MAP_H}" preserveAspectRatio="none" aria-hidden="true">
      ${latLines}
      ${lonLines}
      <path class="world-map-land" d="${landPaths}"/>
    </svg>
  `;
}

let worldMapSvgReady = false;
let worldMapEventsBound = false;
let activeGeoId = null;
let pinnedGeoId = null;
let renderedPopoverId = null;
let geoHideTimer = null;
let currentGeoItems = [];
let worldKindFilter = "all";
const geoImageCache = new Map(); // url -> { img, ratio }

function preloadGeoImages(items) {
  if (document.documentElement.classList.contains("hide-world-images")) return;
  for (const item of items || []) {
    const url = String(item?.image_url || "").trim();
    if (!url || geoImageCache.has(url)) continue;
    const img = new Image();
    img.referrerPolicy = "no-referrer";
    const entry = { img, ratio: null };
    img.addEventListener("load", () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        entry.ratio = Math.max(1, img.naturalWidth / img.naturalHeight);
      }
    });
    img.src = url;
    geoImageCache.set(url, entry);
  }
}

function itemGeoKind(item) {
  return item?.kind === "cuisine" ? "cuisine" : item?.kind === "art" ? "art" : "geology";
}

function buildGeoCardHtml(item, showClose = true) {
  const kind = itemGeoKind(item);
  const kindLabel = kind === "cuisine" ? "Cuisine" : kind === "art" ? "Art" : "Geology";
  const wikiTitle = item.wiki_title || item.place || "";
  const wikiUrl = wikiTitle
    ? `https://en.wikipedia.org/wiki/${encodeURIComponent(String(wikiTitle).replace(/ /g, "_"))}`
    : "";
  const bookmarkTitle =
    item.place && item.title ? `${item.place} — ${item.title}` : item.title || item.place || "";
  const bookmarkHtml = bookmarkRegistry.register({
    section: "around_the_world",
    id: item.id || item.place || item.title,
    region: null,
    kind,
    title: bookmarkTitle,
    badge: kindLabel,
    source: wikiUrl ? "Wikipedia" : item.region || "",
    url: wikiUrl,
    label: "item",
  });
  const ttsId = `around_the_world:${item.id || item.place || item.title || ""}`;
  const built = buildReaderText(item, { kind: "geo" });
  if (built.text) {
    ttsRegistry.register("around_the_world", ttsId, built);
  }
  const ttsHtml = built.text ? renderTtsCardButton(ttsId, { title: built.title, variant: "inline" }) : "";
  const cachedRatio = item.image_url ? geoImageCache.get(item.image_url)?.ratio ?? null : null;
  return renderAroundTheWorldCard(item, {
    variant: "popover",
    formatter: entityFormatter,
    bookmarkHtml,
    ttsHtml,
    showClose,
    imageAspect: cachedRatio,
  });
}

function setGeoActiveState(id) {
  activeGeoId = id;
  els.worldMapPins?.querySelectorAll(".geo-pin").forEach((btn) => {
    const active = btn.dataset.geoId === id;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
  els.worldMapLegend?.querySelectorAll(".geo-chip").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.geoId === id);
  });
}

function hideGeoCard(force = false) {
  if (!force && pinnedGeoId) return;
  if (force) pinnedGeoId = null;
  setGeoActiveState(null);
  els.worldMapPopover?.classList.add("hidden");
  els.worldMapMobileSlot?.classList.add("hidden");
}

function showGeoCard(item, { pin = false } = {}) {
  if (!item || !els.worldMapStage || !els.worldMapPopover) return;
  if (geoHideTimer) {
    clearTimeout(geoHideTimer);
    geoHideTimer = null;
  }
  if (pin) pinnedGeoId = item.id;
  setGeoActiveState(item.id);

  // Desktop floating popover (skip innerHTML rebuild when re-hovering the same pin to eliminate flicker)
  const kind = itemGeoKind(item);
  const sameRendered = renderedPopoverId === item.id && els.worldMapPopover.childElementCount > 0;
  els.worldMapPopover.classList.toggle("is-cuisine", kind === "cuisine");
  els.worldMapPopover.classList.toggle("is-art", kind === "art");
  if (!sameRendered) {
    els.worldMapPopover.innerHTML = buildGeoCardHtml(item, true);
    renderedPopoverId = item.id;
  }
  els.worldMapPopover.classList.remove("hidden");

  // Position cleanly inside the map stage (and update aspect-ratio + position once image loads)
  const positionPopover = () => {
    const stageW = els.worldMapStage.clientWidth || WORLD_MAP_W;
    const stageH = els.worldMapStage.clientHeight || WORLD_MAP_H;
    const [px, py] = projectWorld(Number(item.lon ?? 0), Number(item.lat ?? 0));
    const pinX = (px / WORLD_MAP_W) * stageW;
    const pinY = (py / WORLD_MAP_H) * stageH;
    const cardW = els.worldMapPopover.offsetWidth || 320;
    const cardH = els.worldMapPopover.offsetHeight || 220;
    const margin = 10;

    let left = pinX > stageW * 0.52 ? pinX - cardW - 18 : pinX + 18;
    left = Math.max(margin, Math.min(stageW - cardW - margin, left));

    let top = pinY > stageH * 0.56 ? pinY - cardH - 14 : pinY + 14;
    top = Math.max(margin, Math.min(stageH - cardH - margin, top));

    els.worldMapPopover.style.left = `${Math.round(left)}px`;
    els.worldMapPopover.style.top = `${Math.round(top)}px`;
  };
  positionPopover();
  const popImg = els.worldMapPopover.querySelector(".geo-fact-media img");
  if (popImg && !popImg.complete) {
    popImg.addEventListener("load", positionPopover, { once: true });
  }

  // Mobile docked card below map
  if (els.worldMapMobileSlot) {
    els.worldMapMobileSlot.classList.toggle("is-cuisine", kind === "cuisine");
    els.worldMapMobileSlot.classList.toggle("is-art", kind === "art");
    if (!sameRendered || els.worldMapMobileSlot.childElementCount === 0) {
      els.worldMapMobileSlot.innerHTML = buildGeoCardHtml(item, true);
    }
    els.worldMapMobileSlot.classList.remove("hidden");
  }
  tts.syncUi();
}

function bindWorldMapEvents() {
  if (worldMapEventsBound) return;
  worldMapEventsBound = true;

  // Hide cover image wrapper cleanly if an external thumbnail fails to load (CSP-safe)
  els.worldMapCard?.addEventListener(
    "error",
    (e) => {
      const img = e.target;
      if (img?.tagName === "IMG") {
        img.closest(".geo-fact-media")?.remove();
      }
    },
    true
  );

  const scheduleHide = () => {
    if (pinnedGeoId) return;
    if (document.querySelector(".share-popover:not(.hidden)")) return;
    if (geoHideTimer) clearTimeout(geoHideTimer);
    geoHideTimer = setTimeout(() => {
      if (document.querySelector(".share-popover:not(.hidden)")) return;
      hideGeoCard(false);
    }, 160);
  };

  const findItem = (id) => currentGeoItems.find((g) => g.id === id);

  els.worldMapPins?.addEventListener("pointerenter", (e) => {
    if (e.pointerType === "touch") return;
    const btn = e.target.closest?.(".geo-pin");
    if (!btn) return;
    const item = findItem(btn.dataset.geoId);
    if (item) showGeoCard(item, { pin: false });
  }, true);

  els.worldMapPins?.addEventListener("pointerleave", (e) => {
    if (e.pointerType === "touch") return;
    if (e.target.closest?.(".geo-pin")) scheduleHide();
  }, true);

  els.worldMapPins?.addEventListener("focusin", (e) => {
    const btn = e.target.closest?.(".geo-pin");
    if (!btn) return;
    const item = findItem(btn.dataset.geoId);
    if (item) showGeoCard(item, { pin: false });
  });

  els.worldMapPins?.addEventListener("click", (e) => {
    const btn = e.target.closest?.(".geo-pin");
    if (!btn) return;
    e.stopPropagation();
    const item = findItem(btn.dataset.geoId);
    if (!item) return;
    if (pinnedGeoId === item.id) {
      hideGeoCard(true);
    } else {
      showGeoCard(item, { pin: true });
    }
  });

  els.worldMapLegend?.addEventListener("pointerenter", (e) => {
    if (e.pointerType === "touch") return;
    const chip = e.target.closest?.(".geo-chip");
    if (!chip) return;
    const item = findItem(chip.dataset.geoId);
    if (item) showGeoCard(item, { pin: false });
  }, true);

  els.worldMapLegend?.addEventListener("pointerleave", (e) => {
    if (e.pointerType === "touch") return;
    if (e.target.closest?.(".geo-chip")) scheduleHide();
  }, true);

  els.worldMapLegend?.addEventListener("click", (e) => {
    const chip = e.target.closest?.(".geo-chip");
    if (!chip) return;
    e.stopPropagation();
    const item = findItem(chip.dataset.geoId);
    if (!item) return;
    if (pinnedGeoId === item.id) {
      hideGeoCard(true);
    } else {
      showGeoCard(item, { pin: true });
    }
  });

  els.worldMapPopover?.addEventListener("pointerenter", () => {
    if (geoHideTimer) {
      clearTimeout(geoHideTimer);
      geoHideTimer = null;
    }
  });

  els.worldMapPopover?.addEventListener("pointerleave", (e) => {
    if (e.relatedTarget?.closest?.(".share-popover")) return;
    scheduleHide();
  });

  els.worldMapPopover?.addEventListener("click", (e) => {
    if (e.target.closest?.(".geo-fact-close")) {
      e.stopPropagation();
      hideGeoCard(true);
    }
  });

  els.worldMapMobileSlot?.addEventListener("click", (e) => {
    if (e.target.closest?.(".geo-fact-close")) {
      e.stopPropagation();
      hideGeoCard(true);
    }
  });

  document.addEventListener("click", (e) => {
    if (!activeGeoId && !pinnedGeoId) return;
    if (
      e.target.closest?.(".geo-pin") ||
      e.target.closest?.(".geo-chip") ||
      e.target.closest?.(".geo-fact-popover") ||
      e.target.closest?.(".geo-mobile-card") ||
      e.target.closest?.(".floating-tip") ||
      e.target.closest?.(".country-map-tip") ||
      e.target.closest?.(".source-popover") ||
      e.target.closest?.(".share-popover") ||
      e.target.closest?.(".tts-player")
    ) {
      return;
    }
    hideGeoCard(true);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && (activeGeoId || pinnedGeoId)) hideGeoCard(true);
  });

  els.worldKindFilter?.addEventListener("click", (e) => {
    const btn = e.target.closest?.(".seg-btn");
    if (!btn) return;
    const next = btn.dataset.kind || "all";
    if (next === worldKindFilter) return;
    applyWorldKindFilter(next, { rerender: true });
    setPreference("world_kind_filter", worldKindFilter);
    if (window.matchMedia?.("(max-width: 780px)")?.matches) {
      document.getElementById("around-world")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });
}

function applyWorldKindFilter(kind, { rerender = true } = {}) {
  const valid = ["all", "geology", "cuisine", "art"].includes(kind) ? kind : "all";
  worldKindFilter = valid;
  syncButtonGroup(els.worldKindFilter, (b) => b.dataset.kind === worldKindFilter, "aria-pressed");
  if (rerender && currentGeoItems.length) {
    hideGeoCard(true);
    renderWorldPinsAndLegend();
  }
}

function renderWorldPinsAndLegend() {
  const filtered =
    worldKindFilter === "all"
      ? currentGeoItems
      : currentGeoItems.filter((item) => itemGeoKind(item) === worldKindFilter);

  if (els.worldMapPins) {
    els.worldMapPins.innerHTML = filtered
      .map((item) => {
        const kind = itemGeoKind(item);
        const [x, y] = projectWorld(Number(item.lon ?? 0), Number(item.lat ?? 0));
        const leftPct = Math.max(2, Math.min(98, (x / WORLD_MAP_W) * 100));
        const topPct = Math.max(4, Math.min(96, (y / WORLD_MAP_H) * 100));
        const label = `${item.place}, ${item.region} — ${item.title}`;
        return `
          <button
            type="button"
            class="geo-pin is-${kind}"
            data-geo-id="${escapeHtml(item.id)}"
            style="left:${leftPct.toFixed(2)}%;top:${topPct.toFixed(2)}%;"
            aria-label="${escapeHtml(label)}"
            aria-pressed="false"
            title="${escapeHtml(item.place)}"
          >
            <span class="geo-pin-halo" aria-hidden="true"></span>
            <span class="geo-pin-core" aria-hidden="true"></span>
          </button>
        `;
      })
      .join("");
  }

  if (els.worldMapLegend) {
    els.worldMapLegend.innerHTML = filtered
      .map((item) => {
        const kind = itemGeoKind(item);
        const flagHtml = item.country_code ? renderCountryFlagImg(item.country_code.toLowerCase()) : "";
        return `
          <button type="button" class="geo-chip" data-geo-id="${escapeHtml(item.id)}">
            <span class="geo-chip-dot is-${kind}" aria-hidden="true"></span>
            ${flagHtml}
            <span>${escapeHtml(item.place)}</span>
          </button>
        `;
      })
      .join("");
  }
}

function renderAroundTheWorld(ed) {
  const items = ed.around_the_world || [];
  currentGeoItems = items;
  renderedPopoverId = null;
  hideGeoCard(true);
  preloadGeoImages(items);

  if (!items.length) {
    els.aroundWorldSection?.classList.add("hidden");
    return;
  }
  els.aroundWorldSection?.classList.remove("hidden");

  if (!worldMapSvgReady && els.worldMapSvg) {
    loadWorldAtlas()
      .then((features) => {
        if (!els.worldMapSvg) return;
        els.worldMapSvg.innerHTML = buildWorldBaseSvg(features);
        worldMapSvgReady = true;
      })
      .catch((err) => {
        console.warn("[weekly] World map failed to load:", err);
      });
  }

  renderWorldPinsAndLegend();
  bindWorldMapEvents();
}

function renderLongReads(ed) {
  ttsRegistry.clearSection("long_reads");
  const items = ed.long_reads || [];
  if (!items.length) {
    els.longreadsGrid.innerHTML = `<p class="empty-state">No long reads curated for this edition.</p>`;
    return;
  }
  els.longreadsGrid.innerHTML = items
    .map((lr) => {
      const bookmarkHtml = bookmarkRegistry.register({
        section: "long_reads",
        id: lr.id || lr.headline,
        title: lr.headline || "",
        badge: lr.topic || "Essay",
        source: lr.sources?.[0]?.name || "",
        url: lr.sources?.[0]?.url || "",
        label: "item",
      });
      const ttsId = `long_reads:${lr.id || lr.headline || ""}`;
      const built = buildReaderText(lr, { kind: "long_read" });
      if (built.text) {
        ttsRegistry.register("long_reads", ttsId, built);
      }
      const ttsHtml = built.text ? renderTtsCardButton(ttsId, { title: built.title, variant: "card" }) : "";
      return renderWeeklyStoryCard(lr, {
        section: "long_reads",
        formatter: entityFormatter,
        bookmarkHtml,
        ttsHtml,
        showSubtypeTag: true,
      });
    })
    .join("");
  tts.syncUi();
}

function renderSourceHealth(health = {}) {
  renderSourceHealthStrip(els.sourceHealth, [
    ["Science", health.science],
    ["Culture & Arts", health.culture],
    ["History", health.history],
    ["Long Reads", health.long_reads],
  ]);
}

function renderEdition(ed) {
  state.edition = ed;
  state.currentDate = ed.date;
  bookmarkRegistry.clear();
  ttsRegistry.clear();
  state.personNameRe = buildPersonNameRegexFromTexts(collectEditionTexts(ed), state.companyFacts);

  renderHeader(ed);
  renderDigest(ed);
  renderFeaturedQuote(ed);
  renderLearningSection(ed.science, els.scienceNarrative, els.scienceGrid, "No science learnings available.", "science");
  renderLearningSection(ed.culture, els.cultureNarrative, els.cultureGrid, "No culture & arts stories available.", "culture");
  renderLearningSection(ed.history, els.historyNarrative, els.historyGrid, "No history stories available.", "history");
  renderHistoryMilestones(ed);
  renderAroundTheWorld(ed);
  renderLongReads(ed);
  renderSourceHealth(ed.source_health);

  archiveNav.updateControls();
  showBanner("");

  focusSharedCardFromUrl({
    onBeforeFind: (cardId) => prepareWeeklyCardForFocus(cardId, ed),
  });
}

function prepareWeeklyCardForFocus(cardId, ed) {
  if (!ed || !cardId) return;
  const expand = (bodyId, btnId) => {
    document.getElementById(bodyId)?.classList.remove("hidden");
    document.getElementById(btnId)?.setAttribute("aria-expanded", "true");
  };
  if (cardId === "sunday-digest" || cardId === "featured-quote") {
    expand("overview-body", "btn-toggle-overview");
  } else if ((ed.science?.items || []).some((it) => it?.id === cardId)) {
    expand("science-body", "btn-toggle-science");
  } else if ((ed.culture?.items || []).some((it) => it?.id === cardId)) {
    expand("culture-body", "btn-toggle-culture");
  } else if (
    cardId.startsWith("milestone-") ||
    (ed.history?.items || []).some((it) => it?.id === cardId) ||
    (ed.this_week_in_history || []).some((m) => m?.id === cardId)
  ) {
    expand("history-body", "btn-toggle-history");
  } else if ((ed.long_reads || []).some((it) => it?.id === cardId)) {
    expand("longreads-body", "btn-toggle-longreads");
  }
}

/* ---------- Archive Navigation & Data Loading ---------- */

const archiveNav = createArchiveController({
  dateSelectEl: els.dateSelect,
  prevBtnEl: els.btnPrevWeek,
  nextBtnEl: els.btnNextWeek,
  refreshBtnEl: els.btnRefresh,
  indexUrl: `${DATA_BASE}/index.json`,
  getDates: () => state.index?.dates || [],
  getCurrentDate: () => state.currentDate,
  isViewingLatest: () => state.viewingLatest,
  onIndexLoaded: (idxData) => {
    state.index = idxData;
  },
  onSelectDate: (dateStr) => loadEdition(dateStr),
  onRefresh: () => loadEdition(state.viewingLatest ? "latest" : state.currentDate, false),
});

async function loadEdition(dateOrLatest = "latest", pushUrl = true) {
  tts.stop();
  try {
    const isLatest = !dateOrLatest || dateOrLatest === "latest";
    state.viewingLatest = isLatest;
    const url = isLatest
      ? `${DATA_BASE}/latest.json`
      : `${DATA_BASE}/archive/${encodeURIComponent(dateOrLatest)}.json`;

    const ed = await fetchJson(url);
    renderEdition(ed);

    if (pushUrl) {
      archiveNav.syncUrlDate(ed.date, isLatest);
    }
  } catch (err) {
    console.error(err);
    showBanner(
      "Could not load the Weekly Briefing edition yet. Please refresh in a moment.",
      "error"
    );
  }
}

async function bootstrap() {
  const initialPrefs = getLocalPreferences();
  if (initialPrefs?.world_kind_filter) {
    applyWorldKindFilter(initialPrefs.world_kind_filter, { rerender: false });
  }

  initMasthead({ currentPage: "weekly" });
  initPwa();
  initTts();
  initGeoMediaLightbox();
  state.showListen = Boolean(initialPrefs?.show_listen);
  setTtsEnabled(state.showListen);
  state.showWorldImages = initialPrefs?.show_world_images !== false;
  document.documentElement.classList.toggle("hide-world-images", !state.showWorldImages);
  state.showBriefLinks = initialPrefs?.show_brief_links !== false;
  document.documentElement.classList.toggle("hide-brief-links", !state.showBriefLinks);
  els.navBookmarksCount = document.getElementById("nav-bookmarks-count");
  const themeCtrl = initTheme(els.themeToggle, (_resolved, pref) => {
    setPreference("theme", pref);
  });

  initScrollSpy();
  initEntityOverlays({
    getCompanyFacts: () => state.companyFacts,
    getCountryLeaders: () => state.countryLeaders,
  });

  const appRoot = document.getElementById("app-root");
  bindBookmarkToggle(appRoot, (key) => bookmarkRegistry.get(key), {
    onLimitReached: () =>
      showToast("Bookmark limit reached. Remove an older bookmark to save more."),
  });
  bindBookmarkCountBadge(els.navBookmarksCount, { syncButtons: true });

  // Wire collapsible sections and section layout settings
  const setOverviewOpen = collapsibles.wireCollapsible("btn-toggle-overview", "overview-body", "#overview");
  const setScienceOpen = collapsibles.wireCollapsible("btn-toggle-science", "science-body", "#science");
  const setCultureOpen = collapsibles.wireCollapsible("btn-toggle-culture", "culture-body", "#culture");
  const setHistoryOpen = collapsibles.wireCollapsible("btn-toggle-history", "history-body", "#history");
  const setWorldOpen = collapsibles.wireCollapsible("btn-toggle-world", "around-world-body", "#around-world");
  const setLongreadsOpen = collapsibles.wireCollapsible("btn-toggle-longreads", "longreads-body", "#longreads");

  const sectionSettings = initSectionSettings({
    prefKey: "weekly_sections",
    pageLabel: "Weekly Briefing",
    triggerBtn: document.getElementById("btn-section-settings"),
    getInitialLayout: () => initialPrefs?.weekly_sections || null,
    onSave: (layout) => setPreference("weekly_sections", layout),
    onApplied: () => collapsibles.syncExpandAllButton(),
    areAllExpanded: collapsibles.areAllExpanded,
    onToggleAll: collapsibles.toggleAll,
    getBriefStyle: () => state.briefStyle,
    onBriefStyleChange: (nextStyle) => {
      state.briefStyle = nextStyle === "bullets" ? "bullets" : "regular";
      setPreference("brief_style", state.briefStyle);
      stopTtsIfSection("digest");
      if (state.edition) {
        renderDigest(state.edition);
      }
    },
    getShowListen: () => state.showListen,
    onShowListenChange: (nextOn) => {
      state.showListen = Boolean(nextOn);
      setPreference("show_listen", state.showListen);
      setTtsEnabled(state.showListen);
    },
    getShowWorldImages: () => state.showWorldImages,
    onShowWorldImagesChange: (nextOn) => {
      state.showWorldImages = Boolean(nextOn);
      setPreference("show_world_images", state.showWorldImages);
      document.documentElement.classList.toggle("hide-world-images", !state.showWorldImages);
    },
    getShowBriefLinks: () => state.showBriefLinks,
    onShowBriefLinksChange: (nextOn) => {
      state.showBriefLinks = Boolean(nextOn);
      setPreference("show_brief_links", state.showBriefLinks);
      document.documentElement.classList.toggle("hide-brief-links", !state.showBriefLinks);
    },
    sections: [
      { id: "overview", label: "Sunday Digest", defaultCollapsed: false, setOpen: setOverviewOpen },
      { id: "science", label: "Science & Discovery", defaultCollapsed: false, setOpen: setScienceOpen },
      { id: "culture", label: "Culture & Arts", defaultCollapsed: false, setOpen: setCultureOpen },
      { id: "history", label: "History & Archaeology", defaultCollapsed: false, setOpen: setHistoryOpen },
      { id: "around-world", label: "Around the World", defaultCollapsed: false, setOpen: setWorldOpen },
      { id: "longreads", label: "Long Reads & Essays", defaultCollapsed: true, setOpen: setLongreadsOpen },
    ],
  });
  sectionSettingsRef = sectionSettings;
  collapsibles.syncExpandAllButton();

  bindTtsTriggers(appRoot, {
    resolveItem: (id) => ttsRegistry.get(id),
    resolveSection: (secId) => ttsRegistry.getSectionQueue(secId),
    onBeforePlaySection: (secId) => {
      if (secId === "digest") setOverviewOpen?.(true);
      else if (secId === "science") setScienceOpen?.(true);
      else if (secId === "culture") setCultureOpen?.(true);
      else if (secId === "history") setHistoryOpen?.(true);
      else if (secId === "long_reads") setLongreadsOpen?.(true);
    },
  });

  initAuth({
    mountEl: els.authMount,
    bookmarksHref: "../bookmarks/",
    onPreferencesApplied(prefs) {
      if (!prefs || typeof prefs !== "object") return;
      if (prefs.theme && ["system", "light", "dark"].includes(prefs.theme)) {
        themeCtrl.apply(prefs.theme, { silent: true, persist: true });
      }
      if (prefs.weekly_sections !== undefined) {
        sectionSettings.applyLayout(prefs.weekly_sections, { applyCollapse: true });
      }
      if (
        prefs.world_kind_filter &&
        ["all", "geology", "cuisine", "art"].includes(prefs.world_kind_filter) &&
        prefs.world_kind_filter !== worldKindFilter
      ) {
        applyWorldKindFilter(prefs.world_kind_filter, { rerender: true });
      }
      if (
        (prefs.brief_style === "regular" || prefs.brief_style === "bullets") &&
        prefs.brief_style !== state.briefStyle
      ) {
        state.briefStyle = prefs.brief_style;
        sectionSettings.syncBriefStyle(state.briefStyle);
        stopTtsIfSection("digest");
        if (state.edition) {
          renderDigest(state.edition);
        }
      }
      if (typeof prefs.show_listen === "boolean" && prefs.show_listen !== state.showListen) {
        state.showListen = prefs.show_listen;
        sectionSettings.syncShowListen(state.showListen);
        setTtsEnabled(state.showListen);
      }
      if (typeof prefs.show_world_images === "boolean" && prefs.show_world_images !== state.showWorldImages) {
        state.showWorldImages = prefs.show_world_images;
        sectionSettings.syncShowWorldImages(state.showWorldImages);
        document.documentElement.classList.toggle("hide-world-images", !state.showWorldImages);
      }
      if (typeof prefs.show_brief_links === "boolean" && prefs.show_brief_links !== state.showBriefLinks) {
        state.showBriefLinks = prefs.show_brief_links;
        sectionSettings.syncShowBriefLinks(state.showBriefLinks);
        document.documentElement.classList.toggle("hide-brief-links", !state.showBriefLinks);
      }
    },
  });

  archiveNav.bind();

  els.digestList?.addEventListener("click", (e) => {
    const btn = e.target.closest?.(".brief-jump-link");
    const cardId = btn?.dataset?.jumpCardId;
    if (!cardId) return;
    focusCardById(cardId, {
      onBeforeFind: (id) => prepareWeeklyCardForFocus(id, state.edition),
      showReturn: true,
      returnScrollY: window.scrollY,
      returnLabel: "Back to digest",
    });
  });

  // Load shared company facts + country leaders + weekly index in parallel
  const [entityData, idxRes] = await Promise.all([
    loadSharedEntityData(SHARED_DATA_BASE),
    fetchJson(`${DATA_BASE}/index.json`).then(
      (v) => ({ ok: true, value: v }),
      () => ({ ok: false, value: null })
    ),
  ]);

  state.companyFacts = entityData.companyFacts;
  state.countryLeaders = entityData.countryLeaders;
  if (idxRes.ok && idxRes.value) {
    state.index = idxRes.value;
    archiveNav.populateDateSelect(idxRes.value.dates || []);
  }

  const requestedDate = archiveNav.resolveRequestedDate(state.index?.dates || []);
  await loadEdition(requestedDate, false);
}

bootstrap();
