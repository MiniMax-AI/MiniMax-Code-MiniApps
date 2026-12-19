// @ts-check

/**
 * MiniMax Code 积分到期看板 —— Node 服务。
 *
 * 数据来源：读取本机 MiniMax Code 登录态（%USERPROFILE%\.minimax\auth\prod\<region>\mcode-public\auth.json），
 * 调用官方接口拉取积分批次明细与今日签到状态。
 *
 * 安全约定：
 * - 默认不读取本机登录态文件。用户必须在页面上显式开启「读取本机登录态」后，Node 才会去碰该文件。
 * - 开启后列出所有可用账号（含区域与掩码标识），由用户明确选择；不按目录顺序或记录顺序静默取第一个。
 * - 内存缓存与磁盘快照都按账号绑定；账号切换后不会返回上一个账号的数据。
 * - 凭据只在 Node 侧使用，绝不下发给页面，也不出现在日志和错误响应里。
 */

import { readFile, writeFile, mkdir, rename, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';

const AUTH_ROOT = join(homedir(), '.minimax', 'auth', 'prod');
const HOSTS = { cn: 'https://agent.minimax.cn' };
const DEFAULT_HOST = 'https://agent.minimax.io';
const CACHE_TTL_MS = 60_000;
const DAY_MS = 86_400_000;

/** @type {Map<string, {snapshot: any, at: number}>} */
const cache = new Map();

class MiniAppError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {any} [extra]
   */
  constructor(code, message, extra) {
    super(message);
    this.code = code;
    this.extra = extra ?? null;
  }
}

/**
 * 读取持久化的设置（授权与账号选择）。
 * @param {string} dataDir
 * @returns {Promise<{consent: boolean, accountId: string|null}>}
 */
async function readSettings(dataDir) {
  try {
    const raw = await readFile(join(dataDir, 'settings.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return {
      consent: parsed?.consent === true,
      accountId: typeof parsed?.accountId === 'string' && parsed.accountId ? parsed.accountId : null,
    };
  } catch {
    return { consent: false, accountId: null };
  }
}

/**
 * 原子写入设置。
 * @param {string} dataDir
 * @param {{consent: boolean, accountId: string|null}} settings
 */
async function writeSettings(dataDir, settings) {
  try {
    await mkdir(dataDir, { recursive: true });
    const target = join(dataDir, 'settings.json');
    const temp = `${target}.tmp`;
    await writeFile(temp, JSON.stringify(settings), 'utf8');
    await rename(temp, target);
  } catch {
    // 设置写入失败不影响本次响应
  }
}

/**
 * 生成账号的稳定标识与可展示标签（不含任何凭据）。
 * @param {string} region
 * @param {string} recordKey
 * @param {number} generation
 */
function describeAccount(region, recordKey, generation) {
  const tail = recordKey.split(/[_\s]+/).filter(Boolean).at(-1) ?? recordKey;
  const masked = tail.length > 10 ? `${tail.slice(0, 5)}***${tail.slice(-4)}` : `${tail.slice(0, 3)}***`;
  return {
    id: `${region}:${recordKey}`,
    region,
    label: `${region} · ${masked}`,
    generation,
  };
}

/**
 * 枚举本机所有可用登录账号。不读取任何令牌内容以外的信息，也不写回。
 * @returns {Promise<any[]>}
 */
async function discoverAccounts() {
  /** @type {any[]} */
  const accounts = [];
  let regions = [];
  try {
    const entries = await readdir(AUTH_ROOT, { withFileTypes: true });
    regions = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch {
    return accounts;
  }

  for (const region of regions) {
    const file = join(AUTH_ROOT, region, 'mcode-public', 'auth.json');
    let parsed;
    try {
      parsed = JSON.parse(await readFile(file, 'utf8'));
    } catch {
      continue;
    }
    const records = parsed && typeof parsed === 'object' ? parsed.records : null;
    if (!records || typeof records !== 'object') continue;
    for (const [recordKey, record] of Object.entries(records)) {
      if (!record || typeof record.accessToken !== 'string' || !record.accessToken) continue;
      const expiresAtMs = Number(record.expiresAtMs ?? 0);
      const info = describeAccount(region, recordKey, Number(record.generation ?? 0));
      accounts.push({
        ...info,
        host: HOSTS[region] ?? DEFAULT_HOST,
        tokenType: typeof record.tokenType === 'string' && record.tokenType ? record.tokenType : 'Bearer',
        accessToken: record.accessToken,
        expiresAtMs,
        expired: expiresAtMs > 0 && expiresAtMs <= Date.now(),
      });
    }
  }
  // 最新有效的排在前面，但绝不自动替用户选。
  accounts.sort((a, b) => Number(a.expired) - Number(b.expired) || b.expiresAtMs - a.expiresAtMs);
  return accounts;
}

/**
 * 只返回可安全展示的账号信息。
 * @param {any[]} accounts
 */
function publicAccounts(accounts) {
  return accounts.map((account) => ({
    id: account.id,
    region: account.region,
    label: account.label,
    generation: account.generation,
    expiresAtMs: account.expiresAtMs,
    expired: account.expired,
  }));
}

/**
 * 解析要使用的账号。不会静默回退到别的账号。
 * @param {any[]} accounts
 * @param {string|null} accountId
 */
function resolveAccount(accounts, accountId) {
  if (accountId) {
    const found = accounts.find((account) => account.id === accountId);
    if (!found) {
      throw new MiniAppError(
        'account_not_found',
        '选择的账号已不在本机登录态中，请重新选择。',
        { accounts: publicAccounts(accounts) },
      );
    }
    if (found.expired) {
      throw new MiniAppError(
        'token_expired',
        '所选账号的登录令牌已过期，请在 MiniMax Code 客户端重新登录该账号。',
        { accounts: publicAccounts(accounts) },
      );
    }
    return found;
  }
  const usable = accounts.filter((account) => !account.expired);
  if (usable.length === 1) return usable[0];
  if (usable.length === 0) {
    throw new MiniAppError(
      'token_expired',
      '本机没有可用的登录令牌，请在 MiniMax Code 客户端登录后再试。',
      { accounts: publicAccounts(accounts) },
    );
  }
  throw new MiniAppError('account_selection_required', '本机有多个已登录账号，请选择要查看哪一个。', {
    accounts: publicAccounts(accounts),
  });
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
 * 拉取指定账号的积分明细与签到状态。
 * @param {any} account
 * @returns {Promise<any>}
 */
async function loadSnapshot(account) {
  const base = `${account.host}/minimax-cloud/api/v1`;
  const detailsBody = await callApi(
    `${base}/credit/details?page_size=100`,
    account.tokenType,
    account.accessToken,
  );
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
      account.tokenType,
      account.accessToken,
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
    accountId: account.id,
    accountLabel: account.label,
    region: account.region,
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
 * 快照文件名与账号绑定。
 * @param {string} accountId
 */
function snapshotName(accountId) {
  const hash = createHash('sha256').update(accountId).digest('hex').slice(0, 16);
  return `credits-${hash}.json`;
}

/**
 * 读取某个账号的持久化快照。
 * @param {string} dataDir
 * @param {string} accountId
 */
async function readSnapshotFile(dataDir, accountId) {
  try {
    const raw = await readFile(join(dataDir, snapshotName(accountId)), 'utf8');
    const parsed = JSON.parse(raw);
    // 账号不一致的快照一律不返回。
    if (!parsed || parsed.accountId !== accountId) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * 原子写入某个账号的快照。
 * @param {string} dataDir
 * @param {any} snapshot
 */
async function writeSnapshotFile(dataDir, snapshot) {
  try {
    await mkdir(dataDir, { recursive: true });
    const target = join(dataDir, snapshotName(snapshot.accountId));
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

    // 设置：默认关闭；未开启前完全不碰本机登录态文件。
    if (url.pathname === '/api/settings') {
      if (request.method === 'GET') {
        readSettings(dataDir)
          .then(async (settings) => {
            const accounts = settings.consent ? await discoverAccounts() : [];
            sendJson(200, {
              ok: true,
              consent: settings.consent,
              accountId: settings.accountId,
              accounts: publicAccounts(accounts),
            });
          })
          .catch((error) => {
            context.logger.warn('miniapp.credits.settings_failed');
            sendJson(500, { ok: false, code: 'settings_error', message: '读取设置失败' });
          });
        return;
      }
      if (request.method === 'POST') {
        let raw = '';
        request.on('data', (chunk) => {
          raw += chunk;
          if (raw.length > 64_000) request.destroy();
        });
        request.on('end', () => {
          readSettings(dataDir)
            .then(async (settings) => {
              let patch = {};
              try {
                patch = raw ? JSON.parse(raw) : {};
              } catch {
                patch = {};
              }
              const next = {
                consent: typeof patch.consent === 'boolean' ? patch.consent : settings.consent,
                accountId:
                  typeof patch.accountId === 'string' && patch.accountId ? patch.accountId : settings.accountId,
              };
              if (patch.accountId === null) next.accountId = null;
              await writeSettings(dataDir, next);
              const accounts = next.consent ? await discoverAccounts() : [];
              sendJson(200, {
                ok: true,
                consent: next.consent,
                accountId: next.accountId,
                accounts: publicAccounts(accounts),
              });
            })
            .catch(() => {
              sendJson(500, { ok: false, code: 'settings_error', message: '保存设置失败' });
            });
        });
        return;
      }
    }

    if (request.method === 'GET' && url.pathname === '/api/credits') {
      readSettings(dataDir)
        .then(async (settings) => {
          if (!settings.consent) {
            throw new MiniAppError(
              'consent_required',
              '尚未允许读取本机登录态。请先在页面上开启「读取本机登录态」。',
            );
          }
          const accounts = await discoverAccounts();
          if (accounts.length === 0) {
            throw new MiniAppError(
              'no_login',
              '未找到本机 MiniMax Code 登录态，请先在客户端登录一次。',
            );
          }
          const account = resolveAccount(accounts, settings.accountId);
          if (!settings.accountId) {
            // 只有一个可用账号时把它记为当前选择，之后不再重新推断。
            await writeSettings(dataDir, { consent: true, accountId: account.id });
          }

          const hit = cache.get(account.id);
          if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
            sendJson(200, hit.snapshot);
            return;
          }

          try {
            const snapshot = await loadSnapshot(account);
            cache.set(account.id, { snapshot, at: Date.now() });
            await writeSnapshotFile(dataDir, snapshot);
            sendJson(200, snapshot);
          } catch (error) {
            const stale = await readSnapshotFile(dataDir, account.id);
            const code = error instanceof MiniAppError ? error.code : 'api_error';
            const message = error instanceof Error ? error.message : '查询失败';
            context.logger.warn('miniapp.credits.read_failed', { code });
            sendJson(code === 'no_login' || code === 'token_expired' ? 503 : 502, {
              ok: false,
              code,
              message,
              accountId: account.id,
              stale: stale ?? null,
            });
          }
        })
        .catch((error) => {
          const code = error instanceof MiniAppError ? error.code : 'api_error';
          const message = error instanceof Error ? error.message : '查询失败';
          const extra = error instanceof MiniAppError ? error.extra : null;
          context.logger.warn('miniapp.credits.read_failed', { code });
          sendJson(code === 'consent_required' ? 403 : 502, {
            ok: false,
            code,
            message,
            ...(extra || {}),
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
