/**
 * High-DPI Canvas Share-Card Image Renderer (2x Retina PNG)
 *
 * Walks an already-rendered briefing card DOM (Daily, Weekly, Local EN/ZH,
 * Positive, Around the World, or Bookmarks) to preserve bolding, italics,
 * company logos, country flags, and US party badges, and draws a crisp
 * theme-matched PNG without external dependencies or canvas CORS tainting.
 */

const CARD_LOGICAL_W = 600;
const OUTER_PAD = 24;
const CARD_PAD_X = 28;
const CARD_PAD_Y = 26;
const DPR = 2;
const ICON_TIMEOUT_MS = 900;

const CJK_CHAR_RE = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;
const SKIP_EL_SEL =
  ".bookmark-btn, .share-btn, .tts-btn, .card-toggle-btn, .bm-lang-btn, .geo-fact-close, .sentiment-gauge";

function cssVar(name, fallback) {
  if (typeof document === "undefined") return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function getThemePalette() {
  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  return {
    isDark,
    outerBg: cssVar("--bg", isDark ? "#161b24" : "#faf8f5"),
    cardBg: cssVar("--surface", isDark ? "#1d2430" : "#ffffff"),
    calloutBg: cssVar("--surface-subtle", isDark ? "#232c3b" : "#f4f1ec"),
    border: cssVar("--border", isDark ? "#2b3546" : "#e5e0d8"),
    ink: cssVar("--ink", isDark ? "#edf1f7" : "#1c1917"),
    inkSecondary: cssVar("--ink-secondary", isDark ? "#b8c3d4" : "#44403c"),
    inkMuted: cssVar("--ink-muted", isDark ? "#8b98ad" : "#78716c"),
    accent: cssVar("--accent", isDark ? "#e06c53" : "#c44530"),
    accentSoft: cssVar("--accent-soft", isDark ? "rgba(224, 108, 83, 0.16)" : "rgba(196, 69, 48, 0.1)"),
  };
}

function toCorsSafeIconUrl(rawSrc) {
  const src = String(rawSrc || "").trim();
  if (!src) return "";
  try {
    const base = typeof window !== "undefined" ? window.location.href : "https://colintan.dev/";
    const u = new URL(src, base);
    if (u.hostname === "www.google.com" && u.pathname === "/s2/favicons") {
      const domain = (u.searchParams.get("domain") || "").trim().toLowerCase();
      if (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
        return `/logo?domain=${encodeURIComponent(domain)}`;
      }
      return "";
    }
  } catch {
    return "";
  }
  return src;
}

function extractRichTokens(rootEl) {
  const tokens = [];
  if (!rootEl) return tokens;

  const walk = (node, style) => {
    if (node.nodeType === 3) {
      const txt = node.nodeValue || "";
      if (txt) tokens.push({ type: "text", text: txt, bold: style.bold, italic: style.italic });
      return;
    }
    if (node.nodeType !== 1) return;
    if (node.matches?.(SKIP_EL_SEL)) return;

    if (node.tagName === "IMG") {
      if (node.style?.display === "none") return;
      const isFlag = node.classList.contains("inline-flag-icon");
      const isLogo = node.classList.contains("inline-logo");
      if (isFlag || isLogo) {
        const src = toCorsSafeIconUrl(node.getAttribute("src") || node.src);
        if (src) {
          tokens.push({
            type: "icon",
            kind: isFlag ? "flag" : "logo",
            src,
            w: isFlag ? 16 : 14,
            h: isFlag ? 12 : 14,
          });
        }
      }
      return;
    }

    if (node.tagName === "SVG" && node.classList.contains("inline-party-icon")) {
      const partyEl = node.closest(".party-mention");
      const party = partyEl?.classList.contains("gop") ? "gop" : "dem";
      tokens.push({ type: "party", party, w: 14, h: 14 });
      return;
    }

    const nextStyle = {
      bold: style.bold || node.tagName === "STRONG" || node.tagName === "B",
      italic: style.italic || node.tagName === "EM" || node.tagName === "I",
    };
    for (const child of node.childNodes) {
      walk(child, nextStyle);
    }
  };

  walk(rootEl, { bold: false, italic: false });
  return tokens;
}

function splitTextIntoAtoms(text, bold, italic) {
  const atoms = [];
  let buf = "";
  const flush = () => {
    if (!buf) return;
    atoms.push({ type: "text", text: buf, bold, italic });
    buf = "";
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      flush();
      if (!atoms.length || atoms[atoms.length - 1].type !== "space") {
        atoms.push({ type: "space", text: " ", bold, italic });
      }
    } else if (CJK_CHAR_RE.test(ch)) {
      flush();
      atoms.push({ type: "text", text: ch, bold, italic });
    } else {
      buf += ch;
    }
  }
  flush();
  return atoms;
}

function buildInlineUnits(tokens) {
  // Flatten into atoms, then glue each icon/party badge to its immediately following text atom
  const atoms = [];
  for (const t of tokens) {
    if (t.type === "text") {
      atoms.push(...splitTextIntoAtoms(t.text, t.bold, t.italic));
    } else {
      atoms.push(t);
    }
  }

  // Trim leading/trailing spaces
  while (atoms.length && atoms[0].type === "space") atoms.shift();
  while (atoms.length && atoms[atoms.length - 1].type === "space") atoms.pop();

  const units = [];
  let i = 0;
  while (i < atoms.length) {
    const a = atoms[i];
    if ((a.type === "icon" || a.type === "party") && i + 1 < atoms.length && atoms[i + 1].type === "text") {
      units.push({ type: "group", parts: [a, atoms[i + 1]] });
      i += 2;
    } else {
      units.push(a);
      i += 1;
    }
  }
  return units;
}

function fontFor(baseSize, family, { bold = false, italic = false, baseWeight = 400 } = {}) {
  const weight = bold ? 700 : baseWeight;
  const style = italic ? "italic " : "";
  return `${style}${weight} ${baseSize}px ${family}`;
}

function measureUnit(ctx, unit, fontSpec, iconMap) {
  const gap = 4;
  if (unit.type === "space") {
    ctx.font = fontFor(fontSpec.size, fontSpec.family, { baseWeight: fontSpec.weight });
    return ctx.measureText(" ").width;
  }
  if (unit.type === "text") {
    ctx.font = fontFor(fontSpec.size, fontSpec.family, {
      bold: unit.bold,
      italic: unit.italic,
      baseWeight: fontSpec.weight,
    });
    return ctx.measureText(unit.text).width;
  }
  if (unit.type === "party") {
    return unit.w + gap;
  }
  if (unit.type === "icon") {
    return iconMap.has(unit.src) ? unit.w + gap : 0;
  }
  if (unit.type === "group") {
    let w = 0;
    for (const p of unit.parts) {
      w += measureUnit(ctx, p, fontSpec, iconMap);
    }
    return w;
  }
  return 0;
}

function layoutLines(ctx, tokens, maxWidth, fontSpec, iconMap) {
  const units = buildInlineUnits(tokens);
  const lines = [];
  let cur = [];
  let curW = 0;

  for (const u of units) {
    if (u.type === "space" && cur.length === 0) continue;
    const uw = measureUnit(ctx, u, fontSpec, iconMap);
    if (cur.length > 0 && curW + uw > maxWidth) {
      while (cur.length && cur[cur.length - 1].type === "space") cur.pop();
      lines.push(cur);
      cur = u.type === "space" ? [] : [u];
      curW = u.type === "space" ? 0 : uw;
    } else {
      cur.push(u);
      curW += uw;
    }
  }
  while (cur.length && cur[cur.length - 1].type === "space") cur.pop();
  if (cur.length) lines.push(cur);
  return lines;
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawInlinePart(ctx, part, x, baselineY, fontSpec, iconMap, palette) {
  const gap = 4;
  if (part.type === "space") {
    ctx.font = fontFor(fontSpec.size, fontSpec.family, { baseWeight: fontSpec.weight });
    return ctx.measureText(" ").width;
  }
  if (part.type === "text") {
    ctx.font = fontFor(fontSpec.size, fontSpec.family, {
      bold: part.bold,
      italic: part.italic,
      baseWeight: fontSpec.weight,
    });
    ctx.fillStyle = part.bold && fontSpec.boldColor ? fontSpec.boldColor : fontSpec.color;
    ctx.fillText(part.text, x, baselineY);
    return ctx.measureText(part.text).width;
  }
  if (part.type === "party") {
    const size = Math.round(fontSpec.size * 0.88);
    const iy = baselineY - size + Math.round(fontSpec.size * 0.14);
    ctx.save();
    drawRoundedRect(ctx, x, iy, size, size, 3);
    ctx.fillStyle = part.party === "gop" ? "#d93829" : "#1d6fe2";
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = `800 ${Math.round(size * 0.7)}px Inter, system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(part.party === "gop" ? "R" : "D", x + size / 2, iy + size / 2 + 0.5);
    ctx.restore();
    return size + gap;
  }
  if (part.type === "icon") {
    const img = iconMap.get(part.src);
    if (!img) return 0;
    const isFlag = part.kind === "flag";
    const ih = isFlag ? Math.round(fontSpec.size * 0.76) : Math.round(fontSpec.size * 0.92);
    const iw = isFlag ? Math.round(ih * (4 / 3)) : ih;
    const iy = baselineY - ih + Math.round(fontSpec.size * (isFlag ? 0.08 : 0.14));
    ctx.save();
    drawRoundedRect(ctx, x, iy, iw, ih, isFlag ? 2 : 3);
    ctx.clip();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, x, iy, iw, ih);
    ctx.restore();
    if (isFlag) {
      ctx.save();
      drawRoundedRect(ctx, x, iy, iw, ih, 2);
      ctx.strokeStyle = palette.isDark ? "rgba(255,255,255,0.18)" : "rgba(0,0,0,0.14)";
      ctx.lineWidth = 0.75;
      ctx.stroke();
      ctx.restore();
    }
    return iw + gap;
  }
  return 0;
}

function drawLines(ctx, lines, x, startY, fontSpec, iconMap, palette) {
  let y = startY;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  for (const line of lines) {
    let curX = x;
    const baselineY = y + fontSpec.size;
    for (const u of line) {
      if (u.type === "group") {
        for (const p of u.parts) {
          curX += drawInlinePart(ctx, p, curX, baselineY, fontSpec, iconMap, palette);
        }
      } else {
        curX += drawInlinePart(ctx, u, curX, baselineY, fontSpec, iconMap, palette);
      }
    }
    y += fontSpec.lineHeight;
  }
  return y;
}

function loadCorsImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(val);
    };
    const timer = window.setTimeout(() => done(null), ICON_TIMEOUT_MS);
    img.onload = () => done(img.naturalWidth > 0 ? img : null);
    img.onerror = () => done(null);
    img.src = src;
  });
}

async function preloadIcons(tokenLists) {
  const urls = new Set();
  for (const list of tokenLists) {
    for (const t of list) {
      if (t.type === "icon" && t.src) urls.add(t.src);
    }
  }
  const map = new Map();
  if (!urls.size) return map;
  const entries = await Promise.all(
    [...urls].map(async (src) => [src, await loadCorsImage(src)])
  );
  for (const [src, img] of entries) {
    if (img) map.set(src, img);
  }
  return map;
}

function extractCardContent(cardEl) {
  // Badge / category label
  const badgeEl = cardEl.querySelector(
    ".cat-pill, .geo-kind-badge, .discipline-tag, .bm-edition-pill"
  );
  const badgeText = badgeEl?.textContent?.trim() || "";

  // Headline
  const titleEl = cardEl.querySelector("h3, h4.geo-fact-title");
  const titleTokens = titleEl ? extractRichTokens(titleEl) : [];

  // Summary / body
  const bodyEl = cardEl.querySelector(".news-summary, .geo-fact-body");
  const bodyTokens = bodyEl ? extractRichTokens(bodyEl) : [];

  // Callout ("Why it matters" / "Takeaway")
  const whyEl = cardEl.querySelector(".why-box");
  const takeawayEl = cardEl.querySelector(".weekly-takeaway");
  let calloutTokens = [];
  if (whyEl) {
    calloutTokens = extractRichTokens(whyEl);
  } else if (takeawayEl) {
    const raw = extractRichTokens(takeawayEl);
    // Ensure a space after "Takeaway" label if needed
    if (raw.length >= 2 && raw[0].type === "text" && /^takeaway$/i.test(raw[0].text.trim())) {
      calloutTokens = [
        { type: "text", text: "Takeaway: ", bold: true, italic: false },
        ...raw.slice(1),
      ];
    } else {
      calloutTokens = raw;
    }
  }

  // Sources (or Around the World location + country flag)
  let sourceFlagSrc = "";
  const sourceNames = [...cardEl.querySelectorAll(".source-chip")]
    .map((el) => el.textContent.replace(/\s*[↗\u2197]\s*$/, "").trim())
    .filter(Boolean);
  const locRowEl = cardEl.querySelector(".geo-fact-loc-row");
  if (locRowEl) {
    const flagImg = locRowEl.querySelector("img.inline-flag-icon");
    if (flagImg && flagImg.style?.display !== "none") {
      sourceFlagSrc = toCorsSafeIconUrl(flagImg.getAttribute("src") || flagImg.src);
    }
    if (!sourceNames.length) {
      const locParts = [...locRowEl.children]
        .filter((el) => el.tagName !== "IMG" && !el.classList.contains("geo-fact-coords"))
        .map((el) => el.textContent.replace(/\s+/g, " ").trim())
        .filter(Boolean);
      const locText = locParts.join(" ").replace(/\s*·\s*/g, " · ").trim();
      if (locText) sourceNames.push(locText);
    }
  }

  // Edition date from page masthead if available
  const dateEl =
    document.querySelector("#edition-date .date-full") ||
    document.querySelector("#edition-date");
  const editionDate = dateEl?.textContent?.trim() || "";

  return {
    badgeText,
    titleTokens,
    bodyTokens,
    calloutTokens,
    sourceFlagSrc,
    sourceText: sourceNames.slice(0, 3).join(" · "),
    editionDate: editionDate && !/loading/i.test(editionDate) ? editionDate : "",
  };
}

function drawBrandSpark(ctx, cx, cy, r, color) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(cx, cy - r);
  ctx.quadraticCurveTo(cx, cy, cx + r, cy);
  ctx.quadraticCurveTo(cx, cy, cx, cy + r);
  ctx.quadraticCurveTo(cx, cy, cx - r, cy);
  ctx.quadraticCurveTo(cx, cy, cx, cy - r);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export async function renderCardToPngBlob(cardEl, { title = "briefing-card" } = {}) {
  if (typeof document === "undefined" || !cardEl) {
    throw new Error("No card element available");
  }
  if (document.fonts?.ready) {
    await Promise.race([
      document.fonts.ready,
      new Promise((r) => window.setTimeout(r, 400)),
    ]);
  }

  const palette = getThemePalette();
  const content = extractCardContent(cardEl);
  const iconMap = await preloadIcons([
    content.titleTokens,
    content.bodyTokens,
    content.calloutTokens,
    content.sourceFlagSrc ? [{ type: "icon", kind: "flag", src: content.sourceFlagSrc }] : [],
  ]);

  const cardW = CARD_LOGICAL_W - OUTER_PAD * 2;
  const innerW = cardW - CARD_PAD_X * 2;

  const titleSpec = {
    size: 21,
    lineHeight: 28,
    weight: 600,
    family: 'Newsreader, Georgia, "Times New Roman", serif',
    color: palette.ink,
    boldColor: palette.ink,
  };
  const bodySpec = {
    size: 14.5,
    lineHeight: 22.5,
    weight: 400,
    family: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    color: palette.inkSecondary,
    boldColor: palette.ink,
  };
  const calloutSpec = {
    size: 13.5,
    lineHeight: 20.5,
    weight: 400,
    family: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    color: palette.inkSecondary,
    boldColor: palette.ink,
  };

  // Pass 1: Measure layout
  const probeCanvas = document.createElement("canvas");
  const probeCtx = probeCanvas.getContext("2d");

  const titleLines = layoutLines(probeCtx, content.titleTokens, innerW, titleSpec, iconMap);
  const bodyLines = layoutLines(probeCtx, content.bodyTokens, innerW, bodySpec, iconMap);
  const calloutPadX = 14;
  const calloutPadY = 11;
  const calloutLines = content.calloutTokens.length
    ? layoutLines(probeCtx, content.calloutTokens, innerW - calloutPadX * 2 - 4, calloutSpec, iconMap)
    : [];

  let cursorY = CARD_PAD_Y;
  const hasTopRow = Boolean(content.badgeText || content.editionDate);
  if (hasTopRow) cursorY += 28;
  if (titleLines.length) cursorY += titleLines.length * titleSpec.lineHeight + 12;
  if (bodyLines.length) cursorY += bodyLines.length * bodySpec.lineHeight + 14;
  let calloutH = 0;
  if (calloutLines.length) {
    calloutH = calloutLines.length * calloutSpec.lineHeight + calloutPadY * 2 - 4;
    cursorY += calloutH + 16;
  }
  const footerH = 30;
  const cardH = cursorY + footerH + CARD_PAD_Y - 6;
  const totalH = Math.ceil(cardH + OUTER_PAD * 2);

  // Pass 2: Draw at 2x Retina
  const canvas = document.createElement("canvas");
  canvas.width = CARD_LOGICAL_W * DPR;
  canvas.height = totalH * DPR;
  const ctx = canvas.getContext("2d");
  ctx.scale(DPR, DPR);

  // Outer themed canvas backdrop
  ctx.fillStyle = palette.outerBg;
  ctx.fillRect(0, 0, CARD_LOGICAL_W, totalH);

  // Card surface + subtle shadow
  ctx.save();
  ctx.shadowColor = palette.isDark ? "rgba(0, 0, 0, 0.35)" : "rgba(28, 25, 23, 0.08)";
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;
  drawRoundedRect(ctx, OUTER_PAD, OUTER_PAD, cardW, cardH, 14);
  ctx.fillStyle = palette.cardBg;
  ctx.fill();
  ctx.restore();

  // Card border
  drawRoundedRect(ctx, OUTER_PAD, OUTER_PAD, cardW, cardH, 14);
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  const leftX = OUTER_PAD + CARD_PAD_X;
  let y = OUTER_PAD + CARD_PAD_Y;

  // Top row: category badge + date
  if (hasTopRow) {
    if (content.badgeText) {
      const label = content.badgeText.toUpperCase();
      ctx.font = '600 10.5px "JetBrains Mono", ui-monospace, monospace';
      const tw = ctx.measureText(label).width;
      const pillW = tw + 16;
      const pillH = 21;
      drawRoundedRect(ctx, leftX, y, pillW, pillH, 6);
      ctx.fillStyle = palette.accentSoft;
      ctx.fill();
      ctx.fillStyle = palette.accent;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(label, leftX + 8, y + pillH / 2 + 0.5);
    }
    if (content.editionDate) {
      ctx.font = '500 11px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillStyle = palette.inkMuted;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(content.editionDate, OUTER_PAD + cardW - CARD_PAD_X, y + 10.5);
    }
    y += 28;
  }

  // Headline
  if (titleLines.length) {
    y = drawLines(ctx, titleLines, leftX, y, titleSpec, iconMap, palette) + 12;
  }

  // Summary
  if (bodyLines.length) {
    y = drawLines(ctx, bodyLines, leftX, y, bodySpec, iconMap, palette) + 14;
  }

  // Callout box ("Why it matters" / "Takeaway")
  if (calloutLines.length) {
    drawRoundedRect(ctx, leftX, y, innerW, calloutH, 8);
    ctx.fillStyle = palette.calloutBg;
    ctx.fill();
    // Left accent bar
    drawRoundedRect(ctx, leftX, y, 3.5, calloutH, 2);
    ctx.fillStyle = palette.accent;
    ctx.fill();
    drawLines(ctx, calloutLines, leftX + calloutPadX + 3, y + calloutPadY - 1, calloutSpec, iconMap, palette);
    y += calloutH + 16;
  }

  // Footer divider + source + colintan.dev mark
  ctx.beginPath();
  ctx.moveTo(leftX, y);
  ctx.lineTo(OUTER_PAD + cardW - CARD_PAD_X, y);
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  const footY = y + 18;
  let footLeftX = leftX;
  const srcFlagImg = content.sourceFlagSrc ? iconMap.get(content.sourceFlagSrc) : null;
  if (srcFlagImg) {
    const fw = 16;
    const fh = 12;
    const fy = footY - fh / 2;
    ctx.save();
    drawRoundedRect(ctx, footLeftX, fy, fw, fh, 2);
    ctx.clip();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(srcFlagImg, footLeftX, fy, fw, fh);
    ctx.restore();
    ctx.save();
    drawRoundedRect(ctx, footLeftX, fy, fw, fh, 2);
    ctx.strokeStyle = palette.isDark ? "rgba(255,255,255,0.18)" : "rgba(0,0,0,0.14)";
    ctx.lineWidth = 0.75;
    ctx.stroke();
    ctx.restore();
    footLeftX += fw + 6;
  }
  if (content.sourceText) {
    ctx.font = '500 11.5px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillStyle = palette.inkMuted;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    let srcLabel = content.sourceText;
    const maxSrcW = innerW - (footLeftX - leftX) - 120;
    while (srcLabel.length > 8 && ctx.measureText(srcLabel).width > maxSrcW) {
      srcLabel = `${srcLabel.slice(0, -2)}…`;
    }
    ctx.fillText(srcLabel, footLeftX, footY);
  }

  const rightX = OUTER_PAD + cardW - CARD_PAD_X;
  ctx.font = '600 11.5px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillStyle = palette.inkMuted;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  const brandText = "colintan.dev";
  const brandW = ctx.measureText(brandText).width;
  ctx.fillText(brandText, rightX, footY);
  drawBrandSpark(ctx, rightX - brandW - 10, footY, 5.5, palette.accent);

  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Canvas export failed"))),
      "image/png"
    );
  });

  const slug = String(title || "briefing-card")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "briefing-card";
  const filename = `${slug}.png`;
  const file = typeof File !== "undefined" ? new File([blob], filename, { type: "image/png" }) : null;
  return { blob, file, filename };
}
