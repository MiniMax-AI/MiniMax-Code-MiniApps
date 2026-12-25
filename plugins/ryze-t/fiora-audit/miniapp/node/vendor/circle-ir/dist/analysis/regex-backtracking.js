/**
 * Exponential backtracking in a regular expression (ReDoS, CWE-1333).
 *
 * A backtracking engine (JavaScript's, Python's `re`) takes exponential time
 * on an input that almost matches when some part of the pattern can read
 * the same text in two different ways and then repeat: from one point in the
 * pattern there are two different paths back to that point over the same
 * string. Each repetition doubles the ways the engine tries before it fails.
 * Typical shapes:
 *
 *   - nested quantifiers: `(a+)+`, `(a*)*`, `([a-z0-9._-]+)+@`, `(\w+\s?)*$`
 *     — the body can repeat an unbounded part on its own;
 *   - overlapping alternation under a quantifier: `(a|a)*`, `(\d|\d\d)+`,
 *     `(\w|\d)+` — two branches read the same text.
 *
 * Method. The pattern is parsed into a small tree and turned into a position
 * (Glushkov) automaton: one state per character class in the pattern, an
 * edge for each way one position can follow another, counted (a count of 2
 * means two different ways, as in `(a*)*`). Zero-width assertions (`^`, `$`,
 * `\b`, `\B`, lookarounds) are states that are then removed, keeping only
 * the edges an assertion lets through (`\w+\b\w` cannot continue). The
 * automaton has exponential ambiguity when, in one strongly connected
 * component, an edge has two ways, or the product automaton (pairs of
 * states that read a common character) leads from a pair `(q, q)` to a pair
 * of different states and back.
 *
 * Something must be able to fail after the ambiguous loop: when every state
 * of the loop can end the match with nothing more required (`(a+)+` with
 * nothing after it), the first attempt succeeds and nothing backtracks.
 * `fullMatch` (Python's `re.fullmatch`) adds an implicit end anchor.
 *
 * Character classes follow the dialect: in Python (a `str` pattern without
 * `re.ASCII` / `(?a)`) `\w`, `\d`, `\s` and `\b` are Unicode classes, so
 * `^(?:\w|[À-ÿ])+$` has two branches that read `é`; in JavaScript (and
 * Python with `re.ASCII`) they are ASCII (`\s` is Unicode white space in
 * JavaScript). The Unicode word and digit sets approximate Python's
 * definitions (`str.isalnum()` or `_`; decimal digits) by blocks: exact for
 * Latin-1, and leaving out the punctuation, symbol, emoji, private-use and
 * white-space blocks.
 *
 * Polynomial (`\d+\d+`) shapes are not reported. Backreferences, atomic
 * groups, possessive quantifiers, conditionals, JavaScript's `v` flag, and
 * sources that do not parse are skipped (no answer), and so are patterns
 * past the size limits below.
 *
 * Pure TypeScript, no regular expressions: runs in the browser and Node.
 */
/**
 * Bounds on what the parser reads; past them the pattern is not analysed.
 * The parser and the tree walks recurse once per group level, so the depth
 * cap keeps a deeply nested pattern from overflowing the stack.
 */
export const MAX_GROUP_DEPTH = 100;
export const MAX_SOURCE_LENGTH = 10_000;
/** Positions after bounded repetitions are expanded. */
const MAX_POSITIONS = 12_000;
/** States in one strongly connected component that the pair product is built for. */
const MAX_SCC_SIZE = 200;
/** Edges of one pair product. */
const MAX_PRODUCT_EDGES = 400_000;
const MAX_CODE_POINT = 0x10ffff;
class Unsupported extends Error {
}
// ---------------------------------------------------------------------------
// Character sets
// ---------------------------------------------------------------------------
function normalise(ranges) {
    const sorted = ranges.filter(([a, b]) => a <= b).sort((x, y) => x[0] - y[0]);
    const out = [];
    for (const [a, b] of sorted) {
        const last = out[out.length - 1];
        if (last && a <= last[1] + 1)
            last[1] = Math.max(last[1], b);
        else
            out.push([a, b]);
    }
    return out;
}
function complement(set) {
    const out = [];
    let next = 0;
    for (const [a, b] of set) {
        if (a > next)
            out.push([next, a - 1]);
        next = b + 1;
    }
    if (next <= MAX_CODE_POINT)
        out.push([next, MAX_CODE_POINT]);
    return out;
}
function intersects(x, y) {
    let i = 0;
    let j = 0;
    while (i < x.length && j < y.length) {
        if (x[i][1] < y[j][0])
            i++;
        else if (y[j][1] < x[i][0])
            j++;
        else
            return true;
    }
    return false;
}
const code = (ch) => ch.codePointAt(0) ?? 0;
const DIGIT = [[0x30, 0x39]];
const WORD = normalise([[0x30, 0x39], [0x41, 0x5a], [0x5f, 0x5f], [0x61, 0x7a]]);
const SPACE = normalise([
    [0x09, 0x0d], [0x20, 0x20], [0xa0, 0xa0], [0x1680, 0x1680], [0x2000, 0x200a],
    [0x2028, 0x2029], [0x202f, 0x202f], [0x205f, 0x205f], [0x3000, 0x3000], [0xfeff, 0xfeff],
]);
const LINE_TERMINATORS = normalise([[0x0a, 0x0a], [0x0d, 0x0d], [0x2028, 0x2029]]);
const ANY = [[0, MAX_CODE_POINT]];
const NOT_WORD = complement(WORD);
function intersect(x, y) {
    const out = [];
    let i = 0;
    let j = 0;
    while (i < x.length && j < y.length) {
        const lo = Math.max(x[i][0], y[j][0]);
        const hi = Math.min(x[i][1], y[j][1]);
        if (lo <= hi)
            out.push([lo, hi]);
        if (x[i][1] < y[j][1])
            i++;
        else
            j++;
    }
    return out;
}
/** Python `\s` in a `str` pattern: `str.isspace()`. */
const PY_SPACE = normalise([
    [0x09, 0x0d], [0x1c, 0x20], [0x85, 0x85], [0xa0, 0xa0], [0x1680, 0x1680], [0x2000, 0x200a],
    [0x2028, 0x2029], [0x202f, 0x202f], [0x205f, 0x205f], [0x3000, 0x3000],
]);
/** Python `\s` with `re.ASCII`: `[ \t\n\r\f\v]`. */
const PY_ASCII_SPACE = normalise([[0x09, 0x0d], [0x20, 0x20]]);
/** Python `\d` in a `str` pattern: decimal digits (category Nd), by script. */
const PY_DIGIT = normalise([
    0x30, 0x660, 0x6f0, 0x7c0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66, 0xce6, 0xd66, 0xde6, 0xe50,
    0xed0, 0xf20, 0x1040, 0x1090, 0x17e0, 0x1810, 0x1946, 0x19d0, 0x1a80, 0x1a90, 0x1b50, 0x1bb0, 0x1c40,
    0x1c50, 0xa620, 0xa8d0, 0xa900, 0xa9d0, 0xa9f0, 0xaa50, 0xabf0, 0xff10, 0x104a0, 0x10d30, 0x11066,
    0x110f0, 0x11136, 0x111d0, 0x112f0, 0x11450, 0x114d0, 0x11650, 0x116c0, 0x11730, 0x118e0, 0x11950,
    0x11c50, 0x11d50, 0x11da0, 0x16a60, 0x16ac0, 0x16b50, 0x1e140, 0x1e2f0, 0x1e950, 0x1fbf0,
].map((start) => [start, start + 9]).concat([[0x1d7ce, 0x1d7ff]]));
/**
 * Python `\w` in a `str` pattern: `str.isalnum()` or `_` (letters, digits,
 * other numbers). Exact for Latin-1; above it, the letter and number blocks,
 * without the punctuation, symbol, emoji, private-use and white-space ones.
 */
const PY_WORD = intersect(normalise([
    [0x30, 0x39], [0x41, 0x5a], [0x5f, 0x5f], [0x61, 0x7a],
    [0xaa, 0xaa], [0xb2, 0xb3], [0xb5, 0xb5], [0xb9, 0xba], [0xbc, 0xbe], [0xc0, 0xd6], [0xd8, 0xf6], [0xf8, 0x2c1],
    [0x2c6, 0x2d1], [0x2e0, 0x2e4], [0x2ec, 0x2ec], [0x2ee, 0x2ee],
    [0x370, 0x374], [0x376, 0x377], [0x37a, 0x37d], [0x37f, 0x37f], [0x386, 0x386], [0x388, 0x481], [0x48a, 0x556],
    [0x559, 0x559], [0x560, 0x588], [0x5d0, 0x5f2], [0x620, 0x64a], [0x660, 0x669], [0x66e, 0x6d3], [0x6d5, 0x6d5],
    [0x6e5, 0x6e6], [0x6ee, 0x6fc], [0x6ff, 0x6ff], [0x710, 0x1aaf], [0x1b00, 0x1dbf], [0x1e00, 0x1fff],
    [0x2070, 0x2071], [0x2074, 0x2079], [0x207f, 0x2089], [0x2090, 0x209c], [0x2102, 0x2102], [0x2107, 0x2107],
    [0x210a, 0x2113], [0x2115, 0x2115], [0x2119, 0x211d], [0x2124, 0x2124], [0x2126, 0x2126], [0x2128, 0x2128],
    [0x212a, 0x212d], [0x212f, 0x2139], [0x213c, 0x213f], [0x2145, 0x2149], [0x214e, 0x214e], [0x2150, 0x2189],
    [0x2460, 0x249b], [0x24ea, 0x24ff], [0x2776, 0x2793], [0x2c00, 0x2dff], [0x2e2f, 0x2e2f],
    [0x3005, 0x3007], [0x3021, 0x3029], [0x3031, 0x3035], [0x3038, 0x303c], [0x3041, 0x3096], [0x309d, 0x309f],
    [0x30a1, 0x30fa], [0x30fc, 0x30ff], [0x3105, 0x318e], [0x3192, 0x3195], [0x31a0, 0x31bf], [0x31f0, 0x31ff],
    [0x3220, 0x3229], [0x3248, 0x324f], [0x3251, 0x325f], [0x3280, 0x3289], [0x32b1, 0x32bf], [0x3400, 0x4dbf],
    [0x4e00, 0xa48c], [0xa4d0, 0xa4fd], [0xa500, 0xa60c], [0xa610, 0xa62b], [0xa640, 0xa66e], [0xa67f, 0xa6ef],
    [0xa717, 0xa71f], [0xa722, 0xa788], [0xa78b, 0xabff], [0xac00, 0xd7a3], [0xd7b0, 0xd7fb], [0xf900, 0xfdfb],
    [0xfe70, 0xfefc], [0xff10, 0xff19], [0xff21, 0xff3a], [0xff41, 0xff5a], [0xff66, 0xffdc],
    [0x10000, 0x1efff], [0x1f100, 0x1f10c], [0x1fbf0, 0x1fbf9], [0x20000, 0x323af],
]), complement(PY_SPACE));
const PY_NOT_WORD = complement(PY_WORD);
/** Add the other ASCII case of every letter in the set. */
function caseFold(set) {
    const extra = [];
    for (const [a, b] of set) {
        const lo = Math.max(a, 0x41);
        const hi = Math.min(b, 0x5a);
        if (lo <= hi)
            extra.push([lo + 32, hi + 32]);
        const lo2 = Math.max(a, 0x61);
        const hi2 = Math.min(b, 0x7a);
        if (lo2 <= hi2)
            extra.push([lo2 - 32, hi2 - 32]);
    }
    return extra.length > 0 ? normalise([...set.map(([a, b]) => [a, b]), ...extra]) : set;
}
function isDigit(ch) {
    return ch !== undefined && ch >= '0' && ch <= '9';
}
function isHex(ch) {
    return ch !== undefined && ((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F'));
}
function isFlagLetter(ch) {
    return ch !== undefined && 'aiLmsux'.includes(ch);
}
/**
 * Parse a pattern into a tree; null when it uses something this analysis
 * does not model (backreferences, atomic groups, possessive quantifiers,
 * conditionals, the `v` flag), does not parse, nests groups deeper than
 * `MAX_GROUP_DEPTH`, or is longer than `MAX_SOURCE_LENGTH`.
 */
export function parseRegexTree(source, options = {}) {
    if (source.length > MAX_SOURCE_LENGTH)
        return null;
    const dialect = options.dialect ?? 'js';
    const flagText = options.flags ?? '';
    if (dialect === 'js' && flagText.includes('v'))
        return null;
    let flags = {
        i: flagText.includes('i'), s: flagText.includes('s'), m: flagText.includes('m'), x: flagText.includes('x'), a: flagText.includes('a'),
    };
    const python = dialect === 'python';
    const n = source.length;
    let i = 0;
    let depth = 0;
    const charNode = (set) => ({ kind: 'char', set: flags.i ? caseFold(set) : set });
    const single = (cp) => [[cp, cp]];
    function skipVerbose() {
        if (!flags.x)
            return;
        while (i < n) {
            const ch = source[i];
            if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
                i++;
                continue;
            }
            if (ch === '#') {
                while (i < n && source[i] !== '\n')
                    i++;
                continue;
            }
            break;
        }
    }
    function readHex(len) {
        let v = '';
        for (let k = 0; k < len; k++) {
            if (!isHex(source[i]))
                throw new Unsupported();
            v += source[i++];
        }
        return parseInt(v, 16);
    }
    /** An escape at `i` (on the backslash); `inClass` reads `\b` as backspace. */
    function readEscape(inClass) {
        const c = source[i + 1];
        if (c === undefined)
            throw new Unsupported();
        i += 2;
        // Python `str` patterns read `\d`, `\w`, `\s`, `\b` as Unicode classes unless `re.ASCII`.
        const unicode = python && !flags.a;
        const space = python ? (flags.a ? PY_ASCII_SPACE : PY_SPACE) : SPACE;
        switch (c) {
            case 'd': return { set: unicode ? PY_DIGIT : DIGIT };
            case 'D': return { set: complement(unicode ? PY_DIGIT : DIGIT) };
            case 'w': return { set: unicode ? PY_WORD : WORD };
            case 'W': return { set: unicode ? PY_NOT_WORD : NOT_WORD };
            case 's': return { set: space };
            case 'S': return { set: complement(space) };
            case 'n': return { set: single(0x0a) };
            case 'r': return { set: single(0x0d) };
            case 't': return { set: single(0x09) };
            case 'f': return { set: single(0x0c) };
            case 'v': return { set: single(0x0b) };
            case 'a':
                if (python)
                    return { set: single(0x07) };
                break;
            case 'b':
                if (inClass)
                    return { set: single(0x08) };
                return { assert: unicode ? 'uword' : 'word' };
            case 'B':
                if (inClass)
                    throw new Unsupported();
                return { assert: unicode ? 'unonword' : 'nonword' };
            case 'A':
                if (python && !inClass)
                    return { assert: 'start' };
                break;
            case 'Z':
            case 'z':
                if (python && !inClass)
                    return { assert: 'end' };
                break;
            case 'x': return { set: single(readHex(2)) };
            case 'u':
                if (!python && source[i] === '{') {
                    const close = source.indexOf('}', i);
                    if (close < 0)
                        throw new Unsupported();
                    const v = parseInt(source.slice(i + 1, close), 16);
                    i = close + 1;
                    if (!Number.isFinite(v))
                        throw new Unsupported();
                    return { set: single(v) };
                }
                return { set: single(readHex(4)) };
            case 'U':
                if (python)
                    return { set: single(readHex(8)) };
                break;
            case 'c':
                if (!python) {
                    const l = source[i];
                    if (l !== undefined && ((l >= 'a' && l <= 'z') || (l >= 'A' && l <= 'Z'))) {
                        i++;
                        return { set: single(code(l) % 32) };
                    }
                }
                break;
            case 'p':
            case 'P':
            case 'N':
                if (source[i] === '{') {
                    const close = source.indexOf('}', i);
                    if (close < 0)
                        throw new Unsupported();
                    i = close + 1;
                    return { set: ANY };
                }
                break;
            case 'k':
                if (source[i] === '<')
                    throw new Unsupported(); // named backreference
                break;
            default:
                break;
        }
        if (c >= '1' && c <= '9') {
            if (inClass && python)
                throw new Unsupported(); // octal escapes in a class
            throw new Unsupported(); // backreference
        }
        if (c === '0') {
            // NUL, or an octal escape.
            let v = 0;
            let k = 0;
            while (k < 2 && source[i] !== undefined && source[i] >= '0' && source[i] <= '7') {
                v = v * 8 + Number(source[i++]);
                k++;
            }
            return { set: single(v) };
        }
        return { set: single(code(c)) };
    }
    function readClass() {
        // at `[`
        i++;
        let negate = false;
        if (source[i] === '^') {
            negate = true;
            i++;
        }
        const ranges = [];
        let first = true;
        while (i < n) {
            const ch = source[i];
            if (ch === ']' && !(python && first)) {
                i++;
                const set = normalise(ranges);
                return negate ? complement(set) : set;
            }
            first = false;
            let lo;
            if (ch === '\\') {
                const e = readEscape(true);
                if (!('set' in e))
                    throw new Unsupported();
                lo = e.set;
            }
            else {
                lo = single(code(ch));
                i += ch.length;
            }
            // A range `a-z`: both ends single characters.
            if (source[i] === '-' && source[i + 1] !== undefined && source[i + 1] !== ']' && lo.length === 1 && lo[0][0] === lo[0][1]) {
                const save = i;
                i++;
                let hi;
                if (source[i] === '\\') {
                    const e = readEscape(true);
                    if (!('set' in e))
                        throw new Unsupported();
                    hi = e.set;
                }
                else {
                    hi = single(code(source[i]));
                    i++;
                }
                if (hi.length === 1 && hi[0][0] === hi[0][1]) {
                    if (hi[0][0] < lo[0][0])
                        throw new Unsupported();
                    ranges.push([lo[0][0], hi[0][0]]);
                    continue;
                }
                // `[\w-\d]`: the dash is literal.
                i = save;
            }
            for (const [a, b] of lo)
                ranges.push([a, b]);
        }
        throw new Unsupported();
    }
    /** A quantifier at `i`, or null; throws on a possessive one. */
    function readQuantifier() {
        skipVerbose();
        const ch = source[i];
        let q = null;
        if (ch === '*') {
            q = { min: 0, max: Infinity };
            i++;
        }
        else if (ch === '+') {
            q = { min: 1, max: Infinity };
            i++;
        }
        else if (ch === '?') {
            q = { min: 0, max: 1 };
            i++;
        }
        else if (ch === '{') {
            let j = i + 1;
            let a = '';
            while (isDigit(source[j]))
                a += source[j++];
            let max;
            if (source[j] === ',') {
                j++;
                let b = '';
                while (isDigit(source[j]))
                    b += source[j++];
                if (a === '' && (b === '' || !python))
                    return null; // literal `{`
                max = b === '' ? Infinity : Number(b);
            }
            else {
                if (a === '')
                    return null;
                max = Number(a);
            }
            if (source[j] !== '}')
                return null;
            const min = a === '' ? 0 : Number(a);
            if (max < min)
                throw new Unsupported();
            q = { min, max };
            i = j + 1;
        }
        if (!q)
            return null;
        if (source[i] === '?')
            i++; // lazy: the same paths, tried in another order
        else if (source[i] === '+')
            throw new Unsupported(); // possessive
        return q;
    }
    function readGroupHead() {
        // at `(`
        if (source[i + 1] !== '?') {
            i++;
            return { look: false };
        }
        const k = source[i + 2];
        if (k === ':') {
            i += 3;
            return { look: false };
        }
        if (k === '=' || k === '!') {
            i += 3;
            return { look: true };
        }
        if (k === '<' && (source[i + 3] === '=' || source[i + 3] === '!')) {
            i += 4;
            return { look: true };
        }
        if (k === '#' && python) {
            const close = source.indexOf(')', i);
            if (close < 0)
                throw new Unsupported();
            i = close + 1;
            return 'comment';
        }
        if (k === 'P' && python) {
            if (source[i + 3] === '<') {
                const close = source.indexOf('>', i + 4);
                if (close < 0)
                    throw new Unsupported();
                i = close + 1;
                return { look: false };
            }
            throw new Unsupported(); // `(?P=name)`
        }
        if (k === '<') {
            const close = source.indexOf('>', i + 3);
            if (close < 0)
                throw new Unsupported();
            i = close + 1;
            return { look: false };
        }
        // Inline flags: `(?i)` (Python, whole pattern) or `(?i:…)` / `(?-i:…)` (scoped).
        let j = i + 2;
        const on = [];
        const off = [];
        let minus = false;
        while (j < n && (isFlagLetter(source[j]) || source[j] === '-')) {
            if (source[j] === '-')
                minus = true;
            else
                (minus ? off : on).push(source[j]);
            j++;
        }
        if (j === i + 2)
            throw new Unsupported(); // `(?>`, `(?(`, unknown
        const apply = (base) => ({
            i: off.includes('i') ? false : on.includes('i') || base.i,
            s: off.includes('s') ? false : on.includes('s') || base.s,
            m: off.includes('m') ? false : on.includes('m') || base.m,
            x: off.includes('x') ? false : on.includes('x') || base.x,
            // `(?u)` asks for Unicode classes, `(?a)` for ASCII ones.
            a: on.includes('u') ? false : on.includes('a') || base.a,
        });
        if (source[j] === ')' && python && !minus) {
            flags = apply(flags);
            i = j + 1;
            return 'global-flags';
        }
        if (source[j] !== ':')
            throw new Unsupported();
        i = j + 1;
        return { look: false, scoped: apply(flags) };
    }
    function readAlts(inGroup) {
        const alts = [[]];
        for (;;) {
            skipVerbose();
            if (i >= n)
                break;
            const ch = source[i];
            if (ch === '|') {
                alts.push([]);
                i++;
                continue;
            }
            if (ch === ')') {
                if (!inGroup)
                    throw new Unsupported();
                break;
            }
            let atom;
            if (ch === '\\') {
                const e = readEscape(false);
                atom = 'set' in e ? charNode(e.set) : { kind: 'assert', what: e.assert };
            }
            else if (ch === '[') {
                atom = charNode(readClass());
            }
            else if (ch === '.') {
                i++;
                atom = { kind: 'char', set: flags.s ? ANY : complement(python ? [[0x0a, 0x0a]] : LINE_TERMINATORS) };
            }
            else if (ch === '^') {
                i++;
                atom = { kind: 'assert', what: 'start' };
            }
            else if (ch === '$') {
                i++;
                atom = { kind: 'assert', what: 'end' };
            }
            else if (ch === '(') {
                const head = readGroupHead();
                if (head === 'comment' || head === 'global-flags')
                    continue;
                if (++depth > MAX_GROUP_DEPTH)
                    throw new Unsupported();
                const saved = flags;
                if (head.scoped)
                    flags = head.scoped;
                const inner = readAlts(true);
                flags = saved;
                depth--;
                if (source[i] !== ')')
                    throw new Unsupported();
                i++;
                atom = head.look ? { kind: 'assert', what: 'look' } : inner;
            }
            else if (ch === '*' || ch === '+' || ch === '?') {
                throw new Unsupported(); // nothing to repeat
            }
            else {
                const cp = code(ch);
                i += cp > 0xffff ? 2 : 1;
                atom = charNode(single(cp));
            }
            const q = readQuantifier();
            const seq = alts[alts.length - 1];
            if (!q) {
                seq.push(atom);
                continue;
            }
            // A repeated assertion is the assertion (it is zero-width).
            seq.push(atom.kind === 'assert' ? atom : { kind: 'repeat', body: atom, min: q.min, max: q.max });
        }
        const nodes = alts.map((items) => (items.length === 1 ? items[0] : { kind: 'seq', items }));
        return nodes.length === 1 ? nodes[0] : { kind: 'alt', alts: nodes };
    }
    try {
        const tree = readAlts(false);
        return i === n ? tree : null;
    }
    catch (e) {
        if (e instanceof Unsupported)
            return null;
        throw e;
    }
}
const sat = (n) => (n > 2 ? 2 : n);
function addWays(into, from, times = 1) {
    if (times === 0)
        return;
    for (const [p, w] of from)
        into.set(p, sat((into.get(p) ?? 0) + w * times));
}
class Automaton {
    positions = [];
    follow = new Map();
    link(last, first) {
        for (const [p, wp] of last) {
            let row = this.follow.get(p);
            if (!row) {
                row = new Map();
                this.follow.set(p, row);
            }
            for (const [q, wq] of first)
                row.set(q, sat((row.get(q) ?? 0) + wp * wq));
        }
    }
    build(node) {
        switch (node.kind) {
            case 'char':
            case 'assert': {
                if (this.positions.length >= MAX_POSITIONS)
                    throw new Unsupported();
                const p = this.positions.length;
                this.positions.push(node.kind === 'char' ? { kind: 'char', set: node.set } : { kind: 'assert', what: node.what });
                return { first: new Map([[p, 1]]), last: new Map([[p, 1]]), empty: 0 };
            }
            case 'seq': return this.sequence(node.items.map((item) => () => this.build(item)));
            case 'alt': {
                const out = { first: new Map(), last: new Map(), empty: 0 };
                for (const a of node.alts) {
                    const b = this.build(a);
                    addWays(out.first, b.first);
                    addWays(out.last, b.last);
                    out.empty = sat(out.empty + b.empty);
                }
                return out;
            }
            case 'repeat': return this.repeat(node);
        }
    }
    /** Concatenation, left to right, without copying the growing sets more than needed. */
    sequence(parts) {
        const first = new Map();
        let last = new Map();
        let empty = 1;
        for (const part of parts) {
            const b = part();
            if (empty > 0)
                addWays(first, b.first, empty);
            this.link(last, b.first);
            if (b.empty > 0) {
                const l = new Map(b.last);
                addWays(l, last, b.empty);
                last = l;
            }
            else
                last = b.last;
            empty = sat(empty * b.empty);
        }
        return { first, last, empty };
    }
    /** `X+`: the last positions of X lead back to its first. */
    plus(b) {
        this.link(b.last, b.first);
        return b;
    }
    repeat(node) {
        const { body, min, max } = node;
        if (max === 0)
            return { first: new Map(), last: new Map(), empty: 1 };
        if (max === Infinity) {
            if (min <= 1) {
                const b = this.plus(this.build(body));
                return min === 0 ? { ...b, empty: sat(b.empty + 1) } : b;
            }
            // `X{n,}` with n ≥ 2: one fixed copy, then `X+`.
            return this.sequence([() => this.build(body), () => this.plus(this.build(body))]);
        }
        // Bounded: up to two fixed copies, then up to two nested optional ones,
        // `X(X)?` rather than `X?X?`, which would read `X` two ways.
        const parts = [];
        for (let k = 0; k < Math.min(min, 2); k++)
            parts.push(() => this.build(body));
        const extra = Math.min(max - min, 2);
        if (extra > 0)
            parts.push(() => this.nestedOptional(body, extra));
        return this.sequence(parts);
    }
    /** `(X(X(…)?)?)?`, `count` deep. */
    nestedOptional(body, count) {
        const seq = count > 1
            ? this.sequence([() => this.build(body), () => this.nestedOptional(body, count - 1)])
            : this.build(body);
        return { ...seq, empty: sat(seq.empty + 1) };
    }
}
/** Can `\b` / `\B` hold between a character of `before` and one of `after` (null: input edge)? */
function boundaryPossible(what, before, after) {
    const unicode = what === 'uword' || what === 'unonword';
    const w = (s) => s === null || intersects(s, unicode ? PY_WORD : WORD);
    const nw = (s) => s === null || intersects(s, unicode ? PY_NOT_WORD : NOT_WORD);
    if (what === 'word' || what === 'uword')
        return (w(before) && nw(after)) || (nw(before) && w(after));
    return (w(before) && w(after)) || (nw(before) && nw(after));
}
function assertionHolds(what, before, after, multiline, atStart) {
    switch (what) {
        case 'look': return true;
        case 'start': return atStart || (multiline && before !== null && intersects(before, LINE_TERMINATORS));
        case 'end': return after === null || (multiline && intersects(after, LINE_TERMINATORS));
        case 'word':
        case 'nonword':
        case 'uword':
        case 'unonword': return boundaryPossible(what, atStart ? null : before, after);
    }
}
/**
 * The character-to-character edges of the automaton, assertions removed, with
 * the number of ways for each; and which characters can end the match with
 * nothing after them.
 */
function characterGraph(a, top, multiline) {
    const isChar = (p) => a.positions[p].kind === 'char';
    const setOf = (p) => {
        const pos = a.positions[p];
        return pos.kind === 'char' ? pos.set : null;
    };
    const acceptsFreely = new Set();
    for (const [p] of top.last)
        if (isChar(p))
            acceptsFreely.add(p);
    const edges = new Map();
    for (let p = 0; p < a.positions.length; p++) {
        if (!isChar(p))
            continue;
        const ways = new Map();
        const before = setOf(p);
        // Walk through assertion positions (simple paths only), checking each one between `p` and the next character.
        const walk = (row, asserts, onPath, mult) => {
            if (!row)
                return;
            for (const [q, w] of row) {
                const m = sat(mult * w);
                if (isChar(q)) {
                    const after = setOf(q);
                    if (asserts.every((x) => assertionHolds(x, before, after, multiline, false)))
                        ways.set(q, sat((ways.get(q) ?? 0) + m));
                    continue;
                }
                if (onPath.has(q))
                    continue;
                const pos = a.positions[q];
                if (pos.kind !== 'assert')
                    continue;
                onPath.add(q);
                walk(a.follow.get(q), [...asserts, pos.what], onPath, m);
                onPath.delete(q);
            }
        };
        walk(a.follow.get(p), [], new Set(), 1);
        edges.set(p, [...ways].map(([to, w]) => ({ to, ways: w })));
    }
    return { edges, acceptsFreely };
}
/** Strongly connected components (iterative Tarjan). */
function components(nodes, next) {
    const index = new Map();
    const low = new Map();
    const onStack = new Set();
    const stack = [];
    const out = [];
    let counter = 0;
    for (const root of nodes) {
        if (index.has(root))
            continue;
        const work = [];
        const open = (v) => {
            index.set(v, counter);
            low.set(v, counter);
            counter++;
            stack.push(v);
            onStack.add(v);
            work.push({ v, succ: next(v), k: 0 });
        };
        open(root);
        while (work.length > 0) {
            const top = work[work.length - 1];
            if (top.k < top.succ.length) {
                const w = top.succ[top.k++];
                if (!index.has(w))
                    open(w);
                else if (onStack.has(w))
                    low.set(top.v, Math.min(low.get(top.v), index.get(w)));
                continue;
            }
            work.pop();
            if (work.length > 0) {
                const parent = work[work.length - 1].v;
                low.set(parent, Math.min(low.get(parent), low.get(top.v)));
            }
            if (low.get(top.v) === index.get(top.v)) {
                const comp = [];
                let w;
                do {
                    w = stack.pop();
                    onStack.delete(w);
                    comp.push(w);
                } while (w !== top.v);
                out.push(comp);
            }
        }
    }
    return out;
}
/** Two different paths from a state back to itself over the same text, inside `scc`? */
function ambiguousLoop(scc, edges, setOf) {
    const inScc = new Set(scc);
    const local = (p) => (edges.get(p) ?? []).filter((e) => inScc.has(e.to));
    for (const p of scc)
        if (local(p).some((e) => e.ways >= 2))
            return true;
    if (scc.length > MAX_SCC_SIZE)
        return null;
    // Pair product: (p, r) → (p', r') when p → p', r → r' and p', r' read a common character.
    const key = (p, r) => p * MAX_POSITIONS + r;
    const succ = new Map();
    const queue = scc.map((q) => [q, q]);
    const seen = new Set(queue.map(([p, r]) => key(p, r)));
    let edgeCount = 0;
    while (queue.length > 0) {
        const [p, r] = queue.pop();
        const out = [];
        for (const e1 of local(p)) {
            for (const e2 of local(r)) {
                if (!intersects(setOf(e1.to), setOf(e2.to)))
                    continue;
                if (++edgeCount > MAX_PRODUCT_EDGES)
                    return null;
                const k = key(e1.to, e2.to);
                out.push(k);
                if (!seen.has(k)) {
                    seen.add(k);
                    queue.push([e1.to, e2.to]);
                }
            }
        }
        succ.set(key(p, r), out);
    }
    for (const comp of components([...seen], (v) => succ.get(v) ?? [])) {
        if (comp.length < 2)
            continue;
        let diagonal = false;
        let other = false;
        for (const k of comp) {
            if (Math.floor(k / MAX_POSITIONS) === k % MAX_POSITIONS)
                diagonal = true;
            else
                other = true;
        }
        if (diagonal && other)
            return true;
    }
    return false;
}
/**
 * True when the pattern can backtrack exponentially: some loop of it reads a
 * text in two different ways, and something after that loop can fail.
 * False when it cannot, or when the pattern is not analysed (see the module
 * comment).
 */
export function hasExponentialBacktracking(source, options = {}) {
    const tree = parseRegexTree(source, options);
    if (!tree)
        return false;
    try {
        const a = new Automaton();
        const top = a.build(tree);
        const multiline = (options.flags ?? '').includes('m');
        const { edges, acceptsFreely } = characterGraph(a, top, multiline);
        if (options.fullMatch)
            acceptsFreely.clear();
        const setOf = (p) => {
            const pos = a.positions[p];
            return pos.kind === 'char' ? pos.set : [];
        };
        const chars = [...edges.keys()];
        for (const scc of components(chars, (v) => (edges.get(v) ?? []).map((e) => e.to))) {
            const loops = scc.length > 1 || (edges.get(scc[0]) ?? []).some((e) => e.to === scc[0]);
            if (!loops)
                continue;
            // Every state of the loop can end the match: the first attempt succeeds.
            if (scc.some((p) => acceptsFreely.has(p)))
                continue;
            if (ambiguousLoop(scc, edges, setOf) === true)
                return true;
        }
        return false;
    }
    catch (e) {
        if (e instanceof Unsupported)
            return false;
        throw e;
    }
}
//# sourceMappingURL=regex-backtracking.js.map