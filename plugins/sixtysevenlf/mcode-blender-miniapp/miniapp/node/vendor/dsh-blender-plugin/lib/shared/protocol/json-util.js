export function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** String coercion that keeps the historical String(v ?? '') call-site behaviour. */
export function text(value) {
    return value === undefined || value === null ? '' : String(value);
}
//# sourceMappingURL=json-util.js.map