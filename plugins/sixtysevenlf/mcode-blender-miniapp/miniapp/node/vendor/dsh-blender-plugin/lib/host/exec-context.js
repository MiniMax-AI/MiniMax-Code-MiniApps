import { hostIdentity } from './backend/host-id.js';
export { EXEC_CTX, callerHeaders, execCaller, execSignal } from '../contracts/exec-context.js';
function record(value) {
    return value !== null && typeof value === 'object' ? value : {};
}
function text(value) {
    return value === undefined || value === null ? '' : String(value);
}
function firstText(...values) {
    for (const value of values) {
        const found = text(value);
        if (found)
            return found;
    }
    return '';
}
/** Derive the durable caller identity from the host's exec/agent objects. */
export function callerFromExec(exec) {
    const e = record(exec);
    const agent = record(e.agent);
    const session = record(agent.session);
    const parent = record(agent.parent);
    const agentId = firstText(agent.id, agent.agentId, 'unknown-agent');
    const parentAgentId = firstText(agent.parentAgentId, parent.id, parent.agentId, session.parentAgentId);
    const dshSessionId = firstText(session.id, agent.sessionId, e.dshSessionId, process.env.DSH_SESSION_ID, 'unknown-session');
    // Same stable identity the Gateway owner record uses (survives plugin reload).
    const hostId = hostIdentity();
    const role = agent.role === 'main' || parentAgentId === '' ? 'main' : 'subagent';
    return {
        hostId,
        dshSessionId,
        agentId,
        ...(parentAgentId ? { parentAgentId } : {}),
        role,
        ...(firstText(e.callId) ? { callId: firstText(e.callId) } : {}),
        ...(firstText(agent.turnId, record(agent.turn).id, agent.currentTurnId)
            ? { turnId: firstText(agent.turnId, record(agent.turn).id, agent.currentTurnId) }
            : {}),
        ...(firstText(agent.displayName, agent.name)
            ? { displayName: firstText(agent.displayName, agent.name) }
            : {}),
    };
}
//# sourceMappingURL=exec-context.js.map