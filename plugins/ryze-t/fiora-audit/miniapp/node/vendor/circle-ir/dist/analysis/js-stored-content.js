/**
 * JS/TS: content that reaches a server from its own database or from a
 * remote service, rather than from the request.
 *
 * Database reads. A row a query reads back holds text that another request
 * may have written:
 *
 *   const row = await db.get('SELECT * FROM t WHERE id = ?', req.query.id);
 *   const { rows } = await pool.query('SELECT name FROM t');      // pg
 *   const [rows] = await conn.execute('SELECT name FROM t');      // mysql2
 *   const row = db.prepare('SELECT * FROM t WHERE id = ?').get(id); // better-sqlite3
 *   const row = await knex('t').where({ id }).first();
 *   db.get('SELECT …', [id], (err, row) => …);                    // sqlite3 callback
 *
 * The bound names are `db_input` sources; the bindings are read from the
 * syntax tree (declarators and assignments). A flow from one is kept only
 * into an XSS sink of an HTML response (stored XSS, CWE-79), and only when
 * the response carries text of the row: taint is followed per field through
 * the function that read the row (`fieldTaint`), and these are no text of it:
 *
 *   - `.length`, a value used only as a condition (`row ? '<p>a</p>' : …`,
 *     `if`, a comparison, `!row`, the left side of `&&`), `typeof`;
 *   - a number or date made of it: `Number(…)`, `parseInt(…)`, `Math.*`,
 *     arithmetic, `.toFixed(…)`, `new Date(…)`, a `Date` getter or formatter;
 *   - an `id` / `*_id` column the file's schema declares numeric (a `CREATE
 *     TABLE` statement, a drizzle table) and an aggregate, `CAST(… AS INT)`
 *     or `LENGTH(…)` item of the SELECT list.
 *
 * The response is HTML when the sink is a DOM HTML sink, the function sets an
 * HTML content type, the value is built into markup, or, in a file that
 * imports Express, the sink is `res.send(string)`: Express sends a string as
 * `text/html` unless a content type is set. `res.send(row)` (an object or an
 * array) is JSON. A query that selects only aggregates (`SELECT COUNT(*) AS
 * n`) reads numbers and is no source.
 *
 * Remote API responses. The text these SDK calls return is written by a
 * third party:
 *
 *   - chat-completion: `const r = await X.chat.completions.create(…)`, text at
 *     `r.choices[i].message.content`;
 *   - completion: `X.completions.create(…)`, text at `r.choices[i].text`;
 *   - responses: `X.responses.create(…)`, text at `r.output_text`;
 *   - messages: `X.messages.create(…)`, text at `r.content[i].text`.
 *
 * A read of the text counts only in the function that bound the response
 * (or a function nested in it that does not rebind the name), after the
 * binding. The name bound to that text, or the read itself when used inline,
 * is a `network_input` source, kept only into SQL, command, path and HTML
 * sinks.
 *
 * Flows from both kinds are reported with a lower confidence than request
 * input.
 */
import { maskLiterals } from './passes/prototype-pollution-pass.js';
import { functionSpans, lineStarts } from './js-source-text.js';
import { importsExpress } from './js-express-handlers.js';
/** Confidence ceiling for a flow from stored or remote content. */
const STORED_CONTENT_CONFIDENCE = 0.6;
/** Methods that run a query and return its rows when called with SQL text. */
const SQL_READ_METHODS = new Set(['get', 'all', 'each', 'query', 'execute', 'first', 'one', 'oneOrNone', 'any', 'many', 'manyOrNone']);
/** better-sqlite3 / sqlite3 statement readers after `.prepare(sql)`. */
const STATEMENT_READ_METHODS = new Set(['get', 'all', 'iterate']);
/** sqlite3 / mysql reads that hand the rows to a callback. */
const CALLBACK_READ_METHODS = new Set(['get', 'all', 'each', 'query', 'execute']);
const KNEX_READS = new Set(['first', 'select', 'where', 'pluck']);
const KNEX_WRITES = new Set(['insert', 'update', 'del', 'delete', 'count', 'sum', 'avg', 'increment', 'decrement']);
const FUNCTION_TYPES = new Set([
    'arrow_function', 'function_expression', 'function', 'function_declaration', 'method_definition',
    'generator_function', 'generator_function_declaration',
]);
/**
 * The select list of a `SELECT … FROM` statement's text (after an optional
 * `(` and `WITH …` prefix), or undefined when the text is not one.
 */
function selectList(sql) {
    let t = sql.trimStart();
    if (t.startsWith('('))
        t = t.slice(1).trimStart();
    const lower = t.toLowerCase();
    const at = lower.startsWith('with') && /\s/.test(lower[4] ?? '') ? lower.search(/\bselect\s/) : lower.startsWith('select') ? 0 : -1;
    if (at < 0 || !/\s/.test(lower[at + 6] ?? ''))
        return undefined;
    const from = lower.slice(at + 6).search(/\sfrom\s/);
    return from < 0 ? undefined : t.slice(at + 7, at + 6 + from);
}
/** A SELECT … FROM (or WITH … SELECT … FROM) statement's text. */
function isSelectText(sql) {
    return selectList(sql) !== undefined;
}
/** Aggregates of numbers only: one per select-list item. */
const AGGREGATE_ITEM = /^(?:count|sum|avg|total)\s*\([^()]*\)(?:\s+(?:as\s+)?[\w"`]+)?$/i;
/** Only aggregates in the select list: `SELECT COUNT(*) AS n, SUM(x) total FROM …`. */
function isAggregateOnly(sql) {
    let list = selectList(sql)?.trim();
    if (!list)
        return false;
    if (/^distinct\s/i.test(list))
        list = list.slice(8).trim();
    return list.split(',').every(item => AGGREGATE_ITEM.test(item.trim()));
}
/** Sink types a remote API response is followed into. */
const REMOTE_RESPONSE_SINKS = new Set(['sql_injection', 'command_injection', 'path_traversal', 'xss']);
/** `X.chat.completions.create`, `X.completions.create`, `X.responses.create`, `X.messages.create` (callee text, `?.` as `.`). */
const REMOTE_API_CALLEE = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\.(?:chat\.completions|completions|responses|messages)\.create$/;
/** A read of the response text, in normalised text: `r.choices[0].message.content`, `r.choices[0].text`, `r.output_text`, `r.content[0].text`. */
const REMOTE_TEXT_READ = /^([A-Za-z_$][\w$]*)(?:\.choices\[\d+\]\.(?:message\.content|text)|\.output_text|\.content\[\d+\]\.text)$/;
/** DOM sinks: their content is HTML whatever the response type. */
const DOM_HTML_SINKS = new Set(['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'write', 'writeln']);
const LOCATION_DB = 'database read';
const LOCATION_REMOTE = 'remote API response';
function unwrap(n) {
    let cur = n ?? null;
    while (cur && ['parenthesized_expression', 'non_null_expression', 'as_expression', 'satisfies_expression', 'type_assertion', 'await_expression'].includes(cur.type)) {
        cur = cur.namedChild(0);
    }
    return cur;
}
const norm = (t) => t.replace(/\s+/g, '').replace(/\?\./g, '.');
function enclosingFunction(n) {
    for (let p = n.parent; p; p = p.parent)
        if (FUNCTION_TYPES.has(p.type))
            return p;
    return null;
}
function isAncestor(a, b) {
    for (let n = b; n; n = n.parent)
        if (n.id === a.id)
            return true;
    return false;
}
/** Parameter names of a function node (identifiers, destructured names left out). */
function paramNames(fn) {
    const single = fn.childForFieldName('parameter');
    if (single?.type === 'identifier')
        return [single.text];
    const out = [];
    const params = fn.childForFieldName('parameters');
    for (const raw of params?.namedChildren ?? []) {
        let p = raw;
        if (p && (p.type === 'required_parameter' || p.type === 'optional_parameter'))
            p = p.childForFieldName('pattern');
        if (p?.type === 'assignment_pattern')
            p = p.childForFieldName('left');
        out.push(p?.type === 'identifier' ? p.text : '');
    }
    return out;
}
/** The text of a string or template literal node (without its quotes), with whether it has `${…}`. */
function literalText(n) {
    if (n?.type === 'string')
        return { text: n.text.slice(1, -1), fixed: true };
    if (n?.type === 'template_string') {
        return { text: n.text.slice(1, -1), fixed: !n.namedChildren.some(c => c?.type === 'template_substitution') };
    }
    return undefined;
}
const NUMERIC_SQL_TYPE = /^(?:int|integer|bigint|smallint|tinyint|mediumint|int2|int4|int8|serial|bigserial|smallserial|real|float|double|numeric|decimal)\b/i;
const DRIZZLE_NUMERIC = /^(?:integer|int|serial|bigserial|smallserial|bigint|smallint|tinyint|mediumint|real|doublePrecision|double|numeric|decimal)$/;
/** A key column by its conventional name: `id`, `author_id`, `authorId`. */
const ID_COLUMN = /^(?:id|[a-z][\w]*_id|[a-z][\w]*Id)$/;
/** Numeric `id` / `*_id` columns of the `CREATE TABLE` statements in a SQL text. */
function createTableIds(sql, out) {
    for (const m of sql.matchAll(/create\s+(?:temp(?:orary)?\s+)?table\s+(?:if\s+not\s+exists\s+)?[`"[]?([\w.]+)[`"\]]?\s*\(/gi)) {
        const open = m.index + m[0].length - 1;
        let depth = 0;
        let end = -1;
        for (let i = open; i < sql.length; i++) {
            if (sql[i] === '(')
                depth++;
            else if (sql[i] === ')' && --depth === 0) {
                end = i;
                break;
            }
        }
        if (end < 0)
            continue;
        const table = m[1].toLowerCase().split('.').pop();
        const set = out.get(table) ?? new Set();
        let d = 0;
        let start = open + 1;
        const defs = [];
        for (let i = open + 1; i < end; i++) {
            if (sql[i] === '(')
                d++;
            else if (sql[i] === ')')
                d--;
            else if (sql[i] === ',' && d === 0) {
                defs.push(sql.slice(start, i));
                start = i + 1;
            }
        }
        defs.push(sql.slice(start, end));
        for (const def of defs) {
            const col = /^\s*[`"[]?([A-Za-z_][\w]*)[`"\]]?\s+([A-Za-z]+)/.exec(def);
            if (col && ID_COLUMN.test(col[1]) && NUMERIC_SQL_TYPE.test(col[2]))
                set.add(col[1].toLowerCase());
        }
        if (set.size > 0)
            out.set(table, set);
    }
}
/** Build the index of a JS/TS file's tree (see `JsStoredContentIndex`). */
export function jsStoredContentIndex(root, code) {
    const bindings = [];
    const calls = [];
    const members = [];
    const strings = new Map();
    const numericIds = new Map();
    const mayHaveSelect = /\bselect\s/i.test(code);
    const mayHaveSchema = /create\s+(?:temp(?:orary)?\s+)?table/i.test(code) || /\b(?:pg|mysql|sqlite|singlestore)Table\s*\(/.test(code);
    let hasSelect = false;
    const tables = [];
    const stack = [root];
    while (stack.length > 0) {
        const n = stack.pop();
        switch (n.type) {
            case 'variable_declarator': {
                bindings.push(n);
                const name = n.childForFieldName('name');
                const lit = literalText(n.childForFieldName('value'));
                if (name?.type === 'identifier' && lit) {
                    const kind = n.parent?.type === 'lexical_declaration' ? n.parent.child(0)?.type : 'var';
                    const list = strings.get(name.text) ?? [];
                    list.push({ at: n.endIndex, scope: enclosingFunction(n) ?? root, text: lit.text, fixed: kind === 'const' && lit.fixed });
                    strings.set(name.text, list);
                }
                break;
            }
            case 'assignment_expression':
            case 'augmented_assignment_expression':
            case 'for_in_statement':
                bindings.push(n);
                break;
            case 'call_expression':
                calls.push(n);
                if (mayHaveSchema && /^(?:[\w$]+\.)?(?:pg|mysql|sqlite|singlestore)Table$/.test(norm(n.childForFieldName('function')?.text ?? '')))
                    tables.push(n);
                break;
            case 'member_expression':
                members.push(n);
                break;
            case 'string':
            case 'template_string':
                if (mayHaveSelect && !hasSelect && /\bselect\s/i.test(n.text))
                    hasSelect = true;
                if (mayHaveSchema && /create\s+(?:temp(?:orary)?\s+)?table/i.test(n.text))
                    createTableIds(n.text.slice(1, -1), numericIds);
                break;
        }
        for (let i = n.namedChildCount - 1; i >= 0; i--) {
            const c = n.namedChild(i);
            if (c)
                stack.push(c);
        }
    }
    // drizzle: `pgTable('posts', { id: serial('id'), authorId: integer('author_id') })`.
    for (const t of tables) {
        const args = t.childForFieldName('arguments');
        const name = literalText(args?.namedChild(0) ?? null)?.text.toLowerCase();
        const cols = args?.namedChild(1);
        if (!name || cols?.type !== 'object')
            continue;
        const set = numericIds.get(name) ?? new Set();
        for (const pair of cols.namedChildren) {
            if (pair?.type !== 'pair')
                continue;
            const key = pair.childForFieldName('key')?.text.replace(/^['"]|['"]$/g, '') ?? '';
            let v = pair.childForFieldName('value');
            while (v?.type === 'call_expression' && v.childForFieldName('function')?.type === 'member_expression')
                v = v.childForFieldName('function').childForFieldName('object');
            if (v?.type !== 'call_expression' || !DRIZZLE_NUMERIC.test(v.childForFieldName('function')?.text ?? ''))
                continue;
            const column = literalText(v.childForFieldName('arguments')?.namedChild(0) ?? null)?.text ?? key;
            for (const c of [key, column])
                if (ID_COLUMN.test(c))
                    set.add(c.toLowerCase());
        }
        if (set.size > 0)
            numericIds.set(name, set);
    }
    bindings.sort((a, b) => a.startIndex - b.startIndex);
    return {
        root, code, lines: code.split('\n'), bindings, calls, members, strings, hasSelect, numericIds,
        knex: /(?:from\s+|require\s*\(\s*)['"]knex['"]/.test(code),
    };
}
// ---------------------------------------------------------------------------
// Database reads
// ---------------------------------------------------------------------------
/**
 * The SQL text of a query argument: a literal, a `+` concatenation that
 * starts with one, or a `const` / `let` / `var` of the enclosing functions
 * bound to a literal before `at`. `fixed` when it is one literal (or a
 * `const` bound to one) with no `${…}`.
 */
function sqlTextOf(index, arg, at) {
    const a = unwrap(arg);
    if (!a)
        return undefined;
    const lit = literalText(a);
    if (lit)
        return lit;
    if (a.type === 'binary_expression' && a.child(1)?.type === '+') {
        const left = sqlTextOf(index, a.childForFieldName('left'), at);
        return left ? { text: `${left.text} ? `, fixed: false } : undefined;
    }
    if (a.type !== 'identifier')
        return undefined;
    let best;
    for (const s of index.strings.get(a.text) ?? []) {
        if (s.at <= at.startIndex && isAncestor(s.scope, at) && (!best || s.at > best.at))
            best = s;
    }
    return best ? { text: best.text, fixed: best.fixed } : undefined;
}
/** The calls of a member / call chain, innermost first, and its head: `db().prepare(sql).get(id)` → `db()`, `prepare`, `get`. */
function callChain(value) {
    const calls = [];
    let cur = unwrap(value);
    while (cur) {
        if (cur.type === 'call_expression') {
            calls.push(cur);
            cur = unwrap(cur.childForFieldName('function'));
        }
        else if (cur.type === 'member_expression')
            cur = unwrap(cur.childForFieldName('object'));
        else
            break;
    }
    calls.reverse();
    return { calls };
}
/** The method a call calls on a receiver (`db.get(…)` → `get`), or undefined for a plain function call. */
function methodOf(call) {
    const f = call.childForFieldName('function');
    return f?.type === 'member_expression' ? f.childForFieldName('property')?.text : undefined;
}
const firstArg = (call) => call.childForFieldName('arguments')?.namedChild(0) ?? null;
/** Does the value read rows from a database? A short description, the SQL and the knex table. */
function databaseRead(index, value) {
    const { calls } = callChain(value);
    if (calls.length === 0)
        return undefined;
    /** `db.prepare(…).get(…)`, `this.pool.query(…)`, `db(…).all(…)`. */
    const describe = (upTo) => {
        const first = calls[0];
        const f = first.childForFieldName('function');
        const m0 = methodOf(first);
        let out = m0 ? `${norm(f?.childForFieldName('object')?.text ?? '').slice(0, 40)}.${m0}(…)` : `${norm(f?.text ?? '').slice(0, 40)}(…)`;
        for (const c of calls.slice(1, upTo + 1))
            out += `.${methodOf(c) ?? ''}(…)`;
        return out;
    };
    const select = (c) => {
        const sql = sqlTextOf(index, firstArg(c), c);
        return sql && isSelectText(sql.text) && !isAggregateOnly(sql.text) ? sql : undefined;
    };
    for (let k = 0; k < calls.length; k++) {
        const c = calls[k];
        const m = methodOf(c);
        if (!m)
            continue;
        // `db.prepare('SELECT …').get(…)`
        if (m === 'prepare') {
            const next = calls[k + 1];
            const sql = next && STATEMENT_READ_METHODS.has(methodOf(next) ?? '') ? select(c) : undefined;
            return sql ? { detail: describe(k + 1), sql: sql.text, fixed: sql.fixed } : undefined;
        }
        // `db.get('SELECT …', …)`, `pool.query('SELECT …')`, `conn.execute(sql)`.
        if (SQL_READ_METHODS.has(m)) {
            const sql = select(c);
            if (sql)
                return { detail: describe(k), sql: sql.text, fixed: sql.fixed };
        }
    }
    // knex: `knex('t').where(…).first()` / `db('t').select('name')`.
    const first = calls[0];
    const table = !methodOf(first) ? literalText(firstArg(first)) : undefined;
    if (index.knex && table?.fixed && /^[\w.]+$/.test(table.text) && (first.childForFieldName('arguments')?.namedChildCount ?? 0) === 1) {
        const names = calls.slice(1).map(c => methodOf(c) ?? '');
        if (names.some(n => KNEX_READS.has(n)) && !names.some(n => KNEX_WRITES.has(n))) {
            return { detail: `${norm(first.childForFieldName('function')?.text ?? '')}(…)${names.includes('first') ? '.first()' : ''}`, fixed: false, table: table.text.toLowerCase() };
        }
    }
    return undefined;
}
/** The names a binding pattern binds, with how each holds a database read's rows. */
function patternNames(p, held, out, key) {
    if (!p)
        return;
    switch (p.type) {
        case 'identifier':
            out.push({ name: p.text, held, node: p, ...(key !== undefined ? { key } : {}) });
            return;
        case 'object_pattern':
            for (const c of p.namedChildren) {
                if (!c)
                    continue;
                // pg's result object: `{ rows }` holds the rows; any other key is one column.
                if (c.type === 'shorthand_property_identifier_pattern')
                    out.push({ name: c.text, held: held === 'record' && c.text === 'rows' ? 'record' : 'value', node: c, key: c.text });
                else if (c.type === 'pair_pattern') {
                    const k = c.childForFieldName('key')?.text.replace(/^['"]|['"]$/g, '') ?? '';
                    patternNames(c.childForFieldName('value'), held === 'record' && k === 'rows' ? 'record' : 'value', out, k);
                }
                else if (c.type === 'rest_pattern')
                    patternNames(c.namedChild(0), held, out);
                else if (c.type === 'object_assignment_pattern') {
                    const left = c.childForFieldName('left');
                    patternNames(left, 'value', out, left?.text);
                }
            }
            return;
        case 'array_pattern':
            for (const c of p.namedChildren)
                patternNames(c, held, out);
            return;
        case 'assignment_pattern':
            patternNames(p.childForFieldName('left'), held, out);
            return;
        case 'rest_pattern':
            patternNames(p.namedChild(0), held, out);
            return;
    }
}
/** The database reads of a file, with the names bound to their rows (memoised on the index). */
function databaseReads(index) {
    if (index.dbReads)
        return index.dbReads;
    const out = [];
    index.dbReads = out;
    if (!index.hasSelect && !index.knex)
        return out;
    // `const <target> = <read>` and `<target> = <read>`.
    for (const b of index.bindings) {
        const target = b.type === 'variable_declarator' ? b.childForFieldName('name') : b.type === 'assignment_expression' ? b.childForFieldName('left') : null;
        const value = b.type === 'variable_declarator' ? b.childForFieldName('value') : b.type === 'assignment_expression' ? b.childForFieldName('right') : null;
        if (!target || !value)
            continue;
        const read = databaseRead(index, value);
        if (!read)
            continue;
        const names = [];
        patternNames(target, 'record', names);
        if (names.length === 0)
            continue;
        out.push({ ...read, line: target.startPosition.row + 1, names, scope: enclosingFunction(b) ?? index.root });
    }
    // sqlite3 / mysql callbacks: `db.get('SELECT …', [id], (err, row) => …)`, also on `db().get(…)`.
    for (const c of index.calls) {
        if (!CALLBACK_READ_METHODS.has(methodOf(c) ?? ''))
            continue;
        const sql = sqlTextOf(index, firstArg(c), c);
        if (!sql || !isSelectText(sql.text) || isAggregateOnly(sql.text))
            continue;
        const args = c.childForFieldName('arguments')?.namedChildren ?? [];
        const cb = args[args.length - 1];
        if (!cb || !FUNCTION_TYPES.has(cb.type))
            continue;
        const params = cb.childForFieldName('parameters')?.namedChildren ?? [];
        let p = params[1] ?? null;
        if (p && (p.type === 'required_parameter' || p.type === 'optional_parameter'))
            p = p.childForFieldName('pattern');
        if (p?.type !== 'identifier')
            continue;
        out.push({ line: cb.startPosition.row + 1, names: [{ name: p.text, held: 'record', node: p }], detail: `${methodOf(c)}(…) callback`, sql: sql.text, fixed: false, scope: cb });
    }
    return out;
}
/**
 * Names bound to rows a database query reads back, with their lines. See the
 * module comment for the shapes.
 */
export function findJsDatabaseReadSources(index, language, types) {
    if (!index || (language !== 'javascript' && language !== 'typescript'))
        return [];
    const found = [];
    for (const r of databaseReads(index))
        for (const n of r.names)
            found.push({ name: n.name, line: r.line, detail: r.detail });
    return toSources(found, types, 'db_input', LOCATION_DB);
}
/**
 * DFG def ids of locals bound to the rows of a parameterised SELECT:
 *
 *   const row = await conn().get(`SELECT * FROM t WHERE id = ?`, req.query.id);
 *   const n = db.prepare('SELECT COUNT(*) AS n FROM t WHERE o = ?').get(owner);
 *
 * The SQL text is one literal (or a `const` bound to one) with no `${…}`, so
 * a request value reaches the query only as a bound parameter: the rows are
 * stored data, not that value, and request taint does not flow into them. A
 * row read is still a `db_input` source of its own (`findJsDatabaseReadSources`).
 */
export function jsParameterisedReadDefIds(defs, index, language) {
    const out = new Set();
    if (!index || (language !== 'javascript' && language !== 'typescript') || !index.hasSelect)
        return out;
    const bound = new Set();
    for (const b of index.bindings) {
        const target = b.type === 'variable_declarator' ? b.childForFieldName('name') : b.type === 'assignment_expression' ? b.childForFieldName('left') : null;
        const value = b.type === 'variable_declarator' ? b.childForFieldName('value') : b.type === 'assignment_expression' ? b.childForFieldName('right') : null;
        if (!target || !value)
            continue;
        const { calls } = callChain(value);
        const fixedSelect = (c) => {
            const sql = sqlTextOf(index, firstArg(c), c);
            return !!sql?.fixed && isSelectText(sql.text);
        };
        let read = false;
        for (let k = 0; k < calls.length && !read; k++) {
            const c = calls[k];
            const m = methodOf(c);
            if (!m)
                continue;
            if (m === 'prepare') {
                const next = calls[k + 1];
                read = !!next && STATEMENT_READ_METHODS.has(methodOf(next) ?? '') && fixedSelect(c);
                break;
            }
            read = SQL_READ_METHODS.has(m) && fixedSelect(c);
        }
        if (!read)
            continue;
        const names = [];
        patternNames(target, 'record', names);
        const line = target.startPosition.row + 1;
        for (const n of names)
            bound.add(`${line}:${n.name}`);
    }
    if (bound.size === 0)
        return out;
    for (const def of defs) {
        if (def.kind === 'local' && bound.has(`${def.line}:${def.variable}`))
            out.add(def.id);
    }
    return out;
}
// ---------------------------------------------------------------------------
// Remote API responses
// ---------------------------------------------------------------------------
/** The reads of remote response text in a file, each in the scope of the binding of its response (memoised). */
function remoteResponseReads(index) {
    if (index.remoteReads)
        return index.remoteReads;
    const out = [];
    index.remoteReads = out;
    if (!/\.\s*create\s*\(/.test(index.code) || !/(?:completions|responses|messages)/.test(index.code))
        return out;
    // `const r = await client.chat.completions.create(…)`, `r = await …`.
    const responses = [];
    for (const b of index.bindings) {
        const target = b.type === 'variable_declarator' ? b.childForFieldName('name') : b.type === 'assignment_expression' ? b.childForFieldName('left') : null;
        const value = unwrap(b.type === 'variable_declarator' ? b.childForFieldName('value') : b.type === 'assignment_expression' ? b.childForFieldName('right') : null);
        if (target?.type !== 'identifier' || value?.type !== 'call_expression')
            continue;
        if (!REMOTE_API_CALLEE.test(norm(value.childForFieldName('function')?.text ?? '')))
            continue;
        responses.push({ name: target.text, at: b.endIndex, line: target.startPosition.row + 1, scope: enclosingFunction(b) ?? index.root });
    }
    if (responses.length === 0)
        return out;
    const names = new Set(responses.map(r => r.name));
    /** The binding of `name` a read at `node` sees: in an enclosing scope, before it, not shadowed by a parameter between. */
    const bindingFor = (name, node) => {
        let best;
        for (const r of responses) {
            if (r.name !== name || r.at > node.startIndex || !isAncestor(r.scope, node))
                continue;
            if (!best || r.at > best.at)
                best = r;
        }
        if (!best)
            return undefined;
        for (let f = enclosingFunction(node); f && f.id !== best.scope.id && isAncestor(best.scope, f); f = enclosingFunction(f)) {
            if (paramNames(f).includes(name))
                return undefined;
        }
        return best;
    };
    for (const m of index.members) {
        const prop = m.childForFieldName('property')?.text;
        if (prop !== 'content' && prop !== 'text' && prop !== 'output_text')
            continue;
        // The outermost member of a read (`r.choices[0].message.content`, not `….message`).
        const t = norm(m.text).replace(/\.\[/g, '[');
        const read = REMOTE_TEXT_READ.exec(t);
        if (!read || !names.has(read[1]))
            continue;
        const binding = bindingFor(read[1], m);
        if (!binding)
            continue;
        // Bound to a name (`const text = r.choices[0].message.content ?? ''`), or used inline.
        let target = null;
        for (let p = m.parent, c = m; p && !FUNCTION_TYPES.has(p.type); c = p, p = p.parent) {
            if (p.type === 'variable_declarator' && p.childForFieldName('value')?.id === c.id) {
                target = p.childForFieldName('name');
                break;
            }
            if (p.type === 'assignment_expression' && p.childForFieldName('right')?.id === c.id) {
                target = p.childForFieldName('left');
                break;
            }
            if (/statement$|^statement_block$/.test(p.type))
                break;
        }
        const scope = enclosingFunction(m) ?? index.root;
        if (target?.type === 'identifier') {
            const line = target.startPosition.row + 1;
            const detail = (index.lines[line - 1] ?? '').slice(target.startPosition.column).replace(/^[\w$]+\s*(?::[^=]+)?=\s*/, '').trim().slice(0, 60);
            out.push({ name: target.text, line, detail, response: read[1], callLine: binding.line, scope });
        }
        else {
            const line = m.startPosition.row + 1;
            out.push({ name: '', line, detail: (index.lines[line - 1] ?? '').trim().slice(0, 60), response: read[1], callLine: binding.line, scope });
        }
    }
    // An inline read on a line that also binds one is that binding.
    const named = new Set(out.filter(r => r.name).map(r => r.line));
    index.remoteReads = out.filter(r => r.name || !named.has(r.line)).sort((a, b) => a.line - b.line);
    return index.remoteReads;
}
/**
 * Names bound to the text a remote API call returns (the shapes in the
 * module comment), with their lines.
 */
export function findJsRemoteResponseSources(index, language, types) {
    if (!index || (language !== 'javascript' && language !== 'typescript'))
        return [];
    return toSources(remoteResponseReads(index), types, 'network_input', LOCATION_REMOTE);
}
/**
 * For each line that reads a remote API response's text below the call that
 * returned the response: that call's line, and the name the read binds
 * ('' inline). A finding from the read names the call as its source and the
 * read as a step.
 */
export function remoteResponseCallLines(index) {
    const out = new Map();
    for (const r of remoteResponseReads(index)) {
        if (r.callLine < r.line && !out.has(r.line))
            out.set(r.line, { callLine: r.callLine, name: r.name });
    }
    return out;
}
/** The step a finding from a remote API response lists for the read of its text. */
function responseReadNote(name) {
    return name ? `\`${name}\` holds the response text` : 'The response text is read';
}
/** Is `s` a database-read or remote-response source found here? */
export function isJsStoredContentSource(s) {
    return (s.type === 'db_input' && s.location.startsWith(`${LOCATION_DB}: `))
        || (s.type === 'network_input' && s.location.startsWith(`${LOCATION_REMOTE}: `));
}
function enclosing(methods, line) {
    let best;
    for (const m of methods) {
        if (m.start_line <= line && line <= m.end_line && (!best || m.end_line - m.start_line < best.end_line - best.start_line))
            best = m;
    }
    return best;
}
function toSources(found, types, type, what) {
    const methods = types.flatMap(t => t.methods);
    const out = [];
    for (const f of found) {
        if (out.some(s => s.line === f.line && (s.variable ?? '') === f.name))
            continue;
        const owner = enclosing(methods, f.line);
        out.push({
            type,
            location: f.name ? `${what}: ${f.name} = ${f.detail}` : `${what}: ${f.detail}`,
            severity: 'medium',
            line: f.line,
            confidence: STORED_CONTENT_CONFIDENCE,
            ...(f.name ? { variable: f.name } : {}),
            ...(owner ? { in_method: owner.name } : {}),
        });
    }
    return out;
}
// ---------------------------------------------------------------------------
// Per-field taint in the function that read the rows
// ---------------------------------------------------------------------------
/** Methods whose result is a number, a boolean, a date string or nothing: no text of the receiver. */
const CLEAN_RESULT_METHODS = new Set([
    'some', 'every', 'includes', 'indexOf', 'lastIndexOf', 'findIndex', 'findLastIndex', 'forEach', 'has',
    'toFixed', 'toPrecision', 'toExponential', 'localeCompare', 'startsWith', 'endsWith', 'test', 'hasOwnProperty',
    'getTime', 'getDate', 'getDay', 'getFullYear', 'getMonth', 'getHours', 'getMinutes', 'getSeconds', 'getMilliseconds',
    'getUTCDate', 'getUTCDay', 'getUTCFullYear', 'getUTCMonth', 'getUTCHours', 'getUTCMinutes', 'getUTCSeconds',
    'getTimezoneOffset', 'toISOString', 'toUTCString', 'toDateString', 'toTimeString', 'toLocaleDateString', 'toLocaleTimeString',
]);
/** Array methods whose result is (part of) the receiver. */
const SAME_AS_RECEIVER = new Set(['filter', 'find', 'findLast', 'slice', 'sort', 'reverse', 'at', 'flat', 'toSorted', 'toReversed', 'splice', 'values']);
/** Methods whose callback receives the receiver's elements. */
const ITERATION_METHODS = new Set(['map', 'flatMap', 'forEach', 'filter', 'find', 'findLast', 'findIndex', 'some', 'every', 'reduce', 'reduceRight', 'sort', 'then']);
/** Functions whose result is a number or a boolean. */
const NUMERIC_FUNCTIONS = new Set(['Number', 'parseInt', 'parseFloat', 'Boolean', 'isNaN', 'isFinite', 'BigInt']);
/** Objects whose methods return numbers (`Math.round`, `Number.parseInt`, `Date.parse`). */
const NUMERIC_NAMESPACES = new Set(['Math', 'Number', 'Date']);
const CLEAN_OPERATORS = new Set(['==', '===', '!=', '!==', '<', '>', '<=', '>=', '-', '*', '/', '%', '**', '&', '|', '^', '<<', '>>', '>>>', 'in', 'instanceof']);
function siteValue(site) {
    if (site.type === 'variable_declarator')
        return site.childForFieldName('value');
    if (site.type === 'call_expression')
        return site.childForFieldName('function');
    return site.childForFieldName('right');
}
/** The nodes of `sorted` (ascending `startIndex`) that lie inside `scope`. */
function within(sorted, scope) {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sorted[mid].startIndex < scope.startIndex)
            lo = mid + 1;
        else
            hi = mid;
    }
    const out = [];
    for (let i = lo; i < sorted.length && sorted[i].startIndex < scope.endIndex; i++) {
        if (sorted[i].endIndex <= scope.endIndex)
            out.push(sorted[i]);
    }
    return out;
}
function scopeSites(index, scope) {
    const cache = index.scopeSites ??= new Map();
    const hit = cache.get(scope.id);
    if (hit)
        return hit;
    const all = within(index.bindings, scope);
    for (const c of within(index.calls, scope))
        if (ITERATION_METHODS.has(methodOf(c) ?? ''))
            all.push(c);
    const reads = new Map();
    all.forEach((site, i) => {
        for (const id of identifiersIn(siteValue(site))) {
            const list = reads.get(id) ?? [];
            list.push(i);
            reads.set(id, list);
        }
    });
    const out = { all, reads };
    cache.set(scope.id, out);
    return out;
}
class FieldTaint {
    numeric;
    held = new Map();
    constructor(sites, seeds, 
    /** Numeric columns of the read, lower-case. */
    numeric) {
        this.numeric = numeric;
        const { all, reads } = sites;
        const work = [];
        const mark = (name, held) => {
            const had = this.held.get(name);
            if (had === 'value' || had === held)
                return;
            this.held.set(name, held);
            work.push(name);
        };
        for (const s of seeds)
            mark(s.name, s.held);
        while (work.length > 0) {
            const name = work.pop();
            for (const i of reads.get(name) ?? []) {
                const site = all[i];
                if (site.type === 'call_expression') {
                    const recv = this.kind(site.childForFieldName('function')?.childForFieldName('object') ?? null);
                    if (!recv)
                        continue;
                    const cb = (site.childForFieldName('arguments')?.namedChildren ?? []).find(a => a && FUNCTION_TYPES.has(a.type));
                    if (!cb)
                        continue;
                    const params = paramNames(cb);
                    const m = methodOf(site);
                    if (m === 'reduce' || m === 'reduceRight') {
                        // The accumulator holds what the callback returns, or the initial value.
                        if (params[1])
                            mark(params[1], recv);
                        const init = site.childForFieldName('arguments')?.namedChild(1) ?? null;
                        if (params[0] && (this.kind(init) || this.returns(cb).some(r => this.kind(r) !== undefined)))
                            mark(params[0], 'value');
                    }
                    else if (params[0])
                        mark(params[0], recv);
                    continue;
                }
                const k = this.kind(siteValue(site));
                if (!k)
                    continue;
                if (site.type === 'for_in_statement') {
                    if (site.childForFieldName('operator')?.text !== 'of' && !/^\s*for\s*(?:await\s*)?\([^)]*\bof\b/.test(site.text))
                        continue;
                    const names = [];
                    patternNames(site.childForFieldName('left'), k, names);
                    for (const n of names)
                        mark(n.name, n.held);
                    continue;
                }
                const target = site.type === 'variable_declarator' ? site.childForFieldName('name') : site.childForFieldName('left');
                const names = [];
                if (target?.type === 'object_pattern' && k === 'record') {
                    // Destructured columns: a numeric one is no text.
                    for (const c of target.namedChildren) {
                        const key = c?.type === 'shorthand_property_identifier_pattern' ? c.text : c?.type === 'pair_pattern' ? c.childForFieldName('key')?.text : undefined;
                        if (key && (key === 'length' || this.numeric.has(key.toLowerCase())))
                            continue;
                        const one = [];
                        patternNames(c?.type === 'pair_pattern' ? c.childForFieldName('value') : c, 'value', one);
                        names.push(...one.map(n => ({ ...n, held: key === 'rows' ? 'record' : n.held })));
                    }
                }
                else {
                    patternNames(target, k, names);
                }
                for (const n of names)
                    mark(n.name, n.held);
            }
        }
    }
    /** Function return expressions: an arrow's body expression, or the `return` arguments of its body. */
    returns(fn) {
        const body = fn.childForFieldName('body');
        if (!body)
            return [];
        if (body.type !== 'statement_block')
            return [body];
        const out = [];
        const stack = [body];
        while (stack.length > 0) {
            const n = stack.pop();
            if (n.type === 'return_statement' && n.namedChild(0))
                out.push(n.namedChild(0));
            for (const c of n.namedChildren)
                if (c && !FUNCTION_TYPES.has(c.type))
                    stack.push(c);
        }
        return out;
    }
    /** What the expression holds of the read: a row or rows, text of it, or nothing (undefined). */
    kind(node) {
        const n = node;
        if (!n)
            return undefined;
        switch (n.type) {
            case 'identifier':
            case 'shorthand_property_identifier':
                return this.held.get(n.text);
            case 'parenthesized_expression':
            case 'await_expression':
            case 'as_expression':
            case 'non_null_expression':
            case 'satisfies_expression':
            case 'type_assertion':
            case 'spread_element':
                return this.kind(n.namedChild(0));
            case 'member_expression': {
                const prop = n.childForFieldName('property')?.text ?? '';
                if (prop === 'length')
                    return undefined;
                const k = this.kind(n.childForFieldName('object'));
                if (!k)
                    return undefined;
                if (k === 'record' && this.numeric.has(prop.toLowerCase()))
                    return undefined;
                // pg's `result.rows`.
                return k === 'record' && prop === 'rows' ? 'record' : 'value';
            }
            case 'subscript_expression':
                return this.kind(n.childForFieldName('object'));
            case 'call_expression':
                return this.callKind(n);
            case 'new_expression': {
                const ctor = n.childForFieldName('constructor')?.text;
                if (ctor === 'Date' || ctor === 'Number' || ctor === 'Boolean')
                    return undefined;
                return this.anyArgument(n) ? 'record' : undefined;
            }
            case 'template_string':
                return n.namedChildren.some(c => c?.type === 'template_substitution' && this.kind(c.namedChild(0)) !== undefined) ? 'value' : undefined;
            case 'binary_expression': {
                const op = n.childForFieldName('operator')?.text ?? n.child(1)?.text ?? '';
                const left = () => this.kind(n.childForFieldName('left'));
                const right = () => this.kind(n.childForFieldName('right'));
                if (op === '+')
                    return left() || right() ? 'value' : undefined;
                // A falsy left side (`''`, `0`, `null`) carries no markup: the result is the right side.
                if (op === '&&')
                    return right();
                if (op === '||' || op === '??')
                    return strongest(left(), right());
                if (CLEAN_OPERATORS.has(op))
                    return undefined;
                return left() || right() ? 'value' : undefined;
            }
            case 'ternary_expression':
                return strongest(this.kind(n.childForFieldName('consequence')), this.kind(n.childForFieldName('alternative')));
            case 'unary_expression':
            case 'update_expression':
                return undefined;
            case 'assignment_expression':
            case 'augmented_assignment_expression':
                return this.kind(n.childForFieldName('right'));
            case 'sequence_expression':
                return this.kind(n.namedChild(n.namedChildCount - 1));
            case 'array':
            case 'object':
                return n.namedChildren.some(c => c && this.kind(c.type === 'pair' ? c.childForFieldName('value') : c) !== undefined) ? 'record' : undefined;
            case 'pair':
                return this.kind(n.childForFieldName('value'));
            case 'string':
            case 'number':
            case 'true':
            case 'false':
            case 'null':
            case 'undefined':
            case 'regex':
            case 'this':
            case 'super':
            case 'arrow_function':
            case 'function_expression':
            case 'function':
                return undefined;
            default:
                return n.namedChildren.some(c => c && this.kind(c) !== undefined) ? 'value' : undefined;
        }
    }
    anyArgument(call) {
        for (const a of call.childForFieldName('arguments')?.namedChildren ?? []) {
            if (!a)
                continue;
            if (FUNCTION_TYPES.has(a.type) ? this.returns(a).some(r => this.kind(r) !== undefined) : this.kind(a) !== undefined)
                return true;
        }
        return false;
    }
    callKind(call) {
        const f = call.childForFieldName('function');
        if (f?.type === 'identifier') {
            if (NUMERIC_FUNCTIONS.has(f.text))
                return undefined;
            return this.anyArgument(call) ? 'value' : undefined;
        }
        if (f?.type !== 'member_expression')
            return this.anyArgument(call) || this.kind(f) ? 'value' : undefined;
        const method = f.childForFieldName('property')?.text ?? '';
        const recvNode = f.childForFieldName('object');
        if (recvNode?.type === 'identifier' && NUMERIC_NAMESPACES.has(recvNode.text))
            return undefined;
        if (CLEAN_RESULT_METHODS.has(method))
            return undefined;
        const recv = this.kind(recvNode);
        if (method === 'map' || method === 'flatMap' || method === 'then') {
            const cb = (call.childForFieldName('arguments')?.namedChildren ?? []).find(a => a && FUNCTION_TYPES.has(a.type));
            if (!cb)
                return recv;
            // The callback's parameter holds the elements: bound by the worklist (`ITERATION_METHODS`).
            const returned = this.returns(cb).map(r => this.kind(r)).reduce((a, b) => strongest(a, b), undefined);
            return method === 'then' ? returned : returned ? 'record' : undefined;
        }
        if (method === 'reduce' || method === 'reduceRight') {
            const cb = (call.childForFieldName('arguments')?.namedChildren ?? []).find(a => a && FUNCTION_TYPES.has(a.type));
            const init = call.childForFieldName('arguments')?.namedChild(1) ?? null;
            const returned = cb ? this.returns(cb).some(r => this.kind(r) !== undefined) : !!recv;
            return returned || this.kind(init) ? 'value' : undefined;
        }
        if (SAME_AS_RECEIVER.has(method))
            return recv;
        return recv || this.anyArgument(call) ? 'value' : undefined;
    }
}
function strongest(a, b) {
    if (a === 'value' || b === 'value')
        return 'value';
    return a ?? b;
}
/** The identifier names an expression mentions (shorthand properties included). */
function identifiersIn(n) {
    const out = new Set();
    if (!n)
        return out;
    const stack = [n];
    while (stack.length > 0) {
        const c = stack.pop();
        if (c.type === 'identifier' || c.type === 'shorthand_property_identifier')
            out.add(c.text);
        for (let i = c.namedChildCount - 1; i >= 0; i--) {
            const x = c.namedChild(i);
            if (x)
                stack.push(x);
        }
    }
    return out;
}
/** Numeric columns of a read: computed numeric items of its SELECT list, and `id` / `*_id` columns its tables declare numeric. */
function numericColumns(index, read) {
    const out = new Set();
    const tables = read.table ? [read.table] : [];
    if (read.sql) {
        for (const m of read.sql.matchAll(/\b(?:from|join)\s+[`"[]?([\w.]+)/gi))
            tables.push(m[1].toLowerCase().split('.').pop());
    }
    const ids = new Set();
    for (const t of tables)
        for (const c of index.numericIds.get(t) ?? [])
            ids.add(c);
    const list = read.sql ? selectList(read.sql) : undefined;
    if (list === undefined || /(?:^|,|\s|\.)\*\s*(?:,|$)/.test(list)) {
        for (const c of ids)
            out.add(c);
    }
    if (list === undefined)
        return out;
    let depth = 0;
    let start = 0;
    const items = [];
    for (let i = 0; i < list.length; i++) {
        if (list[i] === '(')
            depth++;
        else if (list[i] === ')')
            depth--;
        else if (list[i] === ',' && depth === 0) {
            items.push(list.slice(start, i));
            start = i + 1;
        }
    }
    items.push(list.slice(start));
    for (const raw of items) {
        const item = raw.trim().replace(/^distinct\s+/i, '');
        // `expr AS alias`, `expr alias`, or a bare column.
        const words = item.split(/\s+/);
        const last = (words[words.length - 1] ?? '').replace(/^[`"[]|[`"\]]$/g, '');
        let expr = item;
        let name = '';
        if (words.length >= 2 && /^[A-Za-z_]\w*$/.test(last)) {
            const head = words.slice(0, words[words.length - 2].toLowerCase() === 'as' ? -2 : -1).join(' ');
            if ((head.match(/\(/g) ?? []).length === (head.match(/\)/g) ?? []).length) {
                expr = head;
                name = last.toLowerCase();
            }
        }
        if (!name)
            name = expr.split('.').pop().replace(/[`"[\]]/g, '').toLowerCase();
        const computed = /^(?:count|sum|avg|total|length|char_length|octet_length|abs|round|floor|ceil|ceiling)\s*\(/i.test(expr)
            || /^cast\s*\([\s\S]*\bas\s+(?:int|integer|bigint|smallint|real|float|double|numeric|decimal)\b/i.test(expr)
            || /::\s*(?:int|integer|bigint|smallint|numeric|float|real)\b/i.test(expr)
            || /^\d+(?:\.\d+)?$/.test(expr);
        if (computed)
            out.add(name);
        else if (ids.has(expr.split('.').pop().replace(/[`"[\]]/g, '').toLowerCase()))
            out.add(name);
    }
    return out;
}
/** The field taint of the source on `line` (a database read or a remote response read), memoised. */
function fieldTaintAt(index, line, kind) {
    const cache = index.fieldTaint ??= new Map();
    const key = kind === 'db' ? line : -line;
    if (cache.has(key))
        return cache.get(key);
    let ft;
    if (kind === 'db') {
        const reads = databaseReads(index).filter(r => r.line === line);
        if (reads.length > 0) {
            const numeric = new Set();
            for (const r of reads)
                for (const c of numericColumns(index, r))
                    numeric.add(c);
            // A destructured numeric column (`const { id } = …`) is no text.
            const seeds = reads.flatMap(r => r.names).filter(n => n.key === undefined || (n.key !== 'length' && !numeric.has(n.key.toLowerCase())));
            ft = new FieldTaint(scopeSites(index, reads[0].scope), seeds, numeric);
        }
    }
    else {
        const reads = remoteResponseReads(index).filter(r => r.line === line && r.name);
        if (reads.length > 0)
            ft = new FieldTaint(scopeSites(index, reads[0].scope), reads.map(r => ({ name: r.name, held: 'value' })), new Set());
    }
    cache.set(key, ft);
    return ft;
}
/**
 * What the sink on `line` writes of the source: the innermost call of the
 * sink's method spanning the line (its arguments), or an assignment to the
 * DOM sink property there. Undefined when no such node is found.
 */
function sinkArguments(index, line, method) {
    const row = line - 1;
    let best;
    for (const c of callsOnRow(index, row)) {
        if (method && methodOf(c) !== method && c.childForFieldName('function')?.text !== method)
            continue;
        if (!best || c.endIndex - c.startIndex < best.endIndex - best.startIndex)
            best = c;
    }
    if (best)
        return (best.childForFieldName('arguments')?.namedChildren ?? []).filter((a) => !!a);
    if (method) {
        for (const b of index.bindings) {
            if (b.startPosition.row > row)
                break;
            if (b.type !== 'assignment_expression' && b.type !== 'augmented_assignment_expression')
                continue;
            if (b.endPosition.row < row)
                continue;
            const left = b.childForFieldName('left');
            if (left?.type === 'member_expression' && left.childForFieldName('property')?.text === method) {
                const right = b.childForFieldName('right');
                return right ? [right] : [];
            }
        }
    }
    return undefined;
}
/** The calls whose span includes `row` (0-based), from an index of the file's calls by row built once. */
function callsOnRow(index, row) {
    if (!index.callsByRow) {
        const byRow = new Map();
        for (const c of index.calls) {
            for (let r = c.startPosition.row; r <= c.endPosition.row; r++) {
                const list = byRow.get(r);
                if (list)
                    list.push(c);
                else
                    byRow.set(r, [c]);
            }
        }
        index.callsByRow = byRow;
    }
    return index.callsByRow.get(row) ?? [];
}
/** A content type set in a function body: `'html'`, another type, or undefined. */
function contentTypeIn(body) {
    const set = /\.\s*(?:type|contentType)\s*\(\s*['"`]([^'"`]+)['"`]|['"`]content-type['"`]\s*[,:]\s*['"`]([^'"`]+)['"`]/gi;
    let found;
    for (const m of body.matchAll(set)) {
        const t = (m[1] ?? m[2]).toLowerCase();
        if (/^(?:text\/)?html\b|^\.?html?$/.test(t))
            return 'html';
        found = 'other';
    }
    return found;
}
// ---------------------------------------------------------------------------
// Gates
// ---------------------------------------------------------------------------
/** A string or template literal holding a markup tag (`<h1>`, `</p>`, `<a href=…`). */
const MARKUP_LITERAL = /(['"`])(?:(?!\1)[^\\]|\\.)*<\/?[A-Za-z][\w-]*(?:\s[^<>]*)?\/?>(?:(?!\1)[^\\]|\\.)*\1|`[^`]*<\/?[A-Za-z][\w-]*[\s>/]/;
/** The function sets an HTML content type on the response. */
const HTML_CONTENT_TYPE = /\.\s*(?:type|contentType)\s*\(\s*['"`](?:text\/)?html\b|['"`]content-type['"`]\s*[,:]\s*['"`]text\/html\b/i;
/**
 * Is the XSS sink at `sinkLine` an HTML response: a DOM HTML sink, a function
 * that sets an HTML content type, markup in a string between `fromLine` and
 * the sink, or (with `expressSend`) an Express `res.send` of a string with no
 * other content type set?
 */
function isHtmlResponse(sinks, lines, methods, scopeOf, sinkLine, fromLine, expressSend = false) {
    const sink = sinks.find(s => s.line === sinkLine && s.type === 'xss');
    if (sink && DOM_HTML_SINKS.has(sink.method ?? ''))
        return true;
    const scope = scopeOf(sinkLine);
    const m = scope ? undefined : enclosing(methods, sinkLine);
    const body = scope
        ? lines.slice(scope[0] - 1, scope[1]).join('\n')
        : m ? lines.slice(m.start_line - 1, m.end_line).join('\n') : lines[sinkLine - 1] ?? '';
    if (HTML_CONTENT_TYPE.test(body))
        return true;
    const type = contentTypeIn(body);
    // `res.type('text/plain')`, `res.set('Content-Type', 'application/json')`: not HTML, markup or not.
    if (type === 'other')
        return false;
    if (expressSend && sink?.method === 'send')
        return true;
    return MARKUP_LITERAL.test(lines.slice(fromLine - 1, sinkLine).join('\n'));
}
/** `scopeOf` for a file: the innermost multi-line function body around a line. */
function scopeFinder(code) {
    const spans = functionSpans(maskLiterals(code), lineStarts(code));
    return (line) => {
        let best;
        for (const sp of spans) {
            if (sp[0] === sp[1])
                continue;
            if (sp[0] <= line && line <= sp[1] && (!best || sp[1] - sp[0] < best[1] - best[0]))
                best = sp;
        }
        return best;
    };
}
/**
 * `analyzeProject`: the same rule for a cross-file path whose source is a
 * database read or a remote API response. An XSS sink in the other file
 * counts when that file's function around it builds an HTML response. A
 * path from a remote response's text starts at the call that returned the
 * response, from `callLines` (by file, `remoteResponseCallLines`).
 */
export function gateJsStoredContentPaths(paths, files, sourceLines, callLines = new Map()) {
    const irOf = new Map(files.map(f => [f.file, f.analysis]));
    const scopes = new Map();
    return paths.filter(p => {
        const src = irOf.get(p.source.file);
        const read = src?.taint.sources.find(s => s.line === p.source.line && s.type === p.source.type && isJsStoredContentSource(s));
        if (!read)
            return true;
        const kind = read.type === 'db_input' ? 'db' : 'remote';
        if (kind === 'db' && p.sink.type !== 'xss')
            return false;
        if (kind === 'remote' && !REMOTE_RESPONSE_SINKS.has(p.sink.type))
            return false;
        if (p.sink.type === 'xss') {
            const sinkIR = irOf.get(p.sink.file);
            const lines = sourceLines.get(p.sink.file) ?? [];
            if (!sinkIR)
                return false;
            let scopeOf = scopes.get(p.sink.file);
            if (!scopeOf)
                scopes.set(p.sink.file, scopeOf = scopeFinder(lines.join('\n')));
            const from = p.sink.file === p.source.file ? Math.min(p.source.line, p.sink.line) : (scopeOf(p.sink.line)?.[0] ?? p.sink.line);
            if (!isHtmlResponse(sinkIR.taint.sinks, lines, sinkIR.types.flatMap(t => t.methods), scopeOf, p.sink.line, from))
                return false;
        }
        p.confidence = Math.min(p.confidence, STORED_CONTENT_CONFIDENCE);
        const calls = kind === 'remote' ? callLines.get(p.source.file) : undefined;
        if (calls)
            anchorPathAtResponseCall(p, calls, sourceLines.get(p.source.file) ?? []);
        return true;
    });
}
/**
 * A path from a remote API response's text starts at the call that returned
 * the response; the read of its text becomes the hop after the source.
 */
function anchorPathAtResponseCall(p, calls, lines) {
    const read = p.source.line;
    const call = calls.get(read);
    if (!call)
        return;
    const callCode = lines[call.callLine - 1] ?? '';
    p.source = { ...p.source, line: call.callLine, code: callCode };
    const first = p.hops[0];
    if (first && first.file === p.source.file && first.line === read) {
        const readHop = { ...first, variable: call.name, note: responseReadNote(call.name) };
        p.hops[0] = { ...first, line: call.callLine, code: callCode, variable: '' };
        // A read on the line of the next hop or of the sink is that hop.
        const next = p.hops[1];
        const atNext = next ? next.file === p.source.file && next.line === read : p.sink.file === p.source.file && p.sink.line === read;
        if (!atNext)
            p.hops.splice(1, 0, readHop);
    }
}
/**
 * Keep a flow from a database read or a remote API response only where the
 * module comment says, at the lower confidence. Other flows are untouched.
 * `index` (the file's `jsStoredContentIndex`) gives the per-field check. A
 * kept flow from a remote API response's text names the call that returned
 * the response as its source and the read of the text as a step (in `file`).
 */
export function gateJsStoredContentFlows(taint, types, code, file = '', index) {
    if (!taint.flows || taint.flows.length === 0)
        return;
    const kindAt = new Map();
    const varsAt = new Map();
    for (const s of taint.sources) {
        if (!isJsStoredContentSource(s))
            continue;
        kindAt.set(s.line, s.type === 'db_input' ? 'db' : 'remote');
        if (s.variable)
            (varsAt.get(s.line) ?? varsAt.set(s.line, new Set()).get(s.line)).add(s.variable);
    }
    if (kindAt.size === 0)
        return;
    const lines = index?.lines ?? code.split('\n');
    const methods = types.flatMap(t => t.methods);
    const express = importsExpress(code);
    /** The innermost multi-line function body around a line (a one-line `r => r.id` is not a scope). */
    const scopeOf = scopeFinder(code);
    /** The sink is in the innermost function body around the source (or both are at module level). */
    const sameFunction = (sourceLine, sinkLine) => {
        const best = scopeOf(sourceLine);
        return !best || (best[0] <= sinkLine && sinkLine <= best[1]);
    };
    /**
     * A flow whose source is a same-named read in another function (sibling
     * anonymous handlers share one method name): the read of that name in the
     * sink's own function, before the sink, of the same kind; else undefined.
     */
    const reanchor = (f, kind) => {
        const names = varsAt.get(f.source_line);
        const scope = scopeOf(f.sink_line);
        if (!names || !scope)
            return undefined;
        let best;
        for (const [line, vars] of varsAt) {
            if (kindAt.get(line) !== kind || line > f.sink_line || line < scope[0] || line > scope[1])
                continue;
            if (![...vars].some(v => names.has(v)) || !sameFunction(line, f.sink_line))
                continue;
            if (best === undefined || line > best)
                best = line;
        }
        return best;
    };
    /**
     * What the sink writes of the source, by field: `'none'` (no text of it:
     * a count, a condition, a number, a numeric id), `'record'` (a row or rows,
     * not a string), `'text'`, or `'unknown'` when the sink was not found.
     */
    const written = (f, kind) => {
        if (!index)
            return 'unknown';
        const ft = fieldTaintAt(index, f.source_line, kind);
        if (!ft)
            return 'unknown';
        const sink = taint.sinks.find(s => s.line === f.sink_line && s.type === f.sink_type);
        const args = sinkArguments(index, f.sink_line, sink?.method);
        if (!args || args.length === 0)
            return 'unknown';
        const held = args.map(a => ft.kind(a)).reduce((a, b) => strongest(a, b), undefined);
        return held === undefined ? 'none' : held === 'record' ? 'record' : 'text';
    };
    const kept = new Set();
    const responseCalls = index && [...kindAt.values()].includes('remote') ? remoteResponseCallLines(index) : new Map();
    taint.flows = taint.flows.filter(f => {
        const kind = kindAt.get(f.source_line);
        if (!kind)
            return true;
        if (kind === 'db' && f.source_type !== 'db_input')
            return true;
        if (kind === 'remote' && f.source_type !== 'network_input')
            return true;
        if (kind === 'db' && f.sink_type !== 'xss')
            return false;
        if (kind === 'remote' && !REMOTE_RESPONSE_SINKS.has(f.sink_type))
            return false;
        if (!sameFunction(f.source_line, f.sink_line)) {
            const line = reanchor(f, kind);
            if (line === undefined)
                return false;
            const from = f.source_line;
            f.source_line = line;
            for (const step of f.path)
                if (step.line === from && step.type === 'source')
                    step.line = line;
        }
        const what = written(f, kind);
        if (what === 'none')
            return false;
        // Two reads of one response into one sink are one finding, from the call.
        const call = kind === 'remote' ? responseCalls.get(f.source_line) : undefined;
        const key = `${call?.callLine ?? f.source_line}:${f.sink_line}:${f.sink_type}`;
        if (kept.has(key))
            return false;
        if (f.sink_type === 'xss') {
            const sink = taint.sinks.find(s => s.line === f.sink_line && s.type === 'xss');
            // `res.send(row)`: an object or an array is sent as JSON.
            if (what === 'record' && sink?.method === 'send')
                return false;
            if (!isHtmlResponse(taint.sinks, lines, methods, scopeOf, f.sink_line, Math.min(f.source_line, f.sink_line), express && what === 'text'))
                return false;
        }
        kept.add(key);
        f.confidence = Math.min(f.confidence, STORED_CONTENT_CONFIDENCE);
        if (call) {
            const read = f.source_line;
            f.source_line = call.callLine;
            for (const step of f.path)
                if (step.line === read && step.type === 'source')
                    step.line = call.callLine;
            if (read !== f.sink_line) {
                f.steps = [{ file, line: read, note: responseReadNote(call.name) }, ...(f.steps ?? []).filter(st => st.line !== read)];
            }
        }
        return true;
    });
}
//# sourceMappingURL=js-stored-content.js.map