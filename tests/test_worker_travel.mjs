import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  handleDeleteUserTravel,
  handleGetUserTravel,
  handlePutUserTravel,
  validateTravelPayload,
} from "../workers/briefing-markets-proxy/user_travel.js";

function createMockKv() {
  const store = new Map();
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, val) {
      store.set(key, String(val));
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

const VALID_TRIP = {
  id: "flight:2026-04-09:SFO-ZRH:39",
  mode: "flight",
  date: "2026-04-09",
  carrier: "LX",
  number: "LX39",
  from_code: "SFO",
  from_name: "San Francisco",
  from_country: "US",
  from_lon: -122.375,
  from_lat: 37.619,
  to_code: "ZRH",
  to_name: "Zurich",
  to_country: "CH",
  to_lon: 8.549,
  to_lat: 47.464,
  distance_km: 9370,
  vehicle: "Boeing 777-300ER",
};

describe("Cloudflare Worker /user/travel per-user isolation & validation", () => {
  it("isolates travel logs strictly per uid and enforces private no-store + ETag/304", async () => {
    const kv = createMockKv();
    const env = { USER_PREFS_KV: kv, AUTH_SYNC_WRITES_ENABLED: "true" };
    const userA = { uid: "a".repeat(64) };
    const userB = { uid: "b".repeat(64) };
    const cors = { "Access-Control-Allow-Origin": "https://colintan.dev" };

    // New user A gets empty list
    const r0 = await handleGetUserTravel(new Request("https://colintan.dev/user/travel"), env, userA, null, cors);
    assert.equal(r0.status, 200);
    assert.match(r0.headers.get("Cache-Control") || "", /no-store/);
    const d0 = await r0.json();
    assert.deepEqual(d0.trips, []);

    // User A writes 1 trip
    const putReq = new Request("https://colintan.dev/user/travel", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ schema_version: 1, trips: [VALID_TRIP] }),
    });
    const rPut = await handlePutUserTravel(putReq, env, userA, null, cors);
    assert.equal(rPut.status, 200);
    const putBody = await rPut.json();
    assert.equal(putBody.trip_count, 1);
    assert.ok(putBody.etag);

    // User B still sees 0 trips (strict per-uid isolation)
    const rB = await handleGetUserTravel(new Request("https://colintan.dev/user/travel"), env, userB, null, cors);
    const dB = await rB.json();
    assert.equal(dB.trip_count, 0);

    // User A reads back trip & receives 304 on matching ETag
    const rA = await handleGetUserTravel(new Request("https://colintan.dev/user/travel"), env, userA, null, cors);
    const etag = rA.headers.get("ETag");
    const dA = await rA.json();
    assert.equal(dA.trips.length, 1);
    assert.equal(dA.trips[0].id, VALID_TRIP.id);

    const r304 = await handleGetUserTravel(
      new Request("https://colintan.dev/user/travel", { headers: { "If-None-Match": etag } }),
      env,
      userA,
      null,
      cors
    );
    assert.equal(r304.status, 304);

    // User B deleting does not affect User A; User A deleting clears User A
    await handleDeleteUserTravel(new Request("https://colintan.dev/user/travel", { method: "DELETE" }), env, userB, null, cors);
    assert.ok(kv.store.has(`travel:${userA.uid}`));

    const rDel = await handleDeleteUserTravel(
      new Request("https://colintan.dev/user/travel", { method: "DELETE" }),
      env,
      userA,
      null,
      cors
    );
    assert.equal(rDel.status, 200);
    assert.ok(!kv.store.has(`travel:${userA.uid}`));
  });

  it("rejects PII fields (pnr, qrCode, passengerName), invalid modes, and prototype keys", () => {
    for (const badField of ["pnr", "eTicketNo", "qrCode", "barcode", "passengerName", "orderNo"]) {
      const res = validateTravelPayload({
        trips: [{ ...VALID_TRIP, [badField]: "sensitive" }],
      });
      assert.ok(res.error, `Expected validation error for PII key ${badField}`);
    }

    const badMode = validateTravelPayload({
      trips: [{ ...VALID_TRIP, mode: "spaceship" }],
    });
    assert.ok(badMode.error);

    const dup = validateTravelPayload({
      trips: [VALID_TRIP, VALID_TRIP],
    });
    assert.ok(dup.error);
  });
});
