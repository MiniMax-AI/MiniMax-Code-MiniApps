/**
 * End-to-end HTTP tests for the MiniApp Market server.
 *
 * The real `start()` listener is bound to an ephemeral loopback port and driven through `fetch`,
 * while the community repository (README tables, manifests, README sections and icons) is served by
 * a loopback `node:http` fixture. Every path lives inside an `os.tmpdir()` sandbox, so the suite
 * never reads or writes the real `~/.minimax` plugins directory.
 */

import { createServer as createNetServer } from 'node:net';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { start } from '../miniapp/node/server.mjs';
import { BACKUP_ID_RE, OWNERSHIP_MARKER, stampMarketOwnership } from '../miniapp/node/local-plugins.mjs';
import { DEFAULT_API_BASE, DEFAULT_GIT_CLONE_URL, DEFAULT_RAW_BASE } from '../miniapp/node/http-utils.mjs';

const MARKET_ROOT = process.env.MINIAPP_MARKET_PACKAGE_ROOT ?? fileURLToPath(new URL('..', import.meta.url));
const SELF_PLUGIN_ID = 'miniapp-market';
const COMMUNITY_RAW_PREFIX = '/MiniMax-AI/MiniMax-Code-MiniApps/main/';

/** A real 1x1 PNG, so icon bytes can be compared byte for byte. */
const PNG_ICON = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/* ------------------------------------------------------------------------------------------- */
/* Helpers                                                                                      */
/* ------------------------------------------------------------------------------------------- */

function delay(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

async function pathExists(targetPath) {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

/** Binds and releases port 0 so the real listener can take over an ephemeral port. */
async function reservePort() {
  const probe = createNetServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function waitForClosed(baseUrl, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await fetch(`${baseUrl}/api/v2/bootstrap`);
    } catch {
      return true;
    }
    if (Date.now() > deadline) return false;
    await delay(25);
  }
}

async function requestJson(url, options) {
  const response = await fetch(url, options);
  const text = await response.text();
  return { response, text, body: text === '' ? null : JSON.parse(text) };
}

function postJson(url, payload, method = 'POST') {
  return requestJson(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

async function sourceAt(url) {
  const catalog = await requestJson(url + '/api/v2/catalog?cacheOnly=1');
  assert.equal(catalog.response.status, 200, catalog.text);
  assert.equal(typeof catalog.body.sourceRevision, 'string');
  return catalog.body.sourceRevision;
}

function catalogQuery({ sourceRevision, snapshotRevision }) {
  return new URLSearchParams({ sourceRevision, snapshotRevision });
}

async function targetAt(url, pluginId) {
  const local = await requestJson(url + '/api/v2/installed');
  assert.equal(local.response.status, 200, local.text);
  assert.ok(local.body.context.pluginsDir, 'an unresolved directory is not an absent plugin');
  return local.body.items.find((item) => item.pluginId === pluginId)?.targetRevision ?? 'absent';
}

async function previewAt(url, pluginId, intent) {
  const [sourceRevision, targetRevision] = await Promise.all([sourceAt(url), targetAt(url, pluginId)]);
  const preview = await postJson(url + '/api/v2/install-preview', { pluginId, sourceRevision, targetRevision, intent });
  assert.equal(preview.response.status, 200, preview.text);
  assert.equal(preview.body.intent, intent);
  assert.equal(preview.body.permissionsValid, true);
  assert.ok(Array.isArray(preview.body.unknownPermissions));
  return preview.body;
}

function jsonMember(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

async function readInstalledVersion(pluginsDir, pluginId) {
  const manifestPath = path.join(pluginsDir, pluginId, '.minimax-plugin', 'plugin.json');
  return JSON.parse(await readFile(manifestPath, 'utf8')).version;
}

/**
 * Serves the community repository over loopback: the two catalog READMEs, every plugin manifest,
 * plugin READMEs, icons, and the `git/trees` payload used by the API download method.
 */
async function createFakeCommunity() {
  const files = new Map();
  const requests = [];

  const server = createServer((request, response) => {
    const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
    requests.push(`${requestUrl.pathname}${requestUrl.search}`);

    if (requestUrl.pathname.endsWith('/commits/main')) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ sha: 'a'.repeat(40) }));
      return;
    }

    if (requestUrl.pathname === '/repos/MiniMax-AI/MiniMax-Code-MiniApps/git/trees/' + 'a'.repeat(40)) {
      const pluginPrefix = 'plugins/alice/demo-app/';
      const tree = [...files.keys()]
        .filter((key) => key.startsWith(pluginPrefix))
        .map((key) => ({ path: key, type: 'blob', sha: '0'.repeat(40) }));
      tree.push({
        path: 'plugins/alice/demo-app/node_modules/dep/index.js',
        type: 'blob',
        sha: '1'.repeat(40),
      });
      const payload = Buffer.from(jsonMember({ truncated: false, tree }), 'utf8');
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': String(payload.byteLength),
      });
      response.end(payload);
      return;
    }

    const pinnedPrefix = COMMUNITY_RAW_PREFIX.replace('/main/', '/' + 'a'.repeat(40) + '/');
    const rawPrefix = requestUrl.pathname.startsWith(pinnedPrefix) ? pinnedPrefix : COMMUNITY_RAW_PREFIX;
    if (!requestUrl.pathname.startsWith(rawPrefix)) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('not found');
      return;
    }

    let key;
    try {
      key = decodeURIComponent(requestUrl.pathname.slice(rawPrefix.length));
    } catch {
      response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('bad request');
      return;
    }

    const entry = files.get(key);
    if (entry === undefined) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('not found');
      return;
    }

    const bytes = Buffer.isBuffer(entry) ? entry : Buffer.from(entry, 'utf8');
    const contentType = key.endsWith('.png')
      ? 'image/png'
      : key.endsWith('.json')
        ? 'application/json; charset=utf-8'
        : 'text/markdown; charset=utf-8';
    response.writeHead(200, { 'content-type': contentType, 'content-length': String(bytes.byteLength) });
    response.end(bytes);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const { port } = server.address();

  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    get(key) {
      return files.get(key);
    },
    set(key, value) {
      files.set(key, value);
    },
    has(key) {
      return files.has(key);
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function pluginManifest(overrides = {}) {
  return {
    schemaVersion: 1,
    name: 'demo-app',
    displayName: 'Demo App',
    version: '1.0.0',
    description: 'Demonstration MiniApp used by the HTTP tests.',
    author: 'alice',
    icon: 'icon.png',
    category: 'Productivity',
    exampleQueries: ['Open the demo app', '打开演示应用'],
    skills: ['./skills/demo'],
    mcpServers: [],
    agents: [],
    apps: [],
    hooks: [],
    hostBindings: [],
    ...overrides,
  };
}

function packageManifest(version = '1.0.0') {
  return {
    name: 'demo-app',
    version,
    private: true,
    type: 'module',
    mcode: { schemaVersion: 2, miniApp: './miniapp/miniapp.json' },
  };
}

const ZH_PLUGIN_README = [
  '# 演示应用',
  '',
  '用于验证 MiniApp 市场 HTTP 路由的示例应用。',
  '',
  '## 功能',
  '',
  '- 展示权限与说明',
  '',
  '## 数据与权限',
  '',
  '本应用只在本机读取摄像头画面，不做上传。',
  '',
  '## 测试环境',
  '',
  'macOS 15 / Windows 11',
  '',
].join('\n');

const EN_PLUGIN_README = [
  '# Demo App',
  '',
  'Sample MiniApp used to verify the MiniApp Market HTTP routes.',
  '',
  '## Features',
  '',
  '- Shows permissions and documentation',
  '',
  '## Data & access',
  '',
  'Everything stays on the device.',
  '',
  '## Tested environment',
  '',
  '- macOS 15',
  '- Windows 11',
  '',
].join('\n');

const ZH_CATALOG_README = [
  '# MiniApp 社区',
  '',
  '社区贡献的 MiniApp 列表。',
  '',
  '<!-- miniapps-catalog:start -->',
  '| MiniApp | 描述 | 作者 |',
  '| --- | --- | --- |',
  '| [演示应用](plugins/alice/demo-app/) | 用于测试的示例 MiniApp | [alice](https://github.com/alice) |',
  '| [MiniApp 市场](plugins/minimax-ai/miniapp-market/) | 浏览并安装社区 MiniApp | [minimax-ai](https://github.com/minimax-ai) |',
  '<!-- miniapps-catalog:end -->',
  '',
].join('\n');

const EN_CATALOG_README = [
  '# MiniApp Community',
  '',
  'Community contributed MiniApps.',
  '',
  '<!-- miniapps-catalog:start -->',
  '| MiniApp | Description | Author |',
  '| --- | --- | --- |',
  '| [Demo App](plugins/alice/demo-app/) | Sample MiniApp used by the tests | [alice](https://github.com/alice) |',
  '| [MiniApp Market](plugins/minimax-ai/miniapp-market/) | Browse and install community MiniApps | [minimax-ai](https://github.com/minimax-ai) |',
  '<!-- miniapps-catalog:end -->',
  '',
].join('\n');

/* ------------------------------------------------------------------------------------------- */
/* Shared session                                                                               */
/* ------------------------------------------------------------------------------------------- */

describe('MiniApp Market HTTP server', () => {
  let tmpRoot;
  let dataDir;
  let pluginsDir;
  let community;
  let market;
  let baseUrl;

  before(async () => {
    tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'miniapp-market-http-'));
    dataDir = path.join(tmpRoot, 'v2', 'plugin-data', 'liveboards', SELF_PLUGIN_ID);
    pluginsDir = path.join(tmpRoot, 'plugins');
    await mkdir(dataDir, { recursive: true });
    await mkdir(pluginsDir, { recursive: true });
    await mkdir(path.join(tmpRoot, 'v2'), { recursive: true });

    // A locally installed plugin that the community catalog does not list.
    const localTool = path.join(pluginsDir, 'local-tool');
    await mkdir(path.join(localTool, '.minimax-plugin'), { recursive: true });
    await mkdir(path.join(localTool, 'miniapp'), { recursive: true });
    await writeFile(
      path.join(localTool, '.minimax-plugin', 'plugin.json'),
      jsonMember({ schemaVersion: 1, name: 'local-tool', version: '0.3.0', displayName: 'Local Tool', description: 'Organizes local downloads.' }),
      'utf8',
    );
    await writeFile(path.join(localTool, 'miniapp', 'miniapp.json'), jsonMember({ schemaVersion: 1, permissions: { device: ['camera'] } }), 'utf8');

    community = await createFakeCommunity();
    community.set('README.zh-CN.md', ZH_CATALOG_README);
    community.set('README.md', EN_CATALOG_README);
    community.set('plugins/alice/demo-app/.minimax-plugin/plugin.json', jsonMember(pluginManifest()));
    community.set('plugins/alice/demo-app/package.json', jsonMember(packageManifest()));
    community.set(
      'plugins/alice/demo-app/miniapp/miniapp.json',
      jsonMember({
        schemaVersion: 1,
        engines: { mcode: '>=3.1.20' },
        permissions: { device: ['camera'], host: ['navigation.read'] },
        surface: { path: '/demo-app' },
      }),
    );
    community.set('plugins/alice/demo-app/README.zh-CN.md', ZH_PLUGIN_README);
    community.set('plugins/alice/demo-app/README.md', EN_PLUGIN_README);
    community.set('plugins/alice/demo-app/icon.png', PNG_ICON);
    community.set(
      'plugins/minimax-ai/miniapp-market/.minimax-plugin/plugin.json',
      jsonMember({
        schemaVersion: 1,
        name: SELF_PLUGIN_ID,
        displayName: 'MiniApp Market',
        version: '1.0.0',
        author: 'minimax-ai',
        icon: 'icon.png',
      }),
    );
    community.set(
      'plugins/minimax-ai/miniapp-market/miniapp/miniapp.json',
      jsonMember({ schemaVersion: 1, surface: { path: '/market' } }),
    );
    community.set('plugins/minimax-ai/miniapp-market/icon.png', PNG_ICON);

    await writeFile(
      path.join(dataDir, 'settings.json'),
      jsonMember({
        customPluginsDir: path.join(tmpRoot, 'no-longer-used'),
        rawBaseUrl: community.url,
        apiBaseUrl: community.url,
        downloadMethod: 'api',
        maxBackupsPerPlugin: 3,
      }),
      'utf8',
    );

    const port = await reservePort();
    market = await start(
      {
        pluginRoot: MARKET_ROOT,
        dataDir,
        pluginId: SELF_PLUGIN_ID,
        listen: { host: '127.0.0.1', port },
      },
      { platform: 'win32' },
    );
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await market?.dispose();
    await community?.close();
    if (tmpRoot !== undefined) await rm(tmpRoot, { recursive: true, force: true });
  });

  /* --------------------------------------------------------------------------------------- */
  /* Static client                                                                            */
  /* --------------------------------------------------------------------------------------- */

  describe('static client', () => {
    it('serves the market page at /market', async () => {
      const response = await fetch(`${baseUrl}/market`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');

      const html = await response.text();
      assert.ok(html.includes('MiniApp Market'), 'the page should name the market');
      assert.ok(
        html.includes('<script type="module" src="/assets/app.js"></script>'),
        'the page should load the ES module client',
      );
    });

    it('accepts a trailing slash on the market route only', async () => {
      const withSlash = await fetch(`${baseUrl}/market/`);
      assert.equal(withSlash.status, 200);

      const wrongMethod = await fetch(`${baseUrl}/market`, { method: 'POST' });
      assert.equal(wrongMethod.status, 405);
      const body = await wrongMethod.json();
      assert.equal(body.code, 'METHOD_NOT_ALLOWED');
      assert.equal(body.detail.allow, 'GET, HEAD');
      assert.equal(wrongMethod.headers.get('allow'), 'GET, HEAD');
    });

    it('serves the allowlisted client assets with exact content types', async () => {
      const expected = new Map([
        ['styles.css', 'text/css; charset=utf-8'],
        ['app.js', 'text/javascript; charset=utf-8'],
      ]);

      for (const [name, contentType] of expected) {
        const response = await fetch(`${baseUrl}/assets/${name}`);
        assert.equal(response.status, 200, `${name} should be served`);
        assert.equal(response.headers.get('content-type'), contentType, `${name} content type`);
        assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.ok((await response.text()).length > 0, `${name} should not be empty`);
      }
    });

    it('refuses assets outside the allowlist and traversal attempts', async () => {
      for (const name of ['secret.txt', '../package.json', '..%2fpackage.json', 'app.js.map', 'i18n.js', 'permissions.js']) {
        const response = await fetch(`${baseUrl}/assets/${name}`);
        assert.equal(response.status, 404, `${name} must not be served`);
        const body = await response.json();
        assert.equal(body.code, 'not_found');
      }

      const outside = await fetch(`${baseUrl}/package.json`);
      assert.equal(outside.status, 404);
    });
  });

  /* --------------------------------------------------------------------------------------- */
  /* Bootstrap and settings                                                                   */
  /* --------------------------------------------------------------------------------------- */

  describe('bootstrap and settings', () => {
    it('reports a sanitized bootstrap payload', async () => {
      const { response, body, text } = await requestJson(`${baseUrl}/api/v2/bootstrap`);

      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
      assert.equal(response.headers.get('cache-control'), 'no-store');

      assert.equal(body.selfPluginId, SELF_PLUGIN_ID);
      assert.equal(body.platformSupportsChanges, true);
      assert.equal(path.resolve(body.pluginsDir), path.resolve(pluginsDir));
      assert.equal(body.pluginsDirSource, 'hostProfile');
      assert.equal(body.pluginsDirExists, true);
      assert.equal(Object.hasOwn(body, 'gitAvailable'), false);
      assert.equal(typeof body.sourceRevision, 'string');
      const git = await requestJson(baseUrl + '/api/v2/git');
      assert.equal(git.response.status, 200);
      assert.equal(typeof git.body.gitAvailable, 'boolean');
      assert.equal(body.restartRequired, false);
      assert.deepEqual(body.pendingActions, []);
      assert.equal(Object.hasOwn(body, 'lastSyncAt'), false);

      assert.deepEqual(
        Object.keys(body.settings).sort(),
        [
          'apiBaseUrl',
          'downloadMethod',
          'gitCloneUrl',
          'hasGithubToken',
          'maxBackupsPerPlugin',
          'rawBaseUrl',
        ].sort(),
      );
      assert.equal(body.settings.hasGithubToken, false);
      assert.equal(body.settings.downloadMethod, 'api');
      assert.equal(body.settings.maxBackupsPerPlugin, 3);
      assert.equal(body.settings.rawBaseUrl, community.url);
      assert.equal(Object.hasOwn(body.settings, 'githubToken'), false, 'the raw token field must be absent');
      assert.equal(text.includes('githubToken'), false);
    });

    it('stores a GitHub token without ever echoing it back', async () => {
      const secret = 'ghp_HttpTestToken0123456789abcdef';

      const originalSource = await sourceAt(baseUrl);
      const saved = await postJson(`${baseUrl}/api/v2/settings`, { githubToken: secret });
      assert.equal(saved.response.status, 200);
      assert.equal(saved.body.settings.hasGithubToken, true);
      assert.notEqual(saved.body.sourceRevision, originalSource);
      assert.equal(saved.text.includes(secret), false, 'the settings response must not echo the token');
      assert.equal(saved.text.includes('ghp_'), false);

      const bootstrap = await requestJson(`${baseUrl}/api/v2/bootstrap`);
      assert.equal(bootstrap.body.settings.hasGithubToken, true);
      assert.equal(bootstrap.text.includes(secret), false, 'bootstrap must not echo the token');

      const cleared = await postJson(`${baseUrl}/api/v2/settings`, { clearGithubToken: true });
      assert.equal(cleared.response.status, 200);
      assert.equal(cleared.body.settings.hasGithubToken, false);
      assert.equal(cleared.text.includes(secret), false);
      assert.notEqual(cleared.body.sourceRevision, originalSource);
      assert.notEqual(cleared.body.sourceRevision, saved.body.sourceRevision);
    });

    it('resets empty URL fields to the published defaults', async () => {
      const reset = await postJson(`${baseUrl}/api/v2/settings`, {
        rawBaseUrl: '',
        gitCloneUrl: '',
        apiBaseUrl: '',
      });

      assert.equal(reset.response.status, 200);
      assert.equal(reset.body.settings.rawBaseUrl, DEFAULT_RAW_BASE);
      assert.equal(reset.body.settings.gitCloneUrl, DEFAULT_GIT_CLONE_URL);
      assert.equal(reset.body.settings.apiBaseUrl, DEFAULT_API_BASE);
      assert.deepEqual(Object.keys(reset.body).sort(), ['settings', 'sourceRevision']);

      const restored = await postJson(`${baseUrl}/api/v2/settings`, {
        rawBaseUrl: community.url,
        apiBaseUrl: community.url,
        downloadMethod: 'api',
      });
      assert.equal(restored.body.settings.rawBaseUrl, community.url);
      assert.equal(restored.body.settings.apiBaseUrl, community.url);
    });

    it('rejects invalid settings values', async () => {
      const badMethod = await postJson(`${baseUrl}/api/v2/settings`, { downloadMethod: 'ftp' });
      assert.equal(badMethod.response.status, 400);
      assert.equal(badMethod.body.code, 'INVALID_ARGUMENTS');

      const badUrl = await postJson(`${baseUrl}/api/v2/settings`, { rawBaseUrl: 'ftp://example.com' });
      assert.equal(badUrl.response.status, 400);
      assert.equal(badUrl.body.code, 'INVALID_ARGUMENTS');
      assert.equal(badUrl.body.detail.field, 'rawBaseUrl');

      const badDir = await postJson(`${baseUrl}/api/v2/settings`, { customPluginsDir: path.join(tmpRoot, 'other-plugins') });
      assert.equal(badDir.response.status, 400);
      assert.equal(badDir.body.detail.field, 'customPluginsDir');
    });

    it('keeps the source revision for backup settings and rejects an old source reference', async () => {
      const original = await sourceAt(baseUrl);
      const sameSource = await postJson(baseUrl + '/api/v2/settings', { maxBackupsPerPlugin: 3 });
      assert.equal(sameSource.body.sourceRevision, original);
      const rejectedSave = await postJson(baseUrl + '/api/v2/settings', { rawBaseUrl: 'file:///tmp' });
      assert.equal(rejectedSave.response.status, 400);
      assert.equal(await sourceAt(baseUrl), original);

      const next = await postJson(baseUrl + '/api/v2/settings', { gitCloneUrl: 'https://example.com/community' });
      assert.notEqual(next.body.sourceRevision, original);
      const previousRequests = community.requests.length;
      for (const route of ['plugin/demo-app', 'plugin/demo-app/icon']) {
        const stale = await requestJson(baseUrl + '/api/v2/' + route + '?sourceRevision=' + original);
        assert.equal(stale.response.status, 409);
        assert.equal(stale.body.code, 'SOURCE_CHANGED');
      }
      const stalePreview = await postJson(baseUrl + '/api/v2/install-preview', {
        pluginId: 'demo-app', intent: 'install', sourceRevision: original, targetRevision: 'absent',
      });
      assert.equal(stalePreview.response.status, 409);
      assert.equal(stalePreview.body.code, 'SOURCE_CHANGED');
      assert.equal(community.requests.length, previousRequests);
      const reset = await postJson(baseUrl + '/api/v2/settings', { gitCloneUrl: '' });
      assert.notEqual(reset.body.sourceRevision, original);
    });

    it('rejects non-POST settings requests', async () => {
      const response = await fetch(`${baseUrl}/api/v2/settings`);
      assert.equal(response.status, 405);
      assert.equal((await response.json()).code, 'METHOD_NOT_ALLOWED');
    });
  });

  /* --------------------------------------------------------------------------------------- */
  /* Catalog                                                                                  */
  /* --------------------------------------------------------------------------------------- */

  describe('local availability', () => {
    async function startProfile(t, name, overrides = {}) {
      const profile = path.join(tmpRoot, name);
      const data = path.join(profile, 'v2', 'plugin-data', 'liveboards', SELF_PLUGIN_ID);
      const plugins = path.join(profile, 'plugins');
      await mkdir(data, { recursive: true });
      await writeFile(path.join(data, 'settings.json'), jsonMember({
        rawBaseUrl: community.url,
        apiBaseUrl: community.url,
        downloadMethod: 'api',
      }));
      const port = await reservePort();
      const instance = await start({
        pluginRoot: MARKET_ROOT,
        dataDir: data,
        pluginId: SELF_PLUGIN_ID,
        listen: { host: '127.0.0.1', port },
      }, { platform: 'win32', ...overrides });
      t.after(() => instance.dispose());
      return { data, plugins, url: 'http://127.0.0.1:' + port };
    }

    it('distinguishes an empty profile from an unresolved one before preparing a package', async (t) => {
      let remoteRequests = 0;
      const profile = await startProfile(t, 'unresolved', {
        fetchImpl() {
          remoteRequests += 1;
          throw new Error('unexpected remote request');
        },
      });
      const installedUrl = profile.url + '/api/v2/installed';
      const empty = await requestJson(installedUrl);
      assert.equal(empty.response.status, 200);
      assert.equal(empty.body.context.pluginsDir, profile.plugins);
      assert.equal(empty.body.context.pluginsDirExists, false);
      assert.deepEqual(empty.body.items, []);

      await writeFile(profile.plugins, 'This path is a file, not an install directory.');
      const unresolved = await requestJson(installedUrl);
      assert.equal(unresolved.response.status, 200);
      assert.equal(unresolved.body.context.pluginsDir, '');
      assert.equal(unresolved.body.context.pluginsDirSource, 'unresolved');
      assert.equal((await requestJson(profile.url + '/api/v2/backups')).body.context.pluginsDir, '');
      const preview = await postJson(profile.url + '/api/v2/install-preview', {
        pluginId: 'demo-app',
        intent: 'install',
        sourceRevision: await sourceAt(profile.url),
        targetRevision: 'absent',
      });
      assert.equal(preview.response.status, 409);
      assert.equal(preview.body.code, 'HOST_PLUGIN_DIR_UNAVAILABLE');
      assert.equal(remoteRequests, 0);
    });

    it('reads and uninstalls locally while catalog and Git requests hang, then cancels both requests', { timeout: 6000 }, async (t) => {
      const catalogStarted = Promise.withResolvers();
      const catalogAborted = Promise.withResolvers();
      const gitStarted = Promise.withResolvers();
      const gitAborted = Promise.withResolvers();
      function waitForAbort(signal, started, aborted) {
        assert.ok(signal);
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => {
            aborted.resolve();
            reject(signal.reason);
          }, { once: true });
          started.resolve();
        });
      }
      const profile = await startProfile(t, 'offline', {
        fetchImpl: (_, { signal }) => waitForAbort(signal, catalogStarted, catalogAborted),
        execFileImpl: (_, __, { signal }) => waitForAbort(signal, gitStarted, gitAborted),
      });
      const localPlugin = path.join(profile.plugins, 'local-tool');
      await mkdir(profile.plugins);
      await cp(path.join(pluginsDir, 'local-tool'), localPlugin, { recursive: true });
      await stampMarketOwnership(profile.data, localPlugin, localPlugin, 'local-tool');

      const miss = await requestJson(profile.url + '/api/v2/catalog?cacheOnly=1');
      assert.equal(miss.response.status, 200, miss.text);
      assert.equal(miss.body.cacheMiss, true);
      const catalogController = new AbortController();
      const gitController = new AbortController();
      t.after(() => {
        catalogController.abort();
        gitController.abort();
      });
      const catalog = fetch(profile.url + '/api/v2/catalog?refresh=1', { signal: catalogController.signal });
      const git = fetch(profile.url + '/api/v2/git', { signal: gitController.signal });
      const rejectedCatalog = assert.rejects(catalog, { name: 'AbortError' });
      const rejectedGit = assert.rejects(git, { name: 'AbortError' });
      await Promise.all([catalogStarted.promise, gitStarted.promise]);

      const [installed, backups, bootstrap, settings] = await Promise.all([
        requestJson(profile.url + '/api/v2/installed'),
        requestJson(profile.url + '/api/v2/backups'),
        requestJson(profile.url + '/api/v2/bootstrap'),
        postJson(profile.url + '/api/v2/settings', { maxBackupsPerPlugin: 4 }),
      ]);
      assert.equal(installed.response.status, 200);
      assert.equal(installed.body.items[0].pluginId, 'local-tool');
      assert.equal(installed.body.items[0].marketManaged, true);
      assert.deepEqual(backups.body.backups, []);
      assert.equal(bootstrap.response.status, 200);
      assert.equal(settings.response.status, 200);
      const removed = await postJson(profile.url + '/api/v2/uninstall', {
        pluginId: 'local-tool',
        confirm: true,
        targetRevision: installed.body.items[0].targetRevision,
      });
      assert.equal(removed.response.status, 200, removed.text);
      const history = await requestJson(profile.url + '/api/v2/backups');
      assert.equal(history.body.backups[0].backupId, removed.body.backupId);
      assert.equal(history.body.backups[0].targetRevision, 'absent');
      assert.deepEqual((await requestJson(profile.url + '/api/v2/installed')).body.items, []);

      catalogController.abort();
      gitController.abort();
      await Promise.all([rejectedCatalog, rejectedGit, catalogAborted.promise, gitAborted.promise]);
    });

    it('keeps installed data available when the uncached remote catalog fails', async (t) => {
      const profile = await startProfile(t, 'offline-uncached', {
        fetchImpl() {
          return Promise.resolve(new Response('Offline', { status: 503 }));
        },
      });
      await mkdir(profile.plugins);
      await cp(path.join(pluginsDir, 'local-tool'), path.join(profile.plugins, 'local-tool'), { recursive: true });

      const remote = await requestJson(profile.url + '/api/v2/catalog?refresh=1');
      assert.equal(remote.response.status, 502, remote.text);
      const installed = await requestJson(profile.url + '/api/v2/installed');
      assert.equal(installed.response.status, 200, installed.text);
      assert.equal(installed.body.items.length, 1);
      const [local] = installed.body.items;
      assert.equal(local.pluginId, 'local-tool');
      assert.equal(local.version, '0.3.0');
      assert.equal(local.description, 'Organizes local downloads.');
      assert.deepEqual(local.permissions.map(({ id }) => id), ['device:camera']);
    });

    it('reports unmanaged local declarations independently of published declarations', async (t) => {
      const profile = await startProfile(t, 'unmanaged', {
        // Pin both catalog manifests to the same commit, with all traffic staying on loopback.
        fetchImpl: (url, options) => fetch(community.url + new URL(url).pathname, options),
      });
      const settings = await postJson(profile.url + '/api/v2/settings', { rawBaseUrl: '', apiBaseUrl: '' });
      assert.equal(settings.response.status, 200, settings.text);
      const initial = await requestJson(profile.url + '/api/v2/catalog?refresh=1');
      assert.equal(initial.response.status, 200, initial.text);
      const published = initial.body.items.find(item => item.pluginId === 'demo-app');
      assert.equal(published.version, '1.0.0');
      assert.equal(published.minHostVersion, '3.1.20');

      const root = path.join(profile.plugins, 'demo-app');
      await mkdir(path.join(root, '.minimax-plugin'), { recursive: true });
      await mkdir(path.join(root, 'miniapp'));
      await writeFile(path.join(root, '.minimax-plugin', 'plugin.json'), jsonMember(pluginManifest({ version: '1.1.0' })));
      const manifest = path.join(root, 'miniapp', 'miniapp.json');
      await writeFile(manifest, jsonMember({
        schemaVersion: 1, engines: { mcode: '>=3.2.0' }, permissions: { device: ['microphone'] },
      }));

      const [inventory, detail] = await Promise.all([
        requestJson(profile.url + '/api/v2/installed'),
        requestJson(profile.url + '/api/v2/plugin/demo-app?' + catalogQuery(initial.body)),
      ]);
      assert.equal(inventory.response.status, 200, inventory.text);
      assert.equal(detail.response.status, 200, detail.text);
      const [local] = inventory.body.items;
      assert.equal(local.pluginId, 'demo-app');
      assert.equal(local.marketManaged, false);
      assert.equal(local.targetRevision, null);
      assert.equal(local.version, '1.1.0');
      assert.equal(local.minHostVersion, '3.2.0');
      assert.deepEqual(local.permissions.map(({ id }) => id), ['device:microphone']);
      assert.equal(detail.body.item.version, '1.0.0');
      assert.equal(detail.body.minHostVersion, '3.1.20');
      assert.deepEqual(detail.body.permissions.map(({ id }) => id), ['device:camera', 'host:navigation.read']);

      // Neither an absent bound nor an unreadable declaration inherits a different release's minimum.
      for (const contents of [jsonMember({ schemaVersion: 1 }), '{broken']) {
        await writeFile(manifest, contents);
        const unverified = await requestJson(profile.url + '/api/v2/installed');
        assert.equal(unverified.response.status, 200, unverified.text);
        assert.equal(unverified.body.items[0].minHostVersion, null);
      }
    });

    it('preserves remote permission knowledge in the catalog and detail', async (t) => {
      const profile = await startProfile(t, 'remote-permissions');
      const manifestPath = 'plugins/alice/demo-app/miniapp/miniapp.json';
      const original = community.get(manifestPath);
      t.after(() => community.set(manifestPath, original));

      for (const [label, permissions, known] of [
        ['malformed', { device: 'camera' }, false],
        ['unknown', { futureDomain: ['read'] }, false],
        ['known empty', {}, true],
      ]) {
        await t.test(label, async () => {
          community.set(manifestPath, jsonMember({ schemaVersion: 1, permissions }));
          const inventory = await requestJson(profile.url + '/api/v2/catalog?refresh=1');
          assert.equal(inventory.response.status, 200, inventory.text);
          const remote = inventory.body.items.find(item => item.pluginId === 'demo-app');
          assert.deepEqual(remote.miniappManifest.permissions, permissions);
          assert.equal(remote.permissionsKnown, known);

          const detail = await requestJson(profile.url + '/api/v2/plugin/demo-app?' + catalogQuery(inventory.body));
          assert.equal(detail.response.status, 200, detail.text);
          assert.equal(detail.body.item.permissionsKnown, known);
          assert.deepEqual(remote.permissions, []);
          assert.deepEqual(detail.body.permissions, []);
        });
      }
    });

    it('preserves installed permission knowledge', async (t) => {
      const profile = await startProfile(t, 'local-permissions');
      const root = path.join(profile.plugins, 'demo-app');
      await mkdir(path.join(root, '.minimax-plugin'), { recursive: true });
      await mkdir(path.join(root, 'miniapp'));
      await writeFile(path.join(root, '.minimax-plugin', 'plugin.json'), jsonMember(pluginManifest()));
      const manifestPath = path.join(root, 'miniapp', 'miniapp.json');
      const inventory = await requestJson(profile.url + '/api/v2/catalog?refresh=1');
      assert.equal(inventory.response.status, 200, inventory.text);
      const remote = inventory.body.items.find(item => item.pluginId === 'demo-app');
      assert.equal(remote.permissionsKnown, true);
      assert.ok(remote.permissions.length > 0);

      for (const [label, permissions, known] of [
        ['malformed', { device: 'camera' }, false],
        ['unknown', { futureDomain: ['read'] }, false],
        ['known empty', {}, true],
      ]) {
        await t.test(label, async () => {
          await writeFile(manifestPath, jsonMember({ schemaVersion: 1, permissions }));
          const installed = await requestJson(profile.url + '/api/v2/installed');
          assert.equal(installed.response.status, 200, installed.text);
          assert.equal(installed.body.items[0].permissionsKnown, known);
          assert.deepEqual(installed.body.items[0].permissions, []);
        });
      }
    });

    it('reports the host version and read-only status of a manually copied market', async (t) => {
      const profile = await startProfile(t, 'manual-self');
      const root = path.join(profile.plugins, SELF_PLUGIN_ID);
      await mkdir(path.join(root, '.minimax-plugin'), { recursive: true });
      await mkdir(path.join(root, 'miniapp'));
      await writeFile(path.join(root, '.minimax-plugin', 'plugin.json'),
        jsonMember(pluginManifest({ name: SELF_PLUGIN_ID, version: '1.1.0' })));
      await writeFile(path.join(root, 'miniapp', 'miniapp.json'),
        jsonMember({ schemaVersion: 1, engines: { mcode: '>=3.1.26' } }));
      const installed = await requestJson(profile.url + '/api/v2/installed');
      assert.equal(installed.response.status, 200, installed.text);
      const [self] = installed.body.items;
      assert.equal(self.pluginId, SELF_PLUGIN_ID);
      assert.equal(self.isSelf, true);
      assert.equal(self.marketManaged, false);
      assert.equal(self.targetRevision, null);
      assert.equal(self.minHostVersion, '3.1.26');
    });

    it('distinguishes an incomplete installed version from a genuine zero version', async (t) => {
      const profile = await startProfile(t, 'incomplete-version');
      const installedPath = path.join(profile.plugins, 'demo-app');
      const manifestPath = path.join(installedPath, '.minimax-plugin', 'plugin.json');
      await mkdir(profile.plugins);
      await cp(path.join(pluginsDir, 'local-tool'), installedPath, { recursive: true });
      await writeFile(path.join(installedPath, 'miniapp', 'miniapp.json'), jsonMember({
        schemaVersion: 1,
        engines: { mcode: '>=3.2.0' },
        permissions: { device: ['camera'] },
      }));
      const candidateManifest = 'plugins/alice/demo-app/.minimax-plugin/plugin.json';
      const original = community.get(candidateManifest);
      const packagePath = 'plugins/alice/demo-app/package.json';
      const originalPackage = community.get(packagePath);
      community.set(candidateManifest, jsonMember(pluginManifest({ version: '1.1.0' })));
      community.set(packagePath, jsonMember(packageManifest('1.1.0')));
      t.after(() => {
        community.set(candidateManifest, original);
        community.set(packagePath, originalPackage);
      });
      await writeFile(manifestPath, jsonMember(pluginManifest({ version: '1.2' })));
      await stampMarketOwnership(profile.data, installedPath, installedPath, 'demo-app');

      const catalog = await requestJson(profile.url + '/api/v2/catalog?refresh=1');
      assert.equal(catalog.response.status, 200, catalog.text);
      const candidate = await requestJson(profile.url + '/api/v2/plugin/demo-app?' + catalogQuery(catalog.body));
      assert.equal(candidate.response.status, 200, candidate.text);
      assert.equal(candidate.body.item.version, '1.1.0');
      assert.equal(candidate.body.item.versionKnown, true);
      assert.equal(candidate.body.minHostVersion, null);

      const installed = await requestJson(profile.url + '/api/v2/installed');
      assert.equal(installed.response.status, 200, installed.text);
      const [local] = installed.body.items;
      assert.equal(local.marketManaged, true);
      assert.equal(local.version, null);
      assert.equal(local.versionKnown, false);
      assert.equal(local.minHostVersion, '3.2.0');
      const blocked = await postJson(profile.url + '/api/v2/install-preview', {
        pluginId: 'demo-app',
        sourceRevision: catalog.body.sourceRevision,
        targetRevision: local.targetRevision,
        intent: 'update',
      });
      assert.equal(blocked.response.status, 409, blocked.text);
      assert.equal(blocked.body.code, 'TARGET_CHANGED');

      await writeFile(manifestPath, jsonMember(pluginManifest({ version: '0.0.0' })));
      await rm(path.join(installedPath, OWNERSHIP_MARKER));
      await stampMarketOwnership(profile.data, installedPath, installedPath, 'demo-app');
      const genuineZero = await requestJson(profile.url + '/api/v2/installed');
      assert.equal(genuineZero.response.status, 200, genuineZero.text);
      assert.equal(genuineZero.body.items[0].version, '0.0.0');
      assert.equal(genuineZero.body.items[0].versionKnown, true);
      const preview = await previewAt(profile.url, 'demo-app', 'update');
      assert.equal(preview.version, '1.1.0');
    });

    it('keeps unknown backup state independent and shows legacy history read-only', async (t) => {
      const profile = await startProfile(t, 'legacy-backup');
      const backups = path.join(profile.data, 'backups');
      await writeFile(backups, 'corrupt backup root');
      const failed = await requestJson(profile.url + '/api/v2/backups');
      assert.equal(failed.response.status, 409);
      assert.equal(failed.body.code, 'BACKUP_DIRECTORY_UNAVAILABLE');
      const installed = await requestJson(profile.url + '/api/v2/installed');
      assert.equal(installed.response.status, 200);
      assert.deepEqual(installed.body.items, []);
      await rm(backups);

      const backupId = '20240101T000000Z-abcdef';
      const backup = path.join(backups, 'local-tool', backupId);
      await mkdir(backup, { recursive: true });
      await cp(path.join(pluginsDir, 'local-tool'), path.join(backup, 'payload'), { recursive: true });
      await writeFile(path.join(backup, 'meta.json'), jsonMember({ pluginId: 'local-tool', backupId, version: '0.3.0' }));
      const history = await requestJson(profile.url + '/api/v2/backups');
      assert.equal(history.response.status, 200);
      assert.equal(history.body.backups.length, 1);
      assert.equal(history.body.backups[0].backupId, backupId);
      assert.equal(history.body.backups[0].version, '0.3.0');
      assert.equal(history.body.backups[0].managed, false);
      assert.equal(history.body.backups[0].targetRevision, null);
      assert.equal(history.body.backups[0].displayName, 'Local Tool');
      const removed = await requestJson(profile.url + '/api/v2/backups/local-tool/' + backupId, { method: 'DELETE' });
      assert.equal(removed.response.status, 404);
      assert.equal(await pathExists(backup), true);
    });
  });

  describe('catalog', () => {
    it('returns the bilingual catalog from the remote repository', async () => {
      const { response, body } = await requestJson(`${baseUrl}/api/v2/catalog?refresh=1`);

      assert.equal(response.status, 200);
      assert.equal(body.fromCache, false);
      assert.equal(body.staleWarning, null);
      assert.equal(typeof body.lastSyncAt, 'string');

      assert.deepEqual(
        body.items.map((item) => item.pluginId),
        ['demo-app', SELF_PLUGIN_ID],
      );

      const demo = body.items[0];
      assert.equal(demo.zhTitle, '演示应用');
      assert.equal(demo.enTitle, 'Demo App');
      assert.equal(demo.zhDescription, '用于测试的示例 MiniApp');
      assert.equal(demo.enDescription, 'Sample MiniApp used by the tests');
      assert.equal(demo.displayName, 'Demo App');
      assert.equal(demo.version, '1.0.0');
      assert.equal(demo.author, 'alice');
      assert.equal(demo.repoPath, 'plugins/alice/demo-app');
      assert.equal(demo.zhReadme, 'README.zh-CN.md');
      assert.equal(demo.enReadme, 'README.md');
      assert.equal(demo.iconPath, 'icon.png');
      assert.equal(demo.minHostVersion, null, 'a moving branch cannot prove a combined host version');
      assert.equal(demo.hasPermissions, true);
      assert.deepEqual(demo.permissions.map((entry) => entry.id), ['device:camera', 'host:navigation.read']);
      assert.equal(demo.capabilities.skillsCount, 1);

      const self = body.items[1];
      assert.equal(self.displayName, 'MiniApp Market');
    });

    it('returns independent catalog and installed payloads', async () => {
      const remote = await requestJson(baseUrl + '/api/v2/catalog?cacheOnly=1');
      assert.equal(remote.response.status, 200);
      assert.equal(remote.body.fromCache, true);
      assert.equal(Object.hasOwn(remote.body, 'localOnlyPlugins'), false);
      assert.equal(Object.hasOwn(remote.body.items[0], 'status'), false);
      assert.equal(remote.body.items[0].permissionsProof, 'branch');
      assert.equal(remote.body.items[0].minHostVersion, null);
      const local = await requestJson(baseUrl + '/api/v2/installed');
      assert.equal(local.response.status, 200);
      assert.deepEqual(local.body.context, {
        pluginsDir,
        pluginsDirSource: 'hostProfile',
        pluginsDirExists: true,
        selfPluginId: SELF_PLUGIN_ID,
        platformSupportsChanges: true,
      });
      assert.deepEqual(local.body.items.map(({ pluginId }) => pluginId), ['local-tool']);
      const [localTool] = local.body.items;
      assert.equal(localTool.version, '0.3.0');
      assert.equal(localTool.hasMiniApp, true);
      assert.equal(localTool.validManifest, true);
      assert.equal(localTool.permissionsKnown, true);
      assert.deepEqual(localTool.permissions.map(({ id }) => id), ['device:camera']);
      assert.equal(localTool.marketManaged, false);
      assert.equal(Object.hasOwn(localTool, 'miniappManifest'), false);
      assert.equal(localTool.targetRevision, null);
    });

    it('serves the cached catalog and invalidates old snapshot references on refresh', async () => {
      const cached = await requestJson(baseUrl + '/api/v2/catalog');
      assert.equal(cached.response.status, 200, cached.text);
      assert.equal(cached.body.fromCache, true);
      assert.equal(cached.body.items.length, 2);

      const refreshed = await requestJson(baseUrl + '/api/v2/catalog?refresh=1');
      assert.equal(refreshed.response.status, 200, refreshed.text);
      assert.equal(refreshed.body.fromCache, false);
      assert.equal(refreshed.body.sourceRevision, cached.body.sourceRevision);
      assert.notEqual(refreshed.body.snapshotRevision, cached.body.snapshotRevision);

      const staleQuery = catalogQuery(cached.body);
      for (const route of ['plugin/demo-app', 'plugin/demo-app/icon']) {
        const stale = await requestJson(baseUrl + '/api/v2/' + route + '?' + staleQuery);
        assert.equal(stale.response.status, 409, stale.text);
        assert.equal(stale.body.code, 'STALE_CATALOG');
      }
    });
  });

  /* --------------------------------------------------------------------------------------- */
  /* Plugin detail and icon                                                                   */
  /* --------------------------------------------------------------------------------------- */

  describe('plugin detail and icon', () => {
    it('returns the hydrated detail payload for the requested catalog snapshot', async () => {
      const catalog = await requestJson(baseUrl + '/api/v2/catalog?cacheOnly=1');
      assert.equal(catalog.response.status, 200, catalog.text);
      const { response, body } = await requestJson(baseUrl + '/api/v2/plugin/demo-app?' + catalogQuery(catalog.body));

      assert.equal(response.status, 200);
      assert.equal(body.item.pluginId, 'demo-app');
      assert.equal(body.sourceRevision, catalog.body.sourceRevision);
      assert.equal(body.snapshotRevision, catalog.body.snapshotRevision);
      assert.equal(body.readmeLoaded, true);

      assert.deepEqual(body.manifest.name, 'demo-app');
      assert.equal(body.miniappManifest.schemaVersion, 1);

      assert.deepEqual(
        body.permissions.map((entry) => ({ id: entry.id, risk: entry.risk })),
        [
          { id: 'device:camera', risk: 'high' },
          { id: 'host:navigation.read', risk: 'low' },
        ],
      );
      assert.equal(body.minHostVersion, null, 'a moving branch cannot prove a combined host version');

      assert.deepEqual(body.capabilities.skills, ['./skills/demo']);
      assert.deepEqual(body.capabilities.mcpServers, []);

      assert.equal(body.readme.zh, ZH_PLUGIN_README);
      assert.equal(body.readme.en, EN_PLUGIN_README);
      assert.equal(body.readme.dataAndAccessSection, '本应用只在本机读取摄像头画面，不做上传。');
      assert.equal(body.readme.testedEnvSection, 'macOS 15 / Windows 11');
      assert.deepEqual(body.readme.sections, {
        zh: {
          dataAndAccess: '本应用只在本机读取摄像头画面，不做上传。',
          testedEnv: 'macOS 15 / Windows 11',
        },
        en: {
          dataAndAccess: 'Everything stays on the device.',
          testedEnv: '- macOS 15\n- Windows 11',
        },
      });
    });

    it('rejects unknown and malformed plugin ids', async () => {
      const catalog = await requestJson(baseUrl + '/api/v2/catalog?cacheOnly=1');
      assert.equal(catalog.response.status, 200, catalog.text);
      const query = catalogQuery(catalog.body);
      const missing = await requestJson(baseUrl + '/api/v2/plugin/not-a-real-plugin?' + query);
      assert.equal(missing.response.status, 404);
      assert.equal(missing.body.code, 'PLUGIN_NOT_FOUND');

      const malformed = await requestJson(baseUrl + '/api/v2/plugin/Bad%20Id?' + query);
      assert.equal(malformed.response.status, 400);
      assert.equal(malformed.body.code, 'INVALID_ARGUMENTS');
      assert.equal(malformed.body.detail.field, 'pluginId');
    });

    it('streams the PNG icon with nosniff headers', async () => {
      const catalog = await requestJson(baseUrl + '/api/v2/catalog?cacheOnly=1');
      assert.equal(catalog.response.status, 200, catalog.text);
      const url = baseUrl + '/api/v2/plugin/demo-app/icon?' + catalogQuery(catalog.body);
      const response = await fetch(url);

      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'image/png');
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(response.headers.get('cache-control'), 'private, no-cache');
      assert.equal(Number(response.headers.get('content-length')), PNG_ICON.byteLength);

      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.equals(PNG_ICON), true, 'the icon bytes should round-trip unchanged');

      // The second request is answered from the on-disk icon cache.
      const requests = community.requests.length;
      const cached = await fetch(url);
      assert.equal(cached.status, 200);
      assert.deepEqual(Buffer.from(await cached.arrayBuffer()), PNG_ICON);
      assert.equal(community.requests.length, requests);
    });
  });

  /* --------------------------------------------------------------------------------------- */
  /* Install, update and lifecycle mutations                                                  */
  /* --------------------------------------------------------------------------------------- */

  describe('install and mutations', () => {
    let updateBackupId;
    let uninstallBackupId;
    let preUpdateTarget;

    it('requires explicit permission confirmation before installing', async () => {
      const refused = await postJson(`${baseUrl}/api/v2/install`, { pluginId: 'demo-app' });
      assert.equal(refused.response.status, 400);
      assert.equal(refused.body.code, 'CONFIRMATION_REQUIRED');
      assert.equal(await pathExists(path.join(pluginsDir, 'demo-app')), false);

      const noBody = await postJson(`${baseUrl}/api/v2/install`, { pluginId: 'demo-app', confirmPermissions: 'yes' });
      assert.equal(noBody.response.status, 400);
      assert.equal(noBody.body.code, 'CONFIRMATION_REQUIRED');

      const wrongMethod = await fetch(`${baseUrl}/api/v2/install`);
      assert.equal(wrongMethod.status, 405);
    });

    it('requires both revisions and a recognized intent before remote preparation', async () => {
      const sourceRevision = await sourceAt(baseUrl);
      const data = { pluginId: 'demo-app', sourceRevision, targetRevision: 'absent', intent: 'install' };
      const requestCount = community.requests.length;
      for (const [field, value] of [['sourceRevision', null], ['targetRevision', ''], ['intent', 'upgrade']]) {
        const malformed = await postJson(baseUrl + '/api/v2/install-preview', { ...data, [field]: value });
        assert.equal(malformed.response.status, 400, malformed.text);
        assert.equal(malformed.body.detail.field, field);
      }
      assert.equal(community.requests.length, requestCount);
    });

    it('installs the plugin from the API download method', async () => {
      const { response, body } = await postJson(`${baseUrl}/api/v2/install`, {
        pluginId: 'demo-app',
        confirmPermissions: true,
        previewToken: (await previewAt(baseUrl, 'demo-app', 'install')).previewToken,
      });

      assert.equal(response.status, 200);
      assert.equal(body.ok, true);
      assert.equal(body.action, 'installed');
      assert.equal(body.pluginId, 'demo-app');
      assert.equal(body.version, '1.0.0');
      assert.equal(body.previousVersion, null);
      assert.equal(body.backupId, null);
      assert.equal(body.method, 'api');
      assert.equal(body.restartRequired, false);

      assert.equal(await readInstalledVersion(pluginsDir, 'demo-app'), '1.0.0');
      assert.equal(await pathExists(path.join(pluginsDir, 'demo-app', 'miniapp', 'miniapp.json')), true);
      assert.equal(await pathExists(path.join(pluginsDir, 'demo-app', 'node_modules')), false);
      assert.deepEqual((await readdir(pluginsDir)).sort(), ['demo-app', 'local-tool'].sort());
    });

    it('reports pending change actions and the newly installed plugin', async () => {
      const bootstrap = await requestJson(`${baseUrl}/api/v2/bootstrap`);
      assert.equal(bootstrap.body.restartRequired, false);
      assert.deepEqual(bootstrap.body.pendingActions.map((action) => action.type), ['installed']);
      assert.equal(bootstrap.body.pendingActions[0].pluginId, 'demo-app');

      const installed = await requestJson(baseUrl + '/api/v2/installed');
      assert.equal(installed.response.status, 200, installed.text);
      const demo = installed.body.items.find((item) => item.pluginId === 'demo-app');
      assert.equal(demo.version, '1.0.0');
      assert.equal(demo.displayName, 'Demo App');
      assert.equal(demo.path, path.join(pluginsDir, 'demo-app'));
      assert.equal(demo.marketManaged, true);
      assert.equal(typeof demo.targetRevision, 'string');
    });

    it('updates to 1.1.0 and stores the previous version as a backup', async () => {
      preUpdateTarget = await targetAt(baseUrl, 'demo-app');
      community.set(
        'plugins/alice/demo-app/.minimax-plugin/plugin.json',
        jsonMember(pluginManifest({ version: '1.1.0' })),
      );
      community.set('plugins/alice/demo-app/package.json', jsonMember(packageManifest('1.1.0')));
      community.set('plugins/alice/demo-app/miniapp/miniapp.json', jsonMember({
        schemaVersion: 1,
        engines: { mcode: '>=3.2.0' },
        permissions: { device: ['microphone'] },
        surface: { path: '/demo-app' },
      }));

      const preview = await previewAt(baseUrl, 'demo-app', 'update');
      assert.equal(preview.minHostVersion, '3.2.0');
      const { response, body } = await postJson(`${baseUrl}/api/v2/install`, {
        pluginId: 'demo-app',
        confirmPermissions: true,
        previewToken: preview.previewToken,
      });

      assert.equal(response.status, 200);
      assert.equal(body.action, 'updated');
      assert.equal(body.version, '1.1.0');
      assert.equal(body.previousVersion, '1.0.0');
      assert.match(body.backupId, BACKUP_ID_RE);
      updateBackupId = body.backupId;

      assert.equal(await readInstalledVersion(pluginsDir, 'demo-app'), '1.1.0');

      const local = await requestJson(baseUrl + '/api/v2/installed');
      const current = local.body.items.find((entry) => entry.pluginId === 'demo-app');
      assert.equal(current.version, '1.1.0');
      assert.equal(current.minHostVersion, preview.minHostVersion);
      assert.deepEqual(current.permissions.map(({ id }) => id), ['device:microphone']);
      const remote = await requestJson(baseUrl + '/api/v2/catalog?cacheOnly=1');
      const candidate = remote.body.items.find((entry) => entry.pluginId === 'demo-app');
      assert.equal(candidate.version, '1.0.0');
      assert.equal(candidate.minHostVersion, null, 'a moving branch cannot prove a combined host version');
      assert.deepEqual(candidate.permissions.map(({ id }) => id), ['device:camera', 'host:navigation.read']);
      const details = await requestJson(baseUrl + '/api/v2/plugin/demo-app?' + catalogQuery(remote.body));
      assert.equal(details.response.status, 200, details.text);
      assert.equal(details.body.minHostVersion, candidate.minHostVersion);
      assert.equal(Object.hasOwn(details.body, 'local'), false);
      assert.equal(Object.hasOwn(details.body, 'backups'), false);

      const backups = await requestJson(`${baseUrl}/api/v2/backups`);
      assert.equal(backups.response.status, 200);
      const update = backups.body.backups.find((entry) => entry.backupId === updateBackupId);
      assert.ok(update, 'the update backup should be listed');
      assert.equal(update.pluginId, 'demo-app');
      assert.equal(update.reason, 'update');
      assert.equal(update.version, '1.0.0');
      assert.equal(update.managed, true);
      assert.equal(update.protected, false);
      assert.equal(update.targetRevision, await targetAt(baseUrl, 'demo-app'));
      assert.ok(update.fileCount > 0);
    });

    it('rejects stale uninstall and rollback confirmations without touching the current version', async () => {
      const uninstall = await postJson(baseUrl + '/api/v2/uninstall', {
        pluginId: 'demo-app', confirm: true, targetRevision: preUpdateTarget,
      });
      assert.equal(uninstall.response.status, 409, uninstall.text);
      assert.equal(uninstall.body.code, 'TARGET_CHANGED');
      const rollback = await postJson(baseUrl + '/api/v2/rollback', {
        pluginId: 'demo-app', backupId: updateBackupId, confirm: true, targetRevision: preUpdateTarget,
      });
      assert.equal(rollback.response.status, 409, rollback.text);
      assert.equal(rollback.body.code, 'TARGET_CHANGED');
      assert.equal(await readInstalledVersion(pluginsDir, 'demo-app'), '1.1.0');
    });

    it('rolls back to the backed-up version', async () => {
      assert.ok(updateBackupId, 'the update backup id is required');

      const { response, body } = await postJson(`${baseUrl}/api/v2/rollback`, {
        pluginId: 'demo-app',
        backupId: updateBackupId,
        confirm: true,
        targetRevision: await targetAt(baseUrl, 'demo-app'),
      });

      assert.equal(response.status, 200);
      assert.equal(body.ok, true);
      assert.equal(body.restoredVersion, '1.0.0');
      assert.match(body.safetyBackupId, BACKUP_ID_RE);
      assert.equal(body.restartRequired, false);

      assert.equal(await readInstalledVersion(pluginsDir, 'demo-app'), '1.0.0');
    });

    it('rejects rollback requests without a valid backup id', async () => {
      const invalid = await postJson(`${baseUrl}/api/v2/rollback`, { pluginId: 'demo-app', backupId: 'nope' });
      assert.equal(invalid.response.status, 400);
      assert.equal(invalid.body.code, 'INVALID_ARGUMENTS');
      assert.equal(invalid.body.detail.field, 'backupId');

      const unknown = await postJson(`${baseUrl}/api/v2/rollback`, {
        pluginId: 'demo-app',
        backupId: '20240101T000000Z-abcdef',
        confirm: true,
        targetRevision: await targetAt(baseUrl, 'demo-app'),
      });
      assert.equal(unknown.response.status, 404);
      assert.equal(unknown.body.code, 'BACKUP_NOT_FOUND');
    });

    it('returns an empty body for HEAD requests on JSON endpoints', async () => {
      const response = await fetch(`${baseUrl}/api/v2/bootstrap`, { method: 'HEAD' });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
      assert.equal(await response.text(), '');
    });

    it('protects the market plugin itself from install, uninstall and rollback', async () => {
      const install = await postJson(`${baseUrl}/api/v2/install`, {
        pluginId: SELF_PLUGIN_ID,
        confirmPermissions: true,
        previewToken: 'placeholder',
      });
      assert.equal(install.response.status, 403);
      assert.equal(install.body.code, 'SELF_PROTECTED');

      const uninstall = await postJson(`${baseUrl}/api/v2/uninstall`, { pluginId: SELF_PLUGIN_ID, confirm: true, targetRevision: 'absent' });
      assert.equal(uninstall.response.status, 403);
      assert.equal(uninstall.body.code, 'SELF_PROTECTED');

      const rollback = await postJson(`${baseUrl}/api/v2/rollback`, {
        pluginId: SELF_PLUGIN_ID,
        backupId: '20240101T000000Z-abcdef',
        confirm: true,
        targetRevision: 'absent',
      });
      assert.equal(rollback.response.status, 403);
      assert.equal(rollback.body.code, 'SELF_PROTECTED');
    });

    it('reports browse-only mode and refuses plugin changes on Linux', async (t) => {
      const port = await reservePort();
      const unsupported = await start(
        {
          pluginRoot: MARKET_ROOT,
          dataDir,
          pluginId: SELF_PLUGIN_ID,
          listen: { host: '127.0.0.1', port },
        },
        { platform: 'linux' },
      );
      t.after(() => unsupported.dispose());
      const unsupportedUrl = `http://127.0.0.1:${port}`;
      const before = (await readdir(pluginsDir)).sort();

      for (const [route, payload] of [
        ['install-preview', { intent: 'install', targetRevision: 'absent', sourceRevision: await sourceAt(unsupportedUrl) }],
        ['install', { confirmPermissions: true, previewToken: 'placeholder' }],
        ['uninstall', { confirm: true, targetRevision: 'absent' }],
        ['rollback', { backupId: '20240101T000000Z-abcdef', confirm: true, targetRevision: 'absent' }],
      ]) {
        const { response, body } = await postJson(`${unsupportedUrl}/api/v2/${route}`, { pluginId: 'demo-app', ...payload });
        assert.equal(response.status, 403, route);
        assert.equal(body.code, 'HOST_UNSUPPORTED', route);
        assert.deepEqual(body.detail, {
          platform: 'linux',
          supportedPlatforms: ['win32', 'darwin'],
          minHostVersion: '3.1.26',
        }, route);
      }

      const bootstrap = await requestJson(`${unsupportedUrl}/api/v2/bootstrap`);
      assert.equal(bootstrap.response.status, 200);
      assert.equal(bootstrap.body.platformSupportsChanges, false);
      assert.equal(bootstrap.body.pluginsDir, pluginsDir);
      assert.deepEqual((await readdir(pluginsDir)).sort(), before);
    });

    it('installs, updates, rolls back and uninstalls on macOS in a fresh profile', async (t) => {
      const profile = path.join(tmpRoot, 'macOS profile');
      const profileData = path.join(profile, 'v2', 'plugin-data', 'liveboards', SELF_PLUGIN_ID);
      const profilePlugins = path.join(profile, 'plugins');
      const defaultPlugins = path.join(tmpRoot, 'default profile', 'plugins');
      const pluginId = 'demo-app';
      const defaultManifest = path.join(defaultPlugins, pluginId, '.minimax-plugin', 'plugin.json');
      const defaultContent = jsonMember(pluginManifest({ version: '0.9.0' }));
      await mkdir(path.dirname(defaultManifest), { recursive: true });
      await writeFile(defaultManifest, defaultContent);
      await mkdir(profileData, { recursive: true });
      await writeFile(path.join(profileData, 'settings.json'), jsonMember({
        customPluginsDir: defaultPlugins,
        rawBaseUrl: community.url,
        apiBaseUrl: community.url,
        downloadMethod: 'api',
      }));

      const port = await reservePort();
      const macMarket = await start({
        pluginRoot: MARKET_ROOT,
        dataDir: profileData,
        pluginId: SELF_PLUGIN_ID,
        listen: { host: '127.0.0.1', port },
      }, { platform: 'darwin' });
      t.after(() => macMarket.dispose());
      const macUrl = `http://127.0.0.1:${port}`;
      const installedDir = path.join(profilePlugins, pluginId);
      async function assertBackupWithoutMetadata(backupId, ...metadataPath) {
        assert.match(backupId, BACKUP_ID_RE);
        const payload = path.join(profileData, 'backups', pluginId, backupId, 'payload');
        assert.equal(await pathExists(path.join(payload, '.minimax-plugin', 'plugin.json')), true);
        assert.equal(await pathExists(path.join(payload, ...metadataPath)), false);
      }

      const { response, body } = await requestJson(`${macUrl}/api/v2/bootstrap`);
      assert.equal(response.status, 200);
      assert.equal(body.platformSupportsChanges, true);
      assert.equal(body.pluginsDir, profilePlugins);
      assert.equal(body.pluginsDirSource, 'hostProfile');
      assert.equal(body.pluginsDirExists, false);
      assert.equal(await pathExists(profilePlugins), false);

      async function install(intent) {
        const preview = await previewAt(macUrl, pluginId, intent);
        const result = await postJson(`${macUrl}/api/v2/install`, {
          pluginId,
          confirmPermissions: true,
          previewToken: preview.previewToken,
        });
        assert.equal(result.response.status, 200, result.text);
        return result.body;
      }

      const upstream = 'plugins/alice/demo-app';
      const manifestKey = `${upstream}/.minimax-plugin/plugin.json`;
      const packageKey = `${upstream}/package.json`;
      const previousManifest = community.get(manifestKey);
      const previousPackage = community.get(packageKey);
      t.after(() => {
        community.set(manifestKey, previousManifest);
        community.set(packageKey, previousPackage);
      });
      function setUpstreamVersion(version) {
        community.set(manifestKey, jsonMember(pluginManifest({ version })));
        community.set(packageKey, jsonMember(packageManifest(version)));
      }

      setUpstreamVersion('1.0.0');
      const installed = await install('install');
      assert.equal(installed.action, 'installed');
      assert.equal(await readInstalledVersion(profilePlugins, pluginId), '1.0.0');
      await cp(path.join(pluginsDir, 'local-tool'), path.join(profilePlugins, 'local-tool'), { recursive: true });
      const localManifest = path.join(profilePlugins, 'local-tool', '.minimax-plugin', 'plugin.json');
      const localContent = await readFile(localManifest, 'utf8');
      await writeFile(path.join(installedDir, '.DS_Store'), 'Finder metadata');

      setUpstreamVersion('1.1.0');
      const updated = await install('update');
      assert.equal(updated.action, 'updated');
      assert.equal(updated.previousVersion, '1.0.0');
      assert.equal(await readInstalledVersion(profilePlugins, pluginId), '1.1.0');
      await assertBackupWithoutMetadata(updated.backupId, '.DS_Store');
      await writeFile(path.join(installedDir, 'miniapp', '.DS_Store'), 'nested Finder metadata');

      const rolledBack = await postJson(`${macUrl}/api/v2/rollback`, { pluginId, backupId: updated.backupId, confirm: true, targetRevision: await targetAt(macUrl, pluginId) });
      assert.equal(rolledBack.response.status, 200, rolledBack.text);
      assert.equal(await readInstalledVersion(profilePlugins, pluginId), '1.0.0');
      await assertBackupWithoutMetadata(rolledBack.body.safetyBackupId, 'miniapp', '.DS_Store');
      assert.equal(await pathExists(path.join(installedDir, '.DS_Store')), false);
      assert.equal(await pathExists(path.join(installedDir, 'miniapp', '.DS_Store')), false);
      await writeFile(path.join(installedDir, '.DS_Store'), 'Finder metadata after rollback');

      const uninstalled = await postJson(`${macUrl}/api/v2/uninstall`, { pluginId, confirm: true, targetRevision: await targetAt(macUrl, pluginId) });
      assert.equal(uninstalled.response.status, 200, uninstalled.text);
      await assertBackupWithoutMetadata(uninstalled.body.backupId, '.DS_Store');
      assert.deepEqual(await readdir(profilePlugins), ['local-tool']);
      assert.equal(await readFile(localManifest, 'utf8'), localContent);
      assert.deepEqual(await readdir(defaultPlugins), [pluginId]);
      assert.equal(await readFile(defaultManifest, 'utf8'), defaultContent);
    });

    it('uninstalls the plugin and keeps an uninstall backup', async () => {
      const refused = await postJson(`${baseUrl}/api/v2/uninstall`, { pluginId: 'demo-app' });
      assert.equal(refused.response.status, 400);
      assert.equal(refused.body.code, 'CONFIRMATION_REQUIRED');

      const { response, body } = await postJson(`${baseUrl}/api/v2/uninstall`, {
        pluginId: 'demo-app',
        confirm: true,
        targetRevision: await targetAt(baseUrl, 'demo-app'),
      });
      assert.equal(response.status, 200);
      assert.equal(body.ok, true);
      assert.match(body.backupId, BACKUP_ID_RE);
      assert.equal(body.restartRequired, false);
      uninstallBackupId = body.backupId;

      assert.equal(await pathExists(path.join(pluginsDir, 'demo-app')), false);
      assert.deepEqual((await readdir(pluginsDir)).sort(), ['local-tool']);

      const backups = await requestJson(`${baseUrl}/api/v2/backups`);
      const reasons = backups.body.backups.map((entry) => entry.reason).sort();
      assert.deepEqual(reasons, ['rollback', 'uninstall', 'update']);

      const uninstall = backups.body.backups.find((entry) => entry.backupId === uninstallBackupId);
      assert.equal(uninstall.version, '1.0.0');
      assert.equal(uninstall.pluginId, 'demo-app');
    });

    it('protects an unsettled recovery backup from deletion', async () => {
      const record = path.join(dataDir, 'backups', 'demo-app', uninstallBackupId, 'meta.json');
      const committed = await readFile(record, 'utf8');
      await writeFile(record, jsonMember({ ...JSON.parse(committed), mutationCommitted: false }));
      try {
        const url = baseUrl + '/api/v2/backups';
        const history = await requestJson(url);
        const backup = history.body.backups.find((entry) => entry.backupId === uninstallBackupId);
        assert.equal(backup.managed, true);
        assert.equal(backup.protected, true);
        const deleted = await requestJson(url + '/demo-app/' + uninstallBackupId, { method: 'DELETE' });
        assert.equal(deleted.response.status, 409);
        assert.equal(deleted.body.code, 'BACKUP_PROTECTED');
        assert.deepEqual(deleted.body.detail, { pluginId: 'demo-app', backupId: uninstallBackupId });
      } finally {
        await writeFile(record, committed);
      }
    });

    it('deletes a stored backup', async () => {
      const before = (await requestJson(`${baseUrl}/api/v2/backups`)).body.backups.length;

      const invalid = await fetch(`${baseUrl}/api/v2/backups/demo-app/not-a-backup-id`, { method: 'DELETE' });
      assert.equal(invalid.status, 400);
      assert.equal((await invalid.json()).code, 'INVALID_ARGUMENTS');

      const removed = await fetch(`${baseUrl}/api/v2/backups/demo-app/${uninstallBackupId}`, { method: 'DELETE' });
      assert.equal(removed.status, 200);
      assert.deepEqual(await removed.json(), { ok: true });

      const after = (await requestJson(`${baseUrl}/api/v2/backups`)).body.backups;
      assert.equal(after.length, before - 1);
      assert.equal(after.some((entry) => entry.backupId === uninstallBackupId), false);

      const wrongMethod = await fetch(`${baseUrl}/api/v2/backups/demo-app/${uninstallBackupId}`);
      assert.equal(wrongMethod.status, 405);
    });

    it('clears the catalog cache and refreshes from remote afterwards', async () => {
      assert.equal(await pathExists(path.join(dataDir, 'cache')), true);
      const previousSource = await sourceAt(baseUrl);

      const cleared = await postJson(`${baseUrl}/api/v2/cache/clear`, {});
      assert.equal(cleared.response.status, 200);
      assert.deepEqual(cleared.body, { ok: true });
      assert.equal(await pathExists(path.join(dataDir, 'cache')), false);
      const empty = await requestJson(baseUrl + '/api/v2/catalog?cacheOnly=1');
      assert.equal(empty.body.cacheMiss, true);
      assert.notEqual(empty.body.sourceRevision, previousSource);

      const refreshed = await requestJson(`${baseUrl}/api/v2/catalog?refresh=1`);
      assert.equal(refreshed.response.status, 200);
      assert.equal(refreshed.body.fromCache, false);
      const demo = refreshed.body.items.find((item) => item.pluginId === 'demo-app');
      assert.equal(demo.version, '1.1.0');
      const installed = await requestJson(baseUrl + '/api/v2/installed');
      assert.equal(installed.response.status, 200, installed.text);
      assert.equal(installed.body.items.some(({ pluginId }) => pluginId === 'demo-app'), false);
    });

    it('dismisses the restart banner', async () => {
      const dismissed = await postJson(`${baseUrl}/api/v2/restart-banner/dismiss`, {});
      assert.equal(dismissed.response.status, 200);
      assert.deepEqual(dismissed.body, { ok: true });

      const bootstrap = await requestJson(`${baseUrl}/api/v2/bootstrap`);
      assert.equal(bootstrap.body.restartRequired, false);
      assert.deepEqual(bootstrap.body.pendingActions, []);

      const wrongMethod = await fetch(`${baseUrl}/api/v2/restart-banner/dismiss`);
      assert.equal(wrongMethod.status, 405);
    });

    it('answers unknown v2 API routes with a 404 envelope', async () => {
      const response = await fetch(`${baseUrl}/api/v2/does-not-exist`);
      assert.equal(response.status, 404);
      const body = await response.json();
      assert.equal(body.code, 'not_found');
      assert.equal(body.error, 'Unknown route');
    });
  });

  /* --------------------------------------------------------------------------------------- */
  /* Shutdown                                                                                 */
  /* --------------------------------------------------------------------------------------- */

  describe('lifecycle', () => {
    it('disposes idempotently and stops listening within the shutdown budget', async () => {
      assert.equal((await fetch(`${baseUrl}/api/v2/bootstrap`)).status, 200);

      const startedAt = Date.now();
      await market.dispose();
      const elapsed = Date.now() - startedAt;

      assert.ok(elapsed < 2000, `dispose() took ${elapsed}ms, which exceeds the 2000ms budget`);
      assert.equal(await waitForClosed(baseUrl), true, 'the listener should refuse connections after dispose');

      // A second dispose must resolve instead of throwing.
      const second = Date.now();
      await market.dispose();
      assert.ok(Date.now() - second < 2000, 'the repeated dispose() should resolve immediately');
    });

    it('shuts down when the context signal aborts', async () => {
      const abortRoot = path.join(tmpRoot, 'abort');
      const abortData = path.join(abortRoot, 'v2', 'plugin-data', 'liveboards', SELF_PLUGIN_ID);
      const abortPlugins = path.join(abortRoot, 'plugins');
      await mkdir(abortData, { recursive: true });
      await mkdir(abortPlugins, { recursive: true });
      await mkdir(path.join(abortRoot, 'v2'), { recursive: true });
      await writeFile(
        path.join(abortData, 'settings.json'),
        jsonMember({ rawBaseUrl: community.url, apiBaseUrl: community.url }),
        'utf8',
      );

      const controller = new AbortController();
      const port = await reservePort();
      const handle = await start({
        pluginRoot: MARKET_ROOT,
        dataDir: abortData,
        pluginId: SELF_PLUGIN_ID,
        listen: { host: '127.0.0.1', port },
        signal: controller.signal,
      });
      const abortUrl = `http://127.0.0.1:${port}`;

      const alive = await fetch(`${abortUrl}/api/v2/bootstrap`);
      assert.equal(alive.status, 200);
      assert.equal(path.resolve((await alive.json()).pluginsDir), path.resolve(abortPlugins));

      controller.abort();

      assert.equal(await waitForClosed(abortUrl), true, 'aborting the context signal should stop the listener');
      await handle.dispose();
    });

    it('starts and immediately closes when the context signal is already aborted', async () => {
      const controller = new AbortController();
      controller.abort();

      const port = await reservePort();
      const handle = await start({
        pluginRoot: MARKET_ROOT,
        dataDir,
        pluginId: SELF_PLUGIN_ID,
        listen: { host: '127.0.0.1', port },
        signal: controller.signal,
      });

      await handle.dispose();
      assert.equal(
        await waitForClosed(`http://127.0.0.1:${port}`, 2000),
        true,
        'a pre-aborted context must not leave a listener behind',
      );
    });
  });
});
