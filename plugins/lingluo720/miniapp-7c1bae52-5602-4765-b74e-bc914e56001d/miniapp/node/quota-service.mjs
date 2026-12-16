// @ts-check
/**
 * MiniMax 订阅套餐（M Plan / Token Plan）额度查询。
 *
 * 只有在用户于页面里显式开启「实时套餐额度」并选择凭据与站点后才会被调用：
 * - credential: 'env'  → 环境变量 MINIMAX_API_KEY
 *               'file' → MINIMAX_QUOTA_KEY_FILE、或默认 ~/.minimax-quota/keys.env 中的 MINIMAX_API_KEY
 * - region: 'cn' → https://api.minimax.cn；'global' → https://api.minimax.io
 *
 * 不会自动尝试另一个站点，也不会在未开启时读取凭据或发起网络请求。
 * 接口（与 minimax-quota 插件一致）：GET {host}/backend/account/token_plan/remains_percent
 * 鉴权：Authorization: Bearer <订阅 Key>。返回给页面的数据不包含 Key 或文件路径。
 */
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const QUOTA_CREDENTIALS = ['file', 'env'];
export const QUOTA_REGIONS = ['cn', 'global'];

const REGION_DEFS = {
  cn: { id: 'cn', label: '国内站', host: 'https://api.minimax.cn' },
  global: { id: 'global', label: '海外站', host: 'https://api.minimax.io' },
};
const PLAN_PATH = '/backend/account/token_plan/remains_percent';
const TIMEOUT_MS = 8000;
const AUTH_CODES = new Set([1003, 1004, 1016]);
const STATUS_TEXT = { 1: '正常', 2: '已用尽', 3: '无此限制' };

const ERROR_MESSAGES = {
  no_key_env: '未检测到环境变量 MINIMAX_API_KEY',
  no_key_file: '未检测到密钥文件中的 MINIMAX_API_KEY（~/.minimax-quota/keys.env）',
  auth: 'MiniMax 订阅 Key 鉴权失败',
  rate_limit: '额度接口请求过于频繁',
  server: 'MiniMax 额度服务暂时不可用',
  network: '无法连接 MiniMax 额度接口',
  unexpected: '无法识别的额度响应',
  invalid_config: '额度设置无效',
  aborted: '已取消',
};

export function isQuotaCredential(value) {
  return typeof value === 'string' && QUOTA_CREDENTIALS.includes(value);
}

export function isQuotaRegion(value) {
  return typeof value === 'string' && QUOTA_REGIONS.includes(value);
}

export function quotaRegionLabel(region) {
  return REGION_DEFS[region] ? REGION_DEFS[region].label : '';
}

function normalizeKey(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/^bearer\s+/i, '').trim();
}

function quotaKeyFile(env) {
  const custom = env && typeof env.MINIMAX_QUOTA_KEY_FILE === 'string' ? env.MINIMAX_QUOTA_KEY_FILE.trim() : '';
  return custom ? resolve(custom) : join(homedir(), '.minimax-quota', 'keys.env');
}

async function readKeyFromFile(file) {
  try {
    const text = await readFile(file, 'utf8');
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.charAt(0) === '#') continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      if (line.slice(0, eq).trim() !== 'MINIMAX_API_KEY') continue;
      let value = line.slice(eq + 1).trim();
      const last = value.length - 1;
      if (last >= 1 && ((value.charAt(0) === '"' && value.charAt(last) === '"') || (value.charAt(0) === "'" && value.charAt(last) === "'"))) {
        value = value.slice(1, -1);
      }
      return value.trim();
    }
    return '';
  } catch {
    return '';
  }
}

async function resolveKey(env, credential) {
  if (credential === 'env') {
    const key = normalizeKey(env && env.MINIMAX_API_KEY);
    return key ? { key, source: '环境变量' } : { key: '', source: '' };
  }
  if (credential === 'file') {
    const key = normalizeKey(await readKeyFromFile(quotaKeyFile(env)));
    return key ? { key, source: '密钥文件' } : { key: '', source: '' };
  }
  return { key: '', source: '' };
}

/** 仅报告两种凭据是否已配置（不返回 Key 内容，也不发起任何网络请求）。 */
export async function credentialAvailability(env) {
  const source = env || process.env;
  const envKey = normalizeKey(source.MINIMAX_API_KEY);
  const fileKey = await readKeyFromFile(quotaKeyFile(source));
  return { env: Boolean(envKey), file: Boolean(fileKey) };
}

function toFinite(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function parsePercent(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number.parseFloat(value.replace('%', '').trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseWindow(usedRaw, totalRaw, statusRaw, endMsRaw, remainsMsRaw) {
  const used = parsePercent(usedRaw);
  const total = parsePercent(totalRaw);
  const status = toFinite(statusRaw);
  let remaining = null;
  if (used !== null) {
    const base = total !== null ? total : 100;
    remaining = Math.max(0, Math.round((base - used) * 100) / 100);
  }
  return {
    usedPercent: used,
    remainingPercent: remaining,
    status,
    statusText: status !== null && STATUS_TEXT[status] ? STATUS_TEXT[status] : '',
    endTimeMs: toFinite(endMsRaw),
    remainsMs: toFinite(remainsMsRaw),
  };
}

function normalizePool(raw) {
  const entry = raw && typeof raw === 'object' ? raw : {};
  return {
    name: typeof entry.model_name === 'string' && entry.model_name ? entry.model_name : 'general',
    interval: parseWindow(
      entry.current_interval_used_percent,
      entry.current_interval_total_percent,
      entry.current_interval_status,
      entry.end_time,
      entry.remains_time
    ),
    weekly: parseWindow(
      entry.current_weekly_used_percent,
      entry.current_weekly_total_percent,
      entry.current_weekly_status,
      entry.weekly_end_time,
      entry.weekly_remains_time
    ),
  };
}

/**
 * @param {{ env?: NodeJS.ProcessEnv, credential?: string, region?: string, fetchImpl?: Function, timeoutMs?: number, signal?: AbortSignal }} [options]
 */
export async function fetchPlanQuota(options) {
  const opts = options || {};
  const env = opts.env || process.env;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const timeoutMs = opts.timeoutMs || TIMEOUT_MS;
  const fetchedAt = Date.now();
  const credential = opts.credential;
  const region = opts.region;

  if (!isQuotaCredential(credential) || !isQuotaRegion(region)) {
    return { ok: false, reason: 'invalid_config', message: ERROR_MESSAGES.invalid_config, credential: credential || '', region: region || '', fetchedAt };
  }
  const keyInfo = await resolveKey(env, credential);
  if (!keyInfo.key) {
    const reason = credential === 'env' ? 'no_key_env' : 'no_key_file';
    return { ok: false, reason, message: ERROR_MESSAGES[reason], credential, region, fetchedAt };
  }
  if (opts.signal && opts.signal.aborted) {
    return { ok: false, reason: 'aborted', message: ERROR_MESSAGES.aborted, credential, region, fetchedAt };
  }

  const host = REGION_DEFS[region];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let aborted = false;
  const onAbort = () => {
    aborted = true;
    controller.abort();
  };
  if (opts.signal) opts.signal.addEventListener('abort', onAbort, { once: true });
  try {
    let response;
    let text = '';
    try {
      response = await fetchImpl(host.host + PLAN_PATH, {
        method: 'GET',
        headers: { Authorization: 'Bearer ' + keyInfo.key, Accept: 'application/json' },
        redirect: 'error',
        signal: controller.signal,
      });
      text = await response.text();
    } catch {
      const reason = aborted ? 'aborted' : 'network';
      return { ok: false, reason, message: ERROR_MESSAGES[reason], credential, region, fetchedAt };
    }
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    const base = data && data.base_resp && typeof data.base_resp === 'object' ? data.base_resp : null;
    const code = base ? toFinite(base.status_code) : null;
    if (response.status === 200 && code === 0 && data && Array.isArray(data.model_remains) && data.model_remains.length > 0) {
      return {
        ok: true,
        region,
        regionLabel: host.label,
        credential,
        keySource: keyInfo.source,
        pools: data.model_remains.map(normalizePool),
        fetchedAt,
      };
    }
    let reason = 'unexpected';
    if ((code !== null && AUTH_CODES.has(code)) || response.status === 401 || response.status === 403) reason = 'auth';
    else if (code === 1002 || response.status === 429) reason = 'rate_limit';
    else if (response.status >= 500 || code === 1001 || code === 1013) reason = 'server';
    return { ok: false, reason, message: ERROR_MESSAGES[reason] || ERROR_MESSAGES.unexpected, credential, region, fetchedAt };
  } finally {
    clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
  }
}
