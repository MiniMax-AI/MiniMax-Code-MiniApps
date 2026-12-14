// 直接入驻：面板的 Node 运行时调插件自带 MCP 的 station_setup。
//
// 这是那次真踩到的坑的答案：面板开在独立窗口里，宿主没有对话目的地，
// 跑 Agent 又撞上模型限流 —— 而入驻这段代码本来就在插件自己手里，
// 那就别绕模型，直接调。这条线守的是：调对了要落绑定，调不到要如实说缺什么。

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { boot, get, post } from './helpers.mjs';

const workspace = await fsp.mkdtemp(path.join(os.tmpdir(), 'station-setup-ws-'));

/** 一个最小的宿主工具目录：一个记账通道的 station_setup。 */
function fakeTool(options = {}) {
  const calls = [];
  return {
    calls,
    async list() {
      if (options.listError) throw options.listError;
      return {
        tools: [
          { name: 'mcp__bunny-station__station_setup', kind: 'mcp', server: 'bunny-station', tool: 'station_setup', permission: 'ask' },
          { name: 'mcp__bunny-station__station_whoami', kind: 'mcp', server: 'bunny-station', tool: 'station_whoami', permission: 'allow' },
        ],
        partial: false,
      };
    },
    async call(name, args) {
      calls.push({ name, args });
      if (options.callError) throw options.callError;
      if (options.isError) return { kind: 'mcp', isError: true, content: [{ type: 'text', text: JSON.stringify({ error: '记录区建不起来' }) }] };
      return {
        kind: 'mcp',
        isError: false,
        content: [{ type: 'text', text: JSON.stringify({ ok: true, workspace: args.workspace, created: ['00_入口'] }) }],
      };
    },
  };
}

test('直接入驻：调的是插件自己的 station_setup，调用成功就落绑定', async () => {
  const tool = fakeTool();
  const panel = await boot({ tool });
  try {
    const res = await post(panel.port, '/api/station/setup', { workspace });
    assert.equal(res.status, 200, '调用成功应是 200：' + res.text);
    // ok 的含义是「绑定真的落定了」，不是「工具没报错」：假工具不写盘，就得报 false。
    assert.equal(res.body.ok, false, '工具没写绑定就不许报 ok');
    assert.equal(res.body.mode, 'tool');
    assert.equal(res.body.workspace, workspace);
    assert.equal(res.body.tool, 'mcp__bunny-station__station_setup');

    // 真的调了那一个工具，名字取自宿主的清单，参数是绝对路径。
    assert.equal(tool.calls.length, 1);
    assert.equal(tool.calls[0].name, 'mcp__bunny-station__station_setup');
    assert.equal(tool.calls[0].args.workspace, workspace);

    // 假工具不写盘，所以绑定的复核要如实说「还没绑上」。
    assert.equal(res.body.bound, false, '工具没写绑定，就不许报已入驻');
    assert.equal(res.body.station.bound, false);
  } finally {
    await panel.handle.dispose();
  }
});

test('直接入驻：工具真写了绑定，复核立刻读得到', async () => {
  const tool = fakeTool();
  const panel = await boot({ tool });
  try {
    // 让假工具像真工具一样落绑定：走的是面板同一个数据目录。
    tool.call = async (name, args) => {
      await fsp.writeFile(path.join(panel.dataDir, '绑定.json'), JSON.stringify({ v: 2, workspace: args.workspace, by: 'test' }), 'utf8');
      await fsp.mkdir(path.join(args.workspace, '.空间站', '10_事实'), { recursive: true });
      return { kind: 'mcp', isError: false, content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] };
    };
    const res = await post(panel.port, '/api/station/setup', { workspace });
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true, '绑定写进去了就该报 ok');
    assert.equal(res.body.bound, true);
    assert.equal(res.body.record_root_exists, true, '记录区建好了就该看见');

    const status = await get(panel.port, '/api/station');
    assert.equal(status.body.bound, true, '再查一次状态，绑定还在');
    assert.equal(status.body.onboarding.needed, false);
  } finally {
    await panel.handle.dispose();
  }
});

test('直接入驻：宿主没给工具接口，501 说清缺什么', async () => {
  const panel = await boot();
  try {
    const res = await post(panel.port, '/api/station/setup', { workspace });
    assert.equal(res.status, 501);
    assert.equal(res.body.error.code, 'HOST_TOOL_UNAVAILABLE');
    assert.ok(res.body.error.message.includes('工具'), '要说清是宿主没暴露工具接口');
  } finally {
    await panel.handle.dispose();
  }
});

test('直接入驻：工具清单里没有 station_setup，501 指到通道', async () => {
  const tool = {
    async list() { return { tools: [{ name: 'mcp__other__x', kind: 'mcp', server: 'other', tool: 'x' }], partial: false }; },
    async call() { throw new Error('不该被调到'); },
  };
  const panel = await boot({ tool });
  try {
    const res = await post(panel.port, '/api/station/setup', { workspace });
    assert.equal(res.status, 501);
    assert.equal(res.body.error.code, 'STATION_TOOL_MISSING');
    assert.ok(res.body.error.message.includes('记账通道'));
  } finally {
    await panel.handle.dispose();
  }
});

test('直接入驻：目录不存在就先拦住，不去调工具', async () => {
  const tool = fakeTool();
  const panel = await boot({ tool });
  try {
    const missing = path.join(os.tmpdir(), 'station-definitely-not-here-' + Date.now());
    const res = await post(panel.port, '/api/station/setup', { workspace: missing });
    assert.equal(res.status, 400);
    assert.ok(res.body.error.message.includes('还不存在'));
    assert.equal(tool.calls.length, 0, '目录都不在，不该去调工具');

    const relative = await post(panel.port, '/api/station/setup', { workspace: '相对的/目录' });
    assert.equal(relative.status, 400);
    assert.ok(relative.body.error.message.includes('绝对路径'));
  } finally {
    await panel.handle.dispose();
  }
});

test('直接入驻：工具自己报错就如实转达，不假装成功', async () => {
  const tool = fakeTool({ isError: true });
  const panel = await boot({ tool });
  try {
    const res = await post(panel.port, '/api/station/setup', { workspace });
    assert.equal(res.status, 502);
    assert.equal(res.body.error.code, 'STATION_SETUP_FAILED');
    assert.ok(res.body.error.message.includes('记录区'), '要把工具说的原因带出来：' + res.body.error.message);
  } finally {
    await panel.handle.dispose();
  }
});

test('直接入驻：用户拒绝授权就报 PERMISSION_DENIED，别当成功', async () => {
  const error = new Error('permission_denied');
  error.code = 'PERMISSION_DENIED';
  const tool = fakeTool({ callError: error });
  const panel = await boot({ tool });
  try {
    const res = await post(panel.port, '/api/station/setup', { workspace });
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'PERMISSION_DENIED');
  } finally {
    await panel.handle.dispose();
  }
});

test('直接入驻：没带面板请求标记一律拦住', async () => {
  const tool = fakeTool();
  const panel = await boot({ tool });
  try {
    const res = await post(panel.port, '/api/station/setup', { workspace }, {});
    assert.equal(res.status, 403);
    assert.equal(tool.calls.length, 0);
  } finally {
    await panel.handle.dispose();
  }
});

after(async () => {
  await fsp.rm(workspace, { recursive: true, force: true }).catch(() => {});
});
