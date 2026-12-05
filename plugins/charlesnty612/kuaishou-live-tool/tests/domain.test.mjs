// 领域编排：A1→A3→B7 的整链，以及重启对账、单例、统计、删除。
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { LiveAssistantDomain } from '../miniapp/node/lib/domain.mjs';
import { Authorizer } from '../miniapp/node/lib/auth.mjs';
import { SecretStore } from '../miniapp/node/lib/secrets.mjs';
import { ERROR_CODES } from '../miniapp/node/lib/ks-errors.mjs';
import { dirs } from '../miniapp/node/lib/paths.mjs';
import { ok, fail, AppError } from '../miniapp/node/lib/result.mjs';
import { testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-domain-');

const loginCookies = () => ([
  { name: 'userId', value: '10010001', domain: '.kwaixiaodian.com' },
  { name: 'passToken', value: 'pt', domain: '.kwaixiaodian.com' },
  { name: 'sid', value: 's', domain: '.kwaixiaodian.com' },
]);

const fakeLauncher = (cookies = loginCookies()) => () => ({
  async launch() {
    return { async cookies() { return cookies; }, async close() {} };
  },
});

// clientFactory 只接收 ({accountId, cookies, signal})，返回带 sysInfo 的客户端；
// probe 是"这次探测返回什么"的替身，不是客户端本身（别在这里多包一层）。
const makeClientFactory = (probe) => () => ({ sysInfo: async () => probe() });

const makeDomain = (dir, {
  probe = async () => ok({ result: 1, data: { sellerName: '测试小店' } }),
  cookies = loginCookies(),
  authTimeoutMs = 5000,
} = {}) => {
  const authorizer = new Authorizer({
    dataDir: dirs(dir).authProfiles,
    launcherFactory: fakeLauncher(cookies),
    timeoutMs: authTimeoutMs,
    pollMs: 10,
  });
  return new LiveAssistantDomain({
    dataDir: dir,
    authorizer,
    clientFactory: makeClientFactory(probe),
    checkTimeoutMs: 3000,
  });
};

await testAsync('启动：生成状态文件并写一条系统日志', async () => {
  const dir = path.join(t.dir, 'boot');
  const d = makeDomain(dir);
  await d.init();
  const p = dirs(dir);
  const state = JSON.parse(await readFile(p.state, 'utf8'));
  equal(state.accounts, []);
  assert(state.bootCount >= 1, '没有记录启动次数');
  const logs = await d.recentLogs('__system__');
  assert(logs.value.rows.length >= 1, '没有启动日志');
  assert(logs.value.rows[0].msg.includes('服务已启动'), logs.value.rows[0].msg);
  await d.dispose();
});

await testAsync('授权→校验：落账号、落登录态、状态来自平台', async () => {
  const dir = path.join(t.dir, 'authorize');
  const d = makeDomain(dir);
  await d.init();
  const r = await d.authorize({});
  assert(r.ok, '授权应成功：' + JSON.stringify(r));
  equal(r.value.accountId, '账号_10010001');
  equal(r.value.check.status, 'online');

  const snap = d.snapshot();
  equal(snap.accounts.length, 1);
  const acc = snap.accounts[0];
  equal(acc.status, 'online');
  assert(acc.hasCookies, '账号没标为已有登录态');
  equal(acc.loginCookieHits, 3);

  const secrets = new SecretStore({ dir: dirs(dir).secrets });
  const saved = await secrets.load('账号_10010001');
  assert(Array.isArray(saved) && saved.length === 3, '登录态没有落盘');
  await d.dispose();
});

await testAsync('同账号重复授权：更新原记录，不产生第二条', async () => {
  const dir = path.join(t.dir, 'reauth');
  const d = makeDomain(dir);
  await d.init();
  await d.authorize({});
  await d.authorize({});
  equal(d.snapshot().accounts.length, 1);
  await d.dispose();
});

await testAsync('授权但识别不出身份：不保存登录态，给出可读原因', async () => {
  const dir = path.join(t.dir, 'no-identity');
  // 凑够 3 个以上登录 cookie，但一个身份字段都没有：这是"扫了消费者账号"的真实形态。
  const cookies = [
    { name: 'passToken', value: 'x', domain: '.kwaixiaodian.com' },
    { name: 'merchantSessionKey', value: 'm', domain: '.kwaixiaodian.com' },
    { name: 'kuaishou.shop.b_st', value: 'b', domain: '.kwaixiaodian.com' },
    { name: 'sid', value: 's', domain: '.kwaixiaodian.com' },
  ];
  const d = makeDomain(dir, { cookies, authTimeoutMs: 2000 });
  await d.init();
  const r = await d.authorize({});
  assert(!r.ok, '应失败');
  equal(r.error.code, 'NO_IDENTITY');
  assert(r.error.message.includes('userId'), r.error.message);
  const secrets = new SecretStore({ dir: dirs(dir).secrets });
  const files = await readdir(dirs(dir).secrets).catch(() => []);
  equal(files, []);
  await d.dispose();
});

await testAsync('校验 401：账号转 expired 并进入失效清单', async () => {
  const dir = path.join(t.dir, 'expired');
  const d = makeDomain(dir, {
    probe: async () => fail(new AppError(ERROR_CODES.SESSION_INVALID, '登录态已失效')),
  });
  await d.init();
  // 先直接写入账号与登录态，跳过授权（授权会调用同一个假客户端，结果一样）
  const secrets = new SecretStore({ dir: dirs(dir).secrets });
  await secrets.save('账号_10010001', loginCookies());
  const r = await d.authorize({});
  assert(r.ok, JSON.stringify(r));
  equal(r.value.check.status, 'expired');
  const snap = d.snapshot();
  equal(snap.accounts[0].status, 'expired');
  assert(snap.sessionInvalid.length >= 1, '没进入失效清单');
  equal(snap.sessionInvalid[0].accountId, '账号_10010001');
  await d.dispose();
});

await testAsync('B7：失效触发一条 error 日志，且去重窗口内不重复刷屏', async () => {
  const dir = path.join(t.dir, 'dedupe');
  const d = makeDomain(dir, { probe: async () => fail(new AppError(ERROR_CODES.SESSION_INVALID, '登录态已失效')) });
  await d.init();
  await d.authorize({});
  await d.checkAccount('账号_10010001');
  await d.checkAccount('账号_10010001');
  const logs = await d.recentLogs('账号_10010001', 200);
  const invalidRows = logs.value.rows.filter((r) => r.kind === 'session_invalid');
  equal(invalidRows.length, 1, '失效日志被重复写入：' + invalidRows.length);
  equal(invalidRows[0].level, 'error');
  await d.dispose();
});

await testAsync('A6：账号被占用时校验被拒，原因可读', async () => {
  const dir = path.join(t.dir, 'busy');
  const d = makeDomain(dir);
  await d.init();
  await d.authorize({});
  const held = d.locks.acquire('账号_10010001', { label: '自动更换商品', taskId: 'x1' });
  assert(held.ok, '预置占用失败');
  const r = await d.checkAccount('账号_10010001');
  assert(!r.ok, '应被拒绝');
  equal(r.error.code, 'ACCOUNT_BUSY');
  assert(r.error.message.includes('自动更换商品'), r.error.message);
  d.locks.release('账号_10010001', 'x1');
  await d.dispose();
});

await testAsync('重启对账：上次 running 的任务标记为 interrupted，不残留占用', async () => {
  const dir = path.join(t.dir, 'restart');
  const p = dirs(dir);
  await mkdir(dir, { recursive: true });
  await writeFile(p.state, JSON.stringify({
    version: 1,
    accounts: [{ id: '账号_10010001', label: '账号_10010001', status: 'online', hasCookies: true }],
    tasks: [{ id: 't-old', accountId: '账号_10010001', label: '自动更换商品', status: 'running', startedAt: 1 }],
    sessionInvalid: {},
    bootCount: 3,
  }, null, 2), 'utf8');

  const d = makeDomain(dir);
  await d.init();
  const snap = d.snapshot();
  equal(snap.tasks[0].status, 'interrupted');
  assert(String(snap.tasks[0].error).includes('进程重启'), snap.tasks[0].error);
  equal(snap.running, [], '重启后仍有残留占用');
  assert(snap.accounts[0].hasCookies === false, '登录态不应被凭空认定存在');
  // 占用可以立刻重新获取
  assert(d.locks.acquire('账号_10010001', { label: 'x' }).ok, '重启后无法立即占用');
  await d.dispose();
});

await testAsync('删除账号：必须显式确认，删后连带清掉登录态', async () => {
  const dir = path.join(t.dir, 'remove');
  const d = makeDomain(dir);
  await d.init();
  await d.authorize({});
  const refused = await d.removeAccount('账号_10010001', {});
  assert(!refused.ok, '未确认时应拒绝');
  equal(refused.error.code, 'CONFIRM_REQUIRED');
  equal(d.snapshot().accounts.length, 1);

  const done = await d.removeAccount('账号_10010001', { confirm: true });
  assert(done.ok, JSON.stringify(done));
  equal(d.snapshot().accounts.length, 0);
  const secrets = new SecretStore({ dir: dirs(dir).secrets });
  equal(await secrets.load('账号_10010001'), null);
  await d.dispose();
});

await testAsync('I3：本轮/累计/讲解计数可累加可清零', async () => {
  const dir = path.join(t.dir, 'stats');
  const d = makeDomain(dir);
  await d.init();
  await d.authorize({});
  await d.recordCartAdded('账号_10010001', 2);
  await d.recordExplained('账号_10010001', 'item-1');
  let snap = d.snapshot();
  equal(snap.totals.roundCarted, 2);
  equal(snap.totals.totalCarted, 2);
  equal(snap.totals.explainedTotal, 1);

  await d.startRound('账号_10010001');
  await d.recordCartAdded('账号_10010001', 1);
  snap = d.snapshot();
  equal(snap.totals.roundCarted, 1);
  equal(snap.totals.totalCarted, 3);
  equal(snap.totals.explainedTotal, 1);

  const statsView = await d.accountStats('账号_10010001');
  assert(statsView.ok, JSON.stringify(statsView));
  assert(statsView.value.log.rows > 0, '日志统计为空');
  await d.dispose();
});

await testAsync('I1/I6：日志按账号可读，账号名在落盘文本里已脱敏', async () => {
  const dir = path.join(t.dir, 'privacy-log');
  const d = makeDomain(dir);
  await d.init();
  await d.authorize({});
  const logs = await d.recentLogs('账号_10010001', 50);
  assert(logs.value.rows.length > 0, '没有日志');
  const raw = await readFile(logs.value.rows.length ? path.join(dirs(dir).logs, (await readdir(dirs(dir).logs)).find((f) => f.endsWith('.jsonl') && !f.startsWith('meta'))) : dirs(dir).logs, 'utf8').catch(() => '');
  assert(!raw.includes('10010001'), '落盘日志里出现明文账号 ID');
  await d.dispose();
});

await testAsync('P1-7 账号执行任务中重新授权：返回 ACCOUNT_BUSY，不覆盖原登录态', async () => {
  const dir = path.join(t.dir, 'auth-busy');
  const d = makeDomain(dir);
  await d.init();
  await d.authorize({});
  const secrets = new SecretStore({ dir: dirs(dir).secrets });
  const before = await secrets.load('账号_10010001');
  const held = d.locks.acquire('账号_10010001', { label: '自动更换商品', taskId: 'x-auth' });
  assert(held.ok, '预置占用失败');
  const r = await d.authorize({});
  assert(!r.ok, '账号被占用时应拒绝授权');
  equal(r.error.code, 'ACCOUNT_BUSY');
  const after = await secrets.load('账号_10010001');
  equal(after, before, '登录态不应被覆盖');
  d.locks.release('账号_10010001', 'x-auth');
  await d.dispose();
});

await testAsync('P2-1 校验 HTTP200 pickSuccess:false 触发停线通道（sessionInvalid + notifier）', async () => {
  const dir = path.join(t.dir, 'check-expired-200');
  const d = makeDomain(dir, { probe: async () => ok({ pickSuccess: false, pickFailMsg: '未登录' }) });
  await d.init();
  await d.authorize({}); // 授权后校验也是 200 pickSuccess:false -> expired
  const snap = d.snapshot();
  equal(snap.accounts[0].status, 'expired', 'HTTP200 判定失败也要标失效');
  assert(snap.sessionInvalid.length >= 1, '没写进失效清单');
  const logs = await d.recentLogs('账号_10010001', 200);
  const rows = logs.value.rows.filter((r) => r.kind === 'session_invalid');
  assert(rows.length >= 1, '没触发停线日志');
  await d.dispose();
});

await testAsync('P0-3 失效停线：弹幕监听/定时场控/讲解轮换一并停掉，台账终态、占位释放', async () => {
  const dir = path.join(t.dir, 'halt-session-invalid');
  const d = makeDomain(dir);
  await d.init();
  await d.authorize({});
  const id = '账号_10010001';
  // 手工摆三份运行态：本用例守的是「停得干不干净」，不是「怎么起的」。
  const held = d.locks.acquire(id, { label: '弹幕监听', taskId: 'f-dm' });
  assert(held.ok, '预置占位失败');
  d.danmakuPollers.set(id, {
    running: true, released: false, taskId: 'f-dm', record: {}, hasTimer: true,
    poller: { stopped: false, seenSize: 4, streak: 1, stop() { this.stopped = true; } },
    job: { cursor: { liveStreamId: '9001', seenCount: 4, recentIds: [5, 6] } },
    newCount: 0, selfSkipped: 0, autoReplies: [], lastComments: [],
  });
  d.fieldControls.set(id, {
    running: true, released: false, taskId: 'f-fc', record: {}, hasTimer: true,
    ctrl: { cursor: { round: 2 }, view() { return { kind: 'field_control' }; } },
  });
  const rot = { released: true, taskId: 'r-rot', record: {}, rotation: { stop() {}, view() { return {}; }, cursor() { return { queue: [1], idx: 0 }; } } };
  d.rotations.set(id, rot);

  await d.services.accounts.onSessionInvalid(id, '测试失效');

  assert(!d.danmakuPollers.has(id), '弹幕监听没被停掉（失效后会继续撞平台）');
  assert(!d.fieldControls.has(id), '定时场控没被停掉');
  equal(d.jobs.view('danmaku', id).status, 'stopped', '弹幕台账残留非终态');
  equal(d.jobs.view('field_control', id).status, 'stopped', '场控台账残留非终态');
  equal(d.jobs.view('rotation', id).status, 'stopped', '轮换台账残留 running');
  equal(d.locks.get(id), null, '占位没释放');
  equal(d.snapshot().accounts[0].status, 'expired', '失效入口必须把账号标 expired');
  await d.dispose();
});

await testAsync('P1-7 手动停线：任务停掉但账号不标失效、不写失效日志、登录态保留', async () => {
  const dir = path.join(t.dir, 'halt-manual-stop');
  const d = makeDomain(dir);
  await d.init();
  await d.authorize({});
  const id = '账号_10010001';
  const held = d.locks.acquire(id, { label: '弹幕监听', taskId: 'f-dm2' });
  assert(held.ok, '预置占位失败');
  d.danmakuPollers.set(id, {
    running: true, released: false, taskId: 'f-dm2', record: {}, hasTimer: true,
    poller: { stopped: false, seenSize: 1, streak: 0, stop() { this.stopped = true; } },
    job: { cursor: { liveStreamId: '9001', seenCount: 1 } },
    newCount: 0, selfSkipped: 0, autoReplies: [], lastComments: [],
  });

  const r = await d.services.accounts.stopAccount(id, '用户点了停止');
  assert(r.ok, JSON.stringify(r));

  const snap = d.snapshot();
  equal(snap.accounts[0].status, 'online', '手动停不得把账号标成失效');
  equal(snap.sessionInvalid.length, 0, '手动停不得写失效清单');
  equal(snap.accounts[0].hasCookies, true, '手动停不该动登录态');
  assert(!d.danmakuPollers.has(id), '手动停也要把弹幕监听停干净');
  equal(d.jobs.view('danmaku', id).status, 'stopped', '手动停也要写台账终态');
  equal(d.locks.get(id), null, '占位没释放');

  const logs = await d.recentLogs(id, 200);
  const kinds = logs.value.rows.map((row) => row.kind);
  assert(kinds.includes('stop_requested'), '没记手动停线日志：' + kinds.join(','));
  assert(!kinds.includes('session_invalid'), '手动停不得冒发登录失效日志：' + kinds.join(','));
  await d.dispose();
});

await testAsync('P1-8 本机登录态被清空：校验失败也要广播，且 hasCookies 归零', async () => {
  const dir = path.join(t.dir, 'check-no-cookies');
  const d = makeDomain(dir);
  await d.init();
  await d.authorize({});
  equal(d.snapshot().accounts[0].hasCookies, true, '授权后应标为已有登录态');
  // 只记「最后一次 accounts 广播」的载荷：校验开始时那次 checking 广播不能顶替结论。
  const views = [];
  const inner = d.emit;
  d.emit = (name, payload) => { if (name === 'accounts') views.push(payload); return inner(name, payload); };
  await new SecretStore({ dir: dirs(dir).secrets }).remove('账号_10010001');

  const r = await d.services.accounts.checkAccount('账号_10010001');
  assert(!r.ok, '没有登录态时校验必须失败');
  equal(r.error.code, 'NO_COOKIES');
  const acc = d.snapshot().accounts[0];
  equal(acc.status, 'offline', '校验失败后不应还显示在线/校验中');
  equal(acc.hasCookies, false, '登录态文件已删，界面不能还说"已有登录态"');
  equal(acc.cookieCount, 0, 'cookieCount 应同步归零');
  assert(views.length >= 2, '失败分支没有补发 accounts 广播（只剩开始校验那一次）');
  const last = views[views.length - 1].find((a) => a.id === '账号_10010001');
  equal(last.status, 'offline', '补发的广播必须带离线状态，不能还是 checking');
  equal(last.hasCookies, false, '补发的广播必须带 hasCookies=false');
  await d.dispose();
});

await testAsync('P1-8 网络类失败：不动 hasCookies，但仍要广播退出「校验中」', async () => {
  const dir = path.join(t.dir, 'check-network-fail');
  const d = makeDomain(dir);
  await d.init();
  await d.authorize({});
  const views = [];
  const inner = d.emit;
  d.emit = (name, payload) => { if (name === 'accounts') views.push(payload); return inner(name, payload); };
  // 平台业务失败会被 AccountChecker 归一成 ok(offline)，所以要命中的是非 NO_COOKIES
  // 的前置失败分支：直接让 check 返回一个网络类失败。
  const origCheck = d.checker.check;
  d.checker.check = async () => fail(new AppError('NETWORK', '网络异常'));

  const r = await d.services.accounts.checkAccount('账号_10010001');
  d.checker.check = origCheck;
  assert(!r.ok, '探测失败时校验应失败');
  equal(r.error.code, 'NETWORK');
  const acc = d.snapshot().accounts[0];
  equal(acc.hasCookies, true, '网络失败不能把登录态说成没有（那是本地事实）');
  assert(views.length >= 2, '失败分支没有补发 accounts 广播（只剩开始校验那一次）');
  equal(views[views.length - 1].find((a) => a.id === '账号_10010001').status, 'offline');
  await d.dispose();
});

await testAsync('P1-5 删号持锁：删除进行中同账号的导入必须被拒，删完锁释放', async () => {
  const dir = path.join(t.dir, 'remove-lock');
  const d = makeDomain(dir);
  await d.init();
  await d.authorize({});
  const id = '账号_10010001';
  // 卡住删除流程里的一步，把"正在删"这个窗口拉长到可以被观测。
  let openGate = () => {};
  const gate = new Promise((resolve) => { openGate = resolve; });
  const origRemove = d.logs.removeAccount;
  d.logs.removeAccount = async (accountId) => { await gate; return origRemove.call(d.logs, accountId); };
  const removing = d.services.accounts.removeAccount(id, { confirm: true });
  await Promise.resolve();

  const busy = await d.services.accounts.importCookies({ text: JSON.stringify(loginCookies()) });
  assert(!busy.ok, '删除持锁期间导入必须被拒（否则会删到一半又被写回）');
  equal(busy.error.code, 'ACCOUNT_BUSY', '被拒原因应是账号被占用');

  openGate();
  const done = await removing;
  d.logs.removeAccount = origRemove;
  assert(done.ok, JSON.stringify(done));
  equal(d.locks.get(id), null, '删号结束后锁必须释放');
  equal(d.find(id), null, '账号应已删除');
  await d.dispose();
});

summary();
t.cleanup();
