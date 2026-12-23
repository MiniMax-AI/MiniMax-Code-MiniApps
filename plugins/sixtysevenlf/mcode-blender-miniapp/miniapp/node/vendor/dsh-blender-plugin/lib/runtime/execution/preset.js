// 配方库 API 调用
// @imports
import { extractLoop } from '../core/output/index.js';
export function createPresetApi(E) {
    const { addon } = E;
    /** 配方库：save / list / get / delete / apply / export / import / help */
    async function presetCall(op, payload) {
        const body = 'print("LOOP " + K.api("workflow.presets")["dispatch"](' +
            JSON.stringify(String(op || 'list')) +
            ', _json.dumps(_json.loads(' +
            JSON.stringify(JSON.stringify(payload || {})) +
            '))))';
        return extractLoop(await addon.send('execute_code', { code: E.kernelBootstrap + '\nimport json as _json\n' + body }, 300000));
    }
    return { presetCall };
}
//# sourceMappingURL=preset.js.map