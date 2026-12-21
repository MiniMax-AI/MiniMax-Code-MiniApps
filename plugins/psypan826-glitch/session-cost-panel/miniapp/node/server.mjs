// @ts-check
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const PRICE_FIELDS = ['inputPerM', 'cacheReadPerM', 'cacheWritePerM', 'outputPerM'];
const DEFAULT_SETTINGS = Object.freeze({
  currency: '¥',
  inputPerM: null,
  cacheReadPerM: null,
  cacheWritePerM: null,
  outputPerM: null,
  updatedAtMs: 0,
});
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

const OVERVIEW_SQL = `
  SELECT
    s.session_id AS sessionId,
    COALESCE(s.title, '') AS title,
    COALESCE(s.agent_name, '') AS agent,
    COALESCE(s.session_kind, 'unknown') AS sessionKind,
    COALESCE(s.status, '') AS status,
    COALESCE(s.archived, 0) AS archived,
    s.parent_session_id AS parentSessionId,
    s.created_at_ms AS createdAtMs,
    s.updated_at_ms AS updatedAtMs,
    COALESCE(u.calls, 0) AS calls,
    COALESCE(u.turns, 0) AS turns,
    COALESCE(u.inputTokens, 0) AS inputTokens,
    COALESCE(u.cacheReadTokens, 0) AS cacheReadTokens,
    COALESCE(u.cacheWriteTokens, 0) AS cacheWriteTokens,
    COALESCE(u.outputTokens, 0) AS outputTokens,
    COALESCE(u.reasoningTokens, 0) AS reasoningTokens,
    COALESCE(u.recordedCostUsd, 0) AS recordedCostUsd,
    COALESCE(u.models, '') AS models,
    u.firstTs AS usageFirstTs,
    u.lastTs AS usageLastTs
  FROM local_runtime_sessions s
  LEFT JOIN (
    SELECT
      session_id,
      COUNT(*) AS calls,
      COUNT(DISTINCT turn_id) AS turns,
      SUM(input_tokens) AS inputTokens,
      SUM(cache_read_tokens) AS cacheReadTokens,
      SUM(cache_write_tokens) AS cacheWriteTokens,
      SUM(output_tokens) AS outputTokens,
      SUM(reasoning_tokens) AS reasoningTokens,
      SUM(COALESCE(cost_usd, 0)) AS recordedCostUsd,
      GROUP_CONCAT(DISTINCT model) AS models,
      MIN(ts) AS firstTs,
      MAX(ts) AS lastTs
    FROM local_runtime_token_usage
    GROUP BY session_id
  ) u ON u.session_id = s.session_id
  ORDER BY s.updated_at_ms DESC
`;

const SESSION_SQL = `
  SELECT
    session_id AS sessionId,
    COALESCE(title, '') AS title,
    COALESCE(agent_name, '') AS agent,
    COALESCE(session_kind, 'unknown') AS sessionKind,
    COALESCE(status, '') AS status,
    COALESCE(archived, 0) AS archived,
    parent_session_id AS parentSessionId,
    created_at_ms AS createdAtMs,
    updated_at_ms AS updatedAtMs
  FROM local_runtime_sessions
  WHERE session_id = ?
`;

const TURNS_SQL = `
  SELECT
    turn_id AS turnId,
    MIN(ts) AS firstTs,
    MAX(ts) AS lastTs,
    COUNT(*) AS calls,
    COALESCE(SUM(input_tokens), 0) AS inputTokens,
    COALESCE(SUM(cache_read_tokens), 0) AS cacheReadTokens,
    COALESCE(SUM(cache_write_tokens), 0) AS cacheWriteTokens,
    COALESCE(SUM(output_tokens), 0) AS outputTokens,
    COALESCE(SUM(reasoning_tokens), 0) AS reasoningTokens,
    COALESCE(SUM(COALESCE(cost_usd, 0)), 0) AS recordedCostUsd,
    COALESCE(GROUP_CONCAT(DISTINCT model), '') AS models
  FROM local_runtime_token_usage
  WHERE session_id = ?
  GROUP BY turn_id
  ORDER BY firstTs ASC
`;

const CALLS_SQL = `
  SELECT
    id,
    turn_id AS turnId,
    COALESCE(model, '') AS model,
    ts,
    input_tokens AS inputTokens,
    output_tokens AS outputTokens,
    reasoning_tokens AS reasoningTokens,
    cache_read_tokens AS cacheReadTokens,
    cache_write_tokens AS cacheWriteTokens,
    COALESCE(cost_usd, 0) AS recordedCostUsd
  FROM local_runtime_token_usage
  WHERE session_id = ? AND turn_id = ?
  ORDER BY ts ASC, id ASC
`;

/**
 * @param {any} context
 */
export async function start(context) {
  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
  const dataRoot = process.env.MINIMAX_DATA_DIR || process.env.MAVIS_DATA_DIR || join(homedir(), '.minimax');
  const runtimeDbPath = join(dataRoot, 'v2', 'sqlite', 'runtime-state.sqlite');
  const settingsPath = join(context.dataDir, 'settings.json');

  /** @type {DatabaseSync | null} */
  let db = null;
  /** @type {typeof DEFAULT_SETTINGS} */
  let settings = await loadSettings();

  function getDb() {
    if (db) return db;
    db = new DatabaseSync(runtimeDbPath, { readOnly: true });
    return db;
  }

  async function loadSettings() {
    try {
      const parsed = JSON.parse(await readFile(settingsPath, 'utf8'));
      const next = { ...DEFAULT_SETTINGS };
      for (const field of PRICE_FIELDS) {
        const value = parsed?.[field];
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1000000) next[field] = value;
      }
      if (typeof parsed?.currency === 'string' && parsed.currency.trim()) {
        next.currency = Array.from(parsed.currency.trim()).slice(0, 4).join('');
      }
      if (typeof parsed?.updatedAtMs === 'number' && Number.isFinite(parsed.updatedAtMs)) next.updatedAtMs = parsed.updatedAtMs;
      return next;
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  async function saveSettings(next) {
    await mkdir(context.dataDir, { recursive: true });
    const tmpPath = settingsPath + '.tmp-' + process.pid + '-' + Date.now();
    await writeFile(tmpPath, JSON.stringify(next, null, 2) + String.fromCharCode(10), 'utf8');
    await rename(tmpPath, settingsPath);
    settings = next;
  }

  function normalizeSessionRow(row) {
    const inputTokens = Number(row.inputTokens) || 0;
    const cacheReadTokens = Number(row.cacheReadTokens) || 0;
    const cacheWriteTokens = Number(row.cacheWriteTokens) || 0;
    const outputTokens = Number(row.outputTokens) || 0;
    return {
      ...row,
      archived: Boolean(row.archived),
      calls: Number(row.calls) || 0,
      turns: Number(row.turns) || 0,
      inputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      outputTokens,
      reasoningTokens: Number(row.reasoningTokens) || 0,
      recordedCostUsd: Number(row.recordedCostUsd) || 0,
      totalTokens: inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens,
      models: row.models ? String(row.models).split(',').map((m) => m.trim()).filter(Boolean) : [],
    };
  }

  function queryOverview() {
    let rows;
    try {
      rows = getDb().prepare(OVERVIEW_SQL).all();
    } catch (error) {
      context.logger?.warn?.('session_cost_panel.usage_unavailable');
      throw httpError(503, 'usage_unavailable', '无法读取本机用量记录，请确认 MiniMax Code 运行时数据可访问。');
    }
    const sessions = rows.map(normalizeSessionRow);
    const totals = {
      sessions: sessions.length,
      sessionsWithUsage: 0,
      calls: 0,
      turns: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      recordedCostUsd: 0,
    };
    for (const session of sessions) {
      if (session.calls > 0) totals.sessionsWithUsage += 1;
      totals.calls += session.calls;
      totals.turns += session.turns;
      totals.inputTokens += session.inputTokens;
      totals.cacheReadTokens += session.cacheReadTokens;
      totals.cacheWriteTokens += session.cacheWriteTokens;
      totals.outputTokens += session.outputTokens;
      totals.reasoningTokens += session.reasoningTokens;
      totals.totalTokens += session.totalTokens;
      totals.recordedCostUsd += session.recordedCostUsd;
    }
    return { generatedAtMs: Date.now(), usageAvailable: true, sessions, totals, settings };
  }

  function querySessionDetail(sessionId) {
    let row;
    let turnRows;
    try {
      const conn = getDb();
      row = conn.prepare(SESSION_SQL).get(sessionId);
      if (!row) return null;
      turnRows = conn.prepare(TURNS_SQL).all(sessionId);
    } catch (error) {
      context.logger?.warn?.('session_cost_panel.usage_unavailable');
      throw httpError(503, 'usage_unavailable', '无法读取本机用量记录，请确认 MiniMax Code 运行时数据可访问。');
    }
    const turns = turnRows.map((turn) => ({
      ...turn,
      calls: Number(turn.calls) || 0,
      inputTokens: Number(turn.inputTokens) || 0,
      cacheReadTokens: Number(turn.cacheReadTokens) || 0,
      cacheWriteTokens: Number(turn.cacheWriteTokens) || 0,
      outputTokens: Number(turn.outputTokens) || 0,
      reasoningTokens: Number(turn.reasoningTokens) || 0,
      recordedCostUsd: Number(turn.recordedCostUsd) || 0,
      models: turn.models ? String(turn.models).split(',').map((m) => m.trim()).filter(Boolean) : [],
    }));
    const aggregate = {
      calls: 0,
      turns: turns.length,
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      recordedCostUsd: 0,
      firstTs: null,
      lastTs: null,
      models: '',
    };
    for (const turn of turns) {
      aggregate.calls += turn.calls;
      aggregate.inputTokens += turn.inputTokens;
      aggregate.cacheReadTokens += turn.cacheReadTokens;
      aggregate.cacheWriteTokens += turn.cacheWriteTokens;
      aggregate.outputTokens += turn.outputTokens;
      aggregate.reasoningTokens += turn.reasoningTokens;
      aggregate.recordedCostUsd += turn.recordedCostUsd;
      if (aggregate.firstTs === null || turn.firstTs < aggregate.firstTs) aggregate.firstTs = turn.firstTs;
      if (aggregate.lastTs === null || turn.lastTs > aggregate.lastTs) aggregate.lastTs = turn.lastTs;
      for (const model of turn.models) if (!aggregate.models.split(',').includes(model)) aggregate.models = aggregate.models ? aggregate.models + ',' + model : model;
    }
    const session = normalizeSessionRow({ ...row, ...aggregate, usageFirstTs: aggregate.firstTs, usageLastTs: aggregate.lastTs });
    return { session, turns };
  }

  function queryCalls(sessionId, turnId) {
    try {
      const rows = getDb().prepare(CALLS_SQL).all(sessionId, turnId);
      return rows.map((row) => ({
        ...row,
        inputTokens: Number(row.inputTokens) || 0,
        outputTokens: Number(row.outputTokens) || 0,
        reasoningTokens: Number(row.reasoningTokens) || 0,
        cacheReadTokens: Number(row.cacheReadTokens) || 0,
        cacheWriteTokens: Number(row.cacheWriteTokens) || 0,
        recordedCostUsd: Number(row.recordedCostUsd) || 0,
      }));
    } catch (error) {
      context.logger?.warn?.('session_cost_panel.usage_unavailable');
      throw httpError(503, 'usage_unavailable', '无法读取本机用量记录，请确认 MiniMax Code 运行时数据可访问。');
    }
  }

  const server = createServer((request, response) => {
    route(request, response).catch((error) => {
      const status = Number(error?.status) || 500;
      if (!response.headersSent) {
        sendJson(response, status, {
          error: error?.code || 'internal_error',
          message: status === 500 ? '服务暂时不可用，请稍后重试。' : String(error?.message || '请求失败'),
        });
      } else {
        response.end();
      }
      if (status >= 500) context.logger?.warn?.('session_cost_panel.request_failed');
    });
  });

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   */
  async function route(request, response) {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const pathname = url.pathname;
    const method = request.method ?? 'GET';

    if (method === 'GET' && (pathname === '/' || pathname === '/dashboard' || pathname === '/dashboard/')) {
      sendHtml(response, clientEntry);
      return;
    }

    if (method === 'GET' && pathname === '/api/overview') {
      sendJson(response, 200, queryOverview());
      return;
    }

    const segments = pathname.split('/').filter(Boolean);
    if (
      method === 'GET' &&
      segments.length === 3 &&
      segments[0] === 'api' &&
      segments[1] === 'sessions'
    ) {
      const sessionId = decodeSegment(segments[2]);
      const detail = querySessionDetail(sessionId);
      if (!detail) throw httpError(404, 'session_not_found', '未找到该会话。');
      sendJson(response, 200, detail);
      return;
    }

    if (
      method === 'GET' &&
      segments.length === 6 &&
      segments[0] === 'api' &&
      segments[1] === 'sessions' &&
      segments[3] === 'turns' &&
      segments[5] === 'calls'
    ) {
      const sessionId = decodeSegment(segments[2]);
      const turnId = decodeSegment(segments[4]);
      sendJson(response, 200, { sessionId, turnId, calls: queryCalls(sessionId, turnId) });
      return;
    }

    if (pathname === '/api/settings') {
      if (method === 'GET') {
        sendJson(response, 200, { settings });
        return;
      }
      if (method === 'PUT') {
        const body = await readJsonBody(request);
        const next = parseSettingsInput(body);
        await saveSettings(next);
        sendJson(response, 200, { settings: next });
        return;
      }
      throw httpError(405, 'method_not_allowed', '不支持的请求方法。');
    }

    sendJson(response, 404, { error: 'not_found', message: '接口不存在。' });
  }

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve(undefined);
    });
  });
  context.logger?.info?.('session_cost_panel.listening');

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolve, reject) => {
      try {
        if (db) {
          db.close();
          db = null;
        }
      } catch {
        // ignore close errors during shutdown
      }
      server.close((error) => (error ? reject(error) : resolve(undefined)));
      server.closeAllConnections?.();
    });
    return disposal;
  };
  const onAbort = () => {
    void dispose().catch(() => undefined);
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

function decodeSegment(raw) {
  let value;
  try {
    value = decodeURIComponent(raw);
  } catch {
    throw httpError(400, 'invalid_id', '会话标识格式不正确。');
  }
  if (!ID_PATTERN.test(value)) throw httpError(400, 'invalid_id', '会话标识格式不正确。');
  return value;
}

function parseSettingsInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw httpError(400, 'invalid_payload', '提交的数据格式不正确。');
  }
  const next = { ...DEFAULT_SETTINGS, updatedAtMs: Date.now() };
  for (const field of PRICE_FIELDS) {
    const value = input[field];
    if (value === null || value === undefined || value === '') {
      next[field] = null;
      continue;
    }
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1000000) {
      throw httpError(400, 'invalid_price', '单价需要是 0 到 1,000,000 之间的数字。');
    }
    next[field] = value;
  }
  const currency = typeof input.currency === 'string' ? input.currency.trim() : '';
  next.currency = currency ? Array.from(currency).slice(0, 4).join('') : '¥';
  return next;
}

function readJsonBody(request, limit = 16384) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        fail(httpError(413, 'payload_too_large', '提交的数据过大。'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(httpError(400, 'invalid_json', '提交的数据不是有效的 JSON。'));
      }
    });
    request.on('error', (error) => {
      if (!settled) fail(error);
    });
  });
}

function httpError(status, code, message) {
  const error = new Error(message);
  // @ts-ignore attach structured error fields
  error.status = status;
  // @ts-ignore
  error.code = code;
  return error;
}

function commonHeaders() {
  return {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  };
}

function sendHtml(response, html) {
  response.writeHead(200, {
    ...commonHeaders(),
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy':
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  });
  response.end(html);
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    ...commonHeaders(),
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(body));
}
