// @ts-check

/**
 * 决策台账的持久化层。
 *
 * 三条硬约束，都是为了防止「数据被静默清空」：
 * 1. 读到的文件损坏时，绝不用空台账覆盖它 —— 先尝试从备份恢复，仍失败就报错并拒绝写入。
 * 2. 每次覆盖之前，先把当前文件留一份备份（decisions.backup.json）。
 * 3. 所有「读—改—写」在同一条队列里串行执行，避免两次并发写互相覆盖。
 *
 * 删除不真删：条目移进 trash，可恢复。
 */

import { readFile, writeFile, rename, mkdir, copyFile } from 'node:fs/promises';
import { join } from 'node:path';

const FILE_NAME = 'decisions.json';
const BACKUP_NAME = 'decisions.backup.json';

function emptyStore() {
  return { version: 1, decisions: [], trash: [] };
}

function normalize(parsed) {
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.decisions)) {
    throw new Error('bad_store_shape');
  }
  return {
    version: 1,
    decisions: parsed.decisions,
    trash: Array.isArray(parsed.trash) ? parsed.trash : [],
  };
}

/**
 * @param {string} dataDir Host 提供的数据目录
 */
export function createStore(dataDir) {
  const file = join(dataDir, FILE_NAME);
  const backup = join(dataDir, BACKUP_NAME);
  let queue = Promise.resolve();

  const readBackup = async () => {
    try {
      return normalize(JSON.parse(await readFile(backup, 'utf8')));
    } catch {
      return null;
    }
  };

  const load = async () => {
    let raw;
    try {
      raw = await readFile(file, 'utf8');
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        // 文件不见了（被外部删除或数据目录被重置）：能从备份救回来就救
        const restored = await readBackup();
        return restored || emptyStore();
      }
      throw error;
    }
    try {
      return normalize(JSON.parse(raw));
    } catch {
      const restored = await readBackup();
      if (restored) return restored;
      const error = new Error('store_unreadable');
      error.code = 'STORE_UNREADABLE';
      throw error;
    }
  };

  const persist = async (store) => {
    await mkdir(dataDir, { recursive: true });
    const tmp = `${file}.tmp`;
    await writeFile(tmp, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
    await rename(tmp, file);
    // 备份 = 最后一次已提交的状态。主文件若被外部损坏，可从它完整恢复。
    try {
      await copyFile(file, backup);
    } catch {
      /* 备份失败不阻断主流程 */
    }
  };

  /** 串行化的读—改—写。fn 可以就地修改 store。 */
  const mutate = (fn) => {
    const run = queue.then(async () => {
      const store = await load();
      const result = await fn(store);
      await persist(store);
      return result;
    });
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  return {
    async list() {
      const store = await load();
      return { decisions: store.decisions, trash: store.trash };
    },

    create(decision) {
      return mutate((store) => {
        store.decisions.push(decision);
        return decision;
      });
    },

    update(id, patch) {
      return mutate((store) => {
        const index = store.decisions.findIndex((d) => d.id === id);
        if (index === -1) return null;
        const next = { ...store.decisions[index], ...patch, updatedAt: patch.updatedAt || store.decisions[index].updatedAt };
        store.decisions[index] = next;
        return next;
      });
    },

    /** 移进回收站，不真删。 */
    remove(id) {
      return mutate((store) => {
        const index = store.decisions.findIndex((d) => d.id === id);
        if (index === -1) return null;
        const [removed] = store.decisions.splice(index, 1);
        store.trash.unshift({ ...removed, deletedAt: new Date().toISOString() });
        return removed;
      });
    },

    restore(id) {
      return mutate((store) => {
        const index = store.trash.findIndex((d) => d.id === id);
        if (index === -1) return null;
        const [item] = store.trash.splice(index, 1);
        const { deletedAt, ...decision } = item;
        store.decisions.push(decision);
        return decision;
      });
    },

    purgeTrash() {
      return mutate((store) => {
        const count = store.trash.length;
        store.trash = [];
        return count;
      });
    },

    /** 给自测用：直接暴露底层读写路径。 */
    _internals: { file, backup, load, persist, emptyStore },
  };
}
