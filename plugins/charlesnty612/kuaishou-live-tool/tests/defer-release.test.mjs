// P0-6 / P1-22 共用的在途锁收口纯助手：逐处独立看守。
// shouldDefer：只在 busy && !released 时延后；releaseInFinally：句柄一致才释放。
import { shouldDefer, releaseInFinally } from '../miniapp/node/lib/shared/defer-release.mjs';
import { test, assert, equal, summary } from './_harness.mjs';

const entryOf = (over = {}) => ({ busy: false, released: false, taskId: 't-1', record: {}, ...over });

test('shouldDefer：只有 busy 且未释放才延后，静默/已释放一律立即释放', () => {
  equal(shouldDefer(null), false);
  equal(shouldDefer(entryOf()), false, '静默态不该延后');
  equal(shouldDefer(entryOf({ busy: true })), true, '在途正在跑要延后');
  equal(shouldDefer(entryOf({ busy: true, released: true })), false, '已释放不能重复放');
});

test('releaseInFinally：句柄一致且未释放才释放，置位 released 并清延后标记', () => {
  const calls = [];
  const jobsRuntime = { release: (ref, spec) => calls.push([ref, spec]) };
  const entry = entryOf({ busy: true, deferRelease: { status: 'done', error: '已暂停' } });
  equal(releaseInFinally({ entry, current: entry, jobsRuntime }), true);
  equal(calls.length, 1);
  equal(calls[0][0].taskId, 't-1');
  equal(calls[0][1], { status: 'done', error: '已暂停' });
  equal(entry.released, true);
  equal(entry.deferRelease, undefined, '延后标记用完即清');
  equal(releaseInFinally({ entry, current: entry, jobsRuntime }), false, '重复释放应被挡住');
  equal(calls.length, 1);
});

test('releaseInFinally：Map 句柄已换（旧 tick 回来）绝不释放，也不改旧 entry', () => {
  const calls = [];
  const jobsRuntime = { release: (ref, spec) => calls.push([ref, spec]) };
  const old = entryOf({ busy: true, deferRelease: { status: 'done', error: '旧' } });
  const fresh = entryOf({ busy: true, deferRelease: { status: 'done', error: '新' } });
  equal(releaseInFinally({ entry: old, current: fresh, jobsRuntime }), false, '旧 tick 不能放新任务的锁');
  equal(calls.length, 0);
  equal(old.released, false);
  equal(old.deferRelease, { status: 'done', error: '旧' }, '旧 entry 状态不该被改写');
});

test('releaseInFinally：没有延后标记时不动（静默收尾不重复 release）', () => {
  let n = 0;
  const jobsRuntime = { release: () => { n += 1; } };
  equal(releaseInFinally({ entry: entryOf(), current: entryOf(), jobsRuntime }), false);
  equal(n, 0);
});

summary();
