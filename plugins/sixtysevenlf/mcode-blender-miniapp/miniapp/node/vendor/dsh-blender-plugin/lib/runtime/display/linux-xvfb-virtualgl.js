import fs from 'node:fs';
import { DisplayProviderError } from './errors.js';
import { resolveVirtualGuiFeature } from './feature.js';
import { buildDisplayCapabilities, canReadLinuxGpu, onPath } from './prerequisites.js';
const READY_TIMEOUT_MS = 15_000;
const READY_GRACE_MS = 750;
const STOP_TIMEOUT_MS = 10_000;
const LOG_LINES = 80;
// Provider instances are created per virtual-gui start, so a reservation must be
// process-wide: two concurrent starts must not pick the same :N before either
// Xvfb has created its socket (the per-instance usedDisplays set cannot see them).
const RESERVED_DISPLAYS = new Set();
const XVFB_FIX = 'Ubuntu/Debian: sudo apt install xvfb; Fedora: sudo dnf install xorg-x11-server-Xvfb';
const BLENDER_FIX = 'set DSH_BLENDER_EXE or install Blender';
function pushTail(lines, line) {
    lines.push(line);
    if (lines.length > LOG_LINES)
        lines.shift();
}
function attachLines(child, onLine) {
    const bind = (stream, name) => {
        if (!stream)
            return;
        let buffer = '';
        stream.on('data', (chunk) => {
            buffer += chunk.toString();
            let index = buffer.indexOf('\n');
            while (index >= 0) {
                onLine(buffer.slice(0, index), name);
                buffer = buffer.slice(index + 1);
                index = buffer.indexOf('\n');
            }
        });
    };
    bind(child.stdout, 'stdout');
    bind(child.stderr, 'stderr');
}
function displayPath(number) {
    return '/tmp/.X11-unix/X' + String(number);
}
function lockPath(number) {
    return '/tmp/.X' + String(number) + '-lock';
}
function runnable(file, exists) {
    try {
        return exists(file);
    }
    catch (e) {
        return false;
    }
}
function signalTree(child, signal, custom) {
    const pid = child.pid;
    if (custom) {
        try {
            custom(child, signal);
        }
        catch (e) {
            /* already gone */
        }
        return;
    }
    try {
        if (pid)
            process.kill(-pid, signal);
        else
            child.kill(signal);
    }
    catch (e) {
        try {
            child.kill(signal);
        }
        catch (ignored) {
            /* already gone */
        }
    }
}
function waitExit(child, timeoutMs) {
    const exited = () => child.exitCode !== null || child.signalCode !== null;
    if (exited())
        return Promise.resolve(true);
    return new Promise((resolve) => {
        let timer = null;
        const done = (value) => {
            if (timer)
                clearTimeout(timer);
            child.removeListener('exit', onExit);
            resolve(value);
        };
        const onExit = () => done(true);
        child.once('exit', onExit);
        // Keep this timer referenced: stop() is a bounded shutdown and must settle
        // even when the child was already killed before we attached the listener.
        timer = setTimeout(() => done(exited()), timeoutMs);
    });
}
/** One Xvfb + Blender GUI pair; the Linux L1 implementation of DisplayProvider. */
export class LinuxXvfbVirtualGlProvider {
    kind = 'linux-xvfb-virtualgl';
    options;
    records = new Map();
    usedDisplays = new Set();
    counter = 0;
    constructor(options) {
        this.options = options;
    }
    env() {
        return { ...process.env, ...(this.options.env || {}) };
    }
    exists(file) {
        return (this.options.fileExists || fs.existsSync)(file);
    }
    capabilities() {
        return buildDisplayCapabilities({
            platform: 'linux',
            configured: this.options.feature === undefined
                ? this.options.config.features.virtualGui
                : this.options.feature,
            source: this.options.featureSource === undefined
                ? this.options.config.features.source
                : this.options.featureSource,
            env: this.options.env,
            checks: this.options.checks,
            blenderExe: this.options.blenderExe,
            providerImplemented: true,
        });
    }
    /** Resolve commands and the GL transport before spawning anything. */
    commandSpec(request) {
        this.assertPlatform();
        this.assertFeatureEnabled();
        const env = this.env();
        const programs = this.resolvePrograms(env);
        const number = this.pickDisplay();
        const display = ':' + String(number);
        const spawnEnv = this.buildSpawnEnv(env, display, request.instanceId);
        const options = this.buildSpawnOptions(spawnEnv);
        const width = this.options.width || 1280;
        const height = this.options.height || 720;
        const extra = Array.isArray(request.blenderArgs) ? request.blenderArgs.map(String) : [];
        const hardwareGl = programs.hardwareGl && programs.vglrun !== null;
        const blenderArgs = hardwareGl && programs.vglrun ? ['-d', 'egl', programs.blender, ...extra] : extra;
        return {
            display,
            xvfb: {
                command: programs.xvfb,
                args: [display, '-screen', '0', width + 'x' + height + 'x24', '-nolisten', 'tcp', '-ac'],
                options,
            },
            blender: {
                command: hardwareGl && programs.vglrun ? programs.vglrun : programs.blender,
                args: blenderArgs,
                options,
            },
            hardwareGl,
            glTransport: hardwareGl ? 'vglrun -d egl' : 'xvfb software GL (preview-only)',
        };
    }
    assertPlatform() {
        const platform = this.options.platform || process.platform;
        if (!this.options.spawnImpl && platform !== 'linux') {
            throw new DisplayProviderError('config', 'unsupported_platform', 'the Linux Xvfb provider can only run on Linux (platform=' + platform + ')', 'virtual-gui on Windows uses the hidden-desktop provider; on macOS use user-gui or headless render');
        }
    }
    assertFeatureEnabled() {
        const feature = resolveVirtualGuiFeature({
            platform: 'linux',
            configured: this.options.feature === undefined
                ? this.options.config.features.virtualGui
                : this.options.feature,
            source: this.options.featureSource === undefined
                ? this.options.config.features.source
                : this.options.featureSource,
            v0Released: true,
        });
        if (feature.value !== 'on') {
            throw new DisplayProviderError('config', 'feature_disabled', 'Linux virtual-gui is preview-only and disabled (features.virtualGui=' +
                feature.value +
                ')', 'set features.virtualGui=on in dsh-blender.config.json (or DSH_BLENDER_VIRTUAL_GUI=on) to opt into the preview', { feature: feature.value, feature_source: feature.source });
        }
    }
    resolvePrograms(env) {
        const xvfb = this.options.xvfbPath === undefined ? onPath('Xvfb', env) : this.options.xvfbPath;
        if (!xvfb) {
            throw new DisplayProviderError('config', 'xvfb_missing', 'Xvfb is not on PATH', XVFB_FIX, {
                path: String(env.PATH || ''),
            });
        }
        const blender = String(this.options.blenderExe || this.options.config.blenderExe || '');
        if (!blender || !runnable(blender, (f) => this.exists(f))) {
            throw new DisplayProviderError('config', 'blender_exe_missing', blender
                ? 'blender executable does not exist: ' + blender
                : 'blender executable not configured', BLENDER_FIX, { blenderExe: blender || null, source: this.options.config.source.blenderExe });
        }
        const vglrun = this.options.vglrunPath === undefined ? onPath('vglrun', env) : this.options.vglrunPath;
        const gpuOk = (this.options.gpuReadable || (() => canReadLinuxGpu().ok))();
        return { xvfb, blender, vglrun: vglrun || null, hardwareGl: Boolean(vglrun) && gpuOk };
    }
    buildSpawnEnv(env, display, instanceId) {
        const spawnEnv = {
            ...env,
            DISPLAY: display,
            XDG_SESSION_TYPE: 'x11',
            GDK_BACKEND: 'x11',
            DSHBB_GATEWAY_PORT: String(this.options.config.gatewayPort),
            DSHBB_SESSION_KIND: 'virtual-gui',
        };
        // WSLg inherits Wayland; Blender must never pick it (5.19 exit-139 crash).
        delete spawnEnv.WAYLAND_DISPLAY;
        if (instanceId)
            spawnEnv.DSHBB_INSTANCE_ID = String(instanceId);
        return spawnEnv;
    }
    buildSpawnOptions(spawnEnv) {
        return {
            stdio: ['ignore', 'pipe', 'pipe'],
            env: spawnEnv,
            detached: true,
            ...(this.options.workDir ? { cwd: this.options.workDir } : {}),
        };
    }
    pickDisplay() {
        let number = this.options.displayBase || 90;
        while (RESERVED_DISPLAYS.has(number) ||
            this.usedDisplays.has(number) ||
            this.exists(lockPath(number)) ||
            this.exists(displayPath(number)))
            number += 1;
        RESERVED_DISPLAYS.add(number);
        this.usedDisplays.add(number);
        return number;
    }
    releaseDisplay(number) {
        this.usedDisplays.delete(number);
        RESERVED_DISPLAYS.delete(number);
    }
    displayReady(display, xvfb) {
        if (this.options.displayReady)
            return this.options.displayReady(display, xvfb);
        const number = Number(display.slice(1));
        const socket = displayPath(number);
        const timeoutMs = this.options.readyTimeoutMs || READY_TIMEOUT_MS;
        return new Promise((resolve, reject) => {
            const deadline = Date.now() + timeoutMs;
            const timer = setInterval(() => {
                if (this.exists(socket)) {
                    clearInterval(timer);
                    resolve(true);
                    return;
                }
                if (xvfb.exitCode !== null) {
                    clearInterval(timer);
                    reject(new DisplayProviderError('spawn', 'xvfb_exited', 'Xvfb exited before ' + display + ' became ready (exit ' + xvfb.exitCode + ')', XVFB_FIX, { display, exitCode: xvfb.exitCode }));
                    return;
                }
                if (Date.now() >= deadline) {
                    clearInterval(timer);
                    reject(new DisplayProviderError('spawn', 'provider_timeout', 'Xvfb did not create ' + display + ' within ' + timeoutMs + 'ms', XVFB_FIX, { display, timeoutMs }));
                }
            }, 25);
            if (typeof timer.unref === 'function')
                timer.unref();
        });
    }
    grace(blender, stdout, stderr) {
        const delay = this.options.readyGraceMs === undefined ? READY_GRACE_MS : this.options.readyGraceMs;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                if (blender.exitCode !== null)
                    reject(new DisplayProviderError('spawn', 'blender_exited', 'Blender exited before the display became usable (exit ' + blender.exitCode + ')', 'inspect the provider output; a missing X connection or add-on error is the usual cause', { exitCode: blender.exitCode, stdout: stdout.slice(), stderr: stderr.slice() }));
                else
                    resolve();
            }, delay);
            if (typeof timer.unref === 'function')
                timer.unref();
        });
    }
    async start(request) {
        const spec = this.commandSpec(request);
        const supervisor = this.options.supervisor;
        if (!supervisor)
            throw new DisplayProviderError('config', 'spawn_failed', 'display provider requires the App ProcessSupervisor', 'restart the Gateway');
        const spawn = (child) => {
            const handle = supervisor.start({
                command: child.command,
                args: child.args,
                cwd: child.options.cwd,
                env: child.options.env,
                timeoutMs: 0, // the provider owns ready/stop timeouts
                stdio: 'pipe',
            });
            if (!handle.child) {
                throw new DisplayProviderError('spawn', 'provider_spawn_failed', 'the display provider could not spawn ' + child.command, 'install xvfb and Blender, or set xvfbPath / blenderExe to real executables');
            }
            return handle.child;
        };
        const stdout = [];
        const stderr = [];
        let xvfb;
        try {
            xvfb = spawn(spec.xvfb);
        }
        catch (error) {
            this.releaseDisplay(Number(spec.display.slice(1)));
            throw error;
        }
        attachLines(xvfb, (line, stream) => {
            if (line)
                pushTail(stream === 'stdout' ? stdout : stderr, '[xvfb] ' + line);
            this.options.onOutput?.(line, stream);
        });
        try {
            await this.displayReady(spec.display, xvfb);
        }
        catch (error) {
            signalTree(xvfb, 'SIGKILL', this.options.signalGroup);
            this.releaseDisplay(Number(spec.display.slice(1)));
            throw error;
        }
        let blender;
        try {
            blender = spawn(spec.blender);
        }
        catch (error) {
            signalTree(xvfb, 'SIGKILL', this.options.signalGroup);
            this.releaseDisplay(Number(spec.display.slice(1)));
            throw error;
        }
        attachLines(blender, (line, stream) => {
            if (line)
                pushTail(stream === 'stdout' ? stdout : stderr, line);
            this.options.onOutput?.(line, stream);
        });
        try {
            await this.grace(blender, stdout, stderr);
        }
        catch (error) {
            signalTree(blender, 'SIGKILL', this.options.signalGroup);
            signalTree(xvfb, 'SIGKILL', this.options.signalGroup);
            this.releaseDisplay(Number(spec.display.slice(1)));
            throw error;
        }
        const id = 'display_' + ++this.counter;
        const handle = {
            id,
            display: spec.display,
            pid: blender.pid || null,
            provider: this.kind,
        };
        const record = {
            handle,
            xvfb,
            blender,
            number: Number(spec.display.slice(1)),
            hardwareGl: spec.hardwareGl,
            glTransport: spec.glTransport,
            stdout,
            stderr,
            exitCode: null,
            startedAt: Date.now(),
        };
        this.records.set(id, record);
        blender.once('exit', (code) => {
            record.exitCode = code;
            this.options.onExit?.(handle, code);
        });
        return handle;
    }
    cleanupDisplay(number, xvfbPid) {
        this.releaseDisplay(number);
        // Never unlink another Xvfb's socket/lock: only clean files whose lock pid is ours.
        let lockPid;
        try {
            const parsed = Number.parseInt(fs.readFileSync(lockPath(number), 'utf8').trim(), 10);
            lockPid = Number.isFinite(parsed) ? parsed : null;
        }
        catch (e) {
            lockPid = null;
        }
        if (lockPid !== null && lockPid !== (xvfbPid || -1))
            return;
        for (const file of [displayPath(number), lockPath(number)]) {
            try {
                if (fs.existsSync(file))
                    fs.unlinkSync(file);
            }
            catch (e) {
                /* Xvfb normally removes both itself */
            }
        }
    }
    async stop(instance) {
        const record = this.records.get(instance.id);
        if (!record)
            return;
        const timeoutMs = this.options.stopTimeoutMs || STOP_TIMEOUT_MS;
        signalTree(record.blender, 'SIGTERM', this.options.signalGroup);
        signalTree(record.xvfb, 'SIGTERM', this.options.signalGroup);
        const [blenderExit, xvfbExit] = await Promise.all([
            waitExit(record.blender, timeoutMs),
            waitExit(record.xvfb, timeoutMs),
        ]);
        if (!blenderExit)
            signalTree(record.blender, 'SIGKILL', this.options.signalGroup);
        if (!xvfbExit)
            signalTree(record.xvfb, 'SIGKILL', this.options.signalGroup);
        const finalWaitMs = Math.min(1000, timeoutMs);
        const [blenderGone, xvfbGone] = await Promise.all([
            waitExit(record.blender, finalWaitMs),
            waitExit(record.xvfb, finalWaitMs),
        ]);
        if (!blenderGone || !xvfbGone) {
            throw new DisplayProviderError('session', 'provider_stop_failed', 'a display child is still running after bounded stop: blender=' +
                String(blenderGone) +
                ' xvfb=' +
                String(xvfbGone), 'inspect the Xvfb/Blender process tree and stop it before retrying', {
                provider: this.kind,
                instanceId: instance.id,
                blenderPid: record.blender.pid ?? null,
                xvfbPid: record.xvfb.pid ?? null,
            });
        }
        this.cleanupDisplay(record.number, record.xvfb.pid);
        this.records.delete(instance.id);
    }
    async health(instance) {
        const record = this.records.get(instance.id);
        if (!record) {
            return { ok: false, detail: 'display handle is not owned by this Gateway (already stopped)' };
        }
        if (record.xvfb.exitCode !== null) {
            return { ok: false, detail: 'Xvfb exited with code ' + String(record.xvfb.exitCode) };
        }
        if (record.exitCode !== null) {
            return { ok: false, detail: 'Blender exited with code ' + String(record.exitCode) };
        }
        return {
            ok: true,
            detail: 'xvfb pid=' +
                String(record.xvfb.pid || '?') +
                ' blender pid=' +
                String(record.blender.pid || '?') +
                ' display=' +
                record.handle.display +
                ' gl=' +
                record.glTransport,
        };
    }
    /** Relay tail plus the chosen GL transport for diagnostics; null when unowned. */
    output(instance) {
        const record = this.records.get(instance.id);
        if (!record)
            return null;
        return {
            stdout: record.stdout.slice(),
            stderr: record.stderr.slice(),
            exitCode: record.exitCode,
            startedAt: record.startedAt,
            hardware_gl: record.hardwareGl,
            gl_transport: record.glTransport,
        };
    }
}
//# sourceMappingURL=linux-xvfb-virtualgl.js.map