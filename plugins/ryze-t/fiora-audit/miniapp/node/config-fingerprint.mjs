import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, stat } from 'node:fs/promises';
import { join } from 'node:path';

// Fixed root-level inputs only. Do not discover credential files or store file contents.
const names = ['.gitmodules', 'Cargo.lock', 'Cargo.toml', 'Dockerfile', 'Gemfile', 'Gemfile.lock',
  'compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml', 'go.mod', 'go.sum',
  'package-lock.json', 'package.json', 'pnpm-lock.yaml', 'pom.xml', 'project.clj', 'pyproject.toml',
  'requirements.txt', 'tsconfig.json', 'yarn.lock'];
const maxBytes = 1024n * 1024n;
const sameSnapshot = (a, b) => a.dev === b.dev && a.ino === b.ino &&
  a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

export async function fingerprintRootConfig(root) {
  const entries = [];
  const snapshot = (complete) => ({ version: 1, complete, sha256: createHash('sha256').update(JSON.stringify(entries)).digest('hex') });
  const directory = await stat(root, { bigint: true }).catch(() => null);
  if (!directory?.isDirectory()) return snapshot(false);
  let complete = true;
  for (const name of names) {
    let handle;
    try {
      const path = join(root, name);
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const info = await handle.stat({ bigint: true });
      if (!info.isFile() || info.size > maxBytes) { complete = false; continue; }
      const buffer = Buffer.alloc(Number(info.size) + 1);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
        if (!bytesRead) break;
        size += bytesRead;
      }
      const after = await handle.stat({ bigint: true });
      const named = await lstat(path, { bigint: true });
      if (BigInt(size) !== info.size || !sameSnapshot(info, after) || !named.isFile() || !sameSnapshot(after, named)) {
        complete = false;
        continue;
      }
      entries.push([name, createHash('sha256').update(buffer.subarray(0, size)).digest('hex')]);
    } catch (error) {
      if (error.code !== 'ENOENT' || handle) complete = false;
    } finally { await handle?.close().catch(() => {}); }
  }
  const after = await stat(root, { bigint: true }).catch(() => null);
  return snapshot(complete && after?.isDirectory() === true && sameSnapshot(directory, after));
}
