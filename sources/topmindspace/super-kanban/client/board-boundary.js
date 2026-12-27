/* ============================= error boundary ========================= */

/**
 * 极简错误边界：插件面板任一 render 抛错时只坏这一块，不白屏整个 DSH。
 * 优先让用户在当前看板内重试，避免刷新宿主窗口里的其他工作。
 */
class BoardErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    // 浮层出错时静默退出，避免错误页盖住整个 DSH 窗口。
    if (this.props.quiet) return null;
    const message = String((this.state.error && this.state.error.message) || this.state.error || t("未知错误"));
    return h(
      "div",
      { className: "sk-page", role: "alert", "data-super-kanban": "error" },
      h(
        "div",
        { className: "sk-empty-v3", style: { marginTop: "18vh" } },
        h("p", { className: "sk-error-title" }, h(Icon, { name: "alert", size: 14 }), t("看板加载出错")),
        h("p", { className: "sk-error-detail" }, message),
        h(
          "div",
          { className: "sk-inline-actions" },
          h("button", { type: "button", className: "sk-btn primary", onClick: () => this.setState({ error: null }) }, t("重试")),
          h(
            "button",
            { type: "button", className: "sk-btn", onClick: () => window.location.reload() },
            h(Icon, { name: "refresh", size: 12 }),
            t("重新加载"),
          ),
        ),
      ),
    );
  }
}
