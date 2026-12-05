// 宿主文件的访问规则：哪些路径能读、什么时候能读、读出来的记录哪一条算数。
//
// 这些规则单独成模块，node:test 可以直接覆盖，不用起服务。
// 读取一律发生在 Node 进程内，凭据不会随任何响应下发到页面。

import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * 只看文件类型，不打开文件内容。
 * @param {string} path
 * @returns {Promise<boolean>}
 */
export async function isFile(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * @param {string} path
 * @returns {Promise<boolean>}
 */
export async function isDirectory(path) {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 运行时根目录的候选顺序：环境变量优先，最后回落 ~/.minimax。
 * @param {Record<string, string | undefined>} env
 * @param {string} home
 * @returns {string[]}
 */
export function runtimeRootCandidates(env = process.env, home = homedir()) {
  return [
    env.MINIMAX_DATA_DIR,
    env.MAVIS_DATA_DIR,
    env.MCODE_DATA_DIR,
    join(home, '.minimax'),
  ].filter((value) => typeof value === 'string' && value.length > 0);
}

/**
 * 递归收集认证目录下的凭据文件（目录层级随版本变化，这里按深度上限扫描）。
 * @param {string} dir
 * @param {number} depth
 * @returns {Promise<string[]>}
 */
export async function collectAuthFiles(dir, depth = 0) {
  if (depth > 4) return [];
  /** @type {string[]} */
  const files = [];
  /** @type {import('node:fs').Dirent[]} */
  let entries = [];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      files.push(...(await collectAuthFiles(join(dir, entry.name), depth + 1)));
    } else if (entry.name === 'auth.json' || entry.name === 'auth-state.json') {
      files.push(join(dir, entry.name));
    }
  }
  return files;
}

/**
 * 这个根目录下有没有登录凭据的痕迹。
 * @param {string} root
 * @returns {Promise<boolean>}
 */
export async function hasAuthEvidence(root) {
  if (await isDirectory(join(root, 'auth', 'prod'))) return true;
  const files = await collectAuthFiles(join(root, 'auth'), 0);
  return files.some((file) => file.endsWith('auth.json'));
}

/**
 * 解析运行时根目录。
 *
 * 优先选「真的有登录凭据」的候选：环境变量指到另一个目录时，
 * 若按别的线索回落，就会落到 ~/.minimax 上，变成另一个登录。
 * 运行时数据库只用来判断这是不是运行时根目录——只看文件类型，不打开内容。
 * @param {Record<string, string | undefined>} env
 * @param {string} home
 * @returns {Promise<string>}
 */
export async function resolveRuntimeRoot(env = process.env, home = homedir()) {
  const candidates = runtimeRootCandidates(env, home);
  for (const candidate of candidates) {
    if (await hasAuthEvidence(candidate)) return candidate;
  }
  for (const candidate of candidates) {
    if (await isFile(join(candidate, 'v2', 'sqlite', 'runtime-state.sqlite'))) return candidate;
  }
  return candidates[candidates.length - 1] || join(home, '.minimax');
}

/**
 * 挑一条可以用的登录记录。
 *
 * 必须带一个明确的、还没过期的 expiresAtMs：过期时间缺失或为 0 的记录
 * 没法证明自己还有效，不拿它去请求账号接口。
 * @param {any[]} records
 * @param {number} nowMs
 * @returns {{ status: 'ok' | 'expired' | 'missing', accessToken?: string, expiresAtMs?: number }}
 */
export function selectAuthRecord(records, nowMs) {
  const list = Array.isArray(records) ? records : [];
  let best = null;
  let sawToken = false;
  for (const value of list) {
    if (!value || typeof value !== 'object') continue;
    const accessToken = typeof value.accessToken === 'string' ? value.accessToken : '';
    if (!accessToken) continue;
    sawToken = true;
    const expiresAtMs = Number(value.expiresAtMs);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= 0) continue;
    if (expiresAtMs <= nowMs + 60_000) continue;
    if (!best || expiresAtMs > best.expiresAtMs) best = { accessToken, expiresAtMs };
  }
  if (best) {
    return { status: 'ok', accessToken: best.accessToken, expiresAtMs: best.expiresAtMs };
  }
  return { status: sawToken ? 'expired' : 'missing' };
}

/**
 * 账号接口的报错文案由我们自己给。
 * 服务端返回的 status_msg 原样透出，等于把接口的原始文本带到界面上，不做。
 * @param {number} statusCode
 * @returns {{ zh: string, en: string }}
 */
export function accountErrorText(statusCode) {
  const code = Number(statusCode);
  if (code === 1004) {
    return {
      zh: 'MiniMax Code 登录状态已过期，请重新登录',
      en: 'Your MiniMax Code session has expired, please sign in again',
    };
  }
  return {
    zh: `账号接口返回错误（${code}）`,
    en: `The account API returned an error (${code})`,
  };
}
