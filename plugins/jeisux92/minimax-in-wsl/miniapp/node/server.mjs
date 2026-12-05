// @ts-check

/**
 * Mini App Node entry.
 *
 * The service owns every WSL interaction: status, workspace discovery, the
 * installer, the sign-in flow, and the agent runs themselves. The page only
 * talks to these narrow business routes; it never chooses a program or a
 * command line.
 */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { WslRunner } from './wsl.mjs';
import { MCodeService } from './mcode.mjs';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

const CLIENT_FILES = {
  '/chat': 'index.html',
  '/chat/': 'index.html',
  '/chat/app.js': 'app.js',
  '/chat/styles.css': 'styles.css',
};

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

const MAX_BODY_BYTES = 512 * 1024;

/**
 * @param {import('node:http').ServerResponse} response
 * @param {string} event
 * @param {unknown} data
 */
function sendEvent(response, event, data) {
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @returns {Promise<Record<string, any>>}
 */
async function readJsonBody(request) {
  /** @type {Buffer[]} */
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error('The request payload is too large.');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object') throw new Error('The request payload is not valid.');
  return parsed;
}

/**
 * Keep the stored transcript compact by merging consecutive text deltas of the
 * same item. The final `item.completed` event always carries the full text.
 *
 * @param {any[]} events
 * @param {Record<string, any>} event
 */
function recordEvent(events, event) {
  const last = events[events.length - 1];
  if (
    event.type === 'item.updated' &&
    last &&
    last.type === 'item.updated' &&
    last.item &&
    event.item &&
    last.item.id === event.item.id &&
    typeof last.item.contentDelta === 'string' &&
    typeof event.item.contentDelta === 'string'
  ) {
    last.item.contentDelta = last.item.contentDelta + event.item.contentDelta;
    return;
  }
  events.push(event);
  if (events.length > 4000) events.splice(0, events.length - 4000);
}

export async function start(context) {
  const runner = new WslRunner(context);
  const service = new MCodeService(context, runner);

  /** @type {Map<string, { cancelled: boolean }>} */
  const activeRuns = new Map();

  /** @type {string[]} */
  let distroCache = [];
  let distroCacheAt = 0;

  const listDistros = async () => {
    const now = Date.now();
    if (distroCache.length > 0 && now - distroCacheAt < 60_000) return distroCache;
    try {
      distroCache = await runner.listDistros();
    } catch {
      distroCache = [];
    }
    distroCacheAt = now;
    return distroCache;
  };

  /**
   * @param {unknown} requested
   * @returns {Promise<string>}
   */
  const resolveDistro = async (requested) => {
    const distros = await listDistros();
    if (typeof requested === 'string' && distros.includes(requested)) return requested;
    const preferred = distros.find((name) => !name.toLowerCase().includes('docker'));
    return preferred ?? distros[0] ?? 'Ubuntu';
  };

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const path = url.pathname;

    void (async () => {
      try {
        if (request.method === 'GET' && CLIENT_FILES[path]) {
          const file = CLIENT_FILES[path];
          const body = await readFile(join(context.pluginRoot, 'miniapp/client', file));
          const extension = file.slice(file.lastIndexOf('.'));
          const type = CONTENT_TYPES[/** @type {keyof typeof CONTENT_TYPES} */ (extension)] ?? 'text/plain; charset=utf-8';
          response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
          response.end(body);
          return;
        }

        if (request.method === 'GET' && path === '/api/status') {
          const distro = await resolveDistro(url.searchParams.get('distro'));
          const [status, distros] = await Promise.all([service.getStatus(distro), listDistros()]);
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify({ ...status, distros }));
          return;
        }

        if (request.method === 'GET' && path === '/api/workspaces') {
          const distro = await resolveDistro(url.searchParams.get('distro'));
          const workspaces = await service.listWorkspaces(distro);
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify(workspaces));
          return;
        }

        if (request.method === 'GET' && path === '/api/conversation') {
          const conversation = await service.loadConversation();
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify(conversation));
          return;
        }

        if (request.method === 'POST' && path === '/api/conversation/reset') {
          const conversation = { id: 'current', cwd: '', sessionId: '', turns: [], updatedAt: Date.now() };
          await service.saveConversation(conversation);
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify({ ok: true }));
          return;
        }

        if (request.method === 'POST' && path === '/api/cancel') {
          const body = await readJsonBody(request);
          const distro = await resolveDistro(body.distro);
          const token = typeof body.token === 'string' ? body.token : '';
          if (token) {
            const run = activeRuns.get(token);
            if (run) run.cancelled = true;
            runner.cancel(distro, token);
            runner.closeLocal(token);
          }
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify({ ok: true }));
          return;
        }

        if (request.method === 'POST' && path === '/api/install') {
          const body = await readJsonBody(request);
          const distro = await resolveDistro(body.distro);
          const token = service.newToken();
          response.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
          });
          sendEvent(response, 'log', { line: 'Starting the MiniMax Code CLI installer in WSL...' });
          const code = await service.install(distro, token, {
            onLog: (line) => sendEvent(response, 'log', { line }),
          });
          sendEvent(response, 'end', { code });
          response.end();
          return;
        }

        if (request.method === 'POST' && path === '/api/login') {
          const body = await readJsonBody(request);
          const distro = await resolveDistro(body.distro);
          const region = body.region === 'cn' ? 'cn' : 'global';
          const token = service.newToken();
          response.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
          });
          const code = await service.login(distro, token, region, {
            onLog: (line) => {
              const url = line.match(/https:\/\/\S+/);
              const userCode = line.match(/Code:\s*(\S+)/);
              sendEvent(response, 'log', {
                line,
                authorizationUrl: url ? url[0] : undefined,
                userCode: userCode ? userCode[1] : undefined,
              });
            },
          });
          sendEvent(response, 'end', { code });
          response.end();
          return;
        }

        if (request.method === 'POST' && path === '/api/run') {
          const body = await readJsonBody(request);
          const distro = await resolveDistro(body.distro);
          const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
          if (!prompt) {
            response.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
            response.end(JSON.stringify({ error: 'The prompt is empty.' }));
            return;
          }
          const cwd = typeof body.cwd === 'string' ? body.cwd : '';
          const permission = ['smart', 'full', 'off'].includes(body.permission) ? body.permission : 'smart';
          const model = typeof body.model === 'string' ? body.model : '';
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';

          const conversation = await service.loadConversation();
          const turn = {
            id: service.newToken(),
            prompt,
            cwd,
            permission,
            model,
            startedAt: Date.now(),
            endedAt: 0,
            status: 'running',
            events: [],
            sessionId,
            usage: null,
            modelUsed: '',
          };

          response.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
          });
          sendEvent(response, 'turn', { turn: { ...turn, events: [] } });

          const runState = { cancelled: false };
          activeRuns.set(turn.id, runState);

          let clientGone = false;
          request.on('close', () => {
            clientGone = true;
          });

          const code = await service.runExec(
            { distro, prompt, cwd, permission, sessionId, model, token: turn.id },
            {
              onEvent: (event) => {
                recordEvent(turn.events, event);
                if (event.type === 'session.started' || event.type === 'session.resumed') {
                  if (typeof event.sessionId === 'string') turn.sessionId = event.sessionId;
                }
                if (event.type === 'turn.completed') {
                  if (event.usage) turn.usage = event.usage;
                  if (event.model) turn.modelUsed = String(event.model.modelId ?? '');
                }
                if (event.type === 'exec.completed') {
                  const result = event.result;
                  if (result && typeof result === 'object') {
                    turn.status = String(result.status ?? 'succeeded');
                    if (typeof result.sessionId === 'string') turn.sessionId = result.sessionId;
                    if (result.usage) turn.usage = result.usage;
                  }
                }
                if (event.type === 'turn.failed') {
                  turn.status = String(event.status ?? 'failed');
                  if (event.error && typeof event.error === 'object') {
                    turn.error = String(event.error.message ?? 'The turn failed.');
                  }
                }
                if (!clientGone) sendEvent(response, 'mcode', { event });
              },
              onLog: (line) => {
                if (!clientGone) sendEvent(response, 'log', { line });
              },
            },
          );

          turn.endedAt = Date.now();
          activeRuns.delete(turn.id);
          if (runState.cancelled) {
            turn.status = 'cancelled';
            turn.error = 'The run was cancelled.';
          } else if (turn.status === 'running') {
            turn.status = code === 0 ? 'succeeded' : code === 130 ? 'cancelled' : 'failed';
            if (code !== 0 && !turn.error) {
              turn.error =
                code === 130
                  ? 'The run was cancelled.'
                  : `The MiniMax Code CLI exited with code ${code}.`;
            }
          }
          if (turn.error && turn.status === 'succeeded') turn.status = 'failed';

          conversation.turns = [...(conversation.turns ?? []), turn];
          conversation.sessionId = turn.sessionId || conversation.sessionId;
          conversation.cwd = cwd || conversation.cwd;
          conversation.updatedAt = Date.now();
          await service.saveConversation(conversation);

          if (!clientGone) {
            sendEvent(response, 'turn', { turn });
            sendEvent(response, 'end', { status: turn.status, sessionId: turn.sessionId });
          }
          response.end();
          return;
        }

        response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: 'not_found' }));
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unexpected server error.';
        context.logger.error('miniapp.request.failed', { message });
        if (!response.headersSent) {
          response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify({ error: message }));
        } else {
          try {
            sendEvent(response, 'error', { message });
          } catch {
            /* the client is gone */
          }
          response.end();
        }
      }
    })();
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', reject);
      resolve(undefined);
    });
  });
  context.logger.info('miniapp.runtime.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    await new Promise((resolve) => server.close(() => resolve(undefined)));
    await runner.dispose();
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
