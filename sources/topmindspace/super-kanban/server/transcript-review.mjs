// A title preview authorizes a single *interactive* extraction. No background
// job can call this path. Keep selection/revision receipts, never conversations.
import { randomUUID } from "node:crypto";
import { badRequest, conflict } from "./http.mjs";
import { t, currentLanguage } from "./i18n.mjs";
import { createSessionInsights } from "./session-insights.mjs";
import { TEXT_LIMITS } from "./store.mjs";

const invalid = () => badRequest(t("请核对提取的任务内容。"));
const stale = () => conflict(t("会话或任务已变化，请返回列表重新核对。"));
const known = (obj, keys) => obj && typeof obj === "object" && !Array.isArray(obj) &&
  Object.keys(obj).every(key => keys.includes(key));
const revision = task => task ? JSON.stringify([task.id, task.createdAt, task.updatedAt]) : "";
function readError(error, history) {
  if (history && ["incomplete", "oversize", "unsupported"].includes(error?.message)) {
    return badRequest(t("无法核对全部轮次，可能有中断、分支或超长记录。可只看最近一轮或粘贴选段。"));
  }
  switch (error?.message) {
    case "changed": case "missing": return stale();
    case "locked": return conflict(t("工具正在写入索引，请稍后刷新"));
    case "incomplete": return badRequest(t("最近一轮没有可确认的完整回复。可等待结束，或粘贴回复。"));
    case "oversize": return badRequest(t("会话过长，请粘贴需要的回复。"));
    case "timeout": return badRequest(t("读取超时，请稍后重试。"));
    case "permission": return badRequest(t("没有读取此会话的权限。可粘贴回复。"));
    default: return badRequest(t("无法核实此版本的会话正文。可粘贴回复或只用标题。"));
  }
}
function bounded(value, limit) {
  if (typeof value !== "string" || value.length > limit || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(value)) throw invalid();
  return value.trim();
}

// Only owner-approved card fields go to the normal task editor. No raw
// evidence, native session bindings, completion state or paths to open.
function changes(fields, task, insight) {
  const common = ["summary", "status", "progress", "steps", "files"];
  if (task && insight?.timeline) common.push("retire");
  if (!known(fields, task ? common : [...common, "title", "goal", "criteria"])) throw invalid();
  const { status, progress, steps, files } = fields;
  if (!["blocked", "in_progress", "backlog"].includes(status) ||
      (progress !== null && (!Number.isInteger(progress) || progress < 0 || (progress > 99 && !(progress === 100 && task?.progress === 100)))) ||
      !Array.isArray(steps) || steps.length > TEXT_LIMITS.nextSteps || !Array.isArray(files) || files.length > 8) throw invalid();
  const { stepKey, reviewAdditions, insightArtifact, INSIGHT_SECRET, INSIGHT_UNSAFE } = createSessionInsights(t);
  for (const ref of files) {
    if (typeof ref !== "string" || !ref || insightArtifact(ref)?.ref !== ref ||
        [...INSIGHT_SECRET, ...INSIGHT_UNSAFE].some(rule => rule.test(ref)) ||
        (insight && !insight.artifacts.some(item => item.ref === ref))) throw invalid();
  }
  const summary = bounded(fields.summary, 600);
  const retire = fields.retire === undefined ? [] : fields.retire;
  if (!Array.isArray(retire) || retire.length > TEXT_LIMITS.nextSteps || retire.some(item =>
    typeof item !== "string" || !task?.nextSteps?.includes(item) ||
    !insight?.resolvedSteps?.some(text => stepKey(text) === stepKey(item)))) throw invalid();
  const extra = reviewAdditions(task, summary, steps.map(step => bounded(step, TEXT_LIMITS.nextStepText)), retire);
  const notes = [task?.notes, ...extra.additions].filter(Boolean).join("\n\n");
  const nextSteps = [...extra.existing, ...extra.steps];
  const reportedFiles = [...new Set([...(task?.reportedFiles || []), ...files])];
  if (notes.length > TEXT_LIMITS.notes || reportedFiles.length > 24 || nextSteps.length > TEXT_LIMITS.nextSteps) {
    throw badRequest(t("已有内容加上建议后超过上限，请精简备注、下一步或文件引用。"));
  }
  const patch = { notes, status, progress, nextSteps, ...(files.length && { reportedFiles }) };
  if (!task) {
    patch.title = bounded(fields.title, TEXT_LIMITS.title);
    if (!patch.title) throw invalid();
    patch.goal = bounded(fields.goal, TEXT_LIMITS.goal);
    patch.acceptanceCriteria = bounded(fields.criteria, TEXT_LIMITS.acceptanceCriteria);
  }
  return patch;
}

export function createTranscriptReview({ standalone, select, read, dshHome, getState, commit }) {
  const tickets = new Map();
  let lifetime = new AbortController(), active = 0;
  const resolve = key => {
    if (key.detached) return { selected: { detached: true, owner: () => undefined } };
    const selected = select(key);
    const task = selected.owner();
    if (task?.archived || task?.status === "done") throw conflict(t("已归档或完成的任务不能直接更新。"));
    return { selected, task };
  };
  // An unowned row may be appended only to the exact active card the user
  // chose. Resolve against the current state on every check, including the
  // transaction's clone. Never redirect an existing source or trust a scope
  // from the browser. Pasted logs never establish an external association.
  function appendTo(selected, target) {
    if (!known(target, ["id", "createdAt", "updatedAt", "projectId"]) ||
        !["id", "createdAt", "updatedAt"].every(key => typeof target[key] === "string" && target[key]) ||
        typeof target.projectId !== "string") throw invalid();
    const connecting = !standalone && !selected.detached;
    const owner = () => {
      if (selected.owner()) throw stale();
      const state = getState(), task = state.tasks.find(item => item.id === target.id);
      const { projectId } = target;
      if (!task || task.createdAt !== target.createdAt || task.updatedAt !== target.updatedAt ||
          task.archived || task.status === "done" || (task.projectId || "") !== projectId ||
          (projectId && !state.projects.some(item => item.id === projectId && !item.archived))) throw stale();
      if (connecting) {
        const scope = selected.input.scope;
        if (!selected.link || !(projectId && scope === "project:" + projectId ||
            task.workspaceId && scope === "ws:" + task.workspaceId)) throw stale();
      } else if (!projectId && task.workspaceId) throw stale();
      return task;
    };
    return { selected: { ...selected, owner, ...(connecting && { linkTarget: selected.link }) }, task: owner() };
  }
  async function inspect(selected, { manual, history = false }, signal) {
    if (selected.detached) return { revision: "pasted" };
    if (active >= 2) throw conflict(t("正在读取本地会话，请稍后重试"));
    const scoped = AbortSignal.any([lifetime.signal, signal, selected.signal].filter(Boolean));
    active++;
    try {
      const { row, input } = selected;
      const result = await read({ turnRequest: { row, input, metadataOnly: manual, ...(history && { history }),
        ...(row.tool === "dsh" && { dshHome: dshHome() }), language: currentLanguage() } }, { signal: scoped });
      scoped.throwIfAborted();
      if (!result?.revision || (!manual && !result.insight)) throw new Error("unsupported");
      return result;
    } catch (error) {
      if (scoped.aborted) throw stale();
      throw readError(error, history);
    } finally { active--; }
  }
  const commands = {
    async "transcript.preview"(payload, signal) {
      if (payload?.detached === true) {
        if (!known(payload, ["manual", "detached"]) || payload.manual !== true) throw invalid();
      } else if (!known(payload, standalone ? ["token", "manual", "history"] : ["token", "manual", "nativeId", "history"]) ||
          (payload.history !== undefined && (typeof payload.history !== "boolean" || payload.manual)) ||
          typeof payload.token !== "string" || typeof payload.manual !== "boolean" ||
          (!standalone && typeof payload.nativeId !== "string")) throw invalid();
      const { selected, task } = resolve(payload);
      const target = revision(task);
      const result = await inspect(selected, payload, signal);
      if (signal.aborted || selected.signal?.aborted || target !== revision(selected.owner())) throw stale();
      const now = Date.now(), ticket = randomUUID();
      for (const [id, value] of tickets) {
        if (value.until > now && tickets.size < 64) break;
        tickets.delete(id);
      }
      tickets.set(ticket, { key: payload, revoked: selected.signal, until: now + 300000, target, version: result.revision });
      return { ticket, ...(result.insight && { insight: result.insight }),
        ...(task && { owner: { id: task.id, createdAt: task.createdAt, updatedAt: task.updatedAt, title: task.title,
          status: task.status, progress: task.progress ?? null, nextSteps: task.nextSteps || [], reportedFiles: task.reportedFiles || [] } }) };
    },
    async "transcript.apply"(payload, signal) {
      if (!known(payload, ["ticket", "fields", "projectId", "appendTo"]) ||
          (payload.projectId !== undefined && typeof payload.projectId !== "string")) throw invalid();
      const saved = tickets.get(payload.ticket);
      const verify = () => {
        if (!saved || saved.revoked?.aborted || signal.aborted || saved.until <= Date.now() || tickets.get(payload.ticket) !== saved) throw stale();
        const current = resolve(saved.key);
        if (saved.target !== revision(current.task)) throw stale();
        if (payload.appendTo !== undefined) {
          if (current.task || payload.projectId !== undefined) throw invalid();
          return appendTo(current.selected, payload.appendTo);
        }
        return current;
      };
      const { selected } = verify();
      const fresh = await inspect(selected, saved.key, signal);
      if (fresh.revision !== saved.version) throw stale();
      const current = verify();
      if (payload.projectId !== undefined && (current.task || (!standalone && !saved.key.detached))) throw invalid();
      const patch = changes(payload.fields, current.task, fresh.insight);
      const task = commit(current.selected, current.task, patch, payload.projectId);
      tickets.delete(payload.ticket);
      return { id: task.id, createdAt: task.createdAt, title: task.title };
    },
  };
  return { commands, clear() {
    lifetime.abort();
    lifetime = new AbortController();
    tickets.clear();
  } };
}
