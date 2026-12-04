/**
 * Wish Counter View, Banner History Drawer, Manual Entry & Live HoYoverse Auto-Importer
 * - Localized EN / Simplified Chinese UI & character/weapon names
 * - Uses compressed WebP portraits mirrored under ./img/characters/ and ./img/weapons/
 * - Live URL auto-import proxies strictly through authenticated `/user/genshin/gacha-proxy`
 */

import { escapeHtml } from "../shared/utils.js";
import { showToast } from "../shared/ui.js";
import { authorizedFetch, isSignedIn } from "../shared/auth.js";
import {
  BANNER_BY_CODE,
  BANNER_BY_ID,
  BANNER_LIST,
  SERVER_BY_VALUE,
  formatGameTimeNow,
  lookupCatalogItem,
  mergeWishPulls,
  parseGameTimeMs,
  parsePclocalText,
  recalculateBannerData,
  resolveItemIdByName,
} from "./store.js";
import { getDict, getItemDisplayName } from "./i18n.js";

const NUMBER_FMT = new Intl.NumberFormat();

const POWERSHELL_GLOBAL = `Set-ExecutionPolicy Bypass -Scope Process -Force; [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor 3072; iex "&{$((New-Object System.Net.WebClient).DownloadString('https://gist.github.com/MadeBaruna/1d75c1d37d19eca71591ec8a31178235/raw/getlink.ps1'))} global"`;
const POWERSHELL_CHINA = `Set-ExecutionPolicy Bypass -Scope Process -Force; [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor 3072; iex "&{$((New-Object System.Net.WebClient).DownloadString('https://gist.github.com/MadeBaruna/1d75c1d37d19eca71591ec8a31178235/raw/getlink.ps1'))} china"`;

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const id = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(id);
          reject(new DOMException("Aborted", "AbortError"));
        },
        { once: true }
      );
    }
  });
}

function getItemIconHtml(pull, catalog, locale, size = 32) {
  const item = lookupCatalogItem(pull, catalog);
  const name = getItemDisplayName(item, pull.id, locale);
  const rarity = item?.rarity || 3;
  const folder = pull.type === "character" ? "characters" : "weapons";
  if (item?.hasIcon) {
    const src = `./img/${folder}/${encodeURIComponent(item.id)}.webp`;
    return `<img class="gi-item-icon r${rarity}" src="${src}" alt="${escapeHtml(name)}" width="${size}" height="${size}" loading="lazy" decoding="async">`;
  }
  const initial = escapeHtml((name[0] || "?").toUpperCase());
  return `<span class="gi-item-icon gi-item-fallback r${rarity}" aria-hidden="true">${initial}</span>`;
}

function pityToneClass(pity, hardPity = 90) {
  const soft = hardPity === 80 ? 63 : 74;
  if (pity <= Math.round(hardPity * 0.45)) return "is-early";
  if (pity < soft) return "is-mid";
  return "is-late";
}

function rateLabelBadge(rate, t) {
  if (rate === 1) return `<span class="gi-rate-pill is-win" title="${escapeHtml(t.rateWin)}">${escapeHtml(t.rateWin)}</span>`;
  if (rate === 0) return `<span class="gi-rate-pill is-lose" title="${escapeHtml(t.rateLose)}">${escapeHtml(t.rateLose)}</span>`;
  if (rate === 2) return `<span class="gi-rate-pill is-guar" title="${escapeHtml(t.rateGuar)}">${escapeHtml(t.rateGuar)}</span>`;
  return "";
}

function computeAggregateStats(store, catalog) {
  let totalWishes = 0;
  let total5 = 0;
  let total5PitySum = 0;
  let total4 = 0;
  let wins50 = 0;
  let losses50 = 0;
  const monthlyMap = new Map();

  for (const cfg of BANNER_LIST) {
    const bd = store.getBannerData(cfg.id);
    const pulls = Array.isArray(bd.pulls) ? bd.pulls : [];
    totalWishes += pulls.length || Number(bd.total) || 0;

    for (const p of pulls) {
      const item = lookupCatalogItem(p, catalog);
      const rarity = item?.rarity || 3;
      if (rarity === 5) {
        total5++;
        if (Number(p.pity) > 0) total5PitySum += Number(p.pity);
      } else if (rarity === 4) {
        total4++;
      }

      const ym = typeof p.time === "string" && p.time.length >= 7 ? p.time.slice(0, 7) : "";
      if (/^\d{4}-\d{2}$/.test(ym)) {
        const slot = monthlyMap.get(ym) || { ym, total: 0, fiveStar: 0, fourStar: 0 };
        slot.total++;
        if (rarity === 5) slot.fiveStar++;
        else if (rarity === 4) slot.fourStar++;
        monthlyMap.set(ym, slot);
      }
    }

    if (cfg.id === "character-event" && bd.rateoff?.legendary) {
      wins50 += Number(bd.rateoff.legendary.win) || 0;
      losses50 += Number(bd.rateoff.legendary.lose) || 0;
    }
  }

  const avg5Pity = total5 > 0 ? (total5PitySum / total5).toFixed(1) : "—";
  const fiftyTotal = wins50 + losses50;
  const fiftyWinPct = fiftyTotal > 0 ? `${Math.round((wins50 / fiftyTotal) * 100)}%` : "—";
  const monthly = [...monthlyMap.values()].sort((a, b) => a.ym.localeCompare(b.ym)).slice(-18);

  return {
    totalWishes,
    totalPrimos: totalWishes * 160,
    total5,
    total4,
    avg5Pity,
    wins50,
    losses50,
    fiftyWinPct,
    monthly,
  };
}

export function createWishController({ container, store, getCatalog, getBanners, openModal, closeModal }) {
  let activeDetailBanner = null;
  let detailFilterRarity = { 5: true, 4: true, 3: false };
  let detailSearch = "";

  function getLocaleAndDict() {
    const locale = store.getLocale();
    return { locale, t: getDict(locale) };
  }

  function render() {
    const { locale, t } = getLocaleAndDict();
    const catalog = getCatalog();
    const snap = store.getSnapshot();
    const stats = computeAggregateStats(store, catalog);
    const serverLabel = t.servers[snap.server] || snap.server;

    const kpiHtml = `
      <section class="gi-kpi-strip" aria-label="${escapeHtml(t.tabWishes)}">
        <div class="gi-kpi-card">
          <div class="gi-kpi-label">${escapeHtml(t.kpiLifetime)}</div>
          <div class="gi-kpi-val">${NUMBER_FMT.format(stats.totalWishes)}</div>
          <div class="gi-kpi-sub">
            <img src="./img/primogem.webp" alt="" width="14" height="14" class="gi-inline-icon">
            ${escapeHtml(t.kpiPrimos(NUMBER_FMT.format(stats.totalPrimos)))}
          </div>
        </div>
        <div class="gi-kpi-card">
          <div class="gi-kpi-label">${escapeHtml(t.kpi5Star)}</div>
          <div class="gi-kpi-val is-r5">${NUMBER_FMT.format(stats.total5)}</div>
          <div class="gi-kpi-sub">${escapeHtml(t.kpiAvgAnd4(stats.avg5Pity, NUMBER_FMT.format(stats.total4)))}</div>
        </div>
        <div class="gi-kpi-card">
          <div class="gi-kpi-label">${escapeHtml(t.kpi5050)}</div>
          <div class="gi-kpi-val">${escapeHtml(stats.fiftyWinPct)}</div>
          <div class="gi-kpi-sub">${escapeHtml(t.kpiWinLose(stats.wins50, stats.losses50))}</div>
        </div>
        <div class="gi-kpi-card gi-kpi-actions">
          <div class="gi-kpi-label">${escapeHtml(t.kpiImportTitle)}</div>
          <div class="gi-kpi-btn-row">
            <button type="button" class="gi-btn gi-btn-primary" data-wish-action="open-auto-import">${escapeHtml(t.btnAutoImport)}</button>
            <button type="button" class="gi-btn" data-wish-action="open-manual-add">${escapeHtml(t.btnAddPull)}</button>
          </div>
          <div class="gi-kpi-sub">${escapeHtml(t.serverSub(snap.wishUid, serverLabel))}</div>
        </div>
      </section>
    `;

    const cardsHtml = BANNER_LIST.map((cfg) =>
      renderBannerCard(cfg, store.getBannerData(cfg.id), catalog, locale, t)
    ).join("");

    const detailHtml = activeDetailBanner
      ? renderBannerDetailPanel(activeDetailBanner, store.getBannerData(activeDetailBanner), catalog, locale, t)
      : "";

    const monthlyHtml = stats.monthly.length > 0 ? renderMonthlyChart(stats.monthly, t) : "";

    const emptyNotice =
      stats.totalWishes === 0
        ? `<div class="gi-empty-callout">
             <h3>${escapeHtml(t.noWishesTitle)}</h3>
             <p>${t.noWishesBody}</p>
           </div>`
        : "";

    container.innerHTML = `
      ${kpiHtml}
      ${emptyNotice}
      <section class="gi-banner-grid" aria-label="${escapeHtml(t.tabWishes)}">
        ${cardsHtml}
      </section>
      ${detailHtml}
      ${monthlyHtml}
    `;
  }

  function renderBannerCard(cfg, bd, catalog, locale, t) {
    const pulls = Array.isArray(bd.pulls) ? bd.pulls : [];
    const total = pulls.length || Number(bd.total) || 0;
    const pity5 = Number(bd.legendary) || 0;
    const pity4 = Number(bd.rare) || 0;
    const pct5 = Math.min(100, Math.round((pity5 / cfg.hardPity) * 100));
    const inSoftPity = pity5 >= cfg.softPity;
    const isGuar5 = Boolean(bd.guaranteed?.legendary);
    const isSelected = activeDetailBanner === cfg.id;
    const bannerTitle = t.banners[cfg.id] || cfg.name;

    const fiveStars = [];
    for (let i = pulls.length - 1; i >= 0; i--) {
      const p = pulls[i];
      const item = lookupCatalogItem(p, catalog);
      if ((item?.rarity || 3) === 5) {
        fiveStars.push({ pull: p, item });
      }
    }

    const avg5 =
      fiveStars.length > 0
        ? (fiveStars.reduce((s, e) => s + (Number(e.pull.pity) || 0), 0) / fiveStars.length).toFixed(1)
        : "—";

    const recent5Html =
      fiveStars.length > 0
        ? `<div class="gi-recent-5-list">
            ${fiveStars
              .slice(0, 10)
              .map(({ pull, item }) => {
                const name = getItemDisplayName(item, pull.id, locale);
                const pity = Number(pull.pity) || "?";
                const tone = pityToneClass(Number(pull.pity) || 0, cfg.hardPity);
                const rateDot =
                  pull.rate === 1
                    ? `<span class="gi-dot is-win" title="${escapeHtml(t.rateWin)}"></span>`
                    : pull.rate === 0
                    ? `<span class="gi-dot is-lose" title="${escapeHtml(t.rateLose)}"></span>`
                    : pull.rate === 2
                    ? `<span class="gi-dot is-guar" title="${escapeHtml(t.rateGuar)}"></span>`
                    : "";
                return `<span class="gi-pull-chip ${tone}" title="${escapeHtml(name)} · ${escapeHtml(t.thPity)} ${pity} · ${escapeHtml(pull.time || "")}">
                  ${getItemIconHtml(pull, catalog, locale, 24)}
                  <span class="gi-pull-chip-name">${escapeHtml(name)}</span>
                  <span class="gi-pull-chip-pity">${pity}</span>
                  ${rateDot}
                </span>`;
              })
              .join("")}
            ${fiveStars.length > 10 ? `<span class="gi-more-chip">${escapeHtml(t.moreCount(fiveStars.length - 10))}</span>` : ""}
          </div>`
        : `<p class="gi-muted-note">${escapeHtml(t.no5OnBanner)}</p>`;

    const rateSummary =
      cfg.withRate && bd.rateoff?.legendary && (bd.rateoff.legendary.win || bd.rateoff.legendary.lose)
        ? `<span class="gi-meta-pill">50/50: ${bd.rateoff.legendary.win}W–${bd.rateoff.legendary.lose}L</span>`
        : "";

    return `
      <article class="gi-banner-card ${isSelected ? "is-selected" : ""}" data-banner-card="${cfg.id}">
        <header class="gi-banner-head">
          <div>
            <h3>${escapeHtml(bannerTitle)}</h3>
            <div class="gi-banner-meta">
              <span>${NUMBER_FMT.format(total)} ${escapeHtml(t.wishUnit(total))}</span>
              <span>&middot;</span>
              <span>${NUMBER_FMT.format(total * 160)} ${escapeHtml(t.primosShort)}</span>
              ${rateSummary}
            </div>
          </div>
          ${isGuar5 ? `<span class="gi-guar-badge">${escapeHtml(t.guaranteed5)}</span>` : ""}
        </header>

        <div class="gi-pity-block">
          <div class="gi-pity-row">
            <span class="gi-pity-label">${escapeHtml(t.pity5Label)} ${inSoftPity ? `<em class="gi-soft-tag">${escapeHtml(t.softPity)}</em>` : ""}</span>
            <span class="gi-pity-num is-r5">${pity5} <span class="gi-pity-cap">/ ${cfg.hardPity}</span></span>
          </div>
          <div class="gi-progress-track">
            <div class="gi-progress-fill is-r5 ${inSoftPity ? "is-soft" : ""}" style="width:${pct5}%"></div>
          </div>
          <div class="gi-pity-subrow">
            <span>${escapeHtml(t.pity4Label)} <strong class="is-r4">${pity4}</strong> / 10</span>
            <span>${escapeHtml(t.avg5Label)} <strong>${escapeHtml(avg5)}</strong></span>
          </div>
        </div>

        <div class="gi-recent-5-wrap">
          <div class="gi-sub-label">${escapeHtml(t.recent5Label(fiveStars.length))}</div>
          ${recent5Html}
        </div>

        <footer class="gi-banner-foot">
          <button type="button" class="gi-btn gi-btn-sm" data-wish-action="toggle-detail" data-banner="${cfg.id}">
            ${isSelected ? escapeHtml(t.btnHideHistory) : escapeHtml(t.btnHistory(NUMBER_FMT.format(pulls.length)))}
          </button>
          <button type="button" class="gi-btn gi-btn-sm" data-wish-action="open-manual-add" data-banner="${cfg.id}">
            ${escapeHtml(t.btnAddPull)}
          </button>
        </footer>
      </article>
    `;
  }

  function renderBannerDetailPanel(bannerId, bd, catalog, locale, t) {
    const cfg = BANNER_BY_ID[bannerId];
    if (!cfg) return "";
    const bannerTitle = t.banners[cfg.id] || cfg.name;
    const pulls = Array.isArray(bd.pulls) ? bd.pulls : [];
    const query = detailSearch.trim().toLowerCase();

    const rows = [];
    for (let i = pulls.length - 1; i >= 0; i--) {
      const p = pulls[i];
      const item = lookupCatalogItem(p, catalog);
      const rarity = item?.rarity || 3;
      if (!detailFilterRarity[rarity]) continue;
      const name = getItemDisplayName(item, p.id, locale);
      const matchHay = `${name} ${item?.name || ""} ${item?.name_zh || ""} ${p.time || ""}`.toLowerCase();
      if (query && !matchHay.includes(query)) continue;
      rows.push({ idx: i, rollNum: i + 1, pull: p, item, rarity, name });
    }

    const MAX_RENDER = 250;
    const shown = rows.slice(0, MAX_RENDER);

    return `
      <section class="gi-detail-panel" aria-label="${escapeHtml(t.historyTitle(bannerTitle))}">
        <header class="gi-detail-head">
          <div>
            <h3>${escapeHtml(t.historyTitle(bannerTitle))}</h3>
            <p class="gi-muted-note">${escapeHtml(t.historyCount(shown.length, rows.length, pulls.length))}</p>
          </div>
          <div class="gi-detail-controls">
            <input type="search" class="gi-input gi-input-sm" id="wish-detail-search" placeholder="${escapeHtml(t.filterNamePlaceholder)}" value="${escapeHtml(detailSearch)}">
            <div class="gi-rarity-toggles" role="group" aria-label="${escapeHtml(t.thRarity)}">
              ${[5, 4, 3]
                .map(
                  (r) => `<button type="button" class="gi-pill-toggle r${r} ${detailFilterRarity[r] ? "active" : ""}" data-wish-action="toggle-rarity" data-rarity="${r}">${r}★</button>`
                )
                .join("")}
            </div>
            <button type="button" class="gi-btn gi-btn-sm" data-wish-action="close-detail">${escapeHtml(t.btnClose)}</button>
          </div>
        </header>

        ${
          shown.length === 0
            ? `<p class="gi-muted-note gi-pad-sm">${escapeHtml(t.noMatchingPulls)}</p>`
            : `<div class="gi-table-wrap">
                <table class="gi-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>${escapeHtml(t.thItem)}</th>
                      <th>${escapeHtml(t.thRarity)}</th>
                      <th>${escapeHtml(t.thPity)}</th>
                      ${cfg.withRate ? `<th>${escapeHtml(t.thRate)}</th>` : ""}
                      <th>${escapeHtml(t.thTime)}</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${shown
                      .map(
                        ({ idx, rollNum, pull, rarity, name }) => `
                      <tr class="is-row-r${rarity}">
                        <td class="gi-mono">${rollNum}</td>
                        <td>
                          <div class="gi-table-item">
                            ${getItemIconHtml(pull, catalog, locale, 28)}
                            <span>${escapeHtml(name)}</span>
                            ${pull.manualInput ? `<span class="gi-tiny-tag">${escapeHtml(t.tagManual)}</span>` : ""}
                          </div>
                        </td>
                        <td class="gi-mono is-r${rarity}">${rarity}★</td>
                        <td class="gi-mono">
                          <span class="gi-pity-badge ${rarity === 5 ? pityToneClass(Number(pull.pity) || 0, cfg.hardPity) : ""}">
                            ${Number(pull.pity) || 1}
                          </span>
                        </td>
                        ${cfg.withRate ? `<td>${rarity >= 4 ? rateLabelBadge(pull.rate, t) : ""}</td>` : ""}
                        <td class="gi-mono gi-time-cell">${escapeHtml(pull.time || "—")}</td>
                        <td class="gi-row-actions">
                          <button type="button" class="gi-icon-del" title="${escapeHtml(t.removePullTitle)}" aria-label="${escapeHtml(t.removePullTitle)} ${escapeHtml(name)}" data-wish-action="delete-pull" data-banner="${cfg.id}" data-index="${idx}">&times;</button>
                        </td>
                      </tr>`
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>`
        }
      </section>
    `;
  }

  function renderMonthlyChart(monthly, t) {
    const maxTotal = Math.max(1, ...monthly.map((m) => m.total));
    return `
      <section class="gi-chart-card" aria-label="${escapeHtml(t.monthlyTitle)}">
        <div class="gi-chart-head">
          <h3>${escapeHtml(t.monthlyTitle)}</h3>
          <span class="gi-muted-note">${escapeHtml(t.monthlySub(monthly.length))}</span>
        </div>
        <div class="gi-bar-chart">
          ${monthly
            .map((m) => {
              const hPct = Math.max(4, Math.round((m.total / maxTotal) * 100));
              const label = m.ym.slice(2);
              return `
                <div class="gi-bar-col" title="${escapeHtml(m.ym)}: ${m.total} (${m.fiveStar} 5★, ${m.fourStar} 4★)">
                  <div class="gi-bar-count">${m.total}</div>
                  <div class="gi-bar-track">
                    <div class="gi-bar-fill" style="height:${hPct}%">
                      ${m.fiveStar > 0 ? `<span class="gi-bar-star">${m.fiveStar}★</span>` : ""}
                    </div>
                  </div>
                  <div class="gi-bar-label">${escapeHtml(label)}</div>
                </div>`;
            })
            .join("")}
        </div>
      </section>
    `;
  }

  /* ---------- Manual Pull Modal ---------- */

  function openManualAddModal(defaultBannerId = "character-event") {
    const { locale, t } = getLocaleAndDict();
    const catalog = getCatalog();
    const charOptions = Object.values(catalog.characters || {})
      .sort((a, b) => b.rarity - a.rarity || getItemDisplayName(a, a.id, locale).localeCompare(getItemDisplayName(b, b.id, locale)))
      .map(
        (c) =>
          `<option value="character:${escapeHtml(c.id)}">${escapeHtml(getItemDisplayName(c, c.id, locale))} (${c.rarity}★ ${escapeHtml(t.typeCharacter)})</option>`
      )
      .join("");
    const weaponOptions = Object.values(catalog.weapons || {})
      .sort((a, b) => b.rarity - a.rarity || getItemDisplayName(a, a.id, locale).localeCompare(getItemDisplayName(b, b.id, locale)))
      .map(
        (w) =>
          `<option value="weapon:${escapeHtml(w.id)}">${escapeHtml(getItemDisplayName(w, w.id, locale))} (${w.rarity}★ ${escapeHtml(t.typeWeapon)})</option>`
      )
      .join("");

    openModal({
      title: t.manualTitle,
      bodyHtml: `
        <form id="gi-manual-pull-form" class="gi-form">
          <label class="gi-field">
            <span>${escapeHtml(t.fieldBanner)}</span>
            <select name="banner" class="gi-input">
              ${BANNER_LIST.map((b) => `<option value="${b.id}" ${b.id === defaultBannerId ? "selected" : ""}>${escapeHtml(t.banners[b.id] || b.name)}</option>`).join("")}
            </select>
          </label>
          <label class="gi-field">
            <span>${escapeHtml(t.fieldItem)}</span>
            <select name="item" class="gi-input" required>
              <optgroup label="${escapeHtml(t.groupCharacters)}">${charOptions}</optgroup>
              <optgroup label="${escapeHtml(t.groupWeapons)}">${weaponOptions}</optgroup>
            </select>
          </label>
          <div class="gi-form-row">
            <label class="gi-field">
              <span>${escapeHtml(t.fieldDateTime)}</span>
              <input type="text" name="time" class="gi-input gi-mono" value="${escapeHtml(formatGameTimeNow())}" required>
            </label>
            <label class="gi-field">
              <span>${escapeHtml(t.fieldPityOpt)}</span>
              <input type="number" name="pity" class="gi-input gi-mono" min="0" max="90" placeholder="${escapeHtml(t.placeholderAuto)}">
            </label>
          </div>
          <div class="gi-modal-actions">
            <button type="button" class="gi-btn" data-close-modal>${escapeHtml(t.btnCancel)}</button>
            <button type="submit" class="gi-btn gi-btn-primary">${escapeHtml(t.btnSavePull)}</button>
          </div>
        </form>
      `,
      onMount(modalEl) {
        const form = modalEl.querySelector("#gi-manual-pull-form");
        form?.addEventListener("submit", (e) => {
          e.preventDefault();
          const fd = new FormData(form);
          const bannerId = String(fd.get("banner") || "character-event");
          const itemSpec = String(fd.get("item") || "");
          const [type, id] = itemSpec.split(":");
          const time = String(fd.get("time") || "").trim();
          const pityRaw = String(fd.get("pity") || "").trim();
          if (!type || !id || !Number.isFinite(parseGameTimeMs(time))) {
            showToast(t.toastInvalidPull);
            return;
          }

          const bannerCfg = BANNER_BY_ID[bannerId];
          const existing = Array.isArray(store.getBannerData(bannerId).pulls)
            ? store.getBannerData(bannerId).pulls.slice()
            : [];

          const newPull = {
            type,
            id,
            code: bannerCfg.code,
            time,
            pity: pityRaw ? Number(pityRaw) : 0,
            manualInput: true,
          };

          const newMs = parseGameTimeMs(time);
          let insertAt = existing.length;
          for (let i = existing.length - 1; i >= 0; i--) {
            if (parseGameTimeMs(existing[i].time) <= newMs) {
              insertAt = i + 1;
              break;
            }
            if (i === 0) insertAt = 0;
          }
          existing.splice(insertAt, 0, newPull);

          const snap = store.getSnapshot();
          const recalculated = recalculateBannerData(existing, bannerId, getCatalog(), getBanners(), snap.server);
          store.setBannerData(bannerId, recalculated);
          closeModal();
          showToast(t.toastAddedPull(t.banners[bannerId] || bannerCfg.name));
        });
      },
    });
  }

  /* ---------- Auto-Import Modal ---------- */

  function openAutoImportModal() {
    const { t } = getLocaleAndDict();
    const snap = store.getSnapshot();
    const psScript = snap.server === "China" ? POWERSHELL_CHINA : POWERSHELL_GLOBAL;
    let abortCtrl = null;

    openModal({
      title: t.importWishTitle,
      bodyHtml: `
        <div class="gi-import-tabs" role="tablist">
          <button type="button" class="gi-tab-btn active" data-imp-tab="url" role="tab" aria-selected="true">${escapeHtml(t.impTabUrl)}</button>
          <button type="button" class="gi-tab-btn" data-imp-tab="pclocal" role="tab" aria-selected="false">${escapeHtml(t.impTabPclocal)}</button>
        </div>

        <div data-imp-pane="url">
          ${!isSignedIn() ? `<div class="gi-warn-box">${t.impSignInWarn}</div>` : ""}
          <ol class="gi-steps">
            <li>${t.impStep1}</li>
            <li>${t.impStep2} (<a href="https://gist.github.com/MadeBaruna/1d75c1d37d19eca71591ec8a31178235" target="_blank" rel="noopener noreferrer" class="gi-link">${escapeHtml(t.inspectSource)}</a>):</li>
          </ol>
          <div class="gi-code-box">
            <code id="gi-ps-cmd">${escapeHtml(psScript)}</code>
            <button type="button" class="gi-btn gi-btn-sm" id="gi-copy-ps">${escapeHtml(t.btnCopy)}</button>
          </div>
          <label class="gi-field">
            <span>${escapeHtml(t.fieldPasteUrl)}</span>
            <textarea id="gi-wish-url-input" class="gi-input gi-mono" rows="3" placeholder="https://public-operation-hk4e-sg.hoyoverse.com/gacha_info/api/getGachaLog?authkey=..."></textarea>
          </label>
          <label class="gi-check-inline">
            <input type="checkbox" id="gi-force-rescan">
            <span>${escapeHtml(t.forceRescan)}</span>
          </label>
          <div id="gi-import-status" class="gi-status-box hidden" role="status" aria-live="polite"></div>
          <div class="gi-modal-actions">
            <button type="button" class="gi-btn" id="gi-import-cancel" data-close-modal>${escapeHtml(t.btnCancel)}</button>
            <button type="button" class="gi-btn gi-btn-primary" id="gi-start-url-import" ${!isSignedIn() ? "disabled" : ""}>${escapeHtml(t.btnStartImport)}</button>
          </div>
        </div>

        <div data-imp-pane="pclocal" class="hidden">
          <p class="gi-muted-note">${t.pclocalDesc}</p>
          <label class="gi-field">
            <span>${escapeHtml(t.fieldPclocal)}</span>
            <textarea id="gi-pclocal-input" class="gi-input gi-mono" rows="6" placeholder="paimonmoe,importer,version,1,0&#10;301,2026-01-15 12:00:00,Furina,Character"></textarea>
          </label>
          <div id="gi-pclocal-status" class="gi-status-box hidden" role="status"></div>
          <div class="gi-modal-actions">
            <button type="button" class="gi-btn" data-close-modal>${escapeHtml(t.btnCancel)}</button>
            <button type="button" class="gi-btn gi-btn-primary" id="gi-start-pclocal-import">${escapeHtml(t.btnImportText)}</button>
          </div>
        </div>
      `,
      onMount(modalEl) {
        const tabs = modalEl.querySelectorAll("[data-imp-tab]");
        const panes = modalEl.querySelectorAll("[data-imp-pane]");
        tabs.forEach((btn) => {
          btn.addEventListener("click", () => {
            const target = btn.dataset.impTab;
            tabs.forEach((b) => {
              const active = b.dataset.impTab === target;
              b.classList.toggle("active", active);
              b.setAttribute("aria-selected", String(active));
            });
            panes.forEach((p) => p.classList.toggle("hidden", p.dataset.impPane !== target));
          });
        });

        modalEl.querySelector("#gi-copy-ps")?.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(psScript);
            showToast(t.toastCopiedPs);
          } catch {
            showToast(t.toastCopyFailed);
          }
        });

        modalEl.querySelector("#gi-import-cancel")?.addEventListener("click", () => {
          abortCtrl?.abort();
        });

        modalEl.querySelector("#gi-start-pclocal-import")?.addEventListener("click", () => {
          const text = modalEl.querySelector("#gi-pclocal-input")?.value || "";
          const statusEl = modalEl.querySelector("#gi-pclocal-status");
          try {
            const parsed = parsePclocalText(text, getCatalog());
            if (parsed.count === 0) {
              statusEl.textContent = t.noPullsFoundText;
              statusEl.classList.remove("hidden");
              return;
            }
            applyIncomingPulls(parsed.pullsByBanner);
            closeModal();
            showToast(t.toastImportedCount(parsed.count, parsed.unknownItems.length));
          } catch (err) {
            statusEl.textContent = err?.message || t.importFailed;
            statusEl.classList.remove("hidden");
          }
        });

        modalEl.querySelector("#gi-start-url-import")?.addEventListener("click", async () => {
          const rawInput = (modalEl.querySelector("#gi-wish-url-input")?.value || "").trim();
          const forceRescan = Boolean(modalEl.querySelector("#gi-force-rescan")?.checked);
          const statusEl = modalEl.querySelector("#gi-import-status");
          const startBtn = modalEl.querySelector("#gi-start-url-import");

          const urlMatch = rawInput.match(/https:\/\/[^\s]+/);
          if (!urlMatch) {
            statusEl.textContent = t.invalidUrlMsg;
            statusEl.classList.remove("hidden");
            return;
          }

          let baseUrl;
          try {
            baseUrl = new URL(urlMatch[0]);
          } catch {
            statusEl.textContent = t.malformedUrlMsg;
            statusEl.classList.remove("hidden");
            return;
          }

          const serverCfg = SERVER_BY_VALUE[store.getSnapshot().server] || SERVER_BY_VALUE.Asia;
          baseUrl.protocol = "https:";
          baseUrl.host = serverCfg.host;
          baseUrl.pathname = "/gacha_info/api/getGachaLog";
          baseUrl.hash = "";
          baseUrl.searchParams.set("auth_appid", "webview_gacha");
          baseUrl.searchParams.set("sign_type", "2");
          baseUrl.searchParams.set("init_type", "301");
          baseUrl.searchParams.set("lang", "en");
          baseUrl.searchParams.set("size", "20");

          abortCtrl = new AbortController();
          startBtn.disabled = true;
          statusEl.classList.remove("hidden");

          const catalog = getCatalog();
          const collectedByBanner = {};
          let detectedUid = "";
          let importedCount = 0;
          let unknownCount = 0;

          try {
            for (const bannerCfg of BANNER_LIST) {
              const existingPulls = store.getBannerData(bannerCfg.id).pulls || [];
              const newestExistingMs =
                !forceRescan && existingPulls.length > 0
                  ? parseGameTimeMs(existingPulls[existingPulls.length - 1].time)
                  : -Infinity;

              let page = 1;
              let endId = "0";
              let keepGoing = true;
              const bannerLabel = t.banners[bannerCfg.id] || bannerCfg.name;

              while (keepGoing) {
                statusEl.textContent = t.fetchingPage(bannerLabel, page, importedCount);

                baseUrl.searchParams.set("gacha_type", bannerCfg.code);
                baseUrl.searchParams.set("page", String(page));
                baseUrl.searchParams.set("end_id", endId);

                const resp = await authorizedFetch("/user/genshin/gacha-proxy", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ url: baseUrl.toString() }),
                  signal: abortCtrl.signal,
                });
                const payload = await resp.json().catch(() => ({}));
                if (!resp.ok) {
                  throw new Error(payload.message || payload.error || `Proxy HTTP ${resp.status}`);
                }
                if (payload.retcode !== 0) {
                  if (String(payload.message || "").toLowerCase().includes("authkey")) {
                    throw new Error(t.authkeyExpired);
                  }
                  throw new Error(`HoYoverse API error (${payload.retcode}): ${payload.message || "Unknown"}`);
                }

                const rows = Array.isArray(payload.data?.list) ? payload.data.list : [];
                if (rows.length === 0) break;

                for (const row of rows) {
                  const rowMs = parseGameTimeMs(row.time);
                  if (Number.isFinite(rowMs) && rowMs <= newestExistingMs) {
                    keepGoing = false;
                    break;
                  }
                  if (row.uid) {
                    const rowUid = String(row.uid);
                    if (detectedUid && detectedUid !== rowUid) {
                      throw new Error(`Account UID mismatch (${detectedUid} vs ${rowUid}).`);
                    }
                    detectedUid = rowUid;
                  }

                  const rawCode = String(row.gacha_type || bannerCfg.code);
                  const mappedCode = rawCode === "400" ? "301" : rawCode;
                  const targetBanner = BANNER_BY_CODE[mappedCode] || bannerCfg;
                  const cleanType = String(row.item_type || "").replace(/\s+/g, "");
                  const itemId = resolveItemIdByName(row.name, cleanType, catalog);
                  if (!itemId) {
                    unknownCount++;
                    continue;
                  }

                  if (!collectedByBanner[targetBanner.id]) collectedByBanner[targetBanner.id] = [];
                  collectedByBanner[targetBanner.id].push({
                    type: cleanType.toLowerCase(),
                    code: rawCode,
                    id: itemId,
                    time: String(row.time || ""),
                    pity: 0,
                  });
                  importedCount++;
                }

                endId = String(rows[rows.length - 1].id || "0");
                page++;
                if (rows.length < 20) break;
                await sleep(700, abortCtrl.signal);
              }
              await sleep(600, abortCtrl.signal);
            }

            for (const bid of Object.keys(collectedByBanner)) {
              collectedByBanner[bid].reverse();
            }

            if (detectedUid) store.setWishUid(detectedUid);
            if (importedCount > 0) {
              applyIncomingPulls(collectedByBanner);
              closeModal();
              showToast(t.toastImportedCount(importedCount, unknownCount));
            } else {
              statusEl.textContent = t.upToDateMsg;
              startBtn.disabled = false;
            }
          } catch (err) {
            if (err?.name === "AbortError") {
              statusEl.textContent = t.importCancelled;
            } else {
              statusEl.textContent = err?.message || t.importFailed;
            }
            startBtn.disabled = false;
          }
        });
      },
    });
  }

  function applyIncomingPulls(pullsByBanner) {
    const catalog = getCatalog();
    const bannersData = getBanners();
    const server = store.getSnapshot().server;
    const bannerIds = Object.keys(pullsByBanner);

    bannerIds.forEach((bid, idx) => {
      const incoming = pullsByBanner[bid];
      if (!incoming?.length) return;
      const existing = store.getBannerData(bid).pulls || [];
      const merged = mergeWishPulls(existing, incoming);
      const recalculated = recalculateBannerData(merged, bid, catalog, bannersData, server);
      store.setBannerData(bid, recalculated, { scheduleCloud: idx === bannerIds.length - 1 });
    });
  }

  /* ---------- Delegated Event Binding ---------- */

  container.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-wish-action]");
    if (!btn) return;
    const action = btn.dataset.wishAction;

    if (action === "toggle-detail") {
      const bid = btn.dataset.banner;
      activeDetailBanner = activeDetailBanner === bid ? null : bid;
      detailSearch = "";
      render();
      if (activeDetailBanner) {
        container.querySelector(".gi-detail-panel")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
      return;
    }
    if (action === "close-detail") {
      activeDetailBanner = null;
      render();
      return;
    }
    if (action === "toggle-rarity") {
      const r = Number(btn.dataset.rarity);
      detailFilterRarity[r] = !detailFilterRarity[r];
      render();
      return;
    }
    if (action === "open-manual-add") {
      openManualAddModal(btn.dataset.banner || "character-event");
      return;
    }
    if (action === "open-auto-import") {
      openAutoImportModal();
      return;
    }
    if (action === "delete-pull") {
      const bid = btn.dataset.banner;
      const idx = Number(btn.dataset.index);
      const existing = (store.getBannerData(bid).pulls || []).slice();
      if (!Number.isInteger(idx) || idx < 0 || idx >= existing.length) return;
      existing.splice(idx, 1);
      const recalculated = recalculateBannerData(
        existing,
        bid,
        getCatalog(),
        getBanners(),
        store.getSnapshot().server
      );
      store.setBannerData(bid, recalculated);
      showToast(getDict(store.getLocale()).toastPullRemoved);
    }
  });

  container.addEventListener("input", (e) => {
    if (e.target.id === "wish-detail-search") {
      detailSearch = e.target.value;
      const pos = e.target.selectionStart;
      render();
      const input = container.querySelector("#wish-detail-search");
      if (input) {
        input.focus();
        input.setSelectionRange(pos, pos);
      }
    }
  });

  return { render };
}
