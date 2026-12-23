/** blender_op：catalog 算子（plan）+ loop / opt / preset 子面。 */
import { vTool } from '../../contracts/tool.js';
import { DESCRIPTION, TOOL_NAME } from './schema.js';
import { render } from './present.js';
import { T } from '../../constants.js';
import { executeOp } from './execute.js';
function buildOpTool(ctx, binding) {
    return vTool(TOOL_NAME, {
        description: DESCRIPTION,
        render,
        isConcurrencySafe: () => false,
        timeoutMs: T.opt,
        async execute(args) {
            return executeOp(ctx, binding, args);
        },
    });
}
export function registerOp(ctx, binding) {
    ctx.effect(() => ctx.tools.register(buildOpTool(ctx, binding)), 'dsh-blender-plugin: op');
}
//# sourceMappingURL=index.js.map