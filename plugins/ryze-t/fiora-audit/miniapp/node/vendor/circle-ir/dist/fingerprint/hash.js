/**
 * Hashes over a labelled PDG: an exact, order-free hash and
 * Weisfeiler-Lehman feature bags for similarity.
 *
 * Colours are 64-bit values held as two 32-bit lanes and refined with
 * integer mixing: a node's new colour is a function of its own colour and the
 * sum (so independent of order) of its neighbours' mixed colours. Only the
 * final fingerprints use a cryptographic digest (BLAKE3, 128 bits). Nothing
 * here reads a string more than once per node label or edge label.
 */
import { blake3, base32 } from '../stable-ids/hash.js';
export const FINGERPRINT_SCHEME = 'fp@0';
function fmix(h) {
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return h | 0;
}
function rotl(x, r) {
    return (x << r) | (x >>> (32 - r));
}
/** A string to two 32-bit lanes (FNV-1a and a multiplicative stream, then mixed). */
function stringLanes(s, seed, out, at) {
    let h1 = (0x811c9dc5 ^ seed) | 0;
    let h2 = (0x5bd1e995 + seed) | 0;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 0x01000193);
        h2 = Math.imul(h2 ^ c, 0x5bd1e995);
        h2 ^= h2 >>> 15;
    }
    out[at] = fmix(h1 ^ rotl(h2, 11) ^ s.length);
    out[at + 1] = fmix(h2 + Math.imul(h1, 0x9e3779b1));
}
/** 53 bits of a colour as a number: sortable, usable as a map key. */
function key(c1, c2) {
    return (c1 >>> 0) * 2097152 + (c2 >>> 11);
}
const lane = new Int32Array(2);
function makeRefiner(pdg) {
    const n = pdg.nodes.length;
    let c1 = new Int32Array(n);
    let c2 = new Int32Array(n);
    for (let i = 0; i < n; i++) {
        stringLanes(pdg.nodes[i].label, 1, lane, 0);
        c1[i] = lane[0];
        c2[i] = lane[1];
    }
    // One hash per distinct edge label, one per direction.
    const labelLanes = new Map();
    const m = pdg.edges.length;
    const efrom = new Int32Array(m);
    const eto = new Int32Array(m);
    const out1 = new Int32Array(m);
    const out2 = new Int32Array(m);
    const in1 = new Int32Array(m);
    const in2 = new Int32Array(m);
    for (let i = 0; i < m; i++) {
        const e = pdg.edges[i];
        let l = labelLanes.get(e.label);
        if (!l) {
            stringLanes(e.label, 2, lane, 0);
            const a = lane[0];
            const b = lane[1];
            l = [fmix(a ^ 0x1234567), fmix(b ^ 0x2345678), fmix(a ^ 0x3456789), fmix(b ^ 0x456789a)];
            labelLanes.set(e.label, l);
        }
        efrom[i] = e.from;
        eto[i] = e.to;
        out1[i] = l[0];
        out2[i] = l[1];
        in1[i] = l[2];
        in2[i] = l[3];
    }
    let n1 = new Int32Array(n);
    let n2 = new Int32Array(n);
    const acc1 = new Int32Array(n);
    const acc2 = new Int32Array(n);
    return {
        get c1() { return c1; },
        get c2() { return c2; },
        step() {
            acc1.fill(0);
            acc2.fill(0);
            for (let i = 0; i < m; i++) {
                const f = efrom[i];
                const t = eto[i];
                // `f` sees `t` through an outgoing edge; `t` sees `f` through an incoming one.
                acc1[f] = (acc1[f] + fmix(Math.imul(c1[t] ^ out1[i], 0x9e3779b1) + c2[t])) | 0;
                acc2[f] = (acc2[f] + fmix(Math.imul(c2[t] ^ out2[i], 0x85ebca77) + c1[t])) | 0;
                acc1[t] = (acc1[t] + fmix(Math.imul(c1[f] ^ in1[i], 0x9e3779b1) + c2[f])) | 0;
                acc2[t] = (acc2[t] + fmix(Math.imul(c2[f] ^ in2[i], 0x85ebca77) + c1[f])) | 0;
            }
            for (let i = 0; i < n; i++) {
                n1[i] = fmix(Math.imul(c1[i], 0x27d4eb2f) ^ acc1[i] ^ rotl(acc2[i], 13));
                n2[i] = fmix((Math.imul(c2[i], 0xc2b2ae35) + acc2[i]) ^ rotl(acc1[i], 7));
            }
            [c1, n1] = [n1, c1];
            [c2, n2] = [n2, c2];
        },
    };
}
function distinct(c1, c2) {
    const s = new Set();
    for (let i = 0; i < c1.length; i++)
        s.add(key(c1[i], c2[i]));
    return s.size;
}
const PREFIX = new TextEncoder().encode(FINGERPRINT_SCHEME);
/** BLAKE3 of a tag and a list of 53-bit keys (little-endian, eight bytes each), 128 bits, base32. */
function digestKeys(tag, keys, counts) {
    const t = new TextEncoder().encode(tag);
    const width = counts ? 12 : 8;
    const buf = new Uint8Array(PREFIX.length + t.length + 2 + keys.length * width);
    buf.set(PREFIX, 0);
    buf.set(t, PREFIX.length);
    const view = new DataView(buf.buffer);
    let o = PREFIX.length + t.length + 2;
    for (let i = 0; i < keys.length; i++) {
        view.setFloat64(o, keys[i], true);
        o += 8;
        if (counts) {
            view.setUint32(o, counts[i], true);
            o += 4;
        }
    }
    return base32(blake3(buf).subarray(0, 16));
}
/**
 * Both fingerprints from one colour refinement. `fp_exact`: refine until the
 * partition stops splitting, then digest the sorted colours and the sorted
 * coloured edges; source order never enters, so reordering independent
 * statements keeps it. (Colour refinement cannot tell apart every pair of
 * non-isomorphic graphs; such pairs collide.) `fp_wl`: the bag of colours of
 * iterations 0..d for d = 1..maxDepth.
 */
export function fingerprintGraph(pdg, maxDepth = 3) {
    const r = makeRefiner(pdg);
    const wl = [];
    const bag = new Map();
    const addBag = () => {
        for (let i = 0; i < r.c1.length; i++) {
            const k = key(r.c1[i], r.c2[i]);
            bag.set(k, (bag.get(k) ?? 0) + 1);
        }
    };
    addBag();
    let classes = distinct(r.c1, r.c2);
    let stable = null;
    const limit = Math.max(maxDepth, pdg.nodes.length);
    for (let d = 1; d <= limit && (stable === null || d <= maxDepth); d++) {
        r.step();
        if (stable === null) {
            const k = distinct(r.c1, r.c2);
            if (k === classes)
                stable = { c1: r.c1.slice(), c2: r.c2.slice() };
            classes = k;
        }
        if (d <= maxDepth) {
            addBag();
            const keys = Float64Array.from(bag.keys()).sort();
            const counts = Array.from(keys, k => bag.get(k));
            const features = Array.from(keys, (k, i) => [k, counts[i]]);
            wl.push({ depth: d, digest: digestKeys(`wl${d}`, keys, counts), features });
        }
    }
    const fin = stable ?? { c1: r.c1, c2: r.c2 };
    const nodeKeys = new Float64Array(fin.c1.length);
    for (let i = 0; i < nodeKeys.length; i++)
        nodeKeys[i] = key(fin.c1[i], fin.c2[i]);
    nodeKeys.sort();
    const edgeKeys = new Float64Array(pdg.edges.length);
    for (let i = 0; i < edgeKeys.length; i++) {
        const e = pdg.edges[i];
        stringLanes(e.label, 3, lane, 0);
        const a = fmix(fin.c1[e.from] + Math.imul(lane[0], 0x9e3779b1) + rotl(fin.c1[e.to], 9));
        const b = fmix(fin.c2[e.from] ^ Math.imul(lane[1], 0x85ebca77) ^ rotl(fin.c2[e.to], 21));
        edgeKeys[i] = key(a, b);
    }
    edgeKeys.sort();
    const both = new Float64Array(nodeKeys.length + 1 + edgeKeys.length);
    both.set(nodeKeys, 0);
    both[nodeKeys.length] = -1;
    both.set(edgeKeys, nodeKeys.length + 1);
    return { exact: digestKeys('exact', both), wl };
}
/** Weighted Jaccard similarity of two feature bags (1 = same bag, 0 = nothing shared). */
export function wlSimilarity(a, b) {
    const ma = new Map(a.features);
    const mb = new Map(b.features);
    let min = 0;
    let max = 0;
    for (const k of new Set([...ma.keys(), ...mb.keys()])) {
        const x = ma.get(k) ?? 0;
        const y = mb.get(k) ?? 0;
        min += Math.min(x, y);
        max += Math.max(x, y);
    }
    return max === 0 ? 1 : min / max;
}
//# sourceMappingURL=hash.js.map