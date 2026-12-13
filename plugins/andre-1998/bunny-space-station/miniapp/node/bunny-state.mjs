// @ts-check

import path from 'node:path';
import { appendJsonl, readJsonl, dayKey } from './store.mjs';
import { assertInsideRealpath } from './paths.mjs';

/**
 * Bunny 状态快照（70_状态）。
 * 为什么需要：面板要点亮「需要你」，但不能直读 bunny.sqlite。
 * Bunny 主动推一份摘要（任务状态、账本条目、待人拍板项）进来 —— 这是不越界拿到账本的正路。
 * 只能追加：最新一行就是当前状态，历史快照留着可回看，改不了删不了。
 */

const STATE_DIR = '70_状态';
const STATE_FILE = '状态.jsonl';
const SNAPSHOT_ID_RE = /^S-(\d{8})-(\d{4})$/;
export const NEEDS_KINDS = ['open_question', 'context_gap', 'decision', 'blocker'];
export const LEDGER_KINDS = ['correction', 'constraint', 'open_question', 'context_gap'];
const MAX_TASKS = 200;
const MAX_LEDGER = 200;
const MAX_NEEDS = 50;

export function stateFile(factRoot) {
  return path.join(factRoot, STATE_DIR, STATE_FILE);
}

function clampList(value, max) {
  return Array.isArray(value) ? value.slice(0, max) : [];
}

function pickKind(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

export async function pushStateSnapshot(factRoot, payload) {
  const file = stateFile(factRoot);
  await assertInsideRealpath(factRoot, file);
  const existing = await readJsonl(file);
  let max = 0;
  for (const row of existing.rows) {
    const match = row && typeof row.id === 'string' ? SNAPSHOT_ID_RE.exec(row.id) : null;
    if (match) max = Math.max(max, Number(match[2]) || 0);
  }
  const now = new Date().toISOString();
  const row = {
    v: 1,
    type: 'snapshot',
    id: 'S-' + dayKey(now) + '-' + String(max + 1).padStart(4, '0'),
    at: now,
    by: 'bunny',
    space_id: payload.space_id ? String(payload.space_id).trim() : null,
    tasks: clampList(payload.tasks, MAX_TASKS).map((task) => ({
      task_id: task && task.task_id ? String(task.task_id) : null,
      title: task && task.title ? String(task.title) : null,
      state: task && task.state ? String(task.state) : null,
    })),
    ledger: clampList(payload.ledger, MAX_LEDGER).map((entry) => ({
      kind: pickKind(entry && entry.kind, LEDGER_KINDS, 'constraint'),
      text: entry && entry.text ? String(entry.text) : '',
    })),
    needs_user: clampList(payload.needs_user, MAX_NEEDS).map((item) => ({
      kind: pickKind(item && item.kind, NEEDS_KINDS, 'open_question'),
      text: item && item.text ? String(item.text) : '',
      space_id: item && item.space_id ? String(item.space_id) : null,
    })),
    note: payload.note ? String(payload.note).trim() : null,
  };
  await appendJsonl(file, row);
  return row;
}

export async function latestStateSnapshot(factRoot) {
  const read = await readJsonl(stateFile(factRoot));
  for (let i = read.rows.length - 1; i >= 0; i -= 1) {
    const row = read.rows[i];
    if (row && row.type === 'snapshot') return row;
  }
  return null;
}

export async function stateSnapshotPayload(factRoot) {
  const row = await latestStateSnapshot(factRoot);
  if (!row) return { present: false, snapshot: null };
  return {
    present: true,
    snapshot: {
      id: row.id,
      at: row.at,
      space_id: row.space_id || null,
      task_count: Array.isArray(row.tasks) ? row.tasks.length : 0,
      ledger_count: Array.isArray(row.ledger) ? row.ledger.length : 0,
      needs_user: Array.isArray(row.needs_user) ? row.needs_user : [],
      note: row.note || null,
    },
  };
}
