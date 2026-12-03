// 引擎握手超时不该漏下 Python 进程。
//
// 跑法（包目录下）：
//   node --test tests/engine-timeout-leak.test.mjs
//
// 它证明什么：
//   引擎起来后要吐首行 listening 握手。握手超时的时候，宿主接了手与否没人说得清，
//   但子进程一定还活着（它只是没吐出那一行，或者吐得太晚）。这时不收它，每失败
//   一次就漏一个 Python 进程；而下一次拉起会把句柄换成新的，漏掉的那个从此谁也
//   收不到 —— 连 dispose() 也收不到，因为它只收当前句柄。
//
// 用的是假解释器：被探针问版本时打印一个 ≥3.10 的版本（让解释器发现成功），被
// 拉起时只记下自己的 pid 然后一直挂着（让握手超时）。不碰真实 Python，也不需要
// 真的引擎，所以这台机器上跑不跑得起来 Python 都一样。

import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createEngine } from '../miniapp/node/server.mjs';

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));

/** 假解释器：带 `-c` 的是版本探针，其余是拉起引擎。 */
const FAKE_PYTHON = `#!/bin/sh
for a in "$@"; do
  if [ "$a" = "-c" ]; then
    printf 'FSVER:3.11\\nFSEXE:%s\\n' "$0"
    exit 0
  fi
done
printf '%s\\n' "$$" > "$FAKE_PYTHON_PID_FILE"
while : ; do sleep 1; done
`;

let dir = '';
let pidFile = '';
let engine = null;

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'factscribe-engine-timeout-'));
  const fake = join(dir, 'fake-python');
  writeFileSync(fake, FAKE_PYTHON);
  chmodSync(fake, 0o755);
  pidFile = join(dir, 'engine.pid');
  process.env.FAKE_PYTHON_PID_FILE = pidFile;
  process.env.FS_PYTHON = fake;
  const quiet = { info() {}, warn() {}, error() {} };
  engine = createEngine({
    context: { logger: quiet, dataDir: dir, pluginRoot: PACKAGE_ROOT },
    log: quiet,
    // 握手等 20 秒太久，测试里给一个几百毫秒的阈值。
    startTimeoutMs: 400,
  });
});

after(async () => {
  delete process.env.FS_PYTHON;
  delete process.env.FAKE_PYTHON_PID_FILE;
  await engine?.stop?.();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test('a handshake timeout leaves no engine process behind', async () => {
  await assert.rejects(
    () => engine.restart(join(dir, 'paper-root')),
    (error) => error?.code === 'engine_start_timeout',
    'the start fails with the timeout it always failed with',
  );

  // 假解释器确实起来过 —— 否则这条测试什么也没证明。
  assert.ok(existsSync(pidFile), 'the engine process was started');
  const pid = Number(readFileSync(pidFile, 'utf8').trim());
  assert.ok(Number.isInteger(pid) && pid > 0, 'the engine process has a pid');

  // 而现在它已经不在了：超时这条路径把子进程收掉了。
  assert.throws(
    () => process.kill(pid, 0),
    { code: 'ESRCH' },
    'the engine process is gone after the handshake timed out',
  );
});
