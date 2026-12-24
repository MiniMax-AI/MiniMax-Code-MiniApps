// ProcessSupervisor: the only long-running child-process boundary.
//
// It owns executable preflight, timeout, a bounded log ring, process-tree
// termination on Windows/POSIX, ENOENT/EACCES classification and orphan
// cleanup. Callers get a handle whose `done` resolves only after the child has
// exited; `cancel()` resolves only after that same guarantee.
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { availabilityFailure } from '#shared/protocol/availability.js';
const DEFAULT_LOG_CAP = 64 * 1024;
const PROCESS_START_TIMEOUT_MS = 5000;
const processStartCache = new Map();
function floorSecond(ms) {
    return Number.isFinite(ms) ? Math.floor(ms / 1000) * 1000 : null;
}
function parseDateToSecond(text) {
    const trimmed = text.trim();
    if (!trimmed)
        return null;
    const normalized = trimmed.replace(/\.(\d{3})\d+/, '.$1');
    return floorSecond(Date.parse(normalized));
}
/**
 * Read a process's start time (floored to a second) with a bounded sync probe.
 * Failures return null and callers must fail closed (never steal a live lock).
 */
export function readProcessStartedAt(pid) {
    if (!Number.isInteger(pid) || pid <= 0)
        return null;
    const cached = processStartCache.get(pid);
    if (cached !== undefined)
        return cached;
    try {
        let value;
        if (process.platform === 'linux') {
            const stat = fs.readFileSync('/proc/' + String(pid) + '/stat', 'utf8');
            const closeParen = stat.lastIndexOf(')');
            if (closeParen < 0)
                return null;
            const fields = stat
                .slice(closeParen + 1)
                .trim()
                .split(/\s+/);
            const ticks = Number(fields[19]);
            if (!Number.isFinite(ticks) || ticks < 0)
                return null;
            const procStat = fs.readFileSync('/proc/stat', 'utf8');
            const match = /^btime\s+(\d+)/m.exec(procStat);
            if (!match)
                return null;
            const btime = Number(match[1]);
            if (!Number.isFinite(btime) || btime <= 0)
                return null;
            value = floorSecond((btime + ticks / 100) * 1000);
        }
        else if (process.platform === 'win32') {
            const command = '(Get-Process -Id ' +
                String(pid) +
                " -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')";
            const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', timeout: PROCESS_START_TIMEOUT_MS, windowsHide: true });
            value = parseDateToSecond(String(out));
        }
        else {
            const out = execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], {
                encoding: 'utf8',
                timeout: PROCESS_START_TIMEOUT_MS,
            });
            value = parseDateToSecond(String(out));
        }
        if (value !== null)
            processStartCache.set(pid, value);
        return value;
    }
    catch {
        return null;
    }
}
function failure(code, rootCause, fix, evidence = {}) {
    return availabilityFailure({
        stage: 'spawn',
        code,
        rootCause,
        fix,
        fallback: { kind: 'unavailable', summary: rootCause },
        evidence,
    });
}
function executableCandidates(command) {
    const win = process.platform === 'win32';
    const exts = win
        ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
        : [''];
    const hasExt = path.extname(command) !== '';
    const names = hasExt ? [command] : exts.map((ext) => command + (win ? ext.toLowerCase() : ext));
    return names;
}
/** Resolve a bare command through PATH, or a path-like command as given. */
export function resolveExecutable(command, cwd) {
    if (!command.trim())
        return null;
    const hasSeparator = command.includes('/') || command.includes('\\');
    if (hasSeparator || path.isAbsolute(command)) {
        const target = path.isAbsolute(command) ? command : path.resolve(cwd || process.cwd(), command);
        return fs.existsSync(target) ? target : null;
    }
    const pathVar = process.env.PATH || '';
    for (const dir of pathVar.split(path.delimiter)) {
        if (!dir)
            continue;
        for (const name of executableCandidates(command)) {
            const target = path.join(dir, name);
            if (fs.existsSync(target))
                return target;
        }
    }
    return null;
}
function preflight(command, cwd) {
    const resolved = resolveExecutable(command, cwd);
    if (resolved)
        return null;
    const pathLike = command.includes('/') || command.includes('\\') || path.isAbsolute(command);
    return failure('spawn_executable_missing', 'The executable does not exist: ' + (command || '(empty command)'), pathLike
        ? 'Point the configured executable at a real file, then retry.'
        : 'Install the executable or add it to PATH, then retry.', { command, code: 'ENOENT' });
}
function errorCode(error) {
    return error !== null && typeof error === 'object' && 'code' in error
        ? String(error.code || '')
        : '';
}
function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
/**
 * One supervisor is constructed per App. `dispose()` is idempotent and kills
 * only this instance's live children; the pid table is namespaced by a random
 * supervisor id so two Apps in one process never reap each other.
 */
export class LocalProcessSupervisor {
    supervisorId;
    homeDir;
    logCap;
    spawnImpl;
    killTreeImpl;
    platform;
    now;
    pidFile;
    checkPreflight;
    disposeTimeoutMs;
    pids = new Map();
    handles = new Set();
    closed = false;
    constructor(opts) {
        this.homeDir = opts.homeDir;
        this.logCap = Math.max(1, opts.logCap ?? DEFAULT_LOG_CAP);
        this.spawnImpl = opts.spawnImpl || spawnLike;
        this.platform = opts.platform || process.platform;
        this.now = opts.now || (() => Date.now());
        this.supervisorId = opts.supervisorId || randomUUID();
        this.checkPreflight = opts.preflight !== false;
        this.pidFile = path.join(this.homeDir, 'state', 'supervisor', 'pids', this.supervisorId + '.json');
        this.killTreeImpl = opts.killTreeImpl || ((pid) => this.defaultKillTree(pid));
        this.disposeTimeoutMs = Math.max(1, opts.disposeTimeoutMs ?? 5000);
    }
    start(spec) {
        if (this.closed)
            return this.failedHandle('supervisor_closed', 'The supervisor is disposed.');
        const preflightFailure = this.checkPreflight ? preflight(spec.command, spec.cwd) : null;
        if (preflightFailure) {
            const result = {
                code: null,
                signal: null,
                timedOut: false,
                canceled: false,
                stdout: '',
                stderr: '',
                failure: preflightFailure,
            };
            return {
                pid: null,
                done: Promise.resolve(result),
                cancel: async () => { },
                spawnFailure: Promise.resolve(preflightFailure),
            };
        }
        const state = this.spawnRun(spec);
        if (!state.settled)
            this.attachRun(state);
        return state.handle;
    }
    /** Spawn, register the pid and build the cancel handle. No listeners yet. */
    spawnRun(spec) {
        let resolveDone;
        let resolveSpawn;
        const done = new Promise((resolve) => {
            resolveDone = resolve;
        });
        const spawnFailure = new Promise((resolve) => {
            resolveSpawn = resolve;
        });
        const state = {
            spec,
            cap: Math.max(1, spec.logCap ?? this.logCap),
            child: null,
            handle: null,
            stdout: '',
            stderr: '',
            settled: false,
            timedOut: false,
            canceled: false,
            spawnError: null,
            timer: null,
            resolveDone,
            resolveSpawn,
            spawnResolved: false,
        };
        const handle = {
            pid: null,
            done,
            spawnFailure,
            cancel: async () => {
                if (state.settled)
                    return;
                state.canceled = true;
                const pid = state.child?.pid;
                if (pid !== undefined && pid !== null) {
                    try {
                        await this.killTreeImpl(pid);
                    }
                    catch {
                        try {
                            state.child?.kill?.('SIGKILL');
                        }
                        catch {
                            /* already gone */
                        }
                    }
                }
                await done;
            },
        };
        state.handle = handle;
        try {
            state.child = this.spawnImpl(spec.command, spec.args, {
                cwd: spec.cwd,
                env: spec.env,
                stdio: spec.stdio === 'ignore'
                    ? 'ignore'
                    : spec.stdio === 'pipe-all'
                        ? ['pipe', 'pipe', 'pipe']
                        : ['ignore', 'pipe', 'pipe'],
                detached: spec.detached === undefined ? this.platform !== 'win32' : spec.detached,
                windowsHide: true,
            });
        }
        catch (e) {
            state.spawnError = e;
            this.finishRun(state, null, null);
            return state;
        }
        handle.pid = state.child.pid ?? null;
        handle.child = state.child;
        if (handle.pid !== null) {
            this.pids.set(handle.pid, {
                pid: handle.pid,
                startedAt: this.now(),
                command: spec.command,
            });
            this.writePidFile();
        }
        this.handles.add(handle);
        state.spawnResolved = true;
        state.resolveSpawn(null);
        return state;
    }
    /** Wire the pipe callbacks, exit/error listeners, unref and the timeout. */
    attachRun(state) {
        const child = state.child;
        child.stdout?.on('data', (chunk) => {
            const text = String(chunk);
            state.stdout = (state.stdout + text).slice(-state.cap);
            try {
                state.spec.onStdout?.(text);
            }
            catch {
                /* a consumer callback must not break the supervisor */
            }
        });
        child.stderr?.on('data', (chunk) => {
            const text = String(chunk);
            state.stderr = (state.stderr + text).slice(-state.cap);
            try {
                state.spec.onStderr?.(text);
            }
            catch {
                /* a consumer callback must not break the supervisor */
            }
        });
        child.on('error', (e) => {
            state.spawnError = e;
            // 'close' normally follows 'error', but it is not guaranteed (and a test double may
            // only emit 'error'). The error is terminal for the run; a later close is ignored.
            this.finishRun(state, null, null);
        });
        child.on('close', (...args) => {
            const code = typeof args[0] === 'number' ? args[0] : null;
            const signal = args[1] ?? null;
            this.finishRun(state, code, signal);
        });
        if (state.spec.unref) {
            try {
                child.unref?.();
            }
            catch {
                /* ignore */
            }
        }
        if (state.spec.timeoutMs > 0) {
            state.timer = setTimeout(() => this.timeoutRun(state), Math.max(1, state.spec.timeoutMs));
            state.timer.unref?.();
        }
    }
    timeoutRun(state) {
        if (state.settled)
            return;
        state.timedOut = true;
        const pid = state.child?.pid;
        if (pid === undefined || pid === null)
            return;
        void this.killTreeImpl(pid).catch(() => {
            try {
                state.child?.kill?.('SIGKILL');
            }
            catch {
                /* already gone */
            }
        });
    }
    finishRun(state, code, signal) {
        if (state.settled)
            return;
        state.settled = true;
        if (state.timer)
            clearTimeout(state.timer);
        state.timer = null;
        const pid = state.child?.pid ?? null;
        if (pid !== null) {
            this.pids.delete(pid);
            this.writePidFile();
        }
        this.handles.delete(state.handle);
        let resultFailure = null;
        if (state.timedOut) {
            resultFailure = failure('spawn_timeout', 'The process exceeded its timeout.', 'Reduce the workload or raise the timeout, then retry.', { timeoutMs: state.spec.timeoutMs, command: state.spec.command });
        }
        else if (state.spawnError) {
            const codeName = errorCode(state.spawnError);
            resultFailure =
                codeName === 'EACCES'
                    ? failure('spawn_executable_denied', 'The executable could not be started: ' + errorMessage(state.spawnError), 'Fix the executable permissions, then retry.', { command: state.spec.command, code: codeName })
                    : failure('spawn_executable_missing', 'The executable could not be started: ' + errorMessage(state.spawnError), 'Point the configured executable at a real file, then retry.', { command: state.spec.command, code: codeName || 'ENOENT' });
        }
        if (!state.spawnResolved) {
            state.spawnResolved = true;
            state.resolveSpawn(resultFailure);
        }
        state.resolveDone({
            code,
            signal,
            timedOut: state.timedOut,
            canceled: state.canceled,
            stdout: state.stdout,
            stderr: state.stderr,
            failure: resultFailure,
        });
    }
    async reapOrphans() {
        const entries = this.readPidFile();
        let reaped = 0;
        for (const entry of entries) {
            if (!Number.isInteger(entry.pid) || entry.pid <= 0)
                continue;
            // A live handle of this instance is not an orphan even if a startup scan
            // races with a late start.
            if (this.pids.has(entry.pid))
                continue;
            try {
                await this.killTreeImpl(entry.pid);
                reaped += 1;
            }
            catch {
                /* the process may already be gone */
            }
        }
        this.pids.clear();
        this.removePidFile();
        return reaped;
    }
    async dispose() {
        if (this.closed)
            return;
        this.closed = true;
        const live = Array.from(this.handles);
        await Promise.all(live.map(async (handle) => {
            let timer;
            try {
                await Promise.race([
                    handle.cancel(),
                    new Promise((resolve) => {
                        timer = setTimeout(resolve, this.disposeTimeoutMs);
                        timer.unref?.();
                    }),
                ]);
            }
            catch {
                /* dispose must not throw */
            }
            finally {
                if (timer)
                    clearTimeout(timer);
            }
        }));
        this.pids.clear();
        this.removePidFile();
    }
    failedHandle(code, message) {
        const result = {
            code: null,
            signal: null,
            timedOut: false,
            canceled: false,
            stdout: '',
            stderr: '',
            failure: failure(code, message, 'Fix the supervisor/configuration error, then retry.'),
        };
        return {
            pid: null,
            done: Promise.resolve(result),
            cancel: async () => { },
            spawnFailure: Promise.resolve(result.failure),
        };
    }
    defaultKillTree(pid) {
        if (this.platform === 'win32') {
            return new Promise((resolve) => {
                execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
            });
        }
        try {
            process.kill(-pid, 'SIGKILL');
        }
        catch {
            try {
                process.kill(pid, 'SIGKILL');
            }
            catch {
                /* already gone */
            }
        }
        return Promise.resolve();
    }
    readPidFile() {
        try {
            const raw = JSON.parse(fs.readFileSync(this.pidFile, 'utf8'));
            const pids = raw.pids;
            if (!Array.isArray(pids))
                return [];
            return pids.filter((entry) => typeof entry === 'object' &&
                entry !== null &&
                Number.isInteger(entry.pid));
        }
        catch {
            return [];
        }
    }
    writePidFile() {
        try {
            fs.mkdirSync(path.dirname(this.pidFile), { recursive: true });
            const tmp = this.pidFile + '.tmp-' + String(process.pid);
            fs.writeFileSync(tmp, JSON.stringify({
                supervisorId: this.supervisorId,
                pids: Array.from(this.pids.values()),
            }) + '\n', 'utf8');
            fs.renameSync(tmp, this.pidFile);
        }
        catch {
            /* the pid table is best-effort cleanup evidence */
        }
    }
    removePidFile() {
        try {
            fs.rmSync(this.pidFile, { force: true });
        }
        catch {
            /* best effort */
        }
    }
}
/** Production spawn adapter: keeps the supervisor's child-like surface narrow. */
function spawnLike(command, args, options) {
    return spawn(command, args, options);
}
export function createProcessSupervisor(opts) {
    return new LocalProcessSupervisor(opts);
}
/**
 * Compatibility view for records that still type a child as ChildProcess
 * (job/worker/headless kill and liveness). `kill` delegates to cancel; the
 * exit fields settle with the supervised result.
 */
export function processChildShim(handle) {
    const shim = {
        pid: handle.pid,
        exitCode: null,
        signalCode: null,
        kill: () => {
            void handle.cancel().catch(() => undefined);
            return true;
        },
        on: () => shim,
        once: () => shim,
        removeListener: () => shim,
    };
    void handle.done.then((result) => {
        shim.exitCode = result.code;
        shim.signalCode = result.signal;
    });
    return shim;
}
//# sourceMappingURL=process-supervisor.js.map