/**
 * Genshin Tracker Main Controller (/genshin/)
 * - Wires shared theme toggle, Google Auth, PWA, IndexedDB + Worker KV sync
 * - Hosts Wish Counter & Achievements Database views, EN/中文 switcher,
 *   and Data & Cloud Sync modal (with add/delete account & lossless Paimon.moe JSON)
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
} from "./store.js";
import { getAccountDisplayLabel, getDict } from "./i18n.js";
import { createWishController } from "./wishes.js";
import { createAchievementsController } from "./achievements.js";

const NUMBER_FMT = new Intl.NumberFormat();

const els = {
  crumbHome: document.getElementById("gi-crumb-home"),
  crumbDaily: document.getElementById("gi-crumb-daily"),
  crumbTransit: document.getElementById("gi-crumb-transit"),
  appTitle: document.getElementById("gi-app-title"),
  patchLabel: document.getElementById("gi-patch-label"),
  accountSelect: document.getElementById("gi-account-select"),
  langSwitch: document.getElementById("gi-lang-switch"),
  btnData: document.getElementById("btn-gi-data"),
  themeToggle: document.getElementById("theme-toggle"),
  authMount: document.getElementById("auth-mount"),
  tabLabelWishes: document.getElementById("gi-tab-label-wishes"),
  tabLabelAch: document.getElementById("gi-tab-label-achievements"),
  tabWishesBadge: document.getElementById("tab-badge-wishes"),
  tabAchBadge: document.getElementById("tab-badge-achievements"),
  conflictBanner: document.getElementById("gi-conflict-banner"),
  viewWishes: document.getElementById("gi-view-wishes"),
  viewAchievements: document.getElementById("gi-view-achievements"),
  modalBackdrop: document.getElementById("gi-modal-backdrop"),
  modalTitle: document.getElementById("gi-modal-title"),
  modalBody: document.getElementById("gi-modal-body"),
  syncIndicator: document.getElementById("gi-sync-indicator"),
  footerAttr: document.getElementById("gi-footer-attr"),
  footerTop: document.getElementById("gi-footer-top"),
};

let activeTab = "wishes";
let catalogData = { meta: {}, characters: {}, weapons: {} };
let bannersData = {};
const achievementsByLocale = { en: null, zh: null };
const achievementsPromises = { en: null, zh: null };

const store = createGenshinStore();

/* ---------- Modal Helper ---------- */

function closeModal() {
  els.modalBackdrop?.classList.add("hidden");
  if (els.modalBody) els.modalBody.innerHTML = "";
}

function openModal({ title, bodyHtml, onMount }) {
  if (!els.modalBackdrop || !els.modalTitle || !els.modalBody) return;
  els.modalTitle.textContent = title;
  els.modalBody.innerHTML = bodyHtml;
  els.modalBackdrop.classList.remove("hidden");
  if (typeof onMount === "function") {
    onMount(els.modalBackdrop);
  }
}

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

const achCtrl = createAchievementsController({
  container: els.viewAchievements,
  store,
  getAchievements: () => achievementsByLocale[store.getLocale()] || achievementsByLocale.en,
});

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

/* ---------- Header, Language, Tabs, Conflict Banner & Footer Sync UI ---------- */

function applyStaticChromeTranslations(locale) {
  const t = getDict(locale);
  document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
  document.title = t.pageTitle;
  if (els.crumbHome) els.crumbHome.textContent = t.backHome;
  if (els.crumbDaily) els.crumbDaily.textContent = t.dailyLink;
  if (els.crumbTransit) els.crumbTransit.textContent = t.transitLink;
  if (els.appTitle) els.appTitle.textContent = t.appTitle;
  if (els.btnData) {
    els.btnData.textContent = t.dataBtn;
    els.btnData.title = t.dataBtn;
  }
  if (els.tabLabelWishes) els.tabLabelWishes.textContent = t.tabWishes;
  if (els.tabLabelAch) els.tabLabelAch.textContent = t.tabAchievements;
  if (els.footerAttr) els.footerAttr.textContent = t.dataAttribution;
  if (els.footerTop) els.footerTop.textContent = t.backToTop;

  if (els.patchLabel) {
    const ver = catalogData?.meta?.latest_version;
    els.patchLabel.textContent = ver ? t.patchLabel(ver) : t.loading;
  }

  if (els.langSwitch) {
    els.langSwitch.querySelectorAll(".seg-btn").forEach((btn) => {
      const active = btn.dataset.lang === locale;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
  }
}

function updateHeaderAndBadges(snap) {
  const locale = snap.locale;
  const t = getDict(locale);

  applyStaticChromeTranslations(locale);

  if (els.accountSelect) {
    if (snap.accounts.length > 1) {
      els.accountSelect.classList.remove("hidden");
      els.accountSelect.innerHTML = snap.accounts
        .map(
          (a) =>
            `<option value="${escapeHtml(a.value)}" ${a.value === snap.activeAccount ? "selected" : ""}>${escapeHtml(
              getAccountDisplayLabel(a.value, locale)
            )}</option>`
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
  const activeAchData = achievementsByLocale[locale] || achievementsByLocale.en;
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

  if (els.conflictBanner) {
    if (snap.pendingConflict) {
      const localTs = snap.pendingConflict.localUpdatedAt
        ? fmtLocalTimestamp(snap.pendingConflict.localUpdatedAt)
        : t.unknownTime;
      const cloudTs = snap.pendingConflict.cloudUpdatedAt
        ? fmtLocalTimestamp(snap.pendingConflict.cloudUpdatedAt)
        : t.unknownTime;
      els.conflictBanner.classList.remove("hidden");
      els.conflictBanner.innerHTML = `
        <div>
          <strong>${escapeHtml(t.conflictTitle)}</strong> ${escapeHtml(t.conflictDesc(localTs, cloudTs))}
        </div>
        <div class="gi-conflict-actions">
          <button type="button" class="gi-btn gi-btn-sm gi-btn-primary" data-conflict-choice="cloud">${escapeHtml(t.conflictUseCloud)}</button>
          <button type="button" class="gi-btn gi-btn-sm" data-conflict-choice="local">${escapeHtml(t.conflictKeepLocal)}</button>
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
      textEl.textContent = t.syncSignedOut;
    } else if (snap.syncState === "syncing") {
      textEl.textContent = t.syncSyncing;
    } else if (snap.syncState === "dirty") {
      textEl.textContent = t.syncDirty;
    } else if (snap.syncState === "conflict") {
      textEl.textContent = t.syncConflict;
    } else if (snap.syncState === "error") {
      textEl.textContent = t.syncError(snap.syncError);
    } else {
      const ts = snap.cloudUpdatedAt ? fmtLocalTimestamp(snap.cloudUpdatedAt) : "";
      textEl.textContent = t.syncSynced(ts);
    }
  }
}

els.conflictBanner?.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-conflict-choice]");
  if (!btn) return;
  const choice = btn.dataset.conflictChoice;
  const t = getDict(store.getLocale());
  await store.resolveConflict(choice);
  showToast(choice === "cloud" ? t.toastLoadedCloud : t.toastPushedLocal);
});

els.accountSelect?.addEventListener("change", (e) => {
  store.setActiveAccount(e.target.value);
});

els.langSwitch?.addEventListener("click", async (e) => {
  const btn = e.target.closest(".seg-btn[data-lang]");
  if (!btn) return;
  const nextLang = btn.dataset.lang;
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

/* ---------- Tab Switching ---------- */

async function switchTab(tab) {
  activeTab = tab === "achievements" ? "achievements" : "wishes";
  document.querySelectorAll("[data-gi-tab]").forEach((btn) => {
    const isAct = btn.dataset.giTab === activeTab;
    btn.classList.toggle("active", isAct);
    btn.setAttribute("aria-selected", String(isAct));
  });
  els.viewWishes?.classList.toggle("hidden", activeTab !== "wishes");
  els.viewAchievements?.classList.toggle("hidden", activeTab !== "achievements");

  if (activeTab === "achievements") {
    achCtrl.render();
    try {
      await ensureAchievementsLoaded(store.getLocale());
      achCtrl.render();
      updateHeaderAndBadges(store.getSnapshot());
    } catch {
      const t = getDict(store.getLocale());
      els.viewAchievements.innerHTML = `<div class="gi-empty-callout"><p>${escapeHtml(t.failedAchievements)}</p></div>`;
    }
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

function openDataModal() {
  const snap = store.getSnapshot();
  const locale = snap.locale;
  const t = getDict(locale);
  const isMainAccount = snap.activeAccount === "main";
  const activeAccountLabel = getAccountDisplayLabel(snap.activeAccount, locale);
  let pendingParsed = null;

  openModal({
    title: t.dataModalTitle,
    bodyHtml: `
      <section class="gi-modal-section">
        <h3>${escapeHtml(t.secAccountServer)}</h3>
        <div class="gi-inline-row">
          <select id="gi-modal-account" class="gi-input gi-select-sm" aria-label="${escapeHtml(t.secAccountServer)}">
            ${snap.accounts
              .map(
                (a) =>
                  `<option value="${escapeHtml(a.value)}" ${a.value === snap.activeAccount ? "selected" : ""}>${escapeHtml(
                    getAccountDisplayLabel(a.value, locale)
                  )}</option>`
              )
              .join("")}
          </select>
          <button type="button" class="gi-btn gi-btn-sm" id="gi-add-account">${escapeHtml(t.btnAddAccount)}</button>
          <button type="button" class="gi-btn gi-btn-sm gi-btn-danger" id="gi-delete-account" ${
            isMainAccount ? `disabled title="${escapeHtml(t.mainCannotDelete)}"` : ""
          }>${escapeHtml(t.btnDeleteAccount)}</button>
        </div>
        <div class="gi-inline-row" style="margin-top:8px">
          <select id="gi-modal-server" class="gi-input gi-select-sm" aria-label="Server">
            ${SERVERS.map(
              (s) =>
                `<option value="${escapeHtml(s.value)}" ${s.value === snap.server ? "selected" : ""}>${escapeHtml(
                  t.servers[s.value] || s.label
                )}</option>`
            ).join("")}
          </select>
        </div>
      </section>

      <section class="gi-modal-section">
        <h3>${t.secImportJson}</h3>
        <p class="gi-muted-note">${escapeHtml(t.importJsonDesc)}</p>
        <div class="gi-inline-row" style="margin-top:10px">
          <input type="file" id="gi-json-file-input" accept=".json,application/json" class="gi-input" style="flex:1">
        </div>
        <div id="gi-json-preview" class="gi-import-preview hidden"></div>
        <div class="gi-modal-actions">
          <button type="button" class="gi-btn gi-btn-primary gi-btn-sm" id="gi-apply-json-import" disabled>${escapeHtml(t.btnApplyImport)}</button>
        </div>
      </section>

      <section class="gi-modal-section">
        <h3>${t.secExportJson}</h3>
        <p class="gi-muted-note">${escapeHtml(t.exportJsonDesc)}</p>
        <div style="margin-top:10px">
          <button type="button" class="gi-btn gi-btn-sm" id="gi-export-json">${escapeHtml(t.btnDownloadJson)}</button>
        </div>
      </section>

      <section class="gi-modal-section">
        <h3>${escapeHtml(t.secCloudSync)}</h3>
        <p class="gi-muted-note">${isSignedIn() ? t.cloudSignedInDesc : escapeHtml(t.cloudSignedOutDesc)}</p>
        <div class="gi-inline-row" style="margin-top:10px">
          <button type="button" class="gi-btn gi-btn-sm" id="gi-sync-push" ${!isSignedIn() ? "disabled" : ""}>${escapeHtml(t.btnPushCloud)}</button>
          <button type="button" class="gi-btn gi-btn-sm" id="gi-sync-pull" ${!isSignedIn() ? "disabled" : ""}>${escapeHtml(t.btnPullCloud)}</button>
          <button type="button" class="gi-btn gi-btn-sm gi-btn-danger" id="gi-clear-all" style="margin-left:auto">${escapeHtml(t.btnResetAll)}</button>
        </div>
      </section>
    `,
    onMount(modalEl) {
      modalEl.querySelector("#gi-modal-account")?.addEventListener("change", (e) => {
        store.setActiveAccount(e.target.value);
        openDataModal();
      });

      modalEl.querySelector("#gi-add-account")?.addEventListener("click", () => {
        const added = store.addAccount();
        showToast(t.toastAddedAccount(getAccountDisplayLabel(added, locale)));
        openDataModal();
      });

      modalEl.querySelector("#gi-delete-account")?.addEventListener("click", () => {
        if (isMainAccount) return;
        const confirmed = window.confirm(t.confirmDeleteAccount(activeAccountLabel));
        if (!confirmed) return;
        if (store.deleteAccount(snap.activeAccount)) {
          showToast(t.toastDeletedAccount(activeAccountLabel));
          openDataModal();
        }
      });

      modalEl.querySelector("#gi-modal-server")?.addEventListener("change", (e) => {
        store.setServer(e.target.value);
        showToast(t.toastServerSet(t.servers[e.target.value] || e.target.value));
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
          const accNames = s.accounts.map((a) => getAccountDisplayLabel(a.value, locale)).join(", ");
          previewEl.innerHTML = `
            <strong>${escapeHtml(t.previewValid(s.totalKeys))}</strong>
            <ul>
              <li>${escapeHtml(t.previewAccounts(accNames))}</li>
              <li>${t.previewWishes(NUMBER_FMT.format(s.totalWishes), s.perBanner)}</li>
              <li>${t.previewAch(NUMBER_FMT.format(s.totalAchievements))}</li>
              <li>${t.previewPass(s.passthroughCount)}</li>
            </ul>
          `;
          previewEl.classList.remove("hidden");
          applyBtn.disabled = false;
        } catch (err) {
          previewEl.innerHTML = `<strong style="color:var(--neg)">${escapeHtml(t.previewInvalid)}</strong> ${escapeHtml(err?.message || "Invalid JSON")}`;
          previewEl.classList.remove("hidden");
        }
      });

      applyBtn?.addEventListener("click", () => {
        if (!pendingParsed) return;
        store.replaceAllFromPaimonImport(pendingParsed.data);
        closeModal();
        showToast(
          t.toastImportedJson(
            NUMBER_FMT.format(pendingParsed.summary.totalWishes),
            NUMBER_FMT.format(pendingParsed.summary.totalAchievements)
          )
        );
      });

      modalEl.querySelector("#gi-export-json")?.addEventListener("click", () => {
        const json = store.exportPaimonJsonString();
        downloadTextFile("paimon-moe-local-data.json", json);
        showToast(t.toastDownloaded);
      });

      modalEl.querySelector("#gi-sync-push")?.addEventListener("click", async () => {
        const res = await store.pushToCloud();
        if (res.ok) showToast(t.toastSavedCloud);
        else showToast(res.error || t.toastPushFailed);
      });

      modalEl.querySelector("#gi-sync-pull")?.addEventListener("click", async () => {
        const res = await store.pullFromCloud({ force: true, overwriteLocal: true });
        if (res.ok) {
          closeModal();
          showToast(t.toastLoadedCloud);
        } else {
          showToast(res.error || t.toastPullFailed);
        }
      });

      modalEl.querySelector("#gi-clear-all")?.addEventListener("click", async () => {
        const confirmed = window.confirm(t.confirmResetAll);
        if (!confirmed) return;
        await store.clearLocalAndCloud({ clearCloud: isSignedIn() });
        closeModal();
        showToast(t.toastClearedAll);
      });
    },
  });
}

els.btnData?.addEventListener("click", openDataModal);

/* ---------- Store Subscription & Boot ---------- */

store.subscribe((snap) => {
  updateHeaderAndBadges(snap);
  if (activeTab === "wishes") {
    wishCtrl.render();
  } else {
    if (!achievementsByLocale[snap.locale]) {
      ensureAchievementsLoaded(snap.locale)
        .then(() => achCtrl.render())
        .catch(() => {});
    }
    achCtrl.render();
  }
});

async function boot() {
  const themeCtrl = initTheme(els.themeToggle, (_resolved, pref) => {
    setPreference("theme", pref);
  });
  initPwa();
  applyStaticChromeTranslations(store.getLocale());

  const [, catalog, banners] = await Promise.all([
    store.initLocal(),
    fetchJson("./data/catalog.json"),
    fetchJson("./data/banners.json"),
  ]);

  catalogData = catalog || { meta: {}, characters: {}, weapons: {} };
  bannersData = banners || {};

  updateHeaderAndBadges(store.getSnapshot());
  wishCtrl.render();

  initAuth({
    mountEl: els.authMount,
    bookmarksHref: "/bookmarks/",
    signInHint: getDict(store.getLocale()).signInHint,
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
  if (els.viewWishes) {
    els.viewWishes.innerHTML = `<div class="gi-empty-callout"><h3>Failed to initialize Genshin Tracker</h3><p>${escapeHtml(err?.message || "Check network and refresh.")}</p></div>`;
  }
});
