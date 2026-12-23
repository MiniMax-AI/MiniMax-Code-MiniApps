/**
 * Host-side mirror of runtime/home.ts.
 *
 * src/ must not import runtime/ (the build keeps the two layers separate), so
 * the host resolves the same data root with the same rules here:
 *   DSH_BLENDER_HOME -> DSH_BLENDER_PROFILE_HOME -> $DSH_HOME/dsh-blender -> ~/.dsh/dsh-blender
 * The shared runtime root is independent from the profile-private home.
 * tests/unit/js/dnn-home.test.ts imports both resolvers and asserts they agree
 * for the same env matrix; keep the two files in lockstep.
 *
 * Everything below home/vision (runtime.json, runtime-state.json) is profile-private;
 * shared visual assets (models/, venv/, cache/, install.lock, install-state.json,
 * install.log, notices) live under <shared root>/vision/ (shared vision). The host only
 * writes runtime.json and shared model assets, never runtime-state.json.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export const HOME_DIR = 'dsh-blender';
export const GPU_DIY_FILENAME = 'GPU-DIY.md';
/** Same subdirectories as runtime/home.ts HOME_LAYOUT_DIRS; keep the two lists in lockstep. */
export const HOST_HOME_LAYOUT_DIRS = [
    'logs',
    'state',
    'jobs',
    'sessions',
    'queue',
    'cache',
    'vision',
];
export const DNN_DOCS_URL = 'https://github.com/sixtysevenlf/dsh-blender-plugin/blob/main/docs/vision-custom-backend.md';
function cleanEnv(value) {
    return typeof value === 'string' ? value.trim() : '';
}
function defaultRoot(env, homedir) {
    const dshHome = cleanEnv(env.DSH_HOME);
    if (dshHome)
        return path.resolve(dshHome, HOME_DIR);
    return path.join(homedir, '.dsh', HOME_DIR);
}
/** Same encoding as runtime/home.ts encodeProfileDir(). */
export function encodeProfileDir(profile) {
    const raw = typeof profile === 'string' ? profile : String(profile ?? '');
    const hash = createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 8);
    let slug = raw
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^[-._]+|[-._]+$/g, '')
        .slice(0, 40)
        .replace(/[-._]+$/g, '');
    if (!slug)
        slug = 'p';
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|-|$)/i.test(slug))
        slug = 'p-' + slug;
    return slug + '-' + hash;
}
/** Same rules as runtime/home.ts resolveSharedHome(). */
export function resolveSharedHome(env = process.env, homedir = os.homedir()) {
    const explicit = cleanEnv(env.DSH_BLENDER_SHARED_HOME);
    if (explicit) {
        return {
            root: path.resolve(explicit),
            source: 'env',
            requestedFrom: 'DSH_BLENDER_SHARED_HOME=' + explicit,
        };
    }
    const dshHome = cleanEnv(env.DSH_HOME);
    if (dshHome) {
        return {
            root: path.resolve(dshHome, HOME_DIR),
            source: 'dsh_home',
            requestedFrom: 'DSH_HOME=' + dshHome,
        };
    }
    return {
        root: path.join(homedir, '.dsh', HOME_DIR),
        source: 'default',
        requestedFrom: '~/.dsh',
    };
}
/** Same rules as runtime/home.ts resolveProfileHome(). */
export function resolveProfileHome(profile, env = process.env, homedir = os.homedir()) {
    return path.join(defaultRoot(env, homedir), 'profiles', encodeProfileDir(profile));
}
/** Same rules as runtime/home.ts resolveHome(). */
export function resolveDnnHome(env = process.env, homedir = os.homedir()) {
    const explicit = cleanEnv(env.DSH_BLENDER_HOME);
    if (explicit) {
        return {
            home: path.resolve(explicit),
            source: 'env',
            requestedFrom: 'DSH_BLENDER_HOME=' + explicit,
        };
    }
    const profileHome = cleanEnv(env.DSH_BLENDER_PROFILE_HOME);
    if (profileHome) {
        return {
            home: path.resolve(profileHome),
            source: 'profile',
            requestedFrom: 'DSH_BLENDER_PROFILE_HOME=' + profileHome,
        };
    }
    const dshHome = cleanEnv(env.DSH_HOME);
    if (dshHome) {
        return {
            home: path.resolve(dshHome, HOME_DIR),
            source: 'dsh_home',
            requestedFrom: 'DSH_HOME=' + dshHome,
        };
    }
    return {
        home: path.join(homedir, '.dsh', HOME_DIR),
        source: 'default',
        requestedFrom: '~/.dsh',
    };
}
let cached = null;
export function getDnnHomeResolution() {
    if (!cached)
        cached = resolveDnnHome();
    return cached;
}
export function getDnnHome() {
    return getDnnHomeResolution().home;
}
export function resetDnnHomeCache() {
    cached = null;
}
function writeProbe(dir) {
    const probe = path.join(dir, '.dsh-blender-write-probe-' + String(process.pid) + '-' + String(Date.now()));
    try {
        fs.writeFileSync(probe, '');
    }
    finally {
        try {
            fs.unlinkSync(probe);
        }
        catch {
            /* probe cleanup is best effort */
        }
    }
}
/**
 * Host-side mirror of runtime/home.ts ensureHomeLayout(). Called from the
 * plugin apply() path so a read-only home surfaces {code:'home_unwritable'}
 * instead of every later writer failing one by one. Idempotent: existing
 * directories and user files are left untouched; never throws.
 */
export function ensureHostHomeLayout(home = getDnnHome()) {
    const target = path.resolve(home);
    try {
        fs.mkdirSync(target, { recursive: true });
        const dirs = {};
        for (const name of HOST_HOME_LAYOUT_DIRS) {
            const dir = path.join(target, name);
            fs.mkdirSync(dir, { recursive: true });
            dirs[name] = dir;
        }
        // mkdir on an existing read-only directory succeeds on POSIX; only a real
        // write proves the root is writable.
        writeProbe(target);
        return { ok: true, home: target, dirs };
    }
    catch (error) {
        return {
            ok: false,
            error: {
                code: 'home_unwritable',
                path: target,
                reason: error instanceof Error ? error.message : String(error),
                fix: '把 DSH_BLENDER_HOME（或 DSH_HOME）指向一个可写目录，或修复该目录的写权限后重启插件；' +
                    '插件不会把数据写进包目录或系统临时目录。',
            },
        };
    }
}
/**
 * Resolve the shared root for host calls. Production sets DSH_BLENDER_SHARED_HOME
 * in apply(); direct/unit calls without it keep the legacy home-local layout.
 */
export function resolveDnnSharedRoot(home, env = process.env, homedir = os.homedir()) {
    const root = path.resolve(home);
    const explicit = cleanEnv(env.DSH_BLENDER_SHARED_HOME);
    if (explicit)
        return path.resolve(explicit);
    const profileHome = cleanEnv(env.DSH_BLENDER_PROFILE_HOME);
    if (profileHome && path.resolve(profileHome) === root) {
        return resolveSharedHome(env, homedir).root;
    }
    const dshHome = cleanEnv(env.DSH_HOME);
    if (dshHome && root === path.resolve(dshHome, HOME_DIR))
        return root;
    return root;
}
export function dnnPaths(home = getDnnHome(), sharedRoot, env = process.env) {
    const root = path.resolve(home);
    const shared = path.resolve(sharedRoot ?? resolveDnnSharedRoot(root, env));
    const visionDir = path.join(root, 'vision');
    const sharedVisionDir = path.join(shared, 'vision');
    const modelsDir = path.join(sharedVisionDir, 'models');
    return {
        home: root,
        sharedRoot: shared,
        visionDir,
        runtimeJson: path.join(visionDir, 'runtime.json'),
        runtimeState: path.join(visionDir, 'runtime-state.json'),
        sharedVisionDir,
        modelsDir,
        modelsYml: path.join(modelsDir, 'models.yml'),
        assetPath: path.join(modelsDir, GPU_DIY_FILENAME),
        venvDir: path.join(sharedVisionDir, 'venv'),
        cacheDir: path.join(sharedVisionDir, 'cache'),
        installLock: path.join(sharedVisionDir, 'install.lock'),
        installState: path.join(sharedVisionDir, 'install-state.json'),
        installLog: path.join(sharedVisionDir, 'install.log'),
        noticesPath: path.join(sharedVisionDir, 'THIRD_PARTY_NOTICES.md'),
        docsUrl: DNN_DOCS_URL,
        probeScriptSuffix: path.join('runtime', 'vision', 'worker', 'probe.py'),
    };
}
/** Absolute probe.py path both in the source tree and in lib/ (both ../.. = package root). */
export function probeScriptPath() {
    return fileURLToPath(new URL('../../../runtime/vision/worker/probe.py', import.meta.url));
}
export function ensureDnnModelsDir(home = getDnnHome(), sharedRoot, env = process.env) {
    const dir = dnnPaths(home, sharedRoot, env).modelsDir;
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}
function readBundledGpuDiy() {
    return fs.readFileSync(new URL('../../../runtime/vision/assets/GPU-DIY.md', import.meta.url), 'utf8');
}
/**
 * Copy the bilingual quick-start into <shared root>/vision/models/GPU-DIY.md when it
 * is missing. An existing file — ours or the user's — is never overwritten.
 */
export function ensureGpuDiyAsset(home = getDnnHome(), deps = {}) {
    const target = dnnPaths(home, deps.sharedRoot, deps.env).assetPath;
    try {
        let body;
        if (deps.readAsset)
            body = deps.readAsset();
        else if (typeof deps.assetText === 'string')
            body = deps.assetText;
        else
            body = readBundledGpuDiy();
        fs.mkdirSync(path.dirname(target), { recursive: true });
        try {
            fs.writeFileSync(target, body, { flag: 'wx' });
            return { ok: true, path: target, created: true };
        }
        catch (error) {
            if (error.code === 'EEXIST') {
                return { ok: true, path: target, created: false };
            }
            throw error;
        }
    }
    catch (error) {
        return {
            ok: false,
            path: target,
            created: false,
            code: 'gpu_diy_asset_unavailable',
            message: error instanceof Error ? error.message : String(error),
        };
    }
}
//# sourceMappingURL=home.js.map