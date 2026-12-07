// 前端行为测试：在 vm 沙箱里真正执行拼接后的前端源码，驱动交互并断言可见副作用。
// 静态正则测试只能证明「文案在源码里」，这类测试证明「点了按钮真的会发请求/刷新」。
import { test, testAsync, assert, equal, summary } from './_harness.mjs';
import { createClientEnv, flush } from './_client-vm.mjs';
import { clientSource } from './_client-source.mjs'; // 取法：前端已拆片，改从拼接源读取

const LOCAL_ROWS = [
  { relItemId: 101, title: '商品101', soldCount: '9' },
  { relItemId: 102, title: '商品102', soldCount: '9' },
];

const stateData = {
  accounts: [{ id: 'a1', nickname: '店A', status: 'online' }, { id: 'a2', nickname: '店B', status: 'online' }],
  live: {}, rotation: {}, rebatch:{}, stock: {}, jobs: [],
  fieldMsgs: {
    a1: [{ id: 'f1', content: 'A账号的场控文案', enabled: 1, sort: 1 }],
    a2: [{ id: 'f2', content: 'B账号的场控文案', enabled: 1, sort: 1 }],
  },
  replyKeywords: {}, danmaku: {}, shelfOwner: {},
};

function makeRoute(overrides = {}) {
  return (url, init) => {
    const path = url.split('?')[0];
    if (path === '/api/state') return { ok: true, data: stateData };
    if (path === '/api/logs') return { ok: true, data: { rows: [], stats: {} } };
    // 本地库由服务端下发：测试不手工改 catalog.view，避免与 loadCatalog 的异步落定竞态。
    if (path === '/api/catalog') return { ok: true, data: { local: LOCAL_ROWS, fixed: [], counts: { local: LOCAL_ROWS.length } } };
    if (overrides[path]) return overrides[path](init);
    return { ok: true, data: {} };
  };
}

async function envWith(overrides = {}) {
  const env = createClientEnv({ route: makeRoute(overrides), confirm: () => true });
  await flush(40); // 等首轮 loadState/loadCatalog 落定，避免与后续交互竞态
  env.probe.live.account = 'a1';
  env.probe.catalog.account = 'a1';
  env.fetchCalls.length = 0;
  return env;
}

// ---------------------------------------------------------------------------
// P1-6：写后自动读车不能被 busy 锁挡住
// ---------------------------------------------------------------------------
await testAsync('P1-6 addPickToCart 写完车后确实发出读车请求，且不误弹 busy 提示', async () => {
  const env = await envWith({
    '/api/cart/add': () => ({ ok: true, data: { ok: true, outcome: 'ok', added: 1, ids: [101], message: '上车 +1 件' } }),
    '/api/cart': () => ({ ok: true, data: { ok: true, items: [{ relItemId: 101, sold: 0, title: '商品101' }] } }),
  });
  env.probe.catalog.localPicked.add('101');
  await env.probe.addPickToCart();
  await flush();
  const reads = env.calls('/api/cart?');
  assert(reads.length >= 1, '写车后没有发出 /api/cart 读车请求（实际 ' + reads.length + ' 次）');
  assert(!env.el('toast').textContent.includes('上一个操作还没结束'), '写后自动读车被 busy 锁误挡：' + env.el('toast').textContent);
});

await testAsync('P1-6 removePickFromCart 写完车后确实发出读车请求', async () => {
  const env = await envWith({
    '/api/cart/remove': () => ({ ok: true, data: { ok: true, outcome: 'ok', removed: 1, ids: [], message: '下车 1 件' } }),
    '/api/cart': () => ({ ok: true, data: { ok: true, items: [] } }),
  });
  env.probe.live.cartPicked.add('101');
  await env.probe.removePickFromCart();
  await flush();
  assert(env.calls('/api/cart?').length >= 1, '下车后没有发出读车请求');
  assert(!env.el('toast').textContent.includes('上一个操作还没结束'), '下车后被 busy 锁误挡');
});

await testAsync('P1-6 settleCart(false) 结算后确实发出读车请求', async () => {
  const env = await envWith({
    '/api/cart/settle': () => ({ ok: true, data: { ok: true, message: '结算完成', plan: { upgrade: [], remove: [], unknown: [] } } }),
    '/api/cart': () => ({ ok: true, data: { ok: true, items: [] } }),
  });
  await env.probe.settleCart(false);
  await flush();
  assert(env.calls('/api/cart?').length >= 1, '结算后没有发出读车请求');
  assert(!env.el('toast').textContent.includes('上一个操作还没结束'), '结算后被 busy 锁误挡');
});

// ---------------------------------------------------------------------------
// P2-11：读车后必须裁剪 cartPicked 里的残留 ID
// ---------------------------------------------------------------------------
await testAsync('P2-11 读车后 cartPicked 自动裁掉已不在车上的商品', async () => {
  const env = await envWith({
    '/api/cart': () => ({ ok: true, data: { ok: true, items: [{ relItemId: 102, sold: 0, title: '商品102' }] } }),
  });
  env.probe.live.cartPicked.add('101');
  env.probe.live.cartPicked.add('102');
  await env.probe.readCartNow();
  await flush();
  const picked = [...env.probe.live.cartPicked];
  assert(!picked.includes('101'), '已不在车上的 101 没有被裁掉（残留：' + JSON.stringify(picked) + '）');
  assert(picked.includes('102'), '仍在车上的 102 被误裁掉了');
});

await testAsync('P2-11 读车失败时不裁剪 cartPicked（读不到 ≠ 都没了）', async () => {
  const env = await envWith({
    '/api/cart': () => ({ ok: true, data: { ok: false, reason: '读不到车况' } }),
  });
  env.probe.live.cartPicked.add('101');
  await env.probe.readCartNow();
  await flush();
  assert(env.probe.live.cartPicked.has('101'), '读车失败时不该清掉勾选状态');
});

// ---------------------------------------------------------------------------
// P1-8：本地库账号与中控账号不一致时，禁止跨账号写，并防止视图污染
// ---------------------------------------------------------------------------
await testAsync('P1-8 选品账号与中控账号不一致时 shelveSelected 不发写请求并给出提示', async () => {
  const env = await envWith({
    '/api/cart/shelve': () => ({ ok: true, data: { rows: [], succeeded: 1, failed: 0, unknown: 0, message: '上架完成' } }),
  });
  env.probe.catalog.account = 'a1';
  env.probe.live.account = 'a2'; // 中控切到了另一个账号
  env.probe.catalog.localPicked.add('101');
  await env.probe.shelveSelected();
  await flush();
  equal(env.calls('/api/cart/shelve').length, 0, '账号不一致时仍然发了上架写请求');
  assert(env.el('toast').textContent.includes('不一致'), '缺少账号不一致的可执行提示：' + env.el('toast').textContent);
});

await testAsync('P1-8 选品账号与中控账号不一致时 addPickToCart 不发写请求并给出提示', async () => {
  const env = await envWith({
    '/api/cart/add': () => ({ ok: true, data: { ok: true, outcome: 'ok', added: 1, ids: [101], message: '上车 +1 件' } }),
  });
  env.probe.catalog.account = 'a1';
  env.probe.live.account = 'a2';
  env.probe.catalog.localPicked.add('101');
  await env.probe.addPickToCart();
  await flush();
  equal(env.calls('/api/cart/add').length, 0, '账号不一致时仍然发了上车写请求');
  assert(env.el('toast').textContent.includes('不一致'), '缺少账号不一致的可执行提示：' + env.el('toast').textContent);
});

await testAsync('P1-8 账号一致时照常写车（不误拦）', async () => {
  const env = await envWith({
    '/api/cart/add': () => ({ ok: true, data: { ok: true, outcome: 'ok', added: 1, ids: [101], message: '上车 +1 件' } }),
    '/api/cart': () => ({ ok: true, data: { ok: true, items: [{ relItemId: 101, sold: 0, title: '商品101' }] } }),
  });
  env.probe.catalog.account = 'a1';
  env.probe.live.account = 'a1';
  env.probe.catalog.localPicked.add('101');
  await env.probe.addPickToCart();
  await flush();
  equal(env.calls('/api/cart/add').length, 1, '账号一致时不该被拦下');
});

await testAsync('P1-8 响应里的 accountId 与本地库账号不符时不覆写 catalog.view', async () => {
  const env = await envWith({
    '/api/cart/shelve': () => ({ ok: true, data: { rows: [], succeeded: 1, failed: 0, unknown: 0, message: '上架完成', accountId: 'a2', catalog: { local: [{ relItemId: 999, title: '别的账号的商品' }] } } }),
  });
  env.probe.catalog.account = 'a1';
  env.probe.live.account = 'a1';
  env.probe.catalog.localPicked.add('101');
  const before = env.probe.catalog.view;
  await env.probe.shelveSelected();
  await flush();
  equal(env.probe.catalog.view, before, '别人的账号视图被覆写到了本地库视图上');
});

// ---------------------------------------------------------------------------
// P2-9：场控文案的编辑状态必须按账号隔离
// ---------------------------------------------------------------------------
await testAsync('P2-9 A 账号编辑场控文案后切到 B 账号，textarea 刷新为 B 的文案', async () => {
  const env = await envWith({});
  env.probe.follow.account = 'a1';
  env.probe.renderFieldMsgs(env.probe.state.data);
  equal(env.el('field-msgs').value, 'A账号的场控文案', 'A 账号的文案没渲染出来');
  env.fire('field-msgs', 'input'); // 用户在 A 账号下编辑了文案（尚未保存）
  env.probe.follow.account = 'a2';
  env.probe.renderFieldMsgs(env.probe.state.data);
  equal(env.el('field-msgs').value, 'B账号的场控文案', '切到 B 账号后 textarea 没有刷新成 B 的文案');
});

await testAsync('P2-9 切号后（界面尚未重绘）点保存不会把 A 账号的内容写进当前账号', async () => {
  const env = await envWith({
    '/api/follow/field-msgs/save': () => ({ ok: true, data: { ok: true, count: 1 } }),
  });
  env.probe.follow.account = 'a1';
  env.probe.renderFieldMsgs(env.probe.state.data);
  env.fire('field-msgs', 'input');
  // 切到 B 账号，但界面还没重绘（renderFieldMsgs 未跑）：此时点保存必须被拒。
  env.probe.follow.account = 'a2';
  env.fetchCalls.length = 0;
  env.fire('btn-field-save', 'click');
  await flush();
  equal(env.calls('/api/follow/field-msgs/save').length, 0, '切号后仍然把场控文案发了出去');
  assert(env.el('toast').textContent.includes('账号'), '缺少账号不一致的提示：' + env.el('toast').textContent);
});

await testAsync('P2-9 同一账号内编辑后保存照常发出（不误拦）', async () => {
  const env = await envWith({
    '/api/follow/field-msgs/save': () => ({ ok: true, data: { ok: true, count: 1 } }),
  });
  env.probe.follow.account = 'a1';
  env.probe.renderFieldMsgs(env.probe.state.data);
  env.fire('field-msgs', 'input');
  env.fetchCalls.length = 0;
  env.fire('btn-field-save', 'click');
  await flush();
  equal(env.calls('/api/follow/field-msgs/save').length, 1, '同账号编辑后保存被误拦了');
});

// ---------------------------------------------------------------------------
// P2-10：SSE 断线重连后要自动追平全页状态
// ---------------------------------------------------------------------------
await testAsync('P2-10 SSE 断开后连接态置为异常', async () => {
  const env = await envWith({});
  const es = env.eventSources[0];
  assert(es, '没有创建 EventSource');
  es.onerror();
  assert(env.el('conn').textContent.includes('中断'), '断线后连接提示没有变成中断：' + env.el('conn').textContent);
  assert(env.el('conn').className.includes('pill-bad'), '断线后连接态没有标红：' + env.el('conn').className);
});

await testAsync('P2-10 SSE 重连成功后连接态恢复为正常', async () => {
  const env = await envWith({});
  const es = env.eventSources[0];
  es.onerror();
  es.onopen();
  assert(env.el('conn').textContent.includes('正常'), '重连后连接提示没有恢复：' + env.el('conn').textContent);
  assert(env.el('conn').className.includes('pill-ok'), '重连后连接态没有标绿：' + env.el('conn').className);
});

await testAsync('P2-10 断线重连后自动追平全页状态（重新拉 /api/state）', async () => {
  const env = await envWith({});
  const es = env.eventSources[0];
  env.fetchCalls.length = 0;
  es.onerror();
  es.onopen();
  await flush();
  assert(env.calls('/api/state').length >= 1, '重连后没有追平全页状态（未重新拉 /api/state）');
});

await testAsync('P2-10 首次连接不重复拉全页状态（不刷屏）', async () => {
  const env = await envWith({});
  const es = env.eventSources[0];
  env.fetchCalls.length = 0;
  es.onopen(); // 首次连接（此前没断过）
  await flush();
  equal(env.calls('/api/state').length, 0, '首次连接就重复拉了一次全页状态');
});

// ---------------------------------------------------------------------------
// P2-15：长驻任务状态变更要实时推到界面（不再等用户手动刷新）
// ---------------------------------------------------------------------------
await testAsync('P2-15 收到 jobs 推送后任务列表与状态灯立即更新', async () => {
  const env = await envWith({});
  const es = env.eventSources[0];
  const jobs = [
    { kind: 'rotation', accountId: 'a1', status: 'running', account: '账号_01' },
    { kind: 'stock', accountId: 'a2', status: 'paused', account: '账号_02' },
  ];
  env.fetchCalls.length = 0;
  es.onmessage({ data: JSON.stringify({ type: 'jobs', payload: jobs }) });
  await flush();
  const list = env.el('jobs-list');
  equal(list.children.length, 2, 'jobs 推送后列表没有立即重画（实际 ' + list.children.length + ' 行）');
  assert(env.el('jobs-state').textContent.includes('1 个在跑'),
    '状态灯没有按推送更新：' + env.el('jobs-state').textContent);
  equal(env.calls('/api/state').length, 0, 'jobs 推送不该整页重拉（会把输入框刷掉）');
});

// ---------------------------------------------------------------------------
// P3-3：上车确认文案不得再声称"自动重试"（与 P0-1 止血逻辑矛盾）
// ---------------------------------------------------------------------------
test('P3-3 上车确认文案写明"不可撤销的写操作"与"不会自动重发写请求"', () => {
  const src = clientSource();
  assert(src.includes('不可撤销的写操作'), '文案没有写明这是不可撤销的写操作');
  assert(src.includes('不会自动重发写请求'), '文案没有写明结果未知时不会自动重发写请求');
  assert(!src.includes('不可撤销的自动重试'), '旧文案"不可撤销的自动重试"仍在，与只读回查的止血逻辑矛盾');
});

// ---------------------------------------------------------------------------
// P1-2 前端：结算摘要必须让用户看见本轮豁免件数（后端已在 message 里说，摘要括号内同步）。
// ---------------------------------------------------------------------------
await testAsync('P1-2 结算摘要：plan.exempt 非空时括号内追加豁免件数', async () => {
  const env = await envWith({
    '/api/cart/settle': () => ({
      ok: true,
      data: {
        ok: true, message: '结算完成：升级固定 0 件，清下车 0 件、豁免 2 件（刚上车尚未讲解）',
        plan: { upgrade: [], remove: [], unknown: [], exempt: [101, 102] },
      },
    }),
    '/api/cart': () => ({ ok: true, data: { ok: true, items: [] } }),
  });
  await env.probe.settleCart(false);
  await flush();
  equal(env.el('cart-note').textContent,
    '结算完成：升级固定 0 件，清下车 0 件、豁免 2 件（刚上车尚未讲解）（升级 0 / 清车 0 / 成交读不到 0 / 豁免 2）');
});

await testAsync('P1-2 结算摘要：没有豁免件时不追加豁免文案', async () => {
  const env = await envWith({
    '/api/cart/settle': () => ({
      ok: true,
      data: {
        ok: true, dryRun: true, message: '试运行：将升级 1 件、清下车 0 件（未做任何写操作）',
        plan: { upgrade: [101], remove: [], unknown: [], exempt: [] },
      },
    }),
    '/api/cart': () => ({ ok: true, data: { ok: true, items: [] } }),
  });
  await env.probe.settleCart(true);
  await flush();
  equal(env.el('cart-note').textContent,
    '试运行：将升级 1 件、清下车 0 件（未做任何写操作）（升级 1 / 清车 0 / 成交读不到 0）');
});

summary();
