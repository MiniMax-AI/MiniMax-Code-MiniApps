// 长驻任务终态守卫：停止是不可逆终态、暂停幂等、重启后 PAUSED 可直接 stop。
// 这三条语义被 backlog/collection/stock/danmaku/follow 共用，故以纯函数集中在 lib 侧。
import { pauseVerdict, canStopWithoutEntry } from '../miniapp/node/lib/jobs.mjs';
import { test, assert, equal, summary } from './_harness.mjs';

test('pauseVerdict：STOPPED 是不可逆终态，一律 reject', () => {
  equal(pauseVerdict('stopped', undefined), 'reject');
  equal(pauseVerdict('stopped', 'paused'), 'reject');
  equal(pauseVerdict('running', 'stopped'), 'reject');
  equal(pauseVerdict(undefined, 'stopped'), 'reject');
});

test('pauseVerdict：PAUSED 幂等、RUNNING 可推进、无状态 reject', () => {
  equal(pauseVerdict('paused', undefined), 'idempotent');
  equal(pauseVerdict(undefined, 'paused'), 'idempotent');
  equal(pauseVerdict('running', undefined), 'proceed');
  equal(pauseVerdict(undefined, undefined), 'reject');
});

test('canStopWithoutEntry：无台账或 STOPPED 不可停，PAUSED/RUNNING 可收口', () => {
  equal(canStopWithoutEntry(null), false);
  equal(canStopWithoutEntry(undefined), false);
  equal(canStopWithoutEntry({ status: 'stopped' }), false);
  equal(canStopWithoutEntry({ status: 'paused' }), true);
  equal(canStopWithoutEntry({ status: 'running' }), true);
});

test('P1-18 pauseVerdict：只有 RUNNING 可推进，IDLE 等其它合法态一律 reject', () => {
  equal(pauseVerdict('idle', undefined), 'reject');
  equal(pauseVerdict('idle', 'idle'), 'reject');
  equal(pauseVerdict('running', 'running'), 'proceed');
  equal(pauseVerdict('paused', 'running'), 'idempotent', 'PAUSED 幂等优先，不被 RUNNING 视图放行');
});

summary();
