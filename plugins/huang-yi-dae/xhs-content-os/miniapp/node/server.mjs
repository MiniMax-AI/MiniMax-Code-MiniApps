import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { APP_VERSION } from './version.mjs';
import { resolveErrorResponse, sendJson } from './lib/http-json.mjs';
import { recordDiagnostic } from './lib/diagnostics.mjs';
import {
  defaultWorkspaceRoot,
  ensureTemplateWorkspace,
  readWorkspaceIndex,
  rootsFromWorkspaceRoot,
  saveWorkspaceIndex,
} from './lib/xhs-os-store.mjs';
import { handleApiRequest } from './routes/api.mjs';
import { SearchIndexService } from './domain/search-index.mjs';
import { handleStaticAsset } from './routes/static.mjs';

// 慢请求与 5xx 写入诊断日志：用户会先看到自己的操作“卡住了”，日志保留路径、状态与耗时便于回查。
const SLOW_API_MS = 1200;

async function noteSlowOrFailedApi(runtimeState, request, url, response, startedAt) {
  const durationMs = Date.now() - startedAt;
  const status = response.statusCode || 0;
  if (durationMs < SLOW_API_MS && status < 500) return;
  const event = status >= 500 ? 'api.http_error' : 'api.slow';
  try {
    await recordDiagnostic(runtimeState.roots.workspaceRoot, {
      level: status >= 500 ? 'error' : 'warn',
      event,
      code: status >= 500 ? 'http_' + status : 'slow_request',
      status: status || null,
      durationMs,
      stage: (request.method || 'GET') + ' ' + url.pathname,
      message: '接口耗时 ' + durationMs + ' 毫秒' + (status >= 500 ? '，返回 ' + status : ''),
    }, 'server');
  } catch { /* 诊断日志写失败不能影响已经返回的响应 */ }
}

function isPageRoute(pathname) {
  return (
    pathname === '/dashboard' ||
    pathname.startsWith('/items/') ||
    pathname === '/materials' ||
    pathname.startsWith('/materials/') ||
    pathname.startsWith('/cases/')
  );
}

export async function start(context) {
  const clientRoot = join(context.pluginRoot, 'miniapp/client');
  const clientEntry = await readFile(join(clientRoot, 'index.html'));
  let workspaceIndex = await readWorkspaceIndex(context.dataDir, defaultWorkspaceRoot(context));
  // 首启引导：当前工作区还没有 10_Items 时，先建模板工作区并把索引写回 dataDir，用户随后可在页面「工作区」改为自选目录。
  if (!existsSync(join(workspaceIndex.currentRoot, '10_Items'))) {
    await ensureTemplateWorkspace(workspaceIndex.currentRoot);
    workspaceIndex = await saveWorkspaceIndex(context.dataDir, workspaceIndex.currentRoot);
  }
  const runtimeState = {
    context,
    workspaceIndex,
    roots: rootsFromWorkspaceRoot(workspaceIndex.currentRoot),
  };
  runtimeState.searchIndex = new SearchIndexService(runtimeState.roots.workspaceRoot).startWatching();

  const server = createServer(async (request, response) => {
    const startedAt = Date.now();
    const method = request.method || 'GET';
    const rawPathname = (request.url ?? '/').split(/[?#]/, 1)[0];
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    request.on('aborted', () => response.destroy());
    try {
      if (await handleStaticAsset(request, response, clientRoot, rawPathname)) {
        return;
      }
      if (method === 'GET' && isPageRoute(url.pathname)) {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(clientEntry);
        return;
      }
      if (await handleApiRequest(request, response, url, runtimeState)) {
        await noteSlowOrFailedApi(runtimeState, request, url, response, startedAt);
        return;
      }
      sendJson(response, 404, { error: 'not_found' });
    } catch (error) {
      const { status, code } = resolveErrorResponse(error);
      const durationMs = Date.now() - startedAt;
      const detail = error instanceof Error ? error.message : String(error);
      // 预期内的业务校验（如缺字段、版本冲突）不写诊断日志，避免把日志刷满；
      // 只保留真正需要排查的失败：服务端错误、请求体解析失败、请求过大。
      const shouldRecord = status >= 500 || code === 'invalid_json' || code === 'body_too_large';
      if (shouldRecord) {
        try {
          context.logger.error('miniapp.request.failed', { code, status, method, path: url.pathname, durationMs, detail });
        } catch { /* 宿主 logger 不可用时仍写文件日志 */ }
        await recordDiagnostic(runtimeState.roots.workspaceRoot, {
          level: status >= 500 ? 'error' : 'warn',
          event: 'api.request_failed',
          code,
          status,
          message: detail,
          stage: method + ' ' + url.pathname,
          durationMs,
          detail: error instanceof Error ? (error.stack || '') : '',
        }, 'server').catch(() => {});
      }
      if (!response.headersSent) {
        sendJson(response, status, { error: code, ...(error?.conflict ? { conflict: error.conflict } : {}) });
      }
    }
  });

  server.headersTimeout = 10_000;
  server.requestTimeout = 60_000;
  server.keepAliveTimeout = 10_000;
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise((resolveListen, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolveListen();
    });
  });

  context.logger.info('miniapp.runtime.listening', {
    version: APP_VERSION,
    item_root: '10_Items',
    material_root: '15_Materials',
    project_root: '20_Projects',
    write_scope: 'activate+workspace+copilot-state+drafts+materials+idea-points+stage+video+workspace-root+project-settings+diagnostics',
  });

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = (async () => {
      await runtimeState.searchIndex?.dispose();
      await new Promise((resolveClose, reject) => {
        server.close((error) => (error ? reject(error) : resolveClose()));
        server.closeIdleConnections?.();
        for (const socket of sockets) socket.destroy();
        sockets.clear();
      });
    })();
    return disposal;
  };
  const onAbort = () => { void dispose().catch(() => undefined); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();
  return { dispose };
}
