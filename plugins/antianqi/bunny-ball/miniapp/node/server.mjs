// @ts-check

/**
 * Bunny 悬浮球的 Node 服务。
 *
 * 它干四件事：
 *   1. 把页面（悬浮球 + 对话窗）端出去；
 *   2. 读 Hook 事件总线，把**主会话里正在发生的对话**镜像进小球（SSE 推给页面）；
 *   3. 接收小球输入框发来的话，**投递到目标会话**并把回复拿回来；
 *   4. 挂一个托管 MCP 端点，让 Agent 也能指挥小球。
 *
 * ⚠️ **边界**：
 *   · 只写宿主给本插件分的数据目录（state.json / mirror.json），
 *     **不碰** v2/ 下的 sqlite、auth/、会话数据；
 *   · 页面端不做业务判断，判断都在 Node 侧（页面薄一点，好测）。
 *
 * @module miniapp/node/server
 */

import { readFile, writeFile, open, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, relative, isAbsolute } from 'node:path';

import {
  listFloatWindows,
  decideFloatClaim,
  findSurfaceByRect,
  decideYieldOwners,
  floatWindowEnumSupported,
  probeFloatOcclusion,
  createFullscreenWatcher,
  FLOAT_WINDOW_TITLE,
} from './float-window.mjs';
import {
  decideSelfHeal,
  requestHostSurfaceOpen,
  decideFloatReloadNeeded,
  decideFloatVisibility,
  buildHostReloadAction,
  SELF_HEAL_PROBE_DELAYS_MS,
} from './self-heal.mjs';

import { BallState } from './state.mjs';
import { Mirror, EventBus, candidateEventPaths } from './mirror.mjs';
import {
  deliver,
  resolveTargetSession,
  describeError,
  reclaimReply,
  relayAskTurn,
  parseRelayReport,
  RELAY_MARKER,
  RECLAIM_MARKER,
  ASK_MARKER,
  reclaimRetryDelaysMs,
  reclaimDelayMs,
  replyAlreadyMirrored,
  // ⚠️ **自己那条 Bunny 会话**（2026-11-27 · A）：
  //   「连不上，点一下继续」⇒ 服务端 agent.create 自建一条 ⇒ 消息投进它。
  ensureBunnySession,
  ownBunnySessionIfAlive,
  // ⚠️⚠️ **对外的失败说明**（2026-11-28 · izzy 现场 bug 修）：
  //   内部策略名与宿主错误体只进日志；界面只拿到干净的「结论 + 下一步」。
  classifyDeliveryAttempts,
  publicDeliveryText,
  sanitizeUserText,
} from './delivery.mjs';
// 悬浮球里的「可点问卷卡」——ask_user 的等效实现（见 questionnaire.mjs）。
import {
  QuestionnaireStore,
  WithdrawnLedger,
  normalizeHostQuestion,
  normalizeHostPendingQuestion,
  normalizeLocalQuestion,
  buildAnswers,
  describeAnswers,
  CARD_KIND_HOST,
  CARD_KIND_HOST_PENDING,
  CARD_KIND_HOST_READONLY,
  CARD_KIND_LOCAL,
} from './questionnaire.mjs';
// 宿主「待答问卷」的**只读**读取腿（宿主主对话那张 ask_user 卡不会扇出到浮窗）。
import { readHostPendingQuestionnaires, isOwnedSession, readHostSessionTitles } from './host-pending.mjs';
// 兜底：宿主那张待答卡**销不掉账**时的「带答案回主对话」（见 host-card-jump.mjs）。
import { bringForwardToHostConversation } from './host-card-jump.mjs';
// 问卷答案的**独立回灌**通道（发卡即返回之后，答案不再走 MCP 调用的返回值）。
import { deliverAnswerToSession } from './answer-delivery.mjs';
import { extractTurnItems } from './transcript.mjs';
import {
  saveAttachment,
  listAttachments,
  resolveAttachments,
  buildAttachmentText,
  pickFilesOnHost,
  importFile,
  MAX_ATTACHMENT_BYTES,
} from './attachments.mjs';
import {
  resolveHostHome,
  // ⚠️ **严格版宿主目录**（2026-11-27 · F2）：不回落 ~/.minimax
  //   ⇒ 「这条会话在本机存不存在」这条判据不会对着**别的机器**回答。
  resolveHostHomeStrict,
  collectInventory,
  readGlobalPermission,
} from './inventory.mjs';
import {
  decideDelivery,
  describePermissionMode,
  PERMISSION_MODE_LABELS,
  PERMISSION_MODES,
} from './permissions.mjs';
import { InboundProbe } from './inbound-probe.mjs';
// 自动发现「这个用户自己的 Bunny 会话」（多用户适配，2026-11-26）。
import {
  discoverTargetSession,
  targetAgentName,
  // ⚠️ **宿主库反查**（2026-11-27 · B）：候选器要能列出 hidden 的主会话
  //   （宿主不列举 hidden 会话 ⇒ agent.sessions() 里看不到它）。
  readAgentMainSession,
  // ⚠️ **失效目标判据**（2026-11-27 · F2）：这条会话在本机宿主库里存不存在。
  sessionOnThisMachine,
} from './discover.mjs';
// 系统托盘（真的 Windows 托盘图标，见 tray.mjs 的说明）。
import {
  startTray,
  readTrayAction,
  writeTrayHeartbeat,
  trayAlive,
  traySupported,
} from './tray.mjs';
import { findTranscriptPath } from './inbound.mjs';
import { probeHost } from './probe.mjs';
import { CommandBus } from './commands.mjs';
import { createMcpHandler } from './mcp.mjs';
import { injectClientSha, clientShaOf } from './client-sha.mjs';
import { publicInventory } from './inventory.mjs';
import { buildRefCandidates } from './ref-candidates.mjs';
import {
  CELEBRATE_MS,
  MOODS,
  isValidMood,
  moodFromEvent,
  moodRef,
} from './mood.mjs';
// 只读任务快照（悬停卡片的数据源）—— 只读本机会话记录，不写任何东西。
// ⚠⚠ readTaskPayload = 快照 + **本轮范围** + 工作项 + 这一轮的进度（三种汇总口径并列）；
//   strictRoundView = 「严格本轮」的闸门（对照口径/退路口径一律挡在外面 ⇒ 不带历史进来）。
import { readTaskPayload, strictRoundView } from './tasks.mjs';
import { readHostBusy } from './task-phase.mjs';

/** 静态资源白名单：头像 + 四条状态轨道的精灵。 */
const ASSETS = new Map([
  ['bunny-avatar.png', 'image/png'],
  // ⚠️ 2026-11-28 · 任务 117：标题栏用的 96px 头像（498→28 是 17.8 倍缩图 ⇒ 锯齿）
  ['bunny-avatar-96.png', 'image/png'],
  ['mood-idle.webp', 'image/webp'],
  ['mood-thinking.webp', 'image/webp'],
  ['mood-working.webp', 'image/webp'],
  ['mood-celebrate.webp', 'image/webp'],
  // ⚠️ 2026-11-30 · 任务 137：**静止首帧**（同轨道第 0 帧的静态 PNG）。
  //   静置态期间用它替换动态精灵 ⇒ 浏览器没有帧可播 ⇒ 无交互期不再每帧重画整窗。
  ['mood-idle.still.png', 'image/png'],
  ['mood-thinking.still.png', 'image/png'],
  ['mood-working.still.png', 'image/png'],
  ['mood-celebrate.still.png', 'image/png'],
]);

/**
 * 宿主原版清单（+ 菜单 / 设置条目 / 令牌实测值）。
 *
 * ⭐ 这份清单是**从宿主 里读出来的原文**（来源见 JSON 里的 host 段），
 *   小球的菜单和设置面板按它渲染，自检拿它当参照。
 * 读一次就缓存住（文件是随包发布的静态资源，不会变）。
 *
 * @returns {Promise<Record<string, unknown>>}
 */
let hostAlignCache = null;
async function readHostAlign() {
  if (hostAlignCache) return hostAlignCache;
  // 清单已脱敏并移到 docs/（宿主内部标识不随包分发）；读不到就返回空对象，
  // 调用方（/api/host-align）拿到的就是「没有对齐清单」，不影响运行。
  try {
    const raw = await readFile(new URL('../../docs/host-align.json', import.meta.url), 'utf8');
    hostAlignCache = JSON.parse(raw);
  } catch {
    hostAlignCache = {};
  }
  return hostAlignCache;
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<unknown>}
 */
async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 512) throw new Error('BODY_TOO_LARGE');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return {};
  }
}

/**
 * 读**原始字节**（附件上传走这条路 —— 二进制不能拿 JSON 解析）。
 *
 * ⚠️ 超限直接抛 ATTACHMENT_TOO_LARGE：**不静默截断**，
 *   截断出来的文件是坏的，用户还以为发出去了。
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {number} [limit]
 * @returns {Promise<Buffer>}
 */
async function readRawBody(req, limit) {
  const max = Number(limit) || MAX_ATTACHMENT_BYTES;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw new Error('ATTACHMENT_TOO_LARGE');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} code
 * @param {unknown} payload
 */
function sendJson(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {string} html
 * @param {string} [clientSha]
 */
function sendHtml(res, html, clientSha = '') {
  const headers = {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
  };
  if (clientSha) headers['x-bunny-client-sha'] = String(clientSha);
  res.writeHead(200, headers);
  res.end(html);
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {string} location
 */
function redirect(res, location) {
  res.writeHead(302, { location });
  res.end();
}

/**
 * @param {any} context
 * @returns {Promise<{dispose: () => Promise<void>, port: number}>}
 */
export async function start(context, deps = {}) {
  // ⚠️ **窗口枚举器可注入**：自检不能真的去数本机桌面上的窗口。
  const listWindows = typeof deps.listWindows === 'function' ? deps.listWindows : listFloatWindows;
  // ⚠️ **遮挡探针可注入**（2026-11-26）：会起一次 PowerShell 查 z 序 ⇒ 自检必须能换掉。
  const probeOcclusion = typeof deps.probeOcclusion === 'function' ? deps.probeOcclusion : probeFloatOcclusion;
  // ⚠️ **全屏探针可注入**（2026-12-20）：真身会起一个常驻 PowerShell 子进程 ⇒ 自检注入假对象，不 spawn。
  const injectedFullscreenWatcher = deps.fullscreenWatcher && typeof deps.fullscreenWatcher === 'object'
    ? deps.fullscreenWatcher
    : null;
  // ⚠️ **退出进程可注入**：自检点了「退出」也不能把自检自己带走。
  const exitProcess = typeof deps.exitProcess === 'function' ? deps.exitProcess : (code) => process.exit(code);
  // ⚠️ **托盘可注入**：自检不能真的在测试机上弹出托盘图标。
  const startTrayFn = typeof deps.startTray === 'function' ? deps.startTray : startTray;
  // 宿主待答问卷的只读读取腿（可注入 ⇒ 自检不碰真宿主库）。
  const hostPendingReader = typeof deps.hostPendingReader === 'function'
    ? deps.hostPendingReader
    : readHostPendingQuestionnaires;
  // ⚠️ **会话标题读取腿可注入**（2026-11-27）：自检不碰真宿主库。
  const hostSessionTitleReader = typeof deps.hostSessionTitleReader === 'function'
    ? deps.hostSessionTitleReader
    : readHostSessionTitles;
  // ⚠️ **兜底动作可注入**（2026-11-27）：自检不能真的去抢前台、改用户剪贴板。
  const bringForward = typeof deps.bringForward === 'function'
    ? deps.bringForward
    : bringForwardToHostConversation;
  // 镜像轮询间隔（毫秒）；**0 = 关掉这条腿**（自检默认关，别干扰别的断言）。
  const hostPendingPollMs = Number.isFinite(Number(deps.hostPendingPollMs))
    ? Number(deps.hostPendingPollMs)
    : (process.env.BUNNY_BALL_HOST_PENDING_POLL_MS !== undefined
        && Number.isFinite(Number(process.env.BUNNY_BALL_HOST_PENDING_POLL_MS))
        ? Number(process.env.BUNNY_BALL_HOST_PENDING_POLL_MS)
        : 2500);
  const logger = context.logger ?? {
    info: () => {},
    warn: () => {},
    error: () => {},
  };

  // ===== 前台全屏探针（2026-12-20 全屏让位）=====
  // 宿主没有「前台是不是独占全屏」的接口（见 miniapp-window-handle / preload），
  // 所以由插件自己的常驻 Win32 探针给出；这里懒启动（客户端按需轮询才起），
  // 客户端不再轮询后空闲自动停，dispose 也收掉。
  const FULLSCREEN_WATCHER_IDLE_MS = 20000;
  let fullscreenWatcher = injectedFullscreenWatcher;
  let fullscreenWatcherIdleTimer = null;

  function fullscreenWatcherState() {
    if (!fullscreenWatcher) fullscreenWatcher = createFullscreenWatcher({ logger });
    if (typeof fullscreenWatcher.start === 'function') fullscreenWatcher.start();
    if (fullscreenWatcherIdleTimer) {
      clearTimeout(fullscreenWatcherIdleTimer);
      fullscreenWatcherIdleTimer = null;
    }
    if (!injectedFullscreenWatcher) {
      fullscreenWatcherIdleTimer = setTimeout(function () {
        fullscreenWatcherIdleTimer = null;
        if (fullscreenWatcher && typeof fullscreenWatcher.stop === 'function') {
          try { fullscreenWatcher.stop(); } catch (e) { /* ignore */ }
        }
      }, FULLSCREEN_WATCHER_IDLE_MS);
      if (typeof fullscreenWatcherIdleTimer.unref === 'function') fullscreenWatcherIdleTimer.unref();
    }
    const st = typeof fullscreenWatcher.getState === 'function' ? fullscreenWatcher.getState() : null;
    return st && typeof st === 'object'
      ? st
      : { ok: false, fullscreen: false, reason: 'unavailable', notificationState: 0, at: 0 };
  }

  const dataDir = context.dataDir;
  const state = new BallState(dataDir, logger);
  const mirror = new Mirror(dataDir, logger);
  // 待答的问卷卡（浮窗里那张可点卡）。**只写插件自己的数据目录**。
  const questionnaires = new QuestionnaireStore(dataDir, logger);
  // ⚠️ **「已提交 / 已撤」账本**（2026-11-27 · 老板拍板方案 A）：
  //   宿主那张 pending 永远销不掉账 ⇒ 提交后必须**本地记账**，
  //   否则重开 miniapp 时镜像腿会把同一张老卡又挂上来（实机：11-26 那两张）。
  //   ⇒ 镜像腿按 requestId 命中账本 ⇒ 跳过，不再进待答区。
  const withdrawn = new WithdrawnLedger(dataDir, logger);
  await state.load();
  await mirror.load();
  await questionnaires.load();
  await withdrawn.load();

  // ===== 浮窗自愈：运行时重启后，宿主保留的那个浮窗页面令牌过期 ⇒ 窗口里一片空白 =====
  //
  // ⚠️ 事实（2026-11-23 实测）：宿主**会保留**独立浮窗的原生窗口（位置不变），
  //   但窗口里那页手里的回环令牌属于旧运行 ⇒ /api/* 全 401；
  //   页面自己 reload 也换不到新令牌 ⇒ 用户看到的就是「浮窗没了」。
  //   真正能换新的只有宿主（它会对 runId 变了的 surface 原地重载页面）。
  // ⇒ 这里在启动后探几次：确实没有活页面时，请宿主把 surface 重载一次。
  const selfHealStartedAt = Date.now();
  /** 活页面判据：客户端心跳 2.5 秒一次上报 ⇒ 12 秒内没上报就是死了。 */
  const SELF_HEAL_LIVE_WINDOW_MS = 12000;
  let lastWindowReportAt = 0;
  // ⚠️⚠️ **2026-11-30 · 任务 133**：**「正在拖把手」标志**
  //   拖拽期间服务端不做遮挡枚举（那是一次 PowerShell spawn ⇒ 跟拖拽抢 CPU）。
  //   只放内存：不落盘（服务端重启后标志复位 ⇒ 最多多做一次只读枚举，无害）。
  const dragProbeState = { dragging: false, at: 0, instanceId: '' };
  let selfHealAttempts = 0;
  let selfHealLastAt = 0;
  const selfHealLog = [];

  /**
   * 「桌面浮窗在不在」的三态判据（把证据收在一处，别散落在各处）。
   *
   * ⚠️ **三态**：true（确凿在）/ false（确凿不在）/ null（**不知道**）。
   *   「拿不到证据」不等于「浮窗没了」⇒ 绝不因为缺句柄就判 false。
   *
   * @param {boolean} livePage 是否有活页面上报（12 秒内）
   * @param {number} win32Count Windows 枚举到的浮窗个数（非 Windows 恒为 0）
   * @returns {{visible: boolean|null, evidence: string, reason: string}}
   */
  function floatVisibility(livePage, win32Count) {
    const surfaces = Object.values(state.data.floatWindow?.surfaces || {});
    const remembered = surfaces.some((s) => s && s.mode === 'window');
    const ws = state.data.windowState || {};
    return decideFloatVisibility({
      hostLive: livePage === true,
      hostWindowMode: livePage === true ? String(ws.mode || '') : '',
      hostVisible: livePage === true
        ? (typeof ws.windowVisible === 'boolean' ? ws.windowVisible : true)
        : null,
      hostRememberedWindow: remembered,
      win32Supported: floatWindowEnumSupported(),
      win32Count: Number(win32Count) || 0,
    });
  }

  /**
   * 跑一次「要不要自愈」的判定，必要时请宿主重载 surface。
   *
   * @param {{force?: boolean}} [options]
   * @returns {Promise<{act: boolean, reason: string, outcome?: any}>}
   */
  async function runSelfHealProbe(options) {
    const opts = options && typeof options === 'object' ? options : {};
    // ⚠️⚠️ **最小化 ⇒ 绝不把浮窗叫回来**（2026-11-26）：
    //   用户明确说了「藏起来」，恢复入口只有托盘。
    //   自愈（请宿主重载 surface）在这里必须让路 ——
    //   否则「重启后不自己弹回来」这条承诺就是假的。
    if (state.data.minimized === true) {
      return {
        act: false,
        reason: 'minimized（已最小化 ⇒ 不许自己弹回来）',
        visibility: { visible: false, evidence: 'minimized', reason: 'minimized' },
      };
    }
    const fw = state.data.floatWindow || {};
    // ⚠️ **桌面枚举**（**补充**路径）：Windows 上这个服务端自己能数桌面上有几个
    //   「Bunny 悬浮球」窗口；非 Windows 没有这个能力（平台守卫 ⇒ 压根不 spawn）。
    let desktopWindows = [];
    try {
      desktopWindows = (await listWindows({ logger })) || [];
    } catch (e) {
      desktopWindows = [];
    }
    const livePage = lastWindowReportAt > 0
      && (Date.now() - lastWindowReportAt) < SELF_HEAL_LIVE_WINDOW_MS;
    // ⚠️ **三态判据**：① 活页面自报 window 形态（宿主 miniapp.window 句柄）
    //   ② Windows 枚举  ③ 都没有 ⇒ **未知**（null），绝不判成「浮窗没了」。
    const visibility = floatVisibility(livePage, desktopWindows.length);
    if (visibility.visible === true && fw.hadWindow !== true) {
      await state.setFloatWindowHadWindow(true);
    }
    const need = decideFloatReloadNeeded({
      desired: fw.desired === true,
      hadWindow: fw.hadWindow === true || visibility.visible === true,
      desktopWindow: visibility.visible === true,
      livePage,
      visibility: visibility.visible,
    });
    if (!need.need && opts.force !== true) {
      return { act: false, reason: need.reason, visibility };
    }
    // 节奏与次数上限仍由 decideSelfHeal 判（它管「别把宿主刷爆」）。
    const decision = decideSelfHeal({
      desired: true,
      hadWindow: true,
      livePage: false,
      attempts: selfHealAttempts,
      now: Date.now(),
      lastAt: selfHealLastAt,
      force: opts.force === true,
    });
    if (!decision.act) return { act: false, reason: decision.reason, visibility };
    selfHealAttempts += 1;
    selfHealLastAt = Date.now();
    const outcome = await requestHostSurfaceOpen(context.tool, { pluginId: String(context.pluginId || '') });
    const entry = {
      at: Date.now(),
      reason: decision.reason,
      // ⚠️ **这次判据的证据**（三态 + 来源）：排障时一眼看出「凭什么说浮窗在/不在」。
      visibility: visibility.visible,
      evidence: visibility.evidence,
      ok: outcome.ok === true,
      code: String(outcome.code || ''),
      tool: String(outcome.tool || ''),
      error: String(outcome.error || ''),
      diag: String(outcome.diag || ''),
    };
    selfHealLog.push(entry);
    if (selfHealLog.length > 20) selfHealLog.splice(0, selfHealLog.length - 20);
    // ⚠️ **落盘**：自愈有没有生效、失败在哪一步，要查得到（宿主日志不一定收得到）。
    try { await state.setFloatWindowSelfHeal(entry); } catch (e) { /* 落盘失败不影响自愈 */ }
    logger.info('bunny_ball.self_heal', entry);
    return { act: true, reason: decision.reason, outcome: entry };
  }

  /**
   * 桌面浮窗的现状（给 MCP 工具 / 本地指令用）。
   *
   * ⚠️ **插件自己请不动宿主**（宿主内置 miniapp 工具对插件不可达，见 self-heal.mjs），
   *   所以这里除了「现状」，还要给出**宿主要执行的那一步**（hostAction）——
   *   谁手上有宿主内置工具（Agent），谁一次调用就能把浮窗救活。
   *
   * @returns {Promise<Record<string, unknown>>}
   */
  async function floatStatus() {
    const fw = state.data.floatWindow || {};
    let desktopWindows = [];
    try {
      desktopWindows = await listWindows({ logger });
    } catch {
      desktopWindows = [];
    }
    const livePage = lastWindowReportAt > 0
      && (Date.now() - lastWindowReportAt) < SELF_HEAL_LIVE_WINDOW_MS;
    const visibility = floatVisibility(livePage, desktopWindows.length);
    const decision = decideFloatReloadNeeded({
      desired: fw.desired === true,
      hadWindow: fw.hadWindow === true,
      desktopWindow: visibility.visible === true,
      livePage,
      visibility: visibility.visible,
    });
    return {
      desired: fw.desired === true,
      hadWindow: fw.hadWindow === true,
      // ⚠️ **三态**：true / false / null（null = 不知道，不等于没了）
      desktopWindow: visibility.visible,
      visibility: visibility.visible,
      evidence: visibility.evidence,
      desktopWindows: desktopWindows.map((w) => ({
        handle: Number(w.handle) || 0,
        title: String(w.title || ''),
        rect: { x: Number(w.x) || 0, y: Number(w.y) || 0, w: Number(w.w) || 0, h: Number(w.h) || 0 },
      })),
      livePage,
      lastWindowReportAt,
      needsHostReload: decision.need,
      reason: decision.reason,
      hostAction: buildHostReloadAction(String(context.pluginId || 'bunny-ball')),
      selfHeal: selfHealLog.slice(-5),
    };
  }

  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));

  // =========================================================
  // 本机真实清单（技能 / 插件 / 资料空间 / 宿主全局权限）
  // =========================================================
  //
  // ⚠️ **这些清单都是这台机器上此刻真实存在的东西**，不是页面写死的文案：
  //   技能扫宿主技能目录、插件扫宿主插件目录 + MCP 运行时清单、
  //   资料空间扫本机任务空间目录、宿主全局权限读 config.yaml。

  /** @type {{at: number, value: any}} */
  let inventoryCache = { at: 0, value: null };
  /** @type {{at: number, value: {permissionMode: string, source: string, raw: string}}} */
  let globalCache = { at: 0, value: { permissionMode: '', source: '', raw: '' } };
  /** @type {string} */
  let agentNameCache = '';

  /** 宿主数据目录（.minimax）。 */
  async function getHomeDir() {
    return resolveHostHome({ dataDir, pluginRoot: context.pluginRoot });
  }

  /**
   * **严格版**宿主数据目录（只认从 dataDir 往上找到的那个，找不到就是空串）。
   *
   * ⚠️ **只有「判存不存在」的地方用它**（2026-11-27 · F2）：
   *   getHomeDir() 在 dataDir 找不到标志时会回落 ~/.minimax ⇒ 判「这条会话在不在
   *   本机」时会拿着**真机器**的库去回答一个**临时目录**的会话 id
   *   ⇒ 假的会话被判成「失效」⇒ 用户钉的会话被误清。
   */
  async function getStrictHomeDir() {
    return resolveHostHomeStrict({ dataDir });
  }

  /** Bunny 这条会话用的 agent（宿主 agent 清单里的 primary）。 */
  async function getAgentName() {
    if (agentNameCache) return agentNameCache;
    try {
      if (context.agent && typeof context.agent.agents === 'function') {
        const listed = await context.agent.agents();
        const agents = Array.isArray(listed?.agents) ? listed.agents : [];
        const primary = agents.find((a) => a && a.primary);
        if (primary && primary.name) agentNameCache = String(primary.name);
        else if (agents.length && agents[0].name) agentNameCache = String(agents[0].name);
      }
    } catch {
      /* 读不到就用空值 */
    }
    return agentNameCache;
  }

  /** 宿主全局权限模式（跟随全局那一档要看它）。 */
  async function getGlobalPermission() {
    const now = Date.now();
    if (now - globalCache.at < 2000) return globalCache.value;
    const home = await getHomeDir();
    const value = await readGlobalPermission({ homeDir: home });
    globalCache = { at: now, value };
    return value;
  }

  /** 汇总清单（5 秒缓存，够用又不至于每次点菜单都扫盘）。 */
  async function getInventory() {
    const now = Date.now();
    if (inventoryCache.value && now - inventoryCache.at < 5000) return inventoryCache.value;
    const home = await getHomeDir();
    const agentName = await getAgentName();
    const value = await collectInventory({
      homeDir: home,
      agentName,
      primaryAgent: agentName,
      dataDir,
      pluginId: String(context.pluginId || ''),
      targetSessionId: String(effectiveTarget.sessionId || state.data.targetSessionId || ''),
      env: process.env,
    });
    inventoryCache = { at: now, value };
    return value;
  }

  /**
   * **当前真正生效的目标会话**（自动发现的结果也缓在这儿）。
   *
   * ⚠️ 为什么要有这一层（2026-11-26 多用户适配）：
   *   目标会话不再写死，可能来自「用户固定 / 镜像学到 / 自动发现」三处。
   *   入向同步、Hook 过滤、界面显示**都得跟同一个目标**走 ——
   *   只认 state.targetSessionId 的话，新装用户（没固定过）就永远收不到消息。
   *
   * @type {{sessionId: string, source: string, agentName: string, title: string, reason: string}}
   */
  let effectiveTarget = {
    sessionId: '',
    source: 'none',
    agentName: '',
    title: '',
    reason: '',
  };
  /** 上次解析的时刻（避免每次快照都去读库 / 问宿主）。 */
  let targetResolvedAt = 0;

  /**
   * 解析「当前真正生效的目标会话」。
   *
   * @param {{force?: boolean}} [options]
   * @returns {Promise<{sessionId: string, source: string, agentName: string, title: string, reason: string}>}
   */
  async function resolveEffectiveTarget(options = {}) {
    const now = Date.now();
    // ⚠️ **1.5 秒缓存**：快照会被高频调用，而解析要读宿主库 + 问宿主会话列表。
    if (!options.force && now - targetResolvedAt < 1500) return effectiveTarget;
    try {
      const home = await getHomeDir();
      const target = await resolveTargetSession({
        context,
        state,
        mirror,
        hostHome: home,
        dataDir,
      });
      effectiveTarget = target;
      targetResolvedAt = Date.now();
      // 记下「目标是怎么来的」——界面要显示「已连上（自动发现）」这类话。
      // ⚠️ **agentName 只在拿到真值时覆盖**（2026-11-27 补）：
      //   原来 agent.session() 读失败时会用空串把存档里的名字抹掉 ⇒
      //   标题栏从「本会话同步中 · bunny」退化成「本会话同步中」，
      //   用户会以为「没连上自己的 Bunny」。
      if (
        state.data.targetSource !== target.source
        || (target.agentName && state.data.targetAgentName !== target.agentName)
      ) {
        state.data.targetSource = target.source;
        if (target.agentName) state.data.targetAgentName = target.agentName;
        await state.persist();
      }
      return target;
    } catch (error) {
      logger.warn?.('bunny_ball.target.resolve_failed', { reason: describeError(error) });
      targetResolvedAt = Date.now();
      return effectiveTarget;
    }
  }

  /**
   * **失效目标**清理（2026-11-27 · F2）。
   *
   * ⚠️ **升级场景的真凶**：老版本把一条会话 id **写死在包里** ⇒ 换机器 / 换账号后，
   *   存档（state.json）里躺着的那条 id **属于别人**。
   *   留着它 ⇒ 插件「连上」了一个**这台机器上根本没有**的会话（假成功），
   *   而且它显示成「用户手动固定」⇒ 看着像是用户自己配的，不该被系统动。
   *   ⇒ 升级之后必须**自己判一次**：这条 id 在**本机**宿主库里查不到
   *     ⇒ 判为「失效目标」⇒ 清掉 + 重走自动发现。
   *
   * ⚠️ **判不出来就不动**（known=false）：宿主库读不到 / 表不存在时，
   *   宁可留着用户钉的会话，也不要误删。
   *
   * @returns {Promise<{pruned: boolean, sessionId: string, reason: string}>}
   */
  async function pruneStaleTarget() {
    const pinned = String(state.data.targetSessionId || '').trim();
    if (!pinned) return { pruned: false, sessionId: '', reason: '' };
    // ⚠️ **必须用严格版宿主目录**（2026-11-27 · F2）：
    //   用 getHomeDir() 会在 dataDir 找不到标志时回落 ~/.minimax
    //   ⇒ 拿**真机器**的库去判一条临时目录里的会话 ⇒ 误清用户钉的会话。
    const home = await getStrictHomeDir();
    if (!home) return { pruned: false, sessionId: pinned, reason: '找不到属于这个数据目录的宿主目录（判不了，不动）' };
    const probe = await sessionOnThisMachine(home, pinned);
    if (!probe.known) return { pruned: false, sessionId: pinned, reason: probe.reason };
    if (probe.exists) return { pruned: false, sessionId: pinned, reason: '' };
    logger.warn?.('bunny_ball.target.stale_cleared', { sessionId: pinned, reason: probe.reason });
    // ⚠️ **清掉**（连同「用户手动固定」这个标记）⇒ 后面重走自动发现。
    await state.setTargetSession('');
    await state.markTargetStale?.(pinned, probe.reason);
    await resolveEffectiveTarget({ force: true });
    broadcast('state', await snapshot());
    return { pruned: true, sessionId: pinned, reason: probe.reason };
  }

  /**
   * **定期重跑「自动发现」**（2026-11-27 · C）。
   *
   * ⚠️ **为什么必须有**：
   *   浮窗的 /api/state **只在启动时拉一次**（之后靠 SSE 推送）⇒
   *   用户在 MCode 里**先**打开 Bunny、**后**用浮窗的话，浮窗永远接不上
   *   （用户看到的还是「未连接」）⇒ 「装完就能用」这件事不成立。
   *   ⇒ 服务端自己定期重跑一次；命中就**落盘 + 广播** ⇒ 浮窗自动接上。
   *
   * ⚠️ **节流**：默认 12 秒一次；**没变化就不说话**（否则日志会被打爆）。
   *   只在「目标变了」的时候记一条日志。
   */
  async function rediscoverTargetOnTick() {
    try {
      // ⚠️ 失效目标先清（F2）：用户换机器后存档里那条 id 本机根本不存在。
      await pruneStaleTarget();
      // ⚠️⚠️ **已经有目标了就一个字都不改**（2026-11-27 · C）：
      //   定期重跑只解决「**目标为空**」这件事（用户刚在 MCode 里打开 Bunny）。
      //   用户自己钉的那条、或镜像学到的那条 ⇒ **不许**被自动发现顶掉。
      if (String(state.data.targetSessionId || '').trim()) return;
      if (String(effectiveTarget.sessionId || '')) return;
      const before = String(effectiveTarget.sessionId || '');
      const target = await resolveEffectiveTarget({ force: true });
      const after = String(target.sessionId || '');
      if (after === before) return;   // 没变化 ⇒ 不说话（节流）
      if (after) {
        // ⚠️ **命中就落盘**：下一次投递直接用对的那条（不用每次都重查宿主库）。
        await state.setAutoTargetSession(after, target.source, target.visibility || '');
        logger.info?.('bunny_ball.target.rediscovered', { sessionId: after, source: target.source });
      }
      broadcast('state', await snapshot());
    } catch (error) {
      logger.warn?.('bunny_ball.target.rediscover_failed', { reason: describeError(error) });
    }
  }

  /**
   * 可供选择的候选目标会话（设置面板「目标」那一节要列出来）。
   *
   * ⚠️ **只列真实的**：当前生效的那条 + 宿主会话列表里 agent 名对得上的那些。
   *   猜出来的 id 一律不列（钉错了比不钉更糟）。
   *
   * @param {{sessionId?: string, source?: string, agentName?: string, title?: string}} current
   * @returns {Promise<Array<{sessionId: string, title: string, agentName: string, source: string, current: boolean}>>}
   */
  async function listTargetCandidates(current) {
    const out = [];
    const seen = new Set();
    const push = (id, title, agentName, source, extra) => {
      const key = String(id || '');
      if (!key || seen.has(key)) return;
      seen.add(key);
      out.push({
        sessionId: key,
        title: String(title || ''),
        agentName: String(agentName || ''),
        source: String(source || ''),
        current: key === String(current?.sessionId || ''),
        // ⚠️ **「这是你正在用的主对话」**（2026-11-27 · B）：
        //   用户自己的 Bunny 主会话是 hidden 的 ⇒ 宿主不列举它 ⇒
        //   候选器必须单独把它捞出来，并标清楚它是什么。
        main: !!(extra && extra.main),
        hidden: !!(extra && extra.hidden),
        note: String((extra && extra.note) || ''),
      });
    };
    // ⚠️⚠️ **host-db 那条腿也要进候选**（2026-11-27 · B）：
    //   宿主**不列举 hidden 会话** ⇒ agent.sessions() 里永远看不到用户自己的
    //   Bunny 主会话 ⇒ **新装机器的候选是空的** ⇒ 用户只能手填 id
    //   （这就是「拿到之后还得手动修一遍」的最后一环）。
    //   ⇒ 把宿主库反查到的那条（hidden 的主会话）也列出来，
    //     并标注成「你正在用的主对话」⇒ **点一下即可固定**，不用手填 id。
    // ⚠️ **必须先查这条**：「当前目标」很可能就是它 ⇒ 先查出来，
    //   推当前目标时才能带上「这是你正在用的主对话」这个标注。
    let mainSession = { sessionId: '', title: '', visibility: '' };
    try {
      const home = await getHomeDir();
      mainSession = await readAgentMainSession(home, targetAgentName());
    } catch {
      /* 读不到就当没有（下面照旧列别的） */
    }
    const mainId = String(mainSession.sessionId || '');
    const mainExtra = mainId
      ? {
        main: true,
        hidden: String(mainSession.visibility || '').toLowerCase() === 'hidden',
        note: '你正在用的主对话',
      }
      : {};
    push(
      current?.sessionId,
      current?.title,
      current?.agentName,
      current?.source,
      String(current?.sessionId || '') === mainId ? mainExtra : null
    );
    const pinned = String(state.data.targetSessionId || '').trim();
    if (pinned) push(pinned, '（已固定的那条）', targetAgentName(), 'pinned');
    if (mainId) push(mainId, mainSession.title || '你正在用的主对话', targetAgentName(), 'host-db', mainExtra);
    try {
      const listed = await context.agent?.sessions?.();
      const list = Array.isArray(listed?.sessions) ? listed.sessions : [];
      const want = targetAgentName();
      for (const item of list) {
        if (String(item?.agent ?? '') !== want) continue;
        push(String(item?.sessionId ?? ''), String(item?.title ?? ''), want, 'sessions');
        if (out.length >= 10) break;
      }
    } catch {
      /* 读不到就只列上面那两条 */
    }
    return out;
  }

  /**
   * 权限闸门：**每一次往目标会话投递都要先过这里**。
   *
   * ⭐ 四档判定在 permissions.mjs（纯函数）；这里只负责
   *   「要问 ⇒ 记一条待确认 ⇒ 告诉调用方」。
   *
   * @param {{text: string, attachmentIds?: string[], references?: any[], source?: string}} params
   * @returns {Promise<{allow: boolean, decision: any, pendingId: string}>}
   */
  async function gateDelivery({ text, attachmentIds, references, source }) {
    const mode = String(state.data.settings?.permissionMode || 'follow');
    // ⚠️ **每次都现读**：宿主改了全局权限模式，小球要立刻跟上（不能拿缓存）。
    const global = await readGlobalPermission({ homeDir: await getHomeDir() });
    const decision = decideDelivery({
      mode,
      globalPermissionMode: global.permissionMode,
      text,
    });
    if (decision.decision !== 'ask') {
      return { allow: true, decision, pendingId: '' };
    }
    const pendingId = 'pd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    await state.addPending({
      id: pendingId,
      text: String(text || ''),
      attachmentIds: Array.isArray(attachmentIds) ? attachmentIds : [],
      // ⚠️ 引用（chip 背后的真身）也要留档：界面只显示「参考」，真身不能丢
      references: Array.isArray(references) ? references : [],
      reason: decision.reason,
      rule: decision.rule,
      source: String(source || ''),
    });
    broadcast('pending', {
      id: pendingId,
      text: String(text || ''),
      reason: decision.reason,
      rule: decision.rule,
      source: String(source || ''),
      at: Date.now(),
    });
    return { allow: false, decision, pendingId };
  }

  /** 被拒的投递也要留痕（不然用户以为消息发出去了）。 */
  async function noteRejected(item) {
    const record = {
      ok: false,
      mode: 'rejected',
      sessionId: '',
      turnId: '',
      error: '用户拒绝了这次投递',
      reason: item?.reason || '',
      at: Date.now(),
    };
    await state.setLastDelivery(record);
    broadcast('delivery', record);
    return record;
  }

  /** @type {Set<import('node:http').ServerResponse>} */
  const sseClients = new Set();

  /** @type {Map<string, string>} 目标会话 → 最近一次从小球发过去的话（回收时用来定位回复） */
  const lastSentText = new Map();

  // ⚠️⚠️ **重投去重账本**（2026-11-28 · izzy 现场 bug 修）：
  //   「连点两下重试」⇒ 同一句话被投两遍 ⇒ 用户那边收到两条。
  //   ⇒ 按 requestId（没有就按内容哈希）记住最近一次重投的结果，窗口内不再重复投。
  const retryLedger = new Map();
  const RETRY_DEDUPE_MS = 20000;

  /**
   * 内容哈希（没有 requestId 时的去重键）。
   * @param {string} text
   * @returns {string}
   */
  function retryContentKey(text) {
    const s = String(text || '');
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < s.length; i += 1) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
      h2 = Math.imul(h2 + c, 2246822519) >>> 0;
    }
    return 'text:' + h1.toString(16) + h2.toString(16) + ':' + s.length;
  }

  /**
   * 目标会话 → 还没收回回复的那一次投递。
   *
   * ⚠️ **只有「小球发出去、还没收到回复」的那一轮才该触发回收**：
   *   目标会话里用户自己开的回合也会触发 Stop 事件，
   *   那些回合跟小球没关系 —— 不 gating 的话，小球会冒出来一堆不相干的回复。
   */
  const pendingReclaims = new Map();

  /**
   * turn id → 这一轮开始的时刻（UserPromptSubmit 的 at）。
   *
   * ⚠️ **为什么需要**：transcript 里**没有 turn id**，整份文件是整个会话的历史。
   *   要把「这一轮的回复」从历史里切出来，只能靠时间窗。
   */
  const turnStarts = new Map();

  /**
   * 这个会话是不是插件自己开的（中继/回收/回退用的 Bunny 会话）？
   *
   * ⚠️ 它们的事件**一律不进时间线** —— 中继 Agent 的回执不是用户的对话。
   *
   * @param {string} sessionId
   * @returns {boolean}
   */
  function isPluginSession(sessionId) {
    const id = String(sessionId ?? '').trim();
    if (!id) return false;
    return (
      id === String(state.data.relaySessionId ?? '').trim() ||
      id === String(state.data.reclaimSessionId ?? '').trim() ||
      id === String(state.data.bunnySessionId ?? '').trim()
    );
  }

  /**
   * 推一帧 SSE。
   * @param {string} event
   * @param {unknown} payload
   */
  function broadcast(event, payload) {
    if (!sseClients.size) return;
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  /**
   * 当前状态快照。
   * @returns {Promise<Record<string, unknown>>}
   */
  async function snapshot() {
    const target = await resolveEffectiveTarget();
    const last = state.data.lastDelivery || {};
    // ⚠️⚠️ **宿主主会话忙不忙**（2026-11-27 · 二轮返工）：
    //   浮窗那三个点、输入框那一侧的短词、标题栏那个状态词**全部**从这一个字段推导
    //   ⇒ 三处不会各说各话。
    //   判据：local_runtime_sessions.status === 'started'（这一轮 turn 在飞），
    //   分档看本轮最后一个工具调用（详见 task-phase.mjs 的 hostBusyOf）。
    const hostBusy = await readHostBusyState(target.sessionId);
    // ⚠️ 光圈的 working 跟着宿主状态走（只管自己点亮的那一档）。
    await syncHostMood(hostBusy);
    // ⚠️⚠️ **忙碌态变了要推给页面**（2026-11-27 · 二轮返工）：
    //   入向探针那一拍（1.5 秒）**只在读到东西时**才推状态 ⇒ 宿主那边
    //   「开始忙了 / 忙完了」这一下，浮窗会晚半拍甚至不更新。
    //   ⇒ 由 refreshHostBusy() 借探针那一拍盯着（变了才推，没变不打扰）。
    return {
      state: state.snapshot(),
      target,
      hostBusy,
      // ⭐ **投递方式要透出到界面**（2026-11-26）：
      //   'not-connected'       —— 没连上（**不能**再显示「本会话同步中」）
      //   'bunny-agent-session' —— 另开了一条会话，**不是**用户的主对话
      //   'continue-host-session' / 'peer-relay' —— 落在用户自己那条会话上
      delivery: {
        mode: String(last.mode || ''),
        connected: !!target.sessionId,
        source: String(target.source || 'none'),
        // ⚠️ **「已送达、还在等回复」要透出到界面**（2026-11-27）：
        //   投递被接受和「拿到回复」是两件事；界面得能说清现在处于哪一步。
        accepted: last.accepted === true || last.ok === true,
        awaitingReply: last.awaitingReply === true,
        // ⚠️ **reason 要说「上次投递为什么那样」**（2026-11-26）：
        //   target.reason 是**当前**解析出来的目标的原因（通常为空）；
        //   用户真正要看的是**上次那条投递**的原因
        //   （兜底「原目标会话投不进去，已回退到自动发现的会话」只存在 last.target.reason 里）。
        reason: String(last.reason || last.target?.reason || target.reason || ''),
        agentName: String(target.agentName || ''),
        sessionId: String(target.sessionId || ''),
        // ⭐ **降级标记**（2026-11-26）：另开了一条会话（bunny-agent-session）
        //   ⇒ 这一条**不是**用户的主对话。界面必须能把它显示出来，
        //   否则用户以为连上了自己的 Bunny，其实在跟一条空会话说话。
        degraded: !!(last.degraded || last.target?.degraded),
        degradedReason: String(last.degradedReason || last.target?.degradedReason || ''),
        // 兜底命中过（原来那条 id 投不进去，改投自动发现的那条）。
        fallback: !!(last.target?.fallback),
        // ⚠️ **插件自己那条 Bunny 会话**（2026-11-27 · A）：
        //   用户点过「连不上，点一下继续」⇒ 服务端自建了一条 ⇒
        //   界面必须说清「现在走的是那条另开的会话，**不是**你的主对话」。
        ownSessionId: String(state.data.bunnySessionId || ''),
        ownSession: !!(state.data.bunnySessionId && !target.sessionId),
      },
      mirror: mirror.list(),
      // 压缩痕迹（折叠掉多少条旧消息）
      compacted: { ...mirror.compacted },
      agentReady: !!(context.agent && typeof context.agent.run === 'function'),
      inbound: inboundHealth(),
      // 最近附件（齿轮面板要显示「刚才发了什么文件」）
      attachments: await listAttachments(dataDir, 12),
    };
  }

  /**
   * 宿主主会话的忙碌态 —— **浮窗三点 / 状态词的唯一数据源**（2026-11-27 · 二轮返工）。
   *
   * ⚠️⚠️ **为什么不再用「数 transcript 字节增量里 "tool_use" 出现几次」**（原来的做法）：
   *   那条腿**没有工具名、没有完成信号、没有过期判定** ⇒ 主会话早就跑完了，
   *   光圈还会永久卡在「working」。
   *   宿主那边的判据是**会话状态列**（local_runtime_sessions.status === 'started'
   *   ⇔ 这一轮 turn 在飞），运行库只读就能拿到 ⇒ 改用它。
   *
   * ⚠️ **降级链**（宁可不亮，不亮错）：
   *   运行库读得到 ⇒ 用它（哪怕结论是「不忙」）
   *   运行库读不到   ⇒ 退到 mood（thinking / working 算在忙）
   *   两边都没有       ⇒ 不亮（busy=false, source='none'）
   *
   * @param {string} sessionId 目标会话 id
   * @returns {Promise<{busy: boolean, phase: string, taskTitle: string, source: string}>}
   */
  async function readHostBusyState(sessionId) {
    const id = String(sessionId || '').trim();
    const now = Date.now();
    if (
      id &&
      hostBusyCache.value &&
      hostBusyCache.sessionId === id &&
      now - hostBusyCache.at < HOST_BUSY_TTL_MS
    ) {
      return hostBusyCache.value;
    }
    /** @type {{busy: boolean, phase: string, taskTitle: string, source: string}} */
    let value = { busy: false, phase: 'none', taskTitle: '', source: 'none' };
    if (id) {
      try {
        const hb = await readHostBusy(id, { hostHome: await getHomeDir() });
        if (hb) {
          value = {
            busy: hb.busy === true,
            phase: String(hb.phase || 'none'),
            taskTitle: String(hb.taskTitle || ''),
            source: 'runtime-db',
          };
        }
      } catch {
        /* 读不到就按降级链退到 mood */
      }
    }
    if (value.source === 'none') {
      const mood = String((state.data.mood || {}).key || '');
      if (mood === 'thinking') value = { busy: true, phase: 'thinking', taskTitle: '', source: 'mood' };
      else if (mood === 'working') value = { busy: true, phase: 'working', taskTitle: '', source: 'mood' };
    }
    // ⚠️ 只缓存「真读到运行库」的那一次结果（mood 兜底很便宜，改一次就得快一次）。
    hostBusyCache = value.source === 'runtime-db'
      ? { at: now, sessionId: id, value }
      : { at: 0, sessionId: '', value: null };
    return value;
  }

  /**
   * 刷新宿主忙碌态 —— **变了才广播**（没变不打扰页面）。
   *
   * ⚠️⚠️ **借的是入向探针那一拍**（既有节拍，**不新增轮询、不新增定时器**）：
   *   入向探针本来每 1.5 秒跑一次 ⇒ 顺便看一眼「主会话忙不忙」。
   *   判据变了 ⇒ 推一帧状态给页面（浮窗那三个点、标题栏那个词立刻跟上）。
   *
   * @returns {Promise<boolean>} 有没有推出去
   */
  async function refreshHostBusy() {
    try {
      const target = await resolveEffectiveTarget();
      const hostBusy = await readHostBusyState(target.sessionId);
      const key = String(hostBusy.busy) + '|' + String(hostBusy.phase) + '|' + String(hostBusy.taskTitle);
      if (key === lastBroadcastHostBusy) return false;
      lastBroadcastHostBusy = key;
      await syncHostMood(hostBusy);
      broadcast('state', await snapshot());
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 「工作态」同步 —— 用宿主会话状态判定（**判不了就不亮**）。
   *
   * ⚠️ **只管自己点亮的那一档**：source='hostbusy' 的 working 由宿主状态说了算
   *   （会话不忙了就撤掉）⇒ 不会把「早就跑完了」一直亮着。
   * ⚠️ idle / thinking / celebrate 的既有语义与 celebrate 自动回落**一个字不动**。
   *
   * @param {{busy?: boolean, phase?: string}} hostBusy
   */
  async function syncHostMood(hostBusy) {
    if (syncingHostMood) return;
    syncingHostMood = true;
    try {
      const cur = String((state.data.mood || {}).key || '');
      const curSource = String((state.data.mood || {}).source || '');
      const busy = !!(hostBusy && hostBusy.busy);
      const phase = String((hostBusy && hostBusy.phase) || '');
      if (!busy) {
        if (cur === 'working' && curSource === 'hostbusy') await applyMood('idle', 'hostbusy');
        return;
      }
      // ⚠️ thinking 那一档归 UserPromptSubmit 管（hook 事件更准）⇒ 这里只管 working。
      if (phase !== 'working' && phase !== 'assigning') return;
      if (cur === 'working' || cur === 'celebrate') return;
      await applyMood('working', 'hostbusy');
    } finally {
      syncingHostMood = false;
    }
  }

  /**
   * 宿主忙碌态的短缓存（毫秒）。
   *
   * ⚠️ **为什么缓存**：状态快照被广播得很勤（入向探针每 1.5 秒一次），
   *   每次都去读 4.8 GB 的运行库太浪费 ⇒ 短缓存一下，够新也够省。
   */
  const HOST_BUSY_TTL_MS = 600;
  /** @type {{at: number, sessionId: string, value: {busy: boolean, phase: string, taskTitle: string, source: string} | null}} */
  let hostBusyCache = { at: 0, sessionId: '', value: null };
  /** 递归闸：syncHostMood → applyMood → broadcast → snapshot → syncHostMood */
  let syncingHostMood = false;
  /** 上一次推给页面的忙碌态（变了才再推一帧） */
  let lastBroadcastHostBusy = '';

  /**
   * 切状态轨道并广播给页面。
   *
   * ⚠️ celebrate 播完自动回 idle —— 不靠页面计时，页面被关掉也照样回得来。
   *
   * @param {string} key
   * @param {string} [source]
   */
  async function applyMood(key, source = 'event') {
    const current = state.data.mood || {};
    if (current.key === key && source === 'event') return current;
    const mood = await state.setMood(key, source);
    logger.info?.('bunny_ball.mood', { key: mood.key, source: mood.source });
    broadcast('state', await snapshot());
    if (mood.key === 'celebrate') {
      const timer = setTimeout(() => {
        if ((state.data.mood || {}).key === 'celebrate') {
          void applyMood('idle', 'auto');
        }
      }, CELEBRATE_MS);
      if (typeof timer.unref === 'function') timer.unref();
    }
    return mood;
  }

  /**
   * 记一次「主会话来了新回复」—— 小球正收着时未读 +1。
   * @param {string} reason
   */
  async function noteReplyArrived(reason) {
    const ws = state.data.windowState || {};
    if (ws.expanded) return 0;
    const count = await state.bumpUnread();
    logger.info?.('bunny_ball.unread', { count, reason });
    return count;
  }

  // ===== 入向兜底探针（不靠 Hook） =====
  // ⚠️ **为什么要有这条腿**：宿主给目标会话派发 Hook 事件**会停**
  //   （实测 某次实测 之后，那个会话再没收到过任何事件；
  //    同一台机器上别的会话还在正常收）。
  //   服务端一直健康、事件文件也一直在被消费 —— 断的是宿主那一侧的派发。
  //   插件改不了宿主，但可以不依赖它：目标会话的 transcript 照写不误，
  //   探针自己盯一遍，把漏掉的内容按「内容 + 真实时刻」补回小球。
  /** @type {InboundProbe | null} */
  let probe = null;

  /**
   * 探针游标的起点。
   *
   * ⚠️ **绝不整段重放**：优先用存档里的游标；没有就从**镜像里最新那条的时刻**起 ——
   *   从小球停下的地方接着走，而不是把整个会话历史倒一遍。
   *
   * @returns {number}
   */
  function seedCursor() {
    const saved = Number(state.data.inbound?.lastAt ?? 0);
    if (saved > 0) return saved;
    const rows = mirror.list();
    // ⚠️ 优先用**从主会话镜像进来**的那些（它们的 at 是真实时刻）；
    //   小球自己发出去的那条用的是「跑脚本的这一秒」，拿它当游标会把
    //   主会话里更早、还没补齐的内容整个跳过。
    const fromSession = rows
      .filter((item) => item.fromSession)
      .reduce((max, item) => Math.max(max, Number(item.at ?? 0)), 0);
    if (fromSession > 0) return fromSession;
    const newest = rows.reduce((max, item) => Math.max(max, Number(item.at ?? 0)), 0);
    return newest > 0 ? newest : 0;
  }

  /**
   * 入向同步的健康报告（人和排障都看这个）。
   *
   * ⚠️ **hookStale 只是提示，不是故障**：Hook 静默时探针还在补，
   *   小球照样能收到主会话的新消息。
   *
   * @returns {Record<string, unknown>}
   */
  function inboundHealth() {
    const inbound = state.data.inbound || {};
    const lastEventAt = Number(inbound.lastEventAt || 0);
    const now = Date.now();
    const hookStale = !lastEventAt || now - lastEventAt > 5 * 60 * 1000;
    return {
      status: String(inbound.status || 'boot'),
      transcriptPath: String(inbound.transcriptPath || ''),
      lastEventAt,
      lastProbeAt: Number(inbound.lastProbeAt || 0),
      lastItemAt: Number(inbound.lastItemAt || 0),
      lastAt: Number(inbound.lastAt || 0),
      backfilled: Number(inbound.backfilled || 0),
      hookStale,
      probeAlive: !!probe?.running,
      error: String(inbound.error || ''),
    };
  }

  probe = new InboundProbe({
    // ⚠️⚠️ **入向同步必须跟「有效目标」走**（2026-11-26 多用户适配）：
    //   旧写法只认 state.targetSessionId —— 新装用户从没固定过目标，
    //   那个值是空的 ⇒ 探针盯着空会话 ⇒ 永远收不到消息。
    //   现在盯的是「固定的 / 学到的 / 自动发现的」**那个**。
    getSessionId: () => String(effectiveTarget.sessionId || state.data.targetSessionId || ''),
    getPath: async () => {
      const target = String(effectiveTarget.sessionId || state.data.targetSessionId || '');
      const saved = String(state.data.inbound?.transcriptPath ?? '').trim();
      // 存档里的路径是**跟着某个会话**学的 —— 目标换了就不能接着用。
      if (saved && String(state.data.inbound?.sessionId ?? '') === target) return saved;
      const derived = await findTranscriptPath(target);
      if (derived && derived !== saved) {
        await state.setInbound({ transcriptPath: derived, sessionId: target });
      }
      return derived;
    },
    mirror,
    logger,
    // 轮询间隔可以走环境变量调快（自检要压到百来毫秒）。
    pollMs: Number(process.env.BUNNY_BALL_INBOUND_POLL_MS) > 0
      ? Number(process.env.BUNNY_BALL_INBOUND_POLL_MS)
      : 1500,
    cursor: seedCursor(),
    onItems: async (added) => {
      for (const { message } of added) broadcast('mirror', { message });
      if (added.length) {
        const replies = added.filter((row) => row.item.role === 'bunny');
        const lastItemAt = added.reduce((max, row) => Math.max(max, Number(row.item.at || 0)), 0);
        await state.setInbound({
          lastAt: probe.cursor,
          lastItemAt,
          backfilled: Number(state.data.inbound?.backfilled ?? 0) + added.length,
          status: 'ok',
          error: '',
        });
        // Hook 断了也要让小球有反应：用户说话 ⇒ 思考中；Bunny 回话 ⇒ 这一轮结束。
        if (added.some((row) => row.item.role === 'user')) await applyMood('thinking', 'probe');
        if (replies.length) {
          await applyMood('idle', 'probe');
          // ⚠️ 主会话来了新回复 ⇒ 「还在等回复」这个状态要撤掉（输入框那边的状态位要复原）。
          await noteReplyLanded('');
          // 主会话来了新回复 ⇒ 小球收着就记一次未读。
          await noteReplyArrived('inbound-probe');
        }
      }
      broadcast('state', await snapshot());
    },
    onTick: async (info) => {
      const current = state.data.inbound || {};
      const lastProbeAt = Date.now();
      const changed =
        String(info.status || '') !== String(current.status || '') ||
        Number(current.lastAt || 0) !== Number(probe.cursor || 0);
      if (changed) {
        await state.setInbound({
          lastAt: probe.cursor,
          lastProbeAt,
          status: String(info.status || 'idle'),
          error: '',
        });
      } else {
        // 只在内存里刷时间戳，别每 1.5 秒落一次盘。
        state.data.inbound.lastProbeAt = lastProbeAt;
      }
      // ⚠️⚠️ **借这一拍刷新宿主忙碌态**（2026-11-27 · 二轮返工）：
      //   探针只读到东西时才推状态 ⇒ 宿主「开始忙/忙完」这一下浮窗会晚半拍。
      //   ⇒ 这里补一眼，**变了才广播**（既有节拍，不新增轮询）。
      await refreshHostBusy();
    },
  });
  probe.start();

  // ⚠️⚠️ **启动时先判一次「失效目标」**（2026-11-27 · F2）：
  //   升级后存档里可能躺着一条**属于别人机器**的会话 id（老版本写死的那条）。
  //   ⇒ 本机宿主库里查不到 ⇒ 判为失效 ⇒ 清掉 + 重走自动发现。
  //   ⇒ 判不出来（宿主库读不到）就**不动**（宁可留着也不误删用户钉的会话）。
  void pruneStaleTarget();

  // ===== 宿主待答问卷的镜像腿（主对话那张 ask_user 卡 → 浮窗里的一张可点卡）=====
  //
  // ⚠️ **为什么是轮询**：宿主建问卷时只扇出全局事件 + IM 渠道，
  //   Mini App 侧**搜不到全局事件订阅接口** ⇒ 宿主那张卡不会自己到浮窗来。
  //   ⇒ 只能自己定期读宿主那条 pending 记录（只读）。
  // ⚠️ **间隔 2.5 秒**：够快（用户在浮窗里几乎立刻看到卡），
  //   又不至于把宿主那个 GB 级库读得太勤。
  if (hostPendingPollMs > 0) {
    const hostPendingTimer = setInterval(() => {
      // ⚠️ **过期卡先撤**（2026-11-26）：运行期过了期的卡没人管 ⇒ 一直挂在浮窗上。
      void sweepExpiredQuestionnaires();
      void syncHostPendingQuestionnaire();
    }, hostPendingPollMs);
    if (typeof hostPendingTimer.unref === 'function') hostPendingTimer.unref();
    void sweepExpiredQuestionnaires();
    void syncHostPendingQuestionnaire();
  }

  // ===== 定期重跑「自动发现」（2026-11-27 · C）=====
  //
  // ⚠️ **为什么必须自己定期重跑**：
  //   客户端的 /api/state **只在启动时拉一次**（之后靠 SSE 推送）⇒
  //   用户在 MCode 里**先**打开 Bunny、**后**用浮窗的话，浮窗**永远接不上**
  //   （用户看到的还是「未连接」）⇒ 「装完就能用」这件事根本不成立。
  //   ⇒ 服务端自己定期重跑一次；命中就落盘 + 广播 ⇒ 浮窗自动接上。
  //
  // ⚠️ **节流**：默认 12 秒一次；没变化就不说话（别把日志打爆）。
  //   自检可以把它调小（deps.targetRediscoverMs / 环境变量）。
  const targetRediscoverMs = Number.isFinite(Number(deps.targetRediscoverMs))
    ? Number(deps.targetRediscoverMs)
    : (Number.isFinite(Number(process.env.BUNNY_BALL_TARGET_REDISCOVER_MS))
      ? Number(process.env.BUNNY_BALL_TARGET_REDISCOVER_MS)
      : 12000);
  if (targetRediscoverMs > 0) {
    const targetRediscoverTimer = setInterval(() => {
      void rediscoverTargetOnTick();
    }, targetRediscoverMs);
    if (typeof targetRediscoverTimer.unref === 'function') targetRediscoverTimer.unref();
  }

  // ===== 系统托盘（最小化之后的恢复入口）=====
  //
  // ⚠️ **托盘是「真的」**：Windows 的 System.Windows.Forms.NotifyIcon，
  //   由一个长期驻留的 PowerShell 进程承载（见 tray.mjs 为什么这么做）。
  //   宿主没给 Mini App 托盘接口，所以只能自己起一个。
  /** @type {{stop: () => void, pid: number} | null} */
  let trayHandle = null;
  /** @type {any} */
  let trayTimer = null;
  /** @type {any} */
  let trayPollTimer = null;

  /**
   * 确保托盘在。
   *
   * ⚠️ **最小化之后托盘必须存在** —— 它是唯一的恢复入口
   *   （用户看不到球，也就没法点右键菜单）。
   *
   * @returns {Promise<{ok: boolean, pid?: number, reason?: string}>}
   */
  async function ensureTray() {
    if (!traySupported()) {
      logger.warn?.('bunny_ball.tray.unsupported', {});
      return { ok: false, reason: '这台机器没有系统托盘（仅 Windows 支持）' };
    }
    if (trayHandle) return { ok: true, pid: trayHandle.pid };
    const started = await startTrayFn({
      dataDir,
      logger,
      title: 'Bunny 悬浮球',
      showText: '显示悬浮球',
      quitText: '退出',
    });
    if (!started.ok) {
      logger.warn?.('bunny_ball.tray.start_failed', { reason: started.reason });
      return { ok: false, reason: started.reason };
    }
    trayHandle = started;
    // 心跳：托盘进程靠它判断插件是不是还活着（插件没了它自己退出）。
    trayTimer = setInterval(() => {
      void writeTrayHeartbeat(dataDir);
    }, 2000);
    if (typeof trayTimer.unref === 'function') trayTimer.unref();
    void writeTrayHeartbeat(dataDir);
    // 动作轮询：托盘进程点菜单 ⇒ 写动作文件 ⇒ 这里捡起来。
    trayPollTimer = setInterval(() => {
      void pollTrayAction();
    }, 700);
    if (typeof trayPollTimer.unref === 'function') trayPollTimer.unref();
    return { ok: true, pid: started.pid };
  }

  /** 关掉托盘。 */
  function stopTray() {
    if (trayTimer) {
      clearInterval(trayTimer);
      trayTimer = null;
    }
    if (trayPollTimer) {
      clearInterval(trayPollTimer);
      trayPollTimer = null;
    }
    if (trayHandle) {
      try {
        trayHandle.stop();
      } catch {
        /* 杀不掉就算了 */
      }
      trayHandle = null;
    }
  }

  /**
   * 捡托盘进程写下来的动作。
   * @returns {Promise<void>}
   */
  async function pollTrayAction() {
    const action = await readTrayAction(dataDir);
    if (!action.action) return;
    if (action.action === 'restore') {
      logger.info?.('bunny_ball.tray.restore', {});
      await restoreBall();
      return;
    }
    if (action.action === 'quit') {
      logger.info?.('bunny_ball.tray.quit', {});
      await quitBall();
    }
  }

  /**
   * 最小化：球与浮窗面板都隐藏，**Node 进程留在后台**，托盘是恢复入口。
   * @returns {Promise<{ok: boolean, minimized: boolean, tray: any}>}
   */
  async function minimizeBall() {
    await state.setMinimized(true);
    // ⚠️ 最小化 ⇒ **不再自动弹回**（落盘 ⇒ 运行时/宿主重启后也不弹）。
    if (state.data.floatWindow) state.data.floatWindow.desired = false;
    await state.persist();
    const tray = await ensureTray();
    broadcast('ball-minimized', { ok: true });
    broadcast('state', await snapshot());
    return { ok: true, minimized: true, tray: { ok: !!tray.ok, pid: Number(tray.pid || 0) } };
  }

  /**
   * 恢复（托盘点「显示悬浮球」）。
   * @returns {Promise<{ok: boolean, minimized: boolean}>}
   */
  async function restoreBall() {
    await state.setMinimized(false);
    broadcast('ball-restored', { ok: true });
    broadcast('state', await snapshot());
    return { ok: true, minimized: false };
  }

  /**
   * 退出：藏起窗口 + 停掉进程。
   *
   * ⚠️ **宿主拥有那个窗口**，插件没有 close() 接口 ⇒ 只能「藏起来 + 停进程」。
   *   状态落成「最小化」⇒ 重新打开这个 Mini App 时不会自己弹回来，
   *   需要时从托盘恢复。
   *
   * @returns {Promise<{ok: boolean, quitting: boolean}>}
   */
  async function quitBall() {
    await state.setMinimized(true);
    if (state.data.floatWindow) state.data.floatWindow.desired = false;
    await state.persist();
    stopTray();
    broadcast('ball-quit', { ok: true });
    broadcast('state', await snapshot());
    // 给页面一点时间把窗口藏起来，再真的结束进程。
    const timer = setTimeout(() => {
      try {
        exitProcess(0);
      } catch {
        /* 退不掉就算了 */
      }
    }, 300);
    if (typeof timer.unref === 'function') timer.unref();
    return { ok: true, quitting: true };
  }

  // ===== Hook 事件总线 → 镜像 =====
  // ⚠️ Hook 的 PLUGIN_DATA 与 Mini App 的 dataDir **实测不是同一个目录**，
  //   所以一次盯好几个候选路径（见 mirror.mjs 的 candidateEventPaths）。
  const bus = new EventBus({
    paths: candidateEventPaths({
      dataDir,
      pluginId: String(context.pluginId ?? ''),
      pluginDataEnv: process.env.PLUGIN_DATA,
    }),
    logger,
    offsetFile: join(dataDir, 'events.offset.json'),
    onEvent: async (event) => {
      // 自愈：事件里带着 Hook 写文件时用的 PLUGIN_DATA ⇒ 把它也加进盯防列表。
      const pluginData = String(event?.plugin_data ?? '').trim();
      if (pluginData) bus.addPath(`${pluginData}/events.jsonl`);
      const name = String(event?.hook_event_name ?? '');
      const sessionId = String(event?.session_id ?? '');
      if (!sessionId) return;

      // ⚠️ 同上：跟「有效目标」走（固定的 / 镜像学到的 / 自动发现的）。
      const targetId = String(effectiveTarget.sessionId || state.data.targetSessionId || '').trim();

      // ⚠️ **插件自己开的会话一律不进时间线**：它们的 UserPromptSubmit 是插件的
      //   提示词、Stop 是中继 Agent 自己的回执 —— 混进来用户就会看到
      //   「两份互相矛盾的内容」。
      if (isPluginSession(sessionId)) return;

      // ⭐ **记住目标会话的 transcript 路径 + 最后一次 Hook 事件的时刻**：
      //   · 路径 —— 兜底探针最稳的输入（宿主改了命名规则时推导会失效）；
      //   · 时刻 —— 健康检查里判断「Hook 是不是静默了」就靠它。
      if (sessionId === targetId) {
        const eventAt = Number(event?.at ?? Date.now());
        const current = state.data.inbound || {};
        /** @type {Record<string, unknown>} */
        const patch = {};
        const learned = String(event?.transcript_path ?? '').trim();
        if (learned && learned !== String(current.transcriptPath || '')) {
          patch.transcriptPath = learned;
          patch.sessionId = sessionId;
          probe?.setPath(learned);
        }
        if (eventAt > (Number(current.lastEventAt) || 0)) patch.lastEventAt = eventAt;
        if (Object.keys(patch).length) await state.setInbound(patch);
      }

      // ===== 状态轨道：宿主事件 → 小球状态 =====
      // ⚠️ 只有**目标会话**的事件算数：这台机器上别的会话也在跑 Hook，
      //   全收的话小球会跟着别的对话乱跳。SessionStart 例外 —— 任意会话启动都收回待机。
      const moodKey = moodFromEvent(name);
      if (moodKey && (sessionId === targetId || name === 'SessionStart')) {
        await applyMood(moodKey, 'event');
        // ⚠️⚠️ **不再盯 transcript 数 tool_use**（2026-11-27 · 二轮返工）：
        //   那条腿没有完成信号、没有过期判定 ⇒ 主会话跑完了还一直亮着 working。
        //   「工作态」现在由宿主会话状态决定（见 syncHostMood / readHostBusyState）。
      }

      if (name === 'UserPromptSubmit') {
        // ⚠️ **记下这一轮开始的时刻** —— transcript 里没有 turn id，
        //   靠时间窗才能把「这一轮的回复」从整个会话历史里切出来。
        const startTurnId = String(event?.turn_id ?? '');
        if (startTurnId && sessionId === targetId) {
          turnStarts.set(startTurnId, Number(event?.at ?? Date.now()));
        }
        const prompt = String(event?.prompt ?? '').trim();
        if (!prompt) return;
        // 插件的提示词不管从哪个会话发出来，都不算用户的话。
        if (prompt.startsWith(RELAY_MARKER) || prompt.startsWith(RECLAIM_MARKER)) return;
        // ⚠️ **只镜像目标会话**：这台机器上别的会话也在跑 Hook 事件，
        //   全收的话时间线会混进完全无关的对话。
        if (!targetId || sessionId !== targetId) return;

        // ⚠️ 小球自己发出去的那条，和会话里这条**是同一条消息**：
        //   小球先乐观回显了一条，会话的 UserPromptSubmit 又报了一次。
        //   ⇒ 合并成一条，把回显那条升级成「本会话」，不新增第二条。
        const echo = mirror
          .list()
          .find(
            (item) =>
              item.role === 'user' &&
              item.text === prompt &&
              !item.fromSession &&
              Date.now() - item.at < 60000
          );
        if (echo) {
          const marked = await mirror.markAsSession(echo.id, {
            sessionId,
            turnId: String(event?.turn_id ?? ''),
          });
          if (marked) broadcast('mirror', { message: marked });
          broadcast('state', await snapshot());
          return;
        }

        const message = await mirror.append('user', prompt, {
          origin: 'main',
          sessionId,
          turnId: String(event?.turn_id ?? ''),
          fromSession: true,
          // ⚠️ 用**事件自己的时刻**，跟兜底探针保持同一把尺子。
          at: Number(event?.at ?? Date.now()),
        });
        broadcast('mirror', { message });
        broadcast('state', await snapshot());
        return;
      }

      if (name === 'Stop') {
        const turnId = String(event?.turn_id ?? '');
        if (!targetId || sessionId !== targetId) return;
        const stopAt = Number(event?.at ?? Date.now());
        const startAt = turnStarts.get(turnId);
        // ⚠️ **不立刻删掉 turnStarts**：同一个 turn 的 Stop 事件重复到达时
        //   还要能切出同一个时间窗 ⇒ 重放得到同一批消息 ⇒ 被去重吃掉 ⇒ 不会重复显示。
        //   （立刻删掉的话，第二次 Stop 会因为「切不出窗口」而回退到 last_assistant_message，
        //   把用户看不到的纯文本块补进小球。）
        if (turnStarts.size > 64) {
          const oldest = turnStarts.keys().next().value;
          if (oldest) turnStarts.delete(oldest);
        }

        // ① **主路径**：读目标会话的 transcript，取这一轮里**用户真正看到**的回复。
        //
        // ⚠️ 为什么不用 last_assistant_message：实测 71 次 Stop 里只有 12 次它非空，
        //   而非空时装的是助手自己写的**纯文本块**（用户看不到）；
        //   用户真正看到的那条写在 transcript 的 send_to_user 入参里。
        //   只认 last_assistant_message ⇒ 空的那 59 轮全丢，非空的那 12 轮显示错内容。
        const shown = await readTurnReplies(event?.transcript_path, startAt, stopAt);
        if (shown.length) {
          // ⚠️ 只广播**新加进来**的那些：去重命中的旧条目重播一遍只会虚增未读。
          const known = new Set(mirror.list().map((item) => item.id));
          let added = 0;
          for (const one of shown) {
            // ⚠️ **用 transcript 里的真实时刻**，不是「跑脚本的这一秒」——
            //   入向兜底探针靠「正文 + 真实时刻」判重，两边时刻不一致就会重复显示。
            const message = await mirror.append('bunny', one.text, {
              origin: 'main',
              sessionId,
              turnId,
              fromSession: true,
              at: one.at,
            });
            if (known.has(message.id)) continue;
            known.add(message.id);
            added += 1;
            broadcast('mirror', { message });
          }
          // 这一轮的回复已经到位 ⇒ 不用再跑回收回合
          // （它只会拿回「第一条 assistant 消息」，多半不是用户看到的那条）。
          pendingReclaims.delete(sessionId);
          // ⚠️ 回复到了 ⇒ 「还在等回复」这个状态要撤掉（输入框那边的状态位要复原）。
          await noteReplyLanded(sessionId);
          if (added) await noteReplyArrived('transcript-stop');
          broadcast('state', await snapshot());
          return;
        }

        // ② 回退一：Stop 事件自带的 last_assistant_message。
        const reply = String(event?.last_assistant_message ?? '').trim();
        if (reply) {
          const message = await mirror.append('bunny', reply, {
            origin: 'main',
            sessionId,
            turnId,
            fromSession: true,
          });
          broadcast('mirror', { message });
          // ⚠️ 回复到了 ⇒ 「还在等回复」这个状态要撤掉（输入框那边的状态位要复原）。
          await noteReplyLanded(sessionId);
          await noteReplyArrived('hook-stop');
          broadcast('state', await snapshot());
          return;
        }

        // ③ 回退二：回收回合（慢，但能兜住 transcript 读不到的情况）。
        triggerReclaim(targetId, turnId, 'hook-stop');
        broadcast('state', await snapshot());
        return;
      }

      if (name === 'SessionStart' || name === 'SessionEnd') {
        broadcast('state', await snapshot());
      }
    },
  });
  bus.start();

  /**
   * 桌面浮窗的对账：真的有两个以上 ⇒ 让多余的那个让位。
   *
   * ⚠️ **只在 surfaces 表说「有两个以上在窗口形态」时才去枚举** ——
   *   枚举要起一次 PowerShell，不能每几秒都干一次。
   */
  async function reconcileFloatWindows() {
    const surfaces = state.data.floatWindow?.surfaces || {};
    const inWindow = Object.keys(surfaces).filter((sid) => surfaces[sid]?.mode === 'window');
    if (inWindow.length < 2) return;    // 表里都说只有一个 ⇒ 不用枚举
    const windows = await listWindows({ logger });
    if (windows.length < 2) return;      // 实际只有一个（表过期了）
    // ⚠️⚠️ **2026-12-03 · 154：仲裁搬进纯函数**（float-window.mjs 的 decideYieldOwners），
    //   判据台能真跑一遍。关键点：**同一个 surface 只算一次** —— 两个 surface 可能报
    //   同一个矩形，旧写法会把两个桌面窗口映射到同一个 sid ⇒ 让**唯一的浮窗**自己退位。
    const decision = decideYieldOwners(surfaces, windows);
    // 不足两个**不同的** surface ⇒ 桌面上没有「多余的浮窗」可让 ⇒ 什么都不做。
    if (!decision.extras.length) return;
    for (const extra of decision.extras) {
      logger.info?.('bunny_ball.float_window.yield', { extra, keeper: decision.keeper });
      broadcast('float-yield', { to: extra, keeper: decision.keeper });
    }
  }

  /**
   * 「刚批准过别人弹窗」的暂记 —— 用来防竞态。
   *
   * ⚠️ **为什么需要**：claim 是「枚举桌面 → 决定放行 → 客户端去弹窗」，
   *   客户端弹窗要几十毫秒才出窗口。两个 surface 同时 claim 时，
   *   第二个枚举到的还是「零个浮窗」⇒ 会把第二个也放行 ⇒ 桌面上又两个球。
   *   所以：批准过一次之后的一小段时间内，别再放行别人。
   */
  let floatClaimHold = { surfaceId: '', at: 0 };
  const FLOAT_CLAIM_HOLD_MS = 10000;

  // 桌面浮窗对账：桌面上不该同时有两个球。
  const floatWatchdog = setInterval(() => {
    void reconcileFloatWindows();
  }, 5000);
  if (typeof floatWatchdog.unref === 'function') floatWatchdog.unref();

  /** @type {Map<string, number>} 回收节流：同一轮不重复触发 */
  const reclaimThrottle = new Map();

  /** @type {Map<string, number>} 回收失败提示节流：同一个会话 30 秒内只报一次 */
  const reclaimNoticeAt = new Map();

  /**
   * 回收这一轮**还没取到回复** ⇒ **不往消息列表里写任何气泡**（2026-11-27 · 老板裁定）。
   *
   * ⚠️ **为什么不再写气泡**：原来这里写的是一条「已送达…」「还在路上…（别重复发）」的长气泡
   *   —— 又占地方又留痕，还跟标题栏那个状态词重复，
   *   用户原话「很突兀，而且很啰嗦」⇒ 等待状态改由**消息区**那颗占位气泡承担
   *   （三点 + 该档短词，见 client 的 buildPlaceholderNode / syncSlots；
   *   ⚠️ 2026-11-27 第五轮：输入框那一侧已经**整块删干净**，状态不再进输入栏）。
   *
   * ⚠️ **状态是真的**：这一轮确实还在跑（迟到的回收轮照样会把回复补回来），
   *   所以 lastDelivery.awaitingReply 保持 true ⇒ 界面那边继续亮着那颗占位气泡（短词「思考」）；
   *   回复真到了（replyArrivedAt 有值）⇒ 状态位自动撤掉、占位文案复原。
   *
   * ⚠️ **别刷屏**：同一轮 30 秒内只记一条（节流键带 turnId，不同轮次互不压制）。
   *
   * @param {string} targetSessionId
   * @param {string} turnId
   * @param {string} detail
   * @param {{final?: boolean}} [options] final=true ⇒ 重试到头了
   */
  async function noteReclaimPending(targetSessionId, turnId, detail, options = {}) {
    const id = String(targetSessionId ?? '').trim();
    if (!id) return;
    // ⚠️ **回复早就落窗了就别再报「还在等」**（同一轮只报一次真正的等待）。
    if (replyAlreadyMirrored(mirror, turnId)) {
      logger.info?.('bunny_ball.reclaim.pending_skipped', {
        targetSessionId: id,
        turnId: String(turnId || ''),
        reason: 'reply_already_mirrored',
      });
      return;
    }
    const now = Date.now();
    const key = id + '|' + String(turnId || '');
    if (now - (reclaimNoticeAt.get(key) || 0) < 30000) return;
    reclaimNoticeAt.set(key, now);
    logger.warn?.('bunny_ball.reclaim.pending', {
      targetSessionId: id,
      turnId: String(turnId || ''),
      final: options.final === true,
      reason: String(detail || ''),
    });
  }

  /**
   * 回复**落到小窗了** ⇒ 把「还在等回复」这个状态撤掉。
   *
   * ⚠️ **为什么必须有这一步**：界面那一侧（标题栏的状态词 + 输入框旁的状态位）
   *   都是从 lastDelivery.awaitingReply 推出来的 ⇒ 撤不掉就一直亮着「等回复 / 思考」。
   *   回复进窗有**五条路**（Stop 事件的 transcript / hook-stop、回收轮、兜底探针、直连内联），
   *   漏一条状态就撤不掉 ⇒ 统一在这里收口。
   *
   * ⚠️ **幂等**：没在等的时候什么都不做（不会覆盖别的投递记录）。
   *
   * @param {string} sessionId 这一条回复来自哪个会话（空 = 不限）
   * @returns {Promise<boolean>} 有没有真的撤掉
   */
  async function noteReplyLanded(sessionId) {
    const last = state.data.lastDelivery || {};
    if (!last || last.awaitingReply !== true) return false;
    if (last.sessionId && sessionId && String(last.sessionId) !== String(sessionId)) return false;
    await state.setLastDelivery({
      ...last,
      awaitingReply: false,
      replyArrivedAt: Date.now(),
    });
    return true;
  }

  /**
   * 读目标会话 transcript 里这一轮**用户真正看到的**回复。
   *
   * ⚠️ **优先 send_to_user**：宿主把用户看到的正文写在 send_to_user 工具的入参里；
   *   助手另外写的纯文本块用户看不到。一轮里两者都在时，
   *   小球只显示用户真正看到的那条（实测 219 字的纯文本块 vs 369 字的可见正文）。
   *   一轮里有多条 send_to_user ⇒ **全部**返回，一条都不漏。
   *
   * @param {string} transcriptPath
   * @param {number} [startAt] 这一轮开始的时刻（UserPromptSubmit 的 at）
   * @param {number} [stopAt] 这一轮结束的时刻（Stop 的 at）
   * @returns {Promise<Array<{text: string, at: number}>>}
   */
  async function readTurnReplies(transcriptPath, startAt, stopAt) {
    if (!Number.isFinite(startAt)) return [];
    const path = String(transcriptPath ?? '').trim();
    if (!path) return [];
    // 宿主写 transcript 与触发 Stop 之间有一小段竞态 ⇒ 短暂重试几次（≤0.5 秒）。
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const raw = await readTranscriptText(path);
      if (!raw) return [];
      const { delivered, plain, lastAt } = extractTurnItems(raw, {
        from: startAt,
        to: stopAt + attempt * 200,
      });
      const chosen = delivered.length ? delivered : plain;
      if (chosen.length) return chosen;
      // ⚠️ transcript 已经跑到这一轮**之后**了 ⇒ 这一轮的内容要么已经在上面（那就有结果了），
      //   要么早就被滚掉了 ⇒ 再等也不会有，别空转（不然一轮要卡 0.5 秒）。
      if (lastAt != null && lastAt > stopAt) return [];
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return [];
  }

  /**
   * transcript 文本缓存。
   *
   * ⚠️ **为什么缓存**：一批 Stop 事件读的是同一份 transcript（同一轮还可能重试几次），
   *   每次重读几百 KB 纯属浪费。文件大小 + 修改时间没变就复用。
   *
   * @type {{path: string, size: number, mtimeMs: number, text: string}}
   */
  const transcriptCache = { path: '', size: -1, mtimeMs: -1, text: '' };

  /**
   * 读 transcript 文本（带缓存）。
   * @param {string} path
   * @returns {Promise<string>}
   */
  async function readTranscriptText(path) {
    try {
      const st = await stat(path);
      if (
        transcriptCache.path === path &&
        transcriptCache.size === st.size &&
        transcriptCache.mtimeMs === st.mtimeMs
      ) {
        return transcriptCache.text;
      }
      const text = await readFile(path, 'utf8');
      transcriptCache.path = path;
      transcriptCache.size = st.size;
      transcriptCache.mtimeMs = st.mtimeMs;
      transcriptCache.text = text;
      return text;
    } catch {
      return '';
    }
  }

  /**
   * 触发一次「回收」：把目标会话里那一轮的回复取回来，推进小球。
   *
   * ⚠️ **必须异步**：投递那一段已经在目标会话里起了真实的一轮，
   *   回复要等那一轮跑完才有。这里不能阻塞投递请求 ——
   *   宿主那边回一句「已投递」就够了，回复稍后自己冒出来。
   *
   * @param {string} targetSessionId
   * @param {string} turnId
   * @param {string} reason
   */
  function triggerReclaim(targetSessionId, turnId, reason) {
    const id = String(targetSessionId ?? '').trim();
    const turn = String(turnId ?? '').trim();
    if (!id) return;
    const pending = pendingReclaims.get(id);
    // 只有「小球发出去还没收回回复」的那一轮才回收；手动同步是例外。
    if (reason !== 'manual' && !pending) return;
    const useTurn = pending?.turnId || turn;
    const key = id + '|' + useTurn;
    const now = Date.now();
    if (now - (reclaimThrottle.get(key) || 0) < 3000) return;
    reclaimThrottle.set(key, now);

    /**
     * 把取回来的回复补进小球（去重）。
     *
     * ⚠️ **「已经补过」就别再补**（原来那段的语义，保留）：
     *   回收回合取回的是「第一条 assistant 消息」，很可能不是用户看到的那条；
     *   硬补会变成「先到的赢、后来的（用户真正看到的那条）被吞」。
     *   手动同步（manual）是例外：它就是强制重读一次。
     *
     * @param {string} reply
     * @param {{force?: boolean}} [options]
     * @returns {Promise<boolean>} 有没有补进去
     */
    const deliverReply = async (reply, options = {}) => {
      const text = String(reply ?? '').trim();
      if (!text) return false;
      if (!options.force) {
        const already = replyAlreadyMirrored(mirror, useTurn);
        if (already) {
          pendingReclaims.delete(id);
          logger.info?.('bunny_ball.reclaim.skipped', {
            targetSessionId: id,
            turnId: useTurn,
            reason: 'already_mirrored',
          });
          return true;
        }
      }
      const message = await mirror.append('bunny', text, {
        origin: 'main',
        sessionId: id,
        turnId: useTurn,
        fromSession: true,
        delivery: { mode: 'peer-relay', sessionId: id, turnId: useTurn },
      });
      pendingReclaims.delete(id);
      broadcast('mirror', { message });
      // ⚠️ 回复到了 ⇒ 「等回复中」这个状态要撤掉
      //   （否则标题栏一直挂着「等回复」，输入框也一直亮着「思考」）。
      await noteReplyLanded(id);
      // 回收回来的回复 = 主会话真的来新回复了 —— 小球收着就记一次未读
      await noteReplyArrived('reclaim');
      broadcast('state', await snapshot());
      return true;
    };

    void (async () => {
      try {
        const result = await reclaimReply({
          context,
          state,
          targetSessionId: id,
          turnId: useTurn,
          sentText: pending?.text || lastSentText.get(id) || '',
          signal: context.signal,
          // ⚠️⚠️ **迟到的回收轮也要用**（2026-11-27 补）：
          //   超时只是「不再等」，那一轮**还在跑** ⇒ 它跑完时的结果照样是回复。
          //   原来超时 = 直接丢弃 ⇒ 迟到的回复就这么没了（现场「写个脚本」那条）。
          onLate: (late) => {
            void deliverReply(late, { force: reason === 'manual' });
          },
        });
        if (!result.ok) {
          logger.warn?.('bunny_ball.reclaim.empty', { targetSessionId: id, reason, detail: result.error });
          // ⚠️ **失败 ≠ 「回复丢了」**：这一轮没取到而已 ⇒ 按节奏重试。
          scheduleReclaimRetry(id, useTurn, reason, result.error);
          return;
        }
        await deliverReply(result.reply, { force: reason === 'manual' });
      } catch (error) {
        logger.warn?.('bunny_ball.reclaim.failed', { targetSessionId: id, reason, detail: describeError(error) });
        scheduleReclaimRetry(id, useTurn, reason, describeError(error));
      }
    })();
  }

  /**
   * 回收失败 ⇒ 按节奏**重试**（2026-11-27 补 —— 现场真凶之一）。
   *
   * ⚠️ **为什么必须有**：回收是**一次性的辅助轮**，它在目标那一轮还在跑的时候
   *   必然取不到回复（辅助轮会回 `REPLY=` 空）。
   *   原来失败就**彻底放弃** ⇒ 长任务的回复永远回不来，
   *   浮窗于是被当成「不能直接对话」（用户现场原话）。
   *
   * ⚠️ **BUSY 不消耗预算**：上一轮辅助会话还在跑（超时**不 abort**）时，
   *   再发一轮会撞 BUSY ⇒ 那是「等它跑完」，不是「失败」。
   *
   * @param {string} targetSessionId
   * @param {string} turnId
   * @param {string} reason
   * @param {string} detail
   */
  function scheduleReclaimRetry(targetSessionId, turnId, reason, detail) {
    const id = String(targetSessionId ?? '').trim();
    if (!id) return;
    const pending = pendingReclaims.get(id);
    if (!pending) return;                    // 已经收回去了 ⇒ 不用再试
    const text = String(detail || '');
    const busy = /already running|session is busy|BUSY/i.test(text);
    if (busy) {
      const waits = Number(pending.busyWaits || 0);
      if (waits >= 8) return;                // 等太久了就放弃（下一轮投递会重来）
      pending.busyWaits = waits + 1;
      const busyTimer = setTimeout(() => triggerReclaim(id, turnId, reason), 30000);
      if (typeof busyTimer.unref === 'function') busyTimer.unref();
      return;
    }
    const delays = reclaimRetryDelaysMs();
    const attempt = Number(pending.attempts || 0);
    if (attempt >= delays.length) {
      // ⚠️ 重试到头了才告诉用户「还没回来」（中间不刷屏）。
      void noteReclaimPending(id, turnId, detail, { final: true });
      return;
    }
    const delay = delays[attempt];
    pending.attempts = attempt + 1;
    if (attempt === 0) {
      // 第一次失败也记一笔（**只进日志**，不往消息列表写任何等待提示）。
      void noteReclaimPending(id, turnId, detail, { final: false });
    }
    const timer = setTimeout(() => triggerReclaim(id, turnId, 'retry'), delay);
    if (typeof timer.unref === 'function') timer.unref();
    logger.info?.('bunny_ball.reclaim.retry_scheduled', {
      targetSessionId: id,
      attempt: attempt + 1,
      delay,
    });
  }

  // =========================================================
  // 可点问卷卡 —— ask_user 的**等效实现**
  //
  // ⚠️ **为什么宿主那张卡到不了浮窗**：宿主建问卷时只扇出两路 ——
  //   全局事件 + IM 渠道投递（只有从飞书/Telegram 发起的那一轮才有渠道上下文）。
  //   桌面主对话不走渠道路 ⇒ Mini App 通道收不到。
  // ⚠️ **等效版怎么做**：把决策点挪进**中继会话**（小球自己持有的普通根会话）——
  //   里面的 ask_user 走宿主 legacy 协议（不阻塞），问卷落在 run 结果的
  //   pendingQuestion 里 ⇒ 浮窗拿同一份 steps/options 画成**可点卡**，
  //   点完用 context.agent.answer() 提交 ⇒ 中继带着答案转发给 Bunny 主对话。
  // =========================================================

  /**
   * 「先问后转」的前缀：小球里打 `/问 …` ⇒ 这条**不直接投递**，
   * 先在中继会话里问用户（浮窗里出可点卡），拿到答案再投。
   */
  const ASK_PREFIXES = ['/问 ', '/问：', '/问:', '/ask ', '/ask:'];

  /**
   * 看这条是不是「让 Bunny 先问我一个」。
   * @param {string} text
   * @returns {{isAsk: boolean, body: string}}
   */
  function detectAskRequest(text) {
    const raw = String(text ?? '');
    for (const prefix of ASK_PREFIXES) {
      if (raw.startsWith(prefix)) {
        return { isAsk: true, body: raw.slice(prefix.length).trim() };
      }
    }
    return { isAsk: false, body: raw.trim() };
  }

  /**
   * 挂一张卡到浮窗上（SSE 推给页面）。
   * @param {any} card
   * @returns {Promise<void>}
   */
  /** 普通对象判定（账本用）。 */
  function isPlainRecord(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
  }

  /**
   * 「已转投过」的账本（2026-11-27 · 老板裁定：同一张宿主卡不许重复转投）。
   *
   * ⚠️ **为什么不能只靠卡面自己的 delivered**：那个标记**跟着卡走** ——
   *   镜像腿一重画（换可写回性、换状态）就会**换一张新卡** ⇒ 旧卡上的
   *   delivered=true 留在旧卡上 ⇒ 新卡又是「可再投」⇒ 同一张宿主卡被转投 2~3 次
   *   （实测 ask_<redacted> 投了 3 次、ask_<redacted> 投了 2 次）。
   * ⇒ 账本按 **requestId** 记（宿主那张卡的身份，跨重画、跨运行时重启都不变）。
   *
   * @param {string} requestId
   * @returns {any|null}
   */
  function relayedRequestOf(requestId) {
    const rid = String(requestId || '').trim();
    if (!rid) return null;
    if (!state || !state.data) return null;
    if (!isPlainRecord(state.data.relayedRequests)) state.data.relayedRequests = {};
    const rec = state.data.relayedRequests[rid];
    return rec && typeof rec === 'object' ? rec : null;
  }

  /** 往账本里记一笔（落盘 ⇒ 重启也认）。 */
  async function noteRelayedRequest(requestId, patch) {
    const rid = String(requestId || '').trim();
    if (!rid || !state || !state.data) return null;
    if (!isPlainRecord(state.data.relayedRequests)) state.data.relayedRequests = {};
    const prev = state.data.relayedRequests[rid] || {};
    const next = { ...prev, ...(patch || {}), requestId: rid };
    next.at = Number(next.at) || Date.now();
    state.data.relayedRequests[rid] = next;
    try {
      await state.persist();
    } catch (error) {
      logger.warn?.('bunny_ball.relay_ledger.persist_failed', { reason: describeError(error) });
    }
    return next;
  }

  async function publishQuestionnaire(card) {
    await questionnaires.add(card);
    broadcast('questionnaire', { card });
    logger.info?.('bunny_ball.questionnaire.published', {
      cardId: card.cardId,
      kind: card.kind,
      source: card.source,
    });
  }

  /**
   * 插件自己创建过的会话 id。
   *
   * ⚠️ **为什么这是「能不能代答」的判据**（2026-11-26 实测 + 源码定位）：
   *   宿主把 MiniApp Agent 的会话作用域锁在「**插件自己创建的会话**」上 ——
   *   `宿主网关` 的 `宿主所有权校验` → `宿主所有权校验` 比对
   *   `bound.getOwner(sessionId)`（= 会话记录里的 `会话记录里的插件归属字段`）。
   *   ⇒ 宿主主对话那种会话（没有 会话记录里的插件归属）**代答不了**（SESSION_NOT_FOUND）。
   *
   * @returns {string[]}
   */
  function ownedSessionIds() {
    const d = state?.data || {};
    return [d.relaySessionId, d.reclaimSessionId, d.answerSessionId, d.bunnySessionId]
      .map((value) => String(value || '').trim())
      .filter(Boolean);
  }

  /**
   * 中继流程自己出的那些卡（kind=host-question）——**宿主那边答掉了就跟着撤**。
   *
   * ⚠️ **为什么要单独管**（2026-11-26）：
   *   中继「先问后转」出的那张卡，它的 pending 也落在宿主库的 `questionnaire_requests` 里
   *   ⇒ 宿主那边**别的通道**（对话里手点、IM 渠道）把这道题答掉/撤销了，
   *     浮窗那张就该跟着撤 —— 否则用户点它只会得到 REQUEST_NOT_FOUND。
   *
   * ⚠️ **只管「读得到的那几个会话」**：读不到的会话不做判断
   *   （拿不到宿主状态就别瞎撤，宁可留着也别把还能答的卡撤了）。
   *
   * @param {{found: any, sessionIds: string[]}} params
   */
  async function withdrawRelayCardsWhenHostSettled({ found, sessionIds }) {
    const readSessions = new Set((sessionIds || []).map((sid) => String(sid || '')));
    if (!readSessions.size) return { withdrawn: 0 };
    // 宿主那边还 pending 的 request id（按会话分组）
    const stillPending = new Map();
    for (const row of (Array.isArray(found?.records) ? found.records : [])) {
      const sid = String(row?.sessionId || '');
      const rid = String(row?.requestId || '');
      if (!sid || !rid) continue;
      if (!stillPending.has(sid)) stillPending.set(sid, new Set());
      stillPending.get(sid).add(rid);
    }
    let withdrawn = 0;
    for (const card of questionnaires.list()) {
      if (card.kind !== CARD_KIND_HOST) continue;
      const sid = String(card.sessionId || '');
      if (!readSessions.has(sid)) continue;
      const rid = String(card.requestId || '');
      const alive = stillPending.get(sid) || new Set();
      if (rid && alive.has(rid)) continue;
      // ⚠️ **已经被人答掉/撤销了** ⇒ 撤。
      await questionnaires.close(card.cardId);
      broadcast('questionnaire-closed', { cardId: card.cardId });
      withdrawn += 1;
      logger.info?.('bunny_ball.host_pending.relay_card_withdrawn', {
        cardId: card.cardId,
        requestId: rid,
        sessionId: sid,
        reason: 'host_settled',
      });
    }
    return { withdrawn };
  }

  /**
   * 把**过期**的待答卡撤掉（2026-11-26 实机发现）。
   *
   * ⚠️ **为什么要有这条**：卡片带 expiresAt，但清理只发生在**运行时启动时**
   *   （QuestionnaireStore.load 里过滤）⇒ **运行期**过了期的卡会一直挂在浮窗上
   *   （实测：bunny_ball_ask 的 60 秒卡，到期后仍占着待答区，用户看到的是一张点不动的僵尸卡）。
   *
   * @returns {Promise<number>} 撤掉了几张
   */
  async function sweepExpiredQuestionnaires() {
    const now = Date.now();
    const expired = questionnaires.list().filter((card) => {
      const at = Number(card?.expiresAt) || 0;
      return at > 0 && at < now;
    });
    let closed = 0;
    for (const card of expired) {
      await questionnaires.close(card.cardId);
      broadcast('questionnaire-closed', { cardId: card.cardId });
      closed += 1;
      logger.info?.('bunny_ball.questionnaire.expired', {
        cardId: card.cardId,
        requestId: card.requestId,
        expiresAt: card.expiresAt,
      });
    }
    return closed;
  }

  /**
   * 把宿主里**待答**的问卷镜像成浮窗里的卡（题目/选项/request id 一致）。
   *
   * ⚠️ **为什么只能自己去读**（2026-11-26 实测）：
   *   宿主建问卷时只扇出全局事件 + IM 渠道；Mini App 侧搜不到全局事件订阅接口
   *   ⇒ 宿主那张卡**永远不会**自己出现在浮窗里。
   *   ⇒ 只能只读宿主那条 pending 记录（见 host-pending.mjs）。
   *
   * ⚠️ **能不能「代答」（直接写回宿主库），取决于这条 pending 挂在谁的会话上**
   *   （2026-11-26 实测 + 源码定位）：
   *   · 挂在**插件自己创建的会话**上（中继/回收/作答/bunny）**且**是该会话最新那条
   *     ⇒ 宿主认这条 pending（`session-ports.answerMiniAppAgentQuestion`
   *       查 `questionnaires.getPending({agentName, sessionId})`）
   *     ⇒ `context.agent.answer({sessionId, requestId, answers})` **写回成功**
   *       ⇒ 宿主那条变 `answered`、对话里那张卡显示已作答、发起 run 继续推进。
   *   · 挂在**宿主主对话**上
   *     ⇒ 宿主把 MiniApp Agent 的会话作用域锁在「插件自己创建的会话」上
   *       （`宿主网关` 的 `宿主所有权校验` → `宿主所有权校验` 比对
   *        `bound.getOwner(sessionId)` = 会话记录里的 `会话记录里的插件归属字段`）
   *     ⇒ 主对话那条会话没有这个字段 ⇒ 必回 **SESSION_NOT_FOUND**
   *       （浮窗实机气泡原话：「没送回去：Mini App Agent session was not found」）
   *
   * ⚠️ **但「不能代答」≠「不能点」**（2026-11-26 再改，用户诉求）：
   *   宿主主对话那张卡**照样在浮窗里可点** —— 点完走「转投主对话」：
   *   答案作为一条消息回灌主对话（`deliverAnswerToSession` → 中继 → `session_send`），
   *   宿主那一轮**真的继续跑**（2026-11-26 实机：消息进对话、宿主起了新 turn）。
   *   ⚠️ 实机结论：这样**不会**让宿主那行变成 `answered`
   *   （宿主不解析入站的 `<questionnaire-response>`；落库只在 `reply()` 里）。
   *   ⇒ 卡面必须说实话（角标/页脚写清「已转投，原卡仍需在对话里点一次」）。
   *
   * @returns {Promise<{ok: boolean, reason?: string, cardId?: string}>}
   */
  async function syncHostPendingQuestionnaire() {
    try {
      const target = await resolveEffectiveTarget();
      const sessionId = String(target?.sessionId || '').trim();
      if (!sessionId) return { ok: false, reason: 'no_target' };
      const home = await getHomeDir();
      // ⚠️ **要读的会话有两个来源**（2026-11-26）：
      //   ① 目标会话（宿主主对话）⇒ 挂在那儿的 pending 代答不了 ⇒ 画只读镜像；
      //   ② 插件自己创建的会话 ⇒ 挂在那儿的 pending **能写回** ⇒ 画可点卡。
      const owned = ownedSessionIds();
      const sessionIds = [sessionId, ...owned].filter((sid, index, all) => sid && all.indexOf(sid) === index);
      const found = await hostPendingReader({ hostHome: home, sessionId, sessionIds, logger });
      if (!found || !found.available) {
        return { ok: false, reason: String(found?.reason || 'unavailable') };
      }
      // ⚠️ **同一会话的多条 pending 全部镜像**（2026-11-26 实机修）：
      //   旧口径「每个会话只取最新一条」⇒ 同一会话里更早的那张卡**永远不出现**
      //   （用户自己那张 ask_user 卡就是这么「同步不到」的 —— 实机证据见结论文档）。
      //   新口径：**全部还活着的都镜像**（按创建时间升序）；
      //   「能不能在浮窗里作答」是**另一个维度**（见下面②）。
      // ⚠️ **卡所在对话的标题**（2026-11-27 兜底）：宿主主对话那张卡**销不掉账**
      //   （唯一落库点在宿主 reply() 里，Mini App 侧够不着 ⇒ 见 host-card-jump.mjs）
      //   ⇒ 兜底要让用户一眼知道「去哪条对话点它」⇒ 只读宿主库拿标题。
      const sessionTitles = await hostSessionTitleReader({
        hostHome: home,
        sessionIds: [
          sessionId,
          ...(Array.isArray(found.pendings) ? found.pendings : [])
            .map((item) => String(item?.sessionId || '').trim())
            .filter(Boolean),
        ],
        logger,
      });
      const pendings = [];
      if (Array.isArray(found.pendings) && found.pendings.length) {
        for (const item of found.pendings) {
          const sid = String(item?.sessionId || '');
          const list = (Array.isArray(item?.records) ? item.records : []).filter(Boolean);
          if (!sid || !list.length) continue;
          pendings.push({ sessionId: sid, records: list, latest: item?.latest || list[list.length - 1] });
        }
      } else {
        // 兼容旧 reader（只给 answerables / record）。
        const fallback = Array.isArray(found.answerables) && found.answerables.length
          ? found.answerables
          : (found.record ? [{ sessionId: String(found.record.sessionId || sessionId), record: found.record }] : []);
        for (const item of fallback) {
          if (!item?.record) continue;
          pendings.push({ sessionId: String(item.sessionId || ''), records: [item.record], latest: item.record });
        }
      }
      // ⚠️ **撤卡判据 = 「会话 + request id」**：宿主那边这条不再是 pending（答完 / 撤销 / 过期）
      //   ⇒ 浮窗这张卡必须撤；同一会话里换了 request id，旧卡也必须撤。
      const keepKeys = new Set();
      for (const item of pendings) {
        for (const record of item.records) {
          keepKeys.add(String(item.sessionId) + '|' + String(record?.requestId || ''));
        }
      }

      // ① 宿主那边已经答完 / 过期了 ⇒ 浮窗这张卡要撤掉（别留一张点不动的死卡）。
      const existing = questionnaires
        .list()
        .filter((card) => card.kind === CARD_KIND_HOST_PENDING || card.kind === CARD_KIND_HOST_READONLY);
      for (const card of existing) {
        // ⚠️⚠️ **本地账本命中 ⇒ 立刻撤**（2026-11-27 · 老板拍板方案 A）：
        //   这张卡老板**已经在浮窗里答过**了 ⇒ 宿主那边销不掉账（answered_at 恒为 NULL）
        //   ⇒ 只有本地账本记得「它已经答过了」⇒ 命中就撤，不再进待答区。
        //   ⚠️ 这条判据**先于** keepKeys 判据：宿主那条还在 pending（所以 key 还在），
        //   但它已经不值得等了。
        if (withdrawn.has(String(card.requestId || ''))) {
          await questionnaires.close(card.cardId);
          broadcast('questionnaire-closed', { cardId: card.cardId });
          logger.info?.('bunny_ball.host_pending.withdrawn_local', {
            cardId: card.cardId,
            requestId: card.requestId,
            sessionId: card.sessionId,
          });
          continue;
        }
        if (keepKeys.has(String(card.sessionId || '') + '|' + String(card.requestId || ''))) continue;
        await questionnaires.close(card.cardId);
        broadcast('questionnaire-closed', { cardId: card.cardId });
        logger.info?.('bunny_ball.host_pending.withdrawn', {
          cardId: card.cardId,
          requestId: card.requestId,
          sessionId: card.sessionId,
        });
      }
      // ⚠️ **没有可答的，也不代表浮窗上的卡都该留着**（2026-11-26 补）：
      //   中继流程自己出的 host-question 卡，它的 pending 也落在宿主库里
      //   ⇒ 宿主那边被别人答掉/撤销了 ⇒ 浮窗那张也要跟着撤（否则留一张点不动的死卡）。
      await withdrawRelayCardsWhenHostSettled({ found, sessionIds });
      if (!pendings.length) return { ok: true, reason: 'no_pending' };

      // ② 宿主那边有待答问卷 ⇒ 画成浮窗里的卡（题目/选项/request id 一致）。
      //    ⚠️ **能不能代答**要两个条件同时成立：
      //       ① 这条 pending 挂在**插件自己创建的会话**上
      //          （宿主把 MiniApp Agent 的作用域锁在插件自己的会话上，主对话那种代答不了）；
      //       ② 它是该会话**最新**那条（宿主 getPending 只认最新那条，
      //          答更早的会回 REQUEST_NOT_FOUND ⇒ 点不动）。
      //    其余一律画成只读镜像 —— 宁可只读，也不给一张点不动的卡。
      let mirrored = 0;
      let lastCardId = '';
      const liveCards = questionnaires.list();
      for (const item of pendings) {
        const sid = item.sessionId;
        const records = item.records;
        const ownedSession = isOwnedSession(sid, owned);
        for (let index = 0; index < records.length; index += 1) {
          const record = records[index];
          if (!record) continue;
          // ⚠️ **本地账本命中 ⇒ 不再镜像**（方案 A：已答过的卡不回到待答区）。
          //   宿主那条永远销不掉账 ⇒ 不靠它判「答过没答过」，靠本地账本。
          const recordRequestId = String(record?.requestId || '');
          if (recordRequestId && withdrawn.has(recordRequestId)) {
            logger.info?.('bunny_ball.host_pending.skipped_withdrawn', {
              requestId: recordRequestId,
              sessionId: sid,
            });
            continue;
          }
          const isLatest = index === records.length - 1;
          // ⚠️ **能不能直接写回宿主库**（2026-11-26 改口径）：
          //   宿主 MiniApp Agent 网关把会话作用域锁在「插件自己创建的会话」上
          //   （宿主网关 宿主所有权校验 比对 会话记录里的插件归属字段），
          //   且宿主 getPending 只认「该会话最新那条」⇒ 这两条同时成立才写得进去。
          const hostWritable = ownedSession && isLatest;
          // ⚠️ **能不能在浮窗里点**是另一个维度（2026-11-26 改）：
          //   宿主主对话那张卡**也能点** —— 点完走「转投主对话」
          //   （答案作为一条消息回灌主对话，宿主那一轮真的继续跑）。
          //   ⇒ 只有**真的无处可投**（既不是目标会话、也不是插件自有会话）才只读。
          const canForward = sid === String(sessionId || '') || ownedSession;
          const readonly = !canForward;
          const readonlyReason = readonly
            ? 'no-target'
            : (hostWritable ? '' : (ownedSession ? 'not-latest' : 'host-conversation'));
          const card = normalizeHostPendingQuestion(record, {
            readonly,
            readonlyReason,
            hostWritable,
            // ⚠️ **带上对话标题**（2026-11-27 兜底）：用户要知道去哪条对话点那张原卡。
            sessionTitle: sessionTitles.get(String(sid)) || '',
          });
          if (!card) continue;
          // ⚠️ **同一道题只画一张卡**（2026-11-26）：中继「先问后转」那套流程自己就会出
          //   一张 host-question 卡（它还管着「把答案转发进主对话」这一步）
          //   ⇒ 镜像腿**不重复画**（两张同题卡会把用户绕晕）。
          const foreign = liveCards.find(
            (old) => old.requestId === card.requestId
              && old.kind !== CARD_KIND_HOST_PENDING && old.kind !== CARD_KIND_HOST_READONLY
          );
          if (foreign) {
            logger.info?.('bunny_ball.host_pending.deduped', {
              requestId: card.requestId,
              kind: foreign.kind,
              cardId: foreign.cardId,
            });
            continue;
          }
          // ⚠️⚠️ **同一道题只留一张卡面，而且留「能点」的那张**（2026-11-27 · 老板要求）：
          //   同一张宿主卡可能被两个会话各镜像一次 ⇒ 画出两张同名卡（实机：两张「宿主问卷卡实测」）。
          //   ⇒ 这里先看**已经挂着的同 requestId 卡**：它能点、而这张只读 ⇒ **这张不画**。
          const sameRequestCards = questionnaires.list()
            .filter((old) => String(old?.requestId || '') === String(card.requestId || ''));
          const answerableTwin = sameRequestCards.find((old) => old.readonly === false && card.readonly === true);
          if (answerableTwin) {
            logger.info?.('bunny_ball.host_pending.dedup_skipped', {
              requestId: card.requestId,
              kept: answerableTwin.cardId,
              skipped: card.cardId,
              reason: 'answerable-twin',
            });
            continue;
          }
          const already = liveCards.find(
            (old) => old.requestId === card.requestId
              && (old.kind === CARD_KIND_HOST_PENDING || old.kind === CARD_KIND_HOST_READONLY)
          );
          if (already) {
            // ⚠️ **已转投过的卡不许重画**（2026-11-26 改）：
            //   重画会用新算出来的卡覆盖旧的 ⇒ delivered 标记被冲掉
            //   ⇒ 用户能重复提交 ⇒ 同一条答案被转投两次。
            if (already.delivered === true) continue;
            // ⚠️ **P0（2026-11-26）**：**投递中**的卡也不许被重画
            //   ⇒ 否则镜像腿一换状态就把这张卡撤了重发 ⇒ 正在投的那条答案丢了。
            if (already.deliveryPending === true) continue;
            // ⚠️ **可写回性变了**（比如宿主把会话归属改了 / 同一会话出现了更新的一条）
            //   ⇒ 重画这张卡，别留一张错状态的。
            if (already.readonly === card.readonly
              && String(already.readonlyReason || '') === String(card.readonlyReason || '')) continue;
            await questionnaires.close(already.cardId);
            broadcast('questionnaire-closed', { cardId: already.cardId });
          }
          // ⚠️⚠️ **同一个 requestId 只留一张卡面**（2026-11-27 · 老板要求）：
          //   镜像腿 + 中继腿可能各出一张同题卡 ⇒ 待答区出现「两张同名卡」，
          //   用户在 1/2、2/2 之间反复翻（实机：两张「宿主问卷卡实测」）。
          //   ⇒ 这里把**同 requestId 的其它卡**全撤掉，只留这一张。
          for (const dup of questionnaires.list()) {
            if (String(dup?.requestId || '') !== String(card.requestId || '')) continue;
            if (String(dup?.cardId || '') === String(card.cardId || '')) continue;
            await questionnaires.close(dup.cardId);
            broadcast('questionnaire-closed', { cardId: dup.cardId });
            logger.info?.('bunny_ball.host_pending.dedup_card', {
              requestId: card.requestId,
              dropped: dup.cardId,
              kept: card.cardId,
            });
          }
          // ⚠️⚠️ **已转投过的卡，重画时必须继承「已转投」**（2026-11-27 · 老板裁定）：
          //   账本按 requestId 记 ⇒ 重画换了一张新卡，也不会把它变回「可再投」。
          const priorRelay = relayedRequestOf(card.requestId);
          // ⚠️ **同一次点选已经记进时间线了**（2026-11-27 · 方案 A 配套）：
          //   卡按方案 A 撤掉后，镜像腿在投递失败时又把它挂回来（**新卡**）
          //   ⇒ 不继承这个标记的话，重投会把**同一次选择**再记一遍时间线。
          if (priorRelay) {
            card.selectionMirrored = true;
          }
          if (priorRelay && priorRelay.state === 'delivered') {
            card.delivered = true;
            card.deliveredAt = Number(priorRelay.at || 0);
            card.delivery = priorRelay.delivery || card.delivery || null;
            card.deliveryPending = false;
            card.deliveryError = '';
          }
          await publishQuestionnaire(card);
          mirrored += 1;
          lastCardId = card.cardId;
          logger.info?.('bunny_ball.host_pending.mirrored', {
            cardId: card.cardId,
            requestId: card.requestId,
            sessionId: card.sessionId,
            readonly: card.readonly,
            readonlyReason: card.readonlyReason,
          });
        }
      }
      return { ok: true, reason: mirrored ? 'mirrored' : 'unchanged', cardId: lastCardId };
    } catch (error) {
      const reason = describeError(error);
      logger.warn?.('bunny_ball.host_pending.sync_failed', { reason });
      return { ok: false, reason };
    }
  }

  /**
   * 「先问后转」——让中继在自己的会话里用 ask_user 问用户。
   *
   * ⚠️ **这一步不投递**：产出的是**一张问卷**（宿主 pendingQuestion）。
   *   等用户在浮窗里点完，才由 answerQuestionnaire 把答案送进主对话。
   *
   * @param {string} text 用户在小球里打的那句话
   * @returns {Promise<{ok: boolean, card?: any, target?: any, error?: string, reason?: string}>}
   */
  async function startAskFlow(text) {
    const original = String(text ?? '').trim();
    const detected = detectAskRequest(original);
    const body = detected.isAsk ? detected.body : original;
    if (!body) return { ok: false, error: 'empty_text' };
    // ⚠️ **时间线记用户原话**（带前缀那条）：这条路只有这一处记 ⇒ 不会记两遍。
    const userMessage = await mirror.append('user', original, { origin: 'ball' });
    broadcast('mirror', { message: userMessage });
    // ⚠️ **必须带 hostHome**（2026-11-26 实测踩到）：
    //   不带 ⇒ discover 的「宿主库反查」那条腿被跳过 ⇒ 自动发现只能靠 agent.sessions()
    //   ⇒ 而用户的 Bunny 会话在宿主里是 visibility=hidden（宿主查询层默认排除）
    //   ⇒ 这一步直接报「本机的 bunny 助手还没有会话」⇒ 「/问」这条路整个不可用。
    const target = await resolveTargetSession({
      context,
      state,
      mirror,
      hostHome: await getHomeDir(),
      dataDir,
    });
    if (!target.sessionId) {
      return { ok: false, error: 'no_target', reason: target.reason || '没有定出目标会话' };
    }
    let run = null;
    try {
      run = await relayAskTurn({
        context,
        state,
        text: body,
        targetSessionId: target.sessionId,
        signal: context.signal,
        timeoutMs: 60000,
      });
    } catch (error) {
      return { ok: false, error: describeError(error) };
    }
    const pending = run?.pendingQuestion ?? null;
    if (!pending) {
      // ⚠️ **中继没真的问 ⇒ 如实说**：不假装有卡（宁可不发，也不给用户一张点不动的卡）。
      logger.warn?.('bunny_ball.questionnaire.not_asked', {
        targetSessionId: target.sessionId,
        reason: run?.error || ('relay_status=' + (run?.status ?? '')),
      });
      return {
        ok: false,
        error: 'no_question',
        reason: run?.error || ('relay_status=' + (run?.status ?? '')),
        text: run?.text ?? '',
      };
    }
    const card = normalizeHostQuestion(pending, {
      sessionId: run.sessionId,
      source: 'relay',
      targetSessionId: target.sessionId,
    });
    if (!card) return { ok: false, error: 'bad_question' };
    // ⚠️ **镜像腿可能先一步画了同一道题**（镜像每 2.5 秒轮询一次，中继这轮可能慢一点）
    //   ⇒ 这里把镜像那张撤掉，只留本流程自己的卡
    //   （它多管一步「把答案转发进主对话」，功能更全）。
    for (const old of questionnaires.list()) {
      if (old.requestId !== card.requestId) continue;
      if (old.kind !== CARD_KIND_HOST_PENDING && old.kind !== CARD_KIND_HOST_READONLY) continue;
      await questionnaires.close(old.cardId);
      broadcast('questionnaire-closed', { cardId: old.cardId });
      logger.info?.('bunny_ball.host_pending.replaced_by_relay_card', {
        cardId: old.cardId,
        requestId: card.requestId,
      });
    }
    await publishQuestionnaire(card);
    // 时间线上留一句（卡片本体另画在卡片区）
    const first = String(card.steps?.[0]?.question || '');
    const message = await mirror.append(
      'bunny',
      first ? '需要你选一个：' + first : '需要你选一个。',
      { origin: 'main', delivery: { mode: 'ask-card', sessionId: target.sessionId, turnId: '' } }
    );
    broadcast('mirror', { message });
    return { ok: true, card, target, turnId: run.turnId };
  }

  /**
   * 小球自己发一张卡（MCP bunny_ball_ask）——答案在本进程里解析。
   *
   * @param {{question?: string, options?: any[], title?: string, timeoutMs?: number, source?: string}} input
   * @returns {Promise<{ok: boolean, answers?: any[], text?: string, cardId?: string, error?: string}>}
   */
  async function askInBall(input) {
    const card = normalizeLocalQuestion(
      {
        question: input?.question,
        options: input?.options,
        title: input?.title,
        timeoutMs: input?.timeoutMs,
      },
      { source: input?.source || 'mcp' }
    );
    if (!card) return { ok: false, error: 'bad_question' };
    // ⚠️ **先定「答案回哪儿」**（2026-11-26）：发卡即返回之后，
    //   答案不再跟着那次 MCP 调用的返回值走 ⇒ 必须把发起会话记在卡上。
    const target = await resolveAnswerTarget(input);
    card.originSessionId = target.sessionId;
    card.originSource = target.source;
    await publishQuestionnaire(card);
    // ⚠️ **不再等用户点选**（2026-11-26）：
    //   宿主对 MCP 调用有 **30 秒硬超时**（servers.mcp.json 里就写着 timeout: 30000，
    //   主对话与任务会话一视同仁）⇒ 等下去 = 用户点得慢就**必然丢答案**（卡在、答案丢）。
    //   现在发卡即返回；用户点完由 answerQuestionnaire 走**独立回灌通道**送回发起会话。
    logger.info?.('bunny_ball.questionnaire.asked', {
      cardId: card.cardId,
      originSessionId: card.originSessionId,
      originSource: card.originSource,
      expiresAt: card.expiresAt,
    });
    return {
      ok: true,
      card,
      cardId: card.cardId,
      title: card.title,
      expiresAt: card.expiresAt,
      waitMode: card.waitMode,
      originSessionId: card.originSessionId,
      originSource: card.originSource,
    };
  }

  /**
   * 定出「答案要回到哪个会话」。
   *
   * ⚠️ **优先级**（认不到就说认不到，绝不猜）：
   *   ① MCP 请求里认出的调用方 > ② 工具参数里显式传的 > ③ 当前投递目标 > ④ 自动发现。
   *   猜错的后果是把答案投进**别人的**会话 ⇒ 比不投更糟。
   *
   * @param {any} input
   * @returns {Promise<{sessionId: string, source: string}>}
   */
  async function resolveAnswerTarget(input) {
    const detected = String(input?.originSessionId ?? '').trim();
    if (detected) return { sessionId: detected, source: 'mcp-request' };
    const explicit = String(input?.sessionId ?? '').trim();
    if (explicit) return { sessionId: explicit, source: 'tool-param' };
    const pinned = String(state?.data?.targetSessionId ?? '').trim();
    if (pinned) return { sessionId: pinned, source: 'pinned' };
    try {
      const auto = await resolveTargetSession({
        context,
        state,
        mirror,
        forceAuto: true,
        hostHome: await getHomeDir(),
        dataDir,
      });
      if (auto?.sessionId) return { sessionId: auto.sessionId, source: 'auto' };
    } catch (error) {
      logger.warn?.('bunny_ball.answer.target_auto_failed', { reason: describeError(error) });
    }
    return { sessionId: '', source: 'none' };
  }

  /** @type {Map<string, Promise<any>>} 在途的答案回灌（便于观测，不阻塞 HTTP）。 */
  const pendingAnswerDeliveries = new Map();

  /**
   * 把答案**独立**送回发起会话。
   *
   * ⚠️ **为什么不 await**：这次回灌跟任何 MCP 调用都无关（那个调用早被 30 秒掐断了），
   *   不该让浮窗的提交请求等它（中继那一轮实测要好几秒）⇒ 后台发，前台立刻撤卡。
   *
   * @param {{card: any, text: string}} params
   * @returns {{scheduled: boolean, originSessionId: string}}
   */
  function scheduleAnswerDelivery({ card, text, onResult }) {
    const cardId = String(card?.cardId || '');
    const originSessionId = String(card?.originSessionId || '');
    const promise = deliverAnswerToSession({
      context,
      state,
      text,
      originSessionId,
      cardId,
      logger,
    })
      .then(async (result) => {
        await state.setLastAnswerDelivery({ ...result, cardId });
        return result;
      })
      .catch((error) => {
        const reason = describeError(error);
        logger.warn?.('bunny_ball.answer.delivery_failed', { cardId, reason });
        return {
          ok: false,
          mode: 'failed',
          sessionId: originSessionId,
          turnId: '',
          relaySessionId: '',
          message: '',
          error: reason,
        };
      })
      .then(async (result) => {
        // ⚠️⚠️ **投递结果必须回写到卡片**（2026-11-26 实机 P0）：
        //   旧版「排完程就置 card.delivered = true」⇒ 投递失败（中继会话忙 / 轮次失败）时
        //   这张卡被「已转投不许重投」的守卫**永久锁死** ⇒ 答案静默丢失、界面零提示、还点不动。
        //   ⇒ 真投出去了才置 delivered；失败 ⇒ 回滚成可重投 + 浮窗可见失败提示。
        if (typeof onResult === 'function') {
          try {
            await onResult(result);
          } catch (error) {
            logger.warn?.('bunny_ball.answer.delivery_result_writeback_failed', {
              cardId,
              reason: describeError(error),
            });
          }
        }
        return result;
      });
    pendingAnswerDeliveries.set(cardId, promise);
    promise.finally(() => pendingAnswerDeliveries.delete(cardId));
    return { scheduled: true, originSessionId };
  }

  /**
   * 把「答案投递的结果」写回那张卡，并告诉浮窗。
   *
   * ⚠️⚠️ **这是 P0 的核心（2026-11-26 实机）**：
   *   投递是**后台**跑的（不阻塞提交请求）⇒ 结果是**事后**才有的。
   *   旧版在「刚排完程」时就置 `card.delivered = true` —— 那是**假成功**：
   *   中继会话忙（中继会话一轮只能有一个 run）/ Agent 轮次失败时，
   *   答案**根本没送出去**，可卡片已经标成「已转投」⇒
   *     ① 用户看不到任何失败提示；② 「已转投不许重投」的守卫把卡锁死 ⇒ 没法重投。
   *   ⇒ 现在：**真投出去了才置 delivered**；失败 ⇒ 回滚成「可重投」
   *     + 浮窗里看得见的失败提示（附原始原因）。
   *
   * @param {string} cardId
   * @param {any} result deliverAnswerToSession 的结果
   * @returns {Promise<any|null>} 写回后的卡
   */
  async function applyAnswerDeliveryOutcome(cardId, result, requestId = '') {
    const live = questionnaires.get(cardId);
    const ok = result?.ok === true;
    // ⚠️⚠️ **方案 A：提交即撤 ⇒ 结果回来时这张卡已经撤了**（2026-11-27）
    //   ⇒ **不许再把它挂回待答区**：
    //     · 挂回去 ⇒ 用户看到一张还带着「上次失败原因」的旧卡；
    //     · 而且会跟镜像腿抢（谁后写谁赢）⇒ 卡面状态随机。
    //   ⇒ 这里只落日志 + 把失败写进时间线；卡由镜像腿按账本决定要不要还回来。
    if (requestId && withdrawn.has(requestId)) {
      await questionnaires.close(cardId);
      if (!ok) {
        // ⚠️⚠️ **内部明细不进界面**（2026-11-28 · izzy 现场 bug 修）：
        //   原来把宿主的原始报错直接写进时间线 ⇒ 浮窗里露出内部协议与错误体。
        //   ⇒ 这里只写人话；原始原因只进日志（下面那条 logger.warn）。
        // ⚠️ **原始原因只进日志**（不进界面）。
        const reason = String(result?.error || '未知原因');
        const issue = classifyDeliveryAttempts([
          { strategy: 'agent-peer-relay', error: String(result?.error || '') },
        ]);
        const message = await mirror.append(
          'bunny',
          '答案没送出去。' + issue.title + ' ' + issue.action,
          { origin: 'main', delivery: { mode: 'failed', sessionId: '', turnId: '', issue: issue } }
        );
        broadcast('mirror', { message });
        logger.warn?.('bunny_ball.answer.delivery_failed_withdrawn', {
          cardId,
          requestId,
          reason,
          mode: String(result?.mode || ''),
        });
      } else {
        logger.info?.('bunny_ball.answer.delivery_ok_withdrawn', {
          cardId,
          requestId,
          mode: String(result?.mode || ''),
          turnId: String(result?.turnId || ''),
        });
      }
      return null;
    }
    if (!live) {
      // ⚠️⚠️ **卡已经撤了**（2026-11-27 · 老板方案 A：提交即撤）⇒ 结果照样要落地：
      //   · 失败 ⇒ 失败提示必须看得见（**不能静默丢答案**），
      //     并把账本里那条摘掉（见 onResult）⇒ 镜像腿下一轮会把卡还回来 ⇒ 用户能重投；
      //   · 成功 ⇒ 记一条日志即可（卡已经不在待答区了）。
      if (!ok) {
        // ⚠️⚠️ **内部明细不进界面**（2026-11-28 · izzy 现场 bug 修）：
        //   原来把宿主的原始报错直接写进时间线 ⇒ 浮窗里露出内部协议与错误体。
        //   ⇒ 这里只写人话；原始原因只进日志（下面那条 logger.warn）。
        // ⚠️ **原始原因只进日志**（不进界面）。
        const reason = String(result?.error || '未知原因');
        const issue = classifyDeliveryAttempts([
          { strategy: 'agent-peer-relay', error: String(result?.error || '') },
        ]);
        const message = await mirror.append(
          'bunny',
          '答案没送出去。' + issue.title + ' ' + issue.action,
          { origin: 'main', delivery: { mode: 'failed', sessionId: '', turnId: '', issue: issue } }
        );
        broadcast('mirror', { message });
        logger.warn?.('bunny_ball.answer.delivery_failed_card', {
          cardId,
          requestId,
          reason,
          mode: String(result?.mode || ''),
        });
      } else {
        logger.info?.('bunny_ball.answer.delivery_ok_card', {
          cardId,
          requestId,
          mode: String(result?.mode || ''),
          turnId: String(result?.turnId || ''),
        });
      }
      return null;
    }
    live.deliveryPending = false;
    live.delivered = ok;
    live.deliveredAt = ok ? Date.now() : 0;
    live.delivery = {
      ...(result || {}),
      scheduled: true,
      originSessionId: String(live.originSessionId || ''),
    };
    // ⚠️ **失败原因要留着**：浮窗靠它显示「为什么没送出去 + 接下来能做什么」。
    live.deliveryError = ok ? '' : String(result?.error || '未知原因');
    live.deliveryFailedAt = ok ? 0 : Date.now();
    await questionnaires.add(live);
    broadcast('questionnaire', { card: live });
    if (!ok) {
      // ⚠️ **失败必须在浮窗里看得见**（否则就是「静默丢答案」）。
      // ⚠️⚠️ **但只说人话**（2026-11-28 · izzy 现场 bug 修）：
      //   原始错误串**不进界面**（里面是内部策略名与宿主错误体）⇒ 只进日志。
      const issue = classifyDeliveryAttempts([
        { strategy: 'agent-peer-relay', error: String(live.deliveryError || '') },
      ]);
      const message = await mirror.append(
        'bunny',
        '答案没送出去。' + issue.title + ' ' + issue.action,
        { origin: 'main', delivery: { mode: 'failed', sessionId: '', turnId: '', issue: issue } }
      );
      broadcast('mirror', { message });
      logger.warn?.('bunny_ball.answer.delivery_failed_card', {
        cardId,
        reason: live.deliveryError,
        mode: String(result?.mode || ''),
      });
    } else {
      logger.info?.('bunny_ball.answer.delivery_ok_card', {
        cardId,
        mode: String(result?.mode || ''),
        turnId: String(result?.turnId || ''),
      });
    }
    return live;
  }

  /**
   * 用户在浮窗里点完了 ⇒ 把答案送回它该去的地方。
   *
   * ⚠️ **两种卡两条路**：
   *   · local（小球自己发的）⇒ 解析本进程里等着的那个人；
   *   · host（中继会话里的宿主问卷）⇒ 走宿主那条链（context.agent.answer），
   *     答案因此回到**中继会话**，中继再把它转发给 Bunny 主对话。
   *
   * @param {string} cardId
   * @param {Record<string, any>} selection
   * @returns {Promise<any>}
   */
  async function answerQuestionnaire(cardId, selection) {
    const card = questionnaires.get(cardId);
    if (!card) return { ok: false, error: 'no_card' };
    const answers = buildAnswers(card, selection || {});
    const text = describeAnswers(card, answers);

    // ⚠️ **宿主主对话那条待答问卷的镜像卡**（2026-11-26）：
    //   两条路，先直后转：
    //   ① **直接写回宿主那条 pending**（最干净的路）：
    //      `context.agent.answer({ sessionId, requestId, answers })` 带的是
    //      **宿主挂起这条问卷的那个会话 id**（不是中继会话）。
    //      ⚠️ **实测会被宿主挡下来**（2026-11-26 真机）：宿主把 MiniApp Agent 的
    //      会话作用域锁在「**插件自己拥有的会话**」上 ——
    //      `宿主网关` 的 `宿主所有权校验` → `宿主所有权校验` 比对
    //      `bound.getOwner(sessionId)`（= `会话记录里的插件归属字段`），
    //      宿主主对话那条会话**没有**这个字段 ⇒ 必回 `SESSION_NOT_FOUND`。
    //      ⇒ 这条路**留着**：万一宿主哪天放开，这里就是最干净的写法。
    //   ② **兜底：转投**（把选择作为一条消息送进主对话，走中继会话 → session_send）。
    //      ⚠️ 宿主那张**原卡不会被真的答掉**（写不进去）⇒ 卡面/回执都写清楚。
    if (card.kind === CARD_KIND_HOST_PENDING || card.kind === CARD_KIND_HOST_READONLY) {
      const hostSessionId = String(card.sessionId || '');
      const hostRequestId = String(card.requestId || '');
      if (!hostSessionId || !hostRequestId) return { ok: false, error: 'bad_card' };
      // ⚠️ **真·只读不许作答**（2026-11-26 改口径）：
      //   现在只读只剩一种情形 —— **连转投目标都没有**（既不是目标会话、也不是插件自有会话）
      //   ⇒ 点了也送不出去 ⇒ 宁可如实拒掉，也不给用户一个点了没反应的东西。
      //   ⚠️ **宿主主对话那张卡不再走这条拒**（它能转投 ⇒ 能点）。
      if (card.readonly) {
        return {
          ok: false,
          error: 'readonly_card',
          note: '这张卡没有可送回的目标会话 —— 在主对话里作答才有效果',
        };
      }
      // 同一张卡不许重复投（点第二次就直接回报，不重复发消息）。
      // ⚠️⚠️ **只有真投出去了才算「已转投」**（2026-11-26 实机 P0 修复）：
      //   旧版在「刚排完程」时就置 delivered=true ⇒ 投递失败（中继会话忙 / 轮次失败）
      //   时这张卡被这个守卫**永久锁死** ⇒ 答案静默丢失、界面零提示、还点不动。
      if (card.delivered) {
        return { ok: true, kind: 'host-pending', mode: 'already-delivered', answers, text, delivery: card.delivery || null };
      }
      // ⚠️ **正在投的别再排一次**（P0）：并发的两次投递会撞同一个中继会话
      //   ⇒ 宿主回 session_busy ⇒ 又一条答案静默丢失。
      if (card.deliveryPending) {
        return {
          ok: true,
          kind: 'host-pending',
          mode: 'delivery-pending',
          answers,
          text,
          delivery: card.delivery || null,
          pending: true,
          note: '这一条正在投递中，等它回来',
        };
      }
      // ⚠️⚠️ **同一张宿主卡不许重复转投**（2026-11-27 · 老板裁定）：
      //   账本按 requestId 记 ⇒ 跨「重画换卡」「运行时重启」都认。
      //   ⚠️ **投递失败过的不拦**（2026-11-26 P0：失败要能重投）⇒ 只拦
      //   「已投出去」和「正在投」两种。
      const priorRelay = relayedRequestOf(hostRequestId);
      if (priorRelay && (priorRelay.state === 'delivered' || priorRelay.state === 'pending')) {
        return {
          ok: true,
          kind: 'host-pending',
          mode: 'already-delivered',
          answers,
          text,
          delivery: priorRelay.delivery || card.delivery || null,
          pending: true,
          note: '这张卡已经转投过一次了，不重复转投（要再答一次，请在主对话里点那张原卡）',
        };
      }
      // 时间线上先记用户的点选
      // ⚠️ **重投时别记第二遍**（P0）：同一次选择重投一次 ⇒ 时间线上不该出现两条一样的。
      if (!card.selectionMirrored) {
        const hostMessage = await mirror.append('user', text, { origin: 'ball' });
        broadcast('mirror', { message: hostMessage });
        card.selectionMirrored = true;
      }

      // ① 先试直接写回宿主库
      // ⚠️ **只在宿主真能写回时才试**（2026-11-26 改）：
      //   宿主会话 / 非最新那条 ⇒ 宿主 MiniApp Agent 网关必回
      //   SESSION_NOT_FOUND / REQUEST_NOT_FOUND（宿主侧还会刷 WARN 日志）
      //   ⇒ 不试，直接走转投；**这条路留着**：宿主哪天放开作用域，这里就是最干净的写法。
      let direct = { ok: false, error: 'host_not_writable' };
      if (card.hostWritable === true && context.agent && typeof context.agent.answer === 'function') {
        try {
          const result = await context.agent.answer({
            sessionId: hostSessionId,
            requestId: hostRequestId,
            answers,
          });
          direct = { ok: true, error: '', result };
        } catch (error) {
          direct = { ok: false, error: describeError(error) };
          logger.info?.('bunny_ball.questionnaire.host_pending_direct_failed', {
            cardId: card.cardId,
            requestId: hostRequestId,
            reason: direct.error,
          });
        }
      }
      if (direct.ok) {
        await questionnaires.close(card.cardId);
        broadcast('questionnaire-closed', { cardId: card.cardId });
        logger.info?.('bunny_ball.questionnaire.host_pending_answered', {
          cardId: card.cardId,
          requestId: hostRequestId,
          sessionId: hostSessionId,
        });
        return {
          ok: true,
          kind: 'host-pending',
          mode: 'direct',
          answers,
          text,
          result: {
            status: String(direct.result?.status ?? ''),
            turnId: String(direct.result?.turnId ?? ''),
          },
        };
      }

      // ② 兜底：转投主对话（作为一条消息）
      // ⚠️ **变量名另起一个**：自检 [76] 的负向判据靠「独立回灌那行在源码里只出现一次」
      //   来证明判据不是恒真的 ⇒ 这里若同名同形，那条判据就废了。
      const forwardDelivery = scheduleAnswerDelivery({
        card: { ...card, originSessionId: hostSessionId },
        text: '用户在浮窗镜像卡里选了：' + text,
        // ⚠️ **结果回写**：投递真的成功了才置 delivered（见 applyAnswerDeliveryOutcome）。
        onResult: async (result) => {
          // ⚠️ **账本跟着结果走**（2026-11-27）：真投出去了 ⇒ 记 delivered；
          //   失败 ⇒ 记 failed（**仍允许重投**，别把 P0 的重试能力打死）。
          await noteRelayedRequest(hostRequestId, {
            state: result?.ok === true ? 'delivered' : 'failed',
            delivered: result?.ok === true,
            delivery: result || null,
            text,
            at: Date.now(),
          });
          // ⚠️⚠️ **先落结果，再摘账本**（方案 A 的配套）：
          //   · 结果回来时卡已经撤了 ⇒ 结果只落进时间线 + 日志（applyAnswerDeliveryOutcome 认账本）；
          //   · 账本一摘 ⇒ 镜像腿下一轮才把这张卡**干净地**还回来（不带旧失败原因）⇒ 用户还能重投。
          const applied = await applyAnswerDeliveryOutcome(card.cardId, result, hostRequestId);
          if (!(result && result.ok === true)) {
            await withdrawn.unmark(hostRequestId);
            logger.warn?.('bunny_ball.questionnaire.host_pending_unwithdrawn', {
              requestId: hostRequestId,
              reason: String(result?.error || 'unknown'),
            });
          }
          return applied;
        },
      });
      // ⚠️ **记住这次答了什么**（2026-11-27 兜底）：兜底按钮「带答案回主对话」
      //   要把这段答案复制到剪贴板 ⇒ 得把它留在卡上（卡不撤 ⇒ 留得住）。
      card.answeredText = String(text || '');
      // ⚠️⚠️ **方案 A（2026-11-27 · 老板拍板）：提交后立刻从待答区撤掉**。
      //   旧口径「卡不撤，等宿主那条被答掉/过期后镜像腿自动撤」⇒ 宿主那边销不掉账
      //   （answered_at 恒为 NULL、status 一直停在 pending）⇒ 这张卡永远挂在待答区
      //   ⇒ 用户明明已经答过，浮窗还在等他再答一次（实机：两张 11-26 的老卡）。
      //   ⇒ 现在：提交即撤 + **requestId 记进本地持久账本**
      //     ⇒ 重开 miniapp / 运行时重启，镜像腿按 requestId 命中账本 ⇒ 跳过，不再冒出来。
      // ⚠️⚠️ **此刻还不能置 delivered**（2026-11-26 实机 P0）：
      //   投递是后台跑的、结果还没回来 ⇒ 现在置位就是**假成功**
      //   （投递失败时这张卡会被锁死 ⇒ 答案静默丢失且无法重投）。
      card.delivered = false;
      card.deliveredAt = 0;
      card.deliveryPending = true;
      card.deliveryError = '';
      card.delivery = forwardDelivery;
      card.originSessionId = hostSessionId;
      // ⚠️⚠️ **先记账再排队**（2026-11-27）：并发两次提交也只会投一次。
      await noteRelayedRequest(hostRequestId, {
        state: 'pending',
        delivered: false,
        text,
        delivery: forwardDelivery,
        at: Date.now(),
      });
      // ⚠️⚠️ **提交即撤（方案 A）**：卡面撤掉 + 本地账本记一笔。
      await withdrawn.mark(hostRequestId, {
        reason: 'answered-in-float-window',
        at: Date.now(),
        sessionId: hostSessionId,
        title: String(card.title || ''),
      });
      await questionnaires.close(card.cardId);
      broadcast('questionnaire-closed', { cardId: card.cardId });
      logger.info?.('bunny_ball.questionnaire.host_pending_withdrawn', {
        cardId: card.cardId,
        requestId: hostRequestId,
        sessionId: hostSessionId,
      });
      logger.info?.('bunny_ball.questionnaire.host_pending_forwarded', {
        cardId: card.cardId,
        requestId: hostRequestId,
        sessionId: hostSessionId,
        directError: direct.error,
        scheduled: forwardDelivery.scheduled === true,
      });
      return {
        ok: true,
        kind: 'host-pending',
        mode: 'forwarded',
        answers,
        text,
        delivery: forwardDelivery,
        directError: direct.error,
        pending: true,
        note: '答案已转投主对话；对话里那张原卡仍需在对话里点一次，才会变成已作答',
      };
    }

    if (card.kind === CARD_KIND_LOCAL) {
      // 兼容：万一还有人在等这张卡（老版本留下的等待者）⇒ 把它叫醒。
      questionnaires.resolve(card.cardId, answers);
      // ① 时间线记一笔（浮窗里看得到用户选了什么）
      // ⚠️ **重投时别记第二遍**（P0）：同一次选择重投一次 ⇒ 时间线上不该出现两条一样的。
      if (!card.selectionMirrored) {
        const message = await mirror.append('user', text, { origin: 'ball' });
        broadcast('mirror', { message });
        card.selectionMirrored = true;
      }
      // ② **独立回灌**：答案不跟着那次 MCP 调用的返回值走（它早被 30 秒掐断了），
      //    走 answer-delivery.mjs 的中继通道送回**发起这次调用的那个会话**。
      // ⚠️⚠️ **P0：不立刻撤卡**（2026-11-26）：
      //   撤了就看不到「没送出去」，用户也没法重投 ⇒ 改成
      //   **投递成功才撤**；失败 ⇒ 卡留着（带失败提示 + 重试入口）。
      const delivery = scheduleAnswerDelivery({
        card,
        text,
        onResult: async (result) => {
          await applyAnswerDeliveryOutcome(card.cardId, result);
          if (result?.ok === true) {
            await questionnaires.close(card.cardId);
            broadcast('questionnaire-closed', { cardId: card.cardId });
          }
        },
      });
      card.delivered = false;
      card.deliveredAt = 0;
      card.deliveryPending = true;
      card.deliveryError = '';
      await questionnaires.add(card);
      broadcast('questionnaire', { card });
      return { ok: true, kind: 'local', answers, text, delivery, pending: true };
    }

    const sessionId = String(card.sessionId || '');
    const requestId = String(card.requestId || '');
    if (!sessionId || !requestId) return { ok: false, error: 'bad_card' };
    if (!context.agent || typeof context.agent.answer !== 'function') {
      return { ok: false, error: 'no_answer_api' };
    }
    // 时间线上先记用户的点选（答案真送出去了才不撤）
    const message = await mirror.append('user', text, { origin: 'ball' });
    broadcast('mirror', { message });

    let result = null;
    try {
      result = await context.agent.answer({ sessionId, requestId, answers });
    } catch (error) {
      const reason = describeError(error);
      logger.warn?.('bunny_ball.questionnaire.answer_failed', { cardId: card.cardId, reason });
      await questionnaires.close(card.cardId);
      broadcast('questionnaire-closed', { cardId: card.cardId });
      return { ok: false, error: reason };
    }

    const report = parseRelayReport(String(result?.text ?? ''));
    const targetSessionId = String(card.targetSessionId || state.data.targetSessionId || '');
    let forwarded = false;
    if (report.sentTurnId) {
      // ✅ 中继把答案送进主对话了 ⇒ 顺手把那边的回复收回来。
      forwarded = true;
      pendingReclaims.set(targetSessionId, { turnId: report.sentTurnId, text });
      const timer = setTimeout(() => triggerReclaim(targetSessionId, report.sentTurnId, 'delayed'), 9000);
      if (typeof timer.unref === 'function') timer.unref();
    } else {
      // ⚠️ **中继没转出去 ⇒ 小球自己补投一次**：
      //   答案**必须**回到 Bunny 主对话（这是这条链路的全部意义）。
      const out = await deliver({
        context,
        state,
        mirror,
        text: '用户选择：' + text,
        signal: context.signal,
        logger,
      });
      forwarded = out.ok === true;
      if (out.ok && out.mode === 'peer-relay') {
        pendingReclaims.set(out.sessionId, { turnId: out.turnId, text });
      }
    }
    await questionnaires.close(card.cardId);
    broadcast('questionnaire-closed', { cardId: card.cardId });
    return {
      ok: true,
      kind: 'host',
      answers,
      text,
      forwarded,
      relay: report,
      result: { status: String(result?.status ?? ''), turnId: String(result?.turnId ?? '') },
    };
  }

  /**
   * 把一条消息送出去 —— **页面和指令通道共用这一条路径**（判断只写一处）。
   *
   * @param {string} text
   * @returns {Promise<{ok: boolean, delivery: any, reply: string}>}
   */
  async function sendToTarget(text, options = {}) {
    const clean = String(text ?? '').trim();
    if (!clean) {
      return { ok: false, delivery: { ok: false, mode: 'failed', error: 'empty_text' }, reply: '' };
    }
    // 先把用户这条记进时间线（乐观显示），再投递。
    // ⚠️⚠️ **重投时不重复记时间线**（2026-11-28 · izzy 现场 bug 修）：
    //   那句话第一次投递时已经记过 ⇒ 重投再记一遍 ⇒ 用户在时间线里看到两条自己说的话。
    let userMessage = null;
    if (options.skipUserMessage !== true) {
      userMessage = await mirror.append('user', clean, { origin: 'ball' });
      broadcast('mirror', { message: userMessage });
    }
    // ⚠️ **这次投递的请求 id**（重投去重按它算 ⇒ 连点只投一次）。
    const requestId = String(options.requestId || (userMessage && userMessage.id) || '').trim();
    // 记下这次发过去的话 —— 回收时用它精确定位「是哪一轮的回复」。
    const pinned = String(effectiveTarget.sessionId || state.data.targetSessionId || '').trim();
    if (pinned) lastSentText.set(pinned, clean);

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    context.signal.addEventListener('abort', onAbort, { once: true });
    try {
      const result = await deliver({
        context,
        state,
        mirror,
        text: clean,
        signal: controller.signal,
        logger,
        // ⚠️ 自动发现要读宿主库 ⇒ 得把宿主目录给它（见 discover.mjs）。
        hostHome: await getHomeDir(),
        dataDir,
        // ⚠️ **重投时可强制重新发现目标会话**（见 /api/retry）。
        forceAuto: options.forceAuto === true,
      });
      const record = {
        ok: result.ok,
        mode: result.mode,
        sessionId: result.sessionId,
        turnId: result.turnId,
        attempts: result.attempts,
        target: result.target,
        // ⚠️ **「已送达、还在等回复」是正常状态**（2026-11-27 加）：
        //   投递被接受 ≠ 立刻拿到回复。界面要能显示「等回复中」，
        //   而不是让用户盯着一个什么都没有的窗口。
        awaitingReply: result.ok
          && (result.awaitingReply === true || result.mode === 'peer-relay'),
        // ⭐ **投递被接受即返回**（2026-11-27）：accepted 明确说「已经送出去了」。
        accepted: result.ok === true,
        // ⭐ **降级投递要显式标出来**（2026-11-26）：
        //   mode='bunny-agent-session' ⇒ 这是**另开的一条会话**，
        //   **不是**用户的主对话。degraded / degradedReason 让界面能说清这件事，
        //   气泡、状态面板、MCP 返回都读这两个字段。
        degraded: !!result.degraded,
        degradedReason: String(result.degradedReason || ''),
        // 一句话说清的失败/降级原因（别让各个界面自己去猜 attempts）。
        // ⚠️⚠️ **对外只给干净的**（2026-11-28 · izzy 现场 bug 修）：
        //   内部策略名与宿主错误体只进日志，不进用户可见文本。
        reason: result.ok ? '' : sanitizeUserText(String(result.reason || '')),
        // ⚠️ **失败原因单独拎出来**：气泡、状态面板、MCP 返回都读它
        //   （别让它们各自去猜 attempts 里哪一条是原因）。
        // ⚠️⚠️ **只给「干净的结论 + 下一步」**（2026-11-28）：
        //   内部策略名（continue-host-session / agent-peer-relay …）与宿主错误体
        //   （{"code":"TURN_FAILED",…}）**只进日志**。
        //   内部明细仍然留在 attempts 里（给日志与 MCP 诊断用），但界面不渲染它。
        error: result.ok ? '' : publicDeliveryText(result.attempts),
        // ⭐ **结构化的失败说明**（kind/title/action）⇒ 界面直接渲染，不用自己猜。
        issue: result.ok ? null : classifyDeliveryAttempts(result.attempts),
        // ⚠️ **这次没送出去的那句话**（重投要用的就是它，不许用户重打一遍）。
        failedText: result.ok ? '' : clean,
        // ⚠️ **这次投递的请求 id**（重投去重按它算 ⇒ 连点只投一次）。
        requestId,
        at: Date.now(),
        // 这次随消息带出去的附件（齿轮面板要显示「刚才发了什么」）
        attachments: (Array.isArray(options.attachments) ? options.attachments : [])
          .map((m) => ({ id: String(m?.id || ''), name: String(m?.name || ''), size: Number(m?.size) || 0, mime: String(m?.mime || ''), kind: String(m?.kind || ''), path: String(m?.path || '') })),
        // 这次随消息带出去的引用（chip 背后的真身：技能/插件 id + 宿主文本形态）
        references: (Array.isArray(options.references) ? options.references : [])
          .map((x) => ({ kind: String(x?.kind || ''), id: String(x?.id || ''), name: String(x?.name || ''), token: String(x?.token || '') })),
      };
      await state.setLastDelivery(record);
      // ⚠️⚠️ **投递状态变了 ⇒ 把状态推给页面**（2026-11-27）：
      //   「还在等回复」是**输入框那一侧的状态位**的唯一来源
      //   （标题栏那个状态词也是同一个来源）⇒ 页面不收到新状态就一直看不到它。
      //   ⚠️ 以前是靠别的广播顺带捎上的（入向探针每隔 1.5 秒广播一次）⇒ 时有时无。
      broadcast('state', await snapshot());
      // ⚠️ **回复只在这里记一次**（页面那边不再自己补一条）——
      //   否则同一条回复会出现两遍。
      //   带 turnId ⇒ 如果 Hook 的 Stop 事件已经把这条回复推进来，自动去重。
      if (result.ok && (result.mode === 'peer-relay' || result.awaitingReply === true)) {
        // 投递已经落地（消息真的进了目标会话）。回复由「回收」那一段异步取回来。
        // ⚠️ attempts/busyWaits 是**重试预算**（2026-11-27 加）——
        //   回收失败要按节奏重试，直到目标那一轮真的回完话。
        pendingReclaims.set(result.sessionId, {
          turnId: result.turnId,
          text: clean,
          attempts: 0,
          busyWaits: 0,
        });
        // 兜底：目标会话的 Stop 事件通常会触发回收；这里再排一个延迟回收，
        // 万一 Stop 没来（比如那一轮被中断），回复也能补回来。
        const timer = setTimeout(
          () => triggerReclaim(result.sessionId, result.turnId, 'delayed'),
          reclaimDelayMs()
        );
        if (typeof timer.unref === 'function') timer.unref();
      } else if (result.ok && result.text) {
        const replyMessage = await mirror.append('bunny', result.text, {
          origin: 'main',
          sessionId: result.sessionId,
          turnId: result.turnId,
          delivery: {
            mode: result.mode,
            sessionId: result.sessionId,
            turnId: result.turnId,
            // 降级标记跟着这条回复一起走 ⇒ 界面上能在这条气泡旁标出来。
            degraded: !!result.degraded,
            degradedReason: String(result.degradedReason || ''),
          },
        });
        broadcast('mirror', { message: replyMessage });
        // ⚠️ 回复当场回来了 ⇒ 「还在等回复」这个状态要撤掉。
        await noteReplyLanded(result.sessionId);
        await noteReplyArrived('reclaim');
      } else if (!result.ok) {
        // ⚠️ **失败必须说清楚是哪一步、为什么**（原来只写一句「没能投递」，
        //   用户看到的和「静默挂住」没区别）。
        // ⚠️⚠️ **时间线里那条失败说明也必须是干净的**（2026-11-28 · izzy 现场 bug 修）：
        //   原来把三条内部路径与宿主错误体原样写进时间线 ⇒ 浮窗里直接露出内部协议。
        const issue = classifyDeliveryAttempts(result.attempts);
        const why = issue.title + ' ' + issue.action;
        const timedOut = result.attempts.some(
          (item) => item.timeoutMs || /超过\s*\d+ms|超时/.test(String(item.error || ''))
        );
        const failMessage = await mirror.append(
          'bunny',
          timedOut
            ? '这次发送没拿到回执。' + (why ? why : '未知原因')
              + '（消息**可能已经送出去了** —— 先到主对话里看一眼；没收到再重发，别连发两条）'
            : '没能投递到目标会话。' + (why || '未知原因'),
          {
            origin: 'main',
            delivery: {
              mode: 'failed',
              sessionId: '',
              turnId: '',
              // ⭐ **结构化的失败说明**（界面直接渲染它，不用自己猜）。
              issue: record.issue || null,
              // ⚠️ **这次投递的请求 id**（重投去重按它算 ⇒ 连点只投一次）。
              requestId: record.requestId || '',
              // ⚠️ **这次没送出去的那句话**（重投要用的就是它，不许用户重打一遍）。
              text: clean,
            },
          }
        );
        broadcast('mirror', { message: failMessage });
      }
      broadcast('delivery', record);
      return { ok: result.ok, delivery: record, reply: result.text };
    } catch (error) {
      const reason = describeError(error);
      const record = {
        ok: false,
        mode: 'failed',
        sessionId: '',
        turnId: '',
        error: reason,
        attempts: [{ strategy: 'deliver', ok: false, error: reason }],
        at: Date.now(),
      };
      await state.setLastDelivery(record);
      broadcast('delivery', record);
      return { ok: false, delivery: record, reply: '' };
    } finally {
      context.signal.removeEventListener('abort', onAbort);
    }
  }

  // ⚠️ **MCP 的投递也走同一道权限闸门**（判断只写一处）：
  //   「主动询问」「智能授权」命中规则时，Agent 这边也拿不到"已投递"，
  //   而是拿到 needs_approval —— 小窗里会同时出现一条待确认卡片。
  const gatedDeliver = async (params) => {
    const gate = await gateDelivery({
      text: String(params?.text || ''),
      source: 'mcp',
    });
    if (!gate.allow) {
      return {
        ok: false,
        mode: 'needs-approval',
        sessionId: '',
        turnId: '',
        error: 'needs_approval',
        reason: gate.decision.reason,
        pendingId: gate.pendingId,
        attempts: [{ strategy: 'permission', ok: false, error: gate.decision.reason }],
      };
    }
    // ⚠️ **自动发现要读宿主库**（找用户自己的 Bunny 会话）⇒ 把宿主目录带进去。
    //   少了这一步，MCP 这条路会「找不到目标」——用户看到的就是「没连上」。
    return deliver({ ...params, hostHome: await getHomeDir(), dataDir });
  };

  const mcpHandler = createMcpHandler({
    // ⚠️ **主对话 Agent 也能在浮窗里发可点卡**（bunny_ball_ask）。
    setMood: (key, source) => applyMood(key, source),
    ask: (input) => askInBall(input),
    // ⚠️ **「/问 …」那条路**（bunny_ball_send 带前缀）：中继自己问，答案回到主对话。
    askRelay: (original) => startAskFlow(original),
    detectAskRequest,
    floatStatus,
    floatRelaunch: () => runSelfHealProbe({ force: true }),
    context,
    state,
    mirror,
    deliver: gatedDeliver,
    logger,
    snapshot,
    onMessage: (message) => broadcast('mirror', { message }),
  });

  // ===== 本地指令通道 =====
  // 宿主的回环端口有鉴权守卫，插件拿不到凭据 ⇒ 外部只能走这条纯文件的通道。
  const commands = new CommandBus({
    dataDir,
    logger,
    onCommand: async (command) => {
      const cmd = String(command?.cmd ?? '').trim();
      if (cmd === 'float') {
        // 「要不要常驻桌面浮窗」的开关 + 立刻自愈一次。
        const on = command.on;
        if (on === true || on === 'true' || on === 1 || on === '1') {
          await state.setFloatWindowDesired(true);
          broadcast('state', await snapshot());
          return { cmd, ok: true, desired: true };
        }
        if (on === false || on === 'false' || on === 0 || on === '0') {
          await state.setFloatWindowDesired(false);
          broadcast('state', await snapshot());
          return { cmd, ok: true, desired: false };
        }
        if (command.relaunch) {
          const probe = await runSelfHealProbe({ force: true });
          const status = await floatStatus();
          return {
            cmd,
            ok: probe.act === true,
            probe,
            status,
            // ⚠️ 插件自己请不动宿主 ⇒ 把「宿主要做的那一步」原样交出去。
            hostAction: status.hostAction,
            selfHeal: selfHealLog.slice(-5),
          };
        }
        // 不带参数就是「现在浮窗到底什么状况」。
        return { cmd, ok: true, status: await floatStatus() };
      }
      if (cmd === 'probe') {
        const target = await resolveTargetSession({ context, state, mirror });
        const probe = await probeHost({
          context,
          targetSessionId: target.sessionId,
          probeText: command.text,
          signal: context.signal,
        });
        return { cmd, target, probe };
      }
      if (cmd === 'send') {
        // 指令通道的投递同样过权限闸门（后台发的话也要先问）。
        const gate = await gateDelivery({ text: String(command.text || ''), source: 'command' });
        if (!gate.allow) {
          return {
            cmd,
            ok: false,
            mode: 'needs-approval',
            error: 'needs_approval',
            reason: gate.decision.reason,
            pendingId: gate.pendingId,
          };
        }
        const outcome = await sendToTarget(command.text);
        return { cmd, ...outcome };
      }
      if (cmd === 'position') {
        // 把球放到指定位置（桌面上的浮窗也一起挪过去）
        const x = Number(command.x);
        const y = Number(command.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          return { cmd, ok: false, error: 'bad_position' };
        }
        await state.setBall({ x, y, snap: String(command.snap || 'free') });
        const surfaces = state.data.floatWindow?.surfaces || {};
        const owner = Object.keys(surfaces).find((sid) => surfaces[sid]?.mode === 'window');
        if (owner) {
          broadcast('float-move', { ball: { x, y }, to: owner });
        }
        broadcast('state', await snapshot());
        return { cmd, ok: true, ball: state.data.ball, owner };
      }
      if (cmd === 'say') {
        const message = await mirror.append('bunny', String(command.text ?? ''), { origin: 'main', bubble: true });
        broadcast('mirror', { message });
        return { cmd, message };
      }
      if (cmd === 'bind') {
        await mirror.bind(String(command.sessionId ?? ''), 'manual');
        broadcast('state', await snapshot());
        return { cmd, boundSessionId: mirror.boundSessionId };
      }
      if (cmd === 'target') {
        await state.setTargetSession(String(command.sessionId ?? ''));
        broadcast('state', await snapshot());
        return { cmd, targetSessionId: state.data.targetSessionId };
      }
      if (cmd === 'clear') {
        await mirror.clear();
        broadcast('reset', { ok: true });
        return { cmd };
      }
      throw new Error('未知指令：' + cmd);
    },
  });
  commands.start();

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const path = url.pathname;

    try {
      // ===== 页面 =====
      if (request.method === 'GET' && path === '/') {
        redirect(response, '/dashboard');
        return;
      }
      if (request.method === 'GET' && path === '/dashboard') {
        // 每次请求都重读一次前端：改前端不必重启运行时，刷新页面就能生效。
        // （启动时读的那份留作兜底，读失败就用它，别把页面搞挂。）
        let raw = clientEntry;
        try {
          raw = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
        } catch (error) {
          logger.warn('bunny_ball.client.reread_failed', { message: String(error && error.message) });
        }
        // ⚠️ **版本握手**：把这页的来源 sha 写进 meta，
        //   页面拿它跟 /api/version 比 ⇒ 版本落后就自己重载（不用用户按 Ctrl+R）。
        const clientSha = clientShaOf(raw);
        const html = injectClientSha(raw, clientSha);
        logger.info('bunny_ball.dashboard_served', {
          sha: clientSha,
          bytes: html.length,
        });
        sendHtml(response, html, clientSha);
        return;
      }

      // ===== 版本握手：页面拿它跟自己的 meta 比，不一致就自己重载 =====
      if (request.method === 'GET' && path === '/api/version') {
        let raw = clientEntry;
        try {
          raw = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
        } catch {
          /* 读不到就用启动时那份 */
        }
        sendJson(response, 200, {
          ok: true,
          clientSha: clientShaOf(raw),
          at: Date.now(),
        });
        return;
      }

      // ===== 静态资源（白名单）=====
      if (request.method === 'GET' && path.startsWith('/assets/')) {
        const name = decodeURIComponent(path.slice('/assets/'.length));
        const type = ASSETS.get(name);
        if (!type) {
          sendJson(response, 404, { error: 'not_found' });
          return;
        }
        try {
          const data = await readFile(join(context.pluginRoot, 'miniapp/client/assets', name));
          response.writeHead(200, { 'content-type': type, 'content-length': data.length });
          response.end(data);
        } catch {
          sendJson(response, 404, { error: 'not_found' });
        }
        return;
      }

      // ===== MCP 端点 =====
      if (path === '/mcp/bunny-ball') {
        await mcpHandler(request, response);
        return;
      }

      // ===== 宿主能力探针（只读；第 5 步会真发一条测试消息）=====
      if (request.method === 'GET' && path === '/api/probe') {
        const target = await resolveEffectiveTarget({ force: true });
        const probe = await probeHost({
          context,
          targetSessionId: String(target.sessionId ?? ''),
          probeText: typeof url.searchParams.get('text') === 'string'
            ? String(url.searchParams.get('text'))
            : undefined,
          signal: context.signal,
        });
        sendJson(response, 200, { target, probe });
        return;
      }

      // ===== 可点问卷卡（ask_user 的等效实现）=====
      if (request.method === 'GET' && path === '/api/questionnaire') {
        // ⚠️ **按创建时间排序**（2026-11-26）：同一会话可能同时挂着多张卡
        //   ⇒ 早的在前，用户自己那张别被后来那张挤下去。
        const cards = questionnaires.list().slice().sort((a, b) => {
          const at = Number(a?.createdAt || 0);
          const bt = Number(b?.createdAt || 0);
          if (at !== bt) return at - bt;
          return String(a?.cardId || '').localeCompare(String(b?.cardId || ''));
        });
        sendJson(response, 200, { ok: true, cards });
        return;
      }

      // ===== 自检探针 =====
      if (request.method === 'GET' && path === '/api/pending') {
        sendJson(response, 200, {
          ok: true,
          deliveries: state.data.pending.deliveries.map((d) => ({ ...d })),
        });
        return;
      }

      if (request.method === 'GET' && path === '/api/attachments') {
        const items = await listAttachments(dataDir, 50);
        sendJson(response, 200, { ok: true, attachments: items, count: items.length });
        return;
      }

      // ===== 投递目标（设置面板「目标」那一节）=====
      if (request.method === 'GET' && path === '/api/target') {
        const target = await resolveEffectiveTarget({ force: true });
        sendJson(response, 200, {
          ok: true,
          target,
          candidates: await listTargetCandidates(target),
          // 固定状态：'' = 没固定（自动发现中）
          pinned: String(state.data.targetSessionId || ''),
          cleared: !!state.data.targetSessionCleared,
          connected: !!target.sessionId,
          agentName: String(target.agentName || ''),
          reason: String(target.reason || ''),
          source: String(target.source || 'none'),
          // ⚠️ **「上次固定的目标是失效的」**（2026-11-27 · F2）：
          //   界面要能说清「不是你钉的那条被系统清掉了，是它在这台机器上根本不存在」。
          stale: { ...(state.data.targetStale || { sessionId: '', reason: '', at: 0 }) },
          tray: { supported: traySupported(), alive: await trayAlive(dataDir) },
          minimized: !!state.data.minimized,
        });
        return;
      }

      if (request.method === 'GET' && path === '/api/health') {
        sendJson(response, 200, {
          ok: true,
          port: server.address()?.port ?? context.listen.port,
          agentReady: !!(context.agent && typeof context.agent.run === 'function'),
          hasSessionRead: !!(context.agent && typeof context.agent.sessions === 'function'),
          pluginData: process.env.PLUGIN_DATA || '',
          dataDir,
          inbound: inboundHealth(),
        });
        return;
      }

      // ===== 状态 =====
      if (request.method === 'GET' && path === '/api/host-align') {
        sendJson(response, 200, await readHostAlign());
        return;
      }

      // ===== 插件图标（宿主同款的那批彩色图标都在这儿）=====
      if (request.method === 'GET' && path === '/api/plugin-icon') {
        const id = String(url.searchParams.get('plugin') || '').trim();
        if (!id) {
          sendJson(response, 400, { error: 'bad_plugin' });
          return;
        }
        const inv = await getInventory();
        const item = (Array.isArray(inv?.plugins) ? inv.plugins : []).find((p) => p.id === id);
        if (!item || !item.iconAbs) {
          sendJson(response, 404, { error: 'no_icon' });
          return;
        }
        try {
          const data = await readFile(item.iconAbs);
          response.writeHead(200, {
            'content-type': item.iconMime || 'application/octet-stream',
            'content-length': data.length,
            'cache-control': 'no-store',
          });
          response.end(data);
        } catch {
          sendJson(response, 404, { error: 'no_icon' });
        }
        return;
      }

      // ===== 插件详情（菜单里不再展开工具清单了，详情走这个接口）=====
      // ⚠️ 2026-11-22 用户实机反馈：点插件条目后弹出「MCP 服务 + 工具清单」下拉，
      //   挡住菜单也偏离宿主做法 ⇒ 菜单里**不再**展开；这份信息留在服务端 + 这个接口里。
      if (request.method === 'GET' && path === '/api/plugin-detail') {
        const id = String(url.searchParams.get('id') || '').trim();
        if (!id) {
          sendJson(response, 400, { error: 'bad_plugin' });
          return;
        }
        const inv = await getInventory();
        const list = Array.isArray(inv?.plugins) ? inv.plugins : [];
        const item = list.find((p) => String(p.id || '') === id);
        if (!item) {
          sendJson(response, 404, { error: 'not_found' });
          return;
        }
        // ⚠️ 走 publicInventory 这一层输出：**图标地址是相对地址**，本机绝对路径不出服务端
        const one = (publicInventory({ plugins: [item] }).plugins || [])[0] || {};
        const live = Array.isArray(one.live) ? one.live : [];
        sendJson(response, 200, {
          ok: true,
          plugin: one,
          mcpServers: Array.isArray(one.mcpServers) ? one.mcpServers : [],
          liveServers: Array.isArray(one.liveServers) ? one.liveServers : [],
          live,
          liveTools: Number(one.liveTools) || 0,
          toolNames: live.flatMap((entry) => (entry.tools || []).map((t) => String(t))),
        });
        return;
      }

      // ===== @ 引用候选（宿主 @ 菜单里能拿到的真数据）=====
      // ⚠️ 2026-12-02（任务 151）：口径**整体搬进 miniapp/node/ref-candidates.mjs**，
      //   那里是宿主源码摘出来的纯函数（段顺序 / 段显隐 / 子 Agent 过滤 / 插件图标规则），
      //   判据台直接 import 同一份实现做单测 + 负向注入，不在这条路由里各写一套。
      //
      //   · 插件     ← 清单的 plugins（**图标地址由 pluginIconUrl 从 iconAbs 造**；
      //                ⚠️ 以前这里读 p.iconUrl —— 清单原始行根本没有这个字段，
      //                所以插件条目一直是「有行没图标」，这就是那个 bug 的根）
      //   · 子 Agent ← context.agent.agents()，但要过宿主那条过滤链
      //                （内置 mavis/main/bunny/orchestrator/chat 不进 @ 清单）
      //   · 会话     ← context.agent.sessions()
      //   · 资料空间 ← 清单的 space.files（按空间聚合成「文件夹」行，路径 '/' 开头）
      //   · 项目文件 ← **拿不到**：宿主走 streamWorkspaceFileSearch / fetchFileTree 这套内部 RPC，
      //                Mini App 侧没有等价接口 ⇒ 如实回 available:false + 原因，绝不拿假路径顶替。
      if (request.method === 'GET' && path === '/api/ref-candidates') {
        let plugins = [];
        let agents = [];
        let sessions = [];
        let spaceFiles = [];
        try {
          const inv = await getInventory();
          plugins = Array.isArray(inv?.plugins) ? inv.plugins : [];
          spaceFiles = Array.isArray(inv?.space?.files) ? inv.space.files : [];
        } catch { /* 清单读不到就空着 */ }
        try {
          if (context.agent && typeof context.agent.agents === 'function') {
            const listed = await context.agent.agents();
            agents = Array.isArray(listed?.agents) ? listed.agents : [];
          }
        } catch { /* 读不到就空着（菜单里就不出现这一类，不造假） */ }
        try {
          if (context.agent && typeof context.agent.sessions === 'function') {
            const listed = await context.agent.sessions();
            sessions = Array.isArray(listed?.sessions) ? listed.sessions : [];
          }
        } catch { /* 会话读不到就空着 */ }
        const candidates = buildRefCandidates({ plugins, agents, sessions, spaceFiles });
        sendJson(response, 200, { ok: true, candidates });
        return;
      }

      // ===== 本机真实清单（技能 / 插件 / 资料空间 / 环境变量）=====
      if (request.method === 'GET' && path === '/api/inventory') {
        const inv = await getInventory();
        const global = await getGlobalPermission();
        sendJson(response, 200, {
          ok: true,
          inventory: publicInventory(inv),
          global,
          permission: {
            mode: String(state.data.settings?.permissionMode || 'follow'),
            labels: PERMISSION_MODE_LABELS,
            modes: PERMISSION_MODES,
            describe: describePermissionMode({
              mode: String(state.data.settings?.permissionMode || 'follow'),
              globalPermissionMode: global.permissionMode,
            }),
          },
        });
        return;
      }

      if (request.method === 'GET' && path === '/api/state') {
        sendJson(response, 200, await snapshot());
        return;
      }

      // ===== 只读任务快照（悬停任务卡片用）=====
      // ⚠️ **只读**：只解析本机会话记录（messages.jsonl）里最近一次 todowrite，
      //   不写宿主任何文件、不碰投递链路。
      // ⚠️ **绝不 500**：目标会话不存在 / 文件读不到 / 坏 JSON / 格式不符
      //   一律 200 + { available: false }（卡片那边渲染成「暂无任务」）。
      if (request.method === 'GET' && path === '/api/tasks') {
        const wanted = String(url.searchParams.get('sessionId') ?? '').trim();
        let sessionId = wanted;
        if (!sessionId) {
          try {
            const target = await resolveTargetSession({ context, state, mirror });
            sessionId = String(target.sessionId ?? '').trim();
          } catch {
            sessionId = '';
          }
        }
        // ⚠⚠⚠ **取数范围 = 严格的「本轮」**（2026-11-26）：
        //   面板只显示**本轮派工批次**的任务；更早的批次**一条不出现、不进分母**。
        //   · 批次起点 = 根会话里最后一次派出任务的那个用户轮次，其后派出的都算本轮；
        //   · 在飞任务优先（还没回传的一律显示，批次切换不会让它掉出面板）；
        //   · 批次全回传后收工并保留该批。
        //   ⚠️ 判不出批次时**不拿对照口径顶替**（工作段口径含更早批次的已完成条目，
        //     实测 9 条里 7 条是历史）⇒ 直接报「本轮批次待判定」，宁可空着也不带历史。
        let payload = {
          available: false, tasks: null, scope: null, workItems: [],
          roundProgress: null, counts: null, updatedAt: 0,
        };
        try {
          const hostHome = await getHomeDir();
          const raw = await readTaskPayload(sessionId, {
            hostHome,
            dataDir,
            pluginRoot: context.pluginRoot,
          });
          // ⚠⚠ **闸门在数据层**：strictRoundView 只放行 dispatch-batch / session-todowrite。
          const view = strictRoundView(raw);
          const rawScope = (raw && raw.scope) || {};
          payload = {
            available: view.strict && view.items.length > 0,
            tasks: view.strict ? (raw.tasks || null) : null,
            // ⚠⚠ **本轮范围标记**（面板据此标注「本轮」，不假装知道）：
            //   mode / strict / reason + 批次起点与批内/在飞条数。
            scope: {
              mode: view.mode,
              strict: view.strict,
              reason: view.reason,
              batchTurnId: String(rawScope.batchTurnId || ''),
              batchStartAt: Number(rawScope.batchStartAt) || 0,
              batchTaskCount: Number(rawScope.batchTaskCount) || 0,
              inFlightCount: Number(rawScope.inFlightCount) || 0,
              totalBefore: Number(rawScope.totalBefore) || 0,
              keptCount: view.items.length,
            },
            // ⚠⚠ **本轮那批工作项**（面板的三类条数与进度都从这儿数）。
            workItems: view.items,
            // ⚠⚠ **这一轮的进度**：等权 / 剩余时间加权 / 完成率 三套并列（口径同 task-progress.mjs）。
            roundProgress: view.roundProgress,
            counts: view.counts,
            updatedAt: view.updatedAt,
          };
        } catch {
          payload = {
            available: false, tasks: null, scope: null, workItems: [],
            roundProgress: null, counts: null, updatedAt: 0,
          };
        }
        sendJson(response, 200, {
          ok: true,
          available: payload.available === true,
          sessionId,
          tasks: payload.tasks || null,
          scope: payload.scope,
          workItems: payload.workItems || [],
          roundProgress: payload.roundProgress || null,
          counts: payload.counts || null,
          updatedAt: payload.updatedAt || 0,
        });
        return;
      }

      // ===== SSE =====
      if (request.method === 'GET' && path === '/api/events') {
        response.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        response.write(`event: state\ndata: ${JSON.stringify(await snapshot())}\n\n`);
        sseClients.add(response);
        request.on('close', () => sseClients.delete(response));
        return;
      }

      // ===== 前台是不是独占全屏 / 全屏应用？（2026-12-20 全屏让位）=====
      // 只回常驻探针的最新快照（不在这里 spawn）：known=false ⇒ 客户端维持现状，不误判。
      if (request.method === 'GET' && path === '/api/float-window/fullscreen') {
        const st = fullscreenWatcherState();
        const known = st.ok === true;
        sendJson(response, 200, {
          ok: true,
          known,
          fullscreen: known && st.fullscreen === true,
          reason: String(st.reason || ''),
          notificationState: Number(st.notificationState) || 0,
          foreground: known && st.title
            ? { title: String(st.title), className: String(st.className || ''), handle: Number(st.handle) || 0 }
            : null,
          at: Number(st.at) || 0,
          watcher: { ok: known, reason: String(st.reason || '') },
        });
        return;
      }

      if (request.method === 'POST') {
        // ===== 附件上传：走**原始字节**，必须在 readJsonBody 之前分出去 =====
        //   （二进制拿 JSON 解析只会得到空对象，文件就静默丢了）
        if (path === '/api/attach') {
          try {
            const bytes = await readRawBody(request, MAX_ATTACHMENT_BYTES);
            const rawName = String(request.headers['x-bunny-filename'] || '');
            let name = rawName;
            try { name = decodeURIComponent(rawName); } catch { name = rawName; }
            const mime = String(request.headers['x-bunny-mime'] || 'application/octet-stream');
            const source = String(request.headers['x-bunny-source'] || 'upload');
            if (!bytes.length) {
              sendJson(response, 400, { error: 'empty_file' });
              return;
            }
            const saved = await saveAttachment({ dataDir, name, mime, bytes, source });
            if (!saved.ok) {
              sendJson(response, 400, { error: saved.error || 'save_failed' });
              return;
            }
            sendJson(response, 200, { ok: true, attachment: saved.attachment });
            return;
          } catch (error) {
            const reason = describeError(error);
            const tooLarge = reason === 'ATTACHMENT_TOO_LARGE';
            sendJson(response, tooLarge ? 413 : 500, { error: reason });
            return;
          }
        }

        // ===== 宿主系统选择框（webview 弹不出选择框时的兜底）=====
        if (path === '/api/attach/pick') {
          // ⚠️ 2026-12-02（任务 151）：`?mode=folder` 走「选文件夹」（@ 菜单「添加本地文件夹」那一项）。
          const pickMode = String(url.searchParams.get('mode') || 'files');
          const picked = await pickFilesOnHost({ dataDir, logger, mode: pickMode });
          sendJson(response, picked.ok ? 200 : 500, {
            ok: picked.ok,
            cancelled: !!picked.cancelled,
            reason: picked.reason || '',
            attachments: picked.attachments || [],
          });
          return;
        }

        const body = await readJsonBody(request);

        // ===== 小球里发一条（**可以带附件**）=====
        if (path === '/api/send') {
          const text = String(body?.text ?? '').trim();
          const ids = Array.isArray(body?.attachmentIds) ? body.attachmentIds : [];
          // ⚠️ **引用**（技能/插件）：界面只画「参考」chip，真身靠这里带过来
          //   —— 丢了引用就等于「只显示标签、实际没带」。
          const references = (Array.isArray(body?.references) ? body.references : []).slice(0, 20).map((x) => ({
            kind: String(x?.kind || ''),
            id: String(x?.id || ''),
            name: String(x?.name || ''),
            token: String(x?.token || ''),
          }));
          // ⚠️ **权限闸门**：四档模式决定这次要不要先问用户。
          //   「主动询问」「智能授权」命中规则 ⇒ 409 + 待确认 id，**不投递**。
          const gate = await gateDelivery({ text, attachmentIds: ids, references, source: 'ball' });
          if (!gate.allow) {
            sendJson(response, 409, {
              ok: false,
              error: 'needs_approval',
              pendingId: gate.pendingId,
              reason: gate.decision.reason,
              rule: gate.decision.rule,
              mode: gate.decision.mode,
              message: gate.decision.reason,
            });
            return;
          }
          // ⚠️ 只认**索引里有的**附件 id —— 客户端传来的路径一律不信。
          const metas = await resolveAttachments(dataDir, ids);
          if (!text && !metas.length) {
            sendJson(response, 400, { error: 'empty_text' });
            return;
          }
          // 附件说明跟正文合成一条投出去（宿主的投递通道只有文本）。
          const attachText = await buildAttachmentText(metas, { dataDir });
          const full = [text, attachText].filter(Boolean).join('\n\n');

          // ⚠️ **「/问 …」⇒ 先问后转**：这一条不直接投递，
          //   先在中继会话里用 ask_user 问用户（浮窗里出可点卡），拿到答案再投。
          const ask = detectAskRequest(text);
          if (ask.isAsk) {
            const asked = await startAskFlow(text);
            if (!asked.ok) {
              sendJson(response, 500, {
                ok: false,
                error: asked.error || 'ask_failed',
                reason: asked.reason || '',
                message: asked.error === 'no_question'
                  ? '中继没有真的问出问题（' + (asked.reason || '未知原因') + '）'
                  : '没能问出问题：' + (asked.reason || asked.error || '未知原因'),
              });
              return;
            }
            sendJson(response, 200, {
              ok: true,
              asked: true,
              cardId: asked.card.cardId,
              card: asked.card,
            });
            return;
          }

          const outcome = await sendToTarget(full, { attachments: metas, references });
          sendJson(response, outcome.ok ? 200 : 500, outcome);
          return;
        }

        // ===== 可点问卷卡：用户点完了 ===== 
        if (path === '/api/questionnaire/answer') {
          const cardId = String(body?.cardId || '').trim();
          const selection = body?.selection && typeof body.selection === 'object' ? body.selection : {};
          if (!cardId) {
            sendJson(response, 400, { ok: false, error: 'bad_card' });
            return;
          }
          const outcome = await answerQuestionnaire(cardId, selection);
          broadcast('state', await snapshot());
          sendJson(response, outcome.ok ? 200 : 500, outcome);
          return;
        }

        // ===== 兜底：带答案回主对话（宿主那张卡销不掉账时用）=====
        // ⚠️ **它不能把宿主那张卡变成已作答**：宿主判定「已回答」的唯一落库点是
        //   question-request-store.js 的 markAnswered/settleReply，唯一调用方是
        //   LocalQuestionnaireService.reply()，而它的三个调用方 Mini App 都够不着
        //   （证据与 file:行号见 host-card-jump.mjs 的文件头）。
        //   ⇒ 它只做两件事：把答案复制到剪贴板 + 把宿主主窗口叫到前台
        //   ⇒ 用户回主对话点一下那张原卡，宿主那行才真的 answered。
        if (path === '/api/host-card/bring-forward') {
          const cardId = String(body?.cardId || '').trim();
          if (!cardId) {
            sendJson(response, 400, { ok: false, error: 'bad_card' });
            return;
          }
          const card = questionnaires.get(cardId);
          if (!card) {
            sendJson(response, 404, { ok: false, error: 'no_card' });
            return;
          }
          const outcome = await bringForward({
            card,
            text: String(card.answeredText || ''),
            logger,
            // ⚠️ **排除本插件自己的浮窗**：宿主主窗口和浮窗是**同一个进程**的两个窗口
            //   ⇒ 按 pid 挑会挑错 ⇒ 按标题排除（判据见 host-card-jump.mjs）。
            excludeTitles: [FLOAT_WINDOW_TITLE],
          });
          logger.info?.('bunny_ball.host_card.bring_forward', {
            cardId,
            ok: outcome.ok,
            reason: outcome.reason,
          });
          sendJson(response, 200, outcome);
          return;
        }

        // ===== 状态轨道（Agent/页面手动指定）=====
        if (path === '/api/mood') {
          const key = String(body?.mood ?? '').trim();
          if (!isValidMood(key)) {
            sendJson(response, 400, { error: 'bad_mood', allowed: MOODS });
            return;
          }
          const mood = await applyMood(key, String(body?.source ?? 'user'));
          sendJson(response, 200, { ok: true, mood, color: moodRef(mood.key).color });
          return;
        }

        // ===== 开关：状态光圈 + 外观主题（纯外观层）=====
        // ⚠️ 未读光晕整项去掉了：这里不再收 unreadGlow（老客户端发上来也直接忽略）
        if (path === '/api/mood/prefs') {
          const prefs = await state.setPrefs({
            statusGlow: typeof body?.statusGlow === 'boolean' ? body.statusGlow : undefined,
            theme: typeof body?.theme === 'string' ? body.theme : undefined,
            // ⚠️ **面板尺寸**（2026-11-28 · 任务 116）：只认 {w,h}，别的形状一律忽略
            panelSize: body?.panelSize && typeof body.panelSize === 'object'
              ? { w: Number(body.panelSize.w), h: Number(body.panelSize.h) }
              : undefined,
          });
          broadcast('state', await snapshot());
          sendJson(response, 200, { ok: true, prefs });
          return;
        }

        // ===== 设置：**只有权限模式四档**（语音输入 / 发送快捷键已从设置里去掉）=====
        if (path === '/api/settings') {
          const settings = await state.setSettings({
            permissionMode: typeof body?.permissionMode === 'string' ? body.permissionMode : undefined,
          });
          // ⚠️ **原来那个布尔「协作」开关的语义已经并进四档**：
          //   「投递前要不要问你」由权限模式决定，不再有第二个开关跟它打架。
          //   被动的主会话镜像（只是把小窗内容刷新出来）**不随模式停** ——
          //   它不是投递，不该被权限闸门拦。
          if (!probe?.running) probe?.start();
          broadcast('state', await snapshot());
          sendJson(response, 200, { ok: true, settings });
          return;
        }

        // ===== 计划清单（小程序自己的）=====
        if (path === '/api/plan') {
          const plan = await state.setPlan({
            action: body?.action,
            id: body?.id,
            text: body?.text,
          });
          broadcast('state', await snapshot());
          sendJson(response, 200, { ok: true, plan });
          return;
        }

        // ===== 压缩时间线（折叠旧消息）=====
        if (path === '/api/compact') {
          const keep = Number(body?.keep) || 40;
          const result = await mirror.compact(keep);
          broadcast('state', await snapshot());
          sendJson(response, 200, { ok: true, ...result });
          return;
        }

        // ===== 资料空间的文件落成附件 =====
        if (path === '/api/space/attach') {
          const spaceId = String(body?.spaceId || '').trim();
          const rel = String(body?.path || '').trim();
          const home = await getHomeDir();
          const spaceDir = join(home, 'bunny', 'spaces', spaceId);
          const src = join(spaceDir, rel);
          // ⚠️ **不许用页面给的绝对路径**：只认「空间 id + 相对路径」，
          //   而且拼出来的路径必须还在那个空间目录里（挡住 ../ 逃逸）。
          const inside = relative(spaceDir, src);
          if (!spaceId || !rel || !inside || inside.startsWith('..') || isAbsolute(inside)) {
            sendJson(response, 400, { ok: false, error: 'bad_space_path' });
            return;
          }
          const imported = await importFile({ dataDir, srcPath: src, source: 'space' });
          if (!imported.ok) {
            sendJson(response, 400, { ok: false, error: imported.error || 'import_failed' });
            return;
          }
          broadcast('state', await snapshot());
          sendJson(response, 200, { ok: true, attachment: imported.attachment });
          return;
        }

        // ===== 待确认的投递：批准 / 拒绝 =====
        if (path === '/api/pending/approve' || path === '/api/pending/reject') {
          const id = String(body?.id || '').trim();
          const item = await state.takePending(id);
          if (!item) {
            sendJson(response, 404, { ok: false, error: 'no_pending' });
            return;
          }
          if (path === '/api/pending/reject') {
            const record = await noteRejected(item);
            broadcast('state', await snapshot());
            sendJson(response, 200, { ok: true, rejected: true, delivery: record });
            return;
          }
          const metas = await resolveAttachments(dataDir, item.attachmentIds);
          const attachText = await buildAttachmentText(metas, { dataDir });
          const full = [item.text, attachText].filter(Boolean).join('\n\n');
          const outcome = await sendToTarget(full, { attachments: metas });
          broadcast('state', await snapshot());
          sendJson(response, outcome.ok ? 200 : 500, { ok: outcome.ok, approved: true, ...outcome });
          return;
        }

        // ===== 未读清零 =====
        if (path === '/api/unread/clear') {
          await state.clearUnread();
          broadcast('state', await snapshot());
          sendJson(response, 200, { ok: true, unread: state.data.unread });
          return;
        }

        // ===== 记位置 =====
        if (path === '/api/position') {
          await state.setBall({
            x: Number(body?.x),
            y: Number(body?.y),
            snap: String(body?.snap ?? 'free'),
          });
          sendJson(response, 200, { ok: true });
          return;
        }

        // ===== 页面上报宿主窗口状态（跨渲染进程的唯一观测口）=====
        if (path === '/api/window-state') {
          const surfaceId = String(body?.surfaceId ?? '');
          await state.setWindowState({
            clientRev: String(body?.clientRev ?? ''),
            instanceId: String(body?.instanceId ?? ''),
            surfaceId,
            bodyMode: String(body?.bodyMode ?? ''),
            vw: Number(body?.vw) || 0,
            vh: Number(body?.vh) || 0,
            panelDisplay: String(body?.panelDisplay ?? ''),
            panelHidden: Boolean(body?.panelHidden),
            // ⚠️ 形态读数：收起态有没有把卡片收掉（排障 + 自检取证用）
            form: String(body?.form ?? ''),
            bodyAttr: String(body?.bodyAttr ?? ''),
            mediaWide: Boolean(body?.mediaWide),
            panelBox: body?.panelBox && typeof body.panelBox === 'object'
              ? { x: Number(body.panelBox.x) || 0, y: Number(body.panelBox.y) || 0, w: Number(body.panelBox.w) || 0, h: Number(body.panelBox.h) || 0 }
              : null,
            composerBox: body?.composerBox && typeof body.composerBox === 'object'
              ? { x: Number(body.composerBox.x) || 0, y: Number(body.composerBox.y) || 0, w: Number(body.composerBox.w) || 0, h: Number(body.composerBox.h) || 0 }
              : null,
            stageBox: body?.stageBox && typeof body.stageBox === 'object'
              ? { w: Number(body.stageBox.w) || 0, h: Number(body.stageBox.h) || 0 }
              : null,
            formHistory: Array.isArray(body?.formHistory) ? body.formHistory.slice(-40) : [],
            mode: String(body?.mode ?? ''),
            expanded: Boolean(body?.expanded),
            width: Number(body?.width) || 0,
            height: Number(body?.height) || 0,
            x: Number(body?.x) || 0,
            y: Number(body?.y) || 0,
            clickThrough: Boolean(body?.clickThrough),
            // 置顶真相：宿主报上来的 alwaysOnTop + 页面自己声明过几次
            alwaysOnTop: typeof body?.alwaysOnTop === 'boolean' ? body.alwaysOnTop : null,
            topmostDeclared: Boolean(body?.topmostDeclared),
            topmostAt: Number(body?.topmostAt) || 0,
            // ⚠️ 2026-11-30 · 任务 131：置顶续期留痕（拖拽期间应当 0 条）
            //   ⚠️⚠️ **这里是字段白名单**：客户端报上来、这儿没列 = 直接被丢掉
            //   ⇒ 客户端加了字段却没同步改这里 = 观测口静默失效（判据 ⑨ 永远没数据）。
            // ⚠️⚠️ **2026-11-30 · 任务 132**：裁剪时**保住拖拽相关的留痕**
            //   （reason 里带 drag）⇒ 隔几分钟再读也还查得到「松手补的那一次置顶」
            topmostTrace: Array.isArray(body?.topmostTrace)
              ? (() => {
                const all = body.topmostTrace;
                const isDrag = (r) => String(r?.reason ?? '').indexOf('drag') >= 0;
                const drag = all.filter(isDrag).slice(-64);
                const gen = all.filter((r) => !isDrag(r)).slice(-400);
                return gen.concat(drag)
                  .sort((a, b) => (Number(a?.t) || 0) - (Number(b?.t) || 0))
                  .map((r) => ({
                    t: Number(r?.t) || 0,
                    reason: String(r?.reason ?? ''),
                    kind: String(r?.kind ?? '')
                  }));
              })()
              : [],
            // 拖动链路观测：球在屏幕上的**绝对坐标**、窗口原点、缩放、埋点
            dpr: Number(body?.dpr) || 0,
            screenBox: body?.screenBox && typeof body.screenBox === 'object' ? body.screenBox : null,
            ballAbs: body?.ballAbs && typeof body.ballAbs === 'object'
              ? { x: Number(body.ballAbs.x) || 0, y: Number(body.ballAbs.y) || 0 }
              : null,
            winPos: body?.winPos && typeof body.winPos === 'object'
              ? { x: Number(body.winPos.x) || 0, y: Number(body.winPos.y) || 0 }
              : null,
            // ⚠️ 2026-12-02 · 151b：球坐标轨迹（偶发/必现跳位的证据）
            //   ⚠️ 这里是**字段白名单**：客户端报了、这儿没列 = 直接被丢掉
            // ⚠️ 2026-12-02 · 152：本次没带轨迹（内嵌面板页的上报）⇒ **保留上一份**
            //   否则浮窗轨迹被内嵌页每次上报都清空 ⇒ 真机取证拿不到东西。
            ballTrace: (Array.isArray(body?.ballTrace) && body.ballTrace.length)
              ? body.ballTrace.slice(-600).map((r) => ({
                t: Number(r?.t) || 0,
                k: String(r?.k ?? ''),
                src: String(r?.src ?? ''),
                why: String(r?.why ?? ''),
                ox: Number(r?.ox) || 0,
                oy: Number(r?.oy) || 0,
                nx: Number(r?.nx) || 0,
                ny: Number(r?.ny) || 0,
                dx: Number(r?.dx) || 0,
                dy: Number(r?.dy) || 0,
                x: Number(r?.x) || 0,
                y: Number(r?.y) || 0,
                wx: Number(r?.wx) || 0,
                wy: Number(r?.wy) || 0,
                // ⚠️ 2026-12-02 · 152：逐帧采样（展开那一瞬的球矩形/尺寸/变换）
                f: Number(r?.f) || 0,
                rx: Number(r?.rx) || 0,
                ry: Number(r?.ry) || 0,
                rw: Number(r?.rw) || 0,
                rh: Number(r?.rh) || 0,
                sx: Number(r?.sx) || 0,
                sy: Number(r?.sy) || 0,
                tf: String(r?.tf ?? ''),
                cls: String(r?.cls ?? ''),
                mode: String(r?.mode ?? ''),
                from: String(r?.from ?? ''),
                to: String(r?.to ?? ''),
                surf: String(r?.surf ?? ''),
                css: String(r?.css ?? ''),
                b: String(r?.b ?? ''),
                scX: Number(r?.scX) || 0,
                scY: Number(r?.scY) || 0,
                cw: Number(r?.cw) || 0,
                ch: Number(r?.ch) || 0,
                ctf: String(r?.ctf ?? ''),
                itf: String(r?.itf ?? ''),
                mood: String(r?.mood ?? ''),
                clip: String(r?.clip ?? ''),
                prw: Number(r?.prw) || 0,
                prh: Number(r?.prh) || 0,
                pop: Number(r?.pop) || 0,
                pot: Number(r?.pot) || 0,
                nxs: Number(r?.nxs) || 0,
                nys: Number(r?.nys) || 0,
                nsx: Number(r?.nsx) || 0,
                nsy: Number(r?.nsy) || 0,
                vwx: Number(r?.vwx) || 0,
                vwy: Number(r?.vwy) || 0,
                nsx2: Number(r?.nsx2) || 0,
                nsy2: Number(r?.nsy2) || 0,
                uns: Number(r?.uns) || 0,
                hid: Number(r?.hid) || 0,
                cw: Number(r?.cw) || 0,
                ch: Number(r?.ch) || 0,
                ctf: String(r?.ctf ?? ''),
                vw: Number(r?.vw) || 0,
                vh: Number(r?.vh) || 0,
                win: String(r?.win ?? ''),
                off: String(r?.off ?? ''),
                form: String(r?.form ?? '')
              }))
              : ((state.data && state.data.windowState && Array.isArray(state.data.windowState.ballTrace))
                ? state.data.windowState.ballTrace
                : []),
            // ⚠️ 2026-12-03 · 152i：**遮罩账本**（常量大小）+ **抽稀可疑帧**。
            //   为什么要单独两个字段：ballTrace **每次上报只带尾部 200 条** ⇒
            //   点球那一刻的 ball.vis 会被后续心跳上报冲掉（实测 09:52 那次一条不剩），
            //   于是「遮罩有没有生效」在真机上无法证明。账本 10 个数、可疑帧最多 64 条,
            //   稀疏 ⇒ 不会被高频帧挤掉。
            //   ⚠️ 这里是**字段白名单**：客户端报了、这儿没列 = 直接被丢掉。
            //   ⚠️ 与 ballTrace 同样「本次没带 ⇒ 保留上一份」（内嵌页上报不许清空浮窗证据）。
            ballMask: (body?.ballMask && typeof body.ballMask === 'object')
              ? {
                n: Number(body.ballMask.n) || 0,
                vis: Number(body.ballMask.vis) || 0,
                beginAt: Number(body.ballMask.beginAt) || 0,
                lastEndAt: Number(body.ballMask.lastEndAt) || 0,
                lastMs: Number(body.ballMask.lastMs) || 0,
                maxMs: Number(body.ballMask.maxMs) || 0,
                why: String(body.ballMask.why ?? ''),
                frames: Number(body.ballMask.frames) || 0,
                worst: Number(body.ballMask.worst) || 0
              }
              : ((state.data && state.data.windowState && state.data.windowState.ballMask)
                ? state.data.windowState.ballMask
                : null),
            ballJump: (Array.isArray(body?.ballJump) && body.ballJump.length)
              ? body.ballJump.slice(-64).map((r) => ({
                t: Number(r?.t) || 0,
                k: String(r?.k ?? ''),
                f: Number(r?.f) || 0,
                hid: Number(r?.hid) || 0,
                off: Number(r?.off) || 0,
                why: String(r?.why ?? ''),
                ok: Number(r?.ok) || 0,
                px: Number(r?.px) || 0,
                py: Number(r?.py) || 0,
                ex: Number(r?.ex) || 0,
                ey: Number(r?.ey) || 0,
                wx: Number(r?.wx) || 0,
                wy: Number(r?.wy) || 0,
                dx: Number(r?.dx) || 0,
                dy: Number(r?.dy) || 0,
                apx: Number(r?.apx) || 0,
                apy: Number(r?.apy) || 0,
                adx: Number(r?.adx) || 0,
                ady: Number(r?.ady) || 0,
                form: String(r?.form ?? ''),
                mode: String(r?.mode ?? ''),
                on: Number(r?.on) || 0
              }))
              : ((state.data && state.data.windowState && Array.isArray(state.data.windowState.ballJump))
                ? state.data.windowState.ballJump
                : []),
            // ⚠️⚠️ **2026-12-03 · 156 · flashTrace 之前根本没进这份白名单**
            //   客户端确实报了（index.html 的 payload 里按 BALL_TRACE_ON 门控），
            //   但这里是**字段白名单**：没列 = 直接被丢掉 ⇒ 真机 state.json 里永远没有这个键
            //   （老板 15:20 那次点开就踩在这里：ballMask 有账本、flashTrace 整段缺失）。
            //   ⇒ 补上，并且**逐个字段收敛**（帧 ≤ 40、事件 ≤ 24、每帧节点 ≤ 16）。
            //   ⚠️ 与 ballTrace/ballMask/ballJump 同一条口径：**本次没带 ⇒ 保留上一份**
            //      （内嵌页上报不许把浮窗证据清空）。
            flashTrace: (body?.flashTrace && typeof body.flashTrace === 'object')
              ? {
                why: String(body.flashTrace.why ?? ''),
                on: Number(body.flashTrace.on) || 0,
                beginAt: Number(body.flashTrace.beginAt) || 0,
                frames: (Array.isArray(body.flashTrace.frames) ? body.flashTrace.frames : [])
                  .slice(-40).map((f) => ({
                    ms: Number(f?.ms) || 0,
                    tag: String(f?.tag ?? ''),
                    mode: String(f?.mode ?? ''),
                    form: String(f?.form ?? ''),
                    inHead: Number(f?.inHead) || 0,
                    hid: Number(f?.hid) || 0,
                    clip: Number(f?.clip) || 0,
                    panel: (f && f.panel && typeof f.panel === 'object')
                      ? { x: Number(f.panel.x) || 0, y: Number(f.panel.y) || 0, w: Number(f.panel.w) || 0, h: Number(f.panel.h) || 0 }
                      : null,
                    css: String(f?.css ?? ''),
                    sc: String(f?.sc ?? ''),
                    scr: String(f?.scr ?? ''),
                    abs: String(f?.abs ?? ''),
                    off: String(f?.off ?? ''),
                    bw: Number(f?.bw) || 0,
                    bh: Number(f?.bh) || 0,
                    mv: Number(f?.mv) || 0,
                    box: (Array.isArray(f?.box) ? f.box : []).slice(-16).map((b2) => ({
                      n: String(b2?.n ?? ''),
                      v: Number(b2?.v) || 0,
                      x: Number(b2?.x) || 0,
                      y: Number(b2?.y) || 0,
                      w: Number(b2?.w) || 0,
                      h: Number(b2?.h) || 0,
                      out: Number(b2?.out) || 0
                    }))
                  })),
                events: (Array.isArray(body.flashTrace.events) ? body.flashTrace.events : [])
                  .slice(-24).map((e2) => ({
                    ms: Number(e2?.ms) || 0,
                    k: String(e2?.k ?? ''),
                    n: String(e2?.n ?? ''),
                    x: Number(e2?.x) || 0,
                    y: Number(e2?.y) || 0,
                    w: Number(e2?.w) || 0,
                    h: Number(e2?.h) || 0,
                    out: Number(e2?.out) || 0,
                    mode: String(e2?.mode ?? ''),
                    form: String(e2?.form ?? ''),
                    inHead: Number(e2?.inHead) || 0,
                    clip: Number(e2?.clip) || 0,
                    sc: String(e2?.sc ?? ''),
                    scr: String(e2?.scr ?? ''),
                    abs: String(e2?.abs ?? '')
                  })),
                // ⚠️ 157：同步段账本（保住开头那段，帧会裁头它不会）
                marks: (Array.isArray(body.flashTrace.marks) ? body.flashTrace.marks : [])
                  .slice(0, 72).map((m2) => ({
                    ms: Number(m2?.ms) || 0,
                    k: String(m2?.k ?? ''),
                    on: Number(m2?.on) || 0,
                    why: String(m2?.why ?? ''),
                    css: String(m2?.css ?? ''),
                    cssL: Number(m2?.cssL) || 0,
                    cssT: Number(m2?.cssT) || 0,
                    scrX: Number(m2?.scrX) || 0,
                    scrY: Number(m2?.scrY) || 0,
                    ackX: Number(m2?.ackX) || 0,
                    ackY: Number(m2?.ackY) || 0,
                    bx: Number(m2?.bx) || 0,
                    by: Number(m2?.by) || 0,
                    x: Number(m2?.x) || 0,
                    y: Number(m2?.y) || 0,
                    w: Number(m2?.w) || 0,
                    h: Number(m2?.h) || 0,
                    hid: Number(m2?.hid) || 0
                  }))
              }
              : ((state.data && state.data.windowState && state.data.windowState.flashTrace)
                ? state.data.windowState.flashTrace
                : null),
            // ⚠️⚠️ **2026-11-30 · 任务 132**：裁剪时**保住结构性记录**
            //   （grip.down / grip.up / grip.cancel）⇒ 真机判据永远拿得到拖拽边界
            trace: Array.isArray(body?.trace)
              ? (() => {
                const all = body.trace;
                const isKey = (r) => {
                  const k = String(r?.k || '');
                  return k === 'grip.down' || k === 'grip.up' || k === 'grip.cancel';
                };
                const key = all.filter(isKey).slice(-64);
                const gen = all.filter((r) => !isKey(r)).slice(-2000);
                return gen.concat(key).sort((a, b) => (Number(a?.t) || 0) - (Number(b?.t) || 0));
              })()
              : [],
            ballRect: body?.ballRect && typeof body.ballRect === 'object' ? body.ballRect : null,
          });
          // 桌面浮窗的形态记忆：宿主自己不记「它本来是浮窗」，
          // 靠 surfaceId 区分「同一个面板从浮窗变回内联（用户关掉了）」
          // 和「另一个 surface 报内联（面板预览页 / 右侧 Browser 页）」。
          // ⚠️ 心跳上报 ⇒ 这一轮运行里**有活页面**（自愈判据要用它）。
          lastWindowReportAt = Date.now();
          await state.setFloatWindowReport({
            surfaceId,
            instanceId: String(body?.instanceId ?? ''),
            mode: String(body?.mode ?? ''),
            // ⚠️ 2026-12-03 · 154：**只有用户自己收回浮窗**才允许把 desired 压成 false。
            //   客户端今天没有任何「用户收回」路径，所以这个字段一直是空串；
            //   留在这里是为了将来真做收回时不必再改状态层（见 state.mjs 的注释）。
            closedBy: String(body?.closedBy ?? ''),
            // ⚠️ 窗口矩形 + 「什么时候变成浮窗形态」：
            //   服务端靠它把「桌面上那个窗口」和「哪个 surface 开的」对上号。
            rect: body?.rect && typeof body.rect === 'object'
              ? { x: Number(body.rect.x) || 0, y: Number(body.rect.y) || 0, w: Number(body.rect.w) || 0, h: Number(body.rect.h) || 0 }
              : { x: Number(body?.x) || 0, y: Number(body?.y) || 0, w: Number(body?.width) || 0, h: Number(body?.height) || 0 },
            since: Number(body?.since) || 0,
          });
          // 展开即清零未读 —— 球都打开了，就不该再挂着未读角标。
          if (Boolean(body?.expanded)) {
            await state.clearUnread();
          }
          sendJson(response, 200, { ok: true });
          return;
        }

        // ===== 「正在拖把手」信号（2026-11-30 · 任务 133）=====
        //   拖拽期间服务端**不做遮挡枚举**（那是一次 PowerShell spawn ⇒ 跟拖拽抢 CPU）。
        //   ⚠️ 这个端点**只改内存里的一个标志**，**不触发任何 SSE 广播**
        //   （拖拽期间绝不能因为它把消息区重画一遍）。
        if (path === '/api/window-drag') {
          const dragging = Boolean(body?.dragging);
          dragProbeState.dragging = dragging;
          dragProbeState.at = Date.now();
          dragProbeState.instanceId = String(body?.instanceId ?? '');
          sendJson(response, 200, { ok: true, dragging });
          return;
        }

        // ===== 「我被压住了吗」：Win32 查 z 序 + 前台窗口（2026-11-26）=====
        // ⚠️ **为什么要有这条**：宿主报的 alwaysOnTop 标志在「被别的置顶窗口压住」时
        //   **仍然是 true** ⇒ 客户端光看那个标志永远不会升级 ⇒ 提交后浮窗收不起来。
        //   ⇒ 插件自己问 Windows：**谁压着我**（EnumWindows 的 z 序 + GetForegroundWindow）。
        // ⚠️ **坐标空间**：矩形由客户端按**宿主那套 DIP** 报上来；
        //   枚举脚本回来的坐标也会被折成同一套 DIP（float-window.mjs 的 dipScaleOf）⇒ 两边可比。
        if (path === '/api/float-window/occlusion') {
          const q = url.searchParams;
          const rect = {
            x: Number(q.get('x')),
            y: Number(q.get('y')),
            w: Number(q.get('w')),
            h: Number(q.get('h')),
          };
          const sane = Number.isFinite(rect.x) && Number.isFinite(rect.y)
            && Number.isFinite(rect.w) && Number.isFinite(rect.h)
            && rect.w > 0 && rect.h > 0;
          // ⚠️⚠️ **2026-11-30 · 任务 133**：**拖拽期间直接跳过**（不 spawn PowerShell）。
          //   一次遮挡枚举 = 一次 spawn + 一次全桌面窗口枚举 ⇒ 会跟拖拽抢 CPU。
          //   松手后客户端会补发 dragging=0，drag-end 的探针照常做。
          if (dragProbeState.dragging) {
            sendJson(response, 200, {
              ok: false, occluded: false, skipped: true, reason: 'dragging',
              myZ: -1, cover: null, windows: [], covers: [], foreground: null,
            });
            return;
          }
          const probe = await probeOcclusion({ logger, myRect: sane ? rect : null });
          sendJson(response, 200, {
            ok: probe && probe.ok === true,
            occluded: probe && probe.occluded === true,
            reason: String((probe && probe.reason) || ''),
            myZ: Number((probe && probe.myZ) ?? -1),
            cover: (probe && probe.cover) || null,
            foreground: (probe && probe.foreground) || null,
            // 2026-12-20 全屏让位：这一次探针顺带给出的「前台全屏」判决（拿不到就是 null）
            fullscreen: (probe && probe.fullscreen) || null,
            meta: (probe && probe.meta) || {},
          });
          return;
        }


        // ===== 桌面上现在有几个浮窗（**只读**，给「该不该让位」当唯一事实）=====
        // ⚠️ 2026-12-03 · 154：让位是**销毁桌面窗口**的不可逆动作，
        //   客户端收到服务端的 float-yield 广播后必须先拿这个数验一遍：
        //   不足两个 ⇒ 拒绝让位（宁可桌面上多一个球，也不能把唯一那颗弄没）。
        if (path === '/api/float-window/count') {
          const windows = await listWindows({ logger });
          sendJson(response, 200, { ok: true, count: windows.length, windows });
          return;
        }

        // ===== 桌面浮窗：开之前先问一遍（桌面同时只能有一个浮窗）=====
        if (path === '/api/float-window/claim') {
          const surfaceId = String(body?.surfaceId ?? '');
          const rect = body?.rect && typeof body.rect === 'object' ? body.rect : null;
          // ⚠️ **直接问 Windows 桌面上现在有几个浮窗** —— 这是唯一可靠的事实。
          const windows = await listWindows({ logger });
          const surfaces = state.data.floatWindow?.surfaces || {};
          // 「桌面上这颗球归谁」= 纯函数判决（自检能真跑一遍，见 float-window.mjs）。
          const decision = decideFloatClaim({
            windows,
            myRect: rect,
            surfaces,
            surfaceId,
            ball: state.data.ball || {},
          });
          if (decision.reason === 'free') {
            // ⚠️ **防竞态**：刚才有人刚被批准、窗口还没出现 ⇒
            //   此刻再枚举还是「零个浮窗」⇒ 不能把第二个也放行。
            if (floatClaimHold.surfaceId && floatClaimHold.surfaceId !== surfaceId
                && Date.now() - floatClaimHold.at < FLOAT_CLAIM_HOLD_MS) {
              sendJson(response, 200, {
                ok: true, allow: false, reason: 'claimed-elsewhere',
                windows, hold: floatClaimHold.surfaceId,
              });
              return;
            }
            floatClaimHold = { surfaceId, at: Date.now() };
            sendJson(response, 200, { ok: true, allow: true, reason: 'free', windows });
            return;
          }
          // 桌面上已经有浮窗了 ⇒ 不许再开一个。
          // ⚠ **这里绝不能广播 float-move**（2026-11-22 修：内嵌面板抢走桌面球）：
          //   claim 只是「问一声能不能开」，不是「把球挪到我这儿」。
          //   以前这里把**请求方算出来的窗口原点**转给占着浮窗的那个 surface，
          //   而请求方（内嵌面板）算的偏移跟桌面浮窗不是一回事 ⇒ 球被平移出去。
          //   现在：桌面浮窗在 ⇒ 谁都不许动它；请求方只是它的**镜像**。
          sendJson(response, 200, {
            ok: true, allow: decision.allow, reason: decision.reason,
            windows, foreign: decision.foreign, owner: decision.owner,
            // 让内嵌面板能镜像显示**同一个位置**的球。
            ownerBall: decision.ownerBall,
          });
          return;
        }

        // ===== 手动把目标会话最近一条回复同步到小球 =====
        if (path === '/api/reclaim') {
          const targetId = String(effectiveTarget.sessionId || state.data.targetSessionId || '').trim();
          const last = state.data.lastDelivery || {};
          if (!targetId) {
            sendJson(response, 400, { error: 'no_target' });
            return;
          }
          triggerReclaim(targetId, String(last.turnId ?? ''), 'manual');
          sendJson(response, 200, { ok: true, targetSessionId: targetId, turnId: String(last.turnId ?? '') });
          return;
        }

        // ===== 固定 / 取消固定投递目标 =====
        if (path === '/api/target') {
          const sessionId = String(body?.sessionId ?? '').trim();
          await state.setTargetSession(sessionId);
          // ⚠️ **取消固定（空串）必须立刻生效**：重新解析一次，
          //   让界面上的「目标」从那条会话切回自动发现的结果。
          await resolveEffectiveTarget({ force: true });
          broadcast('state', await snapshot());
          sendJson(response, 200, {
            ok: true,
            targetSessionId: sessionId,
            cleared: !sessionId,
            target: effectiveTarget,
          });
          return;
        }

        // ===== 重新自动发现一次目标 =====
        if (path === '/api/target/rediscover') {
          await resolveEffectiveTarget({ force: true });
          broadcast('state', await snapshot());
          sendJson(response, 200, { ok: true, target: effectiveTarget });
          return;
        }

        /**
         * **重投一条没送出去的消息**（2026-11-28 · izzy 现场 bug 修）。
         *
         * ⚠️⚠️ **为什么不能复用「另开会话」那条腿**（现场真凶）：
         *   目标会话好好地在那儿（只是它是 hidden ⇒ 宿主不许直连），
         *   而「连不上，点一下继续」干的事是**另开一条 Bunny 会话** ⇒
         *   · 用户的消息进了**另一条**会话（不是主对话）；
         *   · 那条腿**成没成都回 ok:true** ⇒ 界面报「已另开一条」＝ **假成功**；
         *   · 连点两下 ⇒ 多两条空会话。
         *
         * ⇒ 重投走**当前可用的那条路**：
         *   · 目标会话还在 ⇒ 照常投递（隐藏主会话 ⇒ 插件自动走中继）；
         *   · 上次是「目标不在了」⇒ **先重新发现**（forceAuto）再投；
         *   · 结果**如实回**（成没成都说），失败就给干净的说明。
         *
         * ⚠️ **去重**：同一个 requestId（或同一条内容）在窗口内只投一次。
         *
         * @param {string} text
         * @param {string} [requestId]
         * @returns {Promise<{ok: boolean, status: number, payload: any}>}
         */
        const retryDelivery = async (text, requestId) => {
          const clean = String(text || '').trim();
          if (!clean) {
            return { ok: false, status: 400, payload: { ok: false, error: 'empty_text' } };
          }
          const key = String(requestId || '').trim() || retryContentKey(clean);
          const seen = retryLedger.get(key);
          if (seen && (Date.now() - seen.at) < RETRY_DEDUPE_MS) {
            // ⚠️ **连点不重复投**：直接把上一次的结果回给界面。
            return {
              ok: seen.ok === true,
              status: 200,
              payload: {
                ok: seen.ok === true,
                delivered: seen.ok === true,
                duplicate: true,
                delivery: seen.delivery || null,
                issue: seen.issue || null,
                reply: '',
              },
            };
          }
          // ⚠️ **权限闸门也得过**（与 /api/send 同一道，别开后门）。
          const gate = await gateDelivery({ text: clean, source: 'ball' });
          if (!gate.allow) {
            return {
              ok: false,
              status: 409,
              payload: {
                ok: false,
                error: 'needs_approval',
                pendingId: gate.pendingId,
                reason: gate.decision.reason,
                rule: gate.decision.rule,
                mode: gate.decision.mode,
                message: gate.decision.reason,
              },
            };
          }
          // ⚠️ **必要时先重新发现目标会话**（上次是「目标不在了」才有必要）。
          const lastIssue = (state.data.lastDelivery || {}).issue || {};
          const forceAuto = lastIssue.kind === 'session-missing';
          const sent = await sendToTarget(clean, {
            retry: true,
            requestId: key,
            forceAuto,
            // ⚠️ 那句话第一次投递时已经进过时间线 ⇒ 重投不再重复记一条。
            skipUserMessage: true,
          });
          const record = sent.delivery || {};
          const ok = record.ok === true;
          retryLedger.set(key, { at: Date.now(), ok, delivery: record, issue: record.issue || null });
          return {
            ok,
            status: ok ? 200 : 500,
            payload: {
              ok,
              delivered: ok,
              duplicate: false,
              delivery: record,
              issue: record.issue || null,
              reply: String(sent.reply || ''),
            },
          };
        };

        // ===== 「连不上，点一下继续」（2026-11-27 · A）=====
        //
        // ⚠️ **这是「零手工」的最后一块**：
        //   新环境里可能压根还没有 Bunny 主会话（Bunny 没开过 / 助手没装）。
        //   旧口径是「如实报未连接」⇒ 用户只能干等 ⇒ 还得自己去 MCode 里折腾一遍。
        //   现在：**用户点一下** ⇒ 服务端 agent.create 自建一条 Bunny 会话
        //   ⇒ 消息**真的进那条会话** ⇒ 不用配任何 id、不用改任何文件。
        //   ⚠️ **必须标清楚**：这条**不是**用户正在用的主对话（degraded=true）。
        if (path === '/api/connect') {
          const text = String(body?.text ?? '').trim();
          try {
            const ownId = await ensureBunnySession({ context, state });
            let sent = null;
            if (text) {
              // ⚠️⚠️ **权限闸门也得过**（2026-11-27 补）：
              //   「每一次往目标会话投递都要先过这里」—— /api/send、指令通道、MCP
              //   三条路都过 ⇒ 这条新路也得过，否则它就是个**绕过闸门的后门**。
              const gate = await gateDelivery({ text, source: 'ball' });
              if (!gate.allow) {
                sendJson(response, 409, {
                  ok: false,
                  error: 'needs_approval',
                  pendingId: gate.pendingId,
                  reason: gate.decision.reason,
                  rule: gate.decision.rule,
                  mode: gate.decision.mode,
                  message: gate.decision.reason,
                  // ⚠️ 会话**已经建出来了**（点一下的动作本身不做投递）⇒ 告诉调用方。
                  sessionId: ownId,
                });
                return;
              }
              // ⚠️ **走和页面同一条投递路径**（sendToTarget）⇒
              //   时间线、lastDelivery、回收全都照旧 ⇒ 界面不用另外适配。
              sent = await sendToTarget(text);
            } else {
              await resolveEffectiveTarget({ force: true });
            }
            broadcast('state', await snapshot());
            // ⚠️⚠️ **结果要如实回**（2026-11-28 · izzy 现场 bug 修）：
            //   原来不管投没投出去都回 ok:true ⇒ 界面弹「已另开一条 Bunny 会话」
            //   ⇒ **假成功**（现场：用户以为送到了，其实什么都没送到）。
            const delivered = !text
              ? true
              : !!(sent && sent.delivery && sent.delivery.ok === true);
            sendJson(response, delivered ? 200 : 500, {
              ok: delivered,
              sessionId: ownId,
              delivered,
              delivery: sent ? sent.delivery : null,
              issue: sent && sent.delivery ? (sent.delivery.issue || null) : null,
              reply: sent ? String(sent.reply || '') : '',
              degraded: true,
              degradedReason: '另开了一条 Bunny 会话（那条不是主对话）—— 消息会送到这条会话里',
            });
          } catch (error) {
            logger.warn?.('bunny_ball.connect.failed', { reason: describeError(error) });
            sendJson(response, 500, { ok: false, error: describeError(error) });
          }
          return;
        }

        // ===== 重投（2026-11-28 · izzy 现场 bug 修）=====
        //
        // ⚠️ **这是「真重试」**：走当前可用的那条路（隐藏主会话 ⇒ 中继），
        //   必要时先重新发现目标会话；结果**如实回**（成没成都说）。
        //   ⚠️ 同一个 requestId 连点 ⇒ 只投一次（服务端去重）。
        if (path === '/api/retry') {
          const requestId = String(body?.requestId ?? '').trim();
          const text = String(body?.text ?? '').trim()
            || String((state.data.lastDelivery || {}).failedText || '').trim();
          try {
            const out = await retryDelivery(text, requestId);
            sendJson(response, out.status, out.payload);
          } catch (error) {
            logger.warn?.('bunny_ball.retry.failed', { reason: describeError(error) });
            sendJson(response, 500, {
              ok: false,
              error: 'retry_failed',
              issue: {
                kind: 'unknown',
                title: '这次没发出去',
                action: '点「重试」再试一次；若一直失败，去主对话里直接说一遍。',
              },
            });
          }
          return;
        }

        // ===== 最小化（球与浮窗面板都隐藏，进程留在后台）=====
        if (path === '/api/minimize') {
          const result = await minimizeBall();
          sendJson(response, 200, result);
          return;
        }

        // ===== 恢复 =====
        if (path === '/api/restore') {
          const result = await restoreBall();
          sendJson(response, 200, result);
          return;
        }

        // ===== 退出（关掉窗口与进程）=====
        if (path === '/api/quit') {
          const result = await quitBall();
          sendJson(response, 200, result);
          return;
        }


        // ===== 绑定被镜像的会话（页面侧或用户手动）=====
        if (path === '/api/bind') {
          const sessionId = String(body?.sessionId ?? '').trim();
          await mirror.bind(sessionId, 'manual');
          broadcast('state', await snapshot());
          sendJson(response, 200, { ok: true, boundSessionId: sessionId });
          return;
        }

        // ===== 清空时间线 =====
        if (path === '/api/clear') {
          await mirror.clear();
          broadcast('reset', { ok: true });
          broadcast('state', await snapshot());
          sendJson(response, 200, { ok: true });
          return;
        }
      }

      sendJson(response, 404, { error: 'not_found' });
    } catch (error) {
      logger.error('bunny_ball.request.failed', {
        path,
        reason: describeError(error),
      });
      if (!response.headersSent) sendJson(response, 500, { error: 'internal_error' });
      else response.end();
    }
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve(undefined);
    });
  });

  const actualPort = server.address()?.port ?? context.listen.port;
  logger.info('bunny_ball.runtime.listening', { port: actualPort });

  // ⚠️ **上次是最小化状态 ⇒ 托盘得起回来**：球看不见了，
  //   托盘就是用户唯一的恢复入口（运行时重启后它自己会消失）。
  if (state.data.minimized) {
    void (async () => {
      try {
        await ensureTray();
        await resolveEffectiveTarget({ force: true });
        broadcast('state', await snapshot());
      } catch (error) {
        logger.warn?.('bunny_ball.tray.resume_failed', { reason: describeError(error) });
      }
    })();
  }

  // ===== 浮窗自愈探针 =====
  //
  // ⚠️ 用 unref()：探针不该拖着进程不让退出。
  for (const delay of SELF_HEAL_PROBE_DELAYS_MS) {
    const timer = setTimeout(function () { void runSelfHealProbe(); }, delay);
    if (typeof timer.unref === 'function') timer.unref();
  }

  // ===== 启动事实：把「宿主到底给了什么」落成一份可读的快照 =====
  //
  // ⚠️ **这里绝对不能 await**：宿主把 start() resolve 当作**就绪信号**，
  //   而 resolveTargetSession 会去调宿主的 Agent 通道（sessions/session）——
  //   启动那一刻通道可能还没就绪，await 它就等于**把启动卡住**，
  //   宿主会判成 READINESS_TIMEOUT（实测：restart 直接 RUNTIME_FAILED）。
  //   所以这里 fire-and-forget，外加 8 秒兜底超时。
  void (async () => {
    try {
      const timeout = new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), 8000);
        if (typeof timer.unref === 'function') timer.unref();
      });
      const target =
        (await Promise.race([
          resolveEffectiveTarget({ force: true }),
          timeout,
        ])) || null;
      const facts = {
        at: Date.now(),
        pluginId: context.pluginId,
        dataDir,
        // 运行时到底从哪个目录起的、页面又是从哪个文件端出去的 ——
        // 「改了源码不生效」这类问题的第一现场，落在这一行上。
        pluginRoot: context.pluginRoot,
        listen: context.listen,
        clientSha: clientShaOf(clientEntry),
        pluginDataEnv: process.env.PLUGIN_DATA || '',
        eventPaths: bus.paths,
        agent: {
          run: typeof context.agent?.run === 'function',
          answer: typeof context.agent?.answer === 'function',
          create: typeof context.agent?.create === 'function',
          sessions: typeof context.agent?.sessions === 'function',
          session: typeof context.agent?.session === 'function',
          agents: typeof context.agent?.agents === 'function',
          models: typeof context.agent?.models === 'function',
        },
        target,
        commandsFile: join(dataDir, 'commands.jsonl'),
        resultsFile: join(dataDir, 'results.jsonl'),
      };
      await writeFile(join(dataDir, 'hostfacts.json'), JSON.stringify(facts, null, 2), 'utf8');
    } catch (error) {
      logger.warn('bunny_ball.facts.failed', { reason: describeError(error) });
    }
  })();

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    bus.stop();
    probe?.stop();
    commands.stop();
    // ⚠️ **托盘进程要一起收掉** —— 否则它会靠心跳判定插件还活着而一直赖着。
    stopTray();
    // 全屏探针子进程也一起收掉（父进程没了的兜底在 PowerShell 循环里）。
    if (fullscreenWatcherIdleTimer) {
      clearTimeout(fullscreenWatcherIdleTimer);
      fullscreenWatcherIdleTimer = null;
    }
    if (fullscreenWatcher && typeof fullscreenWatcher.stop === 'function') {
      try { fullscreenWatcher.stop(); } catch (e) { /* ignore */ }
    }
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        /* 关不掉就算了 */
      }
    }
    sseClients.clear();
    await new Promise((resolve) => server.close(() => resolve(undefined)));
  };

  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose, port: actualPort };
}
