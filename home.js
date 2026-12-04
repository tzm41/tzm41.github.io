/**
 * Homepage Controller (/index.html)
 * External ES module under strict CSP — zero cold-load Worker/GIS calls when signed out.
 */

import { syncThemeColorMeta } from "./shared/utils.js";
import { bindBookmarkCountBadge } from "./shared/bookmarks.js";
import { getUser, initAuth, setPreference } from "./shared/auth.js";
import { initPwa } from "./shared/pwa.js";

const switcher = document.getElementById("theme-switcher");
const countEl = document.getElementById("home-bookmarks-count");
const media = window.matchMedia?.("(prefers-color-scheme: dark)");

function resolveHomeTheme(pref) {
  if (pref === "light" || pref === "dark") return pref;
  return media && media.matches ? "dark" : "light";
}

function applyHomeTheme(pref, { persist = false } = {}) {
  const valid = ["system", "light", "dark"].includes(pref) ? pref : "system";
  if (persist) {
    try {
      localStorage.setItem("briefing-theme", valid);
    } catch {
      // Ignore storage errors
    }
  }
  const resolved = resolveHomeTheme(valid);
  document.documentElement.setAttribute("data-theme", resolved);
  syncThemeColorMeta(resolved);
  if (switcher) {
    switcher.querySelectorAll(".seg-btn").forEach((btn) => {
      const active = btn.dataset.themePref === valid;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
  }
}

applyHomeTheme(localStorage.getItem("briefing-theme") || "system");

switcher?.addEventListener("click", (e) => {
  const btn = e.target.closest(".seg-btn");
  if (!btn) return;
  const next = btn.dataset.themePref || "system";
  applyHomeTheme(next, { persist: true });
  setPreference("theme", next);
});

media?.addEventListener?.("change", () => {
  if ((localStorage.getItem("briefing-theme") || "system") === "system") {
    applyHomeTheme("system");
  }
});

bindBookmarkCountBadge(countEl, { format: (n) => String(n) });
initPwa();

const familyTreeLink = document.getElementById("family-tree-link");
const genshinLink = document.getElementById("genshin-link");

function syncFamilyLinks(user) {
  const showFamily = Boolean(user?.family);
  familyTreeLink?.classList.toggle("hidden", !showFamily);
  genshinLink?.classList.toggle("hidden", !showFamily);
}

initAuth({
  mountEl: document.getElementById("auth-mount"),
  bookmarksHref: "/bookmarks/",
  onAuthChange(user) {
    syncFamilyLinks(user);
  },
  onPreferencesApplied(prefs) {
    if (prefs?.theme && ["system", "light", "dark"].includes(prefs.theme)) {
      applyHomeTheme(prefs.theme, { persist: true });
    }
  },
});

syncFamilyLinks(getUser());
