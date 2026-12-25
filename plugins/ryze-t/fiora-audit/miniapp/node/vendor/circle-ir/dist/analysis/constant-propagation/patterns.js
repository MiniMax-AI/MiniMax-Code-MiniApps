/**
 * Taint source patterns, sanitizer methods, and propagator methods.
 */
import { SINK_TYPES } from '../../types/index.js';
// =============================================================================
// Taint Source Patterns
// =============================================================================
export const TAINT_PATTERNS = [
    // HTTP Sources (Servlet API)
    'request.getParameter',
    'request.getHeader',
    'request.getHeaders',
    'request.getCookies',
    'request.getInputStream',
    'request.getQueryString',
    'request.getPathInfo',
    'request.getRequestURI',
    'request.getParameterMap',
    'request.getReader',
    '.getParameter(',
    '.getParameterValues(',
    '.getParameterMap(',
    '.getHeader(',
    '.getHeaders(',
    // OWASP Benchmark SeparateClassRequest wrappers (cognium-dev #1107).
    // Do not add getTheValue — its body is a constant return (#914 S4).
    '.getTheParameter(',
    '.getTheHeaders(',
    '.getTheCookies(',
    '.getValue(', // Cookie.getValue()
    '.getCookies(',
    '.getReader(',
    // Express / Connect request bodies (interop IL-22, #1149)
    'req.body',
    'request.body',
    // Enumeration iteration (from request.getHeaders(), etc.)
    'headers.nextElement(',
    'names.nextElement(',
    '.nextElement(',
    // I/O Sources
    '.readLine(',
    '.readUTF(',
    '.nextLine(',
    '.next(',
    '.readPassword(',
    'System.getenv(',
    'System.getProperty(',
    '.getProperty(',
    // Network Sources
    'socket.getInputStream(',
    '.openStream(',
    // Database Sources
    '.getString(',
    '.getObject(',
    // Upload file names the client chooses (Spring `MultipartFile`, Servlet `Part`)
    '.getOriginalFilename(',
    '.getSubmittedFileName(',
    // File Sources
    'Files.readAllLines(',
    'Files.readString(',
    'Files.readAllBytes(',
    // JavaScript / Browser DOM Sources
    'location.hash',
    'location.search',
    'location.href',
    'location.pathname',
    'document.cookie',
    'document.referrer',
    'document.URL',
    'document.documentURI',
    'window.name',
    'window.status',
    'document.title',
    'history.state',
    'localStorage.getItem(',
    'sessionStorage.getItem(',
];
// Compile patterns into a single regex for faster matching
export const TAINT_PATTERN_REGEX = new RegExp(TAINT_PATTERNS.map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'));
// =============================================================================
// Sanitizer Methods
// =============================================================================
export const SANITIZER_METHODS = new Set([
    // ESAPI
    'encodeForHTML', 'encodeForHTMLAttribute', 'encodeForJavaScript',
    'encodeForCSS', 'encodeForURL', 'encodeForXML', 'encodeForXMLAttribute',
    'encodeForLDAP', 'encodeForDN', 'encodeForXPath', 'encodeForSQL',
    'encodeForOS', 'encodeForBase64', 'canonicalize',
    // OWASP Java Encoder
    'forHtml', 'forHtmlAttribute', 'forHtmlContent', 'forHtmlUnquotedAttribute',
    'forJavaScript', 'forJavaScriptBlock', 'forJavaScriptAttribute',
    'forJavaScriptSource', 'forCssString', 'forCssUrl', 'forUri', 'forUriComponent',
    'forXml', 'forXmlAttribute', 'forXmlContent', 'forXmlComment', 'forCDATA',
    // Apache Commons
    'escapeHtml', 'escapeHtml4', 'escapeHtml3', 'escapeXml', 'escapeXml10', 'escapeXml11',
    'escapeEcmaScript', 'escapeJson', 'escapeCsv', 'escapeJava', 'escapeSql',
    // Spring HtmlUtils
    'htmlEscape', 'htmlEscapeDecimal', 'htmlEscapeHex',
    // PreparedStatement
    'setString', 'setInt', 'setLong', 'setDouble', 'setFloat', 'setBoolean',
    'setDate', 'setTimestamp', 'setObject', 'setBytes', 'setBigDecimal',
    // Path Traversal Prevention
    'getCanonicalPath', 'normalize', 'toRealPath',
    // JavaScript/TypeScript URL Encoding
    'encodeURIComponent', 'encodeURI',
    // JavaScript/TypeScript String Validation
    'match', 'test', 'startsWith', 'includes',
    // Path Validation and Normalization
    'normalizePath', 'normalizeLineEndings', 'isPathWithin', 'isPathWithinAllowedDirectories',
    'isPathAllowed', 'resolve', 'relative', 'join',
    // General
    'sanitize', 'encode', 'escape', 'clean', 'filter', 'validate', 'validatePath',
    'validateCityName', 'validateInput', 'sanitizeInput',
    // Type-cast barriers (#57) — numeric/boolean casts cannot carry a string
    // injection payload. Conservative whitelist; ambiguous names like `valueOf`,
    // `Parse`, `fromString` are intentionally excluded.
    // Java
    'parseInt', 'parseLong', 'parseFloat', 'parseDouble', 'parseShort', 'parseByte',
    'fromString', // UUID.fromString — parses strict UUID format, rejects injection
    // JS/TS (parseInt/parseFloat covered above)
    'Number', 'BigInt',
    // Go
    'Atoi', 'ParseInt', 'ParseFloat', 'ParseUint', 'ParseBool',
    // Python
    'int', 'float', 'bool',
]);
/**
 * Context-specific HTML / markup / script encoders (cognium-dev#589).
 *
 * A local assigned from one of these is clean for the output-encoding sinks
 * only (`encodeForHTML` must not clear SQL injection). The constant
 * propagator records this per variable so that the clean-variable sink filter
 * keeps a `trust_boundary`, `sql_injection`, `command_injection`, … sink on the
 * encoded value. Every method here is a registered sanitizer
 * whose config row removes `xss` and nothing else; a drift test pins that.
 * Families that are NOT listed (type casts, SQL/LDAP/path codecs, URL encoders)
 * keep their existing all-sinks behaviour.
 */
export const HTML_CONTEXT_ENCODER_METHODS = new Set([
    // ESAPI
    'encodeForHTML', 'encodeForHTMLAttribute', 'encodeForJavaScript', 'encodeForCSS',
    'encodeForXML', 'encodeForXMLAttribute',
    // OWASP Java Encoder
    'forHtml', 'forHtmlAttribute', 'forHtmlContent', 'forHtmlUnquotedAttribute',
    'forJavaScript', 'forJavaScriptBlock', 'forJavaScriptAttribute', 'forJavaScriptSource',
    'forCssString', 'forCssUrl', 'forXml', 'forXmlAttribute', 'forXmlContent',
    'forXmlComment', 'forCDATA',
    // Apache Commons StringEscapeUtils
    'escapeHtml', 'escapeHtml3', 'escapeHtml4', 'escapeXml', 'escapeXml10', 'escapeXml11',
    'escapeEcmaScript',
    // Spring HtmlUtils
    'htmlEscape', 'htmlEscapeDecimal', 'htmlEscapeHex',
]);
/**
 * Sink types an HTML-context encoder cleans: what its config row removes
 * (`xss`), plus the bare-helper `external_taint_escape` credit that row carries.
 */
export const HTML_CONTEXT_ENCODER_COVERED_SINKS = new Set(['xss', 'external_taint_escape']);
/**
 * Sink types an HTML-context encoder does NOT clean: every other sink type.
 * HTML entity encoding leaves `'`-free SQL, shell, LDAP, XPath and path
 * payloads intact, and an encoded value stored in a session is still untrusted
 * data crossing the boundary (`trust_boundary`, #589). Until this fix only
 * `trust_boundary` was listed, so `encodeForHTML(x)` cleared a later SQL
 * injection on `x`.
 */
export const HTML_CONTEXT_ENCODER_UNCOVERED_SINKS = new Set(SINK_TYPES.filter(t => !HTML_CONTEXT_ENCODER_COVERED_SINKS.has(t)));
// =============================================================================
// Anti-Sanitizer Methods
// These methods REVERSE sanitization - calling them on sanitized input produces tainted output
// =============================================================================
export const ANTI_SANITIZER_METHODS = new Set([
    // URL decoding (reverses URL encoding)
    'decode', // URLDecoder.decode()
    'decodeURIComponent',
    'decodeURI',
    // Base64 decoding (reverses base64 encoding)
    'decodeBase64',
    'decode', // Base64.getDecoder().decode()
    // HTML unescaping (reverses HTML escaping)
    'unescapeHtml', 'unescapeHtml4', 'unescapeHtml3',
    'unescapeXml',
    'unescapeEcmaScript',
    'unescapeJson',
    'unescapeJava',
    // Apache Shiro WebUtils helpers (CVE-2023-34478, CVE-2023-46749 — issue #8).
    // These internally call URLDecoder.decode, so a value that passed a
    // string-level path sanitizer (e.g. Paths.normalize) becomes tainted again
    // after Shiro re-decodes %2e%2e → "..".
    'getPathWithinApplication',
    'getRequestUri',
    'decodeRequestString',
    // General decoders
    'unescape',
    'decompress',
]);
// =============================================================================
// Propagator Methods
// These static factory methods propagate taint from any argument to return value
// =============================================================================
export const PROPAGATOR_METHODS = new Set([
    // Path/File construction
    'get', // Paths.get(string), Path.of(string)
    'of', // Path.of(string), etc.
    'resolve', // Path.resolve(other)
    'resolveSibling', // Path.resolveSibling(other)
    'relativize', // Path.relativize(other)
    // URI/URL
    'create', // URI.create(string)
    'toUri', // File.toUri()
    'toURL', // URI.toURL()
    'toPath', // URI.toPath(), File.toPath()
    // String utilities
    'valueOf', // String.valueOf(x)
    'format', // String.format(...)
    'join', // String.join(...)
    'concat', // String.concat(other)
    // Object utilities
    'requireNonNull', // Objects.requireNonNull(obj)
    // Apache Shiro WebUtils — propagate taint from string arg through the wrapper
    // back into the return value (e.g. `WebUtils.decodeRequestString(req, tainted)`).
    // Also covered by ANTI_SANITIZER_METHODS for sanitized-arg re-tainting and by
    // configs/sources/http_sources.yaml for the request-bound overloads. Issue #8.
    'getPathWithinApplication',
    'getRequestUri',
    'decodeRequestString',
]);
//# sourceMappingURL=patterns.js.map