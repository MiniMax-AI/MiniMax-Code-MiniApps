import { firstRebind } from './rust-literal-guard-rebind.js';
const CREDITED_TYPES = [
    'command_injection', 'path_traversal', 'sql_injection', 'ssrf', 'open_redirect',
    'xss', 'code_injection', 'ldap_injection', 'xpath_injection', 'log_injection',
    'trust_boundary', 'external_taint_escape',
];
/** `code` with comments blanked and string / char literal bodies replaced by spaces (same length). */
function maskRust(code) {
    const out = code.split('');
    const n = code.length;
    const blank = (from, to) => {
        for (let k = from; k < to; k++)
            if (out[k] !== '\n')
                out[k] = ' ';
    };
    let i = 0;
    while (i < n) {
        const c = code[i];
        if (c === '/' && code[i + 1] === '/') {
            let j = i;
            while (j < n && code[j] !== '\n')
                j++;
            blank(i, j);
            i = j;
        }
        else if (c === '/' && code[i + 1] === '*') {
            let j = i + 2;
            let depth = 1;
            while (j < n && depth > 0) {
                if (code[j] === '/' && code[j + 1] === '*') {
                    depth++;
                    j += 2;
                }
                else if (code[j] === '*' && code[j + 1] === '/') {
                    depth--;
                    j += 2;
                }
                else
                    j++;
            }
            blank(i, j);
            i = j;
        }
        else if (c === 'r' && /^r#*"/.test(code.slice(i, i + 12)) && !/[\w]/.test(code[i - 1] ?? ' ')) {
            const hashes = /^r(#*)"/.exec(code.slice(i, i + 12))[1].length;
            const close = '"' + '#'.repeat(hashes);
            const end = code.indexOf(close, i + 2 + hashes);
            const j = end === -1 ? n : end + close.length;
            blank(i + 2 + hashes, Math.max(i + 2 + hashes, j - close.length));
            i = j;
        }
        else if (c === '"') {
            let j = i + 1;
            while (j < n && code[j] !== '"')
                j += code[j] === '\\' ? 2 : 1;
            blank(i + 1, j);
            i = j + 1;
        }
        else if (c === "'") {
            // A char literal ('x', '\n', '\u{..}'), not a lifetime ('a).
            const m = /^'(?:\\(?:u\{[0-9a-fA-F]+\}|x[0-9a-fA-F]{2}|.)|[^\\'])'/.exec(code.slice(i, i + 14));
            if (m) {
                blank(i + 1, i + m[0].length - 1);
                i += m[0].length;
            }
            else
                i++;
        }
        else
            i++;
    }
    return out.join('');
}
/** Index of the `}` matching the `{` at `open` in `masked`, or -1. */
function matchBrace(masked, open) {
    let depth = 0;
    for (let i = open; i < masked.length; i++) {
        if (masked[i] === '{')
            depth++;
        else if (masked[i] === '}' && --depth === 0)
            return i;
    }
    return -1;
}
const STR = String.raw `"(?:[^"\\]|\\.)*"`;
const VAR = String.raw `([A-Za-z_]\w*)(?:\s*\.\s*as_str\s*\(\s*\))?`;
/** The guarded variable when `cond` is a literal allow-list rejection condition, else null. */
function guardedVariable(cond) {
    const c = cond.trim();
    let m;
    // `!matches!(x, "a" | "b")`
    if ((m = new RegExp(String.raw `^!\s*matches!\s*\(\s*${VAR}\s*,\s*((?:\|\s*)?${STR}(?:\s*\|\s*${STR})*)\s*,?\s*\)$`).exec(c))) {
        return m[1];
    }
    // `!["a", "b"].contains(&x)`
    if ((m = new RegExp(String.raw `^!\s*\[\s*${STR}(?:\s*,\s*${STR})*\s*,?\s*\]\s*\.\s*contains\s*\(\s*&\s*${VAR}\s*\)$`).exec(c))) {
        return m[1];
    }
    // `!(x == "a" || x == "b")`
    if ((m = /^!\s*\(([\s\S]*)\)$/.exec(c))) {
        return chain(m[1], '||', '==');
    }
    // `x != "a" && x != "b"`
    return chain(c, '&&', '!=');
}
/** Terms joined by `joiner`, each `V op "lit"` or `"lit" op V` with one shared V. */
function chain(text, joiner, op) {
    const other = joiner === '||' ? '&&' : '||';
    if (text.includes(other) || /[()]/.test(text.replace(/\.\s*as_str\s*\(\s*\)/g, '').replace(new RegExp(STR, 'g'), '""'))) {
        return null;
    }
    let name = null;
    const parts = text.split(joiner);
    for (const part of parts) {
        const t = part.trim();
        const m = new RegExp(String.raw `^(?:${VAR}\s*${op}\s*${STR}|${STR}\s*${op}\s*${VAR})$`).exec(t);
        if (!m)
            return null;
        const v = m[1] ?? m[2];
        if (name !== null && v !== name)
            return null;
        name = v;
    }
    return name;
}
const KEYWORDS = new Set([
    'let', 'mut', 'ref', 'as', 'if', 'else', 'return', 'true', 'false', 'self', 'move', 'in', 'for',
    'while', 'loop', 'match', 'fn', 'pub', 'use', 'mod', 'const', 'static', 'unsafe', 'where', 'dyn',
    'impl', 'break', 'continue', 'crate', 'super', 'async', 'await', 'box', 'type', 'struct', 'enum',
    'str', 'u8', 'u16', 'u32', 'u64', 'usize', 'i8', 'i16', 'i32', 'i64', 'isize', 'bool', 'char', 'f32', 'f64',
]);
/**
 * True when the (masked) `line` reads a value other than `name`: another
 * local, a lower-case free or module-qualified call (`std::env::args()`), or
 * an inline format argument (`{other}`). Method names, associated functions
 * of a type (`Command::new`), macros, type names and closure parameters are
 * not values.
 */
function readsOtherValue(original, masked, name) {
    for (const m of original.matchAll(new RegExp(STR, 'g'))) {
        for (const f of m[0].matchAll(/(?<!\{)\{([A-Za-z_]\w*)(?:[:}])/g))
            if (f[1] !== name)
                return true;
    }
    const closureParams = new Set();
    for (const m of masked.matchAll(/\|\s*([\w\s,&:()]*?)\s*\|/g)) {
        for (const p of m[1].matchAll(/[A-Za-z_]\w*/g))
            closureParams.add(p[0]);
    }
    const re = /[A-Za-z_]\w*/g;
    let m;
    while ((m = re.exec(masked)) !== null) {
        const id = m[0];
        const before = masked.slice(0, m.index);
        const after = masked.slice(m.index + id.length);
        if (id === name || KEYWORDS.has(id) || closureParams.has(id))
            continue;
        if (/\.\s*$/.test(before))
            continue; // method or field
        if (/^\s*!/.test(after) && !/^\s*!=/.test(after))
            continue; // macro
        if (/[A-Z]/.test(id[0]))
            continue; // type, variant, constant
        if (/(?:\blet\s+(?:mut\s+)?)$/.test(before))
            continue; // the binding being introduced
        if (/::\s*$/.test(before))
            continue; // path tail (`io::stdin` handled by its head)
        return true; // other local, free call, module path
    }
    return false;
}
/**
 * `&mut` parameter only: the bare name passed as a call argument can be
 * mutated by the callee (checked per line).
 */
function passesMutParam(line, n) {
    if (!new RegExp(String.raw `(?<![\w.])(?:[A-Za-z_]\w*(?:\s*::\s*[A-Za-z_]\w*)*)\s*\((?:[^)]*,\s*)?${n}\b`).test(line))
        return false;
    // Exclude method calls on name itself (`name.foo(`), handled by firstRebind.
    return !new RegExp(String.raw `\b${n}\s*\.\s*\w+\s*\(`).test(line) || new RegExp(String.raw `(?<![\w.])\w+\s*\(\s*${n}\b`).test(line);
}
/** `let bound = if <allowlist contains var> { var } else { <literal-only> };` */
function findRustAllowlistTernarySanitizers(code) {
    const masked = maskRust(code);
    const origLines = code.split('\n');
    const maskedLines = masked.split('\n');
    const out = [];
    const allowlistVar = (cond) => {
        const c = cond.trim();
        let m = new RegExp(String.raw `^!?(\w+)\s*\.\s*contains\s*\(\s*&\s*(\w+)(?:\s*\.\s*as_str\s*\(\s*\))?\s*\)$`).exec(c);
        if (m)
            return m[2];
        if ((m = new RegExp(String.raw `^!\s*\[\s*${STR}(?:\s*,\s*${STR})*\s*,?\s*\]\s*\.\s*contains\s*\(\s*&\s*${VAR}\s*\)$`).exec(c))) {
            return m[1];
        }
        return guardedVariable(c);
    };
    const LITERAL_CHAIN = new Set(['to_string', 'into', 'to_owned', 'clone']);
    const literalOnly = (block) => {
        const maskedB = maskRust(block.trim());
        if (!maskedB.trim())
            return false;
        const re = /[A-Za-z_]\w*/g;
        let m;
        while ((m = re.exec(maskedB)) !== null) {
            const id = m[0];
            if (KEYWORDS.has(id) || /[A-Z]/.test(id[0]) || LITERAL_CHAIN.has(id))
                continue;
            return false;
        }
        return true;
    };
    const usesOnlyVar = (block, name) => {
        const b = block.trim();
        if (!b)
            return false;
        const maskedB = maskRust(b);
        const re = new RegExp(String.raw `(?<![\w.])${name}\b`);
        if (!re.test(maskedB))
            return false;
        return !readsOtherValue(b, maskedB, name);
    };
    for (const m of masked.matchAll(/\blet\s+(\w+)\s*=\s*if\b/g)) {
        const bound = m[1];
        const at = m.index + m[0].length - 2;
        let depth = 0;
        let open = -1;
        for (let i = at + 2; i < masked.length; i++) {
            const ch = masked[i];
            if (ch === '(' || ch === '[')
                depth++;
            else if (ch === ')' || ch === ']')
                depth--;
            else if (ch === '{' && depth === 0) {
                open = i;
                break;
            }
            else if (ch === ';' || ch === '}')
                break;
        }
        if (open < 0)
            continue;
        const cond = code.slice(at + 2, open).trim();
        const guarded = allowlistVar(cond);
        if (!guarded)
            continue;
        const thenClose = matchBrace(masked, open);
        if (thenClose < 0)
            continue;
        const thenBody = code.slice(open + 1, thenClose);
        if (!/^\s*else\b/.test(masked.slice(thenClose + 1, thenClose + 10)))
            continue;
        const elseOpen = masked.indexOf('{', thenClose + 1);
        if (elseOpen < 0)
            continue;
        const elseClose = matchBrace(masked, elseOpen);
        if (elseClose < 0)
            continue;
        const elseBody = code.slice(elseOpen + 1, elseClose);
        const inverted = /^\s*!/.test(cond);
        const ok = inverted
            ? literalOnly(thenBody) && usesOnlyVar(elseBody, guarded)
            : usesOnlyVar(thenBody, guarded) && literalOnly(elseBody);
        if (!ok)
            continue;
        const assignLine = masked.slice(0, at).split('\n').length;
        const mention = new RegExp(String.raw `(?<![\w.])${bound}\b`);
        for (let l = assignLine; l < origLines.length; l++) {
            if (!mention.test(maskedLines[l]))
                continue;
            out.push({
                type: 'rust_allowlist_ternary',
                method: 'guard',
                line: l + 1,
                sanitizes: CREDITED_TYPES,
            });
        }
    }
    return out;
}
export function findRustLiteralEqualityGuardSanitizers(code) {
    const masked = maskRust(code);
    const origLines = code.split('\n');
    const maskedLines = masked.split('\n');
    const lineStarts = [];
    for (let i = 0, off = 0; i < origLines.length; i++) {
        lineStarts.push(off);
        off += origLines[i].length + 1;
    }
    const lineOf = (idx) => {
        let lo = 0, hi = lineStarts.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (lineStarts[mid] <= idx)
                lo = mid;
            else
                hi = mid - 1;
        }
        return lo; // 0-based
    };
    const out = [];
    for (const ifm of masked.matchAll(/\bif\b/g)) {
        const at = ifm.index;
        if (/\belse\s*$/.test(masked.slice(Math.max(0, at - 12), at)))
            continue;
        if (/\blet\b/.test(masked.slice(at + 2, at + 8)))
            continue; // `if let`
        // Condition: up to the `{` that opens the block, at bracket depth 0.
        let depth = 0;
        let open = -1;
        for (let i = at + 2; i < masked.length; i++) {
            const ch = masked[i];
            if (ch === '(' || ch === '[')
                depth++;
            else if (ch === ')' || ch === ']')
                depth--;
            else if (ch === '{' && depth === 0) {
                open = i;
                break;
            }
            else if (ch === ';' || ch === '}')
                break;
        }
        if (open < 0)
            continue;
        const name = guardedVariable(code.slice(at + 2, open));
        if (name === null)
            continue;
        const close = matchBrace(masked, open);
        if (close < 0)
            continue;
        if (/^\s*else\b/.test(masked.slice(close + 1, close + 12)))
            continue;
        // The block must reject at its own top level (not inside an inner branch).
        // Strip nested braces and braceless closure bodies (`|…| expr`) so a
        // `return` inside a closure does not count as the guard rejecting.
        const body = masked.slice(open + 1, close).split('');
        for (let i = 0, d = 0; i < body.length; i++) {
            if (body[i] === '{') {
                d++;
                body[i] = ' ';
            }
            else if (body[i] === '}') {
                d--;
                body[i] = ' ';
            }
            else if (d > 0 && body[i] !== '\n')
                body[i] = ' ';
        }
        let bodyText = body.join('');
        bodyText = bodyText.replace(/\|\s*[\w\s,&:()]*?\s*\|\s*[^;{}]*/g, ' ');
        if (!/(?<![\w.#])(?:return\b|panic\s*!|unreachable\s*!|bail\s*!|(?:std\s*::\s*)?process\s*::\s*exit\s*\()/.test(bodyText))
            continue;
        // Credit region: after the guard block to the end of the enclosing block.
        let end = masked.length;
        for (let i = close + 1, d = 0; i < masked.length; i++) {
            if (masked[i] === '{')
                d++;
            else if (masked[i] === '}' && --d < 0) {
                end = i;
                break;
            }
        }
        // Is the guarded binding a `&mut` parameter of the enclosing function?
        let mutParam = false;
        {
            const before = masked.slice(0, at);
            let fnOpen = -1;
            for (const m of before.matchAll(/\bfn\s+\w+\s*(?:<[^>]*>)?\s*\(/g))
                fnOpen = m.index + m[0].length - 1;
            if (fnOpen >= 0) {
                let depth = 1, fnClose = -1;
                for (let i = fnOpen + 1; i < at; i++) {
                    if (masked[i] === '(')
                        depth++;
                    else if (masked[i] === ')' && --depth === 0) {
                        fnClose = i;
                        break;
                    }
                }
                if (fnClose > fnOpen) {
                    const params = masked.slice(fnOpen + 1, fnClose);
                    mutParam = new RegExp(String.raw `\b${name}\s*:\s*&(?:\s*'\w+)?\s*mut\b`).test(params);
                }
            }
        }
        // Could the binding be `mut`? Any `mut name` / `name: &mut` before the
        // guard counts (wider than needed, which only ends the credit sooner).
        const mutBinding = mutParam || new RegExp(String.raw `\bmut\s+${name}\b|\b${name}\s*:\s*&(?:\s*'\w+)?\s*mut\b`).test(masked.slice(0, at));
        // Whole lines after the guard's closing line, up to the line before the
        // enclosing block's closing brace (or the end of the file).
        const firstLine = lineOf(close) + 1;
        const lastLine = end === masked.length ? origLines.length - 1 : lineOf(end) - 1;
        let stop = lastLine + 1;
        // A rebind or mutation ends the credit (scanned over the whole region, so a
        // pattern or parameter list wrapped over lines is seen in one piece);
        // inside a later loop it ends at the loop.
        let rebindLine = lastLine + 1;
        const rb = firstRebind(masked, close + 1, end, name, { mutBinding });
        if (rb >= 0)
            rebindLine = lineOf(rb);
        if (mutParam) {
            for (let l = firstLine; l < rebindLine && l <= lastLine; l++) {
                if (passesMutParam(maskedLines[l], name)) {
                    rebindLine = l;
                    break;
                }
            }
        }
        if (rebindLine <= lastLine) {
            const l = rebindLine;
            stop = l;
            for (const lp of masked.slice(close + 1, end).matchAll(/\b(?:for|while|loop)\b[^{;]*\{/g)) {
                const lpOpen = close + 1 + lp.index + lp[0].length - 1;
                const lpClose = matchBrace(masked, lpOpen);
                const lpLine = lineOf(lpOpen);
                if (lpClose >= 0 && lineOf(lpClose) >= l && lpLine <= l)
                    stop = Math.min(stop, lpLine);
            }
        }
        const mention = new RegExp(String.raw `(?<![\w.])${name}\b`);
        for (let l = firstLine; l < stop && l <= lastLine; l++) {
            if (!mention.test(maskedLines[l]))
                continue;
            // Evaluate "reads another value" over the whole statement that contains
            // this mention (up to a terminating `;` or the matching close of the
            // enclosing call), not only the single line the name sits on.
            // The line itself is checked too, so a second statement on the same
            // line (`a(tool); b(other);`) also ends the credit for that line.
            const stmt = statementSpan(code, masked, lineStarts[l], end);
            if (readsOtherValue(stmt.orig, stmt.masked, name))
                continue;
            if (readsOtherValue(origLines[l], maskedLines[l], name))
                continue;
            out.push({
                type: 'rust_literal_equality_guard',
                method: 'guard',
                line: l + 1,
                sanitizes: CREDITED_TYPES,
            });
        }
    }
    return [...out, ...findRustAllowlistTernarySanitizers(code)];
}
/**
 * Exact text of the statement that contains `lineStart` (absolute index),
 * clipped to `endIdx`. Walks back to the previous `;` / `{` / `}` at depth 0
 * and forward to a terminating `;` (or unmatched closer), so a multi-line
 * `format!(…, tool, extra)` is considered as one statement without pulling in
 * the enclosing function signature.
 */
function statementSpan(code, masked, lineStart, endIdx) {
    // Walk back to the previous statement boundary at bracket depth 0.
    let start = lineStart;
    let depth = 0;
    for (let i = lineStart - 1; i >= 0; i--) {
        const ch = masked[i];
        if (ch === ')' || ch === ']')
            depth++;
        else if (ch === '(' || ch === '[') {
            if (depth === 0) {
                start = i + 1;
                break;
            }
            depth--;
        }
        else if (ch === '}') {
            if (depth === 0) {
                start = i + 1;
                break;
            }
            depth++; // matching an earlier `{` when walking back through nested blocks
        }
        else if (ch === '{') {
            if (depth === 0) {
                start = i + 1;
                break;
            }
            depth--;
        }
        else if (ch === ';' && depth === 0) {
            start = i + 1;
            break;
        }
        if (i === 0)
            start = 0;
    }
    // Walk forward to terminating `;` at depth 0, or stop at `endIdx` / unmatched `}`.
    depth = 0;
    let stop = Math.min(endIdx, masked.length);
    for (let i = start; i < stop; i++) {
        const ch = masked[i];
        if (ch === '(' || ch === '[')
            depth++;
        else if (ch === ')' || ch === ']') {
            if (depth === 0) {
                stop = i;
                break;
            }
            depth--;
        }
        else if (ch === '{')
            depth++;
        else if (ch === '}') {
            if (depth === 0) {
                stop = i;
                break;
            }
            depth--;
        }
        else if (ch === ';' && depth === 0) {
            stop = i + 1;
            break;
        }
    }
    return {
        orig: code.slice(start, stop),
        masked: masked.slice(start, stop),
    };
}
//# sourceMappingURL=rust-literal-guard.js.map