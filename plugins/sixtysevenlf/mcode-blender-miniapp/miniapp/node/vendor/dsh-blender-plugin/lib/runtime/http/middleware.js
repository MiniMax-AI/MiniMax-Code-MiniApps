import { readBody } from './response.js';
import { isReadOnlyRouteOp } from '#shared/protocol/op-policy.generated.js';
import { COMMAND_CATALOG } from '../catalog/commands.generated.js';
import { PLAN_SESSION_READ_OPS, isSessionFreePlanOp } from '#shared/protocol/op-policy.generated.js';
export class BodyTooLarge extends Error {
}
export async function readRequestBody(req) {
    try {
        return await readBody(req, 4 << 20);
    }
    catch (e) {
        if (e instanceof Error && /too large|limit/i.test(e.message))
            throw new BodyTooLarge(e.message);
        throw e;
    }
}
export function payloadOf(body) {
    if (!body)
        return {};
    try {
        const v = JSON.parse(body);
        return v !== null && typeof v === 'object' && !Array.isArray(v)
            ? v
            : {};
    }
    catch (e) {
        return {};
    }
}
function opOf(payload) {
    const raw = payload.op ?? payload.action ?? payload.command;
    return raw === undefined || raw === null ? '' : String(raw);
}
/** Route-level gate: read, write, or the op-policy decision for this route. */
export function createRouteGate(deps) {
    const sessionRead = new Set(PLAN_SESSION_READ_OPS);
    return (spec, ctx) => {
        if (spec.gate === 'none')
            return null;
        let payload = ctx.payload;
        if (spec.id === 'frame') {
            const sessionId = ctx.query.get('sessionId') || '';
            const instanceId = ctx.query.get('instanceId') || '';
            payload = {
                ...(sessionId ? { sessionId } : {}),
                ...(instanceId ? { instanceId } : {}),
            };
        }
        if (spec.id === 'job') {
            // /job is caller-only; ownership is enforced by JobSurface on every op.
            if (ctx.caller)
                return null;
            return { ok: false, error: 'caller_identity_required', hint: 'send X-DSH-* headers' };
        }
        const op = spec.id === 'cmd' ? String(payload.name || '') : opOf(payload);
        if (spec.opPolicy === 'plan') {
            if (isSessionFreePlanOp(op))
                return null;
            const args = (payload.args || {});
            const sessionReadOp = sessionRead.has(op);
            if (args.dry_run === true && !sessionReadOp)
                return null;
            if (sessionReadOp)
                return deps.leases.gate(ctx.caller, deps.sessions, payload, { readOnly: true });
        }
        if (spec.opPolicy === 'worker' && payload.isolated === true) {
            return deps.leases.gate(ctx.caller, deps.sessions, payload, { readOnly: true });
        }
        const readOnly = spec.gate === 'read' ||
            (spec.gate === 'policy' &&
                (spec.opPolicy === 'cmd'
                    ? op === 'ping' || COMMAND_CATALOG[op]?.access === 'read'
                    : isReadOnlyRouteOp(spec.opPolicy || spec.id, op)));
        if (spec.opPolicy === 'txn' && !readOnly)
            payload = { ...payload, write_scope: 'exclusive' };
        return deps.leases.gate(ctx.caller, deps.sessions, payload, {
            readOnly,
            pyLock: payload.py === true && !(Number(payload.waitMs) > 0),
        });
    };
}
//# sourceMappingURL=middleware.js.map