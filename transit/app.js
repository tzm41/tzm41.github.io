/**
 * Standalone Transit Explorer (/transit/)
 * - Public views: System Explorer (default) & PRD Geographic Region Explorer
 * - Private signed-in view: My Travel 3D Globe & Passport Logbook (per-user via /user/travel)
 * - Seamlessly zooms out past full-network fit from any System Schematic into the PRD Region Map
 */

import { syncThemeColorMeta } from "../shared/utils.js";
import { initAuth, isSignedIn, setPreference } from "../shared/auth.js";
import { attachSvgPanZoom } from "./pan-zoom.js";
import { renderSchematic } from "./schematic-renderer.js";
import { createSystemExplorer } from "./system-explorer.js";
import { createRegionExplorer } from "./region-explorer.js";
import { createTravelExplorer } from "./travel-explorer.js";
import { createTravelStore } from "./travel-store.js";
import { createTravelImportModal } from "./travel-import-modal.js";
import { renderLineInfoCard, renderStationInfoCard, hideInfoCard } from "./info-card.js";
import { createMorphController, prefersReducedMotion } from "./morph-transition.js";

const modeTabsEl = document.getElementById("mode-tabs");
const travelTabBtn = document.getElementById("btn-tab-travel");
const sysSwitcherEl = document.getElementById("system-switcher");
const themeBtn = document.getElementById("btn-rail-theme");
const authMountEl = document.getElementById("auth-mount");

const systemViewEl = document.getElementById("view-system");
const regionViewEl = document.getElementById("view-region");
const travelViewEl = document.getElementById("view-travel");
const railMainEl = document.querySelector(".rail-main");
const sidebarEl = document.getElementById("system-sidebar");
const mobileSheetBtn = document.getElementById("btn-mobile-sheet");

const stageEl = document.getElementById("schematic-stage");
const mountEl = document.getElementById("schematic-mount");
const infoMountEl = document.getElementById("system-info-card");
const zoomHintEl = document.getElementById("zoom-out-hint");
const zoomHintFillEl = document.getElementById("zoom-out-hint-fill");
const importModalEl = document.getElementById("import-modal");

const systemCache = new Map();
let indexData = null;
let currentView = "system"; // "system" | "region" | "travel"
let currentSystemId = "gz-foshan";
let currentSystemData = null;
let selectedLineId = null;
let selectedStationId = null;
let schematicApi = null;
let panZoomApi = null;
let isTransitioning = false;

/* ---------- Theme Sync ---------- */
const mediaDark = window.matchMedia?.("(prefers-color-scheme: dark)");

function getThemePref() {
  try {
    return localStorage.getItem("briefing-theme") || "system";
  } catch {
    return "system";
  }
}

function resolveTheme(pref) {
  if (pref === "light" || pref === "dark") return pref;
  return mediaDark?.matches ? "dark" : "light";
}

function applyTheme(pref, { persist = false } = {}) {
  const valid = ["system", "light", "dark"].includes(pref) ? pref : "system";
  if (persist) {
    try {
      localStorage.setItem("briefing-theme", valid);
    } catch {
      // ignore
    }
  }
  const resolved = resolveTheme(valid);
  document.documentElement.setAttribute("data-theme", resolved);
  syncThemeColorMeta(resolved);
  themeBtn.textContent = valid === "system" ? "Auto" : valid === "dark" ? "Dark" : "Light";
  themeBtn.title = `Theme: ${valid} (click to cycle)`;
  regionExplorer.setTheme(resolved);
  travelExplorer.setTheme(resolved);
}

/* ---------- URL Sync ---------- */
function syncUrl() {
  const url = new URL(location.href);
  const defaultSys = indexData?.default_system || "gz-foshan";
  const isDefaultState =
    currentView === "system" &&
    currentSystemId === defaultSys &&
    !selectedLineId &&
    !selectedStationId;

  if (isDefaultState) {
    url.searchParams.delete("view");
    url.searchParams.delete("system");
    url.searchParams.delete("line");
    url.searchParams.delete("station");
  } else {
    url.searchParams.set("view", currentView);
    if (currentView === "system") {
      url.searchParams.set("system", currentSystemId);
      if (selectedLineId) url.searchParams.set("line", selectedLineId);
      else url.searchParams.delete("line");
      if (selectedStationId) url.searchParams.set("station", selectedStationId);
      else url.searchParams.delete("station");
    } else {
      url.searchParams.delete("system");
      url.searchParams.delete("line");
      url.searchParams.delete("station");
    }
  }
  history.replaceState(null, "", url);
}

/* ---------- Explorers & Private Travel Store ---------- */
const travelStore = createTravelStore();
const morphCtrl = createMorphController(railMainEl);
let viewSwitchSeq = 0;
let wheelAbsorbUntil = 0;

// Absorb leftover trackpad/mouse wheel inertia during morph & briefly after zoom-out handoff
// so the final scroll ticks don't keep zooming MapLibre out past the PRD overview.
railMainEl.addEventListener(
  "wheel",
  (e) => {
    if (performance.now() < wheelAbsorbUntil) {
      e.preventDefault();
      e.stopPropagation();
    }
  },
  { capture: true, passive: false }
);

const systemExplorer = createSystemExplorer(sidebarEl, {
  onSelectLine(lineId) {
    selectLine(lineId, { focus: true });
    sidebarEl.classList.remove("is-open");
  },
  onSelectStation(stationId) {
    selectStation(stationId, { focus: true });
    sidebarEl.classList.remove("is-open");
  },
});

const regionExplorer = createRegionExplorer(regionViewEl, {
  async onOpenSystem(systemId, stationId = null) {
    await switchView("system", { systemId, stationId });
  },
});

const importModal = createTravelImportModal(importModalEl, {
  getExistingTrips: () => travelStore.getTrips(),
  async onSaveTrips(mergedTrips) {
    await travelStore.save(mergedTrips);
  },
  async onClearTrips() {
    await travelStore.clearAll();
  },
});

const travelExplorer = createTravelExplorer(travelViewEl, {
  onOpenImport: () => importModal.open(),
  onJumpPrd: (trip) => {
    const center =
      typeof trip.from_lon === "number" && typeof trip.to_lon === "number"
        ? [(trip.from_lon + trip.to_lon) / 2, (trip.from_lat + trip.to_lat) / 2]
        : null;
    switchView("region", { center, zoom: 10.2 });
  },
});

travelStore.subscribe(({ trips }) => {
  travelExplorer.setTrips(trips);
  regionExplorer.setUserTrips(trips);
});

async function loadSystemData(systemId) {
  if (systemCache.has(systemId)) return systemCache.get(systemId);
  const resp = await fetch(`./data/systems/${encodeURIComponent(systemId)}.json`);
  if (!resp.ok) throw new Error(`Failed to load system ${systemId}`);
  const data = await resp.json();
  systemCache.set(systemId, data);
  return data;
}

function clearSelection() {
  selectedLineId = null;
  selectedStationId = null;
  schematicApi?.setSelection({ lineId: null, stationId: null });
  systemExplorer.setSelection({ lineId: null, stationId: null });
  hideInfoCard(infoMountEl);
  syncUrl();
}

function selectLine(lineId, { focus = false } = {}) {
  if (!currentSystemData) return;
  if (selectedLineId === lineId && !selectedStationId) {
    clearSelection();
    return;
  }
  const line = currentSystemData.lines.find((l) => l.id === lineId);
  if (!line) return;

  selectedLineId = lineId;
  selectedStationId = null;
  schematicApi?.setSelection({ lineId, stationId: null });
  systemExplorer.setSelection({ lineId, stationId: null });

  if (focus) {
    const b = schematicApi?.getLineBounds(lineId);
    if (b) panZoomApi?.focusBox(b.x, b.y, b.w, b.h);
  }

  renderLineInfoCard(infoMountEl, currentSystemData, line, {
    onSelectStation: (sid) => selectStation(sid, { focus: true }),
    onViewRegion: ({ center, zoom }) => switchView("region", { center, zoom }),
    onClose: clearSelection,
  });
  syncUrl();
}

function selectStation(stationId, { focus = false } = {}) {
  if (!currentSystemData) return;
  const st = currentSystemData.stations.find((s) => s.id === stationId);
  if (!st) return;

  selectedStationId = stationId;
  selectedLineId = null;
  schematicApi?.setSelection({ lineId: null, stationId });
  systemExplorer.setSelection({ lineId: null, stationId });

  if (focus) {
    const pt = schematicApi?.getStationPoint(stationId);
    if (pt) {
      const targetZoom = currentSystemData.stations.length > 220 ? 3.2 : 2.2;
      panZoomApi?.focusPoint(pt[0], pt[1], targetZoom);
    }
  }

  renderStationInfoCard(infoMountEl, currentSystemData, st, {
    onSelectLine: (lid) => selectLine(lid, { focus: true }),
    onJumpSystem: (targetSys, targetSt) => switchView("system", { systemId: targetSys, stationId: targetSt }),
    onViewRegion: ({ center, zoom }) => switchView("region", { center, zoom }),
    onClose: clearSelection,
  });
  syncUrl();
}

function updateZoomOutHint(progress) {
  if (progress <= 0.05) {
    zoomHintEl.classList.remove("is-visible");
    zoomHintFillEl.style.width = "0%";
    return;
  }
  zoomHintEl.classList.add("is-visible");
  zoomHintFillEl.style.width = `${Math.round(progress * 100)}%`;
}

async function mountSystem(systemId, { initialLine = null, initialStation = null } = {}) {
  currentSystemId = systemId;
  sysSwitcherEl.querySelectorAll("[data-system-id]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.systemId === systemId);
  });

  if (panZoomApi) {
    panZoomApi.destroy();
    panZoomApi = null;
  }
  updateZoomOutHint(0);
  hideInfoCard(infoMountEl);

  const data = await loadSystemData(systemId);
  currentSystemData = data;
  systemExplorer.setSystem(data);

  schematicApi = renderSchematic(mountEl, data, {
    onLineClick: (lid) => selectLine(lid, { focus: false }),
    onStationClick: (sid) => selectStation(sid, { focus: false }),
    onClear: clearSelection,
  });

  panZoomApi = attachSvgPanZoom(stageEl, schematicApi.svg, {
    onZoomOutProgress: updateZoomOutHint,
    async onZoomOutTrigger() {
      if (isTransitioning || currentView !== "system") return;
      isTransitioning = true;
      wheelAbsorbUntil = performance.now() + 1400;
      updateZoomOutHint(0);
      try {
        await switchView("region", { easeOutFromSystem: currentSystemData });
      } finally {
        wheelAbsorbUntil = Math.max(wheelAbsorbUntil, performance.now() + 450);
        isTransitioning = false;
      }
    },
  });

  if (initialStation) {
    selectStation(initialStation, { focus: true });
  } else if (initialLine) {
    selectLine(initialLine, { focus: true });
  } else {
    selectedLineId = null;
    selectedStationId = null;
    syncUrl();
  }
}

async function switchView(
  nextView,
  { systemId = null, lineId = null, stationId = null, center = null, zoom = null, easeOutFromSystem = null } = {}
) {
  if (nextView === "travel" && !isSignedIn()) {
    nextView = "system";
  }
  const prevView = currentView;
  const seq = ++viewSwitchSeq;
  morphCtrl.cancel();

  currentView = nextView;
  modeTabsEl.querySelectorAll("[data-view]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === nextView);
  });
  sysSwitcherEl.classList.toggle("hidden", nextView !== "system");
  mobileSheetBtn.classList.toggle("hidden", nextView === "region");
  mobileSheetBtn.textContent = nextView === "travel" ? "Logbook" : "Lines";

  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  const allowMorph = !prefersReducedMotion();

  // Morph Case 1: System Schematic -> PRD Region Geographic Map
  if (
    allowMorph &&
    prevView === "system" &&
    nextView === "region" &&
    currentSystemData?.schematic?.nodeGeo &&
    schematicApi?.svg
  ) {
    sidebarEl.classList.remove("is-open");
    travelViewEl.classList.add("hidden");
    // Un-hide region view at opacity 0 so MapLibre can measure full dimensions and project accurately
    regionViewEl.style.opacity = "0";
    regionViewEl.classList.remove("hidden");

    const targetCenter = center || currentSystemData.geo_center;
    const targetZoom =
      typeof zoom === "number"
        ? zoom
        : currentSystemData.geo_zoom || 10.6;

    try {
      await regionExplorer.prepareForMorph({ center: targetCenter, zoom: targetZoom });
    } catch {
      // Fallback to normal switch if MapLibre fails to init
    }
    if (seq !== viewSwitchSeq) return;

    const morphed = await morphCtrl.run({
      direction: "to-region",
      systemData: currentSystemData,
      svgEl: schematicApi.svg,
      projectGeo: regionExplorer.projectPoint,
      mapRect: regionExplorer.getMapRect(),
      systemViewEl,
      regionViewEl,
      isDark,
    });
    if (seq !== viewSwitchSeq) return;

    systemViewEl.classList.add("hidden");
    regionViewEl.classList.remove("hidden");
    regionViewEl.style.opacity = "";

    if (!morphed) {
      await regionExplorer.show({ center: targetCenter, zoom: targetZoom });
    }
    syncUrl();
    return;
  }

  // Morph Case 2: PRD Region Geographic Map -> System Schematic
  if (allowMorph && prevView === "region" && nextView === "system") {
    const mapRect = regionExplorer.getMapRect();
    const regionView = regionExplorer.getView();
    if (mapRect?.width) {
      travelViewEl.classList.add("hidden");
      const targetSys = systemId || currentSystemId;
      // Un-hide system view at opacity 0 so SVG mounts with accurate final layout geometry
      systemViewEl.style.opacity = "0";
      systemViewEl.classList.remove("hidden");

      if (targetSys !== currentSystemId || !currentSystemData) {
        await mountSystem(targetSys);
      } else {
        panZoomApi?.reset({ immediate: true });
      }
      if (seq !== viewSwitchSeq) return;

      // Preserve the user's geographic zoom level and focal area on the schematic
      // by matching the exact pixel-to-schematic-unit scale of the stations currently visible on screen.
      if (!stationId && !lineId && regionView && currentSystemData?.stations?.length && schematicApi?.svg) {
        const visible = [];
        const [rlon, rlat] = regionView.center;
        const cosLat = Math.cos((rlat * Math.PI) / 180);
        let nearest = null;
        for (const st of currentSystemData.stations) {
          if (!Array.isArray(st.geo)) continue;
          const pt = regionExplorer.projectPoint(st.geo);
          if (!pt) continue;
          const dGeo = Math.hypot((st.geo[0] - rlon) * cosLat, st.geo[1] - rlat);
          if (!nearest || dGeo < nearest.dGeo) nearest = { st, dGeo };
          if (pt.x >= 0 && pt.x <= mapRect.width && pt.y >= 0 && pt.y <= mapRect.height) {
            visible.push({ st, pt, dGeo });
          }
        }

        const svgRect = schematicApi.svg.getBoundingClientRect();
        const [, , vbW, vbH] = currentSystemData.schematic.viewBox || [0, 0, 1000, 1000];
        const baseScale = Math.min(svgRect.width / vbW, svgRect.height / vbH);

        if (visible.length >= 2 && baseScale > 0) {
          let minPx = Infinity, maxPx = -Infinity, minPy = Infinity, maxPy = -Infinity;
          let minSx = Infinity, maxSx = -Infinity, minSy = Infinity, maxSy = -Infinity;
          for (const { st, pt } of visible) {
            if (pt.x < minPx) minPx = pt.x;
            if (pt.x > maxPx) maxPx = pt.x;
            if (pt.y < minPy) minPy = pt.y;
            if (pt.y > maxPy) maxPy = pt.y;
            if (st.x < minSx) minSx = st.x;
            if (st.x > maxSx) maxSx = st.x;
            if (st.y < minSy) minSy = st.y;
            if (st.y > maxSy) maxSy = st.y;
          }
          const pxSpan = Math.hypot(maxPx - minPx, maxPy - minPy);
          const schSpan = Math.hypot(maxSx - minSx, maxSy - minSy);
          if (pxSpan > 24 && schSpan > 12) {
            const desiredScale = pxSpan / schSpan;
            const targetZoom = Math.min(7, Math.max(1, desiredScale / baseScale));
            if (targetZoom > 1.06) {
              // Center on the visible stations closest to the MapLibre viewport center
              visible.sort((a, b) => a.dGeo - b.dGeo);
              const top = visible.slice(0, 4).filter((r) => r.dGeo <= visible[0].dGeo + 0.06);
              let wSum = 0;
              let cx = 0;
              let cy = 0;
              for (const { st, dGeo } of top) {
                const w = 1 / Math.max(0.002, dGeo);
                cx += st.x * w;
                cy += st.y * w;
                wSum += w;
              }
              panZoomApi?.setViewImmediate(cx / wSum, cy / wSum, targetZoom);
            }
          }
        } else if (nearest && nearest.dGeo <= 0.12) {
          // Zoomed very tightly onto a single station
          const baseZoom = currentSystemData.geo_zoom || 10.6;
          const targetZoom = Math.min(7, Math.max(2.2, Math.pow(2, regionView.zoom - baseZoom + 1)));
          panZoomApi?.setViewImmediate(nearest.st.x, nearest.st.y, targetZoom);
        }
      }

      if (currentSystemData?.schematic?.nodeGeo && schematicApi?.svg) {
        await morphCtrl.run({
          direction: "to-system",
          systemData: currentSystemData,
          svgEl: schematicApi.svg,
          projectGeo: regionExplorer.projectPoint,
          mapRect,
          systemViewEl,
          regionViewEl,
          isDark,
        });
        if (seq !== viewSwitchSeq) return;
      }

      regionViewEl.classList.add("hidden");
      systemViewEl.classList.remove("hidden");
      systemViewEl.style.opacity = "";

      if (stationId) {
        selectStation(stationId, { focus: true });
      } else if (lineId) {
        selectLine(lineId, { focus: true });
      }
      syncUrl();
      return;
    }
  }

  // Standard instant switch (initial boot, Travel tab, or reduced-motion)
  systemViewEl.classList.toggle("hidden", nextView !== "system");
  regionViewEl.classList.toggle("hidden", nextView !== "region");
  travelViewEl.classList.toggle("hidden", nextView !== "travel");

  if (nextView === "system") {
    const targetSys = systemId || currentSystemId;
    if (targetSys !== currentSystemId || !currentSystemData) {
      await mountSystem(targetSys, { initialLine: lineId, initialStation: stationId });
    } else if (stationId) {
      selectStation(stationId, { focus: true });
    } else if (lineId) {
      selectLine(lineId, { focus: true });
    }
    syncUrl();
  } else if (nextView === "region") {
    sidebarEl.classList.remove("is-open");
    await regionExplorer.show({ center, zoom, easeOutFromSystem });
    syncUrl();
  } else if (nextView === "travel") {
    sidebarEl.classList.remove("is-open");
    await travelStore.load();
    await travelExplorer.show();
    syncUrl();
  }
}

function handleAuthStateChange(user) {
  const signedIn = Boolean(user);
  travelTabBtn.classList.toggle("hidden", !signedIn);

  if (signedIn) {
    travelStore.load().catch(() => {});
  } else {
    travelStore.resetMemory();
    importModal.close();
    if (currentView === "travel") {
      switchView("system");
    }
  }
}

/* ---------- Wiring & Boot ---------- */
modeTabsEl.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-view]");
  if (!btn || btn.dataset.view === currentView) return;
  switchView(btn.dataset.view, {
    easeOutFromSystem: btn.dataset.view === "region" ? currentSystemData : null,
  });
});

sysSwitcherEl.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-system-id]");
  if (!btn || btn.dataset.systemId === currentSystemId) return;
  mountSystem(btn.dataset.systemId);
});

themeBtn.addEventListener("click", () => {
  const order = ["system", "light", "dark"];
  const cur = getThemePref();
  const next = order[(order.indexOf(cur) + 1) % order.length];
  applyTheme(next, { persist: true });
  setPreference("theme", next);
});

mediaDark?.addEventListener?.("change", () => {
  if (getThemePref() === "system") applyTheme("system");
});

document.getElementById("btn-zoom-in").addEventListener("click", () => panZoomApi?.zoomBy(1.32));
document.getElementById("btn-zoom-out").addEventListener("click", () => panZoomApi?.zoomBy(1 / 1.32));
document.getElementById("btn-zoom-reset").addEventListener("click", () => panZoomApi?.reset());
document.getElementById("btn-zoom-region").addEventListener("click", () => {
  switchView("region", { easeOutFromSystem: currentSystemData });
});

const EN_LABEL_PREF_KEY = "transit_hide_en_labels";
const toggleEnBtn = document.getElementById("btn-toggle-en");
function applyHideEnLabels(hide, { persist = false } = {}) {
  stageEl?.classList.toggle("hide-en-labels", hide);
  if (toggleEnBtn) {
    toggleEnBtn.classList.toggle("is-active", !hide);
    toggleEnBtn.setAttribute("aria-pressed", String(!hide));
    toggleEnBtn.title = hide ? "Show English labels on map" : "Hide English labels on map";
  }
  if (persist) {
    try {
      localStorage.setItem(EN_LABEL_PREF_KEY, hide ? "1" : "0");
    } catch {}
  }
}
if (toggleEnBtn) {
  let initialHide = false;
  try {
    initialHide = localStorage.getItem(EN_LABEL_PREF_KEY) === "1";
  } catch {}
  applyHideEnLabels(initialHide);
  toggleEnBtn.addEventListener("click", () => {
    const nextHide = !stageEl?.classList.contains("hide-en-labels");
    applyHideEnLabels(nextHide, { persist: true });
  });
}

mobileSheetBtn.addEventListener("click", () => {
  if (currentView === "travel") {
    travelExplorer.toggleMobileSheet();
  } else {
    sidebarEl.classList.toggle("is-open");
  }
});

async function boot() {
  applyTheme(getThemePref());

  // Initialize standalone Google SSO widget (no Briefings/Bookmarks chrome)
  initAuth({
    mountEl: authMountEl,
    showBookmarksLink: false,
    signInHint: "Sign in to unlock your private My Travel map & CSV logbook.",
    onAuthChange: handleAuthStateChange,
    onPreferencesApplied(prefs) {
      if (prefs?.theme && ["system", "light", "dark"].includes(prefs.theme)) {
        applyTheme(prefs.theme, { persist: true });
      }
    },
  });

  const signedInOnBoot = isSignedIn();
  travelTabBtn.classList.toggle("hidden", !signedInOnBoot);
  if (signedInOnBoot) {
    travelStore.load().catch(() => {});
  }

  const resp = await fetch("./data/index.json");
  indexData = await resp.json();

  sysSwitcherEl.innerHTML = indexData.systems
    .map(
      (s) => `
      <button type="button" class="sys-pill" data-system-id="${s.id}">
        ${s.short_en}
      </button>`
    )
    .join("");

  const params = new URLSearchParams(location.search);
  const reqView = params.get("view");
  const initialView =
    reqView === "region"
      ? "region"
      : reqView === "travel" && signedInOnBoot
      ? "travel"
      : "system";
  const validSysIds = new Set(indexData.systems.map((s) => s.id));
  const initialSys = validSysIds.has(params.get("system"))
    ? params.get("system")
    : indexData.default_system || "gz-foshan";
  const initialLine = params.get("line");
  const initialStation = params.get("station");

  if (initialView === "region") {
    currentSystemId = initialSys;
    await switchView("region");
  } else if (initialView === "travel") {
    currentSystemId = initialSys;
    await switchView("travel");
  } else {
    await mountSystem(initialSys, { initialLine, initialStation });
    if ("requestIdleCallback" in window) {
      requestIdleCallback(() => regionExplorer.preload(), { timeout: 2500 });
    } else {
      setTimeout(() => regionExplorer.preload(), 1200);
    }
  }
}

boot().catch((err) => {
  console.error("Transit Explorer boot error:", err);
  mountEl.innerHTML = `<div class="list-empty" style="padding:40px">Failed to load transit data.</div>`;
});
