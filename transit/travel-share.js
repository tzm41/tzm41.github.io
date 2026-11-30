/**
 * Client-Side Travel Passport Share Image Generator
 * - Renders a high-DPI (1600x1040) editorial PNG with flat world map,
 *   non-overlapping directed curved routes, KPIs, and visited country flags.
 * - Uses public-domain Natural Earth 110m vector land polygons (100% CORS-safe, offline).
 */

const EARTH_CIRCUMFERENCE_KM = 40075;
const LAT_MIN = -56;
const LAT_MAX = 76;

let worldLandCache = null;

async function loadWorldLand() {
  if (worldLandCache) return worldLandCache;
  const resp = await fetch("./data/reference/world-land.json");
  if (!resp.ok) throw new Error("Failed to load world map geometry");
  worldLandCache = await resp.json();
  return worldLandCache;
}

function mercatorY(latDeg) {
  const clamped = Math.max(LAT_MIN, Math.min(LAT_MAX, latDeg));
  const rad = (clamped * Math.PI) / 180;
  return Math.log(Math.tan(Math.PI / 4 + rad / 2));
}

function roundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function countryCodeToFlag(code) {
  const cc = String(code || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) return "";
  return String.fromCodePoint(0x1f1e6 + cc.charCodeAt(0) - 65, 0x1f1e6 + cc.charCodeAt(1) - 65);
}

/**
 * Auto-select Pacific centering (155°E) when trips cross the Pacific or concentrate in Asia-Pacific,
 * otherwise Atlantic centering (10°E).
 */
export function detectPreferredCenter(trips) {
  let pacificWeight = 0;
  let atlanticWeight = 0;
  for (const t of trips || []) {
    if (typeof t.from_lon !== "number" || typeof t.to_lon !== "number") continue;
    const dLon = Math.abs(t.to_lon - t.from_lon);
    if (dLon > 180) {
      pacificWeight += 3;
    } else if (t.from_lon > 90 || t.to_lon > 90) {
      pacificWeight += 1;
    } else {
      atlanticWeight += 1;
    }
  }
  return pacificWeight >= atlanticWeight ? "pacific" : "atlantic";
}

function unwrapRing(ring) {
  if (!ring.length) return [];
  const out = [[ring[0][0], ring[0][1]]];
  for (let i = 1; i < ring.length; i++) {
    let lon = ring[i][0];
    const prevLon = out[i - 1][0];
    while (lon - prevLon > 180) lon -= 360;
    while (lon - prevLon < -180) lon += 360;
    out.push([lon, ring[i][1]]);
  }
  return out;
}

export async function renderTravelShareCanvas({
  canvas,
  trips = [],
  theme = "dark",
  centerMode = "pacific",
  distanceUnit = "km",
  scopeLabel = "All Time",
  modeMeta,
  computeCurvature,
  buildSegments,
}) {
  const worldLand = await loadWorldLand();
  const isDark = theme === "dark";
  const centerLon = centerMode === "pacific" ? 155 : 10;

  const W = 1600;
  const H = 1040;
  // Logical 1600×1040 layout rendered at 2× backing resolution (3200×2080 PNG) for retina sharpness
  const SCALE = 2;
  canvas.width = W * SCALE;
  canvas.height = H * SCALE;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);

  const palette = isDark
    ? {
        bg: "#0e1218",
        surface: "#161c26",
        surfaceSoft: "#1c2330",
        border: "#2a3342",
        ocean: "#111722",
        oceanGrad: "#0b1018",
        graticule: "rgba(148, 163, 184, 0.08)",
        landFill: "#202938",
        landStroke: "#324055",
        ink: "#f3f5f8",
        inkSec: "#a8b3c4",
        inkMuted: "#738096",
        accent: "#5ca3ff",
        pinStroke: "#0e1218",
        labelBg: "rgba(14, 18, 24, 0.78)",
      }
    : {
        bg: "#f7f4ee",
        surface: "#ffffff",
        surfaceSoft: "#f1ece3",
        border: "#dfd7c9",
        ocean: "#e6edf3",
        oceanGrad: "#dde6ee",
        graticule: "rgba(30, 58, 95, 0.07)",
        landFill: "#faf7f2",
        landStroke: "#c6ccd4",
        ink: "#1a1815",
        inkSec: "#534d44",
        inkMuted: "#7d7468",
        accent: "#1d4ed8",
        pinStroke: "#ffffff",
        labelBg: "rgba(255, 255, 255, 0.85)",
      };

  // Background
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle top accent rule
  ctx.fillStyle = palette.accent;
  ctx.fillRect(0, 0, W, 5);

  // Compute stats from filtered trips
  let totalKm = 0;
  const places = new Map();
  const countries = new Map();
  const vehicles = new Map();
  const modeCounts = { flight: 0, rail: 0, commuter: 0, ferry: 0 };

  for (const t of trips) {
    totalKm += Number(t.distance_km || 0);
    if (modeCounts[t.mode] !== undefined) modeCounts[t.mode] += 1;
    if (t.vehicle) vehicles.set(t.vehicle, (vehicles.get(t.vehicle) || 0) + 1);
    for (const [code, name, cc, lon, lat] of [
      [t.from_code, t.from_name, t.from_country, t.from_lon, t.from_lat],
      [t.to_code, t.to_name, t.to_country, t.to_lon, t.to_lat],
    ]) {
      const k = code || name;
      if (k) {
        if (!places.has(k)) {
          places.set(k, { code: k, name: name || k, lon, lat, visits: 0, isAir: t.mode === "flight" });
        }
        const p = places.get(k);
        p.visits += 1;
        if (t.mode === "flight") p.isAir = true;
      }
      if (cc) {
        const iso = String(cc).trim().toUpperCase();
        countries.set(iso, (countries.get(iso) || 0) + 1);
      }
    }
  }

  const topHub = [...places.values()].sort((a, b) => b.visits - a.visits)[0];
  const topVeh = [...vehicles.entries()].sort((a, b) => b[1] - a[1])[0];
  const earths = (totalKm / EARTH_CIRCUMFERENCE_KM).toFixed(1);
  const sortedFlags = [...countries.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([cc]) => countryCodeToFlag(cc))
    .filter(Boolean);

  // ---------- Header ----------
  const padX = 52;
  ctx.fillStyle = palette.inkMuted;
  ctx.font = '600 14px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillText("MY TRAVEL PASSPORT", padX, 52);

  ctx.fillStyle = palette.ink;
  ctx.font = '700 42px "Newsreader", Georgia, serif';
  ctx.fillText("Travel Log", padX, 102);

  // Scope pill next to title
  const titleW = ctx.measureText("Travel Log").width;
  ctx.font = '600 15px "JetBrains Mono", ui-monospace, monospace';
  const scopeW = ctx.measureText(scopeLabel).width + 26;
  roundedRect(ctx, padX + titleW + 18, 72, scopeW, 32, 16);
  ctx.fillStyle = palette.surfaceSoft;
  ctx.fill();
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = palette.inkSec;
  ctx.fillText(scopeLabel, padX + titleW + 31, 93);

  // Mode legend pills (top right)
  let legX = W - padX;
  const activeModeEntries = Object.entries(modeMeta).filter(([id]) => modeCounts[id] > 0).reverse();
  ctx.font = '500 14px "Inter", -apple-system, sans-serif';
  for (const [id, meta] of activeModeEntries) {
    const label = `${meta.label} (${modeCounts[id]})`;
    const pillW = ctx.measureText(label).width + 38;
    legX -= pillW;
    roundedRect(ctx, legX, 72, pillW, 32, 16);
    ctx.fillStyle = palette.surface;
    ctx.fill();
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(legX + 16, 88, 5, 0, Math.PI * 2);
    ctx.fillStyle = isDark ? meta.colorDark : meta.colorLight;
    ctx.fill();

    ctx.fillStyle = palette.inkSec;
    ctx.fillText(label, legX + 28, 93);
    legX -= 10;
  }

  // ---------- Flat World Map Frame ----------
  const mapX = padX;
  const mapY = 128;
  const mapW = W - padX * 2;
  const mapH = 620;

  ctx.save();
  roundedRect(ctx, mapX, mapY, mapW, mapH, 18);
  ctx.clip();

  // Ocean gradient
  const oceanGrad = ctx.createLinearGradient(0, mapY, 0, mapY + mapH);
  oceanGrad.addColorStop(0, palette.ocean);
  oceanGrad.addColorStop(1, palette.oceanGrad);
  ctx.fillStyle = oceanGrad;
  ctx.fillRect(mapX, mapY, mapW, mapH);

  const yMinMerc = mercatorY(LAT_MIN);
  const yMaxMerc = mercatorY(LAT_MAX);

  const projLonRaw = (lon) => mapX + ((lon - centerLon + 180) / 360) * mapW;
  const projLonWrapped = (lon) => {
    const d = ((lon - centerLon + 540) % 360) - 180;
    return mapX + ((d + 180) / 360) * mapW;
  };
  const projLat = (lat) => {
    const my = mercatorY(lat);
    return mapY + ((yMaxMerc - my) / (yMaxMerc - yMinMerc)) * mapH;
  };

  // Subtle graticule lines
  ctx.strokeStyle = palette.graticule;
  ctx.lineWidth = 1;
  for (const lat of [-30, 0, 30, 60]) {
    const y = projLat(lat);
    ctx.beginPath();
    ctx.moveTo(mapX, y);
    ctx.lineTo(mapX + mapW, y);
    ctx.stroke();
  }
  for (let lon = -150; lon <= 180; lon += 30) {
    const x = projLonWrapped(lon);
    ctx.beginPath();
    ctx.moveTo(x, mapY);
    ctx.lineTo(x, mapY + mapH);
    ctx.stroke();
  }

  // Draw Natural Earth land polygons cleanly across any centerLon
  ctx.fillStyle = palette.landFill;
  ctx.strokeStyle = palette.landStroke;
  ctx.lineWidth = 1.1;
  for (const ring of worldLand) {
    const unwrapped = unwrapRing(ring);
    if (unwrapped.length < 3) continue;
    for (const shift of [-360, 0, 360]) {
      let minX = Infinity;
      let maxX = -Infinity;
      const pts = [];
      for (const [lon, lat] of unwrapped) {
        const px = projLonRaw(lon + shift);
        const py = projLat(lat);
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        pts.push([px, py]);
      }
      if (maxX < mapX - 20 || minX > mapX + mapW + 20) continue;
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i][0], pts[i][1]);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }

  // Prepare directed arcs with non-overlapping progressive curvature
  const validTrips = trips.filter(
    (t) =>
      typeof t.from_lon === "number" &&
      typeof t.from_lat === "number" &&
      typeof t.to_lon === "number" &&
      typeof t.to_lat === "number"
  );
  const dirTotals = new Map();
  for (const t of validTrips) {
    const k = `${t.mode}:${t.from_code || t.from_name}->${t.to_code || t.to_name}`;
    dirTotals.set(k, (dirTotals.get(k) || 0) + 1);
  }

  const dirCursor = new Map();
  const arcsToDraw = [];
  for (const t of validTrips) {
    const aKey = t.from_code || t.from_name;
    const bKey = t.to_code || t.to_name;
    const dirKey = `${t.mode}:${aKey}->${bKey}`;
    const revKey = `${t.mode}:${bKey}->${aKey}`;
    const k = dirCursor.get(dirKey) || 0;
    dirCursor.set(dirKey, k + 1);

    const curvature = computeCurvature(t.mode, k, {
      hasReverse: (dirTotals.get(revKey) || 0) > 0,
      dirTotal: dirTotals.get(dirKey) || 1,
    });
    const segments = buildSegments(t.mode, t.from_lon, t.from_lat, t.to_lon, t.to_lat, curvature);
    arcsToDraw.push({ mode: t.mode, segments });
  }

  const drawPathSegments = (segments) => {
    ctx.beginPath();
    for (const seg of segments) {
      if (seg.length < 2) continue;
      let prevX = projLonWrapped(seg[0][0]);
      let prevY = projLat(seg[0][1]);
      ctx.moveTo(prevX, prevY);
      for (let i = 1; i < seg.length; i++) {
        const px = projLonWrapped(seg[i][0]);
        const py = projLat(seg[i][1]);
        if (Math.abs(px - prevX) > mapW * 0.45) {
          ctx.moveTo(px, py);
        } else {
          ctx.lineTo(px, py);
        }
        prevX = px;
        prevY = py;
      }
    }
    ctx.stroke();
  };

  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // Subtle glow pass for flights
  for (const arc of arcsToDraw) {
    if (arc.mode !== "flight") continue;
    ctx.strokeStyle = isDark ? "rgba(251, 113, 133, 0.18)" : "rgba(196, 62, 47, 0.12)";
    ctx.lineWidth = 7.5;
    drawPathSegments(arc.segments);
  }

  // Crisp route strokes (flights first, ground/ferry on top)
  const drawOrder = ["flight", "rail", "commuter", "ferry"];
  for (const mode of drawOrder) {
    const meta = modeMeta[mode];
    const col = isDark ? meta.colorDark : meta.colorLight;
    ctx.strokeStyle = col;
    ctx.globalAlpha = mode === "flight" ? 0.86 : 0.92;
    ctx.lineWidth = mode === "flight" ? 2.3 : 2.7;
    if (mode === "ferry") ctx.setLineDash([7, 5]);
    else ctx.setLineDash([]);

    for (const arc of arcsToDraw) {
      if (arc.mode !== mode) continue;
      drawPathSegments(arc.segments);
    }
  }
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;

  // Endpoint pins
  const validPlaces = [...places.values()].filter(
    (p) => typeof p.lon === "number" && typeof p.lat === "number"
  );
  for (const p of validPlaces) {
    const px = projLonWrapped(p.lon);
    const py = projLat(p.lat);
    const r = Math.min(6.5, 3.4 + Math.sqrt(p.visits) * 0.9);
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fillStyle = p.isAir
      ? isDark ? modeMeta.flight.colorDark : modeMeta.flight.colorLight
      : isDark ? modeMeta.rail.colorDark : modeMeta.rail.colorLight;
    ctx.fill();
    ctx.strokeStyle = palette.pinStroke;
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // Label top hubs (non-overlapping greedy placement)
  const topAirportHubs = validPlaces
    .filter((p) => p.isAir && /^[A-Z]{3}$/.test(p.code))
    .sort((a, b) => b.visits - a.visits)
    .slice(0, 12);
  const placedBoxes = [];
  ctx.font = '600 12px "JetBrains Mono", ui-monospace, monospace';
  for (const p of topAirportHubs) {
    const px = projLonWrapped(p.lon);
    const py = projLat(p.lat);
    const tw = ctx.measureText(p.code).width + 10;
    const th = 18;
    const bx = px - tw / 2;
    const by = py - th - 8;
    if (bx < mapX + 6 || bx + tw > mapX + mapW - 6 || by < mapY + 6) continue;
    const overlaps = placedBoxes.some(
      (b) => !(bx + tw + 4 < b.x || bx - 4 > b.x + b.w || by + th + 4 < b.y || by - 4 > b.y + b.h)
    );
    if (overlaps) continue;
    placedBoxes.push({ x: bx, y: by, w: tw, h: th });

    roundedRect(ctx, bx, by, tw, th, 5);
    ctx.fillStyle = palette.labelBg;
    ctx.fill();
    ctx.fillStyle = palette.ink;
    ctx.fillText(p.code, bx + 5, by + 13);
  }

  ctx.restore();

  // Map frame border
  roundedRect(ctx, mapX, mapY, mapW, mapH, 18);
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // ---------- Bottom KPI Strip ----------
  const kpiY = 776;
  const kpiH = 124;
  const kpiGap = 18;
  const kpiW = (mapW - kpiGap * 3) / 4;

  const distVal = distanceUnit === "mi" ? totalKm * 0.621371 : totalKm;
  const distUnitLabel = distanceUnit === "mi" ? "mi" : "km";

  const kpis = [
    { label: "TRIPS", value: trips.length.toLocaleString(), sub: `${modeCounts.flight} air · ${modeCounts.rail + modeCounts.commuter} rail${modeCounts.ferry ? ` · ${modeCounts.ferry} ferry` : ""}` },
    { label: "DISTANCE", value: `${Math.round(distVal).toLocaleString()} ${distUnitLabel}`, sub: `${earths}× around Earth` },
    { label: "UNIQUE STOPS", value: places.size.toLocaleString(), sub: topHub ? `Top hub: ${topHub.code}` : "Airports & stations" },
    { label: "REGIONS", value: countries.size.toLocaleString(), sub: topVeh ? `Top: ${topVeh[0]}` : "Countries & territories" },
  ];

  kpis.forEach((item, idx) => {
    const x = mapX + idx * (kpiW + kpiGap);
    roundedRect(ctx, x, kpiY, kpiW, kpiH, 14);
    ctx.fillStyle = palette.surface;
    ctx.fill();
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    ctx.fillStyle = palette.inkMuted;
    ctx.font = '600 12px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText(item.label, x + 22, kpiY + 32);

    ctx.fillStyle = palette.ink;
    ctx.font = '700 34px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText(item.value, x + 22, kpiY + 76);

    ctx.fillStyle = palette.inkSec;
    ctx.font = '500 13.5px "Inter", -apple-system, sans-serif';
    // Truncate subtitle cleanly if long
    let sub = item.sub;
    while (ctx.measureText(sub).width > kpiW - 44 && sub.length > 6) {
      sub = `${sub.slice(0, -2)}…`;
    }
    ctx.fillText(sub, x + 22, kpiY + 104);
  });

  // ---------- Footer: Country Flags + Brand Watermark ----------
  const footY = 958;
  if (sortedFlags.length) {
    const maxFlags = 24;
    const shownList = sortedFlags.slice(0, maxFlags);
    const extra = sortedFlags.length > maxFlags ? `+${sortedFlags.length - maxFlags}` : "";
    ctx.font = '26px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
    let fx = mapX + 4;
    for (const flag of shownList) {
      ctx.fillText(flag, fx, footY);
      fx += Math.round(ctx.measureText(flag).width) + 4;
    }
    if (extra) {
      ctx.font = '600 14px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillStyle = palette.inkMuted;
      ctx.fillText(extra, fx + 4, footY - 4);
    }
  }

  ctx.textAlign = "right";
  ctx.fillStyle = palette.inkMuted;
  ctx.font = '600 15px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillText("colintan.dev/transit", W - padX, footY - 4);
  ctx.textAlign = "left";

  return canvas;
}
