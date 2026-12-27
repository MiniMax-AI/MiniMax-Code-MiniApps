// Node runtimes differ on whether zstdDecompressSync consumes a single
// frame, concatenated frames, or a partial tail. Locate exactly one frame
// first. Native zstd still verifies and decodes the actual compressed data.
// https://www.rfc-editor.org/rfc/rfc8878.html#section-3.1.1
import { zstdDecompressSync } from "node:zlib";

export const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const dictionaryBytes = [0, 1, 2, 4];
const contentBytes = [0, 2, 4, 8];

function frameEnd(bytes, start) {
  if (bytes.length - start < 5 || !ZSTD_MAGIC.equals(bytes.subarray(start, start + 4)))
    throw new Error("incomplete-session-log");
  const descriptor = bytes[start + 4];
  if (descriptor & 8) throw new Error("invalid-session-frame");
  const single = Boolean(descriptor & 32);
  const size = contentBytes[descriptor >>> 6] || (single ? 1 : 0);
  let pos = start + 5 + (single ? 0 : 1) + dictionaryBytes[descriptor & 3] + size;
  while (pos + 3 <= bytes.length) {
    const block = bytes[pos] | (bytes[pos + 1] << 8) | (bytes[pos + 2] << 16);
    const kind = (block >>> 1) & 3;
    if (kind === 3) throw new Error("invalid-session-frame");
    pos += 3 + (kind === 1 ? 1 : block >>> 3); // RLE stores just the repeated byte.
    if (block & 1) {
      if (descriptor & 4) pos += 4;
      if (pos <= bytes.length) return pos;
      break;
    }
  }
  throw new Error("incomplete-session-log");
}

export function decodeSessionFrame(bytes, start, remaining) {
  const end = frameEnd(bytes, start);
  try {
    const { buffer, engine } = zstdDecompressSync(bytes.subarray(start, end), {
      info: true, maxOutputLength: Math.max(1, remaining),
    });
    if (buffer.length > remaining) throw new Error("session-log-too-large");
    if (engine.bytesWritten !== end - start) throw new Error("invalid-session-frame");
    return { buffer, end };
  } catch (error) {
    if (error?.code === "ERR_BUFFER_TOO_LARGE") throw new Error("session-log-too-large");
    throw error;
  }
}
