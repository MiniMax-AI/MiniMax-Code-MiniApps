// P0-17：中控「直播账号」切号必须整块重刷（换车 / 备货 / 讲解文案 / 上架归属），
// 不能留着上一个账号的现场文本——那会让人以为新账号也在跑同一个任务。
import { createClientEnv, flush } from './_client-vm.mjs';
import { testAsync, assert, equal, summary } from './_harness.mjs';

await testAsync('P0-17 切号：换车/备货/上架归属/讲解文案一起刷新', async () => {
  const env = createClientEnv();
  await flush();

  // 账号 A 的现场：换车在跑、备货在跑（上架归属 backlog）、讲解文案是 A 的商品。
  env.probe.live.account = 'A';
  env.probe.state.data = {
    rebatch: {
      A: { status: 'running', statusText: '运行中', progress: {}, onCar: 3 },
      B: { status: 'paused', statusText: '已暂停', progress: { remaining: 2, evicted: 1 }, onCar: 1 },
    },
    stock: {
      A: { status: 'running', statusText: '运行中', progress: {}, owner: 'backlog', ownerText: '备货已关：上架由自动补上架负责' },
    },
    shelfOwner: { A: { owner: 'backlog', text: '备货已关：上架由自动补上架负责' } },
  };
  env.el('explaining-text').textContent = '正在讲解：123';

  // 先把 A 的现场真正渲染出来（否则断言读到的是首屏初值，测不出「没刷新」）。
  const es = env.eventSources[0];
  es.onmessage({ data: JSON.stringify({
    type: 'stock',
    payload: { accountId: 'A', view: { status: 'running', statusText: '运行中', progress: {}, owner: 'backlog', ownerText: '备货已关：上架由自动补上架负责' } },
  }) });
  es.onmessage({ data: JSON.stringify({
    type: 'rebatch',
    payload: { accountId: 'A', view: { status: 'running', statusText: '运行中', progress: {}, onCar: 3 } },
  }) });
  await flush();
  equal(env.el('rb-state').textContent, '运行中', '前置：A 的换车状态要先渲染出来');
  equal(env.el('st-state').textContent, '运行中', '前置：A 的备货状态要先渲染出来');
  equal(env.el('st-owner').textContent, '备货已关：上架由自动补上架负责', '前置：A 的上架归属要先渲染出来');

  // 切到 B（B 没有备货、也没有上架归属）
  env.el('live-account').value = 'B';
  env.fire('live-account', 'change');
  await flush();

  equal(env.el('rb-state').textContent, '已暂停', '换车状态必须跟着新账号走');
  equal(env.el('st-state').textContent, '未开始', '备货状态必须跟着新账号走');
  equal(env.el('st-owner').textContent, '—', '新账号没有归属时必须复位，不能留着上一个账号的文案');
  equal(env.el('explaining-text').textContent, '正在讲解：—', '讲解文案属于上一场，切号后必须复位');
});

// ---------- P2-11：暂停态用已定义的 pill-wait，不再落到裸 .pill ----------

await testAsync('P2-11 采集暂停态：用 pill-wait（与初始态一致），不出现未定义的 pill-warn', async () => {
  const env = createClientEnv();
  await flush();
  env.el('col-account').value = '1';
  env.probe.state.data = { collection: { 1: { status: 'paused', statusText: '已暂停', keywords: [], run: null } } };
  const es = env.eventSources[0];
  es.onmessage({ data: JSON.stringify({
    type: 'collection',
    payload: { accountId: '1', view: { status: 'paused', statusText: '已暂停', keywords: [], run: null } },
  }) });
  await flush();
  const cls = env.el('col-state').className;
  assert(cls.includes('pill-wait'), '暂停态应使用 pill-wait：' + cls);
  assert(!cls.includes('pill-warn'), 'pill-warn 在 app.css 里没有定义，不能再用：' + cls);
});

await testAsync('P2-11 补上架暂停态：同样使用 pill-wait', async () => {
  const env = createClientEnv();
  await flush();
  env.el('col-account').value = '1';
  env.probe.state.data = {};
  const es = env.eventSources[0];
  es.onmessage({ data: JSON.stringify({
    type: 'backlog',
    payload: {
      accountId: '1',
      view: {
        status: 'paused', statusText: '已暂停', running: false, paused: true,
        owner: 'none', ownerText: '备货已关：当前没有任务在负责上架',
        buckets: { pending: 1, total: 1 }, counters: {},
      },
    },
  }) });
  await flush();
  const cls = env.el('bl-state').className;
  assert(cls.includes('pill-wait'), '补上架暂停态应使用 pill-wait：' + cls);
  assert(!cls.includes('pill-warn'), 'pill-warn 没有定义，不能再用：' + cls);
});

summary();
