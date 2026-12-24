/**
 * Pass: prototype-pollution (CWE-1321, category: security)
 *
 * Pattern pass for JavaScript / TypeScript. Four shapes write an
 * attacker-chosen key into an object at depth, so a `__proto__` (or
 * `constructor` then `prototype`) key reaches `Object.prototype`:
 *
 *   1. recursive merge — a function iterates the keys of one object
 *      (`for (k in src)`, `for (k of Object.keys(src))`, `Object.entries`,
 *      `Object.keys(src).forEach(k => …)`), writes `target[k] = …`, and
 *      calls itself with `target[k]` among the arguments (a deep clone that
 *      recurses only on `src[k]` writes into fresh objects and is not one);
 *   2. set by path — a function walks an object along a key path
 *      (`cur = cur[k]`, or `cur[k] = cur[k] || {}`) inside a loop and
 *      writes `cur[…] = …`, where the keys come from `path.split('.')` (any
 *      non-empty separator) or from a collection named like a key path
 *      (`path`, `keys`, `segments`, `parts`, `props`);
 *   3. request keys — `obj[a][b] = …` where both `a` and `b` come from the
 *      HTTP request (`const { a, b } = req.body`, `const a = req.query.x`,
 *      or `req.body.x` written in the brackets);
 *   4. browser keys — the same write with keys from browser input: the page
 *      URL (`location.search` / `.hash` / `.href` / `.pathname`,
 *      `document.URL`, the referrer) through `URLSearchParams` / `URL`
 *      getters, slicing, splitting, decoding and `JSON.parse`, or the `data`
 *      of a window `message` event.
 *
 * Shapes 3 and 4 also match a write through an alias of the first level
 * (`const bucket = obj[a] || (obj[a] = {}); bucket[b] = …`), a property
 * written by name through it (`bucket.enabled = …`, `obj[a].enabled = …`:
 * with `a === '__proto__'` the object is `Object.prototype`), and module
 * top-level code. Request input is `req.body` / `.query` / `.params` (also
 * on `request`), followed through bindings and carrier calls (`JSON.parse`,
 * `structuredClone`, slicing) like browser input. A recursive merge (shape
 * 1) that a same-file call hands request or browser input, as the object it
 * copies from, is reported at `high` on that call, with the write that
 * recurses as a step; with no such call it is reported at its write.
 *
 * A finding with request or browser input carries where it is read (the
 * line of the first key's read, or of the merged object's) and the
 * bindings, lazy initialisation and recursive write between that read and
 * the finding (`SastFinding.source` / `steps`).
 *
 * Precision (abstain rather than guess):
 *   - The function (shapes 1 and 2) or handler (shapes 3 and 4) mentions
 *     `__proto__`, `constructor` or `prototype` in a string literal or as
 *     a name, or passes the key to a function whose name says it checks
 *     the key (`isSafeKey(k)`, `isPrototypeKey(k)`, `assertAllowed(k)`), to
 *     `Object.hasOwn` or to a membership test: that is the guard.
 *   - A browser key that went through any call other than slicing, decoding
 *     or parsing (`cleanKey(k)`), or was looked up in another object
 *     (`TABLE[k]`), is not input; a WebSocket or worker `message` event is
 *     the app's own data.
 *   - The written object was made with `Object.create(null)`.
 *   - A shallow copy (no recursion, no path walk) is not reported: writing
 *     `__proto__` one level deep changes only that object's own prototype.
 *   - Character iteration (`word.split('')`, `for (const ch of word)`) is not
 *     a key path: one character cannot spell `__proto__`.
 *   - Library calls (`_.merge`, `$.extend`, `Object.assign`) are left to the
 *     taint sinks that already model them.
 *
 * Detection runs on the source text with strings and comments masked, so
 * braces or keywords inside literals never count.
 */
const KEYWORDS = new Set([
    'if', 'for', 'while', 'switch', 'catch', 'with', 'return', 'typeof', 'function', 'new', 'await',
    'yield', 'delete', 'void', 'in', 'of', 'do', 'else', 'try', 'finally', 'throw', 'case', 'super',
]);
const PATH_NAME_WORDS = ['path', 'keys', 'segments', 'segs', 'parts', 'props', 'keypath', 'fields'];
const GUARD_NAME_WORDS = [
    'safe', 'proto', 'pollut', 'forbid', 'unsafe', 'danger', 'block', 'allow', 'reserved', 'valid', 'deny', 'illegal',
    // `Object.hasOwn(target, k)`: only keys the object already owns are written.
    'hasown',
];
const MAX_CODE_LENGTH = 1_000_000;
function isIdentStart(ch) {
    return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$';
}
function isIdentChar(ch) {
    return isIdentStart(ch) || (ch >= '0' && ch <= '9');
}
function isIdent(t) {
    return !!t && isIdentStart(t[0]) && !KEYWORDS.has(t);
}
/**
 * Blank the content of comments and string / template literals (quotes kept,
 * newlines kept, so offsets and line numbers are unchanged). Regex literals
 * are not recognised; a stray quote inside one only blanks to the line end.
 */
export function maskLiterals(code) {
    const out = code.split('');
    let i = 0;
    const n = code.length;
    while (i < n) {
        const ch = code[i];
        if (ch === '/' && code[i + 1] === '/') {
            while (i < n && code[i] !== '\n')
                out[i++] = ' ';
            continue;
        }
        if (ch === '/' && code[i + 1] === '*') {
            out[i] = ' ';
            out[i + 1] = ' ';
            i += 2;
            while (i < n && !(code[i] === '*' && code[i + 1] === '/')) {
                if (code[i] !== '\n')
                    out[i] = ' ';
                i++;
            }
            if (i < n) {
                out[i] = ' ';
                out[i + 1] = ' ';
                i += 2;
            }
            continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') {
            i++;
            while (i < n && code[i] !== ch) {
                if (code[i] === '\n' && ch !== '`')
                    break;
                if (code[i] === '\\') {
                    out[i] = ' ';
                    i++;
                    if (i < n && code[i] !== '\n')
                        out[i] = ' ';
                    i++;
                    continue;
                }
                if (code[i] !== '\n')
                    out[i] = ' ';
                i++;
            }
            i++;
            continue;
        }
        i++;
    }
    return out.join('');
}
const PUNCT3 = ['===', '!==', '??=', '||=', '&&=', '...'];
const PUNCT2 = ['==', '!=', '=>', '||', '&&', '??', '<=', '>=', '+=', '-=', '?.', '++', '--'];
export function tokenize(masked) {
    const toks = [];
    let i = 0;
    const n = masked.length;
    while (i < n) {
        const ch = masked[i];
        if (ch === ' ' || ch === '\n' || ch === '\t' || ch === '\r') {
            i++;
            continue;
        }
        if (isIdentStart(ch)) {
            const s = i;
            while (i < n && isIdentChar(masked[i]))
                i++;
            toks.push({ t: masked.slice(s, i), pos: s, m: -1 });
            continue;
        }
        if (ch >= '0' && ch <= '9') {
            const s = i;
            while (i < n && (isIdentChar(masked[i]) || masked[i] === '.'))
                i++;
            toks.push({ t: masked.slice(s, i), pos: s, m: -1 });
            continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') {
            const s = i;
            i++;
            while (i < n && masked[i] !== ch && masked[i] !== '\n')
                i++;
            i++;
            toks.push({ t: '"', pos: s, m: -1 });
            continue;
        }
        const three = masked.slice(i, i + 3);
        if (PUNCT3.includes(three)) {
            toks.push({ t: three, pos: i, m: -1 });
            i += 3;
            continue;
        }
        const two = masked.slice(i, i + 2);
        if (PUNCT2.includes(two)) {
            toks.push({ t: two, pos: i, m: -1 });
            i += 2;
            continue;
        }
        toks.push({ t: ch, pos: i, m: -1 });
        i++;
    }
    // Pair brackets in one pass so every lookup below is O(1).
    const stack = [];
    for (let j = 0; j < toks.length; j++) {
        const t = toks[j].t;
        if (t === '(' || t === '[' || t === '{')
            stack.push(j);
        else if (t === ')' || t === ']' || t === '}') {
            const want = t === ')' ? '(' : t === ']' ? '[' : '{';
            // Drop unmatched openers of another kind (a regex literal's bracket, say).
            while (stack.length > 0 && toks[stack[stack.length - 1]].t !== want)
                stack.pop();
            const o = stack.pop();
            if (o !== undefined) {
                toks[o].m = j;
                toks[j].m = o;
            }
        }
    }
    return toks;
}
/** Index of the token closing the bracket opened at `i`, or -1. */
function matchClose(toks, i) {
    return toks[i]?.m ?? -1;
}
/** Index of the token opening the bracket closed at `i`, or -1. */
function matchOpen(toks, i) {
    return toks[i]?.m ?? -1;
}
function paramNames(toks, open, close) {
    const out = [];
    let depth = 0;
    let expectName = true;
    for (let j = open + 1; j < close; j++) {
        const t = toks[j].t;
        if (t === '(' || t === '[' || t === '{')
            depth++;
        else if (t === ')' || t === ']' || t === '}')
            depth--;
        else if (depth === 0 && t === ',') {
            expectName = true;
            continue;
        }
        if (depth === 0 && expectName && isIdent(t) && t !== 'this') {
            out.push(t);
            expectName = false;
        }
        else if (depth === 0 && t !== '...')
            expectName = false;
    }
    return out;
}
/** The name a function expression or arrow is bound to (`const f = …`, `f: …`), or null. */
function boundName(toks, start) {
    let k = start - 1;
    if (toks[k]?.t === 'async')
        k--;
    if (toks[k]?.t === '=' || toks[k]?.t === ':')
        return isIdent(toks[k - 1]?.t) ? toks[k - 1].t : null;
    return null;
}
export function findFunctions(toks) {
    const fns = [];
    for (let i = 0; i < toks.length; i++) {
        if (toks[i].t !== '{')
            continue;
        const prev = toks[i - 1]?.t;
        let fn = null;
        if (prev === '=>') {
            const close = matchClose(toks, i);
            if (close < 0)
                continue;
            let start = i - 2;
            let params = [];
            if (toks[start]?.t === ')') {
                const po = matchOpen(toks, start);
                if (po < 0)
                    continue;
                params = paramNames(toks, po, start);
                start = po;
            }
            else if (isIdent(toks[start]?.t)) {
                params = [toks[start].t];
            }
            fn = { name: boundName(toks, start), open: i, close, params };
        }
        else if (prev === ')') {
            const pc = i - 1;
            const po = matchOpen(toks, pc);
            if (po < 1)
                continue;
            const before = toks[po - 1].t;
            const close = matchClose(toks, i);
            if (close < 0)
                continue;
            const params = paramNames(toks, po, pc);
            if (before === 'function') {
                fn = { name: boundName(toks, po - 1), open: i, close, params };
            }
            else if (isIdent(before)) {
                const kw = toks[po - 2]?.t;
                if (kw === 'function')
                    fn = { name: before, open: i, close, params };
                else if (kw !== '.' && kw !== 'new')
                    fn = { name: before, open: i, close, params }; // method shorthand
            }
        }
        if (!fn && prev !== undefined && prev !== '=>' && prev !== ')') {
            // TypeScript return type: `function f(a: T): R {` / `m(a): Promise<R> {` / `): void {`.
            for (let j = i - 1; j > Math.max(0, i - 16); j--) {
                if (toks[j].t === ':' && toks[j - 1]?.t === ')') {
                    const pc = j - 1;
                    const po = matchOpen(toks, pc);
                    if (po < 1)
                        break;
                    const before = toks[po - 1].t;
                    const close = matchClose(toks, i);
                    if (close < 0)
                        break;
                    const params = paramNames(toks, po, pc);
                    if (before === 'function')
                        fn = { name: boundName(toks, po - 1), open: i, close, params };
                    else if (isIdent(before) && toks[po - 2]?.t !== '.')
                        fn = { name: before, open: i, close, params };
                    break;
                }
                if (toks[j].t === '{' || toks[j].t === '}' || toks[j].t === ';')
                    break;
            }
        }
        if (fn)
            fns.push(fn);
    }
    return fns;
}
/** End index (exclusive) of a member chain `a.b.c` starting at `i`; returns the chain text too. */
function chainAt(toks, i) {
    if (!isIdent(toks[i]?.t) && toks[i]?.t !== 'this')
        return null;
    let text = toks[i].t;
    let j = i + 1;
    while ((toks[j]?.t === '.' || toks[j]?.t === '?.') && isIdent(toks[j + 1]?.t)) {
        text += '.' + toks[j + 1].t;
        j += 2;
    }
    return { text, end: j };
}
/** Is `toks[j]` the plain assignment operator (not `==`, `===`, `=>`)? */
function isAssign(t) {
    return t === '=' || t === '||=' || t === '??=' || t === '&&=';
}
function lineOf(code, pos) {
    let line = 1;
    for (let i = code.lastIndexOf('\n', pos - 1); i >= 0; i = code.lastIndexOf('\n', i - 1))
        line++;
    return line;
}
const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const EQUALITY = new Set(['===', '==', '!==', '!=']);
/** Tokens that end an operand of a comparison. */
const OPERAND_END = new Set([
    '{', '}', ';', ',', '&&', '||', '??', '?', ':', '!', '=', '===', '==', '!==', '!=', 'return', 'if', 'case',
]);
/** The text of the string literal whose opening quote is at `pos` in `code`. */
function literalAt(code, pos) {
    const q = code[pos];
    const end = code.indexOf(q ?? '', pos + 1);
    return end < 0 ? '' : code.slice(pos + 1, end);
}
/**
 * Does the operand next to the operator at `op`, read towards `step` (−1
 * before, +1 after), name one of `keys` (`key`, `String(key)`,
 * `key.toLowerCase()`)?
 */
function operandNames(toks, op, step, from, to, keys) {
    const enter = step === -1 ? [')', ']'] : ['(', '['];
    const leave = step === -1 ? ['(', '['] : [')', ']'];
    let depth = 0;
    for (let k = op + step; k >= from && k < to; k += step) {
        const t = toks[k].t;
        if (enter.includes(t)) {
            depth++;
            continue;
        }
        if (leave.includes(t)) {
            if (depth === 0)
                return false;
            depth--;
            continue;
        }
        if (depth === 0 && OPERAND_END.has(t))
            return false;
        if (keys.has(t) && toks[k - 1]?.t !== '.')
            return true;
    }
    return false;
}
/** The first argument of the call whose `(` is at `open` names one of `names` as its root. */
function firstArgRoot(toks, open, names) {
    const c = chainAt(toks, open + 1);
    return !!c && names.has(c.text.split('.')[0]);
}
/**
 * True when the function checks the key before writing it: the key compared
 * with `'__proto__'`, `'constructor'` or `'prototype'` (`k === '__proto__'`,
 * a `case`, a pattern of them tested on the key, `k in Object.prototype`);
 * the key passed to a function whose name says it checks keys
 * (`isSafeKey(k)`) or to a membership test (`BLOCKED.has(k)`); or
 * `Object.hasOwn` / `hasOwnProperty` asked of the written object itself
 * (`Object.hasOwn(target, k)`: only keys it already owns are written). A
 * prototype word anywhere else is not a check: `src[k].constructor ===
 * Object`, the plain-object test of the textbook merge, lets `__proto__`
 * through; and `source.hasOwnProperty(k)` is true for a `__proto__` key that
 * `JSON.parse` made.
 */
function hasGuard(code, toks, from, to, keys, targets) {
    let switchOnKey = false;
    for (let j = from; j < to; j++) {
        const t = toks[j].t;
        if (t === 'switch' && toks[j + 1]?.t === '(') {
            const c = matchClose(toks, j + 1);
            for (let k = j + 2; k < c; k++)
                if (keys.has(toks[k].t))
                    switchOnKey = true;
        }
        if (t === '"' && PROTO_KEYS.has(literalAt(code, toks[j].pos))) {
            if (EQUALITY.has(toks[j - 1]?.t ?? '') && operandNames(toks, j - 1, -1, from, to, keys))
                return true;
            if (EQUALITY.has(toks[j + 1]?.t ?? '') && operandNames(toks, j + 1, 1, from, to, keys))
                return true;
            if (toks[j - 1]?.t === 'case' && switchOnKey)
                return true;
            continue;
        }
        // `k in Object.prototype`
        if (t === 'in' && keys.has(toks[j - 1]?.t ?? '') && toks[j + 1]?.t === 'Object' && toks[j + 2]?.t === '.' &&
            toks[j + 3]?.t === 'prototype')
            return true;
        if (!isIdent(t) || toks[j + 1]?.t !== '(')
            continue;
        const close = matchClose(toks, j + 1);
        let keyArg = false;
        for (let k = j + 2; k < close; k++)
            if (keys.has(toks[k].t))
                keyArg = true;
        if (!keyArg)
            continue;
        const lower = t.toLowerCase();
        const receiver = toks[j - 1]?.t === '.' ? chainBefore(toks, j - 1) : null;
        // `/^(?:__proto__|constructor|prototype)$/.test(k)`, or a pattern bound to a
        // name (`PROTO_KEY.test(k)`): regex literals are not masked, so their words are in the text.
        if (t === 'test' && toks[j - 1]?.t === '.') {
            const lineStart = code.lastIndexOf('\n', toks[j].pos) + 1;
            if (receiver === null && /__proto__|constructor|prototype/.test(code.slice(lineStart, toks[j].pos)))
                return true;
            if (receiver !== null && /^[A-Za-z_$][\w$]*$/.test(receiver) &&
                new RegExp(String.raw `\b${receiver.replace(/\$/g, '\\$')}\s*=\s*/[^\n]*(?:__proto__|constructor|prototype)`).test(code))
                return true;
        }
        // `Object.prototype.hasOwnProperty.call(target, k)`, `{}.hasOwnProperty.call(target, k)`.
        if ((t === 'call' || t === 'apply') && toks[j - 1]?.t === '.' && /^hasown/i.test(toks[j - 2]?.t ?? '')) {
            if (firstArgRoot(toks, j + 1, targets))
                return true;
            continue;
        }
        if (lower.includes('hasown')) {
            // On the written object: `Object.hasOwn(target, k)`, `target.hasOwnProperty(k)`.
            const on = receiver === null || receiver === 'Object' ? firstArgRoot(toks, j + 1, targets) : targets.has(receiver.split('.')[0]);
            if (on || receiver === 'Object.prototype')
                return true;
            continue;
        }
        // A set / list membership test on the key (`BLOCKED.has(k)`, `ALLOWED.includes(k)`) is a key check.
        const membership = toks[j - 1]?.t === '.' && (t === 'has' || t === 'includes' || t === 'indexOf');
        if (membership || GUARD_NAME_WORDS.some((w) => lower.includes(w)))
            return true;
    }
    return false;
}
/** Names written as `X = Object.create(null)` (also `const X: T = Object.create(null)`) in a range. */
function nullProtoNames(toks, from, to) {
    const out = new Set();
    for (let j = Math.max(from, 2); j + 4 < to; j++) {
        if (toks[j].t !== 'Object' || toks[j - 1].t !== '=' || toks[j + 1].t !== '.' || toks[j + 2].t !== 'create' ||
            toks[j + 3].t !== '(' || toks[j + 4].t !== 'null')
            continue;
        if (isIdent(toks[j - 2].t))
            out.add(toks[j - 2].t);
        // A type annotation between the name and `=`: `const store: Record<string, T> = …`.
        for (let k = j - 2; k > Math.max(from, j - 24); k--) {
            const t = toks[k].t;
            if (t === ';' || t === '{' || t === '}' || t === '=')
                break;
            if (t === ':' && isIdent(toks[k - 1]?.t) && ['const', 'let', 'var'].includes(toks[k - 2]?.t ?? '')) {
                out.add(toks[k - 1].t);
                break;
            }
        }
    }
    return out;
}
/** Loop variables bound to the keys of an object inside `[from, to)`. */
function keyLoops(toks, from, to) {
    const out = [];
    for (let j = from; j < to; j++) {
        const t = toks[j].t;
        if (t === 'for' && toks[j + 1]?.t === '(') {
            let k = j + 2;
            if (toks[k]?.t === 'const' || toks[k]?.t === 'let' || toks[k]?.t === 'var')
                k++;
            let key = null;
            if (isIdent(toks[k]?.t)) {
                key = toks[k].t;
                k++;
            }
            else if (toks[k]?.t === '[' && isIdent(toks[k + 1]?.t)) {
                key = toks[k + 1].t;
                const c = matchClose(toks, k);
                if (c < 0)
                    continue;
                k = c + 1;
            }
            if (!key)
                continue;
            if (toks[k]?.t === 'in') {
                const c = chainAt(toks, k + 1);
                if (c && toks[c.end]?.t === ')')
                    out.push({ key, source: c.text });
            }
            else if (toks[k]?.t === 'of' && toks[k + 1]?.t === 'Object' && toks[k + 2]?.t === '.' &&
                ['keys', 'entries', 'getOwnPropertyNames'].includes(toks[k + 3]?.t ?? '') && toks[k + 4]?.t === '(') {
                const c = chainAt(toks, k + 5);
                if (c && toks[c.end]?.t === ')')
                    out.push({ key, source: c.text });
            }
        }
        else if (t === 'Object' && toks[j + 1]?.t === '.' && (toks[j + 2]?.t === 'keys' || toks[j + 2]?.t === 'entries') &&
            toks[j + 3]?.t === '(') {
            const c = chainAt(toks, j + 4);
            if (!c || toks[c.end]?.t !== ')')
                continue;
            let k = c.end + 1;
            if (toks[k]?.t !== '.' || toks[k + 1]?.t !== 'forEach' || toks[k + 2]?.t !== '(')
                continue;
            k += 3;
            if (toks[k]?.t === 'function')
                k++;
            if (toks[k]?.t === '(')
                k++;
            if (toks[k]?.t === '[')
                k++;
            if (isIdent(toks[k]?.t))
                out.push({ key: toks[k].t, source: c.text });
        }
    }
    return out;
}
/** Text of the member chain that ends just before token `k` (`a.b` for `a.b[k]`), or null. */
function chainBefore(toks, k) {
    let j = k - 1;
    if (!isIdent(toks[j]?.t) && toks[j]?.t !== 'this')
        return null;
    const parts = [toks[j].t];
    while ((toks[j - 1]?.t === '.' || toks[j - 1]?.t === '?.') && (isIdent(toks[j - 2]?.t) || toks[j - 2]?.t === 'this')) {
        parts.unshift(toks[j - 2].t);
        j -= 2;
    }
    return parts.join('.');
}
/**
 * Shape 1: recursive merge. The function writes `target[key] = …` and recurses with
 * `target[key]` as an argument: with `key === '__proto__'` that argument is
 * `Object.prototype`, and the recursive call writes into it. A deep clone that
 * recurses only on the source (`clone(src[key])`) writes into fresh objects and is
 * not reported.
 */
function recursiveMerge(toks, fn) {
    if (!fn.name)
        return [];
    const out = [];
    for (const loop of keyLoops(toks, fn.open, fn.close)) {
        // Targets the function recurses into: `fn(…, target[key], …)`.
        const recursedTargets = new Set();
        for (let j = fn.open + 1; j < fn.close; j++) {
            if (toks[j].t !== fn.name || toks[j + 1]?.t !== '(')
                continue;
            const prev = toks[j - 1]?.t;
            if (prev === 'function' || (prev === '.' && toks[j - 2]?.t !== 'this'))
                continue;
            const close = matchClose(toks, j + 1);
            for (let k = j + 2; k + 2 < close; k++) {
                if (toks[k].t === '[' && toks[k + 1].t === loop.key && toks[k + 2].t === ']') {
                    const t = chainBefore(toks, k);
                    if (t && t !== loop.source)
                        recursedTargets.add(t);
                }
            }
        }
        if (recursedTargets.size === 0)
            continue;
        for (let j = fn.open + 1; j < fn.close; j++) {
            if (toks[j - 1]?.t === '.')
                continue;
            const c = chainAt(toks, j);
            if (!c)
                continue;
            const k = c.end;
            if (recursedTargets.has(c.text) && toks[k]?.t === '[' && toks[k + 1]?.t === loop.key && toks[k + 2]?.t === ']' &&
                isAssign(toks[k + 3]?.t)) {
                out.push({ pos: toks[j].pos, target: c.text, key: loop.key, source: loop.source });
                break;
            }
        }
    }
    return out;
}
function isPathName(name) {
    const lower = name.toLowerCase();
    return PATH_NAME_WORDS.some((w) => lower === w || lower.endsWith(w));
}
/**
 * Shape 2: set by path. The function holds a key path (`parts = path.split('.')`,
 * or a loop over a collection named like one), walks a cursor along it inside a
 * loop (`cur = cur[k]`, `cur = cur[k] || (cur[k] = {})`, or a `reduce((o, k) => …)`
 * callback writing `o[k] = o[k] || {}`), and writes `cur[k] = …` with a key taken
 * from the path. A cache or map filled with `m[k] = m[k] || {}` and never walked is
 * not a path walk; a write whose key does not come from the path is not reported.
 */
function setByPath(toks, raw, base, fn) {
    let hasLoop = false;
    let pathEvidence = false;
    /** Names that hold the path or one of its keys. */
    const pathNames = new Set();
    for (let j = fn.open + 1; j < fn.close; j++) {
        const t = toks[j].t;
        if (t === 'for' || t === 'while' || t === 'forEach' || t === 'reduce')
            hasLoop = true;
        if (t === 'split' && toks[j - 1]?.t === '.' && toks[j + 1]?.t === '(') {
            const arg = toks[j + 2];
            let real = false;
            if (arg && arg.t === '"') {
                const q = raw[arg.pos - base];
                real = raw[arg.pos - base + 1] !== q; // not `split('')`
            }
            else if (arg && arg.t === '/') {
                real = true;
            }
            if (real) {
                pathEvidence = true;
                // `const parts = path.split('.')` — find the name the split is bound to.
                let k = j - 2;
                while (k > fn.open && (isIdent(toks[k]?.t) || toks[k]?.t === '.' || toks[k]?.t === ')' || toks[k]?.t === '(')) {
                    if (toks[k].t === ')') {
                        const o = matchOpen(toks, k);
                        if (o < 0)
                            break;
                        k = o - 1;
                        continue;
                    }
                    k--;
                }
                if (toks[k]?.t === '=' && isIdent(toks[k - 1]?.t))
                    pathNames.add(toks[k - 1].t);
            }
        }
        if (t === 'for' && toks[j + 1]?.t === '(') {
            const close = matchClose(toks, j + 1);
            for (let k = j + 2; k < close; k++) {
                if (toks[k].t === 'of' || toks[k].t === 'in') {
                    const c = chainAt(toks, k + 1);
                    const last = c ? c.text.split('.').pop() ?? '' : '';
                    if (c && (isPathName(last) || pathNames.has(last))) {
                        pathEvidence = true;
                        if (isIdent(toks[k - 1]?.t))
                            pathNames.add(toks[k - 1].t);
                    }
                }
            }
        }
        if ((t === 'forEach' || t === 'reduce') && toks[j - 1]?.t === '.') {
            const coll = toks[j - 2]?.t;
            const isSplit = toks[j - 2]?.t === ')' && toks[matchOpen(toks, j - 2) - 1]?.t === 'split';
            if ((isIdent(coll) && (isPathName(coll) || pathNames.has(coll))) || isSplit) {
                pathEvidence = true;
                // Callback parameters: `forEach((k) =>`, `reduce((o, k) =>`.
                let k = j + 2;
                if (toks[k]?.t === 'function')
                    k++;
                if (toks[k]?.t === '(') {
                    const c = matchClose(toks, k);
                    for (const n of paramNames(toks, k, c))
                        pathNames.add(n);
                }
                else if (isIdent(toks[k]?.t)) {
                    pathNames.add(toks[k].t);
                }
            }
        }
    }
    if (!hasLoop || !pathEvidence)
        return [];
    // Names derived from a path name: `const p = parts[i]`, `const last = parts.pop()`.
    for (let j = fn.open + 1; j < fn.close; j++) {
        if ((toks[j].t === 'const' || toks[j].t === 'let' || toks[j].t === 'var') && isIdent(toks[j + 1]?.t) && toks[j + 2]?.t === '=' &&
            pathNames.has(toks[j + 3]?.t ?? '') && (toks[j + 4]?.t === '[' || toks[j + 4]?.t === '.')) {
            pathNames.add(toks[j + 1].t);
        }
    }
    // Cursors: reassigned along the path (`x = x[k]`, `x = x[k] || …`), or the
    // accumulator of a `reduce((x, k) => …)` callback.
    const cursors = new Set();
    for (let j = fn.open + 1; j < fn.close; j++) {
        const x = toks[j].t;
        if (x === 'reduce' && toks[j - 1]?.t === '.' && toks[j + 1]?.t === '(' && toks[j + 2]?.t === '(' && isIdent(toks[j + 3]?.t)) {
            cursors.add(toks[j + 3].t);
        }
        if (!isIdent(x) || toks[j - 1]?.t === '.')
            continue;
        if (toks[j + 1]?.t === '=' && toks[j + 2]?.t === x && toks[j + 3]?.t === '[')
            cursors.add(x);
    }
    const out = [];
    for (const x of cursors) {
        // A computed write through the cursor whose key comes from the path: `x[k] = …`.
        for (let j = fn.open + 1; j < fn.close; j++) {
            if (toks[j].t !== x || toks[j - 1]?.t === '.' || toks[j + 1]?.t !== '[')
                continue;
            const c = matchClose(toks, j + 1);
            if (c < 0 || !isAssign(toks[c + 1]?.t))
                continue;
            let key = null;
            for (let k = j + 2; k < c; k++)
                if (pathNames.has(toks[k].t)) {
                    key = toks[k].t;
                    break;
                }
            if (!key)
                continue;
            out.push({ pos: toks[j].pos, target: x, key });
            break;
        }
    }
    return out;
}
/**
 * Request input read as a member chain: `req.body`, `req.query`,
 * `req.params` (also on `request`), with or without a member after it.
 */
const REQUEST_CHAIN = /^(?:req|request)\.(?:body|query|params)(?:\.|$)/;
function requestKeys(chain) {
    if (/^(?:req|request)\.params(?:\.|$)/.test(chain))
        return 'route';
    if (/^(?:req|request)\.query(?:\.|$)/.test(chain))
        return 'parser';
    return undefined;
}
/**
 * Browser input read as a member chain: the page URL (`location.search`,
 * `.hash`, `.href`, `.pathname`, with or without `window.` / `document.`),
 * `document.URL` / `documentURI` / `baseURI` and the referrer.
 */
const BROWSER_CHAIN = /^(?:(?:window|document|self|globalThis|top|parent)\.)?location\.(?:search|hash|href|pathname)(?:\.|$)|^(?:window\.)?document\.(?:URL|documentURI|baseURI|referrer)(?:\.|$)/;
/**
 * Calls whose result still carries the input they are given: string slicing
 * and decoding, `JSON.parse`, `URLSearchParams` / `URL` and their getters,
 * key and entry lists, and `structuredClone` (it keeps an own `__proto__`
 * key). Any other call (`sanitizeKey(k)`, `lookup(k)`, a `replace` that may
 * strip the underscores) ends the input, and so does a method of an object
 * that is not itself input (`cache.get(k)` reads what the program stored).
 */
const CARRIER_CALLS = new Set([
    'get', 'getAll', 'slice', 'substring', 'substr', 'split', 'trim', 'trimStart', 'trimEnd', 'toLowerCase',
    'toUpperCase', 'at', 'pop', 'shift', 'concat', 'decodeURIComponent', 'decodeURI',
    'parse', 'String', 'atob', 'URLSearchParams', 'URL', 'fromEntries', 'entries', 'values', 'keys', 'from',
    'structuredClone',
]);
/** Receivers whose methods are plain functions of their arguments (`JSON.parse(x)`, `Object.keys(x)`). */
const NAMESPACE_RECEIVERS = new Set(['JSON', 'Object', 'Array', 'String', 'window', 'globalThis', 'self']);
function chainKind(text, scope) {
    if (BROWSER_CHAIN.test(text))
        return 'browser';
    if (REQUEST_CHAIN.test(text))
        return 'request';
    const dot = text.indexOf('.');
    if (dot > 0 && text.startsWith('data', dot + 1) && scope.messageParams.has(text.slice(0, dot)) &&
        (text.length === dot + 5 || text[dot + 5] === '.'))
        return 'browser';
    return null;
}
/**
 * Does `[from, to)` carry untrusted input, and from where? It must read input
 * (a request or browser chain, or a bound name) and call nothing but carrier
 * functions; a lookup in another object (`TABLE[k]`) reads what the program
 * wrote, so its key does not count, and a function literal is not a value
 * read. The first input read in the range is the origin.
 */
function carriedInput(toks, from, to, scope, lines) {
    let origin = null;
    /** Whose keys each input read in the range carries. */
    const keyKinds = [];
    for (let j = from; j < to; j++) {
        const t = toks[j].t;
        if (t === 'function' || t === '=>' || t === 'class')
            return null;
        if (t === '[') {
            const before = chainBefore(toks, j);
            const root = before?.split('.')[0] ?? '';
            if (!before || !(scope.names.has(root) || chainKind(before, scope))) {
                const c = matchClose(toks, j);
                if (c > j)
                    j = c;
            }
            continue;
        }
        if (!isIdent(t))
            continue;
        const afterDot = toks[j - 1]?.t === '.' || toks[j - 1]?.t === '?.';
        if (toks[j + 1]?.t === '(') {
            if (!CARRIER_CALLS.has(t))
                return null;
            // A method carries input only from an input receiver; a call result (`).split(`) was checked already.
            const receiver = afterDot ? chainBefore(toks, j - 1) : null;
            if (receiver && !NAMESPACE_RECEIVERS.has(receiver) && !scope.names.has(receiver.split('.')[0]) &&
                !chainKind(receiver, scope))
                return null;
        }
        if (afterDot)
            continue;
        const named = scope.names.get(t);
        if (named) {
            origin ??= named;
            keyKinds.push(named.keys);
            continue;
        }
        const c = chainAt(toks, j);
        const kind = c ? chainKind(c.text, scope) : null;
        if (!kind || !c)
            continue;
        const keys = kind === 'request' ? requestKeys(c.text) : undefined;
        origin ??= { kind, line: lines[j], via: [], ...(keys ? { keys } : {}) };
        keyKinds.push(keys);
    }
    if (!origin)
        return null;
    // The keys of the whole value: the sender's when any input in it carries the
    // sender's (`{ ...req.params, ...req.body }`), or when it goes through
    // `JSON.parse` (`JSON.parse(req.query.data)`).
    let keys = keyKinds.includes(undefined) ? undefined : keyKinds.includes('parser') ? 'parser' : 'route';
    for (let j = from; keys !== undefined && j + 3 < to; j++) {
        if (toks[j].t === 'JSON' && toks[j + 1].t === '.' && toks[j + 2].t === 'parse' && toks[j + 3].t === '(')
            keys = undefined;
    }
    if (keys === origin.keys)
        return origin;
    return { kind: origin.kind, line: origin.line, via: origin.via, ...(keys ? { keys } : {}) };
}
/** End (exclusive) of the expression starting at `start`: `;`, `,` or an unmatched closer at depth 0, or a new statement line. */
function expressionEnd(toks, start, limit, lines) {
    let depth = 0;
    for (let j = start; j < limit; j++) {
        const t = toks[j].t;
        if (t === '(' || t === '[' || t === '{')
            depth++;
        else if (t === ')' || t === ']' || t === '}') {
            if (depth === 0)
                return j;
            depth--;
        }
        else if (depth === 0 && (t === ';' || t === ','))
            return j;
        else if (depth === 0 && j > start && lines[j] !== lines[j - 1]) {
            const prev = toks[j - 1].t;
            const continues = t === '.' || t === '?.' || t === '?' || t === ':' || t === '||' || t === '&&' || t === '??' ||
                t === '+' || t === '(' || t === '[' || prev === '=' || prev === '(' || prev === ',' || prev === '+' ||
                prev === '||' || prev === '&&' || prev === '??' || prev === '?' || prev === ':' || prev === '=>';
            if (!continues)
                return j;
        }
    }
    return limit;
}
/** The names a declaration pattern at `[open, close]` (`{ a, b: c }` or `[a, b]`) binds. */
function patternNames(toks, open, close) {
    const out = [];
    let depth = 0;
    for (let k = open + 1; k < close; k++) {
        const s = toks[k].t;
        if (s === '{' || s === '[' || s === '(')
            depth++;
        else if (s === '}' || s === ']' || s === ')')
            depth--;
        else if (depth === 0 && isIdent(s) && toks[k + 1]?.t !== ':' && toks[k - 1]?.t !== '=' && toks[k - 1]?.t !== '.')
            out.push(s);
    }
    return out;
}
/** Index of the `=` after a declared name at `k`, skipping a TypeScript type annotation (`x: T = …`); -1 when there is none. */
function declarationEquals(toks, k, to) {
    let e = k + 1;
    if (toks[e]?.t === ':') {
        let depth = 0;
        for (e = k + 2; e < to; e++) {
            const s = toks[e].t;
            if (s === '(' || s === '[' || s === '{')
                depth++;
            else if (s === ')' || s === ']' || s === '}') {
                if (depth === 0)
                    return -1;
                depth--;
            }
            else if (depth === 0 && (s === '=' || s === ';'))
                break;
        }
    }
    return toks[e]?.t === '=' ? e : -1;
}
/**
 * Fill `scope.names` with the names bound to untrusted input in `[from, to)`
 * (`const p = new URLSearchParams(location.search)`, `const k = p.get('k')`,
 * `const { a, b } = req.body`, `const obj = JSON.parse(req.body.meta)`,
 * `[a, b] = location.hash.split('/')`), each with where its value is read.
 * A name bound again to anything else leaves the set. `skip` masks token
 * ranges that belong to another scope.
 */
function bindInputNames(toks, from, to, lines, scope, skip) {
    for (let pass = 0; pass < 2; pass++) {
        for (let j = from; j < to; j++) {
            if (skip?.(j))
                continue;
            const t = toks[j].t;
            let names = [];
            let rhs = -1;
            if (t === 'const' || t === 'let' || t === 'var') {
                const k = j + 1;
                if ((toks[k]?.t === '{' || toks[k]?.t === '[') && toks[matchClose(toks, k) + 1]?.t === '=') {
                    const c = matchClose(toks, k);
                    names = patternNames(toks, k, c);
                    rhs = c + 2;
                }
                else if (isIdent(toks[k]?.t)) {
                    const e = declarationEquals(toks, k, to);
                    if (e > 0) {
                        names = [toks[k].t];
                        rhs = e + 1;
                    }
                }
            }
            else if (isIdent(t) && toks[j + 1]?.t === '=' && toks[j - 1]?.t !== '.' && toks[j - 1]?.t !== '?.') {
                names = [t];
                rhs = j + 2;
            }
            if (rhs < 0 || names.length === 0)
                continue;
            const end = expressionEnd(toks, rhs, to, lines);
            // The last binding in the scope decides: `k = normalizeKey(k)` ends the input.
            const origin = carriedInput(toks, rhs, end, scope, lines);
            const line = lines[j];
            for (const n of names) {
                if (!origin) {
                    scope.names.delete(n);
                    continue;
                }
                const seenHere = origin.line === line || origin.via.some((v) => v.line === line);
                scope.names.set(n, {
                    kind: origin.kind, line: origin.line, via: seenHere ? origin.via : [...origin.via, { line, name: n }],
                    ...(origin.keys ? { keys: origin.keys } : {}),
                });
            }
        }
    }
}
const WINDOW_NAMES = new Set(['window', 'self', 'globalThis', 'top', 'parent']);
/** Cheap pre-checks: a browser chain root in the code (strings masked), or a `message` event name. */
const BROWSER_INPUT_HINT = /\blocation\b|\bdocument\s*\.\s*(?:URL|documentURI|baseURI|referrer)\b/;
const MESSAGE_EVENT_HINT = /\bonmessage\b|['"`]message['"`]/;
/** Does the token stream read `req.body` / `.query` / `.params` (or `request.…`) anywhere? */
function readsRequest(toks) {
    for (let j = 0; j + 2 < toks.length; j++) {
        const t = toks[j].t;
        if ((t === 'req' || t === 'request') && toks[j + 1].t === '.' && REQUEST_CHAIN.test(`${t}.${toks[j + 2].t}`))
            return true;
    }
    return false;
}
/** First parameter of every function that handles a `message` event (`addEventListener('message', fn)`, `onmessage = fn`). */
function messageHandlerParams(toks, code, fns) {
    const out = new Map();
    const firstFnAfter = (k, limit) => {
        let best;
        for (const f of fns)
            if (f.open > k && f.open < limit && (!best || f.open < best.open))
                best = f;
        return best;
    };
    for (let j = 0; j < toks.length; j++) {
        const t = toks[j].t;
        let fn;
        // Only the window's own `message` event: a WebSocket or worker port carries the app's own data.
        const onWindow = toks[j - 1]?.t !== '.' || WINDOW_NAMES.has(toks[j - 2]?.t ?? '');
        if (!onWindow)
            continue;
        if (t === 'addEventListener' && toks[j + 1]?.t === '(' && toks[j + 2]?.t === '"' && toks[j + 3]?.t === ',') {
            const lit = code.slice(toks[j + 2].pos + 1, toks[j + 2].pos + 8);
            if (lit !== 'message' || !/^['"`]/.test(code[toks[j + 2].pos + 8] ?? ''))
                continue;
            const close = matchClose(toks, j + 1);
            const arg = toks[j + 4];
            if (arg && isIdent(arg.t) && (toks[j + 5]?.t === ')' || toks[j + 5]?.t === ','))
                fn = fns.find((f) => f.name === arg.t);
            else
                fn = firstFnAfter(j + 3, close < 0 ? toks.length : close);
        }
        else if (t === 'onmessage' && toks[j + 1]?.t === '=') {
            const end = toks.findIndex((x, k) => k > j + 1 && (x.t === ';' || x.t === '}'));
            fn = firstFnAfter(j + 1, end < 0 ? toks.length : end + 1);
        }
        if (fn && fn.params.length > 0)
            out.set(fn, fn.params[0]);
    }
    return out;
}
/**
 * Shapes 3 and 4: `obj[a][b] = …` with both keys from the request (shape 3)
 * or from browser input (shape 4), written directly or through an alias of
 * `obj[a]` (`const bucket = obj[a] || (obj[a] = {}); bucket[b] = …`), and
 * `obj[a].prop = …` / `bucket.prop = …` with the first key from that input:
 * with `a === '__proto__'`, `obj[a]` is `Object.prototype` and `prop` lands
 * on every object.
 */
function nestedKeyWrites(toks, fn, lines, scope, skip) {
    const keyAt = (open, close) => {
        if (close <= open + 1)
            return null;
        const origin = carriedInput(toks, open + 1, close, scope, lines);
        return origin ? { text: toks.slice(open + 1, close).map((x) => x.t).join('').replace(/"/g, '…'), origin } : null;
    };
    const out = [];
    const push = (pos, target, k1, k2, extra) => {
        const browser = k1.origin.kind === 'browser' || k2?.origin.kind === 'browser';
        out.push({
            pos, target, key: k2 ? `${k1.text}, ${k2.text}` : k1.text, shape: browser ? 'browser-keys' : 'request-keys',
            origin: k1.origin, ...extra,
        });
    };
    /** `alias → (target, first key, binding line)` for `const alias = target[k1] …`. */
    const aliases = new Map();
    for (let j = fn.open + 1; j < fn.close; j++) {
        if (skip?.(j))
            continue;
        if ((toks[j].t === 'const' || toks[j].t === 'let' || toks[j].t === 'var') && isIdent(toks[j + 1]?.t)) {
            const e = declarationEquals(toks, j + 1, fn.close);
            if (e < 0)
                continue;
            let k = e + 1;
            if (toks[k]?.t === '(')
                k++;
            const c = chainAt(toks, k);
            if (c && toks[c.end]?.t === '[') {
                const close = matchClose(toks, c.end);
                const after = toks[close + 1]?.t;
                const key = close > 0 ? keyAt(c.end, close) : null;
                if (key && after !== '.' && after !== '?.' && after !== '[' && after !== '(') {
                    aliases.set(toks[j + 1].t, { target: c.text, key, line: lines[j] });
                }
            }
            continue;
        }
        if (toks[j - 1]?.t === '.' || toks[j - 1]?.t === '?.')
            continue;
        const c = chainAt(toks, j);
        if (!c)
            continue;
        if (toks[c.end]?.t !== '[') {
            // `alias.prop = …` through an alias of `obj[a]`.
            const dot = c.text.indexOf('.');
            if (dot > 0 && c.text.indexOf('.', dot + 1) < 0 && isAssign(toks[c.end]?.t)) {
                const alias = aliases.get(c.text.slice(0, dot));
                if (alias) {
                    push(toks[j].pos, alias.target, alias.key, null, {
                        prop: c.text.slice(dot + 1), alias: { name: c.text.slice(0, dot), line: alias.line },
                    });
                }
            }
            continue;
        }
        const c1 = matchClose(toks, c.end);
        if (c1 < 0)
            continue;
        const alias = aliases.get(c.text);
        if (alias && isAssign(toks[c1 + 1]?.t)) {
            const k2 = keyAt(c.end, c1);
            if (k2)
                push(toks[j].pos, alias.target, alias.key, k2, { alias: { name: c.text, line: alias.line } });
            continue;
        }
        if (toks[c1 + 1]?.t === '.' && isIdent(toks[c1 + 2]?.t) && isAssign(toks[c1 + 3]?.t)) {
            // `obj[a].prop = …`
            const k1 = keyAt(c.end, c1);
            if (k1)
                push(toks[j].pos, c.text, k1, null, { prop: toks[c1 + 2].t });
            continue;
        }
        if (toks[c1 + 1]?.t !== '[')
            continue;
        const c2 = matchClose(toks, c1 + 1);
        if (c2 < 0 || !isAssign(toks[c2 + 1]?.t))
            continue;
        const k1 = keyAt(c.end, c1);
        const k2 = k1 ? keyAt(c1 + 1, c2) : null;
        if (k1 && k2)
            push(toks[j].pos, c.text, k1, k2, {});
    }
    return out;
}
/**
 * Every same-file call to the merge function `name`, outside its own body,
 * that passes request or browser input as the object it copies from
 * (argument `sourceIndex`; any argument when that is not a parameter), with
 * where that input is read. A function declared later in the file counts
 * (declarations are hoisted).
 */
function mergeInputCalls(toks, name, own, sourceIndex, scopeAt, lines) {
    const out = [];
    for (let j = 0; j < toks.length; j++) {
        if (toks[j].t !== name || toks[j + 1]?.t !== '(' || (j >= own.open && j <= own.close))
            continue;
        const prev = toks[j - 1]?.t;
        if (prev === 'function' || (prev === '.' && toks[j - 2]?.t !== 'this'))
            continue;
        const close = matchClose(toks, j + 1);
        // A declaration (`merge(a, b) {`, `merge(a: T): T {`) is not a call.
        if (close < 0 || toks[close + 1]?.t === '{' || toks[close + 1]?.t === ':')
            continue;
        if (out.some((o) => o.line === lines[j]))
            continue;
        const scope = scopeAt(j);
        let argStart = j + 2;
        let argIndex = 0;
        let depth = 0;
        for (let k = j + 2; k <= close; k++) {
            const t = toks[k].t;
            if (t === '(' || t === '[' || t === '{')
                depth++;
            else if ((t === ')' || t === ']' || t === '}') && k < close)
                depth--;
            if (k === close || (depth === 0 && t === ',')) {
                const wanted = sourceIndex < 0 || argIndex === sourceIndex;
                argIndex++;
                const origin = wanted && k > argStart ? carriedInput(toks, argStart, k, scope, lines) : null;
                // Route parameters: the route's own names as keys.
                if (origin && origin.keys !== 'route') {
                    out.push({ line: lines[j], origin });
                    break;
                }
                argStart = k + 1;
            }
        }
    }
    return out;
}
const INPUT_WORDS = { browser: 'browser input', request: 'request input' };
const QUERY_PARSER_NOTE = ' The input is the parsed query string: Express\'s query parsers do not produce a `__proto__` or `constructor` ' +
    'key (`qs` drops them; the simple parser yields strings and arrays), so this needs a custom parser to be exploitable.';
/** Steps for the bindings an origin passes through, then `extra`, without the source's or the finding's own line. */
function traceSteps(origin, extra, findingLine) {
    const steps = [];
    for (const v of origin.via)
        steps.push({ line: v.line, note: `\`${v.name}\` holds the ${INPUT_WORDS[origin.kind]}` });
    steps.push(...extra);
    const out = [];
    for (const s of steps) {
        if (s.line === origin.line || s.line === findingLine || out.some((o) => o.line === s.line))
            continue;
        out.push(s);
    }
    return out;
}
export function detectPrototypePollution(code) {
    if (code.length > MAX_CODE_LENGTH)
        return [];
    const masked = maskLiterals(code);
    const toks = tokenize(masked);
    const fns = findFunctions(toks);
    const fileNullProto = nullProtoNames(toks, 0, toks.length);
    const hits = [];
    const seen = new Set();
    // 1-based line of every token.
    const lines = new Array(toks.length);
    {
        let line = 1;
        let at = 0;
        for (let j = 0; j < toks.length; j++) {
            for (; at < toks[j].pos; at++)
                if (code.charCodeAt(at) === 10)
                    line++;
            lines[j] = line;
        }
    }
    // Untrusted input: names bound at the top level are visible in every
    // function; a function adds its own bindings and the `message` event it
    // handles. A file that names no request or browser input skips all of it.
    const untrusted = BROWSER_INPUT_HINT.test(masked) || MESSAGE_EVENT_HINT.test(code) || readsRequest(toks);
    const inFunction = new Uint8Array(untrusted ? toks.length : 0);
    if (untrusted)
        for (const fn of fns)
            for (let j = fn.open; j <= fn.close; j++)
                inFunction[j] = 1;
    const topLevel = { names: new Map(), messageParams: new Set() };
    const scopes = new Map();
    if (untrusted) {
        bindInputNames(toks, 0, toks.length, lines, topLevel, (j) => inFunction[j] === 1);
        const handlers = messageHandlerParams(toks, code, fns);
        for (const fn of fns) {
            const scope = { names: new Map(topLevel.names), messageParams: new Set() };
            for (const [h, p] of handlers)
                if (h.open <= fn.open && fn.close <= h.close)
                    scope.messageParams.add(p);
            bindInputNames(toks, fn.open + 1, fn.close, lines, scope);
            scopes.set(fn, scope);
        }
    }
    else {
        for (const fn of fns)
            scopes.set(fn, topLevel);
    }
    const scopeAt = (j) => {
        let best;
        for (const fn of fns)
            if (fn.open < j && j < fn.close && (!best || fn.open > best.open))
                best = fn;
        return best ? scopes.get(best) : topLevel;
    };
    // The top level is one more scope; a write inside a function belongs to that function.
    const top = { name: null, open: -1, close: toks.length, params: [] };
    for (const fn of untrusted ? [...fns, top] : fns) {
        const isTop = fn === top;
        const base = isTop ? 0 : toks[fn.open].pos;
        const raw = isTop ? code : code.slice(base, toks[fn.close].pos + 1);
        const found = [];
        if (!isTop) {
            for (const h of recursiveMerge(toks, fn))
                found.push({ ...h, shape: 'recursive-merge' });
            for (const h of setByPath(toks, raw, base, fn))
                found.push({ ...h, shape: 'set-by-path' });
        }
        const scope = isTop ? topLevel : scopes.get(fn);
        for (const h of nestedKeyWrites(toks, fn, lines, scope, isTop ? (j) => inFunction[j] === 1 : undefined))
            found.push(h);
        if (found.length === 0)
            continue;
        const keys = new Set();
        for (const h of found) {
            for (const k of h.key.split(', ')) {
                // A key may be an expression (`state.section`, `req.body.k`); a check on any name in it counts.
                if (h.shape === 'browser-keys' || h.shape === 'request-keys') {
                    for (const part of k.split(/[^\w$]+/))
                        if (part)
                            keys.add(part);
                }
                else
                    keys.add(k);
            }
        }
        const targets = new Set();
        for (const h of found) {
            targets.add(h.target.split('.')[0]);
            if ((h.shape === 'browser-keys' || h.shape === 'request-keys') && h.alias)
                targets.add(h.alias.name);
        }
        if (hasGuard(code, toks, Math.max(0, fn.open), Math.min(toks.length, fn.close), keys, targets))
            continue;
        const nullProto = isTop ? fileNullProto : nullProtoNames(toks, fn.open, fn.close);
        for (const h of found) {
            const root = h.target.split('.')[0];
            if (nullProto.has(root) || fileNullProto.has(root))
                continue;
            const line = lineOf(code, h.pos);
            if (h.shape === 'recursive-merge' && fn.name) {
                // Called with untrusted input: each such call is the finding, the write a step.
                const calls = mergeInputCalls(toks, fn.name, fn, fn.params.indexOf(h.source), scopeAt, lines);
                for (const call of calls) {
                    if (seen.has(call.line))
                        continue;
                    seen.add(call.line);
                    hits.push({
                        line: call.line, shape: h.shape, target: h.target, key: h.key, fn: fn.name, inputLine: call.line,
                        writeLine: line, input: call.origin.kind, sourceLine: call.origin.line,
                        ...(call.origin.keys === 'parser' ? { speculative: true } : {}),
                        steps: traceSteps(call.origin, [{
                                line, note: `\`${fn.name}\` writes each key of the input into \`${h.target}[${h.key}]\` and recurses into it`,
                            }], call.line),
                    });
                }
                if (calls.length > 0)
                    continue;
            }
            if (seen.has(line))
                continue;
            seen.add(line);
            const hit = { line, shape: h.shape, target: h.target, key: h.key, fn: fn.name };
            if (h.shape === 'request-keys' || h.shape === 'browser-keys') {
                if (h.prop !== undefined)
                    hit.prop = h.prop;
                if (h.alias)
                    hit.alias = h.alias.name;
                hit.input = h.origin.kind;
                hit.sourceLine = h.origin.line;
                const words = INPUT_WORDS[h.origin.kind];
                hit.steps = traceSteps(h.origin, h.alias ? [{
                        line: h.alias.line,
                        note: `\`${h.alias.name}\` is \`${h.target}[…]\` with a key from ${words}: \`Object.prototype\` for the key \`__proto__\``,
                    }] : [], line);
            }
            hits.push(hit);
        }
    }
    return hits.sort((a, b) => a.line - b.line);
}
/** `` `slot` is `flags[…]` `` / `` `flags[…]` `` — how the message names the object written through. */
function writtenThrough(h) {
    return h.alias ? `\`${h.alias}\` (\`${h.target}[…]\`)` : `\`${h.target}[…]\``;
}
function keyWriteMessage(h, words) {
    if (h.prop !== undefined) {
        return `${writtenThrough(h)} is reached with a key from ${words} (${h.key}) and \`${h.prop}\` is written on it: ` +
            `with \`__proto__\` as the key that object is \`Object.prototype\`, so every object gets \`${h.prop}\`.`;
    }
    return `\`${h.target}[…][…]\` is written with keys from ${words} (${h.key}): \`__proto__\` as the first key ` +
        'writes the second key into `Object.prototype`.';
}
const MESSAGES = {
    'recursive-merge': (h) => h.inputLine !== undefined
        ? `Recursive merge${h.fn ? ` \`${h.fn}\`` : ''} is called with ${INPUT_WORDS[h.input ?? 'request']} as the object ` +
            `it copies from, and copies every key into \`${h.target}\` (line ${h.writeLine ?? h.line}) without rejecting ` +
            '`__proto__`, `constructor` or `prototype`: a `__proto__` key in the input (for example from `JSON.parse`) ' +
            'writes into `Object.prototype`.'
        : `Recursive merge${h.fn ? ` \`${h.fn}\`` : ''} copies every key into \`${h.target}\` without rejecting ` +
            '`__proto__`, `constructor` or `prototype`: a source object with a `__proto__` key (for example from ' +
            '`JSON.parse`) writes into `Object.prototype`.',
    'set-by-path': (h) => `Set-by-path${h.fn ? ` \`${h.fn}\`` : ''} walks \`${h.target}\` along a key path without rejecting ` +
        '`__proto__`, `constructor` or `prototype`: a path such as `__proto__.isAdmin` writes into `Object.prototype`.',
    'request-keys': (h) => keyWriteMessage(h, 'the request'),
    'browser-keys': (h) => keyWriteMessage(h, 'browser input'),
};
/** The keys come from the request or browser input, or the merge is called with it. */
function isUntrustedInput(h) {
    return h.shape === 'request-keys' || h.shape === 'browser-keys' || h.inputLine !== undefined;
}
export class PrototypePollutionPass {
    name = 'prototype-pollution';
    category = 'security';
    run(ctx) {
        const { language } = ctx;
        if (language !== 'javascript' && language !== 'typescript')
            return { findings: [] };
        const file = ctx.graph.ir.meta.file;
        const findings = detectPrototypePollution(ctx.code);
        for (const h of findings) {
            ctx.addFinding({
                id: `${this.name}-${file}-${h.line}`,
                pass: this.name,
                category: this.category,
                rule_id: this.name,
                cwe: 'CWE-1321',
                severity: isUntrustedInput(h) ? 'high' : 'medium',
                level: isUntrustedInput(h) ? 'error' : 'warning',
                // A merge of `req.query`: only with `includeSpeculative`.
                ...(h.speculative ? { confidence: 'medium' } : {}),
                message: MESSAGES[h.shape](h) + (h.speculative ? QUERY_PARSER_NOTE : ''),
                file,
                line: h.line,
                fix: 'Skip the keys `__proto__`, `constructor` and `prototype` before writing, or write into an object made ' +
                    'with `Object.create(null)` or a `Map`.',
                ...(h.sourceLine !== undefined ? { source: { file, line: h.sourceLine } } : {}),
                ...(h.steps && h.steps.length > 0 ? { steps: h.steps.map((s) => ({ file, line: s.line, note: s.note })) } : {}),
                evidence: {
                    shape: h.shape, target: h.target, key: h.key,
                    ...(h.fn ? { function: h.fn } : {}),
                    ...(h.prop !== undefined ? { property: h.prop } : {}),
                    ...(h.inputLine !== undefined ? { inputLine: h.inputLine } : {}),
                    ...(h.writeLine !== undefined ? { writeLine: h.writeLine } : {}),
                },
            });
        }
        return { findings };
    }
}
//# sourceMappingURL=prototype-pollution-pass.js.map