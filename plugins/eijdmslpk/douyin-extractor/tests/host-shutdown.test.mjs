import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

/**
 * 宿主在解析途中关闭 Mini App 时的行为。
 *
 * 这里不需要 Python、Playwright 或网络: 用一个临时插件根目录把 Python 解释器
 * 换成 node 本体, douyin_service.py 的位置放一份 JavaScript 存根 —— 它把自己的
 * pid 写进标记文件后挂住。这样就能验证 dispose() 是否真的收掉了在途的解析进程,
 * 而不是只收掉下载任务。
 */

const SERVICE_PATH = '../miniapp/node/server.mjs';

async function makeTempPlugin() {
  const root = await mkdtemp(join(tmpdir(), 'douyin-shutdown-'));
  await mkdir(join(root, 'miniapp', 'client'), { recursive: true });
  await mkdir(join(root, 'miniapp', 'node'), { recursive: true });
  await writeFile(
    join(root, 'miniapp', 'client', 'index.html'),
    '<!doctype html><meta charset="utf-8"><title>stub</title>',
    'utf8',
  );
  await writeFile(
    join(root, 'miniapp', 'node', 'douyin_service.py'),
    [
      "const fs = require('node:fs');",
      "fs.writeFileSync(process.env.DY_STUB_MARKER, String(process.pid));",
      "setTimeout(() => {}, 120000);",
    ].join('\n'),
    'utf8',
  );
  return root;
}

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

async function waitFor(predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

test('宿主关闭时终止在途的解析子进程', async () => {
  const root = await makeTempPlugin();
  const marker = join(root, 'pid.txt');
  process.env.DY_STUB_MARKER = marker;
  process.env.DOUYIN_PYTHON = process.execPath;

  const { start } = await import(SERVICE_PATH);
  const dataDir = join(root, 'data');
  await mkdir(dataDir, { recursive: true });
  const port = 34000 + Math.floor(Math.random() * 20000);
  const { dispose } = await start({
    listen: { host: '127.0.0.1', port },
    dataDir,
    pluginRoot: root,
    logger: { info() {}, warn() {}, error() {} },
    signal: new AbortController().signal,
  });

  // 解析请求会一直挂到子进程结束, 所以先不 await
  const pending = fetch('http://127.0.0.1:' + port + '/api/parse', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://www.douyin.com/video/7711174235842006287' }),
  }).then((response) => response.status).catch(() => 0);

  let pid = 0;
  const started = await waitFor(async () => {
    try {
      pid = Number(await readFile(marker, 'utf8'));
      return pid > 0;
    } catch {
      return false;
    }
  }, 15000);
  assert.ok(started, '解析子进程应当已经启动');
  assert.equal(isAlive(pid), true, '解析子进程在关闭前应当存活');

  const closedAt = Date.now();
  await dispose();
  const elapsed = Date.now() - closedAt;
  assert.ok(elapsed < 2000, 'dispose 应当在 2 秒内完成, 实际 ' + elapsed + 'ms');

  assert.equal(await pending, 502, '关闭时在途解析应当返回错误而不是挂死');

  const stopped = await waitFor(async () => !isAlive(pid), 5000);
  assert.ok(stopped, '解析子进程应当已经被终止');

  await rm(root, { recursive: true, force: true });
});
