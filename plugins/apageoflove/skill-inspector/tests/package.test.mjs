import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { packageRoot } from './helpers.mjs';

const miniapp = JSON.parse(readFileSync(path.join(packageRoot, 'miniapp', 'miniapp.json'), 'utf8'));
const plugin = JSON.parse(readFileSync(path.join(packageRoot, '.minimax-plugin', 'plugin.json'), 'utf8'));
const readme = readFileSync(path.join(packageRoot, 'README.md'), 'utf8');

function walk(dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) files.push(...walk(full));
    else files.push(full);
  }
  return files;
}

test('the manifest declares no permission at all and asks for 3.1.20', () => {
  assert.ok(!('permissions' in miniapp), 'no permissions key');
  for (const legacy of ['agentAccess', 'toolAccess', 'deviceAccess', 'hostAccess', 'hostConnectorAccess']) {
    assert.ok(!(legacy in miniapp), `no legacy ${legacy}`);
  }
  assert.equal(miniapp.engines.mcode, '>=3.1.20');
  assert.equal(miniapp.runtime.entry, './miniapp/node/server.mjs');
  assert.equal(miniapp.surface.path, '/inspector');
});

test('the .zip file handler is declared the way the contract requires', () => {
  const handlers = miniapp.fileHandlers;
  assert.equal(handlers.length, 1);
  assert.match(handlers[0].id, /^[a-z0-9-]{1,32}$/u);
  assert.deepEqual(handlers[0].extensions, ['.zip']);
  assert.ok(handlers[0].path.startsWith('/'));
  assert.ok(!handlers[0].path.startsWith('/__mavis'), 'the route stays out of the Host prefix');
});

test('the plugin id, the author folder and the catalog entry are right', () => {
  assert.equal(plugin.name, path.basename(packageRoot));
  assert.equal(path.basename(path.dirname(packageRoot)), 'apageoflove');
  const catalog = JSON.parse(readFileSync(path.join(packageRoot, 'catalog.json'), 'utf8'));
  for (const locale of ['en', 'zh-CN']) {
    for (const field of ['title', 'description', 'credit']) {
      assert.equal(typeof catalog[locale][field], 'string');
      assert.ok(catalog[locale][field].length > 0, `${locale}.${field}`);
    }
  }
});

test('the README carries both required headings and names the minimum client version', () => {
  const lines = readme.split('\n');
  assert.ok(lines.includes('## Tested environment'));
  assert.ok(lines.includes('## Data & access'));
  const start = lines.indexOf('## Tested environment');
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#{1,2}\s/u.test(line));
  const section = (end === -1 ? rest : rest.slice(0, end)).join('\n');
  assert.match(section, /MiniMax Code 3\.1\.20/u);
  const tested = section.replace(/\s+/gu, ' ');
  assert.match(tested, /Version 1\.0\.2 was opened in MiniMax Code 3\.1\.30 on Linux/u);
  assert.match(tested, /Version 1\.0\.3 has not yet been restarted and checked in MiniMax Code\./u);
  assert.ok(!/not installed in a real\s+MiniMax Code host/u.test(readme), 'the README no longer says the page was never opened in a host');
  for (const unverified of ['files.subscribe', 'host.composer.append', 'download bytes', 'macOS', 'Windows']) {
    assert.ok(section.includes(unverified), `the README still lists ${unverified} as not checked`);
  }
  assert.match(section, /Package version: \*\*1\.0\.3\*\*/u);
  for (const viewport of ['1280×900', '620×900', '390×844']) assert.ok(readme.includes(viewport), viewport);
});

test('the license and a real image are in the package', () => {
  assert.match(readFileSync(path.join(packageRoot, 'LICENSE'), 'utf8'), /MIT License/u);
  const icon = readFileSync(path.join(packageRoot, 'icon.png'));
  assert.ok(icon.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'icon is a PNG');
});

function pngSize(file) {
  const data = readFileSync(file);
  assert.ok(data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), `${file} is a PNG`);
  assert.equal(data.toString('ascii', 12, 16), 'IHDR');
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20), bytes: data.length };
}

test('the generated icon sets have the required dimensions and distinct light/dark bytes', () => {
  const sizes = [16, 32, 48, 128, 256];
  for (const size of sizes) {
    for (const suffix of ['', '-dark']) {
      const file = path.join(packageRoot, `icon${suffix}-${size}.png`);
      assert.ok(existsSync(file), `${path.basename(file)} exists`);
      const dimensions = pngSize(file);
      assert.equal(dimensions.width, size);
      assert.equal(dimensions.height, size);
      assert.ok(dimensions.bytes > 100, `${path.basename(file)} is not empty`);
    }
    assert.ok(!readFileSync(path.join(packageRoot, `icon-${size}.png`)).equals(readFileSync(path.join(packageRoot, `icon-dark-${size}.png`))));
  }
  assert.ok(readFileSync(path.join(packageRoot, 'icon.png')).equals(readFileSync(path.join(packageRoot, 'icon-128.png'))));
  assert.ok(readFileSync(path.join(packageRoot, 'icon-dark.png')).equals(readFileSync(path.join(packageRoot, 'icon-dark-128.png'))));
  assert.equal(plugin.icon, 'icon.png');
  assert.equal(plugin.darkIcon, 'icon-dark.png');
  assert.ok(existsSync(path.join(packageRoot, plugin.icon)));
  assert.ok(existsSync(path.join(packageRoot, plugin.darkIcon)));
});

test('the icon generator uses both SVG masters and ImageMagick, not the old icon', () => {
  const source = readFileSync(path.join(packageRoot, 'scripts', 'generate-icons.mjs'), 'utf8');
  assert.match(source, /icon\.svg/u);
  assert.match(source, /icon-dark\.svg/u);
  assert.match(source, /spawnSync/u);
  assert.match(source, /convert/u);
  for (const master of ['icon.svg', 'icon-dark.svg']) {
    const svg = readFileSync(path.join(packageRoot, master), 'utf8');
    assert.match(svg, /viewBox="0 0 512 512"/u);
  }
});

test('the Node entry never writes to stdout and makes no network request outside github.mjs', () => {
  const files = walk(path.join(packageRoot, 'miniapp'));
  const forbidden = [/\bconsole\s*\.\s*(?:log|info|debug|dir|table)\s*\(/u, /\bprocess\s*\.\s*stdout\s*\.\s*write\s*\(/u];
  const network = [/\bhttps\s*\.\s*request\s*\(/u, /\bnet\s*\.\s*connect\s*\(/u, /\bnew\s+WebSocket\s*\(/u, /\bhttp2\s*\.\s*connect\s*\(/u];
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    for (const pattern of forbidden) {
      assert.ok(!pattern.test(source), `${path.relative(packageRoot, file)} writes to stdout`);
    }
    for (const pattern of network) {
      assert.ok(path.basename(file) !== 'github.mjs' || !pattern.test(source), `${path.relative(packageRoot, file)} makes an outbound request`);
    }
    // Every fetch in the package goes to the app's own route helper, never to an absolute URL.
    for (const match of source.matchAll(/\bfetch\s*\(([^)]{0,80})/gu)) {
      assert.ok(!/['"`]https?:/u.test(match[1]), `${path.relative(packageRoot, file)} fetches ${match[1]}`);
    }
  }
});

test('the page has the three views, both filters, a module script and the composer check', () => {
  const page = readFileSync(path.join(packageRoot, 'miniapp', 'client', 'index.html'), 'utf8');
  for (const id of ['view-overview', 'view-findings', 'view-history']) {
    assert.ok(page.includes(`id="${id}"`), `the page has ${id}`);
  }
  assert.ok(page.includes('id="level-filter"'));
  assert.ok(page.includes('id="rule-filter"'));
  assert.match(page, /<script type="module" src="\/assets\/app\.js"><\/script>/u);
  // Root-relative asset references, so the page also loads when it is opened at /inspector/.
  assert.match(page, /<link rel="stylesheet" href="\/assets\/styles\.css" \/>/u);

  const script = readFileSync(path.join(packageRoot, 'miniapp', 'client', 'app.js'), 'utf8');
  assert.match(script, /window\.miniapp\?\.host\?\.composer/u, 'the composer is feature detected');
  assert.match(script, /visibilitychange/u, 'the view state is saved when the page is hidden');
  assert.match(script, /files\?\.subscribe/u, 'file opens are handled');
  assert.match(script, /100,000/u, 'the page keeps the hand-off limit');
  assert.match(script, /已截断/u, 'the page says when the text was cut');
  assert.match(script, /levelFilter/u);
  assert.match(script, /ruleFilter/u);
  // A scan request that arrives while another scan runs is queued, not dropped.
  assert.match(script, /createScanQueue/u, 'the page uses the scan queue');
  assert.match(script, /queue\.submit\(/u, 'every scan request goes through the queue');
  assert.match(script, /queue\.done\(\)/u, 'the queue is drained when a scan ends');
  assert.match(script, /排上队/u, 'the status line says the request is waiting');
});

test('the page script holds the bridge under another name', () => {
  const page = readFileSync(path.join(packageRoot, 'miniapp', 'client', 'index.html'), 'utf8');
  assert.ok(!/<script>\s*(const|let|var|function|class)\s+miniapp\b/u.test(page), 'no classic script binds miniapp');
  const script = readFileSync(path.join(packageRoot, 'miniapp', 'client', 'app.js'), 'utf8');
  assert.ok(!/^\s*(?:const|let|var|function|class)\s+miniapp\b/mu.test(script), 'no top-level miniapp binding');
});
