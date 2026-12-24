// Port-switch occupancy, guard and host-scoped cleanup protocol.
// State is in-memory per Gateway process: occupancy revision is opaque and only
// advances when relevant state changes; one guard can exist at a time and never
// expires by TTL. Host-scoped actions are authenticated by the caller layer
// before dispatch (owner hostId, no caller headers).
import { randomUUID } from 'node:crypto';
import { ORPHAN_GRACE_MS } from './visibility.js';
import { OWNER_TTL_MS, callerKey, callerView, fail, } from './types.js';
export const HOST_SWITCH_ACTIONS = [
    'switch_occupancy',
    'switch_begin',
    'switch_end',
    'switch_release',
    'switch_stop',
];
export function isHostSwitchAction(action) {
    return HOST_SWITCH_ACTIONS.includes(action);
}
function invalidParams(field, reason) {
    return fail('invalid_params', 'config', 'invalid switch payload field ' + field + ': ' + reason, 'send the documented host-scoped switch payload', { field, reason });
}
function allowedKeys(payload, allowed) {
    for (const key of Object.keys(payload)) {
        if (key === 'action' || allowed.includes(key))
            continue;
        return key;
    }
    return null;
}
function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
}
function isActiveStatus(session) {
    return session.status !== 'stopped' && session.status !== 'failed';
}
export class SessionSwitchController {
    host;
    now;
    probeTimeoutMs;
    guard = null;
    revisionValue = 0;
    lastStateKey = null;
    revisionPrefix = 'occ-' + randomUUID().slice(0, 8) + '-';
    constructor(host, options = {}) {
        this.host = host;
        this.now = options.now ?? Date.now;
        this.probeTimeoutMs = Math.max(1, options.probeTimeoutMs ?? 500);
        const bootId = typeof options.bootGuardId === 'string' ? options.bootGuardId.trim() : '';
        if (bootId) {
            const startedAt = typeof options.bootGuardStartedAt === 'number' &&
                Number.isFinite(options.bootGuardStartedAt) &&
                options.bootGuardStartedAt > 0
                ? Math.floor(options.bootGuardStartedAt)
                : this.now();
            this.guard = { guardId: bootId, startedAt, phase: 'committing', boot: true };
        }
    }
    activeGuard() {
        return this.guard ? { ...this.guard } : null;
    }
    /** Write-entry rejection helper used by SessionRegistry. */
    guardFailure() {
        const guard = this.guard;
        if (!guard)
            return null;
        return fail('switch_in_progress', 'config', 'the Gateway is guarded for a port switch', 'wait for the port switch to finish, then retry', { phase: guard.phase, startedAt: guard.startedAt });
    }
    ensureRevision(stateKey) {
        if (stateKey !== this.lastStateKey || this.revisionValue === 0) {
            this.revisionValue += 1;
            this.lastStateKey = stateKey;
        }
        return this.revisionPrefix + String(this.revisionValue);
    }
    async userGuiLiveness(session) {
        if (!session.instanceId)
            return 'unknown';
        const instance = this.host.instances().find((row) => row.instanceId === session.instanceId);
        if (!instance)
            return 'unknown';
        return instance.ready ? 'alive' : 'dead';
    }
    async providerLiveness(session) {
        if (!session.provider || !session.display)
            return 'unknown';
        const provider = session.provider;
        const display = session.display;
        let timer = null;
        try {
            const outcome = await Promise.race([
                Promise.resolve().then(() => provider.health(display)),
                new Promise((resolve) => {
                    timer = setTimeout(() => resolve('__timeout__'), this.probeTimeoutMs);
                }),
            ]);
            if (outcome === '__timeout__')
                return 'unknown';
            if (outcome && typeof outcome === 'object' && outcome.ok === true)
                return 'alive';
            if (outcome && typeof outcome === 'object' && outcome.ok === false)
                return 'dead';
            return 'unknown';
        }
        catch {
            return 'unknown';
        }
        finally {
            if (timer)
                clearTimeout(timer);
        }
    }
    async livenessOf(session) {
        return session.kind === 'virtual-gui'
            ? this.providerLiveness(session)
            : this.userGuiLiveness(session);
    }
    /**
     * Build a live snapshot without mutating sessions. Effective owner/grant TTLs
     * are evaluated against `now`; terminal/stopped records and dead virtual-gui
     * providers are excluded. Unknown liveness is conservatively active.
     */
    async occupancy() {
        const now = this.now();
        const instances = this.host.instances();
        const candidates = [];
        for (const session of this.host.sessions.values()) {
            if (!isActiveStatus(session))
                continue;
            let owner = session.owner;
            if (owner && now - owner.heartbeatAt > OWNER_TTL_MS)
                owner = null;
            let grants = [...session.grants.values()].filter((grant) => grant.expiresAt > now);
            if (!owner)
                grants = [];
            const liveness = await this.livenessOf(session);
            if (session.kind === 'virtual-gui') {
                const ownerless = !owner;
                const graceExpired = ownerless && session.orphanedAt !== null && now - session.orphanedAt > ORPHAN_GRACE_MS;
                if (graceExpired)
                    continue;
                const active = liveness !== 'dead';
                if (!active)
                    continue;
                candidates.push({ session, owner, grants, liveness });
            }
            else {
                const connectionReady = instances.some((inst) => inst.instanceId === session.instanceId && inst.ready);
                const active = !!owner ||
                    session.agents.size > 0 ||
                    grants.length > 0 ||
                    !!session.activePy ||
                    connectionReady;
                if (!active)
                    continue;
                candidates.push({ session, owner, grants, liveness });
            }
        }
        const startingCount = Math.max(0, this.host.startingCount());
        const rows = candidates.map(({ session, owner, liveness }) => ({
            sessionId: session.id,
            kind: session.kind,
            status: session.status,
            instanceId: session.instanceId,
            activePy: session.activePy
                ? {
                    holder: callerView(session.activePy.caller),
                    startedAt: session.activePy.startedAt,
                }
                : null,
            liveness,
            ...(session.kind === 'virtual-gui' ? { ownerlessGrace: !owner } : {}),
            owner: owner
                ? { hostId: owner.hostId, dshSessionId: owner.dshSessionId, agentId: owner.agentId }
                : null,
        }));
        const userGui = rows.filter((row) => row.kind === 'user-gui').length;
        const virtualGui = rows.filter((row) => row.kind === 'virtual-gui').length;
        const activePy = rows.filter((row) => row.activePy !== null).length;
        const categories = [];
        if (userGui > 0)
            categories.push('user-gui');
        if (virtualGui > 0)
            categories.push('virtual-gui');
        if (activePy > 0)
            categories.push('active-py');
        const blocking = [];
        for (let i = 0; i < startingCount; i++) {
            blocking.push({ kind: 'virtual-gui', reason: 'starting' });
        }
        for (const row of rows) {
            if (row.activePy) {
                blocking.push({ sessionId: row.sessionId, kind: row.kind, reason: 'active_py' });
            }
        }
        const hasStoppable = userGui > 0 || virtualGui > 0;
        const canConfirm = blocking.length === 0 && hasStoppable;
        const stateKey = JSON.stringify({
            rows,
            startingCount,
            guard: this.guard
                ? {
                    guardId: this.guard.guardId,
                    phase: this.guard.phase,
                    startedAt: this.guard.startedAt,
                }
                : null,
            sessionsOrder: rows.map((row) => row.sessionId),
        });
        const revision = this.ensureRevision(stateKey);
        return {
            revision,
            generatedAt: now,
            sessions: rows,
            categories,
            counts: { userGui, virtualGui, activePy },
            starting: { count: startingCount },
            canConfirm,
            blocking,
        };
    }
    async begin(payload) {
        const extra = allowedKeys(payload, ['revision', 'confirm']);
        if (extra)
            return invalidParams(extra, 'unexpected_field');
        if (!isNonEmptyString(payload.revision)) {
            return invalidParams('revision', 'required_non_empty_string');
        }
        if (payload.confirm !== undefined && typeof payload.confirm !== 'boolean') {
            return invalidParams('confirm', 'must_be_boolean');
        }
        if (this.guard) {
            return fail('switch_in_progress', 'config', 'a switch guard is already active', 'wait for the current switch to finish or end its guard', { phase: this.guard.phase, startedAt: this.guard.startedAt });
        }
        const snapshot = await this.occupancy();
        const activeAfterProbe = this.guard;
        if (activeAfterProbe) {
            return fail('switch_in_progress', 'config', 'a switch guard is already active', 'wait for the current switch to finish or end its guard', { phase: activeAfterProbe.phase, startedAt: activeAfterProbe.startedAt });
        }
        if (payload.revision !== snapshot.revision) {
            return fail('confirmation_stale', 'config', 'the occupancy revision changed before switch begin', 'refresh the occupancy snapshot and confirm again', { occupancy: snapshot });
        }
        if (snapshot.blocking.length > 0) {
            return fail('switch_blocked', 'config', 'active Python or starting virtual-gui blocks the port switch', 'wait for starting/Python work to finish before switching ports', { occupancy: snapshot, blocking: snapshot.blocking });
        }
        if (snapshot.canConfirm && payload.confirm !== true) {
            return fail('confirmation_required', 'config', 'active GUI sessions must be confirmed before stopping them for a switch', 'retry with confirm:true and the same occupancy revision', { occupancy: snapshot });
        }
        const startedAt = this.now();
        const guard = {
            guardId: 'swg-' + randomUUID(),
            startedAt,
            phase: 'guarding',
            boot: false,
        };
        this.guard = guard;
        return { ok: true, guardId: guard.guardId, startedAt, occupancy: snapshot };
    }
    end(payload) {
        const extra = allowedKeys(payload, ['guardId']);
        if (extra)
            return invalidParams(extra, 'unexpected_field');
        if (!isNonEmptyString(payload.guardId)) {
            return invalidParams('guardId', 'required_non_empty_string');
        }
        if (!this.guard)
            return { ok: true, cleared: false };
        if (this.guard.guardId !== payload.guardId) {
            return fail('switch_blocked', 'config', 'guardId does not match the active switch guard', 'use the active guardId or let the switch owner end it', { reason: 'guard_mismatch', guardStartedAt: this.guard.startedAt });
        }
        this.guard = null;
        return { ok: true, cleared: true };
    }
    requireGuard(payload) {
        const extra = allowedKeys(payload, ['guardId', 'sessionId']);
        if (extra)
            return invalidParams(extra, 'unexpected_field');
        if (!isNonEmptyString(payload.guardId)) {
            return invalidParams('guardId', 'required_non_empty_string');
        }
        if (!isNonEmptyString(payload.sessionId)) {
            return invalidParams('sessionId', 'required_non_empty_string');
        }
        if (!this.guard) {
            return fail('switch_blocked', 'config', 'no switch guard is active', 'begin a guard before stopping sessions', { reason: 'guard_required' });
        }
        if (this.guard.guardId !== payload.guardId) {
            return fail('switch_blocked', 'config', 'guardId does not match the active switch guard', 'use the active guardId for session cleanup', { reason: 'guard_mismatch', guardStartedAt: this.guard.startedAt });
        }
        return this.guard;
    }
    async release(payload) {
        const guard = this.requireGuard(payload);
        if ('code' in guard)
            return guard;
        const sessionId = String(payload.sessionId);
        const session = this.host.sessions.get(sessionId);
        if (!session) {
            return fail('session_not_found', 'session', 'the session does not exist', 'refresh occupancy and retry with a live session id', { sessionId });
        }
        if (session.kind !== 'user-gui') {
            return invalidParams('sessionId', 'user_gui_required');
        }
        if (session.activePy) {
            return fail('switch_blocked', 'session', 'active Python appeared before releasing the session', 'wait for active Python to finish and end the switch guard', { reason: 'active_py', sessionId });
        }
        const alreadyStopped = session.status === 'stopped';
        if (!alreadyStopped)
            this.host.releaseSession(session);
        return { ok: true, sessionId, released: !alreadyStopped };
    }
    async stop(payload) {
        const guard = this.requireGuard(payload);
        if ('code' in guard)
            return guard;
        const sessionId = String(payload.sessionId);
        const session = this.host.sessions.get(sessionId);
        if (!session) {
            return fail('session_not_found', 'session', 'the session does not exist', 'refresh occupancy and retry with a live session id', { sessionId });
        }
        if (session.kind !== 'virtual-gui') {
            return invalidParams('sessionId', 'virtual_gui_required');
        }
        if (session.activePy) {
            return fail('switch_blocked', 'session', 'active Python appeared before stopping the session', 'wait for active Python to finish and end the switch guard', { reason: 'active_py', sessionId });
        }
        const failure = await this.host.lifecycle.disposeSession(session);
        if (failure) {
            return fail('switch_failed', 'session', 'virtual-gui provider cleanup failed during port switch', 'keep the old Gateway running and inspect the provider cleanup error', {
                sessionId,
                failedStage: 'stop_sessions',
                reason: failure.code || 'provider_stop_failed',
            });
        }
        this.host.removeSession(sessionId);
        return { ok: true, sessionId, stopped: true };
    }
}
const HOST_SWITCH_ACTION_SET = new Set(HOST_SWITCH_ACTIONS);
export function headersAllowedForHostSwitch(headers, ownerHostId) {
    if (!ownerHostId || !headers.hostIdPresent)
        return false;
    if (headers.hostId !== ownerHostId)
        return false;
    if (headers.sessionIdPresent || headers.agentIdPresent || headers.agentRolePresent)
        return false;
    return true;
}
function resultForFailure(failure) {
    let status = 409;
    if (failure.code === 'invalid_params' || failure.code === 'confirmation_stale')
        status = 400;
    if (failure.code === 'forbidden')
        status = 403;
    if (failure.code === 'session_not_found')
        status = 404;
    if (failure.code === 'internal_error' || failure.code === 'switch_failed')
        status = 500;
    return { status, body: failure };
}
/** Host-scoped `/lease` branch; called before the normal caller gate in close.ts. */
export async function dispatchHostSwitchAction(controller, action, payload, options) {
    if (!HOST_SWITCH_ACTION_SET.has(action)) {
        return resultForFailure(invalidParams('action', 'unknown_host_switch_action'));
    }
    if (!headersAllowedForHostSwitch(options.headers, options.ownerHostId)) {
        return resultForFailure(fail('forbidden', 'config', 'host-scoped switch actions require the owner hostId and no caller headers', 'send only X-DSH-Host-Id matching the Gateway owner from the DSH host', {}));
    }
    let result;
    switch (action) {
        case 'switch_occupancy': {
            const extra = allowedKeys(payload, []);
            if (extra)
                result = invalidParams(extra, 'unexpected_field');
            else
                result = { ok: true, occupancy: await controller.occupancy() };
            break;
        }
        case 'switch_begin':
            result = await controller.begin(payload);
            break;
        case 'switch_end':
            result = controller.end(payload);
            break;
        case 'switch_release':
            result = await controller.release(payload);
            break;
        case 'switch_stop':
            result = await controller.stop(payload);
            break;
        default:
            result = invalidParams('action', 'unknown_host_switch_action');
    }
    if (!result.ok)
        return resultForFailure(result);
    return { status: 200, body: result };
}
export function callerSummary(caller) {
    return { ...callerView(caller), key: callerKey(caller) };
}
//# sourceMappingURL=switch.js.map