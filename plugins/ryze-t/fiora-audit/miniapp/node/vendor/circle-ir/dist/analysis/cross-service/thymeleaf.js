import { lookup } from './value.js';
/** The view name of a template file (`.../templates/products/list.html` → `products/list`). */
export function viewNameOf(file) {
    const m = /\/templates\/(.+)\.html?$/.exec(file);
    return m ? m[1] : null;
}
const UNESCAPED_ATTR = /\b(?:data-)?th:utext\s*=\s*"([^"]*)"/g;
const UNESCAPED_INLINE = /\[\(([^\]\n]*?)\)\]/g;
const EACH = /\bth:each="([^"]*)"/g;
const WITH = /\bth:with="([^"]*)"/g;
const FRAGMENT = /\bth:fragment="([^"]*)"/g;
const INCLUDE = /\bth:(?:replace|insert|include)="([^"]*)"/g;
/** `name(a, b)` → name and arguments. */
function callShape(text) {
    const t = text.trim();
    const open = t.indexOf('(');
    if (open < 0)
        return /^[\w-]+$/.test(t) ? { name: t, args: [] } : null;
    if (!t.endsWith(')'))
        return null;
    const name = t.slice(0, open).trim();
    if (!/^[\w-]+$/.test(name))
        return null;
    return { name, args: t.slice(open + 1, -1).split(',').map(a => a.trim()).filter(Boolean) };
}
/** `~{fragments/card :: card(${p})}` → template, fragment and arguments. */
function includeShape(value) {
    let v = value.trim();
    if (v.startsWith('~{') && v.endsWith('}'))
        v = v.slice(2, -1).trim();
    const sep = v.indexOf('::');
    if (sep < 0)
        return null;
    const template = v.slice(0, sep).trim();
    const call = callShape(v.slice(sep + 2));
    if (!/^[\w\/.-]+$/.test(template) || !call)
        return null;
    return { template, fragment: call.name, args: call.args };
}
const KEYWORDS = new Set(['and', 'or', 'not', 'eq', 'ne', 'gt', 'lt', 'ge', 'le', 'null', 'true', 'false', 'div', 'mod']);
/** Variable chains (`product.description`) a Thymeleaf expression reads. */
function chains(expr) {
    const out = [];
    const cleaned = expr.replace(/'(?:[^'\\]|\\.)*'/g, "''");
    for (const m of cleaned.matchAll(/(?:[#@*~]\{?)?([A-Za-z_]\w*(?:\??\.[A-Za-z_]\w*|\[\d+\])*)/g)) {
        if (m[0].startsWith('#') || m[0].startsWith('@') || m[0].startsWith('~'))
            continue;
        const parts = m[1].replace(/\[\d+\]/g, '').split(/\??\./);
        if (KEYWORDS.has(parts[0]) || /^\d/.test(parts[0]))
            continue;
        // Skip method names (`x.length()` reads `x`) by trimming at a call.
        const after = cleaned.slice((m.index ?? 0) + m[0].length);
        if (after.startsWith('(') && parts.length > 1)
            parts.pop();
        else if (after.startsWith('('))
            continue;
        out.push(parts);
    }
    return out;
}
function hop(file, line, code, method) {
    return { file, method, line, code: code.trim(), variable: '' };
}
/** Resolve a chain against a scope: the origin of the data it reads, with the steps to it. */
function resolve(chain, scope, aliases, depth = 0) {
    if (depth > 4 || chain.length === 0)
        return undefined;
    const alias = aliases.get(chain[0]);
    if (alias)
        return resolve([...alias, ...chain.slice(1)], scope, aliases, depth + 1);
    const b = scope.get(chain[0]);
    if (!b)
        return undefined;
    const o = lookup(b.value, chain.slice(1));
    return o ? { origin: o, steps: b.steps } : undefined;
}
export function analyzeTemplates(templates, views, 
/** Filled with how many (template, model) scopes were built, for the caller's debug log. */
trace) {
    const byView = new Map();
    for (const t of templates) {
        const v = viewNameOf(t.file);
        if (v)
            byView.set(v, t);
    }
    // Scopes each template is rendered with.
    const scopes = new Map();
    const addScope = (file, s) => {
        const list = scopes.get(file) ?? [];
        if (list.length >= 8)
            return false;
        list.push(s);
        scopes.set(file, list);
        return true;
    };
    const queue = [];
    for (const vm of views) {
        const t = byView.get(vm.view.replace(/^\//, ''));
        if (!t)
            continue;
        const scope = new Map();
        for (const [name, a] of vm.attrs) {
            scope.set(name, { value: a.value, steps: [hop(a.file, a.line, a.code, a.method)] });
        }
        if (addScope(t.file, scope))
            queue.push({ file: t.file, scope, depth: 0 });
    }
    // Fragments see their includer's model, parameters bound to the arguments.
    while (queue.length > 0) {
        const { file, scope, depth } = queue.shift();
        if (depth > 3)
            continue;
        const t = templates.find(x => x.file === file);
        if (!t)
            continue;
        const lines = t.code.split('\n');
        const aliases = aliasesOf(t.code);
        lines.forEach((line, i) => {
            for (const m of line.matchAll(INCLUDE)) {
                const inc = includeShape(m[1]);
                if (!inc)
                    continue;
                const target = byView.get(inc.template) ?? (inc.template === 'this' ? t : undefined);
                if (!target)
                    continue;
                const inner = new Map(scope);
                const params = fragmentParams(target.code, inc.fragment);
                const args = inc.args;
                params.forEach((p, idx) => {
                    const arg = args[idx];
                    const c = arg ? chains(arg.replace(/^\$\{|\}$/g, ''))[0] : undefined;
                    if (!c) {
                        inner.delete(p);
                        return;
                    }
                    const aliasTarget = aliases.get(c[0]);
                    const full = aliasTarget ? [...aliasTarget, ...c.slice(1)] : c;
                    const b = scope.get(full[0]);
                    if (!b) {
                        inner.delete(p);
                        return;
                    }
                    inner.set(p, {
                        value: full.length === 1 ? b.value : pathValue(b.value, full.slice(1)),
                        steps: [...b.steps, hop(file, i + 1, line, 'th:replace')],
                    });
                });
                if (addScope(target.file, inner))
                    queue.push({ file: target.file, scope: inner, depth: depth + 1 });
            }
        });
    }
    if (trace)
        trace.scopes = [...scopes.values()].reduce((n, l) => n + l.length, 0);
    const hits = [];
    const seen = new Set();
    for (const t of templates) {
        const list = scopes.get(t.file);
        if (!list)
            continue;
        const aliases = aliasesOf(t.code);
        const lines = t.code.split('\n');
        lines.forEach((line, i) => {
            const exprs = [];
            for (const m of line.matchAll(UNESCAPED_ATTR))
                exprs.push({ expr: m[1], what: 'th:utext' });
            for (const m of line.matchAll(UNESCAPED_INLINE))
                exprs.push({ expr: m[1], what: '[(...)] inline' });
            for (const { expr, what } of exprs) {
                // `${#strings.escapeXml(x)}`, `${@sanitizer.clean(x)}`: escaped on the way out.
                if (/(?:escape|saniti[sz]e|clean|encode|strip)\w*\s*\(/i.test(expr))
                    continue;
                for (const body of [...expr.matchAll(/[$*]\{([^}]*)\}/g)].map(x => x[1])) {
                    for (const c of chains(body)) {
                        for (const scope of list) {
                            const r = resolve(c, scope, aliases);
                            if (!r)
                                continue;
                            const key = `${t.file}:${i + 1}:${r.origin.file}:${r.origin.line}`;
                            if (seen.has(key))
                                continue;
                            seen.add(key);
                            hits.push({ file: t.file, line: i + 1, code: line.trim(), origin: r.origin, steps: r.steps, what });
                        }
                    }
                }
            }
        });
    }
    return hits;
}
function pathValue(v, path) {
    let cur = v;
    for (const p of path) {
        if (!cur)
            return null;
        if (cur.whole)
            return { whole: cur.whole };
        cur = cur.fields?.get(p.toLowerCase());
    }
    return cur ?? null;
}
/** `th:each` / `th:with` names in a template, each to the chain it stands for. */
function aliasesOf(code) {
    const out = new Map();
    for (const m of code.matchAll(EACH)) {
        const colon = m[1].indexOf(':');
        if (colon < 0)
            continue;
        const name = m[1].slice(0, colon).split(',')[0].trim();
        const expr = /\$\{([^}]*)\}/.exec(m[1].slice(colon + 1))?.[1];
        const c = expr !== undefined ? chains(expr)[0] : undefined;
        if (/^\w+$/.test(name) && c)
            out.set(name, c);
    }
    for (const m of code.matchAll(WITH)) {
        for (const part of m[1].split(',')) {
            const eq = part.indexOf('=');
            const name = part.slice(0, eq).trim();
            const expr = /\$\{([^}]*)\}/.exec(part.slice(eq + 1))?.[1];
            const c = eq > 0 && expr !== undefined ? chains(expr)[0] : undefined;
            if (/^\w+$/.test(name) && c)
                out.set(name, c);
        }
    }
    return out;
}
function fragmentParams(code, name) {
    for (const m of code.matchAll(FRAGMENT)) {
        const f = callShape(m[1]);
        if (f && f.name === name)
            return f.args;
    }
    return [];
}
//# sourceMappingURL=thymeleaf.js.map