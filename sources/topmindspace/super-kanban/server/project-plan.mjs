import { badRequest, conflict } from "./http.mjs";
import { t } from "./i18n.mjs";

// Shared with both clients. Match ordinary differences in spacing, case and
// punctuation without guessing whether two differently worded tasks overlap.
export function projectPlanTitleKey(title) {
  return typeof title === "string" ? title.normalize("NFKC").trim().toLowerCase()
    .replace(/\s+/g, " ").replace(/[。.!]+$/, "").trim() : "";
}

const record = (row, keys) => row && typeof row === "object" && !Array.isArray(row) &&
  Object.keys(row).every(key => keys.includes(key));

// A plan contains only the tasks the user chose. Neither the prompt nor any
// model output is needed on this endpoint. Use the normal manual-card writer
// and receipts, binding every receipt to the entire ordered batch.
export function applyProjectPlan(payload, { boardId, state, titleLimit, receipt, create, commit }) {
  const invalid = () => badRequest(t("请检查任务标题、步骤和日期。"));
  const { projectId, expectedUpdatedAt, expectedSavedAt, items } = payload;
  if (!record(payload, ["boardId", "projectId", "expectedUpdatedAt", "expectedSavedAt", "items"]) ||
      typeof projectId !== "string" || !projectId || typeof expectedUpdatedAt !== "string" ||
      typeof expectedSavedAt !== "string" || !expectedSavedAt || typeof payload.boardId !== "string" ||
      !Array.isArray(items) || !items.length || items.length > 5) throw invalid();
  const existing = state.projects.find(project => project.id === projectId);
  if (payload.boardId !== boardId || !existing || existing.archived || existing.updatedAt !== expectedUpdatedAt)
    throw conflict(t("项目已变化，请重新打开项目计划。"));
  const titles = new Set();
  const rows = items.map(item => {
    if (!record(item, ["requestId", "title", "plannedSteps", "dueDate"]) ||
        typeof item.title !== "string" || item.title !== item.title.trim() || item.title.length > titleLimit ||
        /[\u0000-\u001f\u007f]/.test(item.title)) throw invalid();
    const key = projectPlanTitleKey(item.title);
    if (!key || titles.has(key)) throw invalid();
    titles.add(key);
    return { requestId: item.requestId, projectId, title: item.title,
      ...(Object.hasOwn(item, "plannedSteps") && { plannedSteps: item.plannedSteps }),
      ...(Object.hasOwn(item, "dueDate") && { dueDate: item.dueDate }) };
  });
  const batch = [boardId, expectedUpdatedAt, expectedSavedAt, rows];
  const receipts = rows.map(row => receipt(row, batch));
  if (new Set(receipts.map(r => r.id)).size !== rows.length) throw invalid();
  const result = tasks => ({ tasks: tasks.map(({ id, createdAt }) => ({ id, createdAt })) });
  const saved = receipts.map(r => r.replay());
  if (saved.every(Boolean)) return result(saved);
  if (saved.some(Boolean) || expectedSavedAt !== state.savedAt)
    throw conflict(t("看板有更新，请刷新并核对任务后再保存。"));
  if (state.tasks.some(task => !task.archived && task.projectId === projectId &&
      titles.has(projectPlanTitleKey(task.title)))) throw conflict(t("项目中已有同名任务，请修改标题或取消勾选。"));
  // No awaits between the live revision/receipt checks and the one commit.
  return commit(() => result(rows.map((row, i) => create(row, receipts[i]))));
}
