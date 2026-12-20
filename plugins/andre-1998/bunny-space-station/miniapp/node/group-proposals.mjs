// @ts-check

import path from 'node:path';
import { appendJsonl, readJsonl } from './store.mjs';
import { factRootPaths } from './paths.mjs';
import { ValidationError } from './store.mjs';
import { normalizeGroups, loadGroups, saveGroups } from './grouping.mjs';

/**
 * 分组建议（00_入口/分组建议.jsonl）。
 * 为什么单独一层：新用户打开面板时分组是空的，直接让人凭空建分组等于劝退。
 * Bunny 读事项名与目标先提议，人只需接受 / 改 / 拒 —— 拍板权始终在人手里。
 * 建议与拍板都只追加：拍板是一条 decision 行，接受时才把分组写进配置。
 */

const PROPOSAL_FILE = '分组建议.jsonl';

function proposalsFile(factRoot) {
  return path.join(path.dirname(factRootPaths(factRoot).groupsFile), PROPOSAL_FILE);
}

export async function appendGroupProposal(factRoot, payload) {
  const groups = normalizeGroups({ groups: Array.isArray(payload.groups) ? payload.groups : [] }).groups;
  if (!groups.length) {
    throw new ValidationError('PROPOSAL_EMPTY', '建议至少要有一个分组');
  }
  const file = proposalsFile(factRoot);
  const existing = await readJsonl(file);
  const seq = existing.rows.filter((row) => row && row.type === 'proposal').length + 1;
  const row = {
    v: 1,
    type: 'proposal',
    id: 'P-' + String(seq).padStart(4, '0'),
    created_at: new Date().toISOString(),
    by: payload.by === 'user' ? 'user' : 'bunny',
    reason: typeof payload.reason === 'string' && payload.reason.trim() ? payload.reason.trim() : null,
    groups: groups.map((group) => ({
      id: group.id,
      name: group.name,
      color: group.color,
      match: group.match,
      note: group.note,
    })),
  };
  await appendJsonl(file, row);
  return row;
}

export async function listGroupProposals(factRoot) {
  const read = await readJsonl(proposalsFile(factRoot));
  const decisions = new Map();
  for (const row of read.rows) {
    if (row && row.type === 'decision' && row.proposal_id) decisions.set(row.proposal_id, row);
  }
  return read.rows
    .filter((row) => row && row.type === 'proposal')
    .map((row) => {
      const decision = decisions.get(row.id) || null;
      return { ...row, accepted: decision ? Boolean(decision.accepted) : null, decided_at: decision ? decision.at : null };
    })
    .reverse();
}

/** 拍板。接受才把分组并进配置；拒绝只记一行，不动配置。 */
export async function decideGroupProposal(factRoot, id, accepted) {
  const file = proposalsFile(factRoot);
  const read = await readJsonl(file);
  const target = read.rows.find((row) => row && row.type === 'proposal' && row.id === id);
  if (!target) {
    throw new ValidationError('PROPOSAL_NOT_FOUND', '找不到这条分组建议');
  }
  if (read.rows.some((row) => row && row.type === 'decision' && row.proposal_id === id)) {
    throw new ValidationError('PROPOSAL_ALREADY_DECIDED', '这条建议已经拍过板了');
  }
  const row = {
    v: 1,
    type: 'decision',
    proposal_id: id,
    accepted: Boolean(accepted),
    by: 'user',
    at: new Date().toISOString(),
  };
  await appendJsonl(file, row);
  if (row.accepted) {
    const current = await loadGroups(factRoot);
    const merged = new Map(current.groups.map((group) => [group.id, group]));
    for (const group of target.groups) {
      merged.set(group.id, normalizeGroups({ groups: [group] }).groups[0]);
    }
    await saveGroups(factRoot, { default_group: current.default_group, groups: Array.from(merged.values()) });
  }
  return row;
}
