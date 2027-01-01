// Puppeteer serializes this function alone. All coordinates refer to the exported crop.
export async function analyzePreview(frames) {
  const round = x => Math.round(x * 1000) / 1000;
  const maskKey = Symbol('preview');
  const results = [];
  let previous;

  function features(data, w, h) {
    const bins = new Map();
    const grid = Array(9).fill(0);
    const counts = Array(9).fill(0);
    let sum = 0, peak;
    for (let i = 0; i < w * h; i++) {
      const r = data[4 * i], g = data[4 * i + 1], b = data[4 * i + 2];
      const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      sum += luma;
      const cell = Math.floor(i % w * 3 / w) + 3 * Math.floor(Math.floor(i / w) * 3 / h);
      grid[cell] += luma;
      counts[cell]++;
      // Average the most frequent 3-bit-per-channel bin to preserve a real palette color.
      const key = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
      if (!bins.has(key)) bins.set(key, { n: 0, r: 0, g: 0, b: 0 });
      const bin = bins.get(key);
      bin.n++; bin.r += r; bin.g += g; bin.b += b;
      if (!peak || bin.n > peak.n) peak = bin;
    }
    const color = '#' + [peak.r, peak.g, peak.b].map(v => Math.round(v / peak.n).toString(16).padStart(2, '0')).join('');
    const brightness = sum / (w * h);
    // Center each cell on the frame mean so a uniform exposure shift leaves layout intact.
    return { data, color, brightness: round(brightness), grid: grid.map((v, i) => counts[i] ? v / counts[i] - brightness : 0) };
  }

  function compare(a, b) {
    const seconds = b.time - a.time;
    const change = { seconds: round(seconds) };
    if (a.data.length !== b.data.length) return { ...change, candidate: 'incomparable' };
    let sum = 0, changed = 0;
    for (let i = 0; i < b.data.length; i += 4) {
      const d = (Math.abs(b.data[i] - a.data[i]) + Math.abs(b.data[i + 1] - a.data[i + 1]) +
        Math.abs(b.data[i + 2] - a.data[i + 2])) / 765;
      sum += d;
      if (d > 0.1) changed++;
    }
    const pixels = b.data.length / 4;
    change.rgbDelta = round(sum / pixels);
    change.layoutDelta = round(b.grid.reduce((s, x, i) => s + Math.abs(x - a.grid[i]), 0) / 9);
    if (a.person && b.person) {
      change.personAreaDelta = round(b.person.area - a.person.area);
      if (a.person.center && b.person.center) change.personShift = b.person.center.map((x, i) => round(x - a.person.center[i]));
    }
    // Broad image changes can also be flashes or camera moves. These are review cues only.
    if (seconds <= 0 || seconds > 1) change.candidate = 'insufficient-temporal-sampling';
    else if (changed / pixels > 0.65 && change.rgbDelta >= 0.2) change.candidate = 'scene-change';
    else if (changed / pixels >= 0.04) change.candidate = 'motion';
    return change;
  }

  async function segment(canvas, crop) {
    // requestMask checks naturalWidth/videoWidth before passing the image source to MediaPipe.
    canvas.naturalWidth = canvas.width;
    canvas.naturalHeight = canvas.height;
    const prior = bgSeg.currentClip;
    try {
      await requestMask(maskKey, canvas, true);
      const mask = bgSeg.masks.get(maskKey);
      const { width: w, height: h } = mask;
      const data = mask.getContext('2d').getImageData(0, 0, w, h).data;
      const points = [];
      let sx = 0, sy = 0;
      for (let i = 0; i < w * h; i++) {
        if (data[i * 4 + 3] < 128) continue;
        const x = (i % w + 0.5) / w, y = (Math.floor(i / w) + 0.5) / h;
        sx += x; sy += y;
        points.push({ x: crop.x + x * crop.w, y: crop.y + y * crop.h });
      }
      const n = points.length;
      const person = { area: round(n / (w * h)), center: n ? [round(sx / n), round(sy / n)] : null };
      return { person, points };
    } finally {
      bgSeg.masks.delete(maskKey);
      bgSeg.currentClip = prior;
    }
  }

  function overlaps(time, points) {
    const clips = visibleClipsAt(time), mattes = matteTracksAt(clips);
    const hits = [];
    for (const c of clips) {
      if (c.kind !== 'text' || mattes.has(c.track)) continue;
      const p = evalProps(c, time);
      if (!String(p.text || '').trim() || p.opacity === 0) continue;
      const box = clipBounds(c, p, els.preview.width, els.preview.height, time);
      const cos = Math.cos(box.rot), sin = Math.sin(box.rot);
      let count = 0;
      for (const pt of points) {
        const dx = pt.x - box.cx, dy = pt.y - box.cy;
        if (Math.abs(dx * cos + dy * sin) <= box.hw && Math.abs(dy * cos - dx * sin) <= box.hh) count++;
      }
      if (count >= 4 && count / points.length >= 0.01) hits.push({ clipId: c.id, personFraction: round(count / points.length) });
    }
    return hits;
  }

  for (const { time } of frames) {
    const item = { time };
    const limitations = [];
    try {
      await renderStillAt(time);
      const crop = getExportFrame() || { x: 0, y: 0, w: els.preview.width, h: els.preview.height };
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 256 / Math.max(crop.w, crop.h));
      const w = canvas.width = Math.max(1, Math.round(crop.w * scale));
      const h = canvas.height = Math.max(1, Math.round(crop.h * scale));
      const ctx = canvas.getContext('2d');
      ctx.drawImage(els.preview, crop.x, crop.y, crop.w, crop.h, 0, 0, w, h);
      const sample = features(ctx.getImageData(0, 0, w, h).data, w, h);
      item.brightness = sample.brightness;
      item.color = sample.color;
      let mask;
      try {
        mask = await segment(canvas, crop);
        item.person = mask.person;
      } catch { limitations.push('person-segmentation-unavailable'); }
      if (mask?.points.length) {
        try {
          const hits = overlaps(time, mask.points);
          if (hits.length) item.textOverlapCandidates = hits;
        } catch { limitations.push('text-geometry-unavailable'); }
      }
      const current = { ...sample, time, person: item.person };
      if (previous) item.change = compare(previous, current);
      previous = current;
    } catch {
      limitations.push('frame-render-or-readback-failed');
      previous = undefined;
    }
    if (limitations.length) item.limitations = limitations;
    results.push(item);
  }
  return results;
}
