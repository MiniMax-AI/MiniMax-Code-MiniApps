/**
 * cognium-dev#476 — shared keys for Java array element taint (`arr[0]`, `grid[0][0]`, …).
 */
export function javaArrayElementStorageKey(base, indices) {
    if (indices.length === 1) {
        return { arrayName: base, indexKey: indices[0] };
    }
    const prefix = indices.slice(0, -1).join('@');
    return {
        arrayName: `${base}@${prefix}`,
        indexKey: indices[indices.length - 1],
    };
}
export function parseJavaArrayAccessExpression(expr) {
    const trimmed = expr?.trim();
    if (!trimmed)
        return null;
    // `grid[0][0]` — numeric indices only (matches constant-prop storage keys).
    const multiNumeric = trimmed.match(/^(\w+)((?:\[\d+\])+)$/);
    if (multiNumeric) {
        const base = multiNumeric[1];
        const indices = [...multiNumeric[2].matchAll(/\[(\d+)\]/g)].map(part => part[1]);
        if (indices.length === 0)
            return null;
        const { arrayName, indexKey } = javaArrayElementStorageKey(base, indices);
        return { base, arrayName, indexKey, displayVar: trimmed };
    }
    // `arr[0]`, `params[i]` — single subscript (legacy matcher shape).
    const single = trimmed.match(/^(\w+)\[([^\]]+)\]$/);
    if (!single)
        return null;
    const base = single[1];
    const indexKey = single[2].trim();
    return { base, arrayName: base, indexKey, displayVar: trimmed };
}
//# sourceMappingURL=java-array-element-keys.js.map