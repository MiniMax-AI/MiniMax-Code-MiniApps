/**
 * Express query values used as strings without a type check (CWE-1287).
 *
 * Express 4 parses the query string with `qs` by default (the "extended"
 * parser): `?x[]=a&x[]=b` gives `req.query.x` an array and `?x[k]=v` an
 * object. Express 5's default "simple" parser (`node:querystring`) does not
 * build objects from `?x[k]=v`, but a repeated key (`?x=a&x=b`) still gives
 * an array. A string check then answers for the wrong shape:
 * `['../etc/passwd'].includes('..')` is false, so an array slips past a
 * substring deny-list, and a TypeScript `as string` cast checks nothing at
 * runtime. Each shape below is a low-severity flow from the `req.query` read.
 *
 * Only Express handlers are considered: a function registered on an Express
 * application or router (`app.get(path, fn)`, `router.post(path, fn)`,
 * `router.route(path).get(fn)`, `app.use(fn)`; see `js-express-handlers.ts`),
 * inline or by name, in this file or, through `analyzeProject`, from another
 * file (`router.get('/u', users.list)`). Its first parameter is the request.
 *
 *   1. Opt-in (`includeSpeculative`, tagged `speculative`): `const f = req.query.filter as string`
 *      (or `<string>req.query.filter`, or the cast inline in a call), then the
 *      value is passed to a call or has a method called on it. The flow ends
 *      at that use. With the option, a function whose first parameter is typed
 *      as the `Request` of an `express` import also counts as a handler.
 *   1b. On by default: the same cast in a handler an Express application or
 *      router registers, when the value (or an object property carrying it,
 *      `find({ filter })`) reaches a string check: `.includes`, `.indexOf`,
 *      `.lastIndexOf`, `.startsWith`, `.endsWith`, `.match` called on it, a
 *      regex `.test` of it, or `.startsWith` / `.endsWith` given it. The check
 *      may be in the handler, in a same-file helper, or, through
 *      `analyzeProject` (`castReach`), in another project file the value is
 *      passed to, a few calls deep (controller → service → repository).
 *      Reported at the cast, with the check as a trace step.
 *   2. On by default: the value is passed to a same-file helper that applies
 *      string checks to its parameter (`.includes`, `.indexOf`, `.startsWith`,
 *      `.endsWith`, `.match`, a regex `.test`), in an `if` / ternary condition,
 *      and is used afterwards: `if (!isSafe(name)) return …; send(name)`. The
 *      flow ends at the helper's check.
 *
 * Not reported: a `typeof x === 'string'` or `Array.isArray(x)` check of the
 * value (or of the `req.query` field) in the function, a `String(…)`
 * conversion, a schema parse (zod / joi / yup: `.parse(x)`, `.safeParse(x)`,
 * `.validate(x)`) of the value or a parse whose result is used instead,
 * `req.params` (always a string), and, for shape 1, a value only logged
 * (`console.*`, or a `log` / `info` / `warn` / `error` / `debug` / `trace`
 * method).
 *
 * Lines are matched in a compacted form (`compact`): runs of whitespace are
 * one space, and none is left next to punctuation, so the patterns need no
 * optional whitespace.
 */
import { maskLiterals } from './passes/prototype-pollution-pass.js';
import { functionBodies, lineStarts, openParen, trailingIdentifier, withoutReturnType } from './js-source-text.js';
import { expressRegistrations, importsExpress } from './js-express-handlers.js';
import { SPECULATIVE_TAG } from './python-flask-authz.js';
import { collectShape1bHits, withoutLogCalls } from './js-untyped-query-cast.js';
export { passedOn, stringUse, withoutLogCalls } from './js-untyped-query-cast.js';
export const UNTYPED_QUERY_SINK = 'improper_type_validation';
const CONFIDENCE = 0.6;
/** Shape 1 (a cast to string) is speculative: reported only with `includeSpeculative`. */
const CAST_CONFIDENCE = 0.4;
const IDENT = String.raw `[A-Za-z_$][\w$]*`;
/** `<req>.query.x`, `<req>.query?.x`, `<req>.query['x']` in compacted text, for the request parameter `req`. */
function queryRead(req) {
    const r = esc(req);
    return String.raw `${r}\.query(?:\?\.|\.)(${IDENT})|${r}\.query(?:\?\.)?\[['"](${IDENT})['"]\]`;
}
const STRING_CHECKS = ['includes', 'indexOf', 'lastIndexOf', 'startsWith', 'endsWith', 'match'];
/** `text` with whitespace runs as one space and none beside punctuation. */
export function compact(text) {
    return text.replace(/\s+/g, ' ').replace(/ ?([.,;:()[\]{}=<>?!&|+*/%-]) ?/g, '$1').trim();
}
/** Schema-parse calls that check a value's type (zod `parse` / `safeParse` / `parseAsync`, joi / yup `validate`). */
const SCHEMA_PARSE = String.raw `\.(?:parse|safeParse|parseAsync|safeParseAsync|validate|validateSync|validateAsync|assert)\(`;
/** A schema parse of `name` in compacted `body` (`z.string().parse(q)`, `schema.validate(q)`). */
function schemaParsed(body, name) {
    return new RegExp(String.raw `${SCHEMA_PARSE}${esc(name)}(?: as string)?[,)]`).test(body);
}
/** The cast at `at` in compacted `line` is an argument of a schema parse (`z.string().parse(req.query.q as string)`). */
function schemaParsedAt(line, at) {
    return new RegExp(`${SCHEMA_PARSE}$`).test(line.slice(0, at + 1));
}
function esc(name) {
    return name.replace(/[$]/g, '\\$');
}
function mentions(text, name) {
    return new RegExp(String.raw `(?<![\w$.])${name.split('.').map(esc).join('\\.')}(?![\w$])`).test(text);
}
/** Top-level parameters of a parameter list (`a: Request<{}, {}>, b` → two). */
export function splitParams(list) {
    const out = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (c === '(' || c === '[' || c === '{' || c === '<')
            depth++;
        else if ((c === ')' || c === ']' || c === '}' || c === '>') && list[i - 1] !== '=')
            depth--;
        else if (c === ',' && depth === 0) {
            out.push(list.slice(start, i));
            start = i + 1;
        }
    }
    if (list.slice(start).trim() !== '')
        out.push(list.slice(start));
    return out;
}
/** A parameter's name: `name`, `name: T`, `name = d`, `name?: T`, `...name`. */
export function paramName(param) {
    let p = param.trim();
    if (p.startsWith('...'))
        p = p.slice(3);
    const cut = p.search(/[?:=]/);
    return (cut >= 0 ? p.slice(0, cut) : p).trim();
}
/** A type check of `name` (`typeof name === 'string'`, `Array.isArray(name)`) in compacted `body`. */
export function typeChecked(body, name) {
    const n = name.split('.').map(esc).join(String.raw `\??\.`);
    return new RegExp(String.raw `typeof ?\(?${n}\)?[!=]==?['"\`](?:string|object)['"\`]|['"\`](?:string|object)['"\`][!=]==?typeof ?\(?${n}(?![\w$])|Array\.isArray\(${n}\)`).test(body);
}
/** The name a function body is bound to: `function f(…)`, `const f = (…) =>`, `const f = function (…)`. */
function functionName(head) {
    let h = head.trimEnd();
    const arrow = h.endsWith('=>');
    if (arrow)
        h = h.slice(0, -2).trimEnd();
    h = withoutReturnType(h);
    if (h.endsWith(')')) {
        const k = openParen(h);
        if (k < 0)
            return undefined;
        h = h.slice(0, k).trimEnd();
    }
    else if (arrow) {
        const p = trailingIdentifier(h);
        if (!p)
            return undefined;
        h = h.slice(0, -p.length).trimEnd();
    }
    else {
        return undefined;
    }
    if (h.endsWith('>')) {
        const lt = h.lastIndexOf('<');
        if (lt >= 0)
            h = h.slice(0, lt).trimEnd();
    }
    const last = trailingIdentifier(h);
    if (last && last !== 'function' && last !== 'async') {
        const before = h.slice(0, -last.length).trimEnd();
        return before.endsWith('function') ? last : undefined;
    }
    if (last === 'function' || last === 'async') {
        h = h.slice(0, -last.length).trimEnd();
        const again = trailingIdentifier(h);
        if (again === 'async')
            h = h.slice(0, -again.length).trimEnd();
    }
    if (!h.endsWith('='))
        return undefined;
    const decl = new RegExp(String.raw `(?:const|let|var) (${IDENT})(?::[^=]+)?=$`).exec(compact(h));
    return decl?.[1];
}
/**
 * The name a function body can be registered by: a declaration or a bound
 * expression (see `functionName`), a method (`async list(req, res) {`), a
 * class property (`list: RequestHandler = async (req, res) =>`), an object
 * key (`list: (req, res) =>`) or an exports member (`exports.list = …`).
 */
function handlerName(head) {
    let h = head.trimEnd();
    const arrow = h.endsWith('=>');
    if (arrow)
        h = h.slice(0, -2).trimEnd();
    h = withoutReturnType(h);
    if (h.endsWith(')')) {
        const k = openParen(h);
        if (k < 0)
            return undefined;
        h = h.slice(0, k).trimEnd();
    }
    else if (arrow) {
        const p = trailingIdentifier(h);
        if (!p)
            return undefined;
        h = h.slice(0, -p.length).trimEnd();
    }
    else {
        return undefined;
    }
    if (h.endsWith('>')) {
        const lt = h.lastIndexOf('<');
        if (lt >= 0)
            h = h.slice(0, lt).trimEnd();
    }
    if (h.endsWith('*'))
        h = h.slice(0, -1).trimEnd();
    for (const kw of ['async', 'function', 'async']) {
        if (trailingIdentifier(h) === kw)
            h = h.slice(0, -kw.length).trimEnd();
    }
    const last = trailingIdentifier(h);
    if (last) {
        // `function list(`, or a method `list(` after `async` / a modifier / a member end.
        const before = h.slice(0, -last.length).trimEnd();
        if (!/[=:.]$/.test(before))
            return last;
    }
    // `list: RequestHandler =`, `list =`, `exports.list =`, `'list':`.
    let c = compact(h);
    let name;
    if (c.endsWith('=')) {
        c = c.slice(0, -1);
        // A type annotation: `list:RequestHandler`, `list?:Handler<Req>`.
        const colon = c.lastIndexOf(':');
        if (colon > 0 && /^[\w$.<>[\]|&, ]+$/.test(c.slice(colon + 1))) {
            const before = c.slice(0, colon).replace(/\?$/, '');
            if (trailingIdentifier(before))
                c = before;
        }
        name = trailingIdentifier(c);
    }
    else if (c.endsWith(':')) {
        name = trailingIdentifier(c.slice(0, -1).replace(/['"]$/, ''));
    }
    return name && name !== 'exports' && name !== 'default' ? name : undefined;
}
/**
 * Same-file helpers whose body applies a string check to a parameter:
 * name → parameter position → the line of that check.
 */
function stringCheckHelpers(code, masked, starts) {
    const out = new Map();
    const lines = code.split('\n');
    for (const fn of functionBodies(masked, starts)) {
        const fname = functionName(masked.slice(Math.max(0, fn.open - 400), fn.open));
        if (!fname)
            continue;
        const params = splitParams(fn.params).map(paramName);
        const bodyLines = lines.slice(fn.startLine - 1, fn.endLine).map(compact);
        const body = bodyLines.join('\n');
        const checked = new Map();
        params.forEach((p, i) => {
            if (!new RegExp(`^${IDENT}$`).test(p) || typeChecked(body, p))
                return;
            const onParam = (t) => STRING_CHECKS.some(m => new RegExp(String.raw `(?<![\w$.])${esc(p)}(?:\?\.|\.)${m}\(`).test(t))
                || new RegExp(String.raw `\.test\(${esc(p)}\)`).test(t);
            const at = bodyLines.findIndex(onParam);
            if (at >= 0)
                checked.set(i, fn.startLine + at);
        });
        if (checked.size > 0)
            out.set(fname, checked);
    }
    return out;
}
/** Top-level arguments of the call whose `(` is at `open` (bracket depth read from `masked`). */
function argsAt(text, masked, open) {
    const args = [];
    let depth = 0;
    let start = open + 1;
    for (let i = open; i < masked.length; i++) {
        const c = masked[i];
        if (c === '(' || c === '[' || c === '{')
            depth++;
        else if (c === ')' || c === ']' || c === '}') {
            if (--depth === 0) {
                args.push(text.slice(start, i));
                return args;
            }
        }
        else if (c === ',' && depth === 1) {
            args.push(text.slice(start, i));
            start = i + 1;
        }
    }
    return args;
}
/** `arg` without wrapping parentheses and a string cast: `(name as string)` → `name`. */
export function uncast(arg) {
    let a = arg.trim();
    for (let k = 0; k < 2; k++) {
        if (a.startsWith('(') && a.endsWith(')') && openParen(a) === 0)
            a = a.slice(1, -1).trim();
        if (a.endsWith(' as string'))
            a = a.slice(0, -' as string'.length).trim();
        if (a.startsWith('<string>'))
            a = a.slice('<string>'.length).trim();
    }
    return a;
}
function usedLater(lines, from, end, name, conversionsCount = false, skipLogs = false) {
    const n = esc(name);
    // An argument, a method receiver, or a value in an object literal passed to a call (`find({ filter: f })`).
    const asArg = new RegExp(String.raw `[(,](?:\.\.\.)?${n}(?:[,)]|\?\?|\|\|| as )|(?<![\w$.])${n}(?:\?\.|\.)${IDENT}\(|\(\{[^{}]*[{,:]${n}[,}]`);
    // Passing it to a conversion makes a string or a number of it: not a use as a string.
    const conversion = new RegExp(String.raw `(?<![\w$.])(?:String|Number|Boolean|parseInt|parseFloat|encodeURIComponent)\(${n}(?: as string)?[,)]`, 'g');
    for (let l = from; l <= end; l++) {
        const raw = skipLogs ? withoutLogCalls(lines[l - 1] ?? '') : lines[l - 1] ?? '';
        const t = conversionsCount ? raw : raw.replace(conversion, m => ' '.repeat(m.length));
        if (asArg.test(t))
            return l;
    }
    return undefined;
}
/** `x = req.query.f` / `{ f } = req.query`: the locals a compacted line binds to query fields of `req`. */
function queryBindings(line, req) {
    const out = [];
    const decl = new RegExp(String.raw `(?:const|let|var) (${IDENT})(?::string)?=(<string>)?\(?(?:${queryRead(req)})(\)? ?as string\b)?`).exec(line);
    if (decl) {
        out.push({ name: decl[1], field: (decl[3] ?? decl[4]), cast: !!decl[2] || !!decl[5] });
        return out;
    }
    const destr = new RegExp(String.raw `(?:const|let|var) ?\{([^{}=]*)\}=${esc(req)}\.query(?: as ([^;]+))?;?$`).exec(line);
    if (!destr)
        return out;
    const cast = (destr[2] ?? '').includes(':string');
    for (const part of destr[1].split(',')) {
        const colon = part.indexOf(':');
        const key = (colon >= 0 ? part.slice(0, colon) : part).trim();
        let local = colon >= 0 ? part.slice(colon + 1).trim() : key;
        const eq = local.indexOf('=');
        if (eq >= 0)
            local = local.slice(0, eq).trim();
        if (!new RegExp(`^${IDENT}$`).test(key))
            continue;
        out.push({ name: new RegExp(`^${IDENT}$`).test(local) ? local : key, field: key, cast });
    }
    return out;
}
/** A ternary `c ? a : b` on the line: a `?` that is not `?.` / `??`, with a `:` after it. */
function isTernary(text) {
    for (let i = text.indexOf('?'); i >= 0; i = text.indexOf('?', i + 1)) {
        const next = text[i + 1];
        if (next === '.' || next === '?' || text[i - 1] === '?')
            continue;
        if (text.indexOf(':', i + 1) > i)
            return true;
    }
    return false;
}
/**
 * The CWE-1287 flows of a JS/TS file, with their sinks and the request
 * sources they start from.
 */
export function findJsUntypedQueryFlows(code, language, options = {}) {
    const empty = { sources: [], sinks: [], flows: [] };
    if (language !== 'javascript' && language !== 'typescript')
        return empty;
    if (!code.includes('.query'))
        return empty;
    const masked = maskLiterals(code);
    const starts = lineStarts(code);
    const lines = code.split('\n');
    const compacted = lines.map(compact);
    const bodies = functionBodies(masked, starts);
    const speculative = options.includeSpeculative === true;
    // Express handlers: inline in a registration, or registered by name here or from another file.
    const regs = expressRegistrations(code, masked);
    const inlineHandlers = new Set();
    for (const [s, e] of regs.inline) {
        const first = bodies.filter(b => b.open >= s && b.open < e).sort((a, b) => a.open - b.open)[0];
        if (first)
            inlineHandlers.add(first.open);
    }
    const named = new Set([...regs.refs.map(r => r.slice(r.lastIndexOf('.') + 1)), ...(options.registeredHandlers ?? [])]);
    const typedExpressRequest = speculative && importsExpress(code);
    const handlerKind = (fn) => {
        if (inlineHandlers.has(fn.open))
            return 'registered';
        const name = named.size > 0 ? handlerName(masked.slice(Math.max(0, fn.open - 400), fn.open)) : undefined;
        if (name && named.has(name))
            return 'registered';
        // Opt-in: a first parameter typed as the Express `Request` (`req: Request`, `req: express.Request<…>`).
        if (typedExpressRequest && /:\s*(?:express\s*\.\s*)?Request\b/.test(splitParams(fn.params)[0] ?? ''))
            return 'typed';
        return undefined;
    };
    /** The request parameter of an Express handler: its first parameter. */
    const requestParam = (fn) => {
        if (!handlerKind(fn))
            return undefined;
        const first = paramName(splitParams(fn.params)[0] ?? '');
        return new RegExp(`^${IDENT}$`).test(first) ? first : undefined;
    };
    const hits = [];
    let helpers;
    for (const fn of bodies) {
        const req = requestParam(fn);
        if (!req)
            continue;
        const body = compacted.slice(fn.startLine - 1, fn.endLine).join('\n');
        if (!body.includes(`${req}.query`))
            continue;
        const registered = handlerKind(fn) === 'registered';
        const QUERY_READ = queryRead(req);
        // A nested function with its own request parameter is checked on its own.
        const inner = bodies.filter(b => b.open > fn.open && b.endLine <= fn.endLine && requestParam(b) !== undefined);
        const own = (line) => !inner.some(b => line >= b.startLine && line <= b.endLine);
        const checkedField = (field) => typeChecked(body, `${req}.query.${field}`);
        // Locals bound to a query field.
        const bound = new Map();
        for (let l = fn.startLine; l <= fn.endLine; l++) {
            if (!own(l))
                continue;
            for (const b of queryBindings(compacted[l - 1] ?? '', req))
                bound.set(b.name, { field: b.field, line: l, cast: b.cast });
        }
        // Shape 1 (opt-in): a cast to string, then used.
        if (speculative) {
            for (const [name, b] of bound) {
                if (!b.cast || typeChecked(body, name) || checkedField(b.field) || schemaParsed(body, name))
                    continue;
                const use = usedLater(compacted, b.line + 1, fn.endLine, name, false, true);
                if (use === undefined || !own(use))
                    continue;
                hits.push({ sourceLine: b.line, sinkLine: use, variable: name, what: `${req}.query.${b.field} cast to string`, cast: true });
            }
            // Shape 1, inline: `f(req.query.x as string)`.
            const inlineCast = new RegExp(String.raw `[(,]\(?(?:${QUERY_READ})\)? as string\b`);
            for (let l = fn.startLine; l <= fn.endLine; l++) {
                if (!own(l))
                    continue;
                const t = withoutLogCalls(compacted[l - 1] ?? '');
                const m = inlineCast.exec(t);
                if (!m)
                    continue;
                const field = (m[1] ?? m[2]);
                if (queryBindings(t, req).length > 0 || checkedField(field) || schemaParsedAt(t, m.index))
                    continue;
                hits.push({ sourceLine: l, sinkLine: l, variable: field, what: `${req}.query.${field} cast to string`, cast: true });
            }
        }
        // Shape 1b (on by default): a cast of a registered handler that reaches a
        // string check, here, in a same-file helper, or in another project file.
        if (registered) {
            helpers ??= stringCheckHelpers(code, masked, starts);
            hits.push(...collectShape1bHits({
                compacted,
                helpers,
                own,
                checkedField,
                typeCheckedBody: name => typeChecked(body, name),
                schemaParsed: name => schemaParsed(body, name),
                schemaParsedAt,
                queryBindings: line => queryBindings(line, req),
                uncast,
                argsAt,
                maskLiterals,
                castReach: options.castReach,
                fnStart: fn.startLine,
                fnEnd: fn.endLine,
                req,
                bound,
            }));
        }
        // Shape 2: a string-check helper decides whether the value is used. The
        // flow ends at the helper's string check. Registered handlers only.
        if (!registered)
            continue;
        helpers ??= stringCheckHelpers(code, masked, starts);
        if (helpers.size === 0)
            continue;
        const callRe = new RegExp(String.raw `(?<![\w$.])(${[...helpers.keys()].map(esc).join('|')})\(`, 'g');
        for (let l = fn.startLine; l <= fn.endLine; l++) {
            if (!own(l))
                continue;
            const t = compacted[l - 1] ?? '';
            const mt = maskLiterals(t);
            const cond = mt.includes('if(') || isTernary(mt) || mt.startsWith('&&') || mt.startsWith('||');
            if (!cond)
                continue;
            for (const m of mt.matchAll(callRe)) {
                const checks = helpers.get(m[1]) ?? new Map();
                const args = argsAt(t, mt, m.index + m[0].length - 1);
                for (const [i, checkLine] of checks) {
                    // `isSafe(name as string)` / `isSafe(<string>name)` pass the same value.
                    const arg = uncast(args[i] ?? '');
                    let name;
                    let sourceLine;
                    let field;
                    const direct = new RegExp(`^(?:${QUERY_READ})$`).exec(arg);
                    if (direct) {
                        field = (direct[1] ?? direct[2]);
                        name = `${req}.query.${field}`;
                        sourceLine = l;
                    }
                    else if (bound.has(arg)) {
                        const b = bound.get(arg);
                        name = arg;
                        field = b.field;
                        sourceLine = b.line;
                    }
                    if (!name || sourceLine === undefined || field === undefined)
                        continue;
                    if (typeChecked(body, name) || checkedField(field))
                        continue;
                    // Used again after the check, in any form: on a later line, or later
                    // on this one (`if (ok(req.query.p)) res.render(req.query.p)`). A
                    // conversion no longer helps: the check already passed on the array.
                    const later = direct
                        ? t.split(`query.${field}`).length > 2 || compacted.slice(l, fn.endLine).some(x => x.includes(`query.${field}`))
                        : compacted.slice(l, fn.endLine).some(x => mentions(x, name));
                    if (!later)
                        continue;
                    hits.push({ sourceLine, sinkLine: checkLine, variable: name, what: `${req}.query.${field} checked as a string by ${m[1]}()` });
                }
            }
        }
    }
    const sources = [];
    const sinks = [];
    const flows = [];
    const seen = new Set();
    // A read the string-check helper shape reports is not reported again as a
    // cast (1b or opt-in); a read 1b reports is not reported again as an opt-in cast.
    const checked = new Set(hits.filter(h => !h.cast && !h.reach).map(h => h.sourceLine));
    const reached = new Set(hits.filter(h => h.reach).map(h => h.sourceLine));
    for (const h of hits) {
        const key = `${h.sourceLine}:${h.sinkLine}`;
        if (seen.has(key) || ((h.cast || h.reach) && checked.has(h.sourceLine)) || (h.cast && reached.has(h.sourceLine)))
            continue;
        seen.add(key);
        const confidence = h.cast ? CAST_CONFIDENCE : CONFIDENCE;
        // The opt-in shape carries the tag every speculative rule's findings carry.
        const tags = h.cast ? { tags: [SPECULATIVE_TAG] } : {};
        sources.push({
            type: 'http_param',
            location: h.what,
            severity: 'low',
            line: h.sourceLine,
            confidence,
            variable: h.variable,
        });
        if (!sinks.some(s => s.line === h.sinkLine)) {
            sinks.push({
                type: UNTYPED_QUERY_SINK,
                cwe: 'CWE-1287',
                line: h.sinkLine,
                location: `${h.what}; an array or object query value is not a string`,
                confidence,
                ...tags,
            });
        }
        flows.push({
            source_line: h.sourceLine,
            sink_line: h.sinkLine,
            source_type: 'http_param',
            sink_type: UNTYPED_QUERY_SINK,
            path: [
                { variable: h.variable, line: h.sourceLine, type: 'source' },
                ...(h.reach?.line !== undefined ? [{ variable: h.variable, line: h.reach.line, type: 'use' }] : []),
                { variable: h.variable, line: h.sinkLine, type: 'sink' },
            ],
            confidence,
            sanitized: false,
            ...(h.reach?.steps ? { steps: h.reach.steps } : {}),
            ...tags,
        });
    }
    return { sources, sinks, flows };
}
/**
 * Add CWE-1287 results to a file's taint, skipping flows (by source and sink
 * line) it already has. A cast flow (opt-in) of a read a string-check flow
 * now reports is taken out: one read is reported once.
 */
export function addUntypedQueryFlows(taint, found) {
    const have = new Set((taint.flows ?? []).filter(f => f.sink_type === UNTYPED_QUERY_SINK).map(f => `${f.source_line}:${f.sink_line}`));
    const flows = found.flows.filter(f => !have.has(`${f.source_line}:${f.sink_line}`));
    if (flows.length === 0)
        return;
    const isCast = (f) => f.sink_type === UNTYPED_QUERY_SINK && (f.tags ?? []).includes(SPECULATIVE_TAG);
    const checked = new Set(flows.filter(f => !isCast(f)).map(f => f.source_line));
    if (checked.size > 0 && taint.flows) {
        const dropped = taint.flows.filter(f => isCast(f) && checked.has(f.source_line));
        if (dropped.length > 0) {
            taint.flows = taint.flows.filter(f => !dropped.includes(f));
            const ends = new Set(taint.flows.filter(f => f.sink_type === UNTYPED_QUERY_SINK).map(f => f.sink_line));
            taint.sinks = taint.sinks.filter(sk => sk.type !== UNTYPED_QUERY_SINK || ends.has(sk.line) || !dropped.some(f => f.sink_line === sk.line));
            taint.sources = taint.sources.filter(so => !(dropped.some(f => f.source_line === so.line) && so.location.endsWith('cast to string')));
        }
    }
    const lines = new Set(flows.flatMap(f => [f.source_line, f.sink_line]));
    for (const s of found.sources) {
        if (!lines.has(s.line))
            continue;
        if (!taint.sources.some(x => x.line === s.line && x.type === s.type && x.variable === s.variable))
            taint.sources.push(s);
    }
    for (const s of found.sinks) {
        if (lines.has(s.line) && !taint.sinks.some(x => x.line === s.line && x.type === s.type))
            taint.sinks.push(s);
    }
    taint.flows = [...(taint.flows ?? []), ...flows];
}
//# sourceMappingURL=js-untyped-query.js.map