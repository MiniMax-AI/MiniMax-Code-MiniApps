import fs from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { badRequest } from "./http.mjs";
import { t } from "./i18n.mjs";
import { scheduledPackage, streamPackage } from "./board-package.mjs";
import { scheduleTime } from "./schedule-time.mjs";
import { setupWriter, validWriter, LOCK_MAGIC } from "./package-lock.mjs";
import { regular, readSidecar, writeSidecar, unavailable } from "./private-sidecar.mjs";

const name = dir => join(dir, "backup-schedule.json");
const folder = dir => join(dir, "scheduled");
const max = 16384;
const keep = 7;
const validTime = time => typeof time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
const validDay = day => typeof day === "string" && /^\d{4}-\d\d-\d\d$/.test(day);
const pad = n => String(n).padStart(2, "0");
const local = d => [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join("-");
const invalid = () => badRequest(t("定时备份参数无效。"));

function load(dir) {
  const entry = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (entry && !entry.isDirectory()) throw unavailable();
  const data = readSidecar(name(dir), max);
  if (!data) return { revision: "initial", time: "21:00", enabled: false };
  if (data.version !== 1 || typeof data.standalone !== "boolean" || typeof data.enabled !== "boolean" || !validTime(data.time) ||
      !validDay(data.since) || typeof data.revision !== "string" ||
      (data.enabled && !validWriter(data.writer))) throw unavailable();
  return data;
}

export function hasBackupSchedule(dataDir) {
  try {
    return fs.lstatSync(dataDir, { throwIfNoEntry: false })?.isDirectory() &&
      load(join(dataDir, "super-kanban")).enabled;
  } catch { return false; }
}

function history(dir) {
  const entry = fs.lstatSync(folder(dir), { throwIfNoEntry: false });
  if (!entry) return [];
  if (!entry.isDirectory()) throw unavailable();
  return fs.readdirSync(folder(dir)).filter(n => /^\d{4}-\d\d-\d\d\.skpack$/.test(n)).sort().reverse().map(n => {
    const info = regular(join(folder(dir), n), 600 * 1024 ** 2);
    return { day: n.slice(0, 10), bytes: info.size, at: info.mtimeMs };
  });
}

function due(config, now) {
  if (!config.enabled) return "";
  const date = new Date(now);
  if (pad(date.getHours()) + ":" + pad(date.getMinutes()) < config.time) date.setDate(date.getDate() - 1);
  const slot = local(date);
  return slot >= config.since ? slot : "";
}

export function createBackupSchedule(options, now = Date.now) {
  const { store } = options, dir = store.dir;
  let timer, stopped = false, delayed = false, running = null;
  function arm(enabled) {
    if (!enabled || stopped) { clearInterval(timer); timer = null; }
    else if (!timer) {
      timer = setInterval(tick, 30_000);
      timer.unref?.();
    }
  }
  function read() {
    const config = load(dir);
    const { revision, time, enabled } = config;
    arm(enabled);
    const rows = history(dir), at = now();
    const days = new Set(rows.map(row => row.day));
    const slot = due(config, at);
    return { revision, time, enabled, delayed, history: rows,
      clock: scheduleTime(config, at, slot && !days.has(slot), day => days.has(day)) };
  }
  async function collect() {
    const config = load(dir);
    arm(config.enabled);
    const day = due(config, now());
    if (config.enabled && config.standalone !== options.standalone) throw unavailable();
    if (!day || stopped || history(dir).some(r => r.day === day)) return;
    await scheduledPackage(options, config.writer, install => {
      // Recheck under the publication lease after the encrypted file is ready.
      if (stopped || load(dir).revision !== config.revision) return;
      const prior = history(dir);
      if (prior.some(r => r.day === day)) return;
      fs.mkdirSync(folder(dir), { recursive: true, mode: 0o700 });
      install(join(folder(dir), day + ".skpack"));
      // Only rotate complete service-owned files, after successful publication.
      for (const item of prior.slice(keep - 1)) fs.unlinkSync(join(folder(dir), item.day + ".skpack"));
    });
  }
  function tick() {
    if (stopped) return;
    running ??= collect().then(() => { delayed = false; }, () => { delayed = true; })
      .finally(() => { running = null; });
    return running;
  }
  async function command(input) {
    if (stopped) throw unavailable();
    if (input?.op === "read") return read();
    if (input?.op !== "set" || typeof input.enabled !== "boolean" ||
        !validTime(input.time) || typeof input.expectedRevision !== "string") throw invalid();
    const writer = input.enabled && input.password !== undefined ? await setupWriter(input.password) : null;
    store.withCurrentBoard(() => {
      const old = load(dir);
      if (stopped) throw unavailable();
      if (old.revision !== input.expectedRevision)
        throw Object.assign(new Error(t("定时备份设置已变化，请刷新后重试。")), { code: "revision-conflict" });
      if (input.enabled && !writer && !old.enabled) throw invalid();
      writeSidecar(name(dir), { version: 1, standalone: options.standalone, enabled: input.enabled, time: input.time,
        revision: randomUUID(), since: old.enabled ? old.since : local(new Date(now())),
        writer: input.enabled ? writer || old.writer : null }, max);
      arm(input.enabled);
    });
    await running;
    await tick();
    return read();
  }
  async function download(day, res) {
    if (!validDay(day) || !history(dir).some(r => r.day === day)) throw invalid();
    const fd = fs.openSync(join(folder(dir), day + ".skpack"), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const info = fs.fstatSync(fd), header = Buffer.alloc(8);
      if (!info.isFile() || info.nlink !== 1 || fs.readSync(fd, header, 0, 8, 0) !== 8 ||
          header.toString() !== LOCK_MAGIC) throw unavailable();
      await streamPackage(fd, res, day);
    } finally { fs.closeSync(fd); }
  }
  return { start: tick, read, command, download, stop() { stopped = true; arm(false); } };
}
