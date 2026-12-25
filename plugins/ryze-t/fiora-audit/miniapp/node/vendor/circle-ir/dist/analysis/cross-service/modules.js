/**
 * Relative module resolution over the project's file list (no file system).
 */
const EXTENSIONS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'];
function normalise(p) {
    const abs = p.startsWith('/');
    const out = [];
    for (const seg of p.split('/')) {
        if (seg === '' || seg === '.')
            continue;
        if (seg === '..')
            out.pop();
        else
            out.push(seg);
    }
    return (abs ? '/' : '') + out.join('/');
}
function dirOf(file) {
    const i = file.lastIndexOf('/');
    return i >= 0 ? file.slice(0, i) : '';
}
/** The project file a relative `import`/`require` specifier names, if it is one. */
export function resolveModule(fromFile, spec, files) {
    if (!spec.startsWith('.'))
        return undefined;
    const base = normalise(dirOf(fromFile) + '/' + spec);
    const stem = base.replace(/\.(?:js|mjs|cjs|jsx)$/, '');
    for (const b of stem === base ? [base] : [base, stem]) {
        for (const ext of EXTENSIONS)
            if (files.has(b + ext))
                return b + ext;
        for (const ext of EXTENSIONS.slice(1))
            if (files.has(b + '/index' + ext))
                return b + '/index' + ext;
    }
    return undefined;
}
//# sourceMappingURL=modules.js.map