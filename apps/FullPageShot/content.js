// Injected into the page on demand. Exposes window.__fps helpers used by the popup.
// Handles two layouts: normal window scrolling and "app shell" pages where the
// document does not scroll and a single inner container does.
(() => {
  if (window.__fps) return;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let target = null; // null = window, otherwise the inner scroll container

  const SKIP_TAGS = new Set(["TEXTAREA", "SELECT", "IFRAME", "CANVAS", "SVG"]);

  function isScrollableCandidate(el) {
    if (!el || el === document.documentElement || el === document.body) return false;
    if (SKIP_TAGS.has(el.tagName)) return false;
    if (!el.isConnected || el.clientHeight < 120 || el.clientWidth < 120) return false;
    if (el.scrollHeight - el.clientHeight < 100) return false;

    const cs = getComputedStyle(el);
    if (!/(auto|scroll|overlay)/.test(cs.overflowY)) return false;
    if (cs.display === "none" || cs.visibility === "hidden") return false;

    const r = el.getBoundingClientRect();
    if (r.bottom <= 0 || r.top >= window.innerHeight) return false;
    if (r.right <= 0 || r.left >= window.innerWidth) return false;
    return true;
  }

  function isCovered(el) {
    const r = el.getBoundingClientRect();
    const x = Math.min(window.innerWidth - 1, Math.max(0, r.left + r.width / 2));
    const y = Math.min(window.innerHeight - 1, Math.max(0, r.top + r.height / 2));
    const hit = document.elementFromPoint(x, y);
    return !(hit && (el === hit || el.contains(hit)));
  }

  function findScroller() {
    const de = document.documentElement;
    const body = document.body;
    if (de.scrollHeight - window.innerHeight > 40) return null;

    if (body && body.scrollHeight - window.innerHeight > 40) {
      // <body> itself is the scroll container (overflow:auto + height:100%).
      const cs = getComputedStyle(body);
      if (/(auto|scroll|overlay)/.test(cs.overflowY) && body.clientHeight) return body;
      return null; // body scrolls with the window
    }

    // Pick the largest visible scroll container. Containers hidden behind a
    // modal/overlay are skipped, so an open dialog wins over the page beneath.
    let best = null;
    let bestArea = 0;
    let visible = null;
    let visibleArea = 0;

    for (const el of document.querySelectorAll("*")) {
      if (!isScrollableCandidate(el)) continue;
      const r = el.getBoundingClientRect();
      const area = r.width * r.height;
      if (area > bestArea) {
        bestArea = area;
        best = el;
      }
      if (area > visibleArea && !isCovered(el)) {
        visibleArea = area;
        visible = el;
      }
    }
    return visible || best;
  }

  function init() {
    target = findScroller();
    return { mode: target ? "element" : "window" };
  }

  function metrics() {
    const de = document.documentElement;

    if (target && target.isConnected) {
      const r = target.getBoundingClientRect();
      const modal = target.closest('.modal-content, .modal-dialog, [role="dialog"]');
      const mr = modal && modal.getBoundingClientRect();
      return {
        mode: "element",
        scrollY: target.scrollTop,
        docH: Math.max(target.scrollHeight, target.clientHeight),
        viewportW: window.innerWidth,
        viewportH: window.innerHeight,
        pageW: de.clientWidth || window.innerWidth,
        rect: {
          left: Math.max(0, r.left),
          top: Math.max(0, r.top),
          width: target.clientWidth,
          height: target.clientHeight,
        },
        bounds: mr ? {
          left: Math.max(0, mr.left),
          top: Math.max(0, mr.top),
          width: Math.min(window.innerWidth, mr.right) - Math.max(0, mr.left),
          height: Math.min(window.innerHeight, mr.bottom) - Math.max(0, mr.top),
        } : null,
      };
    }

    const body = document.body || {};
    const docH = Math.max(
      de.scrollHeight,
      de.offsetHeight,
      de.clientHeight,
      body.scrollHeight || 0,
      body.offsetHeight || 0
    );
    return {
      mode: "window",
      scrollY: window.scrollY,
      docH,
      viewportW: window.innerWidth,
      viewportH: window.innerHeight,
      pageW: de.clientWidth || window.innerWidth,
      rect: { left: 0, top: 0, width: de.clientWidth || window.innerWidth, height: window.innerHeight },
    };
  }

  function instantScrollTo(y) {
    // Pages often set `scroll-behavior: smooth`, which would break slice positions.
    if (document.documentElement) {
      document.documentElement.style.scrollBehavior = "auto";
      if (document.body) document.body.style.scrollBehavior = "auto";
    }
    const pos = Math.max(0, Math.round(y));
    if (target && target.isConnected) {
      target.style.scrollBehavior = "auto";
      target.scrollTop = pos;
    } else {
      window.scrollTo(0, pos);
    }
  }

  async function autoScroll(stepRatio = 0.85, delay = 180) {
    const viewH = target && target.isConnected ? target.clientHeight : window.innerHeight;
    const step = Math.max(200, Math.round(viewH * stepRatio));
    instantScrollTo(0);
    await sleep(delay);

    let pos = 0;
    for (let i = 0; i < 800; i++) {
      instantScrollTo(pos);
      await sleep(delay);
      const m = metrics();
      const max = Math.max(0, m.docH - (target && target.isConnected ? target.clientHeight : window.innerHeight));
      if (pos >= max) break;
      pos = Math.min(pos + step, max);
    }

    instantScrollTo(0);
    await sleep(120);
    return metrics();
  }

  let hidden = [];

  function hideFixed() {
    showHidden();
    const elements = document.body ? document.body.getElementsByTagName("*") : [];
    const vh = window.innerHeight;
    for (const el of elements) {
      // Keep the capture target and its wrappers visible; hide sticky descendants after first slice.
      if (target && (el === target || el.contains(target))) continue;
      const cs = getComputedStyle(el);
      if (cs.position !== "fixed" && cs.position !== "sticky") continue;
      if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      if (r.bottom <= 0 || r.top >= vh) continue;
      el.dataset.fpsPrevVis = el.style.visibility || "";
      el.style.visibility = "hidden";
      hidden.push(el);
    }
    return hidden.length;
  }

  function showHidden() {
    for (const el of hidden) {
      el.style.visibility = el.dataset.fpsPrevVis || "";
      delete el.dataset.fpsPrevVis;
    }
    hidden = [];
  }

  window.__fps = { init, metrics, autoScroll, instantScrollTo, hideFixed, showHidden, sleep };
})();
