import { t } from "./i18n.mjs";
import { continuationWork, continuationCaution, portableHandoff } from "./portable-handoff.mjs";
import { badRequest, clipText, conflict } from "./http.mjs";
import { positiveSeqOrNull } from "./store.mjs";
import { createSessionInsights } from "./session-insights.mjs";

const STATUS_LABELS = {
  get backlog() { return t("待办"); },
  get in_progress() { return t("进行中"); },
  get blocked() { return t("受阻"); },
  get done() { return t("已完成"); },
};

/**
 * Build the structured continuation prompt for `task.continuePrompt`.
 */
export function buildContinuePrompt(task, payload, { metaForSessionId, sessionContextFromMeta, allTasks }) {
  const target = payload.target === "newSession" ? "newSession" : "session";
  const primaryId = task.primarySessionId || task.sessionContext?.sessionId || task.sessions?.[0]?.id || null;
  const selected = typeof payload.sessionId === "string" && payload.sessionId ? payload.sessionId : primaryId;
  if (selected && selected !== primaryId && !task.sessions?.some((item) => item.id === selected)) {
    throw badRequest(t("请从当前任务的关联会话中选择"));
  }
  if (Object.hasOwn(payload, "issueFocus")) {
    // A read receipt for the exact unresolved issue displayed to the user, not
    // a request to gather new evidence, call a model or change the card.
    const focus = payload.issueFocus, expected = focus?.issue;
    const matches = expected && typeof expected.text === "string" && expected.text.trim()
      ? (task.issues || []).filter(issue => ["text", "id", "source", "sessionId", "seq", "severity"]
        .every(key => (issue[key] ?? null) === (expected[key] ?? null))) : [];
    if (task.archived || !focus?.createdAt || !focus.updatedAt || task.createdAt !== focus.createdAt ||
        task.updatedAt !== focus.updatedAt || matches.length !== 1) throw conflict(t("问题或任务已变化，请重新打开。"));
    return { verifiedIssue: matches[0].text, taskId: task.id, createdAt: task.createdAt, updatedAt: task.updatedAt, target, sessionId: selected };
  }
  if (payload.purpose === "portable") {
    const { insightSource } = createSessionInsights(t);
    return { prompt: portableHandoff(task, t, insightSource), target: "copy", updatedAt: task.updatedAt };
  }
  const meta = selected ? metaForSessionId(selected) : null;
  const sessionContext = selected === primaryId && task.sessionContext ? task.sessionContext : sessionContextFromMeta(meta);
  const instructions = {
    continue: t("根据当前目标推进未完成项，验证变更并汇报结果。"),
    unblock: t("定位首要阻塞，验证修复。需要用户决定时列出具体选择。"),
    verify: t("按验收条件检查现有产物，逐项说明通过、失败或无法验证的依据。发现问题时记录复现方式。"),
    handoff: t("整理已完成内容、剩余工作、约束及可复用产物，供下一会话接手。"),
  };
  const purpose = Object.hasOwn(instructions, payload.purpose) ? payload.purpose : "continue";
  const work = continuationWork(task);
  const lines = [];
  lines.push(instructions[purpose], "");
  lines.push(t("## 任务"));
  lines.push(t("- 标题：{0}", [task.title]));
  lines.push(t("- 目标：{0}", [task.goal?.text || t("未设置（请根据标题与会话判断）")]));
  lines.push(t("- 当前状态：{0}{1}", [STATUS_LABELS[task.status] || task.status, Number.isFinite(task.progress) &&
    (task.lockedFields?.includes("progress") || !(task.sessionContext?.verificationPending || task.sessionContext?.progressUnconfirmed || task.sessionContext?.pendingUserSeq)) ? t("（进度 {0}%）", [task.progress]) : ""]));
  if (task.status !== "done" && task.sessionContext?.verificationPending) {
    lines.push("- " + t("验证尚未完成，暂不判定任务完成"));
    if (purpose === "continue") lines.push(instructions.verify);
  }
  lines.push(...continuationCaution(task, t, {
    isLive: sessionContext?.isLive || meta?.isLive,
    pendingUserSeq: sessionContext?.pendingUserSeq, pendingInteraction: meta?.pendingInteraction,
  }).filter(note => !task.sessionContext?.verificationPending || task.status === "done" ||
    note !== t("请先核实最新进展与验证结果。")));
  if (task.dueDate) lines.push(t("卡片到期日 · {0}", [task.dueDate]));
  if (task.workspaceTitle) lines.push(t("- 工作区：{0}", [task.workspaceTitle]));
  if (task.updatedAt) lines.push(t("- 看板快照：{0}", [task.updatedAt]));
  if (task.acceptanceCriteria) lines.push("", t("## 验收条件"), task.acceptanceCriteria);
  if (task.notes) {
    // Keep the original constraints and the most recent appended progress.
    const notes = task.notes.length > 500
      ? clipText(task.notes, 198) + "\n" + task.notes.slice(-301).replace(/^[\uDC00-\uDFFF]/, "")
      : task.notes;
    lines.push("", t("## 备注"), notes);
  }
  const facts = task.keyFacts || [];
  const keyFacts = [...facts.filter((fact) => fact.kind === "decision"), ...facts.filter((fact) => fact.kind !== "decision")].slice(0, 5);
  if (keyFacts.length) {
    lines.push("", t("## 关键决策与事实"));
    for (const fact of keyFacts) {
      const source = fact.sessionId && positiveSeqOrNull(fact.seq) ? t("（会话 {0} #{1}）", [fact.sessionId, fact.seq]) : "";
      lines.push(`- ${fact.text}${source}`);
    }
  }
  const issues = (task.issues || []).slice(0, 3);
  if (issues.length) {
    lines.push("", t("## 待解决问题"));
    for (const issue of issues) lines.push(`- [${issue.severity || "medium"}] ${issue.text}`);
  }
  const nextSteps = work.suggestions.slice(0, 5);
  if (nextSteps.length) {
    lines.push("", t("## 建议下一步"));
    for (const step of nextSteps) lines.push(`- ${step}`);
  }
  const pendingSubtasks = work.open;
  if (pendingSubtasks.length) {
    lines.push("", t("## 未完成子任务（{0} 项）", [pendingSubtasks.length]));
    for (const subtask of pendingSubtasks.slice(0, 8)) lines.push(`- ${subtask.text}`);
    if (pendingSubtasks.length > 8) lines.push(t("- 其余 {0} 项见任务详情", [pendingSubtasks.length - 8]));
  }
  // References from another tool are claims, not verified local files.
  // Keep paths and links out of the draft, even for an approved reference.
  if (task.reportedFiles?.length) lines.push("", t("卡片有 {0} 条未核实的交付引用，请先核对再使用。", [task.reportedFiles.length]));
  const artifacts = (task.artifacts || []).filter((item) => typeof item.path === "string" && item.path.length > 0 && item.path.length <= 4096).sort((a, b) =>
    Number(Boolean(a.missing)) - Number(Boolean(b.missing)) ||
    Number(b.kind === "deliverable") - Number(a.kind === "deliverable") || (b.time || 0) - (a.time || 0),
  ).slice(0, 4);
  if (artifacts.length) {
    lines.push("", t("## 交付物与修改记录"));
    for (const artifact of artifacts) {
      const source = artifact.sessionId ? t(" · 会话 {0}{1}", [artifact.sessionId, positiveSeqOrNull(artifact.seq) ? ` #${artifact.seq}` : ""]) : "";
      lines.push(`- ${artifact.kind === "deliverable" ? t("交付物") : t("修改文件")} ${artifact.path}${artifact.missing ? t("（文件当前不可用）") : ""}${source}`);
    }
  }
  // The card keeps opening evidence for audit. A continuation needs recent
  // evidence since the latest request, not failures from a previous attempt.
  // Sequence numbers are comparable only inside the same conversation.
  const sources = (task.evidence || []).filter(item => positiveSeqOrNull(item.seq));
  const since = new Map();
  const consider = (id, seq) => {
    if (positiveSeqOrNull(seq)) since.set(id, Math.max(since.get(id) || 0, seq));
  };
  consider(primaryId, task.sessionContext?.pendingUserSeq);
  consider(selected, meta?.lastOwnerIntentSeq);
  consider(selected, sessionContext?.pendingUserSeq);
  for (const item of sources) if (item.kind === "user") consider(item.sessionId || primaryId, item.seq);
  const evidence = sources.filter(item => item.seq >= (since.get(item.sessionId || primaryId) || 0)).slice(-3);
  if (evidence.length) {
    lines.push("", t("## 来源证据"));
    for (const item of evidence) lines.push(t("- 会话 {0} #{1} {2}", [item.sessionId || task.primarySessionId || t("未知"), item.seq, clipText(item.text, 75)]));
  }
  const dependencies = (task.relations || []).filter((link) => link.type === "depends_on")
    .map((link) => allTasks.find((item) => item.id === link.taskId)).filter(Boolean).slice(0, 4);
  if (dependencies.length) {
    lines.push("", t("## 依赖"));
    for (const dependency of dependencies) lines.push(`- ${dependency.title} · ${STATUS_LABELS[dependency.status] || t("状态未知")}`);
  }
  if (task.sessions?.length || selected) {
    lines.push("", t("## 关联会话"));
    const linked = task.sessions?.length ? task.sessions : [{ id: selected, title: sessionContext?.title }];
    const preferred = new Set([primaryId, target === "session" ? selected : null].filter(Boolean));
    const sessions = [...linked.filter((item) => preferred.has(item.id)), ...linked.filter((item) => !preferred.has(item.id))].slice(0, 6);
    for (const entry of sessions) {
      const role = [entry.id === primaryId ? t("主会话") : "", payload.destinationInEditor !== true && target === "session" && entry.id === selected ? t("当前续做目标") : ""].filter(Boolean).join(" · ");
      lines.push(`- ${entry.title || t("来源会话")}（${entry.id}${role ? ` · ${role}` : ""}）`);
    }
    if (task.sessions?.length > 6) lines.push(t("- 其余 {0} 个会话见任务详情", [task.sessions.length - 6]));
  }
  lines.push("", t("## 要求"), t("保留现有约束。完成后说明实际产出、验收结果和仍需处理的事项。"));
  return {
    prompt: lines.join("\n"),
    target,
    sessionId: selected,
    workspaceId: task.workspaceId || meta?.workspaceId || null,
    workspaceTitle: task.workspaceTitle || meta?.workspaceTitle || null,
    isLive: Boolean(sessionContext?.isLive ?? meta?.isLive),
    updatedAt: task.updatedAt,
  };
}
