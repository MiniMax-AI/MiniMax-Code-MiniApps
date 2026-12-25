/**
 * Pass: redos-regex-literal (CWE-1333, category: security)
 *
 * Pattern pass for JavaScript / TypeScript and Python: a request value is
 * matched against a regex written in the code that can backtrack
 * exponentially. (A request value used as the pattern itself,
 * `new RegExp(req.query.p)` or `re.compile(user)`, is the `redos` taint sink
 * and is not this pass.)
 *
 * The regex (`hasExponentialBacktracking` in `../regex-backtracking.ts`):
 * some loop of it reads one text in two different ways — nested quantifiers
 * (`(a+)+`, `([a-z0-9._-]+)+@`, `(\w+\s?)*$`) or overlapping alternation under
 * a quantifier (`(a|a)*`, `(\d|\d\d)+`) — and something after that loop can
 * fail, otherwise the first try succeeds and nothing backtracks.
 *
 * The match, JavaScript: `RE.test(x)` / `RE.exec(x)`, or `x.match` /
 * `matchAll` / `search` / `replace` / `replaceAll` / `split(RE)`, where `RE`
 * is a regex literal, `new RegExp('…', 'flags')` / `RegExp('…')` with string
 * literals, or a name bound once in the file to one of them. Python:
 * `re.match` / `search` / `fullmatch` / `findall` / `finditer` / `split` /
 * `sub` / `subn` with a string-literal pattern (or a module-level name bound
 * to one), and the same methods of a module-level `re.compile(…)` pattern;
 * `re.I` / `re.S` / `re.M` / `re.X` flags are read, and `fullmatch` anchors
 * the end.
 *
 * The value is a request value: `req.{query,body,params,headers,cookies}…`
 * (also `request.…`, `req` a function parameter), a request read the taint
 * sources name on that line (h3 `getQuery(event).email`, Flask
 * `request.args['q']`, Django `request.GET.get('q')`), or a local whose
 * definition is one, up to three hops. `as T`, `!`, `String(…)` / `str(…)`,
 * `.trim()` / `.strip()`, case changes and `|| ''` / `or ''` are seen
 * through. The finding carries the line the value is read as its source and
 * the bindings in between as steps.
 *
 * Precision (abstain rather than guess):
 *   - Polynomial shapes (`\d+\d+`), a loop with a required separator
 *     (`(\d+,)*`), and a loop with nothing that can fail after it are not
 *     reported.
 *   - Patterns with backreferences, atomic groups, possessive quantifiers,
 *     JavaScript's `v` flag, groups nested more than `MAX_GROUP_DEPTH` deep, a
 *     source over `MAX_SOURCE_LENGTH` characters, or that do not parse are
 *     skipped; so are f-strings and patterns built at run time.
 *   - Values that are not visibly from the request (a constant, a database
 *     row, a function result, a parameter of a helper) are skipped.
 */
import { hasExponentialBacktracking, parseRegexTree } from '../regex-backtracking.js';
export { MAX_GROUP_DEPTH, MAX_SOURCE_LENGTH } from '../regex-backtracking.js';
/** Parse a JavaScript regex source; null when the analysis does not model it or it does not parse. */
export function parseRegex(source) {
    return parseRegexTree(source);
}
/** True when a JavaScript regex can backtrack exponentially on an input that almost matches. */
export function isExponentialRegex(source, flags = '') {
    return hasExponentialBacktracking(source, { flags });
}
function isDigit(ch) {
    return ch !== undefined && ch >= '0' && ch <= '9';
}
/** `/src/flags` → its parts; null when the text is not exactly one regex literal. */
export function splitRegexLiteral(text) {
    const t = text.trim();
    if (t.length < 3 || t[0] !== '/' || t[1] === '/' || t[1] === '*')
        return null;
    const end = t.lastIndexOf('/');
    if (end <= 0)
        return null;
    const flags = t.slice(end + 1);
    for (const ch of flags)
        if (ch < 'a' || ch > 'z')
            return null;
    // The body must not end the literal early: an unescaped `/` outside a class.
    const source = t.slice(1, end);
    let inClass = false;
    for (let k = 0; k < source.length; k++) {
        const ch = source[k];
        if (ch === '\\') {
            k++;
            continue;
        }
        if (ch === '[')
            inClass = true;
        else if (ch === ']')
            inClass = false;
        else if (ch === '/' && !inClass)
            return null;
        else if (ch === '\n')
            return null;
    }
    return { source, flags };
}
/**
 * The value of a JavaScript string literal (`'…'`, `"…"`, or a template
 * without substitutions) that is all of `text`; null otherwise.
 */
export function jsStringValue(text) {
    const t = text.trim();
    const q = t[0];
    if (t.length < 2 || (q !== "'" && q !== '"' && q !== '`') || t[t.length - 1] !== q)
        return null;
    let out = '';
    for (let k = 1; k < t.length - 1; k++) {
        const ch = t[k];
        if (ch === q)
            return null;
        if (q === '`' && ch === '$' && t[k + 1] === '{')
            return null;
        if (ch !== '\\') {
            out += ch;
            continue;
        }
        const e = t[++k];
        if (e === undefined)
            return null;
        if (e === 'n')
            out += '\n';
        else if (e === 't')
            out += '\t';
        else if (e === 'r')
            out += '\r';
        else if (e === 'b')
            out += '\b';
        else if (e === 'f')
            out += '\f';
        else if (e === 'v')
            out += '\v';
        else if (e === '0' && !isDigit(t[k + 1]))
            out += '\0';
        else if (e === 'x') {
            out += String.fromCharCode(parseInt(t.slice(k + 1, k + 3), 16));
            k += 2;
        }
        else if (e === 'u' && t[k + 1] === '{') {
            const close = t.indexOf('}', k);
            if (close < 0)
                return null;
            out += String.fromCodePoint(parseInt(t.slice(k + 2, close), 16));
            k = close;
        }
        else if (e === 'u') {
            out += String.fromCharCode(parseInt(t.slice(k + 1, k + 5), 16));
            k += 4;
        }
        else if (e === '\n')
            continue;
        else
            out += e;
    }
    return out;
}
/** Split a call's argument text at top-level commas. */
function splitArgs(text) {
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
        if (ch === "'" || ch === '"' || ch === '`')
            quote = ch;
        else if (ch === '(' || ch === '[' || ch === '{')
            depth++;
        else if (ch === ')' || ch === ']' || ch === '}')
            depth--;
        else if (ch === ',' && depth === 0) {
            out.push(text.slice(start, k).trim());
            start = k + 1;
        }
    }
    const last = text.slice(start).trim();
    if (last)
        out.push(last);
    return out;
}
/** `new RegExp('…', 'g')` / `RegExp("…")` with literal arguments → pattern and flags; null otherwise. */
export function regExpConstructorLiteral(text) {
    let t = text.trim();
    if (t.startsWith('new '))
        t = t.slice(4).trim();
    if (!t.startsWith('RegExp') || !t.endsWith(')'))
        return null;
    t = t.slice('RegExp'.length).trim();
    if (t[0] !== '(')
        return null;
    const args = splitArgs(t.slice(1, -1));
    if (args.length < 1 || args.length > 2)
        return null;
    const source = jsStringValue(args[0]);
    const flags = args.length === 2 ? jsStringValue(args[1]) : '';
    if (source === null || flags === null)
        return null;
    for (const ch of flags)
        if (ch < 'a' || ch > 'z')
            return null;
    return { source, flags };
}
// ---------------------------------------------------------------------------
// The matched value
// ---------------------------------------------------------------------------
const REQ_NAMES = new Set(['req', 'request']);
const REQ_PARTS = new Set(['query', 'body', 'params', 'headers', 'cookies']);
const PRESERVING_METHODS = ['.trim()', '.toString()', '.toLowerCase()', '.toUpperCase()'];
function isIdentStart(ch) {
    return ch !== undefined && (ch === '_' || ch === '$' || (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z'));
}
function isIdentChar(ch) {
    return isIdentStart(ch) || isDigit(ch);
}
export function isIdentifier(s) {
    if (!isIdentStart(s[0]))
        return false;
    for (const ch of s)
        if (!isIdentChar(ch))
            return false;
    return true;
}
function isQuotedEmptyish(s) {
    const t = s.trim();
    return t.length >= 2 && (t[0] === "'" || t[0] === '"') && t[t.length - 1] === t[0] && !t.slice(1, -1).includes(t[0]);
}
/** Wrappers that keep the request value as is, removed: `as T`, `!`, `String(x)`, `.trim()`, `|| ''`. */
export function stripWrappers(expr) {
    let e = expr.trim();
    for (let guard = 0; guard < 8; guard++) {
        const before = e;
        if (e.endsWith(';'))
            e = e.slice(0, -1).trim();
        if (e.endsWith('!'))
            e = e.slice(0, -1).trim();
        const asAt = e.lastIndexOf(' as ');
        if (asAt > 0 && isIdentifier(e.slice(asAt + 4).trim()))
            e = e.slice(0, asAt).trim();
        for (const op of [' || ', ' ?? ']) {
            const at = e.lastIndexOf(op);
            if (at > 0 && isQuotedEmptyish(e.slice(at + op.length)))
                e = e.slice(0, at).trim();
        }
        for (const m of PRESERVING_METHODS)
            if (e.endsWith(m))
                e = e.slice(0, -m.length).trim();
        if (e.startsWith('String(') && e.endsWith(')'))
            e = e.slice('String('.length, -1).trim();
        if (e.startsWith('(') && e.endsWith(')') && balancedInner(e))
            e = e.slice(1, -1).trim();
        if (e === before)
            break;
    }
    return e;
}
function balancedInner(e) {
    let depth = 0;
    for (let k = 0; k < e.length; k++) {
        if (e[k] === '(')
            depth++;
        else if (e[k] === ')') {
            depth--;
            if (depth === 0 && k !== e.length - 1)
                return false;
        }
    }
    return depth === 0;
}
/**
 * `req.query.q`, `req.body['email']`, `request.headers.host` → the request
 * object's name; null for anything else (calls, arithmetic, `.length`).
 */
export function requestMemberBase(expr) {
    const e = stripWrappers(expr);
    const dot = e.indexOf('.');
    if (dot <= 0)
        return null;
    const base = e.slice(0, dot);
    if (!REQ_NAMES.has(base))
        return null;
    let k = dot + 1;
    let part = '';
    while (isIdentChar(e[k]))
        part += e[k++];
    if (!REQ_PARTS.has(part))
        return null;
    // The rest: `.name` or `['name']` / `["name"]` segments only.
    let segments = 0;
    while (k < e.length) {
        if (e[k] === '.') {
            k++;
            const start = k;
            while (isIdentChar(e[k]))
                k++;
            if (k === start)
                return null;
            const seg = e.slice(start, k);
            if (seg === 'length')
                return null;
            segments++;
        }
        else if (e[k] === '[') {
            const q = e[k + 1];
            if (q !== "'" && q !== '"')
                return null;
            const close = e.indexOf(q, k + 2);
            if (close < 0 || e[close + 1] !== ']')
                return null;
            k = close + 2;
            segments++;
        }
        else
            return null;
    }
    // `req.query` alone is an object, not a string, except for `body` (a text body).
    if (segments === 0 && part !== 'body')
        return null;
    return base;
}
function reachingDef(lk, variable, line) {
    for (const u of lk.dfg.uses) {
        if (u.variable !== variable || u.line !== line || u.def_id === null)
            continue;
        return lk.defsById.get(u.def_id) ?? null;
    }
    return null;
}
/** The request object `base` is a function parameter at `line`. */
function isParamAt(lk, base, line) {
    const d = reachingDef(lk, base, line);
    return d !== null && d.kind === 'param';
}
/** For `const { a, b: c, d = 'x' } = <obj>`, does the pattern bind `name`? */
function destructuresName(pattern, name) {
    for (const raw of pattern.split(',')) {
        let p = raw.trim();
        const eq = p.indexOf('=');
        if (eq >= 0)
            p = p.slice(0, eq).trim();
        const colon = p.indexOf(':');
        const bound = colon >= 0 ? p.slice(colon + 1).trim() : p;
        if (bound === name)
            return true;
    }
    return false;
}
/**
 * The root name of `a`, `a.b.c` or `a['b']` (no calls, no `.length`); null
 * for anything else.
 */
export function memberRoot(expr) {
    const e = expr.trim();
    let k = 0;
    while (isIdentChar(e[k]))
        k++;
    const root = e.slice(0, k);
    if (!isIdentifier(root))
        return null;
    while (k < e.length) {
        if (e[k] === '.') {
            const start = ++k;
            while (isIdentChar(e[k]))
                k++;
            if (k === start || e.slice(start, k) === 'length')
                return null;
        }
        else if (e[k] === '[') {
            const q = e[k + 1];
            if (q !== "'" && q !== '"')
                return null;
            const close = e.indexOf(q, k + 2);
            if (close < 0 || e[close + 1] !== ']')
                return null;
            k = close + 2;
        }
        else
            return null;
    }
    return root;
}
/**
 * The expression is itself a request read a taint source names on `line`:
 * a reader call (`getQuery(event).email`, `readBody(event)`) and members of
 * its result.
 */
function sourceCallAt(lk, expr, line) {
    for (const s of lk.sources) {
        if (s.line !== line || !s.method || !expr.startsWith(`${s.method}(`))
            continue;
        let depth = 0;
        let k = s.method.length;
        for (; k < expr.length; k++) {
            if (expr[k] === '(')
                depth++;
            else if (expr[k] === ')' && --depth === 0)
                break;
        }
        if (depth !== 0 || k >= expr.length)
            continue;
        const rest = expr.slice(k + 1);
        if (rest === '' || memberRoot(`x${rest}`) === 'x')
            return true;
    }
    return false;
}
/** A taint source on `line` that binds `name` (a framework-bound parameter such as `@Query('q') q`). */
function sourceBinding(lk, name, line) {
    return lk.sources.some((s) => s.line === line && s.variable === name);
}
/** `await x` → `x`. */
function stripAwait(expr) {
    const e = expr.trim();
    return e.startsWith('await ') ? e.slice(6).trim() : e;
}
/** Is `expr` at `line` a request value, directly or through ≤ `depth` local definitions? Where is it read? */
function requestValue(lk, expr, line, depth) {
    const e = stripWrappers(stripAwait(expr));
    const base = requestMemberBase(e);
    if (base)
        return isParamAt(lk, base, line) ? { line, via: [] } : null;
    if (sourceCallAt(lk, e, line))
        return { line, via: [] };
    const root = memberRoot(e);
    if (!root || depth <= 0)
        return null;
    const def = reachingDef(lk, root, line);
    if (!def)
        return null;
    if (def.kind === 'param')
        return sourceBinding(lk, root, def.line) ? { line: def.line, via: [] } : null;
    if (def.kind !== 'local')
        return null;
    const text = (lk.lines[def.line - 1] ?? '').trim();
    const rhs = definitionRhs(text, root);
    if (rhs === null)
        return null;
    if (rhs.destructured) {
        const whole = stripWrappers(stripAwait(rhs.expr));
        if (sourceCallAt(lk, whole, def.line))
            return { line: def.line, via: [] };
        const b = requestMemberBase(whole) ?? (REQ_NAMES.has(whole.split('.')[0]) ? partOnly(whole) : null);
        return b !== null && isParamAt(lk, b, def.line) ? { line: def.line, via: [] } : null;
    }
    const inner = requestValue(lk, rhs.expr, def.line, depth - 1);
    if (!inner)
        return null;
    return inner.line === def.line ? inner : { line: inner.line, via: [...inner.via, { line: def.line, name: root }] };
}
/** `req.body` / `req.query` (no member past it) → `req`; else null. */
function partOnly(expr) {
    const e = stripWrappers(expr);
    const dot = e.indexOf('.');
    if (dot <= 0)
        return null;
    const base = e.slice(0, dot);
    return REQ_NAMES.has(base) && REQ_PARTS.has(e.slice(dot + 1)) ? base : null;
}
/** The right-hand side that defines `name` on a one-line statement. */
function definitionRhs(text, name) {
    let t = text;
    for (const kw of ['const ', 'let ', 'var '])
        if (t.startsWith(kw)) {
            t = t.slice(kw.length).trim();
            break;
        }
    if (t.startsWith('{')) {
        const close = t.indexOf('}');
        if (close < 0)
            return null;
        if (!destructuresName(t.slice(1, close), name))
            return null;
        const rest = t.slice(close + 1).trim();
        if (!rest.startsWith('='))
            return null;
        return { expr: trimStatement(rest.slice(1)), destructured: true };
    }
    if (!t.startsWith(name))
        return null;
    let rest = t.slice(name.length);
    if (isIdentChar(rest[0]))
        return null;
    rest = rest.trim();
    if (rest.startsWith(':')) {
        // `name: T = …` — a simple type annotation only.
        const eq = rest.indexOf('=');
        if (eq < 0)
            return null;
        rest = rest.slice(eq);
    }
    if (!rest.startsWith('=') || rest.startsWith('==') || rest.startsWith('=>'))
        return null;
    return { expr: trimStatement(rest.slice(1)), destructured: false };
}
/** The text before a trailing comment (`//` in JavaScript, `#` in Python) outside string literals. */
function stripTrailingComment(text, marker) {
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
        if (ch === "'" || ch === '"' || ch === '`')
            quote = ch;
        else if (text.startsWith(marker, k))
            return text.slice(0, k).trimEnd();
    }
    return text;
}
function trimStatement(s) {
    let e = stripTrailingComment(s, '//').trim();
    if (e.endsWith(';'))
        e = e.slice(0, -1).trim();
    return e;
}
/** A regex literal or `new RegExp('…')` with literal arguments, as written. */
function literalRegex(text) {
    const t = text.trim();
    const lit = splitRegexLiteral(t) ?? regExpConstructorLiteral(t);
    return lit ? { ...lit, literal: t } : null;
}
/** The regex `text` denotes: itself, or a name bound once in the file (`const`) to one. */
function regexOf(lk, text) {
    const t = text.trim();
    const direct = literalRegex(t);
    if (direct)
        return direct;
    if (!isIdentifier(t))
        return null;
    const defs = lk.dfg.defs.filter(d => d.variable === t);
    if (defs.length !== 1)
        return null;
    const line = (lk.lines[defs[0].line - 1] ?? '').trim();
    if (!line.startsWith('const '))
        return null;
    const rhs = definitionRhs(line, t);
    if (!rhs || rhs.destructured)
        return null;
    return literalRegex(rhs.expr);
}
const RECEIVER_REGEX_METHODS = new Set(['test', 'exec']);
const STRING_REGEX_METHODS = new Set(['match', 'matchAll', 'search', 'replace', 'replaceAll', 'split']);
/** For a regex-applying call, the regex text and the matched value's text. */
export function regexApplication(call) {
    const receiver = (call.receiver ?? '').trim();
    if (!receiver)
        return null;
    const arg0 = call.arguments.find(a => a.position === 0)?.expression?.trim();
    if (!arg0)
        return null;
    if (RECEIVER_REGEX_METHODS.has(call.method_name))
        return { regex: receiver, subject: arg0 };
    if (STRING_REGEX_METHODS.has(call.method_name))
        return { regex: arg0, subject: receiver };
    return null;
}
// ---------------------------------------------------------------------------
// Python
// ---------------------------------------------------------------------------
/**
 * The value of a Python string literal (prefixes `r`, `u`, `b`, adjacent
 * literals concatenated) that is all of `text`; null for f-strings and
 * anything else.
 */
export function pythonStringValue(text) {
    let t = text.trim();
    let out = '';
    let any = false;
    while (t.length > 0) {
        let k = 0;
        let raw = false;
        while (k < 2 && 'rRuUbB'.includes(t[k] ?? '#')) {
            if (t[k] === 'r' || t[k] === 'R')
                raw = true;
            k++;
        }
        const q = t[k];
        if (q !== "'" && q !== '"')
            return null;
        const triple = t.startsWith(q.repeat(3), k);
        const open = k + (triple ? 3 : 1);
        const quote = triple ? q.repeat(3) : q;
        let j = open;
        let body = '';
        for (; j < t.length; j++) {
            if (t.startsWith(quote, j))
                break;
            const ch = t[j];
            if (ch === '\\') {
                const e = t[j + 1];
                if (e === undefined)
                    return null;
                j++;
                if (raw) {
                    body += '\\' + e;
                    continue;
                }
                if (e === '\\')
                    body += '\\';
                else if (e === "'" || e === '"')
                    body += e;
                else if (e === 'n')
                    body += '\n';
                else if (e === 't')
                    body += '\t';
                else if (e === 'r')
                    body += '\r';
                else if (e === '\n')
                    continue;
                else
                    body += '\\' + e; // unknown escapes keep their backslash (`'\d'` is `\d`)
                continue;
            }
            if (!triple && ch === '\n')
                return null;
            body += ch;
        }
        if (j >= t.length)
            return null;
        out += body;
        any = true;
        t = t.slice(j + quote.length).trim();
    }
    return any ? out : null;
}
const PY_FLAG_LETTERS = {
    I: 'i', IGNORECASE: 'i', S: 's', DOTALL: 's', M: 'm', MULTILINE: 'm', X: 'x', VERBOSE: 'x', A: 'a', ASCII: 'a',
};
/** Flag letters named in Python `re` flag arguments (`re.I | re.X`, `flags=re.DOTALL`). */
function pythonFlags(args) {
    let out = '';
    for (const a of args) {
        for (const part of a.split('|')) {
            let p = part.trim();
            if (p.startsWith('flags'))
                p = p.slice(p.indexOf('=') + 1).trim();
            if (!p.startsWith('re.'))
                continue;
            const letter = PY_FLAG_LETTERS[p.slice(3)];
            if (letter && !out.includes(letter))
                out += letter;
        }
    }
    return out;
}
/** Module-level names bound to a pattern: `NAME = re.compile(r'…', re.I)` or `NAME = r'…'`. */
function pythonPatternNames(lines) {
    const compiled = new Map();
    const strings = new Map();
    const bound = new Map();
    for (const line of lines) {
        if (!isIdentStart(line[0]))
            continue;
        let k = 0;
        while (isIdentChar(line[k]))
            k++;
        const name = line.slice(0, k);
        const rest = line.slice(k).trim();
        if (!rest.startsWith('=') || rest.startsWith('=='))
            continue;
        bound.set(name, (bound.get(name) ?? 0) + 1);
        const rhs = rest.slice(1).trim();
        const pc = pythonCompile(rhs);
        if (pc)
            compiled.set(name, pc);
        const sv = pythonStringValue(rhs);
        if (sv !== null)
            strings.set(name, sv);
    }
    // A name bound more than once at module level may hold anything.
    for (const [name, n] of bound)
        if (n > 1) {
            compiled.delete(name);
            strings.delete(name);
        }
    return { compiled, strings };
}
/** A `bytes` literal (`b'…'`, `rb'…'`): its `\\w`, `\\d`, `\\s` are ASCII, as with `re.ASCII`. */
function pythonBytesFlag(literal) {
    return /^\s*(?:pattern\s*=\s*)?(?:[rR][bB]|[bB][rR]?)['"]/.test(literal) ? 'a' : '';
}
/** `re.compile(<literal>[, flags])` → the pattern; null otherwise. */
function pythonCompile(text) {
    const t = text.trim();
    if (!t.startsWith('re.compile(') || !t.endsWith(')'))
        return null;
    const args = splitArgs(t.slice('re.compile('.length, -1));
    if (args.length === 0)
        return null;
    const source = pythonStringValue(args[0].startsWith('pattern=') ? args[0].slice(8) : args[0]);
    return source === null ? null : { source, flags: pythonFlags(args.slice(1)) + pythonBytesFlag(args[0]), literal: args[0] };
}
const PY_MATCHERS = new Set(['match', 'search', 'fullmatch', 'findall', 'finditer', 'split', 'sub', 'subn']);
/** A Python regex application: the pattern and the matched value's text. */
function pythonApplication(call, names) {
    if (!PY_MATCHERS.has(call.method_name))
        return null;
    const receiver = (call.receiver ?? '').trim();
    const args = [...call.arguments].sort((a, b) => a.position - b.position).map((a) => (a.expression ?? '').trim());
    const withFull = (r) => (call.method_name === 'fullmatch' ? { ...r, fullMatch: true } : r);
    const subjectAt = (k) => {
        const named = args.find((a) => a.startsWith('string='));
        if (named)
            return named.slice('string='.length).trim();
        return args[k] ?? null;
    };
    const replaces = call.method_name === 'sub' || call.method_name === 'subn';
    if (receiver === 're') {
        const pat = args[0];
        if (!pat)
            return null;
        let regex = null;
        const lit = pythonStringValue(pat);
        if (lit !== null)
            regex = { source: lit, flags: pythonBytesFlag(pat), literal: pat };
        else if (isIdentifier(pat)) {
            regex = names.compiled.get(pat) ?? null;
            const s = names.strings.get(pat);
            if (!regex && s !== undefined)
                regex = { source: s, flags: '', literal: pat };
        }
        if (!regex)
            return null;
        const subject = subjectAt(replaces ? 2 : 1);
        if (!subject)
            return null;
        const flags = pythonFlags(args.slice(replaces ? 3 : 2));
        return { regex: withFull({ ...regex, flags: regex.flags + flags }), subject };
    }
    const regex = (isIdentifier(receiver) ? names.compiled.get(receiver) : null) ?? pythonCompile(receiver);
    if (!regex)
        return null;
    const subject = subjectAt(replaces ? 1 : 0);
    return subject ? { regex: withFull(regex), subject } : null;
}
/** Wrappers that keep a Python value as is: `str(x)`, `x.strip()`, `x.lower()`, `x or ''`. */
function stripPythonWrappers(expr) {
    let e = expr.trim();
    for (let guard = 0; guard < 8; guard++) {
        const before = e;
        for (const m of ['.strip()', '.lower()', '.upper()', '.casefold()', '.lstrip()', '.rstrip()'])
            if (e.endsWith(m))
                e = e.slice(0, -m.length).trim();
        const or = e.lastIndexOf(' or ');
        if (or > 0 && isQuotedEmptyish(e.slice(or + 4)))
            e = e.slice(0, or).trim();
        if (e.startsWith('str(') && e.endsWith(')'))
            e = e.slice(4, -1).trim();
        if (e.startsWith('(') && e.endsWith(')') && balancedInner(e))
            e = e.slice(1, -1).trim();
        if (e === before)
            break;
    }
    return e;
}
function indentOf(line) {
    let k = 0;
    while (line[k] === ' ' || line[k] === '\t')
        k++;
    return k;
}
/**
 * The nearest assignment to `name` above `line` in its function (`name = …`,
 * `name: T = …`, `a, name = …`), or else the line of that function's `def`.
 */
function pythonAssignment(lines, name, line) {
    const indent = indentOf(lines[line - 1] ?? '');
    for (let l = line - 1; l >= 1; l--) {
        const text = lines[l - 1] ?? '';
        const t = text.trim();
        if (t === '' || t.startsWith('#'))
            continue;
        if (indentOf(text) < indent && (t.startsWith('def ') || t.startsWith('async def ')))
            return { defLine: l };
        if (indentOf(text) < indent && t.startsWith('class '))
            return null;
        const eq = t.indexOf('=');
        if (eq <= 0 || t[eq + 1] === '=' || '=!<>+-*/%&|^:'.includes(t[eq - 1]))
            continue;
        let lhs = t.slice(0, eq).trim();
        const colon = lhs.indexOf(':');
        if (colon > 0)
            lhs = lhs.slice(0, colon).trim();
        const targets = lhs.split(',').map((x) => x.trim().replace(/^\(|\)$/g, ''));
        if (!targets.includes(name))
            continue;
        return { line: l, rhs: stripTrailingComment(t.slice(eq + 1), '#').trim(), tuple: targets.length > 1 };
    }
    return null;
}
/** Is a Python `expr` at `line` a request value, directly or through ≤ `depth` assignments? */
function pythonRequestValue(lk, expr, line, depth) {
    const e = stripPythonWrappers(expr);
    const readsHere = lk.sources.some((s) => s.line === line);
    if (readsHere && e.startsWith('request.'))
        return { line, via: [] };
    const root = memberRoot(e);
    if (!root || depth <= 0)
        return null;
    const a = pythonAssignment(lk.lines, root, line);
    if (!a)
        return null;
    if ('defLine' in a) {
        // A parameter the framework binds from the request (a FastAPI route parameter, a webargs field).
        const param = lk.sources.find((s) => s.variable === root && s.line >= a.defLine && s.line < line);
        return param ? { line: param.line, via: [] } : null;
    }
    if (a.tuple)
        return lk.sources.some((s) => s.line === a.line) && a.rhs.startsWith('request.') ? { line: a.line, via: [] } : null;
    const inner = pythonRequestValue(lk, a.rhs, a.line, depth - 1);
    if (!inner)
        return null;
    return inner.line === a.line ? inner : { line: inner.line, via: [...inner.via, { line: a.line, name: root }] };
}
const REQUEST_SOURCE_PREFIX = 'http_';
export class RedosRegexLiteralPass {
    name = 'redos-regex-literal';
    category = 'security';
    run(ctx) {
        const { graph, language, code } = ctx;
        const findings = [];
        const js = language === 'javascript' || language === 'typescript';
        if (!js && language !== 'python')
            return { findings };
        const dfg = graph.ir.dfg;
        if (!dfg)
            return { findings };
        const sources = ctx.hasResult('sink-filter')
            ? ctx.getResult('sink-filter').sources.filter((s) => s.type.startsWith(REQUEST_SOURCE_PREFIX))
            : [];
        const lines = code.split('\n');
        const lk = { dfg, lines, defsById: new Map(dfg.defs.map(d => [d.id, d])), sources };
        const file = graph.ir.meta.file;
        const seen = new Set();
        const pyNames = js ? null : pythonPatternNames(lines);
        for (const call of graph.ir.calls) {
            const line = call.location.line;
            if (seen.has(line))
                continue;
            let regex;
            let subject;
            if (js) {
                const app = regexApplication(call);
                if (!app)
                    continue;
                regex = regexOf(lk, app.regex);
                subject = app.subject;
            }
            else {
                const app = pythonApplication(call, pyNames);
                if (!app)
                    continue;
                regex = app.regex;
                subject = app.subject;
            }
            if (!regex)
                continue;
            const exponential = hasExponentialBacktracking(regex.source, {
                dialect: js ? 'js' : 'python', flags: regex.flags, fullMatch: regex.fullMatch === true,
            });
            if (!exponential)
                continue;
            const trace = js ? requestValue(lk, subject, line, 3) : pythonRequestValue(lk, subject, line, 3);
            if (!trace)
                continue;
            seen.add(line);
            findings.push({ line, regex: regex.literal, subject, sourceLine: trace.line });
            const steps = trace.via
                .filter((v) => v.line !== trace.line && v.line !== line)
                .map((v) => ({ file, line: v.line, note: `\`${v.name}\` holds the request value` }));
            ctx.addFinding({
                id: `${this.name}-${file}-${line}`,
                pass: this.name,
                category: this.category,
                rule_id: this.name,
                cwe: 'CWE-1333',
                severity: 'medium',
                level: 'warning',
                message: `Request value \`${subject}\` is matched against \`${regex.literal}\`, a regex that can read the same ` +
                    'text in more than one way inside a repetition. A crafted input that almost matches makes the engine ' +
                    (js ? 'try exponentially many splits and blocks the event loop.' : 'try exponentially many splits and ties up the worker.'),
                file,
                line,
                fix: 'Rewrite the pattern so each input character has one way to match: drop the outer ' +
                    'repetition (`^[a-z0-9]+$` rather than `^([a-z0-9]+)*$`), make the repeated body ' +
                    'start with a required separator (`^\\w+(\\s\\w+)*$`), or remove overlapping alternatives ' +
                    '(`\\d+` rather than `(\\d|\\d\\d)+`). Bounding the input length limits but does not remove the cost.',
                source: { file, line: trace.line },
                ...(steps.length > 0 ? { steps } : {}),
                evidence: { regex: regex.literal, subject, language },
            });
        }
        return { findings };
    }
}
//# sourceMappingURL=redos-regex-literal-pass.js.map