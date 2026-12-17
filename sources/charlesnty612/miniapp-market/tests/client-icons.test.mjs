import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { SourceTextModule } from 'node:vm';
import { JSDOM } from 'jsdom';

const context = {
  selfPluginId: 'miniapp-market', platformSupportsChanges: true,
  pluginsDir: '/fixture/plugins', pluginsDirSource: 'hostProfile', pluginsDirExists: true,
};
const settings = {
  rawBaseUrl: '', gitCloneUrl: '', apiBaseUrl: '', downloadMethod: 'auto',
  maxBackupsPerPlugin: 5, hasGithubToken: false,
};
const catalogItem = {
  pluginId: 'fixture-app', displayName: 'Fixture App', description: 'Fixture description', author: 'Fixture',
  category: 'Productivity', version: '2.0.0', minHostVersion: '3.2.0', minHostVersionKnown: true,
  permissions: [], permissionsKnown: true, permissionsValid: true, permissionsDeclaration: {},
  unknownPermissions: [], capabilities: null, capabilitiesKnown: false, keywords: [],
  repoPath: 'plugins/author/fixture-app', zhTitle: '', enTitle: '', zhDescription: '', enDescription: '',
  zhCredit: '', enCredit: '', zhReadme: null, enReadme: null, authorDisplay: '',
  exampleQueries: [], iconPath: 'icon.png', darkIconPath: null,
  versionKnown: true, stale: false, fetchedAt: null, permissionsProof: 'commit',
};
const json = body => new Response(JSON.stringify(body));
const image = source => new Response(source, { headers: { 'Content-Type': 'image/png' } });

async function openPage(t, fetcher) {
  const root = path.join(process.env.MINIAPP_MARKET_PACKAGE_ROOT, 'miniapp', 'client');
  const [html, script] = await Promise.all([
    readFile(path.join(root, 'index.html'), 'utf8'),
    readFile(path.join(root, 'assets/app.js'), 'utf8'),
  ]);
  const dom = new JSDOM(html, { url: 'http://market.test/market', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  const { document } = window;
  t.after(() => {
    window.dispatchEvent(new window.Event('pagehide'));
    window.close();
  });
  window.AbortSignal = AbortSignal;
  window.AbortController = AbortController;
  window.fetch = fetcher;
  let visibilityState = 'visible';
  Object.defineProperty(document, 'visibilityState', { get: () => visibilityState });

  // Drive visible targets and image decoding in JSDOM while running the packaged client code.
  window.IntersectionObserver = class {
    targets = new Set();
    constructor(callback) { this.callback = callback; }
    observe(target) {
      this.targets.add(target);
      queueMicrotask(() => {
        if (this.targets.has(target) && target.isConnected) this.callback([{ target, isIntersecting: true }], this);
      });
    }
    unobserve(target) { this.targets.delete(target); }
    disconnect() { this.targets.clear(); }
  };
  const imageLoads = [];
  window.URL.createObjectURL = blob => {
    const url = `blob:http://market.test/${imageLoads.length}`;
    imageLoads.push(blob.text());
    return url;
  };
  window.URL.revokeObjectURL = () => {};
  Object.defineProperty(window.HTMLImageElement.prototype, 'naturalWidth', { get: () => 16 });
  Object.defineProperty(window.HTMLImageElement.prototype, 'src', {
    set(url) {
      this.setAttribute('src', url);
      queueMicrotask(() => this.dispatchEvent(new window.Event('load')));
    },
  });

  const bundle = new SourceTextModule(script, { context: dom.getInternalVMContext() });
  await bundle.link(specifier => assert.fail(`Unexpected module import ${specifier}`));
  await bundle.evaluate();
  const click = selector => {
    const target = document.querySelector(selector);
    assert.ok(target && !target.disabled, `click target ${selector} is available`);
    target.click();
  };
  return {
    click,
    document,
    setVisibility(next) {
      visibilityState = next;
      document.dispatchEvent(new window.Event('visibilitychange'));
    },
    async displayedIcon() {
      const img = document.querySelector('.card-icon img');
      return img ? imageLoads[Number(img.getAttribute('src').split('/').at(-1))] : undefined;
    },
  };
}

async function openMarket(t, { cacheHit = true, holdInitialIcon = false, initialInstalled } = {}) {
  let sourceRevision = 'source-one';
  const catalogReads = [];
  const iconReads = [];
  let installedReads = 0;
  const page = await openPage(t, (input, options) => {
    const { pathname, searchParams } = new URL(input, 'http://market.test');
    switch (pathname) {
      case '/api/v2/installed': {
        const result = json({ context, items: [] });
        return ++installedReads === 1 && initialInstalled ? initialInstalled.then(() => result) : result;
      }
      case '/api/v2/backups': return json({ context, backups: [] });
      case '/api/v2/bootstrap': return json({ ...context, sourceRevision, settings, pendingActions: [] });
      case '/api/v2/git': return json({ gitAvailable: false, gitVersion: null });
      case '/api/v2/settings':
        sourceRevision = 'source-two';
        return json({ sourceRevision, settings: { ...settings, ...JSON.parse(options.body) } });
      case '/api/v2/catalog': {
        const cacheOnly = searchParams.has('cacheOnly');
        catalogReads.push({ sourceRevision, cacheOnly });
        if (sourceRevision === 'source-two' && cacheOnly && !cacheHit) {
          return json({ sourceRevision, snapshotRevision: null, items: [], lastSyncAt: null, fromCache: true,
            staleWarning: null, cacheMiss: true });
        }
        return json({ sourceRevision, snapshotRevision: `snapshot-${sourceRevision}`, items: [catalogItem],
          lastSyncAt: new Date().toISOString(), fromCache: cacheOnly, staleWarning: null });
      }
      case '/api/v2/plugin/fixture-app/icon': {
        const source = searchParams.get('sourceRevision');
        const request = { source, snapshot: searchParams.get('snapshotRevision'), signal: options.signal };
        iconReads.push(request);
        if (holdInitialIcon && source === 'source-one') return new Promise(resolve => { request.resolve = () => resolve(image(source)); });
        return image(source);
      }
      default: assert.fail(`Unexpected request ${pathname}`);
    }
  });
  await settle();
  return { ...page, catalogReads, iconReads };
}

test('returning to Discover with a ready catalog restores the remote icon', async t => {
  const { click, displayedIcon, catalogReads } = await openMarket(t);
  assert.equal(await displayedIcon(), 'source-one', 'initial card loads its remote icon');
  for (const tab of ['installed', 'backups']) {
    click(`[data-tab=${tab}]`);
    await settle();
    click('[data-tab=discover]');
    await settle();
    assert.equal(catalogReads.length, 1, 'returning to Discover reuses the ready catalog');
    assert.equal(await displayedIcon(), 'source-one', `returning from ${tab} restores the remote icon`);
  }
});

test('returning from a hidden render restores the remote icon', async t => {
  const installed = Promise.withResolvers();
  const { displayedIcon, catalogReads, iconReads, setVisibility } = await openMarket(t, {
    initialInstalled: installed.promise,
  });
  assert.equal(await displayedIcon(), 'source-one', 'initial card loads its remote icon');
  assert.equal(iconReads.length, 1);

  setVisibility('hidden');
  installed.resolve();
  await settle();
  assert.equal(await displayedIcon(), undefined, 'the local response redraws the hidden card with a monogram');
  assert.equal(iconReads.length, 1, 'the hidden render starts no icon requests');

  setVisibility('visible');
  await settle();
  assert.equal(catalogReads.length, 1, 'showing the page reuses the ready catalog');
  assert.equal(await displayedIcon(), 'source-one', 'showing the page reloads the remote icon');
});

for (const cacheHit of [true, false]) {
  test(`changing source in Discover replaces the remote icon with a ${cacheHit ? 'warm' : 'cold'} cache`, async t => {
    const { click, document, displayedIcon, catalogReads, iconReads } = await openMarket(t, { cacheHit, holdInitialIcon: true });
    const oldIcon = iconReads.at(-1);
    assert.equal(oldIcon?.source, 'source-one');
    assert.ok(oldIcon.resolve, 'the old source icon is still in flight');
    click('#btn-settings');
    document.querySelector('#settings-raw-base').value = 'https://fixture.test/alternate';
    click('.modal-foot .btn-primary');
    await settle();
    assert.ok(oldIcon.signal.aborted, 'changing source aborts the previous icon request');
    assert.deepEqual(catalogReads.slice(1), cacheHit
      ? [{ sourceRevision: 'source-two', cacheOnly: true }]
      : [{ sourceRevision: 'source-two', cacheOnly: true }, { sourceRevision: 'source-two', cacheOnly: false }]);
    assert.equal(iconReads.at(-1).snapshot, 'snapshot-source-two');
    assert.equal(await displayedIcon(), 'source-two', 'the new source supplies the icon for the same plugin ID');
    oldIcon.resolve();
    await settle();
    assert.equal(await displayedIcon(), 'source-two', 'a late old-source response cannot replace the current icon');
  });
}
