/**
 * HTTP client response data reaching HTML and URL sinks (JS/TS, CWE-79).
 *
 * A browser app renders what its own API returns. That data was stored by
 * other users, so a field of it written as HTML (`dangerouslySetInnerHTML`,
 * `innerHTML`, `outerHTML`, `insertAdjacentHTML`) or used as a link or frame
 * URL (`<a href>`, `<iframe src>`, `<script src>`, where a `javascript:` URL
 * runs) is stored XSS. Response data is a source for these sinks only: the
 * same value in a query, a command or a file path is the server's concern,
 * and this module reports nothing for it.
 *
 * Response data is
 *   - `res.data` of an axios response: `axios.get(u).then(res => …)`,
 *     `const res = await axios.get(u)`, `const { data } = await axios(u)`,
 *     an instance from `axios.create()`;
 *   - the parsed body of a `fetch` response: `fetch(u).then(r => r.json())
 *     .then(data => …)`, `const data = await r.json()`, `(await fetch(u)).json()`;
 * and every local declared from it. A React state variable is response data
 * when its setter is called with response data
 * (`const [link, setLink] = useState('')` … `setLink(res.data.link)`).
 *
 * A value that passes through a call argument on the way
 * (`DOMPurify.sanitize(data.bio)`, `encodeURI(link)`, `format(link)`) is not
 * followed: the callee decides what comes out. The exception is an escape
 * helper written in the file and substituted into HTML text where what it
 * escapes does not cover (`alt=${esc(v)}`: an unquoted value ends at a
 * space; js-html-escape-helper.ts). Rendering the value as text (`{link}` as
 * a JSX child) is not a sink. `href` is a sink on `<a>` and on the UI-library
 * components that render one (jsx-link-components.ts).
 *
 * The flows are built here from the syntax tree; each starts at the line that
 * reads the response data and ends at an XSS sink the taint matcher already
 * holds on that line, so the sink filters (literal values, sanitizers) and the
 * JSX URL check gate (`isSafeUrl(u)`, `.protocol`) apply to them as to any
 * other flow. The response data is not added to the file's taint sources: it
 * is a source for these sinks only, and the source list feeds every other
 * flow generator (cross-file paths included).
 */
import { jsxElementRendersAnchor } from '../core/extractors/jsx-link-components.js';
import { jsHelperCallCleansHtml, jsTextBeforeCall } from './js-html-escape-helper.js';
const AXIOS_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'request']);
const FETCH_CALLEES = new Set(['fetch', 'window.fetch', 'globalThis.fetch', 'self.fetch']);
const HTML_SINK_METHODS = new Set(['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'dangerouslySetInnerHTML', 'href', 'src']);
const FUNCTION_TYPES = new Set(['arrow_function', 'function_expression', 'function', 'function_declaration', 'method_definition', 'generator_function', 'generator_function_declaration']);
const MAX_ROUNDS = 4;
/** JSX URL attributes that run a `javascript:` URL, by the elements they do it on. */
const JSX_URL_SINK_ELEMENTS = {
    href: new Set(['a']),
    src: new Set(['iframe', 'script']),
};
function unwrap(n) {
    let cur = n;
    while (cur && (cur.type === 'parenthesized_expression' || cur.type === 'non_null_expression' ||
        cur.type === 'as_expression' || cur.type === 'satisfies_expression' || cur.type === 'type_assertion')) {
        cur = cur.namedChild(0);
    }
    return cur;
}
function isAncestor(a, b) {
    for (let n = b; n; n = n.parent) {
        if (n.id === a.id)
            return true;
    }
    return false;
}
function enclosingScope(n) {
    for (let p = n.parent; p; p = p.parent) {
        if (FUNCTION_TYPES.has(p.type))
            return p;
        if (!p.parent)
            return p;
    }
    return n;
}
/** The first parameter node of a function (identifier or pattern), or null. */
function firstParam(fn) {
    const single = fn.childForFieldName('parameter');
    if (single)
        return single;
    const params = fn.childForFieldName('parameters');
    const p = params?.namedChild(0) ?? null;
    if (!p)
        return null;
    if (p.type === 'required_parameter' || p.type === 'optional_parameter')
        return p.childForFieldName('pattern');
    if (p.type === 'assignment_pattern')
        return p.childForFieldName('left');
    return p;
}
/** Returned expressions of a function: the arrow body, or its `return` arguments. */
function returnedValues(fn) {
    const body = fn.childForFieldName('body');
    if (!body)
        return [];
    if (body.type !== 'statement_block')
        return [body];
    const out = [];
    const stack = [body];
    while (stack.length > 0) {
        const n = stack.pop();
        if (n.id !== body.id && FUNCTION_TYPES.has(n.type))
            continue;
        if (n.type === 'return_statement') {
            const v = n.namedChild(0);
            if (v)
                out.push(v);
            continue;
        }
        for (let i = 0; i < n.namedChildCount; i++) {
            const c = n.namedChild(i);
            if (c)
                stack.push(c);
        }
    }
    return out;
}
/**
 * Flows from HTTP client response data to the HTML and URL sinks in `sinks`
 * (see the module comment). `root` is the file's JS/TS syntax tree.
 */
export function findJsResponseDataFlows(root, code, sinks) {
    const sinkLines = new Set(sinks.filter((s) => s.type === 'xss' && HTML_SINK_METHODS.has(s.method ?? '')).map((s) => s.line));
    if (sinkLines.size === 0)
        return [];
    return responseDataFlows(root, code)
        .filter((f) => sinkLines.has(f.sink_line))
        .map((f) => ({ ...f, path: f.path.map((p) => ({ ...p })) }));
}
/**
 * The lines of HTML and URL writes (`href={…}`, `__html`, `innerHTML = …`,
 * `insertAdjacentHTML`) whose value carries HTTP client response data, read
 * from the tree alone. Response data is not a taint source, so the sink
 * filter's line test, which keeps an XSS sink only where a tainted variable
 * of the file appears once the file has one, would drop these sinks before
 * `findJsResponseDataFlows` decides them; it keeps the sinks on these lines.
 */
export function jsResponseDataSinkLines(root, code) {
    return new Set(responseDataFlows(root, code).map((f) => f.sink_line));
}
let flowsCode = null;
let flowsCache = [];
/** Flows from response data to every HTML and URL write of the file; read once per file text. */
function responseDataFlows(root, code) {
    if (code !== flowsCode) {
        flowsCache = computeResponseDataFlows(root, code);
        flowsCode = code;
    }
    return flowsCache;
}
function computeResponseDataFlows(root, code) {
    const empty = [];
    if (!/\baxios\b|\bfetch\s*\(/.test(code))
        return empty;
    const bindings = new Map();
    const axiosClients = new Set(['axios']);
    // Several components of one file may each declare `const [value, setValue] = useState(…)`.
    const setters = new Map();
    const lines = code.split('\n');
    const declarators = [];
    const calls = [];
    const sinkExprs = [];
    const stack = [root];
    while (stack.length > 0) {
        const n = stack.pop();
        if (n.type === 'variable_declarator')
            declarators.push(n);
        else if (n.type === 'call_expression')
            calls.push(n);
        collectSinkExpr(n, sinkExprs);
        for (let i = n.namedChildCount - 1; i >= 0; i--) {
            const c = n.namedChild(i);
            if (c)
                stack.push(c);
        }
    }
    const lookup = (id) => (bindings.get(id.text) ?? []).find((b) => isAncestor(b.scope, id));
    const bind = (name, b) => {
        const list = bindings.get(name) ?? [];
        if (list.some((x) => x.scope.id === b.scope.id))
            return false;
        list.push(b);
        bindings.set(name, list);
        return true;
    };
    // `const api = axios.create(…)` and `const [s, setS] = useState(…)`.
    for (const d of declarators) {
        const name = d.childForFieldName('name');
        const value = unwrap(d.childForFieldName('value'));
        if (!name || value?.type !== 'call_expression')
            continue;
        const callee = value.childForFieldName('function')?.text.replace(/\s+/g, '') ?? '';
        if (name.type === 'identifier' && /^axios\.create$/.test(callee))
            axiosClients.add(name.text);
        if (name.type === 'array_pattern' && /^(?:React\.)?useState$/.test(callee)) {
            const state = name.namedChild(0);
            const setter = name.namedChild(1);
            if (state?.type === 'identifier' && setter?.type === 'identifier') {
                const list = setters.get(setter.text) ?? [];
                list.push({ state: state.text, scope: enclosingScope(d) });
                setters.set(setter.text, list);
            }
        }
    }
    /** What a promise-valued expression resolves to. */
    const promiseKind = (expr, depth = 0) => {
        const e = unwrap(expr);
        if (!e || depth > 8)
            return null;
        if (e.type === 'await_expression')
            return promiseKind(e.namedChild(0), depth + 1);
        if (e.type !== 'call_expression')
            return null;
        const fn = e.childForFieldName('function');
        if (!fn)
            return null;
        // The JS grammar reads `await (x).json()` as a call of `await`.
        if (fn.type === 'identifier' && fn.text === 'await') {
            return promiseKind(e.childForFieldName('arguments')?.namedChild(0) ?? null, depth + 1);
        }
        const callee = fn.text.replace(/\s+/g, '');
        if (FETCH_CALLEES.has(callee))
            return 'fetchResponse';
        if (axiosClients.has(callee))
            return 'axiosResponse';
        if (fn.type === 'member_expression') {
            const obj = unwrap(fn.childForFieldName('object'));
            const prop = fn.childForFieldName('property')?.text ?? '';
            if (obj?.type === 'identifier' && axiosClients.has(obj.text) && AXIOS_METHODS.has(prop))
                return 'axiosResponse';
            if ((prop === 'json' || prop === 'text') && obj) {
                const o = obj.type === 'identifier' ? lookup(obj)?.kind : promiseKind(obj, depth + 1);
                if (o === 'fetchResponse')
                    return 'data';
            }
            if (prop === 'then' && obj) {
                const k = promiseKind(obj, depth + 1);
                const cb = e.childForFieldName('arguments')?.namedChild(0);
                if (!k || !cb || !FUNCTION_TYPES.has(cb.type))
                    return null;
                const param = firstParam(cb);
                const rets = returnedValues(cb);
                if (rets.length === 0 || !param)
                    return null;
                const fromParam = (r) => {
                    const v = unwrap(r);
                    if (!v)
                        return null;
                    if (k === 'axiosResponse' && v.type === 'member_expression' &&
                        unwrap(v.childForFieldName('object'))?.text === param.text && v.childForFieldName('property')?.text === 'data')
                        return 'data';
                    if (k === 'fetchResponse' && v.type === 'call_expression') {
                        const f = v.childForFieldName('function');
                        if (f?.type === 'member_expression' && unwrap(f.childForFieldName('object'))?.text === param.text &&
                            ['json', 'text'].includes(f.childForFieldName('property')?.text ?? ''))
                            return 'data';
                    }
                    if (k === 'data' && v.type === 'identifier' && v.text === param.text)
                        return 'data';
                    return null;
                };
                return rets.every((r) => fromParam(r) === 'data') ? 'data' : null;
            }
        }
        return null;
    };
    /** A call of a same-file escape helper, substituted into HTML text it does not cover. */
    const helperLeavesHtml = (call, name) => {
        const line = call.startPosition.row + 1;
        const column = call.startPosition.column;
        return jsTextBeforeCall(lines, line, column).includes('<') && !jsHelperCallCleansHtml(code, lines, name, line, column);
    };
    /**
     * The identifier in `expr` that carries response data, without passing
     * through a call argument (other than `helperLeavesHtml`) or a nested
     * function; null when none does.
     */
    const carrier = (expr) => {
        const todo = [expr];
        while (todo.length > 0) {
            const n = todo.pop();
            if (n.id !== expr.id && FUNCTION_TYPES.has(n.type))
                continue;
            if (n.type === 'call_expression' || n.type === 'new_expression') {
                // The callee chain (`link.trim()`) is followed; the arguments are not,
                // unless a same-file escape helper does not cover the HTML it is written into.
                const f = n.childForFieldName('function') ?? n.childForFieldName('constructor');
                if (f && n.type === 'call_expression')
                    todo.push(f);
                if (f?.type === 'identifier' && n.type === 'call_expression' && helperLeavesHtml(n, f.text)) {
                    for (const a of n.childForFieldName('arguments')?.namedChildren ?? [])
                        if (a)
                            todo.push(a);
                }
                continue;
            }
            if (n.type === 'identifier' || n.type === 'shorthand_property_identifier') {
                const b = lookup(n);
                if (!b)
                    continue;
                if (b.kind === 'data')
                    return { id: n, b, read: n };
                if (b.kind === 'axiosResponse') {
                    const p = n.parent;
                    if (p?.type === 'member_expression' && p.childForFieldName('object')?.id === n.id &&
                        p.childForFieldName('property')?.text === 'data')
                        return { id: n, b, read: p };
                }
                continue;
            }
            if (n.type === 'member_expression' || n.type === 'subscript_expression') {
                const obj = n.childForFieldName('object');
                if (obj)
                    todo.push(obj);
                continue;
            }
            if (n.type === 'ternary_expression') {
                // The condition picks a branch; it is not part of the value.
                for (const f of ['consequence', 'alternative']) {
                    const b = n.childForFieldName(f);
                    if (b)
                        todo.push(b);
                }
                continue;
            }
            if (n.type === 'pair') {
                const v = n.childForFieldName('value');
                if (v)
                    todo.push(v);
                continue;
            }
            for (let i = 0; i < n.namedChildCount; i++) {
                const c = n.namedChild(i);
                if (c)
                    todo.push(c);
            }
        }
        return null;
    };
    const dataFrom = (c) => c.b.kind === 'data'
        ? { origin: c.b.origin, originText: c.b.originText }
        : { origin: c.read.startPosition.row + 1, originText: c.read.text };
    const bindPattern = (pattern, kind, scope, wholeIsResponse) => {
        let added = false;
        const line = pattern.startPosition.row + 1;
        if (pattern.type === 'identifier') {
            return bind(pattern.text, { kind, scope, origin: line, originText: pattern.text });
        }
        if (pattern.type !== 'object_pattern' && pattern.type !== 'array_pattern')
            return false;
        for (let i = 0; i < pattern.namedChildCount; i++) {
            const p = pattern.namedChild(i);
            if (!p)
                continue;
            let key = '';
            let target = null;
            if (p.type === 'shorthand_property_identifier_pattern' || p.type === 'identifier') {
                key = p.text;
                target = p;
            }
            else if (p.type === 'pair_pattern') {
                key = p.childForFieldName('key')?.text ?? '';
                target = p.childForFieldName('value');
            }
            if (!target || target.type !== 'identifier' && target.type !== 'shorthand_property_identifier_pattern')
                continue;
            // An axios response's body is its `data` key; any key of parsed data is data.
            if (wholeIsResponse && key !== 'data')
                continue;
            added = bind(target.text, { kind: 'data', scope, origin: target.startPosition.row + 1, originText: target.text }) || added;
        }
        return added;
    };
    for (let round = 0; round < MAX_ROUNDS; round++) {
        let changed = false;
        // `.then(cb)` callback parameters.
        for (const call of calls) {
            const fn = call.childForFieldName('function');
            if (fn?.type !== 'member_expression' || fn.childForFieldName('property')?.text !== 'then')
                continue;
            const k = promiseKind(fn.childForFieldName('object'));
            const cb = call.childForFieldName('arguments')?.namedChild(0);
            if (!k || !cb || !FUNCTION_TYPES.has(cb.type))
                continue;
            const param = firstParam(cb);
            if (!param)
                continue;
            changed = (param.type === 'identifier'
                ? bind(param.text, { kind: k, scope: cb, origin: param.startPosition.row + 1, originText: param.text })
                : k !== 'fetchResponse' && bindPattern(param, 'data', cb, k === 'axiosResponse')) || changed;
        }
        // `const x = await axios.get(u)`, `const d = await r.json()`, `const v = d.field`.
        for (const d of declarators) {
            const name = d.childForFieldName('name');
            const value = d.childForFieldName('value');
            if (!name || !value)
                continue;
            const scope = enclosingScope(d);
            const v = unwrap(value);
            const k = v && (v.type === 'await_expression' || /^await\b/.test(v.text)) ? promiseKind(v) : null;
            if (k) {
                changed = (name.type === 'identifier'
                    ? bind(name.text, { kind: k, scope, origin: name.startPosition.row + 1, originText: v.text })
                    : k !== 'fetchResponse' && bindPattern(name, 'data', scope, k === 'axiosResponse')) || changed;
                continue;
            }
            // `(await axios.get(u)).data`
            if (v?.type === 'member_expression' && v.childForFieldName('property')?.text === 'data' &&
                promiseKind(v.childForFieldName('object')) === 'axiosResponse' && name.type === 'identifier') {
                changed = bind(name.text, { kind: 'data', scope, origin: v.startPosition.row + 1, originText: v.text }) || changed;
                continue;
            }
            const c = carrier(value);
            if (!c)
                continue;
            const from = dataFrom(c);
            if (name.type === 'identifier')
                changed = bind(name.text, { kind: 'data', scope, ...from }) || changed;
            else if (bindPattern(name, 'data', scope, false))
                changed = true;
        }
        // React state: `setLink(res.data.link)` makes `link` response data.
        for (const call of calls) {
            const fn = call.childForFieldName('function');
            if (fn?.type !== 'identifier')
                continue;
            const s = (setters.get(fn.text) ?? []).find((x) => isAncestor(x.scope, call));
            const arg = call.childForFieldName('arguments')?.namedChild(0);
            if (!s || !arg)
                continue;
            const c = carrier(arg);
            if (!c)
                continue;
            changed = bind(s.state, {
                kind: 'data',
                scope: s.scope,
                ...dataFrom(c),
                storedAt: { line: call.startPosition.row + 1, name: s.state },
            }) || changed;
        }
        if (!changed)
            break;
    }
    if (bindings.size === 0)
        return empty;
    const flows = [];
    const seen = new Set();
    for (const expr of sinkExprs) {
        const c = carrier(expr);
        if (!c)
            continue;
        const { origin, originText } = dataFrom(c);
        const sinkLine = expr.startPosition.row + 1;
        const key = `${origin}:${sinkLine}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        const path = [{ variable: originText, line: origin, type: 'source' }];
        if (c.b.storedAt)
            path.push({ variable: c.b.storedAt.name, line: c.b.storedAt.line, type: 'assignment' });
        path.push({ variable: c.id.text, line: sinkLine, type: 'sink' });
        flows.push({
            source_line: origin,
            sink_line: sinkLine,
            source_type: 'http_response',
            sink_type: 'xss',
            path,
            confidence: 0.8,
            sanitized: false,
        });
    }
    return flows;
}
/** The value expression `n` writes to an HTML or URL sink, if `n` is such a write. */
function collectSinkExpr(n, out) {
    if (n.type === 'jsx_attribute') {
        const name = n.namedChild(0)?.text ?? '';
        const element = n.parent?.childForFieldName('name')?.text ?? '';
        const anchor = name === 'href' && !!n.parent && jsxElementRendersAnchor(n.parent);
        if (!anchor && !JSX_URL_SINK_ELEMENTS[name]?.has(element))
            return;
        for (let i = 0; i < n.namedChildCount; i++) {
            const c = n.namedChild(i);
            if (c?.type === 'jsx_expression' && c.namedChild(0))
                out.push(c.namedChild(0));
        }
        return;
    }
    if (n.type === 'pair' && n.childForFieldName('key')?.text.replace(/^["']|["']$/g, '') === '__html') {
        const v = n.childForFieldName('value');
        if (v)
            out.push(v);
        return;
    }
    if (n.type === 'assignment_expression' || n.type === 'augmented_assignment_expression') {
        const left = n.childForFieldName('left');
        const prop = left?.type === 'member_expression' ? left.childForFieldName('property')?.text : undefined;
        const right = n.childForFieldName('right');
        if ((prop === 'innerHTML' || prop === 'outerHTML') && right)
            out.push(right);
        return;
    }
    if (n.type === 'call_expression') {
        const f = n.childForFieldName('function');
        if (f?.type === 'member_expression' && f.childForFieldName('property')?.text === 'insertAdjacentHTML') {
            const html = n.childForFieldName('arguments')?.namedChild(1);
            if (html)
                out.push(html);
        }
    }
}
//# sourceMappingURL=js-response-data-flows.js.map