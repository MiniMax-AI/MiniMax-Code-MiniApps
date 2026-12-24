import { lineOf, literalString, nodesWithin, allNodes } from './syntax.js';
import { DYNAMIC, OWN, clientUrl, isOwnUrlText, stripOrigin } from './paths.js';
import { contextAfter, escapeFromBody, knownEscape } from './html-context.js';
import { resolveModule } from './modules.js';
const FUNCTION_TYPES = new Set(['arrow_function', 'function_expression', 'function', 'function_declaration', 'method_definition', 'generator_function', 'generator_function_declaration']);
const SCOPE_TYPES = new Set([...FUNCTION_TYPES, 'program', 'class_body']);
const WRAPPERS = new Set(['await_expression', 'parenthesized_expression', 'as_expression', 'non_null_expression', 'satisfies_expression', 'type_assertion']);
const HTTP_VERBS = new Set(['get', 'post', 'put', 'delete', 'patch', 'head', 'options', 'request', 'jsonp']);
const SAME_VALUE_METHODS = new Set([
    'filter', 'find', 'findLast', 'slice', 'sort', 'reverse', 'concat', 'at', 'flat', 'join', 'toString', 'trim',
    'trimStart', 'trimEnd', 'toUpperCase', 'toLowerCase', 'substring', 'substr', 'padStart', 'padEnd', 'catch',
    'finally', 'toPromise', 'valueOf', 'values', 'toSorted', 'toReversed', 'normalize',
]);
const ELEMENT_CALLBACKS = new Set(['map', 'flatMap', 'forEach', 'filter', 'find', 'findLast', 'some', 'every', 'findIndex']);
const TRUST_BYPASS = /^bypassSecurityTrust(?:Html|Script|Url|ResourceUrl)$/;
const MAX_STEPS = 8;
const MAX_WORK = 4000;
/** The page's own location: its origin parts (no path), or a URL that includes its path. */
const PAGE_LOCATION = /^(?:(?:window|self|globalThis|document)\.)?location(?:\.(origin|protocol|host|hostname|port|pathname|href))?$/;
const PAGE_URL = /^document\.(?:baseURI|URL|documentURI)$/;
/** A build-time setting: `process.env.API_URL`, `import.meta.env.VITE_API_URL`. */
const BUILD_SETTING = /^(?:process\.env|import\.meta\.env)(?:\.[\w$]+|\[['"][^'"]+['"]\])$/;
/** String methods that keep a page-location value one: `location.pathname.replace(/\/[^/]*$/, '')`. */
const PATH_TEXT_METHODS = new Set(['replace', 'replaceAll', 'substring', 'substr', 'slice', 'split', 'join', 'trim', 'trimEnd', 'toString']);
/** An Angular environment module, which the Angular CLI replaces per build configuration. */
const ENVIRONMENT_MODULE = /(?:^|\/)environments\/environment(?:\.[\w-]+)?\.[cm]?[jt]s$/;
function hopOf(unit, n, method, variable = '') {
    const line = lineOf(n, unit.lineOffset);
    return { file: unit.file, method, line, code: (unit.lines[line - 1] ?? '').trim(), variable };
}
function enclosingName(n) {
    let p = n;
    while (p) {
        if (p.type === 'function_declaration' || p.type === 'method_definition')
            return p.childForFieldName('name')?.text ?? '';
        if (FUNCTION_TYPES.has(p.type) && p.parent?.type === 'variable_declarator')
            return p.parent.childForFieldName('name')?.text ?? '';
        p = p.parent;
    }
    return '';
}
function placeOf(unit, n) {
    const line = lineOf(n, unit.lineOffset);
    return { file: unit.file, line, code: (unit.lines[line - 1] ?? '').trim() };
}
/**
 * What a label's events say, for telling work items apart: the same value can
 * reach one node escaped for an attribute and escaped for element content.
 */
function eventsKey(events) {
    return events.map(e => {
        if (e.kind === 'escape')
            return `e:${e.esc.name}`;
        const c = e.ctx;
        return c.kind === 'attr' ? `a:${c.name}:${c.quote}:${c.valuePrefix}` : c.kind === 'raw' ? `r:${c.tag}` : c.kind;
    }).join('|');
}
function workKey(w) {
    return `${w.unit.file}:${w.unit.lineOffset}:${w.node.id}:${w.label.level}:${w.label.path.join('.')}:${eventsKey(w.label.events)}:${w.stack.length}`;
}
function unitKey(u) {
    return `${u.file}:${u.lineOffset}`;
}
function addStep(label, step) {
    const last = label.steps[label.steps.length - 1];
    if (last && last.file === step.file && last.line === step.line)
        return label;
    if (label.steps.length >= MAX_STEPS)
        return label;
    return { ...label, steps: [...label.steps, step] };
}
/** The part of URL text before its query or fragment. */
function pathPart(t) {
    const i = t.search(/[?#]/);
    return i >= 0 ? t.slice(0, i) : t;
}
/**
 * URL text for a value that is one of two (`a || b`, `c ? a : b`): the
 * first when both have the same path, the project's own base when both
 * reach it, and unknown otherwise.
 */
function eitherUrl(a, b) {
    if (pathPart(a) === pathPart(b))
        return a;
    if (isOwnUrlText(a) && isOwnUrlText(b))
        return OWN;
    return DYNAMIC;
}
function functionOf(n) {
    let p = n.parent;
    while (p && !FUNCTION_TYPES.has(p.type))
        p = p.parent;
    return p;
}
function nearestScope(n) {
    let p = n.parent;
    while (p && !SCOPE_TYPES.has(p.type))
        p = p.parent;
    return p;
}
export class FrontendTracer {
    units = [];
    unitByFile = new Map();
    facts = new Map();
    /** Exported axios instances per file: export name (`default` for a default export) → client. */
    axiosExports = new Map();
    escapeCache = new Map();
    callerCache = new Map();
    receiverCache = new Map();
    assignCache = new Map();
    declCache = new Map();
    identCache = new Map();
    states = new Map();
    hits = [];
    /** Lines (per file) the response of each call was bound or used on. */
    touched = new Map();
    /** Sink lines each call's response was evaluated at, clean or not. */
    sinkLines = new Map();
    /** Names of functions that return a response, whose callers were looked for. */
    wanted = new Set();
    /** Project modules a URL is read from, not loaded yet. */
    wantedModules = new Set();
    fileSet;
    loadable;
    /** Calls whose URL needs a module not loaded yet. */
    pending = [];
    /** Set while classifying a call whose URL reads a module that is not loaded. */
    missing = false;
    current = null;
    currentWork = null;
    variantCache = new Map();
    /**
     * `loadable` says whether a project file can still be added as a unit; a
     * URL or a callee that needs such a file waits for it (`wantedModules`).
     */
    constructor(projectFiles, loadable = () => false) {
        this.fileSet = projectFiles;
        this.loadable = loadable;
    }
    /** Add scripts; returns the HTTP calls found in them and in earlier calls that waited for them. */
    addUnits(units) {
        const fresh = units.filter(u => !this.facts.has(u));
        for (const u of fresh) {
            this.units.push(u);
            if (u.lineOffset === 0 && !this.unitByFile.has(u.file))
                this.unitByFile.set(u.file, u);
            this.facts.set(u, this.collectFacts(u));
        }
        for (const u of fresh)
            this.collectExports(u);
        // An instance another module exports, imported here.
        for (const u of this.units) {
            const facts = this.facts.get(u);
            for (const [local, imp] of facts.imports) {
                const client = this.axiosExports.get(imp.file)?.get(imp.imported);
                if (client)
                    facts.axios.set(local, client);
            }
        }
        for (const f of fresh)
            this.wantedModules.delete(f.file);
        const out = [];
        const retry = this.pending;
        this.pending = [];
        for (const p of retry) {
            const c = this.classifyAt(p.node, p.unit, false);
            if (c)
                out.push(c);
        }
        for (const u of fresh) {
            for (const n of this.facts.get(u).calls) {
                const c = this.classifyAt(n, u, false);
                if (c)
                    out.push(c);
            }
        }
        return out;
    }
    /** Calls still waiting for a module, read with what is loaded. */
    flushPending() {
        const out = [];
        const retry = this.pending;
        this.pending = [];
        for (const p of retry) {
            const c = this.classifyAt(p.node, p.unit, true);
            if (c)
                out.push(c);
        }
        return out;
    }
    factsOf(u) {
        return this.facts.get(u);
    }
    collectFacts(u) {
        const facts = {
            axios: new Map(), httpFields: new Set(), imports: new Map(),
            calls: [], callsByName: new Map(), typed: [], states: new Map(),
        };
        for (const n of allNodes(u.root)) {
            if (n.type === 'call_expression') {
                facts.calls.push(n);
                const f = n.childForFieldName('function');
                const name = f?.type === 'identifier' ? f.text : f?.type === 'member_expression' ? f.childForFieldName('property')?.text : undefined;
                if (name) {
                    const list = facts.callsByName.get(name);
                    if (list)
                        list.push(n);
                    else
                        facts.callsByName.set(name, [n]);
                }
            }
            else if (n.type === 'variable_declarator') {
                const name = n.childForFieldName('name');
                const value = n.childForFieldName('value');
                if (!name || !value)
                    continue;
                if (name.type === 'array_pattern' && value.type === 'call_expression'
                    && /^(?:React\.)?use(?:State|Reducer)$/.test(value.childForFieldName('function')?.text ?? '')) {
                    const [v, s] = name.namedChildren;
                    const scope = nearestScope(n);
                    if (v?.type === 'identifier' && s?.type === 'identifier' && scope) {
                        const byName = facts.states.get(scope.id) ?? new Map();
                        if (!byName.has(s.text))
                            byName.set(s.text, v);
                        facts.states.set(scope.id, byName);
                    }
                }
                if (name.type !== 'identifier')
                    continue;
                if (value.type === 'call_expression') {
                    const fn = value.childForFieldName('function')?.text ?? '';
                    if (fn === 'axios.create')
                        facts.axios.set(name.text, { create: value, unit: u });
                    if (/^(?:inject)$/.test(fn) && /HttpClient/.test(value.text))
                        facts.httpFields.add(name.text);
                    const req = /^require\(\s*['"]([^'"]+)['"]\s*\)$/.exec(value.text);
                    if (req) {
                        if (req[1] === 'axios')
                            facts.axios.set(name.text, { create: null, unit: u });
                        const target = resolveModule(u.file, req[1], this.fileSet);
                        if (target)
                            facts.imports.set(name.text, { file: target, imported: 'default' });
                    }
                }
            }
            else if (n.type === 'import_statement') {
                const spec = literalString(n.childForFieldName('source'));
                if (!spec)
                    continue;
                const target = resolveModule(u.file, spec, this.fileSet);
                const clause = n.namedChildren.find(c => c.type === 'import_clause');
                for (const c of clause?.namedChildren ?? []) {
                    if (c.type === 'identifier') {
                        if (spec === 'axios')
                            facts.axios.set(c.text, { create: null, unit: u });
                        if (target)
                            facts.imports.set(c.text, { file: target, imported: 'default' });
                    }
                    else if (c.type === 'named_imports') {
                        for (const s of c.namedChildren.filter(x => x.type === 'import_specifier')) {
                            const imported = s.childForFieldName('name')?.text ?? '';
                            const local = s.childForFieldName('alias')?.text ?? imported;
                            if (target)
                                facts.imports.set(local, { file: target, imported });
                        }
                    }
                }
            }
            else if (n.type === 'required_parameter' || n.type === 'optional_parameter') {
                facts.typed.push(n);
                if (/HttpClient\b/.test(n.childForFieldName('type')?.text ?? '')) {
                    const p = n.childForFieldName('pattern');
                    if (p)
                        facts.httpFields.add(p.text);
                }
            }
            else if (n.type === 'public_field_definition') {
                facts.typed.push(n);
                if (/HttpClient\b/.test(n.text)) {
                    const p = n.childForFieldName('name');
                    if (p)
                        facts.httpFields.add(p.text);
                }
            }
        }
        return facts;
    }
    collectExports(u) {
        const facts = this.factsOf(u);
        const local = new Map();
        for (const [name, c] of facts.axios)
            if (c.create && c.unit === u)
                local.set(name, c);
        if (local.size === 0)
            return;
        const exp = new Map();
        for (const n of u.root.namedChildren) {
            if (n.type !== 'export_statement')
                continue;
            const m = /^export\s+default\s+(\w+)/.exec(n.text);
            if (m && local.has(m[1]))
                exp.set('default', local.get(m[1]));
            const decl = n.namedChildren.find(c => c.type === 'lexical_declaration' || c.type === 'variable_declaration');
            for (const d of decl?.namedChildren ?? []) {
                const nm = d.childForFieldName('name')?.text;
                if (nm && local.has(nm))
                    exp.set(nm, local.get(nm));
            }
        }
        const m = /module\.exports\s*=\s*(\w+)/.exec(u.root.text);
        if (m && local.has(m[1]))
            exp.set('default', local.get(m[1]));
        this.axiosExports.set(u.file, exp);
    }
    // -------------------------------------------------------------------------
    // URLs
    // -------------------------------------------------------------------------
    /**
     * The URL a node builds, as text with `DYNAMIC` for what cannot be read and
     * a leading `OWN` for a base that is the project's own API. `setting`: the
     * node is an axios `baseURL`, where a build setting is the app's own API.
     */
    urlText(n, u, setting = false, depth = 0) {
        if (!n || depth > 12)
            return DYNAMIC;
        const s = literalString(n);
        if (s !== null)
            return s;
        switch (n.type) {
            case 'template_string': {
                let out = '';
                let pos = n.startIndex + 1;
                for (const c of n.namedChildren) {
                    if (c.type !== 'template_substitution')
                        continue;
                    out += n.text.slice(pos - n.startIndex, c.startIndex - n.startIndex);
                    out += this.urlText(c.namedChildren[0], u, setting, depth + 1);
                    pos = c.endIndex;
                }
                out += n.text.slice(pos - n.startIndex, n.text.length - 1);
                return out;
            }
            case 'binary_expression': {
                const op = n.childForFieldName('operator')?.text ?? n.children.find(c => !c.isNamed)?.text ?? '';
                const l = this.urlText(n.childForFieldName('left'), u, setting, depth + 1);
                const r = this.urlText(n.childForFieldName('right'), u, setting, depth + 1);
                if (op === '+')
                    return l + r;
                if (op === '||' || op === '??')
                    return eitherUrl(l, r);
                return DYNAMIC;
            }
            case 'ternary_expression':
                return eitherUrl(this.urlText(n.childForFieldName('consequence'), u, setting, depth + 1), this.urlText(n.childForFieldName('alternative'), u, setting, depth + 1));
            case 'parenthesized_expression':
                return this.urlText(n.namedChildren[0], u, setting, depth + 1);
            case 'identifier':
                return this.identifierUrl(n, u, setting, depth);
            case 'member_expression':
            case 'subscript_expression':
                return this.memberUrl(n, u, setting, depth);
            case 'call_expression':
                return this.callUrl(n, u, setting, depth);
            default:
                return DYNAMIC;
        }
    }
    identifierUrl(n, u, setting, depth) {
        if (n.text === 'undefined')
            return DYNAMIC;
        const d = this.declarationOf(n);
        if (d) {
            const decl = d.ident.parent;
            if (decl?.type !== 'variable_declarator' || decl.childForFieldName('name')?.id !== d.ident.id)
                return DYNAMIC;
            const v = decl.childForFieldName('value');
            if (!v)
                return DYNAMIC;
            let text = this.urlText(v, u, setting, depth + 1);
            for (const a of this.assignmentsTo(d.ident, d.scope, u)) {
                const r = this.urlText(a.right, u, setting, depth + 1);
                if (a.op === '=')
                    text = eitherUrl(text, r);
                // `url += '?q=' + q` keeps the path; any other addition changes it.
                else if (a.op !== '+=' || (r !== '' && !/^[?&#]/.test(r)))
                    return DYNAMIC;
            }
            return text;
        }
        const imp = this.factsOf(u).imports.get(n.text);
        if (imp)
            return this.moduleUrl(imp.file, imp.imported, null, setting, depth);
        return DYNAMIC;
    }
    /** Assignments to the variable `ident` declares, other than its declaration. */
    assignmentsTo(ident, scope, u) {
        const key = `${unitKey(u)}:${ident.id}`;
        const cached = this.assignCache.get(key);
        if (cached)
            return cached;
        const out = [];
        for (const n of nodesWithin(scope, () => false)) {
            if (n.type !== 'assignment_expression' && n.type !== 'augmented_assignment_expression')
                continue;
            const left = n.childForFieldName('left');
            if (left?.type !== 'identifier' || left.text !== ident.text || this.shadowed(left, scope, ident.text))
                continue;
            const op = n.childForFieldName('operator')?.text ?? (n.type === 'assignment_expression' ? '=' : '');
            out.push({ op, right: n.childForFieldName('right') });
        }
        this.assignCache.set(key, out);
        return out;
    }
    memberUrl(n, u, setting, depth) {
        const text = n.text.replace(/\s+/g, '');
        const loc = PAGE_LOCATION.exec(text);
        // A local named `location` is not the page's.
        const root = /^[\w$]+/.exec(text)?.[0] ?? '';
        const rootIsGlobal = root !== 'location' || !this.declaredAt(n, 'location');
        if (loc && rootIsGlobal)
            return loc[1] && /^(?:origin|protocol|host|hostname|port)$/.test(loc[1]) ? '' : OWN;
        if (PAGE_URL.test(text))
            return OWN;
        if (BUILD_SETTING.test(text))
            return setting ? OWN : DYNAMIC;
        if (n.type !== 'member_expression')
            return DYNAMIC;
        const obj = n.childForFieldName('object');
        const prop = n.childForFieldName('property')?.text;
        if (!obj || !prop)
            return DYNAMIC;
        if (obj.type === 'this')
            return this.thisFieldUrl(n, prop, u, setting, depth);
        if (obj.type !== 'identifier')
            return DYNAMIC;
        const d = this.declarationOf(obj);
        if (d) {
            const decl = d.ident.parent;
            const v = decl?.type === 'variable_declarator' && decl.childForFieldName('name')?.id === d.ident.id ? decl.childForFieldName('value') : null;
            const pv = v?.type === 'object' ? objectPropNode(v, prop) : null;
            return pv ? this.urlText(pv, u, setting, depth + 1) : DYNAMIC;
        }
        const imp = this.factsOf(u).imports.get(obj.text);
        if (imp)
            return this.moduleUrl(imp.file, imp.imported, prop, setting, depth);
        return DYNAMIC;
    }
    /** `this.apiUrl` with a class field `apiUrl = …` in the enclosing class. */
    thisFieldUrl(n, prop, u, setting, depth) {
        let cls = n.parent;
        while (cls && cls.type !== 'class_body')
            cls = cls.parent;
        for (const c of cls?.namedChildren ?? []) {
            if (c.type !== 'public_field_definition' && c.type !== 'field_definition')
                continue;
            if ((c.childForFieldName('name') ?? c.childForFieldName('property'))?.text !== prop)
                continue;
            return this.urlText(c.childForFieldName('value'), u, setting, depth + 1);
        }
        return DYNAMIC;
    }
    callUrl(n, u, setting, depth) {
        const fn = n.childForFieldName('function');
        const args = n.childForFieldName('arguments')?.namedChildren ?? [];
        if (fn?.type === 'identifier' && fn.text === 'String')
            return this.urlText(args[0], u, setting, depth + 1);
        if (fn?.type !== 'member_expression')
            return DYNAMIC;
        const prop = fn.childForFieldName('property')?.text ?? '';
        if (!PATH_TEXT_METHODS.has(prop))
            return DYNAMIC;
        // The page's path, cut or rejoined, is still a path on the page's server.
        return this.urlText(fn.childForFieldName('object'), u, setting, depth + 1).startsWith(OWN) ? OWN : DYNAMIC;
    }
    /** Whether a function or block around `n` declares `name`. */
    declaredAt(n, name) {
        let scope = n.parent;
        while (scope) {
            if (SCOPE_TYPES.has(scope.type) && this.declarationIn(scope, name))
                return true;
            scope = scope.parent;
        }
        return false;
    }
    /**
     * The URL text of `exported` (or its property `prop`) in project module
     * `file`. An Angular environment module and its build variants are read
     * together: they hold the app's own API base, with the host it is served
     * from in each build, so the host is dropped and differing paths leave
     * the base unknown but the app's own.
     */
    moduleUrl(file, exported, prop, setting, depth) {
        const env = ENVIRONMENT_MODULE.test(file);
        const texts = [];
        for (const f of env ? this.environmentVariants(file) : [file]) {
            const unit = this.unitByFile.get(f);
            if (!unit) {
                if (this.loadable(f)) {
                    this.wantedModules.add(f);
                    this.missing = true;
                }
                continue;
            }
            let v = exportedValue(unit.root, exported);
            if (v && prop !== null)
                v = v.type === 'object' ? objectPropNode(v, prop) : null;
            if (v)
                texts.push(this.urlText(v, unit, setting || env, depth + 1));
        }
        if (texts.length === 0)
            return DYNAMIC;
        if (!env)
            return texts.reduce(eitherUrl);
        const paths = texts.map(t => (t.startsWith(DYNAMIC) ? OWN : stripOrigin(t)));
        return paths.every(p => p === paths[0]) ? paths[0] : OWN;
    }
    /** `environment.ts` and the files beside it that replace it per build (`environment.prod.ts`). */
    environmentVariants(file) {
        const dir = file.slice(0, file.lastIndexOf('/') + 1);
        const cached = this.variantCache.get(dir);
        if (cached)
            return cached;
        const out = [...this.fileSet].filter(f => f.startsWith(dir) && !f.slice(dir.length).includes('/') && ENVIRONMENT_MODULE.test(f)).sort();
        this.variantCache.set(dir, out);
        return out;
    }
    axiosBaseText(c) {
        if (!c.create)
            return '';
        const cfg = c.create.childForFieldName('arguments')?.namedChildren[0];
        const v = cfg?.type === 'object' ? objectPropNode(cfg, 'baseURL') : null;
        return v ? this.urlText(v, c.unit, true) : '';
    }
    // -------------------------------------------------------------------------
    // Client calls
    // -------------------------------------------------------------------------
    classifyAt(n, u, final) {
        this.missing = false;
        const c = this.classify(n, u, this.factsOf(u));
        if (this.missing && !final) {
            // Read the URL again once the module it needs is loaded.
            this.pending.push({ node: n, unit: u });
            this.missing = false;
            return null;
        }
        this.missing = false;
        return c;
    }
    classify(n, u, facts) {
        const fn = n.childForFieldName('function');
        if (!fn)
            return null;
        const args = n.childForFieldName('arguments')?.namedChildren ?? [];
        const mk = (kind, method, urlNode, client, level) => {
            let text = this.urlText(urlNode, u);
            const base = client ? this.axiosBaseText(client) : '';
            if (base && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text) && !text.startsWith('//')) {
                let b = base;
                while (b.endsWith('/'))
                    b = b.slice(0, -1);
                text = b + (text.startsWith('/') || text.startsWith(DYNAMIC) ? '' : '/') + text;
            }
            const url = clientUrl(text);
            return url ? { unit: u, node: n, kind, method: method.toUpperCase(), url, level } : null;
        };
        if (fn.type === 'identifier') {
            const name = fn.text;
            if (name === 'fetch')
                return mk('fetch', objectProp(args[1], 'method') ?? 'GET', args[0], null, 'resp');
            const client = facts.axios.get(name);
            if (!client)
                return null;
            if (args[0]?.type === 'object') {
                return mk('axios', objectProp(args[0], 'method') ?? 'GET', objectPropNode(args[0], 'url'), client, 'resp');
            }
            return mk('axios', objectProp(args[1], 'method') ?? 'GET', args[0], client, 'resp');
        }
        if (fn.type !== 'member_expression')
            return null;
        // The property first: most calls are none of these, and reading it is cheap.
        const prop = fn.childForFieldName('property')?.text ?? '';
        if (prop !== 'fetch' && prop !== 'getJSON' && !HTTP_VERBS.has(prop))
            return null;
        const obj = fn.childForFieldName('object');
        if (prop === 'fetch') {
            return obj?.text === 'window' || obj?.text === 'globalThis' ? mk('fetch', objectProp(args[1], 'method') ?? 'GET', args[0], null, 'resp') : null;
        }
        // jQuery: `$.getJSON(url, cb)`, `$.get(url).done(cb)`.
        if ((obj?.text === '$' || obj?.text === 'jQuery') && /^(?:getJSON|get|post)$/.test(prop)) {
            return mk('jquery', prop === 'post' ? 'POST' : 'GET', args[0], null, 'body');
        }
        if (!obj || !HTTP_VERBS.has(prop))
            return null;
        if (obj.type === 'identifier' && facts.axios.has(obj.text)) {
            const client = facts.axios.get(obj.text);
            if (prop === 'request') {
                return mk('axios', objectProp(args[0], 'method') ?? 'GET', objectPropNode(args[0], 'url'), client, 'resp');
            }
            return mk('axios', prop, args[0], client, 'resp');
        }
        const field = obj.type === 'member_expression' && obj.childForFieldName('object')?.type === 'this'
            ? obj.childForFieldName('property')?.text : obj.type === 'identifier' ? obj.text : undefined;
        if (field && facts.httpFields.has(field)) {
            if (prop === 'request')
                return mk('angular', literalString(args[0]) ?? 'GET', args[1], null, 'body');
            return mk('angular', prop, args[0], null, 'body');
        }
        return null;
    }
    // -------------------------------------------------------------------------
    // Following a response
    // -------------------------------------------------------------------------
    trace(call) {
        if (this.states.has(call))
            return;
        const state = {
            call, work: [], seen: new Set(), budget: MAX_WORK, touched: new Map(), returns: [], deferred: new Map(),
        };
        this.states.set(call, state);
        this.touched.set(call, state.touched);
        this.sinkLines.set(call, new Map());
        const start = { level: call.level, path: [], events: [], steps: [] };
        state.work.push({ node: call.node, unit: call.unit, label: start, stack: [] });
        this.current = state;
        if (call.kind === 'jquery') {
            const cb = (call.node.childForFieldName('arguments')?.namedChildren ?? []).slice(1).find(a => FUNCTION_TYPES.has(a.type) || a.type === 'identifier');
            if (cb)
                this.callback(call, call.unit, cb, 0, start, null, [], state.work);
        }
        this.run(state);
    }
    /** Carry every traced call on into the scripts added since: callers of the functions it is returned from, and modules it waited for. */
    resume() {
        for (const state of this.states.values()) {
            this.current = state;
            for (const r of state.returns) {
                const all = this.callersOf(r.fn, r.unit);
                for (const site of all.slice(r.pushed)) {
                    state.work.push({ node: site.node, unit: site.unit, label: addStep(r.label, hopOf(site.unit, site.node, enclosingName(site.node))), stack: [] });
                }
                r.pushed = all.length;
            }
            for (const [file, items] of state.deferred) {
                if (!this.unitByFile.has(file))
                    continue;
                state.deferred.delete(file);
                for (const w of items) {
                    state.seen.delete(workKey(w));
                    state.work.push(w);
                }
            }
            if (state.work.length > 0)
                this.run(state);
        }
        this.current = null;
    }
    run(state) {
        this.current = state;
        const { call, work, seen, touched } = state;
        while (work.length > 0 && state.budget > 0) {
            state.budget--;
            const w = work.pop();
            const key = workKey(w);
            if (seen.has(key))
                continue;
            seen.add(key);
            const line = lineOf(w.node, w.unit.lineOffset);
            let lines = touched.get(w.unit.file);
            if (!lines) {
                lines = new Set();
                touched.set(w.unit.file, lines);
            }
            lines.add(line);
            this.currentWork = w;
            this.step(call, w, work);
        }
        this.currentWork = null;
    }
    push(work, node, unit, label, stack) {
        work.push({ node, unit, label, stack });
    }
    /** Note that the response is bound at `n` (a parameter or variable declaring it). */
    touch(unit, n) {
        const t = this.current?.touched;
        if (!t)
            return;
        let lines = t.get(unit.file);
        if (!lines) {
            lines = new Set();
            t.set(unit.file, lines);
        }
        lines.add(lineOf(n, unit.lineOffset));
    }
    /**
     * Hold the current work item until `file` is added (for another reason: a
     * caller or a URL module), then take it up again.
     */
    defer(file) {
        const state = this.current;
        const w = this.currentWork;
        if (!state || !w || !this.loadable(file))
            return;
        const list = state.deferred.get(file);
        if (list)
            list.push(w);
        else
            state.deferred.set(file, [w]);
    }
    step(call, w, work) {
        const { node, unit, label, stack } = w;
        const parent = node.parent;
        if (!parent)
            return;
        const next = (n, l = label, s = stack) => this.push(work, n, unit, l, s);
        if (WRAPPERS.has(parent.type)) {
            next(parent);
            return;
        }
        switch (parent.type) {
            case 'member_expression': {
                if (parent.childForFieldName('object')?.id !== node.id)
                    return;
                const prop = parent.childForFieldName('property')?.text ?? '';
                const gp = parent.parent;
                if (gp?.type === 'call_expression' && gp.childForFieldName('function')?.id === parent.id) {
                    this.method(call, w, prop, gp, work);
                    return;
                }
                if (label.level === 'resp') {
                    if (prop === 'data' || prop === 'body')
                        next(parent, { ...label, level: 'body', path: [] });
                    return;
                }
                // A length carries no markup; it is followed only so the sink it reaches is decided.
                next(parent, { ...label, path: [...label.path, prop === 'length' ? '#length' : prop] });
                return;
            }
            case 'subscript_expression': {
                if (parent.childForFieldName('object')?.id !== node.id)
                    return;
                const idx = literalString(parent.childForFieldName('index'));
                next(parent, idx !== null && !/^\d+$/.test(idx) ? { ...label, path: [...label.path, idx] } : label);
                return;
            }
            case 'arguments': {
                const callNode = parent.parent;
                if (callNode?.type !== 'call_expression' && callNode?.type !== 'new_expression')
                    return;
                const idx = parent.namedChildren.findIndex(c => c.id === node.id);
                this.argument(call, w, callNode, idx, work);
                return;
            }
            case 'variable_declarator': {
                if (parent.childForFieldName('value')?.id !== node.id)
                    return;
                const target = parent.childForFieldName('name');
                if (target)
                    this.bindPattern(call, target, unit, addStep(label, hopOf(unit, parent, enclosingName(parent), target.text)), stack, work);
                return;
            }
            case 'assignment_expression':
            case 'augmented_assignment_expression': {
                if (parent.childForFieldName('right')?.id !== node.id)
                    return;
                const left = parent.childForFieldName('left');
                if (!left)
                    return;
                if (left.type === 'member_expression') {
                    const prop = left.childForFieldName('property')?.text ?? '';
                    if (prop === 'innerHTML' || prop === 'outerHTML') {
                        this.sink(call, unit, parent, label, `${prop} assignment`);
                        return;
                    }
                    if (left.childForFieldName('object')?.type === 'this') {
                        this.bindThisField(call, unit, left, addStep(label, hopOf(unit, parent, enclosingName(parent), left.text)), work);
                    }
                    return;
                }
                if (left.type === 'identifier') {
                    const decl = this.declarationOf(left);
                    if (decl)
                        this.bindIdentifier(call, decl.ident, decl.scope, unit, addStep(label, hopOf(unit, parent, enclosingName(parent), left.text)), stack, work, left);
                }
                return;
            }
            case 'template_substitution': {
                const tpl = parent.parent;
                if (tpl?.type !== 'template_string')
                    return;
                const before = templateTextBefore(tpl, parent);
                next(tpl, { ...label, events: [...label.events, { kind: 'ctx', ctx: contextAfter(before), at: placeOf(unit, parent) }] });
                return;
            }
            case 'binary_expression': {
                const op = parent.childForFieldName('operator')?.text ?? parent.children.find(c => !c.isNamed)?.text ?? '';
                if (op === '+') {
                    const before = concatTextBefore(parent, node);
                    const l = before !== '' ? { ...label, events: [...label.events, { kind: 'ctx', ctx: contextAfter(before), at: placeOf(unit, node) }] } : label;
                    next(parent, l);
                }
                else if (op === '||' || op === '??' || op === '&&') {
                    next(parent);
                }
                return;
            }
            case 'ternary_expression':
                if (parent.childForFieldName('condition')?.id !== node.id)
                    next(parent);
                return;
            case 'spread_element':
            case 'array':
                next(parent);
                return;
            case 'pair': {
                if (parent.childForFieldName('value')?.id !== node.id)
                    return;
                const key = parent.childForFieldName('key')?.text ?? '';
                const obj = parent.parent;
                if (key === '__html' && obj?.type === 'object' && obj.parent?.type === 'jsx_expression' && obj.parent.parent?.type === 'jsx_attribute'
                    && obj.parent.parent.namedChildren[0]?.text === 'dangerouslySetInnerHTML') {
                    this.sink(call, unit, obj.parent.parent, label, 'dangerouslySetInnerHTML');
                }
                return;
            }
            case 'return_statement': {
                const fn = functionOf(parent);
                if (fn)
                    this.returned(call, w, fn, work);
                return;
            }
            case 'arrow_function':
                if (parent.childForFieldName('body')?.id === node.id)
                    this.returned(call, w, parent, work);
                return;
            case 'for_in_statement': {
                if (parent.childForFieldName('right')?.id !== node.id)
                    return;
                const left = parent.childForFieldName('left');
                if (left)
                    this.bindPattern(call, left, unit, addStep(label, hopOf(unit, parent, enclosingName(parent), left.text)), stack, work);
                return;
            }
            default:
                return;
        }
    }
    /** `value.prop(args)` with `value` carrying the label. */
    method(call, w, prop, callNode, work) {
        const { unit, label, stack } = w;
        const args = callNode.childForFieldName('arguments')?.namedChildren ?? [];
        const next = (l) => this.push(work, callNode, unit, l, stack);
        if (label.level === 'resp') {
            if (prop === 'json')
                next({ ...label, level: 'body', path: [] });
            else if (prop === 'text')
                next({ ...label, level: 'body', path: ['*'] });
            else if (prop === 'then')
                this.callback(call, unit, args[0], 0, label, callNode, stack, work);
            else if (prop === 'catch' || prop === 'finally')
                next(label);
            return;
        }
        if (prop === 'then') {
            this.callback(call, unit, args[0], 0, label, callNode, stack, work);
            return;
        }
        if (prop === 'done' || prop === 'success') {
            this.callback(call, unit, args[0], 0, label, null, stack, work);
            return;
        }
        if (prop === 'subscribe') {
            const a = args[0];
            if (a?.type === 'object') {
                const nextFn = objectPropNode(a, 'next');
                if (nextFn)
                    this.callback(call, unit, nextFn, 0, label, null, stack, work);
            }
            else {
                this.callback(call, unit, a, 0, label, null, stack, work);
            }
            return;
        }
        if (prop === 'pipe') {
            const map = args.find(a => a.type === 'call_expression' && /^(?:map|switchMap|concatMap|mergeMap)$/.test(a.childForFieldName('function')?.text ?? ''));
            const fn = map?.childForFieldName('arguments')?.namedChildren[0];
            if (fn)
                this.callback(call, unit, fn, 0, label, callNode, stack, work);
            else
                next(label);
            return;
        }
        if (prop === 'replace' || prop === 'replaceAll') {
            const esc = escapeFromBody('replace', callNode.text.slice(callNode.text.indexOf('.' + prop)));
            next(esc ? { ...label, events: [...label.events, { kind: 'escape', esc }] } : label);
            return;
        }
        if (ELEMENT_CALLBACKS.has(prop)) {
            const returnsValue = prop === 'map' || prop === 'flatMap';
            this.callback(call, unit, args[0], 0, label, returnsValue ? callNode : null, stack, work);
            if (SAME_VALUE_METHODS.has(prop))
                next(label);
            return;
        }
        if (SAME_VALUE_METHODS.has(prop))
            next(label);
    }
    /** The value is argument `idx` of `callNode`. */
    argument(call, w, callNode, idx, work) {
        const { unit, label, stack } = w;
        const fn = callNode.childForFieldName('function') ?? callNode.childForFieldName('constructor');
        if (!fn)
            return;
        const text = fn.text.replace(/\s+/g, '');
        // The JS grammar reads `await (x).json()` as a call of a function named `await`.
        if (fn.type === 'identifier' && text === 'await') {
            this.push(work, callNode, unit, label, stack);
            return;
        }
        const prop = fn.type === 'member_expression' ? fn.childForFieldName('property')?.text ?? '' : '';
        if (prop === 'insertAdjacentHTML' && idx === 1) {
            this.sink(call, unit, callNode, label, 'insertAdjacentHTML');
            return;
        }
        if (/^document\.write(?:ln)?$/.test(text)) {
            this.sink(call, unit, callNode, label, 'document.write');
            return;
        }
        if (TRUST_BYPASS.test(prop) && idx === 0) {
            this.sink(call, unit, callNode, label, prop);
            return;
        }
        if (prop === 'html' && idx === 0 && /^(?:\$|jQuery)\(/.test(fn.childForFieldName('object')?.text ?? '')) {
            this.sink(call, unit, callNode, label, 'jQuery html()');
            return;
        }
        const known = knownEscape(text);
        if (known) {
            if (!known.full)
                this.push(work, callNode, unit, { ...label, events: [...label.events, { kind: 'escape', esc: known }] }, stack);
            return;
        }
        if (/^(?:Number|parseInt|parseFloat|Boolean|Math\.\w+|isNaN)$/.test(text)) {
            this.push(work, callNode, unit, { ...label, path: [...label.path, '#number'] }, stack);
            return;
        }
        if (text === 'JSON.stringify')
            return;
        if (/^(?:String|firstValueFrom|lastValueFrom|Object\.values|Array\.from|Promise\.resolve|structuredClone)$/.test(text)) {
            this.push(work, callNode, unit, label, stack);
            return;
        }
        if (fn.type === 'identifier') {
            // React state: `setItems(res.data)` makes `items` the response.
            const setter = this.useStateValue(fn, unit);
            if (setter) {
                this.bindIdentifier(call, setter.ident, setter.scope, unit, addStep(label, hopOf(unit, callNode, enclosingName(callNode), setter.ident.text)), stack, work);
                return;
            }
        }
        const target = this.resolveFunction(fn, unit);
        if (!target)
            return;
        const esc = this.escapeOf(target.fn, target.unit);
        if (esc) {
            if (!esc.full)
                this.push(work, callNode, unit, { ...label, events: [...label.events, { kind: 'escape', esc }] }, stack);
            return;
        }
        if (stack.length > 6 || stack.some(f => f.fn.id === target.fn.id))
            return;
        const frame = { fn: target.fn, site: callNode, unit };
        const params = paramList(target.fn);
        const p = params[idx];
        if (!p)
            return;
        this.bindPattern(call, p, target.unit, addStep(label, hopOf(target.unit, target.fn, enclosingName(p), p.text)), [...stack, frame], work);
    }
    /** A function value passed as a callback: its parameter `idx` gets the label; its return goes to `returnTo`. */
    callback(call, unit, fnNode, idx, label, returnTo, stack, work) {
        if (!fnNode)
            return;
        let fn = FUNCTION_TYPES.has(fnNode.type) ? fnNode : null;
        let fnUnit = unit;
        if (!fn) {
            const r = this.resolveFunction(fnNode, unit);
            if (r) {
                fn = r.fn;
                fnUnit = r.unit;
            }
        }
        if (!fn) {
            // `.then(setItems)`: a state setter passed directly.
            if (fnNode.type === 'identifier') {
                const s = this.useStateValue(fnNode, unit);
                if (s)
                    this.bindIdentifier(call, s.ident, s.scope, unit, label, stack, work);
            }
            return;
        }
        const p = paramList(fn)[idx];
        if (!p)
            return;
        const newStack = returnTo ? [...stack, { fn, site: returnTo, unit }] : stack;
        this.bindPattern(call, p, fnUnit, addStep(label, hopOf(fnUnit, fn, enclosingName(fn), p.text)), newStack, work);
    }
    /** The value reaches a `return` of `fn` (or `fn`'s expression body). */
    returned(call, w, fn, work) {
        const { label, stack } = w;
        const top = stack[stack.length - 1];
        if (top && top.fn.id === fn.id) {
            this.push(work, top.site, top.unit, label, stack.slice(0, -1));
            return;
        }
        if (stack.some(f => f.fn.id === fn.id))
            return;
        // A function that returns the response: every caller gets it, also callers in scripts added later.
        const all = this.callersOf(fn, w.unit);
        for (const site of all) {
            this.push(work, site.node, site.unit, addStep(label, hopOf(site.unit, site.node, enclosingName(site.node))), []);
        }
        this.current?.returns.push({ fn, unit: w.unit, label, pushed: all.length });
    }
    /** The call sites of `fn` in every unit so far. */
    callersOf(fn, unit) {
        const key = `${unitKey(unit)}:${fn.id}`;
        let entry = this.callerCache.get(key);
        if (!entry) {
            entry = { ...calleeIdentity(fn), list: [], scanned: 0 };
            this.callerCache.set(key, entry);
            if (entry.name)
                this.wanted.add(entry.name);
        }
        if (entry.name && entry.scanned < this.units.length) {
            for (const u of this.units.slice(entry.scanned))
                this.findCallersIn(entry.name, entry.cls, unit, u, entry.list);
        }
        entry.scanned = this.units.length;
        return entry.list;
    }
    findCallersIn(name, cls, unit, u, out) {
        const sameFile = u.file === unit.file;
        const facts = this.factsOf(u);
        const importedHere = facts.imports.get(name)?.file === unit.file;
        for (const n of facts.callsByName.get(name) ?? []) {
            const f = n.childForFieldName('function');
            if (!f)
                continue;
            if (f.type === 'identifier') {
                if (cls === undefined && (sameFile || importedHere))
                    out.push({ node: n, unit: u });
                continue;
            }
            if (f.type !== 'member_expression')
                continue;
            const recv = f.childForFieldName('object');
            if (!recv)
                continue;
            if (cls === undefined) {
                // `api.getItems()` with `import * as api from './api'` or a default export object.
                const base = recv.type === 'identifier' ? facts.imports.get(recv.text)?.file : undefined;
                if (base === unit.file)
                    out.push({ node: n, unit: u });
                continue;
            }
            if (recv.type === 'this' && sameFile) {
                out.push({ node: n, unit: u });
                continue;
            }
            if (this.receiverIs(recv, cls, u))
                out.push({ node: n, unit: u });
        }
    }
    /** Whether `recv` (`this.authService`, `authService`) holds an instance of `cls`. */
    receiverIs(recv, cls, u) {
        const name = recv.type === 'member_expression' ? recv.childForFieldName('property')?.text : recv.type === 'identifier' ? recv.text : undefined;
        if (!name)
            return false;
        const key = `${unitKey(u)}:${name}:${cls}`;
        const cached = this.receiverCache.get(key);
        if (cached !== undefined)
            return cached;
        const r = this.receiverTyped(name, cls, u);
        this.receiverCache.set(key, r);
        return r;
    }
    receiverTyped(name, cls, u) {
        for (const n of this.factsOf(u).typed) {
            if ((n.childForFieldName('pattern') ?? n.childForFieldName('name'))?.text === name) {
                const t = n.childForFieldName('type')?.text ?? n.text;
                if (new RegExp(`\\b${cls}\\b`).test(t))
                    return true;
            }
        }
        return name.toLowerCase() === cls.toLowerCase();
    }
    bindPattern(call, target, unit, label, stack, work) {
        let t = target;
        if (t.type === 'required_parameter' || t.type === 'optional_parameter')
            t = t.childForFieldName('pattern') ?? t;
        if (t.type === 'assignment_pattern')
            t = t.childForFieldName('left') ?? t;
        if (t.type === 'identifier') {
            const scope = this.scopeOfDeclaration(t);
            if (scope)
                this.bindIdentifier(call, t, scope, unit, label, stack, work);
            return;
        }
        if (t.type === 'object_pattern') {
            for (const p of t.namedChildren) {
                if (p.type === 'shorthand_property_identifier_pattern') {
                    const l = this.memberLabel(label, p.text);
                    const scope = this.scopeOfDeclaration(p);
                    if (l && scope)
                        this.bindIdentifier(call, p, scope, unit, l, stack, work);
                }
                else if (p.type === 'pair_pattern') {
                    const key = p.childForFieldName('key')?.text ?? '';
                    const value = p.childForFieldName('value');
                    const l = this.memberLabel(label, key);
                    if (value && l)
                        this.bindPattern(call, value, unit, l, stack, work);
                }
            }
            return;
        }
        if (t.type === 'array_pattern') {
            const first = t.namedChildren[0];
            if (first)
                this.bindPattern(call, first, unit, label, stack, work);
        }
    }
    memberLabel(label, prop) {
        if (label.level === 'resp')
            return prop === 'data' || prop === 'body' ? { ...label, level: 'body', path: [] } : null;
        return { ...label, path: [...label.path, prop] };
    }
    /** Every reference to the variable `ident` declares, within `scope`. */
    bindIdentifier(call, ident, scope, unit, label, stack, work, except) {
        const name = ident.text;
        this.touch(unit, ident);
        for (const n of this.identifiersIn(scope, name)) {
            if (n.id === ident.id || n.id === except?.id)
                continue;
            if (this.shadowed(n, scope, name))
                continue;
            // Skip the left side of an assignment and declarations of the same name.
            const p = n.parent;
            if (p?.type === 'assignment_expression' && p.childForFieldName('left')?.id === n.id)
                continue;
            if (p?.type === 'variable_declarator' && p.childForFieldName('name')?.id === n.id)
                continue;
            this.push(work, n, unit, label, stack);
        }
    }
    bindThisField(call, unit, left, label, work) {
        const prop = left.childForFieldName('property')?.text;
        let cls = left.parent;
        while (cls && cls.type !== 'class_body')
            cls = cls.parent;
        if (!prop || !cls)
            return;
        for (const n of nodesWithin(cls, () => false)) {
            if (n.type !== 'member_expression' || n.id === left.id)
                continue;
            if (n.childForFieldName('object')?.type !== 'this' || n.childForFieldName('property')?.text !== prop)
                continue;
            const p = n.parent;
            if (p?.type === 'assignment_expression' && p.childForFieldName('left')?.id === n.id)
                continue;
            this.push(work, n, unit, label, []);
        }
    }
    /** Whether a function between `ref` and `scope` declares its own `name`. */
    shadowed(ref, scope, name) {
        let p = ref.parent;
        while (p && p.id !== scope.id) {
            if (FUNCTION_TYPES.has(p.type) && declaresName(p, name))
                return true;
            p = p.parent;
        }
        return false;
    }
    scopeOfDeclaration(ident) {
        // A parameter's scope is its function; a variable's, the enclosing function or program.
        return nearestScope(ident);
    }
    /** The declaration (identifier and scope) a reference resolves to. */
    declarationOf(ref) {
        let scope = ref.parent;
        const name = ref.text;
        while (scope) {
            if (SCOPE_TYPES.has(scope.type)) {
                const d = this.declarationIn(scope, name);
                if (d)
                    return { ident: d, scope };
            }
            scope = scope.parent;
        }
        return null;
    }
    /** The identifier that declares `name` directly in `scope` (`declarationsIn`, read once per scope). */
    declarationIn(scope, name) {
        let names = this.declCache.get(scope.id);
        if (!names)
            this.declCache.set(scope.id, names = declarationsIn(scope));
        return names.get(name) ?? null;
    }
    /** The identifiers named `name` in `scope`, once per scope and name. */
    identifiersIn(scope, name) {
        let byName = this.identCache.get(scope.id);
        if (!byName) {
            byName = new Map();
            for (const n of nodesWithin(scope, () => false)) {
                if (n.type !== 'identifier' && n.type !== 'shorthand_property_identifier')
                    continue;
                const list = byName.get(n.text);
                if (list)
                    list.push(n);
                else
                    byName.set(n.text, [n]);
            }
            this.identCache.set(scope.id, byName);
        }
        return byName.get(name) ?? [];
    }
    /** For a `setX` from `const [x, setX] = useState(...)`, the `x` declaration. */
    useStateValue(setter, unit) {
        const states = this.facts.get(unit)?.states;
        if (!states || states.size === 0)
            return null;
        let scope = setter.parent;
        while (scope) {
            if (SCOPE_TYPES.has(scope.type)) {
                const v = states.get(scope.id)?.get(setter.text);
                if (v)
                    return { ident: v, scope };
            }
            scope = scope.parent;
        }
        return null;
    }
    /** The function a callee names: a local function, a method of this class, or an imported function. */
    resolveFunction(fn, unit) {
        if (FUNCTION_TYPES.has(fn.type))
            return { fn, unit };
        if (fn.type === 'identifier') {
            const d = this.declarationOf(fn);
            if (d) {
                const p = d.ident.parent;
                if (p && FUNCTION_TYPES.has(p.type))
                    return { fn: p, unit };
                if (p?.type === 'variable_declarator') {
                    const v = p.childForFieldName('value');
                    if (v && FUNCTION_TYPES.has(v.type))
                        return { fn: v, unit };
                }
                return null;
            }
            const imp = this.facts.get(unit)?.imports.get(fn.text);
            if (imp) {
                const u = this.unitByFile.get(imp.file);
                if (!u) {
                    // A function of a module not loaded: take this value up again if it is added.
                    this.defer(imp.file);
                    return null;
                }
                const f = exportedFunction(u.root, imp.imported);
                if (f)
                    return { fn: f, unit: u };
            }
            return null;
        }
        if (fn.type === 'member_expression' && fn.childForFieldName('object')?.type === 'this') {
            const name = fn.childForFieldName('property')?.text;
            let cls = fn.parent;
            while (cls && cls.type !== 'class_body')
                cls = cls.parent;
            const m = cls?.namedChildren.find(c => c.type === 'method_definition' && c.childForFieldName('name')?.text === name);
            if (m)
                return { fn: m, unit };
        }
        return null;
    }
    /**
     * The escape a function written in the project is, judged from its body
     * (html-context.ts). A function that returns nothing, or builds markup,
     * is not one: the value is followed into it instead.
     */
    escapeOf(fn, unit) {
        const key = `${unitKey(unit)}:${fn.id}`;
        if (this.escapeCache.has(key))
            return this.escapeCache.get(key) ?? null;
        const name = (fn.childForFieldName('name')?.text ?? (fn.parent?.type === 'variable_declarator' ? fn.parent.childForFieldName('name')?.text : '')) ?? '';
        const body = fn.childForFieldName('body');
        const text = body?.text ?? '';
        const esc = body && returnsValue(fn) && !/<\w/.test(text.replace(/'<'|"<"|\/<\/|&lt;/g, '')) ? escapeFromBody(name, text) : undefined;
        this.escapeCache.set(key, esc ?? null);
        return esc ?? null;
    }
    sink(call, unit, at, label, what) {
        if (label.level === 'resp')
            return;
        const line = lineOf(at, unit.lineOffset);
        let lines = this.sinkLines.get(call)?.get(unit.file);
        if (!lines) {
            lines = new Set();
            this.sinkLines.get(call)?.set(unit.file, lines);
        }
        lines.add(line);
        // A value substituted into an attribute (`<img alt="${esc(r.label)}">` in a
        // `tile(r)` template helper) is reported on that attribute's line: each
        // attribute is its own sink, wherever the markup is written.
        const first = label.events.find(e => e.kind === 'ctx');
        const place = first?.kind === 'ctx' && first.ctx.kind === 'attr' && first.at ? first.at : undefined;
        const sink = place && (place.file !== unit.file || place.line !== line)
            ? { ...place, what }
            : { file: unit.file, line, code: (unit.lines[line - 1] ?? '').trim(), what };
        if (sink.file === unit.file)
            lines.add(sink.line);
        this.hits.push({ call, path: label.path, events: label.events, steps: label.steps, sink });
    }
}
/** The name (and class, for a method) callers use for `fn`. */
function calleeIdentity(fn) {
    if (fn.type === 'function_declaration')
        return { name: fn.childForFieldName('name')?.text };
    if (fn.type === 'method_definition') {
        return { name: fn.childForFieldName('name')?.text, cls: fn.parent?.parent?.childForFieldName('name')?.text };
    }
    if (fn.parent?.type === 'variable_declarator')
        return { name: fn.parent.childForFieldName('name')?.text };
    if (fn.parent?.type === 'pair')
        return { name: fn.parent.childForFieldName('key')?.text };
    return {};
}
/** Whether a function hands back a value: an expression body, or a `return` with one. */
function returnsValue(fn) {
    const body = fn.childForFieldName('body');
    if (!body)
        return false;
    if (body.type !== 'statement_block')
        return true;
    return nodesWithin(body, c => FUNCTION_TYPES.has(c.type)).some(n => n.type === 'return_statement' && n.namedChildren.length > 0);
}
function paramList(fn) {
    const single = fn.childForFieldName('parameter');
    if (single)
        return [single];
    return fn.childForFieldName('parameters')?.namedChildren.filter(c => c.type !== 'comment') ?? [];
}
function declaresName(fn, name) {
    for (const p of paramList(fn)) {
        if (patternNames(p).includes(name))
            return true;
    }
    const body = fn.childForFieldName('body');
    if (!body)
        return false;
    for (const n of nodesWithin(body, c => FUNCTION_TYPES.has(c.type))) {
        if (n.type === 'variable_declarator' && patternNames(n.childForFieldName('name')).includes(name))
            return true;
        if (n.type === 'function_declaration' && n.childForFieldName('name')?.text === name)
            return true;
    }
    return false;
}
function patternNames(p) {
    if (!p)
        return [];
    if (p.type === 'identifier' || p.type === 'shorthand_property_identifier_pattern')
        return [p.text];
    if (p.type === 'required_parameter' || p.type === 'optional_parameter')
        return patternNames(p.childForFieldName('pattern'));
    if (p.type === 'assignment_pattern')
        return patternNames(p.childForFieldName('left'));
    if (p.type === 'pair_pattern')
        return patternNames(p.childForFieldName('value'));
    return p.namedChildren.flatMap(patternNames);
}
/**
 * The names declared directly in `scope` (not in a nested function), each
 * with the identifier that declares it: a function scope's parameters first,
 * then the first declaration of the name in source order.
 */
function declarationsIn(scope) {
    const out = new Map();
    const add = (p) => {
        for (const id of patternIdents(p))
            if (!out.has(id.text))
                out.set(id.text, id);
    };
    if (FUNCTION_TYPES.has(scope.type))
        for (const p of paramList(scope))
            add(p);
    for (const n of nodesWithin(scope, c => c.id !== scope.id && FUNCTION_TYPES.has(c.type))) {
        if (n.type === 'variable_declarator')
            add(n.childForFieldName('name'));
        else if (n.type === 'function_declaration' && n.id !== scope.id) {
            const id = n.childForFieldName('name');
            if (id && !out.has(id.text))
                out.set(id.text, id);
        }
    }
    return out;
}
/** The identifiers a declaration pattern holds, in source order. */
function patternIdents(p) {
    if (!p)
        return [];
    if (p.type === 'identifier' || p.type === 'shorthand_property_identifier_pattern')
        return [p];
    const out = [];
    for (const c of p.namedChildren) {
        if (c.type === 'type_annotation')
            continue;
        if (p.type === 'pair_pattern' && c.id === p.childForFieldName('key')?.id)
            continue;
        out.push(...patternIdents(c));
    }
    return out;
}
function exportedFunction(root, name) {
    for (const n of root.namedChildren) {
        if (n.type !== 'export_statement')
            continue;
        const decl = n.childForFieldName('declaration') ?? n.namedChildren.find(c => FUNCTION_TYPES.has(c.type) || c.type === 'lexical_declaration');
        if (!decl)
            continue;
        if (name === 'default' && /^export\s+default\b/.test(n.text) && FUNCTION_TYPES.has(decl.type))
            return decl;
        if (decl.type === 'function_declaration' && decl.childForFieldName('name')?.text === name)
            return decl;
        if (decl.type === 'lexical_declaration') {
            for (const d of decl.namedChildren) {
                const v = d.childForFieldName('value');
                if (d.childForFieldName('name')?.text === name && v && FUNCTION_TYPES.has(v.type))
                    return v;
            }
        }
    }
    return null;
}
/**
 * The value a module exports as `name`: `export const name = …`,
 * `const name = …` with `export { name }`, or `export default …`.
 */
function exportedValue(root, name) {
    const topLevel = (local) => {
        for (const n of root.namedChildren) {
            const decl = n.type === 'export_statement' ? n.namedChildren.find(c => c.type === 'lexical_declaration' || c.type === 'variable_declaration') : n;
            if (decl?.type !== 'lexical_declaration' && decl?.type !== 'variable_declaration')
                continue;
            for (const d of decl.namedChildren) {
                if (d.type === 'variable_declarator' && d.childForFieldName('name')?.text === local)
                    return d.childForFieldName('value');
            }
        }
        return null;
    };
    for (const n of root.namedChildren) {
        if (n.type !== 'export_statement')
            continue;
        if (name === 'default' && /^export\s+default\b/.test(n.text)) {
            const v = n.childForFieldName('value');
            return v?.type === 'identifier' ? topLevel(v.text) : v;
        }
        const decl = n.namedChildren.find(c => c.type === 'lexical_declaration' || c.type === 'variable_declaration');
        for (const d of decl?.namedChildren ?? []) {
            if (d.type === 'variable_declarator' && d.childForFieldName('name')?.text === name)
                return d.childForFieldName('value');
        }
        const clause = n.namedChildren.find(c => c.type === 'export_clause');
        for (const s of clause?.namedChildren ?? []) {
            if (s.type !== 'export_specifier')
                continue;
            const local = s.childForFieldName('name')?.text ?? '';
            if ((s.childForFieldName('alias')?.text ?? local) === name)
                return topLevel(local);
        }
    }
    return null;
}
function objectPropNode(obj, key) {
    if (obj?.type !== 'object')
        return null;
    for (const p of obj.namedChildren) {
        if (p.type === 'pair' && (literalString(p.childForFieldName('key')) ?? p.childForFieldName('key')?.text) === key)
            return p.childForFieldName('value');
        if (p.type === 'method_definition' && p.childForFieldName('name')?.text === key)
            return p;
    }
    return null;
}
function objectProp(obj, key) {
    return literalString(objectPropNode(obj, key));
}
/** The literal text of a template string before substitution `sub`, earlier substitutions as `DYNAMIC`. */
function templateTextBefore(tpl, sub) {
    let out = '';
    let pos = tpl.startIndex + 1;
    for (const c of tpl.namedChildren) {
        if (c.type !== 'template_substitution')
            continue;
        out += tpl.text.slice(pos - tpl.startIndex, c.startIndex - tpl.startIndex);
        if (c.id === sub.id)
            return out;
        out += DYNAMIC;
        pos = c.endIndex;
    }
    return out;
}
/** The literal text a `+` chain puts before operand `node`. */
function concatTextBefore(bin, node) {
    let top = bin;
    while (top.parent?.type === 'binary_expression' && (top.parent.childForFieldName('operator')?.text ?? '+') === '+')
        top = top.parent;
    const operands = [];
    const flatten = (n) => {
        if (n.type === 'binary_expression' && (n.childForFieldName('operator')?.text ?? '') === '+') {
            const l = n.childForFieldName('left');
            const r = n.childForFieldName('right');
            if (l)
                flatten(l);
            if (r)
                flatten(r);
        }
        else
            operands.push(n);
    };
    flatten(top);
    let out = '';
    for (const o of operands) {
        if (o.startIndex >= node.startIndex && o.endIndex <= node.endIndex)
            break;
        if (o.startIndex <= node.startIndex && o.endIndex >= node.endIndex)
            break;
        const s = literalString(o);
        out += s ?? DYNAMIC;
    }
    return [...out].every(c => c === DYNAMIC) ? '' : out;
}
//# sourceMappingURL=frontend.js.map