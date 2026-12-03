// @ts-check
/**
 * Scale Bar Studio - Mini App Node service.
 *
 * Owns every filesystem read and write for the board: scanning a folder for
 * microscopy images, reading their calibration metadata, rendering the white
 * scale bars and assembling the PPTX. The heavy lifting runs in the bundled
 * Python helper; this file is the only place that talks to it.
 */

import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

const IMAGE_EXTENSIONS = new Set(['.tif', '.tiff', '.png', '.jpg', '.jpeg', '.bmp']);
const MAX_BODY_BYTES = 4 * 1024 * 1024;

/** @type {Map<string, { requestId: string, status: string, path: string, error: string, child: import('node:child_process').ChildProcess | null }>} */
const pickers = new Map();
/** @type {Set<import('node:child_process').ChildProcess>} */
const children = new Set();

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const clientDir = join(context.pluginRoot, 'miniapp', 'client');
  const helperPath = join(context.pluginRoot, 'miniapp', 'node', 'scalebar_helper.py');
  const pickerScript = join(context.pluginRoot, 'miniapp', 'node', 'pick_folder.ps1');
  const statePath = join(context.dataDir, 'state.json');
  await mkdir(context.dataDir, { recursive: true });

  let pythonCommand = /** @type {string | null} */ (null);

  /**
   * @param {string} command
   * @param {string[]} args
   * @param {number} timeoutMs
   */
  const run = (command, args, timeoutMs = 120000) =>
    new Promise((resolvePromise) => {
      const child = spawn(command, args, { windowsHide: true });
      children.add(child);
      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        children.delete(child);
        resolvePromise({ code, stdout, stderr });
      };
      const timer = setTimeout(() => {
        child.kill();
        finish(-1);
      }, timeoutMs);
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString();
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });
      child.on('error', () => finish(-1));
      child.on('close', (code) => finish(code === null ? -1 : code));
    });

  const resolvePython = async () => {
    if (pythonCommand) return pythonCommand;
    for (const candidate of ['python', 'python3', 'py']) {
      const result = await run(candidate, ['--version'], 15000);
      const text = `${result.stdout} ${result.stderr}`;
      if (result.code === 0 && /python\s+3/i.test(text)) {
        pythonCommand = candidate;
        return candidate;
      }
    }
    return null;
  };

  /**
   * @param {string[]} args
   * @param {number} timeoutMs
   */
  const callHelper = async (args, timeoutMs = 600000) => {
    const python = await resolvePython();
    if (!python) {
      throw new Error('未找到可用的 Python 3 解释器，无法读取图像元数据与生成演示文稿。');
    }
    const result = await run(python, [helperPath, ...args], timeoutMs);
    const text = result.stdout.trim();
    let payload = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
      }
    }
    if (!payload) {
      const reason = (result.stderr || '').trim().split('\n').slice(-3).join(' ');
      throw new Error(reason || `辅助进程执行失败（退出码 ${result.code}）`);
    }
    if (payload.ok === false) {
      throw new Error(payload.error || '辅助进程返回错误');
    }
    return payload;
  };

  /**
   * Run a helper command whose arguments travel in a JSON file, so no
   * user-controlled path ever reaches a command line.
   * @param {string} command
   * @param {unknown} params
   * @param {number} timeoutMs
   */
  const callHelperWithParams = async (command, params, timeoutMs = 600000) => {
    const paramsFile = join(context.dataDir, `params-${randomUUID()}.json`);
    await writeFile(paramsFile, JSON.stringify(params ?? {}), 'utf8');
    try {
      return await callHelper([command, '--params', paramsFile], timeoutMs);
    } finally {
      await unlink(paramsFile).catch(() => {});
    }
  };

  const readState = async () => {
    try {
      const raw = await readFile(statePath, 'utf8');
      return JSON.parse(raw);
    } catch {
      return {};
    }
  };

  /** Paths the server itself scanned; the page may not ask about any other file. */
  const knownImagePaths = async () => {
    const state = await readState();
    const scanned = Array.isArray(state.scanned) ? state.scanned : [];
    return new Set(
      scanned
        .map((item) => (item && typeof item.path === 'string' ? item.path : ''))
        .filter(Boolean)
        .map((value) => value.toLowerCase()),
    );
  };

  /** @param {any} state */
  const writeState = async (state) => {
    const temp = `${statePath}.${randomUUID()}.tmp`;
    await writeFile(temp, JSON.stringify(state, null, 2), 'utf8');
    await rename(temp, statePath);
  };

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    handle(request, response, url).catch((error) => {
      sendJson(response, 500, {
        ok: false,
        error: String(error && error.message ? error.message : error),
      });
    });
  });

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   * @param {URL} url
   */
  async function handle(request, response, url) {
    // The Host may expose the plugin server behind a path prefix, so routes are
    // matched on the trailing "/api/<name>" or asset name rather than a fixed root.
    const apiMatch = url.pathname.match(/\/api\/([a-z-]+)$/);
    const route = apiMatch ? `${request.method} /api/${apiMatch[1]}` : `${request.method} ${url.pathname}`;

    if (request.method === 'GET' && url.pathname === '/') {
      response.writeHead(302, { location: '/studio' });
      response.end();
      return;
    }

    if (request.method === 'GET' && url.pathname === '/studio') {
      const html = await readFile(join(clientDir, 'index.html'), 'utf8');
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(html);
      return;
    }

    if (request.method === 'GET' && /\/(app\.js|styles\.css)$/.test(url.pathname)) {
      const name = basename(url.pathname);
      const type = name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8';
      const body = await readFile(join(clientDir, name), 'utf8');
      response.writeHead(200, { 'content-type': type });
      response.end(body);
      return;
    }

    if (route === 'GET /api/env') {
      const env = await callHelper(['env'], 60000);
      sendJson(response, 200, { ok: true, env });
      return;
    }

    if (route === 'GET /api/state') {
      sendJson(response, 200, { ok: true, state: await readState() });
      return;
    }

    if (route === 'PUT /api/state') {
      const body = await readJson(request);
      const current = await readState();
      const next = { ...current, ...(body && typeof body === 'object' ? body : {}) };
      await writeState(next);
      sendJson(response, 200, { ok: true, state: next });
      return;
    }

    if (route === 'POST /api/scan') {
      const body = await readJson(request);
      const folder = normalizeFolder(body && body.folder);
      if (!folder) {
        sendJson(response, 400, { ok: false, error: '请填写有效的文件夹绝对路径。' });
        return;
      }
      if (!(body && body.consent && body.consent.readMetadata)) {
        sendJson(response, 403, { ok: false, error: '尚未确认允许读取本地图像元数据。' });
        return;
      }
      const exclude = Array.isArray(body.exclude)
        ? body.exclude.filter((value) => typeof value === 'string')
        : [];
      const result = await callHelperWithParams(
        'scan',
        { folder, recursive: Boolean(body.recursive), exclude },
        300000,
      );
      const state = await readState();
      state.scanned = (result.images || [])
        .filter((item) => item && typeof item.path === 'string')
        .map((item) => ({ name: item.name, path: item.path }));
      state.scannedFolder = folder;
      await writeState(state);
      sendJson(response, 200, { ok: true, ...result });
      return;
    }

    if (route === 'POST /api/preview') {
      const body = await readJson(request);
      const source = typeof body?.path === 'string' ? body.path : '';
      const known = await knownImagePaths();
      if (!source || !known.has(source.toLowerCase())) {
        sendJson(response, 400, { ok: false, error: '该图像不在本次扫描结果中，请重新扫描。' });
        return;
      }
      const outFile = join(context.dataDir, `preview-${randomUUID()}.jpg`);
      await callHelperWithParams(
        'preview',
        {
          path: source,
          out: outFile,
          barPx: Math.max(0, Math.round(Number(body.barPx) || 0)),
          maxWidth: Math.min(1200, Math.max(120, Number(body.maxWidth) || 560)),
          thicknessRatio: Number(body.thicknessRatio) || 0.0035,
          marginRatio: Number(body.marginRatio) || 0.03,
          corner: String(body.corner || 'br'),
          outline: body.outline !== false,
          outlineRatio: Number(body.outlineRatio) || 0.0008,
        },
        180000,
      );
      try {
        const buffer = await readFile(outFile);
        response.writeHead(200, {
          'content-type': 'image/jpeg',
          'content-length': String(buffer.length),
        });
        response.end(buffer);
      } finally {
        await unlink(outFile).catch(() => {});
      }
      return;
    }

    if (route === 'POST /api/export') {
      const body = await readJson(request);
      const consent = (body && body.consent) || {};
      if (!consent.readMetadata || !consent.writeFiles || !consent.createPresentation) {
        sendJson(response, 403, {
          ok: false,
          error: '需要同时确认：读取本地图像元数据、写入导出目录、创建演示文稿。',
        });
        return;
      }
      const plan = body.plan;
      if (!plan || typeof plan !== 'object') {
        sendJson(response, 400, { ok: false, error: '缺少导出计划。' });
        return;
      }
      const folder = normalizeFolder(plan.folder);
      if (!folder) {
        sendJson(response, 400, { ok: false, error: '导出计划中的源文件夹无效。' });
        return;
      }
      const exportDir = normalizePath(plan.exportDir);
      if (!exportDir) {
        sendJson(response, 400, { ok: false, error: '导出目录无效。' });
        return;
      }
      if (exportDir.toLowerCase() === folder.toLowerCase()) {
        sendJson(response, 400, { ok: false, error: '导出目录不能与原图文件夹相同，以免覆盖原图。' });
        return;
      }
      if (dirname(exportDir).toLowerCase() === exportDir.toLowerCase()) {
        sendJson(response, 400, { ok: false, error: '导出目录不能是磁盘根目录。' });
        return;
      }
      await mkdir(exportDir, { recursive: true });
      const images = Array.isArray(plan.images) ? plan.images : [];
      for (const item of images) {
        if (!item || typeof item.path !== 'string') {
          sendJson(response, 400, { ok: false, error: '导出计划包含无效的图像条目。' });
          return;
        }
        if (dirname(item.path).toLowerCase() !== folder.toLowerCase()) {
          sendJson(response, 400, { ok: false, error: '导出计划包含源文件夹之外的图像。' });
          return;
        }
        const extension = extname(item.name).toLowerCase();
        if (!IMAGE_EXTENSIONS.has(extension)) {
          sendJson(response, 400, { ok: false, error: `不支持的图像类型：${extension || '未知'}` });
          return;
        }
      }
      const safePlan = {
        ...plan,
        folder,
        exportDir,
        pptx: {
          ...(plan.pptx || {}),
          enabled: plan.pptx ? plan.pptx.enabled !== false : false,
        },
      };
      const result = await callHelperWithParams('export', safePlan, 1800000);
      const state = await readState();
      state.lastExport = {
        exportDir,
        pptxPath: result.pptxPath || '',
        at: new Date().toISOString(),
        count: (result.results || []).filter((r) => r.included).length,
      };
      await writeState(state);
      sendJson(response, 200, { ok: true, ...result });
      return;
    }

    if (route === 'POST /api/pick-folder') {
      if (process.platform !== 'win32') {
        sendJson(response, 400, {
          ok: false,
          error: '系统文件夹选择器仅在 Windows 上可用，请直接填写绝对路径。',
        });
        return;
      }
      if (!existsSync(pickerScript)) {
        sendJson(response, 500, { ok: false, error: '未找到系统文件夹选择脚本。' });
        return;
      }
      for (const entry of pickers.values()) {
        if (entry.status === 'waiting') {
          sendJson(response, 200, { ok: true, requestId: entry.requestId, reused: true });
          return;
        }
      }
      const requestId = randomUUID();
      const child = spawn(
        'powershell',
        ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', pickerScript],
        { windowsHide: true },
      );
      const entry = { requestId, status: 'waiting', path: '', error: '', child };
      pickers.set(requestId, entry);
      children.add(child);
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString();
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });
      child.on('error', () => {
        entry.status = 'error';
        entry.error = '无法启动系统文件夹选择器，请直接填写绝对路径。';
      });
      child.on('close', (code) => {
        children.delete(child);
        const value = stdout.trim();
        if (value && value !== '__CANCELLED__') {
          entry.status = 'done';
          entry.path = value;
        } else if (value === '__CANCELLED__') {
          entry.status = 'cancelled';
        } else {
          entry.status = 'error';
          entry.error =
            (stderr || '').trim().split('\n').slice(-2).join(' ') || `选择器退出码 ${code}`;
        }
      });
      sendJson(response, 200, { ok: true, requestId });
      return;
    }

    if (route === 'GET /api/pick-folder') {
      const requestId = url.searchParams.get('requestId') || '';
      const entry = pickers.get(requestId);
      if (!entry) {
        sendJson(response, 404, { ok: false, error: 'not_found' });
        return;
      }
      sendJson(response, 200, {
        ok: true,
        status: entry.status,
        path: entry.path,
        error: entry.error,
      });
      return;
    }

    if (route === 'POST /api/open-folder') {
      const body = await readJson(request);
      const target = typeof body?.path === 'string' ? body.path : '';
      const state = await readState();
      const last = state.lastExport;
      if (!target || !last || target.toLowerCase() !== String(last.exportDir).toLowerCase()) {
        sendJson(response, 400, { ok: false, error: '只能打开本应用最近一次导出所在的目录。' });
        return;
      }
      if (!existsSync(target)) {
        sendJson(response, 400, { ok: false, error: '导出目录不存在。' });
        return;
      }
      spawn('explorer.exe', [target], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      sendJson(response, 200, { ok: true });
      return;
    }

    sendJson(response, 404, { ok: false, error: 'not_found' });
  }

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('miniapp.runtime.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    for (const entry of pickers.values()) {
      if (entry.child) entry.child.kill();
    }
    for (const child of children) {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
    }
    children.clear();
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
 * @param {unknown} value
 * @returns {string}
 */
function normalizeFolder(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim().replace(/^"|"$/g, '');
  if (!trimmed) return '';
  const absolute = resolve(trimmed);
  try {
    if (!statSync(absolute).isDirectory()) return '';
  } catch {
    return '';
  }
  return absolute.replace(/[\\/]+$/, '');
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizePath(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim().replace(/^"|"$/g, '');
  if (!trimmed) return '';
  return resolve(trimmed).replace(/[\\/]+$/, '');
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {number} status
 * @param {unknown} payload
 */
function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(body);
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @returns {Promise<any>}
 */
function readJson(request) {
  return new Promise((resolvePromise, rejectPromise) => {
    let size = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        rejectPromise(new Error('请求体过大'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (!chunks.length) {
        resolvePromise({});
        return;
      }
      try {
        resolvePromise(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        rejectPromise(new Error('请求体不是合法的 JSON'));
      }
    });
    request.on('error', rejectPromise);
  });
}

/**
 * @param {import('node:http').Server} server
 * @param {string} host
 * @param {number} port
 */
function listen(server, host, port) {
  return new Promise((resolvePromise, rejectPromise) => {
    const onError = (error) => rejectPromise(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolvePromise(undefined);
    });
  });
}

/**
 * @param {import('node:http').Server} server
 */
function close(server) {
  return new Promise((resolvePromise) => {
    server.close(() => resolvePromise(undefined));
  });
}
