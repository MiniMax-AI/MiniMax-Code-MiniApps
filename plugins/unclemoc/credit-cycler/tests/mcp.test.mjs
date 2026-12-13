import test from 'node:test';
import assert from 'node:assert/strict';
import { PROTOCOL_VERSIONS, SERVER_NAME, SERVER_VERSION, createMcpHandler, toolDefs } from '../miniapp/node/mcp.mjs';
import { makeConfig, makeWorkspace, quotaPayload } from './helpers.mjs';

function fakeResponse() {
  const state = { status: 0, headers: null, body: '' };
  return {
    state,
    writeHead(status, headers) {
      state.status = status;
      state.headers = headers;
    },
    end(chunk) {
      state.body = chunk === undefined ? '' : String(chunk);
    },
  };
}

async function rpc(handler, message) {
  const response = fakeResponse();
  await handler({ method: 'POST' }, response, message);
  return {
    status: response.state.status,
    body: response.state.body === '' ? null : JSON.parse(response.state.body),
  };
}

const callTool = async (handler, name, args) => {
  const { body } = await rpc(handler, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  const result = body.result;
  const raw = result.content[0].text;
  let payload = null;
  try {
    payload = JSON.parse(raw);
  } catch {
    payload = null;
  }
  return { isError: result.isError === true, payload, raw };
};

function setup(workspace = {}) {
  const ws = makeWorkspace(workspace);
  return { ws, handler: createMcpHandler({ service: ws.service }) };
}

test('initialize：协议版本与服务器信息', async () => {
  const { ws, handler } = setup();
  const { body } = await rpc(handler, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' },
  });
  assert.equal(body.result.protocolVersion, '2025-06-18');
  assert.equal(body.result.serverInfo.name, SERVER_NAME);
  assert.equal(body.result.serverInfo.version, SERVER_VERSION);
  assert.equal(body.result.capabilities.tools.listChanged, false);

  const unknown = await rpc(handler, {
    jsonrpc: '2.0',
    id: 2,
    method: 'initialize',
    params: { protocolVersion: '1999-01-01' },
  });
  assert.equal(unknown.body.result.protocolVersion, PROTOCOL_VERSIONS[0]);
  ws.cleanup();
});

test('tools/list：14 个工具，没有刷卡确认入口，schema 齐全', () => {
  const tools = toolDefs();
  assert.equal(tools.length, 14);
  const names = tools.map((tool) => tool.name).sort();
  assert.deepEqual(names, [
    'cycler_cancel_task',
    'cycler_config_get',
    'cycler_config_set',
    'cycler_decide',
    'cycler_enqueue_task',
    'cycler_journal',
    'cycler_ledger_get',
    'cycler_ledger_set',
    'cycler_list_tasks',
    'cycler_pending_reset',
    'cycler_reset_cards',
    'cycler_run_task',
    'cycler_status',
    'cycler_sweep',
  ]);
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(typeof tool.description, 'string');
  }
  assert.equal(
    tools.some((tool) => /approve|confirm/i.test(tool.name)),
    false,
  );
  assert.equal(tools.find((tool) => tool.name === 'cycler_sweep').annotations.destructiveHint, true);
  assert.equal(tools.find((tool) => tool.name === 'cycler_status').annotations.readOnlyHint, true);
});

test('config_set 的 schema：能改授权时长，resetMode 只能改回 manual，开不了重置卡通道', () => {
  const tool = toolDefs().find((item) => item.name === 'cycler_config_set');
  const props = tool.inputSchema.properties;
  assert.equal(props.autoSpendGrantHours.type, 'integer');
  assert.equal(props.autoSpendGrantHours.minimum, 1);
  assert.equal(props.autoSpendGrantHours.maximum, 24);
  assert.deepEqual(props.resetMode.enum, ['manual'], 'auto 只能由人在面板上开');
  assert.equal('cardApiEnabled' in props, false, 'Agent 不该能打开重置卡通道');
  assert.equal('executor' in props, false, '执行器命令只能手改配置文件');
});

test('只读工具：status / decide / journal / pending_reset / config_get / ledger_get / list_tasks', async () => {
  const { ws, handler } = setup({ quota: quotaPayload({ weekly: 90 }) });
  const status = await callTool(handler, 'cycler_status', {});
  assert.equal(status.isError, false);
  assert.equal(typeof status.payload.tsMs, 'number');
  assert.equal(status.payload.config.dryRun, true);

  const decide = await callTool(handler, 'cycler_decide', {});
  assert.ok(decide.payload.evaluation);
  assert.ok(decide.payload.decision.reset);

  const journal = await callTool(handler, 'cycler_journal', { limit: 5 });
  assert.ok(Array.isArray(journal.payload));

  const pending = await callTool(handler, 'cycler_pending_reset', {});
  assert.equal(pending.payload.pendingReset, null);

  const config = await callTool(handler, 'cycler_config_get', {});
  assert.equal(config.payload.config.resetMode, 'manual');
  assert.ok(Array.isArray(config.payload.errors));

  const ledger = await callTool(handler, 'cycler_ledger_get', {});
  assert.equal(ledger.payload.missing, false);

  const tasks = await callTool(handler, 'cycler_list_tasks', {});
  assert.deepEqual(tasks.payload.tasks, []);
  ws.cleanup();
});

test('cycler_sweep：返回一轮报告；dryRun 时不投递', async () => {
  const { ws, handler } = setup({ config: makeConfig({ dryRun: true }), quota: quotaPayload({ weekly: 90 }) });
  await ws.service.addTask({ kind: 'session', sessionId: 'mvs_1', title: 'A' });
  const sweep = await callTool(handler, 'cycler_sweep', {});
  assert.equal(sweep.payload.resume.attempted, 0);
  assert.equal(ws.dispatched.length, 0);
  ws.cleanup();
});

test('cycler_config_set：白名单外与空参数都报错', async () => {
  const { ws, handler } = setup();
  const ok = await callTool(handler, 'cycler_config_set', { dryRun: false });
  assert.equal(ok.payload.config.dryRun, false);

  // 自动核销只能由人在面板上授权，Agent 开不了
  const auto = await callTool(handler, 'cycler_config_set', { resetMode: 'auto' });
  assert.equal(auto.isError, true);
  assert.match(auto.raw, /AUTO_SPEND_PANEL_ONLY/u);

  const rejected = await callTool(handler, 'cycler_config_set', { executor: { resetCommand: ['node'] } });
  assert.equal(rejected.isError, true);
  assert.match(rejected.raw, /CONFIG_KEY_REJECTED/u);

  const empty = await callTool(handler, 'cycler_config_set', {});
  assert.equal(empty.isError, true);
  assert.match(empty.raw, /没有提供任何配置项/u);
  ws.cleanup();
});

test('任务与账本写入工具', async () => {
  const { ws, handler } = setup({ config: makeConfig({ dryRun: false }), quota: quotaPayload({ weekly: 90 }) });
  const enqueued = await callTool(handler, 'cycler_enqueue_task', { kind: 'session', sessionId: 'mvs_1', title: 'A' });
  assert.equal(enqueued.payload.sessionId, 'mvs_1');

  const listed = await callTool(handler, 'cycler_list_tasks', {});
  assert.equal(listed.payload.tasks.length, 1);

  const cancelled = await callTool(handler, 'cycler_cancel_task', { taskId: enqueued.payload.taskId });
  assert.equal(cancelled.payload.status, 'cancelled');

  const missing = await callTool(handler, 'cycler_run_task', { taskId: 'nope' });
  assert.equal(missing.isError, true);
  assert.match(missing.raw, /NOT_FOUND/u);

  const ledger = await callTool(handler, 'cycler_ledger_set', {
    ledger: { cards: [{ cardId: 'c1', sourceType: 'RESET_CARD', outBizNo: 'BIZ' }], credits: [], quota: {} },
  });
  assert.equal('quota' in ledger.payload.ledger, false);
  ws.cleanup();
});

test('未知工具与非法请求', async () => {
  const { ws, handler } = setup();
  const unknown = await callTool(handler, 'cycler_nope', {});
  assert.equal(unknown.isError, true);
  assert.match(unknown.raw, /UNKNOWN_TOOL/u);

  const invalid = await rpc(handler, { id: 1, method: 'tools/list' });
  assert.equal(invalid.body.error.code, -32600);

  const noMethod = await rpc(handler, { jsonrpc: '2.0', id: 3, method: 'nope' });
  assert.equal(noMethod.body.error.code, -32601);

  const noName = await rpc(handler, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: {} });
  assert.equal(noName.body.error.code, -32602);

  const badArgs = await rpc(handler, {
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'cycler_status', arguments: [] },
  });
  assert.equal(badArgs.body.error.code, -32602);

  const ping = await rpc(handler, { jsonrpc: '2.0', id: 6, method: 'ping' });
  assert.deepEqual(ping.body.result, {});
  ws.cleanup();
});

test('通知不产生响应；批量请求返回数组；空请求 400', async () => {
  const { ws, handler } = setup();
  const notification = await rpc(handler, { jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.deepEqual(notification.body, []);

  const batch = await rpc(handler, [
    { jsonrpc: '2.0', id: 1, method: 'ping' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  ]);
  assert.equal(batch.body.length, 2);

  const empty = fakeResponse();
  await handler({ method: 'POST' }, empty, undefined);
  assert.equal(empty.state.status, 400);
  ws.cleanup();
});
