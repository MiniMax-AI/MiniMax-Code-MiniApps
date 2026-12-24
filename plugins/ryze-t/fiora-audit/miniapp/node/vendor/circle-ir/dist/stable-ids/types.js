/**
 * Stable code ids (scheme `ids@0.1`).
 *
 * A declaration's id is derived from what names it — language, kind,
 * qualified name and signature — never from its position in a file, so an
 * edit elsewhere in the file (or a move of the whole declaration inside the
 * file) leaves it unchanged. A body id adds a hash of the normalized body, so
 * it changes when, and only when, the body changes. Node ids (CFG blocks, DFG
 * defs and uses, call sites) are local indexes inside one body version.
 *
 * The scheme is versioned: every id-bearing record carries `scheme`, and the
 * scheme string is part of every hash, so ids of two scheme versions can never
 * collide or be mixed silently.
 */
export const STABLE_ID_SCHEME = 'ids@0.1';
//# sourceMappingURL=types.js.map