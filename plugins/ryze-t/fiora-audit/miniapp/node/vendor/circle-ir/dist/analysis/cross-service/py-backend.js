import { lineOf, literalString, nodesWithin } from './syntax.js';
import { joinSegments } from './paths.js';
import { asText, isTainted, member, merge, mergeAll, withHop } from './value.js';
const ROUTE_DECORATORS = {
    route: null, get: 'GET', post: 'POST', put: 'PUT', delete: 'DELETE', patch: 'PATCH', api_route: null,
};
/**
 * Prefixes blueprints and routers are registered under, across the project:
 * `Blueprint('x', __name__, url_prefix='/api')`, `APIRouter(prefix='/api')`,
 * `app.register_blueprint(bp, url_prefix='/v1')`, `app.include_router(r, prefix='/v1')`.
 */
export function pythonPrefixes(code, into) {
    for (const m of code.matchAll(/^(\w+)\s*=\s*(?:\w+\.)?(?:Blueprint|APIRouter)\(([^)\n]*)\)/gm)) {
        const p = /(?:url_)?prefix\s*=\s*['"]([^'"]*)['"]/.exec(m[2]);
        if (p)
            into.set(m[1], (into.get(m[1]) ?? '') + p[1]);
    }
    for (const m of code.matchAll(/\.(?:register_blueprint|include_router)\(\s*([\w.]+)\s*,([^)\n]*)\)/g)) {
        const p = /(?:url_)?prefix\s*=\s*['"]([^'"]*)['"]/.exec(m[2]);
        const name = m[1].replace(/^.*\./, '');
        if (p)
            into.set(name, p[1] + (into.get(name) ?? ''));
    }
}
function originAt(ctx, n, type) {
    const line = lineOf(n);
    return { file: ctx.file, line, code: (ctx.lines[line - 1] ?? '').trim(), type, hops: [] };
}
function hopAt(ctx, n) {
    const line = lineOf(n);
    return { file: ctx.file, method: ctx.method, line, code: (ctx.lines[line - 1] ?? '').trim(), variable: '' };
}
export function analyzePythonFile(file, root, lines, prefixes) {
    const routes = [];
    for (const d of nodesWithin(root, () => false).filter(n => n.type === 'decorated_definition')) {
        const fn = d.childForFieldName('definition');
        if (fn?.type !== 'function_definition')
            continue;
        for (const dec of d.namedChildren.filter(c => c.type === 'decorator')) {
            const call = dec.namedChildren[0];
            if (call?.type !== 'call')
                continue;
            const f = call.childForFieldName('function');
            if (f?.type !== 'attribute')
                continue;
            const kind = f.childForFieldName('attribute')?.text ?? '';
            if (!(kind in ROUTE_DECORATORS))
                continue;
            const owner = f.childForFieldName('object')?.text ?? '';
            const args = call.childForFieldName('arguments')?.namedChildren ?? [];
            const path = literalString(args[0]);
            if (path === null || !path.startsWith('/'))
                continue;
            let methods = ROUTE_DECORATORS[kind] ? new Set([ROUTE_DECORATORS[kind]]) : null;
            for (const a of args) {
                if (a.type === 'keyword_argument' && a.childForFieldName('name')?.text === 'methods') {
                    const ms = (a.childForFieldName('value')?.namedChildren ?? []).map(literalString).filter((s) => s !== null);
                    if (ms.length > 0)
                        methods = new Set(ms.map(m => m.toUpperCase()));
                }
            }
            // Flask's default is GET (and HEAD).
            if (kind === 'route' && !methods)
                methods = new Set(['GET', 'HEAD']);
            const name = fn.childForFieldName('name')?.text ?? '';
            const ctx = { file, lines, method: name };
            const { response, responseLine } = viewResponse(fn, path, ctx);
            routes.push({
                methods,
                segments: joinSegments(prefixes.get(owner) ?? '', path),
                file,
                line: lineOf(dec),
                handler: name,
                response,
                responseLine: responseLine || lineOf(fn),
            });
        }
    }
    return routes;
}
const CLEAN = /^(?:int|float|bool|len|abs|round|hash|id|escape|html\.escape|markupsafe\.escape|bleach\.clean|cgi\.escape|quote|urllib\.parse\.quote\w*|uuid\.\w+|math\.\w+)$/;
const RESPONSE_WRAPPERS = /^(?:jsonify|make_response|Response|JSONResponse|HTMLResponse|PlainTextResponse|json\.dumps|dict|ORJSONResponse)$/;
class PyEval {
    ctx;
    env = new Map();
    /** Module-level `NAME = <literal>` names. */
    consts = new Set();
    constructor(ctx) {
        this.ctx = ctx;
    }
    eval(n) {
        if (!n)
            return null;
        switch (n.type) {
            case 'identifier':
                if (n.text === 'request' && !this.env.has('request'))
                    return { whole: originAt(this.ctx, n, 'http_param') };
                if (this.env.has(n.text))
                    return this.env.get(n.text) ?? null;
                return this.consts.has(n.text) ? null : { opaque: true };
            case 'parenthesized_expression':
            case 'await':
                return this.eval(n.namedChildren[0]);
            case 'attribute':
                return member(this.eval(n.childForFieldName('object')), n.childForFieldName('attribute')?.text ?? '');
            case 'subscript': {
                const v = this.eval(n.childForFieldName('value'));
                const key = literalString(n.childForFieldName('subscript'));
                return key !== null ? member(v, key) : v;
            }
            case 'string':
                return asText(mergeAll(n.namedChildren.filter(c => c.type === 'interpolation').map(c => this.eval(c.namedChildren[0]))));
            case 'binary_operator':
                return asText(merge(this.eval(n.childForFieldName('left')), this.eval(n.childForFieldName('right'))));
            case 'boolean_operator':
                return merge(this.eval(n.childForFieldName('left')), this.eval(n.childForFieldName('right')));
            case 'conditional_expression':
                return mergeAll(n.namedChildren.map(c => this.eval(c)));
            case 'dictionary': {
                const fields = new Map();
                for (const p of n.namedChildren) {
                    if (p.type !== 'pair')
                        continue;
                    const key = literalString(p.childForFieldName('key'));
                    const v = this.eval(p.childForFieldName('value'));
                    if (key !== null && v)
                        fields.set(key.toLowerCase(), v);
                }
                return fields.size > 0 ? { fields } : null;
            }
            case 'list':
            case 'tuple':
            case 'set':
                return mergeAll(n.namedChildren.map(c => this.eval(c)));
            case 'call':
                return this.evalCall(n);
            default:
                return null;
        }
    }
    evalCall(n) {
        const f = n.childForFieldName('function');
        const fname = f?.text ?? '';
        const args = n.childForFieldName('arguments')?.namedChildren ?? [];
        if (CLEAN.test(fname))
            return null;
        if (RESPONSE_WRAPPERS.test(fname)) {
            const fields = new Map();
            let positional = null;
            for (const a of args) {
                if (a.type === 'keyword_argument') {
                    const k = a.childForFieldName('name')?.text ?? '';
                    const v = this.eval(a.childForFieldName('value'));
                    if (v && !/^(?:status|status_code|headers|mimetype|content_type|media_type)$/.test(k))
                        fields.set(k.toLowerCase(), v);
                }
                else if (!positional) {
                    positional = this.eval(a);
                }
            }
            return merge(positional, fields.size > 0 ? { fields } : null);
        }
        if (fname === 'render_template' || fname === 'redirect' || fname === 'url_for' || fname === 'abort')
            return null;
        const recv = f?.type === 'attribute' ? this.eval(f.childForFieldName('object')) : null;
        const all = merge(recv, mergeAll(args.map(a => this.eval(a.type === 'keyword_argument' ? a.childForFieldName('value') : a))));
        if (all && isTainted(all))
            return asText(all);
        return all ?? (f?.type === 'attribute' ? { opaque: true } : null);
    }
}
function viewResponse(fn, path, ctx) {
    const ev = new PyEval(ctx);
    let root = fn;
    while (root.parent)
        root = root.parent;
    const consts = new Set();
    for (const st of root.namedChildren) {
        const a = st.type === 'expression_statement' ? st.namedChildren[0] : null;
        const right = a?.type === 'assignment' ? a.childForFieldName('right') : null;
        if (a && right && a.childForFieldName('left')?.type === 'identifier' && (literalString(right) !== null || /^(?:integer|float|true|false|none)$/.test(right.type))) {
            consts.add(a.childForFieldName('left')?.text ?? '');
        }
    }
    ev.consts = consts;
    const pathParams = new Set([...path.matchAll(/<(?:\w+:)?(\w+)>|\{(\w+)\}/g)].map(m => m[1] ?? m[2]));
    for (const p of fn.childForFieldName('parameters')?.namedChildren ?? []) {
        const nameNode = p.type === 'identifier' ? p : p.childForFieldName('name') ?? p.namedChildren[0];
        if (!nameNode || nameNode.type !== 'identifier')
            continue;
        const type = p.childForFieldName('type')?.text ?? '';
        const def = p.childForFieldName('value')?.text ?? '';
        ev.env.set(nameNode.text, null);
        if (/^(?:int|float|bool|UUID|date|datetime)$/.test(type) || /Depends\(/.test(def))
            continue;
        if (pathParams.has(nameNode.text) || type === 'str' || /Request|Query|Form|Body|Header|Cookie/.test(type + def)) {
            ev.env.set(nameNode.text, { whole: originAt(ctx, nameNode, pathParams.has(nameNode.text) ? 'http_path' : 'http_param') });
        }
    }
    const body = fn.childForFieldName('body');
    if (!body)
        return { response: null, responseLine: 0 };
    const nodes = nodesWithin(body, c => c.type === 'function_definition' || c.type === 'lambda');
    let response = null;
    let responseLine = 0;
    for (let pass = 0; pass < 2; pass++) {
        for (const n of nodes) {
            if (n.type === 'assignment' || n.type === 'augmented_assignment') {
                const left = n.childForFieldName('left');
                const v = ev.eval(n.childForFieldName('right'));
                if (left?.type === 'identifier')
                    ev.env.set(left.text, n.type === 'augmented_assignment' ? asText(merge(ev.env.get(left.text), v)) : v);
                else if (left?.type === 'pattern_list' || left?.type === 'tuple_pattern')
                    for (const c of left.namedChildren)
                        ev.env.set(c.text, v);
            }
            else if (pass === 1 && n.type === 'return_statement') {
                let e = n.namedChildren[0];
                if (e?.type === 'expression_list' || e?.type === 'tuple')
                    e = e.namedChildren[0];
                const v = ev.eval(e);
                if (v) {
                    response = merge(response, withHop(v, hopAt(ctx, n)));
                    responseLine ||= lineOf(n);
                }
            }
        }
    }
    return { response, responseLine };
}
//# sourceMappingURL=py-backend.js.map