/**
 * Node 入口：承载 HTTP 路由、静态页面与领域服务。
 *
 * 约定：
 * - 只绑定 context.listen 的端口，交给 Host 的鉴权守卫处理；
 * - 所有业务写操作都走 service 这一条路径，提交成功后才返回快照；
 * - Host 保留的内部路径前缀不使用（见 Host 约定）。
 */
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { openDatabase } from './db.mjs';
import { createService, HttpError } from './service.mjs';

const MAX_BODY_BYTES = 64 * 1024;
// 导入整份备份的 JSON 会比单条写入大，单独放宽到 2 MB
const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

/** 单条条目的路由：/api/items/:id 与 /api/items/:id/status */
const ITEM_ROUTE = /^\/api\/items\/([^/]+)$/;
const STATUS_ROUTE = /^\/api\/items\/([^/]+)\/status$/;

/**
 * @param {{ pluginRoot: string, dataDir: string, listen: { host: string, port: number }, signal: AbortSignal, logger: { info: Function, error: Function } }} context
 */
export async function start(context) {
  const clientRoot = join(context.pluginRoot, 'miniapp/client');
  // 客户端文件在启动时读入内存：运行时不会热读源文件，改完代码需要重新 publish
  const [indexHtml, appCss, appJs] = await Promise.all([
    readFile(join(clientRoot, 'index.html')),
    readFile(join(clientRoot, 'app.css')),
    readFile(join(clientRoot, 'app.js')),
  ]);

  const handle = await openDatabase(context.dataDir);
  const service = createService(handle);

  const server = createServer((request, response) => {
    handleRequest(request, response, { service, indexHtml, appCss, appJs }).catch((error) => {
      if (error instanceof HttpError) {
        // 业务/校验错误（400、404、413 等）按原状态码和提示返回，只有真正的异常才回落为 500
        if (!response.headersSent) sendJson(response, error.status, { error: error.code, message: error.message });
        else response.end();
        return;
      }
      context.logger.error('miniapp.request.failed', { message: String(error?.message ?? error) });
      if (!response.headersSent) sendJson(response, 500, { error: 'internal_error', message: '服务出了点问题，请重试。' });
      else response.end();
    });
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('miniapp.runtime.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    handle.db.close();
    await close(server);
  };
  const onAbort = () => {
    void dispose().catch(() => undefined);
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

/** 路由分发 */
async function handleRequest(request, response, deps) {
  const url = new URL(request.url ?? '/', 'http://miniapp.local');
  const { pathname } = url;
  const method = request.method ?? 'GET';

  // ---------- 静态资源与页面 ----------
  if (method === 'GET' && pathname === '/app.css') {
    sendBuffer(response, 200, deps.appCss, 'text/css; charset=utf-8');
    return;
  }
  if (method === 'GET' && pathname === '/app.js') {
    sendBuffer(response, 200, deps.appJs, 'text/javascript; charset=utf-8');
    return;
  }
  if (method === 'GET' && (pathname === '/' || pathname === '/dashboard' || pathname === '/index.html')) {
    sendBuffer(response, 200, deps.indexHtml, 'text/html; charset=utf-8');
    return;
  }

  // ---------- 只读接口 ----------
  if (method === 'GET' && pathname === '/api/snapshot') {
    sendJson(response, 200, deps.service.getSnapshot());
    return;
  }
  if (method === 'GET' && pathname === '/api/export.json') {
    sendDownload(response, deps.service.exportJson(), 'application/json; charset=utf-8', '需求管理面板');
    return;
  }
  if (method === 'GET' && pathname === '/api/export.md') {
    sendDownload(response, deps.service.exportMarkdown(), 'text/markdown; charset=utf-8', '需求管理面板');
    return;
  }

  // ---------- 导入 ----------
  // 读回导出的 JSON，按 id 合并：同 id 覆盖更新，新 id 追加；整批在一个事务里提交
  if (method === 'POST' && pathname === '/api/import') {
    const body = await readJsonBody(request, MAX_IMPORT_BYTES);
    if (!Array.isArray(body.items)) throw new HttpError(400, 'invalid_import', '导入内容里缺少 items 列表。');
    const result = deps.service.withTransaction(() => deps.service.importItems(body.items));
    sendJson(response, 200, { snapshot: deps.service.getSnapshot(), result });
    return;
  }

  // ---------- 写接口 ----------
  if (method === 'POST' && pathname === '/api/items') {
    const body = await readJsonBody(request);
    deps.service.withTransaction(() => deps.service.createItem(body));
    sendJson(response, 201, deps.service.getSnapshot());
    return;
  }

  // 状态流转：POST /api/items/:id/status
  const statusMatch = STATUS_ROUTE.exec(pathname);
  if (statusMatch && method === 'POST') {
    const id = decodeId(statusMatch[1]);
    const body = await readJsonBody(request);
    deps.service.withTransaction(() => deps.service.changeStatus(id, body.status));
    sendJson(response, 200, deps.service.getSnapshot());
    return;
  }

  const itemMatch = ITEM_ROUTE.exec(pathname);
  if (itemMatch) {
    const id = decodeId(itemMatch[1]);

    if (method === 'PATCH') {
      const body = await readJsonBody(request);
      deps.service.withTransaction(() => deps.service.updateItem(id, body));
      sendJson(response, 200, deps.service.getSnapshot());
      return;
    }
    if (method === 'DELETE') {
      deps.service.withTransaction(() => deps.service.deleteItem(id));
      sendJson(response, 200, deps.service.getSnapshot());
      return;
    }
  }

  sendJson(response, 404, { error: 'not_found', message: '没有这个接口。' });
}

// ---------- 响应与请求工具 ----------

/** 解码路由里的条目 id；非法的百分号编码按 400 处理，而不是冒泡成 500 */
function decodeId(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpError(400, 'invalid_id', '条目编号格式不对。');
  }
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  response.end(body);
}

function sendBuffer(response, status, buffer, contentType) {
  response.writeHead(status, {
    'content-type': contentType,
    'content-length': buffer.length,
    'cache-control': 'no-store',
  });
  response.end(buffer);
}

/** 导出文件：ASCII 回退名 + UTF-8 编码名，兼容中文文件名 */
function sendDownload(response, text, contentType, baseName) {
  const buffer = Buffer.from(text, 'utf8');
  const stamp = new Date().toISOString().slice(0, 10);
  const extension = contentType.startsWith('application/json') ? 'json' : 'md';
  // HTTP 头只接受 ASCII，回退名必须是纯英文；中文名走 filename*
  const fallback = `requirements-${stamp}.${extension}`;
  const encoded = encodeURIComponent(`${baseName}-${stamp}.${extension}`);
  response.writeHead(200, {
    'content-type': contentType,
    'content-length': buffer.length,
    'content-disposition': `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`,
    'cache-control': 'no-store',
  });
  response.end(buffer);
}

/** 读取 JSON 请求体，超过上限直接拒绝，避免被大包拖住 */
async function readJsonBody(request, maxBytes = MAX_BODY_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) {
      throw new HttpError(413, 'payload_too_large', '内容太长了。');
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new HttpError(400, 'invalid_json', '请求体格式不对。');
    }
    return parsed;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, 'invalid_json', '请求体格式不对。');
  }
}

function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve();
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
