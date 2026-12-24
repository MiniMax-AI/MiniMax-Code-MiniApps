/**
 * The reach core (`reach@0.1`): from a set of entry points to every
 * declaration, one path per class and the unresolved sites that could add
 * more.
 *
 * - **strong** path: from a `declared` or `conventional` entry over strong
 *   edges only — `exact` and `polymorphic` calls, and the structural edges
 *   that hold whenever their source runs (`contains`: a body creates its
 *   nested functions, a module its top-level values, a class its fields and
 *   constructor; `loads`: running a declaration loads its module; `import`:
 *   loading a module loads what it imports; `field`: a body that runs uses
 *   the fields it reads or writes through `this`; `loads` also covers a
 *   body that loads a module with `import()` or `require()`).
 * - **weak** path: any other path — through an `inferred` call, a
 *   `reference` (a function or class passed, stored, returned or rendered:
 *   it may run, nothing proves it does) or an `inferred` entry.
 * - **unresolved**: call sites in reached bodies that the call graph could
 *   not bind and that could bind to the declaration — same method name, or a
 *   computed callee — plus registrations whose handler was not resolved.
 *   A computed property call on a module namespace or on `this` carries
 *   `binds` (the members it could name) and does not reach any other
 *   declaration. A module is reached this way only by a module load with a
 *   computed specifier (`import(name)`, methodName `<module>`).
 *   `openFields` is a `this[k]` read or an escaping `this` in a reached body:
 *   it can read the listed fields and is not a call site.
 *
 * Each path is the shortest of its class (breadth-first, deterministic:
 * adjacency in id order). `partial[]` lists files that did not parse; their
 * call sites are missing, so any answer that relies on absence is not final.
 */
export const REACH_SCHEME = 'reach@0.1';
/**
 * `partial` paths with their first blocking parse error, read from the
 * files' `parseError`, sorted by path. A path with no error recorded (an
 * older `StableIdFile`) keeps only `file`.
 */
export function partialFileDetails(partial, files) {
    const byFile = new Map(files.map(f => [f.file, f]));
    return [...new Set(partial)].sort().map(file => {
        const e = byFile.get(file)?.parseError;
        return e ? { file, line: e.line, column: e.column, nodeKind: e.nodeKind, parent: e.parent } : { file };
    });
}
export const ALL_ENTRY_KINDS = [
    'route', 'listener', 'scheduled', 'main', 'export', 'bean', 'reflection', 'lifecycle', 'test', 'osgi-ds', 'extension-point',
];
/**
 * The strong `contains` rule: whenever `parent` runs, `d` is in use. An
 * anonymous or nested body, a module's top-level value, and a type's fields
 * and static initializer; a constructor too outside Java, where a class used
 * as a value may be constructed, while a Java constructor runs only when
 * called (the call graph has it). `module` is the first declaration of `d`'s
 * file. The walk adds a `contains` edge for each, and `facts@2` writes it as
 * `decl.contained`.
 */
export function containedIn(d, parent, module, language) {
    const nested = d.flags.includes('unstable:anonymous');
    const topValue = parent === module && d.kind === 'field';
    const ctor = d.kind === 'method' && (d.name === '<clinit>' || (d.name === 'constructor' && language !== 'java'));
    const classPart = parent.kind === 'type' && (d.kind === 'field' || ctor);
    return nested || topValue || classPart;
}
/** The adjacency the walk uses: call graph edges plus the structural ones. */
export class ReachGraph {
    input;
    decls = new Map();
    out = new Map();
    constructor(input) {
        this.input = input;
        for (const f of input.files)
            for (const d of f.decls)
                this.decls.set(d.id, { decl: d, file: f.file });
        const add = (from, e) => {
            if (!this.decls.has(from) || !this.decls.has(e.to) || from === e.to)
                return;
            const list = this.out.get(from);
            if (list)
                list.push(e);
            else
                this.out.set(from, [e]);
        };
        for (const e of input.edges)
            add(e.from, { to: e.to, relation: 'call', strong: e.tier !== 'inferred', tier: e.tier, site: e.site });
        for (const r of input.references ?? [])
            add(r.from, { to: r.to, relation: 'reference', strong: false, site: r.site });
        for (const u of input.fieldUses ?? [])
            add(u.from, { to: u.to, relation: 'field', strong: true, site: u.site });
        for (const i of input.imports ?? [])
            add(i.from, { to: i.to, relation: 'import', strong: true });
        for (const l of input.loads ?? [])
            add(l.from, { to: l.to, relation: 'loads', strong: true, site: l.site });
        for (const f of input.files) {
            const module = f.decls[0];
            for (const d of f.decls) {
                if (d === module || !module)
                    continue;
                add(d.id, { to: module.id, relation: 'loads', strong: true });
                const parent = d.parent === null ? undefined : this.decls.get(d.parent)?.decl;
                if (!parent)
                    continue;
                if (containedIn(d, parent, module, f.language))
                    add(parent.id, { to: d.id, relation: 'contains', strong: true });
            }
        }
        const order = (a, b) => a.to < b.to ? -1 : a.to > b.to ? 1 : a.relation < b.relation ? -1 : a.relation > b.relation ? 1
            : (a.site?.line ?? 0) - (b.site?.line ?? 0) || (a.site?.col ?? 0) - (b.site?.col ?? 0);
        for (const list of this.out.values())
            list.sort(order);
    }
    edgesFrom(id) {
        return this.out.get(id) ?? [];
    }
}
/**
 * Breadth-first over (declaration, weak-so-far) states from the given roots.
 * A state's first visit is its shortest path.
 */
export function walkFrom(g, roots, rootIndex = i => i) {
    const seen = new Map();
    const queue = [];
    roots.forEach((r, i) => {
        const key = `${r.weak ? 1 : 0}${r.id}`;
        if (!g.decls.has(r.id) || seen.has(key))
            return;
        const prev = r.from !== undefined ? `${r.weak ? 1 : 0}${r.from}` : null;
        if (prev !== null && !seen.has(prev))
            return;
        seen.set(key, prev !== null
            ? { prev, edge: { to: r.id, relation: 'contains', strong: true }, root: rootIndex(i) }
            : { prev: null, edge: null, root: rootIndex(i) });
        queue.push(key);
    });
    for (let head = 0; head < queue.length; head++) {
        const key = queue[head];
        const weak = key[0] === '1';
        const id = key.slice(1);
        const root = seen.get(key).root;
        for (const e of g.edgesFrom(id)) {
            const next = `${weak || !e.strong ? 1 : 0}${e.to}`;
            if (seen.has(next))
                continue;
            seen.set(next, { prev: key, edge: e, root });
            queue.push(next);
        }
    }
    return seen;
}
function pathTo(visits, key, roots) {
    const v = visits.get(key);
    if (!v)
        return null;
    const steps = [];
    for (let k = key; k !== null;) {
        const at = visits.get(k);
        const step = { decl: k.slice(1), via: at.edge ? at.edge.relation : 'entry' };
        if (at.edge?.tier)
            step.tier = at.edge.tier;
        if (at.edge?.site)
            step.site = at.edge.site;
        steps.push(step);
        k = at.prev;
    }
    steps.reverse();
    const e = roots[v.root];
    const entry = { id: e.id, kind: e.kind, certainty: e.certainty };
    if (e.method)
        entry.method = e.method;
    if (e.path)
        entry.path = e.path;
    return { class: key[0] === '1' ? 'weak' : 'strong', entry, steps };
}
const bySite = (a, b) => a.site.file < b.site.file ? -1 : a.site.file > b.site.file ? 1 : a.site.line - b.site.line || a.site.col - b.site.col;
/** Declarations reached in any class from `visits`. */
export function reachedIds(visits) {
    return new Set([...visits.keys()].map(k => k.slice(1)));
}
/** `methodName` of an unresolved site that loads a module by a computed specifier. */
export const COMPUTED_LOAD = '<module>';
/**
 * Unresolved sites in reached bodies that could bind to `d`: a non-external
 * site with `d`'s name, a computed callee, or an unresolved registration.
 * A site with `binds` names only those declarations. A field is named only
 * that way, or by `openFields` (`this[k]`, an escaping `this`).
 * For a module: a module load with a computed specifier.
 */
/** Whether `d` is, or is declared in, one of `types` (a bound registration's types, #1092). */
function inBound(input, d, types) {
    if (types.length === 0)
        return false;
    const set = new Set(types);
    const byId = declIndex(input);
    let cur = d;
    while (cur) {
        if (cur.kind === 'type' && set.has(cur.id))
            return true;
        cur = cur.parent ? byId.get(cur.parent) : undefined;
    }
    return false;
}
const declIndexes = new WeakMap();
function declIndex(input) {
    let m = declIndexes.get(input);
    if (!m) {
        m = new Map();
        for (const f of input.files)
            for (const d of f.decls)
                m.set(d.id, d);
        declIndexes.set(input, m);
    }
    return m;
}
export function couldReach(input, reached, d, boundRegistrations = false) {
    const out = [];
    const pushCall = (u) => {
        out.push({ kind: 'call', from: u.from, methodName: u.methodName, reason: u.reason, site: u.site });
    };
    if (d.kind === 'field') {
        for (const u of input.unresolved) {
            if (u.reason === 'external' || !reached.has(u.from) || !u.binds?.includes(d.id))
                continue;
            pushCall(u);
        }
        for (const o of input.openFields ?? []) {
            if (o.to !== d.id || !reached.has(o.from))
                continue;
            out.push({ kind: 'call', from: o.from, methodName: '<field>', reason: 'dynamic', site: o.site });
        }
        return out.sort(bySite);
    }
    const isModule = d.kind === 'module';
    for (const u of input.unresolved) {
        if (u.reason === 'external' || !reached.has(u.from))
            continue;
        if (u.binds) {
            if (!isModule && u.binds.includes(d.id))
                pushCall(u);
            continue;
        }
        const load = u.methodName === COMPUTED_LOAD;
        if (isModule !== load)
            continue;
        const computed = u.methodName.startsWith('<') || u.methodName.startsWith('(');
        if (computed || u.methodName === d.name)
            pushCall(u);
    }
    if (isModule)
        return out.sort(bySite);
    for (const r of input.unresolvedRegistrations ?? []) {
        if (r.reason !== 'handler-unresolved')
            continue;
        if (r.from !== undefined && !reached.has(r.from))
            continue;
        if (boundRegistrations && r.boundTypes !== undefined && !inBound(input, d, r.boundTypes))
            continue;
        out.push({ kind: 'registration', reason: r.reason, site: r.site });
    }
    return out.sort(bySite);
}
/**
 * Walk roots for entries. An entry's `constructors` (Java: what the runtime
 * that instantiates a registered class runs) are rooted one `contains` step
 * from it. `rootIndex` maps each walk root back to its entry.
 */
export function entryRoots(entries) {
    const roots = [];
    const index = [];
    entries.forEach((e, i) => {
        const weak = e.certainty === 'inferred';
        roots.push({ id: e.id, weak });
        index.push(i);
        for (const c of e.constructors ?? []) {
            roots.push({ id: c, weak, from: e.id });
            index.push(i);
        }
    });
    return { roots, rootIndex: i => index[i] };
}
export function reach(input, options = {}) {
    const rootKinds = [...(options.rootKinds ?? ALL_ENTRY_KINDS.filter(k => k !== 'test'))];
    const max = options.maxUnresolved ?? 5;
    const g = new ReachGraph(input);
    const roots = input.entries.filter(e => rootKinds.includes(e.kind));
    const seeds = entryRoots(roots);
    const visits = walkFrom(g, seeds.roots, seeds.rootIndex);
    const reached = reachedIds(visits);
    const wanted = options.targets ? new Set(options.targets) : null;
    const facts = [];
    for (const f of input.files) {
        for (const d of f.decls) {
            if (wanted && !wanted.has(d.id))
                continue;
            const strong = pathTo(visits, `0${d.id}`, roots);
            const weak = pathTo(visits, `1${d.id}`, roots);
            const sites = strong ? [] : couldReach(input, reached, d, options.boundRegistrations);
            facts.push({
                id: d.id,
                qualified_name: d.qualified_name,
                kind: d.kind,
                file: f.file,
                strong,
                weak,
                unresolved: sites.slice(0, max),
                unresolvedCount: sites.length,
            });
        }
    }
    return { scheme: REACH_SCHEME, ids: 'ids@0.1', rootKinds, partial: [...input.partial], partialFiles: partialFileDetails(input.partial, input.files), facts };
}
/**
 * Backward (declaration, weak-so-far) states from `changed`: every declaration
 * with a path of one edge or more to a changed one, over the reach core's
 * edges reversed. A state's weak flag is set once the path crosses a weak edge.
 */
const reverseIndex = new WeakMap();
function edgesInto(g) {
    let into = reverseIndex.get(g);
    if (into)
        return into;
    into = new Map();
    for (const from of g.decls.keys()) {
        for (const e of g.edgesFrom(from)) {
            const list = into.get(e.to);
            const back = { ...e, to: from };
            if (list)
                list.push(back);
            else
                into.set(e.to, [back]);
        }
    }
    reverseIndex.set(g, into);
    return into;
}
function walkBack(g, changed) {
    const into = edgesInto(g);
    const seen = new Set();
    const queue = [];
    const visit = (key) => { if (!seen.has(key)) {
        seen.add(key);
        queue.push(key);
    } };
    for (const c of changed) {
        for (const e of into.get(c) ?? [])
            visit(`${e.strong ? 0 : 1}${e.to}`);
    }
    for (let head = 0; head < queue.length; head++) {
        const key = queue[head];
        const weak = key[0] === '1';
        for (const e of into.get(key.slice(1)) ?? [])
            visit(`${weak || !e.strong ? 1 : 0}${e.to}`);
    }
    return seen;
}
/**
 * Blast radius: the declarations that reach a changed one,
 * `strong` when an all-strong path does, else `weak`. The changed declarations
 * are not in their own radius. Pass `graph` (built from `input`) to reuse it
 * and its reverse index across many changes.
 */
export function blastRadius(input, changed, graph = new ReachGraph(input)) {
    const seeds = new Set(changed);
    const states = walkBack(graph, seeds);
    const out = new Map();
    for (const key of states) {
        const id = key.slice(1);
        if (seeds.has(id))
            continue;
        if (key[0] === '0')
            out.set(id, 'strong');
        else if (!states.has(`0${id}`))
            out.set(id, 'weak');
    }
    return out;
}
/**
 * Impacted tests: the `test` entries that are changed or reach
 * a changed declaration. `strong` when the entry is not `inferred` and an
 * all-strong path joins them, else `weak`.
 */
export function impactedTests(input, changed, graph = new ReachGraph(input)) {
    const seeds = new Set(changed);
    const states = walkBack(graph, seeds);
    const strongRoot = new Set();
    const anyRoot = new Set();
    for (const e of input.entries) {
        if (e.kind !== 'test')
            continue;
        anyRoot.add(e.id);
        if (e.certainty !== 'inferred')
            strongRoot.add(e.id);
    }
    const out = new Map();
    for (const t of anyRoot) {
        const hit = seeds.has(t) || states.has(`0${t}`) || states.has(`1${t}`);
        if (!hit)
            continue;
        out.set(t, strongRoot.has(t) && (seeds.has(t) || states.has(`0${t}`)) ? 'strong' : 'weak');
    }
    return out;
}
//# sourceMappingURL=reach.js.map