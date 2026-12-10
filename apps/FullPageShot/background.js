// Orchestrates the capture loop: scroll -> shoot -> scroll -> shoot, then hands
// the frames to the offscreen document for stitching and download.

const OFFSCREEN_URL = 'offscreen.html';
const HARD_MAX_FRAMES = 80;
const MIN_DELAY_MS = 400; // Chrome allows 2 captureVisibleTab calls per second
const DEFAULT_DELAY_MS = 600;

const state = {
  running: false,
  cancel: false,
  port: null,
  progress: null
};

let offscreenReady = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function postProgress(payload) {
  state.progress = payload;
  if (!state.port) return;
  try {
    state.port.postMessage(payload);
  } catch (e) {
    state.port = null;
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'fps-ui') {
    state.port = port;
    if (state.progress) {
      try {
        port.postMessage(state.progress);
      } catch (e) {
        /* ignore */
      }
    }
    port.onDisconnect.addListener(() => {
      if (state.port === port) state.port = null;
    });
    return;
  }
  if (port.name === 'fps-keepalive') {
    // Any message on this port resets the service worker idle timer.
    port.onMessage.addListener(() => {});
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.target === 'offscreen') return; // handled by the offscreen document

  if (msg.type === 'fps:start') {
    if (state.running) {
      sendResponse({ ok: false, error: 'Masih ada proses berjalan. Tunggu atau batalkan dulu.' });
      return;
    }
    runCapture(msg.opts || {})
      .then((r) => sendResponse(r))
      .catch((e) => {
        const message = (e && e.message) || String(e);
        postProgress({ type: 'progress', phase: 'error', message });
        sendResponse({ ok: false, error: message });
      });
    return true;
  }

  if (msg.type === 'fps:cancel') {
    state.cancel = true;
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'fps:status') {
    sendResponse({ ok: true, running: state.running, progress: state.progress });
    return;
  }
});

// Once the file is fully written, drop the offscreen document to free memory.
chrome.downloads.onChanged.addListener(async (delta) => {
  if (!delta.state || delta.state.current !== 'complete') return;
  if (state.running) return;
  await sleep(3000);
  if (state.running || !offscreenReady) return;
  try {
    await chrome.offscreen.closeDocument();
  } catch (e) {
    /* already closed */
  }
  offscreenReady = false;
});

async function ensureOffscreen() {
  if (offscreenReady) return;
  const url = chrome.runtime.getURL(OFFSCREEN_URL);
  try {
    if (chrome.runtime.getContexts) {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [url]
      });
      if (contexts.length) {
        offscreenReady = true;
        return;
      }
    }
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: ['BLOBS'],
      justification: 'Menggabungkan frame screenshot dan membuat file untuk diunduh.'
    });
  } catch (e) {
    if (!/single offscreen/i.test(e.message || '')) throw e;
  }
  offscreenReady = true;
}

function sendToTab(tabId, msg) {
  return chrome.tabs.sendMessage(tabId, msg);
}

// The offscreen document registers its listener a tick after creation, so the
// first message right after createDocument can race ahead of it.
async function sendToOffscreen(msg) {
  const payload = Object.assign({ target: 'offscreen' }, msg);
  for (let attempt = 0; ; attempt++) {
    try {
      return await chrome.runtime.sendMessage(payload);
    } catch (e) {
      const msgText = (e && e.message) || '';
      if (attempt >= 15 || !/Receiving end does not exist|message channel closed|before a response/i.test(msgText)) {
        throw e;
      }
      await sleep(120);
    }
  }
}

async function captureVisibleTab(windowId, format, quality) {
  const opts = format === 'jpeg' ? { format: 'jpeg', quality } : { format: 'png' };
  for (let attempt = 0; ; attempt++) {
    try {
      return await chrome.tabs.captureVisibleTab(windowId, opts);
    } catch (e) {
      if (attempt >= 4) {
        throw new Error(
          `Gagal mengambil frame: ${e.message}. Kalau ini soal kuota, naikkan jeda antar frame.`
        );
      }
      await sleep(700);
    }
  }
}

function safeHost(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '') || 'page';
  } catch (e) {
    return 'page';
  }
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(
    d.getMinutes()
  )}${p(d.getSeconds())}`;
}

async function runCapture(opts) {
  state.running = true;
  state.cancel = false;

  const mode = opts.mode === 'viewport' ? 'viewport' : 'full';
  const format = opts.format === 'jpeg' ? 'jpeg' : 'png';
  const quality = Math.min(100, Math.max(30, Number(opts.quality) || 90));
  const delay = Math.max(MIN_DELAY_MS, Number(opts.delay) || DEFAULT_DELAY_MS);

  let tabId = null;

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) throw new Error('Tidak ada tab aktif yang bisa diambil.');

    const url = tab.url || '';
    if (/^(chrome|edge|about|chrome-extension|edge-extension|devtools|view-source|chrome-untrusted):/i.test(url)) {
      throw new Error('Browser memblokir screenshot pada halaman internal (chrome://, edge://, Web Store).');
    }

    tabId = tab.id;
    if (!tab.active) await chrome.tabs.update(tabId, { active: true });
    try {
      await chrome.windows.update(tab.windowId, { focused: true });
    } catch (e) {
      /* not fatal */
    }

    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });

    postProgress({ type: 'progress', phase: 'prepare', message: 'Menyiapkan halaman…' });
    const base = await sendToTab(tabId, { type: 'fps:prepare' });
    if (!base || !base.viewportHeight) throw new Error('Gagal membaca ukuran halaman.');

    await ensureOffscreen();
    await sendToOffscreen({ type: 'fps:reset' });

    let total = mode === 'viewport' ? 1 : Math.max(1, Math.ceil(base.scrollHeight / base.viewportHeight));
    let prevY = -1;
    let captured = 0;

    for (let i = 0; i < HARD_MAX_FRAMES; i++) {
      if (state.cancel) throw new Error('Dibatalkan oleh pengguna.');

      let pos = base;
      if (mode === 'full') {
        pos = await sendToTab(tabId, { type: 'fps:scroll', y: Math.round(i * base.viewportHeight) });
        if (!pos) pos = base;
        total = Math.max(total, Math.ceil(pos.scrollHeight / base.viewportHeight));
        if (pos.scrollY === prevY) break; // page bottom reached, no new content
        await sleep(delay);
      }

      postProgress({
        type: 'progress',
        phase: 'capture',
        message: `Mengambil ${captured + 1}/${Math.min(total, HARD_MAX_FRAMES)}`,
        current: captured + 1,
        total: Math.min(total, HARD_MAX_FRAMES)
      });

      const dataUrl = await captureVisibleTab(tab.windowId, format, quality);
      await sendToOffscreen({
        type: 'fps:frame',
        dataUrl,
        y: pos.scrollY,
        viewportWidth: pos.viewportWidth,
        scrollbarWidth: pos.scrollbarWidth
      });

      captured++;
      prevY = pos.scrollY;

      if (mode === 'full' && captured === 1) {
        await sendToTab(tabId, { type: 'fps:hide-fixed' }).catch(() => {});
      }

      if (mode === 'viewport') break;
      if (pos.scrollY + pos.viewportHeight >= pos.scrollHeight - 1) break;
    }

    if (!captured) throw new Error('Tidak ada frame yang berhasil ditangkap.');

    postProgress({ type: 'progress', phase: 'stitch', message: 'Menggabungkan gambar…' });

    const ext = format === 'jpeg' ? 'jpg' : 'png';
    const filename = `screenshots/${safeHost(tab.url)}-${stamp()}.${ext}`;
    const result = await sendToOffscreen({ type: 'fps:finish', format, quality, filename });
    if (!result || !result.ok) {
      throw new Error((result && result.error) || 'Gagal menyimpan gambar.');
    }

    const size = result.bytes ? `${(result.bytes / 1024 / 1024).toFixed(2)} MB` : '';
    postProgress({
      type: 'progress',
      phase: 'done',
      message: `Selesai — ${result.width}×${result.height} px${size ? ` · ${size}` : ''}`,
      width: result.width,
      height: result.height,
      bytes: result.bytes,
      frames: captured,
      scaled: !!result.scaled
    });

    return { ok: true, frames: captured, width: result.width, height: result.height, bytes: result.bytes };
  } finally {
    if (tabId !== null) {
      await sendToTab(tabId, { type: 'fps:restore' }).catch(() => {});
    }
    state.running = false;
    state.cancel = false;
  }
}
