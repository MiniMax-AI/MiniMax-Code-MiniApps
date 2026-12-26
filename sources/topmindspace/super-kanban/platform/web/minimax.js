// The page owns display preferences. Reading session details requires a separate
// user gesture. Never pass the Mini App object to a view or polling service.
const app = window.miniapp;
// Only this adapter decides how a host signals an expired app run and
// whether its change events can replace fast polling. DSH keeps its defaults.
boardLifetime.transport = Object.freeze({
  connectedPollMs: 45_000,
  expiredMessage: () => t("工作台连接已失效。请先复制未保存的编辑，再在 MiniMax Code 中刷新或重新打开工作台。"),
});
const conversations = miniMaxConversations(app);
const appendDraft = miniMaxSupports(app, "host.composer.append", app?.host?.composer?.append) ? async (text) => {
  if (!miniMaxLive()) return "unavailable";
  try {
    await app.host.composer.append(text);
    return "applied";
  } catch (error) {
    if (error?.code === "USER_CANCELLED") return "cancelled";
    if (error?.code === "TARGET_UNAVAILABLE") return "unbound";
    if (["NOT_ALLOWED", "NOT_PERMITTED", "INVALID_ARGUMENTS", "TEXT_TOO_LARGE"].includes(error?.code)) return "unavailable";
    return "unknown";
  }
} : null;
const host = Object.freeze({
  standalone: true,
  conversations,
  reviewProject: miniMaxAgent(app, input => input),
  // Read at render time so host language switches also update guidance.
  chatHelp: Object.freeze({
    get capture() { return t("会话权限覆盖所有对话，“本次允许”在轻应用本次运行期间有效。这里只在点击时读取当前对话，取标题填入空白栏。"); },
    get denied() { return t("无法读取当前对话。可手动填写，或在「轻应用 → 已安装 → 应用操作 → 查看详情」开启「读取你的对话」或选择「下次询问」。"); },
    get unbound() { return t("未绑定对话。可手动填写标题，或在本地会话右侧选择「添加标签页 → 轻应用 → Super Kanban → 使用」。"); },
    get unboundDraft() { return t("未绑定对话。可复制草稿，或在本地会话右侧选择「添加标签页 → 轻应用 → Super Kanban → 使用」后再追加。"); },
    get draft() { return t("将追加到打开工作台的对话。请在确认框核对目标。独立窗口可复制草稿。"); },
  }),
  get captureCurrent() { return miniMaxLive() ? conversations?.captureCurrent ?? null : null; },
  get appendDraft() { return miniMaxLive() ? appendDraft : null; },
});
const root = window.ReactDOM.createRoot(document.getElementById("root"));
const render = () => root.render(h(LocaleBoundary, { render: () => h(BoardErrorBoundary, null,
  h(BoardPage, { host, surface: "page" })) }));
function display({ language, theme }) {
  if (!boardLifetime.active) return;
  document.documentElement.dataset.theme = theme === "dark" ? "dark" : "light";
  document.documentElement.lang = /^zh/i.test(language) ? "zh-Hans" : "en";
  render();
}
ensureStyle();
const stopHints = installActionHints(boardLifetime);
display({ language: navigator.language, theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light" });
let subscription;
try {
  if (miniMaxSupports(app, "host.ui.subscribe", app?.host?.ui?.subscribe)) {
    subscription = app.host.ui.subscribe(display, { onError() {} });
  }
} catch { /* retain system preferences if the host is unavailable */ }
window.addEventListener("pagehide", (event) => {
  if (event.persisted) return;
  retireBoardLifetime(boardLifetime);
  root.unmount();
  stopHints();
  subscription?.dispose?.();
});
