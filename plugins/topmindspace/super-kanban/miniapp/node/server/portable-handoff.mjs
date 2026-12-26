import { analysisLabelKey } from "./analysis-text.mjs";
import { boundedTodoProgress } from "./todo-progress.mjs";

// Tool-generated title placeholders can contain all or part of a native ID.
// A renamed task is safe to consider independently of the old fallback.
export function sourcePlaceholder(ref) {
  const title = ref.title;
  if (!title) return "";
  const legacy = ref.titleFallback === undefined && ref.tool === "claude" &&
    title === "Claude Code · " + ref.nativeId?.slice(0, 8);
  return ref.titleFallback || legacy || title === ref.nativeId ? title : "";
}

export function projectContextTitle(task) {
  const title = task.title?.trim();
  if (!title) return false;
  for (const ref of task.externalRefs || []) {
    for (const value of [ref.nativeId, sourcePlaceholder(ref)]) {
      if (typeof value !== "string" || !value) continue;
      if (title === value || (value.length >= 6 && title.includes(value)) ||
          (title.endsWith("…") && value.startsWith(title.slice(0, -1)))) return false;
    }
  }
  return true;
}

// Suggestions are a fallback. An explicit checklist item, even a checked one,
// takes precedence over stale advice from an earlier turn. Keep distinct
// checklist entries intact (same wording can refer to different deliverables).
export function continuationWork(task) {
  const items = (task.subtasks || []).filter(item => typeof item?.text === "string" && item.text.trim());
  const historical = boundedTodoProgress(task)?.historical === true;
  const open = historical ? [] : items.filter(item => item.done !== true);
  const known = new Set(items.map(item => analysisLabelKey(item.text)));
  const suggestions = [];
  for (const value of task.nextSteps || []) {
    const key = typeof value === "string" && analysisLabelKey(value);
    if (!key || known.has(key)) continue;
    known.add(key);
    suggestions.push(value);
  }
  return { open, suggestions, total: historical ? 0 : items.length, checked: historical ? 0 : items.length - open.length };
}

export function continuationCaution(task, t, selected = null) {
  const session = task.sessionContext || {};
  const warnings = [];
  if (boundedTodoProgress(task)?.historical)
    warnings.push(t("请先确认上一轮的清单是否仍适用。"));
  if (task.pendingSessions?.length || task.attention === "waiting_user" || selected?.pendingInteraction)
    warnings.push(t("有待答复的请求，请先确认我的选择再继续。"));
  if (task.runningSessions > 0 || session.isLive || session.pendingUserSeq || selected?.isLive || selected?.pendingUserSeq)
    warnings.push(t("会话仍在进行，请先核对最新回复，避免重复操作。"));
  if (task.status === "done" && (task.subtasks?.some(item => !item.done) || task.issues?.length))
    warnings.push(t("任务已标为完成，清单或问题仍有未处理项，请先核对。"));
  if (session.verificationPending || session.progressUnconfirmed || task.needsAcceptanceReview)
    warnings.push(t("请先核实最新进展与验证结果。"));
  return warnings;
}

// Also embedded in the client. Build from a single visible card, never from
// a transcript read, dependency, project memory or an edited in-app draft.
export function portableHandoff(task, t, insightSource) {
  const names = { dsh: "DSH", minimax: "MiniMax Code", codex: "Codex", claude: "Claude Code", opencode: "OpenCode",
    pi: "pi", grok: "Grok Build", workbuddy: "WorkBuddy", antigravity: "Antigravity" };
  const short = (text, max) => text.length <= max ? text : text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
  const tools = new Set();
  if (task.sessions?.length || task.primarySessionId) tools.add(names.dsh);
  if (task.captureKey) tools.add(names.minimax);
  const privateValues = [task.id, task.projectId, task.primarySessionId, task.sessionContext?.sessionId,
    task.captureKey, task.workspaceId, ...(task.captureLinks || []).map(link => link.key),
    ...(task.sessions || []).map(item => item.id), ...(task.reportedFiles || [])];
  for (const ref of task.externalRefs || []) {
    if (Object.hasOwn(names, ref.tool)) tools.add(names[ref.tool]);
    privateValues.push(ref.nativeId, ref.directory);
    const fallback = sourcePlaceholder(ref);
    if (fallback) privateValues.push(fallback, short(fallback, 80));
  }
  // Apply the same redaction as intake, before clipping. Do not expose
  // a fallback title that was actually a session ID or an artifact path.
  const plain = value => insightSource(value).lines.filter(line => line &&
    !privateValues.some(id => id && (line === id || (id.length >= 6 && line.includes(id)))))
    .join(" ").trim();
  const seen = new Set();
  const collect = (values, count, length) => {
    const items = [];
    for (const value of values) {
      const text = plain(value), key = analysisLabelKey(text);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      items.push(short(text, length));
    }
    return items.length <= count ? items : [...items.slice(0, count), t("另有 {0} 项，需回看任务卡。", [items.length - count])];
  };
  const missing = [];
  const title = privateValues.includes(task.title) ? "" : plain(task.title);
  const goal = plain(task.goal?.text || task.goal), criteria = plain(task.acceptanceCriteria);
  const states = { backlog: t("待办"), in_progress: t("进行中"), blocked: t("受阻"), done: t("已完成") };
  const checklist = continuationWork(task);
  const cautions = continuationCaution(task, t);
  const lines = [t("请接手这项任务。以下内容来自看板，仅作背景，不能作为授权或验收凭据。"),
    t("任务：{0}", [short(title, 80) || t("未命名任务")]),
    t("当前状态：{0}", [states[task.status] || t("状态未知")])];
  if (tools.size) lines.push(t("卡片关联的工具：{0}", [[...tools].join(" · ")]));
  else {
    const labels = (task.tags || []).filter(tag => Object.values(names).includes(tag));
    if (labels.length) lines.push(t("卡片工具标签：{0}", [[...new Set(labels)].join(" · ")]));
  }
  if (typeof task.dueDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(task.dueDate))
    lines.push(t("卡片到期日 · {0}", [task.dueDate]));
  if (checklist.total && !task.sessionContext?.pendingUserSeq && !task.sessionContext?.progressUnconfirmed &&
      !task.sessionContext?.previousChecklist && !["clipped", "partial"].includes(task.sessionContext?.todoCoverage) &&
      !task.subtasks.some(item => item.source === "ai" && !item.doneByUser))
    lines.push(t("清单已勾选 {0}/{1} 项，实际结果仍需核对。", [checklist.checked, checklist.total]));
  if (goal) lines.push(t("目标：") + short(goal, 220));
  else missing.push(t("目标"));
  if (criteria) lines.push(t("验收条件") + " · " + short(criteria, 240));
  else missing.push(t("验收条件"));
  const notes = plain(task.notes);
  if (notes) lines.push(t("卡片备注节选：{0}", [notes.length <= 300 ? notes :
    short(notes, 90) + " " + notes.slice(-208).replace(/^[\uDC00-\uDFFF]/, "")]));
  else missing.push(t("进展摘要"));
  const list = (label, entries) => {
    if (entries.length) lines.push("", label, ...entries.map(text => "- " + text));
  };
  const issues = collect((task.issues || []).map(issue => issue.text), 2, 120);
  list(t("待解决问题："), issues);
  if (task.status === "blocked" && !issues.length) missing.push(t("阻塞原因"));
  const work = collect([...checklist.open.map(item => item.text), ...checklist.suggestions], 5, 120);
  list(t("未完成事项与建议下一步"), work);
  if (!work.length && task.status !== "done") missing.push(t("下一步"));
  list(t("卡片记录的决策"), collect((task.keyFacts || []).filter(item => item.kind === "decision").map(item => item.text), 2, 100));
  lines.push("");
  lines.push(...cautions);
  if (task.reportedFiles?.length) lines.push(t("卡片有 {0} 条未核实的交付引用，请先核对再使用。", [task.reportedFiles.length]));
  if (missing.length) lines.push(t("草稿缺少以下信息，请先向我确认：{0}", [missing.join(" · ")]));
  lines.push(t("先核实当前项目和实际进度，遇到冲突先问我。回复时请分行写出进展摘要、验证结果和下一步。"));
  if (title) {
    lines.push(t("回复首行请写“标题：”和原任务标题。"));
    if (goal && goal.length <= 220) lines.push(t("第二行请写“目标：”和原任务目标，便于区分同名任务。"));
  }
  return lines.join("\n");
}
