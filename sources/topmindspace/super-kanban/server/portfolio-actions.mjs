import { badRequest, conflict } from "./http.mjs";
import { t } from "./i18n.mjs";

// A review action is an ordinary, editable child task. Its single parent
// and a portable tag survive backups, host migrations and relation remaps.
// Removing the tag or reparenting is an explicit edit to that association.
export function portfolioActionKind(task) {
  return task.tags?.includes("review:ai") ? "ai" : task.tags?.includes("review:local") ? "local" : null;
}

// Include the source identity and revision in the existing create receipt.
// A retry with the same UUID cannot silently change the chosen parent.
export function portfolioActionDraft(payload) {
  if (!Object.hasOwn(payload, "reviewAction")) return {};
  const a = payload.reviewAction;
  const revision = stamp => stamp === null || (typeof stamp === "string" && stamp.length > 0 && stamp.length <= 64);
  if (!a || !["local", "ai"].includes(a.kind) || typeof a.sourceId !== "string" || !a.sourceId ||
      a.sourceId.length > 200 || !revision(a.createdAt) || !revision(a.updatedAt) ||
      !payload.requestId || !payload.projectId || payload.sessionId || payload.workspaceId ||
      payload.captureKey || (payload.status && payload.status !== "backlog")) {
    throw badRequest(t("复盘行动来源无效，请重新打开复盘。"));
  }
  return { reviewAction: { sourceId: a.sourceId, createdAt: a.createdAt, updatedAt: a.updatedAt, kind: a.kind } };
}

// Called inside task.create's transaction, before appending the new task.
// Never edit the reviewed source or let an old preview switch its project.
export function linkPortfolioAction(state, task, action) {
  const source = state.tasks.find(row => row.id === action.sourceId);
  if (!source || source.archived || source.projectId !== task.projectId ||
      !state.projects.some(p => p.id === task.projectId && !p.archived) ||
      (source.createdAt ?? null) !== action.createdAt || (source.updatedAt ?? null) !== action.updatedAt ||
      portfolioActionKind(source) || !task.createIntent || task.status !== "backlog") {
    throw conflict(t("来源任务或项目已变化，请刷新后重新复盘。"));
  }
  if (state.tasks.some(row => !row.archived && portfolioActionKind(row) &&
      row.relations?.some(edge => edge.type === "parent" && edge.taskId === source.id))) {
    throw conflict(t("这项任务已有复盘行动，请刷新后查看。"));
  }
  task.tags = ["review:" + action.kind];
  task.lockedFields = [...new Set([...(task.lockedFields || []), "tags"])];
  task.relations = [{ type: "parent", taskId: source.id }];
}
