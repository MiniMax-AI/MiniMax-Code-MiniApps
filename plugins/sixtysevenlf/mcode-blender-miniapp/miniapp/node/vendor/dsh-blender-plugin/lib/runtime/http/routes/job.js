import { JobSurface } from '../../services/jobs/surface.js';
// HTTP /job: one surface; the caller sends the canonical start/cancel op.
export function createJobRoutes(E) {
    return {
        async job(ctx) {
            const payload = ctx.payload;
            const op = String(payload.op || 'list');
            const caller = ctx.caller;
            if (!caller) {
                ctx.json(409, {
                    ok: false,
                    error: 'caller_identity_required',
                    hint: 'send X-DSH-* headers',
                });
                return;
            }
            E.stats.job = (E.stats.job || 0) + 1;
            const surface = new JobSurface(E.jobQueue);
            if (op === 'wait')
                await ctx.stream(() => surface.handle(caller, payload));
            else
                ctx.json(200, await surface.handle(caller, payload));
        },
    };
}
//# sourceMappingURL=job.js.map