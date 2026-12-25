/**
 * `facts@2` rows from a call graph: a post-pass over the graph the engine
 * already builds (`java-graph@0.1`, or `ts-call-edges@0.1` for TypeScript and
 * JavaScript), the counterpart of `javaGraphFactSet` for the `facts@2`
 * schema. Opt-in: `facts@1` stays the default (`JavaGraphOptions.factsScheme`).
 *
 * Against the `facts@1` post-pass:
 * - every relation that names a file carries the stable file key
 *   (`fileKey(path)`), never a dense index;
 * - a site (`call`, `unresolved`, `ref`, `registration`) carries `rel_line` =
 *   its line minus the start line of the declaration whose body holds it, and
 *   its column, and no file (the file is that declaration's file);
 * - `decl` has no position (`decl_pos` holds it) and gains `name`,
 *   `parent_id`, `type_only`, the two `ids@0.1` flags, `contained` (the
 *   reach walk's `contains` rule, `containedIn`) and `loads_parent` (the
 *   graph's member-initializes-its-class `loads`);
 * - `call.declaring` marks the polymorphic row whose callee is the member the
 *   receiver's static type declares;
 * - `ref` (references), `registration` (unresolved registrations),
 *   `files.partial` and `parse_error` (the first blocking parse error, its
 *   column 0-based) are new.
 *
 * The `#n` re-key of a declaration id two files derive is the `facts@1` one,
 * and it rewrites `parent_id` and every site's declaration as it rewrites
 * `caller_id`. Built as columns, then each relation goes through
 * `canonicalTable` (sorted, duplicates dropped and counted).
 */
import { containedIn } from '../graph-facts/reach.js';
import { digest128 } from '../stable-ids/hash.js';
import { NodeIdWriter, declLocator, locateNodes } from '../stable-ids/nodes.js';
import { STABLE_ID_SCHEME } from '../stable-ids/types.js';
import { compareCodePoints } from './order.js';
import { FACTS_ID_WIDTH } from './schema.js';
import { FACTS2_RELATION_NAMES, FACTS2_RELATIONS, FACTS2_SCHEME, fileKey } from './schema2.js';
import { IdDecoder, allocTable, canonicalTable, dictIndex, keyCollisions } from './table.js';
import { contentHash, factsEntryKind } from './java-facts.js';
/**
 * Polymorphic call edges that are the declaring row of their site. The Java
 * graph sets `via` on the other rows only, so `buildJavaGraph` marks the
 * declaring one here; the TypeScript graph sets `via` on every row of the
 * site, the declaring one included (`via === to`). A mark, not a field, so
 * the graph's JSON is unchanged.
 */
const declaringEdges = new WeakSet();
/** Mark `edge` as the declaring row of its polymorphic site (for `call.declaring`). */
export function markDeclaringEdge(edge) {
    declaringEdges.add(edge);
}
function isDeclaring(e) {
    return e.tier === 'polymorphic' && (e.via === e.to || declaringEdges.has(e));
}
function dict(relation, column) {
    return dictIndex(relation.columns.find(c => c.name === column));
}
function code(d, value, column) {
    const k = d.get(value);
    if (k === undefined)
        throw new Error(`${FACTS2_SCHEME}: ${JSON.stringify(value)} is not in the ${column} vocabulary`);
    return k;
}
/**
 * The twelve `facts@2` relations of a graph, each a canonical set, with the
 * dedupe counts. `inputs` must cover every file of the graph (a file the
 * graph names but the inputs do not is an error, never a silent gap).
 */
function graphFact2Set(graph, inputs, extras) {
    if (graph.ids !== STABLE_ID_SCHEME)
        throw new Error(`${FACTS2_SCHEME}: graph ids are ${String(graph.ids)}, not ${STABLE_ID_SCHEME}`);
    const R = FACTS2_RELATIONS;
    const ids = new IdDecoder();
    const paths = [...new Set(inputs.map(i => i.path))].sort(compareCodePoints);
    const byPath = new Map(inputs.map(i => [i.path, i]));
    const graphFiles = new Map(graph.files.map(f => [f.file, f]));
    for (const f of graph.files)
        if (!byPath.has(f.file))
            throw new Error(`${FACTS2_SCHEME}: ${f.file} is in the graph but not in the inputs`);
    const keys = new Map(paths.map(p => [p, fileKey(p)]));
    const orderedFiles = paths.map(p => graphFiles.get(p)).filter((f) => f !== undefined);
    // Each file's declarations by their engine id, for parents, start lines and site owners.
    const declsOf = new Map(orderedFiles.map(f => [f.file, new Map(f.decls.map(d => [d.id, d]))]));
    const declIn = (file, id) => {
        const d = declsOf.get(file)?.get(id);
        if (!d)
            throw new Error(`${FACTS2_SCHEME}: declaration ${id} is not in ${file}`);
        return d;
    };
    // files
    const files = allocTable(R.files, paths.length);
    let partialCount = 0;
    {
        const languages = dict(R.files, 'language');
        for (let i = 0; i < paths.length; i++) {
            const p = paths[i];
            const g = graphFiles.get(p);
            const language = g?.language ?? extras.language;
            if (language === undefined)
                throw new Error(`${FACTS2_SCHEME}: ${p} is in the inputs but not in the graph`);
            files[0].set(keys.get(p), i * FACTS_ID_WIDTH);
            files[1][i] = p;
            files[2].set(contentHash(byPath.get(p).code), i * FACTS_ID_WIDTH);
            files[3][i] = code(languages, language, 'language');
            if (g?.partial) {
                files[4][i] = 1;
                partialCount++;
            }
        }
    }
    // parse_error — one row per partial file.
    const parseError = allocTable(R.parse_error, partialCount);
    {
        let i = 0;
        for (const f of orderedFiles) {
            if (!f.partial)
                continue;
            const e = f.parseError;
            if (!e)
                throw new Error(`${FACTS2_SCHEME}: ${f.file} is partial but has no parse error`);
            parseError[0].set(keys.get(f.file), i * FACTS_ID_WIDTH);
            parseError[1][i] = e.line;
            // The engine's parse-error column is 1-based; every column in facts@2 is 0-based.
            parseError[2][i] = Math.max(0, e.column - 1);
            parseError[3][i] = e.nodeKind;
            parseError[4][i] = e.parent;
            i++;
        }
    }
    // decl and decl_pos — in file order (code point), the order the duplicate rule counts in.
    const declCount = orderedFiles.reduce((n, f) => n + f.decls.length, 0);
    const decl = allocTable(R.decl, declCount);
    const declPos = allocTable(R.decl_pos, declCount);
    const rekey = new Map();
    const rekeyed = (file, id) => (rekey.size > 0 ? rekey.get(file)?.get(id)?.id ?? id : id);
    {
        const kinds = dict(R.decl, 'kind');
        const typeOnly = new Set(graph.typeOnly);
        const loads = new Set((extras.loads ?? []).map(l => `${l.from}\n${l.to}`));
        const seen = new Map();
        let i = 0;
        for (const f of orderedFiles) {
            const file = keys.get(f.file);
            const byId = declsOf.get(f.file);
            const module = f.decls[0];
            for (const d of f.decls) {
                let id = d.id;
                let qualifiedName = d.qualified_name;
                const n = (seen.get(d.id) ?? 0) + 1;
                seen.set(d.id, n);
                if (n > 1) {
                    qualifiedName = `${d.qualified_name}#${n}`;
                    id = digest128([STABLE_ID_SCHEME, f.language, d.kind, qualifiedName, d.signature]);
                    let m = rekey.get(f.file);
                    if (!m)
                        rekey.set(f.file, (m = new Map()));
                    m.set(d.id, { id, qualifiedName });
                }
                const o = i * FACTS_ID_WIDTH;
                const parent = d.parent === null ? undefined : byId.get(d.parent);
                ids.put(id, decl[0], o);
                decl[1][i] = code(kinds, d.kind, 'kind');
                decl[2][i] = d.name;
                decl[3][i] = qualifiedName;
                decl[4][i] = d.signature;
                decl[5].set(file, o);
                // No nulls in facts@2: all-zero bytes for a module's parent and for a missing body hash (the arrays start zeroed).
                if (d.parent !== null)
                    ids.put(rekeyed(f.file, d.parent), decl[6], o);
                if (d.body_hash)
                    ids.put(d.body_hash, decl[7], o);
                decl[8][i] = typeOnly.has(d.id) ? 1 : 0;
                decl[9][i] = d.flags.includes('unstable:anonymous') ? 1 : 0;
                decl[10][i] = d.flags.includes('unstable:duplicate') || n > 1 ? 1 : 0;
                decl[11][i] = d !== module && parent !== undefined && containedIn(d, parent, module, f.language) ? 1 : 0;
                decl[12][i] = d.parent !== null && loads.has(`${d.id}\n${d.parent}`) ? 1 : 0;
                ids.put(id, declPos[0], o);
                declPos[1][i] = d.start_line;
                declPos[2][i] = d.end_line;
                declPos[3][i] = d.start_column;
                declPos[4][i] = d.end_column;
                i++;
            }
        }
    }
    /** The site's line relative to the start line of `owner`, the declaration (in the site's file) whose body holds it. */
    const relLine = (site, owner) => {
        const start = declIn(site.file, owner).start_line;
        const rel = site.line - start;
        if (rel < 0)
            throw new Error(`${FACTS2_SCHEME}: a site at ${site.file}:${site.line} lies above its declaration's start line ${start}`);
        return rel;
    };
    // call
    const call = allocTable(R.call, graph.edges.length);
    {
        const tiers = dict(R.call, 'tier');
        for (let i = 0; i < graph.edges.length; i++) {
            const e = graph.edges[i];
            ids.put(rekeyed(e.site.file, e.from), call[0], i * FACTS_ID_WIDTH);
            ids.put(e.to, call[1], i * FACTS_ID_WIDTH);
            call[2][i] = code(tiers, e.tier, 'tier');
            call[3][i] = e.methodName;
            call[4][i] = relLine(e.site, e.from);
            call[5][i] = e.site.col;
            call[6][i] = isDeclaring(e) ? 1 : 0;
        }
    }
    // unresolved
    const unresolved = allocTable(R.unresolved, graph.unresolved.length);
    {
        const reasons = dict(R.unresolved, 'reason');
        for (let i = 0; i < graph.unresolved.length; i++) {
            const u = graph.unresolved[i];
            ids.put(rekeyed(u.site.file, u.from), unresolved[0], i * FACTS_ID_WIDTH);
            unresolved[1][i] = code(reasons, u.reason, 'reason');
            // No nulls in facts@2: the empty string when the receiver is unknown.
            unresolved[2][i] = u.receiver ?? '';
            unresolved[3][i] = u.methodName;
            unresolved[4][i] = relLine(u.site, u.from);
            unresolved[5][i] = u.site.col;
        }
    }
    // ref
    const ref = allocTable(R.ref, graph.references.length);
    for (let i = 0; i < graph.references.length; i++) {
        const r = graph.references[i];
        ids.put(rekeyed(r.site.file, r.from), ref[0], i * FACTS_ID_WIDTH);
        ids.put(r.to, ref[1], i * FACTS_ID_WIDTH);
        ref[2][i] = relLine(r.site, r.from);
        ref[3][i] = r.site.col;
    }
    // registration — `from` as the engine gives it (Java), else the innermost declaration enclosing the site.
    // A name a registering file gives (`manifest-unresolved` at a site in a manifest or descriptor, not a
    // source file of the graph) has no enclosing body to key it by: it stays in the graph's
    // `unresolvedRegistrations` and is not a `registration` row.
    const regs = graph.unresolvedRegistrations.filter(r => r.reason !== 'manifest-unresolved' || graphFiles.has(r.site.file));
    const registration = allocTable(R.registration, regs.length);
    {
        const reasons = dict(R.registration, 'reason');
        const locators = new Map();
        const owner = (site) => {
            const f = graphFiles.get(site.file);
            if (!f)
                throw new Error(`${FACTS2_SCHEME}: a registration in ${site.file}, which is not in the graph`);
            let at = locators.get(site.file);
            if (!at)
                locators.set(site.file, (at = declLocator(f)));
            return (at(site.line, site.col) ?? f.decls[0]).id;
        };
        for (let i = 0; i < regs.length; i++) {
            const reg = regs[i];
            const from = reg.from ?? owner(reg.site);
            ids.put(rekeyed(reg.site.file, from), registration[0], i * FACTS_ID_WIDTH);
            registration[1][i] = code(reasons, reg.reason, 'reason');
            registration[2][i] = reg.evidence;
            registration[3][i] = relLine(reg.site, from);
            registration[4][i] = reg.site.col;
        }
    }
    // flow — def-use edges on fixed-width node ids, as in facts@1.
    const flowCapacity = orderedFiles.reduce((n, f) => n + (byPath.get(f.file).dfg?.uses.length ?? 0), 0);
    const flow = allocTable(R.flow, flowCapacity);
    let flowCount = 0;
    if (flowCapacity > 0) {
        const defUse = code(dict(R.flow, 'kind'), 'def-use', 'kind');
        const writer = new NodeIdWriter();
        const from = flow[0];
        const to = flow[1];
        const kinds = flow[2];
        for (const f of orderedFiles) {
            const dfg = byPath.get(f.file).dfg;
            if (!dfg || dfg.uses.length === 0)
                continue;
            const fileRekey = rekey.get(f.file);
            const bodyId = (d) => {
                const r = fileRekey?.get(d.id);
                return r ? `${r.id}.${d.body_hash}` : d.body_id;
            };
            const defs = locateNodes(f, dfg.defs, (d, at) => at(d.line, d.column));
            const defIds = new Uint8Array(defs.length * FACTS_ID_WIDTH);
            const defAt = new Map();
            for (let i = 0; i < defs.length; i++) {
                const n = defs[i];
                if (n === null)
                    continue;
                writer.forBody(bodyId(n.decl), 'def');
                writer.write(n.ordinal, defIds, i * FACTS_ID_WIDTH);
                defAt.set(dfg.defs[i].id, i * FACTS_ID_WIDTH);
            }
            const uses = locateNodes(f, dfg.uses, (u, at) => at(u.line, u.column));
            for (let i = 0; i < uses.length; i++) {
                const n = uses[i];
                const u = dfg.uses[i];
                if (n === null || u.def_id === null)
                    continue;
                const d = defAt.get(u.def_id);
                if (d === undefined)
                    continue;
                const o = flowCount * FACTS_ID_WIDTH;
                for (let k = 0; k < FACTS_ID_WIDTH; k++)
                    from[o + k] = defIds[d + k];
                writer.forBody(bodyId(n.decl), 'use');
                writer.write(n.ordinal, to, o);
                kinds[flowCount] = defUse;
                flowCount++;
            }
        }
    }
    // imports
    const importCount = paths.reduce((n, p) => n + byPath.get(p).imports.length, 0);
    const imports = allocTable(R.imports, importCount);
    {
        let i = 0;
        for (const p of paths) {
            const file = keys.get(p);
            for (const imp of byPath.get(p).imports) {
                imports[0].set(file, i * FACTS_ID_WIDTH);
                imports[1][i] = imp.target;
                imports[2][i] = imp.wildcard ? 1 : 0;
                i++;
            }
        }
    }
    // entries
    const entries = allocTable(R.entries, graph.entries.length);
    {
        const kinds = dict(R.entries, 'kind');
        const certainties = dict(R.entries, 'certainty');
        for (let i = 0; i < graph.entries.length; i++) {
            const e = graph.entries[i];
            ids.put(e.id, entries[0], i * FACTS_ID_WIDTH);
            entries[1][i] = code(kinds, factsEntryKind(e.kind), 'kind');
            entries[2][i] = e.evidence;
            entries[3][i] = code(certainties, e.certainty, 'certainty');
        }
    }
    const raw = {
        files: { columns: files, length: paths.length },
        decl: { columns: decl, length: declCount },
        decl_pos: { columns: declPos, length: declCount },
        call: { columns: call, length: graph.edges.length },
        unresolved: { columns: unresolved, length: graph.unresolved.length },
        ref: { columns: ref, length: graph.references.length },
        registration: { columns: registration, length: regs.length },
        parse_error: { columns: parseError, length: partialCount },
        flow: { columns: flow, length: flowCount },
        imports: { columns: imports, length: importCount },
        entries: { columns: entries, length: graph.entries.length },
        moved: { columns: allocTable(R.moved, 0), length: 0 },
    };
    const relations = {};
    const duplicatesDropped = {};
    for (const name of FACTS2_RELATION_NAMES) {
        const { table, duplicatesDropped: dropped } = canonicalTable(R[name], raw[name].columns, raw[name].length);
        relations[name] = table;
        duplicatesDropped[name] = dropped;
    }
    // Two paths with one key (a 128-bit collision) must fail, never merge.
    if (keyCollisions(R.files, relations.files) > 0)
        throw new Error(`${FACTS2_SCHEME}: two paths share a file key`);
    return { relations, duplicatesDropped };
}
/**
 * The `facts@2` relations of a `java-graph@0.1` graph. Every file the graph
 * holds must be in `inputs`; an input the graph does not hold is written as a
 * Java file with no declarations.
 */
export function javaGraphFact2Set(graph, inputs) {
    return graphFact2Set(graph, inputs, { loads: graph.loads, language: 'java' });
}
/**
 * The `facts@2` relations of a `ts-call-edges@0.1` graph (TypeScript and
 * JavaScript). Every file the graph holds must be in `inputs`, and every
 * input must be a file of the graph. The TypeScript-only edges (field uses,
 * module imports and loads) have no relation in `facts@2`; `imports` holds
 * whatever the inputs list.
 */
export function tsGraphFact2Set(graph, inputs) {
    return graphFact2Set(graph, inputs, {});
}
//# sourceMappingURL=facts2.js.map