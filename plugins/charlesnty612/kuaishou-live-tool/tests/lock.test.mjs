// A6 单账号单例：拒绝要可读、释放要认主、重启不残留。
import { AccountLocks } from '../miniapp/node/lib/lock.mjs';
import { test, assert, equal, fakeClock, summary } from './_harness.mjs';

test('首次占用成功', () => {
  const l = new AccountLocks();
  const r = l.acquire('账号_10010001', { label: '登录态校验', taskId: 't1' });
  assert(r.ok, '应占用成功');
  equal(r.value.taskId, 't1');
  assert(l.get('账号_10010001'), '没有记录占用');
});

test('同账号第二次被拒，原因含任务名与已运行时长', () => {
  const clock = fakeClock();
  const l = new AccountLocks({ now: clock.now });
  l.acquire('账号_10010001', { label: '自动更换商品', taskId: 't1' });
  clock.advance(12000);
  const second = l.acquire('账号_10010001', { label: '登录态校验', taskId: 't2' });
  assert(!second.ok, '应被拒绝');
  equal(second.error.code, 'ACCOUNT_BUSY');
  const msg = second.error.message;
  assert(msg.includes('自动更换商品'), '没说明谁在跑：' + msg);
  assert(msg.includes('12 秒'), '没说明跑了多久：' + msg);
  assert(msg.includes('只允许一条任务链'), '没说明规则：' + msg);
});

test('不同账号互不影响', () => {
  const l = new AccountLocks();
  assert(l.acquire('账号_10010001', { label: 'a' }).ok);
  assert(l.acquire('账号_20020002', { label: 'b' }).ok);
  equal(l.snapshot().length, 2);
});

test('释放必须由持有者发起（别人的 taskId 无效）', () => {
  const l = new AccountLocks();
  l.acquire('账号_10010001', { label: 'a', taskId: 't1' });
  equal(l.release('账号_10010001', 't2'), false);
  assert(l.get('账号_10010001'), '错误释放把锁放掉了');
  equal(l.release('账号_10010001', 't1'), true);
  equal(l.get('账号_10010001'), null);
});

test('重复释放返回 false，不抛错', () => {
  const l = new AccountLocks();
  l.acquire('账号_10010001', { label: 'a', taskId: 't1' });
  l.release('账号_10010001', 't1');
  equal(l.release('账号_10010001', 't1'), false);
});

test('空账号标识被拒绝（不能变成全局锁）', () => {
  const l = new AccountLocks();
  const r = l.acquire('', { label: 'a' });
  assert(!r.ok);
  equal(r.error.code, 'BAD_REQUEST');
});

test('快照：给界面用的运行中任务视图', () => {
  const clock = fakeClock();
  const l = new AccountLocks({ now: clock.now });
  l.acquire('账号_10010001', { label: '登录态校验', taskId: 't1' });
  clock.advance(5000);
  const snap = l.snapshot();
  equal(snap.length, 1);
  equal(snap[0].label, '登录态校验');
  equal(snap[0].runningSec, 5);
});

test('进程重启语义：新实例天然没有任何占用（无幽灵锁）', () => {
  const a = new AccountLocks();
  a.acquire('账号_10010001', { label: 'a' });
  const b = new AccountLocks();
  equal(b.get('账号_10010001'), null);
  assert(b.acquire('账号_10010001', { label: 'b' }).ok, '重启后应可立即占用');
});

summary();
