import fs from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { t } from "./i18n.mjs";
import { badRequest, conflict } from "./http.mjs";
import { regular, readSidecar, writeSidecar, unavailable } from "./private-sidecar.mjs";
import { withRelay, validCode } from "./paired-relay.mjs";
import { receivePairedPackage, sendPairedPackage } from "./board-package.mjs";
import { checkPairedLedger, pairedReceipt, openPairedLedger, syncReceipts } from "./sync-ledger.mjs";

const config = dir => join(dir, "paired-sync.json");
const permission = dir => join(dir, "paired-exchange.json");
const limit = 4096;
// An existing pairing, a restored board and consent for a single invitation
// never grant the Mini App access outside its own data directory.
function exchangeEnabled(dir) {
  try { return readSidecar(permission(dir), limit)?.enabled === true; }
  catch { return false; }
}
const denied = message => Object.assign(new Error(message), { code: "pairing-forbidden" });
const expired = () => badRequest(t("配对码无效、已使用或已过期。请在另一端重新生成。"));
const stale = () => conflict(t("配对状态已变化，请刷新后重试。"));
const stamp = path => {
  const f = fs.lstatSync(path, { throwIfNoEntry: false, bigint: true });
  return f ? String(f.ino) + "/" + f.mtimeNs + "/" + f.size : "";
};

export function hasPairedSync(dataDir) {
  const dir = join(dataDir, "super-kanban");
  return [dataDir, dir].every(d => fs.lstatSync(d, { throwIfNoEntry: false })?.isDirectory()) &&
    exchangeEnabled(dir) && !!fs.lstatSync(config(dir), { throwIfNoEntry: false })?.isFile();
}

export function createPairedSync(options) {
  const { store, current, standalone } = options;
  const allowed = () => !standalone || exchangeEnabled(store.dir);
  const forbidden = () => denied(t("请先开启「允许同机配对」。"));
  function home() {
    // Large transfers release and reacquire the relay across an async gap.
    if (!allowed()) throw forbidden();
    return options.syncHome || homedir();
  }
  const host = standalone ? "minimax" : "dsh", peer = standalone ? "dsh" : "minimax";
  const file = config(store.dir);
  const ledger = join(store.dir, "paired-ledger.json");
  const archive = join(store.dir, "delivery-files.sqlite");
  let timer, checked, lastStamp, issue, attention, sending;
  let stopped = false;
  const off = { state: "off", revision: "initial" };

  function load() {
    const local = readSidecar(file, limit);
    if (local && (local.host !== host || !validCode(local.secret) || !local.id)) throw unavailable();
    return local;
  }
  function enter(input) {
    const invite = input.op === "invite";
    if (input.consent !== true) throw badRequest(t("请先确认同步范围。"));
    const secret = invite ? randomBytes(32).toString("base64url") : input.code;
    if (!validCode(secret)) throw expired();
    const local = { secret, host, id: randomUUID() };
    try {
      const status = withRelay(home(), secret, invite, relay => {
        const { record } = relay;
        if (invite) record.expires = Date.now() + 600000;
        else if (!record.members[peer] || record.members[host] || record.closed || record.expires <= Date.now()) throw expired();
        store.withCurrentBoard(() => {
          if (load()) throw stale();
          openPairedLedger(store.dir, current(), relay.channel);
          record.members[host] = { id: local.id, revision: randomUUID(), paused: false };
          writeSidecar(file, local, limit);
          try { relay.save(); }
          catch (err) { fs.unlinkSync(file); throw err; }
        });
        return describe(record);
      });
      lastStamp = checked = issue = null;
      start();
      return { ...status, ...(invite && { code: secret }) };
    } catch (err) {
      if (!invite && !["storage-busy", "storage-conflict", "busy"].includes(err.code)) throw expired();
      throw err;
    }
  }

  function describe(record) {
    const me = record.members[host];
    const state = record.closed ? "closed" : record.members[peer] ? "active"
      : record.expires <= Date.now() ? "expired" : "invited";
    return { state, revision: me.revision, expires: record.expires, paused: me.paused,
      peerPaused: !!record.members[peer]?.paused, pending: record.pending, checked,
      received: record.received[host], sent: record.sent[host],
      peerReceived: record.received[peer], issue };
  }

  function exchange(relay, input, local) {
    const { record, channel } = relay;
    const pending = record.pending;
    const review = input.op === "review", resolve = input.op === "resolve";
    const state = current();
    // A reader can pin a WAL snapshot across many attachment-only commits,
    // leaving the main file untouched. Remember the stamps from before the
    // scan so a later write cannot be mistaken for part of this packet.
    const files = [stamp(archive), stamp(archive + "-wal")];
    const revision = () => [channel, current().savedAt, stamp(ledger), ...files].join(":");
    const dirty = revision() !== lastStamp;
    // Small packets finish under this lease. Large transfers reacquire the
    // relay before taking the board lease and recheck both members first.
    let held = true;
    function guarded(work) {
      const run = target => {
        if (stopped || load()?.id !== local.id || !isDeepStrictEqual(record, target.record)) throw stale();
        return { record: target.record, preview: work(target) };
      };
      return held ? run(relay) : withRelay(home(), local.secret, false, run);
    }
    if (review || resolve) {
      if (!pending?.count || pending.host !== peer || pending.packet !== input.packet) throw stale();
      if (resolve && (typeof input.backupHash !== "string" || !input.choices || typeof input.choices !== "object" ||
          Array.isArray(input.choices))) throw stale();
    }
    if (pending) {
      if (pending.host === host || (pending.count && !review && !resolve)) {
        if (dirty || issue === "reset") checkPairedLedger(store.dir, state, channel, record.sent[host]?.packet);
        return;
      }
      checkPairedLedger(store.dir, state, channel, record.sent[host]?.packet);
      const applied = pairedReceipt(store.dir, state, channel, pending.packet);
      const finish = apply => guarded(target => {
        const result = apply?.();
        if (result?.pending) {
          target.record.pending.count = Math.max(1, result.conflicts.length + result.summary.skipped + result.skippedFiles +
            (result.summary.partial || 0) + (result.summary.parallelActions || 0));
          target.save();
          return review ? result : undefined;
        }
        target.record.received[host] = { sequence: pending.sequence, at: Date.now() };
        delete target.record.pending;
        target.save();
        target.clear();
        lastStamp = null;
      });
      if (applied) return finish();
      const received = receivePairedPackage(options, channel, pending, relay.reader(),
        review ? { previewOnly: true } : resolve ? input : null, finish);
      held = false;
      return received;
    }
    if (!dirty && input.op !== "run") return;
    // If the process exited between publishing its ledger and the shared
    // manifest, never send a delta referring to an undelivered parent.
    const reset = checkPairedLedger(store.dir, state, channel, record.sent[host]?.packet);
    const staged = sendPairedPackage(options, channel, reset, relay.writer, (transfer, commit) =>
      guarded(target => {
        commit(target.publish);
        target.record.sent[host] = { ...transfer, at: Date.now() };
        target.record.pending = { ...transfer, host, count: 0 };
        target.save();
        lastStamp = revision();
      }));
    held = false;
    if (staged?.then) return staged;
    if (!staged) lastStamp = revision();
  }

  function command(input) {
    if (stopped) throw Object.assign(new Error(t("服务已停止")), { code: "stopped" });
    if (input?.op === "receipts") return syncReceipts(store.dir, current());
    if (input?.op === "setExchange") {
      if (!standalone) throw denied(t("该请求不支持此操作"));
      if (typeof input.enabled !== "boolean") throw badRequest("invalid-command");
      // Drain an in-flight background packet before acknowledging revocation.
      if (sending) return sending.catch(() => {}).then(() => command(input));
      store.withBoardLease(() => writeSidecar(permission(store.dir), { enabled: input.enabled }, limit));
      if (input.enabled) start();
      else disarm();
      input = { op: "read" };
    }
    const status = perform(input);
    if (status?.then) return sending = status.then(notify).finally(() => { sending = null; });
    return notify(status);
  }
  function notify(status) {
    if (stopped) return off;
    const attentionNeeded = status.state === "error" ||
      status.state === "active" && status.issue && status.issue !== "busy";
    const next = attentionNeeded ? -1 :
      status.state === "active" && status.pending?.host === peer ? status.pending.count : 0;
    if (next !== (attention || 0)) {
      attention = next;
      options.onAttention?.();
    }
    return standalone ? { ...status, exchangeEnabled: allowed() } : status;
  }

  function perform(input) {
    const op = input?.op;
    if (!allowed()) {
      disarm();
      if (op === "read" || op === "tick") return off;
      throw forbidden();
    }
    const local = load();
    if (!local) {
      if (op === "read" || op === "tick") return off;
      if (op === "invite" || op === "join") return enter(input);
      throw stale();
    }
    if (op === "forget") {
      if (input.revision !== local.id) throw stale();
      // Only available for a missing or damaged exchange. Never recreate it.
      let reachable = false;
      try { withRelay(home(), local.secret, false, () => { reachable = true; }); }
      catch (err) { if (err.code === "storage-busy") throw err; }
      if (reachable) throw stale();
      return forget(local);
    }
    try {
      return withRelay(home(), local.secret, false, relay => {
        const { record } = relay;
        const me = record.members[host];
        if (!me || me.id !== local.id || load()?.id !== local.id) throw stale();
        if (op === "read") return describe(record);
        if (op !== "tick" && input.revision !== me.revision) throw stale();
        if (op === "unlink") {
          record.closed = true;
          delete record.pending;
          relay.save();
          try { relay.clear(); } catch { /* never follow or remove a substituted file */ }
          return forget(local);
        }
        if (describe(record).state !== "active") {
          if (op === "tick") return describe(record);
          throw stale();
        }
        if (op === "pause" || op === "resume") {
          me.paused = op === "pause";
          me.revision = randomUUID();
          relay.save();
        } else if (["run", "tick", "review", "resolve"].includes(op)) {
          if (me.paused || record.members[peer].paused) {
            if (op !== "tick") throw stale();
          } else if (sending) {
            return { ...describe(record), issue: "busy" };
          } else {
            const done = result => {
              checked = Date.now();
              issue = null;
              return { ...describe(result?.record || record), preview: result?.preview };
            };
            const failed = (err, async) => {
              if (stopped) return off;
              if (op === "review" || op === "resolve") {
                if (err.code === "pair-reset") throw stale();
                throw err;
              }
              issue = err.fileConflict ? "file" : err.code === "pair-reset" ? "reset"
                : ["busy", "storage-busy", "revision-conflict"].includes(err.code) ? "busy" : "failed";
              return async ? perform({ op: "read" }) : describe(record);
            };
            try {
              const result = exchange(relay, input, local);
              return result?.then ? result.then(done, err => failed(err, true)) : done(result);
            } catch (err) { return failed(err, false); }
          }
        } else throw stale();
        return describe(record);
      });
    } catch (err) {
      if (op !== "read" || err.code === "storage-busy") throw err;
      return { state: "error", revision: local.id };
    }
  }

  function forget(local) {
    store.withBoardLease(() => {
      if (load()?.id !== local.id) throw stale();
      if (regular(ledger, 64 * 1024 ** 2)) fs.unlinkSync(ledger);
      fs.unlinkSync(file);
    });
    disarm();
    lastStamp = checked = issue = null;
    return off;
  }
  function tick() {
    if (stopped || sending) return;
    try {
      const status = command({ op: "tick" });
      if (status?.then) status.catch(reportFailure);
      else if (status.state === "off") disarm();
    } catch (error) { reportFailure(error); }
  }
  function reportFailure(error) {
    if (!stopped && error.code !== "storage-busy" && attention !== -1) {
      attention = -1;
      options.onAttention?.();
    }
  }
  function disarm() { clearInterval(timer); timer = null; }
  function stop() { stopped = true; disarm(); }
  function start() {
    if (stopped || timer || !allowed() || !fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return;
    const active = timer = setInterval(tick, 10000);
    active.unref();
    queueMicrotask(() => { if (active === timer) tick(); });
  }
  return { start, stop, command, attention: () => attention || 0 };
}
