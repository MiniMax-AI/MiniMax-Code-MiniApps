// Typed failure construction. Defaults come from contracts/source/errors.json;
// callers may override details but never invent an unregistered code.
import { FAILURE_CODES } from './failure-codes.generated.js';
export function isFailureCode(code) {
    return Object.prototype.hasOwnProperty.call(FAILURE_CODES, code);
}
export function failure(code, details = {}, opts = {}) {
    if (!isFailureCode(code)) {
        throw new Error('unregistered failure code: ' + String(code));
    }
    const spec = FAILURE_CODES[code];
    const body = {
        ...details,
        ok: false,
        code,
        error: code,
        hint: spec.fix,
        stage: opts.stage ?? spec.stage,
        http: opts.http ?? spec.http,
        retryable: opts.retryable ?? spec.retryable,
    };
    if (opts.legacyAliases) {
        body.error = typeof details.error === 'string' ? details.error : code;
        body.hint = typeof details.hint === 'string' ? details.hint : spec.fix;
    }
    return body;
}
function messageOf(e) {
    if (e instanceof Error)
        return e.message;
    return String(e);
}
/** Unknown exceptions always become internal_error; never infer a stage from text. */
export function failureFromUnknown(e) {
    return failure('internal_error', { error: messageOf(e), cause: messageOf(e) });
}
//# sourceMappingURL=failure.js.map