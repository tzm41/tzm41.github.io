import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  PLACE_META,
  PLACE_ALIASES,
  COUNTRY_META,
  COUNTRY_FLAGS,
  hydratePlaceRegistry,
  buildPlaceWikiUrl,
} from "../shared/places.js";
import {
  COMPANY_LOGOS,
  hydrateEntityRegistry,
  createEntityFormatter,
  buildEntityWikiUrl,
  getEntityRegistryVersion,
} from "../shared/entities.js";
import { toCorsSafeIconUrl } from "../shared/share-card.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

before(() => {
  const placesJson = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "shared/data/places.json"), "utf8")
  );
  const entitiesJson = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "shared/data/entities.json"), "utf8")
  );
  hydratePlaceRegistry(placesJson);
  hydrateEntityRegistry(entitiesJson);
});

describe("Place registry & Wikipedia URL resolution", () => {
  it("hydrates all place tables with expected counts", () => {
    assert.ok(Object.keys(PLACE_META).length >= 730, "expected >= 730 PLACE_META entries");
    assert.ok(Object.keys(PLACE_ALIASES).length >= 1460, "expected >= 1460 PLACE_ALIASES");
    assert.ok(Object.keys(COUNTRY_META).length >= 200, "expected >= 200 COUNTRY_META entries");
    assert.ok(Object.keys(COUNTRY_FLAGS).length >= 460, "expected >= 460 COUNTRY_FLAGS");
  });

  it("distinguishes Greater Bay Area from San Francisco Bay Area", () => {
    assert.equal(PLACE_ALIASES["Greater Bay Area"], "gd-greater-bay-area");
    assert.equal(PLACE_ALIASES["大湾区"], "gd-greater-bay-area");
    assert.equal(PLACE_ALIASES["Bay Area"], "ca-bay-area");
    assert.equal(PLACE_ALIASES["湾区"], "ca-bay-area");
    assert.equal(
      buildPlaceWikiUrl("gd-greater-bay-area", PLACE_META["gd-greater-bay-area"]),
      "https://en.wikipedia.org/wiki/Guangdong%E2%80%93Hong_Kong%E2%80%93Macao_Greater_Bay_Area"
    );
    assert.equal(
      buildPlaceWikiUrl("ca-bay-area", PLACE_META["ca-bay-area"]),
      "https://en.wikipedia.org/wiki/San_Francisco_Bay_Area"
    );
  });

  it("applies disambiguation overrides for Georgia, NYC, and Washington D.C.", () => {
    assert.equal(buildPlaceWikiUrl("ge", PLACE_META.ge), "https://en.wikipedia.org/wiki/Georgia_(country)");
    assert.equal(
      buildPlaceWikiUrl("us-13", PLACE_META["us-13"]),
      "https://en.wikipedia.org/wiki/Georgia_(U.S._state)"
    );
    assert.equal(
      buildPlaceWikiUrl("us-city-nyc", PLACE_META["us-city-nyc"]),
      "https://en.wikipedia.org/wiki/New_York_City"
    );
  });
});

describe("Entity formatter & edition-level LLM identity overlays", () => {
  it("highlights places and companies using longest-match precedence", () => {
    const fmt = createEntityFormatter();
    const html = fmt.highlightSummaryHtml("Anthropic expanded in the Greater Bay Area and Bay Area.");
    assert.match(html, /data-company-domain="anthropic\.com"/);
    assert.match(html, /data-country-code="gd-greater-bay-area"/);
    assert.match(html, /data-country-code="ca-bay-area"/);
    assert.ok(COMPANY_LOGOS.Anthropic === "anthropic.com");
  });

  it("does not misclassify generic Title Case 'U.S. Bank Failure' as U.S. Bancorp", () => {
    const fmt = createEntityFormatter();
    const html = fmt.highlightSummaryHtml(
      "Regulators Close United Fidelity in Biggest U.S. Bank Failure Since 2024"
    );
    assert.doesNotMatch(html, /data-company-domain="usbank\.com"/);
    assert.match(html, /data-country-code="us"/);
  });

  it("does not tag historical 'Republican-era Chinese' with the US GOP badge", () => {
    const fmt = createEntityFormatter();
    const hist = fmt.highlightSummaryHtml(
      "Rising collector interest in Qing and Republican-era Chinese numismatics."
    );
    assert.doesNotMatch(hist, /party-mention/);

    const usPol = fmt.highlightSummaryHtml("Republican lawmakers debated the bill.");
    assert.match(usPol, /class="party-mention gop"/);
  });

  it("applies LLM entities[] overrides for person, work, and URL-decoded wiki_title", () => {
    const globalEntities = [
      {
        mention: "Dune",
        type: "work",
        canonical_name: "Dune (novel)",
        wiki_title: "Dune_(novel)",
      },
      {
        mention: "Núñez",
        type: "person",
        canonical_name: "Darwin Núñez",
        wiki_title: "Darwin_N%C3%BA%C3%B1ez",
      },
    ];
    const fmt = createEntityFormatter({ getEntities: () => globalEntities });
    const html = fmt.highlightSummaryHtml("*Núñez* read *Dune* in Tokyo.");
    assert.match(html, /class="work-mention"/);
    assert.match(html, /data-wiki-title="Dune \(novel\)"/);
    assert.match(html, /data-wiki-title="Darwin Núñez"/);
    assert.match(html, /data-country-code="city-tokyo"/);
  });

  it("reuses memoized edition context safely and honors per-item entity overrides", () => {
    const editionEntities = [
      { mention: "Klara", type: "work", canonical_name: "Klara and the Sun", wiki_title: "Klara_and_the_Sun" },
    ];
    const fmt = createEntityFormatter({ getEntities: () => editionEntities });
    const v1 = getEntityRegistryVersion();
    const first = fmt.highlightSummaryHtml("Reading *Klara* tonight.");
    const second = fmt.highlightSummaryHtml("Still reading *Klara*.");
    const overridden = fmt.highlightSummaryHtml("Reading *Klara* tonight.", {
      entities: [{ mention: "Klara", type: "person", canonical_name: "Klara Example", wiki_title: "Klara_Example" }],
    });
    assert.match(first, /data-wiki-title="Klara and the Sun"/);
    assert.match(second, /data-wiki-title="Klara and the Sun"/);
    assert.match(overridden, /class="person-mention"/);
    assert.match(overridden, /data-wiki-title="Klara Example"/);
    assert.equal(getEntityRegistryVersion(), v1);
  });

  it("builds valid Wikipedia URLs for entity DOM elements", () => {
    const personEl = { dataset: { wikiTitle: "Ada Lovelace" } };
    assert.equal(buildEntityWikiUrl(personEl), "https://en.wikipedia.org/wiki/Ada_Lovelace");

    const accentEl = { dataset: { wikiTitle: "Darwin Núñez" } };
    assert.equal(buildEntityWikiUrl(accentEl), "https://en.wikipedia.org/wiki/Darwin_N%C3%BA%C3%B1ez");
  });

  it("does not mis-tag foreign cities when qualified by a different country's state or province", () => {
    const fmt = createEntityFormatter();

    const melbourneFl = fmt.highlightSummaryHtml(
      "Flood recovery assistance for residents in Melbourne, Florida."
    );
    assert.doesNotMatch(melbourneFl, /data-country-code="city-melbourne"/);
    assert.match(melbourneFl, /data-country-code="us-12"/);

    const melbourneAbbr = fmt.highlightSummaryHtml("Disaster loans in Melbourne, FL.");
    assert.doesNotMatch(melbourneAbbr, /data-country-code="city-melbourne"/);

    const headlineWithStoryCtx = fmt.formatEntitiesInPlain(
      "SBA Launches Flood Recovery Assistance for Melbourne Small Businesses",
      new Set(),
      false,
      {
        _fullText:
          "SBA Launches Flood Recovery Assistance for Melbourne Small Businesses The SBA announced assistance in Melbourne, Florida.",
      }
    );
    assert.doesNotMatch(headlineWithStoryCtx, /data-country-code="city-melbourne"/);

    const parisTx = fmt.highlightSummaryHtml("A storm hit Paris, Texas overnight.");
    assert.doesNotMatch(parisTx, /data-country-code="city-paris"/);
    assert.match(parisTx, /data-country-code="us-48"/);

    const londonOn = fmt.highlightSummaryHtml("Transit upgrades in London, Ontario.");
    assert.doesNotMatch(londonOn, /data-country-code="city-london"/);
    assert.match(londonOn, /data-country-code="can-on"/);

    const melbourneAu = fmt.highlightSummaryHtml("Concerts in Melbourne, Australia drew crowds.");
    assert.match(melbourneAu, /data-country-code="city-melbourne"/);
    assert.match(melbourneAu, /data-country-code="au"/);

    const cityList = fmt.highlightSummaryHtml("Flights between Melbourne, Tokyo, and Singapore.");
    assert.match(cityList, /data-country-code="city-melbourne"/);
    assert.match(cityList, /data-country-code="city-tokyo"/);
  });

  it("keeps honorific titles upright and avoids false person italics in Title Case headlines", () => {
    const fmt = createEntityFormatter();
    const jensen = fmt.highlightSummaryHtml(
      "Nvidia CEO Jensen Huang Denies Passing Sensitive Info to Alleged Chinese Spy"
    );
    assert.match(
      jensen,
      /CEO <em class="person-mention"[^>]*data-wiki-title="Jensen Huang"[^>]*>Jensen Huang<\/em> Denies/
    );
    assert.doesNotMatch(jensen, /CEO Jensen Huang/);
    assert.doesNotMatch(jensen, /Jensen Huang Denies/);

    const judge = fmt.highlightSummaryHtml(
      "U.S. Judge Pauses Planned Firing-Squad Execution of Fort Hood Attacker"
    );
    assert.doesNotMatch(judge, /person-mention/);

    const anthropic = fmt.highlightSummaryHtml(
      "Anthropic CEO Delays Model Training and Urges AI Guardrails as Shares Top $100"
    );
    assert.doesNotMatch(anthropic, /person-mention/);
  });
});

describe("Share-card CORS-safe icon URL rewriting", () => {
  it("rewrites Google S2 favicon URLs to same-origin /logo proxy", () => {
    assert.equal(
      toCorsSafeIconUrl("https://www.google.com/s2/favicons?domain=anthropic.com&sz=128"),
      "/logo?domain=anthropic.com"
    );
    assert.equal(
      toCorsSafeIconUrl("https://www.google.com/s2/favicons?sz=64&domain=OpenAI.com"),
      "/logo?domain=openai.com"
    );
  });

  it("rejects malformed domains on favicon proxy URLs", () => {
    assert.equal(toCorsSafeIconUrl("https://www.google.com/s2/favicons?domain=localhost&sz=128"), "");
    assert.equal(toCorsSafeIconUrl("https://www.google.com/s2/favicons?domain=bad domain.com"), "");
  });

  it("preserves local logos and flagcdn URLs unchanged", () => {
    assert.equal(toCorsSafeIconUrl("https://flagcdn.com/w40/us.png"), "https://flagcdn.com/w40/us.png");
    assert.equal(toCorsSafeIconUrl("/shared/logos/apple.svg"), "/shared/logos/apple.svg");
  });
});
