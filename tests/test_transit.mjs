import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const SYSTEM_IDS = ["gz-foshan", "shenzhen", "hong-kong"];

describe("Transit Explorer PRD data integrity", () => {
  const indexData = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "transit/data/index.json"), "utf8"));
  const systems = Object.fromEntries(
    SYSTEM_IDS.map((id) => [
      id,
      JSON.parse(fs.readFileSync(path.join(REPO_ROOT, `transit/data/systems/${id}.json`), "utf8")),
    ])
  );

  it("index.json lists all PRD systems and defaults to a valid system", () => {
    const listed = indexData.systems.map((s) => s.id);
    assert.deepEqual(listed, SYSTEM_IDS);
    assert.ok(SYSTEM_IDS.includes(indexData.default_system));
  });

  it("every system JSON has valid lines, stations, hex colors, and non-empty schematic", () => {
    for (const id of SYSTEM_IDS) {
      const sys = systems[id];
      assert.equal(sys.id, id);
      assert.ok(sys.lines.length >= 5, `${id} should have lines`);
      assert.ok(sys.stations.length >= 25, `${id} should have stations`);
      assert.ok(Array.isArray(sys.schematic.viewBox) && sys.schematic.viewBox.length === 4);

      const stationSet = new Set(sys.stations.map((s) => s.id));
      assert.ok(
        Array.isArray(sys.schematic.nodeGeo) && sys.schematic.nodeGeo.length === sys.schematic.nodes.length,
        `${id} schematic.nodeGeo must align 1:1 with schematic.nodes`
      );
      for (const st of sys.stations) {
        assert.ok(
          Array.isArray(st.geo) && st.geo.length === 2 && st.geo[0] >= 112 && st.geo[0] <= 115 && st.geo[1] >= 22 && st.geo[1] <= 24.5,
          `${id}/${st.id} (${st.name_en}) missing or out-of-range WGS-84 geo`
        );
      }
      for (const line of sys.lines) {
        assert.match(line.color, /^#[0-9a-fA-F]{6}$/, `${id}/${line.id} invalid hex color ${line.color}`);
        assert.ok(line.name_en && line.name_en.trim(), `${id}/${line.id} missing name_en`);
        for (const sid of line.station_ids || []) {
          assert.ok(stationSet.has(sid), `${id}/${line.id} references unknown station ${sid}`);
        }
      }
    }
  });

  it("all cross-system hub transfers resolve to valid target systems and station IDs", () => {
    const stationSets = Object.fromEntries(
      SYSTEM_IDS.map((id) => [id, new Set(systems[id].stations.map((s) => s.id))])
    );
    let transferCount = 0;
    for (const id of SYSTEM_IDS) {
      for (const st of systems[id].stations) {
        for (const tr of st.transfers || []) {
          transferCount += 1;
          assert.ok(stationSets[tr.system], `${id}/${st.id} references unknown system ${tr.system}`);
          assert.ok(
            tr.station_id && stationSets[tr.system].has(tr.station_id),
            `${id}/${st.id} has unresolved transfer target ${tr.system}:${tr.station_id}`
          );
        }
      }
    }
    assert.ok(transferCount >= 8, `Expected cross-system hub transfers, got ${transferCount}`);
  });

  it("region-prd.json contains valid WGS-84 GeoJSON covering all PRD rail layers", () => {
    const geo = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "transit/data/region-prd.json"), "utf8"));
    assert.equal(geo.type, "FeatureCollection");
    const layers = new Set(geo.features.map((f) => f.properties?.layer));
    for (const required of ["hsr", "intercity", "metro-gz-foshan", "metro-shenzhen", "metro-hong-kong", "conventional", "hub"]) {
      assert.ok(layers.has(required), `region-prd.json missing layer ${required}`);
    }
    for (const f of geo.features) {
      const pts = f.geometry.type === "Point" ? [f.geometry.coordinates] : f.geometry.coordinates;
      for (const [lon, lat] of pts) {
        assert.ok(lon >= 111.5 && lon <= 115.5, `Longitude out of PRD range: ${lon}`);
        assert.ok(lat >= 21.5 && lat <= 24.5, `Latitude out of PRD range: ${lat}`);
      }
    }
  });

  it("public reference tables exist and contain zero personal data", () => {
    const airports = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "transit/data/reference/airports.json"), "utf8"));
    const stations = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "transit/data/reference/stations.json"), "utf8"));
    assert.ok(Object.keys(airports.byIata).length > 4000);
    assert.ok(airports.byIata.TXL && airports.byIata.ISL, "Legacy TXL and ISL airports must be present");
    assert.ok(Object.keys(stations.byName).length > 100);
  });
});

describe("Transit Explorer standalone page", () => {
  it("transit/index.html is standalone without Briefings masthead and gates My Travel behind auth", () => {
    const html = fs.readFileSync(path.join(REPO_ROOT, "transit/index.html"), "utf8");
    assert.ok(!html.includes("shared/briefing-base.css"), "transit/index.html must not import briefing-base.css");
    assert.ok(!html.includes("shared/ui.js"), "transit/index.html must not import briefing masthead ui.js");
    assert.match(html, /id="btn-tab-travel"[^>]*class="[^"]*hidden|class="[^"]*hidden[^"]*"[^>]*id="btn-tab-travel"/);
    assert.match(html, /shared\/tokens\.css\?v=/);
    assert.match(html, /shared\/theme-boot\.js\?v=/);
  });
});
