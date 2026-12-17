import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createApi, MarketApiError } from '../src/client/api.ts';
import { createCatalogResources } from '../src/client/catalog.ts';
import { createLocalResources } from '../src/client/local.ts';
import { ABSENT_TARGET_REVISION } from '../src/client/types.ts';
import type { Backup, CatalogSnapshot, LocalContext, PluginDetail, SourceRevision, SnapshotRevision } from '../src/client/types.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { resolve, reject, promise };
}

const context: LocalContext = {
  selfPluginId: 'miniapp-market',
  platformSupportsChanges: true,
  pluginsDir: '/profile/plugins',
  pluginsDirSource: 'hostProfile',
  pluginsDirExists: true,
};

function snapshot(source = 'source-a', revision = 'snapshot-1'): CatalogSnapshot {
  return {
    items: [],
    sourceRevision: source as SourceRevision,
    snapshotRevision: revision as SnapshotRevision,
    lastSyncAt: new Date().toISOString(),
    fromCache: false,
    staleWarning: null,
    cacheMiss: false,
  };
}

function backup(pluginId: string): Backup {
  return {
    kind: 'backup',
    pluginId,
    backupId: '20261216T120000Z-aabbcc',
    version: '1.0.0',
    reason: 'uninstall',
    createdAt: '2026-12-16T12:00:00.000Z',
    fileCount: 3,
    path: '/data/backups',
    displayName: null,
    managed: true,
    protected: false,
    targetRevision: ABSENT_TARGET_REVISION,
  };
}

const noRemote = {
  detail: async () => { throw new Error('Unexpected detail request'); },
  icon: async () => { throw new Error('Unexpected icon request'); },
  git: async () => { throw new Error('Unexpected git request'); },
  preview: async () => { throw new Error('Unexpected preview request'); },
};

test('v2 API rejects invalid successful responses and recognizes structured errors', async () => {
  const paths: string[] = [];
  const broken = createApi(async (path) => {
    paths.push(String(path));
    return Response.json({ context, items: [{ pluginId: 'not-a-complete-inventory-item', targetRevision: 'absent' }] });
  });

  await assert.rejects(broken.installed(), { code: 'INVALID_RESPONSE' });
  assert.deepEqual(paths, ['/api/v2/installed']);

  const conflict = createApi(async () => Response.json({
    code: 'TARGET_CHANGED',
    error: 'The plugin changed',
    detail: { target: 'demo' },
  }, { status: 409 }));
  await assert.rejects(conflict.uninstall({ pluginId: 'demo', targetRevision: ABSENT_TARGET_REVISION }), {
    code: 'TARGET_CHANGED',
    message: 'The plugin changed',
    status: 409,
    detail: { target: 'demo' },
  });

  const malformed = createApi(async () => new Response('Unexpected HTML', { status: 502 }));
  await assert.rejects(malformed.catalog('refresh'), { code: 'HTTP_ERROR', status: 502 });
});

test('installed inventory and local writes can finish while the catalog and backups are pending', async (t) => {
  const remote = deferred<Response>();
  const backupRead = deferred<Response>();
  const requests: { path: string; options?: RequestInit }[] = [];
  const api = createApi(async (path, options) => {
    requests.push({ path: String(path), options });
    switch (path) {
      case '/api/v2/catalog?cacheOnly=1':
        return Response.json({ ...snapshot(), snapshotRevision: null, lastSyncAt: null, cacheMiss: true });
      case '/api/v2/catalog': return remote.promise;
      case '/api/v2/backups': return backupRead.promise;
      case '/api/v2/installed': return Response.json({ context, items: [] });
      case '/api/v2/uninstall':
        return Response.json({ ok: true, pluginId: 'demo', pendingActions: [] });
      default: throw new Error(`Unexpected request: ${path}`);
    }
  });
  const local = createLocalResources(api, () => {});
  const catalog = createCatalogResources(api, () => {});
  t.after(() => { catalog.dispose(); local.dispose(); });

  const pendingCatalog = catalog.load();
  const pendingBackups = local.backups.load();

  await local.installed.load();
  const result = await api.uninstall({ pluginId: 'demo', targetRevision: ABSENT_TARGET_REVISION });
  assert.equal(result.pluginId, 'demo');
  assert.equal(local.installed.state.phase, 'ready');
  assert.equal(local.backups.state.phase, 'loading');
  assert.equal(catalog.state.phase, 'loading');
  await setImmediate();
  assert.ok(requests.some(({ path }) => path === '/api/v2/catalog'));
  const request = requests.find(({ path }) => path === '/api/v2/uninstall');
  assert.deepEqual(JSON.parse(String(request?.options?.body)), {
    pluginId: 'demo', targetRevision: 'absent', confirm: true,
  });

  backupRead.resolve(Response.json({ error: 'Read denied', code: 'LOCAL_READ_FAILED' }, { status: 500 }));
  remote.resolve(Response.json({ error: 'Offline', code: 'DOWNLOAD_FAILED' }, { status: 502 }));
  await Promise.all([pendingCatalog, pendingBackups]);
  assert.equal(local.backups.state.phase, 'error');
  assert.equal(catalog.state.phase, 'error');
  assert.equal(local.installed.state.phase, 'ready');
});

test('forgetting a backup invalidates older inventory and failed refreshes preserve the remaining rows', async (t) => {
  const oldRead = deferred<{ context: LocalContext; backups: Backup[] }>();
  const first = backup('demo');
  const other = backup('other');
  const initial = { context, backups: [first, other] };
  const remaining = { context, backups: [other] };
  let calls = 0;
  const local = createLocalResources({
    installed: async () => ({ context, items: [] }),
    backups: async () => {
      calls += 1;
      if (calls === 1) return initial;
      if (calls === 2) return oldRead.promise;
      if (calls === 3) throw new MarketApiError('LOCAL_READ_FAILED', 'Could not read backups', 500);
      return remaining;
    },
  }, () => {});
  t.after(() => local.dispose());

  await local.backups.load();
  const old = local.backups.load(true);
  await setImmediate();
  local.forgetBackup(first.pluginId, first.backupId);
  assert.deepEqual(local.backups.state.data?.backups, [other]);

  await local.backups.load();
  assert.equal(local.backups.state.phase, 'stale');
  assert.equal(local.backups.state.error?.code, 'LOCAL_READ_FAILED');
  oldRead.resolve(initial);
  await old;
  assert.deepEqual(local.backups.state.data?.backups, [other]);

  await local.backups.load();
  assert.equal(local.backups.state.phase, 'ready');
  assert.equal(calls, 4);
});

test('stale cached catalog can render before a refresh, and an explicit retry replaces the hung refresh', async (t) => {
  const oldRead = deferred<CatalogSnapshot>();
  const cached = { ...snapshot(), staleWarning: 'cache_expired', fromCache: true };
  const next = snapshot('source-a', 'snapshot-2');
  const modes: string[] = [];
  let oldSignal: AbortSignal | undefined;
  const catalog = createCatalogResources({
    ...noRemote,
    catalog: async (mode, signal) => {
      modes.push(mode);
      if (mode === 'cacheOnly') return cached;
      if (modes.length === 2) {
        oldSignal = signal;
        return oldRead.promise;
      }
      return next;
    },
  }, () => {});
  t.after(() => catalog.dispose());

  const old = catalog.load();
  await setImmediate();
  assert.equal(catalog.state.phase, 'loading');
  assert.equal(catalog.state.data, cached);
  await catalog.load(true);
  assert.equal(oldSignal?.aborted, true);
  assert.equal(catalog.state.data, next);
  oldRead.resolve(snapshot('obsolete'));
  await old;
  await setImmediate();
  assert.equal(catalog.state.data, next);
  assert.deepEqual(modes, ['cacheOnly', 'sync', 'refresh']);
});

test('a late response from a previous source cannot replace the new source', async (t) => {
  const oldRead = deferred<CatalogSnapshot>();
  const next = snapshot('source-b');
  let calls = 0;
  const catalog = createCatalogResources({
    ...noRemote,
    catalog: async () => ++calls === 1 ? oldRead.promise : next,
  }, () => {});
  t.after(() => catalog.dispose());

  const oldLoad = catalog.load(true);
  await setImmediate();
  catalog.invalidate(next.sourceRevision);
  await catalog.load(true);
  oldRead.resolve(snapshot('source-a'));
  await oldLoad;
  await setImmediate();

  assert.equal(catalog.state.phase, 'ready');
  assert.equal(catalog.state.data, next);
  assert.equal(calls, 2);
});

test('a new catalog snapshot aborts obsolete detail and icon requests, while only source changes abort previews', async (t) => {
  const slowDetail = deferred<PluginDetail>();
  const slowIcon = deferred<Blob>();
  const slowPreview = deferred<never>();
  let current = snapshot();
  const received: SnapshotRevision[] = [];
  const catalog = createCatalogResources({
    ...noRemote,
    catalog: async () => current,
    detail: async (_id, _source, revision) => {
      received.push(revision);
      return slowDetail.promise;
    },
    icon: async (_id, _source, revision) => {
      received.push(revision);
      return slowIcon.promise;
    },
    preview: async () => slowPreview.promise,
  }, () => {});
  t.after(() => catalog.dispose());

  await catalog.load();
  const sourceRevision = current.sourceRevision;
  const detail = assert.rejects(catalog.detail('demo', sourceRevision), { code: 'REQUEST_CANCELLED' });
  let previewCancelled = false;
  const preview = assert.rejects(catalog.preview({
    pluginId: 'demo', sourceRevision, targetRevision: ABSENT_TARGET_REVISION, intent: 'install',
  }), (error: MarketApiError) => {
    previewCancelled = true;
    return error.code === 'REQUEST_CANCELLED';
  });
  await setImmediate();
  assert.deepEqual(received, [current.snapshotRevision]);

  current = snapshot('source-a', 'snapshot-2');
  await catalog.load(true);
  await detail;
  assert.equal(catalog.state.data?.snapshotRevision, 'snapshot-2');
  assert.equal(previewCancelled, false);

  current = snapshot('source-b', 'snapshot-1');
  const lateIcon = assert.rejects(catalog.icon('demo', sourceRevision), { code: 'REQUEST_CANCELLED' });
  await setImmediate();
  assert.deepEqual(received, ['snapshot-1', 'snapshot-2']);
  catalog.invalidate(current.sourceRevision);
  await lateIcon;
  slowIcon.resolve(new Blob(['png']));
  await preview;
  await catalog.load();
  assert.equal(previewCancelled, true);
  assert.equal(catalog.state.data?.sourceRevision, current.sourceRevision);
  await assert.rejects(catalog.detail('demo', sourceRevision), { code: 'STALE_CATALOG' });
});

test('remote queue limits concurrency and gives non-icon work the next available slot', async (t) => {
  let started = 0;
  const gates = Array.from({ length: 2 }, () => deferred<Blob>());
  const gitGates = Array.from({ length: 3 }, () => deferred<{ gitAvailable: boolean; gitVersion: null }>());
  const events: string[] = [];
  let gitCount = 0;
  const catalog = createCatalogResources({
    ...noRemote,
    catalog: async () => snapshot(),
    git: async () => {
      const index = gitCount++;
      events.push(`git-${index}`);
      return gitGates[index].promise;
    },
    icon: async () => {
      const index = started++;
      events.push(`icon-${index}`);
      return gates[index].promise;
    },
  }, () => {});
  t.after(() => catalog.dispose());
  await catalog.load();
  const source = catalog.state.data?.sourceRevision;
  assert.ok(source);

  const iconA = catalog.icon('demo', source);
  const iconB = catalog.icon('other', source);
  const git = [catalog.git(), catalog.git(), catalog.git()];
  await setImmediate();
  assert.deepEqual(events, ['icon-0', 'git-0', 'git-1']);
  gates[0].resolve(new Blob());
  await iconA;
  await setImmediate();
  assert.deepEqual(events, ['icon-0', 'git-0', 'git-1', 'git-2']);
  gitGates[0].resolve({ gitAvailable: false, gitVersion: null });
  await git[0];
  await setImmediate();
  assert.deepEqual(events, ['icon-0', 'git-0', 'git-1', 'git-2', 'icon-1']);
  gates[1].resolve(new Blob());
  for (const gate of gitGates.slice(1)) gate.resolve({ gitAvailable: false, gitVersion: null });
  await Promise.all([iconB, ...git]);
});
