/* On-demand native reads. No polling, dispatch, board writes or persisted records. */
function useNativeSnapshot(path) {
  const [revision, setRevision] = React.useState(0);
  const [loaded, setLoaded] = React.useState(null);
  const key = path + ":" + revision;
  React.useEffect(() => {
    const controller = new AbortController();
    const fail = () => setLoaded({ key, value:{ availability:"error" } });
    // Some older web views have AbortController, but not AbortSignal.any/timeout.
    const timer = setTimeout(() => { controller.abort(); fail(); }, 12_000);
    apiRequest(path, { signal:controller.signal })
      .then(value => { if (!controller.signal.aborted) setLoaded({ key, value }); })
      .catch(() => { if (!controller.signal.aborted) fail(); })
      .finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key, path]);
  return [loaded?.key === key ? loaded.value : null, () => setRevision(n => n + 1)];
}

// Keep keyboard users in the list (or delivery history) while its old controls unmount.
function useScheduleFocus(result) {
  const region = React.useRef(null), pending = React.useRef(null);
  const perform = (event, read, target) => {
    const node = region.current;
    if (node && node.ownerDocument.activeElement === event.currentTarget) {
      pending.current = target;
      node.focus({ preventScroll:true });
    }
    read();
  };
  React.useLayoutEffect(() => {
    if (!result || !pending.current) return;
    const node = region.current, target = pending.current;
    pending.current = null;
    // Someone may have tabbed out during the read; never pull them back.
    if (node && node.ownerDocument.activeElement === node) {
      node.querySelector(result.availability === "ready" ? target : ".sk-native-retry")?.focus({ preventScroll:target !== ".sk-native-result" });
    }
  }, [result]);
  return [region, perform];
}

function snapshotMoment(value) {
  const date = new Date(value);
  return h("time", { dateTime:value, title:date.toLocaleString(displayLocale(), { timeZoneName:"short" }) },
    date.toLocaleString(displayLocale(), { dateStyle:"short", timeStyle:"short" }));
}
function scheduleStatusMessage(result, retry) {
  if (!result) return h("p", { role:"status", className:"sk-note-tiny" }, t("正在读取 DSH 定时任务…"));
  if (result.availability === "ready") return null;
  const message = result.availability === "unavailable" ? t("当前 DSH 未提供定时任务读取接口。")
    : result.availability === "missing" ? t("这项定时任务已不存在。") : t("暂时读不到定时任务。");
  return h("div", { className:"sk-inline-actions", role:"status" }, message,
    h("button", { className:"sk-btn sk-native-retry", type:"button", onClick:retry }, t("重试")));
}
function NativeScheduleReceipts({ id, openSession }) {
  const [result, retry] = useNativeSnapshot("/native-schedules?id=" + encodeURIComponent(id));
  const [region, perform] = useScheduleFocus(result);
  const notice = scheduleStatusMessage(result,event => perform(event, retry, "button"));
  const props = { className:"sk-native-receipts", role:"group", "aria-label":t("近期投递"), ref:region, tabIndex:-1 };
  if (notice) return h("div", props, notice);
  return h("div", props,
    h("p", { className:"sk-note-tiny" }, t("投递表示消息已送入会话；完成情况请看该次会话。")),
    result.records.length ? h("ul", null, result.records.map(r => h("li", { key:r.messageId },
      snapshotMoment(r.deliveredAt), openSession && h("button", { type:"button", className:"sk-text",
        title:t("打开此次投递的会话"), "aria-label":t("打开此次投递的会话"), onClick:() => openSession(r.sessionId) }, t("打开会话")))))
      : h("p", { className:"sk-note-tiny" }, t("没有可用的投递记录。")),
    result.limited && h("p", { className:"sk-note-tiny" }, t("这里只显示最近保留的记录。")));
}
function NativeScheduleList({ openSession }) {
  const [page, setPage] = React.useState(1), [selected, setSelected] = React.useState(null);
  const [result, retry] = useNativeSnapshot("/native-schedules?page=" + page);
  const id = React.useId();
  const [region, perform] = useScheduleFocus(result);
  const refresh = event => perform(event, retry, ".sk-native-refresh");
  const notice = scheduleStatusMessage(result,refresh);
  const move = (event, n) => perform(event, () => { setSelected(null); setPage(n); }, ".sk-native-result");
  const props = { className:"sk-native-series", role:"group", "aria-label":t("DSH 定时任务"), ref:region, tabIndex:-1 };
  if (notice) return h("div", props, notice);
  return h("div", props,
    h("div", { className:"sk-native-series-meta" }, h("span", null, t("由 DSH 调度，按本机时区显示。")),
      h("button", { type:"button", className:"sk-text sk-native-refresh", onClick:refresh }, t("刷新"))),
    result.entries.length ? h("ul", null, result.entries.map((row,index) => {
      const open = selected === row.id, bodyId = id + "-" + index;
      const state = row.status === "paused" ? t("已暂停") : row.status === "ended" ? t("已结束")
        : row.nextAt ? h(React.Fragment, null, t("下次计划投递"), " ", snapshotMoment(row.nextAt)) : t("未提供下次投递时间");
      const kind = row.repeat === true ? t("重复") : row.repeat === false ? t("单次") : "";
      return h("li", {key:row.id},
        h("button", { type:"button", className:cx("sk-native-series-toggle", index === 0 && "sk-native-result"), "aria-expanded":open,
          "aria-controls":open ? bodyId : undefined, title:t("查看近期投递"), onClick:() => setSelected(open ? null : row.id) },
          h("strong", null, row.title), h("span", null, [kind, t("近期投递")].filter(Boolean).join(" · "), open ? " ▴" : " ▾")),
        h("div", {className:"sk-native-series-meta"}, h("span",null,state),
          row.lastAt && h("span",null,t("最近投递"), " ", snapshotMoment(row.lastAt)),
          row.sessionBusy === true && h("span",null,t("投递会话尚未空闲"))),
        open && h("div", {id:bodyId}, h(NativeScheduleReceipts, {id:row.id,openSession})));
    })) : h("p", { className:"sk-note-tiny sk-native-result", tabIndex:-1 }, page === 1 ? t("DSH 中没有定时任务。") : t("本页没有定时任务。")),
    (page > 1 || result.hasNext) && h("div", {className:"sk-inline-actions"},
      h("button", {type:"button",className:"sk-btn",disabled:page<=1,onClick:event=>move(event,page-1)},t("上一页")),
      h("span", {className:"sk-note-tiny", "aria-live":"polite"}, t("第 {0} 页", [page])),
      h("button", {type:"button",className:"sk-btn",disabled:!result.hasNext,onClick:event=>move(event,page+1)},t("下一页"))));
}
function NativeSchedules({openSession}) {
  const [open, setOpen] = React.useState(false);
  return h("details", { className:"sk-workspace-group sk-native-schedules", onToggle:event=>setOpen(event.currentTarget.open) },
    h("summary", null, t("DSH 定时任务"), h("span", null, t("全部工作区"))),
    open && h(NativeScheduleList, {openSession}));
}
