/** @ts-check */

/**
 * **@ 引用菜单的候选真源**（2026-12-02 · 任务 151）
 *
 * 这个模块把「宿主 @ 菜单里到底有哪些段、每段怎么筛」这一套口径**摘成纯函数**：
 * 服务端拿它出候选，判据台拿它逐条判 + 做负向注入。两边用同一份实现，不各写一套。
 *
 * 口径全部来自宿主 的真实源码（片段原文见 开发期宿主界面基线（不进包））：
 *
 *   · 段与顺序（宿主对应模块 · 宿主引用面板 的 children）：
 *       本地资源 → 插件 → 子 Agent → 会话 → 项目文件 → 资料空间
 *   · 每段的显隐：按宿主界面实测（本地资源 / 插件 / 子 Agent / 会话 / 项目文件 / 资料空间各自的显示条件）。
 *   · 子 Agent 的过滤与 requestRef 前缀规则：按宿主行为实测。
 *   · 插件行（图标 + 显示名 + 一句说明）：iconUrl 图标 + 显示名 + 一句说明
 *
 * ⚠️ 这里**不编造**宿主拿不到的东西：项目文件仍然 available:false + 写明原因。
 *
 * @module miniapp/node/ref-candidates
 */

/** 宿主 @ 菜单的段顺序（宿主对应模块 · 宿主引用面板的子项顺序 原序）。 */
export const HOST_MENTION_SECTIONS = [
  'local_resources',
  'plugins',
  'subagents',
  'sessions',
  'project_files',
  'cloud_drive',
];

/**
 * 段标题 —— **宿主 zh-Hans 语言包的原文**（宿主对应模块 · 宿主 i18n 键*）。
 * ⚠️ 不许自己起名：宿主叫「子 Agent」，不叫「子代理」；叫「已安装插件」，不叫「插件」。
 */
export const HOST_SECTION_LABEL = {
  local_resources: '添加文件',
  plugins: '已安装插件',
  subagents: '子 Agent',
  sessions: '会话',
  project_files: '项目文件',
  cloud_drive: '资料空间',
};

/**
 * 「添加文件」段里那几行的标题 —— 宿主 zh-Hans 原文（宿主 i18n 键*）。
 * 顺序同宿主 JSX：本地文件 → 本地文件夹 → 远程文件 → 远程文件夹 → 从资料空间添加。
 */
export const HOST_ADD_ROW_LABEL = {
  'add-local-files': '添加本地文件',
  'add-local-folder': '添加本地文件夹',
  'add-remote-files': '添加远程文件',
  'add-remote-folder': '添加远程文件夹',
  'add-cloud-drive': '从资料空间添加',
};

/** 宿主内置 subagent 名（宿主对应模块 · M7 + main/mavis）。 */
export const HOST_BUILTIN_AGENT_NAMES = ['explore', 'worker', 'verifier', 'main', 'mavis'];

/** 宿主 reserved 名（宿主对应模块 · o='main'、i='mavis'；宿主对应模块 · P9='bunny'）。 */
const HOST_PRIMARY_NAMES = new Set(['mavis', 'main']);
const HOST_RESERVED_AGENT_NAME = 'bunny';

/**
 * 宿主 n5.n5(e)（宿主对应模块 · u）：**内置主 Agent**。
 * @param {any} agent
 */
export function isPrimaryBuiltinAgent(agent) {
  const a = agent || {};
  if (String(a.creationSource || '') !== 'builtin') return false;
  const name = String(a.name || '');
  const role = String(a.role || '');
  return HOST_PRIMARY_NAMES.has(name) || role === 'orchestrator' || role === 'chat';
}

/**
 * 宿主 rA.mC(e.name)（宿主对应模块 · l）：名字就是 Bunny。
 * @param {string} name
 */
export function isReservedAgentName(name) {
  return String(name || '') === HOST_RESERVED_AGENT_NAME;
}

/**
 * 宿主 @ 菜单子 Agent 的那条过滤链（调用点原文）：
 *   ss.filter(e => !n5.n5(e) && !('builtin' === e.creationSource && rA.mC(e.name)) && !!n2.J7(e))
 *
 * @param {any} agent
 * @returns {boolean} true = 这条会出现在宿主的「子 Agent」段里
 */
export function hostAgentMentionable(agent) {
  const a = agent || {};
  if (typeof a.name !== 'string' || !a.name) return false;   // J7 对非字符串名返回 undefined
  if (isPrimaryBuiltinAgent(a)) return false;                // 内置的 mavis / main / orchestrator / chat
  if (String(a.creationSource || '') === 'builtin' && isReservedAgentName(a.name)) return false; // 内置 bunny
  return true;
}

/**
 * 宿主 n2.J7（宿主对应模块 · s）：算 requestRef。
 *
 * 名字撞内置名、且**不是** builtin 创建 ⇒ 前面加 'agent:'
 * （宿主同理：别把用户自建的 worker 认成内置那个 worker）。
 *
 * @param {any} agent
 * @returns {string}
 */
export function agentRequestRef(agent) {
  const a = agent || {};
  const name = String(a.name || '');
  if (!name) return '';
  const lower = name.toLowerCase();
  if (lower.startsWith('agent:')) return name;
  const builtin = HOST_BUILTIN_AGENT_NAMES.indexOf(lower) >= 0;
  const builtinCreated = String(a.creationSource || '') === 'builtin' || Number(a.creationSource) === 3;
  if (!builtin || builtinCreated) return name;
  return 'agent:' + name;
}

/**
 * 插件行的图标地址 —— 与 publicInventory 同一条规则（服务端只有 iconAbs，出参只给相对地址）。
 *
 * ⚠️ **这就是「插件为什么没有图标」的根**：清单原始行里**没有 iconUrl 这个字段**，
 *   只有 iconAbs（本地绝对路径）；谁直接读 p.iconUrl 拿到的永远是 undefined。
 *
 * @param {any} plugin 清单原始行
 * @returns {string} 相对地址；没有图标文件时是空串（客户端画字母块兜底，同宿主 eb.E）
 */
export function pluginIconUrl(plugin) {
  const p = plugin || {};
  const id = String(p.id || p.name || '').trim();
  if (!p.iconAbs || !id) return '';
  return '/api/plugin-icon?plugin=' + encodeURIComponent(id);
}

/**
 * 插件候选（宿主插件行的三段：图标 / 显示名 / 一句说明）。
 * @param {any[]} plugins 清单原始行
 * @param {{limit?: number}} [opts]
 */
export function buildPluginCandidates(plugins, opts = {}) {
  const limit = Math.max(1, Number(opts.limit) || 60);
  const list = Array.isArray(plugins) ? plugins : [];
  const out = [];
  for (const p of list) {
    const name = String((p && (p.name || p.id)) || '').trim();
    if (!name) continue;
    out.push({
      kind: 'plugin',
      name,
      id: String((p && p.id) || name),
      displayName: String((p && p.displayName) || (p && p.name) || (p && p.id) || name),
      description: String((p && p.description) || '').slice(0, 200),
      iconUrl: pluginIconUrl(p),
    });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * 子 Agent 候选（**宿主那条过滤链**，不是「把 agents 全列出来」）。
 * @param {any[]} agents
 * @param {{limit?: number}} [opts]
 */
export function buildSubagentCandidates(agents, opts = {}) {
  const limit = Math.max(1, Number(opts.limit) || 60);
  const list = Array.isArray(agents) ? agents : [];
  const out = [];
  for (const a of list) {
    if (!hostAgentMentionable(a)) continue;
    const requestRef = agentRequestRef(a);
    if (!requestRef) continue;
    const displayName = String(
      (a && a.identity && a.identity.display_name) || (a && a.display_name) || (a && a.name) || requestRef
    );
    out.push({
      kind: 'subagent',
      name: String(a.name || requestRef),
      id: String(a.id || a.name || requestRef),
      displayName,
      requestRef,
      creationSource: String(a.creationSource || ''),
      description: String(a.description || '').slice(0, 200),
    });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * 会话候选（宿主按最近使用排，行里只有图标 + 标题）。
 * @param {any[]} sessions
 * @param {{limit?: number}} [opts]
 */
export function buildSessionCandidates(sessions, opts = {}) {
  const limit = Math.max(1, Number(opts.limit) || 20);
  const list = Array.isArray(sessions) ? sessions : [];
  const sorted = list.slice().sort((x, y) => Number((y && y.updatedAtMs) || 0) - Number((x && x.updatedAtMs) || 0));
  const out = [];
  for (const s of sorted) {
    const id = String((s && (s.sessionId || s.id)) || '').trim();
    if (!id) continue;
    out.push({
      kind: 'session',
      id,
      name: String(s.title || '（无标题会话）'),
      title: String(s.title || '（无标题会话）'),
      // ⚠️ 宿主的 session.source 是**来源**（local / …），不是 agent 名；行图标按它选
      source: String((s && s.source) || 'local'),
    });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * 资料空间候选：**按空间（文件夹）聚合**，路径用宿主那样的 '/' 开头。
 *
 * 宿主这一段列的是资料空间里的文件夹 + 右侧绝对路径；小球这边数据源是本机
 * ~/.minimax/<agent>/spaces/<spaceId>（清单里的 space.files 已经带 spaceId/spaceName）。
 *
 * @param {any[]} spaceFiles 清单里的 space.files
 * @param {{limit?: number}} [opts]
 */
export function buildSpaceCandidates(spaceFiles, opts = {}) {
  const limit = Math.max(1, Number(opts.limit) || 30);
  const list = Array.isArray(spaceFiles) ? spaceFiles : [];
  const bySpace = new Map();
  for (const f of list) {
    const spaceId = String((f && f.spaceId) || '').trim();
    if (!spaceId) continue;
    const hit = bySpace.get(spaceId);
    if (hit) { hit.files += 1; continue; }
    bySpace.set(spaceId, {
      kind: 'space',
      id: spaceId,
      name: String((f && f.spaceName) || spaceId),
      path: '/' + spaceId,
      absPath: String((f && f.absPath) || ''),
      files: 1,
    });
    if (bySpace.size >= limit) break;
  }
  return Array.from(bySpace.values());
}

/**
 * 项目文件这一段的**如实说明**（宿主有、Mini App 拿不到）。
 * ⚠️ 原因要写清楚是「宿主没开放检索接口」，不是「文件不存在」。
 */
export const PROJECT_FILES_UNAVAILABLE = {
  available: false,
  reason: '宿主未向 Mini App 开放文件/目录检索接口（宿主走 streamWorkspaceFileSearch / fetchFileTree），这一项暂不可用',
};

/**
 * 汇总候选。**每一类都来自真源**，拿不到的那类明说不可用。
 * @param {{plugins?: any[], agents?: any[], sessions?: any[], spaceFiles?: any[], limits?: any}} input
 */
export function buildRefCandidates(input) {
  const src = input || {};
  const limits = src.limits || {};
  return {
    plugins: buildPluginCandidates(src.plugins, { limit: limits.plugins }),
    subagents: buildSubagentCandidates(src.agents, { limit: limits.subagents }),
    sessions: buildSessionCandidates(src.sessions, { limit: limits.sessions }),
    spaces: buildSpaceCandidates(src.spaceFiles, { limit: limits.spaces }),
    files: { ...PROJECT_FILES_UNAVAILABLE },
  };
}

/**
 * 宿主那套「这一段落不落」的判据（组件里的 ea/ee/et/en/er/ei）。
 * @param {any} cand buildRefCandidates 的返回值
 * @param {string} query 当前的 @ 查询串（宿主：本地资源段只在 query 为空时出现）
 * @param {{pluginStatus?: 'idle'|'loading'|'ready'|'error', addCapabilities?: string[]}} [opts]
 * @returns {Record<string, boolean>}
 */
export function hostSectionVisibility(cand, query, opts = {}) {
  const c = cand || {};
  const q = String(query == null ? '' : query);
  const pluginStatus = String(opts.pluginStatus || 'ready');
  const adds = Array.isArray(opts.addCapabilities) ? opts.addCapabilities : [];
  const count = (v) => (Array.isArray(v) ? v.length : 0);
  return {
    local_resources: !q && adds.length > 0,
    plugins: count(c.plugins) > 0 || pluginStatus === 'loading' || pluginStatus === 'error',
    subagents: count(c.subagents) > 0,
    sessions: count(c.sessions) > 0,
    project_files: true,
    cloud_drive: count(c.spaces) > 0,
  };
}

/**
 * 按宿主顺序把可见的段排好（客户端直接照这个画）。
 * @param {any} cand
 * @param {string} query
 * @param {any} [opts]
 */
export function orderedVisibleSections(cand, query, opts) {
  const vis = hostSectionVisibility(cand, query, opts);
  return HOST_MENTION_SECTIONS
    .filter((key) => vis[key])
    .map((key) => ({ key, label: HOST_SECTION_LABEL[key] }));
}
