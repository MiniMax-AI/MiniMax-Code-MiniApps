/**
 * JS/TS: resolve a relative module specifier to a file of the project.
 *
 * Plain string work (no `path` module), so it runs in the browser too.
 */
/** Extensions tried after the specifier, then as an `index` file in it. */
const EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'];
/** `dir` joined with `spec`, `.` and `..` segments applied (`src/routes` + `../models/user` → `src/models/user`). */
function joinRelative(dir, spec) {
    const parts = dir === '' ? [] : dir.split('/');
    for (const segment of spec.split('/')) {
        if (segment === '' || segment === '.')
            continue;
        if (segment === '..') {
            if (parts.length > 0 && parts[parts.length - 1] !== '..' && parts[parts.length - 1] !== '')
                parts.pop();
            else
                parts.push('..');
        }
        else {
            parts.push(segment);
        }
    }
    return parts.join('/');
}
/**
 * The project file a relative import (`./models`, `../db/schema.js`) in
 * `fromFile` names, or null when it is not relative or not in `knownFiles`.
 * A `.js` / `.mjs` / `.cjs` specifier also names the TypeScript file of the
 * same stem (TypeScript ES module imports name the emitted file).
 */
export function resolveJsRelativeModule(fromFile, spec, knownFiles) {
    if (!spec.startsWith('./') && !spec.startsWith('../') && spec !== '.' && spec !== '..')
        return null;
    const slash = fromFile.lastIndexOf('/');
    const base = joinRelative(slash >= 0 ? fromFile.slice(0, slash) : '', spec);
    const stems = [base];
    const emitted = /\.(?:m|c)?js$/.exec(base);
    if (emitted)
        stems.push(base.slice(0, -emitted[0].length));
    const candidates = [];
    for (const stem of stems) {
        candidates.push(stem, ...EXTENSIONS.map(e => stem + e), ...EXTENSIONS.map(e => `${stem}/index${e}`));
    }
    for (const c of candidates)
        if (knownFiles.has(c))
            return c;
    return null;
}
//# sourceMappingURL=js-project-modules.js.map