// 公开 API 会话源：公开 API 当主路径，宿主内部表只做兜底。
//
// 这组用例守的是维护者那条硬要求：「不要让插件读宿主内部数据库，
// 依赖它们的 PR 不会被合并。」所以这里钉三件事：
//   1. 对话名册只来自 session.list，一行内部数据都不读；
//   2. 公开 API 拿不到时退回内部表，但要标出这条来自内部结构；
//   3. 每一块数据来自哪里，页面和接口都要看得见。

import test from 'node:test';
import assert from 'node:assert/strict';

import { createPublicSessions, mapRosterRow, provenanceTable, SOURCE_INTERNAL, SOURCE_PUBLIC } from '../miniapp/node/public-sessions.mjs';
import { boot, get } from './helpers.mjs';
import { makeBunnyHome } from './fixture.mjs';

/** 一个假宿主会话 API：名册 + 单个会话详情。 */
function fakeSession(options = {}) {
  const calls = { list: 0, get: [] };
  const roster = options.roster || [
    {
      sessionId: 'mvs_public_1',
      title: '公开 API 给的对话',
      agent: 'mavis',
      status: 'running',
      workspaceDir: 'D:/公开目录',
      isDefaultWorkspace: false,
      createdAtMs: 1000,
      updatedAtMs: 2000,
    },
  ];
  return {
    calls,
    async list() {
      calls.list += 1;
      if (options.failFirst && calls.list === 1) throw new Error('Mini App Agent is unavailable');
      if (options.listError) throw options.listError;
      return { sessions: roster };
    },
    async get(sessionId) {
      calls.get.push(sessionId);
      if (options.getError) throw options.getError;
      const hit = roster.find((row) => row.sessionId === sessionId);
      if (!hit) throw new Error('session_not_found');
      return { ...hit, model: { providerId: 'p', modelId: 'm' }, lastAssistantText: '这是公开 API 给的最新回复' };
    },
    async observe() { return undefined; },
  };
}

test('公开 API 的会话行：只填它真给的字段，其余留空不猜', () => {
  const row = mapRosterRow({
    sessionId: 'mvs_x',
    title: '一个对话',
    agent: 'mavis',
    status: 'idle',
    workspaceDir: 'D:/work',
    isDefaultWorkspace: false,
    createdAtMs: 10,
    updatedAtMs: 20,
  });
  assert.equal(row.session_id, 'mvs_x');
  assert.equal(row.title, '一个对话');
  assert.equal(row.agent_name, 'mavis');
  assert.equal(row.status, 'idle');
  assert.equal(row.workspace_dir, 'D:/work');
  assert.equal(row.data_source, SOURCE_PUBLIC);
  // 公开 API 不说的内部字段：一个都不填。
  assert.equal(row.session_type, null);
  assert.equal(row.purpose, null);
  assert.equal(row.error_message, null);
});

test('公开 API 的会话行：形状不对的直接丢掉，不能拿半个对象去调宿主', () => {
  assert.equal(mapRosterRow(null), null);
  assert.equal(mapRosterRow({}), null);
  assert.equal(mapRosterRow({ title: '没有 id' }), null);
});

test('公开会话源：宿主刚起来报不可用时重试，重试成了就拿到名册', async () => {
  const session = fakeSession({ failFirst: true });
  const source = createPublicSessions({ session });
  const result = await source.refresh();
  assert.equal(result.ok, true, '重试后应该拿到：' + result.error);
  assert.equal(result.count, 1);
  assert.equal(session.calls.list, 2, '应该重试过一次');
  assert.equal(source.row('mvs_public_1').title, '公开 API 给的对话');
});

test('公开会话源：宿主没有 session.list 就如实说没有，不假装成功', async () => {
  const source = createPublicSessions({ session: null });
  const result = await source.refresh();
  assert.equal(result.ok, false);
  assert.equal(result.count, 0);
  assert.ok(result.error.includes('session.list'));
  assert.deepEqual(source.list(), []);
});

test('对话名册接口：只来自 session.list，一行内部数据都不读', async () => {
  const fixture = makeBunnyHome();
  const home = fixture.home;
  const session = fakeSession();
  const panel = await boot({ home, session });
  try {
    const res = await get(panel.port, '/api/conversations');
    assert.equal(res.status, 200);
    assert.equal(res.body.source, SOURCE_PUBLIC);
    assert.equal(res.body.api, 'session.list()');
    assert.equal(res.body.items.length, 1);
    assert.equal(res.body.items[0].session_id, 'mvs_public_1');
    assert.equal(res.body.items[0].data_source, SOURCE_PUBLIC);
    // 宿主内部表里有 9 个会话，但这个接口一个都不该给出来 —— 它只读公开 API。
    const internal = await get(panel.port, '/api/tasks?state=active&limit=80');
    assert.ok(internal.body.items.length > 0, '内部表那边确实有任务');
    assert.ok(!res.body.items.some((item) => item.session_id === 'mvs_done'), '内部会话不该混进公开名册');
  } finally {
    await panel.handle.dispose();
  }
});

test('对话名册接口：宿主没有会话能力时给空列表和原因，不报 500', async () => {
  const fixture = makeBunnyHome();
  const home = fixture.home;
  const panel = await boot({ home });
  try {
    const res = await get(panel.port, '/api/conversations');
    assert.equal(res.status, 200, '宿主没这个能力不是面板的错');
    assert.deepEqual(res.body.items, []);
    assert.ok(res.body.error, '要说清楚为什么是空的');
  } finally {
    await panel.handle.dispose();
  }
});

test('设置页拿得到「每块数据来自哪」这张清单', async () => {
  const fixture = makeBunnyHome();
  const home = fixture.home;
  const panel = await boot({ home });
  try {
    const res = await get(panel.port, '/api/runtime');
    assert.equal(res.status, 200);
    const rows = res.body.data_sources;
    assert.ok(Array.isArray(rows) && rows.length, '清单不能缺');
    const publicKeys = rows.filter((row) => row.source === SOURCE_PUBLIC).map((row) => row.key);
    const internalKeys = rows.filter((row) => row.source === SOURCE_INTERNAL).map((row) => row.key);
    assert.ok(publicKeys.includes('sessions'), '会话名册必须是公开 API');
    assert.ok(publicKeys.includes('latest_reply'), '最新回复必须是公开 API');
    assert.ok(internalKeys.includes('messages'), '消息历史只能标内部结构');
    assert.ok(internalKeys.includes('assets'), '交付物只能标内部结构');
    assert.ok(internalKeys.includes('tasks'), '任务只能标内部结构');
  } finally {
    await panel.handle.dispose();
  }
});

test('任务详情：最新回复优先走公开 API', async () => {
  const fixture = makeBunnyHome();
  const home = fixture.home;
  const session = fakeSession({
    roster: [{ sessionId: 'mvs_done', title: '造火箭', agent: 'bunny', status: 'idle', updatedAtMs: 999 }],
  });
  const panel = await boot({ home, session });
  try {
    const res = await get(panel.port, '/api/tasks/tsk_mvs_done');
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.latest_reply.source, SOURCE_PUBLIC);
    assert.equal(res.body.latest_reply.text, '这是公开 API 给的最新回复');
    // 会话信息也优先用公开 API 的。
    assert.equal(res.body.session.data_source, SOURCE_PUBLIC);
    assert.equal(res.body.session.agent_name, 'bunny');
  } finally {
    await panel.handle.dispose();
  }
});

test('任务详情：公开 API 拿不到就退回内部消息表，但要标出来是内部结构', async () => {
  const fixture = makeBunnyHome();
  const home = fixture.home;
  const session = fakeSession({ roster: [] });
  const panel = await boot({ home, session });
  try {
    const res = await get(panel.port, '/api/tasks/tsk_mvs_done');
    assert.equal(res.status, 200, res.text);
    assert.ok(res.body.latest_reply, '内部表里确实有回复，不该是空的');
    assert.equal(res.body.latest_reply.source, SOURCE_INTERNAL);
    // 会话信息：公开名册里没有这条，退回内部表，标成内部结构。
    assert.equal(res.body.session.data_source, SOURCE_INTERNAL);
  } finally {
    await panel.handle.dispose();
  }
});

test('来源清单本身：公开的那几项必须真的写明用的是哪个 API', () => {
  const rows = provenanceTable();
  const byKey = new Map(rows.map((row) => [row.key, row]));
  assert.equal(byKey.get('sessions').api, 'session.list()');
  assert.equal(byKey.get('latest_reply').api, 'session.get(id)');
  assert.equal(byKey.get('live').api, 'session.observe()');
  for (const row of rows) {
    if (row.source === SOURCE_INTERNAL) {
      assert.equal(row.api, null, '内部结构那一项不该编一个 API 出来：' + row.key);
    }
  }
});
