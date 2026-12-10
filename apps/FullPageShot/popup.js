"use strict";

// Chrome throttles captureVisibleTab to 2 calls/second; keep a safe gap.
const CAPTURE_GAP_MS = 620;
const MAX_CANVAS_H = 32000;

const el = {
  autoscroll: document.getElementById("autoscroll"),
  hideFixed: document.getElementById("hideFixed"),
  cropContent: document.getElementById("cropContent"),
  autodownload: document.getElementById("autodownload"),
  capture: document.getElementById("capture"),
  progress: document.getElementById("progress"),
  barFill: document.getElementById("barFill"),
  status: document.getElementById("status"),
  error: document.getElementById("error"),
  result: document.getElementById("result"),
  previewImg: document.getElementById("previewImg"),
  resultMeta: document.getElementById("resultMeta"),
  download: document.getElementById("download"),
  openTab: document.getElementById("openTab"),
};

let activeBlobUrl = null;
let activeFilename = null;
let busy = false;
let lastCaptureAt = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function setStatus(text, percent) {
  el.progress.classList.remove("hidden");
  el.status.textContent = text;
  if (percent != null) el.barFill.style.width = `${percent}%`;
}

function showError(message) {
  el.error.textContent = message;
  el.error.classList.remove("hidden");
  el.progress.classList.add("hidden");
}

function buildPositions(docH, innerH) {
  const max = Math.max(0, Math.round(docH - innerH));
  const step = Math.max(200, Math.round(innerH));
  const out = [];
  for (let y = 0; y < max; y += step) out.push(y);
  out.push(max);
  return [...new Set(out)];
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Gagal membaca potongan gambar."));
    img.src = src;
  });
}

function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      blob ? resolve(blob) : reject(new Error("Gagal membuat file PNG."));
    }, "image/png");
  });
}

function timestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function safeHost(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "") || "page";
  } catch {
    return "page";
  }
}

async function callPage(tabId, fn, args = []) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: fn, args });
  return res ? res.result : null;
}

async function ensureContentScript(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  } catch (err) {
    throw new Error(
      "Tidak bisa mengakses halaman ini. Untuk file:// aktifkan 'Allow access to file URLs' di halaman detail ekstensi, lalu reload tab. (" +
        err.message +
        ")"
    );
  }
}

async function captureVisible(windowId) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await chrome.tabs.captureVisibleTab(windowId, { format: "png" });
    } catch (err) {
      const retryable = /quota|MAX_CAPTURE/i.test(err.message || "");
      if (retryable && attempt < 3) {
        await sleep(750);
        continue;
      }
      throw new Error("Capture gagal: " + (err.message || "unknown error"));
    }
  }
}

async function waitForCaptureSlot() {
  const elapsed = Date.now() - lastCaptureAt;
  if (elapsed < CAPTURE_GAP_MS) await sleep(CAPTURE_GAP_MS - elapsed);
}

function showResult(blob, canvas, blobUrl, sliceCount) {
  el.previewImg.src = blobUrl;
  el.resultMeta.textContent =
    `${canvas.width} × ${canvas.height} px · ${sliceCount} potongan · ${(blob.size / 1048576).toFixed(1)} MB`;
  el.result.classList.remove("hidden");
}

async function triggerDownload(blobUrl, filename) {
  try {
    await chrome.downloads.download({ url: blobUrl, filename, saveAs: false });
  } catch {
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
}

async function runCapture() {
  if (busy) return;
  busy = true;

  el.error.classList.add("hidden");
  el.result.classList.add("hidden");
  el.capture.disabled = true;
  el.capture.textContent = "Memproses...";
  el.barFill.style.width = "0%";
  el.progress.classList.remove("hidden");

  let tab = null;
  let originalY = 0;
  let sliceCount = 0;

  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = tabs[0];
    if (!tab || tab.id == null) throw new Error("Tab aktif tidak ditemukan.");

    const url = tab.url || "";
    if (/^(chrome|edge|about|devtools|view-source):/i.test(url) || /chromewebstore\.google\.com/i.test(url)) {
      throw new Error("Halaman ini dilindungi browser dan tidak bisa di-screenshot. Coba di tab http/https biasa.");
    }

    setStatus("Menyiapkan halaman...", 4);
    await ensureContentScript(tab.id);
    await callPage(tab.id, () => window.__fps.init());

    originalY = (await callPage(tab.id, () => window.__fps.metrics().scrollY)) || 0;

    if (el.autoscroll.checked) {
      setStatus("Auto-scroll: memuat konten lazy-load...", 8);
      await callPage(tab.id, () => window.__fps.autoScroll(0.85, 180));
      await callPage(tab.id, () => window.__fps.instantScrollTo(0));
      await sleep(250);
    }

    const m = await callPage(tab.id, () => window.__fps.metrics());
    if (!m || !m.docH) throw new Error("Tidak bisa membaca ukuran halaman.");

    const elementMode = m.mode === "element";
    const viewH = elementMode ? m.rect.height : m.viewportH;
    const positions = buildPositions(m.docH, viewH);
    // App shell: optionally drop the empty gutters beside the scroll container.
    const modalMode = elementMode && !!m.bounds;
    const cropX = elementMode && (modalMode || el.cropContent.checked);
    const offX = cropX ? (modalMode ? m.bounds.left : m.rect.left) : 0;
    const cssW = cropX ? (modalMode ? m.bounds.width : m.rect.width) : m.pageW;
    const topChrome = modalMode ? m.rect.top - m.bounds.top : m.rect.top;
    const bottomChrome = modalMode
      ? Math.max(0, m.bounds.top + m.bounds.height - m.rect.top - m.rect.height)
      : Math.max(0, m.viewportH - (m.rect.top + m.rect.height));
    let canvas = null;
    let ctx = null;
    let scale = 1;
    let firstImg = null;

    for (let i = 0; i < positions.length; i++) {
      const y = positions[i];
      const percent = 12 + Math.round((i / positions.length) * 78);
      setStatus(`Capture potongan ${i + 1}/${positions.length}...`, percent);

      await callPage(tab.id, (yy) => window.__fps.instantScrollTo(yy), [y]);
      if (el.hideFixed.checked) {
        await callPage(tab.id, (hide) => (hide ? window.__fps.hideFixed() : window.__fps.showHidden()), [i > 0]);
      }
      await sleep(160);

      const actualY = (await callPage(tab.id, () => window.__fps.metrics().scrollY)) ?? y;

      await waitForCaptureSlot();
      const dataUrl = await captureVisible(tab.windowId);
      lastCaptureAt = Date.now();

      const img = await loadImage(dataUrl);

      if (!canvas) {
        const rawScale = img.naturalWidth / m.viewportW;
        // Modal mode crops to dialog bounds; app-shell mode keeps viewport chrome.
        const cssH = elementMode
          ? (modalMode ? topChrome + m.docH + bottomChrome : m.rect.top + m.docH + bottomChrome)
          : m.docH;
        const rawHeight = Math.round(cssH * rawScale);
        const factor = rawHeight > MAX_CANVAS_H ? MAX_CANVAS_H / rawHeight : 1;
        scale = rawScale * factor;

        canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(cssW * scale));
        canvas.height = Math.max(1, Math.round(cssH * scale));
        ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }

      let sx = 0;
      let sy = 0;
      let dx = 0;
      let dy = 0;
      let sw = 0;
      let sh = 0;

      if (!elementMode) {
        dy = Math.max(0, Math.round(actualY * scale));
        sw = Math.min(canvas.width, img.naturalWidth);
        sh = Math.min(img.naturalHeight, canvas.height - dy);
      } else if (i === 0) {
        // Keep modal chrome, or app-shell content above its scroller, from first frame.
        sx = Math.round(offX * scale);
        sy = modalMode ? Math.round(m.bounds.top * scale) : 0;
        dy = 0;
        sw = Math.min(canvas.width, img.naturalWidth - sx);
        sh = Math.min(canvas.height, img.naturalHeight - sy);
      } else {
        // Later frames only contribute the scroll container's visible box.
        sx = Math.round(m.rect.left * scale);
        sy = Math.round(m.rect.top * scale);
        dx = Math.round((m.rect.left - offX) * scale);
        dy = Math.round((topChrome + actualY) * scale);
        sw = Math.max(0, Math.min(canvas.width - dx, Math.round(m.rect.width * scale), img.naturalWidth - sx));
        sh = Math.max(0, Math.min(canvas.height - dy, Math.round(m.rect.height * scale), img.naturalHeight - sy));
      }

      if (sw > 0 && sh > 0) {
        ctx.drawImage(img, sx, sy, sw, sh, dx, dy, sw, sh);
      }
      if (!firstImg) firstImg = img;
      sliceCount++;
    }

    // Keep only the dialog footer (or app-shell footer) after the scrolled content.
    if (elementMode && firstImg && canvas && bottomChrome > 1) {
      const sx = Math.round(offX * scale);
      const sy = Math.round((m.rect.top + m.rect.height) * scale);
      const sh = Math.min(Math.round(bottomChrome * scale), firstImg.naturalHeight - sy);
      const sw = Math.min(canvas.width, firstImg.naturalWidth - sx);
      if (sh > 0 && sw > 0) {
        ctx.drawImage(firstImg, sx, sy, sw, sh, 0, canvas.height - sh, sw, sh);
      }
    }

    if (!canvas) throw new Error("Tidak ada potongan yang berhasil di-capture.");

    setStatus("Menyusun file PNG...", 94);
    const blob = await canvasToBlob(canvas);

    if (activeBlobUrl) URL.revokeObjectURL(activeBlobUrl);
    activeBlobUrl = URL.createObjectURL(blob);
    activeFilename = `full-page-${safeHost(tab.url)}-${timestamp()}.png`;

    showResult(blob, canvas, activeBlobUrl, sliceCount);

    if (el.autodownload.checked) {
      await triggerDownload(activeBlobUrl, activeFilename);
    }

    setStatus(
      `Selesai: ${canvas.width} × ${canvas.height} px dari ${sliceCount} potongan (${elementMode ? "kontainer internal" : "window"}).`,
      100
    );
  } catch (err) {
    showError(err.message || String(err));
  } finally {
    if (tab && tab.id != null) {
      try {
        await callPage(tab.id, () => window.__fps && window.__fps.showHidden());
      } catch {}
      try {
        await callPage(tab.id, (yy) => window.__fps && window.__fps.instantScrollTo(yy), [originalY]);
      } catch {}
    }
    busy = false;
    el.capture.disabled = false;
    el.capture.textContent = "Capture Full Page";
  }
}

el.capture.addEventListener("click", runCapture);

el.download.addEventListener("click", () => {
  if (!activeBlobUrl || !activeFilename) return;
  triggerDownload(activeBlobUrl, activeFilename);
});

el.openTab.addEventListener("click", () => {
  if (!activeBlobUrl) return;
  chrome.tabs.create({ url: activeBlobUrl });
});
