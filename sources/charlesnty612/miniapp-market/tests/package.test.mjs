import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { SourceTextModule } from 'node:vm';
import { JSDOM } from 'jsdom';

async function reservePort(host) {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, host, resolve);
  });
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function checkAsset(origin, route, contentType) {
  const url = new URL(route, origin);
  const get = await fetch(url);
  assert.equal(get.status, 200, route);
  assert.equal(get.headers.get('content-type'), contentType);
  const head = await fetch(url, { method: 'HEAD' });
  assert.equal(head.status, 200, route);
  assert.equal(head.headers.get('content-type'), contentType);
  assert.equal(await head.text(), '');
  return get.text();
}

async function waitForText(element, expected) {
  const deadline = Date.now() + 2000;
  while (!element.textContent.includes(expected) && Date.now() < deadline) await delay(10);
  assert.ok(element.textContent.includes(expected), `Expected to see ${expected} in ${element.id}`);
}

test('the standalone package serves and runs its production browser entry', { timeout: 8000 }, async (t) => {
  const packageRoot = process.env.MINIAPP_MARKET_PACKAGE_ROOT;
  assert.ok(packageRoot, 'Run npm test to build a standalone package for this test');
  const packageJson = JSON.parse(await readFile(path.join(packageRoot, 'package.json'), 'utf8'));
  const plugin = JSON.parse(await readFile(path.join(packageRoot, '.minimax-plugin/plugin.json'), 'utf8'));
  assert.equal(packageJson.version, plugin.version);
  assert.equal(packageJson.type, 'module');
  assert.deepEqual(packageJson.mcode, { schemaVersion: 2, miniApp: './miniapp/miniapp.json' });
  for (const key of ['dependencies', 'devDependencies', 'scripts']) {
    assert.equal(Object.hasOwn(packageJson, key), false, key);
  }
  const miniApp = JSON.parse(await readFile(path.join(packageRoot, packageJson.mcode.miniApp), 'utf8'));
  const entry = pathToFileURL(path.join(packageRoot, miniApp.runtime.entry)).href;
  const { start } = await import(entry);

  const profile = await mkdtemp(path.join(tmpdir(), 'miniapp-market-profile-'));
  let market;
  let dom;
  t.after(async () => {
    dom?.window.dispatchEvent(new dom.window.Event('pagehide'));
    await market?.dispose();
    dom?.window.close();
    await rm(profile, { recursive: true, force: true });
  });

  const dataDir = path.join(profile, 'v2', 'plugin-data', 'liveboards', plugin.name);
  const manifestDir = path.join(profile, 'plugins', 'package-smoke-app', '.minimax-plugin');
  await mkdir(dataDir, { recursive: true });
  await mkdir(manifestDir, { recursive: true });
  const displayName = 'Standalone Smoke App';
  await writeFile(path.join(manifestDir, 'plugin.json'), JSON.stringify({
    schemaVersion: 1,
    name: 'package-smoke-app',
    displayName,
    version: '1.0.0',
    description: 'An installed plugin for the package smoke test.',
    category: 'Productivity',
    author: 'Test',
    apps: [],
    mcpServers: [],
    skills: [],
  }));
  const host = '127.0.0.1';
  const port = await reservePort(host);
  market = await start({ pluginRoot: packageRoot, dataDir, pluginId: plugin.name, listen: { host, port } }, {
    fetchImpl: async () => new Response('Offline fixture', { status: 503 }),
  });

  const origin = `http://${host}:${port}`;
  const { path: surface } = miniApp.surface;
  assert.equal(surface, '/market');
  const html = await checkAsset(origin, surface, 'text/html; charset=utf-8');
  const script = await checkAsset(origin, '/assets/app.js', 'text/javascript; charset=utf-8');
  await checkAsset(origin, '/assets/styles.css', 'text/css; charset=utf-8');
  assert.equal(script, await readFile(path.join(packageRoot, 'miniapp/client/assets/app.js'), 'utf8'));
  for (const route of ['/assets/app.ts', '/assets/app.js.map', '/assets/i18n.js', '/assets/permissions.js']) {
    for (const method of ['GET', 'HEAD']) {
      const response = await fetch(new URL(route, origin), { method });
      assert.equal(response.status, 404, `${method} ${route}`);
      await response.text();
    }
  }

  dom = new JSDOM(html, {
    url: new URL(surface, origin).href,
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { document } = dom.window;
  const scriptTag = document.querySelector('script[type="module"]');
  assert.equal(scriptTag?.getAttribute('src'), '/assets/app.js');
  dom.window.fetch = async (input, options) => {
    const url = new URL(input, dom.window.location.href);
    assert.equal(url.origin, origin);
    const signal = options?.signal;
    if (!signal) return fetch(url, options);
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal.aborted) abort();
    signal.addEventListener('abort', abort, { once: true });
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } finally {
      signal.removeEventListener('abort', abort);
    }
  };
  const bundle = new SourceTextModule(script, {
    context: dom.getInternalVMContext(),
    identifier: scriptTag.src,
  });
  await bundle.link((specifier) => assert.fail(`Unexpected module import ${specifier}`));
  await bundle.evaluate();

  const installedTab = document.querySelector('[data-tab="installed"]');
  assert.ok(installedTab);
  installedTab.click();
  assert.equal(installedTab.getAttribute('aria-selected'), 'true');
  const grid = document.getElementById('grid');
  assert.ok(grid);
  await waitForText(grid, displayName);
});
