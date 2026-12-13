// @ts-check

import fs from 'node:fs/promises';
import path from 'node:path';
import { appendJsonl, readJsonl } from './store.mjs';
import { factRootPaths } from './paths.mjs';
import { appendFact, appendAction, reviewAction } from './facts.mjs';
import { appendReceipt, appendDirective } from './directives.mjs';
import { classifySpace } from './grouping.mjs';
import { appendGroupProposal } from './group-proposals.mjs';
import { pushStateSnapshot } from './bunny-state.mjs';

/**
 * Bunny 记账兜底投递箱（90_草稿箱/bunny/IN-YYYYMM.jsonl）。
 * 为什么需要：Mini App 生命周期是 on-demand，面板没开时 stdio 通道里没人接。
 * Bunny 把要记的事写成一行投进箱子，面板下次打开时摄入。
 * 只承载 Bunny 自己的记账、交办与回执。
 * 摄入幂等：每行带 inbox_id，摄入后往同一文件追加一条 ingested 行作凭证。
 */

const INBOX_PREFIX = 'IN-';
const INBOX_SUFFIX = '.jsonl';

export function inboxDir(factRoot) {
  return factRootPaths(factRoot).bunnyInboxDir;
}

export async function listInboxFiles(factRoot) {
  let names = [];
  try {
    names = await fs.readdir(inboxDir(factRoot));
  } catch {
    return [];
  }
  return names
    .filter((name) => name.startsWith(INBOX_PREFIX) && name.endsWith(INBOX_SUFFIX))
    .sort()
    .map((name) => path.join(inboxDir(factRoot), name));
}

/** Bunny 往投递箱投一行。 */
export async function appendInboxRow(factRoot, kind, payload, inboxId) {
  const now = new Date();
  const file = path.join(inboxDir(factRoot), INBOX_PREFIX + now.getFullYear() + String(now.getMonth() + 1).padStart(2, '0') + INBOX_SUFFIX);
  const row = {
    v: 1,
    kind,
    payload: payload && typeof payload === 'object' ? payload : {},
    inbox_id: inboxId || 'I-' + now.getTime().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
    queued_at: now.toISOString(),
  };
  await appendJsonl(file, row);
  return row;
}

async function applyInboxRow(factRoot, row) {
  const payload = row.payload && typeof row.payload === 'object' ? row.payload : {};
  switch (row.kind) {
    case 'fact': {
      const created = await appendFact(factRoot, payload);
      return { ok: true, id: created.id };
    }
    case 'action': {
      const created = await appendAction(factRoot, payload);
      return { ok: true, id: created.id };
    }
    case 'review_action': {
      const created = await reviewAction(factRoot, payload.id, payload.review_result, payload.note);
      return { ok: true, id: created.id };
    }
    case 'receipt': {
      const created = await appendReceipt(factRoot, payload);
      return { ok: true, id: created.directive_id };
    }
    case 'directive': {
      const created = await appendDirective(factRoot, { ...payload, by: 'bunny' });
      return { ok: true, id: created.id };
    }
    case 'classify': {
      const created = await classifySpace(factRoot, { ...payload, by: 'bunny' });
      return { ok: true, id: created.space_id };
    }
    case 'group_propose': {
      const created = await appendGroupProposal(factRoot, payload);
      return { ok: true, id: created.id };
    }
    case 'snapshot': {
      const created = await pushStateSnapshot(factRoot, payload);
      return { ok: true, id: created.id };
    }
    default:
      return { ok: false, error: '不认识的投递类型：' + String(row.kind) };
  }
}

/** 摄入投递箱。已摄入的行不会重复处理；失败也记一行，界面上能看到原因。 */
export async function ingestInbox(factRoot) {
  const files = await listInboxFiles(factRoot);
  const results = [];
  for (const file of files) {
    const read = await readJsonl(file);
    const done = new Set();
    for (const row of read.rows) {
      if (row && row.type === 'ingested' && row.inbox_id) done.add(row.inbox_id);
    }
    for (const row of read.rows) {
      if (!row || row.type === 'ingested' || !row.inbox_id || done.has(row.inbox_id)) continue;
      let outcome;
      try {
        outcome = await applyInboxRow(factRoot, row);
      } catch (error) {
        outcome = { ok: false, error: error && error.message ? error.message : '摄入失败' };
      }
      await appendJsonl(file, {
        v: 1,
        type: 'ingested',
        inbox_id: row.inbox_id,
        at: new Date().toISOString(),
        ok: Boolean(outcome.ok),
        result_id: outcome.id || null,
        error: outcome.error || null,
      });
      done.add(row.inbox_id);
      results.push({ inbox_id: row.inbox_id, kind: row.kind, ok: Boolean(outcome.ok), id: outcome.id || null, error: outcome.error || null });
    }
  }
  return {
    processed: results.length,
    ok: results.filter((item) => item.ok).length,
    failed: results.filter((item) => !item.ok).length,
    results,
  };
}

/** 投递箱待摄入行数，给面板显示「还有几条没进来」。 */
export async function pendingInboxCount(factRoot) {
  let pending = 0;
  for (const file of await listInboxFiles(factRoot)) {
    const read = await readJsonl(file);
    const done = new Set();
    for (const row of read.rows) {
      if (row && row.type === 'ingested' && row.inbox_id) done.add(row.inbox_id);
    }
    for (const row of read.rows) {
      if (row && row.type !== 'ingested' && row.inbox_id && !done.has(row.inbox_id)) pending += 1;
    }
  }
  return pending;
}
