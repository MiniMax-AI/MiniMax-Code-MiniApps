/**
 * One Gateway binding shared by every host-side consumer.
 *
 * The public shape (supervisor/client/endpoint()/ensureReady()) is unchanged,
 * but a holder owns the current target. A port switch replaces only that
 * target; consumers are never reconstructed. During a switch every consumer
 * write/read entry fails fast with `switch_in_progress` instead of silently
 * reaching the old or new Gateway. `health()` stays raw for supervisor probes.
 */
import { failure } from '#shared/protocol/failure.js';
const controls = new WeakMap();
export function bindingControlFor(binding) {
    return controls.get(binding) ?? null;
}
export function switchInProgressFailure(state) {
    const where = state.targetPort === undefined ? '' : ' to port ' + String(state.targetPort);
    return {
        ok: false,
        stage: 'config',
        code: 'switch_in_progress',
        root_cause: 'Gateway 正在切换端口' + where + '（phase=' + state.phase + '）',
        fix: '等待端口切换完成，然后重试',
        fallback: {
            kind: 'unavailable',
            summary: '端口切换进行中；本次请求未发往旧或新 Gateway。',
        },
        evidence: {
            phase: state.phase,
            startedAt: state.startedAt,
            ...(state.targetPort === undefined ? {} : { targetPort: state.targetPort }),
        },
        retryable: true,
    };
}
export function switchInProgressClientFailure(state) {
    const shape = switchInProgressFailure(state);
    return failure('switch_in_progress', {
        root_cause: shape.root_cause,
        fix: shape.fix,
        next_action: shape.fix,
        fallback: shape.fallback,
        evidence: shape.evidence,
    }, { stage: 'config', http: 409, retryable: true });
}
export function createGatewayBinding(supervisor, client) {
    let target = { supervisor, client };
    let switching = null;
    const proxy = {
        health: (signal) => target.client.health(signal),
        async requestJson(req, signal) {
            if (switching)
                return { ok: false, failure: switchInProgressClientFailure(switching) };
            return target.client.requestJson(req, signal);
        },
        async requestNdjson(req, onEvent, signal) {
            if (switching)
                return { ok: false, failure: switchInProgressClientFailure(switching) };
            return target.client.requestNdjson(req, onEvent, signal);
        },
        async requestBytes(req, signal) {
            if (switching)
                return { ok: false, failure: switchInProgressClientFailure(switching) };
            return target.client.requestBytes(req, signal);
        },
    };
    const binding = {
        get supervisor() {
            return target.supervisor;
        },
        get client() {
            return proxy;
        },
        endpoint: () => target.supervisor.endpoint(),
        async ensureReady() {
            if (switching) {
                const failureShape = switchInProgressFailure(switching);
                return { ok: false, failure: failureShape };
            }
            return target.supervisor.ensureReady();
        },
    };
    const control = {
        target: () => target,
        rawClient: () => target.client,
        setTarget(next) {
            target = next;
        },
        beginSwitch(state) {
            if (switching)
                throw new Error('switch_in_progress');
            switching = { ...state };
        },
        setSwitchPhase(phase) {
            if (switching)
                switching = { ...switching, phase };
        },
        endSwitch() {
            switching = null;
        },
        switching: () => (switching ? { ...switching } : null),
    };
    controls.set(binding, control);
    return binding;
}
//# sourceMappingURL=gateway-binding.js.map