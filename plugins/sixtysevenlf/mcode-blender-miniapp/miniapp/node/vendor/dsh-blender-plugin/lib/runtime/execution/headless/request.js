export class HeadlessRequestError extends Error {
    code = 'invalid_params';
    field;
    constructor(field, message) {
        super(message);
        this.name = 'HeadlessRequestError';
        this.field = field;
    }
}
function invalid(field, message) {
    throw new HeadlessRequestError(field, message);
}
function isRecord(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}
/** Parse the documented headless command-line string without a shell or quoting surprises. */
export function tokenizeCommandArgs(raw, field = 'args') {
    const out = [];
    let cur = '';
    let quote = null;
    let started = false;
    const chars = Array.from(raw);
    for (let i = 0; i < chars.length; i++) {
        const c = chars[i];
        if (quote) {
            if (c === quote) {
                quote = null;
            }
            else if (c === '\\' && quote === '"' && i + 1 < chars.length) {
                cur += chars[++i];
            }
            else {
                cur += c;
            }
            started = true;
            continue;
        }
        if (c === '"' || c === "'") {
            quote = c;
            started = true;
            continue;
        }
        if (c === '\\' && i + 1 < chars.length) {
            cur += chars[++i];
            started = true;
            continue;
        }
        if (/\s/.test(c)) {
            if (started)
                out.push(cur);
            cur = '';
            started = false;
            continue;
        }
        cur += c;
        started = true;
    }
    if (quote)
        invalid(field, field + ' 含未闭合引号');
    if (started)
        out.push(cur);
    return out;
}
function parseJson(raw, field, shape) {
    let v = raw;
    if (typeof v === 'string') {
        const s = v.trim();
        if (!s)
            return undefined;
        try {
            v = JSON.parse(s);
        }
        catch {
            invalid(field, field + ' 必须是合法 JSON');
        }
    }
    if (shape === 'object' ? !isRecord(v) : !(isRecord(v) || Array.isArray(v))) {
        invalid(field, field + ' 必须是 JSON ' + (shape === 'object' ? '对象' : '对象或数组'));
    }
    return v;
}
/**
 * One semantic request for both historical camelCase callers and public snake_case job params.
 * Invalid documented input throws HeadlessRequestError(invalid_params) before any process is spawned.
 */
export function normalizeHeadlessRequest(raw) {
    const out = { ...raw };
    copyAliasedFields(raw, out);
    copyPassthroughFields(raw, out);
    delete out.kind;
    delete out.caller;
    parseStructuredFields(raw, out);
    out.args = normalizeCommandArgs(raw.args);
    validateNormalized(out);
    return out;
}
const ALIAS_FIELDS = [
    ['scriptFile', 'script_file'],
    ['factoryStartup', 'factory_startup'],
    ['outJson', 'out_json'],
    ['includeNoise', 'include_noise'],
    ['timeoutMs', 'timeout_ms'],
    ['runId', 'run_id'],
    ['hardExit', 'hard_exit'],
    ['useUserConfig', 'use_user_config'],
];
const PASSTHROUGH_FIELDS = [
    'script',
    'file',
    'outdir',
    'preload',
    'workdir',
    'env',
    'engine',
    'gpu',
    'bootstrap',
];
function copyAliasedFields(raw, out) {
    for (const [camel, snake] of ALIAS_FIELDS) {
        const v = raw[camel] !== undefined ? raw[camel] : raw[snake];
        delete out[snake];
        if (v !== undefined)
            out[camel] = v;
    }
}
function copyPassthroughFields(raw, out) {
    for (const field of PASSTHROUGH_FIELDS) {
        const v = raw[field];
        if (v !== undefined)
            out[field] = v;
    }
}
function parseStructuredFields(raw, out) {
    const env = parseOptionalJson(raw.env, 'env', 'object');
    if (env !== undefined)
        out.env = env;
    const expect = parseOptionalJson(raw.expect, 'expect', 'object');
    if (expect !== undefined)
        out.expect = expect;
    const shots = parseOptionalJson(raw.shots, 'shots', 'object-or-array');
    if (shots !== undefined)
        out.shots = shots;
}
function parseOptionalJson(raw, field, shape) {
    if (raw === undefined || raw === null)
        return undefined;
    return parseJson(raw, field, shape);
}
function normalizeCommandArgs(raw) {
    if (raw === undefined || raw === null || raw === '')
        return [];
    if (typeof raw === 'string')
        return tokenizeCommandArgs(raw);
    if (Array.isArray(raw))
        return raw.map((v) => String(v));
    invalid('args', 'headless args 必须是命令行字符串或字符串数组');
}
function validateNormalized(out) {
    const timeout = out.timeoutMs;
    if (timeout !== undefined && (typeof timeout !== 'number' || !Number.isFinite(timeout)))
        invalid('timeout_ms', 'timeout_ms 必须是数字');
    for (const [field, key] of [
        ['hard_exit', 'hardExit'],
        ['factory_startup', 'factoryStartup'],
        ['bootstrap', 'bootstrap'],
        ['include_noise', 'includeNoise'],
    ]) {
        const v = out[key];
        if (v !== undefined && typeof v !== 'boolean')
            invalid(field, field + ' 必须是 boolean');
    }
    for (const [field, key] of [
        ['script_file', 'scriptFile'],
        ['out_json', 'outJson'],
        ['run_id', 'runId'],
    ]) {
        const v = out[key];
        if (v !== undefined && typeof v !== 'string')
            invalid(field, field + ' 必须是字符串');
    }
    if (out.gpu !== undefined && typeof out.gpu !== 'boolean' && typeof out.gpu !== 'string')
        invalid('gpu', 'gpu 必须是 boolean 或字符串');
}
//# sourceMappingURL=request.js.map