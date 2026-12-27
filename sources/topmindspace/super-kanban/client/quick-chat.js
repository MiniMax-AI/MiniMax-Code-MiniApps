// Never show provider diagnostics in a board action. A server on another
// version may supply an unknown kind; only these local messages are trusted.
function chatFailureAdvice(kind) {
  switch (kind) {
    case "credential": return t("模型凭证缺失、无效或权限不足，请在 DSH 设置 → 模型中检查凭证。");
    case "sign-in": return t("请在 DSH 重新登录 DeepSeek 账号。");
    case "quota": return t("模型提供方的额度或余额不足。请检查提供方账户，或选择其他模型。");
    case "rate-limit": return t("模型请求过多，请稍后再试或切换模型。");
    case "context": return t("内容过长，请缩短文字或减少选中的内容。");
    case "model": return t("当前提供方无法使用所选模型，请在看板中重新选择模型。");
    case "upgrade": return t("所选模型需要更高版本的 DSH，请升级 DSH 或选择其他模型。");
    case "timeout": return t("模型请求超时，请先核对结果。");
    default: return null;
  }
}

async function readChatReply({ mode, input, context, reference, expectedRoute, signal, onEvent }) {
  const response = await fetch(new URL(`${API}/chat`, document.baseURI), {
    method: "POST", credentials: "same-origin", headers: localeHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ mode, input, context, reference: reference && { title: reference.title, text: reference.text }, expectedRoute }), signal,
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw Object.assign(new Error(payload?.message || (response.status === 404 ? t("当前看板版本不支持快聊") : t("快聊连接失败"))), { code: payload?.error });
  }
  if (!response.body || !/^application\/x-ndjson(?:\s*;|\s*$)/i.test(response.headers.get("content-type") || "")) {
    throw new Error(t("快聊响应格式无效，请检查连接后重试"));
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let bytes = 0, started = false, hasAnswer = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) throw new Error(t("回答连接已断开，请重试"));
      bytes += value.byteLength;
      if (bytes > 512_000) throw new Error(t("回答超过接收上限"));
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          throw new Error(t("快聊响应格式无效，请重试"));
        }
        if (event?.type === "error" && typeof event.message === "string") {
          const advice = started && chatFailureAdvice(event.failureKind);
          if (advice) throw Object.assign(new Error(advice), { code: "DSH_MODEL_FAILURE", failureKind: event.failureKind });
          if (event.failureKind !== undefined) throw new Error(t("快聊响应格式无效，请重试"));
          throw new Error(event.message);
        }
        if (event?.type === "done" && started && hasAnswer) return;
        if (event?.type === "start" && !started && typeof event.model === "string" && event.model.trim()) {
          started = true; onEvent(event);
        } else if (event?.type === "delta" && started && typeof event.text === "string") {
          if (event.text.trim()) hasAnswer = true;
          onEvent(event);
        } else throw new Error(t("快聊响应格式无效，请重试"));
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function chatContext(turns, route) {
  const recent = [];
  let size = 0;
  for (const turn of turns.slice().reverse()) {
    // 翻译、润色等一次性模式以及未完成的回答不进入追问上下文。
    if ((turn.mode && turn.mode !== "ask") || turn.stopped) continue;
    if (!route?.ok || turn.provider !== route.provider || turn.model !== route.model) break;
    size += turn.input.length + turn.answer.length;
    if (size > 24_000 || recent.length >= 4) break;
    recent.unshift({ input: turn.input, answer: turn.answer });
  }
  return recent.length ? { provider: route.provider, model: route.model, turns: recent } : undefined;
}

// 与 Host 的 server/quick-chat.mjs 保持一致：问答可连续追问，其余模式每次只处理当前输入。
const CHAT_MODES = {
  ask: { get label() { return t("问答"); }, get placeholder() { return t("问点什么…（Enter 发送）"); }, get hint() { return t("可连续追问，最近几轮问答会作为上下文。"); } },
  prompt: { get label() { return t("写提示词"); }, get placeholder() { return t("用一两句话描述想让 AI 完成的事"); }, get hint() { return t("把想法整理成可直接发给会话的任务提示词。"); } },
  explain: { get label() { return t("解释"); }, get placeholder() { return t("粘贴报错、代码或术语"); }, get hint() { return t("解释含义，并给出可能原因和下一步。"); } },
  summarize: { get label() { return t("总结"); }, get placeholder() { return t("粘贴要总结的内容"); }, get hint() { return t("先给结论，再列要点。"); } },
  polish: { get label() { return t("润色"); }, get placeholder() { return t("粘贴要润色的文字"); }, get hint() { return t("保持原意，让表达更清晰简洁。"); } },
  "translate-zh": { get label() { return t("译成中文"); }, get placeholder() { return t("粘贴要翻译的原文"); }, get hint() { return t("只翻译当前原文。"); } },
  "translate-en": { get label() { return t("译成英文"); }, get placeholder() { return t("粘贴要翻译的原文"); }, get hint() { return t("只翻译当前原文。"); } },
};
const CHAT_INPUT_LIMIT = 4000;
const CHAT_REFERENCE_LIMIT = 6000;
const CHAT_TURN_LIMIT = 30;
const CHAT_TURN_PAGE = 6;

// Typing a follow-up or receiving a stream delta must not parse old answers again.
function ChatSavedAnswer({ text, onCopyCode }) {
  const copy = React.useRef(onCopyCode);
  React.useLayoutEffect(() => { copy.current = onCopyCode; }, [onCopyCode]);
  return React.useMemo(() => h(MarkdownLite, { text, onCopyCode: code => copy.current(code) }), [text, displayLocale()]);
}

// A replay must not borrow the composer's current attachment or silently send
// a detached snapshot. Keep only the originally transmitted, bounded fields
// in this window; the local task ID never goes to the model endpoint.
function chatReferenceSnapshot(ref) {
  if (ref == null) return null;
  if (typeof ref.title !== "string" || ref.title.length > 200 || typeof ref.text !== "string" ||
      !ref.text.trim() || ref.text.length > CHAT_REFERENCE_LIMIT ||
      (ref.taskId != null && (typeof ref.taskId !== "string" || ref.taskId.length > 200))) return undefined;
  return { title: ref.title, text: ref.text, taskId: ref.taskId ?? null };
}

function sameChatReference(a, b) {
  return a !== undefined && b !== undefined && (a === b ||
    (a != null && b != null && a.taskId === b.taskId && a.title === b.title && a.text === b.text));
}

function chatRouteSnapshot(route) {
  return typeof route?.provider === "string" && route.provider && route.provider.length <= 100 &&
    typeof route.model === "string" && route.model && route.model.length <= 200
    ? { provider: route.provider, model: route.model } : null;
}

function sameChatRoute(a, b) {
  return Boolean(a && b && a.provider === b.provider && a.model === b.model);
}
// server/projects.mjs uses UTF-16 code units and trims task notes. A regression
// test compares this limit and the preview against the actual persistence helper.
const CHAT_TASK_NOTE_LIMIT = 4000;

function chatTaskNote(answer) {
  const text = answer.trim();
  if (text.length <= CHAT_TASK_NOTE_LIMIT) return { notes: text, truncated: false };
  let end = CHAT_TASK_NOTE_LIMIT;
  if (typeof Intl.Segmenter === "function") {
    const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text);
    end = segments.containing(end).index;
  } else if (/[\uD800-\uDBFF]/.test(text.charAt(end - 1)) && /[\uDC00-\uDFFF]/.test(text.charAt(end))) {
    end -= 1;
  }
  return { notes: text.slice(0, end).trimEnd(), truncated: true };
}

// Each answer object lives only in window memory. Share its pending/success
// receipt across the overlay and board so reopening cannot duplicate a save.
const chatTaskSaves = new WeakMap();
const chatTaskIntents = new WeakMap();
const chatTaskReceipts = new WeakMap();
const chatTaskDestinations = new WeakMap();

// Each project, workspace and the global entry have separate in-memory
// composers, attachments, history and cancellation across the window's panels.
const chatThreads = new Map();
function chatThreadFor(scope = {}) {
  const key = scope.projectId ? "project:" + scope.projectId : scope.workspaceId ? "workspace:" + scope.workspaceId : "global";
  if (!chatThreads.has(key)) {
    const store = createStore({ turns: [], mode: "ask", input: "", reference: null });
    chatThreads.set(key, { key, scope, generation: 0, store });
  }
  return chatThreads.get(key);
}
const chatStore = chatThreadFor().store;

function clearHostChats() {
  overlayChatStore.set(null);
  for (const thread of chatThreads.values()) {
    thread.generation++;
    thread.store.set(() => ({ turns: [], mode: "ask", input: "", reference: null }));
    if (thread.key !== "global") chatThreads.delete(thread.key);
  }
}

function chatScopeName(scope, board) {
  if (scope.projectId) return board?.projects?.find(p => p.id === scope.projectId)?.name || scope.projectName || t("原项目");
  if (scope.workspaceId) return board?.workspaces?.find(w => w.id === scope.workspaceId)?.title || scope.workspaceTitle || t("工作区");
  return t("全局快聊");
}

/** 把任务整理成快聊的参考资料（只在用户主动选择「就此任务快聊」时生成）。 */
function taskChatReference(task) {
  const goal = goalInfoOf(task);
  const list = (title, items) => items.length ? t("{0}：\n{1}", [title, items.map((item) => `- ${item}`).join("\n")]) : "";
  const subtasks = subtasksOf(task);
  const text = [
    t("任务：{0}", [task.title]),
    t("状态：{0} · {1} · 优先级 {2}", [STATUS_META[statusOf(task)].label, taskProgressLabel(task), task.priority || "P2"]),
    task.workspaceTitle ? t("工作区：{0}", [task.workspaceTitle]) : "",
    task.projectName ? t("项目：{0}", [task.projectName]) : "",
    task.dueDate ? t("到期日：{0}", [task.dueDate]) : "",
    goal?.text ? t("目标：{0}", [goal.text]) : "",
    task.acceptanceCriteria ? t("验收条件：{0}", [task.acceptanceCriteria]) : "",
    list(t("关键事实"), keyFactsOf(task).map((fact) => fact.text).filter(Boolean).slice(0, 8)),
    list(t("未解决的问题"), (task.issues || []).map((issue) => issue?.text).filter(Boolean).slice(0, 6)),
    list(t("下一步"), (task.nextSteps || []).filter(Boolean).slice(0, 6)),
    list(t("子任务"), subtasks.slice(0, 12).map((item) => `${item.done ? "[x]" : "[ ]"} ${item.title || item.text || ""}`)),
    list(t("交付物"), artifactsOf(task).slice(0, 6).map((item) => item.path || item.name).filter(Boolean)),
    task.notes ? t("备注：{0}", [task.notes]) : "",
  ].filter(Boolean).join("\n");
  return { taskId: task.id, title: clip(task.title, 80), text: text.slice(0, CHAT_REFERENCE_LIMIT) };
}

/* ------------------------------- 快聊弹窗 ------------------------------- */

function ChatTaskSavePreview({ notes, answer, pending, blocked, onConfirm, onCancel, pushToast }) {
  const noteRef = React.useRef(null);
  const fullRef = React.useRef(null);
  const [manual, setManual] = React.useState(false);
  React.useEffect(() => { noteRef.current?.focus(); }, []);
  React.useEffect(() => {
    if (manual) { fullRef.current?.focus(); fullRef.current?.select(); }
  }, [manual]);
  const copyFull = async () => {
    const copied = await copyToClipboard(answer);
    if (!copied) {
      setManual(true);
      fullRef.current?.focus();
      fullRef.current?.select();
    }
    pushToast(copied ? t("{0}已复制", [t("回答")]) : t("浏览器拦截了剪贴板，请手动复制"), copied ? "info" : "error");
  };
  return h("div", { className: "sk-field", role: "group", "aria-label": t("任务备注预览") },
    h("p", { className: "sub", role: "status" }, t("这段回答超过任务备注上限（{0}）。只有下方摘录会存入任务，你也可以先复制完整回答。", [CHAT_TASK_NOTE_LIMIT])),
    h("label", { className: "sk-field" }, t("将保存的备注"),
      h("textarea", { className: "sk-textarea", rows: 4, readOnly: true, ref: noteRef, value: notes })),
    h("div", { className: "sk-chat-starters" },
      h("button", { className: "sk-btn", type: "button", onClick: copyFull }, t("复制完整回答")),
      h("button", { className: "sk-btn", type: "button", disabled: pending, onClick: onCancel }, t("取消")),
      h("button", { className: "sk-btn primary", type: "button", disabled: blocked || pending || !notes, onClick: onConfirm }, t("仅保存这段摘录"))),
    manual ? h("label", { className: "sk-field" }, t("完整回答（可手动复制）"),
      h("textarea", { className: "sk-textarea", rows: 4, readOnly: true, ref: fullRef, value: answer })) : null);
}

function QuickChat({ board, projectOptions = board?.projects, route, modelOpen, onModel, canChooseModel = true, routeLoading = false, onRefreshRoute, onClose, pushToast, host, sessionId, workspaceId, seed, expired, readError }) {
  const initialThread = chatThreadFor(seed?.scope);
  const [thread, setThread] = React.useState(initialThread);
  const store = thread.store;
  const origin = seed?.scope && thread === initialThread ? seed.scope : thread.scope;
  useStore(store);
  // Read synchronously on switch, before useStore subscribes to the new thread.
  const { turns, mode, input, reference } = store.get();
  const patchChat = patch => store.set(current => ({ ...current, ...(typeof patch === "function" ? patch(current) : patch) }));
  const writeBlock = boardWriteBlock(board, expired, readError);
  const canSave = !writeBlock;
  const [attempt, setAttempt] = React.useState(() => null);
  const [replayWarning, setReplayWarning] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [rejectedRoute, setRejectedRoute] = React.useState(null);
  const selectedRoute = route?.ok === true ? chatRouteSnapshot(route) : null;
  const routeBlocked = sameChatRoute(rejectedRoute, selectedRoute);
  const refreshRoute = async () => {
    try { if ((await onRefreshRoute?.())?.aiRoute?.ok) setRejectedRoute(null); }
    catch { /* Keep the draft and the explicit refresh action. */ }
  };
  const [saving, setSaving] = React.useState("");
  const [taskPreview, setTaskPreview] = React.useState(null);
  const taskTrigger = React.useRef(null);
  const request = React.useRef(null);
  const handoff = React.useRef(null);
  const retainPartial = React.useRef(null);
  const dialogRef = React.useRef(null);
  const inputRef = React.useRef(null);
  const outputRef = React.useRef(null);
  const followOutput = React.useRef(true);
  const [turnLimit, setTurnLimit] = React.useState(CHAT_TURN_PAGE);
  const hiddenTurns = Math.max(0, turns.length - turnLimit);
  const reveal = React.useRef(false);
  React.useLayoutEffect(() => {
    if (!reveal.current) return;
    reveal.current = false;
    const node = outputRef.current;
    const first = node?.querySelector(".sk-chat-turn");
    first?.focus({ preventScroll: true });
    if (node) node.scrollTop = 0;
  }, [turnLimit]);
  const titleId = React.useId();
  const meta = CHAT_MODES[mode] || CHAT_MODES.ask;
  const close = () => { handoff.current = null; onClose(); };
  useDialogFocus(dialogRef, () => {
    if (taskPreview && turns.includes(taskPreview.turn) && !chatTaskSaves.has(taskPreview.turn)) cancelPreview();
    else close();
  });
  useBodyScrollLock(dialogRef);
  React.useEffect(() => {
    if (seed?.reference || seed?.mode || seed?.input) {
      patchChat({
        ...(seed.reference ? { reference: seed.reference, mode: "ask" } : {}),
        ...(Object.hasOwn(CHAT_MODES, seed.mode || "") ? { mode: seed.mode } : {}),
        ...(seed.input ? { input: String(seed.input).slice(0, CHAT_INPUT_LIMIT) } : {}),
      });
    }
    return () => {
      handoff.current = null;
      const active = request.current;
      request.current = null;
      active?.abort();
      // Abort transport, but keep the bytes already shown in this window's history.
      // Capturing is synchronous: a late stream cannot overwrite a newly opened chat.
      retainPartial.current?.();
      retainPartial.current = null;
    };
  }, []);
  React.useLayoutEffect(() => {
    const node = outputRef.current;
    if (node && followOutput.current) node.scrollTop = node.scrollHeight;
  }, [turns, attempt]);

  const focusInput = () => inputRef.current?.focus({ preventScroll: true });
  const changeMode = (next) => {
    patchChat({ mode: next });
    focusInput();
  };
  const reset = () => {
    // 先解除当前请求的归属，迟到的回调才不会把已清空的记录写回来。
    const active = request.current;
    ++thread.generation;
    if (handoff.current) { handoff.current = null; setSaving(""); }
    retainPartial.current = null;
    request.current = null;
    active?.abort();
    setBusy(false);
    setTaskPreview(null);
    setReplayWarning("");
    setTurnLimit(CHAT_TURN_PAGE);
    patchChat({ turns: [], reference: null });
    setAttempt(null);
    focusInput();
  };
  const send = async (event, retry) => {
    event?.preventDefault();
    const text = (retry ? retry.input : input).trim();
    const useMode = retry ? retry.mode || "ask" : mode;
    if (request.current || !text) return;
    const liveReference = useMode === "ask" ? store.get().reference : null;
    if (retry) {
      if (!sameChatRoute(retry.scope?.route, selectedRoute)) {
        setReplayWarning(t("无法确认仍是原模型，未发送。请切回原模型，或作为新问题发送。"));
        return;
      }
      if (!sameChatReference(retry.scope.reference, chatReferenceSnapshot(liveReference))) {
        setReplayWarning(t("参考任务与原问题不一致，未发送。请恢复原来的参考设置，或作为新问题发送。"));
        return;
      }
    }
    if (!selectedRoute || routeBlocked) return;
    setReplayWarning("");
    const controller = new AbortController();
    const generation = thread.generation;
    request.current = controller;
    followOutput.current = true;
    // 重新生成：旧回答不进入上下文，但要等新回答成功后才被替换，失败或停止时原回答保留。
    const replaces = retry?.index;
    // Reuse precisely the original bounded history on retries. New questions
    // retain the normal follow-up behavior and use the currently selected task.
    let scope = retry ? retry.scope : {
      reference: chatReferenceSnapshot(liveReference), route: selectedRoute,
      context: useMode === "ask" ? chatContext(turns, route) : undefined,
      destination: thread.key === "global" && workspaceId ? { workspaceId } : origin,
    };
    const attached = retry ? scope.reference : liveReference;
    const again = () => ({ input: text, mode: useMode, index: replaces, scope });
    let current = { mode: useMode, input: text, answer: "", status: t("正在连接模型…"), reference: attached?.title, replaces };
    let recorded = false;
    const update = (patch) => {
      current = { ...current, ...patch };
      setAttempt(current);
    };
    const record = (extra, mounted = true) => {
      if (recorded || generation !== thread.generation) return;
      recorded = true;
      if (retainPartial.current === keepPartial) retainPartial.current = null;
      const { status: _status, error: _error, retry: _retry, replaces: _replaces, ...turn } = current;
      patchChat((state) => {
        const next = { ...turn, ...extra, replayScope: scope };
        // Preserve the chosen project locally. The model replays the original conversation.
        const chosen = chatTaskDestinations.get(state.turns[replaces]);
        if (chosen) chatTaskDestinations.set(next, chosen);
        const list = replaces === undefined || replaces >= state.turns.length ? [...state.turns, next]
          : [...state.turns.slice(0, replaces), next, ...state.turns.slice(replaces + 1)];
        // 输入框里仍是刚发出的这段文字时清空，其余情况保留用户正在写的草稿。
        return { turns: list.slice(-CHAT_TURN_LIMIT), input: state.input.trim() === text ? "" : state.input };
      });
      if (mounted) setAttempt(null);
    };
    // A regeneration is speculative until complete: keep its existing full answer.
    // A zero-token attempt has no record; its question remains in the composer.
    const keepPartial = () => {
      if (replaces === undefined && current.answer) record({ stopped: true }, false);
    };
    retainPartial.current = keepPartial;
    const stopped = () => {
      if (replaces !== undefined) setAttempt(null);
      else if (current.answer) record({ stopped: true });
      else update({ status: t("已停止"), retry: again() });
    };
    setAttempt(current);
    setBusy(true);
    focusInput();
    try {
      await readChatReply({ mode: useMode, input: text, context: scope.context, reference: attached || undefined,
        expectedRoute: scope.route, signal: controller.signal, onEvent: (chunk) => {
        if (request.current !== controller || controller.signal.aborted || generation !== thread.generation) return;
        if (chunk.type === "start") {
          // Keep the actually observed provider on the receipt (older hosts may not echo the selection).
          const actual = chatRouteSnapshot(chunk);
          scope = { ...scope, route: actual, context: sameChatRoute(scope.context, actual) ? scope.context : undefined };
          update({ model: chunk.model, provider: chunk.provider, status: t("正在回答…") });
        }
        if (chunk.type === "delta") update({ answer: current.answer + chunk.text, status: t("正在回答…") });
      } });
      if (request.current !== controller) return;
      if (controller.signal.aborted) stopped();
      else record(null);
    } catch (cause) {
      if (request.current !== controller) return;
      if (controller.signal.aborted) stopped();
      else if (cause.code === "route-changed") {
        // A model change is refused before dispatch. Refresh once; never send on the user's behalf.
        setAttempt(null); setRejectedRoute(selectedRoute); setReplayWarning(cause.message);
        void refreshRoute();
      } else update({ status: "", error: cause.message, retry: again() });
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  };
  const stop = (event) => {
    event.preventDefault();
    request.current?.abort();
    focusInput();
  };
  const toSession = async (text) => {
    if (handoff.current) return;
    const target = sessionId || host?.currentSession?.();
    if (!target || !host?.placeDraft) {
      pushToast(t("请先打开一个会话，再把内容放入输入框"), "error");
      return;
    }
    const intent = {}, gen = thread.generation;
    handoff.current = intent;
    const current = () => handoff.current === intent && gen === thread.generation;
    setSaving("draft");
    try {
      const result = await host.placeDraft(target, text, current);
      if (!current() || result?.reason === "superseded") return;
      if (result?.ok && result.result === "applied") {
        pushToast(t("已放入会话输入框，确认后发送"), "info");
        close();
      } else {
        const copied = await copyToClipboard(text);
        if (current()) pushToast((result?.result === "preserved" ? t("输入框已有草稿") : t("会话输入框未就绪")) + (copied ? t("，内容已复制") : t("，请手动复制")), copied ? "info" : "error");
      }
    } catch {
      // The host may reject after navigation. Never change the clipboard on
      // an uncertain receipt; the original answer remains available to copy.
      if (current()) pushToast(t("未能确认草稿放置") + t("，请手动复制"), "error");
    } finally {
      if (handoff.current === intent) { handoff.current = null; setSaving(""); }
    }
  };
  const projects = projectOptions?.filter(p => !p.archived) || [];
  const destination = turn => chatTaskIntents.get(turn)?.target || chatTaskDestinations.get(turn) ||
    turn.replayScope?.destination || (workspaceId ? { workspaceId } : thread.scope);
  const missingTarget = turn => {
    if (!board || chatTaskIntents.has(turn) || chatTaskSaves.has(turn)) return false;
    const target = destination(turn);
    return (target.projectId && !projects.some(p => p.id === target.projectId)) ||
      (target.workspaceId && board.workspaces && !board.workspaces.some(w => w.id === target.workspaceId));
  };
  const targetName = turn => {
    const target = destination(turn);
    return target.projectId || target.workspaceId ? chatScopeName(target, board) : t("未归属项目");
  };
  const saveTask = async (turn, plan) => {
    if (!canSave || missingTarget(turn) || chatTaskSaves.has(turn) || !store.get().turns.includes(turn) || (plan.truncated && !plan.notes)) return;
    chatTaskSaves.set(turn, "pending");
    patchChat({});
    setSaving("task");
    try {
      const title = clip(turn.input.split("\n").find((line) => line.trim())?.trim() || t("快聊记录"), 80);
      // Uncertain retries must use the identical destination and request ID,
      // even when the original project is no longer selectable.
      let entry = chatTaskIntents.get(turn);
      if (!entry) {
        const target = destination(turn);
        entry = { slot: { current: null }, target, draft: { title, status: "backlog", notes: plan.notes,
          ...(target.projectId ? { projectId: target.projectId } : {}), ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}) } };
        chatTaskIntents.set(turn, entry);
      }
      const { data: task } = await createManualCard(entry.slot, entry.draft, board);
      // Pin the confirmed destination, including an explicit reassignment.
      // Older hosts may omit these fields. A returned null means unassigned.
      const projectId = task.projectId === undefined ? entry.target.projectId : task.projectId;
      const workspaceId = task.workspaceId === undefined ? entry.target.workspaceId : task.workspaceId;
      const projectName = task.projectName || board.projects?.find(p => p.id === projectId)?.name ||
        (projectId === entry.target.projectId && entry.target.projectName);
      const workspaceTitle = task.workspaceTitle || board.workspaces?.find(w => w.id === workspaceId)?.title ||
        (workspaceId === entry.target.workspaceId && entry.target.workspaceTitle);
      chatTaskReceipts.set(turn, { id: task.id, createdAt: task.createdAt,
        destination: projectId ? projectName || t("原项目") : workspaceId ? workspaceTitle || t("工作区") : t("未归属项目") });
      chatTaskIntents.delete(turn);
      chatTaskSaves.set(turn, "saved");
      setTaskPreview(null);
      if (plan.truncated) outputRef.current?.focus({ preventScroll: true });
      pushToast(plan.truncated ? t("摘录已存为待办任务「{0}」", [title]) : t("已存为待办任务「{0}」", [title]), "info");
    } catch (cause) {
      chatTaskSaves.delete(turn);
      if (!chatTaskIntents.get(turn)?.slot.current?.uncertain) chatTaskIntents.delete(turn);
      if (cause.code === "invalid-input") void refreshRoute();
      pushToast(t("保存失败：{0}", [cause.message]), "error");
    } finally {
      setSaving("");
      patchChat({});
    }
  };
  const toTask = (turn, trigger) => {
    if (!canSave || missingTarget(turn) || chatTaskSaves.has(turn)) return;
    const plan = chatTaskNote(turn.answer);
    if (!plan.truncated) return saveTask(turn, plan);
    taskTrigger.current = trigger;
    setTaskPreview({ turn, plan });
  };
  const openSaved = async (turn) => {
    const receipt = chatTaskReceipts.get(turn);
    const ticket = {};
    handoff.current = ticket;
    setSaving("open");
    try {
      const current = await onRefreshRoute();
      if (handoff.current !== ticket) return;
      if (!current?.tasks?.some(task => sameTaskChoice(receipt, task)) ||
          !(seed?.onOpenTask ? seed.onOpenTask(receipt) : host?.openTask?.(receipt.id, null, receipt))) {
        pushToast(t("未能打开刚保存的任务，请刷新看板后核对。"), "error");
        return;
      }
      close();
    } catch {
      if (handoff.current === ticket) pushToast(t("未能打开刚保存的任务，请刷新看板后核对。"), "error");
    } finally {
      if (handoff.current === ticket) { handoff.current = null; setSaving(""); }
    }
  };
  const cancelPreview = () => {
    setTaskPreview(null);
    taskTrigger.current?.focus({ preventScroll: true });
  };

  const currentModel = selectedRoute ? modelLabel(route.provider, route.model) : route ? selectedModelLabel(route) : t("待确认模型");
  const lastModelTurn = turns.findLast?.((turn) => turn.model);
  const newModel = mode === "ask" && lastModelTurn && route?.ok &&
    (lastModelTurn.provider !== route.provider || lastModelTurn.model !== route.model);
  const copyCode = (code) => copyWithToast(code, t("代码"), pushToast);
  const question = (turn) => h("div", { className: "sk-chat-question" },
    turn.mode && turn.mode !== "ask" ? h("span", { className: "sk-chat-tag" }, CHAT_MODES[turn.mode]?.label) : null,
    turn.reference ? h("span", { className: "sk-chat-tag", title: t("参考：{0}", [turn.reference]) }, t("带参考")) : null,
    h("p", { className: "sk-preserve-lines" }, turn.input));
  const turnNode = (turn, index) => busy && attempt?.replaces === index ? null : h("article", { className: "sk-chat-turn", tabIndex: -1, key: index },
    question(turn),
    h("div", { className: "sk-chat-answer", "aria-label": t("模型回答") }, h(ChatSavedAnswer, { text: turn.answer, onCopyCode: copyCode })),
    h("div", { className: "sk-chat-turn-meta" },
      h("span", { title: modelLabel(turn.provider, turn.model) }, [modelNameOf(turn.provider, turn.model), turn.stopped ? t("已停止") : ""].filter(Boolean).join(" · ")),
      h("span", { className: "sk-chat-actions" },
        h("button", { className: "sk-text", type: "button", onClick: () => copyWithToast(turn.answer, t("回答"), pushToast) }, t("复制")),
        host?.placeDraft ? h("button", { className: "sk-text", type: "button", disabled: Boolean(saving),
          title: t("把这段内容放入当前会话的输入框，由你确认后发送"), onClick: () => toSession(turn.answer) }, t("放入会话")) : null,
        h("button", { className: "sk-text", type: "button", disabled: !canSave || !!missingTarget(turn) || Boolean(saving) || chatTaskSaves.has(turn), title: t("新建一张待办任务，问题作标题，回答存入备注"),
          "aria-expanded": turn.answer.length > CHAT_TASK_NOTE_LIMIT ? taskPreview?.turn === turn && chatTaskSaves.get(turn) !== "saved" : undefined,
          onClick: (event) => toTask(turn, event.currentTarget) }, chatTaskSaves.get(turn) === "saved" ? t("已保存") : t("存为任务")),
        chatTaskReceipts.has(turn) ? h("button", { className: "sk-text", type: "button", disabled: Boolean(saving) || expired,
          onClick: () => openSaved(turn) }, t("打开任务")) : null,
        index === turns.length - 1 && !busy ? h("button", { className: "sk-text", type: "button",
          disabled: taskPreview?.turn === turn || chatTaskSaves.get(turn) === "pending",
          onClick: () => send(null, { input: turn.input, mode: turn.mode, index, scope: turn.replayScope }) }, t("重新生成")) : null)),
    (missingTarget(turn) || (chatTaskDestinations.has(turn) && !chatTaskIntents.has(turn) && !chatTaskSaves.has(turn))) ?
      h("label", { className: "sk-field" }, missingTarget(turn) ? t("原项目已不可用。请选择其他项目，或选择“未归属”。") : t("保存到项目"),
      h("select", { className: "sk-select", "aria-label": t("保存到项目"), disabled: !canSave,
        value: missingTarget(turn) ? "" : destination(turn).projectId || "none", onChange: event => {
        if (!canSave || chatTaskIntents.has(turn) || chatTaskSaves.has(turn)) return;
        const project = projects.find(p => p.id === event.target.value);
        if (!project && event.target.value !== "none") return;
        chatTaskDestinations.set(turn, project ? { projectId: project.id, projectName: project.name, workspaceId: project.workspaceId } : {});
        patchChat({});
      } }, h("option", { value: "", disabled: true }, t("请选择项目")), h("option", { value: "none" }, t("未归属")),
      projects.map(p => h("option", { key: p.id, value: p.id }, p.displayName || p.name)))) :
      chatTaskReceipts.has(turn) ? h("div", { className: "sk-chat-destination", role: "status" },
        t("已添加到「{0}」", [chatTaskReceipts.get(turn).destination])) :
      board ? h("div", { className: "sk-chat-destination" }, t("保存到：{0}", [targetName(turn)])) : null,
    taskPreview?.turn === turn && chatTaskSaves.get(turn) !== "saved" ? h(ChatTaskSavePreview, {
      notes: taskPreview.plan.notes, answer: turn.answer, pending: Boolean(saving) || chatTaskSaves.has(turn),
      blocked: !canSave || !!missingTarget(turn), pushToast,
      onConfirm: () => saveTask(turn, taskPreview.plan), onCancel: cancelPreview,
    }) : null);
  const empty = !turns.length && !attempt;
  const available = [...chatThreads.values()].filter(item => {
    const state = item.store.get();
    return item === thread || item === initialThread || item.key === "global" || state.input || state.reference || state.turns.length;
  });
  const rounds = mode === "ask" ? chatContext(turns, route)?.turns.length || 0 : 0;
  return h("div", { className: "sk-modal-mask", "data-window-drag-exclude": "", inert: inertProp(modelOpen), onMouseDown: (event) => event.target === event.currentTarget && close() },
    h("form", { className: "sk-modal sk-chat-modal", ref: dialogRef, role: "dialog", "aria-modal": modelOpen ? undefined : "true", "aria-labelledby": titleId, onSubmit: send },
      h("header", { className: "sk-chat-head" },
        h("h3", { id: titleId }, h(Icon, { name: "chat", size: 15 }), t("快聊")),
        h("button", { className: "sk-btn sk-model-button", type: "button", onClick: onModel, disabled: !canChooseModel, "aria-label": t("切换模型"),
          title: route?.message || modelLabel(route?.provider, route?.model) || currentModel },
          h(Icon, { name: "spark", size: 14 }), h("span", null, currentModel)),
        turns.length || attempt ? h("button", { className: "sk-btn ghost", type: "button", onClick: reset, title: t("清空当前记录，开始新对话") }, t("新对话")) : null,
        h("button", { className: "sk-btn ghost icon", type: "button", "aria-label": t("关闭快聊"), title: t("关闭（Esc）· 记录保留到刷新窗口"), onClick: close },
          h(Icon, { name: "close", size: 14 }))),
      h("div", { className: "sk-chat-scope" },
        available.length > 1 ? h("select", { className: "sk-select", "aria-label": t("切换快聊"), value: thread.key,
          disabled: busy || !!saving || !!taskPreview, onChange: event => {
            const next = available.find(item => item.key === event.target.value);
            if (!next || next === thread || busy || saving || taskPreview) return;
            setTurnLimit(CHAT_TURN_PAGE);
            followOutput.current = true;
            setAttempt(null);
            setReplayWarning("");
            setThread(next);
          } }, available.map(item => h("option", { key: item.key, value: item.key }, chatScopeName(item.scope, board)))) :
          h("span", null, chatScopeName(thread.scope, board)),
        h("span", { role: "status" }, rounds ? t("会带入 {0} 轮问答", [rounds]) : t("不带入之前的问答")),
        board && !canSave ? h(WriteNotice, { reason: writeBlock, retry: !expired && refreshRoute }) : null),
      h("div", { className: "sk-chat-modes", role: "group", "aria-label": t("快聊模式") },
        Object.entries(CHAT_MODES).map(([id, item]) => h("button", { key: id, type: "button", className: "sk-chip", "aria-pressed": mode === id,
          disabled: busy, title: item.hint, onClick: () => changeMode(id) }, item.label))),
      !selectedRoute ? h("p", { className: "sk-note-tiny", role: "status" },
        route?.message || t("尚未确认接收内容的模型。可以继续编辑，确认模型后再发送。"),
        onRefreshRoute && !routeLoading ? h("button", { className: "sk-text", type: "button", onClick: refreshRoute }, t("重新读取模型")) : null) : null,
      h("div", { className: "sk-chat-thread", tabIndex: 0, ref: outputRef, "aria-label": t("快聊记录"),
        onScroll: (event) => {
          const node = event.currentTarget;
          followOutput.current = node.scrollHeight - node.clientHeight - node.scrollTop < 32;
        } },
        empty ? h("div", { className: "sk-chat-empty" },
          h("p", { className: "sk-chat-empty-title" }, meta.hint),
          h("p", null, t("内容会发送给当前模型；记录只保存在本窗口内存中，刷新或点「新对话」即清空。")),
          h("div", { className: "sk-chat-starters" },
            h("button", { type: "button", className: "sk-chip", onClick: () => changeMode("prompt") }, t("把想法写成任务提示词")),
            h("button", { type: "button", className: "sk-chip", onClick: () => changeMode("explain") }, t("解释一段报错")),
            h("button", { type: "button", className: "sk-chip", onClick: () => changeMode("summarize") }, t("总结一段内容")),
            h("button", { type: "button", className: "sk-chip", onClick: () => changeMode("translate-zh") }, t("翻译成中文")))) : null,
        hiddenTurns > 0 && h("button", { type: "button", className: "sk-btn sk-chat-earlier", onClick: () => {
          followOutput.current = false;
          reveal.current = true;
          setTurnLimit(limit => limit + CHAT_TURN_PAGE);
        } }, t("查看更早的 {0} 轮（还有 {1} 轮）", [Math.min(CHAT_TURN_PAGE, hiddenTurns), hiddenTurns])),
        turns.slice(hiddenTurns).map((turn, i) => turnNode(turn, hiddenTurns + i)),
        attempt ? h("article", { className: "sk-chat-turn is-live" },
          question(attempt),
          attempt.answer ? h("div", { className: "sk-chat-answer", "aria-label": t("模型回答") }, h(MarkdownLite, { text: attempt.answer, onCopyCode: copyCode })) : null,
          attempt.status ? h("div", { className: "sk-chat-status", role: "status" },
            [attempt.status, modelNameOf(attempt.provider, attempt.model)].filter(Boolean).join(" · ")) : null,
          attempt.error ? h("p", { role: "alert", className: "sk-error-detail" }, attempt.error) : null,
          attempt.retry && !busy ? h("div", { className: "sk-chat-turn-meta" }, h("span", null, t("输入已保留")),
            h("button", { className: "sk-text", type: "button", onClick: () => send(null, attempt.retry) }, t("重试"))) : null) : null),
      replayWarning || routeBlocked ? h("p", { className: "sk-error-detail", role: "alert" }, replayWarning || t("模型已变更，未发送。请确认当前模型后再发送。"),
        routeBlocked && onRefreshRoute ? h("button", { className: "sk-text", type: "button", onClick: refreshRoute }, t("重新读取模型")) : null) : null,
      newModel ? h("p", { className: "sub" }, t("已换模型：新问题从新一轮开始，之前的回答仍可查看。")) : null,
      reference ? h("div", { className: "sk-chat-reference" },
        h(Icon, { name: "file", size: 12 }),
        h("span", { title: reference.text }, t("参考任务：{0}", [reference.title])),
        mode === "ask" ? h("span", { className: "sk-chat-reference-note" }, t("随问题发送给模型")) : h("span", { className: "sk-chat-reference-note" }, t("仅问答模式使用")),
        h("button", { type: "button", className: "sk-text", "aria-label": t("移除参考任务"), onClick: () => patchChat({ reference: null }) }, t("移除"))) : null,
      h("div", { className: "sk-chat-composer" },
        h("textarea", { className: "sk-textarea", ref: inputRef, "data-sk-initial-focus": true, "aria-label": t("{0}输入", [meta.label]),
          rows: Math.min(8, Math.max(2, input.split("\n").length)), maxLength: CHAT_INPUT_LIMIT,
          placeholder: mode === "ask" && turns.length ? t("继续追问…（Enter 发送）") : meta.placeholder, value: input, readOnly: busy,
          onChange: (event) => patchChat({ input: event.target.value }),
          onKeyDown: (event) => {
            if (event.key !== "Enter" || isComposingKey(event) || event.shiftKey || event.altKey) return;
            send(event);
          } }),
        busy
          ? h("button", { key: "stop", className: "sk-btn", type: "button", onClick: stop }, h(Icon, { name: "stop", size: 13 }), t("停止"))
          : h("button", { key: "send", className: "sk-btn primary", type: "submit", disabled: !input.trim() || !selectedRoute || routeBlocked,
              title: t("发送（Enter）") }, h(Icon, { name: "send", size: 13 }), t("发送"))),
      h("p", { className: "sk-chat-foot" }, t("Enter 发送 · Shift + Enter 换行 · Esc 关闭"),
        input.length > CHAT_INPUT_LIMIT * 0.8 ? h("span", null, ` · ${input.length}/${CHAT_INPUT_LIMIT}`) : null)));
}

/** 由浮层承载的快聊：会话页头菜单与悬浮看板不依赖任何一块已打开的看板即可使用。 */
function OverlayChat({ host }) {
  const request = useStore(overlayChatStore);
  React.useEffect(() => {
    overlayHosts += 1;
    return () => { overlayHosts -= 1; };
  }, []);
  return request ? h(OverlayChatHost, { key: request.token, host, request }) : null;
}

function OverlayChatHost({ host, request }) {
  const { data, reload, setData, loading, connectionExpired, error } = useBoardData();
  const [toasts, pushToast] = useToasts();
  const [modelOpen, setModelOpen] = React.useState(false);
  const modelTrigger = React.useRef(null);
  const root = React.useRef(null);
  const topLayer = useTopLayerPopover(root, true);
  const sessionId = request.sessionId || host.currentSession?.() || null;
  return h("div", { ref: root, className: "sk-overlay-host", onClickCapture: focusClickedButton, popover: topLayer ? "manual" : undefined },
    h(QuickChat, { board: data, projectOptions: labeledProjects(data?.projects || []), route: data?.aiRoute, modelOpen: modelOpen && Boolean(data), canChooseModel: Boolean(data), routeLoading: loading,
      onRefreshRoute: () => reload(true), host, sessionId, seed: request, pushToast, expired: connectionExpired, readError: error,
      workspaceId: quickCapturePayload("", data?.tasks || [], sessionId).workspaceId,
      onModel: (event) => { modelTrigger.current = event.currentTarget; setModelOpen(true); },
      onClose: () => overlayChatStore.set(null) }),
    modelOpen && data ? h(ModelModal, { settings: data.settings || {}, writeBlock: boardWriteBlock(data, connectionExpired, error),
      onRetryWrite: connectionExpired ? null : () => reload(true), returnFocus: modelTrigger, onRefresh: () => reload(true), onClose: () => setModelOpen(false),
      onSave: ({ settings, aiRoute }) => {
        setData((current) => current ? { ...current, settings, aiRoute } : current);
        setModelOpen(false);
        pushToast(t("已切换模型"), "info");
        void reload(true);
      } }) : null,
    h("div", { className: "sk-toasts", role: "status", "aria-live": "polite", "aria-atomic": "false" },
      toasts.map(toast => h(ToastNotice, { key: toast.id, toast }))));
}
