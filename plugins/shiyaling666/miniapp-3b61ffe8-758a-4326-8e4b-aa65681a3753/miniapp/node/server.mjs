// @ts-check
import { readFile, writeFile, mkdir, readdir, stat, rename, copyFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve, relative, dirname, isAbsolute } from 'node:path';
import { analyzeProject, LANGUAGE_LABELS } from './analyzer.mjs';
import { applyTeachingPlan } from './teach.mjs';

const PRESET_PROJECT = '';
const TEACH_WRITE_ENV = 'MINDMAP_TEACH_WRITE';
const EXPORT_DOWNLOADS_ENV = 'MINDMAP_EXPORT_DOWNLOADS';

function isEnabled(value) {
  if (value === true || value === 1) return true;
  const text = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  return text === '1' || text === 'true' || text === 'yes' || text === 'on';
}

// Writing into the user's source files and writing into the OS Downloads folder are
// opt-in. Both switches are off by default and can be turned on with an environment
// variable or with the settings file in the Mini App data directory.
async function readSettings(dataDir) {
  let file = {};
  try {
    const parsed = JSON.parse(await readFile(join(dataDir, 'settings.json'), 'utf8'));
    if (parsed && typeof parsed === 'object') file = parsed;
  } catch (error) { }
  return {
    teachWriteEnabled: isEnabled(file.teachWriteEnabled) || isEnabled(process.env[TEACH_WRITE_ENV]),
    exportToDownloads: isEnabled(file.exportToDownloads) || isEnabled(process.env[EXPORT_DOWNLOADS_ENV]),
    settingsPath: join(dataDir, 'settings.json')
  };
}

async function writeSettings(dataDir, patch) {
  const current = await readSettings(dataDir);
  const next = {
    teachWriteEnabled: typeof patch.teachWriteEnabled === 'boolean' ? patch.teachWriteEnabled : current.teachWriteEnabled,
    exportToDownloads: typeof patch.exportToDownloads === 'boolean' ? patch.exportToDownloads : current.exportToDownloads
  };
  await writeAtomic(join(dataDir, 'settings.json'), JSON.stringify(next, null, 2));
  return next;
}

// Never overwrite an existing file: add a numbered suffix instead.
async function uniquePath(target) {
  if ((await pathExists(target)) !== 'file') return target;
  const dot = target.lastIndexOf('.');
  const stem = dot > 0 ? target.slice(0, dot) : target;
  const ext = dot > 0 ? target.slice(dot) : '';
  for (let i = 2; i < 100; i++) {
    const candidate = stem + ' (' + i + ')' + ext;
    if ((await pathExists(candidate)) !== 'file') return candidate;
  }
  return stem + '-' + Date.now() + ext;
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  });
  response.end(body);
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 4 * 1024 * 1024) throw new Error('请求体过大');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    throw new Error('请求体不是合法 JSON');
  }
}

async function writeAtomic(filePath, content) {
  await mkdir(dirname(filePath), { recursive: true });
  const temp = filePath + '.tmp-' + Date.now() + '-' + Math.floor(Math.random() * 100000);
  await writeFile(temp, content, 'utf8');
  await rename(temp, filePath);
}

async function readState(dataDir) {
  try {
    const raw = await readFile(join(dataDir, 'state.json'), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch (error) { }
  return { recentProjects: [], lastProject: '' };
}

async function saveState(dataDir, state) {
  await writeAtomic(join(dataDir, 'state.json'), JSON.stringify(state, null, 2));
}

function normalizePath(input) {
  if (!input || typeof input !== 'string') return '';
  const trimmed = input.trim().replace(/^"|"$/g, '');
  if (!trimmed) return '';
  return resolve(trimmed);
}

function isInside(root, target) {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

async function downloadsFolder() {
  const base = join(homedir(), 'Downloads');
  const kind = await pathExists(base);
  return kind === 'dir' ? base : '';
}

async function pathExists(target) {
  try {
    const info = await stat(target);
    return info.isDirectory() ? 'dir' : 'file';
  } catch (error) {
    return null;
  }
}

function safeName(input) {
  return String(input || 'export').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120);
}

const ASCII_KIND_NAMES = { mindmap: 'mindmap', reading: 'reading-list', report: 'report' };

function asciiFileName(name, kind) {
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 ? name.slice(dot) : '';
  const stem = dot >= 0 ? name.slice(0, dot) : name;
  const known = ASCII_KIND_NAMES[kind];
  const base = known || stem.replace(/[^A-Za-z0-9._-]/g, '') || 'export';
  return base + ext;
}

export async function start(context) {
  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
  const dataDir = context.dataDir;
  await mkdir(dataDir, { recursive: true });
  const cache = new Map();

  async function getAnalysis(rootPath, options) {
    const key = rootPath + '|' + JSON.stringify(options || {});
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < 60000) return hit.value;
    const value = await analyzeProject(rootPath, options || {});
    cache.set(key, { at: Date.now(), value: value });
    return value;
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', 'http://miniapp.local');
    const path = url.pathname;
    try {
      if (request.method === 'GET' && (path === '/app.css' || path === '/app.js')) {
        const asset = path === '/app.css' ? 'app.css' : 'app.js';
        const content = await readFile(join(context.pluginRoot, 'miniapp/client', asset));
        response.writeHead(200, {
          'content-type': asset === 'app.css' ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8',
          'cache-control': 'no-store'
        });
        response.end(content);
        return;
      }
      if (request.method === 'GET' && (path === '/mindmap' || path === '/')) {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        response.end(clientEntry);
        return;
      }
      if (request.method === 'GET' && path === '/api/state') {
        const state = await readState(dataDir);
        const presetExists = (await pathExists(PRESET_PROJECT)) === 'dir';
        sendJson(response, 200, {
          presetPath: PRESET_PROJECT,
          presetExists: presetExists,
          recentProjects: state.recentProjects || [],
          lastProject: state.lastProject || (presetExists ? PRESET_PROJECT : ''),
          languages: LANGUAGE_LABELS
        });
        return;
      }
      if (request.method === 'GET' && path === '/api/settings') {
        const settings = await readSettings(dataDir);
        sendJson(response, 200, {
          teachWriteEnabled: settings.teachWriteEnabled,
          exportToDownloads: settings.exportToDownloads,
          settingsPath: settings.settingsPath,
          teachWriteEnv: TEACH_WRITE_ENV,
          exportDownloadsEnv: EXPORT_DOWNLOADS_ENV
        });
        return;
      }
      if (request.method === 'POST' && path === '/api/settings') {
        const body = await readBody(request);
        const next = await writeSettings(dataDir, body);
        sendJson(response, 200, {
          teachWriteEnabled: next.teachWriteEnabled,
          exportToDownloads: next.exportToDownloads,
          settingsPath: join(dataDir, 'settings.json')
        });
        return;
      }
      if (request.method === 'GET' && path === '/api/browse') {
        const target = normalizePath(url.searchParams.get('path'));
        if (!target || !isAbsolute(target)) { sendJson(response, 400, { error: '需要一个绝对路径' }); return; }
        const kind = await pathExists(target);
        if (kind !== 'dir') { sendJson(response, 404, { error: '目录不存在' }); return; }
        const entries = await readdir(target, { withFileTypes: true });
        const dirs = [];
        const files = [];
        for (const entry of entries) {
          if (entry.name.charAt(0) === '.') continue;
          if (entry.isDirectory()) dirs.push({ name: entry.name, path: join(target, entry.name) });
          else if (entry.isFile()) files.push({ name: entry.name, path: join(target, entry.name) });
        }
        dirs.sort((a, b) => a.name.localeCompare(b.name));
        files.sort((a, b) => a.name.localeCompare(b.name));
        sendJson(response, 200, {
          path: target,
          parent: target === dirname(target) ? '' : dirname(target),
          dirs: dirs.slice(0, 400),
          files: files.slice(0, 400)
        });
        return;
      }
      if (request.method === 'POST' && path === '/api/analyze') {
        const body = await readBody(request);
        const rootPath = normalizePath(body.path);
        if (!rootPath) { sendJson(response, 400, { error: '请填写工程目录' }); return; }
        const kind = await pathExists(rootPath);
        if (kind !== 'dir') { sendJson(response, 404, { error: '目录不存在或不可读：' + rootPath }); return; }
        const options = {
          focusFiles: Array.isArray(body.focusFiles) ? body.focusFiles : [],
          flow: typeof body.flow === 'string' ? body.flow : '',
          teaching: body.teaching || {}
        };
        const result = await getAnalysis(rootPath, options);
        const state = await readState(dataDir);
        const recent = [rootPath].concat((state.recentProjects || []).filter((p) => p !== rootPath)).slice(0, 8);
        state.recentProjects = recent;
        state.lastProject = rootPath;
        await saveState(dataDir, state);
        sendJson(response, 200, result);
        return;
      }
      if (request.method === 'POST' && path === '/api/teach/preview') {
        const body = await readBody(request);
        const rootPath = normalizePath(body.path);
        if (!rootPath) { sendJson(response, 400, { error: '请填写工程目录' }); return; }
        const kind = await pathExists(rootPath);
        if (kind !== 'dir') { sendJson(response, 404, { error: '目录不存在：' + rootPath }); return; }
        const options = body.options || {};
        const result = await getAnalysis(rootPath, { focusFiles: [], flow: '', teaching: options });
        const plan = result.teaching;
        sendJson(response, 200, {
          totals: plan.totals,
          files: plan.files.map((f) => ({
            file: f.file,
            blocks: f.blocks,
            addedLines: f.addedLines,
            header: f.header,
            samples: f.insertions.slice(0, 2).map((i) => ({ label: i.label, line: i.line, lines: i.lines }))
          }))
        });
        return;
      }
      if (request.method === 'POST' && path === '/api/teach/apply') {
        const body = await readBody(request);
        const settings = await readSettings(dataDir);
        if (!settings.teachWriteEnabled) {
          sendJson(response, 403, {
            error: '写回源文件默认关闭。请在「教学注释」区域点击「开启写回」，或设置环境变量 ' + TEACH_WRITE_ENV + '=1 后重启客户端。',
            code: 'TEACH_WRITE_DISABLED'
          });
          return;
        }
        if (!body.confirm) { sendJson(response, 400, { error: '需要确认后才能写入源文件' }); return; }
        const rootPath = normalizePath(body.path);
        if (!rootPath) { sendJson(response, 400, { error: '请填写工程目录' }); return; }
        const kind = await pathExists(rootPath);
        if (kind !== 'dir') { sendJson(response, 404, { error: '目录不存在：' + rootPath }); return; }
        const options = body.options || {};
        const result = await getAnalysis(rootPath, { focusFiles: [], flow: '', teaching: options });
        const plan = result.teaching;
        const backupId = 'b' + Date.now() + '-' + Math.floor(Math.random() * 1000);
        const backupDir = join(dataDir, 'backups', backupId);
        const changed = [];
        for (const entry of plan.files) {
          if (!entry.blocks) continue;
          const abs = join(rootPath, entry.file);
          let original = '';
          try { original = await readFile(abs, 'utf8'); } catch (error) { continue; }
          const next = applyTeachingPlan(original, entry);
          if (!next.applied || next.content === original) continue;
          const backupFile = join(backupDir, entry.file);
          await mkdir(dirname(backupFile), { recursive: true });
          await copyFile(abs, backupFile);
          await writeAtomic(abs, next.content);
          changed.push({ file: entry.file, addedLines: next.applied, lines: next.content.split(/\r\n|\r|\n/).length });
        }
        if (changed.length) {
          await mkdir(backupDir, { recursive: true });
          await writeAtomic(join(backupDir, 'manifest.json'), JSON.stringify({
            root: rootPath,
            createdAt: new Date().toISOString(),
            files: changed.map((c) => c.file)
          }, null, 2));
        }
        cache.clear();
        sendJson(response, 200, { backupId: changed.length ? backupId : '', changed: changed, totals: plan.totals });
        return;
      }
      if (request.method === 'POST' && path === '/api/teach/undo') {
        const body = await readBody(request);
        const backupId = String(body.backupId || '');
        if (!/^b\d{10,}-\d{1,6}$/.test(backupId)) {
          sendJson(response, 400, { error: '备份编号格式不正确' });
          return;
        }
        const backupRoot = join(dataDir, 'backups');
        const backupDir = join(backupRoot, backupId);
        if (!isInside(backupRoot, backupDir)) { sendJson(response, 400, { error: '非法备份路径' }); return; }
        let manifest = null;
        try { manifest = JSON.parse(await readFile(join(backupDir, 'manifest.json'), 'utf8')); }
        catch (error) { sendJson(response, 404, { error: '找不到该备份' }); return; }
        const root = normalizePath(manifest && manifest.root);
        if (!root || (await pathExists(root)) !== 'dir') {
          sendJson(response, 400, { error: '备份记录里的工程目录无效' });
          return;
        }
        const restored = [];
        for (const rel of manifest.files || []) {
          const source = join(backupDir, rel);
          const target = join(root, rel);
          if (!isInside(backupDir, source) || !isInside(root, target)) { continue; }
          try {
            await mkdir(dirname(target), { recursive: true });
            await copyFile(source, target);
            restored.push(rel);
          } catch (error) { }
        }
        cache.clear();
        sendJson(response, 200, { restored: restored });
        return;
      }
      if (request.method === 'POST' && path === '/api/export') {
        const body = await readBody(request);
        const content = typeof body.content === 'string' ? body.content : '';
        if (!content) { sendJson(response, 400, { error: '导出内容为空' }); return; }
        const requested = safeName(body.filename || 'export');
        const name = /\.(md|html|json|txt)$/i.test(requested) ? requested : requested + '.md';
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const fileName = stamp + '-' + name;
        const exportDir = join(dataDir, 'exports');
        await mkdir(exportDir, { recursive: true });
        await writeAtomic(join(exportDir, fileName), content);
        const dataPath = join(exportDir, fileName);
        let savedPath = '';
        let savedError = '';
        const settings = await readSettings(dataDir);
        if (!settings.exportToDownloads) {
          savedError = '未开启直写「下载」文件夹，文件只保存在 Mini App 数据目录';
        } else {
          const downloads = await downloadsFolder();
          if (!downloads) {
            savedError = '找不到「下载」文件夹';
          } else {
            try {
              const target = await uniquePath(join(downloads, name));
              await writeAtomic(target, content);
              savedPath = target;
            } catch (error) {
              savedError = String((error && error.message) || error);
            }
          }
        }
        sendJson(response, 200, {
          file: fileName,
          downloadName: name,
          kind: body.kind || 'md',
          downloadUrl: '/api/export/download?file=' + encodeURIComponent(fileName) + '&kind=' + encodeURIComponent(body.kind || 'md'),
          dataPath: dataPath,
          savedPath: savedPath,
          savedError: savedError,
          downloadsEnabled: settings.exportToDownloads,
          size: content.length
        });
        return;
      }
      if (request.method === 'GET' && path === '/api/export/view') {
        const fileName = safeName(url.searchParams.get('file'));
        if (!fileName) { sendJson(response, 400, { error: '缺少文件名' }); return; }
        const exportDir = join(dataDir, 'exports');
        const target = join(exportDir, fileName);
        if (!isInside(exportDir, target)) { sendJson(response, 400, { error: '非法路径' }); return; }
        let content = '';
        try { content = await readFile(target, 'utf8'); } catch (error) {
          sendJson(response, 404, { error: '文件不存在' }); return;
        }
        const type = fileName.endsWith('.html') ? 'text/html; charset=utf-8'
          : fileName.endsWith('.json') ? 'application/json; charset=utf-8'
            : 'text/markdown; charset=utf-8';
        response.writeHead(200, {
          'content-type': type,
          'cache-control': 'no-store',
          'content-security-policy': "default-src 'none'; sandbox",
          'x-content-type-options': 'nosniff'
        });
        response.end(content);
        return;
      }
      if (request.method === 'GET' && path === '/api/export/download') {
        const fileName = safeName(url.searchParams.get('file'));
        if (!fileName) { sendJson(response, 400, { error: '缺少文件名' }); return; }
        const exportDir = join(dataDir, 'exports');
        const target = join(exportDir, fileName);
        if (!isInside(exportDir, target)) { sendJson(response, 400, { error: '非法路径' }); return; }
        let content = '';
        try { content = await readFile(target, 'utf8'); } catch (error) {
          sendJson(response, 404, { error: '文件不存在' }); return;
        }
        const type = fileName.endsWith('.html') ? 'text/html; charset=utf-8'
          : fileName.endsWith('.json') ? 'application/json; charset=utf-8'
            : 'text/markdown; charset=utf-8';
        const cleanName = fileName.replace(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-/, '');
        const asciiName = asciiFileName(cleanName, url.searchParams.get('kind') || '');
        response.writeHead(200, {
          'content-type': type,
          'x-content-type-options': 'nosniff',
          'content-disposition': "attachment; filename=\"" + asciiName + "\"; filename*=UTF-8''" + encodeURIComponent(cleanName)
        });
        response.end(content);
        return;
      }
      sendJson(response, 404, { error: 'not_found' });
    } catch (error) {
      sendJson(response, 500, { error: String((error && error.message) || error) });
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
  context.logger.info('miniapp.runtime.listening');

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    cache.clear();
    disposal = new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    return disposal;
  };
  const onAbort = () => { void dispose().catch(() => undefined); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
