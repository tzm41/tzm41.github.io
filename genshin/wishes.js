/**
 * Wish Counter View, Banner History Drawer, Manual Entry & Live HoYoverse Auto-Importer
 * - Website UI stays in English; character & weapon names follow the active EN / 中文 content language
 * - Uses compressed WebP portraits mirrored under ./img/characters/ and ./img/weapons/
 * - Live URL auto-import proxies strictly through authenticated `/user/genshin/gacha-proxy`
 */

import { escapeHtml } from "../shared/utils.js";
import { showToast } from "../shared/ui.js";
import { authorizedFetch, isSignedIn } from "../shared/auth.js";
import {
  BANNER_BY_CODE,
  BANNER_BY_ID,
  BANNER_LIST,
  SERVER_BY_VALUE,
  formatGameTimeNow,
  getNanokaUrl,
  lookupCatalogItem,
  mergeWishPulls,
  parseGameTimeMs,
  parsePclocalText,
  recalculateBannerData,
  resolveItemIdByName,
} from "./store.js";
import { getItemDisplayName } from "./i18n.js";

const NUMBER_FMT = new Intl.NumberFormat();

const POWERSHELL_GLOBAL = `Set-ExecutionPolicy Bypass -Scope Process -Force; [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor 3072; iex "&{$((New-Object System.Net.WebClient).DownloadString('https://gist.github.com/MadeBaruna/1d75c1d37d19eca71591ec8a31178235/raw/getlink.ps1'))} global"`;
const POWERSHELL_CHINA = `Set-ExecutionPolicy Bypass -Scope Process -Force; [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor 3072; iex "&{$((New-Object System.Net.WebClient).DownloadString('https://gist.github.com/MadeBaruna/1d75c1d37d19eca71591ec8a31178235/raw/getlink.ps1'))} china"`;

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const id = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(id);
          reject(new DOMException("Aborted", "AbortError"));
        },
        { once: true }
      );
    }
  });
}

function getItemIconHtml(pull, catalog, locale, size = 32) {
  const item = lookupCatalogItem(pull, catalog);
  const name = getItemDisplayName(item, pull.id, locale);
  const rarity = item?.rarity || 3;
  const folder = pull.type === "character" ? "characters" : "weapons";
  if (item?.hasIcon) {
    const src = `./img/${folder}/${encodeURIComponent(item.id)}.webp`;
    return `<img class="gi-item-icon r${rarity}" src="${src}" alt="${escapeHtml(name)}" width="${size}" height="${size}" loading="lazy" decoding="async">`;
  }
  const initial = escapeHtml((name[0] || "?").toUpperCase());
  return `<span class="gi-item-icon gi-item-fallback r${rarity}" aria-hidden="true">${initial}</span>`;
}

function pityToneClass(pity, hardPity = 90) {
  const soft = hardPity === 80 ? 63 : 74;
  if (pity <= Math.round(hardPity * 0.45)) return "is-early";
  if (pity < soft) return "is-mid";
  return "is-late";
}

function rateLabelBadge(rate) {
  if (rate === 1) return `<span class="gi-rate-pill is-win" title="Won 50/50">Won 50/50</span>`;
  if (rate === 0) return `<span class="gi-rate-pill is-lose" title="Lost 50/50">Lost 50/50</span>`;
  if (rate === 2) return `<span class="gi-rate-pill is-guar" title="Guaranteed featured">Guaranteed</span>`;
  return "";
}

/**
 * Expand a sorted list of active YYYY-MM wish buckets into a continuous
 * calendar-month time series (filling inactive months with 0 wishes).
 */
export function buildFullMonthlySeries(monthlyAll) {
  if (!Array.isArray(monthlyAll) || monthlyAll.length === 0) return [];
  if (monthlyAll.length === 1) return [{ ...monthlyAll[0] }];

  const byYm = new Map();
  for (const m of monthlyAll) {
    if (m && typeof m.ym === "string" && /^\d{4}-\d{2}$/.test(m.ym)) {
      byYm.set(m.ym, m);
    }
  }
  const sortedKeys = [...byYm.keys()].sort();
  if (sortedKeys.length <= 1) return sortedKeys.map((k) => ({ ...byYm.get(k) }));

  const [startY, startM] = sortedKeys[0].split("-").map(Number);
  const [endY, endM] = sortedKeys[sortedKeys.length - 1].split("-").map(Number);

  const out = [];
  let y = startY;
  let m = startM;
  let guard = 0;
  while ((y < endY || (y === endY && m <= endM)) && guard < 240) {
    const ym = `${y}-${String(m).padStart(2, "0")}`;
    const existing = byYm.get(ym);
    out.push(existing ? { ...existing } : { ym, total: 0, fiveStar: 0, fourStar: 0 });
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
    guard++;
  }
  return out;
}

function niceAxisMax(val) {
  if (val <= 10) return Math.max(4, Math.ceil(val / 2) * 2);
  const mag = Math.pow(10, Math.floor(Math.log10(val)));
  const norm = val / mag;
  const step = norm <= 1.2 ? 1.2 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  return Math.ceil((step * mag) / 4) * 4;
}

function computeAggregateStats(store, catalog) {
  let totalWishes = 0;
  let total5 = 0;
  let total5PitySum = 0;
  let total4 = 0;
  let wins50 = 0;
  let losses50 = 0;
  const monthlyMap = new Map();

  for (const cfg of BANNER_LIST) {
    const bd = store.getBannerData(cfg.id);
    const pulls = Array.isArray(bd.pulls) ? bd.pulls : [];
    totalWishes += pulls.length || Number(bd.total) || 0;

    for (const p of pulls) {
      const item = lookupCatalogItem(p, catalog);
      const rarity = item?.rarity || 3;
      if (rarity === 5) {
        total5++;
        if (Number(p.pity) > 0) total5PitySum += Number(p.pity);
      } else if (rarity === 4) {
        total4++;
      }

      const ym = typeof p.time === "string" && p.time.length >= 7 ? p.time.slice(0, 7) : "";
      if (/^\d{4}-\d{2}$/.test(ym)) {
        const slot = monthlyMap.get(ym) || { ym, total: 0, fiveStar: 0, fourStar: 0 };
        slot.total++;
        if (rarity === 5) slot.fiveStar++;
        else if (rarity === 4) slot.fourStar++;
        monthlyMap.set(ym, slot);
      }
    }

    if (cfg.id === "character-event" && bd.rateoff?.legendary) {
      wins50 += Number(bd.rateoff.legendary.win) || 0;
      losses50 += Number(bd.rateoff.legendary.lose) || 0;
    }
  }

  const avg5Pity = total5 > 0 ? (total5PitySum / total5).toFixed(1) : "—";
  const fiftyTotal = wins50 + losses50;
  const fiftyWinPct = fiftyTotal > 0 ? `${Math.round((wins50 / fiftyTotal) * 100)}%` : "—";
  const monthlyAll = [...monthlyMap.values()].sort((a, b) => a.ym.localeCompare(b.ym));
  const monthly = monthlyAll.slice(-18);

  return {
    totalWishes,
    totalPrimos: totalWishes * 160,
    total5,
    total4,
    avg5Pity,
    wins50,
    losses50,
    fiftyWinPct,
    monthly,
    monthlyAll,
  };
}

export function buildPaginationItems(currentPage, totalPages) {
  if (totalPages <= 1) return [1];
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const pages = new Set([1, totalPages, currentPage, currentPage - 1, currentPage + 1]);
  if (currentPage <= 3) {
    pages.add(2);
    pages.add(3);
    pages.add(4);
  }
  if (currentPage >= totalPages - 2) {
    pages.add(totalPages - 1);
    pages.add(totalPages - 2);
    pages.add(totalPages - 3);
  }
  const sorted = Array.from(pages)
    .filter((p) => p >= 1 && p <= totalPages)
    .sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0 && sorted[i] - sorted[i - 1] > 1) out.push("…");
    out.push(sorted[i]);
  }
  return out;
}

export function createWishController({ container, store, getCatalog, getBanners, openModal, closeModal }) {
  let activeDetailBanner = null;
  let detailFilterRarity = { 5: true, 4: true, 3: false };
  let detailSearch = "";
  let detailPage = 1;
  let kpiExpanded = false;
  const collapsedBanners = new Set(["chronicled", "beginners"]);
  const expandedFiveStarBanners = new Set();
  let chartMode = "recent"; // "recent" (bar) | "full" (line)
  let latestLineGeometry = null;

  function render() {
    const locale = store.getLocale();
    const catalog = getCatalog();
    const snap = store.getSnapshot();
    const stats = computeAggregateStats(store, catalog);

    const kpiCollapsedSummary =
      stats.totalWishes > 0
        ? `${NUMBER_FMT.format(stats.totalWishes)} wishes · ${NUMBER_FMT.format(stats.total5)} 5★ · Avg ${stats.avg5Pity}`
        : "0 wishes · Import & Update";

    const kpiHtml = `
      <div class="gi-kpi-wrapper ${kpiExpanded ? "is-expanded" : ""}" id="gi-wish-kpi-wrapper">
        <button type="button" class="gi-kpi-mobile-toggle" data-wish-action="toggle-kpi" aria-expanded="${kpiExpanded}" aria-controls="gi-wish-kpi-strip">
          <span class="gi-kpi-toggle-title">${escapeHtml(kpiExpanded ? "Wish Summary" : kpiCollapsedSummary)}</span>
          <span class="gi-kpi-toggle-action">
            <span class="collapse-label">${kpiExpanded ? "Collapse" : "Expand"}</span>
            <span class="collapse-chevron" aria-hidden="true">&#9662;</span>
          </span>
        </button>
        <section class="gi-kpi-strip gi-kpi-collapsible" id="gi-wish-kpi-strip" aria-label="Wish summary">
          <div class="gi-kpi-card">
            <div class="gi-kpi-label">Lifetime Wishes</div>
            <div class="gi-kpi-val">${NUMBER_FMT.format(stats.totalWishes)}</div>
            <div class="gi-kpi-sub">
              <img src="./img/primogem.webp" alt="" width="14" height="14" class="gi-inline-icon">
              ${NUMBER_FMT.format(stats.totalPrimos)} Primogems
            </div>
          </div>
          <div class="gi-kpi-card">
            <div class="gi-kpi-label">5★ Obtained</div>
            <div class="gi-kpi-val is-r5">${NUMBER_FMT.format(stats.total5)}</div>
            <div class="gi-kpi-sub">Avg pity ${escapeHtml(stats.avg5Pity)} · ${NUMBER_FMT.format(stats.total4)} 4★</div>
          </div>
          <div class="gi-kpi-card">
            <div class="gi-kpi-label">Character 50/50</div>
            <div class="gi-kpi-val">${escapeHtml(stats.fiftyWinPct)}</div>
            <div class="gi-kpi-sub">${stats.wins50} won · ${stats.losses50} lost</div>
          </div>
          <div class="gi-kpi-card gi-kpi-actions">
            <div class="gi-kpi-label">Import &amp; Update</div>
            <div class="gi-kpi-btn-row">
              <button type="button" class="gi-btn gi-btn-primary" data-wish-action="open-auto-import">Auto-Import URL</button>
              <button type="button" class="gi-btn" data-wish-action="open-manual-add">+ Add Pull</button>
            </div>
            <div class="gi-kpi-sub">${snap.wishUid ? `UID ${escapeHtml(snap.wishUid)} · ` : ""}${escapeHtml(snap.server)} server</div>
          </div>
        </section>
      </div>
    `;

    const renderedCards = [];
    for (let i = 0; i < BANNER_LIST.length; i++) {
      const cfg = BANNER_LIST[i];
      const nextCfg = BANNER_LIST[i + 1];
      if (
        cfg.id === "chronicled" &&
        nextCfg?.id === "beginners" &&
        collapsedBanners.has("chronicled") &&
        collapsedBanners.has("beginners")
      ) {
        renderedCards.push(
          `<div class="gi-banner-stack">
            ${renderBannerCard(cfg, store.getBannerData(cfg.id), catalog, locale)}
            ${renderBannerCard(nextCfg, store.getBannerData(nextCfg.id), catalog, locale)}
          </div>`
        );
        i++;
      } else {
        renderedCards.push(renderBannerCard(cfg, store.getBannerData(cfg.id), catalog, locale));
      }
    }
    const cardsHtml = renderedCards.join("");

    const detailHtml = activeDetailBanner
      ? renderBannerDetailPanel(activeDetailBanner, store.getBannerData(activeDetailBanner), catalog, locale)
      : "";

    const monthlyHtml = stats.monthly.length > 0 ? renderMonthlyChart(stats.monthly, stats.monthlyAll) : "";

    const emptyNotice =
      stats.totalWishes === 0
        ? `<div class="gi-empty-callout">
             <h3>No wishes tracked yet</h3>
             <p>Import your existing <code>paimon-moe-local-data.json</code> from <strong>Settings &rarr; Data &amp; Sync</strong>, use <strong>Auto-Import URL</strong> from Genshin Impact, or log pulls manually.</p>
           </div>`
        : "";

    container.innerHTML = `
      ${kpiHtml}
      ${emptyNotice}
      <section class="gi-banner-grid" aria-label="Wish counters by banner">
        ${cardsHtml}
      </section>
      ${detailHtml}
      ${monthlyHtml}
    `;
  }

  function renderBannerCard(cfg, bd, catalog, locale) {
    const pulls = Array.isArray(bd.pulls) ? bd.pulls : [];
    const total = pulls.length || Number(bd.total) || 0;
    const pity5 = Number(bd.legendary) || 0;
    const pity4 = Number(bd.rare) || 0;
    const pct5 = Math.min(100, Math.round((pity5 / cfg.hardPity) * 100));
    const inSoftPity = pity5 >= cfg.softPity;
    const isGuar5 = Boolean(bd.guaranteed?.legendary);
    const isSelected = activeDetailBanner === cfg.id;
    const isCollapsed = collapsedBanners.has(cfg.id);

    const fiveStars = [];
    for (let i = pulls.length - 1; i >= 0; i--) {
      const p = pulls[i];
      const item = lookupCatalogItem(p, catalog);
      if ((item?.rarity || 3) === 5) {
        fiveStars.push({ pull: p, item });
      }
    }

    const avg5 =
      fiveStars.length > 0
        ? (fiveStars.reduce((s, e) => s + (Number(e.pull.pity) || 0), 0) / fiveStars.length).toFixed(1)
        : "—";

    const showAllFive = expandedFiveStarBanners.has(cfg.id);
    const visibleFive = showAllFive ? fiveStars : fiveStars.slice(0, 10);
    const recent5Html =
      fiveStars.length > 0
        ? `<div class="gi-recent-5-list">
            ${visibleFive
              .map(({ pull, item }) => {
                const name = getItemDisplayName(item, pull.id, locale);
                const pity = Number(pull.pity) || "?";
                const tone = pityToneClass(Number(pull.pity) || 0, cfg.hardPity);
                const rateDot =
                  pull.rate === 1
                    ? `<span class="gi-dot is-win" title="Won 50/50"></span>`
                    : pull.rate === 0
                    ? `<span class="gi-dot is-lose" title="Lost 50/50"></span>`
                    : pull.rate === 2
                    ? `<span class="gi-dot is-guar" title="Guaranteed"></span>`
                    : "";
                const nanokaUrl = getNanokaUrl(pull.type, item);
                const chipInner = `
                  ${getItemIconHtml(pull, catalog, locale, 24)}
                  <span class="gi-pull-chip-name">${escapeHtml(name)}</span>
                  <span class="gi-pull-chip-pity">${pity}</span>
                  ${rateDot}
                `;
                const chipTitle = `${name} · Pity ${pity}${pull.time ? ` · ${pull.time}` : ""}${nanokaUrl ? " · Open on gi.nanoka.cc" : ""}`;
                if (nanokaUrl) {
                  return `<a href="${escapeHtml(nanokaUrl)}" target="_blank" rel="noopener noreferrer" class="gi-pull-chip ${tone} is-link" title="${escapeHtml(chipTitle)}">${chipInner}</a>`;
                }
                return `<span class="gi-pull-chip ${tone}" title="${escapeHtml(chipTitle)}">${chipInner}</span>`;
              })
              .join("")}
            ${
              fiveStars.length > 10
                ? `<button type="button" class="gi-more-chip is-btn" data-wish-action="toggle-recent5" data-banner="${cfg.id}" aria-expanded="${showAllFive}">${showAllFive ? "Show less" : `+${fiveStars.length - 10} more`}</button>`
                : ""
            }
          </div>`
        : `<p class="gi-muted-note">No 5★ recorded on this banner yet.</p>`;

    const rateSummary =
      cfg.withRate && bd.rateoff?.legendary && (bd.rateoff.legendary.win || bd.rateoff.legendary.lose)
        ? `<span class="gi-meta-pill">50/50: ${bd.rateoff.legendary.win}W–${bd.rateoff.legendary.lose}L</span>`
        : "";
    const collapsedPityPill = isCollapsed
      ? `<span class="gi-meta-pill">5★ pity ${pity5}/${cfg.hardPity}</span>`
      : "";

    return `
      <article class="gi-banner-card ${isSelected ? "is-selected" : ""} ${isCollapsed ? "is-collapsed" : ""}" data-banner-card="${cfg.id}">
        <header class="gi-banner-head">
          <div>
            <h3>${escapeHtml(cfg.name)}</h3>
            <div class="gi-banner-meta">
              <span>${NUMBER_FMT.format(total)} ${total === 1 ? "wish" : "wishes"}</span>
              <span>&middot;</span>
              <span>${NUMBER_FMT.format(total * 160)} primos</span>
              ${rateSummary}
              ${collapsedPityPill}
            </div>
          </div>
          <div class="gi-banner-head-right">
            ${isGuar5 ? `<span class="gi-guar-badge">Guaranteed 5★</span>` : ""}
            <button type="button" class="gi-banner-collapse-btn" data-wish-action="toggle-banner-collapse" data-banner="${cfg.id}" aria-expanded="${!isCollapsed}" aria-label="${isCollapsed ? "Expand" : "Collapse"} ${escapeHtml(cfg.name)}" title="${isCollapsed ? "Expand" : "Collapse"}">
              <span class="collapse-chevron" aria-hidden="true">&#9662;</span>
            </button>
          </div>
        </header>

        <div class="gi-pity-block">
          <div class="gi-pity-row">
            <span class="gi-pity-label">5★ Pity ${inSoftPity ? `<em class="gi-soft-tag">Soft Pity</em>` : ""}</span>
            <span class="gi-pity-num is-r5">${pity5} <span class="gi-pity-cap">/ ${cfg.hardPity}</span></span>
          </div>
          <div class="gi-progress-track">
            <div class="gi-progress-fill is-r5 ${inSoftPity ? "is-soft" : ""}" style="width:${pct5}%"></div>
          </div>
          <div class="gi-pity-subrow">
            <span>4★ Pity: <strong class="is-r4">${pity4}</strong> / 10</span>
            <span>Avg 5★: <strong>${escapeHtml(avg5)}</strong></span>
          </div>
        </div>

        <div class="gi-recent-5-wrap">
          <div class="gi-sub-label">Recent 5★ (${fiveStars.length})</div>
          ${recent5Html}
        </div>

        <footer class="gi-banner-foot">
          <button type="button" class="gi-btn gi-btn-sm" data-wish-action="toggle-detail" data-banner="${cfg.id}">
            ${isSelected ? "Hide History" : `History (${NUMBER_FMT.format(pulls.length)})`}
          </button>
          <button type="button" class="gi-btn gi-btn-sm" data-wish-action="open-manual-add" data-banner="${cfg.id}">
            + Add Pull
          </button>
        </footer>
      </article>
    `;
  }

  function renderBannerDetailPanel(bannerId, bd, catalog, locale) {
    const cfg = BANNER_BY_ID[bannerId];
    if (!cfg) return "";
    const pulls = Array.isArray(bd.pulls) ? bd.pulls : [];
    const query = detailSearch.trim().toLowerCase();

    const rows = [];
    for (let i = pulls.length - 1; i >= 0; i--) {
      const p = pulls[i];
      const item = lookupCatalogItem(p, catalog);
      const rarity = item?.rarity || 3;
      if (!detailFilterRarity[rarity]) continue;
      const name = getItemDisplayName(item, p.id, locale);
      const matchHay = `${name} ${item?.name || ""} ${item?.name_zh || ""} ${p.time || ""}`.toLowerCase();
      if (query && !matchHay.includes(query)) continue;
      rows.push({ idx: i, rollNum: i + 1, pull: p, item, rarity, name });
    }

    const DETAIL_PAGE_SIZE = 100;
    const totalPages = Math.max(1, Math.ceil(rows.length / DETAIL_PAGE_SIZE));
    const page = Math.min(Math.max(1, detailPage), totalPages);
    detailPage = page;
    const startIdx = (page - 1) * DETAIL_PAGE_SIZE;
    const shown = rows.slice(startIdx, startIdx + DETAIL_PAGE_SIZE);
    const endIdx = startIdx + shown.length;

    const rangeSummary =
      rows.length === 0
        ? `0 matching pulls (${NUMBER_FMT.format(pulls.length)} total)`
        : `Showing ${NUMBER_FMT.format(startIdx + 1)}–${NUMBER_FMT.format(endIdx)} of ${NUMBER_FMT.format(rows.length)} matching pulls (${NUMBER_FMT.format(pulls.length)} total)`;

    const paginationHtml =
      totalPages > 1
        ? `<nav class="gi-pagination" aria-label="Wish history pages">
            <span class="gi-pagination-info gi-mono">Page ${page} of ${totalPages}</span>
            <div class="gi-pagination-btns">
              <button type="button" class="gi-btn gi-btn-sm gi-page-btn" data-wish-action="detail-page" data-page="${page - 1}" ${page <= 1 ? "disabled" : ""} aria-label="Previous page">&lsaquo; Prev</button>
              ${buildPaginationItems(page, totalPages)
                .map((item) =>
                  item === "…"
                    ? `<span class="gi-page-ellipsis" aria-hidden="true">&hellip;</span>`
                    : `<button type="button" class="gi-btn gi-btn-sm gi-page-btn ${item === page ? "is-active" : ""}" data-wish-action="detail-page" data-page="${item}" ${item === page ? `aria-current="page"` : ""}>${item}</button>`
                )
                .join("")}
              <button type="button" class="gi-btn gi-btn-sm gi-page-btn" data-wish-action="detail-page" data-page="${page + 1}" ${page >= totalPages ? "disabled" : ""} aria-label="Next page">Next &rsaquo;</button>
            </div>
          </nav>`
        : "";

    return `
      <section class="gi-detail-panel" aria-label="${escapeHtml(cfg.name)} pull history">
        <header class="gi-detail-head">
          <div>
            <h3>${escapeHtml(cfg.name)} — Wish History</h3>
            <p class="gi-muted-note">${rangeSummary}</p>
          </div>
          <div class="gi-detail-controls">
            <input type="search" class="gi-input gi-input-sm" id="wish-detail-search" placeholder="Filter name or date…" value="${escapeHtml(detailSearch)}">
            <div class="gi-rarity-toggles" role="group" aria-label="Filter rarity">
              ${[5, 4, 3]
                .map(
                  (r) => `<button type="button" class="gi-pill-toggle r${r} ${detailFilterRarity[r] ? "active" : ""}" data-wish-action="toggle-rarity" data-rarity="${r}">${r}★</button>`
                )
                .join("")}
            </div>
            <button type="button" class="gi-btn gi-btn-sm" data-wish-action="close-detail">Close</button>
          </div>
        </header>

        ${
          shown.length === 0
            ? `<p class="gi-muted-note gi-pad-sm">No pulls match the active filters.</p>`
            : `<div class="gi-table-wrap">
                <table class="gi-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Item</th>
                      <th>Rarity</th>
                      <th>Pity</th>
                      ${cfg.withRate ? "<th>50/50</th>" : ""}
                      <th>Time</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${shown
                      .map(({ idx, rollNum, pull, item, rarity, name }) => {
                        const nanokaUrl = getNanokaUrl(pull.type, item);
                        const nameHtml = nanokaUrl
                          ? `<a href="${escapeHtml(nanokaUrl)}" target="_blank" rel="noopener noreferrer" class="gi-item-link" title="Open ${escapeHtml(name)} on gi.nanoka.cc">${escapeHtml(name)}</a>`
                          : `<span>${escapeHtml(name)}</span>`;
                        return `
                      <tr class="is-row-r${rarity}">
                        <td class="gi-mono">${rollNum}</td>
                        <td>
                          <div class="gi-table-item">
                            ${getItemIconHtml(pull, catalog, locale, 28)}
                            ${nameHtml}
                            ${pull.manualInput ? `<span class="gi-tiny-tag">Manual</span>` : ""}
                          </div>
                        </td>
                        <td class="gi-mono is-r${rarity}">${rarity}★</td>
                        <td class="gi-mono">
                          <span class="gi-pity-badge ${rarity === 5 ? pityToneClass(Number(pull.pity) || 0, cfg.hardPity) : ""}">
                            ${Number(pull.pity) || 1}
                          </span>
                        </td>
                        ${cfg.withRate ? `<td>${rarity >= 4 ? rateLabelBadge(pull.rate) : ""}</td>` : ""}
                        <td class="gi-mono gi-time-cell">${escapeHtml(pull.time || "—")}</td>
                        <td class="gi-row-actions">
                          <button type="button" class="gi-icon-del" title="Remove pull" aria-label="Remove ${escapeHtml(name)}" data-wish-action="delete-pull" data-banner="${cfg.id}" data-index="${idx}">&times;</button>
                        </td>
                      </tr>`;
                      })
                      .join("")}
                  </tbody>
                </table>
              </div>
              ${paginationHtml}`
        }
      </section>
    `;
  }

  function renderFullHistoryLineChart(series, activeCount) {
    const svgW = 760;
    const svgH = 220;
    const padL = 42;
    const padR = 16;
    const padT = 16;
    const padB = 30;
    const plotW = svgW - padL - padR;
    const plotH = svgH - padT - padB;

    const rawMax = Math.max(1, ...series.map((m) => m.total));
    const yMax = niceAxisMax(rawMax);
    const n = series.length;

    const points = series.map((m, i) => {
      const x = n > 1 ? padL + (i / (n - 1)) * plotW : padL + plotW / 2;
      const y = padT + plotH - (m.total / yMax) * plotH;
      return { ...m, x, y, i };
    });

    latestLineGeometry = { svgW, padL, padR, padT, plotW, plotH, points };

    const lineD = points
      .map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(" ");
    const baseY = (padT + plotH).toFixed(1);
    const areaD =
      points.length > 1
        ? `${lineD} L${points[points.length - 1].x.toFixed(1)},${baseY} L${points[0].x.toFixed(1)},${baseY} Z`
        : "";

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => {
      const val = Math.round(yMax * f);
      const y = padT + plotH - f * plotH;
      return { val, y };
    });

    // Smart X-axis tick labels: year boundaries for multi-year spans, evenly spaced YY-MM otherwise
    const xTicks = [];
    if (n >= 20) {
      let lastX = -Infinity;
      for (const p of points) {
        const isJan = p.ym.endsWith("-01");
        const isEdge = p.i === 0 || p.i === n - 1;
        if (isJan && p.x - lastX >= 48) {
          xTicks.push({ x: p.x, label: p.ym.slice(0, 4) });
          lastX = p.x;
        } else if (isEdge && p.i === 0) {
          xTicks.push({ x: p.x, label: p.ym.slice(2) });
          lastX = p.x;
        }
      }
      const lastPt = points[n - 1];
      if (lastPt.x - lastX >= 46) {
        xTicks.push({ x: lastPt.x, label: lastPt.ym.slice(2) });
      }
    } else {
      const step = Math.max(1, Math.ceil(n / 8));
      for (let i = 0; i < n; i += step) {
        xTicks.push({ x: points[i].x, label: points[i].ym.slice(2) });
      }
      if (n > 1 && xTicks[xTicks.length - 1].x < points[n - 1].x - 38) {
        xTicks.push({ x: points[n - 1].x, label: points[n - 1].ym.slice(2) });
      }
    }

    let peak = points[0];
    for (const p of points) {
      if (p.total > peak.total) peak = p;
    }

    const defaultSummary = `Peak: ${peak.ym} (${NUMBER_FMT.format(peak.total)} wishes${peak.fiveStar ? `, ${peak.fiveStar} 5★` : ""}) · ${activeCount}/${n} active months`;

    return `
      <div class="gi-line-chart-wrap">
        <svg class="gi-line-svg" viewBox="0 0 ${svgW} ${svgH}" role="img" aria-label="Full monthly wish history line chart">
          <defs>
            <linearGradient id="gi-wish-area-grad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--weekly-accent)" stop-opacity="0.24"/>
              <stop offset="100%" stop-color="var(--weekly-accent)" stop-opacity="0.01"/>
            </linearGradient>
          </defs>

          ${yTicks
            .map(
              (t) => `
                <line x1="${padL}" y1="${t.y.toFixed(1)}" x2="${svgW - padR}" y2="${t.y.toFixed(1)}" class="gi-line-grid"/>
                <text x="${padL - 8}" y="${(t.y + 3.5).toFixed(1)}" text-anchor="end" class="gi-line-axis-txt">${NUMBER_FMT.format(t.val)}</text>
              `
            )
            .join("")}

          ${xTicks
            .map(
              (t) =>
                `<text x="${t.x.toFixed(1)}" y="${svgH - 8}" text-anchor="middle" class="gi-line-axis-txt">${escapeHtml(t.label)}</text>`
            )
            .join("")}

          ${areaD ? `<path d="${areaD}" fill="url(#gi-wish-area-grad)"/>` : ""}
          ${points.length > 1 ? `<path d="${lineD}" fill="none" class="gi-line-path"/>` : ""}

          <line x1="0" y1="${padT}" x2="0" y2="${padT + plotH}" class="gi-line-crosshair hidden" id="gi-line-crosshair"/>
          <circle cx="0" cy="0" r="5" class="gi-line-active-dot hidden" id="gi-line-active-dot"/>

          ${points
            .map((p) => {
              const titleText = `${p.ym}: ${p.total} wishes (${p.fiveStar} 5★, ${p.fourStar} 4★)`;
              if (p.fiveStar > 0) {
                return `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.1" class="gi-line-star-dot"><title>${escapeHtml(titleText)}</title></circle>`;
              }
              if (n <= 24 && p.total > 0) {
                return `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="2.3" class="gi-line-pt-dot"><title>${escapeHtml(titleText)}</title></circle>`;
              }
              return "";
            })
            .join("")}
        </svg>

        <div class="gi-line-footer">
          <div class="gi-line-legend">
            <span class="gi-line-legend-item"><span class="gi-swatch-line"></span>Monthly wishes</span>
            <span class="gi-line-legend-item"><span class="gi-swatch-dot"></span>5★ month</span>
          </div>
          <div class="gi-line-readout gi-mono" id="gi-line-readout" data-default="${escapeHtml(defaultSummary)}">
            ${escapeHtml(defaultSummary)}
          </div>
        </div>
      </div>
    `;
  }

  function renderMonthlyChart(monthly, monthlyAll) {
    const isFull = chartMode === "full";
    const fullSeries = isFull ? buildFullMonthlySeries(monthlyAll) : [];
    const toggleLabel = isFull
      ? `Full history (${fullSeries[0]?.ym || ""} – ${fullSeries[fullSeries.length - 1]?.ym || ""})`
      : `Last ${monthly.length} active months`;
    const toggleTitle = isFull
      ? `Switch to last ${monthly.length} active months bar chart`
      : "Switch to full history line chart";

    if (!isFull) {
      latestLineGeometry = null;
    }

    let bodyHtml;
    if (isFull) {
      bodyHtml = renderFullHistoryLineChart(fullSeries, monthlyAll.length);
    } else {
      const maxTotal = Math.max(1, ...monthly.map((m) => m.total));
      bodyHtml = `
        <div class="gi-bar-chart">
          ${monthly
            .map((m) => {
              const hPct = Math.max(4, Math.round((m.total / maxTotal) * 100));
              const label = m.ym.slice(2);
              return `
                <div class="gi-bar-col" title="${escapeHtml(m.ym)}: ${m.total} wishes (${m.fiveStar} 5★, ${m.fourStar} 4★)">
                  <div class="gi-bar-count">${m.total}</div>
                  <div class="gi-bar-track">
                    <div class="gi-bar-fill" style="height:${hPct}%">
                      ${m.fiveStar > 0 ? `<span class="gi-bar-star">${m.fiveStar}★</span>` : ""}
                    </div>
                  </div>
                  <div class="gi-bar-label">${escapeHtml(label)}</div>
                </div>`;
            })
            .join("")}
        </div>
      `;
    }

    return `
      <section class="gi-chart-card" aria-label="Monthly wish activity">
        <div class="gi-chart-head">
          <h3>Monthly Wish Activity</h3>
          <button type="button" class="gi-chart-toggle" data-wish-action="toggle-chart-mode" aria-pressed="${isFull}" title="${escapeHtml(toggleTitle)}">
            <span>${escapeHtml(toggleLabel)}</span>
            <span class="gi-chart-toggle-hint" aria-hidden="true">${isFull ? "Bars" : "Line"}</span>
          </button>
        </div>
        ${bodyHtml}
      </section>
    `;
  }

  /* ---------- Manual Pull Modal ---------- */

  function openManualAddModal(defaultBannerId = "character-event") {
    const locale = store.getLocale();
    const catalog = getCatalog();
    const charOptions = Object.values(catalog.characters || {})
      .sort((a, b) =>
        b.rarity - a.rarity ||
        getItemDisplayName(a, a.id, locale).localeCompare(getItemDisplayName(b, b.id, locale))
      )
      .map(
        (c) =>
          `<option value="character:${escapeHtml(c.id)}">${escapeHtml(getItemDisplayName(c, c.id, locale))} (${c.rarity}★ Character)</option>`
      )
      .join("");
    const weaponOptions = Object.values(catalog.weapons || {})
      .sort((a, b) =>
        b.rarity - a.rarity ||
        getItemDisplayName(a, a.id, locale).localeCompare(getItemDisplayName(b, b.id, locale))
      )
      .map(
        (w) =>
          `<option value="weapon:${escapeHtml(w.id)}">${escapeHtml(getItemDisplayName(w, w.id, locale))} (${w.rarity}★ Weapon)</option>`
      )
      .join("");

    openModal({
      title: "Add Manual Wish Pull",
      bodyHtml: `
        <form id="gi-manual-pull-form" class="gi-form">
          <label class="gi-field">
            <span>Banner</span>
            <select name="banner" class="gi-input">
              ${BANNER_LIST.map((b) => `<option value="${b.id}" ${b.id === defaultBannerId ? "selected" : ""}>${escapeHtml(b.name)}</option>`).join("")}
            </select>
          </label>
          <label class="gi-field">
            <span>Character or Weapon</span>
            <select name="item" class="gi-input" required>
              <optgroup label="Characters">${charOptions}</optgroup>
              <optgroup label="Weapons">${weaponOptions}</optgroup>
            </select>
          </label>
          <div class="gi-form-row">
            <label class="gi-field">
              <span>Date &amp; Time (YYYY-MM-DD HH:mm:ss)</span>
              <input type="text" name="time" class="gi-input gi-mono" value="${escapeHtml(formatGameTimeNow())}" required>
            </label>
            <label class="gi-field">
              <span>Pity (optional override)</span>
              <input type="number" name="pity" class="gi-input gi-mono" min="0" max="90" placeholder="Auto">
            </label>
          </div>
          <div class="gi-modal-actions">
            <button type="button" class="gi-btn" data-close-modal>Cancel</button>
            <button type="submit" class="gi-btn gi-btn-primary">Save Pull</button>
          </div>
        </form>
      `,
      onMount(modalEl) {
        const form = modalEl.querySelector("#gi-manual-pull-form");
        form?.addEventListener("submit", (e) => {
          e.preventDefault();
          const fd = new FormData(form);
          const bannerId = String(fd.get("banner") || "character-event");
          const itemSpec = String(fd.get("item") || "");
          const [type, id] = itemSpec.split(":");
          const time = String(fd.get("time") || "").trim();
          const pityRaw = String(fd.get("pity") || "").trim();
          if (!type || !id || !Number.isFinite(parseGameTimeMs(time))) {
            showToast("Please select a valid item and timestamp (YYYY-MM-DD HH:mm:ss).");
            return;
          }

          const bannerCfg = BANNER_BY_ID[bannerId];
          const existing = Array.isArray(store.getBannerData(bannerId).pulls)
            ? store.getBannerData(bannerId).pulls.slice()
            : [];

          const newPull = {
            type,
            id,
            code: bannerCfg.code,
            time,
            pity: pityRaw ? Number(pityRaw) : 0,
            manualInput: true,
          };

          const newMs = parseGameTimeMs(time);
          let insertAt = existing.length;
          for (let i = existing.length - 1; i >= 0; i--) {
            if (parseGameTimeMs(existing[i].time) <= newMs) {
              insertAt = i + 1;
              break;
            }
            if (i === 0) insertAt = 0;
          }
          existing.splice(insertAt, 0, newPull);

          const snap = store.getSnapshot();
          const recalculated = recalculateBannerData(existing, bannerId, getCatalog(), getBanners(), snap.server);
          store.setBannerData(bannerId, recalculated);
          closeModal();
          showToast(`Added pull to ${bannerCfg.name}.`);
        });
      },
    });
  }

  /* ---------- Auto-Import Modal ---------- */

  function openAutoImportModal() {
    const snap = store.getSnapshot();
    const psScript = snap.server === "China" ? POWERSHELL_CHINA : POWERSHELL_GLOBAL;
    let abortCtrl = null;

    openModal({
      title: "Import Wish History",
      bodyHtml: `
        <div class="gi-import-tabs" role="tablist">
          <button type="button" class="gi-tab-btn active" data-imp-tab="url" role="tab" aria-selected="true">Live Wish URL (Proxy)</button>
          <button type="button" class="gi-tab-btn" data-imp-tab="pclocal" role="tab" aria-selected="false">Local Importer Text</button>
        </div>

        <div data-imp-pane="url">
          ${
            !isSignedIn()
              ? `<div class="gi-warn-box">Sign in with Google first to use the authenticated <code>/user/genshin/gacha-proxy</code> endpoint (prevents open-proxy abuse). Or switch to <strong>Local Importer Text</strong> / <strong>Settings &rarr; Data &amp; Sync</strong> JSON import.</div>`
              : ""
          }
          <ol class="gi-steps">
            <li>Open Genshin Impact on PC and open your in-game <strong>Wish History</strong> page.</li>
            <li>Open Windows PowerShell and run Paimon.moe’s link extractor (<a href="https://gist.github.com/MadeBaruna/1d75c1d37d19eca71591ec8a31178235" target="_blank" rel="noopener noreferrer" class="gi-link">inspect source</a>):</li>
          </ol>
          <div class="gi-code-box">
            <code id="gi-ps-cmd">${escapeHtml(psScript)}</code>
            <button type="button" class="gi-btn gi-btn-sm" id="gi-copy-ps">Copy</button>
          </div>
          <label class="gi-field">
            <span>Paste copied HoYoverse Wish History URL</span>
            <textarea id="gi-wish-url-input" class="gi-input gi-mono" rows="3" placeholder="https://public-operation-hk4e-sg.hoyoverse.com/gacha_info/api/getGachaLog?authkey=..."></textarea>
          </label>
          <label class="gi-check-inline">
            <input type="checkbox" id="gi-force-rescan">
            <span>Force full re-scan (ignore newest local timestamp, still merges older wishes)</span>
          </label>
          <div id="gi-import-status" class="gi-status-box hidden" role="status" aria-live="polite"></div>
          <div class="gi-modal-actions">
            <button type="button" class="gi-btn" id="gi-import-cancel" data-close-modal>Cancel</button>
            <button type="button" class="gi-btn gi-btn-primary" id="gi-start-url-import" ${!isSignedIn() ? "disabled" : ""}>Start Import</button>
          </div>
        </div>

        <div data-imp-pane="pclocal" class="hidden">
          <p class="gi-muted-note">Paste output from Paimon.moe’s local importer script (starts with <code>paimonmoe,importer,version,1,0</code>). Processed 100% locally in your browser.</p>
          <label class="gi-field">
            <span>Local Importer Output</span>
            <textarea id="gi-pclocal-input" class="gi-input gi-mono" rows="6" placeholder="paimonmoe,importer,version,1,0&#10;301,2026-01-15 12:00:00,Furina,Character"></textarea>
          </label>
          <div id="gi-pclocal-status" class="gi-status-box hidden" role="status"></div>
          <div class="gi-modal-actions">
            <button type="button" class="gi-btn" data-close-modal>Cancel</button>
            <button type="button" class="gi-btn gi-btn-primary" id="gi-start-pclocal-import">Import Text</button>
          </div>
        </div>
      `,
      onMount(modalEl) {
        const tabs = modalEl.querySelectorAll("[data-imp-tab]");
        const panes = modalEl.querySelectorAll("[data-imp-pane]");
        tabs.forEach((btn) => {
          btn.addEventListener("click", () => {
            const target = btn.dataset.impTab;
            tabs.forEach((b) => {
              const active = b.dataset.impTab === target;
              b.classList.toggle("active", active);
              b.setAttribute("aria-selected", String(active));
            });
            panes.forEach((p) => p.classList.toggle("hidden", p.dataset.impPane !== target));
          });
        });

        modalEl.querySelector("#gi-copy-ps")?.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(psScript);
            showToast("PowerShell command copied.");
          } catch {
            showToast("Could not copy automatically — select the text manually.");
          }
        });

        modalEl.querySelector("#gi-import-cancel")?.addEventListener("click", () => {
          abortCtrl?.abort();
        });

        modalEl.querySelector("#gi-start-pclocal-import")?.addEventListener("click", () => {
          const text = modalEl.querySelector("#gi-pclocal-input")?.value || "";
          const statusEl = modalEl.querySelector("#gi-pclocal-status");
          try {
            const parsed = parsePclocalText(text, getCatalog());
            if (parsed.count === 0) {
              statusEl.textContent = "No recognized pulls found in text.";
              statusEl.classList.remove("hidden");
              return;
            }
            applyIncomingPulls(parsed.pullsByBanner);
            closeModal();
            const warn = parsed.unknownItems.length
              ? ` (${parsed.unknownItems.length} unrecognized item names skipped — refresh patch data if needed)`
              : "";
            showToast(`Imported ${parsed.count} pulls${warn}.`);
          } catch (err) {
            statusEl.textContent = err?.message || "Failed to parse text.";
            statusEl.classList.remove("hidden");
          }
        });

        modalEl.querySelector("#gi-start-url-import")?.addEventListener("click", async () => {
          const rawInput = (modalEl.querySelector("#gi-wish-url-input")?.value || "").trim();
          const forceRescan = Boolean(modalEl.querySelector("#gi-force-rescan")?.checked);
          const statusEl = modalEl.querySelector("#gi-import-status");
          const startBtn = modalEl.querySelector("#gi-start-url-import");

          const urlMatch = rawInput.match(/https:\/\/[^\s]+/);
          if (!urlMatch) {
            statusEl.textContent = "Please paste a valid https:// HoYoverse Wish History URL.";
            statusEl.classList.remove("hidden");
            return;
          }

          let baseUrl;
          try {
            baseUrl = new URL(urlMatch[0]);
          } catch {
            statusEl.textContent = "Malformed URL.";
            statusEl.classList.remove("hidden");
            return;
          }

          const serverCfg = SERVER_BY_VALUE[store.getSnapshot().server] || SERVER_BY_VALUE.Asia;
          baseUrl.protocol = "https:";
          baseUrl.host = serverCfg.host;
          baseUrl.pathname = "/gacha_info/api/getGachaLog";
          baseUrl.hash = "";
          baseUrl.searchParams.set("auth_appid", "webview_gacha");
          baseUrl.searchParams.set("sign_type", "2");
          baseUrl.searchParams.set("init_type", "301");
          baseUrl.searchParams.set("lang", "en");
          baseUrl.searchParams.set("size", "20");

          abortCtrl = new AbortController();
          startBtn.disabled = true;
          statusEl.classList.remove("hidden");

          const catalog = getCatalog();
          const collectedByBanner = {};
          let detectedUid = "";
          let importedCount = 0;
          let unknownCount = 0;

          try {
            for (const bannerCfg of BANNER_LIST) {
              const existingPulls = store.getBannerData(bannerCfg.id).pulls || [];
              const newestExistingMs =
                !forceRescan && existingPulls.length > 0
                  ? parseGameTimeMs(existingPulls[existingPulls.length - 1].time)
                  : -Infinity;

              let page = 1;
              let endId = "0";
              let keepGoing = true;

              while (keepGoing) {
                statusEl.textContent = `Fetching ${bannerCfg.name} — page ${page} (${importedCount} new pulls found)…`;

                baseUrl.searchParams.set("gacha_type", bannerCfg.code);
                baseUrl.searchParams.set("page", String(page));
                baseUrl.searchParams.set("end_id", endId);

                const resp = await authorizedFetch("/user/genshin/gacha-proxy", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ url: baseUrl.toString() }),
                  signal: abortCtrl.signal,
                });
                const payload = await resp.json().catch(() => ({}));
                if (!resp.ok) {
                  throw new Error(payload.message || payload.error || `Proxy HTTP ${resp.status}`);
                }
                if (payload.retcode !== 0) {
                  if (String(payload.message || "").toLowerCase().includes("authkey")) {
                    throw new Error("Wish URL authkey has expired. Re-open Wish History in-game and copy a fresh URL.");
                  }
                  throw new Error(`HoYoverse API error (${payload.retcode}): ${payload.message || "Unknown"}`);
                }

                const rows = Array.isArray(payload.data?.list) ? payload.data.list : [];
                if (rows.length === 0) break;

                for (const row of rows) {
                  const rowMs = parseGameTimeMs(row.time);
                  if (Number.isFinite(rowMs) && rowMs <= newestExistingMs) {
                    keepGoing = false;
                    break;
                  }
                  if (row.uid) {
                    const rowUid = String(row.uid);
                    if (detectedUid && detectedUid !== rowUid) {
                      throw new Error(`Account UID mismatch (${detectedUid} vs ${rowUid}).`);
                    }
                    detectedUid = rowUid;
                  }

                  const rawCode = String(row.gacha_type || bannerCfg.code);
                  const mappedCode = rawCode === "400" ? "301" : rawCode;
                  const targetBanner = BANNER_BY_CODE[mappedCode] || bannerCfg;
                  const cleanType = String(row.item_type || "").replace(/\s+/g, "");
                  const itemId = resolveItemIdByName(row.name, cleanType, catalog);
                  if (!itemId) {
                    unknownCount++;
                    continue;
                  }

                  if (!collectedByBanner[targetBanner.id]) collectedByBanner[targetBanner.id] = [];
                  collectedByBanner[targetBanner.id].push({
                    type: cleanType.toLowerCase(),
                    code: rawCode,
                    id: itemId,
                    time: String(row.time || ""),
                    pity: 0,
                  });
                  importedCount++;
                }

                endId = String(rows[rows.length - 1].id || "0");
                page++;
                if (rows.length < 20) break;
                await sleep(700, abortCtrl.signal);
              }
              await sleep(600, abortCtrl.signal);
            }

            for (const bid of Object.keys(collectedByBanner)) {
              collectedByBanner[bid].reverse();
            }

            if (detectedUid) store.setWishUid(detectedUid);
            if (importedCount > 0) {
              applyIncomingPulls(collectedByBanner);
              closeModal();
              const extra = unknownCount ? ` (${unknownCount} unknown items skipped)` : "";
              showToast(`Imported ${importedCount} new wishes${extra}.`);
            } else {
              statusEl.textContent = "Up to date — no newer wishes found.";
              startBtn.disabled = false;
            }
          } catch (err) {
            if (err?.name === "AbortError") {
              statusEl.textContent = "Import cancelled.";
            } else {
              statusEl.textContent = err?.message || "Import failed.";
            }
            startBtn.disabled = false;
          }
        });
      },
    });
  }

  function applyIncomingPulls(pullsByBanner) {
    const catalog = getCatalog();
    const bannersData = getBanners();
    const server = store.getSnapshot().server;
    const bannerIds = Object.keys(pullsByBanner);

    bannerIds.forEach((bid, idx) => {
      const incoming = pullsByBanner[bid];
      if (!incoming?.length) return;
      const existing = store.getBannerData(bid).pulls || [];
      const merged = mergeWishPulls(existing, incoming);
      const recalculated = recalculateBannerData(merged, bid, catalog, bannersData, server);
      store.setBannerData(bid, recalculated, { scheduleCloud: idx === bannerIds.length - 1 });
    });
  }

  /* ---------- Delegated Event Binding ---------- */

  container.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-wish-action]");
    if (!btn) {
      const collapsedCard = e.target.closest(".gi-banner-card.is-collapsed[data-banner-card]");
      if (collapsedCard) {
        collapsedBanners.delete(collapsedCard.dataset.bannerCard);
        render();
      }
      return;
    }
    const action = btn.dataset.wishAction;

    if (action === "toggle-kpi") {
      kpiExpanded = !kpiExpanded;
      render();
      return;
    }
    if (action === "toggle-banner-collapse") {
      const bid = btn.dataset.banner;
      if (collapsedBanners.has(bid)) {
        collapsedBanners.delete(bid);
      } else {
        collapsedBanners.add(bid);
        if (activeDetailBanner === bid) activeDetailBanner = null;
      }
      render();
      return;
    }
    if (action === "toggle-recent5") {
      const bid = btn.dataset.banner;
      if (expandedFiveStarBanners.has(bid)) {
        expandedFiveStarBanners.delete(bid);
      } else {
        expandedFiveStarBanners.add(bid);
      }
      render();
      return;
    }
    if (action === "toggle-detail") {
      const bid = btn.dataset.banner;
      activeDetailBanner = activeDetailBanner === bid ? null : bid;
      detailSearch = "";
      detailPage = 1;
      render();
      if (activeDetailBanner) {
        container.querySelector(".gi-detail-panel")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
      return;
    }
    if (action === "close-detail") {
      activeDetailBanner = null;
      render();
      return;
    }
    if (action === "toggle-rarity") {
      const r = Number(btn.dataset.rarity);
      detailFilterRarity[r] = !detailFilterRarity[r];
      detailPage = 1;
      render();
      return;
    }
    if (action === "detail-page") {
      const targetPage = Number(btn.dataset.page);
      if (Number.isInteger(targetPage) && targetPage >= 1 && targetPage !== detailPage) {
        detailPage = targetPage;
        render();
        container.querySelector(".gi-detail-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      return;
    }
    if (action === "open-manual-add") {
      openManualAddModal(btn.dataset.banner || "character-event");
      return;
    }
    if (action === "open-auto-import") {
      openAutoImportModal();
      return;
    }
    if (action === "toggle-chart-mode") {
      chartMode = chartMode === "full" ? "recent" : "full";
      render();
      return;
    }
    if (action === "delete-pull") {
      const bid = btn.dataset.banner;
      const idx = Number(btn.dataset.index);
      const existing = (store.getBannerData(bid).pulls || []).slice();
      if (!Number.isInteger(idx) || idx < 0 || idx >= existing.length) return;
      existing.splice(idx, 1);
      const recalculated = recalculateBannerData(
        existing,
        bid,
        getCatalog(),
        getBanners(),
        store.getSnapshot().server
      );
      store.setBannerData(bid, recalculated);
      showToast("Pull removed and pity recalculated.");
    }
  });

  container.addEventListener("pointermove", (e) => {
    if (!latestLineGeometry) return;
    const svg = e.target.closest(".gi-line-svg");
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return;

    const svgX = ((e.clientX - rect.left) / rect.width) * latestLineGeometry.svgW;
    const { points } = latestLineGeometry;
    if (!points.length) return;

    let nearest = points[0];
    let bestDist = Math.abs(svgX - nearest.x);
    for (let i = 1; i < points.length; i++) {
      const d = Math.abs(svgX - points[i].x);
      if (d < bestDist) {
        bestDist = d;
        nearest = points[i];
      }
    }

    const crosshair = svg.querySelector("#gi-line-crosshair");
    const activeDot = svg.querySelector("#gi-line-active-dot");
    const readout = container.querySelector("#gi-line-readout");
    if (crosshair) {
      crosshair.setAttribute("x1", nearest.x.toFixed(1));
      crosshair.setAttribute("x2", nearest.x.toFixed(1));
      crosshair.classList.remove("hidden");
    }
    if (activeDot) {
      activeDot.setAttribute("cx", nearest.x.toFixed(1));
      activeDot.setAttribute("cy", nearest.y.toFixed(1));
      activeDot.classList.remove("hidden");
    }
    if (readout) {
      readout.textContent = `${nearest.ym}: ${NUMBER_FMT.format(nearest.total)} wishes · ${nearest.fiveStar} 5★ · ${nearest.fourStar} 4★`;
    }
  });

  container.addEventListener("pointerleave", () => {
    if (!latestLineGeometry) return;
    container.querySelector("#gi-line-crosshair")?.classList.add("hidden");
    container.querySelector("#gi-line-active-dot")?.classList.add("hidden");
    const readout = container.querySelector("#gi-line-readout");
    if (readout && readout.dataset.default) {
      readout.textContent = readout.dataset.default;
    }
  });

  container.addEventListener("input", (e) => {
    if (e.target.id === "wish-detail-search") {
      detailSearch = e.target.value;
      detailPage = 1;
      const pos = e.target.selectionStart;
      render();
      const input = container.querySelector("#wish-detail-search");
      if (input) {
        input.focus();
        input.setSelectionRange(pos, pos);
      }
    }
  });

  return { render };
}
