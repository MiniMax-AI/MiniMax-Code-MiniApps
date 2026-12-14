// 工作台持久化：批注、检查清单与打磨记录全部落在 Host 注入的 dataDir。
// 写入采用「临时文件 + rename」的原子方式，避免被强制回收时留下半截文件。

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const EMPTY = { version: 1, notes: {}, checklist: {}, polish: [], updatedAt: null, notice: null };

function blank() {
  return { version: 1, notes: {}, checklist: {}, polish: [], updatedAt: null, notice: null };
}

function normalize(raw) {
  const base = blank();
  if (!raw || typeof raw !== 'object') return base;
  if (raw.notes && typeof raw.notes === 'object') base.notes = raw.notes;
  if (raw.checklist && typeof raw.checklist === 'object') base.checklist = raw.checklist;
  if (Array.isArray(raw.polish)) base.polish = raw.polish;
  if (typeof raw.notice === 'string') base.notice = raw.notice;
  return base;
}

export function createStore(dataDir) {
  const file = join(dataDir, 'workspace.json');
  let state = blank();
  let queue = Promise.resolve();

  async function load() {
    await mkdir(dataDir, { recursive: true });
    let rawText;
    try {
      rawText = await readFile(file, 'utf8');
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        state = blank();
        await persist();
        return state;
      }
      throw error;
    }
    try {
      state = normalize(JSON.parse(rawText));
    } catch {
      // 损坏文件不静默覆盖：先保留原件，再以空状态启动，并把情况如实告诉用户。
      const kept = join(dataDir, 'workspace.corrupt.json');
      try { await rename(file, kept); } catch { /* 保留失败也不阻断启动 */ }
      state = blank();
      state.notice = '上一次保存的工作台文件无法解析，原文件已保留为 workspace.corrupt.json，本次以空白状态启动。';
      await persist();
    }
    return state;
  }

  function persist() {
    queue = queue.then(async () => {
      state.updatedAt = new Date().toISOString();
      const temp = file + '.tmp';
      await writeFile(temp, JSON.stringify(state, null, 2), 'utf8');
      await rename(temp, file);
    }).catch((error) => {
      contextLogger(error);
    });
    return queue;
  }

  function contextLogger(error) {
    // eslint-disable-next-line no-console
    console.warn('workspace.persist.failed', error && error.message);
  }

  function get() {
    return { notes: state.notes, checklist: state.checklist, polish: state.polish, notice: state.notice, updatedAt: state.updatedAt };
  }

  async function setNote(shotId, text) {
    const key = String(shotId || '').slice(0, 64);
    if (!key) throw new Error('shot_id_required');
    const value = String(text ?? '');
    if (value.trim()) state.notes[key] = value;
    else delete state.notes[key];
    await persist();
    return state.notes[key] ?? '';
  }

  async function setChecklist(itemId, done) {
    const key = String(itemId || '').slice(0, 64);
    if (!key) throw new Error('item_id_required');
    state.checklist[key] = { done: Boolean(done), at: new Date().toISOString() };
    await persist();
    return state.checklist[key];
  }

  async function savePolish(record) {
    const index = state.polish.findIndex((item) => item.id === record.id);
    if (index >= 0) state.polish[index] = record;
    else state.polish.unshift(record);
    if (state.polish.length > 40) state.polish = state.polish.slice(0, 40);
    await persist();
    return record;
  }

  async function removePolish(id) {
    state.polish = state.polish.filter((item) => item.id !== id);
    await persist();
  }

  function findPolish(id) {
    return state.polish.find((item) => item.id === id) || null;
  }

  return { load, get, setNote, setChecklist, savePolish, removePolish, findPolish };
}