/**
 * Centralized Security Rule Definitions
 *
 * Single source of truth for vulnerability types, severity levels,
 * descriptions, and remediation advice used across the codebase.
 */
// =============================================================================
// Sink Categories
// =============================================================================
/** Sinks that warrant critical severity when exploitable. */
export const CRITICAL_SINKS = [
    'sql_injection',
    'command_injection',
    'deserialization',
    'code_injection',
    'template_injection',
];
/** Sinks that warrant high severity. */
export const HIGH_SINKS = [
    'xss',
    'path_traversal',
    'xxe',
    'ssrf',
    'ldap_injection',
    'xpath_injection',
];
/** Source types that represent direct HTTP user input. */
export const HIGH_SEVERITY_SOURCES = [
    'http_param',
    'http_body',
    'http_header',
];
/**
 * Complete rule definitions for all supported vulnerability types.
 */
export const RULE_DEFINITIONS = {
    sql_injection: {
        name: 'SQL Injection',
        shortDescription: 'User input used in SQL query without sanitization',
        fullDescription: 'The application constructs SQL queries using user-controlled input without proper sanitization or parameterization, allowing attackers to manipulate database queries.',
        remediation: 'Use parameterized queries or prepared statements. Never concatenate user input directly into SQL strings.',
        cvssScore: '9.8',
        severityLevel: 'critical',
        cwe: 'CWE-89',
    },
    nosql_injection: {
        name: 'NoSQL Injection',
        shortDescription: 'User input used in NoSQL query without sanitization',
        fullDescription: 'The application constructs NoSQL queries using user-controlled input, allowing attackers to manipulate database queries in MongoDB, CouchDB, or similar databases.',
        remediation: 'Validate and sanitize user input. Use parameterized queries. Avoid using $where with user input.',
        cvssScore: '9.8',
        severityLevel: 'critical',
        cwe: 'CWE-943',
    },
    command_injection: {
        name: 'Command Injection',
        shortDescription: 'User input used in system command without sanitization',
        fullDescription: 'The application executes system commands using user-controlled input, allowing attackers to execute arbitrary commands on the server.',
        remediation: 'Avoid executing system commands with user input. If necessary, use strict input validation and avoid shell interpreters.',
        cvssScore: '9.8',
        severityLevel: 'critical',
        cwe: 'CWE-78',
    },
    xss: {
        name: 'Cross-Site Scripting (XSS)',
        shortDescription: 'User input rendered in HTML without encoding',
        fullDescription: 'The application includes user-controlled input in HTML output without proper encoding, allowing attackers to inject malicious scripts.',
        remediation: 'Encode all user input before rendering in HTML. Use context-appropriate encoding (HTML, JavaScript, URL, CSS).',
        cvssScore: '6.1',
        severityLevel: 'medium',
        cwe: 'CWE-79',
    },
    path_traversal: {
        name: 'Path Traversal',
        shortDescription: 'User input used in file path without validation',
        fullDescription: 'The application uses user-controlled input to construct file paths, allowing attackers to access files outside the intended directory.',
        remediation: 'Validate and sanitize file paths. Use allowlists for permitted directories. Resolve and verify canonical paths.',
        cvssScore: '7.5',
        severityLevel: 'high',
        cwe: 'CWE-22',
    },
    deserialization: {
        name: 'Unsafe Deserialization',
        shortDescription: 'Untrusted data deserialized without validation',
        fullDescription: 'The application deserializes data from untrusted sources, potentially allowing attackers to execute arbitrary code.',
        remediation: 'Avoid deserializing untrusted data. Use safe serialization formats like JSON. Implement integrity checks.',
        cvssScore: '9.8',
        severityLevel: 'critical',
        cwe: 'CWE-502',
    },
    xxe: {
        name: 'XML External Entity (XXE)',
        shortDescription: 'XML parser processes external entities from untrusted input',
        fullDescription: 'The application parses XML with external entity processing enabled, allowing attackers to read local files or make server-side requests.',
        remediation: 'Disable external entity processing in XML parsers. Use less complex data formats when possible.',
        cvssScore: '7.5',
        severityLevel: 'high',
        cwe: 'CWE-611',
    },
    ldap_injection: {
        name: 'LDAP Injection',
        shortDescription: 'User input used in LDAP query without sanitization',
        fullDescription: 'The application constructs LDAP queries using user-controlled input without proper sanitization.',
        remediation: 'Use parameterized LDAP queries. Escape special characters in user input.',
        cvssScore: '8.1',
        severityLevel: 'high',
        cwe: 'CWE-90',
    },
    xpath_injection: {
        name: 'XPath Injection',
        shortDescription: 'User input used in XPath query without sanitization',
        fullDescription: 'The application constructs XPath queries using user-controlled input without proper sanitization.',
        remediation: 'Use parameterized XPath queries. Compile expressions with variables instead of concatenation.',
        cvssScore: '7.5',
        severityLevel: 'high',
        cwe: 'CWE-643',
    },
    ssrf: {
        name: 'Server-Side Request Forgery (SSRF)',
        shortDescription: 'User input used in server-side URL request',
        fullDescription: 'The application makes HTTP requests to URLs controlled by user input, allowing attackers to access internal services.',
        remediation: 'Validate and allowlist URLs. Block private IP ranges and internal hostnames.',
        cvssScore: '8.6',
        severityLevel: 'high',
        cwe: 'CWE-918',
    },
    open_redirect: {
        name: 'Open Redirect',
        shortDescription: 'User input used in redirect URL',
        fullDescription: 'The application redirects to URLs controlled by user input, allowing attackers to redirect users to malicious sites.',
        remediation: 'Validate redirect URLs against an allowlist. Use relative URLs or validate the host component.',
        cvssScore: '6.1',
        severityLevel: 'medium',
        cwe: 'CWE-601',
    },
    log_injection: {
        name: 'Log Injection',
        shortDescription: 'User input written to logs without sanitization',
        fullDescription: 'The application writes user-controlled input directly to logs without sanitization, allowing attackers to forge log entries or inject malicious content.',
        remediation: 'Sanitize log messages by removing or escaping newlines and control characters.',
        cvssScore: '5.3',
        severityLevel: 'low',
        cwe: 'CWE-117',
    },
    code_injection: {
        name: 'Code Injection',
        shortDescription: 'User input executed as code',
        fullDescription: 'The application evaluates user-controlled input as code, allowing attackers to execute arbitrary code.',
        remediation: 'Avoid dynamic code evaluation. If necessary, use strict sandboxing and input validation.',
        cvssScore: '9.8',
        severityLevel: 'critical',
        cwe: 'CWE-94',
    },
    template_injection: {
        name: 'Template Injection',
        shortDescription: 'User input used as the source of a server-side template',
        fullDescription: 'The application compiles or renders a template whose source text comes from user input. Template directives in that text run inside the template engine, which in most engines reaches arbitrary code execution.',
        remediation: 'Load templates from fixed files or constants and pass user input only as data to the rendering context. Never compile user-supplied text as a template.',
        cvssScore: '9.8',
        severityLevel: 'critical',
        cwe: 'CWE-1336',
    },
    weak_random: {
        name: 'Weak Random Number Generator',
        shortDescription: 'Cryptographically weak random number generator used',
        fullDescription: 'The application uses a weak random number generator for security-sensitive operations.',
        remediation: 'Use java.security.SecureRandom instead of java.util.Random for security-sensitive operations.',
        cvssScore: '5.3',
        severityLevel: 'medium',
        cwe: 'CWE-330',
    },
    weak_hash: {
        name: 'Weak Hash Algorithm',
        shortDescription: 'Cryptographically weak hash algorithm used',
        fullDescription: 'The application uses a weak hash algorithm (MD5, SHA-1) for security-sensitive operations.',
        remediation: 'Use strong hash algorithms like SHA-256 or SHA-3. Avoid MD5 and SHA-1.',
        cvssScore: '5.3',
        severityLevel: 'medium',
        cwe: 'CWE-328',
    },
    weak_crypto: {
        name: 'Weak Cipher Algorithm',
        shortDescription: 'Cryptographically weak encryption algorithm used',
        fullDescription: 'The application uses a weak encryption algorithm that may be vulnerable to attacks.',
        remediation: 'Use strong encryption algorithms like AES. Avoid DES, 3DES, RC4, and Blowfish.',
        cvssScore: '5.3',
        severityLevel: 'medium',
        cwe: 'CWE-327',
    },
    insecure_cookie: {
        name: 'Insecure Cookie',
        shortDescription: 'Cookie set without security flags',
        fullDescription: 'The application sets cookies without Secure, HttpOnly, or SameSite flags.',
        remediation: 'Set Secure and HttpOnly flags on cookies. Use SameSite attribute.',
        cvssScore: '4.3',
        severityLevel: 'low',
        cwe: 'CWE-614',
    },
    trust_boundary: {
        name: 'Trust Boundary Violation',
        shortDescription: 'Untrusted data crosses trust boundary',
        fullDescription: 'The application stores untrusted user input in a trusted context (e.g., session).',
        remediation: 'Validate and sanitize data before storing in session. Do not trust user input.',
        cvssScore: '5.3',
        severityLevel: 'medium',
        cwe: 'CWE-501',
    },
    cache_poisoning: {
        name: 'Shared Cache Poisoning',
        shortDescription: 'User-controlled data stored in a cross-request shared cache',
        fullDescription: 'The application writes request-derived data into an in-memory cache keyed only by URL or resource id, without varying the cache entry by user or host. Later requests can read attacker-controlled content from the shared cache (CWE-524).',
        remediation: 'Do not cache responses or discovery documents that incorporate Host or other request-derived fields unless the cache key includes every input that affects the payload. Prefer per-request caches or config-backed issuer URLs.',
        cvssScore: '6.5',
        severityLevel: 'high',
        cwe: 'CWE-524',
    },
    external_taint_escape: {
        name: 'Tainted Data Passed to External Method',
        shortDescription: 'User-controlled data passed to external method call',
        fullDescription: 'The application passes user-controlled data to an external method that cannot be analyzed. This may result in security vulnerabilities if the external method does not properly sanitize the data.',
        remediation: 'Sanitize user input before passing to external methods. Review external method documentation for security requirements.',
        cvssScore: '5.0',
        severityLevel: 'medium',
        cwe: 'CWE-668',
    },
    redos: {
        name: 'Regular Expression DoS (ReDoS)',
        shortDescription: 'User-controlled regex pattern reaches a regex engine',
        fullDescription: 'The application compiles or matches a regular expression whose pattern comes from user input. A crafted catastrophic-backtracking pattern (e.g. `(a+)+$`) can cause the engine to consume exponential CPU and stall the request thread, leading to denial of service.',
        remediation: 'Never compile a regex from untrusted input. Either pre-compile a fixed pattern, validate the user-supplied pattern against an allowlist, use a non-backtracking engine (Go `regexp`, Rust `regex`, `re2`), or impose a wall-clock timeout on the match.',
        cvssScore: '7.5',
        severityLevel: 'high',
        cwe: 'CWE-1333',
    },
    format_string: {
        name: 'Format-String Injection',
        shortDescription: 'User-controlled format string reaches a formatter',
        fullDescription: 'The application uses user-controlled input as the format string passed to a formatter (`String.format`, `str.format`, `printf`, `Formatter.format`). Format-string controls allow attackers to leak information (`%s` index out of bounds, exception message disclosure) or, in C-style runtimes, write to arbitrary memory (`%n`).',
        remediation: 'Always pass a constant format string and supply user input as a value argument. Never let untrusted data become the format string itself.',
        cvssScore: '7.5',
        severityLevel: 'high',
        cwe: 'CWE-134',
    },
    crlf: {
        name: 'HTTP Response Header / CRLF Injection',
        shortDescription: 'User-controlled value reaches an HTTP response header sink',
        fullDescription: 'The application writes user-controlled input into an HTTP response header, cookie, or status line without filtering out the CR (\\r) and LF (\\n) characters. An attacker can inject `\\r\\n` to terminate the current header and emit forged headers (e.g. fake `Set-Cookie`, cache-poisoning headers) or split the response entirely (HTTP response splitting / smuggling).',
        remediation: 'Validate header values against `\\r\\n` (reject or strip). Prefer a high-level cookie API that escapes these characters automatically. In Java, use `Cookie` objects rather than `setHeader("Set-Cookie", ...)`.',
        cvssScore: '6.1',
        severityLevel: 'medium',
        cwe: 'CWE-113',
    },
    mass_assignment: {
        name: 'Mass Assignment / Over-Posting',
        shortDescription: 'Untrusted request bag is splatted into a domain object',
        fullDescription: 'The application takes the full HTTP request body / form / JSON and assigns every key onto a domain object (constructor kwargs, `Object.assign`, object spread, `Model.objects.create(**req.X)`). Attackers can set fields the form never exposed — `is_admin`, `role`, `owner_id`, `email_verified` — escalating privileges or bypassing business invariants.',
        remediation: 'Use an explicit allow-list of fields. In Python, copy keys one by one from `request.form` instead of `**request.form`. In JS, destructure the expected fields instead of `Object.assign(user, req.body)`. In ORMs, declare `fillable` / `attr_accessible` / serializer fields.',
        cvssScore: '8.1',
        severityLevel: 'high',
        cwe: 'CWE-915',
    },
    idor: {
        name: 'Insecure Direct Object Reference',
        shortDescription: 'A record named by a URL parameter is changed without an ownership check',
        fullDescription: 'A route takes a record id from its path, loads the record by that id alone and deletes or changes it, and nothing in the route checks that the signed-in user owns the record or may act on it: no owner comparison, no role or permission decorator, no 403 path. Any authenticated user can delete or edit another user\'s record by changing the id in the URL (CWE-639).',
        remediation: 'Scope the query to the user (`Note.query.filter_by(id=id, owner=current_user).first_or_404()`), or compare the owner and return 403 (`if note.owner_id != current_user.id: abort(403)`), or protect the route with a role or permission check.',
        cvssScore: '6.5',
        severityLevel: 'medium',
        cwe: 'CWE-639',
    },
    mybatis_mapper_call: {
        name: 'MyBatis Mapper Method Call',
        shortDescription: 'Tainted argument passed to a MyBatis mapper interface method',
        fullDescription: 'The application invokes a MyBatis mapper-interface method (e.g. UserMapper.selectByExample) with user-controlled data. The actual SQL is defined in the mapper XML or @Select/@Update annotations, so exploitability depends on whether ${...} interpolation is used in the binding. The call itself is not a definitive sink; consumers should resolve the mapper binding before reporting.',
        remediation: 'Audit the mapper XML/annotations for ${...} interpolation of the tainted parameter. Use #{...} parameter binding (PreparedStatement-backed) for any user-controlled value. Reject the call from SQL-injection reports unless the binding is confirmed vulnerable.',
        cvssScore: '5.0',
        severityLevel: 'medium',
        cwe: 'CWE-89',
    },
    prompt_injection: {
        name: 'Prompt Injection',
        shortDescription: 'Tainted input flows into a generative-model prompt-construction API',
        fullDescription: 'The application passes user-controlled input into a prompt/messages payload sent to a generative model (chat completion, message create, invoke). An attacker can craft input that overrides system instructions, exfiltrates prior context, or induces the model to emit content that drives unintended tool/agent actions downstream. The finding is a data-flow signal at the call site; downstream trust layers can further classify by response consumption (agentic vs display-only).',
        remediation: 'Do not concatenate untrusted text into system-role messages or template-controlled sections. Constrain user text to a dedicated `content` field of a user-role message, apply structural allow-lists (schema-validated tool arguments, JSON-mode with fixed schema), and reject or escape control tokens for the target model. When the response drives tool execution or code eval, gate on output validation before acting.',
        cvssScore: '7.5',
        severityLevel: 'high',
        cwe: 'CWE-1427',
    },
    // These four have been emitted by language-plugin builtins for some time but
    // had no rule metadata, because the plugin `type` field was a bare `string`
    // cast to `SinkType` on merge — so `Record<SinkType, RuleInfo>` never
    // required them and consumers rendering these findings got nothing to show.
    // Typing the plugin patterns against the union (cognium-dev #4 follow-up)
    // surfaced the gap at compile time.
    insecure_storage: {
        name: 'Insecure Storage',
        shortDescription: 'Sensitive value written to unencrypted client-side storage',
        fullDescription: 'The application writes user or credential data to a client-side store that offers no encryption or access control (React Native AsyncStorage, browser localStorage). Any code running in the same context — including injected script or another app with device access — can read it back.',
        remediation: 'Store credentials and tokens in the platform keychain/keystore (expo-secure-store, react-native-keychain). Keep only non-sensitive display state in AsyncStorage/localStorage, and prefer short-lived tokens held in memory.',
        cvssScore: '5.5',
        severityLevel: 'medium',
        cwe: 'CWE-922',
    },
    prototype_pollution: {
        name: 'Prototype Pollution',
        shortDescription: 'Untrusted object merged into a target without key filtering',
        fullDescription: 'The application deep-merges or extends an object with attacker-controlled keys. A `__proto__`, `constructor` or `prototype` key reaches Object.prototype and changes behaviour for every object in the process, which can escalate to privilege bypass or remote code execution depending on what later reads the polluted property.',
        remediation: 'Reject `__proto__` / `constructor` / `prototype` keys before merging, use a null-prototype target (`Object.create(null)`), or use a merge helper that filters them (lodash >= 4.17.21, and still validate).',
        cvssScore: '8.1',
        severityLevel: 'high',
        cwe: 'CWE-1321',
    },
    regex_dos: {
        name: 'Regular Expression Denial of Service',
        shortDescription: 'Untrusted pattern compiled into a regular expression',
        fullDescription: 'The application compiles a user-controlled string as a regular expression. A pattern with nested quantifiers can take exponential time against a short input, hanging the worker that evaluates it.',
        remediation: 'Do not compile user-supplied patterns. If unavoidable, run them under a linear-time engine (RE2), bound the pattern length and nesting, and enforce a match timeout on a separate thread or process.',
        cvssScore: '7.5',
        severityLevel: 'high',
        cwe: 'CWE-1333',
    },
    improper_type_validation: {
        name: 'Improper Validation of Input Type',
        shortDescription: 'A query value is used as a string without checking that it is one',
        fullDescription: 'Express parses `?x[]=a&x[]=b` into an array and `?x[k]=v` into an object, so `req.query.x` is not always a string. A TypeScript `as string` cast checks nothing at run time, and a string check such as `value.includes("..")` answers for the wrong shape: an array whose element holds the forbidden text passes a substring deny-list.',
        remediation: 'Check the type before using the value (`typeof x === "string"`), convert it (`String(x)`), or parse the query with a schema (zod, joi, yup) and use the parsed result. Configure the query parser to return strings only where arrays are not expected.',
        cvssScore: '3.7',
        severityLevel: 'low',
        cwe: 'CWE-1287',
    },
    unsafe_memory: {
        name: 'Unsafe Memory Operation',
        shortDescription: 'Tainted value reaches a raw-memory or transmute call',
        fullDescription: 'The application passes user-controlled data into an operation that bypasses the type and bounds guarantees of safe Rust (`slice::from_raw_parts`, `mem::transmute`). An attacker-influenced length or layout can read or write out of bounds, or reinterpret memory as an incompatible type.',
        remediation: 'Keep untrusted values out of `unsafe` blocks. Derive lengths from the owning container rather than from input, prefer safe conversions (`TryFrom`, `bytemuck`) over `transmute`, and assert invariants before the unsafe call.',
        cvssScore: '8.1',
        severityLevel: 'high',
        cwe: 'CWE-119',
    },
};
// =============================================================================
// Lookup Functions
// =============================================================================
/**
 * Get complete rule information for a sink type.
 */
export function getRuleInfo(sinkType) {
    const rule = RULE_DEFINITIONS[sinkType];
    if (rule) {
        return rule;
    }
    // Fallback for unknown types
    return {
        name: sinkType,
        shortDescription: `Potential security issue: ${sinkType}`,
        fullDescription: `The application may be vulnerable to ${sinkType} attacks.`,
        remediation: 'Review and sanitize user input before use.',
        cvssScore: '5.0',
        severityLevel: 'medium',
        cwe: 'CWE-20',
    };
}
/** Words kept in capitals (or a set form) when a rule id is turned into a title. */
const TITLE_WORDS = {
    api: 'API', cors: 'CORS', crlf: 'CRLF', csp: 'CSP', csrf: 'CSRF', cwe22: 'CWE-22',
    dom: 'DOM', html: 'HTML', http: 'HTTP', io: 'I/O', javascript: 'JavaScript', jsx: 'JSX',
    jwt: 'JWT', ldap: 'LDAP', mybatis: 'MyBatis', nosql: 'NoSQL', redos: 'ReDoS', sql: 'SQL',
    sri: 'SRI', ssrf: 'SSRF', tls: 'TLS', uri: 'URI', xml: 'XML', xpath: 'XPath', xss: 'XSS',
};
/** Rule ids whose words alone read badly. */
const RULE_TITLES = {
    'n-plus-one': 'N+1 query',
    'todo-in-prod': 'TODO in production code',
    'missing-x-frame-options': 'Missing X-Frame-Options',
    'x-frame-options-allow-from': 'X-Frame-Options ALLOW-FROM',
    'xfo-csp-mismatch': 'X-Frame-Options and CSP disagree',
    // RealVuln study fixes 2 and 3 (config files, seed passwords, framing)
    'security-headers-disabled': 'Clickjacking protection disabled',
    'hardcoded-crypto-key': 'Hardcoded cryptographic key',
    'hardcoded-seed-password': 'Hardcoded seed or demo password',
    'session-timeout-excessive': 'Session lifetime too long',
    'insecure-cookie-config': 'Session cookie without Secure flag',
    'cookie-httponly-disabled': 'Session cookie without HttpOnly',
    'actuator-exposed': 'All actuator endpoints exposed',
    'debug-enabled-config': 'Debug mode enabled in config',
    'django-debug-enabled': 'Django DEBUG enabled',
    'spring4shell': 'Spring4Shell',
    // quality rules: say what is wrong, not the pass's short name
    'missing-public-doc': 'Missing doc comment',
    'null-deref': 'Null dereference',
    'unchecked-return': 'Unchecked return value',
    'sync-io-async': 'Blocking I/O in async code',
    'string-concat-loop': 'String concatenation in a loop',
    'dependency-fan-out': 'Too many imports',
    'stale-doc-ref': 'Broken doc link',
    'broad-catch': 'Overly broad catch',
    'redundant-loop-computation': 'Repeated work in a loop',
    'unbounded-collection': 'Collection grows without bound',
    'serial-await': 'Awaits that could run together',
    'react-inline-jsx': 'New object in a JSX prop',
    'deep-inheritance': 'Deep inheritance chain',
    'cleanup-verify': 'Cleanup missed on some paths',
    'missing-override': 'Missing @Override',
    'blocking-main-thread': 'Blocking call in a request handler',
    'excessive-allocation': 'Allocation in a loop',
    'missing-stream': 'Whole file read into memory',
    'god-class': 'Class does too much',
    'leaked-global': 'Accidental global',
    'missing-guard-dom': 'Sensitive call without an auth check',
    'saturated-file': 'Too many findings in one file',
};
/**
 * A short title for a finding's rule id: the rule name for a sink type
 * (`sql_injection` → `SQL Injection`), `Cross-file <name>` for the CLI's
 * `cross-file-<sink>` rules, and otherwise the id's words
 * (`variable-shadowing` → `Variable shadowing`). Never empty.
 */
export function ruleTitle(ruleId) {
    const sink = RULE_DEFINITIONS[ruleId];
    if (sink)
        return sink.name;
    const set = RULE_TITLES[ruleId];
    if (set)
        return set;
    if (ruleId.startsWith('cross-file-')) {
        const inner = RULE_DEFINITIONS[ruleId.slice('cross-file-'.length)];
        if (inner)
            return `Cross-file ${inner.name}`;
    }
    const words = ruleId.split(/[-_]+/).filter(w => w.length > 0)
        .map(w => TITLE_WORDS[w.toLowerCase()] ?? w.toLowerCase());
    if (words.length === 0)
        return 'Unknown rule';
    const first = words[0];
    words[0] = first.charAt(0).toUpperCase() + first.slice(1);
    return words.join(' ');
}
/**
 * Get remediation advice for a sink type.
 */
export function getRemediation(sinkType) {
    return getRuleInfo(sinkType).remediation;
}
/**
 * Get severity level for a sink type.
 */
export function getSeverityLevel(sinkType) {
    return getRuleInfo(sinkType).severityLevel;
}
/**
 * Get CWE identifier for a sink type.
 */
export function getCwe(sinkType) {
    return getRuleInfo(sinkType).cwe;
}
/**
 * Check if a sink type is critical severity.
 */
export function isCriticalSink(sinkType) {
    return CRITICAL_SINKS.includes(sinkType);
}
/**
 * Check if a sink type is high severity.
 */
export function isHighSink(sinkType) {
    return HIGH_SINKS.includes(sinkType);
}
// =============================================================================
// Source Descriptions
// =============================================================================
const SOURCE_DESCRIPTIONS = {
    http_param: 'User-controlled HTTP parameter',
    http_body: 'User-controlled request body',
    http_header: 'User-controlled HTTP header',
    http_cookie: 'User-controlled cookie value',
    http_path: 'User-controlled URL path',
    http_query: 'User-controlled query string',
    io_input: 'External file/console input',
    env_input: 'Environment variable',
    db_input: 'Database-sourced data',
    file_input: 'File content',
    network_input: 'Network input',
    config_param: 'Servlet configuration parameter',
};
/**
 * Get human-readable description for a source type.
 */
export function getSourceDescription(sourceType) {
    return SOURCE_DESCRIPTIONS[sourceType] ?? 'Tainted data';
}
/**
 * Get human-readable description for a sink type.
 */
export function getSinkDescription(sinkType) {
    const rule = RULE_DEFINITIONS[sinkType];
    if (rule) {
        // Convert name to lowercase description
        return rule.name.toLowerCase();
    }
    return 'dangerous operation';
}
/**
 * Calculate severity based on source, sink, and path information.
 */
export function calculateSeverity(context) {
    const { sourceType, sinkType, pathExists, confidence = 0.5 } = context;
    // cognium-dev#1138 (decision A): operator-controlled env vars into SSRF /
    // open-redirect sinks stay visible but must not gate at --severity high.
    if (sourceType === 'env_input' &&
        (sinkType === 'ssrf' || sinkType === 'open_redirect')) {
        return 'medium';
    }
    const isCritical = isCriticalSink(sinkType);
    const isHigh = isHighSink(sinkType);
    const isHttpSource = sourceType ? HIGH_SEVERITY_SOURCES.includes(sourceType) : false;
    // Critical: Direct path from HTTP to critical sink
    if (pathExists && isCritical && isHttpSource) {
        return 'critical';
    }
    // Critical: High confidence path to critical sink
    if (pathExists && isCritical && confidence > 0.8) {
        return 'critical';
    }
    // High: HTTP source to critical sink (even without confirmed path)
    if (isHttpSource && isCritical) {
        return 'high';
    }
    // High: Confirmed path to critical sink
    if (pathExists && isCritical) {
        return 'high';
    }
    // High: High confidence path to high-severity sink
    if (pathExists && isHigh && confidence > 0.8) {
        return 'high';
    }
    // Medium: Path exists but not critical
    if (pathExists) {
        return 'medium';
    }
    // Medium: Proximity to critical/high sink
    if (isCritical || isHigh) {
        return 'medium';
    }
    return 'low';
}
//# sourceMappingURL=rules.js.map