/**
 * Python log-injection value-shape rules.
 *
 * A request value reaches a logging call through an expression that does not
 * carry the value's text:
 *
 *   - `len(x)` is an integer, whatever `x` holds.
 *   - `json.dumps(x)` is JSON text: every control character, newline and
 *     carriage return included, is escaped (`\n` becomes the two characters
 *     backslash and `n`), so it cannot start a forged log record.
 *   - for a `**kwargs` dict: `kwargs.keys()`, `list(kwargs)`, `sorted(kwargs)`
 *     and a `for key in kwargs` loop variable are the field names the view's
 *     schema declares, not request values.
 *
 * These are value-shape facts, not sanitizer credit for any particular call
 * on any other sink: `json.dumps(x)` is still attacker text for a SQL query.
 * The rules apply to `log_injection` (CWE-117) only.
 *
 * Pure text functions over the text of one logging call (from its call line
 * to its matching closing parenthesis, so a call that spans lines is read
 * whole, up to 40 lines; a longer call keeps its flow). A flow is dropped only when every name used as a value in the call's
 * arguments is inside a recognised shape: `len(...)`, `json.dumps(...)`, the
 * keys of a `**kwargs` dict, or a loop variable over those keys. Any other
 * name, whether the flow's variable, an alias of it or an unrelated local, any
 * parenthesis that cannot be matched, and any occurrence of the flow's
 * variable outside the call's arguments leave the flow in place.
 *
 * No regular expressions with nested quantifiers: the scanners are hand
 * written so the regex-lint baseline does not move.
 */
/** A name standing for text the scanner could not read; never a value-shape. */
const UNPARSED = '__unparsed__';
const IDENT_CHAR = (c) => c !== undefined && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '_' || c > '\x7f');
/** Index of the `)` that closes the `(` at `open`, skipping quoted text; -1 when unbalanced. */
function matchingParen(text, open) {
    let depth = 0;
    let quote = '';
    for (let i = open; i < text.length; i++) {
        const c = text[i];
        if (quote) {
            if (c === '\\')
                i++;
            else if (c === quote)
                quote = '';
            continue;
        }
        if (c === '"' || c === "'")
            quote = c;
        else if (c === '(')
            depth++;
        else if (c === ')') {
            depth--;
            if (depth === 0)
                return i;
        }
    }
    return -1;
}
/** Index just after the quoted literal that starts at `at` (single or triple quotes, backslash escapes), or -1 when it never closes. */
function skipQuoted(text, at) {
    const q = text[at];
    const triple = text.startsWith(q.repeat(3), at);
    const open = triple ? 3 : 1;
    let j = at + open;
    while (j < text.length) {
        if (text[j] === '\\') {
            j += 2;
            continue;
        }
        if (triple ? text.startsWith(q.repeat(3), j) : text[j] === q)
            return j + open;
        j++;
    }
    return -1;
}
/**
 * The `{...}` replacement field that opens at `body[open]`: its expression
 * text first, then the expression text of every field nested in its format
 * spec (`{len(q):{q}}`). `end` is the index of the closing `}`, or -1 when the
 * field cannot be read (an unclosed quote or brace), in which case `fields`
 * holds the never-safe `UNPARSED` name.
 */
function scanField(body, open) {
    const unreadable = { fields: [UNPARSED], end: -1 };
    let depth = 0;
    let cut = -1;
    const nested = [];
    let j = open + 1;
    for (; j < body.length; j++) {
        const d = body[j];
        if (cut >= 0) {
            // format spec: plain text, except `{...}` which is a nested field
            if (d === '{') {
                const sub = scanField(body, j);
                if (sub.end < 0)
                    return unreadable;
                nested.push(...sub.fields);
                j = sub.end;
            }
            else if (d === '}')
                break;
            continue;
        }
        if (d === '"' || d === "'") {
            // a string literal inside the expression: its `:`, `!`, `=` and brackets are not syntax
            const k = skipQuoted(body, j);
            if (k < 0)
                return unreadable;
            j = k - 1;
            continue;
        }
        if (d === '(' || d === '[' || d === '{')
            depth++;
        else if (d === ')' || d === ']')
            depth--;
        else if (d === '}') {
            if (depth === 0)
                break;
            depth--;
        }
        else if (depth === 0) {
            // `!r` / `!s` / `:spec`, or the `=` of a self-documenting field (`{q=}`, `{q=!s}`, `{q=:>10}`).
            const lone = d === '=' && body[j + 1] !== '=' && !'=!<>:'.includes(body[j - 1] ?? ' ');
            if (d === ':' || (d === '!' && body[j + 1] !== '=') || lone)
                cut = j;
        }
    }
    // A field that never closes (a quote reused inside it, Python 3.12) cannot be read.
    if (j >= body.length)
        return unreadable;
    return { fields: [body.slice(open + 1, cut >= 0 ? cut : j), ...nested], end: j };
}
/**
 * Expression text of each `{...}` replacement field in an f-string body
 * (`{{` and `}}` are literal braces; a `!r` / `:fmt` suffix is cut, but a field
 * nested in the spec is returned as a field of its own).
 */
function fStringFields(body) {
    const out = [];
    let i = 0;
    while (i < body.length) {
        const c = body[i];
        if (c === '{' && body[i + 1] === '{') {
            i += 2;
            continue;
        }
        if (c !== '{') {
            i++;
            continue;
        }
        const f = scanField(body, i);
        out.push(...f.fields);
        if (f.end < 0)
            break;
        i = f.end + 1;
    }
    return out;
}
/**
 * Replace each plain (non f-string) string literal with `""` so a word inside
 * ordinary text (`"kwargs: %d"`) is not read as the variable; comments are
 * removed. Single- and triple-quoted literals are both read. f-string text is
 * kept as written (its replacement fields are code), or, with
 * `fStringFields`, reduced to `"" ( field ) ( field )` so only the code in the
 * fields is left.
 */
export function stripPlainStringLiterals(text, opts = {}) {
    let out = '';
    let i = 0;
    while (i < text.length) {
        const c = text[i];
        if (c === '#') {
            while (i < text.length && text[i] !== '\n')
                i++;
            continue;
        }
        if (c !== '"' && c !== "'") {
            out += c;
            i++;
            continue;
        }
        let p = out.length;
        let prefix = '';
        while (p > 0 && IDENT_CHAR(out[p - 1]) && prefix.length < 3) {
            prefix = out[p - 1] + prefix;
            p--;
        }
        const triple = text.startsWith(c.repeat(3), i);
        const open = triple ? 3 : 1;
        let j = i + open;
        for (;;) {
            if (j >= text.length)
                break;
            if (text[j] === '\\') {
                j += 2;
                continue;
            }
            if (triple ? text.startsWith(c.repeat(3), j) : text[j] === c)
                break;
            j++;
        }
        if (j >= text.length) {
            out += text.slice(i);
            break;
        }
        const close = j + open;
        const isF = prefix.toLowerCase().includes('f');
        if (!isF)
            out += `${c}${c}`;
        else if (opts.fStringFields) {
            out = out.slice(0, out.length - prefix.length);
            out += '""' + fStringFields(text.slice(i + open, j)).map(f => ` ( ${f} ) `).join('');
        }
        else
            out += text.slice(i, close);
        i = close;
    }
    return out;
}
/** Number of occurrences of `name` as a bare identifier (not `obj.name`, not part of a longer name). */
export function countIdentifier(text, name) {
    if (!name)
        return 0;
    let n = 0;
    let from = 0;
    for (;;) {
        const at = text.indexOf(name, from);
        if (at < 0)
            break;
        from = at + name.length;
        if (IDENT_CHAR(text[at - 1]) || IDENT_CHAR(text[at + name.length]))
            continue;
        let b = at - 1;
        while (b >= 0 && text[b] === ' ')
            b--;
        if (b >= 0 && text[b] === '.')
            continue;
        n++;
    }
    return n;
}
/**
 * Remove every call `callee(<args>)` whose callee is at an identifier
 * boundary (and not an attribute of something else unless `callee` is dotted)
 * and whose argument text satisfies `accept`.
 */
function maskCalls(text, callee, accept) {
    let out = text;
    let from = 0;
    for (let guard = 0; guard < 16; guard++) {
        const at = out.indexOf(callee, from);
        if (at < 0)
            break;
        from = at + callee.length;
        if (IDENT_CHAR(out[at - 1]) || (out[at - 1] === '.' && !callee.includes('.')))
            continue;
        let o = at + callee.length;
        while (out[o] === ' ')
            o++;
        if (out[o] !== '(')
            continue;
        const close = matchingParen(out, o);
        if (close < 0)
            continue;
        if (!accept(out.slice(o + 1, close)))
            continue;
        out = `${out.slice(0, at)} 0 ${out.slice(close + 1)}`;
        from = at + 3;
    }
    return out;
}
const KEY_WRAPPERS = ['list', 'sorted', 'set', 'tuple', 'frozenset'];
const NOT_VALUES = new Set(['None', 'True', 'False', 'and', 'or', 'not', 'if', 'else', 'in', 'is', 'for', 'lambda', 'await']);
/** Names used as values in `text`: not attributes (`a.b`), not keyword-argument names, not numbers or keywords. */
function valueNames(text) {
    const names = [];
    let i = 0;
    while (i < text.length) {
        if (!IDENT_CHAR(text[i])) {
            i++;
            continue;
        }
        let j = i;
        while (j < text.length && IDENT_CHAR(text[j]))
            j++;
        const tok = text.slice(i, j);
        const first = tok[0];
        if (first >= '0' && first <= '9') {
            i = j;
            continue;
        }
        let b = i - 1;
        while (b >= 0 && (text[b] === ' ' || text[b] === '\n' || text[b] === '\t'))
            b--;
        let f = j;
        while (f < text.length && (text[f] === ' ' || text[f] === '\n' || text[f] === '\t'))
            f++;
        const attribute = b >= 0 && text[b] === '.';
        const keywordName = text[f] === '=' && text[f + 1] !== '=' && (b < 0 || text[b] === '(' || text[b] === ',');
        if (!attribute && !keywordName && !NOT_VALUES.has(tok))
            names.push(tok);
        i = j;
    }
    return names;
}
/**
 * The call that starts on 1-based `sinkLine`, read up to its matching closing
 * parenthesis (at most `maxLines` lines further). null when the parentheses
 * cannot be matched, so a caller leaves the flow in place.
 */
export function readCallText(lines, sinkLine, maxLines = 40) {
    if (sinkLine < 1 || sinkLine > lines.length)
        return null;
    const text = stripPlainStringLiterals(lines.slice(sinkLine - 1, sinkLine - 1 + maxLines).join('\n'), { fStringFields: true });
    let open = text.indexOf('(');
    while (open >= 0) {
        let b = open - 1;
        while (b >= 0 && text[b] === ' ')
            b--;
        if (b >= 0 && (IDENT_CHAR(text[b]) || text[b] === ')' || text[b] === ']'))
            break;
        open = text.indexOf('(', open + 1);
    }
    if (open < 0)
        return null;
    const close = matchingParen(text, open);
    if (close < 0)
        return null;
    const nl = text.indexOf('\n', close);
    return { prefix: text.slice(0, open), args: text.slice(open + 1, close), rest: text.slice(close + 1, nl < 0 ? text.length : nl) };
}
/**
 * True when `variable` occurs in the call's arguments and every name those
 * arguments use as a value is inside a value-shape expression. `isKeyVariable`
 * says whether a residual name is a loop variable over the keys of a
 * `**kwargs` dict.
 *
 * `dictVars` are the `**kwargs`-style dicts: `variable` is one of them or a
 * name bound to their keys.
 */
export function logCallUsesOnlyValueShape(call, variable, dictVars, isKeyVariable = () => false) {
    // The variable used before the call opens or after it closes is a raw use. So is
    // any other statement on the same line (`print(len(x)); log.info(v)`): the call
    // is judged alone only when nothing but closing brackets or commas follows it
    // and no earlier statement shares its line.
    if (countIdentifier(call.prefix, variable) > 0 || countIdentifier(call.rest, variable) > 0)
        return false;
    if (call.prefix.includes(';') || call.rest.replace(/[\s)\]},]/g, '') !== '')
        return false;
    if (countIdentifier(call.args, variable) === 0)
        return false;
    let m = maskCalls(call.args, 'len', () => true);
    m = maskCalls(m, 'json.dumps', () => true);
    if (dictVars.has(variable)) {
        const keysCall = `${variable}.keys()`;
        for (const w of KEY_WRAPPERS) {
            m = maskCalls(m, w, args => {
                const a = args.replace(/\s/g, '');
                return a === variable || a === keysCall;
            });
        }
        // `kwargs.keys()` on its own (`', '.join(kwargs.keys())`, `for k in kwargs.keys()`).
        for (let guard = 0; guard < 16; guard++) {
            const at = m.indexOf(`${variable}.keys`);
            if (at < 0)
                break;
            if (IDENT_CHAR(m[at - 1]) || m[at - 1] === '.')
                break;
            let o = at + variable.length + 5;
            while (m[o] === ' ')
                o++;
            if (m[o] !== '(')
                break;
            const close = matchingParen(m, o);
            if (close < 0)
                break;
            m = `${m.slice(0, at)} 0 ${m.slice(close + 1)}`;
        }
    }
    // Every name still used as a value (the variable, an alias of it, any other
    // local) must be a key-loop variable; otherwise a raw value may be there.
    return valueNames(m).every(isKeyVariable);
}
/** Single-line form of {@link logCallUsesOnlyValueShape}. */
export function logLineUsesOnlyValueShape(line, variable, dictVars) {
    const call = readCallText([line], 1);
    return call !== null && logCallUsesOnlyValueShape(call, variable, dictVars);
}
/** Split `text` at depth-0 occurrences of any char in `seps`. */
function splitTopLevel(text, seps) {
    const parts = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '(' || c === '[' || c === '{')
            depth++;
        else if (c === ')' || c === ']' || c === '}')
            depth = Math.max(0, depth - 1);
        else if (depth === 0 && seps.includes(c)) {
            parts.push(text.slice(start, i));
            start = i + 1;
        }
    }
    parts.push(text.slice(start));
    return parts;
}
/** The identifier that ends right before `end` (spaces skipped), or ''. */
function identifierBefore(text, end) {
    let e = end;
    while (e > 0 && text[e - 1] === ' ')
        e--;
    let b = e;
    while (b > 0 && IDENT_CHAR(text[b - 1]))
        b--;
    return text.slice(b, e);
}
/** True when `text` from `from` on closes a bracket that it never opened. */
function closesUnopened(text, from) {
    let depth = 0;
    for (let i = from; i < text.length; i++) {
        const c = text[i];
        if (c === '(' || c === '[' || c === '{')
            depth++;
        else if (c === ')' || c === ']' || c === '}') {
            if (depth === 0)
                return true;
            depth--;
        }
    }
    return false;
}
/**
 * True when the source line binds `variable` anew in one of the common forms:
 * `key = ...`, `key += ...`, `key: str = ...`, `a, key = ...`, `[key] = ...`,
 * `x = key = ...` (chained), a walrus `(key := ...)` anywhere on the line,
 * `if k: key = ...` (inline body), `with f as key`, `except E as key`.
 * Not covered (see the known gaps in the CHANGELOG): `match`/`case` captures,
 * an assignment split by a backslash, a binding in another branch.
 */
function rebindsName(line, variable) {
    // f-string fields reduced to their code, so a format spec (`{key:=^20}`) is not read as a walrus
    const text = stripPlainStringLiterals(line, { fStringFields: true });
    let depth = 0;
    let segStart = 0; // start of the current assignment target (after the previous `=` of a chain)
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '(' || c === '[' || c === '{')
            depth++;
        else if (c === ')' || c === ']' || c === '}')
            depth = Math.max(0, depth - 1); // a target can close a bracket opened on an earlier line
        else if (c === '=' && text[i + 1] !== '=') {
            const prev = text[i - 1] ?? ' ';
            let end = i;
            if (prev === ':') {
                // walrus, at any depth and anywhere on the line (`if (key := x):`,
                // `print(key := x)`): only the name right before `:=` is bound.
                if (identifierBefore(text, i - 1) === variable)
                    return true;
                continue;
            }
            else if (depth !== 0)
                continue; // keyword argument
            else if ('=!'.includes(prev))
                continue;
            else if ((prev === '<' || prev === '>') && text[i - 2] !== prev)
                continue; // <= or >=
            else if ('+-*/%&|^@<>'.includes(prev))
                end = i - 1; // augmented assignment
            // `b=2, key=key)` on the continuation line of a call: the `)` after the
            // `=` closes a bracket opened on an earlier line, so this is a keyword argument.
            if (closesUnopened(text, i + 1))
                continue;
            let cutAt = end;
            while (cutAt > 0 && '*/<>'.includes(text[cutAt - 1]))
                cutAt--;
            const before = text.slice(segStart, cutAt);
            segStart = i + 1;
            for (const seg of splitTopLevel(before, ';:')) {
                for (const part of seg.split(',')) {
                    if (part.replace(/[()[\]*\s]/g, '') === variable)
                        return true;
                }
            }
        }
    }
    // `as` targets: the text after ` as ` up to the next top-level `:` (so the
    // inline body of `with lock as l: print(key)` is not part of the target)
    let at = text.indexOf(' as ');
    while (at >= 0) {
        const target = splitTopLevel(text.slice(at + 4), ':')[0];
        if (countIdentifier(target, variable) > 0)
            return true;
        at = text.indexOf(' as ', at + 4);
    }
    return false;
}
/**
 * True when `variable` is the loop variable that iterates the keys of one of
 * `dictVars`: `for key in kwargs:`, `for key in kwargs.keys():` or the first
 * target of `for key, v in kwargs.items():`. `lines` are the function's lines
 * above the log call, nearest last; a later rebinding of the name in one of the common forms
 * (see `rebindsName`, which lists the forms it does not read) voids it.
 */
export function isKeyLoopVariable(linesAbove, variable, dictVars) {
    for (let i = linesAbove.length - 1; i >= 0; i--) {
        // strings and comments removed, so a colon in a comment is not the header's colon
        const t = stripPlainStringLiterals(linesAbove[i]).trim();
        const isAsync = t.startsWith('async for ');
        if (isAsync || t.startsWith('for ')) {
            // an inline body (`for k in kwargs: key = kwargs[k]`) can rebind the name
            if (rebindsName(t, variable))
                return false;
            const rest = t.slice(isAsync ? 10 : 4);
            const inAt = rest.indexOf(' in ');
            // A loop that does not name the variable among its targets cannot rebind it.
            if (countIdentifier(inAt < 0 ? rest : rest.slice(0, inAt), variable) === 0)
                continue;
            // header colon: the first `:` outside brackets after the iterable starts
            const colon = inAt < 0 ? -1 : inAt + 4 + splitTopLevel(rest.slice(inAt + 4), ':')[0].length;
            // It names the variable but is not the plain `for key in <dict>:` shape
            // (async, a parenthesised target, an iterable on the next line): the
            // name may hold a value, so it is not a key.
            if (isAsync || inAt < 0 || colon >= rest.length)
                return false;
            const targets = rest.slice(0, inAt).split(',').map(x => x.trim());
            if (!targets.includes(variable))
                return false;
            const iter = rest.slice(inAt + 4, colon).replace(/\s/g, '');
            for (const d of dictVars) {
                if (targets.length === 1 && (iter === d || iter === `${d}.keys()`))
                    return true;
                if (targets.length === 2 && targets[0] === variable && iter === `${d}.items()`)
                    return true;
            }
            return false;
        }
        if (rebindsName(t, variable))
            return false;
        if (endsLoopTargetNaming(t, variable) && followsOpenForHeader(linesAbove, i))
            return false;
    }
    return false;
}
/**
 * True when the lines right above `index` are the start of a `for` header
 * whose target is still open (`for (a,` with no ` in ` yet), so the line at
 * `index` is the tail of that target and not an unrelated `... ) in x:`.
 */
function followsOpenForHeader(lines, index) {
    for (let j = index - 1; j >= 0 && j >= index - 8; j--) {
        const s = stripPlainStringLiterals(lines[j]).trim();
        if (s.startsWith('for ') || s.startsWith('async for '))
            return !s.includes(' in ');
        if (s.includes(' in ') || s.endsWith(':'))
            return false;
    }
    return false;
}
/**
 * True for the tail of a `for` target split over lines: `key) in kwargs.items():`
 * names the variable before an unmatched closing bracket, so it is a target.
 * The tail does not have to end in `:` (an inline body, `key) in x: pass`, or
 * an iterable that continues on the next line, `key) in (`, are tails too);
 * the caller checks that a `for` header is open above it.
 */
function endsLoopTargetNaming(line, variable) {
    const inAt = line.indexOf(' in ');
    if (inAt < 0)
        return false;
    const head = line.slice(0, inAt);
    let depth = 0;
    let unmatched = false;
    for (const c of head) {
        if (c === '(' || c === '[')
            depth++;
        else if (c === ')' || c === ']') {
            if (depth === 0)
                unmatched = true;
            else
                depth--;
        }
    }
    return unmatched && countIdentifier(head, variable) > 0;
}
//# sourceMappingURL=py-log-value-shape.js.map