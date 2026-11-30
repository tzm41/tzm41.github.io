/**
 * Per-signed-in-user private Travel Logbook storage (/user/travel)
 * - Stored per Google `uid` under `travel:<uid>` in `USER_PREFS_KV`
 * - Zero PII accepted: strictly rejects PNR, eTicketNo, qrCode, barcode, orderNo, passengerName
 * - Private responses: `Cache-Control: private, no-store` + ETag / 304 support
 */

import { sha256Hex } from "./auth.js";
import { authSecurityHeaders, checkSlidingRateLimit, readJsonBody } from "./user_state.js";

export const MAX_TRAVEL_BODY_BYTES = 262144; // 256 KiB (~2000 normalized trips)
export const MAX_TRAVEL_TRIPS = 2000;

const TRAVEL_READ_WINDOW_SEC = 300;
const TRAVEL_READ_MAX = 60;
const TRAVEL_WRITE_WINDOW_SEC = 600;
const TRAVEL_WRITE_MAX = 20;

const VALID_MODES = new Set(["flight", "rail", "commuter", "ferry"]);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DT_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const FORBIDDEN_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "pnr",
  "eticketno",
  "e_ticket_no",
  "qrcode",
  "qr_code",
  "barcode",
  "orderno",
  "order_no",
  "ticketno",
  "ticket_no",
  "passengername",
  "passenger_name",
  "calendareventid",
  "walletpassserialno",
]);

const ALLOWED_TRIP_KEYS = new Set([
  "id",
  "mode",
  "date",
  "carrier",
  "carrier_icao",
  "carrier_name",
  "number",
  "from_code",
  "from_name",
  "from_country",
  "from_lon",
  "from_lat",
  "to_code",
  "to_name",
  "to_country",
  "to_lon",
  "to_lat",
  "dep_sched",
  "dep_actual",
  "arr_sched",
  "arr_actual",
  "dep_delay_min",
  "distance_km",
  "vehicle",
  "reg",
  "cabin",
  "seat",
  "seat_pos",
  "car",
  "price_currency",
  "price_amount",
  "points",
  "points_program",
  "reason",
  "notes",
  "status",
  "sources",
]);

function travelKvKey(uid) {
  return `travel:${uid}`;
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

function cleanStr(val, maxLen = 160) {
  if (val === undefined || val === null) return "";
  const s = String(val).trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function cleanNum(val, min, max) {
  if (val === undefined || val === null || val === "") return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return Math.round(n * 10000) / 10000;
}

export function validateTravelPayload(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "Payload must be a JSON object." };
  }
  for (const k of Object.keys(raw)) {
    if (FORBIDDEN_KEYS.has(k.toLowerCase())) {
      return { error: `Forbidden key in travel payload: ${k}` };
    }
  }
  if (!Array.isArray(raw.trips)) {
    return { error: "Field `trips` must be an array." };
  }
  if (raw.trips.length > MAX_TRAVEL_TRIPS) {
    return { error: `Exceeds maximum of ${MAX_TRAVEL_TRIPS} trips.` };
  }

  const seenIds = new Set();
  const normalized = [];

  for (let i = 0; i < raw.trips.length; i++) {
    const item = raw.trips[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { error: `Trip at index ${i} must be an object.` };
    }

    for (const k of Object.keys(item)) {
      const low = k.toLowerCase();
      if (FORBIDDEN_KEYS.has(low)) {
        return { error: `PII/forbidden field "${k}" is not allowed in stored travel data.` };
      }
      if (!ALLOWED_TRIP_KEYS.has(k)) {
        return { error: `Unsupported trip field "${k}" at index ${i}.` };
      }
    }

    const id = cleanStr(item.id, 120);
    if (!id || seenIds.has(id)) {
      return { error: `Missing or duplicate trip id at index ${i}.` };
    }
    seenIds.add(id);

    const mode = cleanStr(item.mode, 20);
    if (!VALID_MODES.has(mode)) {
      return { error: `Invalid trip mode "${mode}" at index ${i}.` };
    }

    const date = cleanStr(item.date, 10);
    if (!DATE_RE.test(date)) {
      return { error: `Invalid trip date "${date}" at index ${i}.` };
    }

    const fromLon = cleanNum(item.from_lon, -180, 180);
    const fromLat = cleanNum(item.from_lat, -90, 90);
    const toLon = cleanNum(item.to_lon, -180, 180);
    const toLat = cleanNum(item.to_lat, -90, 90);

    const trip = {
      id,
      mode,
      date,
      carrier: cleanStr(item.carrier, 48),
      number: cleanStr(item.number, 40),
      from_code: cleanStr(item.from_code, 24),
      from_name: cleanStr(item.from_name, 96),
      from_country: cleanStr(item.from_country, 8),
      to_code: cleanStr(item.to_code, 24),
      to_name: cleanStr(item.to_name, 96),
      to_country: cleanStr(item.to_country, 8),
    };

    if (fromLon !== null && fromLat !== null) {
      trip.from_lon = fromLon;
      trip.from_lat = fromLat;
    }
    if (toLon !== null && toLat !== null) {
      trip.to_lon = toLon;
      trip.to_lat = toLat;
    }

    for (const dtKey of ["dep_sched", "dep_actual", "arr_sched", "arr_actual"]) {
      const v = cleanStr(item[dtKey], 32);
      if (v && ISO_DT_RE.test(v)) trip[dtKey] = v;
    }

    const delay = cleanNum(item.dep_delay_min, -1440, 10080);
    if (delay !== null) trip.dep_delay_min = Math.round(delay);

    const dist = cleanNum(item.distance_km, 0, 25000);
    if (dist !== null) trip.distance_km = Math.round(dist * 10) / 10;

    for (const [k, maxLen] of [
      ["carrier_icao", 12],
      ["carrier_name", 64],
      ["vehicle", 64],
      ["reg", 24],
      ["cabin", 32],
      ["seat", 16],
      ["seat_pos", 16],
      ["car", 16],
      ["price_currency", 8],
      ["points_program", 40],
      ["reason", 24],
      ["notes", 400],
      ["status", 24],
    ]) {
      const v = cleanStr(item[k], maxLen);
      if (v) trip[k] = v;
    }

    const price = cleanNum(item.price_amount, 0, 10000000);
    if (price !== null && price > 0) trip.price_amount = Math.round(price * 100) / 100;

    const pts = cleanNum(item.points, 0, 10000000);
    if (pts !== null && pts > 0) trip.points = Math.round(pts);

    if (Array.isArray(item.sources)) {
      const srcs = item.sources
        .map((s) => cleanStr(s, 24))
        .filter(Boolean)
        .slice(0, 6);
      if (srcs.length) trip.sources = srcs;
    }

    normalized.push(trip);
  }

  // Sort newest first deterministically
  normalized.sort((a, b) => {
    const ka = a.dep_sched || a.date;
    const kb = b.dep_sched || b.date;
    return kb.localeCompare(ka) || a.id.localeCompare(b.id);
  });

  return {
    data: {
      schema_version: 1,
      updated_at: new Date().toISOString(),
      trips: normalized,
    },
  };
}

export async function handleGetUserTravel(request, env, session, refreshed, corsHeaders) {
  if (!env?.USER_PREFS_KV) {
    return jsonResp({ error: "kv_unavailable" }, 503, corsHeaders);
  }

  const rl = await checkSlidingRateLimit(`travel:r:${session.uid}`, TRAVEL_READ_MAX, TRAVEL_READ_WINDOW_SEC);
  if (!rl.allowed) {
    return jsonResp({ error: "rate_limited" }, 429, corsHeaders, { "Retry-After": String(rl.retryAfterSec) });
  }

  const raw = await env.USER_PREFS_KV.get(travelKvKey(session.uid), "text");
  const payload = raw
    ? JSON.parse(raw)
    : { schema_version: 1, updated_at: null, trips: [] };

  const bodyStr = JSON.stringify({
    schema_version: 1,
    updated_at: payload.updated_at || null,
    trip_count: Array.isArray(payload.trips) ? payload.trips.length : 0,
    trips: Array.isArray(payload.trips) ? payload.trips : [],
  });
  const etag = `"${(await sha256Hex(bodyStr)).slice(0, 24)}"`;

  const extra = { ETag: etag };
  if (refreshed?.token) extra["X-Refreshed-Token"] = refreshed.token;

  const inm = request.headers.get("If-None-Match");
  if (inm && inm === etag) {
    return new Response(null, {
      status: 304,
      headers: { ...corsHeaders, ...authSecurityHeaders(extra) },
    });
  }

  return new Response(bodyStr, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders,
      ...authSecurityHeaders(extra),
    },
  });
}

export async function handlePutUserTravel(request, env, session, refreshed, corsHeaders) {
  if (!env?.USER_PREFS_KV) {
    return jsonResp({ error: "kv_unavailable" }, 503, corsHeaders);
  }
  if (env.AUTH_SYNC_WRITES_ENABLED === "false") {
    return jsonResp({ error: "writes_disabled" }, 503, corsHeaders);
  }

  const rl = await checkSlidingRateLimit(`travel:w:${session.uid}`, TRAVEL_WRITE_MAX, TRAVEL_WRITE_WINDOW_SEC);
  if (!rl.allowed) {
    return jsonResp({ error: "rate_limited" }, 429, corsHeaders, { "Retry-After": String(rl.retryAfterSec) });
  }

  const bodyResult = await readJsonBody(request, MAX_TRAVEL_BODY_BYTES);
  if (bodyResult.error) {
    return jsonResp({ error: bodyResult.code || "invalid_body", message: bodyResult.error }, bodyResult.status || 400, corsHeaders);
  }

  const validated = validateTravelPayload(bodyResult.data);
  if (validated.error) {
    return jsonResp({ error: "validation_failed", message: validated.error }, 400, corsHeaders);
  }

  const serialized = JSON.stringify(validated.data);
  if (serialized.length > MAX_TRAVEL_BODY_BYTES) {
    return jsonResp({ error: "payload_too_large", message: "Normalized travel log exceeds 256 KiB limit." }, 413, corsHeaders);
  }

  await env.USER_PREFS_KV.put(travelKvKey(session.uid), serialized);

  const responsePayload = {
    schema_version: 1,
    updated_at: validated.data.updated_at,
    trip_count: validated.data.trips.length,
    trips: validated.data.trips,
  };
  const etag = `"${(await sha256Hex(JSON.stringify(responsePayload))).slice(0, 24)}"`;
  const extra = { ETag: etag };
  if (refreshed?.token) extra["X-Refreshed-Token"] = refreshed.token;

  return jsonResp(
    {
      ok: true,
      updated_at: validated.data.updated_at,
      trip_count: validated.data.trips.length,
      etag,
    },
    200,
    corsHeaders,
    extra
  );
}

export async function handleDeleteUserTravel(request, env, session, refreshed, corsHeaders) {
  if (!env?.USER_PREFS_KV) {
    return jsonResp({ error: "kv_unavailable" }, 503, corsHeaders);
  }

  const rl = await checkSlidingRateLimit(`travel:w:${session.uid}`, TRAVEL_WRITE_MAX, TRAVEL_WRITE_WINDOW_SEC);
  if (!rl.allowed) {
    return jsonResp({ error: "rate_limited" }, 429, corsHeaders, { "Retry-After": String(rl.retryAfterSec) });
  }

  await env.USER_PREFS_KV.delete(travelKvKey(session.uid));
  const extra = {};
  if (refreshed?.token) extra["X-Refreshed-Token"] = refreshed.token;
  return jsonResp({ ok: true, trip_count: 0 }, 200, corsHeaders, extra);
}
