// @ts-check

import path from 'node:path';
import fs from 'node:fs/promises';
import { appendJsonl, readJsonl, nextSeq, monthKey, dayKey,
  normalizeLevel, normalizeReviewResult, isBlank, ValidationError, FACT_ID_RE, ACTION_ID_RE }
  from './store.mjs';
import { factRootPaths } from './paths.mjs';

export const MAX_ACTIONS_PER_REVIEW = 3;

function factFile(factRoot, date) {
  return path.join(factRootPaths(factRoot).factsDir, 'F-' + monthKey(date) + '.jsonl');
}

function actionFile(factRoot, date) {
  return path.join(factRootPaths(factRoot).actionsDir, 'A-' + monthKey(date) + '.jsonl');
}

function reviewFile(factRoot, weekKey) {
  return path.join(factRootPaths(factRoot).reviewsDir, 'R-' + weekKey + '.jsonl');
}

export function isoWeekRangeOf(weekKey) {
  const match = /^(\d{4})-W(\d{2})$/.exec(String(weekKey));
  if (!match) throw new ValidationError('WEEK_INVALID', '周次格式必须是 YYYY-Www');
  const year = Number(match[1]);
  const week = Number(match[2]);
  const jan4 = new Date(year, 0, 4);
  const dow = jan4.getDay() || 7;
  const firstMonday = new Date(year, 0, 4 - (dow - 1));
  const monday = new Date(firstMonday.getFullYear(), firstMonday.getMonth(),
    firstMonday.getDate() + (week - 1) * 7);
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
  const fmt = (x) => [x.getFullYear(), String(x.getMonth() + 1).padStart(2, '0'),
    String(x.getDate()).padStart(2, '0')].join('-');
  return { from: fmt(monday), to: fmt(sunday) };
}

export async function listAllFacts(factRoot) {
  const dir = factRootPaths(factRoot).factsDir;
  let names = [];
  try {
    names = await fs.readdir(dir);
  } catch {
    names = [];
  }
  const rows = [];
  const warnings = [];
  for (const name of names.sort()) {
    if (!name.startsWith('F-') || !name.endsWith('.jsonl')) continue;
    const result = await readJsonl(path.join(dir, name));
    rows.push(...result.rows);
    warnings.push(...result.warnings);
    if (result.corrupt) {
      warnings.push({ code: 'corrupt_fact_file', file: name, at: result.corruptAt });
    }
  }
  return { rows, warnings };
}

export async function listAllActions(factRoot) {
  const dir = factRootPaths(factRoot).actionsDir;
  let names = [];
  try {
    names = await fs.readdir(dir);
  } catch {
    names = [];
  }
  const rows = [];
  for (const name of names.sort()) {
    if (!name.startsWith('A-') || !name.endsWith('.jsonl')) continue;
    const result = await readJsonl(path.join(dir, name));
    rows.push(...result.rows);
  }
  return rows;
}

export async function listAllReviews(factRoot) {
  const dir = factRootPaths(factRoot).reviewsDir;
  let names = [];
  try {
    names = await fs.readdir(dir);
  } catch {
    names = [];
  }
  const rows = [];
  for (const name of names.sort()) {
    if (!name.startsWith('R-') || !name.endsWith('.jsonl')) continue;
    const result = await readJsonl(path.join(dir, name));
    rows.push(...result.rows);
  }
  return rows;
}

export async function listReview(factRoot, weekKey) {
  const result = await readJsonl(reviewFile(factRoot, weekKey));
  return result.rows[result.rows.length - 1] || null;
}

/** 有效事实：未被冲正的行。冲正行本身不算事实。 */
export function effectiveFacts(rows) {
  const voided = new Set(rows.filter((r) => r && r.void && r.void_of).map((r) => r.void_of));
  return rows.filter((r) => r && r.id && !r.void && !voided.has(r.id) && typeof r.result === 'string');
}

/** 有效行动项：行动行去掉冲正，并合入复查行（复查行单独带 action_id）。 */
export function effectiveActions(rows) {
  const reviews = new Map();
  for (const row of rows) {
    if (row && row.action_id) reviews.set(row.action_id, row);
  }
  const voided = new Set(rows.filter((r) => r && r.void && r.void_of).map((r) => r.void_of));
  return rows
    .filter((r) => r && r.id && typeof r.text === 'string' && !voided.has(r.id))
    .map((r) => {
      const review = reviews.get(r.id);
      if (!review) {
        return { ...r, status: r.status || 'open', review_result: null, reviewed_at: null };
      }
      return {
        ...r,
        status: 'done',
        review_result: review.review_result,
        reviewed_at: review.reviewed_at,
        note: review.note || null,
      };
    });
}

/**
 * 事实行新增的 8 个字段：船舱归属、宿主会话溯源、产物、来源、草稿回填。
 * 旧事实行没有这些字段，读侧一律按 null 处理，不报错。
 */
function normalizeArtifacts(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const kind = item.kind === 'delivery' ? 'delivery' : 'process';
    const pathText = typeof item.path === 'string' ? item.path.trim() : '';
    if (!pathText) continue;
    out.push({ kind, path: pathText, note: item.note ? String(item.note) : null });
  }
  return out;
}

function normalizeSource(input) {
  if (!input || typeof input !== 'object') return null;
  const kind = ['web', 'db', 'file', 'person', 'host'].includes(input.kind) ? input.kind : null;
  if (!kind) return null;
  return {
    kind,
    locator: input.locator ? String(input.locator) : null,
    retrieved_at: input.retrieved_at ? String(input.retrieved_at) : null,
    note: input.note ? String(input.note) : null,
  };
}

export async function appendFact(factRoot, input) {
  if (isBlank(input.result)) {
    throw new ValidationError('RESULT_REQUIRED', '结果不能为空');
  }
  if (isBlank(input.method)) {
    throw new ValidationError('METHOD_REQUIRED', '方法不能为空');
  }
  const date = String(input.date || new Date().toISOString().slice(0, 10));
  const file = factFile(factRoot, date);
  const existing = await readJsonl(file);
  if (existing.corrupt) {
    throw new ValidationError('FACT_FILE_CORRUPT', '事实文件存在中间损坏行，请先处理');
  }
  const seq = nextSeq(existing.rows, FACT_ID_RE);
  const row = {
    v: 1,
    id: 'F-' + dayKey(date) + '-' + String(seq).padStart(4, '0'),
    date,
    item: input.item ? String(input.item).trim() : null,
    result: String(input.result).trim(),
    method: String(input.method).trim(),
    evidence: input.evidence ? String(input.evidence).trim() : null,
    level: normalizeLevel(input.level),
    tags: Array.isArray(input.tags) ? input.tags.map(String) : [],
    pod: input.pod ? String(input.pod).trim() : null,
    pod_label: input.pod_label ? String(input.pod_label).trim() : null,
    pod_inferred: Boolean(input.pod_inferred),
    session_id: input.session_id ? String(input.session_id) : null,
    turn_id: input.turn_id ? String(input.turn_id) : null,
    // 追加式新字段：Bunny 记账时带上它属于哪个事项、哪条任务；旧事实行没有这两个字段，读侧按 null。
    space_id: input.space_id ? String(input.space_id).trim() : null,
    task_id: input.task_id ? String(input.task_id).trim() : null,
    artifacts: normalizeArtifacts(input.artifacts),
    source: normalizeSource(input.source),
    draft_id: input.draft_id ? String(input.draft_id) : null,
    backfilled: Boolean(input.backfilled),
    created_at: new Date().toISOString(),
    void: false,
    void_of: null,
  };
  await appendJsonl(file, row);
  return row;
}

export async function voidFact(factRoot, id) {
  const { rows } = await listAllFacts(factRoot);
  const target = rows.find((r) => r && r.id === id && !r.void && typeof r.result === 'string');
  if (!target) throw new ValidationError('FACT_NOT_FOUND', '找不到该事实');
  const file = factFile(factRoot, target.date);
  const existing = await readJsonl(file);
  const seq = nextSeq(existing.rows, FACT_ID_RE);
  const row = {
    v: 1,
    id: 'F-' + dayKey(target.date) + '-' + String(seq).padStart(4, '0'),
    date: target.date,
    void: true,
    void_of: target.id,
    created_at: new Date().toISOString(),
  };
  await appendJsonl(file, row);
  return row;
}

export async function appendAction(factRoot, input) {
  if (isBlank(input.text)) {
    throw new ValidationError('ACTION_TEXT_REQUIRED', '行动项内容不能为空');
  }
  if (isBlank(input.due)) {
    throw new ValidationError('ACTION_DUE_REQUIRED', '行动项必须有复查日');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.due))) {
    throw new ValidationError('ACTION_DUE_INVALID', '复查日必须是 YYYY-MM-DD');
  }
  const created = new Date().toISOString();
  const file = actionFile(factRoot, created);
  const existing = await readJsonl(file);
  const seq = nextSeq(existing.rows.filter((r) => r && typeof r.text === 'string'), ACTION_ID_RE);
  const row = {
    v: 1,
    id: 'A-' + dayKey(created) + '-' + String(seq).padStart(4, '0'),
    from_review: input.from_review || null,
    text: String(input.text).trim(),
    if_then: input.if_then ? String(input.if_then).trim() : null,
    due: String(input.due),
    status: 'open',
    review_result: null,
    reviewed_at: null,
    created_at: created,
    void: false,
  };
  await appendJsonl(file, row);
  return row;
}

export async function reviewAction(factRoot, id, reviewResult, note) {
  const result = normalizeReviewResult(reviewResult);
  if (!result) {
    throw new ValidationError('REVIEW_RESULT_INVALID', '复查结果必须是：有效 / 部分有效 / 无效 / 未执行');
  }
  const rows = await listAllActions(factRoot);
  const target = rows.find((r) => r && r.id === id && !r.void && typeof r.text === 'string');
  if (!target) throw new ValidationError('ACTION_NOT_FOUND', '找不到该行动项');
  const now = new Date();
  const file = actionFile(factRoot, now.toISOString());
  const existing = await readJsonl(file);
  const reviewSeq = existing.rows.filter((r) => r && r.action_id).length + 1;
  const row = {
    v: 1,
    id: 'V-' + dayKey(now.toISOString()) + '-' + String(reviewSeq).padStart(4, '0'),
    action_id: target.id,
    status: 'done',
    review_result: result,
    note: note ? String(note).trim() : null,
    reviewed_at: now.toISOString(),
    created_at: now.toISOString(),
  };
  await appendJsonl(file, row);
  return row;
}

export async function closeReview(factRoot, weekKey, payload) {
  const range = isoWeekRangeOf(weekKey);
  const q1 = payload.q1 ? String(payload.q1).trim() : '';
  const q2 = payload.q2 ? String(payload.q2).trim() : '';
  const q3 = payload.q3 ? String(payload.q3).trim() : '';
  if (!q1 || !q2 || !q3) {
    throw new ValidationError('REVIEW_QUESTIONS_REQUIRED', '三问都必须作答');
  }
  const actions = Array.isArray(payload.actions) ? payload.actions : [];
  if (actions.length < 1) {
    throw new ValidationError('REVIEW_ACTION_REQUIRED', '至少要立一条带复查日的行动项');
  }
  if (actions.length > MAX_ACTIONS_PER_REVIEW) {
    throw new ValidationError('REVIEW_ACTION_LIMIT', '一次复盘最多 1–3 条行动项');
  }
  const actionIds = [];
  for (const action of actions) {
    const created = await appendAction(factRoot, {
      text: action.text,
      if_then: action.if_then,
      due: action.due,
      from_review: weekKey,
    });
    actionIds.push(created.id);
  }
  const { rows } = await listAllFacts(factRoot);
  const weekFacts = effectiveFacts(rows)
    .filter((f) => f.date >= range.from && f.date <= range.to)
    .map((f) => f.id);
  const row = {
    v: 1,
    id: 'R-' + weekKey,
    week: weekKey,
    range: [range.from, range.to],
    facts: weekFacts,
    'q1_做成了什么': q1,
    'q2_怎么做的': q2,
    'q3_下次改什么': q3,
    actions: actionIds,
    closed_at: new Date().toISOString(),
  };
  await appendJsonl(reviewFile(factRoot, weekKey), row);
  return row;
}