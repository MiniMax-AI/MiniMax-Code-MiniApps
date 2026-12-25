/**
 * Moves and renames between two versions, as facts (`ids@0.1`).
 *
 * `diffStableIds` leaves a moved or renamed declaration as one removal plus
 * one addition. This pairs them, in three steps over what is still unpaired:
 *
 * 1. **Equal body hash** — settles. The pair must be unique on both sides
 *    (one removed and one added declaration of the same kind with that
 *    hash) and the body must have at least `minTokens` normalized tokens;
 *    a smaller or shared body is reported as a candidate, never a fact —
 *    unless a settled pair vouches for it: a container settles when one of
 *    its members settled into the counterpart (`members`), and a member
 *    follows its settled container when the counterpart has the same local
 *    name, kind, signature and body (`enclosing`).
 * 2. **Same kind and qualified name, new signature** — settles as
 *    `signature-changed` when exactly one removed and one added
 *    declaration share them (declarations flagged `unstable:duplicate` are
 *    left out).
 * 3. **Similar body** — candidates only (signal): token-bigram similarity at
 *    or above `similarityBar`, with the caller sets compared when the caller
 *    supplies them. A candidate whose caller sets differ is dropped.
 *
 * Anything not paired stays removed and added, so a missed move costs a
 * "removed + added", never a wrong match.
 */
import { diffStableIds } from './diff.js';
import { STABLE_ID_SCHEME } from './types.js';
/** The qualified name of the enclosing scope: everything before the declaration's own name. */
function enclosing(d) {
    const q = d.qualified_name.replace(/#\d+$/, '');
    if (d.parent === null)
        return '';
    const at = q.lastIndexOf(d.name);
    return at > 0 ? q.slice(0, at) : q;
}
function relationOf(from, to) {
    // A module is named by its path: a new name is a move of the file.
    if (from.kind === 'module' && from.parent === null)
        return 'moved';
    const renamed = from.name !== to.name;
    const moved = enclosing(from) !== enclosing(to);
    if (renamed && moved)
        return 'moved-renamed';
    if (renamed)
        return 'renamed';
    if (moved)
        return 'moved';
    return 'signature-changed';
}
function groupBy(decls, key) {
    const m = new Map();
    for (const d of decls) {
        const k = key(d);
        const list = m.get(k);
        if (list)
            list.push(d);
        else
            m.set(k, [d]);
    }
    return m;
}
function bigrams(tokens) {
    const m = new Map();
    for (let i = 0; i + 1 < tokens.length; i++) {
        const k = tokens[i] + '\u0000' + tokens[i + 1];
        m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
}
/** Dice coefficient over token-bigram multisets. */
export function bodySimilarity(a, b) {
    if (a.length < 2 || b.length < 2)
        return a.length === b.length && a.every((t, i) => t === b[i]) ? 1 : 0;
    const x = bigrams(a);
    const y = bigrams(b);
    let shared = 0;
    for (const [k, n] of x)
        shared += Math.min(n, y.get(k) ?? 0);
    return (2 * shared) / (a.length - 1 + (b.length - 1));
}
/** Shared-body groups larger than this (removed × added) yield no candidates. */
const MAX_AMBIGUOUS = 25;
const round4 = (n) => Math.round(n * 10000) / 10000;
function byIds(a, b) {
    return a.from.id < b.from.id ? -1 : a.from.id > b.from.id ? 1 : a.to.id < b.to.id ? -1 : a.to.id > b.to.id ? 1 : 0;
}
/** Pair the removed and added declarations of two versions. */
export function detectMoves(before, after, options = {}) {
    const minTokens = options.minTokens ?? 12;
    const bar = options.similarityBar ?? 0.8;
    const diff = diffStableIds(before, after);
    const removed = new Set(diff.removed);
    const added = new Set(diff.added);
    const moves = [];
    const candidates = [];
    const settle = (from, to, evidence) => {
        removed.delete(from);
        added.delete(to);
        const move = { scheme: STABLE_ID_SCHEME, relation: relationOf(from, to), evidence, from, to };
        if (options.base !== undefined)
            move.base = options.base;
        if (options.head !== undefined)
            move.head = options.head;
        moves.push(move);
    };
    // 1. Equal body hash, unique on both sides.
    const hashKey = (d) => `${d.kind}\u0000${d.body_hash}`;
    const removedByHash = groupBy([...removed], hashKey);
    const addedByHash = groupBy([...added], hashKey);
    const hashPaired = new Set();
    const small = [];
    const ambiguous = [];
    for (const [k, olds] of removedByHash) {
        const news = addedByHash.get(k);
        if (!news)
            continue;
        if (olds.length === 1 && news.length === 1) {
            const [from] = olds;
            const [to] = news;
            if (from.token_count >= minTokens)
                settle(from, to, 'body-hash');
            else
                small.push({ relation: relationOf(from, to), evidence: 'body-hash-small', from, to, similarity: 1, callers: 'unknown' });
            hashPaired.add(from).add(to);
            continue;
        }
        // Shared bodies (often trivial ones): every pairing is a candidate, up
        // to a bound; later steps may still settle one of them.
        if (olds.length * news.length > MAX_AMBIGUOUS)
            continue;
        for (const from of olds) {
            for (const to of news) {
                ambiguous.push({ relation: relationOf(from, to), evidence: 'body-hash-ambiguous', from, to, similarity: 1, callers: 'unknown' });
            }
        }
    }
    // 1b. Settled pairs carry their surroundings, to a fixpoint: a small
    // equal-hash pair settles when a member of one settled into the other
    // (a container's body is mostly member placeholders), and a declaration
    // whose enclosing declaration settled follows it when the counterpart
    // under the new parent has the same local name, kind, signature and body.
    const declById = new Map();
    for (const f of [...before, ...after])
        for (const d of f.decls)
            declById.set(d.id, d);
    const local = (d) => {
        const p = d.parent === null ? undefined : declById.get(d.parent);
        return p && d.qualified_name.startsWith(p.qualified_name) ? d.qualified_name.slice(p.qualified_name.length) : d.qualified_name;
    };
    const addedByParent = groupBy([...added], d => d.parent ?? '');
    for (let changed = true; changed;) {
        changed = false;
        const settledTo = new Map(moves.map(m => [m.from.id, m.to.id]));
        for (const c of small) {
            if (!removed.has(c.from) || !added.has(c.to))
                continue;
            if (moves.some(m => m.from.parent === c.from.id && m.to.parent === c.to.id)) {
                settle(c.from, c.to, 'members');
                changed = true;
            }
        }
        for (const from of [...removed]) {
            const newParent = from.parent === null ? undefined : settledTo.get(from.parent);
            if (newParent === undefined)
                continue;
            const match = (addedByParent.get(newParent) ?? []).filter(to => added.has(to) && to.kind === from.kind && to.signature === from.signature
                && to.body_hash === from.body_hash && local(to) === local(from));
            if (match.length === 1) {
                settle(from, match[0], 'enclosing');
                changed = true;
            }
        }
    }
    // 2. Same kind and qualified name, new signature.
    const stable = (d) => !d.flags.includes('unstable:duplicate');
    const nameKey = (d) => `${d.kind}\u0000${d.qualified_name}`;
    const removedByName = groupBy([...removed].filter(stable), nameKey);
    const addedByName = groupBy([...added].filter(stable), nameKey);
    for (const [k, olds] of removedByName) {
        const news = addedByName.get(k);
        if (olds.length === 1 && news?.length === 1 && !hashPaired.has(olds[0]) && !hashPaired.has(news[0])) {
            settle(olds[0], news[0], 'qualified-name');
        }
    }
    for (const c of [...small, ...ambiguous]) {
        if (!removed.has(c.from) || !added.has(c.to))
            continue;
        candidates.push(c);
        hashPaired.add(c.from).add(c.to);
    }
    // 3. Similar bodies (signal), over what steps 1 and 2 did not pair.
    const mapped = new Map(moves.map(m => [m.from.id, m.to.id]));
    const callerSet = (ids, map) => [...new Set(ids.map(id => (map ? mapped.get(id) ?? id : id)))].sort().join('\u0000');
    for (const from of removed) {
        if (hashPaired.has(from) || !from.body_tokens)
            continue;
        for (const to of added) {
            if (hashPaired.has(to) || !to.body_tokens || to.kind !== from.kind)
                continue;
            const similarity = round4(bodySimilarity(from.body_tokens, to.body_tokens));
            if (similarity < bar)
                continue;
            const cb = options.callersBefore?.get(from.id);
            const ca = options.callersAfter?.get(to.id);
            let callers = 'unknown';
            if (cb && ca) {
                if (callerSet(cb, true) !== callerSet(ca, false))
                    continue;
                callers = 'equal';
            }
            candidates.push({ relation: relationOf(from, to), evidence: 'similar-body', from, to, similarity, callers });
        }
    }
    moves.sort(byIds);
    candidates.sort((a, b) => b.similarity - a.similarity || byIds(a, b));
    return {
        diff: { ...diff, removed: diff.removed.filter(d => removed.has(d)), added: diff.added.filter(d => added.has(d)) },
        moves,
        candidates,
    };
}
//# sourceMappingURL=moves.js.map