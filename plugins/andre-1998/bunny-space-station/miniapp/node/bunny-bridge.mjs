#!/usr/bin/env node
// @ts-check

import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { readJson, writeJsonAtomic } from './audit.mjs';
import { lookupIdempotent, rememberIdempotent, savePrefs } from './config.mjs';
import { appendFact, appendAction, reviewAction, closeReview } from './facts.mjs';
import { appendJsonl, readJsonl, monthKey, ValidationError } from './store.mjs';
import { factRootPaths, assertInsideRealpath, ensureFactRoot, workspaceDataRoot, isInside, STATION_DATA_DIR } from './paths.mjs';
import { appendDirective, appendReceipt, revokeDirective, listDirectives, DIRECTIVE_KINDS } from './directives.mjs';
import { loadGroups, loadMapping, resolveGroup, classifySpace } from './grouping.mjs';
import { appendGroupProposal } from './group-proposals.mjs';
import {
  loadSpaceSnapshot, indexPayload, spaceSummary, spaceDetail, findSpace,
  resolveSpacesRoot, readSpaceContext,
} from './bunny-link.mjs';
import { pushStateSnapshot } from './bunny-state.mjs';
import { readLedger, ledgerPayload } from './ledger.mjs';
import { stationLedgerReady, listInstalledPods, writeDockFile } from './pods.mjs';

/**
 * Bunny → 空间站 通道桥（stdio MCP，零依赖）。
 * 为什么是独立进程：Mini App 生命周期只能 on-demand，面板一停端点就死；stdio 进程由宿主按需拉起。
 * 写权限口径：Bunny 只能追加写空间站的记录区 —— 不改不删、不建事项不建任务、不写工作空间、不碰 bunny.sqlite。
 * 记录区解析不出来时，退到投递箱排队，等面板下次打开摄入；再不行就如实报错，绝不假装写成功。
 */

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'bunny-station', version: '2.0.0' };
const CONFIG_TTL_MS = 5000;

async function pathExists(target) {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

function candidateDataDirs(home) {
  return [
    path.join(home, '.minimax', 'v2', 'plugin-data', 'liveboards', 'bunny-space-station'),
    path.join(home, '.minimax', 'plugin-data', 'liveboards', 'bunny-space-station'),
  ];
}

/** 家目录：默认取系统家目录；BUNNY_STATION_HOME 只给测试与非常规安装用。 */
function stationHome() {
  const override = process.env.BUNNY_STATION_HOME;
  return override ? path.resolve(override) : os.homedir();
}

/** 已入驻过（绑定文件在）的数据目录；没有就返回 null，如实表示「还没入驻」。 */
async function findBoundDataDir(home) {
  for (const candidate of candidateDataDirs(home)) {
    if (await pathExists(path.join(candidate, '绑定.json'))) return candidate;
  }
  return null;
}

/** 面板启动时在自己的数据目录留的戳：面板在哪，通道就写哪，不靠猜。 */
async function findPanelDataDir(home) {
  for (const candidate of candidateDataDirs(home)) {
    const stamp = await readJson(path.join(candidate, '面板.json'));
    if (stamp && typeof stamp.data_dir === 'string' && path.resolve(stamp.data_dir) === path.resolve(candidate)) {
      return candidate;
    }
  }
  return null;
}

/** 入驻时定位数据目录：环境变量 → 面板留的戳 → 已绑定的那个。都没有就报错，绝不猜。 */
async function resolveSetupDataDir(home) {
  const env = process.env.BUNNY_STATION_DATA_DIR;
  if (env) return path.resolve(env);
  return (await findPanelDataDir(home)) || (await findBoundDataDir(home));
}

let cachedConfig = { at: 0, value: null };

async function resolveConfig() {
  const env = process.env;
  const dataDir = env.BUNNY_STATION_DATA_DIR
    ? path.resolve(env.BUNNY_STATION_DATA_DIR)
    : await findBoundDataDir(stationHome());
  const binding = dataDir ? await readJson(path.join(dataDir, '绑定.json')) : null;
  const prefs = dataDir ? await readJson(path.join(dataDir, '偏好.json')) : null;
  const workspace = env.BUNNY_STATION_WORKSPACE
    ? path.resolve(env.BUNNY_STATION_WORKSPACE)
    : binding && binding.workspace
      ? path.resolve(String(binding.workspace))
      : null;
  const factRoot = env.BUNNY_STATION_FACT_ROOT
    ? path.resolve(env.BUNNY_STATION_FACT_ROOT)
    : workspace
      ? workspaceDataRoot(workspace)
      : null;
  return {
    dataDir,
    workspace,
    factRoot,
    inboxDir: env.BUNNY_STATION_INBOX_DIR ? path.resolve(env.BUNNY_STATION_INBOX_DIR) : null,
    stationRoot: workspace,
    spacesRoot: env.BUNNY_STATION_SPACES_ROOT
      ? path.resolve(env.BUNNY_STATION_SPACES_ROOT)
      : resolveSpacesRoot(prefs || {}, stationHome()),
    prefs: prefs || {},
  };
}

async function getConfig() {
  if (cachedConfig.value && Date.now() - cachedConfig.at < CONFIG_TTL_MS) return cachedConfig.value;
  const value = await resolveConfig();
  cachedConfig = { at: Date.now(), value };
  return value;
}

const FACT_ROOT_HINT = '空间站还没入驻：先调 station_setup 指定工作空间，或给本进程设 BUNNY_STATION_FACT_ROOT';

function requireFactRoot(config) {
  if (!config.factRoot) throw new Error(FACT_ROOT_HINT);
  return config.factRoot;
}

/** 事实根不可达时把一行投进投递箱。返回 null 表示连投递箱都没有。 */
async function queueToInbox(config, kind, payload) {
  if (!config.inboxDir) return null;
  const now = new Date();
  const file = path.join(config.inboxDir, 'IN-' + monthKey(now.toISOString()) + '.jsonl');
  const row = {
    v: 1,
    kind,
    payload,
    inbox_id: 'I-' + now.getTime().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
    queued_at: now.toISOString(),
  };
  await appendJsonl(file, row);
  return { queued: true, inbox_id: row.inbox_id, inbox: file };
}

async function groupingFor(config) {
  if (!config.factRoot) {
    return { groups: { v: 1, default_group: '未归组', groups: [] }, mapping: { v: 1, entries: {} } };
  }
  return { groups: await loadGroups(config.factRoot), mapping: await loadMapping(config.factRoot) };
}

/** 写类工具统一入口：能直写就直写，不能就排队，都没有就报错。 */
async function writeOrQueue(config, kind, payload, direct) {
  if (config.factRoot) return { queued: false, ...(await direct(config.factRoot)) };
  const queued = await queueToInbox(config, kind, payload);
  if (queued) return queued;
  throw new Error(FACT_ROOT_HINT);
}

/** jsonl 按行合并：目标里没有的行才追加，保证追加语义、不丢不重。 */
async function mergeJsonl(src, dst) {
  const text = await fs.readFile(src, 'utf8');
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return 0;
  let existing = '';
  try {
    existing = await fs.readFile(dst, 'utf8');
  } catch {
    existing = '';
  }
  const have = new Set(existing.split('\n').map((line) => line.trim()).filter(Boolean));
  const missing = lines.filter((line) => !have.has(line));
  if (!missing.length) return 0;
  const prefix = existing && !existing.endsWith('\n') ? '\n' : '';
  await fs.appendFile(dst, prefix + missing.join('\n') + '\n', 'utf8');
  return missing.length;
}

/**
 * 把旧记录区搬进新工作空间：只复制，一个文件都不删。
 * .jsonl 按行合并；其它文件目标已存在就跳过 —— 新工作空间里的东西优先。
 */
async function migrateRecords(from, to) {
  const stats = { dirs: 0, files: 0, copied: 0, merged_rows: 0, skipped: 0 };
  const walk = async (srcDir, dstDir) => {
    let entries;
    try {
      entries = await fs.readdir(srcDir, { withFileTypes: true });
    } catch {
      return;
    }
    await fs.mkdir(dstDir, { recursive: true });
    stats.dirs += 1;
    for (const entry of entries) {
      if (entry.isSymbolicLink()) { stats.skipped += 1; continue; }
      const src = path.join(srcDir, entry.name);
      const dst = path.join(dstDir, entry.name);
      if (entry.isDirectory()) { await walk(src, dst); continue; }
      if (!entry.isFile()) { stats.skipped += 1; continue; }
      stats.files += 1;
      if (entry.name.endsWith('.jsonl')) {
        const added = await mergeJsonl(src, dst);
        stats.merged_rows += added;
        if (added) stats.copied += 1; else stats.skipped += 1;
        continue;
      }
      if (await pathExists(dst)) { stats.skipped += 1; continue; }
      await fs.copyFile(src, dst);
      stats.copied += 1;
    }
  };
  await walk(from, to);
  return stats;
}

/** 在工作空间里找台账文件（最多下探两层），省得 Bunny 自己翻目录。 */
async function detectLedgerFiles(workspace) {
  const found = [];
  const scan = async (dir, depth) => {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === STATION_DATA_DIR) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth > 0) await scan(full, depth - 1);
        continue;
      }
      if (entry.isFile() && /台账/.test(entry.name)) {
        found.push(path.relative(workspace, full).split(path.sep).join('/'));
      }
    }
  };
  await scan(workspace, 1);
  return found.slice(0, 20);
}

const obj = (properties, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

const str = (description) => ({ type: 'string', description });
const int = (description) => ({ type: 'integer', description });
const bool = (description) => ({ type: 'boolean', description });

const TOOLS = [
  {
    name: 'station_whoami',
    description: '查通道状态：有没有入驻、工作空间在哪、镜像里有多少事项、能不能写。每轮开工前先调一次；没入驻就先调 station_setup。',
    inputSchema: obj({}),
    async handler() {
      const config = await getConfig();
      const snapshot = await loadSpaceSnapshot(config.spacesRoot);
      const handoffs = config.factRoot ? await listDirectives(config.factRoot, { limit: 1 }) : null;
      return {
        channel: 'bunny-station-bridge',
        bound: Boolean(config.workspace),
        data_dir: config.dataDir,
        workspace: config.workspace,
        fact_root: config.factRoot,
        spaces_root: config.spacesRoot,
        can_write: Boolean(config.factRoot),
        mirror: indexPayload(snapshot),
        handoffs_total: handoffs ? handoffs.total : null,
        handoffs_open: handoffs ? handoffs.open_count : null,
        handoff_kinds: DIRECTIVE_KINDS,
      };
    },
  },
  {
    name: 'station_setup',
    description: '入驻空间站：人指定一个工作空间目录，这一步把绑定、记录区骨架、旧记录搬家、台账口径、镜像自检全做完。'
      + '人说「入驻空间站，工作空间是 X」时调它；已经入驻同一个目录时再调是幂等的。',
    inputSchema: obj({
      workspace: str('工作空间目录的绝对路径，必须已经存在'),
      migrate: bool('是否把旧版记录搬进新工作空间，默认 true；旧目录一个文件都不会删'),
      ledger: {
        type: 'object',
        description: '工作空间里的台账口径：path / spec 用相对工作空间的路径，status_column 与 columns 从 1 起算',
        properties: {
          path: { type: 'string' },
          spec: { type: 'string' },
          status_column: { type: 'integer' },
          columns: { type: 'integer' },
          states: { type: 'array', items: { type: 'string' } },
          terminal_states: { type: 'array', items: { type: 'string' } },
          types: { type: 'array', items: { type: 'string' } },
          id_prefixes: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
    }, ['workspace']),
    async handler(args) {
      const raw = String(args.workspace || '').trim();
      if (!raw) throw new ValidationError('WORKSPACE_REQUIRED', '要给出工作空间目录的绝对路径');
      const workspace = path.resolve(raw);
      let stat = null;
      try { stat = await fs.stat(workspace); } catch { stat = null; }
      if (!stat || !stat.isDirectory()) {
        throw new ValidationError('WORKSPACE_NOT_FOUND', '这个目录不存在或不是目录：' + workspace + '。先让人把目录建好再入驻。');
      }

      // 数据目录：环境变量 → 面板启动时留的戳 → 已绑定的那个。
      // 都没有就报错让人先把面板打开一次 —— 乱猜一个目录写绑定，面板永远认不出来。
      const dataDir = await resolveSetupDataDir(stationHome());
      if (!dataDir) {
        throw new ValidationError('DATA_DIR_UNKNOWN',
          '找不到空间站的数据目录：先把 Bunny空间站面板打开一次（它会标出自己用哪个目录），再来入驻。');
      }
      await fs.mkdir(dataDir, { recursive: true });
      const bindingFile = path.join(dataDir, '绑定.json');
      const prior = await readJson(bindingFile);
      const already = Boolean(prior && prior.workspace && path.resolve(String(prior.workspace)) === workspace);
      const legacyRoot = prior && !prior.workspace && prior.fact_root ? path.resolve(String(prior.fact_root)) : null;

      const factRoot = workspaceDataRoot(workspace);
      const created = [];
      for (const dir of ['00_入口', '10_事实', '20_行动项', '30_复盘', '40_产物', '50_审计', '60_指令', '90_草稿箱']) {
        const full = path.join(factRoot, dir);
        if (!(await pathExists(full))) created.push(dir);
      }
      await ensureFactRoot(factRoot);

      let migrated = null;
      const wantMigrate = args.migrate !== false;
      if (wantMigrate && legacyRoot && legacyRoot !== factRoot && !isInside(legacyRoot, factRoot)
        && await pathExists(legacyRoot)) {
        migrated = { from: legacyRoot, ...(await migrateRecords(legacyRoot, factRoot)) };
      }

      const priorDeclaration = await readJson(factRootPaths(factRoot).declaration);
      const now = new Date().toISOString();
      await writeJsonAtomic(factRootPaths(factRoot).declaration, {
        v: 2,
        workspace,
        fact_root: factRoot,
        station_root: workspace,
        structure_version: 1,
        created_at: (priorDeclaration && priorDeclaration.created_at) || now,
        migrated_from: migrated ? migrated.from : (priorDeclaration && priorDeclaration.migrated_from) || null,
      });

      if (!already) {
        await writeJsonAtomic(bindingFile, { v: 2, workspace, bound_at: now, by: 'bunny' });
      }

      let ledgerSaved = null;
      if (args.ledger && typeof args.ledger === 'object') {
        const ledger = {
          path: args.ledger.path ? String(args.ledger.path).trim() : null,
          spec: args.ledger.spec ? String(args.ledger.spec).trim() : null,
          status_column: Number.isInteger(args.ledger.status_column) ? args.ledger.status_column : null,
          columns: Number.isInteger(args.ledger.columns) ? args.ledger.columns : null,
          states: Array.isArray(args.ledger.states) ? args.ledger.states.map(String).filter(Boolean) : [],
          terminal_states: Array.isArray(args.ledger.terminal_states) ? args.ledger.terminal_states.map(String).filter(Boolean) : [],
          types: Array.isArray(args.ledger.types) ? args.ledger.types.map(String).filter(Boolean) : [],
          id_prefixes: Array.isArray(args.ledger.id_prefixes) ? args.ledger.id_prefixes.map(String).filter(Boolean) : [],
        };
        await savePrefs(dataDir, { station_ledger: ledger });
        ledgerSaved = ledger;
      }

      const prefs = (await readJson(path.join(dataDir, '偏好.json'))) || {};
      const ledgerState = stationLedgerReady(prefs);
      let dock = { written: false, reason: '台账口径不齐：' + ledgerState.missing.join('、') };
      if (ledgerState.ready) {
        const pods = await listInstalledPods(factRoot);
        dock = await writeDockFile(factRoot, { stationRoot: workspace, factRoot, prefs, pods });
      }

      cachedConfig = { at: 0, value: null };
      const snapshot = await loadSpaceSnapshot(resolveSpacesRoot(prefs, stationHome()), { force: true });
      return {
        ok: true,
        already_bound: already,
        workspace,
        fact_root: factRoot,
        data_dir: dataDir,
        created_dirs: created,
        migrated,
        ledger_saved: ledgerSaved,
        ledger_candidates: await detectLedgerFiles(workspace),
        dock,
        mirror: indexPayload(snapshot),
        next: '面板会自动亮起来。接着按 SKILL 开工：先读事项，再把结果记成事实。',
      };
    },
  },
  {
    name: 'station_overview',
    description: '事项总览：镜像健康度、各分组事项数、事项清单（带分组归属）、交办概况。',
    inputSchema: obj({ force: bool('强制重扫镜像'), limit: int('最多返回多少个事项，默认 50') }),
    async handler(args) {
      const config = await getConfig();
      const snapshot = await loadSpaceSnapshot(config.spacesRoot, { force: Boolean(args.force) });
      const { groups, mapping } = await groupingFor(config);
      const counts = new Map();
      const spaces = snapshot.spaces.map((space) => {
        const group = resolveGroup(space, groups, mapping);
        const key = group.group_id || '__default__';
        const bucket = counts.get(key) || { group_id: group.group_id, group_name: group.group_name, count: 0 };
        bucket.count += 1;
        counts.set(key, bucket);
        return { ...spaceSummary(space), group };
      });
      const handoffs = config.factRoot ? await listDirectives(config.factRoot, { limit: 1 }) : null;
      const limit = Number(args.limit) > 0 ? Number(args.limit) : 50;
      return {
        mirror: indexPayload(snapshot),
        groups: Array.from(counts.values()).sort((a, b) => b.count - a.count),
        spaces: spaces.slice(0, limit),
        spaces_total: spaces.length,
        handoffs: handoffs ? { total: handoffs.total, open_count: handoffs.open_count } : null,
      };
    },
  },
  {
    name: 'station_space_detail',
    description: '单个事项详情：目标、交付物清单、归属分组；with_context=true 时附带简报全文。',
    inputSchema: obj({ space_id: str('事项 id'), with_context: bool('是否附带简报全文') }, ['space_id']),
    async handler(args) {
      const config = await getConfig();
      const snapshot = await loadSpaceSnapshot(config.spacesRoot);
      const space = findSpace(snapshot, String(args.space_id || ''));
      if (!space) throw new Error('镜像里没有这个事项：' + args.space_id);
      const { groups, mapping } = await groupingFor(config);
      const detail = spaceDetail(space);
      detail.group = resolveGroup(space, groups, mapping);
      if (args.with_context) {
        try {
          detail.context = await readSpaceContext(config.spacesRoot, space.id);
        } catch (error) {
          detail.context = { error: error && error.message ? error.message : '简报读不到' };
        }
      }
      return detail;
    },
  },
  {
    name: 'station_ledger',
    description: '工作空间台账（只读）：列名、行数、按 id 查状态。用来给事项配 ledger_id。',
    inputSchema: obj({}),
    async handler() {
      const config = await getConfig();
      return ledgerPayload(await readLedger(config.stationRoot, config.prefs));
    },
  },
  {
    name: 'station_handoffs_list',
    description: '查交办：人在对话里交办给 Bunny 的事。only_open=true 只看在办的。',
    inputSchema: obj({ only_open: bool('只看在办的'), limit: int('最多返回条数，默认 100') }),
    async handler(args) {
      const config = await getConfig();
      const result = await listDirectives(requireFactRoot(config), { limit: args.limit });
      const open = args.only_open
        ? result.directives.filter((item) => item.state === 'issued' || item.state === 'acked' || item.state === 'planned')
        : result.directives;
      return { ...result, directives: open };
    },
  },
  {
    name: 'station_record_handoff',
    description: '把人在对话里交办的事记成一条交办。面板只读展示，不接受人直接下指令 —— 所以人说完就由你记下来，然后立刻回执。',
    inputSchema: obj({
      kind: str('交办种类：' + DIRECTIVE_KINDS.join(' / ')),
      text: str('人交办的内容，尽量贴近原话'),
      space_id: str('挂到哪个事项'),
      due: str('复查日 YYYY-MM-DD'),
      level: str('公开 / 内部 / 机密'),
      client_key: str('幂等键，同一条交办重试时带同一个值'),
    }, ['kind', 'text']),
    async handler(args) {
      const config = await getConfig();
      if (config.factRoot && args.client_key && config.dataDir) {
        const existing = await lookupIdempotent(config.dataDir, args.client_key);
        if (existing) return { id: existing, dedup: true };
      }
      return writeOrQueue(config, 'directive', args, async (root) => {
        const row = await appendDirective(root, { ...args, by: 'bunny' });
        if (args.client_key && config.dataDir) await rememberIdempotent(config.dataDir, args.client_key, row.id);
        return { id: row.id, kind: row.kind, space_id: row.space_id };
      });
    },
  },
  {
    name: 'station_handoff_ack',
    description: '给一条交办回执。state 必须是 acked / planned / done / rejected。只能追加，不能改交办原文。',
    inputSchema: obj({
      directive_id: str('交办 id'),
      state: str('acked / planned / done / rejected'),
      plan: str('打算怎么做'),
      reason: str('拒绝或延后的原因'),
    }, ['directive_id', 'state']),
    async handler(args) {
      const config = await getConfig();
      const row = await appendReceipt(requireFactRoot(config), args);
      return { ok: true, receipt: row };
    },
  },
  {
    name: 'station_revoke_handoff',
    description: '人撤回了一条交办时调它。账上保留原文，只追加一条撤销记录。',
    inputSchema: obj({
      directive_id: str('交办 id'),
      reason: str('为什么撤回'),
    }, ['directive_id']),
    async handler(args) {
      const config = await getConfig();
      const row = await revokeDirective(requireFactRoot(config), args.directive_id, args.reason);
      return { ok: true, revoked: row.directive_id };
    },
  },
  {
    name: 'station_record_fact',
    description: '记一条事实（Bunny 主动记账，直接成事实，不需要人再确认）。带 space_id / task_id 就能挂到事项与任务上。',
    inputSchema: obj({
      result: str('做成了什么'),
      method: str('怎么做的'),
      item: str('事项名'),
      date: str('YYYY-MM-DD，缺省今天'),
      evidence: str('证据'),
      level: str('公开 / 内部 / 机密'),
      tags: { type: 'array', items: { type: 'string' } },
      space_id: str('归属事项 id'),
      task_id: str('归属任务 id'),
      session_id: str('会话 id'),
      artifacts: { type: 'array', items: { type: 'object' } },
      source: { type: 'object' },
      client_key: str('幂等键，同一条记账重试时带同一个值'),
    }, ['result', 'method']),
    async handler(args) {
      const config = await getConfig();
      if (config.factRoot && args.client_key && config.dataDir) {
        const existing = await lookupIdempotent(config.dataDir, args.client_key);
        if (existing) return { id: existing, dedup: true };
      }
      const outcome = await writeOrQueue(config, 'fact', args, async (root) => {
        const row = await appendFact(root, args);
        if (args.client_key && config.dataDir) await rememberIdempotent(config.dataDir, args.client_key, row.id);
        return { id: row.id, date: row.date, space_id: row.space_id, task_id: row.task_id };
      });
      return outcome;
    },
  },
  {
    name: 'station_record_action',
    description: '立一条带复查日的行动项。due 必须是 YYYY-MM-DD。',
    inputSchema: obj({
      text: str('行动项内容'),
      due: str('复查日 YYYY-MM-DD'),
      if_then: str('执行意图：如果……那么……'),
      from_review: str('来源周次，如 2026-W50'),
    }, ['text', 'due']),
    async handler(args) {
      const config = await getConfig();
      return writeOrQueue(config, 'action', args, async (root) => {
        const row = await appendAction(root, args);
        return { id: row.id, due: row.due };
      });
    },
  },
  {
    name: 'station_review_action',
    description: '复查一条行动项。review_result 必须是 有效 / 部分有效 / 无效 / 未执行。',
    inputSchema: obj({
      id: str('行动项 id'),
      review_result: str('有效 / 部分有效 / 无效 / 未执行'),
      note: str('复查备注'),
    }, ['id', 'review_result']),
    async handler(args) {
      const config = await getConfig();
      return writeOrQueue(config, 'review_action', args, async (root) => {
        const row = await reviewAction(root, args.id, args.review_result, args.note);
        return { id: row.id, action_id: row.action_id };
      });
    },
  },
  {
    name: 'station_close_review',
    description: '结一周复盘：三问必答，行动项 1–3 条且每条带复查日。',
    inputSchema: obj({
      week: str('周次，如 2026-W50'),
      q1: str('做成了什么'),
      q2: str('怎么做的'),
      q3: str('下次改什么'),
      actions: { type: 'array', items: { type: 'object' } },
    }, ['week', 'q1', 'q2', 'q3', 'actions']),
    async handler(args) {
      const config = await getConfig();
      const row = await closeReview(requireFactRoot(config), args.week, args);
      return { id: row.id, action_ids: row.actions };
    },
  },
  {
    name: 'station_register_artifact',
    description: '登记交付物路径。paths 至少一个。',
    inputSchema: obj({
      paths: { type: 'array', items: { type: 'string' } },
      kind: str('delivery / process'),
      title: str('产物标题'),
      pod: str('场景标签 id'),
      note: str('备注'),
      space_id: str('归属事项 id'),
      task_id: str('归属任务 id'),
      session_id: str('会话 id'),
    }, ['paths']),
    async handler(args) {
      const config = await getConfig();
      const paths = Array.isArray(args.paths) ? args.paths.map(String).filter(Boolean) : [];
      if (!paths.length) throw new ValidationError('ARTIFACT_PATHS_REQUIRED', '产物至少要有一个路径');
      const root = requireFactRoot(config);
      const file = factRootPaths(root).artifactIndexFile;
      await assertInsideRealpath(root, file);
      const existing = await readJsonl(file);
      const row = {
        v: 1,
        id: 'AR-' + String(existing.rows.length + 1).padStart(4, '0'),
        created_at: new Date().toISOString(),
        kind: args.kind === 'process' ? 'process' : 'delivery',
        pod: args.pod ? String(args.pod) : null,
        paths,
        source: 'bunny',
        note: args.note ? String(args.note) : null,
        title: args.title ? String(args.title) : null,
        space_id: args.space_id ? String(args.space_id) : null,
        task_id: args.task_id ? String(args.task_id) : null,
        session_id: args.session_id ? String(args.session_id) : null,
      };
      await appendJsonl(file, row);
      return { ok: true, artifact: row };
    },
  },
  {
    name: 'station_space_classify',
    description: '把一个事项归到某个分组。人定的归属不能被 Bunny 覆盖，会被拒绝。',
    inputSchema: obj({
      space_id: str('事项 id'),
      group_id: str('分组 id，传空表示清空手工归属'),
      ledger_id: str('工作空间台账行 id'),
      alias: str('显示别名'),
      note: str('备注'),
      pinned: bool('是否置顶'),
    }, ['space_id']),
    async handler(args) {
      const config = await getConfig();
      return classifySpace(requireFactRoot(config), { ...args, by: 'bunny' });
    },
  },
  {
    name: 'station_group_propose',
    description: '提议一组分组（给新用户用）。人接受后才写进配置；不要自己直接改分组配置。',
    inputSchema: obj({
      groups: { type: 'array', items: { type: 'object' } },
      reason: str('为什么这么分'),
    }, ['groups']),
    async handler(args) {
      const config = await getConfig();
      const row = await appendGroupProposal(requireFactRoot(config), { ...args, by: 'bunny' });
      return { ok: true, proposal_id: row.id, groups: row.groups.length };
    },
  },
  {
    name: 'station_snapshot_push',
    description: '推一份状态摘要：任务状态机、账本条目、待人拍板项。面板据此点亮「需要你」。',
    inputSchema: obj({
      space_id: str('只推某个事项时填'),
      tasks: { type: 'array', items: { type: 'object' } },
      ledger: { type: 'array', items: { type: 'object' } },
      needs_user: { type: 'array', items: { type: 'object' } },
      note: str('一句话说明'),
    }),
    async handler(args) {
      const config = await getConfig();
      return writeOrQueue(config, 'snapshot', args, async (root) => {
        const row = await pushStateSnapshot(root, args);
        return { ok: true, id: row.id, at: row.at, needs_user: row.needs_user.length };
      });
    },
  },
];

function toolError(text) {
  return { content: [{ type: 'text', text }], isError: true };
}

async function dispatch(method, params) {
  if (method === 'initialize') {
    return {
      protocolVersion: params.protocolVersion || PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: false } },
      serverInfo: SERVER_INFO,
    };
  }
  if (method === 'ping') return {};
  if (method === 'tools/list') {
    return { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) };
  }
  if (method === 'tools/call') {
    const tool = TOOLS.find((item) => item.name === params.name);
    if (!tool) return toolError('没有这个工具：' + params.name);
    try {
      const payload = await tool.handler(params.arguments || {});
      return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
    } catch (error) {
      return toolError('失败：' + (error && error.message ? error.message : '工具执行出错'));
    }
  }
  throw new Error('不支持的方法：' + method);
}

function write(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

async function handleLine(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (!message || message.method === undefined) return;
  if (message.id === undefined || message.id === null) return;
  try {
    write({ jsonrpc: '2.0', id: message.id, result: await dispatch(message.method, message.params || {}) });
  } catch (error) {
    write({
      jsonrpc: '2.0',
      id: message.id,
      error: { code: -32603, message: error && error.message ? error.message : '内部错误' },
    });
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let index = buffer.indexOf('\n');
  while (index >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (line) void handleLine(line);
    index = buffer.indexOf('\n');
  }
});
process.stdin.on('end', () => process.exit(0));
