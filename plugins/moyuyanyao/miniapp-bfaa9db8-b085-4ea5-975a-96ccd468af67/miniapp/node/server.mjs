import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

import { Engine, DEFAULT_PROFILE, computeTarget, pickAiScale, TARGETS } from './lib/engine.mjs';
import { Library } from './lib/library.mjs';
import { Jobs } from './lib/jobs.mjs';
import { Store } from './lib/store.mjs';
import { analyzeRgb } from './lib/metrics.mjs';
import { measureConsistency } from './lib/channels.mjs';
import { resetToolCache } from './lib/util.mjs';

const VIDEO_EXT = new Set(['.mp4', '.mov', '.mkv', '.avi', '.webm', '.flv', '.m4v', '.ts']);

export async function start(context) {
  const store = new Store(context.dataDir);
  await store.init();

  const settings = await store.readJson('settings.json', {
    ffmpeg: '', ffprobe: '', externalEngineDir: '',
  });

  const tools = { ffmpeg: settings.ffmpeg || undefined, ffprobe: settings.ffprobe || undefined };
  const engine = new Engine(context.pluginRoot, context.dataDir, tools);
  if (settings.externalEngineDir) engine.setExternalEngine(settings.externalEngineDir);

  const home = homedir();
  const defaultRoots = [
    { path: join(home, 'Desktop'), label: '桌面', addedAt: Date.now() },
    { path: join(home, 'Documents'), label: '文档', addedAt: Date.now() },
  ].filter((root) => existsSync(root.path));

  const library = new Library(store);
  await library.init(defaultRoots);
  const jobs = new Jobs(store, library, engine, tools);
  await jobs.init();

  const clients = new Set();
  const broadcast = (event, data) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of clients) {
      try {
        client.write(payload);
      } catch {
        clients.delete(client);
      }
    }
  };

  jobs.on('update', (payload) => broadcast('update', payload));
  library.on('change', (payload) => broadcast('update', payload));

  const clientDir = join(context.pluginRoot, 'miniapp/client');
  const assets = new Map();

  async function asset(name) {
    if (!assets.has(name)) {
      assets.set(name, await readFile(join(clientDir, name)));
    }
    return assets.get(name);
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const path = url.pathname;

    try {
      if (request.method === 'GET' && (path === '/dashboard' || path === '/')) {
        const html = await asset('index.html');
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        response.end(html);
        return;
      }
      if (request.method === 'GET' && path === '/app.js') {
        response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
        response.end(await asset('app.js'));
        return;
      }
      if (request.method === 'GET' && path === '/styles.css') {
        response.writeHead(200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-store' });
        response.end(await asset('styles.css'));
        return;
      }

      if (path === '/api/events') {
        response.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        response.write(': connected\n\n');
        clients.add(response);
        request.on('close', () => clients.delete(response));
        return;
      }

      if (path.startsWith('/api/frame/') && request.method === 'GET') {
        const key = decodeURIComponent(path.slice('/api/frame/'.length));
        const target = join(store.frameDir, key);
        if (!existsSync(target)) {
          response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify({ error: 'not_found' }));
          return;
        }
        const bytes = await readFile(target);
        response.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=600' });
        response.end(bytes);
        return;
      }

      if (path.startsWith('/api/')) {
        const body = request.method === 'POST' || request.method === 'PUT'
          ? await readJsonBody(request)
          : {};
        const result = await handleApi(path, request.method, url, body, {
          store, library, jobs, engine, tools, settings, broadcast,
        });
        if (result === undefined) {
          response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify({ error: 'not_found' }));
          return;
        }
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        response.end(JSON.stringify(result));
        return;
      }

      response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: 'not_found' }));
    } catch (error) {
      response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: error.message || 'server_error' }));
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

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    for (const client of clients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    clients.clear();
    await new Promise((resolve) => server.close(() => resolve()));
  };
  const onAbort = () => { void dispose(); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

async function readJsonBody(request) {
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
  } catch {
    throw new Error('请求体不是合法 JSON');
  }
}

async function handleApi(path, method, url, body, ctx) {
  const { store, library, jobs, engine, tools, settings, broadcast } = ctx;

  if (path === '/api/bootstrap' && method === 'GET') {
    return {
      roots: library.listRoots(),
      files: library.listFiles(),
      profiles: jobs.listProfiles(),
      jobs: jobs.listJobs(),
      engine: await engine.status(),
      settings,
      defaults: {
        targets: TARGETS,
        profile: DEFAULT_PROFILE,
        defaultOutputRoot: settings.outputRoot || DEFAULT_PROFILE.outputRoot,
      },
    };
  }

  if (path === '/api/roots' && method === 'POST') {
    const root = await library.addRoot(body.path);
    broadcast('update', { type: 'roots' });
    return { root };
  }

  if (path.startsWith('/api/roots/') && method === 'DELETE') {
    const id = path.split('/').pop();
    await library.removeRoot(id);
    broadcast('update', { type: 'roots' });
    return { ok: true };
  }

  if (path === '/api/scan' && method === 'POST') {
    const result = await library.scan();
    broadcast('update', { type: 'files' });
    return { ...result, files: library.listFiles() };
  }

  if (path === '/api/files' && method === 'GET') {
    return { files: library.listFiles() };
  }

  if (path === '/api/profiles' && method === 'POST') {
    const profile = await jobs.saveProfile(body.profile || {});
    return { profile };
  }

  if (path.startsWith('/api/profiles/') && method === 'DELETE') {
    await jobs.deleteProfile(path.split('/').pop());
    return { ok: true };
  }

  if (path === '/api/jobs' && method === 'GET') {
    return { jobs: jobs.listJobs() };
  }

  if (path === '/api/jobs' && method === 'POST') {
    const job = await jobs.createJob({
      fileIds: body.fileIds || [],
      profile: body.profile,
      outputRoot: body.outputRoot,
    });
    return { job };
  }

  if (path.endsWith('/cancel') && path.startsWith('/api/jobs/') && method === 'POST') {
    jobs.cancelJob(path.split('/')[3]);
    return { ok: true };
  }

  if (path === '/api/history' && method === 'GET') {
    return { history: await store.readRecords('history.jsonl') };
  }

  if (path === '/api/settings' && method === 'POST') {
    const next = {
      ...settings,
      ffmpeg: body.ffmpeg ?? settings.ffmpeg,
      ffprobe: body.ffprobe ?? settings.ffprobe,
      externalEngineDir: body.externalEngineDir ?? settings.externalEngineDir,
      outputRoot: body.outputRoot ?? settings.outputRoot,
    };
    await store.writeJson('settings.json', next);
    Object.assign(settings, next);
    resetToolCache();
    ctx.tools.ffmpeg = next.ffmpeg || undefined;
    ctx.tools.ffprobe = next.ffprobe || undefined;
    engine.setExternalEngine(next.externalEngineDir);
    broadcast('update', { type: 'settings' });
    return { settings: next, engine: await engine.status() };
  }

  if (path === '/api/compare' && method === 'POST') {
    return buildCompare(body, ctx);
  }

  return undefined;
}

async function buildCompare(body, ctx) {
  const { store, library, engine, tools } = ctx;
  const file = library.getFile(body.fileId);
  if (!file) throw new Error('文件不存在');
  const profile = { ...DEFAULT_PROFILE, ...(body.profile || {}) };
  profile.keep = { ...DEFAULT_PROFILE.keep, ...(body.profile?.keep || {}) };
  profile.sharpen = { ...DEFAULT_PROFILE.sharpen, ...(body.profile?.sharpen || {}) };
  profile.audio = { ...DEFAULT_PROFILE.audio, ...(body.profile?.audio || {}) };

  const meta = await library.refreshMeta(file.id, tools);
  if (meta.error) throw new Error(`无法读取视频信息：${meta.error}`);
  const target = computeTarget(meta, profile);
  const timestamp = Math.max(0, Math.min(meta.duration || 0, Number(body.t) || 0));

  const workDir = join(store.workDir, 'compare', `${file.id}-${Date.now()}`);
  await mkdirSafe(workDir);

  const nativePng = join(workDir, 'src.png');
  await engine.extractFrame(file.path, timestamp, nativePng, tools);

  const refPng = join(workDir, 'reference.png');
  const sharpPng = join(workDir, 'sharp.png');
  await engine.renderVariant(nativePng, refPng, { ...target, algo: profile.fastAlgo }, tools);
  await engine.renderVariant(nativePng, sharpPng, { ...target, algo: profile.fastAlgo, sharpen: profile.sharpen }, tools);

  const frames = {};
  const metrics = {};
  const ssim = {};

  const register = async (variant, pngPath) => {
    const key = `${variant}_${file.id}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.png`;
    const dest = join(store.frameDir, key);
    await copyFile(pngPath, dest);
    const raw = await engine.toRaw(pngPath, join(workDir, `${variant}.raw`), tools);
    frames[variant] = { key, width: target.width, height: target.height };
    metrics[variant] = analyzeRgb(raw, target.width, target.height);
    return raw;
  };

  await register('reference', refPng);
  await register('sharp', sharpPng);
  ssim.sharp = await measureConsistency(refPng, sharpPng, tools);

  let aiAvailable = false;
  let verification = null;
  let aiModel = null;
  let aiScale = null;
  try {
    const status = await engine.status();
    if (!status.available) throw new Error('AI 引擎不可用');
    aiScale = pickAiScale(meta, target, profile);
    const srPng = join(workDir, 'sr.png');
    await engine.superResolve(nativePng, srPng, { model: profile.aiModel, scale: aiScale });
    const aiPng = join(workDir, 'ai.png');
    await engine.renderVariant(srPng, aiPng, { ...target, algo: 'lanczos' }, tools);
    await register('ai', aiPng);
    verification = await engine.verifySuperFrame(nativePng, srPng, workDir, tools, undefined, {
      minSsim: profile.minSsim,
      model: profile.aiModel,
    });
    ssim.ai = await measureConsistency(refPng, aiPng, tools);
    aiModel = profile.aiModel;
    aiAvailable = true;
  } catch (error) {
    verification = { ok: false, reason: error.message };
  }

  await rmSafe(workDir);

  return {
    file: {
      id: file.id, name: file.name, path: file.path, relPath: file.relPath,
      width: meta.displayWidth, height: meta.displayHeight, duration: meta.duration,
      fps: meta.fps, codec: meta.videoCodec, rotation: meta.rotation,
    },
    target,
    timestamp,
    frames,
    metrics,
    ssim,
    ai: { available: aiAvailable, model: aiModel, scale: aiScale, verification },
    profile: {
      target: profile.target, channel: profile.channel, fastAlgo: profile.fastAlgo,
      sharpen: profile.sharpen, aiModel: profile.aiModel, aiScale: profile.aiScale,
    },
  };
}

async function mkdirSafe(dir) {
  const { mkdir } = await import('node:fs/promises');
  await mkdir(dir, { recursive: true });
}

async function rmSafe(dir) {
  const { rm } = await import('node:fs/promises');
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}

async function copyFile(from, to) {
  const { copyFile: copy } = await import('node:fs/promises');
  await copy(from, to);
}
