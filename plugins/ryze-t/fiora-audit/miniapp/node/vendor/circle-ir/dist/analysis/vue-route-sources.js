/**
 * Vue Router's current route (`useRoute()`, `this.$route`, `$route` in a
 * template) as a taint source (JS/TS).
 *
 * Most of a route location is the app's own route table: `name`, `meta`,
 * `matched` and `redirectedFrom` come from the route records the app
 * declares. The URL the user opened gives the rest (Vue Router,
 * `RouteLocationNormalizedLoaded`): `query` and `hash` (decoded), `params`
 * (decoded path segments), and `path` / `fullPath` (the path as requested,
 * percent-encoded, always starting with `/`).
 *
 *   - `query`, `hash` and `params` are sources for every sink.
 *   - `path` and `fullPath` are sources for HTML sinks only (`innerHTML`,
 *     `v-html`, `dangerouslySetInnerHTML`, `document.write`): a value that
 *     starts with `/` is never a `javascript:` URL, so a URL sink or a
 *     redirect gets nothing from it the site did not already serve.
 *
 * A `useRoute()` binding is followed (`const route = useRoute()`, then
 * `route.query.q`); so is a destructured one (`const { query } = useRoute()`).
 * A file that imports React Navigation (`@react-navigation/*`), whose
 * `useRoute()` returns the screen's params, is left to the plugin's
 * `useRoute` source. A file with no `useRoute` import counts: Nuxt and
 * `unplugin-auto-import` provide it without one.
 */
import { JSX_URL_ATTRIBUTE_RECEIVER } from '../core/extractors/calls.js';
const FIELD_TYPE = {
    query: 'http_param',
    hash: 'http_param',
    params: 'http_path',
    path: 'http_path',
    fullPath: 'http_path',
};
const REACT_NAVIGATION_IMPORT = /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*)['"]@react-navigation\//;
/** Names bound to the current route: `const route = useRoute()`. */
export function vueRouteBindings(code) {
    if (REACT_NAVIGATION_IMPORT.test(code) || !/\buseRoute\s*\(/.test(code))
        return [];
    const out = [];
    for (const m of code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*useRoute\s*\(\s*\)/g)) {
        if (!out.includes(m[1]))
            out.push(m[1]);
    }
    return out;
}
/** `const { query, params: p } = useRoute()` → the URL fields it binds and their local names. */
function destructuredRouteFields(line) {
    const m = /\b(?:const|let|var)\s*\{([^{}]*)\}\s*(?::[^=;]+)?=\s*useRoute\s*\(\s*\)/.exec(line);
    if (!m)
        return [];
    const out = [];
    for (const part of m[1].split(',')) {
        const bind = /^([A-Za-z_$][\w$]*)(?:\s*:\s*([A-Za-z_$][\w$]*))?(?:\s*=[^,]*)?$/.exec(part.trim());
        if (!bind || !Object.prototype.hasOwnProperty.call(FIELD_TYPE, bind[1]))
            continue;
        out.push({ field: bind[1], local: bind[2] ?? bind[1] });
    }
    return out;
}
/**
 * Patterns for the assignment-source scan: a right-hand side that reads a
 * URL field of a `useRoute()` binding (`const q = route.query.q`), or a
 * member of a field bound by destructuring (`const q = query.q`).
 */
export function vueRouteFieldPatterns(code) {
    const out = [];
    for (const b of vueRouteBindings(code)) {
        const name = b.replace(/\$/g, '\\$');
        out.push({ pattern: new RegExp(String.raw `(?<![\w$.])${name}\s*\??\.\s*(?:query|hash)(?![\w$])`), type: 'http_param' }, { pattern: new RegExp(String.raw `(?<![\w$.])${name}\s*\??\.\s*params(?![\w$])`), type: 'http_path' }, { pattern: new RegExp(String.raw `(?<![\w$.])${name}\s*\??\.\s*(?:path|fullPath)(?![\w$])`), type: 'http_path' });
    }
    if (REACT_NAVIGATION_IMPORT.test(code))
        return out;
    for (const line of code.split('\n')) {
        for (const { field, local } of destructuredRouteFields(line)) {
            out.push({ pattern: new RegExp(String.raw `(?<![\w$.])${local.replace(/\$/g, '\\$')}\s*(?:\??\.|\[)`), type: FIELD_TYPE[field] });
        }
    }
    return out;
}
/**
 * Sources where a route's URL field is read: `route.query.q` on a line
 * (whatever it is assigned to or written into) after
 * `const route = useRoute()`, one source per field read there; and the
 * names a destructured route binds (`const { query, params: p } =
 * useRoute()` binds `query` and `p`; `name` or `meta` bind nothing tainted).
 * The binding itself (`const route = useRoute()`) is not a source: the route
 * object as a whole is the app's own route record.
 */
export function findVueRouteSources(code) {
    const bindings = vueRouteBindings(code);
    if (bindings.length === 0 && (REACT_NAVIGATION_IMPORT.test(code) || !/\buseRoute\s*\(/.test(code)))
        return [];
    const out = [];
    const lines = code.split('\n');
    const names = bindings.map((b) => b.replace(/\$/g, '\\$')).join('|');
    const read = names ? new RegExp(String.raw `(?<![\w$.])(${names})\s*\??\.\s*(query|hash|params|path|fullPath)(?![\w$])`, 'g') : null;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (read) {
            const seen = new Set();
            for (const m of line.matchAll(read)) {
                const field = m[2];
                if (seen.has(field))
                    continue;
                seen.add(field);
                out.push({ type: FIELD_TYPE[field], location: `${m[1]}.${field}`, severity: 'high', line: i + 1, confidence: 1.0 });
            }
        }
        if (REACT_NAVIGATION_IMPORT.test(code))
            continue;
        for (const { field, local } of destructuredRouteFields(line)) {
            out.push({
                type: FIELD_TYPE[field],
                location: `${local} = useRoute().${field}`,
                severity: 'high',
                line: i + 1,
                confidence: 1.0,
                variable: local,
            });
        }
    }
    return out;
}
/** Reads of a route's URL fields other than its path. */
const ROUTE_URL_PART = /\$route\s*\??\.\s*(?:query|hash|params)(?![\w$])|\buseRoute\s*\(\s*\)\s*\??\.\s*(?:query|hash|params)(?![\w$])/;
const ROUTE_PATH = /\$route\s*\??\.\s*(?:path|fullPath)(?![\w$])|\buseRoute\s*\(\s*\)\s*\??\.\s*(?:path|fullPath)(?![\w$])/;
/** Lines whose only route read is `path` / `fullPath`. */
function routePathLines(code) {
    const out = new Set();
    if (!/\$route\b|\buseRoute\b/.test(code))
        return out;
    const lines = code.split('\n');
    const esc = (n) => n.replace(/\$/g, '\\$');
    const pathNames = [];
    const partNames = [];
    for (const b of vueRouteBindings(code)) {
        pathNames.push(String.raw `${esc(b)}\s*\??\.\s*(?:path|fullPath)(?![\w$])`);
        partNames.push(String.raw `${esc(b)}\s*\??\.\s*(?:query|hash|params)`);
    }
    const destructured = REACT_NAVIGATION_IMPORT.test(code) ? [] : lines.map(destructuredRouteFields);
    for (const fields of destructured) {
        for (const { field, local } of fields) {
            (field === 'path' || field === 'fullPath' ? pathNames : partNames).push(String.raw `${esc(local)}\s*(?:\??\.|\[)`);
        }
    }
    const pathRead = pathNames.length > 0 ? new RegExp(String.raw `(?<![\w$.])(?:${pathNames.join('|')})`) : null;
    const partRead = partNames.length > 0 ? new RegExp(String.raw `(?<![\w$.])(?:${partNames.join('|')})`) : null;
    for (let i = 0; i < lines.length; i++) {
        const t = lines[i];
        const fields = destructured[i] ?? [];
        if (fields.length > 0) {
            if (fields.every((f) => f.field === 'path' || f.field === 'fullPath'))
                out.add(i + 1);
            continue;
        }
        if (ROUTE_URL_PART.test(t) || partRead?.test(t))
            continue;
        if (ROUTE_PATH.test(t) || pathRead?.test(t))
            out.add(i + 1);
    }
    return out;
}
/** A sink line that writes HTML (not a URL, not a redirect). */
const HTML_WRITE = /\b(?:innerHTML|outerHTML|insertAdjacentHTML|dangerouslySetInnerHTML|__html|srcdoc)\b|\bdocument\s*\.\s*writeln?\s*\(|\.\s*html\s*\(/;
/**
 * Drop flows whose source reads only a route's `path` / `fullPath` and whose
 * sink does not write HTML (see the module comment).
 */
export function gateVueRoutePathFlows(taint, code) {
    if (!taint.flows || taint.flows.length === 0)
        return;
    const pathLines = routePathLines(code);
    if (pathLines.size === 0)
        return;
    const lines = code.split('\n');
    const urlAttributeLines = new Set(taint.sinks.filter((s) => s.class === JSX_URL_ATTRIBUTE_RECEIVER).map((s) => s.line));
    taint.flows = taint.flows.filter((f) => {
        if (!pathLines.has(f.source_line))
            return true;
        return f.sink_type === 'xss' && !urlAttributeLines.has(f.sink_line) && HTML_WRITE.test(lines[f.sink_line - 1] ?? '');
    });
}
//# sourceMappingURL=vue-route-sources.js.map