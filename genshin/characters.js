/**
 * Genshin Tracker — Characters & Constellation Tracker (/genshin/)
 *
 * Faithful port of Paimon.moe's Characters page with lossless `${prefix}characters`
 * schema (`{ default, wish, manual }`):
 * - Grid view (with optional Element section headers) & sortable Table view
 * - Smart solo/multi-toggle Element, Weapon, and Rarity filters + Ownership & Search
 * - Click any character to open the Constellation Editor modal (C0–C6 pills + manual stepper)
 * - Optional Quick Edit mode for rapid inline -/+ constellation adjustments across the roster
 * - Auto-derived & on-demand sync from Wish Counter pulls while preserving manual offsets
 */

import { escapeHtml } from "../shared/utils.js";
import { showToast } from "../shared/ui.js";
import { getItemDisplayName } from "./i18n.js";
import {
  DEFAULT_CHARACTERS,
  getCharacterEntryStats,
  getNanokaUrl,
  normalizeIsoDate,
  resolveCharacterObtainedInfo,
  summarizeCharacters,
} from "./store.js";

const NUMBER_FMT = new Intl.NumberFormat();
const FILTER_STORAGE_KEY = "genshin-chars-filters-v1";

export const ELEMENT_LIST = [
  { id: "pyro", label: "Pyro" },
  { id: "hydro", label: "Hydro" },
  { id: "anemo", label: "Anemo" },
  { id: "electro", label: "Electro" },
  { id: "dendro", label: "Dendro" },
  { id: "cryo", label: "Cryo" },
  { id: "geo", label: "Geo" },
];
const ELEMENT_ORDER_MAP = Object.fromEntries(ELEMENT_LIST.map((e, idx) => [e.id, idx]));
const ELEMENT_LABEL_MAP = Object.fromEntries(ELEMENT_LIST.map((e) => [e.id, e.label]));

export const WEAPON_TYPE_LIST = [
  { id: "sword", label: "Sword" },
  { id: "claymore", label: "Claymore" },
  { id: "polearm", label: "Polearm" },
  { id: "catalyst", label: "Catalyst" },
  { id: "bow", label: "Bow" },
];
const WEAPON_LABEL_MAP = Object.fromEntries(WEAPON_TYPE_LIST.map((w) => [w.id, w.label]));

export const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const MONTH_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
export const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const CAKE_ICON_SVG = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8"/><path d="M4 16s.5-1 2-1 2.5 2 4 2 2.5-2 4-2 2.5 2 4 2 2-1 2-1"/><path d="M2 21h20"/><path d="M7 8v3"/><path d="M12 8v3"/><path d="M17 8v3"/><path d="M7 4h.01"/><path d="M12 4h.01"/><path d="M17 4h.01"/></svg>`;

export function parseBirthday(raw) {
  if (!Array.isArray(raw) || raw.length !== 2) return null;
  const m = Number(raw[0]);
  const d = Number(raw[1]);
  if (!Number.isInteger(m) || !Number.isInteger(d) || m < 1 || m > 12 || d < 1 || d > MONTH_DAYS[m - 1]) {
    return null;
  }
  return [m, d];
}

export function formatBirthday(raw, style = "short") {
  const b = parseBirthday(raw);
  if (!b) return "";
  const [m, d] = b;
  const monthName = style === "long" ? MONTH_LONG[m - 1] : MONTH_SHORT[m - 1];
  return `${monthName} ${d}`;
}

export function compareBirthdays(a, b) {
  const ba = parseBirthday(a);
  const bb = parseBirthday(b);
  if (!ba && !bb) return 0;
  if (!ba) return 1;
  if (!bb) return -1;
  return ba[0] * 100 + ba[1] - (bb[0] * 100 + bb[1]);
}

export function buildBirthdayCalendar(characters) {
  const months = MONTH_SHORT.map((shortName, idx) => ({
    month: idx + 1,
    shortName,
    longName: MONTH_LONG[idx],
    daysInMonth: MONTH_DAYS[idx],
    entries: [],
  }));
  const byMonthDay = new Map();
  let total = 0;

  for (const [id, char] of Object.entries(characters || {})) {
    if (!char || typeof char !== "object") continue;
    const b = parseBirthday(char.birthday);
    if (!b) continue;
    const [month, day] = b;
    const entry = { id, char, month, day };
    months[month - 1].entries.push(entry);
    const key = `${month}-${day}`;
    if (!byMonthDay.has(key)) byMonthDay.set(key, []);
    byMonthDay.get(key).push(entry);
    total++;
  }

  for (const m of months) {
    m.entries.sort((a, b) => a.day - b.day || String(a.char.name || a.id).localeCompare(String(b.char.name || b.id)));
  }
  for (const list of byMonthDay.values()) {
    list.sort((a, b) => String(a.char.name || a.id).localeCompare(String(b.char.name || b.id)));
  }

  return { months, byMonthDay, total };
}

export function formatObtainedDate(isoDate) {
  const clean = normalizeIsoDate(isoDate);
  if (!clean) return "";
  const [y, m, d] = clean.split("-").map(Number);
  return `${MONTH_SHORT[m - 1]} ${d}, ${y}`;
}

const SORT_OPTIONS = [
  { value: "element", label: "Element" },
  { value: "constellation", label: "Constellation" },
  { value: "rarity", label: "Rarity" },
  { value: "name", label: "Name" },
  { value: "weapon", label: "Weapon" },
  { value: "birthday", label: "Birthday" },
  { value: "obtained", label: "Obtained Date" },
];

const VALID_SORT_KEYS = new Set([
  "element",
  "constellation",
  "rarity",
  "name",
  "weapon",
  "birthday",
  "obtained",
  "hp",
  "atk",
  "def",
]);

export function isTravelerChar(id) {
  return String(id || "").startsWith("traveler_");
}

export function isCollabChar(id) {
  return String(id || "") === "aloy";
}

export function filterVisibleCatalogCharacters(catalogCharacters, { hideTravelers = false, hideAloy = false } = {}) {
  const out = {};
  for (const [id, char] of Object.entries(catalogCharacters || {})) {
    if (!char) continue;
    if (hideTravelers && isTravelerChar(id)) continue;
    if (hideAloy && isCollabChar(id)) continue;
    out[id] = char;
  }
  return out;
}

function makeAllTrue(keys) {
  return Object.fromEntries(keys.map((k) => [k, true]));
}

function defaultFilterConfig() {
  return {
    view: "grid",
    sortBy: "element",
    sortAsc: true,
    ownership: "all",
    elements: makeAllTrue(ELEMENT_LIST.map((e) => e.id)),
    weapons: makeAllTrue(WEAPON_TYPE_LIST.map((w) => w.id)),
    rarities: { 5: true, 4: true },
    hideTravelers: false,
    hideAloy: false,
    highlightNew: false,
  };
}

function loadSavedFilters() {
  const def = defaultFilterConfig();
  try {
    if (typeof localStorage === "undefined") return def;
    const raw = localStorage.getItem(FILTER_STORAGE_KEY);
    if (!raw) return def;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return def;

    const next = defaultFilterConfig();
    if (parsed.view === "grid" || parsed.view === "table") next.view = parsed.view;
    if (typeof parsed.sortBy === "string" && VALID_SORT_KEYS.has(parsed.sortBy)) next.sortBy = parsed.sortBy;
    if (typeof parsed.sortAsc === "boolean") next.sortAsc = parsed.sortAsc;
    if (parsed.ownership === "all" || parsed.ownership === "owned" || parsed.ownership === "unowned") {
      next.ownership = parsed.ownership;
    }
    if (typeof parsed.hideTravelers === "boolean") next.hideTravelers = parsed.hideTravelers;
    if (typeof parsed.hideAloy === "boolean") next.hideAloy = parsed.hideAloy;
    if (typeof parsed.highlightNew === "boolean") next.highlightNew = parsed.highlightNew;
    if (parsed.elements && typeof parsed.elements === "object") {
      for (const e of ELEMENT_LIST) {
        if (typeof parsed.elements[e.id] === "boolean") next.elements[e.id] = parsed.elements[e.id];
      }
      if (!Object.values(next.elements).some(Boolean)) next.elements = makeAllTrue(ELEMENT_LIST.map((e) => e.id));
    }
    if (parsed.weapons && typeof parsed.weapons === "object") {
      for (const w of WEAPON_TYPE_LIST) {
        if (typeof parsed.weapons[w.id] === "boolean") next.weapons[w.id] = parsed.weapons[w.id];
      }
      if (!Object.values(next.weapons).some(Boolean)) next.weapons = makeAllTrue(WEAPON_TYPE_LIST.map((w) => w.id));
    }
    if (parsed.rarities && typeof parsed.rarities === "object") {
      if (typeof parsed.rarities[5] === "boolean") next.rarities[5] = parsed.rarities[5];
      if (typeof parsed.rarities[4] === "boolean") next.rarities[4] = parsed.rarities[4];
      if (!next.rarities[5] && !next.rarities[4]) {
        next.rarities[5] = true;
        next.rarities[4] = true;
      }
    }
    return next;
  } catch {
    return def;
  }
}

function saveFilters(state) {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(
      FILTER_STORAGE_KEY,
      JSON.stringify({
        view: state.view,
        sortBy: state.sortBy,
        sortAsc: state.sortAsc,
        ownership: state.ownership,
        elements: state.elements,
        weapons: state.weapons,
        rarities: state.rarities,
        hideTravelers: Boolean(state.hideTravelers),
        hideAloy: Boolean(state.hideAloy),
        highlightNew: Boolean(state.highlightNew),
      })
    );
  } catch {
    // ignore storage quota / private mode
  }
}

/**
 * Paimon.moe-style smart group toggle:
 * - If all items are active -> solo the clicked item
 * - If only the clicked item is active -> re-enable all items
 * - Otherwise -> flip the clicked item
 */
export function toggleSmartFilterGroup(group, key) {
  const keys = Object.keys(group);
  const activeCount = keys.filter((k) => group[k]).length;
  const kStr = String(key);

  if (activeCount === keys.length) {
    for (const k of keys) group[k] = k === kStr;
  } else if (activeCount === 1 && group[kStr]) {
    for (const k of keys) group[k] = true;
  } else {
    group[kStr] = !group[kStr];
    if (!keys.some((k) => group[k])) {
      for (const k of keys) group[k] = true;
    }
  }
}

function defaultAscForSortKey(sortBy) {
  if (sortBy === "element" || sortBy === "name" || sortBy === "weapon" || sortBy === "birthday") return true;
  return false; // rarity, constellation, hp, atk, def default high -> low
}

export function createCharactersController({ container, store, getCatalog, openModal, onSettingsChange }) {
  const saved = loadSavedFilters();
  let state = {
    ...saved,
    search: "",
    quickEdit: false,
  };

  let shellBuilt = false;
  let kpiExpanded = false;
  let kpiWrapEl = null;
  let kpiToggleBtnEl = null;
  let kpiSummaryEl = null;
  let kpiEl = null;
  let toolbarEl = null;
  let listHostEl = null;
  let searchInputEl = null;

  function hasActiveFilters() {
    const allElems = Object.values(state.elements).every(Boolean);
    const allWeapons = Object.values(state.weapons).every(Boolean);
    const allRarities = Boolean(state.rarities[5] && state.rarities[4]);
    return !allElems || !allWeapons || !allRarities || state.ownership !== "all" || Boolean(state.search.trim());
  }

  function getFilteredAndSortedChars() {
    const catalog = getCatalog();
    const charsDict = filterVisibleCatalogCharacters(catalog?.characters, state);
    const charMap = store.getCharactersMap();
    const wishObtainedMap = store.getCharacterWishObtainedMap();
    const obtainedOverrides = store.getCharacterObtainedOverrides();
    const locale = store.getLocale();
    const q = state.search.trim().toLowerCase();

    const rows = [];
    for (const [id, char] of Object.entries(charsDict)) {
      if (!char || !char.id) continue;
      const elem = char.element || "";
      const weapon = char.weapon || "";
      const rarity = Number(char.rarity) === 5 ? 5 : 4;

      if (elem && state.elements[elem] === false) continue;
      if (weapon && state.weapons[weapon] === false) continue;
      if (!state.rarities[rarity]) continue;

      const stats = getCharacterEntryStats(charMap[id]);
      if (state.ownership === "owned" && !stats.owned) continue;
      if (state.ownership === "unowned" && stats.owned) continue;

      const displayName = getItemDisplayName(char, id, locale);
      if (q) {
        const hay = `${displayName} ${char.name || ""} ${char.name_zh || ""} ${elem} ${weapon}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }

      const obtained = resolveCharacterObtainedInfo(id, charMap[id], wishObtainedMap, obtainedOverrides);
      rows.push({ id, char, displayName, rarity, elem, weapon, stats, obtained });
    }

    const dir = state.sortAsc ? 1 : -1;
    rows.sort((a, b) => {
      let cmp = 0;
      switch (state.sortBy) {
        case "name":
          cmp = a.displayName.localeCompare(b.displayName);
          break;
        case "element": {
          const ea = ELEMENT_ORDER_MAP[a.elem] ?? 99;
          const eb = ELEMENT_ORDER_MAP[b.elem] ?? 99;
          cmp = ea - eb;
          if (cmp === 0) cmp = b.rarity - a.rarity; // 5* before 4* inside element
          if (cmp === 0) cmp = a.displayName.localeCompare(b.displayName);
          return cmp * (ea !== eb ? dir : 1);
        }
        case "rarity":
          cmp = a.rarity - b.rarity;
          break;
        case "weapon":
          cmp = (WEAPON_LABEL_MAP[a.weapon] || a.weapon).localeCompare(WEAPON_LABEL_MAP[b.weapon] || b.weapon);
          break;
        case "birthday": {
          const ba = parseBirthday(a.char.birthday);
          const bb = parseBirthday(b.char.birthday);
          if (!ba && !bb) cmp = 0;
          else if (!ba) return 1;
          else if (!bb) return -1;
          else cmp = ba[0] * 100 + ba[1] - (bb[0] * 100 + bb[1]);
          break;
        }
        case "obtained": {
          const da = a.obtained?.date || null;
          const db = b.obtained?.date || null;
          if (!da && !db) cmp = 0;
          else if (!da) return 1;
          else if (!db) return -1;
          else cmp = da.localeCompare(db);
          break;
        }
        case "constellation":
          cmp = a.stats.constellation - b.stats.constellation;
          break;
        case "hp":
          cmp = (a.char.stats?.hp || 0) - (b.char.stats?.hp || 0);
          break;
        case "atk":
          cmp = (a.char.stats?.atk || 0) - (b.char.stats?.atk || 0);
          break;
        case "def":
          cmp = (a.char.stats?.def || 0) - (b.char.stats?.def || 0);
          break;
      }
      if (cmp !== 0) return cmp * dir;
      if (b.rarity !== a.rarity) return b.rarity - a.rarity;
      return a.displayName.localeCompare(b.displayName);
    });

    return rows;
  }

  function formatConstBadge(stats) {
    if (!stats.owned) return "—";
    return `C${stats.constellation}`;
  }

  function openCharacterModal(charId, { onBack = null } = {}) {
    const catalog = getCatalog();
    const char = catalog?.characters?.[charId];
    if (!char) return;
    const locale = store.getLocale();
    const displayName = getItemDisplayName(char, charId, locale);
    const altName =
      locale === "zh" && char.name && char.name !== displayName
        ? char.name
        : locale === "en" && char.name_zh && char.name_zh !== displayName
          ? char.name_zh
          : "";
    const elemLabel = ELEMENT_LABEL_MAP[char.element] || char.element || "—";
    const weaponLabel = WEAPON_LABEL_MAP[char.weapon] || char.weapon || "—";
    const rarity = Number(char.rarity) === 5 ? 5 : 4;
    const baseStats = char.stats || {};
    const birthdayShort = formatBirthday(char.birthday, "short");
    const birthdayLong = formatBirthday(char.birthday, "long");
    let editingObtained = false;

    const getTodayIso = () => {
      const now = new Date();
      const y = now.getFullYear();
      const m = String(now.getMonth() + 1).padStart(2, "0");
      const d = String(now.getDate()).padStart(2, "0");
      return `${y}-${m}-${d}`;
    };

    const renderBody = () => {
      const charMap = store.getCharactersMap();
      const rawEntry = charMap[charId];
      const st = getCharacterEntryStats(rawEntry);
      const obtained = resolveCharacterObtainedInfo(
        charId,
        rawEntry,
        store.getCharacterWishObtainedMap(),
        store.getCharacterObtainedOverrides()
      );
      const effectiveDefault = rawEntry
        ? Number(rawEntry.default) || 0
        : DEFAULT_CHARACTERS[charId]?.default || 0;
      const effectiveWish = rawEntry ? Number(rawEntry.wish) || 0 : 0;
      const effectiveManual = rawEntry ? Number(rawEntry.manual) || 0 : 0;
      const minManual = -(effectiveDefault + effectiveWish);

      const pillOptions = [
        { val: -1, label: "Unowned" },
        { val: 0, label: "C0" },
        { val: 1, label: "C1" },
        { val: 2, label: "C2" },
        { val: 3, label: "C3" },
        { val: 4, label: "C4" },
        { val: 5, label: "C5" },
        { val: 6, label: "C6" },
      ];

      const nanokaUrl = getNanokaUrl("character", char);
      const obtainedBadge =
        obtained.source === "wish"
          ? `<span class="gi-obtained-badge">From wishes</span>`
          : obtained.source === "override"
            ? `<span class="gi-obtained-badge is-custom">Custom</span>`
            : "";

      return `
        <div class="gi-char-modal-hero">
          <div class="gi-char-modal-portrait is-r${rarity} ${isCollabChar(charId) ? "is-collab" : ""}">
            ${
              char.hasIcon
                ? `<img src="./img/characters/${escapeHtml(char.id)}.webp" alt="${escapeHtml(displayName)}" width="84" height="84">`
                : `<span class="gi-char-fallback">${escapeHtml(displayName.slice(0, 2))}</span>`
            }
          </div>
          <div class="gi-char-modal-meta">
            <div class="gi-char-modal-title-row">
              <h3>${escapeHtml(displayName)}</h3>
              <span class="gi-char-modal-badge ${st.owned ? (st.constellation >= 6 ? "is-c6" : "is-owned") : ""}">
                ${st.owned ? `C${st.constellation}` : "Not Owned"}
              </span>
              ${
                nanokaUrl
                  ? `<a href="${escapeHtml(nanokaUrl)}" target="_blank" rel="noopener noreferrer" class="gi-nanoka-link" title="Open ${escapeHtml(displayName)} on gi.nanoka.cc">Nanoka &#8599;</a>`
                  : ""
              }
            </div>
            ${altName ? `<div class="gi-char-modal-alt">${escapeHtml(altName)}</div>` : ""}
            <div class="gi-char-modal-tags">
              <span class="gi-char-rarity-tag is-r${rarity}">${"★".repeat(rarity)}</span>
              ${
                char.element
                  ? `<span class="gi-char-meta-chip"><img src="./img/elements/${escapeHtml(char.element)}.webp" alt="" width="15" height="15">${escapeHtml(elemLabel)}</span>`
                  : ""
              }
              ${
                char.weapon
                  ? `<span class="gi-char-meta-chip"><img src="./img/weapon-types/${escapeHtml(char.weapon)}.webp" alt="" width="15" height="15" class="gi-weapon-type-icon">${escapeHtml(weaponLabel)}</span>`
                  : ""
              }
              ${
                birthdayShort
                  ? `<button type="button" class="gi-bday-chip" data-open-bday="${escapeHtml(charId)}" title="Open Birthday Calendar (${escapeHtml(birthdayLong)})">${CAKE_ICON_SVG}<span>${escapeHtml(birthdayShort)}</span></button>`
                  : ""
              }
            </div>
            ${
              baseStats.hp || baseStats.atk || baseStats.def
                ? `
                  <div class="gi-char-modal-stats gi-mono">
                    <span>Lv.90</span>
                    <span>HP <strong>${NUMBER_FMT.format(baseStats.hp || 0)}</strong></span>
                    <span>ATK <strong>${NUMBER_FMT.format(baseStats.atk || 0)}</strong></span>
                    <span>DEF <strong>${NUMBER_FMT.format(baseStats.def || 0)}</strong></span>
                  </div>
                `
                : ""
            }
          </div>
        </div>

        <section class="gi-modal-section">
          <h3>Constellation</h3>
          <div class="gi-const-pills" role="group" aria-label="Set constellation">
            ${pillOptions
              .map((opt) => {
                const isActive = opt.val === -1 ? !st.owned : st.constellation === opt.val;
                return `<button type="button" class="gi-const-pill ${isActive ? "active" : ""} ${opt.val === 6 ? "is-c6-pill" : ""}" data-set-const="${opt.val}">${opt.label}</button>`;
              })
              .join("")}
          </div>
          ${
            st.constellation > 6
              ? `<p class="gi-muted-note" style="margin-top:8px">Currently at <strong>C${st.constellation}</strong> (${st.copies} total copies).</p>`
              : ""
          }
        </section>

        <section class="gi-modal-section">
          <div class="gi-settings-sec-head">
            <div class="gi-obtained-title-group">
              <h3>Obtained On</h3>
              ${obtainedBadge}
            </div>
            ${
              !editingObtained && obtained.overrideDate
                ? `<button type="button" class="gi-btn gi-btn-sm" id="gi-obtained-reset" title="${obtained.wishDate ? `Revert to wish record date (${escapeHtml(formatObtainedDate(obtained.wishDate))})` : "Clear custom date"}">${obtained.wishDate ? "Reset" : "Clear"}</button>`
                : ""
            }
          </div>
          ${
            editingObtained
              ? `
                <div class="gi-obtained-edit-row">
                  <input type="date" id="gi-obtained-input" class="gi-input gi-obtained-input" value="${escapeHtml(obtained.date || "")}" min="2020-09-01" max="${escapeHtml(getTodayIso())}" aria-label="Obtained on date">
                  <button type="button" class="gi-btn gi-btn-sm gi-btn-primary" id="gi-obtained-save">Save</button>
                  <button type="button" class="gi-btn gi-btn-sm" id="gi-obtained-cancel">Cancel</button>
                </div>
              `
              : `
                <div class="gi-obtained-row">
                  <span class="gi-obtained-val ${obtained.date ? "gi-mono" : "is-empty"}">
                    ${obtained.date ? escapeHtml(formatObtainedDate(obtained.date)) : st.owned ? "Not in wish history" : "Not owned"}
                  </span>
                  ${
                    st.owned || obtained.overrideDate
                      ? `<button type="button" class="gi-btn gi-btn-sm" id="gi-obtained-edit">${obtained.overrideDate ? "Edit" : obtained.date ? "Override" : "Set date"}</button>`
                      : ""
                  }
                </div>
              `
          }
        </section>

        <section class="gi-modal-section">
          <div class="gi-settings-sec-head">
            <h3>Copy Breakdown</h3>
            <button type="button" class="gi-btn gi-btn-sm" id="gi-char-reset-manual" ${effectiveManual === 0 ? "disabled" : ""}>Reset Manual</button>
          </div>
          <div class="gi-char-breakdown">
            <div class="gi-char-break-row">
              <span>Starter / Free Base</span>
              <strong class="gi-mono">${effectiveDefault}</strong>
            </div>
            <div class="gi-char-break-row">
              <span>Tracked from Wishes</span>
              <strong class="gi-mono">${effectiveWish}</strong>
            </div>
            <div class="gi-char-break-row">
              <span>Manual Adjustment</span>
              <div class="gi-stepper">
                <button type="button" class="gi-btn gi-btn-sm gi-step-btn" data-step-manual="-1" aria-label="Decrease manual copies" ${effectiveManual <= minManual ? "disabled" : ""}>&minus;</button>
                <span class="gi-mono gi-step-val">${effectiveManual > 0 ? `+${effectiveManual}` : effectiveManual}</span>
                <button type="button" class="gi-btn gi-btn-sm gi-step-btn" data-step-manual="1" aria-label="Increase manual copies">+</button>
              </div>
            </div>
            <div class="gi-char-break-row gi-char-break-total">
              <span>Total Copies</span>
              <strong class="gi-mono">${st.copies} (${st.owned ? `C${st.constellation}` : "Unowned"})</strong>
            </div>
          </div>
          <p class="gi-muted-note" style="margin-top:10px">
            Matches Paimon.moe's <code>characters</code> save format (<code>default + wish + manual</code>).
          </p>
        </section>
      `;
    };

    openModal({
      title: displayName,
      onBack,
      bodyHtml: `<div class="gi-char-modal-root">${renderBody()}</div>`,
      onMount(modalEl) {
        const rootEl = modalEl.querySelector(".gi-char-modal-root");
        if (!rootEl) return;

        const refreshModal = () => {
          rootEl.innerHTML = renderBody();
        };

        const commitObtainedInput = () => {
          const input = rootEl.querySelector("#gi-obtained-input");
          const rawVal = input ? input.value.trim() : "";
          const clean = normalizeIsoDate(rawVal);
          if (rawVal && !clean) {
            showToast("Please enter a valid date (YYYY-MM-DD).", "error");
            return;
          }
          const currentWish = resolveCharacterObtainedInfo(
            charId,
            store.getCharactersMap()[charId],
            store.getCharacterWishObtainedMap(),
            {}
          ).wishDate;
          if (!clean || (currentWish && clean === currentWish)) {
            store.setCharacterObtainedOverride(charId, null);
          } else {
            store.setCharacterObtainedOverride(charId, clean);
          }
          editingObtained = false;
          refreshModal();
        };

        rootEl.addEventListener("keydown", (e) => {
          if (!editingObtained) return;
          if (e.target?.id !== "gi-obtained-input") return;
          if (e.key === "Enter") {
            e.preventDefault();
            commitObtainedInput();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            editingObtained = false;
            refreshModal();
          }
        });

        rootEl.addEventListener("click", (e) => {
          const bdayBtn = e.target.closest("[data-open-bday]");
          if (bdayBtn) {
            openBirthdayCalendarModal({
              focusCharId: bdayBtn.dataset.openBday || charId,
              onBack: () => openCharacterModal(charId, { onBack }),
            });
            return;
          }

          if (e.target.closest("#gi-obtained-edit")) {
            editingObtained = true;
            refreshModal();
            rootEl.querySelector("#gi-obtained-input")?.focus();
            return;
          }

          if (e.target.closest("#gi-obtained-cancel")) {
            editingObtained = false;
            refreshModal();
            return;
          }

          if (e.target.closest("#gi-obtained-save")) {
            commitObtainedInput();
            return;
          }

          if (e.target.closest("#gi-obtained-reset")) {
            store.setCharacterObtainedOverride(charId, null);
            editingObtained = false;
            refreshModal();
            return;
          }

          const pill = e.target.closest("[data-set-const]");
          if (pill) {
            const target = Number(pill.dataset.setConst);
            store.setCharacterConstellation(charId, target);
            refreshModal();
            return;
          }

          const stepBtn = e.target.closest("[data-step-manual]");
          if (stepBtn) {
            const delta = Number(stepBtn.dataset.stepManual);
            const curEntry = store.getCharactersMap()[charId];
            const curManual = curEntry ? Number(curEntry.manual) || 0 : 0;
            store.setCharacterManual(charId, curManual + delta);
            refreshModal();
            return;
          }

          if (e.target.closest("#gi-char-reset-manual")) {
            store.setCharacterManual(charId, 0);
            refreshModal();
          }
        });
      },
    });
  }

  function openBirthdayCalendarModal({ focusCharId = null, onBack = null } = {}) {
    const catalog = getCatalog();
    const characters = catalog?.characters || {};
    const cal = buildBirthdayCalendar(characters);
    const locale = store.getLocale();
    const charMap = store.getCharactersMap();

    const now = new Date();
    const todayMonth = now.getMonth() + 1;
    const todayDay = now.getDate();

    const focusChar = focusCharId ? characters[focusCharId] : null;
    const focusBday = focusChar ? parseBirthday(focusChar.birthday) : null;

    let activeMonth = focusBday ? focusBday[0] : todayMonth;
    let selectedDay = focusBday ? focusBday[1] : null;
    let focusedId = focusBday ? focusCharId : null;
    let viewMode = "month"; // "month" | "year"

    const renderEntryCard = (entry, { highlightDay = false } = {}) => {
      const { id, char, month, day } = entry;
      const displayName = getItemDisplayName(char, id, locale);
      const rarity = Number(char.rarity) === 5 ? 5 : 4;
      const st = getCharacterEntryStats(charMap[id]);
      const isC6 = st.owned && st.constellation >= 6;
      const isFocused = id === focusedId || (highlightDay && selectedDay === day && activeMonth === month);
      const isToday = month === todayMonth && day === todayDay;

      return `
        <button
          type="button"
          class="gi-bday-card is-r${rarity} ${isFocused ? "is-focused" : ""} ${st.owned ? "is-owned" : "is-unowned"}"
          data-bday-char="${escapeHtml(id)}"
          ${id === focusedId ? `data-bday-focus-target="1"` : ""}
          title="Open ${escapeHtml(displayName)} (${escapeHtml(formatBirthday([month, day], "long"))})"
        >
          <span class="gi-bday-date-pill gi-mono ${isToday ? "is-today" : ""}">${escapeHtml(MONTH_SHORT[month - 1])} ${day}</span>
          <span class="gi-bday-card-avatar is-r${rarity} ${isCollabChar(id) ? "is-collab" : ""}">
            ${
              char.hasIcon
                ? `<img src="./img/characters/${escapeHtml(char.id)}.webp" alt="" width="34" height="34" loading="lazy" decoding="async">`
                : `<span>${escapeHtml(displayName.slice(0, 2))}</span>`
            }
          </span>
          <span class="gi-bday-card-info">
            <span class="gi-bday-card-name">${escapeHtml(displayName)}</span>
            <span class="gi-bday-card-sub">
              ${
                char.element
                  ? `<img src="./img/elements/${escapeHtml(char.element)}.webp" alt="" width="13" height="13">`
                  : ""
              }
              <span class="gi-char-const-cell ${isC6 ? "is-c6" : st.owned ? "is-owned" : ""}">${st.owned ? `C${st.constellation}` : "Unowned"}</span>
            </span>
          </span>
        </button>
      `;
    };

    const renderBody = () => {
      const mData = cal.months[activeMonth - 1];
      const focusMonth = focusBday ? focusBday[0] : null;

      const monthNavHtml = `
        <div class="gi-bday-toolbar">
          <div class="gi-bday-nav-left">
            ${
              viewMode === "month"
                ? `
                  <button type="button" class="gi-btn gi-btn-sm gi-bday-step-btn" data-bday-step="-1" aria-label="Previous month" title="Previous month (&larr;)">&lsaquo;</button>
                  <div class="gi-bday-month-heading">
                    <h3>${escapeHtml(mData.longName)}</h3>
                    <span class="gi-bday-count-pill gi-mono">${mData.entries.length}</span>
                  </div>
                  <button type="button" class="gi-btn gi-btn-sm gi-bday-step-btn" data-bday-step="1" aria-label="Next month" title="Next month (&rarr;)">&rsaquo;</button>
                `
                : `
                  <div class="gi-bday-month-heading">
                    <h3>Full Year</h3>
                    <span class="gi-bday-count-pill gi-mono">${cal.total}</span>
                  </div>
                `
            }
          </div>
          <div class="gi-bday-nav-right">
            <button type="button" class="gi-btn gi-btn-sm" data-bday-today title="Jump to today (${escapeHtml(MONTH_SHORT[todayMonth - 1])} ${todayDay})">Today</button>
            <div class="segmented gi-bday-view-seg" role="group" aria-label="Calendar view">
              <button type="button" class="seg-btn ${viewMode === "month" ? "active" : ""}" data-bday-mode="month" aria-pressed="${viewMode === "month"}">Month</button>
              <button type="button" class="seg-btn ${viewMode === "year" ? "active" : ""}" data-bday-mode="year" aria-pressed="${viewMode === "year"}">All Year</button>
            </div>
          </div>
        </div>

        <div class="gi-bday-month-strip" role="tablist" aria-label="Select month">
          ${cal.months
            .map((m) => {
              const isActive = viewMode === "month" && m.month === activeMonth;
              const isFocusM = m.month === focusMonth;
              const isTodayM = m.month === todayMonth;
              return `
                <button
                  type="button"
                  role="tab"
                  aria-selected="${isActive}"
                  class="gi-bday-month-pill ${isActive ? "is-active" : ""} ${isFocusM ? "has-focus" : ""} ${isTodayM ? "is-today" : ""}"
                  data-bday-month="${m.month}"
                  title="${escapeHtml(m.longName)} (${m.entries.length} birthdays)"
                >
                  <span>${escapeHtml(m.shortName)}</span>
                  <span class="gi-bday-month-cnt gi-mono">${m.entries.length}</span>
                </button>
              `;
            })
            .join("")}
        </div>
      `;

      if (viewMode === "year") {
        const yearHtml = cal.months
          .map(
            (m) => `
              <section class="gi-bday-year-section">
                <button type="button" class="gi-bday-year-head" data-bday-month="${m.month}">
                  <span>${escapeHtml(m.longName)}</span>
                  <span class="gi-bday-count-pill gi-mono">${m.entries.length}</span>
                </button>
                <div class="gi-bday-list">
                  ${m.entries.map((entry) => renderEntryCard(entry)).join("")}
                </div>
              </section>
            `
          )
          .join("");
        return `${monthNavHtml}<div class="gi-bday-year-wrap">${yearHtml}</div>`;
      }

      const dayCells = [];
      for (let d = 1; d <= mData.daysInMonth; d++) {
        const list = cal.byMonthDay.get(`${activeMonth}-${d}`) || [];
        const isFocusedDay = selectedDay === d;
        const isToday = activeMonth === todayMonth && d === todayDay;

        if (list.length > 0) {
          const names = list.map((e) => getItemDisplayName(e.char, e.id, locale)).join(", ");
          const avatars = list
            .map((e) => {
              const r = Number(e.char.rarity) === 5 ? 5 : 4;
              const nm = getItemDisplayName(e.char, e.id, locale);
              return e.char.hasIcon
                ? `<img src="./img/characters/${escapeHtml(e.char.id)}.webp" alt="${escapeHtml(nm)}" width="28" height="28" loading="lazy" decoding="async" class="gi-bday-cell-img is-r${r} ${isCollabChar(e.id) ? "is-collab" : ""} ${e.id === focusedId ? "is-focus-char" : ""}">`
                : `<span class="gi-bday-cell-fallback is-r${r}">${escapeHtml(nm.slice(0, 1))}</span>`;
            })
            .join("");

          dayCells.push(`
            <button
              type="button"
              class="gi-bday-cell has-bday ${isFocusedDay ? "is-focused" : ""} ${isToday ? "is-today" : ""} ${list.length > 1 ? "is-multi" : ""}"
              data-bday-day="${d}"
              title="${escapeHtml(mData.shortName)} ${d}: ${escapeHtml(names)}"
              aria-label="${escapeHtml(mData.longName)} ${d}: ${escapeHtml(names)}"
            >
              <span class="gi-bday-day-num gi-mono">${d}</span>
              <span class="gi-bday-cell-avatars">${avatars}</span>
            </button>
          `);
        } else {
          dayCells.push(`
            <div class="gi-bday-cell is-empty ${isToday ? "is-today" : ""}" aria-hidden="true">
              <span class="gi-bday-day-num gi-mono">${d}</span>
            </div>
          `);
        }
      }

      return `
        ${monthNavHtml}
        <div class="gi-bday-grid" role="region" aria-label="${escapeHtml(mData.longName)} birthday calendar">
          ${dayCells.join("")}
        </div>
        <div class="gi-bday-list-section">
          <div class="gi-bday-list-head">
            <span>${escapeHtml(mData.longName)} Birthdays</span>
            ${
              activeMonth === 2
                ? `<span class="gi-muted-note">Includes Feb 29 (Leap Day)</span>`
                : `<span class="gi-muted-note">Click a character to view details</span>`
            }
          </div>
          <div class="gi-bday-list">
            ${mData.entries.map((entry) => renderEntryCard(entry, { highlightDay: true })).join("")}
          </div>
        </div>
      `;
    };

    openModal({
      title: "Birthday Calendar",
      wide: true,
      onBack,
      bodyHtml: `<div class="gi-bday-modal-root">${renderBody()}</div>`,
      onMount(modalEl) {
        const rootEl = modalEl.querySelector(".gi-bday-modal-root");
        if (!rootEl) return;

        const scrollFocusTarget = (selector = "[data-bday-focus-target]") => {
          const target = rootEl.querySelector(selector);
          if (target && typeof target.scrollIntoView === "function") {
            target.scrollIntoView({ block: "nearest", behavior: "smooth" });
          }
        };

        const rerender = (scrollSelector = null) => {
          rootEl.innerHTML = renderBody();
          if (scrollSelector) {
            requestAnimationFrame(() => scrollFocusTarget(scrollSelector));
          }
        };

        const modalDialog = modalEl.querySelector(".gi-modal-dialog");
        if (modalDialog) modalDialog.scrollTop = 0;

        const stepMonth = (delta) => {
          viewMode = "month";
          activeMonth = ((activeMonth - 1 + delta + 12) % 12) + 1;
          selectedDay = focusBday && focusBday[0] === activeMonth ? focusBday[1] : null;
          rerender();
        };

        rootEl.addEventListener("click", (e) => {
          const stepBtn = e.target.closest("[data-bday-step]");
          if (stepBtn) {
            stepMonth(Number(stepBtn.dataset.bdayStep));
            return;
          }

          const monthBtn = e.target.closest("[data-bday-month]");
          if (monthBtn) {
            const nextM = Number(monthBtn.dataset.bdayMonth);
            if (nextM >= 1 && nextM <= 12) {
              viewMode = "month";
              activeMonth = nextM;
              selectedDay = focusBday && focusBday[0] === activeMonth ? focusBday[1] : null;
              rerender();
            }
            return;
          }

          if (e.target.closest("[data-bday-today]")) {
            viewMode = "month";
            activeMonth = todayMonth;
            selectedDay = todayDay;
            rerender(".gi-bday-card.is-focused");
            return;
          }

          const modeBtn = e.target.closest("[data-bday-mode]");
          if (modeBtn) {
            const nextMode = modeBtn.dataset.bdayMode === "year" ? "year" : "month";
            if (viewMode !== nextMode) {
              viewMode = nextMode;
              rerender(focusedId ? "[data-bday-focus-target]" : null);
            }
            return;
          }

          const dayBtn = e.target.closest("[data-bday-day]");
          if (dayBtn) {
            const d = Number(dayBtn.dataset.bdayDay);
            selectedDay = d;
            const list = cal.byMonthDay.get(`${activeMonth}-${d}`) || [];
            if (list.length > 0 && !list.some((x) => x.id === focusedId)) {
              focusedId = list[0].id;
            }
            rerender(".gi-bday-card.is-focused");
            return;
          }

          const charBtn = e.target.closest("[data-bday-char]");
          if (charBtn) {
            const cid = charBtn.dataset.bdayChar;
            if (cid) {
              openCharacterModal(cid, {
                onBack: () => openBirthdayCalendarModal({ focusCharId: cid, onBack }),
              });
            }
          }
        });

        const onKeyDown = (e) => {
          if (viewMode !== "month") return;
          if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
          if (e.key === "ArrowLeft") {
            e.preventDefault();
            stepMonth(-1);
          } else if (e.key === "ArrowRight") {
            e.preventDefault();
            stepMonth(1);
          }
        };
        document.addEventListener("keydown", onKeyDown);
        return () => document.removeEventListener("keydown", onKeyDown);
      },
    });
  }

  function renderKpi() {
    if (!kpiEl) return;
    const catalog = getCatalog();
    const charMap = store.getCharactersMap();
    const visibleCatalog = filterVisibleCatalogCharacters(catalog?.characters, state);
    const s = summarizeCharacters(visibleCatalog, charMap);
    const pct = s.total > 0 ? Math.round((s.owned / s.total) * 100) : 0;

    kpiEl.innerHTML = `
      <div class="gi-kpi-card">
        <div class="gi-kpi-label">Owned Characters</div>
        <div class="gi-kpi-val">${s.owned} / ${s.total}</div>
        <div class="gi-kpi-sub">${pct}% of roster</div>
      </div>
      <div class="gi-kpi-card">
        <div class="gi-kpi-label">5★ Characters</div>
        <div class="gi-kpi-val gi-r5-text">${s.owned5} / ${s.total5}</div>
        <div class="gi-kpi-sub">${s.c6Five} at C6</div>
      </div>
      <div class="gi-kpi-card">
        <div class="gi-kpi-label">4★ Characters</div>
        <div class="gi-kpi-val gi-r4-text">${s.owned4} / ${s.total4}</div>
        <div class="gi-kpi-sub">${s.c6Four} at C6</div>
      </div>
      <div class="gi-kpi-card">
        <div class="gi-kpi-label">Constellations</div>
        <div class="gi-kpi-val">${NUMBER_FMT.format(s.totalConstellations)}</div>
        <div class="gi-kpi-sub">${NUMBER_FMT.format(s.totalCopies)} copies &middot; ${s.c6Count} C6</div>
      </div>
    `;

    if (kpiSummaryEl) {
      const collapsedText = `Owned ${s.owned}/${s.total} (${pct}%) · ${s.c6Count} C6`;
      kpiSummaryEl.dataset.collapsedText = collapsedText;
      kpiSummaryEl.textContent = kpiExpanded ? "Roster Summary" : collapsedText;
    }
  }

  function renderToolbarControls() {
    if (!toolbarEl) return;
    const sortSelect = toolbarEl.querySelector("#gi-char-sort");
    if (sortSelect) {
      const hasOption = SORT_OPTIONS.some((o) => o.value === state.sortBy);
      sortSelect.value = hasOption ? state.sortBy : "element";
    }
    const sortDirBtn = toolbarEl.querySelector("#gi-char-sort-dir");
    if (sortDirBtn) {
      sortDirBtn.textContent = state.sortAsc ? "↑" : "↓";
      sortDirBtn.title = state.sortAsc ? "Ascending (click to reverse)" : "Descending (click to reverse)";
      sortDirBtn.setAttribute("aria-label", sortDirBtn.title);
    }
    const ownerSel = toolbarEl.querySelector("#gi-char-owner");
    if (ownerSel) ownerSel.value = state.ownership;

    toolbarEl.querySelectorAll("[data-char-view]").forEach((btn) => {
      const act = btn.dataset.charView === state.view;
      btn.classList.toggle("active", act);
      btn.setAttribute("aria-pressed", String(act));
    });

    toolbarEl.querySelectorAll("[data-filter-elem]").forEach((btn) => {
      const active = Boolean(state.elements[btn.dataset.filterElem]);
      btn.classList.toggle("is-dimmed", !active);
      btn.setAttribute("aria-pressed", String(active));
    });

    toolbarEl.querySelectorAll("[data-filter-weapon]").forEach((btn) => {
      const active = Boolean(state.weapons[btn.dataset.filterWeapon]);
      btn.classList.toggle("is-dimmed", !active);
      btn.setAttribute("aria-pressed", String(active));
    });

    toolbarEl.querySelectorAll("[data-filter-rarity]").forEach((btn) => {
      const r = Number(btn.dataset.filterRarity);
      const active = Boolean(state.rarities[r]);
      btn.classList.toggle("is-dimmed", !active);
      btn.setAttribute("aria-pressed", String(active));
    });

    const resetBtn = toolbarEl.querySelector("#gi-char-reset-filters");
    if (resetBtn) resetBtn.disabled = !hasActiveFilters();
  }

  function renderCardHtml(row) {
    const { id, char, displayName, rarity, elem, stats } = row;
    const isC6 = stats.owned && stats.constellation >= 6;
    const showNew = Boolean(state.highlightNew && char.new);
    const cls = [
      "gi-char-card",
      `is-r${rarity}`,
      isCollabChar(id) ? "is-collab" : "",
      stats.owned ? "is-owned" : "is-unowned",
      isC6 ? "is-c6" : "",
      showNew ? "is-new" : "",
      state.quickEdit ? "is-quick-edit" : "",
    ]
      .filter(Boolean)
      .join(" ");

    return `
      <div class="${cls}" data-char-id="${escapeHtml(id)}" role="button" tabindex="0" aria-label="${escapeHtml(displayName)}, ${stats.owned ? `C${stats.constellation}` : "Not owned"}">
        <div class="gi-char-card-top">
          ${
            char.hasIcon
              ? `<img src="./img/characters/${escapeHtml(char.id)}.webp" alt="${escapeHtml(displayName)}" width="256" height="256" loading="lazy" decoding="async" class="gi-char-portrait">`
              : `<div class="gi-char-portrait-fallback">${escapeHtml(displayName.slice(0, 2))}</div>`
          }
          <div class="gi-char-card-pill ${isC6 ? "is-c6" : ""}">
            ${stats.owned ? `<span class="gi-char-const-txt">C${stats.constellation}</span>` : ""}
            ${showNew ? `<span class="gi-char-new-txt">NEW</span>` : ""}
            ${
              elem
                ? `<img src="./img/elements/${escapeHtml(elem)}.webp" alt="${escapeHtml(ELEMENT_LABEL_MAP[elem] || elem)}" width="16" height="16" class="gi-char-elem-icon">`
                : ""
            }
          </div>
        </div>
        <div class="gi-char-card-name" title="${escapeHtml(displayName)}">${escapeHtml(displayName)}</div>
        ${
          state.quickEdit
            ? `
              <div class="gi-char-quick-bar">
                <button type="button" class="gi-char-qbtn" data-quick-delta="-1" data-quick-id="${escapeHtml(id)}" aria-label="Decrease ${escapeHtml(displayName)} constellation" ${!stats.owned ? "disabled" : ""}>&minus;</button>
                <span class="gi-char-qval gi-mono">${formatConstBadge(stats)}</span>
                <button type="button" class="gi-char-qbtn" data-quick-delta="1" data-quick-id="${escapeHtml(id)}" aria-label="Increase ${escapeHtml(displayName)} constellation">+</button>
              </div>
            `
            : ""
        }
      </div>
    `;
  }

  function renderGridView(rows) {
    if (!rows.length) {
      return `<div class="gi-empty-callout"><p>No characters match your current filters.</p></div>`;
    }

    const groupByElement = state.sortBy === "element";
    if (!groupByElement) {
      return `<div class="gi-char-grid">${rows.map(renderCardHtml).join("")}</div>`;
    }

    const groups = [];
    let currentElem = null;
    let currentList = null;
    for (const row of rows) {
      const el = row.elem || "other";
      if (el !== currentElem) {
        currentElem = el;
        currentList = [];
        groups.push({ elem: el, rows: currentList });
      }
      currentList.push(row);
    }

    return groups
      .map((g) => {
        const ownedInGroup = g.rows.filter((r) => r.stats.owned).length;
        const label = ELEMENT_LABEL_MAP[g.elem] || g.elem;
        return `
          <section class="gi-char-elem-section">
            <div class="gi-char-elem-header">
              ${
                ELEMENT_LABEL_MAP[g.elem]
                  ? `<img src="./img/elements/${escapeHtml(g.elem)}.webp" alt="" width="20" height="20">`
                  : ""
              }
              <h3>${escapeHtml(label)}</h3>
              <span class="gi-char-elem-count gi-mono">${ownedInGroup}/${g.rows.length}</span>
            </div>
            <div class="gi-char-grid">
              ${g.rows.map(renderCardHtml).join("")}
            </div>
          </section>
        `;
      })
      .join("");
  }

  function renderTableView(rows) {
    if (!rows.length) {
      return `<div class="gi-empty-callout"><p>No characters match your current filters.</p></div>`;
    }

    const thBtn = (key, label, align = "left") => {
      const isActive = state.sortBy === key;
      const arrow = isActive ? (state.sortAsc ? " ↑" : " ↓") : "";
      return `<th class="gi-th-${align}"><button type="button" class="gi-th-sort ${isActive ? "active" : ""}" data-table-sort="${key}">${label}${arrow}</button></th>`;
    };

    return `
      <div class="gi-char-table-wrap">
        <table class="gi-char-table">
          <thead>
            <tr>
              <th class="gi-th-avatar" aria-label="Portrait"></th>
              ${thBtn("name", "Name", "left")}
              ${thBtn("element", "Element", "center")}
              ${thBtn("constellation", "Const.", "center")}
              ${thBtn("rarity", "Rarity", "center")}
              ${thBtn("weapon", "Weapon", "center")}
              ${thBtn("birthday", "Birthday", "center")}
              ${thBtn("obtained", "Obtained", "center")}
              ${thBtn("hp", "HP", "right")}
              ${thBtn("atk", "ATK", "right")}
              ${thBtn("def", "DEF", "right")}
            </tr>
          </thead>
          <tbody>
            ${rows
              .map((row) => {
                const { id, char, displayName, rarity, elem, weapon, stats, obtained } = row;
                const isC6 = stats.owned && stats.constellation >= 6;
                const bs = char.stats || {};
                const bdayShort = formatBirthday(char.birthday, "short");
                const bdayLong = formatBirthday(char.birthday, "long");
                const obtainedFmt = obtained?.date ? formatObtainedDate(obtained.date) : "";
                const obtainedTitle =
                  obtained?.source === "override"
                    ? `Custom obtained date (${obtainedFmt})`
                    : obtained?.source === "wish"
                      ? `From wish records (${obtainedFmt})`
                      : "";
                return `
                  <tr class="gi-char-row is-r${rarity} ${stats.owned ? "" : "is-unowned"}" data-char-id="${escapeHtml(id)}">
                    <td class="gi-td-avatar">
                      ${
                        char.hasIcon
                          ? `<img src="./img/characters/${escapeHtml(char.id)}.webp" alt="" width="38" height="38" loading="lazy" decoding="async" class="gi-char-table-img is-r${rarity} ${isCollabChar(id) ? "is-collab" : ""}">`
                          : ""
                      }
                    </td>
                    <td class="gi-td-name">
                      <span class="gi-char-table-name">${escapeHtml(displayName)}</span>
                      ${state.highlightNew && char.new ? `<span class="gi-char-new-pill">NEW</span>` : ""}
                    </td>
                    <td class="gi-td-center">
                      ${
                        elem
                          ? `<img src="./img/elements/${escapeHtml(elem)}.webp" alt="${escapeHtml(ELEMENT_LABEL_MAP[elem] || elem)}" title="${escapeHtml(ELEMENT_LABEL_MAP[elem] || elem)}" width="22" height="22" class="gi-table-icon">`
                          : "—"
                      }
                    </td>
                    <td class="gi-td-center gi-mono">
                      ${
                        state.quickEdit
                          ? `
                            <div class="gi-char-quick-inline">
                              <button type="button" class="gi-char-qbtn" data-quick-delta="-1" data-quick-id="${escapeHtml(id)}" aria-label="Decrease ${escapeHtml(displayName)} constellation" ${!stats.owned ? "disabled" : ""}>&minus;</button>
                              <span class="gi-char-const-cell ${isC6 ? "is-c6" : stats.owned ? "is-owned" : ""}">${formatConstBadge(stats)}</span>
                              <button type="button" class="gi-char-qbtn" data-quick-delta="1" data-quick-id="${escapeHtml(id)}" aria-label="Increase ${escapeHtml(displayName)} constellation">+</button>
                            </div>
                          `
                          : `<span class="gi-char-const-cell ${isC6 ? "is-c6" : stats.owned ? "is-owned" : ""}">${formatConstBadge(stats)}</span>`
                      }
                    </td>
                    <td class="gi-td-center">
                      <span class="gi-char-rarity-tag is-r${rarity}">${rarity}★</span>
                    </td>
                    <td class="gi-td-center">
                      ${
                        weapon
                          ? `<img src="./img/weapon-types/${escapeHtml(weapon)}.webp" alt="${escapeHtml(WEAPON_LABEL_MAP[weapon] || weapon)}" title="${escapeHtml(WEAPON_LABEL_MAP[weapon] || weapon)}" width="22" height="22" class="gi-table-icon gi-weapon-type-icon">`
                          : "—"
                      }
                    </td>
                    <td class="gi-td-center">
                      ${
                        bdayShort
                          ? `<button type="button" class="gi-bday-table-btn" data-open-bday="${escapeHtml(id)}" title="Open Birthday Calendar (${escapeHtml(bdayLong)})">${escapeHtml(bdayShort)}</button>`
                          : `<span class="gi-muted-dash">—</span>`
                      }
                    </td>
                    <td class="gi-td-center">
                      ${
                        obtainedFmt
                          ? `<span class="gi-obtained-cell gi-mono ${obtained.source === "override" ? "is-custom" : ""}" title="${escapeHtml(obtainedTitle)}">${escapeHtml(obtainedFmt)}</span>`
                          : `<span class="gi-muted-dash">—</span>`
                      }
                    </td>
                    <td class="gi-td-right gi-mono">${bs.hp ? NUMBER_FMT.format(bs.hp) : "—"}</td>
                    <td class="gi-td-right gi-mono">${bs.atk ? NUMBER_FMT.format(bs.atk) : "—"}</td>
                    <td class="gi-td-right gi-mono">${bs.def ? NUMBER_FMT.format(bs.def) : "—"}</td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    `;
  }

  function renderList() {
    if (!listHostEl) return;
    const rows = getFilteredAndSortedChars();
    listHostEl.innerHTML = state.view === "table" ? renderTableView(rows) : renderGridView(rows);
  }

  function applyQuickDelta(charId, delta) {
    const curEntry = store.getCharactersMap()[charId];
    const curStats = getCharacterEntryStats(curEntry);
    const nextConst = curStats.owned ? curStats.constellation + delta : delta > 0 ? 0 : -1;
    store.setCharacterConstellation(charId, nextConst);
  }

  function buildShell() {
    container.innerHTML = `
      <div class="gi-kpi-wrapper ${kpiExpanded ? "is-expanded" : ""}" id="gi-char-kpi-wrapper">
        <button type="button" class="gi-kpi-mobile-toggle" id="gi-char-kpi-toggle" aria-expanded="${kpiExpanded}" aria-controls="gi-char-kpi">
          <span class="gi-kpi-toggle-title" id="gi-char-kpi-summary">Roster Summary</span>
          <span class="gi-kpi-toggle-action">
            <span class="collapse-label">${kpiExpanded ? "Collapse" : "Expand"}</span>
            <span class="collapse-chevron" aria-hidden="true">&#9662;</span>
          </span>
        </button>
        <section class="gi-kpi-strip gi-kpi-collapsible" id="gi-char-kpi" aria-label="Character collection summary"></section>
      </div>

      <div class="gi-char-toolbar" id="gi-char-toolbar">
        <div class="gi-char-toolbar-row">
          <input type="search" id="gi-char-search" class="gi-input gi-char-search" placeholder="Search characters..." autocomplete="off">
          <select id="gi-char-owner" class="gi-input gi-select-sm" aria-label="Filter by ownership">
            <option value="all">All</option>
            <option value="owned">Owned</option>
            <option value="unowned">Unowned</option>
          </select>
          <div class="gi-char-sort-group">
            <select id="gi-char-sort" class="gi-input gi-select-sm" aria-label="Sort characters by">
              ${SORT_OPTIONS.map((o) => `<option value="${o.value}">Sort: ${o.label}</option>`).join("")}
            </select>
            <button type="button" id="gi-char-sort-dir" class="gi-btn gi-btn-sm gi-char-icon-btn" title="Reverse sort order">&uarr;</button>
          </div>
          <div class="segmented gi-char-view-seg" role="group" aria-label="Layout view">
            <button type="button" class="seg-btn" data-char-view="grid" aria-pressed="true">Grid</button>
            <button type="button" class="seg-btn" data-char-view="table" aria-pressed="false">Table</button>
          </div>
        </div>

        <div class="gi-char-filter-row">
          <div class="gi-char-icon-group" role="group" aria-label="Filter by element">
            ${ELEMENT_LIST.map(
              (el) => `
                <button type="button" class="gi-filter-icon-btn" data-filter-elem="${el.id}" title="${el.label}" aria-label="Filter ${el.label}" aria-pressed="true">
                  <img src="./img/elements/${el.id}.webp" alt="" width="24" height="24">
                </button>
              `
            ).join("")}
          </div>
          <span class="gi-filter-divider" aria-hidden="true"></span>
          <div class="gi-char-icon-group" role="group" aria-label="Filter by weapon type">
            ${WEAPON_TYPE_LIST.map(
              (w) => `
                <button type="button" class="gi-filter-icon-btn" data-filter-weapon="${w.id}" title="${w.label}" aria-label="Filter ${w.label}" aria-pressed="true">
                  <img src="./img/weapon-types/${w.id}.webp" alt="" width="24" height="24" class="gi-weapon-type-icon">
                </button>
              `
            ).join("")}
          </div>
          <span class="gi-filter-divider" aria-hidden="true"></span>
          <div class="gi-char-icon-group" role="group" aria-label="Filter by rarity">
            <button type="button" class="gi-filter-icon-btn gi-filter-star is-r5" data-filter-rarity="5" title="5-Star" aria-label="Filter 5-Star" aria-pressed="true">5★</button>
            <button type="button" class="gi-filter-icon-btn gi-filter-star is-r4" data-filter-rarity="4" title="4-Star" aria-label="Filter 4-Star" aria-pressed="true">4★</button>
          </div>
          <button type="button" id="gi-char-reset-filters" class="gi-btn gi-btn-sm gi-char-reset-btn" disabled>Reset</button>
        </div>
      </div>

      <div id="gi-char-list-host"></div>
    `;

    kpiWrapEl = container.querySelector("#gi-char-kpi-wrapper");
    kpiToggleBtnEl = container.querySelector("#gi-char-kpi-toggle");
    kpiSummaryEl = container.querySelector("#gi-char-kpi-summary");
    kpiEl = container.querySelector("#gi-char-kpi");
    toolbarEl = container.querySelector("#gi-char-toolbar");
    listHostEl = container.querySelector("#gi-char-list-host");
    searchInputEl = container.querySelector("#gi-char-search");

    kpiToggleBtnEl?.addEventListener("click", () => {
      kpiExpanded = !kpiExpanded;
      kpiWrapEl?.classList.toggle("is-expanded", kpiExpanded);
      kpiToggleBtnEl.setAttribute("aria-expanded", String(kpiExpanded));
      const lbl = kpiToggleBtnEl.querySelector(".collapse-label");
      if (lbl) lbl.textContent = kpiExpanded ? "Collapse" : "Expand";
      if (kpiSummaryEl) {
        kpiSummaryEl.textContent = kpiExpanded
          ? "Roster Summary"
          : kpiSummaryEl.dataset.collapsedText || "Roster Summary";
      }
    });

    searchInputEl?.addEventListener("input", () => {
      state.search = searchInputEl.value;
      renderToolbarControls();
      renderList();
    });

    toolbarEl?.addEventListener("change", (e) => {
      if (e.target.id === "gi-char-sort") {
        state.sortBy = e.target.value;
        state.sortAsc = defaultAscForSortKey(state.sortBy);
        saveFilters(state);
        renderToolbarControls();
        renderList();
      } else if (e.target.id === "gi-char-owner") {
        state.ownership = e.target.value;
        saveFilters(state);
        renderToolbarControls();
        renderList();
      }
    });

    toolbarEl?.addEventListener("click", (e) => {
      const viewBtn = e.target.closest("[data-char-view]");
      if (viewBtn) {
        state.view = viewBtn.dataset.charView === "table" ? "table" : "grid";
        saveFilters(state);
        renderToolbarControls();
        renderList();
        return;
      }

      if (e.target.closest("#gi-char-sort-dir")) {
        state.sortAsc = !state.sortAsc;
        saveFilters(state);
        renderToolbarControls();
        renderList();
        return;
      }

      const elemBtn = e.target.closest("[data-filter-elem]");
      if (elemBtn) {
        toggleSmartFilterGroup(state.elements, elemBtn.dataset.filterElem);
        saveFilters(state);
        renderToolbarControls();
        renderList();
        return;
      }

      const weapBtn = e.target.closest("[data-filter-weapon]");
      if (weapBtn) {
        toggleSmartFilterGroup(state.weapons, weapBtn.dataset.filterWeapon);
        saveFilters(state);
        renderToolbarControls();
        renderList();
        return;
      }

      const rarBtn = e.target.closest("[data-filter-rarity]");
      if (rarBtn) {
        toggleSmartFilterGroup(state.rarities, rarBtn.dataset.filterRarity);
        saveFilters(state);
        renderToolbarControls();
        renderList();
        return;
      }

      if (e.target.closest("#gi-char-reset-filters")) {
        state.elements = makeAllTrue(ELEMENT_LIST.map((el) => el.id));
        state.weapons = makeAllTrue(WEAPON_TYPE_LIST.map((w) => w.id));
        state.rarities = { 5: true, 4: true };
        state.ownership = "all";
        state.search = "";
        if (searchInputEl) searchInputEl.value = "";
        saveFilters(state);
        renderToolbarControls();
        renderList();
      }
    });

    listHostEl?.addEventListener("click", (e) => {
      const sortBtn = e.target.closest("[data-table-sort]");
      if (sortBtn) {
        const key = sortBtn.dataset.tableSort;
        if (state.sortBy === key) {
          state.sortAsc = !state.sortAsc;
        } else {
          state.sortBy = key;
          state.sortAsc = defaultAscForSortKey(key);
        }
        saveFilters(state);
        renderToolbarControls();
        renderList();
        return;
      }

      const quickBtn = e.target.closest("[data-quick-delta]");
      if (quickBtn) {
        e.stopPropagation();
        applyQuickDelta(quickBtn.dataset.quickId, Number(quickBtn.dataset.quickDelta));
        return;
      }

      const bdayBtn = e.target.closest("[data-open-bday]");
      if (bdayBtn) {
        e.stopPropagation();
        openBirthdayCalendarModal({ focusCharId: bdayBtn.dataset.openBday });
        return;
      }

      const itemEl = e.target.closest("[data-char-id]");
      if (itemEl) {
        openCharacterModal(itemEl.dataset.charId);
      }
    });

    listHostEl?.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      if (e.target.closest("button")) return;
      const card = e.target.closest(".gi-char-card[data-char-id]");
      if (card) {
        e.preventDefault();
        openCharacterModal(card.dataset.charId);
      }
    });

    shellBuilt = true;
  }

  function render() {
    if (!container) return;
    const catalog = getCatalog();
    if (!catalog?.characters || Object.keys(catalog.characters).length === 0) {
      shellBuilt = false;
      container.innerHTML = `<div class="gi-loading-note">Loading characters…</div>`;
      return;
    }
    if (!shellBuilt) buildShell();
    if (searchInputEl && searchInputEl.value !== state.search) {
      searchInputEl.value = state.search;
    }
    renderKpi();
    renderToolbarControls();
    renderList();
  }

  function getSettings() {
    return {
      quickEdit: Boolean(state.quickEdit),
      hideTravelers: Boolean(state.hideTravelers),
      hideAloy: Boolean(state.hideAloy),
      highlightNew: Boolean(state.highlightNew),
    };
  }

  function setSettings(patch = {}) {
    let persistChanged = false;
    let rosterChanged = false;
    if (typeof patch.quickEdit === "boolean") {
      state.quickEdit = patch.quickEdit;
    }
    if (typeof patch.hideTravelers === "boolean" && state.hideTravelers !== patch.hideTravelers) {
      state.hideTravelers = patch.hideTravelers;
      persistChanged = true;
      rosterChanged = true;
    }
    if (typeof patch.hideAloy === "boolean" && state.hideAloy !== patch.hideAloy) {
      state.hideAloy = patch.hideAloy;
      persistChanged = true;
      rosterChanged = true;
    }
    if (typeof patch.highlightNew === "boolean" && state.highlightNew !== patch.highlightNew) {
      state.highlightNew = patch.highlightNew;
      persistChanged = true;
    }
    if (persistChanged) saveFilters(state);
    if (shellBuilt) {
      if (rosterChanged) renderKpi();
      renderList();
    }
    if (rosterChanged && typeof onSettingsChange === "function") {
      onSettingsChange(getSettings());
    }
  }

  function setQuickEdit(enabled) {
    setSettings({ quickEdit: Boolean(enabled) });
  }

  return {
    render,
    getQuickEdit: () => state.quickEdit,
    setQuickEdit,
    getSettings,
    setSettings,
  };
}
