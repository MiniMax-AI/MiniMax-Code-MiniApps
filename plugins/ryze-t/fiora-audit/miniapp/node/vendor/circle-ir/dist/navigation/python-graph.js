/**
 * Python graph facts keyed by stable ids (`python-graph@0.1`): the reach
 * core's input for Python.
 *
 * - **Declarations** from `derivePythonIds` (`ids@0.1`).
 * - **Call edges**, resolved from the syntax tree:
 *   - `exact`: a name bound in the module or imported from a project module,
 *     `module.f` through an import alias, `Class.m`, `self.m` / `cls.m` in a
 *     method (the class's own or an inherited member), `super().m`, and
 *     `Class(...)` (the class and its `__init__`).
 *   - `polymorphic`: `self.m` also reaches the overrides in project subclasses.
 *   - `inferred`: `obj.m` on a receiver of unknown type reaches every project
 *     method named `m`, up to `maxInferred`; beyond it the site is unresolved.
 *   A target outside the project is an unresolved site (`external`), never
 *   dropped; `getattr` and friends are `dynamic`.
 * - **References**: a project function or class used as a value.
 * - **Imports**: a module loads the project modules it imports.
 * - **Loads**: a class reaches its dunder methods (`__str__`, `__enter__`, …),
 *   which the runtime calls without a call site.
 * - **Entries** (`entry-index@0.1`): Flask and FastAPI routes (blueprint and
 *   router prefixes composed), Django `urls.py` routes (`include()` prefixes
 *   composed, inline and across project urls modules; DRF `@api_view` and
 *   generic-view verbs), click commands,
 *   `if __name__ == "__main__"` blocks and `main` files, console scripts,
 *   Celery tasks, Django management commands, pytest and unittest tests.
 * - **typeOnly**: `Protocol` classes, `@overload` stubs and `.pyi` files.
 *
 * Library code: no file access; the caller passes the sources.
 */
import { disposeTree, parse } from '../core/parser.js';
import { derivePythonIds, pythonModuleName } from '../stable-ids/python.js';
import { declLocator } from '../stable-ids/nodes.js';
import { namedChildren } from '../stable-ids/normalize.js';
import { joinRoutePath } from './ts-call-edges.js';
export const PYTHON_GRAPH_SCHEME = 'python-graph@0.1';
// ---------------------------------------------------------------------------
// Tables
const HTTP_VERBS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];
const DYNAMIC_CALLS = new Set(['getattr', 'setattr', 'eval', 'exec', '__import__', 'import_module']);
/** Called by the runtime, never through a call site. */
const DUNDER = /^__[a-z0-9_]+__$/;
const TEST_FILE = /(^|\/)(test_[^/]*|[^/]*_test)\.py$|(^|\/)tests?\/.*\.py$|(^|\/)conftest\.py$/;
const TEST_CASE_BASES = new Set(['TestCase', 'unittest.TestCase', 'IsolatedAsyncioTestCase', 'TransactionTestCase', 'SimpleTestCase', 'APITestCase', 'LiveServerTestCase']);
const TEST_LIFECYCLE = new Set(['setUp', 'tearDown', 'setUpClass', 'tearDownClass', 'asyncSetUp', 'asyncTearDown', 'setup_method', 'teardown_method', 'setup_class', 'teardown_class']);
const DJANGO_CBV_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'dispatch', 'get_queryset', 'get_context_data', 'get_object', 'form_valid', 'form_invalid', 'perform_create', 'perform_update', 'perform_destroy', 'list', 'create', 'retrieve', 'update', 'partial_update', 'destroy']);
const DJANGO_URL_CALLS = new Set(['path', 're_path', 'url', 'django.urls.path', 'django.urls.re_path']);
const URLS_FILE = /(^|\/)urls\.py$/;
/** Most mount chains one urls module may be reached through. */
const MAX_URL_MOUNT_CHAINS = 32;
/** HTTP verbs a DRF generic view serves, by base class. */
const DRF_GENERIC_VERBS = {
    ListAPIView: ['GET'],
    CreateAPIView: ['POST'],
    RetrieveAPIView: ['GET'],
    DestroyAPIView: ['DELETE'],
    UpdateAPIView: ['PUT', 'PATCH'],
    ListCreateAPIView: ['GET', 'POST'],
    RetrieveUpdateAPIView: ['GET', 'PUT', 'PATCH'],
    RetrieveDestroyAPIView: ['GET', 'DELETE'],
    RetrieveUpdateDestroyAPIView: ['GET', 'PUT', 'PATCH', 'DELETE'],
};
/** HTTP verbs that reach a DRF action or hook method. */
const DRF_ACTION_VERBS = {
    list: ['GET'],
    retrieve: ['GET'],
    create: ['POST'],
    update: ['PUT'],
    partial_update: ['PATCH'],
    destroy: ['DELETE'],
    perform_create: ['POST'],
    perform_update: ['PUT', 'PATCH'],
    perform_destroy: ['DELETE'],
};
/** The DRF actions that call each `perform_*` hook. */
const DRF_HOOK_ACTIONS = {
    perform_create: ['create'],
    perform_update: ['update', 'partial_update'],
    perform_destroy: ['destroy'],
};
/** DRF ViewSet bases: their actions are wired by the `as_view({...})` map (or a router), not by name. */
const DRF_VIEWSET_BASES = new Set(['ViewSetMixin', 'ViewSet', 'GenericViewSet', 'ModelViewSet', 'ReadOnlyModelViewSet']);
const posKey = (line, col) => `${line}:${col}`;
function text(n) {
    return n?.text ?? '';
}
function stringValue(n) {
    if (!n || n.type !== 'string')
        return null;
    const parts = namedChildren(n).filter(c => c.type === 'string_content');
    if (namedChildren(n).some(c => c.type === 'interpolation'))
        return null;
    return parts.map(c => c.text).join('');
}
function walk(node, visit) {
    if (visit(node) === false)
        return;
    for (const c of namedChildren(node))
        walk(c, visit);
}
/** A Django route as concatenated by the resolver: no regex anchors. */
function djangoRoute(route) {
    return route.replace(/^\^/, '').replace(/\$$/, '');
}
/** Each Django URL pattern under `node`, descending into inline `include([...])` lists. */
function djangoPatterns(node, prefix, visit) {
    walk(node, n => {
        if (n.type !== 'call')
            return;
        const callee = text(n.childForFieldName('function'));
        if (!DJANGO_URL_CALLS.has(callee))
            return;
        const args = namedChildren(n.childForFieldName('arguments') ?? n).filter(a => a.type !== 'comment');
        const written = stringValue(args[0]);
        const view = args[1];
        if (written === null || !view)
            return false;
        const route = prefix + djangoRoute(written);
        if (view.type === 'call' && text(view.childForFieldName('function')) === 'include') {
            let inc = namedChildren(view.childForFieldName('arguments') ?? view).find(a => a.type !== 'comment' && a.type !== 'keyword_argument');
            if (inc?.type === 'tuple')
                inc = namedChildren(inc)[0];
            if (inc?.type === 'list')
                djangoPatterns(inc, route, visit);
            else if (inc)
                visit({ call: n, callee, route, written, view, include: inc });
            return false;
        }
        visit({ call: n, callee, route, written, view });
        return false;
    });
}
/** The `{verb: action}` map of `as_view({...})` or `as_view(actions={...})`, as action → verbs; null without one. */
function asViewActions(call) {
    const args = namedChildren(call.childForFieldName('arguments') ?? call).filter(a => a.type !== 'comment');
    const kw = args.find(a => a.type === 'keyword_argument' && text(a.childForFieldName('name')) === 'actions');
    const dict = kw ? kw.childForFieldName('value') : args[0];
    if (dict?.type !== 'dictionary')
        return null;
    const out = new Map();
    for (const pair of namedChildren(dict)) {
        if (pair.type !== 'pair')
            continue;
        const verb = stringValue(pair.childForFieldName('key'));
        const action = stringValue(pair.childForFieldName('value'));
        if (!verb || !action)
            continue;
        out.set(action, [...(out.get(action) ?? []), verb.toUpperCase()]);
    }
    return out.size > 0 ? out : null;
}
/** Resolve a relative module (`.`, `..pkg`) against a module's package. */
function resolveRelative(current, isPackage, written) {
    const dots = written.length - written.replace(/^\.+/, '').length;
    const rest = written.slice(dots);
    const parts = current.split('.');
    // A module's package is its name minus the last part; a package (`__init__`) is its own package.
    let base = isPackage ? parts : parts.slice(0, -1);
    base = base.slice(0, Math.max(0, base.length - (dots - 1)));
    return [...base, ...(rest ? rest.split('.') : [])].filter(x => x !== '').join('.');
}
function importsOf(root, module, isPackage) {
    const bindings = new Map();
    const modules = [];
    walk(root, n => {
        if (n.type === 'function_definition' || n.type === 'class_definition')
            return; // module-level imports only bind names here; nested ones handled loosely below
        if (n.type === 'import_statement') {
            for (const c of namedChildren(n)) {
                if (c.type === 'dotted_name') {
                    const full = c.text;
                    modules.push(full);
                    bindings.set(full.split('.')[0], { kind: 'module', module: full.split('.')[0] });
                    // `import a.b` also makes `a.b` reachable through attribute access.
                    bindings.set(full, { kind: 'module', module: full });
                }
                else if (c.type === 'aliased_import') {
                    const name = text(c.childForFieldName('name'));
                    const alias = text(c.childForFieldName('alias'));
                    modules.push(name);
                    bindings.set(alias, { kind: 'module', module: name });
                }
            }
            return false;
        }
        if (n.type === 'import_from_statement') {
            const modNode = n.childForFieldName('module_name');
            const written = text(modNode);
            const from = written.startsWith('.') ? resolveRelative(module, isPackage, written) : written;
            modules.push(from);
            for (const c of namedChildren(n)) {
                if (c === modNode)
                    continue;
                if (c.type === 'dotted_name') {
                    bindings.set(c.text, { kind: 'member', module: from, name: c.text });
                }
                else if (c.type === 'aliased_import') {
                    const name = text(c.childForFieldName('name'));
                    bindings.set(text(c.childForFieldName('alias')), { kind: 'member', module: from, name });
                }
            }
            return false;
        }
        return undefined;
    });
    return { bindings, modules };
}
// ---------------------------------------------------------------------------
// Builder
class PyGraphBuilder {
    maxInferred;
    ctxs = [];
    byModule = new Map();
    classes = new Map(); // by decl id
    methodsByName = new Map();
    declFile = new Map();
    edges = [];
    unresolved = [];
    references = [];
    imports = [];
    loads = [];
    entries = [];
    unresolvedRegistrations = [];
    typeOnly = new Set();
    /** Django `include()` of one project urls module by another, with the including route. */
    urlMounts = [];
    siteKeys = new Set();
    edgeKeys = new Set();
    constructor(maxInferred) {
        this.maxInferred = maxInferred;
    }
    add(ctx) {
        this.ctxs.push(ctx);
        this.byModule.set(ctx.module, ctx);
        for (const d of ctx.ids.decls)
            this.declFile.set(d.id, ctx);
    }
    // -- indexes -------------------------------------------------------------
    index() {
        for (const ctx of this.ctxs) {
            for (const d of ctx.ids.decls) {
                if (d.kind === 'type' && !d.flags.includes('unstable:anonymous')) {
                    this.classes.set(d.id, { decl: d, ctx, members: new Map(), bases: [], parents: [], children: [] });
                }
            }
            for (const d of ctx.ids.decls) {
                const parentClass = d.parent ? this.classes.get(d.parent) : undefined;
                if (parentClass && !d.flags.includes('unstable:anonymous'))
                    parentClass.members.set(d.name, d);
                if (d.kind === 'method' && !d.flags.includes('unstable:anonymous')) {
                    const list = this.methodsByName.get(d.name) ?? [];
                    list.push(d);
                    this.methodsByName.set(d.name, list);
                }
            }
        }
        // Bases from the class definitions.
        for (const ctx of this.ctxs) {
            walk(ctx.root, n => {
                if (n.type !== 'class_definition')
                    return;
                const decl = this.declAt(ctx, n);
                const info = decl ? this.classes.get(decl.id) : undefined;
                const supers = n.childForFieldName('superclasses');
                if (info && supers) {
                    info.bases = namedChildren(supers).filter(c => c.type === 'identifier' || c.type === 'attribute').map(c => c.text);
                }
            });
        }
        for (const ctx of this.ctxs) {
            for (const st of namedChildren(ctx.root)) {
                if (st.type !== 'expression_statement')
                    continue;
                const a = namedChildren(st)[0];
                const left = a?.type === 'assignment' ? a.childForFieldName('left') : null;
                const right = a?.childForFieldName('right');
                if (left?.type !== 'identifier' || !right)
                    continue;
                const callee = (right.type === 'call' ? text(right.childForFieldName('function')) : right.text).replace(/\s+/g, '');
                if (/^[A-Za-z_][\w.]*$/.test(callee) && !this.resolveName(ctx, callee) && this.isExternal(ctx, callee))
                    ctx.external.add(left.text);
            }
        }
        for (const info of this.classes.values()) {
            for (const b of info.bases) {
                const target = this.resolveName(info.ctx, b);
                const parent = target ? this.classes.get(target.id) : undefined;
                if (parent) {
                    info.parents.push(parent);
                    parent.children.push(info);
                    // Defining a class evaluates its bases.
                    this.loads.push({ from: info.decl.id, to: parent.decl.id });
                }
            }
        }
        for (const ctx of this.ctxs) {
            if (!URLS_FILE.test(ctx.path))
                continue;
            djangoPatterns(ctx.root, '', p => {
                const child = p.include ? this.includedModule(ctx, p.include) : null;
                if (child && child !== ctx.module)
                    this.urlMounts.push({ parent: ctx.module, child, prefix: p.route });
            });
        }
    }
    /** The project module an `include(...)` argument names: `'pkg.urls'`, or a module bound by an import. */
    includedModule(ctx, arg) {
        const s = stringValue(arg);
        if (s !== null)
            return this.byModule.has(s) ? s : null;
        const b = ctx.imports.get(arg.text.replace(/\s+/g, ''));
        if (!b)
            return null;
        const m = b.kind === 'module' ? b.module : `${b.module}.${b.name}`;
        return this.byModule.has(m) ? m : null;
    }
    /** Every chain of `include()` prefixes from a root urls module down to `module`, outermost first. */
    urlMountChains(module, seen = new Set()) {
        const parents = this.urlMounts.filter(m => m.child === module);
        if (parents.length === 0 || seen.has(module))
            return [[]];
        const next = new Set(seen).add(module);
        const out = [];
        for (const m of parents) {
            for (const chain of this.urlMountChains(m.parent, next)) {
                out.push([...chain, m.prefix]);
                if (out.length >= MAX_URL_MOUNT_CHAINS)
                    return out;
            }
        }
        return out;
    }
    /** The declaration a definition node (or its decorated wrapper) declares. */
    declAt(ctx, def) {
        const holder = def.parent?.type === 'decorated_definition' ? def.parent : def;
        return ctx.byLine.get(posKey(holder.startPosition.row + 1, holder.startPosition.column));
    }
    /** Resolve a dotted name as written in a file to a project declaration. */
    resolveName(ctx, written) {
        const parts = written.split('.');
        // Local top-level name.
        const local = ctx.top.get(parts[0]);
        if (local && parts.length === 1)
            return local;
        if (local && local.kind === 'type')
            return this.member(this.classes.get(local.id), parts.slice(1));
        // Imported.
        for (let i = parts.length; i >= 1; i--) {
            const head = parts.slice(0, i).join('.');
            const b = ctx.imports.get(head);
            if (!b)
                continue;
            const rest = parts.slice(i);
            if (b.kind === 'module')
                return this.inModule(b.module, rest);
            const target = this.byModule.get(b.module);
            if (target) {
                const d = target.top.get(b.name);
                if (d)
                    return rest.length === 0 ? d : d.kind === 'type' ? this.member(this.classes.get(d.id), rest) : null;
            }
            // `from pkg import submodule`
            return this.inModule(`${b.module}.${b.name}`, rest);
        }
        return null;
    }
    inModule(module, rest) {
        // Longest module prefix.
        for (let i = rest.length; i >= 0; i--) {
            const m = [module, ...rest.slice(0, i)].join('.');
            const ctx = this.byModule.get(m);
            if (!ctx)
                continue;
            const tail = rest.slice(i);
            if (tail.length === 0)
                return ctx.ids.decls[0] ?? null;
            const d = ctx.top.get(tail[0]);
            if (!d)
                return null;
            if (tail.length === 1)
                return d;
            return d.kind === 'type' ? this.member(this.classes.get(d.id), tail.slice(1)) : null;
        }
        return null;
    }
    /** A member of a class, looking through project bases. */
    member(info, path) {
        if (!info || path.length !== 1)
            return null;
        const seen = new Set();
        const queue = [info];
        while (queue.length > 0) {
            const c = queue.shift();
            if (seen.has(c.decl.id))
                continue;
            seen.add(c.decl.id);
            const m = c.members.get(path[0]);
            if (m)
                return m;
            queue.push(...c.parents);
        }
        return null;
    }
    isExternal(ctx, written) {
        const head = written.split('.')[0];
        const b = ctx.imports.get(head);
        if (!b)
            return false;
        return !this.byModule.has(b.module) && ![...this.byModule.keys()].some(m => m.startsWith(b.module + '.') || b.module.startsWith(m + '.'));
    }
    // -- recording -----------------------------------------------------------
    site(ctx, n) {
        return { file: ctx.path, line: n.startPosition.row + 1, col: n.startPosition.column };
    }
    edge(from, to, tier, methodName, site, evidence, via) {
        if (from.id === to.id && tier !== 'exact')
            return;
        const key = `${from.id}>${to.id}@${site.file}:${site.line}:${site.col}`;
        if (this.edgeKeys.has(key))
            return;
        this.edgeKeys.add(key);
        this.siteKeys.add(`${site.file}:${site.line}:${site.col}:${methodName}`);
        const e = { from: from.id, to: to.id, tier, methodName, site, evidence };
        if (via)
            e.via = via;
        this.edges.push(e);
    }
    unresolvedSite(from, methodName, site, reason, evidence) {
        this.siteKeys.add(`${site.file}:${site.line}:${site.col}:${methodName}`);
        this.unresolved.push({ from: from.id, methodName, site, reason, evidence });
    }
    get sites() {
        return this.siteKeys.size;
    }
    entry(e) {
        if (this.entries.some(x => x.id === e.id && x.kind === e.kind && x.method === e.method && x.path === e.path))
            return;
        this.entries.push(e);
    }
    // -- calls ---------------------------------------------------------------
    /** The enclosing declaration of a node: the innermost decl whose range holds it. */
    enclosing(ctx, n) {
        return ctx.locate(n.startPosition.row + 1, n.startPosition.column) ?? ctx.ids.decls[0];
    }
    /** The class whose method encloses `from`. */
    classOf(from) {
        let d = from;
        const ctx = this.declFile.get(from.id);
        while (d) {
            const c = this.classes.get(d.id);
            if (c)
                return c;
            d = d.parent ? ctx?.ids.decls.find(x => x.id === d.parent) : undefined;
        }
        return undefined;
    }
    overrides(info, name) {
        const out = [];
        const queue = [...info.children];
        const seen = new Set();
        while (queue.length > 0) {
            const c = queue.shift();
            if (seen.has(c.decl.id))
                continue;
            seen.add(c.decl.id);
            const m = c.members.get(name);
            if (m)
                out.push(m);
            queue.push(...c.children);
        }
        return out;
    }
    callTarget(ctx, from, call, isDecorator) {
        const fn = call.type === 'call' ? call.childForFieldName('function') : call;
        if (!fn)
            return;
        const site = this.site(ctx, fn);
        if (fn.type === 'identifier') {
            const name = fn.text;
            if (DYNAMIC_CALLS.has(name)) {
                this.unresolvedSite(from, `<${name}>`, site, 'dynamic', `${name}(): runtime-determined target`);
                return;
            }
            const d = this.resolveName(ctx, name);
            if (d) {
                this.callDecl(from, d, name, site, isDecorator ? 'decorator' : 'name bound in the module or imported');
                return;
            }
            if (this.isExternal(ctx, name))
                this.unresolvedSite(from, name, site, 'external', `${name}: imported from outside the project`);
            // Builtins and locals (parameters, nested scopes) are not project calls.
            return;
        }
        if (fn.type === 'attribute') {
            const obj = fn.childForFieldName('object');
            const attr = text(fn.childForFieldName('attribute'));
            if (!obj || !attr)
                return;
            // super().m
            if (obj.type === 'call' && text(obj.childForFieldName('function')) === 'super') {
                const cls = this.classOf(from);
                const target = cls ? cls.parents.map(p => this.member(p, [attr])).find(Boolean) : null;
                if (target)
                    this.edge(from, target, 'exact', attr, site, 'super() member');
                else
                    this.unresolvedSite(from, attr, site, cls && cls.bases.length > cls.parents.length ? 'external' : 'unknown', 'super() member not in the project');
                return;
            }
            // self.m / cls.m inside a class
            if (obj.type === 'identifier' && (obj.text === 'self' || obj.text === 'cls')) {
                const cls = this.classOf(from);
                if (cls) {
                    const own = this.member(cls, [attr]);
                    if (own && own.kind !== 'field') {
                        this.edge(from, own, 'exact', attr, site, `${obj.text}.${attr} on ${cls.decl.name}`);
                        for (const o of this.overrides(cls, attr)) {
                            if (o.id !== own.id)
                                this.edge(from, o, 'polymorphic', attr, site, `override in a subclass of ${cls.decl.name}`, own.id);
                        }
                        return;
                    }
                    if (own)
                        return; // a field read through a call: a stored callable
                    const subs = this.overrides(cls, attr);
                    for (const o of subs)
                        this.edge(from, o, 'polymorphic', attr, site, `defined only in subclasses of ${cls.decl.name}`);
                    if (subs.length > 0)
                        return;
                    if (cls.bases.length > cls.parents.length) {
                        this.unresolvedSite(from, attr, site, 'external', `${obj.text}.${attr}: inherited from a base outside the project`);
                        return;
                    }
                }
            }
            // A receiver bound to an object from outside the project.
            const root = fn.text.split('.')[0];
            if (ctx.external.has(root)) {
                this.unresolvedSite(from, attr, site, 'external', `${root}.${attr}: ${root} comes from outside the project`);
                return;
            }
            // Dotted name: module.f, Class.m, alias.sub.f
            const dotted = fn.text.replace(/\s+/g, '');
            if (/^[A-Za-z_][\w.]*$/.test(dotted)) {
                const d = this.resolveName(ctx, dotted);
                if (d) {
                    this.callDecl(from, d, attr, site, isDecorator ? 'decorator' : 'dotted name through a module or class');
                    return;
                }
                if (this.isExternal(ctx, dotted)) {
                    this.unresolvedSite(from, attr, site, 'external', `${dotted}: imported from outside the project`);
                    return;
                }
            }
            // Receiver of unknown type: every project method of that name.
            const candidates = (this.methodsByName.get(attr) ?? []).filter(m => !DUNDER.test(m.name) || attr === m.name);
            if (candidates.length === 0) {
                this.unresolvedSite(from, attr, site, 'external', `.${attr}(): no project method of that name`);
                return;
            }
            if (candidates.length > this.maxInferred) {
                this.unresolvedSite(from, attr, site, 'unknown', `.${attr}(): ${candidates.length} project methods of that name`);
                return;
            }
            for (const m of candidates)
                this.edge(from, m, 'inferred', attr, site, `.${attr}() on a receiver of unknown type`);
        }
    }
    /** A call that resolved to `d`: a class runs its `__init__`. */
    callDecl(from, d, name, site, evidence) {
        if (d.kind === 'module')
            return;
        this.edge(from, d, 'exact', name, site, evidence);
        if (d.kind === 'type') {
            const init = this.member(this.classes.get(d.id), ['__init__']);
            if (init)
                this.edge(from, init, 'exact', '__init__', site, `${d.name}() runs __init__`);
            const nw = this.member(this.classes.get(d.id), ['__new__']);
            if (nw)
                this.edge(from, nw, 'exact', '__new__', site, `${d.name}() runs __new__`);
        }
    }
    /** Walk calls and value references in a file. */
    calls(ctx) {
        walk(ctx.root, n => {
            if (n.type === 'decorator') {
                // A decorator runs where the definition is evaluated: in the enclosing scope.
                const holder = n.parent;
                const def = holder?.childForFieldName('definition');
                const decl = def ? this.declAt(ctx, def) : undefined;
                const scope = decl?.parent ? ctx.ids.decls.find(d => d.id === decl.parent) ?? ctx.ids.decls[0] : ctx.ids.decls[0];
                const expr = namedChildren(n)[0];
                if (expr) {
                    const target = expr.type === 'call' ? expr : expr;
                    this.callTarget(ctx, scope, target, true);
                    if (expr.type === 'call') {
                        const args = expr.childForFieldName('arguments');
                        if (args)
                            walk(args, m => this.visitExpr(ctx, scope, m));
                    }
                }
                return false;
            }
            return this.visitExpr(ctx, this.enclosing(ctx, n), n);
        });
    }
    visitExpr(ctx, from, n) {
        if (n.type === 'call') {
            this.callTarget(ctx, this.enclosing(ctx, n), n, false);
            // Walk the receiver and arguments, not the function name itself.
            const fn = n.childForFieldName('function');
            if (fn?.type === 'attribute') {
                const obj = fn.childForFieldName('object');
                if (obj)
                    walk(obj, m => this.visitExpr(ctx, from, m));
            }
            else if (fn && fn.type !== 'identifier') {
                // `getattr(o, n)()`, `handlers[k]()`: the callee is itself computed.
                walk(fn, m => this.visitExpr(ctx, from, m));
            }
            const args = n.childForFieldName('arguments');
            if (args)
                walk(args, m => this.visitExpr(ctx, this.enclosing(ctx, m), m));
            return false;
        }
        if (n.type === 'identifier' || n.type === 'attribute') {
            const parent = n.parent;
            // Skip definitions' own names, parameters, import lists and assignment targets.
            if (!parent || ['function_definition', 'class_definition', 'parameters', 'default_parameter', 'typed_parameter', 'keyword_argument_name', 'dotted_name', 'aliased_import', 'import_statement', 'import_from_statement'].includes(parent.type)) {
                return n.type === 'attribute' ? false : undefined;
            }
            if (parent.type === 'keyword_argument' && parent.childForFieldName('name') === n)
                return undefined;
            if (parent.type === 'argument_list' && parent.parent?.type === 'class_definition')
                return n.type === 'attribute' ? false : undefined;
            if (parent.type === 'assignment' && parent.childForFieldName('left') === n)
                return n.type === 'attribute' ? false : undefined;
            if (parent.type === 'attribute' && parent.childForFieldName('attribute') === n)
                return undefined;
            const written = n.text.replace(/\s+/g, '');
            if (!/^[A-Za-z_][\w.]*$/.test(written))
                return undefined;
            let d = this.resolveName(ctx, written);
            const selfRef = /^(self|cls)\.([A-Za-z_]\w*)$/.exec(written);
            if (!d && selfRef)
                d = this.member(this.classOf(this.enclosing(ctx, n)), [selfRef[2]]);
            if (d && (d.kind === 'function' || d.kind === 'method' || d.kind === 'type')) {
                const enc = this.enclosing(ctx, n);
                if (enc.id !== d.id)
                    this.references.push({ from: enc.id, to: d.id, site: this.site(ctx, n) });
            }
            return n.type === 'attribute' ? false : undefined;
        }
        return undefined;
    }
    // -- imports and loads ---------------------------------------------------
    importsAndLoads(ctx, modules) {
        const self = ctx.ids.decls[0];
        const seen = new Set();
        for (const m of modules) {
            // `import a.b.c` loads a, a.b and a.b.c.
            const parts = m.split('.');
            for (let i = 1; i <= parts.length; i++) {
                const target = this.byModule.get(parts.slice(0, i).join('.'));
                if (!target || target === ctx || seen.has(target.module))
                    continue;
                seen.add(target.module);
                this.imports.push({ from: self.id, to: target.ids.decls[0].id });
            }
        }
        for (const info of this.classes.values()) {
            if (info.ctx !== ctx)
                continue;
            for (const m of info.members.values()) {
                if (m.kind === 'method' && DUNDER.test(m.name) && m.name !== '__init__' && m.name !== '__new__') {
                    this.loads.push({ from: info.decl.id, to: m.id });
                }
            }
        }
    }
    // -- entries -------------------------------------------------------------
    /** Module-level names assigned from a call to one of `factories` (e.g. `app = Flask(__name__)`). */
    factoryVars(ctx, factories) {
        const out = new Map();
        for (const s of namedChildren(ctx.root)) {
            if (s.type !== 'expression_statement')
                continue;
            const a = namedChildren(s)[0];
            if (a?.type !== 'assignment')
                continue;
            const left = a.childForFieldName('left');
            const right = a.childForFieldName('right');
            if (left?.type !== 'identifier' || right?.type !== 'call')
                continue;
            const callee = text(right.childForFieldName('function'));
            const short = callee.split('.').pop() ?? callee;
            const framework = factories[short];
            if (!framework)
                continue;
            const b = ctx.imports.get(callee.split('.')[0]);
            const fromPkg = b ? (b.kind === 'module' ? b.module : b.module).split('.')[0] : '';
            const certainty = fromPkg === framework ? 'declared' : 'inferred';
            let prefix = '';
            for (const arg of namedChildren(right.childForFieldName('arguments') ?? right)) {
                if (arg.type === 'keyword_argument' && ['url_prefix', 'prefix'].includes(text(arg.childForFieldName('name')))) {
                    prefix = stringValue(arg.childForFieldName('value')) ?? '';
                }
            }
            out.set(left.text, { framework, prefix, certainty });
        }
        return out;
    }
    entriesOf(ctx, options) {
        const module = ctx.ids.decls[0];
        const isTestFile = TEST_FILE.test(ctx.path);
        const apps = this.factoryVars(ctx, { Flask: 'flask', Blueprint: 'flask', FastAPI: 'fastapi', APIRouter: 'fastapi', Celery: 'celery' });
        // Decorated definitions.
        walk(ctx.root, n => {
            if (n.type !== 'decorated_definition')
                return;
            const def = n.childForFieldName('definition');
            const decl = def ? this.declAt(ctx, def) : undefined;
            if (!def || !decl)
                return;
            const line = n.startPosition.row + 1;
            for (const dec of namedChildren(n).filter(c => c.type === 'decorator')) {
                const expr = namedChildren(dec)[0];
                if (!expr)
                    continue;
                const call = expr.type === 'call' ? expr : null;
                const callee = text(call ? call.childForFieldName('function') : expr).replace(/\s+/g, '');
                const args = call ? namedChildren(call.childForFieldName('arguments') ?? call) : [];
                const recv = callee.includes('.') ? callee.slice(0, callee.lastIndexOf('.')) : '';
                const verb = callee.split('.').pop() ?? '';
                const app = apps.get(recv);
                // Flask / FastAPI routes
                if ((verb === 'route' || HTTP_VERBS.includes(verb) || verb === 'api_route' || verb === 'websocket') && recv) {
                    const path = stringValue(args.find(a => a.type === 'string')) ?? stringValue(args.find(a => a.type === 'keyword_argument' && text(a.childForFieldName('name')) === 'path')?.childForFieldName('value'));
                    if (path === null || path === undefined)
                        continue;
                    const certainty = app?.certainty ?? 'inferred';
                    const framework = app?.framework ?? (verb === 'route' ? 'flask' : 'fastapi');
                    let methods;
                    if (verb === 'route' || verb === 'api_route') {
                        const m = args.find(a => a.type === 'keyword_argument' && text(a.childForFieldName('name')) === 'methods');
                        const list = m?.childForFieldName('value');
                        methods = list ? namedChildren(list).map(x => (stringValue(x) ?? '').toUpperCase()).filter(Boolean) : [];
                        if (methods.length === 0)
                            methods = [verb === 'route' ? 'GET' : 'ANY'];
                    }
                    else
                        methods = [verb === 'websocket' ? 'WS' : verb.toUpperCase()];
                    const prefix = app?.prefix ?? '';
                    for (const method of methods) {
                        const e = { id: decl.id, kind: 'route', certainty, framework, method, path: joinRoutePath([prefix, path]), surface: 'api', file: ctx.path, line, evidence: `@${callee}(${JSON.stringify(path)})` };
                        if (prefix) {
                            e.registeredPath = path;
                            e.mounts = [prefix];
                        }
                        this.entry(e);
                    }
                    continue;
                }
                // FastAPI / Flask lifecycle hooks
                if (recv && ['on_event', 'middleware', 'exception_handler', 'before_request', 'after_request', 'errorhandler', 'teardown_request', 'teardown_appcontext', 'context_processor', 'before_app_request'].includes(verb)) {
                    this.entry({ id: decl.id, kind: 'lifecycle', certainty: app?.certainty ?? 'inferred', framework: app?.framework, file: ctx.path, line, evidence: `@${callee}` });
                    continue;
                }
                // click
                if (['command', 'group'].includes(verb) && (recv === 'click' || recv !== '')) {
                    const b = ctx.imports.get('click');
                    const declared = recv === 'click' ? (b ? 'declared' : 'inferred') : 'inferred';
                    this.entry({ id: decl.id, kind: 'main', certainty: declared, framework: 'click', file: ctx.path, line, evidence: `@${callee}` });
                    continue;
                }
                // Celery tasks
                if (verb === 'task' || callee === 'shared_task' || callee === 'celery.shared_task') {
                    this.entry({ id: decl.id, kind: 'listener', certainty: app?.framework === 'celery' || callee.endsWith('shared_task') ? 'declared' : 'inferred', framework: 'celery', file: ctx.path, line, evidence: `@${callee}` });
                    continue;
                }
                // pytest fixtures
                if (callee === 'pytest.fixture' || callee === 'fixture') {
                    this.entry({ id: decl.id, kind: 'test', certainty: 'declared', framework: 'pytest', file: ctx.path, line, evidence: `@${callee}` });
                    continue;
                }
                // typing.overload stubs
                if (callee === 'overload' || callee === 'typing.overload')
                    this.typeOnly.add(decl.id);
            }
            return undefined;
        });
        // `if __name__ == "__main__":` — the module is a program.
        for (const s of namedChildren(ctx.root)) {
            if (s.type !== 'if_statement')
                continue;
            const cond = s.childForFieldName('condition')?.text.replace(/\s+/g, '').replace(/'/g, '"') ?? '';
            if (cond === '__name__=="__main__"' || cond === '"__main__"==__name__') {
                this.entry({ id: module.id, kind: 'main', certainty: 'conventional', file: ctx.path, line: s.startPosition.row + 1, evidence: 'if __name__ == "__main__"' });
            }
        }
        if ((options.mainFiles ?? []).includes(ctx.path) || /(^|\/)__main__\.py$/.test(ctx.path)) {
            this.entry({ id: module.id, kind: 'main', certainty: 'conventional', file: ctx.path, line: 1, evidence: 'program file' });
        }
        // Classes: tests, Django management commands and class-based views, Protocols.
        for (const info of this.classes.values()) {
            if (info.ctx !== ctx)
                continue;
            const bases = new Set(info.bases.map(b => b.split('.').pop() ?? b));
            const allBases = this.allBaseNames(info);
            if (bases.has('Protocol')) {
                this.typeOnly.add(info.decl.id);
                for (const m of info.members.values())
                    this.typeOnly.add(m.id);
            }
            const isTestCase = [...allBases].some(b => TEST_CASE_BASES.has(b));
            const isPytestClass = isTestFile && /^Test/.test(info.decl.name);
            if (isTestCase || isPytestClass) {
                for (const m of info.members.values()) {
                    if (m.kind === 'method' && (/^test/.test(m.name) || TEST_LIFECYCLE.has(m.name))) {
                        this.entry({ id: m.id, kind: 'test', certainty: isTestCase ? 'declared' : 'conventional', framework: isTestCase ? 'unittest' : 'pytest', file: ctx.path, line: m.start_line, evidence: `${info.decl.name}.${m.name}` });
                    }
                }
            }
            if (allBases.has('BaseCommand') && /(^|\/)management\/commands\/[^/]+\.py$/.test(ctx.path)) {
                const handle = info.members.get('handle');
                this.entry({ id: info.decl.id, kind: 'reflection', certainty: 'declared', framework: 'django', file: ctx.path, line: info.decl.start_line, evidence: 'management command class' });
                this.entry({ id: (handle ?? info.decl).id, kind: 'main', certainty: 'declared', framework: 'django', file: ctx.path, line: (handle ?? info.decl).start_line, evidence: 'management command' });
                const args = info.members.get('add_arguments');
                if (args)
                    this.entry({ id: args.id, kind: 'lifecycle', certainty: 'declared', framework: 'django', file: ctx.path, line: args.start_line, evidence: 'management command add_arguments' });
            }
        }
        // pytest functions in test files.
        if (isTestFile) {
            this.entry({ id: module.id, kind: 'test', certainty: 'conventional', framework: 'pytest', file: ctx.path, line: 1, evidence: 'test file' });
            for (const d of ctx.top.values()) {
                if (d.kind === 'function' && /^test/.test(d.name)) {
                    this.entry({ id: d.id, kind: 'test', certainty: 'conventional', framework: 'pytest', file: ctx.path, line: d.start_line, evidence: `test function ${d.name}` });
                }
            }
        }
        // Django urls.py, and the modules Django loads by convention.
        if (URLS_FILE.test(ctx.path))
            this.djangoUrls(ctx);
        const usesDjango = [...ctx.imports.values()].some(b => b.module === 'django' || b.module.startsWith('django.'));
        const conventional = /(^|\/)(urls|admin|apps|models|signals|settings|wsgi|asgi|tasks)\.py$/.exec(ctx.path);
        if (usesDjango && conventional) {
            this.entry({ id: module.id, kind: 'reflection', certainty: 'conventional', framework: 'django', file: ctx.path, line: 1, evidence: `${conventional[2]}.py loaded by Django` });
        }
        // .pyi stubs are type-only.
        if (ctx.path.endsWith('.pyi'))
            for (const d of ctx.ids.decls.slice(1))
                this.typeOnly.add(d.id);
    }
    allBaseNames(info) {
        const out = new Set();
        const queue = [info];
        const seen = new Set();
        while (queue.length > 0) {
            const c = queue.shift();
            if (seen.has(c.decl.id))
                continue;
            seen.add(c.decl.id);
            for (const b of c.bases) {
                out.add(b);
                out.add(b.split('.').pop() ?? b);
            }
            queue.push(...c.parents);
        }
        return out;
    }
    djangoUrls(ctx) {
        const chains = this.urlMountChains(ctx.module);
        djangoPatterns(ctx.root, '', p => {
            if (p.include)
                return; // another urls module: its routes carry this prefix (see urlMounts)
            const { callee, view } = p;
            const site = this.site(ctx, p.call);
            let target = view;
            let cbv = false;
            let actions = null;
            if (view.type === 'call') {
                const fn = view.childForFieldName('function');
                if (fn?.type === 'attribute' && text(fn.childForFieldName('attribute')) === 'as_view') {
                    target = fn.childForFieldName('object') ?? view;
                    cbv = true;
                    actions = asViewActions(view);
                }
            }
            const written = target.text.replace(/\s+/g, '');
            const evidence = `${callee}(${JSON.stringify(p.written)}, ${written})`;
            const d = /^[A-Za-z_][\w.]*$/.test(written) ? this.resolveName(ctx, written) : null;
            if (!d) {
                this.unresolvedRegistrations.push({ site, reason: 'handler-unresolved', evidence });
                return;
            }
            const route = (id, methods, ev) => {
                for (const chain of chains) {
                    const mounts = chain.filter(x => x !== '').map(x => '/' + x);
                    const path = '/' + chain.join('') + p.route;
                    for (const method of methods) {
                        const e = { id, kind: 'route', certainty: 'declared', framework: 'django', method, path, surface: 'api', file: ctx.path, line: site.line, evidence: ev };
                        if (mounts.length > 0) {
                            e.registeredPath = '/' + p.route;
                            e.mounts = mounts;
                        }
                        this.entry(e);
                    }
                }
            };
            const info = this.classes.get(d.id);
            // The map binds its verbs to its actions; a verb it leaves out still dispatches to the class's own method of that name.
            const mapped = actions ? new Set([...actions.values()].flat()) : null;
            const unmapped = mapped && info ? this.classMethodNames(info).filter(n => HTTP_VERBS.includes(n) && !mapped.has(n.toUpperCase())) : [];
            const wired = mapped ? [...new Set([...mapped, ...unmapped.map(n => n.toUpperCase())])] : null;
            const viewSet = info ? [...this.allBaseNames(info)].some(b => DRF_VIEWSET_BASES.has(b)) : false;
            /** The verbs that reach a view method: the `as_view({...})` map's when given; any on a ViewSet without one. */
            const methodVerbs = (name) => {
                if (actions && wired) {
                    const own = actions.get(name);
                    if (own)
                        return own;
                    const hooked = DRF_HOOK_ACTIONS[name];
                    if (hooked)
                        return [...new Set(hooked.flatMap(a => actions.get(a) ?? []))];
                    if (unmapped.includes(name))
                        return [name.toUpperCase()];
                    if (HTTP_VERBS.includes(name) || name in DRF_ACTION_VERBS)
                        return []; // not wired by the map
                    return wired; // dispatch, get_queryset, …: every wired verb runs them
                }
                if (viewSet)
                    return ['ANY'];
                return HTTP_VERBS.includes(name) ? [name.toUpperCase()] : DRF_ACTION_VERBS[name] ?? ['ANY'];
            };
            route(d.id, wired ?? (info ? this.drfGenericVerbs(info) : this.apiViewVerbs(d) ?? ['ANY']), evidence);
            if (cbv || d.kind === 'type') {
                const seen = new Set();
                const queue = info ? [info] : [];
                while (queue.length > 0) {
                    const c = queue.shift();
                    if (seen.has(c.decl.id))
                        continue;
                    seen.add(c.decl.id);
                    for (const m of c.members.values()) {
                        if (m.kind === 'method' && (DJANGO_CBV_METHODS.has(m.name) || actions?.has(m.name))) {
                            route(m.id, methodVerbs(m.name), `${written}.as_view() → ${m.name}`);
                        }
                    }
                    queue.push(...c.parents);
                }
            }
        });
    }
    /** The method names a class defines, its own and its project bases'. */
    classMethodNames(info) {
        const out = new Set();
        const queue = [info];
        const seen = new Set();
        while (queue.length > 0) {
            const c = queue.shift();
            if (seen.has(c.decl.id))
                continue;
            seen.add(c.decl.id);
            for (const m of c.members.values())
                if (m.kind === 'method')
                    out.add(m.name);
            queue.push(...c.parents);
        }
        return [...out];
    }
    /** The verbs a class view serves: those of its DRF generic bases, else any. */
    drfGenericVerbs(info) {
        const verbs = new Set();
        for (const b of this.allBaseNames(info))
            for (const v of DRF_GENERIC_VERBS[b] ?? [])
                verbs.add(v);
        return verbs.size > 0 ? [...verbs] : ['ANY'];
    }
    /** The verbs of a function view's `@api_view([...])` (DRF defaults to GET); null without one. */
    apiViewVerbs(d) {
        const ctx = this.declFile.get(d.id);
        if (!ctx || d.kind !== 'function')
            return null;
        let out = null;
        walk(ctx.root, n => {
            if (out)
                return false;
            if (n.type !== 'decorated_definition')
                return;
            const def = n.childForFieldName('definition');
            if (!def || this.declAt(ctx, def)?.id !== d.id)
                return;
            for (const dec of namedChildren(n).filter(c => c.type === 'decorator')) {
                const expr = namedChildren(dec)[0];
                const call = expr?.type === 'call' ? expr : null;
                const callee = text(call ? call.childForFieldName('function') : expr).replace(/\s+/g, '');
                if ((callee.split('.').pop() ?? '') !== 'api_view')
                    continue;
                const args = call ? namedChildren(call.childForFieldName('arguments') ?? call) : [];
                const kw = args.find(a => a.type === 'keyword_argument' && text(a.childForFieldName('name')) === 'http_method_names');
                const list = kw ? kw.childForFieldName('value') : args.find(a => a.type === 'list' || a.type === 'tuple');
                const verbs = list ? namedChildren(list).map(x => (stringValue(x) ?? '').toUpperCase()).filter(Boolean) : [];
                out = verbs.length > 0 ? verbs : ['GET'];
            }
            return false;
        });
        return out;
    }
    consoleScripts(scripts) {
        for (const s of scripts) {
            const [mod, fn] = s.split(':');
            const ctx = mod ? this.byModule.get(mod.trim()) : undefined;
            const d = ctx && fn ? ctx.top.get(fn.trim()) : ctx?.ids.decls[0];
            if (!ctx || !d) {
                this.unresolvedRegistrations.push({ site: { file: '', line: 0, col: 0 }, reason: 'manifest-unresolved', evidence: `console script ${s}` });
                continue;
            }
            this.entry({ id: d.id, kind: 'main', certainty: 'declared', framework: 'console_scripts', file: ctx.path, line: d.start_line, evidence: `console script ${s}` });
        }
    }
}
/**
 * Build the Python graph facts for a set of files. Each file is parsed once;
 * nothing is read from disk.
 */
export async function buildPythonGraph(files, options = {}) {
    const b = new PyGraphBuilder(options.maxInferred ?? 16);
    const trees = [];
    const partial = [];
    const sorted = [...files].sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
    try {
        for (const f of sorted) {
            const tree = await parse(f.code, 'python');
            const module = f.module ?? pythonModuleName(f.path);
            const ids = derivePythonIds(tree, f.path, { module });
            if (ids.partial)
                partial.push(f.path);
            const isPackage = /(^|\/)__init__\.pyi?$/.test(f.path);
            const { bindings, modules } = importsOf(tree.rootNode, module, isPackage);
            const top = new Map();
            const moduleDecl = ids.decls[0];
            for (const d of ids.decls)
                if (d.parent === moduleDecl?.id && !d.flags.includes('unstable:anonymous'))
                    top.set(d.name, d);
            const byLine = new Map();
            for (const d of ids.decls)
                byLine.set(posKey(d.start_line, d.start_column), d);
            const ctx = { path: f.path, module, ids, root: tree.rootNode, top, imports: bindings, external: new Set(), locate: declLocator(ids), byLine };
            b.add(ctx);
            trees.push({ tree, modules, ctx });
        }
        b.index();
        for (const t of trees) {
            b.calls(t.ctx);
            b.importsAndLoads(t.ctx, t.modules);
            b.entriesOf(t.ctx, options);
        }
        b.consoleScripts(options.consoleScripts ?? []);
    }
    finally {
        for (const t of trees)
            disposeTree(t.tree);
    }
    return {
        scheme: PYTHON_GRAPH_SCHEME,
        ids: 'ids@0.1',
        files: trees.map(t => t.ctx.ids),
        edges: b.edges,
        unresolved: b.unresolved,
        references: b.references,
        imports: b.imports,
        loads: b.loads,
        entryScheme: 'entry-index@0.1',
        entries: b.entries,
        unresolvedRegistrations: b.unresolvedRegistrations,
        partial,
        typeOnly: [...b.typeOnly],
        sites: b.sites,
    };
}
//# sourceMappingURL=python-graph.js.map