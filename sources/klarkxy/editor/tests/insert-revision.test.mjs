import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { setup, tick } from './helpers.mjs';
import { createPatchApplier } from '../src/patch-apply.ts';
import { handleRpc } from '../../../../plugins/klarkxy/editor/miniapp/node/mcp.mjs';

const block = (bnId, markdown) => ({ bnId, markdown });
async function editorState(t, initial, markdown) {
  const env = await setup(markdown);
  t.after(async () => { env.state.dispose(); await fs.rm(env.dir, { recursive: true, force: true }); });
  const mirror = (blocks, activeBlockId) => env.state.mirror({ docId: env.opened.docId, blocks, activeBlockId });
  const first = await mirror(initial, initial[0]?.bnId);
  return { ...env, mirror, first };
}
async function insert(state, args) {
  const reply = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'doc_insert', arguments: args } }, state);
  return JSON.parse(reply.result.content[0].text);
}

test('MCP doc_insert refuses a changed explicit or cursor anchor', async t => {
  const { state, mirror, first, page } = await editorState(t, [block('a', 'The shared anchor prefix: old')], 'The shared anchor prefix: old');
  state.seenRev();
  await mirror([block('a', 'The shared anchor prefix: human edit')], 'a');
  for (const args of [{ targetBlockId: first.blocks[0].shortId, baseRev: first.rev }, {}]) {
    const ret = await insert(state, { ...args, markdown: 'agent' });
    assert.equal(ret.status, 'BLOCK_MODIFIED_BY_USER');
    assert.equal(ret.currentMarkdown, 'The shared anchor prefix: human edit');
  }
  assert.equal(page.last('patch'), undefined);
});

test('valid anchor insert survives an edit to a different block', async t => {
  const { state, mirror, first, page } = await editorState(t, [block('a', 'anchor'), block('b', 'old')], 'anchor\n\nold');
  await mirror([block('a', 'anchor'), block('b', 'human')]);
  const request = insert(state, { targetBlockId: first.blocks[0].shortId, baseRev: first.rev, markdown: 'agent' });
  await tick();
  const { patch } = page.last('patch');
  assert.deepEqual(patch.expectInsert, [block('a', 'anchor')]);
  state.ack(patch.patchId, { status: 'APPLIED', blocks: [block('a', 'anchor'), block('c', 'agent'), block('b', 'human')] });
  assert.equal((await request).status, 'APPLIED');
});

test('empty-document insert refuses a stale revision; fresh insert can apply', async t => {
  const { state, mirror, page } = await editorState(t, [], '');
  const old = state.seenRev();
  await mirror([block('a', 'human')]);
  assert.equal((await insert(state, { position: 'end', baseRev: old, markdown: 'agent' })).status, 'VERSION_STALE');
  assert.equal(page.last('patch'), undefined);
  await mirror([]);
  const request = insert(state, { position: 'end', baseRev: state.rev, markdown: 'agent' });
  await tick();
  const { patch } = page.last('patch');
  assert.deepEqual(patch.expectInsert, []);
  state.ack(patch.patchId, { status: 'APPLIED', blocks: [block('c', 'agent')] });
  assert.equal((await request).status, 'APPLIED');
});

test('client apply preserves local typing not yet mirrored, including deferred inserts', () => {
  const human = { id: 'a', markdown: 'unsynced typing' };
  const mutations = [];
  const editor = {
    document: [human],
    tryParseMarkdownToBlocks: text => [text],
    insertBlocks: (...args) => mutations.push(args),
    replaceBlocks: (...args) => mutations.push(args),
  };
  const { apply } = createPatchApplier({ editor, toEditor: x => x, markdownOf: b => b.markdown });
  assert.throws(() => apply({ kind: 'insert', bnId: 'a', expectInsert: [block('a', 'before')], markdown: 'agent' }), /BLOCK_MODIFIED_BY_USER/);
  assert.throws(() => apply({ kind: 'insert', expectInsert: [], markdown: 'agent' }), /VERSION_STALE/);
  assert.deepEqual(mutations, []);
  assert.deepEqual(editor.document, [human]);
  apply({ kind: 'insert', bnId: 'a', expectInsert: [block('a', human.markdown)], markdown: 'agent' });
  assert.deepEqual(mutations.pop(), [['agent'], 'a', 'after']);
  editor.document = [];
  apply({ kind: 'insert', expectInsert: [], markdown: 'agent' });
  assert.deepEqual(mutations.pop(), [[], ['agent']]);
});
