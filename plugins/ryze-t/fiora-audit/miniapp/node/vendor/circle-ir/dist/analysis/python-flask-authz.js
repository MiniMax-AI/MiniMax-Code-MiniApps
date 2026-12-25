/**
 * Flask routes that write a record named by the URL (Python).
 *
 * Insecure direct object reference (CWE-639). A route with an id in its path
 * (`@bp.route('/delete/<int:id>')`) that loads the record by that id
 * (`Note.query.filter_by(id=id).first_or_404()`, `Note.query.get(id)`,
 * `db.session.get(Note, id)`, `db.get_or_404(Note, id)`) and then deletes it
 * (`db.session.delete(note)`, `note.delete()`, `Note.query.filter_by(id=id)
 * .delete()`) or changes it (`note.title = …`, `setattr(note, …)`,
 * `form.populate_obj(note)`, followed by a commit or save) lets any signed-in
 * user act on another user's record by changing the number. The rule is
 * speculative: it runs only when the caller opts in (`idor`, set from
 * `AnalyzerOptions.includeSpeculative`), and its flows are tagged
 * `speculative`. Reported, at medium severity, when:
 *
 *   - the record's model has an owner. Either the project declares it with
 *     an owner column — `user_id`, `owner_id`, `author_id`, `creator_id`,
 *     `created_by` or the relationship `user` / `owner` / `author` /
 *     `creator` (`db.Column`, `mapped_column`, `relationship`, `ForeignKey`,
 *     the naming the Flask, Flask-SQLAlchemy and SQLAlchemy documentation
 *     use for a record's owner) — or another function in the project checks
 *     the current user against a record of that model or queries it scoped
 *     to the current user. The Flask-Login user model (a `UserMixin`
 *     subclass, or the class a `user_loader` / `request_loader` returns) is
 *     owned by the user it represents, and so is a model with a foreign key
 *     or a relationship to it (not a many-to-many one, and not a model the
 *     user model holds a foreign key to, such as its team). A model with
 *     none of these (a category, a tag) holds shared records, and writing
 *     one by id is not an ownership bypass;
 *   - the function shows no authorisation of its own:
 *       - no decorator other than the route and an authentication-only one
 *         (`login_required`, `fresh_login_required`, `jwt_required`,
 *         `auth_required`, `token_required`, `requires_auth`). A decorator
 *         whose name has an authorisation word — role, permission, admin,
 *         owner, staff, superuser, privilege, policy, group, scope,
 *         authorise — counts (`@roles_required`, `@admin_required`,
 *         `@permission_required('edit')`), as do the decorators of an
 *         authorisation object (`@admin_permission.require()`, `@editor.require()`
 *         on a Flask-Principal `Permission`, Flask-Authorize's `@authorize.read`)
 *         and `@auth.login_required(role='admin')` (Flask-HTTPAuth). Other `*_required` decorators
 *         (`@json_required`, `@args_required`) check the request, not the
 *         user, and do not;
 *       - no `before_request` function on the route's blueprint or app (or a
 *         `before_app_request` one) that denies a request: `abort(401|403)`,
 *         `raise Forbidden` / `Unauthorized` / `PermissionDenied`, a 401 /
 *         403 response, a redirect, or a role / permission check;
 *       - no `current_user` / `g.user` / `session[...]` in the function (an
 *         owner comparison `if note.owner_id != current_user.id: abort(403)`,
 *         or a query scoped to the user, `filter_by(id=id, owner=current_user)`);
 *       - no `abort(403)` / `abort(401)`, `Forbidden`, `PermissionDenied` and
 *         no call named like a permission check (`check_owner(note)`,
 *         `can_edit`);
 *   - the load filters on the id alone.
 * The path parameter is the source and the delete or first change is the sink.
 *
 * Mass assignment (CWE-915). `form.populate_obj(note)` copies every field of
 * a WTForms form onto the record. Reported when the form is bound to the
 * request (`NoteForm(request.form)`, or a Flask-WTF `FlaskForm` built without
 * form data, which reads the request itself) and the record is loaded by a
 * path id as above. A form class defined in the same file whose fields are
 * all plain content (none named like `role`, `is_admin`, `owner_id`,
 * `user_id`, `permissions`, `balance`) is not reported; a form defined
 * elsewhere cannot be judged and is.
 */
const AUTHN_ONLY = /^(?:login_required|fresh_login_required|jwt_required|auth_required|token_required|requires_auth|authenticated)$/;
/**
 * Words that make a decorator an authorisation check, matched against the
 * whole words of its dotted, snake_case or camelCase name.
 */
const AUTHZ_WORDS = new Set([
    'role', 'roles', 'permission', 'permissions', 'perm', 'perms', 'privilege', 'privileges',
    'admin', 'administrator', 'superuser', 'staff', 'owner', 'ownership', 'policy', 'policies',
    'group', 'groups', 'scope', 'scopes', 'acl', 'rbac', 'authz',
    'authorize', 'authorise', 'authorized', 'authorised', 'authorization', 'authorisation',
]);
/**
 * Words that make the decorator's receiver an authorisation object, so any
 * of its decorators checks (`@admin_permission.require()`, Flask-Authorize's
 * `@authorize.read`, Flask-RBAC's `@rbac.allow(...)`). A role word alone does
 * not: `@admin_ns.expect(model)` is an API namespace's decorator.
 */
const AUTHZ_RECEIVER_WORDS = new Set([
    'permission', 'permissions', 'perm', 'perms', 'privilege', 'privileges', 'policy', 'policies',
    'acl', 'rbac', 'authz', 'authorize', 'authorise', 'authorization', 'authorisation',
]);
/** A decorator argument that names what the user must hold (`@auth.login_required(role='admin')`). */
const AUTHZ_ARGUMENT = /(?:^|[(,\s])(?:role|roles|permission|permissions|scope|scopes|group|groups)\s*=/;
const ROUTE_METHOD = /^(?:route|get|post|put|patch|delete)$/;
const PATH_PARAM = /<(?:[A-Za-z_]+(?:\([^)]*\))?:)?([A-Za-z_]\w*)>/g;
const GUARD = /\bcurrent_user\b|\bg\.user\b|(?<![\w.])session\s*(?:\[|\.get\s*\()|\babort\s*\(\s*(?:403|401|HTTPStatus\.(?:FORBIDDEN|UNAUTHORIZED))|\bForbidden\b|\bPermissionDenied\b|\bUnauthorized\b|\b(?:check|require|ensure|assert|verify|authori[sz]e|can|has|is)_\w*(?:owner|permission|perm|access|admin|role|allowed|authori[sz]ed)\w*\s*\(|\bcan_(?:edit|delete|modify|update|change|manage)\b|\bhas_permission\b/;
const LOAD = /\.query\b|\bdb\.session\b|\bdb\.(?:get_or_404|first_or_404|one_or_404)\s*\(|\bsession\.get\s*\(/;
/** What a request is denied with in a `before_request` function. */
const DENIAL = /\babort\s*\(\s*(?:401|403|HTTPStatus\.(?:FORBIDDEN|UNAUTHORIZED))|\braise\s+(?:[\w.]+\.)?(?:Forbidden|Unauthorized|PermissionDenied)\b|\breturn\b[^\n]*,\s*(?:401|403)\b|\bredirect\s*\(|\.(?:is_admin|is_staff|is_superuser|roles?|permissions?)\b|\bhas_(?:role|roles|permission|permissions|perm|perms)\s*\(/;
/** The current user, as Flask code reads it. */
const CURRENT_USER = /\bcurrent_user\b|\bg\.user\b|(?<![\w.])session\s*(?:\[|\.get\s*\()|\bget_jwt_identity\s*\(|\bget_current_user\s*\(/;
/** A model's owner, by the naming the Flask, Flask-SQLAlchemy and SQLAlchemy documentation use. */
const OWNER_COLUMN = /^(?:(?:user|owner|author|creator)(?:_id)?|created_by(?:_id)?)$/;
const PRIVILEGED_FIELD = /^(?:is_)?(?:admin|administrator|superuser|staff|moderator|active|verified|confirmed|approved|banned|locked)$|(?:^|_)(?:role|roles|permission|permissions|owner|owner_id|user_id|author_id|created_by|account_id|tenant_id|org_id|organization_id|group_id|balance|credit|credits)(?:$|_)/i;
/**
 * The model a load reads: `Note.query…`, `db.session.get(Note, id)`,
 * `db.get_or_404(Note, id)`, `db.session.query(Note)`, `db.select(Note)`.
 */
export function loadedModel(text) {
    const m = /\b([A-Z]\w*)\s*\.\s*query\b/.exec(text)
        ?? /\b(?:get|get_or_404|first_or_404|one_or_404)\s*\(\s*([A-Z]\w*)\s*,/.exec(text)
        ?? /\b(?:query|select)\s*\(\s*([A-Z]\w*)\s*\)/.exec(text);
    return m?.[1];
}
/** Words of a dotted, snake_case or camelCase name, lower-cased. */
function nameWords(name) {
    return name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}
/** Text of a decorator without its `@`, and its callee's last name. */
function decoratorName(d) {
    const expr = d.namedChild(0);
    const callee = expr?.type === 'call' ? expr.childForFieldName('function') : expr;
    const text = callee?.text ?? '';
    return { text, last: text.split('.').pop() ?? '' };
}
/** String content of the first argument of a call node, or null. */
function firstStringArg(call) {
    const a = call.childForFieldName('arguments')?.namedChild(0);
    if (a?.type !== 'string')
        return null;
    return a.namedChildren.filter((c) => c?.type === 'string_content').map((c) => c.text).join('');
}
/** Statements (any depth) of a function body, in source order, skipping nested functions and classes. */
function bodyNodes(body, type) {
    const out = [];
    const stack = [body];
    while (stack.length > 0) {
        const n = stack.pop();
        if (n.id !== body.id && (n.type === 'function_definition' || n.type === 'class_definition'))
            continue;
        if (n.type === type)
            out.push(n);
        for (let i = n.namedChildCount - 1; i >= 0; i--) {
            const c = n.namedChild(i);
            if (c)
                stack.push(c);
        }
    }
    return out.sort((a, b) => a.startIndex - b.startIndex);
}
/** Path ids the load filters on alone, in the RHS of a load statement; null when it is not such a load. */
function loadedBy(rhs, params) {
    const text = rhs.text;
    if (!LOAD.test(text))
        return null;
    for (const p of params) {
        // The id as a value, not as a keyword name (`filter_by(id=other)`).
        const word = new RegExp(`(?<![\\w.])${p}(?![\\w])(?!\\s*=(?!=))`);
        if (!word.test(text))
            continue;
        // `filter_by(id=id, owner=…)` / `filter(A, B)`: another condition scopes the record.
        const filters = [...text.matchAll(/\.(filter_by|filter|where)\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g)];
        if (filters.some((m) => m[2].split(',').filter((x) => x.trim()).length > 1) || filters.length > 1)
            return null;
        return p;
    }
    return null;
}
/** Tag on every IDOR flow: the rule runs only on request (see the module comment). */
export const SPECULATIVE_TAG = 'speculative';
/** Is this decorator an authorisation check (see the module comment)? */
function isAuthzDecorator(d, permissionObjects) {
    const { text, last } = decoratorName(d);
    const expr = d.namedChild(0);
    const args = expr?.type === 'call' ? expr.childForFieldName('arguments')?.text ?? '' : '';
    if (AUTHZ_ARGUMENT.test(args))
        return true;
    if (AUTHN_ONLY.test(last))
        return false;
    // `@editor.require()`, with `editor = Permission(RoleNeed('editor'))`.
    const receiver = text.includes('.') ? text.slice(0, text.lastIndexOf('.')) : '';
    if (last === 'require' && permissionObjects.has(receiver))
        return true;
    return nameWords(last).some((w) => AUTHZ_WORDS.has(w)) || nameWords(receiver).some((w) => AUTHZ_RECEIVER_WORDS.has(w));
}
/** Names this file binds to a permission object: `editor = Permission(RoleNeed('editor'))`. */
function permissionObjectNames(code) {
    const out = new Set();
    for (const m of code.matchAll(/^[ \t]*([A-Za-z_]\w*)\s*=\s*(?:[\w.]+\.)?Permission\s*\(/gm))
        out.add(m[1]);
    return out;
}
/**
 * Receivers whose routes a `before_request` function guards, and whether one
 * guards every route of the app (`@app.before_request` on a `Flask(...)`
 * app, or a blueprint's `before_app_request`).
 */
function beforeRequestGuards(root, code) {
    const out = { receivers: new Set(), all: false };
    if (!/\bbefore_(?:app_)?request\b/.test(code))
        return out;
    const apps = new Set();
    for (const m of code.matchAll(/^[ \t]*([A-Za-z_]\w*)\s*=\s*(?:flask\s*\.\s*)?Flask\s*\(/gm))
        apps.add(m[1]);
    const denies = new Map();
    const hooks = [];
    for (const n of root.namedChildren) {
        if (!n)
            continue;
        const def = n.type === 'decorated_definition' ? n.childForFieldName('definition') : n;
        if (def?.type === 'function_definition') {
            const name = def.childForFieldName('name')?.text ?? '';
            const body = def.childForFieldName('body')?.text ?? '';
            denies.set(name, DENIAL.test(body));
            if (n.type !== 'decorated_definition')
                continue;
            for (const d of n.namedChildren) {
                if (d?.type !== 'decorator')
                    continue;
                const m = /^([A-Za-z_][\w.]*)\.(before_request|before_app_request)$/.exec(decoratorName(d).text);
                if (m)
                    hooks.push({ receiver: m[1], hook: m[2], body });
            }
        }
        else if (n.type === 'expression_statement') {
            // `bp.before_request(check_admin)`
            const call = n.namedChild(0);
            if (call?.type !== 'call')
                continue;
            const m = /^([A-Za-z_][\w.]*)\.(before_request|before_app_request)$/.exec(call.childForFieldName('function')?.text ?? '');
            const arg = call.childForFieldName('arguments')?.namedChild(0);
            if (m && arg?.type === 'identifier')
                hooks.push({ receiver: m[1], hook: m[2], fn: arg.text });
        }
    }
    for (const h of hooks) {
        const guards = h.body !== undefined ? DENIAL.test(h.body) : denies.get(h.fn ?? '') === true;
        if (!guards)
            continue;
        if (h.hook === 'before_app_request' || apps.has(h.receiver))
            out.all = true;
        else
            out.receivers.add(h.receiver);
    }
    return out;
}
/** Flask IDOR and `populate_obj` mass-assignment flows of a Python file (see the module comment). */
export function findFlaskAuthzFlows(root, code, options = {}) {
    const out = { flows: [], sinks: [] };
    if (!/@[\w.]+\.(?:route|get|post|put|patch|delete)\s*\(/.test(code) || !/<[^<>]*\w>/.test(code))
        return out;
    const formClasses = formFieldsByClass(root);
    const idor = options.idor === true;
    const owned = idor ? new Set([...pythonOwnedModels(code), ...(options.ownedModels ?? [])]) : new Set();
    const permissionObjects = idor ? permissionObjectNames(code) : new Set();
    const hooks = idor ? beforeRequestGuards(root, code) : { receivers: new Set(), all: false };
    const stack = [root];
    while (stack.length > 0) {
        const n = stack.pop();
        for (let i = n.namedChildCount - 1; i >= 0; i--) {
            const c = n.namedChild(i);
            if (c)
                stack.push(c);
        }
        if (n.type !== 'decorated_definition')
            continue;
        const fn = n.childForFieldName('definition');
        if (fn?.type !== 'function_definition')
            continue;
        const decorators = n.namedChildren.filter((c) => c?.type === 'decorator');
        const pathParams = new Set();
        let authorised = hooks.all;
        for (const d of decorators) {
            const { text, last } = decoratorName(d);
            const expr = d.namedChild(0);
            if (ROUTE_METHOD.test(last) && expr?.type === 'call') {
                const route = firstStringArg(expr);
                if (route !== null) {
                    for (const m of route.matchAll(PATH_PARAM))
                        pathParams.add(m[1]);
                    // A route of a blueprint or app whose `before_request` denies requests.
                    if (hooks.receivers.has(text.slice(0, text.lastIndexOf('.'))))
                        authorised = true;
                    continue;
                }
            }
            if (idor && isAuthzDecorator(d, permissionObjects))
                authorised = true;
        }
        if (pathParams.size === 0)
            continue;
        const params = (fn.childForFieldName('parameters')?.namedChildren ?? [])
            .map((p) => (p?.type === 'identifier' ? p.text : p?.childForFieldName('name')?.text ?? ''))
            .filter((p) => pathParams.has(p));
        const body = fn.childForFieldName('body');
        if (params.length === 0 || !body)
            continue;
        const defLine = fn.startPosition.row + 1;
        const guarded = authorised || GUARD.test(body.text);
        // Records loaded by a path id.
        const loads = [];
        for (const a of bodyNodes(body, 'assignment')) {
            const left = a.childForFieldName('left');
            const right = a.childForFieldName('right');
            if (left?.type !== 'identifier' || !right || right.type !== 'call')
                continue;
            const param = loadedBy(right, params);
            const model = loadedModel(right.text);
            if (param)
                loads.push({ name: left.text, line: a.startPosition.row + 1, param, ...(model ? { model } : {}) });
        }
        const calls = bodyNodes(body, 'call');
        const commitAfter = (line) => calls.some((c) => c.startPosition.row + 1 >= line && /\.(?:commit|save)\s*\(\s*\)$/.test(c.text));
        // IDOR, for a record whose model has an owner.
        if (idor && !guarded) {
            let reported = false;
            for (const load of loads) {
                if (!load.model || !owned.has(load.model))
                    continue;
                const sink = firstWrite(body, calls, load, commitAfter);
                if (!sink)
                    continue;
                out.flows.push(flow(defLine, load.param, load, sink.line, 'idor'));
                out.sinks.push({
                    type: 'idor', cwe: 'CWE-639', line: sink.line, confidence: 0.5, method: sink.method,
                    location: `Record loaded by path parameter ${load.param} is ${sink.method === 'delete' ? 'deleted' : 'changed'} without an ownership check`,
                    tags: [SPECULATIVE_TAG],
                });
                reported = true;
                break;
            }
            // `Note.query.filter_by(id=id).delete()` with no record loaded first.
            if (!reported) {
                for (const c of calls) {
                    if (!/\.delete\s*\(\s*\)$/.test(c.text))
                        continue;
                    const obj = c.childForFieldName('function')?.childForFieldName('object');
                    const param = obj?.type === 'call' ? loadedBy(obj, params) : null;
                    const model = obj ? loadedModel(obj.text) : undefined;
                    if (!param || !model || !owned.has(model))
                        continue;
                    const line = c.startPosition.row + 1;
                    out.flows.push({
                        source_line: defLine, sink_line: line, source_type: 'http_path', sink_type: 'idor',
                        path: [{ variable: param, line: defLine, type: 'source' }, { variable: param, line, type: 'sink' }],
                        confidence: 0.5, sanitized: false, tags: [SPECULATIVE_TAG],
                    });
                    out.sinks.push({
                        type: 'idor', cwe: 'CWE-639', line, confidence: 0.5, method: 'delete',
                        location: `Records selected by path parameter ${param} are deleted without an ownership check`,
                        tags: [SPECULATIVE_TAG],
                    });
                    break;
                }
            }
        }
        // `form.populate_obj(record)`
        for (const c of calls) {
            const f = c.childForFieldName('function');
            if (f?.type !== 'attribute' || f.childForFieldName('attribute')?.text !== 'populate_obj')
                continue;
            const formVar = f.childForFieldName('object');
            const target = c.childForFieldName('arguments')?.namedChild(0);
            const load = target?.type === 'identifier' ? loads.find((l) => l.name === target.text && l.line <= c.startPosition.row + 1) : undefined;
            if (formVar?.type !== 'identifier' || !load)
                continue;
            const built = bodyNodes(body, 'assignment').find((a) => a.childForFieldName('left')?.text === formVar.text && a.childForFieldName('right')?.type === 'call');
            const ctor = built?.childForFieldName('right');
            const formClass = ctor?.childForFieldName('function')?.text ?? '';
            if (!built || !ctor || !/^[A-Z]\w*Form$/.test(formClass.split('.').pop() ?? ''))
                continue;
            const args = ctor.childForFieldName('arguments')?.text ?? '';
            const fromRequest = /\brequest\.(?:form|values|json|get_json\s*\(\s*\))/.test(args);
            const declared = formClasses.get(formClass);
            // A Flask-WTF form built without form data reads the request itself. A
            // form class defined elsewhere is taken to be one.
            const autoBound = (declared ? declared.flaskForm : true) && !/^\(\s*(?!obj\s*=|prefix\s*=|meta\s*=)[^)\s]/.test(args);
            if (!fromRequest && !autoBound)
                continue;
            if (declared && !declared.fields.some((x) => PRIVILEGED_FIELD.test(x)))
                continue;
            const formLine = built.startPosition.row + 1;
            const line = c.startPosition.row + 1;
            out.flows.push({
                source_line: formLine, sink_line: line, source_type: 'http_body', sink_type: 'mass_assignment',
                path: [
                    { variable: formVar.text, line: formLine, type: 'source' },
                    { variable: load.name, line: load.line, type: 'assignment' },
                    { variable: load.name, line, type: 'sink' },
                ],
                confidence: 0.7, sanitized: false,
            });
            out.sinks.push({
                type: 'mass_assignment', cwe: 'CWE-915', line, confidence: 0.7, method: 'populate_obj',
                location: `${formClass} fields copied onto ${load.name} by populate_obj()`,
            });
        }
    }
    return out;
}
function flow(defLine, param, load, sinkLine, type) {
    return {
        source_line: defLine,
        sink_line: sinkLine,
        source_type: 'http_path',
        sink_type: type,
        path: [
            { variable: param, line: defLine, type: 'source' },
            { variable: load.name, line: load.line, type: 'assignment' },
            { variable: load.name, line: sinkLine, type: 'sink' },
        ],
        confidence: 0.5,
        sanitized: false,
        tags: [SPECULATIVE_TAG],
    };
}
/** The first delete or committed change of the loaded record, after the load. */
function firstWrite(body, calls, load, commitAfter) {
    const after = (n) => n.startPosition.row + 1 > load.line;
    const writes = [];
    for (const c of calls) {
        if (!after(c))
            continue;
        const f = c.childForFieldName('function');
        const args = c.childForFieldName('arguments');
        const a0 = args?.namedChild(0)?.text;
        const line = c.startPosition.row + 1;
        if (/^(?:db\.)?session\.delete$/.test(f?.text ?? '') && a0 === load.name)
            writes.push({ line, method: 'delete' });
        else if (f?.text === `${load.name}.delete`)
            writes.push({ line, method: 'delete' });
        else if ((f?.text === 'setattr' && a0 === load.name) || (f?.type === 'attribute' &&
            f.childForFieldName('attribute')?.text === 'populate_obj' && a0 === load.name)) {
            if (commitAfter(line))
                writes.push({ line, method: f.text.split('.').pop() ?? 'setattr' });
        }
    }
    for (const a of bodyNodes(body, 'assignment')) {
        const left = a.childForFieldName('left');
        if (!after(a) || left?.type !== 'attribute' || left.childForFieldName('object')?.text !== load.name)
            continue;
        const line = a.startPosition.row + 1;
        if (commitAfter(line))
            writes.push({ line, method: left.childForFieldName('attribute')?.text ?? 'attribute' });
    }
    writes.sort((x, y) => x.line - y.line);
    return writes[0] ?? null;
}
/** Field names of the WTForms form classes defined in the file, and whether each is a Flask-WTF form. */
function formFieldsByClass(root) {
    const out = new Map();
    for (const n of root.namedChildren) {
        const cls = n?.type === 'decorated_definition' ? n.childForFieldName('definition') : n;
        if (cls?.type !== 'class_definition')
            continue;
        const bases = cls.childForFieldName('superclasses')?.text ?? '';
        if (!/\b(?:FlaskForm|Form|ModelForm|SecureForm)\b/.test(bases))
            continue;
        const fields = [];
        for (const stmt of cls.childForFieldName('body')?.namedChildren ?? []) {
            const a = stmt?.type === 'expression_statement' ? stmt.namedChild(0) : null;
            if (a?.type !== 'assignment')
                continue;
            const left = a.childForFieldName('left');
            const right = a.childForFieldName('right');
            if (left?.type === 'identifier' && right?.type === 'call' && /Field$/.test(right.childForFieldName('function')?.text ?? '')) {
                fields.push(left.text);
            }
        }
        out.set(cls.childForFieldName('name')?.text ?? '', { fields, flaskForm: /\bFlaskForm\b/.test(bases) });
    }
    return out;
}
/** `class …:` / `def …:` blocks of a module, by indentation; nested blocks are listed too. */
function blocks(code, keyword) {
    const lines = code.split('\n');
    const head = keyword === 'class' ? /^([ \t]*)class\s+[A-Za-z_]\w*/ : /^([ \t]*)(?:async\s+)?def\s+[A-Za-z_]\w*/;
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        const m = head.exec(lines[i]);
        if (!m)
            continue;
        const indent = m[1].length;
        const body = [];
        for (let j = i + 1; j < lines.length; j++) {
            const l = lines[j];
            if (l.trim() === '' || l.trimStart().startsWith('#'))
                continue;
            if (l.length - l.trimStart().length <= indent)
                break;
            body.push(l);
        }
        out.push({ header: lines[i], start: i, lines: body });
    }
    return out;
}
/** Physical lines joined into statements: a line with an open bracket continues on the next. */
function statements(lines) {
    const out = [];
    let cur = '';
    let depth = 0;
    for (const l of lines) {
        cur = cur ? `${cur} ${l.trim()}` : l;
        let quote = '';
        for (let k = 0; k < l.length; k++) {
            const ch = l[k];
            if (quote) {
                if (ch === '\\')
                    k++;
                else if (ch === quote)
                    quote = '';
            }
            else if (ch === '"' || ch === "'")
                quote = ch;
            else if (ch === '#')
                break;
            else if (ch === '(' || ch === '[' || ch === '{')
                depth++;
            else if (ch === ')' || ch === ']' || ch === '}')
                depth = Math.max(0, depth - 1);
        }
        if (depth === 0) {
            out.push(cur);
            cur = '';
        }
    }
    if (cur)
        out.push(cur);
    return out;
}
/** Column / relationship constructors of SQLAlchemy, Flask-SQLAlchemy, SQLModel and peewee. */
const COLUMN_CALL = /^\s*([A-Za-z_]\w*)\s*(?::[^=]*)?=\s*(?:[\w.]+\.)?(?:Column|mapped_column|relationship|ForeignKey|ForeignKeyField|ReferenceField|Field)\s*\(/;
/** The table Flask-SQLAlchemy names a model by default: `UserAccount` → `user_account`. */
function defaultTableName(cls) {
    return cls.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z])([A-Z][a-z])/g, '$1_$2').toLowerCase();
}
/** `'auth.users.id'` → `users`: the table of a dotted `table.column` reference. */
function tableOfColumnRef(ref) {
    const parts = ref.split('.');
    return parts.length >= 2 ? parts[parts.length - 2] : undefined;
}
/** Foreign keys and relationships in one statement of a class body. */
function modelRefs(model, stmt) {
    const out = [];
    for (const m of stmt.matchAll(/\bForeignKey\s*\(\s*['"]([\w.]+)['"]/g)) {
        const t = tableOfColumnRef(m[1]);
        if (t)
            out.push({ model, kind: 'fk', toTable: t });
    }
    for (const m of stmt.matchAll(/\bforeign_key\s*=\s*['"]([\w.]+)['"]/g)) {
        const t = tableOfColumnRef(m[1]);
        if (t)
            out.push({ model, kind: 'fk', toTable: t });
    }
    // `ForeignKey(User.id)`, Django's `ForeignKey(User, …)`, peewee's `ForeignKeyField(User)`.
    for (const m of stmt.matchAll(/\bForeignKey(?:Field)?\s*\(\s*['"]?([A-Z]\w*)\b/g)) {
        out.push({ model, kind: 'fk', toClass: m[1] });
    }
    // A many-to-many relationship (`secondary=`) is shared by many users, not owned by one.
    if (!/\bsecondary\s*=/.test(stmt)) {
        for (const m of stmt.matchAll(/\brelationship\s*\(\s*['"]?([A-Z]\w*)\b/g)) {
            out.push({ model, kind: 'relationship', toClass: m[1] });
        }
    }
    return out;
}
/** The model classes a function body reads or builds: `User.query.get(…)`, `db.session.get(User, …)`, `User.get(…)`. */
function modelsReadIn(lines) {
    const out = [];
    for (const l of lines) {
        const m = loadedModel(l)
            ?? /\b([A-Z]\w*)\s*\.\s*(?:get|get_by_id|get_or_none|find_by_id|objects)\b/.exec(l)?.[1]
            ?? /\breturn\s+([A-Z]\w*)\s*\(/.exec(l)?.[1];
        if (m)
            out.push(m);
    }
    return out;
}
function ownershipFacts(code) {
    const facts = { owned: new Set(), bases: new Map(), loaderModels: new Set(), tables: new Map(), refs: [] };
    if (/\bclass\b/.test(code)) {
        for (const b of blocks(code, 'class')) {
            const head = /class\s+([A-Za-z_]\w*)\s*(?:\(([^)]*)\))?/.exec(b.header);
            const name = head?.[1];
            if (!name)
                continue;
            facts.bases.set(name, (head[2] ?? '').split(',').map((x) => x.trim().split('.').pop().trim()).filter(Boolean));
            for (const stmt of statements(b.lines)) {
                const table = /^\s*__tablename__\s*=\s*['"](\w+)['"]/.exec(stmt);
                if (table)
                    facts.tables.set(name, table[1]);
                const col = COLUMN_CALL.exec(stmt);
                if (col && OWNER_COLUMN.test(col[1]))
                    facts.owned.add(name);
                facts.refs.push(...modelRefs(name, stmt));
            }
        }
    }
    // Flask-Login's loaders return the user model: `@login_manager.user_loader`,
    // or `login_manager.user_loader(load_user)`.
    if (/\.(?:user_loader|request_loader)\b/.test(code)) {
        const lines = code.split('\n');
        const byCall = new Set([...code.matchAll(/\.(?:user_loader|request_loader)\s*\(\s*([A-Za-z_]\w*)\s*\)/g)].map((m) => m[1]));
        for (const b of blocks(code, 'def')) {
            let decorated = false;
            for (let i = b.start - 1; i >= 0 && /^\s*@/.test(lines[i]); i--) {
                if (/\.(?:user_loader|request_loader)\b/.test(lines[i]))
                    decorated = true;
            }
            const fnName = /def\s+([A-Za-z_]\w*)/.exec(b.header)?.[1] ?? '';
            if (!decorated && !byCall.has(fnName))
                continue;
            for (const m of modelsReadIn(b.lines))
                facts.loaderModels.add(m);
        }
    }
    if (!CURRENT_USER.test(code))
        return facts;
    for (const b of blocks(code, 'def')) {
        const vars = new Map();
        for (const l of b.lines) {
            const model = loadedModel(l);
            if (!model)
                continue;
            // A query that names the current user reads only that user's records.
            if (CURRENT_USER.test(l))
                facts.owned.add(model);
            const a = /^\s*([A-Za-z_]\w*)\s*=/.exec(l);
            if (a)
                vars.set(a[1], model);
        }
        for (const [v, model] of vars) {
            const attr = `\\b${v}\\.\\w+`;
            const cmp = new RegExp(`${attr}\\s*(?:!=|==|\\bis\\s+not\\b|\\bis\\b)\\s*(?:${CURRENT_USER.source})` +
                `|(?:${CURRENT_USER.source})[\\w.()]*\\s*(?:!=|==|\\bis\\s+not\\b|\\bis\\b)\\s*${attr}`);
            if (b.lines.some((l) => cmp.test(l)))
                facts.owned.add(model);
        }
    }
    return facts;
}
/**
 * The owned models of a set of modules. Besides each module's direct
 * evidence:
 *   - the Flask-Login user model — a `UserMixin` subclass (also through a
 *     subclass of one), or a class a `user_loader` / `request_loader`
 *     returns. Its record belongs to the user it represents, so its owner
 *     check is `record.id == current_user.id`;
 *   - a model with a foreign key to the user model (by table, `'user.id'`,
 *     or by class, `ForeignKey(User.id)`), which belongs to the user it
 *     names;
 *   - a model with a relationship to the user model, unless it is
 *     many-to-many (`secondary=`) or the user model holds the foreign key to
 *     it: then the model is the parent of many users (a company, a team), not
 *     owned by one.
 */
function resolveOwnership(all) {
    const owned = new Set();
    const bases = new Map();
    const tables = new Map();
    const refs = [];
    const users = new Set();
    for (const f of all) {
        for (const m of f.owned)
            owned.add(m);
        for (const [c, b] of f.bases)
            bases.set(c, b);
        for (const [c, t] of f.tables)
            tables.set(c, t);
        for (const m of f.loaderModels)
            users.add(m);
        refs.push(...f.refs);
    }
    for (const [c, b] of bases)
        if (b.some((x) => x.endsWith('UserMixin')))
            users.add(c);
    for (let changed = true; changed;) {
        changed = false;
        for (const [c, b] of bases) {
            if (!users.has(c) && b.some((x) => users.has(x))) {
                users.add(c);
                changed = true;
            }
        }
    }
    if (users.size === 0)
        return owned;
    const tableOf = (c) => tables.get(c) ?? defaultTableName(c);
    const userTables = new Set([...users].map(tableOf));
    const toUser = (r) => (r.toClass !== undefined && users.has(r.toClass)) || (r.toTable !== undefined && userTables.has(r.toTable));
    const parentOfUsers = (m) => refs.some((r) => r.kind === 'fk' && users.has(r.model) && (r.toClass === m || r.toTable === tableOf(m)));
    for (const u of users)
        owned.add(u);
    for (const r of refs) {
        if (!toUser(r))
            continue;
        if (r.kind === 'fk' || (!users.has(r.model) && !parentOfUsers(r.model)))
            owned.add(r.model);
    }
    return owned;
}
/**
 * Models one module gives ownership evidence for (see the module comment and
 * `resolveOwnership`): a class with an owner column, the Flask-Login user
 * model and models that point to it, or a record of the model checked
 * against the current user — compared with it (`if note.user_id !=
 * current_user.id`) or read by a query that names the current user
 * (`Note.query.filter_by(id=id, user_id=current_user.id)`).
 */
export function pythonOwnedModels(code) {
    return resolveOwnership([ownershipFacts(code)]);
}
/**
 * Ownership evidence across a project's Python files, for
 * `AnalyzerOptions.pythonOwnedModels`: the models a record of which is owned
 * by a user, by any module's declaration or checks. The user model, its
 * loader and the models that point to it may each be in another module.
 */
export function pythonProjectOwnedModels(files) {
    const facts = files.filter((f) => f.language === 'python').map((f) => ownershipFacts(f.code));
    return [...resolveOwnership(facts)].sort();
}
//# sourceMappingURL=python-flask-authz.js.map