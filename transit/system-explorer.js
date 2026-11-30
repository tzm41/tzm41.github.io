/**
 * System Explorer Sidebar Controller
 * Searchable & filterable Lines and Stations list synced bidirectionally with the schematic SVG.
 */

import { escapeHtml } from "../shared/utils.js";

export function createSystemExplorer(sidebarEl, { onSelectLine, onSelectStation }) {
  let systemData = null;
  let activeTab = "lines"; // "lines" | "stations"
  let searchQuery = "";
  let stationFilter = "all"; // "all" | "interchange" | "hub"
  let selectedLineId = null;
  let selectedStationId = null;

  const summaryEl = sidebarEl.querySelector("#sys-summary");
  const tabBarEl = sidebarEl.querySelector("#sys-list-tabs");
  const searchInput = sidebarEl.querySelector("#sys-search");
  const filterRowEl = sidebarEl.querySelector("#sys-station-filters");
  const listEl = sidebarEl.querySelector("#sys-list-body");
  const attribEl = sidebarEl.querySelector("#sys-attribution");

  function renderSummary() {
    if (!systemData) return;
    const s = systemData.stats;
    summaryEl.innerHTML = `
      <div class="sys-title-block">
        <h2 class="sys-name-en">${escapeHtml(systemData.name_en)}</h2>
        <div class="sys-name-zh">${escapeHtml(systemData.name_zh)}</div>
        <div class="sys-operator">${escapeHtml(systemData.operator)}</div>
      </div>
      <div class="sys-kpi-strip">
        <div class="sys-kpi"><strong>${escapeHtml(s.lines)}</strong><span>Lines</span></div>
        <div class="sys-kpi"><strong>${escapeHtml(s.stations)}</strong><span>Stations</span></div>
        <div class="sys-kpi"><strong>${escapeHtml(s.length_km)}</strong><span>km</span></div>
        <div class="sys-kpi"><strong>${escapeHtml(s.opened)}</strong><span>Opened</span></div>
      </div>
    `;
    if (attribEl) {
      attribEl.textContent = systemData.attribution || "";
    }
  }

  function renderList() {
    if (!systemData) return;
    const q = searchQuery.trim().toLowerCase();
    filterRowEl.classList.toggle("hidden", activeTab !== "stations");

    if (activeTab === "lines") {
      const items = systemData.lines.filter((l) => {
        if (!q) return true;
        return (
          l.name_en.toLowerCase().includes(q) ||
          (l.name_zh || "").toLowerCase().includes(q) ||
          (l.code || "").toLowerCase().includes(q)
        );
      });

      if (!items.length) {
        listEl.innerHTML = `<div class="list-empty">No matching lines.</div>`;
        return;
      }

      listEl.innerHTML = items
        .map(
          (l) => `
          <button type="button" class="line-row${selectedLineId === l.id ? " is-active" : ""}" data-line-id="${escapeHtml(l.id)}">
            <span class="line-badge-swatch" style="background:${escapeHtml(l.color)}">${escapeHtml(l.code || l.id.toUpperCase())}</span>
            <span class="line-row-text">
              <span class="line-row-en">${escapeHtml(l.name_en)}</span>
              <span class="line-row-sub">${escapeHtml(l.name_zh || "")} · ${escapeHtml(l.station_count)} stns${l.max_speed_kmh ? ` · ${escapeHtml(l.max_speed_kmh)} km/h` : ""}</span>
            </span>
          </button>`
        )
        .join("");
      return;
    }

    // Stations tab: search always scans all stations in the system; line scoping applies only when browsing without a query
    const lineMap = new Map(systemData.lines.map((l) => [l.id, l]));
    const items = systemData.stations.filter((st) => {
      if (stationFilter === "interchange" && !st.interchange) return false;
      if (stationFilter === "hub" && !(st.transfers && st.transfers.length)) return false;
      if (!q && selectedLineId && !(st.lines || []).includes(selectedLineId)) return false;
      if (!q) return true;
      return (
        (st.name_en || "").toLowerCase().includes(q) ||
        (st.name_zh || "").toLowerCase().includes(q) ||
        (st.code || "").toLowerCase().includes(q)
      );
    });

    if (!items.length) {
      listEl.innerHTML = `<div class="list-empty">No matching stations.</div>`;
      return;
    }

    const capped = items.slice(0, 180);
    const overflowNote =
      items.length > capped.length
        ? `<div class="list-overflow-note">Showing ${capped.length} of ${items.length} stations — refine search to narrow.</div>`
        : "";

    listEl.innerHTML =
      capped
        .map((st) => {
          const dots = (st.lines || [])
            .slice(0, 5)
            .map((lid) => {
              const col = lineMap.get(lid)?.color || "#888";
              return `<span class="mini-dot" style="background:${escapeHtml(col)}" title="${escapeHtml(lineMap.get(lid)?.name_en || lid)}"></span>`;
            })
            .join("");
          const hasHub = Boolean(st.transfers?.length);
          return `
            <button type="button" class="station-row${selectedStationId === st.id ? " is-active" : ""}" data-station-id="${escapeHtml(st.id)}">
              <span class="station-row-text">
                <span class="station-row-en"><span class="station-row-name">${escapeHtml(st.name_en)}</span>${hasHub ? '<span class="hub-tag">HUB</span>' : ""}</span>
                ${st.name_zh && st.name_zh !== st.name_en ? `<span class="station-row-zh">${escapeHtml(st.name_zh)}</span>` : ""}
              </span>
              <span class="station-row-dots">${dots}</span>
            </button>`;
        })
        .join("") + overflowNote;
  }

  tabBarEl.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-list-tab]");
    if (!btn) return;
    activeTab = btn.dataset.listTab;
    tabBarEl.querySelectorAll("[data-list-tab]").forEach((b) => {
      b.classList.toggle("active", b.dataset.listTab === activeTab);
    });
    renderList();
  });

  searchInput.addEventListener("input", () => {
    searchQuery = searchInput.value;
    renderList();
  });

  filterRowEl.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-st-filter]");
    if (!btn) return;
    stationFilter = btn.dataset.stFilter;
    filterRowEl.querySelectorAll("[data-st-filter]").forEach((b) => {
      b.classList.toggle("active", b.dataset.stFilter === stationFilter);
    });
    renderList();
  });

  listEl.addEventListener("click", (e) => {
    const lineBtn = e.target.closest(".line-row[data-line-id]");
    if (lineBtn) {
      onSelectLine?.(lineBtn.dataset.lineId);
      return;
    }
    const stBtn = e.target.closest(".station-row[data-station-id]");
    if (stBtn) {
      onSelectStation?.(stBtn.dataset.stationId);
    }
  });

  return {
    setSystem(data) {
      systemData = data;
      selectedLineId = null;
      selectedStationId = null;
      searchQuery = "";
      searchInput.value = "";
      renderSummary();
      renderList();
    },
    setSelection({ lineId = null, stationId = null } = {}) {
      selectedLineId = lineId;
      selectedStationId = stationId;
      renderList();
    },
  };
}
