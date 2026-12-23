import fs from 'node:fs';
import { moduleNameOf } from '../../paths/manifest.js';
import { slipFixPath } from '../output/index.js';
import { winToWsl, wslToWin } from '../../config/platform.js';
/** 读 blender/python/dsh_blender_runtime 下的模块源码（诊断、示例、证据用；不再用于注入）。 */
export function readModuleSource(paths, name) {
    return fs.readFileSync(paths.pyModuleFile(name), 'utf8');
}
/**
 * v0.9.1（93-B3）：脚本路径解析。headless 的 `file=` 语义是 **.blend**（老成员误传 .py 会拿到
 * `File format is not supported`），现在：显式 `scriptFile=` 收 .py；`file=` 传 .py 时自动改当脚本并给提示。
 * Windows 路径（D:\ 或 \\wsl.localhost\）与 WSL 路径（/home/...）都能收。
 */
export function readScriptPath(p) {
    const s = slipFixPath(String(p), null); // v0.9.6 现场反馈：漏 / 的 WSL 路径先纠正
    const isWin = /^[A-Za-z]:[\\/]/.test(s) || s.slice(0, 2) === '\\\\';
    return { win: isWin ? s : wslToWin(s), wsl: isWin ? winToWsl(s) : s };
}
/** 模块地址（`<domain>.<module>`）→ 完整模块名；未知/非法地址直接报错。 */
export function pyModuleNameOf(paths, addr) {
    void paths;
    return moduleNameOf(addr);
}
export async function sceneEpoch(deps) {
    try {
        const out = await deps.addon.send('execute_code', { code: deps.kernelBootstrap + '\nprint("EPOCH " + _dsh_epoch_json())' }, 20000);
        const outRec = out !== null && typeof out === 'object' ? out : null;
        const t = outRec && typeof outRec.result === 'string' ? outRec.result : '';
        const l = t.split('\n').filter((x) => x.indexOf('EPOCH ') === 0);
        return l.length ? JSON.parse(l[l.length - 1].slice('EPOCH '.length)) : null;
    }
    catch (e) {
        return null;
    }
}
export function createKernelInternals(E) {
    const d = {
        addon: E.addon,
        injected: E.injected,
        kernelBootstrap: E.kernelBootstrap,
        paths: E.paths,
    };
    return {
        readModuleSource: (name) => readModuleSource(E.paths, name),
        readScriptPath,
        pyModuleNameOf: (addr) => pyModuleNameOf(E.paths, addr),
        sceneEpoch: () => sceneEpoch(d),
    };
}
//# sourceMappingURL=api.js.map