/** blender_see：GUI 视点捕获（viewpoint=viewport|camera|custom，mode=frame|sequence）。 */
import { vTool } from '../../contracts/tool.js';
import { DESCRIPTION, TOOL_NAME } from './schema.js';
import { render } from './present.js';
import { T } from '../../constants.js';
import { requireReadySession } from '../shared/session.js';
import { executeSee } from './execute.js';
function buildSeeTool(ctx, binding) {
    return vTool(TOOL_NAME, {
        description: DESCRIPTION,
        render,
        isConcurrencySafe: () => true,
        timeoutMs: T.watch,
        async execute(args) {
            const ready = await requireReadySession(binding, undefined, String(args.session_id || '').trim());
            if (!ready.ok)
                return ready.failure;
            return executeSee(ctx, binding, args, ready.session);
        },
    });
}
export function registerSee(ctx, binding) {
    ctx.effect(() => ctx.tools.register(buildSeeTool(ctx, binding)), 'dsh-blender-plugin: see');
}
//# sourceMappingURL=index.js.map