/**
 * Calls into one dependency and the tests that reach them
 * (`dependency-calls@0.1`): for a dependency bump, every call site in the
 * subject that lands on the library, and which test entry points reach the
 * method that makes it.
 *
 * - **Calls**: `external` unresolved sites whose receiver type (the
 *   constructed type, or a static import's owner) is in one of the
 *   library's packages. The caller gives the packages, or a Maven
 *   `groupId:artifactId` (with the resolved jar's bytes, or a fallback
 *   table row): an artifact's packages are not readable from the subject's
 *   sources (`maven-packages.ts`).
 * - **Tests**: each `test` entry is walked on its own over the reach core's
 *   graph. A test reaches a call **strongly** when its path to the calling
 *   method uses only strong edges, **weakly** otherwise.
 * - **covered**: every call is reached strongly by at least one test, and no
 *   file is partial.
 * - **unattributed**: `external` sites with no receiver type, or a bare
 *   simple name no import qualifies (other than `java.lang`). They could be
 *   calls into the library; a merge rule that relies on there being no other
 *   calls reads this count too.
 *
 * Experimental and opt-in. Java reads receiver types (`java-graph@0.1`).
 * An npm package is named with `{ ecosystem: 'npm', package }`: a site counts
 * only when the graph recorded that package on it. A global, a built-in type's
 * method, and an ambient declaration are not that package. An external site
 * with no package still might be, so it stays unattributed.
 */
import { mavenPackages } from './maven-packages.js';
import { ReachGraph, partialFileDetails, walkFrom } from './reach.js';
export const DEPENDENCY_CALLS_SCHEME = 'dependency-calls@0.1';
/** `java.lang` types, which need no import. */
const JAVA_LANG = new Set([
    'Object', 'String', 'StringBuilder', 'StringBuffer', 'Math', 'System', 'Thread', 'Class', 'Runtime', 'Character',
    'Integer', 'Long', 'Short', 'Byte', 'Double', 'Float', 'Boolean', 'Number', 'Enum', 'Iterable', 'CharSequence',
    'Throwable', 'Exception', 'RuntimeException', 'Error', 'ProcessBuilder', 'ThreadLocal', 'ClassLoader', 'Record',
]);
const inPackages = (fqn, packages) => packages.some(p => fqn === p || fqn.startsWith(`${p}.`));
/**
 * External sites that are not a call into an npm package: a global (`console.log`,
 * `setTimeout`), a built-in type's method (`s.trim()`), an ambient declaration.
 */
const NPM_RULED_OUT = new Set([
    'not declared in the tree (global or ambient)',
    'builtin type',
    'declared without a body (ambient)',
]);
export function dependencyCalls(input, options) {
    if ('ecosystem' in options)
        return dependencyCallsNpm(input, options.package);
    const resolved = 'artifact' in options ? mavenPackages(options.artifact, { jar: options.jar }) : null;
    const given = 'artifact' in options ? [] : options.packages;
    const packages = [...new Set(resolved ? resolved.packages : given)].sort();
    const external = input.unresolved.filter(u => u.reason === 'external');
    const hits = external.filter(u => u.receiver !== undefined && inPackages(u.receiver, packages));
    const unattributedSites = external
        .filter(u => u.receiver === undefined || (!u.receiver.includes('.') && !JAVA_LANG.has(u.receiver)))
        .map(u => ({
        from: u.from,
        site: { file: u.site.file, line: u.site.line, col: u.site.col },
        methodName: u.methodName,
        ...(u.receiver !== undefined ? { receiver: u.receiver } : {}),
    }))
        .sort((a, b) => (a.site.file < b.site.file ? -1 : a.site.file > b.site.file ? 1 : a.site.line - b.site.line || a.site.col - b.site.col));
    const g = new ReachGraph(input);
    const tests = input.entries
        .filter(e => e.kind === 'test')
        .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)));
    const callers = new Set(hits.map(h => h.from));
    const reachedBy = new Map();
    for (const t of tests) {
        const visits = walkFrom(g, [{ id: t.id, weak: t.certainty === 'inferred' }]);
        for (const from of callers) {
            const cls = visits.has(`0${from}`) ? 'strong' : visits.has(`1${from}`) ? 'weak' : null;
            if (!cls)
                continue;
            const list = reachedBy.get(from) ?? [];
            list.push({ id: t.id, file: t.file, line: t.line, class: cls });
            reachedBy.set(from, list);
        }
    }
    const calls = hits
        .map(h => ({
        from: h.from,
        site: { file: h.site.file, line: h.site.line, col: h.site.col },
        methodName: h.methodName,
        receiver: h.receiver,
        tests: [...(reachedBy.get(h.from) ?? [])].sort((a, b) => (a.class === b.class ? 0 : a.class === 'strong' ? -1 : 1)),
    }))
        .sort((a, b) => (a.site.file < b.site.file ? -1 : a.site.file > b.site.file ? 1 : a.site.line - b.site.line || a.site.col - b.site.col));
    const uncovered = calls.filter(c => !c.tests.some(t => t.class === 'strong')).length;
    return {
        scheme: DEPENDENCY_CALLS_SCHEME,
        ids: 'ids@0.1',
        ...(resolved ? { artifact: resolved.artifact } : {}),
        packages,
        packageSource: resolved ? resolved.source : 'given',
        calls,
        uncovered,
        covered: uncovered === 0 && input.partial.length === 0,
        unattributed: unattributedSites.length,
        unattributedSites,
        partial: [...input.partial],
        partialFiles: partialFileDetails(input.partial, input.files),
    };
}
function dependencyCallsNpm(input, pkg) {
    const external = input.unresolved.filter(u => u.reason === 'external');
    const hits = external.filter(u => u.package === pkg);
    const unattributedSites = external
        .filter(u => u.package === undefined && !NPM_RULED_OUT.has(u.evidence))
        .map(u => ({
        from: u.from,
        site: { file: u.site.file, line: u.site.line, col: u.site.col },
        methodName: u.methodName,
        ...(u.receiver !== undefined ? { receiver: u.receiver } : {}),
    }))
        .sort((a, b) => (a.site.file < b.site.file ? -1 : a.site.file > b.site.file ? 1 : a.site.line - b.site.line || a.site.col - b.site.col));
    const g = new ReachGraph(input);
    const tests = input.entries
        .filter(e => e.kind === 'test')
        .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)));
    const callers = new Set(hits.map(h => h.from));
    const reachedBy = new Map();
    for (const t of tests) {
        const visits = walkFrom(g, [{ id: t.id, weak: t.certainty === 'inferred' }]);
        for (const from of callers) {
            const cls = visits.has(`0${from}`) ? 'strong' : visits.has(`1${from}`) ? 'weak' : null;
            if (!cls)
                continue;
            const list = reachedBy.get(from) ?? [];
            list.push({ id: t.id, file: t.file, line: t.line, class: cls });
            reachedBy.set(from, list);
        }
    }
    const calls = hits
        .map(h => ({
        from: h.from,
        site: { file: h.site.file, line: h.site.line, col: h.site.col },
        methodName: h.methodName,
        receiver: pkg,
        tests: [...(reachedBy.get(h.from) ?? [])].sort((a, b) => (a.class === b.class ? 0 : a.class === 'strong' ? -1 : 1)),
    }))
        .sort((a, b) => (a.site.file < b.site.file ? -1 : a.site.file > b.site.file ? 1 : a.site.line - b.site.line || a.site.col - b.site.col));
    const uncovered = calls.filter(c => !c.tests.some(t => t.class === 'strong')).length;
    return {
        scheme: DEPENDENCY_CALLS_SCHEME,
        ids: 'ids@0.1',
        artifact: pkg,
        packages: [pkg],
        packageSource: 'given',
        calls,
        uncovered,
        covered: uncovered === 0 && input.partial.length === 0,
        unattributed: unattributedSites.length,
        unattributedSites,
        partial: [...input.partial],
        partialFiles: partialFileDetails(input.partial, input.files),
    };
}
//# sourceMappingURL=dependency-calls.js.map