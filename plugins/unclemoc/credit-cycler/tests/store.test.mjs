import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  JOURNAL_KEEP_LINES,
  JOURNAL_MAX_LINES,
  Journal,
  TASK_CANCELLED,
  TASK_KIND_COMMAND,
  TASK_KIND_SESSION,
  TASK_PENDING,
  defaultState,
  loadState,
  loadTasks,
  newTask,
  saveState,
  saveTasks,
} from '../miniapp/node/lib/store.mjs';
import { LOCK_STALE_MS, LOCK_WAIT_MS, readJson, withLock, writeJsonAtomic } from '../miniapp/node/lib/json.mjs';
import { NOW } from './helpers.mjs';

const tempDir = () => mkdtempSync(join(tmpdir(), 'credit-cycler-store-'));

test('状态：默认字段齐全，保存后原样读回', () => {
  const dir = tempDir();
  const file = join(dir, 'state.json');
  const state = defaultState();
  assert.equal(state.quota, null);
  assert.equal(state.pendingReset, null);
  assert.equal(state.resetPendingLedgerRefresh, false);

  state.quota = { ok: true, primary: { fiveHour: { remainingPercent: 12 } } };
  state.pendingReset = { cardId: 'card_a', createdAtMs: NOW };
  state.lastSweepMs = NOW;
  state.sweepCount = 3;
  saveState(file, state);

  const loaded = loadState(file);
  assert.deepEqual(loaded, state);
});

test('状态：文件坏了就抛错，形状不对就回落默认', () => {
  const dir = tempDir();
  const broken = join(dir, 'broken.json');
  writeFileSync(broken, '{ not json', 'utf8');
  assert.throws(() => loadState(broken), /读取失败/u);

  const array = join(dir, 'array.json');
  writeFileSync(array, '[1,2]', 'utf8');
  assert.deepEqual(loadState(array), defaultState());

  const partial = join(dir, 'partial.json');
  writeFileSync(partial, JSON.stringify({ sweepCount: 'many', pendingReset: 'x', quota: 7 }), 'utf8');
  const loaded = loadState(partial);
  assert.equal(loaded.sweepCount, 0);
  assert.equal(loaded.pendingReset, null);
  assert.equal(loaded.quota, null);
});

test('任务：新任务字段齐全且 id 唯一；旧格式按 sessionId 推断种类', () => {
  const a = newTask({ kind: TASK_KIND_SESSION, title: '  任务 A  ', sessionId: 'mvs_1', prompt: '继续' }, NOW);
  const b = newTask({ kind: TASK_KIND_COMMAND, title: '任务 B', note: '备注' }, NOW);
  assert.notEqual(a.taskId, b.taskId);
  assert.equal(a.title, '任务 A');
  assert.equal(a.status, TASK_PENDING);
  assert.equal(a.claimPid, 0);
  assert.equal(b.sessionId, null);
  assert.equal(b.note, '备注');

  const dir = tempDir();
  const file = join(dir, 'tasks.json');
  writeFileSync(
    file,
    JSON.stringify([
      { taskId: 'legacy_1', sessionId: 'mvs_9', title: '旧任务', status: 'pending' },
      { taskId: 'legacy_2', kind: 'weird', title: '怪种类' },
    ]),
    'utf8',
  );
  const tasks = loadTasks(file);
  assert.equal(tasks[0].kind, TASK_KIND_SESSION);
  assert.equal(tasks[1].kind, TASK_KIND_COMMAND);
  assert.equal(tasks[0].attempts, 0);
  assert.equal(tasks[0].nextAttemptMs, null);
});

test('任务：保存后读回，坏文件抛错', () => {
  const dir = tempDir();
  const file = join(dir, 'tasks.json');
  saveTasks(file, [newTask({ kind: TASK_KIND_COMMAND, title: 'X' }, NOW)]);
  const loaded = loadTasks(file);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].title, 'X');

  const broken = join(dir, 'broken.json');
  writeFileSync(broken, JSON.stringify({ tasks: 'nope' }), 'utf8');
  assert.throws(() => loadTasks(broken), /tasks 不是数组/u);

  const missing = join(dir, 'missing.json');
  assert.deepEqual(loadTasks(missing), []);
});

test('日志：补 tsMs/iso，tail 取最近 N 条，坏行不炸', () => {
  const dir = tempDir();
  const file = join(dir, 'journal.jsonl');
  const journal = new Journal(file);
  journal.append({ tsMs: NOW, kind: 'sweep', message: '一' });
  journal.append({ kind: 'task', message: '二' });
  journal.append({ tsMs: NOW + 1, kind: 'reset', message: '三' });

  const all = journal.tail(10);
  assert.equal(all.length, 3);
  assert.equal(all[0].tsMs, NOW);
  assert.equal(all[0].iso, new Date(NOW).toISOString());
  assert.equal(typeof all[1].tsMs, 'number');

  const last = journal.tail(2);
  assert.deepEqual(last.map((entry) => entry.message), ['二', '三']);

  writeFileSync(file, readFileSync(file, 'utf8') + '{ broken line\n', 'utf8');
  const withBad = journal.tail(10);
  assert.equal(withBad.at(-1).kind, 'corrupt');
});

test('日志：超过上限就原地轮转，保留最近一半', () => {
  const dir = tempDir();
  const file = join(dir, 'journal.jsonl');
  const lines = [];
  for (let i = 0; i < JOURNAL_MAX_LINES + 1; i += 1) {
    lines.push(JSON.stringify({ tsMs: NOW + i, kind: 'sweep', message: 'line ' + i }));
  }
  writeFileSync(file, lines.join('\n') + '\n', 'utf8');
  const journal = new Journal(file);
  journal.append({ tsMs: NOW + 9999, kind: 'sweep', message: '最后一条' });

  const kept = readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '');
  assert.equal(kept.length, JOURNAL_KEEP_LINES);
  assert.match(kept.at(-1), /最后一条/u);
  assert.equal(journal.tail(1)[0].message, '最后一条');
});

test('json：读缺失/带 BOM/坏文件；原子写不留临时文件', () => {
  const dir = tempDir();
  const file = join(dir, 'a.json');
  assert.deepEqual(readJson(file, { fallback: true }), { ok: true, value: { fallback: true }, missing: true });

  writeFileSync(file, '\uFEFF{"x":1}', 'utf8');
  assert.deepEqual(readJson(file, null).value, { x: 1 });

  writeFileSync(file, '{oops', 'utf8');
  const bad = readJson(file, null);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /读取失败/u);

  writeJsonAtomic(file, { x: 2 });
  assert.deepEqual(readJson(file, null).value, { x: 2 });
  assert.deepEqual(readdirSync(dir), ['a.json']);
});

test('原子写：保留原文件权限，新建的文件是私有的', () => {
  const dir = mkdtempSync(join(tmpdir(), 'credit-cycler-mode-'));
  const file = join(dir, 'state.json');
  writeJsonAtomic(file, { x: 1 });
  if (process.platform === 'win32') {
    // Windows 没有 POSIX 权限位：只确认替换后文件仍然可写
    writeJsonAtomic(file, { x: 2 });
    assert.deepEqual(readJson(file, null).value, { x: 2 });
  } else {
    assert.equal(statSync(file).mode & 0o777, 0o600);
    chmodSync(file, 0o640);
    writeJsonAtomic(file, { x: 3 });
    assert.equal(statSync(file).mode & 0o777, 0o640);
  }
  rmSync(dir, { recursive: true, force: true });
});

test('锁：串行化，结束后锁文件消失', async () => {
  const dir = tempDir();
  const lock = join(dir, '.lock');
  let inside = 0;
  let maxInside = 0;
  const body = async () => {
    inside += 1;
    maxInside = Math.max(maxInside, inside);
    await new Promise((resolve) => setTimeout(resolve, 20));
    inside -= 1;
  };
  await Promise.all([withLock(lock, body), withLock(lock, body), withLock(lock, body)]);
  assert.equal(maxInside, 1);
  assert.equal(existsSync(lock), false);
});

test('锁：持有者已死就接管；持有者还活着就 LOCK_BUSY', async () => {
  const dir = tempDir();
  const lock = join(dir, '.lock');

  writeFileSync(lock, JSON.stringify({ pid: 4294967295, ts: Date.now() }), 'utf8');
  const taken = await withLock(lock, () => 'ok', { timeoutMs: 200 });
  assert.equal(taken, 'ok');
  assert.equal(existsSync(lock), false);

  writeFileSync(lock, JSON.stringify({ pid: process.pid, ts: Date.now() }), 'utf8');
  await assert.rejects(
    () => withLock(lock, () => 'never', { timeoutMs: 120 }),
    (error) => error.code === 'LOCK_BUSY',
  );
  assert.equal(existsSync(lock), true, '别人的锁不能被我们删掉');
});

test('锁：活着但超过陈旧上限也接管；读不出的锁两秒内不算陈旧', async () => {
  const dir = tempDir();
  const lock = join(dir, '.lock');

  writeFileSync(lock, JSON.stringify({ pid: process.pid, ts: Date.now() - LOCK_STALE_MS - 1000 }), 'utf8');
  assert.equal(await withLock(lock, () => 'taken', { timeoutMs: 200 }), 'taken');

  writeFileSync(lock, '', 'utf8');
  await assert.rejects(
    () => withLock(lock, () => 'never', { timeoutMs: 100 }),
    (error) => error.code === 'LOCK_BUSY',
  );
  assert.ok(LOCK_WAIT_MS > 0);
});

test('任务状态常量与取消态可用', () => {
  assert.equal(TASK_CANCELLED, 'cancelled');
});
