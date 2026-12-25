/**
 * LibraryProfileSourceGatePass — cognium-dev #236
 *
 * Under the `library/*` project profile, counts speculative
 * `interprocedural_param` and `constructor_field` sources and does
 * not remove them (#288 option A, #571). Rationale for the original
 * drop, which this pass no longer performs:
 *
 *   `TaintMatcher` emits an `interprocedural_param` source for every
 *   public method parameter — the semantics are "this parameter MIGHT
 *   receive attacker-controlled data at some caller". For an
 *   `application/*` codebase that assumption is defensible: unresolved
 *   callers eventually reduce to entry points that the application
 *   itself owns. For a `library/*` codebase it is systematically
 *   wrong: the callers are downstream consumers, and the correct
 *   trust-boundary answer is "the consumer's threat model, not ours".
 *
 *   `external_taint_escape` (CWE-668) is the sink type where this
 *   mismatch surfaces most (35% of Tier 2 H+C findings in the 22-repo
 *   audit), because Scenario B in `InterproceduralPass` synthesises
 *   an `external_taint_escape` sink for every external call carrying
 *   an `interprocedural_param`-tainted argument. Deleting the seed
 *   would also delete every `interprocedural_param → *` flow that
 *   `TaintPropagationPass.detectParameterSinkFlows` would otherwise
 *   emit. This pass does not do that deletion (#288 option A).
 *
 * This pass is the source-side companion to the entry-point gate
 * (#128) and the source-semantics gate (#138). Where #128 attempts to
 * reason about individual method signatures ("is this a Spring
 * controller?") and #138 tags per-source metadata, this pass uses the
 * caller-supplied `ProjectProfile` (ADR-008) as a coarser but more
 * reliable classifier: if the caller declares the whole project a
 * library, the presumption of external callers is turned off.
 *
 * Pipeline slot: runs after `SourceSemanticsPass` (so speculative
 * tagging is preserved for observability) and before `SinkFilterPass`
 * / `TaintPropagationPass`. It reads the authoritative source list
 * and leaves that list intact.
 *
 * Speculative sources are counted and left in place. `dropped` is
 * always 0; `droppedByType` is the count of speculative sources
 * seen. The library-shape judgement is a tag on the flow, not a
 * deletion. The diagnostic lets a consumer tell a clean file from
 * a gated one.
 *
 * Guardrails:
 *   - Pass is a no-op when `graph.ir.meta.projectProfile` is absent,
 *     `'unknown'`, or does not start with `library/`. Callers that do
 *     not opt in to profile detection get the unmodified source list.
 *   - Only `interprocedural_param` and `constructor_field` sources
 *     are eligible for the count. Every other `SourceType` is a
 *     concrete taint anchor (`http_param`, `env_input`, `db_input`,
 *     …) and is preserved unconditionally.
 *   - Guarded on `disabledPasses.has('library-profile-source-gate')`
 *     at the pipeline registration site.
 */
/**
 * Source types eligible for the library-profile count. These are the
 * SPECULATIVE seeds — sources that represent "this parameter/field
 * MIGHT carry taint from a caller we cannot see", not concrete taint
 * anchors.
 */
const SPECULATIVE_SOURCE_TYPES = new Set([
    'interprocedural_param',
    'constructor_field',
]);
/**
 * Returns true when the resolved profile begins with `library/`
 * (i.e. any `library/production`, `library/dev`, `library/sample`,
 * `library/benchmark`, `library/test` environment binding).
 * `'unknown'` and non-library shapes return false.
 */
function isLibraryShape(profile) {
    if (!profile || profile === 'unknown')
        return false;
    return profile.startsWith('library/');
}
export class LibraryProfileSourceGatePass {
    name = 'library-profile-source-gate';
    category = 'security';
    run(ctx) {
        const { graph } = ctx;
        const profile = graph.ir.meta.projectProfile;
        if (!isLibraryShape(profile)) {
            return {
                profile,
                applied: false,
                dropped: 0,
                droppedByType: {},
            };
        }
        // cognium-dev#288 — read the AUTHORITATIVE source list, mirroring the
        // fetch pattern `LibraryProfileSinkGatePass` already uses and proves.
        //
        // `graph.ir.taint.sources` is NOT that list: `analyzer.ts` constructs the
        // graph with `taint: { sources: [], sinks: [], sanitizers: [] }` and
        // nothing ever populates it, so this pass used to filter a permanently
        // empty array and report `dropped: 0` on every run. The list that both
        // `InterproceduralPass` and the final `taint` rebuild consume is
        // `SinkFilterResult.sources`. The fallback keeps the stand-alone unit
        // tests working, which build an IR by hand and never run SinkFilterPass.
        const sources = ctx.hasResult('sink-filter')
            ? ctx.getResult('sink-filter').sources
            : graph.ir.taint.sources;
        if (sources.length === 0) {
            return {
                profile,
                applied: true,
                dropped: 0,
                droppedByType: {},
            };
        }
        // cognium-dev#288 (option A) — COUNT, do not delete.
        //
        // This pass used to splice the speculative sources out of the authoritative
        // list. Deleting them destroys information the downstream adjudication
        // layer needs and is invisible in the output: a consumer cannot tell a
        // clean file from a gated one, and `@cognium/project-profile-detect` can
        // misclassify a repo as a library. It is also inconsistent with how this
        // codebase already answers the same "caller's responsibility" question —
        // `applyLibraryApiSurfaceDowngrade` and `applyProjectProfileTransform`
        // (ADR-008) TAG a finding and downgrade its severity while keeping it,
        // recording `original_severity` so the decision is auditable and
        // reversible.
        //
        // So the sources survive and the signal is carried on the FLOWS instead,
        // via the `library-api-surface:caller-responsibility` tag that
        // `TaintFlowInfo.tags` has existed for since 3.105.0. The count is still
        // reported for diagnostics.
        const droppedByType = {};
        for (const src of sources) {
            if (SPECULATIVE_SOURCE_TYPES.has(src.type)) {
                droppedByType[src.type] = (droppedByType[src.type] ?? 0) + 1;
            }
        }
        const dropped = 0;
        // No mutation: `sources` is handed to `TaintPropagationPass` and
        // `InterproceduralPass` and assigned to `taint.sources` by the rebuild.
        // Leaving it intact is the point of option A — the sources/flows stay and
        // the library-shape judgement is expressed as a tag, not a deletion.
        return {
            profile,
            applied: true,
            dropped,
            droppedByType,
        };
    }
}
//# sourceMappingURL=library-profile-source-gate-pass.js.map