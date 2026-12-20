import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { fakePage, logger, setup, tick } from './helpers.mjs';

test('a base revision outside the retained history is refused, the current one applies', async () => {
  const { dir, state, opened, page } = await setup('# 标题\n\n第一段。\n');
  let current = await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: 'v0' },
    ],
    documentMarkdown: '# 标题\n\nv0\n',
  });
  for (let index = 1; index <= 30; index += 1) {
    current = await state.mirror({
      docId: opened.docId,
      blocks: [
        { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
        { bnId: 'n2', type: 'paragraph', level: 0, markdown: 'v' + index },
      ],
      documentMarkdown: '# 标题\n\nv' + index + '\n',
      edited: true,
    });
  }
  assert.equal(state.rev, 31);
  const blockId = current.blocks[1].shortId;

  const staleReplace = await state.patchReplace({ blockId, markdown: '新句子。', baseRev: 1 });
  assert.equal(staleReplace.status, 'VERSION_STALE');
  assert.equal(staleReplace.currentRev, 31);

  const staleEdit = await state.patchEditText({ edits: [{ blockId, oldText: 'v30', newText: 'v3' }], baseRev: 1 });
  assert.equal(staleEdit.status, 'VERSION_STALE');

  const future = await state.patchReplace({ blockId, markdown: '未来。', baseRev: 32 });
  assert.equal(future.status, 'VERSION_STALE');

  const applied = state.patchReplace({ blockId, markdown: '最新。', baseRev: 31 });
  await tick();
  const patch = page.last('patch');
  state.ack(patch.patch.patchId, {
    status: 'APPLIED',
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: '最新。' },
    ],
  });
  assert.equal((await applied).status, 'APPLIED');

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});

test('undo restores the pre-patch snapshot and consumes its entry', async () => {
  const { dir, file, state, opened, page } = await setup('# 标题\n\n第一段。\n');
  const first = await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: '第一段。' },
    ],
    documentMarkdown: '# 标题\n\n第一段。\n',
  });
  const blockId = first.blocks.find((block) => block.shortId === 'b2').shortId;

  const replaced = state.patchReplace({ blockId, markdown: 'AI 写的。', baseRev: 1 });
  await tick();
  state.ack(page.last('patch').patch.patchId, {
    status: 'APPLIED',
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: 'AI 写的。' },
    ],
  });
  assert.equal((await replaced).status, 'APPLIED');
  await state.flush();
  assert.equal(await fs.readFile(file, 'utf8'), '# 标题\n\nAI 写的。\n');

  const undone = state.undo({});
  await tick();
  const back = page.last('patch').patch;
  assert.equal(back.kind, 'restore-window');
  assert.equal(back.start, 1);
  assert.equal(back.count, 1);
  assert.deepEqual(back.blocks, ['第一段。']);
  assert.deepEqual(back.expect, ['AI 写的。']);
  assert.deepEqual(back.bnIds, ['n2'], 'the undo patch is deferrable while the user is in that block');
  state.ack(page.last('patch').patch.patchId, {
    status: 'APPLIED',
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: '第一段。' },
    ],
  });
  assert.equal((await undone).status, 'APPLIED');
  await state.flush();
  assert.equal(await fs.readFile(file, 'utf8'), '# 标题\n\n第一段。\n');

  const again = await state.undo({});
  assert.equal(again.status, 'PATCH_NOT_FOUND');

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});

test('a deferred patch is not undoable and never throws', async () => {
  const { dir, state, opened, page } = await setup('# 标题\n\n第一段。\n');
  await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: '第一段。' },
    ],
    documentMarkdown: '# 标题\n\n第一段。\n',
  });

  const inserted = state.patchInsert({ markdown: '新段。', position: 'end' });
  await tick();
  state.ack(page.last('patch').patch.patchId, { status: 'APPLIED_DEFERRED' });
  assert.equal((await inserted).status, 'APPLIED_DEFERRED');

  const undo = await state.undo({});
  assert.equal(undo.status, 'PATCH_NOT_FOUND');

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});

test('a write without baseRev is checked against the last revision the Agent saw', async () => {
  const { dir, state, opened, page } = await setup('# 标题\n\nA\n');
  const first = await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: 'A' },
    ],
    documentMarkdown: '# 标题\n\nA\n',
  });
  const blockId = first.blocks.find((block) => block.shortId === 'b2').shortId;

  const applied = state.patchReplace({ blockId, markdown: 'A-ai' });
  await tick();
  const patch = page.last('patch');
  assert.ok(patch, 'a write without baseRev reaches the page');
  state.ack(patch.patch.patchId, {
    status: 'APPLIED',
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: 'A-ai' },
    ],
  });
  assert.equal((await applied).status, 'APPLIED');

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});

test('a document path outside Markdown is refused', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-ext-'));
  const file = path.join(dir, 'notes.txt');
  await fs.writeFile(file, 'not markdown');
  const { createState } = await import('../../../../plugins/klarkxy/editor/miniapp/node/state.mjs');
  const state = createState({ dataDir: path.join(dir, 'data'), logger, page: fakePage() });
  const opened = await state.openDoc({ path: file });
  assert.equal(opened.status, 'INVALID_PATH');
  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});
