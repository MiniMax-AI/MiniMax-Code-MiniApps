/**
 * SinkFilterPass
 *
 * Applies the four-stage sink filtering pipeline to eliminate false positives,
 * followed by language-specific XPath/XSS suppression.
 *
 * Filter stages (applied in order):
 *   1. Dead code — remove sinks on unreachable lines
 *   2. Clean array elements — strong updates via constant propagation
 *   3. Clean variables — arguments proven non-tainted by constant propagation
 *   4. Sanitized sinks — sinks wrapped by a recognised sanitizer call
 *   5. Python XPath FP reduction
 *   6. JavaScript setAttribute FP reduction (safe attribute names)
 *   7. JavaScript XSS FP reduction
 *
 * Depends on: taint-matcher, constant-propagation, language-sources
 */
import { runsArgvAsCommand } from '../arg-executing-programs.js';
import { CSHARP_SANITIZER_RES, CSharpCredit, csharpSanitizersFor } from './csharp-sanitizer-credit.js';
import { JS_TAINTED_PATTERNS } from './language-sources-pass.js';
import { LIBRARY_API_SURFACE_TAG } from '../library-api-surface-downgrade.js';
import { SHELL_OPTION_ON, SHELL_PROGRAM } from '../js-spawn-argv.js';
import { isNonExecutableSourceLine } from '../non-executable-lines.js';
import { sanitizerCoversSink } from '../sanitizer-index.js';
import { jsHelperCallCleansHtml } from '../js-html-escape-helper.js';
import { isJavascriptSchemeBlocklist } from '../jsx-url-attribute-gate.js';
import { identifierOutsideSanitizerCalls, identifierOutsideSanitizerCallsInConcatOperand, } from '../taint-propagation.js';
import { parseJavaArrayAccessExpression } from '../java-array-element-keys.js';
import { resolveIdentifierType, resolveCallReturnType, isArgvContainerType, } from '../arg-type-resolver.js';
/** Escape regex metacharacters for safe pattern building. */
function escapeReSf(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
/**
 * Common XSS sanitizer patterns for JavaScript/TypeScript.
 * These indicate the assigned value has been sanitized before use.
 */
const JS_XSS_SANITIZERS = [
    /\bDOMPurify\.sanitize\s*\(/,
    /\bsanitizeHtml\s*\(/,
    /\bsanitize\s*\(/,
    /\bescapeHtml\s*\(/,
    /\bescapeHTML\s*\(/,
    /\bhtmlEscape\s*\(/,
    /\bxss\s*\(/, // xss library
    /\bxssFilters\./, // xss-filters library
    /\bvalidator\.escape\s*\(/,
    /\b(?:he|entities)\.encode\s*\(/,
    /\bencodeURIComponent\s*\(/,
    /\bencodeURI\s*\(/,
    /\bcreateSafeHTML\s*\(/,
    /\btrustAsHtml\s*\(/, // Angular
    // Not `bypassSecurityTrust*` (#1171): it switches Angular's sanitizer off and is
    // registered as the xss sink itself (config-loader, #184), so listing it here
    // filtered every such sink out on its own line.
];
// ---------------------------------------------------------------------------
// Stage 16 — JS log_injection (CWE-117) sanitizer patterns.
// (cognium-dev #216 sanitizer-wrapped FP — Sprint 52)
// ---------------------------------------------------------------------------
//
// Common CRLF-stripping / log-sanitization helpers. Used by Stage 16 both as
// an inline check on the sink line AND as a backward-scan check via the
// `isAssignedFromSanitizerPattern` helper.
const JS_LOG_INJECTION_SANITIZERS = [
    /\bstripCrlf\s*\(/,
    /\bstripCRLF\s*\(/,
    /\bremoveNewlines\s*\(/,
    /\bsanitizeLogValue\s*\(/,
    // Inline CRLF-stripping regex literal: .replace(/[\r\n]/g, '') — global required
    /\.replace\(\s*\/\[\s*\\r\s*\\n\s*\]\/[gimsu]*g[gimsu]*\s*,\s*['"`]['"`]\s*\)/,
];
// ---------------------------------------------------------------------------
// Stage 17 — Python ldap_injection (CWE-90) regex-strip wrapper recognition.
// (cognium-dev #216 sanitizer-wrapped FP — Sprint 52)
// ---------------------------------------------------------------------------
//
// Built-in Python LDAP sanitizer call-site names. Augmented at scan time with
// derived wrapper functions detected via `findPythonLdapStripWrappers`.
const PY_BUILTIN_LDAP_SANITIZERS = ['escape_filter_chars', 'filter_format'];
// Python `def name(param):` followed (within a few lines) by
// `return re.sub(r"[<class>]", "", param)` where the character class contains
// at least three of the LDAP filter metacharacters from RFC 4515.
const PY_LDAP_METACHARS = ['(', ')', '=', '*', '\\'];
const PY_DEF_RE = /^\s*def\s+([A-Za-z_]\w*)\s*\(\s*([A-Za-z_]\w*)\s*\)\s*:\s*$/;
const PY_LDAP_STRIP_RETURN_RE = /^\s*return\s+re\.sub\(\s*r?["']\[([^"'\]]+)\]["']\s*,\s*r?["']["']\s*,\s*([A-Za-z_]\w*)\s*\)\s*$/;
// ---------------------------------------------------------------------------
// Stage 18 — Python xxe (CWE-611) parser-variable / wrapper recognition.
// (cognium-dev #216 sanitizer-wrapped FP — Sprint 52)
// ---------------------------------------------------------------------------
//
// `XMLParser(...resolve_entities=False...)` constructor — when present in the
// 30 lines above an xxe sink (same enclosing scope), the parser is hardened
// and the sink is safe.
const PY_XML_PARSER_HARDENED_RE = /\bXMLParser\s*\([^)]*\bresolve_entities\s*=\s*False\b[^)]*\)/;
// ---------------------------------------------------------------------------
// Stage 19 — Python sql_injection regex-allowlist-quoter wrapper suppression.
// (cognium-dev #215 — Sprint 53; Python port of Java Stage 15 #191)
// ---------------------------------------------------------------------------
//
// Python f-string SQL where identifier interpolations route through an
// in-file helper that validates with `re.fullmatch(allowlist, name)`
// + `raise`, and values flow through bind placeholders (?, %s, :name),
// is a parameterized query with an identifier-interpolation wrapper.
// Helper is the sanitizer; bind placeholder proves values do not concat.
const PY_SQL_EXEC_METHODS = new Set(['execute', 'executemany']);
// Recognises Python `re.fullmatch(r"<regex>", …)` / `re.match(r"^<…>$", …)`
// — fullmatch is implicitly anchored; match requires explicit `^…$`.
const PY_INLINE_FULLMATCH_RE = /\bre\s*\.\s*fullmatch\s*\(\s*r?"((?:[^"\\]|\\.)*)"/g;
const PY_INLINE_MATCH_ANCHORED_RE = /\bre\s*\.\s*match\s*\(\s*r?"\^((?:[^"\\]|\\.)*)\$"/g;
// Bind placeholders: `?` (sqlite3/odbc), `%s` (psycopg2/mysqlclient),
// `:name` (named placeholders). All proof of bind-arg routing.
const PY_BIND_PLACEHOLDER_RE = /\?|%s|:[A-Za-z_]\w*/;
// ---------------------------------------------------------------------------
// Stage 9 — Java code_injection (CWE-094) FP reduction allowlists.
// (cognium-dev #155, #156, #159, #160 — Sprint 42)
// ---------------------------------------------------------------------------
// #155 — non-script data parsers misclassified as code-injection sinks.
const DATA_PARSER_TYPES = new Set([
    'Parser', // commonmark, airline, picocli, jcommander
    'CommandLine', 'JCommander',
    'DateParser', 'FastDateFormat', 'FastDatePrinter',
    'ResultParser',
    'DateFormat', 'SimpleDateFormat',
    'NumberFormat', 'DecimalFormat',
    'OptionParser', 'CmdLineParser',
]);
// #257 — semantic gate promoting #155's name-based allowlist to an
// inverse-denylist model. Any Java receiver type name ending in
// `Parser` that is NOT in the eval denylist below is treated as a
// domain-specific DSL / query / config parser (its `.parse()` result
// flows into a data structure, not a script engine). The denylist
// enumerates the receiver types whose `.parse()` is a real
// code-evaluation sink and must continue to fire:
//   - GroovyShell / GroovyClassLoader — Groovy runtime eval
//   - ScriptEngine — JSR-223 script eval
//   - CronParser — preserved from the explicit `code_injection` sink
//     pattern in `config-loader.ts:1383` (schedule DSL parsing that
//     was previously flagged as CWE-94 by design).
// (Spring SpelExpressionParser / Thymeleaf StandardExpressionParser
// end in `Parser` too, but their sinks use `method: 'parseExpression'`,
// not `parse`, so stage 9a's `method === 'parse'` guard never touches
// them regardless of what is in this set.)
const JAVA_EVAL_PARSER_DENYLIST = new Set([
    'GroovyShell',
    'GroovyClassLoader',
    'ScriptEngine',
    'CronParser',
]);
// #156 — compiled-template classes; risk lives at the compile step,
// not the render step.
const COMPILED_TEMPLATE_TYPES = new Set([
    'Template', // Freemarker, Velocity
    'JetTemplate', // Jetbrick
    'ITemplate', // Rythm
    'VelocityTemplate', 'BeetlTemplate',
]);
// #156 (reopen 3.144.0) — template-engine receivers whose render /
// merge / process / evaluate calls are safe when the template-name
// (arg 0) is a string literal. The user-controlled payload flows
// into the Context, not the template body — same guarantee as the
// compiled-template case (COMPILED_TEMPLATE_TYPES), just at the
// engine-level API instead of the compiled-Template API.
const TEMPLATE_ENGINE_LITERAL_TARGETS = new Set([
    'VelocityEngine', 'Velocity',
    'TemplateEngine', 'SpringTemplateEngine',
    'Configuration', // Freemarker
    'PebbleEngine', 'Pebble',
    'Handlebars',
]);
// #159 — reflection methods whose first arg, when literal /
// annotation-accessor / empty, makes the call statically resolvable.
const REFLECTION_LITERAL_METHODS = new Set([
    'forName', 'loadClass',
    'getMethod', 'getDeclaredMethod',
    'getConstructor', 'getDeclaredConstructor',
    'parseExpression',
    'invoke', // no further args = no payload injection
]);
// Java declaration regex template; receiver name is interpolated.
// Receiver is pre-validated by /^[A-Za-z_]\w*$/ so regex metacharacter
// injection is impossible.
const JAVA_DECL_RE_TEMPLATE = '(?:\\b(?:final|public|private|protected|static)\\s+)*' +
    '([A-Z]\\w*(?:\\.[A-Z]\\w*)?(?:<[^>]*>)?)\\s+RECV\\b\\s*[=;,)]';
// ---------------------------------------------------------------------------
// Stage 10 — Java command_injection (CWE-78) FP reduction.
// (cognium-dev #167, #170 — Sprint 43)
// ---------------------------------------------------------------------------
// #170 — protocol-client wire-method names (overlap with the
// genuine OS-exec method names; this set is consulted only when
// the file also imports a protocol-client package).
const PROTOCOL_WIRE_METHODS = new Set([
    'executeCommand', 'execute', 'dispatch',
    'send', 'publish', 'command', 'run',
]);
// #170 — packages whose presence indicates a protocol-client file.
// Conservative list: well-known JVM Redis / MQ / DB drivers.
const PROTOCOL_CLIENT_PACKAGES = [
    'redis.clients.jedis',
    'io.lettuce',
    'org.springframework.data.redis',
    'org.springframework.data.mongodb',
    'org.springframework.amqp',
    'com.rabbitmq',
    'org.apache.kafka',
    'org.eclipse.paho',
];
// Defense-in-depth: even inside a protocol-client file, do not
// suppress a sink whose receiver is explicitly an OS-exec class.
const OS_EXEC_RECEIVER_RE = /\b(?:Runtime|ProcessBuilder|DefaultExecutor|Executor|Exec|Launcher|ProcStarter|ProcessExecutor|RuntimeUtil)\s*[.(]/;
// Stage 15e — Java xss: `System.out` / `System.err` are not HTTP responses.
// (cognium-dev#374 — Java over-prediction)
//
// The canonical Java xss sink set is class-scoped — `PrintWriter.println`,
// `ServletOutputStream.println`, `WikiPrinter.println` — plus a CLASSLESS
// `println` entry so an unresolved writer receiver is still caught.
// `System.out.println(x)` / `System.err.println(x)` match that classless entry,
// so every console print of a tainted value was reported as CWE-79.
//
// Stdout and stderr are not a browser context: no HTML document, no script
// execution, no HTTP response. There is no reading under which this is XSS.
//
// WHY THIS IS A DROP AND NOT A RETYPE. CWE-117 (improper output neutralisation
// for logs) would be a defensible label — container stdout is routinely shipped
// to a log aggregator, where an unneutralised newline forges entries. But Java
// `log_injection` is deliberately `Logger`-scoped (`info`/`warn`/`error`/…), and
// extending it to `System.out` is a separate, ADDITIVE decision: console prints
// are ubiquitous, so it would trade an xss flood for a log_injection flood of
// the same cardinality and buy no localization improvement. Retyping was also
// tried at the registry level and matched unpredictably — `System.err` missed
// the new entry entirely while `PrintWriter.println` gained a spurious
// `log_injection` alongside its correct xss. So these lines are now unflagged,
// and the CWE-117 question is left to its own issue with its own measurement.
//
// This matters out of proportion to its subtlety because *every* Java class
// prints. On the 500-repo vuln-localization benchmark Java emits ~306
// security-typed findings per repo against ~8 genuinely vulnerable files, so the
// real finding drowns and hit@3 collapses to 16% while recall stays at 79% —
// a ranking failure caused by FP volume, not a detection gap.
const JAVA_STDOUT_PRINT_RE = /\bSystem\s*\.\s*(?:out|err)\s*\.\s*(?:println|print|printf|write|append)\s*\(/;
// Stage 15e, second shape — the same print through a variable. A CLI tool
// prints via a `PrintStream ps` parameter, a `PrintStream` field (a small file
// logger) or its own `Logger out`. The receiver type resolves, so `sink.class`
// names it. `java.io.PrintStream` writes to a console or a file, and a logger
// to a log; neither is an HTML document. The set is matched by simple type
// name only: a project's own class named `Logger` or `Log` is trusted to be a
// logger whatever it writes to.
//
// A `PrintStream` can wrap the servlet response's output stream, and a servlet
// can hand that stream to a helper in another file. So the sinks are kept when
// the file itself calls `getOutputStream()`, or when any Java file of the
// project does (`javaOpensResponseStream`, passed in by `analyzeProject`).
const JAVA_NON_HTML_PRINT_RECEIVERS = new Set([
    'PrintStream', 'Logger', 'Log',
]);
const JAVA_RESPONSE_OUTPUT_STREAM_RE = /\bgetOutputStream\s*\(/;
/**
 * True when any Java file in `files` calls `getOutputStream()`, so a
 * `PrintStream` anywhere in the project may write to a servlet response.
 * `analyzeProject` computes this before its per-file loop and passes it to
 * each file as `AnalyzerOptions.javaOpensResponseStream`; a caller that
 * analyses files itself (`AnalyzerOptions.analyzeFile`) sets it the same way.
 */
export function javaProjectOpensResponseStream(files) {
    for (const f of files) {
        if (f.language === 'java' && JAVA_RESPONSE_OUTPUT_STREAM_RE.test(f.code))
            return true;
    }
    return false;
}
// ---------------------------------------------------------------------------
// Stage 11 — Java command_injection (CWE-78) FP reduction.
// (cognium-dev #179 Sink 1 — Sprint 44)
// ---------------------------------------------------------------------------
// #179 Sink 1 — argv-form ProcessBuilder constructor shapes.
// Java's ProcessBuilder(List<String>) and ProcessBuilder(String...)
// overloads pass argv directly to fork(2): no shell, no metacharacter
// expansion. Only single-string-variable construction remains exploitable.
//
// Matches any of:
//   new ProcessBuilder(Arrays.asList(...))
//   new ProcessBuilder(List.of(...))
//   new ProcessBuilder(Collections.singletonList(...))
//   new ProcessBuilder(new ArrayList<...>(...))
//   new ProcessBuilder(new String[]{ ... })
//   new ProcessBuilder("...", ...)        (varargs ≥2 args; first is string literal)
const PROCESS_BUILDER_ARGV_FORM_RE = /\bnew\s+ProcessBuilder\s*\(\s*(?:Arrays\.asList\b|List\.of\b|Collections\.singletonList\b|new\s+ArrayList\b|new\s+String\s*\[\s*\]\s*\{|"[^"]*"\s*,)/;
// Same argv proof, for the `pb.command(...)` setter rather than the ctor.
// `command(List<String>)` / `command(String...)` feed the same argv array, so
// a tainted element is one argv slot, not a shell string. Added with #351:
// that issue widened the `command` sink's `arg_positions` beyond `[0]`, which
// without this would report `pb.command("ls", userInput)` as CWE-78 when it is
// at most argument injection (CWE-88) — exactly the FP class #179 removed for
// the constructor.
const PROCESS_BUILDER_COMMAND_ARGV_FORM_RE = /\.\s*command\s*\(\s*(?:Arrays\.asList\b|List\.of\b|Collections\.singletonList\b|new\s+ArrayList\b|new\s+String\s*\[\s*\]\s*\{|"[^"]*"\s*,)/;
// cognium-dev#351 — the argv proof above holds only while argv[0] is the
// PROGRAM. When argv[0] is a shell, argv[1..] is a script and a tainted
// element is a shell command string, so bypassing the shell is exactly what
// does NOT happen:
//
//   new ProcessBuilder("bash", "-c", "cowsay '" + input + "'")   // CWE-78
//   new ProcessBuilder(List.of("sh", "-c", tainted))             // CWE-78
//
// `Runtime.exec(String[])` with the identical array already reported, so the
// argv-form suppression was the only thing standing between this shape and a
// finding. Kept deliberately narrow: only a literal, recognisably-shell
// argv[0] re-opens the sink; anything else keeps #179's suppression.
const SHELL_PROGRAMS = new Set([
    'sh', 'bash', 'zsh', 'ksh', 'dash', 'ash', 'csh', 'tcsh', 'fish',
    'cmd', 'command', 'powershell', 'pwsh',
]);
const ARGV_FIRST_LITERAL_RE = /(?:\bnew\s+ProcessBuilder\s*\(|\.\s*command\s*\()\s*(?:Arrays\.asList\s*\(|List\.of\s*\(|Collections\.singletonList\s*\(|new\s+ArrayList\s*(?:<[^>]*>)?\s*\(\s*(?:Arrays\.asList\s*\()?|new\s+String\s*\[\s*\]\s*\{)?\s*"([^"]*)"/;
/**
 * True when the first argv literal on the line names a shell interpreter.
 * Compares the basename so `/bin/bash` and `C:\\Windows\\System32\\cmd.exe`
 * are recognised as well as a bare `bash`.
 */
function argvFirstLiteralIsShell(lineText) {
    const m = ARGV_FIRST_LITERAL_RE.exec(lineText);
    if (!m)
        return false;
    const base = m[1]
        .split(/[\\/]/)
        .pop()
        .replace(/\.exe$/i, '')
        .toLowerCase();
    return SHELL_PROGRAMS.has(base);
}
/** Last RHS assigned to `varName` on a line before `beforeLine` inside the method span. */
function javaLocalInitRhsBeforeLine(varName, beforeLine, methodStart, methodEnd, sourceLines) {
    const declAssign = new RegExp(`^\\s*(?:final\\s+)?[\\w<>,\\s\\[\\]]+\\s+${escapeReSf(varName)}\\s*=\\s*(.+?)\\s*;\\s*(?://.*)?$`);
    const reassign = new RegExp(`^\\s*${escapeReSf(varName)}\\s*=\\s*(.+?)\\s*;\\s*(?://.*)?$`);
    let lastRhs;
    for (let l = methodStart; l < beforeLine && l <= methodEnd; l++) {
        const line = (sourceLines[l - 1] ?? '').trim();
        const m = declAssign.exec(line) ?? reassign.exec(line);
        if (m)
            lastRhs = m[1].trim();
    }
    return lastRhs;
}
function callArgLooksLikeShellArgv(expr, probePrefix) {
    return argvFirstLiteralIsShell(`${probePrefix}${expr}`);
}
function parseSimpleJavaCall(expr) {
    const trimmed = expr.trim();
    const m = /^([\w][\w.]*)\s*\(/.exec(trimmed);
    if (!m)
        return null;
    const head = m[1];
    const dot = head.lastIndexOf('.');
    if (dot < 0)
        return { method: head };
    return { qualifier: head.slice(0, dot), method: head.slice(dot + 1) };
}
function javaMethodBodyReturnLooksLikeShellArgv(methodStart, methodEnd, sourceLines) {
    for (let l = methodStart; l <= methodEnd; l++) {
        const line = (sourceLines[l - 1] ?? '').trim();
        const ret = /\breturn\s+(.+?)\s*;/.exec(line);
        if (!ret)
            continue;
        if (callArgLooksLikeShellArgv(ret[1].trim(), 'new ProcessBuilder('))
            return true;
    }
    return false;
}
function javaResolveCalleeMethodLines(methodName, qualifier, refLine, types, sourceLines, ctx) {
    const enclosing = types.find(t => refLine >= t.start_line && refLine <= t.end_line);
    const typeName = qualifier
        ? (qualifier.includes('.') ? qualifier.split('.').pop() : qualifier)
        : enclosing?.name;
    if (!typeName)
        return undefined;
    const tryType = (t, lines) => {
        const mm = t.methods.find(m => m.name === methodName);
        if (!mm)
            return undefined;
        return { start: mm.start_line, end: mm.end_line, lines };
    };
    if (ctx?.projectGraph && ctx.sourceLinesByFile) {
        for (const fp of ctx.projectGraph.filePaths) {
            const ir = ctx.projectGraph.getIR(fp);
            if (!ir)
                continue;
            const t = ir.types.find(tt => tt.name === typeName);
            if (!t)
                continue;
            const lines = ctx.sourceLinesByFile.get(fp);
            if (!lines)
                continue;
            const hit = tryType(t, lines);
            if (hit)
                return hit;
        }
    }
    const local = types.find(t => t.name === typeName);
    if (local)
        return tryType(local, sourceLines);
    return undefined;
}
function javaExpressionLooksLikeShellArgv(expr, refLine, types, sourceLines, ctx) {
    if (callArgLooksLikeShellArgv(expr, 'new ProcessBuilder('))
        return true;
    const parsed = parseSimpleJavaCall(expr);
    if (!parsed)
        return false;
    const body = javaResolveCalleeMethodLines(parsed.method, parsed.qualifier, refLine, types, sourceLines, ctx);
    if (!body)
        return false;
    return javaMethodBodyReturnLooksLikeShellArgv(body.start, body.end, body.lines);
}
/** cognium-dev#626 — shell argv written to instance field `fieldName` before `beforeLine`. */
function javaFieldShellArgvWrittenBeforeLine(fieldName, beforeLine, methodStart, methodEnd, sourceLines, types, ctx) {
    const cap = fieldName.charAt(0).toUpperCase() + fieldName.slice(1);
    const beanSetter = new RegExp(`\\bset${escapeReSf(cap)}\\s*\\((.+)\\)\\s*;?\\s*$`);
    const fieldAssign = new RegExp(`^\\s*(?:this\\.)?${escapeReSf(fieldName)}\\s*=\\s*(.+?)\\s*;\\s*(?://.*)?$`);
    for (let l = methodStart; l < beforeLine && l <= methodEnd; l++) {
        const line = (sourceLines[l - 1] ?? '').trim();
        const sm = beanSetter.exec(line);
        if (sm && javaExpressionLooksLikeShellArgv(sm[1].trim(), l, types, sourceLines, ctx)) {
            return true;
        }
        const fm = fieldAssign.exec(line);
        if (fm && callArgLooksLikeShellArgv(fm[1].trim(), 'new ProcessBuilder('))
            return true;
    }
    return false;
}
/**
 * cognium-dev#626 — does a same-file call of the wrapper method that contains
 * the sink pass a shell argv (`Arrays.asList("/bin/sh", "-c", ...)`,
 * `List.of("bash", ...)`, `new String[]{"sh", ...}`) at the position of its
 * parameter `paramName`?
 *
 * Reuses the #351 literal test (`argvFirstLiteralIsShell`) on the caller's
 * argument text, so the criterion is the same one the inline form already
 * obeys. The wrapper is the method (name and parameter list) of the declaring
 * type that contains the sink line. A call counts only when it has no receiver
 * or a `this` receiver, sits in that same type, and passes the same number of
 * arguments, so a call on another object, another class's method of the same
 * name or another overload is ignored, and so is a call inside a nested type
 * that declares its own method of that name and arity (it calls that one, not
 * the wrapper; `enclosing_type` is unset on the default path, so the nested
 * type is found by its line range). A parameter that is not found answers
 * `false` and today's suppression stands.
 */
function sameFileCallerPassesShellArgv(paramName, methodName, sinkLine, types, calls, sourceLines) {
    if (!methodName)
        return false;
    for (const t of types) {
        const m = t.methods.find(mm => mm.name === methodName && sinkLine >= mm.start_line && sinkLine <= mm.end_line);
        if (!m)
            continue;
        const pos = m.parameters.findIndex(p => p.name === paramName);
        if (pos < 0) {
            const isField = t.fields?.some(f => f.name === paramName);
            if (!isField)
                return false;
            return calls.some(c => {
                if (c.method_name !== methodName)
                    return false;
                if (c.receiver != null && c.receiver !== 'this')
                    return false;
                if (c.location.line < t.start_line || c.location.line > t.end_line)
                    return false;
                if (c.arguments.length !== m.parameters.length)
                    return false;
                const callerMethod = t.methods.find(mm => c.location.line >= mm.start_line && c.location.line <= mm.end_line);
                if (!callerMethod)
                    return false;
                return javaFieldShellArgvWrittenBeforeLine(paramName, c.location.line, callerMethod.start_line, callerMethod.end_line, sourceLines, types);
            });
        }
        return calls.some(c => {
            if (c.method_name !== methodName)
                return false;
            if (c.receiver != null && c.receiver !== 'this')
                return false;
            if (c.location.line < t.start_line || c.location.line > t.end_line)
                return false;
            if (c.arguments.length !== m.parameters.length)
                return false;
            // A call inside a nested type that declares its own `methodName` of the
            // same arity calls that method, not this wrapper (the outer type's line
            // span covers the nested one). A nested call with no such method still
            // resolves to the outer wrapper and counts.
            const shadowed = types.some(u => u !== t &&
                u.start_line >= t.start_line && u.end_line <= t.end_line &&
                (u.start_line > t.start_line || u.end_line < t.end_line) &&
                c.location.line >= u.start_line && c.location.line <= u.end_line &&
                u.methods.some(um => um.name === methodName && um.parameters.length === c.arguments.length));
            if (shadowed)
                return false;
            const expr = (c.arguments[pos]?.expression ?? '').trim();
            if (!expr)
                return false;
            if (javaExpressionLooksLikeShellArgv(expr, c.location.line, types, sourceLines)) {
                return true;
            }
            const argVar = c.arguments[pos]?.variable;
            if (argVar && expr === argVar && !/[.(]/.test(expr)) {
                const callerMethod = t.methods.find(mm => c.location.line >= mm.start_line && c.location.line <= mm.end_line);
                if (callerMethod) {
                    const rhs = javaLocalInitRhsBeforeLine(argVar, c.location.line, callerMethod.start_line, callerMethod.end_line, sourceLines);
                    if (rhs && javaExpressionLooksLikeShellArgv(rhs, c.location.line, types, sourceLines)) {
                        return true;
                    }
                }
            }
            return false;
        });
    }
    return false;
}
function callArgumentIsShellArgv(call, argPos, types, sourceLines, ctx) {
    const expr = (call.arguments[argPos]?.expression ?? '').trim();
    if (!expr)
        return false;
    if (javaExpressionLooksLikeShellArgv(expr, call.location.line, types, sourceLines, ctx)) {
        return true;
    }
    const argVar = call.arguments[argPos]?.variable;
    if (argVar && expr === argVar && !/[.(]/.test(expr)) {
        const callerType = types.find(t => call.location.line >= t.start_line && call.location.line <= t.end_line);
        const callerMethod = callerType?.methods.find(mm => call.location.line >= mm.start_line && call.location.line <= mm.end_line);
        if (callerMethod) {
            const rhs = javaLocalInitRhsBeforeLine(argVar, call.location.line, callerMethod.start_line, callerMethod.end_line, sourceLines);
            if (rhs && javaExpressionLooksLikeShellArgv(rhs, call.location.line, types, sourceLines, ctx)) {
                return true;
            }
        }
    }
    return false;
}
function projectCallerPassesShellArgvForWrapper(paramName, wrapperMethod, sinkLine, calleeTypes, calleeCalls, calleeLines, projectGraph, sourceLinesByFile, getCallerContext, forEachCrossFileCall) {
    const shellArgvCtx = { projectGraph, sourceLinesByFile };
    if (sameFileCallerPassesShellArgv(paramName, wrapperMethod, sinkLine, calleeTypes, calleeCalls, calleeLines)) {
        return true;
    }
    if (!wrapperMethod)
        return false;
    const calleeMethod = calleeTypes
        .flatMap(t => t.methods)
        .find(mm => mm.name === wrapperMethod && sinkLine >= mm.start_line && sinkLine <= mm.end_line);
    const pos = calleeMethod?.parameters.findIndex(p => p.name === paramName) ?? -1;
    if (pos < 0) {
        if (!calleeMethod
            || !javaFieldArgvAtSink(projectGraph, calleeTypes, paramName, wrapperMethod, sinkLine)) {
            return false;
        }
        let found = false;
        const setterName = `set${paramName.charAt(0).toUpperCase()}${paramName.slice(1)}`;
        forEachCrossFileCall((callerFile, call, targetMethod) => {
            const ctx = getCallerContext(callerFile);
            if (!ctx)
                return;
            const callerMethod = ctx.types
                .flatMap(t => t.methods)
                .find(mm => call.location.line >= mm.start_line && call.location.line <= mm.end_line);
            if (!callerMethod)
                return;
            if (targetMethod.endsWith(`.${setterName}`) || targetMethod.endsWith(setterName)) {
                if (call.arguments.length > 0
                    && callArgumentIsShellArgv(call, 0, ctx.types, ctx.lines, shellArgvCtx)) {
                    found = true;
                }
                return;
            }
            if (!wrapperMethodMatchesTarget(wrapperMethod, targetMethod))
                return;
            if (call.arguments.length !== calleeMethod.parameters.length)
                return;
            if (javaFieldShellArgvWrittenBeforeLine(paramName, call.location.line, callerMethod.start_line, callerMethod.end_line, ctx.lines, ctx.types, shellArgvCtx)) {
                found = true;
            }
        });
        return found;
    }
    let found = false;
    forEachCrossFileCall((callerFile, call, targetMethod) => {
        if (!targetMethod.endsWith(`.${wrapperMethod}`) && !targetMethod.endsWith(wrapperMethod))
            return;
        if (call.arguments.length <= pos)
            return;
        const ctx = getCallerContext(callerFile);
        if (!ctx)
            return;
        if (callArgumentIsShellArgv(call, pos, ctx.types, ctx.lines, shellArgvCtx))
            found = true;
    });
    return found;
}
function pickCallerTaintSource(callerIr, beforeLine) {
    const fromFlow = (callerIr.taint.flows ?? [])
        .filter(f => f.sink_line <= beforeLine && f.source_line <= beforeLine)
        .sort((a, b) => b.source_line - a.source_line)[0];
    if (fromFlow) {
        return { line: fromFlow.source_line, type: fromFlow.source_type };
    }
    const fromSource = (callerIr.taint.sources ?? [])
        .filter(s => s.line <= beforeLine)
        .sort((a, b) => b.line - a.line)[0];
    if (fromSource) {
        return { line: fromSource.line, type: fromSource.type };
    }
    return undefined;
}
function wrapperMethodMatchesTarget(wrapperMethod, targetMethod) {
    return targetMethod.endsWith(`.${wrapperMethod}`) || targetMethod.endsWith(wrapperMethod);
}
/** Type that owns `wrapperMethod` at `sinkLine` in `types`. */
function javaHostTypeAtSink(types, wrapperMethod, sinkLine) {
    for (const t of types) {
        if (t.methods.some(mm => mm.name === wrapperMethod && sinkLine >= mm.start_line && sinkLine <= mm.end_line)) {
            return t.name;
        }
    }
    return undefined;
}
/** Field on `typeName` or a supertype declared anywhere in the project. */
function javaProjectTypeDeclaresField(projectGraph, typeName, fieldName) {
    const seen = new Set();
    const queue = [typeName];
    while (queue.length > 0) {
        const tn = queue.pop();
        if (seen.has(tn))
            continue;
        seen.add(tn);
        for (const fp of projectGraph.filePaths) {
            const ir = projectGraph.getIR(fp);
            if (!ir)
                continue;
            for (const t of ir.types) {
                if (t.name !== tn)
                    continue;
                if (t.fields?.some(f => f.name === fieldName))
                    return true;
                if (t.extends)
                    queue.push(t.extends);
            }
        }
    }
    return false;
}
/** Callee files for cross-file argv recall: sink file plus supertype declaration files. */
function javaRelatedCalleeFiles(projectGraph, primaryCalleeFile, hostTypeName) {
    const files = new Set([primaryCalleeFile]);
    if (!hostTypeName)
        return [...files];
    const seen = new Set();
    const queue = [hostTypeName];
    while (queue.length > 0) {
        const tn = queue.pop();
        if (seen.has(tn))
            continue;
        seen.add(tn);
        for (const fp of projectGraph.filePaths) {
            const ir = projectGraph.getIR(fp);
            const t = ir?.types.find(tt => tt.name === tn);
            if (!t)
                continue;
            files.add(fp);
            if (t.extends)
                queue.push(t.extends);
        }
    }
    return [...files];
}
function javaFieldArgvAtSink(projectGraph, calleeTypes, paramName, wrapperMethod, sinkLine) {
    const hostType = javaHostTypeAtSink(calleeTypes, wrapperMethod, sinkLine);
    if (!hostType)
        return false;
    return javaProjectTypeDeclaresField(projectGraph, hostType, paramName);
}
function javaProjectFieldType(projectGraph, typeName, fieldName) {
    const seen = new Set();
    const queue = [typeName];
    while (queue.length > 0) {
        const tn = queue.pop();
        if (seen.has(tn))
            continue;
        seen.add(tn);
        for (const fp of projectGraph.filePaths) {
            const ir = projectGraph.getIR(fp);
            if (!ir)
                continue;
            for (const t of ir.types) {
                if (t.name !== tn)
                    continue;
                const f = t.fields?.find(ff => ff.name === fieldName);
                if (f?.type)
                    return f.type;
                if (t.extends)
                    queue.push(t.extends);
            }
        }
    }
    return null;
}
function resolveJavaArgvIdentifierType(varName, wrapperMethod, sinkLine, types, projectGraph) {
    const direct = resolveIdentifierType(varName, wrapperMethod, [...types]);
    if (direct)
        return direct;
    if (!wrapperMethod)
        return null;
    const hostType = javaHostTypeAtSink(types, wrapperMethod, sinkLine);
    if (!hostType)
        return null;
    return javaProjectFieldType(projectGraph, hostType, varName);
}
/**
 * cognium-dev#626 — per-file argv suppression drops the ProcessBuilder sink on
 * isolated `List<String>` wrappers; restore cross-file recall by synthesizing
 * flows (and project taint paths) when a resolved caller passes shell argv.
 */
export function synthesizeCrossFileArgvWrapperFlows(fileAnalyses, projectGraph, sourceLinesByFile, taintPaths) {
    const getCallerContext = (file) => {
        const ir = projectGraph.getIR(file);
        if (!ir)
            return undefined;
        return {
            types: ir.types,
            calls: ir.calls,
            lines: sourceLinesByFile.get(file) ?? [],
            ir,
        };
    };
    const forEachCrossFileCall = (calleeFile, cb) => {
        for (const fromFile of projectGraph.filePaths) {
            if (fromFile === calleeFile)
                continue;
            for (const rc of projectGraph.resolver.getResolvedCallsFromFile(fromFile)) {
                if (rc.targetFile !== calleeFile)
                    continue;
                cb(fromFile, rc.call, rc.targetMethod);
            }
        }
    };
    for (const fa of fileAnalyses) {
        const ir = fa.analysis;
        if (ir.meta.language !== 'java')
            continue;
        const lines = sourceLinesByFile.get(fa.file) ?? [];
        for (const ctorCall of ir.calls) {
            if (ctorCall.method_name !== 'ProcessBuilder')
                continue;
            if (ctorCall.receiver != null && ctorCall.receiver !== undefined)
                continue;
            const sinkLine = ctorCall.location.line;
            const sinkLineText = lines[sinkLine - 1] ?? '';
            if (!/\bnew\s+ProcessBuilder\s*\(/.test(sinkLineText))
                continue;
            if (argvFirstLiteralIsShell(sinkLineText))
                continue;
            const arg0 = ctorCall.arguments[0];
            if (!arg0)
                continue;
            const varName = arg0.variable ?? '';
            const argExpr = (arg0.expression ?? '').trim();
            if (!varName || argExpr !== varName || /[(.]/.test(argExpr))
                continue;
            const wrapperMethod = ctorCall.in_method;
            const t = resolveJavaArgvIdentifierType(varName, wrapperMethod, sinkLine, ir.types, projectGraph);
            const assembledLocal = wrapperMethod != null
                && javaAssembledArgvLocalFromInstanceFields(wrapperMethod, sinkLine, ir.types, lines);
            const typedArgv = isArgvContainerType(t);
            if (!typedArgv && !assembledLocal)
                continue;
            if (typedArgv
                && sameFileCallerPassesShellArgv(varName, wrapperMethod, sinkLine, ir.types, ir.calls, lines)) {
                continue;
            }
            const calleeMethod = ir.types
                .flatMap(ty => ty.methods)
                .find(mm => mm.name === wrapperMethod && sinkLine >= mm.start_line && sinkLine <= mm.end_line);
            const pos = calleeMethod?.parameters.findIndex(p => p.name === varName) ?? -1;
            const hostType = wrapperMethod
                ? javaHostTypeAtSink(ir.types, wrapperMethod, sinkLine)
                : undefined;
            const fieldArgv = pos < 0
                && wrapperMethod
                && javaFieldArgvAtSink(projectGraph, ir.types, varName, wrapperMethod, sinkLine);
            if (!assembledLocal && pos < 0 && !fieldArgv)
                continue;
            const relatedCalleeFiles = javaRelatedCalleeFiles(projectGraph, fa.file, hostType);
            const shellArgvCtx = { projectGraph, sourceLinesByFile };
            for (const calleeFile of relatedCalleeFiles) {
                forEachCrossFileCall(calleeFile, (callerFile, call, targetMethod) => {
                    const ctx = getCallerContext(callerFile);
                    if (!ctx)
                        return;
                    const setterName = `set${varName.charAt(0).toUpperCase()}${varName.slice(1)}`;
                    let shellProof = false;
                    if (assembledLocal && hostType) {
                        if (!wrapperMethod || !wrapperMethodMatchesTarget(wrapperMethod, targetMethod))
                            return;
                        const callerMethod = ctx.types
                            .flatMap(ty => ty.methods)
                            .find(mm => call.location.line >= mm.start_line && call.location.line <= mm.end_line);
                        if (!callerMethod)
                            return;
                        shellProof = javaCallerReceiverConstructedWithShell(call, hostType, callerMethod.start_line, callerMethod.end_line, ctx.lines, ctx.types, shellArgvCtx);
                    }
                    else if (pos >= 0) {
                        if (!wrapperMethod || !wrapperMethodMatchesTarget(wrapperMethod, targetMethod))
                            return;
                        if (call.arguments.length <= pos)
                            return;
                        shellProof = callArgumentIsShellArgv(call, pos, ctx.types, ctx.lines, shellArgvCtx);
                    }
                    else {
                        const callerMethod = ctx.types
                            .flatMap(ty => ty.methods)
                            .find(mm => call.location.line >= mm.start_line && call.location.line <= mm.end_line);
                        if (!callerMethod || !calleeMethod)
                            return;
                        if (targetMethod.endsWith(`.${setterName}`) || targetMethod.endsWith(setterName)) {
                            shellProof =
                                call.arguments.length > 0
                                    && callArgumentIsShellArgv(call, 0, ctx.types, ctx.lines, shellArgvCtx);
                        }
                        else if (wrapperMethod && wrapperMethodMatchesTarget(wrapperMethod, targetMethod)) {
                            shellProof =
                                call.arguments.length === calleeMethod.parameters.length
                                    && javaFieldShellArgvWrittenBeforeLine(varName, call.location.line, callerMethod.start_line, callerMethod.end_line, ctx.lines, ctx.types, shellArgvCtx);
                        }
                    }
                    if (!shellProof)
                        return;
                    const source = pickCallerTaintSource(ctx.ir, call.location.line);
                    if (!source)
                        return;
                    const flows = ir.taint.flows ?? [];
                    const flowExists = flows.some(f => f.sink_type === 'command_injection'
                        && f.sink_line === sinkLine
                        && f.source_line === source.line
                        && f.source_type === source.type);
                    if (!flowExists) {
                        flows.push({
                            source_line: source.line,
                            sink_line: sinkLine,
                            source_type: source.type,
                            sink_type: 'command_injection',
                            path: [
                                { variable: '', line: source.line, type: 'source' },
                                { variable: varName, line: sinkLine, type: 'sink' },
                            ],
                            confidence: 0.7,
                            sanitized: false,
                        });
                        ir.taint.flows = flows;
                    }
                    const pathDup = taintPaths.some(tp => tp.source.file === callerFile
                        && tp.source.line === source.line
                        && tp.sink.file === fa.file
                        && tp.sink.line === sinkLine
                        && tp.sink.type === 'command_injection');
                    if (pathDup)
                        return;
                    const callerLines = sourceLinesByFile.get(callerFile) ?? [];
                    const dupId = `${callerFile}:${source.line}→${fa.file}:${sinkLine}`;
                    taintPaths.push({
                        id: `cf-argv-626-${dupId}`,
                        source: {
                            file: callerFile,
                            line: source.line,
                            type: source.type,
                            code: callerLines[source.line - 1] ?? '',
                        },
                        sink: {
                            file: fa.file,
                            line: sinkLine,
                            type: 'command_injection',
                            cwe: 'CWE-78',
                            code: sinkLineText,
                        },
                        hops: [
                            {
                                file: callerFile,
                                method: call.in_method ?? '',
                                line: call.location.line,
                                code: callerLines[call.location.line - 1] ?? '',
                                variable: '',
                            },
                            {
                                file: fa.file,
                                method: wrapperMethod ?? '',
                                line: sinkLine,
                                code: sinkLineText,
                                variable: varName,
                            },
                        ],
                        sanitizers_in_path: [],
                        path_exists: true,
                        confidence: 0.7,
                    });
                });
            }
        }
    }
}
/** cognium-dev#1199 — local `argv` list built from instance fields before ProcessBuilder. */
function javaAssembledArgvLocalFromInstanceFields(wrapperMethod, sinkLine, types, sourceLines) {
    const method = types
        .flatMap(t => t.methods)
        .find(mm => mm.name === wrapperMethod && sinkLine >= mm.start_line && sinkLine <= mm.end_line);
    if (!method)
        return false;
    let sawAddExec = false;
    let sawAddAll = false;
    const addExecRe = /\bargv\s*\.\s*add\s*\(\s*(?:this\.)?\w+\s*\)/;
    const addAllRe = /\bargv\s*\.\s*addAll\s*\(\s*(?:this\.)?\w+\s*\)/;
    for (let l = method.start_line; l < sinkLine && l <= method.end_line; l++) {
        const line = sourceLines[l - 1] ?? '';
        if (addExecRe.test(line))
            sawAddExec = true;
        if (addAllRe.test(line))
            sawAddAll = true;
    }
    return sawAddExec && sawAddAll;
}
function javaIsConstructorCallToType(targetMethod, call, hostTypeName) {
    if (targetMethod.includes('<init>') && targetMethod.includes(hostTypeName))
        return true;
    return call.method_name === hostTypeName && (call.receiver === null || call.receiver === undefined);
}
/** cognium-dev#1199 — `recv.execute()` only counts when `recv` was `new HostType("sh", …)` above. */
function javaCallerReceiverConstructedWithShell(call, hostTypeName, methodStart, methodEnd, sourceLines, types, shellArgvCtx) {
    const recv = call.receiver?.trim();
    if (!recv || recv === 'this')
        return false;
    const ctorRe = new RegExp(`\\b${escapeReSf(hostTypeName)}\\s+${escapeReSf(recv)}\\s*=\\s*new\\s+${escapeReSf(hostTypeName)}\\s*\\(\\s*([^)]+)\\)`);
    for (let l = methodStart; l < call.location.line && l <= methodEnd; l++) {
        const line = (sourceLines[l - 1] ?? '').trim();
        const m = ctorRe.exec(line);
        if (m
            && javaExpressionLooksLikeShellArgv(m[1].trim(), l, types, sourceLines, shellArgvCtx)) {
            return true;
        }
    }
    return false;
}
function projectCallerPassesShellForAssembledArgv(hostTypeName, wrapperMethod, getCallerContext, forEachCrossFileCall, shellArgvCtx) {
    let found = false;
    forEachCrossFileCall((callerFile, call, targetMethod) => {
        if (!wrapperMethod || !wrapperMethodMatchesTarget(wrapperMethod, targetMethod))
            return;
        const ctx = getCallerContext(callerFile);
        if (!ctx)
            return;
        const callerMethod = ctx.types
            .flatMap(t => t.methods)
            .find(mm => call.location.line >= mm.start_line && call.location.line <= mm.end_line);
        if (!callerMethod)
            return;
        if (javaCallerReceiverConstructedWithShell(call, hostTypeName, callerMethod.start_line, callerMethod.end_line, ctx.lines, ctx.types, shellArgvCtx)) {
            found = true;
        }
    });
    return found;
}
/** cognium-dev#626 — drop argv-wrapper flows with no shell-argv caller (incl. cross-file). */
export function filterJavaArgvWrapperFlowsWithoutShellCaller(fileAnalyses, projectGraph, sourceLinesByFile) {
    const getCallerContext = (file) => {
        const ir = projectGraph.getIR(file);
        if (!ir)
            return undefined;
        return {
            types: ir.types,
            calls: ir.calls,
            lines: sourceLinesByFile.get(file) ?? [],
        };
    };
    const forEachCrossFileCall = (calleeFile, cb) => {
        for (const fromFile of projectGraph.filePaths) {
            if (fromFile === calleeFile)
                continue;
            for (const rc of projectGraph.resolver.getResolvedCallsFromFile(fromFile)) {
                if (rc.targetFile !== calleeFile)
                    continue;
                cb(fromFile, rc.call, rc.targetMethod);
            }
        }
    };
    for (const fa of fileAnalyses) {
        const ir = fa.analysis;
        if (ir.meta.language !== 'java')
            continue;
        const lines = sourceLinesByFile.get(fa.file) ?? [];
        const flows = ir.taint.flows ?? [];
        ir.taint.flows = flows.filter(flow => {
            if (flow.sink_type !== 'command_injection')
                return true;
            const sinkLineText = lines[flow.sink_line - 1] ?? '';
            if (!/\bnew\s+ProcessBuilder\s*\(/.test(sinkLineText))
                return true;
            const ctorCall = ir.calls.find(c => c.method_name === 'ProcessBuilder' &&
                c.location.line === flow.sink_line &&
                (c.receiver === null || c.receiver === undefined));
            if (!ctorCall)
                return true;
            const arg0 = ctorCall.arguments[0];
            if (!arg0)
                return true;
            const varName = arg0.variable ?? '';
            const argExpr = (arg0.expression ?? '').trim();
            if (!varName || argExpr !== varName || /[(.]/.test(argExpr))
                return true;
            const t = resolveJavaArgvIdentifierType(varName, ctorCall.in_method, flow.sink_line, ir.types, projectGraph);
            const hostType = ctorCall.in_method
                ? javaHostTypeAtSink(ir.types, ctorCall.in_method, flow.sink_line)
                : undefined;
            const relatedCalleeFiles = javaRelatedCalleeFiles(projectGraph, fa.file, hostType);
            if (!isArgvContainerType(t)) {
                if (ctorCall.in_method
                    && hostType
                    && javaAssembledArgvLocalFromInstanceFields(ctorCall.in_method, flow.sink_line, ir.types, lines)) {
                    const shellArgvCtx = { projectGraph, sourceLinesByFile };
                    return projectCallerPassesShellForAssembledArgv(hostType, ctorCall.in_method ?? '', getCallerContext, cb => {
                        for (const calleeFile of relatedCalleeFiles) {
                            forEachCrossFileCall(calleeFile, cb);
                        }
                    }, shellArgvCtx);
                }
                return true;
            }
            return projectCallerPassesShellArgvForWrapper(varName, ctorCall.in_method, flow.sink_line, ir.types, ir.calls, lines, projectGraph, sourceLinesByFile, getCallerContext, cb => {
                for (const calleeFile of relatedCalleeFiles) {
                    forEachCrossFileCall(calleeFile, cb);
                }
            });
        });
    }
}
// ---------------------------------------------------------------------------
// Stage 12 — Java throw-statement FP suppression.
// (cognium-dev #157 — Sprint 45)
// ---------------------------------------------------------------------------
//
// `throw new <SomeException|Error>(...)` is structurally never a runtime
// sink: it constructs the exception object then unwinds the stack. No
// SQL execution, no command exec, no XSS, no path I/O happens. Drops any
// sink whose own line is EXACTLY a throw statement (nothing after the
// closing semicolon except whitespace or a comment). Sink-type-agnostic:
// a throw is never a runtime sink regardless of CWE.
//
// The end-of-line anchor is deliberate. Lines like
//   throw new SQLException("x"); stmt.executeQuery(sql);
// contain a real sink after the throw; those must keep firing (#157
// reopen v3.107.0).
const JAVA_THROW_STATEMENT_RE = /^\s*throw\s+new\s+\w+(?:Exception|Error)\b[^;]*;\s*(?:\/\/.*|\/\*.*)?$/;
// ---------------------------------------------------------------------------
// Stage 9e — Java code_injection (CWE-094) library-API surface tag.
// (cognium-dev #161 — Sprint 47)
// ---------------------------------------------------------------------------
//
// JEXL engine entry points (`JexlEngine.createExpression`,
// `Expression.evaluate`) and template-engine compile methods
// (`Handlebars.compile`, `Pebble.compile`, `Velocity` configure,
// …) are the *library API surface*. The library cannot know whether
// the supplied script string came from a trusted source — that
// trust call belongs to the caller. Tagging downgrades from HIGH/
// CRITICAL → MEDIUM rather than suppressing.
const JEXL_ENGINE_TYPES = new Set(['JexlEngine', 'Jexl', 'JxltEngine']);
const JEXL_EXPRESSION_TYPE_RE = /(?:Jexl)?(?:Expression|Script|Template)(?:Script)?$/;
const TEMPLATE_COMPILE_RECEIVER_TYPES = new Set([
    'Handlebars', 'Mustache', 'MustacheFactory', 'DefaultMustacheFactory',
    'Pebble', 'PebbleEngine', 'PebbleEngineBuilder',
    'VelocityEngine', 'Velocity',
    'Configuration',
    'Freemarker', 'FreeMarker',
    'TemplateEngine', 'SpringTemplateEngine',
    'Thymeleaf',
]);
// ---------------------------------------------------------------------------
// Stage 9f — Java code_injection (CWE-094) SPI loader tag.
// (cognium-dev #165 — Sprint 47)
// ---------------------------------------------------------------------------
//
// `Class.forName(<var>)` whose enclosing method also calls
// `getResources("META-INF/services/...")` is an SPI loader. The
// service class names come from a resource file packaged with the
// JAR, not from request data. Library-API surface — tag + downgrade.
const SPI_GET_RESOURCES_RE = /\.getResources\s*\(\s*["'][^"']*META-INF\/services\/[^"']*["']\s*\)/;
// ---------------------------------------------------------------------------
// Stage 9g — Java code_injection (CWE-094) ClassLoader override tag.
// (cognium-dev #168 — Sprint 47)
// ---------------------------------------------------------------------------
//
// `ClassLoader.loadClass(String)` / `findClass(String)` inside a
// subclass of ClassLoader/URLClassLoader/SecureClassLoader (or
// inside a `CachingProvider` SPI) is implementing the JDK / JSR
// API contract. Trust call belongs to the framework caller, not
// the implementation. Tag + downgrade.
const CLASSLOADER_PARENT_TYPES = new Set([
    'ClassLoader', 'URLClassLoader', 'SecureClassLoader',
]);
const CLASSLOADER_NAME_RE = /(?:CachingProvider|ClassLoader|SpiLoader)$/;
const LOADCLASS_OVERRIDE_METHOD_RE = /\b(?:public|protected)\s+(?:[\w<>?,\s]+\s+)?(?:loadClass|findClass)\s*\(\s*String\b/;
const JAVA_CLASS_DECL_RE = /\bclass\s+([A-Z]\w*)\b(?:\s+extends\s+([A-Z][\w.]*))?(?:\s+implements\s+([A-Z][\w.,<>\s?]*))?/;
// ---------------------------------------------------------------------------
// Stage 13 — Java sql_injection SQL builder wrapper suppression.
// (cognium-dev #163 — Sprint 47)
// ---------------------------------------------------------------------------
//
// Inside `*Dialect` / `*SqlBuilder` / `*Quoter` / `*QueryBuilder`
// classes, a `.wrap(...)` / `.quote(...)` / `.escape(...)` /
// `.identifier(...)` call returns an already-quoted SQL fragment.
// Concat into a larger SQL string is the standard codegen idiom;
// the wrapper is the sanitizer.
const SQL_BUILDER_CLASS_RE = /(?:Dialect|SqlBuilder|Quoter|Wrapper|SqlGenerator|QueryBuilder)$/;
const SQL_BUILDER_WRAPPER_CALL_RE = /\.(?:wrap|quote|escape|identifier)\s*\(/;
// ---------------------------------------------------------------------------
// Stage 14 — Java sql_injection SQL-extraction-method suppression.
// (cognium-dev #177 — Sprint 47)
// ---------------------------------------------------------------------------
//
// Methods that *return* a SQL string (`String getInsertSql(Insert)`,
// `String toSql(Expression)`, `String extractQueryString(Statement)`)
// from a typed AST/builder input are SQL *codegen*, not SQL *execution*.
// The taint engine sees the returned string flowing into a downstream
// concat, but at this site there is no statement execution.
const SQL_EXTRACTION_RETURN_RE = /^(?:String|CharSequence|Optional\s*<\s*String\s*>)$/;
const SQL_EXTRACTION_NAME_RE = /^(?:get|extract|build).*(?:[Ss]ql|[Qq]uery)|^toSql|.*Statement.*ToString$|.*Query.*String$/;
const SQL_EXTRACTION_PRIMITIVE_INPUT_RE = /^(?:String|CharSequence)$/;
// ---------------------------------------------------------------------------
// Stage 15 — Java sql_injection regex-allowlist-quoter wrapper suppression.
// (cognium-dev #191 / FP-77 — Sprint 49)
// ---------------------------------------------------------------------------
//
// Generalises Stage 13: a SQL string assembled from string literals +
// in-file helper-method calls (where the helper validates its argument
// with an inline regex allowlist + throw) AND containing a `?`
// placeholder for value binding is a parameterized query with an
// identifier-interpolation wrapper. The wrapper is the sanitizer; the
// `?` placeholder proves user values flow through bind args, not concat.
//
// Stage 13 required a `*Dialect|*SqlBuilder|*Quoter|*QueryBuilder`
// class-name suffix; FP-77 cases (utility classes like
// `SafeSqlIdentifierQuote`) don't carry that suffix. Stage 15 drops the
// class-name gate and instead inspects the helper's body for the
// regex-allowlist+throw shape that proves the parameter is validated.
const SQL_EXEC_METHODS = new Set([
    'prepareStatement', 'prepareCall',
    'execute', 'executeQuery', 'executeUpdate', 'executeLargeUpdate',
    'addBatch',
]);
const JAVA_SQL_ASSIGN_RE_TEMPLATE = '\\b(?:String|CharSequence|final\\s+String|var)\\s+SQLVAR\\b\\s*=\\s*(.+?);';
// `.replaceAll(<anything>, "<placeholder-only>")` where the replacement string
// is composed solely of bind-placeholder tokens (`?`, whitespace, commas) and
// contains at least one `?` — the named-param→`?` rewrite that parameterizes a
// query (cognium-ai#247 FP-1). Non-greedy first arg so a regex pattern with an
// internal comma (`{1,3}`) or a `.pattern()` call is spanned.
const REPLACE_ALL_TO_PLACEHOLDER_RE = /\.replaceAll\s*\([\s\S]*?,\s*"[\s,?]*\?[\s,?]*"\s*\)/;
// An explicit `text/html` content-type signal (cognium-ai#247 FP-2). A response
// builder's `.body(x)` is content-negotiated (JSON by default for @RestController
// / JAX-RS), so it is only an HTML XSS sink when the response is explicitly
// text/html. Absent this signal anywhere in the file, `body(...)` is not an HTML
// output context.
const HTML_CONTENT_TYPE_RE = /text\/html|TEXT_HTML/;
// JS/TS response writers (`res.end`, `res.send`, `res.write`,
// `c.body`) are XSS sinks because a browser renders their body as HTML. When
// the handler sets the response's own Content-Type to a non-HTML type first
// (`res.writeHead(200, {'Content-Type': 'application/json'})`,
// `res.setHeader(...)`, `res.type('json')`, `c.body(x, 200, {headers})`), the
// browser does not render the body as markup, so the write is not an XSS sink.
// A type that a browser can render as a document (HTML, XHTML, SVG, XML) keeps
// the sink; so does an unset type or one we cannot read.
const JS_RESPONSE_WRITE_METHODS = new Set(['end', 'send', 'write', 'body']);
const JS_CONTENT_TYPE_SETTERS = new Set([
    'writeHead', 'setHeader', 'setHeaders', 'set', 'header', 'append', 'type', 'contentType', 'body',
]);
// Calls on the response that leave its Content-Type alone: body writes
// (Express's `send` / `json` set a type only when none is set), status and
// cookie writes, header reads and event hooks. Any other call on the response
// after the type is set may change it (`removeHeader`, `attachment`,
// `render`, `redirect`, `format`, …).
const JS_TYPE_KEEPING_METHODS = new Set([
    'end', 'send', 'write', 'json', 'status', 'cookie', 'clearCookie', 'vary',
    'get', 'getHeader', 'getHeaders', 'getHeaderNames', 'hasHeader',
    'on', 'once', 'off', 'flushHeaders', 'setTimeout', 'cork', 'uncork',
]);
const JS_CONTENT_TYPE_KEY_RE = /^\s*['"`]content-type['"`]\s*$/i;
const JS_CONTENT_TYPE_PROP_RE = /['"`]content-type['"`]\s*:\s*([^,}\n]+)/gi;
const JS_RENDERABLE_TYPE_RE = /html|svg|xml/i;
const JS_STRING_LITERAL_RE = /^\s*(['"`])([^'"`$]*)\1\s*$/;
// A static file server picks the type from the served file's extension
// (`MIME[path.extname(file)]`, `mime.getType(file)`, `mime.lookup(file)`); the
// body is that file on disk, never request text rendered into a page. Group 1
// or 2 is the path the type is looked up for.
const JS_MIME_LOOKUP_RE = /\[\s*(?:[\w$]+\.)?extname\s*\(\s*([A-Za-z_$][\w$]*)\s*\)\s*\]|\b(?:getType|lookup|contentType)\s*\(\s*(?:(?:[\w$]+\.)?extname\s*\(\s*)?([A-Za-z_$][\w$]*)\s*(?:\)\s*)?\)/;
// What may stand around the lookup: the map or module it is read from and one
// literal fallback (`TYPES[...] || 'application/octet-stream'`).
const JS_MIME_LOOKUP_REST_RE = /^\s*(?:[A-Za-z_$][\w$.]*\s*)?(?:(?:\|\||\?\?)\s*(['"`])([^'"`$]*)\1\s*)?$/;
const JS_FILE_READ_METHODS = 'readFileSync|readFile|createReadStream';
/** Lines of the innermost function passed as an argument that holds `line`. */
function jsEnclosingCallbackRange(calls, line) {
    let best = null;
    for (const call of calls) {
        for (const arg of call.arguments) {
            const expr = arg.expression;
            if (!/^\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/.test(expr))
                continue;
            const start = call.location.line;
            const end = start + (expr.match(/\n/g)?.length ?? 0);
            if (line < start || line > end)
                continue;
            if (!best || end - start < best[1] - best[0])
                best = [start, end];
        }
    }
    return best;
}
/** The Content-Type expressions one call sets on its receiver. */
function jsContentTypeExpressions(call) {
    const args = call.arguments.map(a => a.expression);
    if (call.method_name === 'type' || call.method_name === 'contentType') {
        return args.length > 0 ? [args[0]] : [];
    }
    if (['setHeader', 'set', 'header', 'append'].includes(call.method_name) &&
        args.length >= 2 && JS_CONTENT_TYPE_KEY_RE.test(args[0])) {
        return [args[1]];
    }
    const out = [];
    for (const a of args) {
        for (const m of a.matchAll(JS_CONTENT_TYPE_PROP_RE))
            out.push(m[1].trim());
    }
    return out;
}
/**
 * True when the header object or list `expr` may set a Content-Type we cannot
 * read: a variable, a call, a spread or computed key (after any literal
 * `content-type` key, since a later key wins), or a raw header list that names
 * the type or holds a non-literal entry.
 */
function jsHeaderValueMayChangeType(expr) {
    const value = expr.trim();
    if (/^(?:\d+|(['"`])[^'"`$]*\1)$/.test(value))
        return false;
    const headers = /^new\s+Headers\s*\(([\s\S]*)\)$/.exec(value);
    if (headers)
        return headers[1].trim() !== '' && jsHeaderValueMayChangeType(headers[1]);
    if (value.startsWith('{')) {
        const keys = [...value.matchAll(/['"`]content-type['"`]\s*:/gi)];
        const tail = keys.length > 0 ? value.slice(keys[keys.length - 1].index) : value;
        return /\.\.\.|[{,]\s*\[/.test(tail);
    }
    if (value.startsWith('[')) {
        return /content-type/i.test(value) || /[[,]\s*[^'"`\s\]]/.test(value);
    }
    return true;
}
/**
 * True when the call `call` on the response may change its Content-Type to a
 * value we cannot read, or unset it: `res.writeHead(200, headers)`,
 * `res.setHeader(name, value)` with a non-literal name, `res.set(headers)`,
 * `res.setHeaders(map)`, a header object with a spread after its
 * `content-type` key, `res.removeHeader('Content-Type')`, or any method not
 * known to leave the type alone.
 */
function jsHeaderWriteMayChangeType(call) {
    const args = call.arguments.map(a => a.expression);
    switch (call.method_name) {
        case 'writeHead':
        case 'body':
            return args.slice(1).some(jsHeaderValueMayChangeType);
        case 'setHeader':
        case 'set':
        case 'header':
        case 'append':
            if (args.length >= 2)
                return !JS_STRING_LITERAL_RE.test(args[0]);
            return args.length === 1 && jsHeaderValueMayChangeType(args[0]);
        case 'setHeaders':
            return args.length > 0 && jsHeaderValueMayChangeType(args[0]);
        case 'removeHeader':
            return args.length === 0 || !JS_STRING_LITERAL_RE.test(args[0]) || JS_CONTENT_TYPE_KEY_RE.test(args[0]);
        case 'type':
        case 'contentType':
            return false;
        default:
            return !JS_TYPE_KEEPING_METHODS.has(call.method_name);
    }
}
/**
 * True when the call argument `expr` hands over the response `receiver` itself
 * (`setType(res)`, `send({ res })`), so the callee may change its type. A
 * member read (`res.locals`) or a function argument does not count.
 */
function jsArgumentPassesReceiver(expr, receiver) {
    if (/^\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/.test(expr))
        return false;
    const text = expr.replace(/'[^'\n]*'|"[^"\n]*"|`[^`]*`/g, '""');
    const name = receiver.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\w$.])${name}(?![\\w$.[]|\\?\\.)`).test(text);
}
/**
 * The receiver and method of a call. A bracket call (`res['setHeader'](…)`)
 * has no receiver in the IR and its whole callee as the method name; read it
 * as `res` / `setHeader`. A computed name (`res[m](…)`) gives method `''`,
 * which no method set holds, so it counts as a call that may change the type.
 */
function jsCallTarget(call) {
    if (call.receiver)
        return { receiver: call.receiver, method: call.method_name };
    const m = /^([A-Za-z_$][\w$.]*)\s*(?:\?\.)?\[([\s\S]*)\]$/.exec(call.method_name);
    if (!m)
        return { receiver: null, method: call.method_name };
    const lit = JS_STRING_LITERAL_RE.exec(m[2]);
    return { receiver: m[1], method: lit ? lit[2] : '' };
}
/**
 * Names that hold the same response as `receiver`: `const out = res`,
 * `res = out`, and chains of those. A call on one may change the type the
 * write sends.
 */
function jsReceiverAliases(code, receiver) {
    const aliases = new Set();
    const queue = [receiver];
    while (queue.length > 0) {
        const name = queue.pop().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const found = [
            ...code.matchAll(new RegExp(`(?<![\\w$.])([A-Za-z_$][\\w$]*)\\s*=\\s*${name}(?![\\w$.([]|\\s*\\?\\.)`, 'g')),
            ...code.matchAll(new RegExp(`(?<![\\w$.])${name}\\s*=(?!=)\\s*([A-Za-z_$][\\w$]*)(?![\\w$.([]|\\s*\\?\\.)`, 'g')),
        ];
        for (const m of found) {
            if (m[1] !== receiver && !aliases.has(m[1])) {
                aliases.add(m[1]);
                queue.push(m[1]);
            }
        }
    }
    return aliases;
}
/**
 * How a call's receiver text relates to the response `name`: `'self'` when it
 * is the response or a chain of calls on it (`res.status(200)`, which returns
 * the response), `'member'` when it is another chain rooted at it
 * (`res.locals.x`), `null` when it is not rooted at it.
 */
function jsReceiverChainKind(text, name) {
    if (text === name)
        return 'self';
    if (!text.startsWith(name) || !/^\s*(?:\??\.|\[)/.test(text.slice(name.length)))
        return null;
    let i = name.length;
    while (i < text.length) {
        const seg = /^\s*\??\.\s*[A-Za-z_$][\w$]*\s*\(/.exec(text.slice(i));
        if (!seg)
            return 'member';
        i += seg[0].length;
        for (let depth = 1; depth > 0; i++) {
            if (i >= text.length)
                return 'member';
            if (text[i] === '(')
                depth++;
            else if (text[i] === ')')
                depth--;
        }
    }
    return 'self';
}
/** `code` with string, template and comment text blanked, offsets kept. */
function jsMaskStringsAndComments(code) {
    return code.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\[\s\S]|[^`\\])*`/g, m => m.replace(/[^\n]/g, ' '));
}
/**
 * Offsets in `code` before `to` where one of `names` (the response or another
 * name for it) is used as a value after the response is declared: handed to a
 * call (`asHtml(out)`), wrapped (`{ res }`, `[res]`, `(res)`), or anything
 * other than a member access, a parameter, an assignment target or a plain
 * alias (`const out = res`). The value may reach code that changes the type.
 */
function jsReceiverEscapes(code, names, to) {
    const text = jsMaskStringsAndComments(code.slice(0, to));
    const esc = (n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const uses = [...text.matchAll(new RegExp(`(?<![\\w$.])(?:${names.map(esc).join('|')})(?![\\w$])`, 'g'))];
    // A parameter list: the `)` that closes it starts a body, arrow or return type.
    const isParameter = (at) => {
        let depth = 0;
        for (let i = at; i < text.length; i++) {
            if (text[i] === '(')
                depth++;
            else if (text[i] === ')' && --depth < 0)
                return /^\s*(?:=>|\{|:)/.test(text.slice(i + 1));
            else if (depth === 0 && /[;{}]/.test(text[i]))
                return false;
        }
        return false;
    };
    const declared = uses.filter(m => isParameter(m.index)).pop()?.index ?? -1;
    return uses
        .filter(m => m.index > declared)
        .filter(m => {
        const after = text.slice(m.index + m[0].length);
        if (/^\s*(?:\??\.|\[)|^\s*=(?!=)/.test(after))
            return false;
        const before = text.slice(0, m.index);
        return !(/(?<![=!<>])=\s*$/.test(before) && /^\s*(?:[;\n]|$)/.test(after));
    })
        .map(m => m.index);
}
/** Offset in `code` of a call's start (1-based line, 0-based column). */
function jsCallOffset(lineStarts, call) {
    return (lineStarts[call.location.line - 1] ?? 0) + call.location.column;
}
/**
 * True when the statement starting at `from` runs on every path to `to`: it
 * is a plain statement (not the body of a braceless `if` / `else` / loop, nor
 * an operand of `&&` / `||` / `?:`), and no block that holds it closes before
 * `to` (so it is not inside an `if`, an early-return branch, or a callback).
 */
function jsStatementDominates(code, from, to) {
    if (from >= to)
        return false;
    let b = from - 1;
    while (b >= 0 && !';{}\n'.includes(code[b]))
        b--;
    if (!/^\s*(?:await\s+)?$/.test(code.slice(b + 1, from)))
        return false;
    if (b >= 0 && code[b] === '\n') {
        const prev = code.slice(0, b).split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('//')).pop() ?? '';
        if (/(?:\)|\belse|\bdo|&&|\|\||[?:=,(+\-*/]|=>)$/.test(prev))
            return false;
    }
    let depth = 0;
    for (let i = from; i < to; i++) {
        const ch = code[i];
        if (ch === '\'' || ch === '"' || ch === '`') {
            for (i++; i < to && code[i] !== ch; i++)
                if (code[i] === '\\')
                    i++;
        }
        else if (ch === '/' && code[i + 1] === '/') {
            while (i < to && code[i] !== '\n')
                i++;
        }
        else if (ch === '/' && code[i + 1] === '*') {
            const end = code.indexOf('*/', i + 2);
            i = end < 0 ? to : end + 1;
        }
        else if (ch === '{') {
            depth++;
        }
        else if (ch === '}' && --depth < 0) {
            return false;
        }
    }
    return true;
}
/**
 * True when the non-literal type `expr` is a mime lookup of the file that
 * `sinkCall` writes: `MIME[path.extname(file)]`, `mime.getType(file)`, … where
 * `file` is read from disk into the body (`res.end(fs.readFileSync(file))`).
 */
function jsTypeIsServedFileMime(code, expr, setterAt, sinkCall) {
    let value = expr.trim();
    if (/^[A-Za-z_$][\w$]*$/.test(value)) {
        const name = value;
        const before = code.slice(0, setterAt);
        const decls = [...before.matchAll(new RegExp(`\\b(?:const|let|var)\\s+${name}\\s*=\\s*([^;\\n]+)`, 'g'))];
        const writes = before.match(new RegExp(`(?<![\\w$.])${name}\\s*=(?!=)`, 'g'))?.length ?? 0;
        if (decls.length !== 1 || writes !== 1)
            return false;
        value = decls[0][1].trim();
    }
    const m = JS_MIME_LOOKUP_RE.exec(value);
    if (!m)
        return false;
    const rest = JS_MIME_LOOKUP_REST_RE.exec(value.slice(0, m.index) + value.slice(m.index + m[0].length));
    if (!rest || (rest[2] !== undefined && JS_RENDERABLE_TYPE_RE.test(rest[2])))
        return false;
    const file = (m[1] ?? m[2]);
    const reads = (v) => new RegExp(`\\b(?:${JS_FILE_READ_METHODS})\\s*\\(\\s*${v}\\b`);
    return sinkCall.arguments.some(a => {
        if (reads(file).test(a.expression))
            return true;
        const body = a.expression.trim();
        if (!/^[A-Za-z_$][\w$]*$/.test(body))
            return false;
        const read = `(?:${JS_FILE_READ_METHODS})\\s*\\(\\s*${file}\\b`;
        return new RegExp(`\\b(?:const|let|var)\\s+${body}\\s*=\\s*(?:await\\s+)?[\\w$.]*${read}`).test(code) ||
            new RegExp(`\\b${read}[^;]*?\\(\\s*[\\w$]+\\s*,\\s*${body}\\s*\\)\\s*=>`).test(code) ||
            new RegExp(`\\b${read}[^;]*?function\\s*\\(\\s*[\\w$]+\\s*,\\s*${body}\\s*\\)`).test(code);
    });
}
/**
 * True when the response written by the xss sink `sinkCall` has an explicit
 * Content-Type that a browser does not render as a document. Every type set
 * on that response before the write must be non-renderable, at least one
 * must be set on every path to the write, and no call after it (on any path)
 * may change the type: a header write we cannot read, a removal, a method not
 * known to leave the type alone, a call chained on or through a member of the
 * response, or the response (or another name for it) handed on or wrapped.
 */
function jsResponseTypeIsNotRenderable(code, calls, sinkCall) {
    const receiver = sinkCall.receiver;
    if (!receiver)
        return false;
    const line = sinkCall.location.line;
    const range = jsEnclosingCallbackRange(calls, line);
    const inScope = (c) => range
        ? c.location.line >= range[0] && c.location.line <= range[1]
        : (c.in_method ?? null) === (sinkCall.in_method ?? null);
    const lineStarts = [0];
    for (let i = 0; i < code.length; i++)
        if (code[i] === '\n')
            lineStarts.push(i + 1);
    const sinkAt = jsCallOffset(lineStarts, sinkCall);
    // A helper called inside the write may set the type: `res.end(render(res))`.
    const aliases = jsReceiverAliases(code, receiver);
    if (sinkCall.arguments.some(a => [receiver, ...aliases].some(n => jsArgumentPassesReceiver(a.expression, n)))) {
        return false;
    }
    // Offsets of the last type set that runs on every path to the write, and of
    // the last call that may change the type to one we cannot read.
    let lastSetAt = -1;
    let lastChangeAt = -1;
    // The response handed on or wrapped (`asHtml(out)`, `{ res }`, `[res]`,
    // `(res)`): we cannot follow it, so it may change the type from there.
    for (const at of jsReceiverEscapes(code, [receiver, ...aliases], sinkAt)) {
        lastChangeAt = Math.max(lastChangeAt, at);
    }
    for (const setter of calls) {
        if (setter.location.line > line || !inScope(setter))
            continue;
        const setterAt = jsCallOffset(lineStarts, setter);
        if (setterAt > sinkAt)
            continue;
        const target = jsCallTarget(setter);
        let call = target.receiver === setter.receiver && target.method === setter.method_name
            ? setter
            : { ...setter, receiver: target.receiver, method_name: target.method };
        const recv = call.receiver;
        if (recv !== null && [...aliases].some(a => jsReceiverChainKind(recv, a) !== null)) {
            // Another name for the response (`const out = res`): any call on it
            // that may touch the type, a type set included, keeps the sink.
            if (!JS_TYPE_KEEPING_METHODS.has(call.method_name)) {
                lastChangeAt = Math.max(lastChangeAt, setterAt);
            }
            continue;
        }
        const kind = recv === null ? null : jsReceiverChainKind(recv, receiver);
        if (kind === 'member') {
            // A call on a member of the response (`res.locals.x.f()`): we cannot
            // tell what it touches, so unless it leaves the type alone, keep it.
            if (!JS_TYPE_KEEPING_METHODS.has(call.method_name)) {
                lastChangeAt = Math.max(lastChangeAt, setterAt);
            }
            continue;
        }
        // A call chained on the response (`res.status(200).type('html')`) acts
        // on the response itself.
        if (kind === 'self' && recv !== receiver)
            call = { ...call, receiver };
        if (call.receiver !== receiver) {
            // A helper handed the response may set its type: `setJsonType(res)`.
            if (setter.arguments.some(a => jsArgumentPassesReceiver(a.expression, receiver))) {
                lastChangeAt = Math.max(lastChangeAt, setterAt);
            }
            continue;
        }
        // The write itself, or an earlier `c.body`, which is another response.
        if (call.method_name === 'body' ? setter !== sinkCall : setter === sinkCall)
            continue;
        if (jsHeaderWriteMayChangeType(call))
            lastChangeAt = Math.max(lastChangeAt, setterAt);
        if (!JS_CONTENT_TYPE_SETTERS.has(call.method_name))
            continue;
        const types = jsContentTypeExpressions(call);
        if (types.length === 0)
            continue;
        const ok = types.every(expr => {
            const lit = JS_STRING_LITERAL_RE.exec(expr);
            if (lit)
                return !JS_RENDERABLE_TYPE_RE.test(lit[2]);
            return jsTypeIsServedFileMime(code, expr, setterAt, sinkCall);
        });
        if (!ok)
            return false;
        if (setter === sinkCall || jsStatementDominates(code, setterAt, sinkAt)) {
            lastSetAt = Math.max(lastSetAt, setterAt);
        }
    }
    return lastSetAt >= 0 && lastChangeAt < lastSetAt;
}
// skillsregistry#49 — the classless `fetch` SSRF sink (config-loader) exists for
// the global Web `fetch` API, but `method: 'fetch'` matches any `.fetch(` call —
// including SDK/ORM entity lookups like discord.js `client.channels.fetch(id)` /
// `guild.members.fetch(id)`, which take an id, not a URL, and reach no network
// requester. The Web fetch is called bare (`fetch(url)`) or on a global
// (`window`/`globalThis`/`self`/`global`); a non-global object receiver means an
// SDK method, not the SSRF-relevant global. Real HTTP-client methods
// (`axios.get`, `got`, `node-fetch` default, …) have their own class-scoped
// entries, so dropping the member-receiver form loses no modelled SSRF sink.
const FETCH_GLOBAL_RECEIVER_RE = /(?:^|[^.\w])(?:window|globalThis|self|global)\s*\.\s*fetch\s*\(/;
const FETCH_MEMBER_RECEIVER_RE = /[\w$)\]]\s*\.\s*fetch\s*\(/;
// cognium-ai#279 R-2 — `Array.prototype.find`/`filter`/… take a *function*
// predicate; a `nosql_injection` sink only makes sense when the argument is a
// query object. `user.accounts.find(a => a.providerId === x)` is an array scan,
// not a Mongo query. A function first argument (arrow or `function`) proves it
// is the Array method, mirroring the `setTimeout(fn)` "arg is a function ⇒ not a
// sink" test. Real `collection.find({ ... })` passes an object literal and is
// unaffected.
const NOSQL_ARRAY_METHODS = new Set(['find', 'filter', 'some', 'every', 'findIndex', 'findLast']);
const FUNCTION_FIRST_ARG_RE = /\.\s*(?:find|filter|some|every|findIndex|findLast)\s*\(\s*(?:async\s+)?(?:function\b|(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>)/;
// cognium-dev#1000 — `recv.find(name)` with a single bare identifier argument.
const NAMED_ARRAY_PREDICATE_RE = /([A-Za-z_$][\w$]*)\s*\.\s*(find|filter|some|every|findIndex|findLast)\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/;
/** A function declared in this file under `name` (function / const arrow / function expression). */
function isDeclaredFunctionName(name, lines) {
    const n = name.replace(/[$]/g, '\\$');
    const decls = [
        new RegExp(`\\bfunction\\s+${n}\\s*[(<]`),
        new RegExp(`\\b(?:const|let|var)\\s+${n}\\s*(?::[^=]*)?=\\s*(?:async\\s+)?(?:function\\b|\\(|[A-Za-z_$][\\w$]*\\s*=>)`),
    ];
    return lines.some(l => decls.some(re => re.test(l)));
}
/** `name` declared as an array in this file: `= [`, `: T[]`, `Array<…>`, `new Array`, `Array.from`. */
function isDeclaredArrayName(name, lines) {
    const n = name.replace(/[$]/g, '\\$');
    const re = new RegExp(`\\b${n}\\s*(?:\\??\\s*:\\s*(?:readonly\\s+)?(?:[\\w$.<>,\\s]+\\[\\]|(?:Readonly)?Array\\s*<)|(?::[^=;]*)?=\\s*(?:\\[|new\\s+Array\\b|Array\\.(?:from|of)\\b))`);
    return lines.some(l => re.test(l));
}
// cognium-ai#279 R-1 — an argument that is an object literal with an ORM
// query-builder key (`where`/`select`/`populate`/…) is a *builder*, not a raw
// query string: a value in a `{ field, value }` position binds as a parameter
// and cannot carry an operator. `adapter.findOne({ where: [...] })` /
// `repo.findMany({ where: {...} })` are the Node analogue of #247's
// PreparedStatement class. A real `db.query("SELECT … WHERE …")` has no
// `key:` colon syntax and is unaffected.
const ORM_BUILDER_KEY_RE = /[{,]\s*(?:where|select|populate|include|orderBy|relations|attributes)\s*:/;
// cognium-ai#279 R-3 — SSRF requires a server-side requester; a `fetch`/`axios`
// call in a browser-rendered client component cannot be SSRF (the browser makes
// the request, subject to CORS, not the server). Suppress `ssrf` ONLY when all
// three hold, so real server-side fetches are never touched:
//   (a) the file is a component extension (.jsx/.tsx/.vue/.svelte), AND
//   (b) it carries a positive CLIENT signal (`"use client"`, React hooks,
//       browser globals, JSX event handlers), AND
//   (c) it carries NO server signal (`"use server"`, next/server, SSR data
//       hooks, API-route handler, Node server imports).
// A Next.js Server Component or API route doing `fetch(userUrl)` has no client
// signal (and usually a server one), so it keeps firing — zero false negatives.
const BROWSER_COMPONENT_EXT_RE = /\.(?:jsx|tsx|vue|svelte)$/;
const CLIENT_SIGNAL_RE = /["']use client["']|\buse(?:State|Effect|Ref|Callback|Memo|Context|Reducer|LayoutEffect)\s*\(|\b(?:window|document|localStorage|sessionStorage|navigator)\s*\.|\son(?:Click|Change|Submit|Input|KeyDown|KeyUp|MouseOver|Focus|Blur)\s*=/;
const SERVER_SIGNAL_RE = /["']use server["']|\b(?:getServerSideProps|getStaticProps|getStaticPaths)\b|from\s+["']next\/server["']|\bNext(?:Api)?(?:Request|Response)\b|from\s+["'](?:node:)?(?:fs|child_process|http|https|net|dns|dgram)["']|\bexport\s+(?:default\s+)?(?:async\s+)?function\s+handler\s*\(/;
// cognium-ai#279 R-6 — a template-literal URL whose host is a fixed literal
// (`https://api.github.com/${path}`) is not SSRF: only the path is
// interpolated, the destination host is not attacker-controlled. Matches a
// backtick + scheme + a literal host run (no `${` before the first `/`).
const FIXED_HOST_TEMPLATE_RE = /`https?:\/\/[^/${}\s`]+[/`]/;
/** A bash URL word whose scheme and host are literal and closed by `/` (#495). */
const BASH_FIXED_HOST_URL_RE = /^(?:https?|ftp):\/\/[A-Za-z0-9.-]+(?::\d+)?\//;
/** Rust `format!("https://host/{}", path)` — literal origin, path-only interpolation (#922). */
const RUST_FIXED_HOST_FORMAT_RE = /format!\(\s*"https?:\/\/[^"{}]+\/\{\}"/;
function rustSsrfRequestUsesFixedHostFormat(code, sinkLine) {
    const lines = code.split('\n');
    const sinkText = lines[sinkLine - 1] ?? '';
    const argMatch = sinkText.match(/(?:reqwest::)?get\s*\(\s*&?(\w+)/);
    if (!argMatch)
        return false;
    const varName = argMatch[1];
    const assignRe = new RegExp(`\\blet\\s+${escapeRegex(varName)}\\s*=\\s*format!`);
    for (let i = sinkLine - 2; i >= Math.max(0, sinkLine - 20); i--) {
        const line = lines[i] ?? '';
        if (!assignRe.test(line))
            continue;
        if (RUST_FIXED_HOST_FORMAT_RE.test(line))
            return true;
        if (rustFormatLeadsWithFixedHostConst(code, line))
            return true;
    }
    return false;
}
/**
 * `format!("{}/path/{}", BASE, x)` where `BASE` is a file-level
 * `const`/`static` string holding a literal origin (cognium-dev#922).
 * The origin is fixed when the const is `scheme://host[:port]` and the
 * format string continues with `/` right after the first `{}` (or the
 * const itself already ends in a path), so the remaining slots can only
 * reach path segments of that host.
 */
const RUST_FORMAT_CONST_LEAD_RE = /format!\(\s*"\{\}([^"]*)"\s*,\s*([A-Z_][A-Z0-9_]*)\s*[,)]/;
const RUST_ORIGIN_RE = /^https?:\/\/[A-Za-z0-9.-]+(?::\d+)?(\/[^"]*)?$/;
function rustFormatLeadsWithFixedHostConst(code, line) {
    const m = line.match(RUST_FORMAT_CONST_LEAD_RE);
    if (!m)
        return false;
    const rest = m[1] ?? '';
    const constName = m[2] ?? '';
    const declRe = new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:const|static)\\s+${escapeRegex(constName)}\\s*:\\s*&(?:'static\\s+)?str\\s*=\\s*"([^"\\\\]*)"\\s*;`, 'm');
    const decl = code.match(declRe);
    if (!decl)
        return false;
    const origin = RUST_ORIGIN_RE.exec(decl[1] ?? '');
    if (!origin)
        return false;
    // `"http://host"` + `"{}{}"` could still be extended into another host
    // (`.evil.example`); require the path separator to be fixed too.
    return rest.startsWith('/') || origin[1] !== undefined;
}
/**
 * True when the string literal that ended at `end` is the WHOLE initializer:
 * the next code token is `;`, `,`, end of input, or (ASI) a token on a later
 * line that cannot continue the expression. A same-line operator (`+`, `.`,
 * `||` …) or a next-line `+` / `.` / `(` / `[` / template continuation means
 * the literal is only the start of a larger expression, so it is not a
 * constant. An optional TS `as const` / `as string` suffix is skipped (it may
 * sit on the next line).
 * (cognium-dev#680, #681)
 */
function literalEndsInitializer(code, end) {
    let i = end;
    let crossedNewline = false;
    const asConst = /^\s+as\s+(?:const|string)\b/.exec(code.slice(i, i + 64));
    if (asConst) {
        i += asConst[0].length;
        crossedNewline = asConst[0].includes('\n');
    }
    for (;;) {
        while (i < code.length && /\s/.test(code[i])) {
            if (code[i] === '\n')
                crossedNewline = true;
            i++;
        }
        if (code.startsWith('//', i)) {
            const nl = code.indexOf('\n', i);
            i = nl === -1 ? code.length : nl;
        }
        else if (code.startsWith('/*', i)) {
            const close = code.indexOf('*/', i + 2);
            if (close === -1)
                return false;
            if (code.slice(i, close).includes('\n'))
                crossedNewline = true;
            i = close + 2;
        }
        else
            break;
    }
    if (i >= code.length)
        return true;
    const c = code[i];
    if (c === ';' || c === ',')
        return true;
    // ASI: a following line that begins a new statement terminates the initializer.
    // A line that starts with `as` / `satisfies` / `in` / `instanceof` continues it.
    if (/^(?:as|satisfies|in|instanceof)(?![\w$])/.test(code.slice(i, i + 12)))
        return false;
    return crossedNewline && !/[-+*/%.?:|&<>=!~^(\[`]/.test(c);
}
/** Decode `\xNN` / `\uNNNN` / `\u{…}` JS string escapes; other escapes are kept verbatim. */
function decodeJsHexEscapes(value) {
    return value.replace(/\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|u\{([0-9a-fA-F]{1,6})\}|[\s\S])/g, (m, x, u4, ub) => {
        const hex = x ?? u4 ?? ub;
        if (hex === undefined)
            return m;
        const cp = parseInt(hex, 16);
        return cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    });
}
/**
 * The value of `name` when it is bound exactly once in the file, by `const`,
 * to a plain string literal (no interpolation) that is the whole initializer,
 * and has no other `let` / `var` / `function` binding; otherwise null.
 * (cognium-dev#681)
 */
function constStringLiteralValue(code, name) {
    const esc = name.replace(/\$/g, '\\$');
    const decl = new RegExp(`(?:^|[^\\w$.])const\\s+${esc}\\s*(?::\\s*string\\s*)?=\\s*(?:'((?:\\\\.|[^'\\\\\\n])*)'|"((?:\\\\.|[^"\\\\\\n])*)"|\`([^\`$\\\\]*)\`)`, 'g');
    const decls = [...code.matchAll(decl)];
    if (decls.length !== 1)
        return null;
    if (!literalEndsInitializer(code, decls[0].index + decls[0][0].length))
        return null;
    const anyBinding = new RegExp(`(?:^|[^\\w$.])(?:const|let|var|function)\\s+${esc}\\b`, 'g');
    if ([...code.matchAll(anyBinding)].length !== 1)
        return null;
    return decodeJsHexEscapes(decls[0][1] ?? decls[0][2] ?? decls[0][3] ?? '');
}
/**
 * The body of the template literal that is the first argument of the
 * `new RegExp(` on `line` (1-indexed), or null. The literal may start on a
 * following line, after whitespace or comments, as a formatter wraps a long
 * constructor call; the `new RegExp(` itself must be on the sink line.
 * (cognium-dev#717)
 */
function regExpTemplateArgument(code, lines, line) {
    const text = lines[line - 1] ?? '';
    let offset = 0;
    for (let i = 0; i < line - 1; i++)
        offset += lines[i].length + 1;
    const argument = /^(?:\s|\/\/[^\n]*(?:\n|$)|\/\*(?:[^*]|\*(?!\/))*\*\/)*`((?:\\.|[^`\\])*)`(?=\s*[,)])/;
    for (const start of text.matchAll(/new\s+RegExp\s*\(/g)) {
        // The literal must be the whole first argument: `` `…` + text `` is not constant.
        const m = argument.exec(code.slice(offset + start.index + start[0].length));
        if (m)
            return m[1];
    }
    return null;
}
/** A group that holds an unbounded quantifier and is itself quantified: `(a+)+`, `(x*)*`, `(\w{2,})+`, `(a+){2,}`. */
const NESTED_QUANTIFIER_RE = /\([^()]*(?:[+*]|\{\d+,\d*\})[^()]*\)\s*[+*{]/;
/** Named helpers that escape regex metacharacters before `new RegExp` (cognium-dev#1145). */
const JS_REGEXP_ESCAPE_CALL_RE = /^escape(?:RegExp|Re|Regex)\s*\(\s*[A-Za-z_$][\w$]*\s*\)$/;
function jsRegexpFirstArgument(text) {
    const start = text.search(/new\s+RegExp\s*\(/);
    if (start < 0)
        return null;
    const open = text.indexOf('(', start);
    if (open < 0)
        return null;
    let depth = 0;
    const argStart = open + 1;
    for (let i = open; i < text.length; i++) {
        const c = text[i];
        if (c === '(')
            depth++;
        else if (c === ')') {
            depth--;
            if (depth === 0)
                return text.slice(argStart, i).trim();
        }
    }
    return null;
}
/**
 * True when the `new RegExp(` on `sinkLine` builds its pattern only from string
 * literals plus `escapeRegExp`-style calls — the interpolated part cannot carry
 * regex structure, so ReDoS from a tainted subject alone does not apply.
 */
function jsRegexpPatternOnlyViaEscapeHelper(code, lines, sinkLine) {
    const text = lines[sinkLine - 1] ?? '';
    if (!/new\s+RegExp\s*\(/.test(text))
        return false;
    const tpl = regExpTemplateArgument(code, lines, sinkLine);
    if (tpl !== null) {
        let sawInterpolation = false;
        for (const m of tpl.matchAll(/\$\{([^}]*)\}/g)) {
            sawInterpolation = true;
            if (!JS_REGEXP_ESCAPE_CALL_RE.test(m[1].trim()))
                return false;
        }
        return sawInterpolation;
    }
    const arg = jsRegexpFirstArgument(text);
    if (!arg)
        return false;
    if (!/escape(?:RegExp|Re|Regex)\s*\(/.test(arg))
        return false;
    const segments = arg.split(/\s*\+\s*/);
    let sawEscape = false;
    for (const seg of segments) {
        const s = seg.trim();
        if (/^(['"`])(?:\\.|(?!\1)[^\\])*\1$/.test(s))
            continue;
        if (JS_REGEXP_ESCAPE_CALL_RE.test(s)) {
            sawEscape = true;
            continue;
        }
        return false;
    }
    return sawEscape;
}
/** A template literal that starts with `${IDENT}/` (cognium-dev#680). */
const CONST_BASE_TEMPLATE_RE = /`\$\{\s*([A-Za-z_$][\w$]*)\s*\}\//g;
/**
 * True when `name` is bound exactly once in the file, by `const`, to a string
 * literal http(s) origin with a literal host, and is never reassigned.
 */
function isConstLiteralOrigin(code, name) {
    const esc = name.replace(/\$/g, '\\$');
    const decl = new RegExp(`(?:^|[^\\w$.])(const|let|var)\\s+${esc}\\s*(?::\\s*string\\s*)?=\\s*(['"\`])(https?://[^/'"\`\\s$]+(?:/[^'"\`$]*)?)\\2`, 'gm');
    const decls = [...code.matchAll(decl)];
    if (decls.length !== 1 || decls[0][1] !== 'const')
        return false;
    if (!literalEndsInitializer(code, decls[0].index + decls[0][0].length))
        return false;
    const anyBinding = new RegExp(`(?:^|[^\\w$.])(?:const|let|var)\\s+${esc}\\b`, 'g');
    if ([...code.matchAll(anyBinding)].length !== 1)
        return false;
    const reassign = new RegExp(`(?:^|[^\\w$.])${esc}\\s*(?:[-+]?=)(?!=)`, 'g');
    const rest = code.slice(0, decls[0].index) + code.slice(decls[0].index + decls[0][0].length);
    return !reassign.test(rest);
}
/**
 * Returns the 1-indexed line numbers that a Java `if (x.contains("..")) throw/
 * return` reject-guard makes path-traversal-safe (cognium-dev#269). A line is
 * guard-covered when it references a variable that was reject-guarded above,
 * following one-hop derivations (`f = new File(BASE, x)`, `p = BASE + x`) — the
 * traversal token cannot appear in a value derived only from the guarded name.
 * Reject polarity only (`contains("..")` with a throwing/returning body).
 */
function javaTraversalRejectGuardedLines(code) {
    const covered = new Set();
    const lines = code.split('\n');
    const guardOpen = /\bif\s*\(\s*([A-Za-z_]\w*)\s*\.\s*contains\s*\(\s*"[^"]*\.\.[^"]*"\s*\)/;
    const terminatorRe = /\b(throw|return)\b/;
    const assignRe = /^\s*(?:[A-Za-z_][\w.<>[\]]*\s+)?([A-Za-z_]\w*)\s*=(?!=)\s*(.*)$/;
    for (let i = 0; i < lines.length; i++) {
        const m = guardOpen.exec(lines[i]);
        if (!m)
            continue;
        let hasTerminator = terminatorRe.test(lines[i]);
        if (!hasTerminator) {
            for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
                if (terminatorRe.test(lines[j])) {
                    hasTerminator = true;
                    break;
                }
                if (lines[j].includes('}'))
                    break;
            }
        }
        if (!hasTerminator)
            continue;
        const guarded = new Set([m[1]]);
        const mentionsGuarded = (text) => {
            for (const name of guarded)
                if (new RegExp(`\\b${name}\\b`).test(text))
                    return true;
            return false;
        };
        for (let l = i + 1; l < lines.length; l++) {
            const lineText = lines[l];
            const assign = assignRe.exec(lineText);
            if (assign) {
                if (mentionsGuarded(assign[2]))
                    guarded.add(assign[1]);
                else if (assign[1] !== m[1])
                    guarded.delete(assign[1]);
            }
            if (mentionsGuarded(lineText))
                covered.add(l + 1);
        }
    }
    return covered;
}
// skillsregistry#49b — a fetch/HTTP call whose URL is constrained by an anchored
// host allow-list is not arbitrary-URL SSRF. Recognise reject-guards
// (throw/return) that pin the tainted URL to a fixed host set:
//   if (!/^https:\/\/(www\.)?host\.com\//.test(url)) throw ...
//   if (!url.startsWith("https://api.github.com/")) return ...
// The guard must name the scheme AND contain a literal domain label (a
// letter-led run followed by a dot) — a bare `^https?:\/\/` with no host does
// not constrain the destination and is deliberately NOT credited.
/** True if a regex source (from `/…/.test(url)`) pins the host to a literal domain. */
function isAnchoredHostAllowlistRegex(src) {
    if (!src.startsWith('^'))
        return false; // must be anchored
    if (!/https?/i.test(src))
        return false; // must name the scheme
    return /[A-Za-z][A-Za-z0-9-]+\\?\./.test(src); // literal host label + (escaped) dot
}
/** True if a `startsWith` prefix pins scheme + a literal host (implicitly anchored). */
function isSchemeHostPrefix(prefix) {
    if (!/^https?:\/\//i.test(prefix))
        return false;
    const afterScheme = prefix.replace(/^https?:\/\//i, '');
    return /[A-Za-z][A-Za-z0-9-]*\./.test(afterScheme); // has a host label + dot
}
/**
 * Returns the 1-indexed line numbers made SSRF-safe by an anchored host
 * allow-list reject-guard (skillsregistry#49b). Mirrors the Java traversal
 * reject-guard: a line is covered when it references a variable that was
 * host-guarded above (following one-hop derivations), and the guard has a
 * throwing/returning body (reject polarity — the safe path is everything below).
 */
/** Names bound to the in-process supertest helper (`require('supertest')` / default import). */
function jsSupertestRequestBindingNames(code) {
    const names = new Set();
    for (const line of code.split('\n')) {
        let m = line.match(/\b(?:const|let|var)\s+(\w+)\s*=\s*require\s*\(\s*['"]supertest['"]\s*\)/);
        if (m)
            names.add(m[1]);
        m = line.match(/\bimport\s+(\w+)\s+from\s+['"]supertest['"]/);
        if (m)
            names.add(m[1]);
        m = line.match(/\bimport\s+\*\s+as\s+(\w+)\s+from\s+['"]supertest['"]/);
        if (m)
            names.add(m[1]);
        m = line.match(/\bimport\s+(\w+)\s*,\s*\{[^}]*\}\s*from\s+['"]supertest['"]/);
        if (m)
            names.add(m[1]);
    }
    return names;
}
/**
 * Stage 15f1 (#1332) — true for `/^…$/` regex literals whose body is a finite
 * allowlist: explicit anchors, no unescaped `.` wildcard. Alternation inside
 * the anchored body is allowed (BenchProctor express_ts safe cmdi/xpathi shapes).
 */
function isJsAnchoredFiniteAllowlistRegexBody(src) {
    if (!src.startsWith('^') || !src.endsWith('$'))
        return false;
    const inner = src.slice(1, -1);
    if (inner === '')
        return false;
    const stripped = inner.replace(/\[(?:[^\]\\]|\\.)*\]/g, '');
    const cleaned = stripped.replace(/\\./g, '');
    return !cleaned.includes('.');
}
/**
 * Returns 1-indexed lines whose sinks are covered by a reject-guard that
 * returns or throws, then uses `var` (or a one-hop assignment from it) below.
 * Mirrors `jsSsrfHostGuardedLines`. Recognised guard shapes:
 * - `if (!/^allowlist$/.test(var)) { … return|throw; … }`
 * - `if (!["a", "b"].includes(var)) { … return|throw; … }` — a literal
 *   string-array allowlist (exact membership).
 * - `const p = z.string().regex(/^allowlist$/).safeParse(var);` followed by
 *   `if (!p.success) { … return|throw; … }`; `p.data` then carries the
 *   guarded value.
 */
function jsAnchoredAllowlistRejectGuardedLines(code) {
    const covered = new Set();
    const lines = code.split('\n');
    const rejectRegexTest = /\bif\s*\(\s*!\s*\/((?:[^/\\]|\\.)*)\/[a-z]*\s*\.\s*test\s*\(\s*(?:String\s*\(\s*)?([A-Za-z_$][\w$]*)(?:\s*\))?\s*\)\s*\)/;
    const terminatorRe = /\b(throw|return)\b/;
    const assignRe = /^\s*(?:const|let|var\s+)?\s*([A-Za-z_$][\w$]*)\s*=(?!=)\s*(.*)$/;
    // `if (!["a", "b"].includes(var))` — literal string elements only.
    const rejectArrayIncludes = /\bif\s*\(\s*!\s*\[\s*(?:"[^"\\]*"|'[^'\\]*')(?:\s*,\s*(?:"[^"\\]*"|'[^'\\]*'))*\s*(?:,\s*)?\]\s*\.\s*includes\s*\(\s*(?:String\s*\(\s*)?([A-Za-z_$][\w$]*)(?:\s*\))?\s*\)\s*\)/;
    // `const p = z.string().regex(/^…$/).safeParse(var)` — the zod chain may
    // only add length / trim refinements around the anchored regex.
    const zodRefine = String.raw `(?:\s*\.\s*(?:min|max|length|trim|nonempty)\s*\([^()]*\))*`;
    const zodRegexSafeParse = new RegExp(String.raw `^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:[A-Za-z_$][\w$]*\s*\.\s*)*z\s*\.\s*string\s*\(\s*\)` +
        zodRefine +
        String.raw `\s*\.\s*regex\s*\(\s*\/((?:[^/\\]|\\.)*)\/[a-z]*\s*\)` +
        zodRefine +
        String.raw `\s*\.\s*safeParse\s*\(\s*(?:String\s*\(\s*)?([A-Za-z_$][\w$]*)(?:\s*\))?\s*\)\s*(?:;\s*)?$`);
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? '';
        let guardedVar;
        let guardLine = i;
        const extraGuarded = [];
        const rm = rejectRegexTest.exec(line);
        if (rm && isJsAnchoredFiniteAllowlistRegexBody(rm[1] ?? '')) {
            guardedVar = rm[2];
        }
        else {
            const am = rejectArrayIncludes.exec(line);
            if (am) {
                guardedVar = am[1];
            }
            else {
                const zm = zodRegexSafeParse.exec(line);
                if (!zm || !isJsAnchoredFiniteAllowlistRegexBody(zm[2] ?? ''))
                    continue;
                const parsed = zm[1];
                // The reject check on `parsed.success` must follow within a few lines.
                const successCheck = new RegExp(String.raw `\bif\s*\(\s*!\s*${escapeReSf(parsed)}\s*\.\s*success\s*\)`);
                let found = -1;
                for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
                    if (successCheck.test(lines[j] ?? '')) {
                        found = j;
                        break;
                    }
                }
                if (found < 0)
                    continue;
                guardedVar = zm[3];
                guardLine = found;
                extraGuarded.push(parsed);
            }
        }
        if (!guardedVar)
            continue;
        let hasTerminator = terminatorRe.test(lines[guardLine] ?? '');
        if (!hasTerminator) {
            for (let j = guardLine + 1; j < Math.min(lines.length, guardLine + 6); j++) {
                const ln = lines[j] ?? '';
                if (terminatorRe.test(ln)) {
                    hasTerminator = true;
                    break;
                }
                // Closing brace of the guard `if` — not `});` inside the block body.
                if (/^\s*}\s*$/.test(ln) || /^\s*}\s*else\b/.test(ln))
                    break;
            }
        }
        if (!hasTerminator)
            continue;
        const guarded = new Set([guardedVar, ...extraGuarded]);
        const mentionsGuarded = (text) => {
            for (const name of guarded)
                if (new RegExp(`\\b${name}\\b`).test(text))
                    return true;
            return false;
        };
        for (let p = 0; p <= guardLine; p++) {
            const pre = assignRe.exec(lines[p] ?? '');
            if (pre && mentionsGuarded(pre[2]))
                guarded.add(pre[1]);
        }
        for (let l = guardLine + 1; l < lines.length; l++) {
            const lineText = lines[l] ?? '';
            const assign = assignRe.exec(lineText);
            if (assign) {
                if (mentionsGuarded(assign[2]))
                    guarded.add(assign[1]);
                else if (assign[1] !== guardedVar)
                    guarded.delete(assign[1]);
            }
            if (mentionsGuarded(lineText))
                covered.add(l + 1);
        }
    }
    return covered;
}
/**
 * Stage 19b (#1347) — Python: `if not re.fullmatch(<allowlist>, var): return`
 * before subprocess / exec-shaped sinks. Covers interop IL-77 safe mirrors
 * where a numeric allowlist rejects attacker input before crossing to node.
 */
function pythonFullmatchRejectGuardedLines(code) {
    const covered = new Set();
    const lines = code.split('\n');
    const rejectFullmatch = /\bif\s+not\s+re\s*\.\s*(?:fullmatch|match)\s*\(\s*r["']((?:[^"'\\]|\\.)*)["']\s*,\s*([A-Za-z_]\w*)\s*\)/;
    const terminatorRe = /\b(throw|return)\b/;
    const assignRe = /^\s*([A-Za-z_]\w*)\s*=(?!=)\s*(.*)$/;
    for (let i = 0; i < lines.length; i++) {
        const rm = rejectFullmatch.exec(lines[i] ?? '');
        if (!rm || !isImplicitlyAnchoredAllowlistRegex(rm[1] ?? ''))
            continue;
        const guardedVar = rm[2];
        if (!guardedVar)
            continue;
        let hasTerminator = terminatorRe.test(lines[i] ?? '');
        if (!hasTerminator) {
            for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
                const ln = lines[j] ?? '';
                if (terminatorRe.test(ln)) {
                    hasTerminator = true;
                    break;
                }
                if (/^\s*elif\b/.test(ln) || /^\s*else\s*:/.test(ln))
                    break;
                if (ln.trim() !== '' && !/^\s+/.test(ln))
                    break;
            }
        }
        if (!hasTerminator)
            continue;
        const guarded = new Set([guardedVar]);
        const mentionsGuarded = (text) => {
            for (const name of guarded) {
                if (new RegExp(`\\b${escapeRegex(name)}\\b`).test(text))
                    return true;
            }
            return false;
        };
        for (let p = 0; p <= i; p++) {
            const pre = assignRe.exec(lines[p] ?? '');
            if (pre && mentionsGuarded(pre[2]))
                guarded.add(pre[1]);
        }
        for (let l = i + 1; l < lines.length; l++) {
            const lineText = lines[l] ?? '';
            const assign = assignRe.exec(lineText);
            if (assign) {
                if (mentionsGuarded(assign[2]))
                    guarded.add(assign[1]);
                else if (assign[1] !== guardedVar)
                    guarded.delete(assign[1]);
            }
            if (mentionsGuarded(lineText))
                covered.add(l + 1);
        }
    }
    return covered;
}
function jsSsrfHostGuardedLines(code) {
    const covered = new Set();
    const lines = code.split('\n');
    // `if ( ! /regex/flags .test( VAR ) )`
    const rejectRegexTest = /\bif\s*\(\s*!\s*\/((?:[^/\\]|\\.)*)\/[a-z]*\s*\.\s*test\s*\(\s*([A-Za-z_]\w*)\s*\)/;
    // `if ( ! VAR.startsWith( "prefix" ) )`
    const rejectStartsWith = /\bif\s*\(\s*!\s*([A-Za-z_]\w*)\s*\.\s*startsWith\s*\(\s*["'`]([^"'`]+)["'`]/;
    const terminatorRe = /\b(throw|return)\b/;
    const assignRe = /^\s*(?:const|let|var\s+)?\s*([A-Za-z_]\w*)\s*=(?!=)\s*(.*)$/;
    for (let i = 0; i < lines.length; i++) {
        let guardedVar = null;
        const rm = rejectRegexTest.exec(lines[i]);
        if (rm && isAnchoredHostAllowlistRegex(rm[1]))
            guardedVar = rm[2];
        if (!guardedVar) {
            const sm = rejectStartsWith.exec(lines[i]);
            if (sm && isSchemeHostPrefix(sm[2]))
                guardedVar = sm[1];
        }
        if (!guardedVar)
            continue;
        let hasTerminator = terminatorRe.test(lines[i]);
        if (!hasTerminator) {
            for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
                if (terminatorRe.test(lines[j])) {
                    hasTerminator = true;
                    break;
                }
                if (lines[j].includes('}'))
                    break;
            }
        }
        if (!hasTerminator)
            continue;
        const guarded = new Set([guardedVar]);
        const mentionsGuarded = (text) => {
            for (const name of guarded)
                if (new RegExp(`\\b${name}\\b`).test(text))
                    return true;
            return false;
        };
        for (let l = i + 1; l < lines.length; l++) {
            const lineText = lines[l];
            const assign = assignRe.exec(lineText);
            if (assign) {
                if (mentionsGuarded(assign[2]))
                    guarded.add(assign[1]);
                else if (assign[1] !== guardedVar)
                    guarded.delete(assign[1]);
            }
            if (mentionsGuarded(lineText))
                covered.add(l + 1);
        }
    }
    return covered;
}
/**
 * True when a libxmljs `parseXml` / `parseXmlString` call at `sinkLine` has
 * disabled external entities: `noent: false`, an inline options object without
 * `noent: true`, or a two-argument call whose inline options omit `noent: true`.
 * Single-argument calls and dynamic options (`parseXml(buf, opts)`) → false
 * (unknown entity resolution; keep the sink — flow-combo c02 / #1244).
 * (cognium-dev#1222)
 */
function jsLibxmljsNoentDisablesXxe(code, sinkLine) {
    const lines = code.split('\n');
    const start = Math.max(0, sinkLine - 2);
    const end = Math.min(lines.length, sinkLine + 4);
    const window = lines.slice(start, end).join('\n');
    if (!/\blibxml(?:js)?\s*\.\s*parseXml(?:String)?\s*\(/.test(window))
        return false;
    if (/\bnoent\s*:\s*true\b/.test(window))
        return false;
    const callIdx = window.search(/\bparseXml(?:String)?\s*\(/);
    if (callIdx < 0)
        return false;
    const afterCall = window.slice(callIdx);
    const openParen = afterCall.indexOf('(');
    if (openParen < 0)
        return false;
    let depth = 0;
    let closeIdx = -1;
    for (let i = openParen; i < afterCall.length; i++) {
        const ch = afterCall[i];
        if (ch === '(')
            depth++;
        else if (ch === ')') {
            depth--;
            if (depth === 0) {
                closeIdx = i;
                break;
            }
        }
    }
    if (closeIdx < 0)
        return false;
    const inner = afterCall.slice(openParen + 1, closeIdx);
    const commaIdx = inner.indexOf(',');
    if (commaIdx < 0)
        return false;
    const secondArg = inner.slice(commaIdx + 1).trim();
    if (/^[A-Za-z_$][\w$]*$/.test(secondArg))
        return false;
    return secondArg.startsWith('{');
}
/**
 * Is this `plugin_param` source a map read that provably yields `null` or a
 * string literal — a key that was never written, or any key of a literal-only
 * map (#584) — on a map whose entire contents we can see? (cognium-dev#328
 * prerequisite.)
 *
 * Sound only when the map's provenance is fully known, so all three hold:
 *
 *  (a) the receiver is constructed locally — `new HashMap<…>()` and friends. A
 *      map arriving as a parameter, field or return value may already hold
 *      anything, which is the case the `plugin_param` registration exists for,
 *      so it keeps its source.
 *  (b) the receiver never escapes — it is not passed as an argument to any
 *      call. `helper(m)` could `put` into it out of sight, so once it escapes
 *      the contents are no longer knowable from this file.
 *  (c) the read key is a string literal. A matching `put` of that literal no
 *      longer keeps the source automatically: when every put value is itself a
 *      string literal (`isLiteralOnlyLocalMap`), the read is still dropped as
 *      non-tainted (#584). This gate only removes reads that provably yield
 *      `null` or a literal-only local map, never reads whose value is uncertain.
 *
 * Deliberately narrow: `plugin_param` only, literal keys only, and any
 * uncertainty leaves the source untouched. Non-literal keys (`m.get(k)`) are
 * out of scope because the key is unknown, not because it is safe.
 */
function isUnwrittenLocalMapKeyRead(code, source) {
    if (source.type !== 'plugin_param')
        return false;
    const lines = code.split('\n');
    const lineText = lines[source.line - 1] ?? '';
    return (isUnwrittenLocalMapKeyReadJava(lines, lineText) ||
        isUnwrittenLocalMapKeyReadJsMap(lines, lineText));
}
/** Java `HashMap` / `TreeMap` literal-key reads (#584). */
function isUnwrittenLocalMapKeyReadJava(lines, lineText) {
    // (c1) the read itself: `<recv>.get("<key>")`
    const read = /\b([A-Za-z_]\w*)\s*\.\s*get\s*\(\s*"([^"]*)"\s*\)/.exec(lineText);
    if (!read)
        return false;
    const [, recv, key] = read;
    // (a) locally constructed map
    const ctorRe = new RegExp(
    // `new HashMap<>()` or the qualified `new java.util.HashMap<>()` (OWASP
    // BenchmarkJava writes the qualified form throughout).
    `\\b${recv}\\s*=\\s*new\\s+(?:java\\.util\\.(?:concurrent\\.)?)?(?:Hash|Tree|LinkedHash|ConcurrentHash|Concurrent|Identity|Weak)?Map\\s*(?:<[^>]*>)?\\s*\\(`);
    if (!lines.some(l => ctorRe.test(l)))
        return false;
    if (!localMapReceiverDoesNotEscape(lines, recv))
        return false;
    // (c2) was this literal key ever written? If so, drop when that key's puts are
    // all literals (#584 key-shuffle), even if another key holds tainted data.
    const putRe = new RegExp(`\\b${recv}\\s*\\.\\s*put\\s*\\(\\s*"${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`);
    if (lines.some(l => putRe.test(l)))
        return isLiteralOnlyLocalMapKey(lines, recv, key);
    return true;
}
/** TS/JS `new Map()` literal-key reads (#985 S2, port of #584). */
function isUnwrittenLocalMapKeyReadJsMap(lines, lineText) {
    const readLocal = /\b([A-Za-z_]\w*)\s*\.\s*get\s*\(\s*(['"])([^'"]*)\2\s*\)/.exec(lineText);
    const readThis = /\bthis\s*\.\s*([A-Za-z_]\w*)\s*\.\s*get\s*\(\s*(['"])([^'"]*)\2\s*\)/.exec(lineText);
    const read = readLocal ?? readThis;
    if (!read)
        return false;
    const recv = readLocal ? readLocal[1] : readThis[1];
    const quote = readLocal ? readLocal[2] : readThis[2];
    const key = readLocal ? readLocal[3] : readThis[3];
    const ctorRe = new RegExp(`(?:\\b${recv}\\s*=\\s*new\\s+Map\\s*(?:<[^>]*>)?\\s*\\(|\\bthis\\.${recv}\\s*=\\s*new\\s+Map\\s*(?:<[^>]*>)?\\s*\\(|\\b(?:private|readonly|public|protected)?\\s*\\w+\\s+${recv}\\s*(?:=|:)\\s*new\\s+Map\\s*(?:<[^>]*>)?\\s*\\()`);
    if (!lines.some(l => ctorRe.test(l)))
        return false;
    if (!localMapReceiverDoesNotEscape(lines, recv))
        return false;
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const setRe = new RegExp(`(?:\\b${recv}|\\bthis\\.${recv})\\s*\\.\\s*set\\s*\\(\\s*${quote}${escapedKey}${quote}`);
    if (lines.some(l => setRe.test(l)))
        return isLiteralOnlyLocalMapKeyJs(lines, recv, key, quote);
    return true;
}
function localMapReceiverDoesNotEscape(lines, recv) {
    // (b) no escape: the receiver must not appear inside any call's arguments.
    //     `m.put(...)` / `m.get(...)` are receiver positions, not arguments.
    const escapeRe = new RegExp(`\\w\\s*\\([^)]*(?<![\\w.])${recv}(?![\\w.])[^)]*\\)`);
    for (const l of lines) {
        if (!escapeRe.test(l))
            continue;
        // Allow the map's own keyed calls on this line.
        const stripped = l.replace(new RegExp(`\\b(?:this\\.)?${recv}\\s*\\.\\s*\\w+\\s*\\(`, 'g'), 'X(');
        if (escapeRe.test(stripped))
            return false;
    }
    return true;
}
/**
 * cognium-dev#584 (slice) — the map's whole contents are string literals.
 *
 * Every mutation of `recv` in the file is a `put(<key>, "<string literal>")`:
 * no `put` of a non-literal value under any key (so no key-shuffle can place a
 * tainted value under the key being read), and no bulk or computing mutator
 * (`putAll`, `putIfAbsent`, `compute*`, `merge`, `replace*`) that could store
 * a value out of sight. Combined with (a) local construction and (b) no escape
 * in the caller, a read of such a map yields a literal and is not a source.
 */
/** Every `put` of `key` on `recv` stores a string literal (other keys ignored). */
function isLiteralOnlyLocalMapKey(lines, recv, key) {
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const otherMutator = new RegExp(`\\b${recv}\\s*\\.\\s*(?:putAll|putIfAbsent|compute|computeIfAbsent|computeIfPresent|merge|replace|replaceAll|entrySet|values)\\s*\\(`);
    if (lines.some(l => otherMutator.test(l)))
        return false;
    const keyPut = new RegExp(`\\b${recv}\\s*\\.\\s*put\\s*\\(\\s*"${escapedKey}"\\s*,\\s*"(?:[^"\\\\]|\\\\.)*"\\s*\\)`);
    const anyKeyPut = new RegExp(`\\b${recv}\\s*\\.\\s*put\\s*\\(\\s*"${escapedKey}"`);
    let putsForKey = 0;
    let literalPutsForKey = 0;
    for (const l of lines) {
        putsForKey += (l.match(anyKeyPut) ?? []).length;
        literalPutsForKey += (l.match(keyPut) ?? []).length;
    }
    return putsForKey > 0 && putsForKey === literalPutsForKey;
}
/** TS/JS `Map.set` literal-only key writes (#985 S2). */
function isLiteralOnlyLocalMapKeyJs(lines, recv, key, quote) {
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const recvAlt = `(?:\\b${recv}|\\bthis\\.${recv})`;
    const anyKeySet = new RegExp(`${recvAlt}\\s*\\.\\s*set\\s*\\(\\s*${quote}${escapedKey}${quote}`);
    const qClass = quote === '"' ? '[^"\\\\]' : "[^'\\\\]";
    const literalSet = new RegExp(`${recvAlt}\\s*\\.\\s*set\\s*\\(\\s*${quote}${escapedKey}${quote}\\s*,\\s*${quote}(?:${qClass}|\\\\.)*${quote}\\s*\\)`);
    let setsForKey = 0;
    let literalSetsForKey = 0;
    for (const l of lines) {
        setsForKey += (l.match(anyKeySet) ?? []).length;
        literalSetsForKey += (l.match(literalSet) ?? []).length;
    }
    return setsForKey > 0 && setsForKey === literalSetsForKey;
}
/**
 * cognium-dev#818 (src14) / #888 — `class: 'cache'` seeds `cache.get()` as db_input for
 * redis `createClient()` bindings. Drop in-memory shapes: local `new Map()`, object
 * property caches (`scope.cache.get`), and a bare `cache` variable not assigned from
 * `createClient()`.
 */
function isJsDisguisedCacheDbInputRead(code, source) {
    if (source.type !== 'db_input')
        return false;
    const loc = source.location ?? '';
    if (!/\.cache\.get\s*\(/i.test(loc) && !/\bcache\.get\s*\(/i.test(loc))
        return false;
    const lines = code.split('\n');
    const lineText = lines[source.line - 1] ?? '';
    // In-object texture / loader caches: `scope.cache.get`, `this.cache.get`, etc.
    if (/\w+\.cache\.get\s*\(/.test(lineText))
        return true;
    const read = /\b([A-Za-z_]\w*)\s*\.\s*get\s*\(/.exec(lineText);
    if (!read)
        return false;
    const recv = read[1];
    if (recv !== 'cache')
        return false;
    const mapCtor = new RegExp(`\\b${recv}\\s*=\\s*new\\s+(?:Hash|Tree|LinkedHash|ConcurrentHash|Concurrent|Identity|Weak)?Map\\s*(?:<[^>]*>)?\\s*\\(`);
    if (lines.some(l => mapCtor.test(l)))
        return true;
    const redisClient = new RegExp(`\\b${recv}\\s*=\\s*(?:await\\s+)?(?:redis\\.)?createClient\\s*\\(`);
    return !lines.some(l => redisClient.test(l));
}
function isLiteralOnlyLocalMap(lines, recv) {
    const anyPut = new RegExp(`\\b${recv}\\s*\\.\\s*put\\s*\\(`, 'g');
    const literalPut = new RegExp(`\\b${recv}\\s*\\.\\s*put\\s*\\(\\s*(?:"(?:[^"\\\\]|\\\\.)*"|[A-Za-z_][\\w.]*)\\s*,\\s*"(?:[^"\\\\]|\\\\.)*"\\s*\\)`, 'g');
    const otherMutator = new RegExp(`\\b${recv}\\s*\\.\\s*(?:putAll|putIfAbsent|compute|computeIfAbsent|computeIfPresent|merge|replace|replaceAll|entrySet|values)\\s*\\(`);
    let puts = 0;
    let literalPuts = 0;
    for (const l of lines) {
        if (otherMutator.test(l))
            return false;
        puts += (l.match(anyPut) ?? []).length;
        literalPuts += (l.match(literalPut) ?? []).length;
    }
    return puts > 0 && puts === literalPuts;
}
/**
 * Is this C# `Content(...)` call the controller helper writing an HTML body
 * (cognium-dev#580)?
 *
 *   - The helper is inherited (`ControllerBase.Content`, `PageModel.Content`),
 *     so it is called unqualified or on `this` / `base`. `note.Content(q)` is
 *     some other type's method.
 *   - The content type is argument 1. A literal or `MediaTypeNames` constant
 *     that is not HTML or a script-capable XML type serves the body as data. A computed content type is unknown and keeps the sink, as does the
 *     one-argument overload.
 */
function csharpContentServesHtml(call) {
    if (call.receiver !== null && call.receiver !== 'this' && call.receiver !== 'base')
        return false;
    const contentType = call.arguments.find(a => a.position === 1)?.expression.trim();
    if (contentType === undefined)
        return true;
    const literal = /^@?"([^"]*)"$/.exec(contentType);
    // XML types (`text/xml`, `application/xml`, `image/svg+xml`, any `+xml`)
    // render XHTML / SVG markup and run its scripts, so they count as HTML.
    if (literal)
        return /^\s*(?:text\/html|text\/xml|application\/xml|[\w.-]+\/[\w.-]+\+xml)\b/i.test(literal[1]);
    const named = /^(?:System\s*\.\s*Net\s*\.\s*Mime\s*\.\s*)?MediaTypeNames\s*\.\s*(Text|Application)\s*\.\s*(\w+)$/.exec(contentType);
    if (named)
        return named[2] === 'Html' || named[2] === 'Xml';
    return true;
}
/**
 * True when an unqualified / `this.` / `base.` call to `Content` sits in a type
 * that can inherit the MVC helper (cognium-dev#580). The C# extractor does not
 * record base lists, so they are read from the declaration text.
 *   - a base named `Controller`, `ControllerBase` or `PageModel`: the helper;
 *   - a `partial` class: the base may be in another part, so treat as unknown and keep;
 *   - no base list, or only `I`-prefixed interface names: nothing is inherited,
 *     so `Content(...)` is the type's own method;
 *   - any other base: unknown, kept, unless the type declares its own `Content`
 *     name, which hides an inherited one.
 * Non-class IR kinds (and a missing owner) keep the sink. A controller that
 * declares its own `Content` overload keeps the helper call.
 */
function csharpContentCallInheritsHelper(call, types, sourceLines) {
    const line = call.location.line;
    let owner;
    for (const t of types) {
        if (line < t.start_line || line > t.end_line)
            continue;
        if (!owner || t.end_line - t.start_line < owner.end_line - owner.start_line)
            owner = t;
    }
    if (!owner || owner.kind !== 'class')
        return true;
    const header = sourceLines.slice(owner.start_line - 1, owner.start_line + 4).join(' ');
    const decl = new RegExp(`\\bclass\\s+${owner.name}\\b(?:\\s*<[^>]*>)?\\s*(?::\\s*([^{]*?))?\\s*(?:where\\b[^{]*)?\\{`).exec(header);
    if (!decl)
        return true;
    const bases = (decl[1] ?? '').split(',').map(b => b.trim().replace(/<.*$/, '').split('.').pop() ?? '').filter(Boolean);
    if (bases.some(b => b === 'Controller' || b === 'ControllerBase' || b === 'PageModel'))
        return true;
    // Partial types may declare their base in another part of the type — unknown, keep.
    const classAt = header.search(/\bclass\b/);
    if (classAt >= 0 && /\bpartial\b/.test(header.slice(0, classAt)))
        return true;
    if (bases.every(b => /^I[A-Z]/.test(b)))
        return false;
    return !owner.methods.some(m => m.name === 'Content');
}
/**
 * Does this Rust `.body(x)` call write a response whose builder chain declared
 * a literal non-HTML content type (cognium-dev#478)? actix-web does not add a
 * `Content-Type` of its own for `.body(...)`, so only an explicit
 * `.content_type(<literal>)` earlier in the same chain proves the body is data:
 *
 *   - a string literal `type/subtype` that is not HTML, XHTML or a
 *     script-capable XML type (`text/xml`, `application/xml`, any `+xml`);
 *   - `ContentType::plaintext()` / `json()` / `octet_stream()` /
 *     `form_url_encoded()` and the matching `mime::` constants.
 *
 * No content type, a computed one, `ContentType::html()` and every XML type
 * keep the sink. When the chain sets the type more than once the last wins.
 * Only a call made at the top level of the chain counts, so a nested
 * `content_type(...)` inside an argument is never read as the response type.
 */
function rustBodyDeclaresNonHtmlType(call) {
    const recv = call.receiver;
    if (!recv)
        return false;
    let arg;
    let depth = 0;
    let quote = false;
    for (let i = 0; i < recv.length; i++) {
        const ch = recv[i];
        if (quote) {
            if (ch === '\\')
                i++;
            else if (ch === '"')
                quote = false;
            continue;
        }
        if (ch === '"') {
            quote = true;
            continue;
        }
        if (ch === '(' || ch === '[' || ch === '{') {
            depth++;
            continue;
        }
        if (ch === ')' || ch === ']' || ch === '}') {
            depth--;
            continue;
        }
        if (depth === 0 && recv.startsWith('.content_type(', i)) {
            const start = i + '.content_type('.length;
            let d = 1;
            let q = false;
            let j = start;
            for (; j < recv.length && d > 0; j++) {
                const c = recv[j];
                if (q) {
                    if (c === '\\')
                        j++;
                    else if (c === '"')
                        q = false;
                }
                else if (c === '"')
                    q = true;
                else if (c === '(')
                    d++;
                else if (c === ')')
                    d--;
            }
            arg = d === 0 ? recv.slice(start, j - 1).trim() : undefined;
            i = j - 1;
        }
    }
    if (arg === undefined)
        return false;
    const literal = /^"([^"]*)"$/.exec(arg);
    if (literal) {
        const type = literal[1];
        if (!/^\s*[\w.-]+\/[\w.+-]+/.test(type))
            return false;
        return !/^\s*(?:text\/html|application\/xhtml\+xml|text\/xml|application\/xml|[\w.-]+\/[\w.-]+\+xml)\b/i.test(type);
    }
    if (/^(?:(?:actix_web\s*::\s*)?(?:http\s*::\s*header\s*::\s*)?)ContentType\s*::\s*(?:plaintext|json|octet_stream|form_url_encoded)\s*\(\s*\)$/.test(arg))
        return true;
    return /^(?:::)?mime\s*::\s*(?:TEXT_PLAIN|TEXT_PLAIN_UTF_8|APPLICATION_JSON|APPLICATION_OCTET_STREAM)$/.test(arg);
}
/**
 * Compute, per sink type, the set of C# variables whose value has passed through
 * a sanitizer for that type (cognium-dev C#/.NET Phase-1). Seeds from
 * `V = <sanitizer_T>(…)` assignments, then takes a transitive closure over
 * `W = … V …` so downstream derivations (`s = "<div>" + safe`) stay sanitized.
 * Over-approximates on mixed-source lines (`s = safe + evil`) — an accepted
 * MVP recall trade for text-scan sanitizer awareness; C#-scoped, so no effect
 * on other languages.
 */
function csharpSanitizedVarsByType(code) {
    const lines = code.split('\n');
    const byType = new Map();
    const assignRe = /^\s*(?:var\s+|[A-Za-z_][\w.<>\[\]]*\s+)?([A-Za-z_]\w*)\s*=\s*(.+?);?\s*$/;
    const sanitizers = csharpSanitizersFor(code);
    for (const { type } of CSHARP_SANITIZER_RES) {
        if (!byType.has(type))
            byType.set(type, new Set());
    }
    // Seed: direct `V = sanitizer(...)`.
    for (const line of lines) {
        const m = assignRe.exec(line);
        if (!m)
            continue;
        const [, lhs, rhs] = m;
        for (const { re, type } of sanitizers) {
            if (re.test(rhs))
                byType.get(type).add(lhs);
        }
    }
    // Transitive closure: `W = … V …` where V is already sanitized-for-T.
    let changed = true;
    let guard = 0;
    while (changed && guard < lines.length + 2) {
        changed = false;
        guard++;
        for (const line of lines) {
            const m = assignRe.exec(line);
            if (!m)
                continue;
            const [, lhs, rhs] = m;
            for (const [type, set] of byType) {
                if (set.has(lhs))
                    continue;
                const refsSanitized = [...set].some(v => new RegExp(`(?<![\\w])${escapeRegex(v)}(?![\\w])`).test(rhs));
                // Only carry sanitized-ness when the RHS did not itself apply the
                // sanitizer (already seeded) and references a sanitized var.
                if (refsSanitized) {
                    set.add(lhs);
                    changed = true;
                }
            }
        }
    }
    return byType;
}
// Recognises Java `String.matches("regex")` — implicitly anchored ^…$.
const JAVA_INLINE_MATCHES_RE = /\.\s*matches\s*\(\s*"((?:[^"\\]|\\.)*)"\s*\)/g;
function resolveJavaReceiverType(receiver, sinkLine, sourceLines) {
    if (!receiver || !/^[A-Za-z_]\w*$/.test(receiver))
        return null;
    const start = Math.max(0, sinkLine - 31);
    const declRe = new RegExp(JAVA_DECL_RE_TEMPLATE.replace('RECV', receiver));
    for (let i = sinkLine - 2; i >= start; i--) {
        const ln = sourceLines[i] ?? '';
        const m = ln.match(declRe);
        if (m) {
            const raw = m[1].replace(/<[^>]*>/g, '').trim();
            const parts = raw.split('.');
            return parts[parts.length - 1] ?? null;
        }
    }
    return null;
}
/**
 * Backward-scan for the enclosing `class X extends Y implements Z`
 * declaration. Returns null when no class declaration is found within
 * the file up to `sinkLine`. Used by Stage 9g (#168) and Stage 13 (#163).
 */
function findEnclosingClassDecl(sinkLine, sourceLines) {
    const end = Math.min(sourceLines.length, sinkLine);
    for (let i = end - 1; i >= 0; i--) {
        const ln = sourceLines[i] ?? '';
        const m = ln.match(JAVA_CLASS_DECL_RE);
        if (!m)
            continue;
        const implementsTypes = m[3]
            ? m[3].split(',').map(s => s.replace(/<[^>]*>/g, '').trim()).filter(Boolean)
                .map(s => { const parts = s.split('.'); return parts[parts.length - 1] ?? s; })
            : [];
        const extendsRaw = m[2] ?? null;
        const extendsType = extendsRaw
            ? (() => { const p = extendsRaw.split('.'); return p[p.length - 1] ?? extendsRaw; })()
            : null;
        return { name: m[1], extendsType, implementsTypes };
    }
    return null;
}
/**
 * Backward-scan for the enclosing method signature that overrides
 * `loadClass(String)` or `findClass(String)`. Heuristic textual match.
 * Stops at a class-body open brace at column 0 (no enclosing method).
 */
function isInsideLoadClassOverride(sinkLine, sourceLines) {
    const limit = Math.max(0, sinkLine - 200);
    for (let i = sinkLine - 2; i >= limit; i--) {
        const ln = sourceLines[i] ?? '';
        if (LOADCLASS_OVERRIDE_METHOD_RE.test(ln))
            return true;
        // Stop scanning if we hit a class declaration without finding the method.
        if (/\bclass\s+[A-Z]\w*\b/.test(ln))
            return false;
    }
    return false;
}
/**
 * Find the IR `MethodInfo` whose line range contains `sinkLine`. Returns
 * null when no method declaration covers the line. Used by Stage 14 (#177).
 */
function findEnclosingMethodFromIr(types, sinkLine) {
    for (const t of types) {
        if (sinkLine < t.start_line || sinkLine > t.end_line)
            continue;
        for (const m of t.methods) {
            if (sinkLine >= m.start_line && sinkLine <= m.end_line)
                return m;
        }
    }
    return null;
}
/**
 * Stage 15 (#191) — split a Java string-concat RHS into top-level
 * `+`-separated tokens. Respects double-quoted strings and parenthesis
 * depth so commas / `+` characters inside string literals or nested
 * call argument lists do not split.
 */
function splitJavaConcatTokens(rhs) {
    const tokens = [];
    let cur = '';
    let depth = 0;
    let inString = false;
    let i = 0;
    while (i < rhs.length) {
        const ch = rhs[i] ?? '';
        if (inString) {
            cur += ch;
            if (ch === '\\' && i + 1 < rhs.length) {
                cur += rhs[i + 1] ?? '';
                i += 2;
                continue;
            }
            if (ch === '"')
                inString = false;
            i++;
            continue;
        }
        if (ch === '"') {
            inString = true;
            cur += ch;
            i++;
            continue;
        }
        if (ch === '(' || ch === '[' || ch === '{') {
            depth++;
            cur += ch;
            i++;
            continue;
        }
        if (ch === ')' || ch === ']' || ch === '}') {
            depth--;
            cur += ch;
            i++;
            continue;
        }
        if (ch === '+' && depth === 0) {
            tokens.push(cur.trim());
            cur = '';
            i++;
            continue;
        }
        cur += ch;
        i++;
    }
    if (cur.trim())
        tokens.push(cur.trim());
    return tokens;
}
/**
 * Stage 15 (#191) — true when the regex literal would compile to a
 * strict-anchored allowlist: under `String.matches()` the regex is
 * implicitly anchored `^…$`, so any pattern that — after stripping
 * `[…]` character classes and escape sequences — contains no bare
 * `.` (any-char) and no `|` (alternation) admits only the listed
 * characters. Mirrors `propagator.ts:isStrictAnchoredRegex` minus the
 * `^…$` requirement (which is implicit for `String.matches`).
 */
function isImplicitlyAnchoredAllowlistRegex(re) {
    if (re === '')
        return false;
    const stripped = re.replace(/\[(?:[^\]\\]|\\.)*\]/g, '');
    const cleaned = stripped.replace(/\\./g, '');
    if (cleaned.includes('.'))
        return false;
    if (cleaned.includes('|'))
        return false;
    return true;
}
/**
 * Stage 15 (#191) — locate a Java method body in source text by name.
 * Returns the body lines (between the opening `{` and the matching
 * `}` at the same brace depth) or null when not found / not bracketed.
 *
 * Heuristic textual scan — does not parse generics; sufficient for the
 * regex-allowlist guard recognition we need.
 */
function findJavaMethodBody(methodName, sourceLines) {
    if (!/^[A-Za-z_]\w*$/.test(methodName))
        return null;
    const sigRe = new RegExp(`\\b(?:public|private|protected|static|final|synchronized|\\s)+[\\w<>?,\\s\\[\\]]+?\\b${methodName}\\s*\\(`);
    for (let i = 0; i < sourceLines.length; i++) {
        const ln = sourceLines[i] ?? '';
        if (!sigRe.test(ln))
            continue;
        // Scan forward for the opening `{` (may be on same or following line).
        let braceLine = -1;
        for (let j = i; j < Math.min(sourceLines.length, i + 4); j++) {
            if ((sourceLines[j] ?? '').includes('{')) {
                braceLine = j;
                break;
            }
        }
        if (braceLine < 0)
            continue;
        // Collect body lines until brace depth returns to 0.
        let depth = 0;
        const body = [];
        for (let j = braceLine; j < sourceLines.length; j++) {
            const ln2 = sourceLines[j] ?? '';
            body.push(ln2);
            for (const ch of ln2) {
                if (ch === '{')
                    depth++;
                else if (ch === '}')
                    depth--;
            }
            if (depth <= 0 && j > braceLine)
                return body;
        }
        return null;
    }
    return null;
}
/**
 * Stage 15 (#191) — true if the Java method body contains an inline
 * `var.matches("strict-anchored-regex")` call AND a `throw` statement
 * appears later in the body. The two need not be in the same `if`; the
 * combination proves the parameter is validated and any non-allowlisted
 * input terminates execution before reaching the return.
 */
function javaBodyHasInlineRegexAllowlistThrow(bodyLines) {
    const text = bodyLines.join('\n');
    if (!/\bthrow\s+/.test(text))
        return false;
    JAVA_INLINE_MATCHES_RE.lastIndex = 0;
    let m;
    while ((m = JAVA_INLINE_MATCHES_RE.exec(text)) !== null) {
        if (isImplicitlyAnchoredAllowlistRegex(m[1] ?? ''))
            return true;
    }
    return false;
}
function isJavaLiteralOrAnnotationAccessor(expr) {
    const e = expr.trim();
    if (e === '')
        return true; // no args
    if (/^"(?:[^"\\]|\\.)*"$/.test(e))
        return true; // string literal
    if (/^[A-Za-z_]\w*\s*\.\s*(?:value|name|key)\s*\(\s*\)$/.test(e))
        return true; // ann.value()
    return false;
}
/**
 * Extract the top-level argument list from a Java method call. Allows one
 * level of nested parens so `ann.value()` is captured whole. Returns null
 * when the call can't be located. Returns `[]` for empty arg lists.
 */
function extractJavaCallArgs(method, line) {
    const re = new RegExp(`\\b${method}\\s*\\(([^()]*(?:\\([^()]*\\)[^()]*)*)\\)`);
    const m = line.match(re);
    if (!m)
        return null;
    const argsText = m[1].trim();
    if (argsText === '')
        return [];
    return argsText.split(',').map(s => s.trim());
}
/**
 * Returns true if the file imports any class from `packagePrefix`.
 * Bounded scan — Java imports live in the first ~80 lines. Conservative:
 * matches both regular and static imports.
 */
function hasJavaImportFromPackage(packagePrefix, sourceLines) {
    if (!/^[A-Za-z_][\w.]*$/.test(packagePrefix))
        return false;
    const limit = Math.min(sourceLines.length, 80);
    const re = new RegExp(`^\\s*import\\s+(?:static\\s+)?${packagePrefix.replace(/\./g, '\\.')}\\b`);
    for (let i = 0; i < limit; i++) {
        if (re.test(sourceLines[i] ?? ''))
            return true;
    }
    return false;
}
/**
 * cognium-dev #284 — does a redirect argument begin with a same-origin literal
 * whose concatenation point is inside the query string?
 *
 * Matches  `redirect('/landing?from=' + x)`  and  `redirect(`/a?b=${x}`)`.
 * Rejects  `'//' + x` (protocol-relative), `'/' + x` (x may start with `/`),
 * and any absolute prefix (`'https://…' + x`).
 */
function hasSameOriginLiteralPrefix(lineText) {
    // First quoted literal that opens the redirect argument list.
    const m = lineText.match(/\(\s*(['"`])([^'"`]*)\1\s*(?:\+|,|\))/);
    const prefix = m?.[2];
    if (prefix === undefined) {
        // Template literal with an interpolation: `` `/a?b=${x}` ``.
        const t = lineText.match(/\(\s*`([^`$]*)\$\{/);
        if (!t)
            return false;
        return isSameOriginQueryPrefix(t[1]);
    }
    return isSameOriginQueryPrefix(prefix);
}
function isSameOriginQueryPrefix(prefix) {
    if (!prefix.startsWith('/'))
        return false; // absolute or relative-no-slash
    if (prefix.startsWith('//'))
        return false; // protocol-relative
    return prefix.includes('?'); // taint lands in the query
}
/**
 * The values a JS sink call reads: each dotted name (`target`, `req.query.next`)
 * in the argument list of `method(` on the sink line, outside string literals,
 * and not itself called. Empty when the call is not found on the line.
 */
export function jsSinkArgumentValues(lineText, method) {
    if (!method)
        return [];
    const m = new RegExp(`\\b${method.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\(`).exec(lineText);
    if (!m)
        return [];
    let depth = 1, i = m.index + m[0].length;
    const start = i;
    for (; i < lineText.length && depth > 0; i++) {
        const ch = lineText[i];
        if (ch === '(')
            depth++;
        else if (ch === ')')
            depth--;
    }
    const args = lineText.slice(start, depth === 0 ? i - 1 : i)
        .replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, '""');
    const out = new Set();
    const re = /(?<![\w$.])([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)(?![\w$])(?!\s*\()/g;
    for (let r = re.exec(args); r; r = re.exec(args)) {
        const name = r[1].replace(/\s+/g, '');
        if (!/^(?:true|false|null|undefined|this|new|typeof|await)$/.test(name))
            out.add(name);
    }
    return [...out];
}
/**
 * `const host = new URL(nxt, base).hostname;` → `{ name: 'host', of: 'nxt' }`.
 * Also `.host` and `.origin`, with `let` / `var` and a TS type annotation.
 */
export function jsUrlHostOf(lineText) {
    const m = /^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*string\s*)?=\s*new\s+URL\s*\(\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*(?:,[^()]*)?\)\s*\.\s*(?:hostname|host|origin)\s*(?:;\s*)?$/
        .exec(lineText);
    return m ? { name: m[1], of: m[2] } : undefined;
}
/**
 * The condition of an `if (…)` that opens the line and leads straight into the
 * `method(` call (`if (c) res.redirect(x)`, `if (c) { return res.redirect(x); }`),
 * trimmed. Undefined for any other shape.
 */
export function jsSameLineIfCondition(lineText, method) {
    if (!method)
        return undefined;
    const open = /^\s*(?:\}\s*else\s+)?if\s*\(/.exec(lineText);
    if (!open)
        return undefined;
    let depth = 1, i = open[0].length;
    for (; i < lineText.length && depth > 0; i++) {
        const ch = lineText[i];
        if (ch === '(')
            depth++;
        else if (ch === ')')
            depth--;
    }
    if (depth !== 0)
        return undefined;
    const rest = lineText.slice(i);
    const call = new RegExp(`^\\s*\\{?\\s*(?:return\\s+)?(?:[A-Za-z_$][\\w$]*\\s*\\.\\s*)*${method.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\(`)
        .test(rest);
    return call ? lineText.slice(open[0].length, i - 1).trim() : undefined;
}
/** A name or property chain (`nxt`, `req.query.next`, `cfg?.allowed`), whole. */
const JS_NAME_CHAIN = /^[A-Za-z_$][\w$]*(?:\s*\??\.\s*[A-Za-z_$][\w$]*)*$/;
/** `cfg ?. allowed` → `cfg.allowed`, for comparing chains. */
function jsChainKey(chain) {
    return chain.replace(/\s+/g, '').replace(/\?\./g, '.');
}
/**
 * True if an `if` condition is one positive allow-list membership test and
 * nothing else, in any outer parentheses:
 * `A.includes(v)`, `A.has(v)`, `A.indexOf(v) !== -1` / `>= 0` / `> -1`, and
 * `A.some(p => …)` whose callback is exactly `v.startsWith(p)`, `v === p`,
 * `p === v` or `new URL(v[, base]).origin|host|hostname === p`.
 * The argument of `includes` / `has` / `indexOf` must be a bare name chain.
 * Anything else is not credited: a negation (`!`, `=== -1`, `=== false`,
 * `< 0`), a comparison, a ternary, or `||` / `&&` / `??` anywhere, inside the
 * callback included, and a prefix, substring or regex test on the value itself
 * (`v.startsWith("/")` passes `//evil.example`).
 * With `values`, the tested name must be one of them and the receiver must not
 * be one of them.
 * When `sourceLines` / `beforeLine` are set, `A.some(p => v.startsWith(p))` is
 * credited only if every string entry in the allow-list array literal ends
 * with `/` or carries a path (weak `https://host` prefixes still fire).
 */
export function jsPositiveMembershipTest(condition, values, opts) {
    let s = condition.trim();
    while (s.startsWith('(') && s.endsWith(')')) {
        let depth = 0, closes = -1;
        for (let i = 0; i < s.length; i++) {
            if (s[i] === '(')
                depth++;
            else if (s[i] === ')' && --depth === 0) {
                closes = i;
                break;
            }
        }
        if (closes !== s.length - 1)
            break;
        s = s.slice(1, -1).trim();
    }
    // The receiver is a name chain; the last name in it is the method.
    const chain = /^[A-Za-z_$][\w$]*(?:\s*\??\.\s*[A-Za-z_$][\w$]*)*/.exec(s)?.[0];
    if (!chain)
        return false;
    const lastDot = chain.lastIndexOf('.');
    if (lastDot < 0)
        return false;
    let receiver = chain.slice(0, lastDot).trim();
    if (receiver.endsWith('?'))
        receiver = receiver.slice(0, -1).trim();
    const rest = chain.slice(lastDot) + s.slice(chain.length);
    const call = /^\.\s*(includes|has|some|indexOf)\s*\(/.exec(rest);
    if (!call)
        return false;
    const keys = values?.map(jsChainKey);
    const isValue = (c) => {
        const k = jsChainKey(c);
        return keys?.some(v => k === v || k.startsWith(v + '.')) ?? false;
    };
    if (isValue(receiver))
        return false;
    // Strings cannot hide an operator; blank them before reading the arguments.
    const tail = rest.slice(call[0].length).replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g, '""');
    let depth = 1, i = 0;
    for (; i < tail.length && depth > 0; i++) {
        if (tail[i] === '(')
            depth++;
        else if (tail[i] === ')')
            depth--;
    }
    if (depth !== 0)
        return false;
    const args = tail.slice(0, i - 1).trim();
    const suffix = tail.slice(i).trim();
    const tested = (c) => JS_NAME_CHAIN.test(c) && (keys === undefined || isValue(c));
    if (call[1] === 'some') {
        const arrow = args.indexOf('=>');
        if (arrow < 0 || suffix !== '')
            return false;
        const p = args.slice(0, arrow).trim().replace(/^\(([^()]*)\)$/, '$1').trim();
        if (!/^[A-Za-z_$][\w$]*$/.test(p))
            return false;
        // Spaces around punctuation go, so the shapes below can be read exactly.
        const body = args.slice(arrow + 2).replace(/\s+/g, ' ').replace(/ ?([().,=]) ?/g, '$1').trim();
        const sw = body.lastIndexOf('.startsWith(');
        if (sw > 0 && body.endsWith(')')) {
            if (body.slice(sw + '.startsWith('.length, -1) !== p || !tested(body.slice(0, sw)))
                return false;
            const allowReceiver = receiver.replace(/\?\./g, '.');
            if (/^[A-Za-z_$][\w$]*$/.test(allowReceiver) && opts?.sourceLines && opts.beforeLine) {
                const entries = jsStringArrayLiteralEntries(opts.sourceLines, allowReceiver, opts.beforeLine);
                if (entries !== undefined && !jsAllowListStartsWithEntriesStrong(entries))
                    return false;
            }
            return true;
        }
        const sides = body.split('===');
        if (sides.length !== 2)
            return false;
        const other = sides[0] === p ? sides[1] : sides[1] === p ? sides[0] : undefined;
        if (other === undefined)
            return false;
        if (tested(other))
            return true;
        const url = /^new URL\(([A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*)(?:,(?:""|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*))?\)\.(?:origin|host|hostname)$/.exec(other);
        return url !== null && tested(url[1]);
    }
    if (!tested(args))
        return false;
    if (call[1] === 'indexOf')
        return /^(?:!==?\s*-\s*1|>=\s*0|>\s*-\s*1)$/.test(suffix);
    return suffix === '';
}
/**
 * True if a line assigns to `name` as a whole name: `name = …`, `name += …`,
 * `name++`, `--name`, or a destructuring target (`[name] = …`, `({ name } = o)`).
 * Not `name === …`, `obj.name = …`, `name => …` or `{ name: 1 }`.
 */
export function jsReassigns(line, name) {
    const n = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const whole = `(?<![\\w$.])${n}(?![\\w$])`;
    return new RegExp(`${whole}\\s*(?:\\*\\*|<<|>>>?|\\?\\?|&&|\\|\\||[-+*/%&|^])?=(?![=>])`).test(line)
        || new RegExp(`${whole}\\s*(?:\\+\\+|--)|(?:\\+\\+|--)\\s*${whole}`).test(line)
        || new RegExp(`[[{][^=;]*${whole}[^=;]*[\\]}]\\s*=(?![=>])`).test(line);
}
/**
 * The object literal an options argument is: the argument itself, or the
 * literal the nearest preceding `const` / `let` / `var` declaration of that
 * name binds (`const options = { root: … }`), with the lines it spans.
 * Undefined for anything else, and for a binding assigned or mutated again
 * before the call (`options = …`, `options.root = …`).
 */
function jsOptionsObject(lines, expr, callLine) {
    if (expr.startsWith('{'))
        return { text: expr, startLine: callLine, endLine: callLine };
    if (!/^[A-Za-z_$][\w$]*$/.test(expr))
        return undefined;
    const decl = new RegExp(`(?:^\\s*|[;{]\\s*)(?:const|let|var)\\s+${expr.replace(/\$/g, '\\$')}\\s*(?::[^=]*)?=\\s*\\{`);
    const reassigned = new RegExp(`(?<![\\w$.])${expr.replace(/\$/g, '\\$')}\\s*(?:\\.\\s*[A-Za-z_$][\\w$]*\\s*|\\[[^\\]]*\\]\\s*)?=(?![=>])|Object\\.assign\\s*\\(\\s*${expr.replace(/\$/g, '\\$')}\\b`);
    for (let l = callLine - 1; l >= 1 && l >= callLine - 200; l--) {
        const text = lines[l - 1] ?? '';
        const m = decl.exec(text);
        if (!m) {
            if (reassigned.test(text))
                return undefined;
            continue;
        }
        // Collect the literal from its `{` until its braces balance.
        let body = text.slice(m.index + m[0].length - 1);
        let end = l;
        let depth = 0;
        let closed = -1;
        for (let k = l; k <= Math.min(lines.length, l + 40); k++) {
            const chunk = k === l ? body : (lines[k - 1] ?? '');
            if (k !== l)
                body += '\n' + chunk;
            for (let i = 0; i < chunk.length; i++) {
                const ch = chunk[i];
                if (ch === '"' || ch === "'" || ch === '`') {
                    for (i++; i < chunk.length && chunk[i] !== ch; i++)
                        if (chunk[i] === '\\')
                            i++;
                }
                else if (ch === '{')
                    depth++;
                else if (ch === '}' && --depth === 0) {
                    closed = body.length - chunk.length + i;
                    break;
                }
            }
            end = k;
            if (closed >= 0)
                break;
        }
        if (closed < 0)
            return undefined;
        for (let k = end + 1; k < callLine; k++)
            if (reassigned.test(lines[k - 1] ?? ''))
                return undefined;
        return { text: body.slice(0, closed + 1), startLine: l, endLine: end };
    }
    return undefined;
}
/**
 * The value text of the top-level property `key` of the object literal `text`.
 * Undefined when a spread (`...other`) may set it instead.
 */
function jsObjectProperty(text, key) {
    const t = text.trim();
    if (!t.startsWith('{') || !t.endsWith('}'))
        return undefined;
    let depth = 0;
    let start = 1;
    const entries = [];
    for (let i = 1; i < t.length - 1; i++) {
        const ch = t[i];
        if (ch === '"' || ch === "'" || ch === '`') {
            for (i++; i < t.length && t[i] !== ch; i++)
                if (t[i] === '\\')
                    i++;
        }
        else if (ch === '(' || ch === '[' || ch === '{')
            depth++;
        else if (ch === ')' || ch === ']' || ch === '}')
            depth--;
        else if (ch === ',' && depth === 0) {
            entries.push(t.slice(start, i));
            start = i + 1;
        }
    }
    entries.push(t.slice(start, t.length - 1));
    if (entries.some(e => e.trim().startsWith('...')))
        return undefined;
    for (const raw of entries) {
        const entry = raw.trim();
        if (entry === key)
            return key;
        const colon = entry.indexOf(':');
        if (colon > 0 && entry.slice(0, colon).trim().replace(/^(['"])(.*)\1$/, '$2') === key)
            return entry.slice(colon + 1).trim();
    }
    return undefined;
}
/**
 * Does `expr`, a property value of the object literal `object` (written on
 * lines `from`..`to`), read a tainted value: a variable the propagation marked
 * tainted, a source's variable, or a source read inside that literal that
 * holds the value or sits in it?
 */
function jsExpressionReadsTaint(expr, object, from, to, tainted, sources) {
    const names = new Set(expr.match(/[A-Za-z_$][\w$]*/g) ?? []);
    if ([...names].some(n => tainted.has(n)))
        return true;
    if (sources.some(s => s.variable !== undefined && names.has(s.variable)))
        return true;
    const compact = expr.replace(/\s+/g, '');
    const literal = object.replace(/\s+/g, '');
    return sources.some(s => {
        if (s.line < from || s.line > to || s.type === 'interprocedural_param')
            return false;
        const at = (s.location ?? '').lastIndexOf(' in ');
        const read = (at >= 0 ? (s.location ?? '').slice(0, at) : (s.location ?? '')).replace(/\s+/g, '');
        // A source whose text is a whole enclosing function (a one-line handler)
        // is not a read inside the literal.
        return read !== '' && literal.includes(read) && (read.includes(compact) || compact.includes(read));
    });
}
/**
 * String literals from `const name = [ ... ]` declared above `beforeLine`.
 * Undefined when no matching single-line or balanced multi-line array literal.
 */
export function jsStringArrayLiteralEntries(lines, name, beforeLine) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const decl = new RegExp(`^\\s*(?:const|let|var)\\s+${esc}\\s*=\\s*\\[`);
    for (let l = beforeLine - 1; l >= 1 && l >= beforeLine - 200; l--) {
        const text = lines[l - 1] ?? '';
        const m = decl.exec(text);
        if (!m)
            continue;
        let body = text.slice(m.index + m[0].length - 1);
        let depth = 0;
        let closedAt = -1;
        for (let k = l; k <= Math.min(lines.length, l + 40); k++) {
            const chunk = k === l ? body : (lines[k - 1] ?? '');
            if (k !== l)
                body += '\n' + chunk;
            for (let i = 0; i < chunk.length; i++) {
                const ch = chunk[i];
                if (ch === '"' || ch === "'" || ch === '`') {
                    for (i++; i < chunk.length && chunk[i] !== ch; i++)
                        if (chunk[i] === '\\')
                            i++;
                }
                else if (ch === '[')
                    depth++;
                else if (ch === ']') {
                    depth--;
                    if (depth === 0) {
                        closedAt = k;
                        break;
                    }
                }
            }
            if (closedAt >= 0)
                break;
        }
        if (closedAt < 0)
            return undefined;
        const literals = [];
        const strRe = /(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
        for (const hit of body.matchAll(strRe))
            literals.push(hit[2].replace(/\\(.)/g, '$1'));
        return literals;
    }
    return undefined;
}
/** `startsWith` on `https://host` without a path suffix is bypassable (`host.evil`). */
export function jsAllowListStartsWithEntriesStrong(literals) {
    return literals.every(lit => !/^https?:\/\/[^/?#]+$/i.test(lit));
}
/** True if a guard line mentions one of the sink's values as a whole name. */
function guardTestsValue(line, values) {
    return values.some(v => new RegExp(`(?<![\\w$.])${v.replace(/[.$]/g, '\\$&')}(?![\\w$])`).test(line));
}
export class SinkFilterPass {
    javaOpensResponseStream;
    jsResponseDataLines;
    name = 'sink-filter';
    category = 'security';
    /**
     * @param javaOpensResponseStream another Java file of the project calls
     *   `getOutputStream()` (Stage 15e); see `javaProjectOpensResponseStream`.
     * @param jsResponseDataLines JS/TS lines that write HTTP client response
     *   data into an HTML or URL sink (`jsResponseDataSinkLines`); Stage 7 keeps
     *   their XSS sinks for the response-data rule to decide.
     */
    constructor(javaOpensResponseStream = false, jsResponseDataLines = new Set()) {
        this.javaOpensResponseStream = javaOpensResponseStream;
        this.jsResponseDataLines = jsResponseDataLines;
    }
    run(ctx) {
        const { graph, language } = ctx;
        const { calls, dfg } = graph.ir;
        const taintMatcher = ctx.getResult('taint-matcher');
        const constProp = ctx.getResult('constant-propagation');
        const langSources = ctx.getResult('language-sources');
        // Merge sources and sinks from both upstream passes.
        const mergedSources = [...taintMatcher.sources, ...langSources.additionalSources];
        // cognium-dev #250 (3.168.0) — drop sources whose `line` points at a
        // provably non-executable statement (license header, block/line
        // comment, `import` / `package` / `use` / `#include` line, standalone
        // annotation / decorator, `const NAME = <literal>` etc.). Prior to
        // this ship the gate was applied only inside `generateFindings()`,
        // which is a code path DISTINCT from `TaintPropagationPass` +
        // `InterproceduralPass` (both of which populate `taint.flows[]` from
        // the same `sinkFilter.sources` array). Real-world evidence: on
        // openapi-generator (~3.166.0), 256/317 C+H `taint.flows[]` entries
        // reported `source.line=10` — the Apache-2.0 license comment. Every
        // downstream flow generator keys off `source.line`, so hoisting the
        // gate here fixes both `taint.sources[]` (final IR) and every flow
        // channel at a single choke point. No-op when `ctx.code` /
        // `ctx.language` aren't supplied (legacy callers) — this preserves
        // pre-3.168 behaviour for programmatic callers that pass an
        // already-computed source list without file text.
        const executableSources = (ctx.code && ctx.language)
            ? mergedSources.filter(s => !isNonExecutableSourceLine(ctx.code, s.line, ctx.language))
            : mergedSources;
        // cognium-dev#328 prerequisite — key-aware map reads.
        //
        // `Map.get` / `HashMap.get` / … are registered as unconditional
        // `plugin_param` sources with `return_tainted: true` (config-loader.ts),
        // which models reading a config/plugin parameter map populated from
        // outside. Applied to *every* map, it also makes a read of a key that was
        // never written a source:
        //
        //   Map m = new HashMap();
        //   m.put("a", req.getParameter("name"));
        //   String s1 = (String) m.get("b");   // <- source today; yields null
        //
        // That is SecuriBench Micro `Collections6:47`, an `/* OK */` line. The
        // false positive is currently masked by the const-prop veto in #328, so
        // this gate is behaviour-neutral today; its purpose is to make lifting that
        // veto safe, which is the sequencing chosen on #328. #584 widened it: a read
        // of a key that WAS put is also dropped when every value put on that local,
        // non-escaping map is a string literal (`isLiteralOnlyLocalMap`).
        const sources = ctx.code
            ? executableSources
                .filter(s => !isUnwrittenLocalMapKeyRead(ctx.code, s))
                .filter(s => !isJsDisguisedCacheDbInputRead(ctx.code, s))
            : executableSources;
        // Build merged sinks, deduplicating JS DOM sinks that may overlap with config sinks.
        const sinks = [...taintMatcher.sinks];
        for (const s of langSources.additionalSinks) {
            const springReturn = s.type === 'xss' &&
                typeof s.location === 'string' &&
                s.location.startsWith('Spring handler returns HTML');
            if (springReturn) {
                const i = sinks.findIndex(x => x.line === s.line && x.type === 'xss');
                if (i >= 0)
                    sinks[i] = s;
                else if (!sinks.some(x => x.line === s.line && x.cwe === s.cwe && x.type === s.type))
                    sinks.push(s);
                continue;
            }
            if (!sinks.some(x => x.line === s.line && x.cwe === s.cwe && x.type === s.type)) {
                sinks.push(s);
            }
        }
        const sanitizers = [
            ...taintMatcher.sanitizers,
            ...(langSources.additionalSanitizers ?? []),
        ];
        // Stage 1 — dead code
        let filtered = sinks.filter(sink => !constProp.unreachableLines.has(sink.line));
        // Stage 2 — clean array elements
        filtered = filterCleanArraySinks(filtered, calls, constProp.taintedArrayElements, constProp.symbols);
        // Stage 3 — clean variables
        filtered = filterCleanVariableSinks(filtered, calls, constProp.tainted, constProp.symbols, dfg, constProp.sanitizedVars, constProp.synchronizedLines, language, constProp.sanitizedVarUncovered, sanitizers);
        // Stage 4 — sanitized sinks. A sanitizer on one operand does not drop
        // the sink while another source operand is still raw (#641).
        filtered = filterSanitizedSinks(filtered, sanitizers, calls, sources);
        // Stage 5 — Python XPath FP reduction
        if (language === 'python') {
            const { pyTaintedVars, pySanitizedVars } = langSources;
            const sourceLines = ctx.code.split('\n');
            // cognium-dev#104 (Sprint 22) — OOP field-path sources (`self.<field>`)
            // emitted by `findOopFieldReadSources` aren't captured in
            // `pyTaintedVars` (which is built by intra-procedural textual scanning).
            // Collect OOP field-path source variables so xpath sinks reachable
            // via constructor-injected fields aren't pruned as "no tainted var on
            // line" in OOP shapes such as
            //   class Q: __init__(self, q): self.q = q
            //          def find(self, tree): return tree.xpath(f"...{self.q}...")
            const oopFieldVars = new Set();
            for (const s of sources) {
                if (s.variable && s.variable.startsWith('self.')) {
                    oopFieldVars.add(s.variable);
                }
            }
            filtered = filtered.filter(sink => {
                if (sink.type !== 'xpath_injection')
                    return true;
                const sinkLineText = sourceLines[sink.line - 1] ?? '';
                // Tainted names that appear on the line as a *value*. A name in
                // keyword-argument position (`xpath(q, name=bar)` — `name` is the
                // XPath variable being bound, not data) is not an occurrence of that
                // variable's value, and treating it as one used to pick the wrong
                // name below and defeat the parameterised-XPath check.
                const taintedValueVars = [...pyTaintedVars.keys()].filter(v => new RegExp(`(?<![\\w.])${v}\\b(?!\\s*=(?!=))`).test(sinkLineText));
                const taintedVarOnLine = taintedValueVars[0];
                // OOP escape — if the sink line references `self.<field>` for one
                // of the constructor-injected OOP sources, accept it (#104).
                const oopVarOnLine = [...oopFieldVars].find(v => sinkLineText.includes(v));
                if (oopVarOnLine)
                    return true;
                if (!taintedVarOnLine)
                    return false;
                // Every tainted value on the line must be neutralised for the sink to
                // be dropped — checking only the first one let a second, unbound
                // variable through. Bound-as-XPath-parameter counts as neutralised:
                // `root.xpath(query, name=bar)` passes `bar` to lxml as a variable
                // binding, the XPath equivalent of a prepared statement.
                const neutralised = (v) => pySanitizedVars.has(v) ||
                    new RegExp(`\\.xpath\\s*\\([^)]*\\b\\w+\\s*=\\s*\\b${v}\\b`).test(sinkLineText) ||
                    isXPathQuoteEscapedOnLine(sinkLineText, v);
                if (taintedValueVars.every(neutralised))
                    return false;
                if (pySanitizedVars.has(taintedVarOnLine))
                    return false;
                // Inline quote-escape at the sink itself:
                //   select(root, f"...[@id='{bar.replace('\'', '&apos;')}']")
                // `buildPythonSanitizedVars` only credits the *assignment* form
                // (`query = f"...{bar.replace(...)}..."; select(root, query)`), so the
                // inline shape reached here unsanitized. An XPath predicate is a
                // quoted string literal — a value that cannot contain the quote
                // cannot escape it, which is the whole injection vector.
                if (isXPathQuoteEscapedOnLine(sinkLineText, taintedVarOnLine))
                    return false;
                if (new RegExp(`\\.xpath\\s*\\([^)]*\\b\\w+\\s*=\\s*\\b${taintedVarOnLine}\\b`).test(sinkLineText))
                    return false;
                return true;
            });
        }
        // Build call-by-line index for Stages 6–7.
        const callsByLine = new Map();
        for (const call of calls) {
            const existing = callsByLine.get(call.location.line) ?? [];
            existing.push(call);
            callsByLine.set(call.location.line, existing);
        }
        // Stage 6 — JavaScript setAttribute FP reduction
        // Only flag setAttribute when the attribute name is dangerous (on*, style, srcdoc).
        if (['javascript', 'typescript'].includes(language)) {
            filtered = filtered.filter(sink => {
                if (sink.method !== 'setAttribute')
                    return true;
                const callsAtSink = callsByLine.get(sink.line) ?? [];
                const setAttrCalls = callsAtSink.filter(c => c.method_name === 'setAttribute');
                for (const call of setAttrCalls) {
                    const firstArg = call.arguments[0];
                    if (!firstArg)
                        continue;
                    // If first arg is a string literal, check if it's a dangerous attribute
                    const attrName = firstArg.literal ?? (firstArg.expression && !firstArg.variable && isStringLiteralExpression(firstArg.expression)
                        ? firstArg.expression.trim().replace(/^['"]|['"]$/g, '')
                        : null);
                    if (attrName != null) {
                        const lower = String(attrName).toLowerCase();
                        if (/^on\w+$/.test(lower) || lower === 'style' || lower === 'srcdoc')
                            return true;
                        return false; // Safe attribute like 'title', 'class', 'id', etc.
                    }
                    // Attribute name is dynamic — keep as dangerous (conservative)
                    return true;
                }
                return true;
            });
        }
        // Stage 7 — JavaScript XSS FP reduction
        if (['javascript', 'typescript'].includes(language)) {
            const { jsTaintedVars } = langSources;
            const sourceLines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                if (sink.type !== 'xss')
                    return true;
                const sinkLineText = sourceLines[sink.line - 1] ?? '';
                // 6a. If a sanitizer is used on this line, suppress the finding.
                // The sanitizer covers its own operand. A source operand that is
                // still outside that call keeps the sink (#641).
                // A same-file helper named like one (`escapeHtml`) that does not cover
                // where its result is written (a DOM-text escape inside `alt="…"`) is
                // not a sanitizer here: the flow decides.
                const uncovering = (callsByLine.get(sink.line) ?? []).some(c => !c.receiver && JS_XSS_SANITIZERS.some(p => p.test(`${c.method_name}(`))
                    && !jsHelperCallCleansHtml(ctx.code, sourceLines, c.method_name, c.location.line, c.location.column));
                if (!uncovering && JS_XSS_SANITIZERS.some(p => p.test(sinkLineText))) {
                    const callsAtSink = callsByLine.get(sink.line) ?? [];
                    const covering = sanitizers.filter(s => s.line === sink.line && sanitizerCoversSink(s, sink.type));
                    const rawOperand = sources.some(s => !!s.variable &&
                        identifierOutsideSanitizerCalls(s.variable, callsAtSink, covering, sink.type));
                    if (!rawOperand)
                        return false;
                }
                // 6b. If the RHS is a pure string literal, suppress (e.g., `.innerHTML = "<div>Hello</div>"`)
                //     Match: `.innerHTML = "..."` or `.innerHTML = '...'` or `.innerHTML = `...``
                const assignmentMatch = sinkLineText.match(/\.(?:innerHTML|outerHTML)\s*=\s*(.+)/);
                if (assignmentMatch) {
                    // Strip trailing semicolon and whitespace
                    const rhs = assignmentMatch[1].trim().replace(/;$/, '').trim();
                    // Pure double-quoted string literal
                    if (/^"[^"]*"$/.test(rhs))
                        return false;
                    // Pure single-quoted string literal
                    if (/^'[^']*'$/.test(rhs))
                        return false;
                    // Template literal without interpolation
                    if (/^`[^`]*`$/.test(rhs) && !rhs.includes('${'))
                        return false;
                    // Empty string
                    if (rhs === '""' || rhs === "''" || rhs === '``')
                        return false;
                }
                // 6c. Validation-guard heuristic: suppress .href / location sinks inside validated blocks.
                // If nearby lines (within 5 lines above) contain a conditional validation pattern
                // (if + includes/startsWith/indexOf/test/match/endsWith), suppress the sink.
                // A `javascript:` blocklist (`if (u.indexOf('javascript:') !== 0)`) is not
                // such a validation: leading spaces or a tab in the scheme get past it.
                if (/\.href\s*=|location\s*=/.test(sinkLineText)) {
                    const guardPatterns = /\b(?:includes|startsWith|endsWith|indexOf|test|match)\s*\(/;
                    const startLine = Math.max(0, sink.line - 6);
                    for (let i = startLine; i < sink.line - 1; i++) {
                        const line = sourceLines[i] ?? '';
                        if (/\bif\s*\(/.test(line) && guardPatterns.test(line) && !isJavascriptSchemeBlocklist(line)) {
                            return false;
                        }
                    }
                }
                // A line reading a database row or a remote API response (or a local
                // built from one) keeps its sink; the flow gate decides on HTML.
                const storedVars = langSources.jsStoredContentVars;
                if (storedVars && [...storedVars.keys()].some(v => new RegExp(`(?<![\\w$.])${v.replace(/\$/g, '\\$')}(?![\\w$])`).test(sinkLineText)))
                    return true;
                // So does a line that writes HTTP client response data, which is no taint
                // source of the file: the response-data rule decides it (js-response-data-flows.ts).
                if (this.jsResponseDataLines.has(sink.line))
                    return true;
                // 6d. If known tainted vars exist, require one on this line to keep the sink
                if (jsTaintedVars.size > 0) {
                    if ([...jsTaintedVars.keys()].some(v => new RegExp(`\\b${v}\\b`).test(sinkLineText)))
                        return true;
                    if (JS_TAINTED_PATTERNS.some(p => p.pattern.test(sinkLineText)))
                        return true;
                    return false;
                }
                // 6d. No tainted vars tracked — check if line has any obvious taint source patterns
                //     If none found and RHS looks like a variable, keep the sink (conservative)
                if (JS_TAINTED_PATTERNS.some(p => p.pattern.test(sinkLineText)))
                    return true;
                // 6e. Check if RHS is a known constant from constant propagation
                if (assignmentMatch) {
                    const rhsClean = assignmentMatch[1].trim().replace(/;$/, '').trim();
                    // If RHS is just an identifier, check if it's a known constant
                    const identMatch = rhsClean.match(/^(\w+)$/);
                    if (identMatch) {
                        const varName = identMatch[1];
                        const symbolInfo = constProp.symbols.get(varName);
                        if (symbolInfo && symbolInfo.type === 'string')
                            return false;
                    }
                }
                // Default: keep the sink (conservative when no taint info available)
                return true;
            });
            // Stage 7b — JS/TS libxmljs xxe: hardened `noent` drops the taint sink (#1222).
            filtered = filtered.filter(sink => {
                if (sink.type !== 'xxe')
                    return true;
                return !jsLibxmljsNoentDisablesXxe(ctx.code, sink.line);
            });
            // Stage 7c — JS/TS xss: response written with a non-HTML Content-Type
            //. See JS_RESPONSE_WRITE_METHODS above.
            filtered = filtered.filter(sink => {
                if (sink.type !== 'xss' || !JS_RESPONSE_WRITE_METHODS.has(sink.method ?? ''))
                    return true;
                const sinkCall = (callsByLine.get(sink.line) ?? []).find(c => c.method_name === sink.method);
                return !sinkCall || !jsResponseTypeIsNotRenderable(ctx.code, calls, sinkCall);
            });
        }
        // Stage 8 — JavaScript open_redirect / crlf / header_injection FP reduction.
        // Suppresses res.redirect(url) and res.setHeader(...) sinks when an
        // allowlist/validation guard appears within 6 lines above the sink, OR
        // when the sink call's tainted argument is a literal (CORS '*' etc).
        // (cognium-dev #99, #132)
        if (['javascript', 'typescript'].includes(language)) {
            const sourceLines = ctx.code.split('\n');
            // #132 — `has` covers Set/Map allowlist primitive: ALLOWED.has(url).
            const guardPatterns = /\b(?:includes|startsWith|endsWith|indexOf|test|match|has)\s*\(/;
            filtered = filtered.filter(sink => {
                if (sink.type !== 'open_redirect' && sink.type !== 'crlf') {
                    return true;
                }
                const sinkLineText = sourceLines[sink.line - 1] ?? '';
                // 8a. Conditional-allowlist guard: if (allowed.includes(x)) res.redirect(x);
                // The guard must test a value the sink uses: a check on an unrelated
                // variable (`if (name.includes(' '))`) no longer drops the sink. When the
                // sink's argument names no value (the call is not found on the line),
                // any guard in the window still drops it, as before.
                const sinkValues = jsSinkArgumentValues(sinkLineText, sink.method);
                const startLine = Math.max(0, sink.line - 7);
                // A host read from a sink value (`const host = new URL(nxt, base).hostname`)
                // is tested in its place: an allow-list on it checks where `nxt` goes.
                const guardValues = [...sinkValues];
                // A later assignment to the alias (`host = "app.example.com";`) drops it.
                for (let i = startLine; i < sink.line - 1 && sinkValues.length > 0; i++) {
                    const host = jsUrlHostOf(sourceLines[i] ?? '');
                    if (!host || !sinkValues.includes(host.of))
                        continue;
                    let reassigned = false;
                    for (let j = i + 1; j < sink.line && !reassigned; j++) {
                        reassigned = jsReassigns(sourceLines[j] ?? '', host.name);
                    }
                    if (!reassigned)
                        guardValues.push(host.name);
                }
                for (let i = startLine; i < sink.line - 1; i++) {
                    const line = sourceLines[i] ?? '';
                    if (/\bif\s*\(/.test(line) && guardPatterns.test(line)
                        && (sinkValues.length === 0 || guardTestsValue(line, guardValues))) {
                        return false;
                    }
                }
                // The one-line form, `if (ALLOWED.some(p => nxt.startsWith(p))) res.redirect(nxt);`:
                // the condition must open the line's statement, lead straight into the
                // sink call, and be one positive allow-list membership test on the value.
                const sameLineGuard = jsSameLineIfCondition(sinkLineText, sink.method);
                if (sameLineGuard !== undefined && sinkValues.length > 0
                    && jsPositiveMembershipTest(sameLineGuard, guardValues, {
                        sourceLines,
                        beforeLine: sink.line,
                    })) {
                    return false;
                }
                // 8b. Sanitized via encodeURIComponent/encodeURI on the sink line.
                if (/\bencodeURIComponent\s*\(|\bencodeURI\s*\(/.test(sinkLineText)) {
                    return false;
                }
                // 8c. setHeader literal value: res.setHeader('Name', '*') / 'literal'.
                // Match e.g. `res.setHeader('X-Foo', '*')` where 2nd arg is a literal.
                const setHeaderMatch = sinkLineText.match(/setHeader\s*\(\s*[^,]+,\s*(['"`])([^'"`]*)\1\s*\)/);
                if (setHeaderMatch) {
                    return false;
                }
                // 8e. cognium-dev #284 defect 1 — same-origin relative literal prefix.
                // `res.redirect('/landing?from=' + tainted)` cannot leave the origin:
                // the literal fixes scheme + host, and the tainted value lands in the
                // QUERY STRING, which cannot change where the browser navigates. So it
                // is not an open redirect.
                //
                // Deliberately narrow, because two neighbouring shapes are NOT safe:
                //   - `'//' + x`      protocol-relative — `//evil.com` leaves the origin
                //   - `'/' + x`       x may itself begin with `/`, producing `//evil.com`
                // Requiring a `?` in the prefix means the concatenation point is inside
                // the query, which rules both out.
                //
                // `crlf` is intentionally NOT dropped: a raw newline in a query value
                // still splits the response header, which is the ticket's expected
                // verdict for this shape ("crlf only").
                if (sink.type === 'open_redirect' && hasSameOriginLiteralPrefix(sinkLineText)) {
                    return false;
                }
                // 8d. Express/Koa `res.cookie(name, value, [opts])` is CRLF-safe by
                // construction: the cookie helper serializes via `cookie.serialize()`
                // which URL-encodes CR (%0D) / LF (%0A). The raw-header path
                // `setHeader('Set-Cookie', tainted)` is still flagged via 8c-or-default.
                // (cognium-dev #132)
                if (sink.method === 'cookie' && sink.type === 'crlf') {
                    return false;
                }
                return true;
            });
        }
        // Stage 9 — Java code_injection (CWE-094) FP reduction.
        // (cognium-dev #155, #156, #159, #160 — Sprint 42)
        //
        // Conservative-bias default: any code_injection sink whose receiver
        // type or arg shape doesn't match one of the four known-safe shapes
        // below continues to fire. Recall on tainted Class.forName /
        // SpEL / template-compile is unchanged.
        if (language === 'java') {
            const sourceLines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                if (sink.type !== 'code_injection')
                    return true;
                const sinkLineText = sourceLines[sink.line - 1] ?? '';
                const receiverMatch = sinkLineText.match(/\b(\w+)\s*\.\s*(\w+)\s*\(/);
                const receiver = receiverMatch?.[1];
                const method = sink.method ?? receiverMatch?.[2];
                // 9a — #155: non-script data parsers (commonmark, hutool, zxing,
                // CLI arg parsers, SimpleDateFormat, DecimalFormat, …).
                // #257: generalize to any `*Parser` type not in the eval
                // denylist — Elide's `ExpressionParser`, in-house query DSLs,
                // config-language parsers, etc. all follow this naming.
                if (method === 'parse' && receiver) {
                    const recvType = resolveJavaReceiverType(receiver, sink.line, sourceLines);
                    if (recvType) {
                        if (DATA_PARSER_TYPES.has(recvType))
                            return false;
                        if (recvType.endsWith('Parser') &&
                            !JAVA_EVAL_PARSER_DENYLIST.has(recvType)) {
                            return false;
                        }
                    }
                }
                // 9b — #156: compiled-template render/process. Risk lives at the
                // compile step, not the render step.
                if ((method === 'render' || method === 'process' ||
                    method === 'merge' || method === 'renderTo') && receiver) {
                    const recvType = resolveJavaReceiverType(receiver, sink.line, sourceLines);
                    if (recvType && COMPILED_TEMPLATE_TYPES.has(recvType))
                        return false;
                    // 9b (reopen 3.144.0) — engine-level render/merge/process/
                    // evaluate with a string-literal template name. The user
                    // payload flows into the Context (arg ≥1), not the template
                    // body — same safety as the compiled-Template case above.
                    // If the first arg is a non-literal expression, keep firing.
                    if (recvType && TEMPLATE_ENGINE_LITERAL_TARGETS.has(recvType)) {
                        const args = extractJavaCallArgs(method, sinkLineText);
                        if (args !== null && args.length >= 1 &&
                            isJavaLiteralOrAnnotationAccessor(args[0])) {
                            return false;
                        }
                    }
                }
                // 9b (reopen 3.144.0) — engine-level `evaluate` shape:
                // `Velocity.evaluate(context, writer, logTag, templateStr)`
                // or `VelocityEngine.evaluate(...)`. When the last arg (the
                // template *string*, not name) is a literal, the sink is safe.
                if (method === 'evaluate' && receiver) {
                    const recvType = resolveJavaReceiverType(receiver, sink.line, sourceLines);
                    if (recvType && TEMPLATE_ENGINE_LITERAL_TARGETS.has(recvType)) {
                        const args = extractJavaCallArgs(method, sinkLineText);
                        if (args !== null && args.length >= 1) {
                            const last = args[args.length - 1] ?? '';
                            if (isJavaLiteralOrAnnotationAccessor(last))
                                return false;
                        }
                    }
                }
                // 9c — #159: reflection / SpEL with literal / annotation-accessor
                // first arg. Static-resolvable target is not code injection.
                // Special case for `invoke`: `method.invoke(target)` with no
                // further args has no payload (target is just the receiver).
                if (method && REFLECTION_LITERAL_METHODS.has(method)) {
                    const args = extractJavaCallArgs(method, sinkLineText);
                    if (args !== null) {
                        if (method === 'invoke') {
                            if (args.length <= 1)
                                return false;
                        }
                        else {
                            const firstArg = args[0] ?? '';
                            if (isJavaLiteralOrAnnotationAccessor(firstArg))
                                return false;
                        }
                    }
                }
                // 9d — #160: no-arg Constructor#newInstance(). Empty arg list
                // means the constructor was statically resolved.
                if (method === 'newInstance' &&
                    /\.\s*newInstance\s*\(\s*\)/.test(sinkLineText)) {
                    return false;
                }
                return true;
            });
        }
        // Stage 9f — Java xxe (CWE-611) FP reduction on non-XML parsers.
        // (cognium-dev #181 — follow-up to #155.)
        //
        // The taint matcher's receiver-fuzzy lookup maps any receiver name
        // ending in `parser` (e.g. CommonMark's `PARSER`) to the XML parser
        // classes `SAXParser` / `XMLReader` / `DocumentBuilder`, then the
        // xxe sink rule (`{ method: 'parse', class: 'DocumentBuilder' }`)
        // accepts the call as a sink. Markdown / CLI-arg / date / number
        // parsers do not perform XML parsing and have no external-entity
        // surface. Mirrors stage 9a but for xxe: when the resolvable receiver
        // type is a known non-XML data-parser class, drop the xxe sink.
        // Recall on real `DocumentBuilder.parse(...)` / `SAXParser.parse(...)`
        // / `XMLReader.parse(...)` is unchanged — those classes are NOT in
        // DATA_PARSER_TYPES so the gate never trips on them.
        if (language === 'java') {
            const sourceLines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                if (sink.type !== 'xxe')
                    return true;
                const sinkLineText = sourceLines[sink.line - 1] ?? '';
                const receiverMatch = sinkLineText.match(/\b(\w+)\s*\.\s*(\w+)\s*\(/);
                const receiver = receiverMatch?.[1];
                const method = sink.method ?? receiverMatch?.[2];
                if (method === 'parse' && receiver) {
                    const recvType = resolveJavaReceiverType(receiver, sink.line, sourceLines);
                    if (recvType && DATA_PARSER_TYPES.has(recvType))
                        return false;
                }
                return true;
            });
        }
        // Stage 9g — Java xss (CWE-79) FP reduction on safe compiled-template
        // and engine-literal render/process/merge/apply calls.
        // (cognium-dev #246 REG-155-01 — parallel to stage 9b, applied to xss.)
        //
        // Template.process(model, out) on FreeMarker, Template.apply(model)
        // on Handlebars, Template.merge(...) on Velocity, etc. are registered
        // as xss sinks (config-loader.ts:1036,1059,1041) even though industry
        // default is auto-escape (Freemarker HTMLOutputFormat, Handlebars
        // EscapingStrategy.HTML_ENTITY, Velocity EventCartridge). The safety
        // argument mirrors stage 9b for code_injection: risk lives at the
        // compile step (registered separately), not the render step. Safe
        // mirrors like SafeFreemarkerRender / SafeHandlebarsCompile stopped
        // matching an implicit sanitizer path after the sanitizer-credit
        // refactor in 3.155.0 and started firing as xss FPs.
        //
        // For compiled-Template receivers (COMPILED_TEMPLATE_TYPES): drop
        // unconditionally. For engine-level receivers
        // (TEMPLATE_ENGINE_LITERAL_TARGETS): drop only when the template-name
        // argument is a string literal (same guarantee as stage 9b). Recall
        // on Template.compile(<tainted>) / Handlebars.compile(<tainted>)
        // (SSTI, CWE-1336) is unaffected — those fire as code_injection.
        if (language === 'java') {
            const sourceLines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                if (sink.type !== 'xss')
                    return true;
                const sinkLineText = sourceLines[sink.line - 1] ?? '';
                const receiverMatch = sinkLineText.match(/\b(\w+)\s*\.\s*(\w+)\s*\(/);
                const receiver = receiverMatch?.[1];
                const method = sink.method ?? receiverMatch?.[2];
                if ((method === 'render' || method === 'process' ||
                    method === 'merge' || method === 'renderTo' ||
                    method === 'apply') && receiver) {
                    const recvType = resolveJavaReceiverType(receiver, sink.line, sourceLines);
                    if (recvType && COMPILED_TEMPLATE_TYPES.has(recvType))
                        return false;
                    if (recvType && TEMPLATE_ENGINE_LITERAL_TARGETS.has(recvType)) {
                        const args = extractJavaCallArgs(method, sinkLineText);
                        if (args !== null && args.length >= 1 &&
                            isJavaLiteralOrAnnotationAccessor(args[0])) {
                            return false;
                        }
                    }
                }
                return true;
            });
        }
        // Stage 10 — Java command_injection (CWE-78) FP reduction.
        // (cognium-dev #167, #170 — Sprint 43)
        //
        // Conservative-bias default: any command_injection sink whose file
        // imports don't match a known non-OS-exec package continues to fire.
        // Recall on real Runtime / ProcessBuilder / commons-exec sinks
        // unchanged.
        if (language === 'java') {
            const sourceLines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                if (sink.type !== 'command_injection')
                    return true;
                const sinkLineText = sourceLines[sink.line - 1] ?? '';
                // 10a — #167: picocli `new CommandLine(...)` collides with
                // Apache Commons Exec `CommandLine` in the existing
                // CWE_78_RECEIVER_ALLOWLIST at taint-matcher.ts. picocli's
                // annotation-driven dispatch never invokes a shell.
                if (sink.method === 'CommandLine' &&
                    /\bnew\s+CommandLine\s*\(/.test(sinkLineText) &&
                    hasJavaImportFromPackage('picocli', sourceLines)) {
                    return false;
                }
                // 10b — #170: protocol-client wire-command methods called
                // inside Jedis / Lettuce / Kafka / Rabbit / Mongo / Paho /
                // Spring-Data classes. Receiver is implicit `this` so the
                // existing CWE_78_RECEIVER_ALLOWLIST gate falls through.
                if (sink.method && PROTOCOL_WIRE_METHODS.has(sink.method)) {
                    for (const pkg of PROTOCOL_CLIENT_PACKAGES) {
                        if (hasJavaImportFromPackage(pkg, sourceLines)) {
                            // Defense-in-depth: a protocol-client file that ALSO
                            // calls Runtime.exec etc. must keep firing.
                            if (!OS_EXEC_RECEIVER_RE.test(sinkLineText)) {
                                return false;
                            }
                        }
                    }
                }
                return true;
            });
        }
        // Stage 11 — Java command_injection (CWE-78) FP reduction.
        // (cognium-dev #179 Sink 1 — Sprint 44)
        //
        // new ProcessBuilder(List<String>) / new ProcessBuilder(String...)
        // pass argv directly to fork(2). The kernel treats each element as
        // a literal argv slot — no shell, no metacharacter expansion. Only
        // the single-bare-variable form remains a sink (case 6/8 in B.1).
        //
        // sink.method === 'ProcessBuilder' uniquely identifies the
        // ProcessBuilder constructor sink (the other PB sinks use
        // method='start' / method='command'). The line-text regex then
        // verifies the constructor-call shape carries argv-form arguments.
        //
        // Sprint 93 (#189) adds `start` to the suppression cover: after the
        // `new X(...)` receiver-type resolution landed, chained
        // `new ProcessBuilder(...).start()` now correctly resolves the
        // `start()` receiver to `ProcessBuilder`, which activates the
        // pre-existing `class: 'ProcessBuilder', method: 'start'` sink
        // pattern. When the `.start()` call site is on the SAME line as an
        // argv-form ProcessBuilder ctor, the same argv-form logic proves
        // the exec is non-injectable and the `start` sink is dropped too.
        if (language === 'java') {
            const sourceLines = ctx.code.split('\n');
            const irCalls = ctx.graph.ir.calls;
            const irTypes = ctx.graph.ir.types;
            filtered = filtered.filter(sink => {
                if (sink.type !== 'command_injection')
                    return true;
                if (sink.method !== 'ProcessBuilder' &&
                    sink.method !== 'start' &&
                    sink.method !== 'command') {
                    return true;
                }
                const sinkLineText = sourceLines[sink.line - 1] ?? '';
                const isCtorLine = /\bnew\s+ProcessBuilder\s*\(/.test(sinkLineText);
                const isCommandLine = /\.\s*command\s*\(/.test(sinkLineText);
                if (!isCtorLine && !isCommandLine)
                    return true;
                // #351 — a shell argv[0] means the tainted element IS a shell command
                // string, so the argv form proves nothing. Keep the sink.
                if (argvFirstLiteralIsShell(sinkLineText))
                    return true;
                if (isCtorLine && PROCESS_BUILDER_ARGV_FORM_RE.test(sinkLineText))
                    return false;
                if (isCommandLine && PROCESS_BUILDER_COMMAND_ARGV_FORM_RE.test(sinkLineText)) {
                    return false;
                }
                if (!isCtorLine)
                    return true;
                // cognium-dev #256 (3.176.0): resolver fallback for method-call and
                // variable arguments whose declared type is `List<String>` /
                // `String[]` / etc. The regex above catches literal shapes
                // (Arrays.asList, List.of, new String[]{}, varargs); this branch
                // covers `new ProcessBuilder(buildCommand(binary, opts))` where
                // `buildCommand` returns `List<String>` (flyingsaucer repro), and
                // `new ProcessBuilder(argv)` where `argv` is a `List<String>`
                // parameter. Recall-preserving: on any resolver miss, sink survives.
                const ctorCall = irCalls.find(c => c.method_name === 'ProcessBuilder' &&
                    c.location.line === sink.line &&
                    (c.receiver === null || c.receiver === undefined));
                if (!ctorCall || ctorCall.arguments.length === 0)
                    return true;
                const arg0 = ctorCall.arguments[0];
                if (!arg0)
                    return true;
                const argExpr = (arg0.expression ?? '').trim();
                const varName = arg0.variable ?? '';
                // Bare identifier — parameter/field lookup.
                if (varName !== '' && argExpr === varName && !/[(.]/.test(argExpr)) {
                    const t = resolveIdentifierType(varName, ctorCall.in_method, irTypes);
                    // cognium-dev#626: a `List<String>` PARAMETER is argv-form only while no
                    // same-file caller hands it a shell argv (`/bin/sh -c <script>`): then
                    // the tainted element is the script, so the suppression proves nothing.
                    // Cross-file shell-argv recall is restored in analyzeProject (#626).
                    if (isArgvContainerType(t) && !sameFileCallerPassesShellArgv(varName, ctorCall.in_method, ctorCall.location.line, irTypes, irCalls, sourceLines)) {
                        return false;
                    }
                }
                // Method call — return-type lookup. `variable` field carries the
                // callee name for call-expression args.
                if (varName !== '' && new RegExp(`^${escapeReSf(varName)}\\s*\\(`).test(argExpr)) {
                    const t = resolveCallReturnType(varName, ctorCall.in_method, irTypes);
                    if (isArgvContainerType(t))
                        return false;
                }
                return true;
            });
        }
        // Stage 12 — Java throw-statement FP suppression.
        // (cognium-dev #157 — Sprint 45)
        //
        // A `throw new <SomeException|Error>(...)` line is structurally
        // never a runtime sink: the expression constructs the exception
        // object, then the next bytecode unwinds the stack. No SQL, no
        // exec, no XSS, no path I/O happens. Suppression is sink-type-
        // agnostic — a real sink anywhere else in the same method
        // continues to fire. Only sinks whose OWN line is the throw
        // statement are dropped.
        if (language === 'java') {
            const sourceLines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                const sinkLineText = sourceLines[sink.line - 1] ?? '';
                if (JAVA_THROW_STATEMENT_RE.test(sinkLineText))
                    return false;
                return true;
            });
        }
        // Stage 9e/9f/9g — Java code_injection library-API surface tagging.
        // (cognium-dev #161 / #165 / #168 — Sprint 47)
        //
        // Adds the `library-api-surface:caller-responsibility` tag to
        // sinks that sit at the library API boundary. The central
        // `applyLibraryApiSurfaceDowngrade` hook downgrades tagged
        // findings to MEDIUM/warning. Sinks are NOT suppressed — they
        // still surface so callers can audit the call chain.
        if (language === 'java') {
            const sourceLines = ctx.code.split('\n');
            for (const sink of filtered) {
                if (sink.type !== 'code_injection')
                    continue;
                const sinkLineText = sourceLines[sink.line - 1] ?? '';
                const receiverMatch = sinkLineText.match(/\b(\w+)\s*\.\s*(\w+)\s*\(/);
                const receiver = receiverMatch?.[1];
                const method = sink.method ?? receiverMatch?.[2];
                let shouldTag = false;
                // 9e — #161: JEXL / template-engine library entry points.
                if (method === 'createExpression' && receiver) {
                    const recvType = resolveJavaReceiverType(receiver, sink.line, sourceLines);
                    if (recvType && JEXL_ENGINE_TYPES.has(recvType))
                        shouldTag = true;
                }
                if (!shouldTag && method === 'evaluate' && receiver) {
                    const recvType = resolveJavaReceiverType(receiver, sink.line, sourceLines);
                    if (recvType && JEXL_EXPRESSION_TYPE_RE.test(recvType))
                        shouldTag = true;
                }
                if (!shouldTag && method === 'compile' && receiver) {
                    const recvType = resolveJavaReceiverType(receiver, sink.line, sourceLines);
                    if (recvType && TEMPLATE_COMPILE_RECEIVER_TYPES.has(recvType))
                        shouldTag = true;
                }
                // 9f — #165: Class.forName(<var>) inside an SPI loader.
                if (!shouldTag && method === 'forName') {
                    const start = Math.max(0, sink.line - 31);
                    const end = Math.min(sourceLines.length, sink.line + 30);
                    for (let i = start; i < end; i++) {
                        if (SPI_GET_RESOURCES_RE.test(sourceLines[i] ?? '')) {
                            shouldTag = true;
                            break;
                        }
                    }
                }
                // 9g — #168: ClassLoader/findClass/loadClass override.
                if (!shouldTag && method && (method === 'loadClass' || method === 'findClass' || method === 'forName')) {
                    const enclosing = findEnclosingClassDecl(sink.line, sourceLines);
                    if (enclosing) {
                        const extendsClassLoader = enclosing.extendsType !== null && CLASSLOADER_PARENT_TYPES.has(enclosing.extendsType);
                        const implementsSpi = enclosing.implementsTypes.some(t => /CachingProvider$/.test(t));
                        const nameLooksLikeLoader = CLASSLOADER_NAME_RE.test(enclosing.name);
                        if (extendsClassLoader || implementsSpi || nameLooksLikeLoader)
                            shouldTag = true;
                    }
                    if (!shouldTag && isInsideLoadClassOverride(sink.line, sourceLines)) {
                        shouldTag = true;
                    }
                }
                if (shouldTag) {
                    const existing = sink.tags ?? [];
                    if (!existing.includes(LIBRARY_API_SURFACE_TAG)) {
                        sink.tags = [...existing, LIBRARY_API_SURFACE_TAG];
                    }
                }
            }
        }
        // Stage 9h — Java code_injection polymorphic-dispatch suppression.
        // (cognium-dev #164 — Sprint 47)
        //
        // Dispatch over a `private static final X[] PARSERS = { new A(),
        // new B(), … };` array literal is closed-set dispatch. Each
        // element is a literal `new` of a code-known type; attacker
        // input cannot insert a new element at runtime.
        if (language === 'java') {
            const sourceLines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                if (sink.type !== 'code_injection')
                    return true;
                const sinkLineText = sourceLines[sink.line - 1] ?? '';
                const receiverMatch = sinkLineText.match(/\b(\w+)\s*\.\s*(\w+)\s*\(/);
                const receiver = receiverMatch?.[1];
                if (!receiver)
                    return true;
                // Backward-scan for an array-literal declaration whose elements
                // are all `new X()` constructions. Also accept the iteration
                // variable shape: `for (X p : PARSERS) p.parse(...)`.
                // We accept the suppression when either:
                //  (a) receiver itself is declared as `X` in a for-each over
                //      a `private static final X[] NAME = { new ..., new ... };`
                //  (b) receiver appears as `NAME[<idx>]` and NAME is the array.
                const start = Math.max(0, sink.line - 200);
                let arrayName = null;
                const foreachRe = new RegExp(`\\bfor\\s*\\(\\s*\\w[\\w<>?]*\\s+${receiver}\\s*:\\s*(\\w+)\\b`);
                for (let i = sink.line - 1; i >= start; i--) {
                    const ln = sourceLines[i] ?? '';
                    const fm = ln.match(foreachRe);
                    if (fm) {
                        arrayName = fm[1];
                        break;
                    }
                }
                if (!arrayName) {
                    const methodNameMatch = sinkLineText.match(/\.(\w+)\s*\(/);
                    const methodNameRe = methodNameMatch ? methodNameMatch[1] : '\\w+';
                    const idxRe = new RegExp(`\\b(\\w+)\\s*\\[[^\\]]+\\]\\s*\\.\\s*${methodNameRe}\\s*\\(`);
                    const im = sinkLineText.match(idxRe);
                    if (im)
                        arrayName = im[1];
                }
                if (!arrayName)
                    return true;
                // Look for `private static final X[] arrayName = { ... };` OR
                // `private static final X[] arrayName = new X[] { ... };`.
                // Detection of the `{` is deferred to the body-collection step
                // so both forms collapse to the same downstream init-parse.
                const declRe = new RegExp(`\\bprivate\\s+static\\s+final\\s+(?:[\\w<>?,\\s]+)\\[\\s*\\]\\s+${arrayName}\\s*=`);
                let declStart = -1;
                for (let i = 0; i < sink.line; i++) {
                    if (declRe.test(sourceLines[i] ?? '')) {
                        declStart = i;
                        break;
                    }
                }
                if (declStart < 0)
                    return true;
                // Collect text until matching `};` (bounded).
                let body = '';
                for (let i = declStart; i < Math.min(sourceLines.length, declStart + 40); i++) {
                    body += (sourceLines[i] ?? '') + '\n';
                    if (/\}\s*;/.test(sourceLines[i] ?? ''))
                        break;
                }
                // Accept both `= { ... }` and `= new X[] { ... }`.
                const initMatch = body.match(/=\s*(?:new\s+[\w<>?,\s]+\[\s*\]\s*)?\{([\s\S]*?)\}\s*;/);
                if (!initMatch)
                    return true;
                const elements = initMatch[1].split(',').map(s => s.trim()).filter(Boolean);
                if (elements.length === 0)
                    return true;
                const allNewLiterals = elements.every(e => /^new\s+[A-Z]\w*\s*\([^)]*\)$/.test(e));
                if (allNewLiterals)
                    return false;
                return true;
            });
        }
        // Stage 13 — Java sql_injection SQL-builder-wrapper suppression.
        // (cognium-dev #163 — Sprint 47)
        //
        // Inside a `*Dialect` / `*SqlBuilder` / `*Quoter` / `*QueryBuilder`
        // class, a wrapper/quoter call (`.wrap(`, `.quote(`, `.escape(`,
        // `.identifier(`) appearing within ±10 lines of the sink means the
        // SQL fragment was assembled via the dialect's quoting helper —
        // the wrapper IS the sanitizer. Narrow gate: requires BOTH the
        // class-name suffix AND a wrapper call nearby.
        if (language === 'java') {
            const sourceLines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                if (sink.type !== 'sql_injection')
                    return true;
                const enclosing = findEnclosingClassDecl(sink.line, sourceLines);
                if (!enclosing)
                    return true;
                if (!SQL_BUILDER_CLASS_RE.test(enclosing.name))
                    return true;
                const lo = Math.max(0, sink.line - 11);
                const hi = Math.min(sourceLines.length, sink.line + 10);
                for (let i = lo; i < hi; i++) {
                    if (SQL_BUILDER_WRAPPER_CALL_RE.test(sourceLines[i] ?? ''))
                        return false;
                }
                return true;
            });
        }
        // Stage 14 — Java sql_injection SQL-extraction-method suppression.
        // (cognium-dev #177 — Sprint 47)
        //
        // Three-clause gate on the enclosing method:
        //   (1) return type is String / CharSequence / Optional<String>
        //   (2) method name matches a get/extract/toSql SQL-getter shape
        //   (3) primary parameter type is NOT a String primitive (i.e.
        //       input is an AST / builder / Statement object)
        // All three → this is SQL codegen, not SQL execution. Suppress.
        if (language === 'java') {
            const types = graph.ir.types ?? [];
            if (types.length > 0) {
                filtered = filtered.filter(sink => {
                    if (sink.type !== 'sql_injection')
                        return true;
                    const enclosing = findEnclosingMethodFromIr(types, sink.line);
                    if (!enclosing)
                        return true;
                    const ret = (enclosing.return_type ?? '').replace(/\s+/g, ' ').trim();
                    if (!SQL_EXTRACTION_RETURN_RE.test(ret))
                        return true;
                    if (!SQL_EXTRACTION_NAME_RE.test(enclosing.name))
                        return true;
                    const firstParamType = enclosing.parameters[0]?.type ?? null;
                    if (firstParamType === null)
                        return true;
                    const simpleType = firstParamType.replace(/<[^>]*>/g, '').trim();
                    if (SQL_EXTRACTION_PRIMITIVE_INPUT_RE.test(simpleType))
                        return true;
                    return false;
                });
            }
        }
        // Stage 15 — Java sql_injection regex-allowlist-quoter suppression.
        // (cognium-dev #191 / FP-77 — Sprint 49)
        //
        // Gate (all must hold to drop the sink):
        //   (a) sink is a JDBC exec method (prepareStatement / execute*)
        //   (b) sink argument is a single variable (the SQL string)
        //   (c) variable is assigned within 30 lines above from a
        //       string-concat RHS whose tokens are ONLY string literals and
        //       method calls (no bare-variable concat)
        //   (d) at least one literal token contains a `?` placeholder
        //       (parameterized value binding signal)
        //   (e) at least one method-call token names an in-file Java method
        //       whose body contains an inline `.matches("strict-anchored")`
        //       call plus a `throw` (regex-allowlist guard)
        //
        // Together (a)–(e) prove the SQL is parameterized for values with
        // identifier interpolation routed through a validated quoter.
        // Stage 13 (#163) handles the same shape inside `*Dialect` /
        // `*SqlBuilder` classes — this stage drops the class-name gate.
        if (language === 'java') {
            const sourceLines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                if (sink.type !== 'sql_injection')
                    return true;
                const method = sink.method ?? '';
                if (!SQL_EXEC_METHODS.has(method))
                    return true;
                const sinkLineText = sourceLines[sink.line - 1] ?? '';
                // Sink-call arg: take the first parenthesised arg of the method.
                const callArgs = extractJavaCallArgs(method, sinkLineText);
                if (!callArgs || callArgs.length === 0)
                    return true;
                const sqlVar = callArgs[0]?.trim() ?? '';
                let rhs = null;
                if (/^[A-Za-z_]\w*$/.test(sqlVar)) {
                    // Indirect form: SQL assigned to a named variable above the sink.
                    // Scan backward for the SQL variable's assignment.
                    const lo = Math.max(0, sink.line - 31);
                    const assignRe = new RegExp(JAVA_SQL_ASSIGN_RE_TEMPLATE.replace('SQLVAR', sqlVar));
                    for (let i = sink.line - 2; i >= lo; i--) {
                        const ln = sourceLines[i] ?? '';
                        const m = ln.match(assignRe);
                        if (m) {
                            rhs = m[1] ?? null;
                            break;
                        }
                    }
                }
                else if (/"[^"]*"/.test(sqlVar) && sqlVar.includes('+')) {
                    // Inline form (cognium-dev #214): SQL concat passed directly to the
                    // exec method. Treat the arg expression itself as the RHS and run
                    // gates (c)–(e) against it.
                    rhs = sqlVar;
                }
                if (!rhs)
                    return true;
                const tokens = splitJavaConcatTokens(rhs);
                if (tokens.length < 2)
                    return true; // single token = not a concat shape
                let hasPlaceholder = false;
                const methodCallNames = [];
                for (const tk of tokens) {
                    if (/^"(?:[^"\\]|\\.)*"$/.test(tk)) {
                        if (tk.includes('?'))
                            hasPlaceholder = true;
                        continue;
                    }
                    const callMatch = tk.match(/^([A-Za-z_]\w*)\s*\(/);
                    if (callMatch) {
                        methodCallNames.push(callMatch[1] ?? '');
                        continue;
                    }
                    // Any token that is neither a string literal nor a method call
                    // (e.g. a bare identifier) disqualifies this gate.
                    return true;
                }
                if (!hasPlaceholder)
                    return true;
                if (methodCallNames.length === 0)
                    return true;
                for (const mname of methodCallNames) {
                    const body = findJavaMethodBody(mname, sourceLines);
                    if (body && javaBodyHasInlineRegexAllowlistThrow(body))
                        return false;
                }
                return true;
            });
        }
        // Stage 15b — Java sql_injection: `.replaceAll(<pattern>, "?")` parameterization.
        // (cognium-ai#247 FP-1) The canonical named-param→placeholder rewrite
        //   conn.prepareStatement(namedParamQuery.replaceAll(PATTERN.pattern(), "?"))
        // converts every `:name` token to a `?` bind placeholder, so the query
        // structure becomes static and values bind later — a parameterized query,
        // not concatenated SQL. The replacement literal being placeholder-only
        // (`?` / `?,?`) is the proof; a real concat replacement (`"'" + x + "'"`)
        // is not a string literal and does not match.
        if (language === 'java') {
            const sourceLines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                if (sink.type !== 'sql_injection')
                    return true;
                if (!SQL_EXEC_METHODS.has(sink.method ?? ''))
                    return true;
                const sinkLineText = sourceLines[sink.line - 1] ?? '';
                return !REPLACE_ALL_TO_PLACEHOLDER_RE.test(sinkLineText);
            });
        }
        // Stage 15c — Java xss: response-builder `.body(x)` on a non-HTML response.
        // (cognium-ai#247 FP-2) Spring `ResponseEntity` / JAX-RS response builders'
        // `.body(...)` is content-negotiated — JSON by default for REST controllers
        // (`@RestController`, `produces=application/json`, `application/vnd.api+json`).
        // XSS requires an HTML browser context, so `.body(...)` is a sink only when
        // the response is explicitly text/html. If no `text/html` signal appears
        // anywhere in the file, drop `body`-method xss sinks. Conservative: any
        // text/html signal keeps them (avoids dropping a real HTML response).
        if (language === 'java' && !HTML_CONTENT_TYPE_RE.test(ctx.code)) {
            filtered = filtered.filter(sink => !(sink.type === 'xss' && sink.method === 'body'));
        }
        // Stage 15e — Java xss on a `System.out` / `System.err` print. See
        // JAVA_STDOUT_PRINT_RE above for why this is not CWE-79, and why it is a
        // drop rather than a retype to CWE-117.
        //
        // Scoped three ways so the real XSS writers are untouched:
        //   1. `xss` sinks only;
        //   2. only sinks with NO resolved class — `sink.class` records which
        //      pattern matched, so `undefined` means the classless `println` entry
        //      caught it. `PrintWriter.println` / `ServletOutputStream.println`
        //      resolve to their class and never reach this branch;
        //   3. only when the sink's own line actually prints via System.out/err.
        //
        // Known limitation of (3): a single line carrying BOTH a System.out print
        // and an unresolved real writer print would lose the latter. The sink
        // carries no column, and every other stage here judges on line text, so
        // this follows the existing convention rather than inventing a new one.
        //
        // A sink WITH a resolved class carries the receiver's type. It is dropped
        // only when that type is a PrintStream or a logger and neither the file
        // nor any other Java file of the project opens the response's output
        // stream (JAVA_NON_HTML_PRINT_RECEIVERS).
        if (language === 'java') {
            const sourceLines = ctx.code.split('\n');
            const writesResponseStream = this.javaOpensResponseStream
                || JAVA_RESPONSE_OUTPUT_STREAM_RE.test(ctx.code);
            filtered = filtered.filter(sink => {
                if (sink.type !== 'xss')
                    return true;
                if (sink.class !== undefined) {
                    return writesResponseStream || !JAVA_NON_HTML_PRINT_RECEIVERS.has(sink.class);
                }
                return !JAVA_STDOUT_PRINT_RE.test(sourceLines[sink.line - 1] ?? '');
            });
        }
        // Stage 15d — Java path_traversal: `if (x.contains("..")) throw/return`
        // reject-guard. (cognium-dev#269 CWE-22 review) A user path checked for a
        // `..` traversal token and rejected before any filesystem use cannot carry
        // a traversal payload past the guard — the Java analog of the Python
        // reject-guard sanitizer, but applied here as a sink drop so it reaches the
        // `generateFindings` scan path too (which is not sanitizer-aware). Drops a
        // path_traversal sink whose line references a variable reject-guarded
        // above (following one-hop `new File(BASE, x)` / `BASE + x` derivations).
        if (language === 'java') {
            const guardedLines = javaTraversalRejectGuardedLines(ctx.code);
            if (guardedLines.size > 0) {
                filtered = filtered.filter(sink => !(sink.type === 'path_traversal' && guardedLines.has(sink.line)));
            }
        }
        // Stage 15e — JS/TS ssrf: `.fetch(id)` SDK/ORM entity lookup, not the global
        // Web fetch. (skillsregistry#49) Drop a `fetch`-method ssrf sink whose call
        // has a non-global object receiver (`client.channels.fetch(id)`); keep bare
        // `fetch(url)` and `window`/`globalThis`/`self`/`global`.fetch (the real SSRF
        // shapes). Modelled HTTP clients keep firing via their class-scoped entries.
        if (['javascript', 'typescript'].includes(language)) {
            const sourceLines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                if (sink.type !== 'ssrf' || sink.method !== 'fetch')
                    return true;
                const sinkLineText = sourceLines[sink.line - 1] ?? '';
                if (FETCH_GLOBAL_RECEIVER_RE.test(sinkLineText))
                    return true;
                return !FETCH_MEMBER_RECEIVER_RE.test(sinkLineText);
            });
        }
        // Stage 15f3 — JS/TS: `.get` / `.all` / `.run` / `.each` / `.iterate` /
        // `.pluck` on a prepared statement take bound parameters, not SQL. The
        // `Connection` rows (sqlite3's `db.get(sql, …)`) also matched
        // `db.prepare(sql).get(...params)` (better-sqlite3, sqlite3's Statement),
        // so a request value passed as a `?` binding was a critical sql_injection
        // (dogfood 2026-11-01: a findings store). The receiver is a
        // statement when the call chains off `.prepare(…)` or is a variable
        // assigned from `.prepare(…)` in the file. The SQL text itself is the
        // argument of `prepare`, which this stage does not touch.
        if (['javascript', 'typescript'].includes(language)) {
            const lines = ctx.code.split('\n');
            const STATEMENT_METHODS = new Set(['get', 'all', 'run', 'each', 'iterate', 'pluck']);
            let statementVars = null;
            const isStatementVar = (name) => {
                if (statementVars === null) {
                    statementVars = new Set();
                    for (const m of ctx.code.matchAll(/(?:\b(?:const|let|var)\s+|\bthis\s*\.\s*|^\s*)([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?[\w$.]*\.\s*prepare\s*\(/gm))
                        statementVars.add(m[1]);
                }
                return statementVars.has(name);
            };
            filtered = filtered.filter(sink => {
                if (sink.type !== 'sql_injection' || !STATEMENT_METHODS.has(sink.method ?? ''))
                    return true;
                const method = sink.method;
                // The statement from the sink line until it ends and contains the call (a chain may span lines).
                const callRe = new RegExp(`\\.\\s*${method}\\s*\\(`);
                let stmt = lines[sink.line - 1] ?? '';
                for (let k = 0; k < 6 && !(callRe.test(stmt) && /[;)]\s*$/.test(stmt.replace(/\/\/.*$/, ''))); k++)
                    stmt += ' ' + (lines[sink.line + k] ?? '').trim();
                // `….prepare( … ).get(` — the prepare call's parentheses balanced across one nesting level.
                if (new RegExp(`\\.\\s*prepare\\s*\\((?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\)\\s*\\.\\s*${method}\\s*\\(`).test(stmt))
                    return false;
                const recv = new RegExp(`(?:\\bthis\\s*\\.\\s*)?([A-Za-z_$][\\w$]*)\\s*\\.\\s*${method}\\s*\\(`).exec(stmt);
                if (recv && isStatementVar(recv[1]))
                    return false;
                return true;
            });
        }
        // Stage 15f4 — JS/TS: Express `res.sendFile(p, { root })` /
        // `res.download(p, name, { root })` resolve `p` under `root` and refuse a
        // path that climbs out of it with `..`, so the file read stays inside that
        // directory. The options are an object literal with a `root` key, inline
        // in the call or bound to a name the call passes (`const options = { root:
        // path.join(__dirname, 'public') }`, as in Express's documentation). The
        // root itself must not come from the request: `{ root: req.query.base }`
        // confines nothing.
        if (['javascript', 'typescript'].includes(language)) {
            const lines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                if (sink.type !== 'path_traversal' || (sink.method !== 'sendFile' && sink.method !== 'download'))
                    return true;
                const call = calls.find(c => c.location.line === sink.line && c.method_name === sink.method
                    && (sink.callColumn === undefined || c.location.column === undefined || c.location.column === sink.callColumn));
                if (!call)
                    return true;
                return !call.arguments.some(a => {
                    if (a.position === 0)
                        return false;
                    const options = jsOptionsObject(lines, (a.expression ?? '').trim(), call.location.line);
                    if (!options)
                        return false;
                    const root = jsObjectProperty(options.text, 'root');
                    return root !== undefined
                        && !jsExpressionReadsTaint(root, options.text, options.startLine, options.endLine, constProp.tainted, executableSources);
                });
            });
        }
        // Stage 15f2 — JS/TS: spawn / spawnSync / execFile / execFileSync with a
        // fixed program (`process.execPath` or a string literal that is not a
        // shell), no `shell: true`, and no node `-e`/`--eval`/`-p`: the arguments
        // array reaches the program as argv and cannot become a command (dogfood
        // 2026-10-31: cognium-ai benchmark runners re-invoking node on a file).
        if (['javascript', 'typescript'].includes(language)) {
            const lines = ctx.code.split('\n');
            const FIXED_PROGRAM_EXEC = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync']);
            filtered = filtered.filter(sink => {
                if (sink.type !== 'command_injection' || !FIXED_PROGRAM_EXEC.has(sink.method ?? ''))
                    return true;
                let stmt = lines[sink.line - 1] ?? '';
                for (let k = 0; k < 8 && !/\)\s*;?\s*$/.test(stmt.replace(/\/\/.*$/, '')); k++) {
                    stmt += ' ' + (lines[sink.line + k] ?? '').trim();
                }
                const call = new RegExp(`\\b${sink.method}\\s*\\(\\s*([^,)]+)`).exec(stmt);
                if (!call)
                    return true;
                const program = call[1].trim();
                const literal = /^(['"`])([^'"`$]*)\1$/.exec(program);
                const fixed = program === 'process.execPath'
                    || (literal !== null && !SHELL_PROGRAM.test(literal[2]) && !runsArgvAsCommand(literal[2])); // #1066
                if (!fixed)
                    return true;
                if (SHELL_OPTION_ON.test(stmt))
                    return true;
                if (/['"`]-(?:e|p|-eval|-print)['"`]/.test(stmt))
                    return true;
                return false;
            });
        }
        // Stage 15g — JS/TS nosql: `.find(fn)` etc. is Array.prototype iteration,
        // not a Mongo query. (cognium-ai#279 R-2) Drop a `nosql_injection` sink on an
        // array method whose first argument is a function (arrow / `function`);
        // real `collection.find({query})` passes an object and is kept.
        if (['javascript', 'typescript'].includes(language)) {
            const sourceLines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                if (sink.type !== 'nosql_injection')
                    return true;
                if (!NOSQL_ARRAY_METHODS.has(sink.method ?? ''))
                    return true;
                // The predicate may start on the next line (`args.find(\n  (a) => …,\n)`,
                // cognium-dev#988): read the call up to its first argument.
                let sinkLineText = sourceLines[sink.line - 1] ?? '';
                for (let k = 0; k < 3 && /\(\s*$/.test(sinkLineText); k++) {
                    sinkLineText += ' ' + (sourceLines[sink.line + k] ?? '').trim();
                }
                if (FUNCTION_FIRST_ARG_RE.test(sinkLineText))
                    return false;
                // cognium-dev#1000 — `ancestors.find(meaningful)`: a named predicate
                // declared as a function in this file, or a receiver declared as an
                // array, is Array.prototype iteration too. A Mongo
                // `collection.find(query)` with a query variable keeps firing.
                const named = NAMED_ARRAY_PREDICATE_RE.exec(sinkLineText);
                if (named) {
                    const [, receiver, method, arg] = named;
                    if (NOSQL_ARRAY_METHODS.has(method) &&
                        (isDeclaredFunctionName(arg, sourceLines) || isDeclaredArrayName(receiver, sourceLines))) {
                        return false;
                    }
                }
                return true;
            });
        }
        // Stage 15h — JS/TS sql/nosql: ORM query-builder object argument.
        // (cognium-ai#279 R-1) Drop a sql/nosql injection sink whose call passes an
        // object literal with an ORM builder key (`where`/`select`/…) — a bound
        // parameter, not a raw query. Raw `db.query("… WHERE …")` has no `key:`
        // colon and is kept.
        if (['javascript', 'typescript'].includes(language)) {
            const sourceLines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                if (sink.type !== 'sql_injection' && sink.type !== 'nosql_injection')
                    return true;
                const sinkLineText = sourceLines[sink.line - 1] ?? '';
                return !ORM_BUILDER_KEY_RE.test(sinkLineText);
            });
        }
        // Stage 15h2 — JS/TS nosql: string type reject-guard. (cognium-dev#1172)
        // `if (typeof req.body.id !== 'string') { …; return }` before
        // `coll.update({ _id: req.body.id }, …)` rules out an operator object
        // (`{ $ne: … }`), the NoSQL injection itself. Drop the sink only when every
        // request-derived reference in the filter argument is guarded that way.
        if (['javascript', 'typescript'].includes(language)) {
            const sourceLines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                if (sink.type !== 'nosql_injection' || !sink.method)
                    return true;
                const arg0 = jsCallFirstArgText(sourceLines, sink.line, sink.method);
                if (arg0 === null)
                    return true;
                const refs = [...new Set([...arg0.matchAll(/\b(?:req|request)(?:\.[A-Za-z_$][\w$]*)+/g)].map(m => m[0]))];
                if (refs.length === 0)
                    return true;
                return !refs.every(ref => jsTypeofStringRejectGuarded(sourceLines, sink.line, ref));
            });
        }
        // Stage 15j — JS/TS ssrf: client-component file. (cognium-ai#279 R-3)
        // A fetch/axios call in a browser-rendered client component is not SSRF.
        // Gated on ext + positive client signal + no server signal (zero-FN).
        if (['javascript', 'typescript', 'tsx'].includes(language)) {
            const file = ctx.graph?.ir?.meta?.file ?? '';
            if (BROWSER_COMPONENT_EXT_RE.test(file) &&
                CLIENT_SIGNAL_RE.test(ctx.code) &&
                !SERVER_SIGNAL_RE.test(ctx.code)) {
                filtered = filtered.filter(sink => sink.type !== 'ssrf');
            }
        }
        // Stage 15i — JS/TS ssrf: fixed-host URL template. (cognium-ai#279 R-6)
        // Drop an ssrf sink whose line builds the URL from a template literal with a
        // literal host (only the path is interpolated).
        if (['javascript', 'typescript'].includes(language)) {
            const sourceLines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                if (sink.type !== 'ssrf')
                    return true;
                const sinkLineText = sourceLines[sink.line - 1] ?? '';
                if (FIXED_HOST_TEMPLATE_RE.test(sinkLineText))
                    return false;
                // `${API_BASE}/path` where API_BASE is bound once by `const` to a
                // literal origin: the authority is constant and closed by `/` (#680).
                for (const m of sinkLineText.matchAll(CONST_BASE_TEMPLATE_RE)) {
                    if (isConstLiteralOrigin(ctx.code, m[1]))
                        return false;
                }
                return true;
            });
        }
        // Stage 15k — JS/TS redos: `new RegExp(`…${CONST}…`)` whose every
        // interpolation is a module `const` bound to a string literal has a
        // constant pattern; a tainted subject alone is not ReDoS. (cognium-dev#681)
        if (['javascript', 'typescript'].includes(language)) {
            const sourceLines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                if (sink.type !== 'redos')
                    return true;
                const tpl = regExpTemplateArgument(ctx.code, sourceLines, sink.line);
                if (tpl === null)
                    return true;
                let pattern = tpl;
                let interpolations = 0;
                let allConst = true;
                // Replace each `${ NAME }` as written (whitespace inside the braces
                // included) by the const's literal value.
                pattern = pattern.replace(/\$\{([^}]*)\}/g, (_full, raw) => {
                    interpolations++;
                    const name = raw.trim();
                    if (!/^[A-Za-z_$][\w$]*$/.test(name)) {
                        allConst = false;
                        return '';
                    }
                    const value = constStringLiteralValue(ctx.code, name);
                    if (value === null) {
                        allConst = false;
                        return '';
                    }
                    return value;
                });
                if (interpolations === 0 || !allConst)
                    return true;
                // A constant pattern can still backtrack on a tainted subject.
                return NESTED_QUANTIFIER_RE.test(pattern);
            });
            filtered = filtered.filter(sink => {
                if (sink.type !== 'redos')
                    return true;
                return !jsRegexpPatternOnlyViaEscapeHelper(ctx.code, sourceLines, sink.line);
            });
        }
        // Stage 15f — JS/TS ssrf: anchored host allow-list reject-guard.
        // (skillsregistry#49b) A URL pinned to a fixed host set by an anchored
        // `^https://host/`.test(url) / url.startsWith("https://host/") reject-guard
        // (throw/return) before the request cannot target an arbitrary host, so it
        // is not SSRF. Applied as a sink drop (reaches the generateFindings scan path
        // too). Scheme-only guards (`^https?://`) are not credited — they don't
        // constrain the destination.
        if (['javascript', 'typescript'].includes(language)) {
            const guardedLines = jsSsrfHostGuardedLines(ctx.code);
            if (guardedLines.size > 0) {
                filtered = filtered.filter(sink => !(sink.type === 'ssrf' && guardedLines.has(sink.line)));
            }
        }
        // Stage 15f1 — JS/TS: anchored allowlist reject-guard on user input
        // (cognium-dev#1332 BenchProctor express_ts). `if (!/^tokens$/.test(x)) return`
        // before cmdi/xpathi/sqli/xss sinks drops the sink when the line references
        // the guarded (or one-hop derived) variable.
        if (['javascript', 'typescript'].includes(language)) {
            const allowlistGuarded = jsAnchoredAllowlistRejectGuardedLines(ctx.code);
            if (allowlistGuarded.size > 0) {
                const CREDITED = new Set([
                    'command_injection',
                    'xpath_injection',
                    'sql_injection',
                    'xss',
                    'unsafe_deserialization',
                    'code_injection',
                    'path_traversal',
                ]);
                filtered = filtered.filter(sink => !(CREDITED.has(sink.type) && allowlistGuarded.has(sink.line)));
            }
        }
        // Stage 15f2 — JS/TS ssrf: supertest drives an in-process Express app, not a
        // network URL (#1326). Drop the classless `request(app)` SSRF sink when the
        // callee is bound to `require('supertest')` / a default import from
        // supertest.
        if (['javascript', 'typescript'].includes(language)) {
            const supertestNames = jsSupertestRequestBindingNames(ctx.code);
            if (supertestNames.size > 0) {
                filtered = filtered.filter(sink => {
                    if (sink.type !== 'ssrf' || sink.method !== 'request')
                        return true;
                    const callee = (sink.code ?? '').match(/^([A-Za-z_$][\w$]*)\s*\(/);
                    if (callee && supertestNames.has(callee[1]))
                        return false;
                    return true;
                });
            }
        }
        // Stage 15k — C# sanitizer suppression (cognium-dev C#/.NET Phase-1).
        // C# rides the text-scan propagation, which is not sanitizer-aware; apply
        // sanitizers here (sink-type-aware, C#-scoped). Drop a sink when its line
        // inline-applies a sanitizer for that type, or when a variable on the sink
        // line has passed through a sanitizer for that type upstream.
        if (language === 'csharp') {
            const sourceLines = ctx.code.split('\n');
            const sanitizedByType = csharpSanitizedVarsByType(ctx.code);
            const csFields = new Set(ctx.graph.ir.types.flatMap(t => (t.fields ?? []).map(f => f.name)));
            const credit = new CSharpCredit(ctx.code, ctx.graph.ir.types.flatMap(t => t.methods));
            const csSeeds = mergedSources.flatMap(s => (s.variable ? [{ variable: s.variable, line: s.line }] : []));
            const fieldWritesByType = new Map();
            const fieldWritesFor = (type) => {
                let w = fieldWritesByType.get(type);
                if (!w) {
                    w = credit.fieldWrites(type, csFields);
                    fieldWritesByType.set(type, w);
                }
                return w;
            };
            // File-level XXE hardening (cognium-dev#272). `XmlResolver = null` and
            // `DtdProcessing = Prohibit|Ignore` are the documented XXE mitigations —
            // an external entity cannot resolve once either is set. Deterministic
            // config markers (not guard/dominator inference), so credit them
            // file-wide and drop `xxe` sinks, mirroring the file-level deserialization
            // safety gate. Conservative: on absence, the sink still fires.
            const xxeHardened = /\bXmlResolver\s*=\s*null\b/.test(ctx.code) ||
                /\bDtdProcessing\s*=\s*(?:DtdProcessing\s*\.\s*)?(?:Prohibit|Ignore)\b/.test(ctx.code);
            filtered = filtered.filter(sink => {
                if (sink.type === 'xxe' && xxeHardened)
                    return false;
                const sinkLineText = sourceLines[sink.line - 1] ?? '';
                // (a) inline sanitizer on the sink line, e.g. Html.Raw(HtmlEncode(x)),
                // built in or a same-file helper that returns a sanitized value (#518).
                const inlineSanitized = credit.sanitizes(sink.type, sinkLineText);
                // (a') the request goes to a constant host: input cannot move it (#518).
                if (sink.type === 'ssrf' && credit.fixedHostRequest(sink.line))
                    return false;
                // (b) a sink-line variable is sanitized-for-this-type upstream. Tested
                // per-var (not via extractSourceIdentifiers, which skips single-char
                // names) so `Html.Raw(s)` with a 1-letter var is covered.
                //
                // Locals are judged inside the sink's own method, in statement order
                // (#579). Fields keep the file-wide answer: they are the one kind of
                // name that can be sanitized in one method and read in another.
                const scoped = credit.sanitizedVarsAt(sink.type, sink.line);
                const fileWide = sanitizedByType.get(sink.type);
                const sanitizedVars = new Set(scoped);
                // A field is credited only when every write to it is credited; each
                // write is judged in its own method, one-line bodies included (#808).
                const fieldWrites = fieldWritesFor(sink.type);
                if (fileWide) {
                    for (const v of fileWide) {
                        if (csFields.has(v) && !fieldWrites.unsanitized.has(v))
                            sanitizedVars.add(v);
                    }
                }
                for (const v of fieldWrites.sanitized)
                    sanitizedVars.add(v);
                // (c) a check that dominates the sink proves the value inert: an
                // allowlist or numeric check, or for ssrf a host allowlist (#518).
                for (const v of credit.guardedVarsAt(sink.type, sink.line))
                    sanitizedVars.add(v);
                // (d) a StringBuilder written only with literals and credited values.
                for (const v of credit.safeBuilders(sanitizedVars, sink.line))
                    sanitizedVars.add(v);
                // Match against what the sink receives, not a guard condition in
                // front of it on the same line.
                const received = credit.sinkText(sink.line);
                const covered = inlineSanitized ||
                    [...sanitizedVars].some(v => new RegExp(`(?<![\\w])${escapeRegex(v)}(?![\\w])`).test(received));
                // A sanitizer covers the operand it is applied to, not the whole
                // call: `Write(HtmlEncode(a) + b)` still receives `b` raw.
                return !covered || credit.rawTaintReaches(sink.type, sink.line, sanitizedVars, csSeeds);
            });
        }
        // Stage 15k' — C# `Content(body, contentType)` serves HTML only when the
        // content type is HTML (cognium-dev#580). The `Content` xss sink stays when
        // at least one `Content` call on its line is the controller helper with an
        // HTML or unknown content type.
        if (language === 'csharp') {
            const csContentLines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                if (sink.type !== 'xss' || sink.method !== 'Content')
                    return true;
                const contentCalls = callsByLine.get(sink.line)?.filter(c => c.method_name === 'Content') ?? [];
                // The call must also sit in a type that can inherit the MVC helper (#580).
                return contentCalls.length === 0 || contentCalls.some(c => csharpContentCallInheritsHelper(c, ctx.graph.ir.types, csContentLines) && csharpContentServesHtml(c));
            });
        }
        // Stage 15k'' — Rust `.body(x)` with a literal non-HTML content type is
        // data, not markup (cognium-dev#478). The xss sink stays unless every
        // `body` call on its line sits on a chain that declared such a type.
        if (language === 'rust') {
            filtered = filtered.filter(sink => {
                if (sink.type !== 'xss' || sink.method !== 'body')
                    return true;
                const bodyCalls = callsByLine.get(sink.line)?.filter(c => c.method_name === 'body') ?? [];
                return bodyCalls.length === 0 || !bodyCalls.every(rustBodyDeclaresNonHtmlType);
            });
        }
        // Stage 15n — rust ssrf: format! with a literal origin and a single `{}` path
        // slot (cognium-dev#922). Same intent as Stage 15i/15m: the host is fixed at
        // compile time, so taint in the path cannot redirect the request.
        if (language === 'rust') {
            filtered = filtered.filter(sink => {
                if (sink.type !== 'ssrf')
                    return true;
                return !rustSsrfRequestUsesFixedHostFormat(ctx.code, sink.line);
            });
        }
        // Stage 15m — bash ssrf: fixed-host URL word (cognium-dev#495, #669).
        // The bash analogue of Stage 15i: `curl -- "https://api.example.com/${p}"`
        // can only reach the literal host, whatever `$p` holds. Every word on the
        // line that expands a variable must be such a URL; a word like `"$url"`,
        // `"https://${host}/x"` or `"https://api.example.com${p}"` (no `/` to
        // close the authority, so `$p` may be `@evil.com`) keeps the sink.
        if (language === 'bash') {
            const sourceLines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                if (sink.type !== 'ssrf')
                    return true;
                const words = (sourceLines[sink.line - 1] ?? '').match(/"[^"]*"|'[^']*'|[^\s"']+/g) ?? [];
                const expanding = words.filter(w => !w.startsWith("'") && w.includes('$'));
                // Unquoted (`https://h/$p`), the expansion is word-split, so `$p`
                // can add a second URL or a flag: only a double-quoted word counts.
                return expanding.length === 0 ||
                    !expanding.every(w => w.startsWith('"') && BASH_FIXED_HOST_URL_RE.test(w.slice(1, -1)));
            });
        }
        // Stage 15l — C# ssrf: HttpClient with a constant BaseAddress and a
        // relative request path. (cognium-dev#286 D)
        //
        // The C# analogue of Stage 15i above (JS fixed-host URL template): when the
        // host is a compile-time constant, attacker input can only extend the path,
        // so the request cannot be redirected to another host.
        //
        //   var client = new HttpClient { BaseAddress = new Uri("https://api.internal/") };
        //   await client.GetAsync("lookup/" + Uri.EscapeDataString(input));   // not ssrf
        //
        // Three conditions, and each one is load-bearing:
        //
        //  (a) `BaseAddress` is assigned a *string-literal* Uri. `new Uri(input)`
        //      means the attacker chooses the host, which is a worse bug than the
        //      one being suppressed here — it must keep firing.
        //  (b) the sink call's receiver is that same client variable.
        //  (c) the argument starts with a *string literal* that is neither absolute
        //      (`http://`, `https://`) nor protocol-relative (`//host`). This is
        //      the subtle one: .NET **ignores BaseAddress entirely when the request
        //      URI is absolute**, so `client.GetAsync(input)` with a bare tainted
        //      variable is still a genuine SSRF — the attacker supplies
        //      `https://evil.example` and the base is discarded. Only a literal
        //      relative prefix proves the attacker cannot reach the host position,
        //      the same reasoning as the same-origin literal prefix in #284 d1.
        if (language === 'csharp') {
            const sourceLines = ctx.code.split('\n');
            // (a) client variables whose BaseAddress is a constant Uri.
            const constBaseClients = new Set();
            // `new HttpClient(handler) { BaseAddress = new System.Uri("…") }` counts
            // too: constructor arguments and the qualified `System.Uri` (#518).
            const declRe = /\b(?:var|HttpClient)\s+([A-Za-z_]\w*)\s*=\s*new\s+HttpClient\s*(?:\([^)]*\)\s*)?\{[^}]*\bBaseAddress\s*=\s*new\s+(?:System\s*\.\s*)?Uri\s*\(\s*(?:@?"[^"]*"|\$?"[^"{}]*")\s*\)/;
            for (const line of sourceLines) {
                const m = declRe.exec(line);
                if (m)
                    constBaseClients.add(m[1]);
            }
            if (constBaseClients.size > 0) {
                // (c) the argument's leading string literal must be a relative path.
                const relativeLiteralArgRe = /\.\s*(?:Get|Post|Put|Patch|Delete|Send|GetString|GetByteArray|GetStream)\w*Async\s*\(\s*(?:@?\$?)"([^"]*)"/;
                filtered = filtered.filter(sink => {
                    if (sink.type !== 'ssrf')
                        return true;
                    const text = sourceLines[sink.line - 1] ?? '';
                    // (b) receiver must be a constant-base client.
                    let onConstClient = false;
                    for (const v of constBaseClients) {
                        if (new RegExp(`(?<![\\w])${escapeRegex(v)}\\s*\\.`).test(text)) {
                            onConstClient = true;
                            break;
                        }
                    }
                    if (!onConstClient)
                        return true;
                    let m = relativeLiteralArgRe.exec(text);
                    if (!m) {
                        // The path was built into a variable first:
                        //   var relative = "lookup/" + Uri.EscapeDataString(input);
                        //   await client.GetAsync(relative);
                        const arg = /Async\s*\(\s*([A-Za-z_]\w*)\s*[,)]/.exec(text)?.[1];
                        if (arg) {
                            const assigned = new RegExp(`\\b${escapeRegex(arg)}\\s*=\\s*(?:@?\\$?)"([^"]*)"`);
                            for (let i = sink.line - 2; i >= 0 && !m; i--)
                                m = assigned.exec(sourceLines[i] ?? '');
                        }
                    }
                    if (!m)
                        return true; // no leading literal — keep
                    const lit = m[1];
                    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(lit))
                        return true; // absolute URI
                    if (lit.startsWith('//'))
                        return true; // protocol-relative
                    return false; // fixed host, relative path
                });
            }
        }
        // Stage 16 — JS log_injection (CWE-117) sanitizer suppression.
        // (cognium-dev #216 sanitizer-wrapped FP — Sprint 52)
        //
        // Gate (any suppresses the sink):
        //   (a) sink line contains an inline call to a known CRLF-stripping
        //       helper (stripCrlf, sanitizeLogValue, .replace(/[\r\n]/g, ''))
        //   (b) sink line references a variable assigned within 30 lines
        //       above from a sanitizer-pattern RHS
        if (['javascript', 'typescript'].includes(language)) {
            const sourceLines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                if (sink.type !== 'log_injection')
                    return true;
                const sinkLineText = sourceLines[sink.line - 1] ?? '';
                if (JS_LOG_INJECTION_SANITIZERS.some(p => p.test(sinkLineText)))
                    return false;
                const varNames = extractSourceIdentifiers(sinkLineText);
                for (const v of varNames) {
                    if (isAssignedFromSanitizerPattern(sourceLines, sink.line, v, JS_LOG_INJECTION_SANITIZERS)) {
                        return false;
                    }
                }
                return true;
            });
        }
        // Stage 17 — Python ldap_injection (CWE-90) regex-strip wrapper
        // recognition. (cognium-dev #216 sanitizer-wrapped FP — Sprint 52)
        //
        // Scan file for module-level wrapper functions whose body is
        //   return re.sub(r"[<class>]", "", <param>)
        // where the character class contains at least three of the LDAP filter
        // metacharacters ( ) = * \. Treat such wrappers (plus the built-in
        // `escape_filter_chars` / `filter_format`) as LDAP sanitizers.
        //
        // Gate (any suppresses the sink):
        //   (a) sink line contains a direct call to a known LDAP sanitizer
        //   (b) sink line references a variable assigned within 30 lines above
        //       from a known LDAP sanitizer call
        if (language === 'python') {
            const sourceLines = ctx.code.split('\n');
            const wrappers = findPythonLdapStripWrappers(sourceLines);
            const allLdapSanitizers = [...PY_BUILTIN_LDAP_SANITIZERS, ...wrappers];
            if (allLdapSanitizers.length > 0) {
                const ldapPatterns = allLdapSanitizers.map(name => new RegExp(`\\b${escapeRegex(name)}\\s*\\(`));
                filtered = filtered.filter(sink => {
                    if (sink.type !== 'ldap_injection')
                        return true;
                    const sinkLineText = sourceLines[sink.line - 1] ?? '';
                    if (ldapPatterns.some(p => p.test(sinkLineText)))
                        return false;
                    const varNames = extractSourceIdentifiers(sinkLineText);
                    for (const v of varNames) {
                        if (isAssignedFromSanitizerPattern(sourceLines, sink.line, v, ldapPatterns)) {
                            return false;
                        }
                    }
                    return true;
                });
            }
        }
        // Stage 18 — Python xxe (CWE-611) parser-variable / wrapper recognition.
        // (cognium-dev #216 sanitizer-wrapped FP — Sprint 52)
        //
        // When an xxe sink (fromstring/parse/etc.) appears within the same
        // enclosing function as an `XMLParser(...resolve_entities=False...)`
        // constructor, the parser is hardened and the sink is safe. Covers:
        //   - wrapper functions (`def safe_parse(...): parser = XMLParser(...);
        //     return ET.fromstring(b, parser)`) — sink inside wrapper body
        //   - class methods (`def parse_direct(self): parser = XMLParser(...);
        //     return ET.fromstring(self.xml, parser)`)
        //
        // Scope safety: the backward scan stops at the first `def` line so the
        // safe parser in a sibling/preceding function never suppresses an unsafe
        // sink in a different function. Recall lock: `XMLParser(resolve_entities
        // =True)` does NOT match the hardened regex, so /wrong /fake routes
        // (which build their own unsafe parsers) still fire.
        if (language === 'python') {
            const sourceLines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                if (sink.type !== 'xxe')
                    return true;
                const lookback = 30;
                const lo = Math.max(0, sink.line - 1 - lookback);
                for (let i = sink.line - 2; i >= lo; i--) {
                    const ln = sourceLines[i] ?? '';
                    if (PY_XML_PARSER_HARDENED_RE.test(ln))
                        return false;
                    // Function boundary: stop scanning when we leave the sink's
                    // enclosing def, so a hardened parser in a sibling function never
                    // suppresses an unsafe sink in this function.
                    if (/^\s*def\s+\w+\s*\(/.test(ln))
                        break;
                }
                return true;
            });
        }
        // Stage 19 — Python sql_injection regex-allowlist-quoter wrapper
        // suppression. (cognium-dev #215 — Sprint 53; port of Java Stage 15)
        //
        // Gate (all must hold to drop the sink):
        //   (a) sink method is cursor.execute / cursor.executemany
        //   (b) sink first arg is an f-string (`f"…{x}…"`) with ≥1 interpolation
        //   (c) every `{…}` interpolation is a literal OR a bare identifier
        //       whose assignment within 30 lines above is `<helper>(<arg>)`
        //       — an in-file helper call
        //   (d) the f-string literal segments contain a bind placeholder
        //       (`?`, `%s`, or `:name`)
        //   (e) at least one such helper's body contains `re.fullmatch(<allowlist>,…)`
        //       (or anchored `re.match(^…$,…)`) AND a `raise` statement
        //
        // Together (a)–(e) prove the SQL is parameterized for values with
        // identifier interpolation routed through a validated quoter.
        if (language === 'python') {
            const sourceLines = ctx.code.split('\n');
            filtered = filtered.filter(sink => {
                if (sink.type !== 'sql_injection')
                    return true;
                const method = sink.method ?? '';
                if (!PY_SQL_EXEC_METHODS.has(method))
                    return true;
                const sinkLineText = sourceLines[sink.line - 1] ?? '';
                // Find the f-string first argument: f"…" or f'…'
                const fstrMatch = sinkLineText.match(/\bf"((?:[^"\\]|\\.)*)"|\bf'((?:[^'\\]|\\.)*)'/);
                if (!fstrMatch)
                    return true;
                const fstrBody = fstrMatch[1] ?? fstrMatch[2] ?? '';
                const { literals, interps } = splitPyFstringTokens(fstrBody);
                if (interps.length === 0)
                    return true;
                // Gate (d): bind placeholder in literal segments
                if (!literals.some(lit => PY_BIND_PLACEHOLDER_RE.test(lit)))
                    return true;
                // Gate (c) + (e): every interpolation must be a literal or
                // resolve through an in-file helper with the regex-allowlist+raise
                // shape. At least one helper match is required.
                let sawHelperWithGuard = false;
                for (const interp of interps) {
                    const t = interp.trim();
                    if (t === '')
                        return true;
                    // Literal-shape interp: bare number / quoted string — accept.
                    if (/^-?\d+$/.test(t) || /^"(?:[^"\\]|\\.)*"$/.test(t) || /^'(?:[^'\\]|\\.)*'$/.test(t)) {
                        continue;
                    }
                    // Direct in-line helper call: `{helper(arg)}` — extract name.
                    let helperName;
                    const directCall = t.match(/^([A-Za-z_]\w*)\s*\(/);
                    if (directCall) {
                        helperName = directCall[1] ?? null;
                    }
                    else if (/^[A-Za-z_]\w*$/.test(t)) {
                        // Bare identifier — scan backward for assignment from helper call.
                        helperName = findPythonAssignedHelperCall(t, sink.line, sourceLines);
                        if (helperName === null)
                            return true;
                    }
                    else {
                        // Any other expression shape (attribute access, arithmetic,
                        // method chain) disqualifies — too permissive otherwise.
                        return true;
                    }
                    const body = findPythonFunctionBody(helperName, sourceLines);
                    if (body && pythonBodyHasInlineRegexAllowlistRaise(body)) {
                        sawHelperWithGuard = true;
                    }
                }
                if (!sawHelperWithGuard)
                    return true;
                return false;
            });
        }
        // Stage 19b — Python command/code injection: inline `re.fullmatch` reject-guard
        // (#1347 interop IL-77 safe py→node mirror).
        if (language === 'python') {
            const guardedLines = pythonFullmatchRejectGuardedLines(ctx.code);
            if (guardedLines.size > 0) {
                const CREDITED = new Set(['command_injection', 'code_injection']);
                filtered = filtered.filter(sink => !(CREDITED.has(sink.type) && guardedLines.has(sink.line)));
            }
        }
        return { sources, sinks: filtered, sanitizers };
    }
}
// ---------------------------------------------------------------------------
// Sprint 52 helpers — shared sanitizer-assignment backward scan utilities.
// ---------------------------------------------------------------------------
/**
 * Escape regex metacharacters in an identifier or literal for use inside a
 * RegExp template. Identifiers from `def NAME(...)` matches are already
 * `[A-Za-z_]\w*`-restricted, but kept defensively.
 */
function escapeRegex(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
/**
 * Reserved keywords across JS/TS/Python that should not be treated as
 * source-identifier candidates by `extractSourceIdentifiers`.
 */
const RESERVED_KEYWORDS = new Set([
    // JS/TS
    'if', 'else', 'return', 'const', 'let', 'var', 'function', 'class', 'new',
    'this', 'for', 'while', 'do', 'break', 'continue', 'switch', 'case',
    'default', 'try', 'catch', 'finally', 'throw', 'typeof', 'instanceof',
    'in', 'of', 'await', 'async', 'import', 'export', 'from', 'as', 'void',
    'null', 'undefined', 'true', 'false', 'super', 'extends', 'static',
    // Python
    'def', 'lambda', 'yield', 'pass', 'with', 'global', 'nonlocal', 'and',
    'or', 'not', 'is', 'None', 'True', 'False', 'raise', 'except', 'elif',
    'self', 'cls', 'print',
    // Common stdlib roots that show up everywhere and would balloon scans.
    'console', 'req', 'res', 'request', 'response',
]);
/**
 * Extract identifier-shaped tokens from a source line. Skips keywords and
 * single-character names. Used by Stages 16-17 to find candidate variables
 * whose assignment lines should be scanned backward.
 */
function extractSourceIdentifiers(text) {
    const out = [];
    const re = /\b([A-Za-z_]\w+)\b/g;
    let m;
    while ((m = re.exec(text)) !== null) {
        const name = m[1];
        if (!RESERVED_KEYWORDS.has(name))
            out.push(name);
    }
    return out;
}
/**
 * Scan upward from `sinkLine` (1-based) for an assignment to `varName`. If
 * the RHS of that assignment matches any of the supplied sanitizer regexes,
 * return true. Stops at the first assignment found (no `varName` reassignment
 * tracking — a benign reassignment after a tainted one is the common shape,
 * so first-assignment-found-above-the-sink is the precision-correct choice).
 *
 * Shared by Stages 16 (JS log_injection) and 17 (Python ldap_injection).
 */
function isAssignedFromSanitizerPattern(sourceLines, sinkLine, varName, sanitizerPatterns, lookback = 30) {
    const escapedVar = escapeRegex(varName);
    // Match `[<keyword>?] varName = <rhs>` for both JS (`const|let|var`) and
    // Python (bare assignment) shapes.
    const assignRe = new RegExp(`(?:\\b(?:const|let|var|final|String)\\s+)?\\b${escapedVar}\\s*=\\s*(.+)`);
    // Scope boundary: stop at a function declaration so a sibling function's
    // assignment to the same variable name never crosses scope.
    const fnBoundaryRe = /^\s*(?:def\s+\w+\s*\(|function\s+\w+\s*\(|\w+\s*[:=]\s*(?:async\s+)?\(?[^)]*\)?\s*=>)/;
    const lo = Math.max(0, sinkLine - 1 - lookback);
    for (let i = sinkLine - 2; i >= lo; i--) {
        const ln = sourceLines[i] ?? '';
        const m = ln.match(assignRe);
        if (m) {
            const rhs = (m[1] ?? '').trim();
            return sanitizerPatterns.some(p => p.test(rhs));
        }
        if (fnBoundaryRe.test(ln))
            break;
    }
    return false;
}
/**
 * Find module-level Python functions whose body is a single
 * `return re.sub(r"[<class>]", "", param)` line where the character class
 * contains at least three of the LDAP filter metacharacters `( ) = * \`.
 *
 * Returns the function names. Conservative scan window: looks at the first
 * three non-blank lines after the `def` to find the `return re.sub(...)`.
 */
function findPythonLdapStripWrappers(sourceLines) {
    const out = [];
    for (let i = 0; i < sourceLines.length; i++) {
        const defMatch = sourceLines[i].match(PY_DEF_RE);
        if (!defMatch)
            continue;
        const fnName = defMatch[1];
        const param = defMatch[2];
        // Scan next non-blank/comment line for the return re.sub(...) pattern.
        for (let j = i + 1; j < Math.min(i + 4, sourceLines.length); j++) {
            const body = sourceLines[j];
            if (/^\s*$/.test(body) || /^\s*#/.test(body))
                continue;
            const ret = body.match(PY_LDAP_STRIP_RETURN_RE);
            if (!ret)
                break;
            const charClass = ret[1];
            const argName = ret[2];
            if (argName !== param)
                break;
            const metaCount = PY_LDAP_METACHARS.filter(c => charClass.includes(c)).length;
            if (metaCount >= 3)
                out.push(fnName);
            break;
        }
    }
    return out;
}
// ---------------------------------------------------------------------------
// Stage 19 (#215) Python helpers — f-string interp split, function body
// scan via indent depth, and inline regex-allowlist+raise recognition.
// ---------------------------------------------------------------------------
/**
 * Stage 19 (#215) — split a Python f-string body into literal segments and
 * brace interpolations. Returns parallel arrays. Conservative: only flat
 * `{<expr>}` interpolations are recognised (no nested f-strings, no
 * format-specs after `:` since `:` overlaps with named-bind placeholders).
 * Escape sequence `{{`/`}}` is preserved as literal text.
 */
function splitPyFstringTokens(body) {
    const literals = [];
    const interps = [];
    let i = 0;
    let cur = '';
    while (i < body.length) {
        const ch = body[i] ?? '';
        if (ch === '{' && body[i + 1] === '{') {
            cur += '{';
            i += 2;
            continue;
        }
        if (ch === '}' && body[i + 1] === '}') {
            cur += '}';
            i += 2;
            continue;
        }
        if (ch === '{') {
            literals.push(cur);
            cur = '';
            i++;
            let depth = 1;
            let expr = '';
            while (i < body.length && depth > 0) {
                const ch2 = body[i] ?? '';
                if (ch2 === '{') {
                    depth++;
                    expr += ch2;
                    i++;
                    continue;
                }
                if (ch2 === '}') {
                    depth--;
                    if (depth === 0) {
                        i++;
                        break;
                    }
                    expr += ch2;
                    i++;
                    continue;
                }
                expr += ch2;
                i++;
            }
            // Strip any trailing format-spec (after `:` at depth 0) — but only
            // when there's a non-trivial spec so we don't false-strip identifiers
            // containing `:` (which shouldn't happen syntactically anyway).
            const colonIdx = expr.indexOf(':');
            const interp = colonIdx >= 0 ? expr.substring(0, colonIdx) : expr;
            interps.push(interp);
            continue;
        }
        cur += ch;
        i++;
    }
    literals.push(cur);
    return { literals, interps };
}
/**
 * Stage 19 (#215) — find the helper-name assigned to `varName` within 30
 * lines above `sinkLine` (1-based). Returns the helper function name if
 * the RHS is a bare `helper(<arg>)` call, otherwise null.
 */
function findPythonAssignedHelperCall(varName, sinkLine, sourceLines) {
    if (!/^[A-Za-z_]\w*$/.test(varName))
        return null;
    const lo = Math.max(0, sinkLine - 31);
    const assignRe = new RegExp(`^\\s*${varName}\\s*=\\s*([A-Za-z_]\\w*)\\s*\\(`);
    for (let i = sinkLine - 2; i >= lo; i--) {
        const ln = sourceLines[i] ?? '';
        const m = ln.match(assignRe);
        if (m)
            return m[1] ?? null;
    }
    return null;
}
/**
 * Stage 19 (#215) — locate a Python function body by name using indent
 * depth. Returns the body lines (between the `def` and the first line whose
 * indent is ≤ the `def` line's indent) or null when not found.
 *
 * Conservative textual scan — does not handle decorators across multiple
 * lines or nested functions with the same name. Sufficient for the
 * regex-allowlist guard recognition.
 */
function findPythonFunctionBody(funcName, sourceLines) {
    if (!/^[A-Za-z_]\w*$/.test(funcName))
        return null;
    const sigRe = new RegExp(`^(\\s*)def\\s+${funcName}\\s*\\(`);
    for (let i = 0; i < sourceLines.length; i++) {
        const ln = sourceLines[i] ?? '';
        const m = ln.match(sigRe);
        if (!m)
            continue;
        const baseIndent = (m[1] ?? '').length;
        const body = [];
        for (let j = i + 1; j < sourceLines.length; j++) {
            const ln2 = sourceLines[j] ?? '';
            if (ln2.trim() === '') {
                body.push(ln2);
                continue;
            }
            const indentMatch = ln2.match(/^(\s*)/);
            const indent = (indentMatch?.[1] ?? '').length;
            if (indent <= baseIndent)
                break;
            body.push(ln2);
        }
        return body;
    }
    return null;
}
/**
 * Stage 19 (#215) — true if the Python function body contains
 *   `re.fullmatch(r"<strict-anchored-regex>", …)`  OR
 *   `re.match(r"^<…>$", …)`
 * AND a `raise` statement. The two need not be in the same `if`; the
 * combination proves the parameter is validated and any non-allowlisted
 * input terminates execution before the function returns.
 */
function pythonBodyHasInlineRegexAllowlistRaise(bodyLines) {
    // Strip inline `# …` comments from each line so words like "raise" or
    // `re.fullmatch` appearing in commentary don't trigger a false guard
    // detection. Conservative: this does not handle `#` inside string
    // literals, but the surrounding code already operates on textual lines
    // and the false-suppression risk from a `#` inside a string is bounded
    // by the other gates (must also have anchored regex + bind placeholder).
    const stripped = bodyLines.map(ln => ln.replace(/#.*$/, ''));
    const text = stripped.join('\n');
    if (!/\braise\s+/.test(text))
        return false;
    PY_INLINE_FULLMATCH_RE.lastIndex = 0;
    let m;
    while ((m = PY_INLINE_FULLMATCH_RE.exec(text)) !== null) {
        if (isImplicitlyAnchoredAllowlistRegex(m[1] ?? ''))
            return true;
    }
    PY_INLINE_MATCH_ANCHORED_RE.lastIndex = 0;
    while ((m = PY_INLINE_MATCH_ANCHORED_RE.exec(text)) !== null) {
        if (isImplicitlyAnchoredAllowlistRegex(m[1] ?? ''))
            return true;
    }
    return false;
}
/**
 * Evaluate a simple arithmetic expression containing only digits, spaces, and
 * the operators +, -, *, /, and parentheses. Uses a recursive descent parser
 * so no dynamic code execution (Function / eval) is needed.
 */
function evalArithmetic(input) {
    let pos = 0;
    const len = input.length;
    function peek() { return input[pos] ?? ''; }
    function consume() { return input[pos++] ?? ''; }
    function skipWs() { while (pos < len && input[pos] === ' ')
        pos++; }
    function parseNumber() {
        skipWs();
        const chars = [];
        if (peek() === '-') {
            chars.push(consume());
        }
        while (pos < len && /[\d.]/.test(input[pos]))
            chars.push(consume());
        if (chars.length === 0 || (chars.length === 1 && chars[0] === '-'))
            return null;
        const n = parseFloat(chars.join(''));
        return isFinite(n) ? n : null;
    }
    function parseFactor() {
        skipWs();
        if (peek() === '(') {
            consume(); // '('
            const val = parseExpr();
            skipWs();
            if (peek() === ')')
                consume();
            return val;
        }
        return parseNumber();
    }
    function parseTerm() {
        let left = parseFactor();
        if (left === null)
            return null;
        while (true) {
            skipWs();
            const op = peek();
            if (op !== '*' && op !== '/')
                break;
            consume();
            const right = parseFactor();
            if (right === null)
                return null;
            left = op === '*' ? left * right : (right === 0 ? null : left / right);
            if (left === null)
                return null;
        }
        return left;
    }
    function parseExpr() {
        let left = parseTerm();
        if (left === null)
            return null;
        while (true) {
            skipWs();
            const op = peek();
            if (op !== '+' && op !== '-')
                break;
            consume();
            const right = parseTerm();
            if (right === null)
                return null;
            left = op === '+' ? left + right : left - right;
        }
        return left;
    }
    if (!/^[\d\s+\-*/().]+$/.test(input))
        return null;
    const result = parseExpr();
    skipWs();
    return pos === input.length ? result : null;
}
function evaluateSimpleExpression(expr, symbols) {
    let evaluated = expr;
    for (const [name, val] of symbols) {
        if (val.type === 'int' || val.type === 'float') {
            const regex = new RegExp(`\\b${name}\\b`, 'g');
            evaluated = evaluated.replace(regex, String(val.value));
        }
    }
    const result = evalArithmetic(evaluated);
    if (result !== null && !isNaN(result))
        return String(Math.floor(result));
    return expr;
}
const ARGUMENT_IDENT_SKIP = new Set(['new', 'true', 'false', 'null', 'this', 'super']);
/** True when `+` appears outside string literals (a concatenation, not a quoted plus). */
function isStringConcat(expression) {
    return expression.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, ' ').includes('+');
}
/** Identifiers in an argument, ignoring text inside string literals. */
function argumentIdentifiers(expression) {
    const stripped = expression.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, ' ');
    const found = stripped.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) ?? [];
    const out = [];
    for (const id of found) {
        if (ARGUMENT_IDENT_SKIP.has(id))
            continue;
        if (!out.includes(id))
            out.push(id);
    }
    return out;
}
/** Split a Java string concat on top-level `+` (outside literals and parens). */
function topLevelConcatOperands(expression) {
    const parts = [];
    let depth = 0;
    let quote = null;
    let escaped = false;
    let start = 0;
    for (let i = 0; i < expression.length; i++) {
        const c = expression[i];
        if (quote) {
            if (escaped) {
                escaped = false;
                continue;
            }
            if (c === '\\') {
                escaped = true;
                continue;
            }
            if (c === quote)
                quote = null;
            continue;
        }
        if (c === '"' || c === "'") {
            quote = c;
            continue;
        }
        if (c === '(')
            depth++;
        else if (c === ')')
            depth--;
        else if (c === '+' && depth === 0) {
            parts.push(expression.slice(start, i));
            start = i + 1;
        }
    }
    parts.push(expression.slice(start));
    return parts;
}
function concatOperandVariableNames(expr, sanitizers, sinkType) {
    const out = [];
    for (const operand of topLevelConcatOperands(expr)) {
        const trimmed = operand.trim();
        if (isStringLiteralExpression(trimmed))
            continue;
        let ids = argumentIdentifiers(trimmed);
        if (sanitizers && sanitizers.length > 0 && sinkType) {
            ids = ids.filter(varName => {
                const wrappedOnly = identifierOutsideSanitizerCallsInConcatOperand(varName, trimmed, sanitizers, sinkType);
                return wrappedOnly !== false;
            });
        }
        for (const id of ids) {
            if (!out.includes(id))
                out.push(id);
        }
    }
    return out;
}
function isStringLiteralExpression(expr) {
    const trimmed = expr.trim();
    if (trimmed.length < 2)
        return false;
    const quote = trimmed[0];
    if (quote !== '"' && quote !== "'")
        return false;
    // Walk to find where the leading quoted string ends, honoring backslash escapes.
    // If the closing quote is the last character, this is a pure string literal.
    // Otherwise it's a compound expression like `"a" + u + "b"` that just happens to
    // begin and end with a quote — those must NOT be treated as literal (cognium-dev#63).
    let i = 1;
    while (i < trimmed.length) {
        const c = trimmed[i];
        if (c === '\\') {
            i += 2;
            continue;
        }
        if (c === quote)
            return i === trimmed.length - 1;
        i++;
    }
    return false; // unterminated string literal — be conservative
}
function filterCleanArraySinks(sinks, calls, taintedArrayElements, symbols) {
    const callsByLine = new Map();
    for (const call of calls) {
        const existing = callsByLine.get(call.location.line) ?? [];
        existing.push(call);
        callsByLine.set(call.location.line, existing);
    }
    return sinks.filter(sink => {
        const callsAtSink = callsByLine.get(sink.line) ?? [];
        for (const call of callsAtSink) {
            for (const arg of call.arguments) {
                const arrayAccess = parseJavaArrayAccessExpression(arg.expression);
                if (arrayAccess) {
                    let indexKey = arrayAccess.indexKey;
                    indexKey = evaluateSimpleExpression(indexKey, symbols);
                    const taintedIndices = taintedArrayElements.get(arrayAccess.arrayName);
                    if (taintedIndices !== undefined) {
                        const isTainted = taintedIndices.has(indexKey) || taintedIndices.has('*');
                        if (!isTainted)
                            return false;
                    }
                }
            }
        }
        return true;
    });
}
export function filterCleanVariableSinks(sinks, calls, taintedVars, symbols, dfg, sanitizedVars, synchronizedLines, language, sanitizedVarUncovered, sanitizers) {
    const fieldNames = new Set();
    if (dfg) {
        for (const def of dfg.defs) {
            if (def.kind === 'field')
                fieldNames.add(def.variable);
        }
    }
    const callsByLine = new Map();
    for (const call of calls) {
        const existing = callsByLine.get(call.location.line) ?? [];
        existing.push(call);
        callsByLine.set(call.location.line, existing);
    }
    return sinks.filter(sink => {
        const callsAtSink = callsByLine.get(sink.line) ?? [];
        const isInSynchronizedBlock = synchronizedLines?.has(sink.line) ?? false;
        // Only evaluate the call that matched the sink pattern — not nested inner calls at the
        // same line (e.g. System.getProperty("user.dir") inside r.exec(args,...,new File(...))).
        // sink.method is set by findSinks to call.method_name; language-sources sinks also carry it.
        const relevantCalls = sink.method
            ? callsAtSink.filter(c => c.method_name === sink.method &&
                (sink.callColumn === undefined || c.location.column === sink.callColumn))
            : callsAtSink;
        // Whether to trust sink.argPositions for narrowing the cleanness check. In shell-like
        // languages, flag-vs-positional ambiguity makes statically declared argument positions
        // unreliable (e.g. `rm -rf "$DIR"` has the path at position 1, but `rm "$DIR"` at
        // position 0). For typed languages (JS/TS, Java, Python, Go, Rust) the declared
        // positions reliably correspond to dangerous arguments.
        const trustArgPositions = language !== 'bash' && language !== 'shell';
        for (const call of relevantCalls) {
            let allArgsAreClean = true;
            let dangerousArgCount = 0;
            const methodName = call.in_method;
            for (const arg of call.arguments) {
                // Restrict cleanness check to the dangerous argument positions for this sink (e.g.
                // SQL sinks like `db.query(query, callback)` are dangerous only at arg[0]; a callback
                // variable at arg[1] must not cause the whole sink to appear "dirty"). Mirrors the
                // pattern used by taint-propagation.ts when matching tainted args to sinks. Skipped
                // for bash/shell where argPositions is unreliable (see comment above the loop).
                if (trustArgPositions && sink.argPositions && sink.argPositions.length > 0 && !sink.argPositions.includes(arg.position))
                    continue;
                dangerousArgCount++;
                // Skip the command-name argument in shell calls (e.g., arg[0]="curl" for `curl -s URL`).
                // The command name itself has literal=null and expression matching the method name.
                // Only applies to Bash — in other languages a variable can legitimately share its name
                // with the function (e.g., Rust `html(html)` where `html` is a tainted local variable).
                if (language === 'bash' && arg.expression === call.method_name && !arg.variable && arg.literal == null)
                    continue;
                if (arg.variable && !arg.expression?.includes('[')) {
                    // A string concat is clean only when every operand is. The call
                    // extractor records the first identifier (`cmd` in `cmd + bar`),
                    // and a constant prefix used to mark the whole argument clean
                    // (cognium-dev#627).
                    const expr = arg.expression ?? '';
                    // Java only. The same `+` test on other languages kept sinks in
                    // minified scripts (a numeric add whose first identifier is a
                    // constant). #627 is the Java `exec(cmd + tainted)` shape.
                    const rawConcatNames = language === 'java' && isStringConcat(expr)
                        ? concatOperandVariableNames(expr, sanitizers, sink.type)
                        : [];
                    if (language === 'java' && isStringConcat(expr) && rawConcatNames.length === 0)
                        continue;
                    const names = rawConcatNames.length > 0 ? rawConcatNames : [arg.variable];
                    const concatOperandCheck = rawConcatNames.length > 0;
                    let argClean = true;
                    for (const varName of names) {
                        const scopedName = methodName ? `${methodName}:${varName}` : varName;
                        if (concatOperandCheck &&
                            sanitizers &&
                            sanitizers.length > 0 &&
                            sink.type &&
                            !taintedVars.has(scopedName) &&
                            !taintedVars.has(varName) &&
                            !sanitizedVars?.has(scopedName) &&
                            !sanitizedVars?.has(varName)) {
                            let outsideOnly = null;
                            for (const operand of topLevelConcatOperands(expr)) {
                                const trimmed = operand.trim();
                                if (!trimmed.includes(varName))
                                    continue;
                                outsideOnly = identifierOutsideSanitizerCallsInConcatOperand(varName, trimmed, sanitizers, sink.type);
                                if (outsideOnly !== null)
                                    break;
                            }
                            if (outsideOnly === true)
                                continue;
                        }
                        if (fieldNames.has(varName) && !isInSynchronizedBlock) {
                            argClean = false;
                            break;
                        }
                        // #589 review: when any `method:var` sanitizer exists, decide from
                        // the scoped name only — do not treat a sibling method's encoder
                        // (or its unscoped alias) as sanitizing this method's local.
                        const suffix = `:${varName}`;
                        let hasScopedSanitizer = false;
                        if (sanitizedVars) {
                            for (const s of sanitizedVars) {
                                if (s !== varName && s.endsWith(suffix)) {
                                    hasScopedSanitizer = true;
                                    break;
                                }
                            }
                        }
                        const isSanitizedHere = sanitizedVars?.has(scopedName)
                            || (!hasScopedSanitizer && !!sanitizedVars?.has(varName));
                        if (isSanitizedHere) {
                            // #589: a context-specific encoder (`escapeHtml`, `encodeForHTML`, …)
                            // does not clean `trust_boundary`; that sink on the same
                            // variable stays.
                            const uncovered = hasScopedSanitizer
                                ? sanitizedVarUncovered?.get(scopedName)
                                : (sanitizedVarUncovered?.get(scopedName) ?? sanitizedVarUncovered?.get(varName));
                            if (!uncovered || !uncovered.has(sink.type))
                                continue;
                            argClean = false;
                            break;
                        }
                        if (taintedVars.has(scopedName) || taintedVars.has(varName)) {
                            argClean = false;
                            break;
                        }
                        const symbolValue = symbols.get(scopedName) ?? symbols.get(varName);
                        if (symbolValue && symbolValue.type !== 'unknown')
                            continue;
                        argClean = false;
                        break;
                    }
                    if (!argClean)
                        allArgsAreClean = false;
                }
                else {
                    if (arg.literal != null)
                        continue;
                    if (arg.expression && !arg.variable && isStringLiteralExpression(arg.expression))
                        continue;
                    allArgsAreClean = false;
                }
            }
            if (allArgsAreClean && dangerousArgCount > 0)
                return false;
        }
        return true;
    });
}
export function filterSanitizedSinks(sinks, sanitizers, calls, sources) {
    if (!sanitizers || sanitizers.length === 0)
        return sinks;
    const sourceVars = [];
    for (const source of sources ?? []) {
        if (source.variable && /^[A-Za-z_$][\w$]*$/.test(source.variable))
            sourceVars.push(source.variable);
    }
    const sanitizersByLine = new Map();
    for (const san of sanitizers) {
        const existing = sanitizersByLine.get(san.line) ?? [];
        existing.push(san);
        sanitizersByLine.set(san.line, existing);
    }
    const callsByLine = new Map();
    for (const call of calls) {
        const existing = callsByLine.get(call.location.line) ?? [];
        existing.push(call);
        callsByLine.set(call.location.line, existing);
    }
    return sinks.filter(sink => {
        const lineSanitizers = sanitizersByLine.get(sink.line);
        if (!lineSanitizers || lineSanitizers.length === 0)
            return true;
        const lineCalls = callsByLine.get(sink.line) ?? [];
        const covering = lineSanitizers.filter(san => sanitizerCoversSink(san, sink.type));
        if (covering.length === 0)
            return true;
        // A raw source operand keeps the sink (#641). The fully wrapped twin,
        // and a sanitizer call with no known source operand, still drops it.
        for (const variable of sourceVars) {
            if (identifierOutsideSanitizerCalls(variable, lineCalls, covering, sink.type))
                return true;
        }
        for (const san of covering) {
            const sanMethodMatch = san.method.match(/(?:(\w+)\.)?(\w+)\(\)/);
            if (!sanMethodMatch)
                continue;
            const sanMethodName = sanMethodMatch[2];
            const sanClassName = sanMethodMatch[1];
            for (const call of lineCalls) {
                if (call.method_name === sanMethodName)
                    continue;
                for (const arg of call.arguments) {
                    const expr = arg.expression || '';
                    if (sanClassName) {
                        if (expr.includes(`${sanClassName}.${sanMethodName}(`))
                            return false;
                    }
                    else if (expr.includes(`${sanMethodName}(`)) {
                        return false;
                    }
                }
            }
        }
        return true;
    });
}
/**
 * True when EVERY occurrence of `varName` on `lineText` is wrapped in a
 * quote-escaping `.replace(...)` call — the shape that makes a tainted value
 * safe inside an XPath predicate:
 *
 *   f"/Employees/Employee[@emplid='{bar.replace('\'', '&apos;')}']"
 *
 * An XPath predicate delimits its operand with a quote, so a value that
 * cannot contain that quote cannot break out of it and alter the expression.
 * The check is deliberately all-or-nothing: a line that also interpolates the
 * raw variable (`{bar}` alongside `{bar.replace(...)}`) is still vulnerable
 * and keeps its finding.
 *
 * Scoped to xpath_injection by its only caller. The same escape says nothing
 * about a value reaching a shell, a SQL statement or HTML — quoting rules and
 * dangerous characters differ in every one of those contexts.
 */
function isXPathQuoteEscapedOnLine(lineText, varName) {
    const STRING_LITERAL = `'(?:[^'\\\\]|\\\\.)*'|"(?:[^"\\\\]|\\\\.)*"`;
    const replaceCall = new RegExp(`^${varName}\\.replace\\s*\\(\\s*(${STRING_LITERAL})\\s*,\\s*(${STRING_LITERAL})\\s*\\)`);
    /** Strip the surrounding quotes and undo backslash escapes. */
    const decode = (literal) => literal.slice(1, -1).replace(/\\(.)/g, '$1');
    const occurrence = new RegExp(`(?<![\\w.])${varName}\\b`, 'g');
    let match;
    let seen = 0;
    while ((match = occurrence.exec(lineText)) !== null) {
        seen++;
        const rest = lineText.slice(match.index);
        const call = replaceCall.exec(rest);
        if (!call)
            return false;
        const searched = decode(call[1]);
        const replacement = decode(call[2]);
        // The replaced token must be the quote character itself, and the
        // replacement must not reintroduce one.
        if (searched !== "'" && searched !== '"')
            return false;
        if (replacement.includes("'") || replacement.includes('"'))
            return false;
    }
    return seen > 0;
}
/**
 * cognium-dev#1172 — text of the first argument of the call to `method` that
 * starts on 1-based `line` (it may span lines), or null if it can't be read.
 */
function jsCallFirstArgText(lines, line, method) {
    const text = lines.slice(line - 1, line + 11).join('\n');
    const at = text.search(new RegExp(`\\b${method.replace(/\$/g, '\\$')}\\s*\\(`));
    if (at < 0)
        return null;
    let i = text.indexOf('(', at) + 1;
    const start = i;
    let depth = 0;
    let str = null;
    for (; i < text.length; i++) {
        const ch = text[i];
        if (str) {
            if (ch === '\\')
                i++;
            else if (ch === str)
                str = null;
            continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') {
            str = ch;
            continue;
        }
        if (ch === '(' || ch === '{' || ch === '[')
            depth++;
        else if (ch === ')' || ch === '}' || ch === ']') {
            if (depth === 0)
                return text.slice(start, i);
            depth--;
        }
        else if (ch === ',' && depth === 0)
            return text.slice(start, i);
    }
    return null;
}
/**
 * cognium-dev#1172 — true when, within the 40 lines before `sinkLine`, an
 * `if (… typeof <ref> !== 'string' …)` whose condition is only that check or
 * an `||` of checks rejects with return / throw / a `res.status(…)` reply.
 */
function jsTypeofStringRejectGuarded(lines, sinkLine, ref) {
    const esc = ref.replace(/[.$]/g, m => '\\' + m);
    const guardRe = new RegExp(`\\bif\\s*\\((?:[^()]*\\|\\|\\s*)?typeof\\s+${esc}\\s*!==?\\s*(['"])string\\1\\s*(?:\\|\\|[^()]*)?\\)`);
    const terminator = /\b(?:return|throw)\b|\bres\s*\.\s*status\s*\(/;
    for (let i = Math.max(0, sinkLine - 41); i < sinkLine - 1; i++) {
        if (!guardRe.test(lines[i] ?? ''))
            continue;
        const after = (lines[i] ?? '').slice((lines[i] ?? '').search(/\)\s*(?:\{|$|[^\s])/));
        if (terminator.test(after))
            return true;
        // block body: scan to the closing brace for a terminator
        let depth = 0;
        let started = false;
        for (let j = i; j < Math.min(lines.length, i + 15, sinkLine - 1); j++) {
            const ln = j === i ? after : (lines[j] ?? '');
            if (j > i && terminator.test(ln))
                return true;
            for (const ch of ln) {
                if (ch === '{') {
                    depth++;
                    started = true;
                }
                else if (ch === '}')
                    depth--;
            }
            if (started && depth <= 0)
                break;
        }
    }
    return false;
}
//# sourceMappingURL=sink-filter-pass.js.map