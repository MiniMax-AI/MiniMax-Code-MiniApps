/**
 * 原子读写 + 跨进程互斥锁。
 *
 * 面板、MCP、守护进程会同时碰同一批文件，所以：
 *   - 写文件一律「同目录临时文件 + rename」，被强杀也不会留半截；
 *   - 需要「读-改-写」的路径一律包在 withLock() 里。
 *
 * 锁只保护「读-改-写」，最长的一次是自动刷卡（执行器 60 秒超时）。所以：
 *   - 持有者已经死了 ⇒ 立刻接管；
 *   - 持有者还活着 ⇒ 最多等 LOCK_WAIT_MS，拿不到就抛 LOCK_BUSY（宁可失败也不并发写坏状态）；
 *   - 持有者活着但超过 LOCK_STALE_MS ⇒ 判死接管，防止一个卡死的进程永远占着锁；
 *   - 锁文件读不出来（可能正被创建，先建后写）⇒ 2 秒内不算陈旧。
 * 等待用异步 sleep，不阻塞事件循环：面板在等锁时仍然响应别的请求。
 */
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';

export const LOCK_WAIT_MS = 8000;
export const LOCK_STALE_MS = 5 * 60_000;
const LOCK_CREATE_GRACE_MS = 2000;

export function readJson(path, fallback) {
  if (!existsSync(path)) return { ok: true, value: fallback, missing: true };
  try {
    const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
    return { ok: true, value: JSON.parse(text), missing: false };
  } catch (error) {
    return { ok: false, error: `${path} 读取失败：${error.message}`, value: fallback };
  }
}

export function writeJsonAtomic(path, value) {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${randomBytes(6).toString('hex')}.tmp`);
  try {
    writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    // rename 换掉原文件会丢掉权限位：先记下原来的模式，写完再补到临时文件上。
    // 新建的状态文件一律 600，别让同机其他账号读到。
    let mode = 0o600;
    try {
      mode = statSync(path).mode & 0o777;
    } catch {
      /* 文件还不存在：保持 600 */
    }
    chmodSync(tmp, mode);
    renameSync(tmp, path);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      /* 临时文件清理失败不影响主流程 */
    }
    throw error;
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isStaleLock(lockPath, staleMs) {
  try {
    const held = JSON.parse(readFileSync(lockPath, 'utf8'));
    const age = Date.now() - Number(held.ts || 0);
    return !isPidAlive(Number(held.pid)) || age > staleMs;
  } catch {
    try {
      return Date.now() - statSync(lockPath).mtimeMs > LOCK_CREATE_GRACE_MS;
    } catch {
      return true;
    }
  }
}

export async function withLock(lockPath, fn, { timeoutMs = LOCK_WAIT_MS, staleMs = LOCK_STALE_MS } = {}) {
  mkdirSync(dirname(lockPath), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  let fd = null;
  while (fd === null) {
    try {
      fd = openSync(lockPath, 'wx');
      writeSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now() }));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (isStaleLock(lockPath, staleMs)) {
        try {
          unlinkSync(lockPath);
        } catch {
          /* 别人已经删了 */
        }
        continue;
      }
      if (Date.now() >= deadline) {
        const busy = new Error('LOCK_BUSY：另一个进程正在处理同一份状态');
        busy.code = 'LOCK_BUSY';
        throw busy;
      }
      await sleep(40);
    }
  }
  try {
    return await fn();
  } finally {
    try {
      closeSync(fd);
    } catch {
      /* ignore */
    }
    try {
      // 只删自己还持有的那把锁：被判定陈旧并被别人接管之后，不能再把别人的锁删掉。
      const held = JSON.parse(readFileSync(lockPath, 'utf8'));
      if (Number(held.pid) === process.pid) unlinkSync(lockPath);
    } catch {
      /* 已被别人接管或删掉 */
    }
  }
}
