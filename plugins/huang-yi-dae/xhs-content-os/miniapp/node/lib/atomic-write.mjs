import { randomUUID } from 'node:crypto';
import { chmod, mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

// 默认保持既有原子替换行为；草稿等需要断电保护的写入显式传 { sync: true }。
export async function writeTextAtomic(filePath, content, { sync = false } = {}) {
  await mkdir(dirname(filePath), { recursive: true });
  let originalMode;
  try {
    originalMode = (await stat(filePath)).mode & 0o777;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const tempPath = join(dirname(filePath), `.tmp-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`);
  const options = typeof content === 'string' ? { encoding: 'utf8', flag: 'wx' } : { flag: 'wx' };
  await writeFile(tempPath, content, options);
  try {
    if (sync) {
      const handle = await open(tempPath, 'r+');
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
    if (originalMode !== undefined) await chmod(tempPath, originalMode);
    await rename(tempPath, filePath);
  } catch (error) {
    await unlink(tempPath).catch(() => undefined);
    throw error;
  }
}

export async function readJsonFile(filePath, fallback = null) {
  try {
    const text = await readFile(filePath, 'utf8');
    return JSON.parse(text);
  } catch (error) {
    if (error && error.code === 'ENOENT') return fallback;
    throw error;
  }
}
