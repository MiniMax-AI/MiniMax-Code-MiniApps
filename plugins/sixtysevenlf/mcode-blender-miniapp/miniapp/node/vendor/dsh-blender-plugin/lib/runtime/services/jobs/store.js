// JobStore: the single writer for every job record.
//
// One in-memory map, one atomic snapshot (`queue.json`, schema 2), one
// append-only event log (`events.jsonl`), bounded retention. The queue,
// executors and HTTP surface read through this store; nothing else mutates a
// record or keeps a second job map.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { legacyWorkDirs } from '../../config/probe.js';
import { getHomeResolution, homePath } from '../../home.js';
import { migrateLegacyFile } from '../../home.js';
import { availabilityFailure } from '../../core/availability.js';
import { canManageJob } from '../../core/sessions/job-owner.js';
import { TERMINAL_STATES, isTerminalState, transition } from './model.js';
export const SNAPSHOT_SCHEMA = 2;
export const MAX_JOBS = 200;
export const MAX_EVENTS_PER_JOB = 50;
export const LOG_CAP = 65536;
export const EVENTS_MAX_BYTES = 8 * 1024 * 1024;
/**
 * v3.2: queue state lives in the plug-in home, not in the legacy workDir.
 * DSH_QUEUE_STATE still overrides the file (tests / embedded hosts).
 */
export function defaultQueueFile() {
    const override = process.env.DSH_QUEUE_STATE;
    if (override)
        return override;
    const target = homePath('queue', 'queue.json');
    migrateLegacyQueueState(target);
    return target;
}
/**
 * Copy the legacy workDir state file once when the home queue is still
 * missing. The legacy file is read-only input: it is never modified or deleted.
 */
export function migrateLegacyQueueState(target, dirs = legacyWorkDirs()) {
    const out = [];
    // 3.4: profile homes must not inherit legacy workDir queue/jobs copies.
    if (getHomeResolution().source === 'profile')
        return out;
    if (fs.existsSync(target))
        return out;
    for (const dir of dirs) {
        const from = path.join(dir, 'state', 'queue.json');
        if (path.resolve(from) === path.resolve(target))
            continue;
        const migration = migrateLegacyFile(from, target);
        if (migration.result === 'missing')
            continue;
        out.push(migration);
        if (migration.result === 'copied')
            break;
    }
    return out;
}
export function failureForRestart() {
    return availabilityFailure({
        stage: 'queue',
        code: 'gateway_restart',
        rootCause: 'Gateway restarted while this job was assigned or running.',
        fix: 'Submit the job again; running work is never replayed automatically.',
        fallback: { kind: 'unavailable', summary: 'resubmit the job' },
        evidence: { reason: 'gateway_restart' },
    });
}
export function failureForCancelTimeout(detail) {
    return availabilityFailure({
        stage: 'queue',
        code: 'job_execution_failed',
        rootCause: 'The process tree was gone but terminating it raised an error: ' + detail,
        fix: 'Read the job logs and the supervisor evidence, then resubmit the job.',
        fallback: { kind: 'unavailable', summary: 'resubmit the job' },
        evidence: { reason: 'cancel_timeout', error: detail },
    });
}
export function failureForShutdown() {
    return availabilityFailure({
        stage: 'queue',
        code: 'gateway_shutdown',
        rootCause: 'Gateway shut down while this job was assigned or running.',
        fix: 'Submit the job again after the Gateway is running.',
        fallback: { kind: 'unavailable', summary: 'resubmit the job' },
        evidence: { reason: 'gateway_shutdown' },
    });
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function text(value) {
    return typeof value === 'string' ? value : '';
}
function num(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
}
function numOrNull(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
const STATES = [
    'queued',
    'assigned',
    'running',
    'completed',
    'failed',
    'canceled',
];
function ownerRow(value) {
    if (!isRecord(value))
        return null;
    const hostId = text(value.hostId);
    const dshSessionId = text(value.dshSessionId);
    const agentId = text(value.agentId);
    if (!hostId || !dshSessionId || !agentId)
        return null;
    const parentAgentId = text(value.parentAgentId);
    return { hostId, dshSessionId, agentId, ...(parentAgentId ? { parentAgentId } : {}) };
}
/** Keep persisted rows that still carry the fields the queue reads. */
function cacheRow(value) {
    if (!isRecord(value))
        return null;
    const keys = Array.isArray(value.keys) ? value.keys.filter((x) => typeof x === 'string') : [];
    const frames = Array.isArray(value.frames)
        ? value.frames.map((x) => num(x)).filter((x) => Number.isFinite(x))
        : [];
    const scene = isRecord(value.scene) ? value.scene : null;
    const stagingDir = text(value.stagingDir);
    if (!scene || !stagingDir || typeof scene.path !== 'string')
        return null;
    return {
        keys,
        frames,
        scene: { path: scene.path, size: num(scene.size), mtimeMs: num(scene.mtimeMs) },
        stagingDir,
        userOutdir: value.userOutdir === null ? null : text(value.userOutdir) || null,
        hit: value.hit === true,
        corrupt: value.corrupt === true,
    };
}
function sanitizeRow(value) {
    if (!isRecord(value))
        return null;
    const id = text(value.id);
    const kind = value.kind === 'render' || value.kind === 'headless' ? value.kind : null;
    const state = typeof value.state === 'string' && STATES.includes(value.state) ? value.state : null;
    const params = isRecord(value.params) ? value.params : null;
    const owner = ownerRow(value.owner);
    if (!id || !kind || !state || !params || !owner)
        return null;
    const logs = isRecord(value.logs) ? value.logs : null;
    const tempDir = text(value.tempDir);
    const cache = cacheRow(value.cache);
    return {
        id,
        kind,
        ...(value.readOnly === true ? { readOnly: true } : {}),
        params,
        state: state,
        priority: Math.max(-100, Math.min(100, Math.trunc(num(value.priority)))),
        slot: value.slot === 'gpu' || value.slot === 'cpu' ? value.slot : null,
        owner,
        createdAt: num(value.createdAt),
        updatedAt: num(value.updatedAt),
        assignedAt: numOrNull(value.assignedAt),
        startedAt: numOrNull(value.startedAt),
        finishedAt: numOrNull(value.finishedAt),
        pid: numOrNull(value.pid),
        decision: isRecord(value.decision)
            ? value.decision
            : null,
        result: isRecord(value.result) ? value.result : null,
        artifacts: Array.isArray(value.artifacts)
            ? value.artifacts.filter((x) => typeof x === 'string')
            : [],
        logs: {
            stdout: logs ? text(logs.stdout) : '',
            stderr: logs ? text(logs.stderr) : '',
        },
        error: isRecord(value.error) ? value.error : null,
        events: Array.isArray(value.events)
            ? value.events.filter((x) => isRecord(x))
            : [],
        ...(tempDir ? { tempDir } : {}),
        ...(cache ? { cache } : {}),
    };
}
/**
 * One JobStore. All methods are synchronous except `cancel`/`close`; the
 * snapshot and the event log are written inline so a crash never observes a
 * half-applied transition.
 */
export class JobStore {
    queueFile;
    homeDir;
    eventsFile;
    now;
    newIdFactory;
    logCap;
    maxJobs;
    maxEventsPerJob;
    eventsMaxBytes;
    cancelRunning;
    records = new Map();
    loaded = false;
    closed = false;
    constructor(opts = {}) {
        this.homeDir = opts.homeDir || homePath();
        this.queueFile = opts.queueFile || defaultQueueFile();
        this.eventsFile = path.join(path.dirname(this.queueFile), 'events.jsonl');
        this.now = opts.now || (() => Date.now());
        this.newIdFactory = opts.id || (() => 'job-' + randomUUID());
        this.logCap = Math.max(1, opts.logCap ?? LOG_CAP);
        this.maxJobs = Math.max(1, opts.maxJobs ?? MAX_JOBS);
        this.maxEventsPerJob = Math.max(1, opts.maxEventsPerJob ?? MAX_EVENTS_PER_JOB);
        this.eventsMaxBytes = Math.max(1, opts.eventsMaxBytes ?? EVENTS_MAX_BYTES);
        this.cancelRunning = opts.cancelRunning;
        this.loadNow();
    }
    newId() {
        return this.newIdFactory();
    }
    /** Internal wiring: the queue owns process handles, the store owns state. */
    setCancelHandler(handler) {
        this.cancelRunning = handler;
    }
    load() {
        this.loadNow();
        return Promise.resolve();
    }
    get(id) {
        const record = this.records.get(id);
        return record ? snapshot(record) : null;
    }
    list(filter = {}) {
        return Array.from(this.records.values())
            .filter((job) => !filter.state || job.state === filter.state)
            .filter((job) => !filter.kind || job.kind === filter.kind)
            .filter((job) => !filter.owner || job.owner.dshSessionId === filter.owner)
            .map(snapshot);
    }
    collect(id, tail = 4000) {
        const record = this.records.get(id);
        if (!record)
            return null;
        const n = Math.max(0, Math.min(this.logCap, Number(tail) || 4000));
        const copy = snapshot(record);
        copy.logs = {
            stdout: tailText(copy.logs.stdout, n),
            stderr: tailText(copy.logs.stderr, n),
        };
        return copy;
    }
    snapshot() {
        return Array.from(this.records.values()).map(snapshot);
    }
    put(record) {
        if (this.closed)
            throw new Error('job store is closed');
        if (this.records.has(record.id))
            throw new Error('job store already has id ' + record.id);
        const next = this.normalize({ ...record, events: [...record.events] });
        this.records.set(next.id, next);
        this.trim();
        this.persist();
    }
    update(id, mutate) {
        if (this.closed)
            throw new Error('job store is closed');
        const current = this.records.get(id);
        if (!current)
            throw new Error('unknown job id ' + id);
        const next = mutate(snapshot(current));
        if (next.id !== id)
            throw new Error('job update cannot change id');
        if (next.state !== current.state)
            throw new Error('job update cannot change state; use applyTransition');
        if (next.events.length !== current.events.length)
            throw new Error('job update cannot change events; use applyTransition');
        const normalized = this.normalize(next);
        this.records.set(id, normalized);
        this.trim();
        this.persist();
        return snapshot(normalized);
    }
    applyTransition(id, to, meta, ctx = {}) {
        if (this.closed)
            return null;
        const current = this.records.get(id);
        if (!current)
            return null;
        const at = this.now();
        const context = { at, ...(ctx.restore ? { restore: ctx.restore } : {}) };
        const result = transition(current, to, meta, context);
        if (!result)
            return null;
        const next = this.normalize({
            ...result.record,
            events: [...current.events, result.event].slice(-this.maxEventsPerJob),
            ...(to === 'assigned' ? { assignedAt: at } : {}),
            ...(to === 'running' ? { startedAt: at } : {}),
            ...(isTerminalState(to) ? { finishedAt: at } : {}),
            ...(ctx.restore ? { error: failureForRestart() } : {}),
        });
        this.records.set(id, next);
        this.appendEvent(id, result.event);
        this.trim();
        this.persist();
        return snapshot(next);
    }
    async cancel(id, caller) {
        const current = this.records.get(id);
        if (!current)
            throw new Error('unknown job id ' + id);
        const decision = canManageJob(caller, current.owner);
        if (!decision.allowed)
            throw new Error('job_ownership_denied: cannot cancel job ' + id);
        if (isTerminalState(current.state))
            return snapshot(current);
        let killError = null;
        if (current.state === 'running') {
            if (!this.cancelRunning)
                throw new Error('job_execution_failed: cannot confirm the process tree is gone');
            const outcome = await this.cancelRunning(snapshot(current));
            if (outcome.status === 'kill-failed')
                killError = outcome.error;
            // The hook resolves only after the tree is gone; a thrown error means it
            // could not confirm that, so the record must stay running.
        }
        this.update(id, (record) => ({ ...record, tempDir: null, pid: null, slot: null }));
        const terminal = this.applyTransition(id, killError ? 'failed' : 'canceled', {
            reason: killError ? 'cancel_timeout' : 'cancel requested by caller',
            slot: null,
            pid: null,
        });
        if (!terminal)
            return this.get(id);
        if (killError) {
            this.update(id, (record) => ({ ...record, error: failureForCancelTimeout(killError) }));
            return this.get(id);
        }
        return terminal;
    }
    close() {
        if (this.closed)
            return Promise.resolve();
        this.closed = true;
        try {
            this.persist();
        }
        catch {
            /* a shutdown must not throw on a broken state file */
        }
        return Promise.resolve();
    }
    loadNow() {
        if (this.loaded)
            return;
        this.loaded = true;
        this.loadSnapshot();
        this.trim();
    }
    loadSnapshot() {
        let raw;
        try {
            raw = fs.readFileSync(this.queueFile, 'utf8');
        }
        catch (e) {
            if (isRecord(e) && e.code === 'ENOENT')
                return;
            throw e;
        }
        let parsed;
        try {
            parsed = JSON.parse(raw);
        }
        catch {
            this.quarantine();
            return;
        }
        if (!isRecord(parsed) || !Array.isArray(parsed.jobs)) {
            this.quarantine();
            return;
        }
        if (parsed.schema !== SNAPSHOT_SCHEMA) {
            this.quarantine();
            return;
        }
        for (const item of parsed.jobs) {
            const row = sanitizeRow(item);
            if (!row)
                continue;
            if (!this.records.has(row.id))
                this.records.set(row.id, this.normalize(row));
        }
    }
    quarantine() {
        try {
            fs.renameSync(this.queueFile, this.queueFile + '.corrupt-' + String(this.now()));
        }
        catch {
            /* quarantine is best effort */
        }
    }
    /** Keep the newest `maxJobs`, evicting the oldest terminal row first. */
    trim() {
        while (this.records.size > this.maxJobs) {
            let oldest = null;
            for (const record of this.records.values()) {
                if (!isTerminalState(record.state))
                    continue;
                if (!oldest || record.createdAt < oldest.createdAt)
                    oldest = record;
            }
            // Active rows (queued/assigned/running) are never evicted; a store that
            // is entirely active stays above the bound until one of them finishes.
            if (!oldest)
                break;
            this.records.delete(oldest.id);
        }
    }
    normalize(record) {
        return {
            ...record,
            logs: {
                stdout: tailText(text(record.logs?.stdout), this.logCap),
                stderr: tailText(text(record.logs?.stderr), this.logCap),
            },
            events: record.events.slice(-this.maxEventsPerJob),
        };
    }
    persist() {
        const dir = path.dirname(this.queueFile);
        fs.mkdirSync(dir, { recursive: true });
        const tmp = this.queueFile + '.tmp-' + String(process.pid) + '-' + randomUUID();
        const body = JSON.stringify({ schema: SNAPSHOT_SCHEMA, jobs: this.snapshot() }, null, 2) + '\n';
        try {
            fs.writeFileSync(tmp, body, 'utf8');
            fs.renameSync(tmp, this.queueFile);
        }
        finally {
            try {
                fs.rmSync(tmp, { force: true });
            }
            catch {
                /* the rename already consumed it */
            }
        }
    }
    appendEvent(jobId, event) {
        try {
            fs.mkdirSync(path.dirname(this.eventsFile), { recursive: true });
            this.rotateEvents();
            fs.appendFileSync(this.eventsFile, JSON.stringify({ jobId, event }) + '\n', 'utf8');
        }
        catch {
            // The in-memory transition is authoritative; a broken log disk must not
            // turn a successful state change into a failed job.
        }
    }
    rotateEvents() {
        try {
            const size = fs.statSync(this.eventsFile).size;
            if (size < this.eventsMaxBytes)
                return;
            const rotated = this.eventsFile + '.1';
            fs.rmSync(rotated, { force: true });
            fs.renameSync(this.eventsFile, rotated);
        }
        catch {
            /* missing file: nothing to rotate */
        }
    }
}
export function snapshot(record) {
    return JSON.parse(JSON.stringify(record));
}
export function tailText(value, limit) {
    return value.length > limit ? value.slice(-limit) : value;
}
export { TERMINAL_STATES };
//# sourceMappingURL=store.js.map