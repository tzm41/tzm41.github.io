/**
 * Private "My Travel" Globe & Passport Explorer (Signed-In Users Only)
 * - MapLibre GL JS v5 with native 3D Globe <-> Flat Mercator toggle
 * - Antimeridian-safe spherical geodesic flight arcs + distinct rail, commuter, and ferry layers
 * - Editorial Passport KPIs, year & mode filters, chronological trip log, and ticket detail cards
 */

import { escapeHtml } from "../shared/utils.js";
import { BASEMAP_STYLES, loadMapLibre } from "./maplibre-loader.js";

const EARTH_CIRCUMFERENCE_KM = 40075;

const MODE_META = {
  flight: { label: "Flights", short: "Air", colorLight: "#c43e2f", colorDark: "#f0745f" },
  rail: { label: "HSR & Rail", short: "Rail", colorLight: "#157a54", colorDark: "#34d399" },
  commuter: { label: "Commuter", short: "Metro/Local", colorLight: "#2559a8", colorDark: "#60a5fa" },
  ferry: { label: "Ferries", short: "Ferry", colorLight: "#0891b2", colorDark: "#22d3ee" },
};

/**
 * Compute antimeridian-safe great-circle coordinates (MultiLineString segments)
 * via unit-sphere SLERP so trans-Pacific flights curve smoothly on both Globe and Mercator.
 */
function buildGreatCircleSegments(lon1, lat1, lon2, lat2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const toDeg = (r) => (r * 180) / Math.PI;

  const p1 = toRad(lat1), l1 = toRad(lon1);
  const p2 = toRad(lat2), l2 = toRad(lon2);

  const x1 = Math.cos(p1) * Math.cos(l1), y1 = Math.cos(p1) * Math.sin(l1), z1 = Math.sin(p1);
  const x2 = Math.cos(p2) * Math.cos(l2), y2 = Math.cos(p2) * Math.sin(l2), z2 = Math.sin(p2);

  const dot = Math.max(-1, Math.min(1, x1 * x2 + y1 * y2 + z1 * z2));
  const omega = Math.acos(dot);
  if (omega < 0.0005) {
    return [[[lon1, lat1], [lon2, lat2]]];
  }

  const steps = Math.max(18, Math.min(64, Math.ceil((omega * 180) / Math.PI / 2.8)));
  const sinOmega = Math.sin(omega);
  const pts = [];

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const a = Math.sin((1 - t) * omega) / sinOmega;
    const b = Math.sin(t * omega) / sinOmega;
    const x = a * x1 + b * x2;
    const y = a * y1 + b * y2;
    const z = a * z1 + b * z2;
    const lat = toDeg(Math.atan2(z, Math.hypot(x, y)));
    const lon = toDeg(Math.atan2(y, x));
    pts.push([Math.round(lon * 1000) / 1000, Math.round(lat * 1000) / 1000]);
  }

  // Split cleanly whenever consecutive points cross the ±180° antimeridian
  const segments = [];
  let current = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    if (Math.abs(curr[0] - prev[0]) > 180) {
      // Interpolate latitude at ±180° seam
      const lonA = prev[0];
      const lonB = curr[0] > 0 ? curr[0] - 360 : curr[0] + 360;
      const edgeLon = lonA >= 0 ? 180 : -180;
      const frac = (edgeLon - lonA) / (lonB - lonA);
      const midLat = Math.round((prev[1] + frac * (curr[1] - prev[1])) * 1000) / 1000;
      current.push([edgeLon, midLat]);
      segments.push(current);
      current = [[-edgeLon, midLat], curr];
    } else {
      current.push(curr);
    }
  }
  if (current.length >= 2) segments.push(current);
  return segments;
}

/**
 * Smooth aspect-corrected quadratic Bézier arc for short ground & ferry routes
 * (rail, commuter, ferry) where great-circle geodesics appear almost dead-straight.
 * Uses canonical endpoint ordering so reverse trips & selection highlights overlap cleanly.
 */
function buildCurvedShortArc(lon1, lat1, lon2, lat2, curvature = 0.22) {
  const swap = lon1 > lon2 || (lon1 === lon2 && lat1 > lat2);
  const ax = swap ? lon2 : lon1;
  const ay = swap ? lat2 : lat1;
  const bx = swap ? lon1 : lon2;
  const by = swap ? lat1 : lat2;

  const midLatRad = (((ay + by) / 2) * Math.PI) / 180;
  const cosLat = Math.max(0.2, Math.cos(midLatRad));
  const dx = (bx - ax) * cosLat;
  const dy = by - ay;
  const dist = Math.hypot(dx, dy);
  if (dist < 0.0005) {
    return [[[lon1, lat1], [lon2, lat2]]];
  }

  // Perpendicular normal in local metric plane, converted back to lon/lat
  const nx = -dy / dist;
  const ny = dx / dist;
  const offset = dist * curvature;
  const cx = (ax + bx) / 2 + (nx * offset) / cosLat;
  const cy = (ay + by) / 2 + ny * offset;

  const steps = 24;
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const inv = 1 - t;
    const lon = inv * inv * ax + 2 * inv * t * cx + t * t * bx;
    const lat = inv * inv * ay + 2 * inv * t * cy + t * t * by;
    pts.push([Math.round(lon * 10000) / 10000, Math.round(lat * 10000) / 10000]);
  }
  return [pts];
}

function buildRouteSegments(mode, lon1, lat1, lon2, lat2) {
  if (mode === "ferry") {
    return buildCurvedShortArc(lon1, lat1, lon2, lat2, -0.26);
  }
  if (mode === "rail" || mode === "commuter") {
    return buildCurvedShortArc(lon1, lat1, lon2, lat2, 0.22);
  }
  return buildGreatCircleSegments(lon1, lat1, lon2, lat2);
}

function formatDelay(min) {
  if (min === undefined || min === null) return "";
  if (min <= 5 && min >= -5) return "On time";
  if (min < -5) return `${Math.abs(min)}m early`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h > 0 ? `+${h}h ${m}m` : `+${m}m`;
}

function isPrdCoord(lon, lat) {
  return lon >= 112.2 && lon <= 114.8 && lat >= 22.0 && lat <= 24.0;
}

export function createTravelExplorer(containerEl, { onOpenImport, onJumpPrd }) {
  const mapEl = containerEl.querySelector("#travel-map-canvas");
  const sidebarEl = containerEl.querySelector("#travel-sidebar");
  const kpiEl = containerEl.querySelector("#travel-kpis");
  const yearsEl = containerEl.querySelector("#travel-years");
  const modesEl = containerEl.querySelector("#travel-modes");
  const searchEl = containerEl.querySelector("#travel-search");
  const listEl = containerEl.querySelector("#travel-list");
  const cardEl = containerEl.querySelector("#travel-info-card");
  const projBtn = containerEl.querySelector("#btn-travel-projection");
  const importBtn = containerEl.querySelector("#btn-open-import");

  let map = null;
  let initPromise = null;
  let currentTheme = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
  let appliedMapTheme = null;
  let projection = "globe"; // "globe" | "mercator"

  let allTrips = [];
  let activeYear = "all";
  let activeModes = new Set(["flight", "rail", "commuter", "ferry"]);
  let searchQuery = "";
  let selectedTripId = null;

  function filteredTrips() {
    const q = searchQuery.trim().toLowerCase();
    return allTrips.filter((t) => {
      if (!activeModes.has(t.mode)) return false;
      if (activeYear !== "all" && !t.date.startsWith(activeYear)) return false;
      if (!q) return true;
      const blob = [
        t.number,
        t.carrier,
        t.from_code,
        t.from_name,
        t.to_code,
        t.to_name,
        t.vehicle,
        t.reg,
        t.notes,
        t.date,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return blob.includes(q);
    });
  }

  function buildGeoJson(trips) {
    // Aggregate arcs by undirected route + mode so frequent corridors glow brighter
    const routeMap = new Map();
    const placeMap = new Map();
    const selectedFeatures = [];

    for (const t of trips) {
      if (
        typeof t.from_lon !== "number" ||
        typeof t.from_lat !== "number" ||
        typeof t.to_lon !== "number" ||
        typeof t.to_lat !== "number"
      ) {
        continue;
      }

      const aKey = `${t.from_code || t.from_name}`;
      const bKey = `${t.to_code || t.to_name}`;
      const pair = aKey <= bKey ? `${aKey}::${bKey}` : `${bKey}::${aKey}`;
      const rKey = `${t.mode}:${pair}`;

      if (!routeMap.has(rKey)) {
        routeMap.set(rKey, {
          mode: t.mode,
          from_lon: t.from_lon,
          from_lat: t.from_lat,
          to_lon: t.to_lon,
          to_lat: t.to_lat,
          from_code: t.from_code,
          from_name: t.from_name,
          to_code: t.to_code,
          to_name: t.to_name,
          count: 0,
          latest_id: t.id,
          distance_km: t.distance_km || 0,
        });
      }
      routeMap.get(rKey).count += 1;

      for (const side of [
        { code: aKey, name: t.from_name, country: t.from_country, lon: t.from_lon, lat: t.from_lat },
        { code: bKey, name: t.to_name, country: t.to_country, lon: t.to_lon, lat: t.to_lat },
      ]) {
        const pk = `${t.mode === "flight" ? "air" : "ground"}:${side.code}`;
        if (!placeMap.has(pk)) {
          placeMap.set(pk, { ...side, kind: t.mode === "flight" ? "airport" : "station", visits: 0 });
        }
        placeMap.get(pk).visits += 1;
      }

      if (selectedTripId && t.id === selectedTripId) {
        selectedFeatures.push({
          type: "Feature",
          properties: { id: t.id, mode: t.mode },
          geometry: {
            type: "MultiLineString",
            coordinates: buildRouteSegments(t.mode, t.from_lon, t.from_lat, t.to_lon, t.to_lat),
          },
        });
      }
    }

    const arcFeatures = [];
    for (const r of routeMap.values()) {
      arcFeatures.push({
        type: "Feature",
        properties: {
          mode: r.mode,
          count: r.count,
          latest_id: r.latest_id,
          from_code: r.from_code,
          from_name: r.from_name,
          to_code: r.to_code,
          to_name: r.to_name,
          distance_km: r.distance_km,
        },
        geometry: {
          type: "MultiLineString",
          coordinates: buildRouteSegments(r.mode, r.from_lon, r.from_lat, r.to_lon, r.to_lat),
        },
      });
    }

    const pointFeatures = [];
    for (const p of placeMap.values()) {
      pointFeatures.push({
        type: "Feature",
        properties: {
          code: p.code,
          name: p.name,
          country: p.country,
          kind: p.kind,
          visits: p.visits,
        },
        geometry: { type: "Point", coordinates: [p.lon, p.lat] },
      });
    }

    return {
      arcs: { type: "FeatureCollection", features: arcFeatures },
      points: { type: "FeatureCollection", features: pointFeatures },
      selected: { type: "FeatureCollection", features: selectedFeatures },
    };
  }

  function renderKpis(trips) {
    if (!allTrips.length) {
      kpiEl.innerHTML = `
        <div class="travel-empty-hero">
          <h2 class="sys-name-en">My Travel Passport</h2>
          <p class="travel-empty-copy">Import your Flighty or eTicket CSV exports to render a private 3D globe of every flight, high-speed train, and ferry you've taken.</p>
          <button type="button" class="travel-primary-btn" id="btn-empty-import">+ Import Travel CSV</button>
        </div>
      `;
      kpiEl.querySelector("#btn-empty-import")?.addEventListener("click", () => onOpenImport?.());
      return;
    }

    let totalKm = 0;
    const countries = new Set();
    const hubs = new Map();
    const vehicles = new Map();
    const places = new Set();

    for (const t of trips) {
      totalKm += Number(t.distance_km || 0);
      if (t.from_country) countries.add(t.from_country);
      if (t.to_country) countries.add(t.to_country);
      if (t.from_code) {
        places.add(t.from_code);
        hubs.set(t.from_code, (hubs.get(t.from_code) || 0) + 1);
      }
      if (t.to_code) {
        places.add(t.to_code);
        hubs.set(t.to_code, (hubs.get(t.to_code) || 0) + 1);
      }
      if (t.vehicle) {
        vehicles.set(t.vehicle, (vehicles.get(t.vehicle) || 0) + 1);
      }
    }

    const topHub = [...hubs.entries()].sort((a, b) => b[1] - a[1])[0];
    const topVeh = [...vehicles.entries()].sort((a, b) => b[1] - a[1])[0];
    const earths = (totalKm / EARTH_CIRCUMFERENCE_KM).toFixed(1);

    kpiEl.innerHTML = `
      <div class="sys-title-block">
        <div class="travel-head-row">
          <h2 class="sys-name-en">My Travel</h2>
          <span class="cat-pill">Private</span>
        </div>
        <div class="sys-operator">${earths}&times; around Earth${topHub ? ` · Top hub ${escapeHtml(topHub[0])}` : ""}${topVeh ? ` · ${escapeHtml(topVeh[0])}` : ""}</div>
      </div>
      <div class="sys-kpi-strip">
        <div class="sys-kpi"><strong>${trips.length}</strong><span>Trips</span></div>
        <div class="sys-kpi"><strong>${Math.round(totalKm).toLocaleString()}</strong><span>km</span></div>
        <div class="sys-kpi"><strong>${places.size}</strong><span>Stops</span></div>
        <div class="sys-kpi"><strong>${countries.size}</strong><span>Regions</span></div>
      </div>
    `;
  }

  function renderFilters() {
    const years = [...new Set(allTrips.map((t) => t.date.slice(0, 4)))].sort((a, b) => b.localeCompare(a));
    if (activeYear !== "all" && !years.includes(activeYear)) activeYear = "all";

    yearsEl.innerHTML =
      `<button type="button" class="filter-pill${activeYear === "all" ? " active" : ""}" data-year="all">All</button>` +
      years
        .map(
          (y) => `<button type="button" class="filter-pill${activeYear === y ? " active" : ""}" data-year="${escapeHtml(y)}">${escapeHtml(y)}</button>`
        )
        .join("");

    const isDark = currentTheme === "dark";
    modesEl.innerHTML = Object.entries(MODE_META)
      .map(([id, meta]) => {
        const active = activeModes.has(id);
        const col = isDark ? meta.colorDark : meta.colorLight;
        return `
          <button type="button" class="filter-pill travel-mode-pill${active ? " active" : ""}" data-mode="${escapeHtml(id)}">
            <span class="line-dot" style="background:${escapeHtml(col)}"></span>
            <span>${escapeHtml(meta.label)}</span>
          </button>`;
      })
      .join("");
  }

  function renderList(trips) {
    if (!allTrips.length) {
      listEl.innerHTML = "";
      return;
    }
    if (!trips.length) {
      listEl.innerHTML = `<div class="list-empty">No trips match your filters.</div>`;
      return;
    }

    const isDark = currentTheme === "dark";
    listEl.innerHTML = trips
      .slice(0, 250)
      .map((t) => {
        const meta = MODE_META[t.mode] || MODE_META.rail;
        const col = isDark ? meta.colorDark : meta.colorLight;
        const routeText =
          t.mode === "flight"
            ? `${t.from_code} → ${t.to_code}`
            : `${t.from_name || t.from_code} → ${t.to_name || t.to_code}`;
        const subParts = [t.date, t.number || t.carrier, t.vehicle || ""].filter(Boolean);
        return `
          <button type="button" class="trip-row${selectedTripId === t.id ? " is-active" : ""}" data-trip-id="${escapeHtml(t.id)}">
            <span class="trip-mode-bar" style="background:${escapeHtml(col)}"></span>
            <span class="trip-row-body">
              <span class="trip-row-route">${escapeHtml(routeText)}</span>
              <span class="trip-row-sub">${escapeHtml(subParts.join(" · "))}</span>
            </span>
            <span class="trip-row-dist">${t.distance_km ? `${Math.round(t.distance_km).toLocaleString()} km` : ""}</span>
          </button>`;
      })
      .join("");
  }

  function showTripCard(trip) {
    if (!trip) {
      cardEl.classList.add("hidden");
      cardEl.innerHTML = "";
      return;
    }

    const meta = MODE_META[trip.mode] || MODE_META.rail;
    const col = currentTheme === "dark" ? meta.colorDark : meta.colorLight;
    const delayLabel = formatDelay(trip.dep_delay_min);
    const delayBad = (trip.dep_delay_min || 0) >= 30;
    const inPrd =
      trip.mode !== "flight" &&
      ((typeof trip.from_lon === "number" && isPrdCoord(trip.from_lon, trip.from_lat)) ||
        (typeof trip.to_lon === "number" && isPrdCoord(trip.to_lon, trip.to_lat)));

    const seatStr = [trip.car ? `Car ${trip.car}` : "", trip.seat, trip.seat_pos].filter(Boolean).join(" · ");
    const fareStr =
      trip.price_amount && trip.price_currency
        ? `${trip.price_currency} ${trip.price_amount.toLocaleString()}`
        : trip.points
        ? `${trip.points.toLocaleString()} pts${trip.points_program ? ` (${trip.points_program})` : ""}`
        : "—";

    cardEl.innerHTML = `
      <div class="info-card" style="--card-line-color:${escapeHtml(col)}">
        <div class="info-card-bar"></div>
        <div class="info-card-head">
          <div class="info-card-titles">
            <div class="info-card-badges">
              <span class="code-pill" style="background:${escapeHtml(col)}">${escapeHtml(meta.short)}</span>
              <span class="cat-pill">${escapeHtml(trip.date)}</span>
              ${delayLabel ? `<span class="cat-pill${delayBad ? " cat-pill--hub" : ""}">${escapeHtml(delayLabel)}</span>` : ""}
            </div>
            <h3 class="info-card-title">${escapeHtml(trip.from_code)} &rarr; ${escapeHtml(trip.to_code)}</h3>
            <div class="info-card-zh">${escapeHtml(trip.from_name)} &rarr; ${escapeHtml(trip.to_name)}</div>
          </div>
          <button type="button" class="info-close-btn" aria-label="Close">&times;</button>
        </div>

        <div class="info-kpi-row">
          <div class="info-kpi">
            <span class="info-kpi-label">${trip.mode === "flight" ? "Flight" : "Service"}</span>
            <span class="info-kpi-val">${escapeHtml(trip.number || trip.carrier || "—")}</span>
          </div>
          <div class="info-kpi">
            <span class="info-kpi-label">Distance</span>
            <span class="info-kpi-val">${trip.distance_km ? `${Math.round(trip.distance_km).toLocaleString()} km` : "—"}</span>
          </div>
          <div class="info-kpi">
            <span class="info-kpi-label">${trip.mode === "flight" ? "Aircraft" : "Trainset"}</span>
            <span class="info-kpi-val">${escapeHtml(trip.vehicle || "—")}${trip.reg ? ` · ${escapeHtml(trip.reg)}` : ""}</span>
          </div>
          <div class="info-kpi">
            <span class="info-kpi-label">Seat / Fare</span>
            <span class="info-kpi-val">${escapeHtml(seatStr || fareStr)}</span>
          </div>
        </div>

        ${
          trip.dep_sched || trip.dep_actual
            ? `<div class="trip-times-strip">
                 <span>Dep: <strong>${escapeHtml((trip.dep_actual || trip.dep_sched).slice(11, 16) || "—")}</strong></span>
                 <span>Arr: <strong>${escapeHtml((trip.arr_actual || trip.arr_sched || "").slice(11, 16) || "—")}</strong></span>
                 ${seatStr && fareStr !== "—" ? `<span>${escapeHtml(fareStr)}</span>` : ""}
               </div>`
            : ""
        }

        ${trip.notes ? `<div class="trip-notes-box">${escapeHtml(trip.notes)}</div>` : ""}

        ${
          inPrd
            ? `<div class="info-card-actions">
                 <button type="button" class="info-action-btn" data-jump-prd="1">Explore in PRD Rail Map &rarr;</button>
               </div>`
            : ""
        }
      </div>
    `;

    cardEl.classList.remove("hidden");
    cardEl.querySelector(".info-close-btn")?.addEventListener("click", () => {
      selectedTripId = null;
      showTripCard(null);
      refreshMapData();
      renderList(filteredTrips());
    });
    cardEl.querySelector("[data-jump-prd]")?.addEventListener("click", () => {
      onJumpPrd?.(trip);
    });
  }

  function addTravelLayers() {
    if (!map) return;
    const isDark = currentTheme === "dark";
    const geo = buildGeoJson(filteredTrips());

    if (typeof map.setProjection === "function") {
      try {
        map.setProjection({ type: projection });
      } catch {
        // Fallback silently if style doesn't accept globe
      }
    }

    if (!map.getSource("travel-arcs")) {
      map.addSource("travel-arcs", { type: "geojson", data: geo.arcs });
    }
    if (!map.getSource("travel-points")) {
      map.addSource("travel-points", { type: "geojson", data: geo.points });
    }
    if (!map.getSource("travel-selected")) {
      map.addSource("travel-selected", { type: "geojson", data: geo.selected });
    }

    const addLineLayer = (id, mode, extraPaint = {}) => {
      if (map.getLayer(id)) return;
      const meta = MODE_META[mode];
      const col = isDark ? meta.colorDark : meta.colorLight;
      map.addLayer({
        id,
        type: "line",
        source: "travel-arcs",
        filter: ["==", ["get", "mode"], mode],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": col,
          "line-width": ["interpolate", ["linear"], ["get", "count"], 1, 1.8, 4, 3.2, 10, 4.8],
          "line-opacity": isDark ? 0.8 : 0.78,
          ...extraPaint,
        },
      });
    };

    if (!map.getLayer("travel-flights-glow")) {
      map.addLayer({
        id: "travel-flights-glow",
        type: "line",
        source: "travel-arcs",
        filter: ["==", ["get", "mode"], "flight"],
        paint: {
          "line-color": isDark ? MODE_META.flight.colorDark : MODE_META.flight.colorLight,
          "line-width": ["interpolate", ["linear"], ["get", "count"], 1, 4.5, 6, 8.5],
          "line-opacity": isDark ? 0.22 : 0.14,
          "line-blur": 3,
        },
      });
    }

    addLineLayer("travel-flights", "flight");
    addLineLayer("travel-rail", "rail", {
      "line-width": ["interpolate", ["linear"], ["get", "count"], 1, 2.3, 6, 4.0],
    });
    addLineLayer("travel-commuter", "commuter", {
      "line-width": ["interpolate", ["linear"], ["zoom"], 3, 1.4, 10, 2.8],
    });
    addLineLayer("travel-ferry", "ferry", {
      "line-dasharray": [4, 3],
      "line-width": 2.4,
    });

    if (!map.getLayer("travel-selected-line")) {
      map.addLayer({
        id: "travel-selected-line",
        type: "line",
        source: "travel-selected",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": isDark ? "#fbbf24" : "#181a1f",
          "line-width": 4.2,
          "line-opacity": 1,
        },
      });
    }

    if (!map.getLayer("travel-points-circle")) {
      map.addLayer({
        id: "travel-points-circle",
        type: "circle",
        source: "travel-points",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["get", "visits"], 1, 3.2, 8, 5.5, 25, 8],
          "circle-color": isDark ? "#161b24" : "#ffffff",
          "circle-stroke-color": [
            "case",
            ["==", ["get", "kind"], "airport"],
            isDark ? "#f0745f" : "#c43e2f",
            isDark ? "#34d399" : "#157a54",
          ],
          "circle-stroke-width": 1.9,
        },
      });
    }

    if (!map.getLayer("travel-points-label")) {
      map.addLayer({
        id: "travel-points-label",
        type: "symbol",
        source: "travel-points",
        minzoom: 2.2,
        layout: {
          "text-field": ["get", "code"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 2.2, 9.5, 7, 11.5],
          "text-offset": [0, 1.15],
          "text-anchor": "top",
          "text-optional": true,
        },
        paint: {
          "text-color": isDark ? "#eef0f4" : "#181a1f",
          "text-halo-color": isDark ? "rgba(22, 27, 36, 0.9)" : "rgba(250, 248, 245, 0.9)",
          "text-halo-width": 1.4,
        },
      });
    }
  }

  function refreshMapData() {
    if (!map || !map.isStyleLoaded()) return;
    if (!map.getSource("travel-arcs")) {
      addTravelLayers();
      return;
    }
    const geo = buildGeoJson(filteredTrips());
    map.getSource("travel-arcs").setData(geo.arcs);
    map.getSource("travel-points").setData(geo.points);
    map.getSource("travel-selected").setData(geo.selected);
  }

  function flyToTrip(trip) {
    if (!map || typeof trip.from_lon !== "number" || typeof trip.to_lon !== "number") return;
    // Handle antimeridian cleanly by picking midpoint on the shorter longitude span
    let dLon = trip.to_lon - trip.from_lon;
    if (dLon > 180) dLon -= 360;
    if (dLon < -180) dLon += 360;
    let midLon = trip.from_lon + dLon / 2;
    if (midLon > 180) midLon -= 360;
    if (midLon < -180) midLon += 360;
    const midLat = (trip.from_lat + trip.to_lat) / 2;
    const dist = trip.distance_km || 500;
    const zoom = dist > 8000 ? 2.2 : dist > 3000 ? 3.2 : dist > 800 ? 4.8 : dist > 150 ? 6.8 : 9.8;
    map.easeTo({ center: [midLon, midLat], zoom, duration: 750 });
  }

  function applyMapStyleForTheme() {
    if (!map || appliedMapTheme === currentTheme) return;
    appliedMapTheme = currentTheme;
    map.setStyle(BASEMAP_STYLES[currentTheme], { diff: false });
    map.once("style.load", () => {
      if (!map.getSource("travel-arcs")) addTravelLayers();
    });
  }

  async function ensureInit() {
    if (map) return map;
    if (initPromise) return initPromise;

    initPromise = (async () => {
      const maplibregl = await loadMapLibre();
      map = new maplibregl.Map({
        container: mapEl,
        style: BASEMAP_STYLES[currentTheme],
        center: [-165, 32], // Pacific-centered view showcasing US + Asia + Europe on globe
        zoom: 1.75,
        minZoom: 1.0,
        maxZoom: 15,
        attributionControl: false,
      });

      map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
      map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-left");

      await new Promise((resolve) => map.once("load", resolve));
      appliedMapTheme = currentTheme;
      addTravelLayers();

      const ensureLayers = () => {
        if (map && map.isStyleLoaded() && !map.getSource("travel-arcs")) {
          addTravelLayers();
        }
      };
      map.on("style.load", ensureLayers);
      map.on("styledata", ensureLayers);
      map.on("idle", ensureLayers);

      const hitLayers = ["travel-points-circle", "travel-flights", "travel-rail", "travel-commuter", "travel-ferry"];
      for (const lid of hitLayers) {
        map.on("mouseenter", lid, () => {
          map.getCanvas().style.cursor = "pointer";
        });
        map.on("mouseleave", lid, () => {
          map.getCanvas().style.cursor = "";
        });
      }

      map.on("click", (e) => {
        const active = hitLayers.filter((l) => map.getLayer(l));
        const feats = map.queryRenderedFeatures(e.point, { layers: active });
        if (!feats.length) {
          selectedTripId = null;
          showTripCard(null);
          refreshMapData();
          renderList(filteredTrips());
          return;
        }
        const f = feats[0];
        if (f.properties?.latest_id) {
          const trip = allTrips.find((t) => t.id === f.properties.latest_id);
          if (trip) {
            selectedTripId = trip.id;
            showTripCard(trip);
            refreshMapData();
            renderList(filteredTrips());
          }
        } else if (f.properties?.code) {
          searchEl.value = f.properties.code;
          searchQuery = f.properties.code;
          renderAllUi();
        }
      });

      return map;
    })();
    return initPromise;
  }

  function renderAllUi() {
    const trips = filteredTrips();
    renderKpis(trips);
    renderFilters();
    renderList(trips);
    refreshMapData();
  }

  // Event wiring
  yearsEl.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-year]");
    if (!btn) return;
    activeYear = btn.dataset.year;
    renderAllUi();
  });

  modesEl.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-mode]");
    if (!btn) return;
    const m = btn.dataset.mode;
    if (activeModes.has(m)) {
      if (activeModes.size > 1) activeModes.delete(m);
    } else {
      activeModes.add(m);
    }
    renderAllUi();
  });

  searchEl.addEventListener("input", () => {
    searchQuery = searchEl.value;
    renderAllUi();
  });

  listEl.addEventListener("click", (e) => {
    const btn = e.target.closest(".trip-row[data-trip-id]");
    if (!btn) return;
    const trip = allTrips.find((t) => t.id === btn.dataset.tripId);
    if (!trip) return;
    selectedTripId = trip.id;
    showTripCard(trip);
    renderList(filteredTrips());
    refreshMapData();
    flyToTrip(trip);
    sidebarEl.classList.remove("is-open");
  });

  importBtn.addEventListener("click", () => onOpenImport?.());

  projBtn.addEventListener("click", () => {
    projection = projection === "globe" ? "mercator" : "globe";
    projBtn.textContent = projection === "globe" ? "3D Globe" : "Flat Map";
    if (map && typeof map.setProjection === "function") {
      try {
        map.setProjection({ type: projection });
      } catch {
        // ignore
      }
    }
  });

  return {
    setTrips(nextTrips) {
      allTrips = Array.isArray(nextTrips) ? nextTrips : [];
      if (selectedTripId && !allTrips.some((t) => t.id === selectedTripId)) {
        selectedTripId = null;
        showTripCard(null);
      }
      renderAllUi();
    },
    async show() {
      await ensureInit();
      map.resize();
      if (appliedMapTheme !== currentTheme) {
        applyMapStyleForTheme();
      } else {
        refreshMapData();
      }
    },
    setTheme(theme) {
      const next = theme === "dark" ? "dark" : "light";
      if (next === currentTheme) return;
      currentTheme = next;
      renderFilters();
      if (map && !containerEl.classList.contains("hidden")) {
        applyMapStyleForTheme();
      }
    },
    toggleMobileSheet() {
      sidebarEl.classList.toggle("is-open");
    },
  };
}
