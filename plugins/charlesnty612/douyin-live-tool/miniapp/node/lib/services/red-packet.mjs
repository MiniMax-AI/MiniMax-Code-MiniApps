// red-packet 服务：红包/福袋编排（不可逆业务动作）。纯搬迁——函数体逐字取自 domain.mjs，
// 含夹在 AI 段的 redPacketSnapshot（它属红包能力，一并迁出，不留 domain）。
// install 把方法装回 domain 实例，所有 this.X 仍指向同一份状态，调用方零改动。
// 服务之间不互相 import；只依赖 ports / 纯工具（result / identity / red-packet 纯模块）。
import { ok, fail, isOk } from '../result.mjs';
import { isKnownIdentity, requireIdentityDef, IDENTITY_DEFS } from '../identity.mjs';
import { isValidExpectation } from '../red-packet.mjs';

// 红包预览 token：短时效 + 数量上限。预览快照只对「刚看过的那一次投放」有效，
// 几小时前的金额/份数可能早已变化，绝不能长期可复用。
export const RED_PACKET_TOKEN_TTL_MS = 3 * 60 * 1000;
export const RED_PACKET_TOKEN_MAX = 5;

  function redPacketSnapshot() {
    const list = [];
    for (const [token, item] of this.pendingRedPacket) {
      list.push({ token, identity: item.identity, accountId: item.accountId, expectation: item.expectation, at: item.at });
    }
    return {
      pending: list,
      // 不可逆标记：投放/作废一旦发生就置位，直到用户人工核查后显式清除
      irreversible: this.state.runtime.irreversible || null,
    };
  }

  // ===== 红包 / 福袋投放（不可逆业务动作）=====
  // 两条铁律：
  //   1. 预览只读，金额读不到就不许投放；
  //   2. 投放必须用「本次预览」发出的一次性 token，且最近发生过不可逆操作时一律拒绝重试。
  async function previewRedPacket(identity, accountId) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s || !s.page) return this.failResult('请先连接抖音中控台，再预览红包');
    if (this.state.runtime.irreversible) {
      return this.failResult('上一次红包操作已发生不可逆动作（作废或投放），请先到中控台人工核查当前红包状态，再点「我已核查」清除标记');
    }
    const r = await this.deps.previewRedPacket(s.page, { sleep: this.jobs.abortableDelay });
    if (!isOk(r)) return this.failResult(r.error.message);
    const preview = r.value || {};
    if (!isValidExpectation({ identity: preview.identity, amount: preview.amount, count: preview.count })) {
      return this.failResult('预览到的红包金额/身份不可用（金额未读到或为 0）：为避免误投放，本工具不允许确认');
    }
    // 新预览到来前清理：过期项 + 同账号旧预览（同账号重预览后，旧快照不该还能投放）
    this.prunePendingRedPackets();
    const token = 'rp-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    this.pendingRedPacket.set(token, {
      identity, accountId, at: Date.now(),
      expiresAt: Date.now() + RED_PACKET_TOKEN_TTL_MS,
      expectation: { identity: preview.identity, amount: preview.amount, count: preview.count ?? null },
    });
    for (const [k, item] of [...this.pendingRedPacket]) {
      if (k !== token && item.identity === identity && item.accountId === accountId) this.pendingRedPacket.delete(k);
    }
    // 上限兜底：token 只增不减会让预览无限堆积
    while (this.pendingRedPacket.size > RED_PACKET_TOKEN_MAX) {
      const oldest = [...this.pendingRedPacket.entries()].sort((a, b) => (a[1].at || 0) - (b[1].at || 0))[0];
      if (!oldest) break;
      this.pendingRedPacket.delete(oldest[0]);
    }
    await this.publish();
    return ok({ token, expiresAt: Date.now() + RED_PACKET_TOKEN_TTL_MS, ttlMs: RED_PACKET_TOKEN_TTL_MS, ...preview });
  }
  async function sendRedPacket(identity, accountId, { token, duration, confirm } = {}) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    if (confirm !== true) return this.failResult('投放红包不可撤回，必须显式确认后再提交');
    if (this.state.runtime.irreversible) {
      return this.failResult('上一次红包操作已发生不可逆动作，请先人工核查并点「我已核查」清除标记，再重新预览投放');
    }
    const tokenKey = String(token || '');
    const pending = this.pendingRedPacket.get(tokenKey);
    if (!pending) return this.failResult('预览已失效：请重新预览并在预览结果上确认投放');
    // 先校验身份/账号/时效，再消费：不匹配时保留 token，
    // 用户切回正确账号仍能用这份预览（旧实现先 delete，误点一下就白预览了）。
    if (pending.identity !== identity || pending.accountId !== accountId) {
      return this.failResult('预览与当前身份/账号不一致：请切回该账号再投放（本次未消费这份预览）');
    }
    if (pending.expiresAt && Date.now() > pending.expiresAt) {
      this.pendingRedPacket.delete(tokenKey);
      return this.failResult('预览已过期（有效期 ' + Math.round(RED_PACKET_TOKEN_TTL_MS / 1000) + ' 秒）：请重新预览后再投放');
    }
    // 一次性：校验通过后立即消费，避免用同一份快照反复提交
    this.pendingRedPacket.delete(tokenKey);
    const s = this.sessionOf(identity, accountId);
    if (!s || !s.page) return this.failResult('请先连接抖音中控台，再投放红包');

    let irreversible = false;
    const res = await this.deps.sendRedPacket(s.page, {
      duration: String(duration || ''),
      expectation: pending.expectation,
      sleep: this.jobs.abortableDelay,
      onIrreversible: () => {
        irreversible = true;
        // 不可逆事实必须立刻落盘：后续即使任务被取消也要留下"需要人工核查"
        this.state.runtime.irreversible = {
          kind: 'red-packet', at: Date.now(), identity, accountId,
          expectation: pending.expectation,
        };
        this.emit('red-packet', { identity, accountId, irreversible: true, expectation: pending.expectation });
        void this.publish().catch(() => {});
      },
    });
    // 结果优先，落盘其次：Store 写失败不能把「明确的业务失败」变成含糊的 500，
    // 也不能抹掉「已发生不可逆操作」这个更重要的信息。
    let persistError = null;
    try { await this.publish(); } catch (e) { persistError = e?.message || String(e); }
    if (!isOk(res)) {
      // 模块层在提交点上已给出"不可逆需人工核查"的准确表述：不重复追加，
      // 但仍以本地回调状态兜底（防止未来模块漏报时 domain 侧把它说成普通失败）
      let msg = irreversible && !/不可逆/.test(res.error.message)
        ? res.error.message + '（已发生不可逆操作：作废或投放已提交，请到中控台人工核查红包状态）'
        : res.error.message;
      if (persistError) msg += '（状态落盘失败：' + persistError + '，重启后可能丢失本次标记，请优先到中控台核查）';
      return this.failResult(msg);
    }
    if (persistError) {
      this.logger.warn('红包结果已返回但状态落盘失败：' + persistError);
      return ok({ ...(res.value || {}), irreversible, persistError });
    }
    return ok({ ...(res.value || {}), irreversible });
  }
  // 人工核查后清除不可逆标记（唯一清除入口，必须由用户显式调用并指明身份）。
  //
  // 为什么必须带身份：达人与抖店商家共用同一个 state 文件，标记却是「某个账号的红包
  // 刚被作废/投放」这一具体事实。若不带身份就能清，B 身份可以一键抹掉 A 身份的警告，
  // A 再预览时就会以为"没人被阻断"——这正是跨身份串号。
  // 兼容旧状态：早期状态里可能没有 identity 字段，此时按"当前活动身份"认定归属，
  // 仍要求调用方显式给出身份，绝不做无身份清除。
  async function clearIrreversible(identity, accountId) {
    // 先自己判一次，给用户可读的提示；不要让 requireIdentityDef 的
    // "未知身份：undefined（只接受 talent / merchant）" 这种内部措辞直接暴露到界面
    if (!isKnownIdentity(identity)) {
      return this.failResult('请先选择身份（达人（巨量百应）或抖店商家）后再清除不可逆标记：标记属于具体身份，不能用另一个身份清除');
    }
    try { requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    const flag = this.state.runtime.irreversible;
    if (!flag) return ok({ cleared: false, reason: 'none' });
    const owner = isKnownIdentity(flag.identity) ? flag.identity : this.activeIdentity();
    if (owner && owner !== identity) {
      return this.failResult('当前不可逆标记属于' + IDENTITY_DEFS[owner].fullLabel + '：请切换回该身份、人工核查后再清除，不能用另一身份清掉它的警告');
    }
    // 账号也必须对上：同身份下另一个账号不能清掉这条警告（标记属于某个账号的具体事实）。
    // 历史数据缺 accountId 时按当前活动账号兼容。
    const ownerAccount = typeof flag.accountId === 'string' && flag.accountId ? flag.accountId : this.activeAccountId();
    // 标记有归属账号时，调用方省略/传空 accountId 一律拒绝：不能绕过账号归属校验。
    if (ownerAccount && (!accountId || ownerAccount !== accountId)) {
      return this.failResult('当前不可逆标记属于账号 ' + ownerAccount + '：请切回该账号、人工核查后再清除，不能用账号 ' + accountId + ' 清掉它的警告');
    }
    this.state.runtime.irreversible = null;
    await this.publish();
    return ok({ cleared: true, owner: owner || identity, accountId: ownerAccount || accountId || null });
  }
  // 清掉已过期的预览 token（每次预览/投放前调用，避免过期项长期留在快照里）
  function prunePendingRedPackets(now = Date.now()) {
    let n = 0;
    for (const [token, item] of [...this.pendingRedPacket]) {
      if (item.expiresAt && now > item.expiresAt) { this.pendingRedPacket.delete(token); n++; }
    }
    return n;
  }
  // 按账号作废红包预览 token：清除/换账号只影响该账号，不牵连另一身份
  function discardRedPacketsFor(identity, accountId, reason) {
    let n = 0;
    for (const [token, item] of [...this.pendingRedPacket]) {
      if (item.identity === identity && item.accountId === accountId) { this.pendingRedPacket.delete(token); n++; }
    }
    if (n) this.emit('red-packet', { discarded: n, reason: reason || 'discarded' });
    return n;
  }
  function discardRedPackets(reason) {
    const n = this.pendingRedPacket.size;
    this.pendingRedPacket.clear();
    if (n) this.emit('red-packet', { discarded: n, reason: reason || 'discarded' });
    return n;
  }


export function installRedPacketService(domain) {
  Object.assign(domain, { redPacketSnapshot, previewRedPacket, sendRedPacket, clearIrreversible, prunePendingRedPackets, discardRedPacketsFor, discardRedPackets });
  return domain;
}
