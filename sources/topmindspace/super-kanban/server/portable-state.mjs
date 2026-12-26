// Cross-host transfer is a narrower contract than same-host recovery. Build
// new records, never copy a task and try to subtract today's host fields.
import { createHash } from "node:crypto";
import { currentAcceptanceReceipt } from "./acceptance.mjs";
import { standaloneExport } from "./backup-file.mjs";
import { deliveryBinding } from "./delivery-files.mjs";
import { validDeliverySeries } from "./delivery-versions.mjs";
import { badRequest, clipText } from "./http.mjs";
import { t } from "./i18n.mjs";
import { MANUAL_SUBTASK_LIMIT, STORE_VERSION } from "./store.mjs";
import { validateRelationGraph } from "./task-relations.mjs";

const incompatible = () => badRequest(t("迁移内容不兼容，请检查任务、项目和交付版本后重试。"));
const copy = (row, fields) => Object.fromEntries(fields.filter(key => Object.hasOwn(row, key) &&
  row[key] !== undefined).map(key => [key, structuredClone(row[key])]));
const locks = new Set(["title", "goal", "status", "progress", "priority", "tags", "issues", "nextSteps",
  "milestones", "subtasks", "goalObject"]);

// DSH automatic IDs are shorter than the portable manual ID space. Preserve
// compatible IDs, otherwise give every reference the same deterministic ID.
export function taskId(id) {
  if (typeof id !== "string" || !id) throw incompatible();
  if (/^t_(?:[0-9a-f]{16}|[0-9a-f-]{36})$/.test(id)) return id;
  return "t_" + createHash("sha256").update("portable-task/v1:" + id).digest("hex").slice(0, 16);
}

function projectRecord(project) {
  const result = copy(project, ["id", "name", "notes", "dueDate", "updatedAt", "archived"]);
  result.workspaceId = null;
  if (project.memories) result.memories = project.memories.map(memory => {
    const item = copy(memory, ["id", "kind", "text", "createdAt", "updatedAt", "expiresOn", "disabledAt"]);
    if (memory.source) item.source = { taskId: taskId(memory.source.taskId),
      ...copy(memory.source, ["createdAt", "updatedAt"]) };
    return item;
  });
  return result;
}

// Never resolve a reference. Keep ordinary relative labels, remove directories
// from host locations and paths outside the project, and discard URL details.
const relative = name => !/^(?:[\\/~]|[a-z][\w+.-]*:)|(?:^|[\\/])\.\.(?:[\\/]|$)|[?#\x00-\x1f\x7f]/i.test(name);
function fileLabel(name) {
  if (/^[a-z][\w+.-]+:/i.test(name.trim())) return "attachment";
  const leaf = name.split(/[?#]/, 1)[0].split(/[\\/]/).pop().trim().replace(/^[a-z]:/i, "");
  return leaf && leaf !== "." && relative(leaf) ? leaf : "attachment";
}

function transferFiles(task, result, bindings, summary) {
  const series = task.deliverySeries ?? [];
  if (!validDeliverySeries(series)) throw incompatible();
  const refs = task.reportedFiles ?? [];
  const names = new Set();
  const labels = new Map();
  const reported = name => JSON.stringify(["reported", name]);
  function reserve(key, label) {
    if (labels.has(key)) return labels.get(key);
    let name = label;
    for (let i = 2; names.has(name); i++) name = clipText("copy-" + i + "/" + label, 512);
    names.add(name);
    labels.set(key, name);
    return name;
  }
  // Reserve all relative labels before considering basenames. This prevents
  // a host artifact from taking over a retired or live reported file's row.
  for (const name of refs) if (relative(name)) reserve(reported(name), name);
  for (const { key, name } of series) {
    if (key === reported(name) && relative(name)) reserve(key, name);
  }
  const reportedFiles = refs.map(name => reserve(reported(name), fileLabel(name)));
  if (series.length) result.deliverySeries = series.map(group => {
    const name = reserve(group.key, fileLabel(group.name));
    const key = reported(name);
    // Keep retired references retired. A converted host version gets a plain
    // label only. Above the reference cap its complete history remains visible.
    if (group.key !== reported(group.name) && reportedFiles.length < 24) reportedFiles.push(name);
    const versions = group.versions.map(version => {
      const row = { ...copy(version, ["id", "at", "note", "decision", "reviewedAt", "reviewNote"]), observed: "" };
      const oldBinding = deliveryBinding(group.key, version);
      const newBinding = deliveryBinding(key, row);
      if (bindings.has(oldBinding)) throw incompatible();
      bindings.set(oldBinding, newBinding);
      if (oldBinding !== newBinding) summary.converted++;
      return row;
    });
    return { key, name, versions };
  });
  if (reportedFiles.length) result.reportedFiles = reportedFiles;
}

function taskRecord(task, bindings, summary) {
  const result = copy(task, ["title", "notes", "acceptanceCriteria", "status", "priority", "progress", "projectId",
    "tags", "dueDate", "followUpDate", "pinned", "archived", "lastActivityAt", "createdAt", "updatedAt", "nextSteps",
    "resolvedIssues", "needsAcceptanceReview"]);
  result.id = taskId(task.id);
  result.origin = result.creationSource = "manual";
  result.sessions = [];
  if (task.workspaceId || task.primarySessionId || task.sessions?.length || task.captureKey || task.externalRefs?.length ||
      task.localFiles?.length || task.artifacts?.length || task.deliverySeries?.some(s => s.key !== JSON.stringify(["reported", s.name]))) {
    summary.detached++;
  }
  if (task.goal) result.goal = { ...copy(task.goal, ["text", "status"]), source: "task" };
  result.relations = (task.relations || []).map(link => ({ type: link.type, taskId: taskId(link.taskId) }));
  result.lockedFields = (task.lockedFields || []).filter(key => locks.has(key));
  // Native checklist item IDs and evidence sequences may carry session data.
  result.subtasks = (task.subtasks || []).map((item, i) => ({
    id: "s_" + result.id + "_" + i, text: item.text, done: item.done === true, source: "manual",
  }));
  result.issues = (task.issues || []).map((item, i) => ({
    id: "i_" + result.id + "_" + i, ...copy(item, ["text", "severity"]), source: "manual",
  }));
  result.milestones = (task.milestones || []).map((item, i) => ({
    id: "m_" + result.id + "_" + i, ...copy(item, ["text", "done"]),
  }));
  // Never copy generated history notes (they can contain paths or session
  // titles), or let dropping an intervening AI event revive a stale approval.
  const receipt = currentAcceptanceReceipt(task);
  if (task.completionBasis === "user") result.completionBasis = "user";
  if (receipt?.at) result.acceptedAt = receipt.at;
  result.history = (task.history || []).filter(entry => entry.by === "user" &&
    ["create", "edit", "archive", "merge", "status", "progress"].includes(entry.kind)).map(entry => ({
    ...copy(entry, ["at", "by", "kind", "from", "to"]),
    ...(receipt?.at && receipt.at === entry.at && entry.kind === "status" && entry.to === "done" && { action: "accept" }),
  }));
  transferFiles(task, result, bindings, summary);
  return result;
}

export function portableState(state) {
  if (!Array.isArray(state?.tasks)) throw incompatible();
  if (state.tasks.some(task => task?.subtasks?.length > MANUAL_SUBTASK_LIMIT)) {
    throw badRequest(t("迁移后的单项任务最多保留 {0} 个清单项，请先整理后重试。", [MANUAL_SUBTASK_LIMIT]));
  }
  const bindings = new Map(), summary = { detached: 0, converted: 0 };
  try {
    if (state.version !== STORE_VERSION) throw incompatible();
    const tasks = state.tasks.map(task => taskRecord(task, bindings, summary));
    const projects = state.projects.map(projectRecord);
    const ids = new Set(projects.map(project => project.id));
    const ideas = state.ideas.map(row => copy(row, ["id", "text", "pinned", "done", "createdAt", "updatedAt"]));
    if (ids.size !== projects.length || tasks.some(task => task.projectId != null && !ids.has(task.projectId)) ||
        !validateRelationGraph(tasks).ok || bindings.size !== new Set(bindings.values()).size) throw incompatible();
    const backup = standaloneExport({ version: STORE_VERSION, tasks, projects, ideas, deletedLog: [], recovery: [] });
    return { backup, bindings, summary };
  } catch {
    throw incompatible();
  }
}
