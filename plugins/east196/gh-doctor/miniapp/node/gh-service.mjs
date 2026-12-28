// @ts-check
/**
 * gh doctor domain service.
 *
 * Every check runs a fixed, read-only command. The page can never choose the
 * program, the arguments or the working directory on its own: it submits a
 * target directory, and this module maps that to a bounded, validated command.
 */

import { spawn } from 'node:child_process';
import { access, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { delimiter, join, resolve } from 'node:path';

const COMMAND_TIMEOUT_MS = 15000;
const LOGIN_CODE_TIMEOUT_MS = 20000;
const MAX_OUTPUT_CHARS = 64 * 1024;
const MAX_HISTORY = 20;
const STATE_FILE_NAME = 'gh-doctor-state.json';
const TOKEN_PATTERN = /\b(?:gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{16,})\b/g;
const DEVICE_CODE_LABELLED_PATTERN = /one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/i;
const DEVICE_CODE_LINE_PATTERN = /^[^\S\n]*([A-Z0-9]{4}-[A-Z0-9]{4})[^\S\n]*$/m;

/* ------------------------------------------------------------------ *
 * Command execution
 * ------------------------------------------------------------------ */

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd?: string, timeoutMs?: number, signal?: AbortSignal, input?: string }} [options]
 */
export function runCommand(command, args, options = {}) {
  const { cwd, timeoutMs = COMMAND_TIMEOUT_MS, signal, input } = options;
  return new Promise((settle) => {
    /** @type {import('node:child_process').ChildProcessWithoutNullStreams} */
    let child;
    try {
      child = spawn(command, args, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      settle({ ok: false, exitCode: null, stdout: '', stderr: '', failure: classifySpawnError(error), timedOut: false });
      return;
    }

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const finish = (/** @type {any} */ result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      settle(result);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killChild(child);
    }, timeoutMs);

    const onAbort = () => {
      aborted = true;
      killChild(child);
    };

    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout = appendBounded(stdout, chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr = appendBounded(stderr, chunk);
    });
    child.on('error', (error) => {
      finish({
        ok: false,
        exitCode: null,
        stdout,
        stderr,
        failure: classifySpawnError(error),
        timedOut,
      });
    });
    child.on('close', (exitCode) => {
      finish({
        ok: exitCode === 0 && !timedOut && !aborted,
        exitCode,
        stdout,
        stderr,
        failure: timedOut ? 'timeout' : aborted ? 'aborted' : null,
        timedOut,
      });
    });

    if (input !== undefined && child.stdin.writable) child.stdin.write(input);
    child.stdin.end();
  });
}

/** @param {import('node:child_process').ChildProcess} child */
function killChild(child) {
  try {
    child.kill();
  } catch {
    /* the child is already gone */
  }
}

/** @param {unknown} error */
function classifySpawnError(error) {
  const code = error && typeof error === 'object' && 'code' in error ? String(/** @type {any} */ (error).code) : '';
  if (code === 'ENOENT') return 'command_not_found';
  if (code === 'EACCES') return 'permission_denied';
  return 'spawn_failed';
}

/**
 * @param {string} current
 * @param {string} chunk
 */
function appendBounded(current, chunk) {
  const next = current + chunk;
  return next.length > MAX_OUTPUT_CHARS ? next.slice(next.length - MAX_OUTPUT_CHARS) : next;
}

/**
 * @param {unknown} value
 * @param {number} [limit]
 */
export function sanitizeText(value, limit = 600) {
  return String(value ?? '')
    .replace(TOKEN_PATTERN, '***')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, limit);
}

/** @param {string} text */
function firstMeaningfulLine(text) {
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed && !/^[✓✗×]/.test(trimmed)) return trimmed;
  }
  return '';
}

/* ------------------------------------------------------------------ *
 * Persisted state
 * ------------------------------------------------------------------ */

/** @returns {any} */
function defaultState() {
  return {
    consents: {
      command: { granted: false, at: null },
      browser: { granted: false, at: null },
      repo: { granted: false, path: null, at: null },
    },
    lastCheck: null,
    history: [],
  };
}

/**
 * @param {any} raw
 * @returns {any}
 */
function normalizeState(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== 'object') return base;
  const consents = raw.consents && typeof raw.consents === 'object' ? raw.consents : {};
  base.consents.command = normalizeConsent(consents.command);
  base.consents.browser = normalizeConsent(consents.browser);
  const repo = consents.repo && typeof consents.repo === 'object' ? consents.repo : {};
  base.consents.repo = {
    granted: repo.granted === true,
    path: typeof repo.path === 'string' && repo.path ? repo.path : null,
    at: typeof repo.at === 'string' ? repo.at : null,
  };
  base.lastCheck = raw.lastCheck && typeof raw.lastCheck === 'object' ? raw.lastCheck : null;
  base.history = Array.isArray(raw.history) ? raw.history.slice(0, MAX_HISTORY) : [];
  return base;
}

/**
 * @param {any} value
 * @returns {{ granted: boolean, at: string | null }}
 */
function normalizeConsent(value) {
  if (!value || typeof value !== 'object') return { granted: false, at: null };
  return {
    granted: value.granted === true,
    at: typeof value.at === 'string' ? value.at : null,
  };
}

/* ------------------------------------------------------------------ *
 * Doctor service
 * ------------------------------------------------------------------ */

/**
 * @param {{ dataDir: string, signal: AbortSignal, logger: any }} options
 */
export function createDoctorService(options) {
  const { dataDir, signal, logger } = options;
  const stateFile = join(dataDir, STATE_FILE_NAME);

  /** @type {any} */
  let state = defaultState();
  /** @type {string | null} */
  let loadWarning = null;
  /** @type {any} */
  let login = null;

  /**
   * @param {string} target
   * @param {any} payload
   */
  const writeState = async (target, payload) => {
    const temporary = `${target}.tmp`;
    await writeFile(temporary, JSON.stringify(payload, null, 2), 'utf8');
    await rename(temporary, target);
  };

  const persist = async () => {
    try {
      await writeState(stateFile, state);
    } catch (error) {
      logger.warn('miniapp.state.persist_failed', { reason: error instanceof Error ? error.name : 'unknown' });
    }
  };

  const load = async () => {
    try {
      const raw = await readFile(stateFile, 'utf8');
      state = normalizeState(JSON.parse(raw));
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String(/** @type {any} */ (error).code) : '';
      if (code !== 'ENOENT') {
        // Keep the original bytes: move the unreadable file aside instead of clearing it.
        try {
          await rename(stateFile, `${stateFile}.unreadable-${Date.now()}`);
        } catch {
          /* keep going with defaults */
        }
        loadWarning = '本地状态文件无法读取，已保留原文件并使用默认设置。';
        logger.warn('miniapp.state.unreadable');
      }
    }
  };

  /* --------------------------- consent --------------------------- */

  /**
   * @param {string} scope
   * @param {boolean} granted
   * @param {string | null} path
   */
  const setConsent = async (scope, granted, path) => {
    const at = new Date().toISOString();
    if (scope === 'command') {
      state.consents.command = { granted, at: granted ? at : null };
    } else if (scope === 'browser') {
      state.consents.browser = { granted, at: granted ? at : null };
    } else if (scope === 'repo') {
      if (granted) {
        if (!path) throw httpError(400, 'missing_path', '缺少仓库目录路径。');
        const resolved = resolve(path);
        const info = await stat(resolved).catch(() => null);
        if (!info) throw httpError(400, 'path_not_found', '目录不存在，请检查路径。');
        if (!info.isDirectory()) throw httpError(400, 'not_a_directory', '该路径不是目录。');
        state.consents.repo = { granted: true, path: resolved, at };
      } else {
        state.consents.repo = { granted: false, path: null, at: null };
      }
    } else {
      throw httpError(400, 'unknown_scope', '未知的授权范围。');
    }
    await persist();
    return publicState();
  };

  /* --------------------------- checks --------------------------- */

  /**
   * @param {string | null | undefined} directory
   */
  const runCheck = async (directory) => {
    if (!state.consents.command.granted) {
      throw httpError(403, 'command_consent_required', '需要先授权本机命令执行。');
    }

    const rawTarget = typeof directory === 'string' ? directory.trim() : '';
    /** @type {string | null} */
    let target = null;
    /** @type {any} */
    let repoScope = null;
    if (rawTarget) {
      target = resolve(rawTarget);
      const granted = state.consents.repo;
      const samePath = granted.path && normalizePath(granted.path) === normalizePath(target);
      if (granted.granted && samePath) {
        repoScope = { required: false, path: target };
      } else {
        repoScope = { required: true, path: target };
      }
    }

    const items = [];
    const executable = await detectExecutable();
    items.push({
      id: 'installed',
      label: 'gh 命令是否安装',
      status: executable.found ? 'pass' : 'fail',
      detail: executable.found ? executable.path || '已在 PATH 中找到 gh' : '未在本机找到 gh 命令',
      hint: executable.found ? '' : '请按下方安装指引安装后重新检查。',
    });

    if (!executable.found) {
      items.push({ id: 'version', label: '当前版本', status: 'skipped', detail: 'gh 未安装，无法读取版本', hint: '' });
      items.push({ id: 'auth', label: '认证状态', status: 'skipped', detail: 'gh 未安装，无法读取登录状态', hint: '' });
    } else {
      const version = await runCommand('gh', ['--version'], { signal });
      const parsedVersion = parseVersion(version);
      items.push({
        id: 'version',
        label: '当前版本',
        status: parsedVersion.ok ? 'pass' : 'warn',
        detail: parsedVersion.ok ? parsedVersion.text : '无法读取版本号',
        hint: parsedVersion.ok ? '' : 'gh --version 返回了意外输出。',
      });

      const auth = await runCommand('gh', ['auth', 'status'], { signal });
      const parsedAuth = parseAuthStatus(auth);
      items.push({
        id: 'auth',
        label: '认证状态',
        status: parsedAuth.status === 'authenticated' ? 'pass' : 'warn',
        detail: parsedAuth.detail,
        hint: parsedAuth.status === 'authenticated' ? '' : '使用下方登录引导完成 gh auth login。',
        meta: parsedAuth.meta ?? {},
      });
    }

    if (target) {
      if (repoScope.required) {
        items.push({
          id: 'directory',
          label: '目标目录',
          status: 'pending',
          detail: `需要授权读取 ${target}`,
          hint: '授权后才会读取该目录的仓库信息。',
        });
        items.push({ id: 'remote', label: '仓库远程地址', status: 'pending', detail: '等待目录授权', hint: '' });
        items.push({ id: 'repository', label: '仓库信息', status: 'pending', detail: '等待目录授权', hint: '' });
      } else {
        const info = await stat(target).catch(() => null);
        if (!info) {
          items.push({ id: 'directory', label: '目标目录', status: 'fail', detail: '目录不存在', hint: '请检查路径。' });
          items.push({ id: 'remote', label: '仓库远程地址', status: 'skipped', detail: '目录不可用', hint: '' });
          items.push({ id: 'repository', label: '仓库信息', status: 'skipped', detail: '目录不可用', hint: '' });
        } else if (!info.isDirectory()) {
          items.push({ id: 'directory', label: '目标目录', status: 'fail', detail: '该路径不是目录', hint: '请选择仓库目录。' });
          items.push({ id: 'remote', label: '仓库远程地址', status: 'skipped', detail: '路径不是目录', hint: '' });
          items.push({ id: 'repository', label: '仓库信息', status: 'skipped', detail: '路径不是目录', hint: '' });
        } else {
          items.push({ id: 'directory', label: '目标目录', status: 'pass', detail: target, hint: '' });

          const remote = await runCommand('git', ['remote', 'get-url', 'origin'], { cwd: target, signal });
          if (remote.ok && remote.stdout.trim()) {
            items.push({
              id: 'remote',
              label: '仓库远程地址',
              status: 'pass',
              detail: sanitizeText(remote.stdout.trim(), 200),
              hint: '',
            });
          } else if (remote.failure === 'command_not_found') {
            items.push({ id: 'remote', label: '仓库远程地址', status: 'warn', detail: '未找到 git 命令', hint: '' });
          } else {
            items.push({
              id: 'remote',
              label: '仓库远程地址',
              status: 'warn',
              detail: '未读取到 origin 远程地址',
              hint: '该目录可能不是 git 仓库，或没有名为 origin 的远程。',
            });
          }

          const repository = await runCommand(
            'gh',
            ['repo', 'view', '--json', 'nameWithOwner,url,visibility,defaultBranchRef'],
            { cwd: target, signal },
          );
          if (repository.ok && repository.stdout.trim()) {
            let parsed = null;
            try {
              parsed = JSON.parse(repository.stdout);
            } catch {
              parsed = null;
            }
            if (parsed && parsed.nameWithOwner) {
              const branch = parsed.defaultBranchRef && parsed.defaultBranchRef.name ? parsed.defaultBranchRef.name : '';
              items.push({
                id: 'repository',
                label: '仓库信息',
                status: 'pass',
                detail: `${parsed.nameWithOwner}${branch ? ` · 默认分支 ${branch}` : ''}${parsed.visibility ? ` · ${parsed.visibility}` : ''}`,
                hint: parsed.url ? String(parsed.url) : '',
              });
            } else {
              items.push({ id: 'repository', label: '仓库信息', status: 'warn', detail: '无法解析 gh 返回的仓库信息', hint: '' });
            }
          } else if (/not logged in|authentication|not logged into/i.test(`${repository.stdout}\n${repository.stderr}`)) {
            items.push({
              id: 'repository',
              label: '仓库信息',
              status: 'warn',
              detail: '需要登录后才能读取仓库信息',
              hint: '先完成登录，再重新检查。',
            });
          } else {
            items.push({
              id: 'repository',
              label: '仓库信息',
              status: 'warn',
              detail: '未能读取仓库信息',
              hint: sanitizeText(firstMeaningfulLine(`${repository.stdout}\n${repository.stderr}`), 200),
            });
          }
        }
      }
    }

    const check = {
      id: `check-${Date.now()}`,
      at: new Date().toISOString(),
      directory: target,
      items,
      summary: summarize(items),
      install: executable.found ? null : installGuidance(),
    };

    state.lastCheck = check;
    state.history = [
      { id: check.id, at: check.at, directory: check.directory, summary: check.summary.message },
      ...state.history,
    ].slice(0, MAX_HISTORY);
    await persist();
    return check;
  };

  /* --------------------------- login --------------------------- */

  const stopLogin = () => {
    if (!login) return;
    killLoginChild(login);
    login = null;
  };

  const startLogin = async () => {
    if (!state.consents.command.granted) {
      throw httpError(403, 'command_consent_required', '需要先授权本机命令执行。');
    }
    if (login && login.child && !login.child.killed && login.state !== 'failed' && login.state !== 'finished') {
      return loginStatus();
    }

    const child = spawn('gh', ['auth', 'login', '--web', '--hostname', 'github.com', '--git-protocol', 'https'], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    login = {
      child,
      state: 'starting',
      code: null,
      output: '',
      message: '正在向 GitHub 申请一次性验证码…',
      startedAt: Date.now(),
      exitCode: null,
    };

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (login) login.output = appendBounded(login.output, chunk);
    });
    child.stderr.on('data', (chunk) => {
      if (login) login.output = appendBounded(login.output, chunk);
    });
    child.on('error', () => {
      if (login) {
        login.state = 'failed';
        login.message = '无法启动 gh auth login，请确认 gh 已安装并在本机 PATH 中。';
      }
    });
    child.on('close', (exitCode) => {
      if (!login) return;
      login.exitCode = exitCode;
      if (exitCode === 0) {
        login.state = 'finished';
        login.message = 'gh auth login 已完成，正在确认登录状态…';
      } else {
        login.state = 'failed';
        login.message =
          login.timeoutNotice ||
          sanitizeText(firstMeaningfulLine(login.output)) ||
          'gh auth login 未成功完成。';
      }
    });

    setTimeout(() => {
      if (login && login.state === 'starting' && !login.code) {
        login.state = 'failed';
        login.timeoutNotice =
          '未能获取一次性验证码：设备码登录需要访问 github.com。请改用下方「在自己的终端运行 gh auth login」的方式。';
        login.message = login.timeoutNotice;
        killLoginChild(login);
      }
    }, LOGIN_CODE_TIMEOUT_MS).unref?.();

    return loginStatus();
  };

  const openLoginBrowser = () => {
    if (!state.consents.browser.granted) {
      throw httpError(403, 'browser_consent_required', '需要先授权浏览器登录。');
    }
    if (!login || !login.child || login.child.killed || login.state === 'failed' || login.state === 'finished') {
      throw httpError(409, 'login_session_ended', '登录会话已结束，请重新开始。');
    }
    if (!login.child.stdin.writable) {
      throw httpError(409, 'login_session_ended', '登录会话已结束，请重新开始。');
    }
    login.child.stdin.write('\n');
    login.state = 'browser_opened';
    login.message = '已请求打开默认浏览器，请在浏览器中选择 GitHub 账户并输入验证码。';
    return loginStatus();
  };

  const cancelLogin = () => {
    stopLogin();
    return { state: 'idle', code: null, message: '已取消本次登录引导。' };
  };

  const loginStatus = async () => {
    if (!login) {
      return { state: 'idle', code: null, message: '', authenticated: null };
    }
    if (login.code === null) {
      const code = extractDeviceCode(login.output);
      if (code) {
        login.code = code;
        login.state = 'code_ready';
        login.message = '已获取一次性验证码，请复制并在浏览器设备登录页输入。';
      }
    }
    if (login.state === 'finished') {
      const auth = await runCommand('gh', ['auth', 'status'], { signal });
      const parsed = parseAuthStatus(auth);
      const authenticated = parsed.status === 'authenticated';
      return {
        state: authenticated ? 'authenticated' : 'finished',
        code: login.code,
        message: authenticated ? '登录成功。' : 'gh 已退出，但仍未检测到登录状态，请重新检查。',
        authenticated,
      };
    }
    return {
      state: login.state,
      code: login.code,
      message: login.message,
      authenticated: null,
    };
  };

  /* --------------------------- public state --------------------------- */

  const publicState = () => ({
    consents: state.consents,
    lastCheck: state.lastCheck,
    history: state.history,
    warning: loadWarning,
    platform: { os: process.platform, arch: process.arch },
  });

  return {
    load,
    publicState,
    setConsent,
    runCheck,
    startLogin,
    openLoginBrowser,
    cancelLogin,
    loginStatus,
    dispose: stopLogin,
  };
}

/* ------------------------------------------------------------------ *
 * Parsers and helpers
 * ------------------------------------------------------------------ */

/** @param {string} value */
function normalizePath(value) {
  return process.platform === 'win32' ? value.replace(/[\\/]+$/, '').toLowerCase() : value.replace(/[\\/]+$/, '');
}

/** @param {any[]} items */
function summarize(items) {
  const failed = items.filter((item) => item.status === 'fail');
  const warning = items.filter((item) => item.status === 'warn');
  const pending = items.filter((item) => item.status === 'pending');
  if (failed.length) {
    return { level: 'blocked', message: `${failed.length} 项检查未通过`, detail: failed.map((item) => item.label).join('、') };
  }
  if (pending.length) {
    return { level: 'pending', message: '有项目等待授权', detail: pending.map((item) => item.label).join('、') };
  }
  if (warning.length) {
    return { level: 'attention', message: `${warning.length} 项需要处理`, detail: warning.map((item) => item.label).join('、') };
  }
  return { level: 'ok', message: '全部检查项通过', detail: '' };
}

/** @param {any} result */
async function detectExecutable() {
  const lookup = process.platform === 'win32' ? ['where.exe', ['gh']] : ['which', ['gh']];
  const [version, location] = await Promise.all([
    runCommand('gh', ['--version']),
    runCommand(lookup[0], /** @type {string[]} */ (lookup[1])),
  ]);
  if (version.failure === 'command_not_found') {
    return { found: false, path: null };
  }
  let path = location.ok ? sanitizeText(location.stdout.split('\n')[0] ?? '', 300) : '';
  if (!path) path = (await resolveFromPath()) || '';
  return { found: true, path: path && path.length ? path : null };
}

/**
 * Resolve the executable by scanning PATH when the platform lookup command is
 * unavailable inside the Host runtime.
 * @returns {Promise<string | null>}
 */
async function resolveFromPath() {
  const raw = process.env.PATH || '';
  const names = process.platform === 'win32' ? ['gh.exe', 'gh.cmd', 'gh.bat'] : ['gh'];
  for (const entry of raw.split(delimiter)) {
    const dir = entry.trim().replace(/^"|"$/g, '');
    if (!dir) continue;
    for (const name of names) {
      const candidate = join(dir, name);
      const found = await access(candidate).then(
        () => true,
        () => false,
      );
      if (found) return candidate;
    }
  }
  return null;
}

/** @param {any} result */
function parseVersion(result) {
  if (result.failure === 'command_not_found') return { ok: false, text: '' };
  const match = /gh version\s+(\S+)(?:\s*\(([^)]+)\))?/.exec(result.stdout);
  if (!match) return { ok: false, text: '' };
  return { ok: true, text: match[2] ? `${match[1]} (${match[2]})` : match[1] };
}

/** @param {any} result */
function parseAuthStatus(result) {
  const text = `${result.stdout}\n${result.stderr}`;
  if (result.failure === 'command_not_found') {
    return { status: 'not_installed', detail: '未找到 gh 命令', meta: {} };
  }
  if (result.failure === 'timeout') {
    return { status: 'error', detail: 'gh auth status 执行超时', meta: {} };
  }
  if (result.exitCode === 0) {
    const accountMatch = /Logged in to\s+(\S+)\s+account\s+(\S+)/i.exec(text);
    const protocolMatch = /Git operations protocol:\s*(\S+)/i.exec(text);
    const scopesMatch = /Token scopes:\s*([^\n]+)/i.exec(text);
    const host = accountMatch ? accountMatch[1] : firstMeaningfulLine(text);
    const account = accountMatch ? accountMatch[2] : '';
    const scopes = scopesMatch
      ? scopesMatch[1]
          .split(',')
          .map((scope) => scope.trim().replace(/^'|'$/g, ''))
          .filter(Boolean)
      : [];
    const pieces = [`已登录 ${host}${account ? ` · 账户 ${account}` : ''}`];
    if (protocolMatch) pieces.push(`Git 协议 ${protocolMatch[1]}`);
    if (scopes.length) pieces.push(`权限范围 ${scopes.join('、')}`);
    return {
      status: 'authenticated',
      detail: pieces.join(' · '),
      meta: { host, account, protocol: protocolMatch ? protocolMatch[1] : null, scopes },
    };
  }
  if (/not logged into any github hosts/i.test(text)) {
    return { status: 'not_logged_in', detail: '尚未登录任何 GitHub 主机', meta: {} };
  }
  if (/expired|bad credentials|authentication failed/i.test(text)) {
    return { status: 'expired', detail: '已有凭据失效，需要重新登录', meta: {} };
  }
  return { status: 'error', detail: sanitizeText(firstMeaningfulLine(text)) || 'gh auth status 返回了未知状态', meta: {} };
}

/** @param {any} login */
function killLoginChild(login) {
  if (login && login.child && !login.child.killed) {
    killChild(login.child);
  }
}

/**
 * Extract the one-time device code from `gh auth login --web` output.
 * The labelled form is preferred; a bare line is only accepted when it is the
 * whole line, so unrelated output cannot be mistaken for a code.
 * @param {string} output
 */
function extractDeviceCode(output) {
  const labelled = DEVICE_CODE_LABELLED_PATTERN.exec(output);
  if (labelled) return labelled[1].toUpperCase();
  const standalone = DEVICE_CODE_LINE_PATTERN.exec(output);
  return standalone ? standalone[1].toUpperCase() : null;
}

/** @param {number} status @param {string} code @param {string} message */
function httpError(status, code, message) {
  const error = new Error(message);
  /** @type {any} */ (error).status = status;
  /** @type {any} */ (error).code = code;
  return error;
}

function installGuidance() {
  const docsUrl = 'https://cli.github.com/manual/installation';
  if (process.platform === 'win32') {
    return {
      os: 'win32',
      docsUrl,
      title: 'Windows 安装 GitHub CLI',
      commands: [
        'winget install --id GitHub.cli -e',
        'scoop install gh',
        'choco install gh',
      ],
      note: '安装完成后重新打开终端，PATH 才会生效，再回到本应用重新检查。',
    };
  }
  if (process.platform === 'darwin') {
    return {
      os: 'darwin',
      docsUrl,
      title: 'macOS 安装 GitHub CLI',
      commands: ['brew install gh'],
      note: '安装完成后重新打开终端，再回到本应用重新检查。',
    };
  }
  return {
    os: process.platform,
    docsUrl,
    title: 'Linux 安装 GitHub CLI',
    commands: [
      'sudo apt install gh',
      'sudo dnf install gh',
      'sudo pacman -S github-cli',
    ],
    note: '若发行版仓库未收录 gh，请按官方文档添加仓库后再安装。',
  };
}

export { installGuidance };
