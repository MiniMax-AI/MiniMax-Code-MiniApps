// @ts-check

import { readJson, writeJsonAtomic } from './audit.mjs';
import { factRootPaths } from './paths.mjs';
import { ValidationError } from './store.mjs';

/**
 * 分组轴：通用 + 定制。
 * 为什么配置只存在事实根：分组是每个人自己的领域划分，插件包里绝不带任何个人分组。
 * 分享给别的行业的人时插件是空的 —— 分组由 Bunny 读事项名与目标提议，人拍板。
 * 归属优先级 user > bunny > rule：人定的不能被 Bunny 覆盖，Bunny 定的不能被规则覆盖。
 */

export const DEFAULT_GROUP_NAME = '未归组';
const ASSIGNED_BY = ['rule', 'bunny', 'user'];
const RANK = { rule: 1, bunny: 2, user: 3 };

function text(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function list(value) {
  return Array.isArray(value) ? value.map((item) => String(item).trim()).filter(Boolean) : [];
}

export function normalizeGroups(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const groups = [];
  const seen = new Set();
  for (const item of Array.isArray(raw.groups) ? raw.groups : []) {
    if (!item || typeof item !== 'object') continue;
    const id = text(item.id);
    const name = text(item.name);
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    const match = item.match && typeof item.match === 'object' ? item.match : {};
    groups.push({
      id,
      name,
      color: text(item.color),
      order: Number.isFinite(Number(item.order)) ? Number(item.order) : groups.length,
      match: { keywords: list(match.keywords), space_ids: list(match.space_ids) },
      note: text(item.note),
    });
  }
  groups.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  return {
    v: 1,
    updated_at: text(raw.updated_at),
    default_group: text(raw.default_group) || DEFAULT_GROUP_NAME,
    groups,
  };
}

export function normalizeMapping(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const source = raw.entries && typeof raw.entries === 'object' ? raw.entries : {};
  const entries = {};
  for (const [spaceId, value] of Object.entries(source)) {
    if (!value || typeof value !== 'object') continue;
    entries[String(spaceId)] = {
      group_id: text(value.group_id),
      ledger_id: text(value.ledger_id),
      alias: text(value.alias),
      pinned: Boolean(value.pinned),
      note: text(value.note),
      assigned_by: ASSIGNED_BY.includes(value.assigned_by) ? value.assigned_by : 'rule',
      assigned_at: text(value.assigned_at),
    };
  }
  return { v: 1, updated_at: text(raw.updated_at), entries };
}

export async function loadGroups(factRoot) {
  return normalizeGroups(await readJson(factRootPaths(factRoot).groupsFile));
}

export async function saveGroups(factRoot, config) {
  const next = normalizeGroups({ ...config, updated_at: new Date().toISOString() });
  await writeJsonAtomic(factRootPaths(factRoot).groupsFile, next);
  return next;
}

export async function loadMapping(factRoot) {
  return normalizeMapping(await readJson(factRootPaths(factRoot).mappingFile));
}

export async function saveMapping(factRoot, mapping) {
  const next = normalizeMapping({ ...mapping, updated_at: new Date().toISOString() });
  await writeJsonAtomic(factRootPaths(factRoot).mappingFile, next);
  return next;
}

function findGroup(config, groupId) {
  return config.groups.find((group) => group.id === groupId) || null;
}

function matchRule(config, space) {
  const haystack = (String(space.name || '') + '\n' + String(space.goal || '')).toLowerCase();
  for (const group of config.groups) {
    if (group.match.space_ids.includes(space.id)) return group;
    if (group.match.keywords.some((keyword) => haystack.includes(keyword.toLowerCase()))) return group;
  }
  return null;
}

/** 一个事项落在哪个分组。规则每次重算，映射只认 user / bunny 的手工归属。 */
export function resolveGroup(space, config, mapping) {
  const entry = (mapping && mapping.entries ? mapping.entries[space.id] : null) || null;
  const manual = entry && entry.group_id && RANK[entry.assigned_by] > RANK.rule
    ? findGroup(config, entry.group_id)
    : null;
  const group = manual || matchRule(config, space);
  return {
    group_id: group ? group.id : null,
    group_name: group ? group.name : config.default_group,
    color: group ? group.color : null,
    assigned_by: manual ? entry.assigned_by : group ? 'rule' : 'default',
    alias: entry ? entry.alias : null,
    pinned: entry ? entry.pinned : false,
    ledger_id: entry ? entry.ledger_id : null,
  };
}

/** 手工归组。低优先级不能覆盖高优先级 —— 这是「人拍板」不被 Bunny 推翻的机制。 */
export async function classifySpace(factRoot, input) {
  const spaceId = text(input.space_id);
  if (!spaceId) throw new ValidationError('SPACE_ID_REQUIRED', '要归组先给事项 id');
  const by = input.by === 'bunny' ? 'bunny' : 'user';
  const groupId = text(input.group_id);
  const config = await loadGroups(factRoot);
  if (groupId && !findGroup(config, groupId)) {
    throw new ValidationError('GROUP_NOT_FOUND', '分组配置里没有这个分组：' + groupId);
  }
  const mapping = await loadMapping(factRoot);
  const prior = mapping.entries[spaceId] || null;
  if (prior && prior.group_id && RANK[prior.assigned_by] > RANK[by]) {
    throw new ValidationError(
      'CLASSIFY_LOWER_PRIORITY',
      '这条事项已由' + (prior.assigned_by === 'user' ? '人' : 'Bunny') + '归过组，低优先级不能覆盖',
    );
  }
  const pick = (value, fallback) => (value === undefined ? fallback : text(value));
  mapping.entries[spaceId] = {
    group_id: groupId,
    ledger_id: pick(input.ledger_id, prior ? prior.ledger_id : null),
    alias: pick(input.alias, prior ? prior.alias : null),
    pinned: input.pinned === undefined ? (prior ? prior.pinned : false) : Boolean(input.pinned),
    note: pick(input.note, prior ? prior.note : null),
    assigned_by: by,
    assigned_at: new Date().toISOString(),
  };
  await saveMapping(factRoot, mapping);
  return { space_id: spaceId, entry: mapping.entries[spaceId] };
}

/**
 * 导出给别人的配置。脱敏口径：事项 id、别名、事项备注、台账号一律不带，
 * 规则里的 space_ids 也清空 —— 那些只在导出者本机有意义，带过去只会指错。
 */
export function exportGroups(config) {
  return {
    v: 1,
    exported_at: new Date().toISOString(),
    note: '导出已脱敏：不含事项 id、别名、事项备注与台账号；规则里的 space_ids 已清空，只保留关键词。',
    default_group: config.default_group,
    groups: config.groups.map((group) => ({
      id: group.id,
      name: group.name,
      color: group.color,
      order: group.order,
      match: { keywords: group.match.keywords, space_ids: [] },
      note: group.note,
    })),
  };
}

/** 导入：只接受分组配置，事项映射一律不带（别人的事项 id 在本机无意义）。 */
export async function importGroups(factRoot, input) {
  const incoming = normalizeGroups(input);
  if (!incoming.groups.length) {
    throw new ValidationError('GROUPS_EMPTY', '导入内容里没有任何分组');
  }
  const current = await loadGroups(factRoot);
  const merged = new Map(current.groups.map((group) => [group.id, group]));
  for (const group of incoming.groups) merged.set(group.id, group);
  return saveGroups(factRoot, {
    default_group: incoming.default_group,
    groups: Array.from(merged.values()),
  });
}
