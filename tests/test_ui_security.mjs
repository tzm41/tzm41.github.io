import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { escapeHtml, safeUrl, sanitizeHttpUrl } from "../shared/utils.js";
import { lookupSourceBias, renderSourceChip } from "../shared/ui.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function collectSourceNames(obj, out = new Set()) {
  if (Array.isArray(obj)) {
    for (const item of obj) collectSourceNames(item, out);
  } else if (obj && typeof obj === "object") {
    if (Array.isArray(obj.sources)) {
      for (const s of obj.sources) {
        if (s && typeof s === "object" && typeof s.name === "string" && s.name.trim()) {
          out.add(s.name.trim());
        }
      }
    }
    for (const v of Object.values(obj)) {
      if (v && typeof v === "object") collectSourceNames(v, out);
    }
  }
  return out;
}

describe("HTML escaping & URL sanitization", () => {
  it("escapes all HTML special characters", () => {
    assert.equal(
      escapeHtml(`<script>alert("x" & 'y')</script>`),
      "&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;"
    );
    assert.equal(escapeHtml(null), "");
    assert.equal(escapeHtml(undefined), "");
  });

  it("safeUrl allows safe http/https URLs and blocks dangerous schemes and credentials", () => {
    assert.equal(safeUrl("https://colintan.dev/briefing/"), "https://colintan.dev/briefing/");
    assert.equal(safeUrl("http://example.com/a?b=1"), "http://example.com/a?b=1");
    assert.equal(safeUrl("javascript:alert(1)"), "#");
    assert.equal(safeUrl("data:text/html,<script>alert(1)</script>"), "#");
    assert.equal(safeUrl("vbscript:msgbox(1)"), "#");
    assert.equal(safeUrl("https://user:pass@example.com/secret"), "#");
    assert.equal(safeUrl("https://example.com/" + "a".repeat(2500)), "#");
  });

  it("sanitizeHttpUrl rejects unsafe schemes, credentials, and overlong URLs", () => {
    assert.equal(sanitizeHttpUrl("https://example.com/article"), "https://example.com/article");
    assert.equal(sanitizeHttpUrl("javascript:void(0)"), "");
    assert.equal(sanitizeHttpUrl("https://alice:pw@example.com/"), "");
    assert.equal(sanitizeHttpUrl("https://example.com/" + "x".repeat(400)), "");
  });
});

describe("Source bias ratings coverage", () => {
  it("renders rated badges and explicit Unrated fallback chips", () => {
    const rated = lookupSourceBias("Reuters");
    assert.ok(rated, "Reuters should be rated");
    assert.match(rated.text, /Center/);

    const unratedChip = renderSourceChip({ name: "Totally Unknown Gazette", url: "https://example.com" });
    assert.match(unratedChip, /data-bias="Source · Unrated"/);
    assert.match(unratedChip, /Totally Unknown Gazette/);
  });

  it("rates every source in briefing/data/latest.json and weekly/data/latest.json", () => {
    for (const rel of ["briefing/data/latest.json", "weekly/data/latest.json"]) {
      const payload = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), "utf8"));
      const names = [...collectSourceNames(payload)];
      const unrated = names.filter((n) => !lookupSourceBias(n));
      assert.deepEqual(unrated, [], `Found unrated sources in ${rel}: ${unrated.join(", ")}`);
    }
  });
});

describe("CSP & repository security hygiene", () => {
  const HTML_PAGES = [
    "index.html",
    "briefing/index.html",
    "weekly/index.html",
    "bookmarks/index.html",
    "transit/index.html",
  ];
  const FORBIDDEN_ORIGINS = [
    "briefing-markets-proxy.tzm41.workers.dev",
    "corsproxy.io",
    "api.allorigins.win",
    "query1.finance.yahoo.com",
  ];

  it("enforces tightened CSP without dead or untrusted CORS proxy origins", () => {
    for (const rel of HTML_PAGES) {
      const html = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      const cspMatch = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
      assert.ok(cspMatch, `${rel} must define a Content-Security-Policy meta tag`);
      const csp = cspMatch[1];
      for (const bad of FORBIDDEN_ORIGINS) {
        assert.ok(!csp.includes(bad), `${rel} CSP must not include ${bad}`);
      }
    }
  });

  it("briefing/markets.js contains no public CORS relay fallbacks", () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, "briefing/markets.js"), "utf8");
    for (const bad of ["corsproxy.io", "allorigins.win", "query1.finance.yahoo.com"]) {
      assert.ok(!src.includes(bad), `briefing/markets.js must not reference ${bad}`);
    }
  });

  it(".gitignore excludes Wrangler build caches", () => {
    const gitignore = fs.readFileSync(path.join(REPO_ROOT, ".gitignore"), "utf8");
    assert.match(gitignore, /^\.wrangler\/$/m);
    assert.match(gitignore, /^workers\/\*\*\/\.wrangler\/$/m);
  });
});
