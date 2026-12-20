// @ts-check

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

const STATE_FILE = 'compare-state.json';
const MAX_BODY_BYTES = 512 * 1024;
const MAX_ROUNDS = 200;
const MAX_CANDIDATES = 8;
const MAX_DIMENSIONS = 12;
const SCORE_MAX = 10;
const ID_PATTERN = /^[a-zA-Z0-9-]{6,64}$/;

/**
 * @param {import('./miniapp-api.js').MiniAppContext} context
 * @returns {Promise<import('./miniapp-api.js').MiniAppLifecycle>}
 */
export async function start(context) {
  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
  const statePath = join(context.dataDir, STATE_FILE);
  let state = null;
  let writeChain = Promise.resolve();
  let disposed = false;

  const persist = (next) => {
    const payload = JSON.stringify(next, null, 2);
    const tmp = statePath + '.tmp-' + process.pid + '-' + Date.now();
    const run = async () => {
      await mkdir(context.dataDir, { recursive: true });
      await writeFile(tmp, payload, 'utf8');
      await rename(tmp, statePath);
    };
    writeChain = writeChain.then(run, run);
    return writeChain;
  };

  async function loadState() {
    let text;
    try {
      text = await readFile(statePath, 'utf8');
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        const seeded = createSeedState();
        await persist(seeded);
        return seeded;
      }
      throw error;
    }
    const parsed = JSON.parse(text);
    const normalized = normalizeState(parsed);
    if (!normalized) throw new Error('state_shape_invalid');
    return normalized;
  }

  try {
    state = await loadState();
  } catch (error) {
    context.logger.error('miniapp.state.unavailable', {
      message: error instanceof Error ? error.message : 'unknown'
    });
  }

  function send(response, status, payload) {
    const text = JSON.stringify(payload);
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(text),
      'cache-control': 'no-store'
    });
    response.end(text);
  }

  function fail(response, status, code, message) {
    send(response, status, { ok: false, error: code, message });
  }

  const unavailable = (response) => {
    fail(response, 503, 'STATE_UNAVAILABLE', '本地数据文件无法读取，未做任何改动。请先备份数据文件再处理。');
  };

  function readJson(request) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      request.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          reject(new Error('body_too_large'));
          request.destroy();
          return;
        }
        chunks.push(chunk);
      });
      request.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
        } catch (error) {
          reject(new Error('invalid_json'));
        }
      });
      request.on('error', reject);
    });
  }

  async function route(request, response, url) {
    const path = url.pathname;
    if (request.method === 'GET' && (path === '/dashboard' || path === '/dashboard/')) {
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-length': clientEntry.length,
        'cache-control': 'no-store'
      });
      response.end(clientEntry);
      return;
    }
    if (!path.startsWith('/api/')) {
      fail(response, 404, 'NOT_FOUND', '没有这个页面。');
      return;
    }
    if (path === '/api/state' && request.method === 'GET') {
      if (!state) {
        unavailable(response);
        return;
      }
      send(response, 200, { ok: true, state });
      return;
    }
    if (path === '/api/rounds' && request.method === 'POST') {
      if (!state) {
        unavailable(response);
        return;
      }
      let body;
      try {
        body = await readJson(request);
      } catch (error) {
        fail(response, 400, 'INVALID_BODY', '请求内容无法解析。');
        return;
      }
      const round = normalizeRound(body && body.round);
      if (!round) {
        fail(response, 400, 'INVALID_ROUND', '本轮数据不完整：至少 2 个候选模型、1 个评价维度，标识不能重复。');
        return;
      }
      const index = state.rounds.findIndex((item) => item.id === round.id);
      if (index >= 0) {
        round.createdAt = state.rounds[index].createdAt;
        state.rounds[index] = round;
      } else {
        if (state.rounds.length >= MAX_ROUNDS) {
          fail(response, 400, 'ROUND_LIMIT', '最多保存 200 轮比较，请先删除较早的记录。');
          return;
        }
        state.rounds.push(round);
      }
      state.activeRoundId = round.id;
      try {
        await persist(state);
      } catch (error) {
        context.logger.error('miniapp.state.write_failed');
        fail(response, 500, 'SAVE_FAILED', '写入本地数据失败，本轮改动没有保存。');
        return;
      }
      send(response, 200, { ok: true, round, state });
      return;
    }
    const one = path.match(/^\/api\/rounds\/([a-zA-Z0-9-]{6,64})$/);
    if (one && request.method === 'DELETE') {
      if (!state) {
        unavailable(response);
        return;
      }
      const id = one[1];
      if (!state.rounds.some((item) => item.id === id)) {
        fail(response, 404, 'NOT_FOUND', '没有找到这一轮比较。');
        return;
      }
      if (state.rounds.length <= 1) {
        fail(response, 400, 'LAST_ROUND', '至少保留一轮比较。');
        return;
      }
      state.rounds = state.rounds.filter((item) => item.id !== id);
      if (!state.rounds.some((item) => item.id === state.activeRoundId)) {
        state.activeRoundId = state.rounds[0].id;
      }
      try {
        await persist(state);
      } catch (error) {
        fail(response, 500, 'SAVE_FAILED', '删除没有写入本地数据。');
        return;
      }
      send(response, 200, { ok: true, state });
      return;
    }
    if (path === '/api/active' && request.method === 'POST') {
      if (!state) {
        unavailable(response);
        return;
      }
      let body;
      try {
        body = await readJson(request);
      } catch (error) {
        fail(response, 400, 'INVALID_BODY', '请求内容无法解析。');
        return;
      }
      const id = body && typeof body.roundId === 'string' ? body.roundId : '';
      if (!state.rounds.some((item) => item.id === id)) {
        fail(response, 404, 'NOT_FOUND', '没有找到这一轮比较。');
        return;
      }
      state.activeRoundId = id;
      try {
        await persist(state);
      } catch (error) {
        fail(response, 500, 'SAVE_FAILED', '切换没有写入本地数据。');
        return;
      }
      send(response, 200, { ok: true, state });
      return;
    }
    fail(response, 404, 'NOT_FOUND', '没有这个接口。');
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    route(request, response, url).catch((error) => {
      if (disposed) return;
      context.logger.error('miniapp.request.failed', {
        message: error instanceof Error ? error.message : 'unknown'
      });
      if (!response.headersSent) {
        fail(response, 500, 'INTERNAL', '服务内部错误，本轮改动没有保存。');
      } else {
        response.end();
      }
    });
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve(undefined);
    });
  });
  context.logger.info('miniapp.runtime.listening');

  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
    await new Promise((resolve) => {
      server.close(() => resolve(undefined));
      setTimeout(() => resolve(undefined), 1000);
    });
    await Promise.race([writeChain.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 600))]);
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

function text(value, max) {
  if (typeof value !== 'string') return '';
  return value.slice(0, max).trim();
}

function isoOrNull(value) {
  if (typeof value !== 'string' || value.length > 40) return null;
  return /^[0-9]{4}-[0-9]{2}-[0-9]{2}T/.test(value) ? value : null;
}

function clampInt(value, min, max) {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function createSeedState() {
  const now = new Date().toISOString();
  return {
    version: 1,
    activeRoundId: 'seed-round-0001',
    rounds: [
      {
        id: 'seed-round-0001',
        title: '示例：长文成稿执行模型比较',
        guidanceModel: 'M4',
        taskType: '长文成稿与整册改写',
        note: '示例结构，可直接改成你自己的比较。分值必须由你手动填写：本应用不调用模型接口，也不读取实时价格或实测数据。',
        createdAt: now,
        updatedAt: now,
        savedAt: null,
        candidates: [
          { id: 'cand-deepseek', name: 'DeepSeek V4.1 Flash 1017' },
          { id: 'cand-m3flash', name: 'M3.1-Flash' },
          { id: 'cand-kimi', name: 'Kimi K3.1 Pro' }
        ],
        dimensions: [
          { id: 'dim-quality', name: '结果质量', weight: 40 },
          { id: 'dim-speed', name: '速度', weight: 20 },
          { id: 'dim-cost', name: '成本与额度', weight: 25 },
          { id: 'dim-output', name: '上下文与输出上限', weight: 10 },
          { id: 'dim-cross', name: '跨家族审阅增益', weight: 5 }
        ],
        scores: {}
      }
    ]
  };
}

function normalizeState(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.rounds)) return null;
  const rounds = [];
  for (const item of raw.rounds) {
    const round = normalizeRound(item);
    if (!round) return null;
    rounds.push(round);
    if (rounds.length >= MAX_ROUNDS) break;
  }
  if (!rounds.length) return null;
  let activeRoundId = typeof raw.activeRoundId === 'string' ? raw.activeRoundId : '';
  if (!rounds.some((item) => item.id === activeRoundId)) activeRoundId = rounds[0].id;
  return { version: 1, activeRoundId, rounds };
}

function normalizeRound(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' && ID_PATTERN.test(raw.id) ? raw.id : null;
  if (!id) return null;

  const candidates = [];
  const candidateIds = new Set();
  if (Array.isArray(raw.candidates)) {
    for (const item of raw.candidates) {
      if (candidates.length >= MAX_CANDIDATES) break;
      const cid = item && typeof item.id === 'string' && ID_PATTERN.test(item.id) ? item.id : null;
      const name = text(item && item.name, 80);
      if (!cid || !name || candidateIds.has(cid)) continue;
      candidateIds.add(cid);
      candidates.push({ id: cid, name });
    }
  }
  if (candidates.length < 2) return null;

  const dimensions = [];
  const dimensionIds = new Set();
  if (Array.isArray(raw.dimensions)) {
    for (const item of raw.dimensions) {
      if (dimensions.length >= MAX_DIMENSIONS) break;
      const did = item && typeof item.id === 'string' && ID_PATTERN.test(item.id) ? item.id : null;
      const name = text(item && item.name, 60);
      if (!did || !name || dimensionIds.has(did)) continue;
      dimensionIds.add(did);
      dimensions.push({ id: did, name, weight: clampInt(item.weight, 0, 100) });
    }
  }
  if (!dimensions.length) return null;

  const scores = {};
  const rawScores = raw.scores && typeof raw.scores === 'object' ? raw.scores : {};
  for (const candidate of candidates) {
    const row = rawScores[candidate.id];
    if (!row || typeof row !== 'object') continue;
    const out = {};
    for (const dimension of dimensions) {
      const cell = row[dimension.id];
      if (!cell || typeof cell !== 'object') continue;
      const score = typeof cell.score === 'number' && Number.isFinite(cell.score)
        ? Math.round(Math.min(SCORE_MAX, Math.max(0, cell.score)) * 10) / 10
        : null;
      const note = text(cell.note, 200);
      if (score === null && !note) continue;
      out[dimension.id] = { score, note };
    }
    if (Object.keys(out).length) scores[candidate.id] = out;
  }

  return {
    id,
    title: text(raw.title, 80),
    guidanceModel: text(raw.guidanceModel, 60),
    taskType: text(raw.taskType, 60),
    note: text(raw.note, 600),
    createdAt: isoOrNull(raw.createdAt) || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    savedAt: isoOrNull(raw.savedAt),
    candidates,
    dimensions,
    scores
  };
}
