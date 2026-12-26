// Keep single-chat cards and their exports in the original shape. Only
// additional links need an array. The first entry is the original owner.
export const CAPTURE_LINK_LIMIT = 12;
export function captureLinks(task) {
  return task?.captureKey ? [{ key: task.captureKey, stamp: task.captureStamp },
    ...(Array.isArray(task.captureLinks) ? task.captureLinks : [])] : [];
}

// This function also ships in both browser bundles. It must be pure and
// self-contained so the review screen and atomic write use the same rules.
export function sessionStepChoices(lines, existing = []) {
  const key = text => text.trim().normalize("NFC").replace(/\s+/g, " ").replace(/[。.!！]$/, "");
  const known = new Set(existing.map(item => key(item.text || "")));
  const seen = new Set();
  const choices = [];
  for (const value of lines) {
    const text = typeof value === "string" ? value.trim() : "";
    const id = key(text);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const reason = known.has(id) ? "existing" :
      text.length > 60 || /[\u0000-\u001f\u007f]/.test(text) ? "invalid" : "";
    choices.push({ text, reason });
  }
  return choices;
}

// Manual completion never creates a formal acceptance receipt. A card with
// review evidence, a linked tool or a dependency keeps its regular workflow.
export function isSimpleTodo(task, reopen = false) {
  return !!(task?.createdAt && task.updatedAt && task.origin === "manual" &&
    (!task.creationSource || task.creationSource === "manual") &&
    (reopen ? task.status === "done" && task.completionBasis === "user" :
      ["backlog", "in_progress"].includes(task.status)) &&
    !task.archived && !task.acceptedAt && !task.history?.some(row => row.action === "accept") &&
    !task.acceptanceCriteria && !task.needsAcceptanceReview && !task.review &&
    !task.attention && !task.writeOverlap && !task.runningSessions && !task.primarySessionId &&
    !task.sessionContext && !task.captureKey && !task.ai && !task.lockedFields?.includes("status") &&
    !["issues", "localFiles", "externalRefs", "pendingSessions", "sessions", "relations", "subtasks",
      "milestones", "artifacts", "reportedFiles", "deliveryVersions", "evidence"].some(field => task[field]?.length));
}
