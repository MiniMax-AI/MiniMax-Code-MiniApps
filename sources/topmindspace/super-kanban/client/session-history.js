// Reply snapshots are ephemeral, scoped to an inbox row. No transcript or
// user-authored edits are used as evidence of a previous assistant turn.
function replySnapshot(insight, stamp) {
  if (!insight) return null;
  return { stamp, summary: insight.summary, status: insight.status, reason: insight.reason,
    review: insight.review, nextSteps: insight.nextSteps, refs: insight.artifacts.map(item => item.ref), dueDate: insight.dueDate };
}

function priorReply(row, old) {
  if (row.prior) return row.prior;
  if (!old?.last) return null;
  const last = old.last, next = row.last;
  if (!next) return old.prior;
  // An observed final reply and a get() call can describe the same turn.
  // Ignore time alone, and don't compare a repeated read to itself.
  const comparable = ({ stamp, ...facts }) => JSON.stringify(facts);
  return comparable(next) === comparable(last) ? old.prior : last;
}

function mergeSessionRows(previous, incoming, replace = false) {
  const index = new Map(previous.map(row => [row.id, row]));
  const next = replace ? new Map(previous.filter(item => item.order > replace).map(item => [item.id, item])) : new Map(index);
  for (const value of incoming) {
    const old = index.get(value.id);
    // Receipt time of a live notification is not the host modification time.
    if (old && (old.order > value.order || (!value.event && old.hostStamp > value.stamp && value.stamp > 0))) {
      next.set(old.id, old);
      continue;
    }
    const newStamp = value.stamp && old?.hostStamp !== value.stamp;
    const changed = !old || newStamp || old.status !== value.status || value.event;
    const keep = !changed && !value.selected;
    const prior = priorReply(value, old);
    next.set(value.id, { ...value, title: value.title || old?.title || t("未命名会话"),
      workspaceTitle: value.workspaceTitle || (value.event ? old?.workspaceTitle : ""),
      hostStamp: value.event ? old?.hostStamp : value.stamp,
      hidden: !changed && old.hidden, seen: !changed && old.seen,
      last: value.last || old?.last, prior, proposal: value.proposal || (keep ? old?.proposal : null) });
  }
  // A full cache of unrelated, more recent rows must not evict a requested
  // catch-up result with an older or unknown timestamp. Keep newer events too.
  const rows = [...next.values()];
  const byTime = (a, b) => b.stamp - a.stamp || b.order - a.order;
  if (rows.length > 50) {
    rows.sort((a, b) => b.order - a.order || byTime(a, b));
    rows.length = 50;
  }
  return rows.sort(byTime);
}

function sessionWatermark(task, row) {
  if (!task) return 0;
  if (row.key) return captureLinks(task).find(link => link.key === row.key)?.stamp || 0;
  const links = task.sessions || [];
  const link = links.find(item => item.id === row.id);
  return link?.inboxStamp || (task.sessionContext?.sessionId === row.id && task.sessionContext.lastActivityAt) ||
    (links.length <= 1 && task.lastActivityAt) || 0;
}

function catchupScope(tasks, standalone) {
  const links = new Set();
  for (const task of tasks) {
    if (task.archived || task.status === "done") continue;
    if (standalone) {
      for (const link of captureLinks(task)) links.add(link.key);
    } else {
      if (task.primarySessionId) links.add(task.primarySessionId);
      for (const item of task.sessions || []) if (item.id) links.add(item.id);
    }
  }
  return links;
}

function catchupReport(rows, tasks, standalone, owner) {
  const missing = catchupScope(tasks, standalone);
  const matches = [], ids = new Set();
  let uncertain = 0, newer = 0;
  for (const row of rows) {
    const key = standalone ? row.key : row.id;
    const task = owner(row);
    if (!task || task.archived || task.status === "done" || !missing.delete(key)) continue;
    matches.push(row);
    const seen = sessionWatermark(task, row);
    if (!row.stamp || !seen) uncertain++;
    else if (row.stamp > seen) newer++;
    else continue;
    ids.add(row.id);
  }
  return { matches, ids, uncertain, newer, missing: missing.size };
}

function replyChanges(previous, insight) {
  if (!previous) return null;
  const next = replySnapshot(insight);
  const key = text => text.trim().normalize("NFC").replace(/\s+/g, " ").replace(/[。.!！]$/, "");
  const difference = (a, b) => a.filter(line => !b.some(other => key(other) === key(line)));
  const oldSteps = previous.nextSteps, steps = next.nextSteps;
  return {
    state: next.reason !== previous.reason || next.status !== previous.status || next.review !== previous.review,
    summary: key(next.summary) !== key(previous.summary),
    date: next.dueDate && next.dueDate !== previous.dueDate,
    dateOmitted: !!previous.dueDate && !next.dueDate,
    added: difference(steps, oldSteps), omitted: difference(oldSteps, steps),
    refs: next.refs.filter(path => !previous.refs.includes(path)),
  };
}

function ReplyComparison({ draft }) {
  const { task, prior, insight } = draft;
  if (!prior && !task) return null;
  const diff = replyChanges(prior, insight);
  const heading = draft.priorFromHost ? t("与上一回合对比") : prior ? t("与上次看到的回复对比") : t("与已保存的任务对比");
  const lines = (label, items) => items.length > 0 && h("div", null,
    h("strong", null, label), h("ul", null, items.map(item => h("li", { key: item }, item))));
  const changed = diff && (diff.state || diff.summary || diff.date || diff.dateOmitted || diff.added.length || diff.omitted.length || diff.refs.length);
  const last = prior?.stamp || sessionWatermark(task, draft.row);
  return h("details", { className: "sk-review-diff sk-reply-changes" },
    h("summary", null, heading, diff?.dateOmitted ? " · " + (task?.dueDate ?
      t("本次没提日期，沿用原到期日 {0}", [task.dueDate]) : t("本次没提日期，上次提到 {0}", [prior.dueDate])) :
      diff && !changed ? " · " + t("未发现新变化") : ""),
    last > 0 && h("small", null, new Date(last).toLocaleString(displayLocale())),
    !prior ? h(React.Fragment, null,
      h("p", { className: "sub" }, t("没有上轮快照。这里对照卡片现状，未补回中间回合。")),
      h("div", null, STATUS_META[task.status].label + " → " + insight.reason),
      task.notes && h("pre", null, task.notes.slice(-600)),
      lines(t("新提及的引用"), insight.artifacts.map(file => file.ref).filter(ref => !task.reportedFiles?.includes(ref)))) :
      h(React.Fragment, null,
        diff.state && h("div", null, prior.reason + " → " + insight.reason),
        diff.summary && h("div", null, h("strong", null, t("此前进展")), h("pre", null, prior.summary || "—"),
          h("strong", null, t("本次进展")), h("pre", null, insight.summary || "—")),
        diff.date && h("div", null, t("到期日") + " · " + (prior.dueDate ? prior.dueDate + " → " : "") + insight.dueDate),
        lines(t("新增下一步"), diff.added), lines(t("本次未再提及，仍需确认"), diff.omitted),
        lines(t("新提及的引用"), diff.refs),
        !draft.priorFromHost && h("p", { className: "sub" }, t("只对比实际看到的回复，期间可能还有其他回合。"))));
}
