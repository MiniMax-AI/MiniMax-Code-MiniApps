import test from 'node:test';
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { ServiceError, createService } from '../miniapp/node/lib/service.mjs';
import { defaultState } from '../miniapp/node/lib/store.mjs';
import {
  LEDGER_CARD_UPSTREAM,
  NOW,
  fakeCardClient,
  makeConfig,
  makeWorkspace,
  quotaPayload,
  readJsonFile,
  usableCard,
} from './helpers.mjs';

/** 额度充足、不会触发刷卡的默认场景（周额度 90%）。 */
const calm = { config: makeConfig({ dryRun: false }), quota: quotaPayload({ weekly: 90 }) };

test('status：空目录也给出完整快照，不抛错', () => {
  const ws = makeWorkspace({ ledger: null, config: null });
  const status = ws.service.status();
  assert.equal(status.config.dryRun, true);
  assert.equal(status.config.resetMode, 'manual');
  assert.equal(status.ledger, null);
  assert.match(status.ledgerError, /账本不存在/u);
  assert.deepEqual(status.tasks, []);
  assert.equal(status.quota, null);
  assert.equal(status.state.lastSweepMs, null);
  assert.equal(status.evaluation.resume.state, 'blocked');
  assert.equal(status.runtime.pollSeconds, 1800);
  assert.equal(status.pendingReset, null);
  assert.equal(status.executor.resumeConfigured, false);
  ws.cleanup();
});

test('sweep：演练模式只写日志，不领任务、不投递、不核销', async () => {
  const ws = makeWorkspace({ config: makeConfig({ dryRun: true }), quota: quotaPayload({ weekly: 90 }) });
  await ws.service.addTask({ kind: 'session', sessionId: 'mvs_1', title: 'A' });
  const report = await ws.service.sweep();
  assert.equal(report.resume.attempted, 0);
  assert.equal(report.resume.dryRun, true);
  assert.equal(ws.dispatched.length, 0);
  assert.equal(ws.calls.length, 0);

  const status = ws.service.status();
  assert.equal(status.tasks[0].status, 'pending');
  assert.equal(status.tasks[0].claimPid, 0);
  assert.equal(status.tasks[0].attempts, 0);
  const journal = ws.service.journalTail(20);
  assert.ok(journal.some((entry) => entry.kind === 'resume' && entry.dryRun === true));
  assert.ok(journal.some((entry) => entry.kind === 'sweep'));
  ws.cleanup();
});

test('sweep：关掉演练后真的续跑，任务变 resumed、认领清零', async () => {
  const ws = makeWorkspace(calm);
  await ws.service.addTask({ kind: 'session', sessionId: 'mvs_1', title: 'A', prompt: '继续' });
  const report = await ws.service.sweep();
  assert.equal(report.resume.attempted, 1);
  assert.equal(report.resume.resumed, 1);
  assert.equal(report.resume.failed, 0);
  assert.equal(ws.dispatched.length, 1);
  assert.equal(ws.dispatched[0].task.sessionId, 'mvs_1');
  assert.equal(ws.dispatched[0].task.prompt, '继续');

  const status = ws.service.status();
  assert.equal(status.tasks[0].status, 'resumed');
  assert.equal(status.tasks[0].claimPid, 0);
  assert.equal(status.tasks[0].attempts, 1);
  assert.equal(status.state.lastSweepSource, 'test');
  ws.cleanup();
});

test('sweep：5 小时额度不够就不投递', async () => {
  const ws = makeWorkspace({ config: makeConfig({ dryRun: false }), quota: quotaPayload({ five: 1, weekly: 90 }) });
  await ws.service.addTask({ kind: 'session', sessionId: 'mvs_1', title: 'A' });
  const report = await ws.service.sweep();
  assert.equal(report.evaluation.resume.state, 'waiting');
  assert.equal(report.resume.attempted, 0);
  assert.match(report.resume.skippedReason, /低于续跑阈值/u);
  assert.equal(ws.dispatched.length, 0);
  ws.cleanup();
});

test('sweep：执行器命令类任务把 resume_task 载荷交给执行器', async () => {
  const ws = makeWorkspace(calm);
  await ws.service.addTask({ kind: 'command', title: 'B', note: '备注' });
  await ws.service.sweep();
  assert.equal(ws.calls.length, 1);
  assert.equal(ws.calls[0].command[0], 'node');
  assert.equal(ws.calls[0].payload.action, 'resume_task');
  assert.equal(ws.calls[0].payload.title, 'B');
  assert.equal(ws.calls[0].payload.note, '备注');
  ws.cleanup();
});

test('sweep：宿主外没有投递器时会话任务被跳过，任务原样留着', async () => {
  const ws = makeWorkspace(calm);
  await ws.service.addTask({ kind: 'session', sessionId: 'mvs_1', title: 'A' });
  const daemon = createService({
    files: ws.files,
    clock: () => ws.clock.now,
    quotaReader: ws.quotaReader,
    runner: ws.runner,
    source: 'daemon',
  });
  const report = await daemon.sweep();
  assert.equal(report.resume.attempted, 0);
  assert.equal(report.resume.skippedNoHost, 1);
  assert.equal(daemon.status().tasks[0].status, 'pending');
  ws.cleanup();
});

test('续跑失败会退避重试，达到上限变 failed', async () => {
  const ws = makeWorkspace({ config: makeConfig({ dryRun: false, maxResumeAttempts: 2 }), quota: quotaPayload({ weekly: 90 }) });
  ws.behavior.dispatch = { ok: false, code: 'BUSY', detail: '宿主正忙' };
  await ws.service.addTask({ kind: 'session', sessionId: 'mvs_1', title: 'A' });
  await ws.service.sweep();
  let task = ws.service.status().tasks[0];
  assert.equal(task.status, 'pending');
  assert.equal(task.attempts, 1);
  assert.equal(task.nextAttemptMs, NOW + 60_000);
  assert.match(task.lastError, /宿主正忙/u);

  ws.clock.now = NOW + 61_000;
  await ws.service.sweep();
  task = ws.service.status().tasks[0];
  assert.equal(task.status, 'failed');
  assert.equal(task.attempts, 2);
  assert.equal(task.nextAttemptMs, null);
  assert.match(task.lastError, /已失败 2 次/u);
  ws.cleanup();
});

test('续跑结果未知时标成 unknown，不自动重试', async () => {
  const ws = makeWorkspace(calm);
  ws.behavior.dispatch = { ok: false, code: 'AGENT_OUTCOME_UNKNOWN', unknown: true, detail: '结果未知' };
  await ws.service.addTask({ kind: 'session', sessionId: 'mvs_1', title: 'A' });
  await ws.service.sweep();
  const task = ws.service.status().tasks[0];
  assert.equal(task.status, 'unknown');
  assert.equal(task.nextAttemptMs, null);
  ws.cleanup();
});

test('被别的进程刚领走的任务不会被重复领取', async () => {
  const ws = makeWorkspace(calm);
  await ws.service.addTask({ kind: 'session', sessionId: 'mvs_1', title: 'A' });
  const raw = readJsonFile(ws.files.tasks);
  raw.tasks[0].claimPid = 4242;
  raw.tasks[0].claimAtMs = NOW;
  writeFileSync(ws.files.tasks, JSON.stringify(raw), 'utf8');

  const report = await ws.service.sweep();
  assert.equal(report.resume.attempted, 0);
  assert.equal(ws.dispatched.length, 0);
  assert.equal(ws.service.status().tasks[0].claimPid, 4242);
  ws.cleanup();
});

test('同一时刻只跑一轮 sweep', async () => {
  const ws = makeWorkspace(calm);
  await ws.service.addTask({ kind: 'session', sessionId: 'mvs_1', title: 'A' });
  const [a, b] = await Promise.all([ws.service.sweep(), ws.service.sweep()]);
  assert.equal(a, b);
  assert.equal(ws.dispatched.length, 1);
  ws.cleanup();
});

test('manual 刷卡：只生成待确认单，不调执行器', async () => {
  const ws = makeWorkspace({ config: makeConfig({ dryRun: false, resetMode: 'manual' }) });
  const report = await ws.service.sweep();
  assert.equal(report.reset.awaitingApproval, true);
  assert.equal(report.reset.pending.cardId, 'card_a');
  assert.equal(ws.calls.length, 0);
  assert.equal(ws.service.status().pendingReset.cardId, 'card_a');
  ws.cleanup();
});

test('approveReset：重新读额度、走官方通道核销、标记卡已用、清掉待确认单', async () => {
  const cardClient = fakeCardClient({ cards: [LEDGER_CARD_UPSTREAM] });
  const ws = makeWorkspace({
    config: makeConfig({ dryRun: false, resetMode: 'manual', cardApiEnabled: true }),
    cardClient,
  });
  await ws.service.sweep();
  const result = await ws.service.approveReset();
  assert.equal(result.triggered, true);
  assert.equal(result.ok, true);
  assert.equal(result.cardId, 'card_a');
  assert.equal(cardClient.calls.use.length, 1);
  assert.equal(ws.calls.length, 0, '核销只走官方通道，不调执行器命令');

  const status = ws.service.status();
  assert.equal(status.pendingReset, null);
  assert.equal(status.state.lastResetMs, NOW);
  assert.equal(status.state.resetPendingLedgerRefresh, true);
  assert.equal(status.ledger.cards[0].usedAtMs, NOW);
  assert.equal(status.ledger.cards[0].blocker, '已核销');
  assert.equal(status.ledger.usableCardCount, 0);
  ws.cleanup();
});

test('approveReset：读不到额度就抛 QUOTA_UNAVAILABLE，待确认单原样留着', async () => {
  const ws = makeWorkspace({ config: makeConfig({ dryRun: false, resetMode: 'manual' }) });
  await ws.service.sweep();
  ws.quota.result = { ok: false, error: '本机找不到 mmx 命令' };
  await assert.rejects(
    () => ws.service.approveReset(),
    (error) => error instanceof ServiceError && error.code === 'QUOTA_UNAVAILABLE',
  );
  assert.equal(ws.service.status().pendingReset.cardId, 'card_a');
  assert.equal(ws.calls.length, 0);
  ws.cleanup();
});

test('approveReset：条件不再成立就作废，不刷卡', async () => {
  const ws = makeWorkspace({ config: makeConfig({ dryRun: false, resetMode: 'manual' }) });
  await ws.service.sweep();
  ws.quota.payload = quotaPayload({ weekly: 90 });
  const result = await ws.service.approveReset();
  assert.equal(result.triggered, false);
  assert.match(result.reason, /已失效/u);
  assert.equal(ws.calls.length, 0);
  assert.equal(ws.service.status().pendingReset, null);
  ws.cleanup();
});

test('approveReset：没有待确认单就是 NOT_FOUND', async () => {
  const ws = makeWorkspace({ config: makeConfig({ dryRun: false, resetMode: 'manual' }), quota: quotaPayload({ weekly: 90 }) });
  await assert.rejects(() => ws.service.approveReset(), (error) => error.code === 'NOT_FOUND');
  ws.cleanup();
});

test('dismissReset：清掉待确认单', async () => {
  const ws = makeWorkspace({ config: makeConfig({ dryRun: false, resetMode: 'manual' }) });
  await ws.service.sweep();
  assert.ok(ws.service.status().pendingReset);
  await ws.service.dismissReset();
  assert.equal(ws.service.status().pendingReset, null);
  ws.cleanup();
});

test('auto 刷卡（已授权）：sweep 走官方通道核销，不调执行器', async () => {
  const cardClient = fakeCardClient({ cards: [LEDGER_CARD_UPSTREAM] });
  const ws = makeWorkspace({
    config: makeConfig({ dryRun: false, resetMode: 'manual' }),
    cardClient,
  });
  await ws.service.armAutoSpend();
  const report = await ws.service.sweep();
  assert.equal(report.reset.triggered, true);
  assert.equal(report.reset.ok, true);
  assert.equal(report.reset.cardId, 'card_a');
  assert.equal(cardClient.calls.use.length, 1);
  assert.equal(ws.calls.length, 0, '执行器命令不再有核销重置卡的通道');

  const status = ws.service.status();
  assert.equal(status.autoSpend.authorized, true);
  assert.equal(status.config.resetMode, 'auto');
  assert.equal(status.state.resetPendingLedgerRefresh, true);
  assert.equal(status.ledger.cards[0].usedAtMs, NOW);
  assert.equal(status.ledger.usableCardCount, 0);
  ws.cleanup();
});

test('auto 刷卡 + 演练模式：只写日志，不核销', async () => {
  const cardClient = fakeCardClient({ cards: [LEDGER_CARD_UPSTREAM] });
  const ws = makeWorkspace({
    config: makeConfig({ dryRun: false, resetMode: 'manual' }),
    cardClient,
  });
  await ws.service.armAutoSpend();
  await ws.service.setConfig({ dryRun: true });
  const report = await ws.service.sweep();
  assert.equal(report.reset.triggered, true);
  assert.equal(report.reset.dryRun, true);
  assert.equal(cardClient.calls.use.length, 0);
  assert.equal(ws.calls.length, 0);
  assert.equal(ws.service.status().ledger.cards[0].usedAtMs, null);
  ws.cleanup();
});

test('核销失败：累计失败次数、卡不被标记', async () => {
  const cardClient = fakeCardClient({
    cards: [LEDGER_CARD_UPSTREAM],
    use: {
      ok: false,
      code: 'CARD_USE_REFUSED',
      status: 'refused',
      outcome: 'REJECTED',
      error: '上游判定：REJECTED',
    },
  });
  const ws = makeWorkspace({
    config: makeConfig({ dryRun: false, resetMode: 'manual' }),
    cardClient,
  });
  await ws.service.armAutoSpend();
  const report = await ws.service.sweep();
  assert.equal(report.reset.triggered, true);
  assert.equal(report.reset.ok, false);
  assert.equal(report.reset.code, 'CARD_USE_REFUSED');
  assert.equal(report.ok, false);
  assert.equal(cardClient.calls.use.length, 1);
  assert.equal(ws.calls.length, 0, '执行器命令不再有核销重置卡的通道');

  const status = ws.service.status();
  assert.equal(status.state.resetFailures, 1);
  assert.equal(status.state.lastResetMs, null);
  assert.equal(status.ledger.cards[0].usedAtMs, null);
  assert.equal(status.pendingReset, null);
  ws.cleanup();
});

test('冷却：刚刷完卡不会马上刷第二张', async () => {
  const cardClient = fakeCardClient({ cards: [LEDGER_CARD_UPSTREAM] });
  const ws = makeWorkspace({
    config: makeConfig({ dryRun: false, resetMode: 'manual', resetCooldownMinutes: 180 }),
    cardClient,
  });
  await ws.service.armAutoSpend();
  const first = await ws.service.sweep();
  assert.equal(first.reset.triggered, true);
  assert.equal(cardClient.calls.use.length, 1);

  ws.clock.now = NOW + 60_000;
  const second = await ws.service.sweep();
  assert.equal(second.reset.triggered, false);
  assert.match(second.reset.reason, /冷却/u);
  assert.equal(cardClient.calls.use.length, 1, '冷却期内不再核销');
  assert.equal(ws.calls.length, 0);
  ws.cleanup();
});

test('auto 但没有面板授权：只生成待确认单，不核销', async () => {
  const cardClient = fakeCardClient({ cards: [LEDGER_CARD_UPSTREAM] });
  const ws = makeWorkspace({
    config: makeConfig({ dryRun: false, resetMode: 'auto', cardApiEnabled: true }),
    cardClient,
  });
  const report = await ws.service.sweep();
  assert.equal(report.reset.awaitingApproval, true);
  assert.equal(report.reset.pending.cardId, 'card_a');
  assert.equal(cardClient.calls.use.length, 0, '没人授权就不核销');
  assert.equal(ws.calls.length, 0);
  const status = ws.service.status();
  assert.equal(status.autoSpend.authorized, false);
  assert.equal(status.autoSpend.mode, 'auto');
  assert.equal(status.pendingReset.cardId, 'card_a');
  ws.cleanup();
});

test('auto 已授权但官方通道不可用：不核销，也不退回执行器命令', async () => {
  const ws = makeWorkspace({ config: makeConfig({ dryRun: false, resetMode: 'manual' }) });
  await ws.service.armAutoSpend();
  await ws.service.setConfig({ cardApiEnabled: false });
  const report = await ws.service.sweep();
  assert.equal(report.reset.triggered, true);
  assert.equal(report.reset.ok, false);
  assert.equal(report.reset.code, 'CARD_CHANNEL_UNAVAILABLE');
  assert.equal(ws.calls.length, 0, '执行器命令不再有核销重置卡的通道');

  const status = ws.service.status();
  assert.equal(status.state.resetFailures, 1);
  assert.equal(status.state.lastResetMs, null);
  assert.equal(status.ledger.cards[0].usedAtMs, null);
  ws.cleanup();
});

test('addTask：形状不对就 BAD_REQUEST', async () => {
  const ws = makeWorkspace(calm);
  await assert.rejects(() => ws.service.addTask({ kind: 'session', title: 'x' }), (error) => error.code === 'BAD_REQUEST');
  await assert.rejects(() => ws.service.addTask({ kind: 'command' }), (error) => error.code === 'BAD_REQUEST');
  await assert.rejects(
    () => ws.service.addTask({ kind: 'session', sessionId: 'mvs_1', prompt: 'x'.repeat(2001) }),
    (error) => error.code === 'BAD_REQUEST',
  );
  const task = await ws.service.addTask({ kind: 'session', sessionId: 'mvs_1' });
  assert.equal(task.prompt, ws.service.status().config.resumePrompt);
  ws.cleanup();
});

test('cancelTask / removeTask：状态与不存在都判对', async () => {
  const ws = makeWorkspace(calm);
  const task = await ws.service.addTask({ kind: 'command', title: 'B' });
  await ws.service.cancelTask(task.taskId);
  assert.equal(ws.service.status().tasks[0].status, 'cancelled');
  await assert.rejects(() => ws.service.cancelTask(task.taskId), (error) => error.code === 'BAD_STATE');
  await assert.rejects(() => ws.service.cancelTask('nope'), (error) => error.code === 'NOT_FOUND');
  await ws.service.removeTask(task.taskId);
  assert.equal(ws.service.status().tasks.length, 0);
  await assert.rejects(() => ws.service.removeTask('nope'), (error) => error.code === 'NOT_FOUND');
  ws.cleanup();
});

test('updateTask：只改续跑指令，其它字段不动，并记一条 task 日志', async () => {
  const ws = makeWorkspace(calm);
  const task = await ws.service.addTask({ kind: 'session', sessionId: 'mvs_1', title: 'A', prompt: '旧指令' });
  const updated = await ws.service.updateTask(task.taskId, { prompt: '  新指令  ' });
  assert.equal(updated.prompt, '新指令');

  const stored = ws.service.status().tasks[0];
  assert.equal(stored.prompt, '新指令');
  assert.equal(stored.sessionId, 'mvs_1');
  assert.equal(stored.title, 'A');
  assert.equal(stored.kind, 'session');
  assert.equal(stored.status, 'pending');
  assert.equal(stored.attempts, 0);

  const journal = ws.service.journalTail(20);
  assert.ok(journal.some((entry) => entry.kind === 'task' && entry.taskId === task.taskId && /修改续跑指令/u.test(entry.message)));
  ws.cleanup();
});

test('updateTask：failed 的任务也能改续跑指令', async () => {
  const ws = makeWorkspace({ config: makeConfig({ dryRun: false, maxResumeAttempts: 1 }), quota: quotaPayload({ weekly: 90 }) });
  ws.behavior.dispatch = { ok: false, code: 'BUSY', detail: '宿主正忙' };
  const task = await ws.service.addTask({ kind: 'session', sessionId: 'mvs_1', title: 'A', prompt: '旧指令' });
  await ws.service.sweep();
  assert.equal(ws.service.status().tasks[0].status, 'failed');

  const updated = await ws.service.updateTask(task.taskId, { prompt: '新指令' });
  assert.equal(updated.prompt, '新指令');
  assert.equal(ws.service.status().tasks[0].prompt, '新指令');
  ws.cleanup();
});

test('updateTask：空指令、超长、命令类任务、状态不对、任务不存在都拒绝', async () => {
  const ws = makeWorkspace(calm);
  const session = await ws.service.addTask({ kind: 'session', sessionId: 'mvs_1', title: 'A', prompt: '旧指令' });

  await assert.rejects(
    () => ws.service.updateTask(session.taskId, { prompt: '   ' }),
    (error) => error.code === 'BAD_REQUEST' && error.status === 400,
  );
  await assert.rejects(
    () => ws.service.updateTask(session.taskId, { prompt: 'x'.repeat(2001) }),
    (error) => error.code === 'BAD_REQUEST' && error.status === 400,
  );
  await assert.rejects(
    () => ws.service.updateTask('nope', { prompt: '新指令' }),
    (error) => error.code === 'NOT_FOUND' && error.status === 404,
  );

  const command = await ws.service.addTask({ kind: 'command', title: 'B' });
  await assert.rejects(
    () => ws.service.updateTask(command.taskId, { prompt: '新指令' }),
    (error) => error.code === 'BAD_REQUEST' && error.status === 400,
  );

  await ws.service.cancelTask(session.taskId);
  await assert.rejects(
    () => ws.service.updateTask(session.taskId, { prompt: '新指令' }),
    (error) => error.code === 'BAD_STATE' && error.status === 409,
  );
  assert.equal(ws.service.status().tasks[0].prompt, '旧指令');
  ws.cleanup();
});

test('runTask：演练模式不投递，宿主外报 NO_HOST，关掉演练后立刻续跑', async () => {
  const dry = makeWorkspace({ config: makeConfig({ dryRun: true }), quota: quotaPayload({ five: 1, weekly: 90 }) });
  const task = await dry.service.addTask({ kind: 'session', sessionId: 'mvs_1', title: 'A' });
  const dryResult = await dry.service.runTask(task.taskId);
  assert.equal(dryResult.code, 'DRY_RUN');
  assert.equal(dry.dispatched.length, 0);

  const live = makeWorkspace({ config: makeConfig({ dryRun: false }), quota: quotaPayload({ five: 1, weekly: 90 }) });
  const liveTask = await live.service.addTask({ kind: 'session', sessionId: 'mvs_1', title: 'A' });

  const daemon = createService({
    files: live.files,
    clock: () => live.clock.now,
    quotaReader: live.quotaReader,
    runner: live.runner,
    source: 'daemon',
  });
  const noHost = await daemon.runTask(liveTask.taskId);
  assert.equal(noHost.code, 'NO_HOST');
  assert.equal(live.dispatched.length, 0);

  const ok = await live.service.runTask(liveTask.taskId);
  assert.equal(ok.ok, true);
  assert.equal(live.service.status().tasks[0].status, 'resumed');

  dry.cleanup();
  live.cleanup();
});

test('setConfig：写入生效、记日志；executor 与非法值都拒绝', async () => {
  const ws = makeWorkspace(calm);
  const next = await ws.service.setConfig({ dryRun: true });
  assert.equal(next.dryRun, true);
  assert.equal(ws.service.status().config.resetMode, 'manual');
  await assert.rejects(
    () => ws.service.setConfig({ executor: { resetCommand: ['node'] } }),
    (error) => error.code === 'CONFIG_KEY_REJECTED',
  );
  await assert.rejects(() => ws.service.setConfig({ pollSeconds: 1 }), (error) => error.code === 'CONFIG_INVALID');
  assert.ok(ws.service.journalTail(10).some((entry) => entry.kind === 'config'));
  ws.cleanup();
});

test('setConfig 不许打开自动核销：只能改回人工确认', async () => {
  const ws = makeWorkspace(calm);
  await assert.rejects(
    () => ws.service.setConfig({ resetMode: 'auto' }),
    (error) =>
      error instanceof ServiceError && error.code === 'AUTO_SPEND_PANEL_ONLY' && error.status === 403,
  );
  assert.equal(ws.service.status().config.resetMode, 'manual');
  ws.cleanup();
});

test('armAutoSpend / disarmAutoSpend：授权状态跟着变', async () => {
  const ws = makeWorkspace(calm);
  assert.equal(ws.service.status().autoSpend.authorized, false);

  await ws.service.armAutoSpend();
  const armed = ws.service.status();
  assert.equal(armed.autoSpend.authorized, true);
  assert.equal(armed.autoSpend.mode, 'auto');
  assert.ok(armed.autoSpend.authorizedAtMs > 0);
  assert.equal(armed.config.resetMode, 'auto');
  assert.equal(armed.config.cardApiEnabled, true);
  assert.equal(armed.config.dryRun, false);

  await ws.service.disarmAutoSpend();
  const disarmed = ws.service.status();
  assert.equal(disarmed.autoSpend.authorized, false);
  assert.equal(disarmed.autoSpend.authorizedAtMs, null);
  assert.equal(disarmed.autoSpend.mode, 'manual');
  assert.equal(disarmed.config.resetMode, 'manual');
  ws.cleanup();
});

test('授权默认 8 小时后自动失效：过期后只给建议，不再核销', async () => {
  const cardClient = fakeCardClient({ cards: [LEDGER_CARD_UPSTREAM] });
  const ws = makeWorkspace({
    config: makeConfig({ dryRun: false, resetMode: 'manual' }),
    cardClient,
  });
  await ws.service.armAutoSpend();
  assert.equal(ws.service.status().autoSpend.authorized, true);
  assert.equal(ws.service.status().autoSpend.grantHours, 8);
  assert.equal(ws.service.status().autoSpend.authorizedUntilMs, NOW + 8 * 60 * 60 * 1000);

  // 有效期最后一分钟：还在授权中
  ws.clock.now = NOW + 8 * 60 * 60 * 1000 - 60_000;
  assert.equal(ws.service.status().autoSpend.authorized, true);

  // 过期：自动核销失效
  ws.clock.now = NOW + 8 * 60 * 60 * 1000 + 60_000;
  assert.equal(ws.service.status().autoSpend.authorized, false);

  const report = await ws.service.sweep();
  assert.equal(report.reset.awaitingApproval, true, '过期后只生成待确认单');
  assert.equal(cardClient.calls.use.length, 0, '过期后不核销');
  ws.cleanup();
});

test('授权时长可配：按给的时长计时，最长 24 小时', async () => {
  const ws = makeWorkspace(calm);
  await ws.service.armAutoSpend({ hours: 2 });
  const armed = ws.service.status();
  assert.equal(armed.autoSpend.grantHours, 2);
  assert.equal(armed.autoSpend.authorizedUntilMs, NOW + 2 * 60 * 60 * 1000);
  assert.equal(armed.config.autoSpendGrantHours, 2);

  // 超过上限：夹到 24 小时，不给「无限」
  await ws.service.disarmAutoSpend();
  await ws.service.armAutoSpend({ hours: 999 });
  const capped = ws.service.status();
  assert.equal(capped.autoSpend.grantHours, 24);
  assert.equal(capped.autoSpend.authorizedUntilMs, NOW + 24 * 60 * 60 * 1000);
  ws.cleanup();
});

test('配置里的授权时长超过 24 小时会回落默认值，不会无限', async () => {
  const ws = makeWorkspace({
    config: makeConfig({ dryRun: false, autoSpendGrantHours: 999 }),
  });
  const status = ws.service.status();
  assert.equal(status.config.autoSpendGrantHours, 8, '超过上限要落回默认 8 小时');
  assert.ok(
    status.configErrors.some((line) => /autoSpendGrantHours/.test(line)),
    '要报出这个错',
  );
  ws.cleanup();
});

test('改配置不会延长已经给出的授权', async () => {
  const ws = makeWorkspace(calm);
  await ws.service.armAutoSpend({ hours: 1 });
  assert.equal(ws.service.status().autoSpend.authorizedUntilMs, NOW + 60 * 60 * 1000);
  // 授权之后再把时长改成 24 小时：已经给出的授权不变
  await ws.service.setConfig({ autoSpendGrantHours: 24 });
  assert.equal(ws.service.status().autoSpend.authorizedUntilMs, NOW + 60 * 60 * 1000);
  assert.equal(ws.service.status().autoSpend.grantHours, 1);
  ws.cleanup();
});

test('授权过期后自动落回人工确认：sweep 把 resetMode 写回 manual，并且不再核销', async () => {
  const cardClient = fakeCardClient({ cards: [LEDGER_CARD_UPSTREAM] });
  const ws = makeWorkspace({
    config: makeConfig({ dryRun: false, resetMode: 'manual' }),
    cardClient,
  });
  await ws.service.armAutoSpend({ hours: 1 });
  assert.equal(ws.service.status().config.resetMode, 'auto');

  // 过期后跑一轮巡检
  ws.clock.now = NOW + 60 * 60 * 1000 + 60_000;
  const report = await ws.service.sweep();
  assert.equal(ws.service.status().config.resetMode, 'manual', '配置里的模式要落回 manual');
  assert.equal(ws.service.status().autoSpend.authorized, false);
  assert.equal(report.reset.awaitingApproval, true, '只生成待确认单');
  assert.equal(cardClient.calls.use.length, 0, '过期后不核销');
  const journal = ws.service.journalTail(20);
  assert.ok(
    journal.some((entry) => /授权已过期/.test(entry.message ?? '')),
    '要留一条过期记录',
  );
  ws.cleanup();
});

test('没人授权过的 auto 配置不会被自动改回 manual', async () => {
  const ws = makeWorkspace({ config: makeConfig({ dryRun: false, resetMode: 'auto' }) });
  await ws.service.sweep();
  assert.equal(ws.service.status().config.resetMode, 'auto', '没授权过就不动配置');
  assert.equal(ws.service.status().autoSpend.authorized, false);
  ws.cleanup();
});

test('授权过期落回 manual 后，手改 config.json 也复活不了自动核销', async () => {
  const cardClient = fakeCardClient({ cards: [LEDGER_CARD_UPSTREAM] });
  const ws = makeWorkspace({
    config: makeConfig({ dryRun: false, resetMode: 'manual' }),
    cardClient,
  });
  await ws.service.armAutoSpend({ hours: 1 });
  ws.clock.now = NOW + 60 * 60 * 1000 + 60_000;
  await ws.service.sweep();
  assert.equal(ws.service.status().config.resetMode, 'manual');

  // 手改 config.json 把 resetMode 写回 auto：授权已经过期，复活不了
  const raw = readJsonFile(ws.files.config);
  raw.resetMode = 'auto';
  writeFileSync(ws.files.config, JSON.stringify(raw, null, 2), 'utf8');
  assert.equal(ws.service.status().autoSpend.authorized, false);

  const report = await ws.service.sweep();
  assert.equal(cardClient.calls.use.length, 0, '不核销');
  assert.equal(ws.service.status().config.resetMode, 'manual', '又被巡检落回 manual');
  ws.cleanup();
});

test('老版本的状态文件：没记本次授权时长 → 视为过期，配置改多久都续不命', async () => {
  const ws = makeWorkspace(calm);
  await ws.service.armAutoSpend({ hours: 1 });
  // 模拟旧版状态文件：有授权时间戳，但没有「本次授权时长」
  const raw = readJsonFile(ws.files.state);
  delete raw.autoSpendGrantMs;
  writeFileSync(ws.files.state, JSON.stringify(raw, null, 2), 'utf8');
  assert.equal(ws.service.status().autoSpend.authorized, false, '期限不明的授权不算授权');

  // Agent 把配置里的时长改成 24 小时也续不了这份旧授权
  await ws.service.setConfig({ autoSpendGrantHours: 24 });
  assert.equal(ws.service.status().autoSpend.authorized, false);
  ws.cleanup();
});

test('授权时间戳在未来：不算授权', async () => {
  const ws = makeWorkspace(calm);
  await ws.service.armAutoSpend({ hours: 1 });
  const raw = readJsonFile(ws.files.state);
  raw.autoSpendAuthorizedAtMs = NOW + 10 * 60 * 60 * 1000;
  writeFileSync(ws.files.state, JSON.stringify(raw, null, 2), 'utf8');
  assert.equal(ws.service.status().autoSpend.authorized, false, '未来的时间戳不能当授权');
  ws.cleanup();
});

test('status：授权过期后 autoSpend.expired 为 true', async () => {
  const ws = makeWorkspace(calm);
  await ws.service.armAutoSpend({ hours: 1 });
  assert.equal(ws.service.status().autoSpend.expired, false);
  ws.clock.now = NOW + 60 * 60 * 1000 + 1000;
  const status = ws.service.status();
  assert.equal(status.autoSpend.expired, true);
  assert.equal(status.autoSpend.authorized, false);
  ws.cleanup();
});

test('改回人工确认会清掉授权时间戳：手改 config.json 复活不了自动核销', async () => {
  const cardClient = fakeCardClient({ cards: [LEDGER_CARD_UPSTREAM] });
  const ws = makeWorkspace({
    config: makeConfig({ dryRun: false, resetMode: 'manual' }),
    cardClient,
    quota: quotaPayload({ five: 5, weekly: 5 }),
  });
  await ws.service.armAutoSpend();
  assert.equal(ws.service.status().autoSpend.authorized, true);

  // 通过 setConfig 改回人工确认（面板与 MCP 都走这条路）
  await ws.service.setConfig({ resetMode: 'manual' });
  assert.equal(ws.service.status().autoSpend.authorized, false);
  assert.equal(readJsonFile(ws.files.state).autoSpendAuthorizedAtMs, null, '授权时间戳要一并清掉');

  // 有人手改 config.json 把 resetMode 写回 auto：授权已经没了，复活不了
  const raw = readJsonFile(ws.files.config);
  raw.resetMode = 'auto';
  writeFileSync(ws.files.config, JSON.stringify(raw, null, 2), 'utf8');
  assert.equal(ws.service.status().autoSpend.authorized, false);

  const report = await ws.service.sweep();
  assert.equal(report.reset.awaitingApproval, true, '只生成待确认单');
  assert.equal(cardClient.calls.use.length, 0, '没核销');
  ws.cleanup();
});

test('disarmAutoSpend：撤销后手改 config.json 也复活不了', async () => {
  const cardClient = fakeCardClient({ cards: [LEDGER_CARD_UPSTREAM] });
  const ws = makeWorkspace({
    config: makeConfig({ dryRun: false, resetMode: 'manual' }),
    cardClient,
    quota: quotaPayload({ five: 5, weekly: 5 }),
  });
  await ws.service.armAutoSpend();
  await ws.service.disarmAutoSpend();
  assert.equal(ws.service.status().autoSpend.authorized, false);

  const raw = readJsonFile(ws.files.config);
  raw.resetMode = 'auto';
  writeFileSync(ws.files.config, JSON.stringify(raw, null, 2), 'utf8');
  assert.equal(ws.service.status().autoSpend.authorized, false);

  const report = await ws.service.sweep();
  assert.equal(report.reset.awaitingApproval, true);
  assert.equal(cardClient.calls.use.length, 0);
  ws.cleanup();
});

test('setLedger：丢掉 quota 块、清零失败计数；非法输入报 LedgerError', async () => {
  const ws = makeWorkspace(calm);
  writeFileSync(ws.files.state, JSON.stringify({ ...defaultState(), resetFailures: 3 }), 'utf8');
  const next = await ws.service.setLedger({
    schemaVersion: 1,
    updatedAtMs: NOW,
    quota: { fiveHour: { usedPercent: 10 } },
    cards: [usableCard(NOW, { cardId: 'c1' })],
    credits: [],
  });
  assert.equal('quota' in next, false);
  const onDisk = readJsonFile(ws.files.ledger);
  assert.equal('quota' in onDisk, false);
  assert.equal(onDisk.cards[0].cardId, 'c1');
  assert.equal(readJsonFile(ws.files.state).resetFailures, 0);
  await assert.rejects(() => ws.service.setLedger({ cards: 'x' }), (error) => error.name === 'LedgerError');
  ws.cleanup();
});

test('getLedger：缺失时给空账本并标 missing', () => {
  const ws = makeWorkspace({ ledger: null, config: null });
  const result = ws.service.getLedger();
  assert.equal(result.missing, true);
  assert.deepEqual(result.ledger.cards, []);
  ws.cleanup();
});

test('journalTail：条数夹在 1 到 500', async () => {
  const ws = makeWorkspace(calm);
  for (let i = 0; i < 3; i += 1) await ws.service.sweep();
  assert.equal(ws.service.journalTail(1).length, 1);
  assert.ok(ws.service.journalTail(9999).length <= 500);
  assert.ok(ws.service.journalTail(0).length >= 3);
  ws.cleanup();
});

test('mask：把数据目录和主目录换成占位，页面看不到本机路径', () => {
  const ws = makeWorkspace(calm);
  assert.equal(ws.service.mask(ws.files.dir + '/state.json'), '<数据目录>/state.json');
  assert.ok(ws.service.mask(join(homedir(), 'x')).startsWith('~'));
  assert.equal(ws.service.mask(''), '');
  ws.cleanup();
});

test('listSessions：只取页面要用的字段；没有会话列表时 NOT_PERMITTED', async () => {
  const ws = makeWorkspace(calm);
  const sessions = await ws.service.listSessions();
  assert.deepEqual(sessions, [{ sessionId: 'mvs_1', title: '会话一', status: 'idle', updatedAtMs: NOW }]);

  const bare = createService({
    files: ws.files,
    clock: () => ws.clock.now,
    quotaReader: ws.quotaReader,
    runner: ws.runner,
    source: 'daemon',
  });
  await assert.rejects(() => bare.listSessions(), (error) => error.code === 'NOT_PERMITTED');
  ws.cleanup();
});

test('nextProbe：给出下一次探针时间与原因', () => {
  const ws = makeWorkspace(calm);
  const probe = ws.service.nextProbe();
  assert.equal(typeof probe.atMs, 'number');
  assert.ok(probe.atMs > NOW);
  assert.equal(typeof probe.reason, 'string');
  ws.cleanup();
});
