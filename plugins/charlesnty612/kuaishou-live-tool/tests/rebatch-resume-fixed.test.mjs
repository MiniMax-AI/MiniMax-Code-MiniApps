// P1-11：换车恢复必须用实时固定区（暂停期间用户改了固定区，对账不能按旧值）。
import { createRebatchService } from '../miniapp/node/lib/services/rebatch.mjs';
import { JOB_STATUS } from '../miniapp/node/lib/jobs.mjs';
import { ok } from '../miniapp/node/lib/result.mjs';
import { testAsync, equal, summary } from './_harness.mjs';

const makeClient = () => ({
  async waitOnSale() { return ok({ result: 1, data: { liveStreamId: 9001 } }); },
  async onsale() {
    return ok({ result: 1, data: { commodityCardList: [100, 200, 300].map((id) => ({
      commodityId: id, dataIndexAreaList: [{ key: '成交/库存', value: '0/5000' }],
    })) } });
  },
});

await testAsync('P1-11 暂停期间改了固定区：恢复对账与落盘都用最新固定区', async () => {
  const cursor = {
    liveStreamId: 9001,
    plan: { evict: [100], add: [400] }, evictCursor: 0, addCursor: 0,
    evicted: [], added: [], failed: [], cur: [100, 200, 300],
    fixedIds: [],  // 旧游标：暂停时 100 还不是固定商品
    batchSize: 50, batchIntervalMs: 0,
  };
  const entry = { cursor, paused: true, done: false, released: true, taskId: 'rb-1', record: {} };
  const rebatches = new Map([['a', entry]]);
  const deps = {
    requireAccount: (id) => ({ id: String(id) }),
    cookiesFor: async () => ({}),
    ensureLiveId: async () => ({ id: 9001 }),
    log: async () => {},
    emit: () => {},
    clientFactory: () => makeClient(),
    jobView: () => ({ status: JOB_STATUS.PAUSED, cursor }),
    now: () => 1000,
    rebatchEntry: (id) => rebatches.get(String(id)) || null,
    rebatches,
    catalog: { fixedIds: () => new Set([100]), listLocal: () => [] },
    jobs: { stop: async () => {} },
    jobsRuntime: {
      pause: async () => {},
      claim: () => ({ taskId: 'rb-2', record: { accountId: 'a' } }),
      clear: () => true,
      release: () => true,
      sync: async () => {},
      schedule: () => true,
    },
    logger: { warn() {} },
    explainSleep: async () => {},
    rebatchBatchIntervalMs: 0, rebatchBatchSize: 50, rebatchMaxCount: 0,
  };
  const svc = createRebatchService(deps);
  const out = await svc.resumeRebatch({ accountId: 'a' });
  equal(out.ok, true, '恢复失败：' + (out.error && out.error.message));
  const rebuilt = rebatches.get('a').cursor;
  equal(rebuilt.fixedIds, [100], '落盘的固定区仍是暂停期间的旧值');
  equal(rebuilt.plan.evict, [200], '对账没按最新固定区重建：100 已固定却仍在下车计划里');
});

summary();
