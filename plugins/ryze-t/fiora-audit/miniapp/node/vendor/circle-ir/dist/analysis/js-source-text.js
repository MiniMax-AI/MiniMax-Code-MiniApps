/**
 * JS/TS source-text helpers shared by the line-scanning detectors: line
 * offsets, bracket matching on literal-masked text, and the spans of function
 * bodies (anonymous callbacks included, which `TypeInfo.methods` does not
 * list).
 */
/** 1-based line of `offset` in a text whose line starts are `starts`. */
export function lineOf(starts, offset) {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= offset)
            lo = mid;
        else
            hi = mid - 1;
    }
    return lo + 1;
}
export function lineStarts(code) {
    const starts = [0];
    for (let i = 0; i < code.length; i++)
        if (code[i] === '\n')
            starts.push(i + 1);
    return starts;
}
/** Index of the bracket closing the one at `open` in literal-masked text, or -1. */
export function closing(masked, open) {
    let depth = 0;
    for (let i = open; i < masked.length; i++) {
        const c = masked[i];
        if (c === '(' || c === '[' || c === '{')
            depth++;
        else if (c === ')' || c === ']' || c === '}') {
            if (--depth === 0)
                return i;
        }
    }
    return -1;
}
/**
 * The function bodies in `masked` (literal-masked code): a `{` after `=>`, or
 * after the `)` of a parameter list (optionally followed by a TypeScript
 * return type) that follows `function`, a function or method name.
 * Control-flow blocks (`if (…) {`) are not bodies.
 */
export function functionBodies(masked, starts) {
    const out = [];
    for (let i = 0; i < masked.length; i++) {
        if (masked[i] !== '{')
            continue;
        let before = masked.slice(Math.max(0, i - 400), i).trimEnd();
        let params;
        if (before.endsWith('=>')) {
            // `(a, b): T =>` — drop a return type after the parameter list.
            before = withoutReturnType(before.slice(0, -2).trimEnd());
            if (before.endsWith(')')) {
                const k = openParen(before);
                params = k >= 0 ? before.slice(k + 1, -1) : undefined;
            }
            else {
                params = trailingIdentifier(before);
            }
        }
        else {
            before = withoutReturnType(before);
            if (before.endsWith(')')) {
                const k = openParen(before);
                let head = before.slice(0, Math.max(0, k)).trimEnd();
                if (head.endsWith('>')) {
                    const lt = head.lastIndexOf('<');
                    if (lt >= 0 && !/[<>()]/.test(head.slice(lt + 1, -1)))
                        head = head.slice(0, lt).trimEnd();
                }
                const word = trailingIdentifier(head);
                if (k >= 0 && word && !NOT_A_FUNCTION.has(word))
                    params = before.slice(k + 1, -1);
            }
        }
        if (params === undefined)
            continue;
        const end = closing(masked, i);
        if (end > i)
            out.push({ startLine: lineOf(starts, i), endLine: lineOf(starts, end), open: i, params });
    }
    return out;
}
/** Keywords whose `(…) {` opens a block, not a function body. */
const NOT_A_FUNCTION = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'return', 'typeof', 'await']);
/** `text` without a TypeScript return type after its last `)`: `(a): Promise<void>` → `(a)`. */
export function withoutReturnType(text) {
    const close = text.lastIndexOf(')');
    if (close < 0 || close === text.length - 1)
        return text;
    const rest = text.slice(close + 1).trimStart();
    if (!rest.startsWith(':') || /[(){}=;]/.test(rest.slice(1)))
        return text;
    return text.slice(0, close + 1);
}
/** Index of the `(` matching the `)` that ends `text`, or -1. */
export function openParen(text) {
    let depth = 0;
    for (let k = text.length - 1; k >= 0; k--) {
        if (text[k] === ')')
            depth++;
        else if (text[k] === '(' && --depth === 0)
            return k;
    }
    return -1;
}
/** The identifier `text` ends with, or undefined. */
export function trailingIdentifier(text) {
    let k = text.length;
    while (k > 0 && /[\w$]/.test(text[k - 1]))
        k--;
    const id = text.slice(k);
    return id !== '' && !/^\d/.test(id) ? id : undefined;
}
/** Line spans of `functionBodies`. */
export function functionSpans(masked, starts) {
    return functionBodies(masked, starts).map(b => [b.startLine, b.endLine]);
}
/**
 * The expression text from column `col` of `lines[i]` when a template literal
 * that opens there is still open at the end of that line:
 *
 *   const html = `
 *     <p>${row.name}</p>`;
 *
 * gives the template through its closing backtick (and the rest of that line
 * up to a `;`). Undefined when nothing stays open at the end of line `i`.
 * `${…}` expressions, nested templates and quoted strings inside them are
 * followed; at most 200 lines are read.
 */
export function jsTemplateContinuation(lines, i, col) {
    /** Open template bodies (`t`) and `${…}` expressions with their `{` depth (`c`). */
    const stack = [];
    let out = '';
    for (let k = i; k < Math.min(lines.length, i + 200); k++) {
        const text = k === i ? (lines[k] ?? '').slice(col) : lines[k] ?? '';
        let quote = null;
        for (let p = 0; p < text.length; p++) {
            const c = text[p];
            const top = stack[stack.length - 1];
            if (top?.kind === 't') {
                if (c === '\\')
                    p++;
                else if (c === '`')
                    stack.pop();
                else if (c === '$' && text[p + 1] === '{') {
                    stack.push({ kind: 'c', depth: 0 });
                    p++;
                }
                continue;
            }
            if (quote) {
                if (c === '\\')
                    p++;
                else if (c === quote)
                    quote = null;
                continue;
            }
            if (c === "'" || c === '"') {
                quote = c;
                continue;
            }
            if (c === '`') {
                stack.push({ kind: 't' });
                continue;
            }
            if (top?.kind === 'c') {
                if (c === '{')
                    top.depth++;
                else if (c === '}') {
                    if (top.depth === 0)
                        stack.pop();
                    else
                        top.depth--;
                }
                continue;
            }
            // Statement level: the expression ends at `;` or a line comment.
            if (c === ';' || (c === '/' && text[p + 1] === '/'))
                return k === i ? undefined : out + text.slice(0, p);
        }
        if (stack.length === 0)
            return k === i ? undefined : out + text;
        out += text + '\n';
    }
    return undefined;
}
//# sourceMappingURL=js-source-text.js.map