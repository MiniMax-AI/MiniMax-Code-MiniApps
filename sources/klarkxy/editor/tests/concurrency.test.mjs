import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createState } from '../../../../plugins/klarkxy/editor/miniapp/node/state.mjs';
import { fakePage, logger, setup, tick } from './helpers.mjs';

async function mirrorFirst(state, opened) {
  return state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: '今天天气很好。' },
    ],
    documentMarkdown: '# 标题\n\n今天天气很好。\n',
    activeBlockId: 'b2',
  });
}

test('openDoc writes initialMarkdown and the first mirror keeps rev at 1', async () => {
  const initial = '# 标题\n\n今天天气很好。\n';
  const { dir, file, state, opened } = await setup(initial);
  assert.equal(await fs.readFile(file, 'utf8'), initial);

  const first = await mirrorFirst(state, opened);
  assert.equal(first.ok, true);
  assert.equal(state.rev, 1);
  assert.deepEqual(first.blocks.map((block) => block.shortId), ['b1', 'b2']);

  const second = await mirrorFirst(state, opened);
  assert.equal(second.ok, true);
  assert.equal(state.rev, 1, 'an unchanged mirror must not bump the revision');

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});

test('doc_edit_text keeps the previous text so doc_undo can restore only that block', async () => {
  const { dir, state, opened, page } = await setup('# 标题\n\n今天天气很好。\n');
  const first = await mirrorFirst(state, opened);
  const b2 = first.blocks.find((block) => block.shortId === 'b2');

  const edit = state.patchEditText({ edits: [{ blockId: b2.shortId, oldText: '天气', newText: '气色' }], baseRev: 1 });
  await tick();
  const patch = page.last('patch');
  assert.equal(patch.patch.kind, 'edit');
  assert.equal(patch.patch.edits.length, 1);
  state.ack(patch.patch.patchId, {
    status: 'APPLIED',
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: '今天气色很好。' },
    ],
  });
  const applied = await edit;
  assert.equal(applied.status, 'APPLIED');

  const undo = state.undo({});
  await tick();
  const inverse = page.last('patch');
  assert.equal(inverse.patch.kind, 'restore-window');
  assert.deepEqual(inverse.patch.blocks, ['今天天气很好。']);
  state.ack(inverse.patch.patchId, {
    status: 'APPLIED',
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: '今天天气很好。' },
    ],
  });
  const reverted = await undo;
  assert.equal(reverted.status, 'APPLIED');
  assert.equal(state.blocks[0].markdown, '# 标题');
  assert.equal(state.blocks[1].markdown, '今天天气很好。');

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});

test('doc_replace refuses a block the user changed after the base revision', async () => {
  const before = '夜色压低了海岸线，风从北边吹过来，带着一股咸味。';
  const after = '夜色压低了海岸线，风从北边吹过来，带着一股盐味。';
  const { dir, state, opened } = await setup('# 标题\n\n' + before + '\n');
  const first = await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: before },
    ],
    documentMarkdown: '# 标题\n\n' + before + '\n',
  });
  const b2 = first.blocks.find((block) => block.shortId === 'b2');

  await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: after },
    ],
    documentMarkdown: '# 标题\n\n' + after + '\n',
  });
  assert.equal(state.rev, 2);

  const result = await state.patchReplace({ blockId: b2.shortId, markdown: 'AI 重写。', baseRev: 1 });
  assert.equal(result.status, 'BLOCK_MODIFIED_BY_USER');
  assert.equal(result.currentRev, 2);
  assert.equal(result.currentMarkdown, after);

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});

test('switching documents clears the undo log', async () => {
  const { dir, state, opened, page } = await setup('# 标题\n\n今天天气很好。\n');
  const first = await mirrorFirst(state, opened);
  const b2 = first.blocks.find((block) => block.shortId === 'b2');

  const edit = state.patchEditText({ edits: [{ blockId: b2.shortId, oldText: '天气', newText: '气色' }], baseRev: 1 });
  await tick();
  const patch = page.last('patch');
  state.ack(patch.patch.patchId, {
    status: 'APPLIED',
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: '今天气色很好。' },
    ],
  });
  assert.equal((await edit).status, 'APPLIED');

  const other = path.join(dir, 'other.md');
  const second = await state.openDoc({ path: other, createIfMissing: true, initialMarkdown: '# 另一篇\n' });
  assert.equal(second.status, 'OPENED');
  const undo = await state.undo({});
  assert.equal(undo.status, 'PATCH_NOT_FOUND');

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});

test('consecutive mirrors leave the last document on disk', async () => {
  const { dir, file, state, opened } = await setup('# 标题\n\n第一段。\n');
  await mirrorFirst(state, opened);

  await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: '第一次。' },
    ],
    documentMarkdown: '# 标题\n\n第一次。\n',
    edited: true,
  });
  await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: '第二次。' },
    ],
    documentMarkdown: '# 标题\n\n第二次。\n',
    edited: true,
  });
  await state.flush();
  assert.equal(await fs.readFile(file, 'utf8'), '# 标题\n\n第二次。\n');

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});

test('an empty document stays empty after a mirror and a save', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-empty-'));
  const file = path.join(dir, 'empty.md');
  await fs.writeFile(file, '');
  const page = fakePage();
  const state = createState({ dataDir: path.join(dir, 'data'), logger, page });
  const opened = await state.openDoc({ path: file });
  assert.equal(opened.status, 'OPENED');
  assert.equal(opened.body, '');

  await state.mirror({ docId: opened.docId, blocks: [], documentMarkdown: '', edited: true });
  await state.flush();
  assert.equal(await fs.readFile(file, 'utf8'), '');

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});

test('opening another document flushes the pending save', async () => {
  const { dir, state, opened } = await setup('# 标题\n\n初始。\n');
  await mirrorFirst(state, opened);
  await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: 'A-final' },
    ],
    documentMarkdown: '# 标题\n\nA-final\n',
    edited: true,
  });
  const other = path.join(dir, 'other.md');
  await state.openDoc({ path: other, createIfMissing: true, initialMarkdown: '# 另一篇\n' });
  assert.equal(await fs.readFile(path.join(dir, 'draft.md'), 'utf8'), '# 标题\n\nA-final\n');

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});

test('a multi-block edit undoes every block it touched', async () => {
  const { dir, state, opened, page } = await setup('# 标题\n\n第一段。\n\n第二段。\n');
  const first = await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: '第一段。' },
      { bnId: 'n3', type: 'paragraph', level: 0, markdown: '第二段。' },
    ],
    documentMarkdown: '# 标题\n\n第一段。\n\n第二段。\n',
  });
  const ids = first.blocks.map((block) => block.shortId);

  const edit = state.patchEditText({
    edits: [
      { blockId: ids[1], oldText: '第一段', newText: '甲' },
      { blockId: ids[2], oldText: '第二段', newText: '乙' },
    ],
    baseRev: 1,
  });
  await tick();
  const patch = page.last('patch');
  assert.equal(patch.patch.kind, 'edit');
  assert.equal(patch.patch.befores.length, 2);
  state.ack(patch.patch.patchId, {
    status: 'APPLIED',
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: '甲。' },
      { bnId: 'n3', type: 'paragraph', level: 0, markdown: '乙。' },
    ],
  });
  assert.equal((await edit).status, 'APPLIED');

  const undo = state.undo({});
  await tick();
  const inverse = page.last('patch');
  assert.equal(inverse.patch.kind, 'restore-window');
  assert.equal(inverse.patch.start, 1);
  assert.equal(inverse.patch.count, 2);
  assert.deepEqual(inverse.patch.blocks, ['第一段。', '第二段。']);
  state.ack(inverse.patch.patchId, {
    status: 'APPLIED',
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: '第一段。' },
      { bnId: 'n3', type: 'paragraph', level: 0, markdown: '第二段。' },
    ],
  });
  assert.equal((await undo).status, 'APPLIED');
  assert.equal(state.blocks[0].markdown, '# 标题');
  assert.equal(state.blocks[1].markdown, '第一段。');
  assert.equal(state.blocks[2].markdown, '第二段。');

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});
