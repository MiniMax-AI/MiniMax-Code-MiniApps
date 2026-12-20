// 工作空间选择器：只读体检一个候选目录，判出「现成能用 / 要建结构 / 有内容但很乱」。
// 全程用临时目录与合成 Bunny 家目录，不碰真工作空间。

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { boot, get, post } from './helpers.mjs';
import { makeBunnyHome } from './fixture.mjs';
import { checkWorkspace, parsePickOutput } from '../miniapp/node/workspace.mjs';

const fixture = makeBunnyHome();
const panel = await boot({ home: fixture.home });
const { port } = panel;

after(async () => { await panel.handle.dispose(); });

test('工作空间：空目录判成「要建结构」', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ws-empty-'));
  const check = await checkWorkspace(dir);
  assert.equal(check.verdict, 'empty');
  assert.equal(check.exists, true);
  assert.equal(check.is_dir, true);
  assert.equal(check.record_root_exists, false);
  assert.equal(check.entries, 0);
});

test('工作空间：有内容但没有记录区，判成「很乱」', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ws-messy-'));
  await fs.mkdir(path.join(dir, '10_代码'));
  await fs.writeFile(path.join(dir, '随手记.txt'), 'x', 'utf8');
  const check = await checkWorkspace(dir);
  assert.equal(check.verdict, 'messy');
  assert.equal(check.dirs, 1);
  assert.equal(check.files, 1);
  assert.equal(check.entries, 2);
  assert.equal(check.sample.length, 2);
});

test('工作空间：有记录区就是现成的工作空间', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ws-ready-'));
  await fs.mkdir(path.join(dir, '.空间站'));
  await fs.mkdir(path.join(dir, '10_代码'));
  const check = await checkWorkspace(dir);
  assert.equal(check.verdict, 'ready');
  assert.equal(check.record_root_exists, true);
  assert.equal(check.entries, 1, '记录区自己不算用户内容');
});

test('工作空间：不存在 / 不是目录 / 相对路径都如实判', async () => {
  const missing = await checkWorkspace(path.join(os.tmpdir(), 'ws-不存在-9f3a'));
  assert.equal(missing.verdict, 'missing');
  assert.equal(missing.exists, false);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ws-file-'));
  const file = path.join(dir, 'a.txt');
  await fs.writeFile(file, 'x', 'utf8');
  const notDir = await checkWorkspace(file);
  assert.equal(notDir.verdict, 'not_a_dir');

  await assert.rejects(() => checkWorkspace('相对路径'), (error) => { assert.equal(error.status, 400); return true; });
  await assert.rejects(() => checkWorkspace('   '), (error) => { assert.equal(error.status, 400); return true; });
});

test('工作空间：接口只读，体检不建不删任何东西', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ws-api-'));
  await fs.writeFile(path.join(dir, 'a.txt'), 'x', 'utf8');
  const before = (await fs.readdir(dir)).sort();
  const res = await get(port, '/api/workspace/check?path=' + encodeURIComponent(dir));
  assert.equal(res.status, 200);
  assert.equal(res.body.verdict, 'messy');
  assert.equal(res.body.is_current, false);
  const after = (await fs.readdir(dir)).sort();
  assert.deepEqual(after, before);
});

test('工作空间：目录选择框的输出解析（不开对话框就能测透）', () => {
  assert.deepEqual(parsePickOutput('PICK:D:\\Workspace\r\n', '', 0), { ok: true, path: 'D:\\Workspace' });
  assert.deepEqual(parsePickOutput('CANCEL\r\n', '', 0), { ok: false, cancelled: true });
  assert.throws(() => parsePickOutput('ERR:选中的不是本地磁盘上的目录\r\n', '', 1), (error) => {
    assert.equal(error.code, 'PICK_FAILED');
    assert.equal(error.status, 502);
    assert.equal(error.message, '选中的不是本地磁盘上的目录');
    return true;
  });
  assert.throws(() => parsePickOutput('', '#< CLIXML\r\n<Objs>噪声</Objs>\r\n', 3), (error) => {
    assert.equal(error.message, '目录选择框没能正常结束（退出码 3）');
    return true;
  });
});

test('工作空间：目录选择框是 POST，没带请求标记一律拦住', async () => {
  const noMark = await post(port, '/api/workspace/pick', {}, {});
  assert.equal(noMark.status, 403);
});
