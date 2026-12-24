// @ts-check

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Mailbox, ValidationError } from './store.mjs';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const MAX_BODY_BYTES = 8 * 1024 * 1024;

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const clientDir = join(context.pluginRoot, 'miniapp/client');
  const mailbox = new Mailbox(context.dataDir);
  await mailbox.load();

  const indexHtml = await readFile(join(clientDir, 'index.html'));

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      sendJson(response, 500, { error: 'internal_error', message: 'Не удалось выполнить запрос' });
      context.logger.error('miniapp.request.failed', { reason: error?.name ?? 'unknown' });
    });
  });

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   */
  async function handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const pathname = url.pathname;

    if (pathname.startsWith('/api/')) {
      await handleApi(request, response, url);
      return;
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      sendJson(response, 405, { error: 'method_not_allowed' });
      return;
    }

    const asset = pathname === '/' || pathname === '/dashboard' ? 'index.html' : pathname.slice(1);
    if (!/^[a-zA-Z0-9._-]+$/.test(asset)) {
      sendJson(response, 404, { error: 'not_found' });
      return;
    }

    if (asset !== 'index.html') {
      try {
        const file = await readFile(join(clientDir, asset));
        const dot = asset.lastIndexOf('.');
        const type = CONTENT_TYPES[asset.slice(dot)] ?? 'application/octet-stream';
        response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
        response.end(file);
        return;
      } catch {
        // SPA fallback: неизвестный путь отдаёт клиент.
      }
    }

    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    response.end(indexHtml);
  }

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   * @param {URL} url
   */
  async function handleApi(request, response, url) {
    const pathname = url.pathname;
    const method = request.method ?? 'GET';

    if (method === 'GET' && pathname === '/api/state') {
      const accountId = url.searchParams.get('account') ?? '';
      const folder = url.searchParams.get('folder') ?? 'inbox';
      const query = url.searchParams.get('q') ?? '';
      const account = mailbox.accountById(accountId) ?? mailbox.accounts()[0];
      if (!account) {
        sendJson(response, 200, { error: 'no_accounts' });
        return;
      }
      sendJson(response, 200, {
        accounts: mailbox.accounts(),
        folders: mailbox.folders(account.id),
        messages: mailbox.listMessages({ accountId: account.id, folder, query }),
        activeAccountId: account.id,
        activeFolder: folder,
        query,
        preferences: mailbox.getPreferences(),
      });
      return;
    }

    if (method === 'GET' && pathname.startsWith('/api/message/')) {
      const id = decodeURIComponent(pathname.slice('/api/message/'.length));
      const accountId = url.searchParams.get('account') ?? '';
      const message = mailbox.getMessage(id, accountId);
      if (!message) {
        sendJson(response, 404, { error: 'not_found', message: 'Письмо не найдено' });
        return;
      }
      sendJson(response, 200, { message, signature: mailbox.getPreferences().signatures?.[message.accountId] ?? '' });
      return;
    }

    if (method === 'GET' && pathname.startsWith('/api/attachment/')) {
      const id = decodeURIComponent(pathname.slice('/api/attachment/'.length));
      const accountId = url.searchParams.get('account') ?? '';
      const message = mailbox.getMessage(id, accountId);
      const attachment = message?.attachments?.[Number(url.searchParams.get('index') ?? '0')];
      if (!attachment) {
        sendJson(response, 404, { error: 'not_found' });
        return;
      }
      if (!attachment.content) {
        sendJson(response, 404, { error: 'no_content', message: 'Содержимое демонстрационного вложения не сохранено' });
        return;
      }
      const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(attachment.content);
      const mime = (match?.[1] || attachment.type || 'application/octet-stream').toLowerCase();
      const payload = match?.[3] ?? '';
      const body = match?.[2] ? Buffer.from(payload, 'base64') : Buffer.from(decodeURIComponent(payload), 'utf8');
      response.writeHead(200, {
        'content-type': mime,
        'content-disposition': 'attachment; filename="' + attachment.name.replace(/"/g, '') + '"',
        'content-length': body.length,
      });
      response.end(body);
      return;
    }

    if (method !== 'POST') {
      sendJson(response, 405, { error: 'method_not_allowed' });
      return;
    }

    const payload = await readJsonBody(request);
    const action = pathname.slice('/api/'.length);

    try {
      if (action === 'message/read') {
        const message = mailbox.markRead(String(payload.id ?? ''), String(payload.accountId ?? ''), payload.read !== false);
        sendJson(response, 200, { message: mailbox.toListItem(message) });
        return;
      }
      if (action === 'message/star') {
        const message = mailbox.toggleStar(String(payload.id ?? ''), String(payload.accountId ?? ''));
        sendJson(response, 200, { message: mailbox.toListItem(message) });
        return;
      }
      if (action === 'message/move') {
        const message = mailbox.move(String(payload.id ?? ''), String(payload.accountId ?? ''), String(payload.folder ?? ''));
        sendJson(response, 200, { message: mailbox.toListItem(message) });
        return;
      }
      if (action === 'message/delete') {
        const message = mailbox.remove(String(payload.id ?? ''), String(payload.accountId ?? ''));
        sendJson(response, 200, { message: mailbox.toListItem(message) });
        return;
      }
      if (action === 'draft/save') {
        const draft = mailbox.saveDraft(payload);
        sendJson(response, 200, { message: mailbox.toListItem(draft) });
        return;
      }
      if (action === 'message/send') {
        const result = mailbox.send(payload);
        sendJson(response, 200, {
          message: mailbox.toListItem(result.sent),
          delivered: result.delivered,
          queued: result.queued,
        });
        return;
      }
      if (action === 'preferences') {
        sendJson(response, 200, { preferences: mailbox.setPreferences(payload) });
        return;
      }
    } catch (error) {
      if (error instanceof ValidationError) {
        sendJson(response, 400, { error: 'validation_error', field: error.field, message: error.message });
        return;
      }
      throw error;
    }

    sendJson(response, 404, { error: 'not_found' });
  }

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('miniapp.runtime.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    await mailbox.flush();
    mailbox.dispose();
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
 * @param {import('node:http').IncomingMessage} request
 * @returns {Promise<Record<string, unknown>>}
 */
function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('body_too_large'));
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
        reject(new Error('invalid_json'));
      }
    });
    request.on('error', reject);
  });
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {number} status
 * @param {unknown} body
 */
function sendJson(response, status, body) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  response.end(payload);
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
