// Keep the daily view and the seven-day review on the same definitions.
// A version decision belongs to one output. It never signs off on its task.
function reviewDate(value) {
  return typeof value === "string" && /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value ? value : "";
}

function reviewTaskFacts(task, signal, today) {
  const status = STATUS_ORDER.includes(task.status) ? task.status : "backlog";
  const done = status === "done";
  const receipt = currentAcceptanceReceipt(task);
  const section = signal && attentionSection(signal);
  // A live request belongs to its own session. A second running session
  // must not suppress that request. Persisted attention alone can be stale.
  const reply = !!task.pendingSessions?.length ||
    (!done && !taskRunningLabel(task) && (section === "reply" || task.attention === "waiting_user"));
  const blocked = !done && (status === "blocked" || !!task.issues?.length || section === "unblock");
  const review = !receipt && (task.needsAcceptanceReview === true || section === "review" ||
    (!done && !taskRunningLabel(task) && ["review", "acceptance"].includes(task.attention)));
  const due = done ? "" : reviewDate(task.dueDate);
  const versions = { accepted: 0, revise: 0, pending: 0, changed: 0 };
  // Use the inventory's source check. A retired file stays in the event
  // history, but its previous approval cannot apply to a replacement.
  for (const row of deliveryActions(task, true)) versions[row.state]++;
  return { status, done, receipt, reply, blocked, review, due, overdue: !!due && due < today, followUp: taskFollowUpDue(task, today), versions };
}

// Calendar boundaries are local. A day can be shorter or longer than 24 hours.
function reviewCalendar(now, count) {
  const date = new Date(now);
  return Array.from({ length: count }, () => {
    // Midnight can be skipped. Resolve each boundary independently so a
    // 01:00 start never carries into the previous day's calculation.
    date.setHours(0, 0, 0, 0);
    const row = { day: localDateKey(date), start: date.getTime() };
    date.setTime(row.start - 1);
    return row;
  });
}

function reviewWeek(now) {
  return reviewCalendar(now, 7).map(day => ({ ...day, active: 0, accepted: 0, passed: 0, revise: 0 }));
}

// A task can have multiple captures, versions and moves in one local day.
// Count each task once per date, each verdict once per version. The latest
// observed move is the one to show, even after repeated back-and-forth.
function reviewActivity(task, receipt, days, now) {
  const rows = new Map();
  for (const { at, kind, status } of briefEvents(task, receipt, captureLinks(task), task.reviewTools)) {
    if (at > now || at < days.at(-1).start) continue;
    const day = days.find(item => item.start <= at);
    let row = rows.get(day);
    if (!row) {
      row = { task, at, kinds: new Set() };
      rows.set(day, row);
      day.active++;
    }
    row.at = Math.max(row.at, at);
    if (kind) row.kinds.add(kind);
    if (kind === "moved" && at >= (row.move?.at || 0)) row.move = { at, status };
    if (kind === "accepted" || kind === "passed" || kind === "revise") {
      day[kind]++;
      row[kind] = (row[kind] || 0) + 1;
    }
  }
  return rows;
}

function reviewDayLegend() {
  return t("只列有活动的日期，每天依次为活动任务数 / 有效整项验收数 / 版本通过数 / 版本退修数。活动包含手动编辑，不代表完成。");
}

function reviewDaySeries(days) {
  return days.filter(day => day.active).reverse().map(({ day, active, accepted, passed, revise }) =>
    day + " " + [active, accepted, passed, revise].join("/")).join(" · ");
}

function ReviewDays({ days }) {
  if (!days?.some(day => day.active)) return null;
  return h("details", { className: "sk-retro-index sk-review-days" },
    h("summary", null, t("逐日记录 · {0} 至 {1}", [days.at(-1).day, days[0].day])),
    h("p", { className: "sub" }, t("同一任务每天只计一次活动，七天合计也只计一次。整项验收只计仍有效的记录。")),
    days.map(day => h("div", { key: day.day },
      h("time", { dateTime: day.day }, day.day), h("span", null, briefProjectStats(day, false)))));
}

function versionReviewLine(versions) {
  return t("各交付物的最新版本 · 通过 {0} · 需修改 {1} · 待验收 {2}",
    [versions.accepted, versions.revise, versions.pending]) +
    (versions.changed ? " · " + t("来源有变化") + " " + versions.changed : "");
}
