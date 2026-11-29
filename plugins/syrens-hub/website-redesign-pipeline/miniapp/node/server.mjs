// 官网页面改版流水线 · Node 运行时
// 一个进程同时是：静态站构建器 + 自检编排器 + Agent 调用方 + 产物服务
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

import { DIRECTIONS, findSiteRoot, readRootTokens, readSectionOutline, saveSiteRoot } from './pipeline/site.mjs';
import { KEY_TOKENS } from './pipeline/config.mjs';
import { runPipeline, readRunRecord } from './pipeline/run.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT = path.join(HERE, '..', 'client', 'index.html');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

const json = (res, code, body) => {
  const text = JSON.stringify(body);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) });
  res.end(text);
};

const readBody = (req) =>
  new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 2_000_000) reject(new Error('请求体过大'));
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error('请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });

export async function start(context) {
  const dataDir = context.dataDir;
  fs.mkdirSync(dataDir, { recursive: true });
  const indexFile = path.join(dataDir, 'runs.json');
  const live = new Map(); // runId → { record, controller }

  const readIndex = () => {
    try {
      return fs.existsSync(indexFile) ? JSON.parse(fs.readFileSync(indexFile, 'utf8')) : [];
    } catch {
      return [];
    }
  };
  const writeIndex = (list) => {
    const tmp = `${indexFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(list.slice(0, 50), null, 2));
    fs.renameSync(tmp, indexFile);
  };

  const siteRoot = () => findSiteRoot(context.pluginRoot, dataDir, HERE);

  const currentState = () => {
    const root = siteRoot();
    const dir = DIRECTIONS[Object.keys(DIRECTIONS)[0]];
    const state = {
      siteRoot: root,
      siteFound: !!root,
      pluginRoot: context.pluginRoot,
      cwd: process.cwd(),
      directions: Object.values(DIRECTIONS),
      keyTokens: KEY_TOKENS,
      tokens: {},
      sections: [],
      history: readIndex(),
    };
    if (root) {
      try {
        const raw = readRootTokens(fs.readFileSync(path.join(root, dir.css), 'utf8'));
        // 键带上 -- 前缀，和用户在「其他 token」里写的写法一致
        state.tokens = Object.fromEntries(Object.entries(raw).map(([k, v]) => [`--${k}`, v]));
      } catch { /* 站点文件缺失时留空 */ }
      try {
        state.sections = readSectionOutline(fs.readFileSync(path.join(root, dir.entry), 'utf8'));
      } catch { /* 同上 */ }
    }
    return state;
  };

  const serveFile = (res, file, download) => {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      json(res, 404, { error: 'not_found' });
      return;
    }
    const stat = fs.statSync(file);
    const headers = { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'content-length': stat.size };
    if (download) headers['content-disposition'] = `attachment; filename="${encodeURIComponent(path.basename(file))}"`;
    res.writeHead(200, headers);
    fs.createReadStream(file).pipe(res);
  };

  // 只允许访问运行目录内的文件
  const safeJoin = (base, rel) => {
    const target = path.resolve(base, rel || '');
    if (target !== base && !target.startsWith(base + path.sep)) return null;
    return target;
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://miniapp.local');
    const pathname = decodeURIComponent(url.pathname);
    try {
      if (req.method === 'GET' && pathname === '/dashboard') {
        const html = fs.readFileSync(CLIENT);
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': html.length });
        res.end(html);
        return;
      }
      if (req.method === 'GET' && pathname === '/api/state') {
        json(res, 200, currentState());
        return;
      }
      if (req.method === 'POST' && pathname === '/api/site') {
        const body = await readBody(req);
        const root = String(body.siteRoot ?? '').trim();
        if (!root || !fs.existsSync(path.join(root, 'assets/css/site-c.css'))) {
          json(res, 400, { error: 'invalid_site_root', message: '该目录下找不到 assets/css/site-c.css' });
          return;
        }
        saveSiteRoot(dataDir, root);
        json(res, 200, currentState());
        return;
      }
      if (req.method === 'POST' && pathname === '/api/run') {
        const body = await readBody(req);
        const root = siteRoot();
        if (!root) {
          json(res, 400, { error: 'site_not_found', message: '没有找到站点目录，请先设置站点路径' });
          return;
        }
        const input = {
          direction: DIRECTIONS[body.direction] ? body.direction : Object.keys(DIRECTIONS)[0],
          designNote: String(body.designNote ?? '').slice(0, 2000),
          tokens: body.tokens && typeof body.tokens === 'object' ? body.tokens : {},
          sectionOrder: Array.isArray(body.sectionOrder) ? body.sectionOrder.slice(0, 20) : [],
          icp: String(body.icp ?? '').trim().slice(0, 80),
        };
        const controller = new AbortController();
        const onAbort = () => controller.abort();
        context.signal.addEventListener('abort', onAbort, { once: true });
        const runId = `run-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-${input.direction}`;
        const promise = runPipeline({
          context,
          siteRoot: root,
          input,
          runId,
          onStep: (record) => {
            live.set(record.runId, { record, controller });
          },
        });
        promise.then((record) => {
          context.signal.removeEventListener('abort', onAbort);
          const list = readIndex().filter((r) => r.runId !== record.runId);
          list.unshift({
            runId: record.runId,
            runDir: record.runDir,
            status: record.status,
            startedAt: record.startedAt,
            finishedAt: record.finishedAt ?? null,
            gate: record.gate?.ok ?? false,
            reasons: record.gate?.reasons ?? [],
            zip: record.artifacts?.zip ?? null,
          });
          writeIndex(list);
        });
        json(res, 202, { accepted: true, runId });
        return;
      }
      if (req.method === 'GET' && pathname === '/api/runs') {
        json(res, 200, { runs: readIndex() });
        return;
      }
      if (req.method === 'GET' && pathname.startsWith('/api/run/')) {
        const runId = pathname.slice('/api/run/'.length);
        const root = siteRoot();
        if (!root) {
          json(res, 404, { error: 'site_not_found' });
          return;
        }
        const liveRun = live.get(runId);
        if (liveRun?.record) {
          json(res, 200, liveRun.record);
          return;
        }
        const record = readRunRecord(path.join(root, '.design/runs', runId));
        if (!record) {
          json(res, 404, { error: 'not_found' });
          return;
        }
        json(res, 200, record);
        return;
      }
      if (req.method === 'GET' && pathname.startsWith('/preview/')) {
        const rest = pathname.slice('/preview/'.length).split('/');
        const runId = rest.shift();
        const root = siteRoot();
        if (!root) {
          json(res, 404, { error: 'site_not_found' });
          return;
        }
        const runDir = path.join(root, '.design/runs', runId);
        const file = safeJoin(path.join(runDir, 'website'), rest.join('/') || 'index.html');
        if (!file) {
          json(res, 400, { error: 'invalid_path' });
          return;
        }
        serveFile(res, file, false);
        return;
      }
      if (req.method === 'GET' && pathname.startsWith('/api/file/')) {
        const rest = pathname.slice('/api/file/'.length).split('/');
        const runId = rest.shift();
        const root = siteRoot();
        if (!root) {
          json(res, 404, { error: 'site_not_found' });
          return;
        }
        const file = safeJoin(path.join(root, '.design/runs', runId), rest.join('/'));
        if (!file) {
          json(res, 400, { error: 'invalid_path' });
          return;
        }
        serveFile(res, file, url.searchParams.get('download') === '1');
        return;
      }
      json(res, 404, { error: 'not_found' });
    } catch (error) {
      json(res, 500, { error: 'server_error', message: error.message });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(context.listen.port, context.listen.host, resolve);
  });
  context.logger.info('miniapp.pipeline.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    for (const entry of live.values()) entry.controller?.abort();
    live.clear();
    await new Promise((resolve) => server.close(resolve));
  };
  context.signal.addEventListener('abort', () => void dispose(), { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
