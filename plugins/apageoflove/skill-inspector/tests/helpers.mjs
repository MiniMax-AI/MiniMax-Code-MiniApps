// Shared helpers for the test suite: fixture paths, a free port, a ZIP writer and a running entry.

import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

export const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const fixturesRoot = path.join(packageRoot, 'tests', 'fixtures');
export const nodeRoot = path.join(packageRoot, 'miniapp', 'node');

const createdDirs = [];

/** @param {string} name */
export function fixture(name) {
  return path.join(fixturesRoot, name);
}

export function tempDir(prefix) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

// Called from an `after` hook in every test file, so a run leaves nothing behind in the temp dir.
export function cleanupTempDirs() {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop();
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // A directory another test already removed, or one the platform still holds; nothing to do.
    }
  }
}

export async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

export function fakeContext(dataDir, port, pluginRoot = packageRoot) {
  return {
    pluginId: 'skill-inspector',
    pluginRoot,
    dataDir,
    listen: { host: '127.0.0.1', port },
    signal: new AbortController().signal,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
}

export async function request(base, route, options = {}) {
  const response = await fetch(`${base}${route}`, {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  let payload = null;
  const text = await response.text();
  try {
    payload = JSON.parse(text);
  } catch {
    payload = null;
  }
  return { status: response.status, payload, text };
}

const LOCAL_FILE_HEADER = 0x04034b50;
const CENTRAL_DIR_ENTRY = 0x02014b50;
const END_OF_CENTRAL_DIR = 0x06054b50;
const UNIX_VERSION_MADE_BY = 0x031e;

/**
 * A minimal ZIP writer, so the reader can be tested against archives that are deliberately broken.
 *
 * @param {{ name: string, data?: Buffer, method?: number, flags?: number, versionMadeBy?: number,
 *           externalAttributes?: number, uncompressedSize?: number, compressedSize?: number,
 *           crc?: number, localExtra?: Buffer }[]} entries
 * @returns {Buffer}
 */
export function buildZip(entries) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = entry.data ?? Buffer.alloc(0);
    const method = entry.method ?? 0;
    const compressed = method === 8 ? deflateRawSync(data) : data;
    const crc = entry.crc ?? crc32(data);
    const compressedSize = entry.compressedSize ?? compressed.length;
    const uncompressedSize = entry.uncompressedSize ?? data.length;
    const localExtra = entry.localExtra ?? Buffer.alloc(0);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(LOCAL_FILE_HEADER, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(entry.flags ?? 0, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0x21, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressedSize, 18);
    localHeader.writeUInt32LE(uncompressedSize, 22);
    localHeader.writeUInt16LE(name.length, 26);
    localHeader.writeUInt16LE(localExtra.length, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(CENTRAL_DIR_ENTRY, 0);
    centralHeader.writeUInt16LE(entry.versionMadeBy ?? UNIX_VERSION_MADE_BY, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(entry.flags ?? 0, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x21, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressedSize, 20);
    centralHeader.writeUInt32LE(uncompressedSize, 24);
    centralHeader.writeUInt16LE(name.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(entry.externalAttributes ?? 0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    local.push(localHeader, name, localExtra, compressed);
    central.push(centralHeader, name);
    offset += localHeader.length + name.length + localExtra.length + compressed.length;
  }

  const localBuffer = Buffer.concat(local);
  const centralBuffer = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_OF_CENTRAL_DIR, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(localBuffer.length, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([localBuffer, centralBuffer, end]);
}

/** The external attributes of a Unix symlink entry. */
export const SYMLINK_ATTRIBUTES = (0xa1ff << 16) >>> 0;
