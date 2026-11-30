/**
 * Drag-and-Drop Multi-Format Travel CSV Import Modal
 * Supports Flighty CSV, eTicket Flights CSV, and eTicket Trains/Ferries CSV simultaneously.
 */

import { escapeHtml } from "../shared/utils.js";
import { mergeTrips, parseTravelCsv } from "./travel-importer.js";

let refTablesPromise = null;
async function loadReferenceTables() {
  if (!refTablesPromise) {
    refTablesPromise = Promise.all([
      fetch("./data/reference/airports.json").then((r) => r.json()),
      fetch("./data/reference/stations.json").then((r) => r.json()),
    ]).then(([airportsRef, stationsRef]) => ({ airportsRef, stationsRef }));
  }
  return refTablesPromise;
}

const FORMAT_LABELS = {
  flighty: "Flighty CSV",
  "eticket-air": "eTicket Flights CSV",
  "eticket-rail": "eTicket Rail & Ferry CSV",
};

export function createTravelImportModal(modalEl, { getExistingTrips, onSaveTrips, onClearTrips }) {
  let stagedFiles = []; // [{ name, text }]
  let includeExcluded = false;
  let previewResult = null; // { mergedTrips, added, merged, excludedCount, formats, unmatched, errors }

  const dropZoneEl = modalEl.querySelector("#import-dropzone");
  const fileInputEl = modalEl.querySelector("#import-file-input");
  const includeExcludedEl = modalEl.querySelector("#import-include-excluded");
  const previewEl = modalEl.querySelector("#import-preview");
  const saveBtn = modalEl.querySelector("#btn-import-save");
  const exportBtn = modalEl.querySelector("#btn-travel-export");
  const clearBtn = modalEl.querySelector("#btn-travel-clear");
  const statusEl = modalEl.querySelector("#import-status");

  async function recomputePreview() {
    statusEl.textContent = "";
    statusEl.classList.remove("is-error");

    if (!stagedFiles.length) {
      previewResult = null;
      previewEl.classList.add("hidden");
      previewEl.innerHTML = "";
      saveBtn.disabled = true;
      return;
    }

    const { airportsRef, stationsRef } = await loadReferenceTables();
    let incoming = [];
    let excludedCount = 0;
    let intraBatchMerged = 0;
    const formats = [];
    const unmatched = new Set();
    const errors = [];

    for (const f of stagedFiles) {
      const res = parseTravelCsv(f.text, { airportsRef, stationsRef, includeExcluded });
      if (res.error) {
        errors.push(`${f.name}: ${res.error}`);
        continue;
      }
      formats.push({ name: f.name, format: res.format, count: res.trips.length });
      excludedCount += res.excludedCount;
      for (const u of res.unmatchedPlaces) unmatched.add(u);
      // Merge across multiple dropped files before merging into existing store
      const batchMerge = mergeTrips(incoming, res.trips);
      incoming = batchMerge.trips;
      intraBatchMerged += batchMerge.merged;
    }

    const existing = getExistingTrips() || [];
    const { trips: mergedTrips, added, merged: storeMerged } = mergeTrips(existing, incoming);
    const merged = intraBatchMerged + storeMerged;
    const modeCounts = { flight: 0, rail: 0, commuter: 0, ferry: 0 };
    for (const t of incoming) {
      if (modeCounts[t.mode] !== undefined) modeCounts[t.mode] += 1;
    }

    previewResult = {
      mergedTrips,
      incomingCount: incoming.length,
      added,
      merged,
      excludedCount,
      formats,
      unmatched: [...unmatched],
      errors,
      modeCounts,
    };

    const fileBadges = formats
      .map(
        (item) =>
          `<div class="import-file-row"><strong>${escapeHtml(item.name)}</strong><span class="cat-pill">${escapeHtml(FORMAT_LABELS[item.format] || item.format)} · ${item.count}</span></div>`
      )
      .join("");

    const modeSummary = [
      modeCounts.flight ? `${modeCounts.flight} flights` : "",
      modeCounts.rail ? `${modeCounts.rail} HSR/rail` : "",
      modeCounts.commuter ? `${modeCounts.commuter} commuter` : "",
      modeCounts.ferry ? `${modeCounts.ferry} ferries` : "",
    ]
      .filter(Boolean)
      .join(" · ");

    previewEl.innerHTML = `
      <div class="import-file-list">${fileBadges}</div>
      <div class="import-stats-row">
        <span><strong>${added}</strong> new</span>
        <span><strong>${merged}</strong> merged duplicates</span>
        ${excludedCount ? `<span><strong>${excludedCount}</strong> canceled/refunded skipped</span>` : ""}
      </div>
      ${modeSummary ? `<div class="import-mode-summary">${escapeHtml(modeSummary)}</div>` : ""}
      ${
        unmatched.size
          ? `<div class="import-warn">Unmatched coordinates (${unmatched.size}): ${escapeHtml([...unmatched].slice(0, 8).join(", "))}${unmatched.size > 8 ? "…" : ""} (saved in logbook without map pin)</div>`
          : ""
      }
      ${
        errors.length
          ? `<div class="import-err">${errors.map((e) => escapeHtml(e)).join("<br>")}</div>`
          : ""
      }
    `;
    previewEl.classList.remove("hidden");
    saveBtn.disabled = incoming.length === 0;
  }

  async function addFiles(fileList) {
    const arr = [...(fileList || [])].filter((f) => f && /\.csv$/i.test(f.name));
    if (!arr.length) {
      statusEl.textContent = "Please select one or more .csv files.";
      statusEl.classList.add("is-error");
      return;
    }
    for (const file of arr) {
      const text = await file.text();
      stagedFiles.push({ name: file.name, text });
    }
    await recomputePreview();
  }

  function open() {
    stagedFiles = [];
    previewResult = null;
    includeExcluded = false;
    includeExcludedEl.checked = false;
    fileInputEl.value = "";
    previewEl.classList.add("hidden");
    previewEl.innerHTML = "";
    statusEl.textContent = "";
    statusEl.classList.remove("is-error");
    saveBtn.disabled = true;

    const existingCount = (getExistingTrips() || []).length;
    exportBtn.disabled = existingCount === 0;
    clearBtn.disabled = existingCount === 0;

    modalEl.classList.remove("hidden");
  }

  function close() {
    modalEl.classList.add("hidden");
  }

  modalEl.addEventListener("click", (e) => {
    if (e.target === modalEl || e.target.closest("[data-close-modal]")) {
      close();
    }
  });

  dropZoneEl.addEventListener("click", () => fileInputEl.click());
  dropZoneEl.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropZoneEl.classList.add("is-dragover");
  });
  dropZoneEl.addEventListener("dragleave", () => dropZoneEl.classList.remove("is-dragover"));
  dropZoneEl.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZoneEl.classList.remove("is-dragover");
    addFiles(e.dataTransfer?.files);
  });

  fileInputEl.addEventListener("change", () => {
    if (fileInputEl.files?.length) addFiles(fileInputEl.files);
  });

  includeExcludedEl.addEventListener("change", () => {
    includeExcluded = includeExcludedEl.checked;
    recomputePreview();
  });

  saveBtn.addEventListener("click", async () => {
    if (!previewResult) return;
    saveBtn.disabled = true;
    statusEl.textContent = "Saving sanitized trips to your private account…";
    statusEl.classList.remove("is-error");
    try {
      await onSaveTrips(previewResult.mergedTrips);
      close();
    } catch (err) {
      statusEl.textContent = err?.message || "Could not save travel log.";
      statusEl.classList.add("is-error");
      saveBtn.disabled = false;
    }
  });

  exportBtn.addEventListener("click", () => {
    const existing = getExistingTrips() || [];
    if (!existing.length) return;
    const blob = new Blob([JSON.stringify({ schema_version: 1, trips: existing }, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `colintan-travel-log-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  clearBtn.addEventListener("click", async () => {
    if (!confirm("Delete all saved travel history from your account?")) return;
    clearBtn.disabled = true;
    statusEl.textContent = "Clearing travel data…";
    try {
      await onClearTrips();
      close();
    } catch (err) {
      statusEl.textContent = err?.message || "Failed to clear travel data.";
      statusEl.classList.add("is-error");
      clearBtn.disabled = false;
    }
  });

  return { open, close };
}
