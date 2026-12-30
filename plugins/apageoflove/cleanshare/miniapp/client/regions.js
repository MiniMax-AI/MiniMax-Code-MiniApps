// A lightweight second opinion for short screen captures. Look at glyph positions,
// not decoded characters: a single mistaken letter can break a token match.
export function imageBands(source) {
  const { width, height } = source;
  if (width > 2400 || height > 2400 || width * height > 3_000_000) return [];
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  try {
    const ctx = c.getContext('2d', { alpha: false, willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(source, 0, 0);
    return segment(ctx.getImageData(0, 0, width, height).data, width, height);
  } finally {
    c.width = c.height = 0;
  }
}

export function segment(data, width, height) {
  const rows = [];
  const columns = new Uint8Array(width);
  let top = -1, bottom = -1;
  function flush() {
    const h = bottom - top + 1;
    if (h >= 4 && h <= 110) {
      const left = columns.indexOf(1);
      const right = columns.lastIndexOf(1);
      let start = left, longest = 0, previous = left, edges = 0;
      for (let x = left; x <= right; x++) {
        if (!columns[x]) continue;
        if (x - previous > Math.max(3, h * .36)) start = x;
        edges++;
        longest = Math.max(longest, x - start + 1);
        previous = x;
      }
      if (edges >= 4 && right - left > 3) rows.push({
        x: Math.max(0, left - 1), y: top, width: right - left + 2, height: h, longest,
      });
    }
    columns.fill(0);
    top = bottom = -1;
  }
  const edge = new Uint8Array(width);
  for (let y = 0; y < height; y++) {
    let count = 0;
    for (let x = 1, i = (y * width + 1) * 4; x < width; x++, i += 4) {
      const change = Math.abs(data[i] - data[i-4]) + Math.abs(data[i+1] - data[i-3]) + Math.abs(data[i+2] - data[i-2]);
      edge[x] = change > 100 ? 1 : 0;
      count += edge[x];
    }
    if (count >= 3) {
      if (top < 0) top = y;
      bottom = y;
      for (let x = 1; x < width; x++) columns[x] |= edge[x];
    } else if (top >= 0 && y - bottom > 1) flush();
  }
  if (top >= 0) flush();
  const blue = blueBands(data, width, height);
  if (blue.length) rows.blue = blue;
  return rows;
}

// Project saturated blue independently: grey text and watermarks can bridge lines
// in the edge projection. Keep only occupied columns, never the source pixels.
function blueBands(data, width, height) {
  const rows = [];
  let row;
  for (let y = 0; y < height; y++) {
    let first = -1;
    for (let x = 0, i = y * width * 4; x < width; x++, i += 4) {
      const b = data[i+2];
      if (b <= 180 || b - data[i] <= 100 || b - data[i+1] <= 72) continue;
      if (first < 0) { first = x; continue; }
      if (!row || y > row.y + row.height + 1) {
        row = { y, height: 1, ink: new Uint8Array(width) };
        rows.push(row);
      }
      row.height = y - row.y + 1;
      row.ink[first] = row.ink[x] = 1;
    }
  }
  return rows.filter(r => r.height >= 4 && r.height <= 110);
}

function joinLine(row) {
  let x = Infinity, y = Infinity, r = 0, b = 0;
  for (const w of row) {
    x = Math.min(x, w.x); y = Math.min(y, w.y);
    r = Math.max(r, w.x + w.width); b = Math.max(b, w.y + w.height);
  }
  return { x, y, width: r - x, height: b - y };
}
const pad = b => ({ x: b.x - 2, y: b.y - 2, width: b.width + 4, height: b.height + 4 });
const sameRow = (a,b) => Math.abs(a.y + a.height/2 - b.y - b.height/2) < Math.max(a.height,b.height) * .55;
const following = (a,b) => b && b.y - (a.y + a.height) <= Math.max(a.height, b.height) * 1.25 &&
  Math.abs(a.x - b.x) <= Math.max(a.height, b.height) * 1.5;

// OCR can cover part of the @ or several characters. Prefer a nearby ink
// boundary with a wider gap over a break between strokes of the same glyph.
function mentionStart({ ink, height: h }, center) {
  const guess = Math.round(center - h * .5);
  let start = ink[guess] ? guess : -1, best = Infinity;
  for (let x = Math.max(0, Math.floor(guess - h * .75)); x < ink.length && x <= guess + h * .75; x++) {
    if (!ink[x] || ink[x-1]) continue;
    const gap = x ? x - 1 - ink.lastIndexOf(1,x-1) : h;
    const score = Math.abs(x - guess) - 4 * Math.min(gap, Math.max(3,h * .25));
    if (score <= best) { start = x; best = score; }
  }
  return start;
}

function blueRun({ ink, y, height }, x, end = ink.length) {
  let right = x + 1;
  for (let i = right; i < end && i - right <= height * .45; i++) {
    if (ink[i]) right = i + 1;
  }
  return { x, y, width: right - x, height };
}

function mentions(lines, bands, matches, width) {
  const blue = (bands.blue || []).map(row => ({ ...row, starts: [] }));
  const boxes = [];
  let count = 0;
  scan: for (const line of lines) for (const [i, word] of line.entries()) {
    for (const { index } of word.text.matchAll(/[@＠]/g)) {
      if (++count > 256) break scan;
      const left = word.text[index-1] || line[i-1]?.text.at(-1) || '';
      const after = word.text.slice(index+1, index+66) + line.slice(i+1, i+5).map(w => w.text.slice(0, 64)).join('');
      if (/[\/?#=&]/.test(left) || (index && /[\w.%+-]/.test(left)) || /^[\w-]+[.。][\w-]/.test(after)) continue;
      const step = word.width / word.text.length;
      const center = word.x + index * step + Math.min(step,word.height) * .5;
      if (matches.some(b => sameRow(b,word) && b.x <= center && center < b.x + b.width)) continue;
      const band = blue.find(b => sameRow(b,word));
      const start = band ? mentionStart(band, center) : -1;
      if (start >= 0) {
        band.starts.push(start);
      } else if (!index) {
        // Without colour, require an isolated, short Han name in adjacent words.
        const words = [word];
        for (const w of line.slice(i+1, i+5)) {
          const last = words.at(-1);
          if (w.x - last.x - last.width > word.height * .35 || !/^\p{Script=Han}/u.test(w.text)) break;
          words.push(w);
        }
        const text = words.map(w => w.text).join('');
        if (/^[@＠]\p{Script=Han}{2,4}$/u.test(text) && !/^[@＠](所有人|全体成员)$/.test(text)) boxes.push(pad(joinLine(words)));
      }
    }
  }
  for (const [i, band] of blue.entries()) {
    const { height: h, starts } = band;
    starts.sort((a,b) => a-b);
    let previousEnd = 0;
    for (const [j, x] of starts.entries()) {
      const run = blueRun(band, x, starts[j+1]);
      if (run.width < h * 1.35 || run.width > h * 6.5) continue;
      const box = pad(run);
      // Padding must not cover the adjacent person's glyphs.
      box.x = Math.max(box.x,previousEnd);
      previousEnd = x + run.width;
      box.width = Math.min(previousEnd + 2, starts[j+1] ?? width) - box.x;
      boxes.push(box);
      // Only a short final mention at the right edge can wrap to the left.
      const next = blue[i+1];
      if (j+1 < starts.length || run.width > h * 2.8 || width - x - run.width > Math.max(h * 2, width * .14) ||
          !next || next.starts.length || next.y - band.y > h * 2.25 || Math.abs(next.height - h) > h * .4) continue;
      const tail = blueRun(next, next.ink.indexOf(1));
      if (tail.x > width * .3 || tail.width < h * .65 || tail.width > h * 2.7) continue;
      box.group = `mention-${band.y}-${x}`;
      boxes.push({ ...pad(tail), group: box.group });
    }
  }
  return boxes;
}

export function regions(lines, bands, matches, width) {
  const rows = lines.filter(row => row.length).map(row => ({ ...joinLine(row), text: row.map(w => w.text).join('') }));
  const labels = rows.filter(row => /(?:tok[e3]n|password|secret|api[-_]?key|bearer|令牌|密钥|口令|密码)[:：=]?$/i.test(row.text));
  const arrows = [];
  // Only suggest a block when a label precedes a long value, or multiple rows
  // wrap to the same edge in a compact, nearly space-free run. Never auto-apply.
  for (let i = 0; i < bands.length; i++) {
    const first = bands[i];
    const dense = b => b && b.width > width * .65 && b.width > 12 * b.height && b.longest > .52 * b.width;
    if (!dense(first)) continue;
    let j = i + 1;
    while (following(bands[j-1],bands[j]) && dense(bands[j])) j++;
    const labelled = i > 0 && labels.some(row => sameRow(row,bands[i-1])) && following(bands[i-1],first);
    if (j === i+1 && !labelled) continue;
    const tail = bands[j];
    if (following(bands[j-1],tail) && (tail.width <= 8 * first.height || tail.longest > tail.width * .7)) j++;
    for (let k=i; k<j; k++) arrows.push(pad(bands[k]));
    i = j - 1;
  }
  const candidates = matches.filter(box => !arrows.some(row => sameRow(row,box) &&
    box.x >= row.x - 6 && box.x + box.width <= row.x + row.width + 6));
  const selectable = rows.map(pad);
  // On a compact screenshot use real ink bounds to include glyphs missed by OCR.
  if (bands.length && bands.length <= 160) {
    for (const band of bands) {
      if (band.width < band.height || band.height > 64) continue;
      const matching = selectable.filter(row => sameRow(row,band));
      if (matching.length === 1 && band.width < matching[0].width * 2.5) Object.assign(matching[0],pad(band));
      else if (!matching.length) selectable.push(pad(band));
    }
  }
  return { candidates: candidates.concat(arrows, mentions(lines,bands,matches,width)), selectable: selectable.sort((a,b)=>a.y-b.y) };
}
