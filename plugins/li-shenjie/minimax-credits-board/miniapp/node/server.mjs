// @ts-check

/**
 * MiniMax Code 积分到期看板 —— Node 服务。
 *
 * 数据来源：读取本机 MiniMax Code 登录态（%USERPROFILE%\.minimax\auth\prod\<region>\mcode-public\auth.json），
 * 调用官方接口拉取积分批次明细与今日签到状态。
 * 凭据只在 Node 侧使用，绝不下发给页面。
 */

import { readFile, writeFile, mkdir, rename, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { homedir } from 'node:os';

const AUTH_ROOT = join(homedir(), '.minimax', 'auth', 'prod');
const HOSTS = { cn: 'https://agent.minimax.cn' };
const DEFAULT_HOST = 'https://agent.minimax.io';
const CACHE_TTL_MS = 60_000;
const DAY_MS = 86_400_000;

/** @type {any} */
let cached = null;
/** @type {number} */
let cachedAt = 0;

class MiniAppError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * 定位本机登录态文件，并返回区域与令牌。
 * @returns {Promise<{region: string, host: string, tokenType: string, accessToken: string, expiresAtMs: number}>}
 */
async function readAuth() {
  let files = [];
  try {
    const regions = await readdir(AUTH_ROOT, { withFileTypes: true });
    files = regions
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(AUTH_ROOT, entry.name, 'mcode-public', 'auth.json'));
  } catch {
    throw new MiniAppError('no_login', '未找到 MiniMax Code 登录目录，请先在客户端登录一次。');
  }

  for (const file of files) {
    let raw = '';
    try {
      raw = await readFile(file, 'utf8');
    } catch {
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    const records = parsed && typeof parsed === 'object' ? parsed.records : null;
    if (!records || typeof records !== 'object') continue;
    const first = Object.values(records)[0];
    if (!first || typeof first.accessToken !== 'string' || !first.accessToken) continue;
    const region = file.split(/[\\/]/).at(-3) ?? '';
    return {
      region,
      host: HOSTS[region] ?? DEFAULT_HOST,
      tokenType: typeof first.tokenType === 'string' && first.tokenType ? first.tokenType : 'Bearer',
      accessToken: first.accessToken,
      expiresAtMs: Number(first.expiresAtMs ?? 0),
    };
  }
  throw new MiniAppError('no_login', '未找到可用的 MiniMax Code 登录态，请先在客户端登录一次。');
}

/**
 * 调用官方接口。
 * @param {string} url
 * @param {string} tokenType
 * @param {string} accessToken
 * @returns {Promise<any>}
 */
async function callApi(url, tokenType, accessToken) {
  const response = await fetch(url, {
    headers: { authorization: `${tokenType} ${accessToken}`, accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new MiniAppError('api_error', `官方接口返回 ${response.status}`);
  }
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new MiniAppError('api_error', '官方接口返回了无法解析的内容');
  }
  const code = body && body.base_resp ? body.base_resp.status_code : undefined;
  if (typeof code === 'number' && code !== 0 && code !== 200) {
    throw new MiniAppError('api_error', (body.base_resp && body.base_resp.status_msg) || `官方接口返回业务错误 ${code}`);
  }
  return body;
}

/**
 * @param {number} ms
 * @returns {string}
 */
function localStamp(ms) {
  const date = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 拉取积分明细与签到状态，整理成看板快照。
 * @returns {Promise<any>}
 */
async function loadSnapshot() {
  const auth = await readAuth();
  if (auth.expiresAtMs && auth.expiresAtMs <= Date.now()) {
    throw new MiniAppError(
      'token_expired',
      '本机登录令牌已过期，请打开 MiniMax Code 客户端刷新登录态后重试。',
    );
  }

  const base = `${auth.host}/minimax-cloud/api/v1`;
  const detailsBody = await callApi(`${base}/credit/details?page_size=100`, auth.tokenType, auth.accessToken);
  if (!detailsBody || !Array.isArray(detailsBody.details)) {
    throw new MiniAppError('api_error', '积分明细格式异常');
  }

  const now = Date.now();
  const batches = detailsBody.details
    .filter((item) => item && typeof item === 'object')
    .map((item) => {
      const expireAtMs = Number(item.expire_at_ms ?? 0);
      const grantedAtMs = Number(item.granted_at_ms ?? 0);
      return {
        grantedAtMs,
        expireAtMs,
        grantedAt: localStamp(grantedAtMs),
        expiresAt: localStamp(expireAtMs),
        daysLeft: Math.floor((expireAtMs - now) / DAY_MS),
        source: Number(item.credit_type) === 2 ? '签到' : '购买/赠送',
        granted: Number(item.granted_amount ?? 0),
        remaining: Number(item.remaining_amount ?? 0),
        consumed: Number(item.consumed_amount ?? 0),
      };
    })
    .sort((a, b) => a.expireAtMs - b.expireAtMs);

  const sum = (key) => batches.reduce((total, item) => total + (Number(item[key]) || 0), 0);
  const granted = sum('granted');
  const consumed = sum('consumed');
  const remaining = sum('remaining');
  const next = batches.find((item) => item.remaining > 0) ?? null;

  let signin = null;
  try {
    const signinBody = await callApi(
      `${base}/signin/status?timezone_id=Asia/Shanghai`,
      auth.tokenType,
      auth.accessToken,
    );
    const days =
      signinBody && signinBody.data && Array.isArray(signinBody.data.days) ? signinBody.data.days : [];
    const today = days.find((day) => day && day.is_today) ?? null;
    if (today) {
      const status = Number(today.status ?? 0);
      signin = {
        dayNo: Number(today.day_no ?? 0),
        points: Number(today.points ?? 0),
        status,
        statusText: status === 3 ? '已领取' : status === 1 ? '可领取' : '状态未知',
        cycle: days.map((day) => ({
          dayNo: Number(day.day_no ?? 0),
          points: Number(day.points ?? 0),
          status: Number(day.status ?? 0),
          isToday: Boolean(day.is_today),
        })),
      };
    }
  } catch {
    signin = null;
  }

  return {
    ok: true,
    region: auth.region || 'unknown',
    nowMs: now,
    updatedAt: localStamp(now),
    totalCount: Number(detailsBody.total_count ?? batches.length),
    granted,
    consumed,
    remaining,
    expiringSoon: batches
      .filter((item) => item.remaining > 0 && item.daysLeft <= 7)
      .reduce((total, item) => total + item.remaining, 0),
    nextExpiry: next
      ? { expiresAt: next.expiresAt, daysLeft: next.daysLeft, remaining: next.remaining }
      : null,
    batches,
    signin,
  };
}

/**
 * 读取持久化快照（写入 dataDir，原子写）。
 * @param {string} dataDir
 * @returns {Promise<any|null>}
 */
async function readSnapshotFile(dataDir) {
  try {
    const raw = await readFile(join(dataDir, 'credits-snapshot.json'), 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * 原子写入快照。
 * @param {string} dataDir
 * @param {any} snapshot
 */
async function writeSnapshotFile(dataDir, snapshot) {
  try {
    await mkdir(dataDir, { recursive: true });
    const target = join(dataDir, 'credits-snapshot.json');
    const temp = `${target}.tmp`;
    await writeFile(temp, JSON.stringify(snapshot), 'utf8');
    await rename(temp, target);
  } catch {
    // 快照写入失败不影响本次读取结果
  }
}

/**
 * @param {any} context
 * @returns {Promise<any>}
 */
export async function start(context) {
  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
  const dataDir = context.dataDir;

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');

    const sendJson = (status, payload) => {
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(payload));
    };

    if (request.method === 'GET' && url.pathname === '/dashboard') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(clientEntry);
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/credits') {
      const fresh = cached && Date.now() - cachedAt < CACHE_TTL_MS;
      if (fresh) {
        sendJson(200, cached);
        return;
      }
      loadSnapshot()
        .then(async (snapshot) => {
          cached = snapshot;
          cachedAt = Date.now();
          await writeSnapshotFile(dataDir, snapshot);
          sendJson(200, snapshot);
        })
        .catch(async (error) => {
          const stale = await readSnapshotFile(dataDir);
          const code = error instanceof MiniAppError ? error.code : 'api_error';
          const message = error instanceof Error ? error.message : '查询失败';
          context.logger.warn('miniapp.credits.read_failed', { code });
          sendJson(code === 'no_login' || code === 'token_expired' ? 503 : 502, {
            ok: false,
            code,
            message,
            stale: stale ?? null,
          });
        });
      return;
    }

    sendJson(404, { ok: false, code: 'not_found', message: '未找到该路径' });
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('miniapp.credits.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    await close(server);
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

/**
 * @param {import('node:http').Server} server
 * @param {string} host
 * @param {number} port
 */
function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve();
    });
  });
}

/**
 * @param {import('node:http').Server} server
 */
function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
