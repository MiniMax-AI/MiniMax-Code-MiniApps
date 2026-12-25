/**
 * Apply confidence filtering to a finding stream.
 *
 * @param findings           - The full per-file findings emitted by the pipeline.
 * @param includeSpeculative - When `true`, all findings are preserved (a
 *                             downstream verifier is expected to adjudicate
 *                             the `'medium'`/`'low'` entries). When `false`
 *                             (the default), findings with explicit
 *                             `confidence` of `'medium'` or `'low'` are
 *                             dropped.
 * @returns the (possibly filtered) finding array.
 */
export function applyConfidenceFilter(findings, includeSpeculative) {
    if (includeSpeculative)
        return findings;
    return findings.filter(isHighConfidence);
}
/**
 * Predicate: a finding is high-confidence if it either omits the `confidence`
 * field (pre-3.94.0 default) or explicitly sets it to `'high'`.
 *
 * Exported for unit tests and for downstream consumers that want to apply the
 * same gating logic post-hoc.
 */
export function isHighConfidence(finding) {
    return finding.confidence === undefined || finding.confidence === 'high';
}
//# sourceMappingURL=confidence-filter.js.map