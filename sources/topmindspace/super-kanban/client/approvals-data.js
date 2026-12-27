const INTERACTION_PRIORITY = { approval: 0, "cua-approval": 1, "plan-review": 2, question: 3 };
const TOOL_CALL_CACHE_LIMIT = 64;
const toolCallCache = new Map();
const toolCallReads = new Map();
const inflightInteractions = new Set();
// A key identifies a request within one DSH session; imported/replayed sessions
// can have the same host key and call id. Also isolate keyless legacy carriers
// and sensitive decisions by instance. A later tool call can reuse both the
// host's approval key and call id; its preview must start empty.
const requestInstances = new WeakMap();
let nextRequestInstance = 0;
function interactionKey(pending, sessionId, kind) {
  const key = typeof pending?.key === "string" ? pending.key : "";
  const call = pending?.callId || pending?.review?.callId || pending?.questions?.[0]?.intent?.callId;
  let fallback = null;
  if (pending && typeof pending === "object" && (kind === "approval" || (!key && !call) || pending.questions?.[0]?.intent?.kind === "approval")) {
    if (!requestInstances.has(pending)) requestInstances.set(pending, ++nextRequestInstance);
    fallback = requestInstances.get(pending);
  }
  return JSON.stringify([sessionId, kind, key, typeof call === "string" ? call : "", fallback]);
}

function resolveLocalizedCopy(value) {
  if (typeof value === "string") return value.trim();
  if (!value || typeof value !== "object") return "";
  try {
    const resolved = localeService?.resolveText?.(value);
    if (typeof resolved === "string" && resolved.trim()) return resolved.trim();
  } catch {
    /* fallback to active language lookup */
  }
  const lang = String(activeLanguage() || "").toLowerCase();
  const base = lang.split("-")[0];
  const candidates = [lang, base, /^zh(?:-|$)/.test(lang) ? "zh" : "en", "en", "zh"];
  for (const key of candidates) {
    if (key && typeof value[key] === "string" && value[key].trim()) return value[key].trim();
  }
  for (const entry of Object.values(value)) {
    if (typeof entry === "string" && entry.trim()) return entry.trim();
  }
  return "";
}

function planSummaryOf(markdown) {
  const clean = (line) => String(line || "")
    .replace(/^\s{0,3}#{1,6}\s+/, "")
    .replace(/^\s*[-*+]\s+/, "")
    .replace(/^\s*\d+[.)]\s+/, "")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .trim();
  const lines = String(markdown || "").split(/\r?\n/).map((line) => line.trim());
  let title = "";
  const rest = [];
  for (const line of lines) {
    if (!line || line.startsWith("```")) continue;
    const text = clean(line);
    if (!text) continue;
    if (!title) title = text;
    else {
      rest.push(text);
      if (rest.join(" ").length >= 160) break;
    }
  }
  return { title: clip(title, 120), description: clip(rest.join(" "), 180) };
}

function openQuestionSnapshot(pending) {
  try {
    const snap = pending.snapshot();
    if (!snap || snap.closed || (snap.channel !== "waterfall" && snap.channel !== "rpc")) return null;
    // The expiry frame can arrive before DSH withdraws the answer channel.
    if (snap.autoReject && (!Number.isFinite(snap.autoReject.remainingMs) || snap.autoReject.remainingMs <= 0)) return null;
    return snap;
  } catch {
    return null;
  }
}

function questionCanAnswer(pending) {
  if (!pending || typeof pending.answer !== "function" || Array.isArray(pending.review) || pending.answerable === false) return false;
  return typeof pending.snapshot !== "function" || Boolean(openQuestionSnapshot(pending));
}

function subscribeQuestion(pending, notify) {
  try {
    const stop = pending.subscribe?.(notify);
    if (typeof stop === "function") return stop;
  } catch {
    // An optional host service may already be disposed during a profile reload.
  }
  return () => {};
}

// Only expose this on validated computer-use decisions. Holding permanently
// cancels expiry across windows, including for ordinary read-only notices.
function computerUseDeadline(pending, sessionId) {
  const read = () => {
    if ((pending.sessionId !== undefined && pending.sessionId !== sessionId) ||
        typeof pending.answer !== "function" || pending.answerable === false || Array.isArray(pending.review) ||
        typeof pending.snapshot !== "function") return null;
    const timer = openQuestionSnapshot(pending)?.autoReject;
    return typeof timer?.hold === "function" ? timer : null;
  };
  return {
    autoRejectSeconds: () => {
      const deadline = read();
      return deadline ? Math.ceil(deadline.remainingMs / 1000) : null;
    },
    holdAutoReject: () => {
      const deadline = read();
      if (!deadline) return false;
      try {
        deadline.hold();
        return true;
      } catch {
        return false;
      }
    },
    // The first timer frame may arrive after the question becomes answerable.
    subscribeAutoReject: notify => questionCanAnswer(pending) ? subscribeQuestion(pending, notify) : () => {},
  };
}

// PendingQuestion can gain or lose its answer channel without a new
// SessionStatus map. Follow only availability, not its one-second countdown.
function useQuestionUpdates(statuses, active = true) {
  const questions = React.useMemo(() => {
    if (!active || typeof statuses?.values !== "function") return [];
    const observed = [];
    for (const row of statuses.values()) {
      const pending = row?.pendingInteraction;
      if ((pending?.kind === "plan-review" || pending?.kind === "question") && typeof pending.subscribe === "function") observed.push(pending);
    }
    return observed;
  }, [statuses, active]);
  const subscribe = React.useCallback(notify => {
    const stops = questions.map(question => subscribeQuestion(question, notify));
    return () => { for (const stop of stops) stop?.(); };
  }, [questions]);
  const availability = React.useSyncExternalStore(subscribe, () => questions.map(questionCanAnswer).join(","));
  return React.useMemo(() => questions.length ? new Map(statuses) : statuses, [statuses, questions, availability]);
}

const interactionText = value => typeof value === "string" && Boolean(value.trim());

// DSH PendingQuestion.review is a read-only list of recorded answers in 0.3.
// Match its planReviewOf contract and return the exact offered label, never
// the first option or translated button text. Older adapters expose a review object.
function pendingPlan(pending) {
  if (pending.questions === undefined) return pending.review;
  if (!Array.isArray(pending.questions) || pending.questions.length !== 1) return null;
  const question = pending.questions[0], intent = question?.intent;
  if (intent?.kind !== "plan-review" || question.multiSelect === true || !interactionText(question.detail)) return null;
  const options = question.options;
  if (!Array.isArray(options) || options.length > 2 || !options.every(option => interactionText(option?.label))) return null;
  const matches = options.filter(option => option.label === intent.approve);
  if (matches.length !== 1) return null;
  return { id: question.id, question: question.question, plan: question.detail, approve: matches[0], callId: intent.callId };
}

function computerUseDecision(question) {
  const { id, intent, options } = question;
  const systemInput = id === "cua-system-input";
  if ((!systemInput && id !== "cua-app-access") || question.multiSelect === true) return null;
  const { approve, reject, always, remember } = intent;
  if (systemInput && (remember !== undefined || always !== undefined)) return null;
  if (remember !== undefined && always !== undefined) return null;
  const labels = [approve, reject];
  if (remember !== undefined) labels.push(remember?.approve, remember?.reject);
  if (always !== undefined) labels.push(always);
  if (!labels.every(interactionText) || new Set(labels).size !== labels.length) return null;
  // An older app-access adapter supplies "always" and no options. Never infer
  // persistent decisions for new providers or an undeclared system input scope.
  if (options !== undefined || always === undefined) {
    if (!interactionText(question.detail) || !interactionText(question.question) ||
        !Array.isArray(options) || options.length !== labels.length ||
        !labels.every(label => options.some(option => option?.label === label))) return null;
  }
  if (!systemInput && !interactionText(intent.subject?.name)) return null;
  return { systemInput, approve, reject, always: remember?.approve ?? always, alwaysReject: remember?.reject };
}

async function answerInteraction(pending, payload) {
  // Native DSH settles with void or rejects. Do not acknowledge a compatible
  // adapter's explicit refusal, or dismiss its question on a failed answer.
  const receipt = await pending.answer(payload);
  if (receipt === false || receipt?.ok === false) throw new Error("no longer answerable");
}

async function submitQuestionAnswer(pending, payload) {
  let isRpc = false;
  if (typeof pending.snapshot === "function") {
    try {
      isRpc = pending.snapshot()?.channel === "rpc";
    } catch {
      isRpc = false;
    }
  }
  await answerInteraction(pending, payload);
  if (isRpc && typeof pending.dismiss === "function") {
    try {
      await pending.dismiss();
    } catch {
      /* already closed or dismissed */
    }
  }
}

/**
 * Normalize any DSH `pendingInteraction` carrier (PendingApproval, PendingQuestion
 * plan-review / CUA app approval / plain question, or legacy string marker)
 * into one UI-ready descriptor with safe answer guards.
 */
function describePendingInteraction(pending, sessionId, title, extra = {}) {
  const id = String(sessionId || "");
  const sessionTitle = title || t("来源会话");
  const rawKind = typeof pending === "string" ? pending : String(pending?.kind || "");
  const base = {
    id,
    key: interactionKey(pending, id, rawKind),
    kind: rawKind || "unknown",
    label: Object.hasOwn(INTERACTION_LABELS, rawKind) ? INTERACTION_LABELS[rawKind] : t("待处理请求"),
    title: sessionTitle,
    taskId: extra.taskId || null,
    taskTitle: extra.taskTitle || "",
    scope: extra.scope || "",
    archivedTask: Boolean(extra.archivedTask),
    toolName: "",
    callId: "",
    headline: "",
    description: "",
    planMarkdown: "",
    subject: null,
    warning: "",
    allowLabel: "",
    rejectLabel: "",
    alwaysLabel: "",
    canAct: false,
    canAnswer: () => false,
    allow: null,
    reject: null,
    always: null,
  };
  if (!pending || typeof pending !== "object" || (pending.sessionId !== undefined && pending.sessionId !== id) ||
      Array.isArray(pending.review)) return base;

  if (rawKind === "approval") {
    const toolName = typeof pending.toolName === "string" ? pending.toolName.trim() : "";
    const callId = typeof pending.callId === "string" ? pending.callId.trim() : "";
    const reason = resolveLocalizedCopy(pending.displayReason) || (typeof pending.reason === "string" ? pending.reason.trim() : "");
    const hasAnswer = typeof pending.answer === "function";
    const headline = reason || (toolName ? t("工具 {0} 请求越权执行", [toolName]) : hasAnswer ? t("等待权限审批") : "");
    return {
      ...base,
      kind: "approval",
      label: INTERACTION_LABELS.approval,
      toolName,
      callId,
      headline,
      allowLabel: t("允许一次"),
      rejectLabel: t("拒绝"),
      canAct: hasAnswer,
      canAnswer: () => hasAnswer && pending.answerable !== false,
      allow: hasAnswer ? () => answerInteraction(pending, "allowed-once") : null,
      reject: hasAnswer ? () => answerInteraction(pending, "rejected") : null,
    };
  }

  if (rawKind === "plan-review" || (pending.questions === undefined && pending.review && typeof pending.review === "object")) {
    const review = pendingPlan(pending);
    const planMarkdown = typeof review?.plan === "string" ? review.plan : "";
    const summary = planSummaryOf(planMarkdown);
    const questionId = review?.id, approve = review?.approve?.label;
    const hasAnswer = interactionText(questionId) && interactionText(approve) && interactionText(planMarkdown) && typeof pending.answer === "function";
    const headline = summary.title || (typeof review?.question === "string" ? review.question.trim() : "");
    return {
      ...base,
      kind: "plan-review",
      label: INTERACTION_LABELS["plan-review"],
      callId: typeof review?.callId === "string" ? review.callId : "",
      headline,
      description: summary.description,
      planMarkdown,
      allowLabel: t("批准方案"),
      canAct: hasAnswer,
      canAnswer: () => hasAnswer && questionCanAnswer(pending),
      allow: hasAnswer
        ? () => submitQuestionAnswer(pending, { answers: [{ id: questionId, selected: [approve] }] })
        : null,
    };
  }

  if (rawKind === "question" && Array.isArray(pending.questions) && pending.questions.length > 0) {
    const first = pending.questions[0];
    const intent = first && typeof first.intent === "object" ? first.intent : null;
    const decision = pending.questions.length === 1 && intent?.kind === "approval" && computerUseDecision(first);
    if (decision) {
      const headline = resolveLocalizedCopy(intent.display?.question) || String(first.question || "").trim() || t("等待权限审批");
      const description = resolveLocalizedCopy(intent.display?.detail) || (typeof first.detail === "string" ? first.detail.trim() : "");
      const sessionGrant = decision.approve === "Allow for this session";
      const allowLabel = resolveLocalizedCopy(intent.display?.approve) || (sessionGrant ? t("仅本次会话允许") : decision.approve);
      const hasAnswer = typeof pending.answer === "function";
      const questionId = first.id;
      const answer = label => hasAnswer && label ? () => submitQuestionAnswer(pending, { answers: [{ id: questionId, selected: [label] }] }) : null;
      const subject = intent.subject && typeof intent.subject.name === "string" && intent.subject.name.trim()
        ? { name: intent.subject.name.trim() }
        : null;
      return {
        ...base,
        ...computerUseDeadline(pending, id),
        kind: "cua-approval",
        label: INTERACTION_LABELS.approval,
        headline,
        description,
        subject,
        systemInput: decision.systemInput,
        sessionGrant,
        warning: first.id === "cua-app-access" ? t("授权后应用可被自动操作，请确认目标应用无误。") : "",
        allowLabel,
        rejectLabel: t("拒绝"),
        alwaysLabel: decision.always ? t("始终允许") : "",
        canAct: hasAnswer,
        canAnswer: () => hasAnswer && questionCanAnswer(pending),
        allow: answer(decision.approve),
        reject: answer(decision.reject),
        always: answer(decision.always),
        alwaysReject: answer(decision.alwaysReject),
      };
    }
    const questionText = typeof first?.question === "string" ? first.question.trim() : "";
    return {
      ...base,
      kind: "question",
      label: INTERACTION_LABELS.question,
      headline: clip(questionText, 180),
      description: pending.questions.length > 1 ? t("共 {0} 个问题，请打开会话回答", [pending.questions.length]) : "",
    };
  }

  return base;
}

function collectLiveApprovals(tasks, statuses, host) {
  if (typeof statuses?.entries !== "function") return { all: [], actionable: [] };
  const bySession = new Map();
  const archivedSessions = new Set();
  for (const task of tasks || []) {
    if (!task) continue;
    if (task.archived) {
      if (task.primarySessionId) archivedSessions.add(task.primarySessionId);
      for (const session of task.sessions || []) if (session?.id) archivedSessions.add(session.id);
      continue;
    }
    const scope = taskScopeLabel(task);
    const candidates = [
      ...(task.sessions || []).filter((session) => session?.id).map((session) => [session.id, session.title]),
      ...(task.primarySessionId ? [[task.primarySessionId, task.sessionContext?.title]] : []),
    ];
    for (const [sid, sessionTitle] of candidates) {
      if (!bySession.has(sid)) {
        bySession.set(sid, { taskId: task.id, taskTitle: task.title, scope, title: sessionTitle || "" });
      }
    }
  }
  const all = [];
  for (const [sessionId, native] of statuses.entries()) {
    const pending = native?.pendingInteraction;
    if (!pending) continue;
    const owner = bySession.get(sessionId);
    const liveTitle = host?.sessionTitle?.(sessionId) || owner?.title || owner?.taskTitle || t("来源会话");
    all.push(describePendingInteraction(pending, sessionId, liveTitle, {
      taskId: owner?.taskId || null,
      taskTitle: owner?.taskTitle || "",
      scope: owner?.scope || "",
      archivedTask: !owner && archivedSessions.has(sessionId),
    }));
  }
  all.sort((left, right) => {
    const rankLeft = Object.hasOwn(INTERACTION_PRIORITY, left.kind) ? INTERACTION_PRIORITY[left.kind] : 9;
    const rankRight = Object.hasOwn(INTERACTION_PRIORITY, right.kind) ? INTERACTION_PRIORITY[right.kind] : 9;
    return rankLeft - rankRight || left.id.localeCompare(right.id);
  });
  return { all, actionable: all.filter((item) => item.canAct && item.canAnswer()) };
}

async function settleInteraction(item, action) {
  if (!item || !item.canAct) {
    return { ok: false, stale: true, message: t("当前环境暂不支持在看板内审批，请打开会话处理") };
  }
  if (inflightInteractions.has(item.key)) {
    return { ok: false, busy: true, message: t("正在提交审批决定…") };
  }
  if (!item.canAnswer()) {
    return { ok: false, stale: true, message: t("该请求已失效或已在会话中处理") };
  }
  const runner = ["reject", "always", "alwaysReject", "allow"].includes(action) ? item[action] : null;
  if (typeof runner !== "function") {
    return { ok: false, stale: true, message: t("该请求不支持此操作") };
  }
  inflightInteractions.add(item.key);
  try {
    const timed = item.autoRejectSeconds?.() != null;
    if (timed) {
      item.holdAutoReject();
      if (!item.canAnswer()) return { ok: false, stale: true, message: t("该请求已失效或已在会话中处理") };
    }
    await runner();
    // DSH can still enforce expiry after its client accepts a local answer.
    if (timed) return { ok: true, message: t("已提交决定，等待会话同步…") };
    const message = action === "alwaysReject" ? t("已设为始终拒绝") : action === "reject"
      ? t("已拒绝该操作")
      : action === "always"
        ? t("已设为始终允许，会话继续执行")
        : item.kind === "plan-review"
          ? t("已批准方案，会话继续执行")
          : item.sessionGrant ? t("已允许本次会话使用") : t("已允许一次，会话继续执行");
    return { ok: true, message };
  } catch (cause) {
    const detail = String(cause?.message || cause || "");
    if (/already settled|no longer answerable|no channel|aborted/i.test(detail)) {
      return { ok: false, stale: true, message: t("该请求已失效或已在会话中处理") };
    }
    return { ok: false, message: t("提交失败：{0}", [detail || t("未知错误")]) };
  } finally {
    inflightInteractions.delete(item.key);
  }
}

function rememberToolCallCache(cacheKey, value) {
  toolCallCache.delete(cacheKey);
  toolCallCache.set(cacheKey, value);
  while (toolCallCache.size > TOOL_CALL_CACHE_LIMIT) {
    const oldest = toolCallCache.keys().next().value;
    if (oldest === undefined) break;
    toolCallCache.delete(oldest);
  }
}

function retireToolCallDetails() {
  for (const entry of toolCallReads.values()) entry.controller.abort();
  toolCallReads.clear();
  toolCallCache.clear();
}

async function fetchToolCallDetail({ id: sid, callId: cid, key: cacheKey }, { fresh = false } = {}) {
  const lifetime = boardLifetime;
  const missing = { found: false, toolCall: null };
  if (!sid || !cid || !cacheKey || !lifetime.active) return missing;
  if (!fresh && toolCallCache.has(cacheKey)) {
    const cached = toolCallCache.get(cacheKey);
    rememberToolCallCache(cacheKey, cached);
    return { found: true, toolCall: cached };
  }
  const previous = toolCallReads.get(cacheKey);
  if (previous && !fresh) return previous.promise;
  previous?.controller.abort();
  toolCallCache.delete(cacheKey);
  const controller = new AbortController(), entry = { controller };
  toolCallReads.set(cacheKey, entry);
  const forget = () => { if (toolCallReads.get(cacheKey) === entry) toolCallReads.delete(cacheKey); };
  controller.signal.addEventListener("abort", forget, { once: true });
  const timer = setTimeout(() => controller.abort(), 12_000);
  entry.promise = apiRequest(`/session/${encodeURIComponent(sid)}/tool-call?callId=${encodeURIComponent(cid)}`,
    { signal: controller.signal }).then(payload => {
    // The host can reapply the same bundle while a transport still delivers an old
    // response. Its preview must never overwrite the currently reviewed receipt.
    if (controller.signal.aborted || !lifetime.active || lifetime !== boardLifetime ||
        toolCallReads.get(cacheKey) !== entry || payload?.found !== true || payload.toolCall?.callId !== cid) return missing;
    rememberToolCallCache(cacheKey, payload.toolCall);
    return { found: true, toolCall: payload.toolCall };
  }).finally(() => { clearTimeout(timer); controller.signal.removeEventListener("abort", forget); forget(); });
  return entry.promise;
}

function useToolCallDetail({ id: sessionId, callId, key, kind }) {
  const cacheKey = kind === "approval" && sessionId && callId ? key : "";
  const [attemptNonce, setAttemptNonce] = React.useState(0);
  const [state, setState] = React.useState(() => {
    if (!cacheKey) return { cacheKey, status: "idle", toolCall: null };
    if (toolCallCache.has(cacheKey)) return { cacheKey, status: "ready", toolCall: toolCallCache.get(cacheKey) };
    return { cacheKey, status: "loading", toolCall: null };
  });
  React.useEffect(() => {
    if (!cacheKey) {
      setState({ cacheKey, status: "idle", toolCall: null });
      return undefined;
    }
    if (attemptNonce === 0 && toolCallCache.has(cacheKey)) {
      setState({ cacheKey, status: "ready", toolCall: toolCallCache.get(cacheKey) });
      return undefined;
    }
    let cancelled = false;
    let retryTimer = null;
    setState({ cacheKey, status: "loading", toolCall: null });
    const load = (attempt) => {
      fetchToolCallDetail({ id: sessionId, callId, key: cacheKey }, { fresh: attemptNonce > 0 || attempt > 0 })
        .then((result) => {
          if (cancelled) return;
          if (result.found && result.toolCall) {
            setState({ cacheKey, status: "ready", toolCall: result.toolCall });
          } else if (attempt === 0) {
            retryTimer = setTimeout(() => load(1), 800);
          } else {
            setState({ cacheKey, status: "missing", toolCall: null });
          }
        })
        .catch(() => {
          if (!cancelled) setState({ cacheKey, status: "missing", toolCall: null });
        });
    };
    load(0);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [sessionId, callId, cacheKey, attemptNonce]);
  const reload = React.useCallback(() => setAttemptNonce((value) => value + 1), []);
  // Effects run after render. Never expose the previous carrier's command
  // during a switch, including a replacement within the same session.
  const visible = cacheKey && state.cacheKey === cacheKey ? state
    : { status: cacheKey ? "loading" : "idle", toolCall: null };
  return { ...visible, reload };
}
