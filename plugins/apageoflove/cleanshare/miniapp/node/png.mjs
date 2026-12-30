import { crc32, inflateSync } from 'node:zlib';

const signature = Buffer.from('89504e470d0a1a0a', 'hex');

// Only 8-bit non-interlaced RGB/RGBA canvas output. Keep the original bytes,
// so reject metadata, animation, unused compressed bytes and trailing chunks.
export function opaquePng(data) {
  if (!data.subarray(0, 8).equals(signature)) return false;
  let width, height, channels, srgb = false;
  const parts = [];
  for (let pos = 8; pos + 12 <= data.length;) {
    const length = data.readUInt32BE(pos);
    const end = pos + 8 + length;
    if (end + 4 > data.length || crc32(data.subarray(pos + 4, end)) !== data.readUInt32BE(end)) return false;
    const type = data.toString('latin1', pos + 4, pos + 8);
    const payload = data.subarray(pos + 8, end);
    if (pos === 8) {
      if (type !== 'IHDR' || length !== 13 || payload[8] !== 8 || payload[10] || payload[11] || payload[12]) return false;
      width = payload.readUInt32BE(0);
      height = payload.readUInt32BE(4);
      if (!width || !height || Math.max(width, height) > 8192 || width * height > 12_000_000) return false;
      if (payload[9] !== 2 && payload[9] !== 6) return false;
      channels = payload[9] === 2 ? 3 : 4;
    } else if (type === 'sRGB' && !srgb && !parts.length && length === 1 && payload[0] <= 3) {
      srgb = true;
    } else if (type === 'IDAT' && parts.length < 16384) {
      parts.push(payload);
    } else if (type === 'IEND' && !length && parts.length && end + 4 === data.length) {
      const stride = 1 + width * channels;
      const compressed = Buffer.concat(parts);
      try {
        const { buffer, engine } = inflateSync(compressed, { info: true, maxOutputLength: stride * height });
        return engine.bytesWritten === compressed.length && buffer.length === stride * height &&
          opaqueRows(buffer, stride, channels);
      } catch {
        return false;
      }
    } else {
      return false;
    }
    pos = end + 4;
  }
  return false;
}

function opaqueRows(rows, stride, channels) {
  for (let row = 0; row < rows.length; row += stride) {
    const filter = rows[row];
    if (filter > 4) return false;
    if (channels === 3) continue;
    // PNG filters predict each channel separately. Every prior alpha must
    // already be 255, so the only missing neighbours are at the top/left.
    const up = row ? 255 : 0;
    for (let i = row + 4; i < row + stride; i += 4) {
      const left = i === row + 4 ? 0 : 255;
      let prediction = 0;
      if (filter === 1) prediction = left;
      if (filter === 2) prediction = up;
      if (filter === 3) prediction = (left + up) >> 1;
      if (filter === 4) prediction = left || up; // Paeth for opaque neighbours
      if (rows[i] !== 255 - prediction) return false;
    }
  }
  return true;
}
