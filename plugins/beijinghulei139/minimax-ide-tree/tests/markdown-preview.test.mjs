import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const preview = require('../miniapp/client/markdown-preview.js');
require('../miniapp/client/export.js');
const { parseMarkdown } = globalThis.IdeTreeExport;

test('splitFrontMatter extracts leading YAML block and keeps body', () => {
  const split = preview.splitFrontMatter('---\ntitle: 文档\ntags:\n  - a\n---\n# 标题\n正文');
  assert.equal(split.frontMatter, 'title: 文档\ntags:\n  - a');
  assert.equal(split.body, '# 标题\n正文');
});

test('splitFrontMatter ignores horizontal rules and non-YAML blocks', () => {
  const plain = preview.splitFrontMatter('# 标题\n\n---\n\n正文');
  assert.equal(plain.frontMatter, null);
  assert.equal(plain.body, '# 标题\n\n---\n\n正文');

  const notYaml = preview.splitFrontMatter('---\n# 标题\n这句不是 YAML\n---\n正文');
  assert.equal(notYaml.frontMatter, null);
  assert.match(notYaml.body, /^---/);
});

test('resolveRelativePath normalizes relative, root-relative and parent paths', () => {
  assert.equal(preview.resolveRelativePath('docs/guide.md', './images/a.png'), 'docs/images/a.png');
  assert.equal(preview.resolveRelativePath('docs/guide.md', '../README.md'), 'README.md');
  assert.equal(preview.resolveRelativePath('docs/guide.md', '/assets/logo.png'), 'assets/logo.png');
  assert.equal(preview.resolveRelativePath('docs/guide.md', 'other.md?x=1#sec'), 'docs/other.md');
  assert.equal(preview.resolveRelativePath('README.md', '../outside.md'), null);
  assert.equal(preview.resolveRelativePath('docs/guide.md', '../../../etc/passwd'), null);
  assert.equal(preview.resolveRelativePath('docs/guide.md', ''), null);
});

test('classifyLink separates anchors, local files, external links and escapes', () => {
  assert.deepEqual(preview.classifyLink('#安装', 'docs/guide.md'), { kind: 'anchor', anchor: '安装' });
  assert.deepEqual(preview.classifyLink('other.md#小节', 'docs/guide.md'), {
    kind: 'local',
    path: 'docs/other.md',
    anchor: '小节',
  });
  assert.deepEqual(preview.classifyLink('../README.md', 'docs/guide.md'), {
    kind: 'local',
    path: 'README.md',
    anchor: '',
  });
  assert.deepEqual(preview.classifyLink('https://example.com/a?b=1&amp;c=2', 'docs/guide.md'), {
    kind: 'external',
    href: 'https://example.com/a?b=1&c=2',
  });
  assert.equal(preview.classifyLink('mailto:a@b.com', 'a.md').kind, 'mailto');
  assert.equal(preview.classifyLink('../../secret.md', 'docs/guide.md').kind, 'invalid');
  assert.equal(preview.classifyLink('javascript:alert(1)', 'a.md').kind, 'other');
});

test('resolveImageSource maps local images to /api/image and never auto-loads external images', () => {
  assert.deepEqual(preview.resolveImageSource('./img/a b.png', 'docs/guide.md'), {
    kind: 'local',
    path: 'docs/img/a b.png',
    url: '/api/image?path=docs%2Fimg%2Fa%20b.png',
  });
  assert.deepEqual(preview.resolveImageSource('https://example.com/a.png', 'docs/guide.md'), {
    kind: 'external',
    href: 'https://example.com/a.png',
  });
  assert.equal(preview.resolveImageSource('data:image/png;base64,AAAA', 'a.md').kind, 'data');
  assert.equal(preview.resolveImageSource('../../../etc/passwd', 'docs/guide.md').kind, 'invalid');
});

test('slugifyHeading keeps CJK text and de-duplicates repeated headings', () => {
  const used = new Set();
  assert.equal(preview.slugifyHeading('安装 说明', used), '安装-说明');
  assert.equal(preview.slugifyHeading('安装 说明', used), '安装-说明-2');
  assert.equal(preview.slugifyHeading('Hello, World!', used), 'hello-world');
  assert.equal(preview.slugifyHeading('   ', used), 'section');
});

test('parseMarkdown keeps link href, image src and marks external link suffix for preview', () => {
  const blocks = parseMarkdown(
    '[文档](docs/guide.md) 与 [官网](https://example.com) 和 ![示意图](img/a.png)\n\n<https://example.org>',
  );
  const para = blocks[0];
  assert.equal(para.type, 'paragraph');
  const docLink = para.runs.find((run) => run.text === '文档');
  assert.equal(docLink.link, true);
  assert.equal(docLink.href, 'docs/guide.md');
  const suffix = para.runs.find((run) => run.linkSuffix);
  assert.equal(suffix.text, ' (https://example.com)');
  assert.equal(suffix.href, 'https://example.com');
  const image = para.runs.find((run) => run.image);
  assert.equal(image.text, '[图片：示意图]');
  assert.deepEqual(image.image, { src: 'img/a.png', alt: '示意图' });
  const auto = blocks[1].runs.find((run) => run.link);
  assert.equal(auto.href, 'https://example.org');
});
