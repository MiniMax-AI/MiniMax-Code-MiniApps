import { randomUUID } from 'node:crypto';
import { link, open, rename, rm } from 'node:fs/promises';

export async function atomicWrite(path, data, { exclusive = false } = {}) {
  const tmp = path + '.tmp-' + randomUUID();
  const file = await open(tmp, 'wx', 0o600);
  try {
    try { await file.writeFile(data); }
    finally { await file.close(); }
    if (exclusive) await link(tmp, path);
    else await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true }).catch(() => {});
  }
}
