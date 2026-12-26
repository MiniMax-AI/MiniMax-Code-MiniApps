// Only an unambiguous project / folder pair may offer one-click linking.
// The displayed list is a ceiling, not permission for a later, wider result.
function confirmedProjectMatch(match, result) {
  if (!result?.token || result.scope !== match.scope || result.directory !== match.directory ||
      !match.tools.length || !match.tools.every(tool => availableLocalTools("dsh", true).includes(tool) &&
        result.tools?.includes(tool))) return null;
  return { token: result.token, tools: [...match.tools], autoRefresh: false };
}

function ProjectMatch({ match, live, onChoose, onLinked }) {
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState("");
  const read = React.useRef(null);
  React.useLayoutEffect(() => {
    setPending(false);
    setError("");
    return () => {
      read.current?.abort();
      read.current = null;
    };
  }, [match]);
  const link = async event => {
    if (read.current || !live()) return;
    const trigger = event.currentTarget;
    const card = trigger.closest(".sk-project-card");
    const active = read.current = new AbortController();
    const current = () => read.current === active && !active.signal.aborted && live();
    setPending(true);
    setError("");
    try {
      const { data } = await command("source.suggest", {
        scope: match.scope, directory: match.directory, refresh: true,
      }, active.signal);
      if (!current()) return;
      const selected = confirmedProjectMatch(match, data);
      if (!selected) {
        setError(t("匹配结果已变化，请自选工具后再关联。"));
        return;
      }
      // Once submitted, finish the write even if the user leaves this view.
      await command("source.connectSuggested", selected);
      await onLinked(match);
      if (card?.isConnected && [trigger, trigger.ownerDocument.body].includes(trigger.ownerDocument.activeElement)) {
        card.querySelector(".sk-project-open")?.focus({ preventScroll: true });
      }
    } catch (e) {
      if (current()) setError(e.message || t("未能确认关联结果，请查看项目中的工具。"));
    } finally {
      if (read.current === active) { read.current = null; setPending(false); }
    }
  };
  const names = match.tools.map(toolNameOf).join(" · ");
  const folder = match.directory.split(/[\\/]/).filter(Boolean).pop() || match.directory;
  return h("div", { className: "sk-quick-link" },
    h("span", { title: match.directory }, h(Icon, { name: "folder", size: 13 }), folder, " · ", h("strong", null, names)),
    h("small", null, t("近 7 天有会话。仅关联工具，不自动建卡。")),
    h("div", null,
      h("button", { type: "button", className: "sk-btn sk-link-tools", disabled: pending,
        "aria-description": names + " · " + match.directory, onClick: link },
        pending ? t("正在关联…") : match.tools.length === 1 ? t("关联此工具") : t("一键关联 {0} 个工具", [match.tools.length])),
      h("button", { type: "button", className: "sk-text", disabled: pending, onClick: onChoose,
        "aria-haspopup": "dialog" }, t("自选工具"))),
    error && h("small", { role: "alert" }, error));
}

// A search stays scoped to the tools explicitly offered when it began.
// Searching or paging must never widen that scope.
function SourceFolderResults({ result, busy, search, onPick }) {
  const [query, setQuery] = React.useState(result.query);
  const panel = React.useRef(null);
  React.useLayoutEffect(() => {
    const node = panel.current;
    node.querySelector(".sk-directory-list").scrollTop = 0;
    if (!node.contains(node.ownerDocument.activeElement) || node.ownerDocument.activeElement.type !== "search")
      node.querySelector(".sk-directory, [role=status]")?.focus();
  }, [result]);
  const { directories, offset, more, errors } = result;
  const load = (start, term = result.query) => search(result.allowed, start, term);
  return h("div", { className: "sk-directory-picker", ref: panel },
    (more || offset > 0 || result.query || directories.length > 6) && h("form", { className: "sk-external-search",
      onSubmit: event => { event.preventDefault(); if (!busy) load(0, query.trim()); } },
      h("input", { type: "search", maxLength: 160, className: "sk-input", value: query, readOnly: busy,
        placeholder: t("搜索文件夹"), "aria-label": t("搜索文件夹"), onChange: e => setQuery(e.target.value) }),
      h("button", { type: "submit", disabled: busy, className: "sk-btn" }, t("搜索"))),
    h("div", { className: "sk-directory-list", "aria-label": t("近期目录") },
      directories.length === 0 && h("p", { role: "status", tabIndex: -1, className: "sub" },
        result.query ? t("没有匹配的目录") : t("最近 7 天没有可选目录，也可以直接输入路径。")),
      directories.map(d => h("button", { key: d.directory, type: "button", className: "sk-directory",
        disabled: busy, onClick: () => onPick(d) },
        h("strong", null, d.directory.split(/[\\/]/).filter(Boolean).pop() || d.directory),
        h("small", null, d.directory), h("small", { className: "sk-matched-tools" }, d.tools.map(toolNameOf).join(" · "))))),
    (offset > 0 || more) && h("div", { className: "sk-inline-actions" },
      h("button", { type: "button", className: "sk-btn", disabled: busy || !offset, onClick: () => load(Math.max(0, offset - 50)) }, t("上一页")),
      h("button", { type: "button", className: "sk-btn", disabled: busy || !more, onClick: () => load(offset + 50) }, t("下一页"))),
    errors?.length > 0 && h("details", null, h("summary", null, t("部分工具未能检查")),
      errors.map(item => h("p", { key: item.tool }, toolNameOf(item.tool), " · ", item.error))));
}
