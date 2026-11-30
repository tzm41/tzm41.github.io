/**
 * Shared lazy loader for MapLibre GL JS v5 (with native 3D Globe projection)
 */

const MAPLIBRE_JS = "https://cdn.jsdelivr.net/npm/maplibre-gl@5.24.1/dist/maplibre-gl.js";
const MAPLIBRE_CSS = "https://cdn.jsdelivr.net/npm/maplibre-gl@5.24.1/dist/maplibre-gl.css";

export const BASEMAP_STYLES = {
  light: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json",
  dark: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
};

let loaderPromise = null;

export function attachCompactAttribution(map, maplibregl) {
  const ctrl = new maplibregl.AttributionControl({ compact: true });
  map.addControl(ctrl, "bottom-left");
  const rewrite = () => {
    const inner = map.getContainer()?.querySelector(".maplibregl-ctrl-attrib-inner");
    if (!inner) return;
    inner.querySelectorAll("a").forEach((a) => {
      if (a.textContent?.includes("OpenStreetMap")) {
        a.textContent = a.textContent.replace(/OpenStreetMap/g, "OSM");
      }
    });
  };
  map.on("load", rewrite);
  map.on("styledata", rewrite);
  map.on("sourcedata", rewrite);
  return ctrl;
}

export function loadMapLibre() {
  if (window.maplibregl) return Promise.resolve(window.maplibregl);
  if (loaderPromise) return loaderPromise;

  loaderPromise = new Promise((resolve, reject) => {
    if (!document.querySelector(`link[href="${MAPLIBRE_CSS}"]`)) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = MAPLIBRE_CSS;
      document.head.appendChild(link);
    }
    const script = document.createElement("script");
    script.src = MAPLIBRE_JS;
    script.async = true;
    script.onload = () => resolve(window.maplibregl);
    script.onerror = () => reject(new Error("Failed to load MapLibre GL JS v5"));
    document.head.appendChild(script);
  });
  return loaderPromise;
}
