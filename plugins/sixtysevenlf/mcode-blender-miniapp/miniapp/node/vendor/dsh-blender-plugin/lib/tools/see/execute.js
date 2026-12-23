import { ensureGateway } from '../shared/gateway.js';
import { sessionIdOf } from '../shared/session.js';
import { captureCamera, captureFull, captureView } from './capture.js';
import { executeSequence } from './sequence.js';
import { validate } from './validate.js';
function sequenceOptions(plan, instanceId, sessionId) {
    return {
        viewpoint: plan.viewpoint,
        from: plan.from,
        lookAt: plan.lookAt,
        lens: plan.lens,
        ortho: plan.ortho,
        orthoScale: plan.orthoScale,
        shading: plan.shading,
        overlays: plan.overlays,
        width: plan.dims.width,
        height: plan.dims.height,
        seconds: plan.seconds,
        fps: plan.fps,
        sessionId,
        instanceId,
    };
}
async function captureFrame(ctx, binding, plan, args, sessionId, instanceId = '') {
    if (plan.viewpoint === 'camera')
        return captureCamera(ctx, binding, plan, args.max_size, sessionId, instanceId);
    if (plan.full)
        return captureFull(ctx, binding, plan, sessionId, instanceId);
    return captureView(ctx, binding, plan, sessionId, instanceId);
}
export async function executeSee(ctx, binding, args, session) {
    const unavailable = await ensureGateway(binding, 'gateway_unreachable');
    if (unavailable)
        return unavailable;
    const plan = validate(args);
    if ('text' in plan && 'envelope' in plan)
        return plan;
    const instanceId = String(session.instanceId || '');
    if (plan.kind === 'sequence')
        return executeSequence(ctx, binding, sequenceOptions(plan, instanceId, sessionIdOf(session)));
    return captureFrame(ctx, binding, plan, args, sessionIdOf(session), instanceId);
}
//# sourceMappingURL=execute.js.map