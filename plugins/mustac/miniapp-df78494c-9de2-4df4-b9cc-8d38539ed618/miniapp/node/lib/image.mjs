import { deflateSync } from 'node:zlib';

const CRC_TABLE = (function () {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (let index = 0; index < buffer.length; index += 1) {
    crc = CRC_TABLE[(crc ^ buffer[index]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ -1) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

export function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const data = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', header),
    pngChunk('IDAT', data),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function writePixel(pixels, width, height, index, topDown, r, g, b, a) {
  const row = Math.floor(index / width);
  const x = index % width;
  const y = topDown ? row : height - 1 - row;
  const offset = (y * width + x) * 4;
  pixels[offset] = r;
  pixels[offset + 1] = g;
  pixels[offset + 2] = b;
  pixels[offset + 3] = a;
}

export function decodeTga(buffer) {
  if (!buffer || buffer.length < 18) return null;
  const type = buffer[2];
  const width = buffer.readUInt16LE(12);
  const height = buffer.readUInt16LE(14);
  const depth = buffer[16];
  const descriptor = buffer[17];
  if (!width || !height || width > 1024 || height > 1024) return null;
  if (type !== 2 && type !== 10) return null;
  if (depth !== 24 && depth !== 32) return null;
  const bytesPerPixel = depth / 8;
  const topDown = (descriptor & 0x20) !== 0;
  const pixels = Buffer.alloc(width * height * 4);
  const total = width * height;
  let offset = 18 + (buffer[0] || 0);
  let index = 0;
  if (type === 2) {
    while (index < total && offset + bytesPerPixel <= buffer.length) {
      const b = buffer[offset];
      const g = buffer[offset + 1];
      const r = buffer[offset + 2];
      const a = bytesPerPixel === 4 ? buffer[offset + 3] : 255;
      offset += bytesPerPixel;
      writePixel(pixels, width, height, index, topDown, r, g, b, a);
      index += 1;
    }
  } else {
    while (index < total && offset < buffer.length) {
      const packet = buffer[offset];
      offset += 1;
      const count = (packet & 0x7f) + 1;
      if (packet & 0x80) {
        if (offset + bytesPerPixel > buffer.length) break;
        const b = buffer[offset];
        const g = buffer[offset + 1];
        const r = buffer[offset + 2];
        const a = bytesPerPixel === 4 ? buffer[offset + 3] : 255;
        offset += bytesPerPixel;
        for (let k = 0; k < count && index < total; k += 1, index += 1) {
          writePixel(pixels, width, height, index, topDown, r, g, b, a);
        }
      } else {
        for (let k = 0; k < count && index < total; k += 1, index += 1) {
          if (offset + bytesPerPixel > buffer.length) break;
          const b = buffer[offset];
          const g = buffer[offset + 1];
          const r = buffer[offset + 2];
          const a = bytesPerPixel === 4 ? buffer[offset + 3] : 255;
          offset += bytesPerPixel;
          writePixel(pixels, width, height, index, topDown, r, g, b, a);
        }
      }
    }
  }
  if (index < total) return null;
  return { width: width, height: height, pixels: pixels };
}

export function tgaToPng(buffer) {
  const image = decodeTga(buffer);
  if (!image) return null;
  return encodePng(image.width, image.height, image.pixels);
}
