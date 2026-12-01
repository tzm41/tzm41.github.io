/**
 * Unified Production Schematic SVG Renderer for /rail/
 * Supports both:
 *  - renderer === "rmp"    : Compact Rail Map Painter graph (GZ-Foshan, Shenzhen, Hong Kong)
 *  - renderer === "custom" : Custom editorial octilinear graph (PRD High-Speed & Intercity)
 */

const SVG_NS = "http://www.w3.org/2000/svg";

function el(tag, attrs = {}, text = null) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  if (text !== null) node.textContent = text;
  return node;
}

function roundCornerPath(p1, mid, p2, radius) {
  const dx1 = p1[0] - mid[0];
  const dy1 = p1[1] - mid[1];
  const len1 = Math.hypot(dx1, dy1);
  const dx2 = p2[0] - mid[0];
  const dy2 = p2[1] - mid[1];
  const len2 = Math.hypot(dx2, dy2);

  if (len1 < 0.5 || len2 < 0.5 || radius <= 0.1) {
    return `M ${p1[0].toFixed(1)} ${p1[1].toFixed(1)} L ${mid[0].toFixed(1)} ${mid[1].toFixed(1)} L ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }

  const cross = Math.abs((dx1 * dy2 - dy1 * dx2) / (len1 * len2));
  if (cross < 0.01) {
    return `M ${p1[0].toFixed(1)} ${p1[1].toFixed(1)} L ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }

  const r = Math.min(radius, len1 * 0.48, len2 * 0.48);
  const ax = mid[0] + (dx1 / len1) * r;
  const ay = mid[1] + (dy1 / len1) * r;
  const bx = mid[0] + (dx2 / len2) * r;
  const by = mid[1] + (dy2 / len2) * r;
  return `M ${p1[0].toFixed(1)} ${p1[1].toFixed(1)} L ${ax.toFixed(1)} ${ay.toFixed(1)} Q ${mid[0].toFixed(1)} ${mid[1].toFixed(1)} ${bx.toFixed(1)} ${by.toFixed(1)} L ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
}

function computeRmpGeometry(x1, y1, x2, y2, geomCode, sf, offFrom, offTo, rcf) {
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
    return {
      d: roundCornerPath([fx1, fy1], [mx, my], [fx2, fy2], rcf),
      p1: [fx1, fy1],
      p2: [fx2, fy2],
    };
  }

  if (geomCode === "p") {
    const [o1, o2] = startFrom === "from" ? [offFrom, offTo] : [offTo, offFrom];
    const [dx1, dy1, dx2, dy2] = startFrom === "from" ? [0, o1, o2, 0] : [o1, 0, 0, o2];
    const mx = startFrom === "from" ? x2 + dx2 : x1 + dx1;
    const my = startFrom === "from" ? y1 + dy1 : y2 + dy2;
    const p1 = [x1 + dx1, y1 + dy1];
    const p2 = [x2 + dx2, y2 + dy2];
    return { d: roundCornerPath(p1, [mx, my], p2, rcf), p1, p2 };
  }

  if (geomCode === "r") {
    const [o1, o2] = startFrom === "from" ? [offFrom, offTo] : [offTo, offFrom];
    const [dx1, dy1, dx2, dy2] = startFrom === "from" ? [0, o1, o2, 0] : [o1, 0, 0, o2];
    const s = Math.SQRT1_2;
    const rx1 = x1 * s + y1 * s;
    const ry1 = -x1 * s + y1 * s;
    const rx2 = x2 * s + y2 * s;
    const ry2 = -x2 * s + y2 * s;
    const rx1o = rx1 + dx1, ry1o = ry1 + dy1;
    const rx2o = rx2 + dx2, ry2o = ry2 + dy2;
    const x1o = rx1o * s - ry1o * s;
    const y1o = rx1o * s + ry1o * s;
    const x2o = rx2o * s - ry2o * s;
    const y2o = rx2o * s + ry2o * s;
    const rx = startFrom === "from" ? rx2 + dx2 : rx1 + dx1;
    const ry = startFrom === "from" ? ry1 + dy1 : ry2 + dy2;
    const mx = rx * s - ry * s;
    const my = rx * s + ry * s;
    const p1 = [x1o, y1o];
    const p2 = [x2o, y2o];
    return { d: roundCornerPath(p1, [mx, my], p2, rcf), p1, p2 };
  }

  return {
    d: `M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}`,
    p1: [x1, y1],
    p2: [x2, y2],
  };
}

function roundedPolylinePath(points, radius = 18) {
  if (points.length < 2) return "";
  if (points.length === 2) {
    return `M ${points[0][0]} ${points[0][1]} L ${points[1][0]} ${points[1][1]}`;
  }
  let d = `M ${points[0][0]} ${points[0][1]}`;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];
    const dx1 = prev[0] - curr[0];
    const dy1 = prev[1] - curr[1];
    const len1 = Math.hypot(dx1, dy1);
    const dx2 = next[0] - curr[0];
    const dy2 = next[1] - curr[1];
    const len2 = Math.hypot(dx2, dy2);
    if (len1 < 1 || len2 < 1) {
      d += ` L ${curr[0]} ${curr[1]}`;
      continue;
    }
    const cross = Math.abs((dx1 * dy2 - dy1 * dx2) / (len1 * len2));
    if (cross < 0.02) {
      d += ` L ${curr[0]} ${curr[1]}`;
      continue;
    }
    const r = Math.min(radius, len1 * 0.42, len2 * 0.42);
    const ax = curr[0] + (dx1 / len1) * r;
    const ay = curr[1] + (dy1 / len1) * r;
    const bx = curr[0] + (dx2 / len2) * r;
    const by = curr[1] + (dy2 / len2) * r;
    d += ` L ${ax.toFixed(1)} ${ay.toFixed(1)} Q ${curr[0]} ${curr[1]} ${bx.toFixed(1)} ${by.toFixed(1)}`;
  }
  const last = points[points.length - 1];
  d += ` L ${last[0]} ${last[1]}`;
  return d;
}

function customLabelOffset(pos) {
  switch (pos) {
    case "top":
      return { dx: 0, dy: -15, anchor: "middle" };
    case "bottom":
      return { dx: 0, dy: 21, anchor: "middle" };
    case "left":
      return { dx: -14, dy: 0, anchor: "end" };
    case "right":
      return { dx: 14, dy: 0, anchor: "start" };
    case "top-left":
      return { dx: -12, dy: -13, anchor: "end" };
    case "top-right":
      return { dx: 12, dy: -13, anchor: "start" };
    case "bottom-left":
      return { dx: -12, dy: 18, anchor: "end" };
    case "bottom-right":
      return { dx: 12, dy: 18, anchor: "start" };
    default:
      return { dx: 14, dy: 0, anchor: "start" };
  }
}

export function renderSchematic(container, systemData, { onLineClick, onStationClick, onClear } = {}) {
  const vb = systemData.schematic.viewBox;
  const svg = el("svg", {
    class: `schematic-svg schematic-svg--${systemData.renderer}`,
    viewBox: `${vb[0]} ${vb[1]} ${vb[2]} ${vb[3]}`,
    role: "img",
    "aria-label": `${systemData.name_en} interactive schematic map`,
  });

  const lineById = new Map(systemData.lines.map((l) => [l.id, l]));
  const stationById = new Map(systemData.stations.map((s) => [s.id, s]));
  const stationCoords = new Map();
  const lineBounds = new Map();

  function recordLinePoint(lid, x, y) {
    if (!lid) return;
    let b = lineBounds.get(lid);
    if (!b) {
      b = { minX: x, maxX: x, minY: y, maxY: y };
      lineBounds.set(lid, b);
    } else {
      if (x < b.minX) b.minX = x;
      if (x > b.maxX) b.maxX = x;
      if (y < b.minY) b.minY = y;
      if (y > b.maxY) b.maxY = y;
    }
  }

  const gWater = el("g", { class: "layer-water" });
  const gTracks = el("g", { class: "layer-tracks" });
  const gTransfers = el("g", { class: "layer-transfers" });
  const gBadges = el("g", { class: "layer-badges" });
  const gStations = el("g", { class: "layer-stations" });
  const gLabels = el("g", { class: "layer-labels" });
  const gAnnotations = el("g", { class: "layer-annotations" });

  if (systemData.renderer === "rmp") {
    const { nodes, edges } = systemData.schematic;
    const nodeTrackEndpoints = new Map();
    const recordTrackEndpoint = (nodeIdx, pt) => {
      let arr = nodeTrackEndpoints.get(nodeIdx);
      if (!arr) {
        arr = [];
        nodeTrackEndpoints.set(nodeIdx, arr);
      }
      arr.push(pt);
    };

    // 1. Edges
    for (const edge of edges) {
      const [si, ti, geomCode, stCode, lid, hex, sf, of1, of2, rcf, width] = edge;
      const src = nodes[si];
      const tgt = nodes[ti];
      if (!src || !tgt) continue;
      const { d, p1, p2 } = computeRmpGeometry(src[0], src[1], tgt[0], tgt[1], geomCode, sf, of1, of2, rcf);

      if (stCode === "r") {
        gWater.appendChild(el("path", { d, class: "rmp-river", "stroke-width": width || 20 }));
        continue;
      }

      if (stCode === "p" || stCode === "u") {
        const tLines = new Set();
        if (src[2] === 1 && Array.isArray(src[3]?.[3])) src[3][3].forEach((l) => tLines.add(l));
        if (tgt[2] === 1 && Array.isArray(tgt[3]?.[3])) tgt[3][3].forEach((l) => tLines.add(l));
        const dataLines = [...tLines].join(",");
        if (stCode === "p") {
          gTransfers.appendChild(el("path", { d, class: "rmp-transfer-paid-outer transfer-seg", "data-lines": dataLines }));
          gTransfers.appendChild(el("path", { d, class: "rmp-transfer-paid-inner transfer-seg", "data-lines": dataLines }));
        } else {
          gTransfers.appendChild(el("path", { d, class: "rmp-transfer-unpaid transfer-seg", "data-lines": dataLines }));
        }
        continue;
      }

      recordTrackEndpoint(si, p1);
      recordTrackEndpoint(ti, p2);

      const isKnownLine = Boolean(lid && lineById.has(lid));
      if (isKnownLine) {
        recordLinePoint(lid, src[0], src[1]);
        recordLinePoint(lid, tgt[0], tgt[1]);
      }

      const grp = el("g", {
        class: `track-seg${isKnownLine ? " is-interactive" : ""}`,
        "data-line-id": lid || "",
      });

      const strokeW =
        stCode === "t" ? 2.6 : stCode === "i" ? 5.6 : stCode === "l" ? 6.2 : lid === "hsr" ? 6.2 : 5.0;

      if (isKnownLine) {
        grp.appendChild(
          el("path", {
            d,
            fill: "none",
            stroke: "transparent",
            "stroke-width": 16,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          })
        );
      }

      grp.appendChild(
        el("path", {
          d,
          fill: "none",
          stroke: hex || "#888888",
          "stroke-width": strokeW,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          "stroke-dasharray": stCode === "d" ? "6 4" : undefined,
        })
      );

      // Intercity & HSR double-rail dashed core for visual distinction
      if (stCode === "i" || lid === "hsr") {
        grp.appendChild(
          el("path", {
            d,
            fill: "none",
            class: "rail-dashed-core",
            "stroke-width": 1.9,
            "stroke-dasharray": "6 5",
            "stroke-linecap": "round",
          })
        );
      }

      gTracks.appendChild(grp);
    }

    // 2. Nodes (stations, line badges, district annotations)
    const denseNetwork = systemData.stations.length > 220;
    for (let nodeIdx = 0; nodeIdx < nodes.length; nodeIdx++) {
      const node = nodes[nodeIdx];
      const [x, y, kind, payload] = node;
      if (kind === 1 && payload) {
        const [stId, zh, en, lineList, isIntFlag, oxCode, oyCode, rot, isIr] = payload;
        const stMeta = stationById.get(stId);
        const hasCrossHub = Boolean(stMeta?.transfers?.length);
        stationCoords.set(stId, [x, y]);

        const stGrp = el("g", {
          class: `station-node${isIntFlag ? " is-interchange" : ""}${hasCrossHub ? " is-hub" : ""}`,
          "data-station-id": stId,
          "data-lines": lineList.join(","),
          transform: `translate(${x}, ${y})`,
        });

        stGrp.appendChild(el("circle", { r: 10, fill: "transparent" }));

        if (hasCrossHub) {
          stGrp.appendChild(el("circle", { r: 9.2, class: "hub-halo" }));
        }

        let pillMinX = 0;
        let pillMaxX = 0;
        let pillMinY = 0;
        let pillMaxY = 0;

        if (isIntFlag) {
          const endpoints = nodeTrackEndpoints.get(nodeIdx) || [];
          const offsetPts = [];
          let hasCenterTrack = false;
          for (const [ex, ey] of endpoints) {
            const dx = ex - x;
            const dy = ey - y;
            const dist = Math.hypot(dx, dy);
            if (dist <= 4.2) {
              hasCenterTrack = true;
            } else if (dist < 32) {
              if (!offsetPts.some(([ox, oy]) => Math.hypot(ox - dx, oy - dy) < 2.2)) {
                offsetPts.push([dx, dy]);
              }
            }
          }

          if (offsetPts.length > 0) {
            const allPts = hasCenterTrack ? [[0, 0], ...offsetPts] : [...offsetPts];
            let bestA = allPts[0];
            let bestB = allPts[1] || allPts[0];
            let bestDist = 0;
            for (let i = 0; i < allPts.length; i++) {
              for (let j = i + 1; j < allPts.length; j++) {
                const d = Math.hypot(allPts[i][0] - allPts[j][0], allPts[i][1] - allPts[j][1]);
                if (d > bestDist) {
                  bestDist = d;
                  bestA = allPts[i];
                  bestB = allPts[j];
                }
              }
            }

            // Check if all landing points lie close to the line segment bestA -> bestB
            let maxPerp = 0;
            if (bestDist > 0.1) {
              const ux = (bestB[0] - bestA[0]) / bestDist;
              const uy = (bestB[1] - bestA[1]) / bestDist;
              for (const [px, py] of allPts) {
                const perp = Math.abs((px - bestA[0]) * uy - (py - bestA[1]) * ux);
                if (perp > maxPerp) maxPerp = perp;
              }
            }

            if (maxPerp <= 3.5) {
              pillMinX = Math.min(bestA[0], bestB[0]);
              pillMaxX = Math.max(bestA[0], bestB[0]);
              pillMinY = Math.min(bestA[1], bestB[1]);
              pillMaxY = Math.max(bestA[1], bestB[1]);
              // Collinear (horizontal, vertical, or diagonal): render a single sleek stadium pill
              stGrp.appendChild(
                el("line", {
                  x1: bestA[0].toFixed(1),
                  y1: bestA[1].toFixed(1),
                  x2: bestB[0].toFixed(1),
                  y2: bestB[1].toFixed(1),
                  class: "rmp-pill-bridge-outer",
                })
              );
              stGrp.appendChild(
                el("line", {
                  x1: bestA[0].toFixed(1),
                  y1: bestA[1].toFixed(1),
                  x2: bestB[0].toFixed(1),
                  y2: bestB[1].toFixed(1),
                  class: "rmp-pill-bridge-inner",
                })
              );
            } else if (stId === "stn_bWOjlfO8XO") {
              // Guangzhou South (Option B): clean L-shaped capsule bridging (0,0) to Line 7 (+21,0) and Line 22 (0,-11)
              for (const [dx, dy] of offsetPts) {
                stGrp.appendChild(
                  el("line", {
                    x1: 0,
                    y1: 0,
                    x2: dx.toFixed(1),
                    y2: dy.toFixed(1),
                    class: "rmp-pill-bridge-outer",
                  })
                );
              }
              for (const [dx, dy] of offsetPts) {
                stGrp.appendChild(
                  el("line", {
                    x1: 0,
                    y1: 0,
                    x2: dx.toFixed(1),
                    y2: dy.toFixed(1),
                    class: "rmp-pill-bridge-inner",
                  })
                );
              }
            } else {
              // Non-collinear fallback: keep standard compact interchange pill (handled case-by-case)
              const w = Math.min(20, 10 + Math.max(0, lineList.length - 1) * 3.8);
              const rad = ((rot || 0) * Math.PI) / 180;
              const halfC = Math.max(0, (w - 9.2) / 2);
              const hx = Math.abs(halfC * Math.cos(rad)) + 1;
              const hy = Math.abs(halfC * Math.sin(rad)) + 1;
              pillMinX = Math.min(pillMinX, -hx);
              pillMaxX = Math.max(pillMaxX, hx);
              pillMinY = Math.min(pillMinY, -hy);
              pillMaxY = Math.max(pillMaxY, hy);
              stGrp.appendChild(
                el("rect", {
                  x: -w / 2,
                  y: -4.6,
                  width: w,
                  height: 9.2,
                  rx: 4.6,
                  transform: rot ? `rotate(${rot})` : undefined,
                  class: "rmp-station-pill",
                })
              );
            }
          } else {
            const w = Math.min(20, 10 + Math.max(0, lineList.length - 1) * 3.8);
            const rad = ((rot || 0) * Math.PI) / 180;
            const halfC = Math.max(0, (w - 9.2) / 2);
            const hx = Math.abs(halfC * Math.cos(rad)) + 1;
            const hy = Math.abs(halfC * Math.sin(rad)) + 1;
            pillMinX = Math.min(pillMinX, -hx);
            pillMaxX = Math.max(pillMaxX, hx);
            pillMinY = Math.min(pillMinY, -hy);
            pillMaxY = Math.max(pillMaxY, hy);
            stGrp.appendChild(
              el("rect", {
                x: -w / 2,
                y: -4.6,
                width: w,
                height: 9.2,
                rx: 4.6,
                transform: rot ? `rotate(${rot})` : undefined,
                class: "rmp-station-pill",
              })
            );
          }
        } else if (isIr) {
          stGrp.appendChild(el("rect", { x: -4.5, y: -4.5, width: 9, height: 9, rx: 2, class: "rmp-station-ir" }));
        } else {
          const primaryLine = lineList[0] ? lineById.get(lineList[0]) : null;
          const lineColor = primaryLine?.color || null;
          const isTram = primaryLine?.category === "tram" || primaryLine?.category === "light-rail";
          stGrp.appendChild(
            el("circle", {
              r: isTram ? 2.7 : denseNetwork ? 3.4 : 3.9,
              class: `rmp-station-dot${isTram ? " is-tram-dot" : ""}`,
              stroke: lineColor || undefined,
            })
          );
        }
        gStations.appendChild(stGrp);

        // Bilingual label (clear extended pill bounds so labels never sit on top of wide capsules)
        if (zh || en) {
          const LABEL_NUDGES = {
            stn_Ah59zdNbxH: [0, 13],
            stn_Yc1AcmnZMw: [0, 7],
            stn_IUqd4mcnlQ: [0, 7],
            stn_6Gwp2cTliz: [-6, 0],
            stn_dVmdFclIVV: [-7, 0],
          };
          const [nudgeX, nudgeY] = LABEL_NUDGES[stId] || [0, 0];
          const dx = (oxCode === "l" ? Math.min(-9, pillMinX - 8) : oxCode === "r" ? Math.max(9, pillMaxX + 8) : 0) + nudgeX;
          const dy = (oyCode === "t" ? Math.min(-10, pillMinY - 9) : oyCode === "b" ? Math.max(13, pillMaxY + 12) : 0) + nudgeY;
          const anchor = oxCode === "l" ? "end" : oxCode === "r" ? "start" : "middle";

          const lbl = el("g", {
            class: `station-label-group${denseNetwork ? " is-dense" : ""}${isIntFlag ? " is-interchange-label" : ""}${isIr ? " is-ir-label" : ""}${hasCrossHub ? " is-hub-label" : ""}`,
            "data-station-id": stId,
            "data-lines": lineList.join(","),
            transform: `translate(${x + dx}, ${y + dy})`,
          });

          if (zh) {
            lbl.appendChild(el("text", { class: "rmp-label-zh", "text-anchor": anchor, y: en ? -1.8 : 2.8 }, zh));
          }
          if (en) {
            lbl.appendChild(el("text", { class: "rmp-label-en", "text-anchor": anchor, y: zh ? 7 : 2.8 }, en));
          }
          gLabels.appendChild(lbl);
        }
      } else if (kind === 2 && payload) {
        const [lid, label, hex] = payload;
        const badgeGrp = el("g", {
          class: "line-badge-node",
          "data-line-id": lid,
          transform: `translate(${x}, ${y})`,
        });
        const visualLen = [...label].reduce((acc, ch) => acc + (/[\u4e00-\u9fff]/.test(ch) ? 1.45 : 1), 0);
        const bw = Math.max(17, visualLen * 5.8 + 8);
        badgeGrp.appendChild(
          el("rect", {
            x: -bw / 2,
            y: -7.5,
            width: bw,
            height: 15,
            rx: 3.5,
            fill: hex,
            class: "badge-rect",
          })
        );
        badgeGrp.appendChild(
          el("text", { class: "badge-text", "text-anchor": "middle", y: 3.1 }, label)
        );
        gBadges.appendChild(badgeGrp);
      } else if (kind === 3 && payload) {
        const [content, fsize] = payload;
        const hasCjk = /[\u4e00-\u9fff]/.test(content);
        gAnnotations.appendChild(
          el(
            "text",
            {
              x,
              y,
              class: "rmp-annotation-text",
              "data-lang": hasCjk ? "zh" : "en",
              "font-size": Math.min(fsize, 20),
              "text-anchor": "middle",
            },
            content
          )
        );
      }
    }
  } else {
    // Custom editorial schematic (PRD High-Speed & Intercity Rail)
    for (const w of systemData.schematic.water || []) {
      gWater.appendChild(el("path", { d: w.path, class: "custom-water" }));
      if (w.label && w.labelPos) {
        gWater.appendChild(
          el("text", { x: w.labelPos[0], y: w.labelPos[1], class: "custom-water-label", "text-anchor": "middle" }, w.label)
        );
      }
    }

    const resolvePt = (ref, offsets) => {
      if (Array.isArray(ref)) return ref;
      const st = stationById.get(ref);
      if (!st) return null;
      const off = offsets?.[ref] || [0, 0];
      return [st.x + off[0], st.y + off[1]];
    };

    for (const line of systemData.lines) {
      const grp = el("g", { class: "track-seg is-interactive", "data-line-id": line.id });
      const pts = (line.waypoints || []).map((r) => resolvePt(r, line.offset)).filter(Boolean);
      for (const [px, py] of pts) recordLinePoint(line.id, px, py);
      const d = roundedPolylinePath(pts, 22);

      grp.appendChild(el("path", { d, fill: "none", stroke: "transparent", "stroke-width": 20, "stroke-linecap": "round" }));
      grp.appendChild(
        el("path", {
          d,
          fill: "none",
          stroke: line.color,
          "stroke-width": line.category === "hsr" ? 7.2 : 5.6,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        })
      );
      if (line.dashed || line.category === "intercity") {
        grp.appendChild(
          el("path", {
            d,
            fill: "none",
            class: "rail-dashed-core",
            "stroke-width": 2.2,
            "stroke-dasharray": "7 6",
            "stroke-linecap": "round",
          })
        );
      }
      gTracks.appendChild(grp);
    }

    for (const st of systemData.stations) {
      stationCoords.set(st.id, [st.x, st.y]);
      const hasTransfers = Boolean(st.transfers?.length);
      const stGrp = el("g", {
        class: `station-node${st.interchange ? " is-interchange" : ""}${st.hub || hasTransfers ? " is-hub" : ""}`,
        "data-station-id": st.id,
        "data-lines": (st.lines || []).join(","),
        transform: `translate(${st.x}, ${st.y})`,
      });

      stGrp.appendChild(el("circle", { r: 14, fill: "transparent" }));
      if (st.hub || hasTransfers) {
        stGrp.appendChild(el("circle", { r: 12, class: "hub-halo" }));
        stGrp.appendChild(el("circle", { r: 7.4, class: "custom-interchange-ring" }));
      } else if (st.interchange) {
        stGrp.appendChild(el("circle", { r: 6.5, class: "custom-interchange-ring" }));
      } else {
        const col = st.lines?.[0] ? lineById.get(st.lines[0])?.color : null;
        stGrp.appendChild(el("circle", { r: 4.8, class: "custom-station-dot", stroke: col || undefined }));
      }
      gStations.appendChild(stGrp);

      const { dx, dy, anchor } = customLabelOffset(st.label);
      const lbl = el("g", {
        class: `station-label-group${st.hub ? " is-hub-label" : ""}`,
        "data-station-id": st.id,
        "data-lines": (st.lines || []).join(","),
        transform: `translate(${st.x + dx}, ${st.y + dy})`,
      });
      lbl.appendChild(el("text", { class: "custom-label-zh", "text-anchor": anchor, y: -2.5 }, st.name_zh));
      lbl.appendChild(el("text", { class: "custom-label-en", "text-anchor": anchor, y: 10 }, st.name_en));
      gLabels.appendChild(lbl);
    }
  }

  svg.append(gWater, gTracks, gTransfers, gBadges, gStations, gLabels, gAnnotations);
  container.replaceChildren(svg);

  let activeLine = null;
  let activeStation = null;

  function applyVisualState() {
    svg.classList.toggle("has-line-filter", Boolean(activeLine));
    svg.querySelectorAll(".track-seg, .line-badge-node").forEach((seg) => {
      const lid = seg.dataset.lineId;
      const match = !activeLine || lid === activeLine;
      seg.classList.toggle("is-dimmed", !match);
      seg.classList.toggle("is-active", Boolean(activeLine && match));
    });
    svg.querySelectorAll(".transfer-seg").forEach((seg) => {
      const segLines = (seg.dataset.lines || "").split(",").filter(Boolean);
      const match = !activeLine || segLines.includes(activeLine);
      seg.classList.toggle("is-dimmed", !match);
    });
    svg.querySelectorAll(".station-node, .station-label-group").forEach((node) => {
      const nodeLines = (node.dataset.lines || "").split(",").filter(Boolean);
      const isSelected = Boolean(activeStation && node.dataset.stationId === activeStation);
      const onLine = !activeLine || nodeLines.includes(activeLine);
      node.classList.toggle("is-dimmed", !onLine && !isSelected);
      node.classList.toggle("is-selected", isSelected);
    });
  }

  svg.addEventListener("click", (ev) => {
    const stEl = ev.target.closest("[data-station-id]");
    if (stEl) {
      ev.stopPropagation();
      const id = stEl.dataset.stationId;
      if (stationById.has(id)) {
        onStationClick?.(id);
      }
      return;
    }

    const lineEl = ev.target.closest(".track-seg[data-line-id], .line-badge-node[data-line-id]");
    if (lineEl && lineById.has(lineEl.dataset.lineId)) {
      ev.stopPropagation();
      onLineClick?.(lineEl.dataset.lineId);
      return;
    }

    if (activeLine || activeStation) {
      onClear?.();
    }
  });

  return {
    svg,
    setSelection({ lineId = null, stationId = null } = {}) {
      activeLine = lineId;
      activeStation = stationId;
      applyVisualState();
    },
    getStationPoint(id) {
      return stationCoords.get(id) || null;
    },
    getLineBounds(id) {
      const b = lineBounds.get(id);
      if (!b) return null;
      return { x: b.minX, y: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY };
    },
  };
}
