/**
 * `removal-reach` (`removal-reach@0.1`): for each declaration removed
 * between a base and a head, whether the base could reach it.
 *
 * Removed = `diffStableIds(base, head)` minus settled moves and renames
 * (`detectMoves`): a declaration that moved is not a removal. A removal that
 * only a move *candidate* explains stays a removal and carries the candidate.
 *
 * Per removed declaration, at the **base**: one strong path if any, one weak
 * path if any, and the unresolved sites that could reach it. The consumer
 * decides: a strong path means live code was removed; no strong path but a
 * weak path or an unresolved site means "may be live"; nothing means the
 * removal was unreachable. Files that do not parse at either pin are listed
 * in `partial[]`.
 */
import { digest128 } from '../stable-ids/hash.js';
import { detectMoves } from '../stable-ids/moves.js';
import { ALL_ENTRY_KINDS, partialFileDetails, reach } from './reach.js';
export const REMOVAL_REACH_SCHEME = 'removal-reach@0.1';
/** A stable digest of an entry list: order-independent, 26 base32 characters. */
export function entryIndexDigest(entries) {
    const rows = entries
        .map(e => [e.id, e.kind, e.certainty, e.method ?? '', e.path ?? '', e.file, String(e.line)].join('\u0001'))
        .sort();
    return digest128(['entry-index@0.1', ...rows]);
}
/**
 * `base` is the reach input at the base pin (e.g. `buildTsCallGraph` over
 * the base files); `head` is the stable ids at the head pin.
 */
export function removalReach(base, head, options = {}) {
    const rootKinds = [...(options.rootKinds ?? ALL_ENTRY_KINDS.filter(k => k !== 'test'))];
    const moves = detectMoves(base.files, head, options.moves);
    const removedIds = moves.diff.removed.map(d => d.id);
    const facts = reach(base, { rootKinds, targets: removedIds, maxUnresolved: options.maxUnresolved, boundRegistrations: options.boundRegistrations });
    const candidates = new Map();
    for (const c of moves.candidates) {
        const list = candidates.get(c.from.id) ?? [];
        list.push({ evidence: c.evidence, relation: c.relation, similarity: c.similarity, to: c.to.id });
        candidates.set(c.from.id, list);
    }
    const partial = [...new Set([...base.partial, ...head.filter(f => f.partial).map(f => f.file)])].sort();
    return {
        scheme: REMOVAL_REACH_SCHEME,
        ids: 'ids@0.1',
        rootKinds,
        entryIndexDigest: entryIndexDigest(base.entries),
        partial,
        partialFiles: partialFileDetails(partial, [...base.files, ...head.filter(f => f.partial)]),
        moved: moves.moves.map(m => ({ from: m.from.id, to: m.to.id, relation: m.relation, evidence: m.evidence })),
        removed: facts.facts.map(f => ({
            id: f.id,
            qualified_name: f.qualified_name,
            kind: f.kind,
            file: f.file,
            strong: f.strong,
            weak: f.weak,
            unresolved: f.unresolved,
            unresolvedCount: f.unresolvedCount,
            moveCandidates: candidates.get(f.id) ?? [],
        })),
    };
}
//# sourceMappingURL=removal-reach.js.map