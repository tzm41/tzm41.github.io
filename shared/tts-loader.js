/**
 * Lightweight lazy-loading facade for Device-Native TTS (`./tts.js`).
 *
 * Because Listen buttons are opt-in (`show_listen = false` by default), this
 * shim avoids downloading and parsing the 38 KB TTS engine + EN/ZH normalizer
 * until Listen buttons are enabled or a user clicks a Listen trigger.
 */

import { escapeHtml } from "./utils.js";

const SPEAKER_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;

let ttsMod = null;
let ttsModPromise = null;
let initRequested = false;
let enabledState = false;
let pendingActionSeq = 0;

function isTtsSupportedSync() {
  return (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof window.SpeechSynthesisUtterance === "function"
  );
}

function loadTtsModule() {
  if (ttsMod) return Promise.resolve(ttsMod);
  if (!ttsModPromise) {
    ttsModPromise = import("./tts.js").then((mod) => {
      ttsMod = mod;
      if (initRequested) mod.initTts();
      mod.setTtsEnabled(enabledState);
      return mod;
    });
  }
  return ttsModPromise;
}

function cleanPlainTitle(raw) {
  return String(raw || "")
    .replace(/\*\*/g, "")
    .replace(/\*/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function initTts() {
  initRequested = true;
  if (typeof document !== "undefined" && isTtsSupportedSync()) {
    document.documentElement.classList.add("tts-supported");
  }
  if (ttsMod) ttsMod.initTts();
}

export function setTtsEnabled(enabled) {
  enabledState = Boolean(enabled);
  if (typeof document !== "undefined") {
    document.documentElement.classList.toggle("tts-enabled", enabledState);
  }
  if (ttsMod) {
    ttsMod.setTtsEnabled(enabledState);
  } else if (enabledState && isTtsSupportedSync()) {
    loadTtsModule().catch(() => {});
  }
}

export const tts = {
  getState() {
    return ttsMod
      ? ttsMod.tts.getState()
      : {
          status: "idle",
          rate: 1,
          sectionId: null,
          queueIndex: -1,
          queueLength: 0,
          chunkIndex: 0,
          chunkCount: 0,
          currentId: null,
          autoAdvanced: false,
          currentItem: null,
        };
  },
  syncUi() {
    if (ttsMod) ttsMod.syncTtsUi?.();
  },
  stop() {
    pendingActionSeq += 1;
    if (ttsMod) ttsMod.tts.stop();
  },
  pause() {
    pendingActionSeq += 1;
    if (ttsMod) ttsMod.tts.pause();
  },
  resume() {
    pendingActionSeq += 1;
    if (ttsMod) ttsMod.tts.resume();
  },
  toggleItem(item) {
    const seq = ++pendingActionSeq;
    if (ttsMod) return ttsMod.tts.toggleItem(materializeEntry(ttsMod, item));
    return loadTtsModule().then((mod) => {
      if (seq !== pendingActionSeq) return false;
      return mod.tts.toggleItem(materializeEntry(mod, item));
    });
  },
  toggleSection(secId, items) {
    const seq = ++pendingActionSeq;
    if (ttsMod) {
      return ttsMod.tts.toggleSection(secId, (items || []).map((it) => materializeEntry(ttsMod, it)));
    }
    return loadTtsModule().then((mod) => {
      if (seq !== pendingActionSeq) return false;
      return mod.tts.toggleSection(secId, (items || []).map((it) => materializeEntry(mod, it)));
    });
  },
};

function hasSpeakableContent(item) {
  if (typeof item === "string") return Boolean(item.trim());
  if (!item || typeof item !== "object") return false;
  return Boolean(
    item.reader_text ||
      item.headline ||
      item.summary ||
      item.why_it_matters ||
      item.takeaway ||
      item.text ||
      item.fact ||
      item.narrative ||
      (Array.isArray(item.points) && item.points.length) ||
      (Array.isArray(item.items) && item.items.length)
  );
}

function materializeEntry(mod, entry) {
  if (!entry) return null;
  if (entry._raw) {
    const built = mod.buildReaderText(entry._raw[0], entry._raw[1]);
    return {
      id: entry.id,
      title: built.title || entry.title,
      text: built.text,
      lang: built.lang || entry.lang || "en-US",
      sectionId: entry.sectionId || null,
    };
  }
  return entry;
}

export function buildReaderText(item, opts = {}) {
  if (ttsMod) return ttsMod.buildReaderText(item, opts);
  if (!hasSpeakableContent(item)) return { text: "", title: "", lang: opts?.lang || "en-US" };
  let rawTitle = "";
  if (typeof item === "string") {
    rawTitle = item.slice(0, 72);
  } else {
    const firstPt = Array.isArray(item.points) && item.points.length
      ? typeof item.points[0] === "string"
        ? item.points[0]
        : item.points[0]?.text || ""
      : "";
    rawTitle =
      item.headline ||
      item.title ||
      item.place ||
      (opts?.bulletStyle === "bullets" && firstPt ? firstPt : item.text || firstPt) ||
      opts?.title ||
      "";
  }
  const title = cleanPlainTitle(rawTitle);
  return {
    text: "__lazy__",
    title,
    lang: opts?.lang || "en-US",
    _raw: [item, opts],
  };
}

export function createTtsRegistry() {
  const itemsById = new Map();
  const sectionIds = new Map();

  return {
    clear() {
      itemsById.clear();
      sectionIds.clear();
    },
    clearSection(secId) {
      const ids = sectionIds.get(secId);
      if (ids) {
        for (const id of ids) itemsById.delete(id);
        sectionIds.delete(secId);
      }
    },
    register(secId, id, payload) {
      if (!id || !payload) return null;
      const key = String(id);
      const text = String(payload.text || "").trim();
      if (!text) return null;
      const entry = {
        id: key,
        title: String(payload.title || "").trim(),
        text,
        lang: payload.lang || "en-US",
        sectionId: secId || null,
        _raw: payload._raw || null,
      };
      itemsById.set(key, entry);
      if (secId) {
        let list = sectionIds.get(secId);
        if (!list) {
          list = [];
          sectionIds.set(secId, list);
        }
        if (!list.includes(key)) list.push(key);
      }
      return entry;
    },
    get(id) {
      return itemsById.get(String(id || "")) || null;
    },
    getSectionQueue(secId) {
      const ids = sectionIds.get(secId) || [];
      return ids.map((id) => itemsById.get(id)).filter(Boolean);
    },
  };
}

export function renderTtsCardButton(id, { title = "", variant = "card" } = {}) {
  if (!id) return "";
  const safeId = escapeHtml(id);
  const cleanTitle = cleanPlainTitle(title) || "story";
  const safeTitle = escapeHtml(cleanTitle);

  if (variant === "inline") {
    return `<button type="button" class="tts-btn tts-inline-btn" data-tts-id="${safeId}" data-tts-title="${safeTitle}" aria-label="Listen to ${safeTitle}" aria-pressed="false" title="Listen"><span class="tts-icon" aria-hidden="true">${SPEAKER_SVG}</span></button>`;
  }

  return `<button type="button" class="tts-btn tts-card-btn" data-tts-id="${safeId}" data-tts-title="${safeTitle}" aria-label="Listen to ${safeTitle}" aria-pressed="false" title="Listen"><span class="tts-icon" aria-hidden="true">${SPEAKER_SVG}</span><span class="tts-btn-label">Listen</span></button>`;
}

export function bindTtsTriggers(root, { resolveItem, resolveSection, onBeforePlaySection } = {}) {
  if (!root || typeof root.addEventListener !== "function") return () => {};

  const handler = (e) => {
    const btn = e.target?.closest?.(".tts-btn[data-tts-id], .tts-btn[data-tts-section]");
    if (!btn || !root.contains(btn)) return;
    e.preventDefault();
    e.stopPropagation();

    const secId = btn.dataset.ttsSection;
    if (secId) {
      if (typeof onBeforePlaySection === "function") {
        onBeforePlaySection(secId, btn);
      }
      const items = typeof resolveSection === "function" ? resolveSection(secId, btn) : [];
      if (Array.isArray(items) && items.length) {
        tts.toggleSection(secId, items);
      } else if (tts.getState().sectionId === secId) {
        tts.stop();
      }
      return;
    }

    const id = btn.dataset.ttsId;
    if (id) {
      const item = typeof resolveItem === "function" ? resolveItem(id, btn) : null;
      if (item) {
        tts.toggleItem(item);
      }
    }
  };

  root.addEventListener("click", handler);
  return () => root.removeEventListener("click", handler);
}
