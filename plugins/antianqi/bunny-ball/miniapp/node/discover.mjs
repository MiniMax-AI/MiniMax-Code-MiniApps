// @ts-check

/**
 * 自动发现「**这个用户自己的** Bunny 会话」。
 *
 * ## 为什么要有这个模块（多用户适配）
 *
 * 旧版把一条会话 id **写死**在包里（DEFAULT_TARGET_SESSION_ID），
 * 换机器换账号后：
 *   - 那条会话**不属于**新用户 ⇒ 投递落进一个陌生会话；
 *   - 更糟的是它是**假成功**（状态条显示「本会话同步中」，因为 id 非空）。
 *
 * 这台机器上的 Bunny 主会话是 **visibility=hidden** 的
 * （宿主查询层 includeHidden===false ⇒ agent.sessions() 列表里**看不到**它），
 * 所以「遍历会话列表找 agent=bunny」这条路**从来就找不到它**。
 *
 * ## 现在怎么找到（两条路，先准后宽）
 *
 *   ① **宿主 SQLite 反查**（准）：宿主 runtime-state.sqlite 的 `agents` 表里
 *      有一行 `agent_name='bunny'`，它的 `main_session_id` **就是**本机
 *      Bunny 主会话的 id。查 `local_runtime_sessions` 还能看到
 *      visibility / title（hidden 也照样查得到 —— 直接按主键查，不走列表）。
 *   ② **agent.sessions() 遍历**（宽）：宿主要是哪天把 main_session_id 置空了，
 *      还有一条兜底 —— 列表里 agent 名对得上的那条。
 *
 * 两条都读不到 ⇒ **明确落到「未连接」**，报清楚原因
 * （本机没有那个 agent / 那个 agent 还没有主会话），
 * **绝不静默另开一条会话**冒充连上了。
 *
 * ⚠️ 全程**只读**：宿主数据库只开 readOnly；WAL 打不开就拷一份临时副本再读，
 *   绝不写宿主库。
 *
 * @module miniapp/node/discover
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { resolveHostHome } from './inventory.mjs';

/** 目标 Agent 的默认名（Bunny 那个助手）。 */
export const DEFAULT_TARGET_AGENT = 'bunny';

/**
 * 目标 Agent 名 —— **参数化**。
 *
 * ⚠️ 为什么不写死：换一个用户 / 换一个账号，宿主那边的助手可能不叫这个名字。
 *   写死会让「本机没有这个 agent」变成一句看不出来的失败。
 *   环境变量 `BUNNY_BALL_TARGET_AGENT` 可以改；改不动就用默认值。
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function targetAgentName(env = process.env) {
  const raw = String((env && env.BUNNY_BALL_TARGET_AGENT) || '').trim();
  return raw || DEFAULT_TARGET_AGENT;
}

/**
 * 只读打开宿主的 runtime-state.sqlite。
 *
 * ⚠️ readOnly 打不开（WAL 需要恢复）时，退化成「拷到临时目录再读」——
 *   写的是临时副本，**绝不动宿主数据库**。
 *
 * @param {string} dbPath
 * @returns {Promise<any>} DatabaseSync 实例（调用方负责 close）
 */
export async function openHostDb(dbPath) {
  const { DatabaseSync } = await import('node:sqlite');
  try {
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    const { mkdtemp, copyFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const dir = await mkdtemp(join(tmpdir(), 'bunny-ball-host-'));
    const copy = join(dir, 'runtime-state.sqlite');
    await copyFile(dbPath, copy);
    try {
      await copyFile(dbPath + '-wal', copy + '-wal');
    } catch {
      /* 没有 WAL 也照样能读 */
    }
    return new DatabaseSync(copy);
  }
}

/**
 * 从宿主库里反查某个 agent 的主会话 id。
 *
 * @param {string} hostHome 宿主数据目录
 * @param {string} agentName 目标 agent 名
 * @param {{sqlitePath?: string}} [options]
 * @returns {Promise<{sessionId: string, title: string, visibility: string, reason: string}>}
 */
export async function readAgentMainSession(hostHome, agentName, options = {}) {
  const empty = { sessionId: '', title: '', visibility: '', reason: '' };
  if (!hostHome) {
    return { ...empty, reason: '找不到宿主数据目录' };
  }
  const sqlitePath = options.sqlitePath || join(hostHome, 'v2', 'sqlite', 'runtime-state.sqlite');
  if (!existsSync(sqlitePath)) {
    // ⚠️ **这句话要说准**（2026-11-27 修）：原来写「宿主数据库不在预期位置」，
    //   可它只覆盖**文件不在**这一种情况；库在但**表里没有这一行**是另一回事，
    //   两者的建议完全不同（一个是「宿主没装在这个位置」，一个是「这台机器没这个助手」）。
    return { ...empty, reason: '宿主数据库不在预期位置（' + sqlitePath + '）—— 读不到本机的助手与会话记录' };
  }
  let db = null;
  try {
    db = await openHostDb(sqlitePath);
    const row = db
      .prepare('SELECT main_session_id, legacy_history_session_id FROM agents WHERE agent_name = ?')
      .get(agentName);
    const sessionId = String((row && row.main_session_id) || '').trim()
      || String((row && row.legacy_history_session_id) || '').trim();
    if (!sessionId) {
      // ⚠️ **「表里没有这一行」和「有这一行但还没主会话」必须分开说**（2026-11-27 修）：
      //   原来两种情况都报「本机有 X 这个助手，但它还没有主会话」——
      //   可**表里根本没有 X 这一行**时，这句话是**错的**（本机压根没这个助手），
      //   会把用户引到错误的操作上（去「建会话」，而不是「装助手」）。
      const reason = row
        ? '本机有 ' + agentName + ' 这个助手，但它还没有主会话'
        : '宿主库里没有 ' + agentName + ' 这个助手（本机可能还没装这个助手）';
      return { ...empty, reason };
    }
    // ⚠️ 会话行查得到就补上标题/可见性；查不到**不否决**这个 id
    //   （会话可能刚建好还没落进会话表）。
    let title = '';
    let visibility = '';
    try {
      const s = db
        .prepare('SELECT title, visibility FROM local_runtime_sessions WHERE session_id = ?')
        .get(sessionId);
      if (s && typeof s === 'object') {
        title = String(s.title ?? '');
        visibility = String(s.visibility ?? '');
      }
    } catch {
      /* 查不到就空着 */
    }
    return { sessionId, title, visibility, reason: '' };
  } catch (error) {
    return {
      ...empty,
      reason: '读宿主数据库失败：' + (error instanceof Error ? error.message : 'unknown'),
    };
  } finally {
    try {
      db?.close?.();
    } catch {
      /* 关不掉就算了 */
    }
  }
}

/**
 * 这条会话在**本机**宿主库里到底存不存在？
 *
 * ## 为什么需要这条判据（2026-11-27 · F2）
 *
 * 升级场景：老版本把一条会话 id 写死在包里 ⇒ 换机器 / 换账号之后，
 * 存档（state.json）里躺着的那条 id **属于别人**。
 *   - 留着它 ⇒ 插件「连上」了一个**这台机器上根本没有**的会话（假成功）；
 *   - 而且它是「用户手动固定」的（targetAuto=false）⇒ 用户界面上还显示
 *     「已固定」⇒ 看起来像是用户自己配的，不该被系统动。
 *
 * ⇒ 升级之后必须**自己判一次**：这条 id 在**本机**宿主库里查不到
 *   ⇒ 判定为「失效目标」⇒ 清掉、重走自动发现。
 *
 * ## 三态返回（不要压成两态）
 *
 *   known=true,  exists=true  —— 这条会话在本机，真的
 *   known=true,  exists=false —— **本机没有这条会话** ⇒ 失效目标（可以清）
 *   known=false                —— **判不出来**（库读不到 / 表不存在）
 *                                ⇒ **不许清**（宁可留着也不误删用户钉的会话）
 *
 * ⚠️ 全程**只读**：宿主数据库只开 readOnly；WAL 打不开就拷临时副本再读。
 *
 * @param {string} hostHome 宿主数据目录
 * @param {string} sessionId 要判的会话 id
 * @param {{sqlitePath?: string}} [options]
 * @returns {Promise<{known: boolean, exists: boolean, reason: string}>}
 */
export async function sessionOnThisMachine(hostHome, sessionId, options = {}) {
  const id = String(sessionId || '').trim();
  if (!id) return { known: false, exists: false, reason: '没有会话 id' };
  if (!hostHome) return { known: false, exists: false, reason: '找不到宿主数据目录' };
  const sqlitePath = options.sqlitePath || join(hostHome, 'v2', 'sqlite', 'runtime-state.sqlite');
  if (!existsSync(sqlitePath)) {
    return { known: false, exists: false, reason: '宿主数据库不在预期位置（' + sqlitePath + '）' };
  }
  let db = null;
  try {
    db = await openHostDb(sqlitePath);
    const row = db
      .prepare('SELECT session_id FROM local_runtime_sessions WHERE session_id = ?')
      .get(id);
    if (row) return { known: true, exists: true, reason: '' };
    return {
      known: true,
      exists: false,
      reason: '本机宿主库里没有这条会话（' + (id.length > 16 ? id.slice(0, 16) : id) + '…）',
    };
  } catch (error) {
    // ⚠️ **表不存在 / 库打不开 ⇒ 判不出来**（known=false）⇒ 调用方不许据此清目标。
    return {
      known: false,
      exists: false,
      reason: '读宿主数据库失败：' + (error instanceof Error ? error.message : 'unknown'),
    };
  } finally {
    try {
      db?.close?.();
    } catch {
      /* 关不掉就算了 */
    }
  }
}

/**
 * 宿主有没有这个 agent？
 *
 * ⚠️ **这一条是「明确报错」的关键**：读不到会话时，要能分清
 *   「这台机器上没有 Bunny 这个助手」和「有，但还没建会话」——
 *   这两件事给用户的建议完全不同。
 *
 * @param {any} context
 * @param {string} agentName
 * @returns {Promise<{exists: boolean, known: boolean, reason: string}>}
 */
export async function agentExists(context, agentName) {
  const agent = context && context.agent;
  if (!agent || typeof agent.agents !== 'function') {
    return { exists: false, known: false, reason: '宿主没有提供 agent.agents()' };
  }
  try {
    const listed = await agent.agents();
    const names = (Array.isArray(listed?.agents) ? listed.agents : [])
      .map((item) => String(item?.name ?? ''))
      .filter(Boolean);
    if (!names.length) {
      return { exists: false, known: true, reason: '宿主没有列出任何助手' };
    }
    if (names.includes(agentName)) {
      return { exists: true, known: true, reason: '' };
    }
    return {
      exists: false,
      known: true,
      reason: '这台机器上没有名为 ' + agentName + ' 的助手（现有：' + names.join('、') + '）',
    };
  } catch (error) {
    return {
      exists: false,
      known: false,
      reason: 'agent.agents() 调用失败：' + (error instanceof Error ? error.message : 'unknown'),
    };
  }
}

/**
 * 列出会话（宿主给的列表）。
 *
 * @param {any} context
 * @returns {Promise<{ok: boolean, sessions: any[], reason: string}>}
 */
export async function listSessions(context) {
  const agent = context && context.agent;
  if (!agent || typeof agent.sessions !== 'function') {
    return { ok: false, sessions: [], reason: '宿主没有提供 agent.sessions()（session.read 没生效）' };
  }
  try {
    const result = await agent.sessions();
    return {
      ok: true,
      sessions: Array.isArray(result?.sessions) ? result.sessions : [],
      reason: '',
    };
  } catch (error) {
    return {
      ok: false,
      sessions: [],
      reason: 'agent.sessions() 调用失败：' + (error instanceof Error ? error.message : 'unknown'),
    };
  }
}

/**
 * 自动发现目标会话。
 *
 * @param {{
 *   context?: any,
 *   hostHome?: string,
 *   agentName?: string,
 *   sqlitePath?: string,
 *   listSessions?: () => Promise<{ok: boolean, sessions: any[], reason: string}>,
 *   agentExists?: () => Promise<{exists: boolean, known: boolean, reason: string}>,
 * }} [options]
 * @returns {Promise<{
 *   ok: boolean, sessionId: string, source: string, agentName: string,
 *   title: string, visibility: string, reason: string
 * }>}
 */
export async function discoverTargetSession(options = {}) {
  const agentName = String(options.agentName || targetAgentName()).trim() || DEFAULT_TARGET_AGENT;
  const list = options.listSessions || (() => listSessions(options.context));
  const hasAgent = options.agentExists || (() => agentExists(options.context, agentName));

  // ① 宿主 SQLite 反查（准）。
  // ⚠️ **只在给了 dataDir 时才去推宿主目录**：没有 dataDir 就直接跳过这条路。
  //   否则自检里那些「没给宿主目录」的调用会一路退到
  //   「当前用户的 .minimax」⇒ 测到的是**真机器**上的会话（不确定）。
  let hostHome = String(options.hostHome || '').trim();
  if (!hostHome && options.dataDir) {
    try {
      hostHome = await resolveHostHome({
        dataDir: options.dataDir,
        pluginRoot: options.pluginRoot,
      });
    } catch {
      hostHome = '';
    }
  }
  const main = await readAgentMainSession(hostHome, agentName, { sqlitePath: options.sqlitePath });
  if (main.sessionId) {
    return {
      ok: true,
      sessionId: main.sessionId,
      source: 'host-db',
      agentName,
      title: main.title,
      visibility: main.visibility,
      reason: '',
    };
  }

  // ② agent.sessions() 遍历（宽）。
  const listed = await list();
  if (listed.ok) {
    for (const item of listed.sessions) {
      const id = String(item?.sessionId ?? '');
      if (!id) continue;
      const name = String(item?.agent ?? '');
      if (name && name === agentName) {
        return {
          ok: true,
          sessionId: id,
          source: 'sessions',
          agentName,
          title: String(item?.title ?? ''),
          visibility: '',
          reason: '',
        };
      }
    }
  }

  // ③ 两条路都没找到 ⇒ 说清楚到底是「没有这个助手」还是「有但没会话」。
  const agentState = await hasAgent();
  const reason = agentState.exists
    ? '本机的 ' + agentName + ' 助手还没有会话（先在 MCode 里打开一次它）'
    : (agentState.reason || main.reason || listed.reason || '没有找到可用的目标会话');
  return {
    ok: false,
    sessionId: '',
    source: 'none',
    agentName,
    title: '',
    visibility: '',
    reason,
  };
}
