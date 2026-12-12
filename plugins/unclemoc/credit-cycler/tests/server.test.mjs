import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { start } from '../miniapp/node/server.mjs';
import { LEDGER_CARD_UPSTREAM, fakeCardClient, makeConfig, makeWorkspace, quotaPayload } from './helpers.mjs';

/** 用例失败时也要把起过的服务收掉，否则监听中的端口会让整个测试文件挂住。 */
const opened = [];
after(async () => {
  for (const app of opened.splice(0)) {
    try {
      await app.close();
    } catch {
      /* 已经关过了 */
    }
  }
});

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function boot({ workspace = {}, deps = {} } = {}) {
  // 入口用的是真实时钟（start 不注入 clock），所以工作区也用真实时间
  const ws = makeWorkspace({ nowMs: Date.now(), ...workspace });
  const port = await freePort();
  const logs = [];
  const context = {
    pluginId: 'credit-cycler',
    listen: { host: '127.0.0.1', port },
    logger: {
      debug() {},
      info(message) {
        logs.push(['info', message]);
      },
      warn(message) {
        logs.push(['warn', message]);
      },
      error(message) {
        logs.push(['error', message]);
      },
    },
    signal: new AbortController().signal,
    agent: { run: async () => ({ status: 'finished', text: 'DELIVERED' }) },
    session: { list: async () => ({ sessions: [] }) },
  };
  const handle = await start(context, {
    files: ws.files,
    quotaReader: ws.quotaReader,
    runner: ws.runner,
    dispatcher: ws.dispatcher,
    sessions: ws.sessions,
    probe: false,
    ...deps,
  });
  const base = 'http://127.0.0.1:' + port;
  const call = async (path, init = {}) => {
    const response = await fetch(base + path, init);
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: response.status, json, text, headers: response.headers };
  };
  const post = (path, body) =>
    call(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
  const app = {
    ws,
    port,
    logs,
    handle,
    call,
    post,
    close: async () => {
      await handle.dispose();
      ws.cleanup();
    },
  };
  opened.push(app);
  return app;
}

test('静态文件：页面、脚本、样式与 favicon', async () => {
  const app = await boot();
  const page = await app.call('/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/u);
  assert.match(page.text, /夜蹬之王/u);

  assert.match((await app.call('/app.js')).headers.get('content-type'), /javascript/u);
  assert.match((await app.call('/style.css')).headers.get('content-type'), /text\/css/u);

  const head = await app.call('/', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.text, '');

  assert.equal((await app.call('/favicon.ico')).status, 204);
  await app.close();
});

test('surface 前缀下的页面与接口都能用', async () => {
  const app = await boot();
  assert.equal((await app.call('/credit-cycler')).status, 200);
  const state = await app.call('/credit-cycler/api/state');
  assert.equal(state.status, 200);
  assert.equal(state.json.ok, true);
  await app.close();
});

test('未知路由与未知接口都是 404', async () => {
  const app = await boot();
  const route = await app.call('/nope');
  assert.equal(route.status, 404);
  assert.equal(route.json.code, 'NOT_FOUND');
  const api = await app.call('/api/nope');
  assert.equal(api.status, 404);
  await app.close();
});

test('读接口：state / journal / ledger / sessions', async () => {
  const app = await boot({ workspace: { quota: quotaPayload({ weekly: 90 }) } });
  const state = await app.call('/api/state');
  assert.equal(state.json.data.config.dryRun, true);
  assert.equal(state.json.data.dataDir, app.ws.files.dir);

  const journal = await app.call('/api/journal?limit=5');
  assert.equal(journal.status, 200);
  assert.ok(Array.isArray(journal.json.data));

  const ledger = await app.call('/api/ledger');
  assert.equal(ledger.json.data.missing, false);
  assert.equal(ledger.json.data.ledger.cards.length, 1);

  const sessions = await app.call('/api/sessions');
  assert.equal(sessions.status, 200);
  assert.equal(sessions.json.data.sessions[0].sessionId, 'mvs_1');
  await app.close();
});

test('读会话被关掉时给可操作的 403，而不是 500', async () => {
  const denied = await boot({
    deps: {
      sessions: async () => {
        const error = new Error('permission_denied');
        error.code = 'PERMISSION_DENIED';
        throw error;
      },
    },
  });
  const response = await denied.call('/api/sessions');
  assert.equal(response.status, 403);
  assert.equal(response.json.code, 'PERMISSION_DENIED');
  assert.match(response.json.error, /权限/u);
  await denied.close();

  const undeclared = await boot({
    deps: {
      sessions: async () => {
        const error = new Error('not_permitted');
        error.code = 'NOT_PERMITTED';
        throw error;
      },
    },
  });
  const second = await undeclared.call('/api/sessions');
  assert.equal(second.status, 403);
  assert.equal(second.json.code, 'NOT_PERMITTED');
  await undeclared.close();
});

test('配置接口：白名单、非法值、空请求都判对', async () => {
  const app = await boot();
  const ok = await app.post('/api/config', { config: { dryRun: false } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.data.config.dryRun, false);

  // 自动核销只能由人在面板上授权，接口与 MCP 都开不了
  const auto = await app.post('/api/config', { config: { resetMode: 'auto' } });
  assert.equal(auto.status, 403);
  assert.equal(auto.json.code, 'AUTO_SPEND_PANEL_ONLY');

  const rejected = await app.post('/api/config', { config: { executor: { resetCommand: ['node'] } } });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.json.code, 'CONFIG_KEY_REJECTED');

  const invalid = await app.post('/api/config', { config: { pollSeconds: 1 } });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.code, 'CONFIG_INVALID');

  const empty = await app.post('/api/config', { config: {} });
  assert.equal(empty.status, 400);
  assert.equal(empty.json.code, 'BAD_REQUEST');

  const badJson = await app.post('/api/config', '{oops');
  assert.equal(badJson.status, 400);
  assert.equal(badJson.json.code, 'BAD_REQUEST');

  const notObject = await app.post('/api/config', '[1,2]');
  assert.equal(notObject.status, 400);
  await app.close();
});

test('任务接口：入队、续跑、取消、移除', async () => {
  const app = await boot({ workspace: { config: makeConfig({ dryRun: false }), quota: quotaPayload({ weekly: 90 }) } });

  const missing = await app.post('/api/tasks', { kind: 'session', title: 'x' });
  assert.equal(missing.status, 400);

  const created = await app.post('/api/tasks', { kind: 'session', sessionId: 'mvs_1', title: 'A' });
  assert.equal(created.status, 200);
  const taskId = created.json.data.tasks[0].taskId;

  const run = await app.post('/api/tasks/' + taskId + '/run');
  assert.equal(run.status, 200);
  assert.equal(run.json.data.result.ok, true);
  assert.equal(run.json.data.state.tasks[0].status, 'resumed');

  const cancelResumed = await app.post('/api/tasks/' + taskId + '/cancel');
  assert.equal(cancelResumed.status, 409);
  assert.equal(cancelResumed.json.code, 'BAD_STATE');

  const second = await app.post('/api/tasks', { kind: 'command', title: 'B' });
  const secondId = second.json.data.tasks[1].taskId;
  assert.equal((await app.post('/api/tasks/' + secondId + '/cancel')).json.data.tasks[1].status, 'cancelled');

  const removed = await app.call('/api/tasks/' + secondId, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal(removed.json.data.tasks.length, 1);

  const gone = await app.call('/api/tasks/nope', { method: 'DELETE' });
  assert.equal(gone.status, 404);
  await app.close();
});

test('任务接口：改已入队任务的续跑指令', async () => {
  const app = await boot({ workspace: { config: makeConfig({ dryRun: false }), quota: quotaPayload({ weekly: 90 }) } });

  const created = await app.post('/api/tasks', { kind: 'session', sessionId: 'mvs_1', title: 'A', prompt: '旧指令' });
  const taskId = created.json.data.tasks[0].taskId;

  const edited = await app.post('/api/tasks/' + taskId + '/edit', { prompt: '新指令' });
  assert.equal(edited.status, 200);
  assert.equal(edited.json.ok, true);
  assert.equal(edited.json.data.tasks[0].prompt, '新指令');

  const empty = await app.post('/api/tasks/' + taskId + '/edit', { prompt: '  ' });
  assert.equal(empty.status, 400);
  assert.equal(empty.json.code, 'BAD_REQUEST');

  const tooLong = await app.post('/api/tasks/' + taskId + '/edit', { prompt: 'x'.repeat(2001) });
  assert.equal(tooLong.status, 400);

  const gone = await app.post('/api/tasks/nope/edit', { prompt: '新指令' });
  assert.equal(gone.status, 404);

  const command = await app.post('/api/tasks', { kind: 'command', title: 'B' });
  const commandId = command.json.data.tasks[1].taskId;
  const rejected = await app.post('/api/tasks/' + commandId + '/edit', { prompt: '新指令' });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.json.code, 'BAD_REQUEST');

  await app.post('/api/tasks/' + taskId + '/cancel');
  const wrongState = await app.post('/api/tasks/' + taskId + '/edit', { prompt: '再改一次' });
  assert.equal(wrongState.status, 409);
  assert.equal(wrongState.json.code, 'BAD_STATE');
  await app.close();
});

test('sweep 与待确认刷卡接口', async () => {
  // 面板入口用的是真实时间，上游卡的有效期也得跟着走
  const cardClient = fakeCardClient({
    cards: [{ ...LEDGER_CARD_UPSTREAM, expireTimeMs: Date.now() + 7 * 24 * 3600 * 1000 }],
  });
  const app = await boot({
    workspace: { config: makeConfig({ dryRun: false, resetMode: 'manual', cardApiEnabled: true }) },
    deps: { cardClient },
  });
  const sweep = await app.post('/api/sweep');
  assert.equal(sweep.status, 200);
  assert.equal(sweep.json.data.report.reset.awaitingApproval, true);
  assert.equal(sweep.json.data.state.pendingReset.cardId, 'card_a');

  const approved = await app.post('/api/reset/approve');
  assert.equal(approved.status, 200);
  assert.equal(approved.json.data.result.ok, true);
  assert.equal(approved.json.data.state.pendingReset, null);
  assert.equal(cardClient.calls.use.length, 1);
  assert.equal(app.ws.calls.length, 0, '核销只走官方通道，不调执行器命令');

  const again = await app.post('/api/reset/approve');
  assert.equal(again.status, 404);

  const dismissed = await app.post('/api/reset/dismiss');
  assert.equal(dismissed.status, 200);
  await app.close();
});

test('自动核销授权接口：arm 打开、disarm 关掉', async () => {
  const app = await boot();
  const before = await app.call('/api/state');
  assert.equal(before.json.data.autoSpend.authorized, false);
  assert.equal(before.json.data.config.resetMode, 'manual');

  // 空体的 POST 不该能打开不可撤销的自动核销
  const empty = await app.post('/api/auto/arm');
  assert.equal(empty.status, 400);
  assert.match(empty.json.error, /JSON 对象体/u);
  assert.equal((await app.call('/api/state')).json.data.autoSpend.authorized, false, '空体没开成');

  const armed = await app.post('/api/auto/arm', { hours: 3 });
  assert.equal(armed.status, 200);
  assert.equal(armed.json.data.autoSpend.authorized, true);
  assert.equal(armed.json.data.autoSpend.mode, 'auto');
  assert.equal(armed.json.data.autoSpend.grantHours, 3);
  assert.ok(armed.json.data.autoSpend.authorizedAtMs > 0);
  assert.equal(armed.json.data.config.resetMode, 'auto');
  assert.equal(armed.json.data.config.cardApiEnabled, true);
  assert.equal(armed.json.data.config.dryRun, false);
  assert.equal(armed.json.data.config.autoSpendGrantHours, 3);

  // 超过上限：夹到 24 小时
  const capped = await app.post('/api/auto/arm', { hours: 999 });
  assert.equal(capped.status, 200);
  assert.equal(capped.json.data.autoSpend.grantHours, 24);

  const disarmed = await app.post('/api/auto/disarm');
  assert.equal(disarmed.status, 200);
  assert.equal(disarmed.json.data.autoSpend.authorized, false);
  assert.equal(disarmed.json.data.autoSpend.authorizedAtMs, null);
  assert.equal(disarmed.json.data.config.resetMode, 'manual');
  await app.close();
});

test('不支持的方法与超大请求体', async () => {
  const app = await boot();
  const put = await app.call('/api/state', { method: 'PUT' });
  assert.equal(put.status, 400);

  const huge = await app.post('/api/config', JSON.stringify({ config: { resumePrompt: 'x'.repeat(1_100_000) } }));
  assert.equal(huge.status, 400);
  assert.match(huge.json.error, /1MB/u);
  await app.close();
});

test('托管 MCP 端点：initialize 与 tools/list', async () => {
  const app = await boot();
  const init = await app.post('/mcp/credit-cycler', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.equal(init.status, 200);
  assert.equal(init.json.result.serverInfo.name, 'credit-cycler');

  const list = await app.post('/mcp/credit-cycler', { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(list.json.result.tools.length, 14);

  const empty = await app.post('/mcp/credit-cycler', '');
  assert.equal(empty.status, 400);
  await app.close();
});

test('dispose 之后端口不再应答', async () => {
  const app = await boot();
  assert.equal((await app.call('/api/state')).status, 200);
  await app.handle.dispose();
  await assert.rejects(() => app.call('/api/state'));
  app.ws.cleanup();
});
