// 端到端冒烟测试：用假的宿主 context 拉起 Node 服务，覆盖抓取→差异→快照→推送→MCP→CRUD。
// 运行：node --test tests/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { start } from '../miniapp/node/server.mjs';

const PORT = 38971;
const BASE = `http://127.0.0.1:${PORT}`;

async function withService(run) {
  const dataDir = await mkdtemp(join(tmpdir(), 'web-watch-test-'));
  const controller = new AbortController();
  const context = {
    pluginId: 'web-watch',
    pluginRoot: process.cwd(),
    dataDir,
    listen: { host: '127.0.0.1', port: PORT },
    signal: controller.signal,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    agent: {
      async run() {
        return { sessionId: 'test', status: 'finished', text: '测试摘要' };
      },
    },
  };
  const lifecycle = await start(context);
  try {
    await run({ dataDir });
  } finally {
    await lifecycle.dispose();
    controller.abort();
    await rm(dataDir, { recursive: true, force: true });
  }
}

const get = (path) => fetch(`${BASE}${path}`).then((r) => r.json());
const post = (path, body) => fetch(`${BASE}${path}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: body ? JSON.stringify(body) : undefined,
}).then((r) => r.json());
const rpc = (payload) => fetch(`${BASE}/mcp/web-watch`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: JSON.stringify(payload),
}).then((r) => r.json());

test('页面与默认目标', async () => {
  await withService(async () => {
    const page = await fetch(`${BASE}/watch`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /网页变更监控台/);

    const state = await get('/api/state?category=all');
    assert.ok(state.targets.length >= 5);
    assert.deepEqual(
      state.categories.map((c) => c.key),
      ['price', 'stock', 'notice', 'competitor', 'jobs'],
    );
  });
});

test('检查、差异与快照', async () => {
  await withService(async ({ dataDir }) => {
    await post('/api/targets/seed-price/check');
    const baseline = await get('/api/state?category=price');
    assert.equal(baseline.changes.length, 0, '首次检查只建立基线');

    await post('/api/fixtures/price/advance');
    const checked = await post('/api/targets/seed-price/check');
    assert.equal(checked.result.changed, true);

    const state = await get('/api/state?category=price');
    const change = state.changes.find((c) => c.targetId === 'seed-price');
    assert.ok(change, '记录了一条变更');
    assert.ok(change.added > 0 || change.removed > 0);

    const detail = await get(`/api/changes/${change.id}`);
    assert.ok(detail.before.text.length > 0);
    assert.ok(detail.after.text.length > 0);
    assert.notEqual(detail.before.text, detail.after.text);
    assert.ok(detail.diff.some((op) => op.type === 'add' || op.type === 'del'));

    const files = await readdir(join(dataDir, 'snapshots', 'seed-price'));
    assert.ok(files.some((f) => f.endsWith('.html')));
    assert.ok(files.some((f) => f.endsWith('.txt')));
  });
});

test('SSE 推送变更事件', async () => {
  await withService(async () => {
    const response = await fetch(`${BASE}/api/events`);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    await post('/api/targets/seed-stock/check');
    await post('/api/fixtures/stock/advance');
    await post('/api/targets/seed-stock/check');

    while (!buffer.includes('event: change')) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
    }
    await reader.cancel().catch(() => {});
    assert.match(buffer, /event: change/);
  });
});

test('托管 MCP 工具', async () => {
  await withService(async () => {
    const init = await rpc({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    });
    assert.equal(init.result.protocolVersion, '2025-06-18');

    const listed = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert.deepEqual(
      listed.result.tools.map((t) => t.name).sort(),
      ['get_change_detail', 'get_snapshot_text', 'list_changes', 'list_targets', 'summarize_changes'],
    );

    const targets = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_targets', arguments: {} } });
    const payload = JSON.parse(targets.result.content[0].text);
    assert.ok(payload.targets.length >= 5);

    const changes = await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'list_changes', arguments: { hours: 24 } } });
    assert.doesNotThrow(() => JSON.parse(changes.result.content[0].text));

    const summary = await rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'summarize_changes', arguments: { hours: 24 } } });
    assert.ok(summary.result.content[0].text.length > 0);

    const missing = await rpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'get_change_detail', arguments: { changeId: 'nope' } } });
    assert.equal(missing.result.isError, true);
  });
});

test('目标增删改查与入参校验', async () => {
  await withService(async () => {
    const created = await post('/api/targets', {
      name: '测试目标', category: 'notice', url: 'https://example.com/news', intervalSec: 120,
    });
    assert.ok(created.target.id);

    const patched = await fetch(`${BASE}/api/targets/${created.target.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false, intervalSec: 300 }),
    }).then((r) => r.json());
    assert.equal(patched.target.enabled, false);
    assert.equal(patched.target.intervalSec, 300);

    const removed = await fetch(`${BASE}/api/targets/${created.target.id}`, { method: 'DELETE' }).then((r) => r.json());
    assert.equal(removed.removed, true);

    const bad = await fetch(`${BASE}/api/targets`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'x', category: 'nope', url: 'https://example.com' }),
    });
    assert.equal(bad.status, 400);
  });
});

test('摘要接口', async () => {
  await withService(async () => {
    await post('/api/targets/seed-price/check');
    await post('/api/fixtures/price/advance');
    await post('/api/targets/seed-price/check');
    const summary = await post('/api/summary', { hours: 24 });
    assert.ok(summary.count > 0);
    assert.equal(summary.source, 'agent');
    assert.ok(summary.text.length > 0);
  });
});
