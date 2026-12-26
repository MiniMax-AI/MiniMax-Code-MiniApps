// A local daily digest for the whole board. This file and its cursor are
// deliberately outside board exports, backups and the model input.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { badRequest } from "./http.mjs";
import { currentAcceptanceReceipt } from "./acceptance.mjs";
import { captureLinks } from "./session-plan.mjs";
import { briefEvents, briefProjects } from "./brief-events.mjs";
import { scheduleTime } from "./schedule-time.mjs";
import { deliveryActions } from "./delivery-versions.mjs";

const FILE = "brief-schedule.json";
const KEEP = 14;
const pad = n => String(n).padStart(2, "0");
const key = date => [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join("-");
const hhmm = date => pad(date.getHours()) + ":" + pad(date.getMinutes());
const validTime = value => typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const validDate = value => typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const number = value => Number.isSafeInteger(value) && value >= 0;
const unavailable = () => Object.assign(new Error("brief-storage-unavailable"), { code: "storage-unavailable" });
const fresh = () => ({ version: 1, revision: "initial", enabled: false, time: "09:00", includeTitles: false,
  since: "", through: "", seen: "", history: [] });
const exact = (object, names) => object && typeof object === "object" && !Array.isArray(object) &&
  Object.keys(object).length === names.length && names.every(name => Object.hasOwn(object, name));
const reasons = ["reply", "revise", "overdue", "blocked", "review", "due", "followup", "priority", "activity"];
const stats = ["active", "accepted", "passed", "revise"];
const snapshot = ["due", "overdue", "blocked", "review"];
const cleanLabel = (value, limit) => String(value || "").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").trim().slice(0, limit).trimEnd();
const rowFields = ["day", "at", "late", "titles", "items", ...stats, ...snapshot];
function fieldsFor(row) {
  return row && Object.hasOwn(row, "followUps") ? [...rowFields, "followUps"] : rowFields;
}
function validGroups(row) {
  if (!exact(row, [...fieldsFor(row), "projects", "moreProjects", "projectNames"]) ||
      typeof row.projectNames !== "boolean" || (row.projectNames && !row.titles) ||
      !Array.isArray(row.projects) || !row.projects.length || row.projects.length > 10 ||
      !number(row.moreProjects) || (row.moreProjects && row.projects.length < 10)) return false;
  return row.projects.every(group => exact(group, ["name", "unassigned", ...stats, "attention", "reason"]) &&
    typeof group.unassigned === "boolean" && typeof group.name === "string" &&
    (row.projectNames && !group.unassigned ? cleanLabel(group.name, 60) === group.name : !group.name) &&
    stats.every(field => number(group[field]) && group[field] <= row[field]) &&
    (group.attention ? reasons.includes(group.reason) && group.reason !== "activity" : group.reason === "") &&
    (row.due === null ? group.attention === null : number(group.attention)));
}
function validSchedule(value) {
  const version2 = value?.version === 2;
  const fields = Object.keys(fresh());
  if (version2) fields.push("includeProjectNames");
  if (!exact(value, fields) || (!version2 && value.version !== 1) || !validTime(value.time) ||
      (version2 && (typeof value.includeProjectNames !== "boolean" || (value.includeProjectNames && !value.includeTitles))) ||
      typeof value.enabled !== "boolean" || typeof value.includeTitles !== "boolean" ||
      typeof value.revision !== "string" || !/^[a-f0-9-]{36}$/.test(value.revision) ||
      ![value.since, value.through, value.seen].every(day => day === "" || validDate(day)) ||
      (value.enabled && !value.since) || !Array.isArray(value.history) || value.history.length > KEEP) return false;
  return value.history.every((row, i) => (exact(row, fieldsFor(row)) || (version2 && validGroups(row))) &&
    (!Object.hasOwn(row, "followUps") || (row.due !== null && number(row.followUps) && row.followUps > 0)) &&
    validDate(row.day) && row.day <= value.through && (!i || row.day < value.history[i - 1].day) &&
    number(row.at) && row.at <= 8640000000000000 && typeof row.late === "boolean" && typeof row.titles === "boolean" &&
    stats.every(name => number(row[name])) && snapshot.every(name => row[name] === null || number(row[name])) &&
    Array.isArray(row.items) && row.items.length <= (row.titles ? 5 : 0) &&
    row.items.every(item => exact(item, ["title", "reason"]) && typeof item.title === "string" &&
      item.title.length <= 120 && reasons.includes(item.reason)));
}

// Calendar slots, not 24-hour offsets. A skipped DST minute runs at the
// next observed minute; a repeated local time never creates two receipts.
function dueDays(value, date) {
  if (!value.enabled) return [];
  const cursor = new Date(date);
  cursor.setHours(12, 0, 0, 0);
  if (hhmm(date) < value.time) cursor.setDate(cursor.getDate() - 1);
  const days = [];
  while (days.length < KEEP) {
    const day = key(cursor);
    if (day < value.since || day <= value.through) break;
    days.push(day);
    cursor.setDate(cursor.getDate() - 1);
  }
  return days;
}

function makeSnapshots(board, days, now, time, includeTitles, includeProjectNames) {
  const date = new Date(now), today = key(date);
  const rows = new Map(days.map(day => {
    const current = day === today ? 0 : null;
    return [day, { day, at: now, late: day !== today || hhmm(date) !== time, titles: includeTitles,
      active: 0, accepted: 0, passed: 0, revise: 0, due: current, overdue: current, blocked: current, review: current, items: [] }];
  }));
  const seen = new Set();
  const records = new Map([...rows.values()].map(row => [row, []]));
  const names = new Map();
  if (includeProjectNames) for (const project of board?.projects || []) {
    names.set(project.id, cleanLabel(project.name, 60));
  }
  const current = rows.get(today);
  for (const task of board?.tasks || []) {
    if (!task?.id || seen.has(task.id) || task.archived) continue;
    seen.add(task.id);
    const receipt = currentAcceptanceReceipt(task);
    const activity = new Map();
    for (const { at, kind } of briefEvents(task, receipt, captureLinks(task))) {
      if (at > now) continue;
      const row = rows.get(key(new Date(at)));
      if (!row) continue;
      if (!activity.has(row)) {
        row.active++;
        activity.set(row, { task, at });
      }
      const record = activity.get(row);
      record.at = Math.max(at, record.at);
      if (kind === "accepted" || kind === "passed" || kind === "revise") {
        row[kind]++;
        record[kind] = (record[kind] || 0) + 1;
      }
    }
    let priority;
    if (current) {
      const open = task.status !== "done";
      const deadline = open && validDate(task.dueDate) && task.dueDate;
      const overdue = deadline && deadline < today, due = deadline === today;
      const blocked = open && (task.status === "blocked" || task.issues?.length);
      const versions = deliveryActions(task);
      const review = versions.length > 0 || (!receipt && (task.needsAcceptanceReview || (open && ["review", "acceptance"].includes(task.attention))));
      const followUp = open && validDate(task.followUpDate) && task.followUpDate <= today;
      if (followUp) current.followUps = (current.followUps || 0) + 1;
      if (due) current.due++;
      if (overdue) current.overdue++;
      if (blocked) current.blocked++;
      if (review) current.review++;
      priority = open && task.attention === "waiting_user" ? "reply" :
        versions.some(version => version.state === "revise") ? "revise" :
          overdue ? "overdue" : blocked ? "blocked" : review ? "review" : due ? "due" :
            followUp ? "followup" :
            open && (task.pinned || ["P0", "P1"].includes(task.priority)) ? "priority" : "";
      if (priority && !activity.has(current)) activity.set(current, { task, at: 0 });
    }
    const title = includeTitles && cleanLabel(task.title, 120);
    for (const [row, record] of activity) {
      const reason = row === current && priority || "activity";
      if (reason !== "activity") record.rank = reasons.indexOf(reason);
      records.get(row).push(record);
      if (!title) continue;
      row.items.push({ title, reason, at: record.at });
      row.items.sort((a, b) => reasons.indexOf(a.reason) - reasons.indexOf(b.reason) || b.at - a.at);
      if (row.items.length > 5) row.items.pop();
    }
  }
  for (const row of rows.values()) {
    row.items = row.items.map(({ title, reason }) => ({ title, reason }));
    const groups = briefProjects(records.get(row));
    if (!groups.length) continue;
    // Never persist project IDs or task references in this sidecar.
    row.projectNames = !!includeProjectNames;
    row.projects = groups.slice(0, 10).map(({ id, active, accepted, passed, revise, attention, rank }) => ({
      name: names.get(id) || "", unassigned: !id, active, accepted, passed, revise,
      attention: row === current ? attention : null, reason: reasons[rank] || "",
    }));
    row.moreProjects = groups.length - row.projects.length;
  }
  return [...rows.values()];
}

// Never follow user-supplied redirects into another data directory. Older
// clients do not know this private file and cannot opt a restored board in.
function readLocal(file, max = Infinity) {
  const entry = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!entry) return null;
  if (!entry.isFile() || entry.nlink !== 1 || entry.size > max) throw unavailable();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const actual = fs.fstatSync(fd);
    if (!actual.isFile() || actual.nlink !== 1 || actual.size > max) throw unavailable();
    const result = JSON.parse(fs.readFileSync(fd, "utf8"));
    if (!result) throw unavailable();
    return result;
  } finally { fs.closeSync(fd); }
}

function readSettings(dir) {
  const folder = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!folder) return fresh();
  if (!folder.isDirectory()) throw unavailable();
  // A fortnight of ten project names and five titles per day, including
  // the worst case of UTF-16 code units escaped by JSON.stringify.
  const data = readLocal(path.join(dir, FILE), 192 * 1024);
  if (!data) return fresh();
  if (!validSchedule(data)) throw unavailable();
  return data;
}

export function hasBriefSchedule(dataDir) {
  try {
    return fs.lstatSync(dataDir, { throwIfNoEntry: false })?.isDirectory() &&
      readSettings(path.join(dataDir, "super-kanban")).enabled;
  } catch { return false; }
}

function save(dir, data) {
  if (data.includeProjectNames || data.history.some(row => row.projects)) {
    data.version = 2;
    data.includeProjectNames ??= false;
  } else {
    data.version = 1;
    delete data.includeProjectNames;
  }
  data.revision = randomUUID();
  if (!validSchedule(data)) throw unavailable();
  const file = path.join(dir, FILE), temp = file + "." + data.revision + ".tmp";
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify(data), "utf8");
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
    if (process.platform !== "win32") {
      const parent = fs.openSync(dir, "r");
      try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
    }
  } catch (err) {
    try { fs.unlinkSync(temp); } catch {}
    throw err;
  }
}

export function createBriefSchedule(store, { now = Date.now, repeat = setInterval, cancel = clearInterval } = {}) {
  let timer = null, stopped = false, delayed = false;
  const arm = enabled => {
    if (enabled && !stopped && timer === null) {
      timer = repeat(tick, 15000);
      timer.unref?.();
    } else if (!enabled && timer !== null) {
      cancel(timer);
      timer = null;
    }
  };
  function view(data, summary = false) {
    const { revision, enabled, time, includeTitles, history, seen } = data;
    const at = now();
    return { revision, enabled, time, includeTitles, includeProjectNames: !!data.includeProjectNames,
      clock: scheduleTime(data, at, dueDays(data, new Date(at)).length, day => day <= data.through),
      delayed, unread: history.filter(row => row.day > seen).length,
      latest: history[0]?.day || "", ...(summary ? {} : { history }) };
  }
  function read(summary = false) {
    const data = readSettings(store.dir);
    arm(data.enabled);
    return view(data, summary);
  }
  function collect(data, at) {
    const days = dueDays(data, new Date(at));
    if (!days.length) return false;
    // Under the same lease as task writes, read the latest committed board.
    // A stale second service must never summarize its old in-memory revision.
    const board = readLocal(store.stateFile);
    if (board && !Array.isArray(board.tasks)) throw unavailable();
    const reports = makeSnapshots(board, days, at, data.time, data.includeTitles, data.includeProjectNames);
    data.history = reports.concat(data.history).slice(0, KEEP);
    data.through = days[0];
    return true;
  }
  function tick() {
    if (stopped) return;
    try {
      const data = readSettings(store.dir);
      arm(data.enabled);
      if (dueDays(data, new Date(now())).length) store.withBoardLease(() => {
        const current = readSettings(store.dir);
        if (collect(current, now())) save(store.dir, current);
        arm(current.enabled);
      });
      delayed = false;
    } catch { delayed = true; }
  }
  function command(input) {
    if (stopped) throw unavailable();
    if (input?.op === "read") return read();
    const setting = input?.op === "set";
    if (!["set", "clear", "seen"].includes(input?.op) || typeof input.expectedRevision !== "string" ||
        (setting && (typeof input.enabled !== "boolean" || !validTime(input.time) ||
          (input.includeTitles !== undefined && typeof input.includeTitles !== "boolean") ||
          (input.includeProjectNames !== undefined && typeof input.includeProjectNames !== "boolean") ||
          (input.includeProjectNames && !input.includeTitles)))) throw badRequest("invalid-brief-settings");
    return store.withBoardLease(() => {
      const data = readSettings(store.dir);
      if (input.expectedRevision !== data.revision) {
        throw Object.assign(new Error("brief-changed"), { code: "revision-conflict" });
      }
      const at = now();
      if (setting) {
        if (input.enabled && !data.enabled) data.since = key(new Date(at));
        data.enabled = input.enabled;
        data.time = input.time;
        data.includeTitles = input.includeTitles === true;
        data.includeProjectNames = input.includeProjectNames === true;
        if (data.enabled) collect(data, at);
      } else if (input.op === "clear") {
        data.history = [];
        data.through = dueDays(data, new Date(at))[0] || data.through;
        data.seen = data.through;
      } else data.seen = data.through;
      save(store.dir, data);
      delayed = false;
      arm(data.enabled);
      return view(data);
    });
  }
  return { start: tick, read, command, stop() { stopped = true; arm(false); } };
}
