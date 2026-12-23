/**
 * The host's single Gateway HTTP client.
 *
 * Every Gateway request from tools, TUI, DNN, headless receipts, the virtual-gui
 * panel and plugin lifecycle goes through this module: plain JSON, NDJSON streams
 * and binary frame/view responses, with caller headers, lease holder, timeouts,
 * abort handling and Result/Failure decoding in one place. External model
 * downloads are not Gateway HTTP and stay in the DNN download module.
 */
import { ABORT_HINT, HOLDER } from '../constants.js';
import { asRecord, isRecord } from '../contracts/dynamic.js';
import { callerHeaders, execSignal } from '../contracts/exec-context.js';
import { failure, isFailureCode } from '#shared/protocol/failure.js';
import { parseBackendBody } from './payload.js';
const DEFAULT_TIMEOUT_MS = 20000;
const HEALTH_TIMEOUT_MS = 1500;
function abortError(cause) {
    return new Error(ABORT_HINT, { cause });
}
function timeoutFailure(timeoutMs) {
    return failure('gateway_unreachable', {
        root_cause: 'Gateway 请求在 ' + String(timeoutMs) + 'ms 后超时',
        error: 'timeout',
        transport: true,
        timeoutMs,
    });
}
function transportFailure(error) {
    const message = error instanceof Error ? error.message : String(error);
    return failure('gateway_unreachable', {
        root_cause: 'Gateway 连接失败：' + message,
        error: message,
        transport: true,
    });
}
function malformedFailure(detail) {
    return failure('backend_error', { root_cause: 'Gateway 响应无法解析：' + detail });
}
function emptyBodyFailure() {
    return failure('backend_error', { root_cause: 'Gateway 返回了空响应体' });
}
function failureFromBody(status, text) {
    const parsed = parseBackendBody(text);
    const rawCode = typeof parsed.code === 'string'
        ? parsed.code
        : typeof parsed.error === 'string'
            ? parsed.error
            : '';
    const code = rawCode && isFailureCode(rawCode) ? rawCode : 'backend_error';
    const rootCause = typeof parsed.root_cause === 'string'
        ? parsed.root_cause
        : typeof parsed.error === 'string'
            ? parsed.error
            : 'Gateway HTTP ' + String(status);
    return failure(code, { ...parsed, root_cause: rootCause }, { http: status, legacyAliases: true });
}
function requestHeaders(req) {
    if (req.hostScope) {
        return {
            ...(req.body !== undefined ? { 'content-type': 'application/json' } : {}),
            'x-dsh-host-id': req.hostScope.hostId,
        };
    }
    return {
        ...(req.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...callerHeaders(),
    };
}
function requestBody(req, withHolder = true) {
    if (req.body === undefined)
        return undefined;
    const body = asRecord(req.body);
    // Host-scoped switch actions carry no caller/lease identity.
    return JSON.stringify(withHolder && !req.hostScope ? { ...body, holder: HOLDER } : body);
}
/** Timer and signal live for the whole request, including body/stream reads. */
function startRequest(req, callerSignal) {
    const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const own = new AbortController();
    let fired = false;
    const timer = setTimeout(() => {
        fired = true;
        own.abort();
    }, timeoutMs);
    const external = execSignal();
    const signals = [external, callerSignal, own.signal].filter((value) => value instanceof AbortSignal);
    return {
        timeoutMs,
        signal: signals.length > 0 ? AbortSignal.any(signals) : undefined,
        external,
        caller: callerSignal,
        fired: () => fired,
        done: () => clearTimeout(timer),
    };
}
/** True when the caller (not our timeout) cancelled: cancellation is not a Failure. */
function callerAborted(ctx) {
    return Boolean(ctx.caller?.aborted || ctx.external?.aborted);
}
function lowerHeaders(headers) {
    const out = {};
    headers.forEach((value, key) => {
        out[key.toLowerCase()] = value;
    });
    return out;
}
function parseJsonResponse(status, text) {
    if (!text.trim())
        return { ok: false, failure: emptyBodyFailure() };
    const parsed = parseBackendBody(text);
    if (parsed.parseError) {
        return { ok: false, failure: malformedFailure(String(parsed.parseError)) };
    }
    if (status < 200 || status >= 300)
        return { ok: false, failure: failureFromBody(status, text) };
    return { ok: true, value: parsed };
}
async function emitNdjson(response, onEvent) {
    if (!response.ok) {
        return { ok: false, failure: failureFromBody(response.status, await response.text()) };
    }
    if (!response.body)
        return { ok: false, failure: emptyBodyFailure() };
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let received = 0;
    const emitLine = (line) => {
        const trimmed = line.trim();
        if (!trimmed)
            return null;
        let parsed;
        try {
            parsed = JSON.parse(trimmed);
        }
        catch {
            return malformedFailure('bad NDJSON line');
        }
        if (!isRecord(parsed))
            return malformedFailure('not an object');
        if (parsed.heartbeat === true)
            return null;
        onEvent(parsed);
        return null;
    };
    for (;;) {
        const { done, value } = await reader.read();
        if (done)
            break;
        received += value.length;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
            const failure = emitLine(line);
            if (failure) {
                try {
                    await reader.cancel();
                }
                catch {
                    /* the malformed line is the reported failure */
                }
                return { ok: false, failure };
            }
        }
    }
    if (received === 0)
        return { ok: false, failure: emptyBodyFailure() };
    buffer += decoder.decode();
    const failure = emitLine(buffer);
    if (failure) {
        try {
            await reader.cancel();
        }
        catch {
            /* the malformed line is the reported failure */
        }
        return { ok: false, failure };
    }
    return { ok: true, value: undefined };
}
export function createGatewayClient(deps) {
    const baseUrl = deps.baseUrl;
    const doFetch = deps.fetch ?? ((input, init) => fetch(input, init));
    async function health(signal) {
        const own = new AbortController();
        const timer = setTimeout(() => own.abort(), HEALTH_TIMEOUT_MS);
        const merged = signal ? AbortSignal.any([signal, own.signal]) : own.signal;
        try {
            const response = await doFetch(baseUrl + '/health', { signal: merged });
            if (!response.ok)
                return null;
            const body = await response.json();
            return isRecord(body) ? body : null;
        }
        catch {
            return null;
        }
        finally {
            clearTimeout(timer);
        }
    }
    async function requestJson(req, signal) {
        const ctx = startRequest(req, signal);
        try {
            const response = await doFetch(baseUrl + req.path, {
                method: req.method,
                headers: requestHeaders(req),
                body: requestBody(req),
                signal: ctx.signal,
            });
            const text = await response.text();
            return parseJsonResponse(response.status, text);
        }
        catch (error) {
            if (callerAborted(ctx))
                throw abortError(error);
            return {
                ok: false,
                failure: ctx.fired() ? timeoutFailure(ctx.timeoutMs) : transportFailure(error),
            };
        }
        finally {
            ctx.done();
        }
    }
    async function requestNdjson(req, onEvent, signal) {
        const ctx = startRequest(req, signal);
        try {
            const response = await doFetch(baseUrl + req.path, {
                method: req.method,
                headers: requestHeaders(req),
                body: requestBody(req),
                signal: ctx.signal,
            });
            return await emitNdjson(response, onEvent);
        }
        catch (error) {
            if (callerAborted(ctx))
                throw abortError(error);
            return {
                ok: false,
                failure: ctx.fired() ? timeoutFailure(ctx.timeoutMs) : transportFailure(error),
            };
        }
        finally {
            ctx.done();
        }
    }
    async function requestBytes(req, signal) {
        const ctx = startRequest(req, signal);
        try {
            const response = await doFetch(baseUrl + req.path, {
                method: req.method,
                headers: requestHeaders(req),
                // Binary responses (frame/view) are read gates; the lease holder belongs
                // to the JSON/NDJSON write channel only. This keeps the alpha.1 /view body.
                body: requestBody(req, false),
                signal: ctx.signal,
            });
            const bytes = new Uint8Array(await response.arrayBuffer());
            if (!response.ok) {
                return {
                    ok: false,
                    failure: failureFromBody(response.status, new TextDecoder().decode(bytes)),
                };
            }
            return {
                ok: true,
                value: { status: response.status, headers: lowerHeaders(response.headers), bytes },
            };
        }
        catch (error) {
            if (callerAborted(ctx))
                throw abortError(error);
            return {
                ok: false,
                failure: ctx.fired() ? timeoutFailure(ctx.timeoutMs) : transportFailure(error),
            };
        }
        finally {
            ctx.done();
        }
    }
    return { health, requestJson, requestNdjson, requestBytes };
}
/**
 * Body view for the model-text path: a successful JSON body, or the decoded
 * Failure shaped as a body record so the existing text projection (leasedText /
 * gatewayFailure / isFailureBody) stays the single reader of that shape.
 */
function bodyView(result) {
    if (result.ok)
        return asRecord(result.value);
    return { ...result.failure };
}
export async function gatewayJson(client, path, timeoutMs) {
    return bodyView(await client.requestJson({ method: 'GET', path, timeoutMs }));
}
export async function gatewayPost(client, path, body, timeoutMs) {
    return bodyView(await client.requestJson({ method: 'POST', path, body, timeoutMs }));
}
//# sourceMappingURL=index.js.map