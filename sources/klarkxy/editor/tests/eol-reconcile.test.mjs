import test from 'node:test';
import assert from 'node:assert/strict';

import {
  detectEol,
  hashBlock,
  joinFrontmatter,
  restoreEol,
  splitFrontmatter,
  toLf,
} from '../../../../plugins/klarkxy/editor/miniapp/node/eol.mjs';
import { reconcileBlocks } from '../../../../plugins/klarkxy/editor/miniapp/node/reconcile.mjs';

test('CRLF document round-trips byte for byte', () => {
  const raw = '---\r\ntitle: 示例\r\n---\r\n# 标题\r\n\r\n第一段。\r\n';
  assert.equal(detectEol(raw), '\r\n');
  const lf = toLf(raw);
  const { frontmatter, body } = splitFrontmatter(lf);
  assert.equal(frontmatter, '---\ntitle: 示例\n---\n');
  assert.equal(body, '# 标题\n\n第一段。\n');
  assert.equal(restoreEol(joinFrontmatter(frontmatter, body), '\r\n'), raw);
});

test('LF document stays LF and frontmatter is optional', () => {
  const raw = '# 标题\n\n正文。\n';
  assert.equal(detectEol(raw), '\n');
  const { frontmatter, body } = splitFrontmatter(raw);
  assert.equal(frontmatter, '');
  assert.equal(body, raw);
  assert.equal(restoreEol(body, '\n'), raw);
});

test('block hash ignores line endings and trailing whitespace', () => {
  assert.equal(hashBlock('# 标题\r\n'), hashBlock('# 标题\n'));
  assert.equal(hashBlock(' 正文 '), hashBlock(' 正文'));
  assert.notEqual(hashBlock('正文'), hashBlock('正文。'));
});

test('reconcile keeps short ids for unchanged blocks and assigns new ones', () => {
  const previous = [
    { shortId: 'b1', type: 'heading', hash: hashBlock('# 标题'), markdown: '# 标题', folded: true },
    { shortId: 'b2', type: 'paragraph', hash: hashBlock('第一段。'), markdown: '第一段。', folded: false },
  ];
  const incoming = [
    { bnId: 'x', type: 'heading', hash: hashBlock('# 标题'), markdown: '# 标题' },
    { bnId: 'y', type: 'paragraph', hash: hashBlock('第一段。'), markdown: '第一段。' },
    { bnId: 'z', type: 'paragraph', hash: hashBlock('新增一段。'), markdown: '新增一段。' },
  ];
  const result = reconcileBlocks(previous, incoming, 3);
  assert.deepEqual(result.blocks.map((block) => block.shortId), ['b1', 'b2', 'b3']);
  assert.equal(result.blocks[0].folded, true);
  assert.equal(result.nextShortNum, 4);
});

test('reconcile reuses an id when only the tail of a block changed', () => {
  const before = '夜色压低了海岸线，风从北边吹过来，带着一股咸味。';
  const after = '夜色压低了海岸线，风从北边吹过来，带着一股盐味。';
  const previous = [{ shortId: 'b7', type: 'paragraph', hash: hashBlock(before), markdown: before, folded: false }];
  const incoming = [{ bnId: 'q', type: 'paragraph', hash: hashBlock(after), markdown: after }];
  const result = reconcileBlocks(previous, incoming, 8);
  assert.equal(result.blocks[0].shortId, 'b7');
  assert.equal(result.nextShortNum, 8);
});
