/**
 * Django regex lookups with a pattern from the request (regex injection,
 * CWE-1333).
 *
 * A `__regex` / `__iregex` lookup hands its value to the database as a
 * regular expression, so a request value there lets the client choose the
 * pattern: a pattern that backtracks exponentially ties up the database.
 *
 *   Article.objects.filter(title__regex=request.GET['q'])
 *   Article.objects.exclude(body__iregex=pattern)        # pattern from the request
 *   Article.objects.filter(Q(**{f'{field}__{op}': value}))
 *
 * The last form is a regex lookup when the lookup name `op` comes from the
 * request, so the client can choose `regex`; `value` must come from the
 * request too.
 *
 * The calls read are `.filter(…)`, `.exclude(…)`, `.get(…)` and `Q(…)`, with
 * keyword arguments, `**{…}` dictionaries and `**name` for a dictionary bound
 * in the same function. A request value is a read of `request.<bag>` or
 * `self.request.<bag>` (a class-based view), where the bag is Django's
 * `GET` / `POST` / `COOKIES` / `headers` / `body`, Django REST framework's
 * `data` / `query_params`, or Flask's `args` / `form` / `values` / `json` /
 * `get_json()` / `cookies`. Values are followed through assignments, tuple
 * unpacking, subscripts, method calls on the value (`.strip()`, `.split()`),
 * `str(…)` and `x or '…'`; any other call (`re.escape(q)`, `clean(q)`, a
 * lookup-table read) ends them. A lookup name compared with `in` / `not in`
 * / `==` before the call is constrained to what it is compared with.
 *
 * Text-based, line-oriented reading of the module: no Node APIs.
 */
const UNKNOWN = { src: null, lookup: 'unknown' };
const REQUEST_BAGS = [
    'GET', 'POST', 'args', 'form', 'values', 'json', 'data', 'query_params', 'get_json', 'body', 'COOKIES', 'cookies', 'headers',
];
const SINK_CALLS = new Set(['filter', 'exclude', 'get', 'Q']);
const REGEX_WORDS = new Set(['regex', 'iregex']);
function isIdentStart(ch) {
    return ch !== undefined && (ch === '_' || (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z'));
}
function isIdentChar(ch) {
    return isIdentStart(ch) || (ch !== undefined && ch >= '0' && ch <= '9');
}
function isIdentifier(s) {
    if (!isIdentStart(s[0]))
        return false;
    for (const ch of s)
        if (!isIdentChar(ch))
            return false;
    return true;
}
/** Join physical lines into statements (open brackets continue a line); comments dropped. */
export function logicalLines(lines) {
    const out = [];
    let cur = null;
    let depth = 0;
    let triple = '';
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        let text = '';
        let quote = '';
        for (let k = 0; k < raw.length; k++) {
            const ch = raw[k];
            if (triple) {
                if (raw.startsWith(triple, k)) {
                    text += triple;
                    k += 2;
                    triple = '';
                }
                else
                    text += ch;
                continue;
            }
            if (quote) {
                text += ch;
                if (ch === '\\') {
                    text += raw[k + 1] ?? '';
                    k++;
                    continue;
                }
                if (ch === quote)
                    quote = '';
                continue;
            }
            if (ch === '#')
                break;
            if ((ch === '"' || ch === "'") && raw.startsWith(ch.repeat(3), k)) {
                triple = ch.repeat(3);
                text += triple;
                k += 2;
                continue;
            }
            if (ch === '"' || ch === "'")
                quote = ch;
            else if (ch === '(' || ch === '[' || ch === '{')
                depth++;
            else if (ch === ')' || ch === ']' || ch === '}')
                depth = Math.max(0, depth - 1);
            text += ch;
        }
        if (cur)
            cur.text += ' ' + text.trim();
        else if (text.trim() !== '') {
            let indent = 0;
            while (raw[indent] === ' ' || raw[indent] === '\t')
                indent++;
            cur = { line: i + 1, indent, text: text.trim() };
        }
        if (cur && depth === 0 && !triple && !cur.text.endsWith('\\')) {
            out.push(cur);
            cur = null;
        }
    }
    if (cur)
        out.push(cur);
    return out;
}
/** Split at top-level occurrences of `sep` (outside brackets and strings). */
function splitTop(text, sep) {
    const out = [];
    let depth = 0;
    let quote = '';
    let start = 0;
    for (let k = 0; k < text.length; k++) {
        const ch = text[k];
        if (quote) {
            if (ch === '\\') {
                k++;
                continue;
            }
            if (ch === quote)
                quote = '';
            continue;
        }
        if (ch === '"' || ch === "'")
            quote = ch;
        else if (ch === '(' || ch === '[' || ch === '{')
            depth++;
        else if (ch === ')' || ch === ']' || ch === '}')
            depth--;
        else if (depth === 0 && text.startsWith(sep, k)) {
            out.push(text.slice(start, k).trim());
            start = k + sep.length;
            k += sep.length - 1;
        }
    }
    out.push(text.slice(start).trim());
    return out.filter((p) => p !== '');
}
/** Index of the bracket closing the one opened at `open`, or -1. */
function closeOf(text, open) {
    let depth = 0;
    let quote = '';
    for (let k = open; k < text.length; k++) {
        const ch = text[k];
        if (quote) {
            if (ch === '\\') {
                k++;
                continue;
            }
            if (ch === quote)
                quote = '';
            continue;
        }
        if (ch === '"' || ch === "'")
            quote = ch;
        else if (ch === '(' || ch === '[' || ch === '{')
            depth++;
        else if (ch === ')' || ch === ']' || ch === '}') {
            if (--depth === 0)
                return k;
        }
    }
    return -1;
}
/** A plain Python string literal's value (`'x'`, `"x"`, with `r`/`u`/`b` prefixes); null for anything else. */
function stringLiteral(text) {
    let t = text.trim();
    while (t.length > 0 && 'rRuUbB'.includes(t[0]) && (t[1] === "'" || t[1] === '"' || 'rRuUbB'.includes(t[1])))
        t = t.slice(1);
    const q = t[0];
    if ((q !== "'" && q !== '"') || t.length < 2 || t[t.length - 1] !== q)
        return null;
    const body = t.slice(1, -1);
    return body.includes(q) ? null : body;
}
/** An f-string's template text (`f'{a}__{b}'` → `{a}__{b}`); null when not an f-string. */
function fStringBody(text) {
    const t = text.trim();
    let k = 0;
    let f = false;
    while (k < 2 && 'fFrR'.includes(t[k] ?? '#')) {
        if (t[k] === 'f' || t[k] === 'F')
            f = true;
        k++;
    }
    const q = t[k];
    if (!f || (q !== "'" && q !== '"') || t[t.length - 1] !== q)
        return null;
    return t.slice(k + 1, -1);
}
function mentions(text, name) {
    let at = text.indexOf(name);
    while (at >= 0) {
        if (!isIdentChar(text[at - 1]) && text[at - 1] !== '.' && !isIdentChar(text[at + name.length]))
            return true;
        at = text.indexOf(name, at + 1);
    }
    return false;
}
/**
 * `self.request.GET[...]` → `request.GET[...]`: a class-based view's request
 * is the same object as a function view's `request` parameter.
 */
function normaliseRequest(expr) {
    return expr.replace(/(?<![\w.])self\s*\.\s*request\s*\./g, 'request.');
}
/** Does the expression read request input (`request.GET`, `self.request.query_params`, `request.get_json()`, …)? */
function readsRequest(expr) {
    let at = expr.indexOf('request.');
    while (at >= 0) {
        if (!isIdentChar(expr[at - 1]) && expr[at - 1] !== '.') {
            const rest = expr.slice(at + 'request.'.length);
            if (REQUEST_BAGS.some((b) => rest.startsWith(b) && !isIdentChar(rest[b.length])))
                return true;
        }
        at = expr.indexOf('request.', at + 1);
    }
    return false;
}
/**
 * The name a value is carried by: `x`, `x.attr`, `x[i]`, `x.strip()`,
 * `x.split(' ')[1]`, `str(x)`, `x or 'default'`; null for anything else.
 */
function carrier(expr) {
    let e = expr.trim();
    for (let guard = 0; guard < 6; guard++) {
        const or = splitTop(e, ' or ');
        if (or.length === 2 && stringLiteral(or[1]) !== null) {
            e = or[0];
            continue;
        }
        if (e.startsWith('str(') && closeOf(e, 3) === e.length - 1) {
            e = e.slice(4, -1).trim();
            continue;
        }
        if (e.startsWith('(') && closeOf(e, 0) === e.length - 1) {
            e = e.slice(1, -1).trim();
            continue;
        }
        break;
    }
    let k = 0;
    while (isIdentChar(e[k]))
        k++;
    const root = e.slice(0, k);
    if (!isIdentifier(root))
        return null;
    while (k < e.length) {
        if (e[k] === '.') {
            const s = ++k;
            while (isIdentChar(e[k]))
                k++;
            if (k === s)
                return null;
        }
        else if (e[k] === '(' || e[k] === '[') {
            // A call only as a method of the value (`x.strip()`), not `f(x)`.
            if (e[k] === '(' && e[k - 1] !== undefined && !isIdentChar(e[k - 1]))
                return null;
            if (e[k] === '(' && !e.slice(0, k).includes('.'))
                return null;
            const c = closeOf(e, k);
            if (c < 0)
                return null;
            k = c + 1;
        }
        else
            return null;
    }
    return root;
}
function evalExpr(expr, line, scope) {
    const e = normaliseRequest(expr.trim());
    const lit = stringLiteral(e);
    if (lit !== null)
        return { src: null, lookup: REGEX_WORDS.has(lit) ? 'regex' : 'none' };
    if (readsRequest(e)) {
        // The request read must carry into the value: `request.GET['q']`, `request.GET.get('q', '')`, `.split()` of one.
        const c = carrier(e);
        if (c === 'request')
            return { src: line, lookup: 'any' };
        return UNKNOWN;
    }
    const c = carrier(e);
    if (c)
        return scope.env.get(c) ?? UNKNOWN;
    const f = fStringBody(e);
    if (f !== null) {
        for (const [name, st] of scope.env)
            if (st.src !== null && mentions(f, name))
                return { src: st.src, lookup: 'any' };
    }
    return UNKNOWN;
}
/** The targets of an assignment statement (`a = …`, `a, b = …`, `(a, b) = …`, `a: T = …`), with the right-hand side. */
function assignment(text) {
    let depth = 0;
    let quote = '';
    for (let k = 0; k < text.length; k++) {
        const ch = text[k];
        if (quote) {
            if (ch === '\\') {
                k++;
                continue;
            }
            if (ch === quote)
                quote = '';
            continue;
        }
        if (ch === '"' || ch === "'")
            quote = ch;
        else if (ch === '(' || ch === '[' || ch === '{')
            depth++;
        else if (ch === ')' || ch === ']' || ch === '}')
            depth--;
        else if (depth === 0 && ch === '=' && text[k + 1] !== '=' && !'=!<>+-*/%&|^:@'.includes(text[k - 1] ?? '')) {
            let lhs = text.slice(0, k).trim();
            if (lhs.startsWith('(') && lhs.endsWith(')'))
                lhs = lhs.slice(1, -1);
            const targets = splitTop(lhs, ',').map((x) => {
                const colon = x.indexOf(':');
                return (colon > 0 ? x.slice(0, colon) : x).trim();
            });
            if (!targets.every(isIdentifier))
                return null;
            return { targets, rhs: text.slice(k + 1).trim() };
        }
    }
    return null;
}
/** String literals a name is compared with before `line` (`op in ('a', 'b')`, `op == 'x'`); null when it is not compared. */
function comparedWith(body, name, line) {
    let out = null;
    for (const l of body) {
        if (l.line >= line)
            break;
        const t = l.text;
        for (const op of [' not in ', ' in ', ' == ', ' != ']) {
            let at = t.indexOf(name + op);
            while (at >= 0) {
                if (!isIdentChar(t[at - 1]) && t[at - 1] !== '.') {
                    out ??= [];
                    const rest = t.slice(at + name.length + op.length).trim();
                    const lit = stringLiteral(rest.split(/[\s:)]/)[0] ?? '');
                    if (lit !== null)
                        out.push(lit);
                    else if (rest[0] === '(' || rest[0] === '[' || rest[0] === '{') {
                        const c = closeOf(rest, 0);
                        for (const part of splitTop(rest.slice(1, c < 0 ? undefined : c), ',')) {
                            const v = stringLiteral(part);
                            if (v !== null)
                                out.push(v);
                        }
                    }
                }
                at = t.indexOf(name + op, at + 1);
            }
        }
    }
    return out;
}
/** The calls in a statement whose method name is one of `names`, with their argument text. */
function callsIn(text, names) {
    const out = [];
    for (let k = 0; k < text.length; k++) {
        if (!isIdentStart(text[k]) || isIdentChar(text[k - 1]))
            continue;
        let e = k;
        while (isIdentChar(text[e]))
            e++;
        const name = text.slice(k, e);
        if (text[e] === '(' && names.has(name) && (name === 'Q' || text[k - 1] === '.')) {
            const c = closeOf(text, e);
            if (c > e)
                out.push({ name, args: text.slice(e + 1, c) });
        }
        k = e - 1;
    }
    return out;
}
function functions(logical) {
    const out = [];
    for (let i = 0; i < logical.length; i++) {
        const l = logical[i];
        let t = l.text;
        if (t.startsWith('async '))
            t = t.slice(6).trim();
        if (!t.startsWith('def '))
            continue;
        const body = [];
        for (let j = i + 1; j < logical.length && logical[j].indent > l.indent; j++)
            body.push(logical[j]);
        out.push({ line: l.line, body });
    }
    return out;
}
/** Apply one statement's assignment to the scope. */
function bind(l, scope) {
    const a = assignment(l.text);
    if (!a)
        return;
    if (a.targets.length === 1) {
        scope.env.set(a.targets[0], evalExpr(a.rhs, l.line, scope));
        return;
    }
    // `a, b = request.GET['q'].split(',')`: every target carries the read.
    const whole = evalExpr(a.rhs, l.line, scope);
    for (const t of a.targets)
        scope.env.set(t, whole.src !== null ? { src: whole.src, lookup: 'any' } : UNKNOWN);
}
/** The key of a regex lookup in a dictionary entry, or null: `'title__regex'`, or `f'…__{op}'` with `op` able to be `regex`. */
function regexKey(key, l, fn, scope) {
    const lit = stringLiteral(key);
    if (lit !== null)
        return REGEX_WORDS.has(lit.slice(lit.lastIndexOf('__') + 2)) && lit.includes('__');
    const f = fStringBody(key);
    if (f === null || !f.endsWith('}'))
        return false;
    const open = f.lastIndexOf('{');
    if (open < 2 || f.slice(open - 2, open) !== '__')
        return false;
    const name = f.slice(open + 1, -1).trim();
    if (!isIdentifier(name))
        return false;
    const st = scope.env.get(name);
    if (!st || (st.lookup !== 'any' && st.lookup !== 'regex'))
        return false;
    if (st.lookup === 'any' && st.src === null)
        return false;
    const compared = comparedWith(fn.body, name, l.line);
    return compared === null || compared.some((v) => REGEX_WORDS.has(v));
}
/**
 * A file that can hold a regex lookup: it names one (`__regex`, `__iregex`),
 * builds a lookup key in an f-string (`f'{field}__{op}'`) or builds a `Q`.
 */
const MAY_HOLD_LOOKUP = /__i?regex\b|__\{|\bQ\s*\(/;
/** The last module read: the sink and flow steps of one file's analysis both ask for it. */
let lastRead = null;
/** Regex lookups in the module whose pattern comes from the request. */
export function findDjangoRegexLookups(code) {
    if (!MAY_HOLD_LOOKUP.test(code))
        return [];
    if (lastRead?.code === code)
        return lastRead.lookups.map((r) => ({ ...r }));
    const lookups = readLookups(code);
    lastRead = { code, lookups };
    return lookups.map((r) => ({ ...r }));
}
function readLookups(code) {
    const logical = logicalLines(code.split('\n'));
    const fns = functions(logical);
    const out = [];
    for (const fn of fns) {
        const scope = { env: new Map() };
        const dicts = new Map();
        for (const l of fn.body) {
            for (const call of callsIn(l.text, SINK_CALLS)) {
                for (const arg of splitTop(call.args, ',')) {
                    const pairs = [];
                    if (arg.startsWith('**')) {
                        const rest = arg.slice(2).trim();
                        const dict = rest[0] === '{' ? rest : dicts.get(rest);
                        if (dict && dict[0] === '{' && closeOf(dict, 0) === dict.length - 1) {
                            for (const pair of splitTop(dict.slice(1, -1), ',')) {
                                const kv = splitTop(pair, ':');
                                if (kv.length === 2)
                                    pairs.push({ key: kv[0], value: kv[1] });
                            }
                        }
                    }
                    else {
                        const eq = arg.indexOf('=');
                        const name = eq > 0 ? arg.slice(0, eq).trim() : '';
                        if (isIdentifier(name) && arg[eq + 1] !== '=')
                            pairs.push({ key: `'${name}'`, value: arg.slice(eq + 1) });
                    }
                    for (const { key, value } of pairs) {
                        if (!regexKey(key, l, fn, scope))
                            continue;
                        const v = evalExpr(value, l.line, scope);
                        if (v.src === null)
                            continue;
                        if (out.some((o) => o.sinkLine === l.line))
                            continue;
                        out.push({ sinkLine: l.line, sourceLine: v.src, lookup: stringLiteral(key) ?? key, method: call.name });
                    }
                }
            }
            const a = assignment(l.text);
            if (a && a.targets.length === 1 && a.rhs[0] === '{')
                dicts.set(a.targets[0], a.rhs);
            bind(l, scope);
        }
    }
    return out;
}
//# sourceMappingURL=python-django-regex.js.map