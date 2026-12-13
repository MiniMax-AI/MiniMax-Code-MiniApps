// I3 统计：本轮 vs 累计 vs 讲解次数，跨重启保留。
import path from 'node:path';
import { StatsStore } from '../miniapp/node/lib/stats.mjs';
import { testAsync, assert, equal, throws, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-stats-');

await testAsync('上车计数：本轮与累计同时增加', async () => {
  const file = path.join(t.dir, 'stats.json');
  const s = new StatsStore({ file });
  await s.load();
  await s.cartAdded('账号_AAAA0001', 2);
  const snap = s.snapshot('账号_AAAA0001');
  equal(snap.roundCarted, 2);
  equal(snap.totalCarted, 2);
});

await testAsync('新一轮：本轮清零，累计保留', async () => {
  const file = path.join(t.dir, 'round.json');
  const s = new StatsStore({ file });
  await s.load();
  await s.cartAdded('账号_BBBB0002', 3);
  const after = await s.startRound('账号_BBBB0002');
  equal(after.roundCarted, 0);
  equal(after.totalCarted, 3);
  assert(after.roundStartedAt > 0, '没有记录本轮开始时间');
  await s.cartAdded('账号_BBBB0002', 1);
  const final = s.snapshot('账号_BBBB0002');
  equal(final.roundCarted, 1);
  equal(final.totalCarted, 4);
});

await testAsync('讲解次数：按商品累计并排序', async () => {
  const file = path.join(t.dir, 'explain.json');
  const s = new StatsStore({ file });
  await s.load();
  await s.explained('账号_CCCC0003', 'item-1');
  await s.explained('账号_CCCC0003', 'item-1');
  await s.explained('账号_CCCC0003', 'item-2');
  const snap = s.snapshot('账号_CCCC0003');
  equal(snap.explainedTotal, 3);
  equal(snap.explainedItems, 2);
  equal(snap.explainedTop[0], { id: 'item-1', count: 2 });
});

await testAsync('讲解：缺少商品 ID 直接拒绝（不产生无主计数）', async () => {
  const s = new StatsStore({ file: path.join(t.dir, 'bad.json') });
  await s.load();
  let threw = null;
  try { await s.explained('账号_DDDD0004', ''); } catch (e) { threw = e; }
  assert(threw && /itemId/.test(threw.message), '没有拒绝空商品 ID');
});

await testAsync('持久化：新实例读回同一份计数', async () => {
  const file = path.join(t.dir, 'persist.json');
  const a = new StatsStore({ file });
  await a.load();
  await a.cartAdded('账号_EEEE0005', 2);
  await a.explained('账号_EEEE0005', 'x');
  const b = new StatsStore({ file });
  await b.load();
  const snap = b.snapshot('账号_EEEE0005');
  equal(snap.totalCarted, 2);
  equal(snap.explainedTotal, 1);
});

await testAsync('账号隔离：一个账号的计数不影响另一个', async () => {
  const s = new StatsStore({ file: path.join(t.dir, 'isolate.json') });
  await s.load();
  await s.cartAdded('账号_FFFF0006', 5);
  const other = s.snapshot('账号_GGGG0007');
  equal(other.totalCarted, 0);
});

summary();
t.cleanup();
