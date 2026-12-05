import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_CHARACTERS,
  applyCharacterManualEdit,
  applyCharacterObtainedOverride,
  applyCharacterTargetConstellation,
  computeCharacterObtainedDatesFromWishes,
  computeCharactersFromWishes,
  deleteAccountFromMap,
  getAccountsFromMap,
  getCharacterEntryStats,
  getNanokaUrl,
  mergeWishPulls,
  normalizeIsoDate,
  parsePaimonExportJson,
  parsePclocalText,
  recalculateBannerData,
  resolveCharacterObtainedInfo,
  resolveItemIdByName,
  serializePaimonExportJson,
  summarizeAchievements,
  summarizeCharacters,
} from "../genshin/store.js";
import {
  ELEMENT_LIST,
  WEAPON_TYPE_LIST,
  buildBirthdayCalendar,
  compareBirthdays,
  filterVisibleCatalogCharacters,
  formatBirthday,
  formatObtainedDate,
  isCollabChar,
  isTravelerChar,
  parseBirthday,
  toggleSmartFilterGroup,
} from "../genshin/characters.js";
import { buildFullMonthlySeries, buildPaginationItems } from "../genshin/wishes.js";
import { getItemDisplayName, normalizeLocale } from "../genshin/i18n.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const catalog = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "genshin/data/catalog.json"), "utf8"));
const banners = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "genshin/data/banners.json"), "utf8"));
const achievements = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "genshin/data/achievements.json"), "utf8"));
const achievementsZh = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "genshin/data/achievements.zh.json"), "utf8"));

describe("Genshin reference datasets & compressed WebP mirror integrity", () => {
  it("contains valid catalog, banners, and achievements data with MIT attribution", () => {
    assert.equal(catalog.meta.license, "MIT");
    assert.match(catalog.meta.source, /MadeBaruna\/paimon-moe/);
    assert.ok(Object.keys(catalog.characters).length >= 100);
    assert.ok(Object.keys(catalog.weapons).length >= 200);
    assert.ok(banners.characters.length >= 90);
    assert.ok(banners.weapons.length >= 90);
    assert.ok(Object.keys(achievements).length >= 60);
  });

  it("mirrors compressed WebP icons for every character and weapon marked hasIcon", () => {
    for (const c of Object.values(catalog.characters)) {
      if (c.hasIcon) {
        const p = path.join(REPO_ROOT, "genshin/img/characters", `${c.id}.webp`);
        assert.ok(fs.existsSync(p), `Missing character webp: ${p}`);
      }
    }
    for (const w of Object.values(catalog.weapons)) {
      if (w.hasIcon) {
        const p = path.join(REPO_ROOT, "genshin/img/weapons", `${w.id}.webp`);
        assert.ok(fs.existsSync(p), `Missing weapon webp: ${p}`);
      }
    }
    assert.ok(fs.existsSync(path.join(REPO_ROOT, "genshin/img/primogem.webp")));
    assert.ok(fs.existsSync(path.join(REPO_ROOT, "genshin/img/intertwined_fate.webp")));
    for (const el of ELEMENT_LIST) {
      assert.ok(
        fs.existsSync(path.join(REPO_ROOT, "genshin/img/elements", `${el.id}.webp`)),
        `Missing element webp: ${el.id}`
      );
    }
    for (const wt of WEAPON_TYPE_LIST) {
      assert.ok(
        fs.existsSync(path.join(REPO_ROOT, "genshin/img/weapon-types", `${wt.id}.webp`)),
        `Missing weapon-type webp: ${wt.id}`
      );
    }
    assert.ok(catalog.characters.furina.stats?.hp > 0);
    assert.ok(catalog.characters.furina.stats?.atk > 0);
    assert.ok(catalog.characters.furina.stats?.def > 0);
  });

  it("maps every character and weapon to a valid gi.nanoka.cc ID and builds safe out-links", () => {
    const idRe = /^[0-9]+(?:-[0-9]+)?$/;
    for (const c of Object.values(catalog.characters)) {
      assert.match(String(c.nanokaId || ""), idRe, `Missing/invalid nanokaId for character ${c.id}`);
    }
    for (const w of Object.values(catalog.weapons)) {
      assert.match(String(w.nanokaId || ""), idRe, `Missing/invalid nanokaId for weapon ${w.id}`);
    }
    assert.equal(getNanokaUrl("character", catalog.characters.traveler_pyro), "https://gi.nanoka.cc/character/10000005-2");
    assert.equal(getNanokaUrl("character", catalog.characters.traveler_hydro), "https://gi.nanoka.cc/character/10000005-3");
    assert.equal(getNanokaUrl("character", catalog.characters.traveler_anemo), "https://gi.nanoka.cc/character/10000005-4");
    assert.equal(getNanokaUrl("character", catalog.characters.traveler_cryo), "https://gi.nanoka.cc/character/10000005-5");
    assert.equal(getNanokaUrl("character", catalog.characters.traveler_geo), "https://gi.nanoka.cc/character/10000005-6");
    assert.equal(getNanokaUrl("character", catalog.characters.traveler_electro), "https://gi.nanoka.cc/character/10000005-7");
    assert.equal(getNanokaUrl("character", catalog.characters.traveler_dendro), "https://gi.nanoka.cc/character/10000005-8");
    assert.match(getNanokaUrl("character", catalog.characters.furina), /^https:\/\/gi\.nanoka\.cc\/character\/\d+$/);
    assert.match(getNanokaUrl("weapon", catalog.weapons.wolfs_gravestone), /^https:\/\/gi\.nanoka\.cc\/weapon\/\d+$/);
    assert.equal(getNanokaUrl("character", { nanokaId: "../evil" }), null);
    assert.equal(getNanokaUrl("weapon", { nanokaId: "" }), null);
    assert.equal(getNanokaUrl("other", { nanokaId: "10000089" }), null);
    assert.equal(getNanokaUrl("character", null), null);
  });

  it("imports valid birthdays for all non-Traveler characters and groups Birthday Calendar across the year", () => {
    let nonTravelers = 0;
    for (const [cid, c] of Object.entries(catalog.characters)) {
      if (cid.startsWith("traveler_")) {
        assert.equal(c.birthday, undefined, `Traveler ${cid} should not have a placeholder birthday`);
      } else {
        nonTravelers++;
        assert.ok(parseBirthday(c.birthday), `Missing/invalid birthday for ${cid}: ${JSON.stringify(c.birthday)}`);
      }
    }
    assert.ok(nonTravelers >= 120);
    assert.deepEqual(catalog.characters.bennett.birthday, [2, 29]);
    assert.equal(formatBirthday([2, 29], "short"), "Feb 29");
    assert.equal(formatBirthday([9, 28], "long"), "September 28");
    assert.equal(formatBirthday([2, 30]), "");
    assert.ok(compareBirthdays([1, 3], [2, 29]) < 0);
    assert.ok(compareBirthdays([12, 31], null) < 0);

    const cal = buildBirthdayCalendar(catalog.characters);
    assert.equal(cal.total, nonTravelers);
    assert.equal(cal.months.length, 12);
    assert.equal(cal.months[1].daysInMonth, 29);
    for (const m of cal.months) {
      assert.ok(m.entries.length > 0, `Month ${m.longName} should have birthdays`);
      for (let i = 1; i < m.entries.length; i++) {
        assert.ok(m.entries[i].day >= m.entries[i - 1].day, `Month ${m.longName} entries must be sorted by day`);
      }
    }
    const feb29 = cal.byMonthDay.get("2-29") || [];
    assert.ok(feb29.some((e) => e.id === "bennett"), "Expected Bennett on Feb 29");

    for (const tid of [
      "traveler_anemo",
      "traveler_geo",
      "traveler_electro",
      "traveler_dendro",
      "traveler_hydro",
      "traveler_pyro",
      "traveler_cryo",
    ]) {
      assert.deepEqual(catalog.characters[tid].stats, { hp: 10875, atk: 212, def: 683 }, `Wrong stats for ${tid}`);
    }

    assert.deepEqual(buildPaginationItems(1, 5), [1, 2, 3, 4, 5]);
    assert.deepEqual(buildPaginationItems(1, 12), [1, 2, 3, 4, "…", 12]);
    assert.deepEqual(buildPaginationItems(6, 12), [1, "…", 5, 6, 7, "…", 12]);
    assert.deepEqual(buildPaginationItems(12, 12), [1, "…", 9, 10, 11, 12]);
  });
});

describe("Paimon.moe lossless JSON import/export round-trip", () => {
  it("preserves managed keys, multi-account prefixes, and unknown passthrough keys verbatim", () => {
    const samplePaimonJson = {
      "update-time": "2026-11-20T10:00:00.000Z",
      accounts: "account2",
      server: "America",
      "wish-uid": "600123456",
      "wish-counter-character-event": {
        total: 2,
        legendary: 1,
        rare: 1,
        pulls: [
          { type: "character", code: "301", id: "venti", time: "2020-10-01 12:00:00", pity: 1, rate: 1 },
          { type: "weapon", code: "301", id: "debate_club", time: "2020-10-01 12:00:01", pity: 1 },
        ],
      },
      "account2-wish-counter-standard": {
        total: 1,
        legendary: 1,
        rare: 1,
        pulls: [{ type: "weapon", code: "200", id: "cool_steel", time: "2025-01-01 08:00:00", pity: 1 }],
      },
      achievement: {
        0: { 80001: true, 80002: true },
      },
      "achievement-checklist": {
        84500: { 0: true, 1: false },
      },
      characters: { furina: { default: 0, wish: 2, manual: 0 } },
      // Unmanaged Paimon.moe keys from features we don't edit
      todos: [{ type: "character", id: "furina", amount: 1 }],
      tcg: { decks: [{ name: "Freeze" }] },
      furnishing: { 12345: 3 },
      "fishing-tracker": { mondstadt: true },
    };

    const parsed = parsePaimonExportJson(JSON.stringify(samplePaimonJson));
    assert.equal(parsed.summary.accounts.length, 2);
    assert.deepEqual(
      getAccountsFromMap(parsed.data).map((a) => a.value),
      ["main", "account2"]
    );
    assert.equal(parsed.summary.totalWishes, 3);
    assert.equal(parsed.summary.totalAchievements, 2);
    assert.equal(parsed.summary.totalCharactersOwned, 1);
    assert.equal(parsed.summary.passthroughCount, 4);

    // Mutate achievements + site-only UI prefs then export -> passthrough keys intact, site prefs omitted
    parsed.data.achievement["0"][80003] = true;
    parsed.data["colintan-genshin-prefs"] = { showTypesFilter: true };
    const exportedStr = serializePaimonExportJson(parsed.data);
    const reimported = JSON.parse(exportedStr);

    assert.equal(reimported["colintan-genshin-prefs"], undefined);
    assert.deepEqual(reimported.todos, samplePaimonJson.todos);
    assert.deepEqual(reimported.characters, samplePaimonJson.characters);
    assert.deepEqual(reimported.tcg, samplePaimonJson.tcg);
    assert.deepEqual(reimported.furnishing, samplePaimonJson.furnishing);
    assert.deepEqual(reimported["fishing-tracker"], samplePaimonJson["fishing-tracker"]);
    assert.equal(reimported.achievement["0"][80003], true);
    assert.equal(reimported["account2-wish-counter-standard"].pulls.length, 1);
  });

  it("strips prototype-pollution keys on import", () => {
    const raw = `{"server":"Asia","__proto__":{"polluted":true},"achievement":{"0":{"80001":true}}}`;
    const parsed = parsePaimonExportJson(raw);
    assert.equal(({}).polluted, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(parsed.data, "__proto__"), false);
  });
});

describe("Wish pity, 50/50, guaranteed & incremental merge math", () => {
  it("computes pity, 50/50 loss, guaranteed win, and trailing pity accurately on Character Event", () => {
    // Banner 1 (Ballad in Goblets): featured ['venti'], featuredRare ['barbara','fischl','xiangling']
    // 2020-09-28 .. 2020-10-18
    const pulls = [
      { type: "weapon", code: "301", id: "debate_club", time: "2020-10-01 10:00:00", pity: 0 }, // 3* (pity5=1, pity4=1)
      { type: "character", code: "301", id: "barbara", time: "2020-10-01 10:00:01", pity: 0 }, // 4* featured win (pity4=2, pity5=2)
      { type: "character", code: "301", id: "diluc", time: "2020-10-01 10:00:02", pity: 0 }, // 5* LOST 50/50 -> rate=0, pity=3
      { type: "weapon", code: "301", id: "cool_steel", time: "2020-10-01 10:00:03", pity: 0 }, // 3* (pity5=1, pity4=2)
      { type: "character", code: "301", id: "venti", time: "2020-10-01 10:00:04", pity: 0 }, // 5* GUARANTEED -> rate=2, pity=2
      { type: "weapon", code: "301", id: "cool_steel", time: "2020-10-01 10:00:05", pity: 0 }, // 3* (trailing pity5=1)
    ];

    const res = recalculateBannerData(pulls, "character-event", catalog, banners, "Asia");
    assert.equal(res.total, 6);
    assert.equal(res.legendary, 1); // 1 pull since Venti
    assert.equal(res.pulls[1].pity, 2); // Barbara 4* at pity 2
    assert.equal(res.pulls[2].pity, 3); // Diluc 5* at pity 3
    assert.equal(res.pulls[2].rate, 0); // Lost 50/50
    assert.equal(res.pulls[4].pity, 2); // Venti 5* at pity 2
    assert.equal(res.pulls[4].rate, 2); // Guaranteed featured
    assert.equal(res.guaranteed.legendary, false);
    assert.equal(res.rateoff.legendary.lose, 1);
    assert.equal(res.rateoff.legendary.win, 0);
    assert.equal(res.rateoff.legendary.featuredTotal, 1);
  });

  it("merges incoming pulls chronologically without duplicating overlapping timestamps", () => {
    const existing = [
      { id: "a", time: "2025-01-01 10:00:00" },
      { id: "b", time: "2025-01-02 10:00:00" },
    ];
    const incoming = [
      { id: "b", time: "2025-01-02 10:00:00" },
      { id: "c", time: "2025-01-03 10:00:00" },
    ];
    const merged = mergeWishPulls(existing, incoming);
    assert.deepEqual(
      merged.map((p) => p.id),
      ["a", "b", "c"]
    );
  });

  it("parses Paimon.moe pclocal text format including code 400 -> 301 merge", () => {
    const text = [
      "paimonmoe,importer,version,1,0",
      "400,2025-02-01 12:00:02,Venti,Character",
      "301,2025-02-01 12:00:01,Debate Club,Weapon",
    ].join("\n");
    const parsed = parsePclocalText(text, catalog);
    assert.equal(parsed.count, 2);
    assert.equal(parsed.unknownItems.length, 0);
    // Reversed to chronological oldest -> newest
    assert.equal(parsed.pullsByBanner["character-event"][0].id, "debate_club");
    assert.equal(parsed.pullsByBanner["character-event"][1].id, "venti");
    assert.equal(parsed.pullsByBanner["character-event"][1].code, "400");
  });

  it("expands full monthly wish history across year boundaries with 0-wish gap months", () => {
    const series = buildFullMonthlySeries([
      { ym: "2024-11", total: 40, fiveStar: 1, fourStar: 5 },
      { ym: "2025-02", total: 25, fiveStar: 0, fourStar: 3 },
    ]);
    assert.deepEqual(
      series.map((s) => [s.ym, s.total, s.fiveStar]),
      [
        ["2024-11", 40, 1],
        ["2024-12", 0, 0],
        ["2025-01", 0, 0],
        ["2025-02", 25, 0],
      ]
    );
  });

  it("summarizes achievements and primogems accurately", () => {
    const firstCatId = Object.keys(achievements)[0];
    const firstEntry = Array.isArray(achievements[firstCatId].achievements[0])
      ? achievements[firstCatId].achievements[0][0]
      : achievements[firstCatId].achievements[0];

    const summary = summarizeAchievements(achievements, {
      [firstCatId]: { [firstEntry.id]: true },
    });
    assert.equal(summary.finished, 1);
    assert.equal(summary.obtainedPrimos, firstEntry.reward);
    assert.ok(summary.total >= 1500);
    assert.ok(summary.totalPrimos >= 10000);
  });

  it("deletes secondary account keys cleanly while refusing to delete main", () => {
    const map = {
      accounts: "account2,account3",
      server: "Asia",
      "wish-counter-character-event": { total: 5, pulls: [] },
      "account2-server": "America",
      "account2-wish-counter-standard": { total: 2, pulls: [] },
      "account2-todos": [{ id: "furina" }],
      "account3-server": "Europe",
    };

    assert.throws(() => deleteAccountFromMap(map, "main"));

    const afterDel2 = deleteAccountFromMap(map, "account2");
    assert.equal(afterDel2.accounts, "account3");
    assert.equal(afterDel2["account2-server"], undefined);
    assert.equal(afterDel2["account2-wish-counter-standard"], undefined);
    assert.equal(afterDel2["account2-todos"], undefined);
    assert.equal(afterDel2["account3-server"], "Europe");
    assert.equal(afterDel2.server, "Asia");

    const afterDel3 = deleteAccountFromMap(afterDel2, "account3");
    assert.equal(afterDel3.accounts, undefined);
    assert.equal(afterDel3["account3-server"], undefined);
  });

  it("supports Simplified Chinese achievements, character/weapon names, and locale normalization", () => {
    assert.equal(Object.keys(achievementsZh).length, Object.keys(achievements).length);
    assert.equal(getItemDisplayName(catalog.characters.furina, "furina", "zh"), "芙宁娜");
    assert.equal(getItemDisplayName(catalog.characters.furina, "furina", "en"), "Furina");
    assert.equal(getItemDisplayName(catalog.characters.traveler_cryo, "traveler_cryo", "zh"), "旅行者 (冰元素)");
    assert.equal(catalog.characters.traveler_cryo.element, "cryo");
    assert.equal(catalog.characters.traveler_cryo.hasIcon, true);
    assert.equal(getItemDisplayName(catalog.characters.traveler_dendro, "traveler_dendro", "zh"), "旅行者 (草元素)");
    assert.equal(getItemDisplayName(catalog.characters.traveler_pyro, "traveler_pyro", "zh"), "旅行者 (火元素)");
    assert.equal(getItemDisplayName(catalog.characters.traveler_hydro, "traveler_hydro", "zh"), "旅行者 (水元素)");
    assert.equal(getItemDisplayName(catalog.weapons.wolfs_gravestone, "wolfs_gravestone", "zh"), "狼的末路");
    assert.equal(resolveItemIdByName("芙宁娜", "角色", catalog), "furina");
    assert.equal(resolveItemIdByName("狼的末路", "武器", catalog), "wolfs_gravestone");
    assert.equal(normalizeLocale("zh-CN"), "zh");
    assert.equal(normalizeLocale("en"), "en");
  });
});

describe("Characters & Constellation tracking (Paimon.moe 1:1 schema)", () => {
  it("computes copy counts, ownership, and constellations accurately including negative manual offsets", () => {
    assert.deepEqual(getCharacterEntryStats(null), {
      owned: false,
      copies: 0,
      constellation: -1,
      defaultCount: 0,
      wishCount: 0,
      manualCount: 0,
    });
    const c1 = getCharacterEntryStats({ default: 0, wish: 2, manual: 0 });
    assert.equal(c1.owned, true);
    assert.equal(c1.copies, 2);
    assert.equal(c1.constellation, 1);

    const c6 = getCharacterEntryStats({ default: 1, wish: 4, manual: 2 });
    assert.equal(c6.owned, true);
    assert.equal(c6.constellation, 6);

    const starterUnowned = getCharacterEntryStats({ default: 1, wish: 0, manual: -1 });
    assert.equal(starterUnowned.owned, false);
    assert.equal(starterUnowned.copies, 0);
    assert.equal(starterUnowned.constellation, -1);
  });

  it("derives characters from wish banners, seeds starters, and preserves manual edits on re-sync", () => {
    const bannersList = [
      {
        pulls: [
          { type: "character", id: "furina" },
          { type: "weapon", id: "debate_club" },
          { type: "character", id: "furina" },
          { type: "character", id: "amber" },
        ],
      },
      {
        pulls: [{ type: "character", id: "kazuha" }],
      },
    ];

    const initial = computeCharactersFromWishes(null, bannersList);
    assert.equal(initial.amber.default, 1);
    assert.equal(initial.amber.wish, 1);
    assert.equal(getCharacterEntryStats(initial.amber).constellation, 1);
    assert.deepEqual(initial.furina, { default: 0, wish: 2, manual: 0 });
    assert.deepEqual(initial.kazuha, { default: 0, wish: 1, manual: 0 });
    for (const starterId of Object.keys(DEFAULT_CHARACTERS)) {
      assert.ok(initial[starterId], `Expected starter ${starterId} seeded`);
    }

    // Apply manual adjustment (+1 to Furina -> C2, +3 to Xiangling -> C3)
    let edited = applyCharacterManualEdit(initial, "furina", 1);
    edited = applyCharacterTargetConstellation(edited, "xiangling", 3);
    assert.equal(getCharacterEntryStats(edited.furina).constellation, 2);
    assert.equal(edited.xiangling.manual, 3);

    // Re-sync with one more Furina pull -> wish updates to 3, manual stays 1 (no double counting!)
    const resynced = computeCharactersFromWishes(edited, [
      { pulls: [...bannersList[0].pulls, { type: "character", id: "furina" }] },
      bannersList[1],
    ]);
    assert.deepEqual(resynced.furina, { default: 0, wish: 3, manual: 1 });
    assert.deepEqual(resynced.xiangling, { default: 1, wish: 0, manual: 3 });
  });

  it("sets target constellations, clamps at 0 copies, and removes empty non-starter entries", () => {
    let map = applyCharacterTargetConstellation({}, "nahida", 2);
    assert.deepEqual(map.nahida, { default: 0, wish: 0, manual: 3 });
    assert.equal(getCharacterEntryStats(map.nahida).constellation, 2);

    // Mark unowned -> deletes entry cleanly
    map = applyCharacterTargetConstellation(map, "nahida", -1);
    assert.equal(map.nahida, undefined);

    // Starter character marked unowned retains default: 1 with manual: -1
    map = applyCharacterTargetConstellation(map, "barbara", -1);
    assert.deepEqual(map.barbara, { default: 1, wish: 0, manual: -1 });
    assert.equal(getCharacterEntryStats(map.barbara).owned, false);

    // Manual edit cannot push below 0 copies
    map = applyCharacterManualEdit(map, "barbara", -5);
    assert.equal(map.barbara.manual, -1);
  });

  it("summarizes owned 5*, 4*, C6, and total constellations against catalog", () => {
    const map = {
      furina: { default: 0, wish: 7, manual: 0 }, // 5* C6
      nahida: { default: 0, wish: 2, manual: 0 }, // 5* C1
      bennett: { default: 0, wish: 6, manual: 1 }, // 4* C6
      amber: { default: 1, wish: 0, manual: -1 }, // unowned
    };
    const s = summarizeCharacters(catalog.characters, map);
    assert.equal(s.total, Object.keys(catalog.characters).length);
    assert.equal(s.owned, 3);
    assert.equal(s.owned5, 2);
    assert.equal(s.owned4, 1);
    assert.equal(s.c6Count, 2);
    assert.equal(s.c6Five, 1);
    assert.equal(s.c6Four, 1);
    assert.equal(s.totalConstellations, 6 + 1 + 6);
    assert.equal(s.totalCopies, 7 + 2 + 7);
  });

  it("implements Paimon.moe smart solo/multi/reset filter toggling", () => {
    const group = { pyro: true, hydro: true, cryo: true };
    toggleSmartFilterGroup(group, "pyro");
    assert.deepEqual(group, { pyro: true, hydro: false, cryo: false });
    toggleSmartFilterGroup(group, "hydro");
    assert.deepEqual(group, { pyro: true, hydro: true, cryo: false });
    toggleSmartFilterGroup(group, "hydro");
    assert.deepEqual(group, { pyro: true, hydro: false, cryo: false });
    toggleSmartFilterGroup(group, "pyro");
    assert.deepEqual(group, { pyro: true, hydro: true, cryo: true });
  });

  it("derives obtained-on dates from earliest wish pulls, excludes uncalculable starters/manual-only chars, and supports user overrides", () => {
    assert.equal(normalizeIsoDate("2023-11-08 14:32:10"), "2023-11-08");
    assert.equal(normalizeIsoDate("2024-02-29"), "2024-02-29");
    assert.equal(normalizeIsoDate("2023-02-29"), null);
    assert.equal(normalizeIsoDate("not-a-date"), null);
    assert.equal(formatObtainedDate("2023-11-08"), "Nov 8, 2023");

    const bannersList = [
      {
        pulls: [
          { type: "character", id: "furina", time: "2024-06-25 18:10:00" },
          { type: "character", id: "furina", time: "2023-11-08 09:05:12" },
          { type: "weapon", id: "favonius_sword", time: "2021-01-01 00:00:00" },
        ],
      },
      {
        pulls: [
          { type: "character", id: "amber", time: "2022-03-15 11:00:00" },
          { type: "character", id: "keqing", time: "2022-01-02 20:00:00" },
          { type: "character", id: "bad_time_char", time: "invalid" },
        ],
      },
    ];

    const wishDates = computeCharacterObtainedDatesFromWishes(bannersList);
    assert.equal(wishDates.furina, "2023-11-08");
    assert.equal(wishDates.keqing, "2022-01-02");
    assert.equal(wishDates.amber, "2022-03-15");
    assert.equal(wishDates.favonius_sword, undefined);
    assert.equal(wishDates.bad_time_char, undefined);

    const charMap = computeCharactersFromWishes(null, bannersList);
    charMap.aloy = { default: 0, wish: 0, manual: 1 };

    // Wish-pulled non-starter -> calculated from wish records
    assert.deepEqual(resolveCharacterObtainedInfo("furina", charMap.furina, wishDates, {}), {
      date: "2023-11-08",
      source: "wish",
      wishDate: "2023-11-08",
      overrideDate: null,
    });

    // Starter (default > 0) -> cannot be calculated from wish records even if pulled later on Standard
    assert.deepEqual(resolveCharacterObtainedInfo("amber", charMap.amber, wishDates, {}), {
      date: null,
      source: "none",
      wishDate: null,
      overrideDate: null,
    });

    // Manual-only owned character (no wish pulls) -> cannot be calculated
    assert.deepEqual(resolveCharacterObtainedInfo("aloy", charMap.aloy, wishDates, {}), {
      date: null,
      source: "none",
      wishDate: null,
      overrideDate: null,
    });

    // Unowned character -> none
    assert.deepEqual(resolveCharacterObtainedInfo("nahida", undefined, wishDates, {}), {
      date: null,
      source: "none",
      wishDate: null,
      overrideDate: null,
    });

    // User overrides work for both wish-derived and starter/manual-only characters
    let overrides = applyCharacterObtainedOverride({}, "furina", "2023-11-07");
    overrides = applyCharacterObtainedOverride(overrides, "amber", "2020-09-28");
    assert.deepEqual(resolveCharacterObtainedInfo("furina", charMap.furina, wishDates, overrides), {
      date: "2023-11-07",
      source: "override",
      wishDate: "2023-11-08",
      overrideDate: "2023-11-07",
    });
    assert.deepEqual(resolveCharacterObtainedInfo("amber", charMap.amber, wishDates, overrides), {
      date: "2020-09-28",
      source: "override",
      wishDate: null,
      overrideDate: "2020-09-28",
    });

    // Clearing override restores wish date for furina and clears amber back to none
    overrides = applyCharacterObtainedOverride(overrides, "furina", null);
    overrides = applyCharacterObtainedOverride(overrides, "amber", "");
    assert.deepEqual(overrides, {});
    assert.equal(resolveCharacterObtainedInfo("furina", charMap.furina, wishDates, overrides).source, "wish");
    assert.equal(resolveCharacterObtainedInfo("amber", charMap.amber, wishDates, overrides).date, null);

    // Secondary account deletion removes account2-character-obtained
    const deleted = deleteAccountFromMap(
      {
        accounts: "account2",
        "character-obtained": { amber: "2020-09-28" },
        "account2-character-obtained": { amber: "2021-01-01" },
      },
      "account2"
    );
    assert.deepEqual(deleted["character-obtained"], { amber: "2020-09-28" });
    assert.equal(deleted["account2-character-obtained"], undefined);
  });

  it("filters Travelers and Aloy cleanly from visible character catalog and identifies collab Aloy", () => {
    const total = Object.keys(catalog.characters).length;
    assert.equal(isTravelerChar("traveler_cryo"), true);
    assert.equal(isTravelerChar("furina"), false);
    assert.equal(isCollabChar("aloy"), true);
    assert.equal(isCollabChar("furina"), false);

    const noTravelers = filterVisibleCatalogCharacters(catalog.characters, { hideTravelers: true });
    assert.equal(Object.keys(noTravelers).length, total - 7);
    assert.equal(noTravelers.traveler_anemo, undefined);
    assert.ok(noTravelers.aloy);

    const noAloy = filterVisibleCatalogCharacters(catalog.characters, { hideAloy: true });
    assert.equal(Object.keys(noAloy).length, total - 1);
    assert.equal(noAloy.aloy, undefined);
    assert.ok(noAloy.traveler_pyro);

    const neither = filterVisibleCatalogCharacters(catalog.characters, { hideTravelers: true, hideAloy: true });
    assert.equal(Object.keys(neither).length, total - 8);
    assert.equal(neither.aloy, undefined);
    assert.equal(neither.traveler_hydro, undefined);
  });
});
