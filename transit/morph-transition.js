/**
 * Smooth Schematic <-> Geographic Morph Transition Engine (2D Canvas Overlay)
 *
 * Interpolates every station and rail segment between:
 *  - Schematic screen coordinates (computed from the live SVG viewBox & rect)
 *  - Geographic screen coordinates (projected via MapLibre's map.project([lon, lat]))
 *
 * Labels fade out during the morph so 60fps stays effortless on both desktop and mobile,
 * and octilinear schematic elbows smoothly un-bend into geographic track segments (and vice versa).
 */

const MORPH_DURATION_MS = 680;

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function prefersReducedMotion() {
  return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
}

/**
 * Compute exact SVG -> main-container CSS pixel transform matching SVG preserveAspectRatio="xMidYMid meet".
 */
function buildSvgToMainTransform(svgEl, mainRect) {
  const vbAttr = svgEl.getAttribute("viewBox");
  if (!vbAttr) return null;
  const [vbX, vbY, vbW, vbH] = vbAttr.split(/[\s,]+/).map(Number);
  const svgRect = svgEl.getBoundingClientRect();
  if (!svgRect.width || !svgRect.height || !vbW || !vbH) return null;

  const scale = Math.min(svgRect.width / vbW, svgRect.height / vbH);
  const renderedW = vbW * scale;
  const renderedH = vbH * scale;
  const offX = svgRect.left - mainRect.left + (svgRect.width - renderedW) / 2;
  const offY = svgRect.top - mainRect.top + (svgRect.height - renderedH) / 2;

  return {
    scale,
    toMain(x, y) {
      return [offX + (x - vbX) * scale, offY + (y - vbY) * scale];
    },
  };
}

/**
 * Compute the 3 control points [p1, mid, p2] of an RMP edge in schematic coordinates,
 * matching schematic-renderer.js so t=0 aligns pixel-for-pixel with the SVG.
 */
function computeRmpEdgePoints(x1, y1, x2, y2, geomCode, sf, offFrom, offTo) {
  const startFrom = sf === 0 ? "from" : "to";

  if (geomCode === "d") {
    const [x1a, y1a, x2a, y2a] = startFrom === "from" ? [x1, y1, x2, y2] : [x2, y2, x1, y1];
    const adx = Math.abs(x2a - x1a);
    const ady = Math.abs(y2a - y1a);
    const hv = adx < ady ? "vertical" : "horizontal";
    const [o1, o2] = startFrom === "from" ? [offFrom, offTo] : [offTo, offFrom];
    const alignsHorizontal = hv === "horizontal" && Math.abs(y1a + o1 - (y2a + o2)) < 1.5;
    const alignsVertical = hv === "vertical" && Math.abs(x1a + o1 - (x2a + o2)) < 1.5;
    const axisAligned = adx < 1 || ady < 1 || alignsHorizontal || alignsVertical;
    const pureDiag = !axisAligned && Math.abs(adx - ady) < 1;
    const diagSign = (x2a - x1a) * (y2a - y1a) < 0 ? 1 : -1;
    const dx1 = pureDiag ? o1 * Math.SQRT1_2 : hv === "horizontal" ? 0 : o1;
    const dy1 = pureDiag ? o1 * Math.SQRT1_2 * diagSign : hv === "horizontal" ? o1 : 0;
    const dx2 = axisAligned ? (hv === "horizontal" ? 0 : o2) : o2 * Math.SQRT1_2;
    const dy2 = axisAligned ? (hv === "horizontal" ? o2 : 0) : o2 * Math.SQRT1_2 * diagSign;
    const [x1b, y1b, x2b, y2b] = [x1a + dx1, y1a + dy1, x2a + dx2, y2a + dy2];
    const mx = hv === "horizontal" ? x2b + Math.abs(y2b - y1b) * (x2b - x1b > 0 ? -1 : 1) : x1b;
    const my = hv === "horizontal" ? y1b : y2b + Math.abs(x2b - x1b) * (y2b - y1b > 0 ? -1 : 1);
    const [fx1, fy1, fx2, fy2] = startFrom === "from" ? [x1b, y1b, x2b, y2b] : [x2b, y2b, x1b, y1b];
    return [[fx1, fy1], [mx, my], [fx2, fy2]];
  }

  if (geomCode === "p") {
    const [o1, o2] = startFrom === "from" ? [offFrom, offTo] : [offTo, offFrom];
    const [dx1, dy1, dx2, dy2] = startFrom === "from" ? [0, o1, o2, 0] : [o1, 0, 0, o2];
    const mx = startFrom === "from" ? x2 + dx2 : x1 + dx1;
    const my = startFrom === "from" ? y1 + dy1 : y2 + dy2;
    return [[x1 + dx1, y1 + dy1], [mx, my], [x2 + dx2, y2 + dy2]];
  }

  if (geomCode === "r") {
    const [o1, o2] = startFrom === "from" ? [offFrom, offTo] : [offTo, offFrom];
    const [dx1, dy1, dx2, dy2] = startFrom === "from" ? [0, o1, o2, 0] : [o1, 0, 0, o2];
    const s = Math.SQRT1_2;
    const rx1 = x1 * s + y1 * s;
    const ry1 = -x1 * s + y1 * s;
    const rx2 = x2 * s + y2 * s;
    const ry2 = -x2 * s + y2 * s;
    const rx1o = rx1 + dx1;
    const ry1o = ry1 + dy1;
    const rx2o = rx2 + dx2;
    const ry2o = ry2 + dy2;
    const x1o = rx1o * s - ry1o * s;
    const y1o = rx1o * s + ry1o * s;
    const x2o = rx2o * s - ry2o * s;
    const y2o = rx2o * s + ry2o * s;
    const rx = startFrom === "from" ? rx2 + dx2 : rx1 + dx1;
    const ry = startFrom === "from" ? ry1 + dy1 : ry2 + dy2;
    const mx = rx * s - ry * s;
    const my = rx * s + ry * s;
    return [[x1o, y1o], [mx, my], [x2o, y2o]];
  }

  return [[x1, y1], [(x1 + x2) / 2, (y1 + y2) / 2], [x2, y2]];
}

function strokeRoundedCorner(ctx, x1, y1, mx, my, x2, y2, radius) {
  const dx1 = x1 - mx;
  const dy1 = y1 - my;
  const len1 = Math.hypot(dx1, dy1);
  const dx2 = x2 - mx;
  const dy2 = y2 - my;
  const len2 = Math.hypot(dx2, dy2);

  ctx.beginPath();
  ctx.moveTo(x1, y1);
  if (len1 < 0.5 || len2 < 0.5 || radius <= 0.2) {
    ctx.lineTo(mx, my);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    return;
  }

  const cross = Math.abs((dx1 * dy2 - dy1 * dx2) / (len1 * len2));
  if (cross < 0.015) {
    ctx.lineTo(x2, y2);
    ctx.stroke();
    return;
  }

  const r = Math.min(radius, len1 * 0.48, len2 * 0.48);
  const ax = mx + (dx1 / len1) * r;
  const ay = my + (dy1 / len1) * r;
  const bx = mx + (dx2 / len2) * r;
  const by = my + (dy2 / len2) * r;
  ctx.lineTo(ax, ay);
  ctx.quadraticCurveTo(mx, my, bx, by);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

export function createMorphController(mainEl) {
  let activeCancel = null;

  function cancel() {
    if (activeCancel) {
      const fn = activeCancel;
      activeCancel = null;
      fn();
    }
  }

  /**
   * Run a morph animation between schematic and geographic positions.
   *
   * @param {object} opts
   * @param {"to-region"|"to-system"} opts.direction
   * @param {object} opts.systemData - Compiled RMP system JSON with schematic.nodeGeo
   * @param {SVGSVGElement} opts.svgEl - Live schematic SVG element
   * @param {(lonLat: [number, number]) => {x: number, y: number}|null} opts.projectGeo - MapLibre project()
   * @param {DOMRect} opts.mapRect - BoundingClientRect of the MapLibre container
   * @param {HTMLElement} opts.systemViewEl
   * @param {HTMLElement} opts.regionViewEl
   * @param {boolean} opts.isDark
   * @param {number} [opts.duration]
   * @returns {Promise<boolean>} resolves true if completed, false if cancelled/skipped
   */
  function run({
    direction,
    systemData,
    svgEl,
    projectGeo,
    mapRect,
    systemViewEl,
    regionViewEl,
    isDark,
    duration = MORPH_DURATION_MS,
  }) {
    cancel();

    const nodeGeo = systemData?.schematic?.nodeGeo;
    if (!systemData || !svgEl || !Array.isArray(nodeGeo) || !mapRect?.width || prefersReducedMotion()) {
      return Promise.resolve(false);
    }

    const mainRect = mainEl.getBoundingClientRect();
    if (!mainRect.width || !mainRect.height) return Promise.resolve(false);

    const svgXform = buildSvgToMainTransform(svgEl, mainRect);
    if (!svgXform) return Promise.resolve(false);

    const { nodes, edges } = systemData.schematic;
    const mapOffX = mapRect.left - mainRect.left;
    const mapOffY = mapRect.top - mainRect.top;

    // Precompute geo screen coordinates for every geocoded node
    const geoMain = new Array(nodes.length);
    for (let i = 0; i < nodes.length; i++) {
      const g = nodeGeo[i];
      if (!g) continue;
      const pt = projectGeo(g);
      if (pt) {
        geoMain[i] = [mapOffX + pt.x, mapOffY + pt.y];
      }
    }

    // Build pre-transformed renderable edge list (skip rivers & unpaid connectors)
    const renderEdges = [];
    for (let i = 0; i < edges.length; i++) {
      const [si, ti, geomCode, stCode, lid, hex, sf, of1, of2, rcf] = edges[i];
      if (stCode === "r" || stCode === "p" || stCode === "u") continue;
      const src = nodes[si];
      const tgt = nodes[ti];
      const gSrc = geoMain[si];
      const gTgt = geoMain[ti];
      if (!src || !tgt || !gSrc || !gTgt) continue;

      const [sp1, smid, sp2] = computeRmpEdgePoints(src[0], src[1], tgt[0], tgt[1], geomCode, sf, of1, of2);
      const schP1 = svgXform.toMain(sp1[0], sp1[1]);
      const schMid = svgXform.toMain(smid[0], smid[1]);
      const schP2 = svgXform.toMain(sp2[0], sp2[1]);
      const geoMid = [(gSrc[0] + gTgt[0]) / 2, (gSrc[1] + gTgt[1]) / 2];

      const baseStroke =
        stCode === "t" ? 2.6 : stCode === "i" ? 5.6 : stCode === "l" ? 6.2 : lid === "hsr" ? 6.2 : 5.0;
      const schWidth = Math.max(1.5, baseStroke * svgXform.scale);
      const geoWidth = stCode === "t" ? 1.5 : stCode === "i" ? 2.6 : 2.2;
      const schRadius = Math.max(0.5, (rcf || 10) * svgXform.scale);

      renderEdges.push({
        schP1,
        schMid,
        schP2,
        geoP1: gSrc,
        geoMid,
        geoP2: gTgt,
        color: hex || "#888888",
        schWidth,
        geoWidth,
        schRadius,
        dashed: stCode === "d",
      });
    }

    // Build pre-transformed renderable station list
    const lineColorMap = new Map((systemData.lines || []).map((l) => [l.id, l.color]));
    const renderStations = [];
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node[2] !== 1 || !node[3]) continue;
      const gPt = geoMain[i];
      if (!gPt) continue;
      const schPt = svgXform.toMain(node[0], node[1]);
      const [, , , lineList, isInt] = node[3];
      const col = (lineList && lineList.length && lineColorMap.get(lineList[0])) || "#888888";
      const schR = Math.max(1.6, (isInt ? 5.2 : 3.4) * svgXform.scale);
      renderStations.push({
        schPt,
        geoPt: gPt,
        color: col,
        isInt: Boolean(isInt),
        schR,
        geoR: isInt ? 2.6 : 1.7,
      });
    }

    if (!renderEdges.length) return Promise.resolve(false);

    // Mount full-stage retina 2D canvas overlay inside .rail-main
    const canvas = document.createElement("canvas");
    canvas.className = "morph-transition-canvas";
    canvas.setAttribute("aria-hidden", "true");
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    canvas.width = Math.round(mainRect.width * dpr);
    canvas.height = Math.round(mainRect.height * dpr);
    mainEl.appendChild(canvas);
    const ctx = canvas.getContext("2d");

    const toRegion = direction === "to-region";
    const stationFill = isDark ? "#141821" : "#ffffff";
    const intStroke = isDark ? "#e6e8ec" : "#1c1917";

    // Prepare both views for smooth cross-fade beneath the canvas
    systemViewEl.style.opacity = "";
    systemViewEl.classList.remove("hidden");
    regionViewEl.classList.remove("hidden");
    const svgMount = systemViewEl.querySelector("#schematic-mount");
    const sysSidebar = systemViewEl.querySelector("#system-sidebar");
    const sysControls = systemViewEl.querySelector(".map-controls");

    if (toRegion) {
      if (svgMount) svgMount.style.opacity = "0";
      if (sysControls) sysControls.style.opacity = "0";
      regionViewEl.style.opacity = "0";
    } else {
      if (svgMount) svgMount.style.opacity = "0";
      if (sysSidebar) sysSidebar.style.opacity = "0";
      if (sysControls) sysControls.style.opacity = "0";
      regionViewEl.style.opacity = "1";
    }

    let rafId = 0;
    let finished = false;

    return new Promise((resolve) => {
      function cleanup(completed) {
        if (finished) return;
        finished = true;
        if (rafId) cancelAnimationFrame(rafId);
        canvas.remove();
        if (svgMount) svgMount.style.opacity = "";
        if (sysSidebar) sysSidebar.style.opacity = "";
        if (sysControls) sysControls.style.opacity = "";
        regionViewEl.style.opacity = "";
        systemViewEl.style.opacity = "";
        if (activeCancel === doCancel) activeCancel = null;
        resolve(completed);
      }

      function doCancel() {
        cleanup(false);
      }
      activeCancel = doCancel;

      const t0 = performance.now();

      function frame(now) {
        if (finished) return;
        const raw = clamp01((now - t0) / duration);
        const e = easeInOutCubic(raw);
        // u = 0 is pure schematic, u = 1 is pure geographic
        const u = toRegion ? e : 1 - e;

        // Cross-fade underlying views
        if (toRegion) {
          if (sysSidebar) sysSidebar.style.opacity = String(1 - clamp01(raw * 2.4));
          regionViewEl.style.opacity = String(clamp01((raw - 0.18) / 0.65));
        } else {
          regionViewEl.style.opacity = String(1 - clamp01(raw / 0.58));
          if (sysSidebar) sysSidebar.style.opacity = String(clamp01((raw - 0.35) / 0.55));
          if (svgMount) svgMount.style.opacity = String(clamp01((raw - 0.78) / 0.22));
          if (sysControls) sysControls.style.opacity = String(clamp01((raw - 0.72) / 0.28));
        }

        // Fade the morph canvas out gently at the tail end so the real MapLibre / SVG takes over seamlessly
        const canvasAlpha = toRegion
          ? 1 - clamp01((raw - 0.80) / 0.20)
          : 1 - clamp01((raw - 0.82) / 0.18);

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, mainRect.width, mainRect.height);
        ctx.globalAlpha = canvasAlpha;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";

        // 1. Draw morphing track segments
        for (let i = 0; i < renderEdges.length; i++) {
          const ed = renderEdges[i];
          const x1 = ed.schP1[0] + (ed.geoP1[0] - ed.schP1[0]) * u;
          const y1 = ed.schP1[1] + (ed.geoP1[1] - ed.schP1[1]) * u;
          const mx = ed.schMid[0] + (ed.geoMid[0] - ed.schMid[0]) * u;
          const my = ed.schMid[1] + (ed.geoMid[1] - ed.schMid[1]) * u;
          const x2 = ed.schP2[0] + (ed.geoP2[0] - ed.schP2[0]) * u;
          const y2 = ed.schP2[1] + (ed.geoP2[1] - ed.schP2[1]) * u;

          ctx.strokeStyle = ed.color;
          ctx.lineWidth = ed.schWidth + (ed.geoWidth - ed.schWidth) * u;
          if (ed.dashed) ctx.setLineDash([5, 4]);
          else ctx.setLineDash([]);

          const radius = ed.schRadius * (1 - u);
          strokeRoundedCorner(ctx, x1, y1, mx, my, x2, y2, radius);
        }

        ctx.setLineDash([]);

        // 2. Draw morphing station dots
        const stAlpha = canvasAlpha * (1 - u * 0.45);
        if (stAlpha > 0.02) {
          ctx.globalAlpha = stAlpha;
          for (let i = 0; i < renderStations.length; i++) {
            const st = renderStations[i];
            const x = st.schPt[0] + (st.geoPt[0] - st.schPt[0]) * u;
            const y = st.schPt[1] + (st.geoPt[1] - st.schPt[1]) * u;
            const r = st.schR + (st.geoR - st.schR) * u;

            ctx.beginPath();
            ctx.arc(x, y, r, 0, Math.PI * 2);
            ctx.fillStyle = stationFill;
            ctx.fill();
            ctx.lineWidth = Math.max(1.1, r * 0.45);
            ctx.strokeStyle = st.isInt ? intStroke : st.color;
            ctx.stroke();
          }
        }

        if (raw < 1) {
          rafId = requestAnimationFrame(frame);
        } else {
          cleanup(true);
        }
      }

      rafId = requestAnimationFrame(frame);
    });
  }

  return { run, cancel };
}
