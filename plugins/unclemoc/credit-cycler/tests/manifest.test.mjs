import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SERVER_NAME, SERVER_VERSION } from '../miniapp/node/mcp.mjs';

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (relative) => JSON.parse(readFileSync(join(PKG, ...relative.split('/')), 'utf8'));
const CATEGORIES = [
  'Office',
  'Studio',
  'Design & Sites',
  'Code',
  'Business',
  'Sales',
  'Productivity',
  'Science & Healthcare',
  'Education',
  'Other',
];

test('plugin.json：ID 与目录同名、版本一致、分类合法、图标是 PNG', () => {
  const manifest = readJson('.minimax-plugin/plugin.json');
  const pkg = readJson('package.json');
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.name, 'credit-cycler');
  assert.equal(manifest.name, PKG.split(/[\\\\/]/u).at(-1));
  assert.equal(manifest.version, pkg.version);
  assert.equal(SERVER_VERSION, manifest.version);
  assert.ok(CATEGORIES.includes(manifest.category));
  assert.equal(manifest.darkIcon, undefined);
  assert.equal(existsSync(join(PKG, 'icon-dark.png')), false);

  const icon = readFileSync(join(PKG, manifest.icon));
  assert.deepEqual([...icon.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(icon.length > 1000);

  for (const file of manifest.mcpServers) assert.ok(existsSync(join(PKG, file)));
  assert.ok(manifest.exampleQueries.length >= 1);
});

test('package.json：mcode 块必须一字不差', () => {
  const pkg = readJson('package.json');
  assert.deepEqual(pkg.mcode, { schemaVersion: 2, miniApp: './miniapp/miniapp.json' });
});

test('miniapp.json：入口、载荷、权限与最低客户端版本', () => {
  const manifest = readJson('miniapp/miniapp.json');
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.runtime.kind, 'process');
  assert.equal(manifest.runtime.lifecycle, 'on-demand');
  assert.ok(existsSync(join(PKG, manifest.runtime.entry)));
  for (const root of [...manifest.artifacts.client, ...manifest.artifacts.node]) {
    assert.ok(statSync(join(PKG, root)).isDirectory());
  }
  assert.deepEqual(manifest.permissions, { agent: ['run'], session: ['read'] });
  assert.equal(manifest.engines.mcode, '>=3.1.20');
  for (const legacy of ['agentAccess', 'toolAccess', 'deviceAccess', 'hostAccess', 'hostConnectorAccess']) {
    assert.equal(manifest[legacy], undefined, legacy);
  }
  assert.equal(manifest.surface.path.startsWith('/__mavis'), false);
  assert.ok(manifest.surface.window.minWidth <= manifest.surface.window.width);
  assert.ok(manifest.surface.window.minHeight <= manifest.surface.window.height);
});

test('MCP 端点与 servers.mcp.json 对得上', () => {
  const manifest = readJson('miniapp/miniapp.json');
  const servers = readJson('servers.mcp.json');
  const endpoint = manifest.mcpEndpoints[0];
  assert.equal(endpoint.server, SERVER_NAME);
  assert.ok(servers.mcpServers[endpoint.server]);
  assert.equal(servers.mcpServers[endpoint.server].type, 'streamable-http');
  assert.ok(servers.mcpServers[endpoint.server].url.endsWith(endpoint.path));
});

test('运行时载荷里没有 stdout 写入（stdout 归宿主）', () => {
  const offenders = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(?:mjs|js|cjs)$/u.test(entry.name)) {
        const source = readFileSync(full, 'utf8');
        if (/\b(?:console\.(?:log|info|debug|dir|table)|process\.stdout\.write)\s*\(/u.test(source)) {
          offenders.push(full);
        }
      }
    }
  };
  walk(join(PKG, 'miniapp'));
  assert.deepEqual(offenders, []);
});

test('入口导出具名 start，并且只用 node:http 起服务', () => {
  const source = readFileSync(join(PKG, 'miniapp/node/server.mjs'), 'utf8');
  assert.match(source, /export\s+async\s+function\s+start\b/u);
  assert.match(source, /from 'node:http'/u);
  assert.equal(/\b(?:https|http2|net|tls)\s*\.\s*create(?:Secure)?Server\s*\(/u.test(source), false);
  assert.equal(/\/__mavis/u.test(source), false);
});

test('LICENSE、README 与 catalog.json 都在', () => {
  assert.match(readFileSync(join(PKG, 'LICENSE'), 'utf8'), /MIT License/u);
  assert.ok(existsSync(join(PKG, 'README.md')));

  const catalog = readJson('catalog.json');
  assert.equal(catalog.legacyOrder, undefined);
  for (const locale of ['en', 'zh-CN']) {
    const item = catalog[locale];
    assert.equal(typeof item.title, 'string');
    assert.equal(typeof item.description, 'string');
    assert.match(item.credit, /^\[.+\]\(https:\/\/github\.com\/.+\)$/u);
    assert.equal(item.description.includes('\n'), false);
    if (item.readme !== undefined) assert.ok(existsSync(join(PKG, item.readme)), item.readme);
  }
});
