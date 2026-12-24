/** blender_run：唯一作业入口（render / headless 有界队列）。 */
import { vTool } from '../../contracts/tool.js';
import { DESCRIPTION, TOOL_NAME } from './schema.js';
import { render } from './present.js';
import { T } from '../../constants.js';
import { executeRun } from './execute.js';
function buildRunTool(ctx, binding) {
    return vTool(TOOL_NAME, {
        description: DESCRIPTION,
        render,
        isConcurrencySafe: () => false,
        timeoutMs: T.headless,
        async execute(args) {
            return executeRun(binding, args);
        },
    });
}
export function registerRun(ctx, binding) {
    ctx.effect(() => ctx.tools.register(buildRunTool(ctx, binding)), 'dsh-blender-plugin: run');
}
//# sourceMappingURL=index.js.map