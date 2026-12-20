// @ts-check
/**
 * 本地 Token 用量扫描与聚合（v2）。
 *
 * 只读数据来源：
 * 1. zcode 历史用量数据库：<home>/.zcode/cli/db/db.sqlite 的 model_usage 表
 *    （provider_id、model_id、status、started_at、各类 token 数、query_source）。
 * 2. MiniMax Code 会话消息：<home>/.minimax/v2/sessions/**\/messages.jsonl
 *    助手消息中的 model / provider / usage / timestamp。
 *
 * 计费渠道（channel）分类：
 * - 套餐（plan）：zai-api → Z.ai Coding Plan；minimax_api → MiniMax 订阅套餐；account:* → 套餐账号
 * - 官方 API Key（api-key）：deepseek（zcode 与 MiniMax Code 自定义 DeepSeek 服务商）→ DeepSeek 官方 API Key；
 *   openai → OpenAI 官方 API Key
 * - 其他服务商按来源归入通用渠道。
 *
 * 测试时可用环境变量 TOKEN_USAGE_BOARD_MCODE_DIR / TOKEN_USAGE_BOARD_ZCODE_DB 覆盖位置；
 * 页面请求不能指定任何路径。
 */
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { credentialAvailability, fetchPlanQuota, isQuotaCredential, isQuotaRegion } from './quota-service.mjs';

export const RANGE_IDS = ['all', '30d', '7d', 'today'];

const SNAPSHOT_VERSION = 2;
const SNAPSHOT_FILE = 'snapshot.json';
const QUOTA_CONFIG_FILE = 'quota-settings.json';
const CACHE_TTL_MS = 4000;
const QUOTA_CACHE_TTL_MS = 45000;
const MAX_MCODE_FILES = 4000;

const SOURCE_META = {
  mcode: { id: 'mcode', label: 'MiniMax Code', description: '本地会话记录', unitLabel: '个会话文件' },
  zcode: { id: 'zcode', label: 'zcode', description: '历史用量数据库', unitLabel: '个数据库' },
};

const CHANNEL_DEFS = {
  'zai-api': { id: 'zai-api', label: 'Z.ai Coding Plan', kind: 'plan' },
  'minimax_api': { id: 'minimax_api', label: 'MiniMax 订阅套餐', kind: 'plan' },
  'account:zai-start-plan': { id: 'account:zai-start-plan', label: 'Z.ai Start Plan', kind: 'plan' },
  'deepseek': { id: 'deepseek', label: 'DeepSeek 官方 API Key', kind: 'api-key' },
  'openai': { id: 'openai', label: 'OpenAI 官方 API Key', kind: 'api-key' },
};

const KIND_DEFS = {
  plan: { id: 'plan', label: '套餐' },
  'api-key': { id: 'api-key', label: '官方 API Key' },
  unknown: { id: 'unknown', label: '其他' },
};

const KIND_ORDER = ['plan', 'api-key', 'unknown'];

const SCENE_LABELS = {
  main_turn: '主对话',
  subagent: '子代理',
  workflow_child: '工作流子任务',
  session_title: '会话标题',
  compact: '上下文压缩',
  target_completion_verification: '目标校验',
  goal_summary_title: '目标摘要',
};

function pad2(value) {
  return String(value).padStart(2, '0');
}

function localDateKey(ms) {
  const d = new Date(ms);
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function toPositiveNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function parseUsage(value) {
  let usage = value;
  if (typeof usage === 'string') {
    try {
      usage = JSON.parse(usage);
    } catch {
      return null;
    }
  }
  return usage && typeof usage === 'object' && !Array.isArray(usage) ? usage : null;
}

function abortError() {
  const err = new Error('aborted');
  err.name = 'AbortError';
  return err;
}

function emptyStats() {
  return {
    calls: 0,
    completedCalls: 0,
    errorCalls: 0,
    cancelledCalls: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    totalTokens: 0,
  };
}

function addStats(target, record) {
  target.calls += 1;
  if (record.status === 'error') target.errorCalls += 1;
  else if (record.status === 'cancelled') target.cancelledCalls += 1;
  else target.completedCalls += 1;
  target.input += record.input;
  target.output += record.output;
  target.cacheRead += record.cacheRead;
  target.cacheWrite += record.cacheWrite;
  target.reasoning += record.reasoning;
  target.totalTokens += record.totalTokens;
}

function addStatsInto(target, source) {
  target.calls += source.calls;
  target.completedCalls += source.completedCalls;
  target.errorCalls += source.errorCalls;
  target.cancelledCalls += source.cancelledCalls;
  target.input += source.input;
  target.output += source.output;
  target.cacheRead += source.cacheRead;
  target.cacheWrite += source.cacheWrite;
  target.reasoning += source.reasoning;
  target.totalTokens += source.totalTokens;
}

function prettifyChannelName(raw) {
  return String(raw || '')
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => {
      const lower = part.toLowerCase();
      if (lower === 'zai') return 'Z.ai';
      if (lower === 'openai') return 'OpenAI';
      if (lower === 'deepseek') return 'DeepSeek';
      if (lower === 'minimax') return 'MiniMax';
      if (lower === 'api') return 'API';
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(' ');
}

function channelInfo(key) {
  if (CHANNEL_DEFS[key]) return CHANNEL_DEFS[key];
  if (key === 'unknown') return { id: 'unknown', label: '未知来源', kind: 'unknown' };
  if (key.startsWith('account:')) {
    return { id: key, label: prettifyChannelName(key.slice('account:'.length)), kind: 'plan' };
  }
  if (key.startsWith('custom:')) {
    return { id: key, label: prettifyChannelName(key.slice('custom:'.length)) + ' 自定义 API', kind: 'api-key' };
  }
  if (key.startsWith('zcode:')) {
    return { id: key, label: prettifyChannelName(key.slice('zcode:'.length)) + '（zcode）', kind: 'api-key' };
  }
  if (key.startsWith('mcode:')) {
    return { id: key, label: prettifyChannelName(key.slice('mcode:'.length)) + '（MiniMax Code）', kind: 'api-key' };
  }
  return { id: key, label: key, kind: 'unknown' };
}

function channelKeyFor(source, providerRaw) {
  const provider = String(providerRaw || '').trim();
  const lower = provider.toLowerCase();
  if (source === 'mcode') {
    if (lower === 'minimax_api') return 'minimax_api';
    if (lower === 'custom_provider:deepseek') return 'deepseek';
    if (lower.startsWith('custom_provider:')) return 'custom:' + lower.slice('custom_provider:'.length);
    if (lower) return 'mcode:' + lower;
    return 'unknown';
  }
  if (lower === 'zai-api') return 'zai-api';
  if (lower === 'deepseek') return 'deepseek';
  if (lower === 'openai') return 'openai';
  if (lower.startsWith('account:')) return lower;
  if (lower) return 'zcode:' + lower;
  return 'unknown';
}

function normalizeModelKey(rawName) {
  return String(rawName || '').trim().toLowerCase().replace(/\s+/g, ' ') || 'unknown';
}

function providerLabel(raw) {
  let value = String(raw || '').trim();
  if (value.startsWith('custom_provider:')) value = value.slice('custom_provider:'.length);
  if (!value) return '未知来源';
  const known = { minimax_api: 'MiniMax API', deepseek: 'DeepSeek', 'zai-api': 'Z.ai', openai: 'OpenAI' };
  const lower = value.toLowerCase();
  return known[lower] || value;
}

function pickDisplayName(rawCounts) {
  let best = null;
  let bestCount = -1;
  for (const [raw, count] of rawCounts) {
    const name = raw.trim();
    if (!name) continue;
    if (count > bestCount || (count === bestCount && best !== null && name < best)) {
      best = name;
      bestCount = count;
    }
  }
  return best || '';
}

function resolvePaths(env) {
  const home = homedir();
  const pick = (name, fallback) => {
    const raw = env && typeof env[name] === 'string' ? env[name].trim() : '';
    return raw || fallback;
  };
  return {
    mcode: pick('TOKEN_USAGE_BOARD_MCODE_DIR', join(home, '.minimax', 'v2', 'sessions')),
    zcodeDb: pick('TOKEN_USAGE_BOARD_ZCODE_DB', join(home, '.zcode', 'cli', 'db', 'db.sqlite')),
  };
}

// ---------- MiniMax Code 会话记录 ----------

async function listMcodeFiles(root) {
  let info;
  try {
    info = await stat(root);
  } catch (err) {
    if (err && err.code === 'ENOENT') return { missing: true, files: [] };
    throw err;
  }
  if (!info.isDirectory()) return { missing: true, files: [] };
  const files = [];
  const stack = [root];
  while (stack.length > 0 && files.length < MAX_MCODE_FILES) {
    const dir = stack.pop();
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (entry.name === 'reports' || entry.name === 'tool-outputs') continue;
        stack.push(join(dir, entry.name));
      } else if (entry.isFile() && entry.name === 'messages.jsonl') {
        files.push(join(dir, entry.name));
        if (files.length >= MAX_MCODE_FILES) break;
      }
    }
  }
  files.sort();
  return { missing: false, files };
}

function parseMcodeLine(line) {
  let row;
  try {
    row = JSON.parse(line);
  } catch {
    return null;
  }
  const message = row && row.message;
  if (!message || message.role !== 'assistant') return null;
  const usage = parseUsage(message.usage);
  if (!usage) return null;
  const ts = Number(message.timestamp);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  const input = toPositiveNumber(usage.input);
  const output = toPositiveNumber(usage.output);
  const cacheRead = toPositiveNumber(usage.cacheRead);
  const cacheWrite = toPositiveNumber(usage.cacheWrite);
  const declaredTotal = Number(usage.totalTokens);
  const totalTokens = Number.isFinite(declaredTotal) && declaredTotal > 0
    ? declaredTotal
    : input + output + cacheRead + cacheWrite;
  const modelRaw = typeof message.model === 'string' ? message.model.trim() : '';
  const provider = typeof message.provider === 'string' ? message.provider.trim() : '';
  const id = typeof row.message_id === 'string' && row.message_id ? row.message_id : '';
  return {
    dedupeKey: id ? 'm:' + id : null,
    ts,
    modelRaw,
    provider,
    channelKey: channelKeyFor('mcode', provider),
    status: 'completed',
    querySource: '',
    input,
    output,
    cacheRead,
    cacheWrite,
    reasoning: 0,
    totalTokens,
  };
}

async function scanMcode(root, signal) {
  const meta = SOURCE_META.mcode;
  let listed;
  try {
    listed = await listMcodeFiles(root);
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    return {
      source: { ...meta, ok: false, missing: false, units: 0, records: 0, duplicates: 0, sessions: 0, fileErrors: 0, error: 'list_failed' },
      records: [],
    };
  }
  if (listed.missing) {
    return {
      source: { ...meta, ok: false, missing: true, units: 0, records: 0, duplicates: 0, sessions: 0, fileErrors: 0, error: null },
      records: [],
    };
  }
  const seen = new Set();
  const records = [];
  let duplicates = 0;
  let fileErrors = 0;
  for (const file of listed.files) {
    if (signal && signal.aborted) throw abortError();
    const stream = createReadStream(file, { encoding: 'utf8' });
    const rl = createInterface({ input: stream, crlfDelay: Infinity });
    try {
      for await (let line of rl) {
        if (signal && signal.aborted) throw abortError();
        if (!line) continue;
        if (line.charCodeAt(0) === 0xfeff) line = line.slice(1);
        if (!line.trim()) continue;
        const record = parseMcodeLine(line);
        if (!record) continue;
        if (record.dedupeKey) {
          if (seen.has(record.dedupeKey)) {
            duplicates += 1;
            continue;
          }
          seen.add(record.dedupeKey);
        }
        records.push({
          source: 'mcode',
          ts: record.ts,
          modelRaw: record.modelRaw,
          provider: record.provider,
          channelKey: record.channelKey,
          status: record.status,
          querySource: record.querySource,
          input: record.input,
          output: record.output,
          cacheRead: record.cacheRead,
          cacheWrite: record.cacheWrite,
          reasoning: record.reasoning,
          totalTokens: record.totalTokens,
        });
      }
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      fileErrors += 1;
    } finally {
      rl.close();
      stream.destroy();
    }
  }
  const readFailed = fileErrors > 0 && records.length === 0;
  return {
    source: {
      ...meta,
      ok: !readFailed,
      missing: false,
      units: listed.files.length,
      records: records.length,
      duplicates,
      sessions: listed.files.length,
      fileErrors,
      error: readFailed ? 'read_failed' : null,
    },
    records,
  };
}

// ---------- zcode 历史用量数据库 ----------

function normalizeZcodeRow(row) {
  const ts = Number(row.started_at);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  // input_tokens 含缓存读取；拆成「非缓存输入 + 缓存读取」，使各渠道口径一致。
  const rawInput = toPositiveNumber(row.input_tokens);
  const cacheRead = Math.min(toPositiveNumber(row.cache_read_input_tokens), rawInput);
  const input = Math.max(0, rawInput - cacheRead);
  const output = toPositiveNumber(row.output_tokens);
  const cacheWrite = toPositiveNumber(row.cache_creation_input_tokens);
  const reasoning = toPositiveNumber(row.reasoning_tokens);
  const declaredTotal = Number(row.computed_total_tokens);
  const totalTokens = Number.isFinite(declaredTotal) && declaredTotal > 0
    ? declaredTotal
    : input + cacheRead + output + cacheWrite;
  const statusRaw = String(row.status || '').toLowerCase();
  const status = statusRaw === 'error' ? 'error' : statusRaw === 'cancelled' ? 'cancelled' : 'completed';
  const provider = typeof row.provider_id === 'string' ? row.provider_id.trim() : '';
  const modelRaw = typeof row.model_id === 'string' ? row.model_id.trim() : '';
  const querySource = typeof row.query_source === 'string' ? row.query_source.trim() : '';
  return {
    ts,
    modelRaw,
    provider,
    channelKey: channelKeyFor('zcode', provider),
    status,
    querySource,
    input,
    output,
    cacheRead,
    cacheWrite,
    reasoning,
    totalTokens,
  };
}

async function scanZcodeDatabase(dbPath, signal) {
  const meta = SOURCE_META.zcode;
  let info;
  try {
    info = await stat(dbPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return {
        source: { ...meta, ok: false, missing: true, units: 0, records: 0, duplicates: 0, sessions: 0, fileErrors: 0, error: null },
        records: [],
      };
    }
    return {
      source: { ...meta, ok: false, missing: false, units: 0, records: 0, duplicates: 0, sessions: 0, fileErrors: 0, error: 'list_failed' },
      records: [],
    };
  }
  if (!info.isFile()) {
    return {
      source: { ...meta, ok: false, missing: true, units: 0, records: 0, duplicates: 0, sessions: 0, fileErrors: 0, error: null },
      records: [],
    };
  }
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const statement = db.prepare(
      'SELECT id, provider_id, model_id, status, started_at, input_tokens, output_tokens, reasoning_tokens, ' +
        'cache_creation_input_tokens, cache_read_input_tokens, computed_total_tokens, query_source, session_id ' +
        'FROM model_usage'
    );
    const seen = new Set();
    const sessions = new Set();
    const records = [];
    let duplicates = 0;
    for (const row of statement.iterate()) {
      if (signal && signal.aborted) throw abortError();
      const id = typeof row.id === 'string' && row.id ? row.id : '';
      if (id) {
        if (seen.has(id)) {
          duplicates += 1;
          continue;
        }
        seen.add(id);
      }
      if (typeof row.session_id === 'string' && row.session_id) sessions.add(row.session_id);
      const record = normalizeZcodeRow(row);
      if (!record) continue;
      records.push({ source: 'zcode', ...record });
    }
    return {
      source: {
        ...meta,
        ok: true,
        missing: false,
        units: 1,
        records: records.length,
        duplicates,
        sessions: sessions.size,
        fileErrors: 0,
        error: null,
      },
      records,
    };
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    return {
      source: { ...meta, ok: false, missing: false, units: 1, records: 0, duplicates: 0, sessions: 0, fileErrors: 1, error: 'read_failed' },
      records: [],
    };
  } finally {
    try {
      if (db) db.close();
    } catch {
      // 关闭失败不影响本次结果
    }
  }
}

// ---------- 扫描与聚合 ----------

async function scanAll({ env, signal }) {
  const startedAt = Date.now();
  const paths = resolvePaths(env);
  const mcode = await scanMcode(paths.mcode, signal);
  const zcode = await scanZcodeDatabase(paths.zcodeDb, signal);
  const records = [...mcode.records, ...zcode.records];
  records.sort((a, b) => a.ts - b.ts);
  return {
    records,
    sources: [mcode.source, zcode.source],
    scanDurationMs: Date.now() - startedAt,
  };
}

function resolveRangeWindow(range, now) {
  const todayKey = localDateKey(now);
  if (range === 'today') return { fromKey: todayKey, toKey: todayKey };
  if (range === '7d' || range === '30d') {
    const daysBack = range === '7d' ? 6 : 29;
    const start = new Date(now);
    start.setHours(12, 0, 0, 0);
    start.setDate(start.getDate() - daysBack);
    return { fromKey: localDateKey(start.getTime()), toKey: todayKey };
  }
  return null;
}

function buildSnapshot(scan, range, generatedAt) {
  const safeRange = RANGE_IDS.includes(range) ? range : 'all';
  const todayKey = localDateKey(generatedAt);
  const window = resolveRangeWindow(safeRange, generatedAt);

  // 第一遍：全量记录，用来固定渠道颜色序号与模型显示名，避免切换时间范围时颜色或名称跳变。
  const channelAllTotals = new Map();
  const entityMeta = new Map();
  let firstDate = null;
  let lastDate = null;
  for (const record of scan.records) {
    const dateKey = localDateKey(record.ts);
    if (!firstDate || dateKey < firstDate) firstDate = dateKey;
    if (!lastDate || dateKey > lastDate) lastDate = dateKey;
    channelAllTotals.set(record.channelKey, (channelAllTotals.get(record.channelKey) || 0) + record.totalTokens);
    const modelKey = normalizeModelKey(record.modelRaw);
    const entityKey = record.channelKey + '|' + modelKey;
    let meta = entityMeta.get(entityKey);
    if (!meta) {
      meta = { rawCounts: new Map(), totalTokens: 0 };
      entityMeta.set(entityKey, meta);
    }
    const rawName = (record.modelRaw || '').trim();
    meta.rawCounts.set(rawName, (meta.rawCounts.get(rawName) || 0) + 1);
    meta.totalTokens += record.totalTokens;
  }
  const channelOrder = [...channelAllTotals.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map((entry) => entry[0]);
  const channelColorMap = new Map(channelOrder.map((key, index) => [key, index]));

  // 第二遍：仅所选时间范围。
  const totals = emptyStats();
  const channelMap = new Map();
  const entityMap = new Map();
  const dayMap = new Map();

  for (const record of scan.records) {
    const dateKey = localDateKey(record.ts);
    if (window && (dateKey < window.fromKey || dateKey > window.toKey)) continue;

    const modelKey = normalizeModelKey(record.modelRaw);
    const entityKey = record.channelKey + '|' + modelKey;

    addStats(totals, record);

    let channel = channelMap.get(record.channelKey);
    if (!channel) {
      const info = channelInfo(record.channelKey);
      channel = {
        key: record.channelKey,
        label: info.label,
        kind: info.kind,
        colorIndex: channelColorMap.has(record.channelKey) ? channelColorMap.get(record.channelKey) : 0,
        ...emptyStats(),
        modelKeys: new Set(),
      };
      channelMap.set(record.channelKey, channel);
    }
    addStats(channel, record);
    channel.modelKeys.add(modelKey);

    let entity = entityMap.get(entityKey);
    if (!entity) {
      entity = {
        key: entityKey,
        channelKey: record.channelKey,
        modelKey,
        ...emptyStats(),
        firstUsedAt: record.ts,
        lastUsedAt: record.ts,
      };
      entityMap.set(entityKey, entity);
    }
    addStats(entity, record);
    if (record.ts < entity.firstUsedAt) entity.firstUsedAt = record.ts;
    if (record.ts > entity.lastUsedAt) entity.lastUsedAt = record.ts;

    let day = dayMap.get(dateKey);
    if (!day) {
      day = { date: dateKey, ...emptyStats(), channels: new Map(), scenes: new Map() };
      dayMap.set(dateKey, day);
    }
    addStats(day, record);
    let dayChannel = day.channels.get(record.channelKey);
    if (!dayChannel) {
      dayChannel = { calls: 0, totalTokens: 0 };
      day.channels.set(record.channelKey, dayChannel);
    }
    dayChannel.calls += 1;
    dayChannel.totalTokens += record.totalTokens;
    if (record.querySource) {
      let scene = day.scenes.get(record.querySource);
      if (!scene) {
        scene = { calls: 0, totalTokens: 0 };
        day.scenes.set(record.querySource, scene);
      }
      scene.calls += 1;
      scene.totalTokens += record.totalTokens;
    }
  }

  const channels = [...channelMap.values()]
    .map((channel) => ({
      key: channel.key,
      label: channel.label,
      kind: channel.kind,
      colorIndex: channel.colorIndex,
      calls: channel.calls,
      completedCalls: channel.completedCalls,
      errorCalls: channel.errorCalls,
      cancelledCalls: channel.cancelledCalls,
      input: channel.input,
      output: channel.output,
      cacheRead: channel.cacheRead,
      cacheWrite: channel.cacheWrite,
      reasoning: channel.reasoning,
      totalTokens: channel.totalTokens,
      modelCount: channel.modelKeys.size,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens || b.calls - a.calls || a.key.localeCompare(b.key));

  const models = [...entityMap.values()]
    .map((entity) => {
      const channel = channelMap.get(entity.channelKey);
      const meta = entityMeta.get(entity.key);
      const promptTokens = entity.input + entity.cacheRead;
      const cacheHitRate = promptTokens > 0 ? Math.round((entity.cacheRead / promptTokens) * 1000) / 10 : null;
      return {
        key: entity.key,
        channelKey: entity.channelKey,
        channelLabel: channel ? channel.label : entity.channelKey,
        channelKind: channel ? channel.kind : 'unknown',
        colorIndex: channel ? channel.colorIndex : 0,
        modelKey: entity.modelKey,
        name: pickDisplayName(meta ? meta.rawCounts : new Map()) || '未知模型',
        calls: entity.calls,
        completedCalls: entity.completedCalls,
        errorCalls: entity.errorCalls,
        cancelledCalls: entity.cancelledCalls,
        input: entity.input,
        output: entity.output,
        cacheRead: entity.cacheRead,
        cacheWrite: entity.cacheWrite,
        reasoning: entity.reasoning,
        totalTokens: entity.totalTokens,
        cacheHitRate,
        firstUsedAt: entity.firstUsedAt,
        lastUsedAt: entity.lastUsedAt,
      };
    })
    .sort((a, b) => b.totalTokens - a.totalTokens || b.calls - a.calls || a.key.localeCompare(b.key));

  const billing = KIND_ORDER.map((kind) => {
    const list = channels.filter((channel) => channel.kind === kind);
    if (list.length === 0) return null;
    const stats = emptyStats();
    for (const channel of list) addStatsInto(stats, channel);
    return {
      kind,
      label: KIND_DEFS[kind].label,
      ...stats,
      channels: list.map((channel) => ({ key: channel.key, label: channel.label, totalTokens: channel.totalTokens, calls: channel.calls })),
    };
  }).filter(Boolean);

  const deepseekEntities = models.filter((model) => model.modelKey.includes('deepseek'));
  let deepseek = null;
  if (deepseekEntities.length > 0) {
    const totalsDs = emptyStats();
    for (const entity of deepseekEntities) addStatsInto(totalsDs, entity);
    const groups = KIND_ORDER.map((kind) => {
      const list = deepseekEntities.filter((entity) => entity.channelKind === kind);
      if (list.length === 0) return null;
      const stats = emptyStats();
      for (const entity of list) addStatsInto(stats, entity);
      return {
        kind,
        label: kind === 'plan' ? '通过套餐' : kind === 'api-key' ? '通过官方 API Key' : '通过其他渠道',
        kindLabel: KIND_DEFS[kind].label,
        ...stats,
        channels: [...new Set(list.map((entity) => entity.channelLabel))],
        models: [...new Set(list.map((entity) => entity.name))],
      };
    }).filter(Boolean);
    deepseek = {
      ...totalsDs,
      groups,
      entities: deepseekEntities.map((entity) => ({
        key: entity.key,
        name: entity.name,
        channelKey: entity.channelKey,
        channelLabel: entity.channelLabel,
        channelKind: entity.channelKind,
        colorIndex: entity.colorIndex,
        totalTokens: entity.totalTokens,
        calls: entity.calls,
      })),
    };
  }

  const days = [...dayMap.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((day) => ({
      date: day.date,
      calls: day.calls,
      completedCalls: day.completedCalls,
      errorCalls: day.errorCalls,
      cancelledCalls: day.cancelledCalls,
      input: day.input,
      output: day.output,
      cacheRead: day.cacheRead,
      cacheWrite: day.cacheWrite,
      reasoning: day.reasoning,
      totalTokens: day.totalTokens,
      channels: Object.fromEntries(
        [...day.channels.entries()].map(([key, stats]) => [key, { calls: stats.calls, totalTokens: stats.totalTokens }])
      ),
      scenes: Object.fromEntries(
        [...day.scenes.entries()].map(([key, stats]) => [key, { calls: stats.calls, totalTokens: stats.totalTokens }])
      ),
    }));

  const sceneMap = new Map();
  for (const day of dayMap.values()) {
    for (const [key, stats] of day.scenes) {
      let scene = sceneMap.get(key);
      if (!scene) {
        scene = { key, label: SCENE_LABELS[key] || key, calls: 0, totalTokens: 0 };
        sceneMap.set(key, scene);
      }
      scene.calls += stats.calls;
      scene.totalTokens += stats.totalTokens;
    }
  }
  const scenes = [...sceneMap.values()].sort(
    (a, b) => b.calls - a.calls || b.totalTokens - a.totalTokens || a.key.localeCompare(b.key)
  );

  return {
    version: SNAPSHOT_VERSION,
    ok: true,
    range: safeRange,
    generatedAt,
    today: todayKey,
    scanDurationMs: scan.scanDurationMs,
    stale: false,
    totals,
    models,
    channels,
    billing,
    deepseek,
    days,
    scenes,
    sources: scan.sources,
    coverage: {
      scannedRecords: scan.records.length,
      firstDate,
      lastDate,
    },
    windows: window ? { from: window.fromKey, to: window.toKey } : null,
  };
}

async function writeSnapshot(dataDir, snapshot) {
  if (!dataDir) return;
  await mkdir(dataDir, { recursive: true });
  const target = join(dataDir, SNAPSHOT_FILE);
  const temp = join(dataDir, SNAPSHOT_FILE + '.' + process.pid + '.' + Date.now() + '.tmp');
  await writeFile(temp, JSON.stringify(snapshot), { encoding: 'utf8' });
  await rename(temp, target);
}

async function readSnapshot(dataDir) {
  if (!dataDir) return null;
  try {
    const text = await readFile(join(dataDir, SNAPSHOT_FILE), 'utf8');
    const data = JSON.parse(text);
    if (
      data &&
      data.version === SNAPSHOT_VERSION &&
      data.ok === true &&
      data.totals &&
      Array.isArray(data.models) &&
      Array.isArray(data.channels) &&
      Array.isArray(data.days)
    ) {
      return data;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * @param {{ dataDir?: string, env?: NodeJS.ProcessEnv, logger?: { info?: Function, warn?: Function } | null }} options
 */
export function createUsageService(options) {
  const opts = options || {};
  const env = opts.env || process.env;
  const dataDir = opts.dataDir || '';
  const logger = opts.logger || null;

  let cache = null;
  let inflight = null;
  let quotaCache = null;
  let quotaInflight = null;
  let quotaConfigCache = null;

  async function loadQuotaConfig() {
    if (quotaConfigCache) return quotaConfigCache;
    let loaded = null;
    try {
      const text = await readFile(join(dataDir, QUOTA_CONFIG_FILE), 'utf8');
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') {
        loaded = {
          enabled: parsed.enabled === true,
          credential: isQuotaCredential(parsed.credential) ? parsed.credential : '',
          region: isQuotaRegion(parsed.region) ? parsed.region : '',
        };
      }
    } catch {
      loaded = null;
    }
    const config = loaded || { enabled: false, credential: '', region: '' };
    if (config.enabled && (!config.credential || !config.region)) config.enabled = false;
    quotaConfigCache = config;
    return config;
  }

  async function writeQuotaConfig(config) {
    quotaConfigCache = config;
    if (!dataDir) return config;
    try {
      await mkdir(dataDir, { recursive: true });
      const target = join(dataDir, QUOTA_CONFIG_FILE);
      const temp = target + '.' + process.pid + '.' + Date.now() + '.tmp';
      await writeFile(temp, JSON.stringify(config, null, 2), 'utf8');
      await rename(temp, target);
    } catch (err) {
      if (logger && typeof logger.warn === 'function') {
        logger.warn('quota.config.write_failed', { code: (err && err.code) || 'write_failed' });
      }
    }
    return config;
  }

  async function updateQuotaConfig(input) {
    const request = input && typeof input === 'object' ? input : {};
    const current = await loadQuotaConfig();
    const enabled = request.enabled === true;
    const credential = isQuotaCredential(request.credential) ? request.credential : '';
    const region = isQuotaRegion(request.region) ? request.region : '';
    if (enabled && (!credential || !region)) {
      const err = new Error('开启实时套餐额度前需要先选择凭据和站点。');
      err.code = 'INVALID_ARGUMENTS';
      throw err;
    }
    const next = {
      enabled,
      credential: credential || (enabled ? '' : current.credential),
      region: region || (enabled ? '' : current.region),
    };
    await writeQuotaConfig(next);
    quotaCache = null;
    quotaInflight = null;
    return next;
  }

  async function ensureScan(fresh, signal) {
    if (!fresh && cache && Date.now() - cache.at <= CACHE_TTL_MS) {
      return { scan: cache.scan, at: cache.at, isNew: false };
    }
    if (inflight) {
      const entry = await inflight;
      return { scan: entry.scan, at: entry.at, isNew: false };
    }
    inflight = (async () => {
      const scan = await scanAll({ env, signal });
      const at = Date.now();
      cache = { scan, at };
      return { scan, at };
    })().finally(() => {
      inflight = null;
    });
    const entry = await inflight;
    return { scan: entry.scan, at: entry.at, isNew: true };
  }

  async function getQuota(fresh, signal, config) {
    if (!config.enabled) {
      return { ok: false, reason: 'disabled', message: '实时套餐额度未开启', fetchedAt: Date.now() };
    }
    const configKey = config.credential + '|' + config.region;
    if (!fresh && quotaCache && quotaCache.key === configKey && Date.now() - quotaCache.at <= QUOTA_CACHE_TTL_MS) {
      return quotaCache.value;
    }
    if (quotaInflight && quotaInflight.key === configKey) return quotaInflight.promise;
    const promise = fetchPlanQuota({ env, credential: config.credential, region: config.region, signal })
      .catch(() => ({ ok: false, reason: 'unexpected', message: '额度查询失败', fetchedAt: Date.now() }))
      .then((value) => {
        quotaCache = { at: Date.now(), value, key: configKey };
        if (quotaInflight && quotaInflight.promise === promise) quotaInflight = null;
        return value;
      });
    quotaInflight = { key: configKey, promise };
    return promise;
  }

  async function buildQuotaConfigInfo(config) {
    const available = await credentialAvailability(env);
    return {
      enabled: config.enabled,
      credential: config.credential,
      region: config.region,
      available,
    };
  }

  async function persistSnapshot(scan, at, quota, quotaConfig) {
    try {
      const snapshot = buildSnapshot(scan, 'all', at);
      snapshot.quota = quota;
      snapshot.quotaConfig = quotaConfig;
      await writeSnapshot(dataDir, snapshot);
    } catch (err) {
      if (logger && typeof logger.warn === 'function') {
        logger.warn('usage.snapshot.write_failed', { code: (err && err.code) || 'write_failed' });
      }
    }
  }

  async function getSnapshot(input) {
    const request = input || {};
    const range = RANGE_IDS.includes(request.range) ? request.range : 'all';
    const fresh = request.fresh === true;
    try {
      const entry = await ensureScan(fresh, request.signal);
      const config = await loadQuotaConfig();
      const quota = await getQuota(fresh, request.signal, config);
      const quotaConfig = await buildQuotaConfigInfo(config);
      if (entry.isNew) await persistSnapshot(entry.scan, entry.at, quota, quotaConfig);
      const snapshot = buildSnapshot(entry.scan, range, entry.at);
      snapshot.quota = quota;
      snapshot.quotaConfig = quotaConfig;
      return snapshot;
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      const fallback = await readSnapshot(dataDir);
      if (fallback) {
        fallback.stale = true;
        return fallback;
      }
      throw err;
    }
  }

  return { getSnapshot, updateQuotaConfig };
}
