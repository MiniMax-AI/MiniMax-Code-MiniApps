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
  await waitFor(() => catalogRequest, 'network catalog refresh is blocked');

  click('[data-tab=installed]');
  await waitFor(() => text('grid').includes(local.displayName), 'local inventory rendered before network');
  click('.card-action');
  assert.match(text('drawer'), /3\.2\.0/);
  click('.drawer-foot .btn-danger');
  click('.modal-foot .btn-danger');
  await waitFor(() => reads.uninstall === 1 && reads.installed === 2 && reads.backups === 2, 'failed write reread both local resources');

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
  await waitFor(() => reads.install === 1 && reads.installed === 3 && reads.backups === 3, 'failed install reread both local resources');
  assert.equal(document.querySelectorAll('.modal-layer').length, 0, 'previous confirmation cannot be reused');
  catalogRequest(failure('CATALOG_UNAVAILABLE', 502));
});
