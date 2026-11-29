/**
 * Shared Bookmarks Store, TTL Engine, Sync LWW Merge & Button Helpers
 * Imports only lightweight pure helpers from ./utils.js so index.html stays tiny.
 */

import {
  escapeHtml,
  sanitizeHttpUrl,
  fmtShortDate,
  readJsonStorage,
  writeJsonStorage,
} from "./utils.js";

let shareCardModulePromise = null;
function loadShareCardModule() {
  if (!shareCardModulePromise) {
    shareCardModulePromise = import("./share-card.js");
  }
  return shareCardModulePromise;
}

const SHARE_ORIGIN = "https://colintan.dev";
const SHARE_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 3L3 10.5L11 13L13.5 21Z"/><path d="M11 13L21 3" fill="none"/></svg>`;
const CHECK_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="19 8 10 17 5 12" fill="none"/></svg>`;
const SHARE_LINK_ICON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`;
const SHARE_IMAGE_ICON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2.5" ry="2.5"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`;

function showToast(msg) {
  if (typeof document === "undefined") return;
  let el = document.querySelector(".auth-toast[data-shared-toast]");
  if (!el) {
    el = document.createElement("div");
    el.className = "auth-toast";
    el.dataset.sharedToast = "1";
    el.setAttribute("role", "status");
    document.body.appendChild(el);
  }
  el.textContent = String(msg ?? "");
  el.classList.remove("hidden");
  window.clearTimeout(el._t);
  el._t = window.setTimeout(() => el.classList.add("hidden"), 2600);
}

export function buildCardShareUrl({ edition, date, id } = {}) {
  if (!date || !id) return "";
  const ed = edition === "weekly" ? "w" : "d";
  return `${SHARE_ORIGIN}/s/${ed}/${encodeURIComponent(date)}/${encodeURIComponent(id)}`;
}

export function buildPageShareUrl({ edition, date } = {}) {
  const path = edition === "weekly" ? "/weekly/" : "/briefing/";
  if (date) return `${SHARE_ORIGIN}${path}?date=${encodeURIComponent(date)}`;
  return `${SHARE_ORIGIN}${path}`;
}

export function makeShareSlug(raw, prefix = "item", maxLen = 48) {
  const base = String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen);
  return `${prefix}-${base || "1"}`;
}

export function renderShareButton({
  edition,
  date,
  id,
  title = "story",
  extraClass = "",
  directUrl = "",
} = {}) {
  const url = directUrl || buildCardShareUrl({ edition, date, id });
  if (!url) return "";
  const safeUrlAttr = escapeHtml(url);
  const safeTitle = escapeHtml(String(title || "story").trim() || "story");
  const cls = `share-btn${extraClass ? ` ${escapeHtml(extraClass)}` : ""}`;
  return `<button type="button" class="${cls}" data-share-url="${safeUrlAttr}" data-share-title="${safeTitle}" aria-label="Share ${safeTitle}" title="Share">${SHARE_SVG}</button>`;
}

export function syncPageShareButton(btn, { edition, date, title } = {}) {
  if (!btn) return;
  const url = buildPageShareUrl({ edition, date });
  const cleanTitle = String(title || (edition === "weekly" ? "Weekly Briefing" : "Daily Briefing")).trim();
  btn.dataset.shareUrl = url;
  btn.dataset.shareTitle = cleanTitle;
  btn.dataset.shareMode = edition === "weekly" ? "page-weekly" : "page-daily";
}

export const BOOKMARKS_STORAGE_KEY = "briefing-bookmarks-v1";
export const MAX_BOOKMARKS = 100;
export const ARCHIVE_TTL_DAYS = Object.freeze({ daily: 30, weekly: 182 });
export const EXPIRING_SOON_DAYS = 7;
export const TOMBSTONE_MAX_AGE_SEC = 35 * 86400;
export const MAX_TOMBSTONES = 100;

function escapeSelectorVal(val) {
  const s = String(val ?? "");
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(s);
  }
  return s.replace(/["\\]/g, "\\$&");
}

function safeReadStorage(key) {
  return readJsonStorage(key);
}

function safeWriteStorage(key, value) {
  return writeJsonStorage(key, value);
}

export function makeBookmarkKey({ edition, date, section, id, region = null } = {}) {
  const ed = String(edition ?? "").trim();
  const dt = String(date ?? "").trim();
  const sec = String(section ?? "").trim();
  const itemId = String(id ?? "").trim();
  const reg = region ? String(region).trim() : "";
  if (sec === "local_news" && reg) {
    return `${ed}:${dt}:${sec}:${reg}:${itemId}`;
  }
  return `${ed}:${dt}:${sec}:${itemId}`;
}

function resolveKey(refOrKey) {
  if (typeof refOrKey === "string") return refOrKey.trim();
  if (refOrKey && typeof refOrKey === "object") return makeBookmarkKey(refOrKey);
  return "";
}

export function buildBookmarkRecord({
  edition,
  date,
  section,
  id,
  region = null,
  lang = null,
  kind = null,
  title = "",
  badge = "",
  source = "",
  url = "",
  saved_at = null,
} = {}) {
  const ed = edition === "weekly" ? "weekly" : "daily";
  const dt = String(date ?? "").trim().slice(0, 10);
  const sec = String(section ?? "").trim().slice(0, 32);
  const itemId = String(id ?? "").trim().slice(0, 80);
  const tsNum = Number(saved_at);
  const savedAt =
    Number.isFinite(tsNum) && tsNum > 0 ? Math.floor(tsNum) : Math.floor(Date.now() / 1000);
  const cleanTitle = String(title ?? "").trim().slice(0, 140) || itemId.slice(0, 140) || "Saved story";

  const record = {
    edition: ed,
    date: dt,
    section: sec,
    id: itemId,
    saved_at: savedAt,
    title: cleanTitle,
    badge: String(badge ?? "").trim().slice(0, 32),
    source: String(source ?? "").trim().slice(0, 40),
    url: sanitizeHttpUrl(url, 320),
  };

  const reg = region ? String(region).trim().slice(0, 32) : "";
  const lg = lang ? String(lang).trim().slice(0, 16) : "";
  const kd = kind ? String(kind).trim().slice(0, 24) : "";
  if (reg) record.region = reg;
  if (lg) record.lang = lg;
  if (kd) record.kind = kd;

  return record;
}

function isValidRecord(rec) {
  return Boolean(
    rec &&
      (rec.edition === "daily" || rec.edition === "weekly") &&
      /^\d{4}-\d{2}-\d{2}$/.test(rec.date) &&
      rec.section &&
      rec.id
  );
}

export function computeBookmarkTtl(
  record,
  { nowMs = Date.now(), ttlOverrides = null, availableDatesSet = null } = {}
) {
  const edition = record?.edition === "weekly" ? "weekly" : "daily";
  const ttlDays = Number(ttlOverrides?.[edition] ?? ARCHIVE_TTL_DAYS[edition] ?? 30);
  const editionMs = Date.parse(`${record?.date || ""}T00:00:00Z`);

  if (Number.isNaN(editionMs)) {
    return {
      status: "expired",
      label: "Archive expired · Showing saved link",
      daysRemaining: -1,
      expiresDate: "",
      expiresReadable: "",
      expiresMs: 0,
      ttlDays,
    };
  }

  const todayUtcDay = Math.floor(nowMs / 86400000);
  const editionUtcDay = Math.floor(editionMs / 86400000);
  const expiresMs = (editionUtcDay + ttlDays) * 86400000;
  const expiresDate = new Date(expiresMs).toISOString().slice(0, 10);
  const daysRemaining = editionUtcDay + ttlDays - todayUtcDay;
  const expiresReadable = fmtShortDate(expiresDate);

  let status;
  let label;

  if (availableDatesSet && !availableDatesSet.has(record.date)) {
    status = "expired";
    label = `Archive expired (${expiresReadable}) · Showing saved link`;
  } else if (daysRemaining > EXPIRING_SOON_DAYS) {
    status = "active";
    label = `Available for ${daysRemaining} days (until ${expiresReadable})`;
  } else if (daysRemaining >= 2) {
    status = "expiring_soon";
    label = `Expires in ${daysRemaining} days (until ${expiresReadable})`;
  } else if (daysRemaining === 1) {
    status = "expiring_soon";
    label = `Expires tomorrow (${expiresReadable})`;
  } else if (daysRemaining === 0) {
    status = "expiring_soon";
    label = `Expires today (${expiresReadable})`;
  } else {
    status = "expiring_soon";
    label = `Past ${ttlDays}-day window · May rotate out soon`;
  }

  return {
    status,
    label,
    daysRemaining,
    expiresDate,
    expiresReadable,
    expiresMs,
    ttlDays,
  };
}

/* ---------- Internal In-Memory Cache & Persistence ---------- */

let cacheMap = null; // Map<string, BookmarkRecord>
let deletedMap = null; // Map<string, number>
const changeListeners = new Set();
let syncAdapter = null;
let pendingStorageSync = false;

function pruneDeletedMap(map, nowSec = Math.floor(Date.now() / 1000)) {
  const cutoff = nowSec - TOMBSTONE_MAX_AGE_SEC;
  const entries = [];
  for (const [k, ts] of map.entries()) {
    const n = Math.floor(Number(ts));
    if (k && Number.isFinite(n) && n >= cutoff) {
      entries.push([k, n]);
    }
  }
  entries.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const capped = entries.slice(0, MAX_TOMBSTONES);
  return new Map(capped);
}

function capItemsMap(map) {
  if (map.size <= MAX_BOOKMARKS) return map;
  const entries = [...map.entries()].sort((a, b) => {
    const diff = (b[1].saved_at || 0) - (a[1].saved_at || 0);
    if (diff !== 0) return diff;
    return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
  });
  return new Map(entries.slice(0, MAX_BOOKMARKS));
}

function normalizeItemsInput(rawItems) {
  const list = Array.isArray(rawItems)
    ? rawItems
    : rawItems && typeof rawItems === "object"
    ? Object.values(rawItems)
    : [];
  const out = new Map();
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const rec = buildBookmarkRecord(raw);
    if (!isValidRecord(rec)) continue;
    const key = makeBookmarkKey(rec);
    const prev = out.get(key);
    if (!prev || rec.saved_at >= prev.saved_at) {
      out.set(key, rec);
    }
  }
  return out;
}

function loadFromStorage() {
  const raw = safeReadStorage(BOOKMARKS_STORAGE_KEY);
  const nextItems = normalizeItemsInput(raw?.items ?? raw?.bookmarks ?? []);
  const nextDeleted = new Map();
  if (raw?.deleted && typeof raw.deleted === "object") {
    for (const [k, ts] of Object.entries(raw.deleted)) {
      const n = Math.floor(Number(ts));
      if (k && Number.isFinite(n) && n > 0) {
        nextDeleted.set(k, n);
      }
    }
  }
  cacheMap = capItemsMap(nextItems);
  deletedMap = pruneDeletedMap(nextDeleted);
}

function ensureCache() {
  if (!cacheMap || !deletedMap) {
    loadFromStorage();
  }
}

function sortedItemsArray(map) {
  return [...map.values()]
    .sort((a, b) => {
      const diff = (b.saved_at || 0) - (a.saved_at || 0);
      if (diff !== 0) return diff;
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      const ka = makeBookmarkKey(a);
      const kb = makeBookmarkKey(b);
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    })
    .map((rec) => ({ ...rec }));
}

function persistCache(nowSec = Math.floor(Date.now() / 1000)) {
  ensureCache();
  deletedMap = pruneDeletedMap(deletedMap, nowSec);
  cacheMap = capItemsMap(cacheMap);
  const envelope = {
    version: 1,
    items: sortedItemsArray(cacheMap),
    deleted: Object.fromEntries(deletedMap.entries()),
  };
  safeWriteStorage(BOOKMARKS_STORAGE_KEY, envelope);
  return envelope;
}

function emitChange(payload) {
  for (const fn of changeListeners) {
    try {
      fn(payload);
    } catch {
      // Isolate listener errors
    }
  }
}

function notifyLocalMutation(meta = {}) {
  emitChange({ source: "local", count: cacheMap.size, ...meta });
  try {
    syncAdapter?.onLocalChange?.(meta);
  } catch {
    // Isolate adapter errors
  }
}

/* ---------- Public Store API ---------- */

export function getBookmarks() {
  ensureCache();
  return sortedItemsArray(cacheMap);
}

export function getBookmarkEnvelope() {
  ensureCache();
  return {
    version: 1,
    items: sortedItemsArray(cacheMap),
    deleted: Object.fromEntries(deletedMap.entries()),
  };
}

export function isBookmarked(refOrKey) {
  ensureCache();
  const key = resolveKey(refOrKey);
  return key ? cacheMap.has(key) : false;
}

export function addBookmark(input) {
  ensureCache();
  const record = buildBookmarkRecord(input);
  const key = makeBookmarkKey(record);
  if (!isValidRecord(record)) {
    return { ok: false, saved: false, reason: "invalid", key, count: cacheMap.size };
  }

  const alreadySaved = cacheMap.has(key);
  if (!alreadySaved && cacheMap.size >= MAX_BOOKMARKS) {
    return {
      ok: false,
      saved: false,
      reason: "limit_reached",
      limit: MAX_BOOKMARKS,
      key,
      count: cacheMap.size,
    };
  }

  const prevDel = deletedMap.get(key) || 0;
  if (prevDel >= record.saved_at) {
    record.saved_at = prevDel + 1;
  }

  cacheMap.set(key, record);
  deletedMap.delete(key);
  persistCache();
  notifyLocalMutation({ key, saved: true, record });
  return { ok: true, saved: true, key, record: { ...record }, count: cacheMap.size };
}

export function removeBookmark(refOrKey) {
  ensureCache();
  const key = resolveKey(refOrKey);
  if (!key || !cacheMap.has(key)) {
    return { ok: false, saved: false, reason: "not_found", key, count: cacheMap.size };
  }

  const existing = cacheMap.get(key);
  const nowSec = Math.floor(Date.now() / 1000);
  const delTs = Math.max(nowSec, (existing?.saved_at || 0) + 1);

  cacheMap.delete(key);
  deletedMap.set(key, delTs);
  persistCache();
  notifyLocalMutation({ key, saved: false });
  return { ok: true, saved: false, key, count: cacheMap.size };
}

export function toggleBookmark(input) {
  ensureCache();
  const key = resolveKey(input);
  if (!key) {
    return { ok: false, saved: false, reason: "invalid", key: "", count: cacheMap.size };
  }
  if (cacheMap.has(key)) {
    return removeBookmark(key);
  }
  return addBookmark(input);
}

export function clearExpiredBookmarks(
  availableDatesByEdition = null,
  { ttlOverrides = null, nowMs = Date.now() } = {}
) {
  ensureCache();
  const dateSets = {};
  for (const ed of ["daily", "weekly"]) {
    const raw = availableDatesByEdition?.[ed];
    if (raw instanceof Set) dateSets[ed] = raw;
    else if (Array.isArray(raw)) dateSets[ed] = new Set(raw);
  }

  const nowSec = Math.floor(nowMs / 1000);
  const removedKeys = [];
  for (const [key, rec] of cacheMap.entries()) {
    const availSet = dateSets[rec.edition] || null;
    const ttl = computeBookmarkTtl(rec, { nowMs, ttlOverrides, availableDatesSet: availSet });
    const isExpired = availSet ? ttl.status === "expired" : ttl.daysRemaining < 0;
    if (isExpired) {
      removedKeys.push(key);
      const delTs = Math.max(nowSec, (rec.saved_at || 0) + 1);
      cacheMap.delete(key);
      deletedMap.set(key, delTs);
    }
  }

  if (removedKeys.length > 0) {
    persistCache();
    notifyLocalMutation({ removedKeys, saved: false });
  }

  return { removedCount: removedKeys.length, removedKeys, count: cacheMap.size };
}

function isRecordStale(rec, maxAgeSec, nowSec) {
  const savedAt = Number(rec?.saved_at || 0);
  if (Number.isFinite(savedAt) && savedAt > 0) {
    return nowSec - savedAt > maxAgeSec;
  }
  const dateMs = Date.parse(`${rec?.date || ""}T00:00:00Z`);
  if (!Number.isNaN(dateMs)) {
    return nowSec - Math.floor(dateMs / 1000) > maxAgeSec;
  }
  return false;
}

export function countStaleBookmarks({ maxAgeDays = 7, nowMs = Date.now() } = {}) {
  ensureCache();
  const nowSec = Math.floor(nowMs / 1000);
  const maxAgeSec = Math.max(1, Number(maxAgeDays) || 7) * 86400;
  let n = 0;
  for (const rec of cacheMap.values()) {
    if (isRecordStale(rec, maxAgeSec, nowSec)) n += 1;
  }
  return n;
}

export function clearStaleBookmarks({ maxAgeDays = 7, nowMs = Date.now() } = {}) {
  ensureCache();
  const nowSec = Math.floor(nowMs / 1000);
  const maxAgeSec = Math.max(1, Number(maxAgeDays) || 7) * 86400;
  const removedKeys = [];
  for (const [key, rec] of cacheMap.entries()) {
    if (isRecordStale(rec, maxAgeSec, nowSec)) {
      removedKeys.push(key);
      const delTs = Math.max(nowSec, (rec.saved_at || 0) + 1);
      cacheMap.delete(key);
      deletedMap.set(key, delTs);
    }
  }
  if (removedKeys.length > 0) {
    persistCache();
    notifyLocalMutation({ removedKeys, saved: false });
  }
  return { removedCount: removedKeys.length, removedKeys, count: cacheMap.size };
}

export function clearAllBookmarks({ nowMs = Date.now() } = {}) {
  ensureCache();
  const nowSec = Math.floor(nowMs / 1000);
  const removedKeys = [];
  for (const [key, rec] of cacheMap.entries()) {
    removedKeys.push(key);
    const delTs = Math.max(nowSec, (rec.saved_at || 0) + 1);
    cacheMap.delete(key);
    deletedMap.set(key, delTs);
  }
  if (removedKeys.length > 0) {
    persistCache();
    notifyLocalMutation({ removedKeys, saved: false });
  }
  return { removedCount: removedKeys.length, removedKeys, count: cacheMap.size };
}

export function getBookmarkStats(
  ttlOverrides = null,
  availableDatesByEdition = null,
  nowMs = Date.now()
) {
  ensureCache();
  const dateSets = {};
  for (const ed of ["daily", "weekly"]) {
    const raw = availableDatesByEdition?.[ed];
    if (raw instanceof Set) dateSets[ed] = raw;
    else if (Array.isArray(raw)) dateSets[ed] = new Set(raw);
  }

  const stats = {
    total: cacheMap.size,
    daily: 0,
    weekly: 0,
    aroundTheWorld: 0,
    active: 0,
    expiringSoon: 0,
    expired: 0,
  };

  for (const rec of cacheMap.values()) {
    if (rec.edition === "daily") stats.daily += 1;
    else if (rec.edition === "weekly") stats.weekly += 1;
    if (rec.section === "around_the_world") stats.aroundTheWorld += 1;

    const availSet = dateSets[rec.edition] || null;
    const ttl = computeBookmarkTtl(rec, { nowMs, ttlOverrides, availableDatesSet: availSet });
    if (ttl.status === "expired") stats.expired += 1;
    else if (ttl.status === "expiring_soon") stats.expiringSoon += 1;
    else stats.active += 1;
  }

  return stats;
}

/* ---------- Sync & LWW Merge API ---------- */

export function registerSyncAdapter(adapter) {
  syncAdapter = adapter && typeof adapter.onLocalChange === "function" ? adapter : null;
}

export function onBookmarksChange(listener) {
  if (typeof listener !== "function") return () => {};
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

export function exportForSync() {
  ensureCache();
  deletedMap = pruneDeletedMap(deletedMap);
  return {
    items: sortedItemsArray(cacheMap),
    deleted: Object.fromEntries(deletedMap.entries()),
  };
}

function mapsEqualBookmarks(aMap, bMap) {
  if (aMap.size !== bMap.size) return false;
  for (const [k, a] of aMap.entries()) {
    const b = bMap.get(k);
    if (!b) return false;
    if (
      a.saved_at !== b.saved_at ||
      a.title !== b.title ||
      a.badge !== b.badge ||
      a.source !== b.source ||
      a.url !== b.url ||
      (a.region || "") !== (b.region || "") ||
      (a.lang || "") !== (b.lang || "") ||
      (a.kind || "") !== (b.kind || "")
    ) {
      return false;
    }
  }
  return true;
}

function mapsEqualDeleted(aMap, bMap) {
  if (aMap.size !== bMap.size) return false;
  for (const [k, ts] of aMap.entries()) {
    if (bMap.get(k) !== ts) return false;
  }
  return true;
}

export function mergeFromRemote(
  remoteItems = [],
  remoteDeleted = {},
  { nowSec = Math.floor(Date.now() / 1000) } = {}
) {
  ensureCache();

  const remoteItemMap = capItemsMap(normalizeItemsInput(remoteItems));
  const remoteDelRaw = new Map();
  if (remoteDeleted && typeof remoteDeleted === "object") {
    for (const [k, ts] of Object.entries(remoteDeleted)) {
      const n = Math.floor(Number(ts));
      if (k && Number.isFinite(n) && n > 0) {
        remoteDelRaw.set(k, n);
      }
    }
  }
  const remoteDelMap = pruneDeletedMap(remoteDelRaw, nowSec);
  const localDelPruned = pruneDeletedMap(deletedMap, nowSec);

  const allKeys = new Set([
    ...cacheMap.keys(),
    ...remoteItemMap.keys(),
    ...localDelPruned.keys(),
    ...remoteDelMap.keys(),
  ]);

  const mergedItems = new Map();
  const mergedDeleted = new Map();

  for (const key of allKeys) {
    const localItem = cacheMap.get(key) || null;
    const remoteItem = remoteItemMap.get(key) || null;
    let bestItem = null;
    if (localItem && remoteItem) {
      bestItem = remoteItem.saved_at >= localItem.saved_at ? remoteItem : localItem;
    } else {
      bestItem = remoteItem || localItem;
    }

    const lDel = localDelPruned.get(key) || 0;
    const rDel = remoteDelMap.get(key) || 0;
    const bestDel = Math.max(lDel, rDel);

    if (bestItem && bestItem.saved_at > bestDel) {
      mergedItems.set(key, bestItem);
    } else if (bestDel > 0) {
      mergedDeleted.set(key, bestDel);
    }
  }

  const finalItems = capItemsMap(mergedItems);
  const finalDeleted = pruneDeletedMap(mergedDeleted, nowSec);

  const localChanged =
    !mapsEqualBookmarks(cacheMap, finalItems) || !mapsEqualDeleted(deletedMap, finalDeleted);
  const differsFromRemote =
    !mapsEqualBookmarks(remoteItemMap, finalItems) || !mapsEqualDeleted(remoteDelMap, finalDeleted);

  cacheMap = finalItems;
  deletedMap = finalDeleted;

  if (localChanged) {
    persistCache(nowSec);
    emitChange({ source: "remote", count: cacheMap.size });
  }

  return {
    changed: localChanged,
    differsFromRemote,
    count: cacheMap.size,
    items: sortedItemsArray(cacheMap),
    deleted: Object.fromEntries(deletedMap.entries()),
  };
}

/* ---------- DOM Button Helpers ---------- */

const BOOKMARK_SVG = `<svg viewBox="0 0 24 26" aria-hidden="true"><path d="M4.5 0h15v23.5l-7.5-4.8-7.5 4.8V0z"/></svg>`;

export function renderBookmarkButton(key, { saved = false, label = "story", extraClass = "", share = null } = {}) {
  const safeKey = escapeHtml(key);
  const cleanLabel = String(label || "story").trim() || "story";
  const safeLabel = escapeHtml(cleanLabel);
  const ariaLabel = saved
    ? `Remove ${safeLabel} from bookmarks`
    : `Bookmark ${safeLabel}`;
  const title = saved ? "Saved in Bookmarks (click to remove)" : "Save to Bookmarks";
  const cls = `bookmark-btn${saved ? " is-saved" : ""}${extraClass ? ` ${escapeHtml(extraClass)}` : ""}`;
  const shareHtml = share ? renderShareButton({ ...share, title: share.title || cleanLabel }) : "";
  return `${shareHtml}<button type="button" class="${cls}" data-bookmark-key="${safeKey}" data-bookmark-label="${safeLabel}" aria-pressed="${saved ? "true" : "false"}" aria-label="${ariaLabel}" title="${title}">${BOOKMARK_SVG}</button>`;
}

export function createBookmarkRegistry({ edition, getDate }) {
  const map = new Map();
  return {
    clear() {
      map.clear();
    },
    get(key) {
      return map.get(key);
    },
    register({
      section,
      id,
      region = null,
      lang = null,
      kind = null,
      title = "",
      badge = "",
      source = "",
      url = "",
      label = "story",
    }) {
      if (!id) return "";
      const date = String(getDate?.() || "");
      const key = makeBookmarkKey({ edition, date, section, id, region });
      map.set(
        key,
        buildBookmarkRecord({
          edition,
          date,
          section,
          id,
          region,
          lang,
          kind,
          title,
          badge: badge || section,
          source,
          url,
        })
      );
      return renderBookmarkButton(key, {
        saved: isBookmarked(key),
        label: title || label,
        share: { edition, date, id, title: title || label },
      });
    },
  };
}

export function bindBookmarkCountBadge(
  el,
  { format = (n) => `(${n})`, syncButtons = false } = {}
) {
  const update = () => {
    if (el) {
      const { total } = getBookmarkStats();
      if (total > 0) {
        el.textContent = format(total);
        el.classList.remove("hidden");
      } else {
        el.textContent = "";
        el.classList.add("hidden");
      }
    }
    if (syncButtons) syncBookmarkButtons();
  };
  update();
  const unsub = onBookmarksChange(update);
  return { update, unsub };
}

function applyButtonNodeState(btn, saved) {
  const label = btn.dataset.bookmarkLabel || "story";
  btn.classList.toggle("is-saved", saved);
  btn.setAttribute("aria-pressed", saved ? "true" : "false");
  btn.setAttribute(
    "aria-label",
    saved ? `Remove ${label} from bookmarks` : `Bookmark ${label}`
  );
  btn.setAttribute(
    "title",
    saved ? "Saved in Bookmarks (click to remove)" : "Save to Bookmarks"
  );
}

export function updateBookmarkButtonNodes(key, saved, root = typeof document !== "undefined" ? document : null) {
  if (!root || !key) return;
  const sel = `[data-bookmark-key="${escapeSelectorVal(key)}"]`;
  root.querySelectorAll(sel).forEach((btn) => applyButtonNodeState(btn, Boolean(saved)));
}

export function syncBookmarkButtons(root = typeof document !== "undefined" ? document : null) {
  if (!root) return;
  ensureCache();
  root.querySelectorAll("[data-bookmark-key]").forEach((btn) => {
    const key = btn.dataset.bookmarkKey;
    if (key) applyButtonNodeState(btn, cacheMap.has(key));
  });
}

export function bindBookmarkToggle(
  root,
  resolveRecordByKey,
  { onToggle = null, onLimitReached = null } = {}
) {
  if (!root || typeof root.addEventListener !== "function") return () => {};

  let sharePop = null;
  let activeShareBtn = null;

  const closeSharePop = () => {
    if (sharePop) sharePop.classList.add("hidden");
    activeShareBtn = null;
  };

  const ensureSharePop = () => {
    if (sharePop) return sharePop;
    sharePop = document.createElement("div");
    sharePop.className = "share-popover hidden";
    sharePop.setAttribute("role", "menu");
    sharePop.setAttribute("aria-label", "Share options");
    sharePop.innerHTML = `
      <button type="button" class="share-pop-btn" data-share-action="link" role="menuitem" aria-label="Share link" title="Share link">${SHARE_LINK_ICON_SVG}</button>
      <button type="button" class="share-pop-btn" data-share-action="image" role="menuitem" aria-label="Share as image" title="Share as image">${SHARE_IMAGE_ICON_SVG}</button>
    `;
    document.body.appendChild(sharePop);

    sharePop.addEventListener("click", async (ev) => {
      const actBtn = ev.target?.closest?.(".share-pop-btn[data-share-action]");
      if (!actBtn || !activeShareBtn) return;
      ev.preventDefault();
      ev.stopPropagation();

      const action = actBtn.dataset.shareAction;
      const targetBtn = activeShareBtn;
      const shareUrl = targetBtn.dataset.shareUrl;
      const shareTitle = targetBtn.dataset.shareTitle || document.title;
      const shareMode = targetBtn.dataset.shareMode || "";
      const isPageShare = shareMode.startsWith("page-");
      const cardEl = isPageShare ? null : targetBtn.closest?.(CARD_SELECTOR);
      const savedIconHtml = targetBtn.innerHTML;
      closeSharePop();
      const masthead = document.querySelector(".masthead.is-overflow-open");
      if (masthead) {
        masthead.classList.remove("is-overflow-open");
        masthead.querySelector(".masthead-overflow-btn")?.setAttribute("aria-expanded", "false");
      }

      const flashCopied = () => {
        targetBtn.classList.add("is-copied");
        targetBtn.innerHTML = CHECK_SVG;
        window.setTimeout(() => {
          targetBtn.classList.remove("is-copied");
          targetBtn.innerHTML = savedIconHtml || SHARE_SVG;
        }, 1600);
      };

      if (action === "link") {
        if (!shareUrl) return;
        const noun = isPageShare ? "Page" : "Card";
        const copyFallback = () => {
          if (navigator.clipboard?.writeText) {
            navigator.clipboard
              .writeText(shareUrl)
              .then(() => {
                flashCopied();
                showToast(`${noun} link copied to clipboard`);
              })
              .catch(() => {
                window.prompt(`Copy ${noun.toLowerCase()} link:`, shareUrl);
              });
          } else {
            window.prompt(`Copy ${noun.toLowerCase()} link:`, shareUrl);
          }
        };
        const isTouch = window.matchMedia?.("(hover: none), (pointer: coarse)")?.matches;
        if (isTouch && typeof navigator.share === "function") {
          navigator.share({ title: shareTitle, url: shareUrl }).catch((err) => {
            if (err?.name !== "AbortError") copyFallback();
          });
        } else {
          copyFallback();
        }
        return;
      }

      if (action === "image") {
        if (!isPageShare && !cardEl) return;
        const noun = isPageShare ? "Briefing" : "Card";
        try {
          const { renderCardToPngBlob } = await loadShareCardModule();
          const { blob, file, filename } = await renderCardToPngBlob(cardEl, {
            title: shareTitle,
            mode: shareMode,
          });
          const downloadFallback = () => {
            const objUrl = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = objUrl;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            window.setTimeout(() => URL.revokeObjectURL(objUrl), 2000);
            flashCopied();
            showToast(`${noun} image saved`);
          };
          const copyImageFallback = async () => {
            if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
              try {
                await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
                flashCopied();
                showToast(`${noun} image copied to clipboard`);
                return;
              } catch {
                // Fall back to download
              }
            }
            downloadFallback();
          };
          const isTouch = window.matchMedia?.("(hover: none), (pointer: coarse)")?.matches;
          if (
            isTouch &&
            file &&
            typeof navigator.share === "function" &&
            (!navigator.canShare || navigator.canShare({ files: [file] }))
          ) {
            try {
              await navigator.share({ files: [file] });
              flashCopied();
            } catch (err) {
              if (err?.name !== "AbortError") await copyImageFallback();
            }
          } else {
            await copyImageFallback();
          }
        } catch (err) {
          console.error("[share-card] failed:", err);
          showToast(`Could not render ${noun.toLowerCase()} image`);
        }
      }
    });

    return sharePop;
  };

  const openSharePopFor = (btn) => {
    const pop = ensureSharePop();
    if (activeShareBtn === btn && !pop.classList.contains("hidden")) {
      closeSharePop();
      return;
    }
    activeShareBtn = btn;
    // Warm-preload the share-card renderer while the user chooses Link vs Image
    loadShareCardModule().catch(() => {});
    pop.classList.remove("hidden");
    const rect = btn.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const left = Math.max(
      12,
      Math.min(window.innerWidth - popRect.width - 12, rect.left + rect.width / 2 - popRect.width / 2)
    );
    let top = rect.top - popRect.height - 6;
    if (top < 12) top = rect.bottom + 6;
    pop.style.left = `${left.toFixed(1)}px`;
    pop.style.top = `${top.toFixed(1)}px`;
  };

  const shareClickHandler = (e) => {
    const shareBtn = e.target?.closest?.(".share-btn[data-share-url]");
    if (!shareBtn) return;
    if (!root.contains(shareBtn) && !shareBtn.dataset.shareMode?.startsWith("page-")) return;
    e.preventDefault();
    e.stopPropagation();
    openSharePopFor(shareBtn);
  };

  const handler = (e) => {
    const btn = e.target?.closest?.(".bookmark-btn[data-bookmark-key]");
    if (!btn || !root.contains(btn)) return;
    e.preventDefault();
    e.stopPropagation();

    const key = btn.dataset.bookmarkKey;
    if (!key) return;

    let res;
    if (isBookmarked(key)) {
      res = removeBookmark(key);
    } else {
      const rec = typeof resolveRecordByKey === "function" ? resolveRecordByKey(key, btn) : null;
      if (!rec) return;
      res = addBookmark(rec);
    }

    if (res.reason === "limit_reached") {
      onLimitReached?.(res, btn);
      return;
    }

    if (res.ok) {
      updateBookmarkButtonNodes(key, res.saved, typeof document !== "undefined" ? document : root);
      onToggle?.(res, btn);
    }
  };

  const CARD_SELECTOR =
    ".news-card, .positive-card, .geo-fact-popover, .geo-mobile-card, .brief-panel, .quote-card:not([data-symbol]), .quote-card.is-expanded, .history-milestone, .conflict-card, .poly-card, .policy-card, .topic-card";
  let revealedCard = null;

  const setRevealedCard = (card) => {
    if (revealedCard && revealedCard !== card) {
      revealedCard.classList.remove("bm-card-revealed");
    }
    revealedCard = card || null;
    if (revealedCard) {
      revealedCard.classList.add("bm-card-revealed");
    }
  };

  const INTERACTIVE_SKIP_SEL =
    ".bookmark-btn, .share-btn, .tts-btn, .card-toggle-btn, .bm-lang-btn, .source-chip, .country-mention[data-country-code], [data-company-domain], [data-wiki-title], [data-tooltip], .ticker-tag, .sparkline-wrap, a, button";

  const revealHandler = (e) => {
    if (e.pointerType !== "touch" && e.pointerType !== "pen") return;
    const target = e.target;
    if (target?.closest?.(".bookmark-btn, .share-btn")) return;
    if (target?.closest?.(INTERACTIVE_SKIP_SEL)) {
      setRevealedCard(null);
      return;
    }
    const card = target?.closest?.(CARD_SELECTOR);
    if (card && root.contains(card)) {
      setRevealedCard(card);
    } else {
      setRevealedCard(null);
    }
  };

  const outsideClickHandler = (e) => {
    if (sharePop && !sharePop.classList.contains("hidden")) {
      if (!sharePop.contains(e.target) && !e.target?.closest?.(".share-btn")) {
        closeSharePop();
      }
    }
    if (!revealedCard) return;
    if (!revealedCard.contains(e.target) && !sharePop?.contains(e.target)) {
      setRevealedCard(null);
    }
  };

  const keydownHandler = (e) => {
    if (e.key === "Escape") closeSharePop();
  };

  root.addEventListener("click", handler);
  if (typeof document !== "undefined") {
    document.addEventListener("click", shareClickHandler);
    document.addEventListener("pointerdown", revealHandler, { passive: true });
    document.addEventListener("click", outsideClickHandler, { passive: true });
    document.addEventListener("keydown", keydownHandler);
    window.addEventListener("scroll", closeSharePop, { passive: true });
  }
  return () => {
    root.removeEventListener("click", handler);
    if (typeof document !== "undefined") {
      document.removeEventListener("click", shareClickHandler);
      document.removeEventListener("pointerdown", revealHandler);
      document.removeEventListener("click", outsideClickHandler);
      document.removeEventListener("keydown", keydownHandler);
      window.removeEventListener("scroll", closeSharePop);
    }
    sharePop?.remove();
    setRevealedCard(null);
  };
}

/* ---------- Cross-Tab Storage Reconciliation ---------- */

function reconcileFromStorage() {
  loadFromStorage();
  if (typeof document !== "undefined") {
    syncBookmarkButtons(document);
  }
  emitChange({ source: "storage", count: cacheMap.size });
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("storage", (e) => {
    if (e.key !== BOOKMARKS_STORAGE_KEY) return;
    if (typeof document !== "undefined" && document.hidden) {
      pendingStorageSync = true;
      return;
    }
    reconcileFromStorage();
  });
}

if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && pendingStorageSync) {
      pendingStorageSync = false;
      reconcileFromStorage();
    }
  });
}
