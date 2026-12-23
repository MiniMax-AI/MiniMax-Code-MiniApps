/** Model-facing render projection: one JSON envelope block (when present) + text/images. */
import { asArray, asRecord } from '../../contracts/dynamic.js';
function safeStringify(value) {
    try {
        return JSON.stringify(value);
    }
    catch {
        return null;
    }
}
/**
 * Canonical render for every model tool: the structured envelope (failures and
 * blender_op PlanReceipt) as its own parseable text block, then the human text
 * and image attachments. Pure: no validation, no mutation.
 */
export function renderStructured(_args, value) {
    const v = asRecord(value);
    const blocks = [];
    if (v.envelope) {
        const text = safeStringify(v.envelope);
        if (text)
            blocks.push({ type: 'text', text });
    }
    blocks.push({ type: 'text', text: String(v.text || '') });
    if (v.image)
        blocks.push({ type: 'image', attachment: v.image });
    for (const image of asArray(v.images))
        blocks.push({ type: 'image', attachment: image });
    return blocks;
}
//# sourceMappingURL=render.js.map