/** blender_session：GUI 会话生命周期、所有权、写权限 scope、pause 与事务快照。 */
import { vTool } from '../../contracts/tool.js';
import { DESCRIPTION, TOOL_NAME } from './schema.js';
import { render } from './present.js';
import { T } from '../../constants.js';
import { executeSession } from './execute.js';
function buildSessionTool(ctx, binding) {
    return vTool(TOOL_NAME, {
        description: DESCRIPTION,
        render,
        isConcurrencySafe: () => true,
        timeoutMs: T.txn,
        async execute(args) {
            return executeSession(binding, args);
        },
    });
}
export function registerSession(ctx, binding) {
    ctx.effect(() => ctx.tools.register(buildSessionTool(ctx, binding)), 'dsh-blender-plugin: session');
}
//# sourceMappingURL=index.js.map