import { errorMessage, errorField } from '../../core/json.js';
import { TOOL_OP_SUBACTIONS } from '#shared/protocol/tool-surface.generated.js';
// HTTP 路由 /loop：内环
export function createLoopRoutes(E) {
    const { engine, stats } = E;
    return {
        async loop(ctx) {
            const payload = ctx.payload;
            const op = String(payload.op || 'status');
            stats.loops++;
            if (!TOOL_OP_SUBACTIONS.loop.includes(op)) {
                ctx.json(200, {
                    ok: false,
                    op,
                    code: 'invalid_params',
                    error: 'invalid_params: 未知 loop op ' + op + '；可用：' + TOOL_OP_SUBACTIONS.loop.join(' | '),
                });
                return;
            }
            try {
                let out;
                if (op === 'start')
                    out = await engine.loopStart(payload.spec || {});
                else if (op === 'stop')
                    out = await engine.loopStop();
                else if (op === 'bench')
                    out = await engine.loopBench(Number(payload.iterations) || 2000);
                else if (op === 'board')
                    out = await engine.loopBoard(Number(payload.limit) || 10, payload.groups !== false);
                else if (op === 'export')
                    out = await engine.loopExport({
                        path: payload.path,
                        top: payload.top,
                        includeVariants: !!payload.include_variants,
                        note: payload.note,
                    });
                else if (op === 'help')
                    out = await engine.loopHelp();
                else
                    out = await engine.loopStatus(Number(payload.history) || 8);
                ctx.json(200, { ok: true, op: op, result: out });
            }
            catch (e) {
                ctx.json(200, {
                    ok: false,
                    op: op,
                    error: errorMessage(e),
                    diagnosis: errorField(e, 'diagnosis') || null,
                });
            }
            return;
        },
    };
}
//# sourceMappingURL=loop.js.map