// Keep stored view keys and the DOM controls stable across pane resizes.
// A layout is still a task destination, including the two legacy list modes.
const TASK_LAYOUTS = ["board", "list", "timeline", "artifacts"];

function initialBoardMode(viewKey, standalone, surface) {
  try {
    const saved = localStorage.getItem(viewKey);
    if (saved !== "maintenance" && !(standalone && saved === "hierarchy") && Object.hasOwn(VIEW_MODES, saved)) return saved;
  } catch { /* optional preference */ }
  // A first visit to the full DSH page depends on the first successful read.
  // The side panel is always a companion to the current conversation.
  return standalone ? "today" : surface === "side" ? "board" : null;
}

function boardNavigation({ mode, setMode, attentionCount, fullViews, firstUse }) {
  const current = mode === "hierarchy" || mode === "schedule" ? "list" : mode;
  const inTasks = TASK_LAYOUTS.includes(current);
  const directAttention = attentionCount > 0 || current === "attention";
  const destinations = ["today", "board", "projects"];
  if (directAttention) destinations.push("attention");
  const choices = directAttention ? TASK_LAYOUTS : [...TASK_LAYOUTS, "attention"];
  const hint = choices.map(key => VIEW_MODES[key]).join(" · ");
  const picker = !firstUse && h("span", { className: "sk-ws-picker sk-view-picker", title: hint },
    h("select", { className: "sk-select sk-ws-select", "aria-label": t("更多视图"), "aria-description": hint,
      value: inTasks ? current : "",
      onChange: event => { if (event.target.value) setMode(event.target.value); },
    }, h("option", { value: "", disabled: true }, t("视图")),
    choices.map(key => h("option", { key, value: key }, VIEW_MODES[key]))),
    h(Icon, { name: "chevronDown", size: 12, className: "sk-ws-caret" }));
  const destination = key => h("button", {
    key, type: "button", "data-sk-view": key,
    className: cx(!fullViews && "sk-view-btn", key === "attention" && attentionCount > 0 && "has-badge"),
    "aria-pressed": key === "board" ? inTasks : current === key, onClick: () => setMode(key),
  }, key === "board" ? (displayLocale() === "zh-CN" ? t("任务") : t("任务导航")) : VIEW_MODES[key],
  key === "attention" && attentionCount > 0 ? h("span", { className: "sk-view-count" }, " " + attentionCount) : null);
  return h("div", {
    className: fullViews ? "sk-view-switch" : "sk-narrow-views", role: "group",
    "aria-label": t("任务视图"), "data-sk-board-views": "",
  }, destinations.map(key => key === "board"
    ? h("span", { className: cx("sk-task-destination", inTasks && "is-active"), key }, destination(key), picker)
    : destination(key)));
}
