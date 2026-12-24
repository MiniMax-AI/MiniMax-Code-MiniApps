/**
 * The dead-code answer (`dead-code@0.1`): per declaration, whether any
 * entry point can reach it, how strongly, and whether a test does.
 *
 * - `live` — a strong path exists.
 * - `may-be-live` — no strong path, but a weak path, an unresolved site that
 *   could reach it, or a file that did not parse and could reach it (its
 *   calls are missing: anything in it, in a module it imports, or reachable
 *   from those over any edge).
 *   `reasons` says which; the paths and sites are on the fact.
 * - `dead` — none of these. Only this verdict claims anything.
 *
 * Test reach is computed separately from `test` roots: code that only tests
 * reach is dead product code (`reachedByTest` tells the caller which tests
 * exercise it). Declarations in test files, and declarations that exist only
 * for the type checker, are left out of the answer.
 */
import { ALL_ENTRY_KINDS, ReachGraph, entryRoots, reach, reachedIds, walkFrom } from './reach.js';
export const DEAD_CODE_SCHEME = 'dead-code@0.1';
function verdictRank(v) {
    return v === 'dead' ? 0 : v === 'may-be-live' ? 1 : 2;
}
function buildDeclParentChildren(input) {
    const parent = new Map();
    const children = new Map();
    for (const f of input.files) {
        for (const d of f.decls) {
            parent.set(d.id, d.parent);
            if (d.parent) {
                const list = children.get(d.parent) ?? [];
                list.push(d.id);
                children.set(d.parent, list);
            }
        }
    }
    return { parent, children };
}
function descendantIds(root, children) {
    const out = [];
    const stack = [...(children.get(root) ?? [])];
    while (stack.length > 0) {
        const id = stack.pop();
        out.push(id);
        stack.push(...(children.get(id) ?? []));
    }
    return out;
}
/**
 * A module or type cannot be `dead` when a member is `may-be-live` or `live` (#1288 / cognium-ai#952).
 * A field a reached body can read through `this[k]` or an escaping `this` is already
 * `may-be-live` (it is named by that site). A field of a type with a `may-be-live`
 * method follows the type too. A module-level field follows its module (#1311).
 */
function promoteMemberConsistentVerdicts(facts, input) {
    const byId = new Map(facts.map(f => [f.id, f]));
    const { parent, children } = buildDeclParentChildren(input);
    for (const fact of facts) {
        if ((fact.kind !== 'module' && fact.kind !== 'type') || fact.verdict !== 'dead')
            continue;
        for (const did of descendantIds(fact.id, children)) {
            const child = byId.get(did);
            if (child && verdictRank(child.verdict) > 0) {
                fact.verdict = 'may-be-live';
                const reason = child.reasons.includes('unresolved-sites') ? 'unresolved-sites' : 'weak-path';
                if (!fact.reasons.includes(reason))
                    fact.reasons.push(reason);
                break;
            }
        }
    }
    for (const fact of facts) {
        if (fact.kind !== 'field' || fact.verdict !== 'dead')
            continue;
        const parentId = parent.get(fact.id);
        if (!parentId)
            continue;
        const typeFact = byId.get(parentId);
        if (!typeFact)
            continue;
        // #1311 part 1: a module-level field is the module's initializer and runs when the module is
        // loaded, so it follows the module (lifted above when a member may run). A live module's
        // fields are already live; a dead module's stay dead.
        if (typeFact.kind === 'module') {
            if (typeFact.verdict === 'may-be-live') {
                fact.verdict = 'may-be-live';
                for (const r of typeFact.reasons)
                    if (!fact.reasons.includes(r))
                        fact.reasons.push(r);
            }
            continue;
        }
        if (typeFact.kind !== 'type')
            continue;
        const hasMayBeLiveMethod = (children.get(parentId) ?? []).some(sid => {
            const s = byId.get(sid);
            return (s !== undefined &&
                (s.kind === 'method' || s.kind === 'function') &&
                s.verdict === 'may-be-live');
        });
        if (hasMayBeLiveMethod) {
            fact.verdict = 'may-be-live';
            if (!fact.reasons.includes('unresolved-sites'))
                fact.reasons.push('unresolved-sites');
        }
    }
}
function resummary(facts) {
    const summary = { live: 0, 'may-be-live': 0, dead: 0, reachedByTestOnly: 0 };
    for (const f of facts) {
        summary[f.verdict]++;
        if (f.verdict === 'dead' && f.reachedByTest)
            summary.reachedByTestOnly++;
    }
    return summary;
}
/** Container ids reported dead while a descendant is not dead (#1288 invariant). */
export function deadCodeConsistencyViolations(facts, input) {
    const byId = new Map(facts.map(f => [f.id, f]));
    const { children } = buildDeclParentChildren(input);
    const violations = [];
    for (const fact of facts) {
        if (fact.kind !== 'module' && fact.kind !== 'type')
            continue;
        if (fact.verdict !== 'dead')
            continue;
        for (const did of descendantIds(fact.id, children)) {
            const child = byId.get(did);
            if (child && child.verdict !== 'dead') {
                violations.push(fact.id);
                break;
            }
        }
    }
    return violations;
}
export function deadCode(input, options = {}) {
    const product = reach(input, { rootKinds: options.rootKinds ?? ALL_ENTRY_KINDS.filter(k => k !== 'test'), maxUnresolved: options.maxUnresolved, boundRegistrations: options.boundRegistrations });
    // Test reach: every path class counts — a test that reaches it only through an inferred call still exercises it.
    const g = new ReachGraph(input);
    const testRoots = input.entries.filter(e => e.kind === 'test');
    const testSeeds = entryRoots(testRoots);
    const testVisits = walkFrom(g, testSeeds.roots, testSeeds.rootIndex);
    const byTest = reachedIds(testVisits);
    const firstTest = (id) => {
        const v = testVisits.get(`0${id}`) ?? testVisits.get(`1${id}`);
        return v ? testRoots[v.root].id : undefined;
    };
    const typeOnly = new Set([...(options.typeOnly ?? []), ...(input.typeOnly ?? [])]);
    const testFiles = new Set(input.entries.filter(e => e.kind === 'test').map(e => e.file));
    const isTestFile = (file) => testFiles.has(file) || (options.testFile?.test(file) ?? false);
    const partialReach = partialScope(g, input);
    const facts = [];
    const summary = { live: 0, 'may-be-live': 0, dead: 0, reachedByTestOnly: 0 };
    for (const f of product.facts) {
        if (typeOnly.has(f.id) || isTestFile(f.file))
            continue;
        const reasons = [];
        if (!f.strong) {
            if (f.weak)
                reasons.push('weak-path');
            if (f.unresolvedCount > 0)
                reasons.push('unresolved-sites');
            if (partialReach.has(f.id))
                reasons.push('partial-files');
        }
        const verdict = f.strong ? 'live' : reasons.length > 0 ? 'may-be-live' : 'dead';
        const reachedByTest = byTest.has(f.id);
        const fact = { ...f, verdict, reasons, reachedByTest };
        const t = reachedByTest ? firstTest(f.id) : undefined;
        if (t)
            fact.test = t;
        facts.push(fact);
        summary[verdict]++;
        if (verdict === 'dead' && reachedByTest)
            summary.reachedByTestOnly++;
    }
    promoteMemberConsistentVerdicts(facts, input);
    const finalSummary = resummary(facts);
    return {
        scheme: DEAD_CODE_SCHEME,
        ids: 'ids@0.1',
        rootKinds: product.rootKinds,
        partial: product.partial,
        partialFiles: product.partialFiles,
        facts,
        summary: finalSummary,
    };
}
/**
 * What files that did not parse could reach: their own declarations, the
 * modules they import or load, and everything reachable from those over any
 * edge. A missing call site can only run what its file can name, so the rest
 * of the tree keeps its verdict.
 */
export function partialScope(g, input) {
    if (input.partial.length === 0)
        return new Set();
    const partial = new Set(input.partial);
    const declFile = new Map();
    for (const f of input.files)
        for (const d of f.decls)
            declFile.set(d.id, f.file);
    const seedFiles = new Set(partial);
    for (const i of [...(input.imports ?? []), ...(input.loads ?? [])]) {
        const from = declFile.get(i.from);
        const to = declFile.get(i.to);
        if (from && to && partial.has(from))
            seedFiles.add(to);
    }
    const seeds = [];
    for (const f of input.files)
        if (seedFiles.has(f.file))
            for (const d of f.decls)
                seeds.push({ id: d.id, weak: true });
    return reachedIds(walkFrom(g, seeds));
}
//# sourceMappingURL=dead-code.js.map