// Runs in an offscreen document. Receives the raw frames, stitches them on a
// canvas and triggers the download.

const MAX_DIMENSION = 32000;
const MAX_AREA = 200000000;

const frames = [];

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return;

  switch (msg.type) {
    case 'fps:reset':
      clearFrames();
      sendResponse({ ok: true });
      return;

    case 'fps:frame':
      addFrame(msg)
        .then(() => sendResponse({ ok: true }))
        .catch((e) => sendResponse({ ok: false, error: e.message }));
      return true;

    case 'fps:finish':
      finish(msg)
        .then((r) => sendResponse(r))
        .catch((e) => sendResponse({ ok: false, error: e.message }));
      return true;
  }
});

function clearFrames() {
  for (const f of frames) {
    try {
      f.bitmap.close();
    } catch (e) {
      /* ignore */
    }
  }
  frames.length = 0;
}

async function addFrame(msg) {
  const blob = await (await fetch(msg.dataUrl)).blob();
  const bitmap = await createImageBitmap(blob);
  frames.push({
    bitmap,
    y: Number(msg.y) || 0,
    viewportWidth: Number(msg.viewportWidth) || bitmap.width,
    scrollbarWidth: Number(msg.scrollbarWidth) || 0
  });
}

async function finish(opts) {
  if (!frames.length) throw new Error('Tidak ada frame untuk digabungkan.');

  let width = 0;
  let height = 0;
  const items = frames.map((f) => {
    // captureVisibleTab returns physical pixels; scale the scroll offset too.
    const scale = f.bitmap.width / f.viewportWidth || 1;
    const cropW = Math.max(
      1,
      Math.min(f.bitmap.width, f.bitmap.width - Math.round(f.scrollbarWidth * scale))
    );
    const dy = Math.round(f.y * scale);
    width = Math.max(width, cropW);
    height = Math.max(height, dy + f.bitmap.height);
    return { bitmap: f.bitmap, w: cropW, h: f.bitmap.height, dy };
  });

  let k = 1;
  k = Math.min(k, MAX_DIMENSION / width, MAX_DIMENSION / height);
  k = Math.min(k, Math.sqrt(MAX_AREA / (width * height)));
  const outW = Math.max(1, Math.round(width * k));
  const outH = Math.max(1, Math.round(height * k));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');

  const mime = opts.format === 'jpeg' ? 'image/jpeg' : 'image/png';
  if (mime === 'image/jpeg') {
    // JPEG has no alpha; flat white beats black gaps.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);
  }
  ctx.imageSmoothingQuality = 'high';

  for (const it of items) {
    ctx.drawImage(
      it.bitmap,
      0,
      0,
      it.w,
      it.h,
      0,
      Math.round(it.dy * k),
      Math.round(it.w * k),
      Math.round(it.h * k)
    );
  }

  const quality = Math.min(100, Math.max(30, Number(opts.quality) || 90)) / 100;
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Gagal meng-encode gambar (mungkin terlalu besar).'))),
      mime,
      mime === 'image/jpeg' ? quality : undefined
    );
  });

  const url = URL.createObjectURL(blob);
  const downloadId = await chrome.downloads.download({
    url,
    filename: opts.filename || `screenshots/full-page-${Date.now()}.png`,
    saveAs: false
  });
  setTimeout(() => URL.revokeObjectURL(url), 120000);

  clearFrames();

  return {
    ok: true,
    downloadId,
    width: outW,
    height: outH,
    bytes: blob.size,
    scaled: k < 1
  };
}
