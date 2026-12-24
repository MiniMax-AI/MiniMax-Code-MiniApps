/**
 * Config-file security checks (RealVuln study, fix 2).
 *
 * Application config files (`application.yml` / `*.properties`, compose
 * files, `.env`) are not source code, so no per-file pass reads them. The CLI
 * hands them to `analyzeProject` as `AnalyzerOptions.resources`, and this
 * module scans their text line by line:
 *
 *   - `hardcoded-credential` (CWE-798): a password / secret / token / API key
 *     / signing or encryption key set to a literal, or to a `${ENV:default}` /
 *     `${ENV:-default}` whose default is a literal (the default ships with the
 *     app). A key in a config file is a deployment credential like any other,
 *     so it is reported as CWE-798, not CWE-321 (CWE-321 stays for keys
 *     hardcoded in source).
 *   - `session-timeout-excessive` (CWE-613): a session lifetime over 8 hours
 *     or never expiring (`-1`).
 *   - `insecure-cookie-config` (CWE-614) / `cookie-httponly-disabled`
 *     (CWE-1004): session cookie `secure` / `http-only` set to false.
 *   - `actuator-exposed` (CWE-200): every actuator endpoint exposed (`*`).
 *   - `debug-enabled-config` (CWE-215): debug mode / SQL echo switched on.
 *
 * Example, template, i18n and test config files are skipped. The module is
 * text-only (no filesystem access) so it runs in every host.
 */
import { isTestFile } from './passes/scan-secrets-pass.js';
/** Resource paths this module scans (the CLI collects the same set). */
export const CONFIG_RESOURCE_RE = /(?:^|[\\/])(?:[^\\/]+\.(?:properties|ya?ml)|\.env(?:\.[\w.-]+)?|[^\\/]*\.env)$/i;
const SKIP_NAME_RE = /(?:example|sample|template|dist|-test|_test|\.test|test\.|-ci\b|openapi|swagger|lock\.ya?ml$|^\.?pnpm|^\.?yarnrc|^\.?travis|^\.?gitlab-ci|^codecov|^mkdocs|^\.?pre-commit|^dependabot|^renovate|^netlify|^vercel|^chart|^values|^crowdin|^\.?prettierrc|^\.?eslintrc|^\.?golangci|^\.?markdownlint|^\.?readthedocs|^\.?condarc|^environment\.ya?ml$|^conda|^codemagic|^pubspec)/i;
const I18N_NAME_RE = /(?:^|[._-])(?:messages|labels|lang|locale|i18n|strings|translations?|validation)(?:[._-]|$)|_[a-z]{2}(?:_[A-Z]{2})?\.properties$/i;
const CI_DIR_RE = /(?:^|[\\/])(?:\.github|\.circleci|\.gitlab|\.buildkite|helm|charts|k8s|kubernetes|manifests|ansible|openapi|swagger|docs?|i18n|locales?|translations)(?:[\\/])/i;
/** True when `path` is an application config file worth scanning. */
export function isScannableConfigResource(path) {
    if (!CONFIG_RESOURCE_RE.test(path))
        return false;
    if (isTestFile(path))
        return false;
    if (CI_DIR_RE.test(path))
        return false;
    const base = path.split(/[\\/]/).pop() ?? path;
    if (I18N_NAME_RE.test(base))
        return false;
    if (SKIP_NAME_RE.test(base))
        return false;
    return true;
}
const CRED_KEY_RE = /(?:password|passwd|passphrase|secret|token|api[-_.]?key|access[-_.]?key|credential|signing[-_.]?key|private[-_.]?key|client[-_.]?secret|auth[-_.]?key|master[-_.]?key)/i;
const CRYPTO_KEY_RE = /(?:secret[-_.]?key|signing|jwt|jws|jwe|encrypt|encryption|private[-_.]?key|hmac|aes|cipher|crypto|master[-_.]?key|session[-_.]?secret|cookie[-_.]?secret|key[-_.]?secret)/i;
/** A credential-named key whose leaf says it is not the secret itself. */
const NON_SECRET_LEAF_RE = /(?:^|[-_.])(?:expir\w*|ttl|timeout|validity\w*|valid\w*|length|size|header|name|names|url|uri|uris|endpoint|path|enabled|enable|type|prefix|suffix|algorithm|alg|policy|strength|count|max\w*|min\w*|duration|seconds|minutes|hours|days|age|file|location|store[-_.]?type|issuer|audience|scope|scopes|mode|strategy|param|parameter|field|key[-_.]?id|id|regex|pattern|hash[-_.]?algorithm|encoder|format|version|reset|refresh[-_.]?interval|interval|lifetime|in[-_.]?seconds|ms|millis)$/i;
const NON_SECRET_VALUE_RE = /^(?:null|nil|none|~|true|false|yes|no|on|off|required|optional|changeit?|undefined|\*+|x+|<[^>]*>|\[[^\]]*\]|\{\{[\s\S]*\}\}|%\([^)]*\)s?|ENC\([^)]*\)|vault:[\s\S]*|secret:[\s\S]*|arn:[\s\S]*|https?:\/\/[\s\S]*|classpath:[\s\S]*|file:[\s\S]*)$/i;
const PLACEHOLDER_VALUE_RE = /^(?:your[-_]?[\w-]*|replace[-_]?me[\w-]*|placeholder[\w-]*|todo|fixme|example[\w-]*|dummy|redacted|xxx+|\.\.\.|set[-_]?me|insert[-_]?[\w-]*|<[\w-]+>|\$\w+)$/i;
/** `value # note` → `value` (a `#` only starts a comment after a space or tab). */
export function stripTrailingComment(v) {
    const i = v.search(/[ \t]#/);
    return (i >= 0 ? v.slice(0, i) : v).trim();
}
/**
 * The default of `${NAME:default}` / `${NAME:-default}` / `${NAME-default}`:
 * `undefined` when `v` is not such a reference, `null` when it has no default.
 */
function envDefault(v) {
    if (!v.startsWith('${') || !v.endsWith('}'))
        return undefined;
    const inner = v.slice(2, -1).trim();
    const name = /^[\w.]*/.exec(inner)?.[0] ?? '';
    if (name === '')
        return undefined;
    const rest = inner.slice(name.length);
    if (rest === '' || rest.startsWith('?') || rest.startsWith(':?'))
        return null;
    if (rest.includes('}'))
        return undefined;
    if (rest.startsWith(':-'))
        return rest.slice(2);
    if (rest.startsWith(':') || rest.startsWith('-'))
        return rest.slice(1);
    return undefined;
}
/** The literal a config value carries (a `${ENV:default}` default counts), or null. */
export function configLiteralValue(raw) {
    let v = stripTrailingComment(raw.trim());
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))
        v = v.slice(1, -1).trim();
    if (v === '')
        return null;
    const env = envDefault(v);
    if (env !== undefined) {
        if (env === null)
            return null;
        const def = env.trim().replace(/^["']|["']$/g, '');
        return def === '' ? null : configLiteralValue(def);
    }
    if (/^\$\{|^\$[A-Za-z_]|^#\{|^@[\w.]+@$|^%[\w.]+%$/.test(v))
        return null;
    if (NON_SECRET_VALUE_RE.test(v))
        return null;
    if (PLACEHOLDER_VALUE_RE.test(v) || /your[-_]|replace[-_]?me|[-_]here$/i.test(v))
        return null;
    if (/\s/.test(v))
        return null;
    if (v.length < 4)
        return null;
    if (/^[0-9]+$/.test(v) && v.length < 6)
        return null;
    // Masked or elided values (`sk-??`, `____`, `***`): nothing real is committed.
    if (/\?\?|_{4,}|\*{3,}|\.{3,}/.test(v) || !/[A-Za-z0-9]{3}/.test(v))
        return null;
    return v;
}
/**
 * Key/value lines of a properties, `.env` or YAML file with their full key
 * path. YAML nesting is tracked by indentation (block mappings only; flow
 * mappings and multi-line scalars are skipped). Compose-style list entries
 * (`- KEY=value`) are read as `KEY = value` under the list's parent path.
 */
export function configLines(path, text) {
    const out = [];
    const lines = text.split(/\r?\n/);
    const yaml = /\.ya?ml$/i.test(path);
    const stack = [];
    let blockScalarIndent = -1;
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        if (raw.length > 2000)
            continue;
        const trimmed = raw.trim();
        if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith('!') || trimmed.startsWith('//'))
            continue;
        if (!yaml) {
            const m = /^\s*(?:export\s+)?([\w.\-[\]]+)\s*[=:](.*)$/.exec(raw);
            if (!m)
                continue;
            out.push({ line: i + 1, path: m[1].toLowerCase(), leaf: m[1], value: m[2].trim(), text: raw });
            continue;
        }
        const indent = raw.length - raw.trimStart().length;
        if (blockScalarIndent >= 0) {
            if (indent > blockScalarIndent)
                continue;
            blockScalarIndent = -1;
        }
        if (trimmed === '---' || trimmed === '...') {
            stack.length = 0;
            continue;
        }
        // List item: `- KEY=value` / `- "KEY=value"` (compose environment lists).
        const li = /^-\s+(["']?)([A-Za-z_][\w.-]*)\s*=(.*)$/.exec(trimmed);
        if (li) {
            while (stack.length > 0 && stack[stack.length - 1].indent >= indent)
                stack.pop();
            const parent = stack.map(s => s.key).join('.');
            let value = li[3].trim();
            if (li[1] !== '' && value.endsWith(li[1]))
                value = value.slice(0, -1).trim();
            out.push({ line: i + 1, path: (parent ? parent + '.' : '') + li[2].toLowerCase(), leaf: li[2], value, text: raw });
            continue;
        }
        const m = /^(?:-\s+)?["']?([\w.\-/@$]+)["']?\s*:(.*)$/.exec(trimmed);
        // `key:` must be followed by whitespace or nothing (`a:b` is a scalar).
        if (!m || (m[2] !== '' && !/^\s/.test(m[2])))
            continue;
        const keyIndent = trimmed.startsWith('- ') ? indent + 2 : indent;
        while (stack.length > 0 && stack[stack.length - 1].indent >= keyIndent)
            stack.pop();
        const key = m[1].toLowerCase();
        const value = m[2].trim();
        const parent = stack.map(s => s.key).join('.');
        const full = (parent ? parent + '.' : '') + key;
        if (value === '' || value.startsWith('&')) {
            stack.push({ indent: keyIndent, key });
            continue;
        }
        if (value === '|' || value === '>' || /^[|>][+-]?\d*$/.test(value)) {
            blockScalarIndent = keyIndent;
            continue;
        }
        out.push({ line: i + 1, path: full, leaf: m[1], value, text: raw });
    }
    return out;
}
const SESSION_CTX_RE = /(?:^|\.)(?:session|sessions|sa-token|satoken|servlet)(?:\.|$)|session[-_]?timeout|session[-_]?(?:max[-_]?)?age|session[-_]?ttl|session[-_]?expir/i;
const TIMEOUT_LEAF_RE = /^(?:timeout|active-timeout|activetimeout|max-age|maxage|max_age|ttl|expire|expires|expiration|lifetime|session[-_.]?timeout|session[-_.]?(?:max[-_.]?)?age|session[-_.]?ttl|session[-_.]?expir\w*|session_cookie_age)$/i;
/** Seconds a duration value means (`12h`, `30d`, `86400`, `PT12H`), or null. -1 → Infinity. */
export function durationSeconds(value, defaultUnitSeconds = 1) {
    const v = value.trim().replace(/^["']|["']$/g, '');
    const env = /^\$\{[^:}]+:-?([^}]*)\}$/.exec(v);
    if (env)
        return durationSeconds(env[1], defaultUnitSeconds);
    if (/^-1$/.test(v))
        return Infinity;
    const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w|sec|secs|seconds|min|mins|minutes|hours?|days?|weeks?)?$/i.exec(v);
    if (m) {
        const n = parseFloat(m[1]);
        const u = (m[2] ?? '').toLowerCase();
        const mult = u === '' ? defaultUnitSeconds
            : u === 'ms' ? 0.001
                : u.startsWith('s') ? 1
                    : u.startsWith('m') ? 60
                        : u.startsWith('h') ? 3600
                            : u.startsWith('d') ? 86400
                                : 604800;
        return n * mult;
    }
    const iso = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(v);
    if (iso && v.length > 1) {
        return (+(iso[1] ?? 0)) * 86400 + (+(iso[2] ?? 0)) * 3600 + (+(iso[3] ?? 0)) * 60 + (+(iso[4] ?? 0));
    }
    return null;
}
/** Longest session lifetime not reported: 8 hours (OWASP ASVS 3.3 asks for far less). */
export const MAX_SESSION_SECONDS = 8 * 3600;
function finding(file, l, rule_id, cwe, severity, message, fix) {
    return {
        id: `${rule_id}-${file}-${l.line}`,
        pass: 'scan-secrets',
        category: 'security',
        rule_id,
        cwe,
        severity,
        level: severity === 'critical' || severity === 'high' ? 'error' : 'warning',
        message,
        file,
        line: l.line,
        snippet: rule_id.startsWith('hardcoded-') ? `${l.leaf} = <redacted>` : l.text.trim().substring(0, 120),
        fix,
        evidence: { kind: 'config-file', key: l.path },
    };
}
/** Security findings for one application config file (see module doc). */
export function scanConfigResource(file, text) {
    if (!isScannableConfigResource(file))
        return [];
    if (text.length > 1_000_000)
        return [];
    const findings = [];
    const seen = new Set();
    const add = (f) => {
        const k = `${f.line}:${f.rule_id}`;
        if (seen.has(k))
            return;
        seen.add(k);
        findings.push(f);
    };
    for (const l of configLines(file, text)) {
        const leafLower = l.leaf.toLowerCase();
        const lastSeg = l.path.split('.').pop() ?? leafLower;
        // --- Hardcoded credentials / keys -----------------------------------
        if (CRED_KEY_RE.test(lastSeg) && !NON_SECRET_LEAF_RE.test(lastSeg)) {
            let lit = configLiteralValue(l.value);
            // A number under a token / key name is a count or a size (`max-tokens: 4096`);
            // only a password may be all digits.
            if (lit !== null && /^[0-9]+$/.test(lit) && !/pass|pwd/.test(lastSeg))
                lit = null;
            // A dotted property key (`spring.datasource.password`) or the key's own
            // name is a reference, not a value.
            if (lit !== null && lit.toLowerCase() !== lastSeg && !/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/.test(lit)) {
                const key = CRYPTO_KEY_RE.test(lastSeg) || (/(?:^|\.)(?:jwt|jws|token|signing|encrypt)/.test(l.path) && /secret|key/.test(lastSeg));
                add(finding(file, l, 'hardcoded-credential', 'CWE-798', 'high', key
                    ? `Hardcoded credential: signing / encryption key \`${l.leaf}\` is set to a literal in a config file`
                    : `Hardcoded credential: \`${l.leaf}\` is set to a literal in a config file`, key
                    ? 'Load signing / encryption keys from a secrets manager or an environment variable with no default; rotate the exposed key.'
                    : 'Move the credential to a secrets manager or an environment variable with no default value; rotate the exposed value.'));
                continue;
            }
        }
        const value = stripTrailingComment(l.value.trim()).replace(/^["']|["']$/g, '').trim();
        const boolFalse = /^(?:false|\$\{[^}]*:-?false\})$/i.test(value);
        const boolTrue = /^(?:true|1|yes|on|\$\{[^}]*:-?(?:true|1)\})$/i.test(value);
        // --- Session lifetime ------------------------------------------------
        if (TIMEOUT_LEAF_RE.test(lastSeg) && SESSION_CTX_RE.test(l.path) && !/cookie\.max[-_]?age$/.test(l.path)) {
            const secs = durationSeconds(value);
            if (secs !== null && secs > MAX_SESSION_SECONDS) {
                add(finding(file, l, 'session-timeout-excessive', 'CWE-613', 'medium', secs === Infinity ? `Session never expires: \`${l.path}\` is -1` : `Session lifetime \`${l.path}\` is longer than 8 hours (${value})`, 'Use a short idle timeout (for example 15–30 minutes) and an absolute session lifetime.'));
                continue;
            }
        }
        // --- Cookie flags ----------------------------------------------------
        if (/cookie|session/.test(l.path)) {
            if (/^(?:secure|cookie[-_.]?secure|session[-_.]?cookie[-_.]?secure|use[-_.]?secure[-_.]?cookie)$/i.test(lastSeg) && boolFalse) {
                add(finding(file, l, 'insecure-cookie-config', 'CWE-614', 'medium', `Session cookie sent without the Secure flag: \`${l.path}\` is false`, 'Set the cookie `secure` flag to true so the session cookie is never sent over plain HTTP.'));
                continue;
            }
            if (/^(?:http[-_.]?only|httponly|cookie[-_.]?http[-_.]?only|session[-_.]?cookie[-_.]?httponly)$/i.test(lastSeg) && boolFalse) {
                add(finding(file, l, 'cookie-httponly-disabled', 'CWE-1004', 'medium', `Session cookie readable from JavaScript: \`${l.path}\` is false`, 'Set the cookie `http-only` flag to true.'));
                continue;
            }
        }
        // --- Actuator exposure -----------------------------------------------
        if (/(?:^|\.)exposure\.include$/.test(l.path) && /^["']?\*["']?$/.test(value)) {
            add(finding(file, l, 'actuator-exposed', 'CWE-200', 'medium', 'Every Spring Boot actuator endpoint is exposed over HTTP (`include: *`)', 'Expose only the endpoints you need (for example `health,info`) and protect the rest.'));
            continue;
        }
        // --- Debug switches --------------------------------------------------
        if (boolTrue && (/^(?:debug|flask_debug|django_debug|app_debug|show[-_]?sql|sql[-_]?echo|echo[-_]?sql|devtools)$/i.test(lastSeg) && !/logging|log\.|level/.test(l.path)
            || /^spring\.devtools\.(?:remote|restart)\.enabled$/.test(l.path)
            || /^spring\.h2\.console\.enabled$/.test(l.path))) {
            add(finding(file, l, 'debug-enabled-config', 'CWE-215', 'medium', `Debug mode switched on in a config file: \`${l.path}\``, 'Turn debug output off outside local development.'));
            continue;
        }
    }
    return findings;
}
//# sourceMappingURL=config-secrets.js.map