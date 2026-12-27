// The Mini App can request a one-off import from another local tool. It never
// grants a directory, runs a scanner, opens a foreign chat or persists a token.
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { badRequest, conflict, notFound } from "./http.mjs";
import { t } from "./i18n.mjs";
import { SOURCE_LIMIT, directoryCatalog, indexDirectory, validSourceId } from "./source-records.mjs";
import { TITLE_TEXT_LIMIT } from "./store.mjs";

const TOOLS = new Map(Object.entries({
  dsh: "DSH", codex: "Codex", opencode: "OpenCode", claude: "Claude Code", workbuddy: "WorkBuddy", antigravity: "Antigravity",
  pi: "pi", grok: "Grok Build",
}));
const TTL = 5 * 60_000;
const invalid = () => badRequest(t("请从其他工具中重新选择会话。"));
const stale = () => conflict(t("目录或会话已变化，请重新查找。"));
const clean = value => typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").trim() : "";
const only = (value, fields) => {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !fields.includes(key)) ||
      (value.allTime !== undefined && typeof value.allTime !== "boolean")) throw invalid();
};
function pageParams({ offset = 0, query = "", allTime = false }) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000 || offset % SOURCE_LIMIT ||
      typeof query !== "string" || query.length > 100) throw invalid();
  return { filter: "all", offset, query: query.trim(), allTime, titlesOnly: true };
}
function readError(error) {
  switch (error.message) {
    case "missing": return notFound(t("未找到此工具的本机会话索引"));
    case "accounts": return badRequest(t("此索引含多个账号，无法确认当前账号的会话范围"));
    case "locked": return conflict(t("工具正在写入索引，请稍后刷新"));
    case "permission": return badRequest(t("无法读取索引，请检查 MiniMax Code 的文件读取权限。"));
    case "timeout": return conflict(t("读取超时，请稍后重试。"));
    default: return badRequest(t("无法读取此版本的本地索引，请检查版本或访问权限"));
  }
}

// A local creation receipt survives a restart and a same-host restore. It is
// not a native captureKey, a reusable file permission, or a portable task ID.
function identity(row) {
  return createHash("sha256").update(JSON.stringify(["external-import/v1", row.tool, row.nativeId,
    row.tool === "dsh" ? row.incarnation : null])).digest("hex");
}
function titleOf(row) {
  const title = clean(row.title).slice(0, 160);
  return row.titleFallback || !title || title === row.nativeId ? t("未命名会话") : title;
}

function folderRow(item) {
  const directory = indexDirectory(item?.directory);
  if (!directory || directory === path.parse(directory).root || !Number.isSafeInteger(item.at)) return;
  const leaf = clean(path.basename(directory));
  if (leaf) return { directory, leaf, at: item.at };
}

export function createExternalImport({ preview, getState, resolveDshHome, create }) {
  // Separate pools prevent page turns from expiring the chosen folder.
  const folders = new Map(), sessions = new Map();
  let lifetime = new AbortController(), active = 0;
  function remember(pool, entry) {
    const token = randomUUID(), now = Date.now();
    for (const [key, value] of pool) {
      if (value.until > now && pool.size < 10 * SOURCE_LIMIT) break;
      pool.delete(key);
    }
    pool.set(token, { ...entry, until: now + TTL });
    return token;
  }
  function lookup(pool, token) {
    const saved = pool.get(token);
    if (!saved || saved.until <= Date.now()) throw stale();
    return saved;
  }
  async function read(input, signal) {
    if (active >= 2) throw conflict(t("正在读取本地会话，请稍后重试"));
    const abort = AbortSignal.any([signal, lifetime.signal]);
    active++;
    try {
      abort.throwIfAborted();
      const key = input.tool === "dsh" ? { ...input, dshHome: resolveDshHome() } : input;
      const result = await preview(key, { signal: abort });
      abort.throwIfAborted();
      return result;
    } catch (error) {
      if (abort.aborted) throw stale();
      throw readError(error);
    } finally { active--; }
  }
  async function page(input, signal) {
    const result = await read(input, signal);
    const rows = result.rows.filter(row => row?.tool === input.tool && row.directory === input.directory &&
      validSourceId(row.nativeId) && Number.isSafeInteger(row.at) && row.at > 0 &&
      (!row.ungrouped || input.includeUngrouped === true) &&
      (input.tool !== "dsh" || (Number.isSafeInteger(row.incarnation) && row.incarnation > 0)));
    const hints = input.tool === "grok" && Array.isArray(result.pasteOnly) ? new Set(result.pasteOnly) : null;
    return { ...result, rows: rows.slice(0, SOURCE_LIMIT).map(row =>
      hints?.has(row.nativeId) ? { ...row, pasteOnly: true } : row) };
  }
  // Share the existing two-worker ceiling. A reset between two reads must
  // invalidate the whole selection, including work not yet dispatched.
  function discovery(tools, signal) {
    const scope = AbortSignal.any([signal, lifetime.signal]);
    const errors = new Map();
    let warning = false;
    const check = () => { if (scope.aborted) throw stale(); };
    async function one(tool, load, optional = false) {
      check();
      let result;
      try { result = await load(scope); }
      catch (error) {
        check();
        if (!optional || error.code !== "not-found") errors.set(tool, error.message);
        return;
      }
      check();
      if (result.warning) warning = true;
      return result;
    }
    async function each(visit) {
      if (active >= 2) throw conflict(t("正在读取本地会话，请稍后重试"));
      let next = 0;
      const consume = async () => {
        while (next < tools.length) await visit(tools[next++]);
      };
      await Promise.all(Array.from({ length: Math.min(2 - active, tools.length) }, consume));
      check();
    }
    function status() {
      check();
      return { warning, errors: tools.filter(tool => errors.has(tool)).map(tool => ({ tool, error: errors.get(tool) })) };
    }
    return { one, each, status };
  }
  async function catalog(tools, options, signal) {
    const batch = discovery(tools, signal), merged = directoryCatalog(tools, options, folderRow);
    await batch.each(tool => merged.collect(tool, page =>
      batch.one(tool, abort => read({ tool, discover: true, page }, abort), page.offset === 0)));
    const rows = merged.sorted();
    return { ...batch.status(), rows, more: rows.length > options.offset + SOURCE_LIMIT };
  }
  async function mergedPage({ directory, tools }, options, signal) {
    const batch = discovery(tools, signal), rows = [];
    // Keep one title page per tool. A row carries *its own* query and
    // offset, so transcript preview and save recheck the exact native page.
    const streams = tools.map(tool => ({ tool, offset: 0 }));
    const load = async stream => {
      const input = { tool: stream.tool, directory, page: { ...options, offset: stream.offset } };
      const result = await batch.one(input.tool, abort => page(input, abort));
      stream.rows = result?.rows || [];
      stream.input = input;
      stream.offset += SOURCE_LIMIT;
      stream.more = !!result?.more;
    };
    await batch.each(tool => load(streams.find(s => s.tool === tool)));
    for (let i = 0; rows.length < SOURCE_LIMIT; i++) {
      let first;
      for (const stream of streams) {
        while (!stream.rows.length && stream.more) await load(stream);
        if (stream.rows.length && (!first || stream.rows[0].at > first.rows[0].at)) first = stream;
      }
      if (!first) break;
      const row = first.rows.shift();
      if (i >= options.offset) rows.push({ row, input: first.input });
    }
    return { ...batch.status(), rows, more: streams.some(stream => stream.more || stream.rows.length > 0) };
  }
  const commands = {
    async "external.folders"(payload, signal) {
      only(payload, ["tool", "tools", "allTime", "offset", "query", "includeUngrouped"]);
      const { tool, tools, includeUngrouped } = payload;
      const options = pageParams(payload);
      if (tools !== undefined) {
        if (tool !== undefined || includeUngrouped !== undefined || !Array.isArray(tools) || !tools.length ||
            tools.length > TOOLS.size || new Set(tools).size !== tools.length || !tools.every(key => TOOLS.has(key))) throw invalid();
      } else if (!TOOLS.has(tool) || (includeUngrouped !== undefined &&
        (tool !== "dsh" || typeof includeUngrouped !== "boolean"))) throw invalid();
      const source = { tool, ...(includeUngrouped && { includeUngrouped }) };
      const owner = lifetime.signal;
      const result = tools ? await catalog(tools, options, signal) : await read({ ...source, discover: true, page: options }, signal);
      if (owner.aborted || signal.aborted) throw stale();
      const rows = tools ? result.rows : result.directories.slice(0, SOURCE_LIMIT).map(folderRow).filter(Boolean);
      const names = new Map();
      for (const { leaf } of rows) names.set(leaf, (names.get(leaf) || 0) + 1);
      // Disambiguate repeated folder names without sending absolute paths.
      const seen = new Map();
      const visible = [], start = tools ? options.offset : 0;
      for (const [i, { directory, leaf, at, tools: members }] of rows.entries()) {
        if (visible.length === SOURCE_LIMIT) break;
        const label = names.get(leaf) > 1 ? [clean(path.basename(path.dirname(directory))), leaf].filter(Boolean).join(" / ") : leaf;
        const number = 1 + (seen.get(label) || 0);
        seen.set(label, number);
        if (i < start) continue;
        const token = remember(folders, members ? { tools: [...members], directory } : { ...source, directory });
        visible.push({ name: number === 1 ? label : label + " · " + number, at, token, ...(members && { tools: members }) });
      }
      return { more: !!result.more, warning: !!result.warning, folders: visible, ...(tools && { errors: result.errors }) };
    },
    async "external.sessions"(payload, signal) {
      only(payload, ["token", "offset", "query", "allTime"]);
      const { token } = payload;
      const { tool, tools, directory, includeUngrouped } = lookup(folders, token);
      const input = { tool, directory, ...(includeUngrouped && { includeUngrouped }), page: pageParams(payload) };
      const result = tools ? await mergedPage({ tools, directory }, input.page, signal) : await page(input, signal);
      const items = tools ? result.rows : result.rows.map(row => ({ row, input }));
      lookup(folders, token);
      const state = getState();
      const owners = new Map(state.tasks.map(task => [task.createIntent, task]));
      const deleted = new Set(state.recovery.map(item => item.task?.createIntent));
      return { more: !!result.more, warning: !!result.warning, ...(tools && { errors: result.errors }), rows: items.map(({ row, input }) => {
        const digest = identity(row), title = titleOf(row), at = row.at;
        const owner = owners.get(digest);
        const ungrouped = row.ungrouped === true;
        return { token: remember(sessions, { input, digest, at, title, ungrouped, row }), title, at,
          ...(tools && { tool: row.tool }), ...(ungrouped && { ungrouped }),
          ...(row.tool === "grok" && row.pasteOnly === true && { pasteOnly: true }),
          ...(owner ? { taskId: owner.id, taskCreatedAt: owner.createdAt } : deleted.has(digest) ? { deleted: true } : {}) };
      }) };
    },
    async "external.create"(payload, signal) {
      only(payload, ["token", "title", "projectId"]);
      const { token, projectId } = payload;
      const title = clean(payload.title);
      if (!title || title.length > TITLE_TEXT_LIMIT || (projectId != null && typeof projectId !== "string")) throw invalid();
      const saved = lookup(sessions, token);
      // No lock while reading someone else's index. Re-read the same page and
      // require the exact selected row, even if its position has changed.
      const { rows } = await page(saved.input, signal);
      lookup(sessions, token);
      if (!rows.some(row => identity(row) === saved.digest && row.at === saved.at &&
          titleOf(row) === saved.title && !!row.ungrouped === saved.ungrouped)) throw stale();
      const state = getState();
      const owner = state.tasks.find(task => task.createIntent === saved.digest);
      if (owner) return owner;
      if (state.recovery.some(item => item.task?.createIntent === saved.digest)) throw stale();
      return create({ title, projectId, tags: [TOOLS.get(saved.input.tool)] }, saved.digest);
    },
  };
  function transcriptSelection({ token }) {
    const saved = lookup(sessions, token);
    const owner = () => {
      if (lookup(sessions, token) !== saved || getState().recovery.some(item => item.task?.createIntent === saved.digest)) throw stale();
      return getState().tasks.find(task => task.createIntent === saved.digest);
    };
    return { row: saved.row, input: saved.input, owner, digest: saved.digest, tag: TOOLS.get(saved.input.tool) };
  }
  return { commands, transcriptSelection, clear() {
    lifetime.abort();
    lifetime = new AbortController();
    sessions.clear();
    folders.clear();
  } };
}
