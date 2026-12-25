/**
 * LibraryProfileSinkGatePass — cognium-dev #232
 * LibraryProfileCwe22PathGatePass — cognium-dev #245 RC1 (belt-and-suspenders)
 *
 * Sink-side companion to `LibraryProfileSourceGatePass` (#236,
 * shipped 3.151.0). Under the `library/*` project profile, drops
 * sinks whose entire vulnerability class is off-topic for library
 * code — currently just `log_injection` (CWE-117).
 *
 * The second (companion) class `LibraryProfileCwe22PathGatePass`
 * runs post-`InterproceduralPass` and filters `graph.ir.taint.flows`
 * for CWE-22 (`path_traversal`) flows whose source shape is
 * speculative (`interprocedural_param` / `constructor_field`).
 * `LibraryProfileSourceGatePass` already drops those `SourceType`s
 * from `graph.ir.taint.sources` under `library/*`, but this
 * companion catches any residual flows synthesised downstream that
 * bypassed the source-list mutation (belt-and-suspenders).
 * Empirically 170/246 CWE-22 H+C findings on the Tier 2 10-repo
 * cohort carried an `interprocedural_param` source with empty
 * `source.code` (cognium-ai#189 §4).
 *
 * Motivation:
 *
 *   `log_injection` requires a downstream log-viewer that interprets
 *   attacker-controlled log content — the exploit ("log forging",
 *   HTML/ANSI injection into a log renderer, log-based privilege
 *   escalation) is exercised at the application-integration boundary,
 *   not inside a library. A library that calls `Logger.info(x)` where
 *   `x` originated from an HTTP parameter has not committed a defect:
 *   the consuming application decides where those log records are
 *   rendered and how their content is escaped.
 *
 *   Empirically, `log_injection` was ~10% of H+C findings on the
 *   Tier 2 8-repo library cohort (402 findings in the audit
 *   summarised in cognium-ai#189 §1). The signal is systemically
 *   noisy for library code and provides no actionable
 *   application-security value.
 *
 * Where #236 dropped speculative `interprocedural_param` sources
 * (which removed the entire `external_taint_escape` Scenario-B
 * synthesis path), this pass drops the sinks themselves. `log_injection`
 * has real, non-speculative sources (`http_param`, `env_input`,
 * `db_input`, …) that flow into concrete sink calls (`Logger.info`,
 * `logging.info`, `console.log`, …); the source-side gate does not
 * remove them. The *sink class* is what is off-topic here.
 *
 * Pipeline slot: runs after `CliMainReflectionSuppressPass` (so
 * every sink-side categorisation / suppression pass fires first)
 * and before `TaintPropagationPass` (so no dropped sink ever
 * reaches the flow generators).
 *
 * Guardrails:
 *   - Pass is a no-op when `graph.ir.meta.projectProfile` is absent,
 *     `'unknown'`, or does not start with `library/`. Callers that do
 *     not opt in to profile detection get the unmodified sink list.
 *   - Only `log_injection` is eligible in 3.152.0. Every other
 *     `SinkType` (`sql_injection`, `command_injection`, `xss`,
 *     `path_traversal`, `deserialization`, …) is preserved
 *     unconditionally. Extending the drop set is a deliberate
 *     one-line change in `DROPPED_SINK_TYPES`.
 *   - Guarded on `disabledPasses.has('library-profile-sink-gate')`
 *     at the pipeline registration site.
 *
 * Scope note (Rust log macros): `LanguageSourcesPass` emits
 * `rule_id: 'log_injection'` findings directly for Rust log macros
 * (`info!`, `println!`, `eprintln!`, …). Those findings bypass the
 * sink pipeline entirely and therefore bypass this pass. Deferred
 * to a follow-up if the harness rerun shows material Rust
 * residuals; the Tier 2 8-repo cohort is Java-heavy.
 */
import { LIBRARY_API_SURFACE_TAG } from '../library-api-surface-downgrade.js';
/**
 * Sink types eligible for the library-profile drop. Seeded with
 * `log_injection` (CWE-117) in 3.152.0. Extending this set is a
 * deliberate, reviewable change.
 */
const DROPPED_SINK_TYPES = new Set([
    'log_injection',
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
export class LibraryProfileSinkGatePass {
    name = 'library-profile-sink-gate';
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
        // Authoritative sink list mirrors the fetch pattern in
        // `SinkSemanticsPass`: prefer `SinkFilterResult.sinks` (what
        // `analyzer.ts` assembles the final `taint.sinks` from), fall
        // back to `graph.ir.taint.sinks` for stand-alone unit tests
        // that don't run `SinkFilterPass`.
        const sinks = ctx.hasResult('sink-filter')
            ? ctx.getResult('sink-filter').sinks
            : graph.ir.taint.sinks;
        if (sinks.length === 0) {
            return {
                profile,
                applied: true,
                dropped: 0,
                droppedByType: {},
            };
        }
        const droppedByType = {};
        const kept = [];
        for (const sink of sinks) {
            if (DROPPED_SINK_TYPES.has(sink.type)) {
                droppedByType[sink.type] = (droppedByType[sink.type] ?? 0) + 1;
                continue;
            }
            kept.push(sink);
        }
        const dropped = sinks.length - kept.length;
        // Mutate the array in place so downstream passes see the
        // filtered list. Preserves array identity for any consumer that
        // captured a reference before this pass ran.
        if (dropped > 0) {
            sinks.length = 0;
            sinks.push(...kept);
        }
        return {
            profile,
            applied: true,
            dropped,
            droppedByType,
        };
    }
}
/**
 * `SourceType`s eligible for the CWE-22 belt-and-suspenders drop.
 * These are the same speculative shapes that `LibraryProfileSourceGatePass`
 * drops from `graph.ir.taint.sources` under `library/*`. Listed
 * here so the post-flow companion catches any flow that made it
 * past the source-list mutation.
 */
const CWE22_SPECULATIVE_SOURCE_TYPES = new Set([
    'interprocedural_param',
    'constructor_field',
]);
export class LibraryProfileCwe22PathGatePass {
    name = 'library-profile-cwe22-path-gate';
    category = 'security';
    run(ctx) {
        const { graph } = ctx;
        const profile = graph.ir.meta.projectProfile;
        if (!isLibraryShape(profile)) {
            return {
                profile,
                applied: false,
                dropped: 0,
                droppedBySourceType: {},
            };
        }
        // cognium-dev#288 — the authoritative flow list is
        // `InterproceduralPassResult.additionalFlows`, which is what the
        // post-pipeline rebuild assigns to `taint.flows`. The comment here used to
        // claim `TaintPropagationPass` / `InterproceduralPass` populate
        // `graph.ir.taint.flows`; they do not — nothing ever assigns it, so this
        // pass read `undefined` and returned early on every run.
        //
        // With the source gate now effective BEFORE flow generation (#288), no
        // flow from a gated source should reach this point at all. That makes this
        // a genuine belt-and-suspenders net rather than the primary mechanism —
        // but it is wired correctly now, so if a new flow-producing path ever
        // bypasses the source list it will still be caught instead of silently
        // doing nothing.
        const flows = ctx.hasResult('interprocedural')
            ? ctx.getResult('interprocedural').additionalFlows
            : graph.ir.taint.flows;
        if (!flows || flows.length === 0) {
            return {
                profile,
                applied: true,
                dropped: 0,
                droppedBySourceType: {},
            };
        }
        // cognium-dev#288 (option A) — TAG, do not delete.
        //
        // Previously this spliced matching flows out of the list. A flow removed
        // here is unrecoverable downstream: the finding simply never exists, with
        // nothing in the output to say a library-shape judgement was applied. That
        // is the wrong default for the deterministic layer, whose job is to expose
        // signals for adjudication (CLAUDE.md), and it is inconsistent with
        // ADR-008, which keeps such findings and downgrades them.
        //
        // `TaintFlowInfo.tags` exists for exactly this (3.105.0): the
        // `library-api-surface:caller-responsibility` tag is already understood by
        // CLI/SARIF consumers as "downgrade and badge". So the flow survives,
        // carrying the reason it was judged speculative.
        //
        // Note for whoever revisits the policy: ADR-008's
        // `DOWNGRADE_ELIGIBLE_RULE_IDS` deliberately EXCLUDES `path_traversal`
        // (only code_injection / template_injection / xpath_injection /
        // sql_injection are eligible), on the reasoning that a library with a path
        // traversal is a bug whatever its shape. So tagging a CWE-22 flow does not
        // downgrade it under `applyProjectProfileTransform` today — the tag is
        // carried, and the severity policy stays where ADR-008 put it. Deleting
        // these flows, as this pass used to, contradicted that decision outright.
        const droppedBySourceType = {};
        let tagged = 0;
        for (const flow of flows) {
            if (flow.sink_type === 'path_traversal' &&
                CWE22_SPECULATIVE_SOURCE_TYPES.has(flow.source_type)) {
                droppedBySourceType[flow.source_type] =
                    (droppedBySourceType[flow.source_type] ?? 0) + 1;
                const tags = flow.tags ?? [];
                if (!tags.includes(LIBRARY_API_SURFACE_TAG)) {
                    flow.tags = [...tags, LIBRARY_API_SURFACE_TAG];
                }
                tagged++;
            }
        }
        // `dropped` keeps its name for result-shape compatibility but now reports
        // how many flows were TAGGED; none are removed.
        const dropped = tagged;
        return {
            profile,
            applied: true,
            dropped,
            droppedBySourceType,
        };
    }
}
//# sourceMappingURL=library-profile-sink-gate-pass.js.map