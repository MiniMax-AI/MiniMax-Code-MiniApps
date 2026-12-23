/**
 * Failure envelope shared by every model-facing tool and Gateway route.
 *
 * contracts/source/availability.json is the single source for the stage enum, required
 * fields, fallback kinds and diagnostic budgets; the generated constants are
 * rendered next to this file by scripts/gen-availability.mjs.
 */
import { AVAILABILITY_BUDGETS_MS, AVAILABILITY_FALLBACK_KINDS, AVAILABILITY_REQUIRED_FIELDS, AVAILABILITY_STAGES, } from './availability.generated.js';
import { isRecord, text } from './json-util.js';
export { AVAILABILITY_BUDGETS_MS, AVAILABILITY_FALLBACK_KINDS, AVAILABILITY_REQUIRED_FIELDS, AVAILABILITY_STAGES, };
function fallbackView(fallback) {
    if (typeof fallback === 'string')
        return { kind: AVAILABILITY_FALLBACK_KINDS[0], summary: fallback };
    const record = isRecord(fallback) ? fallback : {};
    const kind = text(record.kind);
    const summary = text(record.summary);
    return {
        kind: AVAILABILITY_FALLBACK_KINDS.includes(kind)
            ? kind
            : kind || AVAILABILITY_FALLBACK_KINDS[0],
        summary,
    };
}
/** Build the canonical failure envelope. Callers may add evidence but not drop fields. */
export function availabilityFailure(input) {
    const fallback = fallbackView(input.fallback);
    return {
        ok: false,
        code: text(input.code) || input.stage + '_failure',
        stage: input.stage,
        root_cause: text(input.rootCause),
        fix: text(input.fix),
        fallback: { kind: fallback.kind, summary: fallback.summary },
        evidence: input.evidence ? { ...input.evidence } : {},
    };
}
function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
}
/**
 * Contract check for a response that claims to be a failure envelope.
 * Returns every violation (empty array = valid); never repairs silently.
 */
export function validateAvailabilityEnvelope(value) {
    if (!isRecord(value))
        return ['envelope must be an object'];
    const violations = [];
    const stage = value.stage;
    if (!isNonEmptyString(stage))
        violations.push('stage is missing');
    else if (!AVAILABILITY_STAGES.includes(stage))
        violations.push('stage is not in contracts/source/availability.json: ' + stage);
    for (const field of AVAILABILITY_REQUIRED_FIELDS) {
        if (field === 'stage' || field === 'fallback' || field === 'evidence')
            continue;
        if (!isNonEmptyString(value[field]))
            violations.push(field + ' must be a non-empty string');
    }
    const fallback = value.fallback;
    if (!isRecord(fallback)) {
        violations.push('fallback must be an object');
    }
    else {
        const kind = fallback.kind;
        if (!isNonEmptyString(kind))
            violations.push('fallback.kind is missing');
        else if (!AVAILABILITY_FALLBACK_KINDS.includes(kind))
            violations.push('fallback.kind is not in contracts/source/availability.json: ' + kind);
        if (!isNonEmptyString(fallback.summary))
            violations.push('fallback.summary is missing');
    }
    if (!isRecord(value.evidence))
        violations.push('evidence must be an object');
    return violations;
}
/** Budget for one diagnostic stage; contracts/source/availability.json is the source. */
export function availabilityBudgetMs(stage) {
    return AVAILABILITY_BUDGETS_MS[stage];
}
//# sourceMappingURL=availability.js.map