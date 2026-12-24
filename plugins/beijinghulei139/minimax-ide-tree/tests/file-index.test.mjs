import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { listProjectFiles, SEARCH_IGNORED_DIRS } from '../miniapp/node/file-index.mjs';

test('lists project files and skips ignored and hidden entries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ide-tree-file-index-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await mkdir(join(root, 'node_modules', 'pkg'), { recursive: true });
    await mkdir(join(root, '.git'), { recursive: true });
    await writeFile(join(root, 'src', 'app.js'), 'export const a = 1;\n');
    await writeFile(join(root, 'README.md'), '# demo\n');
    await writeFile(join(root, '.env'), 'A=1\n');
    await writeFile(join(root, 'node_modules', 'pkg', 'index.js'), 'module.exports = {};\n');
    await writeFile(join(root, '.git', 'config'), '[core]\n');

    const visible = await listProjectFiles(root, { includeHidden: false, limit: 100 });
    assert.deepEqual(visible.files.map((f) => f.path), ['README.md', 'src/app.js']);
    assert.equal(visible.truncated, false);

    const withHidden = await listProjectFiles(root, { includeHidden: true, limit: 100 });
    assert.deepEqual(withHidden.files.map((f) => f.path), ['.env', 'README.md', 'src/app.js']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('does not follow symbolic links and reports truncation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ide-tree-file-index-link-'));
  const outside = await mkdtemp(join(tmpdir(), 'ide-tree-file-index-outside-'));
  try {
    await writeFile(join(root, 'a.txt'), 'a\n');
    await writeFile(join(root, 'b.txt'), 'b\n');
    await writeFile(join(outside, 'secret.txt'), 's\n');
    await symlink(outside, join(root, 'linked'));

    const all = await listProjectFiles(root, { includeHidden: false, limit: 100 });
    assert.deepEqual(all.files.map((f) => f.path), ['a.txt', 'b.txt']);
    assert.equal(all.truncated, false);

    const capped = await listProjectFiles(root, { includeHidden: false, limit: 1 });
    assert.equal(capped.files.length, 1);
    assert.equal(capped.truncated, true);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('exports the shared ignored directory set', () => {
  assert.equal(SEARCH_IGNORED_DIRS.has('node_modules'), true);
  assert.equal(SEARCH_IGNORED_DIRS.has('dist'), true);
  assert.equal(SEARCH_IGNORED_DIRS.has('src'), false);
});
