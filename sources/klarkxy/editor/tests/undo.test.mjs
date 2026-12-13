import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { setup, tick } from './helpers.mjs';

test('undo keeps user edits made after the patch to other blocks', async () => {
  const { dir, file, state, opened, page } = await setup('# 标题\n\nA\n\nB\n');
  const first = await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: 'A' },
      { bnId: 'n3', type: 'paragraph', level: 0, markdown: 'B' },
    ],
    documentMarkdown: '# 标题\n\nA\n\nB\n',
  });
  const b3 = first.blocks.find((block) => block.shortId === 'b3').shortId;

  const replaced = state.patchReplace({ blockId: b3, markdown: 'B-ai', baseRev: 1 });
  await tick();
  state.ack(page.last('patch').patch.patchId, {
    status: 'APPLIED',
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: 'A' },
      { bnId: 'n3', type: 'paragraph', level: 0, markdown: 'B-ai' },
    ],
  });
  assert.equal((await replaced).status, 'APPLIED');

  await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: 'A-user' },
      { bnId: 'n3', type: 'paragraph', level: 0, markdown: 'B-ai' },
    ],
    documentMarkdown: '# 标题\n\nA-user\n\nB-ai\n',
    edited: true,
  });

  const undone = state.undo({});
  await tick();
  const back = page.last('patch').patch;
  assert.equal(back.kind, 'restore-window');
  assert.equal(back.start, 2);
  state.ack(page.last('patch').patch.patchId, {
    status: 'APPLIED',
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: 'A-user' },
      { bnId: 'n3', type: 'paragraph', level: 0, markdown: 'B' },
    ],
  });
  assert.equal((await undone).status, 'APPLIED');
  await state.flush();
  assert.equal(await fs.readFile(file, 'utf8'), '# 标题\n\nA-user\n\nB\n');

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});

test('undo refuses a block the user changed after the patch', async () => {
  const { dir, state, opened, page } = await setup('# 标题\n\nA\n');
  const first = await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: 'A' },
    ],
    documentMarkdown: '# 标题\n\nA\n',
  });
  const b2 = first.blocks.find((block) => block.shortId === 'b2').shortId;

  const replaced = state.patchReplace({ blockId: b2, markdown: 'A-ai', baseRev: 1 });
  await tick();
  state.ack(page.last('patch').patch.patchId, {
    status: 'APPLIED',
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: 'A-ai' },
    ],
  });
  assert.equal((await replaced).status, 'APPLIED');

  await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: 'A-user' },
    ],
    documentMarkdown: '# 标题\n\nA-user\n',
    edited: true,
  });
  const patched = page.last('patch').patch.patchId;

  const undo = await state.undo({});
  assert.equal(undo.status, 'BLOCK_MODIFIED_BY_USER');
  assert.equal(page.last('patch').patch.patchId, patched, 'a refused undo sends no patch');

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});

test('consecutive undos walk back one patch at a time', async () => {
  const { dir, state, opened, page } = await setup('# 标题\n\nA\n\nB\n');
  const first = await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: 'A' },
      { bnId: 'n3', type: 'paragraph', level: 0, markdown: 'B' },
    ],
    documentMarkdown: '# 标题\n\nA\n\nB\n',
  });
  const ids = first.blocks.map((block) => block.shortId);
  const snapshot = (two) => [
    { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
    { bnId: 'n2', type: 'paragraph', level: 0, markdown: two },
    { bnId: 'n3', type: 'paragraph', level: 0, markdown: 'B' },
  ];

  const one = state.patchReplace({ blockId: ids[1], markdown: 'A-ai', baseRev: 1 });
  await tick();
  state.ack(page.last('patch').patch.patchId, { status: 'APPLIED', blocks: snapshot('A-ai') });
  assert.equal((await one).status, 'APPLIED');

  const two = state.patchReplace({ blockId: ids[2], markdown: 'B-ai', baseRev: 2 });
  await tick();
  state.ack(page.last('patch').patch.patchId, {
    status: 'APPLIED',
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: 'A-ai' },
      { bnId: 'n3', type: 'paragraph', level: 0, markdown: 'B-ai' },
    ],
  });
  assert.equal((await two).status, 'APPLIED');

  const firstUndo = state.undo({});
  await tick();
  assert.equal(page.last('patch').patch.start, 2);
  state.ack(page.last('patch').patch.patchId, {
    status: 'APPLIED',
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: 'A-ai' },
      { bnId: 'n3', type: 'paragraph', level: 0, markdown: 'B' },
    ],
  });
  assert.equal((await firstUndo).status, 'APPLIED');

  const secondUndo = state.undo({});
  await tick();
  assert.equal(page.last('patch').patch.start, 1);
  state.ack(page.last('patch').patch.patchId, { status: 'APPLIED', blocks: snapshot('A') });
  assert.equal((await secondUndo).status, 'APPLIED');

  assert.equal((await state.undo({})).status, 'PATCH_NOT_FOUND');

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});
