// @ts-check
//
// Node entry for the Agent Quota Mini App.
//
// It serves the dashboard, quota snapshots and floating window preferences.
// The account access token stays here:
// it is used for the quota request and never sent to the page.

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { readProviderQuotas } from './provider-quota.mjs';
import { readQuotaSnapshot } from './quota-core.mjs';
import { createWidgetSettings } from './widget-settings.mjs';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

/** A snapshot is reused briefly so a page reload does not re-hit the account API. */
const SNAPSHOT_TTL_MS = 15_000;
let cached = undefined;
let refreshingSnapshot = undefined;

/**
 * The client quotas are read from local CLIs, so they are cached for close to a
 * minute: the page refreshes every minute and several conversations share this
 * one process.
 */
const PROVIDER_TTL_MS = 55_000;
let cachedProviders = undefined;
let refreshingProviders = undefined;

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
  const widgetSettings = createWidgetSettings(context);
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');

    if (request.method === 'GET' && url.pathname === '/dashboard') {
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(clientEntry);
      return;
    }

    if (request.method === 'GET' && (url.pathname === '/api/quota' || url.pathname === '/api/providers')) {
      const read = url.pathname === '/api/quota' ? currentSnapshot : currentProviders;
      void serveSnapshot(response, widgetSettings.get, read);
      return;
    }

    if (widgetSettings.handles(url.pathname, request.method)) {
      void widgetSettings.handle(request, response);
      return;
    }

    response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ error: 'not_found' }));
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('miniapp.runtime.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    await Promise.all([close(server), widgetSettings.dispose()]);
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

async function serveSnapshot(response, readSettings, readSnapshot) {
  function send(status, payload) {
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end(JSON.stringify(payload));
  }
  try {
    if (!(await readSettings()).quotaEnabled) {
      send(403, { error: 'quota_disabled' });
      return;
    }
    const snapshot = await readSnapshot();
    if (!(await readSettings()).quotaEnabled) {
      send(403, { error: 'quota_disabled' });
      return;
    }
    send(200, snapshot);
  } catch {
    send(502, { error: 'quota_unavailable' });
  }
}

/**
 * @returns {Promise<Awaited<ReturnType<typeof readProviderQuotas>>>}
 */
async function currentProviders() {
  const now = Date.now();
  if (cachedProviders && now - cachedProviders.at < PROVIDER_TTL_MS) {
    return cachedProviders.value;
  }
  refreshingProviders ??= readProviderQuotas()
    .then((value) => {
      cachedProviders = { at: Date.now(), value };
      return value;
    })
    .finally(() => { refreshingProviders = undefined; });
  return refreshingProviders;
}

/**
 * @returns {Promise<Awaited<ReturnType<typeof readQuotaSnapshot>>>}
 */
async function currentSnapshot() {
  const now = Date.now();
  if (cached && now - cached.at < SNAPSHOT_TTL_MS) return cached.value;
  refreshingSnapshot ??= readQuotaSnapshot()
    .then((value) => {
      cached = { at: Date.now(), value };
      return value;
    })
    .finally(() => { refreshingSnapshot = undefined; });
  return refreshingSnapshot;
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
