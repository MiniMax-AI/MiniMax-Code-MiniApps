/**
 * Pass #90: scan-secrets (category: security, CWE-798)
 *
 * Detects hardcoded credentials across all 7 supported languages
 * (Java, JS/TS, Python, Go, Rust, Bash, HTML).
 *
 * Two detection layers:
 *
 *   1. Provider-specific regex patterns. ~18 high-confidence prefixes /
 *      shapes (AWS AKIA, GitHub `ghp_`/`gho_`/`ghs_`/`ghu_`/`ghr_`,
 *      GitLab `glpat-`, Stripe `sk_live_`/`rk_live_`/`pk_live_`/`pk_test_`/`sk_test_`/`rk_test_`, OpenAI `sk-`,
 *      Anthropic `sk-ant-`, Slack `xox[baprs]-`, Google `AIza`, JWT `eyJ..eyJ..`,
 *      PEM private keys, npm `npm_`). Each match emits a finding with
 *      `rule_id: 'hardcoded-credential'` (matches the legacy Bash
 *      detection in LanguageSourcesPass).
 *
 *   2. Shannon-entropy scan of inline string literals. For each
 *      base64-shaped or hex-shaped quoted string above the length gate,
 *      compute Shannon entropy; flag if it crosses the per-shape
 *      threshold. Heavily denylisted (UUIDs, bare SHA hashes, common
 *      placeholders like "changeme" / "your-key-here", env-var refs)
 *      and gated against test-file paths. Emits
 *      `rule_id: 'hardcoded-credential-entropy'` (distinct rule so users
 *      can filter the noisier entropy branch without losing provider
 *      coverage).
 *
 * Both layers dedupe against any prior `hardcoded-credential` /
 * `hardcoded-credential-entropy` findings already in the pipeline's
 * findings buffer, so the pre-existing Bash detection
 * (`findBashPatternFindings` in language-sources-pass.ts) is never
 * double-reported.
 *
 * Test files (path-based heuristic) are skipped entirely.
 *
 * Detection is regex-based on the raw source text, so the pass works
 * on every language without per-grammar tree walking. This is the same
 * approach used by `language-sources-pass.findBashPatternFindings` and
 * `todo-in-prod-pass`.
 */
import { pemHasInlineBody, isCliOptionKeyValue } from './_fp-allowlists.js';
import { DEMO_PATH_RE } from './source-semantics-pass.js';
/** Longest session lifetime not reported (kept equal to `config-secrets.ts`). */
const MAX_SESSION_SECONDS = 8 * 3600;
// ---------------------------------------------------------------------------
// Demo-path severity downgrade (cognium-dev #138 Filter 3 consumption)
//
// When the file lives under a demo / example / samples / integration-tests
// path segment, hardcoded-credential findings still fire (developers should
// still see them) but at reduced severity so they do not gate CI. Layer 2
// (`hardcoded-credential-entropy`) is intentionally excluded — the plan
// only targets the `hardcoded-credential` rule.
// ---------------------------------------------------------------------------
function applyDemoDowngrade(demoPath, severity, level) {
    if (!demoPath)
        return { severity, level };
    // Only downgrade `high`; a real critical secret (AWS AKIA, GitHub ghp_,
    // PEM private key) in a demo folder is still critical.
    //
    // The plan document (`distributed-painting-yeti.md`) speaks of a
    // "high → info" transition, but the `Severity` taxonomy is
    // `critical | high | medium | low` — `low` is the codebase-level
    // equivalent of "note-only severity" and pairs with SARIF level
    // `note`.
    if (severity === 'high') {
        return { severity: 'low', level: 'note' };
    }
    return { severity, level };
}
// ---------------------------------------------------------------------------
// Test-file skip heuristic
// ---------------------------------------------------------------------------
/** Path components and filename suffixes that mark test/fixture files. */
const TEST_PATH_RE = /(?:^|[\\/])(?:test|tests|spec|specs|__tests?__|__mocks?__|fixtures?|testdata)(?:[\\/]|$)/i;
const TEST_FILENAME_RE = /(?:\.(?:test|spec)\.[cm]?[jt]sx?|_test\.go|_test\.py|Test\.java|Tests\.java)$/i;
export function isTestFile(file) {
    return TEST_PATH_RE.test(file) || TEST_FILENAME_RE.test(file);
}
// ---------------------------------------------------------------------------
// Generated-code skip heuristic (#125)
//
// Generated files routinely embed high-entropy attribution keys, provenance
// hashes, and embedded resource blobs that trip the entropy layer. Wholesale
// skip them, same as test files. Cognium-dev #125.
// ---------------------------------------------------------------------------
const GENERATED_PATH_RE = /(?:^|[\\/])(?:gen|generated|build[\\/]generated|src[\\/](?:main|test)[\\/]generated|target[\\/]generated-sources|target[\\/]generated-test-sources|node_modules[\\/]\.cache)(?:[\\/]|$)/i;
const GENERATED_FILENAME_RE = /__[ch]\.java$|\.pb\.go$|_pb2\.py$|\.generated\.[cm]?[jt]sx?$/i;
export function isGeneratedFile(file) {
    return GENERATED_PATH_RE.test(file) || GENERATED_FILENAME_RE.test(file);
}
const PROVIDER_PATTERNS = [
    {
        name: 'AWS access key',
        regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
        severity: 'critical', level: 'error',
        fix: 'Rotate the AWS access key immediately and move it to an environment variable or AWS Secrets Manager.',
    },
    {
        name: 'GitHub personal access token',
        regex: /\bghp_[A-Za-z0-9]{36}\b/,
        severity: 'critical', level: 'error',
        fix: 'Revoke the token at https://github.com/settings/tokens and store secrets in CI/CD secrets, not source.',
    },
    {
        name: 'GitHub OAuth token',
        regex: /\bgho_[A-Za-z0-9]{36}\b/,
        severity: 'critical', level: 'error',
        fix: 'Revoke the OAuth token and store secrets outside source control.',
    },
    {
        name: 'GitHub user-to-server token',
        regex: /\bghu_[A-Za-z0-9]{36}\b/,
        severity: 'critical', level: 'error',
        fix: 'Revoke the GitHub user-to-server token and store secrets outside source control.',
    },
    {
        name: 'GitHub server-to-server token',
        regex: /\bghs_[A-Za-z0-9]{36}\b/,
        severity: 'critical', level: 'error',
        fix: 'Revoke the GitHub server-to-server token and store secrets outside source control.',
    },
    {
        name: 'GitHub refresh token',
        regex: /\bghr_[A-Za-z0-9]{36}\b/,
        severity: 'critical', level: 'error',
        fix: 'Revoke the GitHub refresh token and store secrets outside source control.',
    },
    // Fine-grained PATs: `github_pat_` + 22 chars + `_` + 59 chars. (#553)
    {
        name: 'GitHub fine-grained personal access token',
        regex: /\bgithub_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{59}\b/,
        severity: 'critical', level: 'error',
        fix: 'Revoke the fine-grained personal access token at https://github.com/settings/tokens and store secrets outside source control.',
    },
    // GitLab personal / project / group access tokens use the `glpat-` prefix.
    // Length is not fixed (legacy bodies are about 20 characters; routable
    // tokens are longer), so the floor is 20 and there is no max. (#577)
    {
        name: 'GitLab personal access token',
        regex: /\bglpat-[A-Za-z0-9_-]{20,}\b/,
        severity: 'critical', level: 'error',
        fix: 'Revoke the GitLab personal access token and store it outside source control.',
    },
    {
        name: 'Stripe live secret key',
        regex: /\bsk_live_[A-Za-z0-9]{24,}\b/,
        severity: 'critical', level: 'error',
        fix: 'Rotate the Stripe secret key in the Stripe Dashboard and load it from a secrets manager.',
    },
    // Restricted keys (`rk_live_`) authorize live API calls the same way secret
    // keys do. Length floor matches `sk_live_` ({24,}): Stripe documents both
    // as a prefix plus a long alphanumeric secret, and does not publish a
    // shorter live form. (#574)
    {
        name: 'Stripe live restricted key',
        regex: /\brk_live_[A-Za-z0-9]{24,}\b/,
        severity: 'critical', level: 'error',
        fix: 'Rotate the Stripe restricted key in the Stripe Dashboard and load it from a secrets manager.',
    },
    // Publishable keys are meant to be embedded in a client. Keep the finding
    // so the key is still visible, but at informational severity. (#552)
    {
        name: 'Stripe live publishable key',
        regex: /\bpk_live_[A-Za-z0-9]{24,}\b/,
        severity: 'low', level: 'note',
        fix: 'Publishable keys are not secret. Prefer loading them from configuration rather than a backend source file.',
    },
    {
        name: 'Stripe test publishable key',
        regex: /\bpk_test_[A-Za-z0-9]{24,}\b/,
        severity: 'low', level: 'note',
        fix: 'Publishable keys are not secret. Prefer loading them from configuration rather than a backend source file.',
    },
    // Test-mode secret and restricted keys still authorize the test account.
    // Same length floor as the live forms. Severity is high, not critical (#576).
    {
        name: 'Stripe test secret key',
        regex: /\bsk_test_[A-Za-z0-9]{24,}\b/,
        severity: 'high', level: 'warning',
        fix: 'Rotate the Stripe test secret key in the Stripe Dashboard and load it from a secrets manager.',
    },
    {
        name: 'Stripe test restricted key',
        regex: /\brk_test_[A-Za-z0-9]{24,}\b/,
        severity: 'high', level: 'warning',
        fix: 'Rotate the Stripe test restricted key in the Stripe Dashboard and load it from a secrets manager.',
    },
    {
        name: 'OpenAI API key',
        regex: /\bsk-[A-Za-z0-9]{48}\b/,
        severity: 'critical', level: 'error',
        fix: 'Revoke the OpenAI key at https://platform.openai.com/api-keys and load from environment.',
    },
    // Project keys (`sk-proj-`) are a different prefix from the legacy 48-char
    // secret. OpenAI does not publish one length, so the body floor is 48 and
    // there is no max and no entropy gate. The hyphen after `proj` keeps this
    // from matching the legacy pattern. (#551)
    {
        name: 'OpenAI project API key',
        regex: /\bsk-proj-[A-Za-z0-9_-]{48,}\b/,
        severity: 'critical', level: 'error',
        fix: 'Revoke the OpenAI project key at https://platform.openai.com/api-keys and load from environment.',
    },
    {
        name: 'Anthropic API key',
        regex: /\bsk-ant-[A-Za-z0-9_-]{90,}\b/,
        severity: 'critical', level: 'error',
        fix: 'Revoke the Anthropic key in the Console and load from environment.',
    },
    {
        name: 'Slack token',
        regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
        severity: 'critical', level: 'error',
        fix: 'Revoke the Slack token and load from environment.',
    },
    {
        name: 'Google API key',
        regex: /\bAIza[0-9A-Za-z_-]{35}\b/,
        severity: 'critical', level: 'error',
        fix: 'Restrict the Google API key by referrer / IP in the GCP console or revoke it.',
    },
    {
        name: 'JSON Web Token',
        regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
        severity: 'critical', level: 'error',
        fix: 'JWTs in source carry whatever scope they were minted with; rotate signing keys and remove the token.',
    },
    {
        name: 'PEM private key',
        regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/,
        severity: 'critical', level: 'error',
        fix: 'Remove the private key from source control immediately, rotate the corresponding public key, and store keys outside the repository.',
    },
    {
        name: 'npm access token',
        regex: /\bnpm_[A-Za-z0-9]{36}\b/,
        severity: 'critical', level: 'error',
        fix: 'Revoke the npm token at https://www.npmjs.com/settings/<user>/tokens and load from environment.',
    },
];
// ---------------------------------------------------------------------------
// Named-credential patterns (layer 1b)
//
// Catches config-style constant assignments where the LHS identifier carries
// a credential keyword (PASSWORD / SECRET / TOKEN / API_KEY / PRIVATE_KEY /
// ACCESS_KEY) and the RHS is a non-trivial string literal. Covers the cases
// the provider-prefix layer misses (custom passwords like
// "Pr0d-DB-pass!2024") and the entropy layer misses (low-entropy English /
// punctuation-heavy values that fail the base64-ish / hex-ish gate).
//
// Cross-language: works on Python / JS / TS / Java / Go / Rust because it
// operates on raw line text and only requires the LHS-keyword → `=`/`:` →
// quoted-literal shape, which is shared across all six. The Bash detector
// in language-sources-pass.ts already covers shell-syntax assignments.
//
// FP guards:
//   - Skip placeholder values (changeme / your-key-here / etc).
//   - Skip empty / single-char values.
//   - Skip values that are obviously dynamic (env-var refs, function calls,
//     concatenation, template-literal interpolation).
//   - Skip lines that look like function / method declarations (parameter
//     names with credential keywords are common: `func setPassword(pw string)`).
//   - Skip lines that look like comparisons (`==`, `===`, `!=`).
//
// (cognium-dev #109 — CWE-260 hardcoded credential in config files.)
// ---------------------------------------------------------------------------
const CRED_KEYWORD_RE = /\b([A-Za-z_$][\w$]*?(?:password|passwd|secret|api[_-]?key|auth[_-]?token|private[_-]?key|access[_-]?key)[\w$]*?)\s*[:=]\s*["'`]([^"'`\s$][^"'`\n]{2,})["'`]/i;
const CRED_DYNAMIC_VALUE_RE = /\$\{|process\.env|os\.environ|os\.Getenv|System\.getenv/;
const CRED_FUNCTION_DECL_RE = /\b(?:function|func|def|fn)\s+\w+\s*\(/;
const CRED_COMPARISON_RE = /(?:===?|!==?|>=|<=|<>)\s*["'`]/;
// #130 — value-shape gate negative-shape predicates.
// Dotted property-key strings (e.g. "sentinel.dashboard.auth.password",
// "jib.from.auth.password", "eurekaServer.proxyPassword") look like
// credential values to the named-credential layer but are actually
// config property keys passed to a property lookup. Allows camelCase
// in both halves to cover "eurekaServer.proxyPassword".
const PROPERTY_KEY_RE = /^[a-z][a-zA-Z0-9_-]*\.[a-zA-Z][a-zA-Z0-9_.-]*$/;
// Plain camelCase / snake_case identifier (e.g. "client_secret",
// "remoteApiKey", "aiApiKey") — also commonly a config key, not a
// credential value.
const PLAIN_IDENTIFIER_RE = /^[a-z][a-zA-Z_]*$/;
/**
 * Count the number of character classes present in a string.
 * Returns 1-4 covering: lowercase, uppercase, digit, non-alphanumeric.
 * Used by the #130 value-shape gate; real credentials almost always
 * mix at least two classes.
 */
function charClassDiversity(s) {
    let n = 0;
    if (/[a-z]/.test(s))
        n++;
    if (/[A-Z]/.test(s))
        n++;
    if (/[0-9]/.test(s))
        n++;
    if (/[^a-zA-Z0-9]/.test(s))
        n++;
    return n;
}
/** Variable / parameter / field declarations whose IDENTIFIER carries the credential keyword. */
function isLikelyCredentialAssignment(line) {
    // Skip function declarations: `def login(password): ...`, `func auth(token string) {`
    if (CRED_FUNCTION_DECL_RE.test(line))
        return null;
    // Skip equality comparisons that happen to involve a string literal.
    if (CRED_COMPARISON_RE.test(line))
        return null;
    const m = line.match(CRED_KEYWORD_RE);
    if (!m)
        return null;
    const name = m[1];
    const value = m[2];
    // Reject placeholder / dynamic values (the entropy layer's denylist
    // also catches these; duplicated here so this layer is self-contained).
    if (PLACEHOLDER_RE.test(value))
        return null;
    if (CRED_DYNAMIC_VALUE_RE.test(value))
        return null;
    // Single-char / obviously-empty values.
    if (value.length < 3)
        return null;
    // Reject all-same-char (e.g. "xxx", "----").
    if (isAllSameChar(value))
        return null;
    // #326 D — the value IS its own declaring identifier (a config key name or
    // placeholder, not a secret): `LicenseReportPassword = "LicenseReportPassword"`,
    // `ViewPasswordBtn = "ViewPasswordBtn"`. A real credential is never equal to
    // the variable that holds it. Case-insensitive to cover casing variants.
    if (value.toLowerCase() === name.toLowerCase())
        return null;
    // XML namespace / URI values that merely contain a credential keyword
    // (e.g. an OOXML namespace `http://…/password`) are not secrets.
    if (/^(?:https?:\/\/|urn:|xmlns)/i.test(value))
        return null;
    // #130 — value-shape gate (positive predicates).
    // Real credentials are ≥ 12 chars, have entropy ≥ 3.5 bits/char, and
    // mix at least 2 character classes. Together these reject low-entropy
    // English-language phrases, single-class identifiers, and trivial
    // placeholders that the previous guards missed.
    if (value.length < 12)
        return null;
    if (shannonEntropy(value) < 3.5)
        return null;
    if (charClassDiversity(value) < 2)
        return null;
    // #130 — value-shape gate (negative predicates).
    // Reject the 3 cluster-2 FP shapes observed on Java OSS top-25:
    //   - dotted property-key strings ("sentinel.dashboard.auth.password")
    //   - plain identifiers ("client_secret", "remoteApiKey")
    //   - short numeric placeholders ("12345", "1234567")
    if (PROPERTY_KEY_RE.test(value))
        return null;
    if (PLAIN_IDENTIFIER_RE.test(value))
        return null;
    if (/^[0-9]+$/.test(value) && value.length < 16)
        return null;
    // #174 — CLI option-key constants (joptsimple / picocli / argparse4j /
    // commons-cli). Kebab-case value with at least one hyphen is the flag
    // name the user types on the command line, not a credential value.
    // JVM identifiers cannot contain hyphens, so a hyphen-bearing string
    // value is by construction not a JVM string secret.
    if (isCliOptionKeyValue(value))
        return null;
    return { name, value };
}
// ---------------------------------------------------------------------------
// Entropy patterns (layer 2)
// ---------------------------------------------------------------------------
/**
 * Single-line string-literal extraction across languages.
 * Matches "...", '...', `...`. Group 1: opening delimiter; Group 2: content.
 *
 * Intentionally does NOT try to parse escapes or multi-line strings —
 * we want the literal-text content as the user wrote it, which is what
 * Shannon entropy needs to see.
 */
const STRING_LITERAL_RE = /(["'`])((?:\\.|(?!\1)[^\\\n\r\u2028\u2029]){8,200})\1/g;
const BASE64ISH_RE = /^[A-Za-z0-9+/=_-]+$/;
const HEXISH_RE = /^[a-fA-F0-9]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PLACEHOLDER_RE = /(?:changeme|your[-_]?(?:key|secret|token|password)(?:[-_]?here)?|replace[-_]?me|example[-_]?(?:key|secret|token)?|placeholder|todo|fixme|test[-_]?(?:key|secret|token)|fake[-_]?(?:key|secret|token)|dummy|sample|insert[-_]?your)/i;
/** Bare cryptographic-hash shapes (MD5 / SHA1 / SHA256) — high entropy but rarely a secret on their own. */
function isBareHashShape(s) {
    const n = s.length;
    if (n !== 32 && n !== 40 && n !== 64)
        return false;
    return HEXISH_RE.test(s);
}
function isAllSameChar(s) {
    if (s.length < 2)
        return false;
    const c = s.charAt(0);
    for (let i = 1; i < s.length; i++)
        if (s.charAt(i) !== c)
            return false;
    return true;
}
/** Decode base64 best-effort; return decoded text or null. Universal (no Node Buffer). */
function tryBase64Decode(s) {
    // Quick reject: base64 length must be a multiple of 4 when padded.
    if (s.length % 4 !== 0 && !/=+$/.test(s))
        return null;
    try {
        return globalThis.atob(s);
    }
    catch {
        return null;
    }
}
/** True if the base64 decodes to something that starts with `{` or `[` (i.e. JSON). */
function looksLikeBase64Json(s) {
    const decoded = tryBase64Decode(s);
    if (!decoded)
        return false;
    const trimmed = decoded.trimStart();
    return trimmed.startsWith('{') || trimmed.startsWith('[');
}
function shannonEntropy(s) {
    const freq = new Map();
    for (const ch of s)
        freq.set(ch, (freq.get(ch) ?? 0) + 1);
    const len = s.length;
    let h = 0;
    for (const n of freq.values()) {
        const p = n / len;
        h -= p * Math.log2(p);
    }
    return h;
}
/** Words near the literal that imply credential context — used to lower the entropy threshold. */
const CREDENTIAL_NAME_RE = /(?:key|secret|token|password|passwd|credential|api[_-]?key)/i;
// ---------------------------------------------------------------------------
// Connection-string credentials (layer 1c) — cognium-ai#253
//
// A URI with a password in its userinfo (scheme://user:SECRET@host) leaks a
// live credential. This is the very common DATABASE_URL / broker-URL leak that
// the provider-prefix layer (exact key formats) and the named-credential layer
// (LHS keyword) both miss: the secret sits inside the value, has no provider
// prefix, and the LHS name (`DATABASE_URL`) is not a credential keyword.
//
// The userinfo password is captured and gated. The username is optional
// (empty-user `redis` URLs). `%XX` percent-encoding is allowed — the issue's own
// examples encode `@` as `%40` inside a real password — but template /
// interpolation forms and doc placeholders are dropped.
const CONNECTION_STRING_RE = /\b([a-z][a-z0-9+.-]{1,20}):\/\/([^\s:/@"'`]*):([^\s:/@"'`]{2,})@/i;
/** Template / interpolation markers in a password → not a literal secret. */
const PASSWORD_INTERPOLATION_RE = /\$\{|\$\(|\{\{|%\([^)]*\)[sd]|%[sdvfeg]\b|[{}<>]/i;
const PLACEHOLDER_PASSWORD_WORDS = new Set([
    'password', 'passwd', 'pass', 'pwd', 'secret', 'user', 'username',
    'changeme', 'example', 'yourpassword', 'your_password', 'test', 'xxx', 'xxxx',
]);
/**
 * Detect a `scheme://user:password@host` credential on a line, returning the
 * scheme + a truncated match, or `null` when the password is a placeholder,
 * an interpolation, or all-digits (a port, not a secret).
 */
function matchConnectionStringCredential(lineText) {
    const m = CONNECTION_STRING_RE.exec(lineText);
    if (!m)
        return null;
    const password = m[3];
    if (/^\d+$/.test(password))
        return null; // `host:8080@` — a port, not a password
    if (PLACEHOLDER_PASSWORD_WORDS.has(password.toLowerCase()))
        return null;
    if (PLACEHOLDER_RE.test(password))
        return null;
    if (PASSWORD_INTERPOLATION_RE.test(password))
        return null;
    return { scheme: m[1], match: m[0].substring(0, 60) };
}
// ---------------------------------------------------------------------------
// Context-gate pre-scans (#125)
//
// The entropy layer alone fires on any high-entropy string. To kill the
// noise from generated attribution keys, embedded resource blobs, and
// public-spec constant tables, we layer three context-aware suppressions on
// top of the entropy gate: annotation-arg span, array-literal span, and
// enclosing field-name credential match.
//
// All three are regex-based (no AST), matching the existing pass design.
// ---------------------------------------------------------------------------
/**
 * Pre-scan: return the set of 1-indexed line numbers that fall inside any
 * `@Annotation( ... )` argument span (Java annotations, JS/TS decorators,
 * Python decorators) or `#[...]` attribute span (Rust). String literals on
 * suppressed lines are treated as annotation metadata, not credentials.
 *
 * Cognium-dev #125 Gate 1.
 */
function findAnnotationLineRanges(code) {
    const lines = code.split('\n');
    const inAnnotation = new Set();
    // Match `@SomeAnnotation(` (Java/TS/Python with optional `.qualifier`) OR `#[`.
    const OPEN_RE = /(?:@[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*\s*\(|#\[)/g;
    for (let i = 0; i < lines.length; i++) {
        OPEN_RE.lastIndex = 0;
        let m;
        while ((m = OPEN_RE.exec(lines[i])) !== null) {
            const isRustAttr = m[0].startsWith('#[');
            const openCh = isRustAttr ? '[' : '(';
            const closeCh = isRustAttr ? ']' : ')';
            // Walk forward tracking paren/bracket depth, skipping inside string literals.
            let depth = 1;
            let li = i;
            let col = m.index + m[0].length;
            // Soft cap to avoid runaway on unmatched parens.
            let lineBudget = 200;
            inAnnotation.add(li + 1);
            while (depth > 0 && li < lines.length && lineBudget > 0) {
                const ln = lines[li];
                let inStr = null;
                while (col < ln.length && depth > 0) {
                    const ch = ln[col];
                    if (inStr !== null) {
                        if (ch === '\\') {
                            col += 2;
                            continue;
                        }
                        if (ch === inStr)
                            inStr = null;
                    }
                    else if (ch === '"' || ch === "'" || ch === '`') {
                        inStr = ch;
                    }
                    else if (ch === openCh) {
                        depth++;
                    }
                    else if (ch === closeCh) {
                        depth--;
                    }
                    col++;
                }
                if (depth > 0) {
                    li++;
                    col = 0;
                    lineBudget--;
                    if (li < lines.length)
                        inAnnotation.add(li + 1);
                }
            }
        }
    }
    return inAnnotation;
}
/**
 * Pre-scan: return the set of 1-indexed line numbers that fall inside any
 * array/object literal containing ≥3 string-literal elements (constant
 * data table). Catches the `String[] X = { "...", "...", "...", ... }`
 * shape (Java) and `const X = ["...", "...", "..."]` shape (JS/TS/Python).
 *
 * Cognium-dev #125 Gate 3.
 */
function findStringArrayLineRanges(code) {
    const lines = code.split('\n');
    const inArray = new Set();
    // Match assignment opener to array/object literal: `= {`, `= [`.
    const OPEN_RE = /=\s*([{\[])/g;
    const STR_LITERAL_COUNT_RE = /(["'`])(?:\\.|(?!\1)[^\\\n\r\u2028\u2029])*\1/g;
    for (let i = 0; i < lines.length; i++) {
        OPEN_RE.lastIndex = 0;
        let m;
        while ((m = OPEN_RE.exec(lines[i])) !== null) {
            const openCh = m[1];
            const closeCh = openCh === '{' ? '}' : ']';
            let depth = 1;
            let li = i;
            let col = m.index + m[0].length;
            // #126 perf: tightened 500 → 100 as defense-in-depth. Any legitimate
            // constant-table array fits well under 100 lines; pathological openers
            // (unbalanced braces in generated/minified code) now bail faster.
            let lineBudget = 100;
            const spanLines = [li + 1];
            let spanText = '';
            while (depth > 0 && li < lines.length && lineBudget > 0) {
                const ln = lines[li];
                let inStr = null;
                const start = col;
                while (col < ln.length && depth > 0) {
                    const ch = ln[col];
                    if (inStr !== null) {
                        if (ch === '\\') {
                            col += 2;
                            continue;
                        }
                        if (ch === inStr)
                            inStr = null;
                    }
                    else if (ch === '"' || ch === "'" || ch === '`') {
                        inStr = ch;
                    }
                    else if (ch === openCh) {
                        depth++;
                    }
                    else if (ch === closeCh) {
                        depth--;
                    }
                    col++;
                }
                spanText += ln.substring(start, col) + '\n';
                if (depth > 0) {
                    li++;
                    col = 0;
                    lineBudget--;
                    if (li < lines.length)
                        spanLines.push(li + 1);
                }
            }
            // Count string literals inside the span; if ≥3, mark all span lines.
            STR_LITERAL_COUNT_RE.lastIndex = 0;
            let strCount = 0;
            while (STR_LITERAL_COUNT_RE.exec(spanText) !== null) {
                strCount++;
                if (strCount >= 3)
                    break;
            }
            if (strCount >= 3) {
                for (const ln of spanLines)
                    inArray.add(ln);
            }
        }
    }
    return inArray;
}
/**
 * Per-literal field-name extractor (#125 Gate 4).
 *
 * Extracts the assignment LHS identifier preceding the quoted string on the
 * given line. Returns null if the literal is not an assignment value
 * (e.g. annotation arg, function call arg, return expression).
 */
const FIELD_ASSIGN_RE = /(?:^|[\s,(])([A-Za-z_$][\w$]*)\s*[:=]\s*["'`]/;
function extractEnclosingFieldName(lineText) {
    const m = FIELD_ASSIGN_RE.exec(lineText);
    return m ? m[1] : null;
}
// ---------------------------------------------------------------------------
// Per-line FP-guard substrings (entropy layer only)
// ---------------------------------------------------------------------------
const TEST_CALL_RE = /\b(?:expect|assert|describe|it|test)\s*\(/;
const COMMENT_EXAMPLE_RE = /(?:\/\/|#)\s*(?:example|sample|test|fixture)/i;
// ---------------------------------------------------------------------------
// Cheap file-level entropy-candidate probe (#126 perf hotfix)
//
// 3.85.0 unconditionally ran the Gate 1 / Gate 3 span pre-scans on every
// file (after the test/generated-path skip). On string-constant-heavy Java
// repos (gson, Hystrix, openapi-generator) this caused 2.7×–17× slowdowns
// and 30-min timeouts because annotation walking compounded with the
// per-file cost while the entropy layer would never have fired anyway.
//
// FAST_CANDIDATE_PROBE_RE is a conservative pre-filter — it matches any
// quoted run of ≥32 base64-shape chars (a strict superset of every shape
// the entropy layer's `isCandidate()` accepts after the Gate 4 length
// floor). If the probe fails, the file cannot contain a single entropy
// candidate, so we skip the pre-scans AND the Layer 2 loop entirely.
//
// No recall loss: any literal that would have triggered the entropy layer
// is guaranteed to also match this probe. Verified by the gate-set tests
// in scan-secrets.test.ts.
// ---------------------------------------------------------------------------
const FAST_CANDIDATE_PROBE_RE = /["'`][A-Za-z0-9+/=_-]{32,}["'`]/;
export class ScanSecretsPass {
    name = 'scan-secrets';
    category = 'security';
    run(ctx) {
        const file = ctx.graph.ir.meta.file;
        const credentialLines = new Set();
        const result = this.scanText(file, ctx.code, ctx.getFindings?.() ?? [], (f) => {
            if (f.rule_id === 'hardcoded-credential')
                credentialLines.add(f.line);
            ctx.addFinding(f);
        });
        // Django settings and seed / demo password literals (RealVuln study, fix 2).
        if (!isGeneratedFile(file)) {
            for (const f of scanSourceConfigIssues(file, ctx.code)) {
                // The named-credential layer already reported this literal.
                if (f.cwe === 'CWE-798' && credentialLines.has(f.line))
                    continue;
                ctx.addFinding(f);
            }
        }
        return result;
    }
    /**
     * The pass body over raw text: no graph is read, so `scanPlistSecrets` runs
     * the same layers on a resource file that has no parse tree.
     */
    scanText(file, code, prior, addFinding) {
        if (isTestFile(file) || isGeneratedFile(file)) {
            return { providerFindings: 0, entropyFindings: 0 };
        }
        // cognium-dev #138 Filter 3 consumption. `demoPath` is precomputed
        // once and passed to `applyDemoDowngrade` at each `hardcoded-credential`
        // emission site (Layers 1 and 1b). Layer 2 (`hardcoded-credential-
        // entropy`) is deliberately NOT downgraded.
        const demoPath = DEMO_PATH_RE.test(file);
        const lines = code.split('\n');
        // Build dedup index keyed on `${line}:${rule_id}` for O(1) lookup.
        const seen = new Set();
        for (const f of prior) {
            if (f.file !== file)
                continue;
            if (f.rule_id === 'hardcoded-credential' || f.rule_id === 'hardcoded-credential-entropy') {
                seen.add(`${f.line}:${f.rule_id}`);
            }
        }
        // #126 perf hotfix: cheap probe to decide whether the entropy layer can
        // fire at all. If the file has zero ≥32-char base64-shape literals, the
        // entropy layer cannot produce any finding, so we skip the expensive
        // Gate 1 / Gate 3 span pre-scans AND the Layer 2 loop entirely.
        //
        // Provider patterns (Layer 1) and named-credential matcher (Layer 1b)
        // are unaffected — they run unconditionally below.
        const hasEntropyCandidate = FAST_CANDIDATE_PROBE_RE.test(code);
        // Pre-scan: line ranges to suppress in the entropy layer (#125 Gates 1 & 3).
        // Provider patterns and named-credential layers are intentionally NOT gated
        // by these — they retain full recall on real credential shapes.
        // Only computed when the entropy layer has work to do.
        const annotationLines = hasEntropyCandidate
            ? findAnnotationLineRanges(code)
            : new Set();
        const arrayLines = hasEntropyCandidate
            ? findStringArrayLineRanges(code)
            : new Set();
        let providerFindings = 0;
        let entropyFindings = 0;
        // Layer 1: provider patterns (line-by-line).
        for (let i = 0; i < lines.length; i++) {
            const lineText = lines[i];
            const lineNum = i + 1;
            for (const pattern of PROVIDER_PATTERNS) {
                const m = pattern.regex.exec(lineText);
                if (!m)
                    continue;
                // Padded placeholders (`rk_live_placeholder…`, `sk_test_placeholder…`,
                // `glpat-placeholder…`) are not credentials. Length alone does not
                // reject them. Scoped to these patterns so the AWS example key
                // (`AKIA…EXAMPLE`) is unchanged. (#574, #576, #577)
                if ((pattern.name === 'Stripe live restricted key' ||
                    pattern.name === 'Stripe test secret key' ||
                    pattern.name === 'Stripe test restricted key' ||
                    pattern.name === 'GitLab personal access token' ||
                    pattern.name === 'OpenAI project API key' ||
                    pattern.name === 'GitHub fine-grained personal access token') &&
                    PLACEHOLDER_RE.test(m[0])) {
                    continue;
                }
                // #176 — PEM delimiter without adjacent base64 body is a parser
                // constant / error message / contains() argument, not embedded
                // key material. Real embedded keys always have base64-shape body
                // within 5 lines of the BEGIN delimiter.
                if (pattern.name === 'PEM private key' && !pemHasInlineBody(lines, i)) {
                    continue;
                }
                const key = `${lineNum}:hardcoded-credential`;
                if (seen.has(key))
                    continue;
                seen.add(key);
                const dg = applyDemoDowngrade(demoPath, pattern.severity, pattern.level);
                addFinding({
                    id: `hardcoded-credential-${file}-${lineNum}`,
                    pass: this.name,
                    category: this.category,
                    rule_id: 'hardcoded-credential',
                    cwe: 'CWE-798',
                    severity: dg.severity,
                    level: dg.level,
                    message: `Hardcoded credential: ${pattern.name} detected`,
                    file,
                    line: lineNum,
                    snippet: lineText.trim().substring(0, 120),
                    fix: pattern.fix,
                    evidence: { provider: pattern.name, match: m[0].substring(0, 40) },
                });
                providerFindings += 1;
                // First provider hit on a line is enough — same value won't match two
                // unrelated providers because patterns are prefix-anchored.
                break;
            }
        }
        // Layer 1b: named-credential constant assignments (config-style).
        // Operates line-by-line on raw source text; cross-language by construction
        // (PASSWORD/SECRET/TOKEN/API_KEY/PRIVATE_KEY/ACCESS_KEY identifier =
        // quoted literal). FP guards in `isLikelyCredentialAssignment`.
        for (let i = 0; i < lines.length; i++) {
            const lineText = lines[i];
            const lineNum = i + 1;
            const hit = isLikelyCredentialAssignment(lineText);
            if (!hit)
                continue;
            const key = `${lineNum}:hardcoded-credential`;
            if (seen.has(key))
                continue;
            seen.add(key);
            const dg = applyDemoDowngrade(demoPath, 'high', 'error');
            addFinding({
                id: `hardcoded-credential-${file}-${lineNum}`,
                pass: this.name,
                category: this.category,
                rule_id: 'hardcoded-credential',
                cwe: 'CWE-798',
                severity: dg.severity,
                level: dg.level,
                message: `Hardcoded credential: \`${hit.name}\` assigned a literal value`,
                file,
                line: lineNum,
                snippet: lineText.trim().substring(0, 120),
                fix: 'Move the credential to an environment variable or secrets manager; never commit live secrets to source control.',
                evidence: { kind: 'named-credential', name: hit.name },
            });
            providerFindings += 1;
        }
        // Layer 1c: connection-string credentials (cognium-ai#253). Line-by-line;
        // a password embedded in URI userinfo (scheme://user:SECRET@host).
        for (let i = 0; i < lines.length; i++) {
            const lineText = lines[i];
            const lineNum = i + 1;
            const hit = matchConnectionStringCredential(lineText);
            if (!hit)
                continue;
            const key = `${lineNum}:hardcoded-credential`;
            if (seen.has(key))
                continue;
            seen.add(key);
            const dg = applyDemoDowngrade(demoPath, 'high', 'error');
            addFinding({
                id: `hardcoded-credential-${file}-${lineNum}`,
                pass: this.name,
                category: this.category,
                rule_id: 'hardcoded-credential',
                cwe: 'CWE-798',
                severity: dg.severity,
                level: dg.level,
                message: `Hardcoded credential: password embedded in a ${hit.scheme} connection string`,
                file,
                line: lineNum,
                snippet: lineText.trim().substring(0, 120),
                fix: 'Move the credential out of the connection string into an environment variable or secrets manager, and rotate the exposed password.',
                evidence: { kind: 'connection-string', scheme: hit.scheme, match: hit.match },
            });
            providerFindings += 1;
        }
        // Layer 2: Shannon-entropy scan on string literals.
        // #126 perf hotfix: short-circuit if the cheap probe found no candidate.
        if (hasEntropyCandidate)
            for (let i = 0; i < lines.length; i++) {
                const lineText = lines[i];
                const lineNum = i + 1;
                if (TEST_CALL_RE.test(lineText))
                    continue;
                if (COMMENT_EXAMPLE_RE.test(lineText))
                    continue;
                // #125 Gate 1: skip annotation-arg spans (e.g. `@Original(key="...")`).
                if (annotationLines.has(lineNum))
                    continue;
                // #125 Gate 3: skip array/object literal spans with ≥3 string elements
                // (constant data tables — solar terms, encoding alphabets, etc.).
                if (arrayLines.has(lineNum))
                    continue;
                // Reset regex state per line; STRING_LITERAL_RE is global.
                STRING_LITERAL_RE.lastIndex = 0;
                let match;
                while ((match = STRING_LITERAL_RE.exec(lineText)) !== null) {
                    const value = match[2];
                    if (!this.isCandidate(value))
                        continue;
                    // #125 Gate 4 length floor: short high-entropy literals are too noisy.
                    if (value.length < 32)
                        continue;
                    if (!this.passesEntropyGate(value, lineText))
                        continue;
                    const key = `${lineNum}:hardcoded-credential-entropy`;
                    if (seen.has(key))
                        continue;
                    // Also dedup against provider-pattern hits on the same line — the
                    // entropy branch is purely additive coverage.
                    if (seen.has(`${lineNum}:hardcoded-credential`))
                        continue;
                    seen.add(key);
                    addFinding({
                        id: `hardcoded-credential-entropy-${file}-${lineNum}`,
                        pass: this.name,
                        category: this.category,
                        rule_id: 'hardcoded-credential-entropy',
                        cwe: 'CWE-798',
                        severity: 'high',
                        level: 'warning',
                        message: `Possible hardcoded secret: high-entropy string literal (${value.length} chars)`,
                        file,
                        line: lineNum,
                        snippet: lineText.trim().substring(0, 120),
                        fix: 'If this is a credential, move it to environment / secrets manager. If it is sample data, add an `example` / `test` marker or disable this pass via `disabledPasses: [\'scan-secrets\']`.',
                        evidence: { kind: 'entropy', length: value.length },
                    });
                    entropyFindings += 1;
                }
            }
        return { providerFindings, entropyFindings };
    }
    /** Length + shape + denylist filter before entropy is computed. */
    isCandidate(s) {
        if (s.length < 20 || s.length > 200)
            return false;
        if (!BASE64ISH_RE.test(s) && !HEXISH_RE.test(s))
            return false;
        if (UUID_RE.test(s))
            return false;
        if (isBareHashShape(s))
            return false;
        if (isAllSameChar(s))
            return false;
        if (PLACEHOLDER_RE.test(s))
            return false;
        // Skip strings that are themselves a recognizable base64-encoded JSON
        // payload (configs, PEM-bundles, etc.).
        if (looksLikeBase64Json(s))
            return false;
        return true;
    }
    /**
     * Shannon-entropy gate (#125 Gate 4 — REQUIRED field-name match).
     *
     * The entropy layer emits ONLY when the enclosing assignment LHS
     * identifier matches a credential keyword (password / secret / token /
     * api_key / etc.). Without this requirement, the layer flagged every
     * high-entropy string — attribution keys, base64 resource blobs, public
     * encoding alphabets — as credentials. Provider patterns (Layer 1) and
     * named-credential matcher (Layer 1b) remain the recall safety net for
     * credentials that don't fit the `FIELD = "..."` shape.
     *
     * Base64-shaped strings need higher entropy than hex-shaped (hex alphabet
     * is 4 bits/char by construction).
     */
    passesEntropyGate(value, lineText) {
        const fieldName = extractEnclosingFieldName(lineText);
        if (fieldName === null || !CREDENTIAL_NAME_RE.test(fieldName))
            return false;
        const isHex = HEXISH_RE.test(value);
        const threshold = isHex ? 3.3 : 4.1;
        return shannonEntropy(value) >= threshold;
    }
}
// ---------------------------------------------------------------------------
// Property-list resources (cognium-dev #1311)
//
// An iOS / React Native / Expo app keeps config in XML property lists
// (`ios/<App>/Info.plist`), which are not source files and were never read.
// A credential there is a `<key>NAME</key>` followed by `<string>VALUE</string>`,
// so the value never sits on a line with its name. Each such `<string>` line is
// rewritten to `NAME = "VALUE"` (same line count) and the pass's own layers run
// over the result, so every FP guard applies unchanged. Snippets are taken
// from the original lines. A binary plist (`bplist` header) is skipped.
//
// The key name is captured untrimmed and trimmed in code: a `\s*` on either
// side of a lazy `[^<\n]*?` overlaps it and backtracks polynomially on a long
// run of spaces after `<key>`.
//
// Firebase writes the app's client identifiers into `GoogleService-Info.plist`
// (`API_KEY`, `CLIENT_ID`, ...). They ship in every app bundle and are limited
// server-side, so a finding there is reported as a note, not a credential leak.
// The note is keyed on the name of the key whose value the finding's line now
// holds, so a real secret written on the same source line is not downgraded.
// ---------------------------------------------------------------------------
const PLIST_KEY_STRING_RE = /<key>([^<\n]*)<\/key>\s*<string>([^<\n]*)<\/string>/g;
const FIREBASE_PLIST_RE = /(?:^|\/)GoogleService-Info\.plist$/i;
const FIREBASE_PUBLIC_KEYS = new Set(['API_KEY', 'CLIENT_ID', 'REVERSED_CLIENT_ID', 'GOOGLE_APP_ID']);
/** Hardcoded-credential findings for one XML property list (`*.plist`). */
export function scanPlistSecrets(file, text) {
    if (text.startsWith('bplist'))
        return [];
    const lines = text.split('\n');
    const view = [...lines];
    // Line of each `<string>`, counted forward from the previous match.
    let lineIdx = 0;
    let counted = 0;
    const firebase = FIREBASE_PLIST_RE.test(file);
    // Key name rewritten onto each 1-based line (the last pair on that line).
    const keyByLine = new Map();
    PLIST_KEY_STRING_RE.lastIndex = 0;
    let m;
    while ((m = PLIST_KEY_STRING_RE.exec(text)) !== null) {
        const stringAt = m.index + m[0].lastIndexOf('<string>');
        for (; counted < stringAt; counted++)
            if (text.charCodeAt(counted) === 10)
                lineIdx++;
        const name = m[1].trim();
        const indent = /^\s*/.exec(lines[lineIdx])?.[0] ?? '';
        view[lineIdx] = `${indent}${name} = "${m[2]}"`;
        keyByLine.set(lineIdx + 1, name);
    }
    const findings = [];
    new ScanSecretsPass().scanText(file, view.join('\n'), [], (f) => findings.push(f));
    for (const f of findings) {
        f.snippet = lines[f.line - 1].trim().substring(0, 120);
        const name = keyByLine.get(f.line);
        if (firebase && name !== undefined && FIREBASE_PUBLIC_KEYS.has(name)) {
            f.severity = 'low';
            f.level = 'note';
            f.message = `Firebase client identifier \`${name}\` in GoogleService-Info.plist: it ships in the app and is not a secret`;
            if (name === 'API_KEY')
                f.message += '; check that the API key is restricted';
        }
    }
    return findings;
}
// ---------------------------------------------------------------------------
// Source-file checks: Django settings and seed / demo password literals
// (RealVuln study, fix 2). Run by `ScanSecretsPass.run` on every source file.
// ---------------------------------------------------------------------------
const DJANGO_SETTINGS_PATH_RE = /(?:^|[\\/])(?:settings(?:_\w+)?\.py|settings[\\/][\w-]+\.py|config[\\/]settings\.py)$/i;
const SEED_PATH_RE = /(?:^|[\\/_.-])(?:seeds?|seeder|seeding|fixtures?|bootstrap|init[-_]?db|initdb|init[-_]?data|initial[-_]?data|demo[-_]?data|populate|sample[-_]?data|dev[-_]?data|data[-_]?(?:loader|initiali[sz]er|seeder))(?:[\\/_.-]|$)|(?:DataLoader|DataInitiali[sz]er|DataSeeder|DbSeeder|DatabaseSeeder|SeedData|Bootstrap\w*|InitData\w*)\.(?:java|kt|ts|js|py)$/i;
/** A password hash / encode call fed a string literal: the plaintext ships in the code. */
const HASH_LITERAL_RE = /\b(?:hash_?[Pp]assword|hashPasswordSync|bcrypt(?:js)?\.hash(?:Sync)?|argon2\.hash|make_password|generate_password_hash|set_password|passwordEncoder\.encode|encoder\.encode|PasswordEncoder\(\)\.encode|hashpw|pbkdf2_sha256\.hash|pwd_context\.hash|get_password_hash|createHash\w*Password)\s*\(\s*(?:b)?(["'`])([^"'`\n$]{4,64})\1/;
const SEED_PASSWORD_ASSIGN_RE = /\b(?:password|passwd|pwd|pass|plain_?password|default_?password|admin_?password|demo_?password|DEFAULT_PASSWORD|ADMIN_PASSWORD|DEMO_PASSWORD|SEED_PASSWORD)\b["']?\s*(?:[:=]|=>)\s*(["'`])([^"'`\n$]{4,64})\1/i;
/** `os.getenv(...)` / `os.environ.get(...)` / decouple `config(...)`. */
const ENV_READ_RE = /\b(?:getenv|environ\.get|config)\(/;
/** The text after the last comma of a call (`getenv("X", "d")` → `"d")`), trimmed. */
function lastCallArg(rhs) {
    const i = rhs.lastIndexOf(',');
    return i < 0 ? '' : rhs.slice(i + 1).trim();
}
/** Hardcoded demo / seed passwords and Django settings issues in one source file. */
export function scanSourceConfigIssues(file, code) {
    if (isTestFile(file))
        return [];
    const out = [];
    const lines = code.split('\n');
    const mk = (line, rule_id, cwe, severity, message, fix, redact) => ({
        id: `${rule_id}-${file}-${line}`,
        pass: 'scan-secrets',
        category: 'security',
        rule_id,
        cwe,
        severity,
        level: severity === 'high' || severity === 'critical' ? 'error' : 'warning',
        message,
        file,
        line,
        snippet: redact ? '<redacted>' : lines[line - 1].trim().substring(0, 120),
        fix,
    });
    const isPy = /\.py$/i.test(file);
    if (isPy && DJANGO_SETTINGS_PATH_RE.test(file) && /\b(?:INSTALLED_APPS|MIDDLEWARE|ROOT_URLCONF|DATABASES)\b/.test(code)) {
        for (let i = 0; i < lines.length; i++) {
            const l = lines[i];
            const debug = /^DEBUG\s*=(.*)$/.exec(l)?.[1].trim();
            if (debug !== undefined && (/^True\b/.test(debug) || (ENV_READ_RE.test(debug)
                && /^(?:default\s*=\s*)?(?:True|["'](?:1|true|True|yes)["'])/.test(lastCallArg(debug))))) {
                out.push(mk(i + 1, 'django-debug-enabled', 'CWE-215', 'medium', 'Django DEBUG is on (or defaults to on): stack traces and settings are shown to visitors', "Set DEBUG = False in production and read it from the environment with a False default.", false));
            }
            const skRhs = /^SECRET_KEY\s*=(.*)$/.exec(l)?.[1].trim();
            if (skRhs !== undefined && (/^(["'])[^"'\n]{8,}\1/.test(skRhs) || (ENV_READ_RE.test(skRhs)
                && /^(?:default\s*=\s*)?(["'])[^"'\n]{8,}\1/.test(lastCallArg(skRhs))))) {
                out.push(mk(i + 1, 'hardcoded-crypto-key', 'CWE-321', 'high', 'Django SECRET_KEY is a literal in settings (or has a literal default)', 'Read SECRET_KEY from the environment with no default and rotate the committed key.', true));
            }
            if (/^(?:SESSION_COOKIE_SECURE|CSRF_COOKIE_SECURE)\s*=\s*False\b/.test(l)) {
                out.push(mk(i + 1, 'insecure-cookie-config', 'CWE-614', 'medium', 'Django sends the session / CSRF cookie without the Secure flag', 'Set SESSION_COOKIE_SECURE = True and CSRF_COOKIE_SECURE = True.', false));
            }
            if (/^SESSION_COOKIE_HTTPONLY\s*=\s*False\b/.test(l)) {
                out.push(mk(i + 1, 'cookie-httponly-disabled', 'CWE-1004', 'medium', 'Django session cookie is readable from JavaScript', 'Leave SESSION_COOKIE_HTTPONLY = True.', false));
            }
            const age = /^SESSION_COOKIE_AGE\s*=([\d\s*]+)$/.exec(l.trim());
            if (age) {
                const secs = age[1].split('*').map(s => parseInt(s.trim(), 10)).reduce((a, b) => a * b, 1);
                if (Number.isFinite(secs) && secs > MAX_SESSION_SECONDS) {
                    out.push(mk(i + 1, 'session-timeout-excessive', 'CWE-613', 'medium', 'Django session lifetime is longer than 8 hours', 'Use a short SESSION_COOKIE_AGE and expire sessions on browser close where possible.', false));
                }
            }
        }
    }
    const seedy = SEED_PATH_RE.test(file);
    for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (l.length > 1000)
            continue;
        const t = l.trimStart();
        if (t.startsWith('//') || t.startsWith('#') || t.startsWith('*'))
            continue;
        let hit = HASH_LITERAL_RE.exec(l);
        if (!hit && seedy)
            hit = SEED_PASSWORD_ASSIGN_RE.exec(l);
        if (!hit)
            continue;
        const value = hit[2];
        if (/^\s|\s$/.test(value) || /^(?:\*+|x+|password|\{[^}]*\}|%s|<[^>]*>)$/i.test(value))
            continue;
        if (/^(?:your|replace|change|placeholder|todo|example)/i.test(value) && !/\d/.test(value))
            continue;
        out.push(mk(i + 1, 'hardcoded-seed-password', 'CWE-798', 'medium', 'Hardcoded password: a literal password is hashed or seeded in code, so every install ships the same known credential', 'Generate seed / demo passwords at install time or read them from the environment, and force a change on first login.', true));
    }
    return out;
}
//# sourceMappingURL=scan-secrets-pass.js.map