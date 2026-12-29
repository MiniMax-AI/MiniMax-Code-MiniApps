// SVN 仓库浏览器 — Mini App Node 运行时入口。
// 通过本机 svn 命令行读取远程仓库的目录列表、文件内容、仓库信息与提交历史。
// 仅使用 Node.js 内置模块，无第三方依赖。

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'svn:', 'svn+ssh:', 'file:']);
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_FETCH_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const SVN_TIMEOUT_MS = 30000;
const ASSETS = {
  '/assets/app.css': { file: 'app.css', type: 'text/css; charset=utf-8' },
  '/assets/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
};
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|ico)$/i;

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function svnCandidates() {
  const list = [];
  if (process.env.SVN_BINARY) list.push(process.env.SVN_BINARY);
  list.push(process.platform === 'win32' ? 'svn.exe' : 'svn');
  for (const p of [
    '/opt/homebrew/bin/svn',
    '/usr/local/bin/svn',
    '/usr/bin/svn',
    'C:\\Program Files\\TortoiseSVN\\bin\\svn.exe',
    'C:\\Program Files\\Subversion\\bin\\svn.exe',
  ]) {
    if (existsSync(p)) list.push(p);
  }
  return [...new Set(list)];
}

function runSvn(args, stdinText, activeChildren, timeoutMs = SVN_TIMEOUT_MS) {
  const candidates = svnCandidates();
  return new Promise((resolve) => {
    let index = 0;
    let finished = false;

    const attempt = () => {
      const binary = candidates[index];
      if (!binary) {
        resolve({ ok: false, code: -1, stdout: Buffer.alloc(0), stderr: 'ENOENT: 未找到 svn 命令' });
        return;
      }
      const child = spawn(binary, args, {
        env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      activeChildren.add(child);
      const chunks = [];
      let stored = 0;
      let stderr = '';
      let settled = false;
      let timer = null;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        activeChildren.delete(child);
        resolve(result);
      };

      timer = setTimeout(() => {
        if (!settled) {
          try { child.kill(); } catch { /* ignore */ }
          finish({ ok: false, code: -1, stdout: Buffer.alloc(0), stderr: 'SVN_TIMEOUT: 操作超时' });
        }
      }, timeoutMs);

      child.on('error', (error) => {
        if (error && error.code === 'ENOENT' && index < candidates.length - 1) {
          settled = true;
          if (timer) clearTimeout(timer);
          activeChildren.delete(child);
          index += 1;
          attempt();
          return;
        }
        finish({ ok: false, code: -1, stdout: Buffer.alloc(0), stderr: String(error && error.message) });
      });

      child.stdout.on('data', (chunk) => {
        if (stored < MAX_FETCH_BYTES) {
          chunks.push(chunk);
          stored += chunk.length;
        }
      });

      child.stderr.on('data', (chunk) => {
        if (stderr.length < 8192) stderr += chunk.toString('utf8');
      });

      child.on('close', (code) => {
        if (settled) return;
        const stdout = Buffer.concat(chunks);
        finish({ ok: code === 0, code: code ?? -1, stdout, stderr, truncated: stored > MAX_FETCH_BYTES });
      });

      if (stdinText !== undefined && stdinText !== null) {
        child.stdin.on('error', () => { /* 子进程可能提前退出 */ });
        child.stdin.end(String(stdinText));
      } else {
        child.stdin.end();
      }
    };

    attempt();
  });
}

function authArgs(conn) {
  const args = ['--non-interactive', '--no-auth-cache'];
  if (conn.username) args.push('--username', conn.username);
  if (conn.password) args.push('--password-from-stdin');
  if (conn.trustCert) {
    args.push('--trust-server-cert-failures', 'unknown-ca,cn-mismatch,expired,not-yet-valid,other');
  }
  return args;
}

function stdinFor(conn) {
  if (!conn.password) return null;
  return `${conn.password}\n`;
}

function normalizeConnection(input) {
  const body = input && typeof input === 'object' ? input : {};
  const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
  if (!rawUrl) throw new ApiError(400, 'INVALID_URL', '请输入 SVN 仓库地址');
  if (rawUrl.length > 2048) throw new ApiError(400, 'INVALID_URL', '仓库地址过长');
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ApiError(400, 'INVALID_URL', '仓库地址格式不正确，例如 https://svn.example.com/repos/project');
  }
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new ApiError(400, 'INVALID_URL', '仅支持 http、https、svn、svn+ssh 或 file 协议的地址');
  }
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    // svn 对 URL 片段和查询串没有意义，去掉以避免歧义
    parsed.hash = '';
    parsed.search = '';
  }
  let base = parsed.href;
  while (base.endsWith('/')) base = base.slice(0, -1);

  const username = typeof body.username === 'string' ? body.username.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (username.length > 256) throw new ApiError(400, 'INVALID_INPUT', '用户名过长');
  if (password.length > 512) throw new ApiError(400, 'INVALID_INPUT', '密码过长');
  return { url: base, username, password, trustCert: body.trustCert === true };
}

/* ---------- 已保存的仓库：dataDir/connections.json（密码经 AES-256-GCM 加密） ---------- */

function deriveConnectionName(url) {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length) return decodeURIComponent(segments[segments.length - 1]);
    return parsed.hostname || 'SVN 仓库';
  } catch {
    return 'SVN 仓库';
  }
}

function createConnectionStore(dataDir) {
  const dir = typeof dataDir === 'string' && dataDir ? dataDir : '';
  const file = dir ? join(dir, 'connections.json') : '';
  const keyFile = dir ? join(dir, 'secret.key') : '';
  let connections = [];
  let key = null;
  let writeQueue = Promise.resolve();

  async function load() {
    if (!dir) return;
    try {
      await mkdir(dir, { recursive: true });
      const parsed = JSON.parse(await readFile(file, 'utf8'));
      connections = Array.isArray(parsed && parsed.connections)
        ? parsed.connections.filter((item) => item && typeof item.id === 'string' && typeof item.url === 'string')
        : [];
    } catch {
      connections = [];
    }
  }

  async function getKey() {
    if (key) return key;
    if (dir) {
      try {
        const hex = (await readFile(keyFile, 'utf8')).trim();
        if (/^[0-9a-f]{64}$/.test(hex)) {
          key = Buffer.from(hex, 'hex');
          return key;
        }
      } catch {
        /* 首次运行：生成新密钥 */
      }
    }
    key = randomBytes(32);
    if (dir) {
      try {
        await writeFile(keyFile, `${key.toString('hex')}\n`, { mode: 0o600 });
      } catch {
        /* 密钥无法落盘时本次运行仍可使用 */
      }
    }
    return key;
  }

  function encrypt(plain) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return { v: 1, iv: iv.toString('base64'), tag: tag.toString('base64'), data: data.toString('base64') };
  }

  function decrypt(secret) {
    if (!secret || typeof secret !== 'object' || !key) return '';
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(secret.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(secret.tag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(secret.data, 'base64')), decipher.final()]).toString('utf8');
    } catch {
      return '';
    }
  }

  function persist() {
    if (!dir) return Promise.resolve();
    const snapshot = `${JSON.stringify({ version: 1, connections }, null, 2)}\n`;
    writeQueue = writeQueue.then(async () => {
      const tmp = `${file}.${process.pid}.tmp`;
      try {
        await writeFile(tmp, snapshot, { mode: 0o600 });
        await rename(tmp, file);
      } catch {
        /* 写入失败时不影响当前会话 */
      }
    });
    return writeQueue;
  }

  function publicView(record) {
    return {
      id: record.id,
      name: record.name,
      url: record.url,
      username: record.username,
      trustCert: record.trustCert === true,
      hasPassword: Boolean(record.secret),
      updatedAt: record.updatedAt,
    };
  }

  return {
    async load() {
      await load();
    },
    async list() {
      return connections
        .map(publicView)
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    },
    async upsert({ url, username, password, trustCert }) {
      const now = new Date().toISOString();
      const hasPassword = typeof password === 'string' && password.length > 0;
      let secret = null;
      if (hasPassword) {
        await getKey();
        secret = encrypt(password);
      }
      let record = connections.find((c) => c.url === url && c.username === username);
      if (record) {
        record.trustCert = trustCert === true;
        record.secret = secret;
        record.updatedAt = now;
      } else {
        record = {
          id: randomUUID(),
          name: deriveConnectionName(url),
          url,
          username,
          trustCert: trustCert === true,
          secret,
          createdAt: now,
          updatedAt: now,
        };
        connections.push(record);
      }
      await persist();
      return publicView(record);
    },
    async resolve(id) {
      const record = connections.find((c) => c.id === id);
      if (!record) return null;
      if (record.secret) await getKey();
      return {
        url: record.url,
        username: record.username,
        password: decrypt(record.secret),
        trustCert: record.trustCert === true,
      };
    },
    async remove(id) {
      const before = connections.length;
      connections = connections.filter((c) => c.id !== id);
      if (connections.length === before) return false;
      await persist();
      return true;
    },
  };
}

async function resolveConnection(store, body) {
  const profileId = body && typeof body.profileId === 'string' ? body.profileId : '';
  if (profileId) {
    const resolved = await store.resolve(profileId);
    if (!resolved) throw new ApiError(404, 'PROFILE_NOT_FOUND', '该已保存的仓库不存在，请重新选择');
    return resolved;
  }
  return normalizeConnection(body);
}

function normalizeRepoPath(input) {
  const raw = typeof input === 'string' ? input.replace(/^\/+/, '') : '';
  if (raw.length > 4096) throw new ApiError(400, 'INVALID_PATH', '路径过长');
  const parts = raw.split('/').filter((s) => s.length > 0);
  for (const part of parts) {
    if (part === '.' || part === '..' || part.includes('\\') || part.includes('\0')) {
      throw new ApiError(400, 'INVALID_PATH', '路径不合法');
    }
  }
  return parts;
}

function buildTarget(baseUrl, parts) {
  if (!parts.length) return baseUrl;
  return `${baseUrl}/${parts.map((p) => encodeURIComponent(p)).join('/')}`;
}

function normalizeRevision(input) {
  if (input === undefined || input === null || input === '' || input === 'HEAD') return 'HEAD';
  const text = String(input).trim().replace(/^r/i, '');
  if (!/^\d{1,12}$/.test(text)) throw new ApiError(400, 'INVALID_REVISION', '版本号不合法，应为 HEAD 或数字');
  return text;
}

function decodeXml(text) {
  return String(text)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function pick(block, tag) {
  const m = block.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return m ? decodeXml(m[1]) : '';
}

function pickCommit(block) {
  const m = block.match(/<commit\s+revision="(\d+)"\s*>([\s\S]*?)<\/commit>/);
  if (!m) return { revision: '', author: '', date: '' };
  return {
    revision: m[1],
    author: pick(m[2], 'author'),
    date: pick(m[2], 'date'),
  };
}

function parseListXml(xml) {
  const entries = [];
  const re = /<entry\s+kind="(dir|file)"\s*>([\s\S]*?)<\/entry>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const body = m[2];
    const commit = pickCommit(body);
    const sizeMatch = body.match(/<size>(\d+)<\/size>/);
    entries.push({
      name: pick(body, 'name'),
      kind: m[1],
      size: sizeMatch ? Number(sizeMatch[1]) : null,
      revision: commit.revision,
      author: commit.author,
      date: commit.date,
    });
  }
  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' });
  });
  return entries;
}

function parseInfoXml(xml) {
  const entry = xml.match(/<entry\b([^>]*)>/);
  const attrs = entry ? entry[1] : '';
  const entryRev = attrs.match(/revision="(\d+)"/);
  const commit = pickCommit(xml);
  return {
    root: pick(xml, 'root'),
    uuid: pick(xml, 'uuid'),
    url: pick(xml, 'url'),
    revision: entryRev ? entryRev[1] : commit.revision,
    lastChangedRevision: commit.revision,
    author: commit.author,
    date: commit.date,
  };
}

function parseLogXml(xml) {
  const entries = [];
  const re = /<logentry\s+revision="(\d+)"\s*>([\s\S]*?)<\/logentry>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const body = m[2];
    entries.push({
      revision: m[1],
      author: pick(body, 'author'),
      date: pick(body, 'date'),
      message: pick(body, 'msg').trim(),
    });
  }
  return entries;
}

function isImagePath(name) {
  return IMAGE_EXT.test(name);
}

function describeSvnError(stderr) {
  const text = String(stderr || '');
  const codes = {
    E170001: ['AUTH_FAILED', '认证失败：请检查用户名和密码'],
    E215004: ['AUTH_FAILED', '认证失败：请检查用户名和密码'],
    E170013: ['CONNECT_FAILED', '无法连接到 SVN 服务器，请检查地址和网络'],
    E175002: ['CONNECT_FAILED', '无法连接到 SVN 服务器，请检查地址和网络'],
    E000111: ['CONNECT_FAILED', '无法连接到 SVN 服务器，请检查地址和网络'],
    E670008: ['CONNECT_FAILED', '无法解析主机名，请检查地址是否正确'],
    E230001: ['CERT_UNTRUSTED', '服务器证书不受信任：勾选「忽略 HTTPS 证书错误」后可重试'],
    E120171: ['CERT_UNTRUSTED', 'HTTPS 握手失败：勾选「忽略 HTTPS 证书错误」后可重试'],
    E160013: ['NOT_FOUND', '该路径在仓库中不存在'],
    E200009: ['NOT_FOUND', '该路径在仓库中不存在'],
    E155010: ['NOT_FOUND', '该路径在仓库中不存在'],
    E175013: ['FORBIDDEN', '无权访问该仓库或路径（403）'],
    E220001: ['INVALID_URL', '仓库地址无效，请检查是否缺少仓库名'],
    E205000: ['INVALID_URL', '仓库地址或版本参数无效'],
    E195012: ['NOT_FOUND', '该路径在仓库中不存在'],
  };
  for (const [code, [errCode, message]] of Object.entries(codes)) {
    if (text.includes(code)) return { code: errCode, message };
  }
  if (/E170000|E170013|Connection refused|Connection reset|Could not resolve|timed out/i.test(text)) {
    return { code: 'CONNECT_FAILED', message: '无法连接到 SVN 服务器，请检查地址和网络' };
  }
  const line = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !/^svn: E\d+: (Additional errors|The server certificate)/.test(s))
    .pop();
  return {
    code: 'SVN_ERROR',
    message: line ? line.replace(/^svn:\s*/, '').slice(0, 300) : 'SVN 命令执行失败',
  };
}

async function svn(conn, args, activeChildren) {
  const result = await runSvn(args, stdinFor(conn), activeChildren);
  if (!result.ok) {
    const info = describeSvnError(result.stderr);
    const status = info.code === 'AUTH_FAILED' || info.code === 'FORBIDDEN' ? 401 : info.code === 'NOT_FOUND' ? 404 : info.code === 'INVALID_URL' ? 400 : 502;
    throw new ApiError(status, info.code, info.message);
  }
  return result;
}

async function svnInfo(conn, activeChildren) {
  const target = conn.url;
  const result = await svn(conn, ['info', '--xml', ...authArgs(conn), target], activeChildren);
  return parseInfoXml(result.stdout.toString('utf8'));
}

async function svnList(conn, parts, revision, activeChildren) {
  const target = buildTarget(conn.url, parts);
  const result = await svn(conn, ['list', '--xml', '-r', revision, ...authArgs(conn), target], activeChildren);
  return parseListXml(result.stdout.toString('utf8'));
}

function decodeTextBuffer(buffer, truncated) {
  let buf = buffer;
  if (truncated) {
    // 截断可能落在多字节字符中间，最多回退 3 个字节以保证 UTF-8 解码成功
    for (let drop = 0; drop <= 3 && drop < buf.length; drop += 1) {
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, buf.length - drop));
      } catch {
        /* 尝试回退一个字节 */
      }
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buf);
    } catch {
      return buf.toString('latin1');
    }
  }
}

async function svnCat(conn, parts, revision, activeChildren) {
  const target = buildTarget(conn.url, parts);
  const result = await svn(conn, ['cat', '-r', revision, ...authArgs(conn), target], activeChildren);
  const buffer = result.stdout;
  const truncated = Boolean(result.truncated);
  const name = parts[parts.length - 1] || '';

  if (isImagePath(name) && !truncated && buffer.length <= MAX_IMAGE_BYTES) {
    const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
    const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'svg' ? 'image/svg+xml' : `image/${ext}`;
    return {
      kind: 'image',
      size: buffer.length,
      mime,
      dataUrl: `data:${mime};base64,${buffer.toString('base64')}`,
    };
  }

  const head = buffer.subarray(0, Math.min(buffer.length, 8192));
  const hasNul = head.includes(0);
  if (hasNul) {
    return { kind: 'binary', size: buffer.length, truncated };
  }

  return {
    kind: 'text',
    size: buffer.length,
    truncated,
    text: decodeTextBuffer(buffer, truncated),
  };
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    request.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new ApiError(413, 'PAYLOAD_TOO_LARGE', '请求内容过大'));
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
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        reject(new ApiError(400, 'INVALID_JSON', '请求内容不是合法的 JSON'));
      }
    });
    request.on('error', () => reject(new ApiError(400, 'REQUEST_ERROR', '请求读取失败')));
  });
}

function sendJson(response, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': body.length,
  });
  response.end(body);
}

export async function start(context) {
  const clientDir = join(context.pluginRoot, 'miniapp/client');
  const activeChildren = new Set();
  const store = createConnectionStore(context.dataDir);
  await store.load();

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const method = request.method ?? 'GET';

    try {
      if (method === 'GET' && (url.pathname === '/dashboard' || url.pathname === '/')) {
        const html = await readFile(join(clientDir, 'index.html'));
        response.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'content-length': html.length,
        });
        response.end(html);
        return;
      }

      if (method === 'GET' && ASSETS[url.pathname]) {
        const asset = ASSETS[url.pathname];
        const content = await readFile(join(clientDir, asset.file));
        response.writeHead(200, {
          'content-type': asset.type,
          'cache-control': 'no-store',
          'content-length': content.length,
        });
        response.end(content);
        return;
      }

      if (method === 'GET' && url.pathname === '/api/connections') {
        sendJson(response, 200, { ok: true, connections: await store.list() });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/connections/delete') {
        const body = await readBody(request);
        const id = typeof body.id === 'string' ? body.id : '';
        if (!id) throw new ApiError(400, 'INVALID_INPUT', '缺少仓库标识');
        const removed = await store.remove(id);
        sendJson(response, 200, { ok: true, removed });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/test') {
        const body = await readBody(request);
        const conn = await resolveConnection(store, body);
        const info = await svnInfo(conn, activeChildren);
        const saved = await store.upsert(conn);
        sendJson(response, 200, {
          ok: true,
          profileId: saved.id,
          repo: {
            url: conn.url,
            root: info.root,
            uuid: info.uuid,
            revision: info.revision,
            author: info.author,
            date: info.date,
          },
        });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/list') {
        const body = await readBody(request);
        const conn = await resolveConnection(store, body);
        const parts = normalizeRepoPath(body.path);
        const revision = normalizeRevision(body.revision);
        const entries = await svnList(conn, parts, revision, activeChildren);
        sendJson(response, 200, { ok: true, path: parts.join('/'), revision, entries });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/file') {
        const body = await readBody(request);
        const conn = await resolveConnection(store, body);
        const parts = normalizeRepoPath(body.path);
        if (!parts.length) throw new ApiError(400, 'INVALID_PATH', '请指定要读取的文件路径');
        const revision = normalizeRevision(body.revision);
        const content = await svnCat(conn, parts, revision, activeChildren);
        sendJson(response, 200, { ok: true, path: parts.join('/'), revision, ...content });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/log') {
        const body = await readBody(request);
        const conn = await resolveConnection(store, body);
        const parts = normalizeRepoPath(body.path);
        const limitRaw = Number(body.limit);
        const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 100) : 20;
        const target = buildTarget(conn.url, parts);
        const result = await svn(
          conn,
          ['log', '--xml', '-l', String(limit), ...authArgs(conn), target],
          activeChildren,
        );
        const entries = parseLogXml(result.stdout.toString('utf8'));
        sendJson(response, 200, { ok: true, path: parts.join('/'), entries });
        return;
      }

      sendJson(response, 404, { ok: false, error: { code: 'NOT_FOUND', message: '接口不存在' } });
    } catch (error) {
      if (error instanceof ApiError) {
        sendJson(response, error.status, { ok: false, error: { code: error.code, message: error.message } });
        return;
      }
      context.logger.error('svn-browser.request_failed', { path: url.pathname });
      sendJson(response, 500, { ok: false, error: { code: 'INTERNAL_ERROR', message: '服务器内部错误' } });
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

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    for (const child of activeChildren) {
      try { child.kill(); } catch { /* ignore */ }
    }
    activeChildren.clear();
    disposal = new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
    return disposal;
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  context.logger.info('svn-browser.listening');
  return { dispose };
}
