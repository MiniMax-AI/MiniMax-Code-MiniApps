// @ts-check

/**
 * 原子写盘 —— **本插件唯一的落盘实现**。
 *
 * 做法（临时文件 + 独占创建 + fsync + rename）：
 *  1. 临时文件名带随机后缀 ⇒ 并发写不互相踩
 *  2. open(tmp, 'wx') 独占创建 ⇒ 绝不覆盖别人的临时文件
 *  3. handle.sync() 真正 fsync 到盘
 *  4. rename(tmp, target) 同卷内原子发布 ⇒ 读者要么看到旧的，要么看到完整新的
 *
 * ⚠️ 为什么不直接 writeFile：写一半崩了会留下**半截 JSON**，
 *   而 load() 里 JSON.parse 的异常被 catch 静默吞掉 ⇒
 *   悬浮球位置 / 固定的目标会话 id 就无声丢了（球回到左上角，用户以为插件坏了）。
 *
 * @module miniapp/node/atomic-json
 */

import { open, rename, mkdir, rm } from 'node:fs/promises';
import { dirname, basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';

/**
 * 把一个值原子地写成 JSON 文件。
 *
 * @param {string} file 目标文件绝对路径
 * @param {unknown} value 要序列化的值
 * @returns {Promise<void>}
 */
export async function writeJsonAtomic(file, value) {
  const body = JSON.stringify(value, null, 2);
  await mkdir(dirname(file), { recursive: true });
  const tmp = join(dirname(file), `.${basename(file)}.${randomUUID()}.tmp`);
  /** @type {import('node:fs/promises').FileHandle | null} */
  let handle = null;
  try {
    handle = await open(tmp, 'wx', 0o600);
    await handle.writeFile(body, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(tmp, file);
  } catch (error) {
    if (handle) {
      try {
        await handle.close();
      } catch {
        /* 关不掉就算了，别把原始错误盖掉 */
      }
    }
    try {
      await rm(tmp, { force: true });
    } catch {
      /* 临时文件清不掉也不该掩盖原始错误 */
    }
    throw error;
  }
}

/**
 * 串行写队列 —— 同一份文件上的多次写排成一条链。
 *
 * ⚠️ 链上不吞异常：某次写失败不该让后面的写全部卡死，
 *   但失败照样要抛给调用方（不能静默）。
 *
 * @returns {(task: () => Promise<any>) => Promise<any>}
 */
export function createWriteQueue() {
  /** @type {Promise<any>} */
  let tail = Promise.resolve();
  return function run(task) {
    const next = tail.then(task);
    tail = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  };
}
