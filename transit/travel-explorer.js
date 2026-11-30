/**
 * Private "My Travel" Globe & Passport Explorer (Signed-In Users Only)
 * - MapLibre GL JS v5 with native 3D Globe <-> Flat Mercator toggle
 * - Antimeridian-safe spherical geodesic flight arcs + distinct rail, commuter, and ferry layers
 * - Editorial Passport KPIs, year & mode filters, chronological trip log, and ticket detail cards
 */

import { escapeHtml } from "../shared/utils.js";
import { BASEMAP_STYLES, loadMapLibre } from "./maplibre-loader.js";
import { detectPreferredCenter, renderTravelShareCanvas } from "./travel-share.js";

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
function buildGreatCircleSegments(lon1, lat1, lon2, lat2, curvature = 0) {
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

  // Directed great-circle plane normal N = normalize(u1 × u2).
  // Reversing endpoints (B → A) negates N, bending reverse routes to the opposite side.
  const nx = y1 * z2 - z1 * y2;
  const ny = z1 * x2 - x1 * z2;
  const nz = x1 * y2 - y1 * x2;
  const nLen = Math.hypot(nx, ny, nz);
  const ux = nLen > 1e-6 ? nx / nLen : 0;
  const uy = nLen > 1e-6 ? ny / nLen : 0;
  const uz = nLen > 1e-6 ? nz / nLen : 0;
  const bendRad = nLen > 1e-6 && curvature !== 0
    ? Math.sign(curvature) * Math.min(0.32, omega * Math.abs(curvature))
    : 0;

  const steps = Math.max(22, Math.min(68, Math.ceil((omega * 180) / Math.PI / 2.6)));
  const sinOmega = Math.sin(omega);
  const pts = [];

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const a = Math.sin((1 - t) * omega) / sinOmega;
    const b = Math.sin(t * omega) / sinOmega;
    let x = a * x1 + b * x2;
    let y = a * y1 + b * y2;
    let z = a * z1 + b * z2;
    if (bendRad !== 0) {
      const bow = Math.sin(Math.PI * t) * bendRad;
      x += bow * ux;
      y += bow * uy;
      z += bow * uz;
      const mag = Math.hypot(x, y, z) || 1;
      x /= mag;
      y /= mag;
      z /= mag;
    }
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
 * Uses directed endpoints (A → B) so reverse direction (B → A) bends to the opposite side.
 */
function buildCurvedShortArc(lon1, lat1, lon2, lat2, curvature = 0.16) {
  const midLatRad = (((lat1 + lat2) / 2) * Math.PI) / 180;
  const cosLat = Math.max(0.2, Math.cos(midLatRad));
  const dx = (lon2 - lon1) * cosLat;
  const dy = lat2 - lat1;
  const dist = Math.hypot(dx, dy);
  if (dist < 0.0005) {
    return [[[lon1, lat1], [lon2, lat2]]];
  }

  // Directed left-hand perpendicular normal in local metric plane
  const nx = -dy / dist;
  const ny = dx / dist;
  const offset = dist * curvature;
  const cx = (lon1 + lon2) / 2 + (nx * offset) / cosLat;
  const cy = (lat1 + lat2) / 2 + ny * offset;

  const steps = 24;
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const inv = 1 - t;
    const lon = inv * inv * lon1 + 2 * inv * t * cx + t * t * lon2;
    const lat = inv * inv * lat1 + 2 * inv * t * cy + t * t * lat2;
    pts.push([Math.round(lon * 10000) / 10000, Math.round(lat * 10000) / 10000]);
  }
  return [pts];
}

/**
 * Compute progressive curvature for the k-th (0-indexed) trip on a directed route:
 * - Reverse directions automatically bend to opposite sides via directed normals.
 * - Multiples of the same directed route gradually increase curvature with a soft asymptotic cap.
 */
function computeRouteCurvature(mode, repeatIndex, { hasReverse = false, dirTotal = 1 } = {}) {
  const k = Math.max(0, repeatIndex);
  if (mode === "ferry") {
    return 0.22 + (0.095 * k) / (1 + 0.12 * k);
  }
  if (mode === "rail" || mode === "commuter") {
    return 0.16 + (0.085 * k) / (1 + 0.12 * k);
  }
  // Flights: pure great-circle when unique one-way; fan gently when round-trip or repeated
  if (!hasReverse && dirTotal <= 1) return 0;
  return 0.045 + (0.05 * k) / (1 + 0.14 * k);
}

function buildRouteSegments(mode, lon1, lat1, lon2, lat2, curvature = 0) {
  if (mode === "ferry" || mode === "rail" || mode === "commuter") {
    return buildCurvedShortArc(lon1, lat1, lon2, lat2, curvature);
  }
  return buildGreatCircleSegments(lon1, lat1, lon2, lat2, curvature);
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

const regionDisplayNames =
  typeof Intl !== "undefined" && typeof Intl.DisplayNames === "function"
    ? new Intl.DisplayNames(["en"], { type: "region" })
    : null;

function countryCodeToFlag(code) {
  const cc = String(code || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) return "🌐";
  return String.fromCodePoint(0x1f1e6 + cc.charCodeAt(0) - 65, 0x1f1e6 + cc.charCodeAt(1) - 65);
}

function countryCodeToName(code) {
  const cc = String(code || "").trim().toUpperCase();
  if (!cc) return "Unknown";
  try {
    return regionDisplayNames?.of(cc) || cc;
  } catch {
    return cc;
  }
}

// Reference FX rates to USD (units of USD per 1 unit of foreign currency)
const FX_TO_USD = {
  USD: 1,
  CNY: 0.138,
  RMB: 0.138,
  HKD: 0.1285,
  MOP: 0.1248,
  TWD: 0.031,
  JPY: 0.0065,
  KRW: 0.00072,
  SGD: 0.745,
  EUR: 1.08,
  GBP: 1.27,
  CHF: 1.13,
  CAD: 0.72,
  AUD: 0.65,
  NZD: 0.59,
  THB: 0.029,
  MYR: 0.225,
  VND: 0.000039,
  IDR: 0.000063,
  INR: 0.0118,
  AED: 0.2723,
  TRY: 0.029,
  MXN: 0.05,
  SEK: 0.094,
  NOK: 0.091,
  DKK: 0.145,
};

function toUsd(currency, amount) {
  const rate = FX_TO_USD[String(currency || "").trim().toUpperCase()];
  if (!rate || !Number.isFinite(Number(amount))) return null;
  return Number(amount) * rate;
}

function formatUsd(amount) {
  return `$${Number(amount || 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatCurrencyAmount(currency, amount) {
  const zeroDec = new Set(["JPY", "KRW", "TWD", "VND", "IDR"]);
  const maxFrac = zeroDec.has(currency) ? 0 : 2;
  const formatted = Number(amount || 0).toLocaleString(undefined, {
    minimumFractionDigits: Number.isInteger(amount) ? 0 : maxFrac,
    maximumFractionDigits: maxFrac,
  });
  return `${currency} ${formatted}`;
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
  const shareBtn = containerEl.querySelector("#btn-travel-share");
  const importBtn = containerEl.querySelector("#btn-open-import");
  const statsModalEl = document.getElementById("travel-stats-modal");
  const statsTitleEl = document.getElementById("travel-stats-title");
  const statsSubEl = document.getElementById("travel-stats-sub");
  const statsBodyEl = document.getElementById("travel-stats-body");
  const shareModalEl = document.getElementById("travel-share-modal");
  const shareCanvasEl = document.getElementById("travel-share-canvas");
  const shareStatusEl = document.getElementById("travel-share-status");
  const shareCopyBtn = document.getElementById("btn-share-copy");
  const shareDownloadBtn = document.getElementById("btn-share-download");

  let map = null;
  let initPromise = null;
  let currentTheme = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
  let shareTheme = currentTheme;
  let shareCenter = "pacific";
  let appliedMapTheme = null;
  let projection = "globe"; // "globe" | "mercator"

  let allTrips = [];
  let activeYear = "all";
  let activeModes = new Set(["flight", "rail", "commuter", "ferry"]);
  let searchQuery = "";
  let selectedTripId = null;
  let distanceUnit = (() => {
    try {
      return localStorage.getItem("transit-dist-unit") === "mi" ? "mi" : "km";
    } catch {
      return "km";
    }
  })();

  const KM_TO_MI = 0.621371;
  function formatDistance(km, { withUnit = true } = {}) {
    const val = distanceUnit === "mi" ? Number(km || 0) * KM_TO_MI : Number(km || 0);
    const num = Math.round(val).toLocaleString();
    return withUnit ? `${num} ${distanceUnit}` : num;
  }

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
    // Emit each trip with a directed curvature slot so reverse trips bend opposite ways
    // and repeat trips on the same directed route fan outward cleanly without overlapping.
    const validTrips = trips.filter(
      (t) =>
        typeof t.from_lon === "number" &&
        typeof t.from_lat === "number" &&
        typeof t.to_lon === "number" &&
        typeof t.to_lat === "number"
    );

    const dirTotals = new Map();
    for (const t of validTrips) {
      const aKey = `${t.from_code || t.from_name}`;
      const bKey = `${t.to_code || t.to_name}`;
      const dirKey = `${t.mode}:${aKey}->${bKey}`;
      dirTotals.set(dirKey, (dirTotals.get(dirKey) || 0) + 1);
    }

    const dirCursor = new Map();
    const placeMap = new Map();
    const arcFeatures = [];
    const selectedFeatures = [];

    for (const t of validTrips) {
      const aKey = `${t.from_code || t.from_name}`;
      const bKey = `${t.to_code || t.to_name}`;
      const dirKey = `${t.mode}:${aKey}->${bKey}`;
      const revKey = `${t.mode}:${bKey}->${aKey}`;
      const repeatIdx = dirCursor.get(dirKey) || 0;
      dirCursor.set(dirKey, repeatIdx + 1);

      const dirTotal = dirTotals.get(dirKey) || 1;
      const hasReverse = (dirTotals.get(revKey) || 0) > 0;
      const curvature = computeRouteCurvature(t.mode, repeatIdx, { hasReverse, dirTotal });
      const coords = buildRouteSegments(t.mode, t.from_lon, t.from_lat, t.to_lon, t.to_lat, curvature);

      arcFeatures.push({
        type: "Feature",
        properties: {
          mode: t.mode,
          count: dirTotal,
          repeat_index: repeatIdx,
          latest_id: t.id,
          from_code: t.from_code,
          from_name: t.from_name,
          to_code: t.to_code,
          to_name: t.to_name,
          distance_km: t.distance_km || 0,
        },
        geometry: {
          type: "MultiLineString",
          coordinates: coords,
        },
      });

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
            coordinates: coords,
          },
        });
      }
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
        <button type="button" class="sys-kpi sys-kpi--btn" data-kpi-modal="cost" title="View total travel cost breakdown"><strong>${trips.length}</strong><span>Trips</span></button>
        <button type="button" class="sys-kpi sys-kpi--btn" data-kpi-modal="unit" title="Click to switch between km and miles"><strong>${formatDistance(totalKm, { withUnit: false })}</strong><span>${distanceUnit}</span></button>
        <div class="sys-kpi"><strong>${places.size}</strong><span>Stops</span></div>
        <button type="button" class="sys-kpi sys-kpi--btn" data-kpi-modal="regions" title="View visited countries &amp; regions"><strong>${countries.size}</strong><span>Regions</span></button>
      </div>
    `;
  }

  function closeStatsModal() {
    statsModalEl?.classList.add("hidden");
  }

  function openRegionsModal(trips) {
    if (!statsModalEl) return;
    const regionMap = new Map();
    for (const t of trips) {
      const seenInTrip = new Set();
      for (const [cc, place] of [
        [t.from_country, t.from_code || t.from_name],
        [t.to_country, t.to_code || t.to_name],
      ]) {
        if (!cc) continue;
        const code = String(cc).trim().toUpperCase();
        if (!regionMap.has(code)) {
          regionMap.set(code, { code, name: countryCodeToName(code), flag: countryCodeToFlag(code), trips: 0, stops: new Set() });
        }
        const entry = regionMap.get(code);
        if (!seenInTrip.has(code)) {
          entry.trips += 1;
          seenInTrip.add(code);
        }
        if (place) entry.stops.add(place);
      }
    }

    const sorted = [...regionMap.values()].sort((a, b) => b.trips - a.trips || a.name.localeCompare(b.name));
    const scope = activeYear === "all" ? "All years" : activeYear;
    statsTitleEl.textContent = "Visited Countries & Regions";
    statsSubEl.textContent = `${scope} · ${sorted.length} ${sorted.length === 1 ? "region" : "regions"} across ${trips.length} ${trips.length === 1 ? "trip" : "trips"}`;

    if (!sorted.length) {
      statsBodyEl.innerHTML = `<div class="list-empty">No country/region metadata recorded for the current filter.</div>`;
    } else {
      statsBodyEl.innerHTML = `
        <div class="stats-flag-grid">
          ${sorted
            .map(
              (r) => `
              <div class="stats-flag-card">
                <span class="stats-flag-emoji" aria-hidden="true">${r.flag}</span>
                <div class="stats-flag-meta">
                  <div class="stats-flag-name">${escapeHtml(r.name)}</div>
                  <div class="stats-flag-sub">${escapeHtml(r.code)} · ${r.trips} ${r.trips === 1 ? "trip" : "trips"} · ${r.stops.size} ${r.stops.size === 1 ? "stop" : "stops"}</div>
                </div>
              </div>`
            )
            .join("")}
        </div>
      `;
    }
    statsModalEl.classList.remove("hidden");
  }

  function openCostModal(trips) {
    if (!statsModalEl) return;
    const byCurrency = new Map();
    const byProgram = new Map();
    let pricedTrips = 0;
    let pointsTrips = 0;

    for (const t of trips) {
      const amt = Number(t.price_amount);
      const cur = String(t.price_currency || "").trim().toUpperCase();
      if (Number.isFinite(amt) && amt > 0 && cur) {
        pricedTrips += 1;
        if (!byCurrency.has(cur)) {
          byCurrency.set(cur, { currency: cur, total: 0, count: 0, byMode: new Map() });
        }
        const entry = byCurrency.get(cur);
        entry.total += amt;
        entry.count += 1;
        entry.byMode.set(t.mode, (entry.byMode.get(t.mode) || 0) + amt);
      }

      const pts = Number(t.points);
      if (Number.isFinite(pts) && pts > 0) {
        pointsTrips += 1;
        const prog = String(t.points_program || "Loyalty Points").trim();
        if (!byProgram.has(prog)) byProgram.set(prog, { program: prog, total: 0, count: 0 });
        const pe = byProgram.get(prog);
        pe.total += pts;
        pe.count += 1;
      }
    }

    const currencies = [...byCurrency.values()].sort((a, b) => b.count - a.count || b.total - a.total);
    const programs = [...byProgram.values()].sort((a, b) => b.total - a.total);
    const scope = activeYear === "all" ? "All years" : activeYear;
    statsTitleEl.textContent = "Total Travel Cost";
    statsSubEl.textContent = `${scope} · ${pricedTrips} of ${trips.length} trips with recorded fares${pointsTrips ? ` · ${pointsTrips} award ${pointsTrips === 1 ? "trip" : "trips"}` : ""}`;

    if (!currencies.length && !programs.length) {
      statsBodyEl.innerHTML = `<div class="list-empty">No fare or points data recorded for the current filter. Import eTicket CSV exports to track travel spend.</div>`;
    } else {
      let totalUsd = 0;
      const unmappedCurrencies = [];
      for (const c of currencies) {
        const usdVal = toUsd(c.currency, c.total);
        if (usdVal !== null) totalUsd += usdVal;
        else unmappedCurrencies.push(c.currency);
      }

      const usdHeroHtml = currencies.length
        ? `
          <div class="stats-usd-hero">
            <div class="stats-usd-label">Estimated Total (USD)</div>
            <div class="stats-usd-value">${escapeHtml(formatUsd(totalUsd))}</div>
            <div class="stats-usd-note">Combined across ${currencies.length} ${currencies.length === 1 ? "currency" : "currencies"} using reference FX rates${unmappedCurrencies.length ? ` (excluding ${escapeHtml(unmappedCurrencies.join(", "))})` : ""}</div>
          </div>
        `
        : "";

      const currencyHtml = currencies
        .map((c) => {
          const usdVal = c.currency !== "USD" ? toUsd(c.currency, c.total) : null;
          const modeChips = [...c.byMode.entries()]
            .sort((a, b) => b[1] - a[1])
            .map(([mode, subAmt]) => {
              const label = MODE_META[mode]?.label || mode;
              return `<span class="stats-mode-chip">${escapeHtml(label)}: ${escapeHtml(formatCurrencyAmount(c.currency, subAmt))}</span>`;
            })
            .join("");
          return `
            <div class="stats-cost-row">
              <div class="stats-cost-top">
                <span class="stats-cost-currency">${escapeHtml(c.currency)}</span>
                <div class="stats-cost-totals">
                  <strong class="stats-cost-total">${escapeHtml(formatCurrencyAmount(c.currency, c.total))}</strong>
                  ${usdVal !== null ? `<span class="stats-cost-usd">&approx; ${escapeHtml(formatUsd(usdVal))}</span>` : ""}
                </div>
              </div>
              <div class="stats-cost-sub">${c.count} ${c.count === 1 ? "trip" : "trips"}</div>
              <div class="stats-mode-chips">${modeChips}</div>
            </div>
          `;
        })
        .join("");

      const pointsHtml = programs.length
        ? `
          <div class="stats-points-section">
            <div class="stats-section-label">Redeemed Points &amp; Miles</div>
            ${programs
              .map(
                (p) => `
                <div class="stats-points-row">
                  <span>${escapeHtml(p.program)} <small>(${p.count} ${p.count === 1 ? "trip" : "trips"})</small></span>
                  <strong>${Math.round(p.total).toLocaleString()} pts</strong>
                </div>`
              )
              .join("")}
          </div>`
        : "";

      statsBodyEl.innerHTML = `${usdHeroHtml}<div class="stats-cost-list">${currencyHtml}</div>${pointsHtml}`;
    }
    statsModalEl.classList.remove("hidden");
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
            <span class="trip-row-dist">${t.distance_km ? formatDistance(t.distance_km) : ""}</span>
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
            <span class="info-kpi-val">${trip.distance_km ? formatDistance(trip.distance_km) : "—"}</span>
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
          "line-width": 1.85,
          "line-opacity": isDark ? 0.78 : 0.76,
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
          "line-width": 4.8,
          "line-opacity": isDark ? 0.16 : 0.1,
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
  kpiEl.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-kpi-modal]");
    if (!btn) return;
    const trips = filteredTrips();
    if (btn.dataset.kpiModal === "regions") openRegionsModal(trips);
    else if (btn.dataset.kpiModal === "cost") openCostModal(trips);
    else if (btn.dataset.kpiModal === "unit") {
      distanceUnit = distanceUnit === "km" ? "mi" : "km";
      try {
        localStorage.setItem("transit-dist-unit", distanceUnit);
      } catch {
        // ignore
      }
      renderKpis(trips);
      renderList(trips);
      if (selectedTripId) {
        const activeTrip = allTrips.find((t) => t.id === selectedTripId);
        if (activeTrip) showTripCard(activeTrip);
      }
    }
  });

  statsModalEl?.addEventListener("click", (e) => {
    if (e.target === statsModalEl || e.target.closest("[data-close-stats]")) {
      closeStatsModal();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (statsModalEl && !statsModalEl.classList.contains("hidden")) closeStatsModal();
      if (shareModalEl && !shareModalEl.classList.contains("hidden")) closeShareModal();
    }
  });

  function closeShareModal() {
    shareModalEl?.classList.add("hidden");
  }

  function syncShareControlPills() {
    if (!shareModalEl) return;
    shareModalEl.querySelectorAll("[data-share-theme]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.shareTheme === shareTheme);
    });
    shareModalEl.querySelectorAll("[data-share-center]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.shareCenter === shareCenter);
    });
  }

  async function renderSharePreview() {
    if (!shareCanvasEl) return;
    const trips = filteredTrips();
    const scopeLabel = activeYear === "all" ? "All Time" : activeYear;
    shareStatusEl.textContent = "Rendering card…";
    shareStatusEl.classList.remove("is-error");
    try {
      await renderTravelShareCanvas({
        canvas: shareCanvasEl,
        trips,
        theme: shareTheme,
        centerMode: shareCenter,
        distanceUnit,
        scopeLabel,
        modeMeta: MODE_META,
        computeCurvature: computeRouteCurvature,
        buildSegments: buildRouteSegments,
      });
      shareStatusEl.textContent = "";
    } catch (err) {
      shareStatusEl.textContent = err?.message || "Failed to render share image.";
      shareStatusEl.classList.add("is-error");
    }
  }

  async function openShareModal() {
    if (!shareModalEl) return;
    const trips = filteredTrips();
    shareTheme = currentTheme;
    shareCenter = detectPreferredCenter(trips);
    syncShareControlPills();
    shareModalEl.classList.remove("hidden");
    await renderSharePreview();
  }

  shareBtn?.addEventListener("click", () => openShareModal());

  shareModalEl?.addEventListener("click", (e) => {
    if (e.target === shareModalEl || e.target.closest("[data-close-share]")) {
      closeShareModal();
      return;
    }
    const tBtn = e.target.closest("[data-share-theme]");
    if (tBtn) {
      shareTheme = tBtn.dataset.shareTheme;
      syncShareControlPills();
      renderSharePreview();
      return;
    }
    const cBtn = e.target.closest("[data-share-center]");
    if (cBtn) {
      shareCenter = cBtn.dataset.shareCenter;
      syncShareControlPills();
      renderSharePreview();
    }
  });

  shareCopyBtn?.addEventListener("click", async () => {
    if (!shareCanvasEl) return;
    shareStatusEl.classList.remove("is-error");
    try {
      const blob = await new Promise((resolve) => shareCanvasEl.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("Could not encode PNG");
      if (navigator.clipboard && typeof window.ClipboardItem === "function") {
        await navigator.clipboard.write([new window.ClipboardItem({ "image/png": blob })]);
        shareStatusEl.textContent = "Image copied to clipboard.";
      } else {
        throw new Error("Clipboard image copy is not supported in this browser. Use Download PNG instead.");
      }
    } catch (err) {
      shareStatusEl.textContent = err?.message || "Copy failed. Try Download PNG.";
      shareStatusEl.classList.add("is-error");
    }
  });

  shareDownloadBtn?.addEventListener("click", () => {
    if (!shareCanvasEl) return;
    const suffix = activeYear === "all" ? "all-time" : activeYear;
    const a = document.createElement("a");
    a.href = shareCanvasEl.toDataURL("image/png");
    a.download = `my-travel-passport-${suffix}.png`;
    a.click();
    shareStatusEl.textContent = `Downloaded my-travel-passport-${suffix}.png`;
    shareStatusEl.classList.remove("is-error");
  });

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
