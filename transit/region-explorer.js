/**
 * Region Explorer — Pearl River Delta Geographic Rail Map (MapLibre GL JS)
 * Features:
 * - WGS-84 OpenStreetMap rail layers aligned with minimalist Carto Positron / Dark Matter basemaps
 * - Semantic zoom: HSR + PRD Intercity stand out at regional zoom; city metro networks fade in cleanly as you zoom in
 * - Floating "Open [City] Schematic" prompt when zoomed into Guangzhou, Shenzhen, or Hong Kong
 * - Smooth enterFromSystem() ease-out camera transition from a city schematic to the full PRD overview
 */

import { escapeHtml } from "../shared/utils.js";
import { BASEMAP_STYLES, loadMapLibre } from "./maplibre-loader.js";

const PRD_DEFAULT = { center: [113.58, 22.84], zoom: 9.0 };

const LAYER_CONFIG = [
  { id: "hsr", label: "High-Speed Rail", colorLight: "#c43e2f", colorDark: "#ef6b57", system: null },
  { id: "intercity", label: "PRD Intercity", colorLight: "#2559a8", colorDark: "#5ca3ff", system: "gz-foshan" },
  { id: "metro-gz-foshan", label: "GZ–Foshan Metro", colorLight: "#d98218", colorDark: "#f2a649", system: "gz-foshan" },
  { id: "metro-shenzhen", label: "Shenzhen Metro", colorLight: "#0e8a52", colorDark: "#38d38d", system: "shenzhen" },
  { id: "metro-hong-kong", label: "Hong Kong MTR", colorLight: "#0071ce", colorDark: "#5ab2ff", system: "hong-kong" },
  { id: "conventional", label: "Conventional Mainline", colorLight: "#7c6f64", colorDark: "#9aa5b8", system: null },
];

const CITY_ZONES = [
  { id: "gz-foshan", label: "GZ–Foshan Schematic", bounds: [112.85, 22.85, 113.68, 23.48], minZoom: 9.8 },
  { id: "shenzhen", label: "Shenzhen Schematic", bounds: [113.76, 22.46, 114.48, 22.82], minZoom: 10.1 },
  { id: "hong-kong", label: "Hong Kong Schematic", bounds: [113.83, 22.16, 114.38, 22.52], minZoom: 10.2 },
];

export function createRegionExplorer(containerEl, { onOpenSystem }) {
  const mapEl = containerEl.querySelector("#region-map-canvas");
  const togglesEl = containerEl.querySelector("#region-layer-toggles");
  const cardEl = containerEl.querySelector("#region-info-card");
  const cityPromptEl = containerEl.querySelector("#region-city-prompt");
  const zoomInBtn = containerEl.querySelector("#btn-region-zoom-in");
  const zoomOutBtn = containerEl.querySelector("#btn-region-zoom-out");
  const resetBtn = containerEl.querySelector("#btn-region-reset");

  let map = null;
  let geoData = null;
  let currentTheme = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
  let appliedMapTheme = null;
  let initPromise = null;
  const visibleLayers = new Set(LAYER_CONFIG.map((l) => l.id));
  let prdUserRidesGeo = { type: "FeatureCollection", features: [] };
  let showMyRides = false;

  function renderLayerToggles() {
    const isDark = currentTheme === "dark";
    const baseChips = LAYER_CONFIG.map((cfg) => {
      const active = visibleLayers.has(cfg.id);
      const col = isDark ? cfg.colorDark : cfg.colorLight;
      return `
        <button type="button" class="region-toggle-chip${active ? " is-active" : ""}" data-layer="${escapeHtml(cfg.id)}">
          <span class="line-dot" style="background:${escapeHtml(col)}"></span>
          <span>${escapeHtml(cfg.label)}</span>
        </button>`;
    }).join("");

    const ridesCount = prdUserRidesGeo.features.length;
    const myRidesChip = ridesCount
      ? `<button type="button" class="region-toggle-chip region-toggle-chip--rides${showMyRides ? " is-active" : ""}" data-layer="my-rides">
           <span class="line-dot" style="background:${isDark ? "#fbbf24" : "#b45309"}"></span>
           <span>My Rides (${ridesCount})</span>
         </button>`
      : "";
    togglesEl.innerHTML = baseChips + myRidesChip;
  }

  function showRegionCard(props) {
    if (!props) {
      cardEl.classList.add("hidden");
      cardEl.innerHTML = "";
      return;
    }

    if (props.layer === "hub") {
      const systems = Array.isArray(props.systems)
        ? props.systems
        : typeof props.systems === "string"
        ? JSON.parse(props.systems)
        : [];
      const buttons = systems
        .filter((sid) => ["gz-foshan", "shenzhen", "hong-kong"].includes(sid))
        .map((sid) => {
          const labels = {
            "gz-foshan": "GZ–Foshan Metro & Intercity",
            shenzhen: "Shenzhen Metro",
            "hong-kong": "Hong Kong MTR",
          };
          return `<button type="button" class="transfer-jump-btn" data-open-system="${escapeHtml(sid)}" data-hub-id="${escapeHtml(props.id || "")}">
            <span>Open ${escapeHtml(labels[sid] || sid)}</span>
            <span aria-hidden="true">&rarr;</span>
          </button>`;
        })
        .join("");

      cardEl.innerHTML = `
        <div class="info-card" style="--card-line-color:var(--rail-accent)">
          <div class="info-card-bar"></div>
          <div class="info-card-head">
            <div class="info-card-titles">
              <div class="info-card-badges"><span class="cat-pill cat-pill--hub">PRD Rail Hub</span></div>
              <h3 class="info-card-title">${escapeHtml(props.name_en)}</h3>
              <div class="info-card-zh">${escapeHtml(props.name_zh || "")}</div>
            </div>
            <button type="button" class="info-close-btn" aria-label="Close">&times;</button>
          </div>
          <p class="region-card-desc">${escapeHtml(props.role || "")}</p>
          <div class="transfer-links">${buttons}</div>
        </div>`;
    } else {
      const cfg = LAYER_CONFIG.find((c) => c.id === props.layer);
      const col = currentTheme === "dark" ? cfg?.colorDark : cfg?.colorLight;
      const title = props.name_en || props.name_zh || cfg?.label || "Rail Corridor";
      const sub = props.name_en && props.name_zh ? props.name_zh : "";
      cardEl.innerHTML = `
        <div class="info-card" style="--card-line-color:${escapeHtml(col || "var(--rail-accent)")}">
          <div class="info-card-bar"></div>
          <div class="info-card-head">
            <div class="info-card-titles">
              <div class="info-card-badges">
                <span class="cat-pill">${escapeHtml(cfg?.label || props.layer)}</span>
                ${props.maxspeed ? `<span class="cat-pill">${escapeHtml(props.maxspeed)} km/h</span>` : ""}
              </div>
              <h3 class="info-card-title">${escapeHtml(title)}</h3>
              ${sub ? `<div class="info-card-zh">${escapeHtml(sub)}</div>` : ""}
            </div>
            <button type="button" class="info-close-btn" aria-label="Close">&times;</button>
          </div>
          ${
            cfg?.system
              ? `<div class="info-card-actions">
                   <button type="button" class="info-action-btn" data-open-system="${escapeHtml(cfg.system)}">
                     Explore ${escapeHtml(cfg.label.replace(" Metro", "").replace(" MTR", ""))} System &rarr;
                   </button>
                 </div>`
              : ""
          }
        </div>`;
    }

    cardEl.classList.remove("hidden");
    cardEl.querySelector(".info-close-btn")?.addEventListener("click", () => showRegionCard(null));
    cardEl.querySelectorAll("[data-open-system]").forEach((btn) => {
      btn.addEventListener("click", () => {
        onOpenSystem?.(btn.dataset.openSystem, btn.dataset.hubId || null);
      });
    });
  }

  function updateCitySchematicPrompt() {
    if (!map) return;
    const z = map.getZoom();
    const c = map.getCenter();
    const matched = CITY_ZONES.find(
      (zone) =>
        z >= zone.minZoom &&
        c.lng >= zone.bounds[0] &&
        c.lat >= zone.bounds[1] &&
        c.lng <= zone.bounds[2] &&
        c.lat <= zone.bounds[3]
    );

    if (!matched) {
      cityPromptEl.classList.add("hidden");
      return;
    }

    cityPromptEl.dataset.systemId = matched.id;
    cityPromptEl.innerHTML = `<span>${escapeHtml(matched.label)}</span> <span aria-hidden="true">&rarr;</span>`;
    cityPromptEl.classList.remove("hidden");
  }

  function addRailLayersToMap() {
    if (!map || !geoData) return;
    const isDark = currentTheme === "dark";

    if (!map.getSource("prd-rail")) {
      map.addSource("prd-rail", {
        type: "geojson",
        data: geoData,
      });
    }

    const colorFor = (id) => {
      const c = LAYER_CONFIG.find((l) => l.id === id);
      return isDark ? c.colorDark : c.colorLight;
    };

    const layerDefs = [
      {
        id: "rail-conventional",
        dataLayer: "conventional",
        paint: {
          "line-color": colorFor("conventional"),
          "line-width": ["interpolate", ["linear"], ["zoom"], 7.5, 1.1, 11, 2.2, 14, 3.2],
          "line-opacity": 0.65,
        },
      },
      {
        id: "rail-metro-gz-foshan",
        dataLayer: "metro-gz-foshan",
        paint: {
          "line-color": ["coalesce", ["get", "colour"], colorFor("metro-gz-foshan")],
          "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.8, 10.5, 2.0, 13, 3.6],
          // Semantic zoom: gently visible at macro PRD, rich & crisp when zoomed into Guangzhou-Foshan
          "line-opacity": ["interpolate", ["linear"], ["zoom"], 8.0, 0.25, 9.6, 0.72, 11.0, 0.94],
        },
      },
      {
        id: "rail-metro-shenzhen",
        dataLayer: "metro-shenzhen",
        paint: {
          "line-color": ["coalesce", ["get", "colour"], colorFor("metro-shenzhen")],
          "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.8, 10.5, 2.0, 13, 3.6],
          "line-opacity": ["interpolate", ["linear"], ["zoom"], 8.0, 0.25, 9.6, 0.72, 11.0, 0.94],
        },
      },
      {
        id: "rail-metro-hong-kong",
        dataLayer: "metro-hong-kong",
        paint: {
          "line-color": ["coalesce", ["get", "colour"], colorFor("metro-hong-kong")],
          "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.9, 10.5, 2.2, 13, 3.8],
          "line-opacity": ["interpolate", ["linear"], ["zoom"], 8.0, 0.3, 9.6, 0.76, 11.0, 0.96],
        },
      },
      {
        id: "rail-intercity",
        dataLayer: "intercity",
        paint: {
          "line-color": colorFor("intercity"),
          "line-width": ["interpolate", ["linear"], ["zoom"], 7.5, 2.1, 10.5, 3.2, 13, 4.4],
          "line-dasharray": [4, 2],
          "line-opacity": 0.92,
        },
      },
      {
        id: "rail-hsr-glow",
        dataLayer: "hsr",
        paint: {
          "line-color": colorFor("hsr"),
          "line-width": ["interpolate", ["linear"], ["zoom"], 7.5, 6.5, 11, 9.5],
          "line-opacity": isDark ? 0.28 : 0.18,
          "line-blur": 3,
        },
      },
      {
        id: "rail-hsr",
        dataLayer: "hsr",
        paint: {
          "line-color": colorFor("hsr"),
          "line-width": ["interpolate", ["linear"], ["zoom"], 7.5, 2.8, 10.5, 4.0, 13, 5.2],
          "line-opacity": 0.96,
        },
      },
    ];

    for (const def of layerDefs) {
      if (map.getLayer(def.id)) continue;
      map.addLayer({
        id: def.id,
        type: "line",
        source: "prd-rail",
        filter: ["==", ["get", "layer"], def.dataLayer],
        layout: {
          "line-cap": "round",
          "line-join": "round",
          visibility: visibleLayers.has(def.dataLayer) ? "visible" : "none",
        },
        paint: def.paint,
      });
    }

    // Major PRD hub circles + labels
    if (!map.getLayer("rail-hubs")) {
      map.addLayer({
        id: "rail-hubs",
        type: "circle",
        source: "prd-rail",
        filter: ["==", ["get", "layer"], "hub"],
        paint: {
          "circle-radius": ["case", ["==", ["get", "tier"], "major"], 6.5, 4.8],
          "circle-color": isDark ? "#161b24" : "#ffffff",
          "circle-stroke-color": isDark ? "#ef6b57" : "#a63a2b",
          "circle-stroke-width": ["case", ["==", ["get", "tier"], "major"], 2.8, 2.0],
        },
      });
    }

    if (!map.getLayer("rail-hub-labels")) {
      map.addLayer({
        id: "rail-hub-labels",
        type: "symbol",
        source: "prd-rail",
        filter: ["==", ["get", "layer"], "hub"],
        layout: {
          "text-field": ["get", "name_en"],
          "text-size": ["case", ["==", ["get", "tier"], "major"], 12, 10.5],
          "text-offset": [0, 1.25],
          "text-anchor": "top",
          "text-optional": true,
        },
        paint: {
          "text-color": isDark ? "#eef0f4" : "#181a1f",
          "text-halo-color": isDark ? "rgba(22, 27, 36, 0.92)" : "rgba(250, 248, 245, 0.92)",
          "text-halo-width": 1.6,
        },
      });
    }

    // Signed-in user's personally ridden PRD rail & ferry legs ("My Rides" overlay)
    if (!map.getSource("prd-my-rides")) {
      map.addSource("prd-my-rides", { type: "geojson", data: prdUserRidesGeo });
    }
    if (!map.getLayer("rail-my-rides")) {
      map.addLayer({
        id: "rail-my-rides",
        type: "line",
        source: "prd-my-rides",
        layout: {
          "line-cap": "round",
          "line-join": "round",
          visibility: showMyRides && prdUserRidesGeo.features.length ? "visible" : "none",
        },
        paint: {
          "line-color": isDark ? "#fbbf24" : "#b45309",
          "line-width": ["interpolate", ["linear"], ["zoom"], 8, 3.6, 12, 5.5],
          "line-opacity": 0.95,
        },
      });
    }
  }

  function syncLayerVisibility() {
    if (!map) return;
    for (const cfg of LAYER_CONFIG) {
      const vis = visibleLayers.has(cfg.id) ? "visible" : "none";
      const ids = cfg.id === "hsr" ? ["rail-hsr", "rail-hsr-glow"] : [`rail-${cfg.id}`];
      for (const lid of ids) {
        if (map.getLayer(lid)) {
          map.setLayoutProperty(lid, "visibility", vis);
        }
      }
    }
    if (map.getLayer("rail-my-rides")) {
      map.setLayoutProperty(
        "rail-my-rides",
        "visibility",
        showMyRides && prdUserRidesGeo.features.length ? "visible" : "none"
      );
    }
  }

  async function ensureInit() {
    if (map) return map;
    if (initPromise) return initPromise;

    initPromise = (async () => {
      const [maplibregl, geoResp] = await Promise.all([
        loadMapLibre(),
        fetch("./data/region-prd.json"),
      ]);
      geoData = await geoResp.json();
      renderLayerToggles();

      map = new maplibregl.Map({
        container: mapEl,
        style: BASEMAP_STYLES[currentTheme],
        center: PRD_DEFAULT.center,
        zoom: PRD_DEFAULT.zoom,
        minZoom: 7.2,
        maxZoom: 15,
        attributionControl: false,
      });

      map.addControl(
        new maplibregl.AttributionControl({
          compact: true,
          customAttribution: "© OSM",
        }),
        "bottom-left"
      );

      await new Promise((resolve) => map.once("load", resolve));
      appliedMapTheme = currentTheme;
      addRailLayersToMap();

      // Re-attach custom rail source & layers reliably whenever MapLibre completes a style reload
      const ensureRailLayers = () => {
        if (!map || !geoData) return;
        if (map.isStyleLoaded() && !map.getSource("prd-rail")) {
          addRailLayersToMap();
        }
      };
      map.on("style.load", ensureRailLayers);
      map.on("styledata", ensureRailLayers);
      map.on("idle", ensureRailLayers);

      const interactiveLayers = [
        "rail-hubs",
        "rail-hsr",
        "rail-intercity",
        "rail-metro-gz-foshan",
        "rail-metro-shenzhen",
        "rail-metro-hong-kong",
        "rail-conventional",
      ];

      for (const lid of interactiveLayers) {
        map.on("mouseenter", lid, () => {
          map.getCanvas().style.cursor = "pointer";
        });
        map.on("mouseleave", lid, () => {
          map.getCanvas().style.cursor = "";
        });
      }

      map.on("click", (e) => {
        const hitLayers = interactiveLayers.filter((l) => map.getLayer(l));
        const features = map.queryRenderedFeatures(e.point, { layers: hitLayers });
        if (!features.length) {
          showRegionCard(null);
          return;
        }
        // Prioritize hub hits over line hits
        const hubFeat = features.find((f) => f.properties?.layer === "hub");
        showRegionCard((hubFeat || features[0]).properties);
      });

      map.on("moveend", updateCitySchematicPrompt);
      updateCitySchematicPrompt();
      return map;
    })();

    return initPromise;
  }

  togglesEl.addEventListener("click", (e) => {
    const btn = e.target.closest(".region-toggle-chip[data-layer]");
    if (!btn) return;
    const id = btn.dataset.layer;
    if (id === "my-rides") {
      showMyRides = !showMyRides;
      renderLayerToggles();
      syncLayerVisibility();
      return;
    }
    if (visibleLayers.has(id)) {
      visibleLayers.delete(id);
    } else {
      visibleLayers.add(id);
    }
    renderLayerToggles();
    syncLayerVisibility();
  });

  cityPromptEl.addEventListener("click", () => {
    const sid = cityPromptEl.dataset.systemId;
    if (sid) onOpenSystem?.(sid, null);
  });

  zoomInBtn?.addEventListener("click", () => map?.zoomIn({ duration: 240 }));
  zoomOutBtn?.addEventListener("click", () => map?.zoomOut({ duration: 240 }));
  resetBtn?.addEventListener("click", () => {
    map?.easeTo({
      center: PRD_DEFAULT.center,
      zoom: PRD_DEFAULT.zoom,
      duration: 500,
      easing: (t) => 1 - Math.pow(1 - t, 3),
    });
  });

  function applyMapStyleForTheme() {
    if (!map || appliedMapTheme === currentTheme) return;
    appliedMapTheme = currentTheme;
    map.setStyle(BASEMAP_STYLES[currentTheme], { diff: false });
    map.once("style.load", () => {
      if (!map.getSource("prd-rail")) addRailLayersToMap();
    });
  }

  renderLayerToggles();

  return {
    preload() {
      // Soft preload MapLibre + GeoJSON when idle so zoom-out transition feels instant
      return ensureInit().catch(() => {});
    },
    async prepareForMorph({ center = null, zoom = null } = {}) {
      await ensureInit();
      map.resize();
      if (appliedMapTheme !== currentTheme) {
        applyMapStyleForTheme();
      } else if (map.isStyleLoaded() && !map.getSource("prd-rail")) {
        addRailLayersToMap();
      }
      map.jumpTo({
        center: center || PRD_DEFAULT.center,
        zoom: typeof zoom === "number" ? zoom : PRD_DEFAULT.zoom,
      });
      updateCitySchematicPrompt();
      return true;
    },
    easeToOverview(duration = 680) {
      if (!map) return;
      map.easeTo({
        center: PRD_DEFAULT.center,
        zoom: PRD_DEFAULT.zoom,
        duration,
        easing: (t) => 1 - Math.pow(1 - t, 3),
      });
    },
    projectPoint(lonLat) {
      if (!map || !Array.isArray(lonLat)) return null;
      return map.project(lonLat);
    },
    getView() {
      if (!map) return null;
      const c = map.getCenter();
      return { center: [c.lng, c.lat], zoom: map.getZoom() };
    },
    getMapRect() {
      return mapEl.getBoundingClientRect();
    },
    async show({ center = null, zoom = null, easeOutFromSystem = null } = {}) {
      await ensureInit();
      map.resize();
      if (appliedMapTheme !== currentTheme) {
        applyMapStyleForTheme();
      } else if (map.isStyleLoaded() && !map.getSource("prd-rail")) {
        addRailLayersToMap();
      }
      if (easeOutFromSystem) {
        // Start framed on the city we just zoomed out of, then glide smoothly out to full PRD
        map.jumpTo({
          center: easeOutFromSystem.geo_center || PRD_DEFAULT.center,
          zoom: Math.max(9.8, (easeOutFromSystem.geo_zoom || 10.6) - 0.3),
        });
        requestAnimationFrame(() => {
          map.easeTo({
            center: PRD_DEFAULT.center,
            zoom: PRD_DEFAULT.zoom,
            duration: 900,
            easing: (t) => 1 - Math.pow(1 - t, 3),
          });
        });
      } else if (center) {
        map.easeTo({ center, zoom: zoom || 11.2, duration: 550 });
      }
      updateCitySchematicPrompt();
    },
    setTheme(theme) {
      const next = theme === "dark" ? "dark" : "light";
      if (next === currentTheme) return;
      currentTheme = next;
      renderLayerToggles();
      // Only reload MapLibre style immediately when Region view is visible; otherwise defer to show()
      if (map && !containerEl.classList.contains("hidden")) {
        applyMapStyleForTheme();
      }
    },
    setUserTrips(trips = []) {
      const inPrd = (lon, lat) =>
        typeof lon === "number" &&
        typeof lat === "number" &&
        lon >= 111.8 &&
        lon <= 114.9 &&
        lat >= 21.9 &&
        lat <= 24.1;
      const buildCurvedCoords = (lon1, lat1, lon2, lat2, curvature) => {
        const cosLat = Math.max(0.2, Math.cos((((lat1 + lat2) / 2) * Math.PI) / 180));
        const dx = (lon2 - lon1) * cosLat;
        const dy = lat2 - lat1;
        const dist = Math.hypot(dx, dy);
        if (dist < 0.0005) return [[lon1, lat1], [lon2, lat2]];
        // Directed left-hand normal so reverse trips bend to the opposite side
        const cx = (lon1 + lon2) / 2 + ((-dy / dist) * dist * curvature) / cosLat;
        const cy = (lat1 + lat2) / 2 + (dx / dist) * dist * curvature;
        const pts = [];
        for (let i = 0; i <= 24; i++) {
          const u = i / 24;
          const inv = 1 - u;
          pts.push([
            Math.round((inv * inv * lon1 + 2 * inv * u * cx + u * u * lon2) * 10000) / 10000,
            Math.round((inv * inv * lat1 + 2 * inv * u * cy + u * u * lat2) * 10000) / 10000,
          ]);
        }
        return pts;
      };
      const dirCursor = new Map();
      const feats = [];
      for (const t of trips || []) {
        if (t.mode === "flight") continue;
        if (!inPrd(t.from_lon, t.from_lat) || !inPrd(t.to_lon, t.to_lat)) continue;
        const dirKey = `${t.mode}:${t.from_code}->${t.to_code}`;
        const k = dirCursor.get(dirKey) || 0;
        dirCursor.set(dirKey, k + 1);
        const base = t.mode === "ferry" ? 0.22 : 0.16;
        const step = t.mode === "ferry" ? 0.095 : 0.085;
        const curvature = base + (step * k) / (1 + 0.12 * k);
        feats.push({
          type: "Feature",
          properties: {
            layer: "my-rides",
            name_en: `${t.from_name || t.from_code} → ${t.to_name || t.to_code}`,
            name_zh: t.number || t.carrier,
          },
          geometry: {
            type: "LineString",
            coordinates: buildCurvedCoords(t.from_lon, t.from_lat, t.to_lon, t.to_lat, curvature),
          },
        });
      }
      prdUserRidesGeo = { type: "FeatureCollection", features: feats };
      renderLayerToggles();
      if (map && map.getSource("prd-my-rides")) {
        map.getSource("prd-my-rides").setData(prdUserRidesGeo);
        syncLayerVisibility();
      }
    },
  };
}
