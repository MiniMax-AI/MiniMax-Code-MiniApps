// @ts-check
/**
 * 本地 Token 用量扫描与聚合。
 *
 * 只读数据来源：
 * 1. MiniMax Code 会话消息：<home>/.minimax/v2/sessions/**\/messages.jsonl
 *    助手消息中的 model / provider / usage / timestamp。
 * 2. zcode 模型调用日志：<home>/.zcode/cli/rollout/model-io-*.jsonl
 *    记录中的 model.{modelId,providerId} / response.usage / completedAt。
 *
 * 测试时可用环境变量 TOKEN_USAGE_BOARD_MCODE_DIR / TOKEN_USAGE_BOARD_ZCODE_DIR 覆盖目录；
 * 页面请求不能指定任何路径。
 */
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

export const RANGE_IDS = ['all', '7d', 'today'];

const CACHE_TTL_MS = 4000;
const MAX_MCODE_FILES = 4000;
const MAX_ZCODE_FILES = 400;
const SNAPSHOT_FILE = 'snapshot.json';

const SOURCE_META = {
  mcode: { id: 'mcode', label: 'MiniMax Code', description: '本地会话记录' },
  zcode: { id: 'zcode', label: 'zcode', description: '模型调用日志' },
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
  return { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
}

function addStats(target, record) {
  target.calls += 1;
  target.input += record.input;
  target.output += record.output;
  target.cacheRead += record.cacheRead;
  target.cacheWrite += record.cacheWrite;
  target.totalTokens += record.totalTokens;
}

function resolveRoots(env) {
  const home = homedir();
  const pick = (name, fallback) => {
    const raw = env && typeof env[name] === 'string' ? env[name].trim() : '';
    return raw || fallback;
  };
  return {
    mcode: pick('TOKEN_USAGE_BOARD_MCODE_DIR', join(home, '.minimax', 'v2', 'sessions')),
    zcode: pick('TOKEN_USAGE_BOARD_ZCODE_DIR', join(home, '.zcode', 'cli', 'rollout')),
  };
}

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

async function listZcodeFiles(root) {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === 'ENOENT') return { missing: true, files: [] };
    throw err;
  }
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.startsWith('model-io-') && entry.name.endsWith('.jsonl'))
    .map((entry) => join(root, entry.name))
    .sort()
    .slice(0, MAX_ZCODE_FILES);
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
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens,
  };
}

function parseZcodeLine(line) {
  let row;
  try {
    row = JSON.parse(line);
  } catch {
    return null;
  }
  const usage = row && row.response && row.response.usage;
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null;
  const ts = Date.parse(row.completedAt);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  // zcode 的 inputTokens 含缓存读取，这里折算为「非缓存输入」，与 MiniMax Code 口径一致。
  const rawInput = toPositiveNumber(usage.inputTokens);
  const output = toPositiveNumber(usage.outputTokens);
  const cacheRead = Math.min(toPositiveNumber(usage.cacheReadTokens), rawInput);
  const cacheWrite = toPositiveNumber(usage.cacheWriteTokens);
  const input = Math.max(0, rawInput - cacheRead);
  const declaredTotal = Number(usage.totalTokens);
  const normalizedTotal = input + cacheRead + output + cacheWrite;
  const totalTokens = Number.isFinite(declaredTotal) && declaredTotal > 0 ? declaredTotal : normalizedTotal;
  const modelRaw =
    (row.model && typeof row.model.modelId === 'string' && row.model.modelId.trim()) ||
    (row.response && typeof row.response.modelId === 'string' && row.response.modelId.trim()) ||
    '';
  const provider = row.model && typeof row.model.providerId === 'string' ? row.model.providerId.trim() : '';
  const requestId = typeof row.requestId === 'string' && row.requestId ? row.requestId : '';
  const attempt = Number.isFinite(Number(row.attempt)) ? Number(row.attempt) : 1;
  return {
    dedupeKey: requestId ? 'z:' + requestId + ':' + attempt : null,
    ts,
    modelRaw,
    provider,
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens,
  };
}

async function scanFiles(sourceId, files, parser, signal) {
  const seen = new Set();
  const records = [];
  let duplicates = 0;
  let fileErrors = 0;
  for (const file of files) {
    if (signal && signal.aborted) throw abortError();
    const stream = createReadStream(file, { encoding: 'utf8' });
    const rl = createInterface({ input: stream, crlfDelay: Infinity });
    try {
      for await (let line of rl) {
        if (signal && signal.aborted) throw abortError();
        if (!line) continue;
        if (line.charCodeAt(0) === 0xfeff) line = line.slice(1);
        if (!line.trim()) continue;
        const record = parser(line);
        if (!record) continue;
        if (record.dedupeKey) {
          if (seen.has(record.dedupeKey)) {
            duplicates += 1;
            continue;
          }
          seen.add(record.dedupeKey);
        }
        records.push({
          source: sourceId,
          ts: record.ts,
          modelRaw: record.modelRaw,
          provider: record.provider,
          input: record.input,
          output: record.output,
          cacheRead: record.cacheRead,
          cacheWrite: record.cacheWrite,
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
  return { records, duplicates, fileErrors };
}

async function scanSource({ sourceId, root, listFiles, parser, signal }) {
  const meta = SOURCE_META[sourceId];
  let listed;
  try {
    listed = await listFiles(root);
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    return {
      source: { ...meta, ok: false, missing: false, files: 0, records: 0, duplicates: 0, fileErrors: 0, error: 'list_failed' },
      records: [],
    };
  }
  if (listed.missing) {
    return {
      source: { ...meta, ok: false, missing: true, files: 0, records: 0, duplicates: 0, fileErrors: 0, error: null },
      records: [],
    };
  }
  const result = await scanFiles(sourceId, listed.files, parser, signal);
  const readFailed = result.fileErrors > 0 && result.records.length === 0;
  return {
    source: {
      ...meta,
      ok: !readFailed,
      missing: false,
      files: listed.files.length,
      records: result.records.length,
      duplicates: result.duplicates,
      fileErrors: result.fileErrors,
      error: readFailed ? 'read_failed' : null,
    },
    records: result.records,
  };
}

async function scanAll({ env, signal }) {
  const startedAt = Date.now();
  const roots = resolveRoots(env);
  const mcode = await scanSource({ sourceId: 'mcode', root: roots.mcode, listFiles: listMcodeFiles, parser: parseMcodeLine, signal });
  const zcode = await scanSource({ sourceId: 'zcode', root: roots.zcode, listFiles: listZcodeFiles, parser: parseZcodeLine, signal });
  const records = [...mcode.records, ...zcode.records];
  records.sort((a, b) => a.ts - b.ts);
  return {
    records,
    sources: [mcode.source, zcode.source],
    scannedAt: Date.now(),
    scanDurationMs: Date.now() - startedAt,
  };
}

function providerLabel(raw) {
  let value = String(raw || '').trim();
  if (value.startsWith('custom_provider:')) value = value.slice('custom_provider:'.length);
  if (!value) return '未知来源';
  const known = { minimax_api: 'MiniMax API', deepseek: 'DeepSeek' };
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

function normalizeModelKey(rawName) {
  return String(rawName || '').trim().toLowerCase().replace(/\s+/g, ' ') || 'unknown';
}

function resolveRangeWindow(range, now) {
  const todayKey = localDateKey(now);
  if (range === 'today') return { fromKey: todayKey, toKey: todayKey };
  if (range === '7d') {
    const start = new Date(now);
    start.setHours(12, 0, 0, 0);
    start.setDate(start.getDate() - 6);
    return { fromKey: localDateKey(start.getTime()), toKey: todayKey };
  }
  return null;
}

function buildSnapshot(scan, range, generatedAt) {
  const safeRange = RANGE_IDS.includes(range) ? range : 'all';
  const todayKey = localDateKey(generatedAt);
  const window = resolveRangeWindow(safeRange, generatedAt);
  const totals = emptyStats();
  const modelMap = new Map();
  const dayMap = new Map();
  const metaMap = new Map();
  let firstDate = null;
  let lastDate = null;

  // 第一遍：全量记录，用来固定模型显示名与颜色序号，避免切换时间范围时名称或颜色跳变。
  for (const record of scan.records) {
    const dateKey = localDateKey(record.ts);
    if (!firstDate || dateKey < firstDate) firstDate = dateKey;
    if (!lastDate || dateKey > lastDate) lastDate = dateKey;
    const rawName = (record.modelRaw || '').trim();
    const key = normalizeModelKey(rawName);
    let meta = metaMap.get(key);
    if (!meta) {
      meta = { rawCounts: new Map(), totalTokens: 0 };
      metaMap.set(key, meta);
    }
    meta.rawCounts.set(rawName, (meta.rawCounts.get(rawName) || 0) + 1);
    meta.totalTokens += record.totalTokens;
  }
  const metaOrder = [...metaMap.entries()]
    .sort((a, b) => b[1].totalTokens - a[1].totalTokens || a[0].localeCompare(b[0]))
    .map((entry) => entry[0]);
  const colorIndexMap = new Map(metaOrder.map((key, index) => [key, index]));

  // 第二遍：仅所选时间范围。
  for (const record of scan.records) {
    const dateKey = localDateKey(record.ts);
    if (window && (dateKey < window.fromKey || dateKey > window.toKey)) continue;

    const key = normalizeModelKey(record.modelRaw);
    let model = modelMap.get(key);
    if (!model) {
      model = {
        key,
        ...emptyStats(),
        firstUsedAt: null,
        lastUsedAt: null,
        tools: new Map(),
      };
      modelMap.set(key, model);
    }
    addStats(model, record);
    if (model.firstUsedAt === null || record.ts < model.firstUsedAt) model.firstUsedAt = record.ts;
    if (model.lastUsedAt === null || record.ts > model.lastUsedAt) model.lastUsedAt = record.ts;

    let tool = model.tools.get(record.source);
    if (!tool) {
      tool = { id: record.source, calls: 0, totalTokens: 0, providers: new Map() };
      model.tools.set(record.source, tool);
    }
    tool.calls += 1;
    tool.totalTokens += record.totalTokens;
    const providerRaw = record.provider || '';
    let provider = tool.providers.get(providerRaw);
    if (!provider) {
      provider = { key: providerRaw, calls: 0, totalTokens: 0 };
      tool.providers.set(providerRaw, provider);
    }
    provider.calls += 1;
    provider.totalTokens += record.totalTokens;

    addStats(totals, record);

    let day = dayMap.get(dateKey);
    if (!day) {
      day = { date: dateKey, ...emptyStats(), models: new Map() };
      dayMap.set(dateKey, day);
    }
    addStats(day, record);
    let dayModel = day.models.get(key);
    if (!dayModel) {
      dayModel = emptyStats();
      day.models.set(key, dayModel);
    }
    addStats(dayModel, record);
  }

  const models = [...modelMap.values()]
    .map((model) => ({
      key: model.key,
      name: pickDisplayName(metaMap.get(model.key) ? metaMap.get(model.key).rawCounts : new Map()) || '未知模型',
      colorIndex: colorIndexMap.has(model.key) ? colorIndexMap.get(model.key) : 0,
      calls: model.calls,
      input: model.input,
      output: model.output,
      cacheRead: model.cacheRead,
      cacheWrite: model.cacheWrite,
      totalTokens: model.totalTokens,
      firstUsedAt: model.firstUsedAt,
      lastUsedAt: model.lastUsedAt,
      tools: [...model.tools.values()]
        .map((tool) => ({
          id: tool.id,
          label: SOURCE_META[tool.id] ? SOURCE_META[tool.id].label : tool.id,
          calls: tool.calls,
          totalTokens: tool.totalTokens,
          providers: [...tool.providers.values()].map((provider) => ({
            key: provider.key,
            label: providerLabel(provider.key),
            calls: provider.calls,
            totalTokens: provider.totalTokens,
          })),
        }))
        .sort((a, b) => (a.id === 'mcode' ? -1 : b.id === 'mcode' ? 1 : a.id.localeCompare(b.id))),
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens || b.calls - a.calls || a.key.localeCompare(b.key));

  const days = [...dayMap.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((day) => ({
      date: day.date,
      calls: day.calls,
      totalTokens: day.totalTokens,
      models: Object.fromEntries(
        [...day.models.entries()].map(([key, stats]) => [
          key,
          {
            calls: stats.calls,
            input: stats.input,
            output: stats.output,
            cacheRead: stats.cacheRead,
            cacheWrite: stats.cacheWrite,
            totalTokens: stats.totalTokens,
          },
        ]),
      ),
    }));

  return {
    ok: true,
    range: safeRange,
    generatedAt,
    today: todayKey,
    scanDurationMs: scan.scanDurationMs,
    stale: false,
    totals,
    models,
    days,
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
    if (data && data.ok === true && Array.isArray(data.models) && Array.isArray(data.days) && data.totals) return data;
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

  async function ensureScan(fresh, signal) {
    if (!fresh && cache && Date.now() - cache.at <= CACHE_TTL_MS) return cache;
    if (inflight) return inflight;
    inflight = (async () => {
      const scan = await scanAll({ env, signal });
      const at = Date.now();
      cache = { scan, at };
      try {
        await writeSnapshot(dataDir, buildSnapshot(scan, 'all', at));
      } catch (err) {
        if (logger && typeof logger.warn === 'function') {
          logger.warn('usage.snapshot.write_failed', { code: (err && err.code) || 'write_failed' });
        }
      }
      return cache;
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  async function getSnapshot(input) {
    const request = input || {};
    const range = RANGE_IDS.includes(request.range) ? request.range : 'all';
    const fresh = request.fresh === true;
    try {
      const entry = await ensureScan(fresh, request.signal);
      return buildSnapshot(entry.scan, range, entry.at);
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

  return { getSnapshot };
}
