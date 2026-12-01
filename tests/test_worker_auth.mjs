import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  isFamilyEmail,
  maybeRefreshSession,
  mintSessionToken,
  verifySessionToken,
} from "../workers/briefing-markets-proxy/auth.js";

const TEST_ENV = {
  SESSION_SECRET: "0123456789abcdef0123456789abcdef",
  FAMILY_TREE_EMAILS: "alice@example.com, Bob@Example.com ",
};

describe("Cloudflare Worker family-tree allowlist & session JWT", () => {
  it("matches FAMILY_TREE_EMAILS case-insensitively and fails closed when unset", () => {
    assert.equal(isFamilyEmail("alice@example.com", TEST_ENV), true);
    assert.equal(isFamilyEmail("ALICE@EXAMPLE.COM", TEST_ENV), true);
    assert.equal(isFamilyEmail(" bob@example.com ", TEST_ENV), true);
    assert.equal(isFamilyEmail("eve@example.com", TEST_ENV), false);
    assert.equal(isFamilyEmail("", TEST_ENV), false);
    assert.equal(isFamilyEmail("alice@example.com", {}), false);
  });

  it("mints, verifies, and refreshes session JWT preserving family flag with zero email PII", async () => {
    const uid = "a".repeat(64);
    const now = 1_750_000_000;
    const minted = await mintSessionToken(
      { uid, name: "Alice", picture: "", family: true },
      TEST_ENV,
      now
    );

    assert.equal(minted.payload.family, true);
    assert.equal("email" in minted.payload, false);

    const verified = await verifySessionToken(minted.token, TEST_ENV, now + 60);
    assert.equal(verified.family, true);

    // Refresh when remaining TTL < 7 days
    const refreshNow = verified.exp - 3 * 24 * 60 * 60;
    const refreshed = await maybeRefreshSession(verified, TEST_ENV, refreshNow);
    assert.ok(refreshed?.token);
    const verifiedRefreshed = await verifySessionToken(refreshed.token, TEST_ENV, refreshNow + 10);
    assert.equal(verifiedRefreshed.family, true);

    // Non-family user has family === false and omits claim from payload
    const regular = await mintSessionToken(
      { uid, name: "Eve", picture: "", family: false },
      TEST_ENV,
      now
    );
    assert.equal("family" in regular.payload, false);
    const verifiedRegular = await verifySessionToken(regular.token, TEST_ENV, now + 60);
    assert.equal(verifiedRegular.family, false);
  });
});
