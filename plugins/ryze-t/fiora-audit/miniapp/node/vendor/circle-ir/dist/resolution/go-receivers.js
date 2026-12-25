/**
 * Go: reading the static type of a call's receiver from source text.
 *
 * Go is statically typed, and a method call `x.f.M()` calls the method `M` of
 * the type `x.f` has. The IR records parameters, struct fields and function
 * result types; these helpers read what it does not: a method's receiver
 * (`func (s *Service) Save(…)`), the declarations of a local
 * (`a := &Ledger{}`, `var a Ledger`, `a, err := NewLedger()`), package-level
 * variables, and the method names an interface lists. Each answer is the
 * type text as written (`*Ledger`, `store.Store`), resolved by the caller.
 *
 * The text is read token by token (no backtracking regular expressions):
 * identifiers, operators and brackets, with comments and literals skipped.
 */
/** Predeclared Go types: never a project type. */
const GO_PREDECLARED = new Set([
    'bool', 'byte', 'complex64', 'complex128', 'error', 'float32', 'float64', 'int', 'int8', 'int16',
    'int32', 'int64', 'rune', 'string', 'uint', 'uint8', 'uint16', 'uint32', 'uint64', 'uintptr', 'any',
]);
const OPERATORS = [':=', '...', '==', '!=', '<=', '>=', '&&', '||', '<-', '++', '--'];
function isIdentStart(c) {
    return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c === '_';
}
function isIdentPart(c) {
    return isIdentStart(c) || (c >= '0' && c <= '9');
}
function isIdent(t) {
    return t !== undefined && t.length > 0 && isIdentStart(t[0]);
}
/**
 * The tokens of a line of Go: identifiers, numbers, operators and single
 * punctuation characters. A `//` comment ends the line; a string, rune or raw
 * string literal is one `"…"` token.
 */
export function goTokens(line) {
    const out = [];
    let i = 0;
    while (i < line.length) {
        const c = line[i];
        if (c === ' ' || c === '\t' || c === '\r') {
            i++;
            continue;
        }
        if (c === '/' && line[i + 1] === '/')
            break;
        if (c === '"' || c === '\'' || c === '`') {
            let j = i + 1;
            while (j < line.length && line[j] !== c)
                j += line[j] === '\\' && c !== '`' ? 2 : 1;
            out.push('"…"');
            i = j + 1;
            continue;
        }
        if (isIdentPart(c)) {
            let j = i + 1;
            while (j < line.length && isIdentPart(line[j]))
                j++;
            out.push(line.slice(i, j));
            i = j;
            continue;
        }
        const op = OPERATORS.find(o => line.startsWith(o, i));
        if (op) {
            out.push(op);
            i += op.length;
            continue;
        }
        out.push(c);
        i++;
    }
    return out;
}
/** Index of the bracket closing the one at `open`, or -1. */
function closing(tokens, open) {
    const pairs = { '(': ')', '[': ']', '{': '}' };
    const want = pairs[tokens[open]];
    if (!want)
        return -1;
    let depth = 0;
    for (let i = open; i < tokens.length; i++) {
        const t = tokens[i];
        if (t === '(' || t === '[' || t === '{')
            depth++;
        else if (t === ')' || t === ']' || t === '}') {
            depth--;
            if (depth === 0)
                return t === want ? i : -1;
        }
    }
    return -1;
}
/** Split at `sep` outside brackets. */
function splitTop(tokens, sep) {
    const parts = [[]];
    let depth = 0;
    for (const t of tokens) {
        if (t === '(' || t === '[' || t === '{')
            depth++;
        else if (t === ')' || t === ']' || t === '}')
            depth--;
        if (t === sep && depth === 0) {
            parts.push([]);
            continue;
        }
        parts[parts.length - 1].push(t);
    }
    return parts.filter(p => p.length > 0);
}
/** `IDENT` or `IDENT . IDENT` at `i`: the name and the index after it. */
function qualifiedAt(tokens, i) {
    if (!isIdent(tokens[i]))
        return undefined;
    if (tokens[i + 1] === '.' && isIdent(tokens[i + 2]))
        return { text: `${tokens[i]}.${tokens[i + 2]}`, next: i + 3 };
    return { text: tokens[i], next: i + 1 };
}
/** Skip a generic instantiation `[…]` at `i`. */
function skipTypeArgs(tokens, i) {
    if (tokens[i] !== '[')
        return i;
    const end = closing(tokens, i);
    return end < 0 ? i : end + 1;
}
/**
 * The named type a Go type text denotes, through pointers and a generic
 * instantiation (`*Set[T]` → `Set`). Undefined for a slice, map, channel,
 * function or literal type, and for a predeclared type.
 */
export function goNamedType(text) {
    if (!text)
        return undefined;
    const tokens = goTokens(text);
    let i = 0;
    while (tokens[i] === '*' || tokens[i] === '&')
        i++;
    const named = qualifiedAt(tokens, i);
    if (!named || skipTypeArgs(tokens, named.next) !== tokens.length)
        return undefined;
    const dot = named.text.indexOf('.');
    if (dot < 0)
        return GO_PREDECLARED.has(named.text) ? undefined : { name: named.text };
    return { qualifier: named.text.slice(0, dot), name: named.text.slice(dot + 1) };
}
/** `func (s *Service) Save(` → `{ name: 's', type: '*Service' }`. */
export function goMethodReceiver(declText) {
    const tokens = goTokens(declText);
    if (tokens[0] !== 'func' || tokens[1] !== '(' || !isIdent(tokens[2]))
        return undefined;
    const end = closing(tokens, 1);
    if (end < 4)
        return undefined;
    return { name: tokens[2], type: tokens.slice(3, end).join('') };
}
/** What one right-hand-side expression binds. */
function bindingOfExpression(tokens) {
    if (tokens.length === 0)
        return { kind: 'unknown' };
    // `&T{…}` / `T{…}`: a composite literal of type T.
    const start = tokens[0] === '&' ? 1 : 0;
    const named = qualifiedAt(tokens, start);
    if (named) {
        const after = skipTypeArgs(tokens, named.next);
        if (tokens[after] === '{')
            return { kind: 'type', text: named.text };
    }
    if (start === 1)
        return { kind: 'unknown' };
    // `new(T)`
    if (tokens[0] === 'new' && tokens[1] === '(' && closing(tokens, 1) === tokens.length - 1) {
        return { kind: 'type', text: tokens.slice(2, -1).join('') };
    }
    if (named) {
        // `f(…)` / `pkg.F(…)`: a call that is the whole expression.
        const after = skipTypeArgs(tokens, named.next);
        if (tokens[after] === '(' && closing(tokens, after) === tokens.length - 1) {
            return { kind: 'call', callee: named.text, index: 0 };
        }
        // `a.b.c`: a value read through selectors.
        let i = 0;
        const path = [];
        while (isIdent(tokens[i])) {
            path.push(tokens[i]);
            if (tokens[i + 1] !== '.')
                break;
            i += 2;
        }
        if (i === tokens.length - 1 && path.length > 0)
            return { kind: 'value', path: path.join('.') };
    }
    return { kind: 'unknown' };
}
/** What `rhs` binds to the `index`-th of `count` names on the left. */
function bindingAt(rhs, index, count) {
    const exprs = splitTop(rhs, ',');
    if (exprs.length === count)
        return bindingOfExpression(exprs[index]);
    if (exprs.length === 1 && count > 1) {
        const b = bindingOfExpression(exprs[0]);
        return b.kind === 'call' ? { ...b, index } : { kind: 'unknown' };
    }
    return { kind: 'unknown' };
}
/** `IDENT (, IDENT)*` ending just before `end`: the names and where the list starts. */
function namesBefore(tokens, end) {
    const names = [];
    let i = end - 1;
    while (i >= 0 && isIdent(tokens[i])) {
        names.unshift(tokens[i]);
        if (tokens[i - 1] !== ',') {
            i--;
            break;
        }
        i -= 2;
    }
    return names.length > 0 ? { names, start: i + 1 } : undefined;
}
/** `IDENT (, IDENT)*` from `start`: the names and the index after them. */
function namesFrom(tokens, start) {
    const names = [];
    let i = start;
    while (isIdent(tokens[i])) {
        names.push(tokens[i]);
        if (tokens[i + 1] !== ',') {
            i++;
            break;
        }
        i += 2;
    }
    return { names, next: i };
}
/** The end of the statement starting at `from`: the next `;` outside brackets, or the line's end. */
function statementEnd(tokens, from) {
    let depth = 0;
    for (let i = from; i < tokens.length; i++) {
        const t = tokens[i];
        if (t === '(' || t === '[' || t === '{')
            depth++;
        else if (t === ')' || t === ']' || t === '}')
            depth--;
        else if (t === ';' && depth <= 0)
            return i;
    }
    return tokens.length;
}
/** `var a, b T = x, y` from `start` (the token after `var`): each name's binding. */
function varSpec(tokens, start, end) {
    const out = new Map();
    const { names, next } = namesFrom(tokens, start);
    if (names.length === 0)
        return out;
    const eq = tokens.indexOf('=', next);
    const typeEnd = eq >= 0 && eq < end ? eq : end;
    const typeText = tokens.slice(next, typeEnd).join('');
    const rhs = eq >= 0 && eq < end ? tokens.slice(eq + 1, end) : [];
    names.forEach((n, k) => out.set(n, typeText
        ? { kind: 'type', text: typeText }
        : rhs.length > 0 ? bindingAt(rhs, k, names.length) : { kind: 'unknown' }));
    return out;
}
const STATEMENT_START = new Set([';', '{', '(', 'if', 'for', 'switch']);
/**
 * The declarations of `name` on `line`: `var name T`, `var name = expr`,
 * `name := expr` (also in an `if` / `switch` header), and the names of a
 * `range` clause (unknown). Plain `name = expr` assigns a value of the
 * declared type and is not a declaration.
 */
export function goDeclarationsOf(line, name) {
    if (!line.includes(name))
        return [];
    const tokens = goTokens(line);
    const out = [];
    for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        if (t === 'var' && (i === 0 || STATEMENT_START.has(tokens[i - 1]))) {
            const b = varSpec(tokens, i + 1, statementEnd(tokens, i + 1)).get(name);
            if (b)
                out.push(b);
        }
        else if (t === ':=') {
            const lhs = namesBefore(tokens, i);
            if (!lhs || (lhs.start > 0 && !STATEMENT_START.has(tokens[lhs.start - 1])))
                continue;
            const k = lhs.names.indexOf(name);
            if (k < 0)
                continue;
            if (tokens[i + 1] === 'range') {
                out.push({ kind: 'unknown' });
                continue;
            }
            out.push(bindingAt(tokens.slice(i + 1, statementEnd(tokens, i + 1)), k, lhs.names.length));
        }
    }
    return out;
}
/**
 * Package-level variables a Go file declares (`var store = &Store{}`,
 * `var ( db *DB; cache Cache )`), by name.
 */
export function goPackageVars(lines) {
    const out = new Map();
    const add = (specs) => {
        for (const [n, b] of specs) {
            const list = out.get(n);
            if (list)
                list.push(b);
            else
                out.set(n, [b]);
        }
    };
    let inBlock = false;
    for (const raw of lines) {
        const tokens = goTokens(raw);
        if (inBlock) {
            if (tokens[0] === ')') {
                inBlock = false;
                continue;
            }
            add(varSpec(tokens, 0, tokens.length));
            continue;
        }
        // Package level: the declaration starts the line, unindented.
        if (tokens[0] !== 'var' || !raw.startsWith('var'))
            continue;
        if (tokens[1] === '(' && tokens.length === 2) {
            inBlock = true;
            continue;
        }
        add(varSpec(tokens, 1, tokens.length));
    }
    return out;
}
/**
 * The `index`-th result type of a Go function's result list as the IR
 * records it: `*Ledger`, `(*Ledger, error)`, `(a *Ledger, err error)`.
 */
export function goResultType(resultText, index) {
    if (!resultText)
        return undefined;
    let tokens = goTokens(resultText);
    if (tokens[0] === '(' && closing(tokens, 0) === tokens.length - 1)
        tokens = tokens.slice(1, -1);
    const part = splitTop(tokens, ',')[index];
    if (!part)
        return undefined;
    // A named result: `a *Ledger` → `*Ledger`.
    const named = part.length > 1 && isIdent(part[0]) && part[1] !== '.' && part[1] !== '[';
    return (named ? part.slice(1) : part).join('');
}
/**
 * The method names an interface type lists, read from its declaration lines.
 * `embedded` is true when it embeds another interface (its methods are then
 * not all listed here).
 */
export function goInterfaceMethods(lines, startLine, endLine) {
    const methods = [];
    let embedded = false;
    for (let l = startLine; l <= endLine; l++) {
        let tokens = goTokens(lines[l - 1] ?? '');
        if (l === startLine) {
            const open = tokens.indexOf('{');
            if (open < 0)
                continue;
            tokens = tokens.slice(open + 1);
        }
        for (const spec of splitTop(tokens, ';')) {
            const s = spec[spec.length - 1] === '}' ? spec.slice(0, -1) : spec;
            if (isIdent(s[0]) && s[1] === '(')
                methods.push(s[0]);
            else if (s.length === 1 && isIdent(s[0]))
                embedded = true;
            else if (s.length === 3 && isIdent(s[0]) && s[1] === '.' && isIdent(s[2]))
                embedded = true;
        }
    }
    return { methods, embedded };
}
//# sourceMappingURL=go-receivers.js.map