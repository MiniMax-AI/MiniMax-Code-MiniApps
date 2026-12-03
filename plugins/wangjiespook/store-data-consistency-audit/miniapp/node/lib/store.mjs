import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export function createStore(dataDir) {
  const file = join(dataDir, 'session.json');
  const broken = join(dataDir, 'session.corrupt.json');
  let cache = null;

  async function ensureDir() {
    await mkdir(dataDir, { recursive: true });
  }

  async function load() {
    if (cache) return cache;
    try {
      const raw = await readFile(file, 'utf8');
      cache = JSON.parse(raw);
      return cache;
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        cache = { tables: {}, mapping: {}, decisions: {}, findings: [], summary: null, updatedAt: null };
        return cache;
      }
      try {
        await rename(file, broken);
      } catch (renameError) {
        void renameError;
      }
      cache = { tables: {}, mapping: {}, decisions: {}, findings: [], summary: null, updatedAt: null, readError: '上次会话文件解析失败，已保留为 session.corrupt.json，本次以空数据开始' };
      return cache;
    }
  }

  async function save(session) {
    await ensureDir();
    cache = session;
    const temp = file + '.tmp';
    await writeFile(temp, JSON.stringify(session, null, 2), 'utf8');
    await rename(temp, file);
    return cache;
  }

  async function reset() {
    cache = { tables: {}, mapping: {}, decisions: {}, findings: [], summary: null, updatedAt: null };
    await save(cache);
    return cache;
  }

  return { load, save, reset };
}
