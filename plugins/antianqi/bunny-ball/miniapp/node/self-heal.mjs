// @ts-check

/**
 * 「桌面浮窗自愈」：宿主/运行时重启之后，把桌面上那颗球自己拉回可用状态。
 *
 * ## 为什么需要它（2026-11-23 实测取证）
 *
 * 宿主**会保留**那个独立浮窗的原生窗口（运行时重启后窗口还在、位置不变），
 * 但窗口里那一页手里的**回环令牌**属于旧的那次运行（run）⇒ /api/* 全 401。
 * 而**页面自己 reload 也换不到新令牌**（重载请求同样带旧令牌）⇒
 * 窗口里只剩一张空白页 —— 用户看到的就是「浮窗没了」。
 *
 * 真正能换新的只有宿主：它对**已存在的 surface** 且 runId 变了时，
 * 会**原地重载那个页面**并下发新令牌（还会把浮窗重新亮出来）。
 * 触发它的办法就是宿主内置的 miniapp 工具（open）—— 走 `context.tool` 调，
 * 宿主内置工具**不走权限询问**（宿主运行时文档：「Host built-in tools run without a check」）。
 *
 * ## 边界
 *
 * · 只在**确实有页面死了**时动手（有活页面上报 ⇒ 不碰）。
 * · 只在**用户要它常驻桌面**（desired）且**这台机器上确实有过浮窗**（hadWindow）时动手。
 * · 次数有上限、间隔有下限 ⇒ 不会刷屏、不会把宿主点爆。
 *
 * @module miniapp/node/self-heal
 */

/** 一次运行里最多自愈几次。 */
export const SELF_HEAL_MAX_ATTEMPTS = 3;

/** 两次自愈之间的最小间隔（毫秒）。 */
export const SELF_HEAL_MIN_GAP_MS = 15000;

/** 启动后 probing 的时间点（毫秒）。 */
export const SELF_HEAL_PROBE_DELAYS_MS = [6000, 20000, 45000];

/**
 * 「现在要不要自愈一次」——**纯函数**（自检直接抠出来真跑）。
 *
 * @param {{desired?: boolean, hadWindow?: boolean, livePage?: boolean,
 *          attempts?: number, now?: number, lastAt?: number, force?: boolean}} input
 * @returns {{act: boolean, reason: string}}
 */
export function decideSelfHeal(input) {
  const src = input && typeof input === 'object' ? input : {};
  const force = src.force === true;
  // 用户不要它常驻桌面 ⇒ 永远不自动弹（这是用户自己的选择）。
  if (src.desired !== true) return { act: false, reason: 'not-desired' };
  // 这台机器上从来没出现过浮窗 ⇒ 不主动去开一个（免得凭空弹出个面板）。
  if (src.hadWindow !== true) return { act: false, reason: 'never-had-window' };
  // 还有活页面在上报 ⇒ 页面是好的，别去打扰宿主。
  if (!force && src.livePage === true) return { act: false, reason: 'page-alive' };
  if (!force) {
    const attempts = Number(src.attempts || 0);
    if (attempts >= SELF_HEAL_MAX_ATTEMPTS) return { act: false, reason: 'attempts-exhausted' };
    const now = Number(src.now || 0);
    const lastAt = Number(src.lastAt || 0);
    if (lastAt && now && (now - lastAt) < SELF_HEAL_MIN_GAP_MS) return { act: false, reason: 'too-soon' };
  }
  return { act: true, reason: 'stale-page' };
}

/**
 * 宿主要执行的动作：**一次宿主内置 miniapp 工具的 open**。
 *
 * ⚠️ 这不是「随便 open 一下」：宿主那边对**已存在的 surface** 且 runId 变了时，
 *   会**原地重载那个页面**并下发新令牌（还会把已弹出去的浮窗重新亮出来）——
 *   **零点击、不需要用户手势、也不经过「切换 Mini App 窗口?」那个确认框**。
 *   （2026-11-23 实测：宿主重启后那扇空白浮窗被这一次 open 救活。）
 *
 * @param {string} pluginId
 * @returns {{tool: string, action: string, pluginId: string, note: string}}
 */
export function buildHostReloadAction(pluginId) {
  return {
    tool: 'miniapp',
    action: 'open',
    pluginId: String(pluginId || 'bunny-ball'),
    note: '宿主内置 miniapp 工具的 open：已存在的 surface 会原地重载页面并换发新令牌（零点击、无需确认框）。',
  };
}

/**
 * 「桌面上那个浮窗还在不在」——**三态**（纯函数，自检直接抠出来真跑）。
 *
 * ⚠️ **为什么是三态**：只有**确凿的反证**才能判 false。
 *   拿不到句柄（页面死了 / 非桌面浏览器 / macOS 没有窗口枚举）时
 *   **不等于浮窗没了** ⇒ 只能是 null（未知）。
 *   误判成 false 会让自愈以为「没东西可救」而什么都不做 ⇒ 用户看不到浮窗回来。
 *
 * 证据强度：
 *  ① host-window-handle —— 活着的页面自己说它是浮窗形态（宿主 miniapp.window 句柄）；
 *  ② win32-enum         —— Windows 上枚举桌面（枚举能力存在时是确凿证据）；
 *  ③ remembered / none  —— 都没有 ⇒ **未知**（null），不是「没了」。
 *
 * @param {{hostLive?: boolean, hostWindowMode?: string, hostVisible?: boolean|null,
 *          hostRememberedWindow?: boolean, win32Supported?: boolean, win32Count?: number}} input
 * @returns {{visible: boolean|null, evidence: string, reason: string}}
 */
export function decideFloatVisibility(input) {
  const src = input && typeof input === 'object' ? input : {};
  // ① 最强证据：活页面自报浮窗形态（宿主窗口句柄给的 mode）。
  if (src.hostLive === true && String(src.hostWindowMode) === 'window') {
    const hidden = src.hostVisible === false;
    return {
      visible: true,
      evidence: 'host-window-handle',
      reason: hidden ? 'page-reports-window-hidden' : 'page-reports-window',
    };
  }
  // ② Windows 补充路径：枚举能力存在时，枚举结果是确凿证据。
  if (src.win32Supported === true) {
    const count = Number(src.win32Count || 0);
    return count > 0
      ? { visible: true, evidence: 'win32-enum', reason: 'window-enumerated' }
      : { visible: false, evidence: 'win32-enum', reason: 'window-not-enumerated' };
  }
  // ③ 只记得「曾经是浮窗」⇒ **未知**（null），绝不判成「没了」。
  if (src.hostRememberedWindow === true) {
    return {
      visible: null,
      evidence: 'remembered',
      reason: 'remembered-window-no-live-evidence',
    };
  }
  return { visible: null, evidence: 'none', reason: 'no-evidence' };
}

/**
 * 「现在要不要请宿主重载一次浮窗页面」（纯函数，自检直接抠出来真跑）。
 *
 * ⚠️ visibility 是**三态**：null（未知）时**仍然要救** ——
 *   「拿不到证据」不等于「浮窗没了」，宁可多救一次（宿主重载失败也无害）。
 *
 * @param {{desired?: boolean, hadWindow?: boolean, desktopWindow?: boolean,
 *          livePage?: boolean, visibility?: boolean|null}} input
 * @returns {{need: boolean, reason: string}}
 */
export function decideFloatReloadNeeded(input) {
  const src = input && typeof input === 'object' ? input : {};
  if (src.desired !== true) return { need: false, reason: 'not-desired' };
  if (src.hadWindow !== true && src.desktopWindow !== true) {
    return { need: false, reason: 'never-had-window' };
  }
  if (src.livePage === true) return { need: false, reason: 'page-alive' };
  // ⚠️ **确凿没有浮窗窗口** ⇒ 没有可救的对象（null = 未知 ⇒ 仍然要救）。
  if (src.visibility === false) return { need: false, reason: 'no-float-window' };
  return {
    need: true,
    reason: src.visibility === null ? 'stale-page-unknown-window' : 'stale-page',
  };
}

/**
 * 在宿主的工具清单里找「能打开 Mini App surface」的那个内置工具。
 *
 * ⚠️ 名字**不写死**：宿主可能改前缀/改名（宿主运行时文档：do not build or hard-code them）。
 *
 * @param {any} toolApi context.tool
 * @returns {Promise<any|null>}
 */
export async function findHostOpenTool(toolApi) {
  if (!toolApi || typeof toolApi.list !== 'function') return null;
  let listed = null;
  try {
    listed = await toolApi.list();
  } catch {
    return null;
  }
  const tools = Array.isArray(listed && listed.tools) ? listed.tools : [];
  const hit = tools.find(function (tool) {
    if (!tool) return false;
    const server = String(tool.server || '');
    const name = String(tool.name || '');
    const toolName = String(tool.tool || '');
    if (!/miniapp/i.test(server + ' ' + name + ' ' + toolName)) return false;
    // 必须是「宿主内置」那一个（不是我们自己声明的 MCP 端点）。
    if (tool.kind && tool.kind !== 'mcp') return false;
    return /miniapp/i.test(server) || /miniapp/i.test(toolName);
  });
  return hit || null;
}

/**
 * 请宿主把本插件的 surface 打开/重载一次。
 *
 * 宿主那边：已存在的 surface + 新的 runId ⇒ **原地重载页面并下发新令牌**；
 * 已经弹成桌面浮窗的 ⇒ 顺便把它重新亮出来。
 *
 * @param {any} toolApi context.tool
 * @param {{pluginId?: string, path?: string}} [args]
 * @returns {Promise<{ok: boolean, code?: string, tool?: string, error?: string, result?: any}>}
 */
export async function requestHostSurfaceOpen(toolApi, args) {
  const input = args && typeof args === 'object' ? args : {};
  const tool = await findHostOpenTool(toolApi);
  if (!tool) {
    // ⚠️ **取证**：把「宿主到底给了什么工具通道」写清楚。
    //   宿主日志不一定收得到插件 logger ⇒ 只能落 state.json 查得到。
    let diag = 'tool-api 缺失';
    try {
      if (!toolApi) diag = 'context.tool 不存在';
      else if (typeof toolApi.list !== 'function') diag = 'context.tool 没有 list()';
      else {
        const listed = await toolApi.list();
        const arr = Array.isArray(listed) ? listed
          : (Array.isArray(listed && listed.tools) ? listed.tools : []);
        const nameOf = (x) => String((x && (x.name || x.tool || x.server)) || '');
        const names = arr.slice(0, 12).map(nameOf);
        // ⚠️ **取证**：把「像不像宿主内置 miniapp 工具」的那些全列出来。
        const cand = arr.map(nameOf).filter((n) => /mini|app|mavis|window|open/i.test(n)).slice(0, 30);
        const kinds = [...new Set(arr.map((x) => String((x && x.kind) || '(无)')).filter(Boolean))].slice(0, 8);
        const servers = [...new Set(arr.map((x) => String((x && x.server) || '')).filter(Boolean))];
        const miniCount = arr.filter((x) => /miniapp/i.test(nameOf(x))).length;
        diag = 'list() 返回 ' + (Array.isArray(listed) ? '数组' : typeof listed)
          + '，共 ' + arr.length + ' 个工具，kind=' + kinds.join(',')
          + '；名字里带 miniapp 的：**' + miniCount + ' 个**'
          + '；server 有：' + servers.join(',') + '\n'
          + '；头几个：' + names.join(' | ');
      }
    } catch (error) {
      const message = error && typeof error === 'object' && 'message' in error
        ? String(error.message)
        : String(error);
      diag = 'list() 抛错：' + message;
    }
    return { ok: false, code: 'tool-not-found', diag };
  }
  const payload = { action: 'open' };
  if (input.pluginId) payload.pluginId = String(input.pluginId);
  if (input.path) payload.path = String(input.path);
  try {
    const result = await toolApi.call(tool.name, payload);
    return { ok: true, tool: String(tool.name || ''), result };
  } catch (error) {
    const message = error && typeof error === 'object' && 'message' in error
      ? String(error.message)
      : String(error);
    return { ok: false, code: 'call-failed', tool: String(tool.name || ''), error: message };
  }
}
