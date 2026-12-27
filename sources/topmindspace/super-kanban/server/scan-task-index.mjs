import { clipText } from "./http.mjs";
import { analysisLabelKey } from "./analysis-text.mjs";
import { implicitNativePrimary } from "./native-session-ownership.mjs";

// Scan phases yield to commands, which replace the task array transactionally.
// Build the index on demand and add new scan-created tasks in board order.
export function createScanTaskIndex(readTasks) {
  let tasks, ids, bindings, reviewers, primaries;

  function remember(task) {
    if (!ids.has(task.id)) {
      ids.set(task.id, task);
      const sid = implicitNativePrimary(task);
      if (sid) {
        if (!primaries.has(sid)) primaries.set(sid, []);
        primaries.get(sid).push(task);
      }
    }
    function bind(id) {
      if (!id) return;
      const previous = bindings.get(id);
      if (!previous || (previous.archived && !task.archived)) bindings.set(id, task);
    }
    bind(task.primarySessionId);
    if (!task.archived && task.primarySessionId && !reviewers.get(task.primarySessionId)?.primarySessionId) {
      reviewers.set(task.primarySessionId, task);
    }
    for (const { id } of task.sessions || []) {
      bind(id);
      if (id && !task.archived && !task.primarySessionId && !reviewers.has(id)) reviewers.set(id, task);
    }
  }

  function refresh() {
    const current = readTasks();
    if (current === tasks) return;
    tasks = current;
    ids = new Map();
    bindings = new Map();
    reviewers = new Map();
    primaries = new Map();
    for (const task of tasks) remember(task);
  }

  return {
    byId(id) { refresh(); return ids.get(id) || null; },
    bySession(id) { refresh(); return bindings.get(id) || null; },
    implicitPrimaries(id) { refresh(); return primaries.get(id) || []; },
    reviewOwner(id) { refresh(); return reviewers.get(id) || null; },
    add(task) { refresh(); remember(task); },
    invalidate() { tasks = null; },
  };
}

// Use the same displayed subject for admission and later ownership. Preserve
// punctuation inside identifiers, numbers, accents and other scope markers.
export function splitSubjectKey(row) {
  const visible = clipText(String(row?.title || "").trim(), 40);
  return analysisLabelKey(visible);
}

// Resolve an already split session by subject, never by response order. A
// null slot is genuinely new; a null plan is ambiguous. Retired siblings
// remain in the candidate set so a renamed subject cannot capture their IDs.
export function matchSplitSubjects(analyses, known, allowExpansion) {
  const owners = new Map();
  for (const task of known) {
    const key = splitSubjectKey(task);
    owners.set(key, owners.has(key) ? null : task);
  }
  const seen = new Set(), plan = [];
  for (const row of analyses) {
    const key = splitSubjectKey(row);
    if (!key || seen.has(key) || owners.get(key) === null) return null;
    seen.add(key);
    plan.push(owners.get(key) || null);
  }
  // Without all earlier subjects, there is no way to tell a new one from
  // a renamed one. Do not silently replace it or create a duplicate.
  if (plan.includes(null) && (!allowExpansion || known.some(task => !seen.has(splitSubjectKey(task))))) return null;
  return plan;
}
