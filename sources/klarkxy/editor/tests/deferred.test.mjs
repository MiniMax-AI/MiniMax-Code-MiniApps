import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { setup, tick } from './helpers.mjs';


test('a deferred patch becomes undoable only after the user applies it', async () => {
  const { dir, file, state, opened, page } = await setup('# 标题\n\n第一段。\n');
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
  const patchId = page.last('patch').patch.patchId;
  state.ack(patchId, { status: 'APPLIED_DEFERRED' });
  assert.equal((await inserted).status, 'APPLIED_DEFERRED');
  assert.equal((await state.undo({})).status, 'PATCH_NOT_FOUND');

  assert.equal(state.ack(patchId, {
    status: 'APPLIED',
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: '第一段。' },
      { bnId: 'n3', type: 'paragraph', level: 0, markdown: '新段。' },
    ],
  }), true);

  const undo = state.undo({});
  await tick();
  const back = page.last('patch').patch;
  assert.equal(back.kind, 'restore-window');
  assert.equal(back.start, 2);
  assert.equal(back.count, 1);
  assert.deepEqual(back.blocks, []);
  state.ack(back.patchId, {
    status: 'APPLIED',
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: '第一段。' },
    ],
  });
  assert.equal((await undo).status, 'APPLIED');
  await state.flush();
  assert.equal(await fs.readFile(file, 'utf8'), '# 标题\n\n第一段。\n');

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});

test('a dismissed deferred patch never becomes undoable', async () => {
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
  const patchId = page.last('patch').patch.patchId;
  state.ack(patchId, { status: 'APPLIED_DEFERRED' });
  assert.equal((await inserted).status, 'APPLIED_DEFERRED');
  assert.equal(state.ack(patchId, { status: 'DISMISSED' }), true);
  assert.equal((await state.undo({})).status, 'PATCH_NOT_FOUND');

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});

test('undo after a deferred apply keeps edits made while the patch waited', async () => {
  const { dir, file, state, opened, page } = await setup('# 标题\n\nA\n');
  await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: 'A' },
    ],
    documentMarkdown: '# 标题\n\nA\n',
  });

  const inserted = state.patchInsert({ markdown: '新段。', position: 'end' });
  await tick();
  const patchId = page.last('patch').patch.patchId;
  state.ack(patchId, { status: 'APPLIED_DEFERRED' });
  assert.equal((await inserted).status, 'APPLIED_DEFERRED');

  await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: 'A-user' },
    ],
    documentMarkdown: '# 标题\n\nA-user\n',
    edited: true,
  });

  const preApply = [
    { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
    { bnId: 'n2', type: 'paragraph', level: 0, markdown: 'A-user' },
  ];
  assert.equal(state.ack(patchId, {
    status: 'APPLIED',
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: 'A-user' },
      { bnId: 'n3', type: 'paragraph', level: 0, markdown: '新段。' },
    ],
    beforeBlocks: preApply,
  }), true);

  const undo = state.undo({});
  await tick();
  const back = page.last('patch').patch;
  assert.equal(back.kind, 'restore-window');
  assert.equal(back.start, 2);
  assert.equal(back.count, 1);
  assert.deepEqual(back.blocks, []);
  state.ack(back.patchId, { status: 'APPLIED', blocks: preApply });
  assert.equal((await undo).status, 'APPLIED');
  await state.flush();
  assert.equal(await fs.readFile(file, 'utf8'), '# 标题\n\nA-user\n');
  assert.equal(state.blocks[1].markdown, 'A-user');

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});
