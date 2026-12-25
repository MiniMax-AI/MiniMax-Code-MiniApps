/**
 * Go `github.com/jmoiron/sqlx` query methods.
 *
 * The query-string argument of the sqlx query methods on `DB` / `Tx` /
 * `Conn` is a SQL injection sink, as is the query argument of the
 * package-level helpers that take the queryer first
 * (`sqlx.Get(db, &u, q, args...)`). Values after the query are bound
 * parameters: `db.Select(&rows, "... WHERE id = $1", id)` is not a sink use,
 * and the parameterised form is recognised the same way as `database/sql`'s
 * (`isParameterizedQueryCall` in the taint matcher; `isGoSqlxBoundArgsCall`
 * below for the CWE-668 escape fallback).
 *
 * The sinks are import-gated, because `Get` and `Select` are common method
 * names. `Get` / `Select` take a destination before the query, so a context
 * in that slot (`rdb.Get(ctx, key)`) marks another library's method.
 */
import { goDeclarationsOf, goMethodReceiver, goNamedType, goPackageVars } from '../resolution/go-receivers.js';
export const GO_SQLX_MODULE = 'github.com/jmoiron/sqlx';
/** Method → position of the query string on a `DB` / `Tx` / `Conn` receiver. */
const RECEIVER_QUERY_POSITION = new Map([
    ['Queryx', 0], ['QueryRowx', 0], ['Select', 1], ['Get', 1],
    ['NamedExec', 0], ['NamedQuery', 0], ['MustExec', 0],
    ['QueryxContext', 1], ['QueryRowxContext', 1], ['SelectContext', 2], ['GetContext', 2],
    ['NamedExecContext', 1], ['NamedQueryContext', 1], ['MustExecContext', 1],
]);
/** Package-level helpers: the queryer comes first, so the query sits one position later. */
const PACKAGE_FUNCS = new Set([
    'Select', 'Get', 'NamedExec', 'NamedQuery', 'MustExec',
    'SelectContext', 'GetContext', 'NamedExecContext', 'NamedQueryContext', 'MustExecContext',
]);
/** Methods whose argument 0 is a destination (`&rows`), not a context. */
const DESTINATION_FIRST = new Set(['Select', 'Get']);
const RECEIVER_CLASSES = ['DB', 'Tx', 'Conn'];
export const GO_SQLX_SINKS = [
    ...RECEIVER_CLASSES.flatMap(cls => [...RECEIVER_QUERY_POSITION].map(([method, pos]) => ({
        method,
        class: cls,
        type: 'sql_injection',
        cwe: 'CWE-89',
        severity: 'critical',
        arg_positions: [pos],
        languages: ['go'],
        requires_import: [GO_SQLX_MODULE],
        ...(DESTINATION_FIRST.has(method) ? { safe_if_context_arg_at: 0 } : {}),
    }))),
    ...[...RECEIVER_QUERY_POSITION]
        .filter(([method]) => PACKAGE_FUNCS.has(method))
        .map(([method, pos]) => ({
        method,
        class: 'sqlx',
        type: 'sql_injection',
        cwe: 'CWE-89',
        severity: 'critical',
        arg_positions: [pos + 1],
        languages: ['go'],
        requires_import: [GO_SQLX_MODULE],
    })),
];
/** sqlx functions that return a `*sqlx.DB` (documented constructors). */
const SQLX_DB_CONSTRUCTORS = new Set([
    'Connect', 'ConnectContext', 'MustConnect', 'Open', 'MustOpen', 'NewDb',
]);
/** The names the file binds the sqlx package to: `sqlx`, or its import alias. */
function sqlxBindings(imports) {
    const out = new Set();
    for (const i of imports) {
        if (i.from_package === GO_SQLX_MODULE)
            out.add(i.alias ?? i.imported_name);
    }
    return out;
}
/** `readDB` → `read`, `DB`; `user_tx` → `user`, `tx`; `DBConn` → `DB`, `Conn`. */
function identifierWords(name) {
    const words = [];
    let cur = '';
    for (let i = 0; i < name.length; i++) {
        const c = name[i];
        if (c === '_' || c === '$') {
            if (cur)
                words.push(cur);
            cur = '';
            continue;
        }
        const upper = c >= 'A' && c <= 'Z';
        const prev = name[i - 1] ?? '';
        const next = name[i + 1] ?? '';
        const prevLower = (prev >= 'a' && prev <= 'z') || (prev >= '0' && prev <= '9');
        const prevUpper = prev >= 'A' && prev <= 'Z';
        const nextLower = next >= 'a' && next <= 'z';
        if (cur && upper && (prevLower || (prevUpper && nextLower))) {
            words.push(cur);
            cur = '';
        }
        cur += c;
    }
    if (cur)
        words.push(cur);
    return words;
}
/** The innermost function or method around `line`. */
function enclosingMethod(types, line) {
    let best;
    for (const type of types) {
        for (const method of type.methods) {
            if (line < method.start_line || line > method.end_line)
                continue;
            if (!best || method.end_line - method.start_line < best.method.end_line - best.method.start_line)
                best = { type, method };
        }
    }
    return best;
}
/**
 * The declared type of the value `name` in the method around `line`: its
 * receiver, a parameter (also the type name the call extractor writes for one,
 * `DB` for `db *sqlx.DB`), a local declared with a type or from a sqlx
 * constructor, or a package-level variable. Undefined when not declared in a
 * way the file shows.
 */
function declaredType(name, line, ctx, sqlx) {
    const at = enclosingMethod(ctx.types, line);
    const lines = ctx.lines ?? [];
    const typeOf = (bindings) => {
        const texts = new Set();
        for (const b of bindings) {
            if (b.kind === 'type')
                texts.add(b.text);
            else if (b.kind === 'call') {
                const dot = b.callee.indexOf('.');
                const fn = b.callee.slice(dot + 1);
                if (dot > 0 && sqlx.has(b.callee.slice(0, dot)) && SQLX_DB_CONSTRUCTORS.has(fn) && b.index === 0)
                    texts.add('*sqlx.DB');
                else
                    return undefined;
            }
            else
                return undefined;
        }
        return texts.size === 1 ? [...texts][0] : undefined;
    };
    if (at) {
        const own = [];
        const recv = goMethodReceiver(lines[at.method.start_line - 1] ?? '');
        if (recv?.name === name)
            own.push({ kind: 'type', text: recv.type });
        for (const p of at.method.parameters)
            if (p.name === name && p.type)
                own.push({ kind: 'type', text: p.type });
        for (let l = at.method.start_line + 1; l <= Math.min(line, at.method.end_line); l++)
            own.push(...goDeclarationsOf(lines[l - 1] ?? '', name));
        if (own.length === 0) {
            for (const t of [recv?.type, ...at.method.parameters.map(p => p.type)]) {
                if (t && goNamedType(t)?.name === name)
                    own.push({ kind: 'type', text: t });
            }
        }
        if (own.length > 0)
            return typeOf(own);
    }
    const pkg = goPackageVars(lines).get(name);
    return pkg ? typeOf(pkg) : undefined;
}
/** The declared type of field `field` of the struct the value `head` holds. */
function fieldType(head, field, line, ctx, sqlx) {
    const owner = goNamedType(declaredType(head, line, ctx, sqlx));
    if (!owner || owner.qualifier)
        return undefined;
    const struct = ctx.types.find(t => t.name === owner.name && t.kind === 'class');
    return struct?.fields.find(f => f.name === field)?.type ?? undefined;
}
/**
 * Is the receiver of `call` a sqlx `DB`, `Tx` or `Conn`?
 *   - When the file declares the receiver's type (a parameter, the method's
 *     receiver, a struct field reached through one, a typed local or one from
 *     `sqlx.Connect` / `sqlx.Open`, a package-level variable), that type
 *     decides: `*sqlx.DB` is one, `*redis.Client` is not.
 *   - Otherwise its name does: the last selector holds the word `db`, `tx` or
 *     `conn` (`db`, `s.db`, `readDB`, `userTx`, `dbConn`), not a name that
 *     only contains those letters (`ctx`, `pdb`).
 */
export function isSqlxHandle(call, imports, ctx) {
    const receiver = (call.receiver ?? '').trim();
    const path = receiver.split('.').map(p => p.trim());
    if (path.some(p => !/^[A-Za-z_]\w*$/.test(p)))
        return false;
    if (ctx) {
        const sqlx = sqlxBindings(imports);
        const line = call.location.line;
        const text = path.length === 1 ? declaredType(path[0], line, ctx, sqlx)
            : path.length === 2 ? fieldType(path[0], path[1], line, ctx, sqlx)
                : undefined;
        const named = goNamedType(text);
        if (text !== undefined) {
            return !!named && !!named.qualifier && sqlx.has(named.qualifier) && RECEIVER_CLASSES.includes(named.name);
        }
    }
    const words = identifierWords(path[path.length - 1] ?? '').map(w => w.toLowerCase());
    return words.some(w => w === 'db' || w === 'tx' || w === 'conn');
}
/**
 * True when `call` is a sqlx query call (in a file that imports sqlx) and every
 * tainted argument sits after the query string, i.e. is a bound parameter.
 * Such a value is handed to the driver for binding; it has not escaped into
 * unknown code.
 */
export function isGoSqlxBoundArgsCall(call, taintedPositions, imports, ctx) {
    if (taintedPositions.length === 0)
        return false;
    const receiverPos = RECEIVER_QUERY_POSITION.get(call.method_name);
    if (receiverPos === undefined)
        return false;
    if (!imports.some(i => i.from_package === GO_SQLX_MODULE || i.from_package?.startsWith(`${GO_SQLX_MODULE}/`)))
        return false;
    const receiver = call.receiver ?? '';
    let queryPos;
    if (sqlxBindings(imports).has(receiver)) {
        if (!PACKAGE_FUNCS.has(call.method_name))
            return false;
        queryPos = receiverPos + 1;
    }
    else {
        // A DB / Tx / Conn handle: `db`, `s.db`, `tx`, `h.DB`, a parameter typed `*sqlx.DB` (`DB`).
        if (!isSqlxHandle(call, imports, ctx))
            return false;
        queryPos = receiverPos;
    }
    return taintedPositions.every(p => p > queryPos);
}
//# sourceMappingURL=go-sqlx.js.map