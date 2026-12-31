// @ts-check
/**
 * 2FA Mini App Node entry.
 *
 * Owns the Host-assigned HTTP port, serves the Client page, stores saved
 * accounts under context.dataDir, and proxies TOTP computation to a local
 * Python child process (totp_service.py) that binds its own loopback port.
 */

import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const NODE_DIR = dirname(fileURLToPath(import.meta.url));
const SERVICE_SCRIPT = join(NODE_DIR, 'totp_service.py');
const SURFACE_PATH = '/totp';
const MAX_BODY_BYTES = 16 * 1024;
const MAX_INPUT_CHARS = 4096;
const MAX_NAME_CHARS = 40;
const PYTHON_START_TIMEOUT_MS = 10000;
const PYTHON_CALL_TIMEOUT_MS = 5000;
const ACCOUNT_ALGORITHMS = new Set(['SHA1', 'SHA256', 'SHA512']);

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/* ----------------------------- Python backend ---------------------------- */

/** @returns {{cmd: string, prefix: string[]}[]} */
function pythonCandidates() {
  /** @type {{cmd: string, prefix: string[]}[]} */
  const list = [];
  const seen = new Set();
  const add = (cmd, prefix = []) => {
    if (!cmd) return;
    const key = cmd.toLowerCase() + ' ' + prefix.join(' ');
    if (seen.has(key)) return;
    seen.add(key);
    list.push({ cmd, prefix });
  };
  const explicit = process.env.TOTP_PYTHON;
  if (explicit) add(explicit);

  /** @type {string[]} */
  const roots = [];
  const pushRoot = (root) => {
    if (root && existsSync(root) && !roots.includes(root)) roots.push(root);
  };
  if (process.env.LOCALAPPDATA) pushRoot(join(process.env.LOCALAPPDATA, 'Programs', 'Python'));
  try {
    pushRoot(join(homedir(), 'AppData', 'Local', 'Programs', 'Python'));
  } catch {
    /* ignore */
  }
  if (process.env.USERPROFILE) pushRoot(join(process.env.USERPROFILE, 'AppData', 'Local', 'Programs', 'Python'));
  if (process.env.ProgramFiles) pushRoot(join(process.env.ProgramFiles, 'Python'));
  if (process.env['ProgramFiles(x86)']) pushRoot(join(process.env['ProgramFiles(x86)'], 'Python'));
  for (const drive of ['C:', 'D:']) {
    pushRoot(drive + '\\Python314');
    pushRoot(drive + '\\Python313');
    pushRoot(drive + '\\Python312');
    pushRoot(drive + '\\Python311');
    pushRoot(drive + '\\Python310');
    pushRoot(drive + '\\Program Files\\Python313');
    pushRoot(drive + '\\Program Files\\Python312');
    pushRoot(drive + '\\Program Files\\Python311');
  }
  try {
    for (const user of readdirSync('C:\\Users')) {
      pushRoot(join('C:\\Users', user, 'AppData', 'Local', 'Programs', 'Python'));
    }
  } catch {
    /* ignore */
  }

  /** @type {string[]} */
  const installed = [];
  for (const root of roots) {
    const direct = join(root, 'python.exe');
    if (existsSync(direct) && !installed.includes(direct)) installed.push(direct);
    try {
      for (const entry of readdirSync(root)) {
        const exe = join(root, entry, 'python.exe');
        if (existsSync(exe) && !installed.includes(exe)) installed.push(exe);
      }
    } catch {
      /* ignore unreadable directories */
    }
  }
  installed.sort((a, b) => b.localeCompare(a));
  for (const exe of installed) add(exe);
  add('py', ['-3']);
  add('python');
  add('python3');
  return list;
}

/**
 * @typedef {{ child: import('node:child_process').ChildProcess, token: string, port: number }} Backend
 */

/** @type {Backend | null} */
let backend = null;
/** @type {Promise<Backend> | null} */
let backendStarting = null;
/** @type {{cmd: string, prefix: string[]} | null} */
let workingCandidate = null;

/**
 * @param {{cmd: string, prefix: string[]}} candidate
 * @returns {Promise<Backend>}
 */
function spawnBackend(candidate) {
  return new Promise((resolve, reject) => {
    const token = randomBytes(24).toString('hex');
    let child;
    try {
      child = spawn(candidate.cmd, [...candidate.prefix, '-B', '-u', SERVICE_SCRIPT], {
        cwd: NODE_DIR,
        env: {
          ...process.env,
          TOTP_TOKEN: token,
          PYTHONIOENCODING: 'utf-8',
          PYTHONUTF8: '1',
          PYTHONDONTWRITEBYTECODE: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      reject(error);
      return;
    }
    let settled = false;
    let buffer = '';
    const timer = setTimeout(() => {
      finish(new Error('python start timeout'));
    }, PYTHON_START_TIMEOUT_MS);
    /** @param {Error | null} error @param {Backend} [value] */
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
        reject(error);
      } else {
        resolve(/** @type {Backend} */ (value));
      }
    };
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk) => {
      buffer += chunk;
      const match = buffer.match(/^TOTP_READY (\{.*\})$/m);
      if (match) {
        try {
          const info = JSON.parse(match[1]);
          if (Number.isInteger(info.port) && info.port > 0) {
            finish(null, { child, token, port: info.port });
          }
        } catch {
          /* keep waiting for a complete line */
        }
      }
      if (buffer.length > 8192) buffer = buffer.slice(-2048);
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', () => {
      /* drain; diagnostics are not required and may contain paths */
    });
    child.once('error', (error) => finish(error));
    child.once('exit', (code) => finish(new Error('python exited early: ' + code)));
  });
}

/** @returns {Promise<Backend>} */
async function ensureBackend() {
  if (backend && backend.child.exitCode === null && !backend.child.killed) return backend;
  if (backendStarting) return backendStarting;
  backendStarting = (async () => {
    const candidates = pythonCandidates();
    if (workingCandidate) {
      candidates.sort((a, b) => (a.cmd === workingCandidate.cmd && a.prefix.join() === workingCandidate.prefix.join() ? -1 : 0));
    }
    for (const candidate of candidates) {
      try {
        const started = await spawnBackend(candidate);
        workingCandidate = candidate;
        backend = started;
        started.child.once('exit', () => {
          if (backend === started) backend = null;
        });
        return started;
      } catch {
        /* try the next candidate */
      }
    }
    throw new ApiError(503, 'PYTHON_UNAVAILABLE', '未找到可用的 Python 运行环境，无法计算验证码。请确认已安装 Python 3 后重试。');
  })();
  try {
    return await backendStarting;
  } finally {
    backendStarting = null;
  }
}

/**
 * @param {string} pathname
 * @param {Record<string, unknown>} payload
 * @returns {Promise<any>}
 */
async function callPython(pathname, payload) {
  const active = await ensureBackend();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PYTHON_CALL_TIMEOUT_MS);
  let status = 0;
  let data;
  try {
    const response = await fetch('http://127.0.0.1:' + active.port + pathname, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-totp-token': active.token },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    status = response.status;
    data = await response.json().catch(() => null);
  } catch {
    throw new ApiError(504, 'BACKEND_TIMEOUT', 'Python 计算服务响应超时，请重试。');
  } finally {
    clearTimeout(timer);
  }
  if (data && data.ok === true) return data.result;
  const error = data && typeof data.error === 'object' && data.error ? data.error : null;
  if (error && typeof error.code === 'string') {
    if (status === 422) throw new ApiError(400, error.code, String(error.message || '无法生成验证码，请检查输入。'));
    throw new ApiError(502, 'BACKEND_ERROR', 'Python 计算服务返回了错误，请重试。');
  }
  throw new ApiError(502, 'BACKEND_ERROR', 'Python 计算服务返回了无法识别的结果，请重试。');
}

/* ----------------------------- Account store ----------------------------- */

/**
 * @typedef {{ id: string, name: string, secret: string, digits: number, period: number,
 *   algorithm: string, issuer: string, account: string, createdAt: number }} StoredAccount
 */

class AccountStore {
  /** @param {string} file */
  constructor(file) {
    this.file = file;
    /** @type {StoredAccount[]} */
    this.accounts = [];
    this.loaded = false;
    /** @type {Promise<unknown>} */
    this.chain = Promise.resolve();
  }

  async load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = await readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      const items = Array.isArray(parsed && parsed.accounts) ? parsed.accounts : [];
      /** @type {StoredAccount[]} */
      const valid = [];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const algorithm = String(item.algorithm || 'SHA1').toUpperCase().replace('-', '');
        const digits = Number(item.digits);
        const period = Number(item.period);
        if (typeof item.id !== 'string' || typeof item.secret !== 'string') continue;
        if (!ACCOUNT_ALGORITHMS.has(algorithm)) continue;
        if (!Number.isInteger(digits) || digits < 6 || digits > 8) continue;
        if (!Number.isInteger(period) || period < 1 || period > 300) continue;
        valid.push({
          id: item.id,
          name: typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, MAX_NAME_CHARS) : '我的账户',
          secret: item.secret,
          digits,
          period,
          algorithm,
          issuer: typeof item.issuer === 'string' ? item.issuer : '',
          account: typeof item.account === 'string' ? item.account : '',
          createdAt: Number.isFinite(Number(item.createdAt)) ? Number(item.createdAt) : Date.now(),
        });
      }
      this.accounts = valid;
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        this.accounts = [];
        return;
      }
      // Corrupted store: keep the file aside rather than overwriting it silently.
      try {
        await rename(this.file, this.file + '.corrupt-' + Date.now());
      } catch {
        /* ignore */
      }
      this.accounts = [];
    }
  }

  /** @template T @param {() => Promise<T>} task @returns {Promise<T>} */
  exclusive(task) {
    const run = this.chain.then(task, task);
    this.chain = run.then(() => undefined, () => undefined);
    return run;
  }

  async persist() {
    await mkdir(dirname(this.file), { recursive: true });
    const payload = JSON.stringify({ version: 1, accounts: this.accounts }, null, 2);
    const tmp = this.file + '.' + process.pid + '.' + randomBytes(4).toString('hex') + '.tmp';
    await writeFile(tmp, payload, { encoding: 'utf8', mode: 0o600 });
    await rename(tmp, this.file);
  }

  /** @returns {Array<Record<string, unknown>>} */
  listPublic() {
    return this.accounts.map((item) => this.toPublic(item));
  }

  /** @param {StoredAccount} item */
  toPublic(item) {
    return {
      id: item.id,
      name: item.name,
      issuer: item.issuer,
      account: item.account,
      digits: item.digits,
      period: item.period,
      algorithm: item.algorithm,
      secretMasked: maskSecret(item.secret),
      createdAt: item.createdAt,
    };
  }

  /** @param {string} id @returns {StoredAccount | undefined} */
  find(id) {
    return this.accounts.find((item) => item.id === id);
  }

  /** @param {string} secret @returns {StoredAccount | undefined} */
  findBySecret(secret) {
    return this.accounts.find((item) => item.secret === secret);
  }

  /** @param {StoredAccount} record */
  async add(record) {
    return this.exclusive(async () => {
      await this.load();
      const existing = this.findBySecret(record.secret);
      if (existing) throw new ApiError(409, 'DUPLICATE_ACCOUNT', '这个密钥已经保存过了。');
      this.accounts.push(record);
      try {
        await this.persist();
      } catch {
        this.accounts = this.accounts.filter((item) => item.id !== record.id);
        throw new ApiError(500, 'STORE_FAILED', '保存失败，无法写入本机数据文件。');
      }
      return record;
    });
  }

  /** @param {string} id */
  async remove(id) {
    return this.exclusive(async () => {
      await this.load();
      const index = this.accounts.findIndex((item) => item.id === id);
      if (index === -1) throw new ApiError(404, 'ACCOUNT_NOT_FOUND', '找不到这个已保存的账户，可能已被删除。');
      const removed = this.accounts[index];
      this.accounts.splice(index, 1);
      try {
        await this.persist();
      } catch {
        this.accounts.splice(index, 0, removed);
        throw new ApiError(500, 'STORE_FAILED', '删除失败，无法写入本机数据文件。');
      }
    });
  }
}

/** @param {string} secret */
function maskSecret(secret) {
  if (secret.length <= 8) return '*'.repeat(secret.length);
  return secret.slice(0, 4) + '*'.repeat(secret.length - 8) + secret.slice(-4);
}

/* --------------------------------- HTTP ---------------------------------- */

/** @param {import('node:http').ServerResponse} response @param {number} status @param {unknown} payload @param {Record<string, string>} [headers] */
function sendJson(response, status, payload, headers = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  response.end(body);
}

/** @param {import('node:http').ServerResponse} response @param {number} status @param {string} code @param {string} message */
function sendError(response, status, code, message) {
  sendJson(response, status, { ok: false, error: { code, message } });
}

/** @param {import('node:http').IncomingMessage} request @returns {Promise<Record<string, unknown> | null>} */
function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    let done = false;
    request.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        done = true;
        reject(new ApiError(413, 'BODY_TOO_LARGE', '请求内容过大。'));
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (done) return;
      done = true;
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        if (!text) {
          resolve(null);
          return;
        }
        const value = JSON.parse(text);
        resolve(value && typeof value === 'object' && !Array.isArray(value) ? value : null);
      } catch {
        resolve(null);
      }
    });
    request.on('error', () => {
      if (done) return;
      done = true;
      reject(new ApiError(400, 'BAD_REQUEST', '请求读取失败。'));
    });
  });
}

/** @param {unknown} value */
function cleanAccountName(value) {
  if (typeof value !== 'string') return '';
  // Remove control characters and collapse whitespace.
  let out = '';
  for (const ch of value) {
    const codePoint = ch.codePointAt(0) || 0;
    out += codePoint < 32 || codePoint === 127 ? ' ' : ch;
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_CHARS);
}

/** @param {any} parsed */
function assertParsedAccount(parsed) {
  if (!parsed || typeof parsed.secret !== 'string' || !parsed.secret) {
    throw new ApiError(502, 'BACKEND_ERROR', 'Python 计算服务返回了无法识别的结果，请重试。');
  }
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @param {import('node:http').ServerResponse} response
 * @param {URL} url
 * @param {AccountStore} store
 */
async function handleRequest(request, response, url, store, staticFiles, context) {
  const method = request.method || 'GET';
  const pathname = url.pathname;

  // ---- Static Client payload ----
  if (method === 'GET' || method === 'HEAD') {
    if (pathname === '/') {
      response.writeHead(302, { location: SURFACE_PATH });
      response.end();
      return;
    }
    if (pathname === '/favicon.ico') {
      response.writeHead(204);
      response.end();
      return;
    }
    const asset = staticFiles.get(pathname === SURFACE_PATH || pathname === SURFACE_PATH + '/' || pathname === SURFACE_PATH + '/index.html' ? 'index' : pathname === SURFACE_PATH + '/styles.css' ? 'styles' : pathname === SURFACE_PATH + '/app.js' ? 'app' : '');
    if (asset) {
      response.writeHead(200, {
        'content-type': asset.type,
        'content-length': asset.body.length,
        'cache-control': 'no-cache',
        'x-content-type-options': 'nosniff',
        ...(asset.type.startsWith('text/html')
          ? {
              'content-security-policy':
                "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
            }
          : {}),
      });
      response.end(method === 'HEAD' ? undefined : asset.body);
      return;
    }
  }

  // ---- API ----
  if (pathname === '/api/code' && method === 'POST') {
    const body = await readJsonBody(request);
    if (!body) throw new ApiError(400, 'BAD_REQUEST', '请求格式无效。');
    await store.load();
    /** @type {any} */
    let result;
    if (typeof body.accountId === 'string' && body.accountId) {
      const account = store.find(body.accountId);
      if (!account) throw new ApiError(404, 'ACCOUNT_NOT_FOUND', '找不到这个已保存的账户，可能已被删除。');
      result = await callPython('/code', {
        secret: account.secret,
        digits: account.digits,
        period: account.period,
        algorithm: account.algorithm,
      });
      result.issuer = account.issuer;
      result.account = account.account;
      result.accountName = account.name;
      result.accountId = account.id;
      result.savedAccountId = account.id;
    } else if (typeof body.input === 'string') {
      if (!body.input.trim()) throw new ApiError(400, 'INPUT_EMPTY', '请先输入 2FA 密钥。');
      if (body.input.length > MAX_INPUT_CHARS) {
        throw new ApiError(400, 'INPUT_TOO_LONG', '输入内容过长，请只粘贴 2FA 密钥或 otpauth:// 链接。');
      }
      const parsed = await callPython('/parse', { input: body.input });
      assertParsedAccount(parsed);
      result = await callPython('/code', {
        secret: parsed.secret,
        digits: parsed.digits,
        period: parsed.period,
        algorithm: parsed.algorithm,
      });
      const saved = store.findBySecret(parsed.secret);
      result.issuer = parsed.issuer || '';
      result.account = parsed.account || '';
      result.accountName = saved ? saved.name : '';
      result.savedAccountId = saved ? saved.id : null;
    } else {
      throw new ApiError(400, 'BAD_REQUEST', '请求需要提供 input 或 accountId。');
    }
    sendJson(response, 200, { ok: true, result });
    return;
  }

  if (pathname === '/api/accounts' && method === 'GET') {
    await store.load();
    sendJson(response, 200, { ok: true, accounts: store.listPublic() });
    return;
  }

  if (pathname === '/api/accounts' && method === 'POST') {
    const body = await readJsonBody(request);
    if (!body) throw new ApiError(400, 'BAD_REQUEST', '请求格式无效。');
    if (typeof body.input !== 'string' || !body.input.trim()) throw new ApiError(400, 'INPUT_EMPTY', '请先输入 2FA 密钥。');
    if (body.input.length > MAX_INPUT_CHARS) {
      throw new ApiError(400, 'INPUT_TOO_LONG', '输入内容过长，请只粘贴 2FA 密钥或 otpauth:// 链接。');
    }
    const parsed = await callPython('/parse', { input: body.input });
    assertParsedAccount(parsed);
    await store.load();
    let name = cleanAccountName(body.name);
    if (!name) {
      const derived = parsed.issuer && parsed.account ? parsed.issuer + ' · ' + parsed.account : parsed.issuer || parsed.account || '';
      name = cleanAccountName(derived) || '我的账户';
    }
    /** @type {StoredAccount} */
    const record = {
      id: randomUUID(),
      name,
      secret: parsed.secret,
      digits: Number(parsed.digits),
      period: Number(parsed.period),
      algorithm: String(parsed.algorithm),
      issuer: typeof parsed.issuer === 'string' ? parsed.issuer : '',
      account: typeof parsed.account === 'string' ? parsed.account : '',
      createdAt: Date.now(),
    };
    const saved = await store.add(record);
    sendJson(response, 201, { ok: true, account: store.toPublic(saved) });
    return;
  }

  if (pathname.startsWith('/api/accounts/') && method === 'DELETE') {
    let id = '';
    try {
      id = decodeURIComponent(pathname.slice('/api/accounts/'.length));
    } catch {
      throw new ApiError(400, 'BAD_REQUEST', '账户标识无效。');
    }
    if (!id || id.includes('/')) throw new ApiError(400, 'BAD_REQUEST', '账户标识无效。');
    await store.load();
    await store.remove(id);
    sendJson(response, 200, { ok: true });
    return;
  }

  if (pathname.startsWith('/api/')) {
    sendError(response, 404, 'NOT_FOUND', '接口不存在。');
    return;
  }

  sendError(response, 404, 'NOT_FOUND', '页面不存在。');
}

/** @param {any} context */
export async function start(context) {
  /** @type {Map<string, { body: Buffer, type: string }>} */
  const staticFiles = new Map();
  const clientRoot = join(context.pluginRoot, 'miniapp', 'client');
  const files = [
    ['index', 'index.html', 'text/html; charset=utf-8'],
    ['styles', 'styles.css', 'text/css; charset=utf-8'],
    ['app', 'app.js', 'text/javascript; charset=utf-8'],
  ];
  for (const [key, fileName, type] of files) {
    const body = await readFile(join(clientRoot, fileName));
    staticFiles.set(key, { body, type });
  }

  const store = new AccountStore(join(context.dataDir, 'accounts.json'));

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    handleRequest(request, response, url, store, staticFiles, context).catch((error) => {
      if (response.headersSent) {
        response.end();
        return;
      }
      if (error instanceof ApiError) {
        sendError(response, error.status, error.code, error.message);
        return;
      }
      context.logger?.warn?.('miniapp.request_failed', { reason: 'unexpected' });
      sendError(response, 500, 'INTERNAL', '服务暂时不可用，请稍后重试。');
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
  context.logger?.info?.('miniapp.runtime.listening');

  // Warm up the Python backend without blocking readiness.
  void ensureBackend().catch(() => undefined);

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = (async () => {
      const active = backend;
      backend = null;
      backendStarting = null;
      if (active && active.child.exitCode === null) {
        try {
          active.child.kill();
        } catch {
          /* ignore */
        }
      }
      await new Promise((resolve) => {
        let finished = false;
        const done = () => {
          if (finished) return;
          finished = true;
          resolve(undefined);
        };
        const timer = setTimeout(done, 1200);
        timer.unref?.();
        server.close(() => {
          clearTimeout(timer);
          done();
        });
        server.closeAllConnections?.();
      });
    })();
    return disposal;
  };
  const onAbort = () => {
    void dispose().catch(() => undefined);
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
