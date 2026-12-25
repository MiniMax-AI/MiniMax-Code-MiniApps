// 端到端冒烟测试：用假的宿主 context 拉起 Node 服务，覆盖抓取→差异→快照→推送→MCP→CRUD，
// 并锁住审阅与复核中发现的问题：路径穿越、非 2xx 被当成变更、快照清理漏删元数据、dispose 挂住、
// 关闭后仍在途的抓取、畸形百分号编码。
// 运行：node --test tests/smoke.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { connect } from 'node:net';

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
  const dispose = async () => {
    await lifecycle.dispose();
    controller.abort();
    await rm(dataDir, { recursive: true, force: true });
  };
  try {
    await run({ dataDir, dispose, lifecycle });
  } finally {
    await dispose();
  }
}

const get = (path) => fetch(`${BASE}${path}`).then((r) => r.json());
const post = (path, body) => fetch(`${BASE}${path}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: body ? JSON.stringify(body) : undefined,
}).then((r) => r.json());
const postRaw = (path, body) => fetch(`${BASE}${path}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: body ? JSON.stringify(body) : undefined,
});
const rpc = (payload) => fetch(`${BASE}/mcp/web-watch`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: JSON.stringify(payload),
}).then((r) => r.json());

// fetch 会在发出前把 %2e%2e 规范化掉，穿越必须用裸请求原样发出。
function rawRequest(path) {
  return new Promise((resolve, reject) => {
    const socket = connect(PORT, '127.0.0.1', () => {
      socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`);
    });
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => { data += chunk; });
    socket.on('end', () => resolve(data));
    socket.on('error', reject);
  });
}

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

    const bad = await postRaw('/api/targets', { name: 'x', category: 'nope', url: 'https://example.com' });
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

// ---- 审阅中发现的四个问题，各有一条回归测试 ----

test('快照接口拒绝路径穿越', async () => {
  await withService(async () => {
    // 让 dataDir 下真的存在 settings.json，穿越若成立就会读到它
    await postRaw('/api/settings', { webhookUrl: 'https://example.com/hook' });

    // %2e%2e 会被 URL 规范化成别的路由，原始路径里的点段必须先被拒绝。
    for (const raw of [
      '/api/snapshots/%2e%2e/settings',
      '/api/snapshots/..%2f..%2fsettings/x',
      '/api/snapshots/seed-price/%2e%2e%2f%2e%2e%2fsettings',
    ]) {
      const response = await rawRequest(raw);
      assert.match(response, /^HTTP\/1\.1 404 /, `${raw} 必须被拒绝`);
      assert.doesNotMatch(response, /webhook/i, '不能泄露 settings.json 的内容');
    }

    // 正常读取快照仍然可用
    await post('/api/targets/seed-price/check');
    await post('/api/fixtures/price/advance');
    await post('/api/targets/seed-price/check');
    const state = await get('/api/state?category=price');
    const change = state.changes.find((c) => c.targetId === 'seed-price');
    assert.ok(change, '先产生一条变更');
    const ok = await fetch(`${BASE}/api/snapshots/seed-price/${change.newSnapshotId}`);
    assert.equal(ok.status, 200);
    const payload = await ok.json();
    assert.ok(payload.snapshot.text.length > 0);
  });
});

test('MCP 工具拒绝路径穿越', async () => {
  await withService(async () => {
    const result = await rpc({
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'get_snapshot_text', arguments: { targetId: '../..', snapshotId: 'settings' } },
    });
    assert.equal(result.result.isError, true);
    assert.doesNotMatch(result.result.content[0].text, /webhook/i);
  });
});

test('非 2xx 响应不会记成变更', async () => {
  let mode = 'error';
  const upstream = createServer((request, response) => {
    if (mode === 'error') {
      response.writeHead(502, { 'content-type': 'text/html; charset=utf-8' });
      response.end('<html><body><h1>502 Bad Gateway</h1></body></html>');
      return;
    }
    const price = mode === 'ok' ? '199' : '299';
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<html><body><h1>价格</h1><p>¥${price}.00</p></body></html>`);
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const port = upstream.address().port;

  await withService(async () => {
    const created = await post('/api/targets', {
      name: '故障站点', category: 'price', url: `http://127.0.0.1:${port}/price`,
    });
    const id = created.target.id;

    // 502：记为错误状态，不记变更，也不把错误页当成新快照
    const failed = await post(`/api/targets/${id}/check`);
    assert.equal(failed.result.changed, false);
    let state = await get('/api/state?category=price');
    let target = state.targets.find((t) => t.id === id);
    assert.equal(target.lastStatus, 'http_error');
    assert.match(target.lastError, /502/);
    assert.equal(state.changes.filter((c) => c.targetId === id).length, 0);

    // 站点恢复：建立基线，而不是"从错误页到正常页"的假变更
    mode = 'ok';
    const recovered = await post(`/api/targets/${id}/check`);
    assert.equal(recovered.result.changed, false);
    state = await get('/api/state?category=price');
    target = state.targets.find((t) => t.id === id);
    assert.equal(target.lastStatus, 'ok');
    assert.equal(state.changes.filter((c) => c.targetId === id).length, 0);

    // 内容真的变了才记变更
    mode = 'changed';
    const changed = await post(`/api/targets/${id}/check`);
    assert.equal(changed.result.changed, true);
    state = await get('/api/state?category=price');
    assert.equal(state.changes.filter((c) => c.targetId === id).length, 1);
  });

  await new Promise((resolve) => upstream.close(resolve));
});

test('快照清理会一并删除元数据文件', async () => {
  await withService(async ({ dataDir }) => {
    await post('/api/targets/seed-price/check');
    for (let i = 0; i < 45; i += 1) {
      await post('/api/fixtures/price/advance');
      await post('/api/targets/seed-price/check');
    }
    const files = await readdir(join(dataDir, 'snapshots', 'seed-price'));
    const metas = files.filter((f) => f.endsWith('.json'));
    const texts = files.filter((f) => f.endsWith('.txt'));
    const htmls = files.filter((f) => f.endsWith('.html'));
    assert.ok(metas.length > 0);
    assert.equal(metas.length, texts.length, '.json 与 .txt 数量应当一致');
    assert.equal(metas.length, htmls.length, '.json 与 .html 数量应当一致');
    assert.ok(metas.length <= 40, `只保留最近 40 份，实际 ${metas.length}`);
  });
});

test('dispose 会断开 SSE 连接并及时返回', async () => {
  await withService(async ({ dispose }) => {
    const response = await fetch(`${BASE}/api/events`);
    const reader = response.body.getReader();
    await reader.read();
    const started = Date.now();
    await dispose();
    assert.ok(Date.now() - started < 3000, 'dispose 必须在 3 秒内返回');
    await reader.cancel().catch(() => {});
  });
});

test('只接受 http(s) 与 fixture 协议', async () => {
  await withService(async () => {
    const fileTarget = await postRaw('/api/targets', {
      name: '本地文件', category: 'price', url: 'file:///etc/passwd',
    });
    assert.equal(fileTarget.status, 400);

    const fileHook = await postRaw('/api/settings', { webhookUrl: 'file:///tmp/x' });
    assert.equal(fileHook.status, 400);

    const okHook = await postRaw('/api/settings', { webhookUrl: 'https://example.com/hook' });
    assert.equal(okHook.status, 200);

    const okTarget = await postRaw('/api/targets', {
      name: '正常目标', category: 'price', url: 'https://example.com/price',
    });
    assert.equal(okTarget.status, 201);
  });
});

// ---- 复核中发现的问题：畸形编码、版本漂移、关闭后仍在途的抓取 ----

test('畸形百分号编码返回 404 而不是 500', async () => {
  await withService(async () => {
    for (const raw of [
      '/api/snapshots/%c0%ae%c0%ae/settings',
      '/api/snapshots/%zz/x',
      '/api/%e0%80',
    ]) {
      const response = await rawRequest(raw);
      assert.match(response, /^HTTP\/1\.1 (400|404) /, `${raw} 不应触发 500`);
    }
  });
});

test('MCP initialize 的版本与插件清单一致', async () => {
  await withService(async () => {
    const init = await rpc({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    });
    const meta = JSON.parse(await readFile(join(process.cwd(), '.minimax-plugin', 'plugin.json'), 'utf8'));
    assert.equal(init.result.serverInfo.version, meta.version);
  });
});

test('关闭时会取消在途抓取，不再写入变更也不推送', async () => {
  const hookBodies = [];
  let hits = 0;
  const upstream = createServer((request, response) => {
    if (request.url.startsWith('/hook')) {
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => {
        hookBodies.push(body);
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{}');
      });
      return;
    }
    hits += 1;
    const price = hits === 1 ? '199' : '299';
    setTimeout(() => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(`<html><body><h1>价格</h1><p>¥${price}.00</p></body></html>`);
    }, 1200);
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const port = upstream.address().port;

  await withService(async ({ dataDir, lifecycle }) => {
    await post('/api/settings', { webhookUrl: `http://127.0.0.1:${port}/hook` });
    const created = await post('/api/targets', {
      name: '慢速站点', category: 'price', url: `http://127.0.0.1:${port}/price`,
    });
    const id = created.target.id;
    // 第一次检查建立基线
    await post(`/api/targets/${id}/check`);

    // 第二次检查内容会变，但请求还在路上时就把服务关掉
    const pending = postRaw(`/api/targets/${id}/check`).catch(() => null);
    await new Promise((resolve) => setTimeout(resolve, 150));
    await lifecycle.dispose();
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 2200));

    assert.equal(
      hookBodies.filter((body) => body.includes('慢速站点')).length,
      0,
      '关闭后不应再推送该目标的变更',
    );
    const changes = await readFile(join(dataDir, 'changes.json'), 'utf8')
      .then((text) => JSON.parse(text))
      .catch(() => ({ changes: [] }));
    assert.equal(
      (changes.changes ?? []).filter((c) => c.targetId === id).length,
      0,
      '关闭后不应再写入变更记录',
    );
  });

  await new Promise((resolve) => upstream.close(resolve));
});
