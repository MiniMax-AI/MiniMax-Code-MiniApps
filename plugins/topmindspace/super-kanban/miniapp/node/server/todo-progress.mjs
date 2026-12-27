// Shared by the host and the bundled UI. A bounded rendering is not the
// denominator of a complete checklist; an unreadable item has no known status.
export function boundedTodoProgress(task) {
  const ctx = task?.sessionContext;
  // A saved manual percentage (including zero) wins over every automatic
  // estimate. A deliberately blank locked field cannot be reconstructed.
  if (task?.lockedFields?.includes("progress")) {
    return task.progress == null && task.status !== "done" ? { value: null } : null;
  }
  if (task?.origin === "manual" && !task.subtasks?.length && Number.isFinite(task.progress)) return null;
  const suggested = item => item?.source === "ai" && !item.doneByUser;
  const native = item => item?.source === "todo" && item.sessionId === ctx?.sessionId && !item.doneByUser;
  // Retained checkboxes can describe a previous request even after the new
  // turn ends. Keep them visible without borrowing their completion ratio.
  // A manual card imports the selected checklist deliberately.
  if (ctx?.previousChecklist && task.origin !== "manual" && task.status !== "done" && !task.archived &&
      (!task.primarySessionId || task.primarySessionId === ctx.sessionId) &&
      !task.lockedFields?.includes("subtasks") && task.subtasks?.length &&
      task.subtasks.every(item => native(item) || suggested(item))) {
    return { value: null, historical: true };
  }
  // Preserve the real checkboxes. A completed plan does not measure the
  // remaining validation work, and an arbitrary 99% would be just as misleading.
  if ((ctx?.verificationPending || ctx?.progressUnconfirmed) && task.status !== "done" && !task.archived &&
      (!task.primarySessionId || task.primarySessionId === ctx.sessionId) &&
      !(ctx.todoCoverage === "clipped" && ctx.todoDone < ctx.todoTotal) &&
      !task.subtasks?.some(item => !item?.done && !suggested(item))) return { value: null };
  // The reader only sets todoCoverage for snapshots newer than the owner
  // request. Such counts are already current while that turn is still open.
  if (!ctx?.sessionId || task.archived || task.lockedFields?.includes("subtasks") ||
      (task.status === "done" && task.completionBasis !== "session_todos") ||
      (task.primarySessionId && task.primarySessionId !== ctx.sessionId)) return null;
  if (ctx.todoCoverage === "partial") return { value: null };
  // A speculative next step is not another line of the native plan. Keep
  // it actionable without inventing a denominator on an otherwise empty card.
  if (ctx.todoCoverage !== "clipped") {
    if (!task.subtasks?.some(suggested) || !task.subtasks.every(item => native(item) || suggested(item))) return null;
    if (!task.subtasks.some(native)) return { value: null };
  }
  const done = ctx.todoDone, total = ctx.todoTotal;
  if (!Number.isSafeInteger(total) || total < 1 || !Number.isSafeInteger(done) || done < 0 || done > total) return { value: null };
  // A manually adjusted or mixed checklist cannot be silently equated to
  // the native snapshot. The user can still explicitly set the card progress.
  if (task.subtasks?.some(item => !native(item) && !suggested(item))) return { value: null };
  return { done, total, value: done === total ? 100 : Math.min(99, Math.round(100 * done / total)) };
}
