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

const modeTabsEl = document.getElementById("mode-tabs");
const travelTabBtn = document.getElementById("btn-tab-travel");
const sysSwitcherEl = document.getElementById("system-switcher");
const themeBtn = document.getElementById("btn-rail-theme");
const authMountEl = document.getElementById("auth-mount");

const systemViewEl = document.getElementById("view-system");
const regionViewEl = document.getElementById("view-region");
const travelViewEl = document.getElementById("view-travel");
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
  url.searchParams.set("view", currentView);
  if (currentView === "system") {
    url.searchParams.set("system", currentSystemId);
    if (selectedLineId) url.searchParams.set("line", selectedLineId);
    else url.searchParams.delete("line");
    if (selectedStationId) url.searchParams.set("station", selectedStationId);
    else url.searchParams.delete("station");
  } else {
    url.searchParams.delete("line");
    url.searchParams.delete("station");
  }
  history.replaceState(null, "", url);
}

/* ---------- Explorers & Private Travel Store ---------- */
const travelStore = createTravelStore();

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
    onZoomOutTrigger() {
      if (isTransitioning || currentView !== "system") return;
      isTransitioning = true;
      updateZoomOutHint(0);
      stageEl.classList.add("is-zooming-out");
      setTimeout(async () => {
        await switchView("region", { easeOutFromSystem: currentSystemData });
        stageEl.classList.remove("is-zooming-out");
        isTransitioning = false;
      }, 240);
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
  currentView = nextView;
  modeTabsEl.querySelectorAll("[data-view]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === nextView);
  });
  sysSwitcherEl.classList.toggle("hidden", nextView !== "system");
  mobileSheetBtn.classList.toggle("hidden", nextView === "region");
  mobileSheetBtn.textContent = nextView === "travel" ? "Logbook" : "Lines";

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
