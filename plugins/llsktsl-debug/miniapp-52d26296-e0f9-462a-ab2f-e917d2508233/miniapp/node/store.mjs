// 快照持久化：写入 dataDir，原子替换，避免被强制结束时留下半个文件。

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const FILE_NAME = 'briefing-state.json';

/**
 * @param {string} dataDir
 * @returns {Promise<any | null>}
 */
export async function loadState(dataDir) {
  try {
    const raw = await readFile(join(dataDir, FILE_NAME), 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * @param {string} dataDir
 * @param {any} state
 * @returns {Promise<void>}
 */
export async function saveState(dataDir, state) {
  await mkdir(dataDir, { recursive: true });
  const target = join(dataDir, FILE_NAME);
  const temporary = target + '.tmp';
  await writeFile(temporary, JSON.stringify(state), 'utf8');
  await rename(temporary, target);
}
