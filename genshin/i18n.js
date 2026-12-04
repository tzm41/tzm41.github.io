/**
 * In-game content language helpers (EN / Simplified Chinese) for Genshin Tracker.
 * Applies strictly to character names, weapon names, and achievement datasets;
 * website UI chrome remains in English.
 */

export function normalizeLocale(val) {
  if (typeof val === "string" && val.toLowerCase().startsWith("zh")) return "zh";
  return "en";
}

export function getItemDisplayName(item, fallbackId, locale) {
  if (!item) return fallbackId || "Unknown";
  if (normalizeLocale(locale) === "zh" && item.name_zh) return item.name_zh;
  return item.name || fallbackId || "Unknown";
}
