/**
 * Test-file naming for JS/TS only (issue acceptance: `*.test.*`, `*.spec.*`, `__tests__/`).
 * #1311: React Native / Expo platform tests (`*.test.ios.ts`, `*.spec.native.tsx`, …) and
 * Jest manual mocks under `__mocks__/`.
 */
const JS_TS_TEST_FILE = /(?:\.(?:test|spec)(?:\.(?:ios|android|native|web|windows|macos))?\.[cm]?[jt]sx?$)|(?:(?:^|\/)__(?:tests|mocks)__\/)/i;
const JS_TS_FILE = /\.(?:[cm]?[jt]sx?)$/i;
function normPath(file) {
    return file.replace(/\\/g, '/');
}
export function isJsTsFilePath(file) {
    return JS_TS_FILE.test(normPath(file));
}
export function isJsTsTestFilePath(file) {
    const p = normPath(file);
    return isJsTsFilePath(p) && JS_TS_TEST_FILE.test(p);
}
/**
 * Removes cross-file paths from test-only sources into production sinks (JS/TS).
 * Production→production and test→test paths are preserved.
 */
export function dropJsTestToProductionTaintPaths(paths) {
    return paths.filter(tp => {
        if (!tp.path_exists)
            return true;
        if (!isJsTsFilePath(tp.sink.file) && !isJsTsFilePath(tp.source.file))
            return true;
        if (isJsTsTestFilePath(tp.source.file) && !isJsTsTestFilePath(tp.sink.file)) {
            return false;
        }
        return true;
    });
}
//# sourceMappingURL=test-to-production-taint-gate.js.map