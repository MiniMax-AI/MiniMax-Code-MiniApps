// Scope declarations for 3.1 GUI sessions.
//
// A write declares what it mutates: the whole scene (exclusive), a Blender
// collection, an object-name prefix, or one stable object identity. Grants are
// checked against those declarations; readers never need one.
const KINDS = ['exclusive', 'collection', 'prefix', 'object'];
/** Parse one scope token ("exclusive", "collection:COL_Lights", "prefix:LGT-", "object:<uid>"). */
export function parseScope(value) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        const rec = value;
        const kind = String(rec.kind || '');
        if (KINDS.includes(kind)) {
            const text = rec.value === undefined || rec.value === null ? '' : String(rec.value).trim();
            if (kind === 'exclusive')
                return { kind: 'exclusive' };
            if (!text)
                return null;
            return { kind: kind, value: text };
        }
        return null;
    }
    const raw = String(value === undefined || value === null ? '' : value).trim();
    if (!raw)
        return null;
    const at = raw.indexOf(':');
    if (at > 0) {
        const kind = raw.slice(0, at);
        const rest = raw.slice(at + 1).trim();
        if (kind === 'exclusive')
            return { kind: 'exclusive' };
        if (KINDS.includes(kind) && rest)
            return { kind: kind, value: rest };
        return null;
    }
    if (raw === 'exclusive')
        return { kind: 'exclusive' };
    // A bare name is treated as a collection, matching the legacy lease spelling.
    return { kind: 'collection', value: raw };
}
export function parseScopes(value) {
    const list = Array.isArray(value) ? value : [value];
    const out = [];
    for (const item of list) {
        const parsed = parseScope(item);
        if (parsed)
            out.push(parsed);
    }
    return out;
}
/** True when two scope declarations may touch the same scene state. */
export function scopesOverlap(left, right) {
    if (left.kind === 'exclusive' || right.kind === 'exclusive')
        return true;
    const a = String(left.value || '');
    const b = String(right.value || '');
    if (left.kind === 'prefix' && right.kind === 'object')
        return b.startsWith(a);
    if (left.kind === 'object' && right.kind === 'prefix')
        return a.startsWith(b);
    if (left.kind !== right.kind)
        return false;
    if (left.kind === 'prefix')
        return a.startsWith(b) || b.startsWith(a);
    return a === b;
}
export function anyOverlap(left, right) {
    for (const a of left)
        for (const b of right)
            if (scopesOverlap(a, b))
                return true;
    return false;
}
/** True when a grant scope covers a write scope (an exclusive grant covers everything). */
export function scopeCovers(grant, write) {
    if (grant.kind === 'exclusive')
        return true;
    if (write.kind === 'exclusive')
        return false;
    const a = String(grant.value || '');
    const b = String(write.value || '');
    // A prefix grant covers object scopes whose stable name starts with it, e.g.
    // prefix:LGT- covers object:LGT-1. Different identity spaces (collection vs
    // object) never cover each other.
    if (grant.kind === 'prefix' && write.kind === 'object')
        return b.startsWith(a);
    if (grant.kind !== write.kind)
        return false;
    if (grant.kind === 'prefix')
        return b.startsWith(a);
    return a === b;
}
export function scopesCover(granted, writes) {
    return writes.every((w) => granted.some((g) => scopeCovers(g, w)));
}
//# sourceMappingURL=scopes.js.map