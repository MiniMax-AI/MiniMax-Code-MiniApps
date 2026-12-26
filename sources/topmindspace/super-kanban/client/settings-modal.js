/**
 * DSH 模型选择，按提供方分组。
 * 模型目录只读 DSH；第三方模型与凭证在「DSH 设置 → 模型」配置，看板不保存凭证。
 */
function AiModelBlock({ draft, set, catalog, saving }) {
  const selectId = React.useId();
  const data = catalog.data;
  const models = (data && data.models) || [];
  const groups = (data && data.groups) || [];
  const current = aiModelRef(draft);
  const found = current
    ? models.some((item) => item.provider === current.provider && item.id === current.model)
    : true;
  const busy = catalog.status === "loading" || catalog.status === "refreshing";
  // 刷新期间不 disabled（disabled 会让焦点掉出弹窗），用 aria-busy + 内部去重防重复请求。
  const refreshDisabled = saving || catalog.status === "loading";
  const note = catalogNote(catalog, current);
  const effectiveProvider = current ? current.provider : data && data.default ? data.default.provider : "";
  const thirdParty = isThirdPartyProvider(effectiveProvider);
  const guideText = thirdParty
    ? t("AI 请求会发给「{0}」模型服务商。模型与凭证在「DSH 设置 → 模型」中管理。", [providerLabel(effectiveProvider)])
    : t("第三方模型与 API Key 在「DSH 设置 → 模型」中配置；看板只读取已配置的模型，不保存凭证。");

  const options = [h("option", { key: "follow", value: "" }, t("跟随 DSH 默认"))];
  if (current && !found) {
    options.push(
      h(
        "optgroup",
        { key: "saved", label: t("已保存") },
        h("option", { value: aiModelValue(current) }, t("{0}（目录中未找到）", [modelLabel(current.provider, current.model)])),
      ),
    );
  }
  for (const group of groups) {
    options.push(
      h(
        "optgroup",
        { key: group.provider.id, label: group.provider.name || group.provider.id },
        group.models.map((model) =>
          h(
            "option",
            { key: group.provider.id + "\u0000" + model.id, value: aiModelValue({ provider: group.provider.id, model: model.id }) },
            model.name || model.id,
          ),
        ),
      ),
    );
  }

  return h(
    "div",
    { className: "sk-settings-block" },
    h(
      "div",
      { className: "sk-settings-block-head" },
      h(
        "div",
        { className: "label" },
        h("label", { className: "sk-sr-only", htmlFor: selectId }, t("模型")),
        h("span", null, t("用于之后的扫描、重新分析、润色和快聊。")),
      ),
      catalog.status === "unavailable"
        ? null
        : h(
            "button",
            {
              type: "button",
              className: cx("sk-iconbtn-v3 sk-model-refresh", catalog.status === "refreshing" && "is-busy"),
              title: t("刷新模型目录"),
              "aria-label": t("刷新模型目录"),
              "aria-busy": busy ? "true" : undefined,
              disabled: refreshDisabled,
              onClick: catalog.refresh,
            },
            h(Icon, { name: "refresh", size: 14 }),
          ),
    ),
    h(
      "div",
      { className: "sk-settings-controls sk-model-controls" },
      h(
        "select",
        {
          id: selectId,
          className: "sk-select sk-model-select",
          "aria-describedby": `${selectId}-desc ${selectId}-guide`,
          title: current ? modelLabel(current.provider, current.model) : t("跟随 DSH 默认"),
          value: aiModelValue(current),
          disabled: saving,
          "data-sk-initial-focus": true,
          onChange: (event) => {
            const next = parseAiModelValue(event.target.value);
            // 一次 set 两个字段，避免出现「只有 provider / 只有 model」的混合态。
            set(next ? { aiProvider: next.provider, aiModel: next.model } : { aiProvider: "", aiModel: "" });
          },
        },
        options,
      ),
      h(Icon, { name: "chevronDown", size: 12, className: "sk-ws-caret" }),
    ),
    h(
      "p",
      { id: `${selectId}-desc`, className: cx("sk-catalog-note", note.warn && "is-warn") },
      note.text,
      // S2：文本按钮之间加可见分隔符，避免读屏/复制时连成「…改为跟随默认重试」。
      note.followDefault
        ? h(
            React.Fragment,
            null,
            h("span", { className: "sk-catalog-sep", "aria-hidden": "true" }, " · "),
            h("button", { type: "button", className: "sk-text", disabled: saving, onClick: () => set({ aiProvider: "", aiModel: "" }) }, t("改为跟随默认")),
          )
        : null,
      note.retry
        ? h(
            React.Fragment,
            null,
            h("span", { className: "sk-catalog-sep", "aria-hidden": "true" }, " · "),
            h("button", { type: "button", className: "sk-text", onClick: catalog.refresh }, t("重试")),
          )
        : null,
    ),
    h("p", { id: `${selectId}-guide`, className: cx("sk-catalog-note", thirdParty && "is-warn") }, guideText),
    h(
      "span",
      { role: "status", "aria-live": "polite", className: "sk-sr-only" },
      catalog.announce || "",
    ),
  );
}

function ModelModal({ settings, writeBlock, onRetryWrite, onClose, onSave, onRefresh, returnFocus }) {
  const current = aiModelValue(aiModelRef(settings));
  // A pristine picker follows the live route. A deliberate edit owns both
  // halves and remembers only the route the user actually reviewed.
  const [edit, setEdit] = React.useState(null);
  const [rejected, setRejected] = React.useState(null);
  const [saving, setSaving] = React.useState(false);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState("");
  const pending = React.useRef(false), reading = React.useRef(false);
  const live = React.useRef(null);
  const dialogRef = React.useRef(null);
  const titleId = React.useId();
  const catalog = useAiCatalog();
  const changed = Boolean(edit && edit.choice !== current);
  const conflict = changed && edit.base !== current;
  const stale = rejected !== null && rejected === current;
  const pair = (value) => parseAiModelValue(value) || { provider: "", model: "" };
  const label = (value) => { const p = pair(value); return p.model ? modelLabel(p.provider, p.model) : t("跟随 DSH 默认"); };
  const chosen = pair(changed ? edit.choice : current);
  React.useLayoutEffect(() => {
    live.current = { current, edit, stale };
    if (edit && !changed) setEdit(null); // Another window already applied this choice.
    if (rejected !== null && !stale) setRejected(null);
  }, [current, edit, changed, rejected, stale]);
  const close = () => { if (!pending.current) onClose(); };
  useDialogFocus(dialogRef, close, returnFocus);
  useBodyScrollLock(dialogRef);
  const pick = (draft) => {
    if (pending.current) return;
    const choice = aiModelValue(aiModelRef(draft));
    setEdit(choice === current ? null : { base: edit?.base ?? current, choice });
    setError("");
  };
  const refresh = async (explicit = false) => {
    if (reading.current) return;
    reading.current = true; setRefreshing(true);
    try {
      const snapshot = await onRefresh();
      // A fresh read can also show an intervening change was reverted. Never
      // repeat a write here: retry/apply is always a separate user action.
      if (explicit && snapshot?.settings) setRejected(null);
    } catch (cause) { setError(cause.message); }
    finally { reading.current = false; setRefreshing(false); }
  };
  const resolve = (keep) => {
    if (pending.current || stale || !conflict || live.current.current !== current || live.current.edit !== edit) return;
    dialogRef.current?.querySelector("[data-sk-initial-focus]")?.focus();
    setEdit(keep ? { base: current, choice: edit.choice } : null);
    setError("");
  };
  const save = async (event) => {
    event.preventDefault();
    if (writeBlock || !changed || conflict || stale || pending.current || live.current.current !== current ||
        live.current.edit !== edit || live.current.stale) return;
    pending.current = true; setSaving(true); setError("");
    try {
      const { data } = await command("settings.model", { ...chosen, expectedRoute: pair(edit.base) });
      await onSave(data);
    } catch (cause) {
      if (cause.code === "revision-conflict") {
        setRejected(current);
        await refresh();
      } else setError(cause.message);
    } finally { pending.current = false; setSaving(false); }
  };
  return h("div", { className: "sk-modal-mask", "data-window-drag-exclude": "", onMouseDown: (event) => event.target === event.currentTarget && close() },
    h("form", { className: "sk-modal sk-model-modal", ref: dialogRef, role: "dialog", "aria-modal": "true", "aria-labelledby": titleId, onSubmit: save },
      h("h3", { id: titleId }, h(Icon, { name: "spark", size: 15 }), t("选择模型")),
      writeBlock && h(WriteNotice, { reason: writeBlock, retry: onRetryWrite }),
      h("div", { className: "sk-modal-body" },
        h(AiModelBlock, { draft: { aiProvider: chosen.provider, aiModel: chosen.model }, set: pick, catalog, saving }),
        stale ? h("div", { className: "sk-edit-conflict", role: "status" },
          h("span", null, t("模型选择已更新。请先刷新，刚才的修改没有保存。")),
          h("div", { className: "sk-inline-actions" }, h("button", { type: "button", className: "sk-btn", disabled: refreshing,
            onClick: () => refresh(true) }, t("刷新模型设置")))) : null,
        conflict ? h("div", { className: "sk-edit-conflict", role: "status" },
          h("span", null, t("模型选择已在其他窗口更新。当前：{0}；你的选择：{1}。", [label(current), label(edit.choice)])),
          h("div", { className: "sk-inline-actions" },
            h("button", { type: "button", className: "sk-btn", disabled: saving, onClick: () => resolve(false) }, t("采用当前模型")),
            h("button", { type: "button", className: "sk-btn", disabled: saving, onClick: () => resolve(true) }, t("保留我的选择")))) : null,
        error ? h("p", { role: "alert", className: "sk-error-detail" }, error) : null),
      h("div", { className: "sk-modal-foot" },
        h("button", { className: "sk-btn ghost", type: "button", disabled: saving, onClick: close }, t("取消")),
        h("button", { className: "sk-btn primary", type: "submit", disabled: !!writeBlock || !changed || conflict || stale || saving }, saving ? t("保存中…") : t("应用模型")))));
}

function settingsChanges(baseline, next, latest = baseline) {
  const { excludeWorkspaces: before, ...original } = baseline;
  const { excludeWorkspaces: after, ...draft } = next;
  const patch = Object.fromEntries(Object.keys(draft).filter((key) => draft[key] !== original[key] && draft[key] !== latest[key])
    .map((key) => [key, draft[key]]));
  const previous = new Set(before);
  const selected = new Set(after), applied = new Set(latest.excludeWorkspaces);
  const workspaceChanges = [...new Set([...previous, ...selected])]
    .filter((id) => selected.has(id) !== previous.has(id) && selected.has(id) !== applied.has(id))
    .map((id) => ({ id, excluded: selected.has(id) }));
  return { patch, workspaceChanges };
}

function settingsFormValues(settings) {
    return {
      aiEnabled: settings.aiEnabled === true,
      autoScan: settings.autoScan !== false,
      jobReceipts: settings.jobReceipts === true,
      scanIntervalSeconds: settings.scanIntervalSeconds || 120,
      initialDays: settings.initialDays || DEFAULT_INITIAL_DAYS,
      // 新字段一律用 ?? 初始化（禁止 || 回退，否则 0 / "auto" 会被误判）。
      aiBudgetMode: settings.aiBudgetMode ?? AI_BUDGET_MODE_DEFAULT,
      maxAiCallsPerScan: settings.maxAiCallsPerScan ?? AI_MAX_CALLS_DEFAULT,
      dailyAiCallLimit: settings.dailyAiCallLimit || 150,
      excludeWorkspaces: Array.isArray(settings.excludeWorkspaces) ? settings.excludeWorkspaces.slice() : [],
    };
}

function settingsPrefChanges(before, next, latest) {
  // Summary order is canonicalized by normalizePrefs; rechecking the same
  // boxes in a different order is not an unsaved preference.
  const same = (a, b) => Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((id) => b.includes(id)) : Object.is(a, b);
  return Object.fromEntries(Object.entries(next).filter(([key, value]) =>
    !same(value, before[key]) && !same(value, latest[key])));
}

// Short, stable choices can sit side by side; longer or custom lists keep a native picker.
function settingsChoice(label, value, options, onChange, roomy = false) {
  if (roomy && options.length <= 4) return h("div", { className: "sk-setting-choice", "data-sk-reflow": "" },
    h("span", null, label), h(OptionPills, { label, value, options, onChange, segmented: true, compact: true }));
  return h("div", { className: "sk-setting-choice", "data-sk-reflow": "" },
    h("span", null, label), h("select", { className: "sk-select", "aria-label": label, value,
      onChange: event => onChange(event.target.value) },
    options.map(option => h("option", { key: option.value, value: option.value }, option.label))));
}

// An in-flow disclosure works with the keyboard, touch and screen readers; no hover dependency.
function settingsHelp(label, ...notes) {
  return h("details", { className: "sk-settings-help" },
    h("summary", null, h("span", { className: "sk-settings-info", "aria-hidden": true }, "i"), label),
    h("div", null, notes.filter(Boolean).map((note, index) => h("p", { key: index }, note))));
}

function settingsModelState(route) {
  if (route?.ok !== false) return route?.model ? modelLabel(route.provider, route.model) : selectedModelLabel(route);
  // The host can have produced its message in a different language than this board surface.
  if (route.reason === "llm-unavailable") return t("DSH 模型服务不可用，请检查 DSH 的版本和模型设置。");
  if (route.reason === "no-default-model") return t("还没有默认模型。请选择一个模型。");
  if (route.reason === "provider-unavailable" && route.provider) return t("提供方 {0} 不可用。请更换模型或检查 DSH 设置。", [providerLabel(route.provider)]);
  return route.message || t("AI 模型不可用");
}

// The global entry lists saved board configuration; opening it never enumerates a tool's history.
function ExternalSourceScopes({ workspaces, projects, connections, initialScope, onManage }) {
  const returnScope = typeof initialScope === "string" ? initialScope : initialScope?.scope;
  const [choice, choose] = React.useState(returnScope || "");
  const [discovery, setDiscovery] = useProjectDiscovery();
  const options = [
    ...projects.filter(p => !p.archived).map(p => ({ scope: "project:" + p.id, name: p.name,
      type: t("项目"), directory: workspaces.find(w => w.id === p.workspaceId && w.included !== false)?.path || "" })),
    ...workspaces.filter(w => w.included !== false && w.path).map(w => ({ scope: "ws:" + w.id, name: w.title,
      type: t("工作目录"), directory: w.path })),
  ];
  const byScope = new Map(options.map(o => [o.scope, []]));
  for (const connection of connections) byScope.get(connection.scope)?.push(connection);
  const connected = options.filter(o => byScope.get(o.scope).length);
  const others = options.filter(o => !byScope.get(o.scope).length);
  // If an explicit destination disappears, never replace it with a different project.
  const selected = choice ? options.find(o => o.scope === choice) : connected[0] || others[0];
  const scoped = selected ? byScope.get(selected.scope) : [];
  const needsReview = c => Boolean(c.sync?.error || c.importConflict);
  const shown = [...scoped].sort((a,b) => Number(needsReview(b)) - Number(needsReview(a))).slice(0,3);
  // If a returning row has disappeared (including a recovered warning outside
  // the visible three), return to this scope's manager, never another binding.
  const returnRow = returnScope === selected?.scope && shown.find(c => c.tool === initialScope?.tool && c.directory === initialScope?.directory);
  const option = o => h("option", { key: o.scope, value: o.scope }, o.name + " · " + o.type);
  return h("details", { className: "sk-settings-group sk-source-scopes", open: initialScope ? true : undefined },
    h("summary", null, t("外部工具连接")),
    h("div", { className: "sk-settings-group-body" },
      h("p", { className: "sk-settings-hint" }, t("工作目录是会话的来源。项目可以归集不同目录的任务。选择范围只查看设置。")),
      options.length ? h("label", { className: "sk-setting-choice" },
        h("span", null, t("管理范围")), h("select", { className: "sk-select", value: selected?.scope || "", onChange: e => choose(e.target.value) },
          !selected ? h("option", { value: "", disabled: true }, t("请选择归入的项目")) : null,
          connected.length ? h("optgroup", { label: t("已有连接") }, connected.map(option)) : null,
          others.length ? h("optgroup", { label: t("尚未连接") }, others.map(option)) : null)) : null,
      selected ? h("div", { className: "sk-scope-summary", role: "group", "aria-label": t("已有连接") }, scoped.length ? h(React.Fragment, null, shown.map(c =>
        h("button", { type: "button", className: "sk-scope-connection", key: c.tool + ":" + c.directory, title: c.directory,
          "data-sk-initial-focus": c === returnRow ? true : undefined, onClick: () => onManage({ scope:selected.scope, name:selected.name, tool:c.tool, directory:c.directory,
            manageDirectory:c.directory, manage:true, fromSettings:true }) },
          h("span", null, h("strong", null, toolNameOf(c.tool)), " · ", sourceAutomationState(c)),
          h(Icon, { name:"chevron", size:12 }), h("small", { dir:"auto" }, c.directory),
          c.sync?.error ? h("small", { className:"sk-source-conn-err" }, sourceSyncFeedback(c)) : null)),
        scoped.length > 3 ? h("small", null, t("另有 {0} 个连接", [scoped.length - 3])) : null) : t("这个范围还没有连接工具。")) : null,
      h("div", { className: "sk-inline-actions" },
        selected ? h("button", { type: "button", className: "sk-btn", "data-sk-initial-focus": returnScope === selected.scope && !returnRow ? true : undefined,
          onClick: () => onManage({ scope: selected.scope, name: selected.name, directory: selected.directory, manage: true, fromSettings: true }) },
          t("管理连接")) : null,
        h("button", { type: "button", className: selected ? "sk-text" : "sk-btn", "data-sk-initial-focus": returnScope === "new" ? true : undefined,
          onClick: () => onManage({ scope: "new", fromSettings: true, returnScope: selected?.scope }) }, t("从工具导入项目"))),
      h("div", null, h("label", { className: "sk-settings-check" },
        h("input", { type: "checkbox", checked: discovery, onChange: e => setDiscovery(e.target.checked) }), t("自动发现同目录工具")),
        h("p", { className: "sk-settings-hint" }, t("立即生效，只提示本机候选工具，不会接入或建卡。")))));
}

function SettingsModal({ standalone, settings, writeBlock, onRetryWrite, route, initialAi = false, returnFocus, modelOpen, onModel, workspaces, projects = [], connections = [], initialSourceScope, prefs, usage, onPrefsChange, onClose, onSave, onRefresh, onMaintenance, onSources, pushToast }) {
  const liveSettings = settingsFormValues(settings);
  const [draft, setDraft] = React.useState(() => liveSettings);
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState("");
  const pendingSave = React.useRef(false);
  const originalSettings = React.useRef(draft);
  const originalPrefs = React.useRef(prefs);
  const [needsRead, setNeedsRead] = React.useState(false);
  const [reading, setReading] = React.useState(false);
  const pendingRead = React.useRef(false);
  // A pristine control should follow the host; retain deliberate edits and forked values.
  React.useLayoutEffect(() => {
    if (saving) return;
    const before = originalSettings.current, next = { ...draft }, base = { ...before };
    let changed = false;
    for (const key of Object.keys(liveSettings)) {
      if (key === "excludeWorkspaces" || before[key] === liveSettings[key]) continue;
      if (draft[key] === before[key] || draft[key] === liveSettings[key]) {
        base[key] = next[key] = liveSettings[key]; changed = true;
      }
    }
    if (JSON.stringify(before.excludeWorkspaces) !== JSON.stringify(liveSettings.excludeWorkspaces)) {
      const pending = settingsChanges(before, draft, liveSettings).workspaceChanges;
      const chosen = new Set(liveSettings.excludeWorkspaces);
      pending.forEach(({ id, excluded }) => excluded ? chosen.add(id) : chosen.delete(id));
      base.excludeWorkspaces = liveSettings.excludeWorkspaces; next.excludeWorkspaces = [...chosen]; changed = true;
    }
    if (changed) { originalSettings.current = base; setDraft(next); }
  }, [settings, saving]);
  const [entryDraft, setEntryDraft] = React.useState(() => prefs);
  const dialogRef = React.useRef(null);
  const roomy = useRoomyPanel(dialogRef);
  const titleId = React.useId();
  const [exitTo, setExitTo] = React.useState(null);
  const exitRef = React.useRef(null), keepRef = React.useRef(null), returnTo = React.useRef(null);
  const changes = settingsChanges(originalSettings.current, draft, liveSettings);
  const changedPrefs = settingsPrefChanges(originalPrefs.current, entryDraft, prefs);
  const writeSettings = Object.keys(changes.patch).length > 0 || changes.workspaceChanges.length > 0;
  const cannotWriteSettings = writeSettings && !!writeBlock;
  const writePrefs = Object.keys(changedPrefs).length > 0;
  const conflicts = Object.keys(changes.patch).filter(key => originalSettings.current[key] !== liveSettings[key]);
  const fieldLabels = { initialDays: t("活跃周期"), scanIntervalSeconds: t("扫描间隔"),
    dailyAiCallLimit: t("每日 AI 调用上限"), maxAiCallsPerScan: t("单次扫描 AI 调用上限"),
    aiBudgetMode: t("AI 预算模式"), autoScan: t("自动扫描"), aiEnabled: t("使用 AI 分析会话"), jobReceipts: t("后台作业") };
  const reviewHost = async () => {
    if (pendingRead.current) return;
    pendingRead.current = true; setReading(true);
    try { if ((await onRefresh?.())?.settings) setNeedsRead(false); }
    catch (cause) { setSaveError(t("保存失败：{0}", [cause.message])); }
    finally { pendingRead.current = false; setReading(false); }
  };
  const resolve = keep => {
    if (pendingSave.current || pendingRead.current || needsRead) return;
    const update = Object.fromEntries(conflicts.map(k => [k, liveSettings[k]]));
    originalSettings.current = { ...originalSettings.current, ...update };
    setDraft(value => keep ? { ...value } : { ...value, ...update }); setSaveError("");
  };
  const conflictBox = (needsRead || conflicts.length > 0) ? h("div", { className: "sk-edit-conflict", role: "status" },
    h("strong", null, t("其他窗口更改了看板设置")),
    needsRead ? h("button", { className: "sk-btn", type: "button", disabled: reading || saving, onClick: reviewHost }, t("刷新看板设置")) : null,
    conflicts.map(k => h("p", { key: k }, t("{0}：当前 {1}，你的选择 {2}", [fieldLabels[k], liveSettings[k], draft[k]]))),
    conflicts.length && !needsRead ? h("div", { className: "sk-inline-actions" },
      h("button", { type: "button", className: "sk-btn", disabled: saving || reading, onClick: () => resolve(false) }, t("采用当前设置")),
      h("button", { type: "button", className: "sk-btn", disabled: saving || reading, onClick: () => resolve(true) }, t("保留我的修改"))) : null) : null;
  const leave = (to) => to?.fromSettings ? onSources(to) : to === "maintenance" ? onMaintenance() : onClose();
  const keepEditing = () => {
    if (pendingSave.current) return;
    exitRef.current = null; setExitTo(null);
  };
  const requestExit = (to) => {
    if (pendingSave.current || modelOpen) return;
    if (exitRef.current) { keepEditing(); return; }
    if (!writeSettings && !writePrefs) { leave(to); return; }
    returnTo.current = dialogRef.current?.ownerDocument?.activeElement;
    exitRef.current = to; setExitTo(to);
  };
  React.useLayoutEffect(() => {
    if (saving) return;
    if (exitTo) keepRef.current?.focus();
    else if (returnTo.current) {
      if (dialogRef.current?.contains(returnTo.current)) returnTo.current.focus({ preventScroll: true });
      returnTo.current = null;
    }
  }, [exitTo, saving]);
  const close = () => requestExit("close");
  useDialogFocus(dialogRef, close, returnFocus);
  React.useEffect(() => {
    if (initialAi) {
      const heading = dialogRef.current?.querySelector("[data-sk-ai-settings]");
      heading?.focus({preventScroll:true}); heading?.scrollIntoView({block:"start"});
    }
  }, [initialAi]);
  useBodyScrollLock(dialogRef);
  const frozen = () => pendingSave.current || Boolean(exitRef.current);
  const set = (patch) => { if (!frozen()) setDraft((value) => ({ ...value, ...patch })); };
  const dailyLimit = liveSettings.dailyAiCallLimit;
  const dailyRemaining = usage ? Math.max(0, dailyLimit - usage.budgetUsed) : 0;
  // S1：禁止 || 回退（0 / 空串会被误判）；Host 钳制 5–150，非法值才用默认。
  const fixedLimitValue = Number(liveSettings.maxAiCallsPerScan);
  const fixedLimit = Number.isFinite(fixedLimitValue) ? fixedLimitValue : AI_MAX_CALLS_DEFAULT;
  const changeEntry = (patch) => { if (!frozen()) setEntryDraft((current) => ({ ...current, ...patch })); };
  const toggleWorkspace = (id) => {
    if (frozen()) return;
    setDraft((value) => {
      const set = new Set(value.excludeWorkspaces);
      if (set.has(id)) set.delete(id);
      else set.add(id);
      return { ...value, excludeWorkspaces: [...set] };
    });
  };
  const save = async (destination = null) => {
    if (cannotWriteSettings || pendingSave.current || needsRead || conflicts.length || exitRef.current !== destination) return;
    pendingSave.current = true;
    setSaving(true); setSaveError("");
    try {
      if (writeSettings) {
        const expectedFields = Object.fromEntries(Object.keys(changes.patch).map(k => [k, originalSettings.current[k]]));
        await command("settings.update", { ...changes, expectedFields });
        originalSettings.current = draft; // A later preference/transition failure must not replay this write.
      }
      if (writePrefs) {
        await onPrefsChange(changedPrefs);
        originalPrefs.current = entryDraft;
      }
      pushToast(t("设置已保存"), "info");
      await onSave(destination);
    } catch (cause) {
      if (cause.code === "revision-conflict") { setNeedsRead(true); await reviewHost(); }
      else setSaveError(t("保存失败：{0}", [cause.message]));
    } finally {
      pendingSave.current = false;
      setSaving(false);
    }
  };
  return h(
    "div",
    { className: "sk-modal-mask", "data-window-drag-exclude": "", inert: inertProp(modelOpen), onMouseDown: (event) => {
      if (event.target === event.currentTarget) { event.preventDefault(); close(); }
    } },
    h(
      "div",
      {
        className: "sk-modal sk-settings-panel",
        ref: dialogRef,
        role: "dialog",
        "aria-modal": modelOpen ? undefined : "true",
        "aria-labelledby": titleId,
      },
      h("h3", { id: titleId }, h(Icon, { name: "settings", size: 15 }), exitTo ? t("有未保存的设置") : t("看板设置")),
      cannotWriteSettings && h(WriteNotice, { reason: writeBlock, retry: onRetryWrite }),
      !exitTo && (conflictBox || saveError) ? h("div", { className: "sk-settings-feedback" },
        conflictBox, saveError ? h("p", { role: "alert", className: "sk-error-detail" }, saveError) : null) : null,
      h(
        "div",
        { className: "sk-modal-body", inert: inertProp(saving || Boolean(exitTo)), style: exitTo ? { display: "none" } : undefined },
        h("section", { className: "sk-settings-section", "aria-labelledby": titleId + "-scan" },
          h("h4", { id: titleId + "-scan" }, t("任务更新方式")),
          h("p", { className: "sk-settings-hint" }, t("保存设置后，自动扫描和 AI 分析对整个看板生效。")),
          h("div", { className: "sk-setting-line" }, h("div", null, h("b", null, t("自动扫描")),
            h("p", null, draft.autoScan ? t("在运行 DSH 的设备上读取近期会话，可能自动创建或更新任务。") : t("可手动创建任务，也可以随时从近期会话整理。"))),
            h("button", { type: "button", className: cx("sk-switch", draft.autoScan && "on"), role: "switch",
              "aria-label": t("自动扫描"), "aria-checked": draft.autoScan, onClick: () => set({ autoScan: !draft.autoScan }) }, h("i"))),
          draft.autoScan ? settingsChoice(t("扫描间隔"), draft.scanIntervalSeconds,
            [...new Set([60, 120, 300, 600, draft.scanIntervalSeconds])].sort((a, b) => a - b)
              .map(seconds => ({ value: seconds, label: seconds % 60 ? t("{0} 秒", [seconds]) : t("{0} 分钟", [seconds / 60]) })),
            value => set({ scanIntervalSeconds: Number(value) }), roomy) : null,
          settingsChoice(t("近期任务范围"), draft.initialDays,
            [...new Set([3, 7, 14, 30, 90, 180, 365, draft.initialDays])].sort((a, b) => a - b)
              .map(days => ({ value: days, label: t("最近 {0} 天", [days]) })), value => set({ initialDays: Number(value) })),
          h("details", { className: "sk-settings-group" },
            h("summary", null, draft.excludeWorkspaces.length ? t("扫描范围 · 已排除 {0} 个工作区", [draft.excludeWorkspaces.length]) : t("扫描范围")),
            h("div", { className: "sk-settings-group-body" },
              h("p", { className: "sk-settings-hint" }, t("近期视图和增量扫描使用此周期。旧任务保留在历史，会话更新后重新纳入。")),
              (workspaces || []).length ? h("div", { className: "sk-field" },
                h("span", { className: "sk-field-label", id: titleId + "-exclude" }, t("排除工作区")),
                h("div", { className: "sk-ws-pick", role: "group", "aria-labelledby": titleId + "-exclude" },
                  workspaces.map(workspace => h("button", { key: workspace.id, type: "button",
                    "aria-pressed": draft.excludeWorkspaces.includes(workspace.id),
                    className: cx("sk-chip", draft.excludeWorkspaces.includes(workspace.id) && "on"), title: workspace.path,
                    onClick: () => toggleWorkspace(workspace.id) },
                  draft.excludeWorkspaces.includes(workspace.id) ? t("已排除 · ") : "", workspace.title))))
                : h("p", { className: "sk-settings-hint" }, t("没有可选择的工作区。")),
              draft.autoScan ? h("p", { className: "sk-settings-hint" }, t("会话轮次结束时可提前更新，定时扫描补齐遗漏")) : null)),
          !standalone && typeof settings.jobReceipts === "boolean" && h("details", { className: "sk-settings-group" },
            h("summary", null, t("后台作业")),
            h("div", { className: "sk-settings-group-body" },
              h("label", { className: "sk-settings-check" },
                h("input", { type: "checkbox", checked: draft.jobReceipts, onChange: e => set({ jobReceipts: e.target.checked }) }),
                t("在任务详情显示作业回执")),
              h("p", { className: "sk-settings-hint" },
                t("需要本地工具导出 job-receipts.json。开启后，在关联 DSH 会话的任务菜单复制作业关联信息。看板只读回执，不派发或重试。"))))),
        onSources ? h(ExternalSourceScopes, { workspaces, projects, connections, initialScope: initialSourceScope, onManage: requestExit }) : null,
        h("section", { className: "sk-settings-section", "aria-labelledby": titleId + "-ai" },
          h("h4", { id: titleId + "-ai", tabIndex:-1, "data-sk-ai-settings":"" }, t("AI 与数据")),
          h("div", { className: "sk-setting-line" },
            h("div", null, h("b", null, t("使用 AI 分析会话")), h("p", { id: titleId + "-privacy" },
              t("开启后，所选模型会收到会话摘要，以及当前关联卡片的标题和状态（如有）。"),
              draft.aiEnabled ? " " + (draft.autoScan ? t("自动扫描也可调用模型；验收由你确认。") :
                t("仅在你发起扫描或重新分析时可调用；验收由你确认。")) : " " + t("关闭后，扫描只在运行 DSH 的设备上整理，不调用模型。快聊和润色仍会使用模型。"))),
            h("button", { type: "button", className: cx("sk-switch", draft.aiEnabled && "on"), role: "switch",
              "aria-checked": draft.aiEnabled, "aria-label": t("使用 AI 分析会话"), "aria-describedby": titleId + "-privacy",
              onClick: () => set({ aiEnabled: !draft.aiEnabled }) }, h("i"))),
          h("div", { className: "sk-setting-line" },
            h("div", null, h("b", null, t("模型")), h("p", { className: route?.ok === false && draft.aiEnabled ? "sk-setting-warn" : undefined }, settingsModelState(route)),
              h("p", null, t("在模型窗口中确认后立即生效。"))),
            h("button", { className: "sk-btn", type: "button", onClick: event => { if (!frozen()) onModel(event); } }, t("切换模型"))),
          settingsHelp(t("数据与隐私"), t("关闭 AI 分析时，扫描只使用本地规则。看板数据留在本机，模型和凭证由 DSH 管理。"),
            t("点击「AI 润色」会把当前草稿发给所选模型。")),
          draft.aiEnabled ? h("details", { className: "sk-settings-group" },
            h("summary", null,
              h("span", null, usage && dailyRemaining === 0 ? t("今日分析额度已用完") : t("分析额度和用量")),
              h("small", null, !usage ? t("暂时无法读取分析用量") : dailyRemaining === 0 ? t("本机午夜重置") : t("今日剩余 {0} 次", [dailyRemaining]))),
            h("div", { className: "sk-settings-group-body" },
              settingsChoice(t("每日分析额度"), draft.dailyAiCallLimit, withDailyAiCallOptions(draft.dailyAiCallLimit)
                .map(value => ({ value, label: DAILY_AI_CALL_OPTIONS.includes(value) ? t("{0} 次", [value]) : t("{0} 次（当前值）", [value]) })),
                value => set({ dailyAiCallLimit: Number(value) })),
              settingsChoice(t("单次扫描 AI 调用上限"), isAutoBudgetMode(draft.aiBudgetMode) ? "auto" : String(draft.maxAiCallsPerScan),
                [{ value: "auto", label: t("自动（推荐）") }, ...withAiCallOptions(draft.maxAiCallsPerScan)
                  .map(value => ({ value: String(value), label: t("固定 {0} 次", [value]) }))],
                value => set(value === "auto" ? { aiBudgetMode: "auto" } : { aiBudgetMode: "fixed", maxAiCallsPerScan: Number(value) })),
            usage
              ? h(
                  "div",
                  { className: "sk-usage" },
                  h(
                    "div",
                    { className: "sk-usage-row" },
                    h("span", null, t("今日分析预算 "), h("b", null, usage.budgetUsed), " / ", h("b", null, dailyLimit), t(" 次")),
                    h("span", { className: "sk-usage-rest" }, dailyRemaining === 1 ? t("剩余 1 次") : t("剩余 {0} 次", [dailyRemaining])),
                  ),
                  draft.dailyAiCallLimit !== dailyLimit ? h("div", { className: "sk-usage-note", role: "status" },
                    t("保存后，本地每日上限为 {0} 次；按今天的用量，还剩 {1} 次。", [draft.dailyAiCallLimit, Math.max(0, draft.dailyAiCallLimit - usage.budgetUsed)])) : null,
                  // 用量不足 / 耗尽只用安静的琥珀文字，不做彩色盒子或进度条。
                  dailyRemaining === 0
                    ? h("div", { className: "sk-usage-warn" }, t("看板的本地额度已用完。可调高并保存上限，或在本机午夜重置后再扫描；服务商额度另计。"))
                    : !isAutoBudgetMode(liveSettings.aiBudgetMode) && dailyRemaining < fixedLimit
                        ? h("div", { className: "sk-usage-warn" }, dailyRemaining === 1 ? t("今日剩余仅 1 次，本次最多 1 次") : t("今日剩余仅 {0} 次，本次最多 {1} 次", [dailyRemaining, dailyRemaining]))
                        : null,
                  settingsHelp(t("用量明细"),
                    [usage.calls === 1 ? t("成功分析 1 次") : t("成功分析 {0} 次", [usage.calls]), usage.attempts === 1 ? t("模型尝试 1 次") : t("模型尝试 {0} 次", [usage.attempts]), fmtTokens(usage.tokens) + " tokens"].join(" · "),
                    (usage.lastScan.calls === 1 ? t("上次扫描 1 次调用") : t("上次扫描 {0} 次调用", [usage.lastScan.calls])) + " · " + fmtTokens(usage.lastScan.tokens) + " tokens · " + fmtDuration(usage.lastScan.durationMs)),
                )
              : null,
              settingsHelp(t("额度说明"), t("每次分析占 1 个额度，失败也计入。模型重试可能产生多个请求，快聊由提供方另行计量。"),
                isAutoBudgetMode(draft.aiBudgetMode)
                  ? t("自动使用当日剩余额度，单次最多约 10 分钟；超出后剩余会话下次扫描继续")
                  : t("超出后本次其余会话用规则卡，下次扫描继续分析"),
                t("每日上限按本机日历日 0 点重置（今日 {0}）。首次全量扫描会话较多时可能需要几分钟；可随时取消，已完成部分会保留。", [usage?.date || t("今天")])))) : null),
        h("details", { className: "sk-settings-group" }, h("summary", null, t("提醒与外观")),
          h("div", { className: "sk-settings-group-body" },
            h("p", { className: "sk-settings-hint" }, t("保存设置后，仅更改此设备的显示方式。")),
            h("div", { className: "sk-settings-row is-stack" },
              h("div", { className: "label" }, h("b", null, t("会话页头默认打开方式"))),
              h(SurfacePicker, { value: entryDraft.surface, label: t("会话页头默认打开方式"),
                onChange: (surface) => changeEntry({ surface }) })),
            h("div", { className: "sk-settings-row" },
              h("div", { className: "label" }, h("b", null, t("悬浮入口"))),
              h("button", { type: "button", className: cx("sk-switch", entryDraft.floatEnabled && "on"), role: "switch", "aria-checked": entryDraft.floatEnabled,
                "aria-label": t("常驻悬浮入口"), onClick: () => changeEntry({ floatEnabled: !entryDraft.floatEnabled }) }, h("i"))),
            entryDraft.floatEnabled ? h(React.Fragment, null,
              h("div", { className: "sk-settings-row is-stack" },
                h("div", { className: "label" }, h("b", null, t("入口样式与位置"))),
                h("div", { className: "sk-inline-actions" },
                  h(OptionPills, {
                    label: t("悬浮样式"),
                    value: entryDraft.floatStyle,
                    segmented: true,
                    onChange: (floatStyle) => changeEntry({ floatStyle }),
                    options: Object.entries(FLOAT_STYLES).map(([key, label]) => ({ value: key, label })),
                  }),
                  h(OptionPills, {
                    label: t("悬浮位置"),
                    value: entryDraft.floatPosition,
                    segmented: true,
                    onChange: (floatPosition) => changeEntry({ floatPosition }),
                    options: [{ value: "left", label: t("左侧") }, { value: "right", label: t("右侧") }],
                  }))),
              h("div", { className: "sk-settings-row" },
                h("div", { className: "label" }, h("b", null, t("入口上的数量"))),
                h("fieldset", { className: "sk-float-options", "aria-label": t("悬浮摘要") },
                  Object.entries(FLOAT_SUMMARIES).map(([id, label]) => {
                    const checked = entryDraft.floatSummaries.includes(id);
                    return h("label", { key: id }, h("input", { type: "checkbox", checked,
                      disabled: checked && entryDraft.floatSummaries.length === 1,
                      onChange: () => changeEntry({ floatSummaries: checked ? entryDraft.floatSummaries.filter((item) => item !== id) : [...entryDraft.floatSummaries, id] }) }), label);
                  }))),
              h("div", { className: "sk-settings-row" },
                h("div", { className: "label" }, h("b", null, t("空闲时隐藏入口"))),
                h("button", { type: "button", className: cx("sk-switch", entryDraft.floatHideEmpty && "on"), role: "switch", "aria-checked": entryDraft.floatHideEmpty,
                  "aria-label": t("所选摘要都为零时隐藏入口"), onClick: () => changeEntry({ floatHideEmpty: !entryDraft.floatHideEmpty }) }, h("i"))),
              h("div", { className: "sk-settings-row" },
                h("div", { className: "label" }, h("b", null, t("悬浮面板"))),
                h("span", { className: "sk-settings-controls" },
                  h(OptionPills, {
                    label: t("悬浮面板大小"),
                    value: entryDraft.floatSize,
                    segmented: true,
                    onChange: (floatSize) => changeEntry({ floatSize }),
                    options: [{ value: "normal", label: t("标准") }, { value: "large", label: t("大") }],
                  }),
                  h("label", { className: "sk-settings-check" }, h("input", { type: "checkbox", checked: entryDraft.floatPinned,
                    onChange: (event) => changeEntry({ floatPinned: event.target.checked }) }), t("固定")))),
              settingsHelp(t("悬浮入口说明"), t("在会话界面常驻，可拖动调整位置，右键可隐藏。进入全局看板时自动让位"),
                t("圆形图标最不占地方，胶囊和状态条直接显示数量"), t("选择入口提示哪些类别。展开后的面板始终包含全部类别"),
                t("所选类别的数量都为零时暂时隐藏，有新事项时再出现"), t("大面板适合宽屏。固定后点击面板外不会收起"))) : null)),
      ),
      h(
        "div",
        { className: "sk-modal-foot", style: exitTo ? { display: "none" } : undefined },
        onMaintenance ? h("button", { type: "button", className: "sk-text", disabled: saving, onClick: () => requestExit("maintenance") }, t("备份与迁移")) : null,
        h("button", { type: "button", className: "sk-btn ghost", disabled: saving, onClick: close }, t("取消")),
        h("button", { type: "button", className: "sk-btn primary", onClick: () => save(), disabled: cannotWriteSettings || saving || needsRead || Boolean(conflicts.length) }, saving ? t("保存中…") : t("保存设置")),
      ),
      exitTo ? h(React.Fragment, null,
        h("div", { className: "sk-modal-body" },
          h("p", null, exitTo?.fromSettings ? t("管理工具连接前，要保存刚才改动的设置吗？") : exitTo === "maintenance" ? t("进入维护前，要保存刚才改动的设置吗？") : t("关闭前，要保存刚才改动的设置吗？")),
          conflictBox, saveError ? h("p", { role: "alert", className: "sk-error-detail" }, saveError) : null),
        h("div", { className: "sk-modal-foot", style: { flexWrap: "wrap" } },
          h("button", { type: "button", className: "sk-btn", ref: keepRef, disabled: saving, onClick: keepEditing }, t("继续编辑")),
          h("button", { type: "button", className: "sk-btn ghost", disabled: saving, onClick: () => {
            if (!pendingSave.current && exitRef.current === exitTo) leave(exitTo);
          } }, exitTo?.fromSettings ? t("放弃修改并管理连接") : exitTo === "maintenance" ? t("放弃修改并前往维护") : t("放弃修改并关闭")),
          h("button", { type: "button", className: "sk-btn primary", disabled: cannotWriteSettings || saving || needsRead || Boolean(conflicts.length), onClick: () => save(exitTo) },
            saving ? t("保存中…") : exitTo?.fromSettings ? t("保存并管理连接") : exitTo === "maintenance" ? t("保存并前往维护") : t("保存并关闭")))) : null,
    ),
  );
}
