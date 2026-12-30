const unavailable = '识别未完成，请手动画框并检查遮挡范围';

// TSV has page/block/paragraph/line identifiers. Do not merge unrelated rows at similar heights.
export function toLines(tsv, scaleX = 1, scaleY = 1) {
  if (typeof tsv !== 'string' || tsv.length > 2_000_000) throw new Error(unavailable);
  const groups = new Map();
  let count = 0;
  for (const row of tsv.split('\n')) {
    const fields = row.split('\t');
    if (fields[0] !== '5' || fields.length < 12) continue;
    const text = fields.slice(11).join('\t').trim();
    if (!text) continue;
    const [left, top, w, h] = fields.slice(6, 10).map(Number);
    if (![left, top, w, h].every(Number.isSafeInteger) || left < 0 || top < 0 || w <= 0 || h <= 0) continue;
    if (++count > 10000) throw new Error(unavailable);
    const id = fields.slice(1, 5).join(':');
    if (!groups.has(id)) groups.set(id, []);
    const x = Math.floor(left / scaleX), y = Math.floor(top / scaleY);
    groups.get(id).push({ text, x, y, width: Math.ceil((left + w) / scaleX) - x, height: Math.ceil((top + h) / scaleY) - y });
  }
  return Array.from(groups.values());
}

async function rasterize(source) {
  const { width, height } = source;
  if (!(width && height) || width * height > 12_000_000 || Math.max(width, height) > 8192) throw new Error(unavailable);
  // Small chat captures often have only 10 to 14 pixels per character.
  const enlargement = width <= 760 && height <= 640 ? 3 : 2;
  const scale = Math.min(enlargement, Math.sqrt(8_000_000 / (width * height)), 8192 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  const w = canvas.width = Math.max(1, Math.round(width * scale));
  const h = canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d', { alpha: false });
  try {
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(source, 0, 0, w, h);
    const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    return { bytes: await png.arrayBuffer(), scaleX: w / width, scaleY: h / height };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export async function recognize(source, { signal } = {}) {
  signal?.throwIfAborted();
  const { bytes, scaleX, scaleY } = await rasterize(source);
  signal?.throwIfAborted();
  const worker = new Worker('/assets/ocr-worker.js');
  let timeout, abort;
  try {
    const tsv = await new Promise((resolve, reject) => {
      const fail = () => reject(new Error(unavailable));
      abort = () => reject(new DOMException('已取消', 'AbortError'));
      timeout = setTimeout(fail, 60000);
      signal?.addEventListener('abort', abort, { once: true });
      worker.onmessage = ({ data }) => data.error ? fail() : resolve(data.tsv);
      worker.onerror = fail;
      worker.onmessageerror = fail;
      worker.postMessage(bytes, [bytes]);
    });
    return toLines(tsv, scaleX, scaleY);
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
    worker.terminate();
  }
}
