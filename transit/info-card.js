/**
 * Editorial Detail Info Card for selected Line, Station, or Regional Hub
 * Supports bilingual headers, KPI chips, clickable station strips, cross-system hub jumps,
 * and one-click jump to the geographic Pearl River Delta map.
 */

import { escapeHtml } from "../shared/utils.js";

const CATEGORY_LABELS = {
  metro: "Metro",
  express: "Express Metro",
  airport: "Airport Express",
  commuter: "Commuter Rail",
  intercity: "PRD Intercity",
  hsr: "High-Speed Rail",
  conventional: "Conventional Rail",
  tram: "Tram",
  "light-rail": "Light Rail",
  apm: "APM",
};

export function renderLineInfoCard(container, systemData, line, { onSelectStation, onViewRegion, onClose }) {
  const stationMap = new Map(systemData.stations.map((s) => [s.id, s]));
  const lineStations = (line.station_ids || [])
    .map((id) => stationMap.get(id))
    .filter(Boolean);

  const catLabel = CATEGORY_LABELS[line.category] || "Rail";

  container.innerHTML = `
    <div class="info-card" style="--card-line-color:${escapeHtml(line.color)}">
      <div class="info-card-bar"></div>
      <div class="info-card-head">
        <div class="info-card-titles">
          <div class="info-card-badges">
            <span class="code-pill" style="background:${escapeHtml(line.color)}">${escapeHtml(line.code || line.id.toUpperCase())}</span>
            <span class="cat-pill">${escapeHtml(catLabel)}</span>
          </div>
          <h3 class="info-card-title">${escapeHtml(line.name_en)}</h3>
          ${line.name_zh ? `<div class="info-card-zh">${escapeHtml(line.name_zh)}</div>` : ""}
        </div>
        <button type="button" class="info-close-btn" aria-label="Close details">&times;</button>
      </div>

      <div class="info-kpi-row">
        <div class="info-kpi">
          <span class="info-kpi-label">Opened</span>
          <span class="info-kpi-val">${escapeHtml(line.opened || "—")}</span>
        </div>
        <div class="info-kpi">
          <span class="info-kpi-label">Length</span>
          <span class="info-kpi-val">${line.length_km ? `${escapeHtml(line.length_km)} km` : "—"}</span>
        </div>
        <div class="info-kpi">
          <span class="info-kpi-label">Top Speed</span>
          <span class="info-kpi-val">${line.max_speed_kmh ? `${escapeHtml(line.max_speed_kmh)} km/h` : "—"}</span>
        </div>
        <div class="info-kpi">
          <span class="info-kpi-label">Stations</span>
          <span class="info-kpi-val">${escapeHtml(lineStations.length)}</span>
        </div>
      </div>

      ${
        lineStations.length
          ? `<div class="info-section-label">Stations on this line</div>
             <div class="station-pill-list">
               ${lineStations
                 .map(
                   (st) => `
                   <button type="button" class="station-jump-chip${st.transfers?.length ? " is-hub" : ""}" data-jump-station="${escapeHtml(st.id)}">
                     <span${st.name_zh && st.name_zh !== st.name_en ? ' class="chip-en"' : ""}>${escapeHtml(st.name_en)}</span>
                     ${st.name_zh && st.name_zh !== st.name_en ? `<span class="chip-zh">${escapeHtml(st.name_zh)}</span>` : ""}
                   </button>`
                 )
                 .join("")}
             </div>`
          : ""
      }

      <div class="info-card-actions">
        <button type="button" class="info-action-btn" data-action="view-region">
          View in PRD Region Map &rarr;
        </button>
      </div>
    </div>
  `;

  container.classList.remove("hidden");
  container.querySelector(".info-close-btn")?.addEventListener("click", () => onClose?.());
  container.querySelector('[data-action="view-region"]')?.addEventListener("click", () => {
    onViewRegion?.({ center: systemData.geo_center, zoom: systemData.geo_zoom });
  });
  container.querySelectorAll("[data-jump-station]").forEach((btn) => {
    btn.addEventListener("click", () => onSelectStation?.(btn.dataset.jumpStation));
  });
}

export function renderStationInfoCard(
  container,
  systemData,
  station,
  { onSelectLine, onJumpSystem, onViewRegion, onClose }
) {
  const lineMap = new Map(systemData.lines.map((l) => [l.id, l]));
  const servingLines = (station.lines || []).map((id) => lineMap.get(id)).filter(Boolean);
  const transfers = station.transfers || [];

  container.innerHTML = `
    <div class="info-card" style="--card-line-color:${escapeHtml(servingLines[0]?.color || "var(--rail-accent)")}">
      <div class="info-card-bar"></div>
      <div class="info-card-head">
        <div class="info-card-titles">
          <div class="info-card-badges">
            ${station.code ? `<span class="cat-pill">${escapeHtml(station.code)}</span>` : ""}
            ${station.interchange ? `<span class="cat-pill">Interchange</span>` : `<span class="cat-pill">Station</span>`}
            ${transfers.length ? `<span class="cat-pill cat-pill--hub">Cross-System Hub</span>` : ""}
          </div>
          <h3 class="info-card-title">${escapeHtml(station.name_en)}</h3>
          ${station.name_zh && station.name_zh !== station.name_en ? `<div class="info-card-zh">${escapeHtml(station.name_zh)}</div>` : ""}
        </div>
        <button type="button" class="info-close-btn" aria-label="Close details">&times;</button>
      </div>

      ${
        servingLines.length
          ? `<div class="info-section-label">Serving Lines</div>
             <div class="info-line-chips">
               ${servingLines
                 .map(
                   (l) => `
                   <button type="button" class="line-chip-btn" data-jump-line="${escapeHtml(l.id)}">
                     <span class="line-dot" style="background:${escapeHtml(l.color)}"></span>
                     <span>${escapeHtml(l.name_en)}</span>
                   </button>`
                 )
                 .join("")}
             </div>`
          : ""
      }

      ${
        transfers.length
          ? `<div class="info-section-label">Cross-System Rail Connections</div>
             <div class="transfer-links">
               ${transfers
                 .map(
                   (tr) => `
                   <button type="button" class="transfer-jump-btn" data-target-system="${escapeHtml(tr.system)}" data-target-station="${escapeHtml(tr.station_id || "")}">
                     <span class="transfer-jump-label">${escapeHtml(tr.label || tr.system)}</span>
                     <span aria-hidden="true">&rarr;</span>
                   </button>`
                 )
                 .join("")}
             </div>`
          : ""
      }

      <div class="info-card-actions">
        <button type="button" class="info-action-btn" data-action="view-region">
          ${station.geo ? "Locate on PRD Geographic Map" : "View System in PRD Map"} &rarr;
        </button>
      </div>
    </div>
  `;

  container.classList.remove("hidden");
  container.querySelector(".info-close-btn")?.addEventListener("click", () => onClose?.());
  container.querySelector('[data-action="view-region"]')?.addEventListener("click", () => {
    onViewRegion?.({
      center: station.geo || systemData.geo_center,
      zoom: station.geo ? 12.2 : systemData.geo_zoom,
    });
  });
  container.querySelectorAll("[data-jump-line]").forEach((btn) => {
    btn.addEventListener("click", () => onSelectLine?.(btn.dataset.jumpLine));
  });
  container.querySelectorAll(".transfer-jump-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      onJumpSystem?.(btn.dataset.targetSystem, btn.dataset.targetStation || null);
    });
  });
}

export function hideInfoCard(container) {
  container.classList.add("hidden");
  container.innerHTML = "";
}
