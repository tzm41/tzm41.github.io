/**
 * Private Per-User Travel Store (/user/travel)
 * - Syncs strictly with authenticated `colintan.dev/user/travel` (Cloudflare Worker KV per Google `uid`)
 * - Never writes private travel logs to shared unauthenticated storage
 * - Includes an explicit localhost-only preview store when testing on 127.0.0.1 without a live Worker
 */

import { authorizedFetch, getUser, isSignedIn } from "../shared/auth.js";

const LOCAL_DEV_KEY = "transit-dev-travel-preview-v1";

function isLocalhostDev() {
  return location.hostname === "127.0.0.1" || location.hostname === "localhost";
}

export function createTravelStore() {
  let trips = [];
  let updatedAt = null;
  let etag = "";
  let loadedForUid = null;
  let listeners = new Set();

  function notify() {
    const snapshot = { trips: [...trips], updatedAt, loadedForUid };
    listeners.forEach((fn) => {
      try {
        fn(snapshot);
      } catch {
        // isolate subscriber errors
      }
    });
  }

  return {
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getTrips() {
      return trips;
    },
    getUpdatedAt() {
      return updatedAt;
    },
    resetMemory() {
      trips = [];
      updatedAt = null;
      etag = "";
      loadedForUid = null;
      notify();
    },
    async load({ force = false } = {}) {
      if (!isSignedIn()) {
        this.resetMemory();
        return { ok: false, reason: "signed_out" };
      }
      const uid = getUser()?.uid || "local";
      if (!force && loadedForUid === uid) {
        return { ok: true, trips };
      }

      if (isLocalhostDev() && uid === "dev-preview") {
        try {
          const raw = sessionStorage.getItem(LOCAL_DEV_KEY);
          const parsed = raw ? JSON.parse(raw) : { trips: [], updated_at: null };
          trips = Array.isArray(parsed.trips) ? parsed.trips : [];
          updatedAt = parsed.updated_at || null;
          loadedForUid = uid;
          notify();
          return { ok: true, trips };
        } catch {
          trips = [];
          loadedForUid = uid;
          notify();
          return { ok: true, trips };
        }
      }

      const headers = {};
      if (!force && etag) headers["If-None-Match"] = etag;
      const resp = await authorizedFetch("/user/travel", { method: "GET", headers });
      if (resp.status === 304) {
        loadedForUid = uid;
        return { ok: true, trips };
      }
      if (!resp.ok) {
        return { ok: false, status: resp.status };
      }
      const data = await resp.json();
      etag = resp.headers.get("ETag") || "";
      trips = Array.isArray(data.trips) ? data.trips : [];
      updatedAt = data.updated_at || null;
      loadedForUid = uid;
      notify();
      return { ok: true, trips };
    },
    async save(nextTrips) {
      if (!isSignedIn()) {
        throw new Error("Sign in to save your travel log.");
      }
      const uid = getUser()?.uid || "local";

      if (isLocalhostDev() && uid === "dev-preview") {
        trips = [...nextTrips];
        updatedAt = new Date().toISOString();
        loadedForUid = uid;
        sessionStorage.setItem(LOCAL_DEV_KEY, JSON.stringify({ trips, updated_at: updatedAt }));
        notify();
        return { ok: true, trip_count: trips.length, updated_at: updatedAt };
      }

      const resp = await authorizedFetch("/user/travel", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ schema_version: 1, trips: nextTrips }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data.message || data.error || `Save failed (${resp.status})`);
      }
      etag = data.etag || resp.headers.get("ETag") || "";
      trips = [...nextTrips];
      updatedAt = data.updated_at || new Date().toISOString();
      loadedForUid = uid;
      notify();
      return data;
    },
    async clearAll() {
      if (!isSignedIn()) return { ok: false };
      const uid = getUser()?.uid || "local";

      if (isLocalhostDev() && uid === "dev-preview") {
        sessionStorage.removeItem(LOCAL_DEV_KEY);
        trips = [];
        updatedAt = null;
        notify();
        return { ok: true };
      }

      const resp = await authorizedFetch("/user/travel", { method: "DELETE" });
      if (!resp.ok) {
        throw new Error(`Clear failed (${resp.status})`);
      }
      trips = [];
      updatedAt = null;
      etag = "";
      notify();
      return { ok: true };
    },
  };
}
