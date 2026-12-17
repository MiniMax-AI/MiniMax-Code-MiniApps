import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { SourceTextModule } from 'node:vm';
import { JSDOM } from 'jsdom';

const context = {
  selfPluginId: 'miniapp-market', platformSupportsChanges: true,
  pluginsDir: '/fixture/plugins', pluginsDirSource: 'hostProfile', pluginsDirExists: true,
};
const metadata = {
  pluginId: 'fixture-app', displayName: 'Local Fixture', description: 'Local description', author: 'Fixture',
  category: 'Productivity', version: '1.0.0', minHostVersion: '3.2.0', minHostVersionKnown: true,
  permissions: [], permissionsKnown: true, permissionsValid: true, permissionsDeclaration: {},
  unknownPermissions: [], capabilities: null, capabilitiesKnown: false, keywords: [],
};
const local = {
  ...metadata, path: '/fixture/plugins/fixture-app', hasMiniApp: true, validManifest: true, isSelf: false,
  marketManaged: true, targetRevision: 'target-one',
};
const candidate = {
  ...metadata, displayName: 'Community Fixture', version: '2.0.0', minHostVersion: '3.1.26',
  repoPath: 'plugins/author/fixture-app', zhTitle: '', enTitle: '', zhDescription: '', enDescription: '',
  zhCredit: '', enCredit: '', zhReadme: null, enReadme: 'README.md', authorDisplay: '',
  exampleQueries: [], iconPath: null, darkIconPath: null,
  versionKnown: true, stale: false, fetchedAt: null, permissionsProof: 'commit',
};
const catalog = {
  items: [candidate], sourceRevision: 'source-one', snapshotRevision: 'snapshot-one',
  lastSyncAt: new Date().toISOString(), fromCache: true, staleWarning: null,
};
const bootstrap = {
  ...context, sourceRevision: catalog.sourceRevision, pendingActions: [],
  settings: { rawBaseUrl: '', gitCloneUrl: '', apiBaseUrl: '', maxBackupsPerPlugin: 5, downloadMethod: 'auto', hasGithubToken: false },
};
const preview = {
  pluginId: local.pluginId, intent: 'update', installedVersion: local.version, version: candidate.version,
  permissions: [], permissionsKnown: true, permissionsValid: true, permissionsDeclaration: {}, unknownPermissions: [],
  minHostVersion: '3.2.0', sourceCommit: 'staged-commit', previewToken: 'staging-token',
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const failure = (code, status) => json({ code, message: code }, status);

async function waitFor(check, message) {
  const deadline = Date.now() + 2000;
  while (!check() && Date.now() < deadline) await delay(5);
  assert.ok(check(), message);
}

async function openPage(t, fetcher) {
  const root = path.join(process.env.MINIAPP_MARKET_PACKAGE_ROOT, 'miniapp', 'client');
  const [html, script] = await Promise.all([
    readFile(path.join(root, 'index.html'), 'utf8'),
    readFile(path.join(root, 'assets/app.js'), 'utf8'),
  ]);
  const dom = new JSDOM(html, { url: 'http://market.test/market', runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => {
    dom.window.dispatchEvent(new dom.window.Event('pagehide'));
    dom.window.close();
  });
  dom.window.AbortSignal = AbortSignal;
  dom.window.AbortController = AbortController;
  dom.window.fetch = fetcher;
  const bundle = new SourceTextModule(script, { context: dom.getInternalVMContext() });
  await bundle.link((specifier) => assert.fail(`Unexpected module import ${specifier}`));
  await bundle.evaluate();
  const { document } = dom.window;
  const click = (selector, label) => {
    const target = [...document.querySelectorAll(selector)].find(node => !label || node.textContent.trim() === label);
    assert.ok(target, `click target: ${selector} ${label ?? ''}`);
    assert.ok(!target.disabled, `target disabled: ${selector}`);
    target.click();
  };
  return { document, click };
}

test('an obsolete preview cannot reopen confirmation or clear a newer preview while local actions remain available', async (t) => {
  let catalogRequest;
  const previewRequests = [];
  const reads = { installed: 0, backups: 0, install: 0, uninstall: 0 };
  const { document, click } = await openPage(t, (input, options) => {
    const { pathname, searchParams } = new URL(input, 'http://market.test');
    switch (pathname) {
      case '/api/v2/installed': reads.installed++; return json({ context, items: [local] });
      case '/api/v2/backups': reads.backups++; return json({ context, backups: [] });
      case '/api/v2/bootstrap': return json(bootstrap);
      case '/api/v2/catalog':
        if (searchParams.has('refresh')) return new Promise(resolve => { catalogRequest = resolve; });
        return json(catalog);
      case '/api/v2/install-preview':
        return new Promise(resolve => { previewRequests.push({ resolve, signal: options.signal, body: JSON.parse(options.body) }); });
      case '/api/v2/install':
        reads.install++;
        assert.deepEqual(JSON.parse(options.body), { pluginId: local.pluginId, previewToken: 'staging-token', confirmPermissions: true });
        return failure('INSTALL_FAILED', 500);
      case '/api/v2/uninstall':
        reads.uninstall++;
        assert.deepEqual(JSON.parse(options.body), { pluginId: local.pluginId, targetRevision: 'target-one', confirm: true });
        return failure('TARGET_CHANGED', 409);
      default: return failure('NOT_FOUND', 404);
    }
  });
  const text = id => document.getElementById(id).textContent;
  await waitFor(() => text('grid').includes(candidate.displayName), 'community catalog rendered');
  click('.card-action');
  click('.drawer-foot .btn-primary');
  await waitFor(() => previewRequests.length === 1, 'first preview requested');
  click('.modal-close');
  await waitFor(() => previewRequests[0].signal.aborted, 'closing progress cancels first preview');
  click('#btn-sync');
  await waitFor(() => catalogRequest && reads.installed === 2 && reads.backups === 2, 'local refresh runs while the catalog is blocked');

  click('[data-tab=installed]');
  await waitFor(() => reads.installed === 3 && text('grid').includes(local.displayName) && document.querySelector('#status-dot.is-ok'),
    'local inventory rendered before network');
  click('.card-action');
  assert.match(text('drawer'), /3\.2\.0/);
  click('.drawer-foot .btn-danger');
  click('.modal-foot .btn-danger');
  await waitFor(() => reads.uninstall === 1 && reads.installed === 4 && reads.backups === 3, 'failed write reread both local resources');

  click('[data-tab=discover]');
  click('.card-action');
  click('.drawer-foot .btn-primary');
  await waitFor(() => previewRequests.length === 2, 'second preview requested');
  assert.deepEqual(previewRequests[1].body, {
    pluginId: local.pluginId, targetRevision: local.targetRevision, sourceRevision: 'source-one', intent: 'update',
  });
  previewRequests[0].resolve(json({ ...preview, sourceCommit: 'obsolete-commit' }));
  await delay(20);
  assert.doesNotMatch(text('modal-root'), /obsolete-commit/);
  assert.equal(document.querySelectorAll('.modal-layer').length, 1);

  previewRequests[1].resolve(json(preview));
  await waitFor(() => text('modal-root').includes('staged-commit'), 'latest preview populated explicit confirmation');
  assert.equal(reads.install, 0);
  click('.modal-foot .btn-primary');
  await waitFor(() => reads.install === 1 && reads.installed === 5 && reads.backups === 4, 'failed install reread both local resources');
  assert.equal(document.querySelectorAll('.modal-layer').length, 0, 'previous confirmation cannot be reused');
  catalogRequest(failure('CATALOG_UNAVAILABLE', 502));
});

test('local inventory refreshes on visibility, tab entry and Sync while the network catalog is unavailable', async (t) => {
  let items = [local];
  let backups = [];
  let holdInstalled = false;
  let finishInstalled;
  let catalogSync;
  let catalogRefresh;
  const reads = { installed: 0, backups: 0 };
  const { document, click } = await openPage(t, (input, options) => {
    const { pathname, searchParams } = new URL(input, 'http://market.test');
    switch (pathname) {
      case '/api/v2/installed':
        reads.installed++;
        if (holdInstalled) return new Promise(resolve => { finishInstalled = resolve; });
        return json({ context, items });
      case '/api/v2/backups': reads.backups++; return json({ context, backups });
      case '/api/v2/bootstrap': return json(bootstrap);
      case '/api/v2/catalog':
        if (searchParams.has('cacheOnly')) return json({ ...catalog, lastSyncAt: new Date(0).toISOString() });
        if (searchParams.has('refresh')) catalogRefresh = options.signal;
        else catalogSync = options.signal;
        return new Promise(resolve => {
          options.signal.addEventListener('abort', () => resolve(failure('CATALOG_UNAVAILABLE', 502)), { once: true });
        });
      default: return failure('NOT_FOUND', 404);
    }
  });
  const count = tab => document.querySelector(`[data-count=${tab}]`).textContent;
  const grid = () => document.getElementById('grid').textContent;
  const backup = backupId => ({
    backupId, pluginId: local.pluginId, displayName: local.displayName, version: local.version,
    reason: 'update', createdAt: '2026-01-15T00:00:00Z', fileCount: 1,
    path: `/fixture/backups/${backupId}`, targetRevision: local.targetRevision, managed: true, protected: false,
  });
  await waitFor(() => catalogSync && count('installed') === '1' && count('backups') === '0', 'boot loads both local snapshots');
  assert.deepEqual(reads, { installed: 1, backups: 1 });

  click('[data-tab=installed]');
  await waitFor(() => reads.installed === 2 && grid().includes('v1.0.0') && document.querySelector('#status-dot.is-ok'),
    'initial installed snapshot is ready');
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  document.dispatchEvent(new document.defaultView.Event('visibilitychange'));

  items = [{ ...local, version: '1.1.0', targetRevision: 'target-two' }];
  backups = [backup('external-update')];
  holdInstalled = true;
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  document.dispatchEvent(new document.defaultView.Event('visibilitychange'));
  await waitFor(() => finishInstalled && count('backups') === '1', 'returning to the page refreshes backups while the installed read is pending');
  assert.match(grid(), /v1\.0\.0/, 'the previous installed snapshot remains visible while it refreshes');
  holdInstalled = false;
  finishInstalled(json({ context, items }));
  await waitFor(() => grid().includes('v1.1.0'), 'returning to the page refreshes the installed inventory');

  items = [{ ...local, version: '1.2.0', targetRevision: 'target-three' }];
  click('[data-tab=discover]');
  await waitFor(() => !catalogSync.aborted, 'the network catalog is pending again');
  click('[data-tab=installed]');
  await waitFor(() => grid().includes('v1.2.0'), 'returning to Installed reads external changes again');

  backups = [backup('external-tab-backup')];
  click('[data-tab=backups]');
  await waitFor(() => document.querySelector('[data-backup-id=external-tab-backup]'), 'entering Backups reads external changes again');

  items = [...items, { ...local, pluginId: 'second-app', path: '/fixture/plugins/second-app' }];
  backups = [backup('external-sync-backup')];
  click('#btn-sync');
  await waitFor(() => catalogRefresh && count('installed') === '2' && document.querySelector('[data-backup-id=external-sync-backup]'),
    'Sync refreshes both local lists while the network request remains pending');
  assert.equal(catalogRefresh.aborted, false);
});

for (const recovery of ['retry', 'reopen']) {
  test(`a partial README shows the available text and recovers on ${recovery}`, async t => {
    let requests = 0;
    const { document, click } = await openPage(t, input => {
      const { pathname, searchParams } = new URL(input, 'http://market.test');
      switch (pathname) {
        case '/api/v2/installed': return json({ context, items: [] });
        case '/api/v2/backups': return json({ context, backups: [] });
        case '/api/v2/bootstrap': return json(bootstrap);
        case '/api/v2/catalog': return json(catalog);
        case '/api/v2/plugin/fixture-app': {
          if (!searchParams.has('cacheOnly')) requests++;
          return json({
            item: candidate, sourceRevision: catalog.sourceRevision, snapshotRevision: catalog.snapshotRevision,
            capabilities: null, permissions: [], minHostVersion: null, readmeLoaded: requests >= 2,
            readme: { en: requests >= 2 ? 'Recovered English' : null, zh: requests ? '中文文档' : null,
              dataAndAccessSection: null, testedEnvSection: null },
          });
        }
        default: return failure('NOT_FOUND', 404);
      }
    });
    const drawer = () => document.querySelector('#drawer').textContent;
    await waitFor(() => document.querySelector('.card-action'), 'catalog ready');
    click('.card-action');
    await waitFor(() => drawer().includes('中文文档'), 'the successful translation remains readable');
    click('#drawer .readme-tabs button:last-child');
    assert.doesNotMatch(drawer(), /No English README|没有英文 README|ships no README|没有附带 README/);
    assert.match(drawer(), /Retry|重试/);
    if (recovery === 'retry') {
      click('#drawer .drawer-body button', drawer().includes('重试') ? '重试' : 'Retry');
    } else {
      click('.drawer-close');
      click('.card-action');
    }
    await waitFor(() => requests === 2, 'recovery requests missing text');
    click('#drawer .readme-tabs button:last-child');
    await waitFor(() => drawer().includes('Recovered English'), 'recovered translation can be read');
    assert.doesNotMatch(drawer(), /Retry|重试/);
  });
}

async function openUpdates(t) {
  const state = { installedUnavailable: false, catalogUnavailable: false, installedReads: 0, catalogReads: 0 };
  const { document, click } = await openPage(t, input => {
    switch (new URL(input, 'http://market.test').pathname) {
      case '/api/v2/installed':
        state.installedReads++;
        return state.installedUnavailable ? failure('INSTALLED_UNAVAILABLE', 500) : json({ context, items: [local] });
      case '/api/v2/backups': return json({ context, backups: [] });
      case '/api/v2/bootstrap': return json(bootstrap);
      case '/api/v2/catalog':
        state.catalogReads++;
        return state.catalogUnavailable ? failure('CATALOG_UNAVAILABLE', 502)
          : json({ ...catalog, fromCache: false, items: [{ ...candidate, version: local.version }] });
      default: return failure('NOT_FOUND', 404);
    }
  });
  const count = tab => document.querySelector(`[data-count=${tab}]`).textContent;
  await waitFor(() => count('updates') === '0', 'initial catalog and installed inventory are ready');
  return { document, count, click, state };
}

test('Updates Retry rereads installed inventory after a failed visibility refresh', async (t) => {
  const { document, click, count, state } = await openUpdates(t);

  state.installedUnavailable = true;
  document.dispatchEvent(new document.defaultView.Event('visibilitychange'));
  click('[data-tab=updates]');
  await waitFor(() => !document.querySelector('#empty').hidden && document.querySelector('#empty button'),
    'Updates shows Retry after the installed read fails');
  assert.equal(count('installed'), '1', 'the previous installed snapshot is available');
  assert.equal(count('updates'), '—');
  assert.equal(state.installedReads, 2);

  state.installedUnavailable = false;
  const catalogReads = state.catalogReads;
  click('#empty button');
  await waitFor(() => count('updates') === '0', 'retry recovers the update count through a fresh installed read');
  assert.equal(state.installedReads, 3);
  assert.equal(state.catalogReads, catalogReads);
});

test('Updates Retry refreshes an unavailable catalog and Installed still exposes local actions', async (t) => {
  const { document, click, count, state } = await openUpdates(t);
  click('[data-tab=updates]');

  state.catalogUnavailable = true;
  click('#btn-sync');
  await waitFor(() => document.querySelector('#status-dot.is-warn') && document.querySelector('#empty button'),
    'Updates shows Retry after the catalog refresh fails');
  const installedReads = state.installedReads;
  const catalogReads = state.catalogReads;
  click('#empty button');
  await waitFor(() => state.catalogReads === catalogReads + 1 && document.querySelector('#status-dot.is-warn'),
    'retry refreshes the still-unavailable catalog');
  assert.equal(state.installedReads, installedReads);

  click('[data-tab=installed]');
  await waitFor(() => document.querySelector('#status-dot.is-ok') && document.querySelector('.card-action'),
    'Installed loads independently of the catalog');
  assert.equal(count('installed'), '1');
  click('.card-action');
  assert.ok(document.querySelector('.drawer-foot .btn-danger'), 'local uninstall is available');
});

test('a local-only description is searchable and visible on the card and in the drawer in both languages', async t => {
  const item = { ...local, description: 'Offline description needle', marketManaged: false };
  const { document, click } = await openPage(t, input => {
    switch (new URL(input, 'http://market.test').pathname) {
      case '/api/v2/installed': return json({ context, items: [item] });
      case '/api/v2/backups': return json({ context, backups: [] });
      case '/api/v2/bootstrap': return json(bootstrap);
      case '/api/v2/catalog': return json({ ...catalog, items: [] });
      default: return failure('NOT_FOUND', 404);
    }
  });
  click('[data-tab=installed]');
  await waitFor(() => document.querySelector('.card-action'), 'local-only card loaded');
  const search = document.querySelector('#search');
  const languages = new Set();
  for (let i = 0; i < 2; i++) {
    languages.add(document.querySelector('#btn-lang').textContent);
    search.value = 'NEEDLE';
    search.dispatchEvent(new document.defaultView.Event('input'));
    assert.equal(document.querySelector('.card-desc')?.textContent, item.description);
    click('.card-action');
    assert.ok(document.querySelector('#drawer').textContent.includes(item.description));
    click('.drawer-close');
    click('#btn-lang');
  }
  assert.equal(languages.size, 2);
});

test('download source examples match the defaults and explain the API and Raw requests in both languages', async t => {
  const { DEFAULT_API_BASE, DEFAULT_RAW_BASE, DEFAULT_GIT_CLONE_URL } = await import('../miniapp/node/http-utils.mjs');
  const saves = [];
  const { document, click } = await openPage(t, (input, options) => {
    switch (new URL(input, 'http://market.test').pathname) {
      case '/api/v2/installed': return json({ context, items: [] });
      case '/api/v2/backups': return json({ context, backups: [] });
      case '/api/v2/bootstrap': return json(bootstrap);
      case '/api/v2/catalog': return json(catalog);
      case '/api/v2/git': return json({ gitAvailable: false, gitVersion: null });
      case '/api/v2/settings': {
        const payload = JSON.parse(options.body);
        saves.push(payload);
        return json({ sourceRevision: catalog.sourceRevision, settings: { ...bootstrap.settings, ...payload } });
      }
      default: return failure('NOT_FOUND', 404);
    }
  });
  await waitFor(() => document.querySelector('.card-action'), 'market ready');
  const hints = new Set();
  for (let i = 0; i < 2; i++) {
    click('#btn-settings');
    await waitFor(() => document.querySelector('#settings-api-base'), 'settings ready');
    const api = document.querySelector('#settings-api-base');
    const raw = document.querySelector('#settings-raw-base');
    const git = document.querySelector('#settings-git-clone');
    assert.equal(api.placeholder, DEFAULT_API_BASE);
    assert.equal(raw.placeholder, DEFAULT_RAW_BASE);
    assert.equal(git.placeholder, DEFAULT_GIT_CLONE_URL);
    const hint = api.closest('.field').querySelector('.field-hint').textContent;
    hints.add(hint);
    assert.match(hint, /commit|提交/i);
    assert.match(hint, /tree|文件树/i);
    assert.doesNotMatch(hint, /archive|压缩包/i);
    for (const field of [api, raw, git]) field.value = field.placeholder;
    click('.modal-foot .btn-primary');
    await waitFor(() => !document.querySelector('#settings-api-base'), 'settings saved');
    assert.equal(saves[i].apiBaseUrl, DEFAULT_API_BASE);
    assert.equal(saves[i].rawBaseUrl, DEFAULT_RAW_BASE);
    assert.equal(saves[i].gitCloneUrl, DEFAULT_GIT_CLONE_URL);
    click('#btn-lang');
  }
  assert.equal(hints.size, 2);
});

test('catalog cards and details retain all authors in order across languages', async t => {
  const item = {
    ...candidate,
    enCredit: '[Original](https://example.org/one) · Contributor',
    zhCredit: '[Original](https://example.org/one) · [Contributor](https://example.org/two)',
  };
  const { document, click } = await openPage(t, input => {
    switch (new URL(input, 'http://market.test').pathname) {
      case '/api/v2/installed': return json({ context, items: [] });
      case '/api/v2/backups': return json({ context, backups: [] });
      case '/api/v2/bootstrap': return json(bootstrap);
      case '/api/v2/catalog': return json({ ...catalog, items: [item] });
      default: return failure('NOT_FOUND', 404);
    }
  });
  await waitFor(() => document.querySelector('.card-author'), 'catalog ready');
  for (let i = 0; i < 2; i++) {
    assert.match(document.querySelector('.card-author').textContent, /Original · Contributor/);
    click('.card-action');
    assert.match(document.querySelector('#drawer').textContent, /Original · Contributor/);
    click('.drawer-close');
    click('#btn-lang');
  }
});
