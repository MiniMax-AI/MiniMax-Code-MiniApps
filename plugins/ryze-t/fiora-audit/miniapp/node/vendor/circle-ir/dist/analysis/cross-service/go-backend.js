import { lineOf, literalString, nodesWithin } from './syntax.js';
import { joinSegments, routeSegments } from './paths.js';
import { asText, fieldsOf, isTainted, member, merge, mergeAll, withHop } from './value.js';
import { emptyFacts } from './types.js';
const TEXT_GO_TYPE = /^(?:\*?string|\[\]string|template\.HTML|sql\.NullString|\*template\.HTML|interface\{\}|any|json\.RawMessage)$/;
export function emptyGoIndex() {
    return { structs: new Map(), funcs: new Map(), collections: new Map(), mounts: new Map(), lines: new Map() };
}
/** Add one Go file's structs, functions and collection variables to `index`. */
export function indexGoFile(file, root, code, index) {
    index.lines.set(file, code.split('\n'));
    for (const n of nodesWithin(root, () => false)) {
        if (n.type === 'type_spec') {
            const name = n.childForFieldName('name')?.text;
            const type = n.childForFieldName('type');
            if (!name || type?.type !== 'struct_type')
                continue;
            const fields = new Map();
            for (const fd of type.namedChildren[0]?.namedChildren ?? []) {
                if (fd.type !== 'field_declaration')
                    continue;
                const ftype = fd.childForFieldName('type')?.text ?? '';
                const tag = fd.childForFieldName('tag')?.text ?? '';
                const jsonTag = /json:"([^",]*)/.exec(tag)?.[1];
                for (const fname of fd.namedChildren.filter(c => c.type === 'field_identifier')) {
                    if (jsonTag === '-')
                        continue;
                    fields.set(fname.text, { json: (jsonTag || fname.text).toLowerCase(), text: TEXT_GO_TYPE.test(ftype) });
                }
            }
            index.structs.set(name, { fields });
        }
        else if (n.type === 'function_declaration' || n.type === 'method_declaration') {
            const name = n.childForFieldName('name')?.text;
            if (!name)
                continue;
            const list = index.funcs.get(name) ?? [];
            list.push({ file, node: n });
            index.funcs.set(name, list);
        }
    }
    for (const m of code.matchAll(/\b(\w+)\s*:?=\s*[\w.()"]*?\.Collection\(\s*"([^"]+)"/g))
        index.collections.set(m[1], m[2]);
    for (const m of code.matchAll(/\.Mount\(\s*"([^"]*)"\s*,\s*(\w+)\(/g))
        index.mounts.set(m[2], m[1]);
}
const ROUTE_METHODS = {
    GET: 'GET', POST: 'POST', PUT: 'PUT', DELETE: 'DELETE', PATCH: 'PATCH', OPTIONS: 'OPTIONS', HEAD: 'HEAD', Any: null,
    Get: 'GET', Post: 'POST', Put: 'PUT', Delete: 'DELETE', Patch: 'PATCH', Options: 'OPTIONS', Head: 'HEAD',
    HandleFunc: null, Handle: null,
};
const PREFIX_CALLS = new Set(['PathPrefix', 'Group', 'Route']);
function originAt(ctx, n, type) {
    const line = lineOf(n);
    return { file: ctx.file, line, code: (ctx.lines[line - 1] ?? '').trim(), type, hops: [] };
}
function hopAt(ctx, n) {
    const line = lineOf(n);
    return { file: ctx.file, method: ctx.method, line, code: (ctx.lines[line - 1] ?? '').trim(), variable: '' };
}
function callParts(n) {
    const fn = n.childForFieldName('function');
    const args = n.childForFieldName('arguments')?.namedChildren ?? [];
    if (fn?.type === 'selector_expression')
        return { recv: fn.childForFieldName('operand'), name: fn.childForFieldName('field')?.text ?? '', args };
    return { recv: null, name: fn?.text ?? '', args };
}
/** Analyse one Go file: route registrations (with their handlers' responses) and stores. */
export function analyzeGoFile(file, root, lines, index) {
    const facts = emptyFacts();
    const handlersDone = new Set();
    for (const fn of root.namedChildren.filter(c => c.type === 'function_declaration' || c.type === 'method_declaration')) {
        const fname = fn.childForFieldName('name')?.text ?? '';
        const base = index.mounts.get(fname) ?? '';
        const body = fn.childForFieldName('body');
        if (body)
            walkRoutes(body, new Map(), routeSegments(base), file, lines, index, facts);
        // Every handler-shaped function is analysed for its stores, routed or not.
        const h = handlerShape(fn);
        if (h && !handlersDone.has(fn.id)) {
            handlersDone.add(fn.id);
            const r = analyzeHandler(fn, { file, lines, method: fname, index });
            facts.writes.push(...r.writes);
        }
    }
    return facts;
}
function walkRoutes(node, prefixes, base, file, lines, index, facts) {
    const prefixOf = (recv) => {
        if (!recv)
            return base;
        if (recv.type === 'identifier')
            return prefixes.get(recv.text) ?? base;
        if (recv.type === 'call_expression') {
            const { recv: r2, name, args } = callParts(recv);
            const p = literalString(args[0]);
            if (PREFIX_CALLS.has(name) && p !== null)
                return [...prefixOf(r2), ...routeSegments(p)];
            return prefixOf(r2);
        }
        return base;
    };
    for (const n of nodesWithin(node, c => c.type === 'func_literal')) {
        if (n.type === 'short_var_declaration' || n.type === 'assignment_statement') {
            const left = n.childForFieldName('left')?.namedChildren[0];
            const right = n.childForFieldName('right')?.namedChildren[0];
            if (left?.type === 'identifier' && right?.type === 'call_expression') {
                const { name } = callParts(right);
                if (PREFIX_CALLS.has(name) || name === 'Subrouter' || name === 'NewRouter' || name === 'Default' || name === 'New') {
                    prefixes.set(left.text, prefixOf(right));
                }
            }
            continue;
        }
        if (n.type !== 'call_expression')
            continue;
        const { recv, name, args } = callParts(n);
        // chi `r.Route("/api", func(r chi.Router) { ... })`
        if (name === 'Route' && args[1]?.type === 'func_literal') {
            const p = literalString(args[0]);
            const param = args[1].childForFieldName('parameters')?.namedChildren[0]?.childForFieldName('name')?.text;
            const inner = new Map(prefixes);
            if (param && p !== null)
                inner.set(param, [...prefixOf(recv), ...routeSegments(p)]);
            const body = args[1].childForFieldName('body');
            if (body)
                walkRoutes(body, inner, base, file, lines, index, facts);
            continue;
        }
        if (!(name in ROUTE_METHODS) || args.length < 2)
            continue;
        let path = literalString(args[0]);
        if (path === null)
            continue;
        let method = ROUTE_METHODS[name];
        // Go 1.22 patterns: `mux.HandleFunc("GET /items/{id}", h)`.
        const pattern = /^([A-Z]+)\s+(\/.*)$/.exec(path);
        if (pattern) {
            method = pattern[1];
            path = pattern[2];
        }
        if (!path.startsWith('/'))
            continue;
        // gorilla `.HandleFunc(...).Methods("GET")`
        const sel = n.parent;
        let methods = method ? new Set([method]) : null;
        if (sel?.type === 'selector_expression' && sel.childForFieldName('field')?.text === 'Methods' && sel.parent?.type === 'call_expression') {
            const ms = (sel.parent.childForFieldName('arguments')?.namedChildren ?? []).map(literalString).filter((s) => s !== null);
            if (ms.length > 0)
                methods = new Set(ms.map(m => m.toUpperCase()));
        }
        const segments = joinSegments(recv?.type === 'identifier' && recv.text === 'http' ? base : prefixOf(recv), path);
        const handlerNode = resolveGoHandler(args[args.length - 1], index);
        let response = null;
        let responseLine = lineOf(n);
        let unresolved = false;
        let handlerName = args[args.length - 1].text;
        if (handlerNode) {
            handlerName = handlerNode.node.childForFieldName('name')?.text ?? handlerName;
            const hfile = handlerNode.file || file;
            const r = analyzeHandler(handlerNode.node, {
                file: hfile, lines: index.lines.get(hfile) ?? lines, method: handlerName, index,
            });
            response = r.response;
            if (r.responseLine)
                responseLine = r.responseLine;
            if (handlerNode.node.type === 'func_literal')
                facts.writes.push(...r.writes);
        }
        else {
            unresolved = true;
        }
        facts.routes.push({
            methods, segments, file, line: lineOf(n), handler: handlerName, response,
            responseLine, ...(unresolved ? { unresolved: true } : {}),
        });
    }
}
function resolveGoHandler(arg, index) {
    let a = arg;
    // `http.HandlerFunc(fn)`
    if (a.type === 'call_expression' && /HandlerFunc$/.test(a.childForFieldName('function')?.text ?? '')) {
        a = a.childForFieldName('arguments')?.namedChildren[0] ?? null;
    }
    if (!a)
        return null;
    if (a.type === 'func_literal')
        return { node: a, file: '' };
    const name = a.type === 'selector_expression' ? a.childForFieldName('field')?.text : a.type === 'identifier' ? a.text : undefined;
    if (!name)
        return null;
    const found = index.funcs.get(name);
    if (!found || found.length === 0)
        return null;
    return found[0];
}
function handlerShape(fn) {
    const params = fn.childForFieldName('parameters')?.text ?? '';
    return /http\.ResponseWriter|\*http\.Request|\*gin\.Context|echo\.Context|fiber\.Ctx/.test(params);
}
// ---------------------------------------------------------------------------
// Handler evaluation
// ---------------------------------------------------------------------------
const CLEAN_FUNCS = /^(?:strconv\.\w+|len|cap|html\.EscapeString|template\.HTMLEscapeString|template\.JSEscapeString|url\.QueryEscape|url\.PathEscape|strings\.(?:Contains\w*|HasPrefix|HasSuffix|Index\w*|Count|EqualFold|Compare)|bluemonday\.\w+|uuid\.\w+|time\.\w+|errors\.\w+)$/;
const TEXT_FUNCS = /^(?:fmt\.Sprint\w*|strings\.\w+|string|template\.HTML|bytes\.\w+|path\.\w+|filepath\.\w+)$/;
const REQUEST_GETTERS = new Set(['Query', 'DefaultQuery', 'Param', 'PostForm', 'DefaultPostForm', 'GetHeader', 'Cookie', 'GetQuery', 'QueryParam', 'FormValue', 'Params', 'QueryArray', 'PostFormArray']);
const BIND_METHODS = new Set(['ShouldBindJSON', 'BindJSON', 'ShouldBind', 'Bind', 'ShouldBindQuery', 'BindQuery', 'ShouldBindWith', 'BodyParser']);
const INSERTS = new Set(['InsertOne', 'InsertMany', 'ReplaceOne', 'UpdateOne', 'UpdateMany', 'FindOneAndReplace', 'FindOneAndUpdate']);
const GORM_WRITES = new Set(['Create', 'Save', 'CreateInBatches', 'FirstOrCreate', 'Updates']);
const GORM_READS = new Set(['Find', 'First', 'Last', 'Take', 'Scan']);
const MONGO_READS = new Set(['Find', 'FindOne', 'Aggregate']);
class GoEval {
    ctx;
    env = new Map();
    types = new Map();
    sqlRows = new Map();
    writerName = 'w';
    ctxName;
    /** Names of `*http.Request` parameters: a call on one (`r.FormValue("q")`) is a source there. */
    requests = new Set();
    constructor(ctx) {
        this.ctx = ctx;
    }
    structOf(v) {
        const t = (this.types.get(v) ?? '').replace(/^[*&]|^\[\]\*?/g, '').replace(/^\*/, '');
        return this.ctx.index.structs.get(t);
    }
    structName(v) {
        const t = (this.types.get(v) ?? '').replace(/^\[\]/, '').replace(/^\*/, '');
        return this.ctx.index.structs.has(t) ? t : undefined;
    }
    jsonName(v, field) {
        const s = v ? this.structOf(v) : undefined;
        return s?.fields.get(field)?.json ?? field.toLowerCase();
    }
    /** A struct decoded from the request: each text field carries it. */
    bound(target, origin) {
        const name = target.type === 'unary_expression' ? target.childForFieldName('operand')?.text : target.text;
        if (!name)
            return;
        const s = this.structOf(name);
        const v = s ? fieldsOf([...s.fields.values()].filter(f => f.text).map(f => f.json), origin) : { whole: origin };
        this.env.set(name, merge(this.env.get(name), v));
    }
    storeKey(recv) {
        if (!recv)
            return undefined;
        const inline = /\.Collection\(\s*"([^"]+)"/.exec(recv.text);
        if (inline)
            return 'mongo:' + inline[1];
        const last = recv.text.split(/\W/).filter(Boolean).pop();
        if (!last)
            return undefined;
        const coll = this.ctx.index.collections.get(last);
        return coll ? 'mongo:' + coll : 'mongo:var:' + last;
    }
    eval(n) {
        if (!n)
            return null;
        switch (n.type) {
            case 'identifier':
                if (this.env.has(n.text))
                    return this.env.get(n.text) ?? null;
                // A package-level name or a closure's: not followed.
                return { opaque: true };
            case 'parenthesized_expression':
                return this.eval(n.namedChildren[0]);
            case 'unary_expression':
                return this.eval(n.childForFieldName('operand'));
            case 'selector_expression': {
                const op = n.childForFieldName('operand');
                const field = n.childForFieldName('field')?.text ?? '';
                return member(this.eval(op), this.jsonName(op?.type === 'identifier' ? op.text : undefined, field));
            }
            case 'index_expression': {
                const idx = literalString(n.childForFieldName('index'));
                const v = this.eval(n.childForFieldName('operand'));
                return idx !== null ? member(v, idx) ?? (v?.whole ? { whole: v.whole } : null) : v;
            }
            case 'binary_expression': {
                const op = n.childForFieldName('operator')?.text ?? '';
                if (op !== '+')
                    return null;
                return asText(merge(this.eval(n.childForFieldName('left')), this.eval(n.childForFieldName('right'))));
            }
            case 'composite_literal':
                return this.evalComposite(n);
            case 'call_expression':
                return this.evalCall(n);
            default:
                return null;
        }
    }
    evalComposite(n) {
        const type = n.childForFieldName('type')?.text ?? '';
        const body = n.childForFieldName('body');
        if (!body)
            return null;
        const struct = this.ctx.index.structs.get(type.replace(/^\*/, ''));
        const fields = new Map();
        let elems = null;
        for (const el of body.namedChildren) {
            if (el.type === 'keyed_element') {
                const key = el.childForFieldName('key') ?? el.namedChildren[0];
                const value = el.childForFieldName('value') ?? el.namedChildren[1];
                const keyText = key?.namedChildren[0] ? (literalString(key.namedChildren[0]) ?? key.namedChildren[0].text) : '';
                const v = this.eval(value?.namedChildren[0] ?? value);
                if (!v)
                    continue;
                const json = struct?.fields.get(keyText)?.json ?? keyText.toLowerCase();
                fields.set(json, v);
            }
            else {
                elems = merge(elems, this.eval(el.namedChildren[0] ?? el));
            }
        }
        return merge(elems, fields.size > 0 ? { fields } : null);
    }
    evalCall(n) {
        const { recv, name, args } = callParts(n);
        const full = (n.childForFieldName('function')?.text ?? '').replace(/\s+/g, '');
        if (CLEAN_FUNCS.test(full))
            return null;
        // gin/echo context getters, `r.FormValue("q")`, `r.URL.Query().Get("q")`.
        if (recv && this.ctxName && recv.text === this.ctxName && REQUEST_GETTERS.has(name)) {
            return { whole: originAt(this.ctx, n, name === 'Param' || name === 'Params' ? 'http_path' : 'http_param') };
        }
        let root = recv;
        while (root && (root.type === 'selector_expression' || root.type === 'call_expression')) {
            root = root.type === 'selector_expression' ? root.childForFieldName('operand') : root.childForFieldName('function');
        }
        if (root?.type === 'identifier' && this.requests.has(root.text) && name !== 'Context' && name !== 'WithContext') {
            return { whole: originAt(this.ctx, n, /Header|Cookie/.test(full) ? 'http_header' : 'http_param') };
        }
        if (recv && MONGO_READS.has(name) && args.length >= 1 && args[0].type !== 'unary_expression') {
            const key = this.storeKey(recv);
            if (key)
                return this.read(key, n);
        }
        const argValues = args.map(a => this.eval(a));
        // A package (`fmt.`, `strings.`) or package-level value as receiver carries nothing itself.
        const recvValue = recv && !(recv.type === 'identifier' && !this.env.has(recv.text)) ? this.eval(recv) : null;
        if (full === 'append')
            return mergeAll(argValues);
        if (TEXT_FUNCS.test(full))
            return asText(merge(recvValue, mergeAll(argValues)));
        if (full === 'mux.Vars' || full === 'chi.URLParam')
            return mergeAll(argValues) ? asText(mergeAll(argValues)) : null;
        if (/^json\.(?:Marshal|MarshalIndent)$/.test(full))
            return argValues[0] ?? null;
        const all = merge(recvValue, mergeAll(argValues));
        if (all && isTainted(all))
            return asText(all);
        if (/^(?:context|fmt|log|http|errors|strconv|time)\./.test(full))
            return null;
        return all ?? { opaque: true };
    }
    read(key, n) {
        const line = lineOf(n);
        return { reads: [{ key, path: [], file: this.ctx.file, line, code: (this.ctx.lines[line - 1] ?? '').trim(), method: this.ctx.method }] };
    }
    /** Statement-level effects of a call: decoding, saving, reading into a variable, writing the response. */
    effects(n, result) {
        const { recv, name, args } = callParts(n);
        const full = (n.childForFieldName('function')?.text ?? '').replace(/\s+/g, '');
        // json.NewDecoder(r.Body).Decode(&x), c.ShouldBindJSON(&x)
        if (name === 'Decode' && recv?.type === 'call_expression' && /NewDecoder$/.test(recv.childForFieldName('function')?.text ?? '')) {
            const src = recv.childForFieldName('arguments')?.namedChildren[0];
            if (src && isTainted(this.eval(src)) && args[0])
                this.bound(args[0], originAt(this.ctx, n, 'http_body'));
            else if (args[0])
                this.into(args[0], this.eval(recv));
            return;
        }
        if (recv && this.ctxName && recv.text === this.ctxName && BIND_METHODS.has(name) && args[0]) {
            this.bound(args[0], originAt(this.ctx, n, 'http_body'));
            return;
        }
        if (full === 'json.Unmarshal' && args.length >= 2 && isTainted(this.eval(args[0]))) {
            this.bound(args[1], originAt(this.ctx, n, 'http_body'));
            return;
        }
        // cursor.All(ctx, &xs), cursor.Decode(&x), coll.FindOne(...).Decode(&x)
        if ((name === 'All' || name === 'Decode') && recv && args.length >= 1) {
            this.into(args[args.length - 1], this.eval(recv));
            return;
        }
        if (recv && INSERTS.has(name) && args.length >= 2) {
            const key = this.storeKey(recv);
            const v = this.eval(args[args.length - 1]);
            if (key && v && isTainted(v))
                result.writes.push({ key, value: withHop(v, hopAt(this.ctx, n)) });
            return;
        }
        const sqlRows = name === 'Scan' && recv ? (recv.type === 'identifier' ? this.sqlRows.get(recv.text) : this.sqlQuery(recv)) : undefined;
        if (recv && !sqlRows && args[0]?.type === 'unary_expression' && args[0].childForFieldName('operand')?.type === 'identifier'
            && (GORM_WRITES.has(name) || GORM_READS.has(name))) {
            const target = args[0].childForFieldName('operand')?.text ?? '';
            const struct = this.structName(target);
            if (!struct)
                return;
            if (GORM_WRITES.has(name)) {
                const v = this.eval(args[0]);
                if (v && isTainted(v))
                    result.writes.push({ key: 'table:' + struct, value: withHop(v, hopAt(this.ctx, n)) });
            }
            else {
                this.env.set(target, merge(this.env.get(target), this.read('table:' + struct, n)));
            }
            return;
        }
        if (recv && /^Exec(?:Context)?$/.test(name)) {
            const sqlIdx = name === 'ExecContext' ? 1 : 0;
            const sql = literalString(args[sqlIdx]) ?? '';
            const ins = /^\s*INSERT\s+INTO\s+["`]?(\w+)["`]?\s*(?:\(([^)]*)\))?/i.exec(sql);
            if (!ins)
                return;
            const cols = (ins[2] ?? '').split(',').map(c => c.trim().replace(/["`]/g, '').toLowerCase()).filter(Boolean);
            const values = args.slice(sqlIdx + 1);
            const fields = new Map();
            values.forEach((a, i) => {
                const v = asText(this.eval(a));
                if (v && isTainted(v))
                    fields.set(cols[i] ?? '*', withHop(v, hopAt(this.ctx, n)));
            });
            if (fields.size > 0)
                result.writes.push({ key: 'table:' + ins[1].toLowerCase(), value: { fields } });
            return;
        }
        if (sqlRows) {
            const rows = sqlRows;
            args.forEach((a, i) => {
                const col = rows.cols[i];
                if (!col)
                    return;
                const r = this.read('table:' + rows.table, n);
                (r.reads ?? [])[0].path = [col];
                this.into(a, r);
            });
        }
    }
    sqlQuery(n) {
        if (!n || n.type !== 'call_expression')
            return undefined;
        const { name, args } = callParts(n);
        if (!/^Query(?:Row)?(?:Context)?$/.test(name))
            return undefined;
        const sql = literalString(args[/Context$/.test(name) ? 1 : 0]) ?? '';
        const upper = sql.toUpperCase();
        const select = upper.indexOf('SELECT');
        const from = upper.indexOf(' FROM ');
        if (select < 0 || from < select || upper.slice(0, select).trim() !== '')
            return undefined;
        const table = /^["`]?(\w+)/.exec(sql.slice(from + 6).trim())?.[1];
        if (!table)
            return undefined;
        const cols = sql.slice(select + 6, from).split(',')
            .map(c => c.trim().split(/\s/).filter(Boolean).pop() ?? '')
            .map(c => (c.split('.').pop() ?? '').replace(/["`]/g, '').toLowerCase());
        return { table: table.toLowerCase(), cols };
    }
    /** `&x` / `&x.Field` receives `v`. */
    into(target, v) {
        const t = target.type === 'unary_expression' ? target.childForFieldName('operand') : target;
        if (!t || !v)
            return;
        if (t.type === 'identifier')
            this.env.set(t.text, merge(this.env.get(t.text), v));
        else if (t.type === 'selector_expression') {
            const obj = t.childForFieldName('operand');
            const field = t.childForFieldName('field')?.text ?? '';
            if (obj?.type !== 'identifier')
                return;
            const cur = this.env.get(obj.text) ?? null;
            const fields = new Map(cur?.fields ?? []);
            fields.set(this.jsonName(obj.text, field), merge(fields.get(this.jsonName(obj.text, field)), v));
            this.env.set(obj.text, { ...(cur ?? {}), fields });
        }
    }
    /** What a statement sends back to the client, if it writes the response. */
    responseOf(n) {
        const { recv, name, args } = callParts(n);
        const full = (n.childForFieldName('function')?.text ?? '').replace(/\s+/g, '');
        if (name === 'Encode' && recv?.type === 'call_expression' && /NewEncoder$/.test(recv.childForFieldName('function')?.text ?? '')) {
            return this.eval(args[0]);
        }
        if (recv?.text === this.writerName && name === 'Write')
            return asText(this.eval(args[0]));
        if (/^(?:fmt\.Fprint\w*|io\.WriteString)$/.test(full) && args[0]?.text === this.writerName) {
            return asText(mergeAll(args.slice(1).map(a => this.eval(a))));
        }
        if (recv && this.ctxName && recv.text === this.ctxName && /^(?:JSON|IndentedJSON|PureJSON|JSONP|String|Data|SecureJSON|Blob|HTMLBlob|SendString|Send)$/.test(name)) {
            return mergeAll(args.slice(1).map(a => this.eval(a)));
        }
        if (full === 'render.JSON' || full === 'render.PlainText' || full === 'render.HTML')
            return this.eval(args[args.length - 1]);
        // A project helper that takes the ResponseWriter: `writeJSON(w, 200, payload)`.
        if (!recv && args[0]?.text === this.writerName && args.length >= 2) {
            const helper = this.ctx.index.funcs.get(name)?.[0];
            if (helper && /http\.ResponseWriter/.test(helper.node.childForFieldName('parameters')?.text ?? '')) {
                return this.eval(args[args.length - 1]);
            }
        }
        return undefined;
    }
}
function analyzeHandler(fn, ctx) {
    const ev = new GoEval(ctx);
    const result = { response: null, responseLine: 0, writes: [] };
    for (const p of fn.childForFieldName('parameters')?.namedChildren ?? []) {
        const type = p.childForFieldName('type')?.text ?? '';
        const names = p.namedChildren.filter(c => c.type === 'identifier');
        for (const nm of names) {
            ev.types.set(nm.text, type);
            if (!ev.env.has(nm.text))
                ev.env.set(nm.text, null);
            if (/http\.Request/.test(type)) {
                ev.env.set(nm.text, { whole: originAt(ctx, nm, 'http_param') });
                ev.requests.add(nm.text);
            }
            else if (/http\.ResponseWriter/.test(type))
                ev.writerName = nm.text;
            else if (/gin\.Context|echo\.Context|fiber\.Ctx/.test(type)) {
                ev.ctxName = nm.text;
                ev.writerName = nm.text;
            }
        }
    }
    const body = fn.childForFieldName('body');
    if (!body)
        return result;
    const nodes = nodesWithin(body, () => false);
    for (let pass = 0; pass < 2; pass++) {
        const last = pass === 1;
        for (const n of nodes) {
            switch (n.type) {
                case 'var_spec': {
                    const type = n.childForFieldName('type')?.text ?? '';
                    const names = n.namedChildren.filter(c => c.type === 'identifier');
                    const values = n.childForFieldName('value')?.namedChildren ?? [];
                    names.forEach((nm, i) => {
                        if (type)
                            ev.types.set(nm.text, type);
                        if (values[i])
                            ev.env.set(nm.text, merge(ev.env.get(nm.text), ev.eval(values[i])));
                        else if (!ev.env.has(nm.text))
                            ev.env.set(nm.text, null);
                    });
                    break;
                }
                case 'short_var_declaration':
                case 'assignment_statement': {
                    const left = n.childForFieldName('left')?.namedChildren ?? [];
                    const right = n.childForFieldName('right')?.namedChildren ?? [];
                    if (left.length === 0 || right.length === 0)
                        break;
                    const pairs = left.length === right.length
                        ? left.map((l, i) => [l, right[i]]) : [[left[0], right[0]]];
                    for (const [l, r] of pairs) {
                        if (r.type === 'composite_literal') {
                            const t = r.childForFieldName('type')?.text;
                            if (t && l.type === 'identifier')
                                ev.types.set(l.text, t);
                        }
                        else if (r.type === 'unary_expression' && r.childForFieldName('operand')?.type === 'composite_literal') {
                            const t = r.childForFieldName('operand')?.childForFieldName('type')?.text;
                            if (t && l.type === 'identifier')
                                ev.types.set(l.text, t);
                        }
                        const rows = ev.sqlQuery(r);
                        if (rows && l.type === 'identifier')
                            ev.sqlRows.set(l.text, rows);
                        if (l.type === 'identifier')
                            ev.env.set(l.text, merge(ev.env.get(l.text), ev.eval(r)));
                        else if (l.type === 'selector_expression' || l.type === 'index_expression') {
                            const obj = l.childForFieldName('operand');
                            const f = l.type === 'selector_expression' ? l.childForFieldName('field')?.text ?? '' : (literalString(l.childForFieldName('index')) ?? '*');
                            if (obj?.type === 'identifier') {
                                const cur = ev.env.get(obj.text) ?? null;
                                const fields = new Map(cur?.fields ?? []);
                                const v = withHop(ev.eval(r), hopAt(ctx, n));
                                const key = ev.jsonName(obj.text, f);
                                if (v && isTainted(v))
                                    fields.set(key, v);
                                else
                                    fields.delete(key);
                                ev.env.set(obj.text, { ...(cur ?? {}), fields });
                            }
                        }
                    }
                    break;
                }
                case 'call_expression': {
                    ev.effects(n, last ? result : { response: null, responseLine: 0, writes: [] });
                    if (!last)
                        break;
                    const sent = ev.responseOf(n);
                    if (sent !== undefined) {
                        if (sent)
                            result.response = merge(result.response, withHop(sent, hopAt(ctx, n)));
                        result.responseLine ||= lineOf(n);
                    }
                    break;
                }
            }
        }
    }
    return result;
}
//# sourceMappingURL=go-backend.js.map