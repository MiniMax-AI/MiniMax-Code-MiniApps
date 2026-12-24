/**
 * Python names derived from a value by a text-level walk over a function
 * body, for the language without a data-flow graph: `payload =
 * request.get_json()`, `data = schema.load(payload)`, `url = data.pop('u')`.
 * Shared by the cross-file resolver (does a value reach a call or a sink?) and
 * the trace steps (which assignments carry it there?).
 */
/**
 * Python expression text with string literals blanked, keeping the holes of
 * f-strings (`f"x {name}"` → ` name `), so identifiers inside quotes do not count.
 */
function pythonCodeText(text) {
    return text.replace(/([rRbBuUfF]{0,2})("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g, (_m, prefix, body) => /f/i.test(prefix) ? ` ${[...body.matchAll(/\{([^{}]*)\}/g)].map(x => x[1]).join(' ')} ` : ' ');
}
/** `text` with every call to one of `names` (its arguments included) blanked. */
export function blankCalls(text, names) {
    let out = text;
    for (const name of names) {
        const re = new RegExp(`(?<![\\p{L}\\p{N}_])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\(`, 'gu');
        for (let m = re.exec(out); m; m = re.exec(out)) {
            let depth = 0;
            let end = out.length;
            for (let i = m.index + m[0].length - 1; i < out.length; i++) {
                if (out[i] === '(')
                    depth++;
                else if (out[i] === ')' && --depth === 0) {
                    end = i + 1;
                    break;
                }
            }
            out = out.slice(0, m.index) + ' '.repeat(end - m.index) + out.slice(end);
            re.lastIndex = m.index;
        }
    }
    return out;
}
/** Bare names of the sanitizer calls on each line of `ir` that cover `sinkType` (`shlex.quote()` → `quote`). */
export function pythonSanitizerNamesFor(ir, sinkType) {
    const byLine = new Map();
    for (const sa of ir.taint.sanitizers ?? []) {
        if (!sa.sanitizes.includes(sinkType))
            continue;
        const method = (sa.method ?? '').trim();
        const name = (method.endsWith('()') ? method.slice(0, -2) : method).split('.').pop()?.trim() ?? '';
        if (PY_IDENTIFIER.test(name))
            byLine.set(sa.line, [...(byLine.get(sa.line) ?? []), name]);
    }
    return line => byLine.get(line) ?? [];
}
/** Does Python `text` name one of `names` outside string literal text and outside calls to `sanitizers`? */
export function pythonMentions(text, names, sanitizers) {
    for (const id of blankCalls(pythonCodeText(text), sanitizers).match(/[\p{L}_][\p{L}\p{N}_]*/gu) ?? []) {
        if (names.has(id))
            return true;
    }
    return false;
}
/** The names of `names` that Python `text` names, as `pythonMentions` reads it. */
export function pythonMentionedNames(text, names, sanitizers) {
    const out = new Set();
    for (const id of blankCalls(pythonCodeText(text), sanitizers).match(/[\p{L}_][\p{L}\p{N}_]*/gu) ?? []) {
        if (names.has(id))
            out.add(id);
    }
    return [...out];
}
/** A whole Python identifier. */
export const PY_IDENTIFIER = /^[\p{L}_][\p{L}\p{N}_]*$/u;
/** A Python right-hand side that is only a literal (`"x"`, `'x'`, `42`, `None`, `True`). */
const PY_LITERAL_RHS = /^\s*(?:[rRbBuU]{0,2}(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|-?\d+(?:\.\d+)?|None|True|False)\s*$/;
/** Most physical lines one Python statement is read across. */
const PY_MAX_STATEMENT_LINES = 40;
/**
 * The Python statement that starts on 1-based line `ln`, comments dropped and
 * its continuation lines joined with a space: lines inside open brackets, after
 * a trailing backslash, or inside a triple-quoted string. `last` is the last
 * line it takes. A character scan, so a `#` or bracket inside a string literal
 * does not count.
 */
export function pythonLogicalLine(lines, ln) {
    let depth = 0;
    let triple = null;
    let text = '';
    let last = ln;
    for (let cur = ln; cur <= lines.length && cur < ln + PY_MAX_STATEMENT_LINES; cur++) {
        const raw = lines[cur - 1] ?? '';
        let code = '';
        let i = 0;
        while (i < raw.length) {
            const c = raw[i];
            if (triple !== null) {
                if (raw.startsWith(triple, i)) {
                    code += triple;
                    i += 3;
                    triple = null;
                    continue;
                }
                code += c === '\\' ? raw.slice(i, i + 2) : c;
                i += c === '\\' ? 2 : 1;
                continue;
            }
            if (c === '#')
                break;
            if (c === '"' || c === "'") {
                if (raw.startsWith(c.repeat(3), i)) {
                    triple = c.repeat(3);
                    code += triple;
                    i += 3;
                    continue;
                }
                let j = i + 1;
                while (j < raw.length && raw[j] !== c)
                    j += raw[j] === '\\' ? 2 : 1;
                code += raw.slice(i, j + 1);
                i = j + 1;
                continue;
            }
            if (c === '(' || c === '[' || c === '{')
                depth++;
            else if ((c === ')' || c === ']' || c === '}') && depth > 0)
                depth--;
            code += c;
            i++;
        }
        last = cur;
        const backslash = triple === null && code.trimEnd().endsWith('\\');
        if (backslash)
            code = code.trimEnd().slice(0, -1);
        text = cur === ln ? code : `${text} ${code.trim()}`;
        if (triple === null && depth === 0 && !backslash)
            break;
    }
    return { text, last };
}
/**
 * Python names derived from `seeds` by one forward, text-level walk over the
 * 1-based lines `from..to`: an assignment (`=`, `+=`, `%=`, annotated or
 * tuple target) whose right-hand side names a derived name, the target of a
 * `for` over one, and the `as` target of a `with` over one. String literal
 * text is not a use (an f-string hole is), nor is anything inside a call to a
 * sanitizer `sanitizersAt` gives for that line. A literal assigned at no more
 * indentation than the first line walked overwrites the name. Each derivation
 * is appended to `trace` when one is given.
 */
export function pythonDerivedNames(lines, from, to, seeds, sanitizersAt, trace) {
    const names = new Set(seeds);
    const first = lines[from - 1] ?? '';
    const baseIndent = first.length - first.trimStart().length;
    for (let ln = from; ln <= to && ln <= lines.length; ln++) {
        const raw = lines[ln - 1] ?? '';
        // One statement, with its continuation lines: `query = (` … `).format(a, b)`.
        const { text, last } = pythonLogicalLine(lines, ln);
        const sans = [];
        for (let k = ln; k <= last; k++)
            sans.push(...sanitizersAt(k));
        const start = ln;
        ln = last;
        const targets = [];
        /** The right-hand side the targets are bound from, for `trace`. */
        let rhs = '';
        const assign = /^\s*([\p{L}_][\p{L}\p{N}_]*(?:\s*,\s*[\p{L}_][\p{L}\p{N}_]*)*)\s*(?::[^=]*)?([+%]?=)(?!=)(.*)$/u.exec(text);
        if (assign) {
            if (pythonMentions(assign[3], names, sans)) {
                targets.push(...assign[1].split(','));
                rhs = assign[3];
            }
            else if (assign[2] === '=' && PY_LITERAL_RHS.test(assign[3]) && raw.length - raw.trimStart().length <= baseIndent) {
                for (const t of assign[1].split(','))
                    names.delete(t.trim());
            }
        }
        let head = text.trimStart();
        if (head.startsWith('async '))
            head = head.slice(6).trimStart();
        const colon = head.lastIndexOf(':');
        // `for a, b in rows:`
        if (/^for\s/.test(head)) {
            const inAt = head.search(/\sin\s/);
            if (inAt > 3 && colon > inAt && pythonMentions(head.slice(inAt + 4, colon), names, sans)) {
                targets.push(...head.slice(4, inAt).replace(/[()[\]]/g, '').split(','));
                rhs = head.slice(inAt + 4, colon);
            }
        }
        // `with open(p) as fh, x as y:`
        if (/^with\s/.test(head) && colon > 5) {
            for (const item of head.slice(5, colon).split(',')) {
                const asAt = item.lastIndexOf(' as ');
                const target = asAt >= 0 ? item.slice(asAt + 4).trim() : '';
                if (PY_IDENTIFIER.test(target) && pythonMentions(item.slice(0, asAt), names, sans)) {
                    targets.push(target);
                    rhs += ` ${item.slice(0, asAt)}`;
                }
            }
        }
        const bound = targets.map(t => t.trim()).filter(t => t !== '');
        if (trace && bound.length > 0)
            trace.push({ line: start, targets: bound, from: pythonMentionedNames(rhs, names, sans) });
        for (const t of bound)
            names.add(t);
    }
    return names;
}
//# sourceMappingURL=python-derived-names.js.map