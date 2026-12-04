/**
 * Achievements Database View (/genshin/)
 * - Localized EN / Simplified Chinese datasets & UI controls
 * - Uses upstream Paimon.moe achievement IDs and category keys 1:1
 */

import { escapeHtml, safeUrl } from "../shared/utils.js";
import { summarizeAchievements } from "./store.js";
import { getDict } from "./i18n.js";

const NUMBER_FMT = new Intl.NumberFormat();

const COMMISSION_KEYS = ["", "commissions", "mondstadt", "liyue", "inazuma", "sumeru", "fontaine", "natlan", "snezhnaya"];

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

export function createAchievementsController({ container, store, getAchievements }) {
  let activeCategoryId = "0";
  let searchQuery = "";
  let versionFilter = "";
  let commissionFilter = "";
  let statusFilter = "all";
  let sortIncompleteFirst = false;
  let cachedVersions = null;

  function filterCategoryItems(catId, cat, checkMap) {
    const query = searchQuery.trim().toLowerCase();
    const matched = [];

    for (const item of cat.achievements || []) {
      if (Array.isArray(item)) {
        const tierDone = item.every((sub) => isChecked(checkMap, catId, sub.id));
        const anyMatch = item.some((sub) =>
          entryMatchesFilters(sub, {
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
          entryMatchesFilters(item, {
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

  function render() {
    const t = getDict(store.getLocale());
    const achData = getAchievements();
    if (!achData) {
      container.innerHTML = `<div class="gi-loading-note">${escapeHtml(t.loadingAchievements)}</div>`;
      return;
    }
    if (!cachedVersions) {
      cachedVersions = extractUniqueVersions(achData);
    }

    const checkMap = store.getAchievementsMap();
    const checklistMap = store.getAchievementChecklistMap();
    const summary = summarizeAchievements(achData, checkMap);
    const pct = summary.total > 0 ? ((summary.finished / summary.total) * 100).toFixed(1) : "0.0";
    const hasActiveFilter = Boolean(searchQuery.trim() || versionFilter || commissionFilter || statusFilter !== "all");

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

    const activeCatMeta = summary.categories.find((c) => c.id === activeCategoryId);
    const visibleItems = matchCounts.get(activeCategoryId) || [];

    container.innerHTML = `
      <section class="gi-ach-header">
        <div class="gi-ach-progress-row">
          <div>
            <div class="gi-kpi-label">${escapeHtml(t.achOverall)}</div>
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

      <section class="gi-ach-filters" aria-label="${escapeHtml(t.tabAchievements)}">
        <input type="search" id="gi-ach-search" class="gi-input gi-ach-search" placeholder="${escapeHtml(t.achSearchPlaceholder)}" value="${escapeHtml(searchQuery)}">
        <select id="gi-ach-ver" class="gi-input gi-select-sm" aria-label="${escapeHtml(t.achAllVersions)}">
          <option value="">${escapeHtml(t.achAllVersions)}</option>
          ${cachedVersions.map((v) => `<option value="${escapeHtml(v)}" ${v === versionFilter ? "selected" : ""}>v${escapeHtml(v)}</option>`).join("")}
        </select>
        <select id="gi-ach-comm" class="gi-input gi-select-sm" aria-label="${escapeHtml(t.commissions[""])}">
          ${COMMISSION_KEYS.map((key) => `<option value="${escapeHtml(key)}" ${key === commissionFilter ? "selected" : ""}>${escapeHtml(t.commissions[key] || key)}</option>`).join("")}
        </select>
        <select id="gi-ach-status" class="gi-input gi-select-sm" aria-label="${escapeHtml(t.achAllStatus)}">
          <option value="all" ${statusFilter === "all" ? "selected" : ""}>${escapeHtml(t.achAllStatus)}</option>
          <option value="incomplete" ${statusFilter === "incomplete" ? "selected" : ""}>${escapeHtml(t.achIncomplete)}</option>
          <option value="completed" ${statusFilter === "completed" ? "selected" : ""}>${escapeHtml(t.achCompleted)}</option>
        </select>
        <label class="gi-check-inline gi-sort-toggle">
          <input type="checkbox" id="gi-ach-sort" ${sortIncompleteFirst ? "checked" : ""}>
          <span>${escapeHtml(t.achIncompleteFirst)}</span>
        </label>
        ${
          hasActiveFilter
            ? `<button type="button" class="gi-btn gi-btn-sm" data-ach-action="clear-filters">${escapeHtml(t.btnReset)}</button>`
            : ""
        }
      </section>

      <div class="gi-ach-layout">
        <aside class="gi-ach-sidebar" aria-label="${escapeHtml(t.tabAchievements)}">
          ${summary.categories
            .map((cat) => {
              const matchedCount = matchCounts.get(cat.id)?.length || 0;
              if (hasActiveFilter && matchedCount === 0) return "";
              const isDone = cat.total > 0 && cat.finished === cat.total;
              const isActive = cat.id === activeCategoryId;
              return `
                <button type="button" class="gi-cat-btn ${isActive ? "active" : ""} ${isDone ? "is-complete" : ""}" data-ach-action="select-cat" data-cat-id="${escapeHtml(cat.id)}">
                  <span class="gi-cat-name">${escapeHtml(cat.name)}</span>
                  <span class="gi-cat-counts">
                    ${hasActiveFilter ? `<span class="gi-cat-hit">${escapeHtml(t.achHits(matchedCount))}</span>` : ""}
                    <span class="gi-mono">${cat.finished}/${cat.total}</span>
                  </span>
                </button>`;
            })
            .join("")}
        </aside>

        <section class="gi-ach-main" aria-label="${escapeHtml(t.tabAchievements)}">
          ${
            activeCatMeta
              ? `<header class="gi-ach-cat-head">
                   <div>
                     <h2>${escapeHtml(activeCatMeta.name)}</h2>
                     <p class="gi-muted-note">
                       ${escapeHtml(
                         t.achCatMeta(
                           activeCatMeta.finished,
                           activeCatMeta.total,
                           NUMBER_FMT.format(activeCatMeta.obtainedPrimos),
                           NUMBER_FMT.format(activeCatMeta.totalPrimos)
                         )
                       )}
                     </p>
                   </div>
                 </header>`
              : ""
          }
          <div class="gi-ach-list">
            ${
              visibleItems.length === 0
                ? `<div class="gi-empty-callout"><p>${escapeHtml(t.achNoMatch)}</p></div>`
                : visibleItems
                    .map((entry) => renderAchievementEntry(entry, activeCategoryId, checkMap, checklistMap, t))
                    .join("")
            }
          </div>
        </section>
      </div>
    `;
  }

  function renderCommissionBadge(commKey, t) {
    if (!commKey) return "";
    const regionLabel = t.regions[String(commKey).toLowerCase()] || commKey;
    return `<span class="gi-comm-pill">${escapeHtml(t.achCommissionTag(regionLabel))}</span>`;
  }

  function renderAchievementEntry(entry, catId, checkMap, checklistMap, t) {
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
                      ${renderCommissionBadge(sub.commissions, t)}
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
                      <span class="sr-only">${escapeHtml(sub.name)}</span>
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
               <strong>${escapeHtml(t.achQuestLabel)}</strong>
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
              ${renderCommissionBadge(item.commissions, t)}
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
              <span class="sr-only">${escapeHtml(item.name)}</span>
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
    if (action === "select-cat") {
      activeCategoryId = btn.dataset.catId;
      render();
      return;
    }
    if (action === "clear-filters") {
      searchQuery = "";
      versionFilter = "";
      commissionFilter = "";
      statusFilter = "all";
      render();
    }
  });

  container.addEventListener("change", (e) => {
    const el = e.target;
    if (el.id === "gi-ach-ver") {
      versionFilter = el.value;
      render();
      return;
    }
    if (el.id === "gi-ach-comm") {
      commissionFilter = el.value;
      render();
      return;
    }
    if (el.id === "gi-ach-status") {
      statusFilter = el.value;
      render();
      return;
    }
    if (el.id === "gi-ach-sort") {
      sortIncompleteFirst = el.checked;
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
