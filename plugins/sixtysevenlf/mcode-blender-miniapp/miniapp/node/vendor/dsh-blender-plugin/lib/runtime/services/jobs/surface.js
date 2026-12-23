function failureResult(error) {
    return { ...error.failure, error: error.failure };
}
export class JobSurface {
    queue;
    constructor(queue) {
        this.queue = queue;
    }
    async handle(caller, payload) {
        const op = String(payload.op || 'list');
        const echoed = op;
        try {
            if (op === 'start') {
                const params = { ...payload };
                delete params.op;
                const job = this.queue.submit(caller, params);
                return { ok: true, op: echoed, job };
            }
            if (op === 'status') {
                const job = this.queue.status(caller, String(payload.id || ''));
                return job
                    ? { ok: true, op: echoed, job }
                    : { ok: false, op: echoed, code: 'queue_unknown_job' };
            }
            if (op === 'wait')
                return {
                    ok: true,
                    op: echoed,
                    ...(await this.queue.wait(caller, String(payload.id || ''), Number(payload.timeout_ms) || 120000)),
                };
            if (op === 'collect')
                return {
                    ok: true,
                    op: echoed,
                    ...this.queue.collect(caller, String(payload.id || ''), Number(payload.tail) || 4000),
                };
            if (op === 'cancel') {
                const result = (await this.queue.cancel(caller, String(payload.id || '')));
                return { ok: true, op: echoed, ...result };
            }
            if (op === 'list')
                return {
                    ok: true,
                    op: echoed,
                    jobs: this.queue.list(caller, {
                        state: typeof payload.state === 'string' ? payload.state : undefined,
                        kind: typeof payload.kind === 'string' ? payload.kind : undefined,
                        owner: typeof payload.owner === 'string' ? payload.owner : undefined,
                    }),
                };
            if (op === 'perf')
                return { ok: true, op: echoed, perf: this.queue.perf() };
            return {
                ok: false,
                op: echoed,
                code: 'queue_unknown_op',
                error: 'unknown queue op: ' + op,
                hint: 'use start, status, wait, collect, cancel, list, or perf',
            };
        }
        catch (e) {
            if (e && typeof e === 'object' && 'failure' in e) {
                return { op: echoed, ...failureResult(e) };
            }
            return {
                ok: false,
                op: echoed,
                code: 'queue_handler_error',
                error: e instanceof Error ? e.message : String(e),
            };
        }
    }
}
//# sourceMappingURL=surface.js.map