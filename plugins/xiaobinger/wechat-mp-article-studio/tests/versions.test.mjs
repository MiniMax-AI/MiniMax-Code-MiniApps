// @ts-check
//
// Regression tests for what a new version inherits.
//
// A version that shares an object with the one before it is not a version:
// writing to the copy writes to the parent as well. The review of 1.2.0
// reproduced exactly that with the hand-written prompts, and these tests pin
// the fix.

import test from 'node:test';
import assert from 'node:assert/strict';

import { cloneRecords, nextVersion } from '../miniapp/node/versions.mjs';

const draft = {
  id: 'v1',
  articleId: 'a1',
  version: 1,
  topic: '主题',
  title: '标题',
  body: '旧正文',
  status: 'draft',
  assets: { cover: { assetId: 'c-1' }, illustrations: { 'illustration-1': { assetId: 'i-1' } } },
  promptOverrides: { cover: { prompt: 'v1 的手写提示词', anchor: '文章首图', updatedAt: 't0' } },
  renderFailures: { cover: { reason: '生成服务未返回任何图片', code: 'IMAGE_GENERATION_FAILED', at: 't0' } },
};

test('a new version does not share its prompts or failures with the one before it', () => {
  const next = nextVersion(draft, { body: '新正文' }, 'manual', 'v2', 't1');

  assert.notEqual(next.promptOverrides, draft.promptOverrides);
  assert.notEqual(next.renderFailures, draft.renderFailures);
  assert.notEqual(next.promptOverrides.cover, draft.promptOverrides.cover);
  assert.notEqual(next.renderFailures.cover, draft.renderFailures.cover);

  // Writing to the copy leaves the parent alone.
  next.promptOverrides.cover.prompt = 'v2 的手写提示词';
  delete next.renderFailures.cover;
  assert.equal(draft.promptOverrides.cover.prompt, 'v1 的手写提示词');
  assert.equal(draft.renderFailures.cover.reason, '生成服务未返回任何图片');
});

test('the new version starts from the values of the one before it', () => {
  const next = nextVersion(draft, { body: '新正文', title: '新标题' }, 'agent', 'v2', 't1');

  assert.equal(next.id, 'v2');
  assert.equal(next.version, 2);
  assert.equal(next.title, '新标题');
  assert.equal(next.body, '新正文');
  assert.equal(next.status, 'draft');
  assert.equal(next.versionSource, 'agent');
  assert.equal(next.assetsInheritedFrom, 1);
  assert.equal(next.promptOverrides.cover.prompt, 'v1 的手写提示词');
  assert.equal(next.renderFailures.cover.code, 'IMAGE_GENERATION_FAILED');
});

test('a draft without prompts or failures gets empty maps of its own', () => {
  const next = nextVersion({ id: 'v1', version: 1, body: '旧正文' }, { body: '新正文' }, 'manual', 'v2', 't1');

  assert.deepEqual(next.promptOverrides, {});
  assert.deepEqual(next.renderFailures, {});
});

test('the rendered images are still inherited, and are not copied here', () => {
  const next = nextVersion(draft, { body: '新正文' }, 'manual', 'v2', 't1');
  assert.equal(next.assets, draft.assets, '「配图继承自 vN」 still means the same images');
});

test('cloneRecords copies the map and every record in it', () => {
  const source = { cover: { prompt: 'a', anchor: 'b' }, 'illustration-1': { prompt: 'c' } };
  const copy = cloneRecords(source);

  assert.deepEqual(copy, source);
  assert.notEqual(copy, source);
  assert.notEqual(copy.cover, source.cover);
  copy.cover.prompt = 'changed';
  assert.equal(source.cover.prompt, 'a');
});

test('cloneRecords turns anything that is not a record map into an empty map', () => {
  assert.deepEqual(cloneRecords(undefined), {});
  assert.deepEqual(cloneRecords(null), {});
  assert.deepEqual(cloneRecords('text'), {});
  assert.deepEqual(cloneRecords([{ prompt: 'a' }]), {});
});

test('cloneRecords keeps a value that is not an object as it is', () => {
  const copy = cloneRecords({ cover: 'not a record', 'illustration-1': { prompt: 'c' } });
  assert.equal(copy.cover, 'not a record');
  assert.deepEqual(copy['illustration-1'], { prompt: 'c' });
});
