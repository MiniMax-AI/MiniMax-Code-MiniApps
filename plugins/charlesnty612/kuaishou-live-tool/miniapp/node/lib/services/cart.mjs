// 小黄车服务：货架/读车/上下车/讲解/结算
// 从 domain.mjs 纯搬迁，无行为变更。只依赖 ports / store / 纯工具，不 import 其它服务。
import { ok, fail, AppError } from '../result.mjs';
import { applyShelfOne, SHELF_STATE_TEXT } from '../shelf-service.mjs';
import {
  CART_WRITE, readCart, addToCart, removeFromCart, explainItem, currentExplaining,
  detectLiveStreamId,
} from '../cart-service.mjs';
import {
  planSettlement, defaultSettleExemptIds, settlementGate, maskLiveStreamId, EXPLAIN_MIN_INTERVAL_MS, CART_TARGET, CART_BATCH,
} from '../cart.mjs';
import { buildShelfOwnerView } from '../shared/shelf-view.mjs';
import { toStringIds, toIntIds } from '../shared/id-list.mjs';
import { buildCartItems, settleMessage, settleDryRunMessage } from '../shared/cart-view.mjs';

const SHELF_STATE_UNKNOWN_ROW = 'unknown';

export function createCartService(deps) {
  const { catalogStore, clientFactory, cookiesFor, ensureLiveId, explainSleep, explainThrottleFor, liveSessions, liveView, log, now, recordCartAdded, recordExplained, requireAccount, runExclusive, shelfOwner, snapshotTrackerFor, stats } = deps;

  async function svc_probeLive({ accountId } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const cookies = await cookiesFor(id);
    if (!cookies) return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    return runExclusive(id, { label: '探测直播间' }, async () => {
      const client = clientFactory({ accountId: id, cookies, signal: undefined });
      const probe = await detectLiveStreamId(client);
      if (probe.id === null) {
        await log(id, 'warn', 'live_probe_failed', probe.reason || '没有读到直播间 ID');
        liveSessions.delete(id);
        return fail(new AppError('NO_LIVE_STREAM', probe.reason || '没有读到当前直播间 ID'));
      }
      liveSessions.set(id, { id: probe.id, at: now() });
      await log(id, 'info', 'live_probe', '已定位直播间 ' + maskLiveStreamId(probe.id), { live: maskLiveStreamId(probe.id) });
      return ok(liveView(id));
    });
  }

  /** 清掉这一场的直播间 ID（换场/下播后必须清，否则写车会打到上一场）。 */
  async function svc_clearLive({ accountId } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    liveSessions.delete(id);
    snapshotTrackerFor(id).reset();
    await log(id, 'warn', 'live_cleared', '已清掉本场直播间 ID 与快照计数');
    return ok(liveView(id));
  }

  /**
   * C8：把一个商品加进「我的推广货架」。
   *
   * 三态原样回给界面：success / failure / unknown。
   * unknown 的意思就是「不知道上架没有」——界面必须显示成待确认，且不提供
   * 「自动重试」按钮；用户要重试是用户的决定，不是我们的自动补偿写。
   */
  async function svc_shelveItems({ accountId, ids = [] } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const list = toStringIds(ids);
    if (!list.length) return fail(new AppError('BAD_REQUEST', '请先勾选要上架的商品'));
    const cookies = await cookiesFor(id);
    if (!cookies) return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));

    return runExclusive(id, { label: '加货架' }, async () => {
      const client = clientFactory({ accountId: id, cookies, signal: undefined });
      const rows = [];
      let succeeded = 0;
      let failed = 0;
      let unknown = 0;
      let authRequired = 0;
      for (const rid of list) {
        const local = catalogStore.findLocal(id, rid);
        if (!local) {
          rows.push({ relItemId: rid, state: SHELF_STATE_UNKNOWN_ROW, detail: '本地库里没有这件商品（可能已被删除）', title: '' });
          unknown += 1;
          continue;
        }
        if (!String(local.distributeItemId || '').trim()) {
          // 缺少分销商品 ID 时不能拿空串顶替：平台会把它当真实条件写错货架关系。
          rows.push({
            relItemId: rid, title: local.title, state: 'failure',
            detail: '这件商品没有分销商品 ID，无法加货架（请在本地库删除后重新按 ID 导入一次）',
          });
          await catalogStore.markShelfResult(id, rid, { state: 'failure', detail: '缺少分销商品 ID' });
          failed += 1;
          continue;
        }
        const out = await applyShelfOne({
          client, relItemId: rid, distributeItemId: local.distributeItemId,
          commissionId: local.bestCommissionId || null, sellerName: local.seller,
        });
        if (out.sessionInvalid) {
          await log(id, 'error', 'shelf_session_invalid', '加货架过程中登录态失效，已停止本批');
          return fail(new AppError('SESSION_INVALID', '登录态已失效，请重新扫码授权后再上架'));
        }
        const marked = await catalogStore.markShelfResult(id, rid, {
          state: out.state, authRequired: out.authRequired, detail: out.detail,
        });
        rows.push({
          relItemId: rid, title: local.title, state: out.state,
          detail: out.detail, remind: out.remind, authRequired: out.authRequired,
          writeCalls: out.writeCalls, shelvedAt: marked.shelvedAt || 0,
          stateText: SHELF_STATE_TEXT[out.state] || out.state,
        });
        if (out.state === 'success') succeeded += 1;
        else if (out.state === 'unknown') unknown += 1;
        else { failed += 1; if (out.authRequired) authRequired += 1; }
        const level = out.state === 'success' ? 'info' : (out.state === 'unknown' ? 'warn' : 'warn');
        await log(id, level, 'shelf_' + out.state,
          SHELF_STATE_TEXT[out.state] + '：' + String(local.title || rid).slice(0, 60)
          + (out.detail ? '（' + out.detail + '）' : ''),
          { item: rid, writes: out.writeCalls, authRequired: out.authRequired });
      }
      const message = '上架完成：成功 ' + succeeded + ' / 失败 ' + failed
        + (unknown ? ' / 待确认 ' + unknown + '（平台没给明确结果，未重发写请求）' : '')
        + (authRequired ? '；其中 ' + authRequired + ' 件需你到快手侧手动上架一次完成授权' : '');
      return ok({
        rows, succeeded, failed, unknown, authRequired, message,
        accountId: id,
        catalog: catalogStore.snapshot(id), live: liveView(id),
      });
    });
  }

  /** C11：读当前车上商品与成交件数（纯读，不进单例——它不改变任何状态）。 */
  async function svc_readCart({ accountId } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const cookies = await cookiesFor(id);
    if (!cookies) return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    const client = clientFactory({ accountId: id, cookies, signal: undefined });
    const fresh = await readCart(client);
    if (!fresh.ok) {
      await log(id, 'warn', 'cart_read_failed', '读小黄车失败：' + fresh.reason);
      return ok({
        ok: false, reason: fresh.reason, items: [], unknownSales: 0,
        live: liveView(id), fixedIds: catalogStore.fixedIds(id).size,
      });
    }
    const fixed = catalogStore.fixedIds(id);
    const items = buildCartItems({
      ids: fresh.ids, sales: fresh.sales, fixedIds: fixed, localRows: catalogStore.listLocal(id),
    });
    const unknownSales = items.filter((x) => x.sold === null).length;
    await log(id, 'info', 'cart_read',
      '读车：车上 ' + items.length + ' 件' + (unknownSales ? '（' + unknownSales + ' 件成交读不到）' : ''),
      { count: items.length, unknownSales, dup: fresh.dupCount });
    return ok({
      ok: true, items, count: items.length, unknownSales,
      dupCount: fresh.dupCount, fixedIds: fixed.size, live: liveView(id),
    });
  }

  /** C9：上车。ids 里已经在车上的会被跳过，重复点不会挂两次。 */
  async function svc_addToCart({ accountId, ids = [] } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const list = toIntIds(ids);
    if (!list.length) return fail(new AppError('BAD_REQUEST', '请先勾选要上车的商品'));
    const cookies = await cookiesFor(id);
    if (!cookies) return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    return runExclusive(id, { label: '上车' }, async () => {
      const client = clientFactory({ accountId: id, cookies, signal: undefined });
      const live = await ensureLiveId(id, client);
      if (!live.id) {
        await log(id, 'warn', 'cart_add_no_live', live.reason || '没有直播间 ID');
        return fail(new AppError('NO_LIVE_STREAM', live.reason || '没有读到当前直播间，请先开播并点「探测直播间」'));
      }
      const out = await addToCart({ client, liveStreamId: live.id, ids: list, sleep: explainSleep || undefined });
      const track = snapshotTrackerFor(id);
      track.note(out);
      if (out.readFailed) {
        await log(id, 'warn', 'cart_add_read_failed', out.errText);
        return ok({ ...out, live: liveView(id), message: out.errText });
      }
      if (out.added) await catalogStore.markCartAdded(id, list);
      if (out.notOnShelf && out.notOnShelf.length) {
        await catalogStore.markNotOnShelf(id, out.notOnShelf);
      }
      if (out.outcome === 'unknown') {
        await log(id, 'warn', 'cart_add_unknown',
          '上车结果未知（平台没有确认，且回查也读不出车况）：未重发写请求',
          { items: list.length });
      } else if (out.outcome === 'ok') {
        await log(id, 'info', 'cart_add', '上车 +' + out.added + ' 件，车上 ' + (out.ids || []).length, { added: out.added });
        if (out.added) await recordCartAdded(id, out.added);
      } else {
        await log(id, 'warn', 'cart_add_failed', '上车失败：' + out.errText);
      }
      return ok({
        ...out,
        live: liveView(id),
        catalog: catalogStore.snapshot(id),
        accountId: id,
        message: out.outcome === 'ok' ? '上车 +' + out.added + ' 件'
          : (out.outcome === 'unknown' ? '结果未知：平台未确认，已只读回查过，不会自动重发' : '上车失败：' + out.errText),
      });
    });
  }

  /** C9：下车。不在车上的 id 直接忽略。 */
  async function svc_removeFromCart({ accountId, ids = [] } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const list = toIntIds(ids);
    if (!list.length) return fail(new AppError('BAD_REQUEST', '请先勾选要下车的商品'));
    const cookies = await cookiesFor(id);
    if (!cookies) return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    return runExclusive(id, { label: '下车' }, async () => {
      const client = clientFactory({ accountId: id, cookies, signal: undefined });
      const live = await ensureLiveId(id, client);
      if (!live.id) {
        await log(id, 'warn', 'cart_remove_no_live', live.reason || '没有直播间 ID');
        return fail(new AppError('NO_LIVE_STREAM', live.reason || '没有读到当前直播间，请先开播并点「探测直播间」'));
      }
      const out = await removeFromCart({ client, liveStreamId: live.id, ids: list, sleep: explainSleep || undefined });
      const track = snapshotTrackerFor(id);
      track.note(out);
      if (out.readFailed) {
        await log(id, 'warn', 'cart_remove_read_failed', out.errText);
        return ok({ ...out, live: liveView(id), message: out.errText });
      }
      if (out.outcome === 'unknown') {
        await log(id, 'warn', 'cart_remove_unknown', '下车结果未知（未重发写请求）', { items: list.length });
      } else if (out.outcome === 'ok') {
        await log(id, 'info', 'cart_remove', '下车 -' + out.removed + ' 件，车上 ' + (out.ids || []).length, { removed: out.removed });
      } else {
        await log(id, 'warn', 'cart_remove_failed', '下车失败：' + out.errText);
      }
      return ok({
        ...out, live: liveView(id),
        message: out.outcome === 'ok' ? '下车 -' + out.removed + ' 件'
          : (out.outcome === 'unknown' ? '结果未知：平台未确认，已只读回查过，不会自动重发' : '下车失败：' + out.errText),
      });
    });
  }

  /**
   * C10：开始讲解（覆盖语义）。同品重复 start 返回 21 = 已在讲，按成功处理。
   * 两次 start 至少间隔 2.5 秒（节流按账号共享，见 cart-service.explainWaitMs）。
   */
  async function svc_explainItem({ accountId, relItemId = '' } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const rid = String(relItemId ?? '').trim();
    if (!rid) return fail(new AppError('BAD_REQUEST', '请先选择要讲解的商品'));
    const cookies = await cookiesFor(id);
    if (!cookies) return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    return runExclusive(id, { label: '讲解' }, async () => {
      const client = clientFactory({ accountId: id, cookies, signal: undefined });
      const live = await ensureLiveId(id, client);
      if (!live.id) {
        await log(id, 'warn', 'explain_no_live', live.reason || '没有直播间 ID');
        return fail(new AppError('NO_LIVE_STREAM', live.reason || '没有读到当前直播间，请先开播并点「探测直播间」'));
      }
      const out = await explainItem({
        client, liveStreamId: live.id, itemId: rid,
        throttle: explainThrottleFor(id), sleep: explainSleep || undefined,
      });
      const text = out.kind === 'already' ? '这件商品已经在讲解中（平台返回 21，视为已覆盖）'
        : (out.ok ? '已开始讲解' : ('讲解未成功：' + out.text));
      const level = out.ok ? 'info' : 'warn';
      await log(id, level, 'explain_' + out.kind, text, { item: rid, retried: Boolean(out.retried) });
      if (out.ok) {
        await recordExplained(id, rid);
        await catalogStore.markExplained(id, rid);
      }
      return ok({
        ...out, text, live: liveView(id),
        stats: stats.snapshot(id),
      });
    });
  }

  /** B3：读「当前正在讲解的商品」。只用于显示与一致性核对，不作为写依据。 */
  async function svc_readExplaining({ accountId } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const cookies = await cookiesFor(id);
    if (!cookies) return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    const client = clientFactory({ accountId: id, cookies, signal: undefined });
    const cid = await currentExplaining(client);
    if (cid === null) return ok({ itemId: null, title: '', live: liveView(id), readable: true });
    const row = catalogStore.findLocal(id, String(cid));
    return ok({ itemId: cid, title: row ? row.title : '', live: liveView(id), readable: true });
  }

  /**
   * C12：结算——出单的升级为固定，确凿无成交的动态清下车。
   *
   * 最要紧的一条护栏：**读车失败整轮跳过**。读不到车时不清任何商品、也不升级，
   * 因为「读不到」不是「都没成交」；把它当空车继续清理会把整车误清。
   *
   * exemptIds：本轮豁免集合（刚上车的商品），新加的货至少要有一轮讲解窗口再判生死，
   * 否则会形成「加车 → 立即清 → 再加」的稳定风暴。
   */
  async function svc_settleCart({ accountId, exemptIds = [], dryRun = false } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const cookies = await cookiesFor(id);
    if (!cookies) return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    const local = catalogStore.listLocal(id);
    // 默认豁免：本地库里刚上过车、但还没讲过一轮的（首次上车时间就是它的窗口起点）。
    const exempt = new Set((Array.isArray(exemptIds) ? exemptIds : []).map((x) => Number(x)).filter(Number.isSafeInteger));
    for (const x of defaultSettleExemptIds(local)) exempt.add(x);

    return runExclusive(id, { label: '结算（成交升级 / 清无成交）' }, async () => {
      const client = clientFactory({ accountId: id, cookies, signal: undefined });
      const fresh = await readCart(client);
      const gate = settlementGate(fresh);
      if (!gate.allowed) {
        await log(id, 'warn', 'settle_skipped', gate.message + '：' + String(fresh.reason || ''));
        return ok({
          skipped: true, reason: 'read_failed', message: gate.message,
          upgraded: 0, removed: 0, plan: null, cart: null, live: liveView(id),
        });
      }
      const fixedIds = Array.from(catalogStore.fixedIds(id));
      const plan = planSettlement({
        onCarIds: fresh.ids, sales: fresh.sales, fixedIds, exemptIds: Array.from(exempt),
      });
      if (dryRun) {
        return ok({
          skipped: false, dryRun: true, plan,
          count: fresh.ids.length, unknownSales: plan.unknown.length,
          message: settleDryRunMessage({
            upgradeCount: plan.upgrade.length, removeCount: plan.remove.length, exemptCount: plan.exempt.length,
          }),
          live: liveView(id),
        });
      }

      let upgraded = 0;
      if (plan.upgrade.length) {
        const up = await catalogStore.upgradeToFixed(id, { ids: plan.upgrade, sales: fresh.sales });
        upgraded = up.upgraded;
        if (upgraded) {
          await log(id, 'info', 'settle_upgrade',
            '成交商品升级为固定 ' + upgraded + ' 件' + (up.capped ? '（固定区已满，其余不再升级）' : ''),
            { count: upgraded, capped: Boolean(up.capped) });
        }
      }

      let removed = 0;
      let removeFailed = 0;
      let removeUnknown = 0;
      if (plan.remove.length) {
        const live = await ensureLiveId(id, client);
        if (!live.id) {
          await log(id, 'warn', 'settle_no_live', '要清无成交商品但没有直播间 ID，跳过清理');
          return ok({
            skipped: true, reason: 'no_live', message: '没有直播间 ID，未清车（成交升级已完成 ' + upgraded + ' 件）',
            upgraded, removed: 0, plan, live: liveView(id), cart: null,
          });
        }
        // 分批下车：一次大批失败会整批不进车，分批能把「坏的少数」隔离出来。
        const batches = [];
        for (let i = 0; i < plan.remove.length; i += CART_BATCH) batches.push(plan.remove.slice(i, i + CART_BATCH));
        let cur = fresh.ids;
        for (let i = 0; i < batches.length; i += 1) {
          const batch = batches[i];
          const out = await removeFromCart({ client, liveStreamId: live.id, ids: batch, sleep: explainSleep || undefined });
          // P2-5：读车失败后整批链断掉，剩余未跑的批次也算「未清成」，不能只记当前批。
          if (out.readFailed) {
            removeFailed += batches.slice(i).reduce((n, b) => n + b.length, 0);
            break;
          }
          if (out.outcome === 'ok') { removed += out.removed; cur = out.ids || cur; }
          else if (out.outcome === 'unknown') removeUnknown += batch.length;
          else removeFailed += batch.length;
        }
        if (removed) {
          await log(id, 'info', 'settle_prune', '清无成交非固定商品 ' + removed + ' 件', { removed, batches: batches.length });
        }
        if (removeFailed || removeUnknown) {
          await log(id, 'warn', 'settle_prune_partial',
            '清车未全部完成：失败 ' + removeFailed + ' 件' + (removeUnknown ? '、结果未知 ' + removeUnknown + ' 件（未重发）' : ''), { removeFailed, removeUnknown });
        }
      }

      return ok({
        skipped: false, upgraded, removed, removeFailed, removeUnknown,
        unknownSales: plan.unknown.length, plan,
        count: fresh.ids.length,
        message: settleMessage({
          upgraded, removed, removeFailed, removeUnknown,
          exemptCount: plan.exempt.length, unknownCount: plan.unknown.length,
        }),
        cart: null, live: liveView(id),
      });
    });
  }

  // ---------- E1/E3/E4/E6：讲解轮换 ----------
  //
  // 轮换是「一场直播内」的短周期状态机：开始 → 逐拍讲解 → 一轮走完重开一轮，
  // 中途可暂停 / 继续 / 停止。它只做两件写操作：讲解（覆盖语义）与轮末「出单升级固定」。
  // 不做长驻采集与备货，也不新增任何写车路径（换下由用户点「结算」）。
  //
  // 三条不能让步的东西：
  //   1) 没有直播流就不轮换，流没了立刻停（并在状态里留下可读原因），不靠重试等回来；
  //   2) 暂停/停止必须真的摘下定时器并释放账号锁，否则界面说"停了"、后台还在讲；
  //   3) 读不到成交时既不升级也不降级 —— 判据只在 planSettlement 里，这里不另写一套。


  /** 货架归属视图：备货/补上架正在跑时货架归它，界面据此禁用手动上下车（组装在 shared）。 */
  function svc_shelfOwnerView(accountId) {
    return buildShelfOwnerView(accountId, shelfOwner);
  }

  return { probeLive: svc_probeLive, clearLive: svc_clearLive, shelveItems: svc_shelveItems, readCart: svc_readCart, addToCart: svc_addToCart, removeFromCart: svc_removeFromCart, explainItem: svc_explainItem, readExplaining: svc_readExplaining, settleCart: svc_settleCart, shelfOwnerView: svc_shelfOwnerView };
}
