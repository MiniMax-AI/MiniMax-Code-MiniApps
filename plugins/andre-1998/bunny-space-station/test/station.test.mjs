// 面板自己的新接口：入驻状态、宿主工具清单、引导偏好。
// 入驻状态只读：查到什么报什么，绝不建目录也不写文件。

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { boot, get, post } from './helpers.mjs';
import { makeBunnyHome } from './fixture.mjs';

const fixture = makeBunnyHome();
const panel = await boot({ home: fixture.home });
const { port } = panel;

after(async () => { await panel.handle.dispose(); });

test('入驻：没有绑定文件时如实说没绑定，并说清缺什么', async () => {
  const res = await get(port, '/api/station');
  assert.equal(res.status, 200);
  assert.equal(res.body.bound, false, '数据目录里没有绑定.json 就是没绑定');
  assert.equal(res.body.workspace, null);
  assert.equal(res.body.bound_at, null);
  assert.equal(res.body.fact_root, null);
  assert.equal(res.body.fact_root_exists, false);
  assert.deepEqual(res.body.record_dirs, []);
  assert.equal(res.body.onboarding.needed, true);
  assert.ok(res.body.onboarding.reason.includes('工作空间'), '要说清缺什么：' + res.body.onboarding.reason);
  assert.equal(typeof res.body.data_dir, 'string');
  assert.equal(typeof res.body.mirror.ok, 'boolean');
  assert.equal(typeof res.body.mirror.count, 'number');
  assert.ok(res.body.sources.bunny);
});

test('入驻：绑定文件在，但记录区目录没建好，照实说', async () => {
  const workspace = await fsp.mkdtemp(path.join(os.tmpdir(), 'station-ws-'));
  await fsp.writeFile(path.join(panel.dataDir, '绑定.json'), JSON.stringify({
    v: 2, workspace, bound_at: '2026-01-01T00:00:00.000Z', by: 'bunny',
  }), 'utf8');

  const res = await get(port, '/api/station');
  assert.equal(res.status, 200);
  assert.equal(res.body.bound, true);
  assert.equal(res.body.workspace, path.resolve(workspace));
  assert.equal(res.body.bound_at, '2026-01-01T00:00:00.000Z');
  assert.equal(res.body.fact_root, path.join(path.resolve(workspace), '.空间站'));
  assert.equal(res.body.fact_root_exists, false, '记录区目录还没建，不能说成建好了');
  assert.equal(res.body.onboarding.needed, true);
  assert.ok(res.body.onboarding.reason.includes('记录区'));

  // 记录区骨架建起来之后，就不再需要引导。
  const factRoot = path.join(workspace, '.空间站');
  await fsp.mkdir(path.join(factRoot, '00_入口'), { recursive: true });
  await fsp.mkdir(path.join(factRoot, '10_事实'), { recursive: true });

  const ready = await get(port, '/api/station');
  assert.equal(ready.body.fact_root_exists, true);
  assert.ok(ready.body.record_dirs.includes('00_入口'));
  assert.ok(ready.body.record_dirs.includes('10_事实'));
  assert.equal(ready.body.onboarding.needed, false);
  assert.equal(typeof ready.body.onboarding.reason, 'string');
});

test('入驻：只读查询不会建出记录区目录', async () => {
  const workspace = await fsp.mkdtemp(path.join(os.tmpdir(), 'station-ro-'));
  await fsp.writeFile(path.join(panel.dataDir, '绑定.json'), JSON.stringify({
    v: 2, workspace, bound_at: '2026-01-01T00:00:00.000Z', by: 'bunny',
  }), 'utf8');
  const before = fs.readdirSync(workspace);
  await get(port, '/api/station');
  await get(port, '/api/station');
  assert.deepEqual(fs.readdirSync(workspace), before, '查入驻状态不该往工作空间里写东西');
});

test('宿主工具：没暴露工具接口时如实报错，不出 500', async () => {
  const res = await get(port, '/api/host/tools');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, false);
  assert.deepEqual(res.body.tools, []);
  assert.equal(res.body.partial, false);
  assert.ok(res.body.error.includes('宿主'));
});

test('宿主工具：拿到清单就照实列出来', async () => {
  panel.context.tool = {
    async list() {
      return [
        { name: 'panel_open_file', tool: 'panel_open_file', kind: 'builtin', server: 'host', description: '在右侧面板打开文件' },
        { name: 'read', kind: 'file', server: 'fs' },
      ];
    },
  };
  const res = await get(port, '/api/host/tools');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.error, null);
  assert.equal(res.body.tools.length, 2);
  assert.equal(res.body.tools[0].name, 'panel_open_file');
  assert.equal(res.body.tools[0].tool, 'panel_open_file');
  assert.equal(res.body.tools[0].kind, 'builtin');
  assert.equal(res.body.tools[0].server, 'host');
  assert.equal(res.body.tools[0].description, '在右侧面板打开文件');
  assert.equal(res.body.tools[1].server, 'fs');
});

test('宿主工具：没声明 tool:call 权限时写明原因', async () => {
  panel.context.tool = {
    async list() {
      const error = new Error('NOT_PERMITTED: tool:call 权限未声明');
      error.code = 'NOT_PERMITTED';
      throw error;
    },
  };
  const res = await get(port, '/api/host/tools');
  assert.equal(res.status, 200, '权限问题不是服务器故障，不该出 500');
  assert.equal(res.body.ok, false);
  assert.ok(res.body.error.includes('未声明 tool:call 权限'));
});

test('宿主工具：设置页的 /api/runtime 里也带 host_tools', async () => {
  panel.context.tool = {
    async list() {
      return [{ name: 'panel_open_file', tool: 'panel_open_file', kind: 'builtin', server: 'host', description: '' }];
    },
  };
  const res = await get(port, '/api/runtime');
  assert.equal(res.status, 200);
  assert.ok(res.body.host_tools, 'runtime 里要有 host_tools');
  assert.equal(res.body.host_tools.ok, true);
  assert.equal(res.body.host_tools.count, 1);
  assert.equal(res.body.host_tools.error, null);
});

test('偏好：引导完成标记只认 0 / 1 两个字符串', async () => {
  const ok = await post(port, '/api/prefs', { onboarding_done: '1' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.onboarding_done, '1');

  const bad = await post(port, '/api/prefs', { onboarding_done: 'yes' });
  assert.equal(bad.status, 200);
  assert.equal(bad.body.onboarding_done, '1', '非法值不写，原值留着');

  const off = await post(port, '/api/prefs', { onboarding_done: '0' });
  assert.equal(off.body.onboarding_done, '0');

  const back = await get(port, '/api/prefs');
  assert.equal(back.body.onboarding_done, '0');

  const notString = await post(port, '/api/prefs', { onboarding_done: true });
  assert.equal(notString.status, 200);
  assert.equal(notString.body.onboarding_done, '0', '布尔值不收');
});
