// 产物文件接口：只认面板自己列出来过的路径，看元信息、读预览字节、代你在系统里打开。
// 这一组盯住边界：没列出来的路径一律不给，没带请求标记的 POST 一律拦住。

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { boot, get, post, snapshotDir } from './helpers.mjs';
import { makeBunnyHome, SPACE_ID } from './fixture.mjs';
import { createFiles } from '../miniapp/node/files.mjs';

const fixture = makeBunnyHome();
const panel = await boot({ home: fixture.home });
const { port } = panel;

after(async () => { await panel.handle.dispose(); });

const DONE = 'tsk_mvs_done';
const REAL = fixture.realArtifact;           // 真存在于磁盘上的产物
const GONE = 'D:/交付/火箭图纸.md';           // 清单里有，但磁盘上没有
const NOT_LISTED = 'D:/交付/没列出来的.md';  // 清单里根本没有

const q = (scope, id, path) => `/api/file?scope=${encodeURIComponent(scope)}&id=${encodeURIComponent(id)}&path=${encodeURIComponent(path)}`;

test('产物：清单里的文件能读出元信息与正文', async () => {
  const res = await get(port, q('task', DONE, REAL));
  assert.equal(res.status, 200);
  assert.equal(res.body.exists, true);
  assert.equal(res.body.kind, 'markdown');
  assert.equal(res.body.previewable, true);
  assert.equal(res.body.path, REAL);
  assert.equal(res.body.name, '火箭图纸.md', '名字取磁盘上那个真实文件名');
  assert.ok(res.body.size > 0);
  assert.ok(res.body.mtime_ms > 0);
  assert.ok(res.body.text.includes('火箭图纸'));
});

test('产物：清单里有但磁盘上没了，如实说清', async () => {
  const res = await get(port, q('task', DONE, GONE));
  assert.equal(res.status, 200);
  assert.equal(res.body.exists, false);
  assert.equal(res.body.previewable, false);
  assert.ok(res.body.reason.includes('不在原位置'));
});

test('产物：没列出来的路径一律不给，不做任意路径代理', async () => {
  const res = await get(port, q('task', DONE, NOT_LISTED));
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, 'NOT_ALLOWED');
  assert.ok(res.body.error.message.includes('面板列出的产物'));

  const noScope = await get(port, `/api/file?id=${DONE}&path=${encodeURIComponent(REAL)}`);
  assert.equal(noScope.status, 400);

  const raw = await get(port, `/api/file/raw?scope=task&id=${DONE}&path=${encodeURIComponent(NOT_LISTED)}`);
  assert.equal(raw.status, 404);
  assert.equal(raw.body.error.code, 'NOT_ALLOWED');
});

test('产物：预览字节按类型给正确的头，路径不乱改', async () => {
  const res = await get(port, `/api/file/raw?scope=task&id=${DONE}&path=${encodeURIComponent(REAL)}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'text/markdown; charset=utf-8');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['content-security-policy'], 'sandbox');
  assert.ok(res.text.includes('火箭图纸'));
  assert.ok(res.headers['content-disposition'].includes('inline'));
});

test('产物：替你在系统里打开的两条接口都要带请求标记，路径也要在清单里', async () => {
  const noMark = await post(port, '/api/file/open', { scope: 'task', id: DONE, path: REAL }, {});
  assert.equal(noMark.status, 403);
  assert.equal(noMark.body.error.code, 'FORBIDDEN');

  const noMarkReveal = await post(port, '/api/file/reveal', { scope: 'task', id: DONE, path: REAL }, {});
  assert.equal(noMarkReveal.status, 403);

  const notListed = await post(port, '/api/file/open', { scope: 'task', id: DONE, path: NOT_LISTED });
  assert.equal(notListed.status, 404);
  assert.equal(notListed.body.error.code, 'NOT_ALLOWED');

  // 清单里有、磁盘上已经没有的文件：查得到就报不在原位置，不会去起外部程序。
  const gone = await post(port, '/api/file/open', { scope: 'task', id: DONE, path: GONE });
  assert.equal(gone.status, 404);
  assert.equal(gone.body.error.code, 'NOT_FOUND');
});

test('产物：事项与日期两个范围各自认自己的清单', async () => {
  const space = await get(port, q('space', SPACE_ID, 'D:/交付/火箭图纸.md'));
  assert.equal(space.status, 200, '事项镜像里列过的路径能查到');
  assert.equal(space.body.exists, false, '磁盘上没有就说没有');

  const stamp = new Date(fixture.times.t2);
  const day = `${stamp.getFullYear()}-${String(stamp.getMonth() + 1).padStart(2, '0')}-${String(stamp.getDate()).padStart(2, '0')}`;
  const dayRes = await get(port, q('day', day, REAL));
  assert.equal(dayRes.status, 200, '当日产出里列过的路径能查到');
  assert.equal(dayRes.body.exists, true);
});

test('定位：主对话 ID 取自 agents 表，优先于任务自己的派出方', async () => {
  const done = await get(port, `/api/tasks/${DONE}`);
  assert.equal(done.body.main_session_id, 'mvs_main');

  const taken = await get(port, '/api/tasks/tsk_mvs_taken');
  assert.equal(taken.body.assigner_session_id, 'mvs_reviewing', '这条任务的派出方不是主对话');
  assert.equal(taken.body.main_session_id, 'mvs_main', '主对话 ID 要走 agents 表，不能拿派出方顶替');
});

test('只读：跑完产物接口，Bunny 的目录一个字节都没变', async () => {
  const before = await snapshotDir(fixture.home);
  for (const route of [
    q('task', DONE, REAL),
    q('task', DONE, GONE),
    q('space', SPACE_ID, 'D:/交付/火箭图纸.md'),
    `/api/file/raw?scope=task&id=${DONE}&path=${encodeURIComponent(REAL)}`,
  ]) {
    const res = await get(port, route);
    assert.ok(res.status === 200 || res.status === 404, `${route} 不该出意外状态`);
  }
  await post(port, '/api/file/open', { scope: 'task', id: DONE, path: NOT_LISTED });
  const after = await snapshotDir(fixture.home);
  assert.deepEqual(after, before, '看产物不该写 Bunny 的任何文件');
});

test('产物：没有文件关联的格式要如实报错，不能假成功', async () => {
  const files = createFiles({ tasks: null, mirror: null, calendar: null });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'station-launch-'));
  const target = path.join(dir, 'a.station-noassoc');
  await fs.writeFile(target, 'x', 'utf8');
  try {
    await assert.rejects(() => files.openWithDefaultApp(target), (error) => {
      assert.equal(error.status, 502);
      assert.equal(error.code, 'LAUNCH_FAILED');
      assert.ok(error.message.includes('.station-noassoc'), '要说清是哪种格式：' + error.message);
      return true;
    });
    // 清单里的路径常是正斜杠写法：传给系统之前要转成 Windows 的反斜杠。
    const slashed = target.replace(/\\/g, '/');
    await assert.rejects(() => files.openWithDefaultApp(slashed), (error) => {
      assert.equal(error.code, 'LAUNCH_FAILED');
      assert.ok(error.message.includes(target), '报错里要给的是转成反斜杠之后的路径：' + error.message);
      return true;
    });
  } finally {
    files.dispose();
  }
});

test('产物：脚本没跑成功必须 reject，不能当成功', async () => {
  const files = createFiles({ tasks: null, mirror: null, calendar: null });
  try {
    await assert.rejects(() => files.launch("throw 'boom'"), (error) => {
      assert.equal(error.code, 'LAUNCH_FAILED');
      return true;
    });
    await assert.rejects(
      () => files.launch("try { throw '真实原因' } catch { [Console]::Out.WriteLine('ERR:' + $_.Exception.Message); exit 1 }"),
      (error) => {
        assert.equal(error.code, 'LAUNCH_FAILED');
        assert.equal(error.message, '真实原因', '失败原因要原样带给用户');
        return true;
      },
    );
  } finally {
    files.dispose();
  }
});

test('产物：被打开的程序长期占着输出句柄时，面板不能跟着干等', async () => {
  const files = createFiles({ tasks: null, mirror: null, calendar: null });
  // 起一个还要活很久的后台孙进程：它会继承我们的输出句柄。
  // 走管道时要等它退出才收得到「结束」，面板会白等十几秒；走临时文件只等脚本自己退出。
  const script = [
    '$info = New-Object System.Diagnostics.ProcessStartInfo',
    "$info.FileName = 'powershell.exe'",
    "$info.Arguments = '-NoProfile -Command \"Start-Sleep -Seconds 6\"'",
    '$info.UseShellExecute = $false',
    '$info.CreateNoWindow = $true',
    '$null = [System.Diagnostics.Process]::Start($info)',
    "[Console]::Out.WriteLine('OK')",
    'exit 0',
  ].join('\n');
  const started = Date.now();
  try {
    const result = await files.launch(script);
    const ms = Date.now() - started;
    assert.ok(result.stdout.includes('OK'), '脚本自己说了 OK');
    assert.ok(ms < 4000, `不该等孙进程：用了 ${ms} 毫秒`);
  } finally {
    files.dispose();
  }
});

test('产物：目标不在原位置时不启动任何外部程序', async () => {
  const files = createFiles({ tasks: null, mirror: null, calendar: null });
  const missing = path.join(os.tmpdir(), 'station-不存在的文件-9f3a.txt');
  try {
    await assert.rejects(() => files.openWithDefaultApp(missing), (error) => {
      assert.equal(error.status, 404);
      assert.equal(error.code, 'NOT_FOUND');
      return true;
    });
  } finally {
    files.dispose();
  }
});

test('面板预览：宿主没有 Agent 时如实说走不通', async () => {
  const res = await post(port, '/api/file/panel', { scope: 'task', id: DONE, path: REAL });
  assert.equal(res.status, 503);
  assert.equal(res.body.error.code, 'PANEL_UNAVAILABLE');
  assert.ok(res.body.error.message.includes('Agent'));

  const notListed = await post(port, '/api/file/panel', { scope: 'task', id: DONE, path: NOT_LISTED });
  assert.equal(notListed.status, 404, '清单外的路径照样不给');
  assert.equal(notListed.body.error.code, 'NOT_ALLOWED');
});

test('面板预览：让 Agent 在右侧面板打开文件', async () => {
  const calls = [];
  const agentPanel = await boot({
    home: fixture.home,
    agent: {
      async run(args) {
        calls.push(args);
        return { status: 'ok', text: '打开了' };
      },
    },
  });
  try {
    const res = await post(agentPanel.port, '/api/file/panel', { scope: 'task', id: DONE, path: REAL });
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.mode, 'agent');
    assert.equal(calls.length, 1);
    assert.ok(calls[0].text.includes('panel_open_file'), '提示词要指名要用的工具：' + calls[0].text);
    assert.ok(calls[0].text.includes(path.resolve(REAL)), '提示词里要给绝对路径');
  } finally {
    await agentPanel.handle.dispose();
  }
});

test('面板预览：Agent 报错或抛错都要如实报出去', async () => {
  const errorPanel = await boot({
    home: fixture.home,
    agent: { async run() { return { status: 'error', error: { message: '这个宿主没有 panel_open_file 工具' } }; } },
  });
  try {
    const res = await post(errorPanel.port, '/api/file/panel', { scope: 'task', id: DONE, path: REAL });
    assert.equal(res.status, 502);
    assert.equal(res.body.error.code, 'PANEL_FAILED');
    assert.ok(res.body.error.message.includes('这个宿主没有 panel_open_file 工具'));
  } finally {
    await errorPanel.handle.dispose();
  }

  const throwPanel = await boot({
    home: fixture.home,
    agent: { async run() { throw new Error('Agent 挂了'); } },
  });
  try {
    const res = await post(throwPanel.port, '/api/file/panel', { scope: 'task', id: DONE, path: REAL });
    assert.equal(res.status, 502);
    assert.equal(res.body.error.code, 'PANEL_FAILED');
    assert.ok(res.body.error.message.includes('Agent 挂了'));
  } finally {
    await throwPanel.handle.dispose();
  }
});

