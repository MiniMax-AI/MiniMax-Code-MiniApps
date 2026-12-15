import { deflateSync } from 'node:zlib';
import fs from 'node:fs';

const SIZE = 512;
const out = process.argv[2];
if (!out) {
  process.stderr.write('usage: node make-icon.mjs <out.png>' + '\n');
  process.exit(1);
}

const table = new Int32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  table[n] = c;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function inRect(x, y, x0, y0, x1, y1) {
  return x >= x0 && x <= x1 && y >= y0 && y <= y1;
}

function inRoundRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r;
}

const stride = SIZE * 4 + 1;
const raw = Buffer.alloc(stride * SIZE);

for (let y = 0; y < SIZE; y += 1) {
  raw[y * stride] = 0;
  for (let x = 0; x < SIZE; x += 1) {
    const o = y * stride + 1 + x * 4;
    let r = 11;
    let g = 18;
    let b = 32;
    let a = 0;
    if (inRoundRect(x, y, 16, 16, 495, 495, 96)) {
      a = 255;
      const shade = 0.85 + 0.15 * (1 - y / SIZE);
      r = Math.round(15 * shade);
      g = Math.round(23 * shade);
      b = Math.round(42 * shade);
      if (inRect(x, y, 150, 128, 192, 384)) { r = 248; g = 250; b = 252; }
      if (inRect(x, y, 192, 128, 372, 176)) { r = 248; g = 250; b = 252; }
      if (inRect(x, y, 192, 336, 372, 384)) { r = 248; g = 250; b = 252; }
      if (inRect(x, y, 192, 232, 340, 280)) { r = 56; g = 189; b = 248; }
    }
    raw[o] = r;
    raw[o + 1] = g;
    raw[o + 2] = b;
    raw[o + 3] = a;
  }
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8;
ihdr[9] = 6;
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
fs.writeFileSync(out, png);
process.stdout.write('wrote ' + out + ' ' + png.length + ' bytes' + '\n');
