/**
 * cognium-dev #818 — taint-coverage rust channel rows the nightly still
 * misses (ch03 `grpc`, ch04 `serverless`).
 *
 * The scanned fixtures are module-level `pub fn <channel>(arg: &str)` whose
 * parameter reaches `Command::new("sh").args(...)`. Rust call extraction does
 * not record `in_method`, so the parameter-to-sink pass never sees them, and
 * the #292 gate would drop a bare `&str` parameter anyway. These two names
 * are transport entry points by signature (same posture as the JS/TS channel
 * export names). A public helper with any other name stays gated. Matching
 * is on the function signature, never on a file name.
 */
const RUST_CHANNEL_ENTRY_NAMES = new Set([
    'grpc',
    'serverless',
]);
const RUST_CHANNEL_STRING_PARAM = /^(?:&mut|&)?(?:str|String)$/;
export function isRustChannelEntry(method) {
    if (!RUST_CHANNEL_ENTRY_NAMES.has(method.name))
        return false;
    if (!method.modifiers.includes('pub'))
        return false;
    if (method.parameters.length !== 1)
        return false;
    const ty = (method.parameters[0]?.type ?? '').replace(/\s+/g, '');
    return RUST_CHANNEL_STRING_PARAM.test(ty);
}
/** Name of a rust channel entry enclosing `line`, or null. */
export function rustChannelEntryNameAt(types, line) {
    let best;
    for (const type of types) {
        for (const method of type.methods) {
            if (method.start_line <= line && line <= method.end_line) {
                if (!best || method.end_line - method.start_line < best.end_line - best.start_line) {
                    best = method;
                }
            }
        }
    }
    return best && isRustChannelEntry(best) ? best.name : null;
}
//# sourceMappingURL=rust-channel-entry.js.map