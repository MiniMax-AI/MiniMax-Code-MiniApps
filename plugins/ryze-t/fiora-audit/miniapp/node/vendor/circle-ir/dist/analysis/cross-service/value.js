export function isEmpty(v) {
    if (!v)
        return true;
    return !v.whole && (!v.fields || v.fields.size === 0) && (!v.reads || v.reads.length === 0) && !v.opaque;
}
/** Union of two values. */
export function merge(a, b) {
    if (isEmpty(a))
        return isEmpty(b) ? null : b;
    if (isEmpty(b))
        return a;
    const x = a;
    const y = b;
    const out = {};
    out.whole = x.whole ?? y.whole;
    if (x.fields || y.fields) {
        const fields = new Map(x.fields ?? []);
        for (const [k, v] of y.fields ?? []) {
            const m = merge(fields.get(k), v);
            if (m)
                fields.set(k, m);
        }
        if (fields.size > 0)
            out.fields = fields;
    }
    if (x.reads || y.reads) {
        const seen = new Set();
        out.reads = [...(x.reads ?? []), ...(y.reads ?? [])].filter(r => {
            const k = `${r.key}|${r.path.join('.')}|${r.file}:${r.line}`;
            if (seen.has(k))
                return false;
            seen.add(k);
            return true;
        });
    }
    if (x.opaque || y.opaque)
        out.opaque = true;
    return out;
}
export function mergeAll(values) {
    let acc = null;
    for (const v of values)
        acc = merge(acc, v);
    return acc;
}
/** The value of property `name` of `v`. */
export function member(v, name) {
    if (!v)
        return null;
    const key = name.toLowerCase();
    let out = null;
    if (v.whole)
        out = { whole: v.whole };
    const f = v.fields?.get(key);
    if (f)
        out = merge(out, f);
    if (v.reads && v.reads.length > 0) {
        out = merge(out, { reads: v.reads.map(r => ({ ...r, path: [...r.path, key] })) });
    }
    if (v.opaque)
        out = merge(out, { opaque: true });
    return out;
}
/** The first request origin anywhere in `v`. */
export function firstOrigin(v) {
    if (!v)
        return undefined;
    if (v.whole)
        return v.whole;
    for (const f of v.fields?.values() ?? []) {
        const o = firstOrigin(f);
        if (o)
            return o;
    }
    return undefined;
}
/**
 * `v` turned into text: any request data in it now taints the whole string.
 * Store reads stay reads of the whole store (`*`).
 */
export function asText(v) {
    if (!v)
        return null;
    const o = firstOrigin(v);
    const out = {};
    if (o)
        out.whole = o;
    if (v.reads && v.reads.length > 0)
        out.reads = v.reads.map(r => ({ ...r, path: [...r.path, '*'] }));
    if (v.opaque)
        out.opaque = true;
    return isEmpty(out) ? null : out;
}
/** A copy of `v` with `hop` appended to every origin. */
export function withHop(v, hop) {
    if (!v)
        return null;
    const out = {};
    if (v.whole)
        out.whole = { ...v.whole, hops: [...v.whole.hops, hop] };
    if (v.fields) {
        out.fields = new Map();
        for (const [k, f] of v.fields) {
            const h = withHop(f, hop);
            if (h)
                out.fields.set(k, h);
        }
    }
    if (v.reads)
        out.reads = v.reads;
    if (v.opaque)
        out.opaque = true;
    return out;
}
/** A copy of `v` whose whole-value origin records `prefix` as its fixed leading text. */
export function withPrefix(v, prefix) {
    if (!v || !prefix || !v.whole)
        return v;
    return { ...v, whole: { ...v.whole, prefix } };
}
/** A value whose named fields are all whole-tainted by `origin`. */
export function fieldsOf(names, origin) {
    const fields = new Map();
    for (const n of names)
        fields.set(n.toLowerCase(), { whole: origin });
    return fields.size > 0 ? { fields } : null;
}
/**
 * Replace every store read in `v` by what the store holds, as `stores` gives
 * it. A read of a store nothing writes request data to is clean. The read's
 * own line is added as a hop to the origins it brings in.
 */
export function resolveReads(v, stores, depth = 0) {
    if (!v || depth > 4)
        return v;
    let out = null;
    if (v.whole)
        out = { whole: v.whole };
    if (v.fields) {
        const fields = new Map();
        for (const [k, f] of v.fields) {
            const r = resolveReads(f, stores, depth + 1);
            if (r && !isEmpty(r))
                fields.set(k, r);
        }
        if (fields.size > 0)
            out = merge(out, { fields });
    }
    for (const r of v.reads ?? [])
        out = merge(out, readOf(r, stores));
    if (v.opaque)
        out = merge(out, { opaque: true });
    return out;
}
function readOf(r, stores) {
    let held = stores.get(r.key) ?? null;
    for (const p of r.path) {
        if (!held)
            break;
        held = p === '*' ? asText(held) : member(held, p);
    }
    if (!held)
        return null;
    return withHop(held, { file: r.file, method: r.method, line: r.line, code: r.code, variable: '' });
}
/** The origin of the data at `path` in `v`, if request data is there. */
export function lookup(v, path) {
    let cur = v;
    for (const p of path) {
        if (!cur)
            return undefined;
        if (cur.whole)
            return cur.whole;
        cur = cur.fields?.get(p.toLowerCase());
    }
    return cur?.whole;
}
/** Whether any part of `v` comes from something the analysis does not model. */
export function hasOpaque(v, depth = 0) {
    if (!v || depth > 6)
        return false;
    if (v.opaque)
        return true;
    for (const f of v.fields?.values() ?? [])
        if (hasOpaque(f, depth + 1))
            return true;
    return false;
}
/** Whether `v` carries any request data. */
export function isTainted(v) {
    return firstOrigin(v) !== undefined;
}
//# sourceMappingURL=value.js.map