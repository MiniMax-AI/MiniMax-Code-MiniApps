import { spawn } from 'node:child_process';
import { access, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { createServer } from 'node:http';
import { delimiter, dirname, extname, join, resolve } from 'node:path';

const MAX_BODY_BYTES = 1_000_000;
const THUMB_MAX_BYTES = 20 * 1024 * 1024;
const FS_LIST_LIMIT = 500;
const MAX_PROFILES = 50;
const MAX_RECENT = 12;

let profileIdCounter = 0;

function makeProfileId() {
  profileIdCounter += 1;
  return `p-${Date.now().toString(36)}-${profileIdCounter.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function sanitizeScanOptions(input) {
  const o = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const str = (v, fallback) => (typeof v === 'string' ? v : fallback);
  const bool = (v, fallback) => (typeof v === 'boolean' ? v : fallback);
  const drives = Array.isArray(o.drives)
    ? [...new Set(o.drives.filter((d) => typeof d === 'string' && d.trim()).map((d) => d.trim().toUpperCase()))]
    : [];
  return {
    pattern: str(o.pattern, '*.log'),
    keyword: str(o.keyword, ''),
    exclude: str(o.exclude, ''),
    include_hidden: bool(o.include_hidden, true),
    fetch_size: bool(o.fetch_size, true),
    max_depth: str(o.max_depth, ''),
    max_results: str(o.max_results, '300000'),
    min_size_mb: str(o.min_size_mb, ''),
    max_size_mb: str(o.max_size_mb, ''),
    mtime_after: str(o.mtime_after, ''),
    mtime_before: str(o.mtime_before, ''),
    ext_include: str(o.ext_include, ''),
    ext_exclude: str(o.ext_exclude, ''),
    path_include: str(o.path_include, ''),
    path_exclude: str(o.path_exclude, ''),
    drives,
  };
}

function scanOptionsSignature(options) {
  const o = sanitizeScanOptions(options);
  return JSON.stringify([
    o.pattern,
    o.keyword,
    o.exclude,
    o.include_hidden,
    o.fetch_size,
    o.max_depth,
    o.max_results,
    o.min_size_mb,
    o.max_size_mb,
    o.mtime_after,
    o.mtime_before,
    o.ext_include,
    o.ext_exclude,
    o.path_include,
    o.path_exclude,
    o.drives,
  ]);
}

function sanitizeProfileName(name) {
  return typeof name === 'string' ? name.trim().slice(0, 60) : '';
}

function normalizeStoredSearchState(parsed) {
  const profiles = (Array.isArray(parsed?.profiles) ? parsed.profiles : [])
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const name = sanitizeProfileName(item.name);
      if (!name) return null;
      const now = new Date().toISOString();
      return {
        id: typeof item.id === 'string' && item.id ? item.id : makeProfileId(),
        name,
        options: sanitizeScanOptions(item.options),
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : now,
        updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : now,
      };
    })
    .filter(Boolean)
    .slice(0, MAX_PROFILES);
  const recent = (Array.isArray(parsed?.recent) ? parsed.recent : [])
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const ts = Number.isFinite(item.ts) ? item.ts : Date.parse(item.usedAt || '') || 0;
      return {
        options: sanitizeScanOptions(item.options),
        usedAt: typeof item.usedAt === 'string' ? item.usedAt : new Date(ts || Date.now()).toISOString(),
        ts,
      };
    })
    .filter(Boolean)
    .slice(0, MAX_RECENT);
  return { profiles, recent };
}

async function writeJsonFileAtomic(filePath, value) {
  await mkdir(dirname(filePath), { recursive: true });
  const tempFile = `${filePath}.tmp`;
  await writeFile(tempFile, JSON.stringify(value, null, 2), 'utf8');
  try {
    await rename(tempFile, filePath);
  } catch (error) {
    try {
      await unlink(filePath);
    } catch {
      // 目标文件可能不存在
    }
    await rename(tempFile, filePath);
  }
}

async function detectDefaultExportDir() {
  const home = homedir();
  const candidates = [join(home, 'Downloads'), join(home, 'Desktop'), home];
  for (const candidate of candidates) {
    try {
      const info = await stat(candidate);
      if (info.isDirectory()) return candidate;
    } catch {
      // 尝试下一个候选目录
    }
  }
  return home;
}

const MIME_BY_EXT = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.bmp', 'image/bmp'],
  ['.ico', 'image/x-icon'],
  ['.tif', 'image/tiff'],
  ['.tiff', 'image/tiff'],
]);

const THUMB_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.ico', '.tif', '.tiff']);

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function defaultInstallPath() {
  const exeName = process.platform === 'win32' ? 'sfsf-daemon.exe' : 'sfsf-daemon';
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    return join(localAppData, 'SuperFastSearchFile', exeName);
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'SuperFastSearchFile', exeName);
  }
  return join(homedir(), '.local', 'share', 'SuperFastSearchFile', exeName);
}

function isSamePath(a, b) {
  const na = resolve(a);
  const nb = resolve(b);
  if (process.platform === 'win32') return na.toLowerCase() === nb.toLowerCase();
  return na === nb;
}

function createEngine(daemonPath, stateDir) {
  const child = spawn(daemonPath, [], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    cwd: dirname(daemonPath),
    env: stateDir ? { ...process.env, SFSF_STATE_DIR: stateDir } : process.env,
  });

  const engine = {
    path: daemonPath,
    child,
    alive: true,
    info: null,
    pending: new Map(),
    nextId: 1,
    stdoutBuffer: '',
    stderrTail: '',
    lastError: null,
    onExit: null,
  };

  const rejectPending = (error) => {
    for (const entry of engine.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    engine.pending.clear();
  };

  const fail = (message) => {
    if (!engine.alive) return;
    engine.alive = false;
    engine.lastError = message;
    const error = new Error(message);
    error.code = 'ENGINE_NOT_CONNECTED';
    rejectPending(error);
    if (engine.onExit) {
      try {
        engine.onExit(engine, message);
      } catch {
        // 状态回调失败不影响退出清理
      }
    }
  };

  child.on('error', (error) => {
    fail(`无法启动引擎进程：${error.message}`);
  });
  child.on('exit', (code, signal) => {
    fail(engine.lastError || `引擎进程已退出（${signal ?? code ?? 'unknown'}）`);
  });
  child.stdin.on('error', () => {});
  child.stdout.on('error', () => {});
  child.stderr.on('error', () => {});

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    engine.stdoutBuffer += chunk;
    let newlineIndex = engine.stdoutBuffer.indexOf('\n');
    while (newlineIndex >= 0) {
      const line = engine.stdoutBuffer.slice(0, newlineIndex).replace(/\r$/, '');
      engine.stdoutBuffer = engine.stdoutBuffer.slice(newlineIndex + 1);
      newlineIndex = engine.stdoutBuffer.indexOf('\n');
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      const pending = engine.pending.get(message.id);
      if (!pending) continue;
      engine.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.ok) {
        pending.resolve(message.result);
      } else {
        const error = new Error(message.error || '引擎调用失败');
        error.code = 'RPC_ENGINE';
        pending.reject(error);
      }
    }
  });

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    engine.stderrTail = (engine.stderrTail + chunk).slice(-4000);
  });

  engine.rpc = (method, params = {}, timeoutMs = 10000) =>
    new Promise((resolvePromise, rejectPromise) => {
      if (!engine.alive) {
        const error = new Error(engine.lastError || '引擎未连接');
        error.code = 'ENGINE_NOT_CONNECTED';
        rejectPromise(error);
        return;
      }
      const id = engine.nextId++;
      const timer = setTimeout(() => {
        engine.pending.delete(id);
        const error = new Error(`引擎响应超时：${method}`);
        error.code = 'RPC_TIMEOUT';
        rejectPromise(error);
      }, timeoutMs);
      engine.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      try {
        child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
      } catch (error) {
        clearTimeout(timer);
        engine.pending.delete(id);
        rejectPromise(error);
      }
    });

  return engine;
}

async function spawnAndHandshake(daemonPath, stateDir) {
  const engine = createEngine(daemonPath, stateDir);
  try {
    const info = await engine.rpc('hello', {}, 8000);
    if (!info || typeof info.version !== 'string') {
      throw new Error('该程序不是 sfsf-daemon 引擎（握手响应无效）');
    }
    engine.info = info;
    return engine;
  } catch (error) {
    stopEngine(engine, 400);
    throw error;
  }
}

function stopEngine(engine, waitMs = 900) {
  return new Promise((resolvePromise) => {
    if (!engine || !engine.alive) {
      resolvePromise();
      return;
    }
    let settled = false;
    let killTimer = null;
    let hardTimer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      if (hardTimer) clearTimeout(hardTimer);
      resolvePromise();
    };
    engine.child.once('exit', finish);
    try {
      engine.rpc('shutdown', {}, 500).catch(() => {});
    } catch {
      // 忽略关闭请求失败
    }
    try {
      engine.child.stdin.end();
    } catch {
      // 忽略 stdin 已关闭
    }
    killTimer = setTimeout(() => {
      try {
        engine.child.kill();
      } catch {
        // 忽略已退出
      }
    }, 250);
    hardTimer = setTimeout(finish, waitMs);
  });
}

function readBody(request) {
  return new Promise((resolvePromise, rejectPromise) => {
    let size = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        rejectPromise(httpError(413, '请求体过大'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolvePromise(Buffer.concat(chunks).toString('utf8')));
    request.on('error', rejectPromise);
  });
}

async function readJsonBody(request) {
  const text = await readBody(request);
  if (!text.trim()) return {};
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    throw new Error('not object');
  } catch {
    throw httpError(400, '请求 JSON 无效');
  }
}

function sendJson(response, statusCode, payload) {
  if (response.writableEnded) return;
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  response.end(body);
}

function sendBuffer(response, statusCode, body, contentType) {
  if (response.writableEnded) return;
  response.writeHead(statusCode, {
    'content-type': contentType,
    'content-length': body.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  response.end(body);
}

function sendText(response, statusCode, text) {
  sendBuffer(response, statusCode, Buffer.from(text, 'utf8'), 'text/plain; charset=utf-8');
}

export async function start(context) {
  const dataDir = resolve(context.dataDir);
  const configFile = join(dataDir, 'engine-config.json');

  let assets = { index: null, css: null, js: null, icon: null };
  try {
    assets = {
      index: await readFile(join(context.pluginRoot, 'miniapp/client/index.html')),
      css: await readFile(join(context.pluginRoot, 'miniapp/client/app.css')),
      js: await readFile(join(context.pluginRoot, 'miniapp/client/app.js')),
      icon: await readFile(join(context.pluginRoot, 'icon.png')).catch(() => null),
    };
  } catch (error) {
    throw new Error(`无法读取前端资源：${error.message}`);
  }

  let activeEngine = null;
  let connectPromise = null;
  let engineError = null;
  let lastConnectFailAt = 0;

  const loadConfig = async () => {
    try {
      const raw = await readFile(configFile, 'utf8');
      const parsed = JSON.parse(raw);
      return { daemonPath: typeof parsed.daemonPath === 'string' ? parsed.daemonPath : null };
    } catch {
      return { daemonPath: null };
    }
  };

  const saveConfig = async (config) => {
    await mkdir(dataDir, { recursive: true });
    const tempFile = `${configFile}.tmp`;
    await writeFile(tempFile, JSON.stringify(config, null, 2), 'utf8');
    try {
      await rename(tempFile, configFile);
    } catch (error) {
      try {
        await unlink(configFile);
      } catch {
        // 目标文件可能不存在
      }
      await rename(tempFile, configFile);
    }
  };

  const searchStateFile = join(dataDir, 'search-state.json');
  let searchStateCache = null;
  const loadSearchState = async () => {
    if (searchStateCache) return searchStateCache;
    let parsed = null;
    try {
      parsed = JSON.parse(await readFile(searchStateFile, 'utf8'));
    } catch {
      parsed = null;
    }
    searchStateCache = normalizeStoredSearchState(parsed);
    return searchStateCache;
  };
  const persistSearchState = async () => {
    if (!searchStateCache) return;
    try {
      await writeJsonFileAtomic(searchStateFile, searchStateCache);
    } catch {
      // 写入失败不影响当前会话，下次变更再重试
    }
  };

  const collectCandidates = async (config) => {
    const list = [];
    const add = async (candidatePath, source) => {
      if (!candidatePath) return;
      const resolved = resolve(candidatePath);
      if (list.some((item) => isSamePath(item.path, resolved))) return;
      let exists = false;
      try {
        const info = await stat(resolved);
        exists = info.isFile();
      } catch {
        exists = false;
      }
      list.push({ path: resolved, source, exists });
    };

    await add(config?.daemonPath, 'config');
    await add(process.env.SFSF_DAEMON, 'env');
    await add(defaultInstallPath(), 'default');
    const exeNames = process.platform === 'win32' ? ['sfsf-daemon.exe', 'sfsf-daemon'] : ['sfsf-daemon'];
    for (const dir of (process.env.PATH || '').split(delimiter)) {
      if (!dir) continue;
      for (const name of exeNames) {
        await add(join(dir, name), 'PATH');
      }
    }
    return list;
  };

  const attachExit = (engine) => {
    engine.onExit = (exitedEngine, message) => {
      if (activeEngine === exitedEngine) {
        activeEngine = null;
        engineError = message || '引擎进程已退出';
        lastConnectFailAt = Date.now();
      }
    };
  };

  const ensureEngine = async ({ force = false } = {}) => {
    if (activeEngine && activeEngine.alive) return activeEngine;
    if (connectPromise) return connectPromise;
    if (!force && lastConnectFailAt && Date.now() - lastConnectFailAt < 3000) return null;

    connectPromise = (async () => {
      const config = await loadConfig();
      const candidates = await collectCandidates(config);
      let lastError = null;
      for (const candidate of candidates) {
        if (!candidate.exists) continue;
        try {
          const engine = await spawnAndHandshake(candidate.path, dataDir);
          attachExit(engine);
          activeEngine = engine;
          engineError = null;
          lastConnectFailAt = 0;
          return engine;
        } catch (error) {
          lastError = error.message || String(error);
        }
      }
      if (lastError) {
        engineError = `引擎启动失败：${lastError}`;
      } else if (candidates.some((candidate) => candidate.exists)) {
        engineError = '引擎启动失败';
      } else {
        engineError = '未找到 sfsf-daemon 引擎，请在下方配置可执行文件路径';
      }
      lastConnectFailAt = Date.now();
      return null;
    })();

    try {
      return await connectPromise;
    } finally {
      connectPromise = null;
    }
  };

  const requireEngine = async () => {
    const engine = await ensureEngine();
    if (!engine) {
      throw httpError(503, engineError || '引擎未连接');
    }
    return engine;
  };

  const callEngine = async (method, params = {}, timeoutMs = 10000) => {
    const engine = await requireEngine();
    return await engine.rpc(method, params, timeoutMs);
  };

  const buildStatusPayload = async () => {
    const engine = await ensureEngine();
    if (engine && engine.alive) {
      try {
        const status = await engine.rpc('status', {}, 8000);
        return {
          engine: {
            connected: true,
            path: engine.path,
            configuredPath: engine.path,
            version: engine.info?.version || status.version,
            platform: engine.info?.platform || status.platform,
            defaultInstallPath: defaultInstallPath(),
            defaultInstallDir: dirname(defaultInstallPath()),
            candidates: [],
          },
          status,
        };
      } catch (error) {
        engineError = `获取引擎状态失败：${error.message}`;
      }
    }
    const config = await loadConfig();
    const candidates = await collectCandidates(config);
    return {
      engine: {
        connected: false,
        configuredPath: config.daemonPath,
        defaultInstallPath: defaultInstallPath(),
        defaultInstallDir: dirname(defaultInstallPath()),
        error: engineError || '未找到 sfsf-daemon 引擎',
        candidates: candidates
          .filter((item) => item.source !== 'PATH' || item.exists)
          .map((item) => ({ path: item.path, source: item.source, exists: item.exists })),
        platform: process.platform,
        arch: process.arch,
      },
      status: null,
    };
  };

  const applyEnginePath = async (rawPath) => {
    let input = String(rawPath ?? '').trim();
    if ((input.startsWith('"') && input.endsWith('"')) || (input.startsWith("'") && input.endsWith("'"))) {
      input = input.slice(1, -1).trim();
    }
    if (!input) throw httpError(400, '请填写 sfsf-daemon 可执行文件路径');
    const resolved = resolve(input);
    let info;
    try {
      info = await stat(resolved);
    } catch {
      throw httpError(400, `文件不存在：${resolved}`);
    }
    if (!info.isFile()) throw httpError(400, `不是有效的可执行文件：${resolved}`);

    const previous = activeEngine;
    if (previous && previous.alive) {
      let currentStatus = null;
      try {
        currentStatus = await previous.rpc('status', {}, 5000);
      } catch {
        currentStatus = null;
      }
      if (!currentStatus) throw httpError(409, '当前引擎无响应，无法切换');
      if (
        currentStatus.scan?.running ||
        currentStatus.move?.running ||
        currentStatus.undo?.running ||
        currentStatus.delete?.running
      ) {
        throw httpError(409, '引擎正在执行扫描、移动、撤销或删除，请等待完成或先取消');
      }
    }

    let candidate;
    try {
      candidate = await spawnAndHandshake(resolved, dataDir);
    } catch (error) {
      throw httpError(400, `无法启动该引擎：${error.message}`);
    }

    attachExit(candidate);
    activeEngine = candidate;
    engineError = null;
    lastConnectFailAt = 0;
    if (previous && previous !== candidate && previous.alive) {
      void stopEngine(previous, 700);
    }
    try {
      await saveConfig({ daemonPath: resolved });
    } catch (error) {
      throw httpError(500, `引擎已连接，但保存配置失败：${error.message}`);
    }
    return candidate;
  };

  const openExternal = async (command, args) => {
    await new Promise((resolvePromise, rejectPromise) => {
      let child;
      try {
        child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: false });
      } catch (error) {
        rejectPromise(error);
        return;
      }
      child.once('error', rejectPromise);
      child.once('spawn', () => {
        child.unref();
        resolvePromise();
      });
    });
  };

  const listRoots = async () => {
    if (process.platform !== 'win32') return ['/'];
    const roots = [];
    const checks = [];
    for (let code = 65; code <= 90; code += 1) {
      const letter = String.fromCharCode(code);
      const root = `${letter}:\\`;
      checks.push(
        access(root)
          .then(() => {
            roots.push(root);
          })
          .catch(() => {}),
      );
    }
    await Promise.all(checks);
    roots.sort();
    return roots;
  };

  const handleFsList = async (url, response) => {
    const rawPath = (url.searchParams.get('path') || '').trim();
    const roots = await listRoots();
    if (!rawPath) {
      sendJson(response, 200, { path: '', parent: null, roots, dirs: [], truncated: false });
      return;
    }
    const dirPath = resolve(rawPath);
    let info;
    try {
      info = await stat(dirPath);
    } catch {
      throw httpError(404, `目录不存在：${dirPath}`);
    }
    if (!info.isDirectory()) throw httpError(400, `不是目录：${dirPath}`);

    let entries;
    try {
      entries = await readdir(dirPath, { withFileTypes: true });
    } catch (error) {
      throw httpError(403, `无法读取目录：${error.message}`);
    }
    const dirs = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({ name: entry.name, path: join(dirPath, entry.name) }))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' }));
    const truncated = dirs.length > FS_LIST_LIMIT;
    const parentCandidate = dirname(dirPath);
    const parent = isSamePath(parentCandidate, dirPath) ? null : parentCandidate;
    sendJson(response, 200, {
      path: dirPath,
      parent,
      roots,
      dirs: truncated ? dirs.slice(0, FS_LIST_LIMIT) : dirs,
      truncated,
    });
  };

  const handleThumb = async (url, response) => {
    const rawPath = (url.searchParams.get('path') || '').trim();
    if (!rawPath) throw httpError(400, '缺少图片路径');
    const ext = extname(rawPath).toLowerCase();
    if (!THUMB_EXTENSIONS.has(ext)) throw httpError(400, '不支持的图片类型');
    const engine = await requireEngine();
    const lookup = await engine.rpc('has_entry', { path: rawPath }, 5000);
    if (!lookup?.exists) throw httpError(403, '该文件不在当前扫描结果中');
    let info;
    try {
      info = await stat(rawPath);
    } catch {
      throw httpError(404, '图片文件不存在');
    }
    if (!info.isFile()) throw httpError(400, '不是文件');
    if (info.size > THUMB_MAX_BYTES) throw httpError(413, '图片超过 20MB，不生成预览');
    const bytes = await readFile(rawPath);
    sendBuffer(response, 200, bytes, MIME_BY_EXT.get(ext) || 'application/octet-stream');
  };

  const handleApi = async (request, response, url) => {
    const method = request.method || 'GET';
    const route = url.pathname;

    if (method === 'GET' && route === '/api/status') {
      sendJson(response, 200, await buildStatusPayload());
      return;
    }

    if (method === 'POST' && route === '/api/engine/config') {
      const body = await readJsonBody(request);
      await applyEnginePath(body.path);
      sendJson(response, 200, await buildStatusPayload());
      return;
    }

    if (method === 'POST' && route === '/api/engine/redetect') {
      if (activeEngine && activeEngine.alive) {
        sendJson(response, 200, await buildStatusPayload());
        return;
      }
      lastConnectFailAt = 0;
      engineError = null;
      sendJson(response, 200, await buildStatusPayload());
      return;
    }

    if (method === 'GET' && route === '/api/rows') {
      const start = Math.max(0, Number.parseInt(url.searchParams.get('start') || '0', 10) || 0);
      const count = Math.max(1, Math.min(500, Number.parseInt(url.searchParams.get('count') || '100', 10) || 100));
      sendJson(response, 200, await callEngine('rows', { start, count }, 8000));
      return;
    }

    if (method === 'GET' && route === '/api/logs') {
      const sinceRaw = url.searchParams.get('since');
      const since = sinceRaw === null || sinceRaw === '' ? null : Math.max(0, Number.parseInt(sinceRaw, 10) || 0);
      sendJson(response, 200, await callEngine('logs', since === null ? {} : { since }, 8000));
      return;
    }

    if (method === 'GET' && route === '/api/selection/preview') {
      const limit = Math.max(1, Math.min(500, Number.parseInt(url.searchParams.get('limit') || '25', 10) || 25));
      sendJson(response, 200, await callEngine('selection_preview', { limit }, 8000));
      return;
    }

    if (method === 'GET' && route === '/api/selection/paths') {
      const limit = Math.max(
        1,
        Math.min(200000, Number.parseInt(url.searchParams.get('limit') || '50000', 10) || 50000),
      );
      sendJson(response, 200, await callEngine('selection_paths', { limit }, 20000));
      return;
    }

    if (method === 'GET' && route === '/api/search-state') {
      sendJson(response, 200, await loadSearchState());
      return;
    }

    if (method === 'GET' && route === '/api/undo/preview') {
      const limit = Math.max(1, Math.min(200, Number.parseInt(url.searchParams.get('limit') || '20', 10) || 20));
      sendJson(response, 200, await callEngine('undo_preview', { limit }, 8000));
      return;
    }

    if (method === 'GET' && route === '/api/history') {
      sendJson(response, 200, await callEngine('operation_history', {}, 8000));
      return;
    }

    if (method === 'GET' && route === '/api/export/default-dir') {
      sendJson(response, 200, { path: await detectDefaultExportDir() });
      return;
    }

    if (method === 'GET' && route === '/api/fs/list') {
      await handleFsList(url, response);
      return;
    }

    if (method === 'GET' && route === '/api/thumb') {
      await handleThumb(url, response);
      return;
    }

    if (method !== 'POST') {
      throw httpError(405, '不支持的请求方法');
    }

    const body = await readJsonBody(request);

    switch (route) {
      case '/api/options': {
        sendJson(response, 200, await callEngine('set_options', body, 8000));
        return;
      }
      case '/api/scan/start': {
        const engine = await requireEngine();
        await engine.rpc('set_options', body, 8000);
        const result = await engine.rpc('start_scan', body, 10000);
        try {
          const state = await loadSearchState();
          const options = sanitizeScanOptions(body);
          const signature = scanOptionsSignature(options);
          state.recent = state.recent.filter((item) => scanOptionsSignature(item.options) !== signature);
          state.recent.unshift({ options, usedAt: new Date().toISOString(), ts: Date.now() });
          if (state.recent.length > MAX_RECENT) state.recent.length = MAX_RECENT;
          await persistSearchState();
        } catch {
          // 历史记录失败不影响扫描启动
        }
        sendJson(response, 200, result);
        return;
      }
      case '/api/search-state/profiles': {
        const name = sanitizeProfileName(body.name);
        if (!name) throw httpError(400, '请填写方案名称');
        const options = sanitizeScanOptions(body.options);
        const state = await loadSearchState();
        const now = new Date().toISOString();
        const id = typeof body.id === 'string' ? body.id : '';
        let existing = id ? state.profiles.find((item) => item.id === id) : null;
        if (!existing) existing = state.profiles.find((item) => item.name === name) || null;
        if (existing) {
          existing.name = name;
          existing.options = options;
          existing.updatedAt = now;
        } else {
          if (state.profiles.length >= MAX_PROFILES) {
            throw httpError(400, `最多保存 ${MAX_PROFILES} 个方案，请先删除不用的方案`);
          }
          state.profiles.push({
            id: makeProfileId(),
            name,
            options,
            createdAt: now,
            updatedAt: now,
          });
        }
        await persistSearchState();
        sendJson(response, 200, state);
        return;
      }
      case '/api/search-state/profiles/delete': {
        const id = typeof body.id === 'string' ? body.id : '';
        const state = await loadSearchState();
        const before = state.profiles.length;
        state.profiles = state.profiles.filter((item) => item.id !== id);
        if (state.profiles.length === before) throw httpError(404, '方案不存在或已删除');
        await persistSearchState();
        sendJson(response, 200, state);
        return;
      }
      case '/api/search-state/recent/clear': {
        const state = await loadSearchState();
        state.recent = [];
        await persistSearchState();
        sendJson(response, 200, state);
        return;
      }
      case '/api/scan/stop': {
        sendJson(response, 200, await callEngine('stop_scan', {}, 5000));
        return;
      }
      case '/api/sort': {
        sendJson(response, 200, await callEngine('set_sort', { key: String(body.key ?? '') }, 8000));
        return;
      }
      case '/api/rows/click': {
        sendJson(
          response,
          200,
          await callEngine(
            'rows_click',
            { id: body.id, ctrl: Boolean(body.ctrl), shift: Boolean(body.shift) },
            8000,
          ),
        );
        return;
      }
      case '/api/rows/toggle': {
        sendJson(response, 200, await callEngine('toggle_row', { id: body.id }, 8000));
        return;
      }
      case '/api/selection/select-all': {
        sendJson(response, 200, await callEngine('select_all_visible', {}, 8000));
        return;
      }
      case '/api/selection/invert': {
        sendJson(response, 200, await callEngine('invert_visible', {}, 8000));
        return;
      }
      case '/api/selection/clear': {
        sendJson(response, 200, await callEngine('clear_selection', {}, 8000));
        return;
      }
      case '/api/selection/step': {
        const delta = Number(body.delta);
        if (!Number.isFinite(delta)) throw httpError(400, '缺少移动步长');
        sendJson(
          response,
          200,
          await callEngine(
            'selection_step',
            { delta: Math.trunc(delta), extend: Boolean(body.extend) },
            8000,
          ),
        );
        return;
      }
      case '/api/move/start': {
        sendJson(
          response,
          200,
          await callEngine('start_move', { dst_dir: body.dst_dir ?? '', policy: body.policy ?? 'rename' }, 15000),
        );
        return;
      }
      case '/api/move/cancel': {
        sendJson(response, 200, await callEngine('cancel_move', {}, 5000));
        return;
      }
      case '/api/undo/start': {
        sendJson(response, 200, await callEngine('undo_move', { policy: body.policy ?? 'skip' }, 15000));
        return;
      }
      case '/api/undo/cancel': {
        sendJson(response, 200, await callEngine('cancel_undo', {}, 5000));
        return;
      }
      case '/api/export': {
        const format = String(body.format ?? 'csv').toLowerCase();
        if (!['csv', 'json', 'txt'].includes(format)) throw httpError(400, '不支持的导出格式');
        const scope = String(body.scope ?? 'view');
        if (!['selected', 'view'].includes(scope)) throw httpError(400, '不支持的导出范围');
        const dstDir = String(body.dst_dir ?? '').trim();
        if (!dstDir) throw httpError(400, '请填写导出目录');
        sendJson(
          response,
          200,
          await callEngine('export_rows', { format, scope, dst_dir: dstDir }, 25000),
        );
        return;
      }
      case '/api/delete': {
        sendJson(response, 200, await callEngine('delete_selected', {}, 10000));
        return;
      }
      case '/api/history/clear': {
        sendJson(response, 200, await callEngine('clear_history', {}, 8000));
        return;
      }
      case '/api/preview': {
        const rawPath = String(body.path ?? '').trim();
        if (!rawPath) throw httpError(400, '缺少文件路径');
        sendJson(response, 200, await callEngine('preview_file', { path: rawPath }, 10000));
        return;
      }
      case '/api/logs/clear': {
        sendJson(response, 200, await callEngine('clear_logs', {}, 5000));
        return;
      }
      case '/api/notice/clear': {
        sendJson(response, 200, await callEngine('clear_notice', {}, 5000));
        return;
      }
      case '/api/engine/refresh-drives': {
        sendJson(response, 200, await callEngine('refresh_drives', {}, 5000));
        return;
      }
      case '/api/open-folder': {
        const raw = String(body.path ?? '').trim();
        if (!raw) throw httpError(400, '缺少目录路径');
        const target = resolve(raw);
        let info;
        try {
          info = await stat(target);
        } catch {
          throw httpError(404, `目录不存在：${target}`);
        }
        if (!info.isDirectory()) throw httpError(400, `不是目录：${target}`);
        if (process.platform === 'win32') {
          await openExternal('explorer.exe', [target]);
        } else if (process.platform === 'darwin') {
          await openExternal('open', [target]);
        } else {
          await openExternal('xdg-open', [target]);
        }
        sendJson(response, 200, { ok: true });
        return;
      }
      case '/api/reveal': {
        const raw = String(body.path ?? '').trim();
        if (!raw) throw httpError(400, '缺少文件路径');
        const target = resolve(raw);
        let info;
        try {
          info = await stat(target);
        } catch {
          throw httpError(404, `文件不存在：${target}`);
        }
        if (!info.isFile()) throw httpError(400, `不是文件：${target}`);
        if (process.platform === 'win32') {
          await openExternal('explorer.exe', [`/select,${target}`]);
        } else if (process.platform === 'darwin') {
          await openExternal('open', ['-R', target]);
        } else {
          await openExternal('xdg-open', [dirname(target)]);
        }
        sendJson(response, 200, { ok: true });
        return;
      }
      case '/api/open-file': {
        const raw = String(body.path ?? '').trim();
        if (!raw) throw httpError(400, '缺少文件路径');
        const target = resolve(raw);
        let info;
        try {
          info = await stat(target);
        } catch {
          throw httpError(404, `文件不存在：${target}`);
        }
        if (!info.isFile()) throw httpError(400, `不是文件：${target}`);
        if (process.platform === 'win32') {
          await openExternal('explorer.exe', [target]);
        } else if (process.platform === 'darwin') {
          await openExternal('open', [target]);
        } else {
          await openExternal('xdg-open', [target]);
        }
        sendJson(response, 200, { ok: true });
        return;
      }
      default:
        throw httpError(404, '接口不存在');
    }
  };

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const route = url.pathname;
    const method = request.method || 'GET';

    const handle = async () => {
      if (route.startsWith('/api/')) {
        await handleApi(request, response, url);
        return;
      }

      if (method === 'GET' && (route === '/' || route === '/dashboard' || route === '/index.html')) {
        sendBuffer(response, 200, assets.index, 'text/html; charset=utf-8');
        return;
      }
      if (method === 'GET' && route === '/assets/app.css') {
        sendBuffer(response, 200, assets.css, 'text/css; charset=utf-8');
        return;
      }
      if (method === 'GET' && route === '/assets/app.js') {
        sendBuffer(response, 200, assets.js, 'text/javascript; charset=utf-8');
        return;
      }
      if (method === 'GET' && route === '/icon.png' && assets.icon) {
        sendBuffer(response, 200, assets.icon, 'image/png');
        return;
      }
      if (method === 'GET' && route === '/favicon.ico' && assets.icon) {
        sendBuffer(response, 200, assets.icon, 'image/png');
        return;
      }
      if (method !== 'GET' && method !== 'HEAD') {
        throw httpError(405, '不支持的请求方法');
      }
      sendText(response, 404, 'not found');
    };

    handle().catch((error) => {
      if (response.writableEnded) return;
      let statusCode = 500;
      if (error?.statusCode) statusCode = error.statusCode;
      else if (error?.code === 'RPC_ENGINE') statusCode = 400;
      else if (error?.code === 'RPC_TIMEOUT') statusCode = 504;
      else if (error?.code === 'ENGINE_NOT_CONNECTED') statusCode = 503;
      const message = error?.message || '服务器内部错误';
      sendJson(response, statusCode, { error: message });
    });
  });

  await new Promise((resolvePromise, rejectPromise) => {
    const onError = (error) => rejectPromise(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolvePromise();
    });
  });

  let disposal = null;
  const dispose = () => {
    if (disposal) return disposal;
    disposal = (async () => {
      context.signal.removeEventListener('abort', onAbort);
      const engine = activeEngine;
      activeEngine = null;
      if (engine) await stopEngine(engine, 700);
      if (typeof server.closeAllConnections === 'function') {
        try {
          server.closeAllConnections();
        } catch {
          // 旧运行时没有该接口
        }
      }
      await new Promise((resolvePromise) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolvePromise();
        };
        const timer = setTimeout(finish, 1000);
        try {
          server.close(() => {
            clearTimeout(timer);
            finish();
          });
        } catch {
          clearTimeout(timer);
          finish();
        }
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
