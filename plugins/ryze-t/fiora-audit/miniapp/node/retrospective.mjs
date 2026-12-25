// 自动复盘 + 经验进化：把审计结果中的“纠错信号”转成候选经验，并在重复出现后进化为有界 playbook。
// 不直接改写 prompt；所有自动改动都落在可检查、可停用的数据文件里。
import { readFile, mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createHash } from 'node:crypto';
import { atomicWrite } from './atomic-write.mjs';
import { hasCompletedRevalidation } from './quality.mjs';
import { scopeGapDetails } from './coverage.mjs';

const MAX_LESSONS = 200;
const MAX_AUTO_PLAYBOOKS = 16;
const MAX_EVOLUTION_LOG = 100;

function lid(type, key) {
  return createHash('sha1').update(type + '|' + key).digest('hex').slice(0, 12);
}

async function readJson(path, fallback, valid) {
  let text;
  try { text = await readFile(path, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
  let value;
  try { value = JSON.parse(text); } catch { throw new Error('进化数据不是有效 JSON：' + basename(path)); }
  if (!valid(value)) throw new Error('进化数据格式或版本不受支持：' + basename(path));
  return value;
}

const collection = (key) => (value) => value?.version === 1 && Array.isArray(value[key]) &&
  value[key].every((entry) => entry && typeof entry === 'object' && !Array.isArray(entry));
const validReceipt = (value) => typeof value?.runKey === 'string' && typeof value.auditId === 'string' &&
  Number.isSafeInteger(value.signals) && Array.isArray(value.evolved);

/**
 * 从一份已完成的审计状态中提取“纠错信号”（而不是普通发现）：
 * 只有能说明“当前系统判断/覆盖有偏差”的事件，才算候选经验。
 */
export function extractLessonSignals(s) {
  const out = [];
  const add = (type, key, { title, hint = '', action = 'monitor', evidence = [] } = {}) => {
    if (!type || !key) return;
    out.push({
      id: lid(type, key),
      type,
      key: String(key),
      title: title || String(key),
      hint,
      action,
      evidence: evidence.filter(Boolean).slice(0, 8),
    });
  };

  // 1) 范围缺口：未初始化子模块是典型的“空目录被当成已覆盖”
  const scope = scopeGapDetails(s.scopeGaps);
  if (scope.malformed || scope.omitted) {
    add('scope-gap', 'malformed-scope-details', {
      title: '范围缺口明细格式异常',
      evidence: [scope.malformed ? '范围缺口字段不是数组' : '无效明细 ' + scope.omitted + ' 条'],
    });
  }
  for (const g of scope.valid) {
    const state = g.state;
    const key = state === 'not-initialized' ? 'uninitialized-submodule' : state;
    add('scope-gap', key, {
      title: state === 'not-initialized' ? '存在未初始化的 git 子模块' : '存在未纳入或未核实的扫描范围',
      hint: '先确认 git 子模块是否纳入扫描范围；核心 sink 常位于未初始化的子模块，空目录不等于已覆盖。',
      action: 'scope-detector',
      evidence: [g.path],
    });
  }

  // 2) 共享 sink 扩展的有效性：只有扩展出的线索被确认，才说明这个 sink family 值得沉淀
  const expLeads = (s.exploreLeads ?? []).filter((l) => l && l.channel === 'sink-expansion' && l.token);
  const byToken = new Map();
  for (const l of expLeads) {
    const t = byToken.get(l.token) ?? { confirmed: 0, rejected: 0, samples: [] };
    const finding = (s.findings ?? []).find((f) => f.id && f.id === l.findingId);
    if (l.status === 'confirmed' && finding?.conclusion === 'true-positive' && hasCompletedRevalidation(finding) && finding.autoLabel?.label !== 'false-positive') {
      t.confirmed++;
      if (l.file) t.samples.push(l.file + ':' + l.line);
    } else if (l.status === 'rejected') {
      t.rejected++;
    }
    byToken.set(l.token, t);
  }
  for (const [token, t] of byToken) {
    if (t.confirmed > 0) {
      add('sink-family', token, {
        title: '共享 sink ' + token + ' 出现可确认的其他触发面',
        hint: '已确认共享危险 sink ' + token + ' 存在多个触发面，优先反查该 helper 的全部调用方与同格式入口。',
        action: 'playbook',
        evidence: [...t.samples, token + ': confirmed=' + t.confirmed + ', rejected=' + t.rejected],
      });
    }
  }

  // 3) 复核翻转 / 影响门槛下调 / 自动标注与结论分歧：校准类纠错信号
  for (const f of s.findings ?? []) {
    if (!f) continue;
    const rc = f.revalidationChange;
    if (rc && rc.from && rc.to) {
      add('revalidation-change', rc.from + '->' + rc.to, {
        title: '复核将结论从 ' + rc.from + ' 改为 ' + rc.to,
        action: 'monitor',
        evidence: [(f.file ?? '') + ':' + (f.line ?? '') + ' ' + (f.title ?? '')],
      });
    }
    if (f.impactGate?.downgraded) {
      add('impact-downgrade', String(f.category ?? 'unknown'), {
        title: '影响面复核下调了发现定级',
        action: 'monitor',
        evidence: [(f.file ?? '') + ':' + (f.line ?? '')],
      });
    }
    if (f.autoLabel && ((f.autoLabel.label === 'false-positive' && f.conclusion === 'true-positive') || (f.autoLabel.label === 'true-positive' && f.conclusion === 'false-positive'))) {
      add('label-disagreement', String(f.category ?? 'unknown'), {
        title: 'AI 自动标注与审查结论不一致',
        action: 'monitor',
        evidence: [(f.file ?? '') + ':' + (f.line ?? '') + ' label=' + f.autoLabel.label + ' conclusion=' + f.conclusion],
      });
    }
  }
  return out;
}

/** 把本次审计的纠错信号写入 dataDir/lessons.json（按 id 去重，记录出现次数与不同仓库数）。 */
export async function recordRetrospective(dataDir, s) {
  if (!dataDir || !s) return [];
  const file = join(dataDir, 'lessons.json');
  const store = await readJson(file, { version: 1, lessons: [] }, collection('lessons'));
  const now = new Date().toISOString();
  const signals = extractLessonSignals(s);
  for (const sig of signals) {
    let cur = store.lessons.find((x) => x.id === sig.id);
    if (!cur) {
      cur = {
        id: sig.id, type: sig.type, key: sig.key, title: sig.title, hint: sig.hint, action: sig.action,
        status: 'candidate', count: 0, audits: [], roots: [], evidence: [], createdAt: now, updatedAt: now,
      };
      store.lessons.push(cur);
    }
    if (!cur.audits.includes(s.id)) {
      cur.count += 1;
      cur.audits.push(s.id);
    }
    cur.audits = cur.audits.slice(-50);
    if (s.root && !cur.roots.includes(s.root)) cur.roots.push(s.root);
    cur.roots = cur.roots.slice(-20);
    cur.evidence = [...new Set([...(cur.evidence ?? []), ...sig.evidence])].slice(-10);
    cur.title = sig.title || cur.title;
    cur.hint = sig.hint || cur.hint;
    cur.action = sig.action || cur.action;
    cur.updatedAt = now;
  }
  store.lessons = store.lessons.slice(-MAX_LESSONS);
  await mkdir(dataDir, { recursive: true });
  await atomicWrite(file, JSON.stringify(store, null, 2));
  return signals;
}

/**
 * 自动进化门禁：
 * - 只自动进化 action=playbook 的候选；
 * - 必须在 ≥2 个不同仓库（或 ≥3 次审计）重复出现；
 * - hint 有长度上限、不含仓库绝对路径；
 * - 写入独立的 auto-playbooks.json，数量有上限，可随时停用/删除。
 */
export async function evolveLessons(dataDir) {
  if (!dataDir) return [];
  const lessonsFile = join(dataDir, 'lessons.json');
  const store = await readJson(lessonsFile, null, collection('lessons'));
  if (!store) return [];
  const eligible = store.lessons.filter((l) => {
    if (!l || l.status === 'rejected' || l.status === 'evolved') return false;
    if (l.action !== 'playbook') return false;
    if (typeof l.hint !== 'string' || !l.hint.trim() || l.hint.length > 200) return false;
    if (/[A-Za-z]:\\|\/(?:Users|home|opt|etc|var)\//.test(l.hint)) return false;
    const roots = Array.isArray(l.roots) ? l.roots.length : 0;
    return roots >= 2 || (l.count ?? 0) >= 3;
  }).slice(0, MAX_AUTO_PLAYBOOKS);
  if (eligible.length === 0) return [];

  const autoFile = join(dataDir, 'auto-playbooks.json');
  const { playbooks: list } = await readJson(autoFile, { version: 1, playbooks: [] }, collection('playbooks'));
  const added = [];
  for (const l of eligible) {
    const id = 'auto-' + l.id;
    if (list.some((p) => p && p.id === id)) {
      l.status = 'evolved';
      l.evolvedAt = l.evolvedAt ?? new Date().toISOString();
      continue;
    }
    list.push({
      id,
      title: l.title,
      hint: l.hint,
      keywords: [l.key],
      weight: 2,
      enabled: false,
      auto: true,
      sourceLessonId: l.id,
      createdAt: new Date().toISOString(),
    });
    l.status = 'evolved';
    l.evolvedAt = new Date().toISOString();
    added.push(id);
  }
  const now = new Date().toISOString();
  for (const l of store.lessons) if (!l.updatedAt) l.updatedAt = now;
  await mkdir(dataDir, { recursive: true });
  await atomicWrite(autoFile, JSON.stringify({ version: 1, playbooks: list.slice(-MAX_AUTO_PLAYBOOKS) }, null, 2));
  await atomicWrite(lessonsFile, JSON.stringify(store, null, 2));
  return added;
}

/** 记录一次后台进化运行（即使没有条目进化，也留下可追溯记录）。 */
export async function appendEvolutionLog(dataDir, entry) {
  if (!dataDir) return null;
  const file = join(dataDir, 'evolution-log.json');
  const { entries: list } = await readJson(file, { version: 1, entries: [] }, collection('entries'));
  const record = {
    at: entry?.at ?? new Date().toISOString(),
    auditId: entry?.auditId ?? null,
    runKey: entry?.runKey ?? null,
    root: entry?.root ?? null,
    signals: Number(entry?.signals ?? 0),
    evolved: Array.isArray(entry?.evolved) ? entry.evolved : [],
    ...(entry?.error ? { error: String(entry.error).slice(0, 300) } : {}),
  };
  const prior = record.runKey ? list.findIndex((x) => x.auditId === record.auditId && x.runKey === record.runKey) : -1;
  if (prior < 0) list.push(record); else list[prior] = record;
  await mkdir(dataDir, { recursive: true });
  await atomicWrite(file, JSON.stringify({ version: 1, entries: list.slice(-MAX_EVOLUTION_LOG) }, null, 2));
  return record;
}

/**
 * 后台进化的完整步骤：提取纠错信号 → 写入 lessons.json → 达标条目进化为 playbook → 写运行记录。
 * 调用方无需等待；只修改 dataDir 下的数据文件，不影响审计结果。
 */
export async function readEvolutionStatus(dataDir, auditId, runKey) {
  if (!runKey) return null;
  try {
    const record = await readJson(join(dataDir, 'audits', auditId, 'evolution.json'), null,
      (value) => validReceipt(value) && value.auditId === auditId && value.signals >= 0);
    if (!record || record.runKey !== runKey) return { status: 'awaiting-receipt' };
    if (record.error) return { status: 'failed' };
    return { status: 'completed', signals: record.signals, suggestions: record.evolved.length };
  } catch {
    return { status: 'unavailable' };
  }
}

async function writeFailedEvolutionReceipt(path, state, at) {
  const record = { at, auditId: state.id, runKey: state.evolutionQueuedAt, signals: 0, evolved: [], error: 'evolution-log-unavailable' };
  await atomicWrite(path, JSON.stringify(record, null, 2));
  return record;
}

export async function runEvolution(dataDir, s) {
  const receipt = s.evolutionQueuedAt ? join(dataDir, 'audits', s.id, 'evolution.json') : null;
  if (receipt) {
    const previous = await readJson(receipt, null, (value) => validReceipt(value) && value.auditId === s.id);
    if (previous?.runKey === s.evolutionQueuedAt && !previous.error) return previous;
  }
  const at = new Date().toISOString();
  if (receipt) {
    let log;
    try { log = await readJson(join(dataDir, 'evolution-log.json'), null, collection('entries')); }
    catch {
      return writeFailedEvolutionReceipt(receipt, s, at);
    }
    const previous = log?.entries?.find((entry) => entry.auditId === s.id && entry.runKey === s.evolutionQueuedAt && !entry.error);
    if (previous) { await atomicWrite(receipt, JSON.stringify(previous, null, 2)); return previous; }
  }
  let signals = [];
  let evolved = [];
  let error = null;
  try {
    signals = await recordRetrospective(dataDir, s);
    evolved = await evolveLessons(dataDir);
  } catch (e) {
    error = String(e?.message ?? e);
  }
  let record;
  try {
    record = await appendEvolutionLog(dataDir, {
      at, auditId: s?.id ?? null, runKey: s.evolutionQueuedAt ?? null, root: s?.root ?? null,
      signals: signals.length, evolved, ...(error ? { error } : {}),
    });
  } catch (cause) {
    if (!receipt) throw cause;
    return writeFailedEvolutionReceipt(receipt, s, at);
  }
  if (receipt) {
    await atomicWrite(receipt, JSON.stringify({ ...record, runKey: s.evolutionQueuedAt }, null, 2));
  }
  return { ...record, signalsList: signals };
}
