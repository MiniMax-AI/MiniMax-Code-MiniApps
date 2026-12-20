import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createState } from '../../../../plugins/klarkxy/editor/miniapp/node/state.mjs';
import { fakePage, logger, setup, tick } from './helpers.mjs';


test('a mirror without an edit never rewrites a hand-wrapped file', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-fidelity-'));
  const file = path.join(dir, 'wrapped.md');
  const original = '# 标题\r\n\r\n这是一段说明文字，手工折行写到一半，\r\n第二行接着写。\r\n\r\n1. 第一步\r\n2. 第二步\r\n';
  await fs.writeFile(file, original);
  const state = createState({ dataDir: path.join(dir, 'data'), logger, page: fakePage() });
  const opened = await state.openDoc({ path: file });
  assert.equal(opened.status, 'OPENED');

  const reflowed = ['# 标题', '', '这是一段说明文字，手工折行写到一半，\\', '第二行接着写。', '', '1. 第一步', '', '1. 第二步', ''].join('\n');
  const wrapped = '这是一段说明文字，手工折行写到一半，\\' + '\n' + '第二行接着写。';
  await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: wrapped },
      { bnId: 'n3', type: 'numberedListItem', level: 0, markdown: '1. 第一步' },
      { bnId: 'n4', type: 'numberedListItem', level: 0, markdown: '1. 第二步' },
    ],
    documentMarkdown: reflowed,
  });
  await state.flush();
  assert.equal(await fs.readFile(file, 'utf8'), original, 'an opened, unedited document stays byte-identical');

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});

test('a mirror with no edit never empties the file', async () => {
  const { dir, file, state, opened } = await setup('# 标题\n\n第一段。\n');
  await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: '改过。' },
    ],
    documentMarkdown: '# 标题\n\n改过。\n',
    edited: true,
  });
  await state.flush();
  assert.equal(await fs.readFile(file, 'utf8'), '# 标题\n\n改过。\n');

  await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: '改过。' },
    ],
    documentMarkdown: '',
    edited: false,
  });
  await state.flush();
  assert.equal(await fs.readFile(file, 'utf8'), '# 标题\n\n改过。\n', 'an idle heartbeat leaves the file alone');

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});

test('a mirror that follows a real edit writes the file', async () => {
  const { dir, file, state, opened } = await setup('# 标题\n\n第一段。\n');
  await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: '第一段。' },
    ],
    documentMarkdown: '# 标题\n\n第一段。\n',
  });
  await state.flush();
  assert.equal(await fs.readFile(file, 'utf8'), '# 标题\n\n第一段。\n');

  await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: '改写过了。' },
    ],
    documentMarkdown: '# 标题\n\n改写过了。\n',
    edited: true,
  });
  await state.flush();
  assert.equal(await fs.readFile(file, 'utf8'), '# 标题\n\n改写过了。\n');

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});

test('an applied Agent patch lands on disk without a page edit', async () => {
  const { dir, file, state, opened, page } = await setup('# 标题\n\n第一段。\n');
  const first = await state.mirror({
    docId: opened.docId,
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: '第一段。' },
    ],
    documentMarkdown: '# 标题\n\n第一段。\n',
  });
  const b2 = first.blocks.find((block) => block.shortId === 'b2');

  const replaced = state.patchReplace({ blockId: b2.shortId, markdown: 'AI 写的。', baseRev: 1 });
  await tick();
  const patch = page.last('patch');
  state.ack(patch.patch.patchId, {
    status: 'APPLIED',
    blocks: [
      { bnId: 'n1', type: 'heading', level: 1, markdown: '# 标题' },
      { bnId: 'n2', type: 'paragraph', level: 0, markdown: 'AI 写的。' },
    ],
  });
  assert.equal((await replaced).status, 'APPLIED');
  await state.flush();
  assert.equal(await fs.readFile(file, 'utf8'), '# 标题\n\nAI 写的。\n');

  state.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});
