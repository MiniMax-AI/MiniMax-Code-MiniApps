import test from 'node:test';
import assert from 'node:assert/strict';
import { dryRunResult, runCommand } from '../miniapp/node/lib/executor.mjs';

test('dryRunResult：只回显动作，不执行', () => {
  const result = dryRunResult({ action: 'spend_reset_card', cardId: 'card_a' });
  assert.equal(result.ok, true);
  assert.equal(result.code, 'DRY_RUN');
  assert.deepEqual(result.payload, { dryRun: true, action: 'spend_reset_card' });
});

test('runCommand：stdin 收到 JSON 载荷，退出码 0 判成功并解析 stdout', async () => {
  const script =
    'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const p=JSON.parse(d);process.stdout.write(JSON.stringify({detail:"收到 "+p.action}))})';
  const result = await runCommand(['node', '-e', script], { action: 'resume_task', taskId: 'task_1' });
  assert.equal(result.ok, true);
  assert.equal(result.code, 'OK');
  assert.equal(result.detail, '收到 resume_task');
  assert.deepEqual(result.payload, { detail: '收到 resume_task' });
});

test('runCommand：退出码非 0 判失败，并把 stderr 尾部带回来', async () => {
  const result = await runCommand(['node', '-e', 'process.stderr.write("boom");process.exit(3)'], { action: 'x' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'EXIT_NONZERO');
  assert.match(result.detail, /退出码 3/u);
  assert.match(result.detail, /boom/u);
});

test('runCommand：stdout 不是 JSON 也算成功，payload 为 null', async () => {
  const result = await runCommand(['node', '-e', 'process.stdout.write("done")'], { action: 'x' });
  assert.equal(result.ok, true);
  assert.equal(result.payload, null);
  assert.equal(result.detail, '执行成功');
});

test('runCommand：没配命令就是 NOT_CONFIGURED，不起进程', async () => {
  for (const command of [[], null, undefined, 'node -e x']) {
    const result = await runCommand(command, { action: 'x' });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'NOT_CONFIGURED');
  }
});

test('runCommand：命令不存在', async () => {
  const result = await runCommand(['credit-cycler-no-such-command-xyz'], { action: 'x' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'COMMAND_NOT_FOUND');
});

test('runCommand：超时会被杀掉并报 TIMEOUT', async () => {
  const result = await runCommand(['node', '-e', 'setTimeout(()=>{},5000)'], { action: 'x' }, { timeoutMs: 200 });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'TIMEOUT');
});
