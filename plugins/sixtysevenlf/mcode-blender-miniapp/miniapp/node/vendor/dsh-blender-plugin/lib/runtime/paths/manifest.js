/**
 * Generated Python module registry.
 *
 * The single source is contracts/derived/addresses.json, projected to
 * shared/protocol/addresses.generated.ts by scripts/gen.mjs. This module only
 * shapes that projection for the runtime; it does not parse a second manifest.
 */
import { PY_ADDRESSES, PY_DOMAINS, PY_MODULES, PY_NON_ADDRESSES, PY_PACKAGES, } from '#shared/protocol/addresses.generated.js';
export const PY_MANIFEST = {
    version: 1,
    domains: [...PY_DOMAINS],
    modules: Object.fromEntries(Object.entries(PY_MODULES).map(([name, meta]) => [name, meta.domain])),
    nonAddresses: [...PY_NON_ADDRESSES].sort(),
    packages: [...PY_PACKAGES].sort(),
};
export function pyAddressNames(manifest = PY_MANIFEST) {
    return Object.keys(manifest.modules)
        .filter((name) => !manifest.nonAddresses.includes(name))
        .sort();
}
export function pyModuleNames(manifest = PY_MANIFEST) {
    return Object.keys(manifest.modules).sort();
}
/** `<domain>.<module>` address -> full module name; unknown/invalid addresses throw. */
export function moduleNameOf(addr, manifest = PY_MANIFEST) {
    const s = String(addr ?? '').trim();
    const parts = s.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1])
        throw new Error('Python 模块地址要写成 "<domain>.<module>"（例："render.qc"），收到：' + JSON.stringify(addr));
    const [domain, name] = parts;
    if (name.endsWith('_impl'))
        throw new Error('Python 模块地址不能指向实现包：' + s);
    if (manifest.nonAddresses.includes(name))
        throw new Error('Python 模块 ' + s + ' 不是地址模块（nonAddresses）：它没有模块级 API，不能 K.api/preload。');
    if (manifest.modules[name] !== domain || !Object.prototype.hasOwnProperty.call(PY_ADDRESSES, s))
        throw new Error('未知的 Python 模块地址：' +
            s +
            '（生成的地址表未登记；可用：' +
            Object.keys(manifest.modules)
                .filter((n) => !n.endsWith('_impl'))
                .sort()
                .map((n) => manifest.modules[n] + '.' + n)
                .join(', ') +
            '）');
    return 'dsh_blender_runtime.' + domain + '.' + name;
}
//# sourceMappingURL=manifest.js.map