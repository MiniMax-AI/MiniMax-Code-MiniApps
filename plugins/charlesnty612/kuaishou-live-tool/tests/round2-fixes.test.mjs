// 二期复审回归用例：覆盖 P0/P1/P2 核心修复点，防止再次回归。
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, testAsync, assert, equal, summary } from './_harness.mjs';
import { createClientEnv, flush } from './_client-vm.mjs';
import { parseCookieJson } from '../miniapp/node/lib/cookie-import.mjs';
import { redactForLog, maskAccountLabel } from '../miniapp/node/lib/privacy.mjs';
import { planRebatchResume, planCollectionResume, RESUME_ACTION, RESUME_VERDICT } from '../miniapp/node/lib/job-reconcile.mjs';
import { createDanmakuPoller } from '../miniapp/node/lib/danmaku.mjs';
import { createCommentSender } from '../miniapp/node/lib/comment-service.mjs';
import { classifyWriteFailure, CART_WRITE } from '../miniapp/node/lib/shared/cart-outcome.mjs';
import { classifyCallError, applyShelfOne } from '../miniapp/node/lib/shelf-service.mjs';
import { SHELF_STATE } from '../miniapp/node/lib/shelf.mjs';
import { areaOverridesFromEnv } from '../miniapp/node/server.mjs';
import { ERROR_CODES } from '../miniapp/node/lib/ks-errors.mjs';
import { JobLedger } from '../miniapp/node/lib/job-ledger.mjs';
import { JOB_KINDS, JOB_STATUS } from '../miniapp/node/lib/jobs.mjs';
import { buildAccountsSnapshot } from '../miniapp/node/lib/shared/accounts-snapshot.mjs';
import { Authorizer } from '../miniapp/node/lib/auth.mjs';
import { createRotationService } from '../miniapp/node/lib/services/rotation.mjs';
import { createRebatchService } from '../miniapp/node/lib/services/rebatch.mjs';
import { createRotation, ROTATION_STATUS } from '../miniapp/node/lib/rotation.mjs';

test('R2-P1-2 cookie-import 接受字符串负号 "-1" 会话 cookie，不误判过期', () => {
  const json = JSON.stringify([
    { name: 'userId', value: '123456', domain: '.kwaixiaodian.com', expires: '-1' },
    { name: 'kuaishou.shop.b_st', value: 'st_abc', domain: '.kwaixiaodian.com', expires: '-1' },
    { name: 'passToken', value: 'pt_abc', domain: '.kwaixiaodian.com', expirationDate: '-1.0' },
  ]);
  const r = parseCookieJson(json);
  equal(r.ok, true, '含 "-1" 会话 cookie 应解析成功');
  equal(r.value.expiredCount, 0, '不应误计过期');
  equal(r.value.cookies.length, 3, '三条会话 cookie 均应保留');
});

test('R2-P1-3 & P1-4 privacy 脱敏覆盖冒号非引号/转义引号，且 maskAccountLabel 幂等', () => {
  const s1 = redactForLog('Authorization: Bearer secret_token_123');
  assert(!s1.includes('secret_token_123'), 'Bearer 凭据必须脱敏：' + s1);
  equal(s1, 'Authorization: Bearer <redacted>', '应保留 Bearer 认证类型，不二次脱敏');
  const s2 = redactForLog('passToken: raw_secret_456');
  assert(!s2.includes('raw_secret_456'), '冒号分隔非引号凭据必须脱敏：' + s2);
  const s3 = redactForLog('{"cookie":"a=\\"1\\"; other=secret_789"}');
  assert(!s3.includes('secret_789'), '含转义引号的 JSON 凭据必须脱敏：' + s3);

  equal(maskAccountLabel(maskAccountLabel('__system__')), '系统', '系统账号二次脱敏必须幂等');
  equal(maskAccountLabel(maskAccountLabel('账号_99887766')), '账号_<redacted>', '平台派生账号二次脱敏必须幂等');
  equal(maskAccountLabel(maskAccountLabel('myshop1234')), 'mys****34', '普通账号二次脱敏必须幂等');
});

test('R2-P0-5 & P2-10 planRebatchResume 不超额下车、不踢刚上车新品、检出 add 变化', () => {
  const cursor = {
    liveStreamId: 9001,
    plan: { evict: [100, 101], add: [200, 201] },
    evictCursor: 1,
    addCursor: 0, // 100 已下车，200/201 均未上车（剩余下车配额仅 1 件）
    evicted: [100],
    added: [300], // 假设 300 为本轮已上车新品
    fixedIds: [],
  };
  const r = planRebatchResume({
    cursor,
    platform: { ok: true, ids: [300, 101, 400, 401], liveStreamId: 9001, reason: null },
  });
  assert(!r.plan.evict.includes(300), '本轮已上车新品 300 绝不能被排进下车队列');
  equal(r.plan.evict, [101], '剩余下车配额为 1 且按平台车序截取 101');
  equal(r.plan.add, [200, 201], '待上车项不得被截断丢失');
});

await testAsync('R2-P1-14 danmaku poller.run() 连续拉取失败达阈值后必须退出循环', async () => {
  let calls = 0;
  const poller = createDanmakuPoller({
    liveId: '9001', pollIntervalMs: 1, retryTimes: 0, retrySleepMs: 0, liveStoppedThreshold: 2,
    sleep: async () => {},
  });
  await poller.run({
    fetchComments: async () => {
      calls += 1;
      if (calls > 5) throw new Error('infinite_loop_guard');
      throw new Error('network_fail');
    },
  });
  equal(calls, 2, '达到 liveStoppedThreshold=2 后应退出循环');
});

await testAsync('R2-P2-15 comment-service reset() 同步清除 rateLimitUntil 冷却窗口', async () => {
  let t = 1000;
  let waited = 0;
  let n = 0;
  const sender = createCommentSender({
    now: () => t,
    sleep: async (ms) => { waited += ms; t += ms; },
    send: async () => {
      n += 1;
      if (n === 1) return { ok: false, error: { code: ERROR_CODES.RATE_LIMITED, message: '429', extra: { retryAfter: 30 } } };
      return { ok: true, value: { ok: true } };
    },
  });
  await sender.send({ liveId: 1, content: 'a' });
  sender.reset();
  waited = 0;
  const r2 = await sender.send({ liveId: 1, content: 'b' });
  equal(r2.state, 'sent');
  equal(waited, 0, 'reset 后不应再被旧 429 冷却阻塞');
});

await testAsync('R2-P2-6 BAD_REQUEST 归类为明确失败且缺 distributeItemId 不发请求', async () => {
  equal(classifyWriteFailure({ code: 'BAD_REQUEST', message: '缺参数' }).outcome, CART_WRITE.FAILED);
  equal(classifyCallError({ code: 'BAD_REQUEST', message: '缺参数' }).state, SHELF_STATE.FAILURE);
  let called = false;
  const out = await applyShelfOne({
    client: { saveShelfItem: async () => { called = true; return { ok: true }; } },
    relItemId: '1001',
    distributeItemId: '',
  });
  equal(called, false, '缺 distributeItemId 不应发出写请求');
  equal(out.state, SHELF_STATE.FAILURE);
  equal(out.writeCalls, 0);
});

test('R2-P2-1 areaOverridesFromEnv 支持 IPv6 [::1] 本地地址', () => {
  const out = areaOverridesFromEnv({ KUAISHOU_LIVE_TOOL_API_BASE_ZS: 'http://[::1]:18080/' });
  equal(out.zs, 'http://[::1]:18080', '应允许 IPv6 回环地址');
});

await testAsync('R2-PR-1 JobLedger.#save 并发保存：A 慢失败不得回滚覆盖 B 的成功写入', async () => {
  let rejectA;
  let calls = 0;
  const store = {
    async load() { return { records: [], torn: 0, lines: 0, missing: true }; },
    async put(rec) {
      calls += 1;
      if (calls === 1) return new Promise((_, rej) => { rejectA = rej; });
      return rec;
    },
    async compact() {},
  };
  const ledger = new JobLedger({ store });
  const pA = ledger.upsert({ kind: JOB_KINDS.rotation.kind, accountId: 'acc1', status: JOB_STATUS.RUNNING, message: 'A' });
  const pB = ledger.upsert({ kind: JOB_KINDS.rotation.kind, accountId: 'acc1', status: JOB_STATUS.PAUSED, message: 'B' });
  await pB;
  rejectA(new Error('disk full'));
  let failed = false;
  try { await pA; } catch { failed = true; }
  equal(failed, true, 'A 应正常抛出写失败');
  const cur = ledger.get(JOB_KINDS.rotation.kind, 'acc1');
  assert(cur && cur.message === 'B' && cur.status === JOB_STATUS.PAUSED, 'B 的成功写入不得被 A 的回滚冲掉');
});

await testAsync('R2-PR-2 JobLedger.#save 首次写入失败 + onChange：抛出原 I/O 错而非 TypeError', async () => {
  let changes = 0;
  const store = {
    async load() { return { records: [], torn: 0, lines: 0, missing: true }; },
    async put() { throw new Error('disk full'); },
    async compact() {},
  };
  const ledger = new JobLedger({ store, onChange: () => { changes += 1; } });
  let err = null;
  try {
    await ledger.upsert({ kind: JOB_KINDS.rotation.kind, accountId: 'acc1', status: JOB_STATUS.RUNNING, message: 'A' });
  } catch (e) { err = e; }
  equal(err && err.message, 'disk full', '应抛出原始 I/O 错误而不是 TypeError');
  equal(ledger.get(JOB_KINDS.rotation.kind, 'acc1'), null, '首次写入失败应回滚删除内存记录');
  equal(changes, 2, '写入前与回滚后均应触发 onChange');
});

test('R2-PR-3 buildAccountsSnapshot 运行中任务 >= 12 时不返回全部历史任务', () => {
  const tasks = [];
  for (let i = 0; i < 15; i += 1) tasks.push({ id: 'd' + i, status: 'done' });
  for (let i = 0; i < 12; i += 1) tasks.push({ id: 'r' + i, status: 'running' });
  const snap = buildAccountsSnapshot({
    state: { accounts: [], tasks, sessionInvalid: {} },
    stats: { snapshot: () => ({}) },
    locks: { snapshot: () => [] },
    authorizer: { status: () => ({ running: false }) },
    checker: { timeoutMs: 5000 },
    logs: { retentionRows: 1000 },
    replyStore: { snapshot: () => ({ keywordReplies: [], fieldMsgs: [] }) },
    getLastError: () => null,
    sessionInvalidList: () => [],
    aggregateStats: () => ({}),
    liveView: () => ({}),
    rotationView: () => null,
    collectionView: () => null,
    backlogView: () => null,
    rebatchView: () => null,
    stockView: () => null,
    danmakuView: () => null,
    fieldControlView: () => null,
    shelfOwnerView: () => null,
    collectionMeta: () => ({}),
    backlogMeta: () => ({}),
    rebatchMeta: () => ({}),
    stockMeta: () => ({}),
    jobViews: () => [],
  });
  equal(snap.tasks.length, 12, '运行中任务已满 12 条时不应因 slice(-0) 带回全部 done 任务');
  assert(snap.tasks.every((t) => t.status === 'running'), '应只保留运行中任务');
});

test('R2-PR-4 planRebatchResume 不踢上次 ADD 结果未知但实际已上车的 savedAdd 商品', () => {
  const cursor = {
    liveStreamId: 9001,
    plan: { evict: [100, 101], add: [200, 201] },
    evictCursor: 1,
    addCursor: 0,
    evicted: [100],
    added: [], // 200 上次 ADD 结果未知，未记入 added，但平台实际已上车
    fixedIds: [],
  };
  const r = planRebatchResume({
    cursor,
    platform: { ok: true, ids: [200, 101, 400], liveStreamId: 9001, reason: null },
  });
  assert(!r.plan.evict.includes(200), 'savedAdd 中已在车上的 200 不得被选进 evict 踢下车');
  equal(r.plan.evict, [101]);
  equal(r.plan.add, [201]);
});

await testAsync('R2-PR-5 Authorizer.start 在 context.cookies() 期间取消立即返回 AUTH_CANCELLED', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ks-auth-cancel-'));
  let sleepCalled = false;
  try {
    let auth;
    auth = new Authorizer({
      dataDir: dir,
      pollMs: 5000,
      sleep: async () => { sleepCalled = true; },
      launcherFactory: () => ({
        launch: async () => ({
          cookies: async () => {
            auth.cancel();
            return [
              { name: 'userId', value: '123' },
              { name: 'passToken', value: 'pt' },
              { name: 'sid', value: 's' },
            ];
          },
          close: async () => {},
        }),
      }),
    });
    const res = await auth.start();
    equal(res.ok, false);
    equal(res.error.code, 'AUTH_CANCELLED');
    equal(sleepCalled, false, '在 cookies() 期间取消不得再进入 pollMs 等待');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

await testAsync('R2-PR-6 catalog-edit 切号隔离：addSelectedToLocal/retryAuth/markAuth/deleteLocalSelected 不污染新账号', async () => {
  let releaseApi;
  const gate = () => new Promise((r) => { releaseApi = r; });
  const env = createClientEnv({
    route: async (url) => {
      if (url.startsWith('/api/catalog?account=A')) return { ok: true, data: { fixed: [], local: [{ relItemId: '1', shelfState: 'auth', title: 'A品' }], counts: { fixed: 0, local: 1 } } };
      if (url.startsWith('/api/catalog?account=B')) return { ok: true, data: { fixed: [], local: [{ relItemId: '2', shelfState: 'ok', title: 'B品' }], counts: { fixed: 0, local: 1 } } };
      if (url.startsWith('/api/catalog/add-local')) {
        await gate();
        return { ok: true, data: { added: 1, skipped: [], zeroSales: [], missing: [], catalog: { tag: 'A', fixed: [], local: [] }, search: { items: [{ relItemId: 'a1' }] } } };
      }
      if (url.startsWith('/api/catalog/retry-auth') || url.startsWith('/api/catalog/mark-auth') || url.startsWith('/api/catalog/local/delete')) {
        await gate();
        return { ok: true, data: { removed: 1, message: 'A旧消息', catalog: { tag: 'A', fixed: [], local: [] } } };
      }
      return { ok: true, data: {} };
    },
  });
  await flush();

  // 1) addSelectedToLocal 在途切号
  env.probe.catalog.account = 'A';
  env.probe.catalog.view = { tag: 'B-init', fixed: [], local: [{ relItemId: '1', shelfState: 'auth' }] };
  env.probe.catalog.results = [{ relItemId: 'a1' }];
  env.probe.catalog.picked.add('a1');
  env.fire('btn-cat-add', 'click');
  await flush();
  env.el('cat-account').value = 'B';
  env.fire('cat-account', 'change');
  await flush();
  releaseApi();
  await flush(24);
  assert(!env.probe.catalog.results.some((x) => x.relItemId === 'a1'), 'addSelectedToLocal 切号后不得覆写 results');

  // 2) retryAuth 在途切号
  env.probe.catalog.account = 'A';
  env.probe.catalog.view = { tag: 'A', fixed: [], local: [{ relItemId: '1', shelfState: 'auth' }] };
  env.probe.catalog.localPicked.add('1');
  env.fire('btn-local-retry', 'click');
  await flush();
  env.el('cat-account').value = 'B';
  env.fire('cat-account', 'change');
  await flush();
  releaseApi();
  await flush(24);
  equal(env.el('retry-note').textContent, '', 'retryAuth 切号后不得写入旧账号 #retry-note');
  equal(env.el('retry-note').classList.contains('hidden'), true);

  // 3) markAuth 在途切号
  env.probe.catalog.account = 'A';
  env.probe.catalog.view = { tag: 'A', fixed: [], local: [{ relItemId: '1', shelfState: 'ok' }] };
  env.probe.catalog.localPicked.add('1');
  env.fire('btn-local-mark', 'click');
  await flush();
  env.probe.catalog.account = 'B';
  env.probe.catalog.view = { tag: 'B-keep', fixed: [], local: [] };
  releaseApi();
  await flush(24);
  equal(env.probe.catalog.view.tag, 'B-keep', 'markAuth 切号后不得覆盖新账号 catalog.view');

  // 4) deleteLocalSelected 在途切号
  env.probe.catalog.account = 'A';
  env.probe.catalog.view = { tag: 'A', fixed: [], local: [{ relItemId: '1', title: 'A品' }] };
  env.probe.catalog.localPicked.add('1');
  env.fire('btn-local-del', 'click');
  await flush();
  env.probe.catalog.account = 'B';
  env.probe.catalog.view = { tag: 'B-keep2', fixed: [], local: [] };
  env.probe.catalog.localPicked.add('b-pick');
  releaseApi();
  await flush(24);
  equal(env.probe.catalog.view.tag, 'B-keep2', 'deleteLocalSelected 切号后不得覆盖新账号 catalog.view');
  equal(env.probe.catalog.localPicked.has('b-pick'), true, 'deleteLocalSelected 切号后不得清空新账号勾选');
});

await testAsync('R2-PR-7 resumeRotation/resumeRebatch 对账在途被 stop 返回 JOB_STATE_CHANGED 且 STOP 清 paused 位', async () => {
  // 1) resumeRotation 对账在途被 stop
  const rotations = new Map();
  const rot = createRotation({ now: () => 1000 });
  rot.attachLive(9001);
  rot.beginRound({ curIds: [10] });
  rot.start(9001);
  rot.pause('用户暂停');
  const rotEntry = { rotation: rot, taskId: 'r1', record: {}, released: true, busy: false };
  rotations.set('a', rotEntry);
  let releaseProbe;
  const rotSvc = createRotationService({
    requireAccount: (id) => ({ id: String(id) }),
    cookiesFor: async () => [{ name: 'userId', value: 'a' }],
    ensureLiveId: async () => ({ id: 9001 }),
    explainThrottleFor: () => null,
    log: async () => {},
    jobView: () => ({ kind: JOB_KINDS.rotation.kind, accountId: 'a', status: JOB_STATUS.PAUSED, cursor: rot.cursor() }),
    emit: () => {},
    clientFactory: () => ({
      waitOnSale: () => new Promise((r) => { releaseProbe = () => r({ ok: true, value: { data: { liveStreamId: 9001 } } }); }),
      onsale: async () => ({ ok: true, value: {} }),
    }),
    now: () => 1000,
    rotationEntry: (id) => rotations.get(String(id)) || null,
    catalog: { listLocal: () => [] },
    jobs: { stop: async () => {} },
    jobsRuntime: { clear: () => {}, release: () => {}, pause: async () => {}, claim: () => ({ taskId: 'r2', record: {} }), sync: async () => {}, schedule: () => {} },
    rotations,
    explainHoldMs: 1000, explainBackoffMaxMs: 5000, explainTooFastLimit: 3,
  });
  const pRot = rotSvc.resumeRotation({ accountId: 'a' });
  await new Promise((r) => setTimeout(r, 10));
  await rotSvc.stopRotation({ accountId: 'a' });
  releaseProbe();
  const resRot = await pRot;
  equal(resRot.ok, false);
  equal(resRot.error.code, 'JOB_STATE_CHANGED');
  equal(rot.status, ROTATION_STATUS.STOPPED, '停止后不得被在途恢复复活');

  // 2) resumeRebatch 对账在途被 stop & 命中 STOP 清 paused
  const rebatches = new Map();
  const rbEntry = {
    done: false, paused: true, stopRequested: false, message: '用户暂停',
    taskId: 'rb1', record: {}, released: true, busy: false,
    cursor: { liveStreamId: 9001, plan: { evict: [100], add: [200] }, evictCursor: 0, addCursor: 0, evicted: [], added: [], failed: [] },
  };
  rebatches.set('a', rbEntry);
  let releaseRb;
  let rbJobStatus = JOB_STATUS.PAUSED;
  const rbSvc = createRebatchService({
    requireAccount: (id) => ({ id: String(id) }),
    cookiesFor: async () => [{ name: 'userId', value: 'a' }],
    ensureLiveId: async () => ({ id: 9001 }),
    log: async () => {},
    emit: () => {},
    clientFactory: () => ({
      waitOnSale: () => new Promise((r) => { releaseRb = () => r({ ok: true, value: { data: { liveStreamId: 9001 } } }); }),
      onsale: async () => ({ ok: true, value: { data: { commodityCardList: [] } } }),
    }),
    jobView: () => ({ kind: JOB_KINDS.rebatch.kind, accountId: 'a', status: rbJobStatus, cursor: rbEntry.cursor }),
    now: () => 1000,
    rebatchEntry: (id) => rebatches.get(String(id)) || null,
    rebatches,
    catalog: { listLocal: () => [], fixedIds: () => new Set() },
    jobs: { stop: async () => { rbJobStatus = JOB_STATUS.STOPPED; } },
    jobsRuntime: { clear: () => {}, release: () => {}, pause: async () => {}, claim: () => ({ taskId: 'rb2', record: {} }), sync: async () => {}, schedule: () => {} },
    logger: { warn() {} },
    explainSleep: async () => {},
    rebatchBatchIntervalMs: 2000, rebatchBatchSize: 50, rebatchMaxCount: 0,
  });
  const pRb = rbSvc.resumeRebatch({ accountId: 'a' });
  await new Promise((r) => setTimeout(r, 10));
  await rbSvc.stopRebatch({ accountId: 'a' });
  releaseRb();
  const resRb = await pRb;
  equal(resRb.ok, false);
  equal(resRb.error.code, 'JOB_STATE_CHANGED');

  // 3) resumeRebatch 命中 RESUME_ACTION.STOP 时应置 done=true 并清 paused=false
  rbJobStatus = JOB_STATUS.PAUSED;
  const rbEntry2 = {
    done: false, paused: true, stopRequested: false, message: '用户暂停',
    taskId: 'rb3', record: {}, released: true, busy: false,
    cursor: { liveStreamId: 9001, plan: { evict: [100], add: [200] }, evictCursor: 1, addCursor: 1, evicted: [100], added: [200], failed: [] },
  };
  rebatches.set('a', rbEntry2);
  const rbSvc2 = createRebatchService({
    requireAccount: (id) => ({ id: String(id) }),
    cookiesFor: async () => [{ name: 'userId', value: 'a' }],
    ensureLiveId: async () => ({ id: 9001 }),
    log: async () => {},
    emit: () => {},
    clientFactory: () => ({
      waitOnSale: async () => ({ ok: true, value: { data: { liveStreamId: 9001 } } }),
      onsale: async () => ({ ok: true, value: { data: { commodityCardList: [{ relItemId: 200 }] } } }),
    }),
    jobView: () => ({ kind: JOB_KINDS.rebatch.kind, accountId: 'a', status: rbJobStatus, cursor: rbEntry2.cursor }),
    now: () => 1000,
    rebatchEntry: (id) => rebatches.get(String(id)) || null,
    rebatches,
    catalog: { listLocal: () => [], fixedIds: () => new Set() },
    jobs: { stop: async () => { rbJobStatus = JOB_STATUS.STOPPED; } },
    jobsRuntime: { clear: () => {}, release: () => {}, pause: async () => {} },
    logger: { warn() {} },
    explainSleep: async () => {},
    rebatchBatchIntervalMs: 2000, rebatchBatchSize: 50, rebatchMaxCount: 0,
  });
  const stopRes = await rbSvc2.resumeRebatch({ accountId: 'a' });
  equal(stopRes.ok, false);
  equal(stopRes.error.code, 'REBATCH_DONE');
  equal(rbEntry2.done, true);
  equal(rbEntry2.paused, false, 'RESUME_ACTION.STOP 收口时必须清除 paused=true 避免死锁');
});

summary();
