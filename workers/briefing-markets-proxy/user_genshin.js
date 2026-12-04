/**
 * Per-signed-in-user private Genshin Tracker storage (/user/genshin)
 * and strictly allowlisted HoYoverse Gacha Log CORS proxy (/user/genshin/gacha-proxy).
 *
 * - Stored per Google `uid` under `genshin:<uid>` in `USER_PREFS_KV`
 * - Losslessly stores the flat Paimon.moe local-data dictionary so round-trip
 *   imports/exports keep unrecognized Paimon.moe keys intact across devices
 * - Private responses: `Cache-Control: private, no-store` + ETag / 304 support
 * - Gacha proxy strictly allowlists HoYoverse getGachaLog endpoints only (anti-SSRF)
 */

import { sha256Hex } from "./auth.js";
import { authSecurityHeaders, checkSlidingRateLimit, readJsonBody } from "./user_state.js";

export const MAX_GENSHIN_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB (~15k+ pulls + passthrough keys)
export const MAX_GENSHIN_KEYS = 1000;
export const MAX_GENSHIN_DEPTH = 32;
export const MAX_PROXY_BODY_BYTES = 4096;

const GENSHIN_READ_WINDOW_SEC = 300;
const GENSHIN_READ_MAX = 60;
const GENSHIN_WRITE_WINDOW_SEC = 600;
const GENSHIN_WRITE_MAX = 15;
const GACHA_PROXY_WINDOW_SEC = 300;
const GACHA_PROXY_MAX = 240;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const ALLOWED_GACHA_HOSTS = new Set([
  "public-operation-hk4e-sg.hoyoverse.com",
  "public-operation-hk4e.mihoyo.com",
]);
export const ALLOWED_GACHA_PATH = "/gacha_info/api/getGachaLog";

function genshinKvKey(uid) {
  return `genshin:${uid}`;
}

function jsonResp(body, status, corsHeaders, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders,
      ...authSecurityHeaders(extraHeaders),
    },
  });
}

function checkNoForbiddenKeys(value, depth = 0) {
  if (depth > MAX_GENSHIN_DEPTH) {
    return "Payload nesting exceeds maximum allowed depth.";
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const err = checkNoForbiddenKeys(value[i], depth + 1);
      if (err) return err;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const k of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(k)) {
        return `Forbidden key "${k}" is not allowed.`;
      }
      const err = checkNoForbiddenKeys(value[k], depth + 1);
      if (err) return err;
    }
  }
  return null;
}

export function validateGenshinPayload(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "Payload must be a JSON object." };
  }
  for (const k of Object.keys(raw)) {
    if (FORBIDDEN_KEYS.has(k)) {
      return { error: `Forbidden key "${k}" in payload.` };
    }
  }
  const data = raw.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { error: "Field `data` must be a JSON object." };
  }

  const keys = Object.keys(data);
  if (keys.length > MAX_GENSHIN_KEYS) {
    return { error: `Exceeds maximum of ${MAX_GENSHIN_KEYS} top-level save keys.` };
  }

  const cleaned = Object.create(null);
  for (const k of keys) {
    if (typeof k !== "string" || !k || k.length > 128) {
      return { error: "Invalid top-level key in Genshin save data." };
    }
    if (FORBIDDEN_KEYS.has(k)) {
      return { error: `Forbidden key "${k}" is not allowed.` };
    }
    const err = checkNoForbiddenKeys(data[k], 1);
    if (err) return { error: err };
    cleaned[k] = data[k];
  }

  // Re-create as plain object for clean JSON serialization
  const plain = {};
  for (const k of keys) {
    plain[k] = cleaned[k];
  }

  return { data: plain };
}

export function validateGachaLogUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim() || rawUrl.length > 3072) {
    return { error: "Missing or invalid gacha log URL." };
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { error: "Malformed gacha log URL." };
  }

  if (parsed.protocol !== "https:") {
    return { error: "Only HTTPS gacha log URLs are allowed." };
  }
  if (parsed.port !== "" || parsed.username !== "" || parsed.password !== "") {
    return { error: "Credentials and custom ports are not allowed." };
  }
  if (!ALLOWED_GACHA_HOSTS.has(parsed.hostname.toLowerCase())) {
    return { error: "Host is not an allowlisted HoYoverse gacha API host." };
  }
  if (parsed.pathname !== ALLOWED_GACHA_PATH) {
    return { error: "Path must be /gacha_info/api/getGachaLog." };
  }
  const authkey = parsed.searchParams.get("authkey");
  if (!authkey || authkey.length < 16) {
    return { error: "Missing valid authkey parameter." };
  }

  return { url: parsed.toString() };
}

export async function handleGetUserGenshin(request, env, session, refreshed, corsHeaders) {
  if (!env?.USER_PREFS_KV) {
    return jsonResp({ error: "storage_unavailable", message: "USER_PREFS_KV not configured." }, 503, corsHeaders);
  }
  const rl = await checkSlidingRateLimit(
    `genshin-read:${session.uid}`,
    GENSHIN_READ_WINDOW_SEC,
    GENSHIN_READ_MAX
  );
  if (!rl.allowed) {
    return jsonResp(
      { error: "rate_limited", message: "Too many Genshin sync reads.", retry_after: rl.retryAfter },
      429,
      corsHeaders,
      { "Retry-After": String(rl.retryAfter) }
    );
  }

  const extraHeaders = {};
  if (refreshed?.token) extraHeaders["X-Refreshed-Token"] = refreshed.token;

  const raw = await env.USER_PREFS_KV.get(genshinKvKey(session.uid));
  if (!raw) {
    const empty = {
      schema_version: 1,
      updated_at: null,
      key_count: 0,
      data: {},
    };
    const etag = `"${await sha256Hex(JSON.stringify(empty))}"`;
    if (request.headers.get("If-None-Match") === etag) {
      return new Response(null, {
        status: 304,
        headers: { ...corsHeaders, ...authSecurityHeaders({ ...extraHeaders, ETag: etag }) },
      });
    }
    return jsonResp(empty, 200, corsHeaders, { ...extraHeaders, ETag: etag });
  }

  let stored;
  try {
    stored = JSON.parse(raw);
  } catch {
    stored = { schema_version: 1, updated_at: null, data: {} };
  }

  const data = stored?.data && typeof stored.data === "object" && !Array.isArray(stored.data) ? stored.data : {};
  const etag = stored?.etag ? `"${stored.etag}"` : `"${await sha256Hex(raw)}"`;
  if (request.headers.get("If-None-Match") === etag) {
    return new Response(null, {
      status: 304,
      headers: { ...corsHeaders, ...authSecurityHeaders({ ...extraHeaders, ETag: etag }) },
    });
  }

  return jsonResp(
    {
      schema_version: 1,
      updated_at: stored?.updated_at || null,
      key_count: Object.keys(data).length,
      data,
    },
    200,
    corsHeaders,
    { ...extraHeaders, ETag: etag }
  );
}

export async function handlePutUserGenshin(request, env, session, refreshed, corsHeaders) {
  if (!env?.USER_PREFS_KV) {
    return jsonResp({ error: "storage_unavailable", message: "USER_PREFS_KV not configured." }, 503, corsHeaders);
  }
  if (env.AUTH_SYNC_WRITES_ENABLED === "false") {
    return jsonResp(
      { error: "writes_disabled", message: "Cloud sync writes are temporarily disabled." },
      503,
      corsHeaders
    );
  }

  const rl = await checkSlidingRateLimit(
    `genshin-write:${session.uid}`,
    GENSHIN_WRITE_WINDOW_SEC,
    GENSHIN_WRITE_MAX
  );
  if (!rl.allowed) {
    return jsonResp(
      { error: "rate_limited", message: "Too many Genshin sync saves.", retry_after: rl.retryAfter },
      429,
      corsHeaders,
      { "Retry-After": String(rl.retryAfter) }
    );
  }

  const extraHeaders = {};
  if (refreshed?.token) extraHeaders["X-Refreshed-Token"] = refreshed.token;

  const parsed = await readJsonBody(request, MAX_GENSHIN_BODY_BYTES);
  if (parsed.error) {
    return jsonResp(
      { error: parsed.status === 413 ? "payload_too_large" : "invalid_json", message: parsed.error },
      parsed.status || 400,
      corsHeaders,
      extraHeaders
    );
  }

  const validated = validateGenshinPayload(parsed.data);
  if (validated.error) {
    return jsonResp({ error: "invalid_payload", message: validated.error }, 400, corsHeaders, extraHeaders);
  }

  const nowIso = new Date().toISOString();
  const contentHash = await sha256Hex(JSON.stringify(validated.data));
  const record = {
    schema_version: 1,
    updated_at: nowIso,
    etag: contentHash,
    data: validated.data,
  };
  const serialized = JSON.stringify(record);
  const byteLen = new TextEncoder().encode(serialized).byteLength;
  if (byteLen > MAX_GENSHIN_BODY_BYTES) {
    return jsonResp(
      { error: "payload_too_large", message: "Serialized Genshin data exceeds 2 MiB limit." },
      413,
      corsHeaders,
      extraHeaders
    );
  }

  await env.USER_PREFS_KV.put(genshinKvKey(session.uid), serialized);

  return jsonResp(
    {
      ok: true,
      schema_version: 1,
      updated_at: nowIso,
      key_count: Object.keys(validated.data).length,
      bytes: byteLen,
      etag: `"${contentHash}"`,
    },
    200,
    corsHeaders,
    { ...extraHeaders, ETag: `"${contentHash}"` }
  );
}

export async function handleDeleteUserGenshin(request, env, session, refreshed, corsHeaders) {
  if (!env?.USER_PREFS_KV) {
    return jsonResp({ error: "storage_unavailable", message: "USER_PREFS_KV not configured." }, 503, corsHeaders);
  }
  const extraHeaders = {};
  if (refreshed?.token) extraHeaders["X-Refreshed-Token"] = refreshed.token;
  await env.USER_PREFS_KV.delete(genshinKvKey(session.uid));
  return jsonResp({ ok: true, deleted: true }, 200, corsHeaders, extraHeaders);
}

export async function handleGenshinGachaProxy(
  request,
  env,
  session,
  refreshed,
  corsHeaders,
  fetchImpl = fetch
) {
  const rl = await checkSlidingRateLimit(
    `genshin-gacha-proxy:${session.uid}`,
    GACHA_PROXY_WINDOW_SEC,
    GACHA_PROXY_MAX
  );
  if (!rl.allowed) {
    return jsonResp(
      { error: "rate_limited", message: "Too many gacha log proxy requests.", retry_after: rl.retryAfter },
      429,
      corsHeaders,
      { "Retry-After": String(rl.retryAfter) }
    );
  }

  const extraHeaders = {};
  if (refreshed?.token) extraHeaders["X-Refreshed-Token"] = refreshed.token;

  const parsed = await readJsonBody(request, MAX_PROXY_BODY_BYTES);
  if (parsed.error) {
    return jsonResp(
      { error: parsed.status === 413 ? "payload_too_large" : "invalid_json", message: parsed.error },
      parsed.status || 400,
      corsHeaders,
      extraHeaders
    );
  }

  const validated = validateGachaLogUrl(parsed.data?.url);
  if (validated.error) {
    return jsonResp({ error: "invalid_url", message: validated.error }, 400, corsHeaders, extraHeaders);
  }

  try {
    const upstream = await fetchImpl(validated.url, {
      method: "GET",
      redirect: "error",
      headers: {
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0",
      },
    });
    const text = await upstream.text();
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      return jsonResp(
        { error: "upstream_invalid_json", message: "HoYoverse API did not return valid JSON." },
        502,
        corsHeaders,
        extraHeaders
      );
    }
    return jsonResp(payload, upstream.ok ? 200 : upstream.status, corsHeaders, extraHeaders);
  } catch {
    return jsonResp(
      { error: "upstream_fetch_failed", message: "Failed to contact HoYoverse gacha log API." },
      502,
      corsHeaders,
      extraHeaders
    );
  }
}
