/**
 * Zero-dependency SVG Pan & Zoom controller with:
 * - Mouse drag, cursor-centered wheel zoom, two-finger touch pinch-zoom
 * - Smooth animated focusBox() camera moves
 * - Zoom-out threshold gesture (pulling past 1.0x full-network fit triggers transition to Region Explorer)
 */

export function attachSvgPanZoom(
  viewportEl,
  svgEl,
  { minScale = 0.72, maxScale = 10, onZoomOutProgress = null, onZoomOutTrigger = null } = {}
) {
  const vbAttr = svgEl.getAttribute("viewBox");
  if (!vbAttr) {
    return { destroy() {}, reset() {}, zoomBy() {}, focusPoint() {}, focusBox() {} };
  }

  const [origX, origY, origW, origH] = vbAttr.split(/[\s,]+/).map(Number);
  let state = { x: origX, y: origY, w: origW, h: origH };
  let animFrame = 0;
  let zoomOutEnergy = 0;
  let zoomOutDecayTimer = 0;
  let triggered = false;

  function apply() {
    svgEl.setAttribute(
      "viewBox",
      `${state.x.toFixed(2)} ${state.y.toFixed(2)} ${state.w.toFixed(2)} ${state.h.toFixed(2)}`
    );
  }

  function stopAnim() {
    if (animFrame) {
      cancelAnimationFrame(animFrame);
      animFrame = 0;
    }
  }

  function animateTo(target, duration = 320) {
    stopAnim();
    const start = { ...state };
    const t0 = performance.now();
    function step(now) {
      const p = Math.min(1, (now - t0) / duration);
      // Cubic ease-out
      const ease = 1 - Math.pow(1 - p, 3);
      state.x = start.x + (target.x - start.x) * ease;
      state.y = start.y + (target.y - start.y) * ease;
      state.w = start.w + (target.w - start.w) * ease;
      state.h = start.h + (target.h - start.h) * ease;
      apply();
      if (p < 1) {
        animFrame = requestAnimationFrame(step);
      } else {
        animFrame = 0;
      }
    }
    animFrame = requestAnimationFrame(step);
  }

  function clientToSvg(clientX, clientY) {
    const rect = svgEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return { x: state.x, y: state.y, scale: 1 };
    const scaleX = state.w / rect.width;
    const scaleY = state.h / rect.height;
    const scale = Math.max(scaleX, scaleY);
    const renderedW = state.w / scale;
    const renderedH = state.h / scale;
    const padX = (rect.width - renderedW) / 2;
    const padY = (rect.height - renderedH) / 2;
    return {
      x: state.x + (clientX - rect.left - padX) * scale,
      y: state.y + (clientY - rect.top - padY) * scale,
      scale,
    };
  }

  function resetZoomOutEnergy() {
    zoomOutEnergy = 0;
    triggered = false;
    onZoomOutProgress?.(0);
  }

  function bumpZoomOutEnergy(delta) {
    if (!onZoomOutTrigger || triggered) return;
    zoomOutEnergy = Math.min(1, zoomOutEnergy + delta);
    onZoomOutProgress?.(zoomOutEnergy);
    clearTimeout(zoomOutDecayTimer);
    if (zoomOutEnergy >= 1) {
      triggered = true;
      onZoomOutTrigger();
      return;
    }
    zoomOutDecayTimer = setTimeout(() => {
      zoomOutEnergy = 0;
      onZoomOutProgress?.(0);
    }, 900);
  }

  function zoomAt(factor, clientX, clientY) {
    stopAnim();
    const currentZoom = origW / state.w;

    // Detect intentional zoom-out past full-network overview
    if (factor < 1 && currentZoom <= 1.02) {
      bumpZoomOutEnergy(Math.min(0.42, (1 - factor) * 2.4));
    } else if (factor > 1 && zoomOutEnergy > 0) {
      resetZoomOutEnergy();
    }

    const nextZoom = Math.min(maxScale, Math.max(minScale, currentZoom * factor));
    const actualFactor = nextZoom / currentZoom;
    if (Math.abs(actualFactor - 1) < 0.0001) return;

    const pt = clientToSvg(clientX, clientY);
    const nextW = origW / nextZoom;
    const nextH = origH / nextZoom;
    const rx = (pt.x - state.x) / state.w;
    const ry = (pt.y - state.y) / state.h;

    state.x = pt.x - rx * nextW;
    state.y = pt.y - ry * nextH;
    state.w = nextW;
    state.h = nextH;
    apply();
  }

  // Pointer & pinch tracking
  const pointers = new Map();
  let dragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let startState = null;
  let startScale = 1;
  let lastPinchDist = 0;

  function onPointerDown(e) {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    if (e.target.closest?.(".map-controls, .info-card-slot")) return;
    if (e.pointerType === "mouse") e.preventDefault();
    stopAnim();
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 1) {
      dragging = true;
      moved = false;
      startX = e.clientX;
      startY = e.clientY;
      startState = { ...state };
      startScale = clientToSvg(e.clientX, e.clientY).scale;
      viewportEl.classList.add("is-grabbing");
    } else if (pointers.size === 2) {
      dragging = false;
      const [p1, p2] = [...pointers.values()];
      lastPinchDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    }
  }

  function onPointerMove(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 2) {
      const [p1, p2] = [...pointers.values()];
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      if (lastPinchDist > 8 && dist > 8) {
        const factor = dist / lastPinchDist;
        zoomAt(factor, (p1.x + p2.x) / 2, (p1.y + p2.y) / 2);
      }
      lastPinchDist = dist;
      moved = true;
      return;
    }

    if (!dragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.hypot(dx, dy) > 4) moved = true;
    if (!moved) return;
    state.x = startState.x - dx * startScale;
    state.y = startState.y - dy * startScale;
    apply();
  }

  function onPointerUp(e) {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) lastPinchDist = 0;
    if (!dragging) return;
    dragging = false;
    viewportEl.classList.remove("is-grabbing");
    if (moved) {
      const suppress = (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      viewportEl.addEventListener("click", suppress, { capture: true, once: true });
      setTimeout(() => viewportEl.removeEventListener("click", suppress, { capture: true }), 60);
    }
  }

  function onWheel(e) {
    if (e.target.closest?.(".map-controls, .info-card-slot")) return;
    e.preventDefault();
    const intensity = Math.min(1.28, 1 + Math.min(Math.abs(e.deltaY), 120) / 520);
    const factor = e.deltaY < 0 ? intensity : 1 / intensity;
    zoomAt(factor, e.clientX, e.clientY);
  }

  viewportEl.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", onPointerUp);
  viewportEl.addEventListener("wheel", onWheel, { passive: false });

  return {
    reset({ immediate = false } = {}) {
      resetZoomOutEnergy();
      if (immediate) {
        stopAnim();
        state = { x: origX, y: origY, w: origW, h: origH };
        apply();
      } else {
        animateTo({ x: origX, y: origY, w: origW, h: origH }, 280);
      }
    },
    zoomBy(factor) {
      const rect = svgEl.getBoundingClientRect();
      zoomAt(factor, rect.left + rect.width / 2, rect.top + rect.height / 2);
    },
    focusPoint(cx, cy, targetZoom = 2.6) {
      resetZoomOutEnergy();
      const z = Math.min(maxScale, Math.max(1.2, targetZoom));
      const w = origW / z;
      const h = origH / z;
      animateTo({ x: cx - w / 2, y: cy - h / 2, w, h }, 340);
    },
    setViewImmediate(cx, cy, targetZoom = 1) {
      resetZoomOutEnergy();
      stopAnim();
      const z = Math.min(maxScale, Math.max(1, targetZoom));
      const w = origW / z;
      const h = origH / z;
      state = { x: cx - w / 2, y: cy - h / 2, w, h };
      apply();
    },
    focusBox(bx, by, bw, bh) {
      resetZoomOutEnergy();
      const pad = Math.max(bw, bh) * 0.25 + 60;
      const targetW = Math.min(origW, Math.max(origW / 5.5, bw + pad * 2));
      const targetH = Math.min(origH, Math.max(origH / 5.5, bh + pad * 2));
      const scale = Math.min(origW / targetW, origH / targetH);
      const finalW = origW / Math.max(1, scale);
      const finalH = origH / Math.max(1, scale);
      animateTo({
        x: bx + bw / 2 - finalW / 2,
        y: by + bh / 2 - finalH / 2,
        w: finalW,
        h: finalH,
      }, 360);
    },
    destroy() {
      stopAnim();
      clearTimeout(zoomOutDecayTimer);
      viewportEl.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      viewportEl.removeEventListener("wheel", onWheel);
    },
  };
}
