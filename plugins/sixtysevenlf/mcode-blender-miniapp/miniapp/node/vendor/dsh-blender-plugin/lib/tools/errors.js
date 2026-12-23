import { isRecord } from '../contracts/dynamic.js';
import { failure, isFailureCode } from '#shared/protocol/failure.js';
const SECRET_PATTERNS = [
    [/\bsk-[A-Za-z0-9_-]{10,}\b/g, 'sk-***'],
    [/\b(Bearer\s+)[A-Za-z0-9._~+/-]{8,}/gi, '$1***'],
    [
        /((?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password)\s*[:=]\s*)[^\s,;]+/gi,
        '$1***',
    ],
    [/((?:COMFY_API_KEY|HF_TOKEN|DEEPSEEK_API_KEY|ANTHROPIC_API_KEY)\s*[:=]\s*)[^\s,;]+/g, '$1***'],
];
/** Strip stack frames, API keys and bearer/token values from a diagnostic. */
export function redactSecrets(input) {
    let text = String(input === undefined || input === null ? '' : input);
    text = text
        .split(/\r?\n/)
        .filter((line) => !/^\s*(?:Traceback \(most recent call last\)|File "|at .+\(.+:\d+:\d+\))/.test(line))
        .join('\n');
    for (const [pattern, replacement] of SECRET_PATTERNS)
        text = text.replace(pattern, replacement);
    return text.slice(0, 600);
}
/** Host-side cancellation (exec.signal abort) must keep propagating, not become a tool result. */
export function isHostAbort(error) {
    const text = String((isRecord(error) && error.message) || error || '');
    return /宿主取消了本次等待|exec\.signal.*abort|operation was aborted/i.test(text);
}
/** First readable line of an exception, with secrets/stack removed. */
export function errorLine(error) {
    const raw = isRecord(error) && 'message' in error ? error.message : error;
    const first = String(raw === undefined || raw === null ? 'unknown' : raw).split(/\r?\n/)[0] || 'unknown';
    return redactSecrets(first).slice(0, 240);
}
/**
 * Build a lossless tool failure from a registered code and semantic details.
 * Only codes registered in contracts/source/errors.json are accepted; failure()
 * rejects the rest. The envelope is flat (flat failure envelope).
 */
export function toolError(code, details, stage) {
    if (!isFailureCode(code))
        throw new Error('unregistered failure code: ' + String(code));
    const msg = redactSecrets(details.message).slice(0, 500);
    const next = String(details.next_action || '').trim() ||
        'blender_session action=status / action=doctor 查看 Gateway 与环境';
    const payload = {
        message: msg,
        next_action: next,
        root_cause: details.root_cause ?? msg,
        fix: details.fix ?? next,
        evidence: { code, ...(details.evidence || {}) },
    };
    if (details.detail !== undefined && details.detail !== null && String(details.detail).trim()) {
        payload.detail = redactSecrets(details.detail).slice(0, 400);
    }
    if (details.fallback)
        payload.fallback = details.fallback;
    const envelope = failure(code, payload, { stage });
    return {
        text: msg + '\ncode: ' + code + '\nnext_action: ' + next,
        envelope,
    };
}
//# sourceMappingURL=errors.js.map