/**
 * JSX URL attributes are XSS sinks for browser and URL input only.
 *
 * `<a href={x}>`, `<iframe src={x}>` and `<script src={x}>` run a
 * `javascript:` URL, so a URL the attacker writes is CWE-79. The value is far
 * more often the app's own data (a prop, state built from constants, an API
 * field), and React before 19 does not block `javascript:` URLs, so flagging
 * every tainted value would bury the real cases. A flow into one of these
 * sinks is kept only when:
 *
 *   - its source line carries browser or URL input (the query string, hash,
 *     route parameters, a `postMessage` payload, DOM input or browser
 *     storage) or HTTP response data,
 *   - that input is a value the attacker writes whole: the page's own URL or
 *     path (`location.href`, `document.URL`, `location.pathname`,
 *     `usePathname()`) and the referrer, read whole, are `http(s)` URLs or
 *     paths and never a `javascript:` URL (a part cut out of them still
 *     counts; jsx-url-attribute-flow.ts),
 *   - the enclosing function does not check the URL: no call named like a URL
 *     check (`isSafeUrl(u)`, `sanitizeUrl(u)`, `validateUrl(u)`), no
 *     `.protocol` test, no `^https?:` pattern and no `startsWith('http…')`
 *     applied to the value or to a name bound from it (`location.protocol`,
 *     or a check of another variable, is not a check of this one), and
 *   - the value does not start with fixed text that fixes its scheme: a
 *     string literal joined with `+` (`'mailto:' + user.email`,
 *     `'https://example.com/u/' + id`) or a template literal's leading text
 *     (`` `tel:${phone}` ``). This holds for the HTTP response data flows of
 *     js-response-data-flows.ts too, which end here.
 *
 * React 19 replaces a `javascript:` URL in `href` with one that throws
 * (react-dom `sanitizeURL`). When the project declares `react-dom` (or
 * `react`) 19 or later, a flow into a JSX `href` is kept at half its
 * confidence and tagged `react-19:javascript-url-blocked`, which reports it
 * at `low`. `src`, DOM `.href` writes and `dangerouslySetInnerHTML` are not
 * affected.
 *
 * A check for the `javascript:` scheme by its text (`t.indexOf('javascript:')
 * === 0`, `startsWith`, `includes`, `/javascript:/i.test(t)`, with or without
 * `toLowerCase()`) is a blocklist, not a URL check: browsers drop leading
 * spaces and control characters and ignore tabs and newlines inside the
 * scheme, so `" javascript:alert(1)"` and `"java\tscript:alert(1)"` pass it
 * and still run. Such a check written inline was never a check here; a
 * same-file helper named like one (`isSafeUrl`) whose body is only such a
 * blocklist is not one either. An allowlist on the parsed scheme
 * (`new URL(t).protocol`), a `^https?://` pattern and a URL sanitiser
 * (`@braintree/sanitize-url`'s `sanitizeUrl`) are.
 *
 * `encodeURI` / `encodeURIComponent` are XSS sanitizers in the registry and
 * already end the flow.
 */
import { JSX_URL_ATTRIBUTE_RECEIVER } from '../core/extractors/calls.js';
import { helperBody } from './js-html-escape-helper.js';
import { checkOperand, fixesUrlScheme, isWholePageUrl, mentions, urlFlowFacts } from './jsx-url-attribute-flow.js';
import { resolveNpmMajor } from './dependency-versions.js';
/** Tag on a flow into a JSX `href` in a project on React 19 or later. */
export const REACT_BLOCKS_JAVASCRIPT_URL_TAG = 'react-19:javascript-url-blocked';
/** The words a reader sees next to a tagged finding. */
export const REACT_BLOCKS_JAVASCRIPT_URL_NOTE = 'React 19 and later block `javascript:` URLs in `href`';
const REACT_BLOCKED_CONFIDENCE_FACTOR = 0.5;
const BROWSER_OR_URL_SOURCES = new Set([
    'http_param',
    'http_query',
    'http_path',
    'http_header',
    'http_cookie',
    'url_param',
    'navigation_param',
    'message_input',
    'dom_input',
    'storage_input',
    'user_input',
    // Data the app's own API returns (`res.data.link`): stored by other users.
    'http_response',
]);
/** A URL check in the function that renders the attribute. */
const URL_CHECK_ALL = /\b(?:is|sanitize|safe|valid|validate|allow|allowed|check|assert|ensure|clean)[A-Za-z]*U(?:rl|RL|ri|RI)[A-Za-z]*\s*\(|\.protocol\b|\^https\?:|\bstartsWith\(\s*['"`]https?:/g;
const URL_CHECK = new RegExp(URL_CHECK_ALL.source);
/**
 * A text check for the `javascript:` scheme: `indexOf` / `lastIndexOf` /
 * `startsWith` / `includes` / `search` / `match` of a `javascript:` string, or
 * a regex naming `javascript:` tested against the value.
 */
const JS_SCHEME_TEXT_CHECK = /\b(?:indexOf|lastIndexOf|startsWith|includes|search|match)\s*\(\s*(['"`])\s*javascript:\s*\1|\/[^/\n]*javascript:[^/\n]*\/[a-z]*\.test\s*\(/i;
/**
 * Whether `text` checks for the `javascript:` scheme only by its text (a
 * blocklist that leading spaces or a tab in the scheme get past), with no URL
 * check that holds (an allowlist, a parsed scheme, a URL sanitiser call).
 */
export function isJavascriptSchemeBlocklist(text) {
    return JS_SCHEME_TEXT_CHECK.test(text) && !URL_CHECK.test(text);
}
/**
 * Whether `text` (the rendering function) checks the URL held by one of
 * `facts.holders`. A call to a same-file helper named like a URL check whose
 * body is only a `javascript:` blocklist checks nothing.
 */
function checksHeldUrl(text, facts, code) {
    for (const m of text.matchAll(URL_CHECK_ALL)) {
        const call = /^([A-Za-z_$][\w$]*)\s*\($/.exec(m[0]);
        if (call) {
            const body = helperBody(code, call[1]);
            if (body !== null && isJavascriptSchemeBlocklist(body))
                continue;
        }
        const at = m.index ?? 0;
        const operand = checkOperand(text, at, at + m[0].length);
        if ([...facts.holders].some((h) => mentions(operand, h)))
            return true;
    }
    return false;
}
function enclosing(methods, line) {
    let best;
    for (const m of methods) {
        if (m.start_line <= line && line <= m.end_line && (!best || m.start_line >= best.start_line))
            best = m;
    }
    return best;
}
/**
 * Whether the project's manifest puts React DOM at 19 or later: `react-dom`
 * when it is declared (it renders the attribute), else `react`. Unknown
 * (no manifest, a range such as `>=18`) is false.
 */
export function reactBlocksJavascriptUrls(dependencyContext) {
    const js = dependencyContext?.js;
    const major = (resolveNpmMajor(js, 'react-dom') ?? resolveNpmMajor(js, 'react'))?.major;
    return major !== undefined && major >= 19;
}
/**
 * Drop flows into JSX URL attribute sinks that do not come from browser or URL
 * input the attacker writes whole, or that the rendering function checks.
 * Flows to a line that also holds another XSS sink are left alone.
 */
export function gateJsxUrlAttributeFlows(taint, types, code, options = {}) {
    if (!taint.flows || taint.flows.length === 0)
        return;
    const xssSinks = taint.sinks.filter((s) => s.type === 'xss');
    const otherXssLines = new Set(xssSinks.filter((s) => s.class !== JSX_URL_ATTRIBUTE_RECEIVER).map((s) => s.line));
    /** Sink line → the attributes written there (`href`, `src`). */
    const urlSinks = new Map();
    for (const s of xssSinks) {
        if (s.class !== JSX_URL_ATTRIBUTE_RECEIVER || otherXssLines.has(s.line))
            continue;
        const at = urlSinks.get(s.line) ?? new Set();
        at.add(s.method ?? '');
        urlSinks.set(s.line, at);
    }
    if (urlSinks.size === 0)
        return;
    const lines = code.split('\n');
    const methods = types.flatMap((t) => t.methods);
    /** Sink line → the attribute value expressions written there. */
    const exprsAt = new Map();
    for (const c of options.calls ?? []) {
        if (c.receiver_type !== JSX_URL_ATTRIBUTE_RECEIVER || !urlSinks.has(c.location.line))
            continue;
        const e = c.arguments[0]?.expression;
        if (e)
            exprsAt.set(c.location.line, [...(exprsAt.get(c.location.line) ?? []), e]);
    }
    const browserInputAt = (line) => taint.sources.some((s) => s.line === line && BROWSER_OR_URL_SOURCES.has(s.type));
    taint.flows = taint.flows.filter((f) => {
        if (f.sink_type !== 'xss' || !urlSinks.has(f.sink_line))
            return true;
        if (!BROWSER_OR_URL_SOURCES.has(f.source_type) && !browserInputAt(f.source_line))
            return false;
        const m = enclosing(methods, f.sink_line);
        const from = m ? m.start_line : f.sink_line;
        const to = m ? m.end_line : f.sink_line;
        const exprs = exprsAt.get(f.sink_line);
        // `'mailto:' + user.email`, `` `tel:${phone}` ``: the fixed scheme keeps out `javascript:`.
        if (exprs && exprs.every(fixesUrlScheme))
            return false;
        const expr = (exprs ?? [lines[f.sink_line - 1] ?? '']).join('\n');
        const seed = [
            ...taint.sources.filter((s) => s.line === f.source_line && s.variable).map((s) => s.variable),
            ...f.path.map((st) => st.variable.split(/[^\w$]/)[0] ?? ''),
        ].filter((n) => n !== '');
        const facts = urlFlowFacts(lines, from, to, f.sink_line, f.source_line, expr, seed);
        const steps = f.path.filter((st) => st.type !== 'source' && st.type !== 'sink').map((st) => st.line);
        if (isWholePageUrl(lines, f.source_line, facts, steps, expr))
            return false;
        if (checksHeldUrl(lines.slice(from - 1, to).join('\n'), facts, code))
            return false;
        if (options.reactBlocksJavascriptUrls && [...urlSinks.get(f.sink_line)].every((a) => a === 'href')) {
            f.confidence *= REACT_BLOCKED_CONFIDENCE_FACTOR;
            if (!f.tags?.includes(REACT_BLOCKS_JAVASCRIPT_URL_TAG))
                f.tags = [...(f.tags ?? []), REACT_BLOCKS_JAVASCRIPT_URL_TAG];
        }
        return true;
    });
}
//# sourceMappingURL=jsx-url-attribute-gate.js.map