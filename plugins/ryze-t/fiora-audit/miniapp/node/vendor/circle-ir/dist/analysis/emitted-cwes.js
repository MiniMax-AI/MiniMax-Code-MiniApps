/**
 * Emitted-CWE registry (cognium-dev#1309, S1).
 *
 * CWE ids carried by shipped analysis passes — the deterministic set SARIF and
 * downstream corpora should treat as "this product emits." Quality passes still
 * use a small CWE 5.0 exemption list until those rules are remapped.
 */
import { shippedPasses } from './pass-registry.js';
/** Prohibited in CWE 5.0 but still emitted by quality passes — explicit exemption (decision 1309-1 A). */
export const CWE_5_QUALITY_EXEMPT = Object.freeze([
    'CWE-1047',
    'CWE-1060',
    'CWE-1086',
    'CWE-1109',
]);
/** Deprecated in CWE 5.0 and must not appear among emitted ids. */
export const CWE_5_DEPRECATED_EMIT_BAN = Object.freeze(['CWE-377']);
const byNumber = (a, b) => Number(a.slice(4)) - Number(b.slice(4));
/** CWE ids every shipped pass may stamp on a finding. */
export function getEmittedCwes() {
    const cwes = new Set();
    for (const pass of shippedPasses()) {
        for (const c of pass.cwe)
            cwes.add(c);
    }
    return {
        fromShippedPasses: [...cwes].sort(byNumber),
        exempt: CWE_5_QUALITY_EXEMPT,
    };
}
/** Policy checks for tests and release gates — throws on violation. */
export function assertEmittedCwesCwe5Policy(emitted = getEmittedCwes()) {
    for (const banned of CWE_5_DEPRECATED_EMIT_BAN) {
        if (emitted.fromShippedPasses.includes(banned)) {
            throw new Error(`deprecated CWE ${banned} must not be emitted`);
        }
    }
    for (const exempt of CWE_5_QUALITY_EXEMPT) {
        if (!emitted.fromShippedPasses.includes(exempt)) {
            throw new Error(`exempt quality CWE ${exempt} must remain in emitted set until remapped`);
        }
    }
}
//# sourceMappingURL=emitted-cwes.js.map