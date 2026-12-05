// 换车「硬步数兜底」分支：正常跑不到，只有异常往复才会触顶。
//
// 为什么单独立一份：批八纯搬迁时，这条分支的文案被静默改写成「已下 / 已上」，
// 而当时全量 905 项全绿 —— 因为没有一条用例走到过这里。本文件把触顶返回体的
// 每个字段（action / stop / phase / stopReason / message / cursor.stopText /
// cursor.progress.text）按当前生产值逐字钉住，并额外要求「触顶一个写车请求都不发」。
//
// 断言口径：期望串是手写的字面量，不用 rebatchProgress / stoppedAt 现算现比 ——
// 否则被测函数改写文案时，期望值会跟着一起变，等于没测。
import { runRebatchStep } from '../miniapp/node/lib/rebatch-service.mjs';
import { emptyRebatchCursor, withRebatchPlan } from '../miniapp/node/lib/rebatch.mjs';
import { testAsync, equal, summary } from './_harness.mjs';

const ids = (from, n) => Array.from({ length: n }, (_, i) => from + i);

/** 平台替身：任何一次读车/写车都算错 —— 触顶分支必须在发请求之前就返回。 */
const forbiddenClient = () => {
  const calls = { reads: 0, writes: 0 };
  return {
    calls,
    async onsale() { calls.reads += 1; throw new Error('硬步数兜底不应读车'); },
    async cartModify() { calls.writes += 1; throw new Error('硬步数兜底不应写车'); },
  };
};

/** 造一个「已经跑过几步、还剩工作」的游标（剩余工作是触顶分支的前提：plan 没做完）。 */
const cursorFor = ({
  evict, add, cur = [], evicted = [], added = [],
  step, hardStepCap, evictCursor = 0, addCursor = 0, batchSize = 50,
}) => {
  const base = emptyRebatchCursor({ liveStreamId: 9001, batchSize, batchIntervalMs: 0 });
  base.cur = cur.slice();
  const c = withRebatchPlan(base, { evict, add }, { at: 1 });
  c.batchIntervalMs = 0;
  c.evicted = evicted.slice();
  c.added = added.slice();
  c.step = step;
  c.hardStepCap = hardStepCap;
  c.evictCursor = evictCursor;
  c.addCursor = addCursor;
  return c;
};

// ---------------------------------------------------------------------------
// 组合一：step 恰好等于上限（2 / 2）
// ---------------------------------------------------------------------------
await testAsync('触顶（step 2 = 上限 2）：六个字段逐字、且一个写车请求都不发', async () => {
  const client = forbiddenClient();
  const logs = [];
  const cursor = cursorFor({
    evict: ids(100, 20), add: ids(200, 20),
    cur: ids(110, 10), evicted: ids(100, 10), added: ids(200, 10),
    step: 2, hardStepCap: 2, evictCursor: 0, addCursor: 0, batchSize: 10,
  });
  const out = await runRebatchStep({
    client, liveStreamId: 9001, cursor, sleep: async () => {},
    log: (kind, message, fields) => logs.push([kind, message, fields]),
  });

  const TEXT = '步数达到上限（2），停止换车；已下车 10 / 已上车 10';
  equal(out.action, 'stopped');
  equal(out.stop, true);
  equal(out.stopReason, 'hard_cap');
  equal(out.cursor.stopText, TEXT);
  equal(out.message, TEXT);
  equal(out.cursor.phase, 'stopped');
  equal(out.cursor.step, 2, '触顶不推进 step（它是「停下」不是「走了一步」）');
  equal(out.cursor.hardStepCap, 2);
  equal(out.cursor.progress.text,
    '整批换车中途停止，停在计划第 21 件（共 60 件），剩余 40 件；已下车 10 件 / 已上车 10 件；原因：' + TEXT);

  // 触顶必须留痕，且留的就是同一句话。
  equal(logs, [['rebatch_hard_cap', TEXT, { step: 2 }]]);
  equal(out.writeCalls, 0, '触顶后不许再发写车请求');
  equal(client.calls.writes, 0, '触顶必须在「发写请求」之前返回');
  equal(client.calls.reads, 0, '也不该为了让文案好看去读车');
  equal(out.addedIds, []);
  equal(out.notOnShelfIds, []);
});

// ---------------------------------------------------------------------------
// 组合二：已下车比已上车多一件（进度串要带出「只下车未上车」那段）
// ---------------------------------------------------------------------------
await testAsync('触顶（step 7 = 上限 7，异侧差一件）：文案与进度串逐字', async () => {
  const client = forbiddenClient();
  const cursor = cursorFor({
    evict: ids(100, 4), add: ids(200, 5),
    cur: [103], evicted: ids(100, 3), added: ids(200, 2),
    step: 7, hardStepCap: 7, evictCursor: 3, addCursor: 2, batchSize: 50,
  });
  const out = await runRebatchStep({
    client, liveStreamId: 9001, cursor, sleep: async () => {},
  });

  const TEXT = '步数达到上限（7），停止换车；已下车 3 / 已上车 2';
  equal(out.action, 'stopped');
  equal(out.stop, true);
  equal(out.stopReason, 'hard_cap');
  equal(out.cursor.stopText, TEXT);
  equal(out.message, TEXT);
  equal(out.cursor.phase, 'stopped');
  equal(out.cursor.progress.text,
    '整批换车中途停止，停在计划第 6 件（共 9 件），剩余 4 件；已下车 3 件 / 已上车 2 件'
    + '，其中 1 件只下车未上车（车比开始时少 1 件）；原因：' + TEXT);
  equal(client.calls.writes, 0);
  equal(client.calls.reads, 0);
});

// ---------------------------------------------------------------------------
// 组合三：step 已越过上限（12 > 11）也必须停 —— 判据是「大于等于」，不是「等于」
// ---------------------------------------------------------------------------
await testAsync('触顶（step 12 > 上限 11）：越过上限同样停，措辞不变', async () => {
  const client = forbiddenClient();
  const cursor = cursorFor({
    evict: [100, 101], add: [200, 201],
    cur: [101], evicted: [100], added: [200],
    step: 12, hardStepCap: 11, evictCursor: 1, addCursor: 1, batchSize: 1,
  });
  const out = await runRebatchStep({
    client, liveStreamId: 9001, cursor, sleep: async () => {},
  });

  const TEXT = '步数达到上限（11），停止换车；已下车 1 / 已上车 1';
  equal(out.action, 'stopped');
  equal(out.stop, true);
  equal(out.stopReason, 'hard_cap');
  equal(out.cursor.stopText, TEXT);
  equal(out.message, TEXT);
  equal(out.cursor.progress.text,
    '整批换车中途停止，停在计划第 3 件（共 4 件），剩余 2 件；已下车 1 件 / 已上车 1 件；原因：' + TEXT);
  equal(client.calls.writes, 0);
  equal(client.calls.reads, 0);
});

summary();
