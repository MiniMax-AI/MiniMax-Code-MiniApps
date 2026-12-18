import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { start } from '../miniapp/node/server.mjs';

const pluginRoot = fileURLToPath(new URL('..', import.meta.url));

async function freePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function boot() {
  const dataDir = await mkdtemp(join(tmpdir(), 'requirement-inbox-'));
  const controller = new AbortController();
  const port = await freePort();
  const errors = [];
  const lifecycle = await start({
    pluginRoot,
    dataDir,
    listen: { host: '127.0.0.1', port },
    signal: controller.signal,
    logger: { info() {}, error: (...args) => errors.push(args) },
  });
  return {
    base: `http://127.0.0.1:${port}`,
    errors,
    async close() {
      await lifecycle.dispose();
      controller.abort();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

async function request(base, path, { method = 'GET', body } = {}) {
  const init = { method };
  if (body !== undefined) {
    init.headers = { 'content-type': 'application/json' };
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const response = await fetch(`${base}${path}`, init);
  return { status: response.status, body: await response.json() };
}

test('HTTP errors keep their status code and message instead of becoming 500', async (t) => {
  const app = await boot();
  t.after(() => app.close());

  const snapshot = await request(app.base, '/api/snapshot');
  assert.equal(snapshot.status, 200);
  const itemId = snapshot.body.items[0].id;

  const emptyTitle = await request(app.base, `/api/items/${itemId}`, { method: 'PATCH', body: { title: '   ' } });
  assert.equal(emptyTitle.status, 400);
  assert.deepEqual(emptyTitle.body, { error: 'invalid_input', message: '请填写标题。' });

  const missingTitle = await request(app.base, '/api/items', { method: 'POST', body: { type: '需求' } });
  assert.equal(missingTitle.status, 400);
  assert.equal(missingTitle.body.error, 'invalid_input');

  const badEnum = await request(app.base, '/api/items', { method: 'POST', body: { title: '测试', type: '不存在' } });
  assert.equal(badEnum.status, 400);
  assert.equal(badEnum.body.error, 'invalid_input');

  const badStatus = await request(app.base, `/api/items/${itemId}/status`, { method: 'POST', body: { status: '不存在' } });
  assert.equal(badStatus.status, 400);
  assert.equal(badStatus.body.error, 'invalid_status');

  const unknownItem = await request(app.base, '/api/items/missing-id/status', { method: 'POST', body: { status: '推进中' } });
  assert.equal(unknownItem.status, 404);
  assert.deepEqual(unknownItem.body, { error: 'item_not_found', message: '这条记录已经不在了。' });

  const deleteMissing = await request(app.base, '/api/items/missing-id', { method: 'DELETE' });
  assert.equal(deleteMissing.status, 404);
  assert.equal(deleteMissing.body.error, 'item_not_found');

  const badJson = await request(app.base, '/api/items', { method: 'POST', body: '{"title":' });
  assert.equal(badJson.status, 400);
  assert.equal(badJson.body.error, 'invalid_json');

  const arrayJson = await request(app.base, '/api/items', { method: 'POST', body: '[]' });
  assert.equal(arrayJson.status, 400);
  assert.equal(arrayJson.body.error, 'invalid_json');

  const badId = await request(app.base, '/api/items/%E0%A4%A', { method: 'PATCH', body: { title: 'x' } });
  assert.equal(badId.status, 400);
  assert.equal(badId.body.error, 'invalid_id');

  const badStatusId = await request(app.base, '/api/items/%E0%A4%A/status', { method: 'POST', body: { status: '推进中' } });
  assert.equal(badStatusId.status, 400);
  assert.equal(badStatusId.body.error, 'invalid_id');

  const tooLarge = await request(app.base, '/api/items', {
    method: 'POST',
    body: JSON.stringify({ title: 'x'.repeat(70 * 1024) }),
  });
  assert.equal(tooLarge.status, 413);
  assert.equal(tooLarge.body.error, 'payload_too_large');

  const unknownRoute = await request(app.base, '/api/nope');
  assert.equal(unknownRoute.status, 404);
  assert.equal(unknownRoute.body.error, 'not_found');

  assert.equal(app.errors.length, 0, 'none of these errors should be logged as internal failures');
});

test('core item flow: create, edit, status timestamps, stats and delete', async (t) => {
  const app = await boot();
  t.after(() => app.close());

  const initial = await request(app.base, '/api/snapshot');
  assert.equal(initial.body.items.length, 5);

  const created = await request(app.base, '/api/items', {
    method: 'POST',
    body: { title: '  写一份测试  ', note: '覆盖主流程', type: '需求', priority: '高', archive: '不归档' },
  });
  assert.equal(created.status, 201);
  const item = created.body.items.find((entry) => entry.title === '写一份测试');
  assert.ok(item);
  assert.equal(item.status, '停放');
  assert.equal(item.startedAt, null);

  const edited = await request(app.base, `/api/items/${item.id}`, {
    method: 'PATCH',
    body: { title: '写一份测试', priority: '低' },
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.items.find((entry) => entry.id === item.id).priority, '低');

  const active = await request(app.base, `/api/items/${item.id}/status`, { method: 'POST', body: { status: '推进中' } });
  let current = active.body.items.find((entry) => entry.id === item.id);
  assert.equal(current.status, '推进中');
  assert.ok(current.startedAt > 0);
  assert.equal(active.body.focus.current.id, item.id);
  assert.equal(active.body.stats.active, 1);

  const killed = await request(app.base, `/api/items/${item.id}/status`, { method: 'POST', body: { status: '已砍掉' } });
  current = killed.body.items.find((entry) => entry.id === item.id);
  assert.ok(current.killedAt > 0);
  assert.equal(current.completedAt, null);
  assert.equal(killed.body.stats.killedThisWeek, 1);

  // Moving directly from 已砍掉 to 已完成 must clear the old killedAt so stats stay consistent.
  const done = await request(app.base, `/api/items/${item.id}/status`, { method: 'POST', body: { status: '已完成' } });
  current = done.body.items.find((entry) => entry.id === item.id);
  assert.ok(current.completedAt > 0);
  assert.equal(current.killedAt, null);
  assert.equal(done.body.stats.killedThisWeek, 0);

  const killedAgain = await request(app.base, `/api/items/${item.id}/status`, { method: 'POST', body: { status: '已砍掉' } });
  current = killedAgain.body.items.find((entry) => entry.id === item.id);
  assert.ok(current.killedAt > 0);
  assert.equal(current.completedAt, null);

  const parked = await request(app.base, `/api/items/${item.id}/status`, { method: 'POST', body: { status: '停放' } });
  current = parked.body.items.find((entry) => entry.id === item.id);
  assert.equal(current.startedAt, null);
  assert.equal(current.completedAt, null);
  assert.equal(current.killedAt, null);

  const removed = await request(app.base, `/api/items/${item.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.items.length, 5);

  const removedAgain = await request(app.base, `/api/items/${item.id}`, { method: 'DELETE' });
  assert.equal(removedAgain.status, 404);
  assert.equal(removedAgain.body.error, 'item_not_found');
});
