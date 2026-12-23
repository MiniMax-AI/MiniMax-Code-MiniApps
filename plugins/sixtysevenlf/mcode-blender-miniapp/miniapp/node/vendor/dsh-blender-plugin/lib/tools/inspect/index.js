/** blender_inspect：只读命令目录与执行（help 只列可执行只读命令）。 */
import { vTool } from '../../contracts/tool.js';
import { DESCRIPTION, TOOL_NAME } from './schema.js';
import { render } from './present.js';
import { T } from '../../constants.js';
import { executeInspect } from './execute.js';
function buildInspectTool(ctx, binding) {
    return vTool(TOOL_NAME, {
        description: DESCRIPTION,
        render,
        isConcurrencySafe: () => true,
        timeoutMs: T.cmd,
        async execute(args) {
            return executeInspect(binding, args);
        },
    });
}
export function registerInspect(ctx, binding) {
    ctx.effect(() => ctx.tools.register(buildInspectTool(ctx, binding)), 'dsh-blender-plugin: inspect');
}
//# sourceMappingURL=index.js.map