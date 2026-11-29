/**
 * Lightweight Place Registry Loader (Countries, Continents, US/CA/CN Subdivisions & World Cities)
 * Data is stored in shared/data/places.json and hydrated on demand alongside shared/data/entities.json,
 * keeping map geometry decoding and SVG rendering deferred inside shared/country-map.js.
 */

import { fetchJson } from "./utils.js";

export const CONTINENT_META = {};
export const PLACE_WIKI_OVERRIDES = {};
export const PLACE_META = {};
export const PLACE_ALIASES = {};
export const COUNTRY_META = {};
export const COUNTRY_FLAGS = {};

const PLACES_URL = new URL("./data/places.json", import.meta.url).href;

let placesLoaded = false;
let placesPromise = null;
let placesVersion = 0;
const hydrateListeners = new Set();

export function onPlaceRegistryHydrated(fn) {
  if (typeof fn === "function") hydrateListeners.add(fn);
  return () => hydrateListeners.delete(fn);
}

export function isPlaceRegistryLoaded() {
  return placesLoaded;
}

export function getPlaceRegistryVersion() {
  return placesVersion;
}

function clearObj(obj) {
  for (const k of Object.keys(obj)) delete obj[k];
}

/**
 * Hydrate all place lookup tables from a parsed `shared/data/places.json` payload.
 * Preserves exact alias precedence across countries, continents, subdivisions, and cities.
 */
export function hydratePlaceRegistry(data) {
  if (!data || typeof data !== "object") return false;

  clearObj(CONTINENT_META);
  clearObj(PLACE_WIKI_OVERRIDES);
  clearObj(PLACE_META);
  clearObj(PLACE_ALIASES);
  clearObj(COUNTRY_META);
  clearObj(COUNTRY_FLAGS);

  if (data.continent_meta && typeof data.continent_meta === "object") {
    Object.assign(CONTINENT_META, data.continent_meta);
  }
  if (data.wiki_overrides && typeof data.wiki_overrides === "object") {
    Object.assign(PLACE_WIKI_OVERRIDES, data.wiki_overrides);
  }

  const worldMeta = CONTINENT_META.world || { label: "Global", bounds: [-175, 178, -58, 78] };

  // 1. Countries
  for (const [code, row] of Object.entries(data.countries || {})) {
    const [name, capital, continent, iso, aliases = [], dot] = row;
    const entry = {
      kind: "country",
      flagCode: code,
      showInlineFlag: true,
      name,
      subtitle: capital,
      regionLabel: (CONTINENT_META[continent] || worldMeta).label,
      continent,
      iso,
      ...(dot ? { dot } : {}),
    };
    COUNTRY_META[code] = entry;
    PLACE_META[code] = entry;
    for (const alias of aliases) {
      COUNTRY_FLAGS[alias] = code;
      PLACE_ALIASES[alias] = code;
    }
  }

  // 1b. Continents
  for (const [id, name, regionLabel, continent, iso, aliases = []] of data.continents || []) {
    PLACE_META[id] = {
      kind: "continent",
      flagCode: null,
      showInlineFlag: false,
      name,
      subtitle: "Continent",
      regionLabel,
      continent,
      iso,
    };
    for (const alias of aliases) {
      PLACE_ALIASES[alias] = id;
    }
  }

  // 2. US States
  for (const [fips, name, capital, aliases = [], dot] of data.us_states || []) {
    const id = `us-${fips}`;
    PLACE_META[id] = {
      kind: "us_state",
      flagCode: "us",
      showInlineFlag: false,
      name,
      subtitle: capital,
      regionLabel: "United States",
      fips,
      ...(dot ? { dot } : {}),
    };
    for (const alias of aliases) {
      PLACE_ALIASES[alias] = id;
    }
  }

  // 3. Chinese Provinces
  for (const [gbId, name, capital, aliases = []] of data.cn_provinces || []) {
    const id = `cn-${gbId}`;
    PLACE_META[id] = {
      kind: "cn_province",
      flagCode: "cn",
      showInlineFlag: false,
      name,
      subtitle: capital,
      regionLabel: "China",
      gbId,
    };
    for (const alias of aliases) {
      PLACE_ALIASES[alias] = id;
    }
  }

  // 4. Guangdong Cities
  for (const [slug, name, lon, lat, aliases = []] of data.gd_cities || []) {
    const id = `gd-${slug}`;
    PLACE_META[id] = {
      kind: "gd_city",
      flagCode: "cn",
      showInlineFlag: false,
      name,
      subtitle: "Guangdong",
      regionLabel: "China",
      gbId: "44",
      dot: [lon, lat],
    };
    for (const alias of aliases) {
      PLACE_ALIASES[alias] = id;
    }
  }

  // 5. California Cities
  for (const [slug, name, lon, lat, aliases = []] of data.ca_cities || []) {
    const id = `ca-${slug}`;
    PLACE_META[id] = {
      kind: "ca_city",
      flagCode: "us",
      showInlineFlag: false,
      name,
      subtitle: "California",
      regionLabel: "United States",
      fips: "06",
      dot: [lon, lat],
    };
    for (const alias of aliases) {
      PLACE_ALIASES[alias] = id;
    }
  }

  // 6. Chinese Provincial Capitals
  for (const [slug, name, gbId, provinceName, lon, lat, aliases = []] of data.cn_capitals || []) {
    const id = `cn-cap-${slug}`;
    PLACE_META[id] = {
      kind: "cn_city",
      flagCode: "cn",
      showInlineFlag: false,
      name,
      subtitle: provinceName,
      regionLabel: "China",
      gbId,
      dot: [lon, lat],
    };
    for (const alias of aliases) {
      PLACE_ALIASES[alias] = id;
    }
  }

  // 7. US State Capitals
  for (const [slug, name, fips, stateName, lon, lat, aliases = []] of data.us_capitals || []) {
    const id = `us-cap-${slug}`;
    PLACE_META[id] = {
      kind: "us_city",
      flagCode: "us",
      showInlineFlag: false,
      name,
      subtitle: stateName,
      regionLabel: "United States",
      fips,
      dot: [lon, lat],
    };
    for (const alias of aliases) {
      PLACE_ALIASES[alias] = id;
    }
  }

  // 8. Canadian Provinces & Territories
  for (const [slug, name, geoName, capital, aliases = []] of data.ca_provinces || []) {
    const id = `can-${slug}`;
    PLACE_META[id] = {
      kind: "ca_province",
      flagCode: "ca",
      showInlineFlag: false,
      name,
      subtitle: capital,
      regionLabel: "Canada",
      geoName,
    };
    for (const alias of aliases) {
      if (!(alias in PLACE_ALIASES)) PLACE_ALIASES[alias] = id;
    }
  }

  // 9. Major Canadian Cities & Provincial Capitals
  for (const [slug, name, geoName, provinceName, lon, lat, aliases = []] of data.ca_prov_cities || []) {
    const id = `can-city-${slug}`;
    PLACE_META[id] = {
      kind: "ca_prov_city",
      flagCode: "ca",
      showInlineFlag: false,
      name,
      subtitle: provinceName,
      regionLabel: "Canada",
      geoName,
      dot: [lon, lat],
    };
    for (const alias of aliases) {
      if (!(alias in PLACE_ALIASES)) PLACE_ALIASES[alias] = id;
    }
  }

  // 10. Major Non-Capital US Cities
  for (const [slug, name, fips, stateName, lon, lat, aliases = []] of data.us_major_cities || []) {
    const id = `us-city-${slug}`;
    PLACE_META[id] = {
      kind: "us_city",
      flagCode: "us",
      showInlineFlag: false,
      name,
      subtitle: stateName,
      regionLabel: "United States",
      fips,
      dot: [lon, lat],
    };
    for (const alias of aliases) {
      if (!(alias in PLACE_ALIASES)) PLACE_ALIASES[alias] = id;
    }
  }

  // 11. Major Non-Capital Chinese Cities
  for (const [slug, name, gbId, provinceName, lon, lat, aliases = []] of data.cn_major_cities || []) {
    const id = `cn-city-${slug}`;
    PLACE_META[id] = {
      kind: "cn_city",
      flagCode: "cn",
      showInlineFlag: false,
      name,
      subtitle: provinceName,
      regionLabel: "China",
      gbId,
      dot: [lon, lat],
    };
    for (const alias of aliases) {
      if (!(alias in PLACE_ALIASES)) PLACE_ALIASES[alias] = id;
    }
  }

  // 12. World National Capitals & Major Global Cities
  for (const [slug, name, countryCode, lon, lat, aliases = []] of data.world_cities || []) {
    const parent = COUNTRY_META[countryCode];
    if (!parent) continue;
    const id = `city-${slug}`;
    PLACE_META[id] = {
      kind: "world_city",
      flagCode: countryCode,
      showInlineFlag: false,
      name,
      subtitle: parent.name,
      regionLabel: parent.regionLabel,
      continent: parent.continent,
      iso: parent.iso,
      dot: [lon, lat],
    };
    for (const alias of aliases) {
      if (!(alias in PLACE_ALIASES)) PLACE_ALIASES[alias] = id;
    }
  }

  placesLoaded = true;
  placesVersion += 1;
  for (const fn of hydrateListeners) {
    try {
      fn();
    } catch {
      /* ignore listener errors */
    }
  }
  return true;
}

/**
 * Load `shared/data/places.json` once per page.
 * Concurrent callers share one in-flight request; failures are not cached.
 */
export async function loadPlaceRegistry({ cache = "no-store" } = {}) {
  if (placesLoaded) return PLACE_META;
  if (!placesPromise) {
    placesPromise = fetchJson(PLACES_URL, { cache })
      .then((json) => {
        if (json && typeof json === "object") {
          hydratePlaceRegistry(json);
        }
        return PLACE_META;
      })
      .catch(() => PLACE_META)
      .finally(() => {
        placesPromise = null;
      });
  }
  return placesPromise;
}

export function buildPlaceWikiUrl(placeId, meta) {
  if (!meta) return "";
  if (PLACE_WIKI_OVERRIDES[placeId]) {
    return `https://en.wikipedia.org/wiki/${PLACE_WIKI_OVERRIDES[placeId]}`;
  }
  const title =
    (meta.kind === "ca_city" || meta.kind === "us_city" || meta.kind === "ca_prov_city") && meta.subtitle
      ? `${meta.name}, ${meta.subtitle}`
      : meta.name;
  return `https://en.wikipedia.org/wiki/${encodeURIComponent(String(title).replace(/ /g, "_"))}`;
}
