// A fresh Node process per snapshot. Only the parent supplies paths and the document, over IPC.
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { createExportJobs } from './prepare.mjs';
import { main } from './runner.mjs';

// Executed by Puppeteer inside the isolated compositor page.
async function sampleTimeline({ mode, from, to, frames, width }) {
  pause();
  state.rendering = true;
  if (mode === 'audio') {
    const wav = await renderAudioMix(from, to);
    if (!wav) throw new Error('No decodable audio in this range on the selected tracks');
    const reader = new FileReader();
    return new Promise((resolve, reject) => {
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(wav);
    });
  }
  await loadProjectFonts();
  await useOriginalPlayers();
  const r = getExportFrame() || { x: 0, y: 0, w: els.preview.width, h: els.preview.height };
  const sheet = mode === 'sheet';
  const columns = Math.ceil(Math.sqrt(frames.length));
  const rows = Math.ceil(frames.length / columns);
  const w = Math.max(1, Math.min(width, Math.floor(4096 / columns), Math.floor((4096 / rows - 24) * r.w / r.h)));
  const h = Math.max(1, Math.round(w * r.h / r.w));
  const stride = h + (sheet ? 24 : 0);
  const canvas = document.createElement('canvas');
  canvas.width = w * columns;
  canvas.height = stride * rows;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#16191d';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#fff';
  ctx.font = '13px monospace';
  for (const [i, frame] of frames.entries()) {
    await renderStillAt(frame.time);
    const x = i % columns * w, y = Math.floor(i / columns) * stride;
    ctx.drawImage(els.preview, r.x, r.y, r.w, r.h, x, y, w, h);
    if (sheet) {
      const label = `${frame.timecode} ${frame.clipIds.join('+')}`;
      ctx.fillText(label.slice(0, Math.max(12, Math.floor((w - 10) / 8))), x + 5, y + h + 16, w - 10);
    }
  }
  return canvas.toDataURL('image/jpeg', 0.88);
}

const [{ dataDir, pluginRoot, doc, preview, delivery }] = await once(process, 'message');
const dir = process.argv[3];
try {
  createExportJobs({ dataDir, pluginRoot }).prepare({ range: 'in-out', delivery }, { doc, dir });
  if (process.connected) {
    await main(preview.mode === 'video' ? undefined : async (page) => {
      await page.waitForFunction(() => state.connected, { timeout: 30_000 });
      const result = await page.evaluate(sampleTimeline, preview);
      if (preview.vision && process.connected) {
        const { analyzePreview } = await import('./preview-vision.mjs');
        const analysis = await page.evaluate(analyzePreview, preview.frames);
        if (process.connected) await new Promise((resolve, reject) => {
          process.send({ analysis }, error => error ? reject(error) : resolve());
        });
      }
      const audio = preview.mode === 'audio';
      const prefix = audio ? 'data:audio/wav;base64,' : 'data:image/jpeg;base64,';
      if (!result.startsWith(prefix)) throw new Error('Preview encoding failed');
      fs.writeFileSync(path.join(dir, audio ? 'preview.wav' : 'preview.jpg'), Buffer.from(result.slice(prefix.length), 'base64'));
    });
  }
} catch (error) {
  if (process.connected) process.send({ error: error.message });
  process.exitCode = 1;
} finally {
  if (process.connected) process.disconnect();
}
