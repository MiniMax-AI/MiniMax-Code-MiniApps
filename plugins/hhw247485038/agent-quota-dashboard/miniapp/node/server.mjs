// @ts-check
//
// Node entry for the Agent Quota Mini App.
//
// It serves the dashboard, quota snapshots and floating window preferences.
// M Plan subscription keys are read and used only by the Node runtime.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { readProviderQuotas } from './provider-quota.mjs';
import { readMPlanAuthorization } from './providers/credentials.mjs';
import { readQuotaSnapshot } from './quota-core.mjs';
import { createWidgetSettings } from './widget-settings.mjs';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

/** A snapshot is reused briefly so a page reload does not re-hit the account API. */
const SNAPSHOT_TTL_MS = 15_000;

/**
 * The client quotas are read from local CLIs, so they are cached for close to a
 * minute: the page refreshes every minute and several conversations share this
 * one process.
 */
const PROVIDER_TTL_MS = 55_000;

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
  const widgetSettings = createWidgetSettings(context);
  const currentSnapshot = createSnapshotReader(SNAPSHOT_TTL_MS, (authorization) => readQuotaSnapshot({ authorization }));
  const currentProviders = createSnapshotReader(PROVIDER_TTL_MS, readProviderQuotas);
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
    const authorization = readMPlanAuthorization();
    const scope = authorizationScope(authorization);
    const snapshot = await readSnapshot(authorization, scope);
    if (!(await readSettings()).quotaEnabled) {
      send(403, { error: 'quota_disabled' });
      return;
    }
    if (authorizationScope(readMPlanAuthorization()) !== scope) {
      send(409, { error: 'quota_authorization_changed' });
      return;
    }
    send(200, snapshot);
  } catch {
    send(502, { error: 'quota_unavailable' });
  }
}

function authorizationScope({ key, region }) {
  return createHash('sha256').update(JSON.stringify([key, region])).digest('hex');
}

function createSnapshotReader(ttl, read) {
  let current;
  return (authorization, scope) => {
    if (current?.scope === scope && (current.pending || Date.now() - current.at < ttl)) {
      return current.promise;
    }
    const entry = { scope, pending: true, at: 0, promise: undefined };
    current = entry;
    entry.promise = read(authorization)
      .then((snapshot) => {
        entry.at = Date.now();
        return snapshot;
      })
      .finally(() => { entry.pending = false; });
    return entry.promise;
  };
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
