/**
 * What a flow into a JSX URL attribute (`<a href={x}>`, `<iframe src={x}>`)
 * carries, read from the text of the function that renders it. Used by
 * `jsx-url-attribute-gate.ts`.
 *
 *  - The names that hold the value: the attribute expression's own names,
 *    the variables the value was assigned to on its way there, and any name
 *    later bound from one of them (`const u = new URL(next)`). A URL check
 *    counts only when it tests one of these names.
 *  - Whether the value is the page's own URL or path, or the referrer, read
 *    whole. A `javascript:` URL in `href` / `src` runs only when the attacker
 *    chooses the whole value: the page's own address is an `http(s)` URL the
 *    browser already loaded, a path starts with `/`, and the referrer is an
 *    `http(s)` URL or empty (Fetch: a referrer is never a local or script
 *    URL). Part of one cut out (`location.href.split('next=')[1]`, a path
 *    segment) is chosen by the attacker and still counts.
 */
import { pinsScheme } from './cross-service/html-context.js';
/**
 * Whether an attribute value expression starts with fixed text that fixes
 * its scheme: a string literal joined with `+` (`'mailto:' + user.email`,
 * `'https://example.com/u/' + id`, `'/items/' + id`) or a template literal's
 * leading text (`` `tel:${phone}` ``). The value then cannot be a
 * `javascript:` URL, whatever follows. `pinsScheme` is the same test the HTML
 * context rules apply to a fixed attribute prefix.
 */
export function fixesUrlScheme(expr) {
    let e = expr.trim();
    while (e.startsWith('(') && closeOf(e, 0) === e.length)
        e = e.slice(1, -1).trim();
    const q = e[0];
    if (q === "'" || q === '"') {
        let i = 1;
        let value = '';
        for (; i < e.length && e[i] !== q; i++) {
            if (e[i] === '\\') {
                value += e[i + 1] ?? '';
                i++;
                continue;
            }
            value += e[i];
        }
        return i < e.length && /^\s*\+/.test(e.slice(i + 1)) && pinsScheme(value);
    }
    if (q === '`') {
        const sub = e.indexOf('${');
        const end = e.indexOf('`', 1);
        if (sub < 0 || (end >= 0 && end < sub))
            return false;
        return pinsScheme(e.slice(1, sub).replace(/\\(.)/g, '$1'));
    }
    return false;
}
/** A read of the page's own URL or path, or of the referrer, as a whole. */
const PAGE_URL_READ = new RegExp([
    String.raw `\blocation\s*\.\s*(?:href|pathname|origin|host|hostname)(?![\w$])`,
    String.raw `\blocation\s*\.\s*toString\s*\(\s*\)`,
    String.raw `\bdocument\s*\.\s*(?:URL|documentURI|baseURI|referrer)(?![\w$])`,
    // Next.js `usePathname()`; React Router `useLocation().pathname`.
    String.raw `\busePathname\s*\(\s*\)`,
    String.raw `\buseLocation\s*\(\s*\)\s*\.\s*pathname(?![\w$])`,
    String.raw `\{\s*pathname\s*\}\s*=\s*useLocation\s*\(`,
].join('|'));
/** A read of a part of the URL the attacker writes: the query string, the hash, a parsed parameter. */
const ATTACKER_PART = /\blocation\s*\.\s*(?:search|hash)(?![\w$])|\bURLSearchParams\b|\.\s*searchParams(?![\w$])|\buse(?:Search)?Params\s*\(/;
/** An operation that cuts a part out of a string or URL. */
const CUTS_PART = /\.\s*(?:split|slice|substring|substr|match|matchAll|replace|replaceAll|at|exec)\s*\(|\.\s*(?:searchParams|search|hash)(?![\w$])|\bURLSearchParams\b/;
/** Names that never hold the flowing value: globals a check is often written on. */
const NOT_HOLDERS = new Set([
    'window', 'document', 'location', 'globalThis', 'self', 'top', 'parent', 'history', 'navigator',
    'true', 'false', 'null', 'undefined', 'this', 'new', 'typeof', 'void', 'await', 'return', 'in', 'of',
    'instanceof', 'const', 'let', 'var', 'String', 'Number', 'Boolean', 'JSON', 'Object', 'Array', 'Math',
    'encodeURI', 'encodeURIComponent', 'decodeURI', 'decodeURIComponent', 'URL',
]);
const IDENT = /[A-Za-z_$][\w$]*/g;
/** `text` with string contents blanked; a template literal keeps its `${…}` expressions. */
function withoutStrings(text) {
    let out = '';
    for (let i = 0; i < text.length; i++) {
        const q = text[i];
        if (q !== '"' && q !== "'" && q !== '`') {
            out += q;
            continue;
        }
        out += ' ';
        for (i++; i < text.length && text[i] !== q; i++) {
            if (text[i] === '\\') {
                i++;
                continue;
            }
            if (q === '`' && text[i] === '$' && text[i + 1] === '{') {
                const close = closeOf(text, i + 1);
                out += ' ' + withoutStrings(text.slice(i + 2, close - 1)) + ' ';
                i = close - 1;
            }
        }
        out += ' ';
    }
    return out;
}
/** Root identifiers of an expression that are not called: not after a `.`, not inside a string, not `f(`. */
function rootNames(expr) {
    const text = withoutStrings(expr);
    const out = [];
    for (const m of text.matchAll(IDENT)) {
        const at = m.index ?? 0;
        if (/\.\s*$/.test(text.slice(Math.max(0, at - 3), at)))
            continue;
        if (/^\s*\(/.test(text.slice(at + m[0].length)))
            continue;
        if (!NOT_HOLDERS.has(m[0]) && !out.includes(m[0]))
            out.push(m[0]);
    }
    return out;
}
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Whether `text` names `name` as a whole identifier (`next`, not `nextPage` or `a.next`). */
export function mentions(text, name) {
    return new RegExp(String.raw `(?<![\w$.])${escapeRe(name)}(?![\w$])`).test(text);
}
/** The binding `name` gets on `line`: `const name = …`, `let { name } = …`, `name = …`; the right-hand side, or null. */
function boundOn(line, name) {
    const n = escapeRe(name);
    const decl = new RegExp(String.raw `\b(?:const|let|var)\s+${n}\s*(?::[^=;]+)?=(?![=>])(.*)$`).exec(line);
    if (decl)
        return decl[1];
    const pattern = new RegExp(String.raw `\b(?:const|let|var)\s*[{[]([^=]*)[}\]]\s*=(?![=>])(.*)$`).exec(line);
    if (pattern && mentions(pattern[1], name))
        return pattern[2];
    const assign = new RegExp(String.raw `(?<![\w$.])${n}\s*=(?![=>])(.*)$`).exec(line);
    return assign ? assign[1] : null;
}
/** Names a line binds: `const a = …`, `const { a, b: c } = …`, `a = …`. */
function namesBoundOn(line) {
    const decl = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=(?![=>])(.*)$/.exec(line);
    if (decl)
        return { names: [decl[1]], rhs: decl[2] };
    const pattern = /\b(?:const|let|var)\s*[{[]([^=]*)[}\]]\s*=(?![=>])(.*)$/.exec(line);
    if (pattern) {
        const names = pattern[1].split(',').map((p) => {
            const local = p.split(':').pop() ?? '';
            const eq = local.indexOf('=');
            return (eq >= 0 ? local.slice(0, eq) : local).trim();
        })
            .filter((p) => /^[A-Za-z_$][\w$]*$/.test(p));
        return { names, rhs: pattern[2] };
    }
    const assign = /^\s*([A-Za-z_$][\w$]*)\s*=(?![=>])(.*)$/.exec(line);
    return assign ? { names: [assign[1]], rhs: assign[2] } : null;
}
/**
 * A right-hand side that is the value itself under another name: `h`,
 * `h.trim()`, `String(h)`, `decodeURIComponent(h)`, `new URL(h, base)`.
 */
function sameValue(rhs, holder) {
    const h = escapeRe(holder);
    return new RegExp(String.raw `^\s*(?:new\s+URL\s*\(\s*|(?:String|decodeURI|decodeURIComponent)\s*\(\s*)?${h}` +
        String.raw `(?:\s*\.\s*(?:trim|trimStart|trimEnd|toLowerCase|toUpperCase|toString|normalize)\s*\(\s*\))*\s*(?:[,);]|\|\||\?\?|$)`).test(rhs);
}
/**
 * The names and lines that carry the value of `expr` (the attribute
 * expression at `sinkLine`) inside `[from, to]`, the rendering function.
 * Backwards: the expression's names, each followed to its last binding
 * before the sink, down to the line the value is read on (`sourceLine`;
 * what that line reads from, such as a `URLSearchParams` object, is not the
 * value). Forwards: a name bound to the same value later
 * (`const u = new URL(next, base)`, `const v = next.trim()`).
 */
export function urlFlowFacts(lines, from, to, sinkLine, sourceLine, expr, seed) {
    const holders = new Set();
    const slice = new Set();
    const todo = [...rootNames(expr), ...seed.filter((s) => !NOT_HOLDERS.has(s))];
    while (todo.length > 0 && holders.size < 24) {
        const name = todo.pop();
        if (holders.has(name))
            continue;
        holders.add(name);
        for (let l = sinkLine; l >= from; l--) {
            const rhs = boundOn(lines[l - 1] ?? '', name);
            if (rhs === null)
                continue;
            slice.add(l);
            // A `useState` pair: the value is what its setter is called with, on any line.
            const setter = new RegExp(String.raw `\[\s*${escapeRe(name)}\s*,\s*([A-Za-z_$][\w$]*)\s*\]\s*=\s*(?:React\s*\.\s*)?useState\b`).exec(lines[l - 1] ?? '');
            if (setter) {
                for (let k = from; k <= to; k++) {
                    const call = new RegExp(String.raw `(?<![\w$.])${escapeRe(setter[1])}\s*\((.*)$`).exec(lines[k - 1] ?? '');
                    if (call) {
                        slice.add(k);
                        todo.push(...rootNames(call[1]));
                    }
                }
            }
            else if (l > sourceLine) {
                todo.push(...rootNames(rhs));
            }
            break;
        }
    }
    for (let round = 0; round < 2; round++) {
        for (let l = from; l <= to; l++) {
            const b = namesBoundOn(lines[l - 1] ?? '');
            if (!b || ![...holders].some((h) => sameValue(b.rhs, h)))
                continue;
            for (const n of b.names)
                holders.add(n);
        }
    }
    return { holders, lines: slice };
}
/**
 * Whether the value is the page's own URL or path, or the referrer, read
 * whole: the line it is read on reads one of them and no attacker-written
 * part, and nothing on its way to the attribute cuts a part out of it.
 */
export function isWholePageUrl(lines, sourceLine, facts, stepLines, expr) {
    const read = lines[sourceLine - 1] ?? '';
    if (!PAGE_URL_READ.test(read) || ATTACKER_PART.test(read) || CUTS_PART.test(read))
        return false;
    for (const l of [...facts.lines, ...stepLines]) {
        if (l !== sourceLine && CUTS_PART.test(lines[l - 1] ?? ''))
            return false;
    }
    return !CUTS_PART.test(expr);
}
/** Index just past the bracket that closes the one opened at `open`, or the text's end. */
function closeOf(text, open) {
    let depth = 0;
    for (let i = open; i < text.length; i++) {
        const c = text[i];
        if (c === '(' || c === '[' || c === '{')
            depth++;
        else if (c === ')' || c === ']' || c === '}') {
            depth--;
            if (depth === 0)
                return i + 1;
        }
    }
    return text.length;
}
/** The member or call chain that ends at `end` (`new URL(next).` before `protocol`, `next.` before `startsWith`). */
function chainBefore(text, end) {
    let i = end;
    while (i > 0 && (text[i - 1] === ' ' || text[i - 1] === '\t'))
        i--;
    // The check is the argument of a call (`next.match(/^https?:/)`): take the call's receiver.
    if (text[i - 1] === '(') {
        i--;
        while (i > 0 && (text[i - 1] === ' ' || text[i - 1] === '\t'))
            i--;
    }
    if (text[i - 1] === '.')
        i--;
    if (text[i - 1] === '?')
        i--;
    const stop = i;
    let depth = 0;
    while (i > 0) {
        const c = text[i - 1];
        if (c === ')' || c === ']') {
            depth++;
            i--;
            continue;
        }
        if (c === '(' || c === '[') {
            if (depth === 0)
                break;
            depth--;
            i--;
            continue;
        }
        if (depth > 0) {
            i--;
            continue;
        }
        if (/[\w$.?]/.test(c)) {
            i--;
            continue;
        }
        break;
    }
    return text.slice(i, stop);
}
/**
 * The expression a URL check matched at `[start, end)` of `text` is applied
 * to: the chain it is called on or read from (`u.protocol`,
 * `next.startsWith('https:')`), and its arguments (`isSafeUrl(next)`,
 * `/^https?:/.test(next)`).
 */
export function checkOperand(text, start, end) {
    const matched = text.slice(start, end);
    let operand = chainBefore(text, start);
    if (matched.endsWith('(')) {
        operand += ' ' + text.slice(end - 1, closeOf(text, end - 1));
    }
    else if (matched.startsWith('^')) {
        // A pattern tested on the value (`/^https?:\/\//.test(next)`), or passed
        // to one of its methods (`next.match(/^https?:/)`).
        const test = /^[^;\n]*?\.\s*test\s*\(/.exec(text.slice(end));
        if (test)
            operand += ' ' + text.slice(end + test[0].length - 1, closeOf(text, end + test[0].length - 1));
        if (text[start - 1] === '/')
            operand += ' ' + chainBefore(text, start - 1);
    }
    return operand;
}
//# sourceMappingURL=jsx-url-attribute-flow.js.map