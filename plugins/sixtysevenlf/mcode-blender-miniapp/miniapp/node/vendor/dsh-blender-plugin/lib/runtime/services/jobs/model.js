export const JOB_STATES = [
    'queued',
    'assigned',
    'running',
    'completed',
    'failed',
    'canceled',
];
export const TERMINAL_STATES = ['completed', 'failed', 'canceled'];
export const TRANSITION_TABLE = {
    queued: ['assigned', 'canceled'],
    assigned: ['running', 'failed', 'canceled'],
    running: ['completed', 'failed', 'canceled'],
    completed: [],
    failed: [],
    canceled: [],
};
export const DEFAULT_CAPACITY = { pending: 64, gpu: 1, cpu: 2, ownerQuota: 8 };
export function isTerminalState(state) {
    return TERMINAL_STATES.includes(state);
}
export function canTransition(from, to) {
    return TRANSITION_TABLE[from].includes(to);
}
/**
 * Apply one state transition on a copy. Legal edge -> `{ record, event }`;
 * illegal edge or a state that is already terminal -> `null`. The input record
 * and its event list are never changed.
 */
export function transition(record, to, meta, ctx) {
    const from = record.state;
    if (!canTransition(from, to))
        return null;
    const restore = ctx.restore === 'gateway_restart';
    if (restore) {
        // Startup recovery is not a generic fail: it is exactly the persisted
        // assigned/running rows that lost their process.
        if (to !== 'failed' || (from !== 'assigned' && from !== 'running'))
            return null;
    }
    const slot = restore ? null : meta.slot === undefined ? record.slot : meta.slot;
    const pid = restore ? null : meta.pid === undefined ? record.pid : meta.pid;
    const reason = restore ? 'gateway_restart' : meta.reason;
    const next = {
        ...record,
        state: to,
        slot,
        pid,
        updatedAt: ctx.at,
        ...(restore ? { tempDir: null } : {}),
    };
    return {
        record: next,
        event: { at: ctx.at, from, to, slot, pid, reason },
    };
}
//# sourceMappingURL=model.js.map