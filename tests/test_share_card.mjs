import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { layoutLines, splitToUnits } from "../shared/share-card.js";

function makeMockCtx(charWidth = 10) {
  return {
    font: "",
    measureText(str) {
      return { width: String(str).length * charWidth };
    },
  };
}

function lineToText(line) {
  return line
    .map((u) => {
      if (u.type === "space") return " ";
      if (u.type === "group") {
        return u.parts.map((p) => (p.type === "text" ? p.text : `[${p.type}]`)).join("");
      }
      return u.type === "text" ? u.text : `[${u.type}]`;
    })
    .join("");
}

const SPEC = { family: "Inter", size: 15, weight: 400, lineHeight: 22 };

describe("share-card line wrapping", () => {
  it("keeps trailing period attached to an adjacent styled word instead of starting a new line", () => {
    const tokens = [
      { type: "text", text: "options to unseat", bold: true, italic: false },
      { type: "space", bold: true, italic: false },
      { type: "text", text: "Benjamin Netanyahu", bold: true, italic: true },
      { type: "text", text: ".", bold: false, italic: false },
    ];
    const ctx = makeMockCtx(10);
    // "options to unseat Benjamin Netanyahu" = 36 chars (360px); "." pushes it to 370px.
    // With maxWidth = 365, "Netanyahu." must wrap together so "." never starts a line.
    const lines = layoutLines(ctx, tokens, 365, SPEC, new Map()).map(lineToText);
    assert.deepEqual(lines, ["options to unseat Benjamin", "Netanyahu."]);
  });

  it("keeps possessive suffix attached to an italicized entity name", () => {
    const tokens = [
      { type: "text", text: "Naftali Bennett", bold: true, italic: true },
      { type: "text", text: "'s", bold: true, italic: false },
      { type: "space", bold: true, italic: false },
      { type: "text", text: "Ultimatum", bold: true, italic: false },
    ];
    const ctx = makeMockCtx(10);
    // "Naftali Bennett" = 150px, "'s" = 20px -> 170px; maxWidth = 160 forces "Bennett's" together.
    const lines = layoutLines(ctx, tokens, 160, SPEC, new Map()).map(lineToText);
    assert.deepEqual(lines, ["Naftali", "Bennett's", "Ultimatum"]);
  });

  it("keeps inline icon + styled word + trailing punctuation in a single unit", () => {
    const tokens = [
      { type: "icon", kind: "flag", src: "/flag.svg", w: 16, h: 12 },
      { type: "text", text: "Israeli", bold: true, italic: false },
      { type: "text", text: ".", bold: false, italic: false },
    ];
    const units = splitToUnits(tokens);
    assert.equal(units.length, 1);
    assert.equal(units[0].type, "group");
    assert.equal(units[0].parts.length, 3);
  });

  it("prevents CJK closing punctuation at line start and opening brackets at line end", () => {
    const tokens = [{ type: "text", text: "测试（中文），结束。", bold: false, italic: false }];
    const ctx = makeMockCtx(10);
    // Width 50 fits 5 chars: "测试" (2) + "（中" (2) = 4; "文），" = 3 -> wraps so "），" stays with "文"
    const lines = layoutLines(ctx, tokens, 50, SPEC, new Map()).map(lineToText);
    for (const line of lines) {
      assert.doesNotMatch(line, /^[，。）]/, `Line should not start with closing punctuation: ${line}`);
      assert.doesNotMatch(line, /（$/, `Line should not end with opening bracket: ${line}`);
    }
    assert.equal(lines.join(""), "测试（中文），结束。");
  });

  it("allows breaking after em-dashes and internal hyphens while keeping negative numbers intact", () => {
    const tokens = [
      { type: "text", text: "ultimatum—alongside ultra-Orthodox -3.2%", bold: false, italic: false },
    ];
    const units = splitToUnits(tokens)
      .filter((u) => u.type !== "space")
      .map((u) => lineToText([u]));
    assert.deepEqual(units, ["ultimatum—", "alongside", "ultra-", "Orthodox", "-3.2%"]);
  });
});
