// The desktop owner may copy commands to run locally. No UI action can
// register a job or forward a path, password or command to an OS process.
function BackupAgent({ busy, run, enabled }) {
  const [info, setInfo] = React.useState(null);
  const [action, setAction] = React.useState("status");
  const [shown, setShown] = React.useState(false);
  const [notice, setNotice] = React.useState("");
  const hide = () => { setShown(false); setNotice(""); };
  const inspect = () => run(async () => {
    hide();
    const { data } = await packageRequest("/backup-schedule", { op: "agent" });
    setInfo(data);
    setAction(data.state === "missing" && enabled ? "install" : "status");
  }, null, false);
  const labels = { install: t("安装调度"), status: t("检查状态"), uninstall: t("卸载调度") };
  const hints = {
    install: t("只安装当前看板的用户级任务。时间和口令仍在上方设置。"),
    status: t("active 表示已加载，inactive 表示未加载，stale 表示路径或最近运行异常。"),
    uninstall: t("只移除系统调度。已保存的快照和应用内备份计划会保留。"),
  };
  const statuses = {
    installed: t("已发现调度文件。请运行检查命令核实加载状态。"),
    missing: t("尚未安装系统调度。"),
    stale: t("安装路径已变化，请先卸载旧调度再安装。"),
    unsupported: t("当前仅支持 macOS 用户级调度。"),
    unavailable: t("无法安全读取调度，请检查当前系统账户和文件权限。"),
  };
  const selected = !enabled && action === "install" ? "status" : action;
  const command = info?.commands?.[selected];
  const control = (label, onClick) => h("button", { type: "button", className: "sk-btn", disabled: busy, onClick }, label);
  const copy = async () => {
    const copied = await copyToClipboard(command);
    setNotice(copied ? t("调度命令已复制") : t("浏览器拦截了剪贴板，请手动复制"));
  };
  return h("section", { className: "sk-backup-agent" },
    h("header", null, h("strong", null, t("退出应用后备份")),
      info ? control(t("收起调度"), () => { hide(); setInfo(null); }) : control(t("查看系统调度"), inspect)),
    info && h("p", { role: "status" }, statuses[info.state] || statuses.unavailable),
    command && h(React.Fragment, null,
      h("p", { className: "sub" }, t("登录 Mac 后，系统每分钟检查一次备份计划。休眠或关机期间错过的备份会在下次检查时补一份。")),
      !enabled && h("p", null, t("定时备份已关闭。开启后才能安装或生成快照。")),
      h("div", { className: "sk-inline-actions" },
        h("select", { className: "sk-select", value: selected, "aria-label": t("系统调度命令"), disabled: busy,
          onChange: e => { hide(); setAction(e.target.value); } },
          ...Object.keys(labels).map(key => h("option", { key, value: key,
            disabled: (key === "install" && (!enabled || info.state === "stale")) ||
              (key === "uninstall" && info.state === "missing") }, labels[key]))),
        control(shown ? t("隐藏命令") : t("显示命令"), () => shown ? hide() : setShown(true))),
      h("p", { className: "sub" }, hints[selected]),
      shown && h(React.Fragment, null,
        h("p", { className: "sub" }, t("请在看板服务所在的 Mac 上用终端运行，需要 Node.js 22.19 或更高版本。命令含本机路径，请勿分享。")),
        h("pre", null, command),
        notice && h("p", { role: "status" }, notice)),
      h("div", { className: "sk-inline-actions" },
        shown && control(t("复制命令"), copy),
        control(t("刷新调度状态"), inspect))));
}
