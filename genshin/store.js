/**
 * Genshin Tracker Store — Paimon.moe Lossless Schema + IndexedDB + Cloudflare KV (/user/genshin)
 *
 * Compatible 1:1 with `paimon-moe-local-data.json`:
 * - Multi-account prefixing: `""` for main, `"account2-"` etc. (`accounts`: `"account2,account3"`)
 * - Wish keys: `${prefix}wish-counter-{character-event,weapon-event,standard,chronicled,beginners}`
 * - Wish metadata: `${prefix}wish-uid`, `${prefix}wish-counter-setting`, `${prefix}server`
 * - Achievement keys: `${prefix}achievement`, `${prefix}achievement-checklist`
 * - Preserves ALL unrecognized keys from imported Paimon.moe JSON files losslessly across edits,
 *   IndexedDB saves, Worker KV cloud sync, and re-exports.
 */

import { authorizedFetch, getUser, isSignedIn } from "../shared/auth.js";

export const BANNER_LIST = [
  {
    id: "character-event",
    code: "301",
    name: "Character Event",
    shortName: "Character",
    hardPity: 90,
    softPity: 74,
    withRate: true,
    bannerGroup: "characters",
  },
  {
    id: "weapon-event",
    code: "302",
    name: "Weapon Event",
    shortName: "Weapon",
    hardPity: 80,
    softPity: 63,
    withRate: true,
    bannerGroup: "weapons",
  },
  {
    id: "standard",
    code: "200",
    name: "Standard Wish",
    shortName: "Standard",
    hardPity: 90,
    softPity: 74,
    withRate: false,
    bannerGroup: "standard",
  },
  {
    id: "chronicled",
    code: "500",
    name: "Chronicled Wish",
    shortName: "Chronicled",
    hardPity: 90,
    softPity: 74,
    withRate: false,
    bannerGroup: "chronicled",
  },
  {
    id: "beginners",
    code: "100",
    name: "Beginners' Wish",
    shortName: "Beginners'",
    hardPity: 20,
    softPity: 20,
    withRate: false,
    bannerGroup: "beginners",
  },
];

export const BANNER_BY_ID = Object.fromEntries(BANNER_LIST.map((b) => [b.id, b]));
export const BANNER_BY_CODE = Object.fromEntries(BANNER_LIST.map((b) => [b.code, b]));

export const SERVERS = [
  { value: "Asia", label: "Asia / TW / HK / MO", offsetHours: 8, host: "public-operation-hk4e-sg.hoyoverse.com" },
  { value: "America", label: "America", offsetHours: -5, host: "public-operation-hk4e-sg.hoyoverse.com" },
  { value: "Europe", label: "Europe", offsetHours: 1, host: "public-operation-hk4e-sg.hoyoverse.com" },
  { value: "China", label: "China (Mainland)", offsetHours: 8, host: "public-operation-hk4e.mihoyo.com" },
];

export const SERVER_BY_VALUE = Object.fromEntries(SERVERS.map((s) => [s.value, s]));

export const DEFAULT_CHARACTERS = Object.freeze({
  amber: { default: 1, wish: 0, manual: 0 },
  kaeya: { default: 1, wish: 0, manual: 0 },
  lisa: { default: 1, wish: 0, manual: 0 },
  traveler_geo: { default: 1, wish: 0, manual: 0 },
  traveler_anemo: { default: 1, wish: 0, manual: 0 },
  traveler_electro: { default: 1, wish: 0, manual: 0 },
  traveler_dendro: { default: 1, wish: 0, manual: 0 },
  barbara: { default: 1, wish: 0, manual: 0 },
  xiangling: { default: 1, wish: 0, manual: 0 },
});

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MANAGED_KEY_SUFFIXES = [
  "wish-counter-character-event",
  "wish-counter-weapon-event",
  "wish-counter-standard",
  "wish-counter-chronicled",
  "wish-counter-beginners",
  "wish-uid",
  "wish-counter-setting",
  "achievement",
  "achievement-checklist",
  "characters",
  "character-obtained",
  "collectables-updated",
  "server",
];
const MANAGED_ROOT_KEYS = new Set(["accounts", "update-time", "converted", "locale"]);

const IDB_NAME = "colintan-genshin-v1";
const IDB_STORE = "kv";
const IDB_RECORD_KEY = "paimon-save-v1";
const LOCALE_STORAGE_KEY = "genshin-locale-v1";
const SYNC_DEBOUNCE_MS = 4000;

function normalizeLocaleValue(val) {
  if (typeof val === "string" && val.toLowerCase().startsWith("zh")) return "zh";
  return "en";
}

function readLocalLocale() {
  try {
    const saved = typeof localStorage !== "undefined" ? localStorage.getItem(LOCALE_STORAGE_KEY) : null;
    if (saved) return normalizeLocaleValue(saved);
  } catch {
    // ignore
  }
  return "en";
}

function writeLocalLocale(loc) {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(LOCALE_STORAGE_KEY, normalizeLocaleValue(loc));
    }
  } catch {
    // ignore
  }
}

/* ---------- Pure Paimon.moe Helpers ---------- */

export function getAccountPrefix(accountValue) {
  if (!accountValue || accountValue === "main") return "";
  return `${accountValue}-`;
}

export function getAccountsFromMap(rawMap) {
  const list = [{ label: "Main", value: "main" }];
  const raw = rawMap?.accounts;
  if (typeof raw === "string" && raw.trim()) {
    for (const part of raw.split(",")) {
      const val = part.trim();
      if (!val || val === "main") continue;
      const numMatch = val.match(/^account(\d+)$/i);
      const label = numMatch ? `Account ${numMatch[1]}` : val;
      if (!list.some((a) => a.value === val)) {
        list.push({ label, value: val });
      }
    }
  }
  return list;
}

export function getServerOffsetHours(serverValue) {
  return SERVER_BY_VALUE[serverValue]?.offsetHours ?? 8;
}

/**
 * Parse "YYYY-MM-DD HH:mm:ss" (game server clock string) to deterministic UTC-anchored ms.
 */
export function parseGameTimeMs(str) {
  if (typeof str !== "string") return NaN;
  const m = str.trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/);
  if (!m) return Date.parse(str);
  return Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6])
  );
}

export function formatGameTimeNow() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function isManagedKey(key) {
  if (MANAGED_ROOT_KEYS.has(key)) return true;
  return MANAGED_KEY_SUFFIXES.some((sfx) => key === sfx || key.endsWith(`-${sfx}`));
}

function stripForbiddenKeysDeep(val, depth = 0) {
  if (depth > 32 || val === null || typeof val !== "object") return val;
  if (Array.isArray(val)) return val.map((item) => stripForbiddenKeysDeep(item, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    out[k] = stripForbiddenKeysDeep(v, depth + 1);
  }
  return out;
}

/**
 * Parse and inspect a `paimon-moe-local-data.json` export string.
 * Preserves ALL keys (managed + passthrough) for lossless round-tripping.
 */
export function parsePaimonExportJson(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) {
    throw new Error("File is empty.");
  }
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("Invalid JSON file.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Expected a Paimon.moe JSON object.");
  }

  const cleaned = stripForbiddenKeysDeep(parsed);
  const keys = Object.keys(cleaned);
  const accounts = getAccountsFromMap(cleaned);

  let totalWishes = 0;
  let totalAchievements = 0;
  let totalCharactersOwned = 0;
  const perBanner = {};
  for (const b of BANNER_LIST) perBanner[b.id] = 0;

  for (const acc of accounts) {
    const prefix = getAccountPrefix(acc.value);
    for (const b of BANNER_LIST) {
      const entry = cleaned[`${prefix}wish-counter-${b.id}`];
      const count = Array.isArray(entry?.pulls) ? entry.pulls.length : Number(entry?.total) || 0;
      perBanner[b.id] += count;
      totalWishes += count;
    }
    const ach = cleaned[`${prefix}achievement`];
    if (ach && typeof ach === "object") {
      for (const catMap of Object.values(ach)) {
        if (catMap && typeof catMap === "object") {
          for (const done of Object.values(catMap)) {
            if (done === true) totalAchievements++;
          }
        }
      }
    }
    const chars = cleaned[`${prefix}characters`];
    if (chars && typeof chars === "object") {
      for (const entry of Object.values(chars)) {
        if (getCharacterEntryStats(entry).owned) totalCharactersOwned++;
      }
    }
  }

  const passthroughKeys = keys.filter((k) => !isManagedKey(k));

  return {
    data: cleaned,
    summary: {
      totalKeys: keys.length,
      accounts,
      totalWishes,
      perBanner,
      totalAchievements,
      totalCharactersOwned,
      passthroughKeys,
      passthroughCount: passthroughKeys.length,
      updateTime: typeof cleaned["update-time"] === "string" ? cleaned["update-time"] : null,
    },
  };
}

/**
 * Lossless export to Paimon.moe's `paimon-moe-local-data.json` format.
 */
export function serializePaimonExportJson(rawMap) {
  const out = {};
  for (const [k, v] of Object.entries(rawMap || {})) {
    if (FORBIDDEN_KEYS.has(k) || k === "colintan-genshin-prefs" || v === undefined) continue;
    out[k] = v;
  }
  return JSON.stringify(out);
}

/**
 * Lookup item rarity/name from compact catalog.
 */
export function lookupCatalogItem(pull, catalog) {
  if (!pull || !catalog) return null;
  if (pull.type === "character") return catalog.characters?.[pull.id] || null;
  if (pull.type === "weapon") return catalog.weapons?.[pull.id] || null;
  return null;
}

const NANOKA_ID_RE = /^[0-9]+(?:-[0-9]+)?$/;

/**
 * Build a validated external gi.nanoka.cc URL for a character or weapon catalog entry.
 */
export function getNanokaUrl(type, item) {
  const id = typeof item?.nanokaId === "string" ? item.nanokaId.trim() : "";
  if (!id || !NANOKA_ID_RE.test(id)) return null;
  if (type === "character") return `https://gi.nanoka.cc/character/${id}`;
  if (type === "weapon") return `https://gi.nanoka.cc/weapon/${id}`;
  return null;
}

/**
 * Resolve item ID by exact name (case-insensitive fallback) for HoYoverse / pclocal imports.
 */
export function resolveItemIdByName(name, itemType, catalog) {
  if (!name || !catalog) return null;
  const cleanName = String(name).trim();
  const low = cleanName.toLowerCase();
  const typeNorm = String(itemType || "").trim().toLowerCase().replace(/\s+/g, "");
  const isChar = typeNorm === "character" || typeNorm === "角色";
  const dict = isChar ? catalog.characters : catalog.weapons;
  if (!dict) return null;

  for (const entry of Object.values(dict)) {
    if (entry.name === cleanName || entry.name_zh === cleanName) return entry.id;
  }
  for (const entry of Object.values(dict)) {
    if (entry.name.toLowerCase() === low) return entry.id;
  }
  // Fallback slug match
  const slug = low.replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  if (dict[slug]) return dict[slug].id;
  return null;
}

/**
 * Pure helper matching Paimon.moe's deleteAccount behavior:
 * Removes all `${accountValue}-*` keys and removes `accountValue` from `accounts`.
 * Refuses to delete "main". Returns a new map object.
 */
export function deleteAccountFromMap(rawMap, accountValue) {
  if (!accountValue || accountValue === "main") {
    throw new Error("Main account cannot be deleted.");
  }
  const prefix = getAccountPrefix(accountValue);
  const next = {};
  for (const [k, v] of Object.entries(rawMap || {})) {
    if (k.startsWith(prefix)) continue;
    next[k] = v;
  }
  const remaining = getAccountsFromMap(next)
    .filter((a) => a.value !== "main" && a.value !== accountValue)
    .map((a) => a.value);
  if (remaining.length > 0) {
    next.accounts = remaining.join(",");
  } else {
    delete next.accounts;
  }
  return next;
}

/**
 * Faithful port of Paimon.moe's `processWishes` pity + 50/50 + guaranteed calculation.
 * Returns exact Paimon.moe `wish-counter-<bannerId>` record structure.
 */
export function recalculateBannerData(rawPulls, bannerId, catalog, bannersData, server = "Asia") {
  const bannerCfg = BANNER_BY_ID[bannerId];
  const withRate = Boolean(bannerCfg?.withRate && bannersData?.[bannerCfg.bannerGroup]?.length);
  const pulls = (Array.isArray(rawPulls) ? rawPulls : []).map((p) => ({ ...p }));

  let preparedBanners = [];
  if (withRate) {
    const diffHours = 8 - getServerOffsetHours(server);
    const diffMs = diffHours * 3600 * 1000;
    preparedBanners = bannersData[bannerCfg.bannerGroup].map((b) => {
      const startMs = parseGameTimeMs(b.start) - (b.timezoneDependent ? diffMs : 0);
      const endMs = parseGameTimeMs(b.end) - diffMs;
      return {
        ...b,
        startMs,
        endMs,
      };
    });
  }

  let bannerIdx = -1;
  let currentBanner = null;
  let lastBanner = null;
  let lastBannerIdx = -1;

  const findNextBanner = (pullMs) => {
    for (let j = bannerIdx + 1; j < preparedBanners.length; j++) {
      if (pullMs >= preparedBanners[j].startMs && pullMs <= preparedBanners[j].endMs) {
        return { banner: preparedBanners[j], idx: j };
      }
    }
    return null;
  };

  let rateUp5 = false;
  let rateUp4 = false;
  let rateActive = withRate;

  const rateOffLegendary = {
    total: 0,
    win: 0,
    lose: 0,
    prevPity: 0,
    totalPityFeatured: 0,
    avgPityFeatured: 0,
    featuredTotal: 0,
    maxStreak: 0,
    currentStreak: 0,
  };
  const rateOffRare = {
    win: 0,
    lose: 0,
    maxStreak: 0,
    currentStreak: 0,
  };

  let rare = 0;
  let legendary = 0;
  let latestLegendary = null;
  let latestRare = null;

  for (let i = 0; i < pulls.length; i++) {
    const pull = pulls[i];
    rare++;
    legendary++;

    const item = lookupCatalogItem(pull, catalog);
    const rarity = item?.rarity ?? (pull.type === "unknown_3_star" ? 3 : 3);

    if (rateActive) {
      const pullMs = parseGameTimeMs(pull.time);
      if (Number.isFinite(pullMs) && (currentBanner === null || currentBanner.endMs < pullMs)) {
        lastBannerIdx = bannerIdx;
        const found = findNextBanner(pullMs);
        if (found) {
          currentBanner = found.banner;
          bannerIdx = found.idx;
          lastBanner = currentBanner;
        } else {
          bannerIdx = lastBannerIdx;
          currentBanner = lastBanner;
        }
      }
    }

    if (rarity === 5) {
      if (rateActive && currentBanner && Array.isArray(currentBanner.featured)) {
        const guaranteed = rateUp5;
        const winRateOff = currentBanner.featured.includes(pull.id);
        rateUp5 = !winRateOff;
        pull.rate = (guaranteed ? 1 : 0) + (winRateOff ? 1 : 0);
        rateOffLegendary.total++;

        if (rateUp5) {
          rateOffLegendary.lose++;
          rateOffLegendary.maxStreak = Math.max(rateOffLegendary.maxStreak, rateOffLegendary.currentStreak);
          rateOffLegendary.currentStreak = 0;
        } else if (!guaranteed) {
          rateOffLegendary.totalPityFeatured += legendary;
          rateOffLegendary.featuredTotal++;
          rateOffLegendary.win++;
          rateOffLegendary.currentStreak++;
        }

        if (pull.rate === 2) {
          rateOffLegendary.totalPityFeatured += rateOffLegendary.prevPity + legendary;
          rateOffLegendary.featuredTotal++;
        }
        rateOffLegendary.prevPity = legendary;
      }

      latestLegendary = pull;
      if (pull.manualInput !== true || !Number.isFinite(Number(pull.pity)) || Number(pull.pity) <= 0) {
        pull.pity = legendary;
      }
      legendary = 0;
    } else if (rarity === 4) {
      if (rateActive && currentBanner && Array.isArray(currentBanner.featuredRare)) {
        const guaranteed = rateUp4;
        const winRateOff = currentBanner.featuredRare.includes(pull.id);
        rateUp4 = !winRateOff;
        pull.rate = (guaranteed ? 1 : 0) + (winRateOff ? 1 : 0);

        if (rateUp4) {
          rateOffRare.lose++;
          rateOffRare.maxStreak = Math.max(rateOffRare.maxStreak, rateOffRare.currentStreak);
          rateOffRare.currentStreak = 0;
        } else if (!guaranteed) {
          rateOffRare.win++;
          rateOffRare.currentStreak++;
        }
      }

      latestRare = pull;
      if (pull.manualInput !== true || !Number.isFinite(Number(pull.pity)) || Number(pull.pity) <= 0) {
        pull.pity = rare;
      }
      rare = 0;
    } else {
      pull.pity = 1;
    }
  }

  const result = {
    total: pulls.length,
    legendary,
    rare,
    pulls,
  };

  if (rateActive) {
    rateOffLegendary.maxStreak = Math.max(rateOffLegendary.maxStreak, rateOffLegendary.currentStreak);
    rateOffLegendary.avgPityFeatured =
      rateOffLegendary.featuredTotal > 0
        ? rateOffLegendary.totalPityFeatured / rateOffLegendary.featuredTotal
        : 0;
    rateOffRare.maxStreak = Math.max(rateOffRare.maxStreak, rateOffRare.currentStreak);

    result.guaranteed = {
      legendary: latestLegendary ? latestLegendary.rate === 0 : false,
      rare: latestRare ? latestRare.rate === 0 : false,
    };
    result.rateoff = {
      legendary: rateOffLegendary,
      rare: rateOffRare,
    };
  }

  return result;
}

/**
 * Merge newly imported pulls (oldest -> newest) onto existing pulls (oldest -> newest),
 * avoiding duplicates at the boundary timestamp just like Paimon.moe.
 */
export function mergeWishPulls(existingPulls, incomingChronological) {
  const existing = Array.isArray(existingPulls) ? existingPulls : [];
  const incoming = Array.isArray(incomingChronological) ? incomingChronological : [];
  if (!incoming.length) return existing.slice();
  if (!existing.length) return incoming.slice();

  const oldestIncomingMs = parseGameTimeMs(incoming[0].time);
  const keptOld = existing.filter((p) => {
    const ms = parseGameTimeMs(p.time);
    return Number.isFinite(ms) ? ms < oldestIncomingMs : true;
  });
  return [...keptOld, ...incoming];
}

/**
 * Parse Paimon.moe's `pclocal` text importer output (`paimonmoe,importer,version,1,0`).
 * Returns `{ pullsByBanner: { [bannerId]: Pull[] }, unknownItems: string[], count: number }`.
 */
export function parsePclocalText(text, catalog) {
  const raw = String(text || "").trim();
  if (!raw.startsWith("paimonmoe,importer,version,1,0")) {
    throw new Error("Invalid local importer text. Expected header 'paimonmoe,importer,version,1,0'.");
  }
  const lines = raw.slice(30).split(/\r?\n/);
  const pullsByBanner = {};
  const unknownItems = [];
  let count = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const cells = trimmed.split(",");
    if (cells.length < 4) continue;

    const origCode = String(cells[0]).trim();
    const mappedCode = origCode === "400" ? "301" : origCode;
    const banner = BANNER_BY_CODE[mappedCode];
    if (!banner) continue;

    const time = String(cells[1]).trim();
    const name = String(cells[2]).trim();
    const rawType = String(cells[3]).trim().replace(/\s+/g, "");
    const type = rawType.toLowerCase();

    const id = resolveItemIdByName(name, rawType, catalog);
    if (!id) {
      unknownItems.push(name);
      continue;
    }

    if (!pullsByBanner[banner.id]) pullsByBanner[banner.id] = [];
    pullsByBanner[banner.id].push({
      type,
      id,
      time,
      pity: 0,
      code: origCode,
    });
    count++;
  }

  // HoYoverse / pclocal returns newest-first per banner; reverse to chronological oldest-first
  for (const bid of Object.keys(pullsByBanner)) {
    pullsByBanner[bid].reverse();
  }

  return { pullsByBanner, unknownItems, count };
}

/**
 * Summarize achievement progress & primogems across all categories.
 */
export function summarizeAchievements(achievementsData, checkList = {}) {
  let total = 0;
  let finished = 0;
  let totalPrimos = 0;
  let obtainedPrimos = 0;
  const categories = [];

  for (const [catId, cat] of Object.entries(achievementsData || {})) {
    const catChecks = checkList?.[catId] || {};
    let catTotal = 0;
    let catFinished = 0;
    let catPrimos = 0;
    let catObtainedPrimos = 0;

    for (const item of cat.achievements || []) {
      const entries = Array.isArray(item) ? item : [item];
      for (const e of entries) {
        const reward = Number(e.reward) || 0;
        catTotal++;
        total++;
        catPrimos += reward;
        totalPrimos += reward;
        if (catChecks[e.id] === true || catChecks[String(e.id)] === true) {
          catFinished++;
          finished++;
          catObtainedPrimos += reward;
          obtainedPrimos += reward;
        }
      }
    }

    categories.push({
      id: catId,
      name: cat.name,
      order: Number(cat.order) || 0,
      total: catTotal,
      finished: catFinished,
      totalPrimos: catPrimos,
      obtainedPrimos: catObtainedPrimos,
    });
  }

  categories.sort((a, b) => a.order - b.order);
  return { total, finished, totalPrimos, obtainedPrimos, categories };
}

/* ---------- Character Ownership & Constellation Helpers (Paimon.moe 1:1) ---------- */

/**
 * Compute normalized copy & constellation counts from a Paimon.moe character record
 * (`{ default, wish, manual }`).
 * - copies = default + wish + manual
 * - owned  = copies > 0
 * - constellation = owned ? copies - 1 : -1  (C0 = 1 copy, C6 = 7 copies)
 */
export function getCharacterEntryStats(entry) {
  if (!entry || typeof entry !== "object") {
    return { owned: false, copies: 0, constellation: -1, defaultCount: 0, wishCount: 0, manualCount: 0 };
  }
  const defaultCount = Number(entry.default) || 0;
  const wishCount = Number(entry.wish) || 0;
  const manualCount = Number(entry.manual) || 0;
  const copies = defaultCount + wishCount + manualCount;
  const owned = copies > 0;
  return {
    owned,
    copies: Math.max(0, copies),
    constellation: owned ? copies - 1 : -1,
    defaultCount,
    wishCount,
    manualCount,
  };
}

/**
 * Derive or refresh a Paimon.moe `${prefix}characters` map from wish banner records,
 * preserving every character's `default` and `manual` values while recomputing `wish`.
 */
export function computeCharactersFromWishes(existingMap, bannerDataList) {
  const wishCounts = {};
  let totalWishPulls = 0;

  for (const bd of bannerDataList || []) {
    const pulls = Array.isArray(bd?.pulls) ? bd.pulls : [];
    totalWishPulls += pulls.length;
    for (const pull of pulls) {
      if (pull?.type === "character" && typeof pull.id === "string" && pull.id) {
        wishCounts[pull.id] = (wishCounts[pull.id] || 0) + 1;
      }
    }
  }

  const next = {};
  const hasExisting = existingMap && typeof existingMap === "object" && Object.keys(existingMap).length > 0;

  if (hasExisting) {
    for (const [id, entry] of Object.entries(existingMap)) {
      if (!entry || typeof entry !== "object" || FORBIDDEN_KEYS.has(id)) continue;
      next[id] = {
        default: Number(entry.default) || 0,
        wish: 0,
        manual: Number(entry.manual) || 0,
      };
    }
  } else if (totalWishPulls > 0) {
    for (const [id, def] of Object.entries(DEFAULT_CHARACTERS)) {
      next[id] = { ...def };
    }
  }

  for (const [id, count] of Object.entries(wishCounts)) {
    if (FORBIDDEN_KEYS.has(id)) continue;
    if (next[id]) {
      next[id].wish = count;
    } else {
      next[id] = { default: 0, wish: count, manual: 0 };
    }
  }

  for (const id of Object.keys(next)) {
    const e = next[id];
    if (e.default === 0 && e.wish === 0 && e.manual === 0) {
      delete next[id];
    }
  }

  return next;
}

/**
 * Return a new Paimon.moe characters map after updating `charId`'s `manual` count.
 * Matches Paimon.moe `[id].svelte`: clamps total copies >= 0 and deletes empty entries.
 */
export function applyCharacterManualEdit(existingMap, charId, nextManual) {
  if (!charId || FORBIDDEN_KEYS.has(charId)) return existingMap && typeof existingMap === "object" ? { ...existingMap } : {};
  const next = {};
  for (const [id, entry] of Object.entries(existingMap || {})) {
    if (!entry || typeof entry !== "object" || FORBIDDEN_KEYS.has(id)) continue;
    next[id] = {
      default: Number(entry.default) || 0,
      wish: Number(entry.wish) || 0,
      manual: Number(entry.manual) || 0,
    };
  }

  const base = next[charId]
    ? { ...next[charId] }
    : DEFAULT_CHARACTERS[charId]
      ? { ...DEFAULT_CHARACTERS[charId] }
      : { default: 0, wish: 0, manual: 0 };

  const minManual = -(base.default + base.wish);
  const clampedManual = Math.max(minManual, Math.trunc(Number(nextManual) || 0));
  base.manual = clampedManual;

  if (base.default + base.wish === 0 && base.manual === 0) {
    delete next[charId];
  } else {
    next[charId] = base;
  }
  return next;
}

/**
 * Set a character directly to a target constellation (`-1` or `null` = unowned, `0` = C0, ..., `6` = C6+)
 * by computing the required `manual` offset relative to `default + wish`.
 */
export function applyCharacterTargetConstellation(existingMap, charId, targetConstellation) {
  if (!charId || FORBIDDEN_KEYS.has(charId)) return existingMap && typeof existingMap === "object" ? { ...existingMap } : {};
  const existing = existingMap?.[charId];
  const baseDefault = existing ? Number(existing.default) || 0 : DEFAULT_CHARACTERS[charId]?.default || 0;
  const baseWish = existing ? Number(existing.wish) || 0 : 0;
  const targetCopies =
    targetConstellation === null || targetConstellation === undefined || Number(targetConstellation) < 0
      ? 0
      : Math.trunc(Number(targetConstellation)) + 1;
  const nextManual = targetCopies - baseDefault - baseWish;
  return applyCharacterManualEdit(existingMap, charId, nextManual);
}

/**
 * Validate and extract a canonical `YYYY-MM-DD` date string from a date or game timestamp.
 */
export function normalizeIsoDate(raw) {
  if (typeof raw !== "string") return null;
  const m = raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() + 1 !== mo || check.getUTCDate() !== d) {
    return null;
  }
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/**
 * Derive each character's earliest wish-pull date (`YYYY-MM-DD`) across all banners.
 */
export function computeCharacterObtainedDatesFromWishes(bannerDataList) {
  const earliest = {};
  for (const bd of bannerDataList || []) {
    const pulls = Array.isArray(bd?.pulls) ? bd.pulls : [];
    for (const pull of pulls) {
      if (pull?.type !== "character" || typeof pull.id !== "string" || !pull.id || FORBIDDEN_KEYS.has(pull.id)) {
        continue;
      }
      const dateStr = normalizeIsoDate(pull.time);
      if (!dateStr) continue;
      const ms = parseGameTimeMs(pull.time);
      const prev = earliest[pull.id];
      if (!prev) {
        earliest[pull.id] = { date: dateStr, ms };
      } else {
        const isEarlier =
          Number.isFinite(ms) && Number.isFinite(prev.ms) ? ms < prev.ms : dateStr < prev.date;
        if (isEarlier) {
          earliest[pull.id] = { date: dateStr, ms };
        }
      }
    }
  }
  const out = {};
  for (const [id, info] of Object.entries(earliest)) {
    out[id] = info.date;
  }
  return out;
}

/**
 * Resolve a character's effective "obtained on" date and source (`"override" | "wish" | "none"`).
 * Characters with `default > 0` (starters / free base) or unowned characters cannot have their
 * first-obtained date reliably calculated from wish records, though user overrides are always respected.
 */
export function resolveCharacterObtainedInfo(charId, charEntry, wishObtainedMap, overridesMap) {
  const stats = getCharacterEntryStats(charEntry);
  const overrideDate = normalizeIsoDate(overridesMap?.[charId]);
  const rawWishDate = normalizeIsoDate(wishObtainedMap?.[charId]);
  const wishDate = stats.owned && stats.defaultCount === 0 ? rawWishDate : null;
  const date = overrideDate || wishDate || null;
  const source = overrideDate ? "override" : wishDate ? "wish" : "none";
  return { date, source, wishDate, overrideDate };
}

/**
 * Return a new `${prefix}character-obtained` override map after setting or clearing `charId`.
 */
export function applyCharacterObtainedOverride(existingOverrides, charId, nextDate) {
  const next = {};
  for (const [id, val] of Object.entries(existingOverrides || {})) {
    if (FORBIDDEN_KEYS.has(id)) continue;
    const clean = normalizeIsoDate(val);
    if (clean) next[id] = clean;
  }
  if (!charId || FORBIDDEN_KEYS.has(charId)) return next;
  const cleanNext = normalizeIsoDate(nextDate);
  if (cleanNext) {
    next[charId] = cleanNext;
  } else {
    delete next[charId];
  }
  return next;
}

/**
 * Summarize owned characters, rarity breakdown, and constellation totals against catalog.
 */
export function summarizeCharacters(catalogCharacters, charactersMap) {
  const entries = Object.entries(catalogCharacters || {});
  let total = 0;
  let owned = 0;
  let total5 = 0;
  let owned5 = 0;
  let total4 = 0;
  let owned4 = 0;
  let c6Count = 0;
  let c6Five = 0;
  let c6Four = 0;
  let totalConstellations = 0;
  let totalCopies = 0;

  for (const [id, char] of entries) {
    if (!char) continue;
    total++;
    const isFive = Number(char.rarity) === 5;
    if (isFive) total5++;
    else total4++;

    const st = getCharacterEntryStats(charactersMap?.[id]);
    if (st.owned) {
      owned++;
      if (isFive) owned5++;
      else owned4++;
      totalCopies += st.copies;
      totalConstellations += st.constellation;
      if (st.constellation >= 6) {
        c6Count++;
        if (isFive) c6Five++;
        else c6Four++;
      }
    }
  }

  return {
    total,
    owned,
    total5,
    owned5,
    total4,
    owned4,
    c6Count,
    c6Five,
    c6Four,
    totalConstellations,
    totalCopies,
  };
}

/* ---------- IndexedDB Persistence ---------- */

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbRead() {
  try {
    const db = await openDb();
    if (!db) return null;
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(IDB_RECORD_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function idbWrite(payload) {
  try {
    const db = await openDb();
    if (!db) return false;
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(payload, IDB_RECORD_KEY);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    return false;
  }
}

/* ---------- Live Stateful Store + Worker KV Cloud Sync ---------- */

export function createGenshinStore() {
  let rawMap = {};
  let activeAccount = "main";
  let locale = readLocalLocale();
  let syncState = "local"; // "local" | "syncing" | "synced" | "dirty" | "conflict" | "error"
  let syncError = "";
  let cloudMeta = { updatedAt: null, etag: "", loadedForUid: null };
  let pendingConflict = null; // { cloudData, cloudUpdatedAt, localUpdatedAt }
  let pushTimer = null;
  let listeners = new Set();

  function syncLocaleFromMap() {
    if (typeof rawMap?.locale === "string" && rawMap.locale.trim()) {
      locale = normalizeLocaleValue(rawMap.locale);
      writeLocalLocale(locale);
    }
  }

  function emit() {
    const snap = getSnapshot();
    listeners.forEach((fn) => {
      try {
        fn(snap);
      } catch {
        // isolate subscriber errors
      }
    });
  }

  function getSnapshot() {
    return {
      rawMap,
      activeAccount,
      locale,
      accounts: getAccountsFromMap(rawMap),
      prefix: getAccountPrefix(activeAccount),
      server: rawMap[`${getAccountPrefix(activeAccount)}server`] || "Asia",
      wishUid: rawMap[`${getAccountPrefix(activeAccount)}wish-uid`] || "",
      updateTime: rawMap["update-time"] || null,
      syncState,
      syncError,
      cloudUpdatedAt: cloudMeta.updatedAt,
      pendingConflict,
    };
  }

  function touchLocal({ scheduleCloud = true } = {}) {
    rawMap["update-time"] = new Date().toISOString();
    idbWrite({ rawMap, activeAccount });
    if (scheduleCloud && isSignedIn()) {
      syncState = "dirty";
      scheduleCloudPush();
    } else if (!isSignedIn()) {
      syncState = "local";
    }
    emit();
  }

  function scheduleCloudPush() {
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      pushTimer = null;
      pushToCloud().catch(() => {});
    }, SYNC_DEBOUNCE_MS);
  }

  async function pushToCloud() {
    if (!isSignedIn()) {
      syncState = "local";
      emit();
      return { ok: false, reason: "signed_out" };
    }
    if (pushTimer) {
      clearTimeout(pushTimer);
      pushTimer = null;
    }
    syncState = "syncing";
    syncError = "";
    emit();

    try {
      const resp = await authorizedFetch("/user/genshin", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ schema_version: 1, data: rawMap }),
      });
      const body = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        syncState = "error";
        syncError = body.message || body.error || `Sync failed (${resp.status})`;
        emit();
        return { ok: false, error: syncError };
      }
      cloudMeta.etag = resp.headers.get("ETag") || body.etag || "";
      cloudMeta.updatedAt = body.updated_at || new Date().toISOString();
      cloudMeta.loadedForUid = getUser()?.uid || null;
      pendingConflict = null;
      syncState = "synced";
      syncError = "";
      emit();
      return { ok: true, updatedAt: cloudMeta.updatedAt, bytes: body.bytes };
    } catch (err) {
      syncState = "error";
      syncError = err?.message || "Network error during sync.";
      emit();
      return { ok: false, error: syncError };
    }
  }

  async function pullFromCloud({ force = false, overwriteLocal = false } = {}) {
    if (!isSignedIn()) {
      cloudMeta = { updatedAt: null, etag: "", loadedForUid: null };
      pendingConflict = null;
      syncState = "local";
      emit();
      return { ok: false, reason: "signed_out" };
    }
    const uid = getUser()?.uid || "";
    if (!force && cloudMeta.loadedForUid === uid && syncState === "synced") {
      return { ok: true, unchanged: true };
    }

    syncState = "syncing";
    syncError = "";
    emit();

    try {
      const headers = {};
      if (!force && !overwriteLocal && cloudMeta.etag) {
        headers["If-None-Match"] = cloudMeta.etag;
      }
      const resp = await authorizedFetch("/user/genshin", { method: "GET", headers });
      if (resp.status === 304) {
        cloudMeta.loadedForUid = uid;
        syncState = "synced";
        emit();
        return { ok: true, unchanged: true };
      }
      if (!resp.ok) {
        const errBody = await resp.json().catch(() => ({}));
        syncState = "error";
        syncError = errBody.message || errBody.error || `Cloud load failed (${resp.status})`;
        emit();
        return { ok: false, error: syncError };
      }

      const payload = await resp.json();
      const cloudData = payload?.data && typeof payload.data === "object" ? payload.data : {};
      const cloudKeys = Object.keys(cloudData);
      const localKeys = Object.keys(rawMap);
      const cloudUpdatedAt = payload?.updated_at || cloudData["update-time"] || null;
      const localUpdatedAt = rawMap["update-time"] || null;

      cloudMeta.etag = resp.headers.get("ETag") || "";
      cloudMeta.updatedAt = cloudUpdatedAt;
      cloudMeta.loadedForUid = uid;

      if (overwriteLocal) {
        rawMap = stripForbiddenKeysDeep(cloudData);
        ensureValidActiveAccount();
        pendingConflict = null;
        await idbWrite({ rawMap, activeAccount });
        syncState = "synced";
        emit();
        return { ok: true, applied: "cloud" };
      }

      if (cloudKeys.length === 0 && localKeys.length > 0) {
        // Cloud empty, local has data -> push local up cleanly
        return await pushToCloud();
      }
      if (localKeys.length === 0 && cloudKeys.length > 0) {
        // Local empty, cloud has data -> adopt cloud immediately
        rawMap = stripForbiddenKeysDeep(cloudData);
        ensureValidActiveAccount();
        await idbWrite({ rawMap, activeAccount });
        syncState = "synced";
        emit();
        return { ok: true, applied: "cloud" };
      }
      if (cloudKeys.length === 0 && localKeys.length === 0) {
        syncState = "synced";
        emit();
        return { ok: true, applied: "empty" };
      }

      // Both local and cloud have data — compare content & timestamps
      if (JSON.stringify(rawMap) === JSON.stringify(cloudData)) {
        pendingConflict = null;
        syncState = "synced";
        emit();
        return { ok: true, unchanged: true };
      }

      const localMs = localUpdatedAt ? Date.parse(localUpdatedAt) : 0;
      const cloudMs = cloudUpdatedAt ? Date.parse(cloudUpdatedAt) : 0;

      // If cloud is clearly newer and local wasn't dirty, apply cloud automatically;
      // otherwise surface non-destructive conflict choice so user never loses pulls.
      if (syncState !== "dirty" && cloudMs > localMs) {
        rawMap = stripForbiddenKeysDeep(cloudData);
        ensureValidActiveAccount();
        pendingConflict = null;
        await idbWrite({ rawMap, activeAccount });
        syncState = "synced";
        emit();
        return { ok: true, applied: "cloud" };
      }

      pendingConflict = {
        cloudData: stripForbiddenKeysDeep(cloudData),
        cloudUpdatedAt,
        localUpdatedAt,
      };
      syncState = "conflict";
      emit();
      return { ok: true, conflict: true };
    } catch (err) {
      syncState = "error";
      syncError = err?.message || "Network error contacting cloud sync.";
      emit();
      return { ok: false, error: syncError };
    }
  }

  function ensureValidActiveAccount() {
    const accounts = getAccountsFromMap(rawMap);
    if (!accounts.some((a) => a.value === activeAccount)) {
      activeAccount = "main";
    }
    syncLocaleFromMap();
  }

  return {
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    getSnapshot,

    async initLocal() {
      const saved = await idbRead();
      if (saved && saved.rawMap && typeof saved.rawMap === "object") {
        rawMap = stripForbiddenKeysDeep(saved.rawMap);
        if (typeof saved.activeAccount === "string") {
          activeAccount = saved.activeAccount;
        }
        ensureValidActiveAccount();
      }
      emit();
      return getSnapshot();
    },

    getLocale() {
      return locale;
    },

    setLocale(nextLocale) {
      const normalized = normalizeLocaleValue(nextLocale);
      if (normalized === locale && rawMap.locale === normalized) return;
      locale = normalized;
      writeLocalLocale(normalized);
      rawMap.locale = normalized;
      touchLocal();
    },

    getValue(unprefixedKey) {
      return rawMap[`${getAccountPrefix(activeAccount)}${unprefixedKey}`];
    },

    getBannerData(bannerId) {
      const entry = rawMap[`${getAccountPrefix(activeAccount)}wish-counter-${bannerId}`];
      if (!entry || typeof entry !== "object") {
        return { total: 0, legendary: 0, rare: 0, pulls: [] };
      }
      return entry;
    },

    getAchievementsMap() {
      const entry = rawMap[`${getAccountPrefix(activeAccount)}achievement`];
      return entry && typeof entry === "object" ? entry : {};
    },

    getAchievementChecklistMap() {
      const entry = rawMap[`${getAccountPrefix(activeAccount)}achievement-checklist`];
      return entry && typeof entry === "object" ? entry : {};
    },

    hasSavedCharacters() {
      const entry = rawMap[`${getAccountPrefix(activeAccount)}characters`];
      return Boolean(entry && typeof entry === "object" && Object.keys(entry).length > 0);
    },

    getCharactersMap() {
      const prefix = getAccountPrefix(activeAccount);
      const entry = rawMap[`${prefix}characters`];
      if (entry && typeof entry === "object") {
        return entry;
      }
      const banners = BANNER_LIST.map((b) => rawMap[`${prefix}wish-counter-${b.id}`]);
      return computeCharactersFromWishes(null, banners);
    },

    syncCharactersFromWishes({ scheduleCloud = true } = {}) {
      const prefix = getAccountPrefix(activeAccount);
      const existing = rawMap[`${prefix}characters`];
      const banners = BANNER_LIST.map((b) => rawMap[`${prefix}wish-counter-${b.id}`]);
      const next = computeCharactersFromWishes(existing && typeof existing === "object" ? existing : null, banners);
      rawMap[`${prefix}characters`] = next;
      rawMap[`${prefix}collectables-updated`] = false;
      touchLocal({ scheduleCloud });
      return next;
    },

    setCharacterManual(charId, nextManual) {
      const prefix = getAccountPrefix(activeAccount);
      const existingRaw = rawMap[`${prefix}characters`];
      const baseMap =
        existingRaw && typeof existingRaw === "object"
          ? existingRaw
          : computeCharactersFromWishes(
              null,
              BANNER_LIST.map((b) => rawMap[`${prefix}wish-counter-${b.id}`])
            );
      rawMap[`${prefix}characters`] = applyCharacterManualEdit(baseMap, charId, nextManual);
      rawMap[`${prefix}collectables-updated`] = false;
      touchLocal();
    },

    setCharacterConstellation(charId, targetConstellation) {
      const prefix = getAccountPrefix(activeAccount);
      const existingRaw = rawMap[`${prefix}characters`];
      const baseMap =
        existingRaw && typeof existingRaw === "object"
          ? existingRaw
          : computeCharactersFromWishes(
              null,
              BANNER_LIST.map((b) => rawMap[`${prefix}wish-counter-${b.id}`])
            );
      rawMap[`${prefix}characters`] = applyCharacterTargetConstellation(baseMap, charId, targetConstellation);
      rawMap[`${prefix}collectables-updated`] = false;
      touchLocal();
    },

    getCharacterObtainedOverrides() {
      const entry = rawMap[`${getAccountPrefix(activeAccount)}character-obtained`];
      return entry && typeof entry === "object" && !Array.isArray(entry) ? entry : {};
    },

    getCharacterWishObtainedMap() {
      const prefix = getAccountPrefix(activeAccount);
      const banners = BANNER_LIST.map((b) => rawMap[`${prefix}wish-counter-${b.id}`]);
      return computeCharacterObtainedDatesFromWishes(banners);
    },

    setCharacterObtainedOverride(charId, nextDate) {
      const prefix = getAccountPrefix(activeAccount);
      const key = `${prefix}character-obtained`;
      const existing = rawMap[key];
      const next = applyCharacterObtainedOverride(existing && typeof existing === "object" ? existing : {}, charId, nextDate);
      if (Object.keys(next).length > 0) {
        rawMap[key] = next;
      } else {
        delete rawMap[key];
      }
      touchLocal();
    },

    setActiveAccount(accountValue) {
      const accounts = getAccountsFromMap(rawMap);
      if (!accounts.some((a) => a.value === accountValue)) return;
      activeAccount = accountValue;
      idbWrite({ rawMap, activeAccount });
      emit();
    },

    addAccount() {
      const accounts = getAccountsFromMap(rawMap);
      let nextNum = 2;
      for (const acc of accounts) {
        const m = acc.value.match(/^account(\d+)$/i);
        if (m) nextNum = Math.max(nextNum, Number(m[1]) + 1);
      }
      const nextVal = `account${nextNum}`;
      const existingStr = typeof rawMap.accounts === "string" && rawMap.accounts.trim() ? rawMap.accounts.trim() : "";
      rawMap.accounts = existingStr ? `${existingStr},${nextVal}` : nextVal;
      activeAccount = nextVal;
      touchLocal();
      return nextVal;
    },

    deleteAccount(accountValue = activeAccount) {
      if (!accountValue || accountValue === "main") return false;
      rawMap = deleteAccountFromMap(rawMap, accountValue);
      if (activeAccount === accountValue) {
        activeAccount = "main";
      }
      touchLocal();
      return true;
    },

    setServer(serverValue) {
      if (!SERVER_BY_VALUE[serverValue]) return;
      rawMap[`${getAccountPrefix(activeAccount)}server`] = serverValue;
      touchLocal();
    },

    setWishUid(uid) {
      const clean = String(uid || "").trim();
      if (clean) {
        rawMap[`${getAccountPrefix(activeAccount)}wish-uid`] = clean;
      }
    },

    setBannerData(bannerId, bannerData, { scheduleCloud = true } = {}) {
      const prefix = getAccountPrefix(activeAccount);
      rawMap[`${prefix}wish-counter-${bannerId}`] = bannerData;
      const existingChars = rawMap[`${prefix}characters`];
      const syncedChars = computeCharactersFromWishes(
        existingChars && typeof existingChars === "object" ? existingChars : null,
        BANNER_LIST.map((b) => rawMap[`${prefix}wish-counter-${b.id}`])
      );
      if (Object.keys(syncedChars).length > 0 || (existingChars && typeof existingChars === "object")) {
        rawMap[`${prefix}characters`] = syncedChars;
        rawMap[`${prefix}collectables-updated`] = false;
      }
      touchLocal({ scheduleCloud });
    },

    setAchievementDone(catId, achId, done) {
      const key = `${getAccountPrefix(activeAccount)}achievement`;
      if (!rawMap[key] || typeof rawMap[key] !== "object") rawMap[key] = {};
      if (!rawMap[key][catId] || typeof rawMap[key][catId] !== "object") rawMap[key][catId] = {};
      if (done) {
        rawMap[key][catId][achId] = true;
      } else {
        delete rawMap[key][catId][achId];
      }
      touchLocal();
    },

    setAchievementTierStates(catId, entries) {
      const key = `${getAccountPrefix(activeAccount)}achievement`;
      if (!rawMap[key] || typeof rawMap[key] !== "object") rawMap[key] = {};
      if (!rawMap[key][catId] || typeof rawMap[key][catId] !== "object") rawMap[key][catId] = {};
      for (const { id, done } of entries) {
        if (done) rawMap[key][catId][id] = true;
        else delete rawMap[key][catId][id];
      }
      touchLocal();
    },

    toggleAchievementChecklistItem(achId, stepIndex, checked) {
      const key = `${getAccountPrefix(activeAccount)}achievement-checklist`;
      if (!rawMap[key] || typeof rawMap[key] !== "object") rawMap[key] = {};
      if (!rawMap[key][achId] || typeof rawMap[key][achId] !== "object") rawMap[key][achId] = {};
      rawMap[key][achId][stepIndex] = Boolean(checked);
      touchLocal();
    },

    replaceAllFromPaimonImport(importedData) {
      rawMap = stripForbiddenKeysDeep(importedData);
      ensureValidActiveAccount();
      pendingConflict = null;
      touchLocal();
    },

    exportPaimonJsonString() {
      return serializePaimonExportJson(rawMap);
    },

    async resolveConflict(choice) {
      if (!pendingConflict) return;
      if (choice === "cloud") {
        rawMap = stripForbiddenKeysDeep(pendingConflict.cloudData);
        ensureValidActiveAccount();
        pendingConflict = null;
        await idbWrite({ rawMap, activeAccount });
        syncState = "synced";
        emit();
      } else if (choice === "local") {
        pendingConflict = null;
        await pushToCloud();
      }
    },

    async clearLocalAndCloud({ clearCloud = false } = {}) {
      rawMap = {};
      activeAccount = "main";
      pendingConflict = null;
      await idbWrite({ rawMap, activeAccount });
      if (clearCloud && isSignedIn()) {
        try {
          await authorizedFetch("/user/genshin", { method: "DELETE" });
          cloudMeta = { updatedAt: null, etag: "", loadedForUid: getUser()?.uid || null };
          syncState = "synced";
        } catch {
          syncState = "error";
        }
      } else {
        syncState = isSignedIn() ? "dirty" : "local";
      }
      emit();
    },

    pullFromCloud,
    pushToCloud,
    resetCloudSession() {
      if (pushTimer) {
        clearTimeout(pushTimer);
        pushTimer = null;
      }
      cloudMeta = { updatedAt: null, etag: "", loadedForUid: null };
      pendingConflict = null;
      syncState = "local";
      syncError = "";
      emit();
    },
  };
}
