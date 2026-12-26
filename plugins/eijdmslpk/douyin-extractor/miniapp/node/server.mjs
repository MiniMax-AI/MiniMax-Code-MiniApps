import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { mkdir, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * 抖音无水印原视频提取面板 —— Node 服务。
 *
 * 数据通路: 本地 Python CLI (douyin_service.py) 负责 Playwright 取签名详情
 * 与 curl 断点续传下载; 页面只提交业务字段, 由本服务校验后映射到固定命令。
 *
 * 生命周期: 宿主关闭时 dispose() 会杀掉所有在跑的子进程 (解析与下载都在内),
 * 并在 2 秒内关掉 HTTP 服务; 不会留下孤儿 Python 或浏览器进程。
 *
 * 外部依赖 (本机已具备, 换机器需自行安装):
 *   - Python 3.10+ 且已安装 playwright 与 chromium
 *   - curl (Windows 自带 curl.exe)
 */

const PYTHON = process.env.DOUYIN_PYTHON || 'python';
const SERVICE = 'douyin_service.py';

/**
 * 视频输出目录。页面不能指定任意路径, 只能由环境变量或用户主目录推导。
 * 可用 DOUYIN_DOWNLOAD_DIR 覆盖, 默认写入 <用户主目录>/Downloads/douyin-extractor。
 */
const DOWNLOAD_DIR = process.env.DOUYIN_DOWNLOAD_DIR
  || join(homedir(), 'Downloads', 'douyin-extractor');

const ALLOWED_HOST = /(^|\.)(douyin\.com|iesdouyin\.com)$/i;
const URL_RE = /https?:\/\/[^\s\u4e00-\u9fff]+/g;
const TOKEN_RE = /^[a-f0-9]{16}$/;
const QUALITY_RE = /^q\d{1,3}$/;
const MAX_BODY = 64 * 1024;
const PARSE_TIMEOUT_MS = 120000;

const jobs = new Map();
/** 所有在跑的子进程: 解析与下载都登记进来, 宿主关闭时统一终止 */
const children = new Set();
/** 超时定时器: dispose 时一并清掉, 不留悬挂句柄 */
const timers = new Set();
let jobSeq = 0;

/**
 * @param {object} context MiniMax Code 注入的运行时上下文
 * @param {{ host: string, port: number }} context.listen 监听地址
 * @param {string} context.dataDir 私有状态目录
 * @param {string} context.pluginRoot 插件根目录
 * @param {{ info: Function, warn: Function, error: Function }} context.logger 日志接口
 * @param {AbortSignal} context.signal 宿主中止信号
 */
export async function start(context) {
  const sessionDir = join(context.dataDir, 'sessions');
  await mkdir(sessionDir, { recursive: true });
  await mkdir(DOWNLOAD_DIR, { recursive: true });

  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    handle(request, response, url, { context, sessionDir, clientEntry }).catch((error) => {
      context.logger.error('miniapp.request.failed');
      respondJson(response, 500, { error: '服务内部错误' });
    });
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
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    // 先终止子进程: 在途的解析/下载请求才会尽快结束, 否则关闭服务会一直等
    for (const child of children) killTree(child);
    children.clear();
    jobs.clear();
    disposal = new Promise((resolve, reject) => {
      let guard = null;
      server.close((error) => {
        if (guard) { clearTimeout(guard); timers.delete(guard); }
        if (error) reject(error); else resolve();
      });
      // 空闲连接先关掉; 剩下的用兜底定时器强制断开, 保证 dispose 不超过 2 秒
      server.closeIdleConnections?.();
      guard = setTimeout(() => { server.closeAllConnections?.(); }, 1500);
      guard.unref?.();
      timers.add(guard);
    });
    return disposal;
  };
  const onAbort = () => { void dispose().catch(() => undefined); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

/**
 * 终止子进程及其子孙。Windows 上 Python 派生的浏览器不会随父进程退出,
 * 所以用 taskkill /T 整棵树一起收掉。
 */
function killTree(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  if (process.platform === 'win32' && child.pid) {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      return;
    } catch { /* ignore */ }
  }
  try { child.kill(); } catch { /* ignore */ }
}

async function handle(request, response, url, deps) {
  const { context, sessionDir, clientEntry } = deps;
  const path = url.pathname;

  if (request.method === 'GET' && (path === '/dashboard' || path === '/')) {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(clientEntry);
    return;
  }

  if (request.method === 'GET' && path === '/api/health') {
    respondJson(response, 200, {
      ok: true,
      python: PYTHON,
      downloadDir: DOWNLOAD_DIR,
      activeChildren: children.size,
    });
    return;
  }

  if (request.method === 'POST' && path === '/api/parse') {
    const body = await readJson(request);
    const raw = typeof body?.url === 'string' ? body.url : '';
    const link = pickDouyinUrl(raw);
    if (!link) {
      respondJson(response, 400, { error: '请填写有效的抖音作品链接或分享文案' });
      return;
    }
    const result = await runParse(link, sessionDir, context);
    if (!result.ok) {
      respondJson(response, 502, {
        error: result.error || '解析失败',
        kind: result.kind || 'unknown',
        kindLabel: result.kindLabel,
        snapshot: result.snapshot || null,
      });
      return;
    }
    respondJson(response, 200, result);
    return;
  }

  if (request.method === 'POST' && path === '/api/download-images') {
    const body = await readJson(request);
    const token = typeof body?.token === 'string' ? body.token : '';
    const outDir = resolveOutDir(body?.outDir);
    if (!TOKEN_RE.test(token)) {
      respondJson(response, 400, { error: '下载参数无效，请重新解析' });
      return;
    }
    const jobId = `j${++jobSeq}`;
    const job = { id: jobId, state: 'running', got: 0, total: 0, message: '准备下载…' };
    jobs.set(jobId, job);
    startServiceJob(job, ['download-images', token, '--session-dir', sessionDir,
      '--out', outDir], context, 'images');
    respondJson(response, 202, { jobId });
    return;
  }

  if (request.method === 'POST' && path === '/api/download-all') {
    const body = await readJson(request);
    const token = typeof body?.token === 'string' ? body.token : '';
    const qualityId = typeof body?.qualityId === 'string' ? body.qualityId : '';
    const outDir = resolveOutDir(body?.outDir);
    if (!TOKEN_RE.test(token)) {
      respondJson(response, 400, { error: '下载参数无效，请重新解析' });
      return;
    }
    // qualityId 留空表示使用默认清晰度; 非空时必须匹配 QUALITY_RE,
    // 非法值直接返回 400, 避免静默回退到默认清晰度。
    if (qualityId && !QUALITY_RE.test(qualityId)) {
      respondJson(response, 400, { error: '清晰度参数无效，请重新解析' });
      return;
    }
    const jobId = `j${++jobSeq}`;
    const job = { id: jobId, state: 'running', got: 0, total: 0, message: '准备下载…' };
    jobs.set(jobId, job);
    startServiceJob(job, ['download-all', token, ...(qualityId ? [qualityId] : []),
      '--session-dir', sessionDir, '--out', outDir], context, 'all');
    respondJson(response, 202, { jobId });
    return;
  }

  if (request.method === 'POST' && path === '/api/download') {
    const body = await readJson(request);
    const token = typeof body?.token === 'string' ? body.token : '';
    const qualityId = typeof body?.qualityId === 'string' ? body.qualityId : '';
    const outDir = resolveOutDir(body?.outDir);
    if (!TOKEN_RE.test(token) || !QUALITY_RE.test(qualityId)) {
      respondJson(response, 400, { error: '下载参数无效，请重新解析' });
      return;
    }
    const jobId = `j${++jobSeq}`;
    const job = { id: jobId, state: 'running', got: 0, total: 0, message: '准备下载…' };
    jobs.set(jobId, job);
    startServiceJob(job, ['download', token, qualityId, '--session-dir', sessionDir,
      '--out', outDir], context, 'video');
    respondJson(response, 202, { jobId });
    return;
  }

  if (request.method === 'GET' && path === '/api/progress') {
    const jobId = url.searchParams.get('jobId') ?? '';
    const job = jobs.get(jobId);
    if (!job) {
      respondJson(response, 404, { error: '任务不存在' });
      return;
    }
    respondJson(response, 200, job);
    return;
  }

  if (request.method === 'GET' && path === '/api/files') {
    const files = await listFiles(DOWNLOAD_DIR);
    respondJson(response, 200, { dir: DOWNLOAD_DIR, files });
    return;
  }

  respondJson(response, 404, { error: 'not_found' });
}

function pickDouyinUrl(raw) {
  const text = String(raw ?? '').slice(0, 4000);
  const matches = text.match(URL_RE) ?? [];
  for (const candidate of matches) {
    const clean = candidate.replace(/[.,;!?)\]}'"]+$/, '');
    let parsed;
    try {
      parsed = new URL(clean);
    } catch {
      continue;
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      if (ALLOWED_HOST.test(parsed.hostname)) return clean;
    }
  }
  return null;
}

function resolveOutDir(candidate) {
  if (candidate === 'session') return DOWNLOAD_DIR;
  return DOWNLOAD_DIR;
}

function runParse(link, sessionDir, context) {
  return new Promise((resolve) => {
    const child = spawn(PYTHON, [SERVICE, 'parse', link, '--session-dir', sessionDir], {
      cwd: join(context.pluginRoot, 'miniapp/node'),
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
    });
    // 登记到全局: 宿主关闭时解析进程也要被终止
    children.add(child);
    const timer = setTimeout(() => { killTree(child); }, PARSE_TIMEOUT_MS);
    timers.add(timer);
    const release = () => {
      clearTimeout(timer);
      timers.delete(timer);
      children.delete(child);
    };

    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('error', () => {
      release();
      resolve({ ok: false, error: '无法启动 Python，请确认已安装 Python 与 playwright' });
    });
    child.on('close', (code) => {
      release();
      const line = out.trim().split(/\r?\n/).filter(Boolean).pop() ?? '';
      let parsed = null;
      try { parsed = JSON.parse(line); } catch { parsed = null; }
      if (parsed && parsed.ok) {
        resolve(parsed);
        return;
      }
      const message = parsed?.error
        || (code === 0 ? '解析失败' : '解析失败，请确认链接有效')
        || '解析失败';
      if (err && !parsed) context.logger.warn('miniapp.parse.stderr');
      // 作品类型判定失败时, 把类型与字段快照一起回传, 页面据此展示排查信息
      resolve({
        ok: false,
        error: message,
        kind: parsed?.kind || 'unknown',
        kindLabel: parsed?.kindLabel,
        snapshot: parsed?.snapshot || null,
      });
    });
  });
}

/**
 * 统一的取件任务执行器: spawn douyin_service.py 并把 NDJSON 事件汇总成任务状态。
 *
 * mode:
 *   'video'  视频档位下载 (字节进度)
 *   'images' 图文原图 + 实况动态 (条目进度)
 *   'all'    按作品类型自动分发 (mixed 时视频与图片两段进度)
 */
function startServiceJob(job, args, context, mode) {
  const child = spawn(
    PYTHON,
    [SERVICE, ...args],
    {
      cwd: join(context.pluginRoot, 'miniapp/node'),
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
    },
  );
  children.add(child);
  job.child = child;
  job.paths = [];
  job.unit = mode === 'images' ? 'items' : 'bytes';

  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (event.type === 'progress') {
        job.got = event.got ?? 0;
        job.total = event.total ?? 0;
        if (event.unit === 'items') {
          job.unit = 'items';
          job.message = `已下载 ${job.got}/${job.total} 项`;
        } else {
          job.unit = 'bytes';
          job.message = '下载中…';
        }
      } else if (event.type === 'done') {
        if (Array.isArray(event.paths)) {
          job.paths = job.paths.concat(event.paths);
          job.got = event.count ?? job.got;
          job.total = event.total ?? job.got;
          job.label = event.label;
          job.manifest = event.manifest;
          job.path = job.paths[0];
          if (mode !== 'all') job.state = 'done';
          job.message = `已保存 ${event.count ?? 0} 个文件`;
        } else {
          job.path = event.path;
          if (event.path) job.paths = job.paths.concat([event.path]);
          job.got = event.bytes ?? job.got;
          job.total = event.total ?? job.got;
          job.label = event.label;
          job.width = event.width;
          job.height = event.height;
          job.reused = event.reused === true;
          if (mode !== 'all') job.state = 'done';
          job.message = job.reused ? '文件已存在，未重复下载' : '下载完成';
        }
      } else if (event.type === 'error') {
        job.state = 'error';
        job.message = event.message || '下载失败';
      }
    }
  });

  child.stderr.on('data', () => {
    context.logger.warn(`miniapp.${mode}.stderr`);
  });

  child.on('error', () => {
    children.delete(child);
    job.state = 'error';
    job.message = '无法启动 Python 下载进程';
  });

  child.on('close', (code) => {
    children.delete(child);
    job.child = undefined;
    if (job.state === 'running') {
      if (code === 0) {
        job.state = 'done';
        job.message = job.paths?.length ? `已保存 ${job.paths.length} 个文件` : '下载完成';
      } else {
        job.state = 'error';
        job.message = '下载未完成，可重试续传';
      }
    }
  });
}

async function listFiles(dir) {
  let names = [];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const result = [];
  for (const name of names) {
    const lower = name.toLowerCase();
    if (!lower.endsWith('.mp4') && !lower.endsWith('.jpg') && !lower.endsWith('.jpeg')
        && !lower.endsWith('.webp') && !lower.endsWith('.png')
        && !lower.endsWith('.txt')) continue;   // .txt 是取件清单
    const full = join(dir, name);
    try {
      const info = await stat(full);
      result.push({ name, size: info.size, mtime: info.mtimeMs });
    } catch {
      /* skip */
    }
  }
  result.sort((a, b) => b.mtime - a.mtime);
  return result.slice(0, 30);
}

async function readJson(request) {
  return new Promise((resolve) => {
    let size = 0;
    let raw = '';
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        request.destroy();
        return;
      }
      raw += chunk;
    });
    request.on('end', () => {
      try {
        resolve(JSON.parse(raw || '{}'));
      } catch {
        resolve(null);
      }
    });
    request.on('error', () => resolve(null));
  });
}

function respondJson(response, status, payload) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(payload));
}
