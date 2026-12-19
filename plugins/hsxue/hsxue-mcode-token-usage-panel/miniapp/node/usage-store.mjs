// @ts-check

/**
 * Read-only domain service over the local MiniMax Code runtime token-usage ledger.
 *
 * The single source of truth is the runtime state database that the desktop app maintains:
 *   local_runtime_token_usage   one row per model call (tokens, model, agent, session, turn, ts)
 *   local_runtime_sessions      session metadata (title, kind, archived, visibility, parent)
 *
 * Everything here is read-only. The database is opened with `readOnly: true`, no statement in this
 * module writes, and no caller-supplied value ever reaches SQL as text: filters are bound
 * parameters and ORDER BY is assembled from a fixed whitelist.
 */

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Marks a model the ledger did not record. Never a real model id. */
export const UNKNOWN_MODEL = '__unknown__';

const REQUIRED_TABLES = ['local_runtime_token_usage', 'local_runtime_sessions'];

/** Token components, in the order the UI stacks and lists them. */
const TOKEN_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning'];

/**
 * Every scope filter the API accepts. Absent values mean "no bound".
 * @typedef {object} UsageQuery
 * @property {number | null} [fromMs] inclusive lower bound on the call timestamp
 * @property {number | null} [toMs] exclusive upper bound on the call timestamp
 * @property {string | null} [model] exact model id, or {@link UNKNOWN_MODEL} for unrecorded calls
 * @property {string | null} [agent] exact agent name
 * @property {boolean} [includeTasks] count sub-Agent task sessions
 * @property {boolean} [includeArchived] count archived sessions
 * @property {boolean} [includeHidden] count sessions the app hides
 * @property {boolean} [rollupTasks] group a task session's calls under its parent conversation
 */

/**
 * SQLite `strftime` patterns per bucket size. The bucket is validated before it reaches this map,
 * so no caller-controlled text is ever interpolated into SQL.
 * @type {Record<'hour' | 'day', string>}
 */
const BUCKET_FORMATS = { hour: '%Y-%m-%d %H:00', day: '%Y-%m-%d' };

/** A session whose own activity fits in this span is charted by hour rather than by day. */
const DETAIL_HOUR_SPAN_MS = 48 * 3600000;

/** `total` is the ledger's own definition: input + output + cacheRead + cacheWrite. */
const TOTAL_EXPR =
  '(u.input_tokens + u.output_tokens + u.cache_read_tokens + u.cache_write_tokens)';

const SUM_EXPR = `
  sum(u.input_tokens)        as input,
  sum(u.output_tokens)       as output,
  sum(u.cache_read_tokens)   as cacheRead,
  sum(u.cache_write_tokens)  as cacheWrite,
  sum(u.reasoning_tokens)    as reasoning,
  sum(${TOTAL_EXPR})         as total,
  sum(coalesce(u.cost_usd, 0)) as costUsd
`;

export class UsageSourceError extends Error {
  /**
   * @param {string} code
   * @param {string} message user-facing, free of paths and credentials
   * @param {{ cause?: unknown }} [options]
   */
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = 'UsageSourceError';
    this.code = code;
  }
}

/**
 * Candidate runtime data roots, most specific first. The desktop app keeps its state under
 * `~/.minimax`; the environment overrides exist for relocated or test installations.
 * @returns {string[]}
 */
function candidateRoots() {
  /** @type {string[]} */
  const roots = [];
  for (const name of ['MCODE_DATA_DIR', 'MINIMAX_DATA_DIR', 'MINIMAX_HOME']) {
    const value = process.env[name];
    if (typeof value === 'string' && value.trim() !== '') roots.push(value.trim());
  }
  roots.push(join(homedir(), '.minimax'));
  roots.push(join(homedir(), '.mcode'));
  return roots;
}

/**
 * @returns {string | null} absolute path of the runtime state database, or null when none exists
 */
export function resolveDatabasePath() {
  for (const root of candidateRoots()) {
    const candidate = join(root, 'v2', 'sqlite', 'runtime-state.sqlite');
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** @param {unknown} value */
function toCount(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * @param {Record<string, unknown>} row
 * @returns {{ input: number, output: number, cacheRead: number, cacheWrite: number, reasoning: number, total: number, costUsd: number }}
 */
function toTokens(row) {
  const input = toCount(row.input);
  const output = toCount(row.output);
  const cacheRead = toCount(row.cacheRead);
  const cacheWrite = toCount(row.cacheWrite);
  const reasoning = toCount(row.reasoning);
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    reasoning,
    total: input + output + cacheRead + cacheWrite,
    costUsd: toCount(row.costUsd),
  };
}

/** @param {Record<string, unknown>} row */
function toSessionMeta(row) {
  return {
    sessionId: String(row.sessionId ?? ''),
    title: typeof row.title === 'string' && row.title !== '' ? row.title : null,
    agent: typeof row.agent === 'string' && row.agent !== '' ? row.agent : null,
    kind: typeof row.kind === 'string' && row.kind !== '' ? row.kind : null,
    status: typeof row.status === 'string' && row.status !== '' ? row.status : null,
    archived: toCount(row.archived) === 1,
    hidden: row.visibility === 'hidden',
    parentSessionId:
      typeof row.parentSessionId === 'string' && row.parentSessionId !== '' ? row.parentSessionId : null,
    createdAtMs: row.createdAtMs == null ? null : toCount(row.createdAtMs),
  };
}

const SESSION_META_COLUMNS = `
  m.session_id        as sessionId,
  m.title             as title,
  m.agent_name        as agent,
  m.session_kind      as kind,
  m.status            as status,
  m.archived          as archived,
  m.visibility        as visibility,
  m.parent_session_id as parentSessionId,
  m.created_at_ms     as createdAtMs
`;

/**
 * Whitelisted sort keys for the session table. Values are literal SQL fragments.
 * @type {Record<string, string>}
 */
const SESSION_SORTS = {
  total: 'total',
  input: 'input',
  output: 'output',
  cacheRead: 'cacheRead',
  cacheWrite: 'cacheWrite',
  reasoning: 'reasoning',
  calls: 'calls',
  turns: 'turns',
  lastTs: 'lastTs',
  firstTs: 'firstTs',
  title: 'title',
};

export class UsageStore {
  constructor() {
    /** @type {any} */
    this.db = null;
    /** @type {string | null} */
    this.path = null;
    /** @type {Promise<any> | null} */
    this.opening = null;
  }

  /**
   * Lazily opens the database read-only and verifies the tables this service reads.
   * Safe to call per request: the connection is reused and reopened if the file went away.
   * @returns {Promise<any>}
   */
  async connect() {
    if (this.db && this.path && existsSync(this.path)) return this.db;
    if (this.opening) return this.opening;
    this.opening = this.#open().finally(() => {
      this.opening = null;
    });
    return this.opening;
  }

  async #open() {
    if (this.db) {
      try {
        this.db.close();
      } catch {
        /* already closed */
      }
      this.db = null;
      this.path = null;
    }
    const path = resolveDatabasePath();
    if (!path) {
      throw new UsageSourceError(
        'SOURCE_NOT_FOUND',
        '没有找到本机 MiniMax Code 的运行时数据目录，无法读取 token 用量。',
      );
    }

    /** @type {any} */
    let sqlite;
    try {
      sqlite = await import('node:sqlite');
    } catch (cause) {
      throw new UsageSourceError(
        'SOURCE_UNSUPPORTED',
        '当前运行环境不支持 node:sqlite，无法读取本机用量数据库。',
        { cause },
      );
    }

    /** @type {any} */
    let db;
    try {
      db = new sqlite.DatabaseSync(path, { readOnly: true });
      db.exec('PRAGMA busy_timeout = 5000');
    } catch (cause) {
      throw new UsageSourceError(
        'SOURCE_UNREADABLE',
        '本机用量数据库暂时无法打开（可能正被占用或权限不足），请稍后重试。',
        { cause },
      );
    }

    try {
      const rows = db
        .prepare(
          "select name from sqlite_master where type = 'table' and name in (?, ?)",
        )
        .all(...REQUIRED_TABLES);
      const found = new Set(rows.map((/** @type {any} */ row) => String(row.name)));
      const missing = REQUIRED_TABLES.filter((name) => !found.has(name));
      if (missing.length > 0) {
        throw new UsageSourceError(
          'SCHEMA_UNSUPPORTED',
          '本机用量数据库的表结构与当前版本不一致，无法读取 token 用量。',
        );
      }
    } catch (error) {
      try {
        db.close();
      } catch {
        /* ignore */
      }
      if (error instanceof UsageSourceError) throw error;
      throw new UsageSourceError(
        'SOURCE_UNREADABLE',
        '本机用量数据库暂时无法读取，请稍后重试。',
        { cause: error },
      );
    }

    this.db = db;
    this.path = path;
    return db;
  }

  close() {
    if (!this.db) return;
    try {
      this.db.close();
    } catch {
      /* ignore */
    }
    this.db = null;
    this.path = null;
  }

  /**
   * Builds the shared FROM/WHERE fragment. Every caller-supplied value is bound, never inlined.
   * @param {UsageQuery} query
   * @param {{ sessionOnly?: boolean }} [options] when `sessionOnly` is set, the time, model and
   *   agent bounds are dropped and only the session-visibility predicates remain. The filter
   *   inventory needs the full model and agent list while still ignoring hidden sessions.
   */
  #scope(query, options = {}) {
    const rollup = query.rollupTasks === true;
    /** @type {string[]} */
    const where = [];
    /** @type {(string | number)[]} */
    const params = [];

    if (options.sessionOnly !== true) {
      if (query.fromMs != null) {
        where.push('u.ts >= ?');
        params.push(query.fromMs);
      }
      if (query.toMs != null) {
        where.push('u.ts < ?');
        params.push(query.toMs);
      }
      if (query.model != null) {
        if (query.model === UNKNOWN_MODEL) where.push('u.model is null');
        else {
          where.push('u.model = ?');
          params.push(query.model);
        }
      }
      if (query.agent != null) {
        where.push('u.agent_name = ?');
        params.push(query.agent);
      }
    }
    if (query.includeTasks !== true) {
      where.push("(s.session_kind is null or s.session_kind <> 'task')");
    }
    if (query.includeArchived !== true) {
      where.push('coalesce(m.archived, 0) = 0');
    }
    if (query.includeHidden !== true) {
      where.push("coalesce(m.visibility, 'visible') <> 'hidden'");
    }

    const effectiveSession = rollup
      ? 'coalesce(s.parent_session_id, u.session_id)'
      : 'u.session_id';

    const from = `
      from local_runtime_token_usage u
      left join local_runtime_sessions s on s.session_id = u.session_id
      left join local_runtime_sessions m on m.session_id = ${effectiveSession}
    `;
    return { from, conditions: where, params, effectiveSession, rollup };
  }

  /**
   * @param {any} db
   * @param {string} sql
   * @param {(string | number)[]} params
   */
  #all(db, sql, params) {
    return db.prepare(sql).all(...params);
  }

  /**
   * Visibility predicates for a single session row. The alias is the table alias used by the
   * caller's own query, so the same rules apply to the joined scope and to a direct lookup.
   * @param {UsageQuery} query
   * @param {string} alias
   * @returns {string[]} SQL predicates, all bound-free
   */
  #sessionVisibility(query, alias) {
    /** @type {string[]} */
    const conditions = [];
    if (query.includeTasks !== true) {
      conditions.push(`coalesce(${alias}.session_kind, '') <> 'task'`);
    }
    if (query.includeArchived !== true) {
      conditions.push(`coalesce(${alias}.archived, 0) = 0`);
    }
    if (query.includeHidden !== true) {
      conditions.push(`coalesce(${alias}.visibility, 'visible') <> 'hidden'`);
    }
    return conditions;
  }

  /**
   * Filter inventory and ledger bounds, read once per page load.
   *
   * The inventory lists every model and agent the visible sessions used, so it keeps the full
   * model and agent list while still dropping the sessions the app hides. Without that, a
   * hidden session's rows and titles would leak through this endpoint.
   * @param {UsageQuery} [query]
   * @returns {Promise<any>}
   */
  async meta(query = {}) {
    const db = await this.connect();
    const scope = this.#scope(query, { sessionOnly: true });

    const bounds = db
      .prepare(
        `select count(*) as rows, min(u.ts) as minTs, max(u.ts) as maxTs,
                count(distinct ${scope.effectiveSession}) as sessions
           ${scope.from} ${whereSql(scope.conditions)}`,
      )
      .get(...scope.params);
    const models = this.#all(
      db,
      `select coalesce(u.model, ?) as model, count(*) as calls
         ${scope.from} ${whereSql(scope.conditions)}
        group by 1 order by calls desc, model asc`,
      [UNKNOWN_MODEL, ...scope.params],
    );
    const agents = this.#all(
      db,
      `select u.agent_name as agent, count(*) as calls
         ${scope.from} ${whereSql(scope.conditions)}
        group by 1 order by calls desc, agent asc`,
      scope.params,
    );

    return {
      rowCount: toCount(bounds.rows),
      sessionCount: toCount(bounds.sessions),
      minTs: bounds.minTs == null ? null : toCount(bounds.minTs),
      maxTs: bounds.maxTs == null ? null : toCount(bounds.maxTs),
      models: models.map((/** @type {any} */ row) => ({
        model: String(row.model),
        calls: toCount(row.calls),
      })),
      agents: agents
        .filter((/** @type {any} */ row) => typeof row.agent === 'string' && row.agent !== '')
        .map((/** @type {any} */ row) => ({ agent: String(row.agent), calls: toCount(row.calls) })),
      readAtMs: Date.now(),
    };
  }

  /**
   * Headline totals plus model and agent breakdowns for the selected scope.
   * @param {UsageQuery} query
   * @returns {Promise<any>}
   */
  async summary(query) {
    const db = await this.connect();
    const scope = this.#scope(query);

    const totalsRow = db
      .prepare(
        `select count(*) as calls,
                count(distinct ${scope.effectiveSession}) as sessions,
                count(distinct u.turn_id) as turns,
                min(u.ts) as firstTs,
                max(u.ts) as lastTs,
                ${SUM_EXPR}
           ${scope.from} ${whereSql(scope.conditions)}`,
      )
      .get(...scope.params);

    const byModel = this.#all(
      db,
      `select coalesce(u.model, ?) as model, count(*) as calls,
              count(distinct ${scope.effectiveSession}) as sessions,
              ${SUM_EXPR}
         ${scope.from} ${whereSql(scope.conditions)}
        group by 1 order by total desc, model asc`,
      [UNKNOWN_MODEL, ...scope.params],
    );

    const byAgent = this.#all(
      db,
      `select u.agent_name as agent, count(*) as calls,
              count(distinct ${scope.effectiveSession}) as sessions,
              ${SUM_EXPR}
         ${scope.from} ${whereSql(scope.conditions)}
        group by 1 order by total desc, agent asc`,
      scope.params,
    );

    return {
      calls: toCount(totalsRow.calls),
      sessions: toCount(totalsRow.sessions),
      turns: toCount(totalsRow.turns),
      firstTs: totalsRow.firstTs == null ? null : toCount(totalsRow.firstTs),
      lastTs: totalsRow.lastTs == null ? null : toCount(totalsRow.lastTs),
      tokens: toTokens(totalsRow),
      byModel: byModel.map((/** @type {any} */ row) => ({
        model: String(row.model),
        calls: toCount(row.calls),
        sessions: toCount(row.sessions),
        tokens: toTokens(row),
      })),
      byAgent: byAgent
        .filter((/** @type {any} */ row) => typeof row.agent === 'string' && row.agent !== '')
        .map((/** @type {any} */ row) => ({
          agent: String(row.agent),
          calls: toCount(row.calls),
          sessions: toCount(row.sessions),
          tokens: toTokens(row),
        })),
      readAtMs: Date.now(),
    };
  }

  /**
   * Time series for the trend chart. Empty buckets inside the requested range are filled so the
   * x axis stays evenly spaced.
   * @param {UsageQuery} query
   * @param {{ bucket: 'hour' | 'day', fromMs: number | null, toMs: number | null }} shape
   * @returns {Promise<any>}
   */
  async timeseries(query, shape) {
    const db = await this.connect();
    const scope = this.#scope(query);
    const format = BUCKET_FORMATS[shape.bucket];

    const rows = this.#all(
      db,
      `select strftime('${format}', u.ts / 1000, 'unixepoch', 'localtime') as bucket,
              count(*) as calls,
              ${SUM_EXPR}
         ${scope.from} ${whereSql(scope.conditions)}
        group by 1 order by 1 asc`,
      scope.params,
    );

    /** @type {Map<string, any>} */
    const byBucket = new Map();
    for (const row of rows) {
      byBucket.set(String(row.bucket), {
        bucket: String(row.bucket),
        calls: toCount(row.calls),
        tokens: toTokens(row),
      });
    }

    const keys = fillBucketKeys(shape.bucket, shape.fromMs, shape.toMs, [...byBucket.keys()]);
    const buckets = keys.map((key) => {
      const found = byBucket.get(key);
      return (
        found ?? {
          bucket: key,
          calls: 0,
          tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 0, costUsd: 0 },
        }
      );
    });

    return { bucket: shape.bucket, buckets, readAtMs: Date.now() };
  }

  /**
   * One page of sessions, ordered by a whitelisted key.
   * @param {UsageQuery} query
   * @param {{ sort: string, dir: 'asc' | 'desc', limit: number, offset: number, search: string | null }} page
   * @returns {Promise<any>}
   */
  async sessions(query, page) {
    const db = await this.connect();
    const scope = this.#scope(query);
    const sortColumn = SESSION_SORTS[page.sort] ?? SESSION_SORTS.total;
    const direction = page.dir === 'asc' ? 'asc' : 'desc';

    /** @type {string[]} */
    const extraWhere = [];
    /** @type {(string | number)[]} */
    const extraParams = [];
    if (page.search) {
      const like = `%${escapeLike(page.search)}%`;
      extraWhere.push(
        `(coalesce(m.title, '') like ? escape '\\' or ${scope.effectiveSession} like ? escape '\\')`,
      );
      extraParams.push(like, like);
    }
    const conditions = [...scope.conditions, ...extraWhere];
    const whereClause = whereSql(conditions);
    const params = [...scope.params, ...extraParams];

    const countRow = db
      .prepare(
        `select count(*) as n from (
           select ${scope.effectiveSession} as sid
             ${scope.from} ${whereClause}
            group by sid
         )`,
      )
      .get(...params);

    const rows = this.#all(
      db,
      `select ${scope.effectiveSession} as sessionId,
              ${SESSION_META_COLUMNS},
              count(*) as calls,
              count(distinct u.turn_id) as turns,
              min(u.ts) as firstTs,
              max(u.ts) as lastTs,
              ${SUM_EXPR}
         ${scope.from} ${whereClause}
        group by ${scope.effectiveSession}
        order by ${sortColumn} ${direction}, sessionId asc
        limit ? offset ?`,
      [...params, page.limit, page.offset],
    );

    const sessions = rows.map((/** @type {any} */ row) => ({
      ...toSessionMeta(row),
      calls: toCount(row.calls),
      turns: toCount(row.turns),
      firstTs: toCount(row.firstTs),
      lastTs: toCount(row.lastTs),
      tokens: toTokens(row),
      models: /** @type {string[]} */ ([]),
    }));

    if (sessions.length > 0) {
      const ids = sessions.map((/** @type {any} */ item) => item.sessionId);
      const placeholders = ids.map(() => '?').join(', ');
      const modelRows = this.#all(
        db,
        `select ${scope.effectiveSession} as sessionId,
                coalesce(u.model, ?) as model,
                sum(${TOTAL_EXPR}) as total
           ${scope.from} ${whereSql([
             ...scope.conditions,
             `${scope.effectiveSession} in (${placeholders})`,
           ])}
          group by 1, 2 order by total desc`,
        [UNKNOWN_MODEL, ...scope.params, ...ids],
      );
      /** @type {Map<string, string[]>} */
      const modelMap = new Map();
      for (const row of modelRows) {
        const key = String(row.sessionId);
        const list = modelMap.get(key) ?? [];
        list.push(String(row.model));
        modelMap.set(key, list);
      }
      for (const item of sessions) item.models = modelMap.get(item.sessionId) ?? [];
    }

    return {
      total: toCount(countRow.n),
      limit: page.limit,
      offset: page.offset,
      sort: sortColumn,
      dir: direction,
      sessions,
      readAtMs: Date.now(),
    };
  }

  /**
   * One session: metadata, totals, its own time series, model mix and heaviest turns.
   * @param {UsageQuery} query
   * @param {string} sessionId
   * @param {{ bucket: 'auto' | 'hour' | 'day' }} shape
   * @returns {Promise<any>}
   */
  async sessionDetail(query, sessionId, shape) {
    const db = await this.connect();
    const scope = this.#scope(query);
    const whereClause = whereSql([...scope.conditions, `${scope.effectiveSession} = ?`]);
    const params = [...scope.params, sessionId];

    const totalsRow = db
      .prepare(
        `select count(*) as calls,
                count(distinct u.turn_id) as turns,
                min(u.ts) as firstTs,
                max(u.ts) as lastTs,
                ${SUM_EXPR}
           ${scope.from} ${whereClause}`,
      )
      .get(...params);

    const firstTs = totalsRow.firstTs == null ? null : toCount(totalsRow.firstTs);
    const lastTs = totalsRow.lastTs == null ? null : toCount(totalsRow.lastTs);
    // The page's range can be a month while this one session ran for three hours, so `auto`
    // decides from the session's own span rather than from the filter range.
    const bucket =
      shape.bucket === 'auto'
        ? firstTs !== null && lastTs !== null && lastTs - firstTs <= DETAIL_HOUR_SPAN_MS
          ? 'hour'
          : 'day'
        : shape.bucket;
    const format = BUCKET_FORMATS[bucket];

    const calls = toCount(totalsRow.calls);
    // The session row itself has to pass the same visibility rules as the joined scope, or a
    // hidden session would still hand out its title through this endpoint.
    const metaRow = db
      .prepare(
        `select ${SESSION_META_COLUMNS}
           from local_runtime_sessions m
          ${whereSql([...this.#sessionVisibility(query, 'm'), 'm.session_id = ?'])}`,
      )
      .get(sessionId);

    const parentRow = metaRow?.parentSessionId
      ? db
          .prepare(
            `select p.session_id as sessionId, p.title as title
               from local_runtime_sessions p
              ${whereSql([
                ...this.#sessionVisibility(query, 'p'),
                'p.session_id = ?',
              ])}`,
          )
          .get(metaRow.parentSessionId)
      : null;

    const seriesRows = this.#all(
      db,
      `select strftime('${format}', u.ts / 1000, 'unixepoch', 'localtime') as bucket,
              count(*) as calls,
              ${SUM_EXPR}
         ${scope.from} ${whereClause}
        group by 1 order by 1 asc`,
      params,
    );

    const byModel = this.#all(
      db,
      `select coalesce(u.model, ?) as model, count(*) as calls, ${SUM_EXPR}
         ${scope.from} ${whereClause}
        group by 1 order by total desc, model asc`,
      [UNKNOWN_MODEL, ...params],
    );

    const byAgent = this.#all(
      db,
      `select u.agent_name as agent, count(*) as calls, ${SUM_EXPR}
         ${scope.from} ${whereClause}
        group by 1 order by total desc, agent asc`,
      params,
    );

    const turns = this.#all(
      db,
      `select u.turn_id as turnId, count(*) as calls,
              min(u.ts) as firstTs, max(u.ts) as lastTs,
              ${SUM_EXPR}
         ${scope.from} ${whereClause}
        group by 1 order by total desc, turnId asc
        limit 20`,
      params,
    );

    const byBucket = new Map(
      seriesRows.map((/** @type {any} */ row) => [
        String(row.bucket),
        { bucket: String(row.bucket), calls: toCount(row.calls), tokens: toTokens(row) },
      ]),
    );
    const keys = fillBucketKeys(bucket, firstTs, lastTs === null ? null : lastTs + 1, [
      ...byBucket.keys(),
    ]);

    return {
      sessionId,
      found: calls > 0 || metaRow != null,
      session: metaRow ? toSessionMeta(metaRow) : null,
      parent:
        parentRow && typeof parentRow.title === 'string'
          ? { sessionId: String(parentRow.sessionId), title: parentRow.title }
          : null,
      calls,
      turns: toCount(totalsRow.turns),
      firstTs,
      lastTs,
      tokens: toTokens(totalsRow),
      bucket,
      buckets: keys.map(
        (key) =>
          byBucket.get(key) ?? {
            bucket: key,
            calls: 0,
            tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 0, costUsd: 0 },
          },
      ),
      byModel: byModel.map((/** @type {any} */ row) => ({
        model: String(row.model),
        calls: toCount(row.calls),
        tokens: toTokens(row),
      })),
      byAgent: byAgent
        .filter((/** @type {any} */ row) => typeof row.agent === 'string' && row.agent !== '')
        .map((/** @type {any} */ row) => ({
          agent: String(row.agent),
          calls: toCount(row.calls),
          tokens: toTokens(row),
        })),
      topTurns: turns.map((/** @type {any} */ row) => ({
        turnId: String(row.turnId),
        calls: toCount(row.calls),
        firstTs: toCount(row.firstTs),
        lastTs: toCount(row.lastTs),
        tokens: toTokens(row),
      })),
      readAtMs: Date.now(),
    };
  }
}

/**
 * @param {readonly string[]} conditions already-safe SQL predicates
 * @returns {string} a `where` clause, or an empty string when there is nothing to filter
 */
function whereSql(conditions) {
  return conditions.length > 0 ? `where ${conditions.join(' and ')}` : '';
}

/** @param {string} value */
function escapeLike(value) {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * @param {string} value
 * @returns {number | null} local midnight of a `YYYY-MM-DD` or `YYYY-MM-DD HH:MM` key, else null
 */
function parseBucketKey(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?$/.exec(value);
  if (!match) return null;
  const [, y, m, d, h, min] = match;
  return new Date(
    Number(y),
    Number(m) - 1,
    Number(d),
    h === undefined ? 0 : Number(h),
    min === undefined ? 0 : Number(min),
  ).getTime();
}

/**
 * @param {string} value
 * @param {'hour' | 'day'} bucket
 */
function formatBucketKey(value, bucket) {
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  const date = new Date(value);
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return bucket === 'hour' ? `${day} ${pad(date.getHours())}:00` : day;
}

/**
 * Produces an evenly spaced key list covering the requested range (or the observed data range when
 * the query is unbounded), so a quiet day still occupies its slot on the axis.
 * @param {'hour' | 'day'} bucket
 * @param {number | null} fromMs
 * @param {number | null} toMs
 * @param {string[]} observedKeys
 * @returns {string[]}
 */
function fillBucketKeys(bucket, fromMs, toMs, observedKeys) {
  const step = bucket === 'hour' ? 3600000 : 86400000;
  const sorted = [...observedKeys].sort();
  const firstObserved = sorted.length > 0 ? parseBucketKey(sorted[0]) : null;
  const lastObserved = sorted.length > 0 ? parseBucketKey(sorted[sorted.length - 1]) : null;

  let start = fromMs ?? firstObserved;
  let end = toMs ?? (lastObserved == null ? null : lastObserved + step);
  if (start == null || end == null) return sorted;

  // Snap to the bucket grid in local time so keys line up with SQLite's `localtime` formatting.
  const startDate = new Date(start);
  startDate.setMinutes(0, 0, 0);
  if (bucket === 'day') startDate.setHours(0, 0, 0, 0);
  start = startDate.getTime();

  const endDate = new Date(end - 1);
  endDate.setMinutes(0, 0, 0);
  if (bucket === 'day') endDate.setHours(0, 0, 0, 0);
  end = endDate.getTime() + step;

  /** @type {string[]} */
  const keys = [];
  for (let cursor = start; cursor < end; cursor += step) {
    keys.push(formatBucketKey(cursor, bucket));
    if (keys.length > 2000) break;
  }
  return keys.length > 0 ? keys : sorted;
}

export { TOKEN_FIELDS };
