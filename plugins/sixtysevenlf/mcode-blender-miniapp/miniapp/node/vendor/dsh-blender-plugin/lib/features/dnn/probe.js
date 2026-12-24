/**
 * Host-side, one-shot DNN availability probe (DNN probe).
 *
 * The host resolves an interpreter (custom venv -> explicit python -> managed
 * venv -> system discovery), spawns fixed `probe.py` WITHOUT a shell, sends one
 * JSON request on stdin, enforces a 10 s budget and returns the checks.
 *
 * It never writes runtime.json, never starts the resident worker, never loads
 * an ONNX file, never creates a session/GPU allocation, never touches the
 * network and never installs anything. The child runs with
 * PYTHONDONTWRITEBYTECODE=1 and `-B` so even imports leave no __pycache__.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { asRecord, isRecord, text } from '../../contracts/dynamic.js';
import { dnnPaths, getDnnHome, probeScriptPath } from './home.js';
export const DNN_PROBE_TIMEOUT_MS = 10_000;
const MAX_STDOUT_BYTES = 1 << 20;
export function resetProbeCacheForTests() {
    /* no process-wide probe cache exists by design: every click re-checks */
}
function failCheck(id, label, detail, fix) {
    return { id, label, status: 'fail', detail, fix };
}
function passCheck(id, label, detail) {
    return { id, label, status: 'pass', detail };
}
function summarize(checks) {
    const out = { pass: 0, warn: 0, fail: 0 };
    for (const item of checks)
        out[item.status] += 1;
    return out;
}
function validBackend(value) {
    return value === 'opencv' || value === 'onnxruntime';
}
function validDevice(value) {
    return value === 'cpu' || value === 'auto' || value === 'gpu';
}
export function normalizeDnnCandidate(raw) {
    const body = asRecord(raw);
    const features = asRecord(body.features);
    const vision = asRecord(body.vision);
    // The config card and runtime.json use the nested vision.dnn shape; the probe
    // wire format keeps it at the top level. Accept both so the RPC and probe share
    // one candidate builder.
    const nestedDnn = asRecord(vision.dnn);
    const dnn = asRecord(body.dnn);
    const backend = dnn.backend ?? nestedDnn.backend;
    const device = dnn.device ?? nestedDnn.device;
    if (typeof features.dnn !== 'boolean') {
        return { ok: false, message: 'features.dnn must be a boolean' };
    }
    for (const key of ['python', 'venv', 'model']) {
        if (vision[key] !== undefined && typeof vision[key] !== 'string') {
            return { ok: false, message: 'vision.' + key + ' must be a string' };
        }
    }
    if (!validBackend(backend))
        return { ok: false, message: 'dnn.backend must be opencv or onnxruntime' };
    if (!validDevice(device))
        return { ok: false, message: 'dnn.device must be cpu, auto or gpu' };
    return {
        ok: true,
        candidate: {
            features: { dnn: features.dnn },
            vision: {
                python: text(vision.python),
                venv: text(vision.venv),
                model: text(vision.model),
            },
            dnn: { backend, device },
        },
    };
}
function isFile(file) {
    try {
        return fs.statSync(file).isFile();
    }
    catch {
        return false;
    }
}
function defaultWhich(name) {
    const env = process.env;
    const exts = process.platform === 'win32'
        ? (env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
        : [''];
    const dirs = (env.PATH || '').split(path.delimiter).filter(Boolean);
    for (const dir of dirs) {
        for (const ext of exts) {
            const candidate = path.join(dir, process.platform === 'win32' ? name + ext.toLowerCase() : name + ext);
            if (isFile(candidate))
                return candidate;
            if (process.platform === 'win32') {
                const upper = path.join(dir, name + ext.toUpperCase());
                if (isFile(upper))
                    return upper;
            }
        }
    }
    return null;
}
function venvPython(venv) {
    const trimmed = venv.trim();
    if (!trimmed)
        return null;
    const candidates = process.platform === 'win32'
        ? [path.join(trimmed, 'Scripts', 'python.exe'), path.join(trimmed, 'python.exe'), trimmed]
        : [path.join(trimmed, 'bin', 'python'), path.join(trimmed, 'bin', 'python3'), trimmed];
    for (const candidate of candidates)
        if (isFile(candidate))
            return candidate;
    return null;
}
/**
 * Probe order: vision.venv -> vision.python -> managed venv -> system
 * discovery (with DSH_BLENDER_PYTHON as an explicit override before discovery).
 */
export function resolveProbeInterpreter(candidate, options) {
    const which = options.which ?? defaultWhich;
    const fromVenv = venvPython(candidate.vision.venv);
    if (fromVenv)
        return { command: fromVenv, args: [], source: 'venv' };
    const explicit = candidate.vision.python.trim();
    if (explicit) {
        if (path.isAbsolute(explicit)) {
            if (isFile(explicit))
                return { command: explicit, args: [], source: 'python' };
        }
        else {
            const found = which(explicit);
            if (found)
                return { command: found, args: [], source: 'python' };
        }
    }
    const managed = venvPython(dnnPaths(options.home, options.sharedRoot, options.env).venvDir);
    if (managed)
        return { command: managed, args: [], source: 'managed' };
    const override = text(options.env.DSH_BLENDER_PYTHON).trim();
    if (override) {
        if (path.isAbsolute(override) && isFile(override)) {
            return { command: override, args: [], source: 'env' };
        }
        const found = which(override);
        if (found)
            return { command: found, args: [], source: 'env' };
    }
    const names = process.platform === 'win32'
        ? ['python3.13', 'python3.12', 'python3.11', 'python3', 'python']
        : ['python3.13', 'python3.12', 'python3.11', 'python3', 'python'];
    for (const name of names) {
        const found = which(name);
        if (found)
            return { command: found, args: [], source: 'system' };
    }
    const py = which('py');
    if (py)
        return { command: py, args: [], source: 'system' };
    return null;
}
function defaultSpawn(command, args, options) {
    return nodeSpawn(command, args, options);
}
/**
 * Environment whitelist for the probe child. The probe runs a user-selected
 * interpreter/venv, so the host must never hand it the full process.env
 * (tokens, API keys, cloud credentials). PATH/HOME/TEMP keep Python and the OS
 * loader working; PYTHON* keeps interpreter tuning; *_PROXY keeps downloads
 * reachable behind a corporate proxy.
 */
const PROBE_ENV_ALLOW = new Set([
    'PATH',
    'HOME',
    'USERPROFILE',
    'SYSTEMROOT',
    'SYSTEMDRIVE',
    'TEMP',
    'TMP',
    'PATHEXT',
    'COMSPEC',
    'WINDIR',
]);
function probeEnvAllowed(key) {
    const upper = key.toUpperCase();
    return PROBE_ENV_ALLOW.has(upper) || upper.startsWith('PYTHON') || upper.endsWith('_PROXY');
}
function probeEnv(env) {
    const out = {};
    for (const [key, value] of Object.entries(env)) {
        if (typeof value !== 'string')
            continue;
        if (probeEnvAllowed(key))
            out[key] = value;
    }
    out.PYTHONIOENCODING = 'utf-8';
    out.PYTHONUTF8 = '1';
    out.PYTHONDONTWRITEBYTECODE = '1';
    return out;
}
function parseProbeStdout(raw) {
    const trimmed = raw.trim();
    if (!trimmed)
        return { ok: false, message: 'probe.py produced no output' };
    const candidates = [trimmed, ...trimmed.split(/\r?\n/).reverse()];
    for (const candidate of candidates) {
        try {
            const parsed = JSON.parse(candidate);
            if (isRecord(parsed))
                return { ok: true, body: parsed };
        }
        catch {
            /* try the next candidate */
        }
    }
    return { ok: false, message: 'probe.py output is not JSON: ' + trimmed.slice(0, 300) };
}
function errorResult(code, message, checks, startedAt, candidate) {
    return {
        ok: false,
        code,
        message,
        checks,
        summary: summarize(checks),
        elapsedMs: Date.now() - startedAt,
        candidate,
    };
}
function finishProbe(state, result) {
    if (state.done)
        return;
    state.done = true;
    if (state.timerRef.id !== undefined)
        clearTimeout(state.timerRef.id);
    // Never leave a child running after we stopped caring about its output (a
    // second apply/probe would otherwise race it for the interpreter and the
    // open pipes). 'close' already fired for normal exits.
    if (!state.exited) {
        try {
            state.child.kill('SIGKILL');
        }
        catch {
            /* already gone */
        }
    }
    state.resolve(result);
}
function startProbeTimer(state, timeoutMs, checks, startedAt, candidate) {
    state.timerRef.id = setTimeout(() => {
        state.timedOut = true;
        try {
            state.child.kill('SIGKILL');
        }
        catch {
            /* already gone */
        }
        const failure = failCheck('timeout', 'probe 超时', '超过 ' + String(timeoutMs) + 'ms 未返回（冷启动的自定义 venv 可能较慢）', '重试；若稳定超时，README/文档记录了 probe 预算上限');
        finishProbe(state, errorResult('dnn_probe_timeout', 'probe timed out after ' + String(timeoutMs) + 'ms', [...checks, failure], startedAt, candidate));
    }, timeoutMs);
}
function onProbeSpawnError(state, error, checks, startedAt, candidate) {
    state.spawnError = error instanceof Error ? error : new Error(text(error));
    try {
        state.child.kill('SIGKILL');
    }
    catch {
        /* ignore */
    }
    const failure = failCheck('spawn', '启动 probe', state.spawnError.message, '检查解释器路径、可执行权限与 venv 是否完整');
    finishProbe(state, errorResult('dnn_probe_failed', state.spawnError.message, [...checks, failure], startedAt, candidate));
}
function onProbeStdoutData(state, chunk) {
    const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    state.stdoutBytes += piece.byteLength;
    if (state.stdoutBytes > MAX_STDOUT_BYTES) {
        state.stdout = '';
        try {
            state.child.kill('SIGKILL');
        }
        catch {
            /* ignore */
        }
        return;
    }
    state.stdout += piece.toString('utf8');
}
function onProbeStderrData(state, chunk) {
    state.stderr += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
}
function parsePythonChecks(body) {
    const pythonChecks = [];
    const rawChecks = Array.isArray(body.checks) ? body.checks : [];
    for (const raw of rawChecks) {
        const item = asRecord(raw);
        const id = text(item.id);
        const status = item.status;
        if (!id || (status !== 'pass' && status !== 'warn' && status !== 'fail'))
            continue;
        pythonChecks.push({
            id,
            label: text(item.label) || id,
            status,
            detail: text(item.detail),
            ...(text(item.fix) ? { fix: text(item.fix) } : {}),
        });
    }
    return pythonChecks;
}
function onProbeClose(state, code, checks, startedAt, candidate) {
    state.exited = true;
    if (state.done)
        return;
    if (state.timedOut)
        return;
    if (state.spawnError)
        return;
    if (state.stdoutBytes > MAX_STDOUT_BYTES) {
        finishProbe(state, errorResult('dnn_probe_failed', 'probe.py output exceeded 1 MiB', checks, startedAt, candidate));
        return;
    }
    const exitCode = typeof code === 'number' ? code : null;
    if (exitCode !== 0) {
        finishProbe(state, errorResult('dnn_probe_failed', 'probe.py exited with ' +
            String(exitCode) +
            (state.stderr ? ': ' + state.stderr.trim().slice(0, 300) : ''), checks, startedAt, candidate));
        return;
    }
    const parsed = parseProbeStdout(state.stdout);
    if (!parsed.ok) {
        finishProbe(state, errorResult('dnn_probe_failed', parsed.message, checks, startedAt, candidate));
        return;
    }
    const pythonChecks = parsePythonChecks(parsed.body);
    const merged = [...checks, ...pythonChecks];
    finishProbe(state, {
        ok: summarize(merged).fail === 0,
        checks: merged,
        summary: summarize(merged),
        elapsedMs: Date.now() - startedAt,
        candidate,
    });
}
function runProbeProcess(ctx) {
    return new Promise((resolve) => {
        const state = {
            done: false,
            timerRef: { id: undefined },
            stdout: '',
            stdoutBytes: 0,
            stderr: '',
            timedOut: false,
            exited: false,
            spawnError: null,
            resolve,
            child: null,
        };
        let child;
        try {
            child = ctx.spawn(ctx.interpreter.command, [...ctx.interpreter.args, '-B', ctx.script], {
                shell: false,
                windowsHide: true,
                stdio: ['pipe', 'pipe', 'pipe'],
                env: probeEnv(ctx.env),
            });
        }
        catch (error) {
            ctx.checks.push(failCheck('spawn', '启动 probe', error instanceof Error ? error.message : String(error), '检查解释器路径与权限'));
            finishProbe(state, errorResult('dnn_probe_failed', 'spawn failed', ctx.checks, ctx.startedAt, ctx.candidate));
            return;
        }
        state.child = child;
        startProbeTimer(state, ctx.timeoutMs, ctx.checks, ctx.startedAt, ctx.candidate);
        child.on('error', (error) => onProbeSpawnError(state, error, ctx.checks, ctx.startedAt, ctx.candidate));
        child.stdout?.on('data', (chunk) => onProbeStdoutData(state, chunk));
        child.stderr?.on('data', (chunk) => onProbeStderrData(state, chunk));
        // A closed pipe rejects the async write with EPIPE; without a listener that
        // is an unhandled 'error' on the stream and takes the host down.
        child.stdin?.on?.('error', (error) => {
            if (state.done)
                return;
            finishProbe(state, errorResult('dnn_probe_failed', 'failed to send probe request: ' +
                (error instanceof Error ? error.message : String(error)), ctx.checks, ctx.startedAt, ctx.candidate));
        });
        child.on('close', (code) => onProbeClose(state, code, ctx.checks, ctx.startedAt, ctx.candidate));
        try {
            child.stdin?.write(ctx.payload);
            child.stdin?.end();
        }
        catch (error) {
            finishProbe(state, errorResult('dnn_probe_failed', 'failed to send probe request: ' +
                (error instanceof Error ? error.message : String(error)), ctx.checks, ctx.startedAt, ctx.candidate));
        }
    });
}
export async function probeDnn(options) {
    const startedAt = Date.now();
    const env = options.env ?? process.env;
    const home = path.resolve(options.home ?? getDnnHome());
    const normalized = normalizeDnnCandidate(options.candidate);
    if (!normalized.ok) {
        return errorResult('invalid_params', normalized.message, [], startedAt, null);
    }
    const candidate = normalized.candidate;
    const checks = [];
    const lockedValue = options.envDnnValue;
    if (options.envLocked &&
        typeof lockedValue === 'boolean' &&
        candidate.features.dnn !== lockedValue) {
        checks.push({
            id: 'feature',
            label: 'features.dnn',
            status: 'warn',
            detail: '候选 features.dnn=' +
                String(candidate.features.dnn) +
                '，但 DSH_BLENDER_DNN 锁定为 ' +
                String(lockedValue) +
                '；保存会被拒绝（dnn_env_locked）',
            fix: '移除 DSH_BLENDER_DNN，或让开关与锁定值一致后重启 Gateway',
        });
    }
    else {
        checks.push(passCheck('feature', 'features.dnn', candidate.features.dnn
            ? 'true' + (options.envLocked ? '；DSH_BLENDER_DNN 已锁定该值' : '')
            : 'false；DNN 未启用，模型缺失只会是 warning'));
    }
    if (candidate.dnn.backend === 'opencv' && candidate.dnn.device !== 'cpu') {
        checks.push(failCheck('candidate', 'backend/device 组合', 'backend=opencv 只支持 CPU，device=' + candidate.dnn.device + ' 需要自备 ONNX Runtime venv', '把 vision.dnn.device 改成 cpu，或设置 vision.venv 与 backend=onnxruntime'));
        return errorResult('invalid_params', 'opencv backend only supports device=cpu', checks, startedAt, candidate);
    }
    const interpreter = options.resolveInterpreter
        ? options.resolveInterpreter(candidate)
        : resolveProbeInterpreter(candidate, {
            home,
            sharedRoot: options.sharedRoot,
            env,
            which: options.which,
        });
    if (!interpreter) {
        checks.push(failCheck('interpreter', 'Python 解释器', '未找到可用解释器（vision.venv / vision.python / 托管 venv / 系统 Python 均不可用）', '安装 Python 3.11–3.13 并让插件完成托管 venv 安装，或设置 vision.venv 指向自备环境'));
        return errorResult('dnn_probe_failed', 'no usable Python interpreter', checks, startedAt, candidate);
    }
    checks.push(passCheck('interpreter', 'Python 解释器', interpreter.source + ': ' + interpreter.command));
    const script = options.probeScript ?? probeScriptPath();
    const modelsDir = options.modelsDir ?? dnnPaths(home, options.sharedRoot, env).modelsDir;
    if (!fs.existsSync(script)) {
        checks.push(failCheck('probe_script', 'probe.py', '未找到 ' + script, '插件安装不完整；重新安装/更新插件'));
        return errorResult('dnn_probe_failed', 'probe.py not found', checks, startedAt, candidate);
    }
    const payload = JSON.stringify({
        candidate,
        home,
        modelsDir,
        workerDir: path.dirname(script),
    });
    const spawn = options.spawn ?? defaultSpawn;
    const timeoutMs = options.timeoutMs ?? DNN_PROBE_TIMEOUT_MS;
    return runProbeProcess({
        candidate,
        checks,
        payload,
        spawn,
        timeoutMs,
        interpreter,
        script,
        env,
        startedAt,
    });
}
//# sourceMappingURL=probe.js.map