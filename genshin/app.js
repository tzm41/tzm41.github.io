/**
 * Genshin Tracker Main Controller (/genshin/)
 * - Wires shared theme toggle, Google Auth, PWA, IndexedDB + Worker KV sync
 * - Website UI remains in English; EN / 中文 switcher controls in-game content
 *   (character names, weapon names, and achievements) and persists per user
 */

import { escapeHtml, fetchJson, fmtLocalTimestamp } from "../shared/utils.js";
import { initTheme, showToast } from "../shared/ui.js";
import { initAuth, isSignedIn, setPreference } from "../shared/auth.js";
import { initPwa } from "../shared/pwa.js";
import {
  BANNER_LIST,
  SERVERS,
  createGenshinStore,
  parsePaimonExportJson,
  summarizeAchievements,
  summarizeCharacters,
} from "./store.js";
import { createWishController } from "./wishes.js";
import { COMMISSION_OPTIONS, createAchievementsController, getDatasetMeta } from "./achievements.js";
import { createCharactersController, filterVisibleCatalogCharacters } from "./characters.js";

const NUMBER_FMT = new Intl.NumberFormat();

const els = {
  patchLabel: document.getElementById("gi-patch-label"),
  accountSelect: document.getElementById("gi-account-select"),
  btnSettings: document.getElementById("btn-gi-settings"),
  themeToggle: document.getElementById("theme-toggle"),
  authMount: document.getElementById("auth-mount"),
  tabWishesBadge: document.getElementById("tab-badge-wishes"),
  tabAchBadge: document.getElementById("tab-badge-achievements"),
  tabCharsBadge: document.getElementById("tab-badge-characters"),
  conflictBanner: document.getElementById("gi-conflict-banner"),
  viewWishes: document.getElementById("gi-view-wishes"),
  viewAchievements: document.getElementById("gi-view-achievements"),
  viewCharacters: document.getElementById("gi-view-characters"),
  modalBackdrop: document.getElementById("gi-modal-backdrop"),
  modalBack: document.getElementById("gi-modal-back"),
  modalTitle: document.getElementById("gi-modal-title"),
  modalBody: document.getElementById("gi-modal-body"),
  syncIndicator: document.getElementById("gi-sync-indicator"),
};

let activeTab = "achievements";
let catalogData = { meta: {}, characters: {}, weapons: {} };
let bannersData = {};
const achievementsByLocale = { en: null, zh: null };
const achievementsPromises = { en: null, zh: null };
let activeModalBack = null;
let activeModalCleanup = null;

const store = createGenshinStore();

/* ---------- Modal Helper ---------- */

function runModalCleanup() {
  if (typeof activeModalCleanup === "function") {
    const fn = activeModalCleanup;
    activeModalCleanup = null;
    fn();
  }
}

function closeModal() {
  runModalCleanup();
  activeModalBack = null;
  els.modalBack?.classList.add("hidden");
  els.modalBackdrop?.querySelector(".gi-modal-dialog")?.classList.remove("is-wide");
  els.modalBackdrop?.classList.add("hidden");
  if (els.modalBody) els.modalBody.innerHTML = "";
}

function openModal({ title, bodyHtml, onMount, onBack = null, wide = false }) {
  if (!els.modalBackdrop || !els.modalTitle || !els.modalBody) return;
  runModalCleanup();
  activeModalBack = typeof onBack === "function" ? onBack : null;
  els.modalBack?.classList.toggle("hidden", !activeModalBack);
  els.modalBackdrop.querySelector(".gi-modal-dialog")?.classList.toggle("is-wide", Boolean(wide));
  els.modalTitle.textContent = title;
  els.modalBody.innerHTML = bodyHtml;
  els.modalBackdrop.classList.remove("hidden");
  if (typeof onMount === "function") {
    const cleanup = onMount(els.modalBackdrop);
    if (typeof cleanup === "function") {
      activeModalCleanup = cleanup;
    }
  }
}

els.modalBack?.addEventListener("click", () => {
  if (typeof activeModalBack === "function") {
    activeModalBack();
  }
});

els.modalBackdrop?.addEventListener("click", (e) => {
  if (e.target === els.modalBackdrop || e.target.closest("[data-close-modal]")) {
    closeModal();
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !els.modalBackdrop?.classList.contains("hidden")) {
    closeModal();
  }
});

/* ---------- Sub-Controllers ---------- */

const wishCtrl = createWishController({
  container: els.viewWishes,
  store,
  getCatalog: () => catalogData,
  getBanners: () => bannersData,
  openModal,
  closeModal,
});

function syncSettingsFilterBadge(filterState) {
  els.btnSettings?.classList.toggle("has-active-filters", Boolean(filterState?.hasSettingsFilter));
}

const achCtrl = createAchievementsController({
  container: els.viewAchievements,
  store,
  getAchievements: () => achievementsByLocale[store.getLocale()] || achievementsByLocale.en,
  openModal,
  closeModal,
  onFilterStateChange: syncSettingsFilterBadge,
});

const charCtrl = createCharactersController({
  container: els.viewCharacters,
  store,
  getCatalog: () => catalogData,
  openModal,
  onSettingsChange: () => updateHeaderAndBadges(store.getSnapshot()),
});

syncSettingsFilterBadge(achCtrl.getFilterState());

async function ensureAchievementsLoaded(locale = store.getLocale()) {
  const loc = locale === "zh" ? "zh" : "en";
  if (achievementsByLocale[loc]) return achievementsByLocale[loc];
  if (!achievementsPromises[loc]) {
    const file = loc === "zh" ? "./data/achievements.zh.json" : "./data/achievements.json";
    achievementsPromises[loc] = fetchJson(file)
      .then((d) => {
        achievementsByLocale[loc] = d;
        return d;
      })
      .catch((err) => {
        achievementsPromises[loc] = null;
        throw err;
      });
  }
  return achievementsPromises[loc];
}

/* ---------- Header, Conflict Banner & Footer Sync UI ---------- */

function updateHeaderAndBadges(snap) {
  if (els.accountSelect) {
    if (snap.accounts.length > 1) {
      els.accountSelect.classList.remove("hidden");
      els.accountSelect.innerHTML = snap.accounts
        .map(
          (a) =>
            `<option value="${escapeHtml(a.value)}" ${a.value === snap.activeAccount ? "selected" : ""}>${escapeHtml(a.label)}</option>`
        )
        .join("");
    } else {
      els.accountSelect.classList.add("hidden");
    }
  }

  let totalWishes = 0;
  for (const b of BANNER_LIST) {
    const bd = store.getBannerData(b.id);
    totalWishes += Array.isArray(bd.pulls) ? bd.pulls.length : Number(bd.total) || 0;
  }
  if (els.tabWishesBadge) {
    els.tabWishesBadge.textContent = NUMBER_FMT.format(totalWishes);
  }

  const achTotalCount = catalogData?.meta?.counts?.achievements || 0;
  const checkMap = store.getAchievementsMap();
  const activeAchData = achievementsByLocale[snap.locale] || achievementsByLocale.en;
  let achDone = 0;
  if (activeAchData) {
    const s = summarizeAchievements(activeAchData, checkMap);
    achDone = s.finished;
    if (els.tabAchBadge) els.tabAchBadge.textContent = `${achDone}/${s.total}`;
  } else {
    for (const catObj of Object.values(checkMap || {})) {
      if (catObj && typeof catObj === "object") {
        for (const v of Object.values(catObj)) if (v === true) achDone++;
      }
    }
    if (els.tabAchBadge) {
      els.tabAchBadge.textContent = achTotalCount ? `${achDone}/${achTotalCount}` : String(achDone);
    }
  }

  if (els.tabCharsBadge) {
    const visibleChars = filterVisibleCatalogCharacters(catalogData?.characters, charCtrl.getSettings());
    const cs = summarizeCharacters(visibleChars, store.getCharactersMap());
    const charTotal = cs.total || catalogData?.meta?.counts?.characters || 0;
    els.tabCharsBadge.textContent = charTotal ? `${cs.owned}/${charTotal}` : String(cs.owned);
  }

  if (els.conflictBanner) {
    if (snap.pendingConflict) {
      const localTs = snap.pendingConflict.localUpdatedAt
        ? fmtLocalTimestamp(snap.pendingConflict.localUpdatedAt)
        : "unknown";
      const cloudTs = snap.pendingConflict.cloudUpdatedAt
        ? fmtLocalTimestamp(snap.pendingConflict.cloudUpdatedAt)
        : "unknown";
      els.conflictBanner.classList.remove("hidden");
      els.conflictBanner.innerHTML = `
        <div>
          <strong>Cloud Sync Conflict:</strong> Local data (${escapeHtml(localTs)}) differs from Cloudflare KV (${escapeHtml(cloudTs)}). Choose which copy to keep:
        </div>
        <div class="gi-conflict-actions">
          <button type="button" class="gi-btn gi-btn-sm gi-btn-primary" data-conflict-choice="cloud">Use Cloud Data</button>
          <button type="button" class="gi-btn gi-btn-sm" data-conflict-choice="local">Keep Local &amp; Push</button>
        </div>
      `;
    } else {
      els.conflictBanner.classList.add("hidden");
      els.conflictBanner.innerHTML = "";
    }
  }

  if (els.syncIndicator) {
    const textEl = els.syncIndicator.querySelector(".gi-footer-sync-text");
    els.syncIndicator.className = `gi-footer-sync is-${snap.syncState}`;
    if (!isSignedIn()) {
      textEl.textContent = "Not signed in · Stored locally in IndexedDB";
    } else if (snap.syncState === "syncing") {
      textEl.textContent = "Syncing with cloud…";
    } else if (snap.syncState === "dirty") {
      textEl.textContent = "Unsaved changes · Queued for cloud sync…";
    } else if (snap.syncState === "conflict") {
      textEl.textContent = "Sync conflict — resolve above";
    } else if (snap.syncState === "error") {
      textEl.textContent = `Cloud sync error: ${snap.syncError || "retrying later"}`;
    } else {
      const ts = snap.cloudUpdatedAt ? ` · ${fmtLocalTimestamp(snap.cloudUpdatedAt)}` : "";
      textEl.textContent = `Synced to cloud${ts}`;
    }
  }
}

els.conflictBanner?.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-conflict-choice]");
  if (!btn) return;
  const choice = btn.dataset.conflictChoice;
  await store.resolveConflict(choice);
  showToast(choice === "cloud" ? "Loaded cloud Genshin save." : "Kept local data and pushed to cloud.");
});

els.accountSelect?.addEventListener("change", (e) => {
  store.setActiveAccount(e.target.value);
});

function openSettingsModal() {
  const snap = store.getSnapshot();
  const locale = snap.locale;
  const f = achCtrl.getFilterState();
  const versions = achCtrl.getVersions();

  const renderVersionOptions = (verList, selectedVer) =>
    `<option value="">All Versions</option>` +
    verList
      .map((v) => `<option value="${escapeHtml(v)}" ${v === selectedVer ? "selected" : ""}>v${escapeHtml(v)}</option>`)
      .join("");

  openModal({
    title: "Settings",
    bodyHtml: `
      <section class="gi-modal-section">
        <div class="gi-setting-row">
          <div class="gi-setting-info">
            <h3>Game Content Language</h3>
            <p class="gi-muted-note">Applies to character names, weapon names, and achievements.</p>
          </div>
          <div class="segmented gi-lang-switch" id="gi-settings-lang" role="group" aria-label="Game content language">
            <button type="button" class="seg-btn ${locale === "en" ? "active" : ""}" data-lang="en" aria-pressed="${locale === "en"}">EN</button>
            <button type="button" class="seg-btn ${locale === "zh" ? "active" : ""}" data-lang="zh" aria-pressed="${locale === "zh"}">中文</button>
          </div>
        </div>
      </section>

      <section class="gi-modal-section">
        <div class="gi-settings-sec-head">
          <h3>Achievements Filters</h3>
          <button type="button" class="gi-btn gi-btn-sm" id="gi-settings-reset-filters" ${!f.hasSettingsFilter ? "disabled" : ""}>Reset</button>
        </div>

        <div class="gi-settings-fields">
          <label class="gi-setting-row">
            <span class="gi-setting-label">Patch Version</span>
            <select id="gi-settings-ver" class="gi-input gi-select-sm gi-setting-control">
              ${renderVersionOptions(versions, f.version)}
            </select>
          </label>

          <label class="gi-setting-row">
            <span class="gi-setting-label">Type</span>
            <select id="gi-settings-comm" class="gi-input gi-select-sm gi-setting-control">
              ${COMMISSION_OPTIONS.map((o) => `<option value="${escapeHtml(o.value)}" ${o.value === f.commission ? "selected" : ""}>${escapeHtml(o.label)}</option>`).join("")}
            </select>
          </label>

          <label class="gi-setting-row">
            <span class="gi-setting-label">Completion Status</span>
            <select id="gi-settings-status" class="gi-input gi-select-sm gi-setting-control">
              <option value="all" ${f.status === "all" ? "selected" : ""}>All Status</option>
              <option value="incomplete" ${f.status === "incomplete" ? "selected" : ""}>Incomplete</option>
              <option value="completed" ${f.status === "completed" ? "selected" : ""}>Completed</option>
            </select>
          </label>

          <label class="gi-setting-row" style="cursor:pointer">
            <span class="gi-setting-label">Incomplete first</span>
            <input type="checkbox" id="gi-settings-sort" class="gi-ach-checkbox" ${f.sortIncompleteFirst ? "checked" : ""}>
          </label>
        </div>
      </section>

      <section class="gi-modal-section">
        <h3>Characters</h3>
        <div class="gi-settings-grid">
          <label class="gi-setting-row" style="cursor:pointer">
            <span class="gi-setting-info">
              <span class="gi-setting-label">Quick edit mode</span>
              <span class="gi-muted-note">Show inline &minus;/+ constellation buttons on every character</span>
            </span>
            <input type="checkbox" id="gi-settings-quick-edit" class="gi-ach-checkbox" ${charCtrl.getSettings().quickEdit ? "checked" : ""}>
          </label>

          <label class="gi-setting-row" style="cursor:pointer">
            <span class="gi-setting-info">
              <span class="gi-setting-label">Highlight new characters</span>
              <span class="gi-muted-note">Show NEW badge and accent border on newly released characters</span>
            </span>
            <input type="checkbox" id="gi-settings-highlight-new" class="gi-ach-checkbox" ${charCtrl.getSettings().highlightNew ? "checked" : ""}>
          </label>

          <label class="gi-setting-row" style="cursor:pointer">
            <span class="gi-setting-info">
              <span class="gi-setting-label">Hide Travelers</span>
              <span class="gi-muted-note">Exclude elemental Traveler entries from the character list</span>
            </span>
            <input type="checkbox" id="gi-settings-hide-travelers" class="gi-ach-checkbox" ${charCtrl.getSettings().hideTravelers ? "checked" : ""}>
          </label>

          <label class="gi-setting-row" style="cursor:pointer">
            <span class="gi-setting-info">
              <span class="gi-setting-label">Hide Aloy</span>
              <span class="gi-muted-note">Exclude Aloy from the character list</span>
            </span>
            <input type="checkbox" id="gi-settings-hide-aloy" class="gi-ach-checkbox" ${charCtrl.getSettings().hideAloy ? "checked" : ""}>
          </label>
        </div>
      </section>

      <section class="gi-modal-section">
        <button type="button" class="gi-settings-submenu-btn" id="gi-open-data-submenu">
          <span class="gi-setting-info">
            <span class="gi-settings-submenu-title">Data &amp; Sync</span>
            <span class="gi-muted-note">Account &amp; server, Paimon.moe JSON import/export, cloud sync</span>
          </span>
          <span class="gi-settings-submenu-chevron" aria-hidden="true">&rsaquo;</span>
        </button>
      </section>
    `,
    onMount(modalEl) {
      const verSel = modalEl.querySelector("#gi-settings-ver");
      const commSel = modalEl.querySelector("#gi-settings-comm");
      const statusSel = modalEl.querySelector("#gi-settings-status");
      const sortBox = modalEl.querySelector("#gi-settings-sort");
      const quickEditBox = modalEl.querySelector("#gi-settings-quick-edit");
      const highlightNewBox = modalEl.querySelector("#gi-settings-highlight-new");
      const hideTravelersBox = modalEl.querySelector("#gi-settings-hide-travelers");
      const hideAloyBox = modalEl.querySelector("#gi-settings-hide-aloy");
      const resetBtn = modalEl.querySelector("#gi-settings-reset-filters");

      quickEditBox?.addEventListener("change", () => {
        charCtrl.setSettings({ quickEdit: quickEditBox.checked });
      });

      highlightNewBox?.addEventListener("change", () => {
        charCtrl.setSettings({ highlightNew: highlightNewBox.checked });
      });

      hideTravelersBox?.addEventListener("change", () => {
        charCtrl.setSettings({ hideTravelers: hideTravelersBox.checked });
      });

      hideAloyBox?.addEventListener("change", () => {
        charCtrl.setSettings({ hideAloy: hideAloyBox.checked });
      });

      modalEl.querySelector("#gi-open-data-submenu")?.addEventListener("click", () => {
        openDataModal({ backToSettings: true });
      });

      const syncResetDisabled = () => {
        if (resetBtn) resetBtn.disabled = !achCtrl.getFilterState().hasSettingsFilter;
      };

      // If opened before switching to Achievements tab, populate versions lazily
      if (versions.length === 0 && verSel) {
        ensureAchievementsLoaded(locale)
          .then((data) => {
            if (!document.body.contains(verSel)) return;
            const loadedVers = getDatasetMeta(data).versions;
            verSel.innerHTML = renderVersionOptions(loadedVers, achCtrl.getFilterState().version);
          })
          .catch(() => {});
      }

      const langGroup = modalEl.querySelector("#gi-settings-lang");
      langGroup?.addEventListener("click", async (e) => {
        const btn = e.target.closest(".seg-btn[data-lang]");
        if (!btn) return;
        const nextLang = btn.dataset.lang;
        langGroup.querySelectorAll(".seg-btn").forEach((b) => {
          const act = b.dataset.lang === nextLang;
          b.classList.toggle("active", act);
          b.setAttribute("aria-pressed", String(act));
        });
        store.setLocale(nextLang);
        if (activeTab === "achievements") {
          try {
            await ensureAchievementsLoaded(nextLang);
            achCtrl.render();
            updateHeaderAndBadges(store.getSnapshot());
          } catch {
            // keep fallback rendered
          }
        }
      });

      verSel?.addEventListener("change", () => {
        achCtrl.setFilterState({ version: verSel.value });
        syncResetDisabled();
      });

      commSel?.addEventListener("change", () => {
        achCtrl.setFilterState({ commission: commSel.value });
        syncResetDisabled();
      });

      statusSel?.addEventListener("change", () => {
        achCtrl.setFilterState({ status: statusSel.value });
        syncResetDisabled();
      });

      sortBox?.addEventListener("change", () => {
        achCtrl.setFilterState({ sortIncompleteFirst: sortBox.checked });
        syncResetDisabled();
      });

      resetBtn?.addEventListener("click", () => {
        achCtrl.resetFilters();
        if (verSel) verSel.value = "";
        if (commSel) commSel.value = "";
        if (statusSel) statusSel.value = "all";
        if (sortBox) sortBox.checked = false;
        syncResetDisabled();
      });
    },
  });
}

els.btnSettings?.addEventListener("click", openSettingsModal);

/* ---------- Tab Switching ---------- */

async function switchTab(tab) {
  activeTab = tab === "wishes" ? "wishes" : tab === "characters" ? "characters" : "achievements";
  document.querySelectorAll("[data-gi-tab]").forEach((btn) => {
    const isAct = btn.dataset.giTab === activeTab;
    btn.classList.toggle("active", isAct);
    btn.setAttribute("aria-selected", String(isAct));
  });
  els.viewWishes?.classList.toggle("hidden", activeTab !== "wishes");
  els.viewAchievements?.classList.toggle("hidden", activeTab !== "achievements");
  els.viewCharacters?.classList.toggle("hidden", activeTab !== "characters");

  if (activeTab === "achievements") {
    achCtrl.render();
    try {
      await ensureAchievementsLoaded(store.getLocale());
      achCtrl.render();
      updateHeaderAndBadges(store.getSnapshot());
    } catch {
      els.viewAchievements.innerHTML = `<div class="gi-empty-callout"><p>Failed to load achievements dataset.</p></div>`;
    }
  } else if (activeTab === "characters") {
    charCtrl.render();
  } else {
    wishCtrl.render();
  }
}

document.querySelectorAll("[data-gi-tab]").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.giTab));
});

/* ---------- Data & Cloud Sync Modal ---------- */

function downloadTextFile(filename, content) {
  const blob = new Blob([content], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function openDataModal({ backToSettings = true } = {}) {
  const snap = store.getSnapshot();
  const isMainAccount = snap.activeAccount === "main";
  const activeAccountObj = snap.accounts.find((a) => a.value === snap.activeAccount);
  const activeAccountLabel = activeAccountObj?.label || snap.activeAccount;
  let pendingParsed = null;

  openModal({
    title: "Data & Sync",
    onBack: backToSettings ? openSettingsModal : null,
    bodyHtml: `
      <section class="gi-modal-section">
        <h3>Account &amp; Server</h3>
        <div class="gi-inline-row gi-account-row">
          <select id="gi-modal-account" class="gi-input gi-select-sm" aria-label="Account">
            ${snap.accounts
              .map(
                (a) =>
                  `<option value="${escapeHtml(a.value)}" ${a.value === snap.activeAccount ? "selected" : ""}>${escapeHtml(a.label)}</option>`
              )
              .join("")}
          </select>
          <select id="gi-modal-server" class="gi-input gi-select-sm" aria-label="Server">
            ${SERVERS.map(
              (s) =>
                `<option value="${escapeHtml(s.value)}" ${s.value === snap.server ? "selected" : ""}>${escapeHtml(s.label)}</option>`
            ).join("")}
          </select>
          <button type="button" class="gi-btn gi-btn-sm" id="gi-add-account">+ Add Account</button>
          ${
            snap.accounts.length > 1 && !isMainAccount
              ? `<button type="button" class="gi-btn gi-btn-sm gi-btn-danger" id="gi-delete-account">Delete Account</button>`
              : ""
          }
        </div>
      </section>

      <section class="gi-modal-section">
        <h3>Import <code>paimon-moe-local-data.json</code></h3>
        <p class="gi-muted-note">Supports direct JSON backups exported from Paimon.moe Settings. Unrecognized Paimon.moe keys (Todo, TCG, Furnishing, etc.) are preserved losslessly for round-trip export.</p>
        <div class="gi-import-file-row">
          <input type="file" id="gi-json-file-input" accept=".json,application/json" class="gi-input">
          <button type="button" class="gi-btn gi-btn-primary gi-btn-sm" id="gi-apply-json-import" disabled>Apply Import</button>
        </div>
        <div id="gi-json-preview" class="gi-import-preview hidden"></div>
      </section>

      <section class="gi-modal-section">
        <h3>Export <code>paimon-moe-local-data.json</code></h3>
        <p class="gi-muted-note">Downloads a lossless Paimon.moe-compatible JSON backup containing all your wishes, characters, achievements, accounts, and any preserved Paimon.moe passthrough keys.</p>
        <div style="margin-top:10px">
          <button type="button" class="gi-btn gi-btn-sm" id="gi-export-json">Download paimon-moe-local-data.json</button>
        </div>
      </section>

      <section class="gi-modal-section">
        <h3>Cloud Sync (Cloudflare KV)</h3>
        <p class="gi-muted-note">${
          isSignedIn()
            ? `Signed in · Automatic debounced sync to your private <code>USER_PREFS_KV</code> record.`
            : `Sign in with Google in the header to sync your Genshin data privately across devices.`
        }</p>
        <div class="gi-inline-row" style="margin-top:10px">
          <button type="button" class="gi-btn gi-btn-sm" id="gi-sync-push" ${!isSignedIn() ? "disabled" : ""}>Push to Cloud</button>
          <button type="button" class="gi-btn gi-btn-sm" id="gi-sync-pull" ${!isSignedIn() ? "disabled" : ""}>Pull from Cloud</button>
          <button type="button" class="gi-btn gi-btn-sm gi-btn-danger" id="gi-clear-all" style="margin-left:auto">Reset Data</button>
        </div>
      </section>
    `,
    onMount(modalEl) {
      modalEl.querySelector("#gi-modal-account")?.addEventListener("change", (e) => {
        store.setActiveAccount(e.target.value);
        openDataModal({ backToSettings });
      });

      modalEl.querySelector("#gi-add-account")?.addEventListener("click", () => {
        const added = store.addAccount();
        showToast(`Created and switched to ${added}.`);
        openDataModal({ backToSettings });
      });

      modalEl.querySelector("#gi-delete-account")?.addEventListener("click", () => {
        if (isMainAccount) return;
        const confirmed = window.confirm(
          `Delete "${activeAccountLabel}" and all of its wishes & achievements? Your Main account will not be affected.`
        );
        if (!confirmed) return;
        if (store.deleteAccount(snap.activeAccount)) {
          showToast(`Deleted ${activeAccountLabel} and switched to Main.`);
          openDataModal({ backToSettings });
        }
      });

      modalEl.querySelector("#gi-modal-server")?.addEventListener("change", (e) => {
        store.setServer(e.target.value);
        showToast(`Server set to ${e.target.value}.`);
      });

      const fileInput = modalEl.querySelector("#gi-json-file-input");
      const previewEl = modalEl.querySelector("#gi-json-preview");
      const applyBtn = modalEl.querySelector("#gi-apply-json-import");

      fileInput?.addEventListener("change", async () => {
        const file = fileInput.files?.[0];
        pendingParsed = null;
        applyBtn.disabled = true;
        if (!file) {
          previewEl.classList.add("hidden");
          return;
        }
        try {
          const text = await file.text();
          pendingParsed = parsePaimonExportJson(text);
          const s = pendingParsed.summary;
          previewEl.innerHTML = `
            <strong>Valid Paimon.moe backup detected</strong> (${s.totalKeys} keys)
            <ul>
              <li>Accounts: ${escapeHtml(s.accounts.map((a) => a.label).join(", "))}</li>
              <li>Wishes: <strong>${NUMBER_FMT.format(s.totalWishes)}</strong> total
                (Char ${s.perBanner["character-event"]}, Weapon ${s.perBanner["weapon-event"]}, Standard ${s.perBanner.standard}, Chronicled ${s.perBanner.chronicled}, Beginners ${s.perBanner.beginners})
              </li>
              <li>Achievements completed: <strong>${NUMBER_FMT.format(s.totalAchievements)}</strong></li>
              <li>Characters tracked: <strong>${NUMBER_FMT.format(s.totalCharactersOwned)}</strong></li>
              <li>Passthrough Paimon.moe keys preserved losslessly: <strong>${s.passthroughCount}</strong></li>
            </ul>
          `;
          previewEl.classList.remove("hidden");
          applyBtn.disabled = false;
        } catch (err) {
          previewEl.innerHTML = `<strong style="color:var(--neg)">Invalid file:</strong> ${escapeHtml(err?.message || "Could not parse JSON.")}`;
          previewEl.classList.remove("hidden");
        }
      });

      applyBtn?.addEventListener("click", () => {
        if (!pendingParsed) return;
        store.replaceAllFromPaimonImport(pendingParsed.data);
        closeModal();
        showToast(
          `Imported ${NUMBER_FMT.format(pendingParsed.summary.totalWishes)} wishes & ${NUMBER_FMT.format(pendingParsed.summary.totalAchievements)} achievements.`
        );
      });

      modalEl.querySelector("#gi-export-json")?.addEventListener("click", () => {
        const json = store.exportPaimonJsonString();
        downloadTextFile("paimon-moe-local-data.json", json);
        showToast("Downloaded lossless paimon-moe-local-data.json.");
      });

      modalEl.querySelector("#gi-sync-push")?.addEventListener("click", async () => {
        const res = await store.pushToCloud();
        if (res.ok) showToast("Saved to Cloudflare KV.");
        else showToast(res.error || "Cloud push failed.");
      });

      modalEl.querySelector("#gi-sync-pull")?.addEventListener("click", async () => {
        const res = await store.pullFromCloud({ force: true, overwriteLocal: true });
        if (res.ok) {
          closeModal();
          showToast("Loaded latest Genshin save from Cloudflare KV.");
        } else {
          showToast(res.error || "Cloud pull failed.");
        }
      });

      modalEl.querySelector("#gi-clear-all")?.addEventListener("click", async () => {
        const confirmed = window.confirm(
          "Reset all Genshin wishes, characters, and achievements stored in this browser (and cloud if signed in)? Export a backup first if needed."
        );
        if (!confirmed) return;
        await store.clearLocalAndCloud({ clearCloud: isSignedIn() });
        closeModal();
        showToast("All Genshin tracker data cleared.");
      });
    },
  });
}

/* ---------- Store Subscription & Boot ---------- */

store.subscribe((snap) => {
  updateHeaderAndBadges(snap);
  if (activeTab === "wishes") {
    wishCtrl.render();
  } else if (activeTab === "characters") {
    charCtrl.render();
  } else {
    if (!achievementsByLocale[snap.locale]) {
      ensureAchievementsLoaded(snap.locale)
        .then(() => achCtrl.render())
        .catch(() => {});
    } else {
      achCtrl.onStoreUpdate(snap);
    }
  }
});

async function boot() {
  const themeCtrl = initTheme(els.themeToggle, (_resolved, pref) => {
    setPreference("theme", pref);
  });
  initPwa();

  const [, catalog, banners] = await Promise.all([
    store.initLocal(),
    fetchJson("./data/catalog.json"),
    fetchJson("./data/banners.json"),
  ]);

  catalogData = catalog || { meta: {}, characters: {}, weapons: {} };
  bannersData = banners || {};

  if (els.patchLabel) {
    const ver = catalogData?.meta?.latest_version || "—";
    els.patchLabel.textContent = `Patch ${ver}`;
  }

  updateHeaderAndBadges(store.getSnapshot());
  achCtrl.render();
  ensureAchievementsLoaded(store.getLocale())
    .then(() => {
      if (activeTab === "achievements") achCtrl.render();
      updateHeaderAndBadges(store.getSnapshot());
    })
    .catch(() => {
      if (activeTab === "achievements" && els.viewAchievements) {
        els.viewAchievements.innerHTML = `<div class="gi-empty-callout"><p>Failed to load achievements dataset.</p></div>`;
      }
    });

  initAuth({
    mountEl: els.authMount,
    bookmarksHref: "/bookmarks/",
    signInHint: "Sign in to sync your Genshin wishes & achievements via Cloudflare KV.",
    onAuthChange(user) {
      if (user) {
        store.pullFromCloud();
      } else {
        store.resetCloudSession();
      }
    },
    onPreferencesApplied(prefs) {
      if (prefs?.theme && ["system", "light", "dark"].includes(prefs.theme)) {
        themeCtrl.apply(prefs.theme, { silent: true, persist: true });
      }
    },
  });

  if (isSignedIn()) {
    store.pullFromCloud();
  }
}

boot().catch((err) => {
  console.error("[genshin] Boot error:", err);
  const target = activeTab === "wishes" ? els.viewWishes : els.viewAchievements;
  if (target) {
    target.innerHTML = `<div class="gi-empty-callout"><h3>Failed to initialize Genshin Tracker</h3><p>${escapeHtml(err?.message || "Check network and refresh.")}</p></div>`;
  }
});
