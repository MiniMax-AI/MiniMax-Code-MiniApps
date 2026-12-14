import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { checkClient } from '../scripts/lib/rules/client.mjs';
import { createReport } from '../scripts/lib/report.mjs';
import { codes, copyExample, makeTmpRoot } from './helpers.mjs';

const CLIENT_ROOTS = ['miniapp/client'];

async function run(files) {
  const root = await makeTmpRoot();
  const { dir } = await copyExample(root);
  for (const [relativePath, source] of Object.entries(files)) {
    const file = path.join(dir, ...relativePath.split('/'));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, source);
  }
  const report = createReport();
  await checkClient(report, { packageDir: dir, clientRoots: CLIENT_ROOTS });
  return report.diagnostics;
}

test('client: classic scripts declaring a top-level miniapp binding are errors', async () => {
  for (const inline of [
    '<script>const miniapp = window.miniapp;</script>\n',
    '<script type="text/javascript">let miniapp;</script>\n',
    '<script>class miniapp {}</script>\n',
    '<script>function miniapp() {}</script>\n',
    '<script>async function miniapp() {}</script>\n',
    '<script>function* miniapp() {}</script>\n',
    '<script>const { miniapp } = window;</script>\n',
    '<script>const marker = "<!-- -->"; const miniapp = window.miniapp;</script>\n',
    '<script>const tpl = `${"`"}`; function miniapp() {}</script>\n',
  ]) {
    const diagnostics = await run({ 'miniapp/client/index.html': inline });
    assert.deepEqual(codes(diagnostics), ['CLIENT_GLOBAL_MINIAPP'], inline);
    assert.equal(diagnostics[0].level, 'error');
    assert.equal(diagnostics[0].path, 'miniapp/client/index.html');
  }

  const external = await run({
    'miniapp/client/index.html': '<script src="./app.js"></script>\n',
    'miniapp/client/app.js': 'const miniapp = window.miniapp;\n',
  });
  assert.deepEqual(codes(external), ['CLIENT_GLOBAL_MINIAPP']);
  assert.equal(external[0].path, 'miniapp/client/app.js');
});

test('client: module scripts, var bindings, named function expressions, and inner scopes pass', async () => {
  for (const valid of [
    '<script type="module">const miniapp = window.miniapp;</script>\n',
    '<script>var miniapp = window.miniapp;</script>\n',
    '<script>"use strict";\nvar miniapp;</script>\n',
    '<script>var miniapp = window.miniapp; const fn = function miniapp() {};</script>\n',
    '<script>(function () { const re = /\\}/; const miniapp = window.miniapp; })();</script>\n',
    '<script>function init() { const miniapp = window.miniapp; }</script>\n',
    '<script type="application/json">{"miniapp": true}</script>\n',
    '<!-- <script>const miniapp = 1;</script> -->\n',
  ]) {
    assert.deepEqual(await run({ 'miniapp/client/index.html': valid }), [], valid);
  }
});
