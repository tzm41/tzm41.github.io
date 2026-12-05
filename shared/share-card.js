/**
 * High-DPI Canvas Share-Card Image Renderer (2x Retina PNG)
 *
 * Renders briefing cards and page overviews into theme-matched 2x Retina PNGs
 * sized for mobile portrait readability (440px logical width, 1:1 square minimum,
 * growing cleanly into portrait for multi-bullet cards). Preserves bolding, italics,
 * company logos (via same-origin /logo CORS proxy), country flags, US party badges,
 * and crisp vector sparklines for stocks, conflicts, and prediction markets.
 */

import { fmtReadableDate } from "./utils.js";

const CARD_LOGICAL_W = 440;
const MIN_TOTAL_H = CARD_LOGICAL_W;
const OUTER_PAD = 20;
const CARD_PAD_X = 24;
const CARD_PAD_Y = 24;
// Export at 3× so cards stay crisp on 3× phone displays and after messaging-app recompression
const DPR = 3;
const ICON_TIMEOUT_MS = 900;

const CJK_CHAR_RE = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;
const NO_LINE_START_RE = /^[.,;:!?%)\]}'"”’»…—–\-。，、；：！？）》】」』〉〕〗〙〛·・]+$/;
const NO_LINE_END_RE = /^[(\[{“‘«（《【「『〈〔〖〘〚]$/;
const SKIP_EL_SEL =
  ".bookmark-btn, .share-btn, .tts-btn, .card-toggle-btn, .bm-lang-btn, .geo-fact-close, .sentiment-gauge, .spark-tooltip, .brief-jump-link";

const FONT_SERIF = 'Newsreader, Georgia, "Times New Roman", serif';
const FONT_SANS = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const FONT_MONO = '"JetBrains Mono", ui-monospace, monospace';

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
    pos: cssVar("--pos", isDark ? "#34d399" : "#15803d"),
    posSoft: cssVar("--pos-soft", isDark ? "rgba(52, 211, 153, 0.15)" : "rgba(21, 128, 61, 0.1)"),
    neg: cssVar("--neg", isDark ? "#f87171" : "#b91c1c"),
    negSoft: cssVar("--neg-soft", isDark ? "rgba(248, 113, 113, 0.16)" : "rgba(185, 28, 28, 0.1)"),
    warn: cssVar("--warn", isDark ? "#fbbf24" : "#b45309"),
    warnSoft: cssVar("--warn-soft", isDark ? "rgba(251, 191, 36, 0.15)" : "rgba(180, 83, 9, 0.12)"),
    neutralBadge: cssVar("--neutral-badge", isDark ? "rgba(148, 163, 184, 0.16)" : "rgba(120, 113, 108, 0.12)"),
  };
}

export function toCorsSafeIconUrl(rawSrc) {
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

function getEditionDateText(cardEl = null) {
  const dateEl =
    document.querySelector("#edition-date .date-full") ||
    document.querySelector("#edition-date");
  const text = dateEl?.textContent?.trim() || "";
  if (text && !/loading/i.test(text)) return text;

  const shareUrl = cardEl?.querySelector?.(".share-btn[data-share-url]")?.dataset?.shareUrl || "";
  const isoMatch = shareUrl.match(/\/s\/[dw]\/(\d{4}-\d{2}-\d{2})\//);
  if (isoMatch) {
    return fmtReadableDate(isoMatch[1]);
  }
  const originText = cardEl?.querySelector?.(".bm-origin-link")?.textContent?.trim() || "";
  if (originText) {
    return originText.split("·")[0].trim();
  }
  return "";
}

function parseJsonAttr(el, attr) {
  try {
    const raw = el?.getAttribute?.(attr);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function toneColors(tone, palette) {
  const t = String(tone || "").toLowerCase();
  if (t === "pos" || t === "de-escalating" || t === "rising" || t === "surging") {
    return { fg: palette.pos, bg: palette.posSoft };
  }
  if (t === "neg" || t === "escalating") {
    return { fg: palette.neg, bg: palette.negSoft };
  }
  if (t === "warn" || t === "elevated") {
    return { fg: palette.warn, bg: palette.warnSoft };
  }
  if (t === "flat" || t === "stable" || t === "steady" || t === "fading" || t === "neutral") {
    return { fg: palette.inkSecondary, bg: palette.neutralBadge };
  }
  return { fg: palette.accent, bg: palette.accentSoft };
}

/* ---------- Rich Inline Token Extraction & Line Layout ---------- */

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

    const tag = String(node.tagName || "").toUpperCase();

    if (tag === "IMG") {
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

    if (tag === "SVG") {
      if (node.classList.contains("inline-party-icon")) {
        const partyEl = node.closest(".party-mention");
        const party = partyEl?.classList.contains("gop") ? "gop" : "dem";
        tokens.push({ type: "party", party, w: 14, h: 14 });
      }
      return;
    }

    const nextStyle = {
      bold: style.bold || tag === "STRONG" || tag === "B",
      italic: style.italic || tag === "EM" || tag === "I",
    };
    for (const child of node.childNodes) {
      walk(child, nextStyle);
    }
  };

  walk(rootEl, { bold: false, italic: false });

  const normalized = [];
  let pendingSpace = false;
  for (const tok of tokens) {
    if (tok.type !== "text") {
      if (pendingSpace && normalized.length) {
        normalized.push({ type: "space", bold: false, italic: false });
      }
      pendingSpace = false;
      normalized.push(tok);
      continue;
    }
    const clean = tok.text.replace(/\s+/g, " ");
    if (!clean) continue;
    if (clean === " ") {
      if (normalized.length) pendingSpace = true;
      continue;
    }
    const hasLead = clean.startsWith(" ");
    const hasTrail = clean.endsWith(" ");
    const core = clean.trim();
    if ((pendingSpace || hasLead) && normalized.length) {
      normalized.push({ type: "space", bold: tok.bold, italic: tok.italic });
    }
    if (core) {
      normalized.push({ type: "text", text: core, bold: tok.bold, italic: tok.italic });
    }
    pendingSpace = hasTrail;
  }

  return normalized;
}

function splitWordAtDashes(word, hasPreceding) {
  const chunks = [];
  let start = 0;
  for (let i = 0; i < word.length - 1; i++) {
    const ch = word[i];
    const next = word[i + 1];
    const isLongDash = (ch === "—" || ch === "–") && (i > 0 || hasPreceding) && !NO_LINE_START_RE.test(next);
    const isInternalHyphen =
      ch === "-" && i > 0 && /[A-Za-z0-9]/.test(word[i - 1]) && /[A-Za-z0-9]/.test(next);
    if (isLongDash || isInternalHyphen) {
      chunks.push(word.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < word.length) chunks.push(word.slice(start));
  return chunks;
}

function isLeadOnlyCluster(cluster) {
  return (
    cluster.length > 0 &&
    cluster.every(
      (p) => p.type === "icon" || p.type === "party" || (p.type === "text" && NO_LINE_END_RE.test(p.text))
    )
  );
}

export function splitToUnits(tokens) {
  const units = [];
  let cluster = [];

  const flushCluster = () => {
    if (!cluster.length) return;
    units.push(cluster.length === 1 ? cluster[0] : { type: "group", parts: cluster });
    cluster = [];
  };

  const attachToPrevious = (part) => {
    if (cluster.length) {
      cluster.push(part);
      return;
    }
    const prev = units[units.length - 1];
    if (prev && prev.type !== "space") {
      if (prev.type === "group") {
        prev.parts.push(part);
      } else {
        units[units.length - 1] = { type: "group", parts: [prev, part] };
      }
      return;
    }
    cluster.push(part);
  };

  const pushNonCjkChunk = (text, bold, italic) => {
    const part = { type: "text", text, bold, italic };
    if (!cluster.length && NO_LINE_START_RE.test(text)) {
      attachToPrevious(part);
    } else {
      cluster.push(part);
    }
  };

  for (const tok of tokens) {
    if (tok.type === "space") {
      flushCluster();
      units.push(tok);
      continue;
    }
    if (tok.type !== "text") {
      cluster.push(tok);
      continue;
    }
    const words = tok.text.split(" ");
    for (let i = 0; i < words.length; i++) {
      if (i > 0) {
        flushCluster();
        units.push({ type: "space", bold: tok.bold, italic: tok.italic });
      }
      const word = words[i];
      if (!word) continue;
      if (CJK_CHAR_RE.test(word)) {
        let buf = "";
        for (const ch of word) {
          if (CJK_CHAR_RE.test(ch)) {
            if (buf) {
              pushNonCjkChunk(buf, tok.bold, tok.italic);
              buf = "";
            }
            const part = { type: "text", text: ch, bold: tok.bold, italic: tok.italic };
            if (NO_LINE_START_RE.test(ch)) {
              attachToPrevious(part);
              flushCluster();
            } else if (NO_LINE_END_RE.test(ch)) {
              flushCluster();
              cluster.push(part);
            } else {
              if (!isLeadOnlyCluster(cluster)) flushCluster();
              cluster.push(part);
              flushCluster();
            }
          } else {
            buf += ch;
          }
        }
        if (buf) pushNonCjkChunk(buf, tok.bold, tok.italic);
      } else {
        const chunks = splitWordAtDashes(word, cluster.length > 0);
        for (let k = 0; k < chunks.length; k++) {
          if (k > 0) flushCluster();
          pushNonCjkChunk(chunks[k], tok.bold, tok.italic);
        }
      }
    }
  }
  flushCluster();
  return units;
}

function fontString(spec, bold, italic) {
  const style = italic ? "italic " : "";
  const weight = bold ? Math.max(spec.weight, 700) : spec.weight;
  return `${style}${weight} ${spec.size}px ${spec.family}`;
}

function measurePart(ctx, part, spec, iconMap) {
  if (part.type === "space") {
    ctx.font = fontString(spec, false, false);
    return ctx.measureText(" ").width;
  }
  if (part.type === "text") {
    ctx.font = fontString(spec, part.bold, part.italic);
    return ctx.measureText(part.text).width;
  }
  if (part.type === "party") {
    return part.w + 4;
  }
  if (part.type === "icon") {
    return iconMap.has(part.src) ? part.w + 4 : 0;
  }
  return 0;
}

function measureUnit(ctx, unit, spec, iconMap) {
  if (unit.type === "group") {
    return unit.parts.reduce((sum, p) => sum + measurePart(ctx, p, spec, iconMap), 0);
  }
  return measurePart(ctx, unit, spec, iconMap);
}

export function layoutLines(ctx, tokens, maxWidth, fontSpec, iconMap) {
  const units = splitToUnits(tokens);
  const lines = [];
  let line = [];
  let lineW = 0;

  for (const unit of units) {
    if (unit.type === "space" && !line.length) continue;
    const w = measureUnit(ctx, unit, fontSpec, iconMap);
    if (line.length && unit.type !== "space" && lineW + w > maxWidth) {
      while (line.length && line[line.length - 1].type === "space") line.pop();
      lines.push(line);
      line = [unit];
      lineW = w;
    } else {
      line.push(unit);
      lineW += w;
    }
  }
  while (line.length && line[line.length - 1].type === "space") line.pop();
  if (line.length) lines.push(line);
  return lines;
}

/* ---------- Canvas Primitives ---------- */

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

function drawInlinePart(ctx, part, x, baselineY, spec, iconMap, palette) {
  if (part.type === "space") {
    ctx.font = fontString(spec, false, false);
    return ctx.measureText(" ").width;
  }
  if (part.type === "text") {
    ctx.font = fontString(spec, part.bold, part.italic);
    ctx.fillStyle = part.bold ? spec.boldColor || palette.ink : spec.color;
    ctx.fillText(part.text, x, baselineY);
    return ctx.measureText(part.text).width;
  }
  if (part.type === "party") {
    const iw = part.w;
    const ih = part.h;
    const iy = baselineY - ih + 2;
    ctx.save();
    drawRoundedRect(ctx, x, iy, iw, ih, 3);
    ctx.fillStyle = part.party === "gop" ? "#d93829" : "#1d6fe2";
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = `800 9.5px ${FONT_SANS}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(part.party === "gop" ? "R" : "D", x + iw / 2, iy + ih / 2 + 0.5);
    ctx.restore();
    return iw + 4;
  }
  if (part.type === "icon") {
    const img = iconMap.get(part.src);
    if (!img) return 0;
    const iw = part.w;
    const ih = part.h;
    const isFlag = part.kind === "flag";
    const iy = baselineY - ih + (isFlag ? 1 : 2);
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
    return iw + 4;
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

function drawPill(ctx, x, y, text, { bg, fg, fontSize = 10.5, height = 21, padX = 8, align = "left" }) {
  const label = String(text || "");
  if (!label) return 0;
  ctx.save();
  ctx.font = `600 ${fontSize}px ${FONT_MONO}`;
  const tw = ctx.measureText(label).width;
  const pillW = tw + padX * 2;
  const px = align === "right" ? x - pillW : x;
  drawRoundedRect(ctx, px, y, pillW, height, 6);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(label, px + padX, y + height / 2 + 0.5);
  ctx.restore();
  return pillW;
}

function drawSparklineOnCanvas(ctx, { x, y, w, h, values, xs = null, strokeColor, fillTopAlpha = 0.16 }) {
  const nums = (values || []).map(Number).filter((n) => Number.isFinite(n));
  if (nums.length < 2) return;

  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const span = max - min || 1;
  const padX = 4;
  const padY = 6;
  const plotW = Math.max(10, w - padX * 2);
  const plotH = Math.max(10, h - padY * 2);

  const useXs = Array.isArray(xs) && xs.length === nums.length;
  const pts = nums.map((val, idx) => {
    const nx = useXs ? Math.max(0, Math.min(1, Number(xs[idx]) / 120)) : idx / (nums.length - 1);
    const px = x + padX + nx * plotW;
    const py = y + padY + (1 - (val - min) / span) * plotH;
    return [px, py];
  });

  ctx.save();
  // Soft vertical area fill under line
  const grad = ctx.createLinearGradient(0, y, 0, y + h);
  grad.addColorStop(0, strokeColor);
  grad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.globalAlpha = fillTopAlpha;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], y + h - 2);
  for (const [px, py] of pts) ctx.lineTo(px, py);
  ctx.lineTo(pts[pts.length - 1][0], y + h - 2);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  // Crisp stroke
  ctx.globalAlpha = 1;
  ctx.beginPath();
  pts.forEach(([px, py], i) => {
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 2;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.stroke();

  // Endpoint marker
  const [lx, ly] = pts[pts.length - 1];
  ctx.beginPath();
  ctx.arc(lx, ly, 3.2, 0, Math.PI * 2);
  ctx.fillStyle = strokeColor;
  ctx.fill();
  ctx.restore();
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

function createRetinaCanvas(totalH) {
  const canvas = document.createElement("canvas");
  canvas.width = CARD_LOGICAL_W * DPR;
  canvas.height = totalH * DPR;
  const ctx = canvas.getContext("2d");
  ctx.scale(DPR, DPR);
  return { canvas, ctx };
}

function drawCardFrame(ctx, totalH, cardW, cardH, palette) {
  ctx.fillStyle = palette.outerBg;
  ctx.fillRect(0, 0, CARD_LOGICAL_W, totalH);

  ctx.save();
  ctx.shadowColor = palette.isDark ? "rgba(0, 0, 0, 0.35)" : "rgba(28, 25, 23, 0.08)";
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;
  drawRoundedRect(ctx, OUTER_PAD, OUTER_PAD, cardW, cardH, 14);
  ctx.fillStyle = palette.cardBg;
  ctx.fill();
  ctx.restore();

  drawRoundedRect(ctx, OUTER_PAD, OUTER_PAD, cardW, cardH, 14);
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  ctx.stroke();
}

function drawTopRow(ctx, { leftX, rightX, y, badgeText, badgeTone = "accent", secondaryBadge = null, editionDate, palette }) {
  let cursorX = leftX;
  if (badgeText) {
    const colors = toneColors(badgeTone, palette);
    const w = drawPill(ctx, cursorX, y, badgeText.toUpperCase(), { bg: colors.bg, fg: colors.fg });
    cursorX += w + 6;
  }
  if (secondaryBadge && secondaryBadge.text) {
    const colors = toneColors(secondaryBadge.tone, palette);
    drawPill(ctx, cursorX, y, secondaryBadge.text.toUpperCase(), { bg: colors.bg, fg: colors.fg });
  }
  if (editionDate) {
    ctx.save();
    ctx.font = `500 11px ${FONT_MONO}`;
    ctx.fillStyle = palette.inkMuted;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(editionDate, rightX, y + 10.5);
    ctx.restore();
  }
}

function drawFooter(ctx, { leftX, rightX, y, innerW, sourceFlagSrc = "", sourceText = "", brandText = "colintan.dev", iconMap, palette }) {
  ctx.beginPath();
  ctx.moveTo(leftX, y);
  ctx.lineTo(rightX, y);
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  const footY = y + 18;
  let footLeftX = leftX;
  const srcFlagImg = sourceFlagSrc ? iconMap.get(sourceFlagSrc) : null;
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

  ctx.save();
  ctx.font = `600 11.5px ${FONT_MONO}`;
  const brandW = ctx.measureText(brandText).width;
  ctx.fillStyle = palette.inkMuted;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillText(brandText, rightX, footY);
  drawBrandSpark(ctx, rightX - brandW - 10, footY, 5.5, palette.accent);

  if (sourceText) {
    ctx.font = `500 11.5px ${FONT_MONO}`;
    ctx.fillStyle = palette.inkMuted;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    let srcLabel = sourceText;
    const maxSrcW = Math.max(40, innerW - (footLeftX - leftX) - brandW - 24);
    while (srcLabel.length > 8 && ctx.measureText(srcLabel).width > maxSrcW) {
      srcLabel = `${srcLabel.slice(0, -2)}…`;
    }
    ctx.fillText(srcLabel, footLeftX, footY);
  }
  ctx.restore();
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
    for (const t of list || []) {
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

function extractBulletItems(listEl) {
  if (!listEl) return [];
  const items = [];
  for (const li of listEl.querySelectorAll(":scope > li")) {
    if (li.classList.contains("skeleton-line") || li.classList.contains("empty-state")) continue;
    const catEl = li.querySelector(".exec-meta .cat-pill, .brief-cat");
    const cat = catEl?.textContent?.trim() || "";
    const subLis = [...li.querySelectorAll(".exec-subbullets > li")];
    if (subLis.length) {
      const subPoints = subLis.map((s) => extractRichTokens(s)).filter((t) => t.length > 0);
      if (subPoints.length) items.push({ cat, subPoints });
      continue;
    }
    const textHost = li.querySelector(".exec-text, .brief-text");
    const tokens = textHost ? extractRichTokens(textHost) : extractRichTokens(li);
    if (!tokens.length) continue;
    items.push({ cat, subPoints: [tokens] });
  }
  return items;
}

/* ---------- Card Type 1: Standard Story / Policy / Topic / Around the World ---------- */

function extractStandardCardContent(cardEl) {
  const badgeEl = cardEl.querySelector(
    ".cat-pill, .geo-kind-badge, .discipline-tag, .bm-edition-pill, .branch-tag, .momentum-pill"
  );
  const badgeText = badgeEl?.textContent?.trim() || "";
  let badgeTone = "accent";
  if (badgeEl?.classList.contains("momentum-pill")) {
    if (badgeEl.classList.contains("surging") || badgeEl.classList.contains("rising")) badgeTone = "pos";
    else if (badgeEl.classList.contains("fading")) badgeTone = "neutral";
    else badgeTone = "accent";
  }

  const titleEl = cardEl.querySelector("h3, h4.geo-fact-title, .policy-title, .topic-name");
  const titleTokens = titleEl ? extractRichTokens(titleEl) : [];

  const bodyEl = cardEl.querySelector(".news-summary, .geo-fact-body, .policy-summary, .topic-note");
  const bodyTokens = bodyEl ? extractRichTokens(bodyEl) : [];

  const whyEl = cardEl.querySelector(".why-box");
  const takeawayEl = cardEl.querySelector(".weekly-takeaway");
  let calloutTokens = [];
  if (whyEl) {
    calloutTokens = extractRichTokens(whyEl);
  } else if (takeawayEl) {
    const raw = extractRichTokens(takeawayEl);
    if (raw.length >= 2 && raw[0].type === "text" && /^takeaway$/i.test(raw[0].text.trim())) {
      calloutTokens = [
        { type: "text", text: "Takeaway: ", bold: true, italic: false },
        ...raw.slice(1),
      ];
    } else {
      calloutTokens = raw;
    }
  }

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
  if (!sourceNames.length) {
    if (cardEl.classList.contains("policy-card") || cardEl.classList.contains("topic-card")) {
      sourceNames.push("US Politics Pulse");
    }
  }

  const coordsEl = cardEl.querySelector(".geo-fact-coords");
  const coordsText = coordsEl ? coordsEl.textContent.replace(/\s+/g, " ").trim() : "";

  const hideWorldImages =
    typeof document !== "undefined" &&
    document.documentElement?.classList?.contains("hide-world-images");
  const mediaImgEl = hideWorldImages ? null : cardEl.querySelector(".geo-fact-media img");
  const mediaSrc =
    mediaImgEl && mediaImgEl.style?.display !== "none"
      ? toCorsSafeIconUrl(mediaImgEl.getAttribute("src") || mediaImgEl.src)
      : "";

  return {
    badgeText,
    badgeTone,
    coordsText,
    mediaSrc,
    titleTokens,
    bodyTokens,
    calloutTokens,
    sourceFlagSrc,
    sourceText: sourceNames.slice(0, 3).join(" · "),
    editionDate: getEditionDateText(cardEl),
  };
}

function drawCoordsPill(ctx, x, y, text, palette) {
  ctx.save();
  ctx.font = `500 10.5px ${FONT_MONO}`;
  const textW = ctx.measureText(text).width;
  const padX = 7;
  const iconW = 10;
  const gap = 4;
  const pillW = padX * 2 + iconW + gap + textW;
  const pillH = 20;

  drawRoundedRect(ctx, x, y, pillW, pillH, 4);
  ctx.fillStyle = palette.calloutBg;
  ctx.fill();
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  // Crisp vector map-pin icon
  const cx = x + padX + iconW / 2;
  const cy = y + pillH / 2 - 1;
  ctx.strokeStyle = palette.inkMuted;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.arc(cx, cy - 1.5, 3.2, Math.PI * 0.85, Math.PI * 2.15, false);
  ctx.lineTo(cx, cy + 5);
  ctx.closePath();
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy - 1.5, 1.1, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = palette.inkMuted;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + padX + iconW + gap, y + pillH / 2 + 0.5);
  ctx.restore();
  return pillH;
}

function drawCoverImage(ctx, img, x, y, w, h, r, borderColor) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  const scale = Math.max(w / iw, h / ih);
  const sw = w / scale;
  const sh = h / scale;
  const sx = (iw - sw) / 2;
  const sy = (ih - sh) / 2;

  ctx.save();
  drawRoundedRect(ctx, x, y, w, h, r);
  ctx.clip();
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
  ctx.restore();

  if (borderColor) {
    ctx.save();
    drawRoundedRect(ctx, x, y, w, h, r);
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }
}

async function renderStandardCard(cardEl, palette) {
  const content = extractStandardCardContent(cardEl);
  const [iconMap, mediaImg] = await Promise.all([
    preloadIcons([
      content.titleTokens,
      content.bodyTokens,
      content.calloutTokens,
      content.sourceFlagSrc ? [{ type: "icon", kind: "flag", src: content.sourceFlagSrc }] : [],
    ]),
    content.mediaSrc ? loadCorsImage(content.mediaSrc) : Promise.resolve(null),
  ]);

  const cardW = CARD_LOGICAL_W - OUTER_PAD * 2;
  const innerW = cardW - CARD_PAD_X * 2;
  const titleSpec = { size: 20, lineHeight: 27, weight: 600, family: FONT_SERIF, color: palette.ink, boldColor: palette.ink };
  const bodySpec = { size: 14.5, lineHeight: 22.5, weight: 400, family: FONT_SANS, color: palette.inkSecondary, boldColor: palette.ink };
  const calloutSpec = { size: 13.5, lineHeight: 20.5, weight: 400, family: FONT_SANS, color: palette.inkSecondary, boldColor: palette.ink };

  const probeCtx = document.createElement("canvas").getContext("2d");
  const titleLines = layoutLines(probeCtx, content.titleTokens, innerW, titleSpec, iconMap);
  const bodyLines = layoutLines(probeCtx, content.bodyTokens, innerW, bodySpec, iconMap);
  const calloutPadX = 14;
  const calloutPadY = 11;
  const calloutLines = content.calloutTokens.length
    ? layoutLines(probeCtx, content.calloutTokens, innerW - calloutPadX * 2 - 4, calloutSpec, iconMap)
    : [];

  const topRowH = Boolean(content.badgeText || content.editionDate) ? 28 : 0;
  const mediaIw = mediaImg ? mediaImg.naturalWidth || mediaImg.width || 0 : 0;
  const mediaIh = mediaImg ? mediaImg.naturalHeight || mediaImg.height || 0 : 0;
  const hasMedia = Boolean(mediaIw && mediaIh);
  const mediaH = hasMedia
    ? Math.max(120, Math.min(innerW, Math.round(innerW * (mediaIh / mediaIw))))
    : 0;
  let middleH = 0;
  if (hasMedia) middleH += mediaH + 14;
  if (titleLines.length) middleH += titleLines.length * titleSpec.lineHeight + 12;
  if (bodyLines.length) middleH += bodyLines.length * bodySpec.lineHeight + 14;
  let calloutH = 0;
  if (calloutLines.length) {
    calloutH = calloutLines.length * calloutSpec.lineHeight + calloutPadY * 2 - 4;
    middleH += calloutH + 16;
  }
  const hasCoords = Boolean(content.coordsText);
  if (hasCoords) middleH += 20 + 12;
  const footerH = 30;
  const naturalCardH = CARD_PAD_Y + topRowH + middleH + footerH + CARD_PAD_Y - 6;
  const minCardH = MIN_TOTAL_H - OUTER_PAD * 2;
  const cardH = Math.max(naturalCardH, minCardH);
  const extraSpace = Math.max(0, cardH - naturalCardH);
  const totalH = Math.ceil(cardH + OUTER_PAD * 2);

  const { canvas, ctx } = createRetinaCanvas(totalH);
  drawCardFrame(ctx, totalH, cardW, cardH, palette);

  const leftX = OUTER_PAD + CARD_PAD_X;
  const rightX = OUTER_PAD + cardW - CARD_PAD_X;
  let y = OUTER_PAD + CARD_PAD_Y;

  if (topRowH) {
    drawTopRow(ctx, { leftX, rightX, y, badgeText: content.badgeText, badgeTone: content.badgeTone, editionDate: content.editionDate, palette });
    y += 28;
  }

  y += Math.round(extraSpace * 0.45);

  if (hasMedia) {
    drawCoverImage(ctx, mediaImg, leftX, y, innerW, mediaH, 8, palette.border);
    y += mediaH + 14;
  }

  if (titleLines.length) {
    y = drawLines(ctx, titleLines, leftX, y, titleSpec, iconMap, palette) + 12;
  }
  if (bodyLines.length) {
    y = drawLines(ctx, bodyLines, leftX, y, bodySpec, iconMap, palette) + 14;
  }
  if (calloutLines.length) {
    drawRoundedRect(ctx, leftX, y, innerW, calloutH, 8);
    ctx.fillStyle = palette.calloutBg;
    ctx.fill();
    drawRoundedRect(ctx, leftX, y, 3.5, calloutH, 2);
    ctx.fillStyle = palette.accent;
    ctx.fill();
    drawLines(ctx, calloutLines, leftX + calloutPadX + 3, y + calloutPadY - 1, calloutSpec, iconMap, palette);
    y += calloutH + 16;
  }
  if (hasCoords) {
    const pillH = drawCoordsPill(ctx, leftX, y, content.coordsText, palette);
    y += pillH + 12;
  }

  const footerTopY = OUTER_PAD + cardH - (footerH + CARD_PAD_Y - 6);
  drawFooter(ctx, {
    leftX,
    rightX,
    y: Math.max(y, footerTopY),
    innerW,
    sourceFlagSrc: content.sourceFlagSrc,
    sourceText: content.sourceText,
    iconMap,
    palette,
  });
  return canvas;
}

/* ---------- Card Type 2: Weekly Quote of the Week ---------- */

async function renderQuoteCard(cardEl, palette) {
  const quoteEl = cardEl.querySelector("blockquote");
  const authorEl = cardEl.querySelector(".quote-card-author");
  const contextEl = cardEl.querySelector(".quote-card-context");

  const quoteTokens = quoteEl ? extractRichTokens(quoteEl) : [];
  const authorTokens = authorEl ? extractRichTokens(authorEl) : [];
  const contextTokens = contextEl ? extractRichTokens(contextEl) : [];
  const editionDate = getEditionDateText();

  const iconMap = await preloadIcons([quoteTokens, authorTokens, contextTokens]);

  const cardW = CARD_LOGICAL_W - OUTER_PAD * 2;
  const innerW = cardW - CARD_PAD_X * 2;
  const barGap = 16;
  const quoteSpec = { size: 19.5, lineHeight: 29, weight: 500, family: FONT_SERIF, color: palette.ink, boldColor: palette.ink };
  const authorSpec = { size: 14, lineHeight: 20, weight: 600, family: FONT_SANS, color: palette.ink, boldColor: palette.ink };
  const contextSpec = { size: 13, lineHeight: 19, weight: 400, family: FONT_SANS, color: palette.inkMuted, boldColor: palette.inkSecondary };

  const italicQuoteTokens = quoteTokens.map((t) => (t.type === "text" ? { ...t, italic: true } : t));
  const probeCtx = document.createElement("canvas").getContext("2d");
  const quoteLines = layoutLines(probeCtx, italicQuoteTokens, innerW - barGap, quoteSpec, iconMap);
  const authorLines = authorTokens.length ? layoutLines(probeCtx, authorTokens, innerW - barGap, authorSpec, iconMap) : [];
  const contextLines = contextTokens.length ? layoutLines(probeCtx, contextTokens, innerW - barGap, contextSpec, iconMap) : [];

  const topRowH = 28;
  const quoteBlockH =
    quoteLines.length * quoteSpec.lineHeight +
    (authorLines.length ? 14 + authorLines.length * authorSpec.lineHeight : 0) +
    (contextLines.length ? 4 + contextLines.length * contextSpec.lineHeight : 0);
  const footerH = 30;
  const naturalCardH = CARD_PAD_Y + topRowH + quoteBlockH + 20 + footerH + CARD_PAD_Y - 6;
  const cardH = Math.max(naturalCardH, MIN_TOTAL_H - OUTER_PAD * 2);
  const extraSpace = Math.max(0, cardH - naturalCardH);
  const totalH = Math.ceil(cardH + OUTER_PAD * 2);

  const { canvas, ctx } = createRetinaCanvas(totalH);
  drawCardFrame(ctx, totalH, cardW, cardH, palette);

  const leftX = OUTER_PAD + CARD_PAD_X;
  const rightX = OUTER_PAD + cardW - CARD_PAD_X;
  let y = OUTER_PAD + CARD_PAD_Y;

  drawTopRow(ctx, { leftX, rightX, y, badgeText: "Quote of the Week", editionDate, palette });
  y += 28 + Math.round(extraSpace * 0.45);

  const blockStartY = y;
  drawRoundedRect(ctx, leftX, blockStartY + 2, 3.5, Math.max(40, quoteBlockH - 4), 2);
  ctx.fillStyle = palette.accent;
  ctx.fill();

  y = drawLines(ctx, quoteLines, leftX + barGap, y, quoteSpec, iconMap, palette);
  if (authorLines.length) {
    y += 14;
    y = drawLines(ctx, authorLines, leftX + barGap, y, authorSpec, iconMap, palette);
  }
  if (contextLines.length) {
    y += 4;
    drawLines(ctx, contextLines, leftX + barGap, y, contextSpec, iconMap, palette);
  }

  const footerTopY = OUTER_PAD + cardH - (footerH + CARD_PAD_Y - 6);
  drawFooter(ctx, { leftX, rightX, y: footerTopY, innerW, sourceText: "Weekly Briefing", iconMap, palette });
  return canvas;
}

/* ---------- Card Type 3: Weekly This Week in History Milestone ---------- */

async function renderMilestoneCard(cardEl, palette) {
  const year = cardEl.querySelector(".milestone-year")?.textContent?.trim() || "";
  const dateLabel = cardEl.querySelector(".milestone-date")?.textContent?.trim() || "";
  const titleEl = cardEl.querySelector(".milestone-title");
  const summaryEl = cardEl.querySelector(".milestone-summary");

  const titleTokens = titleEl ? extractRichTokens(titleEl) : [];
  const bodyTokens = summaryEl ? extractRichTokens(summaryEl) : [];
  const editionDate = getEditionDateText();
  const iconMap = await preloadIcons([titleTokens, bodyTokens]);

  const cardW = CARD_LOGICAL_W - OUTER_PAD * 2;
  const innerW = cardW - CARD_PAD_X * 2;
  const titleSpec = { size: 20, lineHeight: 27, weight: 600, family: FONT_SERIF, color: palette.ink, boldColor: palette.ink };
  const bodySpec = { size: 14.5, lineHeight: 22.5, weight: 400, family: FONT_SANS, color: palette.inkSecondary, boldColor: palette.ink };

  const probeCtx = document.createElement("canvas").getContext("2d");
  const titleLines = layoutLines(probeCtx, titleTokens, innerW, titleSpec, iconMap);
  const bodyLines = layoutLines(probeCtx, bodyTokens, innerW, bodySpec, iconMap);

  const yearLabel = [year, dateLabel].filter(Boolean).join(" · ");
  const topRowH = 28;
  const yearRowH = yearLabel ? 32 : 0;
  const middleH =
    yearRowH +
    (titleLines.length ? titleLines.length * titleSpec.lineHeight + 12 : 0) +
    (bodyLines.length ? bodyLines.length * bodySpec.lineHeight + 14 : 0);
  const footerH = 30;
  const naturalCardH = CARD_PAD_Y + topRowH + middleH + footerH + CARD_PAD_Y - 6;
  const cardH = Math.max(naturalCardH, MIN_TOTAL_H - OUTER_PAD * 2);
  const extraSpace = Math.max(0, cardH - naturalCardH);
  const totalH = Math.ceil(cardH + OUTER_PAD * 2);

  const { canvas, ctx } = createRetinaCanvas(totalH);
  drawCardFrame(ctx, totalH, cardW, cardH, palette);

  const leftX = OUTER_PAD + CARD_PAD_X;
  const rightX = OUTER_PAD + cardW - CARD_PAD_X;
  let y = OUTER_PAD + CARD_PAD_Y;

  drawTopRow(ctx, { leftX, rightX, y, badgeText: "This Week in History", editionDate, palette });
  y += 28 + Math.round(extraSpace * 0.42);

  if (yearLabel) {
    drawPill(ctx, leftX, y, yearLabel, { bg: palette.calloutBg, fg: palette.accent, fontSize: 12, height: 24, padX: 10 });
    y += 32;
  }
  if (titleLines.length) {
    y = drawLines(ctx, titleLines, leftX, y, titleSpec, iconMap, palette) + 12;
  }
  if (bodyLines.length) {
    drawLines(ctx, bodyLines, leftX, y, bodySpec, iconMap, palette);
  }

  const footerTopY = OUTER_PAD + cardH - (footerH + CARD_PAD_Y - 6);
  drawFooter(ctx, { leftX, rightX, y: footerTopY, innerW, sourceText: "Weekly Briefing", iconMap, palette });
  return canvas;
}

/* ---------- Card Type 4: Brief / Digest Panel (Sunday Digest & Week in Brief) ---------- */

function collectBulletTokens(items) {
  const out = [];
  for (const it of items) {
    for (const pt of it.subPoints || []) out.push(pt);
  }
  return out;
}

function measureBulletList(probeCtx, items, innerW, bodySpec, iconMap) {
  const indent = 12;
  const itemGap = 10;
  const subGap = 5;
  const laid = [];
  let totalH = 0;

  for (const item of items) {
    const pts = item.subPoints || [];
    if (!pts.length) continue;
    if (pts.length === 1) {
      const prefixed = item.cat
        ? [{ type: "text", text: `${item.cat} — `, bold: true, italic: false }, ...pts[0]]
        : pts[0];
      const lines = layoutLines(probeCtx, prefixed, innerW - indent, bodySpec, iconMap);
      const h = lines.length * bodySpec.lineHeight;
      laid.push({ catHeader: "", blocks: [lines], h });
      totalH += h + itemGap;
    } else {
      const blocks = pts.map((pt) => layoutLines(probeCtx, pt, innerW - indent, bodySpec, iconMap));
      const catH = item.cat ? 18 : 0;
      const bodyH =
        blocks.reduce((sum, ls) => sum + ls.length * bodySpec.lineHeight, 0) +
        Math.max(0, blocks.length - 1) * subGap;
      const h = catH + bodyH;
      laid.push({ catHeader: item.cat, blocks, h });
      totalH += h + itemGap;
    }
  }
  if (laid.length) totalH -= itemGap;
  return { laid, totalH, indent, itemGap, subGap };
}

function drawBulletList(ctx, { laid, indent, itemGap, subGap }, leftX, startY, bodySpec, iconMap, palette) {
  let y = startY;
  for (const item of laid) {
    if (item.catHeader) {
      ctx.save();
      ctx.font = `700 10.5px ${FONT_MONO}`;
      ctx.fillStyle = palette.accent;
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(item.catHeader.toUpperCase(), leftX, y + 12);
      ctx.restore();
      y += 18;
    }
    for (let i = 0; i < item.blocks.length; i++) {
      const lines = item.blocks[i];
      ctx.beginPath();
      ctx.arc(leftX + 4, y + bodySpec.size * 0.65, 2.3, 0, Math.PI * 2);
      ctx.fillStyle = palette.accent;
      ctx.fill();
      y = drawLines(ctx, lines, leftX + indent, y, bodySpec, iconMap, palette);
      if (i < item.blocks.length - 1) y += subGap;
    }
    y += itemGap;
  }
  return laid.length ? y - itemGap : y;
}

async function renderBriefPanelCard(cardEl, palette) {
  const heading =
    cardEl.querySelector(".panel-header h2")?.textContent?.trim() ||
    (cardEl.classList.contains("pulse-panel") ? "Week in Brief" : "Sunday Digest");
  const items = extractBulletItems(cardEl.querySelector(".executive-list"));
  const editionDate = getEditionDateText();
  const isWeekly = document.body.classList.contains("weekly-page");

  const iconMap = await preloadIcons(collectBulletTokens(items));
  const cardW = CARD_LOGICAL_W - OUTER_PAD * 2;
  const innerW = cardW - CARD_PAD_X * 2;
  const bodySpec = { size: 13.5, lineHeight: 20.5, weight: 400, family: FONT_SANS, color: palette.inkSecondary, boldColor: palette.ink };

  const probeCtx = document.createElement("canvas").getContext("2d");
  const measured = measureBulletList(probeCtx, items, innerW, bodySpec, iconMap);

  const topRowH = 28;
  const titleH = 30;
  const footerH = 30;
  const naturalCardH = CARD_PAD_Y + topRowH + titleH + measured.totalH + 18 + footerH + CARD_PAD_Y - 6;
  const cardH = Math.max(naturalCardH, MIN_TOTAL_H - OUTER_PAD * 2);
  const extraSpace = Math.max(0, cardH - naturalCardH);
  const totalH = Math.ceil(cardH + OUTER_PAD * 2);

  const { canvas, ctx } = createRetinaCanvas(totalH);
  drawCardFrame(ctx, totalH, cardW, cardH, palette);

  const leftX = OUTER_PAD + CARD_PAD_X;
  const rightX = OUTER_PAD + cardW - CARD_PAD_X;
  let y = OUTER_PAD + CARD_PAD_Y;

  drawTopRow(ctx, { leftX, rightX, y, badgeText: isWeekly ? "Weekly Briefing" : "Daily Briefing", editionDate, palette });
  y += 30 + Math.round(extraSpace * 0.25);

  ctx.save();
  ctx.font = `600 19px ${FONT_SERIF}`;
  ctx.fillStyle = palette.ink;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(heading, leftX, y + 17);
  ctx.restore();
  y += 28;

  drawBulletList(ctx, measured, leftX, y, bodySpec, iconMap, palette);

  const footerTopY = OUTER_PAD + cardH - (footerH + CARD_PAD_Y - 6);
  drawFooter(ctx, {
    leftX,
    rightX,
    y: footerTopY,
    innerW,
    sourceText: heading,
    iconMap,
    palette,
  });
  return canvas;
}

/* ---------- Card Type 5: Daily Conflict Tracker ---------- */

async function renderConflictCard(cardEl, palette) {
  const region = cardEl.querySelector(".conflict-region")?.textContent?.trim() || "Conflict";
  const statusEl = cardEl.querySelector(".status-badge");
  const status = statusEl?.textContent?.trim() || "";
  const titleEl = cardEl.querySelector("h3");
  const summaryEl = cardEl.querySelector(".conflict-summary");
  const intensityText = cardEl.querySelector(".intensity-meta")?.textContent?.replace(/\s+/g, " ").trim() || "";
  const sparkWrap = cardEl.querySelector(".intensity-spark-wrap");
  const sparkValues = parseJsonAttr(sparkWrap, "data-values");

  const titleTokens = titleEl ? extractRichTokens(titleEl) : [];
  const bodyTokens = summaryEl ? extractRichTokens(summaryEl) : [];
  const timelineItems = [...cardEl.querySelectorAll(".timeline-list li")]
    .slice(0, 3)
    .map((li) => {
      const a = li.querySelector("a");
      const src = li.querySelector(".timeline-src")?.textContent?.trim() || "";
      const toks = a ? extractRichTokens(a) : extractRichTokens(li);
      if (src) toks.push({ type: "text", text: ` (${src})`, bold: false, italic: false });
      return toks;
    })
    .filter((t) => t.length > 0);

  const editionDate = getEditionDateText();
  const iconMap = await preloadIcons([titleTokens, bodyTokens, ...timelineItems]);

  const cardW = CARD_LOGICAL_W - OUTER_PAD * 2;
  const innerW = cardW - CARD_PAD_X * 2;
  const titleSpec = { size: 19.5, lineHeight: 26, weight: 600, family: FONT_SERIF, color: palette.ink, boldColor: palette.ink };
  const bodySpec = { size: 14, lineHeight: 21.5, weight: 400, family: FONT_SANS, color: palette.inkSecondary, boldColor: palette.ink };
  const tlSpec = { size: 12.5, lineHeight: 18.5, weight: 400, family: FONT_SANS, color: palette.inkSecondary, boldColor: palette.ink };

  const probeCtx = document.createElement("canvas").getContext("2d");
  const titleLines = layoutLines(probeCtx, titleTokens, innerW, titleSpec, iconMap);
  const bodyLines = layoutLines(probeCtx, bodyTokens, innerW, bodySpec, iconMap);
  const tlLinesList = timelineItems.map((toks) => layoutLines(probeCtx, toks, innerW - 12, tlSpec, iconMap));

  const topRowH = 28;
  const intensityH = intensityText || sparkValues.length >= 2 ? 44 : 0;
  let tlH = 0;
  if (tlLinesList.length) {
    tlH = 14;
    for (const lines of tlLinesList) tlH += lines.length * tlSpec.lineHeight + 6;
  }

  const middleH =
    (titleLines.length ? titleLines.length * titleSpec.lineHeight + 10 : 0) +
    (intensityH ? intensityH + 12 : 0) +
    (bodyLines.length ? bodyLines.length * bodySpec.lineHeight + 12 : 0) +
    tlH;
  const footerH = 30;
  const naturalCardH = CARD_PAD_Y + topRowH + middleH + 10 + footerH + CARD_PAD_Y - 6;
  const cardH = Math.max(naturalCardH, MIN_TOTAL_H - OUTER_PAD * 2);
  const extraSpace = Math.max(0, cardH - naturalCardH);
  const totalH = Math.ceil(cardH + OUTER_PAD * 2);

  const { canvas, ctx } = createRetinaCanvas(totalH);
  drawCardFrame(ctx, totalH, cardW, cardH, palette);

  const leftX = OUTER_PAD + CARD_PAD_X;
  const rightX = OUTER_PAD + cardW - CARD_PAD_X;
  let y = OUTER_PAD + CARD_PAD_Y;

  drawTopRow(ctx, {
    leftX,
    rightX,
    y,
    badgeText: region,
    badgeTone: "neutral",
    secondaryBadge: status ? { text: status, tone: status.toLowerCase() } : null,
    editionDate,
    palette,
  });
  y += 28 + Math.round(extraSpace * 0.35);

  if (titleLines.length) {
    y = drawLines(ctx, titleLines, leftX, y, titleSpec, iconMap, palette) + 10;
  }

  if (intensityH) {
    drawRoundedRect(ctx, leftX, y, innerW, intensityH, 8);
    ctx.fillStyle = palette.calloutBg;
    ctx.fill();
    if (intensityText) {
      ctx.save();
      ctx.font = `500 11px ${FONT_MONO}`;
      ctx.fillStyle = palette.inkSecondary;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(intensityText, leftX + 10, y + intensityH / 2);
      ctx.restore();
    }
    if (sparkValues.length >= 2) {
      const sparkTone = toneColors(status.toLowerCase(), palette);
      drawSparklineOnCanvas(ctx, {
        x: rightX - 96,
        y: y + 4,
        w: 88,
        h: intensityH - 8,
        values: sparkValues,
        strokeColor: sparkTone.fg,
      });
    }
    y += intensityH + 12;
  }

  if (bodyLines.length) {
    y = drawLines(ctx, bodyLines, leftX, y, bodySpec, iconMap, palette) + 12;
  }

  if (tlLinesList.length) {
    ctx.beginPath();
    ctx.moveTo(leftX, y);
    ctx.lineTo(rightX, y);
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 1;
    ctx.stroke();
    y += 10;
    for (const lines of tlLinesList) {
      ctx.beginPath();
      ctx.arc(leftX + 3.5, y + tlSpec.size * 0.65, 2, 0, Math.PI * 2);
      ctx.fillStyle = palette.inkMuted;
      ctx.fill();
      y = drawLines(ctx, lines, leftX + 12, y, tlSpec, iconMap, palette) + 6;
    }
  }

  const footerTopY = OUTER_PAD + cardH - (footerH + CARD_PAD_Y - 6);
  drawFooter(ctx, { leftX, rightX, y: Math.max(y + 4, footerTopY), innerW, sourceText: "Global Conflict Tracker", iconMap, palette });
  return canvas;
}

/* ---------- Card Type 6: Daily US Politics Prediction Market ---------- */

async function renderPolyCard(cardEl, palette) {
  const qEl = cardEl.querySelector(".poly-q");
  const pctText = cardEl.querySelector(".poly-pct")?.textContent?.trim() || "";
  const deltaEl = cardEl.querySelector(".poly-foot .delta-pill");
  const deltaText = deltaEl?.textContent?.trim() || "";
  const deltaTone = deltaEl?.classList.contains("pos")
    ? "pos"
    : deltaEl?.classList.contains("neg")
    ? "neg"
    : "flat";
  const footSrc = cardEl.querySelector(".poly-foot span:first-child")?.textContent?.trim() || "Prediction Market";
  const sparkWrap = cardEl.querySelector(".poly-spark-wrap");
  const sparkValues = parseJsonAttr(sparkWrap, "data-values");

  const titleTokens = qEl ? extractRichTokens(qEl) : [];
  const editionDate = getEditionDateText();
  const iconMap = await preloadIcons([titleTokens]);

  const cardW = CARD_LOGICAL_W - OUTER_PAD * 2;
  const innerW = cardW - CARD_PAD_X * 2;
  const titleSpec = { size: 19, lineHeight: 26, weight: 600, family: FONT_SERIF, color: palette.ink, boldColor: palette.ink };
  const probeCtx = document.createElement("canvas").getContext("2d");
  const titleLines = layoutLines(probeCtx, titleTokens, innerW, titleSpec, iconMap);

  const topRowH = 28;
  const oddsRowH = 42;
  const chartH = sparkValues.length >= 2 ? 96 : 0;
  const middleH =
    (titleLines.length ? titleLines.length * titleSpec.lineHeight + 16 : 0) +
    oddsRowH +
    14 +
    (chartH ? chartH + 14 : 0);
  const footerH = 30;
  const naturalCardH = CARD_PAD_Y + topRowH + middleH + footerH + CARD_PAD_Y - 6;
  const cardH = Math.max(naturalCardH, MIN_TOTAL_H - OUTER_PAD * 2);
  const extraSpace = Math.max(0, cardH - naturalCardH);
  const totalH = Math.ceil(cardH + OUTER_PAD * 2);

  const { canvas, ctx } = createRetinaCanvas(totalH);
  drawCardFrame(ctx, totalH, cardW, cardH, palette);

  const leftX = OUTER_PAD + CARD_PAD_X;
  const rightX = OUTER_PAD + cardW - CARD_PAD_X;
  let y = OUTER_PAD + CARD_PAD_Y;

  drawTopRow(ctx, { leftX, rightX, y, badgeText: "Prediction Market", editionDate, palette });
  y += 28 + Math.round(extraSpace * 0.4);

  if (titleLines.length) {
    y = drawLines(ctx, titleLines, leftX, y, titleSpec, iconMap, palette) + 16;
  }

  // Hero odds + 24h delta pill
  ctx.save();
  ctx.font = `700 32px ${FONT_MONO}`;
  ctx.fillStyle = palette.ink;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(pctText, leftX, y + oddsRowH / 2);
  const pctW = ctx.measureText(pctText).width;
  ctx.restore();

  if (deltaText) {
    const dColors = toneColors(deltaTone, palette);
    drawPill(ctx, leftX + pctW + 12, y + (oddsRowH - 22) / 2, deltaText, {
      bg: dColors.bg,
      fg: dColors.fg,
      fontSize: 11,
      height: 22,
      padX: 9,
    });
  }
  y += oddsRowH + 14;

  if (chartH) {
    drawRoundedRect(ctx, leftX, y, innerW, chartH, 10);
    ctx.fillStyle = palette.calloutBg;
    ctx.fill();
    const trend = sparkValues[sparkValues.length - 1] - sparkValues[0];
    const strokeColor = trend > 0.5 ? palette.pos : trend < -0.5 ? palette.neg : palette.accent;
    drawSparklineOnCanvas(ctx, {
      x: leftX + 8,
      y: y + 10,
      w: innerW - 16,
      h: chartH - 24,
      values: sparkValues,
      strokeColor,
      fillTopAlpha: 0.18,
    });
    ctx.save();
    ctx.font = `500 10px ${FONT_MONO}`;
    ctx.fillStyle = palette.inkMuted;
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.fillText("30D PROBABILITY TREND", leftX + 10, y + chartH - 6);
    ctx.restore();
  }

  const footerTopY = OUTER_PAD + cardH - (footerH + CARD_PAD_Y - 6);
  drawFooter(ctx, { leftX, rightX, y: footerTopY, innerW, sourceText: footSrc, iconMap, palette });
  return canvas;
}

/* ---------- Card Type 7: Daily Expanded Stock / Market Card ---------- */

async function renderStockCard(cardEl, palette) {
  const nameEl = cardEl.querySelector(".quote-name");
  const sym = cardEl.querySelector(".quote-sym")?.textContent?.trim() || cardEl.dataset.symbol || "";
  const priceText = cardEl.querySelector(".quote-price")?.textContent?.trim() || "";
  const deltaEl = cardEl.querySelector(".quote-mid .delta-pill");
  const deltaText = deltaEl?.textContent?.trim() || "";
  const deltaTone = deltaEl?.classList.contains("pos")
    ? "pos"
    : deltaEl?.classList.contains("neg")
    ? "neg"
    : "flat";
  const sparkWrap = cardEl.querySelector(".sparkline-wrap");
  const tfRaw = (sparkWrap?.dataset?.kind || "1d").toLowerCase();
  const tfLabel = tfRaw === "5d" ? "7D" : tfRaw.toUpperCase();
  const sparkValues = parseJsonAttr(sparkWrap, "data-values");
  const sparkXs = parseJsonAttr(sparkWrap, "data-xs");

  const stats = [...cardEl.querySelectorAll(".quote-expanded-stats .quote-stat")].map((s) => {
    const valEl = s.querySelector(".quote-stat-val");
    const tone = valEl?.classList.contains("pos")
      ? "pos"
      : valEl?.classList.contains("neg")
      ? "neg"
      : "ink";
    return {
      label: s.querySelector(".quote-stat-label")?.textContent?.trim() || "",
      val: valEl?.textContent?.trim() || "",
      tone,
    };
  });

  const nameTokens = nameEl ? extractRichTokens(nameEl) : [];
  const editionDate = getEditionDateText();
  const iconMap = await preloadIcons([nameTokens]);

  const cardW = CARD_LOGICAL_W - OUTER_PAD * 2;
  const innerW = cardW - CARD_PAD_X * 2;
  const titleSpec = { size: 20, lineHeight: 26, weight: 600, family: FONT_SERIF, color: palette.ink, boldColor: palette.ink };
  const probeCtx = document.createElement("canvas").getContext("2d");
  const nameLines = layoutLines(probeCtx, nameTokens, innerW - 70, titleSpec, iconMap);

  const topRowH = 28;
  const priceRowH = 40;
  const chartH = 120;
  const statsH = stats.length ? 48 : 0;
  const middleH =
    (nameLines.length ? nameLines.length * titleSpec.lineHeight + 8 : 0) +
    priceRowH +
    14 +
    chartH +
    (statsH ? 16 + statsH : 0);
  const footerH = 30;
  const naturalCardH = CARD_PAD_Y + topRowH + middleH + 14 + footerH + CARD_PAD_Y - 6;
  const cardH = Math.max(naturalCardH, MIN_TOTAL_H - OUTER_PAD * 2);
  const extraSpace = Math.max(0, cardH - naturalCardH);
  const totalH = Math.ceil(cardH + OUTER_PAD * 2);

  const { canvas, ctx } = createRetinaCanvas(totalH);
  drawCardFrame(ctx, totalH, cardW, cardH, palette);

  const leftX = OUTER_PAD + CARD_PAD_X;
  const rightX = OUTER_PAD + cardW - CARD_PAD_X;
  let y = OUTER_PAD + CARD_PAD_Y;

  drawTopRow(ctx, {
    leftX,
    rightX,
    y,
    badgeText: sym || "MARKET",
    badgeTone: "neutral",
    secondaryBadge: { text: tfLabel, tone: "accent" },
    editionDate,
    palette,
  });
  y += 28 + Math.round(extraSpace * 0.35);

  if (nameLines.length) {
    y = drawLines(ctx, nameLines, leftX, y, titleSpec, iconMap, palette) + 8;
  }

  // Hero price + delta pill
  ctx.save();
  ctx.font = `700 30px ${FONT_MONO}`;
  ctx.fillStyle = palette.ink;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(priceText, leftX, y + priceRowH / 2);
  const priceW = ctx.measureText(priceText).width;
  ctx.restore();

  if (deltaText) {
    const dColors = toneColors(deltaTone, palette);
    drawPill(ctx, leftX + priceW + 12, y + (priceRowH - 23) / 2, deltaText, {
      bg: dColors.bg,
      fg: dColors.fg,
      fontSize: 12,
      height: 23,
      padX: 10,
    });
  }
  y += priceRowH + 14;

  // Chart panel
  drawRoundedRect(ctx, leftX, y, innerW, chartH, 10);
  ctx.fillStyle = palette.calloutBg;
  ctx.fill();
  const chartStroke = deltaTone === "pos" ? palette.pos : deltaTone === "neg" ? palette.neg : palette.inkMuted;
  if (sparkValues.length >= 2) {
    drawSparklineOnCanvas(ctx, {
      x: leftX + 8,
      y: y + 12,
      w: innerW - 16,
      h: chartH - 24,
      values: sparkValues,
      xs: sparkXs.length === sparkValues.length ? sparkXs : null,
      strokeColor: chartStroke,
      fillTopAlpha: 0.18,
    });
  }
  y += chartH + 16;

  // 5-column expanded stats
  if (stats.length) {
    const colW = innerW / stats.length;
    stats.forEach((st, idx) => {
      const cx = leftX + idx * colW;
      ctx.save();
      ctx.font = `500 9.5px ${FONT_MONO}`;
      ctx.fillStyle = palette.inkMuted;
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(st.label.toUpperCase(), cx, y + 12);

      ctx.font = `600 12px ${FONT_MONO}`;
      ctx.fillStyle = st.tone === "pos" ? palette.pos : st.tone === "neg" ? palette.neg : palette.ink;
      ctx.fillText(st.val, cx, y + 30);
      ctx.restore();
    });
  }

  const footerTopY = OUTER_PAD + cardH - (footerH + CARD_PAD_Y - 6);
  drawFooter(ctx, { leftX, rightX, y: footerTopY, innerW, sourceText: "Market Snapshot", iconMap, palette });
  return canvas;
}

/* ---------- Card Type 8: Page-Wise Share — Daily Overview & Brief ---------- */

async function renderDailyOverviewCard(palette) {
  const editionDate = getEditionDateText();
  const kpiCards = [...document.querySelectorAll("#kpi-strip .kpi-card")].map((el) => {
    const pillEl = el.querySelector(".delta-pill, .status-badge");
    let tone = "neutral";
    if (pillEl?.classList.contains("pos") || pillEl?.classList.contains("de-escalating")) tone = "pos";
    else if (pillEl?.classList.contains("neg") || pillEl?.classList.contains("escalating")) tone = "neg";
    else if (pillEl?.classList.contains("elevated")) tone = "warn";
    return {
      label: el.querySelector(".kpi-label")?.textContent?.trim() || "",
      value: el.querySelector(".kpi-value")?.textContent?.trim() || "",
      pill: pillEl?.textContent?.trim() || "",
      tone,
      sub: el.querySelector(".kpi-sub")?.textContent?.trim() || "",
    };
  });

  const morningItems = extractBulletItems(document.getElementById("executive-list"));
  const afternoonPanel = document.getElementById("afternoon-panel");
  const afternoonVisible = afternoonPanel && !afternoonPanel.classList.contains("hidden");
  const afternoonItems = afternoonVisible ? extractBulletItems(document.getElementById("afternoon-list")) : [];

  const iconMap = await preloadIcons([
    ...collectBulletTokens(morningItems),
    ...collectBulletTokens(afternoonItems),
  ]);

  const cardW = CARD_LOGICAL_W - OUTER_PAD * 2;
  const innerW = cardW - CARD_PAD_X * 2;
  const bodySpec = { size: 13, lineHeight: 19.5, weight: 400, family: FONT_SANS, color: palette.inkSecondary, boldColor: palette.ink };
  const probeCtx = document.createElement("canvas").getContext("2d");

  const morningMeasured = measureBulletList(probeCtx, morningItems, innerW, bodySpec, iconMap);
  const afternoonMeasured = afternoonItems.length
    ? measureBulletList(probeCtx, afternoonItems, innerW, bodySpec, iconMap)
    : null;

  const topRowH = 28;
  const kpiGap = 8;
  const kpiTileH = 62;
  const kpiRows = kpiCards.length ? Math.ceil(kpiCards.length / 2) : 0;
  const kpiGridH = kpiRows ? kpiRows * kpiTileH + (kpiRows - 1) * kpiGap + 16 : 0;

  const morningH = morningItems.length ? 26 + morningMeasured.totalH + 16 : 0;
  const afternoonH = afternoonMeasured ? 32 + afternoonMeasured.totalH + 16 : 0;
  const footerH = 30;

  const naturalCardH = CARD_PAD_Y + topRowH + 8 + kpiGridH + morningH + afternoonH + footerH + CARD_PAD_Y - 6;
  const cardH = Math.max(naturalCardH, MIN_TOTAL_H - OUTER_PAD * 2);
  const totalH = Math.ceil(cardH + OUTER_PAD * 2);

  const { canvas, ctx } = createRetinaCanvas(totalH);
  drawCardFrame(ctx, totalH, cardW, cardH, palette);

  const leftX = OUTER_PAD + CARD_PAD_X;
  const rightX = OUTER_PAD + cardW - CARD_PAD_X;
  let y = OUTER_PAD + CARD_PAD_Y;

  drawTopRow(ctx, { leftX, rightX, y, badgeText: "Daily Briefing", editionDate, palette });
  y += 36;

  // 2x2 KPI Signals strip
  if (kpiCards.length) {
    const tileW = (innerW - kpiGap) / 2;
    kpiCards.forEach((k, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const tx = leftX + col * (tileW + kpiGap);
      const ty = y + row * (kpiTileH + kpiGap);
      drawRoundedRect(ctx, tx, ty, tileW, kpiTileH, 8);
      ctx.fillStyle = palette.calloutBg;
      ctx.fill();

      ctx.save();
      ctx.font = `600 9px ${FONT_MONO}`;
      ctx.fillStyle = palette.inkMuted;
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(k.label.toUpperCase().slice(0, 24), tx + 10, ty + 16);

      ctx.font = `700 13.5px ${FONT_MONO}`;
      ctx.fillStyle = palette.ink;
      const valTrunc = k.value.length > 14 ? `${k.value.slice(0, 13)}…` : k.value;
      ctx.fillText(valTrunc, tx + 10, ty + 35);

      if (k.pill) {
        const pCol = toneColors(k.tone, palette);
        drawPill(ctx, tx + tileW - 8, ty + 21, k.pill, {
          bg: pCol.bg,
          fg: pCol.fg,
          fontSize: 9.5,
          height: 17,
          padX: 5,
          align: "right",
        });
      }

      if (k.sub) {
        ctx.font = `400 10px ${FONT_SANS}`;
        ctx.fillStyle = palette.inkMuted;
        let subStr = k.sub;
        while (subStr.length > 8 && ctx.measureText(subStr).width > tileW - 20) {
          subStr = `${subStr.slice(0, -2)}…`;
        }
        ctx.fillText(subStr, tx + 10, ty + 52);
      }
      ctx.restore();
    });
    y += kpiGridH;
  }

  const drawSectionLabel = (text) => {
    ctx.save();
    ctx.font = `600 16px ${FONT_SERIF}`;
    ctx.fillStyle = palette.ink;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(text, leftX, y + 14);
    ctx.restore();
    y += 26;
  };

  if (morningItems.length) {
    drawSectionLabel("Morning Brief");
    y = drawBulletList(ctx, morningMeasured, leftX, y, bodySpec, iconMap, palette) + 16;
  }

  if (afternoonMeasured) {
    ctx.beginPath();
    ctx.moveTo(leftX, y - 4);
    ctx.lineTo(rightX, y - 4);
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 1;
    ctx.stroke();
    y += 6;
    drawSectionLabel("Afternoon Brief");
    y = drawBulletList(ctx, afternoonMeasured, leftX, y, bodySpec, iconMap, palette) + 16;
  }

  const footerTopY = OUTER_PAD + cardH - (footerH + CARD_PAD_Y - 6);
  drawFooter(ctx, {
    leftX,
    rightX,
    y: Math.max(y, footerTopY),
    innerW,
    sourceText: "Overview & Brief",
    brandText: "colintan.dev/briefing",
    iconMap,
    palette,
  });
  return canvas;
}

/* ---------- Card Type 9: Page-Wise Share — Weekly Digest & Quote ---------- */

async function renderWeeklyOverviewCard(palette) {
  const editionDate = getEditionDateText();
  const digestItems = extractBulletItems(document.getElementById("weekly-digest-list"));

  const quoteCard = document.getElementById("featured-quote-card");
  const hasQuote = quoteCard && !quoteCard.classList.contains("hidden");
  const quoteTokens = hasQuote ? extractRichTokens(quoteCard.querySelector("blockquote")) : [];
  const authorText = hasQuote ? quoteCard.querySelector(".quote-card-author")?.textContent?.trim() || "" : "";
  const contextText = hasQuote ? quoteCard.querySelector(".quote-card-context")?.textContent?.trim() || "" : "";
  const attrLine = [authorText, contextText].filter(Boolean).join(" ");

  const iconMap = await preloadIcons([
    ...collectBulletTokens(digestItems),
    quoteTokens,
  ]);

  const cardW = CARD_LOGICAL_W - OUTER_PAD * 2;
  const innerW = cardW - CARD_PAD_X * 2;
  const bodySpec = { size: 13.5, lineHeight: 20, weight: 400, family: FONT_SANS, color: palette.inkSecondary, boldColor: palette.ink };
  const quoteSpec = { size: 15, lineHeight: 22, weight: 500, family: FONT_SERIF, color: palette.ink, boldColor: palette.ink };
  const attrSpec = { size: 11.5, lineHeight: 16.5, weight: 500, family: FONT_SANS, color: palette.inkMuted, boldColor: palette.ink };

  const probeCtx = document.createElement("canvas").getContext("2d");
  const digestMeasured = measureBulletList(probeCtx, digestItems, innerW, bodySpec, iconMap);

  const qPadX = 14;
  const qPadY = 12;
  const italicQuoteTokens = quoteTokens.map((t) => (t.type === "text" ? { ...t, italic: true } : t));
  const quoteLines = hasQuote ? layoutLines(probeCtx, italicQuoteTokens, innerW - qPadX * 2 - 4, quoteSpec, iconMap) : [];
  const attrLines = attrLine
    ? layoutLines(probeCtx, [{ type: "text", text: attrLine, bold: false, italic: false }], innerW - qPadX * 2 - 4, attrSpec, iconMap)
    : [];

  const quoteBoxH = quoteLines.length
    ? qPadY + 16 + quoteLines.length * quoteSpec.lineHeight + (attrLines.length ? 6 + attrLines.length * attrSpec.lineHeight : 0) + qPadY
    : 0;

  const topRowH = 28;
  const digestH = digestItems.length ? 26 + digestMeasured.totalH + 16 : 0;
  const quoteSectionH = quoteBoxH ? quoteBoxH + 16 : 0;
  const footerH = 30;
  const naturalCardH = CARD_PAD_Y + topRowH + 8 + digestH + quoteSectionH + footerH + CARD_PAD_Y - 6;
  const cardH = Math.max(naturalCardH, MIN_TOTAL_H - OUTER_PAD * 2);
  const totalH = Math.ceil(cardH + OUTER_PAD * 2);

  const { canvas, ctx } = createRetinaCanvas(totalH);
  drawCardFrame(ctx, totalH, cardW, cardH, palette);

  const leftX = OUTER_PAD + CARD_PAD_X;
  const rightX = OUTER_PAD + cardW - CARD_PAD_X;
  let y = OUTER_PAD + CARD_PAD_Y;

  drawTopRow(ctx, { leftX, rightX, y, badgeText: "Weekly Briefing", editionDate, palette });
  y += 36;

  if (digestItems.length) {
    ctx.save();
    ctx.font = `600 17px ${FONT_SERIF}`;
    ctx.fillStyle = palette.ink;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText("Sunday Digest", leftX, y + 14);
    ctx.restore();
    y += 26;
    y = drawBulletList(ctx, digestMeasured, leftX, y, bodySpec, iconMap, palette) + 16;
  }

  if (quoteBoxH) {
    drawRoundedRect(ctx, leftX, y, innerW, quoteBoxH, 8);
    ctx.fillStyle = palette.calloutBg;
    ctx.fill();
    drawRoundedRect(ctx, leftX, y, 3.5, quoteBoxH, 2);
    ctx.fillStyle = palette.accent;
    ctx.fill();

    let qy = y + qPadY;
    ctx.save();
    ctx.font = `600 9.5px ${FONT_MONO}`;
    ctx.fillStyle = palette.accent;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText("QUOTE OF THE WEEK", leftX + qPadX + 3, qy + 9);
    ctx.restore();
    qy += 16;

    qy = drawLines(ctx, quoteLines, leftX + qPadX + 3, qy, quoteSpec, iconMap, palette);
    if (attrLines.length) {
      qy += 6;
      drawLines(ctx, attrLines, leftX + qPadX + 3, qy, attrSpec, iconMap, palette);
    }
    y += quoteBoxH + 16;
  }

  const footerTopY = OUTER_PAD + cardH - (footerH + CARD_PAD_Y - 6);
  drawFooter(ctx, {
    leftX,
    rightX,
    y: Math.max(y, footerTopY),
    innerW,
    sourceText: "Digest & Quote",
    brandText: "colintan.dev/weekly",
    iconMap,
    palette,
  });
  return canvas;
}

/* ---------- Public Entrypoint ---------- */

export async function renderCardToPngBlob(cardEl, { title = "briefing-card", mode = "" } = {}) {
  const isPageMode = mode === "page-daily" || mode === "page-weekly";
  if (typeof document === "undefined" || (!isPageMode && !cardEl)) {
    throw new Error("No card element available");
  }
  if (document.fonts?.ready) {
    await Promise.race([
      document.fonts.ready,
      new Promise((r) => window.setTimeout(r, 400)),
    ]);
  }

  const palette = getThemePalette();
  let canvas;

  if (mode === "page-daily") {
    canvas = await renderDailyOverviewCard(palette);
  } else if (mode === "page-weekly") {
    canvas = await renderWeeklyOverviewCard(palette);
  } else if (cardEl.classList.contains("quote-card") && cardEl.dataset.symbol) {
    canvas = await renderStockCard(cardEl, palette);
  } else if (cardEl.classList.contains("quote-card")) {
    canvas = await renderQuoteCard(cardEl, palette);
  } else if (cardEl.classList.contains("brief-panel")) {
    canvas = await renderBriefPanelCard(cardEl, palette);
  } else if (cardEl.classList.contains("history-milestone")) {
    canvas = await renderMilestoneCard(cardEl, palette);
  } else if (cardEl.classList.contains("conflict-card")) {
    canvas = await renderConflictCard(cardEl, palette);
  } else if (cardEl.classList.contains("poly-card")) {
    canvas = await renderPolyCard(cardEl, palette);
  } else {
    canvas = await renderStandardCard(cardEl, palette);
  }

  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Canvas export failed"))),
      "image/png"
    );
  });

  const slug =
    String(title || "briefing-card")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "briefing-card";
  const filename = `${slug}.png`;
  const file = typeof File !== "undefined" ? new File([blob], filename, { type: "image/png" }) : null;
  return { blob, file, filename };
}
