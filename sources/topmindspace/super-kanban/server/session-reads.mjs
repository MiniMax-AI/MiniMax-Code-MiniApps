/** Owner HTTP reads: one lazy worker per service; the host never decompresses a transcript. */
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { currentLanguage, runWithLanguage } from "./i18n.mjs";
import { readTaskProjection } from "./session-task-read.mjs";
import { createSessionSource, currentTurnEnd, latestOwnerIntentSeq, turnOutcome } from "./sessions.mjs";

export const MAX_SESSION_READS = 9; // one active and at most eight queued
const serviceError = (code) => Object.assign(new Error(code), { code });
const unavailable = () => serviceError("session-read-unavailable");

// Cold/invalid segment rows shadow legacy files and are omitted individually.
// Verified rows remain usable, but an absent row is never an offline fallback.
export const knownSessionRowsUsable = result => result.complete || (result.segmented && !result.inaccessible);

// The public event list omits starts and successful ends. Return only the
// bounds, never a second copy of a reply or text outside the requested page.
function reviewTurns(parsed) {
  if (parsed.delegatedTask || parsed.diagnostics.length) return { unavailable: true };
  const seed = parsed.archiveHeader.lastSeedSeq;
  const ends = parsed.turnEnds;
  const intent = latestOwnerIntentSeq(parsed);
  const ended = currentTurnEnd(parsed);
  const current = !parsed.isLive && ended?.seq > Math.max(seed, intent);
  function range(offset) {
    const end = ends.at(-1 - offset);
    // A human may take over a delegated maintenance thread. Its old replies
    // predate the first owner message and cannot serve as a personal baseline.
    if (!end || end.seq <= seed || parsed.users[0]?.seq > end.seq) return null;
    const floor = Math.max(seed, ends.at(-2 - offset)?.seq || 0,
      parsed.turnStarts.findLast(item => item.seq < end.seq)?.seq || 0);
    // An owner can amend the request mid-turn. A reply before that amendment
    // does not address it, even if a successful turn/end arrived afterwards.
    const anchor = intent < end.seq ? intent : latestOwnerIntentSeq({
      users: parsed.users.filter(item => item.seq > floor && item.seq < end.seq),
    });
    return { after: Math.max(floor, anchor), before: end.seq, status: turnOutcome(end.kind), updatedAt: end.time };
  }
  return { current: current ? range(0) : null, previous: range(current ? 1 : 0) };
}

function readPage(source, meta, after, limit) {
  const parsed = source.loadParsed(meta);
  return {
    // Private transport field. Issue a review version for the log actually
    // decoded, even if the index entry predates this response.
    parsedSigKey: parsed.sigKey,
    session: {
      id: parsed.id, title: parsed.title,
      goalText: parsed.goal?.text || null,
      goalStatus: parsed.goal?.status || null,
      ...source.latestTodos(parsed),
      createdAt: parsed.session.createdAt, lastActivityAt: parsed.lastActivityAt,
      turns: parsed.turnCount, eventCount: parsed.eventCount,
      ...(after == null && { reviewTurns: reviewTurns(parsed) }),
      status: parsed.isLive ? "active" : currentTurnEnd(parsed)?.kind || "unknown",
      path: parsed.file, cwd: parsed.session.cwd, parentSession: parsed.parentSession,
      delegationDepth: parsed.delegationDepth, isLive: parsed.isLive,
    },
    events: source.readApiEvents(parsed, { after, limit }),
  };
}

// A cold native event is not proof of a human-owned session. Inspect it off the
// host thread, returning neither the transcript nor a cache entry that might outrun a scan.
function liveReviewSource(source, id) {
  const result = source.discover({ verifyUniqueId: id });
  const meta = result.sessions.find(row => row.id === id);
  if (!knownSessionRowsUsable(result) || result.duplicateId || !meta || meta.parentSession || meta.delegationDepth > 0) return null;
  const parsed = source.loadParsed(meta);
  // Unlike destructive native archive advice, older flat/ID-less headers
  // remain usable when a unique row and human message agree. A contradictory
  // header, partial decode, or unresolved source must never create an alert.
  if (parsed.diagnostics.length || (parsed.archiveHeader.id != null && parsed.archiveHeader.id !== id) ||
      !parsed.users.length || parsed.parentSession || parsed.delegationDepth > 0 || parsed.session.origin === "subagent" ||
      parsed.delegatedTask || parsed.sigKey !== meta.sigKey || source.fileSigKey(meta.file, id) !== parsed.sigKey) return null;
  return { file: meta.file, workspaceId: meta.workspaceId, sigKey: parsed.sigKey };
}

if (!isMainThread && workerData?.sessionReads) {
  // Polling one session reuses its parse. loadParsed re-stats the real file
  // and validates metadata/language; a changed log or projection is re-read.
  const source = createSessionSource({ dshHome: workerData.home, parsedCacheLimit: workerData.parsedCacheLimit ?? 1 });
  parentPort.on("message", ({ task, language }) => runWithLanguage(language, () => {
    try {
      let value;
      switch (task.kind) {
        case "discover": value = source.discover(); break;
        case "liveReview": value = liveReviewSource(source, task.sessionId); break;
        case "nativeArchiveReason": value = source.nativeArchiveReason(task.sessionId); break;
        case "scanRules": case "scanDigest": case "taskRules": case "taskCitations": case "taskVersion": case "taskTodos":
          value = readTaskProjection(source, task); break;
        case "page": value = readPage(source, task.meta, task.after, task.limit); break;
        case "tool": value = source.findToolCall(source.loadParsed(task.meta), task.callId); break;
        case "live": value = task.rows.map((row) => source.sessionLiveness(row)); break;
        default: throw new Error("unknown-session-read");
      }
      parentPort.postMessage({ value });
    } catch (error) {
      // Parser/file errors (400/404 or a missing tool) differ from a broken worker (503).
      parentPort.postMessage({ error: String(error?.message || error), retryableRead: error?.retryableRead === true });
    }
  }));
}

/** FIFO; deadlines include queue time. Never spawn a replacement until the old worker exits. */
export function createSessionReadLane(home, { timeoutMs = 30_000, idleMs = 15_000, parsedCacheLimit = 1, makeWorker =
  () => new Worker(new URL(import.meta.url), { workerData: { sessionReads: true, home, parsedCacheLimit } }) } = {}) {
  let worker = null, retiring = null, active = null, idle = null, stopped = false;
  const queue = [];

  function retire() {
    clearTimeout(idle);
    if (!worker) return;
    const old = worker;
    worker = null;
    retiring = old.terminate().catch(() => {}).finally(() => { retiring = null; next(); });
  }

  function finish(job, error, value) {
    clearTimeout(job.timer);
    job.signal.removeEventListener("abort", job.abort);
    if (error) job.reject(error);
    else job.resolve(value);
  }

  function cancel(job, error) {
    if (job === active) {
      // Node can crash if a worker is terminated while zstd is initializing.
      // Settle the caller now and discard the reply before retiring the worker.
      if (job.cancelled) return;
      job.cancelled = true;
    } else {
      const index = queue.indexOf(job);
      if (index < 0) return;
      queue.splice(index, 1);
    }
    finish(job, error);
    next();
  }

  function failWorker(w) {
    if (worker !== w) return;
    const failed = active;
    active = null;
    if (failed && !failed.cancelled) finish(failed, unavailable());
    retire();
  }

  function next() {
    if (stopped || active || retiring) return;
    if (!queue.length) {
      if (worker) {
        worker.unref();
        clearTimeout(idle);
        idle = setTimeout(retire, idleMs);
        idle.unref();
      }
      return;
    }
    clearTimeout(idle);
    const job = active = queue.shift();
    try {
      if (!worker) {
        const w = worker = makeWorker();
        w.on("message", ({ error, value, retryableRead }) => {
          if (worker !== w || !active) return;
          const done = active;
          active = null;
          if (done.cancelled) { retire(); return; }
          finish(done, error ? Object.assign(new Error(error), { retryableRead: retryableRead === true }) : null, value);
          next();
        });
        const failed = () => failWorker(w);
        w.on("error", failed);
        w.on("exit", failed);
      }
      worker.ref();
      worker.postMessage({ task: job.task, language: job.language });
    } catch {
      if (worker) failWorker(worker);
      else { active = null; finish(job, unavailable()); next(); }
    }
  }

  function read(task, signal) {
    signal.throwIfAborted();
    if (stopped) return Promise.reject(serviceError("stopped"));
    if (queue.length + Number(Boolean(active)) >= MAX_SESSION_READS) {
      return Promise.reject(serviceError("session-read-busy"));
    }
    return new Promise((resolve, reject) => {
      const job = { task, language: currentLanguage(), signal, resolve, reject };
      job.abort = () => cancel(job, signal.reason);
      job.timer = setTimeout(() => cancel(job, unavailable()), timeoutMs);
      signal.addEventListener("abort", job.abort, { once: true });
      queue.push(job);
      next();
    });
  }

  function stop() {
    stopped = true;
    for (const job of queue.splice(0)) finish(job, serviceError("stopped"));
    if (active) cancel(active, serviceError("stopped"));
    else retire();
  }
  return { read, stop };
}

/** Share a cold discovery across typeahead requests; incomplete results never count as fresh. */
export function createSessionReadIndex({ discover, apply, ttlMs = 2_000, now = Date.now }) {
  let generation = 0, published = 0, freshUntil = 0, pending = null;
  const ticket = () => ++generation;
  function publish(version, result) {
    if (version < published) return;
    apply(result);
    published = version;
    freshUntil = result.complete ? now() + ttlMs : 0;
  }
  async function ensure(signal, force = false) {
    signal.throwIfAborted();
    if (!force && now() < freshUntil) return;
    if (!pending) {
      const version = ticket();
      const entry = { controller: new AbortController(), waiters: 0 };
      pending = entry;
      entry.promise = Promise.resolve().then(() => discover(entry.controller.signal))
        .then((result) => { if (!entry.controller.signal.aborted) publish(version, result); })
        .finally(() => { if (pending === entry) pending = null; });
    }
    const entry = pending;
    entry.waiters++;
    let onAbort;
    try {
      await new Promise((resolve, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
        entry.promise.then(resolve, reject);
      });
    } finally {
      signal.removeEventListener("abort", onAbort);
      if (--entry.waiters === 0 && pending === entry) {
        pending = null;
        entry.controller.abort();
      }
    }
  }
  return { ticket, publish, ensure };
}

/** Stable newest-first top 50. No unbounded sort; yield on large indexes. */
export async function selectSessionPage(index, query, signal) {
  let total = 0;
  const rows = [];
  for (let i = 0; i < index.length; i++) {
    if (i && i % 512 === 0) await new Promise((resolve) => setImmediate(resolve));
    signal.throwIfAborted();
    const meta = index[i];
    if (query && ![meta.id, meta.title, meta.workspaceTitle, meta.parentSession].some(
      (value) => String(value || "").toLowerCase().includes(query))) continue;
    total++;
    const at = Number(meta.lastActivityAt) || 0;
    if (rows.length === 50 && at <= (Number(rows[49].lastActivityAt) || 0)) continue;
    let low = 0, high = rows.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if ((Number(rows[mid].lastActivityAt) || 0) >= at) low = mid + 1;
      else high = mid;
    }
    rows.splice(low, 0, meta);
    if (rows.length > 50) rows.pop();
  }
  return { rows, total };
}
