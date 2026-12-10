import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { z } from 'zod';
import { configureSchema, draftSchema, fileIds, messageId, sendSchema } from '../shared/mail';
import type { MiniAppContext } from '../shared/miniapp';
import { createMailbox } from './mailbox';
import { createMailMcp } from './mcp';
import { MailError } from './store';
import { uploadSchema } from './compose';

async function readBody(request: IncomingMessage, limit: number) {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const data = Buffer.from(chunk);
    length += data.length;
    if (length > limit) throw new MailError('请求过大，请减少正文或附件大小');
    chunks.push(data);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new MailError('请求格式无效');
  }
}
export async function start(context: MiniAppContext) {
  const controller = new AbortController();
  const signal = AbortSignal.any([context.signal, controller.signal]);
  const mailbox = await createMailbox(context.dataDir, signal);
  const metadata = z
    .object({ version: z.string() })
    .parse(JSON.parse(await readFile(join(context.pluginRoot, 'package.json'), 'utf8')));
  const handleMcp = toNodeHandler(
    createMcpHandler(() => createMailMcp(mailbox, metadata.version), { maxRequestBodySize: 65536 }),
    { maxRequestBodySize: 65536 },
  );
  const origin = `http://${context.listen.host}:${context.listen.port}`;
  const streams = new Set<ServerResponse>();
  const json = (response: ServerResponse, data: unknown, code = 200) => {
    response.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(JSON.stringify(data ?? null));
  };
  const route = async (request: IncomingMessage, response: ServerResponse) => {
    if (
      request.headers.host !== new URL(origin).host ||
      (request.headers.origin && request.headers.origin !== origin)
    )
      return json(response, { error: '请求来源无效' }, 403);
    const url = new URL(request.url ?? '/', origin);
    if (url.pathname === '/mcp/mail') {
      response.setHeader('Cache-Control', 'no-store');
      return handleMcp(request, response);
    }
    if (url.pathname === '/api/events' && request.method === 'GET') {
      response.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      response.write(`data: ${JSON.stringify(mailbox.state())}\n\n`);
      streams.add(response);
      const stop = mailbox.subscribe((state) => {
        if (!response.destroyed) response.write(`data: ${JSON.stringify(state)}\n\n`);
      });
      const timer = setInterval(() => response.write(': heartbeat\n\n'), 15000);
      timer.unref();
      response.on('close', () => {
        stop();
        clearInterval(timer);
        streams.delete(response);
      });
      return;
    }
    if (url.pathname.startsWith('/api/') && request.method === 'POST') {
      if (
        request.headers['x-mail-request'] !== '1' ||
        !request.headers['content-type']?.startsWith('application/json')
      )
        return json(response, { error: '请求来源无效' }, 403);
      const method = url.pathname.slice(5);
      const input = await readBody(
        request,
        method === 'upload' ? 15 * 1024 * 1024 : 2 * 1024 * 1024,
      );
      let result: unknown;
      switch (method) {
        case 'state':
          z.null().parse(input);
          result = mailbox.state();
          break;
        case 'configure':
          result = await mailbox.configure(configureSchema.parse(input));
          break;
        case 'disconnect':
          z.null().parse(input);
          result = await mailbox.disconnect();
          break;
        case 'sync':
          z.null().parse(input);
          result = await mailbox.sync();
          break;
        case 'folders':
          z.null().parse(input);
          result = mailbox.folders();
          break;
        case 'messages':
          result = mailbox.messages(
            z
              .object({ folderId: messageId, limit: z.number().int().min(1).max(300) })
              .strict()
              .parse(input),
          );
          break;
        case 'message':
          result = await mailbox.message(messageId.parse(input));
          break;
        case 'markSeen':
          result = await mailbox.markSeen(messageId.parse(input));
          break;
        case 'deleteMessage':
          result = await mailbox.deleteMessage(messageId.parse(input));
          break;
        case 'restoreMessage':
          result = await mailbox.restoreMessage(messageId.parse(input));
          break;
        case 'purgeMessage':
          result = await mailbox.purgeMessage(messageId.parse(input));
          break;
        case 'emptyTrash':
          z.null().parse(input);
          result = await mailbox.emptyTrash();
          break;
        case 'trash':
          z.null().parse(input);
          result = mailbox.trash();
          break;
        case 'drafts':
          result = mailbox.drafts(z.email().parse(input));
          break;
        case 'openDraft':
          result = await mailbox.openDraft(z.uuid().parse(input));
          break;
        case 'saveDraft':
          result = await mailbox.saveDraft(draftSchema.parse(input));
          break;
        case 'deleteDraft':
          result = await mailbox.deleteDraft(z.uuid().parse(input));
          break;
        case 'upload':
          result = await mailbox.upload(uploadSchema.parse(input));
          break;
        case 'releaseComposeFiles':
          result = await mailbox.releaseComposeFiles(fileIds.parse(input));
          break;
        case 'send':
          result = await mailbox.send(sendSchema.parse(input));
          break;
        case 'downloadAttachment': {
          const file = await mailbox.downloadAttachment(
            z
              .object({ messageId, part: z.string().regex(/^\d+(\.\d+)*$/) })
              .strict()
              .parse(input),
          );
          response.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
            'X-File-Name': encodeURIComponent(file.name),
            'Content-Length': file.bytes.length,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          });
          response.end(file.bytes);
          return;
        }
        default:
          return json(response, { error: '接口不存在' }, 404);
      }
      return json(response, result);
    }
    if (request.method !== 'GET') return json(response, { error: '请求方法不支持' }, 405);
    const asset = /^\/assets\/[a-zA-Z0-9_.-]+\.(js|css|woff2?|png|svg)$/.exec(url.pathname);
    if (url.pathname !== '/' && !asset) return json(response, { error: '页面不存在' }, 404);
    const content = await readFile(
      join(
        context.pluginRoot,
        'miniapp/client',
        url.pathname === '/' ? 'index.html' : url.pathname.slice(1),
      ),
    );
    const types: Record<string, string> = {
      js: 'text/javascript',
      css: 'text/css',
      woff: 'font/woff',
      woff2: 'font/woff2',
      png: 'image/png',
      svg: 'image/svg+xml',
    };
    response.writeHead(200, {
      'Content-Type': asset ? types[asset[1]!]! : 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self' 'sha256-PfGxIRUvrV5qaB60zCEb7j5r4rnkp92XLHbCa0R7SqQ='; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; font-src 'self' https:; connect-src 'self'; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'",
    });
    response.end(content);
  };
  const server = createServer((request, response) => {
    void route(request, response).catch((error: unknown) => {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      const message =
        error instanceof MailError
          ? error.message
          : error instanceof z.ZodError
            ? '输入格式有误，请检查邮箱设置或邮件内容'
            : '邮箱操作失败，请重试；如果仍然失败，请反馈操作步骤';
      context.logger.warn('mail.request.failed'); // No request bodies, mail text, or provider responses in logs.
      json(
        response,
        { error: message },
        error instanceof MailError || error instanceof z.ZodError ? 400 : 500,
      );
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(context.listen.port, context.listen.host, resolve);
  });
  const stop = () => {
    for (const stream of streams) stream.end();
    server.close();
    server.closeAllConnections();
  };
  signal.addEventListener('abort', stop, { once: true });
  return {
    async dispose() {
      controller.abort();
      stop();
      await mailbox.dispose();
      signal.removeEventListener('abort', stop);
    },
  };
}
