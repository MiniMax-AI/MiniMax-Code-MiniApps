// @ts-check
// 公开 API 会话源：session.list / session.get / session.observe。
//
// 为什么放在最前面：宿主明确说过内部表结构随时会变，依赖它们的 PR 不会合并。
// 公开 API 才是契约 —— 所以它当主路径；宿主内部表只做兜底，而且取到的每一条
// 都带 data_source，页面照实标出来，不把内部结构伪装成公开数据。
//
// 覆盖范围（宿主 3.1.27 实测）：
//   session.list()  → 最多 50 条最近更新的可见对话：id / 标题 / agent / 状态 / 工作目录 / 时间
//   session.get(id) → 单个对话：上面那些 + 模型 + **最新一条回复**
//   session.observe() → 实时事件流，没有历史
// 公开 API 不给的：消息历史、工具调用、交付物清单、待答问卷、子 agent 会话、任务与事项。

/** 数据来源标记：公开 API / 宿主内部结构。 */
export const SOURCE_PUBLIC = 'public';
export const SOURCE_INTERNAL = 'internal';

const ROSTER_TTL_MS = 15 * 1000;
const DETAIL_TTL_MS = 30 * 1000;
/** 宿主刚起来时 session.* 会回「Mini App Agent is unavailable」，重试几次再放弃。 */
const RETRIES = 4;
const RETRY_DELAY_MS = 1200;

function str(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 公开 API 的会话行 → 面板内部用的会话行。
 * 字段名沿用内部表那一套，下游代码不用改；公开 API 没有的字段如实留空，不猜。
 */
export function mapRosterRow(row) {
  if (!row || typeof row !== 'object') return null;
  const sessionId = str(row.sessionId);
  if (!sessionId) return null;
  return {
    session_id: sessionId,
    title: str(row.title),
    status: str(row.status),
    agent_name: str(row.agent),
    workspace_dir: str(row.workspaceDir),
    created_at_ms: num(row.createdAtMs),
    updated_at_ms: num(row.updatedAtMs),
    is_default_workspace: row.isDefaultWorkspace === true,
    // 公开 API 不说这些：一个都不填，比填错强。
    session_type: null,
    session_kind: null,
    purpose: null,
    archived: null,
    visibility: 'visible',
    error_message: null,
    data_source: SOURCE_PUBLIC,
  };
}

/** 单个会话详情（公开 API）。last_reply 就是宿主给的那条最新回复。 */
export function mapDetailRow(raw, fallbackId) {
  if (!raw || typeof raw !== 'object') return null;
  const sessionId = str(raw.sessionId) || str(fallbackId);
  if (!sessionId) return null;
  return {
    session_id: sessionId,
    title: str(raw.title),
    status: str(raw.status),
    agent_name: str(raw.agent),
    workspace_dir: str(raw.workspaceDir),
    created_at_ms: num(raw.createdAtMs),
    updated_at_ms: num(raw.updatedAtMs),
    model: raw.model || null,
    last_reply: typeof raw.lastAssistantText === 'string' ? raw.lastAssistantText : null,
    error_message: raw.error && raw.error.message ? String(raw.error.message) : null,
    data_source: SOURCE_PUBLIC,
  };
}

/**
 * 建一个公开会话源。
 * 名册与详情分开缓存：名册刷新要一次 list，详情一次 get，都不便宜。
 */
export function createPublicSessions(context) {
  const api = context && context.session ? context.session : null;
  const available = {
    list: Boolean(api && typeof api.list === 'function'),
    get: Boolean(api && typeof api.get === 'function'),
    observe: Boolean(api && typeof api.observe === 'function'),
  };

  let roster = new Map();
  let rosterAt = 0;
  let rosterError = null;
  let refreshing = null;
  const details = new Map();

  /** 刷名册。宿主刚起来时不可用，重试几次再放弃。 */
  async function refresh(options = {}) {
    if (!available.list) {
      rosterError = '这个宿主没有 session.list';
      return { ok: false, count: roster.size, error: rosterError };
    }
    const now = Date.now();
    if (!options.force && rosterAt && now - rosterAt < ROSTER_TTL_MS) {
      return { ok: rosterError === null, count: roster.size, error: rosterError };
    }
    if (refreshing) return refreshing;
    const run = (async () => {
      let lastError = null;
      for (let attempt = 0; attempt < RETRIES; attempt += 1) {
        try {
          const result = await api.list();
          const rows = result && Array.isArray(result.sessions) ? result.sessions : [];
          const next = new Map();
          for (const row of rows) {
            const mapped = mapRosterRow(row);
            if (mapped) next.set(mapped.session_id, mapped);
          }
          roster = next;
          rosterAt = Date.now();
          rosterError = null;
          return { ok: true, count: roster.size, error: null };
        } catch (error) {
          lastError = error && error.message ? String(error.message) : 'unknown';
          if (attempt < RETRIES - 1) await sleep(RETRY_DELAY_MS);
        }
      }
      rosterError = lastError;
      return { ok: false, count: roster.size, error: lastError };
    })();
    refreshing = run;
    try {
      return await run;
    } finally {
      refreshing = null;
    }
  }

  /** 名册里的一条（同步读缓存）。没有就是没有，调用方再决定要不要回退内部表。 */
  function row(sessionId) {
    if (!sessionId) return null;
    return roster.get(String(sessionId)) || null;
  }

  /** 名册全量（同步读缓存）。 */
  function list() {
    return [...roster.values()];
  }

  /** 单个会话详情；取不到返回 null，绝不拿内部表冒充。 */
  async function detail(sessionId) {
    if (!available.get || !sessionId) return null;
    const id = String(sessionId);
    const hit = details.get(id);
    if (hit && Date.now() - hit.at < DETAIL_TTL_MS) return hit.value;
    try {
      const value = mapDetailRow(await api.get(id), id);
      if (value) details.set(id, { at: Date.now(), value });
      return value;
    } catch {
      return null;
    }
  }

  /** 这一套现在有多可用：给设置页和自检看。 */
  function status() {
    return {
      available,
      count: roster.size,
      roster_at: rosterAt ? new Date(rosterAt).toISOString() : null,
      error: rosterError,
    };
  }

  return { available, refresh, row, list, detail, status };
}

/**
 * 每个面板要展示的东西，数据是从公开 API 拿的还是从宿主内部表拿的。
 * 这张表就是维护者要的那份「公开 API 没暴露什么」的清单，也直接摆给用户看。
 */
export function provenanceTable() {
  return [
    { key: 'sessions', label: '对话名册（标题 / 状态 / agent / 工作目录）', source: SOURCE_PUBLIC, api: 'session.list()' },
    { key: 'latest_reply', label: '单个对话的最新一条回复', source: SOURCE_PUBLIC, api: 'session.get(id)' },
    { key: 'live', label: '正在发生什么（实时事件）', source: SOURCE_PUBLIC, api: 'session.observe()' },
    { key: 'messages', label: '消息历史、逐轮拆分、工具调用', source: SOURCE_INTERNAL, api: null },
    { key: 'assets', label: '交付物清单', source: SOURCE_INTERNAL, api: null },
    { key: 'questions', label: '待答问卷', source: SOURCE_INTERNAL, api: null },
    { key: 'tasks', label: '交办任务与任务事件', source: SOURCE_INTERNAL, api: null },
    { key: 'spaces', label: '我的事项', source: SOURCE_INTERNAL, api: null },
  ];
}
