/**
 * End-to-end HTTP tests for the MiniApp Market server.
 *
 * The real `start()` listener is bound to an ephemeral loopback port and driven through `fetch`,
 * while the community repository (README tables, manifests, README sections and icons) is served by
 * a loopback `node:http` fixture. Every path lives inside an `os.tmpdir()` sandbox, so the suite
 * never reads or writes the real `~/.minimax` plugins directory.
 */

import { createServer as createNetServer } from 'node:net';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { start } from '../miniapp/node/server.mjs';
import { BACKUP_ID_RE } from '../miniapp/node/local-plugins.mjs';
import { DEFAULT_API_BASE, DEFAULT_GIT_CLONE_URL, DEFAULT_RAW_BASE } from '../miniapp/node/http-utils.mjs';

const MARKET_ROOT = fileURLToPath(new URL('..', import.meta.url));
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
      await fetch(`${baseUrl}/api/bootstrap`);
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

    if (requestUrl.pathname === '/repos/MiniMax-AI/MiniMax-Code-MiniApps/git/trees/main') {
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

    if (!requestUrl.pathname.startsWith(COMMUNITY_RAW_PREFIX)) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('not found');
      return;
    }

    let key;
    try {
      key = decodeURIComponent(requestUrl.pathname.slice(COMMUNITY_RAW_PREFIX.length));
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
    dataDir = path.join(tmpRoot, 'data');
    pluginsDir = path.join(tmpRoot, 'plugins');
    await mkdir(dataDir, { recursive: true });
    await mkdir(pluginsDir, { recursive: true });

    // A locally installed plugin that the community catalog does not list.
    const localTool = path.join(pluginsDir, 'local-tool');
    await mkdir(path.join(localTool, '.minimax-plugin'), { recursive: true });
    await mkdir(path.join(localTool, 'miniapp'), { recursive: true });
    await writeFile(
      path.join(localTool, '.minimax-plugin', 'plugin.json'),
      jsonMember({ schemaVersion: 1, name: 'local-tool', version: '0.3.0', displayName: 'Local Tool' }),
      'utf8',
    );
    await writeFile(path.join(localTool, 'miniapp', 'miniapp.json'), jsonMember({ schemaVersion: 1 }), 'utf8');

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
        customPluginsDir: pluginsDir,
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
    });

    it('serves the allowlisted client assets with exact content types', async () => {
      const expected = new Map([
        ['styles.css', 'text/css; charset=utf-8'],
        ['i18n.js', 'text/javascript; charset=utf-8'],
        ['permissions.js', 'text/javascript; charset=utf-8'],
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
      for (const name of ['secret.txt', '../package.json', '..%2fpackage.json', 'app.js.map']) {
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
      const { response, body, text } = await requestJson(`${baseUrl}/api/bootstrap`);

      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
      assert.equal(response.headers.get('cache-control'), 'no-store');

      assert.equal(body.selfPluginId, SELF_PLUGIN_ID);
      assert.equal(path.resolve(body.pluginsDir), path.resolve(pluginsDir));
      assert.equal(body.pluginsDirSource, 'custom');
      assert.equal(body.pluginsDirExists, true);
      assert.equal(typeof body.gitAvailable, 'boolean');
      assert.equal(body.restartRequired, false);
      assert.deepEqual(body.pendingActions, []);
      assert.equal(body.lastSyncAt, null);

      assert.deepEqual(
        Object.keys(body.settings).sort(),
        [
          'apiBaseUrl',
          'customPluginsDir',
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

      const saved = await postJson(`${baseUrl}/api/settings`, { githubToken: secret });
      assert.equal(saved.response.status, 200);
      assert.equal(saved.body.settings.hasGithubToken, true);
      assert.equal(saved.text.includes(secret), false, 'the settings response must not echo the token');
      assert.equal(saved.text.includes('ghp_'), false);

      const bootstrap = await requestJson(`${baseUrl}/api/bootstrap`);
      assert.equal(bootstrap.body.settings.hasGithubToken, true);
      assert.equal(bootstrap.text.includes(secret), false, 'bootstrap must not echo the token');

      const cleared = await postJson(`${baseUrl}/api/settings`, { clearGithubToken: true });
      assert.equal(cleared.response.status, 200);
      assert.equal(cleared.body.settings.hasGithubToken, false);
      assert.equal(cleared.text.includes(secret), false);
    });

    it('resets empty URL fields to the published defaults', async () => {
      const reset = await postJson(`${baseUrl}/api/settings`, {
        rawBaseUrl: '',
        gitCloneUrl: '',
        apiBaseUrl: '',
      });

      assert.equal(reset.response.status, 200);
      assert.equal(reset.body.settings.rawBaseUrl, DEFAULT_RAW_BASE);
      assert.equal(reset.body.settings.gitCloneUrl, DEFAULT_GIT_CLONE_URL);
      assert.equal(reset.body.settings.apiBaseUrl, DEFAULT_API_BASE);
      assert.equal(path.resolve(reset.body.settings.customPluginsDir), path.resolve(pluginsDir));

      const restored = await postJson(`${baseUrl}/api/settings`, {
        rawBaseUrl: community.url,
        apiBaseUrl: community.url,
        downloadMethod: 'api',
      });
      assert.equal(restored.body.settings.rawBaseUrl, community.url);
      assert.equal(restored.body.settings.apiBaseUrl, community.url);
    });

    it('rejects invalid settings values', async () => {
      const badMethod = await postJson(`${baseUrl}/api/settings`, { downloadMethod: 'ftp' });
      assert.equal(badMethod.response.status, 400);
      assert.equal(badMethod.body.code, 'INVALID_ARGUMENTS');

      const badUrl = await postJson(`${baseUrl}/api/settings`, { rawBaseUrl: 'ftp://example.com' });
      assert.equal(badUrl.response.status, 400);
      assert.equal(badUrl.body.code, 'INVALID_ARGUMENTS');
      assert.equal(badUrl.body.detail.field, 'rawBaseUrl');

      const badDir = await postJson(`${baseUrl}/api/settings`, { customPluginsDir: '../../etc' });
      assert.equal(badDir.response.status, 400);
      assert.equal(badDir.body.detail.field, 'customPluginsDir');
    });

    it('rejects non-POST settings requests', async () => {
      const response = await fetch(`${baseUrl}/api/settings`);
      assert.equal(response.status, 405);
      assert.equal((await response.json()).code, 'METHOD_NOT_ALLOWED');
    });
  });

  /* --------------------------------------------------------------------------------------- */
  /* Catalog                                                                                  */
  /* --------------------------------------------------------------------------------------- */

  describe('catalog', () => {
    it('merges the bilingual catalog against the remote repository', async () => {
      const { response, body } = await requestJson(`${baseUrl}/api/catalog?refresh=1`);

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
      assert.equal(demo.minHostVersion, '3.1.20');
      assert.equal(demo.hasPermissions, true);
      assert.deepEqual(demo.permissions.map((entry) => entry.id), ['device:camera', 'host:navigation.read']);
      assert.equal(demo.capabilities.skillsCount, 1);
      assert.equal(demo.status, 'not_installed');
      assert.equal(demo.installedVersion, null);
      assert.equal(demo.backupCount, 0);

      const self = body.items[1];
      assert.equal(self.status, 'self');
      assert.equal(self.isSelf, true);
      assert.equal(self.displayName, 'MiniApp Market');

      assert.deepEqual(body.stats, { total: 2, installed: 1, updatesAvailable: 0, localOnly: 1 });
      assert.deepEqual(body.localOnlyPlugins.map((entry) => entry.pluginId), ['local-tool']);
      assert.equal(body.localOnlyPlugins[0].version, '0.3.0');
      assert.equal(body.localOnlyPlugins[0].hasMiniApp, true);
      assert.equal(body.localOnlyPlugins[0].validManifest, true);
    });

    it('serves the catalog from cache unless a refresh is requested', async () => {
      const cached = await requestJson(`${baseUrl}/api/catalog`);
      assert.equal(cached.body.fromCache, true);
      assert.equal(cached.body.items.length, 2);

      const refreshed = await requestJson(`${baseUrl}/api/catalog?refresh=1`);
      assert.equal(refreshed.body.fromCache, false);
    });
  });

  /* --------------------------------------------------------------------------------------- */
  /* Plugin detail and icon                                                                   */
  /* --------------------------------------------------------------------------------------- */

  describe('plugin detail and icon', () => {
    it('returns the hydrated detail payload', async () => {
      const { response, body } = await requestJson(`${baseUrl}/api/plugin/demo-app`);

      assert.equal(response.status, 200);
      assert.equal(body.item.pluginId, 'demo-app');
      assert.equal(body.item.status, 'not_installed');
      assert.equal(body.local, null);
      assert.deepEqual(body.backups, []);

      assert.deepEqual(body.manifest.name, 'demo-app');
      assert.equal(body.miniappManifest.schemaVersion, 1);

      assert.deepEqual(
        body.permissions.map((entry) => ({ id: entry.id, risk: entry.risk })),
        [
          { id: 'device:camera', risk: 'high' },
          { id: 'host:navigation.read', risk: 'low' },
        ],
      );
      assert.equal(body.minHostVersion, '3.1.20');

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
      const missing = await requestJson(`${baseUrl}/api/plugin/not-a-real-plugin`);
      assert.equal(missing.response.status, 404);
      assert.equal(missing.body.code, 'PLUGIN_NOT_FOUND');

      const malformed = await requestJson(`${baseUrl}/api/plugin/Bad%20Id`);
      assert.equal(malformed.response.status, 400);
      assert.equal(malformed.body.code, 'INVALID_ARGUMENTS');
      assert.equal(malformed.body.detail.field, 'pluginId');
    });

    it('streams the PNG icon with nosniff headers', async () => {
      const response = await fetch(`${baseUrl}/api/plugin/demo-app/icon`);

      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'image/png');
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(response.headers.get('cache-control'), 'public, max-age=3600');
      assert.equal(Number(response.headers.get('content-length')), PNG_ICON.byteLength);

      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.equals(PNG_ICON), true, 'the icon bytes should round-trip unchanged');

      // The second request is answered from the on-disk icon cache.
      const cached = Buffer.from(await (await fetch(`${baseUrl}/api/plugin/demo-app/icon`)).arrayBuffer());
      assert.equal(cached.equals(PNG_ICON), true);
    });
  });

  /* --------------------------------------------------------------------------------------- */
  /* Install, update and lifecycle mutations                                                  */
  /* --------------------------------------------------------------------------------------- */

  describe('install and mutations', () => {
    let updateBackupId;
    let uninstallBackupId;

    it('requires explicit permission confirmation before installing', async () => {
      const refused = await postJson(`${baseUrl}/api/install`, { pluginId: 'demo-app' });
      assert.equal(refused.response.status, 400);
      assert.equal(refused.body.code, 'CONFIRMATION_REQUIRED');
      assert.equal(await pathExists(path.join(pluginsDir, 'demo-app')), false);

      const noBody = await postJson(`${baseUrl}/api/install`, { pluginId: 'demo-app', confirmPermissions: 'yes' });
      assert.equal(noBody.response.status, 400);
      assert.equal(noBody.body.code, 'CONFIRMATION_REQUIRED');

      const wrongMethod = await fetch(`${baseUrl}/api/install`);
      assert.equal(wrongMethod.status, 405);
    });

    it('installs the plugin from the API download method', async () => {
      const { response, body } = await postJson(`${baseUrl}/api/install`, {
        pluginId: 'demo-app',
        confirmPermissions: true,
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

    it('reports pending change actions and the new catalog status', async () => {
      const bootstrap = await requestJson(`${baseUrl}/api/bootstrap`);
      assert.equal(bootstrap.body.restartRequired, false);
      assert.deepEqual(bootstrap.body.pendingActions.map((action) => action.type), ['installed']);
      assert.equal(bootstrap.body.pendingActions[0].pluginId, 'demo-app');

      const catalog = await requestJson(`${baseUrl}/api/catalog`);
      const demo = catalog.body.items.find((item) => item.pluginId === 'demo-app');
      assert.equal(demo.status, 'installed');
      assert.equal(demo.installedVersion, '1.0.0');
      assert.equal(demo.installedPath, path.join(pluginsDir, 'demo-app'));
      assert.equal(demo.backupCount, 0);
      assert.deepEqual(catalog.body.stats, { total: 2, installed: 2, updatesAvailable: 0, localOnly: 1 });
    });

    it('updates to 1.1.0 and stores the previous version as a backup', async () => {
      community.set(
        'plugins/alice/demo-app/.minimax-plugin/plugin.json',
        jsonMember(pluginManifest({ version: '1.1.0' })),
      );
      community.set('plugins/alice/demo-app/package.json', jsonMember(packageManifest('1.1.0')));

      const { response, body } = await postJson(`${baseUrl}/api/install`, {
        pluginId: 'demo-app',
        confirmPermissions: true,
      });

      assert.equal(response.status, 200);
      assert.equal(body.action, 'updated');
      assert.equal(body.version, '1.1.0');
      assert.equal(body.previousVersion, '1.0.0');
      assert.match(body.backupId, BACKUP_ID_RE);
      updateBackupId = body.backupId;

      assert.equal(await readInstalledVersion(pluginsDir, 'demo-app'), '1.1.0');

      const backups = await requestJson(`${baseUrl}/api/backups`);
      assert.equal(backups.response.status, 200);
      const update = backups.body.backups.find((entry) => entry.backupId === updateBackupId);
      assert.ok(update, 'the update backup should be listed');
      assert.equal(update.pluginId, 'demo-app');
      assert.equal(update.reason, 'update');
      assert.equal(update.version, '1.0.0');
      assert.ok(update.fileCount > 0);
    });

    it('rolls back to the backed-up version', async () => {
      assert.ok(updateBackupId, 'the update backup id is required');

      const { response, body } = await postJson(`${baseUrl}/api/rollback`, {
        pluginId: 'demo-app',
        backupId: updateBackupId,
      });

      assert.equal(response.status, 200);
      assert.equal(body.ok, true);
      assert.equal(body.restoredVersion, '1.0.0');
      assert.match(body.safetyBackupId, BACKUP_ID_RE);
      assert.equal(body.restartRequired, false);

      assert.equal(await readInstalledVersion(pluginsDir, 'demo-app'), '1.0.0');
    });

    it('rejects rollback requests without a valid backup id', async () => {
      const invalid = await postJson(`${baseUrl}/api/rollback`, { pluginId: 'demo-app', backupId: 'nope' });
      assert.equal(invalid.response.status, 400);
      assert.equal(invalid.body.code, 'INVALID_ARGUMENTS');
      assert.equal(invalid.body.detail.field, 'backupId');

      const unknown = await postJson(`${baseUrl}/api/rollback`, {
        pluginId: 'demo-app',
        backupId: '20240101T000000Z-abcdef',
      });
      assert.equal(unknown.response.status, 404);
      assert.equal(unknown.body.code, 'BACKUP_NOT_FOUND');
    });

    it('returns an empty body for HEAD requests on JSON endpoints', async () => {
      const response = await fetch(`${baseUrl}/api/bootstrap`, { method: 'HEAD' });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
      assert.equal(await response.text(), '');
    });

    it('protects the market plugin itself from install, uninstall and rollback', async () => {
      const install = await postJson(`${baseUrl}/api/install`, {
        pluginId: SELF_PLUGIN_ID,
        confirmPermissions: true,
      });
      assert.equal(install.response.status, 403);
      assert.equal(install.body.code, 'SELF_PROTECTED');

      const uninstall = await postJson(`${baseUrl}/api/uninstall`, { pluginId: SELF_PLUGIN_ID, confirm: true });
      assert.equal(uninstall.response.status, 403);
      assert.equal(uninstall.body.code, 'SELF_PROTECTED');

      const rollback = await postJson(`${baseUrl}/api/rollback`, {
        pluginId: SELF_PLUGIN_ID,
        backupId: '20240101T000000Z-abcdef',
      });
      assert.equal(rollback.response.status, 403);
      assert.equal(rollback.body.code, 'SELF_PROTECTED');
    });

    it('refuses plugin mutations with HOST_UNSUPPORTED on unverified host platforms', async () => {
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
      const unsupportedUrl = `http://127.0.0.1:${port}`;

      try {
        const install = await postJson(`${unsupportedUrl}/api/install`, {
          pluginId: 'demo-app',
          confirmPermissions: true,
        });
        assert.equal(install.response.status, 403);
        assert.equal(install.body.code, 'HOST_UNSUPPORTED');
        assert.deepEqual(install.body.detail, {
          platform: 'linux',
          supportedPlatform: 'win32',
          minHostVersion: '3.1.26',
        });

        const uninstall = await postJson(`${unsupportedUrl}/api/uninstall`, {
          pluginId: 'demo-app',
          confirm: true,
        });
        assert.equal(uninstall.response.status, 403);
        assert.equal(uninstall.body.code, 'HOST_UNSUPPORTED');

        const rollback = await postJson(`${unsupportedUrl}/api/rollback`, {
          pluginId: 'demo-app',
          backupId: updateBackupId,
        });
        assert.equal(rollback.response.status, 403);
        assert.equal(rollback.body.code, 'HOST_UNSUPPORTED');

        const bootstrap = await requestJson(`${unsupportedUrl}/api/bootstrap`);
        assert.equal(bootstrap.response.status, 200);
        assert.equal(await readInstalledVersion(pluginsDir, 'demo-app'), '1.0.0');
      } finally {
        await unsupported.dispose();
      }
    });

    it('uninstalls the plugin and keeps an uninstall backup', async () => {
      const refused = await postJson(`${baseUrl}/api/uninstall`, { pluginId: 'demo-app' });
      assert.equal(refused.response.status, 400);
      assert.equal(refused.body.code, 'CONFIRMATION_REQUIRED');

      const { response, body } = await postJson(`${baseUrl}/api/uninstall`, {
        pluginId: 'demo-app',
        confirm: true,
      });
      assert.equal(response.status, 200);
      assert.equal(body.ok, true);
      assert.match(body.backupId, BACKUP_ID_RE);
      assert.equal(body.restartRequired, false);
      uninstallBackupId = body.backupId;

      assert.equal(await pathExists(path.join(pluginsDir, 'demo-app')), false);
      assert.deepEqual((await readdir(pluginsDir)).sort(), ['local-tool']);

      const backups = await requestJson(`${baseUrl}/api/backups`);
      const reasons = backups.body.backups.map((entry) => entry.reason).sort();
      assert.deepEqual(reasons, ['rollback', 'uninstall', 'update']);

      const uninstall = backups.body.backups.find((entry) => entry.backupId === uninstallBackupId);
      assert.equal(uninstall.version, '1.0.0');
      assert.equal(uninstall.pluginId, 'demo-app');
    });

    it('deletes a stored backup', async () => {
      const before = (await requestJson(`${baseUrl}/api/backups`)).body.backups.length;

      const invalid = await fetch(`${baseUrl}/api/backups/demo-app/not-a-backup-id`, { method: 'DELETE' });
      assert.equal(invalid.status, 400);
      assert.equal((await invalid.json()).code, 'INVALID_ARGUMENTS');

      const removed = await fetch(`${baseUrl}/api/backups/demo-app/${uninstallBackupId}`, { method: 'DELETE' });
      assert.equal(removed.status, 200);
      assert.deepEqual(await removed.json(), { ok: true });

      const after = (await requestJson(`${baseUrl}/api/backups`)).body.backups;
      assert.equal(after.length, before - 1);
      assert.equal(after.some((entry) => entry.backupId === uninstallBackupId), false);

      const wrongMethod = await fetch(`${baseUrl}/api/backups/demo-app/${uninstallBackupId}`);
      assert.equal(wrongMethod.status, 405);
    });

    it('clears the catalog cache and refreshes from remote afterwards', async () => {
      assert.equal(await pathExists(path.join(dataDir, 'cache')), true);

      const cleared = await postJson(`${baseUrl}/api/cache/clear`, {});
      assert.equal(cleared.response.status, 200);
      assert.deepEqual(cleared.body, { ok: true });
      assert.equal(await pathExists(path.join(dataDir, 'cache')), false);

      const refreshed = await requestJson(`${baseUrl}/api/catalog?refresh=1`);
      assert.equal(refreshed.response.status, 200);
      assert.equal(refreshed.body.fromCache, false);
      const demo = refreshed.body.items.find((item) => item.pluginId === 'demo-app');
      assert.equal(demo.status, 'not_installed');
      assert.equal(demo.version, '1.1.0');
    });

    it('dismisses the restart banner', async () => {
      const dismissed = await postJson(`${baseUrl}/api/restart-banner/dismiss`, {});
      assert.equal(dismissed.response.status, 200);
      assert.deepEqual(dismissed.body, { ok: true });

      const bootstrap = await requestJson(`${baseUrl}/api/bootstrap`);
      assert.equal(bootstrap.body.restartRequired, false);
      assert.deepEqual(bootstrap.body.pendingActions, []);

      const wrongMethod = await fetch(`${baseUrl}/api/restart-banner/dismiss`);
      assert.equal(wrongMethod.status, 405);
    });

    it('answers unknown API routes with a 404 envelope', async () => {
      const response = await fetch(`${baseUrl}/api/does-not-exist`);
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
      assert.equal((await fetch(`${baseUrl}/api/bootstrap`)).status, 200);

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
      const abortData = path.join(abortRoot, 'data');
      const abortPlugins = path.join(abortRoot, 'plugins');
      await mkdir(abortData, { recursive: true });
      await mkdir(abortPlugins, { recursive: true });
      await writeFile(
        path.join(abortData, 'settings.json'),
        jsonMember({ customPluginsDir: abortPlugins, rawBaseUrl: community.url, apiBaseUrl: community.url }),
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

      const alive = await fetch(`${abortUrl}/api/bootstrap`);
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
