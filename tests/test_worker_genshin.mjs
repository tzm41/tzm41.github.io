import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  handleDeleteUserGenshin,
  handleGenshinGachaProxy,
  handleGetUserGenshin,
  handlePutUserGenshin,
  validateGachaLogUrl,
  validateGenshinPayload,
} from "../workers/briefing-markets-proxy/user_genshin.js";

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

const SAMPLE_PAIMON_DATA = {
  "update-time": "2026-12-04T00:00:00.000Z",
  server: "Asia",
  "wish-counter-character-event": {
    total: 1,
    legendary: 0,
    rare: 1,
    pulls: [{ type: "character", code: "301", id: "venti", time: "2025-01-01 00:00:00", pity: 42, rate: 1 }],
  },
  achievement: { 0: { 80001: true } },
  todos: [{ id: "furina", kept: true }],
};

describe("Cloudflare Worker /user/genshin KV isolation, ETag & validation", () => {
  it("isolates Genshin saves per uid, preserves passthrough keys, and supports ETag/304 + DELETE", async () => {
    const kv = createMockKv();
    const env = { USER_PREFS_KV: kv, AUTH_SYNC_WRITES_ENABLED: "true" };
    const userA = { uid: "a".repeat(64) };
    const userB = { uid: "b".repeat(64) };
    const cors = { "Access-Control-Allow-Origin": "https://colintan.dev" };

    // New user gets empty data object + private no-store
    const r0 = await handleGetUserGenshin(new Request("https://colintan.dev/user/genshin"), env, userA, null, cors);
    assert.equal(r0.status, 200);
    assert.match(r0.headers.get("Cache-Control") || "", /no-store/);
    const d0 = await r0.json();
    assert.deepEqual(d0.data, {});

    // User A saves lossless Paimon.moe payload
    const putReq = new Request("https://colintan.dev/user/genshin", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ schema_version: 1, data: SAMPLE_PAIMON_DATA }),
    });
    const rPut = await handlePutUserGenshin(putReq, env, userA, null, cors);
    assert.equal(rPut.status, 200);
    const putBody = await rPut.json();
    assert.equal(putBody.ok, true);
    assert.ok(putBody.etag);
    assert.equal(putBody.key_count, Object.keys(SAMPLE_PAIMON_DATA).length);

    // User B remains isolated
    const rB = await handleGetUserGenshin(new Request("https://colintan.dev/user/genshin"), env, userB, null, cors);
    const dB = await rB.json();
    assert.deepEqual(dB.data, {});

    // User A gets full data including passthrough `todos` key + 304 on ETag match
    const rA = await handleGetUserGenshin(new Request("https://colintan.dev/user/genshin"), env, userA, null, cors);
    const etag = rA.headers.get("ETag");
    const dA = await rA.json();
    assert.deepEqual(dA.data.todos, SAMPLE_PAIMON_DATA.todos);
    assert.equal(dA.data["wish-counter-character-event"].pulls[0].id, "venti");

    const r304 = await handleGetUserGenshin(
      new Request("https://colintan.dev/user/genshin", { headers: { "If-None-Match": etag } }),
      env,
      userA,
      null,
      cors
    );
    assert.equal(r304.status, 304);

    // User B DELETE does not touch User A; User A DELETE removes its KV key
    await handleDeleteUserGenshin(new Request("https://colintan.dev/user/genshin", { method: "DELETE" }), env, userB, null, cors);
    assert.ok(kv.store.has(`genshin:${userA.uid}`));

    const rDel = await handleDeleteUserGenshin(
      new Request("https://colintan.dev/user/genshin", { method: "DELETE" }),
      env,
      userA,
      null,
      cors
    );
    assert.equal(rDel.status, 200);
    assert.ok(!kv.store.has(`genshin:${userA.uid}`));
  });

  it("rejects prototype-pollution keys and malformed payloads", () => {
    const rawWithProto = JSON.parse('{"data":{"__proto__":{"x":1}}}');
    assert.ok(validateGenshinPayload(rawWithProto).error);

    const nestedCtor = { data: { achievement: { constructor: {} } } };
    assert.ok(validateGenshinPayload(nestedCtor).error);

    assert.ok(validateGenshinPayload({ data: [] }).error);
    assert.ok(validateGenshinPayload(null).error);

    // Real Paimon.moe passthrough keys (e.g. todos/furnishing) can nest >10 levels deep
    let deep16 = { ok: true };
    for (let i = 0; i < 15; i++) deep16 = { child: deep16 };
    assert.equal(validateGenshinPayload({ data: { todos: deep16 } }).error, undefined);

    // Still rejects pathological nesting (>32 levels)
    let deep40 = { ok: true };
    for (let i = 0; i < 40; i++) deep40 = { child: deep40 };
    assert.ok(validateGenshinPayload({ data: { todos: deep40 } }).error);
  });
});

describe("Cloudflare Worker /user/genshin/gacha-proxy anti-SSRF allowlist", () => {
  it("allows only official HoYoverse Global & China getGachaLog HTTPS endpoints", () => {
    const okGlobal = validateGachaLogUrl(
      "https://public-operation-hk4e-sg.hoyoverse.com/gacha_info/api/getGachaLog?authkey=abcdefghijklmnop1234&gacha_type=301"
    );
    assert.ok(okGlobal.url);

    const okChina = validateGachaLogUrl(
      "https://public-operation-hk4e.mihoyo.com/gacha_info/api/getGachaLog?authkey=abcdefghijklmnop1234&gacha_type=301"
    );
    assert.ok(okChina.url);

    for (const bad of [
      "http://public-operation-hk4e-sg.hoyoverse.com/gacha_info/api/getGachaLog?authkey=abcdefghijklmnop1234",
      "https://evil.example.com/gacha_info/api/getGachaLog?authkey=abcdefghijklmnop1234",
      "https://public-operation-hk4e-sg.hoyoverse.com/other/path?authkey=abcdefghijklmnop1234",
      "https://public-operation-hk4e-sg.hoyoverse.com:8443/gacha_info/api/getGachaLog?authkey=abcdefghijklmnop1234",
      "https://user:pass@public-operation-hk4e-sg.hoyoverse.com/gacha_info/api/getGachaLog?authkey=abcdefghijklmnop1234",
      "https://public-operation-hk4e-sg.hoyoverse.com/gacha_info/api/getGachaLog",
    ]) {
      assert.ok(validateGachaLogUrl(bad).error, `Expected SSRF allowlist rejection for: ${bad}`);
    }
  });

  it("forwards valid gacha log requests and returns private no-store JSON", async () => {
    const user = { uid: "c".repeat(64) };
    const cors = { "Access-Control-Allow-Origin": "https://colintan.dev" };
    let fetchedUrl = "";
    const mockFetch = async (url) => {
      fetchedUrl = url;
      return new Response(JSON.stringify({ retcode: 0, data: { list: [] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const target =
      "https://public-operation-hk4e-sg.hoyoverse.com/gacha_info/api/getGachaLog?authkey=abcdefghijklmnop1234&gacha_type=301";
    const req = new Request("https://colintan.dev/user/genshin/gacha-proxy", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: target }),
    });

    const resp = await handleGenshinGachaProxy(req, {}, user, null, cors, mockFetch);
    assert.equal(resp.status, 200);
    assert.equal(fetchedUrl, target);
    assert.match(resp.headers.get("Cache-Control") || "", /no-store/);
    const body = await resp.json();
    assert.equal(body.retcode, 0);
  });
});
