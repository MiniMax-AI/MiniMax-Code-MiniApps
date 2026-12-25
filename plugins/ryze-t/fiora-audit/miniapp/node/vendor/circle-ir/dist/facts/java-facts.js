/**
 * `facts@1` rows from a `java-graph@0.1` graph: a post-pass over today's
 * structures. The graph is a view of the
 * same facts, so every count here equals one of the graph's *before* the set
 * dedupe: `decl` rows = declarations over `files`, `call` = `edges`,
 * `unresolved` = `unresolved`, `entries` = `entries`, `files` = `files`,
 * `imports` = the files' import declarations, `flow` = the DFG uses with a
 * reaching definition; the manifest's `duplicates_dropped` is the
 * difference. `moved` is empty from one snapshot (see `schemas/facts@1.json`).
 *
 * `flow` rows are keyed by `ids@0.1` node ids in their fixed-width form
 * (`nodeIdBytes`): each DFG def and use is placed in the innermost
 * declaration body enclosing it and numbered there (`locateNodes`), so an
 * edit to one method leaves every other method's flow rows unchanged.
 *
 * Built as columns, never as row objects: each relation's typed arrays are
 * filled straight from the graph, then `canonicalTable` sorts one index
 * permutation, drops duplicates and gathers.
 */
import { blake3, digest128 } from '../stable-ids/hash.js';
import { NodeIdWriter, locateNodes } from '../stable-ids/nodes.js';
import { STABLE_ID_SCHEME } from '../stable-ids/types.js';
import { compareCodePoints } from './order.js';
import { FACTS_ID_WIDTH, FACTS_RELATION_NAMES, FACTS_RELATIONS, } from './schema.js';
import { IdDecoder, allocTable, canonicalTable, dictIndex } from './table.js';
const encoder = new TextEncoder();
/** blake3 of the UTF-8 bytes, first 16. */
export function contentHash(code) {
    return blake3(encoder.encode(code)).subarray(0, FACTS_ID_WIDTH);
}
/** The engine's `entry-index@0.1` kind as the `facts@1` vocabulary writes it: `bean` is `di`. */
export function factsEntryKind(kind) {
    return kind === 'bean' ? 'di' : kind;
}
function dict(relation, column) {
    return dictIndex(relation.columns.find(c => c.name === column));
}
function code(d, value, column) {
    const k = d.get(value);
    if (k === undefined)
        throw new Error(`facts@1: ${JSON.stringify(value)} is not in the ${column} vocabulary`);
    return k;
}
/**
 * The eight relations, each a canonical set, with the dedupe counts
 * (`FactSet`). `inputs` must cover every file of the graph (a file the graph
 * names but the inputs do not is an error, never a silent gap). File ids are
 * the 0-based positions in the code-point-sorted path list.
 */
export function javaGraphFactSet(graph, inputs) {
    if (graph.ids !== 'ids@0.1')
        throw new Error(`facts@1: graph ids are ${String(graph.ids)}, not ids@0.1`);
    const paths = [...new Set(inputs.map(i => i.path))].sort(compareCodePoints);
    const fileId = new Map(paths.map((p, i) => [p, i]));
    const byPath = new Map(inputs.map(i => [i.path, i]));
    const fid = (path) => {
        const id = fileId.get(path);
        if (id === undefined)
            throw new Error(`facts@1: ${path} is in the graph but not in the inputs`);
        return id;
    };
    const R = FACTS_RELATIONS;
    const ids = new IdDecoder();
    // files
    const files = allocTable(R.files, paths.length);
    {
        const language = code(dict(R.files, 'language'), 'java', 'language');
        for (let i = 0; i < paths.length; i++) {
            files[0][i] = i;
            files[1][i] = paths[i];
            files[2].set(contentHash(byPath.get(paths[i]).code), i * FACTS_ID_WIDTH);
            files[3][i] = language;
        }
    }
    // decl — in file order (code point), the order the duplicate rule counts in.
    const graphFiles = new Map(graph.files.map(f => [f.file, f]));
    const orderedFiles = paths.map(p => graphFiles.get(p)).filter((f) => f !== undefined);
    for (const f of graph.files)
        if (!fileId.has(f.file))
            fid(f.file);
    const declCount = orderedFiles.reduce((n, f) => n + f.decls.length, 0);
    const decl = allocTable(R.decl, declCount);
    const rekey = new Map();
    {
        const kinds = dict(R.decl, 'kind');
        const seen = new Map();
        let i = 0;
        for (const f of orderedFiles) {
            const file = fid(f.file);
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
                ids.put(id, decl[0], i * FACTS_ID_WIDTH);
                decl[1][i] = code(kinds, d.kind, 'kind');
                decl[2][i] = qualifiedName;
                decl[3][i] = d.signature;
                decl[4][i] = file;
                decl[5][i] = d.start_line;
                // No nulls in facts@1: all-zero bytes when the engine derived no body hash (the array starts zeroed).
                if (d.body_hash)
                    ids.put(d.body_hash, decl[6], i * FACTS_ID_WIDTH);
                i++;
            }
        }
    }
    const callerId = (file, id) => (rekey.size > 0 ? rekey.get(file)?.get(id)?.id ?? id : id);
    // flow — def-use edges on fixed-width node ids, one row per DFG use with a
    // reaching definition the same file holds.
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
            const rekeyed = rekey.get(f.file);
            const bodyId = (d) => {
                const r = rekeyed?.get(d.id);
                return r ? `${r.id}.${d.body_hash}` : d.body_id;
            };
            // Every def's node id, once; `defAt[def.id]` is its offset in `defIds`, −1 when the def has no body.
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
    // call
    const call = allocTable(R.call, graph.edges.length);
    {
        const tiers = dict(R.call, 'tier');
        for (let i = 0; i < graph.edges.length; i++) {
            const e = graph.edges[i];
            ids.put(callerId(e.site.file, e.from), call[0], i * FACTS_ID_WIDTH);
            ids.put(e.to, call[1], i * FACTS_ID_WIDTH);
            call[2][i] = code(tiers, e.tier, 'tier');
            call[3][i] = e.methodName;
            call[4][i] = fid(e.site.file);
            call[5][i] = e.site.line;
            call[6][i] = e.site.col;
        }
    }
    // unresolved
    const unresolved = allocTable(R.unresolved, graph.unresolved.length);
    {
        const reasons = dict(R.unresolved, 'reason');
        for (let i = 0; i < graph.unresolved.length; i++) {
            const u = graph.unresolved[i];
            ids.put(callerId(u.site.file, u.from), unresolved[0], i * FACTS_ID_WIDTH);
            unresolved[1][i] = code(reasons, u.reason, 'reason');
            // No nulls in facts@1: the empty string when the receiver is unknown.
            unresolved[2][i] = u.receiver ?? '';
            unresolved[3][i] = u.methodName;
            unresolved[4][i] = fid(u.site.file);
            unresolved[5][i] = u.site.line;
            unresolved[6][i] = u.site.col;
        }
    }
    // imports
    const importCount = paths.reduce((n, p) => n + byPath.get(p).imports.length, 0);
    const imports = allocTable(R.imports, importCount);
    {
        let i = 0;
        for (const p of paths) {
            const file = fid(p);
            for (const imp of byPath.get(p).imports) {
                imports[0][i] = file;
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
        call: { columns: call, length: graph.edges.length },
        unresolved: { columns: unresolved, length: graph.unresolved.length },
        flow: { columns: flow, length: flowCount },
        imports: { columns: imports, length: importCount },
        entries: { columns: entries, length: graph.entries.length },
        moved: { columns: allocTable(R.moved, 0), length: 0 },
    };
    const relations = {};
    const duplicatesDropped = {};
    for (const name of FACTS_RELATION_NAMES) {
        const { table, duplicatesDropped: dropped } = canonicalTable(R[name], raw[name].columns, raw[name].length);
        relations[name] = table;
        duplicatesDropped[name] = dropped;
    }
    return { relations, duplicatesDropped };
}
/** The eight relations as canonical sets (`javaGraphFactSet` without the dedupe counts). */
export function javaGraphFacts(graph, inputs) {
    return javaGraphFactSet(graph, inputs).relations;
}
//# sourceMappingURL=java-facts.js.map