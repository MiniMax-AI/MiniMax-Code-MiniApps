import { lineOf, literalString, nodesWithin } from './syntax.js';
import { joinSegments, routeSegments } from './paths.js';
import { resolveModule } from './modules.js';
import { asText, isTainted, member, merge, mergeAll, withHop } from './value.js';
const HTTP_DECORATORS = {
    Get: 'GET', Post: 'POST', Put: 'PUT', Delete: 'DELETE', Patch: 'PATCH', Options: 'OPTIONS', Head: 'HEAD', All: null,
};
const PARAM_DECORATORS = {
    Query: 'http_param', Param: 'http_path', Body: 'http_body', Headers: 'http_header', Req: 'http_param',
    Request: 'http_param', HostParam: 'http_path', Ip: 'network_input', Session: 'http_cookie',
};
const EXPRESS_METHODS = new Set(['get', 'post', 'put', 'delete', 'patch', 'all', 'options', 'head']);
const RESPONSE_METHODS = new Set(['json', 'send', 'jsonp', 'end', 'write']);
const FUNCTION_TYPES = new Set(['arrow_function', 'function_expression', 'function', 'function_declaration', 'method_definition', 'generator_function']);
const NUMERIC_RETURN = /^(?:number|boolean|bigint|void|Promise<\s*(?:number|boolean|void)\s*>|Observable<\s*(?:number|boolean)\s*>)$/;
function originAt(ctx, n, type) {
    const line = lineOf(n);
    return { file: ctx.file, line, code: (ctx.lines[line - 1] ?? '').trim(), type, hops: [] };
}
function hopAt(ctx, n) {
    const line = lineOf(n);
    return { file: ctx.file, method: ctx.method, line, code: (ctx.lines[line - 1] ?? '').trim(), variable: '' };
}
function decoratorCall(d) {
    const e = d.namedChildren[0];
    if (!e)
        return { name: '', args: [] };
    if (e.type === 'call_expression') {
        return { name: e.childForFieldName('function')?.text.replace(/^.*\./, '') ?? '', args: e.childForFieldName('arguments')?.namedChildren ?? [] };
    }
    return { name: e.text.replace(/^.*\./, ''), args: [] };
}
function pathArgs(args) {
    const a = args[0];
    if (!a)
        return [''];
    const s = literalString(a);
    if (s !== null)
        return [s];
    if (a.type === 'array') {
        const all = a.namedChildren.map(literalString).filter((x) => x !== null);
        return all.length > 0 ? all : [''];
    }
    if (a.type === 'object') {
        for (const p of a.namedChildren) {
            if (p.type === 'pair' && /^['"]?path['"]?$/.test(p.childForFieldName('key')?.text ?? '')) {
                const v = literalString(p.childForFieldName('value'));
                if (v !== null)
                    return [v];
            }
        }
    }
    return [''];
}
// ---------------------------------------------------------------------------
// Expression evaluation in a handler
// ---------------------------------------------------------------------------
/**
 * Calls whose result carries no request text: HTML escapes and sanitisers
 * (`he.encode`, `validator.escape`, `_.escape`, `DOMPurify.sanitize`), URL
 * encoders, number, boolean and date conversions, validator checks
 * (`validator.isEmail`), hashes and ids. A decoder (`he.decode`,
 * `validator.unescape`, `_.unescape`) or any other library call is not one:
 * `_.template(t)` compiles the text and `_.get(req.body, 'x')` returns it.
 */
const CLEAN_CALLS = new RegExp('^(?:' + [
    'Number', 'parseInt', 'parseFloat', 'Boolean', 'isNaN', 'encodeURIComponent', 'encodeURI', 'escape', 'escapeHtml',
    'sanitize', 'sanitizeHtml', 'xss', 'filterXSS', 'Date\\.now',
    'he\\.(?:encode|escape)', 'validator\\.(?:escape|is\\w+|to(?:Int|Float|Boolean|Date))',
    '(?:_|lodash)\\.(?:escape|is\\w+|to(?:Number|Integer|Finite|SafeInteger|Length)|size|random|uniqueId|now)',
    '(?:DOMPurify|purify)\\.sanitize', '(?:Math|crypto|bcrypt|uuid)\\.\\w+',
].join('|') + ')$');
/** `_.get(obj, 'a.b')` / `_.get(obj, ['a', 'b'])`: a property path read off `obj`. */
const PATH_GET = /^(?:_|lodash)\.get$/;
const TEXT_METHODS = new Set([
    'trim', 'trimStart', 'trimEnd', 'toLowerCase', 'toUpperCase', 'slice', 'substring', 'substr', 'concat', 'replace',
    'replaceAll', 'padStart', 'padEnd', 'repeat', 'toString', 'normalize', 'join', 'split', 'map', 'filter', 'flat',
]);
const CLEAN_METHODS = new Set(['indexOf', 'lastIndexOf', 'includes', 'startsWith', 'endsWith', 'test', 'localeCompare', 'charCodeAt', 'codePointAt', 'search']);
const REQUEST_PARTS = {
    query: 'http_param', body: 'http_body', params: 'http_path', headers: 'http_header', cookies: 'http_cookie',
    signedCookies: 'http_cookie', files: 'file_input', file: 'file_input',
};
/** Top-level `const NAME = <literal>` of a file: names that read as constants. */
function literalConstants(root) {
    const out = new Set();
    for (const n of root.namedChildren) {
        const decl = n.type === 'export_statement' ? n.namedChildren.find(c => c.type === 'lexical_declaration') : n;
        if (decl?.type !== 'lexical_declaration' && decl?.type !== 'variable_declaration')
            continue;
        for (const d of decl.namedChildren) {
            const v = d.childForFieldName('value');
            const name = d.childForFieldName('name');
            if (name?.type === 'identifier' && v && (literalString(v) !== null || /^(?:number|true|false|null)$/.test(v.type)))
                out.add(name.text);
        }
    }
    return out;
}
class JsEval {
    ctx;
    env = new Map();
    /** Top-level literal constants of the file. */
    consts = new Set();
    /** Names bound to the request object: a read of one of its parts is a source there. */
    requests = new Set();
    constructor(ctx) {
        this.ctx = ctx;
    }
    eval(n) {
        if (!n)
            return null;
        switch (n.type) {
            case 'identifier':
            case 'shorthand_property_identifier':
                if (this.env.has(n.text))
                    return this.env.get(n.text) ?? null;
                // A name bound outside what the analysis follows (a callback's rows, an import).
                return this.consts.has(n.text) || n.text === 'undefined' ? null : { opaque: true };
            case 'parenthesized_expression':
            case 'await_expression':
            case 'as_expression':
            case 'non_null_expression':
            case 'satisfies_expression':
            case 'type_assertion':
                return this.eval(n.namedChildren.find(c => !/type/.test(c.type)) ?? n.namedChildren[0]);
            case 'member_expression': {
                const prop = n.childForFieldName('property')?.text ?? '';
                if (prop === 'length')
                    return null;
                const obj = n.childForFieldName('object');
                if (obj?.type === 'identifier' && this.requests.has(obj.text)) {
                    return { whole: originAt(this.ctx, n, REQUEST_PARTS[prop] ?? 'http_param') };
                }
                return member(this.eval(obj), prop);
            }
            case 'subscript_expression': {
                const idx = literalString(n.childForFieldName('index'));
                const obj = this.eval(n.childForFieldName('object'));
                return idx !== null ? member(obj, idx) : obj;
            }
            case 'template_string':
                return asText(mergeAll(n.namedChildren.filter(c => c.type === 'template_substitution').map(c => this.eval(c.namedChildren[0]))));
            case 'binary_expression': {
                const op = n.childForFieldName('operator')?.text ?? n.children.find(c => !c.isNamed)?.text ?? '';
                const l = this.eval(n.childForFieldName('left'));
                const r = this.eval(n.childForFieldName('right'));
                if (op === '+')
                    return asText(merge(l, r));
                if (op === '||' || op === '??' || op === '&&')
                    return merge(l, r);
                return null;
            }
            case 'ternary_expression':
                return merge(this.eval(n.childForFieldName('consequence')), this.eval(n.childForFieldName('alternative')));
            case 'object':
                return this.evalObject(n);
            case 'array':
                return mergeAll(n.namedChildren.map(c => this.eval(c.type === 'spread_element' ? c.namedChildren[0] : c)));
            case 'call_expression':
                return this.evalCall(n);
            case 'new_expression':
                return null;
            default:
                return null;
        }
    }
    evalObject(n) {
        let out = null;
        const fields = new Map();
        for (const p of n.namedChildren) {
            if (p.type === 'pair') {
                const keyNode = p.childForFieldName('key');
                const key = keyNode ? (literalString(keyNode) ?? keyNode.text) : '';
                const v = this.eval(p.childForFieldName('value'));
                if (v)
                    fields.set(key.toLowerCase(), v);
            }
            else if (p.type === 'shorthand_property_identifier') {
                const v = this.eval(p);
                if (v)
                    fields.set(p.text.toLowerCase(), v);
            }
            else if (p.type === 'spread_element') {
                out = merge(out, this.eval(p.namedChildren[0]));
            }
        }
        return merge(out, fields.size > 0 ? { fields } : null);
    }
    evalCall(n) {
        const fn = n.childForFieldName('function');
        const args = (n.childForFieldName('arguments')?.namedChildren ?? []).filter(a => !FUNCTION_TYPES.has(a.type));
        const fnText = fn?.text ?? '';
        if (CLEAN_CALLS.test(fnText))
            return null;
        if (PATH_GET.test(fnText)) {
            const p = args[1];
            const keys = literalString(p)?.split('.')
                ?? (p?.type === 'array' ? p.namedChildren.map(literalString).filter((k) => k !== null) : null);
            let v = this.eval(args[0]);
            for (const k of keys ?? [])
                v = member(v, k);
            return v;
        }
        if (fnText === 'String')
            return asText(this.eval(args[0]));
        if (fnText === 'JSON.stringify' || fnText === 'JSON.parse' || fnText === 'Object.assign')
            return mergeAll(args.map(a => this.eval(a)));
        if (fn?.type === 'member_expression') {
            const prop = fn.childForFieldName('property')?.text ?? '';
            const recv = this.eval(fn.childForFieldName('object'));
            if (CLEAN_METHODS.has(prop))
                return null;
            if (TEXT_METHODS.has(prop))
                return recv ? asText(merge(recv, mergeAll(args.map(a => this.eval(a))))) : null;
            if (prop === 'get' && recv && args.length >= 1)
                return asText(recv);
            const all = merge(recv, mergeAll(args.map(a => this.eval(a))));
            if (all && isTainted(all))
                return asText(all);
            return { opaque: true };
        }
        const all = mergeAll(args.map(a => this.eval(a)));
        if (all && isTainted(all))
            return asText(all);
        return { opaque: true };
    }
    /** Run assignments in `body` twice, so a later assignment reaches an earlier use. */
    bind(body) {
        let root = body;
        while (root.parent)
            root = root.parent;
        this.consts = literalConstants(root);
        const nodes = nodesWithin(body, () => false);
        for (let pass = 0; pass < 2; pass++) {
            for (const n of nodes) {
                if (n.type === 'variable_declarator') {
                    const name = n.childForFieldName('name');
                    const value = n.childForFieldName('value');
                    if (name && value)
                        this.assign(name, this.eval(value));
                }
                else if (n.type === 'assignment_expression') {
                    const left = n.childForFieldName('left');
                    if (left?.type === 'identifier')
                        this.env.set(left.text, merge(this.env.get(left.text), this.eval(n.childForFieldName('right'))));
                }
            }
        }
    }
    assign(target, v) {
        if (target.type === 'identifier') {
            this.env.set(target.text, v);
        }
        else if (target.type === 'object_pattern') {
            for (const p of target.namedChildren) {
                if (p.type === 'shorthand_property_identifier_pattern')
                    this.env.set(p.text, member(v, p.text));
                else if (p.type === 'pair_pattern') {
                    const key = p.childForFieldName('key')?.text ?? '';
                    const value = p.childForFieldName('value');
                    if (value)
                        this.assign(value, member(v, key));
                }
            }
        }
        else if (target.type === 'array_pattern') {
            for (const p of target.namedChildren)
                this.assign(p, v);
        }
    }
}
/** A file that may configure how a NestJS app serves its routes. */
export const NEST_BOOTSTRAP = /\.(?:setGlobalPrefix|enableVersioning)\s*\(/;
const NO_APP = { prefix: '', exclude: [], versioning: null };
/** The value of a string, or of a name bound to one in the file (`const globalPrefix = 'api'`). */
function stringIn(n, consts) {
    if (!n)
        return null;
    const s = literalString(n);
    if (s !== null)
        return s;
    if (n.type === 'identifier')
        return consts.get(n.text) ?? null;
    if (n.type === 'parenthesized_expression')
        return stringIn(n.namedChildren[0], consts);
    // `process.env.API_PREFIX || 'api'`: the default the code gives.
    if (n.type === 'binary_expression' && /^(?:\|\||\?\?)$/.test(n.childForFieldName('operator')?.text ?? '')) {
        return stringIn(n.childForFieldName('right'), consts);
    }
    return null;
}
function objectValue(obj, key) {
    if (obj?.type !== 'object')
        return null;
    for (const p of obj.namedChildren) {
        if (p.type === 'pair' && (literalString(p.childForFieldName('key')) ?? p.childForFieldName('key')?.text) === key)
            return p.childForFieldName('value');
    }
    return null;
}
/** A version argument: `'1'`, `['1', '2']`, `VERSION_NEUTRAL`. */
function versionsOf(n, consts) {
    if (!n)
        return undefined;
    if (/(?:^|\.)VERSION_NEUTRAL$/.test(n.text))
        return 'neutral';
    if (n.type === 'array') {
        if (n.namedChildren.some(c => /(?:^|\.)VERSION_NEUTRAL$/.test(c.text)))
            return 'neutral';
        const all = n.namedChildren.map(c => stringIn(c, consts)).filter((v) => v !== null);
        return all.length > 0 ? all : undefined;
    }
    const v = stringIn(n, consts);
    return v !== null ? [v] : undefined;
}
/** Top-level and local `const NAME = '<literal>'` of a file, first binding of each name. */
function stringConsts(root) {
    const out = new Map();
    for (const n of nodesWithin(root, () => false)) {
        if (n.type !== 'variable_declarator')
            continue;
        const name = n.childForFieldName('name');
        const v = literalString(n.childForFieldName('value'));
        if (name?.type === 'identifier' && v !== null && !out.has(name.text))
            out.set(name.text, v);
    }
    return out;
}
/** The NestJS apps a bootstrap file configures, one per receiver of `setGlobalPrefix` / `enableVersioning`. */
export function nestApps(root) {
    const consts = stringConsts(root);
    const apps = new Map();
    const appOf = (recv) => {
        let a = apps.get(recv);
        if (!a)
            apps.set(recv, a = { prefix: '', exclude: [], versioning: null });
        return a;
    };
    for (const n of nodesWithin(root, () => false)) {
        if (n.type !== 'call_expression')
            continue;
        const fn = n.childForFieldName('function');
        if (fn?.type !== 'member_expression')
            continue;
        const prop = fn.childForFieldName('property')?.text;
        const recv = fn.childForFieldName('object')?.text ?? '';
        const args = n.childForFieldName('arguments')?.namedChildren ?? [];
        if (prop === 'setGlobalPrefix') {
            const prefix = stringIn(args[0], consts);
            if (prefix === null)
                continue;
            const app = appOf(recv);
            app.prefix = prefix;
            const exclude = objectValue(args[1], 'exclude');
            for (const e of exclude?.type === 'array' ? exclude.namedChildren : []) {
                const path = e.type === 'object' ? stringIn(objectValue(e, 'path'), consts) : stringIn(e, consts);
                if (path === null)
                    continue;
                const method = e.type === 'object' ? /RequestMethod\.(\w+)$/.exec(objectValue(e, 'method')?.text ?? '')?.[1] ?? null : null;
                const wild = /(?:\/\*|\(\.\*\)|\*)$/.exec(path);
                app.exclude.push({
                    segments: routeSegments(wild ? path.slice(0, wild.index) : path),
                    wildcard: !!wild,
                    method: method && method !== 'ALL' ? method : null,
                });
            }
        }
        else if (prop === 'enableVersioning') {
            const opts = args[0];
            // `enableVersioning()` versions by URI unless another type is named.
            const type = objectValue(opts, 'type')?.text ?? 'URI';
            if (!/(?:^|\.)URI$/.test(type))
                continue;
            const pre = objectValue(opts, 'prefix');
            appOf(recv).versioning = {
                prefix: pre?.type === 'false' ? '' : stringIn(pre, consts) ?? 'v',
                defaults: versionsOf(objectValue(opts, 'defaultVersion'), consts),
            };
        }
    }
    return [...apps.values()];
}
function excluded(app, segments, method) {
    return app.exclude.some(e => (e.method === null || method === null || e.method === method)
        && (e.wildcard ? e.segments.every((s, i) => segments[i] === s) : e.segments.length === segments.length && e.segments.every((s, i) => segments[i] === s)));
}
export function analyzeNestFile(file, root, lines, apps) {
    const routes = [];
    const consts = stringConsts(root);
    const configs = apps.length > 0 ? apps : [NO_APP];
    for (const cls of nodesWithin(root, () => false).filter(n => n.type === 'class_declaration' || n.type === 'class')) {
        const decorators = [
            ...cls.namedChildren.filter(c => c.type === 'decorator'),
            ...(cls.parent?.type === 'export_statement' ? cls.parent.namedChildren.filter(c => c.type === 'decorator') : []),
        ].map(decoratorCall);
        const controller = decorators.find(d => d.name === 'Controller');
        if (!controller)
            continue;
        const prefixes = pathArgs(controller.args);
        // `@Controller({ path: 'cats', version: '1' })`
        const classVersions = versionsOf(objectValue(controller.args[0], 'version'), consts);
        const body = cls.childForFieldName('body');
        if (!body)
            continue;
        let pending = [];
        for (const c of body.namedChildren) {
            if (c.type === 'decorator') {
                pending.push(decoratorCall(c));
                continue;
            }
            if (c.type !== 'method_definition') {
                pending = [];
                continue;
            }
            const own = [...pending, ...c.namedChildren.filter(x => x.type === 'decorator').map(decoratorCall)];
            pending = [];
            const http = own.find(d => d.name in HTTP_DECORATORS);
            if (!http)
                continue;
            const name = c.childForFieldName('name')?.text ?? '';
            const ctx = { file, lines, method: name };
            const { response, responseLine } = nestResponse(c, ctx);
            const method = HTTP_DECORATORS[http.name];
            const versionDecorator = own.find(d => d.name === 'Version');
            const methodVersions = versionDecorator ? versionsOf(versionDecorator.args[0], consts) : undefined;
            for (const app of configs) {
                // A method's `@Version()` wins over its controller's, which wins over the app default.
                const versions = app.versioning ? methodVersions ?? classVersions ?? app.versioning.defaults : undefined;
                const versionSegments = Array.isArray(versions) ? versions.map(v => [`${app.versioning?.prefix ?? ''}${v}`]) : [[]];
                for (const pre of prefixes) {
                    for (const p of pathArgs(http.args)) {
                        const local = joinSegments(pre, p);
                        const head = app.prefix && !excluded(app, local, method) ? routeSegments(app.prefix) : [];
                        for (const vs of versionSegments) {
                            routes.push({
                                methods: method ? new Set([method]) : null,
                                segments: [...head, ...vs, ...local],
                                file,
                                line: lineOf(c.childForFieldName('name') ?? c),
                                handler: name,
                                response,
                                responseLine: responseLine || lineOf(c),
                            });
                        }
                    }
                }
            }
        }
    }
    return routes;
}
function nestResponse(method, ctx) {
    const ev = new JsEval(ctx);
    let resName;
    for (const p of method.childForFieldName('parameters')?.namedChildren ?? []) {
        const decs = p.namedChildren.filter(c => c.type === 'decorator').map(decoratorCall);
        const pattern = p.childForFieldName('pattern');
        if (!pattern)
            continue;
        if (pattern.type === 'identifier')
            ev.env.set(pattern.text, null);
        const d = decs.find(x => x.name in PARAM_DECORATORS);
        if (decs.some(x => x.name === 'Res' || x.name === 'Response'))
            resName = pattern.text;
        if (!d)
            continue;
        const type = p.childForFieldName('type')?.text.replace(/^:\s*/, '') ?? '';
        if (/^(?:number|boolean)$/.test(type))
            continue;
        ev.assign(pattern, { whole: originAt(ctx, pattern, PARAM_DECORATORS[d.name]) });
        if ((d.name === 'Req' || d.name === 'Request') && pattern.type === 'identifier')
            ev.requests.add(pattern.text);
    }
    const body = method.childForFieldName('body');
    if (!body)
        return { response: null, responseLine: 0 };
    ev.bind(body);
    let response = null;
    let responseLine = 0;
    const own = nodesWithin(body, n => FUNCTION_TYPES.has(n.type));
    for (const n of own) {
        if (n.type === 'return_statement' && n.namedChildren[0]) {
            const v = ev.eval(n.namedChildren[0]);
            if (v) {
                response = merge(response, withHop(v, hopAt(ctx, n)));
                responseLine ||= lineOf(n);
            }
        }
    }
    if (resName) {
        const sent = responseWrites(body, resName, ev, ctx);
        response = merge(response, sent.value);
        responseLine ||= sent.line;
    }
    const rt = method.childForFieldName('return_type')?.text.replace(/^:\s*/, '') ?? '';
    if (NUMERIC_RETURN.test(rt))
        response = null;
    return { response, responseLine };
}
/** What `res.json(x)` / `res.status(200).send(x)` calls in `body` send. */
function responseWrites(body, resName, ev, ctx) {
    let value = null;
    let line = 0;
    for (const n of nodesWithin(body, () => false)) {
        if (n.type !== 'call_expression')
            continue;
        const fn = n.childForFieldName('function');
        if (fn?.type !== 'member_expression')
            continue;
        const prop = fn.childForFieldName('property')?.text ?? '';
        if (!RESPONSE_METHODS.has(prop))
            continue;
        let base = fn.childForFieldName('object');
        while (base?.type === 'call_expression') {
            const f = base.childForFieldName('function');
            base = f?.type === 'member_expression' ? f.childForFieldName('object') : null;
        }
        if (base?.text !== resName)
            continue;
        const arg = n.childForFieldName('arguments')?.namedChildren[0];
        const v = ev.eval(arg);
        if (v) {
            value = merge(value, withHop(v, hopAt(ctx, n)));
            line ||= lineOf(n);
        }
    }
    return { value, line };
}
function isExpressFactory(n) {
    if (!n)
        return null;
    if (n.type === 'new_expression')
        n = n.childForFieldName('constructor');
    if (n?.type === 'call_expression') {
        const f = n.childForFieldName('function')?.text ?? '';
        if (/^(?:express|require\(\s*['"]express['"]\s*\))$/.test(f))
            return 'app';
        if (/^(?:express\.)?Router$/.test(f))
            return 'router';
    }
    else if (n?.type === 'identifier' && /^(?:express\.)?Router$/.test(n.text)) {
        return 'router';
    }
    return null;
}
export function analyzeExpressFile(file, root, lines, files) {
    const all = nodesWithin(root, () => false);
    const routers = new Map();
    const imports = new Map();
    for (const n of all) {
        if (n.type === 'variable_declarator') {
            const name = n.childForFieldName('name');
            const value = n.childForFieldName('value');
            if (name?.type !== 'identifier' || !value)
                continue;
            const kind = isExpressFactory(value);
            if (kind)
                routers.set(name.text, { file, name: name.text, isApp: kind === 'app', routes: [], mounts: [] });
            const req = /^require\(\s*['"]([^'"]+)['"]\s*\)$/.exec(value.text);
            if (req) {
                const target = resolveModule(file, req[1], files);
                if (target)
                    imports.set(name.text, target);
            }
        }
        else if (n.type === 'import_statement') {
            const spec = literalString(n.childForFieldName('source'));
            const clause = n.namedChildren.find(c => c.type === 'import_clause');
            const local = clause?.namedChildren.find(c => c.type === 'identifier')?.text;
            if (spec && local) {
                const target = resolveModule(file, spec, files);
                if (target)
                    imports.set(local, target);
            }
        }
    }
    if (routers.size === 0)
        return null;
    let exported;
    for (const n of all) {
        if (n.type === 'assignment_expression' && n.childForFieldName('left')?.text === 'module.exports') {
            const r = n.childForFieldName('right')?.text;
            if (r && routers.has(r))
                exported = r;
        }
        else if (n.type === 'export_statement' && /^export\s+default\s+(\w+)\s*;?$/.test(n.text)) {
            const r = /^export\s+default\s+(\w+)/.exec(n.text)?.[1];
            if (r && routers.has(r))
                exported = r;
        }
    }
    for (const n of all) {
        if (n.type !== 'call_expression')
            continue;
        const fn = n.childForFieldName('function');
        if (fn?.type !== 'member_expression')
            continue;
        const prop = fn.childForFieldName('property')?.text ?? '';
        const args = n.childForFieldName('arguments')?.namedChildren ?? [];
        let recv = fn.childForFieldName('object');
        // `router.route('/x').get(h).post(h2)`
        let routePath = null;
        while (recv?.type === 'call_expression') {
            const f = recv.childForFieldName('function');
            if (f?.type !== 'member_expression')
                break;
            if (f.childForFieldName('property')?.text === 'route') {
                routePath = literalString(recv.childForFieldName('arguments')?.namedChildren[0]);
                recv = f.childForFieldName('object');
                break;
            }
            recv = f.childForFieldName('object');
        }
        const router = recv?.type === 'identifier' ? routers.get(recv.text) : undefined;
        if (!router)
            continue;
        if (prop === 'use' && args.length >= 2) {
            const prefix = literalString(args[0]);
            if (prefix === null)
                continue;
            for (const t of args.slice(1)) {
                if (t.type === 'identifier' && routers.has(t.text))
                    router.mounts.push({ prefix, target: { file, name: t.text } });
                else if (t.type === 'identifier' && imports.has(t.text))
                    router.mounts.push({ prefix, target: { module: imports.get(t.text) } });
                else {
                    const req = /^require\(\s*['"]([^'"]+)['"]\s*\)$/.exec(t.text);
                    const target = req ? resolveModule(file, req[1], files) : undefined;
                    if (target)
                        router.mounts.push({ prefix, target: { module: target } });
                }
            }
            continue;
        }
        if (!EXPRESS_METHODS.has(prop))
            continue;
        const paths = routePath !== null ? [routePath] : pathArgs(args);
        if (routePath === null && (args.length < 2 || literalString(args[0]) === null && args[0]?.type !== 'array'))
            continue;
        const handlers = (routePath !== null ? args : args.slice(1)).map(h => resolveHandler(h, all)).filter((h) => h !== null);
        const handler = handlers[handlers.length - 1];
        if (!handler)
            continue;
        const ctx = { file, lines, method: `${prop} ${paths[0]}` };
        const { response, responseLine } = expressResponse(handler, ctx);
        for (const p of paths) {
            router.routes.push({
                methods: prop === 'all' ? null : new Set([prop.toUpperCase()]),
                segments: joinSegments(p),
                file,
                line: lineOf(n),
                handler: ctx.method,
                response,
                responseLine: responseLine || lineOf(n),
            });
        }
    }
    return { routers: [...routers.values()], exported, imports };
}
function resolveHandler(h, all) {
    if (FUNCTION_TYPES.has(h.type))
        return h;
    if (h.type === 'identifier') {
        for (const n of all) {
            if (n.type === 'function_declaration' && n.childForFieldName('name')?.text === h.text)
                return n;
            if (n.type === 'variable_declarator' && n.childForFieldName('name')?.text === h.text) {
                const v = n.childForFieldName('value');
                if (v && FUNCTION_TYPES.has(v.type))
                    return v;
            }
        }
    }
    return null;
}
function expressResponse(fn, ctx) {
    const ev = new JsEval(ctx);
    const params = fn.childForFieldName('parameters')?.namedChildren ?? (fn.childForFieldName('parameter') ? [fn.childForFieldName('parameter')] : []);
    const names = params.map(p => p.childForFieldName('pattern') ?? p);
    const req = names[0];
    const res = names[1];
    if (req) {
        ev.assign(req, { whole: originAt(ctx, req, 'http_param') });
        if (req.type === 'identifier')
            ev.requests.add(req.text);
    }
    const body = fn.childForFieldName('body');
    if (!body || !res)
        return { response: null, responseLine: 0 };
    ev.bind(body);
    const sent = responseWrites(body, res.text, ev, ctx);
    return { response: sent.value, responseLine: sent.line };
}
/**
 * Every Express route with its full path: routers are mounted under the
 * prefixes the apps give them, across files. A router no app mounts is
 * taken as mounted at the root.
 */
export function expressRoutes(files) {
    const byKey = new Map();
    for (const f of files.values())
        for (const r of f.routers)
            byKey.set(`${r.file}#${r.name}`, r);
    const targetKey = (t) => {
        if ('module' in t) {
            const f = files.get(t.module);
            return f?.exported ? `${t.module}#${f.exported}` : undefined;
        }
        return `${t.file}#${t.name}`;
    };
    const mounted = new Set();
    for (const r of byKey.values())
        for (const m of r.mounts) {
            const k = targetKey(m.target);
            if (k)
                mounted.add(k);
        }
    const out = [];
    const visit = (key, prefix, depth) => {
        const r = byKey.get(key);
        if (!r || depth > 8)
            return;
        for (const route of r.routes)
            out.push({ ...route, segments: [...prefix, ...route.segments] });
        for (const m of r.mounts) {
            const k = targetKey(m.target);
            if (k)
                visit(k, [...prefix, ...joinSegments(m.prefix)], depth + 1);
        }
    };
    for (const [key, r] of byKey)
        if (r.isApp || !mounted.has(key))
            visit(key, [], 0);
    return out;
}
//# sourceMappingURL=js-backend.js.map