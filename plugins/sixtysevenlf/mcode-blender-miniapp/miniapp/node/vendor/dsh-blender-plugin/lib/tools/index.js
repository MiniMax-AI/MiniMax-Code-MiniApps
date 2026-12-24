import { registerSession } from './session/index.js';
import { registerOp } from './op/index.js';
import { registerPy } from './py/index.js';
import { registerSee } from './see/index.js';
import { registerRun } from './run/index.js';
import { registerInspect } from './inspect/index.js';
import { legacyToolHint } from './migration.js';
export function registerTools(ctx, binding) {
    // 会话 → 算子 → 执行 → 观察 → 作业 → 只读检查
    registerSession(ctx, binding);
    registerOp(ctx, binding);
    registerPy(ctx, binding);
    registerSee(ctx, binding);
    registerRun(ctx, binding);
    registerInspect(ctx, binding);
    // 旧工具名不再注册；预执行 guard 把 UNKNOWN_TOOL 变成「改用哪个工具」的提示。
    ctx.effect(() => ctx.tools.guard((exec) => legacyToolHint(exec.name)), 'dsh-blender-plugin: legacy-tool-migration-hint');
}
//# sourceMappingURL=index.js.map