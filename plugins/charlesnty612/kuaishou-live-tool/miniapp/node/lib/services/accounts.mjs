// 账号与会话服务：从 domain.mjs 纯搬迁，无行为变更。
//
// 关键不变量：state 会被 init 替换，所以 state / lastError / seq 一律通过 deps 的
// getter / setter 闭包共享；其余存储与内存 Map 直接传引用。服务不复制任何状态，
// server 与测试拿到的始终是同一个 LiveAssistantDomain 实例上的同一份状态。
import { ok, fail, isOk, AppError } from '../result.mjs';
import { MIN_LOGIN_COOKIE_HITS, loginCookieHits } from '../auth.mjs';
import { parseCookieJson } from '../cookie-import.mjs';
import {
  accountIdFromCookies, normalizeAccountRecord, toAccountView, cookieIdentity,
} from '../accounts.mjs';
import { SYSTEM_ACCOUNT_ID, maskAccountLabel } from '../privacy.mjs';
import { detectLiveStreamId } from '../cart-service.mjs';
import { maskLiveStreamId, normalizeLiveStreamId } from '../cart.mjs';
import { JOB_STATUS, JOB_KINDS } from '../jobs.mjs';
import { createHaltAccountJobs } from '../shared/halt-jobs.mjs';
import { forgetInactiveClients } from '../shared/comment-sender.mjs';
import { buildAccountsSnapshot } from '../shared/accounts-snapshot.mjs';

export const defaultState = () => ({
  version: 1,
  accounts: [],
  tasks: [],
  sessionInvalid: {},
  aiConfig: null,
  bootCount: 0,
});

export function createAccountsService(deps) {
  const {
    // 可变标量：一律用闭包 getter / setter，绝不缓存引用。
    getState, setState, getLastError, setLastError, nextSeq,
    // 存储层（引用共享，读写同一份）
    store, locks, secrets, stats, jobs, catalog, collectionStore, replyStore, logs,
    // 平台入口（注入，测试用替身）
    authorizer, backendOpener, checker, notifier, clientFactory,
    // 内存 Map（引用共享）
    aborts, liveSessions, rotations, collections, backlogs, rebatches, stocks,
    danmakuPollers, fieldControls, commentSenders, searchStates,
    explainThrottles, snapshotTrackers,
    // domain 私有助手（回调，行为留在 domain，不改）
    now, log, persist, emit, logger, requireAccount, cookiesFor, liveView,
    // snapshot 的视图来源：直接指向各服务的实现，不经 domain 门面。
    rotationView, collectionView, backlogView, rebatchView, stockView,
    danmakuView, fieldControlView, shelfOwnerView,
    collectionMeta, backlogMeta, rebatchMeta, stockMeta, jobViews, aiView, onInitAi,
    // 登录失效停线的收口助手（回调，实现留在 domain）
    stopAiForAccount,
    rotationEntry, jobsRuntime, stopCollectionOffline, stopBacklogOffline,
    stopRebatchOffline, stopStockOffline,
    // 配置
    maxTasks,
  } = deps;

  // 账号停线收口：登录态失效与手动停止共用同一族动作，只差 markExpired。
  // expire 必须同步写状态：调用方紧接着还要读 sessionInvalid 去发事件。
  const haltAccountJobs = createHaltAccountJobs({
    now, aborts, rotationEntry, jobsRuntime, jobs, logger,
    stopCollectionOffline, stopBacklogOffline, stopRebatchOffline, stopStockOffline,
    danmakuPollers, fieldControls, danmakuView, fieldControlView, rotationView, emit,
    expire(id, { at, reason }) {
      const rec = find(id);
      getState().sessionInvalid[id] = { at, reason };
      if (rec) {
        rec.status = 'expired';
        rec.lastMessage = '登录态已失效，请重新扫码授权';
        rec.updatedAt = at;
      }
      persist().catch(() => {});
    },
  });

  function find(accountId) {
    return getState().accounts.find((a) => a.id === String(accountId)) || null;
  }

  function aggregateStats() {
    const totals = { roundCarted: 0, totalCarted: 0, explainedTotal: 0 };
    for (const a of getState().accounts) {
      const s = stats.snapshot(a.id);
      totals.roundCarted += s.roundCarted;
      totals.totalCarted += s.totalCarted;
      totals.explainedTotal += s.explainedTotal;
    }
    return totals;
  }

  function sessionInvalidList() {
    return Object.entries(getState().sessionInvalid || {})
      .map(([accountId, v]) => ({ accountId, account: maskAccountLabel(accountId), at: Number(v?.at) || 0, reason: String(v?.reason || '') }))
      .sort((a, b) => b.at - a.at);
  }

  function snapshot() {
    return buildAccountsSnapshot({
      state: getState(), stats, locks, authorizer, checker, logs, replyStore,
      getLastError, sessionInvalidList, aggregateStats,
      liveView, rotationView, collectionView, backlogView, rebatchView, stockView,
      danmakuView, fieldControlView, shelfOwnerView,
      collectionMeta, backlogMeta, rebatchMeta, stockMeta, jobViews, aiView,
    });
  }

  async function accountView(accountId) {
    const rec = find(accountId);
    if (!rec) return fail(new AppError('ACCOUNT_NOT_FOUND', '账号不存在：' + String(accountId)));
    return ok(toAccountView(rec, stats.snapshot(rec.id)));
  }

  async function runExclusive(accountId, { label }, fn) {
    const taskId = 't' + (nextSeq()) + '-' + now();
    const got = locks.acquire(accountId, { label, taskId });
    if (!isOk(got)) {
      await log(accountId, 'warn', 'task_rejected', got.error.message);
      return got;
    }
    const record = {
      id: taskId, accountId: String(accountId), account: maskAccountLabel(accountId),
      label: String(label), status: 'running', startedAt: now(), endedAt: 0, error: '',
    };
    try {
      getState().tasks.push(record);
      if (getState().tasks.length > maxTasks) getState().tasks = getState().tasks.slice(-maxTasks);
      await persist();
      const out = await fn({ taskId });
      record.status = isOk(out) ? 'done' : 'failed';
      record.error = isOk(out) ? '' : String(out.error?.message || '').slice(0, 200);
      return out;
    } catch (e) {
      record.status = 'failed';
      record.error = String(e?.message || e).slice(0, 200);
      throw e;
    } finally {
      record.endedAt = now();
      locks.release(accountId, taskId);
      try { await persist(); } catch (e) { logger?.warn?.('task_persist_failed', { error: String(e?.message || e) }); }
      emit('tasks', snapshot().tasks);
    }
  }

  async function openBackend({ accountId, which }) {
    const id = String(accountId || '');
    if (!id) return fail(new AppError('NO_ACCOUNT', '请先选择账号'));
    const rec = find(id);
    if (!rec) return fail(new AppError('ACCOUNT_NOT_FOUND', '账号不存在：' + id));
    const cookies = await cookiesFor(id);
    const res = await backendOpener.open({ accountId: id, which, cookies: cookies || [] });
    if (isOk(res)) {
      await log(id, 'info', 'backend_open',
        '已在内置浏览器打开' + (which === 'zs' ? '商家小店后台' : '创作服务平台后台'),
        { which, reused: res.value.reused, atLogin: res.value.atLogin, cookieCount: res.value.cookieCount });
    }
    return res;
  }

  async function checkAccount(accountId) {
    const id = String(accountId);
    const rec = find(id);
    if (!rec) return fail(new AppError('ACCOUNT_NOT_FOUND', '账号不存在：' + id));
    // 公开入口：取锁后交给无锁实现。锁内绝不能再调本函数——AccountLocks 非可重入。
    return runExclusive(id, { label: '登录态校验' },
      async () => checkAccountUnlocked(id, rec, await secrets.load(id)));
  }

  /**
   * 无锁版校验：调用方必须已经持有该账号的锁。
   * 「授权 / 导入后立刻校验」本身就在同一层锁里，所以它们也走这里——
   * 否则会在锁内二次 acquire，自己把自己判成 ACCOUNT_BUSY。
   */
  async function checkAccountUnlocked(id, rec, cookies) {
    rec.status = 'checking';
    rec.updatedAt = now();
    emit('accounts', snapshot().accounts);
    const startedAt = now();
    const res = await checker.check({ accountId: id, cookies });
    if (!isOk(res)) {
      rec.status = 'offline';
      rec.lastMessage = res.error.message;
      // 只有「本机登录态确实没了」才复位；网络/超时失败不能顺手把 hasCookies 改成 false。
      // hasCookies 是落盘的字段（toAccountView 不推导），所以这里必须显式写。
      if (res.error.code === 'NO_COOKIES') {
        rec.cookieCount = 0;
        rec.hasCookies = false;
      }
      rec.lastCheckedAt = now();
      rec.updatedAt = now();
      await persist();
      await log(id, 'error', 'check_failed', res.error.message);
      // 不广播的话界面会一直停在「校验中」，还继续显示「已有登录态」。
      emit('accounts', snapshot().accounts);
      return res;
    }
    const v = res.value;
    // 校验自己判出"失效"时也要走停线通道：否则界面显示已失效、日志里却没有
    // 停线记录，用户排查时看不到"什么时候停的、为什么停"。
    // 用 notifier 触发（而不是直接写状态）保证两条入口共用同一个去重窗口：
    // 请求层已经报过失效时，这里是一次空操作，不会重复写日志。
    if (v.status === 'expired') notifier.notify(id);

    const invalid = getState().sessionInvalid[id];
    if (invalid && Number(invalid.at) >= startedAt) {
      // 校验期间已触发停线：以停线结论为准，不要被这次结果覆盖成在线。
      rec.status = 'expired';
      rec.lastMessage = '登录态已失效，请重新扫码授权';
    } else {
      rec.status = v.status === 'online' ? 'online' : (v.status === 'expired' ? 'expired' : 'offline');
      rec.lastMessage = v.message;
      if (v.nickname) rec.nickname = v.nickname;
      if (rec.status === 'online') {
        delete getState().sessionInvalid[id];
        notifier.reset(id);
      }
    }
    rec.lastCheckedAt = now();
    rec.updatedAt = now();
    rec.cookieCount = Array.isArray(cookies) ? cookies.length : 0;
    rec.loginCookieHits = Array.isArray(cookies) ? loginCookieHits(cookies).hits : 0;
    await persist();
    await log(id, rec.status === 'online' ? 'info' : 'warn', 'check',
      '登录态校验：' + rec.lastMessage, { status: rec.status });
    emit('accounts', snapshot().accounts);
    return ok({ ...v, status: rec.status, message: rec.lastMessage });
  }

  async function authorize({ label = '' } = {}) {
    if (authorizer.isRunning()) {
      return fail(new AppError('AUTH_RUNNING', '已有扫码授权正在进行，请先完成扫码或点取消'));
    }
    const res = await authorizer.start({ label });
    if (!isOk(res)) {
      await log(SYSTEM_ACCOUNT_ID, 'warn', 'auth_failed', res.error.message);
      return res;
    }
    const { cookies, hits, keys } = res.value;
    const accountId = accountIdFromCookies(cookies);
    if (!accountId) {
      const id = cookieIdentity(cookies);
      await log(SYSTEM_ACCOUNT_ID, 'error', 'auth_no_identity',
        '扫码完成但未识别出账号身份字段，未保存登录态',
        { identityKeys: Object.keys(id) });
      return fail(new AppError('NO_IDENTITY',
        '已读到登录态，但没有识别出账号身份字段（需含 userId/sellerId/merchantSellerId 之一）。'
        + '请确认扫码的是商家/达人账号，而不是普通消费者账号。'));
    }
    // 落登录态 → 落账号 → 立刻校验，整段必须在同一层锁内完成：
    // 锁外先 get() 再 save 是 TOCTOU（任务可能正好在两步之间起跑，在途请求就用了新旧两套 cookie）。
    // 锁内也不能再调公开的 checkAccount（二次 acquire 会自死锁），所以用 checkAccountUnlocked。
    return runExclusive(accountId, { label: '保存登录态' }, async () => {
      await secrets.save(accountId, cookies);
      forgetInactiveClients({ pollers: danmakuPollers, controls: fieldControls }, accountId);
      const existing = find(accountId);
      const record = normalizeAccountRecord({
        ...(existing || { id: accountId }),
        id: accountId,
        label: (existing && existing.label) || label || accountId,
        status: existing ? existing.status : 'unknown',
        lastMessage: '已保存登录态，正在校验',
        cookieCount: cookies.length,
        loginCookieHits: hits,
        hasCookies: true,
        updatedAt: now(),
      }, now());
      const target = existing || record;
      if (existing) Object.assign(existing, record);
      else getState().accounts.push(record);
      delete getState().sessionInvalid[accountId];
      notifier.reset(accountId);
      await persist();
      await log(accountId, 'info', 'auth_ok',
        '扫码授权成功，已保存登录态（关键 cookie 命中 ' + hits + '/' + MIN_LOGIN_COOKIE_HITS + '）',
        { hits, keys: keys.length, cookieCount: cookies.length });
      // 授权后立刻校验一次：状态必须来自平台，而不是"刚读到 cookie 就算在线"。
      const checked = await checkAccountUnlocked(accountId, target, cookies);
      return ok({ accountId, check: isOk(checked) ? checked.value : { status: 'unknown', message: checked.error.message } });
    });
  }

  async function importCookies({ text = '', label = '' } = {}) {
    const parsed = parseCookieJson(text, { now });
    if (!isOk(parsed)) {
      await log(SYSTEM_ACCOUNT_ID, 'warn', 'cookie_import_invalid', parsed.error.message);
      return parsed;
    }
    const { cookies, accountId, hits, keys, missing, dropped, expiredCount } = parsed.value;
    // 与 authorize 同口径：save + 落账号 + 校验在同一层锁内完成，消除 TOCTOU；
    // 锁内用 checkAccountUnlocked，避免非可重入锁自死锁。
    return runExclusive(accountId, { label: '保存登录态' }, async () => {
      await secrets.save(accountId, cookies);
      forgetInactiveClients({ pollers: danmakuPollers, controls: fieldControls }, accountId);
      const existing = find(accountId);
      const record = normalizeAccountRecord({
        ...(existing || { id: accountId }),
        id: accountId,
        label: (existing && existing.label) || label || accountId,
        status: existing ? existing.status : 'checking',
        lastMessage: '已导入登录态，正在校验',
        cookieCount: cookies.length,
        loginCookieHits: hits,
        hasCookies: true,
        updatedAt: now(),
      }, now());
      const target = existing || record;
      if (existing) Object.assign(existing, record);
      else getState().accounts.push(record);
      delete getState().sessionInvalid[accountId];
      notifier.reset(accountId);
      await persist();
      await log(accountId, 'info', 'cookie_import_ok',
        '已导入 cookie 登录态（关键 cookie 命中 ' + hits + '/' + MIN_LOGIN_COOKIE_HITS + '）',
        { hits, keys: keys.length, cookieCount: cookies.length, dropped, expiredCount, missing: missing.length });
      const checked = await checkAccountUnlocked(accountId, target, cookies);
      const check = isOk(checked)
        ? checked.value
        : { status: 'unknown', message: checked.error.message };
      return ok({ accountId, hits, keys, missing, check });
    });
  }

  async function cancelAuthorize() {
    const cancelled = authorizer.cancel();
    return ok({ cancelled });
  }

  async function checkAll() {
    const results = [];
    for (const a of [...getState().accounts]) {
      const r = await checkAccount(a.id);
      results.push({ accountId: a.id, ok: isOk(r), message: isOk(r) ? r.value.message : r.error.message });
    }
    return ok({ results, totals: aggregateStats() });
  }

  async function removeAccount(accountId, { confirm = false } = {}) {
    const id = String(accountId);
    const rec = find(id);
    if (!rec) return fail(new AppError('ACCOUNT_NOT_FOUND', '账号不存在：' + id));
    if (confirm !== true) {
      return fail(new AppError('CONFIRM_REQUIRED', '删除账号会同时清掉本机登录态与统计，请确认后再执行'));
    }
    // 用 acquire 而不是「先 get 再删」：get 与「删密钥/删账号」之间任务可能刚好起跑，
    // 结果就是删到一半又被写回。锁拿不到就如实拒绝，不在这里排队。
    const got = locks.acquire(id, { label: '删除账号', taskId: 'del-' + now() });
    if (!isOk(got)) return got;
    try {
    // 清理范围严格按账号主键分桶，绝不清整个文件或其它账号的分桶。
    // 桌面版删的是 data/<safe>.db + .lock + wal/shm；Mini App 没有文件锁
    // （见 lock.mjs：内存单例 + 进程退出即消失），对应的是这里释放内存占用，
    // 以及把下面这些按账号落盘的运行库分桶逐一键删掉。
    const cleaned = [];
    const clean = async (name, fn) => {
      try { await fn(); cleaned.push(name); } catch (e) {
        await log(SYSTEM_ACCOUNT_ID, 'warn', 'account_cleanup_failed', '账号清理失败：' + name,
          { account: maskAccountLabel(id), part: name, error: e?.message || String(e) });
      }
    };

    stopAiForAccount?.(id, 'account-removed');
    getState().accounts = getState().accounts.filter((a) => a.id !== id);
    delete getState().sessionInvalid[id];
    notifier.reset(id);
    for (const map of [aborts, liveSessions, rotations, collections, backlogs, rebatches, stocks,
      danmakuPollers, fieldControls, commentSenders, searchStates, explainThrottles, snapshotTrackers]) {
      map.delete(id);
    }
    await clean('state', () => persist());
    await clean('secrets', () => secrets.remove(id));
    await clean('stats', () => stats.remove(id));
    await clean('catalog', () => catalog.removeAccount(id));
    await clean('collection', () => collectionStore.removeAccount(id));
    await clean('reply', () => replyStore.removeAccount(id));
    await clean('logs', () => logs.removeAccount(id));
    await clean('jobs', () => jobs.removeAccount(id));
    // 后台窗口与 backend-profiles/<hash> 也要清：只关窗口不删盘，等于把登录态留在盘上。
    await clean('backend', () => backendOpener.removeAccount(id));
    await log(SYSTEM_ACCOUNT_ID, 'warn', 'account_removed',
      '已删除账号及其本机运行库/登录态/任务记录：' + maskAccountLabel(id),
      { cleaned, failed: ['state', 'secrets', 'stats', 'catalog', 'collection', 'reply', 'logs', 'jobs', 'backend'].filter((p) => !cleaned.includes(p)) });
    return ok({ removed: id, cleaned });
    } finally {
      locks.release(id, got.value.taskId);
    }
  }

  function onSessionInvalid(accountId, reason = '接口返回登录失效（401/403 或业务鉴权码/登录文案）') {
    const id = String(accountId);
    // 标 expired + 停掉该账号在跑的任务：与手动停共用 haltAccountJobs，只差 markExpired。
    stopAiForAccount?.(id, 'session-invalid');
    const halted = haltAccountJobs(id, {
      reason: '登录态已失效', stopJobReason: '登录态已失效，', markExpired: true,
    });
    const invalid = getState().sessionInvalid[id];
    void log(id, 'error', 'session_invalid',
      '登录态已失效，已停止该账号正在跑的任务；请重新扫码授权（5 分钟内不重复提示）');
    emit('session-invalid', { accountId: id, at: invalid.at, reason: invalid.reason });
    emit('accounts', snapshot().accounts);
    return halted;
  }

  function registerAbort(accountId, stop) {
    const id = String(accountId);
    if (!aborts.has(id)) aborts.set(id, new Set());
    const set = aborts.get(id);
    set.add(stop);
    return () => set.delete(stop);
  }

  /**
   * 手动停线入口：停掉该账号在跑的任务，但不动登录态。
   *
   * 不再借道 notifier.notify 触发 onSessionInvalid：那条通道会同时把账号标成
   * expired、广播「登录态已失效」——手动停并没有失效，用户只是不想让它继续跑。
   */
  async function stopAccount(accountId, reason = '手动停止') {
    const id = String(accountId);
    stopAiForAccount?.(id, reason);
    await haltAccountJobs(id, { reason, stopJobReason: '手动停止，', markExpired: false });
    await log(id, 'warn', 'stop_requested', '已停止该账号正在跑的任务：' + reason);
    return ok({ stopped: true });
  }

  /**
   * B1/F7：校验手填的直播间 ID：格式非法给可读提示；合法则以「手填值优先、探测兜底」
   * 落这一场的 liveSessions（不落盘，跨场即失效）。ID 必须是十进制数字串。
   */
  async function ensureLiveId({ accountId, liveId = '' } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const hint = String(liveId || '').trim();
    // 手填值走与平台返回值同一套归一：必须正整数。只测 /^\d+$/ 会放过 "0"，
    // 把 0 写进 liveSessions 后，后续所有小黄车/讲解请求都指向一场不存在的直播。
    const manualId = hint ? normalizeLiveStreamId(hint) : null;
    if (hint && manualId === null) {
      return fail(new AppError('BAD_LIVE_ID', '直播间 ID 必须是纯数字且大于 0（0 不是有效直播间，不含字母、空格或符号），请检查后重试'));
    }
    const cookies = await cookiesFor(id);
    if (!cookies) return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    return runExclusive(id, { label: '校验直播间 ID' }, async () => {
      const client = clientFactory({ accountId: id, cookies, signal: undefined });
      const probe = await detectLiveStreamId(client);
      const finalId = manualId || probe.id;
      if (!finalId) {
        liveSessions.delete(id);
        return fail(new AppError('NO_LIVE_STREAM', probe.reason || '没有读到当前直播间，请先开播或点「探测直播间」'));
      }
      liveSessions.set(id, { id: String(finalId), at: now(), manual: Boolean(hint) });
      await log(id, 'info', 'live_id_ensure',
        (hint ? '手填直播间 ID 已校验通过：' : '探测到直播间：') + maskLiveStreamId(finalId));
      return ok({ ...liveView(id), manual: Boolean(hint) });
    });
  }

  async function init() {
    const loaded = await store.load();
    const base = defaultState();
    if (loaded.value && typeof loaded.value === 'object') {
      base.accounts = Array.isArray(loaded.value.accounts) ? loaded.value.accounts : [];
      base.tasks = Array.isArray(loaded.value.tasks) ? loaded.value.tasks : [];
      base.sessionInvalid = loaded.value.sessionInvalid && typeof loaded.value.sessionInvalid === 'object'
        ? loaded.value.sessionInvalid : {};
      if (loaded.value.aiConfig && typeof loaded.value.aiConfig === 'object') base.aiConfig = loaded.value.aiConfig;
    }
    base.accounts = base.accounts
      .filter((a) => a && typeof a.id === 'string' && a.id)
      .map((a) => normalizeAccountRecord(a, now()));
    base.bootCount = (Number(loaded.value?.bootCount) || 0) + 1;
    base.startedAt = now();

    // 启动对账：上次进程留下的 running 任务一律中断。内存单例本身不残留占用，
    // 但任务记录会残留——不处理的话界面会显示一个永远不会结束的"进行中"。
    let interrupted = 0;
    for (const t of base.tasks) {
      if (t && t.status === 'running') {
        t.status = 'interrupted';
        t.endedAt = now();
        t.error = '进程重启，任务已中断（不会保留占用）';
        interrupted += 1;
      }
    }
    setState(base); onInitAi?.(base.aiConfig);
    locks.clear();
    // 登录态是否存在以磁盘为准（state.json 只是记录，不能拿它当"有 cookie"的证据）。
    for (const a of getState().accounts) {
      a.hasCookies = await secrets.has(a.id);
    }

    // 长驻任务：读台账 + 启动对账。上次进程留下的「运行中」在这里转成
    // 「已暂停（进程已退出）」，界面重开看到的是真实状态，不会残留幽灵运行态。
    const jobLoad = await jobs.load();
    if (jobLoad.recovered > 0) {
      await log(SYSTEM_ACCOUNT_ID, 'warn', 'job_recovered',
        '上次进程退出时有 ' + jobLoad.recovered + ' 个长驻任务仍在运行，已转为暂停（可从断点继续）',
        { recovered: jobLoad.recovered, torn: jobLoad.torn });
    }
    if (jobLoad.torn > 0) {
      await log(SYSTEM_ACCOUNT_ID, 'warn', 'job_journal_torn',
        '任务台账有 ' + jobLoad.torn + ' 行是写入中断留下的半截记录，已丢弃（不会当作完整记录使用）',
        { torn: jobLoad.torn });
    }

    await catalog.load();
    if (catalog.corrupt) {
      // 本地库损坏不能静默当成"空库"：用户会以为几百件商品凭空消失。
      await log(SYSTEM_ACCOUNT_ID, 'warn', 'catalog_corrupt',
        '本地商品库文件损坏，已备份原文件并按空库启动：' + String(catalog.corruptReason || '').slice(0, 160));
    }

    // 关键词库：损坏同样如实提示。丢关键词的后果是「采集跑起来却一个词都没有」，
    // 用户只会以为软件坏了，所以这条日志必须留。
    await collectionStore.load();
    if (collectionStore.corrupt) {
      await log(SYSTEM_ACCOUNT_ID, 'warn', 'collection_corrupt',
        '关键词库文件损坏，已备份原文件并按空库启动：' + String(collectionStore.corruptReason || '').slice(0, 160));
    }

    // 跟播配置库：关键词回复与场控文案，损坏也要如实提示（否则规则会「凭空消失」）。
    await replyStore.init();
    if (replyStore.corrupt) {
      await log(SYSTEM_ACCOUNT_ID, 'warn', 'reply_corrupt',
        '跟播配置库文件损坏，已备份原文件并重置为空库：' + String(replyStore.corruptReason || 'JSON 解析失败'));
    }

    const statsLoaded = await stats.load();
    if (loaded.corrupt) {
      setLastError({ code: 'STATE_CORRUPT', message: loaded.reason, at: now() });
    } else if (statsLoaded.corrupt) {
      setLastError({ code: 'STATS_CORRUPT', message: statsLoaded.reason, at: now() });
    }

    await persist();
    await log(SYSTEM_ACCOUNT_ID, interrupted ? 'warn' : 'info', 'boot',
      '服务已启动；账号 ' + getState().accounts.length + ' 个'
      + (interrupted ? '；上次未结束的任务 ' + interrupted + ' 个已标记为中断' : ''),
      { accounts: getState().accounts.length, interrupted });
  }

  return {
    init, find, aggregateStats, sessionInvalidList, snapshot, accountView, runExclusive,
    openBackend, authorize, importCookies, cancelAuthorize, checkAccount, checkAll,
    removeAccount, onSessionInvalid, registerAbort, stopAccount, ensureLiveId,
  };
}
