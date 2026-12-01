'use strict';

import { readFile, writeFile, mkdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Durable store under the Host-provided dataDir.
 * Writes are atomic: temp file in the same directory, then rename over the target.
 * A corrupt or unreadable file is preserved (renamed aside) and reported, never silently reset.
 */

const STATE_FILE = 'selection-state.json';

async function ensureDir(dir) {
  await mkdir(dir, { recursive: true });
}

export async function readState(dataDir) {
  const file = join(dataDir, STATE_FILE);
  try {
    const raw = await readFile(file, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      ok: true,
      state: {
        requirements: Array.isArray(parsed.requirements) ? parsed.requirements : [],
        overrides: parsed.overrides && typeof parsed.overrides === 'object' ? parsed.overrides : {},
        refreshedAt: parsed.refreshedAt || null,
        notes: typeof parsed.notes === 'string' ? parsed.notes : '',
      },
      error: null,
    };
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return { ok: true, state: { requirements: [], overrides: {}, refreshedAt: null, notes: '' }, error: null };
    }
    // Corrupt file: keep the original for diagnosis, do not overwrite it silently.
    const salvage = file + '.corrupt-' + Date.now();
    try {
      await rename(file, salvage);
    } catch {
      /* keep going; the caller still gets the parse error below */
    }
    return {
      ok: false,
      state: { requirements: [], overrides: {}, refreshedAt: null, notes: '' },
      error: '状态文件损坏，已保留为 ' + STATE_FILE + '.corrupt-*，请检查后重新录入需求',
      salvage,
    };
  }
}

export async function writeState(dataDir, state) {
  await ensureDir(dataDir);
  const file = join(dataDir, STATE_FILE);
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  const payload = JSON.stringify(state, null, 2);
  await writeFile(tmp, payload, 'utf8');
  await rename(tmp, file);
  return true;
}

export async function clearState(dataDir) {
  const file = join(dataDir, STATE_FILE);
  try {
    await unlink(file);
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error;
  }
  return true;
}
