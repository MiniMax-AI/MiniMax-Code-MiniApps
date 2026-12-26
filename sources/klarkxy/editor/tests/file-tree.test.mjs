import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildWorkspaceTree,
  collectDirKeys,
  defaultExpandedDirs,
  filterWorkspaceTree,
  findActiveAncestorDirs,
  resolveActivePathForRoot,
  sameFilePath,
} from '../src/file-tree.ts';

function entry(rel, root = 'H:\\Code\\demo') {
  const parts = rel.split('/');
  const name = parts[parts.length - 1];
  const path = root.endsWith('/') || root.endsWith('\\')
    ? root + parts.join('\\')
    : root + '\\' + parts.join('\\');
  return { name, rel, path };
}

test('buildWorkspaceTree returns empty array for empty or nullish input', () => {
  assert.deepEqual(buildWorkspaceTree([]), []);
  assert.deepEqual(buildWorkspaceTree(null), []);
  assert.deepEqual(buildWorkspaceTree(undefined), []);
});

test('buildWorkspaceTree sorts directories before files with numeric locale order', () => {
  const tree = buildWorkspaceTree([
    entry('zeta.md'),
    entry('chapter-10.md'),
    entry('chapter-2.md'),
    entry('notes/item-10.md'),
    entry('notes/item-2.md'),
    entry('dir10/a.md'),
    entry('dir2/a.md'),
    entry('alpha.md'),
  ]);

  assert.deepEqual(
    tree.map((n) => `${n.kind}:${n.name}`),
    [
      'dir:dir2',
      'dir:dir10',
      'dir:notes',
      'file:alpha.md',
      'file:chapter-2.md',
      'file:chapter-10.md',
      'file:zeta.md',
    ],
  );

  const notes = tree.find((n) => n.kind === 'dir' && n.rel === 'notes');
  assert.equal(notes.fileCount, 2);
  assert.deepEqual(
    notes.children.map((n) => n.name),
    ['item-2.md', 'item-10.md'],
  );
});

test('buildWorkspaceTree compacts single-child directory chains', () => {
  const tree = buildWorkspaceTree([
    entry('docs/guide.md'),
    entry('docs/design/desktop-workbench/spec.md'),
    entry('docs/design/desktop-workbench/notes.md'),
    entry('a/b/c/deep.md'),
  ]);

  // Top-level chain a -> b -> c has no sibling files, so it compacts completely.
  const chain = tree.find((n) => n.kind === 'dir' && n.rel === 'a/b/c');
  assert.ok(chain, 'expected compacted root chain a/b/c');
  assert.equal(chain.name, 'a/b/c');
  assert.equal(chain.fileCount, 1);
  assert.deepEqual(chain.children.map((n) => n.name), ['deep.md']);

  // docs contains both guide.md and design/, so docs is NOT compacted,
  // while design -> desktop-workbench IS compacted.
  const docs = tree.find((n) => n.kind === 'dir' && n.rel === 'docs');
  assert.ok(docs, 'expected uncompacted docs folder');
  assert.equal(docs.name, 'docs');
  assert.equal(docs.fileCount, 3);
  assert.deepEqual(
    docs.children.map((n) => `${n.kind}:${n.name}`),
    ['dir:design/desktop-workbench', 'file:guide.md'],
  );

  const design = docs.children[0];
  assert.equal(design.rel, 'docs/design/desktop-workbench');
  assert.equal(design.fileCount, 2);
  assert.deepEqual(design.children.map((n) => n.name), ['notes.md', 'spec.md']);
});

test('buildWorkspaceTree does NOT compact a folder that contains files alongside a subfolder', () => {
  const tree = buildWorkspaceTree([
    entry('docs/index.md'),
    entry('docs/sub/page.md'),
  ]);

  assert.equal(tree.length, 1);
  const docs = tree[0];
  assert.equal(docs.kind, 'dir');
  assert.equal(docs.name, 'docs');
  assert.equal(docs.rel, 'docs');
  assert.equal(docs.fileCount, 2);
  assert.deepEqual(
    docs.children.map((n) => `${n.kind}:${n.name}`),
    ['dir:sub', 'file:index.md'],
  );
  assert.equal(docs.children[0].rel, 'docs/sub');
  assert.equal(docs.children[0].fileCount, 1);
});

test('buildWorkspaceTree handles backslash rel paths and collects all dir keys', () => {
  const tree = buildWorkspaceTree([
    { name: 'intro.md', rel: 'docs\\intro.md', path: 'H:\\repo\\docs\\intro.md' },
    { name: 'api.md', rel: 'docs\\ref\\api.md', path: 'H:\\repo\\docs\\ref\\api.md' },
  ]);

  const keys = collectDirKeys(tree);
  assert.deepEqual([...keys].sort(), ['docs', 'docs/ref']);
});

test('filterWorkspaceTree returns original tree and empty expandedKeys on blank query', () => {
  const tree = buildWorkspaceTree([
    entry('docs/guide.md'),
    entry('README.md'),
  ]);
  const res = filterWorkspaceTree(tree, '   ');
  assert.equal(res.nodes.length, 2);
  assert.equal(res.expandedKeys.size, 0);
});

test('filterWorkspaceTree matches file rels, recomputes fileCount, and auto-expands ancestors', () => {
  const tree = buildWorkspaceTree([
    entry('docs/guide.md'),
    entry('docs/design/desktop-workbench/spec.md'),
    entry('docs/design/desktop-workbench/notes.md'),
    entry('blog/post.md'),
    entry('README.md'),
  ]);

  const res = filterWorkspaceTree(tree, 'SPEC');
  assert.deepEqual(res.nodes.map((n) => n.rel), ['docs']);
  const docs = res.nodes[0];
  assert.equal(docs.kind, 'dir');
  assert.equal(docs.fileCount, 1);
  assert.deepEqual(docs.children.map((n) => n.rel), ['docs/design/desktop-workbench']);
  assert.equal(docs.children[0].fileCount, 1);
  assert.deepEqual(docs.children[0].children.map((n) => n.name), ['spec.md']);

  assert.deepEqual(
    [...res.expandedKeys].sort(),
    ['docs', 'docs/design/desktop-workbench'],
  );

  // Ensure original tree was not mutated.
  const origDocs = tree.find((n) => n.rel === 'docs');
  assert.equal(origDocs.fileCount, 3);
});

test('filterWorkspaceTree includes full subtree when a directory name or rel matches', () => {
  const tree = buildWorkspaceTree([
    entry('docs/guide.md'),
    entry('docs/design/desktop-workbench/spec.md'),
    entry('docs/design/desktop-workbench/notes.md'),
    entry('docs/api/v1/endpoints.md'),
    entry('README.md'),
  ]);

  const res = filterWorkspaceTree(tree, 'desktop-workbench');
  assert.deepEqual(res.nodes.map((n) => n.rel), ['docs']);
  const docs = res.nodes[0];
  assert.equal(docs.fileCount, 2);
  assert.equal(docs.children.length, 1);
  const workbench = docs.children[0];
  assert.equal(workbench.rel, 'docs/design/desktop-workbench');
  assert.equal(workbench.fileCount, 2);
  assert.deepEqual(workbench.children.map((n) => n.name), ['notes.md', 'spec.md']);
  assert.deepEqual(
    [...res.expandedKeys].sort(),
    ['docs', 'docs/design/desktop-workbench'],
  );

  // Matching parent directory includes all nested subdirectories & expands them.
  const docsMatch = filterWorkspaceTree(tree, 'DOCS');
  assert.deepEqual(docsMatch.nodes.map((n) => n.rel), ['docs']);
  assert.equal(docsMatch.nodes[0].fileCount, 4);
  assert.deepEqual(
    [...docsMatch.expandedKeys].sort(),
    ['docs', 'docs/api/v1', 'docs/design/desktop-workbench'],
  );
});

test('defaultExpandedDirs expands all directories when totalFiles <= 24', () => {
  const files = [
    entry('docs/a.md'),
    entry('docs/sub/b.md'),
    entry('notes/c.md'),
    entry('notes/deep/leaf/d.md'),
  ];
  const tree = buildWorkspaceTree(files);

  const expanded = defaultExpandedDirs(tree, 24, null);
  assert.deepEqual(
    [...expanded].sort(),
    ['docs', 'docs/sub', 'notes', 'notes/deep/leaf'],
  );
});

test('defaultExpandedDirs expands only root dirs + activePath ancestors when totalFiles > 24', () => {
  const files = [
    entry('docs/index.md'),
    entry('docs/api/endpoints.md'),
    entry('docs/design/desktop-workbench/spec.md'),
    entry('guides/intro.md'),
    entry('guides/advanced/tuning.md'),
    entry('README.md'),
  ];
  // Pad to 25 files in a separate folder to exceed the 24-file threshold.
  for (let i = 1; i <= 19; i += 1) {
    files.push(entry(`archive/year-2025/item-${i}.md`));
  }
  const tree = buildWorkspaceTree(files);
  assert.equal(files.length, 25);

  // Active path uses opposite casing and forward slashes (Windows normalization).
  const active = 'h:/code/demo/docs/design/desktop-workbench/spec.md';
  const expanded = defaultExpandedDirs(tree, files.length, active);

  assert.deepEqual(
    [...expanded].sort(),
    [
      'archive/year-2025',
      'docs',
      'docs/design/desktop-workbench',
      'guides',
    ],
  );
  assert.equal(expanded.has('docs/api'), false);
  assert.equal(expanded.has('guides/advanced'), false);

  // Without an activePath, only depth-0 dirs are expanded.
  const expandedNoActive = defaultExpandedDirs(tree, files.length, '');
  assert.deepEqual(
    [...expandedNoActive].sort(),
    ['archive/year-2025', 'docs', 'guides'],
  );
});

test('sameFilePath compares Windows paths case-insensitively and POSIX paths case-sensitively', () => {
  // Windows drive paths
  assert.equal(
    sameFilePath('H:\\Code\\Repo\\docs\\Guide.md', 'h:/code/repo/docs/guide.md'),
    true,
  );
  assert.equal(
    sameFilePath('C:\\Users\\Alice\\\\docs\\a.md', 'c:/users/alice/docs/a.md'),
    true,
  );
  assert.equal(
    sameFilePath('C:\\Users\\Alice\\docs\\a.md', 'C:\\Users\\Alice\\docs\\b.md'),
    false,
  );

  // UNC paths
  assert.equal(
    sameFilePath('\\\\Server\\Share\\Docs\\Note.md', '//server/share/docs/note.md'),
    true,
  );

  // POSIX paths
  assert.equal(
    sameFilePath('/Users/alice/repo/docs/guide.md', '/Users/alice/repo/docs//guide.md'),
    true,
  );
  assert.equal(
    sameFilePath('/Users/alice/repo/docs/Guide.md', '/Users/alice/repo/docs/guide.md'),
    false,
  );

  // Empty / nullish inputs
  assert.equal(sameFilePath('', ''), false);
  assert.equal(sameFilePath(null, 'C:\\a.md'), false);
  assert.equal(sameFilePath(undefined, undefined), false);
});

test('buildWorkspaceTree preserves literal backslashes in POSIX filenames', () => {
  const tree = buildWorkspaceTree([
    { name: 'notes\\2024.md', rel: 'notes\\2024.md', path: '/workspace/notes\\2024.md' },
    { name: 'a\\b.md', rel: 'docs/a\\b.md', path: '/workspace/docs/a\\b.md' },
  ]);

  assert.deepEqual(
    tree.map((n) => `${n.kind}:${n.name}`),
    ['dir:docs', 'file:notes\\2024.md'],
  );
  assert.deepEqual([...collectDirKeys(tree)], ['docs']);
  assert.equal(tree[0].children[0].name, 'a\\b.md');
});

test('resolveActivePathForRoot maps symlink/subst workspace paths to resolvedRoot', () => {
  // macOS /tmp -> /private/tmp symlink workspace
  const macResolved = resolveActivePathForRoot(
    '/tmp/ws/docs/design/spec.md',
    '/tmp/ws',
    '/private/tmp/ws',
  );
  assert.equal(macResolved, '/private/tmp/ws/docs/design/spec.md');

  // Windows subst / junction workspace (case-insensitive)
  const winResolved = resolveActivePathForRoot(
    'z:\\ws\\Docs\\Spec.md',
    'Z:\\ws',
    'H:\\Code\\ws',
  );
  assert.equal(
    sameFilePath(winResolved, 'H:\\Code\\ws\\docs\\spec.md'),
    true,
  );

  // Already resolved or outside workspace: passed through unchanged
  assert.equal(
    resolveActivePathForRoot('/other/file.md', '/tmp/ws', '/private/tmp/ws'),
    '/other/file.md',
  );
  assert.equal(
    resolveActivePathForRoot('/private/tmp/ws/a.md', '/private/tmp/ws', '/private/tmp/ws'),
    '/private/tmp/ws/a.md',
  );
});

test('findActiveAncestorDirs returns only ancestors of the active file', () => {
  const tree = buildWorkspaceTree([
    entry('docs/index.md'),
    entry('docs/design/desktop-workbench/spec.md'),
    entry('guides/intro.md'),
  ]);
  const ancestors = findActiveAncestorDirs(
    tree,
    'h:/code/demo/docs/design/desktop-workbench/spec.md',
  );
  assert.deepEqual([...ancestors].sort(), ['docs', 'docs/design/desktop-workbench']);
  assert.equal(findActiveAncestorDirs(tree, 'H:\\code\\demo\\missing.md').size, 0);
});
