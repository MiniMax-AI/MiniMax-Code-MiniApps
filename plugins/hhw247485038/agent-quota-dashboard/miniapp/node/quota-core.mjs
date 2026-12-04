// Shared quota source for the Agent Quota Mini App.
//
// Every source here is read-only:
//   - the local Runtime SQLite store  -> per-agent token usage recorded by the Runtime
//   - the local Agent definitions     -> each Agent's model, effort and window limits
//   - the account Token Plan API      -> the live 5-hour and weekly quota windows
//
// The Node runtime and the stdio MCP server both import this module, so the
// dashboard and the in-app extension always report the same numbers.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DAY_MS = 86_400_000;
const MATRIX_ORIGIN = 'https://agent.minimax.cn';
const OPEN_PLATFORM_ORIGIN = 'https://www.minimaxi.com';
const MATRIX_QUERY = {
  device_platform: 'web',
  biz_id: '3',
  app_id: '3001',
  version_code: '22201',
  timezone_offset: '0',
  sys_language: 'zh',
  lang: 'zh',
  device_id: '0',
  user_id: '0',
  client: 'desktop',
  region: 'cn',
  is_desktop: '1',
};

function md5(value) {
  return createHash('md5').update(value).digest('hex');
}

function recordOf(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined;
}

function textOf(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** The Runtime data directory. Never written to, only read. */
export function runtimeDataDir() {
  const candidates = [
    process.env.MINIS_MAX_DATA_DIR,
    process.env.MAVIS_DATA_DIR,
    process.env.MINIMAX_DATA_DIR,
    process.env.DATA_DIR,
    join(homedir(), '.minimax'),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (existsSync(join(candidate, 'v2', 'sqlite'))) return candidate;
    } catch {
      // Unreadable candidate: try the next one.
    }
  }
  return join(homedir(), '.minimax');
}

function sqlitePath(dataDir) {
  return join(dataDir, 'v2', 'sqlite', 'runtime-state.sqlite');
}

function authPath(dataDir) {
  const authRoot = join(dataDir, 'auth');
  if (!existsSync(authRoot)) return undefined;
  const stack = [authRoot];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.name === 'auth.json') return full;
    }
  }
  return undefined;
}

function readAccessToken(dataDir) {
  const file = authPath(dataDir);
  if (!file) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    const records = recordOf(parsed?.records) ? Object.values(parsed.records) : [];
    const now = Date.now();
    for (const item of records) {
      const token = textOf(item?.accessToken);
      if (!token) continue;
      const expiresAt = Number(item?.expiresAtMs);
      if (Number.isFinite(expiresAt) && expiresAt <= now) continue;
      return token;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** Flatten the YAML frontmatter of an Agent definition into dotted keys. */
function parseFrontmatter(source) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(source);
  const out = {};
  if (!match) return out;
  let section = '';
  for (const rawLine of match[1].split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const heading = /^([A-Za-z0-9_.-]+):$/.exec(line);
    if (heading) {
      section = heading[1];
      continue;
    }
    const entry = /^([A-Za-z0-9_.-]+):\s*(.*)$/.exec(line);
    if (!entry) continue;
    const key = section ? `${section}.${entry[1]}` : entry[1];
    out[key] = entry[2].trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

/** Every Agent the local Runtime knows about, with its own limits. */
export function readAgents(dataDir = runtimeDataDir()) {
  const root = join(dataDir, 'agents');
  const agents = [];
  const seen = new Set();

  const collect = (dir, isBuiltinDir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name === 'miniapps' || entry.name === 'node_modules') continue;
      const full = join(dir, entry.name);
      const definition = join(full, 'agent.md');
      if (!existsSync(definition)) {
        collect(full, isBuiltinDir || entry.name === '.builtin');
        continue;
      }
      let front;
      try {
        front = parseFrontmatter(readFileSync(definition, 'utf8'));
      } catch {
        continue;
      }
      const name = textOf(front.name) ?? entry.name;
      if (seen.has(name)) continue;
      seen.add(name);
      agents.push({
        name,
        displayName: textOf(front['x-mavis.displayName']) ?? name,
        description: textOf(front.description) ?? '',
        model: textOf(front.model),
        effort: textOf(front.effort),
        contextWindow: Number(front['x-mavis.contextWindow']) || undefined,
        maxOutputTokens: Number(front['x-mavis.maxOutputTokens']) || undefined,
        builtin: isBuiltinDir,
      });
    }
  };

  collect(root, false);
  return agents.sort((a, b) => a.name.localeCompare(b.name));
}

function emptyTotals() {
  return {
    turns: 0,
    sessions: 0,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    lastTs: 0,
  };
}

/** Token usage the Runtime recorded, aggregated per Agent and per day. */
export function readAgentUsage(dataDir = runtimeDataDir(), days = 30) {
  const file = sqlitePath(dataDir);
  const empty = { agents: {}, models: {}, totals: emptyTotals(), daily: [] };
  if (!existsSync(file)) return empty;

  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
  } catch {
    return empty;
  }

  try {
    const since = Date.now() - days * DAY_MS;
    const rows = db
      .prepare(
        `select agent_name,
                model,
                count(*) as turns,
                count(distinct session_id) as sessions,
                sum(input_tokens) as input_tokens,
                sum(output_tokens) as output_tokens,
                sum(reasoning_tokens) as reasoning_tokens,
                sum(cache_read_tokens) as cache_read_tokens,
                sum(cache_write_tokens) as cache_write_tokens,
                max(ts) as last_ts
           from local_runtime_token_usage
          where ts >= ?
          group by agent_name, model`,
      )
      .all(since);

    const agents = {};
    const models = {};
    const totals = emptyTotals();

    for (const row of rows) {
      const agent = textOf(row.agent_name) ?? 'unknown';
      const model = textOf(row.model) ?? 'unknown';
      const bucket = agents[agent] ?? (agents[agent] = { ...emptyTotals(), models: {} });
      const modelBucket = models[model] ?? (models[model] = { ...emptyTotals(), models: {} });

      for (const target of [bucket, modelBucket]) {
        target.turns += row.turns ?? 0;
        target.sessions += row.sessions ?? 0;
        target.inputTokens += row.input_tokens ?? 0;
        target.outputTokens += row.output_tokens ?? 0;
        target.reasoningTokens += row.reasoning_tokens ?? 0;
        target.cacheReadTokens += row.cache_read_tokens ?? 0;
        target.cacheWriteTokens += row.cache_write_tokens ?? 0;
        target.totalTokens +=
          (row.input_tokens ?? 0) +
          (row.output_tokens ?? 0) +
          (row.cache_read_tokens ?? 0) +
          (row.cache_write_tokens ?? 0);
        target.lastTs = Math.max(target.lastTs ?? 0, row.last_ts ?? 0);
      }

      bucket.models[model] = (bucket.models[model] ?? 0) + (row.total_tokens ?? 0);
      totals.turns += row.turns ?? 0;
      totals.inputTokens += row.input_tokens ?? 0;
      totals.outputTokens += row.output_tokens ?? 0;
      totals.reasoningTokens += row.reasoning_tokens ?? 0;
      totals.cacheReadTokens += row.cache_read_tokens ?? 0;
      totals.cacheWriteTokens += row.cache_write_tokens ?? 0;
      totals.totalTokens +=
        (row.input_tokens ?? 0) +
        (row.output_tokens ?? 0) +
        (row.cache_read_tokens ?? 0) +
        (row.cache_write_tokens ?? 0);
      totals.lastTs = Math.max(totals.lastTs, row.last_ts ?? 0);
    }

    const dailyRows = db
      .prepare(
        `select date(ts / 1000, 'unixepoch', 'localtime') as day,
                sum(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens) as total
           from local_runtime_token_usage
          where ts >= ?
          group by day
          order by day`,
      )
      .all(since);

    const daily = dailyRows.map((row) => ({
      day: textOf(row.day) ?? '',
      totalTokens: row.total ?? 0,
    }));

    return { agents, models, totals, daily, days };
  } catch {
    return empty;
  } finally {
    try {
      db.close();
    } catch {
      // The store is read-only; a failed close must not break the read.
    }
  }
}

async function matrixPost(token, path, payload) {
  const now = Date.now();
  const second = Math.floor(now / 1000);
  const url = new URL(path, MATRIX_ORIGIN);
  url.search = new URLSearchParams({ ...MATRIX_QUERY, unix: String(now) }).toString();
  const body = JSON.stringify(payload);
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      yy: md5(
        `${encodeURIComponent(`${url.pathname}${url.search}`)}_${body}${md5(String(now))}ooui`,
      ),
      'x-timestamp': String(second),
      'x-signature': md5(`${second}I*7Cf%WZ#S&%1RlZJ&C2${body}`),
    },
    body,
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`matrix-http-${response.status}`);
  return response.json();
}

async function openPlatformGet(token, groupId) {
  const url = new URL('/v1/api/openplatform/coding_plan/remains', OPEN_PLATFORM_ORIGIN);
  url.searchParams.set('business', 'Agent');
  url.searchParams.set('device_platform', 'desktop');
  const response = await fetch(url, {
    method: 'GET',
    redirect: 'error',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      'X-Group-Id': groupId,
    },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`openplatform-http-${response.status}`);
  return response.json();
}

const pendingPlanReads = new Map();

/** The account's live Token Plan quota windows, per model. */
export function readPlanQuota(dataDir = runtimeDataDir()) {
  const pending = pendingPlanReads.get(dataDir);
  if (pending) return pending;
  const reading = fetchPlanQuota(dataDir).finally(() => pendingPlanReads.delete(dataDir));
  pendingPlanReads.set(dataDir, reading);
  return reading;
}

async function fetchPlanQuota(dataDir) {
  const token = readAccessToken(dataDir);
  if (!token) {
    return { status: 'unavailable', reason: 'account-unavailable', models: [] };
  }

  try {
    const membership = await matrixPost(token, '/matrix/api/v1/commerce/get_membership_info', {
      workspace_id: 0,
    });
    const groupId = textOf(membership?.op_group_id) ?? textOf(membership?.data?.op_group_id);
    if (!groupId) {
      return { status: 'unavailable', reason: 'subscription-unavailable', models: [] };
    }

    const body = await openPlatformGet(token, groupId);
    const data = recordOf(body?.data) ?? body;
    const items = Array.isArray(data?.model_remains) ? data.model_remains : [];
    const models = items.map(projectModelQuota).filter((item) => item !== undefined);

    return {
      status: 'available',
      hasTokenPlan: membership?.has_token_plan ?? membership?.data?.has_token_plan,
      tier: textOf(membership?.token_plan_tier) ?? textOf(membership?.data?.token_plan_tier),
      remainingCredit: Number(membership?.tp_remains) || undefined,
      models,
    };
  } catch {
    return {
      status: 'unavailable',
      reason: 'quota-request-unavailable',
      models: [],
    };
  }
}

function percentOf(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 && number <= 100 ? number : undefined;
}

function projectModelQuota(item) {
  const source = recordOf(item);
  if (!source) return undefined;
  const name = textOf(source.model_name);
  if (!name) return undefined;

  const window = (kind) => {
    const prefix = `current_${kind}`;
    if (source[`${prefix}_status`] === 3) return { remainingPercent: 'unlimited' };
    const explicit = percentOf(source[`${prefix}_remaining_percent`]);
    if (explicit !== undefined) return { remainingPercent: explicit };
    const total = Number(source[`${prefix}_total_count`]);
    const used = Number(source[`${prefix}_usage_count`]);
    if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(used)) {
      return { remainingPercent: 'unknown' };
    }
    const ratio = (used / total) * 100;
    return { remainingPercent: Number.isFinite(ratio) ? Math.max(0, Math.min(100, ratio)) : 'unknown' };
  };

  const resetSeconds = (value) => {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? Math.floor(number / 1000) : undefined;
  };

  return {
    name,
    interval: window('interval'),
    weekly: window('weekly'),
    intervalResetSeconds: resetSeconds(source.remains_time),
    weeklyResetSeconds: resetSeconds(source.weekly_remains_time),
  };
}

/** Everything the dashboard and the extension need, in one snapshot. */
export async function readQuotaSnapshot(options = {}) {
  const dataDir = options.dataDir ?? runtimeDataDir();
  const days = options.days ?? 30;
  const planPending = readPlanQuota(dataDir);
  const agents = readAgents(dataDir);
  const usage = readAgentUsage(dataDir, days);
  const plan = await planPending;

  const rows = agents.map((agent) => {
    const stats = usage.agents[agent.name] ?? { ...emptyTotals(), models: {} };
    const share = usage.totals.totalTokens
      ? (stats.totalTokens / usage.totals.totalTokens) * 100
      : 0;
    const usedModels = Object.keys(stats.models);
    return {
      ...agent,
      // An Agent without its own model declaration runs on the Runtime default,
      // so report the model its recorded usage actually came from.
      model: agent.model ?? (usedModels.length === 1 ? usedModels[0] : undefined),
      turns: stats.turns,
      sessions: stats.sessions,
      inputTokens: stats.inputTokens,
      outputTokens: stats.outputTokens,
      reasoningTokens: stats.reasoningTokens,
      cacheReadTokens: stats.cacheReadTokens,
      cacheWriteTokens: stats.cacheWriteTokens,
      totalTokens: stats.totalTokens,
      share: Number(share.toFixed(1)),
      lastActiveTs: stats.lastTs || undefined,
      models: stats.models,
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    windowDays: days,
    agents: rows,
    totals: usage.totals,
    models: Object.entries(usage.models).map(([name, stats]) => ({
      name,
      turns: stats.turns,
      totalTokens: stats.totalTokens,
    })),
    daily: usage.daily,
    plan,
  };
}
