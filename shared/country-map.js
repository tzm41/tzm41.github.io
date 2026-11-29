/**
 * Country, US State, Canadian Province, Chinese Province & City Hover Map Tooltip
 * - World countries/regions: world-atlas@2/countries-110m.json (continent view)
 * - US states & cities: us-atlas@3/states-10m.json (US view)
 * - Canadian provinces & cities: canada.geojson (Canada view)
 * - Chinese provinces & cities: geojson-map-china (China view)
 * Static place tables live in shared/data/places.json (hydrated via shared/places.js);
 * this module is lazy-loaded on first place hover/tap (or Around the World map render).
 */

import {
  CONTINENT_META,
  COUNTRY_FLAGS,
  COUNTRY_META,
  PLACE_ALIASES,
  PLACE_META,
  buildPlaceWikiUrl,
} from "./places.js";

export { PLACE_META, PLACE_ALIASES, COUNTRY_META, COUNTRY_FLAGS };

const WORLD_ATLAS_URL = "https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json";
const US_ATLAS_URL = "https://cdn.jsdelivr.net/npm/us-atlas@3/states-10m.json";
const CN_GEO_URL = "https://cdn.jsdelivr.net/gh/longwosion/geojson-map-china@master/china.json";
const CA_PROVINCES_GEO_URL = "https://cdn.jsdelivr.net/gh/codeforgermany/click_that_hood@main/public/data/canada.geojson";

const US_BOUNDS = [-126, -66, 24, 50];
const US_FULL_BOUNDS = [-172, -66, 18, 72];
const CN_BOUNDS = [73, 136, 18, 54];
const CA_BOUNDS = [-142, -52, 41, 75];

/* ---------- Lazy Atlas Loaders & Geometry Decoders ---------- */

const atlasPromises = {};
const svgCache = new Map();

function computeRingsBbox(rings) {
  let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
  for (const r of rings) {
    for (const [lon, lat] of r) {
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
  }
  return [minLon, maxLon, minLat, maxLat];
}

function decodeTopoJson(topo, objectKey, padLen) {
  const { scale, translate } = topo.transform;
  const decodedArcs = topo.arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map(([dx, dy]) => {
      x += dx;
      y += dy;
      return [x * scale[0] + translate[0], y * scale[1] + translate[1]];
    });
  });

  const stitchRing = (ring) => {
    const coords = [];
    for (const idx of ring) {
      const pts = idx >= 0 ? decodedArcs[idx] : [...decodedArcs[~idx]].reverse();
      for (let i = coords.length ? 1 : 0; i < pts.length; i++) {
        coords.push(pts[i]);
      }
    }
    return coords;
  };

  const features = [];
  for (const g of topo.objects[objectKey].geometries) {
    const id = String(g.id ?? "").padStart(padLen, "0");
    let rings = [];
    if (g.type === "Polygon") {
      rings = g.arcs.map(stitchRing);
    } else if (g.type === "MultiPolygon") {
      for (const poly of g.arcs) {
        for (const r of poly) rings.push(stitchRing(r));
      }
    }
    if (!rings.length) continue;
    features.push({ id, rings, bbox: computeRingsBbox(rings) });
  }
  return features;
}

function decodeGeoJson(geo, useNameKey = false) {
  const features = [];
  for (const f of geo.features || []) {
    const id = useNameKey
      ? String(f.properties?.name ?? f.id ?? "")
      : String(f.properties?.id ?? f.id ?? "").slice(0, 2);
    const geom = f.geometry;
    if (!geom) continue;
    let rings = [];
    if (geom.type === "Polygon") {
      rings = geom.coordinates || [];
    } else if (geom.type === "MultiPolygon") {
      for (const poly of geom.coordinates || []) {
        for (const r of poly) rings.push(r);
      }
    }
    if (!rings.length) continue;
    features.push({ id, rings, bbox: computeRingsBbox(rings) });
  }
  return features;
}

function loadAtlas(kind) {
  const key =
    kind === "us_state" || kind === "ca_city" || kind === "us_city"
      ? "us"
      : kind === "cn_province" || kind === "gd_city" || kind === "cn_city"
      ? "cn"
      : kind === "ca_province" || kind === "ca_prov_city"
      ? "ca"
      : "world";

  if (!atlasPromises[key]) {
    if (key === "world") {
      atlasPromises[key] = fetch(WORLD_ATLAS_URL)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((t) => decodeTopoJson(t, "countries", 3));
    } else if (key === "us") {
      atlasPromises[key] = fetch(US_ATLAS_URL)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((t) => decodeTopoJson(t, "states", 2));
    } else if (key === "ca") {
      atlasPromises[key] = fetch(CA_PROVINCES_GEO_URL)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((g) => decodeGeoJson(g, true));
    } else {
      atlasPromises[key] = fetch(CN_GEO_URL)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((g) => decodeGeoJson(g, false));
    }
  }
  return atlasPromises[key];
}

export function loadWorldAtlas() {
  return loadAtlas("world");
}

function buildPlaceSvg(features, placeId) {
  const meta = PLACE_META[placeId];
  if (!meta) return "";

  let bounds;
  let targetIds = new Set();

  if (meta.kind === "country" || meta.kind === "continent") {
    bounds = (CONTINENT_META[meta.continent] || CONTINENT_META.world).bounds;
    if (Array.isArray(meta.iso)) meta.iso.forEach((x) => targetIds.add(x));
    else if (meta.iso) targetIds.add(meta.iso);
  } else if (meta.kind === "world_city") {
    if (Array.isArray(meta.iso)) meta.iso.forEach((x) => targetIds.add(x));
    else if (meta.iso) targetIds.add(meta.iso);
    const parentFeat = typeof meta.iso === "string" ? features.find((f) => f.id === meta.iso) : null;
    const [dotLon, dotLat] = meta.dot || [0, 0];
    if (parentFeat) {
      // Frame around mainland/nearby rings only so overseas territories (e.g. French Guiana) don't skew the viewport
      const ringDist = (r) => {
        const [rMinLon, rMaxLon, rMinLat, rMaxLat] = computeRingsBbox([r]);
        const dx = dotLon < rMinLon ? rMinLon - dotLon : dotLon > rMaxLon ? dotLon - rMaxLon : 0;
        const dy = dotLat < rMinLat ? rMinLat - dotLat : dotLat > rMaxLat ? dotLat - rMaxLat : 0;
        return Math.hypot(dx, dy);
      };
      let localRings = parentFeat.rings.filter((r) => ringDist(r) <= 12);
      if (!localRings.length && parentFeat.rings.length) {
        localRings = [parentFeat.rings.reduce((best, r) => (ringDist(r) < ringDist(best) ? r : best))];
      }
      const [bMinLon, bMaxLon, bMinLat, bMaxLat] = localRings.length
        ? computeRingsBbox(localRings)
        : parentFeat.bbox;
      const lonSpan = bMaxLon - bMinLon;
      const latSpan = bMaxLat - bMinLat;
      // For sprawling countries (Russia, China, USA, etc.), frame regionally around the city
      if (lonSpan > 75 || latSpan > 50 || dotLon < bMinLon - 2 || dotLon > bMaxLon + 2) {
        bounds = [dotLon - 18, dotLon + 18, Math.max(-58, dotLat - 12), Math.min(78, dotLat + 12)];
      } else {
        const padLon = Math.max(3.5, lonSpan * 0.22);
        const padLat = Math.max(2.5, latSpan * 0.22);
        bounds = [bMinLon - padLon, bMaxLon + padLon, Math.max(-58, bMinLat - padLat), Math.min(78, bMaxLat + padLat)];
      }
    } else {
      bounds = [dotLon - 12, dotLon + 12, Math.max(-58, dotLat - 8), Math.min(78, dotLat + 8)];
    }
  } else if (meta.kind === "us_state") {
    bounds = meta.fips === "02" || meta.fips === "15" ? US_FULL_BOUNDS : US_BOUNDS;
    targetIds.add(meta.fips);
  } else if (meta.kind === "cn_province") {
    bounds = CN_BOUNDS;
    targetIds.add(meta.gbId);
  } else if (meta.kind === "ca_province") {
    bounds = CA_BOUNDS;
    targetIds.add(meta.geoName);
  } else if (meta.kind === "ca_prov_city") {
    targetIds.add(meta.geoName);
    const parentFeat = features.find((f) => f.id === meta.geoName);
    if (parentFeat) {
      const [bMinLon, bMaxLon, bMinLat, bMaxLat] = parentFeat.bbox;
      const padLon = Math.max(1.2, (bMaxLon - bMinLon) * 0.14);
      const padLat = Math.max(1.0, (bMaxLat - bMinLat) * 0.14);
      bounds = [bMinLon - padLon, bMaxLon + padLon, bMinLat - padLat, bMaxLat + padLat];
    } else {
      bounds = CA_BOUNDS;
    }
  } else {
    // City-level: zoom directly onto its parent state/province contour
    const isUsCity = meta.kind === "ca_city" || meta.kind === "us_city";
    const parentId = isUsCity ? meta.fips : meta.gbId;
    targetIds.add(parentId);
    const parentFeat = features.find((f) => f.id === parentId);
    if (isUsCity && meta.fips === "02") {
      // Alaska crosses the antimeridian, so clamp to main mainland/SE panhandle bounds
      bounds = [-172, -129, 51, 72];
    } else if (parentFeat) {
      const [bMinLon, bMaxLon, bMinLat, bMaxLat] = parentFeat.bbox;
      const padLon = Math.max(0.4, (bMaxLon - bMinLon) * 0.1);
      const padLat = Math.max(0.4, (bMaxLat - bMinLat) * 0.1);
      bounds = [bMinLon - padLon, bMaxLon + padLon, bMinLat - padLat, bMaxLat + padLat];
    } else {
      bounds = isUsCity ? US_BOUNDS : CN_BOUNDS;
    }
  }

  const [minLon, maxLon, minLat, maxLat] = bounds;
  const w = 220;
  const h = 124;
  const pad = 6;

  const midLatRad = (((minLat + maxLat) / 2) * Math.PI) / 180;
  const cosLat = Math.max(0.45, Math.cos(midLatRad));
  const spanX = (maxLon - minLon) * cosLat;
  const spanY = maxLat - minLat;
  const scale = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanY);
  const offsetX = (w - spanX * scale) / 2;
  const offsetY = (h - spanY * scale) / 2;

  const proj = (lon, lat) => [
    offsetX + (lon - minLon) * cosLat * scale,
    offsetY + (maxLat - lat) * scale,
  ];

  const ringToPath = (ring) => {
    let d = "";
    for (let i = 0; i < ring.length; i++) {
      const [lon, lat] = ring[i];
      if (i > 0 && Math.abs(lon - ring[i - 1][0]) > 180) {
        const [x, y] = proj(lon, lat);
        d += `M${x.toFixed(1)},${y.toFixed(1)}`;
        continue;
      }
      const [x, y] = proj(lon, lat);
      d += `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    }
    return d ? `${d}Z` : "";
  };

  let bgPaths = "";
  let fgPaths = "";
  let tMinLon = Infinity;
  let tMaxLon = -Infinity;
  let tMinLat = Infinity;
  let tMaxLat = -Infinity;
  for (const f of features) {
    const [bMinLon, bMaxLon, bMinLat, bMaxLat] = f.bbox;
    if (bMaxLon < minLon - 5 || bMinLon > maxLon + 5 || bMaxLat < minLat - 5 || bMinLat > maxLat + 5) {
      continue;
    }
    const isTarget = targetIds.has(f.id);
    let pathStr = "";
    for (const r of f.rings) {
      const p = ringToPath(r);
      if (p) pathStr += p;
    }
    if (!pathStr) continue;
    if (isTarget) {
      fgPaths += pathStr;
      if (bMinLon < tMinLon) tMinLon = bMinLon;
      if (bMaxLon > tMaxLon) tMaxLon = bMaxLon;
      if (bMinLat < tMinLat) tMinLat = bMinLat;
      if (bMaxLat > tMaxLat) tMaxLat = bMaxLat;
    } else {
      bgPaths += pathStr;
    }
  }

  let dotSvg = "";
  if (meta.dot) {
    let [cx, cy] = proj(meta.dot[0], meta.dot[1]);
    cx = Math.max(8, Math.min(w - 8, cx));
    cy = Math.max(8, Math.min(h - 8, cy));
    dotSvg = `<circle class="cmap-dot-ring" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5.5"/><circle class="cmap-dot" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="2.8"/>`;
  } else if (fgPaths && Number.isFinite(tMinLon)) {
    const [x1, y1] = proj(tMinLon, tMaxLat);
    const [x2, y2] = proj(tMaxLon, tMinLat);
    if (Math.abs(x2 - x1) < 9 || Math.abs(y2 - y1) < 9) {
      const cx = Math.max(8, Math.min(w - 8, (x1 + x2) / 2));
      const cy = Math.max(8, Math.min(h - 8, (y1 + y2) / 2));
      dotSvg = `<circle class="cmap-dot-ring" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5.5"/><circle class="cmap-dot" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="2.8"/>`;
    }
  }

  const clipId = `cmap-clip-${placeId.replace(/[^a-z0-9-]/gi, "")}`;
  const isCityKind =
    meta.kind === "ca_city" ||
    meta.kind === "gd_city" ||
    meta.kind === "us_city" ||
    meta.kind === "cn_city" ||
    meta.kind === "ca_prov_city" ||
    meta.kind === "world_city";
  const targetClass = isCityKind ? "cmap-target is-region" : "cmap-target";
  return `
    <svg class="cmap-svg" viewBox="0 0 ${w} ${h}" aria-hidden="true">
      <clipPath id="${clipId}"><rect x="0" y="0" width="${w}" height="${h}" rx="4"/></clipPath>
      <g clip-path="url(#${clipId})">
        <path class="cmap-land" d="${bgPaths}"/>
        ${fgPaths ? `<path class="${targetClass}" d="${fgPaths}"/>` : ""}
        ${dotSvg}
      </g>
    </svg>
  `;
}

let tooltipHandle = null;

export function initCountryMapTooltip(escapeHtml, renderFlagImg, getLeader = null) {
  if (tooltipHandle) return tooltipHandle;

  const card = document.createElement("div");
  card.className = "country-map-tip hidden";
  card.setAttribute("role", "tooltip");
  document.body.appendChild(card);

  let activeEl = null;
  let hideTimer = null;

  const hide = () => {
    card.classList.add("hidden");
    card.classList.remove("is-touch");
    activeEl = null;
  };

  const positionCard = (el) => {
    const rect = el.getBoundingClientRect();
    const tipRect = card.getBoundingClientRect();
    const pad = 12;
    const left = Math.max(
      pad,
      Math.min(window.innerWidth - tipRect.width - pad, rect.left + rect.width / 2 - tipRect.width / 2)
    );
    let top = rect.top - tipRect.height - 10;
    if (top < pad) {
      top = Math.min(window.innerHeight - tipRect.height - pad, rect.bottom + 10);
    }
    card.style.left = `${left.toFixed(1)}px`;
    card.style.top = `${top.toFixed(1)}px`;
  };

  const show = async (el, includeWikiLink = false) => {
    clearTimeout(hideTimer);
    const placeId = el?.dataset?.countryCode;
    const meta = placeId ? PLACE_META[placeId] : null;
    if (!meta) return;
    activeEl = el;

    const cachedSvg = svgCache.get(placeId);
    const isCity =
      meta.kind === "ca_city" ||
      meta.kind === "gd_city" ||
      meta.kind === "us_city" ||
      meta.kind === "cn_city" ||
      meta.kind === "ca_prov_city" ||
      meta.kind === "world_city";
    const flagHtml = meta.flagCode ? renderFlagImg(meta.flagCode) : "";
    const wikiUrl = buildPlaceWikiUrl(placeId, meta);
    const wikiLinkHtml =
      includeWikiLink && wikiUrl
        ? `<div class="tip-wiki-row"><a class="tip-wiki-link" href="${wikiUrl}" target="_blank" rel="noopener noreferrer">Wikipedia &nearr;</a></div>`
        : "";
    const leaderText = (typeof getLeader === "function" ? getLeader(placeId) : null) || meta.leader || "";
    const leaderHtml = leaderText
      ? `<div class="cmap-leader"><span class="cmap-leader-k">Leader</span><span class="cmap-leader-v">${escapeHtml(leaderText)}</span></div>`
      : "";
    const footerHtml = isCity
      ? `<div class="cmap-title is-city">
           <span class="cmap-title-left">${flagHtml}<span>${escapeHtml(meta.name)}</span></span>
           <span class="cmap-cont">${escapeHtml(meta.subtitle)}</span>
         </div>${wikiLinkHtml}`
      : `<div class="cmap-title">${flagHtml}<span>${escapeHtml(meta.name)}</span></div>
         <div class="cmap-meta"><strong>${escapeHtml(meta.subtitle)}</strong><span class="cmap-cont">${escapeHtml(meta.regionLabel)}</span></div>${leaderHtml}${wikiLinkHtml}`;
    card.innerHTML = `
      <div class="cmap-stage">${cachedSvg || `<div class="cmap-loading">Loading map…</div>`}</div>
      <div class="cmap-footer">${footerHtml}</div>
    `;
    card.classList.toggle("is-touch", Boolean(includeWikiLink));
    card.classList.remove("hidden");
    positionCard(el);

    if (!cachedSvg) {
      try {
        const features = await loadAtlas(meta.kind);
        const svg = buildPlaceSvg(features, placeId);
        svgCache.set(placeId, svg);
        if (activeEl === el && !card.classList.contains("hidden")) {
          const stage = card.querySelector(".cmap-stage");
          if (stage) stage.innerHTML = svg;
          positionCard(el);
        }
      } catch {
        const stage = card.querySelector(".cmap-stage");
        if (stage) stage.innerHTML = `<div class="cmap-loading">${escapeHtml(meta.regionLabel)}</div>`;
      }
    }
  };

  const canHover = () => window.matchMedia?.("(hover: hover) and (pointer: fine)").matches;
  let lastPointerType = "mouse";

  document.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch" || !canHover()) return;
    const el = e.target.closest(".country-mention[data-country-code]");
    if (el) show(el);
  });

  document.addEventListener("pointerout", (e) => {
    if (e.pointerType === "touch" || !canHover()) return;
    const el = e.target.closest(".country-mention[data-country-code]");
    if (el && el === activeEl) {
      hideTimer = setTimeout(hide, 80);
    }
  });

  document.addEventListener("focusin", (e) => {
    if (lastPointerType === "touch" || !canHover()) return;
    const el = e.target.closest?.(".country-mention[data-country-code]");
    if (el) show(el);
  });

  document.addEventListener("focusout", (e) => {
    if (lastPointerType === "touch" || !canHover()) return;
    if (e.relatedTarget && card.contains(e.relatedTarget)) return;
    const el = e.target.closest?.(".country-mention[data-country-code]");
    if (el && el === activeEl) hide();
  });

  document.addEventListener(
    "pointerdown",
    (e) => {
      lastPointerType = e.pointerType || "mouse";
      if (!card.contains(e.target) && !e.target.closest(".country-mention[data-country-code]") && activeEl) {
        hide();
      }
    },
    { passive: true }
  );

  document.addEventListener("click", (e) => {
    if (card.contains(e.target)) return;
    const el = e.target.closest(".country-mention[data-country-code]");
    if (!el) {
      if (activeEl) hide();
      return;
    }
    const isTouch = lastPointerType === "touch" || !canHover();
    if (!isTouch) {
      const placeId = el.dataset.countryCode;
      const meta = placeId ? PLACE_META[placeId] : null;
      const wikiUrl = buildPlaceWikiUrl(placeId, meta);
      if (wikiUrl) {
        e.preventDefault();
        e.stopPropagation();
        window.open(wikiUrl, "_blank", "noopener,noreferrer");
      }
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (activeEl === el && !card.classList.contains("hidden")) {
      hide();
    } else {
      show(el, true);
    }
  });

  window.addEventListener("scroll", hide, { passive: true });

  tooltipHandle = { show, hide };
  return tooltipHandle;
}
