// P0-5 / N-2：换车停止终态的 done/paused 不变量。
//
// 旧实现置 done=true 却不清 paused，且视图先判 paused：
//   view 显示「已暂停」→ start 报「暂停中」→ resume 报「停止是终态」⇒ 三向死锁。
// N-2 的 stopRebatchOffline 是同一缺陷的另一处入口（失效停线）。
// 两个修复点（stopRebatch 清位 / view 优先级 / offline 清位）各有独立用例看守。
import { createRebatchService } from '../miniapp/node/lib/services/rebatch.mjs';
import { stopRebatchOffline } from '../miniapp/node/lib/shared/offline-stop.mjs';
import { JOB_STATUS, JOB_KINDS } from '../miniapp/node/lib/jobs.mjs';
import { testAsync, equal, summary } from './_harness.mjs';

const pausedEntry = () => ({
  done: false, paused: true, stopRequested: false, message: '用户暂停',
  taskId: 'rb-1', record: {}, released: false,
  cursor: {
    liveStreamId: 9001, plan: { evict: [], add: [] }, evictCursor: 0, addCursor: 0,
    evicted: [], added: [], failed: [], phase: 'paused',
  },
});

const makeService = (entry) => {
  const rebatches = new Map();
  if (entry) rebatches.set('a', entry);
  const deps = {
    requireAccount: (id) => ({ id: String(id) }),
    cookiesFor: async () => ({}),
    ensureLiveId: async () => ({ id: 9001 }),
    log: async () => {},
    emit: () => {},
    clientFactory: () => ({}),
    jobView: (kind, id) => ({ kind, id, status: JOB_STATUS.PAUSED, statusText: '已暂停', cursor: {} }),
    now: () => 1000,
    rebatchEntry: (id) => rebatches.get(String(id)) || null,
    rebatches,
    catalog: { listLocal: () => [], fixedIds: () => new Set() },
    jobs: { stop: async () => {} },
    jobsRuntime: { clear: () => true, release: () => {} },
    logger: { warn() {} },
    explainSleep: async () => {},
    rebatchBatchIntervalMs: 100, rebatchBatchSize: 50, rebatchMaxCount: 0,
  };
  return { svc: createRebatchService(deps), rebatches };
};

await testAsync('P0-5 暂停后停止：置 done 必须清 paused（否则 start/resume 三向死锁）', async () => {
  const entry = pausedEntry();
  const { svc } = makeService(entry);
  const out = await svc.stopRebatch({ accountId: 'a', reason: '用户停止' });
  equal(out.ok, true);
  equal(entry.done, true);
  equal(entry.paused, false, '停止置 done 后仍留 paused=true');
});

await testAsync('P0-5 done 优先判别：历史 done+paused 条目的视图仍是「已停止」', async () => {
  const entry = { ...pausedEntry(), done: true, paused: true };
  const { svc } = makeService(entry);
  const view = svc.rebatchView('a');
  equal(view.status, JOB_STATUS.STOPPED, '视图应先判 done，不该显示已暂停');
  equal(view.statusText, '已停止');
});

await testAsync('P0-5 停止后视图不再显示暂停（端到端：stopRebatch → rebatchView）', async () => {
  const entry = pausedEntry();
  const { svc } = makeService(entry);
  await svc.stopRebatch({ accountId: 'a', reason: '用户停止' });
  const view = svc.rebatchView('a');
  equal(view.status, JOB_STATUS.STOPPED);
  equal(view.paused, false);
});

await testAsync('N-2 失效停线：stopRebatchOffline 置 done 时也必须清 paused', async () => {
  const entry = pausedEntry();
  const calls = { stopped: 0 };
  await stopRebatchOffline(
    {
      entry,
      jobView: () => ({ status: JOB_STATUS.PAUSED }),
      jobsRuntime: { clear: () => true, release: () => {} },
      jobs: { stop: async () => { calls.stopped += 1; } },
      emit: () => {},
      view: () => ({ status: 'stopped' }),
    },
    'a', '登录态已失效', 'session',
  );
  equal(entry.done, true);
  equal(entry.paused, false, 'stopRebatchOffline 置 done 后仍留 paused=true');
  equal(calls.stopped, 1, '台账未收口');
});

summary();
