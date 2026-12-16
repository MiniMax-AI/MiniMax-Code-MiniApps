// @ts-check

/**
 * 悬浮球的状态（位置 / 投递目标 / 最近一次投递结果）。
 *
 * 契约口径：
 *  - 文件落在 context.dataDir/state.json（**宿主给每个插件单独分的数据区**）
 *  - 写入全部走 atomic-json.mjs 的唯一实现
 *  - 加载失败**不静默**：记一条日志，用默认值继续跑（总比整个插件起不来强）
 *
 * ⚠️ 这个文件里**只有本插件自己的状态**。不写宿主任何文件，
 *   不碰 v2/ 下的 sqlite / auth / 会话数据。
 *
 * @module miniapp/node/state
 */

import { writeJsonAtomic, createWriteQueue } from './atomic-json.mjs';
import {
  DEFAULT_MOOD,
  isValidMood,
  normalizeMoodRecord,
  normalizePrefs,
  normalizePanelSize,
  normalizeUnread,
} from './mood.mjs';
import { PERMISSION_MODES } from './permissions.mjs';
import { DEFAULT_SKIN, normalizeSkinTheme } from './skin.mjs';

/** 状态结构版本。改了结构 +1。 */
export const STATE_VERSION = 1;

/** 吸边的方向。 */
export const SNAP_MODES = ['free', 'left', 'right'];

/**
 * 默认投递目标 —— **空串**（2026-11-26 多用户适配）。
 *
 * ⚠️ **为什么不能写死**：写死的那条会话 id 属于**开发这台机器的人**。
 *   包跟着压缩包分发 ⇒ 换一台机器、换一个账号，它照样能「连上」——
 *   连的是**别人机器上的那条会话**，而且是**假成功**（id 非空 ⇒ 状态条显示
 *   「本会话同步中」）。
 *
 * 现在改成：**默认空 = 交给自动发现**（见 discover.mjs）：
 *   ① 宿主 runtime-state.sqlite 的 `agents` 表反查本机 `bunny` 的
 *      `main_session_id`（主会话是 hidden 的，宿主列表里看不到，只有库里有）；
 *   ② 退路是 agent.sessions() 列表。
 *   两条都没有 ⇒ **明确显示「未连上」**，不静默另开会话。
 *
 * 改绑入口：设置面板的「目标」那一节（见 server.mjs 的 /api/target）
 * + MCP 工具 bunny_ball_target。
 */
export const DEFAULT_TARGET_SESSION_ID = '';

/**
 * 默认状态。
 * @returns {{
 *   version: number,
 *   ball: {x: number, y: number, snap: string},
 *   targetSessionId: string,
 *   bunnySessionId: string,
 *   lastDelivery: Record<string, unknown> | null,
 *   naming: {her: string, user: string}
 * }}
 */
export function defaultState() {
  return {
    version: STATE_VERSION,
    // 小球默认落在屏幕右下角（宿主坐标由页面按屏幕尺寸兜底修正）。
    ball: { x: -1, y: -1, snap: 'right' },
    // 投递目标会话 id。默认空 = 交给自动发现（见 discover.mjs / 上面的说明）。
    targetSessionId: DEFAULT_TARGET_SESSION_ID,
    // ⭐ **「用户明确取消固定」这件事要单独记**（2026-11-26）：
    //   未设置（从没设过）与已被清空（用户主动取消固定）**不是一回事** ——
    //   前者是「还没连上」，后者是「我不要固定，你去自动发现」。
    //   normalizeState 必须能把这两者区分开，**不能**把空串回落成默认值。
    targetSessionCleared: false,
    // ⭐ **这条目标是不是「机器自己查出来的」**（2026-11-26）：
    //   true  = 自动发现的结果（宿主库反查 main_session_id 之类）
    //   false = 用户手动固定的（或压根没设）
    //   为什么要分：界面得能说清「这是自动找到的你的主会话」，
    //   而不是「你固定的那条」—— 更重要的是**兜底写回时**要标明它是自动的。
    targetAuto: false,
    // 目标是怎么来的：none / pinned / learned / host-db / sessions / manual。
    targetSource: 'none',
    // 目标会话挂着的 agent 名（Bunny）。
    targetAgentName: '',
    // ⚠️⚠️ **目标会话在宿主列表里是不是「在列」的**（2026-11-27 加）：
    //   宿主只允许 Mini App 续两种会话（宿主 0.7.7 源码 nqe()）：
    //     ① 本插件自己开的（会话记录里的插件归属字段 === pluginId）
    //     ② 宿主会话列表里「在列」的 —— `listed = 排除原因 === undefined`，
    //        而排除原因第一条就是 `visibility === 'hidden'`。
    //   用户的 Bunny 主会话**就是 hidden** ⇒ 直连必然报
    //   「Mini App Agent session was not found」⇒ 必须走中继。
    //   这里记下这个事实 ⇒ 投递时**直接跳过**那条必然失败的路。
    targetVisibility: '',
    // ⚠️⚠️ **「上次固定的目标是失效的」这件事要留痕**（2026-11-27 · F2）：
    //   升级场景：老版本把一条会话 id 写死在包里 ⇒ 换机器后那条 id **属于别人**。
    //   本机宿主库里查不到 ⇒ 判为「失效目标」⇒ 清掉 + 重走自动发现。
    //   这里记下「清掉的是哪一条、为什么」⇒ 界面能说清「不是你钉的那条被清了」。
    targetStale: { sessionId: '', reason: '', at: 0 },
    // 中继会话 id（用来把话真正送进目标会话，见 delivery.mjs 的 peer-relay 路径）。
    relaySessionId: '',
    // 回收会话 id（专门用来读回目标会话里的回复，见 delivery.mjs 的 reclaim 路径）。
    reclaimSessionId: '',
    // 答案回灌会话 id（2026-11-26 加：与正常中继分开放，免得撞「一轮只能有一个 run」）。
    answerSessionId: '',
    // ⚠️ **「先问后转」那条腿自己的会话**（2026-11-28 · izzy 现场 bug 修）：
    //   问卷中继与正常中继共用一条 ⇒ 撞车 ⇒ 宿主只回一句 TURN_FAILED。
    askSessionId: '',
    // 插件自己持有的 Bunny 会话 id（回退路径用）。
    bunnySessionId: '',
    // 最近一次投递结果（给 UI 显示"到底投到哪儿了"）。
    lastDelivery: null,
    // 页面（尤其是弹出去的桌面浮窗）上报的宿主窗口状态。
    // 这是**跨渲染进程唯一的观测口**：浮窗和面板预览是两个进程，
    // 只有页面自己知道它那边的真实状态。
    windowState: null,
    // 桌面浮窗的「形态记忆」。
    // 宿主自己**不记**这件事（它只存窗口几何，见宿主 miniapp-bounds.js），
    // 所以「重启之后要能自动弹回来」必须由插件自己记。
    //  desired  —— 用户要它常驻桌面（true = 宿主/运行时重启后自动弹回）
    //  surfaces —— 每个宿主 surface（面板页 / 浮窗页）各自的形态
    floatWindow: { desired: false, surfaces: {}, updatedAt: 0 },
    // 状态轨道（见 mood.mjs）：idle / thinking / working / celebrate
    mood: { key: DEFAULT_MOOD, at: 0, source: 'boot' },
    // 未读计数：主会话来新回复、而小球正收着时 +1；展开即清零
    unread: { count: 0, at: 0 },
    // 用户开关：状态光圈（外圈那一圈光晕）能关掉
    // theme = 外观主题（配色 / 光晕，纯外观层；见 skin.mjs）
    // ⚠️ 未读光晕**整项去掉了**：prefs 里不再有 unreadGlow（老存档残留会被忽略）
    prefs: { statusGlow: true, theme: DEFAULT_SKIN },
    // ⚙️ 设置：**只剩权限模式四档**
    //  - permissionMode 跟随全局 / 主动询问 / 智能授权 / 始终授权
    //    （原来那个布尔「协作」开关已经**并进这四档**，见 permissions.mjs：
    //     「关掉＝投递被拦下」这层语义，现在是「主动询问 / 智能授权」这两档）
    //  ⚠️ 「语音输入 / 发送快捷键」这两条已从设置里整个去掉（用户取舍）：
    //     语音输入一律走宿主转写（输入栏的麦克风按钮照旧能用），
    //     发送快捷键改成固定行为（Enter 发送 / Shift+Enter 换行）。
    settings: { permissionMode: 'follow' },
    // 小球自己的计划清单（「+」菜单里的「计划」）。
    plan: { items: [] },
    // 待用户确认的投递（「主动询问」「智能授权」命中规则时产生的）。
    pending: { deliveries: [] },
    naming: { her: 'Bunny', user: '' },
    // ⭐ **最小化状态**（2026-11-26）：用户右键小球点了「最小化」⇒
    //   球与浮窗面板都隐藏，但 Node 进程留在后台；托盘图标是恢复入口。
    //   落盘 ⇒ 运行时/宿主重启后**不会自己弹回来**（用户要的就是这个）。
    minimized: false,
    // ⭐ **「已转投过」的账本**（2026-11-27）：按 requestId 记。
    //   同一张宿主卡**不许重复转投**（卡面自己的 delivered 标记会跟着卡走，
    //   镜像腿一重画就换一张新卡 ⇒ 标记就丢了 ⇒ 同一张卡被投 2~3 次）。
    relayedRequests: {},
    // 入向同步的运行状况（见 inbound-probe.mjs）。
    // ⭐ 这段是**给人和给排障看的**：Hook 断了不一定会有人知道，
    //   但只要 probe.status 是 ok，就说明小球没漏内容。
    inbound: {
      transcriptPath: '',
      sessionId: '',
      lastAt: 0,
      lastProbeAt: 0,
      lastItemAt: 0,
      lastEventAt: 0,
      backfilled: 0,
      status: 'boot',
      error: '',
    },
  };
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 整理「桌面浮窗形态记忆」。
 *
 * 迁移口径：老存档里没有 floatWindow，但 windowState.mode === 'window'
 * 说明这台机器上它**本来就是**桌面浮窗 —— 直接继承 desired=true，
 * 否则升级后第一次重启就不会自动弹回来。
 *
 * @param {unknown} value
 * @param {unknown} windowState
 * @returns {{desired: boolean, surfaces: Record<string, {mode: string, instanceId: string, at: number}>, updatedAt: number}}
 */
function normalizeFloatWindow(value, windowState) {
  // ⚠️ **resident**（2026-11-26）：「用户要它常驻桌面」这个**意图**。
  //   它和 desired（「重启后要不要自己弹回来」）分开记：
  //   最小化只该把 desired 压成 false，**不许抹掉 resident** ——
  //   否则恢复之后小球就变成「不常驻」了，用户得手动再开一次。
  const base = { desired: false, resident: true, surfaces: {}, updatedAt: 0, hadWindow: false };
  if (!isPlainObject(value)) {
    const wasFloat = isPlainObject(windowState) && String(windowState.mode) === 'window';
    return wasFloat ? { ...base, desired: true } : base;
  }
  const surfaces = {};
  if (isPlainObject(value.surfaces)) {
    for (const key of Object.keys(value.surfaces)) {
      const s = value.surfaces[key];
      if (!isPlainObject(s)) continue;
      surfaces[key] = {
        mode: String(s.mode ?? 'inline'),
        instanceId: typeof s.instanceId === 'string' ? s.instanceId : '',
        at: Number(s.at) || 0,
        // ⚠️ **记住这个 surface 的窗口矩形和「什么时候变成浮窗形态」**：
        //   服务端要靠它把「桌面上那个窗口」和「哪个 surface 开的」对上号
        //   （否则没法判断谁是多余的、该让谁让位）。
        rect: normalizeRect(s.rect),
        since: Number(s.since) || 0,
      };
    }
  }
  return {
    desired: Boolean(value.desired),
    // ⚠️ 老存档没有这个字段 ⇒ 当作「要常驻」（默认值最贴近用户预期）。
    resident: value.resident === undefined ? true : Boolean(value.resident),
    surfaces,
    updatedAt: Number(value.updatedAt) || 0,
    // ⚠️ 「这台机器上确实出现过桌面浮窗」——自愈的前提之一：
    //   没有过浮窗就别主动去开一个（免得凭空弹出个面板）。
    //   迁移口径：存档里已经有 window 形态的 surface ⇒ 说明确实有过浮窗。
    hadWindow: Boolean(value.hadWindow)
      || Object.keys(surfaces).some((key) => surfaces[key].mode === 'window'),
    // ⚠️ 自愈记录（最近 5 条）：为什么弹回来 / 弹回来没有 —— 落盘才查得到。
    selfHeal: Array.isArray(value.selfHeal)
      ? value.selfHeal.filter((x) => x && typeof x === 'object').slice(-5)
      : [],
  };
}

/**
 * 整理窗口矩形（宿主给的是内容区坐标，这里只存数值）。
 *
 * @param {unknown} value
 * @returns {{x: number, y: number, w: number, h: number}|null}
 */
function normalizeRect(value) {
  if (!isPlainObject(value)) return null;
  return {
    x: Number(value.x) || 0,
    y: Number(value.y) || 0,
    w: Number(value.w) || 0,
    h: Number(value.h) || 0,
  };
}

/**
 * 整理「入向同步」那段状态。
 * @param {unknown} value
 * @returns {ReturnType<typeof defaultState>['inbound']}
 */
function normalizeInbound(value) {
  const base = defaultState().inbound;
  if (!isPlainObject(value)) return base;
  return {
    transcriptPath: typeof value.transcriptPath === 'string' ? value.transcriptPath : '',
    sessionId: typeof value.sessionId === 'string' ? value.sessionId : '',
    lastAt: Number(value.lastAt) || 0,
    lastProbeAt: Number(value.lastProbeAt) || 0,
    lastItemAt: Number(value.lastItemAt) || 0,
    lastEventAt: Number(value.lastEventAt) || 0,
    backfilled: Number(value.backfilled) || 0,
    status: typeof value.status === 'string' ? value.status : base.status,
    error: typeof value.error === 'string' ? value.error : '',
  };
}

/**
 * 宿主「发送快捷键」的三种行为（宿主 settings.enter_behavior_* 的取值）。
 */

/**
 * 整理设置。
 *
 * ⭐ 权限模式是四档枚举（见 permissions.mjs），**不再是布尔开关**：
 *   老存档里的 collaborate 会被丢掉 —— 那一层语义已经并进四档，
 *   读老存档时直接回落到默认档（跟随全局）。
 *
 * ⚠️ 「语音输入 / 发送快捷键」那两个字段已经整个去掉了：
 *   老存档里还留着它们，这里**直接丢掉**（不迁、不留半截状态）。
 *
 * @param {unknown} value
 * @returns {{permissionMode: string}}
 */
function normalizeSettings(value) {
  const base = defaultState().settings;
  if (!isPlainObject(value)) return base;
  return {
    permissionMode: PERMISSION_MODES.includes(String(value.permissionMode))
      ? String(value.permissionMode)
      : base.permissionMode,
  };
}

/**
 * 整理计划清单。
 * @param {unknown} value
 * @returns {{items: Array<Record<string, unknown>>}}
 */
function normalizePlan(value) {
  const items = [];
  if (isPlainObject(value) && Array.isArray(value.items)) {
    for (const item of value.items) {
      if (!isPlainObject(item)) continue;
      const text = String(item.text ?? '').trim();
      if (!text) continue;
      items.push({
        id: String(item.id || ''),
        text,
        done: Boolean(item.done),
        at: Number(item.at) || 0,
      });
    }
  }
  return { items: items.slice(-100) };
}

/**
 * 整理待确认投递。
 * @param {unknown} value
 * @returns {{deliveries: Array<Record<string, unknown>>}}
 */
function normalizePending(value) {
  const deliveries = [];
  if (isPlainObject(value) && Array.isArray(value.deliveries)) {
    for (const item of value.deliveries) {
      if (!isPlainObject(item)) continue;
      const id = String(item.id || '').trim();
      if (!id) continue;
      deliveries.push({
        id,
        text: String(item.text ?? ''),
        attachmentIds: Array.isArray(item.attachmentIds)
          ? item.attachmentIds.map((x) => String(x)).filter(Boolean)
          : [],
        reason: String(item.reason ?? ''),
        rule: String(item.rule ?? ''),
        source: String(item.source ?? ''),
        at: Number(item.at) || 0,
      });
    }
  }
  return { deliveries: deliveries.slice(-20) };
}

/**
 * 把读回来的存档整理成合法状态（缺字段补默认，多余字段丢掉）。
 * @param {unknown} raw
 * @returns {ReturnType<typeof defaultState>}
 */
/**
 * 整理「已转投过」的账本（2026-11-27）。
 * @param {unknown} value
 * @returns {Record<string, any>}
 */
function normalizeRelayedRequests(value) {
  const out = {};
  if (!isPlainObject(value)) return out;
  for (const key of Object.keys(value)) {
    const rec = value[key];
    if (!isPlainObject(rec)) continue;
    const rid = String(rec.requestId || key || '').trim();
    if (!rid) continue;
    out[rid] = {
      requestId: rid,
      state: String(rec.state || ''),
      at: Number(rec.at) || 0,
      text: String(rec.text || ''),
      delivered: rec.delivered === true,
      delivery: isPlainObject(rec.delivery) ? { ...rec.delivery } : null,
    };
  }
  return out;
}

export function normalizeState(raw) {
  const base = defaultState();
  if (!isPlainObject(raw)) return base;
  const ball = isPlainObject(raw.ball) ? raw.ball : {};
  const naming = isPlainObject(raw.naming) ? raw.naming : {};
  const snap = SNAP_MODES.includes(String(ball.snap)) ? String(ball.snap) : 'free';
  const floatWindow = normalizeFloatWindow(raw.floatWindow, raw.windowState);
  // ⚠️ **最小化 ⇒ desired 必须是 false**（2026-11-26）：
  //   用户说了「藏起来」⇒ 运行时/宿主重启后**不许自己弹回来**（托盘才是恢复入口）。
  //   「要常驻桌面」这个**意图**记在 resident 上，最小化不动它。
  //   这条放在**读档时**做 ⇒ 老存档（升级前写的 desired=true）也不会漏。
  const minimized = Boolean(raw.minimized);
  if (minimized && floatWindow.desired) floatWindow.desired = false;
  return {
    version: STATE_VERSION,
    ball: {
      x: Number.isFinite(Number(ball.x)) ? Math.round(Number(ball.x)) : base.ball.x,
      y: Number.isFinite(Number(ball.y)) ? Math.round(Number(ball.y)) : base.ball.y,
      snap,
    },
    // ⚠️⚠️ **空串就是空串**（2026-11-26 多用户适配）：
    //   旧写法「非空才用 raw，否则回落默认值」会把**用户主动清掉的固定**又变回
    //   那条写死的会话 id ⇒ 取消固定重启后又粘回去。
    //   现在默认值本身就是空串 ⇒ 未设置 = 空；被清空 = 空。
    //   两种「空」的**区别**记在 targetSessionCleared 上。
    targetSessionId:
      typeof raw.targetSessionId === 'string' ? raw.targetSessionId.trim() : base.targetSessionId,
    targetSessionCleared: Boolean(raw.targetSessionCleared),
    targetAuto: Boolean(raw.targetAuto),
    targetSource: typeof raw.targetSource === 'string' ? raw.targetSource : base.targetSource,
    targetAgentName:
      typeof raw.targetAgentName === 'string' ? raw.targetAgentName : base.targetAgentName,
    targetVisibility:
      typeof raw.targetVisibility === 'string' ? raw.targetVisibility : base.targetVisibility,
    targetStale: isPlainObject(raw.targetStale)
      ? {
        sessionId: String(raw.targetStale.sessionId ?? ''),
        reason: String(raw.targetStale.reason ?? ''),
        at: Number(raw.targetStale.at) || 0,
      }
      : base.targetStale,
    relaySessionId: typeof raw.relaySessionId === 'string' ? raw.relaySessionId : '',
    reclaimSessionId: typeof raw.reclaimSessionId === 'string' ? raw.reclaimSessionId : '',
    answerSessionId: typeof raw.answerSessionId === 'string' ? raw.answerSessionId : '',
    askSessionId: typeof raw.askSessionId === 'string' ? raw.askSessionId : '',
    bunnySessionId: typeof raw.bunnySessionId === 'string' ? raw.bunnySessionId : '',
    lastDelivery: isPlainObject(raw.lastDelivery) ? raw.lastDelivery : null,
    windowState: isPlainObject(raw.windowState) ? { ...raw.windowState } : null,
    floatWindow,
    mood: normalizeMoodRecord(raw.mood),
    unread: normalizeUnread(raw.unread),
    prefs: normalizePrefs(raw.prefs),
    settings: normalizeSettings(raw.settings),
    plan: normalizePlan(raw.plan),
    pending: normalizePending(raw.pending),
    inbound: normalizeInbound(raw.inbound),
    minimized,
    relayedRequests: normalizeRelayedRequests(raw.relayedRequests),
    naming: {
      her: typeof naming.her === 'string' && naming.her.trim() ? naming.her : base.naming.her,
      user: typeof naming.user === 'string' ? naming.user : '',
    },
  };
}

export class BallState {
  /**
   * @param {string} dataDir Host 注入的运行期数据目录
   * @param {{info?: (code: string, fields?: Record<string, unknown>) => void, warn?: (code: string, fields?: Record<string, unknown>) => void}} [logger]
   */
  constructor(dataDir, logger = {}) {
    this.dataDir = dataDir;
    this.file = `${dataDir}/state.json`;
    this.logger = logger;
    /** @type {ReturnType<typeof defaultState>} */
    this.data = defaultState();
    this.queue = createWriteQueue();
  }

  /**
   * 读回上次的状态。首次运行没有存档，用默认值。
   * @returns {Promise<void>}
   */
  async load() {
    try {
      const { readFile } = await import('node:fs/promises');
      const raw = await readFile(this.file, 'utf8');
      this.data = normalizeState(JSON.parse(raw));
      // ⚠️ **运行时刚起来 ⇒ 上一个运行时开的浮窗已经跟着它一起没了**
      //   （实测：运行时 19:45 重启后，19:42 弹出来的那个浮窗确实消失了）。
      //   所以 surfaces 表要清空 —— 否则「谁占着浮窗」会一直记着一个早就没了的窗口，
      //   自动弹回会被它挡住（球就不出来了）。
      if (this.data.floatWindow && Object.keys(this.data.floatWindow.surfaces).length) {
        this.data.floatWindow.surfaces = {};
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown';
      // 读不到存档是正常的（首次运行）；**解析失败**才值得留痕。
      if (reason !== 'ENOENT') {
        this.logger.warn?.('bunny_ball.state.load_failed', { reason });
      }
      this.data = defaultState();
    }
  }

  /**
   * 原子写盘。
   * @returns {Promise<void>}
   */
  async persist() {
    await this.queue(() => writeJsonAtomic(this.file, this.data));
  }

  /**
   * 对外快照（页面读它渲染）。
   * @returns {Record<string, unknown>}
   */
  snapshot() {
    return {
      ball: { ...this.data.ball },
      targetSessionId: this.data.targetSessionId,
      targetSessionCleared: !!this.data.targetSessionCleared,
      targetAuto: !!this.data.targetAuto,
      targetSource: String(this.data.targetSource || 'none'),
      targetAgentName: String(this.data.targetAgentName || ''),
    targetVisibility: String(this.data.targetVisibility || ''),
      minimized: !!this.data.minimized,
      relaySessionId: this.data.relaySessionId,
      reclaimSessionId: this.data.reclaimSessionId,
      answerSessionId: this.data.answerSessionId,
      askSessionId: this.data.askSessionId,
      hasRelaySession: !!this.data.relaySessionId,
      hasReclaimSession: !!this.data.reclaimSessionId,
      hasAnswerSession: !!this.data.answerSessionId,
      hasAskSession: !!this.data.askSessionId,
      hasBunnySession: !!this.data.bunnySessionId,
      // ⚠️ **自己那条会话的 id**（2026-11-27 · A）：
      //   用户点过「连不上，点一下继续」建出来的那条 ⇒ 界面/自检要看得见它。
      bunnySessionId: String(this.data.bunnySessionId || ''),
      // ⚠️ **失效目标的留痕**（2026-11-27 · F2）：
      //   「上次固定的那条在这台机器上根本不存在，已被清掉」。
      targetStale: { ...(this.data.targetStale || { sessionId: '', reason: '', at: 0 }) },
      lastDelivery: this.data.lastDelivery,
      windowState: this.data.windowState ? { ...this.data.windowState } : null,
      floatWindow: {
        desired: !!this.data.floatWindow?.desired,
        resident: this.data.floatWindow?.resident !== false,
        surfaces: { ...(this.data.floatWindow?.surfaces || {}) },
        updatedAt: Number(this.data.floatWindow?.updatedAt) || 0,
      },
      mood: { ...this.data.mood },
      unread: { ...this.data.unread },
      prefs: { ...this.data.prefs },
      settings: { ...this.data.settings },
      plan: { items: this.data.plan.items.map((i) => ({ ...i })) },
      pending: { deliveries: this.data.pending.deliveries.map((i) => ({ ...i })) },
      naming: { ...this.data.naming },
      inbound: { ...normalizeInbound(this.data.inbound) },
    };
  }

  /**
   * 更新入向同步的状态（探针每次跑完写一次）。
   * @param {Record<string, unknown>} patch
   * @returns {Promise<Record<string, unknown>>}
   */
  async setInbound(patch) {
    const next = normalizeInbound(this.data.inbound);
    const p = patch && typeof patch === 'object' ? patch : {};
    for (const key of Object.keys(next)) {
      if (!(key in p)) continue;
      const value = p[key];
      if (typeof next[key] === 'number') {
        const num = Number(value);
        if (Number.isFinite(num)) next[key] = num;
        continue;
      }
      if (typeof next[key] === 'string') {
        if (typeof value === 'string') next[key] = value;
        continue;
      }
      next[key] = value;
    }
    this.data.inbound = next;
    await this.persist();
    return { ...next };
  }

  /**
   * 记下小球位置。
   * @param {{x: number, y: number, snap?: string}} pos
   * @returns {Promise<void>}
   */
  async setBall(pos) {
    this.data.ball = {
      x: Math.round(Number(pos.x)),
      y: Math.round(Number(pos.y)),
      snap: SNAP_MODES.includes(String(pos.snap)) ? String(pos.snap) : 'free',
    };
    await this.persist();
  }

  /**
   * 固定/取消固定投递目标会话。
   * @param {string} sessionId 空串 = 回到自动发现
   * @returns {Promise<void>}
   */
  async setTargetSession(sessionId) {
    const id = String(sessionId ?? '').trim();
    // ⚠️ **换了目标 ⇒ 上一条的 visibility 不再作数**（2026-11-27 · F2）：
    //   visibility 是**那条会话**的属性（hidden ⇒ 不许直连）⇒
    //   留着旧值会让新目标也走「跳过直连」，或让失效目标的 hidden 标记串台。
    if (id !== this.data.targetSessionId) this.data.targetVisibility = '';
    this.data.targetSessionId = id;
    // ⚠️ 「主动清空」和「从没设过」要分得开（见 defaultState 的说明）。
    this.data.targetSessionCleared = !id;
    // ⚠️ 用户手动指定的 ⇒ **不是**自动发现的。
    this.data.targetAuto = false;
    this.data.targetSource = id ? 'manual' : 'none';
    await this.persist();
  }

  /**
   * 记下「自动发现」找到的目标会话。
   *
   * ⚠️ **和用户手动固定是两回事**（2026-11-26）：这条 id 是**机器自己查出来的**
   *   （宿主库反查 main_session_id / 会话列表），不是用户指的 ⇒ 用 targetAuto 标出来，
   *   界面才能说「自动找到的那条」，而不是「你固定的那条」。
   *   投递兜底命中后调它 ⇒ 下次直接用对的那条，不再拿死 id 撞一遍。
   *
   * @param {string} sessionId
   * @param {string} [source] host-db / sessions
   * @returns {Promise<void>}
   */
  async setAutoTargetSession(sessionId, source = 'host-db', visibility = '') {
    const id = String(sessionId ?? '').trim();
    if (!id) return;
    this.data.targetSessionId = id;
    this.data.targetAuto = true;
    this.data.targetSource = String(source || 'host-db');
    // ⚠️ 连「这条会话在宿主列表里是不是在列的」一起记下来（2026-11-27）：
    //   hidden ⇒ 直连那条路必然失败 ⇒ 下次投递直接走中继。
    this.data.targetVisibility = String(visibility ?? '');
    // 目标现在**有值**了 ⇒ 「被清空」这个标记不再成立
    //   （它是「用户明确钉死/取消钉死」的意图，不是「当前有没有目标」）。
    this.data.targetSessionCleared = false;
    await this.persist();
  }

  /**
   * 记下「上次固定的目标是失效的，已被清掉」。
   *
   * ⚠️ **为什么要留痕**（2026-11-27 · F2）：
   *   失效目标被清掉时，用户界面上原本显示的是「你固定的那条」。
   *   现在它变成「自动发现」⇒ 用户会以为是自己改的 ⇒ 得让他知道
   *   「系统清掉了一条**在这台机器上根本不存在**的会话」。
   *
   * @param {string} sessionId 被清掉的那条 id
   * @param {string} [reason] 为什么判定为失效
   * @returns {Promise<void>}
   */
  async markTargetStale(sessionId, reason = '') {
    this.data.targetStale = {
      sessionId: String(sessionId ?? '').trim(),
      reason: String(reason ?? ''),
      at: Date.now(),
    };
    await this.persist();
  }

  /**
   * 记下中继会话 id。
   * @param {string} sessionId
   * @returns {Promise<void>}
   */
  async setRelaySession(sessionId, purpose = 'relay') {
    const id = String(sessionId ?? '').trim();
    // ⚠️ **答案回灌单独一个中继会话**（2026-11-26 加）：
    //   「一个会话一轮只能有一个 run」⇒ 和正常中继共用一个会话会撞 BUSY，
    //   答案投不出去。分开放，两条线互不占用。
    if (purpose === 'reclaim') this.data.reclaimSessionId = id;
    else if (purpose === 'answer') this.data.answerSessionId = id;
    // ⚠️⚠️ **「先问后转」那条腿自己一个会话**（2026-11-28 · izzy 现场 bug 修）：
    //   「一个会话一轮只能有一个 run」⇒ 问卷中继与正常中继共用一条 ⇒ 撞车 ⇒
    //   宿主只回一句笼统的 TURN_FAILED（现场两个 agent 的轮次报同一个错）。
    else if (purpose === 'ask') this.data.askSessionId = id;
    else this.data.relaySessionId = id;
    await this.persist();
  }

  /**
   * 记下最小化状态（落盘 ⇒ 重启后不会自己弹回来）。
   * @param {boolean} on
   * @returns {Promise<void>}
   */
  async setMinimized(on) {
    const next = Boolean(on);
    const fw = normalizeFloatWindow(this.data.floatWindow, this.data.windowState);
    if (next && !this.data.minimized) {
      // ⚠️ 最小化之前**记住**「用户本来要它常驻」——
      //   最小化只该藏起来，不该改用户的意图。
      fw.resident = fw.desired !== false;
      // ⚠️ 最小化 ⇒ **不再自动弹回**（落盘 ⇒ 运行时/宿主重启后也不弹）。
      //   这一步做在状态层，调用方（服务端）不必再自己改一遍。
      fw.desired = false;
      fw.updatedAt = Date.now();
      this.data.floatWindow = fw;
    }
    if (!next && this.data.minimized) {
      // 恢复 ⇒ 把「常驻」这个意图还回去（否则恢复后就不常驻了）。
      fw.desired = fw.resident !== false;
      fw.updatedAt = Date.now();
      this.data.floatWindow = fw;
    }
    this.data.minimized = next;
    await this.persist();
  }

  /**
   * 记下插件自己持有的 Bunny 会话 id。
   * @param {string} sessionId
   * @returns {Promise<void>}
   */
  async setBunnySession(sessionId) {
    this.data.bunnySessionId = String(sessionId ?? '').trim();
    await this.persist();
  }

  /**
   * 记下最近一次投递结果。
   * @param {Record<string, unknown> | null} delivery
   * @returns {Promise<void>}
   */
  async setLastDelivery(delivery) {
    this.data.lastDelivery = delivery ? { ...delivery, at: Date.now() } : null;
    await this.persist();
  }

  /**
   * 记下最近一次「问卷答案独立回灌」的结果。
   *
   * ⚠️ **和 lastDelivery 分开记**：那是「用户在小球里打字投递」的结果，
   *   这是「用户点完问卷、答案被送回发起会话」的结果 —— 两件事、两个观测点。
   *
   * @param {Record<string, unknown> | null} delivery
   * @returns {Promise<void>}
   */
  async setLastAnswerDelivery(delivery) {
    this.data.lastAnswerDelivery = delivery ? { ...delivery, at: Date.now() } : null;
    await this.persist();
  }

  /**
   * 记下页面上报的宿主窗口状态（模式 / 尺寸 / 坐标 / 穿透 / 展开态）。
   * @param {Record<string, unknown>} info
   * @returns {Promise<void>}
   */
  async setWindowState(info) {
    // 页面被重新加载时，旧实例的埋点不能丢 —— 按实例留档（最近 5 个）。
    const prev = this.data.windowState || {};
    let history = Array.isArray(prev.traceHistory) ? prev.traceHistory : [];
    if (prev.instanceId && info.instanceId && prev.instanceId !== info.instanceId
        && Array.isArray(prev.trace) && prev.trace.length) {
      history = history.concat([{ instanceId: prev.instanceId, at: prev.at, trace: prev.trace }]).slice(-3);
    }
    this.data.windowState = { ...info, traceHistory: history, at: Date.now() };
    await this.persist();
    // ⚠️⚠️ **2026-11-30 · 任务 132**：**按实例各写一份 sidecar**。
    //   旧写法只有**一个** windowState 槽位 ⇒ 面板页 / 浮窗页 / 兄弟实例互相覆盖
    //   ⇒ 真机实测：同一个文件两次读出「60 条」和「0 条」⇒ B 类证据直接取不到。
    //   ⇒ 每个实例一份 <dataDir>/traces/<instanceId>.json ⇒ 互不覆盖。
    await this.writeInstanceTrace(info);
  }

  /**
   * 按实例写一份拖拽证据（兄弟实例互不覆盖）。
   * @param {Record<string, unknown>} info
   * @returns {Promise<void>}
   */
  async writeInstanceTrace(info) {
    const id = String((info && info.instanceId) || '').trim();
    if (!id) return;
    try {
      const { mkdir } = await import('node:fs/promises');
      const { join } = await import('node:path');
      const dir = join(this.dataDir, 'traces');
      await mkdir(dir, { recursive: true });
      const file = join(dir, id.replace(/[^a-zA-Z0-9._-]/g, '_') + '.json');
      await writeJsonAtomic(file, {
        instanceId: id,
        surfaceId: String((info && info.surfaceId) || ''),
        at: Date.now(),
        mode: String((info && info.mode) || ''),
        width: Number(info && info.width) || 0,
        height: Number(info && info.height) || 0,
        x: Number(info && info.x) || 0,
        y: Number(info && info.y) || 0,
        topmostTrace: Array.isArray(info && info.topmostTrace) ? info.topmostTrace : [],
        trace: Array.isArray(info && info.trace) ? info.trace : [],
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown';
      this.logger.warn?.('bunny_ball.state.instance_trace_failed', { reason });
    }
  }

  /**
   * 记一次「宿主 surface 的形态变更」，并据此维护 desired。
   *
   * 判据（**不靠猜**）：
   *  - 同一个 surfaceId 从 window 变回 inline ⇒ 用户把浮窗关掉了
   *    ⇒ 不再自动弹回（否则关一次它就弹回来一次）。
   *  - **别的** surface 报 inline（面板预览页 / 右侧 Browser 页）
   *    ⇒ 什么都不做：浮窗还在，只是那个页面自己没被弹出去。
   *  - 报告 window ⇒ 它就是桌面浮窗，desired 置 true。
   *
   * 为什么「关掉浮窗」这件事在重启后不会被误判：宿主/运行时重启时
   * 服务端进程**跟着一起死**，死掉的进程观察不到那次关闭；
   * desired 是落在磁盘上的，重启后读回来还是 true —— 于是能自动弹回。
   *
   * @param {{surfaceId?: string, instanceId?: string, mode?: string}} report
   * @returns {Promise<{desired: boolean, surfaces: Record<string, unknown>}>}
   */
  async setFloatWindowReport(report) {
    const r = report && typeof report === 'object' ? report : {};
    const surfaceId = typeof r.surfaceId === 'string' ? r.surfaceId : '';
    const mode = String(r.mode ?? '');
    const instanceId = typeof r.instanceId === 'string' ? r.instanceId : '';
    const fw = normalizeFloatWindow(this.data.floatWindow, this.data.windowState);
    if (surfaceId) {
      const prev = fw.surfaces[surfaceId];
      if (mode === 'window') {
        // ⚠️⚠️ **最小化期间不许把 desired 写回 true**（2026-11-26 修）：
        //   页面被藏起来以后**照样在跑、照样在上报** window 形态，
        //   这里不挡住的话 desired 会被粘成 true ⇒
        //   运行时/宿主一重启，小球就自己弹回来了 —— 正好违反「最小化就别回来」。
        if (this.data.minimized !== true) fw.desired = true;
        // ⚠️ 记一笔「确实有过浮窗」：自愈要靠它判断该不该去请宿主重载页面。
        fw.hadWindow = true;
      } else if (mode === 'inline' && prev && prev.mode === 'window') {
        // ⚠️⚠️ **2026-12-03 · 154：只有用户自己收回浮窗才算「不要常驻」**。
        //   旧写法只要看到「同一个 surface 从 window 变回 inline」就把 desired 压成 false。
        //   实测（某次实测）：宿主把浮窗那一页**原地重载**成内嵌页
        //   （同 surfaceId、新 instanceId）⇒ 插件把它误读成「用户把浮窗关掉了」
        //   ⇒ desired=false ⇒ 自愈判 not-desired（self-heal.mjs）+ 客户端不再挂自动弹回
        //   （index.html boot 只在 desiredFloatWindow 时 armAutoRestore）
        //   ⇒ **桌面浮窗永远回不来**（这就是「bunny ball 打不开了」的根因）。
        //   客户端今天**没有任何**「用户收回浮窗」的路径 —— 唯一调
        //   updateWindow({mode:'inline'}) 的地方是让位 floatYieldIfDuplicate ——
        //   所以这条分支过去**只会误判**。现在必须显式声明 closedBy:'user' 才压 desired；
        //   将来真做「用户收回」时，由客户端在收回前上报这个字段。
        if (String(r.closedBy ?? '') === 'user') fw.desired = false;
      }
      fw.surfaces[surfaceId] = {
        mode: mode || 'inline',
        instanceId,
        at: Date.now(),
        // ⚠️ 窗口矩形 + 「什么时候变成浮窗形态」：服务端靠它判断谁是多余的浮窗。
        rect: normalizeRect(report.rect) || normalizeRect({
          x: report.x, y: report.y, w: report.width, h: report.height,
        }),
        since: Number(report.since) || 0,
      };
    }
    fw.updatedAt = Date.now();
    this.data.floatWindow = fw;
    await this.persist();
    return { desired: fw.desired, surfaces: { ...fw.surfaces } };
  }

  /**
   * 「要不要常驻桌面浮窗」这个开关（本地指令通道的 float 命令用）。
   *
   * ⚠️ desired 落磁盘 ⇒ 重启后读得回来 ⇒ 自动弹回才有意义。
   *
   * @param {boolean} on
   * @returns {Promise<{desired: boolean, hadWindow: boolean}>}
   */
  async setFloatWindowSelfHeal(entry) {
    const fw = normalizeFloatWindow(this.data.floatWindow, this.data.windowState);
    const row = entry && typeof entry === 'object' ? { ...entry } : { at: Date.now() };
    fw.selfHeal = [...(fw.selfHeal || []), row].slice(-5);
    fw.updatedAt = Date.now();
    this.data.floatWindow = fw;
    await this.persist();
    return { selfHeal: fw.selfHeal.slice() };
  }

  async setFloatWindowHadWindow(on) {
    const fw = normalizeFloatWindow(this.data.floatWindow, this.data.windowState);
    fw.hadWindow = Boolean(on);
    fw.updatedAt = Date.now();
    this.data.floatWindow = fw;
    await this.persist();
    return { hadWindow: fw.hadWindow };
  }

  async setFloatWindowDesired(on) {
    const fw = normalizeFloatWindow(this.data.floatWindow, this.data.windowState);
    fw.desired = Boolean(on);
    fw.updatedAt = Date.now();
    this.data.floatWindow = fw;
    await this.persist();
    return { desired: fw.desired, hadWindow: Boolean(fw.hadWindow) };
  }

  /**
   * 切状态轨道。
   * @param {string} key idle / thinking / working / celebrate
   * @param {string} [source] event / agent / user / auto
   * @returns {Promise<{key: string, at: number, source: string}>}
   */
  async setMood(key, source = 'event') {
    const k = isValidMood(key) ? String(key) : DEFAULT_MOOD;
    this.data.mood = { key: k, at: Date.now(), source: String(source || 'event') };
    await this.persist();
    return { ...this.data.mood };
  }

  /**
   * 未读 +1 —— 主会话来了新回复、而小球正收着。
   * @returns {Promise<number>} 新的未读数
   */
  async bumpUnread() {
    const base = normalizeUnread(this.data.unread).count;
    this.data.unread = { count: base + 1, at: Date.now() };
    await this.persist();
    return this.data.unread.count;
  }

  /**
   * 未读清零（展开即清）。
   * @returns {Promise<number>}
   */
  async clearUnread() {
    if (!normalizeUnread(this.data.unread).count) return 0;
    this.data.unread = { count: 0, at: Date.now() };
    await this.persist();
    return 0;
  }

  /**
   * 改开关（状态光圈）+ 外观主题。
   *
   * ⚠️ theme 是**纯外观**：写进去的只是配色 / 光晕，不牵动任何能力逻辑。
   *   认不出来的 id 会被归一化成默认主题（classic），跟权限模式一个口径。
   * ⚠️ 未读光晕**整项去掉了**：这里不再认 unreadGlow，写回时也不会输出它。
   *
   * @param {{statusGlow?: boolean, theme?: string, panelSize?: {w:number,h:number}|null}} patch
   * @returns {Promise<{statusGlow: boolean, theme: string, panelSize: {w:number,h:number}|null}>}
   */
  async setPrefs(patch) {
    const p = patch && typeof patch === 'object' ? patch : {};
    const next = normalizePrefs(this.data.prefs);
    if (typeof p.statusGlow === 'boolean') next.statusGlow = p.statusGlow;
    if (typeof p.theme === 'string') next.theme = normalizeSkinTheme(p.theme);
    // ⚠️ **面板尺寸**（2026-11-28 · 任务 116）：没传 ⇒ 原样保留（不覆盖）
    if (p.panelSize !== undefined) next.panelSize = normalizePanelSize(p.panelSize);
    this.data.prefs = next;
    await this.persist();
    return { ...next };
  }

  /**
   * 改设置（**只有权限模式**这一项）。
   * @param {{permissionMode?: string}} patch
   * @returns {Promise<{permissionMode: string}>}
   */
  async setSettings(patch) {
    const p = patch && typeof patch === 'object' ? patch : {};
    const next = normalizeSettings(this.data.settings);
    if (typeof p.permissionMode === 'string' && PERMISSION_MODES.includes(p.permissionMode)) {
      next.permissionMode = p.permissionMode;
    }
    this.data.settings = next;
    await this.persist();
    return { ...next };
  }

  /**
   * 改计划清单（加一项 / 勾一项 / 删一项 / 清空）。
   * @param {{action?: string, id?: string, text?: string}} patch
   * @returns {Promise<{items: Array<Record<string, unknown>>}>}
   */
  async setPlan(patch) {
    const p = patch && typeof patch === 'object' ? patch : {};
    const action = String(p.action || 'add');
    const items = normalizePlan(this.data.plan).items.slice();
    if (action === 'add') {
      const text = String(p.text ?? '').trim();
      if (text) {
        items.push({
          id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          text: text.slice(0, 300),
          done: false,
          at: Date.now(),
        });
      }
    } else if (action === 'toggle') {
      const id = String(p.id || '');
      const hit = items.find((i) => i.id === id);
      if (hit) hit.done = !hit.done;
    } else if (action === 'remove') {
      const id = String(p.id || '');
      const idx = items.findIndex((i) => i.id === id);
      if (idx >= 0) items.splice(idx, 1);
    } else if (action === 'clear') {
      items.length = 0;
    }
    this.data.plan = { items };
    await this.persist();
    return { items: items.map((i) => ({ ...i })) };
  }

  /**
   * 记一条待确认投递。
   * @param {{id: string, text: string, attachmentIds?: string[], references?: any[], reason?: string, rule?: string, source?: string}} item
   * @returns {Promise<{deliveries: Array<Record<string, unknown>>}>}
   */
  async addPending(item) {
    const next = normalizePending(this.data.pending);
    next.deliveries.push({
      id: String(item.id),
      text: String(item.text ?? ''),
      attachmentIds: Array.isArray(item.attachmentIds) ? item.attachmentIds.map(String) : [],
      // ⚠️ 引用（chip 背后的真身）也要留档 —— 界面只显示「参考」，真身不能丢
      references: (Array.isArray(item.references) ? item.references : []).slice(0, 20).map((x) => ({
        kind: String(x?.kind || ''),
        id: String(x?.id || ''),
        name: String(x?.name || ''),
        token: String(x?.token || ''),
      })),
      reason: String(item.reason ?? ''),
      rule: String(item.rule ?? ''),
      source: String(item.source ?? ''),
      at: Date.now(),
    });
    this.data.pending = { deliveries: next.deliveries.slice(-20) };
    await this.persist();
    return { deliveries: this.data.pending.deliveries.map((i) => ({ ...i })) };
  }

  /**
   * 取一条待确认投递（批准或拒绝时用）。
   * @param {string} id
   * @returns {Promise<Record<string, unknown>|null>}
   */
  async takePending(id) {
    const next = normalizePending(this.data.pending);
    const idx = next.deliveries.findIndex((i) => i.id === String(id));
    if (idx < 0) return null;
    const [hit] = next.deliveries.splice(idx, 1);
    this.data.pending = { deliveries: next.deliveries };
    await this.persist();
    return hit;
  }

  /**
   * 改称呼。
   * @param {{her?: string, user?: string}} naming
   * @returns {Promise<void>}
   */
  async setNaming(naming) {
    if (typeof naming.her === 'string' && naming.her.trim()) {
      this.data.naming.her = naming.her.trim();
    }
    if (typeof naming.user === 'string') {
      this.data.naming.user = naming.user.trim();
    }
    await this.persist();
  }
}
