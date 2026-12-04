/**
 * Achievements Database View (/genshin/)
 * - Website UI stays in English; achievement categories, titles, descriptions,
 *   quest labels & sub-checklists follow the active EN / 中文 dataset
 * - Uses upstream Paimon.moe achievement IDs and category keys 1:1
 */

import { escapeHtml, safeUrl } from "../shared/utils.js";
import { summarizeAchievements } from "./store.js";

const NUMBER_FMT = new Intl.NumberFormat();

const COMMISSION_OPTIONS = [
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

function extractUniqueVersions(achievementsData) {
  const set = new Set();
  for (const cat of Object.values(achievementsData || {})) {
    for (const item of cat.achievements || []) {
      const entries = Array.isArray(item) ? item : [item];
      for (const e of entries) {
        if (e.ver) set.add(String(e.ver));
      }
    }
  }
  return [...set].sort((a, b) => {
    const [am, an] = a.split(".").map(Number);
    const [bm, bn] = b.split(".").map(Number);
    return bm - am || bn - an;
  });
}

function isChecked(checkMap, catId, achId) {
  const cat = checkMap?.[catId];
  return Boolean(cat && (cat[achId] === true || cat[String(achId)] === true));
}

function entryMatchesFilters(entry, { query, version, commission, status, checked }) {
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
    const hay = `${entry.name || ""} ${entry.desc || ""}`.toLowerCase();
    if (!hay.includes(query)) return false;
  }
  return true;
}

const ACH_FILTER_STORAGE_KEY = "genshin-ach-filters-v1";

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

export function createAchievementsController({ container, store, getAchievements, openModal, closeModal }) {
  const saved = loadSavedFilters();
  let activeCategoryId = typeof saved.activeCategoryId === "string" && saved.activeCategoryId ? saved.activeCategoryId : "0";
  let searchQuery = "";
  let catSearchQuery = "";
  let catSearchVisible = false;
  let versionFilter = typeof saved.version === "string" ? saved.version : "";
  let commissionFilter = typeof saved.commission === "string" ? saved.commission : "";
  let statusFilter = ["all", "incomplete", "completed"].includes(saved.status) ? saved.status : "all";
  let sortIncompleteFirst = Boolean(saved.sortIncompleteFirst);
  let cachedVersions = null;
  let lastRenderCategories = [];
  let lastRenderMatchCounts = new Map();
  let lastRenderHasActiveFilter = false;

  function getActiveCommissionFilter() {
    return store.getShowTypesFilter() ? commissionFilter : "";
  }

  function persistFilters() {
    saveFilters({
      activeCategoryId,
      version: versionFilter,
      commission: commissionFilter,
      status: statusFilter,
      sortIncompleteFirst,
    });
  }

  function filterCategoryItems(catId, cat, checkMap) {
    const query = searchQuery.trim().toLowerCase();
    const activeCommission = getActiveCommissionFilter();
    const matched = [];

    for (const item of cat.achievements || []) {
      if (Array.isArray(item)) {
        const tierDone = item.every((sub) => isChecked(checkMap, catId, sub.id));
        const anyMatch = item.some((sub) =>
          entryMatchesFilters(sub, {
            query,
            version: versionFilter,
            commission: activeCommission,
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
          entryMatchesFilters(item, {
            query,
            version: versionFilter,
            commission: activeCommission,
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

  function bindDesktopSidebarScrollReveal() {
    const sidebar = container.querySelector(".gi-ach-sidebar");
    const searchWrap = container.querySelector(".gi-cat-sidebar-search-wrap");
    const searchInput = container.querySelector("#gi-cat-sidebar-search");
    if (!sidebar || !searchWrap) return;

    let lastScrollTop = sidebar.scrollTop;

    const setVisible = (show) => {
      catSearchVisible = show;
      searchWrap.classList.toggle("is-visible", show);
    };

    sidebar.addEventListener(
      "wheel",
      (e) => {
        if (e.deltaY < 0) {
          setVisible(true);
        } else if (e.deltaY > 0 && !catSearchQuery && document.activeElement !== searchInput) {
          setVisible(false);
        }
      },
      { passive: true }
    );

    sidebar.addEventListener(
      "scroll",
      () => {
        const cur = sidebar.scrollTop;
        if (cur < lastScrollTop - 2) {
          setVisible(true);
        } else if (cur > lastScrollTop + 8 && !catSearchQuery && document.activeElement !== searchInput) {
          setVisible(false);
        }
        lastScrollTop = cur;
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
          <input type="search" id="gi-cat-modal-search" class="gi-input gi-cat-modal-search" placeholder="Search..." aria-label="Filter categories">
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
          render();
        });
      },
    });
  }

  function render() {
    const achData = getAchievements();
    if (!achData) {
      container.innerHTML = `<div class="gi-loading-note">Loading achievement database…</div>`;
      return;
    }
    if (!cachedVersions) {
      cachedVersions = extractUniqueVersions(achData);
    }

    const showTypes = store.getShowTypesFilter();
    const activeCommission = getActiveCommissionFilter();
    const checkMap = store.getAchievementsMap();
    const checklistMap = store.getAchievementChecklistMap();
    const summary = summarizeAchievements(achData, checkMap);
    const pct = summary.total > 0 ? ((summary.finished / summary.total) * 100).toFixed(1) : "0.0";
    const hasActiveFilter = Boolean(searchQuery.trim() || versionFilter || activeCommission || statusFilter !== "all");

    const matchCounts = new Map();
    let firstMatchingCat = null;
    for (const cat of summary.categories) {
      const items = filterCategoryItems(cat.id, achData[cat.id], checkMap);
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
    const visibleItems = matchCounts.get(activeCategoryId) || [];
    const matchingCatTotal = hasActiveFilter
      ? summary.categories.filter((c) => (matchCounts.get(c.id)?.length || 0) > 0).length
      : summary.categories.length;

    const prevSidebarScroll = container.querySelector(".gi-ach-sidebar")?.scrollTop || 0;
    const isCatSearchShown = catSearchVisible || Boolean(catSearchQuery);

    container.innerHTML = `
      <section class="gi-ach-header">
        <div class="gi-ach-progress-row">
          <div>
            <div class="gi-kpi-label">Overall Completion</div>
            <div class="gi-ach-big-stat">
              <strong>${NUMBER_FMT.format(summary.finished)}</strong>
              <span class="gi-pity-cap">/ ${NUMBER_FMT.format(summary.total)} (${pct}%)</span>
            </div>
          </div>
          <div class="gi-ach-primo-stat">
            <img src="./img/primogem.webp" alt="" width="20" height="20">
            <span><strong>${NUMBER_FMT.format(summary.obtainedPrimos)}</strong> / ${NUMBER_FMT.format(summary.totalPrimos)}</span>
          </div>
        </div>
        <div class="gi-progress-track">
          <div class="gi-progress-fill is-ach" style="width:${pct}%"></div>
        </div>
      </section>

      <section class="gi-ach-filters" aria-label="Filter achievements">
        <input type="search" id="gi-ach-search" class="gi-input gi-ach-search" placeholder="Search..." aria-label="Search achievements" value="${escapeHtml(searchQuery)}">
        <select id="gi-ach-ver" class="gi-input gi-select-sm" aria-label="Filter by patch version">
          <option value="">All Versions</option>
          ${cachedVersions.map((v) => `<option value="${escapeHtml(v)}" ${v === versionFilter ? "selected" : ""}>v${escapeHtml(v)}</option>`).join("")}
        </select>
        ${
          showTypes
            ? `<select id="gi-ach-comm" class="gi-input gi-select-sm" aria-label="Filter by commission type">
                 ${COMMISSION_OPTIONS.map((o) => `<option value="${escapeHtml(o.value)}" ${o.value === commissionFilter ? "selected" : ""}>${escapeHtml(o.label)}</option>`).join("")}
               </select>`
            : ""
        }
        <select id="gi-ach-status" class="gi-input gi-select-sm" aria-label="Filter by completion status">
          <option value="all" ${statusFilter === "all" ? "selected" : ""}>All Status</option>
          <option value="incomplete" ${statusFilter === "incomplete" ? "selected" : ""}>Incomplete</option>
          <option value="completed" ${statusFilter === "completed" ? "selected" : ""}>Completed</option>
        </select>
        <label class="gi-check-inline gi-sort-toggle">
          <input type="checkbox" id="gi-ach-sort" ${sortIncompleteFirst ? "checked" : ""}>
          <span>Incomplete first</span>
        </label>
        ${
          hasActiveFilter
            ? `<button type="button" class="gi-btn gi-btn-sm" data-ach-action="clear-filters">Reset</button>`
            : ""
        }
      </section>

      <div class="gi-ach-layout">
        <button type="button" class="gi-cat-mobile-trigger" data-ach-action="open-cat-picker" aria-haspopup="dialog">
          <span class="gi-cat-mobile-main">
            <span class="gi-cat-mobile-kicker">Category (${matchingCatTotal})</span>
            <span class="gi-cat-mobile-name">${escapeHtml(activeCatMeta?.name || "All Categories")}</span>
          </span>
          <span class="gi-cat-mobile-right">
            ${activeCatMeta ? `<span class="gi-mono">${activeCatMeta.finished}/${activeCatMeta.total}</span>` : ""}
            <span class="gi-cat-mobile-caret" aria-hidden="true">&#9662;</span>
          </span>
        </button>

        <aside class="gi-ach-sidebar" aria-label="Achievement categories">
          <div class="gi-cat-sidebar-search-wrap ${isCatSearchShown ? "is-visible" : ""}">
            <input type="search" id="gi-cat-sidebar-search" class="gi-input gi-cat-sidebar-search" placeholder="Search..." aria-label="Filter categories" value="${escapeHtml(catSearchQuery)}">
          </div>
          <div id="gi-cat-sidebar-list" class="gi-cat-sidebar-list">
            ${renderSidebarCategoryListHtml(catSearchQuery)}
          </div>
        </aside>

        <section class="gi-ach-main" aria-label="Achievement items">
          ${
            activeCatMeta
              ? `<header class="gi-ach-cat-head">
                   <div>
                     <h2>${escapeHtml(activeCatMeta.name)}</h2>
                     <p class="gi-muted-note">
                       ${activeCatMeta.finished} / ${activeCatMeta.total} completed &middot;
                       ${NUMBER_FMT.format(activeCatMeta.obtainedPrimos)} / ${NUMBER_FMT.format(activeCatMeta.totalPrimos)} primogems
                     </p>
                   </div>
                 </header>`
              : ""
          }
          <div class="gi-ach-list">
            ${
              visibleItems.length === 0
                ? `<div class="gi-empty-callout"><p>No achievements match the active filter criteria.</p></div>`
                : visibleItems.map((entry) => renderAchievementEntry(entry, activeCategoryId, checkMap, checklistMap)).join("")
            }
          </div>
        </section>
      </div>
    `;

    const sidebarEl = container.querySelector(".gi-ach-sidebar");
    if (sidebarEl && prevSidebarScroll > 0) {
      sidebarEl.scrollTop = prevSidebarScroll;
    }
    bindDesktopSidebarScrollReveal();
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
                <div class="gi-ach-row ${idx > 0 ? "is-subtier" : ""} ${!prevChecked ? "is-locked" : ""}">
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
                      <img src="./img/primogem.webp" alt="" width="16" height="16" loading="lazy">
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
              <img src="./img/primogem.webp" alt="" width="16" height="16" loading="lazy">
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
    if (action === "open-cat-picker") {
      openCategoryPickerModal();
      return;
    }
    if (action === "select-cat") {
      activeCategoryId = btn.dataset.catId;
      persistFilters();
      render();
      return;
    }
    if (action === "clear-filters") {
      searchQuery = "";
      versionFilter = "";
      commissionFilter = "";
      statusFilter = "all";
      persistFilters();
      render();
    }
  });

  container.addEventListener("change", (e) => {
    const el = e.target;
    if (el.id === "gi-ach-ver") {
      versionFilter = el.value;
      persistFilters();
      render();
      return;
    }
    if (el.id === "gi-ach-comm") {
      commissionFilter = el.value;
      persistFilters();
      render();
      return;
    }
    if (el.id === "gi-ach-status") {
      statusFilter = el.value;
      persistFilters();
      render();
      return;
    }
    if (el.id === "gi-ach-sort") {
      sortIncompleteFirst = el.checked;
      persistFilters();
      render();
      return;
    }

    const action = el.dataset?.achAction;
    if (action === "toggle-single") {
      store.setAchievementDone(el.dataset.catId, Number(el.dataset.achId), el.checked);
      return;
    }
    if (action === "toggle-tier") {
      const catId = el.dataset.catId;
      const tierIds = el.dataset.tierIds.split(",").map(Number);
      const tierIdx = Number(el.dataset.tierIndex);
      const updates = [];
      if (el.checked) {
        for (let i = 0; i <= tierIdx; i++) updates.push({ id: tierIds[i], done: true });
      } else {
        for (let i = tierIdx; i < tierIds.length; i++) updates.push({ id: tierIds[i], done: false });
      }
      store.setAchievementTierStates(catId, updates);
      return;
    }
    if (action === "toggle-subcheck") {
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
      const pos = e.target.selectionStart;
      render();
      const input = container.querySelector("#gi-ach-search");
      if (input) {
        input.focus();
        input.setSelectionRange(pos, pos);
      }
    }
  });

  return { render };
}
