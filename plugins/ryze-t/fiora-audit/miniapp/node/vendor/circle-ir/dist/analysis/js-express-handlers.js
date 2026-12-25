/**
 * JS/TS: Express route and middleware registrations, read from source text.
 *
 * A registration is `R.<verb>(path, ...handlers)` (`get`, `post`, `put`,
 * `patch`, `delete`, `all`, `head`, `options`), `R.use(...handlers)` or
 * `R.route(path).<verb>(...handlers)`, where `R` is an Express application or
 * router:
 *
 *   - a name or `this.<name>` bound to `express()`, `express.Router()`,
 *     `Router()`, `require('express')()` or `require('express').Router()`;
 *   - in a file that imports `express`, also a name the file does not bind to
 *     some other value (a parameter, an imported `app` or `router`).
 *
 * The handlers are the arguments after the path: inline functions, and names
 * or member references (`list`, `users.list`, `this.list`), also wrapped in a
 * call (`asyncHandler(users.list)`).
 */
import { maskLiterals } from './passes/prototype-pollution-pass.js';
import { closing } from './js-source-text.js';
import { resolveJsRelativeModule } from './js-project-modules.js';
const VERBS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all', 'head', 'options']);
/** Does the file import or require `express` for a value (not `import type`)? */
export function importsExpress(code) {
    if (/\brequire\s*\(\s*['"]express['"]\s*\)/.test(code))
        return true;
    for (const m of code.matchAll(/\bfrom\s*['"]express['"]/g)) {
        // The statement the `from` ends: not an `import type { … }`.
        const at = code.lastIndexOf('import', m.index);
        if (at >= 0 && !/^import\s+type\s/.test(code.slice(at, at + 20)))
            return true;
    }
    return false;
}
/** Right-hand sides that build an Express application or router. */
const EXPRESS_FACTORY = /^(?:new\s+)?(?:express(?:\s*\.\s*Router)?|Router|require\s*\(\s*['"]express['"]\s*\)(?:\s*\.\s*Router)?)\s*\(/;
/**
 * The names (and `this.<name>`s) the file binds, with whether the bound value
 * is an Express application or router.
 */
function bindings(code, masked) {
    const out = new Map();
    const re = /(?<![\w$.])(?:(?:const|let|var)\s+([A-Za-z_$][\w$]*)(?:\s*:[^=;\n]*[^=;\n\s])?|(this\s*\.\s*[A-Za-z_$][\w$]*))\s*=(?![=>])/g;
    for (const m of masked.matchAll(re)) {
        const name = (m[1] ?? m[2]).replace(/\s+/g, '');
        const rhs = code.slice(m.index + m[0].length, m.index + m[0].length + 80).trimStart();
        const express = EXPRESS_FACTORY.test(rhs);
        out.set(name, (out.get(name) ?? false) || express);
    }
    return out;
}
/** The receiver expression that ends just before offset `at` in masked text (`router.route(…)`, `this.app`). */
function receiverBefore(masked, at) {
    let k = at;
    for (;;) {
        while (k > 0 && /\s/.test(masked[k - 1]))
            k--;
        if (masked[k - 1] === ')') {
            let depth = 0;
            let j = k - 1;
            for (; j >= 0; j--) {
                if (masked[j] === ')')
                    depth++;
                else if (masked[j] === '(' && --depth === 0)
                    break;
            }
            if (j < 0)
                break;
            k = j;
            continue;
        }
        const end = k;
        while (k > 0 && /[\w$]/.test(masked[k - 1]))
            k--;
        if (k === end)
            break;
        let d = k;
        while (d > 0 && /\s/.test(masked[d - 1]))
            d--;
        if (masked[d - 1] !== '.')
            break;
        k = masked[d - 2] === '?' ? d - 2 : d - 1;
    }
    return masked.slice(k, at).replace(/\s+/g, '');
}
/** Top-level argument ranges of the call whose `(` is at `open`. */
function argRanges(masked, open, close) {
    const out = [];
    let depth = 0;
    let start = open + 1;
    for (let i = open + 1; i < close; i++) {
        const c = masked[i];
        if (c === '(' || c === '[' || c === '{')
            depth++;
        else if (c === ')' || c === ']' || c === '}')
            depth--;
        else if (c === ',' && depth === 0) {
            out.push([start, i]);
            start = i + 1;
        }
    }
    if (masked.slice(start, close).trim() !== '')
        out.push([start, close]);
    return out;
}
const INLINE_FUNCTION = /^(?:async\s+)?(?:function\b|\([^]*?\)\s*(?::[^=]*)?=>|[A-Za-z_$][\w$]*\s*=>)/;
const REFERENCE = /^(?:[A-Za-z_$][\w$.]*\s*\(\s*)*((?:this\s*\.\s*)?[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*(?:\)\s*)*$/;
/** The Express registrations of a JS/TS file (see the module comment). */
export function expressRegistrations(code, maskedCode) {
    const out = { inline: [], refs: [] };
    if (!/\.\s*(?:get|post|put|patch|delete|all|head|options|use)\s*\(/.test(code))
        return out;
    const masked = maskedCode ?? maskLiterals(code);
    const fileImportsExpress = importsExpress(code);
    const bound = bindings(code, masked);
    const isExpress = (head) => {
        const b = bound.get(head);
        return b === true || (b === undefined && fileImportsExpress);
    };
    for (const m of masked.matchAll(/\.\s*(get|post|put|patch|delete|all|head|options|use)\s*\(/g)) {
        const method = m[1];
        const recv = receiverBefore(masked, m.index);
        const head = /^(this\.[A-Za-z_$][\w$]*|[A-Za-z_$][\w$]*)/.exec(recv)?.[1];
        if (!head || !isExpress(head))
            continue;
        // Between the head and the verb only `.route(path)` and earlier verbs of one chain.
        const middle = recv.slice(head.length);
        if (middle !== '' && !/^(?:\.(?:route|get|post|put|patch|delete|all|head|options|use)\([^]*\))+$/.test(middle))
            continue;
        const open = m.index + m[0].length - 1;
        const close = closing(masked, open);
        if (close < 0)
            continue;
        const args = argRanges(masked, open, close);
        // `app.get('setting')` reads a setting: a verb registers with a path and a
        // handler, except on `route(path)`, which took the path.
        const onRoute = middle.startsWith('.route(');
        const handlers = VERBS.has(method) && !onRoute ? (args.length >= 2 ? args.slice(1) : []) : args;
        for (const [s, e] of handlers) {
            const text = masked.slice(s, e).trim();
            const items = text.startsWith('[') && text.endsWith(']') ? argRanges(masked, s + masked.slice(s, e).indexOf('['), s + masked.slice(s, e).lastIndexOf(']')) : [[s, e]];
            for (const [is, ie] of items) {
                const t = masked.slice(is, ie).trim();
                if (INLINE_FUNCTION.test(t) || /^[A-Za-z_$][\w$.]*\s*\(\s*(?:async\s+)?(?:function\b|\(|[A-Za-z_$][\w$]*\s*=>)/.test(t)) {
                    out.inline.push([is, ie]);
                    continue;
                }
                const ref = REFERENCE.exec(t);
                if (ref)
                    out.refs.push(ref[1].replace(/\s+/g, ''));
            }
        }
    }
    return out;
}
/**
 * For each JS/TS file of a project, the names of its functions and methods
 * that another file registers as Express handlers through an import:
 * `router.get('/u', users.list)` with `users` imported from `./users` names
 * `list` in that file; `router.get('/u', list)` with `{ list }` imported
 * names `list`; a default import names the file's default-exported function.
 */
export function projectExpressHandlers(files, sourceLines) {
    const out = new Map();
    const js = files.filter(f => f.analysis.meta.language === 'javascript' || f.analysis.meta.language === 'typescript');
    const known = new Set(js.map(f => f.file));
    const add = (file, name) => {
        const set = out.get(file) ?? new Set();
        set.add(name);
        out.set(file, set);
    };
    for (const f of js) {
        const lines = sourceLines.get(f.file);
        if (!lines)
            continue;
        const { refs } = expressRegistrations(lines.join('\n'));
        for (const ref of refs) {
            if (ref.startsWith('this.'))
                continue;
            const [head, ...rest] = ref.split('.');
            const member = rest[rest.length - 1];
            const imp = (f.analysis.imports ?? []).find(i => !i.is_type_only && (i.alias ?? i.imported_name) === head && i.from_package);
            if (!imp?.from_package)
                continue;
            const target = resolveJsRelativeModule(f.file, imp.from_package, known);
            if (!target || target === f.file)
                continue;
            if (member)
                add(target, member);
            else if (imp.imported_name === 'default') {
                const name = defaultExportName(sourceLines.get(target) ?? []);
                if (name)
                    add(target, name);
            }
            else if (!imp.is_wildcard)
                add(target, imp.imported_name);
        }
    }
    return out;
}
/** The name of a module's default-exported function (`export default function list`, `export default list`, `module.exports = list`). */
function defaultExportName(lines) {
    const code = lines.join('\n');
    const m = /export\s+default\s+(?:async\s+)?function(?:\s*\*)?\s*([A-Za-z_$][\w$]*)|export\s+default\s+([A-Za-z_$][\w$]*)[ \t]*;?$|module\.exports\s*=\s*([A-Za-z_$][\w$]*)[ \t]*;?$/m.exec(code);
    return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
}
//# sourceMappingURL=js-express-handlers.js.map