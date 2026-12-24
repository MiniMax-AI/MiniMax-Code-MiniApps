/** blender_py：在 ready 的 GUI 会话里执行 Python（不启动 headless）。 */
import { vTool } from '../../contracts/tool.js';
import { DESCRIPTION, TOOL_NAME } from './schema.js';
import { render } from './present.js';
import { T } from '../../constants.js';
import { requireReadySession } from '../shared/session.js';
import { executePy } from './execute.js';
function buildPyTool(ctx, binding) {
    return vTool(TOOL_NAME, {
        description: DESCRIPTION,
        render,
        isConcurrencySafe: () => false,
        timeoutMs: T.act,
        async execute(args) {
            const ready = await requireReadySession(binding, undefined, String(args.session_id || '').trim());
            if (!ready.ok)
                return ready.failure;
            return executePy(ctx, binding, args, ready.session);
        },
    });
}
export function registerPy(ctx, binding) {
    ctx.effect(() => ctx.tools.register(buildPyTool(ctx, binding)), 'dsh-blender-plugin: py');
}
//# sourceMappingURL=index.js.map