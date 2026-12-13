// P1-36：商品库「添加固定商品」遇到服务端中止分支时，不得清空视图、不得清掉用户输入。
import { createClientEnv, flush } from './_client-vm.mjs';
import { testAsync, assert, equal, summary } from './_harness.mjs';

async function setupFixed(payload) {
  const env = createClientEnv({
    route: (url) => (url.startsWith('/api/catalog/fixed/add') ? payload : { ok: true, data: {} }),
  });
  await flush();
  env.probe.catalog.account = '1';
  env.probe.catalog.view = { fixed: [{ relItemId: '1', title: '已固定商品' }], local: [] };
  env.el('fixed-id').value = '12345';
  env.fire('btn-fixed-add', 'click');
  await flush(24);
  return env;
}

await testAsync('P1-36 添加固定商品遇 stopped：保留输入、保留视图、提示中止原因', async () => {
  const env = await setupFixed({ ok: true, data: { stopped: true, message: '已停止' } });
  equal(env.el('fixed-id').value, '12345', '中止时不能清掉用户输入的 ID');
  assert(env.probe.catalog.view, '视图被清成了 undefined');
  equal(env.probe.catalog.view.fixed.length, 1, '中止时商品库表格不能被清空');
  assert(env.el('toast').textContent.includes('已停止'), '要提示中止原因：' + env.el('toast').textContent);
});

await testAsync('P1-36 响应缺 catalog 字段：也不许把视图抹成 undefined', async () => {
  const env = await setupFixed({ ok: true, data: { message: '没有找到这个商品', added: false } });
  assert(env.probe.catalog.view, '缺 catalog 的响应把视图清空了');
  equal(env.probe.catalog.view.fixed.length, 1, '原有固定商品不能被清掉');
  assert(env.el('toast').textContent.includes('没有找到这个商品'), '服务端提示要原样展示');
});

// ---------- P1-37：商品库切号隔离 ----------

await testAsync('P1-37 切号后旧账号的 catalog 响应被丢弃', async () => {
  let releaseA = null;
  const gateA = new Promise((r) => { releaseA = r; });
  const env = createClientEnv({
    route: async (url) => {
      if (url.startsWith('/api/catalog?account=A')) { await gateA; return { ok: true, data: { tag: 'A', fixed: [], local: [] } }; }
      if (url.startsWith('/api/catalog?account=B')) return { ok: true, data: { tag: 'B', fixed: [], local: [] } };
      return { ok: true, data: {} };
    },
  });
  await flush();
  // 先请求 A（挂住），再切到 B，最后放行 A——A 的响应必须被丢弃。
  env.el('cat-account').value = 'A';
  env.fire('cat-account', 'change');
  await flush();
  env.el('cat-account').value = 'B';
  env.fire('cat-account', 'change');
  await flush();
  releaseA();
  await flush(24);
  equal(env.probe.catalog.account, 'B');
  assert(env.probe.catalog.view, '视图不应为空');
  equal(env.probe.catalog.view.tag, 'B', '旧账号的响应覆盖了新账号视图');
});

await testAsync('P1-37 切号清理：取消全选并清空导入结果与重试提示', async () => {
  const env = createClientEnv();
  await flush();
  env.el('cat-account').value = 'A';
  env.el('cat-select-all').checked = true;
  env.el('import-status').textContent = '上次导入：新增 3 条';
  env.el('import-result').innerHTML = '<li>商品 1</li>';
  env.el('import-result').classList.remove('hidden');
  env.el('retry-note').textContent = '上次重试失败 2 条';
  env.el('retry-note').classList.remove('hidden');

  env.el('cat-account').value = 'B';
  env.fire('cat-account', 'change');
  await flush();

  equal(env.el('cat-select-all').checked, false, '切号必须取消全选');
  equal(env.el('import-status').textContent, '', '切号必须清空导入状态');
  equal(env.el('import-result').innerHTML, '', '切号必须清空导入结果列表');
  equal(env.el('import-result').classList.contains('hidden'), true, '导入结果列表要收起来');
  equal(env.el('retry-note').textContent, '', '切号必须清空重试提示');
  equal(env.el('retry-note').classList.contains('hidden'), true, '重试提示要收起来');
});

await testAsync('P1-37 切号后旧账号的搜索结果不写进新账号', async () => {
  let releaseSearch = null;
  const gateSearch = new Promise((r) => { releaseSearch = r; });
  const env = createClientEnv({
    route: async (url, init) => {
      if (url.startsWith('/api/catalog/search')) {
        const body = JSON.parse(init.body || '{}');
        if (body.accountId === 'A') {
          await gateSearch;
          return { ok: true, data: { items: [{ relItemId: 'a1', title: 'A 的商品' }], hasMore: false, nextCursor: 0 } };
        }
        return { ok: true, data: { items: [{ relItemId: 'b1', title: 'B 的商品' }], hasMore: false, nextCursor: 0 } };
      }
      if (url.startsWith('/api/catalog?account=')) return { ok: true, data: { fixed: [], local: [] } };
      return { ok: true, data: {} };
    },
  });
  await flush();
  env.el('cat-account').value = 'A';
  env.fire('cat-account', 'change');
  await flush();
  env.el('cat-keyword').value = '口红';
  env.fire('btn-cat-search', 'click');
  await flush();
  // 搜索在飞时切到 B，再放行 A 的响应
  env.el('cat-account').value = 'B';
  env.fire('cat-account', 'change');
  await flush();
  releaseSearch();
  await flush(40);
  const ids = (env.probe.catalog.results || []).map((x) => x.relItemId);
  assert(!ids.includes('a1'), '旧账号的搜索结果被写进了新账号：' + JSON.stringify(ids));
  // 状态行是用户直接看到的：旧账号的「搜索完成」不许写到新账号头上。
  assert(!env.el('cat-status').textContent.includes('搜索完成'), '旧账号的搜索状态写到了新账号：' + env.el('cat-status').textContent);
});

await testAsync('P1-37 切号后旧账号的本地筛选结果不写进新账号', async () => {
  let releaseRefine = null;
  const gate = new Promise((r) => { releaseRefine = r; });
  const env = createClientEnv({
    route: async (url) => {
      if (url.startsWith('/api/catalog/refine')) {
        await gate;
        return { ok: true, data: { items: [{ relItemId: 'a9', title: 'A 筛选结果' }], shown: 1, total: 1 } };
      }
      if (url.startsWith('/api/catalog?account=')) return { ok: true, data: { fixed: [], local: [] } };
      return { ok: true, data: {} };
    },
  });
  await flush();
  env.probe.catalog.account = 'A';
  env.probe.catalog.searchedKeyword = '口红';
  env.probe.catalog.results = [{ relItemId: 'keep', title: '原结果' }];
  env.fire('btn-cat-refine', 'click');
  await flush();
  env.probe.catalog.account = 'B';
  releaseRefine();
  await flush(24);
  const ids = (env.probe.catalog.results || []).map((x) => x.relItemId);
  assert(!ids.includes('a9'), '旧账号的筛选结果被写进了新账号：' + JSON.stringify(ids));
});

// ---------- P2-12：搜索中止文案 / 本地筛选后重置全选 ----------

await testAsync('P2-12 搜索被中止：状态行换成中止文案，不再停在「正在搜索…」', async () => {
  const env = createClientEnv({
    route: (url) => {
      if (url.startsWith('/api/catalog/search')) return { ok: true, data: { stopped: true, message: '已停止搜索' } };
      if (url.startsWith('/api/catalog?account=')) return { ok: true, data: { fixed: [], local: [] } };
      return { ok: true, data: {} };
    },
  });
  await flush();
  env.probe.catalog.account = '1';
  env.el('cat-keyword').value = '口红';
  env.fire('btn-cat-search', 'click');
  await flush(24);
  const status = env.el('cat-status').textContent;
  equal(status, '已停止搜索', '中止后状态行要写中止原因');
  assert(!status.includes('正在搜索'), '不能继续停在「正在搜索」：' + status);
});

await testAsync('P2-12 本地筛选后：取消全选并刷新选中统计', async () => {
  const env = createClientEnv({
    route: (url) => {
      if (url.startsWith('/api/catalog/refine')) {
        return { ok: true, data: { items: [{ relItemId: '1', title: '商品1' }], shown: 1, total: 1 } };
      }
      if (url.startsWith('/api/catalog?account=')) return { ok: true, data: { fixed: [], local: [] } };
      return { ok: true, data: {} };
    },
  });
  await flush();
  env.probe.catalog.account = '1';
  env.probe.catalog.searchedKeyword = '口红';
  env.probe.catalog.results = [{ relItemId: '9', title: '旧结果' }];
  env.probe.catalog.picked.add('9');
  env.el('cat-select-all').checked = true;
  env.fire('btn-cat-refine', 'click');
  await flush(24);
  equal(env.el('cat-select-all').checked, false, '筛选后全选框必须取消');
  equal(env.probe.catalog.results.length, 1, '筛选后应展示服务端返回的筛选结果');
  equal(env.probe.catalog.results[0].relItemId, '1', '应保留筛选后的商品');
});

await testAsync('P2-12/R2-P0-9 精调后：展示筛选结果、游标归零、禁用加载更多并清空旧搜索条件', async () => {
  const env = createClientEnv({
    route: (url) => {
      if (url.startsWith('/api/catalog/refine')) {
        return { ok: true, data: { items: [{ relItemId: '1', title: '商品1' }], shown: 1, total: 3 } };
      }
      if (url.startsWith('/api/catalog?account=')) return { ok: true, data: { fixed: [], local: [] } };
      return { ok: true, data: {} };
    },
  });
  await flush();
  env.probe.catalog.account = '1';
  env.probe.catalog.searchedKeyword = '口红';
  env.probe.catalog.results = [{ relItemId: '9', title: '旧结果' }];
  env.probe.catalog.picked.add('9');
  env.probe.catalog.cursor = 5;
  env.probe.catalog.hasMore = true;
  env.probe.catalog.params = { keyword: '旧词' };
  env.el('btn-cat-more').disabled = false;
  env.el('cat-keyword').value = '口红';

  env.fire('btn-cat-refine', 'click');
  await flush(24);
  equal(env.probe.catalog.results.length, 1, '精调后应保留筛选结果');
  equal(env.probe.catalog.cursor, 0, '游标必须归零（旧游标已失效）');
  equal(env.probe.catalog.hasMore, false, '本地筛选后禁用翻旧游标');
  equal(env.probe.catalog.params, null, '旧搜索条件必须清空');
  equal(env.el('btn-cat-more').disabled, true, '「加载更多」按钮必须禁用');
});

summary();
