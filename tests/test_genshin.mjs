import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  deleteAccountFromMap,
  getAccountsFromMap,
  mergeWishPulls,
  parsePaimonExportJson,
  parsePclocalText,
  recalculateBannerData,
  resolveItemIdByName,
  serializePaimonExportJson,
  summarizeAchievements,
} from "../genshin/store.js";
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
      // Unmanaged Paimon.moe keys from features we don't edit
      todos: [{ type: "character", id: "furina", amount: 1 }],
      characters: { furina: { default: 0, wish: 2, manual: 0 } },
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
    assert.equal(parsed.summary.passthroughCount, 5);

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
    assert.equal(getItemDisplayName(catalog.weapons.wolfs_gravestone, "wolfs_gravestone", "zh"), "狼的末路");
    assert.equal(resolveItemIdByName("芙宁娜", "角色", catalog), "furina");
    assert.equal(resolveItemIdByName("狼的末路", "武器", catalog), "wolfs_gravestone");
    assert.equal(normalizeLocale("zh-CN"), "zh");
    assert.equal(normalizeLocale("en"), "en");
  });
});
