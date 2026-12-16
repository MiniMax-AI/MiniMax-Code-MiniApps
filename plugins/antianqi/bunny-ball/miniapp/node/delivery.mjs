// @ts-check

/**
 * 入向回注：把小球输入框里的话**送进目标会话**并把回复取回来。
 *
 * ⚠️ **本文件只做「投递」，不做「代答」**：
 *   投递成功 = 目标会话自己跑了一轮，Bunny 的回复来自那条会话本身。
 *   如果实在投不进去，回退路径会**明确标注**自己另开的会话 ——
 *   绝不把「另开一个独立会话」冒充成「接上了主会话」。
 *
 * 逐条尝试的路径（每条都记下真实报错）：
 *   ① continue-host-session：在**目标会话**上直接续跑一轮
 *      （context.agent.run({ text, sessionId })）。
 *      契约说「每个 Mini App 只能续自己创建的会话」，所以这条**可能被宿主拒** ——
 *      拒了就把宿主的原话记下来。
 *   ② host-draft（由页面侧发起）：window.mcode.miniapp.message.append(text)
 *      把话塞进宿主那个会话的输入框，用户确认并回车后由主会话接手。
 *   ③ bunny-agent-session：插件自己持有一个 agent=bunny 的会话。
 *      ⚠️ **这不是主会话** —— 返回值里的 mode 会明说是它。
 *
 * @module miniapp/node/delivery
 */

import {
  DEFAULT_TARGET_AGENT,
  discoverTargetSession,
  targetAgentName,
} from './discover.mjs';

/**
 * 目标 agent 名（Bunny 的 agent）。
 *
 * ⚠️ **参数化**（2026-11-26 多用户适配）：换一台机器、换一个账号，
 *   宿主那边的助手未必叫这个名字。写死会让「本机没有这个助手」
 *   变成一句看不出来的失败。
 *   运行时用 `BUNNY_BALL_TARGET_AGENT` 覆盖，默认仍是 bunny。
 */
export const TARGET_AGENT = DEFAULT_TARGET_AGENT;

/**
 * 中继提示的标记。
 *
 * 中继会话里会出现两类消息：
 *   ① 插件自己发过去的中继提示（带这个标记）—— 不是给用户看的，别混进时间线；
 *   ② 目标会话回过来的答案（不带这个标记）—— 这才是 Bunny 的真实回复。
 */
export const RELAY_MARKER = '[bunny-ball-relay]';

/**
 * 回收提示的标记（读回目标会话里那条 assistant 回复）。
 */
export const RECLAIM_MARKER = '[bunny-ball-reclaim]';

/**
 * 「先问后转」提示的标记（中继会话里调 ask_user 的那一条）。
 *
 * ⚠️ **单独一个标记，不复用 RELAY_MARKER**：两条提示词的**职责不同** ——
 *   RELAY_MARKER 是「原样转发，发完就结束」；
 *   ASK_MARKER 是「先在**这个会话里**用 ask_user 问用户，拿到答案再转发」。
 *   混用会让回收/过滤的判据分不清是哪一种话。
 */
export const ASK_MARKER = '[bunny-ball-ask]';

/**
 * 把错误变成一句话。
 * @param {unknown} error
 * @returns {string}
 */
export function describeError(error) {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return 'unknown_error';
  }
}

/**
 * 单次 `agent.run` 的上限（毫秒）。
 *
 * ⚠️ **为什么必须有上限**：宿主那一轮可能永远不回来（权限等不来人、工具卡住、
 *   会话被别的回合占着）。不设上限的话，这一句就**永远挂着**：
 *   服务端的 HTTP 请求不返回 ⇒ 页面的发送钮和输入框被永久禁用
 *   ⇒ 用户看到的就是「小球卡住了，连字都打不了」。
 *
 * ⚠️ **超时只放弃「等待」，不 abort 宿主那一轮**：宿主明说 dispatch 之后
 *   outcome 就未知了，硬 abort 会把整个运行时进程打死。超时后那一轮可能还在跑，
 *   它的回复仍可能从 hook / 镜像回来 —— 所以超时文案要写清「已送达、回复还在路上」。
 */
export const TURN_TIMEOUT_MS = 30000;

/**
 * 整条投递的上限（毫秒）。
 *
 * 三条尝试路径（直跑 → 中继 → 自有 Bunny 会话）串起来最坏能跑三个 TURN_TIMEOUT_MS；
 * 这里给整条链一个总闸 ⇒ HTTP 请求一定会返回，页面不会永久卡住。
 */
export const DELIVERY_TIMEOUT_MS = 50000;

/**
 * **换一条新中继会话再试一次**时给那一轮的上限（毫秒）。
 *
 * ⚠️ 为什么比整轮更短：整条投递还有总闸（DELIVERY_TIMEOUT_MS），
 *   重试那一轮不能把预算吃光 —— 不然用户等来的是「整条超时」而不是真原因。
 */
export const RELAY_RETRY_TIMEOUT_MS = 15000;

/**
 * 这一轮的回复**是不是已经在小窗里了**。
 *
 * ⚠️ **为什么要有这个判据**（2026-11-27 —— 现场的真凶，实测复现 3 次）：
 *   同一 turnId 的回复**早就落进小窗了**（比失败提示早 10~17 秒），
 *   回收那一轮超时之后又补了一条「回复没取回来」⇒
 *   用户同时看到「回复」和「没取回来」⇒ 判定「小球不能跟我对话」。
 *   ⇒ 写失败提示之前必须先问这一句。
 *
 * @param {{list?: () => any[]}} mirror
 * @param {string} turnId
 * @returns {boolean}
 */
export function replyAlreadyMirrored(mirror, turnId) {
  const turn = String(turnId ?? '').trim();
  if (!turn) return false;
  const rows = typeof mirror?.list === 'function' ? mirror.list() : [];
  return (rows || []).some(
    (item) => item && item.role === 'bunny' && item.turnId && String(item.turnId) === turn
  );
}

/**
 * 回收（读回回复）那一轮的上限（毫秒）。
 *
 * ⚠️ **2026-11-27 从 25s 放宽到 90s（现场证据）**：这个上限管的是
 *   **辅助 Agent 那一轮**（加载 session-manage skill → session_messages → 拼 REPLY=），
 *   **不是**「目标会话那一轮」。
 *   本机实测：辅助轮自己就要 15~30s（冷启动 + 读技能），
 *   而它在投递后 9s 就发出去 —— 目标那一轮还在跑 ⇒ **25s 必然不够**。
 *   本机 4/4 次回收都栽在这上面，措辞与用户现场一字不差：
 *   「宿主这一轮超过 25000ms 没返回（已停止等待；那一轮还在跑，回复到了会自动回到小窗）」。
 *
 * ⚠️ **可配置**：环境变量 `BUNNY_BALL_RECLAIM_TIMEOUT_MS`（自检要能压到很小）。
 */
export const RECLAIM_TIMEOUT_MS = 90000;

/**
 * 回收失败后的**重试间隔**（毫秒）—— 递增。
 *
 * ⚠️ **为什么必须有重试**：回收是**一次性的辅助轮**，它在目标那一轮还在跑的时候
 *   必然取不到回复（辅助轮会回 `REPLY=` 空）。
 *   原来失败就**彻底放弃** ⇒ 长任务的回复永远回不来
 *   （现场：「写个脚本」那条回复再没出现过，浮窗于是被当成「不能直接对话」）。
 *   现在按这个节奏重试，直到目标那一轮真的回完话。
 */
export const RECLAIM_RETRY_DELAYS_MS = [15000, 45000, 90000, 180000];

/**
 * 投递落地后**多久**发起第一次回收（毫秒）。
 *
 * ⚠️ **可配置**（环境变量 `BUNNY_BALL_RECLAIM_DELAY_MS`）：
 *   这个值决定「用户按下发送 → 浮窗开始等回复」的延迟。
 *   9s 是给「目标那一轮很快就跑完」留的余量；目标那一轮要跑很久时，
 *   这 9s 纯属白等（回收必然取不到），真正的回复得靠入向链路。
 */
export const RECLAIM_DELAY_MS = 9000;

/**
 * 第一次回收的延迟：显式 > 环境变量 > 默认值。
 *
 * @param {unknown} explicit
 * @param {Record<string, string | undefined>} [env]
 * @returns {number} 毫秒
 */
export function reclaimDelayMs(explicit, env = process.env) {
  const fromEnv = Number(env && env.BUNNY_BALL_RECLAIM_DELAY_MS);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv;
  return resolveTimeout(explicit, RECLAIM_DELAY_MS);
}

/**
 * 回收重试的间隔（毫秒）—— **可配置**（环境变量，逗号分隔）。
 *
 * ⚠️ 可配置不是为了「调快」，是为了**可测**：自检要把整条重试链
 *   压到几十毫秒跑完，才敢断言「超时之后回复还能补进浮窗」。
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {number[]}
 */
export function reclaimRetryDelaysMs(env = process.env) {
  const raw = String((env && env.BUNNY_BALL_RECLAIM_RETRY_DELAYS_MS) || '').trim();
  if (!raw) return [...RECLAIM_RETRY_DELAYS_MS];
  const list = raw
    .split(',')
    .map((v) => Number(String(v).trim()))
    .filter((v) => Number.isFinite(v) && v > 0);
  return list.length ? list : [...RECLAIM_RETRY_DELAYS_MS];
}

/**
 * 回收轮的上限：显式传 > 显式环境变量 > 默认值。
 *
 * ⚠️ 单独抽出来是为了**可测**：自检要能证明
 *   「环境变量能改上限」以及「没配时也一定有上限」。
 *
 * @param {unknown} explicit
 * @param {Record<string, string | undefined>} [env]
 * @returns {number} 毫秒
 */
export function reclaimTimeoutMs(explicit, env = process.env) {
  const fromEnv = Number(env && env.BUNNY_BALL_RECLAIM_TIMEOUT_MS);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv;
  return resolveTimeout(explicit, RECLAIM_TIMEOUT_MS);
}

/**
 * 算一个时限：显式传了就用显式的，没传就用兜底的。
 *
 * ⚠️ 单独抽出来是为了**可测**：自检要能证明
 *   「不传参数时也一定有上限」（而不是碰巧没传）。
 *
 * @param {unknown} explicit
 * @param {number} fallback
 * @returns {number} 毫秒；0 = 不设限
 */
export function resolveTimeout(explicit, fallback) {
  const fb = Number(fallback) || 0;
  const ex = Number(explicit);
  if (Number.isFinite(ex) && ex > 0) return ex;
  return fb;
}

/**
 * 给一个 promise 加超时上限。
 *
 * ⚠️ **超时 = 放弃等待，不是取消**：底层 promise 继续跑着；
 *   它的 rejection 会被 race 吞掉（不会变成 unhandledRejection）。
 *
 * @template T
 * @param {Promise<T>} promise
 * @param {number} timeoutMs
 * @param {string} [label] 超时文案里说的这一步叫什么
 * @returns {Promise<T>}
 */
export function withTimeout(promise, timeoutMs, label) {
  const ms = Number(timeoutMs) || 0;
  if (!ms) return Promise.resolve(promise);
  let timer = null;
  const guard = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), ms);
  });
  return Promise.race([
    Promise.resolve(promise).then((value) => ({ value })),
    guard,
  ]).then((r) => {
    if (timer) clearTimeout(timer);
    if (r && r.timedOut) {
      const error = new Error(
        (label ? label + ' ' : '') + '超过 ' + ms + 'ms 没返回（已停止等待）'
      );
      error.timeout = true;
      error.timeoutMs = ms;
      error.label = String(label || '');
      throw error;
    }
    return /** @type {any} */ (r).value;
  });
}

/**
 * 宿主说「找不到这条会话」的那句原话（2026-11-26 拆成独立判据）。
 *
 * ⚠️ 这句话有两种来源，**都意味着「手里这条 id 投不进去」**：
 *   · 目标会话**在本机根本不存在** —— 换个用户换台机器，随包分发的那条写死 id
 *     就是这种（那台机器上压根没有这条会话）。
 *   · 目标会话在，但 **Mini App 不能直接续它** —— Bunny 主会话就是这种
 *     （它是宿主自己建的，不在小球自己的会话册子里）。
 */
export const HOST_SESSION_NOT_FOUND = 'Mini App Agent session was not found';

/**
 * 宿主那句「找不到这条会话」出现了吗？
 * @param {unknown} error
 * @returns {boolean}
 */
export function looksLikeUnreachableTarget(error) {
  const text = String(error ?? '');
  if (!text) return false;
  return /mini app agent session was not found/i.test(text);
}

/**
 * 这段报错是不是在说「**目标会话**没了」（真的不在了）。
 *
 * ⚠️ **和「宿主不认这条会话」分开**（2026-11-26 拆开）：
 *   · 「目标没了」   = 这条会话在本机**根本不存在**。
 *   · 「宿主不认它」 = 宿主那句 "Mini App Agent session was not found" ——
 *                     说的是「Mini App 不能直接续别人的会话」，**会话本身可能好得很**
 *                     （Bunny 主会话就是这种：它是宿主自己建的）。
 *   两者都意味着「继续按这条 id 投是白投」，但含义不同 ⇒ 分成两个判据。
 *   兜底用的是**并集**，见 looksLikeTargetUnusable。
 *
 * @param {unknown} error
 * @returns {boolean}
 */
export function looksLikeMissingTarget(error) {
  const text = String(error ?? '');
  if (!text) return false;
  if (/mini app agent is unavailable/i.test(text)) return false;
  // ⚠️ 宿主那句「找不到这条会话」**不算**「目标没了」（它可能只是小球没权限直接续它）
  if (looksLikeUnreachableTarget(text)) return false;
  return /(session[^\n]{0,60}not found|not found[^\n]{0,40}session|no such session|session does not exist|session not exist|目标会话[^\n]{0,20}不存在|会话[^\n]{0,20}不存在|找不到会话)/i.test(text);
}

/**
 * **兜底判据**：手里这条 id 投不进去了（目标没了 **或** 宿主不认这条会话）。
 *
 * ⚠️ **为什么必须有这个并集**（现场证据：另一位使用者的机器上
 *   三条投递路全败，直跑报的就是宿主那句 "Mini App Agent session was not found"）：
 *   只看「目标没了」的话，中继失败时往往只报一句 TURN_FAILED ——
 *   宿主那句真正的原话被吃掉了 ⇒ 兜底**从不触发** ⇒
 *   退到 ③「另开一条空会话」的假成功（界面还不显示，用户看不出来）。
 *
 * ⚠️ **为什么不会「把用户的话发到错的会话」**：
 *   · 兜底**只**回退到自动发现 —— 也就是**本机 bunny 助手自己的主会话**
 *     （见 discover.mjs：宿主库反查 main_session_id），不是「随便找一条会话」；
 *   · 自动发现解析出**同一条**时，兜底**拒绝投递**（宁可失败也不发错）；
 *   · 兜底命中后会把新目标**写回 state 落盘**，下次直接用对的那条。
 *
 * ⚠️ 「Mini App Agent is unavailable」**不算**：那是 Agent 通道还没就绪，
 *   重试就行，跟目标会话没关系。
 *
 * @param {unknown} error
 * @returns {boolean}
 */
export function looksLikeTargetUnusable(error) {
  const text = String(error ?? '');
  if (!text) return false;
  if (/mini app agent is unavailable/i.test(text)) return false;
  return looksLikeUnreachableTarget(text) || looksLikeMissingTarget(text);
}

/**
 * ⚠️⚠️ **对外的失败说明**（2026-11-28 · izzy 现场 bug 修）。
 *
 * 内部的三条投递路径（continue-host-session / agent-peer-relay / bunny-agent-session）
 * 与宿主错误体（`{"code":"TURN_FAILED","message":"…"}`）**都是实现细节**：
 * 用户看不懂，也不该看 —— 之前它们被原样拼进气泡与状态行，
 * 浮窗里直接露出内部协议名与宿主错误体
 * （现场截图：`投递失败: continue-host-session: json: … agent-peer-relay: {"code":"TURN_FAILED",…}`）。
 *
 * ⇒ 这里出**一份干净的**说法：**一句结论 + 一步下一步**。
 *    内部明细只写日志（logger.warn），**不进任何用户可见文本**。
 *
 * @type {Readonly<Record<string, {title: string, action: string}>>}
 */
export const DELIVERY_ISSUE_TALK = Object.freeze({
  'session-missing': {
    title: '目标会话不在了 —— 消息没能送过去',
    action: '先到主对话确认那条会话还在，回来点「重试」再投一次。',
  },
  'relay-busy': {
    title: '中继会话正在忙 —— 上一条还没跑完',
    action: '插件已经自动排队了；等几秒，或点「重试」再投一次。',
  },
  'turn-failed': {
    title: '助手那一轮跑失败了 —— 消息没能送进目标会话',
    action: '点「重试」再试一次；反复失败就去主对话里直接说一遍。',
  },
  'no-target': {
    title: '没找到要发过去的会话',
    action: '先在主对话里说一句话（或确认目标会话），再点「重试」。',
  },
  'timeout': {
    title: '这次发送超时了，没等到回执',
    action: '先到目标会话里确认一下；没收到再点「重试」重发。',
  },
  'unknown': {
    title: '这次没发出去',
    action: '点「重试」再试一次；若一直失败，去主对话里直接说一遍。',
  },
});

/** 中继类策略（失败才是真正原因的那几条）。 */
const RELAY_STRATEGIES = [
  'agent-peer-relay', 'agent-peer-relay-fallback', 'bunny-agent-session',
  'relay-session', 'peer-relay',
];

/**
 * 内部 attempts ⇒ 一条**干净**的失败说明。
 *
 * ⚠️ **被跳过的那条不算原因**（skipped=true）：
 *   「目标是隐藏的主会话」是架构内的必然（宿主不许 Mini App 直连），
 *   拿它当失败原因 ⇒ 用户看到一句莫名其妙的「隐藏的主会话」。
 *
 * @param {any[]} attempts
 * @returns {{kind: string, title: string, action: string}}
 */
export function classifyDeliveryAttempts(attempts) {
  const list = (Array.isArray(attempts) ? attempts : []).filter(Boolean);
  const real = list.filter((item) => item && item.skipped !== true);
  const text = real.map((item) => String(item.error || '')).join('\n');
  const fromRelay = real.some((item) => RELAY_STRATEGIES.indexOf(String(item.strategy || '')) >= 0);
  let kind = 'unknown';
  if (real.some((item) => String(item.strategy || '') === 'not-connected')) {
    kind = 'no-target';
  } else if (/session_busy|SESSION_BUSY|\bbusy\b|正在忙|正在运行|already running/i.test(text)) {
    kind = 'relay-busy';
  } else if (/超时|timeout|超过\s*\d+ms|没等到回执/i.test(text)) {
    kind = 'timeout';
  } else if (/TURN_FAILED|turn failed|轮次失败/i.test(text)) {
    kind = 'turn-failed';
  } else if (/session was not found|SESSION_NOT_FOUND|REQUEST_NOT_FOUND|no such session|会话不存在|目标会话[^\n]{0,20}不存在|找不到会话/i.test(text)) {
    // ⚠️ 直连那句不算（架构内必然）⇒ 只有中继那边报「不在了」才算。
    kind = fromRelay ? 'session-missing' : 'unknown';
  }
  const talk = DELIVERY_ISSUE_TALK[kind] || DELIVERY_ISSUE_TALK.unknown;
  return { kind, title: talk.title, action: talk.action };
}

/**
 * 内部 attempts ⇒ **一句能直接进界面**的话。
 *
 * @param {any[]} attempts
 * @returns {string}
 */
export function publicDeliveryText(attempts) {
  const issue = classifyDeliveryAttempts(attempts);
  return sanitizeUserText(issue.title + ' ' + issue.action);
}

/**
 * 把**来路不明的文本**洗成能进用户界面的样子。
 *
 * ⚠️ **为什么分类之后还要洗一遍**：
 *   宿主错误体、会话 id、内部策略名可能从**别的路径**漏进来
 *   （现场就有宿主错误体带 `json:` 前缀的实例）⇒ 最后一道闸：
 *   界面上的文本里不许出现 JSON 错误体、内部策略名、内部 code、会话 id。
 *
 * @param {unknown} text
 * @returns {string}
 */
export function sanitizeUserText(text) {
  let out = String(text ?? '');
  if (!out) return '';
  // ① JSON 错误体（{"code":…} / […]）—— 先整块抹掉，别让碎片漏成半句。
  out = out.replace(/\[[^\]\n]{0,400}\]/g, ' ').replace(/\{[^\}\n]{0,400}\}/g, ' ');
  // ② 内部策略名 / 内部 code / 宿主那句固定话术。
  out = out.replace(
    /continue-host-session|agent-peer-relay-fallback|agent-peer-relay|bunny-agent-session|host-draft|relay-session|peer-relay|not-connected|TURN_FAILED|SESSION_BUSY|SESSION_NOT_FOUND|REQUEST_NOT_FOUND|MiniApp Agent[^，。\n]{0,40}/gi,
    ' ',
  );
  // ③ 会话 id（mvs_ + 十六进制）—— 界面上的话里不出现任何会话 id。
  out = out.replace(/mvs_[0-9a-f]{8,64}/gi, ' ');
  // ④ 收尾：空白折叠 + 清掉空括号与悬空的冒号。
  out = out.replace(/[ \t]+/g, ' ').replace(/（\s*）/g, '').replace(/[：:]\s*$/, '').trim();
  return out;
}

/**
 * 中继那一轮挂了、而且**像是这条中继会话本身的问题**
 * （busy / 已被关掉 / 轮次失败）⇒ 换一条全新的中继会话值得一试。
 *
 * ⚠️ 「宿主 Agent 通道还没就绪」**不算**（那是通道问题，重试同一条会话也没用）。
 *
 * @param {unknown} error
 * @returns {boolean}
 */
export function looksLikeRelaySessionUnusable(error) {
  const text = String(error ?? '');
  if (!text) return false;
  if (/mini app agent is unavailable|宿主 Agent 通道还没就绪/i.test(text)) return false;
  return /TURN_FAILED|turn failed|session_busy|SESSION_BUSY|already running|is running|not found|no such session|会话[^\n]{0,20}(不存在|已被关闭)|一轮只能有一个|已经在跑/i.test(text);
}

/**
 * 读一个会话挂在哪个 agent 上。
 * @param {any} context
 * @param {string} sessionId
 * @returns {Promise<{agent: string, reason: string}>}
 */
async function sessionAgent(context, sessionId) {
  const agent = context?.agent;
  if (!agent || typeof agent.session !== 'function') {
    return { agent: '', reason: '宿主没有提供 agent.session()' };
  }
  try {
    const detail = await agent.session(sessionId);
    return { agent: String(detail?.agent ?? ''), reason: '' };
  } catch (error) {
    return { agent: '', reason: 'agent.session() 调用失败：' + describeError(error) };
  }
}

/**
 * 定出「目标会话」。
 *
 * 优先级：
 *   1. 用户手动固定的（state.targetSessionId）
 *   2. 镜像层学到的（hook 事件里带来的那个会话）
 *   3. 自动发现（见 discover.mjs）：
 *      ① 宿主 SQLite 的 `agents` 表反查本机 `bunny` 的 `main_session_id`
 *         —— **Bunny 主会话是 hidden 的，宿主会话列表里看不到它，只有库里有**；
 *      ② 退路是 agent.sessions() 列表里 agent 名对得上的那条。
 *
 * ⚠️ **一条都没有 ⇒ 返回 sessionId='' 且带上原因**，
 *   调用方必须把它当成「未连接」处理（**不许**静默另开会话冒充连上了）。
 *
 * @param {{context: any, state: any, mirror: any, forceAuto?: boolean,
 *   hostHome?: string, agentName?: string, dataDir?: string}} deps
 * @returns {Promise<{sessionId: string, source: string, agentName: string, title: string, reason: string}>}
 */
export async function resolveTargetSession({
  context,
  state,
  mirror,
  forceAuto = false,
  hostHome = '',
  agentName = '',
  dataDir = '',
}) {
  // ⚠️ **forceAuto = 强制走自动发现**：跳过「固定的」和「镜像学到的」这两条。
  //   只在**已经确认目标会话真的没了**的时候才用（见 deliver 里的回退）——
  //   盲目回退会把用户的话发到错的会话里去。
  const pinned = forceAuto ? '' : String(state?.data?.targetSessionId ?? '').trim();
  if (pinned) {
    const detail = await sessionAgent(context, pinned);
    // ⚠️ **source 要说实话**（2026-11-26）：存档里这条 id 可能是**兜底自动查出来的**
    //   （targetAuto=true，source='host-db'）⇒ 界面该说「自动发现的」，
    //   而不是「你固定的那条」。用户手动固定的才叫 pinned。
    const auto = Boolean(state?.data?.targetAuto);
    const rememberedSource = String(state?.data?.targetSource ?? '').trim();
    return {
      sessionId: pinned,
      source: auto ? (rememberedSource || 'auto') : 'pinned',
      // ⚠️ **这条 id 是机器自动查出来的，还是用户自己钉的？**
      //   界面要能说清楚（「自动发现」vs「你指定的」），
      //   投递那边也要据此决定要不要把它落盘。
      auto: Boolean(auto),
      agentName: detail.agent || String(state?.data?.targetAgentName || ''),
      title: '',
      // ⚠️ **这条会话在宿主列表里在不在列**（2026-11-27）：
      //   hidden ⇒ 宿主不许 Mini App 直连 ⇒ 投递要直接走中继。
      visibility: String(state?.data?.targetVisibility || ''),
      reason: detail.reason,
    };
  }

  const learned = forceAuto ? '' : String(mirror?.boundSessionId ?? '').trim();
  if (learned) {
    const detail = await sessionAgent(context, learned);
    return {
      sessionId: learned,
      source: String(mirror?.boundSource || 'hook'),
      auto: false,
      agentName: detail.agent,
      title: '',
      reason: detail.reason,
    };
  }

  // ③ 自动发现：宿主库反查（准）→ agent.sessions() 遍历（宽）。
  //    ⚠️ 发现不到就**明确落到「未连接」**（带着原因）——
  //      绝不在这里悄悄另开一条会话顶上去（那是假连接）。
  const discovered = await discoverTargetSession({
    context,
    hostHome,
    agentName: agentName || targetAgentName(),
    dataDir,
  });
  if (discovered.ok) {
    return {
      sessionId: discovered.sessionId,
      source: discovered.source,
      // ⚠️ **自动发现的 ⇒ auto=true**（2026-11-27 补）：
      //   投递那边据此把它**落盘**（原来只有 ②.5 兜底命中才写回 ⇒
      //   正常路径上每次投递都要重查宿主库，targetAuto 永远是 false）。
      auto: true,
      agentName: discovered.agentName,
      title: discovered.title,
      // ⚠️ 宿主库查得到这条会话的 visibility（hidden / 可见）——
      //   投递路径要按它决定（见 deliverInner 的注释）。
      visibility: String(discovered.visibility || ''),
      reason: '',
    };
  }
  return {
    sessionId: '',
    source: 'none',
    auto: false,
    agentName: discovered.agentName,
    title: '',
    reason: discovered.reason,
  };
}

/**
 * 中继会话 —— 插件自己持有的、**非 Bunny** 的普通会话。
 *
 * 为什么要单独造一个：宿主给「写进别的会话」这件事留的唯一入口是内置工具
 * session_send，而 Mini App 的 Node 侧**没有**这个 API（context.agent 只有
 * run/answer/create/sessions/session/agents/models）。但它派出去的 Agent 回合
 * 有 —— 宿主明说回合跑的是「该 Agent 的完整能力」。
 *
 * ⚠️ **中继会话不能是 Bunny 自己的会话**（宿主硬规则，见宿主源码
 *   mavis-tool-adapters.js 的两个检查）：
 *   · requireBunnyTarget：调用方是 Bunny 时，只准给自己派出去的任务会话发消息；
 *   · requireNotToBunny：调用方是任务会话时，不准给 Bunny 的普通对话发消息。
 *   ⇒ 中继会话必须既不是 Bunny、也不是任务会话 —— Mini App 用 agent.create()
 *     建出来的正好是这种普通根会话。
 *
 * @param {{context: any, state: any}} deps
 * @returns {Promise<string>}
 */
export async function ensureRelaySession({ context, state, purpose = 'relay' }) {
  // ⚠️ **答案回灌用自己那个中继会话**（2026-11-26 加）：
  //   「一个会话一轮只能有一个 run」⇒ 和正常中继共用一个会话会撞 BUSY。
  // ⚠️⚠️ **「先问后转」那条腿也必须自己一个会话**（2026-11-28 · izzy 现场 bug 修）：
  //   「一个会话一轮只能有一个 run」⇒ 问卷中继与正常中继共用一条 ⇒ 撞车 ⇒
  //   宿主回一句笼统的 TURN_FAILED（现场两个不同 agent 的轮次报同一个错，就是这么来的）。
  const field =
    purpose === 'reclaim'
      ? 'reclaimSessionId'
      : purpose === 'answer'
        ? 'answerSessionId'
        : purpose === 'ask'
          ? 'askSessionId'
          : 'relaySessionId';
  const existing = String(state?.data?.[field] ?? '').trim();
  if (existing) return existing;
  const agent = context?.agent;
  if (!agent || typeof agent.create !== 'function') {
    throw new Error('宿主没有提供 agent.create()');
  }
  let wanted = '';
  // ⚠️ **目标 agent 名是参数化的**（见 targetAgentName）：中继会话必须既不是
  //   目标 agent、也不是任务会话 ⇒ 排除它。
  const want = targetAgentName();
  if (typeof agent.agents === 'function') {
    try {
      const agents = agent.agents()?.agents || [];
      const primary = agents.find((item) => item?.primary && String(item?.name) !== want);
      const other = agents.find((item) => String(item?.name) !== want);
      const pick = primary || other;
      if (pick?.name) wanted = String(pick.name);
    } catch {
      wanted = '';
    }
  }
  const created = await agent.create(wanted ? { agent: wanted } : {});
  const sessionId = String(created?.sessionId ?? '');
  if (!sessionId) throw new Error('session_create_failed');
  await state?.setRelaySession?.(sessionId, purpose);
  return sessionId;
}

/**
 * 造中继提示词。
 *
 * @param {string} text 用户在小球里打的话
 * @param {string} targetSessionId 目标会话 id
 * @returns {string}
 */
export function buildRelayPrompt(text, targetSessionId) {
  return [
    RELAY_MARKER,
    '你是桌面悬浮球（Bunny 悬浮球插件）的中继。你只有一件事要做：',
    '把下面这句话原封不动送进指定会话，再把那边的回复带回来。',
    '不要自己做任务、不要改写内容、不要加你自己的解释。',
    '',
    '目标会话 id：' + targetSessionId,
    '',
    '要送过去的话（原文照发，前后不要加任何东西）：',
    '<<<',
    String(text ?? ''),
    '>>>',
    '',
    '步骤：',
    '1. 加载 session-dispatch skill，用 session_send 把上面那段话发给目标会话。',
    '2. **不要等那边的回复**，发出去就结束。',
    '3. 最终回复严格用这个格式，不要写别的：',
    '   第一行 SEND_TURN_ID=<session_send 返回的 turn id>',
    '   如果发送失败，第一行改成 SEND_ERR=<宿主给的原话报错>',
  ].join('\n');
}

/**
 * 造**回收**提示词 —— 读回目标会话里那一轮的 assistant 回复原文。
 *
 * @param {string} targetSessionId
 * @param {string} turnId
 * @returns {string}
 */
export function buildReclaimPrompt(targetSessionId, turnId, sentText) {
  return [
    RECLAIM_MARKER,
    '你要把目标会话里最新一条 assistant 回复的原文取回来，原样交给调用方。',
    '不要总结、不要改写、不要加解释、不要评价内容。',
    '',
    '目标会话 id：' + targetSessionId,
    '这一轮的 turn id：' + turnId,
    '这一轮用户说的话（用来定位，别取错回复）：',
    '<<<' + String(sentText ?? '') + '>>>',
    '',
    '步骤：',
    '1. 加载 session-manage skill，用 session_messages 读目标会话最近的消息（limit 8）。',
    '2. 在里面找到正文与上面「这一轮用户说的话」完全一致的那条 user 消息，',
    '   取**紧跟它之后的第一条 assistant 消息**的正文（msg_content）。',
    '   找不到那条 user 消息时，退而取最后一条 assistant 消息。',
    '   如果有 tool_use 之类的噪声块，只取真正的文字正文。',
    '3. 最终回复只写一行，不要写别的：',
    '   REPLY=<正文原文>',
    '   找不到就写 REPLY=',
  ].join('\n');
}

/**
 * 解析中继 Agent 的最终回复。
 *
 * @param {string} raw
 * @returns {{sentTurnId: string, sendError: string, reply: string}}
 */
export function parseRelayReport(raw) {
  const text = String(raw ?? '');
  const turnMatch = /SEND_TURN_ID\s*=\s*([^\s\r\n]+)/i.exec(text);
  const errMatch = /SEND_ERR\s*=\s*([\s\S]*?)(?:\r?\n\s*REPLY\s*=|$)/i.exec(text);
  const replyMatch = /REPLY\s*=\s*([\s\S]*)$/i.exec(text);
  return {
    sentTurnId: turnMatch ? turnMatch[1].trim() : '',
    sendError: errMatch ? errMatch[1].trim() : '',
    reply: replyMatch ? replyMatch[1].trim() : '',
  };
}

/**
 * 造「先问后转」的中继提示词 —— ask_user 的**等效可点版**走的就是这条。
 *
 * ⚠️ **为什么要让中继自己问**：宿主主对话里那张 ask_user 卡片**到不了浮窗**
 *   （宿主建问卷时只扇出全局事件 + IM 渠道，桌面主对话不走渠道路）。
 *   而中继会话是**小球自己持有的普通根会话**（agent.create 建的）⇒
 *   宿主把它当成 Mini App 会话 ⇒ 里面的 ask_user 走 legacy 协议：
 *   **不阻塞**，问卷落在 run 结果的 pendingQuestion 里，正好交给浮窗渲染。
 *
 * ⚠️ **提示词必须把「什么时候问、问完怎么转」写死**，否则中继会自己把话发了，
 *   决策点就又跑回主对话去了（卡片还是到不了浮窗）。
 *
 * @param {string} text 用户在小球里打的话（要问的那件事）
 * @param {string} targetSessionId 目标会话 id
 * @returns {string}
 */
export function buildAskRelayPrompt(text, targetSessionId) {
  return [
    ASK_MARKER,
    '你是桌面悬浮球（Bunny 悬浮球插件）的中继。用户在小球里说了一句话，',
    '**这句话里有需要他自己拍板的地方** —— 你要先把这个问题问到他手里，',
    '拿到他的选择之后，再带着答案把事情交给目标会话。',
    '',
    '目标会话 id：' + targetSessionId,
    '',
    '用户说的话（原文照发，前后不要加任何东西）：',
    '<<<',
    String(text ?? ''),
    '>>>',
    '',
    '步骤：',
    '1. **先问，别先发**：用 ask_user 工具（mode=questionnaire）向他提**一个**问题',
    '   （只有一个步骤，不要连环问）：',
    '   - question = 这句话里需要他拍板的那件事，用中文直说，别客套；',
    '   - options 给 2–4 个**互斥**的选项，每个 label 写成一句话（带上对他的影响），',
    '     id 用 a / b / c / d；',
    '   - selectionMode 用 single；allowOther 用 true；',
    '   - **不要**在正文里写问题，**不要**替他自己选。',
    '2. 工具调用完这一轮就结束（宿主会把问卷送到悬浮球，他点完才会继续）。',
    '   你现在**什么都不要发**，也不要写最终回复。',
    '3. 他回答之后，宿主会把「问题 + 他的选择」作为一条新消息送到你这里。这时：',
    '   - 用 session_send 把「用户说的话」和「他的选择」一起发进目标会话',
    '     （正文 = 用户原话，另起一行写「用户选择：<选项原文>」）；',
    '   - 最终回复第一行写 SEND_TURN_ID=<session_send 返回的 turn id>。',
    '',
    '⚠️ 不要改写用户的话、不要总结、不要加你自己的判断。',
  ].join('\n');
}

/**
 * 跑一次「先问后转」的中继轮次。
 *
 * ⚠️ **这一轮不投递**：它的产出是**一张问卷**（宿主 pendingQuestion），
 *   等用户在浮窗里点完，才由下一轮把答案送进目标会话。
 *
 * @param {{context: any, state: any, text: string, targetSessionId: string,
 *   signal?: AbortSignal, timeoutMs?: number}} params
 * @returns {Promise<{ok: boolean, sessionId: string, turnId: string, text: string,
 *   status: string, error: string, pendingQuestion: any}>}
 */
export async function relayAskTurn({ context, state, text, targetSessionId, signal, timeoutMs }) {
  const ready = await waitForAgentChannel(context, { timeoutMs: 10000 });
  if (!ready.ok) throw new Error('宿主 Agent 通道还没就绪：' + ready.error);
  // ⚠️⚠️ **问卷中继自己一条会话**（2026-11-28 · izzy 现场 bug 修）：
  //   「一个会话一轮只能有一个 run」⇒ 与正常中继共用一条 ⇒ 撞车 ⇒
  //   宿主只回一句笼统的 TURN_FAILED（现场两个 agent 的轮次报同一个错）。
  const relaySessionId = await ensureRelaySession({ context, state, purpose: 'ask' });
  const run = await runTurn({
    context,
    text: buildAskRelayPrompt(text, targetSessionId),
    sessionId: relaySessionId,
    signal,
    timeoutMs: resolveTimeout(timeoutMs, TURN_TIMEOUT_MS),
  });
  return {
    ...run,
    sessionId: relaySessionId,
    targetSessionId: String(targetSessionId ?? ''),
    pendingQuestion: run.pendingQuestion ?? null,
  };
}

/**
 * 插件自己持有的 Bunny 会话（回退路径用）。
 * @param {{context: any, state: any}} deps
 * @returns {Promise<string>}
 */
export async function ensureBunnySession({ context, state }) {
  const existing = String(state?.data?.bunnySessionId ?? '').trim();
  if (existing) {
    const detail = await sessionAgent(context, existing);
    // 会话还在就用；读不到就（可能只是 session.read 不可用）也先用着。
    if (!detail.agent || detail.agent === targetAgentName()) return existing;
  }
  const agent = context?.agent;
  if (!agent || typeof agent.create !== 'function') {
    throw new Error('宿主没有提供 agent.create()');
  }
  let wanted = '';
  const want = targetAgentName();
  if (typeof agent.agents === 'function') {
    try {
      const listed = await agent.agents();
      const names = (listed?.agents || []).map((item) => String(item?.name ?? ''));
      if (names.includes(want)) wanted = want;
    } catch {
      wanted = '';
    }
  }
  // ⚠️ **本机没有这个 agent ⇒ 明确报错**（别静默开一条没有该 agent 的会话）。
  if (!wanted) {
    throw new Error('本机没有名为 ' + want + ' 的助手，无法另开它自己的会话');
  }
  const created = await agent.create(wanted ? { agent: wanted } : {});
  const sessionId = String(created?.sessionId ?? '');
  if (!sessionId) throw new Error('session_create_failed');
  await state?.setBunnySession?.(sessionId);
  return sessionId;
}

/**
 * 插件自己那条 Bunny 会话 —— **只在它已经存在时**返回，**绝不偷偷新建**。
 *
 * ⚠️ 为什么必须和「新建」分开（2026-11-27 · A）：
 *   「另开一条会话」是**用户点了「连不上，点一下继续」之后**才发生的事。
 *   投递链路里如果顺手新建一条，用户就分不清「我正在用的主对话」和「一条空会话」——
 *   那正是当初判为「假成功」的那件事。
 *   ⇒ 投递时**只准用**用户自己点出来的那条；没有 ⇒ 如实报「未连接」。
 *
 * @param {{context: any, state: any}} deps
 * @returns {Promise<string>} 会话 id（没有就空串）
 */
export async function ownBunnySessionIfAlive({ context, state }) {
  const existing = String(state?.data?.bunnySessionId ?? '').trim();
  if (!existing) return '';
  const detail = await sessionAgent(context, existing);
  // ⚠️ 读不到（session.read 没生效）时**照样用着** —— 与 ensureBunnySession 同一口径。
  if (!detail.agent || detail.agent === targetAgentName()) return existing;
  return '';
}

/**
 * 投进**插件自己那条 Bunny 会话**，并**明确标成降级**（不是用户的主对话）。
 *
 * ⭐ 这是「连不上，点一下继续」那条腿的**唯一实现**（2026-11-27 · A）：
 *   · 用户点一下 ⇒ 服务端 agent.create 自建一条 Bunny 会话；
 *   · 之后每条消息都投进它 ⇒ 消息**真的进了那条会话**（不是静默失败）；
 *   · 状态**必须**说清「这是另开的一条，不是你正在用的主对话」。
 *
 * @param {{context: any, state: any, text: string, signal?: AbortSignal,
 *   sessionId?: string, createIfMissing?: boolean, degradedReason?: string}} params
 * @returns {Promise<{ok: boolean, mode: string, sessionId: string, turnId: string, text: string,
 *   target: any, attempts: any[], degraded: boolean, degradedReason: string, reason: string}>}
 */
async function deliverToOwnBunnySession({
  context,
  state,
  text,
  signal,
  sessionId,
  createIfMissing,
  degradedReason,
}) {
  const reason = String(degradedReason || '');
  try {
    let sid = String(sessionId || '');
    if (!sid) {
      sid = createIfMissing
        ? await ensureBunnySession({ context, state })
        : await ownBunnySessionIfAlive({ context, state });
    }
    if (!sid) {
      return { ok: false, mode: 'failed', sessionId: '', turnId: '', text: '', reason: '没有可用的自有 Bunny 会话' };
    }
    const run = await runTurn({ context, text, sessionId: sid, signal });
    const attempt = {
      strategy: 'bunny-agent-session',
      ok: run.ok === true,
      sessionId: run.sessionId || sid,
      error: run.ok === true ? '' : (run.error || ('status=' + run.status)),
    };
    if (!run.ok) {
      return {
        ok: false,
        mode: 'failed',
        sessionId: run.sessionId || sid,
        turnId: '',
        text: '',
        target: { sessionId: run.sessionId || sid, source: 'own-session', agentName: targetAgentName(), title: '', degraded: true, degradedReason: reason },
        attempts: [attempt],
        degraded: true,
        degradedReason: reason,
        reason: attempt.error || '没能投进自有会话',
      };
    }
    return {
      ok: true,
      mode: 'bunny-agent-session',
      sessionId: run.sessionId || sid,
      turnId: run.turnId,
      text: run.text,
      target: {
        sessionId: run.sessionId || sid,
        source: 'own-session',
        agentName: targetAgentName(),
        title: '',
        degraded: true,
        degradedReason: reason,
      },
      attempts: [attempt],
      degraded: true,
      degradedReason: reason,
      reason,
    };
  } catch (error) {
    const why = describeError(error);
    return {
      ok: false,
      mode: 'failed',
      sessionId: '',
      turnId: '',
      text: '',
      target: { sessionId: '', source: 'own-session', agentName: targetAgentName(), title: '', degraded: true, degradedReason: reason },
      attempts: [{ strategy: 'bunny-agent-session', ok: false, error: why }],
      degraded: true,
      degradedReason: reason,
      reason: why,
    };
  }
}

/**
 * 跑一轮并把回复拿回来。
 *
 * @param {{context: any, text: string, sessionId: string, agent?: string, signal?: AbortSignal,
 *   timeoutMs?: number, onLate?: (result: any) => void}} params
 *   onLate —— **超时之后**宿主那一轮跑完时的回调（迟到的结果不丢弃）。
 * @returns {Promise<{ok: boolean, sessionId: string, turnId: string, text: string, status: string, error: string}>}
 */
export async function runTurn({ context, text, sessionId, agent, signal, timeoutMs, onLate }) {
  const payload = { text };
  if (sessionId) payload.sessionId = sessionId;
  if (agent) payload.agent = agent;
  const limit = resolveTimeout(timeoutMs, TURN_TIMEOUT_MS);

  // ⚠️ **不要传 onEvent**（宿主规则见 宿主插件开发文档 宿主运行时文档
  //   的 Interaction 一节）：宿主把「这一轮传了 onEvent」当作**有人能回答**，
  //   于是 Agent 的 permission.requested 会一直等着 Mini App 回话。
  //   小球不替用户决定工具权限（allowOnce / deny 都该由用户来），
  //   所以这里不挂 onEvent：宿主会走它自己的确认流程 ——
  //   会话正开在聊天侧栏里就由用户在那儿点；没人能回答就直接拒掉并告诉模型。
  //   （不挂 onEvent 时 reply 仍从 result.text 拿得到。）
  // ⚠️ **这里必须有时限**：宿主那一轮可能永远不回来（等权限、等工具、会话被占着）。
  //   没有上限 ⇒ 这一句永远挂着 ⇒ HTTP 请求不返回 ⇒ 页面永久禁用发送钮。
  //   超时**只放弃等待**，不 abort 宿主那一轮（dispatch 之后 outcome 未知，
  //   硬 abort 会把整个运行时进程打死）⇒ 那一轮可能还在跑，回复仍可能回来。
  let result;
  // ⚠️⚠️ **迟到的这一轮不丢弃**（2026-11-27 补）：
  //   超时只是「**不再等**」，宿主那一轮**还在跑**（withTimeout 不 abort）。
  //   它跑完时的结果照样有用 —— 回收轮迟到的回复就靠这条救回来。
  //   ⇒ 挂一个续命处理器，把最终结果交给调用方（onLate）。
  const pending = Promise.resolve(
    context.agent.run(payload, {
      ...(signal ? { signal } : {}),
    })
  );
  if (typeof onLate === 'function') {
    pending.then(
      (late) => {
        try {
          onLate(late);
        } catch {
          /* 迟到结果用不上就算了 */
        }
      },
      () => {
        /* 迟到的是失败：交给调用方自己的错误处理 */
      }
    );
  }
  try {
    result = await withTimeout(pending, limit, '宿主这一轮');
  } catch (error) {
    if (error && error.timeout) {
      return {
        ok: false,
        sessionId: String(sessionId ?? ''),
        turnId: '',
        text: '',
        status: 'timeout',
        timedOut: true,
        pendingQuestion: null,
        // ⚠️ **措辞要说清「已经送出去了」**（2026-11-27 改）：
        //   旧措辞「那一轮可能还在跑，也可能已经发出去了」把用户搞糊涂了（它其实是**已送达**）——
        //   投递被接受是**既成事实**，要说的是「已送达，回复还在路上」。
        error:
          '宿主这一轮超过 ' + limit + 'ms 没返回（已停止等待；那一轮还在跑，回复到了会自动回到小窗）',
      };
    }
    // ⚠️ **真错误照旧往上抛**：原来怎么记的，现在还怎么记（别改既有语义）。
    throw error;
  }

  const status = String(result?.status ?? '');
  const reply = String(result?.text ?? '');
  return {
    ok: status === 'finished' || !!reply,
    sessionId: String(result?.sessionId ?? sessionId ?? ''),
    turnId: String(result?.turnId ?? ''),
    text: reply,
    status,
    timedOut: false,
    // ⚠️ **pendingQuestion 要原样带出来**：中继会话里调 ask_user 走 legacy 协议，
    //   那一轮**不阻塞**、问卷落在结果里（宿主侧：Mini App 会话不走 v2 sync）。
    //   这是浮窗那张「可点卡」的唯一数据来源。
    pendingQuestion: result?.pendingQuestion ?? null,
    error: result?.error ? describeError(result.error) : status === 'error' ? 'agent_status_error' : '',
  };
}

/**
 * 等宿主的 Agent 通道就绪。
 *
 * ⚠️ **必须有这一步**：宿主规定 Agent 通道只在 runtime **激活之后**才可用。
 *   runtime 刚起来的瞬间去打它，会拿到「Mini App Agent is unavailable」；
 *   更糟的是「outcome is unknown after dispatch」—— 那种情况宿主会把整个进程打死。
 *
 * @param {any} context
 * @param {{timeoutMs?: number, stepMs?: number}} [options]
 * @returns {Promise<{ok: boolean, agents: any[], error: string}>}
 */
export async function waitForAgentChannel(context, options = {}) {
  const timeoutMs = Number(options.timeoutMs ?? 10000);
  const stepMs = Number(options.stepMs ?? 300);
  const deadline = Date.now() + timeoutMs;
  /** @type {string} */
  let last = '';
  for (;;) {
    try {
      const listed = await context.agent.agents();
      return { ok: true, agents: listed?.agents || [], error: '' };
    } catch (error) {
      last = describeError(error);
      if (Date.now() >= deadline) return { ok: false, agents: [], error: last };
      await new Promise((resolve) => setTimeout(resolve, stepMs));
    }
  }
}

/**
 * 跑一次中继：让中继会话把话送进目标会话，并把结果带回来。
 *
 * @param {{context: any, state: any, text: string, targetSessionId: string,
 *   signal?: AbortSignal}} params
 * @returns {Promise<{ok: boolean, sessionId: string, turnId: string, text: string, status: string, error: string}>}
 */
export async function relayTurn({ context, state, text, targetSessionId, signal, timeoutMs }) {
  const ready = await waitForAgentChannel(context, { timeoutMs: 10000 });
  if (!ready.ok) throw new Error('宿主 Agent 通道还没就绪：' + ready.error);
  const relaySessionId = await ensureRelaySession({ context, state });
  const limit = resolveTimeout(timeoutMs, TURN_TIMEOUT_MS);
  const run = await runTurn({
    context,
    text: buildRelayPrompt(text, targetSessionId),
    sessionId: relaySessionId,
    signal,
    timeoutMs: limit,
  });
  const res = { ...run, sessionId: relaySessionId };
  if (res.ok || res.timedOut) return res;
  // ⚠️⚠️ **换一条全新的中继会话再试一次**（2026-11-28 · izzy 现场 bug 修）：
  //   原来中继会话 id **只创建一次、永久复用、从不校验** ⇒
  //   那条会话一旦废了（被关掉 / 卡着 / 宿主那边起不来），
  //   **每一次投递都报同一句 TURN_FAILED**，而且插件**没有任何自救**。
  //   ⇒ 现在：失败像「会话本身的问题」时，丢掉旧 id、重建一条、重试一次。
  if (!looksLikeRelaySessionUnusable(res.error || res.status)) return res;
  await rotateRelaySession({ context, state });
  const fresh = await ensureRelaySession({ context, state });
  if (!fresh || fresh === relaySessionId) return res;
  // ⚠️ 重试那一轮给**更短的上限**（整条投递还有总闸，别把预算耗光）。
  const retryLimit = Math.min(limit, RELAY_RETRY_TIMEOUT_MS);
  const run2 = await runTurn({
    context,
    text: buildRelayPrompt(text, targetSessionId),
    sessionId: fresh,
    signal,
    timeoutMs: retryLimit,
  });
  return {
    ...run2,
    sessionId: fresh,
    rotatedSession: true,
    firstError: String(res.error || ''),
  };
}

/**
 * 丢掉缓存的中继会话 id ⇒ 下一次 ensureRelaySession 会**新建**一条。
 *
 * ⚠️ 只在「这条中继会话像是废了」时用（见 relayTurn 的重试）。
 *
 * @param {{context: any, state: any, purpose?: string}} deps
 * @returns {Promise<string>}
 */
export async function rotateRelaySession({ context, state, purpose = 'relay' }) {
  await state?.setRelaySession?.('', purpose);
  return '';
}

/**
 * 回收：读回目标会话里那一轮的 assistant 回复原文。
 *
 * ⚠️ **为什么回收必须另起一个会话**：投递那一段用的会话刚跑完一轮，
 *   同一个会话「一轮只能有一个 run」—— 紧接着再跑一次会撞 BUSY。
 *
 * @param {{context: any, state: any, targetSessionId: string, turnId: string,
 *   signal?: AbortSignal, timeoutMs?: number, onLate?: (reply: string) => void}} params
 *   onLate —— **迟到的回收轮**跑完时把取到的回复交出来（超时只是不再等，不丢弃）。
 * @returns {Promise<{ok: boolean, reply: string, error: string}>}
 */
export async function reclaimReply({ context, state, targetSessionId, turnId, sentText, signal, timeoutMs, onLate }) {
  const ready = await waitForAgentChannel(context, { timeoutMs: 10000 });
  if (!ready.ok) return { ok: false, reply: '', error: '宿主 Agent 通道还没就绪：' + ready.error };
  const sessionId = await ensureRelaySession({ context, state, purpose: 'reclaim' });
  const run = await runTurn({
    context,
    text: buildReclaimPrompt(targetSessionId, turnId, sentText),
    sessionId,
    signal,
    // ⚠️ 上限可配置（环境变量），默认 90s —— 见 RECLAIM_TIMEOUT_MS 的说明。
    timeoutMs: reclaimTimeoutMs(timeoutMs),
    onLate: (late) => {
      if (typeof onLate !== 'function') return;
      const match = /REPLY\s*=\s*([\s\S]*)$/i.exec(String(late?.text ?? ''));
      const reply = match ? match[1].trim() : '';
      if (!reply) return;
      try {
        onLate(reply);
      } catch {
        /* 迟到结果用不上就算了 */
      }
    },
  });
  const replyMatch = /REPLY\s*=\s*([\s\S]*)$/i.exec(String(run.text ?? ''));
  const reply = replyMatch ? replyMatch[1].trim() : '';
  return {
    ok: !!reply,
    reply,
    // ⚠️ **「没取到」要说清是哪一种**（2026-11-27 改）：
    //   reply_not_ready = 辅助轮跑完了，但目标那一轮还没回完话（**正常**）；
    //   reclaim_timeout  = 辅助轮自己超时了（宿主太慢）。
    //   原来一律报 'reclaim_status=finished'，用户看着像系统故障。
    error: reply
      ? ''
      : run.timedOut
        ? 'reclaim_timeout'
        : run.error || 'reply_not_ready',
  };
}

/**
 * 投递一条消息。
 *
 * @param {{context: any, state: any, mirror: any, text: string, signal?: AbortSignal,
 *   logger?: {info?: Function, warn?: Function, error?: Function}}} deps
 * @returns {Promise<{ok: boolean, mode: string, sessionId: string, turnId: string,
 *   text: string, target: any, attempts: any[]}>}
 */
export async function deliver({ context, state, mirror, text, signal, logger, timeoutMs, hostHome, dataDir, forceAuto }) {
  /** @type {any[]} */
  const attempts = [];
  const limit = resolveTimeout(timeoutMs, DELIVERY_TIMEOUT_MS);
  try {
    return await withTimeout(
      deliverInner({ context, state, mirror, text, signal, logger, hostHome, dataDir, forceAuto }, attempts),
      limit,
      '整条投递'
    );
  } catch (error) {
    if (error && error.timeout) {
      // ⚠️ **超时也要给用户看得见的说法**：不能只写日志。
      //   话**可能已经发出去了**（宿主那一轮可能还在跑）—— 措辞必须写清，
      //   否则用户会以为没发出去、又发一遍 ⇒ 目标会话里收两条。
      const reason =
        '整条投递超过 ' + limit + 'ms 没走完（已停止等待；**中途可能已经送出去了** —— 先到主对话里看一眼，没收到再重发，别连发两条）';
      attempts.push({ strategy: 'deliver-timeout', ok: false, error: reason, timeoutMs: limit });
      return {
        ok: false,
        mode: 'failed',
        sessionId: '',
        turnId: '',
        text: '',
        target: { sessionId: '', source: 'timeout', agentName: '', title: '', reason },
        attempts: [...attempts],
        degraded: false,
        reason,
      };
    }
    throw error;
  }
}

/**
 * 投递的正文（三条尝试路径）。
 *
 * @param {{context: any, state: any, mirror: any, text: string, signal?: AbortSignal,
 *   logger?: {info?: Function, warn?: Function, error?: Function}}} deps
 * @param {any[]} attempts 收集每条路径的真实结果（超时时外面要拿它说清楚原因）
 * @returns {Promise<{ok: boolean, mode: string, sessionId: string, turnId: string,
 *   text: string, target: any, attempts: any[]}>}
 */
async function deliverInner({ context, state, mirror, text, signal, logger, hostHome, dataDir, forceAuto }, attempts) {
  // ⚠️ **forceAuto = 重投时「先重新发现目标会话」**（2026-11-28 · izzy 现场 bug 修）：
  //   上次失败是「目标会话不在了」⇒ 重投不能还抱着那条死 id 撞一遍。
  const target = await resolveTargetSession({
    context, state, mirror, hostHome, dataDir, forceAuto: forceAuto === true,
  });

  // ⚠️⚠️ **自动发现到的目标要落盘**（2026-11-27 补 —— 现场真凶之一）：
  //   原来**只有 ②.5 兜底命中**才写回 state ⇒ 正常路径上
  //   「自动发现」的结果**每次投递都要重查宿主库**（慢、还会撞 WAL），
  //   而且 `targetAuto` 永远是 false ⇒ 界面说不清「这条是你指定的还是机器找的」。
  //   现在**正常路径也落盘**：下次直接用对的那条，
  //   并且标成「自动发现的」（不是用户手动钉的）。
  if (target.sessionId && target.auto === true) {
    try {
      await state?.setAutoTargetSession?.(target.sessionId, target.source, target.visibility || '');
    } catch (error) {
      logger?.warn?.('bunny_ball.delivery.persist_target_failed', {
        reason: describeError(error),
      });
    }
  }

  // ⚠️ **① 的失败原因要单独留着**（2026-11-26）：宿主那句
  //   "Mini App Agent session was not found" 是「手里这条 id 投不进去」的信号。
  //   中继那边往往只报一句 TURN_FAILED（真实原因被吃掉了）⇒
  //   只看中继那一侧的话，兜底**从不触发**。这里留着它，②.5 才有得判。
  let directError = '';

  // ① 目标会话上直接续跑一轮 —— 成功就是「真的接上了这条会话」。
  //
  // ⚠️⚠️ **目标会话是 hidden ⇒ 这条路必然失败，直接跳过**（2026-11-27 补 —— 「每次都走降级路径」的根因）：
  //   宿主只允许 Mini App 续两类会话（宿主 0.7.7 源码，chunk-JKZTY522.js）：
  //     `nqe()`：① 本插件自己开的（会话记录里的插件归属字段 === pluginId）
  //              ② 宿主会话列表里「在列」的
  //     `listed` 的判据（qqe/Oqe）：`排除原因 === undefined`，而排除原因第一条就是
  //              `visibility === 'hidden'`。
  //   而用户自己的 Bunny 主会话**就是 hidden**
  //   （宿主库 local_runtime_sessions：visibility='hidden'、session_type='root'）
  //   ⇒ ① 对它**永远**报「Mini App Agent session was not found」。
  //   原来每投一条都先撞一次这个必然失败的回合（白等一轮，界面上还多一条
  //   吓人的报错），才退到 ② 中继 ⇒ 用户看到的就是「每次都走降级路径」。
  //   现在：**知道它是 hidden 就直接走中继** —— 路径确定，还省一跳。
  const directImpossible = String(target.visibility || '').toLowerCase() === 'hidden';
  if (target.sessionId && directImpossible) {
    attempts.push({
      strategy: 'continue-host-session',
      ok: false,
      skipped: true,
      sessionId: target.sessionId,
      error: '目标会话是隐藏的主会话（宿主不允许 Mini App 直接续它），改走中继投递',
    });
    logger?.info?.('bunny_ball.delivery.direct_skipped', {
      sessionId: target.sessionId,
      reason: 'hidden-session',
    });
  } else if (target.sessionId) {
    try {
      const run = await runTurn({
        context,
        text,
        sessionId: target.sessionId,
        signal,
      });
      if (run.ok) {
        attempts.push({ strategy: 'continue-host-session', ok: true, sessionId: run.sessionId });
        return {
          ok: true,
          mode: 'continue-host-session',
          sessionId: run.sessionId,
          turnId: run.turnId,
          text: run.text,
          target,
          attempts,
          degraded: false,
          reason: '',
        };
      }
      // ⚠️⚠️ **直连那条路「超时」≠「失败」**（2026-11-27 补）：
      //   超时只说明宿主那一轮**还在跑** —— 消息**已经送进目标会话了**。
      //   原来这里直接掉到 ② 中继 ⇒ **同一条话被投两遍**（用户会收到两条）。
      //   现在：当成「已送达、还在等回复」，交给回收/入向链路回帖。
      if (run.timedOut) {
        attempts.push({
          strategy: 'continue-host-session',
          ok: true,
          sessionId: target.sessionId,
          awaitingReply: true,
          error: run.error,
        });
        return {
          ok: true,
          mode: 'continue-host-session',
          sessionId: target.sessionId,
          turnId: run.turnId,
          text: '',
          target,
          attempts,
          degraded: false,
          awaitingReply: true,
          reason: '已送达，回复还在路上',
        };
      }
      directError = run.error || `status=${run.status}`;
      attempts.push({
        strategy: 'continue-host-session',
        ok: false,
        sessionId: target.sessionId,
        error: directError,
      });
    } catch (error) {
      directError = describeError(error);
      attempts.push({
        strategy: 'continue-host-session',
        ok: false,
        sessionId: target.sessionId,
        error: directError,
      });
      logger?.warn?.('bunny_ball.delivery.host_session_failed', {
        sessionId: target.sessionId,
        reason: directError,
      });
    }
  } else {
    attempts.push({
      strategy: 'continue-host-session',
      ok: false,
      error: target.reason || '没有定出目标会话',
    });
  }

  // ⚠️⚠️ **定不出目标会话 ⇒ 到此为止**（2026-11-26 多用户适配）：
  //   旧逻辑会一路掉到 ③「插件自己另开一条 Bunny 会话」——
  //   那是**假连接**：用户以为连上了**自己的** Bunny，其实在跟一条空会话说话，
  //   而且界面上还显示「本会话同步中」（假成功）。
  //   现在明确落到「未连接」，把真实原因带给用户（见 server.mjs 的 /api/state）。
  if (!target.sessionId) {
    // ⚠️⚠️ **「连不上，点一下继续」的那条腿**（2026-11-27 · A）：
    //   用户在浮窗上点过一下 ⇒ 服务端已经 agent.create 自建了一条 Bunny 会话
    //   （记在 state.bunnySessionId）⇒ **消息要真的进那条会话**，
    //   而不是在这里早退成 not-connected（用户点了没反应 = 静默失败）。
    //   ⚠️ **状态必须说清「这条不是你的主对话」** ⇒ degraded + 降级原因。
    const own = await ownBunnySessionIfAlive({ context, state });
    if (own) {
      const ownReason =
        '这次没有投进你的 Bunny 主对话，而是投进了你点「连不上，点一下继续」开出来的那条 Bunny 会话'
        + '（那条不是主对话）';
      const ownRes = await deliverToOwnBunnySession({
        context,
        state,
        text,
        signal,
        sessionId: own,
        degradedReason: ownReason,
      });
      attempts.push({
        strategy: 'bunny-agent-session',
        ok: ownRes.ok === true,
        sessionId: ownRes.sessionId || own,
        error: ownRes.ok === true ? '' : (ownRes.reason || ''),
      });
      if (ownRes.ok) {
        return { ...ownRes, attempts };
      }
    }
    // ⚠️ **没有自有会话 ⇒ 如实报「未连接」**（绝不静默另开一条冒充连上了），
    //   但要**给得出下一步**：告诉用户「点一下可以自己开一条」。
    const reason = (target.reason || '没有定出目标会话')
      + (own ? '' : '；点浮窗上的「连不上，点一下继续」可以自己开一条 Bunny 会话（那不是你的主对话）');
    attempts.push({ strategy: 'not-connected', ok: false, error: reason });
    return {
      ok: false,
      mode: 'not-connected',
      sessionId: '',
      turnId: '',
      text: '',
      target,
      attempts,
      degraded: false,
      reason,
    };
  }

  // ② **中继**：借一个非 Bunny 的会话，用宿主自己的 session_send 把话送进目标会话。
  //    这条路走的是宿主给「写进别的会话」留的唯一入口，消息**真的**进了目标对话。
  //    ⚠️ 这里记下**中继自己报出来的**失败原因（relayError）——
  //      「目标会话真的没了」这个判断只能靠它，不能靠 ① 的报错
  //      （① 的 "Mini App Agent session was not found" 说的是「Mini App 不能续别人的会话」，
  //        目标会话好得很 —— 拿它当「目标没了」会把话发到错的会话里去）。
  let relayError = '';
  if (target.sessionId) {
    try {
      const relay = await relayTurn({
        context,
        state,
        text,
        targetSessionId: target.sessionId,
        signal,
      });
      const report = parseRelayReport(relay.text);
      if (report.sentTurnId && !report.sendError) {
        attempts.push({
          strategy: 'agent-peer-relay',
          ok: true,
          sessionId: target.sessionId,
          turnId: report.sentTurnId,
        });
        return {
          ok: true,
          mode: 'peer-relay',
          sessionId: target.sessionId,
          turnId: report.sentTurnId,
          text: report.reply,
          target,
          attempts,
          degraded: false,
          // ⚠️ **投递被接受 ≠ 拿到回复**（2026-11-27）：
          //   中继回了 SEND_TURN_ID 就是「送出去了」；回复由回收/入向链路异步补。
          awaitingReply: true,
          reason: '',
        };
      }
      relayError = report.sendError || relay.error || ('relay_status=' + relay.status);
      attempts.push({
        strategy: 'agent-peer-relay',
        ok: false,
        sessionId: target.sessionId,
        error: relayError,
      });
    } catch (error) {
      relayError = describeError(error);
      attempts.push({
        strategy: 'agent-peer-relay',
        ok: false,
        sessionId: target.sessionId,
        error: relayError,
      });
      logger?.warn?.('bunny_ball.delivery.relay_failed', {
        sessionId: target.sessionId,
        reason: relayError,
      });
    }
  }

  // ②.5 **手里这条 id 投不进去 ⇒ 回退到自动发现**（只回退一次，且必须换一条不同的会话）。
  //
  // ⚠️ **判据口径 2026-11-26 改过**（现场证据：另一位使用者的机器上三条路全败）：
  //   以前只信「中继自己报出来的失败」—— 但中继失败时往往只报一句 TURN_FAILED，
  //   宿主那句真正的原话被吃掉了 ⇒ 兜底**从不触发** ⇒ 退到 ③ 另开一条空会话（假成功）。
  //   现在**两条都算**：中继报的失败 + ① 直跑报的失败（见 looksLikeTargetUnusable）。
  //   ⚠️ 「Mini App Agent is unavailable」不算（那是通道没就绪，重试即可）。
  //
  // ⚠️ **为什么不会「把用户的话发到错的会话」**：
  //   · 兜底**只**回退到自动发现 —— 也就是**本机 bunny 助手自己的主会话**
  //     （见 discover.mjs：宿主库反查 main_session_id），不是「随便找一条会话」；
  //   · 自动发现解析出**同一条**时，兜底**拒绝投递**（宁可失败也不发错）。
  const targetUnusable = looksLikeTargetUnusable(relayError) || looksLikeTargetUnusable(directError);
  if (targetUnusable) {
    const alt = await resolveTargetSession({ context, state, mirror, forceAuto: true, hostHome, dataDir });
    if (!alt.sessionId) {
      attempts.push({
        strategy: 'auto-discovery',
        ok: false,
        error: '目标会话投不进去，自动发现也没找到本机 bunny 助手的主会话：' + (alt.reason || '未知原因'),
      });
    } else if (alt.sessionId === target.sessionId) {
      attempts.push({
        strategy: 'auto-discovery',
        ok: false,
        error: '目标会话投不进去，但自动发现找到的还是同一条会话（' + alt.sessionId + '）',
      });
    } else {
      attempts.push({
        strategy: 'auto-discovery',
        ok: true,
        sessionId: alt.sessionId,
        reason: '目标会话投不进去，改投自动发现的会话',
      });
      // ⚠️ **把新目标写回 state 落盘**（2026-11-26 补）：原来只改了返回值，
      //   存档里还留着那条投不进去的 id ⇒ 下次投递又拿它撞一遍，
      //   用户每发一条消息都要白等一轮失败。
      // ⚠️⚠️ **visibility 必须一起写回**（2026-11-27 · F1）：
      //   漏了它 ⇒ 存档里 targetVisibility 仍是空 ⇒ 下次投递又去撞那条
      //   **必然失败**的直连（hidden 的主会话不许 Mini App 直连）⇒
      //   每条消息白等一轮失败。这就是「每条都走降级路径」的老根因之一。
      await state?.setAutoTargetSession?.(alt.sessionId, alt.source, alt.visibility || '');
      try {
        const relay2 = await relayTurn({
          context,
          state,
          text,
          targetSessionId: alt.sessionId,
          signal,
        });
        const report2 = parseRelayReport(relay2.text);
        if (report2.sentTurnId && !report2.sendError) {
          attempts.push({
            strategy: 'agent-peer-relay-fallback',
            ok: true,
            sessionId: alt.sessionId,
            turnId: report2.sentTurnId,
          });
          return {
            ok: true,
            mode: 'peer-relay',
            sessionId: alt.sessionId,
            turnId: report2.sentTurnId,
            text: report2.reply,
            target: {
              ...target,
              sessionId: alt.sessionId,
              source: alt.source,
              agentName: alt.agentName,
              title: alt.title,
              fallback: true,
              reason: '原目标会话投不进去，已回退到自动发现的会话（' + alt.sessionId + '）',
            },
            attempts,
            degraded: false,
            reason: '原目标会话投不进去，已回退到自动发现的会话（' + alt.sessionId + '）',
          };
        }
        attempts.push({
          strategy: 'agent-peer-relay-fallback',
          ok: false,
          sessionId: alt.sessionId,
          error: report2.sendError || relay2.error || ('relay_status=' + relay2.status),
        });
      } catch (error) {
        attempts.push({
          strategy: 'agent-peer-relay-fallback',
          ok: false,
          sessionId: alt.sessionId,
          error: describeError(error),
        });
      }
    }
  }

  // ③ 插件自己持有一个 Bunny 会话 —— ⚠️ 这**不是**主会话。
  //   ⭐ **必须显式标成降级投递**（2026-11-26）：mode 说清了「怎么投的」，
  //   但界面过去根本不渲染 mode ⇒ 用户以为连上了**自己的主对话**，
  //   其实是在跟一条**空会话**说话（假成功）。
  //   现在返回值里带 degraded + 降级原因，下一轮前端照着显示就行。
  const degradedReason =
    '这次没有投进你的 Bunny 主对话，而是另开了一条 Bunny 会话（模式：bunny-agent-session）'
    + (targetUnusable
      ? '；原目标会话投不进去：' + (directError || relayError || '未知原因')
      : '');
  // ⚠️ **和「连不上，点一下继续」走同一个实现**（2026-11-27 · A + 文案统一）：
  //   两条腿的语义完全一样（都是「不是你的主对话」）⇒
  //   状态、原因、标记三样东西不许各写一份（否则两边会说出不一样的话）。
  const ownRes = await deliverToOwnBunnySession({
    context,
    state,
    text,
    signal,
    // ⚠️ **最后回退：另开一条 Bunny 会话**（既有口径，见 README 策略表）：
    //   这条**不是**主对话 ⇒ 结果里 degraded=true、降级原因写清（界面上标红）。
    createIfMissing: true,
    degradedReason,
  });
  attempts.push({
    strategy: 'bunny-agent-session',
    ok: ownRes.ok === true,
    sessionId: ownRes.sessionId || '',
    error: ownRes.ok === true ? '' : (ownRes.reason || ''),
  });
  if (ownRes.ok) {
    return {
      ok: true,
      mode: 'bunny-agent-session',
      sessionId: ownRes.sessionId,
      turnId: ownRes.turnId,
      text: ownRes.text,
      target: { ...target, ...ownRes.target, degraded: true, degradedReason },
      attempts,
      degraded: true,
      degradedReason,
      reason: degradedReason,
    };
  }

  const failureReason = attempts
    .map((item) => item.strategy + '：' + (item.error || '失败'))
    .join('；');
  return {
    ok: false,
    mode: 'failed',
    sessionId: target.sessionId,
    turnId: '',
    text: '',
    target,
    attempts,
    degraded: false,
    reason: failureReason || '没能投递到目标会话',
  };
}
