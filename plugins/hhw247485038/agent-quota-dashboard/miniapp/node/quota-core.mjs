// Shared quota source for the Agent Quota Mini App.
//
// Every source here is read-only:
//   - the local Runtime SQLite store  -> per-agent token usage recorded by the Runtime
//   - the local Agent definitions     -> each Agent's model, effort and window limits
//   - the public M Plan API           -> quota for the explicitly authorized account

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DAY_MS = 86_400_000;
const M_PLAN_ENDPOINTS = {
  cn: 'https://www.minimax.cn/v1/token_plan/remains',
  global: 'https://www.minimax.io/v1/token_plan/remains',
};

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

const pendingPlanReads = new Map();

function unavailablePlan(reason) {
  return { status: 'unavailable', reason, models: [] };
}

/** Share simultaneous reads for the same explicitly authorized account. */
export async function readPlanQuota({ key, region } = {}) {
  if (!key) return unavailablePlan('authorization-required');
  if (!/^[!-~]{1,1024}$/.test(key) || typeof region !== 'string' || !Object.hasOwn(M_PLAN_ENDPOINTS, region)) {
    return unavailablePlan('authorization-invalid');
  }
  const requestId = region + ':' + key;
  let pending = pendingPlanReads.get(requestId);
  if (!pending) {
    pending = fetchPlanQuota(M_PLAN_ENDPOINTS[region], key).finally(() => pendingPlanReads.delete(requestId));
    pendingPlanReads.set(requestId, pending);
  }
  return pending;
}

async function fetchPlanQuota(endpoint, key) {
  try {
    const response = await fetch(endpoint, {
      method: 'GET',
      redirect: 'error',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + key,
      },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      return unavailablePlan([401, 403].includes(response.status) ? 'authorization-rejected' : 'quota-request-unavailable');
    }
    const body = await response.json();
    const code = body?.base_resp?.status_code;
    if (code !== undefined && code !== 0) {
      return unavailablePlan(code === 1004 ? 'authorization-rejected' : 'quota-request-unavailable');
    }
    if (!Array.isArray(body?.model_remains)) return unavailablePlan('quota-request-unavailable');
    const models = body.model_remains.map(projectModelQuota).filter(Boolean);
    if (!models.length) return unavailablePlan('subscription-unavailable');
    // The first model drives the single MiniMax card and its desktop ring.
    const general = models.find((model) => model.name.toLowerCase() === 'general');
    const languageModels = models.filter((model) => /^MiniMax-M/i.test(model.name));
    const primary = (general?.interval ? general : undefined)
      ?? languageModels.find((model) => model.interval)
      ?? general
      ?? languageModels[0];
    if (primary) models.unshift(...models.splice(models.indexOf(primary), 1));
    return { status: 'available', models };
  } catch {
    return unavailablePlan('quota-request-unavailable');
  }
}

function projectModelQuota(source) {
  const name = textOf(source?.model_name);
  if (!name) return undefined;
  if (source.current_interval_status === 3 && source.current_weekly_status === 3 &&
      source.current_interval_total_count === 0 && source.current_weekly_total_count === 0) {
    return undefined;
  }

  const interval = projectWindow(source, 'interval', 'remains_time');
  const weekly = projectWindow(source, 'weekly', 'weekly_remains_time');
  if (!interval && !weekly) return undefined;
  return { name, interval, weekly };
}

function projectWindow(source, kind, resetField) {
  const prefix = 'current_' + kind;
  const status = source[prefix + '_status'];
  const milliseconds = source[resetField];
  const resetsInSeconds = Number.isFinite(milliseconds) && milliseconds > 0 ? Math.floor(milliseconds / 1000) : 0;
  // An unlimited weekly bucket can exist on older plans. A model with no
  // five-hour limit has no five-hour window to display.
  if (status === 3) return kind === 'weekly' ? { remainingPercent: 'unlimited', resetsInSeconds: 0 } : undefined;
  if (status === 2) return { remainingPercent: 0, resetsInSeconds };
  let remainingPercent = source[prefix + '_remaining_percent'];
  if (!Number.isFinite(remainingPercent) || remainingPercent < 0 || remainingPercent > 100) {
    const total = source[prefix + '_total_count'];
    const remaining = source[prefix + '_usage_count'];
    // Prefer the explicit percentage. The CLI treats count-only responses as remaining counts.
    if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(remaining) || remaining < 0 || remaining > total) {
      return undefined;
    }
    remainingPercent = 100 * remaining / total;
  }
  return { remainingPercent, resetsInSeconds };
}

/** Everything the dashboard and the extension need, in one snapshot. */
export async function readQuotaSnapshot(options = {}) {
  const dataDir = options.dataDir ?? runtimeDataDir();
  const days = options.days ?? 30;
  const planPending = readPlanQuota(options.authorization);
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
