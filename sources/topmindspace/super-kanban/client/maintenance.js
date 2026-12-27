function IgnoredSessionList({ maintenance, revision, busy, run }) {
  const remote = Number.isSafeInteger(maintenance.ignoredSessionCount);
  const legacy = maintenance.ignoredSessions;
  const count = remote ? maintenance.ignoredSessionCount : (legacy || []).length;
  const [query, setQuery] = React.useState("");
  const [page, setPage] = React.useState(1);
  const [attempt, setAttempt] = React.useState(0);
  const [loaded, setLoaded] = React.useState(null);
  const input = React.useRef(null);
  const term = query.trim().toLowerCase();
  const key = JSON.stringify([term, page, count, revision]);
  const search = value => { setQuery(value); setPage(1); };
  React.useEffect(() => {
    if (!remote || !count) return;
    const controller = new AbortController();
    let active = true;
    const read = async () => {
      try {
        const params = new URLSearchParams({ page: String(page), q: term });
        const result = await inboxRequest(signal =>
          apiRequest("/maintenance/ignored-sessions?" + params, { signal }), controller.signal, 12_000);
        if (!active) return;
        setLoaded({ key: JSON.stringify([term, result.page, count, revision]), term, result });
        if (page !== result.page) setPage(result.page); // last result was restored on another surface
      } catch (error) {
        if (active) setLoaded({ key, error: error.message || t("看板连接超时，请重试") });
      }
    };
    const timer = setTimeout(read, term ? 160 : 0);
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [remote, count, revision, term, page, attempt]);
  // A newer bundle may briefly coexist with an older host during an upgrade.
  const local = React.useMemo(() => {
    if (remote || !Array.isArray(legacy)) return null;
    const rows = legacy.filter(({ id, title }) => !term || id.toLowerCase().includes(term) || (title || id).toLowerCase().includes(term)).reverse();
    const actual = Math.min(page, Math.max(1, Math.ceil(rows.length / 50)));
    return { sessions: rows.slice((actual - 1) * 50, actual * 50), total: rows.length, page: actual, pageSize: 50 };
  }, [remote, legacy, term, page]);
  const current = loaded?.key === key ? loaded : null;
  // Keep the pager mounted between pages so keyboard focus isn't discarded.
  // Rows from an earlier query are never actionable while a new page loads.
  const result = remote ? current?.result || (loaded?.term === term ? loaded.result : null) : local;
  const pagePending = remote && !current && Boolean(result);
  const start = result ? (result.page - 1) * result.pageSize : 0;
  return h("section", { className: "sk-management-card sk-ignored-sessions", "aria-label": t("忽略的会话"), "aria-busy": pagePending },
    h("h3", null, t("忽略的会话"), count ? " (" + count + ")" : ""),
    count ? h("div", { className: "sk-inline-actions" },
      h("input", { ref: input, className: "sk-input", type: "search", maxLength: 200, value: query,
        "aria-label": t("搜索会话"), placeholder: t("搜索会话"), onChange: event => search(event.target.value) }),
      query ? h("button", { type: "button", className: "sk-text", onClick: () => { search(""); input.current?.focus(); } }, t("清除搜索")) : null) : null,
    !count ? h("p", null, t("暂无忽略会话")) : current?.error && remote
      ? h("div", { role: "alert" }, h("p", null, current.error),
        h("button", { type: "button", className: "sk-btn", onClick: () => { setLoaded(null); setAttempt(n => n + 1); } }, t("重试")))
      : !result ? h("p", { role: "status" }, t("正在加载…")) : !result.total
        ? h("p", { role: "status" }, t("没有匹配的会话"))
        : h(React.Fragment, null, result.sessions.map(entry =>
          h("div", { className: "sk-management-row", key: entry.id },
            h("div", null, h("span", null, entry.title), entry.title !== entry.id ? h("small", { className: "sub" }, " · ", entry.id) : null),
            h("button", { className: "sk-btn", type: "button", disabled: busy || pagePending,
              onClick: () => run(() => command("session.unignore", { sessionId: entry.id }), t("已恢复扫描")),
            }, t("恢复扫描")))),
          taskCollectionPager(t("忽略的会话"), { page: result.page - 1, count: Math.ceil(result.total / result.pageSize),
            start, end: start + result.sessions.length, slots: result.total }, result.total, n => setPage(n + 1), false)));
}

function MaintenanceView({ standalone, data, reload, pushToast, startScan, scanBlocked, onScanDetails, onBack, backLabel, onOpen, panelActive = true }) {
  const maintenance = data.maintenance || {};
  const trashSearch = React.useRef(null);
  const pending = React.useRef(false);
  const [busy, setBusy] = React.useState(false);
  const [backup, setBackup] = React.useState(null);
  const [preview, setPreview] = React.useState(null);
  const [backupError, setBackupError] = React.useState("");
  const [restored, setRestored] = React.useState(false);
  const resultRef = React.useRef(null);
  const pointsRef = React.useRef(null);
  const fileRef = React.useRef(null);
  const pickerRef = React.useRef(null);
  const previewOrigin = React.useRef(null);
  const restoreBlocked = data.storage?.writable === false ? t("看板无法写入，恢复操作暂不可用。")
    : data.scan?.state === "running" ? t("请等待扫描结束后再恢复备份。") : "";
  const [points, setPoints] = React.useState(null);
  const [scanHistory, setScanHistory] = React.useState(null);
  const [pointsError, setPointsError] = React.useState("");
  const [historyError, setHistoryError] = React.useState("");
  const mountedRef = React.useRef(true);
  const pointsSeq = React.useRef(0);
  const historyOpen = React.useRef(false);
  const historyRequest = React.useRef(null);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; historyRequest.current?.abort(); };
  }, []);
  const [resetDays, setResetDays] = React.useState(() => Number(data.settings?.initialDays) || DEFAULT_INITIAL_DAYS);
  const [resetPlan, setResetPlan] = React.useState(null);
  const [lockedFile, setLockedFile] = React.useState(null);
  const [choices, setChoices] = React.useState({});
  const pass = React.useRef(null);
  const reveal = (node) => {
    if (!node?.isConnected) return;
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: node.offsetHeight > (node.closest(".sk-maintenance")?.clientHeight || 0) ? "start" : "center", inline: "nearest" });
  };
  // The preview is often below the fold on a phone or after selecting a
  // restore point. Announce the result, without focusing the destructive action.
  React.useEffect(() => {
    if (preview || backupError || restored || lockedFile) reveal(resultRef.current);
  }, [preview, backupError, restored, lockedFile]);
  React.useEffect(() => {
    const next = Number(data.settings?.initialDays);
    if (!resetPlan && Number.isFinite(next) && next >= 1) setResetDays(next);
  }, [data.settings?.initialDays]);
  const resetOptions = [...new Set([3, 7, 14, 30, resetDays])].sort((a, b) => a - b);
  const run = async (action, message, refresh = true) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      await action();
      if (message) pushToast(message, "info");
      if (refresh) await reload(true);
    } catch (cause) {
      pushToast(cause.message, "error");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const readPoints = async () => {
    const seq = ++pointsSeq.current;
    setPointsError("");
    try {
      const result = (await command("backup.points")).data;
      if (mountedRef.current && seq === pointsSeq.current) setPoints(result);
    } catch (error) {
      if (mountedRef.current && seq === pointsSeq.current) setPointsError(error.message);
    }
  };
  const readHistory = React.useCallback(async () => {
    historyRequest.current?.abort();
    const request = new AbortController();
    historyRequest.current = request;
    const current = () => mountedRef.current && historyOpen.current &&
      historyRequest.current === request && !request.signal.aborted;
    setHistoryError("");
    try {
      const result = (await command("scan.history", {}, request.signal)).data;
      if (current()) setScanHistory(result);
    } catch (error) {
      if (current()) setHistoryError(error.message);
    }
  }, []);
  const scanFinishedAt = data.scan?.finishedAt;
  React.useEffect(() => {
    if (scanFinishedAt && historyOpen.current) void readHistory();
  }, [scanFinishedAt, readHistory]);
  const clearPreview = () => {
    setRestored(false);
    setLockedFile(null);
    setChoices({});
    setBackup(null);
    setPreview(null);
    setBackupError("");
  };
  const cancelPreview = () => {
    clearPreview();
    reveal(previewOrigin.current?.isConnected ? previewOrigin.current : pickerRef.current);
  };
  const uploadBackupFile = async ({ file, password }, confirmation) => {
    const packed = !!password || /\.skpack$/i.test(file.name) || await file.slice(0, 8).text() === "SKPACK1\n";
    const headers = { "Content-Type": packed ? "application/octet-stream" : "application/json" };
    if (confirmation) {
      headers["X-Super-Kanban-Expected-Saved-At"] = confirmation.expectedSavedAt;
      headers["X-Super-Kanban-Backup-Hash"] = confirmation.backupHash;
    }
    try {
      // Use the original bytes twice: preview is read-only and confirmation
      // checks those exact bytes, without holding a parsed board in the browser.
      const body = requestPackageBody(file, password, confirmation?.mode === "sync" ? choices : undefined, headers);
      return await apiRequest((packed ? "/package" : "/backup") + (confirmation ? "/restore" : "/preview"), { method: "POST", headers, body });
    } finally {
      if (confirmation) invalidateBoardState();
    }
  };
  const showBackup = async (input, label) => {
    const result = input.file ? await uploadBackupFile(input) : await command("backup.preview", input);
    // A records-only JSON or a full package replaces the current board.
    // Never offer that action under a copy or sync destination.
    if (goal !== "restore" && !["migrate", "sync"].includes(result.data.mode)) {
      throw new Error(t("此文件会替换整个看板。如需恢复，请先选择「从备份恢复」，再选择文件。"));
    }
    setBackup(input);
    setPreview({ ...result.data, filename: label });
  };
  const prepareBackup = (label, read) => run(async () => {
    clearPreview();
    let input;
    try {
      input = await read();
      if (input.locked) { setLockedFile(input.file); return; }
      await showBackup(input, label);
    } catch (error) {
      setBackupError(input?.restorePointId ? label + " · " + error.message : error.message);
    }
  }, null, false);
  const previewBackup = (file) => {
    if (!file) return;
    void prepareBackup(file.name, async () => {
      if (await file.slice(0, 8).text() === "SKLOCK1\n") return { file, locked: true };
      if (/\.skpack$/i.test(file.name) || await file.slice(0, 8).text() === "SKPACK1\n") return { file };
      const limit = maintenance.backupFileMaxBytes;
      if (limit > 0 && file.size > limit) throw new Error(standalone
        ? t("备份超过 {0} MiB，无法通过工作台导入或导出。", [limit / 1024 ** 2])
        : t("备份超过 {0} MiB，无法通过网页导入或导出。请退出 DSH 后复制原机的整个看板存储目录。", [limit / 1024 ** 2]));
      return { file };
    });
  };

  const [goal, setGoal] = React.useState(maintenance.syncAttention ? "sync" : "full");
  const [reviewVersion, setReviewVersion] = React.useState(0);
  const onReviewed = () => setReviewVersion(n => n + 1);
  const picker = goal !== "full" && h(React.Fragment, null,
      h("p", { className: "sub" }, standalone ?
        t("选择后，文件将上传到当前 MiniMax Code 的看板服务以供预览。仅使用可信文件。") :
        t("选择后，文件将上传到当前 DSH 的看板服务以供预览。远程连接时请先确认服务器可信。")),
      h("div", { className: "sk-pack-action" },
        h("button", { type: "button", ref: pickerRef, disabled: busy, className: "sk-btn primary",
          onClick: () => fileRef.current?.click() }, t("选择文件并预览")),
        h("span", { className: "sub" }, goal === "restore" ? ".skpack / .json" : ".skpack"),
        h("input", { ref: fileRef, hidden: true, type: "file", "aria-label": t("选择文件并预览"),
          accept: goal === "restore" ? ".json,application/json,.skpack" : ".skpack", disabled: busy,
          onChange: (event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            previewOrigin.current = pickerRef.current;
            previewBackup(file);
          } })));
  return h("div", { className: "sk-collection sk-maintenance" },
    onBack ? h("div", { className: "sk-maint-bar" },
      h("button", { type: "button", className: "sk-btn ghost", onClick: onBack }, h(Icon, { name: "back", size: 14 }), backLabel || t("返回看板")),
      h("h2", null, t("维护与备份"))) : null,
    h("small", { className: "sk-build-id" }, t("界面版本"), " · ", standalone ? "MiniMax Code" : "DSH", " ", CLIENT_BUILD),
    standalone && data.storage?.writable === false ? h("section", { className: "sk-management-card" },
      h("p", { role: "alert" }, data.storage.conflict === "state"
        ? t("其他实例已更新看板。请关闭共用此目录的实例，再重新打开看板以载入最新数据。")
        : data.storage.requiresRestart ? t("无法读取看板存储，请检查后重新打开看板") : t("看板存储暂不可写")),
      !data.storage.requiresRestart && h("button", { className: "sk-btn", type: "button", disabled: busy,
        onClick: () => run(() => command("storage.retry"), t("看板已保存")) }, t("重试保存"))) : null,
    h("section", { className: "sk-management-card" },
      !onBack && h("h3", null, t("维护与备份")),
      maintenance.recovery?.length ? h("button", { type: "button", className: "sk-text",
        onClick: () => reveal(trashSearch.current) }, t("找回单个任务 · 回收站（{0}）", [maintenance.recovery.length])) : null,
      h("div", { className: "sk-backup-goals", role: "group", "aria-label": t("选择操作") },
        [["full", t("备份到文件")], ["restore", t("从备份恢复")],
          ["migrate", t("复制到另一个应用")], ["sync", t("保持两边更新")]].map(([key, label]) =>
          h("button", { key, type: "button", className: "sk-btn", "aria-pressed": goal === key, disabled: busy,
            onClick: () => { if (goal !== key) { clearPreview(); setGoal(key); } } }, label))),
      h(BoardPackages, { goal, picker, busy, run, clearPreview, standalone, pushToast, onOpen, panelActive, reviewVersion, onReviewed,
        syncAttention: maintenance.syncAttention }),
      goal === "full" && h("div", { className: "sk-record-export" },
        h("button", { className: "sk-btn", type: "button", disabled: busy,
          onClick: () => run(downloadExport, t("已请求下载备份，请确认文件已保存。"), false) }, t("只导出记录 · 明文，不含文件")),
        h("p", { className: "sub" }, t("JSON 只保存看板记录，不受上方加密选项影响。恢复时会替换看板。"))),
      goal === "restore" && restored && h("div", { className: "sk-board-notice sk-restore-receipt", tabIndex: -1,
        ref: resultRef, role: "status" },
        h("strong", null, t("备份已恢复，已保留恢复前的快照")),
        h("button", { type: "button", className: "sk-btn", disabled: busy, onClick: () => {
          const details = pointsRef.current;
          if (!details) return;
          if (details.open) void readPoints();
          else details.open = true;
          reveal(details.querySelector("summary"));
        } }, t("查看恢复点"))),
      goal === "restore" && h("p", null, t("先预览再确认。恢复会替换看板记录，已有文件副本会保留。")),
      goal !== "sync" && picker,
      goal === "restore" && h("details", { ref: pointsRef, onToggle: (event) => {
        if (event.currentTarget.open) void readPoints();
      } }, h("summary", null, t("本机恢复点")),
        h("p", { className: "sub" }, t("手动恢复、重置和导入共保留最近 10 份。后台同步每小时保留最后一份，单独保留最近 10 份。")),
        pointsError ? h("p", { role: "alert" }, pointsError) : points?.length ? points.map((point, index) => {
          const reason = point.reason === "reset" ? t("重置前") : point.reason === "sync" ? t("后台同步前")
            : point.reason === "merge" ? t("手动合并前") : t("恢复前");
          const label = (index + 1) + ". " + (point.at ? `${reason} · ${boardTime(point.at)}` : t("旧版恢复点"));
          return h("div", { className: "sk-management-row", key: point.id }, h("span", null, label),
            h("button", { className: "sk-btn", type: "button", disabled: busy || data.scan?.state === "running",
              onClick: event => {
                previewOrigin.current = event.currentTarget;
                return prepareBackup(label, () => ({ restorePointId: point.id }));
              } }, t("预览恢复")));
        }) : h("p", null, points ? t("暂无恢复点") : t("正在读取恢复点…")),
        h("button", { className: "sk-btn", type: "button", disabled: busy, onClick: readPoints }, t("刷新"))),
      lockedFile && h("form", { ref: backupError ? undefined : resultRef, tabIndex: -1, className: "sk-pack-unlock", onSubmit: e => {
        e.preventDefault();
        const password = pass.current.value;
        pass.current.value = "";
        void run(async () => {
          setBackupError("");
          try { await showBackup({ file: lockedFile, password }, lockedFile.name); setLockedFile(null); }
          catch (cause) { setBackupError(cause.message); }
        }, null, false);
      } },
        h("strong", null, lockedFile.name),
        h("label", { className: "sk-field" }, t("解锁口令"),
          h("input", { ref: pass, type: "password", required: true, maxLength: 128, autoComplete: "off", disabled: busy })),
        h("p", { className: "sub" }, t("文件和口令会提交给当前看板服务，预览和确认时各验证一次。")),
        h("div", { className: "sk-inline-actions" },
          h("button", { type: "button", className: "sk-btn", disabled: busy, onClick: cancelPreview }, t("取消")),
          h("button", { type: "submit", className: "sk-btn primary", disabled: busy }, t("解锁并预览")))),
      busy && h("p", { role: "status", className: "sub" }, t("正在处理，请稍候…")),
      backupError ? h("p", { ref: resultRef, tabIndex: -1, role: "alert", className: "sk-error-detail" }, backupError) : null,
      preview ? h("div", { ref: resultRef, tabIndex: -1, role: "region", "aria-label": t("预览恢复"), className: "sk-board-notice sk-restore-preview" },
        h("div", null,
          h("strong", null, preview.filename),
          preview.legacyPoint && h("p", { role: "alert" }, t("无法核对这个旧版恢复点是否完整。请先备份当前看板，核对数量后再恢复。")),
          Number.isFinite(preview.generatedAt) && h("p", { className: "sub" }, t("生成于本地时间 {0}", [boardTime(preview.generatedAt)])),
          h("p", null, t("任务 {0} → {1}", [preview.current, preview.incoming]),
            Number.isInteger(preview.incomingProjects) && (preview.currentProjects || preview.incomingProjects) ? t(" · 项目 {0} → {1}", [preview.currentProjects, preview.incomingProjects]) : null,
            Number.isInteger(preview.incomingIdeas) && (preview.currentIdeas || preview.incomingIdeas) ? t(" · 灵感便签 {0} → {1}", [preview.currentIdeas, preview.incomingIdeas]) : null,
            Number.isInteger(preview.incomingRecovery) && (preview.currentRecovery || preview.incomingRecovery) ? " · " + t("回收站与合并记录") + " " +
              preview.currentRecovery + " → " + preview.incomingRecovery : null),
          preview.current > preview.incoming && h("strong", null, t("恢复后任务将减少 {0} 项。", [preview.current - preview.incoming])),
          preview.mode && h(PackageDetails, { preview, choices, setChoices, busy, onOpen }),
          h("p", { className: "sub" }, restoreBlocked || (preview.mode === "sync" ? t("同步只合并变更，保留本机设置。回退后新增副本仍保留。") : preview.mode === "migrate" ?
            t("确认后追加到当前看板，保留现有数据与设置。操作前自动创建恢复点。") :
            t("恢复后将替换当前看板。系统会先保存恢复点，回退不会移除新增文件。")))),
        h("div", { className: "sk-inline-actions" },
          h("button", { className: "sk-btn", type: "button", disabled: busy, onClick: cancelPreview }, t("取消")),
          h("button", { className: ["migrate", "sync"].includes(preview.mode) ? "sk-btn primary" : "sk-btn danger", type: "button", disabled: busy || Boolean(restoreBlocked) || !!preview.conflicts?.some(c => !choices[c.id]), onClick: () => run(async () => {
            try {
              if (backup.file) {
                const result = await uploadBackupFile(backup, preview);
                if (preview.mode === "migrate" && result.data?.unchanged) { clearPreview(); pushToast(t("内容已存在，无需重复迁移。"), "info"); return; }
              }
              else await command("backup.restore", { ...backup, expectedSavedAt: preview.expectedSavedAt, backupHash: preview.backupHash });
            } catch (cause) {
              if (backup.restorePointId && cause.code !== "revision-conflict") {
                clearPreview();
                setBackupError(preview.filename + " · " + cause.message);
                return;
              }
              if (cause.code !== "revision-conflict") throw cause;
              clearPreview();
              try {
                await showBackup(backup, preview.filename);
                pushToast(t("看板已变化，已刷新预览，请再次确认"), "info");
              } catch (error) { setBackupError(error.message); }
              return;
            }
            clearPreview();
            if (preview.mode === "sync") { setGoal("sync"); onReviewed(); }
            if (points) await readPoints();
            if (preview.mode === "sync") pushToast(syncActionLabel(preview, choices, true), "info");
            else if (preview.mode === "migrate") pushToast(t("迁移完成，原有记录和设置已保留。"), "info");
            else setRestored(true);
          }) }, preview.mode === "sync" ? syncActionLabel(preview, choices) : preview.mode === "migrate" ? t("确认追加") : t("确认恢复")))) : null),
    !standalone && h("section", { className: "sk-management-card" },
      h("h3", null, t("扫描与存储")),
      data.scan?.state !== "running" ? h("p", null,
        data.scan?.startedAt ? h("strong", null, data.scan.workspaceTitle || t("全部工作区"), " · ") : null,
        data.scan?.message || t("尚未扫描")) : null,
      maintenance.parseFailures ? h("p", null, t("索引中有 {0} 个会话需要重新读取", [maintenance.parseFailures])) : null,
      h("details", { onToggle: (event) => {
        historyOpen.current = event.currentTarget.open;
        if (historyOpen.current) void readHistory();
        else historyRequest.current?.abort();
      } }, h("summary", null, t("最近扫描记录")),
        historyError ? h("div", { className: "sk-inline-actions" },
          h("p", { role: "alert" }, historyError),
          h("button", { className: "sk-btn", type: "button", onClick: readHistory }, t("重试"))) : scanHistory?.length ? scanHistory.map((entry) => h("div", { className: "sk-management-row", key: entry.startedAt },
          h("span", null, [scanTriggerLabel(entry), entry.workspaceTitle || t("全部工作区"), relTimeValue(entry.finishedAt)].filter(Boolean).join(" · "), h("small", { className: "sk-note-tiny" }, " · ", entry.message)),
          h("button", { className: "sk-btn", type: "button", onClick: () => onScanDetails(entry.startedAt) }, t("查看明细")))) :
          h("p", null, scanHistory ? t("暂无扫描记录") : t("正在读取扫描明细…"))),
      h("p", null, data.storage?.conflict === "state" ? t("其他 DSH 实例或本地工具已更新看板。本实例不会覆盖它；请关闭共用此目录的实例，再重启一个以载入最新数据。") : data.storage?.conflict === "cache" ? t("其他实例已更新会话缓存，本实例已暂停扫描。请关闭共用此目录的实例，再重启一个；任务仍可编辑。") : data.storage?.requiresRestart ? t("无法读取看板存储，请检查后重启 DSH")
        : data.storage?.writable === false ? t("存储暂不可写") : t("存储可用"),
        data.storage?.savedAt ? t(" · 最近保存 {0}", [relTimeValue(data.storage.savedAt)]) : ""),
      h("div", { className: "sk-batchbar" },
        h("button", { className: "sk-btn", type: "button", onClick: () => startScan("full"), disabled: scanBlocked || data.scan?.state === "running" || busy }, t("扫描全部历史")),
        data.storage?.writable === false && !data.storage?.requiresRestart ? h("button", { className: "sk-btn", type: "button", disabled: busy, onClick: () => run(() => command("storage.retry"), t("看板已保存")) }, t("重试保存")) : null),
      h("details", { className: "sk-repair" }, h("summary", null, t("故障修复")),
      h("div", { className: "sk-batchbar" },
        h("span", { className: "sk-batch-label" }, t("重置并重扫范围")),
        h(OptionPills, {
          label: t("重置并重扫范围"),
          value: resetDays,
          compact: true,
          disabled: busy || data.scan?.state === "running",
          onChange: (value) => {
            setResetDays(Number(value));
            setResetPlan(null);
          },
          options: resetOptions.map((days) => ({ value: days, label: t("最近 {0} 天", [days]) })),
        }),
        h("button", { className: "sk-btn", type: "button", disabled: busy || data.scan?.state === "running",
          onClick: () => run(async () => setResetPlan((await command("board.resetPreview")).data), null, false) }, t("重置自动任务并重扫"))),
      resetPlan ? h("div", { className: "sk-board-notice sk-maintenance-plan" },
        h("div", { className: "grow" },
          h("strong", null, t("将重建 {0} 项未手动整理的任务，并扫描最近 {1} 天", [resetPlan.count, resetDays])),
          h("p", null, t("人工编辑、人工验收、关联与文件信息会保留。操作前会保存恢复点。")),
          resetPlan.titles.length ? h("details", null, h("summary", null, t("查看将重建的任务")),
            h("ul", null, resetPlan.titles.map((title, i) => h("li", { key: i }, title)),
              resetPlan.count > resetPlan.titles.length ? h("li", null, t("还有 {0} 项", [resetPlan.count - resetPlan.titles.length])) : null)) : null),
        h("button", { className: "sk-btn", type: "button", disabled: busy || data.scan?.state === "running", onClick: () => run(async () => {
          try {
            await command("board.reset", { days: resetDays, rescan: true, expectedSavedAt: resetPlan.expectedSavedAt });
          } catch (cause) {
            if (cause.code !== "revision-conflict") throw cause;
            setResetPlan((await command("board.resetPreview")).data);
            pushToast(t("看板已变化，已刷新预览，请再次确认"), "info");
            return;
          }
          setResetPlan(null);
          if (points) await readPoints();
          pushToast(t("已重置自动任务并开始按最近 {0} 天重扫", [resetDays]), "info");
        }) }, t("确认重置并重扫")),
        h("button", { className: "sk-btn", type: "button", disabled: busy, onClick: () => setResetPlan(null) }, t("取消"))) : null)),
    h(ArchiveShelf, { key: data.storage?.savedAt || "shelf", busy, pushToast }),
    h(RecoveryList, { input: trashSearch, data, busy, run, reload, pushToast }),
    !standalone && h(IgnoredSessionList, { maintenance, revision: data.storage?.savedAt, busy, run }));
}

function RecoveryList({ input, data, busy, run, reload, pushToast }) {
  const entries = data.maintenance?.recovery || [];
  const [query, setQuery] = React.useState("");
  const [page, setPage] = React.useState(0);
  const search = value => { setQuery(value); setPage(0); };
  const projects = new Map((data.projects || []).map(project => [project.id, project.name]));
  const project = entry => projects.get(entry.projectId) || (entry.projectId ? t("原项目已不可用") : t("未归属项目"));
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const rows = entries.filter(entry => {
    const text = [entry.title, project(entry)].join(" ").toLowerCase();
    return words.every(word => text.includes(word));
  }).reverse();
  const windowed = taskCollectionPage(rows.length, null, page, 8);
  React.useEffect(() => { setPage(windowed.page); }, [windowed.page]);
  return h("section", { className: "sk-management-card sk-recovery-list" },
    h("h3", null, t("回收站与合并记录")),
    entries.length ? h("div", { className: "sk-inline-actions" },
      h("input", { ref: input, className: "sk-input", type: "search", maxLength: 200, value: query,
        "aria-label": t("搜索回收记录"), placeholder: t("搜索任务或项目"), onChange: e => search(e.target.value) }),
      query && h("button", { type: "button", className: "sk-text", onClick: () => { search(""); input.current?.focus(); } }, t("清除搜索"))) : null,
    taskCollectionPager(t("回收站与合并记录"), windowed, rows.length, setPage, false),
    !rows.length ? h("p", { role: "status" }, entries.length ? t("没有匹配的任务") : t("暂无可恢复任务"))
      : rows.slice(windowed.start, windowed.end).map(entry =>
        h("div", { className: "sk-management-row", key: entry.receipt || entry.id },
          h("span", null, h("strong", null, entry.title), h("br"),
            h("small", { className: "sub" }, project(entry), entry.at ? " · " + boardTime(entry.at) : "")),
          h("button", { type: "button", className: "sk-btn", disabled: busy || data.storage?.writable === false || Boolean(data.storage?.requiresRestart),
            onClick: () => run(async () => {
              if (!entry.receipt) throw new Error(t("当前版本不能核对这条回收记录。请重启并更新看板后重试。"));
              let restored;
              try { ({data: restored} = await command("task.restoreReviewed", {id: entry.id, receipt: entry.receipt})); }
              catch (cause) {
                if (cause.code === "revision-conflict") await reload(true);
                if (cause.code === "unknown-op") throw new Error(t("当前版本不能核对这条回收记录。请重启并更新看板后重试。"));
                throw cause;
              }
              const skipped = restored?.skippedRelations || 0;
              const deferred = restored?.deferredRelations || 0;
              const outcome = skipped ? t("已恢复任务，{0} 条关系因冲突或目标不存在而跳过。", [skipped]) : t("任务已恢复");
              pushToast(deferred ? outcome + " " + t("还有 {0} 条关系将在同批任务恢复后重新核对。", [deferred]) : outcome, "info");
            }, null),
          }, entry.kind === "merge" ? t("撤销合并") : t("恢复")))));
}

// File bytes stay outside ordinary board exports. Keep copies accessible
// after a delete/restore, even if their original card is no longer present.
function ArchiveShelf({ busy, pushToast }) {
  const [data, setData] = React.useState(null);
  const [error, setError] = React.useState("");
  const [pending, setPending] = React.useState(false);
  const [confirm, setConfirm] = React.useState("");
  const [term, setTerm] = React.useState("");
  const [unlinked, setUnlinked] = React.useState(false);
  const [limit, setLimit] = React.useState(10);
  const flight = React.useRef(null);
  React.useEffect(() => () => flight.current?.abort(), []);
  const run = async (action, file) => {
    if (flight.current) return;
    const controller = new AbortController();
    flight.current = controller;
    setPending(true);
    setError("");
    setConfirm("");
    try {
      const result = await inboxRequest(signal => apiRequest("/delivery-files", {
        method: "POST", signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, archiveId: file?.archiveId }),
      }), controller.signal, 90000);
      if (controller.signal.aborted) return;
      if (action === "recover") {
        await downloadArchive(file, result.base64, controller.signal);
        pushToast(t("已请求下载副本，请确认文件已保存。"));
      } else {
        setData(result);
        if (file) pushToast(t("已移除归档副本，版本记录保持不变。"));
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause.message || t("无法核对副本，请刷新后重试。"));
    } finally {
      if (!controller.signal.aborted) {
        flight.current = null;
        setPending(false);
      }
    }
  };
  const query = term.trim().toLowerCase();
  const results = data?.files.filter(file => (!unlinked || !file.owner) &&
    [file.name, file.owner?.title].some(text => text?.toLowerCase().includes(query))) || [];
  const reset = () => { setConfirm(""); setLimit(10); };
  const disabled = busy || pending;
  const button = (label, onClick, danger = false) => h("button", {
    type: "button", className: danger ? "sk-btn danger" : "sk-btn", onClick, disabled }, label);
  return h("section", { className: "sk-management-card sk-archive-shelf" },
    h("h3", null, t("文件归档")),
    h("p", null, t("看板 JSON 不含文件副本或定时简报。删除任务或恢复看板后，副本仍保留在这里。")),
    h("details", { onToggle: event => {
      setConfirm("");
      if (event.currentTarget.open) void run("inventory");
    } }, h("summary", null, t("管理归档副本")),
      h("div", { className: "sk-inline-actions" },
        data && h("span", null, t("{0} 个副本 · 已用 {1} / {2}", [data.files.length, deliveryBytes(data.usedBytes), deliveryBytes(data.limitBytes)])),
        button(t("刷新"), () => run("inventory"))),
      pending && h("p", { role: "status" }, t("正在处理…")),
      error && h("p", { role: "alert" }, error),
      data && data.files.length > 0 && h("div", { className: "sk-inline-actions" },
        h("input", { className: "sk-input", type: "search", maxLength: 255, value: term,
          placeholder: t("搜索文件或任务"), "aria-label": t("搜索文件或任务"),
          onChange: event => { reset(); setTerm(event.target.value); } }),
        h("label", null, h("input", { type: "checkbox", checked: unlinked,
          onChange: event => { reset(); setUnlinked(event.target.checked); } }), t("仅看未关联副本"))),
      data && !results.length && h("p", null, data.files.length ? t("没有匹配的副本") : t("在交付文件里打开版本，选择文件即可归档。")),
      results.slice(0, limit).map(file => h("div", { className: "sk-management-row", key: file.archiveId },
        h("div", { className: "grow" },
          h("strong", null, file.name), " · ", deliveryBytes(file.size),
          h("small", { className: "sub" },
            file.owner ? file.owner.title + " · v" + file.owner.version : t("未关联到当前看板"),
            " · ", boardTime(file.at)),
          h("small", { className: "sub", title: file.sha256 }, "SHA-256 · ", file.sha256.slice(0, 16), "…"),
          confirm === file.archiveId && h("p", { role: "alert" }, t("移除后不能通过看板备份找回，原文件不受影响。"))),
        h("div", { className: "sk-inline-actions" },
          confirm === file.archiveId ? h(React.Fragment, null,
            button(t("取消"), () => setConfirm("")),
            button(t("确认移除副本"), () => run("discard", file), true)) :
            h(React.Fragment, null,
              button(t("下载副本"), () => run("recover", file)),
              button(t("移除副本"), () => setConfirm(file.archiveId)))))),
      results.length > limit && button(t("显示更多副本"), () => setLimit(n => n + 10))));
}
