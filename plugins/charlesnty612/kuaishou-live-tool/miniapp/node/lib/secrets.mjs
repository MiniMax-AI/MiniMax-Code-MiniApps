// 登录态存储：按账号分文件，权限尽量收紧（0600）。
//
// 说明一个必须如实告知用户的事实：本机没有操作系统的密钥保护能力（等同于桌面端
// 的 DPAPI），所以登录态只能以明文存于本机的数据目录，靠文件权限隔离。界面里
// 必须把这一点讲清楚，不能让用户误以为"和桌面软件一样加密"。
//
// 另一个刻意的取舍：**导出/日志/统计永远不读这里**。cookie 值只在发起请求时
// 从内存取出，不进入任何可导出的文件。
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { logFileKey } from './logs.mjs';

export class SecretStore {
  constructor({ dir } = {}) {
    if (!dir) throw new Error('SecretStore 需要 dir');
    this.dir = path.resolve(dir);
    this.queues = new Map(); // accountId -> 串行 Promise 链
  }

  fileFor(accountId) {
    return path.join(this.dir, logFileKey(accountId) + '.json');
  }

  // 同一账号的写操作严格串行：不同账号互不阻塞。任一失败不影响后续排队任务。
  #enqueue(accountId, fn) {
    const key = String(accountId);
    const prev = this.queues.get(key) || Promise.resolve();
    const next = prev.then(fn, fn);
    this.queues.set(key, next.then(() => {}, () => {}));
    return next;
  }

  save(accountId, cookies) {
    return this.#enqueue(accountId, async () => {
      await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
      const file = this.fileFor(accountId);
      // 唯一临时文件：带 pid + uuid，杜绝并发写互相覆盖/竞争 rename。
      const tmp = file + '.' + process.pid + '.' + randomUUID() + '.tmp';
      const body = JSON.stringify({ accountId, savedAt: Date.now(), cookies: Array.isArray(cookies) ? cookies : [] }, null, 2);
      try {
        await fs.writeFile(tmp, body, { encoding: 'utf8', mode: 0o600 });
        await fs.rename(tmp, file);
      } catch (e) {
        await fs.rm(tmp, { force: true }).catch(() => {}); // 失败不留半成品临时文件
        throw e;
      }
      try { await fs.chmod(file, 0o600); } catch { /* Windows 上 chmod 语义有限，忽略 */ }
      return file;
    });
  }

  async load(accountId) {
    try {
      const raw = await fs.readFile(this.fileFor(accountId), 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed?.cookies) ? parsed.cookies : null;
    } catch (e) {
      if (e && e.code === 'ENOENT') return null;
      return null; // 损坏按"没有登录态"处理，让用户重新扫码，而不是拿半截 cookie 去请求
    }
  }

  async has(accountId) {
    try { await fs.access(this.fileFor(accountId)); return true; } catch { return false; }
  }

  remove(accountId) {
    return this.#enqueue(accountId, async () => {
      try { await fs.rm(this.fileFor(accountId), { force: true }); } catch { /* 已不存在视为删除成功 */ }
    });
  }
}
