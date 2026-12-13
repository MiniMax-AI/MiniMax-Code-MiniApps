// @ts-check

import path from 'node:path';
import fs from 'node:fs/promises';
import { writeJsonAtomic, readJson } from './audit.mjs';

/**
 * 配置分两处，各有各的寿命：
 *  - dataDir/偏好.json：主题、默认视图、默认密级、已关闭的提示条
 *  - 工作空间/.空间站/：记录区本体（结构版本、创建时间、绑定指针）
 *  - dataDir 其它：幂等表、审计末行、复盘草稿、埋点（都可重建）
 */

export const DEFAULT_PREFS = {
  theme: 'system',
  default_view: 'today',
  default_level: '内部',
  dismissed_banners: [],
  // 工作空间口径：生成对接描述（space.json）要用，缺项就不生成。
  station_zones: {
    entry: '00_入口',
    index: '01_台账索引',
    runtime: '_运行时',
    archive: '_归档',
    scratch: '_过程物',
  },
  station_ledger: {
    path: null,
    spec: null,
    status_column: null,
    columns: null,
    states: [],
    terminal_states: [],
    types: [],
    id_prefixes: [],
  },
};

export function prefsPath(dataDir) {
  return path.join(dataDir, '偏好.json');
}

export function idempotencyPath(dataDir) {
  return path.join(dataDir, '幂等表.json');
}

export function auditTailPath(dataDir) {
  return path.join(dataDir, '审计末行.json');
}

export function reviewDraftPath(dataDir) {
  return path.join(dataDir, '复盘草稿.json');
}

export function telemetryPath(dataDir) {
  return path.join(dataDir, '埋点.jsonl');
}

export async function loadPrefs(dataDir) {
  const stored = await readJson(prefsPath(dataDir));
  return { ...DEFAULT_PREFS, ...(stored || {}) };
}

export async function savePrefs(dataDir, patch) {
  const current = await loadPrefs(dataDir);
  const next = { ...current, ...patch };
  await writeJsonAtomic(prefsPath(dataDir), next);
  return next;
}

export async function loadIdempotency(dataDir) {
  return (await readJson(idempotencyPath(dataDir))) || {};
}

export async function rememberIdempotent(dataDir, clientKey, id) {
  if (!clientKey) return;
  const table = await loadIdempotency(dataDir);
  table[clientKey] = id;
  await writeJsonAtomic(idempotencyPath(dataDir), table);
}

export async function lookupIdempotent(dataDir, clientKey) {
  if (!clientKey) return null;
  const table = await loadIdempotency(dataDir);
  return table[clientKey] || null;
}

export async function loadReviewDraft(dataDir) {
  return await readJson(reviewDraftPath(dataDir));
}

export async function saveReviewDraft(dataDir, draft) {
  const value = { ...draft, saved_at: new Date().toISOString() };
  await writeJsonAtomic(reviewDraftPath(dataDir), value);
  return value;
}

export async function clearReviewDraft(dataDir) {
  try {
    await fs.unlink(reviewDraftPath(dataDir));
  } catch {
    /* 草稿不存在即无草稿 */
  }
}
