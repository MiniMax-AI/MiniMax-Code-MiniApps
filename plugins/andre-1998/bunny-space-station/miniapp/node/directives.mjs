// @ts-check

import { appendJsonl, readJsonl, dayKey, normalizeLevel, isBlank, ValidationError } from './store.mjs';
import { factRootPaths, assertInsideRealpath } from './paths.mjs';

/**
 * 交办与回执（60_指令）。
 * 人在对话里跟 Bunny 说事，Bunny 把它记成一条交办并自己回执；面板只读展示。
 * 一切都是追加：撤销 = 追加一条 revoked，改写与删除在服务端根本不存在。
 * 序号全局单调（不按天重置），避免跨月追加时撞号。
 */

export const DIRECTIVE_KINDS = ['关注', '优先', '暂停', '恢复', '口径', '复查', '归档建议', '新建事项请求'];
export const RECEIPT_STATES = ['acked', 'planned', 'done', 'rejected'];
const DIRECTIVE_ID_RE = /^M-(\d{8})-(\d{4})$/;

let writeChain = Promise.resolve();

/** 串行化写：连着来的指令 / 回执不会算出同一个序号。 */
function serialize(task) {
  const next = writeChain.then(task, task);
  writeChain = next.then(() => {}, () => {});
  return next;
}

function nextSeq(rows) {
  let max = 0;
  for (const row of rows) {
    if (!row || typeof row.id !== 'string') continue;
    const match = DIRECTIVE_ID_RE.exec(row.id);
    if (!match) continue;
    const seq = Number(match[2]);
    if (Number.isFinite(seq) && seq > max) max = seq;
  }
  return max + 1;
}

export async function appendDirective(factRoot, input) {
  if (isBlank(input.text)) {
    throw new ValidationError('DIRECTIVE_TEXT_REQUIRED', '交办内容不能为空');
  }
  const kind = DIRECTIVE_KINDS.includes(input.kind) ? input.kind : null;
  if (!kind) {
    throw new ValidationError('DIRECTIVE_KIND_INVALID', '交办种类必须是：' + DIRECTIVE_KINDS.join(' / '));
  }
  const due = input.due ? String(input.due).trim() : null;
  if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) {
    throw new ValidationError('DIRECTIVE_DUE_INVALID', '复查日必须是 YYYY-MM-DD');
  }
  return serialize(async () => {
    const file = factRootPaths(factRoot).directivesFile;
    const existing = await readJsonl(file);
    const now = new Date().toISOString();
    await assertInsideRealpath(factRoot, file);
    const row = {
      v: 1,
      type: 'directive',
      id: 'M-' + dayKey(now) + '-' + String(nextSeq(existing.rows)).padStart(4, '0'),
      kind,
      space_id: input.space_id ? String(input.space_id).trim() : null,
      text: String(input.text).trim(),
      due,
      level: normalizeLevel(input.level),
      created_at: now,
      by: input.by === 'bunny' ? 'bunny' : 'user',
    };
    await appendJsonl(file, row);
    return row;
  });
}

/** Bunny 回执。只追加，不校验交办是否已撤销 —— 撤销后 Bunny 仍可能回一条「已停」。 */
export async function appendReceipt(factRoot, input) {
  const directiveId = input.directive_id ? String(input.directive_id).trim() : '';
  if (!directiveId) {
    throw new ValidationError('RECEIPT_DIRECTIVE_REQUIRED', '回执要指向一条交办');
  }
  const state = RECEIPT_STATES.includes(input.state) ? input.state : null;
  if (!state) {
    throw new ValidationError('RECEIPT_STATE_INVALID', '回执状态必须是：' + RECEIPT_STATES.join(' / '));
  }
  return serialize(async () => {
    const file = factRootPaths(factRoot).receiptsFile;
    await assertInsideRealpath(factRoot, file);
    const row = {
      v: 1,
      type: 'receipt',
      directive_id: directiveId,
      state,
      plan: input.plan ? String(input.plan).trim() : null,
      reason: input.reason ? String(input.reason).trim() : null,
      by: 'bunny',
      at: new Date().toISOString(),
    };
    await appendJsonl(file, row);
    return row;
  });
}

/** 撤销只能追加一条 revoked 行；交办原文永远留在账上。 */
export async function revokeDirective(factRoot, id, reason) {
  const directiveId = String(id || '').trim();
  if (!directiveId) {
    throw new ValidationError('DIRECTIVE_ID_REQUIRED', '撤销要指向一条交办');
  }
  return serialize(async () => {
    const file = factRootPaths(factRoot).directivesFile;
    const existing = await readJsonl(file);
    const target = existing.rows.find((row) => row && row.type === 'directive' && row.id === directiveId);
    if (!target) {
      throw new ValidationError('DIRECTIVE_NOT_FOUND', '找不到这条交办');
    }
    if (existing.rows.some((row) => row && row.type === 'revoked' && row.directive_id === directiveId)) {
      throw new ValidationError('DIRECTIVE_ALREADY_REVOKED', '这条交办已经撤销过了');
    }
    await assertInsideRealpath(factRoot, file);
    const row = {
      v: 1,
      type: 'revoked',
      directive_id: directiveId,
      reason: reason ? String(reason).trim() : null,
      by: 'bunny',
      at: new Date().toISOString(),
    };
    await appendJsonl(file, row);
    return row;
  });
}

/** 指令当前状态：撤销 > 最近一条回执 > 已下达。 */
export function directiveState(directiveId, revoked, receipts) {
  if (revoked.has(directiveId)) return 'revoked';
  const receipt = receipts.get(directiveId);
  return receipt ? receipt.state : 'issued';
}

export async function listDirectives(factRoot, options = {}) {
  const directiveRead = await readJsonl(factRootPaths(factRoot).directivesFile);
  const receiptRead = await readJsonl(factRootPaths(factRoot).receiptsFile);
  const revoked = new Set();
  const receipts = new Map();
  for (const row of directiveRead.rows) {
    if (row && row.type === 'revoked' && row.directive_id) revoked.add(row.directive_id);
  }
  for (const row of receiptRead.rows) {
    if (row && row.type === 'receipt' && row.directive_id) receipts.set(row.directive_id, row);
  }
  const all = [];
  for (const row of directiveRead.rows) {
    if (!row || row.type !== 'directive' || !row.id) continue;
    const receipt = receipts.get(row.id) || null;
    all.push({
      id: row.id,
      kind: row.kind,
      space_id: row.space_id || null,
      text: row.text || '',
      due: row.due || null,
      level: row.level || '内部',
      created_at: row.created_at || null,
      by: row.by || 'user',
      state: directiveState(row.id, revoked, receipts),
      receipt: receipt
        ? { state: receipt.state, plan: receipt.plan || null, reason: receipt.reason || null, at: receipt.at || null }
        : null,
    });
  }
  all.reverse();
  const limit = Math.min(Number(options.limit) > 0 ? Number(options.limit) : 100, 500);
  const open = all.filter((item) => item.state === 'issued' || item.state === 'acked' || item.state === 'planned');
  return {
    directives: all.slice(0, limit),
    total: all.length,
    pending_ack: all.filter((item) => item.state === 'issued').length,
    open_count: open.length,
    warnings: directiveRead.warnings.concat(receiptRead.warnings),
  };
}
