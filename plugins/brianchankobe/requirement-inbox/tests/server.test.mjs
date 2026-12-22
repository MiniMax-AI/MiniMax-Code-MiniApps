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

test('JSON import merges by id: updates matching items, appends new ones, keeps the rest', async (t) => {
  const app = await boot();
  t.after(() => app.close());

  const initial = await request(app.base, '/api/snapshot');
  const seed = initial.body.items.find((entry) => entry.id === 'seed-1');
  assert.ok(seed);

  const exportedItems = [
    {
      ...seed,
      title: '导入恢复后的标题',
      priority: '低',
      status: '已完成',
      startedAt: 1700000000000,
      completedAt: 1700000001000,
      killedAt: null,
      updatedAt: 1700000001000,
    },
    {
      id: 'imported-1',
      title: '导入的新条目',
      note: '来自备份',
      type: '灵感',
      priority: '高',
      status: '推进中',
      archive: '不归档',
      createdAt: 1690000000000,
      updatedAt: 1690000000500,
      startedAt: 1690000000500,
      completedAt: null,
      killedAt: null,
    },
  ];

  // 本地先新增一条不在导入文件里的条目，导入后必须保留
  const local = await request(app.base, '/api/items', { method: 'POST', body: { title: '本地新增条目' } });
  const localItem = local.body.items.find((entry) => entry.title === '本地新增条目');

  const imported = await request(app.base, '/api/import', { method: 'POST', body: { items: exportedItems } });
  assert.equal(imported.status, 200);
  assert.deepEqual(imported.body.result, { added: 1, updated: 1 });

  const snapshot = imported.body.snapshot;
  const restored = snapshot.items.find((entry) => entry.id === 'seed-1');
  assert.equal(restored.title, '导入恢复后的标题');
  assert.equal(restored.priority, '低');
  assert.equal(restored.status, '已完成');
  assert.equal(restored.startedAt, 1700000000000);
  assert.equal(restored.completedAt, 1700000001000);
  assert.equal(restored.killedAt, null);

  const appended = snapshot.items.find((entry) => entry.id === 'imported-1');
  assert.equal(appended.title, '导入的新条目');
  assert.equal(appended.status, '推进中');
  assert.equal(appended.createdAt, 1690000000000);
  assert.equal(snapshot.items.some((entry) => entry.id === localItem.id), true);
  assert.equal(snapshot.items.length, 7);
  assert.equal(snapshot.focus.current.id, 'imported-1');
});

test('JSON import rejects invalid items atomically with a row number in the message', async (t) => {
  const app = await boot();
  t.after(() => app.close());

  const initial = await request(app.base, '/api/snapshot');
  const seed = initial.body.items.find((entry) => entry.id === 'seed-1');
  const validNew = {
    id: 'should-not-land',
    title: '不该写入的条目',
    note: '',
    type: '想法',
    priority: '中',
    status: '停放',
    archive: '不归档',
    createdAt: 1,
    updatedAt: 1,
    startedAt: null,
    completedAt: null,
    killedAt: null,
  };

  const missingList = await request(app.base, '/api/import', { method: 'POST', body: { rows: [] } });
  assert.equal(missingList.status, 400);
  assert.equal(missingList.body.error, 'invalid_import');

  const missingId = await request(app.base, '/api/import', {
    method: 'POST',
    body: { items: [validNew, { ...validNew, id: ' ' }] },
  });
  assert.equal(missingId.status, 400);
  assert.match(missingId.body.message, /第 2 条：缺少 id/);

  const badStatus = await request(app.base, '/api/import', {
    method: 'POST',
    body: { items: [{ ...seed, status: '瞎写的状态' }] },
  });
  assert.equal(badStatus.status, 400);
  assert.match(badStatus.body.message, /第 1 条：未知的状态/);

  const badTime = await request(app.base, '/api/import', {
    method: 'POST',
    body: { items: [{ ...seed, createdAt: '不是时间' }] },
  });
  assert.equal(badTime.status, 400);
  assert.match(badTime.body.message, /第 1 条：创建时间格式不对/);

  // 超出 JS Date 可表示范围的时间戳（±8.64e15）会让客户端渲染时抛错，必须拒绝
  const tooLargeTime = await request(app.base, '/api/import', {
    method: 'POST',
    body: { items: [{ ...validNew, createdAt: 8.64e15 + 1 }] },
  });
  assert.equal(tooLargeTime.status, 400);
  assert.match(tooLargeTime.body.message, /第 1 条：创建时间格式不对/);

  const tooLargeFlowTime = await request(app.base, '/api/import', {
    method: 'POST',
    body: { items: [{ ...validNew, startedAt: 1e20 }] },
  });
  assert.equal(tooLargeFlowTime.status, 400);
  assert.match(tooLargeFlowTime.body.message, /第 1 条：开始时间格式不对/);

  // 整批回滚：前一条合法的新条目也不能落库
  const snapshot = await request(app.base, '/api/snapshot');
  assert.equal(snapshot.body.items.some((entry) => entry.id === 'should-not-land'), false);
  assert.equal(snapshot.body.items.length, 5);
  assert.equal(app.errors.length, 0);
});

test('JSON import also accepts the older panel export format', async (t) => {
  const app = await boot();
  t.after(() => app.close());

  const legacyItems = [
    {
      id: 8,
      title: '旧版条目-停放',
      note: '',
      type: '需求',
      priority: '高',
      status: '停放',
      archiveTo: '',
      createdAt: '2026-12-17T16:29:07.382Z',
      updatedAt: '2026-12-17T16:29:07.382Z',
      statusChangedAt: '2026-12-17T16:29:07.382Z',
    },
    {
      id: 2,
      title: '旧版条目-推进中',
      note: '说明',
      type: '想法',
      priority: '中',
      status: '推进中',
      archiveTo: '思路沉淀',
      createdAt: '2026-12-16T17:02:56.397Z',
      updatedAt: '2026-12-17T16:48:34.488Z',
      statusChangedAt: '2026-12-17T16:48:34.488Z',
    },
    {
      id: 1,
      title: '旧版条目-已完成',
      note: '',
      type: '个人输出',
      priority: '低',
      status: '已完成',
      archiveTo: '创意灵感',
      createdAt: '2026-12-16T17:02:56.397Z',
      updatedAt: '2026-12-17T16:43:20.750Z',
      statusChangedAt: '2026-12-17T16:43:20.750Z',
    },
    {
      id: 5,
      title: '旧版条目-已砍掉',
      note: '',
      type: '灵感',
      priority: '低',
      status: '已砍掉',
      archiveTo: '思路沉淀',
      createdAt: '2026-12-16T17:02:56.397Z',
      updatedAt: '2026-12-16T17:17:39.152Z',
      statusChangedAt: '2026-12-16T17:17:39.152Z',
    },
  ];

  const imported = await request(app.base, '/api/import', { method: 'POST', body: { items: legacyItems } });
  assert.equal(imported.status, 200);
  assert.deepEqual(imported.body.result, { added: 4, updated: 0 });

  const snapshot = imported.body.snapshot;
  const parked = snapshot.items.find((entry) => entry.id === '8');
  assert.equal(parked.archive, '不归档');
  assert.equal(parked.createdAt, Date.parse('2026-12-17T16:29:07.382Z'));
  assert.equal(parked.startedAt, null);
  const active = snapshot.items.find((entry) => entry.id === '2');
  assert.equal(active.archive, '思路沉淀');
  assert.equal(active.startedAt, Date.parse('2026-12-17T16:48:34.488Z'));
  const done = snapshot.items.find((entry) => entry.id === '1');
  assert.equal(done.completedAt, Date.parse('2026-12-17T16:43:20.750Z'));
  const killed = snapshot.items.find((entry) => entry.id === '5');
  assert.equal(killed.killedAt, Date.parse('2026-12-16T17:17:39.152Z'));
  assert.equal(snapshot.items.length, 9);

  // 同样内容再导一次：按 id 合并，只更新不新增
  const again = await request(app.base, '/api/import', { method: 'POST', body: { items: legacyItems } });
  assert.equal(again.status, 200);
  assert.deepEqual(again.body.result, { added: 0, updated: 4 });
  assert.equal(again.body.snapshot.items.length, 9);
});

test('JSON import accepts a backup larger than the single-item request limit', async (t) => {
  const app = await boot();
  t.after(() => app.close());

  const items = Array.from({ length: 200 }, (_, index) => ({
    id: `bulk-${index}`,
    title: `批量导入 ${index}`,
    note: 'n'.repeat(300),
    type: '想法',
    priority: '中',
    status: '停放',
    archive: '不归档',
    createdAt: 1000 + index,
    updatedAt: 1000 + index,
    startedAt: null,
    completedAt: null,
    killedAt: null,
  }));
  const body = JSON.stringify({ items });
  assert.ok(Buffer.byteLength(body) > 64 * 1024);

  const imported = await request(app.base, '/api/import', { method: 'POST', body });
  assert.equal(imported.status, 200);
  assert.deepEqual(imported.body.result, { added: 200, updated: 0 });
  assert.equal(imported.body.snapshot.items.length, 205);
});
