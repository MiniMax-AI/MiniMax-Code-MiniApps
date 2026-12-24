/**
 * Session-read ops: they need a ready GUI session but never a write grant.
 *
 * The list lives once in contracts/source/op-policy.json and is projected to
 * shared/protocol/op-policy.generated.ts (animation_report, animation_help):
 * blender_op must resolve a session even for dry_run, while the Gateway /plan
 * route sends them through sessionReadGate (leaseGate readOnly).
 */
import { PLAN_SESSION_READ_OPS, planGateMode as generatedPlanGateMode, } from '#shared/protocol/op-policy.generated.js';
export const SESSION_READ_OPS = [...PLAN_SESSION_READ_OPS];
export const SESSION_READ = new Set(SESSION_READ_OPS);
export function isSessionRead(op) {
    return SESSION_READ.has(String(op ?? ''));
}
export function opGateMode(op, dryRun, _legacyReadOnlyOps) {
    // One generated evaluator is shared with Gateway /plan; the optional third argument
    // remains only for historical callers/tests and is intentionally ignored.
    const mode = generatedPlanGateMode(String(op ?? ''), dryRun);
    return { readOnly: mode.readOnly, sessionRead: mode.sessionRead, needsSession: mode.needsSession };
}
//# sourceMappingURL=session-read.js.map