// @ts-check
//
// 充电上限控制台 — Mini App HTTP 层
//
// 这里只做三件事：路由、JSON 传输、错误映射。
// 所有本机取数与写入都在 ./status.mjs 里，不在这里重复实现。
//
// 页面能提交的业务字段只有两个：
//   value   → 充电上限百分比（整数，50-100）
//   enabled → 只用外接电源开关（布尔）
// 不存在「页面指定任意程序 / 参数 / 路径」的执行入口。

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

import {
  ValidationError,
  collectStatus,
  killChildren,
  setAcOnly,
  setLimit,
} from './status.mjs';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

const MAX_BODY_BYTES = 4096;

/**
 * @param {import('node:http').ServerResponse} response
 * @param {number} status
 * @param {unknown} payload
 */
function sendJson(response, status, payload) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(payload));
}

/**
 * 读取并解析 JSON 请求体，超过 4KB 直接拒绝。
 * @param {import('node:http').IncomingMessage} request
 * @param {number} [limit]
 */
async function readJsonBody(request, limit = MAX_BODY_BYTES) {
  /** @type {Buffer[]} */
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new ValidationError('请求体过大');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ValidationError('请求体不是合法 JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ValidationError('请求体必须是 JSON 对象');
  }
  return parsed;
}

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'), 'utf8');

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    void (async () => {
      try {
        if (request.method === 'GET' && url.pathname === '/dashboard') {
          response.writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
          });
          response.end(clientEntry);
          return;
        }

        if (request.method === 'GET' && url.pathname === '/api/status') {
          sendJson(response, 200, await collectStatus());
          return;
        }

        if (request.method === 'POST' && url.pathname === '/api/limit') {
          const body = await readJsonBody(request);
          const result = await setLimit(body.value);
          sendJson(response, 200, { ok: true, ...result });
          return;
        }

        if (request.method === 'POST' && url.pathname === '/api/ac-only') {
          const body = await readJsonBody(request);
          const result = await setAcOnly(body.enabled);
          sendJson(response, 200, { ok: true, ...result });
          return;
        }

        sendJson(response, 404, { error: 'not_found' });
      } catch (error) {
        if (error instanceof ValidationError) {
          sendJson(response, 400, { error: 'invalid_request', message: error.message });
          return;
        }
        context.logger.error('miniapp.request.failed', {
          message: String(error?.message ?? error),
        });
        sendJson(response, 500, { error: 'internal_error', message: '本机命令执行失败' });
      }
    })();
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve(undefined);
    });
  });
  context.logger.info('miniapp.runtime.listening', { port: context.listen.port });

  let disposed = false;
  /** @type {() => void} */
  const onAbort = () => {
    void dispose();
  };

  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    killChildren();
    await new Promise((resolve) => server.close(() => resolve(undefined)));
  };

  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
