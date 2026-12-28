// Public GitHub repository archives only. Every request and redirect stays on the GitHub hosts
// below; no credentials, cookies, GitHub API calls or third-party HTTP client are involved.

import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';

export const GITHUB_MAX_BYTES = 32 * 1024 * 1024;
export const GITHUB_TIMEOUT_MS = 60_000;
const ALLOWED_HOSTS = new Set(['github.com', 'www.github.com', 'codeload.github.com']);
const PAGE_HOSTS = new Set(['github.com', 'www.github.com']);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;
const MAX_URL_LENGTH = 4096;
const OWNER = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?';
const REPO = '[A-Za-z0-9._-]{1,100}';
const RESERVED_NAMES = new Set([
  'about', 'apps', 'blog', 'collections', 'contact', 'customer-stories', 'enterprise',
  'events', 'explore', 'features', 'git-guides', 'issues', 'login', 'logout',
  'marketplace', 'new', 'notifications', 'orgs', 'organizations', 'pricing',
  'search', 'security', 'settings', 'site', 'sponsors', 'topics', 'trending',
]);

export class GitHubError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'GitHubError';
    this.code = code;
  }
}

/**
 * Route every URL-shaped input through the GitHub parser so HTTP and other hosts get a precise
 * refusal instead of being mistaken for relative filesystem paths.
 *
 * @param {string} raw
 * @returns {boolean}
 */
export function isGitHubInput(raw) {
  return typeof raw === 'string' && /^[a-z][a-z0-9+.-]*:\/\//iu.test(raw.trimStart());
}

export function isGitHubUrl(raw, allowDownloadHost = false) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_URL_LENGTH || /\s|\u0000/iu.test(raw)) return false;
  if (!allowDownloadHost) {
    try {
      parseGitHubUrl(raw);
      return true;
    } catch {
      return false;
    }
  }
  const hosts = '(?:www\\.)?github\\.com|codeload\\.github\\.com';
  return new RegExp(`^https://${hosts}/`, 'iu').test(raw);
}

/**
 * Parse only a repository page or its /tree/<ref> link. The ref may contain slashes; query strings,
 * fragments, extra page routes, credentials and non-HTTPS schemes are rejected.
 *
 * @param {string} raw
 * @returns {{ owner: string, repo: string, ref: string | null, url: string, downloadUrl: string }}
 */
export function parseGitHubUrl(raw) {
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new GitHubError('invalid-github-url', '请填写 GitHub 仓库链接或绝对路径。');
  }
  if (raw.length > MAX_URL_LENGTH) throw new GitHubError('invalid-github-url', 'GitHub 链接太长，最多 4096 个字符。');
  if (/\s|\u0000/iu.test(raw)) throw new GitHubError('invalid-github-url', 'GitHub 链接里不能有空白或 NUL 字符。');
  if (!/^https:\/\/(?:www\.)?github\.com\//iu.test(raw)) {
    throw new GitHubError('invalid-github-url', '只接受 github.com 或 www.github.com 的 HTTPS 仓库链接，不接受其它域名或 HTTP。');
  }

  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new GitHubError('invalid-github-url', '这个 GitHub 链接无法解析，请填完整的 https://github.com/<owner>/<repo> 链接。');
  }
  if (url.protocol !== 'https:' || !PAGE_HOSTS.has(url.hostname.toLowerCase())) {
    throw new GitHubError('invalid-github-url', '只接受 github.com 或 www.github.com 的 HTTPS 仓库链接。');
  }
  if (url.username !== '' || url.password !== '' || /^https:\/\/[^/]+:\d+(?:\/|$)/iu.test(raw)) {
    throw new GitHubError('invalid-github-url', 'GitHub 链接里不能带用户名、密码或端口。');
  }
  if (url.search !== '' || url.hash !== '' || raw.includes('?') || raw.includes('#')) {
    throw new GitHubError('invalid-github-url', 'GitHub 链接不能带 query 或 fragment。');
  }
  const rawPath = /^https:\/\/[^/]+(\/[^?#]*)?$/iu.exec(raw)?.[1] ?? '';
  if (rawPath.split('/').some((part) => part === '.' || part === '..')) {
    throw new GitHubError('invalid-github-url', 'GitHub 链接不能包含 "." 或 ".." 路径段。');
  }

  const pathParts = url.pathname.split('/');
  if (pathParts.at(-1) === '') pathParts.pop();
  if (pathParts[0] === '') pathParts.shift();
  let parts;
  try {
    parts = pathParts.map(decodeSegment);
  } catch {
    throw new GitHubError('invalid-github-url', 'GitHub 链接的路径编码不正确。');
  }
  if (parts.length < 2 || !new RegExp(`^${OWNER}$`, 'u').test(parts[0]) || !new RegExp(`^${REPO}$`, 'u').test(parts[1])) {
    throw new GitHubError('invalid-github-url', '链接必须同时包含 owner 和 repo，不能是用户或组织主页。');
  }
  if (RESERVED_NAMES.has(parts[1].toLowerCase())) {
    throw new GitHubError('invalid-github-url', '这个链接不是可下载的仓库主页。');
  }

  let ref = null;
  if (parts.length > 2) {
    if (parts.length < 4 || parts[2] !== 'tree') {
      throw new GitHubError('invalid-github-url', '只接受仓库主页或 /tree/<ref> 链接。');
    }
    const refParts = parts.slice(3);
    if (refParts.some((part) => /[\u0000- \u007f~^:?*\[\\]/u.test(part) || part.endsWith('.lock') || part === '@')) {
      throw new GitHubError('invalid-github-url', 'ref 里有不支持的字符或无效路径段。');
    }
    ref = refParts.join('/');
  }

  const owner = parts[0];
  const repo = parts[1];
  const canonical = `https://github.com/${owner}/${repo}${ref === null ? '' : `/tree/${ref}`}`;
  // legacy.zip/<ref> accepts a branch, tag or commit, including refs that contain slashes.
  const encodedRef = (ref ?? 'HEAD').split('/').map(encodeURIComponent).join('/');
  return {
    owner,
    repo,
    ref,
    url: canonical,
    downloadUrl: `https://codeload.github.com/${owner}/${repo}/legacy.zip/${encodedRef}`,
  };
}

function decodeSegment(value) {
  let decoded;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    throw new GitHubError('invalid-github-url', 'GitHub 链接的路径编码不正确。');
  }
  if (decoded === '' || decoded === '.' || decoded === '..' || /[/\\?#\u0000-\u001f\u007f]/u.test(decoded)) {
    throw new GitHubError('invalid-github-url', 'GitHub 链接不能包含空段或特殊路径段。');
  }
  return decoded;
}

function contentLength(response) {
  const raw = response.headers['content-length'];
  if (raw === undefined) return null;
  if (!/^\d+$/u.test(String(raw))) throw new GitHubError('github-bad-response', 'GitHub 返回了无效的 Content-Length。');
  const size = Number(raw);
  if (!Number.isSafeInteger(size)) throw new GitHubError('github-bad-response', 'GitHub 返回了无效的 Content-Length。');
  return size;
}

async function writeAll(handle, chunk) {
  let offset = 0;
  while (offset < chunk.length) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset, null);
    if (bytesWritten === 0) throw new GitHubError('github-download-failed', 'GitHub 下载写入临时文件失败。');
    offset += bytesWritten;
  }
}

/**
 * Stream a public archive to disk. The injectable request keeps redirect, timeout and size-limit
 * tests offline; production always uses node:https.
 *
 * @param {{ dataDir: string, url: string, timeoutMs?: number, maxBytes?: number, now?: () => number,
 *                    setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout,
 *                    request?: typeof https.request, fs?: typeof fs }} options
 * @returns {Promise<{ path: string, directory: string, metadata: object }>}
 */
export async function downloadGitHubArchive(options) {
  const { dataDir, url } = options;
  const parsed = parseGitHubUrl(url);
  const timeoutMs = options.timeoutMs ?? GITHUB_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? GITHUB_MAX_BYTES;
  const now = options.now ?? Date.now;
  const setTimer = options.setTimer ?? setTimeout;
  const clearTimer = options.clearTimer ?? clearTimeout;
  const request = options.request ?? https.request;
  const fileSystem = options.fs ?? fs;
  const started = now();
  let directory;
  let file;
  let handle;
  let timer;
  let activeRequest;
  let activeResponse;
  let timedOut = false;
  let timeoutFailure;

  const timeoutError = () => {
    if (!timeoutFailure) timeoutFailure = new GitHubError('github-timeout', `GitHub 下载超过 ${Math.ceil(timeoutMs / 1000)} 秒总超时。`);
    return timeoutFailure;
  };
  const checkTime = () => {
    if (now() - started >= timeoutMs) throw timeoutError();
  };
  const deadline = new Promise((_resolve, reject) => {
    timer = setTimer(() => {
      timedOut = true;
      const error = timeoutError();
      activeRequest?.destroy(error);
      activeResponse?.destroy(error);
      reject(error);
    }, Math.max(0, timeoutMs - (now() - started)));
  });
  const wait = (promise) => Promise.race([promise, deadline]);

  try {
    checkTime();
    await wait(fileSystem.promises.mkdir(dataDir, { recursive: true }));
    directory = await wait(fileSystem.promises.mkdtemp(path.join(dataDir, 'github-')));
    file = path.join(directory, 'archive.zip');
    handle = await wait(fileSystem.promises.open(file, 'wx'));
    let next = assertAllowedDownloadUrl(parsed.downloadUrl);
    let received = 0;
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
      checkTime();
      const response = await wait(new Promise((resolve, reject) => {
        let req;
        try {
          req = request(next, { headers: { 'user-agent': 'skill-inspector' } }, (value) => {
            activeRequest = undefined;
            resolve(value);
          });
          activeRequest = req;
        } catch (error) {
          reject(error);
          return;
        }
        req.once('error', reject);
        req.end();
      }));
      activeResponse = response;
      if (REDIRECT_STATUSES.has(response.statusCode)) {
        const location = response.headers.location;
        response.resume?.();
        if (typeof location !== 'string' || location.length === 0) {
          throw new GitHubError('github-redirect-invalid', 'GitHub 重定向没有提供有效的 Location。');
        }
        let redirected;
        try {
          redirected = new URL(location, next);
        } catch {
          throw new GitHubError('github-redirect-invalid', 'GitHub 重定向地址无法解析。');
        }
        next = assertAllowedDownloadUrl(redirected.href);
        activeResponse = undefined;
        if (redirects === MAX_REDIRECTS) throw new GitHubError('github-redirect-limit', 'GitHub 重定向次数过多。');
        continue;
      }
      if (response.statusCode !== 200) {
        response.resume?.();
        throw new GitHubError(
          'github-download-failed',
          `GitHub 下载失败（HTTP ${response.statusCode ?? 'unknown'}）。请检查仓库是否为公开仓库，以及 ref 是否存在。`,
        );
      }
      const length = contentLength(response);
      if (length !== null && length > maxBytes) {
        response.resume?.();
        throw new GitHubError('github-too-large', `GitHub archive 有 ${length} 字节，超过 ${maxBytes} 字节上限，没有读取。`);
      }
      for await (const value of response) {
        checkTime();
        const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
        received += chunk.length;
        if (received > maxBytes) {
          throw new GitHubError('github-too-large', `GitHub archive 超过 ${maxBytes} 字节上限，下载已停止。`);
        }
        await writeAll(handle, chunk);
      }
      activeResponse = undefined;
      break;
    }
    checkTime();
    if (received === 0) throw new GitHubError('github-bad-response', 'GitHub 返回了空的 archive。');
    clearTimer(timer);
    timer = undefined;
    await handle.close();
    handle = undefined;
    return {
      path: file,
      directory,
      metadata: { originalUrl: url, canonicalUrl: parsed.url, downloadUrl: parsed.downloadUrl },
    };
  } catch (error) {
    activeRequest?.destroy();
    activeResponse?.destroy();
    if (timer !== undefined) clearTimer(timer);
    if (handle !== undefined) await handle.close().catch(() => {});
    if (directory !== undefined) await fileSystem.promises.rm(directory, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    if (timedOut || timeoutFailure !== undefined) throw timeoutError();
    if (error instanceof GitHubError) throw error;
    throw new GitHubError('github-download-failed', `GitHub 下载失败：${error.message}`);
  }
}

/**
 * @param {string} raw
 * @returns {string}
 */
export function assertAllowedDownloadUrl(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_URL_LENGTH || /\s|\u0000/iu.test(raw)) {
    throw new GitHubError('github-redirect-host', 'GitHub 重定向到了白名单之外的主机。');
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new GitHubError('github-redirect-host', 'GitHub 重定向地址无法解析。');
  }
  if (
    parsed.protocol !== 'https:' ||
    !ALLOWED_HOSTS.has(parsed.hostname.toLowerCase()) ||
    parsed.port !== '' ||
    parsed.username !== '' ||
    parsed.password !== ''
  ) {
    throw new GitHubError('github-redirect-host', 'GitHub 重定向到了白名单之外的主机或端口。');
  }
  return parsed.href;
}

/**
 * Run a scan while the temporary archive directory exists, then remove it on success or failure.
 *
 * @param {{ dataDir: string, url: string, scan: (zipPath: string, github: object) => object,
 *           timeoutMs?: number, maxBytes?: number, fs?: typeof fs }} options
 * @returns {object}
 */
export async function withGitHubArchive(options) {
  const fileSystem = options.fs ?? fs;
  const downloaded = await downloadGitHubArchive(options);
  try {
    return await options.scan(downloaded.path, downloaded.metadata);
  } finally {
    await fileSystem.promises.rm(downloaded.directory, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
  }
}
