// @ts-check

/**
 * 宿主「待答问卷」的**只读**读取腿。
 *
 * ⚠️ **为什么需要这条腿**（2026-11-26 实测）：
 *   宿主主对话里那张 ask_user 卡**不会**扇出到 Mini App 通道
 *   （宿主建问卷时只扇出全局事件 + IM 渠道；Mini App 侧搜不到全局事件订阅接口）。
 *   ⇒ 浮窗要看到**同一道题**，只能自己去读宿主那条 pending 记录。
 *
 * ⚠️ **只读，绝不写宿主库**：
 *   · 库一律用 `readOnly: true` 打开；
 *   · 打不开就**放弃**（返回空），**不拷副本**（宿主库 4.8GB，拷贝会拖死机器）；
 *   · 本模块只有 SELECT，永远不发 UPDATE / INSERT。
 *
 * ⚠️ **宿主「答得动」的口径 ≠ 浮窗「看得见」的口径**（2026-11-26 实机修）：
 *   宿主 `getPending` → `requestLifecycle.getPending`
 *   → `store.findLatestPendingBySession(sessionId, now - QUESTIONNAIRE_TTL_MS)`
 *   → SQL：`WHERE session_id=? AND status='pending' AND created_at>=cutoff
 *            ORDER BY created_at DESC, rowid DESC LIMIT 1`
 *   ⇒ **宿主只认「该会话最新那一条」**（24 小时之外的算过期）。
 *   ⇒ 更早的 pending，用户在浮窗里点它，宿主会回 REQUEST_NOT_FOUND
 *      （宿主会话端口模块 的 answerMiniAppAgentQuestion：
 *      `pending?.requestId !== requestId` ⇒ REQUEST_NOT_FOUND）。
 *
 * ⚠️ **但「只镜像最新一条」是错的**（2026-11-26 实机抓到的真故障）：
 *   同一个会话里同时挂着 2 条 pending（用户自己那张 + 后来的另一张）时，
 *   只镜像最新那条 ⇒ **用户自己那张在浮窗里永远不出现**（用户原话：「同步不到」）。
 *   ⇒ 现在：**同一会话里所有还活着的 pending 全部镜像**（按创建时间排序）；
 *     「能不能在浮窗里作答」是**另一个维度**（2026-11-26 再改）：
 *       · 宿主主对话那张卡**也能点** —— 点完走「转投主对话」
 *         （答案作为一条消息回灌主对话，宿主那一轮真的继续跑）；
 *       · 「能不能**直接写回宿主库**」才是「插件自有会话 + 该会话最新那条」那条线；
 *       · 只读只剩一种情形：**连转投目标都没有**（既不是目标会话、也不是插件自有会话）。
 *
 * @module miniapp/node/host-pending
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** 宿主问卷的存活期（24 小时）—— 与宿主 QUESTIONNAIRE_TTL_MS 对齐。 */
export const HOST_QUESTIONNAIRE_TTL_MS = 24 * 60 * 60 * 1000;

/** 宿主 sqlite 在宿主数据目录下的相对位置（拆成三段，不拼盘符路径）。 */
export const HOST_DB_SEGMENTS = ['v2', 'sqlite', 'runtime-state.sqlite'];

/**
 * 宿主 sqlite 的绝对路径。
 * @param {string} hostHome 宿主数据目录（…/.minimax）
 * @returns {string}
 */
export function hostDbPath(hostHome) {
  return join(String(hostHome || ''), ...HOST_DB_SEGMENTS);
}

/**
 * 只读打开宿主 sqlite；**打不开就返回 null**（不拷贝副本）。
 *
 * ⚠️ **为什么不拷贝**：宿主库现在是 GB 级，拷一份会占满磁盘、拖慢机器。
 *   readOnly 打开失败只说明「这一刻读不到」⇒ 放弃这一轮，下一轮再试。
 *
 * @param {string} dbPath
 * @returns {Promise<any|null>} DatabaseSync 实例（调用方负责 close）
 */
export async function openHostDbReadOnly(dbPath) {
  let DatabaseSync = null;
  try {
    // ⚠️ 动态 import：node:sqlite 不是所有 Node 版本都有 ⇒ 不能在模块顶层 import。
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    return null;
  }
  const attempts = [dbPath, 'file:' + dbPath.split('\\').join('/') + '?mode=ro'];
  for (const target of attempts) {
    try {
      return new DatabaseSync(target, { readOnly: true });
    } catch {
      /* 试下一个 */
    }
  }
  return null;
}

/**
 * 只读读几个会话的**标题**（宿主库 `local_runtime_sessions` 表）。
 *
 * ⚠️ **为什么需要它**（2026-11-27 兜底）：宿主主对话那张卡**销不掉账**
 *   （见 host-card-jump.mjs 的落库点说明）⇒ 兜底要让用户**一眼知道去哪张卡**
 *   ⇒ 浮窗必须能说出「这张卡在《哪条对话》里」。
 *   ⇒ 标题只能自己读（宿主没有把标题扇出给 Mini App）。
 *
 * ⚠️ **只读**：库一律 `readOnly: true` 打开；本模块只有 SELECT。
 *   打不开就返回空 Map（**不拷副本**）—— 标题读不到只是少一句话，不该把浮窗搞挂。
 *
 * @param {{hostHome?: string, sessionIds?: string[], logger?: any}} params
 * @returns {Promise<Map<string, string>>} sessionId → 标题（读不到就没有这一条）
 */
export async function readHostSessionTitles(params = {}) {
  /** @type {Map<string, string>} */
  const titles = new Map();
  const ids = [
    ...new Set(
      (Array.isArray(params.sessionIds) ? params.sessionIds : [])
        .map((item) => String(item || '').trim())
        .filter(Boolean)
    ),
  ];
  if (!ids.length) return titles;
  const hostHome = String(params.hostHome || '').trim();
  if (!hostHome) return titles;
  const dbPath = hostDbPath(hostHome);
  if (!existsSync(dbPath)) return titles;
  let db = null;
  try {
    db = await openHostDbReadOnly(dbPath);
    if (!db) return titles;
    const placeholders = ids.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT session_id, title FROM local_runtime_sessions WHERE session_id IN (${placeholders})`
      )
      .all(...ids);
    for (const row of rows) {
      const sid = String(row?.session_id || '').trim();
      const title = String(row?.title || '').trim();
      if (sid && title) titles.set(sid, title);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    params.logger?.warn?.('bunny_ball.host_pending.titles_failed', { reason });
  } finally {
    try {
      db?.close?.();
    } catch {
      /* 关不掉就算了 */
    }
  }
  return titles;
}

/**
 * 把一行 sqlite 记录读成「一条待答问卷」。
 *
 * ⚠️ **认不出来就返回 null**（坏 JSON / 没 steps / 缺 id / 自己写了过期时间）
 *   —— 宁可少画一张卡，也不要给用户一张点不动的卡。
 *
 * @param {any} row sqlite 行
 * @param {number} [now] 当前时间（毫秒）
 * @returns {any|null}
 */
export function toPendingRecord(row, now = Date.now()) {
  const requestId = String(row?.request_id ?? '');
  const sessionId = String(row?.session_id ?? '');
  if (!requestId || !sessionId) return null;
  if (String(row?.status ?? '') !== 'pending') return null;
  // ⚠️⚠️ **终态判据必须落在 answered_at / dismissed_at 上**（2026-11-27 实机核实）：
  //   宿主把「超时倒计时结束」和「已作答」的卡**留在 status='pending'**
  //   （只写 dismissed_at / answered_at）⇒ 只看 status 会把死卡一直镜像到浮窗。
  //   实测行：ask_<redacted> → dismissed_at=<redacted>、status 仍 pending。
  //   ⇒ 这里直接判终态：**非空 ⇒ 这条已经不值得等了**（镜像腿据此撤卡）。
  if (Number(row?.answered_at || 0) > 0) return null;
  if (Number(row?.dismissed_at || 0) > 0) return null;

  let request = null;
  try {
    request = JSON.parse(String(row?.request_json ?? ''));
  } catch {
    return null;
  }
  if (!request || typeof request !== 'object') return null;
  if (!Array.isArray(request.steps) || !request.steps.length) return null;

  const createdAt = Number(row?.created_at) || 0;
  if (!createdAt) return null;

  // ⚠️ **宿主自己写的过期时间**（request.expiresAt）优先于 24 小时兜底。
  const expiresAt = Number(request.expiresAt) || 0;
  if (expiresAt > 0 && expiresAt < now) return null;

  return {
    requestId,
    sessionId,
    agentName: String(row?.agent_name ?? ''),
    responseMode: row?.response_mode == null ? '' : String(row.response_mode),
    createdAt,
    // ⚠️ **rowid 也要带**（2026-11-26）：宿主排序是 `created_at DESC, rowid DESC`
    //   ⇒ 同一条创建时间时按 rowid 决定谁是「最新那条」。
    rowId: Number(row?.rowid) || 0,
    expiresAt,
    request,
  };
}

/**
 * 把若干条 pending 里**还活着**的那些挑出来（按创建时间**升序**，早的在前）。
 *
 * ⚠️ **为什么要单独抽这个**（2026-11-26 实机修）：
 *   「宿主答得动的那一条」 = 活着的里面**最新**那条（pickAnswerable）；
 *   「浮窗该显示哪几条」   = **全部**活着的（这一条）。
 *   以前把这两件事当成一件 ⇒ 同一会话里更早的那张永远不显示（用户原话：「同步不到」）。
 *
 * ⚠️ **排序必须跟宿主对得上**（同一条创建时间时按 rowid 排）：
 *   宿主 SQL：`ORDER BY created_at DESC, rowid DESC LIMIT 1`
 *   ⇒ 升序就是 `created_at ASC, rowid ASC`，最后一个 = 宿主认的那条。
 *
 * @param {any[]} records toPendingRecord 的产物
 * @param {number} [now]
 * @returns {any[]} 活着的记录（升序）
 */
export function pickAlive(records, now = Date.now()) {
  const cutoff = now - HOST_QUESTIONNAIRE_TTL_MS;
  return (Array.isArray(records) ? records : [])
    .filter((record) => record && record.createdAt >= cutoff)
    .sort((a, b) => (
      (Number(a.createdAt) - Number(b.createdAt))
      || (Number(a.rowId || 0) - Number(b.rowId || 0))
      || String(a.requestId || '').localeCompare(String(b.requestId || ''))
    ));
}

/**
 * 从若干条 pending 里挑出「宿主现在真的答得动」的那一条。
 *
 * ⚠️ **规则照抄宿主**（见文件头）：
 *   ① 24 小时之内（createdAt >= now - TTL）；
 *   ② 最新的那条（createdAt DESC, rowid DESC）。
 *
 * @param {any[]} records toPendingRecord 的产物
 * @param {number} [now]
 * @returns {any|null}
 */
export function pickAnswerable(records, now = Date.now()) {
  const alive = pickAlive(records, now);
  return alive.length ? alive[alive.length - 1] : null;
}

/**
 * 这条 pending 挂的会话，是不是**插件自己拥有**的？
 *
 * ⚠️ **判据必须与宿主一致**（2026-11-26 实测 + 源码定位）：
 *   宿主把 MiniApp Agent 的会话作用域锁在「**插件自己创建的会话**」上 ——
 *   `宿主网关` 的 `宿主所有权校验` → `宿主所有权校验` 比对
 *   `bound.getOwner(sessionId)`（= 会话记录里的 `会话记录里的插件归属字段`）。
 *   ⇒ 宿主主对话那种会话（没有 会话记录里的插件归属）**代答不了** ⇒ SESSION_NOT_FOUND
 *     （浮窗实机气泡原话：「没送回去：Mini App Agent session was not found」）。
 *   ⇒ 只有挂在插件自己会话上的 pending 才是**可写回**的（能被宿主记成 answered）。
 *
 * ⚠️ **它不是「这张卡能不能点」的判据**（2026-11-26 改）：
 *   宿主主对话那张卡点不动的是「代答」这条路；浮窗还有「转投主对话」那条路
 *   ⇒ 那张卡**能点**，只是点完不会让宿主那行变成 answered。
 *
 * @param {string} sessionId pending 行挂的会话
 * @param {string[]} ownedIds 插件自己创建过的会话 id
 * @returns {boolean}
 */
export function isOwnedSession(sessionId, ownedIds) {
  const sid = String(sessionId || '').trim();
  if (!sid) return false;
  const list = Array.isArray(ownedIds) ? ownedIds : [];
  return list.some((id) => String(id || '').trim() === sid);
}

/**
 * 读宿主若干个会话当前**待答**的问卷。
 *
 * ⚠️ **为什么要读多个会话**（2026-11-26）：
 *   · 目标会话（宿主主对话）⇒ 挂在那儿的 pending **代答不了**（只读镜像）；
 *   · 插件自己创建的会话（中继/回收/作答/bunny）⇒ 挂在那儿的 pending **能写回**。
 *   ⇒ 两种都要看到，才能在浮窗里分别画「可点卡」和「只读卡」。
 *
 * ⚠️ **规则照抄宿主**：每个会话各自只认**最新**那条 pending
 *   （宿主 `findLatestPendingBySession(sessionId, cutoff)` 是**按会话**的，
 *   不是全局一条）⇒ 这里也**按会话分组**再挑。
 *
 * ⚠️ **永远不抛错**：任何一步失败都返回 `available:false` + 原因。
 *   （这条腿坏了只意味着「浮窗少一张卡」，绝不能让小球整个挂掉。）
 *
 * @param {{hostHome?: string, sessionId?: string, sessionIds?: string[], now?: number, logger?: any}} params
 * @returns {Promise<{available: boolean, reason: string, record: any|null, count: number, records: any[], answerables: {sessionId: string, record: any}[]}>}
 */
export async function readHostPendingQuestionnaires(params = {}) {
  const now = Number(params.now) || Date.now();
  const empty = { available: false, reason: '', record: null, count: 0, records: [], answerables: [] };
  const primary = String(params.sessionId || '').trim();
  // ⚠️ **会话列表去重且保持顺序**（主会话排第一个 ⇒ 它是「主」那张）。
  const sessionIds = [];
  for (const raw of (Array.isArray(params.sessionIds) ? params.sessionIds : [])) {
    const sid = String(raw || '').trim();
    if (sid && !sessionIds.includes(sid)) sessionIds.push(sid);
  }
  if (primary && !sessionIds.includes(primary)) sessionIds.unshift(primary);
  if (!sessionIds.length) return { ...empty, reason: 'no_session' };

  const hostHome = String(params.hostHome || '').trim();
  if (!hostHome) return { ...empty, reason: 'no_host_home' };

  const dbPath = hostDbPath(hostHome);
  if (!existsSync(dbPath)) return { ...empty, reason: 'no_db' };

  let db = null;
  try {
    db = await openHostDbReadOnly(dbPath);
    if (!db) return { ...empty, reason: 'db_unavailable' };
    const placeholders = sessionIds.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT rowid, request_id, session_id, agent_name, status, created_at, response_mode,
                       answered_at, dismissed_at, request_json
           FROM questionnaire_requests
          WHERE session_id IN (${placeholders}) AND status = 'pending'
          ORDER BY created_at DESC, rowid DESC`
      )
      .all(...sessionIds);
    const records = [];
    // ⚠️ **终态行单独报出来**（2026-11-27）：宿主那条已经 dismissed/answered，
    //   但 status 还停在 'pending' ⇒ 浮窗镜像腿要能说清「为什么这张卡被撤了」。
    const terminal = [];
    for (const row of rows) {
      const record = toPendingRecord(row, now);
      if (record) { records.push(record); continue; }
      const requestId = String(row?.request_id ?? '');
      const sessionId = String(row?.session_id ?? '');
      if (!requestId || !sessionId) continue;
      const answeredAt = Number(row?.answered_at || 0) || 0;
      const dismissedAt = Number(row?.dismissed_at || 0) || 0;
      if (!answeredAt && !dismissedAt) continue;
      terminal.push({
        requestId,
        sessionId,
        status: String(row?.status ?? ''),
        answeredAt,
        dismissedAt,
        reason: answeredAt ? 'answered' : 'dismissed',
      });
    }
    // ⚠️ **按会话分组**。
    const groups = new Map();
    for (const record of records) {
      const sid = String(record.sessionId || '');
      if (!groups.has(sid)) groups.set(sid, []);
      groups.get(sid).push(record);
    }
    // ⚠️ **每个会话「答得动的那条」= 活着的里面最新那条**（与宿主同一份规则）。
    const answerables = [];
    // ⚠️ **每个会话「该显示的全部」= 全部活着的**（2026-11-26 实机修：
    //   以前只取最新一条 ⇒ 用户自己那张卡在浮窗里永远不出现）。
    const pendings = [];
    for (const sid of sessionIds) {
      const alive = pickAlive(groups.get(sid) || [], now);
      if (!alive.length) continue;
      const latest = alive[alive.length - 1];
      answerables.push({ sessionId: sid, record: latest });
      pendings.push({ sessionId: sid, latest, records: alive });
    }
    // ⚠️ **`record` 是「主会话」那条**（老调用方只认这一个字段）。
    const primaryAnswerable = answerables.find((item) => item.sessionId === primary);
    const record = primaryAnswerable ? primaryAnswerable.record : (answerables[0] ? answerables[0].record : null);
    return {
      available: true,
      reason: '',
      record,
      count: records.length,
      records,
      answerables,
      pendings,
      // ⚠️ **宿主侧已终态的行**（answered_at / dismissed_at 非空）——诊断用。
      terminal,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    params.logger?.warn?.('bunny_ball.host_pending.read_failed', { reason });
    return { ...empty, reason };
  } finally {
    try {
      db?.close?.();
    } catch {
      /* 关不掉就算了 */
    }
  }
}
