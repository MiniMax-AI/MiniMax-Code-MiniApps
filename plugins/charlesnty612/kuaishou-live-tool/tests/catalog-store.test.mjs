// 本地库与固定区存储：幂等入库、固定区上限 150、删除/清空、授权搁置与放回队列。
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { CatalogStore, FIXED_MAX, SHELF_FAIL_LIMIT } from '../miniapp/node/lib/catalog-store.mjs';
import { testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-catalog-store-');
const ACC = '账号_10010001';

const item = (over = {}) => ({
  relItemId: '1001', title: '商品A', price: '10', seller: '店', commissionRate: '20',
  soldCount: '5', addedFrom: 'search', ...over,
});

const open = async (name = 'db') => {
  const dir = path.join(t.dir, name);
  await mkdir(dir, { recursive: true });
  const store = new CatalogStore({ file: path.join(dir, 'catalog.json') });
  await store.load();
  return { store, dir };
};

await testAsync('入库：首次新增', async () => {
  const { store } = await open('add');
  const r = await store.addLocal(ACC, item());
  equal(r, { added: true, reason: 'ok' });
  equal(store.listLocal(ACC).length, 1);
  equal(store.listLocal(ACC)[0].title, '商品A');
});

await testAsync('入库幂等：同一商品再入库不产生第二行', async () => {
  const { store } = await open('idempotent');
  await store.addLocal(ACC, item());
  const again = await store.addLocal(ACC, item({ title: '改过的标题' }));
  equal(again, { added: false, reason: 'exists' });
  equal(store.listLocal(ACC).length, 1);
  equal(store.listLocal(ACC)[0].title, '商品A', '已存在时不该覆盖既有行');
});

await testAsync('入库：月销量 0 的商品不入库', async () => {
  const { store } = await open('zero-sales');
  const r = await store.addLocal(ACC, item({ soldCount: '0' }));
  equal(r, { added: false, reason: 'zero_sales' });
  equal(store.listLocal(ACC).length, 0);
});

await testAsync('入库：平台占位符 "-" 视为零销量', async () => {
  const { store } = await open('dash-sales');
  equal((await store.addLocal(ACC, item({ soldCount: '-' }))).reason, 'zero_sales');
});

await testAsync('入库：缺销量字段是数据缺口，放行', async () => {
  const { store } = await open('missing-sales');
  const it = item();
  delete it.soldCount;
  equal((await store.addLocal(ACC, it)).added, true);
});

await testAsync('入库：空串月销量是数据缺口，不是 0 销量', async () => {
  const { store } = await open('empty-sales');
  const r = await store.addLocal(ACC, item({ soldCount: '' }));
  equal(r, { added: true, reason: 'ok' });
  equal(store.listLocal(ACC).length, 1);
});

await testAsync('入库：null / 空白月销量同样放行', async () => {
  const { store } = await open('null-sales');
  equal((await store.addLocal(ACC, item({ soldCount: null }))).reason, 'ok');
  equal((await store.addLocal(ACC, item({ relItemId: '1002', soldCount: '   ' }))).reason, 'ok');
});

await testAsync('批量入库：空串/null 月销量进 added，不进 zeroSales', async () => {
  const { store } = await open('empty-sales-many');
  const out = await store.addLocalMany(ACC, [item({ soldCount: '' }), item({ relItemId: '1002', soldCount: null })]);
  equal(out.added, ['1001', '1002']);
  equal(out.zeroSales, []);
});

await testAsync('入库：没有 relItemId 视为无效，不写脏数据', async () => {
  const { store } = await open('no-id');
  equal((await store.addLocal(ACC, { title: 'x' })).reason, 'invalid');
  equal(store.listLocal(ACC).length, 0);
});

await testAsync('批量入库：新增/已存在/零销量分桶统计', async () => {
  const { store } = await open('add-many');
  await store.addLocal(ACC, item({ relItemId: '2001' }));
  const out = await store.addLocalMany(ACC, [
    item({ relItemId: '2001' }),
    item({ relItemId: '2002' }),
    item({ relItemId: '2003', soldCount: '0' }),
    { title: '无 id' },
  ]);
  equal(out.added, ['2002']);
  equal(out.exists, ['2001']);
  equal(out.zeroSales, ['2003']);
  equal(out.invalid.length, 1);
  equal(store.listLocal(ACC).length, 2);
});

await testAsync('平台原始键名入库：标题/价格不落空', async () => {
  const { store } = await open('raw-shape');
  await store.addLocal(ACC, {
    relItemId: 3001, itemTitle: '原始形态商品', zkFinalPrice: '88.00', soldCountThirtyDays: '12',
  });
  const row = store.listLocal(ACC)[0];
  equal(row.title, '原始形态商品');
  equal(row.price, '88.00');
  equal(row.soldCount, '12');
});

await testAsync('持久化：重新打开文件仍能读到', async () => {
  const { store, dir } = await open('persist');
  await store.addLocal(ACC, item({ relItemId: '4001' }));
  const again = new CatalogStore({ file: path.join(dir, 'catalog.json') });
  await again.load();
  equal(again.listLocal(ACC).length, 1);
  equal(again.listLocal(ACC)[0].relItemId, '4001');
});

await testAsync('账号隔离：不同账号的本地库互不可见', async () => {
  const { store } = await open('isolate');
  await store.addLocal(ACC, item());
  equal(store.listLocal('账号_20020002').length, 0);
});

await testAsync('删除：只删指定商品', async () => {
  const { store } = await open('delete');
  await store.addLocalMany(ACC, [item({ relItemId: '1' }), item({ relItemId: '2' })]);
  const r = await store.deleteLocal(ACC, ['1']);
  equal(r.removed, 1);
  equal(store.listLocal(ACC).map((x) => x.relItemId), ['2']);
  equal((await store.deleteLocal(ACC, ['不存在'])).removed, 0);
});

await testAsync('清空：返回删除条数并置空', async () => {
  const { store } = await open('clear');
  await store.addLocalMany(ACC, [item({ relItemId: '1' }), item({ relItemId: '2' }), item({ relItemId: '3' })]);
  equal((await store.clearLocal(ACC)).removed, 3);
  equal(store.listLocal(ACC).length, 0);
  equal((await store.clearLocal(ACC)).removed, 0);
});

await testAsync('固定区：上限 150 生效，超出的不写入', async () => {
  const { store } = await open('fixed-max');
  for (let i = 0; i < FIXED_MAX; i += 1) {
    const r = await store.addFixed(ACC, { relItemId: String(500000 + i), title: 't' + i });
    equal(r.reason, 'ok');
  }
  equal(store.fixedCount(ACC), FIXED_MAX);
  const over = await store.addFixed(ACC, { relItemId: '999999', title: '超出' });
  equal(over, { added: false, reason: 'full' });
  equal(store.fixedCount(ACC), FIXED_MAX);
});

await testAsync('固定区：满了以后已存在的商品仍算"已存在"而不是"满"', async () => {
  const { store } = await open('fixed-max-exists');
  for (let i = 0; i < FIXED_MAX; i += 1) await store.addFixed(ACC, { relItemId: String(600000 + i) });
  const dup = await store.addFixed(ACC, { relItemId: '600000' });
  equal(dup.reason, 'exists');
  equal(dup.added, false);
});

await testAsync('固定区：重复添加幂等', async () => {
  const { store } = await open('fixed-dup');
  equal((await store.addFixed(ACC, { relItemId: '7001' })).added, true);
  equal((await store.addFixed(ACC, { relItemId: '7001' })).reason, 'exists');
  equal(store.fixedCount(ACC), 1);
});

await testAsync('固定区：删除与无 id 拒绝', async () => {
  const { store } = await open('fixed-delete');
  await store.addFixed(ACC, { relItemId: '8001' });
  await store.addFixed(ACC, { relItemId: '8002' });
  equal((await store.deleteFixed(ACC, ['8001'])).removed, 1);
  equal(store.fixedCount(ACC), 1);
  equal((await store.addFixed(ACC, { relItemId: '  ' })).reason, 'invalid');
});

await testAsync('授权搁置：标记后 shelfFails 到上限，放回队列后双清', async () => {
  const { store } = await open('auth');
  await store.addLocal(ACC, item({ relItemId: '9001', soldCount: '9' }));
  const marked = await store.markAuthBlocked(ACC, ['9001']);
  equal(marked.updated, 1);
  let row = store.listLocal(ACC)[0];
  equal(row.authBlocked, 1);
  equal(row.shelfFails, SHELF_FAIL_LIMIT);

  const back = await store.clearAuthBlock(ACC, ['9001']);
  equal(back.updated, 1);
  row = store.listLocal(ACC)[0];
  equal(row.authBlocked, 0);
  equal(row.shelfFails, 0);
});

await testAsync('授权搁置：不存在的 id 报 missing，不静默成功', async () => {
  const { store } = await open('auth-missing');
  const r = await store.markAuthBlocked(ACC, ['不存在']);
  equal(r.updated, 0);
  equal(r.missing, ['不存在']);
  const r2 = await store.clearAuthBlock(ACC, ['不存在']);
  equal(r2.updated, 0);
  equal(r2.missing, ['不存在']);
});

await testAsync('快照：计数与上限一起给出，界面不用自己算', async () => {
  const { store } = await open('snapshot');
  await store.addLocalMany(ACC, [item({ relItemId: '1' }), item({ relItemId: '2' })]);
  await store.markAuthBlocked(ACC, ['1']);
  await store.addFixed(ACC, { relItemId: '2' });
  const snap = store.snapshot(ACC);
  equal(snap.counts.local, 2);
  equal(snap.counts.fixed, 1);
  equal(snap.counts.authBlocked, 1);
  equal(snap.limits.fixedMax, FIXED_MAX);
  assert(Array.isArray(snap.local) && Array.isArray(snap.fixed), '快照缺少列表');
});

await testAsync('文件损坏：备份原文件并按空库启动，不假装数据还在', async () => {
  const dir = path.join(t.dir, 'corrupt');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'catalog.json');
  await writeFile(file, '{ 这不是 JSON', 'utf8');
  const store = new CatalogStore({ file });
  await store.load();
  equal(store.corrupt, true);
  equal(store.listLocal(ACC).length, 0);
  const raw = await readFile(file, 'utf8').catch(() => '');
  equal(raw, '', '损坏文件应被改名备份，而不是留在原处');
});

summary();
t.cleanup();
