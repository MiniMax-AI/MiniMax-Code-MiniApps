import fs from "node:fs";
import path from "node:path";

const MAX_BYTES = 2 * 1024 * 1024;
const TEXT_FIELDS = ["title", "reason", "acceptanceCriteria", "notes"];
const RECORD_FIELDS = ["keyFacts", "issues", "subtasks", "milestones"];

/**
 * Optional, instance-private translations of legacy card descriptions. This is
 * a display projection, never a migration or an edit of the authoritative task.
 * Only exact string matches are replaced. Evidence, source-session titles,
 * paths, IDs, status, locks, provenance and review metadata remain untouched.
 */
export function projectTaskText(task, messages) {
  const translate = (value) => typeof value === "string" && Object.hasOwn(messages, value)
    ? messages[value] : value;
  const result = { ...task };
  for (const field of TEXT_FIELDS) if (typeof task[field] === "string") result[field] = translate(task[field]);
  if (task.goal && typeof task.goal === "object") result.goal = { ...task.goal, text: translate(task.goal.text) };
  if (task.ai && typeof task.ai === "object") result.ai = { ...task.ai, reason: translate(task.ai.reason) };
  // Tags are editable filter keys. A localized value must never be saved over the original.
  if (Array.isArray(task.tags)) result.tags = [...task.tags];
  if (Array.isArray(task.nextSteps)) result.nextSteps = task.nextSteps.map(translate);
  for (const field of RECORD_FIELDS) if (Array.isArray(task[field])) {
    result[field] = task[field].map((item) => item && typeof item === "object" ? { ...item, text: translate(item.text) } : translate(item));
  }
  if (Array.isArray(task.history)) {
    result.history = task.history.map((item) => item && typeof item === "object" ? { ...item, note: translate(item.note) } : item);
  }
  return result;
}

/** Read only this plugin's bounded local catalog; invalid replacements fail closed. */
export function createTextProjection(dshHome, logger, { enabled } = {}) {
  const file = path.join(dshHome, "storages", "super-kanban", "translations.en.json");
  let signature = null;
  let failedSignature = null;
  let messages = Object.create(null);
  let hasMessages = false;
  const isEnabled = () => (typeof enabled === "function" ? Boolean(enabled()) : true);

  function refresh() {
    if (!isEnabled()) return false;
    let key = null;
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) {
        key = `invalid:${stat.mtimeMs}:${stat.size}:${stat.ino}:${stat.isSymbolicLink()}`;
        throw new Error("invalid translation catalog file");
      }
      key = `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
      if (key === signature) return true;
      if (key === failedSignature) return true;
      const value = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length > 20000) throw new Error("invalid translation catalog");
      const next = Object.create(null);
      for (const [source, target] of Object.entries(value)) {
        if (typeof target !== "string" || source.length > 10000 || !target.trim() || target.length > 10000) throw new Error("invalid translation entry");
        next[source] = target;
      }
      messages = next;
      hasMessages = Object.keys(next).length > 0;
      signature = key;
      failedSignature = null;
    } catch (error) {
      messages = Object.create(null);
      hasMessages = false;
      signature = null;
      if (error.code === "ENOENT") {
        failedSignature = null;
      } else if (!key || key !== failedSignature) {
        failedSignature = key;
        logger?.warn?.("[super-kanban] ignored invalid local text translations");
      }
    }
    return true;
  }

  function view(active, currentSignature, currentMessages, currentHasMessages) {
    return {
      revision: () => (active ? currentSignature : null),
      text: (value) => (active && currentHasMessages && typeof value === "string" && Object.hasOwn(currentMessages, value) ? currentMessages[value] : value),
      tasks: (tasks) => (active && currentHasMessages ? tasks.map((task) => projectTaskText(task, currentMessages)) : tasks),
      task: (task) => (active && currentHasMessages ? projectTaskText(task, currentMessages) : task),
    };
  }

  return {
    snapshot() {
      const active = refresh();
      return view(active, signature, messages, hasMessages);
    },
    revision() { const active = refresh(); return active ? signature : null; },
    text(value) { const active = refresh(); return active && hasMessages && typeof value === "string" && Object.hasOwn(messages, value) ? messages[value] : value; },
    tasks(tasks) { const active = refresh(); return active && hasMessages ? tasks.map((task) => projectTaskText(task, messages)) : tasks; },
    task(task) { const active = refresh(); return active && hasMessages ? projectTaskText(task, messages) : task; },
  };
}
