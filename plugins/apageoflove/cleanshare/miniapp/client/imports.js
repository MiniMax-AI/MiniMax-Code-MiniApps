const MiB = 1024 * 1024;
const textExtensions = new Set(['txt', 'log', 'json', 'csv', 'md']);
const imageExtensions = new Set(['png', 'jpg', 'jpeg', 'webp']);
export const formats = '支持 UTF-8 的 TXT、LOG、JSON、MD、CSV 和 PNG、JPG、WebP 图片';

export function textError(text) {
  if (text.length > MiB || (text.length > MiB / 3 && new TextEncoder().encode(text).length > MiB)) {
    return '单项文本不能超过 1 MiB';
  }
  return text.includes('\0') ? '需要 UTF-8 纯文本' : '';
}

// Read the frame dimensions before decoding a potentially huge compressed image.
function jpegSize(data) {
  if (data.getUint16(0) !== 0xffd8) return;
  let pos = 2;
  while (pos < data.byteLength && data.getUint8(pos) === 0xff) {
    while (pos < data.byteLength && data.getUint8(pos) === 0xff) pos++;
    const marker = data.getUint8(pos++);
    if (marker === 0xda || marker === 0xd9) return;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const size = data.getUint16(pos);
    if (size < 2 || pos + size > data.byteLength) return;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (size < 8) return;
      return [data.getUint16(pos + 5), data.getUint16(pos + 3)];
    }
    pos += size;
  }
}

function dimensions(data, ext) {
  if (ext === 'jpg' || ext === 'jpeg') return jpegSize(data);
  if (ext === 'png') {
    if (data.getUint32(0) === 0x89504e47 && data.getUint32(4) === 0x0d0a1a0a &&
        data.getUint32(8) === 13 && data.getUint32(12) === 0x49484452) {
      return [data.getUint32(16), data.getUint32(20)];
    }
    return;
  }
  if (data.getUint32(0) !== 0x52494646 || data.getUint32(8) !== 0x57454250) return;
  switch (data.getUint32(12)) {
    case 0x56503858: // VP8X
      return [(data.getUint32(23, true) >>> 8) + 1, (data.getUint32(26, true) >>> 8) + 1];
    case 0x5650384c: { // VP8L
      if (data.getUint8(20) !== 0x2f) return;
      const packed = data.getUint32(21, true);
      return [(packed & 0x3fff) + 1, ((packed >>> 14) & 0x3fff) + 1];
    }
    case 0x56503820: // VP8
      if (data.getUint16(23) !== 0x9d01 || data.getUint8(25) !== 0x2a) return;
      return [data.getUint16(26, true) & 0x3fff, data.getUint16(28, true) & 0x3fff];
  }
}

function imageError(width, height, used) {
  if (!width || !height) return '无法读取图片尺寸';
  if (Math.max(width, height) > 8192 || width * height > 12_000_000) {
    return '图片单边不能超过 8192 像素，每张最多 1200 万像素';
  }
  return used + width * height > 24_000_000 ? '队列图片合计最多 2400 万像素' : '';
}

export async function readFile(file, used, signal) {
  const ext = /\.([a-z]+)$/i.exec(file.name)?.[1].toLowerCase();
  if (file.type === 'image/svg+xml') return { error: '不支持 SVG' };
  if (textExtensions.has(ext)) {
    if (file.size > MiB) return { error: '单项文本不能超过 1 MiB' };
    try {
      const source = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      return { kind: 'text', source, error: textError(source) };
    } catch {
      return { error: '无法读取为 UTF-8 纯文本' };
    }
  }
  if (!imageExtensions.has(ext)) return { error: '不支持此格式' };
  if (file.size > 12 * MiB) return { error: '单张图片不能超过 12 MiB' };
  try {
    const size = dimensions(new DataView(await file.arrayBuffer()), ext);
    if (!size) return { error: '图片格式与扩展名不符或文件已损坏' };
    const error = imageError(...size, used);
    if (error || signal.aborted) return { error };
    const source = await createImageBitmap(file);
    const decodedError = imageError(source.width, source.height, used);
    if (decodedError || signal.aborted) {
      source.close();
      return { error: decodedError };
    }
    return { kind: 'image', source };
  } catch {
    return { error: '图片格式与扩展名不符或文件已损坏' };
  }
}
