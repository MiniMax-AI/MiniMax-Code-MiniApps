/**
 * Pure runtime path computation: given the package root, config, env, platform
 * facts and the Python module manifest, derive every path the runtime uses.
 * Pass `exists` to keep the old fail-fast checks for missing module entries.
 */
import path from 'node:path';
import { blenderPath } from '../config/platform.js';
import { PY_MANIFEST, pyAddressNames, pyModuleNames } from './manifest.js';
const MODULE_PATHS = [
    ['KIT_PATH', 'kit'],
    ['GEO_PATH', 'geo'],
    ['RUNNER_PATH', 'runner'],
    ['PERF_PATH', 'perf'],
    ['VIEW_PATH', 'view'],
    ['CONTRACT_PATH', 'contract'],
    ['PLANNER_PATH', 'plan'],
    ['WORKER_PATH', 'worker'],
    ['TXN_PATH', 'txn'],
    ['QC_PATH', 'qc'],
    ['QC_RENDER_PATH', 'qc_render'],
    ['PRESET_PATH', 'presets'],
    ['AUDIT_PATH', 'audit'],
    ['MONTAGE_PATH', 'montage'],
    ['MOTION_PATH', 'motion'],
    ['ANIMATION_PATH', 'animation'],
    ['DELIVER_PATH', 'deliver'],
    ['GENERATOR_PATH', 'generator'],
    ['SCULPT_PATH', 'sculpt'],
    ['FIX_PATH', 'mesh_fix'],
    ['UV_PATH', 'uv_tools'],
    ['PRINT_PATH', 'printcheck'],
    ['SWEEP_PATH', 'sweep'],
    ['MATERIAL_PATH', 'material'],
    ['RENDER_GUARD_PATH', 'render_guard'],
    ['GATE_PATH', 'gate'],
    ['IMG_PATH', 'imgtools'],
    ['CALIB_PATH', 'calib'],
    ['FACE_PATH', 'faceeval'],
    ['HUMAN_PATH', 'human'],
    ['CLEARANCE_PATH', 'clearance'],
    ['VEHICLE_PATH', 'vehicle'],
    ['SHAPE_PATH', 'shapegen'],
    ['PIPELINE_PATH', 'pipeline'],
    ['ASSEMBLY_PATH', 'assembly'],
    ['BLOCKOUT_PATH', 'blockout'],
    ['VISUALREPORT_PATH', 'visualreport'],
    ['SHAPESOLVE_PATH', 'shapesolve'],
    ['EVALHARNESS_PATH', 'evalharness'],
    ['SURFACE_PATH', 'surface'],
];
function makePyModuleEntry(manifest, pyRoot, exists) {
    const names = pyModuleNames(manifest);
    return (name) => {
        const normalized = String(name == null ? '' : name)
            .trim()
            .replace(/\.py$/, '');
        const domain = Object.prototype.hasOwnProperty.call(manifest.modules, normalized)
            ? manifest.modules[normalized]
            : '';
        if (!domain)
            throw new Error('未知的 runtime Python 模块：' +
                normalized +
                '（生成的地址表未登记；可用：' +
                names.join(', ') +
                '）');
        const dir = path.join(pyRoot, 'dsh_blender_runtime', domain);
        if (manifest.packages.includes(normalized)) {
            const packaged = path.join(dir, normalized, '__init__.py');
            if (!exists(packaged))
                throw new Error('Python 模块 ' +
                    normalized +
                    ' 在生成的地址表里声明为包，但缺少 ' +
                    packaged +
                    '（应含入口 __init__.py）');
            return { key: domain + '/' + normalized + '/__init__.py', file: packaged };
        }
        const file = path.join(dir, normalized + '.py');
        if (!exists(file))
            throw new Error('Python 模块 ' +
                normalized +
                ' 缺少入口 ' +
                file +
                '（包形态须在生成的地址表中声明为 package）');
        return { key: domain + '/' + normalized + '.py', file };
    };
}
export function createPaths(input) {
    const platform = input.platform || process.platform;
    const exists = input.exists || (() => true);
    const manifest = input.manifest || PY_MANIFEST;
    const pyModuleEntry = makePyModuleEntry(manifest, input.pyRoot, exists);
    const pyModuleFile = (name) => pyModuleEntry(name).file;
    const pyModuleExists = (name) => {
        try {
            return exists(pyModuleFile(name));
        }
        catch {
            return false;
        }
    };
    const toBlender = (p) => blenderPath(p, input.config.blenderExe, input.isWsl, platform);
    const workDir = input.config.workDirWsl;
    const paths = {
        livePngWin: toBlender(path.join(workDir, 'dsh_live_viewport.png')),
        livePngWsl: path.join(workDir, 'dsh_live_viewport.png'),
        viewPngWin: toBlender(path.join(workDir, 'dsh_view_capture.png')),
        viewPngWsl: path.join(workDir, 'dsh_view_capture.png'),
    };
    const result = {
        PY_ROOT: input.pyRoot,
        PY_DOMAINS: manifest.domains,
        PY_ADDRESSES: pyAddressNames(manifest),
        PY_NON_ADDRESSES: manifest.nonAddresses,
        PY_MODULE_DOMAIN: manifest.modules,
        PY_PACKAGES: manifest.packages,
        PATHS: paths,
        ADDRESS: { host: input.config.addonHost, port: input.config.addonPort },
        toBlenderPath: (p) => blenderPath(p, input.config.blenderExe, input.isWsl, platform),
        blenderJoin: (...parts) => blenderPath(path.join(...parts), input.config.blenderExe, input.isWsl, platform),
        WIN_TMP: input.config.workDirWin,
        WSL_TMP: input.config.workDirWsl,
        LIVE_PNG_WIN: paths.livePngWin,
        LIVE_PNG_WSL: paths.livePngWsl,
        VIEW_PNG_WIN: paths.viewPngWin,
        VIEW_PNG_WSL: paths.viewPngWsl,
        USER_CONFIG_WIN: input.env.BLENDER_USER_CONFIG || input.config.blenderUserConfig || null,
        USER_SCRIPTS_WIN: input.env.BLENDER_USER_SCRIPTS || input.config.blenderUserScripts || null,
        BLENDER_EXE: input.config.blenderExe,
        ENV_SETTINGS: {
            os: platform === 'win32'
                ? 'windows'
                : platform === 'darwin'
                    ? 'macos'
                    : input.hasWindowsMount
                        ? 'wsl'
                        : 'linux',
            distro: input.distro,
            home: input.env.HOME || input.env.USERPROFILE || '',
        },
        pyModuleEntry,
        pyModuleFile,
        pyModuleNames: () => pyModuleNames(manifest),
        pyModuleExists,
    };
    for (const [exportName, moduleName] of MODULE_PATHS) {
        ;
        result[exportName] = pyModuleFile(moduleName);
    }
    return result;
}
//# sourceMappingURL=create.js.map