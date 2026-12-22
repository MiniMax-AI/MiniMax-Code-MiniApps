// @ts-check
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const STORE_FILE = 'planner.json';

export const PRIORITIES = Object.freeze(['high', 'medium', 'low']);
export const MAX_TITLE = 120;
export const MAX_NOTE = 500;

/** @param {string} value */
export function isIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parts = value.split('-').map(Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

/**
 * Durable task store backed by one JSON file inside the Host-owned dataDir.
 * Every mutation is committed with an atomic temp-file + rename write.
 * @param {string} dataDir
 * @param {{ warn?: Function, error?: Function, info?: Function }} [logger]
 */
export function createStore(dataDir, logger) {
  const file = join(dataDir, STORE_FILE);
  /** @type {any[]} */
  let tasks = [];
  /** @type {Promise<void>} */
  let writeChain = Promise.resolve();

  async function init() {
    await mkdir(dataDir, { recursive: true });
    let raw = '';
    try {
      raw = await readFile(file, 'utf8');
    } catch (error) {
      if (error && error.code === 'ENOENT') return;
      logger && logger.error('planner.store.read_failed');
      return;
    }
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      const backup = file + '.corrupt-' + Date.now();
      try {
        await rename(file, backup);
        logger && logger.warn('planner.store.corrupt_archived');
      } catch (renameError) {
        logger && logger.error('planner.store.archive_failed');
      }
      return;
    }
    tasks = normalize(parsed);
  }

  function normalize(parsed) {
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.tasks)) return [];
    const result = [];
    for (const item of parsed.tasks) {
      const task = sanitize(item);
      if (task) result.push(task);
    }
    return result;
  }

  function sanitize(item) {
    if (!item || typeof item !== 'object') return null;
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    const date = typeof item.date === 'string' ? item.date : '';
    if (!title || title.length > MAX_TITLE || !isIsoDate(date)) return null;
    if (!PRIORITIES.includes(item.priority)) return null;
    const now = new Date().toISOString();
    return {
      id: typeof item.id === 'string' && item.id ? item.id : randomUUID(),
      title: title,
      date: date,
      priority: item.priority,
      note: typeof item.note === 'string' ? item.note.slice(0, MAX_NOTE) : '',
      done: item.done === true,
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : now,
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : now,
      completedAt: typeof item.completedAt === 'string' ? item.completedAt : null
    };
  }

  function persist() {
    const payload = JSON.stringify({ version: 1, tasks: tasks }, null, 2);
    writeChain = writeChain
      .catch(() => undefined)
      .then(async () => {
        const temp = file + '.tmp';
        await writeFile(temp, payload, 'utf8');
        await rename(temp, file);
      });
    return writeChain;
  }

  return {
    init: init,
    list: () => tasks.slice(),
    async create(input) {
      const now = new Date().toISOString();
      const task = {
        id: randomUUID(),
        title: input.title,
        date: input.date,
        priority: input.priority,
        note: input.note || '',
        done: false,
        createdAt: now,
        updatedAt: now,
        completedAt: null
      };
      tasks.push(task);
      await persist();
      return task;
    },
    async update(id, patch) {
      const index = tasks.findIndex((task) => task.id === id);
      if (index === -1) return null;
      const current = tasks[index];
      const now = new Date().toISOString();
      const next = Object.assign({}, current, patch, {
        id: current.id,
        createdAt: current.createdAt,
        updatedAt: now
      });
      if (Object.prototype.hasOwnProperty.call(patch, 'done')) {
        next.completedAt = patch.done ? now : null;
      }
      tasks[index] = next;
      await persist();
      return next;
    },
    async remove(id) {
      const index = tasks.findIndex((task) => task.id === id);
      if (index === -1) return null;
      const removed = tasks.splice(index, 1)[0];
      await persist();
      return removed;
    }
  };
}