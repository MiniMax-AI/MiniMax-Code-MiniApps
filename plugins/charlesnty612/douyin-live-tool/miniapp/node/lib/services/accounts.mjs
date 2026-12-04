// accounts 服务：授权/连接/会话/失效。纯搬迁——函数体逐字取自 domain.mjs，
// 仅把两个 #私有方法改成 _前缀普通方法（搬出类后私有语法不可用，行为不变）。
// install 把方法装回 domain 实例，所有 this.X 仍指向同一份状态，调用方零改动。
// 服务之间不互相 import；只依赖 result / identity / browser-runtime 纯工具。
import { ok, fail, isOk, isFail, errText, Abort, isAbort, isSendUnconfirmed } from '../result.mjs';
import { platformSupportError, profileDirName } from '../browser-runtime.mjs';
import { IDENTITY, IDENTITY_DEFS, isKnownIdentity, requireIdentityDef } from '../identity.mjs';

// 与 domain 原常量同值；仅用于 describeBlockers 文案。
const TASK_LABELS = { popup: '商品讲解', comment: '自动发言', listener: '评论监听' };


  function sessionKey(identity, accountId) { return `${identity}::${accountId}`; }
  // 任务/监听清理键沿用会话键前缀，两个身份的同名任务互不覆盖
  function taskKey(identity, accountId, type) { return `${this.sessionKey(identity, accountId)}:${type}`; }
  function key(identity, accountId, type) { return this.taskKey(identity, accountId, type); }
  function configKey(identity, accountId) { return this.sessionKey(identity, accountId); }
  function sessionOf(identity, accountId) {
    if (!isKnownIdentity(identity)) return undefined;
    return this.runtime.contexts.get(this.sessionKey(identity, accountId));
  }
  // 账号记录以 identity+accountId 为唯一键：同一 accountId 的达人/商家是两条记录
  function findAccount(identity, accountId) {
    return this.state.accounts.find(a => a.id === accountId && a.identity === identity);
  }
  function upsertAccount(identity, accountId, name, def) {
    let acc = this.findAccount(identity, accountId);
    if (!acc) {
      acc = { id: accountId, identity, platform: 'douyin', name: '' };
      this.state.accounts.push(acc);
    }
    if (name) acc.name = name;
    if (!acc.name) acc.name = def?.fullLabel || identity;
    acc.platform = 'douyin';
    acc.identity = identity;
    return acc;
  }
  // AI 发送端解析：只认 bind 指向的会话；会话不存在就明确失败，绝不退到别的账号
  function senderFor(bind) {
    if (!bind || !isKnownIdentity(bind.identity) || !bind.accountId) return null;
    const s = this.sessionOf(bind.identity, bind.accountId);
    if (!s) return null;
    // 透传调用方选项（signal）：点「停止 AI」后，尚未发出的自动回复能被真正取消
    return (content, opts) => this.deps.postComment(s.page, content, opts);
  }

  // ===== 运行时唯一活动身份 =====
  // 达人与抖店商家是「当次二选一」：两类登录态和账号数据都可分别持久保存，
  // 但同一时刻只允许一个身份在运行（一套会话、一组任务、一个 AI 绑定）。
  function activeIdentity() { return isKnownIdentity(this.state.runtime.identity) ? this.state.runtime.identity : null; }
  function activeAccountId() { return this.state.runtime.accountId || null; }

  // 阻断项：正在跑的任务 + 进行中的扫码授权
  function blockersFor(identity) {
    const out = [];
    const prefix = `${identity}::`;
    for (const [k, task] of this.tasks.entries()) {
      if (k.startsWith(prefix) && task.isRunning()) out.push({ kind: 'task', type: k.slice(k.lastIndexOf(':') + 1) });
    }
    for (const [k] of this.authControllers) if (k.startsWith(prefix)) out.push({ kind: 'authorize' });
    return out;
  }
  function describeBlockers(blockers) {
    return blockers.map(b => b.kind === 'task' ? (TASK_LABELS[b.type] || b.type) : '扫码授权').join('、');
  }
  async function closeSessionsOf(identity) {
    let n = 0;
    for (const id of this.runtime.listSessions()) {
      if (id.startsWith(`${identity}::`)) { await this.runtime.closeSession(id); n++; }
    }
    return n;
  }
  // 只保留该身份的一条会话（切换账号时用）
  async function keepOnlySession(identity, keepKey) {
    for (const id of this.runtime.listSessions()) {
      if (id.startsWith(`${identity}::`) && id !== keepKey) await this.runtime.closeSession(id);
    }
  }
  async function stopAllOfIdentity(identity) {
    const prefix = `${identity}::`;
    for (const [k, task] of [...this.tasks.entries()]) {
      if (!k.startsWith(prefix)) continue;
      try { await task.stop(); } catch {}
      this.tasks.delete(k);
    }
    for (const [k, fn] of [...this.stopFns.entries()]) {
      if (!k.startsWith(prefix)) continue;
      try { fn(); } catch {}
      this.stopFns.delete(k);
    }
  }

  // 在途连接/授权单飞表：同一「身份::账号」同时只允许一条链，
  // 连点连接或连接中断开都不会出现两条 async 链互相覆盖 runtime 状态。
  function flightOf(key) { return this.flights.get(key) || null; }
  function connectStateOf(identity, accountId) {
    return this.connectStates.get(this.sessionKey(identity, accountId)) || 'disconnected';
  }
  function setConnectState(key, state) {
    const prev = this.connectStates.get(key) || 'disconnected';
    if (prev === state) return;
    this.connectStates.set(key, state);
    this.emit('connect-state', { key, state, previous: prev });
  }
  // 该账号正在跑的任务/授权（阻断项的统一来源）
  function runningTasksOf(identity, accountId) {
    const out = [];
    const prefix = this.sessionKey(identity, accountId) + ':';
    for (const [k, t] of this.tasks.entries()) {
      if (k.startsWith(prefix) && t.isRunning()) out.push({ kind: 'task', type: k.slice(k.lastIndexOf(':') + 1) });
    }
    if (this.authControllers.has(this.sessionKey(identity, accountId))) out.push({ kind: 'authorize' });
    return out;
  }
  // 账号级清理：任务 → 探测 → 遮挡轮询 → AI 绑定 → 红包 token → 评论分区 → 会话。
  // switchIdentity / ensureActive / connect 换账号都走这一条，避免「各处各清一半」。
  async function teardownAccount(identity, accountId, { closeSession = true, reason = 'account-switched' } = {}) {
    const key = this.sessionKey(identity, accountId);
    // 在途授权必须一起中止，否则授权完成后会重新写回账号/profile
    const auth = this.authControllers.get(key);
    if (auth) { try { auth.abort(); } catch {} }
    await this.stopAllFor(identity, accountId);
    this.stopLiveWatcherKey(this.liveKeyOf(identity, accountId));
    this.stopAllObstacles();
    if (this.ai?.bind && this.ai.bind.identity === identity && this.ai.bind.accountId === accountId) {
      try { this.ai.stop(); } catch {}
    }
    const discardedRedPackets = this.discardRedPacketsFor(identity, accountId, reason);
    const discardedPending = this.ai?.discardPending?.(reason) || 0;
    this.dropListenerPartition(identity, accountId);
    if (closeSession) await this.runtime.closeSession(key);
    return { discardedPending, discardedRedPackets };
  }
  // 连接/授权失败后按「实际会话状态」复位运行态：绝不留下「说已连接、实际没页面」的假连接。
  async function resetConnectStateAfterFailure(identity, accountId, message, state = 'failed', code = null) {
    const key = this.sessionKey(identity, accountId);
    const s = this.sessionOf(identity, accountId);
    const alive = Boolean(s && s.page && !s.page.isClosed?.() && !s.context?.isClosed?.());
    const isActive = this.activeIdentity() === identity && this.activeAccountId() === accountId;
    if (isActive) {
      this.state.runtime.connected = false;
      if (!alive) {
        this.state.runtime.authorized = false;
        this.state.runtime.accountName = '';
      }
    }
    this.setConnectState(key, state);
    return this.failResult(message, code);
  }

  // 写回前复检：会话已被断开/切换/清除，或对象已释放，立即作废在途链。
  // 必须与 upsertAccount 紧邻调用，中间不许夹 await——否则 epoch 可能在 await
  // 期间被别的路径递增，作废判定就形同虚设（TOCTOU）。
  function _staleForWrite(tokenEpoch) {
    return this.disposed || tokenEpoch !== this.runtimeEpoch;
  }
  // 会话已关的出栈账号必须把连接状态复位；会话仍存活则保持现值，
  // 不许为了整齐把活着的会话标成断开。
  function _resetConnectStateByKey(key) {
    if (!this.connectStates.has(key)) return;
    const s = this.runtime.contexts.get(key);
    const alive = Boolean(s && s.page && !s.page.isClosed?.() && !s.context?.isClosed?.());
    if (!alive) this.setConnectState(key, 'disconnected');
  }

  // 落盘回执：把 runtime 的落盘校验结果摊平成四个字段给客户端。
  // 未知（没有会话记录）时不谎报成功——客户端只会因此多一句提示，不会误以为已保存。
  // override：授权路径传入「登录之后」才做的落盘复检结果，绝不回落到启动瞬间的旧事实
  function persistReceipt(key, override) {
    const p = override || this.runtime.persistenceOf(key) || { persisted: false, reason: '未执行落盘校验' };
    return {
      persisted: p.persisted === true,
      persistReason: p.persisted === true ? null : (p.reason || '未知原因'),
      persistDir: p.dir || null,
    };
  }

  // authorize/connect 前确保「这次操作的身份 + 账号」就是活动身份与活动账号。
  // 只在真的需要切换时才走 switchIdentity（它负责 409 阻断与清理）。
  async function ensureActive(identity, accountId, { force = false } = {}) {
    const active = this.activeIdentity();
    if (active === identity && this.activeAccountId() === accountId) return { ok: true, epoch: this.runtimeEpoch };
    const r = await this.switchIdentity(identity, accountId, { force });
    if (!isOk(r)) return { ok: false, message: r.error.message, code: r.error.code };
    return { ok: true, switched: true, epoch: this.runtimeEpoch };
  }
  // 业务动作守卫：只能操作当前活动身份，绝不串到另一身份
  function assertActive(identity) {
    const active = this.activeIdentity();
    if (!active) {
      return { ok: false, message: '当前没有活动身份：请先在「授权登录」选择达人（巨量百应）或抖店商家并连接中控台' };
    }
    if (active !== identity) {
      return { ok: false, message: `当前活动身份是${IDENTITY_DEFS[active].fullLabel}，请先切换到${IDENTITY_DEFS[identity].fullLabel}再操作` };
    }
    return { ok: true };
  }
  // 账号作用域守卫：同一身份下活动账号只有一个。
  // 请求里的 accountId 与活动账号不一致时，停止/探测这类「安全刹车」必须先拦住——
  // 否则用户以为停了自己在跑的账号，实际停在一条不存在的记录上（或反过来）。
  function accountScopeError(identity, accountId) {
    if (this.activeIdentity() !== identity) return null; // 身份不符由 assertActive / 调用方负责
    const cur = this.activeAccountId();
    if (!cur || cur === accountId) return null;
    return `当前活动账号是 ${cur}，请求里是 ${accountId}：请先切换/连接到该账号再操作`;
  }

  // 清掉 runtime.tasks 里的状态键：账号被删除/断开后，界面上不该再残留它的任务
  function clearTaskStates(prefix) {
    const tasks = this.state?.runtime?.tasks;
    if (!tasks) return 0;
    let n = 0;
    for (const k of Object.keys(tasks)) {
      if (!prefix || k.startsWith(prefix)) { delete tasks[k]; n++; }
    }
    return n;
  }
  function setTaskState(identity, accountId, type, status, extra = {}) {
    const k = this.key(identity, accountId, type);
    this.state.runtime.tasks[k] = status;
    // 记住「停过」：再次点停止时要能区分「刚刚已停」与「从来没跑过」，两者都不能报成成功
    if (status === 'running') this.stoppedTaskKeys.delete(k);
    else if (status === 'stopped') this.stoppedTaskKeys.add(k);
    this.emit('task', { identity, accountId, type, status, ...extra });
  }
  // code 必须能透传：前端/路由要按 code 区分「需要停止后再操作」「已失效」等状态，
  // 只留 message 会让调用方只能靠中文文案猜（文案一改即失效）。
  function failResult(message, code) {
    this.state.runtime.lastError = message;
    this.emit('error', { message, code: code || null });
    const e = new Error(message);
    if (code) e.code = code;
    return fail(e);
  }
  // 发送结果未确认：不算已发送、也不重试。带 code 让客户端能把它显示成「待人工核查」而不是成功
  function sendUnconfirmed(message) {
    const e = new Error(message);
    e.code = 'SEND_UNCONFIRMED';
    this.emit('send', { unconfirmed: true, message });
    return fail(e);
  }

  // 显式切换活动身份/账号：有任务/授权时默认拒绝并说明，force 才停掉旧的
  async function switchIdentity(identity, accountId, { force = false } = {}) {
    try { requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    const active = this.activeIdentity();
    const curAccount = this.activeAccountId();
    if (active === identity && curAccount === accountId) {
      return ok({ switched: false, active: identity, accountId, already: true, discardedPending: 0 });
    }
    // 同身份换账号：与跨身份切换同一套清理（旧实现只改 state，任务/AI/探测全留在旧账号）
    if (active === identity) {
      const blockers = this.runningTasksOf(identity, curAccount);
      if (blockers.length && !force) {
        const msg = `账号 ${curAccount} 还有未结束的操作：${this.describeBlockers(blockers)}。请先停止/取消，或用 force 停止后再切换`;
        return fail(Object.assign(new Error(msg), { code: 'NEED_STOP', blockers }));
      }
      this.runtimeEpoch += 1; // 作废在途 connect/authorize
      const t = await this.teardownAccount(identity, curAccount, { reason: 'account-switched' });
      this._resetConnectStateByKey(this.sessionKey(identity, curAccount));
      this.state.runtime.accountId = accountId;
      this.state.runtime.connected = false;
      this.state.runtime.authorized = false;
      const acc = this.findAccount(identity, accountId);
      this.state.runtime.accountName = acc?.name || '';
      await this.publish();
      this.emit('identity', { from: identity, to: identity, active: identity, accountChanged: true, fromAccountId: curAccount, ...t });
      return ok({ switched: true, from: identity, active: identity, accountId, accountChanged: true, fromAccountId: curAccount, ...t });
    }
    if (!active) {
      this.runtimeEpoch += 1;
      this.state.runtime.identity = identity;
      this.state.runtime.accountId = accountId;
      const acc = this.findAccount(identity, accountId);
      this.state.runtime.accountName = acc?.name || '';
      await this.publish();
      this.emit('identity', { from: null, to: identity, active: identity });
      return ok({ switched: true, from: null, active: identity, accountId, stopped: [] });
    }
    const blockers = this.blockersFor(active);
    if (blockers.length && !force) {
      const msg = `当前活动身份是${IDENTITY_DEFS[active].fullLabel}，还有未结束的操作：${this.describeBlockers(blockers)}。请先停止/取消，再切换`;
      return fail(Object.assign(new Error(msg), { code: 'NEED_STOP', blockers }));
    }
    // 清理旧身份：任务 → 探测 → 遮挡 → 红包 → 授权 → 会话 → AI
    this.runtimeEpoch += 1;
    await this.stopAllOfIdentity(active);
    this.stopAllLiveWatchers();
    this.stopAllObstacles();
    const discardedRedPackets = this.discardRedPackets('identity-switched');
    for (const [k, c] of [...this.authControllers.entries()]) {
      if (!k.startsWith(`${active}::`)) continue;
      try { c.abort(); } catch {}
    }
    await this.waitAuthIdle();
    await this.closeSessionsOf(active);
    // 旧身份的出栈账号：会话真关了才复位状态，仍存活则保持
    for (const k of [...this.connectStates.keys()]) {
      if (k.startsWith(`${active}::`)) this._resetConnectStateByKey(k);
    }
    if (this.ai?.bind?.identity === active) { try { this.ai.stop(); } catch {} }
    // 切换活动身份 = 换中控台：旧身份的待确认回复随切换作废并清空，
    // 不允许「切回来再发」这种跨身份滞留（用户 2026-12-01 明确）。
    const discardedPending = this.ai?.discardPending?.('identity-switched') || 0;
    this.state.runtime.identity = identity;
    this.state.runtime.accountId = accountId;
    this.state.runtime.connected = false;
    this.state.runtime.authorized = false;
    this.state.runtime.accountName = '';
    await this.publish();
    this.emit('identity', { from: active, to: identity, active: identity, stopped: blockers, discardedPending, discardedRedPackets });
    return ok({ switched: true, from: active, active: identity, accountId, stopped: blockers, discardedPending, discardedRedPackets });
  }

  // 连接中控台：单飞 + 幂等 + 失败必复位。
  // 已连接且页面健康时直接返回（不再 reload 正在使用的页面，也不会打断在跑的任务）。
  async function connect(identity, accountId, { headless = false, force = false } = {}) {
    if (this.disposed) return this.failResult('服务已释放');
    const pe = platformSupportError(this.platform);
    if (pe) return this.failResult(pe);
    let def;
    try { def = requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    const key = this.sessionKey(identity, accountId);
    if (this.flights.has(key)) return fail(Object.assign(new Error('该账号正在连接中，请等待完成或先断开'), { code: 'BUSY' }));
    if (this.authControllers.has(key)) return fail(Object.assign(new Error('该账号正在扫码授权中，请等待完成或先取消授权'), { code: 'BUSY' }));
    const token = { kind: 'connect', epoch: this.runtimeEpoch };
    this.flights.set(key, token);
    this.setConnectState(key, 'connecting');
    try {
      const gate = await this.ensureActive(identity, accountId, { force });
      if (!gate.ok) return this.resetConnectStateAfterFailure(identity, accountId, gate.message, 'failed', gate.code);
      token.epoch = gate.epoch; // ensureActive 内的主动切换不算「被取消」
      const existing = this.sessionOf(identity, accountId);
      const healthy = Boolean(existing && existing.page && !existing.page.isClosed?.() && !existing.context?.isClosed?.());
      if (healthy && this.state.runtime.connected && this.activeIdentity() === identity && this.activeAccountId() === accountId) {
        this.setConnectState(key, 'connected');
        return ok({ identity, accountId, name: this.state.runtime.accountName, controlUrl: def.controlUrl, already: true, ...this.persistReceipt(key) });
      }
      // 目标账号有在跑的任务：刷新页面会打断它们，必须由用户显式确认
      const running = this.runningTasksOf(identity, accountId).filter(b => b.kind === 'task');
      if (running.length && !force) {
        const msg = `账号 ${accountId} 还有在跑的任务：${this.describeBlockers(running)}。重新连接会刷新中控台页面并打断它们，请先停止或用「停止并连接」`;
        this.setConnectState(key, 'failed');
        return fail(Object.assign(new Error(msg), { code: 'NEED_STOP', blockers: running }));
      }
      if (running.length && force) await this.stopAllFor(identity, accountId);
      const r = await this.runtime.getSession(key, { headless });
      // code 必须透传：目录不可写（PROFILE_NOT_WRITABLE）要和「浏览器没装」分开，客户端据此给不同处置
      if (!isOk(r)) return this.resetConnectStateAfterFailure(identity, accountId, r.error.message, 'failed', r.error.code || null);
      if (token.epoch !== this.runtimeEpoch) {
        await this.runtime.closeSession(key);
        this.setConnectState(key, 'disconnected');
        return fail(Object.assign(new Error('连接已被取消（期间发生了断开或切换）'), { code: 'ABORTED' }));
      }
      const { page } = r.value;
      // 按身份打开并校验各自中控台；跨身份地址不会被判成功
      const guard = await this.deps.connectPage(page, undefined, { identity });
      if (!isOk(guard)) {
        await this.runtime.closeSession(key);
        return this.resetConnectStateAfterFailure(identity, accountId, guard.error.message);
      }
      if (token.epoch !== this.runtimeEpoch) {
        await this.runtime.closeSession(key);
        this.setConnectState(key, 'disconnected');
        return fail(Object.assign(new Error('连接已被取消（期间发生了断开或切换）'), { code: 'ABORTED' }));
      }
      // 同一身份只保留一条会话：换账号即关闭旧会话（登录态保留在磁盘）
      await this.keepOnlySession(identity, key);
      const name = await this.deps.getAccountName(page, { identity });
      if (this._staleForWrite(token.epoch)) {
        await this.runtime.closeSession(key);
        this.setConnectState(key, 'disconnected');
        return fail(Object.assign(new Error('连接已被取消（期间发生了断开或切换）'), { code: 'ABORTED' }));
      }
      const acc = this.upsertAccount(identity, accountId, name.value, def);
      this.state.runtime.connected = true;
      this.state.runtime.identity = identity;
      this.state.runtime.accountId = accountId;
      this.state.runtime.accountName = acc.name;
      this.state.runtime.lastError = null;
      this.setConnectState(key, 'connected');
      await this.publish();
      // 登录态能不能跨重启，必须由落盘事实回答，不能因为"连上了"就默认它存住了
      return ok({ identity, accountId, name: acc.name, controlUrl: def.controlUrl, ...this.persistReceipt(key) });
    } finally {
      if (this.flights.get(key) === token) this.flights.delete(key);
    }
  }

  async function authorize(identity, accountId, { timeoutMs, force = false } = {}) {
    if (this.disposed) return this.failResult('服务已释放');
    const pe = platformSupportError(this.platform);
    if (pe) return this.failResult(pe);
    // 身份必填：用户只选择身份，不接受技术 URL；未知身份直接拒绝，绝不猜默认
    let def;
    try { def = requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    const key = this.sessionKey(identity, accountId);
    if (this.authControllers.has(key)) {
      const cur = this.authControllers.get(key);
      return this.failResult(`该账号正在${cur.identityLabel || '授权'}中，请等待完成或先点「取消授权」`);
    }
    // 同时只允许一个授权窗口（含另一身份），避免两个登录窗口并行
    if (this.authControllers.size > 0) {
      return this.failResult('已有一次扫码授权在进行中，请先完成或点「取消授权」再切换身份');
    }
    if (this.flights.has(key)) return this.failResult('该账号正在连接中，请等待完成或先断开');
    const gate = await this.ensureActive(identity, accountId, { force });
    if (!gate.ok) return this.failResult(gate.message);
    // 重新授权会新开登录标签并关闭旧中控台页：有任务在跑时必须先停，不能悄悄把页面抽走
    const running = this.runningTasksOf(identity, accountId).filter(b => b.kind === 'task');
    if (running.length && !force) {
      const msg = `账号 ${accountId} 还有在跑的任务：${this.describeBlockers(running)}。重新授权会关闭当前中控台页面并打断它们，请先停止或用「停止并授权」`;
      return fail(Object.assign(new Error(msg), { code: 'NEED_STOP', blockers: running }));
    }
    if (running.length && force) await this.stopAllFor(identity, accountId);

    const controller = new AbortController();
    controller.identityLabel = def.label;
    controller.identity = identity;
    const epoch = gate.epoch;
    this.authControllers.set(key, controller);
    this.setConnectState(key, 'authorizing');
    try {
      // 授权必须可见窗口；会话按「身份+账号」独立分区，达人/商家不共用 cookie
      const r = await this.runtime.getSession(key, { headless: false });
      // 同上：目录不可写要能让客户端分辨，不能退化成一句「授权失败」
      if (!isOk(r)) return this.resetConnectStateAfterFailure(identity, accountId, r.error.message, 'failed', r.error.code || null);
      this.emit('auth', {
        identity, accountId,
        status: 'awaiting_scan',
        label: def.label,
        authorizeUrl: def.authorizeUrl,
        message: `已打开${def.fullLabel}授权窗口，请用抖音 App 扫码；本工具不读取账号密码。可随时点「取消授权」。`,
      });
      // 授权必须在「账号作用域」里新开标签打开登录页：
      // 抖店有小反爬，直接在当前中控台页 goto 登录地址会打乱登录页样式。
      // 新标签由 runtime.newTab(sk) 创建，sk 即「身份::账号」，绝不跨账号串用 cookie。
      const loginR = await this.deps.login(r.value.page, controller.signal, {
        ...(timeoutMs ? { timeoutMs } : {}),
        identity,
        openTab: (url) => this.runtime.newTab(key, url),
      });
      if (this.runtimeEpoch !== epoch) {
        // 期间发生了断开/切换：绝不回写账号或 authorization 状态
        await this.runtime.closeSession(key);
        this.setConnectState(key, 'disconnected');
        return fail(Object.assign(new Error('授权已被取消（期间发生了断开或切换）'), { code: 'ABORTED' }));
      }
      if (!isOk(loginR)) {
        await this.runtime.closeSession(key);
        const cancelled = controller.signal.aborted;
        const msg = cancelled ? `已取消${def.label}` : loginR.error.message;
        this.emit('auth', { identity, accountId, status: cancelled ? 'cancelled' : 'failed', label: def.label, message: msg });
        return this.resetConnectStateAfterFailure(identity, accountId, msg, cancelled ? 'disconnected' : 'failed');
      }
      await this.keepOnlySession(identity, key);
      // 登录页已换到账号作用域新标签：会话主页面同步过去（等价 browserSession.page = newPage）。
      // 不换的话，后面的「连接中控台 / 弹窗 / 发言」仍会操作那个已被关闭的旧页。
      const authPage = loginR.value && typeof loginR.value === 'object' && loginR.value.page ? loginR.value.page : null;
      if (authPage) r.value.page = authPage;
      const name = await this.deps.getAccountName(r.value.page, { identity });
      if (this._staleForWrite(epoch)) {
        await this.runtime.closeSession(key);
        this.setConnectState(key, 'disconnected');
        return fail(Object.assign(new Error('授权已被取消（期间发生了断开或切换）'), { code: 'ABORTED' }));
      }
      const acc = this.upsertAccount(identity, accountId, name.value, def);
      // 授权成功不等于连上中控台：身份已知，但 connected 必须为 false，
      // 用户要再点「连接中控台」按身份校验（旧实现在已连接状态重新授权后会残留 connected=true）
      this.state.runtime.identity = identity;
      this.state.runtime.accountId = accountId;
      this.state.runtime.accountName = acc.name;
      this.state.runtime.authorized = true;
      this.state.runtime.connected = false;
      this.setConnectState(key, 'disconnected');
      await this.publish();
      this.emit('auth', { identity, accountId, status: 'authorized', label: def.label, name: acc.name });
      // 授权正是写 cookie 的时刻：回执必须在「登录之后」重算——启动瞬间的目录可写不代表这次 cookie 落盘。
      // 复检会关闭会话再用同一目录重开读回 cookie（唯一能强制 flush 的时点），窗口会闪一下。
      const persist = await this.runtime.verifyAuthorizationPersisted(key, { headless: true });
      // 复检期间可能发生断开/切换/dispose：写回前再核对一次代次，绝不把已被作废的授权回执交给客户端
      if (this._staleForWrite(epoch)) {
        await this.runtime.closeSession(key);
        this.setConnectState(key, 'disconnected');
        return fail(Object.assign(new Error('授权已被取消或中断'), { code: 'ABORTED' }));
      }
      return ok({ identity, accountId, name: acc.name, authorizeUrl: def.authorizeUrl, ...this.persistReceipt(key, persist) });
    } finally {
      this.authControllers.delete(key);
    }
  }

  // 释放时中止全部进行中的授权等待（不阻塞 dispose）
  function cancelAllAuth() {
    // 只 abort，不 clear：紧随的 waitAuthIdle() 要等 authorize 的 finally 真正删除键，
    // 立刻 clear 会让「浏览器还没关闭就并发删盘」的竞态重新出现。
    for (const [, controller] of this.authControllers) { try { controller.abort(); } catch {} }
  }
  // 取消进行中的扫码授权：只中止「本身份+本账号」的等待并回收其浏览器
  async function cancelAuthorize(identity, accountId) {
    try { requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    const sk = this.sessionKey(identity, accountId);
    const controller = this.authControllers.get(sk);
    if (!controller) return this.failResult('当前没有进行中的授权');
    controller.abort();
    return ok({ identity, accountId, cancelled: true });
  }
  // 取消任意身份下的进行中授权（仅当用户未指明身份时的显式兜底）
  async function cancelAnyAuthorize(accountId) {
    const keys = [...this.authControllers.keys()].filter(k => k.endsWith(`::${accountId}`));
    if (!keys.length) return this.failResult('当前没有进行中的授权');
    for (const k of keys) { try { this.authControllers.get(k)?.abort(); } catch {} }
    return ok({ cancelled: keys.length });
  }

  // 断开：停止全部任务并回收全部会话（这是显式的「全部断开」，不是身份作用域操作）
  async function disconnect() {
    this.runtimeEpoch += 1; // 作废在途 connect/authorize
    // 先中止在途扫码授权：否则断开后授权仍会完成，并重新写回 authorized/账号记录
    this.cancelAllAuth();
    const authIdle = await this.waitAuthIdle();
    // 先停开播探测，再停任务——两者都持有页面句柄，页面关掉后再停会空转
    this.stopAllLiveWatchers();
    await this.stopAllTasks();
    this.stopAllObstacles();
    try { this.ai?.stop?.(); } catch {}
    try { this.ai?.discardPending?.('disconnected'); } catch {}
    const targets = this.runtime.listSessions();
    for (const id of targets) await this.runtime.closeSession(id);
    // 全部断开：所有账号的连接状态都必须显式复位，不能让界面继续显示已连接
    for (const k of [...this.connectStates.keys()]) this.setConnectState(k, 'disconnected');
    this.state.runtime.connected = false;
    this.state.runtime.identity = null;
    this.state.runtime.accountId = null;
    this.state.runtime.accountName = '';
    this.state.runtime.authorized = false;
    this.clearTaskStates('');
    await this.publish();
    this.emit('auth', { status: 'disconnected' });
    return ok({ disconnected: targets.length, authIdle });
  }

  // 有界等待在途扫码授权退出（authorize 的 finally 会清 authControllers）
  async function waitAuthIdle(timeoutMs = 5000) {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    while (this.authControllers.size > 0 && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 20));
    }
    return this.authControllers.size === 0;
  }
  // 清掉某账号在评论流里的记录：账号被清除后不该再把它的评论留在界面上
  function dropListenerPartition(identity, accountId) {
    const ls = this.state.listenerState;
    if (!ls) return;
    if (ls.partitions && typeof ls.partitions === 'object') {
      delete ls.partitions[this.sessionKey(identity, accountId)];
    }
    if (Array.isArray(ls.recent)) {
      ls.recent = ls.recent.filter(c => !(c && c.identity === identity && c.accountId === accountId));
    }
  }
  // 清空「最近一次会话」的运行态（会话没了就不该再声称已连接/已授权）
  function resetRuntimeAfterPurge() {
    this.state.runtime.connected = false;
    this.state.runtime.identity = null;
    this.state.runtime.accountId = null;
    this.state.runtime.accountName = '';
    this.state.runtime.authorized = false;
  }

  // 清除：只作用于「本身份+本账号」——任务、监听、配置、账号记录、登录目录
  // 顺序铁律：先删磁盘并回读确认，再改 state。删盘失败就保留账号记录并标 purgeFailed 供重试，
  // 否则用户既看不到这条账号、也无法再对它点「清除」，登录态会永久留在磁盘上。
  async function purgeAccount(identity, accountId) {
    try { requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    this.runtimeEpoch += 1; // 作废在途 connect/authorize
    const key = this.sessionKey(identity, accountId);
    // 1) 先中止该账号在途授权：授权完成后会重新写回账号与 profile
    const auth = this.authControllers.get(key);
    if (auth) {
      try { auth.abort(); } catch {}
      await this.waitAuthIdle();
    }
    // 2) 停任务/探测/遮挡/AI，并作废该账号的红包快照
    await this.stopAllFor(identity, accountId);
    this.stopLiveWatcherKey(key);
    this.stopObstacleFor(identity, accountId);
    if (this.ai?.bind && this.ai.bind.identity === identity && this.ai.bind.accountId === accountId) {
      try { this.ai.stop(); } catch {}
    }
    this.discardRedPacketsFor(identity, accountId, 'account-purged');
    // 3) 先删磁盘并回读校验。
    // 历史目录名是纯字符替换（中文/特殊字符→下划线），不同账号可能撞到同一名字；
    // 若目标 legacy 目录同时是另一个账号的历史目录，宁可保留它也不误删别人的登录态。
    let keepLegacy = false;
    try {
      const legacy = this.runtime.legacyUserDataDir(key);
      keepLegacy = this.state.accounts.some(a => {
        if (!a || a.id === accountId && a.identity === identity) return false;
        try { return this.runtime.legacyUserDataDir(this.sessionKey(a.identity, a.id)) === legacy; }
        catch { return false; }
      });
      if (keepLegacy) this.logger.warn?.('历史登录目录与其他账号重名，已保留该目录（未删除）：' + key);
    } catch {}
    const r = await this.runtime.purgeAccount(key, { keepLegacy });
    if (!isOk(r)) {
      const acc = this.findAccount(identity, accountId);
      if (acc) acc.purgeFailed = { at: Date.now(), message: r.error.message };
      await this.publish();
      return r;
    }
    // 4) 磁盘确认已删除后才改状态
    this.state.accounts = this.state.accounts.filter(a => !(a.id === accountId && a.identity === identity));
    delete this.state.configs[key];
    // 账号已删：连接状态一并移除，账号都不存在了不该留状态
    this.connectStates.delete(key);
    // 该账号的任务状态一并清掉：账号已删除，界面不该再显示它的任务
    this.clearTaskStates(`${key}:`);
    if (this.state.runtime.identity === identity && this.state.runtime.accountId === accountId) {
      this.state.runtime.connected = false;
      this.state.runtime.identity = null;
      this.state.runtime.accountId = null;
      this.state.runtime.accountName = '';
      this.state.runtime.authorized = false;
    }
    // 该账号的评论分区与红包 token 同步清掉（账号已不存在，界面不该再显示它的评论）
    this.dropListenerPartition(identity, accountId);
    await this.publish();
    this.emit('auth', { identity, accountId, status: 'purged' });
    return ok({ identity, accountId, purged: true });
  }

  // 全部清除：必须由用户显式选择（scope=all），不因单身份清除而触发。
  // 关键：不遍历「当前打开的会话」，而是扫描 browser-profiles 下全部目录——
  // 没打开会话的账号，磁盘登录态同样必须被删掉，否则就是假清除。
  async function purgeAll() {
    this.runtimeEpoch += 1; // 作废在途 connect/authorize
    // 账号全部清除：不留任何连接状态
    this.connectStates.clear();
    // 1) 中止全部在途授权并等它们退出（避免授权完成后再写回账号/profile）
    this.cancelAllAuth();
    const authIdle = await this.waitAuthIdle();
    // 2) 停一切任务/探测/遮挡/AI/评论分区/红包 token
    this.stopAllLiveWatchers();
    await this.stopAllTasks();
    this.stopAllObstacles();
    try { this.ai?.stop?.(); } catch {}
    try { this.ai?.discardPending?.('purged-all'); } catch {}
    this.discardRedPackets('purged-all');
    this.state.listenerState = { recent: [], partitions: {} };
    // 3) 扫盘删除全部 profile 并逐个回读
    const r = await this.runtime.purgeAllProfiles();
    const failedDirs = isOk(r) ? [] : (r.error?.failed || []).map(f => f.dir);
    if (!isOk(r)) {
      // 只保留「目录确实没删掉」的账号记录，其余确实已清；
      // 保留的记录带 purgeFailed，用户可重试清除，不会出现「账号没了但磁盘还在」。
      const kept = this.state.accounts.filter(acc => acc.identity && failedDirs.includes(profileDirName(this.sessionKey(acc.identity, acc.id))));
      const keptKeys = new Set(kept.map(acc => this.configKey(acc.identity, acc.id)));
      this.state.accounts = kept.map(acc => ({ ...acc, purgeFailed: { at: Date.now(), message: '登录目录删除失败，可重试清除' } }));
      for (const k of Object.keys(this.state.configs)) {
        if (k === 'ai' || keptKeys.has(k)) continue;
        delete this.state.configs[k];
      }
      this.clearTaskStates('');
      this.resetRuntimeAfterPurge();
      await this.publish();
      this.emit('auth', { status: 'purged-all', failed: failedDirs.length });
      return fail(Object.assign(
        new Error(`有 ${failedDirs.length} 个账号登录目录未能删除（被占用或权限不足），已保留这些账号记录供重试；其余已清除`),
        { code: 'PURGE_FAILED', failed: failedDirs },
      ));
    }
    this.state.accounts = [];
    this.clearTaskStates('');
    this.state.configs = this.state.configs.ai ? { ai: this.state.configs.ai } : {};
    this.resetRuntimeAfterPurge();
    await this.publish();
    this.emit('auth', { status: 'purged-all' });
    return ok({ removedDirs: isOk(r) ? r.value.removed : 0, authIdle });
  }

export function installAccountsService(domain) {
  Object.assign(domain, { persistReceipt, sessionKey, taskKey, key, configKey, sessionOf, findAccount, upsertAccount, senderFor, activeIdentity, activeAccountId, blockersFor, describeBlockers, closeSessionsOf, keepOnlySession, stopAllOfIdentity, flightOf, connectStateOf, setConnectState, runningTasksOf, teardownAccount, resetConnectStateAfterFailure, _staleForWrite, _resetConnectStateByKey, ensureActive, assertActive, accountScopeError, clearTaskStates, setTaskState, failResult, sendUnconfirmed, switchIdentity, connect, authorize, cancelAllAuth, cancelAuthorize, cancelAnyAuthorize, disconnect, waitAuthIdle, dropListenerPartition, resetRuntimeAfterPurge, purgeAccount, purgeAll });
  return domain;
}
