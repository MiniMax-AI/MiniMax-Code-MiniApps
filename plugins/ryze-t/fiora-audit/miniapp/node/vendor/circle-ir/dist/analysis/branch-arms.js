/**
 * Text-level helpers for the arms of `if` chains, shared by the
 * literal-overwrite guard of the taint pass and the cross-file clobber check.
 *
 * Library code: no Node.js APIs.
 */
/** A double-quoted, single-quoted or backtick string literal. */
const STRING_LITERAL = `(?:"[^"\\\\]*(?:\\\\.[^"\\\\]*)*"|'[^'\\\\]*(?:\\\\.[^'\\\\]*)*'|\`[^\`\\\\]*(?:\\\\.[^\`\\\\]*)*\`)`;
/** Drop a trailing `#…` comment, leaving `#` inside string literals alone. */
export function stripPythonTrailingComment(text) {
    let i = 0;
    while (i < text.length) {
        const ch = text[i];
        if (ch === '"' || ch === "'") {
            const triple = text.startsWith(ch.repeat(3), i);
            const delim = triple ? ch.repeat(3) : ch;
            i += delim.length;
            while (i < text.length && !text.startsWith(delim, i)) {
                if (text[i] === '\\') {
                    i += 2;
                    continue;
                }
                i++;
            }
            i += delim.length;
            continue;
        }
        if (ch === '#')
            return text.slice(0, i);
        i++;
    }
    return text;
}
/** The `{` that encloses position `(line, col)`, with the statement that opens it. */
export function enclosingBrace(lines, line, col) {
    let depth = 0;
    for (let i = line; i >= 0; i--) {
        const text = lines[i];
        for (let c = i === line ? Math.min(col, text.length) - 1 : text.length - 1; c >= 0; c--) {
            if (text[c] === '}')
                depth++;
            else if (text[c] === '{') {
                if (depth === 0) {
                    // K&R: the statement precedes the brace on this line. Allman: the
                    // brace stands alone and the statement is the line above it.
                    let header = text.slice(0, c).trim();
                    let headerLine = i;
                    for (let h = i - 1; header === '' && h >= 0; h--) {
                        header = lines[h].trim();
                        headerLine = h;
                    }
                    return { line: i, col: c, header, headerLine };
                }
                depth--;
            }
        }
    }
    return null;
}
/** The `}` matching the `{` at `(line, col)`. */
export function matchingClose(lines, line, col) {
    let depth = 0;
    for (let i = line; i < lines.length; i++) {
        const text = lines[i];
        for (let c = i === line ? col : 0; c < text.length; c++) {
            if (text[c] === '{')
                depth++;
            else if (text[c] === '}' && --depth === 0)
                return { line: i, col: c };
        }
    }
    return null;
}
/**
 * Default-value branches keep the taint (Python, Go).
 *
 *     dest = request.args.get("to")        dest := r.URL.Query().Get("to")
 *     if not dest:                         if dest == "" {
 *         dest = "/home"                       dest = "/home"
 *     return redirect(dest)                }
 *                                          http.Redirect(w, r, dest, 302)
 *
 * The literal runs only when the variable is empty, None or equal to some
 * literal. On every other path the variable keeps the value it had, so after
 * the `if` it holds either one and the taint survives: the branches join, the
 * literal does not win. True when line `idx` is such a literal, so the caller
 * does not count it as an overwrite.
 *
 * Narrow on purpose. Every `or` / `||` operand of the condition of the arm
 * holding the literal must test the variable itself for a default value
 * (`not v`, `v is None`, `v == "…"`, `len(v) == 0`, …). Any other condition
 * keeps the literal as an overwrite, as before: an allowlist
 * (`v not in ALLOWED`), a validator (`not is_safe(v)`), `v != "…"`, or a test
 * of another name. So do an `else` arm that also assigns a literal (both
 * branches constant), a sink inside the literal's own arm, and a source
 * inside the `if`.
 */
export function defaultValueBranchKeepsTaint(lines, idx, variable, srcLine, sinkLine, language) {
    if (!/^[A-Za-z_]\w*$/.test(variable))
        return false;
    if (language === 'python')
        return pythonDefaultArmKeepsTaint(lines, idx, variable, STRING_LITERAL, srcLine, sinkLine);
    if (language === 'go')
        return braceDefaultArmKeepsTaint(lines, idx, variable, STRING_LITERAL, srcLine, sinkLine);
    return false;
}
/** `text` with one pair of enclosing parentheses removed while they wrap all of it. */
function stripOuterParens(text) {
    let t = text.trim();
    for (let guard = 0; guard < 8 && t.startsWith('(') && t.endsWith(')'); guard++) {
        let depth = 0;
        let quote = null;
        let closesAtEnd = false;
        for (let i = 0; i < t.length; i++) {
            const c = t[i];
            if (quote) {
                if (c === '\\' && quote !== '`') {
                    i++;
                    continue;
                }
                if (c === quote)
                    quote = null;
                continue;
            }
            if (c === '"' || c === "'" || c === '`') {
                quote = c;
                continue;
            }
            if (c === '(')
                depth++;
            else if (c === ')' && --depth === 0) {
                closesAtEnd = i === t.length - 1;
                break;
            }
        }
        if (!closesAtEnd)
            break;
        t = t.slice(1, -1).trim();
    }
    return t;
}
/** Operands of the top-level `or` (Python) / `||` (Go) chain in `cond`; null when unbalanced. */
function splitTopLevelOr(cond, op) {
    const parts = [];
    let depth = 0;
    let quote = null;
    let start = 0;
    for (let i = 0; i < cond.length; i++) {
        const c = cond[i];
        if (quote) {
            if (c === '\\' && quote !== '`') {
                i++;
                continue;
            }
            if (c === quote)
                quote = null;
            continue;
        }
        if (c === '"' || c === "'" || c === '`') {
            quote = c;
            continue;
        }
        if (c === '(' || c === '[' || c === '{') {
            depth++;
            continue;
        }
        if (c === ')' || c === ']' || c === '}') {
            if (--depth < 0)
                return null;
            continue;
        }
        if (depth !== 0)
            continue;
        const isOp = op === '||'
            ? cond.startsWith('||', i)
            : cond.startsWith('or', i) && /[\s)]/.test(cond[i - 1] ?? '') && /[\s(]/.test(cond[i + 2] ?? '');
        if (isOp) {
            parts.push(cond.slice(start, i));
            start = i + op.length;
            i += op.length - 1;
        }
    }
    if (depth !== 0 || quote)
        return null;
    parts.push(cond.slice(start));
    return parts;
}
/**
 * True when every operand of the top-level `or` / `||` chain of `cond` tests
 * `variable` for a default value: on the path where the test fails the
 * variable still holds what it held before.
 */
function isDefaultValueTest(cond, variable, language) {
    const v = variable;
    const lit = language === 'python'
        ? `(?:[rRbBuU]{0,2}(?:"[^"\\\\]*(?:\\\\.[^"\\\\]*)*"|'[^'\\\\]*(?:\\\\.[^'\\\\]*)*'))`
        : '(?:"[^"\\\\]*(?:\\\\.[^"\\\\]*)*"|`[^`]*`)';
    const emptyLen = `len\\(\\s*${v}\\s*\\)\\s*(?:==\\s*0|<\\s*1|<=\\s*0)`;
    const tests = language === 'python'
        ? [
            `not\\s+${v}`,
            `not\\s+${v}\\.strip\\(\\)`,
            `not\\s+len\\(\\s*${v}\\s*\\)`,
            `${v}\\s+is\\s+None`,
            `${v}\\s*==\\s*(?:None|${lit})`,
            `${lit}\\s*==\\s*${v}`,
            `${v}\\.strip\\(\\)\\s*==\\s*${lit}`,
            emptyLen,
        ]
        : [
            `${v}\\s*==\\s*${lit}`,
            `${lit}\\s*==\\s*${v}`,
            `strings\\.TrimSpace\\(\\s*${v}\\s*\\)\\s*==\\s*${lit}`,
            emptyLen,
        ];
    const res = tests.map(t => new RegExp(`^${t}$`));
    const parts = splitTopLevelOr(stripOuterParens(cond), language === 'python' ? 'or' : '||');
    if (!parts || parts.length === 0)
        return false;
    return parts.every(p => {
        const t = stripOuterParens(p);
        return t !== '' && res.some(re => re.test(t));
    });
}
/** Python half of `defaultValueBranchKeepsTaint`: arms delimited by indentation. */
function pythonDefaultArmKeepsTaint(lines, idx, variable, strLit, srcLine, sinkLine) {
    const indentOf = (t) => t.length - t.trimStart().length;
    const skippable = (t) => t.trim() === '' || t.trimStart().startsWith('#');
    const own = lines[idx];
    if (own === undefined)
        return false;
    const ownCode = stripPythonTrailingComment(own).trim();
    let header;
    let cond;
    let armIndent;
    let ownEnd;
    // `if not v: v = "lit"` on one line.
    const single = new RegExp(`^(?:if|elif)\\s+(.+?):\\s*${variable}\\s*=\\s*${strLit}$`).exec(ownCode);
    if (single) {
        header = idx;
        cond = single[1];
        armIndent = indentOf(own);
        ownEnd = idx;
    }
    else {
        const bodyIndent = indentOf(own);
        if (bodyIndent === 0)
            return false;
        let h = idx - 1;
        while (h >= 0 && (skippable(lines[h]) || indentOf(lines[h]) >= bodyIndent))
            h--;
        if (h < 0)
            return false;
        const headText = stripPythonTrailingComment(lines[h]).trim();
        const kw = /^(?:if|elif)\s/.exec(headText);
        if (!kw || !headText.endsWith(':'))
            return false;
        header = h;
        cond = headText.slice(kw[0].length, -1).trim();
        if (!cond)
            return false;
        armIndent = indentOf(lines[h]);
        ownEnd = h;
        for (let e = h + 1; e < lines.length; e++) {
            if (skippable(lines[e]))
                continue;
            if (indentOf(lines[e]) <= armIndent)
                break;
            ownEnd = e;
        }
    }
    if (srcLine - 1 >= header || sinkLine - 1 <= ownEnd)
        return false;
    if (!isDefaultValueTest(cond, variable, 'python'))
        return false;
    // An `else:` arm of the same chain that also assigns a literal: both
    // branches are constant.
    const literalAssign = new RegExp(`^\\s*${variable}\\s*=\\s*${strLit}\\s*$`);
    let last = ownEnd;
    for (let guard = 0; guard < 64; guard++) {
        let n = last + 1;
        while (n < lines.length && skippable(lines[n]))
            n++;
        if (n >= lines.length || indentOf(lines[n]) !== armIndent)
            break;
        const armHead = stripPythonTrailingComment(lines[n]).trim();
        const isElse = /^else\s*:/.test(armHead);
        if (!isElse && !/^elif\b.*:/.test(armHead))
            break;
        last = n;
        for (let e = n + 1; e < lines.length; e++) {
            if (skippable(lines[e]))
                continue;
            if (indentOf(lines[e]) <= armIndent)
                break;
            last = e;
        }
        if (!isElse)
            continue;
        const inline = armHead.replace(/^else\s*:\s*/, '');
        if (inline && literalAssign.test(inline))
            return false;
        for (let e = n + 1; e <= last; e++) {
            if (literalAssign.test(stripPythonTrailingComment(lines[e])))
                return false;
        }
        break;
    }
    return true;
}
/** Go half of `defaultValueBranchKeepsTaint`: arms delimited by braces. */
function braceDefaultArmKeepsTaint(lines, idx, variable, strLit, srcLine, sinkLine) {
    const block = enclosingBrace(lines, idx, 0);
    if (!block)
        return false;
    // `if c`, `} else if c` — the arm's own condition.
    let head = block.header.trim();
    if (head.startsWith('}'))
        head = head.slice(1).trimStart();
    if (/^else\s/.test(head))
        head = head.slice(4).trimStart();
    if (!/^if\s/.test(head))
        return false;
    const cond = head.slice(2).trim();
    const end = matchingClose(lines, block.line, block.col);
    if (!end)
        return false;
    if (srcLine - 1 >= block.headerLine || sinkLine - 1 <= end.line)
        return false;
    if (!isDefaultValueTest(cond, variable, 'go'))
        return false;
    // A final `else { … }` that also assigns a literal: both branches constant.
    const literalAssign = new RegExp(`^\\s*${variable}\\s*=\\s*${strLit}\\s*;?\\s*$`);
    let close = end;
    for (let guard = 0; guard < 64; guard++) {
        const rest = lines[close.line].slice(close.col + 1).trim();
        const em = /^else\b\s*(if\b.*)?\{\s*$/.exec(rest);
        if (!em)
            break;
        const openCol = lines[close.line].lastIndexOf('{');
        const next = matchingClose(lines, close.line, openCol);
        if (!next)
            break;
        if (!em[1]) {
            for (let i = close.line + 1; i < next.line; i++) {
                if (literalAssign.test(lines[i]))
                    return false;
            }
            break;
        }
        close = next;
    }
    return true;
}
//# sourceMappingURL=branch-arms.js.map