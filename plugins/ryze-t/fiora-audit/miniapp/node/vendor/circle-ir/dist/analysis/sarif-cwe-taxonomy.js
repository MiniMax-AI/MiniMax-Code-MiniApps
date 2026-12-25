/**
 * SARIF 2.1 CWE taxonomy helpers (cognium-dev#1309, S2).
 *
 * Builds run-level `taxonomies` and per-result `taxa` for the CWE ids
 * `getEmittedCwes()` reports. Downstream SARIF formatters attach these to runs.
 */
import { PASS_REGISTRY } from './pass-registry.js';
import { getEmittedCwes } from './emitted-cwes.js';
/** Standard CWE taxonomy guid (MITRE), stable across CWE versions. */
export const CWE_SARIF_TAXONOMY_GUID = 'A9282C88-F1FE-4A01-8137-E8D2A037AB82';
/** CWE catalogue version pinned for emitted-id reporting. */
export const CWE_SARIF_TAXONOMY_VERSION = '5.0';
const CWE_TAXONOMY_URI = 'https://cwe.mitre.org/';
/** `CWE-79` → `79` for SARIF taxon ids. */
export function cweNumericId(cwe) {
    const m = /^CWE-(\d+)$/i.exec(cwe.trim());
    if (!m)
        throw new Error(`not a CWE id: ${cwe}`);
    return m[1];
}
const cweDescriptionById = (() => {
    const map = new Map();
    for (const pass of PASS_REGISTRY) {
        for (const cwe of pass.cwe) {
            if (!map.has(cwe))
                map.set(cwe, pass.description);
        }
    }
    return map;
})();
function taxonForCwe(cwe) {
    const id = cweNumericId(cwe);
    const blurb = cweDescriptionById.get(cwe) ?? `MITRE weakness ${cwe}`;
    return {
        id,
        name: cwe.toUpperCase(),
        shortDescription: { text: blurb },
    };
}
/** Run-level CWE taxonomy listing every emitted weakness id. */
export function buildCweSarifTaxonomy(emitted = getEmittedCwes()) {
    const taxa = emitted.fromShippedPasses.map(taxonForCwe);
    return {
        name: 'CWE',
        version: CWE_SARIF_TAXONOMY_VERSION,
        guid: CWE_SARIF_TAXONOMY_GUID,
        informationUri: CWE_TAXONOMY_URI,
        organization: 'MITRE',
        shortDescription: { text: 'MITRE Common Weakness Enumeration' },
        isComprehensive: false,
        taxa,
    };
}
/** Reference for `tool.driver.supportedTaxonomies`. */
export function cweSupportedTaxonomyRef() {
    return { name: 'CWE', guid: CWE_SARIF_TAXONOMY_GUID };
}
/** Per-result `taxa` entry when the finding carries a CWE id. */
export function cweResultTaxa(cwe) {
    if (!cwe)
        return undefined;
    return [{
            id: cweNumericId(cwe),
            toolComponent: cweSupportedTaxonomyRef(),
        }];
}
/** Attach CWE taxonomy metadata to a SARIF run object (mutates in place). */
export function applyCweTaxonomyToSarifRun(run) {
    const taxonomy = buildCweSarifTaxonomy();
    run.taxonomies = [taxonomy];
    if (!run.tool)
        run.tool = {};
    if (!run.tool.driver)
        run.tool.driver = {};
    run.tool.driver.supportedTaxonomies = [cweSupportedTaxonomyRef()];
}
/** Set per-result `taxa` from a CWE id (mutates in place). */
export function applyCweTaxaToSarifResult(result, cwe) {
    const taxa = cweResultTaxa(cwe);
    if (taxa)
        result.taxa = taxa;
    else
        delete result.taxa;
    return result;
}
/**
 * Wire run-level CWE taxonomies and per-result `taxa` for shipped findings.
 * Call after building SARIF results from `SastFinding.cwe`.
 */
export function applyCweTaxonomyToSarifRunResults(run, cweByResult) {
    applyCweTaxonomyToSarifRun(run);
    const results = run.results ?? [];
    const n = Math.min(results.length, cweByResult.length);
    for (let i = 0; i < n; i++) {
        applyCweTaxaToSarifResult(results[i], cweByResult[i]);
    }
}
/** Apply CWE taxonomy wiring to every run in a SARIF log (mutates in place). */
export function applyCweTaxonomyToSarifLog(log, cweByRunResult) {
    const runs = log.runs ?? [];
    for (let r = 0; r < runs.length; r++) {
        const cwes = cweByRunResult?.[r];
        if (cwes)
            applyCweTaxonomyToSarifRunResults(runs[r], cwes);
        else
            applyCweTaxonomyToSarifRun(runs[r]);
    }
}
//# sourceMappingURL=sarif-cwe-taxonomy.js.map