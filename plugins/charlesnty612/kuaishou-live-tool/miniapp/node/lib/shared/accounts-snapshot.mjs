// 账号总览快照的纯组装：从注入的 state / 存储 / 各能力视图构造 snapshot。
// 从 services/accounts.mjs 下沉，无行为变更；不持有状态、不 import 其它服务。
import { toAccountView } from '../accounts.mjs';
import { maskAccountLabel } from '../privacy.mjs';
import {
  buildFollowMeta, buildCartMeta, buildCatalogMeta, buildLimits,
} from './snapshot-meta.mjs';

export function buildAccountsSnapshot({
  state, stats, locks, authorizer, checker, logs, replyStore,
  getLastError, sessionInvalidList, aggregateStats,
  liveView, rotationView, collectionView, backlogView, rebatchView, stockView,
  danmakuView, fieldControlView, shelfOwnerView,
  collectionMeta, backlogMeta, rebatchMeta, stockMeta, jobViews, aiView,
}) {
  return {
    version: 1,
    accounts: state.accounts.map((a) => toAccountView(a, stats.snapshot(a.id))),
    running: locks.snapshot().map((r) => ({ ...r, account: maskAccountLabel(r.accountId) })),
    tasks: (() => {
      const active = state.tasks.filter((t) => t && t.status === 'running');
      const keep = Math.max(0, 12 - active.length);
      const rest = keep > 0 ? state.tasks.filter((t) => !t || t.status !== 'running').slice(-keep) : [];
      return [...rest, ...active].reverse();
    })(),
    auth: authorizer.status(),
    sessionInvalid: sessionInvalidList(),
    totals: aggregateStats(),
    lastError: getLastError(),
    ai: aiView ? aiView() : null,
    // 选品控件所需的常量由服务端下发：界面不自己抄一份类目/属性表，
    // 否则协议一改就要同时改两处，且一定会漏。
    live: state.accounts.length
      ? Object.fromEntries(state.accounts.map((a) => [a.id, liveView(a.id)]))
      : {},
    // 轮换视图与 live 同形：按账号下发，界面不需要自己拼状态。
    rotation: state.accounts.length
      ? Object.fromEntries(state.accounts.map((a) => [a.id, rotationView(a.id)]))
      : {},
    // 采集与补上架：同样按账号下发；界面不做任何「推导状态」，只照画。
    collection: state.accounts.length
      ? Object.fromEntries(state.accounts.map((a) => [a.id, collectionView(a.id)]))
      : {},
    backlog: state.accounts.length
      ? Object.fromEntries(state.accounts.map((a) => [a.id, backlogView(a.id)]))
      : {},
    // 整批换车与备货：同样按账号下发，界面不做任何「推导状态」，只照画。
    rebatch: state.accounts.length
      ? Object.fromEntries(state.accounts.map((a) => [a.id, rebatchView(a.id)]))
      : {},
    stock: state.accounts.length
      ? Object.fromEntries(state.accounts.map((a) => [a.id, stockView(a.id)]))
      : {},
    // 跟播（F 组）：自身画像/关键词回复库/弹幕监听/场控，按账号下发，界面照画。
    replyKeywords: state.accounts.length
      ? Object.fromEntries(state.accounts.map((a) => [a.id, replyStore.snapshot(a.id).keywordReplies]))
      : {},
    fieldMsgs: state.accounts.length
      ? Object.fromEntries(state.accounts.map((a) => [a.id, replyStore.snapshot(a.id).fieldMsgs]))
      : {},
    danmaku: state.accounts.length
      ? Object.fromEntries(state.accounts.map((a) => [a.id, danmakuView(a.id)]))
      : {},
    fieldControl: state.accounts.length
      ? Object.fromEntries(state.accounts.map((a) => [a.id, fieldControlView(a.id)]))
      : {},
    followMeta: buildFollowMeta(),
    // 谁在负责上架（备货 / 自动补上架 / 都没有）：两条线共用同一个写动作，界面必须能看见。
    shelfOwner: state.accounts.length
      ? Object.fromEntries(state.accounts.map((a) => [a.id, shelfOwnerView(a.id)]))
      : {},
    // 采集的参数表与上限由服务端下发：界面不自己抄一份预订/档位/节奏，
    // 否则协议一改就要同时改两处，且一定会漏。
    collectionMeta: collectionMeta(),
    backlogMeta: backlogMeta(),
    rebatchMeta: rebatchMeta(),
    stockMeta: stockMeta(),
    // 长驻任务的现状（含暂停原因与「从哪继续」）：界面直接照画，不自己猜。
    jobs: jobViews().map((v) => ({ ...v, account: maskAccountLabel(v.accountId) })),
    cartMeta: buildCartMeta(),
    catalogMeta: buildCatalogMeta(),
    limits: buildLimits({ checkTimeoutMs: checker.timeoutMs, logRetentionRows: logs.retentionRows }),
    startedAt: state.startedAt || null,
  };
}
