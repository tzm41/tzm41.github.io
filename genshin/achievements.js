/**
 * Achievements Database View (/genshin/)
 * - Website UI stays in English; achievement datasets follow EN / 中文 content language
 * - Filter dropdowns (version, commission type, completion status, incomplete-first, reset)
 *   live in the Settings modal; main bar shows a clean full-width search bar (up to 760px)
 * - High-performance rendering for 1,000+ item categories (e.g. Wonders of the World):
 *   1. Persistent shell (no destroying search input / sidebar on filter or checkbox toggle)
 *   2. Progressive chunked rendering (80 cards/batch) via IntersectionObserver
 *   3. O(1) in-place DOM patching on checkbox/tier/subcheck toggles (zero full re-renders)
 *   4. Precomputed lowercase search haystacks (WeakMap per dataset) + 100ms debounced search
 *   5. Safari-safe scroll-up reveal for desktop category search (`display: block` avoids WebKit flex-shrink bug)
 */

import { escapeHtml, safeUrl } from "../shared/utils.js";
import { summarizeAchievements } from "./store.js";

const NUMBER_FMT = new Intl.NumberFormat();
const BATCH_SIZE = 80;

export const COMMISSION_OPTIONS = [
  { value: "", label: "All Types" },
  { value: "commissions", label: "Daily Commissions (Any)" },
  { value: "mondstadt", label: "Commissions: Mondstadt" },
  { value: "liyue", label: "Commissions: Liyue" },
  { value: "inazuma", label: "Commissions: Inazuma" },
  { value: "sumeru", label: "Commissions: Sumeru" },
  { value: "fontaine", label: "Commissions: Fontaine" },
  { value: "natlan", label: "Commissions: Natlan" },
  { value: "snezhnaya", label: "Commissions: Snezhnaya" },
];

const ACH_FILTER_STORAGE_KEY = "genshin-ach-filters-v1";

/** WeakMap<achData, { versions: string[], haystacks: WeakMap<object, string> }> */
const datasetCache = new WeakMap();

export function getDatasetMeta(achData) {
  let cached = datasetCache.get(achData);
  if (cached) return cached;

  const verSet = new Set();
  const haystacks = new WeakMap();
  for (const cat of Object.values(achData || {})) {
    for (const item of cat.achievements || []) {
      const entries = Array.isArray(item) ? item : [item];
      for (const e of entries) {
        if (e.ver) verSet.add(String(e.ver));
        haystacks.set(e, `${e.name || ""} ${e.desc || ""}`.toLowerCase());
      }
    }
  }
  const versions = [...verSet].sort((a, b) => {
    const [am, an] = a.split(".").map(Number);
    const [bm, bn] = b.split(".").map(Number);
    return bm - am || bn - an;
  });

  cached = { versions, haystacks };
  datasetCache.set(achData, cached);
  return cached;
}

function isChecked(checkMap, catId, achId) {
  const cat = checkMap?.[catId];
  return Boolean(cat && (cat[achId] === true || cat[String(achId)] === true));
}

function entryMatchesFilters(entry, haystacks, { query, version, commission, status, checked }) {
  if (version && String(entry.ver || "") !== version) return false;
  if (commission) {
    if (commission === "commissions") {
      if (!entry.commissions) return false;
    } else if (String(entry.commissions || "").toLowerCase() !== commission) {
      return false;
    }
  }
  if (status === "incomplete" && checked) return false;
  if (status === "completed" && !checked) return false;
  if (query) {
    const hay = haystacks.get(entry) || `${entry.name || ""} ${entry.desc || ""}`.toLowerCase();
    if (!hay.includes(query)) return false;
  }
  return true;
}

function loadSavedFilters() {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(ACH_FILTER_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveFilters(cfg) {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(ACH_FILTER_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore storage quota / private mode errors
  }
}

export function createAchievementsController({
  container,
  store,
  getAchievements,
  openModal,
  closeModal,
  onFilterStateChange,
}) {
  const saved = loadSavedFilters();
  let activeCategoryId = typeof saved.activeCategoryId === "string" && saved.activeCategoryId ? saved.activeCategoryId : "0";
  let searchQuery = "";
  let catSearchQuery = "";
  let catSearchVisible = false;
  let versionFilter = typeof saved.version === "string" ? saved.version : "";
  let commissionFilter = typeof saved.commission === "string" ? saved.commission : "";
  let statusFilter = ["all", "incomplete", "completed"].includes(saved.status) ? saved.status : "all";
  let sortIncompleteFirst = Boolean(saved.sortIncompleteFirst);

  let shellMountedForData = null;
  let kpiExpanded = false;
  let suppressNextStoreRender = false;
  let searchDebounceTimer = null;

  let lastRenderCategories = [];
  let lastRenderMatchCounts = new Map();
  let lastRenderHasActiveFilter = false;
  let currentVisibleItems = [];
  let renderedItemCount = 0;
  let listObserver = null;

  function getFilterState() {
    return {
      version: versionFilter,
      commission: commissionFilter,
      status: statusFilter,
      sortIncompleteFirst,
      hasSettingsFilter: Boolean(versionFilter || commissionFilter || statusFilter !== "all" || sortIncompleteFirst),
    };
  }

  function persistFilters() {
    saveFilters({
      activeCategoryId,
      version: versionFilter,
      commission: commissionFilter,
      status: statusFilter,
      sortIncompleteFirst,
    });
    if (typeof onFilterStateChange === "function") {
      onFilterStateChange(getFilterState());
    }
  }

  function filterCategoryItems(catId, cat, checkMap, haystacks) {
    const query = searchQuery.trim().toLowerCase();
    const matched = [];

    for (const item of cat.achievements || []) {
      if (Array.isArray(item)) {
        const tierDone = item.every((sub) => isChecked(checkMap, catId, sub.id));
        const anyMatch = item.some((sub) =>
          entryMatchesFilters(sub, haystacks, {
            query,
            version: versionFilter,
            commission: commissionFilter,
            status: statusFilter,
            checked: isChecked(checkMap, catId, sub.id),
          })
        );
        if (anyMatch) {
          matched.push({ isGroup: true, items: item, allChecked: tierDone });
        }
      } else {
        const checked = isChecked(checkMap, catId, item.id);
        if (
          entryMatchesFilters(item, haystacks, {
            query,
            version: versionFilter,
            commission: commissionFilter,
            status: statusFilter,
            checked,
          })
        ) {
          matched.push({ isGroup: false, item, allChecked: checked });
        }
      }
    }

    if (sortIncompleteFirst) {
      matched.sort((a, b) => Number(a.allChecked) - Number(b.allChecked));
    }
    return matched;
  }

  function renderCategoryButton(cat, matchCounts, hasActiveFilter) {
    const matchedCount = matchCounts.get(cat.id)?.length || 0;
    if (hasActiveFilter && matchedCount === 0) return "";
    const isDone = cat.total > 0 && cat.finished === cat.total;
    const isActive = cat.id === activeCategoryId;
    return `
      <button type="button" class="gi-cat-btn ${isActive ? "active" : ""} ${isDone ? "is-complete" : ""}" data-ach-action="select-cat" data-cat-id="${escapeHtml(cat.id)}">
        <span class="gi-cat-name">${escapeHtml(cat.name)}</span>
        <span class="gi-cat-counts">
          ${hasActiveFilter ? `<span class="gi-cat-hit">${matchedCount} hit${matchedCount === 1 ? "" : "s"}</span>` : ""}
          <span class="gi-mono">${cat.finished}/${cat.total}</span>
        </span>
      </button>`;
  }

  function renderSidebarCategoryListHtml(filterStr = catSearchQuery) {
    const q = filterStr.trim().toLowerCase();
    const list = q
      ? lastRenderCategories.filter((c) => c.name.toLowerCase().includes(q))
      : lastRenderCategories;
    const html = list
      .map((cat) => renderCategoryButton(cat, lastRenderMatchCounts, lastRenderHasActiveFilter))
      .join("");
    return html || `<p class="gi-muted-note" style="padding:10px 8px">No matching categories.</p>`;
  }

  /**
   * Safari-safe desktop category search reveal:
   * - `.gi-ach-sidebar` uses `display: block` (not flex-column) so WebKit never flex-shrinks
   *   the sticky search box to 0px height.
   * - Reveals on upward wheel (`deltaY < 0`), upward scroll, or Safari negative overscroll.
   * - Collapses only when scrolling meaningfully downward past 40px and outside a 600ms reveal window.
   */
  function bindDesktopSidebarScrollReveal() {
    const sidebar = container.querySelector(".gi-ach-sidebar");
    const searchWrap = container.querySelector(".gi-cat-sidebar-search-wrap");
    const searchInput = container.querySelector("#gi-cat-sidebar-search");
    if (!sidebar || !searchWrap) return;

    let lastScrollTop = Math.max(0, sidebar.scrollTop);
    let lastRevealMs = 0;

    const reveal = () => {
      lastRevealMs = Date.now();
      if (!catSearchVisible) {
        catSearchVisible = true;
        searchWrap.classList.add("is-visible");
      }
    };

    const hide = () => {
      if (catSearchQuery || document.activeElement === searchInput) return;
      if (Date.now() - lastRevealMs < 600) return;
      if (catSearchVisible) {
        catSearchVisible = false;
        searchWrap.classList.remove("is-visible");
      }
    };

    sidebar.addEventListener(
      "wheel",
      (e) => {
        if (e.deltaY < 0) {
          reveal();
        } else if (e.deltaY > 8 && sidebar.scrollTop > 40) {
          hide();
        }
      },
      { passive: true }
    );

    sidebar.addEventListener(
      "scroll",
      () => {
        const rawCur = sidebar.scrollTop;
        if (rawCur < 0) {
          reveal();
          lastScrollTop = 0;
          return;
        }
        if (rawCur < lastScrollTop - 2) {
          reveal();
        } else if (rawCur > 40 && rawCur > lastScrollTop + 12) {
          hide();
        }
        lastScrollTop = rawCur;
      },
      { passive: true }
    );
  }

  function openCategoryPickerModal() {
    if (typeof openModal !== "function") return;
    const visibleCats = lastRenderCategories.filter((cat) => {
      if (!lastRenderHasActiveFilter) return true;
      return (lastRenderMatchCounts.get(cat.id)?.length || 0) > 0;
    });

    const renderListHtml = (filterStr = "") => {
      const q = filterStr.trim().toLowerCase();
      const filtered = q ? visibleCats.filter((c) => c.name.toLowerCase().includes(q)) : visibleCats;
      if (filtered.length === 0) {
        return `<p class="gi-muted-note" style="padding:12px 4px">No matching categories.</p>`;
      }
      return filtered
        .map((cat) => renderCategoryButton(cat, lastRenderMatchCounts, lastRenderHasActiveFilter))
        .join("");
    };

    openModal({
      title: `Categories (${visibleCats.length})`,
      bodyHtml: `
        <div class="gi-cat-modal-wrap">
          <input type="search" id="gi-cat-modal-search" class="gi-input gi-cat-modal-search" placeholder="Search categories..." aria-label="Filter categories">
          <div id="gi-cat-modal-list" class="gi-cat-modal-list">
            ${renderListHtml("")}
          </div>
        </div>
      `,
      onMount(modalEl) {
        const listEl = modalEl.querySelector("#gi-cat-modal-list");
        const inputEl = modalEl.querySelector("#gi-cat-modal-search");

        const activeBtn = listEl?.querySelector(".gi-cat-btn.active");
        if (activeBtn) {
          activeBtn.scrollIntoView({ block: "center" });
        }

        inputEl?.addEventListener("input", () => {
          if (listEl) listEl.innerHTML = renderListHtml(inputEl.value);
        });

        listEl?.addEventListener("click", (e) => {
          const btn = e.target.closest("[data-ach-action='select-cat']");
          if (!btn) return;
          activeCategoryId = btn.dataset.catId;
          persistFilters();
          if (typeof closeModal === "function") closeModal();
          updateView({ resetList: true });
        });
      },
    });
  }

  function disconnectObserver() {
    if (listObserver) {
      listObserver.disconnect();
      listObserver = null;
    }
  }

  function appendNextBatch() {
    const listEl = container.querySelector("#gi-ach-list");
    const sentinelEl = container.querySelector("#gi-ach-sentinel");
    if (!listEl) return;

    const total = currentVisibleItems.length;
    if (renderedItemCount >= total) {
      if (sentinelEl) sentinelEl.classList.add("hidden");
      disconnectObserver();
      return;
    }

    const checkMap = store.getAchievementsMap();
    const checklistMap = store.getAchievementChecklistMap();
    const end = Math.min(total, renderedItemCount + BATCH_SIZE);
    let html = "";
    for (let i = renderedItemCount; i < end; i++) {
      html += renderAchievementEntry(currentVisibleItems[i], activeCategoryId, checkMap, checklistMap);
    }
    listEl.insertAdjacentHTML("beforeend", html);
    renderedItemCount = end;

    const remaining = total - renderedItemCount;
    if (sentinelEl) {
      if (remaining > 0) {
        sentinelEl.classList.remove("hidden");
        const btn = sentinelEl.querySelector("button");
        if (btn) btn.textContent = `Load more (${NUMBER_FMT.format(remaining)} remaining)`;
      } else {
        sentinelEl.classList.add("hidden");
        disconnectObserver();
      }
    }
  }

  function setupInfiniteObserver() {
    disconnectObserver();
    if (renderedItemCount >= currentVisibleItems.length) return;
    const sentinelEl = container.querySelector("#gi-ach-sentinel");
    if (!sentinelEl || typeof IntersectionObserver === "undefined") return;

    listObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          appendNextBatch();
        }
      },
      { rootMargin: "600px 0px" }
    );
    listObserver.observe(sentinelEl);
  }

  function mountShell(achData) {
    const isCatSearchShown = catSearchVisible || Boolean(catSearchQuery);

    container.innerHTML = `
      <div class="gi-kpi-wrapper ${kpiExpanded ? "is-expanded" : ""}" id="gi-ach-kpi-wrapper">
        <button type="button" class="gi-kpi-mobile-toggle" id="gi-ach-kpi-toggle" data-ach-action="toggle-kpi" aria-expanded="${kpiExpanded}" aria-controls="gi-ach-header">
          <span class="gi-kpi-toggle-title" id="gi-ach-kpi-summary">Overall Completion</span>
          <span class="gi-kpi-toggle-action">
            <span class="collapse-label">${kpiExpanded ? "Collapse" : "Expand"}</span>
            <span class="collapse-chevron" aria-hidden="true">&#9662;</span>
          </span>
        </button>
        <section class="gi-ach-header gi-kpi-collapsible" id="gi-ach-header">
          <div class="gi-ach-progress-row">
            <div>
              <div class="gi-kpi-label">Overall Completion</div>
              <div class="gi-ach-big-stat" id="gi-ach-overall-stat"></div>
            </div>
            <div class="gi-ach-primo-stat">
              <img src="./img/primogem.webp" alt="" width="20" height="20">
              <span id="gi-ach-primo-stat"></span>
            </div>
          </div>
          <div class="gi-progress-track">
            <div class="gi-progress-fill is-ach" id="gi-ach-overall-bar" style="width:0%"></div>
          </div>
        </section>
      </div>

      <section class="gi-ach-filters" aria-label="Search achievements">
        <input type="search" id="gi-ach-search" class="gi-input gi-ach-search" placeholder="Search..." aria-label="Search achievements" value="${escapeHtml(searchQuery)}">
      </section>

      <div class="gi-ach-layout">
        <button type="button" class="gi-cat-mobile-trigger" id="gi-cat-mobile-trigger" data-ach-action="open-cat-picker" aria-haspopup="dialog"></button>

        <aside class="gi-ach-sidebar" aria-label="Achievement categories">
          <div class="gi-cat-sidebar-search-wrap ${isCatSearchShown ? "is-visible" : ""}">
            <input type="search" id="gi-cat-sidebar-search" class="gi-input gi-cat-sidebar-search" placeholder="Search categories..." aria-label="Filter categories" value="${escapeHtml(catSearchQuery)}">
          </div>
          <div id="gi-cat-sidebar-list" class="gi-cat-sidebar-list"></div>
        </aside>

        <section class="gi-ach-main" aria-label="Achievement items">
          <header class="gi-ach-cat-head" id="gi-ach-cat-head"></header>
          <div class="gi-ach-list" id="gi-ach-list"></div>
          <div class="gi-ach-sentinel hidden" id="gi-ach-sentinel">
            <button type="button" class="gi-btn gi-btn-sm" data-ach-action="load-more">Load more</button>
          </div>
        </section>
      </div>
    `;

    shellMountedForData = achData;
    bindDesktopSidebarScrollReveal();
  }

  function updateSummaryHeaderUi(summary, activeCatMeta, matchingCatTotal) {
    const pct = summary.total > 0 ? ((summary.finished / summary.total) * 100).toFixed(1) : "0.0";

    const overallEl = container.querySelector("#gi-ach-overall-stat");
    if (overallEl) {
      overallEl.innerHTML = `<strong>${NUMBER_FMT.format(summary.finished)}</strong> <span class="gi-pity-cap">/ ${NUMBER_FMT.format(summary.total)} (${pct}%)</span>`;
    }
    const primoEl = container.querySelector("#gi-ach-primo-stat");
    if (primoEl) {
      primoEl.innerHTML = `<strong>${NUMBER_FMT.format(summary.obtainedPrimos)}</strong> / ${NUMBER_FMT.format(summary.totalPrimos)}`;
    }
    const barEl = container.querySelector("#gi-ach-overall-bar");
    if (barEl) {
      barEl.style.width = `${pct}%`;
    }
    const toggleSummary = container.querySelector("#gi-ach-kpi-summary");
    if (toggleSummary) {
      const collapsedText = `${NUMBER_FMT.format(summary.finished)}/${NUMBER_FMT.format(summary.total)} (${pct}%) · ${NUMBER_FMT.format(summary.obtainedPrimos)} primos`;
      toggleSummary.dataset.collapsedText = collapsedText;
      toggleSummary.textContent = kpiExpanded ? "Overall Completion" : collapsedText;
    }

    const mobileTrigger = container.querySelector("#gi-cat-mobile-trigger");
    if (mobileTrigger) {
      mobileTrigger.innerHTML = `
        <span class="gi-cat-mobile-main">
          <span class="gi-cat-mobile-kicker">Category (${matchingCatTotal})</span>
          <span class="gi-cat-mobile-name">${escapeHtml(activeCatMeta?.name || "All Categories")}</span>
        </span>
        <span class="gi-cat-mobile-right">
          ${activeCatMeta ? `<span class="gi-mono">${activeCatMeta.finished}/${activeCatMeta.total}</span>` : ""}
          <span class="gi-cat-mobile-caret" aria-hidden="true">&#9662;</span>
        </span>
      `;
    }

    const catHead = container.querySelector("#gi-ach-cat-head");
    if (catHead) {
      catHead.innerHTML = activeCatMeta
        ? `<div>
             <h2>${escapeHtml(activeCatMeta.name)}</h2>
             <p class="gi-muted-note">
               ${activeCatMeta.finished} / ${activeCatMeta.total} completed &middot;
               ${NUMBER_FMT.format(activeCatMeta.obtainedPrimos)} / ${NUMBER_FMT.format(activeCatMeta.totalPrimos)} primogems
             </p>
           </div>`
        : "";
    }
  }

  function patchProgressAfterToggle(catId) {
    const achData = getAchievements();
    if (!achData) return;
    const checkMap = store.getAchievementsMap();
    const summary = summarizeAchievements(achData, checkMap);
    lastRenderCategories = summary.categories;

    const activeCatMeta = summary.categories.find((c) => c.id === activeCategoryId);
    const matchingCatTotal = lastRenderHasActiveFilter
      ? summary.categories.filter((c) => (lastRenderMatchCounts.get(c.id)?.length || 0) > 0).length
      : summary.categories.length;

    updateSummaryHeaderUi(summary, activeCatMeta, matchingCatTotal);

    const catMeta = summary.categories.find((c) => c.id === catId);
    if (catMeta) {
      const catBtn = container.querySelector(`.gi-cat-btn[data-cat-id="${CSS.escape(catId)}"]`);
      if (catBtn) {
        catBtn.classList.toggle("is-complete", catMeta.total > 0 && catMeta.finished === catMeta.total);
        const mono = catBtn.querySelector(".gi-cat-counts .gi-mono");
        if (mono) mono.textContent = `${catMeta.finished}/${catMeta.total}`;
      }
    }
  }

  function updateView({ resetList = true } = {}) {
    const achData = getAchievements();
    if (!achData) {
      disconnectObserver();
      shellMountedForData = null;
      container.innerHTML = `<div class="gi-loading-note">Loading achievement database…</div>`;
      return;
    }

    if (shellMountedForData !== achData) {
      mountShell(achData);
    }

    const { haystacks } = getDatasetMeta(achData);
    const checkMap = store.getAchievementsMap();
    const summary = summarizeAchievements(achData, checkMap);
    const hasActiveFilter = Boolean(searchQuery.trim() || versionFilter || commissionFilter || statusFilter !== "all");

    const matchCounts = new Map();
    let firstMatchingCat = null;
    for (const cat of summary.categories) {
      const items = filterCategoryItems(cat.id, achData[cat.id], checkMap, haystacks);
      matchCounts.set(cat.id, items);
      if (firstMatchingCat === null && items.length > 0) {
        firstMatchingCat = cat.id;
      }
    }

    if (!achData[activeCategoryId]) {
      activeCategoryId = summary.categories[0]?.id || "0";
    }
    if (hasActiveFilter && (matchCounts.get(activeCategoryId)?.length || 0) === 0 && firstMatchingCat !== null) {
      activeCategoryId = firstMatchingCat;
    }

    lastRenderCategories = summary.categories;
    lastRenderMatchCounts = matchCounts;
    lastRenderHasActiveFilter = hasActiveFilter;

    const activeCatMeta = summary.categories.find((c) => c.id === activeCategoryId);
    const matchingCatTotal = hasActiveFilter
      ? summary.categories.filter((c) => (matchCounts.get(c.id)?.length || 0) > 0).length
      : summary.categories.length;

    updateSummaryHeaderUi(summary, activeCatMeta, matchingCatTotal);

    const sidebarList = container.querySelector("#gi-cat-sidebar-list");
    if (sidebarList) {
      sidebarList.innerHTML = renderSidebarCategoryListHtml(catSearchQuery);
    }

    if (resetList) {
      currentVisibleItems = matchCounts.get(activeCategoryId) || [];
      renderedItemCount = 0;
      const listEl = container.querySelector("#gi-ach-list");
      const sentinelEl = container.querySelector("#gi-ach-sentinel");
      disconnectObserver();

      if (listEl) {
        if (currentVisibleItems.length === 0) {
          listEl.innerHTML = `<div class="gi-empty-callout"><p>No achievements match the active filter criteria.</p></div>`;
          if (sentinelEl) sentinelEl.classList.add("hidden");
        } else {
          listEl.innerHTML = "";
          appendNextBatch();
          setupInfiniteObserver();
        }
      }
    }
  }

  function render() {
    updateView({ resetList: true });
  }

  function onStoreUpdate() {
    if (suppressNextStoreRender) {
      suppressNextStoreRender = false;
      return;
    }
    updateView({ resetList: true });
  }

  function setFilterState(patch = {}) {
    if (typeof patch.version === "string") versionFilter = patch.version;
    if (typeof patch.commission === "string") commissionFilter = patch.commission;
    if (["all", "incomplete", "completed"].includes(patch.status)) statusFilter = patch.status;
    if (typeof patch.sortIncompleteFirst === "boolean") sortIncompleteFirst = patch.sortIncompleteFirst;
    persistFilters();
    if (shellMountedForData) {
      updateView({ resetList: true });
    }
  }

  function resetFilters() {
    searchQuery = "";
    versionFilter = "";
    commissionFilter = "";
    statusFilter = "all";
    sortIncompleteFirst = false;
    const searchEl = container.querySelector("#gi-ach-search");
    if (searchEl) searchEl.value = "";
    persistFilters();
    if (shellMountedForData) {
      updateView({ resetList: true });
    }
  }

  function getVersions() {
    const achData = getAchievements();
    return achData ? getDatasetMeta(achData).versions : [];
  }

  function renderAchievementEntry(entry, catId, checkMap, checklistMap) {
    if (entry.isGroup) {
      const tiers = entry.items;
      const tierIdsCsv = tiers.map((x) => x.id).join(",");
      return `
        <article class="gi-ach-card gi-ach-group ${entry.allChecked ? "is-done" : ""}">
          ${tiers
            .map((sub, idx) => {
              const checked = isChecked(checkMap, catId, sub.id);
              const prevChecked = idx === 0 || isChecked(checkMap, catId, tiers[idx - 1].id);
              return `
                <div class="gi-ach-row ${idx > 0 ? "is-subtier" : ""} ${!prevChecked ? "is-locked" : ""}" data-tier-row="${idx}">
                  <div class="gi-ach-body">
                    <div class="gi-ach-title-line">
                      <span class="gi-ach-title">${escapeHtml(sub.name)}</span>
                      ${sub.ver ? `<span class="gi-ver-pill">v${escapeHtml(sub.ver)}</span>` : ""}
                      ${sub.commissions ? `<span class="gi-comm-pill">Commission · ${escapeHtml(sub.commissions)}</span>` : ""}
                    </div>
                    <p class="gi-ach-desc">${escapeHtml(sub.desc || "")}</p>
                  </div>
                  <div class="gi-ach-right">
                    <span class="gi-reward-pill">
                      <span>${Number(sub.reward) || 0}</span>
                      <img src="./img/primogem.webp" alt="" width="16" height="16" loading="lazy" decoding="async">
                    </span>
                    <label class="gi-ach-check-wrap">
                      <input type="checkbox" class="gi-ach-checkbox"
                        data-ach-action="toggle-tier"
                        data-cat-id="${escapeHtml(catId)}"
                        data-tier-ids="${escapeHtml(tierIdsCsv)}"
                        data-tier-index="${idx}"
                        ${checked ? "checked" : ""}>
                      <span class="sr-only">Mark ${escapeHtml(sub.name)} completed</span>
                    </label>
                  </div>
                </div>`;
            })
            .join("")}
        </article>
      `;
    }

    const item = entry.item;
    const checked = isChecked(checkMap, catId, item.id);
    const questLinks =
      item.quest && Array.isArray(item.quest.id) && item.quest.id.length
        ? `<div class="gi-ach-quest-box">
             <div class="gi-ach-quest-links">
               <strong>Quest:</strong>
               ${item.quest.id
                 .map((qid, qi) => {
                   const qName = item.quest.name?.[qi] || qid;
                   const href = safeUrl(
                     `https://genshin-impact.fandom.com/wiki/${encodeURIComponent(String(qid)).replace(/%2F/g, "/")}`
                   );
                   return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" class="gi-link">${escapeHtml(qName)} &nearr;</a>`;
                 })
                 .join(" · ")}
             </div>
             ${
               Array.isArray(item.checklist) && item.checklist.length
                 ? `<div class="gi-subchecklist">
                      ${item.checklist
                        .map((label, stepIdx) => {
                          const subChecked = Boolean(checklistMap?.[item.id]?.[stepIdx]);
                          return `<label class="gi-subcheck-row">
                            <input type="checkbox"
                              data-ach-action="toggle-subcheck"
                              data-ach-id="${item.id}"
                              data-step-index="${stepIdx}"
                              ${subChecked ? "checked" : ""}>
                            <span>${escapeHtml(label)}</span>
                          </label>`;
                        })
                        .join("")}
                    </div>`
                 : ""
             }
           </div>`
        : "";

    return `
      <article class="gi-ach-card ${checked ? "is-done" : ""}">
        <div class="gi-ach-row">
          <div class="gi-ach-body">
            <div class="gi-ach-title-line">
              <span class="gi-ach-title">${escapeHtml(item.name)}</span>
              ${item.ver ? `<span class="gi-ver-pill">v${escapeHtml(item.ver)}</span>` : ""}
              ${item.commissions ? `<span class="gi-comm-pill">Commission · ${escapeHtml(item.commissions)}</span>` : ""}
            </div>
            <p class="gi-ach-desc">${escapeHtml(item.desc || "")}</p>
            ${questLinks}
          </div>
          <div class="gi-ach-right">
            <span class="gi-reward-pill">
              <span>${Number(item.reward) || 0}</span>
              <img src="./img/primogem.webp" alt="" width="16" height="16" loading="lazy" decoding="async">
            </span>
            <label class="gi-ach-check-wrap">
              <input type="checkbox" class="gi-ach-checkbox"
                data-ach-action="toggle-single"
                data-cat-id="${escapeHtml(catId)}"
                data-ach-id="${item.id}"
                ${checked ? "checked" : ""}>
              <span class="sr-only">Mark ${escapeHtml(item.name)} completed</span>
            </label>
          </div>
        </div>
      </article>
    `;
  }

  /* ---------- Event Delegation ---------- */

  container.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-ach-action]");
    if (!btn) return;
    const action = btn.dataset.achAction;
    if (action === "toggle-kpi") {
      kpiExpanded = !kpiExpanded;
      const wrap = container.querySelector("#gi-ach-kpi-wrapper");
      const toggleBtn = container.querySelector("#gi-ach-kpi-toggle");
      const summaryEl = container.querySelector("#gi-ach-kpi-summary");
      wrap?.classList.toggle("is-expanded", kpiExpanded);
      toggleBtn?.setAttribute("aria-expanded", String(kpiExpanded));
      const lbl = toggleBtn?.querySelector(".collapse-label");
      if (lbl) lbl.textContent = kpiExpanded ? "Collapse" : "Expand";
      if (summaryEl) {
        summaryEl.textContent = kpiExpanded
          ? "Overall Completion"
          : summaryEl.dataset.collapsedText || "Overall Completion";
      }
      return;
    }
    if (action === "open-cat-picker") {
      openCategoryPickerModal();
      return;
    }
    if (action === "load-more") {
      appendNextBatch();
      return;
    }
    if (action === "select-cat") {
      activeCategoryId = btn.dataset.catId;
      persistFilters();
      updateView({ resetList: true });
    }
  });

  container.addEventListener("change", (e) => {
    const el = e.target;
    const action = el.dataset?.achAction;
    if (action === "toggle-single") {
      const catId = el.dataset.catId;
      const achId = Number(el.dataset.achId);
      const checked = el.checked;
      el.closest(".gi-ach-card")?.classList.toggle("is-done", checked);
      suppressNextStoreRender = true;
      store.setAchievementDone(catId, achId, checked);
      patchProgressAfterToggle(catId);
      return;
    }
    if (action === "toggle-tier") {
      const catId = el.dataset.catId;
      const tierIds = el.dataset.tierIds.split(",").map(Number);
      const tierIdx = Number(el.dataset.tierIndex);
      const checked = el.checked;
      const updates = [];
      if (checked) {
        for (let i = 0; i <= tierIdx; i++) updates.push({ id: tierIds[i], done: true });
      } else {
        for (let i = tierIdx; i < tierIds.length; i++) updates.push({ id: tierIds[i], done: false });
      }
      const card = el.closest(".gi-ach-card");
      if (card) {
        const boxes = [...card.querySelectorAll('input[data-ach-action="toggle-tier"]')];
        const stateByIdx = boxes.map((b, idx) => {
          if (checked && idx <= tierIdx) {
            b.checked = true;
            return true;
          }
          if (!checked && idx >= tierIdx) {
            b.checked = false;
            return false;
          }
          return b.checked;
        });
        card.querySelectorAll(".gi-ach-row[data-tier-row]").forEach((row, idx) => {
          const prevDone = idx === 0 || stateByIdx[idx - 1];
          row.classList.toggle("is-locked", !prevDone);
        });
        card.classList.toggle("is-done", stateByIdx.every(Boolean));
      }
      suppressNextStoreRender = true;
      store.setAchievementTierStates(catId, updates);
      patchProgressAfterToggle(catId);
      return;
    }
    if (action === "toggle-subcheck") {
      suppressNextStoreRender = true;
      store.toggleAchievementChecklistItem(Number(el.dataset.achId), Number(el.dataset.stepIndex), el.checked);
    }
  });

  container.addEventListener("input", (e) => {
    if (e.target.id === "gi-cat-sidebar-search") {
      catSearchQuery = e.target.value;
      catSearchVisible = true;
      const listEl = container.querySelector("#gi-cat-sidebar-list");
      if (listEl) listEl.innerHTML = renderSidebarCategoryListHtml(catSearchQuery);
      return;
    }
    if (e.target.id === "gi-ach-search") {
      searchQuery = e.target.value;
      if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(() => {
        searchDebounceTimer = null;
        updateView({ resetList: true });
      }, 100);
    }
  });

  return { render, onStoreUpdate, getFilterState, setFilterState, resetFilters, getVersions };
}
