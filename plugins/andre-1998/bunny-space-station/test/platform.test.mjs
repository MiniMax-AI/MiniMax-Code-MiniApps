import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { boot, get, pkgRoot } from './helpers.mjs';

const clientDir = path.join(pkgRoot, 'miniapp', 'client');
const nodeDir = path.join(pkgRoot, 'miniapp', 'node');

test('平台：清单与入口对得上', async () => {
  const manifest = JSON.parse(await fs.readFile(path.join(pkgRoot, 'miniapp', 'miniapp.json'), 'utf8'));
  assert.equal(manifest.runtime.kind, 'process');
  const entry = path.join(pkgRoot, manifest.runtime.entry);
  assert.ok((await fs.stat(entry)).isFile(), '入口文件要真实存在');
  for (const dir of manifest.artifacts.client) {
    assert.ok((await fs.stat(path.join(pkgRoot, dir))).isDirectory(), `client 目录要存在：${dir}`);
  }
  for (const dir of manifest.artifacts.node) {
    assert.ok((await fs.stat(path.join(pkgRoot, dir))).isDirectory(), `node 目录要存在：${dir}`);
  }
  assert.deepEqual(manifest.permissions.agent, ['run'], '面板只要 agent.run，不要 session 读权限');
  assert.equal(manifest.surface.path, '/dashboard');
  assert.ok(manifest.engines.mcode);
});

test('平台：静态资源可取，脚本引用的 DOM id 都在页面里', async () => {
  const panel = await boot();
  try {
    const page = await get(panel.port, '/dashboard');
    assert.equal(page.status, 200);
    const script = await get(panel.port, '/app.js');
    assert.equal(script.status, 200);
    const views = await get(panel.port, '/views.js');
    assert.equal(views.status, 200);
    const css = await get(panel.port, '/app.css');
    assert.equal(css.status, 200);
    const stack = await get(panel.port, '/stack.js');
    assert.equal(stack.status, 200);
    assert.ok(stack.text.includes('export function planPush'), '视图栈规则要能取到');

    const inPage = new Set([...page.text.matchAll(/id="([^"]+)"/g)].map((match) => match[1]));
    const created = new Set([...views.text.matchAll(/id="([^"]+)"/g)].map((match) => match[1]));
    const referenced = new Set([...script.text.matchAll(/getElementById\('([^']+)'\)/g)].map((match) => match[1]));
    assert.ok(referenced.size >= 6, 'app.js 应引用一批 DOM id');
    for (const id of referenced) {
      assert.ok(inPage.has(id) || created.has(id), `app.js 引用了不存在的 id：${id}`);
    }

    // 下线的旧模块不该再被页面调用
    for (const gone of ['/api/drafts', '/api/pods', '/api/directives', '/api/overview', '/api/health', '/api/groups', '/api/insights']) {
      assert.equal(script.text.includes(gone), false, `app.js 不该再调 ${gone}`);
      assert.equal(views.text.includes(gone), false, `views.js 不该再调 ${gone}`);
    }
    for (const word of ['事实根', '母港', '手动补录', '捕获模式']) {
      assert.equal(page.text.includes(word), false, `页面不该再出现「${word}」`);
      assert.equal(views.text.includes(word), false, `视图不该再出现「${word}」`);
    }
  } finally {
    await panel.handle.dispose();
  }
});

test('平台：dispose 在 2 秒内完成并释放端口', async () => {
  const panel = await boot();
  const before = await get(panel.port, '/api/prefs');
  assert.equal(before.status, 200);
  const started = Date.now();
  await panel.handle.dispose();
  assert.ok(Date.now() - started < 2000, 'dispose 要在 2 秒内完成');
  const after = await get(panel.port, '/api/prefs');
  assert.equal(after.status, 'ERR', '端口应已释放');
  await panel.handle.dispose();
});

test('平台：除产物打开模块外，服务端不派生子进程', async () => {
  for (const name of ['server.mjs', 'tasks.mjs', 'needs.mjs', 'calendar.mjs', 'search.mjs', 'mirror.mjs', 'bunny-db.mjs']) {
    const text = await fs.readFile(path.join(nodeDir, name), 'utf8');
    assert.equal(text.includes('child_process'), false, `${name} 不该派生子进程`);
    assert.equal(text.includes('node:worker_threads'), false, `${name} 不该起线程`);
  }
  // files.mjs 是唯一例外：只起固定的 powershell.exe 替你在系统里打开产物，路径不经过 shell 解析。
  const files = await fs.readFile(path.join(nodeDir, 'files.mjs'), 'utf8');
  assert.ok(files.includes('node:child_process'), '产物打开能力应在 files.mjs 里');
  assert.equal(files.includes('shell: true'), false, '不经过 shell 解析');
  assert.equal(/spawn\(\s*['"`]/.test(files), true, '只起写死的程序名，不接受页面传入的程序');
});

test('平台：面板在自己的数据目录留戳，记账通道靠它定位', async () => {
  const panel = await boot();
  try {
    const stamp = JSON.parse(await fs.readFile(path.join(panel.dataDir, '面板.json'), 'utf8'));
    assert.equal(stamp.data_dir, panel.dataDir);
    assert.equal(stamp.plugin_id, 'bunny-space-station');
    assert.ok(stamp.started_at);
  } finally {
    await panel.handle.dispose();
  }
});

test('平台：数据源只读打开，写入被挡住', async () => {
  const text = await fs.readFile(path.join(nodeDir, 'bunny-db.mjs'), 'utf8');
  assert.ok(text.includes('readOnly: true'), '必须以只读方式打开');
  assert.ok(text.includes('PRAGMA query_only = ON'), '必须再叠一层 query_only');
});
