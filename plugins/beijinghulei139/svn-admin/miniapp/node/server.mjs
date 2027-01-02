import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  initStore,
  readConfig,
  saveConfig,
  readDraft,
  saveDraft,
  publicConnection,
  publicDraft,
  encryptPassword,
  decryptPassword,
  appendHistorySample,
} from './store.mjs';
import { runRemote, SshError, closeActiveConnections } from './ssh.mjs';
import { collectOverview, collectActivity } from './collect.mjs';

const CLIENT_DIR = 'miniapp/client';
const STATIC_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/dashboard': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.css': { file: 'app.css', type: 'text/css; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
};
const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'content-security-policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
};

function sendJson(response, status, body) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    ...SECURITY_HEADERS,
  });
  response.end(payload);
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > 16 * 1024) {
        reject(Object.assign(new Error('请求内容过大'), { code: 'BODY_TOO_LARGE' }));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('请求格式不正确'), { code: 'BAD_JSON' }));
      }
    });
    request.on('error', () => reject(Object.assign(new Error('请求读取失败'), { code: 'BAD_REQUEST' })));
  });
}

function appError(status, code, message, extra = {}) {
  return Object.assign(new Error(message), { status, code, extra });
}

function validateConnectionFields(body) {
  const host = typeof body.host === 'string' ? body.host.trim() : '';
  const rawPort = body.port === undefined || body.port === '' ? 22 : body.port;
  const port = Number(rawPort);
  const username = typeof body.username === 'string' ? body.username.trim() : '';
  if (!host || host.length > 253 || !/^[A-Za-z0-9._:[\]-]+$/.test(host)) {
    throw appError(400, 'INVALID_HOST', '请填写正确的主机地址');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw appError(400, 'INVALID_PORT', '端口需为 1–65535 的整数');
  }
  if (!username || username.length > 64 || !/^[A-Za-z0-9._-]+$/.test(username)) {
    throw appError(400, 'INVALID_USERNAME', '请填写正确的用户名');
  }
  return { host, port, username };
}

async function probeIdentity(connection, password, command) {
  const result = await runRemote(connection, password, command, { timeoutMs: 15000, connectTimeoutMs: 15000 });
  if (result.code !== 0 && !result.stdout.trim()) {
    throw new SshError('COMMAND_FAILED', '远程命令执行失败');
  }
  return result.stdout.trim();
}

async function handleConnectionSave(body) {
  const { host, port, username } = validateConnectionFields(body);
  const existing = readConfig();
  const draft = readDraft();
  const sameTarget = existing && existing.host === host && existing.port === port && existing.username === username;
  const sameDraft = Boolean(draft && draft.passwordEnc) && draft.host === host && draft.port === port && draft.username === username;

  let password;
  if (typeof body.password === 'string' && body.password.length > 0) {
    if (body.password.length > 512) throw appError(400, 'INVALID_PASSWORD', '密码过长');
    password = body.password;
  } else if (sameDraft) {
    password = decryptPassword(draft.passwordEnc);
  } else if (sameTarget) {
    password = decryptPassword(existing.passwordEnc);
  } else {
    throw appError(400, 'PASSWORD_REQUIRED', '请填写登录密码');
  }

  // Keep the latest submitted input encrypted so a failed or interrupted attempt
  // can be prefilled next time without re-entering the password.
  try {
    saveDraft({ host, port, username, passwordEnc: encryptPassword(password) });
  } catch {
    /* draft persistence must not block connecting */
  }

  const trustFingerprint =
    typeof body.trustFingerprint === 'string' && body.trustFingerprint ? body.trustFingerprint : null;
  let expected = null;
  if (trustFingerprint) expected = trustFingerprint;
  else if (sameTarget && existing.hostKeyFingerprint) expected = existing.hostKeyFingerprint;

  try {
    await probeIdentity(
      { host, port, username, hostKeyFingerprint: expected },
      password,
      'id -un; hostname; command -v svnlook >/dev/null 2>&1 && echo svnlook-ok || echo svnlook-missing',
    );
    saveConfig({
      host,
      port,
      username,
      passwordEnc: encryptPassword(password),
      hostKeyFingerprint: expected,
    });
    return { ok: true, connection: publicConnection(readConfig()) };
  } catch (error) {
    if (error instanceof SshError && error.code === 'HOST_KEY_UNKNOWN') {
      return {
        ok: false,
        code: 'HOST_KEY_UNKNOWN',
        message: '这是首次连接该主机，请核对下方主机指纹后确认信任',
        fingerprint: error.fingerprint,
      };
    }
    if (error instanceof SshError && error.code === 'HOST_KEY_MISMATCH') {
      return {
        ok: false,
        code: 'HOST_KEY_MISMATCH',
        message: '服务器返回的主机指纹与已保存的不一致，连接已中止',
        fingerprint: error.fingerprint,
      };
    }
    throw error;
  }
}

async function handleConnectionTest() {
  const config = readConfig();
  if (!config) throw appError(400, 'NOT_CONFIGURED', '尚未配置连接');
  const password = decryptPassword(config.passwordEnc);
  const identity = await probeIdentity(config, password, 'id -un; hostname; uname -sr');
  const [login, hostname, kernel] = identity.split(/\r?\n/);
  return { ok: true, identity: { login: login || config.username, hostname: hostname || '', kernel: kernel || '' } };
}

function mapError(error) {
  if (error instanceof SshError) {
    return {
      status: error.code === 'HOST_KEY_UNKNOWN' ? 200 : 502,
      code: error.code,
      message: error.message,
      extra: error.fingerprint ? { fingerprint: error.fingerprint } : {},
    };
  }
  if (error && typeof error.status === 'number') {
    return { status: error.status, code: error.code || 'ERROR', message: error.message, extra: error.extra || {} };
  }
  return { status: 500, code: 'INTERNAL_ERROR', message: '服务处理失败' };
}

export async function start(context) {
  initStore(context.dataDir);

  let overviewCache = null;
  const activityCache = new Map();

  async function requireConfig() {
    const config = readConfig();
    if (!config) throw appError(400, 'NOT_CONFIGURED', '请先配置 SSH 连接');
    return config;
  }

  async function getOverview(force) {
    const config = await requireConfig();
    const now = Date.now();
    const key = `${config.host}:${config.port}`;
    if (!force && overviewCache && overviewCache.key === key && now - overviewCache.at < 15000) {
      return overviewCache.promise;
    }
    const password = decryptPassword(config.passwordEnc);
    const promise = collectOverview(config, password).catch((error) => {
      if (overviewCache?.promise === promise) overviewCache = null;
      throw error;
    });
    overviewCache = { key, at: now, promise };
    return promise;
  }

  async function handleApi(request, response, url) {
    const method = request.method || 'GET';
    const pathname = url.pathname;

    if (method === 'GET' && pathname === '/api/state') {
      const config = readConfig();
      sendJson(response, 200, {
        ok: true,
        configured: Boolean(config),
        connection: publicConnection(config),
        draft: publicDraft(readDraft()),
      });
      return true;
    }

    if (method === 'POST' && pathname === '/api/connection') {
      const body = await readJsonBody(request);
      const result = await handleConnectionSave(body);
      if (result.ok) {
        overviewCache = null;
        activityCache.clear();
      }
      sendJson(response, 200, result);
      return true;
    }

    if (method === 'POST' && pathname === '/api/connection/test') {
      const result = await handleConnectionTest();
      sendJson(response, 200, result);
      return true;
    }

    if (method === 'GET' && pathname === '/api/overview') {
      const force = url.searchParams.get('refresh') === '1';
      const overview = await getOverview(force);
      sendJson(response, 200, { ok: true, ...overview });
      return true;
    }

    if (method === 'GET' && pathname === '/api/capacity') {
      const force = url.searchParams.get('refresh') === '1';
      const overview = await getOverview(force);
      const sample = {
        at: overview.generatedAt,
        diskUsedBytes: overview.disk?.usedBytes ?? null,
        diskAvailBytes: overview.disk?.availBytes ?? null,
        totalSizeBytes: overview.totals.sizeBytes,
        repoCount: overview.totals.repos,
      };
      const history = appendHistorySample(sample);
      sendJson(response, 200, {
        ok: true,
        generatedAt: overview.generatedAt,
        disk: overview.disk,
        repos: overview.repos.map((r) => ({
          name: r.name,
          revision: r.revision,
          sizeBytes: r.sizeBytes,
          dbSizeBytes: r.dbSizeBytes,
          lastChangedAt: r.lastChangedAt,
        })),
        totals: { sizeBytes: overview.totals.sizeBytes, repos: overview.totals.repos },
        history,
      });
      return true;
    }

    if (method === 'GET' && pathname === '/api/activity') {
      const config = await requireConfig();
      const daysParam = url.searchParams.get('days') || '90';
      const days = daysParam === 'all' ? 0 : Number(daysParam);
      if (![0, 7, 30, 90, 180, 365].includes(days)) {
        throw appError(400, 'INVALID_RANGE', '时间范围不支持');
      }
      const repoParam = url.searchParams.get('repo') || 'all';
      const overview = await getOverview(false);
      let repo = null;
      if (repoParam !== 'all') {
        if (!overview.repos.some((r) => r.name === repoParam)) {
          throw appError(400, 'UNKNOWN_REPO', '仓库不存在');
        }
        repo = repoParam;
      }
      const force = url.searchParams.get('refresh') === '1';
      const cacheKey = `${config.host}:${days}:${repo || 'all'}`;
      const cached = activityCache.get(cacheKey);
      if (!force && cached && Date.now() - cached.at < 30000) {
        sendJson(response, 200, { ok: true, ...(await cached.promise) });
        return true;
      }
      const password = decryptPassword(config.passwordEnc);
      const promise = collectActivity(config, password, {
        days,
        repo,
        repoNames: overview.repos.map((r) => r.name),
      });
      activityCache.set(cacheKey, { at: Date.now(), promise });
      promise.catch(() => activityCache.delete(cacheKey));
      if (activityCache.size > 12) {
        const oldest = [...activityCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (oldest) activityCache.delete(oldest[0]);
      }
      sendJson(response, 200, { ok: true, ...(await promise) });
      return true;
    }

    return false;
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    try {
      if (url.pathname.startsWith('/api/')) {
        const handled = await handleApi(request, response, url);
        if (!handled) sendJson(response, 404, { ok: false, code: 'NOT_FOUND', message: '接口不存在' });
        return;
      }
      if (request.method === 'GET' && STATIC_FILES[url.pathname]) {
        const entry = STATIC_FILES[url.pathname];
        const content = await readFile(join(context.pluginRoot, CLIENT_DIR, entry.file));
        response.writeHead(200, { 'content-type': entry.type, ...SECURITY_HEADERS });
        response.end(content);
        return;
      }
      sendJson(response, 404, { ok: false, code: 'NOT_FOUND', message: '页面不存在' });
    } catch (error) {
      const mapped = mapError(error);
      if (!response.headersSent) {
        sendJson(response, mapped.status, {
          ok: false,
          code: mapped.code,
          message: mapped.message,
          ...mapped.extra,
        });
      } else {
        try {
          response.end();
        } catch {
          /* ignore */
        }
      }
      if (
        ![
          'NOT_CONFIGURED',
          'INVALID_HOST',
          'INVALID_PORT',
          'INVALID_USERNAME',
          'PASSWORD_REQUIRED',
          'INVALID_RANGE',
          'UNKNOWN_REPO',
        ].includes(mapped.code)
      ) {
        context.logger?.warn?.('svn-admin.request_failed', { code: mapped.code });
      }
    }
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });
  context.logger?.info?.('miniapp.runtime.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    closeActiveConnections();
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
