import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { discoverPackages, inspectCatalog, validateRepository } from '../scripts/lib/repo.mjs';
import { refreshCatalog } from '../scripts/lib/catalog.mjs';
import { codes, copyExample, editJson, makeTmpRoot } from './helpers.mjs';

const preview = '\n<details><summary>Curated preview</summary>Keep me.</details>\n';
const empty = '# Repo\n\n<!-- miniapps-catalog:start -->\nOld table\n<!-- miniapps-catalog:end -->\n' + preview;
const rootReadmes = ['README.md', 'README.zh-CN.md'];

async function addCatalog(dir, title, options = {}) {
  const en = { title, description: options.description ?? 'A plugin', credit: '[Alice](https://github.com/alice)' };
  const zh = { title: '插件 ' + title, description: '一个插件', credit: 'Alice' };
  await writeFile(path.join(dir, 'catalog.json'), JSON.stringify({ en, 'zh-CN': zh, ...options.entry }));
}

test('repo: discoverPackages lists plugins by author and examples, sorted', async () => {
  const root = await makeTmpRoot();
  await copyExample(root, { author: 'bob', dirName: 'hello-miniapp' });
  await copyExample(root, { author: 'alice', dirName: 'hello-miniapp' });
  await cp(path.join(root, 'plugins', 'bob', 'hello-miniapp'), path.join(root, 'examples', 'hello-miniapp'), { recursive: true });
  const packages = await discoverPackages(root);
  assert.deepEqual(packages.map((p) => [p.kind, p.label]), [
    ['plugin', 'plugins/alice/hello-miniapp'],
    ['plugin', 'plugins/bob/hello-miniapp'],
    ['example', 'examples/hello-miniapp'],
  ]);
});

test('repo: duplicate plugin names across packages are an error', async () => {
  const root = await makeTmpRoot();
  const alice = await copyExample(root, { author: 'alice' });
  const bob = await copyExample(root, { author: 'bob' });
  await addCatalog(alice.dir, 'Alice');
  await addCatalog(bob.dir, 'Bob');
  const diagnostics = await validateRepository(root, await discoverPackages(root));
  assert.deepEqual(codes(diagnostics), ['REPO_DUPLICATE_NAME']);
});

test('repo: a plugin needs both localized catalog entries; examples are exempt', async () => {
  const root = await makeTmpRoot();
  const { dir } = await copyExample(root, { author: 'alice', dirName: 'alpha' });
  await editJson(path.join(dir, '.minimax-plugin', 'plugin.json'), (m) => ({ ...m, name: 'alpha' }));
  await cp(dir, path.join(root, 'examples', 'hello-miniapp'), { recursive: true });
  await editJson(path.join(root, 'examples', 'hello-miniapp', '.minimax-plugin', 'plugin.json'), (m) => ({ ...m, name: 'hello-miniapp' }));
  let diagnostics = await validateRepository(root, await discoverPackages(root));
  assert.deepEqual(codes(diagnostics), ['REPO_CATALOG_ENTRY_INVALID']);
  await addCatalog(dir, 'Alpha', { entry: { 'zh-CN': null } });
  diagnostics = await validateRepository(root, await discoverPackages(root));
  assert.match(diagnostics[0].message, /zh-CN/);
  await addCatalog(dir, 'Alpha', { entry: { 'zh-CN': { title: '甲', description: '介绍', credit: 'Alice', readme: '../README.md' } } });
  diagnostics = await validateRepository(root, await discoverPackages(root));
  assert.match(diagnostics[0].message, /README filename/);
  await addCatalog(dir, 'Alpha');
  assert.deepEqual(await validateRepository(root, await discoverPackages(root)), []);
});

test('catalog: two new packages need no root changes, then render together deterministically', async () => {
  const root = await makeTmpRoot();
  for (const name of rootReadmes) await writeFile(path.join(root, name), empty);
  for (const [author, id] of [['zoe', 'beta'], ['alice', 'alpha']]) {
    const { dir } = await copyExample(root, { author, dirName: id });
    await editJson(path.join(dir, '.minimax-plugin', 'plugin.json'), (m) => ({ ...m, name: id }));
    await addCatalog(dir, 'Same title', { description: 'A | B' });
  }
  const packages = await discoverPackages(root);
  assert.deepEqual(await validateRepository(root, packages), []);
  const { entries } = await inspectCatalog(packages);
  assert.deepEqual(await refreshCatalog(root, entries, { check: true }), rootReadmes);
  for (const name of rootReadmes) assert.equal(await readFile(path.join(root, name), 'utf8'), empty);

  assert.deepEqual(await refreshCatalog(root, [...entries].reverse()), rootReadmes);
  for (const name of rootReadmes) {
    const output = await readFile(path.join(root, name), 'utf8');
    assert.ok(output.includes(preview));
    assert.match(output, /plugins\/alice\/alpha[^\n]+\n[^\n]*plugins\/zoe\/beta/);
    assert.equal((output.match(/Same title/g) || []).length, 2);
  }
  const rendered = await readFile(path.join(root, 'README.md'), 'utf8');
  assert.ok(rendered.includes(String.raw`A \| B`));
  assert.deepEqual(await refreshCatalog(root, entries, { check: true }), []);
});

test('catalog: a malformed marker pair leaves both root files unchanged', async () => {
  const root = await makeTmpRoot();
  await writeFile(path.join(root, 'README.md'), empty);
  await writeFile(path.join(root, 'README.zh-CN.md'), 'no markers');
  await assert.rejects(refreshCatalog(root, []), /one generated catalog marker pair/);
  assert.equal(await readFile(path.join(root, 'README.md'), 'utf8'), empty);
});
