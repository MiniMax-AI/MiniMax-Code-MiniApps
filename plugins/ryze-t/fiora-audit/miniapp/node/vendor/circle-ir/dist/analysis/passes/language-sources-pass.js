/**
 * LanguageSourcesPass
 *
 * Detects taint sources and sinks that are not covered by config-based
 * pattern matching (analyzer.js / taint-matcher).  Handles language-specific
 * patterns that require text-level heuristics:
 *   - Java: getter methods returning tainted constructor fields
 *   - JavaScript/TypeScript: assignment sources, DOM XSS property sinks
 *   - Python: assignment sources, return-XSS sinks, trust-boundary violations
 *
 * Also computes the forward-taint maps (pyTaintedVars / jsTaintedVars) that
 * SinkFilterPass uses to reduce false positives.
 *
 * Depends on: taint-matcher, constant-propagation
 */
import { runsArgvAsCommand } from '../arg-executing-programs.js';
import { SHELL_OPTION_ON } from '../js-spawn-argv.js';
import { DOM_ASSIGNMENT_SINK_METHODS, isProvablyLiteralExpression, } from '../literal-expression.js';
import { attachSourceLineCode } from '../taint-matcher.js';
import { javaReplaceCrLfCoverage } from '../java-crlf-strip.js';
import { javaCallArgument, javaCanonicalBaseLacksSeparator } from '../java-canonical-prefix.js';
import { findGoStringsReplacerSanitizers } from '../go-strings-replacer.js';
import { findRustLiteralEqualityGuardSanitizers } from '../rust-literal-guard.js';
import { constLookupTables, isConstTableLookup } from '../const-table-lookup.js';
import { jsTemplateContinuation } from '../js-source-text.js';
import { jsReplaceChainVerdict } from '../js-crlf-strip.js';
import { jsHelperReturnsNoParam } from '../js-helper-return.js';
import { jsHelperCleansHtmlAt, jsHelperHtmlEscape, jsTextBeforeCall } from '../js-html-escape-helper.js';
import { findH3EventHandlerSources } from '../js-h3-sources.js';
import { findVueRouteSources, vueRouteFieldPatterns } from '../vue-route-sources.js';
import { findJsDatabaseReadSources, findJsRemoteResponseSources, isJsStoredContentSource, } from '../js-stored-content.js';
import { findJsNestReturnSinks } from '../js-nest-return-sinks.js';
import { isJavaNonTextParamType } from '../java-param-types.js';
import { findPythonWebParamSources } from '../python-web-params.js';
import { findDjangoRegexLookups } from '../python-django-regex.js';
// ---------------------------------------------------------------------------
// Pattern tables (moved from analyzer.ts)
// ---------------------------------------------------------------------------
// An assignment only: `\s*=(?!=)` leaves out `===` (and `==`), so `a.href === b.href` is a read.
const JS_DOM_XSS_SINKS = [
    { pattern: /\.innerHTML\s*=(?!=)/, type: 'xss', cwe: 'CWE-79', severity: 'critical' },
    { pattern: /\.outerHTML\s*=(?!=)/, type: 'xss', cwe: 'CWE-79', severity: 'critical' },
    { pattern: /document\.write\s*\(/, type: 'xss', cwe: 'CWE-79', severity: 'critical' },
    { pattern: /document\.writeln\s*\(/, type: 'xss', cwe: 'CWE-79', severity: 'critical' },
    { pattern: /\.insertAdjacentHTML\s*\(/, type: 'xss', cwe: 'CWE-79', severity: 'critical' },
    { pattern: /\.src\s*=(?!=)/, type: 'xss', cwe: 'CWE-79', severity: 'high' },
    { pattern: /\.href\s*=(?!=)/, type: 'xss', cwe: 'CWE-79', severity: 'high' },
    { pattern: /\.cssText\s*=(?!=)/, type: 'xss', cwe: 'CWE-79', severity: 'medium' },
    { pattern: /style\.textContent\s*=(?!=)/, type: 'xss', cwe: 'CWE-79', severity: 'high' },
];
export const JS_TAINTED_PATTERNS = [
    { pattern: /\breq\.query\b/, type: 'http_param' },
    { pattern: /\breq\.params\b/, type: 'http_param' },
    { pattern: /\breq\.body\b/, type: 'http_body' },
    { pattern: /\breq\.headers\b/, type: 'http_header' },
    { pattern: /\breq\.cookies\b/, type: 'http_cookie' },
    { pattern: /\breq\.url\b/, type: 'http_path' },
    { pattern: /\breq\.path\b/, type: 'http_path' },
    { pattern: /\breq\.originalUrl\b/, type: 'http_path' },
    { pattern: /\breq\.files?\b/, type: 'file_input' },
    { pattern: /\brequest\.query\b/, type: 'http_param' },
    { pattern: /\brequest\.params\b/, type: 'http_param' },
    { pattern: /\brequest\.body\b/, type: 'http_body' },
    { pattern: /\brequest\.headers\b/, type: 'http_header' },
    { pattern: /\bctx\.query\b/, type: 'http_param' },
    { pattern: /\bctx\.params\b/, type: 'http_param' },
    { pattern: /\bctx\.request\b/, type: 'http_body' },
    { pattern: /\bprocess\.env\b/, type: 'env_input' },
    { pattern: /\bprocess\.argv\b/, type: 'io_input' },
    { pattern: /\blocation\.search\b/, type: 'http_param' },
    { pattern: /\blocation\.hash\b/, type: 'http_param' },
    { pattern: /\blocation\.href\b/, type: 'http_path' },
    // `location.toString()` returns the same string as `location.href`.
    { pattern: /\blocation\s*\.\s*toString\s*\(\s*\)/, type: 'http_path' },
    { pattern: /\bdocument\.getElementById\b/, type: 'dom_input' },
    { pattern: /\bdocument\.querySelector\b/, type: 'dom_input' },
    // Remaining DOM element-accessor siblings — a `.value` read off any of these
    // (`document.getElementsByName('q')[0].value`) is the same DOM-input source as
    // getElementById/querySelector above. Kept narrow by requiring the `document.`
    // receiver so they cannot match unrelated `.getElementsByTagName`-named helpers.
    { pattern: /\bdocument\.getElementsByName\b/, type: 'dom_input' },
    { pattern: /\bdocument\.getElementsByClassName\b/, type: 'dom_input' },
    { pattern: /\bdocument\.getElementsByTagName\b/, type: 'dom_input' },
    { pattern: /\bdocument\.querySelectorAll\b/, type: 'dom_input' },
    // Narrow to event-based DOM input reads: `e.target.value`, `event.target.value`.
    // The formerly broad `/\.value\b/` matched any `.value` property (e.g. `result.value`,
    // `node.value` in TypeScript) generating false positives in non-browser code.
    { pattern: /\b(?:event|e)\.(?:target\.)?value\b/, type: 'dom_input' },
    // Browser property-based sources (assigned to variables then used in sinks)
    { pattern: /\bdocument\.referrer\b/, type: 'http_header' },
    { pattern: /\bdocument\.cookie\b/, type: 'http_cookie' },
    { pattern: /\bwindow\.name\b/, type: 'dom_input' },
    { pattern: /\bdocument\.URL\b/, type: 'http_path' },
    { pattern: /\bdocument\.documentURI\b/, type: 'http_path' },
    { pattern: /\blocation\.pathname\b/, type: 'http_path' },
    // Vue Router: the current route's query string, hash, path parameters and
    // path, read as `this.$route.query` / `$route.params` (Options API and
    // templates) or `useRoute().query` (Composition API; a `route = useRoute()`
    // binding is followed in vue-route-sources.ts). `path` / `fullPath` reach
    // HTML sinks only (`gateVueRoutePathFlows`); `name` and `meta` are the
    // app's own route records.
    { pattern: /\$route\s*\.\s*(?:query|hash)\b/, type: 'http_param' },
    { pattern: /\$route\s*\.\s*(?:params|path|fullPath)\b/, type: 'http_path' },
    { pattern: /\buseRoute\s*\(\s*\)\s*\.\s*(?:query|hash)\b/, type: 'http_param' },
    { pattern: /\buseRoute\s*\(\s*\)\s*\.\s*(?:params|path|fullPath)\b/, type: 'http_path' },
    // DOM propagation globals - deprecated/obscure but still exploitable as taint conduits.
    // Writing attacker-controlled data here and reading it back preserves taint (DOMPropagation pattern).
    { pattern: /\bwindow\.status\b/, type: 'dom_input' },
    { pattern: /\bdocument\.title\b/, type: 'dom_input' },
    { pattern: /\bhistory\.state\b/, type: 'dom_input' },
    { pattern: /\blocalStorage\.getItem\b/, type: 'dom_input' },
    { pattern: /\bsessionStorage\.getItem\b/, type: 'dom_input' },
    // AWS Lambda / API Gateway event-shape sources (cognium-dev #213
    // transport-channel first slice). The `event` parameter of a
    // Lambda handler carries the untrusted HTTP payload; forward-taint
    // tracking through `const q = event.body; sink(q)` needs the
    // regex here in addition to the property patterns in
    // config-loader.ts:DEFAULT_SOURCES.
    { pattern: /\bevent\.body\b/, type: 'http_body' },
    { pattern: /\bevent\.queryStringParameters\b/, type: 'http_param' },
    { pattern: /\bevent\.multiValueQueryStringParameters\b/, type: 'http_param' },
    { pattern: /\bevent\.pathParameters\b/, type: 'http_path' },
    { pattern: /\bevent\.headers\b/, type: 'http_header' },
    { pattern: /\bevent\.multiValueHeaders\b/, type: 'http_header' },
    // Modern JS/TS framework request-URL / route-args (cognium-dev #213
    // tenth slice). Scoped enough to avoid unrelated code:
    //
    //   NextJS App Router:  req.nextUrl.searchParams
    //                       req.nextUrl.pathname
    //   Remix:              params.<id> from ({ params, request })
    //                       new URL(request.url).searchParams
    //   SvelteKit:          event.params.<id>
    //                       event.url.searchParams
    //                       event.request.formData()
    //   Angular:            route.snapshot.params
    //                       route.snapshot.queryParams
    //                       route.paramMap.get(...)
    { pattern: /\breq(?:uest)?\.nextUrl\b/, type: 'http_body' },
    { pattern: /\.searchParams\s*\.\s*get\b/, type: 'http_param' },
    { pattern: /\bevent\.params\b/, type: 'http_path' },
    { pattern: /\bevent\.url\b/, type: 'http_body' },
    { pattern: /\bevent\.request\b/, type: 'http_body' },
    { pattern: /\broute\.snapshot\.params\b/, type: 'http_path' },
    { pattern: /\broute\.snapshot\.queryParams\b/, type: 'http_param' },
    { pattern: /\broute\.paramMap\b/, type: 'http_path' },
    { pattern: /\broute\.queryParamMap\b/, type: 'http_param' },
    // Angular snapshot maps: `route.snapshot.queryParamMap.get('q')`,
    // `route.snapshot.paramMap.get('id')`, `route.snapshot.fragment`.
    { pattern: /\broute\.snapshot\.(?:queryParamMap|fragment)\b/, type: 'http_param' },
    { pattern: /\broute\.snapshot\.paramMap\b/, type: 'http_path' },
];
const PYTHON_TAINTED_PATTERNS = [
    { pattern: /\brequest\.args\b/, type: 'http_param' },
    { pattern: /\brequest\.form\b/, type: 'http_body' },
    { pattern: /\brequest\.json\b/, type: 'http_body' },
    { pattern: /\brequest\.data\b/, type: 'http_body' },
    { pattern: /\brequest\.files?\b/, type: 'file_input' },
    { pattern: /\brequest\.headers?\b/, type: 'http_header' },
    { pattern: /\brequest\.cookies\b/, type: 'http_cookie' },
    { pattern: /\brequest\.GET\b/, type: 'http_param' },
    { pattern: /\brequest\.POST\b/, type: 'http_body' },
    { pattern: /\brequest\.META\b/, type: 'http_header' },
    { pattern: /\brequest\.FILES\b/, type: 'file_input' },
    { pattern: /\brequest\.query_params\b/, type: 'http_param' },
    { pattern: /\brequest\.path_params\b/, type: 'http_param' },
    { pattern: /\brequest\.query_string\b/, type: 'http_param' },
    { pattern: /\brequest\.get_data\s*\(/, type: 'http_body' },
    { pattern: /\bget_form_parameter\s*\(/, type: 'http_body' },
    { pattern: /\bget_query_parameter\s*\(/, type: 'http_param' },
    { pattern: /\bget_header_value\s*\(/, type: 'http_header' },
    { pattern: /\bget_cookie_value\s*\(/, type: 'http_cookie' },
    // Sprint 72 (#183 residual): `input()` is registered in
    // configs/sources/python.json but was not in the forward-taint regex
    // registry, so `name = input()` was not added to pyTaintedVars. Closes
    // the deferred `getattr(obj, input())()` reflection-invocation shape.
    { pattern: /\binput\s*\(/, type: 'io_input' },
    // WebSocket transport channels (cognium-dev #213 second slice).
    // FastAPI / Starlette (`from fastapi import WebSocket`) and Django
    // Channels consumers both expose `receive_*` methods that return
    // untrusted frame payloads on every call. Registered in
    // config-loader.ts as return-tainted; the forward-taint regex here
    // enables `data = await websocket.receive_text()` → `data` tainted,
    // which the DFG-less Python path needs so downstream sinks that
    // consume `data` are flagged.
    //
    // Deliberately not adding a bare `.receive\s*\(` here — that would
    // match too many unrelated APIs (queue receive, signal receive, etc.)
    // and produce spurious sources on every `x = q.receive()` in the wild.
    { pattern: /\.receive_text\s*\(/, type: 'network_input' },
    { pattern: /\.receive_bytes\s*\(/, type: 'network_input' },
    { pattern: /\.receive_json\s*\(/, type: 'http_body' },
    // Async Python framework request-URL / async body accessors
    // (cognium-dev #213 eleventh slice). Regex layer so
    // `data = await request.get_json()` adds `data` to pyTaintedVars.
    { pattern: /\brequest\.rel_url\b/, type: 'http_body' },
    { pattern: /\brequest\.remote\b/, type: 'network_input' },
    { pattern: /\brequest\.match_info\b/, type: 'http_path' },
    { pattern: /\.get_json\s*\(/, type: 'http_body' },
    { pattern: /\.get_data\s*\(/, type: 'http_body' },
];
// ---------------------------------------------------------------------------
// Pass
// ---------------------------------------------------------------------------
export class LanguageSourcesPass {
    jsStoredContent;
    name = 'language-sources';
    category = 'security';
    /** `jsStoredContent`: the file's syntax-tree index for the JS/TS database-read and remote-response sources. */
    constructor(jsStoredContent) {
        this.jsStoredContent = jsStoredContent;
    }
    run(ctx) {
        const { graph, code, language } = ctx;
        const { types } = graph.ir;
        const constProp = ctx.getResult('constant-propagation');
        const additionalSources = [];
        const additionalSinks = [];
        const additionalSanitizers = [];
        // -- Java: getter methods that return tainted constructor fields ----------
        additionalSources.push(...findGetterSources(types, constProp.instanceFieldTaint, code));
        // -- Cross-language: OOP constructor-injected field flow (issue #78) ------
        //
        // Pattern: a constructor assigns a tainted value (HTTP source or a
        // tainted constructor parameter) to a `this.<field>` / `self.<field>`
        // slot. Methods of the same class read the field directly or through a
        // getter / @property. We emit synthetic sources bound to `this.<field>`
        // / `self.<field>` (and to the getter name) at the assignment / getter
        // line, so the variable-name scan in TaintPropagationPass connects them
        // to sinks in other methods of the same class.
        additionalSources.push(...findOopFieldReadSources(types, code, language));
        // -- Java (#78 round 2): static field stores inside the same class -------
        additionalSources.push(...findStaticFieldSources(types, code, language));
        // -- Java #1198: instance-field HTTP stores + reflection Field.get reads -
        additionalSources.push(...findJavaInstanceFieldHttpSources(types, code, language));
        additionalSources.push(...findJavaReflectionFieldGetSources(types, code, language));
        additionalSources.push(...findJavaReflectionFieldSetSources(types, code, language));
        // -- Java (#78 round 2): non-bean setter/getter chains -------------------
        additionalSources.push(...findSetterChainSources(types, code, language));
        // -- Java #1198: taint stored on locals' instance fields (Basic29-style) -
        additionalSources.push(...findJavaHeapFieldDerivedSources(code, language));
        // -- JavaScript/TypeScript: assignment sources and DOM XSS sinks ---------
        additionalSources.push(...findJavaScriptAssignmentSources(code, language, types, this.jsStoredContent));
        // -- C#: explicit ASP.NET request sources --------------------------------
        additionalSources.push(...findCSharpRequestSources(code, language));
        additionalSources.push(...findCSharpBindingAttributeSources(code, language));
        additionalSources.push(...findCSharpMinimalApiSources(code, language));
        additionalSources.push(...findGoArgvSources(code, language));
        additionalSources.push(...findGoArchiveEntrySources(code, language));
        additionalSources.push(...findGoMultipartUploadSources(code, language));
        additionalSources.push(...findGoGrpcRequestSources(code, language));
        additionalSources.push(...findGoRequestBodySources(code, language));
        additionalSources.push(...findGoFormIndexSources(code, language));
        const jsDOMSinks = findJavaScriptDOMSinks(code, language);
        for (const s of jsDOMSinks) {
            const alreadyExists = additionalSinks.some(x => x.line === s.line && x.cwe === s.cwe);
            if (!alreadyExists) {
                additionalSinks.push({
                    type: 'xss',
                    cwe: s.cwe,
                    line: s.line,
                    location: s.location,
                    method: s.method,
                    confidence: 1.0,
                });
            }
        }
        // -- Java (#624): JSPWiki plugin `execute` return is HTML output ------------
        if (language === 'java') {
            const tm = ctx.getResult('taint-matcher');
            const xssSan = tm.sanitizers.filter(sa => sa.sanitizes.includes('xss')).map(sa => ({ line: sa.line, method: sa.method }));
            for (const r of findJavaWikiPluginReturnXSSSinks(code, types, graph.ir.imports, tm.sources, xssSan)) {
                if (additionalSinks.some(s => s.line === r.sinkLine && s.type === 'xss'))
                    continue;
                additionalSinks.push({
                    type: 'xss',
                    cwe: 'CWE-79',
                    line: r.sinkLine,
                    location: `WikiPlugin.execute returns HTML with user input at line ${r.sinkLine}`,
                    confidence: 0.9,
                });
            }
        }
        // -- Python: assignment sources, trust-boundary sinks, return-XSS sinks --
        additionalSources.push(...findPythonAssignmentSources(code, language));
        // -- Python: FastAPI route / webargs parameters bound from the request --
        if (language === 'python')
            additionalSources.push(...findPythonWebParamSources(code, types));
        // -- Python: Django `__regex` / `__iregex` lookups with a pattern from the request --
        if (language === 'python') {
            for (const r of findDjangoRegexLookups(code)) {
                if (additionalSinks.some(s => s.line === r.sinkLine && s.type === 'redos'))
                    continue;
                additionalSinks.push({
                    type: 'redos',
                    cwe: 'CWE-1333',
                    line: r.sinkLine,
                    location: `Django regex lookup ${r.lookup} at line ${r.sinkLine}`,
                    confidence: 0.9,
                    method: r.method,
                });
            }
        }
        const pyTaintedVars = language === 'python' ? buildPythonTaintedVars(code) : new Map();
        const pySanitizedVars = language === 'python' ? buildPythonSanitizedVars(code, pyTaintedVars) : new Set();
        if (language === 'python' && pyTaintedVars.size > 0) {
            for (const v of findPythonTrustBoundaryViolations(code, pyTaintedVars)) {
                const alreadyExists = additionalSinks.some(s => s.line === v.sinkLine && s.type === 'trust_boundary');
                if (!alreadyExists) {
                    additionalSinks.push({
                        type: 'trust_boundary',
                        cwe: 'CWE-501',
                        line: v.sinkLine,
                        location: `session write at line ${v.sinkLine}`,
                        confidence: 0.85,
                    });
                }
            }
            for (const r of findPythonReturnXSSSinks(code, pyTaintedVars)) {
                const alreadyExists = additionalSinks.some(s => s.line === r.sinkLine && s.type === 'xss');
                if (!alreadyExists) {
                    additionalSinks.push({
                        type: 'xss',
                        cwe: 'CWE-79',
                        line: r.sinkLine,
                        location: `return HTML with user input at line ${r.sinkLine}`,
                        confidence: 0.9,
                    });
                }
            }
            // Sprint 68 — #183: reflection-invocation sinks for
            //   (a) direct  `getattr(obj, taint)()`  (single-line two-call)
            //   (b) aliased `fn = getattr(obj, taint); ...; fn()` (two-stmt)
            // Conservative: requires the 2nd `getattr` arg to be in pyTaintedVars
            // AND the result to be invoked (gates against the benign data-access
            // shape `value = getattr(obj, name)` or 3-arg `getattr(o, n, default)`).
            for (const r of findPythonReflectionInvocationSinks(code, pyTaintedVars)) {
                const alreadyExists = additionalSinks.some(s => s.line === r.sinkLine && s.type === 'code_injection' && s.method === r.method);
                if (!alreadyExists) {
                    additionalSinks.push({
                        type: 'code_injection',
                        cwe: 'CWE-94',
                        line: r.sinkLine,
                        location: `reflection invocation (getattr result called) with tainted attribute name at line ${r.sinkLine}`,
                        method: r.method,
                        confidence: 0.85,
                    });
                }
            }
        }
        const jsTaintedVars = buildJavaScriptTaintedVars(code, language);
        const storedSeeds = new Map();
        for (const s of additionalSources) {
            if (s.variable && (s.type === 'db_input' || s.type === 'network_input') && isJsStoredContentSource(s)) {
                if (!storedSeeds.has(s.variable))
                    storedSeeds.set(s.variable, s.line);
            }
        }
        const jsStoredContentVars = storedSeeds.size > 0
            ? buildJavaScriptTaintedVars(code, language, storedSeeds)
            : undefined;
        // -- JS/TS: a NestJS controller handler's returned string is the response
        // body (text/html); a `@Redirect()` handler's returned `url` is followed.
        // TaintPropagationPass links each synthesised sink to its source. The
        // carriers join the forward-taint map so the XSS line filter keeps them.
        if (language === 'javascript' || language === 'typescript') {
            const tm = ctx.getResult('taint-matcher');
            for (const r of findJsNestReturnSinks(code, language, types, [...tm.sources, ...additionalSources])) {
                additionalSinks.push({
                    type: r.type,
                    cwe: r.type === 'xss' ? 'CWE-79' : 'CWE-601',
                    line: r.sinkLine,
                    location: r.type === 'xss'
                        ? `NestJS handler returns a string with request input at line ${r.sinkLine}`
                        : `NestJS @Redirect handler returns a url with request input at line ${r.sinkLine}`,
                    confidence: 0.9,
                });
                for (const c of r.carriers)
                    if (!jsTaintedVars.has(c))
                        jsTaintedVars.set(c, r.sourceLine);
            }
        }
        const jsSubscribeInterproceduralVars = javascriptSubscribeInterproceduralTaintVars(code, language);
        // -- Bash/Shell: taint sources + pattern-based findings --
        if (language === 'bash') {
            additionalSources.push(...findBashTaintSources(code, graph.ir.dfg));
            const bashFindings = findBashPatternFindings(code, graph.ir.meta.file);
            for (const finding of bashFindings) {
                ctx.addFinding(finding);
            }
            additionalSanitizers.push(...findBashRegexAllowlistSanitizers(code));
            additionalSanitizers.push(...findBashRealpathPrefixGuardSanitizers(code));
            // #816 CVE-2026-8398: gpg/sha verify-then-install download scripts.
            additionalSanitizers.push(...findBashVerifiedPackageDownloadSanitizers(code));
            // #213 twelfth slice: printf '%q' + ${var@Q} shell-quote helpers.
            additionalSanitizers.push(...findBashShellQuoteSanitizers(code));
        }
        // -- Go: safe-handler sanitizer detectors (cognium-dev #102 Sprint 24) --
        if (language === 'go') {
            additionalSanitizers.push(...findGoMapAllowlistGuardSanitizers(code));
            additionalSanitizers.push(...findGoHtmlTemplateImportSanitizers(code));
            additionalSanitizers.push(...findGoPathContainmentGuardSanitizers(code));
            // #348 / #293: strings.NewReplacer CR/LF strip and < > entity escape.
            additionalSanitizers.push(...findGoStringsReplacerSanitizers(code));
            // Sprint 78 (#190): Go ECB-mode weak-crypto detection.
            const goMisconfigFindings = findGoPatternFindings(code, graph.ir.meta.file);
            for (const finding of goMisconfigFindings) {
                ctx.addFinding(finding);
            }
            // Sprint 81 (#189): Go xss — fmt.Fprint(f|ln) to http.ResponseWriter.
            // #568: an arg that is an int/bool measure local carries no payload.
            const scalarVarsAt = (line) => new Set(graph.usesAtLine(line)
                .filter(u => u.def_id != null && graph.taintBarrierDefIds.has(u.def_id))
                .map(u => u.variable));
            for (const finding of findGoXssFindings(code, graph.ir.meta.file, scalarVarsAt)) {
                ctx.addFinding(finding);
            }
            // Sprint 82 (#189): Go open_redirect — Header().Set("Location", taint).
            for (const finding of findGoLocationHeaderOpenRedirectFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 83 (#189): Go code_injection — plugin.Open / plugin.Lookup.
            for (const finding of findGoPluginOpenCodeInjectionFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 84 (#189): Go nosql_injection — *mongo.Collection FindOne / Find
            // / Insert / Update / Delete / Aggregate with bson.M{...tainted}.
            for (const finding of findGoMongoNosqlInjectionFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 87 (#189): Go ldap_injection — go-ldap NewSearchRequest with
            // a tainted filter argument (slot 7).
            for (const finding of findGoLdapInjectionFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 89 (#189): Go insecure_deserialization — encoding/gob
            // NewDecoder(r.Body).Decode(&v).
            for (const finding of findGoGobDeserializationFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 90 (#189): Go XXE — encoding/xml NewDecoder(r.Body) with
            // Strict=false or custom Entity map.
            for (const finding of findGoXmlDecoderXxeFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
        }
        // -- Python: safe-handler sanitizer detectors (cognium-dev #114 Sprint 31) --
        if (language === 'python') {
            for (const s of findPythonNetlocAllowlistGuardSanitizers(code)) {
                additionalSanitizers.push(s);
            }
            for (const s of findPythonRangeCheckGuardSanitizers(code)) {
                additionalSanitizers.push(s);
            }
            // Sprint 74 (#216 Pattern B): regex-allowlist wrapper functions,
            // var-aware set-membership xss guard, and defusedxml import-alias
            // recognition.
            additionalSanitizers.push(...findPythonRegexAllowlistWrapperSanitizers(code));
            additionalSanitizers.push(...findPythonSetMembershipXssGuardSanitizers(code));
            additionalSanitizers.push(...findPythonLiteralMembershipGuardSanitizers(code));
            additionalSanitizers.push(...findPythonTraversalRejectGuardSanitizers(code));
            additionalSanitizers.push(...findPythonStringLiteralGuardSanitizers(code));
            additionalSanitizers.push(...findPythonDefaultSaxParserXxeSanitizers(code));
            additionalSanitizers.push(...findPythonUrlAllowlistRedirectSanitizers(code));
            additionalSanitizers.push(...findPythonDefusedXmlSanitizers(code));
            // Sprint 77a (#216 Pattern X): Jinja2 Environment(autoescape=...) +
            // .render(...) sanitizer.
            additionalSanitizers.push(...findPythonJinjaAutoescapeSanitizers(code));
            // cognium-dev#293: user-defined CRLF-stripping helper credited at call sites.
            additionalSanitizers.push(...findCrlfWrapperFunctionSanitizers(code, 'python'));
            // Sprint 71 (#190): pattern-based misconfig findings for subscript/context
            // assignment shapes (cors-wildcard-origin, xfo-csp-mismatch, tls-verify-
            // disabled) that the language-agnostic detectors miss in Python.
            const pyMisconfigFindings = findPythonPatternFindings(code, graph.ir.meta.file);
            for (const finding of pyMisconfigFindings) {
                ctx.addFinding(finding);
            }
            // Sprint 81 (#189): Python xss — Flask string-concat / f-string returns
            // and Jinja Markup wrap bypass.
            for (const finding of findPythonFlaskStringConcatXssFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            for (const finding of findPythonJinjaMarkupXssFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 82 (#189): Python open_redirect — resp.headers["Location"] = taint.
            for (const finding of findPythonHeadersSubscriptOpenRedirectFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 83 (#189): Python code_injection — code.InteractiveInterpreter
            // / InteractiveConsole / compile_command on Flask request input.
            for (const finding of findPythonInteractiveInterpreterCodeInjectionFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 84 (#189): Python nosql_injection — mongoengine `__raw__={"$where":
            // <tainted-string-concat>}` JS-string injection through MongoDB $where.
            for (const finding of findPythonMongoengineWhereNosqlInjectionFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 86 (#189): Python format_string — `<tainted> % args` and
            // `<tainted>.format(args)` where the format template comes from
            // an HTTP request extractor.
            for (const finding of findPythonTaintedFormatStringFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 86 (#189): Python crlf / header injection —
            // `response.headers['X-Custom'] = <tainted>` (Flask/Werkzeug).
            for (const finding of findPythonHeaderCrlfInjectionFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 90 (#189): Python SSTI — jinja2.Template(<tainted>).render(...).
            for (const finding of findPythonJinjaTemplateSstiFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
        }
        // -- Rust: safe-handler sanitizer detectors (cognium-dev #115 Sprint 31) --
        if (language === 'rust') {
            additionalSanitizers.push(...findRustConstSliceMembershipGuardSanitizers(code));
            additionalSanitizers.push(...findRustSetAllowlistGuardSanitizers(code));
            additionalSanitizers.push(...findRustCanonicalizeGuardSanitizers(code));
            // cognium-dev #816 — PAT-INPUT-01 rust safe mirror: parse + range guards
            // before actix/axum response body (same credit model as JS twin).
            additionalSanitizers.push(...findRustNumericRangeCheckGuardSanitizers(code));
            // cognium-dev #816 — PAT-INFO-01: response echoes only query params, no env secrets.
            additionalSanitizers.push(...findRustPatInfoHttpOnlyResponseSanitizers(code));
            // cognium-dev#293: `if x != "a" && x != "b" { return Err(..) }` literal-equality guard.
            additionalSanitizers.push(...findRustLiteralEqualityGuardSanitizers(code));
            // Sprint 77a (#216 Pattern X): argv-form Command::new(literal).arg(...)
            // sanitizer.
            additionalSanitizers.push(...findRustArgvCommandSanitizers(code));
            // Sprint 71 (#190): Rust reqwest builder `danger_accept_invalid_*(true)`
            // is `tls-verify-disabled` — same rule as the Python/JS shapes.
            const rustMisconfigFindings = findRustPatternFindings(code, graph.ir.meta.file);
            for (const finding of rustMisconfigFindings) {
                ctx.addFinding(finding);
            }
            // Sprint 78 (#190): additional Rust misconfig pattern detectors —
            // hardcoded-credential, insecure-cookie (builder chain),
            // jwt-verify-disabled, weak-crypto (raw ECB block ops).
            for (const finding of findRustHardcodedCredentialFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            for (const finding of findRustInsecureCookieFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            for (const finding of findRustJwtVerifyDisabledFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            for (const finding of findRustWeakCryptoEcbFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 82 (#189): Rust open_redirect — append_header(("Location", taint)).
            for (const finding of findRustAppendHeaderTupleOpenRedirectFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 83 (#189): Rust code_injection — evalexpr crate, libloading,
            // mlua/rlua dynamic-load shapes on Actix/Axum request bodies.
            for (const finding of findRustEvalCrateCodeInjectionFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 87 (#189): Rust ldap_injection — ldap3 LdapConn::search with
            // tainted filter argument (slot 3).
            for (const finding of findRustLdapInjectionFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 87 (#189): Rust log_injection — log crate macros
            // (info!/warn!/error!/debug!/trace!) with tainted format args.
            for (const finding of findRustLogInjectionFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            for (const r of findRustActixBodyFormatFormatStringSinks(code)) {
                if (additionalSinks.some((s) => s.line === r.sinkLine && s.type === 'format_string')) {
                    continue;
                }
                additionalSinks.push({
                    type: 'format_string',
                    cwe: 'CWE-134',
                    line: r.sinkLine,
                    location: `Actix HttpResponse body built with format! containing request data at line ${r.sinkLine}`,
                    method: 'body',
                    confidence: 0.9,
                });
            }
        }
        // -- JavaScript/TypeScript: Sprint 73 (#216 Pattern A + B) — ETE
        // sanitizer-chain recognition (JSON.parse / bcrypt.hash / csv
        // '-prefix) plus wrapper-function recognition for xss / log_injection.
        if (language === 'javascript' || language === 'typescript' || language === 'htmljs') {
            additionalSanitizers.push(...findJsSafeJsonParseSanitizers(code));
            additionalSanitizers.push(...findJsCryptoHashSanitizers(code));
            additionalSanitizers.push(...findJsCsvFormulaPrefixSanitizers(code));
            additionalSanitizers.push(...findJsWrapperFunctionSanitizers(code));
            // Sprint 75 (#216 Pattern D): JS SSRF allow-list guard (var-aware).
            additionalSanitizers.push(...findJsSsrfAllowlistGuardSanitizers(code));
            additionalSanitizers.push(...findJsSsrfAllowlistWrapperSanitizers(code));
            // Sprint 77b (#216 Pattern X): JS/TS argv-form execFile/spawn and
            // parameterized SQL placeholder sanitizers.
            additionalSanitizers.push(...findJsArgvFormExecSanitizers(code));
            additionalSanitizers.push(...findJsParameterizedSqlSanitizers(code));
            // #223 REG-144-20: JS path.resolve/join + startsWith(root) guard.
            additionalSanitizers.push(...findJsPathResolveStartsWithGuardSanitizers(code));
            // cognium-dev#1305 E4: isAbsolute(x) || x has a `..` segment → reject.
            additionalSanitizers.push(...findJsAbsoluteDotDotGuardSanitizers(code));
            // JS/TS open_redirect: a same-site relative-path guard that rejects `//` AND `/\`.
            additionalSanitizers.push(...findJsRelativeRedirectGuardSanitizers(code));
            // cognium-dev#1146: same-file helper returns path.resolve after allow-list guard.
            additionalSanitizers.push(...findJsPathAllowlistHelperSanitizers(code));
            // #223 REG-144-17/18/19: JS/TS command allowlist guard
            // (Set.has / Array.includes / indexOf) before execFile/spawn.
            additionalSanitizers.push(...findJsCommandAllowlistGuardSanitizers(code));
            // cognium-dev #816 — PAT-INPUT-01 js safe mirror: Number/parseInt
            // coercion + finite/range guards before template response.
            additionalSanitizers.push(...findJsNumericRangeCheckGuardSanitizers(code));
            // Sprint 78 (#190): JS misconfig pattern findings — libxmljs noent:true.
            for (const finding of findJsPatternFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 81 (#189): JS/TS xss — Vue v-html directive tied to tainted
            // template binding, and Angular DomSanitizer.bypassSecurityTrust*.
            for (const finding of findJsVueVHtmlXssFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            for (const finding of findTsAngularBypassXssFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 82 (#189): JS/HTML DOM open_redirect — location.href /
            // window.location / location.assign|replace() / <meta>.content shapes
            // sourced from URLSearchParams / location.search|hash.
            for (const finding of findJsDomOpenRedirectFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 83 (#189): JS code_injection — indirect eval forms
            // ((0, eval)(x), globalThis.eval(x), aliased eval).
            for (const finding of findJsIndirectEvalCodeInjectionFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 86 (#189): JS format_string — `util.format(<tainted>, ...)`
            // where the format template comes from an HTTP request extractor.
            for (const finding of findJsUtilFormatFormatStringFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 87 (#189): JS/TS ldap_injection — ldapjs/ldapts
            // client.search(base, { filter: <tainted>, ... }).
            for (const finding of findJsLdapInjectionFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            for (const finding of findJsZipHeaderFailopenFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 89 (#189): JS insecure_deserialization —
            // JSON.parse(req.body) on raw / text bodies.
            for (const finding of findJsJsonParseBodyFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 89 (#189): JS xpath_injection — DOM
            // document.evaluate(<tainted>, ...).
            for (const finding of findJsDomXpathInjectionFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 90 (#189): JS template_injection — Handlebars.compile /
            // ejs.render / ejs.compile with a tainted source.
            for (const finding of findJsTemplateInjectionSstiFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
        }
        // -- C#: cognium-dev#286 C — Path.GetFullPath + !StartsWith(root) reject
        // guard (the canonicalize-then-contain path-traversal defence). Java and
        // JS/TS already credit their equivalents above; C# was the gap.
        if (language === 'csharp') {
            additionalSanitizers.push(...findCSharpFullPathStartsWithGuardSanitizers(code), ...findCSharpEarlyReturnGuardSanitizers(code, language));
        }
        // -- Java: Sprint 73 (#216 Pattern A) — Jackson readValue / Gson
        // fromJson recognized as ETE terminator (does not affect
        // configured `deserialization` sinks).
        if (language === 'java') {
            additionalSanitizers.push(...findJavaSafeJsonParseSanitizers(code));
            // Sprint 76 (#216 Pattern B): Java inline sanitizer recognition.
            additionalSanitizers.push(...findJavaPathNormalizeStartsWithGuardSanitizers(code));
            // #239 C4 residual (3.159.0): Path.getFileName() strips path
            // components — canonical path-traversal sanitizer. #269: also covers
            // `new File(x).getName()` (java.io.File basename strip).
            additionalSanitizers.push(...findJavaPathGetFileNameSanitizers(code));
            // cognium-dev#269: `!file.getCanonicalPath().startsWith(base)` reject
            // guard (the java.io.File OWASP-recommended containment defence).
            additionalSanitizers.push(...findJavaCanonicalPathStartsWithGuardSanitizers(code));
            // cognium-dev#293: `if (!Set.of("a", "b").contains(key)) throw` allow-list guard.
            additionalSanitizers.push(...findJavaLiteralAllowlistGuardSanitizers(code));
            // cognium-dev#668: `!<literal set>.contains(cls)` reject guard before reflection.
            additionalSanitizers.push(...findJavaReflectionAllowlistGuardSanitizers(code, types));
            // cognium-dev#566: a Spring @RestController / @ResponseBody / ResponseEntity
            // handler's returned String is the response body. TaintPropagationPass
            // links each synthesised sink to its source.
            {
                const tm = ctx.getResult('taint-matcher');
                const xssSan = tm.sanitizers.filter(sa => sa.sanitizes.includes('xss')).map(sa => sa.line);
                for (const r of findJavaSpringReturnXSSSinks(code, types, tm.sources, xssSan)) {
                    additionalSinks.push({
                        type: 'xss',
                        cwe: 'CWE-79',
                        line: r.sinkLine,
                        location: `Spring handler returns HTML with request input at line ${r.sinkLine}`,
                        confidence: 0.9,
                    });
                }
            }
            additionalSanitizers.push(...findJavaInlineCrlfStripLogSanitizers(code));
            // cognium-dev#293: the same strip, but living in a user-defined helper.
            additionalSanitizers.push(...findCrlfWrapperFunctionSanitizers(code, 'java'));
            // cognium-dev#947: flow-sanitize ssti custom_wrapper — brace-stripping
            // helper at Velocity.evaluate call site.
            additionalSanitizers.push(...findJavaTemplateDelimiterWrapperSanitizers(code));
            // Sprint 77a (#216 Pattern X): argv-form exec sanitizer.
            additionalSanitizers.push(...findJavaArgvFormExecSanitizers(code));
            additionalSanitizers.push(...findJavaOpenRedirectGuardSanitizers(code));
            additionalSanitizers.push(...findJavaRegexCharsetEarlyReturnGuardSanitizers(code));
            additionalSanitizers.push(...findJavaLdapRfc4515EscapeSanitizers(code));
            additionalSanitizers.push(...findJavaXpathLiteralWrapperSanitizers(code));
            // Sprint 78 (#190): Java misconfig pattern findings —
            // jwt-verify-disabled (auth0 JWT.decode bare) +
            // tls-verify-disabled (empty-body X509TrustManager).
            for (const finding of findJavaPatternFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 81 (#189): Java xss — HttpServletResponse.getWriter().{print,
            // println,write} receiver-chain that the configured PrintWriter sink
            // doesn't resolve.
            // A write the taint matcher already recognized as an xss sink is the
            // taint engine's to judge: it reports a flow when one exists, and its
            // silence there is a verdict, not a gap.
            const xssSinkLines = new Set(ctx.getResult('taint-matcher').sinks
                .filter(s => s.type === 'xss')
                .map(s => s.line));
            for (const finding of findJavaResponseWriterXssFindings(code, graph.ir.meta.file, xssSinkLines)) {
                ctx.addFinding(finding);
            }
            // Sprint 84 (#189): Java nosql_injection — MongoCollection find / insert /
            // update / delete / aggregate with Filters.eq("k", <tainted servlet input>).
            for (const finding of findJavaMongoNosqlInjectionFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
            // Sprint 85 (#189): Java ssrf — `new URL(<tainted>)` →
            // `.openStream()` / `.openConnection()` / `.getContent()` receiver
            // chains (basic_fetch + weak_allowlist variants).
            for (const finding of findJavaUrlOpenStreamSsrfFindings(code, graph.ir.meta.file)) {
                ctx.addFinding(finding);
            }
        }
        // Sprint 70 (#151): cross-language env-secret → external-network exfiltration.
        // Pattern findings only — no taint flow required (composed-flow shape that
        // the engine misses because the env source and the egress sink are
        // co-located in one file but the taint propagator doesn't classify
        // env-reads as taint sources for this exfil sink).
        if (language === 'python' ||
            language === 'javascript' ||
            language === 'typescript' ||
            language === 'go') {
            const exfilFindings = findExternalSecretExfiltrationFindings(code, graph.ir.meta.file, language);
            for (const finding of exfilFindings) {
                ctx.addFinding(finding);
            }
        }
        // Attach trimmed source-line text to each emitted source/sink so consumers
        // (LLM enrichment, SARIF reporters) can render the offending line without
        // re-reading the file.
        attachSourceLineCode(additionalSources, additionalSinks, code);
        return {
            additionalSources,
            additionalSinks,
            additionalSanitizers,
            pyTaintedVars,
            pySanitizedVars,
            jsTaintedVars,
            jsSubscribeInterproceduralVars,
            ...(jsStoredContentVars ? { jsStoredContentVars } : {}),
        };
    }
}
function findGetterSources(types, instanceFieldTaint, _sourceCode) {
    const sources = [];
    if (instanceFieldTaint.size === 0)
        return sources;
    for (const type of types) {
        for (const method of type.methods) {
            const methodName = method.name;
            let potentialFieldName = null;
            if (methodName.startsWith('get') && methodName.length > 3) {
                potentialFieldName = methodName.charAt(3).toLowerCase() + methodName.substring(4);
            }
            else if (methodName.startsWith('is') && methodName.length > 2) {
                potentialFieldName = methodName.charAt(2).toLowerCase() + methodName.substring(3);
            }
            if (method.parameters.length === 0) {
                const fieldsToCheck = potentialFieldName
                    ? [potentialFieldName, methodName]
                    : [methodName];
                for (const fieldName of fieldsToCheck) {
                    const fieldTaint = instanceFieldTaint.get(fieldName);
                    if (fieldTaint && fieldTaint.className === type.name) {
                        sources.push({
                            type: 'constructor_field',
                            location: `${type.name}.${methodName}() returns tainted field '${fieldName}' (from constructor param '${fieldTaint.sourceParam}')`,
                            severity: 'high',
                            line: method.start_line,
                            confidence: 0.95,
                        });
                        break;
                    }
                }
            }
            for (const [fieldName, fieldTaint] of instanceFieldTaint) {
                if (fieldTaint.className === type.name) {
                    if (methodName === fieldName && method.parameters.length === 0) {
                        const alreadyAdded = sources.some(s => s.location.includes(`${type.name}.${methodName}()`));
                        if (!alreadyAdded) {
                            sources.push({
                                type: 'constructor_field',
                                location: `${type.name}.${methodName}() returns tainted field '${fieldName}' (from constructor param '${fieldTaint.sourceParam}')`,
                                severity: 'high',
                                line: method.start_line,
                                confidence: 0.95,
                            });
                        }
                    }
                }
            }
        }
    }
    return sources;
}
/**
 * Issue #78 — OOP constructor-injected field flow (Java + Python).
 *
 * For each class, identify fields that the constructor assigns from either
 * (a) a constructor parameter, or (b) an HTTP source expression. Then emit
 * synthetic sources keyed on the field-access expression itself
 * (`this.<field>`, `self.<field>`) and — for single-return getters /
 * properties — on the getter name. Downstream `TaintPropagationPass`
 * connects these to sinks in OTHER methods of the same class via its
 * variable-name scan.
 *
 * Scoped to Java + Python because those are the languages where the
 * constructor-field flow is the dominant OOP taint pattern. JS uses
 * `this.<field>` too, but DOM/HTTP sources there are already covered by
 * `findJavaScriptAssignmentSources`.
 */
function findOopFieldReadSources(types, sourceCode, language) {
    if (language !== 'java' &&
        language !== 'python' &&
        language !== 'javascript' &&
        language !== 'typescript')
        return [];
    const sources = [];
    const lines = sourceCode.split('\n');
    const isPython = language === 'python';
    const isJs = language === 'javascript' || language === 'typescript';
    const isJava = language === 'java';
    const SELF = isPython ? 'self' : 'this';
    // Common Java HTTP-source receivers / methods. Conservative: matches
    // `request.getParameter` style calls but not arbitrary `foo.getName()`.
    const javaHttpPattern = /\b(?:req|request|httpRequest|servletRequest|httpServletRequest)\.(?:getParameter|getParameterValues|getParameterMap|getHeader|getHeaders|getCookies|getQueryString|getPathInfo|getRequestURI|getRequestURL|getInputStream|getReader)\b/;
    // Match `this.<field> = <rhs>` or `self.<field> = <rhs>`. Anchored variant
    // (Python/Java line-per-stmt convention) AND a global variant for JS/TS,
    // whose constructors commonly inline assignments on the same line as the
    // opening brace:  `constructor(name) { this.name = name; }`.
    const fieldAssignRe = new RegExp(`^\\s*${SELF}\\.([A-Za-z_]\\w*)\\s*=\\s*(.+?)(?:;\\s*)?$`);
    const fieldAssignReG = new RegExp(`${SELF}\\.([A-Za-z_]\\w*)\\s*=\\s*([^;}\\n]+)`, 'g');
    const commentPrefix = isPython ? '#' : '//';
    for (const type of types) {
        if (type.kind !== 'class')
            continue;
        if (type.name === '<module>')
            continue;
        // Locate constructor.
        //   - Python: __init__
        //   - JavaScript/TypeScript: literal method name `constructor`
        //   - Java: method whose name === class name
        let ctor;
        for (const m of type.methods) {
            if (isPython) {
                if (m.name === '__init__') {
                    ctor = m;
                    break;
                }
            }
            else if (isJs) {
                if (m.name === 'constructor') {
                    ctor = m;
                    break;
                }
            }
            else if (isJava) {
                if (m.name === type.name) {
                    ctor = m;
                    break;
                }
            }
        }
        if (!ctor)
            continue;
        // Constructor parameter name set (skip the implicit `self` / `this`).
        const paramNames = new Set();
        for (const p of ctor.parameters) {
            if (p.name === 'self' || p.name === 'this')
                continue;
            paramNames.add(p.name);
        }
        // Field → { assignment line, derived source type } map.
        const fieldTaint = new Map();
        const ctorStart = ctor.start_line;
        const ctorEnd = ctor.end_line;
        for (let i = ctorStart - 1; i < Math.min(ctorEnd, lines.length); i++) {
            const line = lines[i] ?? '';
            if (line.trim().startsWith(commentPrefix))
                continue;
            // Collect (fieldName, rhs) pairs from this line. Anchored regex
            // catches one-stmt-per-line shapes (Python/Java); global regex
            // additionally catches inline assignments in JS/TS constructors.
            const pairs = [];
            const anchored = line.match(fieldAssignRe);
            if (anchored)
                pairs.push({ field: anchored[1], rhs: anchored[2].trim().replace(/;\s*$/, '') });
            if (isJs) {
                for (const m of line.matchAll(fieldAssignReG)) {
                    const field = m[1];
                    const rhs = m[2].trim().replace(/;\s*$/, '');
                    if (!pairs.some(p => p.field === field))
                        pairs.push({ field, rhs });
                }
            }
            if (pairs.length === 0)
                continue;
            for (const { field: fieldName, rhs } of pairs) {
                let sourceType = null;
                if (paramNames.has(rhs)) {
                    sourceType = 'interprocedural_param';
                }
                else if (isJava && javaHttpPattern.test(rhs)) {
                    sourceType = 'http_param';
                }
                else if (isPython) {
                    for (const { pattern, type } of PYTHON_TAINTED_PATTERNS) {
                        if (pattern.test(rhs)) {
                            sourceType = type;
                            break;
                        }
                    }
                }
                else if (isJs) {
                    for (const { pattern, type } of JS_TAINTED_PATTERNS) {
                        if (pattern.test(rhs)) {
                            sourceType = type;
                            break;
                        }
                    }
                }
                if (sourceType) {
                    fieldTaint.set(fieldName, { line: i + 1, type: sourceType });
                }
            }
        }
        if (fieldTaint.size === 0)
            continue;
        // Emit one source per tainted field, bound to `(self|this).<field>` so
        // any method whose body references that expression on a sink line is
        // matched by the variable-name scan in TaintPropagationPass.
        for (const [fieldName, info] of fieldTaint) {
            sources.push({
                type: info.type,
                location: `${type.name}.${SELF}.${fieldName} (constructor-injected field, #78)`,
                severity: 'high',
                line: info.line,
                confidence: 0.85,
                variable: `${SELF}.${fieldName}`,
            });
        }
        // Detect getters / @property accessors whose body is a single
        // `return (this|self).<taintedField>` and emit a source bound to the
        // call-shape used by callers.
        for (const m of type.methods) {
            if (m === ctor)
                continue;
            // A getter takes only the implicit receiver (Python) or no params (Java).
            const nonSelfParams = m.parameters.filter(p => p.name !== 'self' && p.name !== 'this');
            if (nonSelfParams.length !== 0)
                continue;
            const mStart = m.start_line;
            const mEnd = m.end_line;
            let returnedField = null;
            let returnStatementCount = 0;
            // Match `return (this|self).<field>` anywhere on a line — handles
            // both single-line Java getters (`public String getName() { return this.name; }`)
            // and multi-line getters / @property bodies.
            const returnRe = new RegExp(`\\breturn\\s+${SELF}\\.([A-Za-z_]\\w*)\\s*[;}]?`);
            // cognium-dev #105 (Sprint 21 B.1) — recognise allowlist-style
            // guards inside the getter body. When the getter contains an
            // `if <ref> (not in|in) <UPPER_CONST>:` membership check followed
            // within ≤2 lines by `raise` / `abort` / `return None` / `return ""`,
            // treat the getter as a sanitizer rather than a taint source: the
            // unmatched-host branch raises, so the value that flows past the
            // guard is constrained to the allowlist. Conventional UPPER_SNAKE
            // constant naming distinguishes a true allowlist from an incidental
            // cache lookup (e.g. `if x in self.CACHE: return self.url` — the
            // GUARD.1-noisy fixture).
            // Python:  `if [self.]url not in self.ALLOWED:` + `raise`/`abort`/`return None`
            // Java/JS: `if (!ALLOWED.contains(x))` / `!ALLOWED.includes(x)`/`!ALLOWED.has(x)`
            //          + `throw`/`return null`
            const guardRePy = /\bif\s+[\w.]+\s+(?:not\s+)?in\s+(?:self\.)?[A-Z_][A-Z0-9_]*\s*:/;
            const guardThrowRePy = /^\s*(?:raise\b|abort\b|return\s+(?:None\b|''|""|\)?$))/;
            const guardReJv = /\bif\s*\(\s*!\s*(?:this\.)?[A-Z_][A-Z0-9_]*\s*\.\s*(?:contains|includes|has|matches)\s*\(/;
            const guardThrowReJv = /^\s*(?:throw\b|return\s+null\b)/;
            const guardRe = isPython ? guardRePy : guardReJv;
            const guardThrowRe = isPython ? guardThrowRePy : guardThrowReJv;
            let hasAllowlistGuard = false;
            for (let i = mStart - 1; i < Math.min(mEnd, lines.length); i++) {
                const raw = lines[i] ?? '';
                const trimmed = raw.trim();
                if (!trimmed)
                    continue;
                if (trimmed.startsWith(commentPrefix))
                    continue;
                const rm = trimmed.match(returnRe);
                if (rm) {
                    returnedField = rm[1];
                    returnStatementCount++;
                }
                else if (/\breturn\b/.test(trimmed)) {
                    // Body contains a non-matching return → not a simple getter.
                    returnStatementCount = 99;
                    break;
                }
                // Allowlist guard detection — look ahead ≤2 lines for the throw/raise.
                if (guardRe.test(trimmed)) {
                    for (let j = i + 1; j < Math.min(i + 4, mEnd, lines.length); j++) {
                        const next = (lines[j] ?? '');
                        if (guardThrowRe.test(next)) {
                            hasAllowlistGuard = true;
                            break;
                        }
                    }
                }
            }
            if (returnStatementCount === 1 && returnedField && fieldTaint.has(returnedField) && !hasAllowlistGuard) {
                const fieldInfo = fieldTaint.get(returnedField);
                // Java: caller writes `getName()` / `this.getName()` / `obj.getName()`.
                //   → match `\bgetName\b`.
                // Python @property: caller writes `self.target` / `obj.target`.
                //   → match `\bself\.target\b` (paren-less access).
                const getterVar = isPython ? `${SELF}.${m.name}` : m.name;
                sources.push({
                    type: fieldInfo.type,
                    location: `${type.name}.${m.name} returns tainted field '${returnedField}' (#78)`,
                    severity: 'high',
                    line: m.start_line,
                    confidence: 0.85,
                    variable: getterVar,
                });
            }
        }
    }
    return sources;
}
/**
 * Issue #78 round 2 — Static field stores (intra-class, Java).
 *
 * Pattern:
 *   class Config {
 *     private static String dbHost;
 *     public static void init(HttpServletRequest req) {
 *       dbHost = req.getParameter("h");   // taint flows in
 *     }
 *     public static Process query() {
 *       return Runtime.getRuntime().exec(dbHost);  // tainted use
 *     }
 *   }
 *
 * For each Java class, walk static-method bodies for assignments to a
 * static field (either bare `<field>` or `<ClassName>.<field>`). When the
 * RHS matches a known HTTP source receiver expression, emit a synthetic
 * source with `variable: '<field>'` (and `'<ClassName>.<field>'` for
 * qualified reads). The variable-name scan in `TaintPropagationPass`
 * then matches sink expressions in sibling methods that reference the
 * field by its bare name.
 *
 * Confidence 0.85 — same band as the constructor-injected field path.
 * Java only (Python `staticmethod` patterns are handled separately by
 * `findPythonAssignmentSources`).
 */
function findStaticFieldSources(types, sourceCode, language) {
    if (language !== 'java')
        return [];
    const sources = [];
    const lines = sourceCode.split('\n');
    const javaHttpPattern = /\b(?:req|request|httpRequest|servletRequest|httpServletRequest)\.(?:getParameter|getParameterValues|getParameterMap|getHeader|getHeaders|getCookies|getQueryString|getPathInfo|getRequestURI|getRequestURL|getInputStream|getReader)\b/;
    for (const type of types) {
        if (type.kind !== 'class')
            continue;
        if (type.name === '<module>')
            continue;
        const staticFields = new Set();
        for (const f of type.fields) {
            if (f.modifiers.includes('static'))
                staticFields.add(f.name);
        }
        if (staticFields.size === 0)
            continue;
        const qualifiedAssignRe = new RegExp(`^\\s*${type.name}\\.([A-Za-z_]\\w*)\\s*=\\s*(.+?)(?:;\\s*)?$`);
        const bareAssignRe = /^\s*([A-Za-z_]\w*)\s*=\s*(.+?)(?:;\s*)?$/;
        for (const m of type.methods) {
            if (!m.modifiers.includes('static'))
                continue;
            const mStart = m.start_line;
            const mEnd = m.end_line;
            for (let i = mStart - 1; i < Math.min(mEnd, lines.length); i++) {
                const line = lines[i] ?? '';
                const trimmed = line.trim();
                if (!trimmed || trimmed.startsWith('//'))
                    continue;
                let fieldName = null;
                let rhs = null;
                const qm = trimmed.match(qualifiedAssignRe);
                if (qm) {
                    fieldName = qm[1];
                    rhs = qm[2];
                }
                else {
                    const bm = trimmed.match(bareAssignRe);
                    if (bm) {
                        fieldName = bm[1];
                        rhs = bm[2];
                    }
                }
                if (!fieldName || !rhs)
                    continue;
                if (!staticFields.has(fieldName))
                    continue;
                rhs = rhs.trim().replace(/;\s*$/, '');
                if (!javaHttpPattern.test(rhs))
                    continue;
                sources.push({
                    type: 'http_param',
                    location: `${type.name}.${fieldName} static field set in ${m.name}() — #78 round 2`,
                    severity: 'high',
                    line: i + 1,
                    confidence: 0.85,
                    variable: fieldName,
                });
                sources.push({
                    type: 'http_param',
                    location: `${type.name}.${fieldName} static field (qualified read alias) — #78 round 2`,
                    severity: 'high',
                    line: i + 1,
                    confidence: 0.85,
                    variable: `${type.name}.${fieldName}`,
                });
            }
        }
    }
    return sources;
}
const JAVA_HTTP_RHS_PATTERN = /\b(?:req|request|httpRequest|servletRequest|httpServletRequest)\.(?:getParameter|getParameterValues|getParameterMap|getHeader|getHeaders|getCookies|getQueryString|getPathInfo|getRequestURI|getRequestURL|getInputStream|getReader)\b/;
/** Shared line matchers for reflection field get/set heuristics (#1198). */
const JAVA_DECLARE_FIELD_LINE_RE = /^\s*(?:[\w.]+\s+)?Field\s+(\w+)\s*=\s*.+\.(?:getField|getDeclaredField)\s*\(\s*"([^"]+)"\s*\)/;
const JAVA_FIELD_SET_LINE_RE = /^\s*(\w+)\.set\s*\(\s*(\w+)\s*,\s*(\w+)\s*\)\s*;?/;
/** cognium-dev #1198 — heap field stores `base.field = rhs;` (shared for regex-lint budget). */
const JAVA_LOCAL_FIELD_ASSIGN_LINE_RE = /^\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*=\s*(.+?);\s*$/;
const JAVA_BARE_ASSIGN_LINE_RE = /^\s*([A-Za-z_]\w*)\s*=\s*(.+?)(?:;\s*)?$/;
/**
 * cognium-dev #1198 — Instance (non-static) field assigned from HTTP in any method.
 * Complements constructor-only #78 field sources (SecuriBench `Refl2` writes `name` in
 * `doGet`, not the ctor).
 */
function findJavaInstanceFieldHttpSources(types, sourceCode, language) {
    if (language !== 'java')
        return [];
    const sources = [];
    const lines = sourceCode.split('\n');
    for (const type of types) {
        if (type.kind !== 'class' || type.name === '<module>')
            continue;
        const instanceFields = new Set(type.fields.filter(f => !f.modifiers.includes('static')).map(f => f.name));
        if (instanceFields.size === 0)
            continue;
        for (const m of type.methods) {
            const mStart = m.start_line;
            const mEnd = m.end_line;
            for (let i = mStart - 1; i < Math.min(mEnd, lines.length); i++) {
                const trimmed = (lines[i] ?? '').trim();
                if (!trimmed || trimmed.startsWith('//'))
                    continue;
                const bm = trimmed.match(JAVA_BARE_ASSIGN_LINE_RE);
                if (!bm)
                    continue;
                const fieldName = bm[1];
                const rhs = bm[2].trim().replace(/;\s*$/, '');
                if (!instanceFields.has(fieldName))
                    continue;
                if (!JAVA_HTTP_RHS_PATTERN.test(rhs))
                    continue;
                sources.push({
                    type: 'http_param',
                    location: `${type.name}.${fieldName} instance field (this.) set in ${m.name}() — #1198`,
                    severity: 'high',
                    line: i + 1,
                    confidence: 0.85,
                    variable: `this.${fieldName}`,
                });
            }
        }
    }
    return sources;
}
/**
 * cognium-dev #1198 — `Field.get` on a reflectively looked-up instance field that was
 * tainted earlier in the class (SecuriBench `Refl2`).
 */
function findJavaReflectionFieldGetSources(types, sourceCode, language) {
    if (language !== 'java')
        return [];
    const lines = sourceCode.split('\n');
    const taintedFieldNames = new Set();
    for (const type of types) {
        if (type.kind !== 'class' || type.name === '<module>')
            continue;
        const instanceFields = new Set(type.fields.filter(f => !f.modifiers.includes('static')).map(f => f.name));
        for (const m of type.methods) {
            for (let i = m.start_line - 1; i < Math.min(m.end_line, lines.length); i++) {
                const trimmed = (lines[i] ?? '').trim();
                if (!trimmed || trimmed.startsWith('//'))
                    continue;
                const bm = trimmed.match(JAVA_BARE_ASSIGN_LINE_RE);
                if (!bm)
                    continue;
                const fieldName = bm[1];
                const rhs = bm[2].trim().replace(/;\s*$/, '');
                if (instanceFields.has(fieldName) && JAVA_HTTP_RHS_PATTERN.test(rhs)) {
                    taintedFieldNames.add(fieldName);
                }
            }
        }
    }
    if (taintedFieldNames.size === 0)
        return [];
    const sources = [];
    const fieldVarToName = new Map();
    const fieldGetAssignRe = /^\s*(?:[\w.]+\s+)?(\w+)\s*=\s*\([^)]*\)\s*(\w+)\.get\s*\(/;
    for (let i = 0; i < lines.length; i++) {
        const trimmed = (lines[i] ?? '').trim();
        if (!trimmed || trimmed.startsWith('//'))
            continue;
        const decl = trimmed.match(JAVA_DECLARE_FIELD_LINE_RE);
        if (decl) {
            const [, varName, reflectedField] = decl;
            if (taintedFieldNames.has(reflectedField)) {
                fieldVarToName.set(varName, reflectedField);
            }
            continue;
        }
        const assign = trimmed.match(fieldGetAssignRe);
        if (!assign)
            continue;
        const [, lhs, fieldVar] = assign;
        const reflectedField = fieldVarToName.get(fieldVar);
        if (!reflectedField)
            continue;
        sources.push({
            type: 'http_param',
            location: `Field.get("${reflectedField}") assignment — #1198`,
            severity: 'high',
            line: i + 1,
            confidence: 0.85,
            variable: lhs,
        });
    }
    return sources;
}
/**
 * cognium-dev #1198 — `Field.set` stores HTTP-tainted data into a reflectively
 * looked-up instance field (`Refl3`: set on inner class field, read at sink).
 */
function findJavaReflectionFieldSetSources(types, sourceCode, language) {
    if (language !== 'java')
        return [];
    const lines = sourceCode.split('\n');
    const taintedVars = new Set();
    for (const type of types) {
        if (type.kind !== 'class' || type.name === '<module>')
            continue;
        for (const m of type.methods) {
            for (let i = m.start_line - 1; i < Math.min(m.end_line, lines.length); i++) {
                const trimmed = (lines[i] ?? '').trim();
                if (!trimmed || trimmed.startsWith('//'))
                    continue;
                const bm = trimmed.match(JAVA_BARE_ASSIGN_LINE_RE);
                if (!bm)
                    continue;
                const rhs = bm[2].trim().replace(/;\s*$/, '');
                if (JAVA_HTTP_RHS_PATTERN.test(rhs)) {
                    taintedVars.add(bm[1]);
                }
            }
        }
    }
    if (taintedVars.size === 0)
        return [];
    const fieldVarToName = new Map();
    const sources = [];
    for (let i = 0; i < lines.length; i++) {
        const trimmed = (lines[i] ?? '').trim();
        if (!trimmed || trimmed.startsWith('//'))
            continue;
        const decl = trimmed.match(JAVA_DECLARE_FIELD_LINE_RE);
        if (decl) {
            fieldVarToName.set(decl[1], decl[2]);
            continue;
        }
        const setM = trimmed.match(JAVA_FIELD_SET_LINE_RE);
        if (!setM)
            continue;
        const [, fieldVar, targetObj, valueArg] = setM;
        const reflectedField = fieldVarToName.get(fieldVar);
        if (!reflectedField)
            continue;
        if (!taintedVars.has(valueArg))
            continue;
        sources.push({
            type: 'http_param',
            location: `Field.set("${reflectedField}") on ${targetObj} — #1198`,
            severity: 'high',
            line: i + 1,
            confidence: 0.85,
            variable: `${targetObj}.${reflectedField}`,
        });
    }
    return sources;
}
/**
 * Issue #78 round 2 — Non-bean setter/getter chains (Java).
 *
 * Pattern:
 *   class User {
 *     private String cred;
 *     public void setCred(String c) { this.cred = c; }
 *     public String getCred() { return this.cred; }
 *   }
 *   // caller:
 *   User u = new User();
 *   u.setCred(req.getParameter("c"));
 *   stmt.executeQuery("... " + u.getCred() + " ...");
 *
 * Strategy: for each class, build a `field -> { setter, getter }` map.
 * A setter is a 1-param method whose only body statement is
 * `this.<field> = <param>;`. A getter is a 0-param method whose only
 * body statement is `return this.<field>;` or `return <field>;` (common
 * in SecuriBench heap-widget cases). Then walk the whole source
 * for setter call sites whose argument matches a known HTTP source —
 * emit a synthetic source on the setter call line bound to the *getter*
 * method name, so the variable-name scan in `TaintPropagationPass`
 * matches `\bgetX\b` in any downstream sink expression.
 *
 * Confidence 0.75 — slightly lower than the direct constructor-field
 * path because the call ordering is heuristic.
 */
function findSetterChainSources(types, sourceCode, language) {
    if (language !== 'java')
        return [];
    const sources = [];
    const lines = sourceCode.split('\n');
    const javaHttpPattern = /\b(?:req|request|r|httpRequest|servletRequest|httpServletRequest)\.(?:getParameter|getParameterValues|getParameterMap|getHeader|getHeaders|getCookies|getQueryString|getPathInfo|getRequestURI|getRequestURL|getInputStream|getReader)\b/;
    const setterArgFromHttp = (arg) => {
        const trimmed = arg.trim();
        if (javaHttpPattern.test(trimmed))
            return true;
        const id = /^\s*([A-Za-z_]\w*)\s*$/.exec(trimmed);
        if (!id)
            return false;
        const v = id[1].replace(/[$]/g, '\\$&');
        // cognium-dev#1198 — SecuriBench Basic16 passes taint as a local (`writePayload(s)`)
        // after `String s = req.getParameter(...)`; the setter-chain emitter only
        // matched literal HTTP call expressions in the argument position.
        return new RegExp(`\\b(?:[\\w.<>,\\s]+\\s+)?${v}\\s*=\\s*[^;\\n]*\\b(?:req|request|r|httpRequest|servletRequest|httpServletRequest)\\.(?:getParameter|getParameterValues|getHeader|getCookies|getQueryString|getInputStream|getReader)\\s*\\(`).test(sourceCode);
    };
    for (const type of types) {
        if (type.kind !== 'class')
            continue;
        if (type.name === '<module>')
            continue;
        // Build setter/getter pairs by inspecting per-method bodies.
        const pairs = new Map();
        const setterRe = /this\.([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\s*;?/;
        const staticSetterRe = /^([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\s*;?\s*$/;
        const getterRe = /return\s+(?:this\.)?([A-Za-z_]\w*)\s*;?/;
        for (const m of type.methods) {
            if (m.name === type.name)
                continue; // skip constructor
            const mStart = m.start_line;
            const mEnd = m.end_line;
            // Join the method declaration + body into one string, then isolate the
            // content between the first `{` and the matching last `}`. Handles
            // both single-line methods (`void setX(String x){ this.x = x; }`) and
            // multi-line bodies.
            const fullBody = lines.slice(mStart - 1, Math.min(mEnd, lines.length)).join('\n');
            const open = fullBody.indexOf('{');
            const close = fullBody.lastIndexOf('}');
            if (open < 0 || close < 0 || close <= open)
                continue;
            const inner = fullBody
                .slice(open + 1, close)
                .replace(/\/\/[^\n]*/g, '') // strip line comments
                .trim();
            if (!inner)
                continue;
            // Setter?
            const sm = inner.match(setterRe);
            if (sm && m.parameters.length === 1 && sm[2] === m.parameters[0].name) {
                // Reject if there's *another* statement beyond the matched one.
                const remainder = inner.replace(sm[0], '').trim();
                if (!remainder) {
                    const entry = pairs.get(sm[1]) ?? {};
                    entry.setter = m.name;
                    pairs.set(sm[1], entry);
                    continue;
                }
            }
            // Static setter (`last = v` in `static void remember(String v)`).
            if (m.modifiers.includes('static') &&
                m.parameters.length === 1 &&
                staticSetterRe.test(inner.trim())) {
                const stm = staticSetterRe.exec(inner.trim());
                if (stm && stm[2] === m.parameters[0].name) {
                    const entry = pairs.get(stm[1]) ?? {};
                    entry.setter = m.name;
                    pairs.set(stm[1], entry);
                    continue;
                }
            }
            // Getter?
            const gm = inner.match(getterRe);
            if (gm && m.parameters.length === 0) {
                const remainder = inner.replace(gm[0], '').trim();
                if (!remainder) {
                    const entry = pairs.get(gm[1]) ?? {};
                    entry.getter = m.name;
                    pairs.set(gm[1], entry);
                }
            }
        }
        // For each (field, setter, getter) triple, search the whole source
        // for `<recv>.<setter>(<arg>)` where <arg> matches an HTTP source.
        for (const [, { setter, getter }] of pairs) {
            if (!setter || !getter)
                continue;
            const setterCallRe = new RegExp(`\\b([A-Za-z_]\\w*)\\.${setter}\\s*\\(\\s*([^)]+?)\\s*\\)\\s*;?`);
            const staticSetterCallRe = new RegExp(`\\b${setter}\\s*\\(\\s*([^)]+?)\\s*\\)\\s*;?`);
            for (let i = 0; i < lines.length; i++) {
                const line = lines[i] ?? '';
                const trimmed = line.trim();
                if (!trimmed || trimmed.startsWith('//'))
                    continue;
                const cm = trimmed.match(setterCallRe);
                const scm = !cm ? trimmed.match(staticSetterCallRe) : null;
                const arg = cm ? cm[2] : scm?.[1];
                if (!arg || !setterArgFromHttp(arg))
                    continue;
                sources.push({
                    type: 'http_param',
                    location: `${type.name}.${setter}(tainted) → ${type.name}.${getter}() chain — #78 round 2`,
                    severity: 'high',
                    line: i + 1,
                    confidence: 0.75,
                    variable: getter,
                });
            }
        }
    }
    return sources;
}
/**
 * cognium-dev #1198 — `next.value = name` heap field stores and reference aliases
 * (`head.next = next`) for SecuriBench Basic29-style linked structures.
 */
function findJavaHeapFieldDerivedSources(code, language) {
    if (language !== 'java')
        return [];
    const seeds = new Set();
    for (const line of code.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('//'))
            continue;
        if (!JAVA_HTTP_RHS_PATTERN.test(trimmed))
            continue;
        const eq = trimmed.indexOf('=');
        if (eq < 0)
            continue;
        const rhs = trimmed.slice(eq + 1).trim().replace(/;\s*$/, '');
        if (!JAVA_HTTP_RHS_PATTERN.test(rhs))
            continue;
        const lhs = trimmed.slice(0, eq).trim();
        const bare = JAVA_BARE_ASSIGN_LINE_RE.exec(`${lhs} = ${rhs};`);
        const local = bare
            ? bare[1]
            : lhs.split(/\s+/).pop() ?? '';
        if (isSimpleJavaLocalIdent(local))
            seeds.add(local);
    }
    if (seeds.size === 0)
        return [];
    const derived = buildJavaTaintedVars(code, seeds);
    const sources = [];
    for (const [varName, line] of derived) {
        if (!varName.includes('.'))
            continue;
        const lineText = code.split('\n')[line - 1]?.trim() ?? '';
        const m = JAVA_LOCAL_FIELD_ASSIGN_LINE_RE.exec(lineText);
        if (!m)
            continue;
        const written = `${m[1]}.${m[2]}`;
        // Direct write or same-line alias (e.g. head.next.value after next.value = name).
        if (varName !== written && !varName.endsWith(`.${m[2]}`))
            continue;
        if (varName === written && isJavaHeapFieldStronglyUpdated(code, line - 1, m[1], m[2]))
            continue;
        sources.push({
            type: 'http_param',
            location: `heap field read ${varName} — #1198`,
            severity: 'high',
            line,
            confidence: 0.8,
            variable: varName,
        });
    }
    return sources;
}
const JAVA_LITERAL_RHS_RE = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)'|-?\d[\w.]*|true|false|null)$/;
const JAVA_JUMP_RE = /\b(?:return|break|continue|throw|yield)\b/;
// `[final] [Type] local = <literal>;`: no call, division, array or field access.
const JAVA_NON_THROWING_STMT_RE = new RegExp('^(?:final\\s+)?(?:[A-Za-z_][\\w.]*(?:<[^;=()]*>)?(?:\\s*\\[\\s*\\])*\\s+)?' +
    `[A-Za-z_]\\w*\\s*=\\s*(?:${JAVA_LITERAL_RHS_RE.source.slice(1, -1)})\\s*;$`);
/**
 * True when line `idx` sits inside a `try` or `catch` block, at any depth.
 * Walks back over the enclosing blocks and checks the header of each.
 */
function isInsideJavaTryOrCatch(lines, idx) {
    let depth = 0;
    for (let i = idx - 1; i >= 0; i--) {
        const line = lines[i].replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');
        for (let j = line.length - 1; j >= 0; j--) {
            if (line[j] === '}')
                depth++;
            else if (line[j] === '{') {
                if (depth > 0) {
                    depth--;
                    continue;
                }
                let header = line.slice(0, j).trim();
                for (let k = i - 1; !header && k >= 0; k--)
                    header = lines[k].trim();
                if (/\btry\s*(?:\(.*\))?$/.test(header) || /\bcatch\s*\(.*\)$/.test(header)) {
                    return true;
                }
            }
        }
    }
    return false;
}
/**
 * Strong update of a heap field (SecuriBench StrongUpdates3): the tainted
 * write `recv.field = x;` on line `writeIdx` is overwritten by a later
 * `recv.field = <literal>;` before any read. Only the plain straight-line case
 * counts, so anything unsure keeps the taint:
 *   - the kill is in the same block, and the lines between the two writes have
 *     no braces, jumps or calls and do not mention `recv`;
 *   - the line before the kill ends a statement (no brace-less `if`/`else`);
 *   - inside a `try` or `catch`, every statement between the writes cannot
 *     throw (a local assigned a literal), so no exception path skips the kill;
 *   - the tainted write is alone on its line;
 *   - every read of `recv.field` comes after the kill, and no later write of
 *     the field (plain, compound or `++`/`--`) stores anything but a literal;
 *   - no method is called on `recv` after the kill, since it may write the field;
 *   - `recv` is only ever used as `recv.<member>` or assigned to, never passed
 *     or copied, so no other reference can read the field.
 */
function isJavaHeapFieldStronglyUpdated(code, writeIdx, recv, field) {
    const lines = code.split('\n').map(stripJavaTrailingLineComment);
    const recvRe = new RegExp(`\\b${recv}\\b`);
    const fieldRe = new RegExp(`(?<![\\w.])${recv}\\s*\\.\\s*${field}\\b`, 'g');
    const fieldWriteRe = new RegExp(`^\\s*${recv}\\.${field}\\s*=(?!=)\\s*(.+?);\\s*$`);
    let killIdx = -1;
    for (let i = writeIdx + 1; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*'))
            continue;
        const w = fieldWriteRe.exec(line);
        if (w) {
            if (!JAVA_LITERAL_RHS_RE.test(w[1].trim()))
                return false;
            killIdx = i;
            break;
        }
        if (/[{}]/.test(trimmed) || JAVA_JUMP_RE.test(trimmed))
            return false;
        if (/[\w)\]>]\s*\(/.test(trimmed) || recvRe.test(trimmed))
            return false;
    }
    if (killIdx < 0)
        return false;
    for (let i = killIdx - 1; i > writeIdx; i--) {
        const trimmed = lines[i].trim();
        if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*'))
            continue;
        if (!trimmed.endsWith(';'))
            return false;
        break;
    }
    // Inside a `try` or `catch`, an exception between the two writes skips the
    // kill and reaches a handler, a `finally` or the code after the statement,
    // any of which can read the field. Only statements that cannot throw count.
    if (isInsideJavaTryOrCatch(lines, killIdx)) {
        for (let i = writeIdx + 1; i < killIdx; i++) {
            const trimmed = lines[i].trim();
            if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*'))
                continue;
            if (!JAVA_NON_THROWING_STMT_RE.test(trimmed))
                return false;
        }
    }
    // Every mention of `recv` must be a member access or an assignment to it.
    const mentionRe = new RegExp(`(?<![\\w.])${recv}\\b(?!\\s*\\.)(?!\\s*=(?!=))`);
    // A method on `recv` may write the field (`b.setValue(name)`).
    const recvCallRe = new RegExp(`(?<![\\w.])${recv}\\s*\\.\\s*[A-Za-z_]\\w*\\s*\\(`);
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].replace(/"(?:[^"\\]|\\.)*"/g, '""');
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*'))
            continue;
        if (mentionRe.test(line))
            return false;
        // The tainted write must be alone on its line: a read after it on the same
        // line (`b.value = name; writer.println(b.value);`) comes before the kill.
        if (i === writeIdx) {
            if (trimmed.indexOf(';') !== trimmed.length - 1)
                return false;
            continue;
        }
        if (i === killIdx)
            continue;
        if (i > killIdx && recvCallRe.test(line))
            return false;
        for (const fm of line.matchAll(fieldRe)) {
            if (i < killIdx)
                return false;
            // `++b.value`, `b.value++`, `b.value += x`: a write of a non-literal.
            if (/(?:\+\+|--)\s*$/.test(line.slice(0, fm.index)))
                return false;
            const after = line.slice((fm.index ?? 0) + fm[0].length);
            if (/^\s*(?:\+\+|--|(?:[-+*/%&|^]|<<|>>>?)=)/.test(after))
                return false;
            const w = /^\s*=(?!=)\s*([^;]*)/.exec(after);
            if (w && !JAVA_LITERAL_RHS_RE.test(w[1].trim()))
                return false;
        }
    }
    return true;
}
/**
 * Explicit ASP.NET Core request sources (cognium-dev C#/.NET Phase-1).
 *
 * Model binding (`Get([FromQuery] string id)`) is already covered by
 * interprocedural-param seeding, but a direct read from the request object —
 * `var id = Request.Query["id"]` — is an `element_access_expression`, not a
 * call, so nothing seeded it. Recognise assignments whose RHS reads from the
 * ASP.NET request surface (`Request.Query`/`Form`/`Headers`/`Cookies`/
 * `QueryString`/`RouteValues`/`Body`/`Files`, optionally via `HttpContext.` /
 * `context.`) and seed the LHS variable as an `http_param` source so the
 * text-scan propagation bridges it to sinks.
 */
/**
 * Go process-argv sources (cognium-dev#213). `os.Args` is a package-level
 * variable, not a call, so the method-based source model never seeds it. Bind
 * the LHS of `v := os.Args[i]` / `v = os.Args[i]` (and the whole-slice
 * `v := os.Args`), plus the value var of `for _, v := range os.Args`, as
 * `io_input`. `len(os.Args)` and other non-assignment reads do not match (there
 * is no `<ident> =` immediately before `os.Args`), so a length guard is safe.
 */
function findGoArgvSources(sourceCode, language) {
    if (language !== 'go')
        return [];
    const sources = [];
    const lines = sourceCode.split('\n');
    const rangeRe = /\bfor\b[^;{]*?,\s*([A-Za-z_]\w*)\s*:?=\s*range\s+os\.Args\b/;
    const assignRe = /\b([A-Za-z_]\w*)\s*:?=\s*os\.Args\b/;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const rm = rangeRe.exec(line);
        const m = rm ?? assignRe.exec(line);
        if (!m)
            continue;
        const varName = m[1];
        const lineNumber = i + 1;
        if (sources.some(s => s.line === lineNumber && s.variable === varName))
            continue;
        sources.push({
            type: 'io_input',
            location: `${varName} = os.Args`,
            severity: 'high',
            line: lineNumber,
            confidence: 1.0,
            variable: varName,
        });
    }
    return sources;
}
/**
 * Go archive-entry names — Zip Slip / Tar Slip (CWE-22), cognium-dev#374.
 *
 * Zip Slip IS modelled, but only for Java: `ZipEntry.getName`,
 * `ZipArchiveEntry.getName`, `TarArchiveEntry.getName` (issue #52) are METHOD
 * calls, and the source matcher is method-based. In Go the entry name is a
 * struct FIELD —
 *
 *     for _, f := range r.File { p := filepath.Join(dest, f.Name); os.Create(p) }
 *     hdr, err := tr.Next();     p := filepath.Join(dest, hdr.Name)
 *
 * — so nothing matched and Go archive extraction was entirely invisible. That
 * is the dominant CWE-22 shape in the Cisco vuln-localization Go corpus: its
 * ground-truth files are extractors (`unzip.go`, `uzip.go`, the singularity
 * squashfs unpacker), and CWE-22 is the single largest taint-class miss there
 * (15 of 17 repos).
 *
 * An archive entry name is attacker-controlled whenever the archive is: it can
 * contain `../` or an absolute path, which is the whole vulnerability.
 *
 * Gated three ways to keep it off unrelated `.Name` reads, which are extremely
 * common in Go:
 *   1. the file must import `archive/zip` or `archive/tar`;
 *   2. the entry variable must be bound by a recognised archive idiom —
 *      `range <x>.File` (zip) or `<v>, _ := <r>.Next()` (tar);
 *   3. only a read of THAT variable's `.Name` counts.
 *
 * `file_input` matches the type the Java archive-entry sources already use, so
 * the existing source -> sink reach map applies unchanged.
 */
function findGoArchiveEntrySources(sourceCode, language) {
    if (language !== 'go')
        return [];
    if (!/\bimport\b[\s\S]{0,400}?archive\/(?:zip|tar)|"archive\/(?:zip|tar)"/.test(sourceCode))
        return [];
    const sources = [];
    const lines = sourceCode.split('\n');
    // 1. Collect entry variables bound by an archive idiom.
    const entryVars = new Set();
    const zipRange = /\bfor\b[^;{]*?,\s*([A-Za-z_]\w*)\s*:?=\s*range\s+[A-Za-z_][\w.]*\.File\b/;
    const tarNext = /\b([A-Za-z_]\w*)\s*,\s*[A-Za-z_]\w*\s*:?=\s*[A-Za-z_][\w.]*\.Next\s*\(\s*\)/;
    for (const line of lines) {
        const z = zipRange.exec(line);
        if (z)
            entryVars.add(z[1]);
        const t = tarNext.exec(line);
        if (t)
            entryVars.add(t[1]);
    }
    if (entryVars.size === 0)
        return sources;
    // 2. Bind any variable assigned from a read of `<entry>.Name`.
    const assignRe = /^\s*(?:var\s+)?([A-Za-z_]\w*)\s*(?::?=|=)\s*(.+?)\s*$/;
    for (let i = 0; i < lines.length; i++) {
        const m = assignRe.exec(lines[i]);
        if (!m)
            continue;
        const [, lhs, rhs] = m;
        let matched = null;
        for (const v of entryVars) {
            if (new RegExp(`(?<![\\w.])${v}\\s*\\.\\s*Name\\b`).test(rhs)) {
                matched = v;
                break;
            }
        }
        if (!matched)
            continue;
        const lineNumber = i + 1;
        if (sources.some(sc => sc.line === lineNumber && sc.variable === lhs))
            continue;
        sources.push({
            type: 'file_input',
            location: `${lhs} derived from archive entry name ${matched}.Name (Zip/Tar Slip)`,
            severity: 'high',
            line: lineNumber,
            confidence: 0.9,
            variable: lhs,
        });
    }
    return sources;
}
/**
 * Go multipart upload filenames — the dominant real-world CWE-22 source shape.
 *
 *   file, handler, err := r.FormFile("uploadfile")
 *   f, err := os.OpenFile("./assets/img/"+handler.Filename, os.O_WRONLY, 0666)
 *
 * `handler.Filename` is attacker-controlled: it is whatever the client put in
 * the multipart Content-Disposition header, and Go does NOT sanitise it (the
 * stdlib docs say so explicitly). Concatenated into a path it is a textbook
 * traversal.
 *
 * Found on `vulnerability-goapp/pkg/image/imageUploader.go:83`, where the
 * `os.OpenFile` path_traversal sink now registers but produced no finding
 * because nothing bound `handler` as a source — the sink half of #374 landed
 * without its source half, so the flow count stayed at zero.
 *
 * The source is emitted on the FormFile line bound to the SECOND return value,
 * because the tainted value is reached as `<handler>.Filename` inline inside
 * the sink call rather than through an intermediate assignment. Variables
 * later assigned from `<handler>.Filename` are bound too, for the shape that
 * does go through a local.
 */
function findGoMultipartUploadSources(sourceCode, language) {
    if (language !== 'go')
        return [];
    if (!/\.\s*(?:FormFile|MultipartForm|MultipartReader)\b/.test(sourceCode))
        return [];
    const sources = [];
    const lines = sourceCode.split('\n');
    // 1. `file, handler, err := r.FormFile("field")` — bind the FileHeader.
    const headerVars = new Set();
    const formFileRe = /\b[A-Za-z_]\w*\s*,\s*([A-Za-z_]\w*)\s*(?:,\s*[A-Za-z_]\w*\s*)?:?=\s*[A-Za-z_][\w.]*\.\s*FormFile\s*\(/;
    for (let i = 0; i < lines.length; i++) {
        const m = formFileRe.exec(lines[i]);
        if (!m)
            continue;
        const v = m[1];
        if (v === '_')
            continue;
        headerVars.add(v);
        sources.push({
            type: 'http_param',
            location: `${v}.Filename from r.FormFile (client-supplied upload filename)`,
            severity: 'high',
            line: i + 1,
            confidence: 0.9,
            variable: v,
        });
    }
    // 2. `name := handler.Filename` — bind the local the filename lands in.
    const assignRe = /^\s*(?:var\s+)?([A-Za-z_]\w*)\s*(?::?=|=)\s*(.+?)\s*$/;
    for (let i = 0; i < lines.length; i++) {
        const m = assignRe.exec(lines[i]);
        if (!m)
            continue;
        const [, lhs, rhs] = m;
        if (lhs === '_')
            continue;
        let matched = null;
        for (const v of headerVars) {
            if (new RegExp(`(?<![\\w.])${v}\\s*\\.\\s*Filename\\b`).test(rhs)) {
                matched = v;
                break;
            }
        }
        if (!matched)
            continue;
        const lineNumber = i + 1;
        if (sources.some(sc => sc.line === lineNumber && sc.variable === lhs))
            continue;
        sources.push({
            type: 'http_param',
            location: `${lhs} derived from upload filename ${matched}.Filename`,
            severity: 'high',
            line: lineNumber,
            confidence: 0.9,
            variable: lhs,
        });
    }
    return sources;
}
/**
 * cognium-dev#394 — Go gRPC request messages are remote input.
 *
 *   func (s *Server) Mount(ctx context.Context, req *v1alpha1.MountRequest) (*v1alpha1.MountResponse, error) {
 *     err = json.Unmarshal([]byte(req.GetAttributes()), &attrib)
 *     ...
 *     ioutil.WriteFile(filepath.Join(targetPath, attrib["objectName"]), content, perm)
 *
 * Everything downstream of `req.GetAttributes()` was already modelled; only the
 * root was missing, so three of the four `secrets-store-csi-driver` provider
 * repos in the vuln-localization corpus produced no security finding at all.
 *
 * The rule is scoped by the PARAMETER, never by the method name. `GetX()` is on
 * every protobuf-generated type, so treating the getter itself as a source would
 * repeat the classless-entry mistake removed in #387/#390. What is distinctive
 * is the handler: the canonical unary server signature —
 *
 *   method with a receiver, exported name,
 *   (ctx context.Context, <p> *[pkg.]<Name>Request|Req) (*<T>, error)
 *
 * — and only reads of that one parameter inside that one function count:
 * `<p>.GetX()` (chained getters included) and direct exported-field reads
 * `<p>.X`. Streaming handlers, and messages not named *Request/*Req, are left
 * for a measured follow-up rather than guessed at.
 *
 * Binding follows what the engine already does for HTTP reads:
 *   - `json.Unmarshal([]byte(<p>.GetX()), &v)` binds the out-argument `v`;
 *   - `lhs := <p>.GetX()` binds `lhs` — only when the right-hand side IS the
 *     read (conversions and chained getters allowed). `n, err :=
 *     strconv.ParseUint(<p>.GetPermission(), 10, 32)` binds a parsed integer,
 *     not the attacker's string, and falls through to the inline case;
 *   - a read used inline as a call argument binds the parameter itself, the
 *     token the receiving call actually sees on that line.
 * A read that only feeds a condition (`if len(req.GetName()) == 0`) binds
 * nothing and is skipped: an unbound source on a line with no call to carry it
 * only feeds the proximity pairing measured in #387.
 */
function findGoGrpcRequestSources(sourceCode, language) {
    if (language !== 'go')
        return [];
    if (!sourceCode.includes('context.Context'))
        return [];
    const sources = [];
    const lines = sourceCode.split('\n');
    const sigRe = /^func\s*\([^)]*\)\s*[A-Z]\w*\s*\(\s*\w+\s+context\.Context\s*,\s*([A-Za-z_]\w*)\s+\*(?:\w+\.)?\w*(?:Request|Req)\s*\)\s*\(\s*\*[\w.]+\s*,\s*error\s*\)\s*\{/;
    const controlRe = /^\s*(?:\}\s*else\s+)?(?:if|for|switch|case|return)\b/;
    for (let i = 0; i < lines.length; i++) {
        const sig = sigRe.exec(lines[i]);
        if (!sig)
            continue;
        const param = sig[1];
        if (param === '_')
            continue;
        // `<p>.GetX()` with no arguments, or an exported field read `<p>.X` that is
        // not itself a call (`req.String()`, `req.Validate()`, `req.ProtoReflect()`).
        const readRe = new RegExp(`(?<![\\w.])${param}\\s*\\.\\s*(?:Get[A-Z]\\w*\\s*\\(\\s*\\)|[A-Z]\\w*\\b(?!\\s*\\())`);
        // The whole right-hand side IS the read — optionally through conversions
        // (`[]byte(…)`, `string(…)`) and chained getters. Only then does the LHS hold
        // the request value; `n, err := strconv.ParseUint(req.GetPermission(), 10, 32)`
        // binds a parsed integer, which is not the attacker's string.
        const directReadRe = new RegExp(`^(?:(?:\\[\\]\\w+|string)\\s*\\(\\s*)*${param}(?:\\s*\\.\\s*(?:Get[A-Z]\\w*\\s*\\(\\s*\\)|[A-Z]\\w*\\b(?!\\s*\\()))+(?:\\s*\\))*$`);
        const numericParseRe = new RegExp(`\\bstrconv\\s*\\.\\s*(?:Atoi|ParseInt|ParseUint|ParseFloat|ParseBool)\\s*\\(\\s*${param}\\s*\\.`);
        // A top-level Go function ends at the first `}` in column 0.
        let end = i + 1;
        while (end < lines.length && !/^\}/.test(lines[end]))
            end++;
        for (let j = i + 1; j < end; j++) {
            const line = lines[j];
            const read = readRe.exec(line);
            if (!read)
                continue;
            // Parsed to a number or bool on the spot: what survives is not a string
            // an injection sink can use.
            if (numericParseRe.test(line))
                continue;
            let variable;
            const unmarshal = /\bUnmarshal\w*\s*\([^&]*&\s*([A-Za-z_]\w*)/.exec(line);
            const assign = /^\s*(?:var\s+)?([A-Za-z_][\w\s,]*?)\s*:?=(?!=)\s*(.+)$/.exec(line);
            if (unmarshal && line.indexOf(read[0]) < line.indexOf('&')) {
                variable = unmarshal[1];
            }
            else if (assign && directReadRe.test(assign[2].trim()) && !controlRe.test(line)) {
                variable = assign[1]
                    .split(',')
                    .map((v) => v.trim())
                    .find((v) => v !== '_' && v !== 'err' && v !== 'ok' && /^[A-Za-z_]\w*$/.test(v));
                if (!variable)
                    continue;
            }
            else if (controlRe.test(line)) {
                continue;
            }
            else {
                // Inline as a call argument: the token the sink actually sees is the
                // parameter, so that is what carries the taint on this line.
                variable = param;
            }
            const lineNumber = j + 1;
            if (sources.some((sc) => sc.line === lineNumber && sc.variable === variable))
                continue;
            sources.push({
                type: 'http_body',
                location: `${read[0].replace(/\s+/g, '')} — field of the gRPC request message \`${param}\``,
                severity: 'high',
                line: lineNumber,
                confidence: 0.85,
                variable,
            });
        }
        i = end;
    }
    return sources;
}
/**
 * cognium-dev #492 — index reads of request form maps.
 *
 * `r.PostForm.Get` / `r.Form.Get` are calls and are registered in the Go
 * plugin. `r.Form[k][0]`, `r.PostForm[k][0]`, and `r.MultipartForm.Value[k]`
 * are index expressions, so they never become a call. Seed the LHS when the
 * receiver is a name declared as `*http.Request`. A local `url.Values` does
 * not match that declaration.
 */
function findGoFormIndexSources(sourceCode, language) {
    if (language !== 'go')
        return [];
    if (!/\.(?:PostForm|Form|MultipartForm)\b/.test(sourceCode))
        return [];
    const lines = sourceCode.split('\n');
    const reqNames = new Set();
    const paramRe = /([A-Za-z_]\w*)\s+\*http\.Request\b/g;
    for (const line of lines) {
        let m;
        paramRe.lastIndex = 0;
        while ((m = paramRe.exec(line)) !== null)
            reqNames.add(m[1]);
    }
    if (reqNames.size === 0)
        return [];
    const alt = [...reqNames].map((n) => n.replace(/\$/g, '\\$')).join('|');
    // Group 3 is PostForm|Form. MultipartForm.Value leaves it unset.
    const indexRe = new RegExp(`^\\s*(?:var\\s+)?([A-Za-z_]\\w*)\\s*(?:,\\s*\\w+\\s*)?:?=\\s*(?:${alt})\\s*\\.\\s*(?:(PostForm|Form)|MultipartForm\\s*\\.\\s*Value)\\s*\\[`);
    const sources = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (/^\s*\/\//.test(line))
            continue;
        const m = indexRe.exec(line);
        if (!m)
            continue;
        const variable = m[1];
        if (variable === '_' || variable === '')
            continue;
        const kind = m[2];
        sources.push({
            type: kind === 'Form' ? 'http_param' : 'http_body',
            location: 'HTTP request form index',
            severity: 'high',
            line: i + 1,
            confidence: 0.9,
            variable,
        });
    }
    return sources;
}
function findGoRequestBodySources(sourceCode, language) {
    if (language !== 'go')
        return [];
    if (!sourceCode.includes('.Body'))
        return [];
    const lines = sourceCode.split('\n');
    // Names declared as `*http.Request` parameters anywhere in the file. `.Body`
    // on one of these is unambiguously the REQUEST body (http_body); `resp.Body`
    // on an `*http.Response` never matches, because its name is not in this set.
    // That is #343 acceptance #4 — request vs response bodies stay distinct.
    const reqNames = new Set();
    const paramRe = /([A-Za-z_]\w*)\s+\*http\.Request\b/g;
    for (const line of lines) {
        let m;
        paramRe.lastIndex = 0;
        while ((m = paramRe.exec(line)) !== null)
            reqNames.add(m[1]);
    }
    if (reqNames.size === 0)
        return [];
    const bodyAlt = [...reqNames].map((n) => n.replace(/\$/g, '\\$')).join('|');
    // `<req>.Body`, tolerant of `io.NopCloser(r.Body)` wrapping around it.
    const bodyRef = `(?<![\\w.])(?:${bodyAlt})\\s*\\.\\s*Body\\b`;
    const sources = [];
    const push = (variable, line, how) => {
        if (variable === '_' || variable === '')
            return;
        if (sources.some((s) => s.line === line && s.variable === variable))
            return;
        sources.push({
            type: 'http_body',
            location: `${how} — HTTP request body`,
            severity: 'high',
            line,
            confidence: 0.85,
            ...(variable ? { variable } : {}),
        });
    };
    const bodyRe = new RegExp(bodyRef);
    // Decode target: `json.NewDecoder(r.Body).Decode(&dst)` /
    // `xml.NewDecoder(r.Body).Decode(&dst)` — dst receives the parsed body.
    const decodeRe = new RegExp(`(?:json|xml)\\s*\\.\\s*NewDecoder\\s*\\(\\s*(?:io\\.NopCloser\\s*\\(\\s*)?(?:${bodyAlt})\\s*\\.\\s*Body\\b[^)]*\\)\\s*\\)?\\s*\\.\\s*Decode\\s*\\(\\s*&\\s*([A-Za-z_]\\w*)`);
    // `io.ReadAll(r.Body)` / `ioutil.ReadAll(r.Body)` — LHS holds the raw bytes.
    const readAllRe = new RegExp(`\\b([A-Za-z_]\\w*)\\s*,\\s*\\w+\\s*:?=\\s*(?:io|ioutil)\\s*\\.\\s*ReadAll\\s*\\(\\s*(?:${bodyAlt})\\s*\\.\\s*Body\\b`);
    // `io.Copy(dst, r.Body)` — dst receives the body bytes.
    const copyRe = new RegExp(`\\bio\\s*\\.\\s*Copy\\s*\\(\\s*([A-Za-z_]\\w*|&\\s*[A-Za-z_]\\w*)\\s*,\\s*(?:${bodyAlt})\\s*\\.\\s*Body\\b`);
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!bodyRe.test(line))
            continue;
        const n = i + 1;
        const dec = decodeRe.exec(line);
        if (dec) {
            push(dec[1], n, `json/xml decode of ${dec[0].split('.')[0]}.Body`);
            continue;
        }
        const ra = readAllRe.exec(line);
        if (ra) {
            push(ra[1], n, 'io.ReadAll(req.Body)');
            continue;
        }
        const cp = copyRe.exec(line);
        if (cp) {
            push(cp[1].replace(/^&\s*/, ''), n, 'io.Copy(dst, req.Body)');
            continue;
        }
    }
    // `sc := bufio.NewScanner(r.Body)` / `br := bufio.NewReader(r.Body)` — the
    // wrapper itself is not the data; its reads are. Each `sc.Text()` /
    // `sc.Bytes()` / `br.ReadString(…)` / `br.ReadBytes(…)` / `br.ReadLine()`
    // inside the same function body is an http_body source. Scoped to the
    // wrapper variable's own block, so an unrelated `sc` elsewhere in the file
    // (e.g. a scanner over os.Stdin) is never seeded.
    const wrapRe = new RegExp(`^\\s*(?:var\\s+)?([A-Za-z_]\\w*)\\s*:?=\\s*bufio\\s*\\.\\s*New(?:Scanner|Reader|ReaderSize)\\s*\\(.*${bodyRef}`);
    const braceDelta = (s) => {
        // Ignore braces inside string/rune literals and trailing comments.
        const code = s.replace(/"(?:[^"\\]|\\.)*"|`[^`]*`|'(?:[^'\\]|\\.)*'/g, '""').replace(/\/\/.*$/, '');
        let d = 0;
        for (const ch of code) {
            if (ch === '{')
                d++;
            else if (ch === '}')
                d--;
        }
        return d;
    };
    for (let i = 0; i < lines.length; i++) {
        const w = wrapRe.exec(lines[i]);
        if (!w)
            continue;
        const wrapper = w[1];
        if (wrapper === '_')
            continue;
        const readRe = new RegExp(`(?<![\\w.])${wrapper}\\s*\\.\\s*(Text|Bytes|ReadString|ReadBytes|ReadLine|ReadSlice)\\s*\\(`);
        const assignRe = new RegExp(`^\\s*(?:var\\s+)?([A-Za-z_][\\w\\s,]*?)\\s*:?=(?!=)\\s*(?:string\\s*\\(\\s*)?${wrapper}\\s*\\.\\s*(?:Text|Bytes|ReadString|ReadBytes|ReadLine|ReadSlice)\\s*\\(`);
        const rebindRe = new RegExp(`(?<![\\w.])${wrapper}\\s*:?=(?!=)`);
        // Walk forward until the block holding the declaration closes.
        let depth = 0;
        for (let j = i + 1; j < lines.length; j++) {
            depth += braceDelta(lines[j - 1]);
            if (depth < 0)
                break;
            const line = lines[j];
            if (/^\s*\/\//.test(line))
                continue;
            if (rebindRe.test(line))
                break; // wrapper re-bound to something else
            const rd = readRe.exec(line);
            if (!rd)
                continue;
            // `line := sc.Text()` binds the LHS. A read used inline as a call
            // argument (`db.Query("…" + sc.Text())`) gets the `<inline>` marker
            // (as #339 does for C#): it matches no real name, so only a sink on
            // this very line is reached. Leaving it with NO variable made
            // findInitialTaint seed every def on the FOLLOWING line by adjacency,
            // so `log.Println(sc.Text())` tainted a constant `x := "fixed"`.
            const as = assignRe.exec(line);
            let variable = '<inline>';
            if (as) {
                const bound = as[1].split(',').map((v) => v.trim()).find((v) => v !== '_' && v !== 'err' && /^[A-Za-z_]\w*$/.test(v));
                if (!bound)
                    continue;
                variable = bound;
            }
            push(variable, j + 1, `bufio ${wrapper}.${rd[1]}() over req.Body`);
        }
    }
    return sources;
}
/** cognium-dev#490 — split `a; b; c` on one line (no `{`), respecting string literals. */
function splitCSharpDepth0Statements(line) {
    if (line.includes('{'))
        return [line];
    const statements = [];
    let start = 0;
    let depth = 0;
    let inStr = null;
    let esc = false;
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (inStr) {
            if (esc) {
                esc = false;
                continue;
            }
            if (c === '\\') {
                esc = true;
                continue;
            }
            if (c === inStr)
                inStr = null;
            continue;
        }
        if (c === '"' || c === "'") {
            inStr = c;
            continue;
        }
        if (c === '(' || c === '[')
            depth++;
        else if (c === ')' || c === ']')
            depth = Math.max(0, depth - 1);
        else if (c === ';' && depth === 0) {
            const part = line.slice(start, i + 1).trim();
            if (part)
                statements.push(part);
            start = i + 1;
        }
    }
    const tail = line.slice(start).trim();
    if (tail)
        statements.push(tail);
    return statements.length > 1 ? statements : [line];
}
function findCSharpRequestSources(sourceCode, language) {
    if (language !== 'csharp')
        return [];
    const sources = [];
    const lines = sourceCode.split('\n');
    // cognium-dev#359 — a `using` declaration binds a local exactly like a
    // plain one, so it must be scanned for request reads too:
    //
    //   var       ms = new MemoryStream(Convert.FromBase64String(Request.Query["b"]));  // bound
    //   using var ms = new MemoryStream(Convert.FromBase64String(Request.Query["b"]));  // was NOT
    //   using (var ms = …)                                                             // was NOT
    //
    // Without the binding there is no source at all, so the CWE-502 on the
    // following `Deserialize(ms)` went silent — and `generateFindings` then
    // attached that sink to whatever source the file did carry, which is how
    // cognium-ai saw a sink in one action reported against a `Request.Query`
    // read in a different one. `using` is the idiomatic form for a disposable,
    // which is exactly what a `MemoryStream` / `StreamReader` carrying a payload
    // is, so this shape is the common case rather than an edge case. Same class
    // of defect as #350 (Java try-with-resources): a resource-declaration syntax
    // the scanner never looked at.
    const assignRe = /^\s*(?:await\s+)?(?:using\s*\(?\s*)?(?:var\s+|[A-Za-z_][\w.<>\[\]]*\s+)?([A-Za-z_]\w*)\s*=\s*(.+?);?\s*$/;
    // cognium-dev#638 — `arr[i] = req.QueryString["k"]` does not match `assignRe`
    // (LHS is an indexer). Seed the array base so cross-file calls that pass
    // `arr` carry taint into `string[]` / `object[]` callee parameters.
    const arrayElementAssignRe = /^\s*([A-Za-z_]\w*)\s*\[[^\]]+\]\s*=\s*(.+?);?\s*$/;
    // cognium-dev#638 step 3 — `box.value = req.QueryString["k"]` seeds the
    // container local so cross-file calls that pass `box` carry taint.
    const memberFieldAssignRe = /^\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*=\s*(.+?);?\s*$/;
    // cognium-dev#638 step 5 — `list.Add(req.QueryString["k"])` seeds the list
    // local so cross-file calls that pass `list` carry taint into callee reads.
    const collectionAddRe = /^\s*([A-Za-z_]\w*)\s*\.\s*Add\s*\(\s*(.+?)\s*\)\s*;?\s*$/;
    // `Request.*` is the inherited controller member. A parameter typed
    // `HttpRequest` / `HttpRequestBase` is the same surface under whatever
    // name the method uses (`req` in Juliet) — cognium-dev#501.
    // Console/stdin reads bind their LHS too (dominant source shape in the NIST
    // Juliet C# corpus). Like `Request.*`, a bare `Console.ReadLine()` returns a
    // value that nothing else seeds a variable for, so bind it as `io_input`.
    const consoleReadRe = /\bConsole\s*\.\s*ReadLine\s*\(/;
    // Environment reads are attacker-influenced on many deployments (containers,
    // CI, .env loaders) — env→sql / env→shell FNs (#277). Bind the LHS as
    // `env_input`. Binding here (not a bare return_tainted source) avoids the
    // unbound-source over-fire seen in #271.
    const envReadRe = /\bEnvironment\s*\.\s*GetEnvironmentVariables?\s*(?:\(|\[)/;
    // `IFormFile.FileName` is client-supplied metadata, not a server-assigned
    // name — the upload path-traversal vector (`"/uploads/" + file.FileName`,
    // cognium-dev#275). Scoped to variables actually declared `IFormFile`, so an
    // unrelated `.FileName` on some other type is not seeded. Note this is
    // narrower than treating the parameter itself as a source: the file CONTENT
    // arrives separately and `IFormFileCollection` stays in
    // CSHARP_NON_INPUT_TYPES — only the attacker-settable metadata is tainted.
    // `\s+` after the type name keeps `IFormFileCollection files` from matching.
    const formFileParams = new Set();
    const formFileDeclRe = /\bIFormFile\s+([A-Za-z_]\w*)/g;
    // Inherited `Request` plus any local declared `HttpRequest` / `HttpRequestBase`
    // (nullable `HttpRequest?` included). `HttpRequestMessage` does not match:
    // the type token must be followed by whitespace, not more identifier text.
    const httpRequestReceivers = new Set(['Request']);
    const httpRequestDeclRe = /\b(?:HttpRequest|HttpRequestBase)\??\s+([A-Za-z_]\w*)/g;
    // cognium-dev#502 — I/O and database reads, mirroring Java's
    // `BufferedReader.readLine` (io_input) and `ResultSet.getString` (db_input).
    // Declared-type scoped for the same reason #501 needed it: the method names
    // are generic (`ReadLine`, `GetString`), so matching them on any receiver
    // would fire on unrelated types. A registry row cannot do this — the
    // receiver's type is not resolved for a `SqlDataReader rdr` parameter — and
    // binding here also gives the LHS a `variable`, which a bare
    // `return_tainted` row does not, so the flow can form when the read sits
    // inside a nested `using` / `try` block (the Juliet shape).
    const streamReaderVars = new Set();
    const streamReaderDeclRe = /\b(?:StreamReader|TextReader|BinaryReader)\??\s+([A-Za-z_]\w*)/g;
    const dbReaderVars = new Set();
    const dbReaderDeclRe = /\b(?:SqlDataReader|DbDataReader|IDataReader|OdbcDataReader|OleDbDataReader)\??\s+([A-Za-z_]\w*)/g;
    for (const line of lines) {
        const formRe = new RegExp(formFileDeclRe.source, 'g');
        let d;
        while ((d = formRe.exec(line)) !== null)
            formFileParams.add(d[1]);
        const reqRe = new RegExp(httpRequestDeclRe.source, 'g');
        while ((d = reqRe.exec(line)) !== null)
            httpRequestReceivers.add(d[1]);
        const srRe = new RegExp(streamReaderDeclRe.source, 'g');
        while ((d = srRe.exec(line)) !== null)
            streamReaderVars.add(d[1]);
        const dbRe = new RegExp(dbReaderDeclRe.source, 'g');
        while ((d = dbRe.exec(line)) !== null)
            dbReaderVars.add(d[1]);
    }
    const streamReadRe = streamReaderVars.size > 0
        ? new RegExp(`\\b(?:${[...streamReaderVars].join('|')})\\s*\\.\\s*(?:ReadLine|ReadToEnd|ReadLineAsync|ReadToEndAsync|ReadBlock|Read)\\s*\\(`)
        : null;
    const dbReadRe = dbReaderVars.size > 0
        ? new RegExp(`\\b(?:${[...dbReaderVars].join('|')})\\s*\\.\\s*(?:GetString|GetValue|GetInt32|GetInt64|GetDecimal|GetDateTime|GetFieldValue|\\[)`)
        : null;
    const formFileReadRe = formFileParams.size > 0
        ? new RegExp(`\\b(?:${[...formFileParams].join('|')})\\s*\\.\\s*(?:FileName|ContentType)\\b`)
        : null;
    const requestReadRe = new RegExp(`\\b(?:${[...httpRequestReceivers].join('|')})\\s*\\.\\s*(?:Query|Form|Headers|Cookies|QueryString|RouteValues|Body|Files|Params)\\b`);
    const classify = (text) => requestReadRe.test(text)
        ? 'http_param'
        : formFileReadRe?.test(text)
            ? 'http_param'
            : consoleReadRe.test(text)
                ? 'io_input'
                : envReadRe.test(text)
                    ? 'env_input'
                    : streamReadRe?.test(text)
                        ? 'io_input'
                        : dbReadRe?.test(text)
                            ? 'db_input'
                            : null;
    // cognium-dev#339 — a bare expression statement reads the request INLINE in
    // the call, with no local to bind:
    //
    //   var s = File.Create(Path.Combine("/uploads", file.FileName));   // bound (LHS `s`)
    //           File.Create(Path.Combine("/uploads", file.FileName));   // was NOT
    //
    // Java/Python/JS already seed such inline reads as call-anchored sources on
    // the statement line, which the taint pass's inline-colocation step pairs
    // with a sink on that same line. Mirror that shape here: a source anchored
    // on the statement (see `variable` below). Scoped to a single-line statement
    // that opens with a call (`Recv.M(` / `M(`), so a declaration, `return`,
    // control-flow header or a multi-line fragment is never seeded this way.
    //
    // The read must sit INSIDE the statement's argument list. A read that is
    // the statement's own callee or receiver — `Console.ReadLine();` (value
    // discarded), `Request.Body.CopyToAsync(ms);` — is not passed to anything
    // on this line, so there is nothing for it to reach here.
    const inlineReads = [
        [requestReadRe, 'http_param'],
        [formFileReadRe, 'http_param'],
        [consoleReadRe, 'io_input'],
        [envReadRe, 'env_input'],
        [streamReadRe, 'io_input'],
        [dbReadRe, 'db_input'],
    ];
    const inlineRead = (text) => {
        const argsStart = text.indexOf('(');
        for (const [re, type] of inlineReads) {
            if (!re)
                continue;
            const g = new RegExp(re.source, 'g');
            let hit;
            while ((hit = g.exec(text)) !== null) {
                if (hit.index > argsStart) {
                    return { type, read: hit[0].replace(/\s+/g, '').replace(/[([]$/, '') };
                }
            }
        }
        return null;
    };
    const exprStmtCallRe = /^\s*(?:await\s+)?[A-Za-z_][\w.]*(?:<[^>]*>)?\s*\(.*\)\s*;\s*$/;
    const nonCallKeywordRe = /^\s*(?:await\s+)?(?:if|while|for|foreach|switch|using|lock|return|throw|catch|when|nameof|typeof|sizeof|default)\b/;
    // cognium-dev#504 — an assignment nested in a same-line block is not the
    // whole line, so `assignRe` misses it:
    //   try { data = Console.ReadLine(); } catch (Exception) { }   // was NOT
    //   data = Console.ReadLine();                                  // bound
    // `(?!=)` keeps `==` from looking like an assignment. A full-line comment
    // is skipped; the rest of this scanner already ignores comment text only
    // when it is not the line's code.
    const embeddedAssignRe = /(?:^|[{;])\s*(?:await\s+)?(?:using\s*\(?\s*)?(?:var\s+|[A-Za-z_][\w.<>\[\]]*\s+)?([A-Za-z_]\w*)\s*=(?!=)\s*([^;{}]+)/;
    for (let i = 0; i < lines.length; i++) {
        for (const stmt of splitCSharpDepth0Statements(lines[i])) {
            const arrEl = arrayElementAssignRe.exec(stmt);
            if (arrEl) {
                const [, baseName, rhs] = arrEl;
                const type = classify(rhs);
                if (type && baseName) {
                    const lineNumber = i + 1;
                    if (!sources.some(s => s.line === lineNumber && s.variable === baseName)) {
                        sources.push({
                            type,
                            location: `${baseName}[…] = ${rhs.trim().substring(0, 50)}${rhs.length > 50 ? '...' : ''}`,
                            severity: type === 'db_input' ? 'medium' : 'high',
                            line: lineNumber,
                            confidence: 1.0,
                            variable: baseName,
                        });
                    }
                    continue;
                }
            }
            const memEl = memberFieldAssignRe.exec(stmt);
            if (memEl) {
                const [, baseName, fieldName, rhs] = memEl;
                const type = classify(rhs);
                if (type && baseName) {
                    const lineNumber = i + 1;
                    if (!sources.some(s => s.line === lineNumber && s.variable === baseName)) {
                        sources.push({
                            type,
                            location: `${baseName}.${fieldName} = ${rhs.trim().substring(0, 50)}${rhs.length > 50 ? '...' : ''}`,
                            severity: type === 'db_input' ? 'medium' : 'high',
                            line: lineNumber,
                            confidence: 1.0,
                            variable: baseName,
                        });
                    }
                    continue;
                }
            }
            const addEl = collectionAddRe.exec(stmt);
            if (addEl) {
                const [, baseName, rhs] = addEl;
                const type = classify(rhs);
                if (type && baseName) {
                    const lineNumber = i + 1;
                    if (!sources.some(s => s.line === lineNumber && s.variable === baseName)) {
                        sources.push({
                            type,
                            location: `${baseName}.Add(${rhs.trim().substring(0, 50)}${rhs.length > 50 ? '...' : ''})`,
                            severity: type === 'db_input' ? 'medium' : 'high',
                            line: lineNumber,
                            confidence: 1.0,
                            variable: baseName,
                        });
                    }
                    continue;
                }
            }
            const m = assignRe.exec(stmt);
            // cognium-dev#502 — `assignRe` is anchored and greedy, so on a one-line
            // block header that also contains the real assignment
            //
            //   using (StreamReader sr = new StreamReader(tcp.GetStream())) { data = sr.ReadLine(); }
            //
            // it captures `sr` with EVERYTHING after `=` as the right-hand side. That
            // RHS contains `sr.ReadLine()`, so the line was classified as a read and
            // bound to `sr` — the reader, not `data`. The embedded-assignment path
            // handles exactly this shape and finds both `sr` and `data`, but it only
            // ran when `assignRe` failed to match at all. Prefer it whenever the
            // captured RHS crosses a block boundary. (#504 was the mirror of this:
            // there `assignRe` did not match and the inner assignment was lost.)
            const rhsCrossesBlock = m !== null && m[2].includes('{');
            if (!m || rhsCrossesBlock) {
                if (stmt.includes('{') && !/^\s*(?:\/\/|\/\*|\*)/.test(stmt)) {
                    const emb = new RegExp(embeddedAssignRe.source, 'g');
                    let em;
                    let seeded = false;
                    while ((em = emb.exec(stmt)) !== null) {
                        const varName = em[1];
                        const rhs = em[2];
                        const type = classify(rhs);
                        if (!type)
                            continue;
                        const lineNumber = i + 1;
                        if (sources.some(s => s.line === lineNumber && s.variable === varName))
                            continue;
                        sources.push({
                            type,
                            location: `${varName} = ${rhs.trim().substring(0, 50)}${rhs.length > 50 ? '...' : ''}`,
                            // #502 — Java parity: a database row read is medium, I/O is high.
                            severity: type === 'db_input' ? 'medium' : 'high',
                            line: lineNumber,
                            confidence: 1.0,
                            variable: varName,
                        });
                        seeded = true;
                    }
                    if (seeded)
                        continue;
                }
                if (!exprStmtCallRe.test(stmt) || nonCallKeywordRe.test(stmt))
                    continue;
                const hit = inlineRead(stmt);
                if (!hit)
                    continue;
                const { type, read } = hit;
                const lineNumber = i + 1;
                if (sources.some(s => s.line === lineNumber))
                    continue;
                // `variable` is the `<inline>` marker (the same one the inline
                // colocation flow puts on its path steps), never a real name. It
                // must be set, and must match nothing:
                //   - with NO variable, `findInitialTaint` seeds every def on the
                //     FOLLOWING line by adjacency, so `Log(file.FileName);` followed by
                //     `var x = "/tmp/a";` tainted the constant `x`;
                //   - with the read text itself (`file.FileName`) as the variable, the
                //     colocation path treats it as an LHS binding and hands the pair
                //     to the variable scan, which only looks at strictly later sinks —
                //     so the same-line flow this exists for was lost.
                // The marker reaches only a sink on this very statement.
                const code = stmt.trim();
                sources.push({
                    type,
                    location: `${read} in ${code.substring(0, 50)}${code.length > 50 ? '...' : ''}`,
                    severity: type === 'db_input' ? 'medium' : 'high',
                    line: lineNumber,
                    confidence: 1.0,
                    variable: '<inline>',
                    code,
                });
                continue;
            }
            const [, varName, rhs] = m;
            const type = classify(rhs);
            if (!type)
                continue;
            const lineNumber = i + 1;
            if (sources.some(s => s.line === lineNumber && s.variable === varName))
                continue;
            sources.push({
                type,
                location: `${varName} = ${rhs.trim().substring(0, 50)}${rhs.length > 50 ? '...' : ''}`,
                // #502 — Java parity: a database row read is medium, I/O is high.
                severity: type === 'db_input' ? 'medium' : 'high',
                line: lineNumber,
                confidence: 1.0,
                variable: varName,
            });
        }
    }
    return sources;
}
// ASP.NET binding attributes for Minimal-API lambda params. `FromServices`
// binds a DI service (not attacker-controlled) and is intentionally excluded.
const CSHARP_MINIMAL_API_BINDING = new Map([
    ['FromBody', 'http_body'],
    ['FromForm', 'http_body'],
    ['FromQuery', 'http_param'],
    ['FromRoute', 'http_path'],
    ['FromHeader', 'http_param'],
]);
// Framework / DI parameter types a route handler receives that are NOT request
// data — never seeded as sources.
const CSHARP_NON_INPUT_TYPES = new Set([
    'HttpContext', 'HttpRequest', 'HttpResponse', 'CancellationToken',
    'ClaimsPrincipal', 'ILogger', 'IFormFileCollection',
]);
/**
 * C# parameters carrying an ASP.NET binding attribute (`[FromQuery]`/`[FromRoute]`/
 * `[FromBody]`/`[FromForm]`/`[FromHeader]`) — on a controller action or a Minimal-API
 * lambda — as CONFIRMED request sources (cognium-dev#273 cross-file).
 *
 * The interprocedural-param seeding already treats these as speculative
 * `interprocedural_param` sources, which fire single-file but are deliberately
 * excluded from cross-file taint flows (they would over-fire on every typed
 * library parameter). Emitting the confirmed `http_param`/`http_body`/
 * `http_path` type — the same class Java's `@RequestParam` gets — lets a
 * controller source reach a sink in a helper file. The `http_*` reach-maps are
 * a subset of `interprocedural_param`'s, so no new single-file flow appears.
 */
function findCSharpBindingAttributeSources(sourceCode, language) {
    if (language !== 'csharp')
        return [];
    const sources = [];
    const lines = sourceCode.split('\n');
    const re = /\[\s*(FromQuery|FromBody|FromForm|FromRoute|FromHeader)(?:\s*\([^)]*\))?\s*\]\s*(?:\[[^\]]*\]\s*)*[\w.<>[\]?]+\s+([A-Za-z_]\w*)/g;
    for (let i = 0; i < lines.length; i++) {
        const lineRe = new RegExp(re.source, 'g');
        let m;
        while ((m = lineRe.exec(lines[i])) !== null) {
            const attr = m[1];
            const name = m[2];
            const type = attr === 'FromBody' || attr === 'FromForm' ? 'http_body'
                : attr === 'FromRoute' ? 'http_path'
                    : 'http_param';
            if (sources.some((s) => s.line === i + 1 && s.variable === name))
                continue;
            sources.push({
                type,
                location: `[${attr}] ${name}`,
                severity: 'high',
                line: i + 1,
                confidence: 1.0,
                variable: name,
            });
        }
    }
    return sources;
}
/**
 * ASP.NET Core Minimal-API route-handler parameters (cognium-dev#273).
 * `app.MapGet("/u/{id}", (string id) => …)` / `app.MapPost("/u", ([FromBody]
 * Dto d) => …)` — the lambda parameters are request-bound but live inside a
 * `MapX(...)` call, not a method declaration, so the interprocedural-param
 * seeding never sees them. Text-scan the `MapGet/Post/Put/Delete/Patch(route,
 * (params) => …)` shape and seed each request-bound parameter.
 *
 * Conservative: seeds a param only when it carries a binding attribute
 * (except `[FromServices]`) or is a bare `string` (the common route/query
 * binding). DI services, `HttpContext`, `CancellationToken`, etc. are skipped,
 * so no framework parameter becomes a spurious source.
 */
function findCSharpMinimalApiSources(sourceCode, language) {
    if (language !== 'csharp')
        return [];
    const sources = [];
    const lines = sourceCode.split('\n');
    // MapX( <route>, [lambda-attr] [async] ( <params> ) => …   (params on the decl line)
    const mapRe = /\bMap(?:Get|Post|Put|Delete|Patch)\s*\(\s*(?:@?"[^"]*"|[\w.]+)\s*,\s*(?:\[[^\]]*\]\s*)?(?:async\s*)?\(([^)]*)\)\s*=>/;
    for (let i = 0; i < lines.length; i++) {
        const m = mapRe.exec(lines[i]);
        if (!m || !m[1].trim())
            continue;
        for (const rawParam of m[1].split(',')) {
            const seed = classifyCSharpLambdaParam(rawParam);
            if (!seed)
                continue;
            if (sources.some((s) => s.line === i + 1 && s.variable === seed.name))
                continue;
            sources.push({
                type: seed.type,
                location: `${seed.name} (Minimal API ${seed.via})`,
                severity: 'high',
                line: i + 1,
                confidence: 1.0,
                variable: seed.name,
            });
        }
    }
    return sources;
}
/** Classify one Minimal-API lambda parameter as a request source (or null). */
function classifyCSharpLambdaParam(raw) {
    const attrs = [...raw.matchAll(/\[([^\]]*)\]/g)].map((a) => a[1].split('(')[0].trim());
    if (attrs.includes('FromServices'))
        return null;
    // Binding-attributed params are seeded by findCSharpBindingAttributeSources;
    // this function owns only the un-attributed bare `string` route/query param.
    if (attrs.some((a) => CSHARP_MINIMAL_API_BINDING.has(a)))
        return null;
    const noAttr = raw.replace(/\[[^\]]*\]/g, '').trim();
    const parts = noAttr.split(/\s+/).filter(Boolean);
    if (parts.length < 2)
        return null; // need `type name`
    const name = parts[parts.length - 1];
    if (!/^[A-Za-z_]\w*$/.test(name))
        return null;
    const baseType = (parts[parts.length - 2] ?? '')
        .replace(/[?\[\]]/g, '').split('<')[0].split('.').pop() ?? '';
    if (CSHARP_NON_INPUT_TYPES.has(baseType))
        return null;
    for (const a of attrs) {
        const t = CSHARP_MINIMAL_API_BINDING.get(a);
        if (t)
            return { type: t, name, via: `[${a}]` };
    }
    // Bare `string` param = route/query binding; DI services are never `string`.
    if (baseType === 'string')
        return { type: 'http_param', name, via: 'string param' };
    return null;
}
/**
 * cognium-dev#1049 — an Express handler that destructures the request
 * (`({ query }: Request, res: Response) => { … query.to … }`, OWASP Juice Shop
 * `routes/redirect.ts`) reads `query.to`, which no `req.query` pattern matches.
 * When a parameter object pattern is typed `Request` (optionally
 * `express.Request`), each request field it binds — `query`, `params`, `body`,
 * `headers`, `cookies`, under its own name or a rename (`query: q`) — becomes a
 * source pattern for that binding.
 */
const REQUEST_FIELD_TYPES = {
    query: 'http_param', params: 'http_param', body: 'http_body', headers: 'http_header', cookies: 'http_cookie',
};
function destructuredRequestPatterns(sourceCode) {
    const out = [];
    const seen = new Set();
    for (const m of sourceCode.matchAll(/[(,]\s*\{([^{}]*)\}\s*:\s*(?:express\.)?Request\b/g)) {
        for (const part of m[1].split(',')) {
            const bind = /^\s*(\w+)\s*(?::\s*(\w+))?\s*(?:=[^,]*)?$/.exec(part);
            if (!bind)
                continue;
            const field = bind[1];
            const local = bind[2] ?? bind[1];
            const type = REQUEST_FIELD_TYPES[field];
            if (!type || seen.has(local))
                continue;
            seen.add(local);
            out.push({ pattern: new RegExp(`(?<![\\w.])${local}\\s*[.[]`), type });
        }
    }
    return out;
}
function findJavaScriptAssignmentSources(sourceCode, language, types = [], storedContent) {
    if (!['javascript', 'typescript'].includes(language))
        return [];
    const sources = [];
    const lines = sourceCode.split('\n');
    // cognium-ai#277: Next.js App Router / Remix destructure the route-params
    // object directly (`GET(req, { params })`, `loader({ params })`), so a bare
    // `params.<seg>` read is an attacker-controlled path segment. A bare `params.`
    // pattern would over-fire on any object named `params`, so gate it on a route
    // handler: a route-method/loader/action export AND a destructured `params`
    // binding. Route segments are `http_path` (reaches ssrf/path_traversal/etc.).
    const isRouteHandler = /export\s+(?:async\s+)?(?:function\s+(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|loader|action)\b|const\s+(?:GET|POST|PUT|PATCH|DELETE|loader|action)\b)/.test(sourceCode)
        && /\{[^}]*\bparams\b[^}]*\}/.test(sourceCode);
    const patterns = isRouteHandler
        ? [...JS_TAINTED_PATTERNS, { pattern: /\bparams\s*[.[]/, type: 'http_path' }]
        : [...JS_TAINTED_PATTERNS];
    patterns.push(...destructuredRequestPatterns(sourceCode));
    patterns.push(...vueRouteFieldPatterns(sourceCode));
    // #667: `REGISTRY[req.query.mod]` on a constant table yields a value the
    // program wrote, not request data.
    const lookupTables = constLookupTables(sourceCode, language);
    // cognium-dev#582: scan every assignment on the line. A one-line
    // `if (c) t = "b"; else t = req.query.t` (or braced `var` arms) has the
    // source on a later assignment; matching only the first and truncating its
    // RHS dropped that source. After a control-flow header before an
    // assignment, that assignment owns only its own statement so a condition's
    // read is not bound to a body variable (`if (req.query.m) { t = "a"; } else
    // if (req.query.n) { … }`).
    // cognium-dev#490: a TypeScript declaration may carry a type annotation
    // (`const q: string = req.query.q`); the binding is the name before the colon,
    // not the annotation, so the source's own definition is found on the line.
    const assignmentRe = /(?:(?:var|let|const)\s+(\w+)\s*:\s*[^=;]+?\s*=(?![>=])|(?:(?:var|let|const)\s+)?(\w+)\s*=)\s*/g;
    const rhsOwnStmt = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|[^;}"'`])*/;
    for (let lineNum = 0; lineNum < lines.length; lineNum++) {
        const line = lines[lineNum];
        const lineNumber = lineNum + 1;
        assignmentRe.lastIndex = 0;
        for (const assignmentMatch of line.matchAll(assignmentRe)) {
            const varName = assignmentMatch[1] ?? assignmentMatch[2];
            if (!varName)
                continue;
            let rhs = line.slice((assignmentMatch.index ?? 0) + assignmentMatch[0].length);
            if (/\b(?:if|while|switch|else)\b/.test(line.slice(0, assignmentMatch.index ?? 0))) {
                rhs = rhsOwnStmt.exec(rhs)?.[0] ?? rhs;
            }
            else if (line.includes(';', (assignmentMatch.index ?? 0) + assignmentMatch[0].length)) {
                // Same-line later statements: do not let a greedy RHS attribute their
                // reads to this variable (`a = 1; b = req.query.t`).
                rhs = rhsOwnStmt.exec(rhs)?.[0] ?? rhs;
            }
            if (isConstTableLookup(rhs, lookupTables))
                continue;
            // #992: `v = pick(req.query.x)` where the same-file `pick` returns no
            // parameter (a literal, or a literal slot of a local array) — the request
            // value goes in but never comes out.
            const wholeCall = /^\s*([A-Za-z_$][\w$]*)\s*\(.*\)\s*;?\s*$/.exec(rhs);
            if (wholeCall && jsHelperReturnsNoParam(sourceCode, wholeCall[1]))
                continue;
            for (const { pattern, type } of patterns) {
                if (pattern.test(rhs)) {
                    const alreadyExists = sources.some(s => s.line === lineNumber && s.type === type && s.variable === varName);
                    if (!alreadyExists) {
                        sources.push({
                            type,
                            location: `${varName} = ${rhs.trim().substring(0, 50)}${rhs.length > 50 ? '...' : ''}`,
                            severity: 'high',
                            line: lineNumber,
                            confidence: 1.0,
                            variable: varName,
                        });
                    }
                    break;
                }
            }
        }
    }
    // WebSocket / EventEmitter callback-parameter sources (cognium-dev #213).
    //
    // ws / Socket.IO / Node.js EventEmitter idiomatic pattern:
    //   ws.on('message', (data) => sink(data))
    //   socket.on('message', function(payload) { sink(payload) })
    //   ws.on('message', async (data) => sink(data))
    //
    // The FIRST parameter of the callback is the attacker-authored frame
    // payload for the 'message' / 'text' / 'binary' events. Scoped by
    // event-name allowlist to avoid firing on unrelated `.on('drain', cb)`
    // / `.on('close', cb)` etc. that carry non-user-input.
    for (const s of findJsDestructuredDeclarationSources(sourceCode, patterns, types)) {
        if (!sources.some(x => x.line === s.line && x.variable === s.variable))
            sources.push(s);
    }
    sources.push(...findJavaScriptCallbackParamSources(sourceCode));
    sources.push(...findJavaScriptSubscribeCallbackParamSources(sourceCode));
    sources.push(...findExpressDestructuredRequestSources(sourceCode));
    for (const s of findVueRouteSources(sourceCode)) {
        if (!sources.some(x => x.line === s.line && x.variable === s.variable))
            sources.push(s);
    }
    if (language === 'javascript' || language === 'typescript') {
        sources.push(...findGraphqlResolverArgSources(sourceCode));
        sources.push(...findH3EventHandlerSources(sourceCode, language));
        sources.push(...findJsDatabaseReadSources(storedContent, language, types));
        sources.push(...findJsRemoteResponseSources(storedContent, language, types));
    }
    return sources;
}
/**
 * The object a destructuring declaration's right-hand side reads, without
 * `await`, a TypeScript `as` cast, a `|| {}` / `?? {}` fallback and wrapping
 * parentheses: `await (req.query as Q) ?? {}` → `req.query`.
 */
function destructuredObjectExpression(rhs) {
    let t = rhs.trim();
    if (t.startsWith('await') && /\s/.test(t[5] ?? ''))
        t = t.slice(5).trim();
    const fallback = Math.max(t.lastIndexOf('||'), t.lastIndexOf('??'));
    if (fallback > 0 && t.slice(fallback + 2).replace(/\s/g, '') === '{}')
        t = t.slice(0, fallback).trim();
    if (t.startsWith('(') && t.endsWith(')'))
        t = t.slice(1, -1).trim();
    const cast = t.search(/\sas\s/);
    if (cast > 0)
        t = t.slice(0, cast).trim();
    return t;
}
/**
 * A declaration that destructures a request input object:
 *
 *   const { dest } = req.query;
 *   const { id, name: n = '' } = req.body;
 *   let {
 *     a,
 *     b,
 *   } = await req.params;
 *
 * Each name the object pattern binds (nested patterns, renames, defaults and
 * a `...rest` included) holds a field of that input. The right-hand side must
 * be the input object itself (`await`, parentheses, a TypeScript `as` cast or
 * a `|| {}` / `?? {}` fallback around it are allowed), not a call that
 * receives it. The source sits on the line of the bound name.
 */
function findJsDestructuredDeclarationSources(sourceCode, patterns, types) {
    const sources = [];
    const lineStarts = [0];
    for (let i = 0; i < sourceCode.length; i++)
        if (sourceCode[i] === '\n')
            lineStarts.push(i + 1);
    const lineAt = (offset) => {
        let lo = 0;
        let hi = lineStarts.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (lineStarts[mid] <= offset)
                lo = mid;
            else
                hi = mid - 1;
        }
        return lo + 1;
    };
    for (const m of sourceCode.matchAll(/(?<![\w$.])(?:const|let|var)\s*\{/g)) {
        const open = m.index + m[0].length - 1;
        const close = matchBrace(sourceCode, open);
        if (close < 0)
            continue;
        const eq = /^\s*(?::[^=;]*?)?=(?![>=])\s*/.exec(sourceCode.slice(close));
        if (!eq)
            continue;
        const rhs = (/^[^;\n]*/.exec(sourceCode.slice(close + eq[0].length))?.[0] ?? '').trim();
        const object = destructuredObjectExpression(rhs);
        if (!/^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)+$/.test(object))
            continue;
        const hit = patterns.find(p => p.pattern.test(object));
        if (!hit)
            continue;
        for (const b of objectPatternBindings(sourceCode, open + 1, close - 1)) {
            const line = lineAt(b.offset);
            if (sources.some(s => s.line === line && s.variable === b.name))
                continue;
            // The innermost function around the declaration, so the name is matched
            // only to sinks in that function.
            let owner;
            for (const t of types)
                for (const m of t.methods) {
                    if (m.start_line > line || m.end_line < line)
                        continue;
                    const span = m.end_line - m.start_line;
                    if (!owner || span < owner.span)
                        owner = { name: m.name, span };
                }
            sources.push({
                type: hit.type,
                location: `{ ${b.name} } = ${object}`,
                severity: 'high',
                line,
                confidence: 1.0,
                variable: b.name,
                ...(owner ? { in_method: owner.name } : {}),
            });
        }
    }
    return sources;
}
/** Index just past the `}` matching the `{` at `open`, or -1. */
function matchBrace(text, open) {
    let depth = 0;
    for (let i = open; i < text.length; i++) {
        const ch = text[i];
        if (ch === '{')
            depth++;
        else if (ch === '}') {
            depth--;
            if (depth === 0)
                return i + 1;
        }
    }
    return -1;
}
/**
 * Index just past an optional TypeScript `: <type>` annotation starting at
 * `from` (`}: Request<A, B>`), i.e. at the next top-level `,` or `)`. Returns
 * `from` unchanged when no annotation follows.
 */
function skipTypeAnnotation(text, from) {
    const m = /^\s*:/.exec(text.slice(from));
    if (!m)
        return from;
    let depth = 0;
    for (let i = from + m[0].length; i < text.length; i++) {
        const ch = text[i];
        if (ch === '<' || ch === '(' || ch === '[' || ch === '{')
            depth++;
        else if (ch === '>' || ch === ']' || ch === '}')
            depth--;
        else if (ch === ')') {
            if (depth === 0)
                return i;
            depth--;
        }
        else if (ch === ',' && depth === 0)
            return i;
        else if (ch === '=' && text[i + 1] === '>' && depth === 0)
            return from;
        if (depth < 0)
            return from;
    }
    return from;
}
const EXPRESS_REQUEST_KEYS = {
    query: 'http_param',
    params: 'http_param',
    body: 'http_body',
    headers: 'http_header',
    cookies: 'http_cookie',
};
/**
 * cognium-dev#587 — Express handler whose first parameter destructures the
 * request: `app.get(path, ({ query }, res) => …)`, `({ query: q }, res)`,
 * `({ query: { id } }, res)`. Seeds the bound names of the allowlisted request
 * keys only. Gated on a receiver bound to `express()` / `express.Router()` /
 * `Router()` in the same file, so an arbitrary `({ query }) => …` callback is
 * not a source.
 */
function findExpressDestructuredRequestSources(sourceCode) {
    const sources = [];
    const receivers = new Set();
    for (const m of sourceCode.matchAll(/\b(?:const|let|var)\s+(\w+)\s*(?::\s*[\w.]+\s*)?=\s*(?:express\s*\(\s*\)|express\s*\.\s*Router\s*\(\s*\)|Router\s*\(\s*\))/g)) {
        receivers.add(m[1]);
    }
    if (receivers.size === 0)
        return sources;
    const REG_RE = /\b(\w+)\s*\.\s*(?:get|post|put|patch|delete|all)\s*\(\s*(['"`])[^'"`]*\2\s*,\s*(?:async\s+)?(?:function\s*\w*\s*)?\(\s*\{/g;
    for (const m of sourceCode.matchAll(REG_RE)) {
        if (!receivers.has(m[1]))
            continue;
        const open = m.index + m[0].length - 1;
        const close = matchBrace(sourceCode, open);
        if (close < 0)
            continue;
        // The pattern must be followed by another parameter or `)`, i.e. it is
        // the handler's first parameter.
        // A TypeScript `: Request` annotation after the pattern is skipped first.
        if (!/^\s*[,)]/.test(sourceCode.slice(skipTypeAnnotation(sourceCode, close))))
            continue;
        const line = sourceCode.slice(0, m.index + m[0].length).split('\n').length;
        const inner = sourceCode.slice(open + 1, close - 1);
        // Split top-level entries.
        const entries = [];
        let depth = 0;
        let start = 0;
        for (let i = 0; i < inner.length; i++) {
            if (inner[i] === '{')
                depth++;
            else if (inner[i] === '}')
                depth--;
            else if (inner[i] === ',' && depth === 0) {
                entries.push(inner.slice(start, i));
                start = i + 1;
            }
        }
        entries.push(inner.slice(start));
        for (const raw of entries) {
            const entry = raw.trim();
            const km = entry.match(/^(\w+)\s*(?::\s*([\s\S]+))?$/);
            if (!km)
                continue;
            const type = EXPRESS_REQUEST_KEYS[km[1]];
            if (!type)
                continue;
            const target = (km[2] ?? km[1]).replace(/=[\s\S]*$/, '').trim();
            const names = target.startsWith('{')
                ? [...target.slice(1, -1).matchAll(/(?:^|,)\s*(?:\w+\s*:\s*)?(\w+)/g)].map(x => x[1])
                : /^\w+$/.test(target) ? [target] : [];
            for (const name of names) {
                sources.push({
                    type,
                    location: `Express handler destructured request '${km[1]}' -> '${name}' at line ${line}`,
                    severity: 'high',
                    line,
                    confidence: 0.95,
                    variable: name,
                });
            }
        }
    }
    return sources;
}
/**
 * The parameters of the call / function whose `(` is at `open`: each top-level,
 * comma-separated entry with its offset into `text`. A comma inside `()`, `[]`,
 * `{}` or a type's `<>` (the `>` of `=>` excluded) does not split. Returns null
 * when the list does not close.
 */
function readParameterList(text, open) {
    const params = [];
    let depth = 0;
    let start = open + 1;
    for (let i = open; i < text.length; i++) {
        const ch = text[i];
        if (ch === '"' || ch === "'" || ch === '`') {
            for (i++; i < text.length && text[i] !== ch; i++)
                if (text[i] === '\\')
                    i++;
            continue;
        }
        if (ch === '(' || ch === '[' || ch === '{' || ch === '<')
            depth++;
        else if (ch === '>' && text[i - 1] !== '=')
            depth--;
        else if (ch === ')' || ch === ']' || ch === '}') {
            depth--;
            if (depth === 0) {
                if (text.slice(start, i).trim() !== '')
                    params.push({ text: text.slice(start, i), start });
                return { params };
            }
        }
        else if (ch === ',' && depth === 1) {
            params.push({ text: text.slice(start, i), start });
            start = i + 1;
        }
    }
    return null;
}
/**
 * The names a resolver's `args` parameter binds: the identifier itself
 * (`args`, `args: Args`, `args?: Args`), or every name bound by an object
 * pattern (`{ sku }`, `{ sku: s }`, `{ filter: { id } }`, `{ id = 1 }`,
 * `{ ...rest }`), each with its offset into `param`. An array pattern or a
 * computed key binds nothing here.
 */
function graphqlArgBindings(param) {
    const trimmed = param.replace(/^\s+/, '');
    const lead = param.length - trimmed.length;
    const ident = /^(?:\.\.\.)?([A-Za-z_$][\w$]*)\s*\??\s*(?::[\s\S]*|=[\s\S]*)?$/.exec(trimmed);
    if (ident)
        return [{ name: ident[1], offset: lead + trimmed.indexOf(ident[1]) }];
    if (!trimmed.startsWith('{'))
        return [];
    const close = matchBrace(trimmed, 0);
    if (close < 0)
        return [];
    return objectPatternBindings(trimmed, 1, close - 1).map(b => ({ name: b.name, offset: lead + b.offset }));
}
/** Every name a destructured (non-`args`) parameter binds, for the ambiguity check above. */
function graphqlPatternNames(param) {
    const t = param.trim();
    if (!t.startsWith('{'))
        return [];
    const close = matchBrace(t, 0);
    if (close < 0)
        return [];
    return objectPatternBindings(t, 1, close - 1).map(b => b.name);
}
function objectPatternBindings(text, from, to) {
    const out = [];
    let depth = 0;
    let start = from;
    const entries = [];
    for (let i = from; i < to; i++) {
        const ch = text[i];
        if (ch === '{' || ch === '[' || ch === '(')
            depth++;
        else if (ch === '}' || ch === ']' || ch === ')')
            depth--;
        else if (ch === ',' && depth === 0) {
            entries.push([start, i]);
            start = i + 1;
        }
    }
    entries.push([start, to]);
    for (const [a, b] of entries) {
        const raw = text.slice(a, b);
        const body = raw.trimStart();
        const at = a + (raw.length - body.length);
        if (body.trim() === '')
            continue;
        const rest = /^\.\.\.\s*([A-Za-z_$][\w$]*)\s*$/.exec(body.trimEnd());
        if (rest) {
            out.push({ name: rest[1], offset: at + body.indexOf(rest[1]) });
            continue;
        }
        const keyed = /^(?:[A-Za-z_$][\w$]*|'[^']*'|"[^"]*")\s*:\s*/.exec(body);
        if (keyed) {
            const targetAt = at + keyed[0].length;
            const target = body.slice(keyed[0].length);
            if (target.startsWith('{')) {
                const end = matchBrace(text, targetAt);
                if (end > 0)
                    out.push(...objectPatternBindings(text, targetAt + 1, end - 1));
                continue;
            }
            const id = /^([A-Za-z_$][\w$]*)\s*(?:=[\s\S]*)?$/.exec(target.trimEnd());
            if (id)
                out.push({ name: id[1], offset: targetAt });
            continue;
        }
        const short = /^([A-Za-z_$][\w$]*)\s*(?:=[\s\S]*)?$/.exec(body.trimEnd());
        if (short)
            out.push({ name: short[1], offset: at });
    }
    return out;
}
/**
 * cognium-dev#586 — GraphQL resolver-map arguments. The second parameter of a
 * function under `Query` / `Mutation` / `Subscription` in the object passed as
 * `resolvers` to `new ApolloServer({…})` / `makeExecutableSchema({…})` (inline,
 * or a same-file `const resolvers = {…}`, optionally type-annotated) is client-supplied. Parameter 0
 * (`parent`) and 2 (`context`) are never seeded.
 */
function findGraphqlResolverArgSources(sourceCode) {
    const sources = [];
    const ctor = /(?:new\s+ApolloServer|makeExecutableSchema)\s*\(\s*\{/g;
    const maps = [];
    for (const m of sourceCode.matchAll(ctor)) {
        const open = m.index + m[0].length - 1;
        const close = matchBrace(sourceCode, open);
        if (close < 0)
            continue;
        const opts = sourceCode.slice(open, close);
        const inline = opts.match(/\bresolvers\s*:\s*\{/);
        if (inline) {
            maps.push(open + inline.index + inline[0].length - 1);
            continue;
        }
        const named = opts.match(/\bresolvers\s*(?::\s*(\w+))?\s*[,}]/);
        if (!named)
            continue;
        const ident = named[1] ?? 'resolvers';
        // cognium-dev#752: an annotation between the name and `=` (`: Resolvers`,
        // `: Resolvers<Context>`, `: gql.Resolvers<Ctx, Parent>`) does not hide the map.
        const decl = new RegExp(`\\b(?:const|let|var)\\s+${ident}\\s*(?::\\s*[A-Za-z_$][\\w$]*(?:\\s*\\.\\s*[A-Za-z_$][\\w$]*)*` +
            `(?:\\s*<[^<>=]*(?:<[^<>=]*>[^<>=]*)*>)?\\s*)?=\\s*\\{`).exec(sourceCode);
        if (decl)
            maps.push(decl.index + decl[0].length - 1);
    }
    // `name: (…) =>`, `name: async (…) =>`, `name: function (…)`, `name(…) {` and `async name(…)`.
    // The parameter list is read whole, so a type annotation or a destructured
    // pattern on any parameter does not hide the second one.
    const FN_RE = /(?:^|[\s,{])(\w+)\s*(?::\s*(?:async\s+)?(?:function\s*\w*\s*)?\(|\()/g;
    for (const open of maps) {
        const close = matchBrace(sourceCode, open);
        if (close < 0)
            continue;
        const body = sourceCode.slice(open, close);
        for (const t of body.matchAll(/\b(Query|Mutation|Subscription)\s*:\s*\{/g)) {
            const tOpen = open + t.index + t[0].length - 1;
            const tClose = matchBrace(sourceCode, tOpen);
            if (tClose < 0)
                continue;
            // Only direct members of the type object (depth 1).
            const typeBody = sourceCode.slice(tOpen + 1, tClose - 1);
            let depth = 0;
            const depthAt = [];
            for (let i = 0; i < typeBody.length; i++) {
                depthAt.push(depth);
                const ch = typeBody[i];
                if (ch === '{' || ch === '(')
                    depth++;
                else if (ch === '}' || ch === ')')
                    depth--;
            }
            const found = [];
            // Names the resolvers in this type object bind from `parent` or `context`.
            // A name shared with an `args` binding is ambiguous across functions, so
            // it is not seeded.
            const otherNames = new Set();
            for (const f of typeBody.matchAll(FN_RE)) {
                const at = f.index + f[0].indexOf(f[1]);
                if (depthAt[at] !== 0)
                    continue;
                const parenAt = f.index + f[0].length - 1;
                const list = readParameterList(typeBody, parenAt);
                if (!list)
                    continue;
                list.params.forEach((param, idx) => {
                    if (idx === 1)
                        return;
                    for (const b of graphqlPatternNames(param.text))
                        otherNames.add(b);
                });
                // Only the second parameter (`args`) is client-supplied. `parent` and
                // `context` are never seeded, destructured or not.
                const second = list.params[1];
                if (!second)
                    continue;
                const absStart = tOpen + 1 + second.start;
                for (const b of graphqlArgBindings(second.text)) {
                    const line = sourceCode.slice(0, absStart + b.offset).split('\n').length;
                    found.push({ fn: f[1], b: { name: b.name, line } });
                }
            }
            for (const { fn, b } of found) {
                if (otherNames.has(b.name))
                    continue;
                sources.push({
                    type: 'http_param',
                    location: `GraphQL ${t[1]}.${fn} resolver args '${b.name}' at line ${b.line}`,
                    severity: 'high',
                    line: b.line,
                    confidence: 0.9,
                    variable: b.name,
                });
            }
        }
    }
    return sources;
}
/**
 * cognium-dev #213 — JS/TS WebSocket callback-parameter sources.
 *
 * Scans for `<receiver>.on('<event>', <callback>)` where <event> is one
 * of the WebSocket message events, and extracts the callback's first
 * parameter name. Registers a `network_input` source anchored at the
 * callback's declaration line with `variable: <param-name>` so
 * downstream sinks that consume that variable are flagged.
 *
 * Event names allowlisted: `message`, `text`, `binary`. These are
 * unambiguously frame-payload events across ws / Socket.IO / uWS /
 * @fastify/websocket. Deliberately does NOT include `data`
 * (Node.js streams reuse this name for legit non-attacker sources)
 * or `connection` (payload is a socket handle, not user input).
 *
 * Note: `close` / `open` / `error` / `drain` etc. are intentionally
 * out of scope — their callback params are lifecycle metadata, not
 * user input, and firing on them would swamp legit event-driven code
 * with FPs.
 */
function findJavaScriptCallbackParamSources(sourceCode) {
    const sources = [];
    // Match `.on('message', <callback-first-arg>)` where callback is either:
    //   - arrow function:   `(name)` / `(name,` / `name =>` / `async (name)`
    //   - function expr:    `function (name)` / `function name(name)` /
    //                       `async function (name)` / `function* (name)`
    const CB_EVENT_RE = /\.on\s*\(\s*['"](?:message|text|binary)['"]\s*,\s*(?:async\s+)?(?:function\s*\*?\s*(?:\w+\s*)?\(\s*(\w+)|\(\s*(\w+)\s*(?:[,):]|$)|(\w+)\s*=>)/;
    const lines = sourceCode.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trimStart();
        if (trimmed.startsWith('//') || trimmed.startsWith('*'))
            continue;
        const m = line.match(CB_EVENT_RE);
        if (!m)
            continue;
        const paramName = m[1] ?? m[2] ?? m[3];
        if (!paramName)
            continue;
        // Skip conventional lifecycle-arg names that would poison downstream
        // scans with FPs if treated as tainted. `err` / `error` are almost
        // never actual frame payloads; keep them out even inside 'message'.
        if (paramName === 'err' || paramName === 'error')
            continue;
        sources.push({
            type: 'network_input',
            location: `WebSocket .on(...) callback param '${paramName}' at line ${i + 1}`,
            severity: 'high',
            line: i + 1,
            confidence: 0.95,
            variable: paramName,
        });
    }
    return sources;
}
/** Shared subscribe-callback param discovery (#1224 direct callback, #1381 observer + method forwarding). */
function subscribeCallbackParamUseLine(lines, subscribeLineIdx, paramName) {
    const end = Math.min(subscribeLineIdx + 12, lines.length);
    const windowLines = lines.slice(subscribeLineIdx, end);
    const windowText = windowLines.join('\n');
    const subMatch = windowText.search(/\.subscribe\s*\(/);
    const searchFrom = subMatch >= 0 ? subMatch : 0;
    const afterSubscribe = windowText.slice(searchFrom);
    const re = new RegExp(`\\b${paramName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
    const m = re.exec(afterSubscribe);
    if (!m)
        return subscribeLineIdx + 1;
    const absoluteIdx = searchFrom + m.index;
    let consumed = 0;
    for (let j = 0; j < windowLines.length; j++) {
        const lineLen = windowLines[j].length + (j < windowLines.length - 1 ? 1 : 0);
        if (consumed + lineLen > absoluteIdx)
            return subscribeLineIdx + j + 1;
        consumed += lineLen;
    }
    return subscribeLineIdx + 1;
}
function collectJavaScriptSubscribeCallbackParams(sourceCode) {
    const out = [];
    const seen = new Set();
    const pushParam = (name, subscribeLineIdx) => {
        const id = name.trim().replace(/[,):].*/, '');
        if (!id || id === 'err' || id === 'error')
            return;
        const line = subscribeCallbackParamUseLine(lines, subscribeLineIdx, id);
        if (seen.has(`${line}:${id}`))
            return;
        seen.add(`${line}:${id}`);
        out.push({ name: id, line });
    };
    const splitDestructuring = (paramList) => {
        const t = paramList.trim();
        if (t.startsWith('[') || t.startsWith('{')) {
            return (t.match(/[\p{L}\p{N}_$]+/gu) ?? []).filter(id => !['err', 'error'].includes(id));
        }
        const simple = t.replace(/[,):].*/, '').trim();
        return simple ? [simple] : [];
    };
    const SUBSCRIBE_CB_RE = /\.subscribe\s*\(\s*(?:async\s+)?(?:function\s*\*?\s*(?:\w+\s*)?\(\s*([^)]*)|(?:\(\s*([^)]*)\s*\)|([^,\s]+))\s*(?:[,):]|=>|$))/;
    const SUBSCRIBE_NEXT_RE = /\bnext\s*:\s*(?:async\s+)?(?:function\s*\*?\s*(?:\w+\s*)?\(\s*([^)]*)|\(\s*([^)]*)\)\s*=>|([^,\s]+)\s*=>)/;
    const lines = sourceCode.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trimStart();
        if (trimmed.startsWith('//') || trimmed.startsWith('*'))
            continue;
        const isObserverSubscribe = /\.subscribe\s*\(\s*\{/.test(line);
        const direct = isObserverSubscribe ? null : line.match(SUBSCRIBE_CB_RE);
        if (direct) {
            const paramList = direct[1] ?? direct[2] ?? direct[3] ?? '';
            for (const name of splitDestructuring(paramList))
                pushParam(name, i);
            continue;
        }
        if (!isObserverSubscribe)
            continue;
        const window = lines.slice(i, Math.min(i + 12, lines.length)).join(' ');
        const subscribeIdx = window.lastIndexOf('.subscribe(');
        const afterSubscribe = subscribeIdx >= 0 ? window.slice(subscribeIdx) : window;
        const observer = afterSubscribe.match(SUBSCRIBE_NEXT_RE);
        if (!observer)
            continue;
        const paramList = observer[1] ?? observer[2] ?? observer[3] ?? '';
        for (const name of splitDestructuring(paramList))
            pushParam(name, i);
    }
    return out;
}
/** Names InterproceduralPass should merge beyond constProp.tainted (#1381). */
export function javascriptSubscribeInterproceduralTaintVars(sourceCode, language) {
    if (!['javascript', 'typescript'].includes(language))
        return new Set();
    const out = new Set();
    const seeded = new Map();
    for (const { name, line } of collectJavaScriptSubscribeCallbackParams(sourceCode)) {
        out.add(name);
        seeded.set(name, line);
    }
    const beforeCallee = new Set(seeded.keys());
    seedJsCalleeParamsFromSubscribeForwarding(sourceCode, seeded);
    for (const name of seeded.keys()) {
        if (!beforeCallee.has(name))
            out.add(name);
    }
    return out;
}
/**
 * cognium-dev #1224 — RxJS/Observable `.subscribe` callback first-parameter sources.
 *
 * Angular services return HTTP payloads through `service.method().subscribe((data) => …)`.
 * The first callback argument is user-influenced response body (stored-XSS shapes in Juice Shop).
 * Scoped to `.subscribe(` only — not every higher-order function — to avoid unrelated FPs.
 */
function findJavaScriptSubscribeCallbackParamSources(sourceCode) {
    const sources = [];
    for (const { name, line } of collectJavaScriptSubscribeCallbackParams(sourceCode)) {
        sources.push({
            type: 'http_body',
            location: `Observable .subscribe(...) callback param '${name}' at line ${line}`,
            severity: 'high',
            line,
            confidence: 0.9,
            variable: name,
        });
    }
    return sources;
}
function findPythonAssignmentSources(sourceCode, language) {
    if (language !== 'python')
        return [];
    const sources = [];
    const lines = sourceCode.split('\n');
    for (let lineNum = 0; lineNum < lines.length; lineNum++) {
        const line = lines[lineNum];
        const lineNumber = lineNum + 1;
        if (line.trimStart().startsWith('#'))
            continue;
        // #493 — a `for` target bound from a tainted iterable is a source read,
        // exactly like the assignment form below. `buildPythonTaintedVars` already
        // taints the loop variable for this shape, but no `TaintSource` was ever
        // emitted, so a flow built from it had no source to attribute to.
        //
        // BenchmarkPython 00656 is the case: the only source in the file was
        // `init(app)`'s bare parameter 25 lines above the sink, and the real read
        //
        //     for name in request.headers.keys():
        //         if request.headers.get_all(name): param = name
        //     flask.session[param] = '12345'        # trust_boundary sink
        //
        // produced nothing. The file was detected purely by proximity to an
        // unrelated parameter.
        //
        // Single-target only, matching `buildPythonTaintedVars`; a tuple target
        // (`for k, v in …`) is left alone rather than guessing which half carries
        // the taint.
        const forTargetMatch = line.match(/^\s*for\s+([\p{L}\p{N}_]+)\s+in\s+(.+?)\s*:\s*$/u);
        if (forTargetMatch) {
            const [, iterVar, iterExpr] = forTargetMatch;
            for (const { pattern, type } of PYTHON_TAINTED_PATTERNS) {
                if (!pattern.test(iterExpr))
                    continue;
                const alreadyExists = sources.some(s2 => s2.line === lineNumber && s2.type === type);
                if (!alreadyExists) {
                    sources.push({
                        type,
                        location: `for ${iterVar} in ${iterExpr.trim().substring(0, 50)}${iterExpr.length > 50 ? '...' : ''}`,
                        severity: 'high',
                        line: lineNumber,
                        confidence: 0.95,
                        variable: iterVar,
                    });
                }
                break;
            }
            continue;
        }
        const assignmentMatch = line.match(/^(\s*\w[\w.]*)\s*(?::\s*\w[\w\[\], .]*)?\s*=\s*(.+)/);
        if (!assignmentMatch)
            continue;
        const rhs = assignmentMatch[2];
        for (const { pattern, type } of PYTHON_TAINTED_PATTERNS) {
            if (pattern.test(rhs)) {
                const varMatch = line.match(/^\s*(\w+)\s*/);
                const varName = varMatch ? varMatch[1] : 'unknown';
                const alreadyExists = sources.some(s => s.line === lineNumber && s.type === type);
                if (!alreadyExists) {
                    sources.push({
                        type,
                        location: `${varName} = ${rhs.trim().substring(0, 50)}${rhs.length > 50 ? '...' : ''}`,
                        // #502 — Java parity: a database row read is medium, I/O is high.
                        severity: type === 'db_input' ? 'medium' : 'high',
                        line: lineNumber,
                        confidence: 0.95,
                        variable: varName,
                    });
                }
                break;
            }
        }
    }
    return sources;
}
/**
 * Evaluate an integer arithmetic / comparison expression built only from
 * literals, known integer constants, `+ - * / // %`, parentheses and one
 * comparison operator. Returns `undefined` for anything it cannot decide —
 * an unknown name, a non-integer, a call, a string, division by zero.
 *
 * Deliberately hand-rolled rather than `eval`-ed: the input is untrusted
 * source text, and the analyzer must stay browser-safe.
 */
function evaluatePythonConstExpression(expr, consts) {
    const COMPARISON = /(<=|>=|==|!=|<|>)/;
    const parts = expr.split(COMPARISON);
    if (parts.length === 3) {
        const left = evaluatePythonConstExpression(parts[0], consts);
        const right = evaluatePythonConstExpression(parts[2], consts);
        if (typeof left !== 'number' || typeof right !== 'number')
            return undefined;
        switch (parts[1]) {
            case '<': return left < right;
            case '>': return left > right;
            case '<=': return left <= right;
            case '>=': return left >= right;
            case '==': return left === right;
            case '!=': return left !== right;
            default: return undefined;
        }
    }
    if (parts.length !== 1)
        return undefined;
    const matched = expr.match(/\d+|[A-Za-z_][A-Za-z0-9_]*|\/\/|[-+*/%()]|\S/g);
    if (!matched)
        return undefined;
    // Explicit binding so the hoisted `parseSum` declaration keeps the
    // non-null narrowing.
    const tokens = matched;
    let pos = 0;
    const peek = () => tokens[pos];
    // term := factor (('*' | '/' | '//' | '%') factor)*
    // sum  := term (('+' | '-') term)*
    const parseFactor = () => {
        const tok = tokens[pos++];
        if (tok === undefined)
            return undefined;
        if (tok === '(') {
            const inner = parseSum();
            if (tokens[pos++] !== ')')
                return undefined;
            return inner;
        }
        if (tok === '-') {
            const operand = parseFactor();
            return operand === undefined ? undefined : -operand;
        }
        if (/^\d+$/.test(tok))
            return Number(tok);
        if (/^[A-Za-z_]/.test(tok))
            return consts.get(tok);
        return undefined;
    };
    const parseTerm = () => {
        let value = parseFactor();
        if (value === undefined)
            return undefined;
        while (peek() === '*' || peek() === '/' || peek() === '//' || peek() === '%') {
            const op = tokens[pos++];
            const rhs = parseFactor();
            if (rhs === undefined)
                return undefined;
            if ((op === '/' || op === '//' || op === '%') && rhs === 0)
                return undefined;
            if (op === '*')
                value *= rhs;
            else if (op === '/')
                value /= rhs;
            else if (op === '//')
                value = Math.floor(value / rhs);
            else
                value = ((value % rhs) + rhs) % rhs;
        }
        return value;
    };
    function parseSum() {
        let value = parseTerm();
        if (value === undefined)
            return undefined;
        while (peek() === '+' || peek() === '-') {
            const op = tokens[pos++];
            const rhs = parseTerm();
            if (rhs === undefined)
                return undefined;
            value = op === '+' ? value + rhs : value - rhs;
        }
        return value;
    }
    const result = parseSum();
    return pos === tokens.length ? result : undefined;
}
/**
 * Resolve a Python list index (which may be negative) against a known length.
 * Returns `undefined` when it falls outside the list, in which case the caller
 * stops tracking that list rather than guessing.
 */
function normalizeListIndex(index, length) {
    const resolved = index < 0 ? length + index : index;
    return resolved >= 0 && resolved < length ? resolved : undefined;
}
/**
 * Line indices (0-based) belonging to a branch that cannot execute, because
 * its `if` condition is decidable from tracked integer constants:
 *
 *   num = 86
 *   if 7 * 42 - num > 200:      # 208 > 200 → always true
 *       bar = 'safe'
 *   else:
 *       bar = param             # dead — must not seed taint
 *
 * The statement-level sibling of the conditional-expression folding in
 * `buildPythonTaintedVars`. Same evaluator, same conservatism: an undecidable
 * condition marks nothing dead.
 *
 * `elif` chains are skipped entirely — deciding one arm says nothing about the
 * rest without evaluating every preceding condition, and the corpus shapes
 * this targets are plain if/else.
 */
function computeDeadPythonBranchLines(lines) {
    const dead = new Set();
    const consts = new Map();
    const indentOf = (line) => line.length - line.trimStart().length;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const assign = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)\s*(.+)$/);
        if (assign) {
            const value = evaluatePythonConstExpression(assign[2].trim(), consts);
            if (typeof value === 'number')
                consts.set(assign[1], value);
            else
                consts.delete(assign[1]);
        }
        const ifMatch = line.match(/^(\s*)if\s+(.+?)\s*:\s*$/);
        if (!ifMatch)
            continue;
        const indent = ifMatch[1].length;
        const decided = evaluatePythonConstExpression(ifMatch[2].trim(), consts);
        if (decided !== true && decided !== false)
            continue;
        // Then-block: everything more deeply indented than the `if`.
        const thenStart = i + 1;
        let cursor = thenStart;
        while (cursor < lines.length && (lines[cursor].trim() === '' || indentOf(lines[cursor]) > indent)) {
            cursor++;
        }
        const thenEnd = cursor - 1;
        let elseStart = -1;
        let elseEnd = -1;
        if (cursor < lines.length && indentOf(lines[cursor]) === indent) {
            if (/^\s*elif\b/.test(lines[cursor]))
                continue;
            if (/^\s*else\s*:\s*$/.test(lines[cursor])) {
                elseStart = cursor + 1;
                let k = elseStart;
                while (k < lines.length && (lines[k].trim() === '' || indentOf(lines[k]) > indent))
                    k++;
                elseEnd = k - 1;
            }
        }
        if (decided === true) {
            for (let l = elseStart; l >= 0 && l <= elseEnd; l++)
                dead.add(l);
        }
        else {
            for (let l = thenStart; l <= thenEnd; l++)
                dead.add(l);
        }
    }
    return dead;
}
/**
 * Line indices (0-based) in unreachable `if`/`else` arms when the condition is
 * decidable from tracked integer locals (`int num = 86; if ((7*42)-num > 200) …`).
 *
 * Targets OWASP Benchmark shapes where the else arm assigns a parameter but
 * can never run (cognium-dev#913). Braced bodies defer to constant propagation;
 * this pass handles the common single-statement `if` / `else` lines.
 */
function parseJavaSwitchCaseLabel(label) {
    const t = label.trim();
    if (t === 'default')
        return 'default';
    const ch = t.match(/^'(\\.|[^'])'\s*$/);
    if (ch) {
        const inner = ch[1];
        if (inner.startsWith('\\')) {
            if (inner === "\\'")
                return 39;
            if (inner === '\\\\')
                return 92;
            if (inner === '\\n')
                return 10;
            return undefined;
        }
        return inner.charCodeAt(0);
    }
    const num = t.match(/^(-?\d+)\s*$/);
    if (num)
        return Number(num[1]);
    return undefined;
}
function parseJavaSwitchLabelLine(line) {
    const caseLine = line.match(/^\s*case\s+(.+?)\s*:\s*$/);
    if (caseLine)
        return parseJavaSwitchCaseLabel(caseLine[1]);
    if (/^\s*default\s*:\s*$/.test(line))
        return 'default';
    return undefined;
}
function markDeadJavaSwitchBodies(lines, switchLineIdx, switchValue, dead) {
    let depth = 0;
    let started = false;
    let groupLabels = [];
    let bodyStart = -1;
    let explicitCaseMatched = false;
    const groupIsTaken = () => {
        if (groupLabels.length === 0)
            return false;
        const explicit = groupLabels.some(v => v !== 'default' && v === switchValue);
        if (explicit)
            return true;
        return groupLabels.includes('default') && !explicitCaseMatched;
    };
    const flushGroup = (bodyEnd) => {
        if (bodyStart < 0 || groupLabels.length === 0)
            return;
        const taken = groupIsTaken();
        if (groupLabels.some(v => v !== 'default' && v === switchValue)) {
            explicitCaseMatched = true;
        }
        if (!taken) {
            for (let k = bodyStart; k < bodyEnd; k++)
                dead.add(k);
        }
        groupLabels = [];
        bodyStart = -1;
    };
    for (let j = switchLineIdx; j < lines.length; j++) {
        const line = lines[j];
        for (const ch of line) {
            if (ch === '{') {
                depth++;
                started = true;
            }
            else if (ch === '}')
                depth--;
        }
        if (!started)
            continue;
        const label = parseJavaSwitchLabelLine(line);
        if (label !== undefined) {
            if (bodyStart >= 0 && j === bodyStart) {
                groupLabels.push(label);
                bodyStart = j + 1;
            }
            else {
                flushGroup(j);
                groupLabels = [label];
                bodyStart = j + 1;
            }
        }
        if (started && depth === 0) {
            flushGroup(j);
            break;
        }
    }
}
export function computeDeadJavaBranchLines(lines) {
    const dead = new Set();
    const consts = new Map();
    const stringConsts = new Map();
    const charConsts = new Map();
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const stringAssign = line.match(/^\s*String\s+([A-Za-z_]\w*)\s*=\s*"([^"]*)"\s*;\s*$/);
        if (stringAssign) {
            stringConsts.set(stringAssign[1], stringAssign[2]);
            continue;
        }
        const charAtAssign = line.match(/^\s*char\s+([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\.charAt\s*\(\s*(\d+)\s*\)\s*;\s*(?:\/\/.*)?$/);
        if (charAtAssign) {
            const str = stringConsts.get(charAtAssign[2]);
            const idx = Number(charAtAssign[3]);
            if (str !== undefined && idx >= 0 && idx < str.length) {
                charConsts.set(charAtAssign[1], str.charCodeAt(idx));
            }
            else {
                charConsts.delete(charAtAssign[1]);
            }
            continue;
        }
        const intAssign = line.match(/^\s*(?:int|long|short|byte)\s+([A-Za-z_]\w*)\s*=\s*(.+?);\s*$/);
        if (intAssign) {
            const v = evaluatePythonConstExpression(intAssign[2].trim(), consts);
            if (typeof v === 'number')
                consts.set(intAssign[1], v);
            else
                consts.delete(intAssign[1]);
            continue;
        }
        const switchMatch = line.match(/^\s*switch\s*\(([^)]+)\)\s*\{?\s*$/);
        if (switchMatch) {
            const sel = switchMatch[1].trim();
            let switchVal = charConsts.get(sel);
            if (switchVal === undefined) {
                const n = evaluatePythonConstExpression(sel, consts);
                if (typeof n === 'number')
                    switchVal = n;
            }
            if (switchVal !== undefined) {
                markDeadJavaSwitchBodies(lines, i, switchVal, dead);
            }
            continue;
        }
        const ifMatch = line.match(/^(\s*)if\s*\((.+)\)\s+(.+)$/);
        if (!ifMatch)
            continue;
        const decided = evaluatePythonConstExpression(ifMatch[2].trim(), consts);
        if (decided !== true && decided !== false)
            continue;
        const rest = ifMatch[3].trim();
        if (/\belse\b/.test(rest))
            continue;
        if (i + 1 < lines.length && /^\s*else\b/.test(lines[i + 1])) {
            if (decided === true)
                dead.add(i + 1);
            else
                dead.add(i);
        }
        else if (decided === false) {
            dead.add(i);
        }
    }
    return dead;
}
/**
 * Python forward-taint map: variable name → line it became tainted.
 *
 * `seeds` are names tainted before the first line (a handler's request-bound
 * parameters); a caller that passes them scans one function body at a time,
 * so the names stay local to that function.
 */
export function buildPythonTaintedVars(sourceCode, seeds) {
    const tainted = new Map(seeds ?? []);
    const containerTainted = new Map();
    const lines = sourceCode.split('\n');
    const deadBranchLines = computeDeadPythonBranchLines(lines);
    // Per-element taint for lists followed since construction (`x = []` or a
    // literal). Only append / insert / pop / del are modelled; any other
    // mutation removes the list from the map and the coarse
    // whole-container behaviour takes over.
    const listElems = new Map();
    // Integer constants in scope, for folding `X = A if <const cond> else B`.
    // Only literal-valued and constant-derived integers are tracked; anything
    // else (call result, string, tainted read) removes the name from the map so
    // a later condition mentioning it stays undecided.
    const intConsts = new Map();
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.trimStart().startsWith('#'))
            continue;
        // A branch whose `if` condition is decidably false cannot assign anything,
        // so its lines must not seed or clobber taint.
        if (deadBranchLines.has(i))
            continue;
        const subscriptAssign = line.match(/^\s*([\p{L}\p{N}_]+)\[(['"])([^'"]+)\2\]\s*=\s*(.+)$/u);
        if (subscriptAssign) {
            const [, container, , key, rhs2] = subscriptAssign;
            const isTaintedRhs = [...tainted.keys()].some(v => new RegExp(`(?<![\\p{L}\\p{N}_])${v}(?![\\p{L}\\p{N}_])`, 'u').test(rhs2));
            if (isTaintedRhs)
                containerTainted.set(`${container}['${key}']`, i + 1);
            continue;
        }
        const setCallMatch = line.match(/^\s*([\p{L}\p{N}_]+)\.set\s*\(\s*(['"])([^'"]+)\2\s*,\s*(['"])([^'"]+)\4\s*,\s*(.+?)\s*\)$/u);
        if (setCallMatch) {
            const [, obj, , section, , key, rhs2] = setCallMatch;
            const isTaintedRhs = [...tainted.keys()].some(v => new RegExp(`(?<![\\p{L}\\p{N}_])${v}(?![\\p{L}\\p{N}_])`, 'u').test(rhs2));
            if (isTaintedRhs)
                containerTainted.set(`${obj}['${section}']['${key}']`, i + 1);
            continue;
        }
        // Mutating container methods that taint the receiver (#20):
        //   lst.append(taintedVar) / lst.extend(taintedVar) / lst.insert(i, taintedVar) /
        //   set.add(taintedVar) / queue.put(taintedVar)
        // Mark the receiver as tainted so subsequent reads (`lst[0]`, `lst.pop()`,
        // bare `lst` in a list literal, etc.) propagate taint via the standard
        // word-boundary scan below.
        const containerAppendMatch = line.match(/^\s*([\p{L}\p{N}_]+)\.(append|extend|insert|add|push|put|appendleft)\s*\(\s*(.+?)\s*\)\s*$/u);
        if (containerAppendMatch) {
            const [, receiver, method, argExpr] = containerAppendMatch;
            const argIsTainted = [...tainted.keys()].some(v => new RegExp(`(?<![\\p{L}\\p{N}_])${v}(?![\\p{L}\\p{N}_])`, 'u').test(argExpr));
            const argIsDirectSource = PYTHON_TAINTED_PATTERNS.some(p => p.pattern.test(argExpr));
            if (argIsTainted || argIsDirectSource)
                tainted.set(receiver, tainted.get(receiver) ?? (i + 1));
            // Per-element tracking for lists we have followed since construction.
            // `append` pushes; `insert(i, x)` splices at a literal index; anything
            // else (extend, an unparsable index) makes the element map unreliable,
            // so the list drops back to the coarse whole-container behaviour above.
            const elems = listElems.get(receiver);
            if (elems) {
                if (method === 'append') {
                    elems.push(argIsTainted || argIsDirectSource);
                }
                else if (method === 'insert') {
                    const insertAt = argExpr.match(/^(-?\d+)\s*,\s*(.+)$/);
                    if (insertAt) {
                        const idx = normalizeListIndex(Number(insertAt[1]), elems.length);
                        const valueExpr = insertAt[2];
                        const valueTainted = [...tainted.keys()].some(v => new RegExp(`(?<![\\p{L}\\p{N}_])${v}(?![\\p{L}\\p{N}_])`, 'u').test(valueExpr)) ||
                            PYTHON_TAINTED_PATTERNS.some(p => p.pattern.test(valueExpr));
                        if (idx !== undefined)
                            elems.splice(idx, 0, valueTainted);
                        else
                            listElems.delete(receiver);
                    }
                    else {
                        listElems.delete(receiver);
                    }
                }
                else {
                    listElems.delete(receiver);
                }
            }
            continue;
        }
        // `lst.pop(i)` / `lst.pop()` / `del lst[i]` — removal shifts every later
        // element down one, which is exactly what makes `lst[1]` safe in
        //   lst.append('safe'); lst.append(param); lst.append('moresafe')
        //   lst.pop(0); bar = lst[1]        # 'moresafe', not param
        const popMatch = line.match(/^\s*(?:([\p{L}\p{N}_]+)\s*=\s*)?([\p{L}\p{N}_]+)\.pop\s*\(\s*(-?\d+)?\s*\)\s*$/u);
        const delMatch = line.match(/^\s*del\s+([\p{L}\p{N}_]+)\s*\[\s*(-?\d+)\s*\]\s*$/u);
        if (popMatch || delMatch) {
            const receiver = popMatch ? popMatch[2] : delMatch[1];
            const rawIndex = popMatch ? (popMatch[3] !== undefined ? Number(popMatch[3]) : -1) : Number(delMatch[2]);
            const elems = listElems.get(receiver);
            if (elems) {
                const idx = normalizeListIndex(rawIndex, elems.length);
                if (idx === undefined)
                    listElems.delete(receiver);
                else {
                    const [removed] = elems.splice(idx, 1);
                    // `x = lst.pop(i)` binds the removed element's taint to x.
                    if (popMatch && popMatch[1]) {
                        if (removed)
                            tainted.set(popMatch[1], i + 1);
                        else
                            tainted.delete(popMatch[1]);
                    }
                }
            }
            continue;
        }
        const augAssign = line.match(/^\s*([\p{L}\p{N}_]+)\s*\+=\s*(.+)$/u);
        if (augAssign) {
            const [, augLhs, augRhs] = augAssign;
            const rhsTainted = [...tainted.keys()].some(v => new RegExp(`(?<![\\p{L}\\p{N}_])${v}(?![\\p{L}\\p{N}_])`, 'u').test(augRhs));
            if (rhsTainted || tainted.has(augLhs))
                tainted.set(augLhs, tainted.get(augLhs) ?? (i + 1));
            continue;
        }
        const forLoopMatch = line.match(/^\s*for\s+([\p{L}\p{N}_]+)\s+in\s+(.+?)(?:\s*:\s*)?$/u);
        if (forLoopMatch) {
            const [, iterVar, iterExpr] = forLoopMatch;
            const isDirectSource = PYTHON_TAINTED_PATTERNS.some(p => p.pattern.test(iterExpr));
            const isPropagated = [...tainted.keys()].some(v => new RegExp(`(?<![\\p{L}\\p{N}_])${v}(?![\\p{L}\\p{N}_])`, 'u').test(iterExpr));
            if (isDirectSource || isPropagated)
                tainted.set(iterVar, i + 1);
            continue;
        }
        const assignMatch = line.match(/^\s*([\p{L}\p{N}_]+)\s*=\s*(.+)$/u);
        if (!assignMatch)
            continue;
        const [, lhs, rhsRaw] = assignMatch;
        // Maintain the integer-constant map used to fold conditional expressions.
        const constValue = evaluatePythonConstExpression(rhsRaw.trim(), intConsts);
        if (typeof constValue === 'number')
            intConsts.set(lhs, constValue);
        else
            intConsts.delete(lhs);
        // Fold `X = <then> if <condition> else <else>` when the condition is
        // decidable from those constants. The dead branch cannot contribute taint,
        // so scanning the whole RHS for tainted names — as the generic path below
        // does — reports a flow that can never execute. This is the second-largest
        // FP shape on OWASP BenchmarkPython (`bar = "safe" if 7 * 18 + num > 200
        // else param`, where num is 106 and the safe literal always wins).
        //
        // Only the *condition* is folded, never the branches: `bar = a if c else b`
        // keeps whichever branch is live, taint and all. An undecidable condition
        // leaves the RHS untouched, so unknown values stay conservative.
        let rhs = rhsRaw;
        const ternary = rhsRaw.match(/^(.+?)\s+if\s+(.+?)\s+else\s+(.+)$/);
        if (ternary) {
            const decided = evaluatePythonConstExpression(ternary[2].trim(), intConsts);
            if (decided === true)
                rhs = ternary[1].trim();
            else if (decided === false)
                rhs = ternary[3].trim();
        }
        // Track list construction so the element map has a starting point, and
        // invalidate it whenever the name is rebound to something else.
        const listLiteral = rhs.trim().match(/^\[\s*(.*?)\s*\]$/);
        if (listLiteral) {
            const inner = listLiteral[1];
            if (inner === '') {
                listElems.set(lhs, []);
            }
            else if (!inner.includes('[') && !inner.includes('(')) {
                listElems.set(lhs, inner.split(',').map(part => {
                    const expr = part.trim();
                    return ([...tainted.keys()].some(v => new RegExp(`(?<![\\p{L}\\p{N}_])${v}(?![\\p{L}\\p{N}_])`, 'u').test(expr)) ||
                        PYTHON_TAINTED_PATTERNS.some(p => p.pattern.test(expr)));
                }));
            }
            else {
                listElems.delete(lhs);
            }
        }
        else {
            listElems.delete(lhs);
        }
        // Indexed read of a tracked list: `bar = lst[1]` takes that element's
        // taint precisely instead of inheriting the whole container's.
        const indexRead = rhs.trim().match(/^([\p{L}\p{N}_]+)\s*\[\s*(-?\d+)\s*\]$/u);
        if (indexRead) {
            const elems = listElems.get(indexRead[1]);
            if (elems) {
                const idx = normalizeListIndex(Number(indexRead[2]), elems.length);
                if (idx !== undefined) {
                    if (elems[idx])
                        tainted.set(lhs, i + 1);
                    else
                        tainted.delete(lhs);
                    continue;
                }
            }
        }
        const isDirectSource = PYTHON_TAINTED_PATTERNS.some(p => p.pattern.test(rhs));
        let propagatedFrom;
        const dictAccessMatch = rhs.trim().match(/^([\p{L}\p{N}_]+)\[(['"])([^'"]+)\2\]$/u);
        if (dictAccessMatch) {
            const [, container, , key] = dictAccessMatch;
            if (containerTainted.has(`${container}['${key}']`))
                propagatedFrom = `${container}['${key}']`;
        }
        if (!propagatedFrom) {
            const confGetMatch = rhs.trim().match(/^([\p{L}\p{N}_]+)\.get\s*\(\s*(['"])([^'"]+)\2\s*,\s*(['"])([^'"]+)\4\s*\)$/u);
            if (confGetMatch) {
                const [, obj, , section, , key] = confGetMatch;
                if (containerTainted.has(`${obj}['${section}']['${key}']`))
                    propagatedFrom = `${obj}['${section}']['${key}']`;
            }
        }
        if (!propagatedFrom) {
            const isSafeEnvRead = /\bos\.environ\.get\s*\(/.test(rhs) || /\bos\.getenv\s*\(/.test(rhs);
            if (!isSafeEnvRead)
                propagatedFrom = [...tainted.keys()].find(v => new RegExp(`(?<![\\p{L}\\p{N}_])${v}(?![\\p{L}\\p{N}_])`, 'u').test(rhs));
        }
        if (isDirectSource) {
            tainted.set(lhs, i + 1);
        }
        else if (propagatedFrom !== undefined) {
            tainted.set(lhs, i + 1);
        }
        else if (tainted.has(lhs)) {
            const prevNonBlank = lines.slice(0, i).reverse().find(l => l.trim() && !l.trimStart().startsWith('#'));
            const isNullGuard = prevNonBlank !== undefined && (new RegExp(`^\\s*if\\s+not\\s+${lhs}\\s*:`).test(prevNonBlank) ||
                new RegExp(`^\\s*if\\s+${lhs}\\s+is\\s+None\\s*:`).test(prevNonBlank));
            if (!isNullGuard)
                tainted.delete(lhs);
        }
    }
    return tainted;
}
export function buildPythonSanitizedVars(sourceCode, pyTaintedVars) {
    const sanitized = new Set();
    const lines = sourceCode.split('\n');
    // Apostrophe-guard: if "'" in var: return/raise/abort/...
    for (let i = 0; i < lines.length - 1; i++) {
        const m = lines[i].match(/^\s*if\s+(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")\s+in\s+(\w+)\s*:/);
        if (!m)
            continue;
        const ifIndent = (lines[i].match(/^(\s*)/) ?? ['', ''])[1].length;
        let foundExit = false;
        for (let j = i + 1; j <= Math.min(i + 5, lines.length - 1); j++) {
            const jLine = lines[j] ?? '';
            if (!jLine.trim())
                continue;
            const jIndent = (jLine.match(/^(\s*)/) ?? ['', ''])[1].length;
            if (jIndent <= ifIndent)
                break;
            if (/^(return|raise|abort|continue|break)\b/.test(jLine.trim())) {
                foundExit = true;
                break;
            }
        }
        if (foundExit)
            sanitized.add(m[1]);
    }
    // Propagate sanitization through assignments: if bar is sanitized and query = f"...{bar}...", query is also sanitized
    for (const line of lines) {
        const am = line.match(/^\s*(\w+)\s*=\s*(.+)$/);
        if (!am)
            continue;
        const [, lhs, rhs] = am;
        if ([...sanitized].some(v => new RegExp(`\\b${v}\\b`).test(rhs)))
            sanitized.add(lhs);
    }
    // Inline .replace() sanitizer: query = f"...{bar.replace('\'', '&apos;')}..."
    for (const line of lines) {
        const am = line.match(/^\s*(\w+)\s*=\s*(.+)$/);
        if (!am)
            continue;
        const [, lhs, rhs] = am;
        const hasReplaceOnTainted = [...pyTaintedVars.keys()].some(v => new RegExp(`\\b${v}\\.replace\\s*\\(`).test(rhs));
        if (hasReplaceOnTainted)
            sanitized.add(lhs);
    }
    return sanitized;
}
export function findPythonTrustBoundaryViolations(sourceCode, taintedVars) {
    if (taintedVars.size === 0)
        return [];
    const violations = [];
    const lines = sourceCode.split('\n');
    const SESSION_WRITE = /(?:flask\.)?session\[([^\]]+)\]\s*=\s*(.+)$/;
    const taintedKeys = [...taintedVars.keys()];
    const earliestSourceLine = Math.min(...[...taintedVars.values()]);
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.trimStart().startsWith('#'))
            continue;
        const m = line.match(SESSION_WRITE);
        if (!m)
            continue;
        const [, keyExpr, valueExpr] = m;
        const keyTainted = taintedKeys.some(v => new RegExp(`\\b${v}\\b`).test(keyExpr));
        const valueTainted = taintedKeys.some(v => new RegExp(`\\b${v}\\b`).test(valueExpr));
        if (keyTainted || valueTainted)
            violations.push({ sourceLine: earliestSourceLine, sinkLine: i + 1 });
    }
    return violations;
}
// #147 — Jinja2 safe render-context. Mirror of the matcher-layer gate in
// taint-matcher.ts (isSafeJinjaRenderCall). When the template SOURCE is
// a string literal, Jinja2 auto-escapes context values by default so the
// `return render_template_string("lit", **ctx)` /
// `return Template("lit").render(**ctx)` / bare `return Template("lit")`
// shapes are XSS-safe even if `ctx` references tainted vars. Tainted
// template-source variants (concat / identifier / call result / f-string)
// keep the sink — conservative-bias by literal-only match.
const JINJA_LITERAL_ARG_RE_FRAG = `(?:"[^"\\\\]*"|'[^'\\\\]*')`;
const JINJA_SAFE_RTS_RE = new RegExp(`^(?:flask\\.|jinja2\\.)?render_template_string\\s*\\(\\s*${JINJA_LITERAL_ARG_RE_FRAG}\\s*[,)]`);
const JINJA_SAFE_TEMPLATE_RE = new RegExp(`^(?:jinja2\\.)?Template\\s*\\(\\s*${JINJA_LITERAL_ARG_RE_FRAG}\\s*\\)(?:\\s*\\.render\\s*\\(|\\s*$)`);
function isSafeJinjaReturnExpr(expr) {
    const trimmed = expr.trim();
    return JINJA_SAFE_RTS_RE.test(trimmed) || JINJA_SAFE_TEMPLATE_RE.test(trimmed);
}
/**
 * The statements on one Java source line, split at each `;` that is outside a
 * string / char literal and outside a comment. Comment text (`//` to the end of
 * the line, inline or unterminated `/* ... *\/`) is dropped; literals are kept.
 * `terminated` is false for a trailing piece with no `;` on this line.
 */
function javaLineStatements(line) {
    const out = [];
    let cur = '';
    let inStr = null;
    let escaped = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inStr) {
            cur += ch;
            if (escaped) {
                escaped = false;
                continue;
            }
            if (ch === '\\') {
                escaped = true;
                continue;
            }
            if (ch === inStr)
                inStr = null;
            continue;
        }
        if (ch === '"' || ch === "'") {
            inStr = ch;
            cur += ch;
            continue;
        }
        if (ch === '/' && line[i + 1] === '/')
            break;
        if (ch === '/' && line[i + 1] === '*') {
            const end = line.indexOf('*/', i + 2);
            if (end < 0)
                break;
            cur += ' ';
            i = end + 1;
            continue;
        }
        if (ch === ';') {
            out.push({ text: cur, terminated: true });
            cur = '';
            continue;
        }
        cur += ch;
    }
    if (cur.trim())
        out.push({ text: cur, terminated: false });
    return out;
}
/**
 * `[modifiers] [Type] name = rhs` as ONE statement (no `;`; see
 * `javaLineStatements`). `==` is not an assignment; `+=` and field targets
 * (`a.b = x`) are not matched. Group 1 is the name, group 2 the right-hand side.
 */
const JAVA_STMT_ASSIGN = /^\s*(?:(?:final|public|private|protected|static|volatile|transient)\s+)*(?:[\p{L}_][\p{L}\p{N}_.]*(?:\s*<[^=]*>)?(?:\s*\[\s*\])*\s+)?([\p{L}_][\p{L}\p{N}_]*)\s*=(?!=)\s*([\s\S]*)$/u;
/**
 * Arguments of `receiver.append(...)` on one statement, including a chain of
 * further `.append(...)` calls on the same expression. Stops at any other
 * method (e.g. `.indexOf(...)`) or at the end of the statement. Nested calls
 * inside an argument (e.g. `append(escape(who))`) stay inside that argument.
 * String / char literal bodies are walked so a `)` inside a string does not
 * close the argument.
 */
function javaAppendArgExprs(line) {
    const start = /^\s*([\p{L}_][\p{L}\p{N}_]*)\s*\.\s*append\s*\(/u.exec(line);
    if (!start)
        return null;
    const receiver = start[1];
    const args = [];
    let i = start[0].length;
    const takeArg = () => {
        let depth = 1;
        let inStr = null;
        let escaped = false;
        const from = i;
        for (; i < line.length; i++) {
            const ch = line[i];
            if (inStr) {
                if (escaped) {
                    escaped = false;
                    continue;
                }
                if (ch === '\\') {
                    escaped = true;
                    continue;
                }
                if (ch === inStr)
                    inStr = null;
                continue;
            }
            if (ch === '"' || ch === "'") {
                inStr = ch;
                continue;
            }
            if (ch === '(') {
                depth++;
                continue;
            }
            if (ch === ')') {
                depth--;
                if (depth === 0) {
                    const arg = line.slice(from, i);
                    i++; // past ')'
                    return arg;
                }
            }
        }
        return null;
    };
    while (true) {
        const arg = takeArg();
        if (arg === null)
            return null;
        args.push(arg);
        // More chained .append(…)? Otherwise stop (other method, ';', end).
        const rest = line.slice(i);
        const next = /^\s*\.\s*append\s*\(/.exec(rest);
        if (!next)
            break;
        i += next[0].length;
    }
    return { receiver, args };
}
/**
 * The source call named by a source location (`req.getParameter() in execute`,
 * `getParameter() in execute`) as a regex over `codeOnly` text: the receiver
 * chain must match too (any spacing between its tokens), and a call with no
 * receiver must not follow a `.`. `byName` is the method name alone, for a
 * receiver whose text is not on the line as written. `method` / `receiver`
 * are the unescaped names from the location. Null when the location names no
 * call.
 */
function javaSourceCallRe(location) {
    const callee = /^([\s\S]*?)\(\)(?:\s+in\s+[^()]*)?$/u.exec((location ?? '').trim())?.[1]?.trim();
    if (!callee)
        return null;
    const cm = /^(?:([\s\S]*?)\s*\.\s*)?([\p{L}_$][\p{L}\p{N}_$]*)$/u.exec(callee);
    if (!cm)
        return null;
    const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const methodName = cm[2];
    const method = esc(methodName);
    const byName = new RegExp(`(?<![\\p{L}\\p{N}_$])${method}\\s*\\(`, 'u');
    if (!cm[1]) {
        return {
            exact: new RegExp(`(?<![\\p{L}\\p{N}_$.])(?<!\\.\\s+)${method}\\s*\\(`, 'u'),
            byName, method: methodName, receiver: null,
        };
    }
    // Receiver text as written in the location, with literal bodies blanked like the
    // statement text it is matched against.
    const recv = cm[1]
        .replace(/"(?:[^"\\]|\\.)*"/g, ' ')
        .replace(/'(?:[^'\\]|\\.)'/g, ' ');
    const toks = recv.match(/[\p{L}\p{N}_$]+|\S/gu);
    if (!toks)
        return null;
    return {
        exact: new RegExp(`(?<![\\p{L}\\p{N}_$.])(?<!\\.\\s+)${toks.map(esc).join('\\s*')}\\s*\\.\\s*${method}\\s*\\(`, 'u'),
        byName, method: methodName, receiver: toks.join(''),
    };
}
/** Keywords that must not be treated as a Java type name in a declaration. */
const JAVA_NON_TYPE_NAMES = new Set([
    'return', 'if', 'else', 'while', 'for', 'switch', 'case', 'new', 'throw', 'try',
    'catch', 'class', 'interface', 'package', 'import', 'assert', 'synchronized',
    'do', 'break', 'continue', 'finally', 'default', 'this', 'super', 'true',
    'false', 'null', 'instanceof', 'extends', 'implements', 'throws', 'enum',
]);
/**
 * Simple type name → last segment of an FQN, generics stripped
 * (`javax.servlet.http.HttpServletRequest` → `HttpServletRequest`).
 */
function javaSimpleTypeName(type) {
    return type.replace(/\s+/g, '').replace(/<.*$/, '').replace(/^.*\./, '');
}
/**
 * Locals and parameters declared in `[startLine, endLine]` (1-based), mapped to
 * their simple type name. Used so a line that lost a second request-source to
 * per-line dedup can still seed every receiver of that source class.
 */
function javaMethodVarTypes(lines, startLine, endLine) {
    const out = new Map();
    // Optional modifiers, then Type (FQN / simple, optional generics), then name,
    // then `=` `,` `;` or `)` (parameter list). Strings / comments blanked first.
    const decl = /(?:(?:public|private|protected|static|final|volatile|transient)\s+)*(?<![\p{L}\p{N}_$.])((?:[\p{L}_$][\p{L}\p{N}_$]*\s*\.\s*)*[\p{L}_$][\p{L}\p{N}_$]*)\s*(?:<[^;{}()=]*>)?\s+([\p{L}_$][\p{L}\p{N}_$]*)\s*(?:=|,|;|\))/gu;
    for (let i = startLine - 1; i < endLine && i < lines.length; i++) {
        const text = (lines[i] ?? '')
            .replace(/"(?:[^"\\]|\\.)*"/g, ' ')
            .replace(/'(?:[^'\\]|\\.)'/g, ' ')
            .replace(/\/\*.*?\*\//g, ' ')
            .replace(/\/\/.*$/, '');
        decl.lastIndex = 0;
        for (let m = decl.exec(text); m; m = decl.exec(text)) {
            const simple = javaSimpleTypeName(m[1]);
            if (!simple || JAVA_NON_TYPE_NAMES.has(simple))
                continue;
            out.set(m[2], simple);
        }
    }
    return out;
}
/**
 * Call matcher for a source location that accepts every receiver declared with
 * the same simple type as the location's stored receiver (not only that
 * receiver). Falls back to `exact` when the stored receiver's type is unknown.
 * When the location names no receiver, returns `exact` (method-only form).
 */
function javaSameClassCallRe(srcRes, varTypes) {
    if (!srcRes.receiver)
        return srcRes.exact;
    const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Location receiver may be a chain (`this.req`); the declared name is the
    // last identifier.
    const recvId = /[\p{L}_$][\p{L}\p{N}_$]*$/u.exec(srcRes.receiver)?.[0] ?? srcRes.receiver;
    const names = new Set([recvId]);
    const ty = varTypes.get(recvId);
    if (ty) {
        for (const [n, t] of varTypes)
            if (t === ty)
                names.add(n);
    }
    const alts = [...names].map(esc).join('|');
    return new RegExp(`(?<![\\p{L}\\p{N}_$.])(?<!\\.\\s+)(?:${alts})\\s*\\.\\s*${esc(srcRes.method)}\\s*\\(`, 'u');
}
/**
 * `expr` (already `codeOnly`) with every call to the named method blanked out,
 * from its name through its closing `)` (or the end of `expr` when the call
 * does not close there). `found` is true when at least one call was blanked.
 */
function blankJavaCalls(expr, method) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}_$])${method.replace(/[$]/g, '\\$&')}\\s*\\(`, 'gu');
    let text = expr;
    let found = false;
    for (let m = re.exec(text); m; m = re.exec(text)) {
        let depth = 1;
        let k = m.index + m[0].length;
        for (; k < text.length && depth > 0; k++) {
            if (text[k] === '(')
                depth++;
            else if (text[k] === ')')
                depth--;
        }
        text = `${text.slice(0, m.index)} 0 ${text.slice(k)}`;
        re.lastIndex = m.index + 3;
        found = true;
    }
    return { text, found };
}
/**
 * cognium-dev#624 (minimal slice) — JSPWiki plugin output is rendered as HTML.
 *
 * The `String` returned from `execute(...)` of a class that implements
 * `org.apache.wiki.api.plugin.WikiPlugin` (or the older `...plugin.Plugin`) is
 * written into the page unescaped, so a request- or markup-derived value that
 * reaches the return is reflected XSS. The rule keys on the interface (from the
 * import or a fully-qualified `implements`), never on the method name: another
 * class's `execute(...)` is untouched.
 *
 * Mirrors `findPythonReturnXSSSinks` (#368): one sink per tainted `return`, and
 * `TaintPropagationPass` links it to a source. `StringBuilder.append` is
 * deliberately not an xss sink on its own (#268) — a builder only matters here
 * when it reaches the return. An xss-covering sanitizer between the source and
 * the return suppresses the site.
 */
export function findJavaWikiPluginReturnXSSSinks(code, types, imports, sources, xssSanitizers) {
    if (sources.length === 0)
        return [];
    const PKG = 'org.apache.wiki.api.plugin';
    // Each simple name counts only when that name was imported (a wildcard of the
    // plugin package accepts both): importing `WikiPlugin` does not make an
    // `implements Plugin` (some other interface) a wiki plugin, nor the reverse.
    const importedSimple = new Set();
    let wildcardImported = false;
    for (const i of imports) {
        if (i.from_package !== PKG)
            continue;
        if (i.is_wildcard)
            wildcardImported = true;
        else if (i.imported_name === 'WikiPlugin' || i.imported_name === 'Plugin')
            importedSimple.add(i.imported_name);
    }
    const isPluginIface = (name) => {
        const bare = name.replace(/<.*$/, '').trim();
        if (bare === `${PKG}.WikiPlugin` || bare === `${PKG}.Plugin`)
            return true;
        return (bare === 'WikiPlugin' || bare === 'Plugin') && (wildcardImported || importedSimple.has(bare));
    };
    const lines = code.split('\n');
    // Code positions only: string / char literal bodies blanked, then inline `/* */` and
    // trailing `//` comments dropped (after the literals, so a `"http://…"` is not cut).
    const codeOnly = (expr) => expr
        .replace(/"(?:[^"\\]|\\.)*"/g, ' ')
        .replace(/'(?:[^'\\]|\\.)'/g, ' ')
        .replace(/\/\*.*?\*\//g, ' ')
        .replace(/\/\/.*$/, '');
    const refs = (expr, name) => new RegExp(`(?<![\\p{L}\\p{N}_.])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'u').test(expr);
    const out = [];
    for (const t of types) {
        if (!t.implements.some(isPluginIface))
            continue;
        for (const m of t.methods) {
            if (m.name !== 'execute' || m.return_type !== 'String')
                continue;
            const inMethod = sources.filter(sc => sc.line >= m.start_line && sc.line <= m.end_line);
            if (inMethod.length === 0)
                continue;
            // Sources that name a variable (the carriers are walked per return below).
            const perSource = inMethod
                .filter((sc) => !!sc.variable)
                .map(sc => ({ sc }));
            if (perSource.length === 0)
                continue;
            for (let i = m.start_line - 1; i < m.end_line; i++) {
                const rm = /^\s*return\s+(.+?);\s*$/.exec(lines[i] ?? '');
                if (!rm)
                    continue;
                const sinkLine = i + 1;
                let best = null;
                for (const { sc } of perSource) {
                    if (sc.line > sinkLine)
                        continue;
                    // Carriers: the names the source's value reaches before the return, with
                    // the line each became tainted. Walked one statement at a time, in order,
                    // from the source's own statement: a name is live only after the statement
                    // that gives it a tainted value (the source call, or an already-live
                    // carrier), so a statement earlier on the same line sees nothing. Only
                    // names inside a statement's append(...) arguments (chained .append and
                    // nested calls included) taint its receiver, only its `+=` right-hand
                    // side taints its target, and only its `=` right-hand side taints the
                    // assigned name. A name in another method or statement does not.
                    const carriers = new Map();
                    const refsCarrier = (expr) => {
                        const c = codeOnly(expr);
                        return [...carriers.keys()].some(v => refs(c, v));
                    };
                    // Where the source enters on its line. Call sources are deduped to one
                    // per line, so the surviving location names only one receiver
                    // ("req.getParameter() in execute"). Accept every call whose receiver
                    // shares that source class (another HttpServletRequest on the line),
                    // not only the stored receiver — otherwise a second request call never
                    // seeds its value. `prefs.getParameter` stays out: different class.
                    // `byName` (method alone) must not run when the line has another
                    // same-named call: that reintroduces the method-name FP. A parameter /
                    // annotation source (no call) is live from its own assignment on the
                    // line, or from the start of the line.
                    const srcStmts = javaLineStatements(lines[sc.line - 1] ?? '');
                    const srcRes = javaSourceCallRe(sc.location);
                    const varTypes = javaMethodVarTypes(lines, m.start_line, m.end_line);
                    let callRe = null;
                    if (srcRes) {
                        const hasExact = srcStmts.some(st => srcRes.exact.test(codeOnly(st.text)));
                        const byNameHits = srcStmts.filter(st => srcRes.byName.test(codeOnly(st.text))).length;
                        if (hasExact)
                            callRe = javaSameClassCallRe(srcRes, varTypes);
                        else if (byNameHits === 1)
                            callRe = srcRes.byName;
                        else
                            callRe = srcRes.receiver ? javaSameClassCallRe(srcRes, varTypes) : null;
                    }
                    const callsSource = (expr) => !!callRe && callRe.test(codeOnly(expr));
                    const seeded = srcStmts.some(st => callsSource(st.text));
                    // xss sanitizer calls on the source line: a value that reaches a
                    // statement only inside one of them is not tainted by it. A sanitizer
                    // that cannot be found in the line's text covers the whole line.
                    const srcLineSan = sc.line < sinkLine
                        ? xssSanitizers.filter(sa => sa.line === sc.line).map(sa => ({
                            method: /([\p{L}_$][\p{L}\p{N}_$]*)\s*(?:\(\))?\s*$/u.exec(sa.method ?? '')?.[1],
                        }))
                        : [];
                    const sanMethods = srcLineSan.map(sa => sa.method).filter((x) => !!x);
                    const srcLineSanFound = srcLineSan.length > 0 && srcLineSan.every(sa => !!sa.method && srcStmts.some(st => blankJavaCalls(codeOnly(st.text), sa.method).found));
                    const unsanitized = (expr) => {
                        let text = codeOnly(expr);
                        if (srcLineSanFound)
                            for (const sm of sanMethods)
                                text = blankJavaCalls(text, sm).text;
                        return text;
                    };
                    // Unseeded: index of the statement after which `sc.variable` is live.
                    let liveAfter = -1;
                    if (!seeded)
                        liveAfter = srcStmts.findIndex(st => JAVA_STMT_ASSIGN.exec(st.text)?.[1] === sc.variable);
                    // A source on the return line itself is checked against the return as is.
                    if ((!seeded && liveAfter < 0) || sc.line === sinkLine)
                        carriers.set(sc.variable, sc.line);
                    for (let j = sc.line - 1; j < i; j++) {
                        const onSrcLine = j === sc.line - 1;
                        const stmts = onSrcLine ? srcStmts : javaLineStatements(lines[j] ?? '');
                        for (let k = 0; k < stmts.length; k++) {
                            const st = stmts[k];
                            const raw = (expr) => refsCarrier(expr) || (onSrcLine && seeded && callsSource(expr));
                            const tainted = (expr) => (onSrcLine ? raw(unsanitized(expr)) : raw(expr));
                            const as = JAVA_STMT_ASSIGN.exec(st.text);
                            // A name reassigned on the source line from a sanitized value only
                            // (`who = escapeHtml4(who)`) no longer carries the source.
                            if (as && onSrcLine && srcLineSanFound && carriers.has(as[1]) && raw(as[2]) && !tainted(as[2]))
                                carriers.delete(as[1]);
                            else if (as && !carriers.has(as[1]) && tainted(as[2]))
                                carriers.set(as[1], j + 1);
                            const ap = javaAppendArgExprs(st.text);
                            if (ap && !carriers.has(ap.receiver) && ap.args.some(a => tainted(a)))
                                carriers.set(ap.receiver, j + 1);
                            const cm = st.terminated ? /^\s*([\p{L}_][\p{L}\p{N}_]*)\s*\+=\s*(.+?)\s*$/u.exec(st.text) : null;
                            if (cm && !carriers.has(cm[1]) && tainted(cm[2]))
                                carriers.set(cm[1], j + 1);
                            if (onSrcLine && !seeded && k === liveAfter && !carriers.has(sc.variable))
                                carriers.set(sc.variable, sc.line);
                        }
                    }
                    if (!refsCarrier(rm[1]))
                        continue;
                    // An xss-covering sanitizer only counts for this source when it is on a
                    // later line that names one of its carriers. One on the source's own
                    // line already took effect in the walk above (only the value inside
                    // its argument is clean); one there that is not found in the line's
                    // text, or a source on the return line, still covers the line.
                    const sanitized = xssSanitizers.some(({ line: l }) => l >= sc.line && l <= sinkLine &&
                        (l === sc.line ? !srcLineSanFound : refsCarrier(lines[l - 1] ?? '')));
                    if (sanitized)
                        continue;
                    if (!best || sc.line > best.line)
                        best = { line: sc.line };
                }
                if (best)
                    out.push({ sinkLine, sourceLine: best.line });
            }
        }
    }
    return out;
}
const JSPWIKI_TAG_PKG = 'org.apache.wiki.tags';
const JSPWIKI_TAG_SUPER_NAMES = ['WikiTagBase', 'WikiBodyTag', 'WikiLinkTag'];
/**
 * cognium-dev#624 (WikiTag slice) — JSPWiki tag handlers inherit `protected
 * WikiContext m_wikiContext` from `WikiTagBase`. The configured
 * `WikiContext.getPage` source is class-scoped, so `m_wikiContext.getPage()`
 * misses unless the enclosing type extends a JSPWiki tag base (import-gated,
 * never from the field name alone).
 */
export function javaWikiTagInheritedContextReceiver(receiver, className, call, types, imports) {
    if (className !== 'WikiContext' || receiver !== 'm_wikiContext')
        return false;
    const line = call.location.line;
    const enclosing = types.find(t => line >= t.start_line && line <= t.end_line &&
        (!call.in_method || t.methods.some(m => m.name === call.in_method && line >= m.start_line && line <= m.end_line)));
    if (!enclosing?.extends)
        return false;
    const importedSimple = new Set();
    let wildcardImported = false;
    for (const i of imports) {
        if (i.from_package !== JSPWIKI_TAG_PKG)
            continue;
        if (i.is_wildcard)
            wildcardImported = true;
        else if (JSPWIKI_TAG_SUPER_NAMES.includes(i.imported_name)) {
            importedSimple.add(i.imported_name);
        }
    }
    const isTagSuper = (name) => {
        const bare = name.replace(/<.*$/, '').trim();
        if (bare === `${JSPWIKI_TAG_PKG}.WikiTagBase` ||
            bare === `${JSPWIKI_TAG_PKG}.WikiBodyTag` ||
            bare === `${JSPWIKI_TAG_PKG}.WikiLinkTag`)
            return true;
        return JSPWIKI_TAG_SUPER_NAMES.includes(bare) &&
            (wildcardImported || importedSimple.has(bare));
    };
    return isTagSuper(enclosing.extends);
}
export function findPythonReturnXSSSinks(sourceCode, taintedVars) {
    if (taintedVars.size === 0)
        return [];
    const sinks = [];
    const lines = sourceCode.split('\n');
    const taintedKeys = [...taintedVars.keys()];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.trimStart().startsWith('#'))
            continue;
        const returnMatch = line.match(/^\s*(?:return|yield)\s+(.+)$/);
        if (!returnMatch)
            continue;
        const expr = returnMatch[1];
        const hasTaintedVar = taintedKeys.some(v => new RegExp(`\\b${v}\\b`).test(expr));
        if (!hasTaintedVar)
            continue;
        const looksLikeHTML = expr.includes('<') || /['"]\s*\+/.test(expr) || /\+\s*['"]/.test(expr) || /f['"][^'"]*\{/.test(expr);
        if (!looksLikeHTML)
            continue;
        // #147 — Jinja2 safe render-context: skip safe literal-template shapes.
        if (isSafeJinjaReturnExpr(expr))
            continue;
        sinks.push({ sinkLine: i + 1 });
    }
    return sinks;
}
/**
 * Sprint 68 — #183: Python `getattr(obj, taint)()` reflection invocation.
 *
 * Detects two shapes that arrive at an attribute look-up by tainted name
 * and then invoke the result as a callable:
 *
 *   1. DIRECT:  `... getattr(obj, name)(...) ...`        (single-line two-call)
 *   2. ALIASED: `fn = getattr(obj, name)` then later `fn(...)` (two-stmt)
 *
 * `name` must be in `taintedVars` (i.e. flowed from a known Python source).
 * 3-arg `getattr(obj, name, default)` is excluded — the default-value form
 * is the idiomatic Python "safe attribute read" pattern and almost always
 * indicates the caller treats the result as a value, not a callable.
 *
 * Sink placement:
 *   - DIRECT:  sink at the line containing both the `getattr` call and the
 *     trailing `(...)`. The engine's flow logic connects via the `name`
 *     argument on that call site.
 *   - ALIASED: sink at the BIND line (where `getattr(obj, name)` actually
 *     references `name` as a call argument). Required because the
 *     downstream invocation line (`fn()`) has zero args, and the engine's
 *     `flows.push` path keys off tainted call arguments, not callees. The
 *     aliased branch is still gated on detecting the subsequent invocation,
 *     so a bare `value = getattr(obj, name)` with no later call does NOT
 *     fire.
 */
function findPythonReflectionInvocationSinks(sourceCode, taintedVars) {
    if (taintedVars.size === 0)
        return [];
    const sinks = [];
    const lines = sourceCode.split('\n');
    // 2-arg only: reject `getattr(obj, name, default)`. The 2nd group MUST
    // be a bare identifier (so we can check membership in taintedVars).
    const directRe = /\bgetattr\s*\(\s*[^,()]+\s*,\s*([A-Za-z_][\w]*)\s*\)\s*\(/;
    // Aliased binding: `alias = getattr(obj, name)` with strictly 2 args.
    const bindRe = /^\s*([A-Za-z_][\w]*)\s*=\s*getattr\s*\(\s*[^,()]+\s*,\s*([A-Za-z_][\w]*)\s*\)\s*$/;
    const aliases = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.trimStart().startsWith('#'))
            continue;
        const dm = line.match(directRe);
        if (dm && taintedVars.has(dm[1])) {
            sinks.push({ sinkLine: i + 1, method: 'getattr' });
            continue;
        }
        const bm = line.match(bindRe);
        if (bm && taintedVars.has(bm[2])) {
            aliases.push({ name: bm[1], bindLine: i + 1 });
        }
    }
    if (aliases.length === 0)
        return sinks;
    // Second pass: for each alias, look for an invocation `<alias>(...)` on a
    // later line. If found, emit the sink at the BIND line (see header note).
    const firedBindLines = new Set();
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.trimStart().startsWith('#'))
            continue;
        const lineNum = i + 1;
        for (const a of aliases) {
            if (lineNum <= a.bindLine)
                continue;
            if (firedBindLines.has(a.bindLine))
                continue;
            // Plain invocation: `<alias>(...)`. Reject method-style `o.alias(...)`.
            const invokeRe = new RegExp(`(?<![\\w.])${a.name}\\s*\\(`);
            if (invokeRe.test(line)) {
                sinks.push({ sinkLine: a.bindLine, method: 'getattr' });
                firedBindLines.add(a.bindLine);
            }
        }
    }
    return sinks;
}
/**
 * cognium-dev#358 — the assignment RHS on this line, if it is provably built
 * from string literals alone. See `isProvablyLiteralExpression`.
 */
function isProvablyLiteralDomAssignment(line) {
    const eq = line.indexOf('=');
    if (eq < 0)
        return false;
    return isProvablyLiteralExpression(line.slice(eq + 1));
}
function findJavaScriptDOMSinks(sourceCode, language) {
    if (!['javascript', 'typescript'].includes(language))
        return [];
    const sinks = [];
    const lines = sourceCode.split('\n');
    for (let lineNum = 0; lineNum < lines.length; lineNum++) {
        const line = lines[lineNum];
        const lineNumber = lineNum + 1;
        for (const { pattern, type, cwe, severity } of JS_DOM_XSS_SINKS) {
            if (pattern.test(line)) {
                let method = 'innerHTML';
                if (line.includes('.outerHTML'))
                    method = 'outerHTML';
                else if (line.includes('document.write('))
                    method = 'document.write';
                else if (line.includes('document.writeln('))
                    method = 'document.writeln';
                else if (line.includes('.insertAdjacentHTML'))
                    method = 'insertAdjacentHTML';
                else if (line.includes('.src'))
                    method = 'src';
                else if (line.includes('.href'))
                    method = 'href';
                else if (line.includes('.cssText'))
                    method = 'cssText';
                else if (line.includes('style.textContent'))
                    method = 'textContent';
                // cognium-dev#358 — a DOM assignment whose RHS is provably literal
                // carries no attack surface. Assignment-shaped sinks only; the call
                // shapes below have their own argument guards.
                if (DOM_ASSIGNMENT_SINK_METHODS.has(method) &&
                    isProvablyLiteralDomAssignment(line)) {
                    continue;
                }
                // cognium-dev #239 C.4 — `document.write("static")` and
                // `document.writeln("static")` with a single string-literal
                // argument carry no user-input attack surface. Skip when the
                // argument is one bare quoted literal (no concatenation, no
                // template expressions).
                if (method === 'document.write' || method === 'document.writeln') {
                    const argMatch = line.match(/document\.write(?:ln)?\s*\(\s*([^)]*)\)/);
                    if (argMatch) {
                        const arg = argMatch[1].trim();
                        // Reject concatenation.
                        if (!arg.includes('+')) {
                            // Bare `"..."` or `'...'` with no interior quotes matching the wrapper,
                            // or `` `...` `` with no `${...}` interpolation.
                            const doubleQ = /^"(?:[^"\\]|\\.)*"$/;
                            const singleQ = /^'(?:[^'\\]|\\.)*'$/;
                            const backtick = /^`(?:[^`\\$]|\\.|\$(?!\{))*`$/;
                            if (doubleQ.test(arg) || singleQ.test(arg) || backtick.test(arg)) {
                                break;
                            }
                        }
                    }
                }
                const alreadyExists = sinks.some(s => s.line === lineNumber && s.cwe === cwe);
                if (!alreadyExists) {
                    sinks.push({ type, cwe, severity, line: lineNumber, location: line.trim().substring(0, 80), method });
                }
                break;
            }
        }
    }
    return sinks;
}
export function buildJavaScriptTaintedVars(sourceCode, language, seeds) {
    if (!['javascript', 'typescript'].includes(language))
        return new Map();
    const tainted = new Map(seeds ?? []);
    const lines = sourceCode.split('\n');
    const lookupTables = constLookupTables(sourceCode, language);
    // Seed with WebSocket `.on('message', cb)` callback-param names (#213
    // second slice). Same event allowlist as findJavaScriptCallbackParamSources.
    const CB_EVENT_RE = /\.on\s*\(\s*['"](?:message|text|binary)['"]\s*,\s*(?:async\s+)?(?:function\s*\*?\s*(?:\w+\s*)?\(\s*(\w+)|\(\s*(\w+)\s*(?:[,):]|$)|(\w+)\s*=>)/;
    for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(CB_EVENT_RE);
        if (!m)
            continue;
        const paramName = m[1] ?? m[2] ?? m[3];
        if (!paramName || paramName === 'err' || paramName === 'error')
            continue;
        tainted.set(paramName, i + 1);
    }
    // cognium-dev #1224 / #1381 — subscribe callback params (incl. `{ next: … }` observer).
    for (const { name, line } of collectJavaScriptSubscribeCallbackParams(sourceCode)) {
        if (!tainted.has(name))
            tainted.set(name, line);
    }
    seedJsCalleeParamsFromSubscribeForwarding(sourceCode, tainted);
    // cognium-dev#582 / #490: scan every assignment on the line; #1149: skip
    // matches inside string literals so `WHERE name = '…'` in SQL is not a bind.
    const assignmentRe = /(?:(?:var|let|const)\s+(\w+)\s*:\s*[^=;]+?\s*=(?![>=])|(?:(?:var|let|const)\s+)?(\w+)\s*=)\s*/g;
    function isInsideStringLiteral(line, index) {
        let inSingle = false;
        let inDouble = false;
        let inTemplate = false;
        let escape = false;
        for (let pos = 0; pos < index; pos++) {
            const c = line[pos];
            if (escape) {
                escape = false;
                continue;
            }
            if (c === '\\') {
                escape = true;
                continue;
            }
            if (!inDouble && !inTemplate && c === "'")
                inSingle = !inSingle;
            else if (!inSingle && !inTemplate && c === '"')
                inDouble = !inDouble;
            else if (!inSingle && !inDouble && c === '`')
                inTemplate = !inTemplate;
        }
        return inSingle || inDouble || inTemplate;
    }
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trimStart();
        if (trimmed.startsWith('//') || trimmed.startsWith('*'))
            continue;
        assignmentRe.lastIndex = 0;
        for (const assignmentMatch of line.matchAll(assignmentRe)) {
            const matchIndex = assignmentMatch.index ?? 0;
            if (isInsideStringLiteral(line, matchIndex))
                continue;
            const lhs = assignmentMatch[1] ?? assignmentMatch[2];
            if (!lhs)
                continue;
            if (['if', 'while', 'for', 'return', 'true', 'false', 'null', 'undefined', 'case'].includes(lhs)) {
                continue;
            }
            let rhs = line.slice(matchIndex + assignmentMatch[0].length).trim();
            // A template literal that opens here and closes on a later line
            // (`const html = \`` then `<p>${row.name}</p>` lines): read it whole.
            const continued = jsTemplateContinuation(lines, i, matchIndex + assignmentMatch[0].length);
            if (continued !== undefined)
                rhs = continued.trim();
            else {
                const semi = rhs.indexOf(';');
                if (semi >= 0)
                    rhs = rhs.slice(0, semi).trim();
            }
            if (isConstTableLookup(rhs, lookupTables))
                continue; // #667
            const isDirectSource = JS_TAINTED_PATTERNS.some((p) => p.pattern.test(rhs));
            const isTaintedPropagation = tainted.size > 0 && [...tainted.keys()].some((v) => new RegExp(`\\b${v}\\b`).test(rhs));
            if (isDirectSource || isTaintedPropagation)
                tainted.set(lhs, i + 1);
        }
    }
    return tainted;
}
/**
 * Rust let-binding alias expansion (cognium-dev #71).
 *
 * Given a seed set of already-tainted variable names (typed-extractor
 * parameters like `name: web::Path<String>`, plus method-call sources whose
 * `let <var> = req.match_info()...` binding was reverse-engineered in
 * `taint-matcher.ts`), iteratively propagate taint through `let X = ...`
 * and `X = ...` lines whose RHS references any already-tainted name.
 *
 * The fixpoint loop is bounded by the number of distinct let-bindings, so
 * it terminates in O(lines × tainted) worst case — fine for any realistic
 * Rust source file.
 */
export function buildRustTaintedVars(sourceCode, seedVars) {
    const derived = new Map();
    const knownTainted = new Set(seedVars);
    const lines = sourceCode.split('\n');
    let changed = true;
    while (changed) {
        changed = false;
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const trimmed = line.trimStart();
            if (trimmed.startsWith('//'))
                continue;
            // Prefer let-binding match. Falls back to bare assignment.
            const letMatch = line.match(/^\s*let\s+(?:mut\s+)?([A-Za-z_]\w*)\s*(?::\s*[^=]+)?=\s*(.+?)(?:;|$)/);
            const assignMatch = !letMatch
                ? line.match(/^\s*([A-Za-z_]\w*)\s*=\s*(.+?)(?:;|$)/)
                : null;
            const m = letMatch ?? assignMatch;
            if (!m)
                continue;
            const lhs = m[1];
            const rhs = m[2];
            // Skip Rust keywords that can appear in LHS-like positions of the regex.
            if (lhs === 'if' || lhs === 'while' || lhs === 'for' || lhs === 'match' || lhs === 'return')
                continue;
            if (knownTainted.has(lhs))
                continue;
            const ref = [...knownTainted].some(v => new RegExp(`\\b${v}\\b`).test(rhs));
            if (ref) {
                derived.set(lhs, i + 1);
                knownTainted.add(lhs);
                changed = true;
            }
        }
    }
    return derived;
}
/**
 * Join an assignment / declaration whose call argument list wraps over several
 * lines into one line (`label = String.format("%s.tar",\n    picked);`), or null
 * when line `i` does not start such a statement. The statement must start with
 * `[Type] name =`, leave a parenthesis open on its first line, and close it and
 * end in `;` within a few lines, with no `{`, `}`, lambda arrow or second `;`
 * on the way (a lambda, anonymous class, switch expression or block is not a
 * plain wrapped value).
 */
/** `code(); // note` → `code();` — a `//` inside a string or char literal is kept. */
function stripJavaTrailingLineComment(line) {
    let quote = null;
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (quote) {
            if (c === '\\')
                i++;
            else if (c === quote)
                quote = null;
        }
        else if (c === '"' || c === "'") {
            quote = c;
        }
        else if (c === '/' && line[i + 1] === '/') {
            return line.slice(0, i).trimEnd();
        }
    }
    return line;
}
/** Identifiers at code positions in a Java expression (string and char literal bodies dropped). */
function javaExpressionIdents(expr) {
    const code = expr.replace(/"(?:[^"\\]|\\.)*"/g, ' ').replace(/'(?:[^'\\]|\\.)'/g, ' ');
    return code.match(/[\p{L}\p{N}_]+/gu) ?? [];
}
/**
 * `buildJavaTaintedVars` slot tracking (cognium-dev#913/#914/#916/#917). Records
 * `list.add(x)` / `list.remove(<int>)` / `map.put("<key>", x)` into the slot
 * tables and returns true for those statements. An `int` constant declaration
 * is recorded for ternary folding but returns false, so the line is still read
 * as an assignment.
 */
function recordJavaSlotStatement(line, listElems, mapSlots, intConsts) {
    const t = line.trimEnd().replace(/;\s*\/\/[^"]*$/, ';');
    const intDecl = /^\s*(?:final\s+)?(?:int|long|short|byte)\s+([A-Za-z_]\w*)\s*=\s*([^;]+);\s*$/.exec(t);
    if (intDecl) {
        const v = evaluatePythonConstExpression(intDecl[2].trim(), intConsts);
        if (typeof v === 'number')
            intConsts.set(intDecl[1], v);
        else
            intConsts.delete(intDecl[1]);
        return false;
    }
    const add = /^\s*([A-Za-z_]\w*)\.add\s*\(\s*([A-Za-z_]\w*|"(?:[^"\\]|\\.)*")\s*\)\s*;\s*$/.exec(t);
    if (add) {
        const elems = listElems.get(add[1]) ?? [];
        elems.push(add[2].startsWith('"') ? null : add[2]);
        listElems.set(add[1], elems);
        return true;
    }
    const remove = /^\s*([A-Za-z_]\w*)\.remove\s*\(\s*(\d+)\s*\)\s*;\s*$/.exec(t);
    if (remove && listElems.has(remove[1])) {
        const elems = listElems.get(remove[1]);
        const idx = Number(remove[2]);
        if (idx < elems.length)
            elems.splice(idx, 1);
        else
            listElems.delete(remove[1]); // an index we did not see added: stop trusting the slots
        return true;
    }
    const put = /^\s*([A-Za-z_]\w*)\.put\s*\(\s*"((?:[^"\\]|\\.)*)"\s*,\s*(.+?)\s*\)\s*;\s*$/.exec(t);
    if (put) {
        const keys = mapSlots.get(put[1]) ?? new Map();
        keys.set(put[2], javaExpressionIdents(put[3]));
        mapSlots.set(put[1], keys);
        return true;
    }
    // Any other use of a tracked collection that is not a plain read (passed to a
    // call, `addAll`, `set`, `clear`, a non-literal `put`, re-declared …) may change
    // its contents in a way the tables do not model: stop trusting its slots.
    for (const table of [listElems, mapSlots]) {
        for (const name of [...table.keys()]) {
            const mention = new RegExp(`(?<![\\w.])${name}(?!\\w)`);
            if (!mention.test(t))
                continue;
            const reads = new RegExp(`(?<![\\w.])${name}\\.(?:get|size|isEmpty|contains\\w*)\\s*\\(`, 'g');
            if (mention.test(t.replace(reads, ' ')))
                table.delete(name);
        }
    }
    return false;
}
/**
 * The identifiers a `list.get(<int>)` / `map.get("<key>")` read (optionally
 * cast) can carry, from the slot tables; `undefined` when the RHS is not such a
 * read or the slots are unknown, so the caller falls back to whole-RHS matching.
 */
function javaSlotRead(rhs, listElems, mapSlots) {
    const m = /^(?:\(\s*[A-Za-z_][\w.<>]*\s*\)\s*)?([A-Za-z_]\w*)\.get\s*\(\s*(\d+|"(?:[^"\\]|\\.)*")\s*\)$/.exec(rhs.trim());
    if (!m)
        return undefined;
    const [, recv, arg] = m;
    if (arg.startsWith('"')) {
        const keys = mapSlots.get(recv);
        if (!keys)
            return undefined;
        return keys.get(arg.slice(1, -1)) ?? [];
    }
    const elems = listElems.get(recv);
    if (!elems)
        return undefined;
    const idx = Number(arg);
    if (idx >= elems.length)
        return undefined;
    const slot = elems[idx];
    return slot === null ? [] : [slot];
}
function joinWrappedJavaStatement(lines, i) {
    const strip = (l) => l.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)'/g, '""').replace(/\/\/.*$/, '');
    const first = strip(lines[i]);
    if (!/^\s*(?:(?:final\s+)?[A-Za-z_][\w.]*(?:\s*<[^>]*>)?(?:\s*\[\s*\])*\s+)?[A-Za-z_]\w*\s*=(?!=)/.test(first))
        return null;
    if (/[;{}]|->/.test(first))
        return null;
    const depthOf = (t) => (t.match(/\(/g)?.length ?? 0) - (t.match(/\)/g)?.length ?? 0);
    let depth = depthOf(first);
    if (depth <= 0)
        return null;
    let text = lines[i].replace(/\/\/.*$/, '');
    for (let j = i + 1; j < lines.length && j <= i + 12; j++) {
        const next = strip(lines[j]);
        if (/[{}]|->/.test(next))
            return null;
        const semi = next.indexOf(';');
        if (semi >= 0 && next.slice(semi + 1).trim() !== '')
            return null;
        depth += depthOf(next);
        if (depth < 0)
            return null;
        text += ' ' + lines[j].replace(/\/\/.*$/, '').trim();
        if (semi >= 0)
            return depth === 0 && text.trimEnd().endsWith(';') ? text : null;
    }
    return null;
}
/**
 * cognium-dev #220 — Java derived-taint expansion.
 *
 * Mirrors {@link buildRustTaintedVars} for Java: given a seed set of
 * already-tainted variable names (real source variables), scan the file
 * for `[Type] lhs = rhs;` declarations and `lhs = rhs;` assignments and
 * propagate taint whenever the RHS references a known tainted name via a
 * word-boundary match. Iterates to a fixpoint to handle multi-hop chains.
 *
 * The primary motivation is Java's array-form `Runtime.exec(String[])`
 * shape:
 *   String cmd = "echo " + arg;
 *   Runtime.getRuntime().exec(new String[]{"/bin/sh", "-c", cmd});
 * where the variable-scan flow detector would otherwise miss `cmd` since
 * only `arg` is in the source's `variable` field. The alias map is
 * consumed by `detectExpressionScanFlows` in `taint-propagation-pass.ts`
 * to synthesize a virtual source for each derived var.
 */
/** Reference-RHS alias in heap-field stores (no regex — regex-lint budget). */
function isSimpleJavaLocalIdent(name) {
    if (!name)
        return false;
    const first = name.charCodeAt(0);
    if (!((first >= 65 && first <= 90) ||
        (first >= 97 && first <= 122) ||
        first === 95)) {
        return false;
    }
    for (let i = 1; i < name.length; i++) {
        const ch = name.charCodeAt(i);
        if (!((ch >= 48 && ch <= 57) ||
            (ch >= 65 && ch <= 90) ||
            (ch >= 97 && ch <= 122) ||
            ch === 95)) {
            return false;
        }
    }
    return true;
}
export function buildJavaTaintedVars(sourceCode, seedVars, deadBranchLines, 
/**
 * `trackSlots` (cognium-dev#913/#914/#916/#917): follow which element of a list
 * and which literal key of a map holds taint, and pick the branch of a ternary
 * whose condition folds to a constant int comparison. Only the helper-return
 * gate in InterproceduralPass asks for it; every other caller keeps the
 * whole-collection behaviour.
 */
options) {
    const derived = new Map();
    const knownTainted = new Set(seedVars);
    const trackSlots = options?.trackSlots === true;
    // Read `x = list.get(0); // note` as the statement it is: the assignment
    // patterns below are anchored at `;`. Every mode strips, not only slot mode
    // (#1105): a trailing comment hid the list read in OWASP BenchmarkTest00575.
    // Precision for safe slots (`get(1)` after `remove(0)`) still comes from
    // const-prop's list model, which vetoes the derived alias downstream.
    const lines = sourceCode.split('\n').map(stripJavaTrailingLineComment);
    const dead = deadBranchLines ?? new Set();
    /** list var → element slots: the added identifier, or `null` for a literal. */
    const listElems = new Map();
    /** map var → literal key → the identifiers its stored value mentions. */
    const mapSlots = new Map();
    /** int locals with a constant value, for folding a ternary condition. */
    const intConsts = new Map();
    // Declaration:  [modifiers] Type[<...>] [ ] lhs = rhs;
    // Simple assignment: lhs = rhs;
    // The declaration form is tried first because a Type token in front
    // would otherwise be matched by the assignment regex as an identifier.
    //
    // Kept intentionally conservative:
    //   - single-line RHS only (terminated by `;`)
    //   - no `?:` / `??` fixup — a word-boundary hit anywhere on the RHS
    //     is treated as taint (matches Rust behavior)
    //   - no multi-declaration syntax (`String a, b = x;`) — rare in
    //     tainted contexts and the following-scan will still see the
    //     original var directly.
    const declRe = /^\s*(?:public|private|protected|static|final|volatile|transient|\s)*\s*(?:[A-Za-z_][\w.]*(?:\s*<[^>]*>)?(?:\s*\[\s*\])*)\s+([A-Za-z_]\w*)\s*=\s*(.+?);\s*$/;
    const assignRe = /^\s*([A-Za-z_]\w*)\s*=\s*(.+?);\s*$/;
    const thisFieldAssignRe = /^\s*this\.([A-Za-z_]\w*)\s*=\s*(.+?);\s*$/;
    const beanSetterCallRe = /\bset([A-Z]\w*)\s*\((.*)\)\s*;?\s*$/;
    const JAVA_KEYWORDS = new Set([
        'if', 'else', 'while', 'for', 'do', 'switch', 'case', 'return',
        'throw', 'try', 'catch', 'finally', 'new', 'this', 'super',
        'break', 'continue', 'default', 'class', 'interface', 'enum',
    ]);
    // Attribute-path seeds (e.g. `this.name`) are matched as a whole by a
    // word-boundary regex but are not single identifier tokens, so the fast
    // token-membership check below cannot find them. Precompile their boundary
    // regexes once (derived vars are always simple identifiers, so the complex
    // set never grows) and OR them into the reference test (cognium-ai#305; the
    // #104/#78 OOP object-flow cases regressed without this).
    const complexTaintedRes = [];
    for (const v of knownTainted) {
        if (!/^[\p{L}\p{N}_]+$/u.test(v)) {
            const esc = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            complexTaintedRes.push(new RegExp(`(?<![\\p{L}\\p{N}_])${esc}(?![\\p{L}\\p{N}_])`, 'u'));
        }
    }
    /** cognium-dev#1198 — `head.next = next` reference alias for heap field reads. */
    const localRefAlias = new Map();
    const markQualifiedFieldTainted = (qualified, lineNo) => {
        if (knownTainted.has(qualified))
            return;
        derived.set(qualified, lineNo);
        knownTainted.add(qualified);
        if (!/^[\p{L}\p{N}_]+$/u.test(qualified)) {
            const esc = qualified.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            complexTaintedRes.push(new RegExp(`(?<![\\p{L}\\p{N}_])${esc}(?![\\p{L}\\p{N}_])`, 'u'));
        }
        changed = true;
        const dot = qualified.lastIndexOf('.');
        if (dot <= 0)
            return;
        const recv = qualified.slice(0, dot);
        const field = qualified.slice(dot + 1);
        for (const [aliasPath, targetLocal] of localRefAlias) {
            if (targetLocal !== recv)
                continue;
            markQualifiedFieldTainted(`${aliasPath}.${field}`, lineNo);
        }
    };
    let changed = true;
    let guard = 0;
    while (changed && guard < lines.length + 2) {
        changed = false;
        guard++;
        // Slot state is rebuilt on every pass: it describes the code top to bottom,
        // while `knownTainted` only grows.
        listElems.clear();
        mapSlots.clear();
        intConsts.clear();
        for (let i = 0; i < lines.length; i++) {
            if (deadBranchLines !== undefined && dead.has(i))
                continue;
            const line = lines[i];
            const trimmed = line.trimStart();
            if (trimmed.startsWith('//') || trimmed.startsWith('*'))
                continue;
            if (trackSlots && recordJavaSlotStatement(line, listElems, mapSlots, intConsts)) {
                // `list.add(x)` still taints the list as a whole, as below.
                const add = /^\s*([A-Za-z_]\w*)\.add\s*\(\s*([A-Za-z_]\w*)\s*\)\s*;/.exec(line);
                if (add && knownTainted.has(add[2]) && !knownTainted.has(add[1])) {
                    derived.set(add[1], i + 1);
                    knownTainted.add(add[1]);
                    changed = true;
                }
                continue;
            }
            // cognium-dev#476: non-assignment statements (must run before the #753
            // wrap-join early-continue, which would skip them).
            const arrayCopyRe = /\bSystem\.arraycopy\s*\(\s*([A-Za-z_]\w*)\s*,\s*[^,]+\s*,\s*([A-Za-z_]\w*)\s*,/;
            const acMatch = arrayCopyRe.exec(line);
            if (acMatch) {
                const srcArr = acMatch[1];
                const dstArr = acMatch[2];
                if (knownTainted.has(srcArr) && !knownTainted.has(dstArr)) {
                    derived.set(dstArr, i + 1);
                    knownTainted.add(dstArr);
                    changed = true;
                }
                continue;
            }
            const listAddRe = /^\s*([A-Za-z_]\w*)\.add\s*\(\s*([A-Za-z_]\w*)\s*\)\s*;?\s*$/;
            const addMatch = listAddRe.exec(line.trimEnd());
            if (addMatch) {
                const listVar = addMatch[1];
                const elem = addMatch[2];
                if (knownTainted.has(elem) && !knownTainted.has(listVar)) {
                    derived.set(listVar, i + 1);
                    knownTainted.add(listVar);
                    changed = true;
                }
                continue;
            }
            const thisFieldListAddRe = /^\s*this\.([A-Za-z_]\w*)\.add\s*\(/;
            const thisListAdd = thisFieldListAddRe.exec(line);
            if (thisListAdd) {
                const field = thisListAdd[1];
                const argMatch = /this\.\w+\.add\s*\(\s*([^)]+)\)/.exec(line);
                if (argMatch) {
                    const argCode = argMatch[1]
                        .replace(/@?"(?:[^"\\]|\\.)*"/g, ' ')
                        .replace(/'(?:[^'\\]|\\.)'/g, ' ');
                    const idents = argCode.match(/[\p{L}\p{N}_]+/gu);
                    const ref = (idents !== null && idents.some(t => knownTainted.has(t))) ||
                        (complexTaintedRes.length > 0 && complexTaintedRes.some(re => re.test(argCode)));
                    if (ref) {
                        const aliases = [field, `this.${field}`];
                        for (const name of aliases) {
                            if (!knownTainted.has(name)) {
                                derived.set(name, i + 1);
                                knownTainted.add(name);
                                changed = true;
                            }
                        }
                    }
                }
                continue;
            }
            const addAllRe = /^\s*([A-Za-z_]\w*)\.addAll\s*\(\s*([A-Za-z_]\w*)\s*\)\s*;?\s*$/;
            const addAllMatch = addAllRe.exec(line.trimEnd());
            if (addAllMatch && knownTainted.has(addAllMatch[2]) && !knownTainted.has(addAllMatch[1])) {
                derived.set(addAllMatch[1], i + 1);
                knownTainted.add(addAllMatch[1]);
                changed = true;
                continue;
            }
            let statement = line;
            let declMatch = declRe.exec(statement);
            let assignMatch = !declMatch ? assignRe.exec(statement) : null;
            if (!declMatch && !assignMatch) {
                // cognium-dev#753: `label = String.format("%s.tar",\n  picked);` — a
                // statement whose call argument list wraps over several lines reads like
                // the same statement on one line.
                const joined = joinWrappedJavaStatement(lines, i);
                if (joined !== null) {
                    statement = joined;
                    declMatch = declRe.exec(statement);
                    assignMatch = !declMatch ? assignRe.exec(statement) : null;
                }
            }
            const thisFieldMatch = thisFieldAssignRe.exec(statement.trim());
            if (thisFieldMatch) {
                const fieldName = thisFieldMatch[1];
                const rhs = thisFieldMatch[2];
                const rhsCode = rhs
                    .replace(/\$@?"(?:[^"\\]|\\.)*"/g, lit => ' ' + [...lit.matchAll(/\{([^}]*)\}/g)].map(x => x[1]).join(' ') + ' ')
                    .replace(/@?"(?:[^"\\]|\\.)*"/g, ' ')
                    .replace(/'(?:[^'\\]|\\.)'/g, ' ');
                const rhsIdents = rhsCode.match(/[\p{L}\p{N}_]+/gu);
                const ref = (rhsIdents !== null && rhsIdents.some(t => knownTainted.has(t))) ||
                    (complexTaintedRes.length > 0 && complexTaintedRes.some(re => re.test(rhsCode)));
                if (ref) {
                    const thisField = `this.${fieldName}`;
                    if (!knownTainted.has(thisField)) {
                        derived.set(thisField, i + 1);
                        knownTainted.add(thisField);
                        changed = true;
                    }
                    if (!knownTainted.has(fieldName)) {
                        derived.set(fieldName, i + 1);
                        knownTainted.add(fieldName);
                        changed = true;
                    }
                }
                continue;
            }
            const setterCall = beanSetterCallRe.exec(statement);
            if (setterCall) {
                const fieldName = setterCall[1].charAt(0).toLowerCase() + setterCall[1].slice(1);
                const arg = setterCall[2];
                const rhsCode = arg
                    .replace(/\$@?"(?:[^"\\]|\\.)*"/g, lit => ' ' + [...lit.matchAll(/\{([^}]*)\}/g)].map(x => x[1]).join(' ') + ' ')
                    .replace(/@?"(?:[^"\\]|\\.)*"/g, ' ')
                    .replace(/'(?:[^'\\]|\\.)'/g, ' ');
                const rhsIdents = rhsCode.match(/[\p{L}\p{N}_]+/gu);
                const ref = (rhsIdents !== null && rhsIdents.some(t => knownTainted.has(t))) ||
                    (complexTaintedRes.length > 0 && complexTaintedRes.some(re => re.test(rhsCode)));
                if (ref) {
                    const thisField = `this.${fieldName}`;
                    if (!knownTainted.has(thisField)) {
                        derived.set(thisField, i + 1);
                        knownTainted.add(thisField);
                        changed = true;
                    }
                    if (!knownTainted.has(fieldName)) {
                        derived.set(fieldName, i + 1);
                        knownTainted.add(fieldName);
                        changed = true;
                    }
                }
                continue;
            }
            const localFieldMatch = JAVA_LOCAL_FIELD_ASSIGN_LINE_RE.exec(statement.trim());
            if (localFieldMatch) {
                const recv = localFieldMatch[1];
                const field = localFieldMatch[2];
                const rhs = localFieldMatch[3];
                const qualified = `${recv}.${field}`;
                const rhsTrim = rhs.trim();
                if (isSimpleJavaLocalIdent(rhsTrim) &&
                    !JAVA_KEYWORDS.has(rhsTrim)) {
                    localRefAlias.set(qualified, rhsTrim);
                }
                const rhsCode = rhs
                    .replace(/\$@?"(?:[^"\\]|\\.)*"/g, lit => ' ' + [...lit.matchAll(/\{([^}]*)\}/g)].map(x => x[1]).join(' ') + ' ')
                    .replace(/@?"(?:[^"\\]|\\.)*"/g, ' ')
                    .replace(/'(?:[^'\\]|\\.)'/g, ' ');
                const rhsIdents = rhsCode.match(/[\p{L}\p{N}_]+/gu);
                const ref = (rhsIdents !== null && rhsIdents.some(t => knownTainted.has(t))) ||
                    (complexTaintedRes.length > 0 && complexTaintedRes.some(re => re.test(rhsCode)));
                if (ref) {
                    markQualifiedFieldTainted(qualified, i + 1);
                }
                continue;
            }
            const m = declMatch ?? assignMatch;
            if (!m)
                continue;
            const lhs = m[1];
            let rhs = m[2];
            if (JAVA_KEYWORDS.has(lhs))
                continue;
            if (knownTainted.has(lhs))
                continue;
            if (trackSlots) {
                const slot = javaSlotRead(rhs, listElems, mapSlots);
                if (slot !== undefined) {
                    if (slot.some(t => knownTainted.has(t))) {
                        derived.set(lhs, i + 1);
                        knownTainted.add(lhs);
                        changed = true;
                    }
                    continue;
                }
                const tern = /^([^?]+?)\s*\?\s*([^:]+?)\s*:\s*(.+)$/.exec(rhs.trim());
                if (tern) {
                    const decided = evaluatePythonConstExpression(tern[1].trim().replace(/^\((.*)\)$/, '$1'), intConsts);
                    if (decided === true)
                        rhs = tern[2];
                    else if (decided === false)
                        rhs = tern[3];
                }
            }
            // Reduce the RHS to code positions before matching a tainted var name:
            // keep `$"…{expr}"` interpolation contents, drop plain / verbatim string
            // literal bodies and char literals. Otherwise a tainted var NAME that
            // appears only *inside* a string literal — e.g. `n` in
            // `new SqlCommand("… WHERE n=@n")` (a parameterized/safe query) — would
            // spuriously taint the LHS (cognium-ai#326 C). Mirrors the #271 object-carry.
            const rhsCode = rhs
                .replace(/\$@?"(?:[^"\\]|\\.)*"/g, (lit) => ' ' + [...lit.matchAll(/\{([^}]*)\}/g)].map(x => x[1]).join(' ') + ' ')
                .replace(/@?"(?:[^"\\]|\\.)*"/g, ' ')
                .replace(/'(?:[^'\\]|\\.)'/g, ' ');
            // A tainted var `v` "references" the RHS iff it occurs as a maximal
            // identifier token (Unicode word-boundary match). Tokenizing the RHS once
            // and testing Set membership is equivalent to — and avoids compiling one
            // fresh boundary regex per known-tainted var per line, which was O(n²) in
            // file size on large files with many derived vars (cognium-ai#305).
            const rhsIdents = rhsCode.match(/[\p{L}\p{N}_]+/gu);
            const ref = (rhsIdents !== null && rhsIdents.some(t => knownTainted.has(t))) ||
                (complexTaintedRes.length > 0 && complexTaintedRes.some(re => re.test(rhsCode)));
            if (ref) {
                derived.set(lhs, i + 1);
                knownTainted.add(lhs);
                changed = true;
            }
        }
    }
    return derived;
}
// ---------------------------------------------------------------------------
// Bash/Shell taint sources
// ---------------------------------------------------------------------------
/** Positional parameter names that are always external input. */
const BASH_POSITIONAL_PARAMS = new Set(['1', '2', '3', '4', '5', '6', '7', '8', '9', '@', '*']);
/** Common untrusted environment variable name patterns. */
const BASH_UNTRUSTED_ENV_PATTERNS = [
    /^USER_INPUT$/i,
    /^QUERY_STRING$/i,
    /^REQUEST_/i,
    /^HTTP_/i,
    /^REMOTE_/i,
    /^CONTENT_TYPE$/i,
    /^CONTENT_LENGTH$/i,
    /^PATH_INFO$/i,
    /^SCRIPT_NAME$/i,
    /^SERVER_NAME$/i,
    // Sprint 57 #198: RPC/CMD/EXEC/EVAL/SHELL-class env vars seen in recent
    // CVE intake (CVE-2025-67038 HTTP RPC pattern and similar). These names
    // are conventionally used to pass attacker-controlled payloads into
    // shell handlers via HTTP-to-CGI bridges.
    /^RPC_/i,
    /^XMLRPC/i,
    /^JSONRPC/i,
    /^CMD_/i,
    /^EXEC_/i,
    /^EVAL_/i,
    /^SHELL_/i,
];
/** Commands whose output should be treated as tainted network data. */
const BASH_NETWORK_COMMANDS = new Set(['curl', 'wget', 'nc', 'ncat']);
/** Commands whose output should be treated as tainted file data. */
const BASH_FILE_COMMANDS = new Set(['cat', 'head', 'tail', 'less', 'more', 'awk', 'sed', 'cut', 'grep']);
/**
 * Find Bash taint sources: positional params, command substitution from
 * network/file, and known untrusted environment variables.
 */
function findBashTaintSources(sourceCode, dfg) {
    const sources = [];
    const lines = sourceCode.split('\n');
    const definedVars = new Set(dfg.defs.filter(d => d.kind === 'local').map(d => d.variable));
    // Issue #73: track brace depth so that `$1`-`$9` / `$@` / `$*` inside a
    // function body are NOT flagged as script-CLI-arg sources — they're the
    // function's own parameters, populated by the caller. Only the outermost
    // scope (depth === 0) takes positional parameters from the script CLI.
    //
    // Function-declaration syntax recognised:
    //   `name() {`        — POSIX form
    //   `function name {` — Bash form (with or without parens)
    //   `function name() {`
    // The opening `{` may be on the next line; we treat any `{` on a line that
    // also contains a function header as the start of the body. Brace counting
    // is intentionally simple — it won't perfectly handle strings/heredocs
    // containing literal braces, but is sufficient for the common case and
    // matches how tree-sitter-bash defines `function_definition` scopes.
    const fnHeaderRe = /^\s*(?:function\s+)?[A-Za-z_][\w-]*\s*\(\s*\)\s*\{?\s*$|^\s*function\s+[A-Za-z_][\w-]*\s*\{?\s*$/;
    let braceDepth = 0;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        const lineNumber = i + 1;
        if (trimmed.startsWith('#'))
            continue;
        const insideFunction = braceDepth > 0;
        // 1. Positional parameters: $1-$9, $@, $*
        //    Suppressed inside function bodies (#73 part 1).
        if (!insideFunction) {
            const positionalRe = /\$([1-9@*])|\$\{([1-9@*])\}/g;
            // A one-line definition `name() { …; }` keeps its body on the header
            // line: only text before the opening brace is at the top level.
            const header = /^\s*(?:function\s+)?[A-Za-z_][\w-]*\s*(?:\(\s*\))?\s*\{/.exec(line);
            const isFnHeader = header !== null && (/\(\s*\)/.test(header[0]) || /^\s*function\s/.test(header[0]));
            // `$1` inside single quotes is literal text (an awk or sed program), not
            // a positional parameter.
            const topLevelText = (isFnHeader ? line.slice(0, header[0].length) : line).replace(/'[^']*'/g, "''");
            let m;
            while ((m = positionalRe.exec(topLevelText)) !== null) {
                const param = m[1] ?? m[2];
                const alreadyExists = sources.some(s => s.line === lineNumber && s.variable === param);
                if (!alreadyExists) {
                    sources.push({
                        type: 'io_input',
                        location: `positional parameter $${param}`,
                        severity: 'high',
                        line: lineNumber,
                        confidence: 1.0,
                        variable: param,
                    });
                }
            }
        }
        // Update brace depth AFTER scanning the line, so positional params on
        // the function-header line itself (rare; usually empty) still count as
        // top-level. The `{` opens the body for subsequent lines.
        if (fnHeaderRe.test(line) || /^\s*[A-Za-z_][\w-]*\s*\(\s*\)\s*\{/.test(line)) {
            // Function header (with or without inline `{`).
            const openBracesOnLine = (line.match(/\{/g) ?? []).length;
            const closeBracesOnLine = (line.match(/\}/g) ?? []).length;
            braceDepth += openBracesOnLine - closeBracesOnLine;
        }
        else {
            // Non-header line — only count braces if we're already inside a
            // function (cheap heuristic to avoid mis-counting braces in
            // command-group / subshell constructs at top level).
            if (braceDepth > 0) {
                const openBracesOnLine = (line.match(/\{/g) ?? []).length;
                const closeBracesOnLine = (line.match(/\}/g) ?? []).length;
                braceDepth += openBracesOnLine - closeBracesOnLine;
                if (braceDepth < 0)
                    braceDepth = 0;
            }
        }
        // 2. Command substitution from network: VAR=$(curl ...) or VAR=`curl ...`
        const cmdSubAssign = trimmed.match(/^(\w+)=\$\((\w+)\s/);
        const cmdSubBacktick = trimmed.match(/^(\w+)=`(\w+)\s/);
        const csMatch = cmdSubAssign ?? cmdSubBacktick;
        if (csMatch) {
            const [, varName, cmd] = csMatch;
            if (BASH_NETWORK_COMMANDS.has(cmd)) {
                sources.push({
                    type: 'network_input',
                    location: `${varName}=$(${cmd} ...) — network command output`,
                    severity: 'high',
                    line: lineNumber,
                    confidence: 0.9,
                    variable: varName,
                });
            }
            else if (BASH_FILE_COMMANDS.has(cmd)) {
                sources.push({
                    type: 'file_input',
                    location: `${varName}=$(${cmd} ...) — file command output`,
                    severity: 'medium',
                    line: lineNumber,
                    confidence: 0.7,
                    variable: varName,
                });
            }
        }
        // 2b. `read` builtin — stdin sources (cognium-dev #213 third slice).
        //
        //   read x                 → $x is tainted (stdin)
        //   read -r x              → $x is tainted (raw mode)
        //   read -p "prompt" x     → $x is tainted (prompted read)
        //   read x y z             → $x, $y, $z are all tainted
        //   read                   → $REPLY is tainted
        //   read -a arr            → $arr array tainted
        //   mapfile -t arr / readarray arr → $arr array tainted
        //   getopts "abc" flag     → $flag is tainted, and $OPTARG carries values
        //
        // All are stdin/CLI-driven and untrusted the moment they land. Treat
        // as `io_input` (same bucket as positional params for reach-map).
        // Exclude `read()` function definitions and anything containing `(`
        // to avoid firing on `read() {` / `read () {` etc.
        const readMatch = /^read\s*\(/.test(trimmed) ? null : trimmed.match(/^read\b([^#(]*)$/);
        if (readMatch) {
            const argStr = readMatch[1].trim();
            // Strip trailing redirect (`read x < file` — the file case is still stdin-shaped)
            const noRedirect = argStr.replace(/\s*<[^<].*$/, '').trim();
            // Extract identifier operands (skip -flags and their string args).
            const tokens = noRedirect.split(/\s+/);
            const varNames = [];
            for (let ti = 0; ti < tokens.length; ti++) {
                const tok = tokens[ti];
                if (!tok)
                    continue;
                if (tok.startsWith('-')) {
                    // Flags that take an argument consume the next token
                    // (a=array-name, n/N=nchars, p=prompt, t=timeout, i=text,
                    // d=delim, u=fd). `-r` / `-s` / `-e` take no argument.
                    if (/^-[antpidu]$|^-N$/.test(tok))
                        ti++;
                    continue;
                }
                if (/^[A-Za-z_][\w]*$/.test(tok))
                    varNames.push(tok);
            }
            // No explicit vars → $REPLY holds the line.
            if (varNames.length === 0)
                varNames.push('REPLY');
            for (const v of varNames) {
                const already = sources.some(s => s.line === lineNumber && s.variable === v);
                if (already)
                    continue;
                sources.push({
                    type: 'io_input',
                    location: `read → $${v} (stdin)`,
                    severity: 'high',
                    line: lineNumber,
                    confidence: 0.9,
                    variable: v,
                });
            }
        }
        // mapfile / readarray → whole array from stdin
        const mapfileMatch = /^(?:mapfile|readarray)\s*\(/.test(trimmed)
            ? null
            : trimmed.match(/^(?:mapfile|readarray)\b([^#(]*)$/);
        if (mapfileMatch) {
            const argStr = mapfileMatch[1].trim();
            const tokens = argStr.split(/\s+/);
            const varNames = [];
            for (let ti = 0; ti < tokens.length; ti++) {
                const tok = tokens[ti];
                if (!tok)
                    continue;
                if (tok.startsWith('-')) {
                    // Arg-taking flags: c=chunk, C=callback, n=max, O=origin,
                    // s=skip, u=fd, d=delim. `-t` takes no argument.
                    if (/^-[cCnOsud]$/.test(tok))
                        ti++;
                    continue;
                }
                if (/^[A-Za-z_][\w]*$/.test(tok))
                    varNames.push(tok);
            }
            if (varNames.length === 0)
                varNames.push('MAPFILE');
            for (const v of varNames) {
                const already = sources.some(s => s.line === lineNumber && s.variable === v);
                if (already)
                    continue;
                sources.push({
                    type: 'io_input',
                    location: `mapfile → $${v} (stdin array)`,
                    severity: 'high',
                    line: lineNumber,
                    confidence: 0.9,
                    variable: v,
                });
            }
        }
        // getopts option-parsing loop: `while getopts "abc" flag; do ...`
        //   → $flag holds the current option letter (attacker-chosen CLI arg)
        //   → $OPTARG holds the option's value on `:` flags
        const getoptsMatch = trimmed.match(/\bgetopts\s+["'][^"']+["']\s+(\w+)/);
        if (getoptsMatch) {
            const flagVar = getoptsMatch[1];
            for (const v of [flagVar, 'OPTARG']) {
                const already = sources.some(s => s.line === lineNumber && s.variable === v);
                if (already)
                    continue;
                sources.push({
                    type: 'io_input',
                    location: `getopts → $${v} (CLI arg)`,
                    severity: 'high',
                    line: lineNumber,
                    confidence: 0.9,
                    variable: v,
                });
            }
        }
        // 3. Environment variables: $VAR where VAR was never assigned in the script
        //    and matches known untrusted env patterns. The braced form allows a
        //    parameter-expansion operator after the name — `${QUERY_STRING#*=}`
        //    (prefix strip, the classic CGI idiom), `${VAR:-default}`, `${VAR%.txt}`
        //    — so the operator no longer hides an untrusted read (cognium-dev#213).
        const envRe = /\$([A-Z][A-Z0-9_]{2,})|\$\{([A-Z][A-Z0-9_]{2,})(?:[:#%/^,@!*+?=-][^}]*)?\}/g;
        let em;
        while ((em = envRe.exec(line)) !== null) {
            const envVar = em[1] ?? em[2];
            // Only flag if not defined in the script and matches untrusted patterns
            if (!definedVars.has(envVar) && BASH_UNTRUSTED_ENV_PATTERNS.some(p => p.test(envVar))) {
                const alreadyExists = sources.some(s => s.line === lineNumber && s.variable === envVar);
                if (!alreadyExists) {
                    sources.push({
                        type: 'env_input',
                        location: `environment variable $${envVar}`,
                        severity: 'medium',
                        line: lineNumber,
                        confidence: 0.8,
                        variable: envVar,
                    });
                }
            }
        }
    }
    return sources;
}
// ---------------------------------------------------------------------------
// Bash/Shell pattern-based findings
// ---------------------------------------------------------------------------
const BASH_CREDENTIAL_PATTERN = /^(.*?)(password|passwd|secret|api_?key|token|auth_token|private_key|access_key)\s*=\s*["']?([^"'\s$][^"'\s]*)["']?\s*$/i;
// Sprint 65 (#216): suppress predictable-temp-file when the same /tmp/X path
// is verified by a checksum tool later in the script. This breaks the TOCTOU
// substitution risk that justifies the warning.
const BASH_CHECKSUM_VERIFY_PATTERN = /\b(?:sha(?:1|224|256|384|512)sum|md5sum|cksum|b2sum)\s+(?:-c\b|--check\b)/;
function collectChecksumVerifiedTmpPaths(lines) {
    const verified = new Set();
    for (const line of lines) {
        if (!BASH_CHECKSUM_VERIFY_PATTERN.test(line))
            continue;
        const matches = line.match(/\/tmp\/[^\s"'$|`]+/g);
        if (!matches)
            continue;
        for (const p of matches)
            verified.add(p);
    }
    return verified;
}
// Sprint 65 (#216): suppress predictable-temp-file when the /tmp file is the
// WRITE TARGET of an archive command (tar/zip/gzip/7z/bzip2/xz). The file is
// being produced, not consumed, so there is no TOCTOU read race.
const BASH_ARCHIVE_EXT_PATTERN = /\.(?:tgz|tar\.gz|tar\.bz2|tar\.xz|tar|tbz2|txz|zip|gz|bz2|xz|7z)$/i;
function isArchiveOutputContext(line, tmpRel) {
    if (!BASH_ARCHIVE_EXT_PATTERN.test(tmpRel))
        return false;
    // tar with a create flag (c) anywhere in the flag cluster: tar czf, tar -cf, tar cvjf, etc.
    if (/\btar\b/.test(line) && /(?:^|\s)-?[A-Za-z]*c[A-Za-z]*\b/.test(line))
        return true;
    if (/\bzip\b/.test(line) && !/\bunzip\b/.test(line))
        return true;
    if (/\bgzip\b/.test(line) && /(?:-c\b|--stdout\b|>)/.test(line))
        return true;
    if (/\bbzip2\b/.test(line) && /(?:-c\b|--stdout\b|>)/.test(line))
        return true;
    if (/\bxz\b/.test(line) && /(?:-c\b|--stdout\b|>)/.test(line))
        return true;
    if (/\b7z\s+a\b/.test(line))
        return true;
    return false;
}
export function findBashPatternFindings(sourceCode, file) {
    const findings = [];
    const lines = sourceCode.split('\n');
    const checksumVerifiedTmpPaths = collectChecksumVerifiedTmpPaths(lines);
    // Sprint 69 (#199): unverified-package-install — `dpkg -i`, `rpm -i/-U`,
    // `apt(-get|itude) install <.deb>`, `yum|dnf|zypper install <.rpm>` of a
    // file path that was not verified by a signature (gpg --verify / rpm
    // --checksig / dpkg --verify) or checksum (sha{1,256,512}sum -c / b2sum
    // -c) earlier in the script. The shape covers the daemon-pkg-install
    // CVE class (FN-CVE-B03) where a tainted URL is downloaded then
    // installed without integrity check.
    const scriptHasVerifier = hasIntegrityVerifierAnywhere(lines);
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        const lineNumber = i + 1;
        // Skip comments
        if (trimmed.startsWith('#'))
            continue;
        // 1. Hardcoded credentials: PASSWORD="secret123"
        const credMatch = trimmed.match(BASH_CREDENTIAL_PATTERN);
        if (credMatch) {
            const value = credMatch[3];
            // Skip empty, variable references, and command substitutions
            if (value && !value.startsWith('$') && !value.startsWith('(') && value.length > 1) {
                findings.push({
                    id: `hardcoded-credential-${file}-${lineNumber}`,
                    pass: 'language-sources',
                    category: 'security',
                    rule_id: 'hardcoded-credential',
                    cwe: 'CWE-798',
                    severity: 'high',
                    level: 'error',
                    message: `Hardcoded credential: ${credMatch[2]} contains a literal value`,
                    file,
                    line: lineNumber,
                    snippet: trimmed.substring(0, 80),
                });
            }
        }
        // 2. Cleartext HTTP in curl/wget
        if (/\b(curl|wget)\b/.test(trimmed) && /\bhttp:\/\//.test(trimmed)) {
            findings.push({
                id: `cleartext-transmission-${file}-${lineNumber}`,
                pass: 'language-sources',
                category: 'security',
                rule_id: 'cleartext-transmission',
                cwe: 'CWE-319',
                severity: 'medium',
                level: 'warning',
                message: 'Cleartext HTTP transmission: use https:// instead of http://',
                file,
                line: lineNumber,
                snippet: trimmed.substring(0, 80),
            });
        }
        // 3. Predictable /tmp file (no variable in path)
        const tmpMatch = trimmed.match(/\/tmp\/([^\s"'$]+)/);
        if (tmpMatch && !/mktemp/.test(trimmed)) {
            const tmpRel = tmpMatch[1];
            const tmpPath = `/tmp/${tmpRel}`;
            // Sprint 65 (#216): suppress when path is checksum-verified or is an
            // archive WRITE target. Both shapes are benign-by-construction.
            const isChecksumVerified = checksumVerifiedTmpPaths.has(tmpPath);
            const isArchiveOutput = isArchiveOutputContext(trimmed, tmpRel);
            if (!isChecksumVerified && !isArchiveOutput) {
                findings.push({
                    id: `predictable-temp-file-${file}-${lineNumber}`,
                    pass: 'language-sources',
                    category: 'security',
                    rule_id: 'predictable-temp-file',
                    // Maps to CWE-379 (Creation of Temporary File in Directory with Incorrect
                    // Permissions), since 377 is deprecated in CWE 5.0 (#1309).
                    cwe: 'CWE-379',
                    severity: 'medium',
                    level: 'warning',
                    message: `Predictable temp file: /tmp/${tmpRel}. Use mktemp instead`,
                    file,
                    line: lineNumber,
                    snippet: trimmed.substring(0, 80),
                });
            }
        }
        // 4. Insecure file permissions: chmod 777 or chmod 666
        if (/\bchmod\b/.test(trimmed) && /\b(777|666)\b/.test(trimmed)) {
            const mode = trimmed.match(/\b(777|666)\b/)[1];
            findings.push({
                id: `insecure-file-permission-${file}-${lineNumber}`,
                pass: 'language-sources',
                category: 'security',
                rule_id: 'insecure-file-permission',
                cwe: 'CWE-732',
                severity: 'medium',
                level: 'warning',
                message: `Insecure file permission: chmod ${mode} grants excessive access`,
                file,
                line: lineNumber,
                snippet: trimmed.substring(0, 80),
            });
        }
        // 5. Unsafe archive extraction: tar with extract flags and no --strip-components
        if (/\btar\b/.test(trimmed) && /(-x|--extract)/.test(trimmed) && !/--strip-components/.test(trimmed)) {
            findings.push({
                id: `unsafe-archive-extraction-${file}-${lineNumber}`,
                pass: 'language-sources',
                category: 'security',
                rule_id: 'unsafe-archive-extraction',
                cwe: 'CWE-22',
                severity: 'medium',
                level: 'warning',
                message: 'Unsafe archive extraction: tar -x without --strip-components may allow path traversal',
                file,
                line: lineNumber,
                snippet: trimmed.substring(0, 80),
            });
        }
        // 6. Unverified package install (Sprint 69, #199)
        if (!scriptHasVerifier) {
            const installer = matchUnverifiedPackageInstall(trimmed);
            if (installer) {
                findings.push({
                    id: `unverified-package-install-${file}-${lineNumber}`,
                    pass: 'language-sources',
                    category: 'security',
                    rule_id: 'unverified-package-install',
                    cwe: 'CWE-494',
                    severity: 'high',
                    level: 'error',
                    message: `Unverified package install via ${installer}: package contents are not integrity-checked (no gpg/sha256sum verify in script)`,
                    file,
                    line: lineNumber,
                    snippet: trimmed.substring(0, 80),
                });
            }
        }
        // 7. Weak hash command (Sprint 71, #190): `md5`, `sha1`, `md5sum`,
        // `sha1sum` invoked as a command (pipeline or standalone). Modern
        // best-practice is `sha256sum`/`sha512sum`/`b2sum`. The verify form
        // (`-c`/`--check`) is informational, not a fresh hash emission, but
        // the algorithm is still broken — we still fire.
        const weakHashAlg = matchBashWeakHashCommand(trimmed);
        if (weakHashAlg) {
            findings.push({
                id: `weak-hash-${file}-${lineNumber}`,
                pass: 'language-sources',
                category: 'security',
                rule_id: 'weak-hash',
                cwe: 'CWE-328',
                severity: 'medium',
                level: 'warning',
                message: `Weak hash algorithm: ${weakHashAlg} is cryptographically broken. Use sha256sum or sha512sum`,
                file,
                line: lineNumber,
                snippet: trimmed.substring(0, 80),
            });
        }
    }
    return findings;
}
/**
 * Sprint 71 (#190): match a bare bash `md5` / `sha1` / `md5sum` / `sha1sum`
 * invocation. Returns the algorithm name when found, else null.
 *
 * Recognition rules:
 *   - Word-boundary match on `md5`, `sha1`, `md5sum`, `sha1sum`.
 *   - The token must appear at the start of the line OR immediately after
 *     a pipeline operator (`|`) or shell separator (`;`, `&&`, `||`).
 *   - Reject when the token appears inside an obvious algorithm-name
 *     string literal (e.g. `"md5sum"` as an argv).
 */
function matchBashWeakHashCommand(line) {
    // Algorithm name + boundary: either followed by whitespace, end-of-line,
    // a redirect, or another pipe.
    const re = /(?:^|[|;]|&&|\|\|)\s*(md5sum|sha1sum|md5|sha1)\b(?!\s*=)/;
    const m = line.match(re);
    if (!m)
        return null;
    // Reject `-c` / `--check` verify form? No — broken algorithm regardless.
    return m[1];
}
/**
 * Sprint 69 (#199): return the installer name when `line` is a package-install
 * command of a file PATH (not a registry package name).
 *
 *   dpkg -i / -I / -U / --install            → 'dpkg'
 *   rpm  -i / -U / --install / --upgrade     → 'rpm'
 *   apt-get|apt|aptitude install …/*.deb     → 'apt-get'|'apt'|'aptitude'
 *   yum|dnf|zypper install …/*.rpm           → 'yum'|'dnf'|'zypper'
 *
 * For apt/yum/dnf/zypper the install target must be an explicit .deb/.rpm
 * file path (otherwise the call is a normal repository-managed install and
 * not the FN shape we model).
 */
function matchUnverifiedPackageInstall(line) {
    // dpkg -i / -I / -U / --install
    if (/\bdpkg\b/.test(line) && /(?:^|\s)(?:-[a-zA-Z]*[iIU][a-zA-Z]*|--install)\b/.test(line)) {
        return 'dpkg';
    }
    // rpm -i / -U / --install / --upgrade (reject -e/--erase, -q/--query, -V/--verify)
    if (/\brpm\b/.test(line) && /(?:^|\s)(?:-[a-zA-Z]*[iU][a-zA-Z]*|--install|--upgrade)\b/.test(line)
        && !/--(?:verify|checksig|erase|query)\b/.test(line)) {
        return 'rpm';
    }
    // apt-get|apt|aptitude install <.deb path>
    const aptMatch = line.match(/\b(apt-get|apt|aptitude)\s+install\b/);
    if (aptMatch && /\.deb\b/.test(line)) {
        return aptMatch[1];
    }
    // yum|dnf|zypper install <.rpm path>
    const yumMatch = line.match(/\b(yum|dnf|zypper)\s+install\b/);
    if (yumMatch && /\.rpm\b/.test(line)) {
        return yumMatch[1];
    }
    return null;
}
/**
 * Sprint 69 (#199): True iff the script contains any integrity-verifier
 * invocation that would gate a subsequent install (signature or checksum).
 * Whole-script check, not per-path — matches the corpus's "verify-then-
 * install" idiom where the gpg/sha verify references a separate path or
 * inline data.
 */
function hasIntegrityVerifierAnywhere(lines) {
    const sigRe = /\b(?:gpg(?:v|2)?|gpg)\s+(?:[^|]*\s)?--verify\b/;
    const rpmSigRe = /\brpm\s+(?:[^|]*\s)?--checksig\b/;
    const dpkgSigRe = /\bdpkg\s+(?:[^|]*\s)?--verify\b/;
    const sumRe = /\b(?:sha(?:1|224|256|384|512)sum|md5sum|cksum|b2sum)\s+(?:[^|]*\s)?(?:-c|--check)\b/;
    for (const line of lines) {
        if (sigRe.test(line) || rpmSigRe.test(line) || dpkgSigRe.test(line) || sumRe.test(line)) {
            return true;
        }
    }
    return false;
}
// ---------------------------------------------------------------------------
// Bash regex-allowlist sanitizers (Sprint 11 — #73.2)
// ---------------------------------------------------------------------------
/**
 * Detect the idiomatic bash regex-allowlist guard:
 *
 *   if [[ ! "$var" =~ ^[a-zA-Z0-9_]+$ ]]; then exit 1; fi
 *
 * When the guard's `then` branch terminates execution (exit/return/die) and
 * the regex is a tight character-class allowlist, subsequent uses of `$var`
 * are constrained to the allowlisted alphabet — effectively a sanitizer.
 *
 * We emit `TaintSanitizer` entries at every line from the line AFTER the
 * `if` through end-of-file. This is intentionally coarse: the test
 * `checkSanitized` only consults the sink's line, so a per-line emission
 * gives a simple forward-scoped clear without DFG block tracking. The
 * sanitizer covers the injection sink-types most relevant to user input
 * fed to shell utilities.
 *
 * Safe-regex predicate rejects anything that isn't anchored, contains
 * `.*` / `.+`, contains alternation, or contains backrefs.
 */
/**
 * cognium-dev #213 twelfth slice — Bash shell-quote sanitizers.
 *
 * Recognizes the two idiomatic Bash shell-quoting constructs:
 *
 *   safe=$(printf '%q' "$x")   — POSIX/Bash `printf` with `%q` format;
 *                                emits the argument in a form that can
 *                                be reused as shell input.
 *   safe="${x@Q}"              — Bash 4.4+ Q-transform; equivalent to
 *                                `printf %q`.
 *
 * Both convert an arbitrary string into a shell-safe form that cannot
 * carry metacharacters (`;`, `&&`, `|`, backticks, `$()`) through a
 * later `eval` / `bash -c` / subshell. Emit a `TaintSanitizer` at the
 * line where the quoting happens; the DFG-side sanitizer check credits
 * downstream sink lines via the def-use chain of the quoted var.
 *
 * The pattern is line-local (`$(printf %q ...)` in an assignment RHS
 * or `${var@Q}` in string interpolation). Emit sanitizer at the exact
 * line + the immediately following lines up to end-of-file, mirroring
 * the regex-allowlist coarse per-line approach — real projects
 * downstream lookups find the sanitizer without needing DFG-block
 * scoping.
 */
function findBashShellQuoteSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // `printf '%q' "$x"` inside a command substitution `$(...)` or `` `...` ``.
    const PRINTF_Q_RE = /\$\(\s*printf\s+['"]%q['"]\s+["']?\$/;
    // `${var@Q}` — Bash 4.4+ quote-transform.
    const AT_Q_RE = /\$\{[A-Za-z_][A-Za-z0-9_]*@Q\}/;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.trimStart().startsWith('#'))
            continue;
        if (!PRINTF_Q_RE.test(line) && !AT_Q_RE.test(line))
            continue;
        // Per-line emission from the current line forward — mirrors the
        // regex-allowlist implementation above. Confined to the current
        // line only when the interpolation is inline in an `eval` / `bash
        // -c` call; extended forward when it's captured into a variable
        // that gets reused. Simpler to emit forward-to-EOF and let the
        // sink-line lookup find it.
        for (let l = i + 1; l <= lines.length; l++) {
            sanitizers.push({
                type: 'shell_quote',
                method: PRINTF_Q_RE.test(line) ? "printf '%q'" : '${var@Q}',
                line: l,
                sanitizes: ['command_injection', 'code_injection'],
            });
        }
    }
    return sanitizers;
}
function findBashRegexAllowlistSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // Captures: 1=variable, 2=regex body, 3=terminator (exit|return|die)
    const guardRe = /^\s*if\s+\[\[\s*!\s*"?\$\{?(\w+)\}?"?\s*=~\s*(\S+)\s*\]\]\s*;\s*then\s+(exit|return|die)\b/;
    for (let i = 0; i < lines.length; i++) {
        const m = guardRe.exec(lines[i]);
        if (!m)
            continue;
        const regexLiteral = m[2];
        if (!isSafeBashAllowlistRegex(regexLiteral))
            continue;
        // Sanitizer applies from the next source line through end-of-file. We
        // emit per-line entries so the line-keyed `checkSanitized` lookup
        // finds them at any downstream sink line.
        const ifLine1Indexed = i + 1;
        for (let l = ifLine1Indexed + 1; l <= lines.length; l++) {
            sanitizers.push({
                type: 'regex_allowlist',
                method: '=~',
                line: l,
                sanitizes: [
                    'command_injection',
                    'path_traversal',
                    'sql_injection',
                    'code_injection',
                    'ssrf',
                    'xss',
                    'open_redirect',
                    'log_injection',
                ],
            });
        }
    }
    return sanitizers;
}
/**
 * A regex literal is a "safe allowlist" if:
 *  - It is anchored at both ends (`^…$`).
 *  - It contains no wildcard quantifier (`.*` / `.+`).
 *  - It contains no alternation (`|`).
 *  - It contains no backreference (`\1`, `\2`, …).
 *  - Every token is a bracketed character class, a plain alnum / safe punct,
 *    an escape, or a `+`/`*`/`?` quantifier — no free-form `.`, no shell
 *    expansion characters.
 */
function isSafeBashAllowlistRegex(literal) {
    if (!literal.startsWith('^') || !literal.endsWith('$'))
        return false;
    const body = literal.slice(1, -1);
    if (body.length === 0)
        return false;
    if (body.includes('.*') || body.includes('.+'))
        return false;
    if (body.includes('|'))
        return false;
    if (/\\\d/.test(body))
        return false;
    // Token whitelist:
    //  - `\[[^\]]+\][+*?]?` — char class with optional quantifier
    //  - `\\.`              — escaped metacharacter
    //  - `[A-Za-z0-9_\-./]` — literal safe chars
    //  - `[+*?]`            — quantifier on the preceding token
    const safeToken = /\[[^\]]+\][+*?]?|\\.|[A-Za-z0-9_\-./]|[+*?]/g;
    let consumed = 0;
    let match;
    while ((match = safeToken.exec(body)) !== null) {
        if (match.index !== consumed)
            return false;
        consumed += match[0].length;
    }
    return consumed === body.length;
}
// ---------------------------------------------------------------------------
// Bash realpath + case prefix-guard sanitizer (Sprint 23 — #102)
// ---------------------------------------------------------------------------
/**
 * Detect the canonical "canonicalize-then-prefix-check" shape used by
 * defensive shell scripts to keep tainted paths inside an allowed root:
 *
 *   resolved=$(realpath "$f")
 *   case "$resolved" in
 *     "$UPLOAD_ROOT"/*) cat "$resolved" ;;
 *     *) echo denied; exit 1 ;;
 *   esac
 *
 * Properties needed for the sanitizer to fire:
 *   1. A `case "$VAR" in` block whose head matches a variable.
 *   2. At least one literal/var prefix arm — e.g. `"$ROOT"/*)`, `"/tmp"/*)`,
 *      `/var/uploads/*)`. The prefix must be anchored (no leading wildcard).
 *   3. A catch-all `*)` arm whose body terminates execution
 *      (`exit`, `return`, or `die`).
 *
 * When matched we emit a `realpath_prefix_guard` sanitizer for every line
 * inside the `case…esac` block. Because `checkSanitized` is line-keyed,
 * the sanitizer suppresses any path/command/code/ssrf/log sink that
 * appears inside the case body — exactly where the safe branches live.
 *
 * Conservative by design: if the catch-all does NOT terminate, OR no
 * prefix arm is present, no sanitizer is emitted (e.g. open-ended
 * `case "$x" in *)` fall-through is still treated as tainted).
 */
function findBashRealpathPrefixGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    const caseOpen = /^\s*case\s+"?\$\{?\w+\}?"?\s+in\b/;
    const esacClose = /^\s*esac\b/;
    // An arm pattern is everything up to the first unparenthesised `)`.
    // `arm[1]` is the trimmed pattern text.
    const armOpener = /^\s*([^)\s][^)]*?)\)/;
    // A prefix arm starts with a literal path, a `"$VAR"` expansion, or a
    // literal URL prefix (`https://host.example.com/*` — #222 Sprint 86),
    // and is followed by `/` (root prefix) or `*` (already anchored). The
    // leading character must not itself be `*` — that's the catch-all.
    const prefixArm = /^(?:"\$\{?\w+\}?"|"[^"]*"|\/[\w\-./]+|\$\{?\w+\}?|https?:\/\/[\w\-.]+|[\w\-./]+)(?:\/|\*)/;
    // Catch-all is exactly `*` (with optional leading `|`).
    const catchAllArm = /^(?:\*|\\\*)$/;
    let i = 0;
    while (i < lines.length) {
        if (!caseOpen.test(lines[i])) {
            i++;
            continue;
        }
        // Find matching esac (no nesting support — bash case rarely nests
        // inside another case, and the conservative early-exit means we'd
        // simply skip emitting the sanitizer rather than mis-emit).
        let caseEnd = -1;
        for (let j = i + 1; j < lines.length; j++) {
            if (esacClose.test(lines[j])) {
                caseEnd = j;
                break;
            }
        }
        if (caseEnd === -1) {
            i++;
            continue;
        }
        let hasPrefixArm = false;
        let hasTerminalCatchAll = false;
        for (let j = i + 1; j < caseEnd; j++) {
            const armMatch = armOpener.exec(lines[j]);
            if (!armMatch)
                continue;
            const pattern = armMatch[1].trim();
            if (catchAllArm.test(pattern)) {
                // Catch-all arm — search this line through the next arm (or
                // esac) for a terminator. The body may span multiple lines if
                // `;;` is on its own line.
                let bodyEnd = caseEnd;
                for (let k = j + 1; k < caseEnd; k++) {
                    if (armOpener.test(lines[k])) {
                        bodyEnd = k;
                        break;
                    }
                }
                const armBody = lines.slice(j, bodyEnd).join(' ');
                if (/\b(exit|return|die)\b/.test(armBody)) {
                    hasTerminalCatchAll = true;
                }
            }
            else if (prefixArm.test(pattern)) {
                hasPrefixArm = true;
            }
        }
        if (hasPrefixArm && hasTerminalCatchAll) {
            // Per-line sanitizer entries for the entire case body. 1-indexed.
            for (let l = i + 1; l <= caseEnd + 1; l++) {
                sanitizers.push({
                    type: 'realpath_prefix_guard',
                    method: 'case',
                    line: l,
                    sanitizes: [
                        'path_traversal',
                        'command_injection',
                        'code_injection',
                        'ssrf',
                        'open_redirect',
                        'log_injection',
                    ],
                });
            }
        }
        i = caseEnd + 1;
    }
    return sanitizers;
}
/**
 * cognium-dev #816 (CVE-2026-8398 `daemon_pkg_install` safe mirror): when a
 * script downloads a package artifact with curl/wget and later verifies
 * integrity (gpg/sha) before `dpkg`/`rpm` install, credit the download
 * step's outbound fetch as gated — same whole-script idiom as
 * `hasIntegrityVerifierAnywhere` for `unverified-package-install`.
 */
function findBashVerifiedPackageDownloadSanitizers(code) {
    const lines = code.split('\n');
    if (!hasIntegrityVerifierAnywhere(lines)) {
        return [];
    }
    const hasDownload = lines.some((l) => /\b(curl|wget)\b/.test(l));
    const hasInstall = lines.some((l) => matchUnverifiedPackageInstall(l.trim()) !== null);
    if (!hasDownload || !hasInstall) {
        return [];
    }
    const sanitizers = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.trimStart().startsWith('#'))
            continue;
        if (!/\b(curl|wget)\b/.test(line))
            continue;
        sanitizers.push({
            type: 'verified_package_download',
            method: 'curl',
            line: i + 1,
            sanitizes: ['ssrf'],
        });
    }
    return sanitizers;
}
// ---------------------------------------------------------------------------
// Go safe-handler sanitizer detectors (cognium-dev #102 Sprint 24)
// ---------------------------------------------------------------------------
/**
 * Detect Go allow-list guard pattern:
 *
 *   if !allowedHosts[host] {
 *     http.Error(w, "forbidden", 403)
 *     return
 *   }
 *
 * The map identifier must look like an allow-list (UPPER_SNAKE, or
 * camelCase containing "allowed"/"accepted"/"whitelist"/"permitted").
 * The if-block body must contain `return`, `panic(`, or `os.Exit(`
 * within at most 25 lines from the guard.
 *
 * When matched we emit per-line sanitizers for every line downstream of
 * the guard close brace so that any ssrf/path/sql/open_redirect sink in
 * the safe branch is suppressed. (cognium-dev #102 FP-20)
 */
function findGoMapAllowlistGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // `if !<mapName>[<key>] {`, or that negated lookup as one `||` disjunct
    // (`if err != nil || !<mapName>[u.Host] {`, #293): the block runs when any
    // disjunct holds, so falling past it proves the key is in the map. The key
    // may be a selector (`u.Host`). Captures the map identifier in group 1.
    const guardOpen = /^\s*if\s+(?:[^{&|]+\|\|)*\s*!\s*([A-Za-z_][A-Za-z0-9_]*)\s*\[\s*[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?\s*\]\s*(?:\|\|[^{&]+)?\{/;
    // Allow-list naming heuristic.
    const allowlistName = /^(?:[A-Z][A-Z0-9_]+|.*?(allowed|accepted|whitelist|permitted|valid|approved).*)$/i;
    for (let i = 0; i < lines.length; i++) {
        const m = guardOpen.exec(lines[i]);
        if (!m)
            continue;
        const mapName = m[1];
        if (!allowlistName.test(mapName))
            continue;
        // Search for terminator within 25 lines or until matching `}`.
        let depth = 1;
        let closeLine = -1;
        let bodyHasTerminator = false;
        const maxScan = Math.min(lines.length, i + 26);
        for (let j = i + 1; j < maxScan; j++) {
            const line = lines[j];
            if (/\b(return|panic\s*\(|os\.Exit\s*\()/.test(line)) {
                bodyHasTerminator = true;
            }
            // Crude brace tracking — counts braces outside string/comment.
            // For the conservative allow-list shape this is sufficient.
            for (const ch of line) {
                if (ch === '{')
                    depth++;
                else if (ch === '}')
                    depth--;
            }
            if (depth === 0) {
                closeLine = j;
                break;
            }
        }
        if (closeLine === -1 || !bodyHasTerminator)
            continue;
        // Emit per-line sanitizers for every line AFTER the guard's closing
        // brace to the end of the enclosing block (the function body, #293 —
        // it used to run to the end of the file, crediting later functions).
        // `checkSanitized` is line-keyed so this suppresses the relevant sink
        // types in the safe branch.
        let end = lines.length;
        for (let j = closeLine + 1, d = 0; j < lines.length; j++) {
            for (const ch of lines[j]) {
                if (ch === '{')
                    d++;
                else if (ch === '}')
                    d--;
            }
            if (d < 0) {
                end = j + 1;
                break;
            }
        }
        for (let l = closeLine + 2; l <= end; l++) {
            sanitizers.push({
                type: 'go_map_allowlist_guard',
                method: 'if',
                line: l,
                sanitizes: [
                    'ssrf',
                    'open_redirect',
                    'path_traversal',
                    'sql_injection',
                    'command_injection',
                    'external_taint_escape',
                ],
            });
        }
    }
    return sanitizers;
}
/**
 * Detect Go `html/template` import and treat all `Execute` /
 * `ExecuteTemplate` calls in the file as auto-escaping sanitizers for
 * xss. `html/template` auto-escapes interpolated values; `text/template`
 * does not. If BOTH packages are imported in the same file the
 * detection bails out (ambiguous — fall back to per-call class
 * resolution). (cognium-dev #102 FP-19b)
 */
/**
 * Go path-containment guards — cognium-dev#374.
 *
 * Needed by the Zip/Tar Slip sources added in the same change. A CORRECT Go
 * extractor validates the joined path before opening it, and without this the
 * new source fires on exactly the code that got it right:
 *
 *     p := filepath.Join(dest, f.Name)
 *     if !strings.HasPrefix(p, filepath.Clean(dest)+string(os.PathSeparator)) {
 *         continue                       // <- containment enforced
 *     }
 *     os.Create(p)
 *
 * Two canonical shapes are credited:
 *
 *   1. `strings.HasPrefix(<path>, <root>…)` negated, with the guard body
 *      rejecting (continue / return / break / error).
 *   2. `filepath.Rel(<root>, <path>)` followed by a `..` check — the other
 *      idiom the Go docs steer people to.
 *
 * `guardRejects` (#333) does the load-bearing part: a guard whose body does
 * NOT reject earns nothing, so `if !strings.HasPrefix(p, dest) { log(...) }`
 * still reports. That distinction is why this is a guard test rather than a
 * bare pattern match — the same reason the C# analogue
 * (`findCSharpFullPathStartsWithGuardSanitizers`, #286) is written this way.
 *
 * Scoped to `path_traversal` only: containment says nothing about SQL, shell
 * or markup safety.
 */
function findGoPathContainmentGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    const REJECT = /\b(?:continue|break|return|panic|fmt\.Errorf|errors\.New)\b/;
    // Variables proven contained, and the line the proof appears on.
    const guarded = new Map();
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        // 1. `if !strings.HasPrefix(p, <root>…) { reject }`
        const hp = /if\s*!\s*strings\s*\.\s*HasPrefix\s*\(\s*([A-Za-z_]\w*)\s*,/.exec(line);
        if (hp && guardRejects(lines, i, REJECT, 4)) {
            if (!guarded.has(hp[1]))
                guarded.set(hp[1], i + 1);
            continue;
        }
        // 2. `rel, err := filepath.Rel(root, p)` followed by a `..` rejection.
        const rel = /([A-Za-z_]\w*)\s*,\s*[A-Za-z_]\w*\s*:?=\s*filepath\s*\.\s*Rel\s*\(\s*[A-Za-z_]\w*\s*,\s*([A-Za-z_]\w*)\s*\)/.exec(line);
        if (rel) {
            const window = lines.slice(i, i + 5).join('\n');
            if (/\.\./.test(window) && REJECT.test(window)) {
                if (!guarded.has(rel[2]))
                    guarded.set(rel[2], i + 1);
            }
        }
    }
    if (guarded.size === 0)
        return sanitizers;
    // Emit at every line AFTER the guard that references the guarded variable,
    // mirroring `findCSharpFullPathStartsWithGuardSanitizers` (#286). The
    // sanitizer machinery keys on the line it is consulted at — the sink line,
    // or a reaching-def line — and a guard line is neither, so emitting only
    // there credits nothing.
    //
    // Scoped to `path_traversal` alone: containment proves nothing about SQL,
    // shell or markup safety. And restricted to lines mentioning the guarded
    // variable, so a co-located flow through a DIFFERENT variable is not
    // silently cleared — the failure mode that withdrew #348.
    for (const [name, guardLine] of guarded) {
        const useRe = new RegExp(`(?<![\\w.])${name}(?![\\w])`);
        for (let l = guardLine; l < lines.length; l++) {
            if (!useRe.test(lines[l]))
                continue;
            sanitizers.push({
                type: 'go_path_containment_guard',
                method: 'strings.HasPrefix',
                line: l + 1,
                sanitizes: ['path_traversal'],
            });
        }
    }
    return sanitizers;
}
function findGoHtmlTemplateImportSanitizers(code) {
    const sanitizers = [];
    const hasHtmlTemplate = /["\s]html\/template["\s]/.test(code);
    const hasTextTemplate = /["\s]text\/template["\s]/.test(code);
    if (!hasHtmlTemplate)
        return sanitizers;
    if (hasTextTemplate)
        return sanitizers;
    const lines = code.split('\n');
    const execCall = /\.(Execute|ExecuteTemplate)\s*\(/;
    for (let i = 0; i < lines.length; i++) {
        if (!execCall.test(lines[i]))
            continue;
        sanitizers.push({
            type: 'html_template_auto_escape',
            method: 'Execute',
            line: i + 1,
            sanitizes: ['xss', 'external_taint_escape', 'open_redirect'],
        });
    }
    return sanitizers;
}
/**
 * Detect Python netloc / membership allow-list guards (cognium-dev #114).
 *
 * Pattern recognized:
 *
 *   if host not in ALLOWED_HOSTS:
 *       return "blocked", 400
 *   # rest of function is safe for open_redirect / ssrf
 *
 * Body must contain a terminator (return/raise/abort/sys.exit) within
 * 25 lines (mirrors the Go map-allowlist heuristic). Allow-list name
 * must match UPPER_SNAKE or contain allowed|whitelist|... tokens.
 *
 * Emits per-line sanitizers from the next non-guard line through the end
 * of file. Sink-line lookup is line-keyed so the safe branch is filtered.
 */
function findPythonNetlocAllowlistGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // `if <ident> not in <ALLOWLIST>:` (handles both bare ident and
    // `urlparse(x).netloc` LHS — only the RHS allow-list name is captured).
    const guardOpen = /^(\s*)if\s+.+?\s+not\s+in\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*$/;
    const allowlistName = /^(?:[A-Z][A-Z0-9_]+|.*?(allowed|accepted|whitelist|permitted|valid|approved).*)$/i;
    const terminator = /\b(return|raise|abort\s*\(|sys\.exit\s*\()/;
    for (let i = 0; i < lines.length; i++) {
        const m = guardOpen.exec(lines[i]);
        if (!m)
            continue;
        const guardIndent = m[1].length;
        const allowName = m[2];
        if (!allowlistName.test(allowName))
            continue;
        // Walk the indented body of the if-block (Python is whitespace-scoped).
        // Body lines are those indented deeper than the guard; the block
        // ends on the first line at <= guardIndent that is non-empty.
        let bodyHasTerminator = false;
        let blockEnd = -1;
        const maxScan = Math.min(lines.length, i + 26);
        for (let j = i + 1; j < maxScan; j++) {
            const line = lines[j];
            if (line.trim() === '')
                continue;
            const indent = line.length - line.trimStart().length;
            if (indent <= guardIndent) {
                blockEnd = j - 1;
                break;
            }
            if (terminator.test(line))
                bodyHasTerminator = true;
        }
        if (blockEnd === -1)
            blockEnd = Math.min(lines.length - 1, i + 25);
        if (!bodyHasTerminator)
            continue;
        // Emit per-line sanitizers from the first line after the if-block
        // through end of file. 1-indexed line numbers.
        for (let l = blockEnd + 2; l <= lines.length; l++) {
            sanitizers.push({
                type: 'python_netloc_allowlist_guard',
                method: 'if',
                line: l,
                sanitizes: [
                    'open_redirect',
                    'ssrf',
                    'path_traversal',
                    'external_taint_escape',
                ],
            });
        }
    }
    return sanitizers;
}
/**
 * Detect Python numeric range-check guards followed by use of the
 * guarded variable (cognium-dev #114 defect 2).
 *
 * Pattern recognized:
 *
 *   qty = int(request.args.get("qty", "0"))
 *   if qty < 1 or qty > MAX_QTY:
 *       return "out of range", 400
 *   ...use qty in arithmetic + str()...
 *
 * `int(...)` already strips xss in DEFAULT_SANITIZERS, but the
 * sanitization is lost through arithmetic and str() concat. A numeric
 * range-check guard on a tainted-but-cast int proves the value is a
 * bounded integer; the resulting string-concat output cannot carry xss.
 *
 * Conservative shape: the comparison operands must be numeric literals
 * or UPPER_SNAKE constants (e.g. MAX_QTY). The guard body must contain
 * a terminator.
 */
/**
 * JS/TS numeric range-check guards on Number/parseInt-coerced values
 * (cognium-dev #816, PAT-INPUT-01 safe mirror; Python twin #114).
 *
 *   const qty = parseInt(req.query.qty, 10);
 *   if (!Number.isFinite(qty) || qty <= 0) return res.status(400).end();
 *   if (qty > MAX) return res.status(400).end();
 *   res.end(`xfer ${qty}`);
 *
 * Coercion strips xss in DEFAULT_SANITIZERS but template interpolation
 * re-taints; a proven finite + bounded range guard shows the emitted
 * scalar cannot carry markup.
 */
function findJsNumericRangeCheckGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    const coerceDecl = /^\s*(?:const|let|var)\s+([A-Za-z_]\w*)\s*=\s*(?:Number|parseInt)\s*\(/;
    const lowerGuard = /\bif\s*\(\s*!(?:Number\.)?isFinite\s*\(\s*([A-Za-z_]\w*)\s*\)|\bif\s*\([^)]*\b([A-Za-z_]\w*)\s*<=\s*0/;
    const upperGuard = /\bif\s*\(\s*([A-Za-z_]\w*)\s*>\s*(?:\d+|[A-Z][A-Z0-9_]+)\s*\)/;
    const terminator = /\b(?:return|throw|res\s*\.\s*status\s*\([^)]*\)\s*\.\s*(?:send|end|json))/;
    const coerced = new Map();
    for (let i = 0; i < lines.length; i++) {
        const m = coerceDecl.exec(lines[i]);
        if (m)
            coerced.set(m[1], i);
    }
    if (coerced.size === 0)
        return sanitizers;
    const state = new Map();
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        let varName = null;
        let kind = null;
        const low = lowerGuard.exec(line);
        if (low) {
            varName = low[1] ?? low[2];
            kind = 'lower';
        }
        else {
            const up = upperGuard.exec(line);
            if (up) {
                varName = up[1];
                kind = 'upper';
            }
        }
        if (!varName || !kind || !coerced.has(varName))
            continue;
        if (!terminator.test(line)) {
            let bodyHasTerminator = false;
            let blockEnd = i;
            let braceDepth = 0;
            let started = false;
            const maxScan = Math.min(lines.length, i + 26);
            for (let j = i; j < maxScan; j++) {
                const ln = lines[j];
                for (const ch of ln) {
                    if (ch === '{') {
                        braceDepth++;
                        started = true;
                    }
                    else if (ch === '}') {
                        braceDepth--;
                        if (started && braceDepth === 0) {
                            blockEnd = j;
                            break;
                        }
                    }
                }
                if (j > i && terminator.test(ln))
                    bodyHasTerminator = true;
                if (started && braceDepth === 0 && blockEnd !== i)
                    break;
            }
            if (!bodyHasTerminator && !started)
                continue;
            if (!bodyHasTerminator)
                continue;
        }
        const st = state.get(varName) ?? { lower: false, upper: false, lastGuardEnd: i };
        if (kind === 'lower')
            st.lower = true;
        else
            st.upper = true;
        st.lastGuardEnd = i;
        state.set(varName, st);
    }
    for (const [varName, st] of state) {
        if (!st.lower || !st.upper)
            continue;
        const varRefRe = new RegExp(`\\b${varName}\\b`);
        for (let l = st.lastGuardEnd + 1; l < lines.length; l++) {
            if (!varRefRe.test(lines[l]))
                continue;
            sanitizers.push({
                type: 'js_numeric_range_check_guard',
                method: 'if',
                line: l + 1,
                sanitizes: ['xss', 'external_taint_escape'],
            });
        }
    }
    return sanitizers;
}
/**
 * Rust numeric range-check guards on `.parse()`-coerced values
 * (cognium-dev #816, PAT-INPUT-01 safe mirror).
 *
 *   let amount: i32 = amount_str.parse().unwrap_or(0);
 *   if amount <= 0 { return HttpResponse::BadRequest().finish(); }
 *   if amount > MAX { return HttpResponse::BadRequest().finish(); }
 *   HttpResponse::Ok().body(format!("xfer {}", amount))
 */
function findRustNumericRangeCheckGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    const coerceDecl = /^\s*let\s+([A-Za-z_]\w*)\s*(?::\s*(?:i\d+|u\d+|isize|usize))?\s*=\s*[^;]*\.parse\s*(?:\(\s*\)|::<)/;
    const lowerGuard = /\bif\s+([A-Za-z_]\w*)\s*<=\s*0\b/;
    const upperGuard = /\bif\s+([A-Za-z_]\w*)\s*>\s*(?:\d+|[A-Z][A-Z0-9_]+)\b/;
    const terminator = /\b(?:return\s+HttpResponse::|return\s+StatusCode::|return\s+Err\s*\(|panic!\s*\()/;
    const coerced = new Map();
    for (let i = 0; i < lines.length; i++) {
        const m = coerceDecl.exec(lines[i]);
        if (m)
            coerced.set(m[1], i);
    }
    if (coerced.size === 0)
        return sanitizers;
    const state = new Map();
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        let varName = null;
        let kind = null;
        const low = lowerGuard.exec(line);
        if (low) {
            varName = low[1];
            kind = 'lower';
        }
        else {
            const up = upperGuard.exec(line);
            if (up) {
                varName = up[1];
                kind = 'upper';
            }
        }
        if (!varName || !kind || !coerced.has(varName))
            continue;
        if (!terminator.test(line)) {
            let bodyHasTerminator = false;
            let blockEnd = i;
            let braceDepth = 0;
            let started = false;
            const maxScan = Math.min(lines.length, i + 26);
            for (let j = i; j < maxScan; j++) {
                const ln = lines[j];
                for (const ch of ln) {
                    if (ch === '{') {
                        braceDepth++;
                        started = true;
                    }
                    else if (ch === '}') {
                        braceDepth--;
                        if (started && braceDepth === 0) {
                            blockEnd = j;
                            break;
                        }
                    }
                }
                if (j > i && terminator.test(ln))
                    bodyHasTerminator = true;
                if (started && braceDepth === 0 && blockEnd !== i)
                    break;
            }
            if (!bodyHasTerminator && !started)
                continue;
            if (!bodyHasTerminator)
                continue;
        }
        const st = state.get(varName) ?? { lower: false, upper: false, lastGuardEnd: i };
        if (kind === 'lower')
            st.lower = true;
        else
            st.upper = true;
        st.lastGuardEnd = i;
        state.set(varName, st);
    }
    for (const [varName, st] of state) {
        if (!st.lower || !st.upper)
            continue;
        const varRefRe = new RegExp(`\\b${varName}\\b`);
        for (let l = st.lastGuardEnd + 1; l < lines.length; l++) {
            if (!varRefRe.test(lines[l]))
                continue;
            sanitizers.push({
                type: 'rust_numeric_range_check_guard',
                method: 'if',
                line: l + 1,
                sanitizes: ['xss', 'external_taint_escape', 'format_string'],
            });
        }
    }
    return sanitizers;
}
function findPythonRangeCheckGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // `if <ident> <op> <num|CONST> [or/and <ident> <op> <num|CONST>]?:`
    // Matches single- and two-sided range checks. Identifier must repeat.
    const rangeGuard = /^(\s*)if\s+([A-Za-z_][A-Za-z0-9_]*)\s*[<>]=?\s*(?:\d+|-?\d+\.?\d*|[A-Z][A-Z0-9_]+)\s*(?:(?:or|and)\s+\2\s*[<>]=?\s*(?:\d+|-?\d+\.?\d*|[A-Z][A-Z0-9_]+)\s*)?:\s*$/;
    const terminator = /\b(return|raise|abort\s*\(|sys\.exit\s*\()/;
    const maxGuards = 2000;
    const maxSanitizers = 50_000;
    const maxTailLines = 400;
    let guardCount = 0;
    for (let i = 0; i < lines.length; i++) {
        if (guardCount >= maxGuards || sanitizers.length >= maxSanitizers)
            break;
        const m = rangeGuard.exec(lines[i]);
        if (!m)
            continue;
        guardCount++;
        const guardIndent = m[1].length;
        let bodyHasTerminator = false;
        let blockEnd = -1;
        const maxScan = Math.min(lines.length, i + 26);
        for (let j = i + 1; j < maxScan; j++) {
            const line = lines[j];
            if (line.trim() === '')
                continue;
            const indent = line.length - line.trimStart().length;
            if (indent <= guardIndent) {
                blockEnd = j - 1;
                break;
            }
            if (terminator.test(line))
                bodyHasTerminator = true;
        }
        if (blockEnd === -1)
            blockEnd = Math.min(lines.length - 1, i + 25);
        if (!bodyHasTerminator)
            continue;
        const tailEnd = Math.min(lines.length, blockEnd + 2 + maxTailLines);
        for (let l = blockEnd + 2; l <= tailEnd; l++) {
            if (sanitizers.length >= maxSanitizers)
                break;
            sanitizers.push({
                type: 'python_range_check_guard',
                method: 'if',
                line: l,
                sanitizes: ['xss', 'external_taint_escape'],
            });
        }
    }
    return sanitizers;
}
/**
 * Detect Python regex-fullmatch allow-list wrapper functions
 * (cognium-dev #216 Sprint 74 Pattern B).
 *
 * Pattern recognized:
 *
 *   def checked_uid(uid):
 *       if not re.fullmatch(r"[a-zA-Z0-9_-]+", uid):
 *           abort(400)
 *       return uid
 *
 * Two-pass: (1) scan for `def NAME(arg):` declarations whose body
 * contains `if not re.fullmatch(<TIGHT_REGEX>, arg): <terminator>`
 * and returns `arg`; (2) for every line containing `NAME(...)` outside
 * the declaration, emit a sanitizer.
 *
 * "Tight" regex means a character-class allow-list that admits only
 * alphanumerics and a small fixed set of safe separators
 * ([A-Za-z0-9], \w, plus optional `-`, `_`, `.`). Such an allow-list
 * strips every injection metacharacter, so the sanitizer lists
 * ldap/xpath/sql/command/path-traversal/xss + ETE.
 *
 * Loose patterns like `.*` or `.+` are rejected (TP-controls cover
 * the bypass case where the wrapper return value is not what reaches
 * the sink).
 */
function findPythonRegexAllowlistWrapperSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // Match `def NAME(arg):` — single argument, no default.
    const defOpen = /^(\s*)def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)\s*:\s*$/;
    // Tight char-class allow-list: starts with `[` followed by safe ranges
    // and an explicit `+` / `*` / `{n,m}` quantifier; or `\w+`-style.
    const tightRegex = /r?["'](?:\^)?(?:\\w[+*]|\\d[+*]|\[[A-Za-z0-9_\\\-\.\s]+\][+*]|[A-Za-z0-9_\-\.]+)(?:\$)?["']/;
    const terminator = /\b(return\s+(?:None|"|'|\(|\[|\{|False|jsonify|make_response|redirect|abort)|raise\s+\w|abort\s*\(|sys\.exit\s*\()/;
    const wrappers = [];
    for (let i = 0; i < lines.length; i++) {
        const m = defOpen.exec(lines[i]);
        if (!m)
            continue;
        const defIndent = m[1].length;
        const wrapperName = m[2];
        const argName = m[3];
        // Walk the indented body of the def. Look for
        // `if not re.fullmatch(<tight>, <arg>): <terminator>` and `return arg`.
        let foundGuard = false;
        let returnsArg = false;
        const maxScan = Math.min(lines.length, i + 40);
        for (let j = i + 1; j < maxScan; j++) {
            const line = lines[j];
            if (line.trim() === '')
                continue;
            const indent = line.length - line.trimStart().length;
            if (indent <= defIndent)
                break;
            if (!foundGuard) {
                const guard = new RegExp(`if\\s+not\\s+re\\.(?:fullmatch|match)\\s*\\(\\s*(${tightRegex.source})\\s*,\\s*${argName}\\s*\\)\\s*:`);
                if (guard.test(line)) {
                    // Confirm the next deeper-indented line is a terminator.
                    for (let k = j + 1; k < maxScan; k++) {
                        const klin = lines[k];
                        if (klin.trim() === '')
                            continue;
                        const kindent = klin.length - klin.trimStart().length;
                        if (kindent <= indent)
                            break;
                        if (terminator.test(klin))
                            foundGuard = true;
                        break;
                    }
                }
            }
            if (new RegExp(`^\\s*return\\s+${argName}\\s*$`).test(line)) {
                returnsArg = true;
            }
        }
        if (!foundGuard || !returnsArg)
            continue;
        wrappers.push({ name: wrapperName, defLine: i, defIndent });
    }
    if (wrappers.length === 0)
        return sanitizers;
    // The kinds a tight-regex wrapper sanitizes.
    const wrapperKinds = [
        'ldap_injection',
        'xpath_injection',
        'sql_injection',
        'command_injection',
        'path_traversal',
        'xss',
        'external_taint_escape',
    ];
    // Pass 2: var-aware emission. For each call of the form
    //   `<VALIDATED> = NAME(...)`
    // mark every subsequent line in the same function block that
    // references `<VALIDATED>` as a sanitizer for the wrapper kinds.
    // This avoids over-suppressing unrelated tainted vars introduced
    // later in the same function.
    for (const w of wrappers) {
        const assignedCallRe = new RegExp(`^(\\s*)([A-Za-z_][A-Za-z0-9_]*)\\s*=\\s*${w.name}\\s*\\(`);
        const bareCallRe = new RegExp(`\\b${w.name}\\s*\\(`);
        for (let i = 0; i < lines.length; i++) {
            if (i === w.defLine)
                continue;
            const line = lines[i];
            if (!bareCallRe.test(line))
                continue;
            // Skip calls inside the wrapper's own body.
            if (i > w.defLine) {
                const lineIndent = line.length - line.trimStart().length;
                if (lineIndent > w.defIndent) {
                    let stillInside = true;
                    for (let k = w.defLine + 1; k < i; k++) {
                        const kline = lines[k];
                        if (kline.trim() === '')
                            continue;
                        const kindent = kline.length - kline.trimStart().length;
                        if (kindent <= w.defIndent) {
                            stillInside = false;
                            break;
                        }
                    }
                    if (stillInside)
                        continue;
                }
            }
            // Emit a sanitizer at the call line itself (covers ETE on a
            // single-line `NAME(req.args.get(...))` shape).
            sanitizers.push({
                type: 'python_regex_allowlist_wrapper',
                method: w.name,
                line: i + 1,
                sanitizes: [...wrapperKinds],
            });
            // If the call result is assigned to a variable, track it and
            // emit sanitizers on every later line in the same function
            // block that mentions that variable name. End the scan when
            // we leave the call's enclosing block.
            const am = assignedCallRe.exec(line);
            if (!am)
                continue;
            const callIndent = am[1].length;
            const validated = am[2];
            const validatedRe = new RegExp(`\\b${validated}\\b`);
            for (let j = i + 1; j < lines.length; j++) {
                const jline = lines[j];
                if (jline.trim() === '')
                    continue;
                const jindent = jline.length - jline.trimStart().length;
                if (jindent < callIndent)
                    break;
                if (validatedRe.test(jline)) {
                    sanitizers.push({
                        type: 'python_regex_allowlist_wrapper',
                        method: w.name,
                        line: j + 1,
                        sanitizes: [...wrapperKinds],
                    });
                }
            }
        }
    }
    return sanitizers;
}
function isPythonQuotedStringLiteral(token) {
    const t = token.trim();
    return (/^"(?:[^"\\]|\\.)*"$/.test(t) ||
        /^'(?:[^'\\]|\\.)*'$/.test(t));
}
function pythonRhsIsLiteralStringCollection(rhs) {
    let s = rhs.trim();
    if (/^frozenset\s*\(/.test(s) && s.endsWith(')')) {
        s = s.slice(s.indexOf('(') + 1, -1).trim();
    }
    const splitElems = (inner) => {
        const parts = [];
        let depth = 0;
        let quote = null;
        let start = 0;
        for (let i = 0; i < inner.length; i++) {
            const c = inner[i];
            if (quote) {
                if (c === '\\') {
                    i++;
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
            if (c === '(' || c === '[' || c === '{')
                depth++;
            else if (c === ')' || c === ']' || c === '}')
                depth--;
            else if (c === ',' && depth === 0) {
                parts.push(inner.slice(start, i).trim());
                start = i + 1;
            }
        }
        const last = inner.slice(start).trim();
        if (last || parts.length > 0)
            parts.push(last);
        return parts.filter(Boolean);
    };
    if (s.startsWith('{') && s.endsWith('}')) {
        const inner = s.slice(1, -1).trim();
        if (!inner)
            return true;
        return splitElems(inner).every(isPythonQuotedStringLiteral);
    }
    if (s.startsWith('[') && s.endsWith(']')) {
        const inner = s.slice(1, -1).trim();
        if (!inner)
            return false;
        return splitElems(inner).every(isPythonQuotedStringLiteral);
    }
    if (s.startsWith('(') && s.endsWith(')')) {
        const inner = s.slice(1, -1).trim();
        if (!inner || !inner.includes(','))
            return false;
        return splitElems(inner).every(isPythonQuotedStringLiteral);
    }
    return false;
}
function collectPythonLiteralMembershipCollections(code) {
    const names = new Set();
    const lines = code.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('#'))
            continue;
        const indent = raw.length - raw.trimStart().length;
        if (indent !== 0)
            continue;
        const am = /^([A-Za-z_]\w*)\s*=\s*(.+)$/.exec(trimmed);
        if (!am)
            continue;
        const name = am[1];
        if (!pythonRhsIsLiteralStringCollection(am[2]))
            continue;
        if (new RegExp(String.raw `\b${name}\s*(?:\.add\s*\(|\.update\s*\(|\|=)|\b${name}\s*\[[^\]]+\]\s*=`).test(code)) {
            continue;
        }
        names.add(name);
    }
    return names;
}
function pythonEnclosingDefEndLine(lines, fromLine) {
    let defLine = -1;
    let defIndent = -1;
    for (let k = fromLine; k >= 0; k--) {
        const dm = /^(\s*)def\s+/.exec(lines[k]);
        if (dm) {
            defLine = k;
            defIndent = dm[1].length;
            break;
        }
    }
    if (defLine < 0)
        return lines.length;
    for (let j = defLine + 1; j < lines.length; j++) {
        const line = lines[j];
        if (line.trim() === '')
            continue;
        const indent = line.length - line.trimStart().length;
        if (indent <= defIndent && /^\s*(?:def\s+|@|class\s+)/.test(line)) {
            return j;
        }
    }
    return lines.length;
}
/**
 * Python literal set/list/tuple membership guard (cognium-dev #563).
 *
 *   if theme not in THEMES:
 *       abort(400)
 *   session["theme"] = theme
 *
 * Past the guard, `theme` is one of the module-level string literals in
 * `THEMES`. The collection must be a literal of string constants that the
 * file never mutates.
 */
function findPythonLiteralMembershipGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    const literalCollections = collectPythonLiteralMembershipCollections(code);
    if (literalCollections.size === 0)
        return sanitizers;
    const guardOpen = /^(\s*)if\s+([A-Za-z_][A-Za-z0-9_]*)\s+not\s+in\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*$/;
    const terminator = /\b(return|raise|abort\s*\(|sys\.exit\s*\()/;
    for (let i = 0; i < lines.length; i++) {
        const m = guardOpen.exec(lines[i]);
        if (!m)
            continue;
        const guardIndent = m[1].length;
        const guardedVar = m[2];
        const collectionName = m[3];
        if (!literalCollections.has(collectionName))
            continue;
        let bodyHasTerminator = false;
        let blockEnd = -1;
        const maxScan = Math.min(lines.length, i + 26);
        for (let j = i + 1; j < maxScan; j++) {
            const line = lines[j];
            if (line.trim() === '')
                continue;
            const indent = line.length - line.trimStart().length;
            if (indent <= guardIndent) {
                blockEnd = j - 1;
                break;
            }
            if (terminator.test(line))
                bodyHasTerminator = true;
        }
        if (blockEnd === -1)
            blockEnd = Math.min(lines.length - 1, i + 25);
        if (!bodyHasTerminator)
            continue;
        const varRe = new RegExp(String.raw `\b${guardedVar}\b`);
        const reassign = new RegExp(String.raw `^\s*${guardedVar}\s*=(?!=)`);
        const funcEnd = pythonEnclosingDefEndLine(lines, i);
        for (let l = blockEnd + 2; l <= funcEnd; l++) {
            const lineText = lines[l - 1];
            if (!lineText || !varRe.test(lineText))
                continue;
            if (reassign.test(lineText))
                break;
            sanitizers.push({
                type: 'python_literal_membership_guard',
                method: 'if',
                line: l,
                sanitizes: [
                    'trust_boundary',
                    'sql_injection',
                    'command_injection',
                    'path_traversal',
                    'ssrf',
                    'ldap_injection',
                    'xpath_injection',
                    'log_injection',
                    'xss',
                    'open_redirect',
                    'external_taint_escape',
                ],
            });
        }
    }
    return sanitizers;
}
/**
 * Detect Python set-membership allow-list guards that should sanitize
 * `xss` flows (cognium-dev #216 Sprint 74 Pattern B, SSTI fixture).
 *
 * Pattern recognized:
 *
 *   t = request.args.get("t", "")
 *   if t not in ALLOWED:
 *       abort(403)
 *   env.from_string("{{ " + t + " }}").render()
 *
 * The existing `findPythonNetlocAllowlistGuardSanitizers` already
 * handles the source pattern but cannot list `xss` as a blanket
 * sanitizer (over-suppression risk: a different unguarded variable
 * later in the same handler would be incorrectly cleared). This
 * detector is variable-aware: it only emits an `xss` sanitizer on
 * lines that actually reference the guarded variable.
 */
function findPythonSetMembershipXssGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // `if <ident> not in <ALLOWLIST>:`
    const guardOpen = /^(\s*)if\s+([A-Za-z_][A-Za-z0-9_]*)\s+not\s+in\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*$/;
    const allowlistName = /^(?:[A-Z][A-Z0-9_]+|.*?(allowed|accepted|whitelist|permitted|valid|approved).*)$/i;
    const terminator = /\b(return|raise|abort\s*\(|sys\.exit\s*\()/;
    for (let i = 0; i < lines.length; i++) {
        const m = guardOpen.exec(lines[i]);
        if (!m)
            continue;
        const guardIndent = m[1].length;
        const guardedVar = m[2];
        const allowName = m[3];
        if (!allowlistName.test(allowName))
            continue;
        let bodyHasTerminator = false;
        let blockEnd = -1;
        const maxScan = Math.min(lines.length, i + 26);
        for (let j = i + 1; j < maxScan; j++) {
            const line = lines[j];
            if (line.trim() === '')
                continue;
            const indent = line.length - line.trimStart().length;
            if (indent <= guardIndent) {
                blockEnd = j - 1;
                break;
            }
            if (terminator.test(line))
                bodyHasTerminator = true;
        }
        if (blockEnd === -1)
            blockEnd = Math.min(lines.length - 1, i + 25);
        if (!bodyHasTerminator)
            continue;
        // Var-aware emission: only lines that reference the guarded var.
        const varRe = new RegExp(`\\b${guardedVar}\\b`);
        for (let l = blockEnd + 2; l <= lines.length; l++) {
            const lineText = lines[l - 1];
            if (!varRe.test(lineText))
                continue;
            sanitizers.push({
                type: 'python_set_membership_xss_guard',
                method: 'if',
                line: l,
                sanitizes: ['xss', 'external_taint_escape'],
            });
        }
    }
    return sanitizers;
}
/**
 * Detect the Python "reject-then-return" traversal guard (cognium-dev #4
 * residual-FP audit):
 *
 *   if '../' in name:
 *       return "File name must not include '../'"
 *   path = f'{BASE_DIR}/{name}'
 *   fd = open(path, 'rb')
 *
 * A guard that rejects the traversal token and leaves the function cannot be
 * followed by a traversal payload in that variable, so downstream `open()` /
 * `os.path.join()` uses of it are not CWE-22. This is the single largest FP
 * shape on OWASP BenchmarkPython (18 of 72 flow-level FPs, all pathtraver).
 *
 * Deliberately narrow, because an over-broad rule here erases real findings:
 *  - only the *reject* polarity (`if '<..>' in v:` + terminator). The inverse
 *    (`if '..' not in v:`) puts the safe path inside the block, which this
 *    line-keyed emission cannot express.
 *  - only `path_traversal` is sanitized. The guard says nothing about the
 *    value reaching a shell, a query, or a template.
 *  - the token must be a traversal token (`..`, `../`, `..\\`). A guard on
 *    some other substring is a different check with different guarantees.
 *
 * Known gap (accepted): a guard on the decoded string does not stop an
 * encoded payload (`..%2f`) if decoding happens *after* the check. The
 * benchmark shape decodes first, and the alternative — never crediting the
 * guard — is the status quo that produces the FPs.
 */
function findPythonTraversalRejectGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // `if '../' in <ident>:` — quote style, and the `..` / `../` / `..\` token.
    const guardOpen = /^(\s*)if\s+(['"])(\.\.[/\\]?)\2\s+in\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*$/;
    const terminator = /\b(return|raise|abort\s*\(|sys\.exit\s*\()/;
    for (let i = 0; i < lines.length; i++) {
        const m = guardOpen.exec(lines[i]);
        if (!m)
            continue;
        const guardIndent = m[1].length;
        const guardedVar = m[4];
        // Walk the guard body: it must leave the function on this path.
        let bodyHasTerminator = false;
        let blockEnd = -1;
        const maxScan = Math.min(lines.length, i + 26);
        for (let j = i + 1; j < maxScan; j++) {
            const line = lines[j];
            if (line.trim() === '')
                continue;
            const indent = line.length - line.trimStart().length;
            if (indent <= guardIndent) {
                blockEnd = j - 1;
                break;
            }
            if (terminator.test(line))
                bodyHasTerminator = true;
        }
        if (blockEnd === -1)
            blockEnd = Math.min(lines.length - 1, i + 25);
        if (!bodyHasTerminator)
            continue;
        // Var-aware emission from the first line after the guard block, following
        // one-hop derivations: `path = f'{BASE}/{name}'` makes `path` guarded too,
        // because the traversal token cannot be in `name`. Without this the credit
        // stops at the assignment line while the sink sits on the next one
        // (`open(path)`), which is precisely the benchmark shape.
        //
        // A later assignment that does NOT mention a guarded name clobbers it —
        // `path = request.args['p']` must not stay credited.
        const guarded = new Set([guardedVar]);
        const assignRe = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)\s*(.*)$/;
        const mentionsGuarded = (text) => {
            for (const name of guarded) {
                if (new RegExp(`\\b${name}\\b`).test(text))
                    return true;
            }
            return false;
        };
        for (let l = blockEnd + 2; l <= lines.length; l++) {
            const lineText = lines[l - 1];
            const assign = assignRe.exec(lineText);
            if (assign) {
                const target = assign[1];
                const rhs = assign[2];
                if (mentionsGuarded(rhs))
                    guarded.add(target);
                else if (target !== guardedVar)
                    guarded.delete(target);
            }
            if (!mentionsGuarded(lineText))
                continue;
            sanitizers.push({
                type: 'python_traversal_reject_guard',
                method: 'if',
                line: l,
                sanitizes: ['path_traversal'],
            });
        }
    }
    return sanitizers;
}
/**
 * Detect the Python "must be a plain string literal" validation guard
 * (cognium-dev #4 residual-FP audit):
 *
 *   if not bar.startswith("'") or not bar.endswith("'") or "'" in bar[1:-1]:
 *       return "Exec argument must be a plain string literal."
 *   exec(bar)
 *
 * Past that guard `bar` is a quoted literal whose interior contains no quote,
 * so `exec`/`eval` sees a string-literal expression and cannot be steered into
 * executing attacker code — there is no way to close the quote and append a
 * statement. This is the whole codeinj FP bucket on OWASP BenchmarkPython.
 *
 * All three clauses are required. Any two of them leave an escape: without the
 * interior check, `'a' + evil() + '` satisfies startswith/endswith while still
 * breaking out of the literal. Only `code_injection` is sanitized — proving a
 * value is a quoted literal says nothing about SQL, a path, or HTML, where the
 * quote characters themselves are the payload.
 */
function findPythonStringLiteralGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    const terminator = /\b(return|raise|abort\s*\(|sys\.exit\s*\()/;
    // Quote literal in Python source: '\'' , "'" , '"' , "\"".
    const Q = `(?:'(?:\\\\')'|"'"|'"'|"(?:\\\\")")`;
    for (let i = 0; i < lines.length; i++) {
        const guard = lines[i].match(new RegExp(`^(\\s*)if\\s+not\\s+([A-Za-z_][A-Za-z0-9_]*)\\.startswith\\(\\s*${Q}\\s*\\)` +
            `\\s+or\\s+not\\s+\\2\\.endswith\\(\\s*${Q}\\s*\\)` +
            `\\s+or\\s+${Q}\\s+in\\s+\\2\\[1:-1\\]\\s*:\\s*$`));
        if (!guard)
            continue;
        const guardIndent = guard[1].length;
        const guardedVar = guard[2];
        let bodyHasTerminator = false;
        let blockEnd = -1;
        const maxScan = Math.min(lines.length, i + 26);
        for (let j = i + 1; j < maxScan; j++) {
            const line = lines[j];
            if (line.trim() === '')
                continue;
            const indent = line.length - line.trimStart().length;
            if (indent <= guardIndent) {
                blockEnd = j - 1;
                break;
            }
            if (terminator.test(line))
                bodyHasTerminator = true;
        }
        if (blockEnd === -1)
            blockEnd = Math.min(lines.length - 1, i + 25);
        if (!bodyHasTerminator)
            continue;
        const varRe = new RegExp(`\\b${guardedVar}\\b`);
        for (let l = blockEnd + 2; l <= lines.length; l++) {
            if (!varRe.test(lines[l - 1]))
                continue;
            sanitizers.push({
                type: 'python_string_literal_guard',
                method: 'if',
                line: l,
                sanitizes: ['code_injection'],
            });
        }
    }
    return sanitizers;
}
/**
 * Detect a default-configured `xml.sax` parser being used to parse untrusted
 * XML (cognium-dev #4 residual-FP audit):
 *
 *   parser = xml.sax.make_parser()
 *   doc = xml.dom.minidom.parseString(bar, parser)     # NOT XXE
 *
 * versus the vulnerable form, which differs by one line:
 *
 *   parser = xml.sax.make_parser()
 *   parser.setFeature(xml.sax.handler.feature_external_ges, True)
 *   doc = xml.dom.minidom.parseString(bar, parser)     # XXE
 *
 * Since Python 3.7.1 (bpo-17239) `xml.sax` and `xml.dom.minidom` do not
 * process external entities unless `feature_external_ges` is switched on or a
 * custom `EntityResolver` is installed. Without one of those, untrusted XML
 * cannot pull in an external entity, so CWE-611 does not apply. Residual DoS
 * risk (billion laughs / quadratic blowup) is a different weakness, CWE-776,
 * and is unaffected by this gate.
 *
 * The check is per-parser-variable and file-scoped: if the parser is enabled
 * anywhere, reassigned, or passed somewhere this scan cannot follow, no
 * sanitizer is emitted and the sink stands. In the OWASP BenchmarkPython
 * corpus this separates all 8 XXE true positives (which set the feature) from
 * the 3 false positives (which do not) — both groups call the same API.
 */
function findPythonDefaultSaxParserXxeSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    const parserVars = new Set();
    for (const line of lines) {
        const made = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:xml\.)?sax\.make_parser\s*\(/);
        if (made)
            parserVars.add(made[1]);
    }
    if (parserVars.size === 0)
        return sanitizers;
    // Drop any parser that has entity processing switched on, gets a custom
    // resolver, or is rebound to something else.
    for (const line of lines) {
        for (const parser of [...parserVars]) {
            const enabled = new RegExp(`\\b${parser}\\.setFeature\\s*\\([^,]*external_(?:ges|pes)[^,]*,\\s*True\\s*\\)`);
            const resolver = new RegExp(`\\b${parser}\\.setEntityResolver\\s*\\(`);
            const rebound = new RegExp(`^\\s*${parser}\\s*=(?!=)`);
            if (enabled.test(line) || resolver.test(line))
                parserVars.delete(parser);
            else if (rebound.test(line) && !/make_parser\s*\(/.test(line))
                parserVars.delete(parser);
        }
    }
    if (parserVars.size === 0)
        return sanitizers;
    // Emit on parse calls that hand the XML to one of those parsers.
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const parseCall = /\b(?:minidom\.)?parseString\s*\(|\b(?:minidom\.)?parse\s*\(|\bsax\.parse(?:String)?\s*\(/;
        if (!parseCall.test(line))
            continue;
        const usesDefaultParser = [...parserVars].some(p => new RegExp(`\\b${p}\\b`).test(line));
        if (!usesDefaultParser)
            continue;
        sanitizers.push({
            type: 'python_default_sax_parser',
            method: 'make_parser',
            line: i + 1,
            sanitizes: ['xxe'],
        });
    }
    return sanitizers;
}
/**
 * Detect the parse-and-allowlist open-redirect guard (cognium-dev #4
 * residual-FP audit):
 *
 *   url = urllib.parse.urlparse(bar)
 *   if url.netloc not in ['google.com'] or url.scheme != 'https':
 *       return "Invalid URL."
 *   return flask.redirect(bar)
 *
 * Past the guard the target's host is one of a fixed set, which is the
 * canonical CWE-601 mitigation — an attacker cannot steer the redirect
 * off-site. Requires the reject polarity with a terminator, a `netloc`
 * membership test against a literal collection, and a `urlparse` whose
 * argument is the value later redirected to.
 *
 * Only `open_redirect` is sanitized: knowing the host is allow-listed says
 * nothing about the path or query, so SSRF and injection sinks are untouched.
 */
function findPythonUrlAllowlistRedirectSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // `url = urlparse(bar)` → parsed name maps back to the raw URL variable.
    const parsedFrom = new Map();
    for (const line of lines) {
        const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:urllib\.parse\.)?urlparse\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)/);
        if (m)
            parsedFrom.set(m[1], m[2]);
    }
    if (parsedFrom.size === 0)
        return sanitizers;
    const terminator = /\b(return|raise|abort\s*\(|sys\.exit\s*\()/;
    for (let i = 0; i < lines.length; i++) {
        const guard = lines[i].match(/^(\s*)if\s+([A-Za-z_][A-Za-z0-9_]*)\.netloc\s+not\s+in\s+[[({]/);
        if (!guard)
            continue;
        const guardIndent = guard[1].length;
        const rawVar = parsedFrom.get(guard[2]);
        if (!rawVar)
            continue;
        let bodyHasTerminator = false;
        let blockEnd = -1;
        const maxScan = Math.min(lines.length, i + 26);
        for (let j = i + 1; j < maxScan; j++) {
            const line = lines[j];
            if (line.trim() === '')
                continue;
            const indent = line.length - line.trimStart().length;
            if (indent <= guardIndent) {
                blockEnd = j - 1;
                break;
            }
            if (terminator.test(line))
                bodyHasTerminator = true;
        }
        if (blockEnd === -1)
            blockEnd = Math.min(lines.length - 1, i + 25);
        if (!bodyHasTerminator)
            continue;
        const varRe = new RegExp(`\\b${rawVar}\\b`);
        for (let l = blockEnd + 2; l <= lines.length; l++) {
            if (!varRe.test(lines[l - 1]))
                continue;
            sanitizers.push({
                type: 'python_url_allowlist_guard',
                method: 'if',
                line: l,
                sanitizes: ['open_redirect'],
            });
        }
    }
    return sanitizers;
}
/**
 * Detect Python `defusedxml` import-alias usage as xxe sanitizer
 * (cognium-dev #216 Sprint 74 Pattern B).
 *
 * defusedxml is the canonical Python defense against XML External
 * Entity (CWE-611) attacks — its parsers reject DTD and entity
 * expansion by design. Recognize three import shapes:
 *
 *   import defusedxml.ElementTree as ET
 *   from defusedxml.ElementTree import fromstring
 *   import defusedxml as DX
 *
 * For every line that calls `<alias>.<method>(...)` (module-alias
 * shape) or bare `<name>(...)` (from-import shape) emit a sanitizer
 * with `sanitizes: ['xxe', 'external_taint_escape']`.
 */
function findPythonDefusedXmlSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // Aliases bound to a defusedxml.* module (or defusedxml itself).
    const moduleAliases = new Set();
    // Names imported FROM defusedxml.*.
    const fromNames = new Set();
    const importAs = /^\s*import\s+defusedxml(?:\.[A-Za-z_][A-Za-z0-9_.]*)?\s+as\s+([A-Za-z_][A-Za-z0-9_]*)\s*$/;
    const importBare = /^\s*import\s+defusedxml(?:\.([A-Za-z_][A-Za-z0-9_.]*))?\s*$/;
    const fromImport = /^\s*from\s+defusedxml(?:\.[A-Za-z_][A-Za-z0-9_.]*)?\s+import\s+(.+)$/;
    for (const raw of lines) {
        const line = raw.replace(/#.*$/, '');
        let m;
        if ((m = importAs.exec(line))) {
            moduleAliases.add(m[1]);
            continue;
        }
        if ((m = importBare.exec(line))) {
            // `import defusedxml.ElementTree` → callers use full
            // `defusedxml.ElementTree.fromstring`. Bind the leaf segment
            // when present, else `defusedxml`.
            if (m[1]) {
                moduleAliases.add(m[1].split('.').pop());
            }
            moduleAliases.add('defusedxml');
            continue;
        }
        if ((m = fromImport.exec(line))) {
            const items = m[1].split(',');
            for (const item of items) {
                const trimmed = item.trim().replace(/[()\\]/g, '');
                if (!trimmed)
                    continue;
                const asMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s+as\s+([A-Za-z_][A-Za-z0-9_]*)$/.exec(trimmed);
                if (asMatch) {
                    fromNames.add(asMatch[2]);
                }
                else if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)) {
                    fromNames.add(trimmed);
                }
            }
        }
    }
    if (moduleAliases.size === 0 && fromNames.size === 0)
        return sanitizers;
    // Emit per-line sanitizers at each call site.
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        // Skip import lines themselves.
        if (/^\s*(?:import|from)\s+/.test(line))
            continue;
        let matched = false;
        for (const alias of moduleAliases) {
            const re = new RegExp(`\\b${alias}\\s*\\.\\s*[A-Za-z_][A-Za-z0-9_]*\\s*\\(`);
            if (re.test(line)) {
                matched = true;
                break;
            }
        }
        if (!matched) {
            for (const name of fromNames) {
                const re = new RegExp(`\\b${name}\\s*\\(`);
                if (re.test(line)) {
                    matched = true;
                    break;
                }
            }
        }
        if (!matched)
            continue;
        sanitizers.push({
            type: 'python_defusedxml_import',
            method: 'defusedxml',
            line: i + 1,
            sanitizes: ['xxe', 'external_taint_escape'],
        });
    }
    return sanitizers;
}
/**
 * PAT-INFO-01 safe mirror (cognium-dev #816): `HttpResponse` body built with
 * `format!` interpolates only `web::Query` / `.get(...)` values — no `env::var`.
 * Credits the sink so CWE-200-style response leaks stay on env-backed TP controls.
 */
function findRustPatInfoHttpOnlyResponseSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    const bodyFormatRe = /HttpResponse::\w+\(\)\s*\.\s*body\s*\(\s*format!\s*\(/;
    const envBindRe = /(?:^|[^:])env::var\s*\(|std::env::/;
    const httpGetRe = /\.get\s*\(\s*"[^"]+"\s*\)/;
    const letVarRe = (v) => new RegExp(String.raw `^\s*let\s+(?:mut\s+)?${v}\s*=`);
    for (let i = 0; i < lines.length; i++) {
        const sinkLine = lines[i];
        if (!bodyFormatRe.test(sinkLine))
            continue;
        if (envBindRe.test(sinkLine))
            continue;
        const varRefs = [
            ...sinkLine.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g),
        ].map((m) => m[1]);
        if (varRefs.length === 0)
            continue;
        let allHttpOnly = true;
        for (const v of varRefs) {
            let sawBinding = false;
            let boundEnv = false;
            let boundHttp = false;
            for (let j = i - 1; j >= Math.max(0, i - 24); j--) {
                const line = lines[j];
                if (!letVarRe(v).test(line))
                    continue;
                sawBinding = true;
                if (envBindRe.test(line))
                    boundEnv = true;
                if (httpGetRe.test(line))
                    boundHttp = true;
                break;
            }
            if (!sawBinding || boundEnv || !boundHttp) {
                allHttpOnly = false;
                break;
            }
        }
        if (!allHttpOnly)
            continue;
        sanitizers.push({
            type: 'rust_pat_info_http_only_body',
            method: 'format',
            line: i + 1,
            sanitizes: [
                'xss',
                'external_taint_escape',
                'open_redirect',
                'log_injection',
                'format_string',
            ],
        });
    }
    return sanitizers;
}
/**
 * Rust `const SLICE: &[&str] = &["a", "b"]` membership reject guard
 * (cognium-dev #816 PAT-TRUST-01; Python twin #563).
 *
 *   if !THEMES.contains(&theme.as_str()) {
 *       return HttpResponse::BadRequest().finish();
 *   }
 *   session.insert("theme", theme)
 */
function collectRustConstStrSliceNames(code) {
    const names = new Set();
    const re = /^\s*const\s+([A-Z][A-Z0-9_]*)\s*:\s*&\s*\[\s*&\s*str\s*\]\s*=\s*&\s*\[([^\]]*)\]\s*;/;
    for (const line of code.split('\n')) {
        const m = re.exec(line);
        if (!m)
            continue;
        const inner = m[2].trim();
        if (!inner) {
            names.add(m[1]);
            continue;
        }
        const elems = inner.split(',').map(s => s.trim()).filter(Boolean);
        if (elems.every(e => /^"(?:[^"\\]|\\.)*"$/.test(e)))
            names.add(m[1]);
    }
    return names;
}
function findRustConstSliceMembershipGuardSanitizers(code) {
    const sanitizers = [];
    const slices = collectRustConstStrSliceNames(code);
    if (slices.size === 0)
        return sanitizers;
    const lines = code.split('\n');
    const guardOpen = /^\s*if\s+!\s*([A-Z][A-Z0-9_]*)\s*\.\s*contains\s*\(\s*&\s*([A-Za-z_]\w*)(?:\s*\.\s*as_str\s*\(\s*\))?\s*\)\s*\{?\s*$/;
    const terminator = /\b(?:return\s+HttpResponse::|return\s+StatusCode::|return\s+Err\s*\(|panic!\s*\()/;
    for (let i = 0; i < lines.length; i++) {
        const m = guardOpen.exec(lines[i]);
        if (!m)
            continue;
        const sliceName = m[1];
        const guardedVar = m[2];
        if (!slices.has(sliceName))
            continue;
        let depth = 0;
        for (const ch of lines[i]) {
            if (ch === '{')
                depth++;
            else if (ch === '}')
                depth--;
        }
        let closeLine = i;
        let bodyHasTerminator = terminator.test(lines[i]);
        if (depth > 0) {
            for (let j = i + 1; j < Math.min(lines.length, i + 26); j++) {
                if (terminator.test(lines[j]))
                    bodyHasTerminator = true;
                for (const ch of lines[j]) {
                    if (ch === '{')
                        depth++;
                    else if (ch === '}')
                        depth--;
                }
                if (depth === 0) {
                    closeLine = j;
                    break;
                }
            }
        }
        if (!bodyHasTerminator)
            continue;
        const varRe = new RegExp(String.raw `\b${guardedVar}\b`);
        const reassign = new RegExp(String.raw `^\s*(?:let\s+)?(?:mut\s+)?${guardedVar}\s*=(?!=)`);
        for (let l = closeLine + 2; l <= lines.length; l++) {
            const lineText = lines[l - 1];
            if (!lineText || !varRe.test(lineText))
                continue;
            if (reassign.test(lineText))
                break;
            sanitizers.push({
                type: 'rust_const_slice_membership_guard',
                method: 'if',
                line: l,
                sanitizes: [
                    'trust_boundary',
                    'external_taint_escape',
                    'xss',
                    'open_redirect',
                    'ssrf',
                    'command_injection',
                ],
            });
        }
    }
    return sanitizers;
}
/**
 * Detect Rust HashSet/HashMap host allow-list guards (cognium-dev #115 FP-23).
 *
 * Pattern recognized:
 *
 *   if !ALLOWED.contains(&host) {
 *       return Ok(HttpResponse::Forbidden().finish());
 *   }
 *
 * Or `!allowed.contains_key(&host)` for HashMap. Set/map identifier must
 * pass the allow-list name heuristic. Body must contain a terminator
 * (return / Err( / panic!). Emits per-line sanitizers downstream.
 */
function findRustSetAllowlistGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // `if !<setName>.(contains|contains_key)(<arg>) {`
    const guardOpen = /^\s*if\s+!\s*([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*(?:contains|contains_key)\s*\(/;
    const allowlistName = /^(?:[A-Z][A-Z0-9_]+|.*?(allowed|accepted|whitelist|permitted|valid|approved).*)$/i;
    const terminator = /\b(return|Err\s*\(|panic!\s*\(|HttpResponse::(?:Forbidden|BadRequest|Unauthorized))/;
    for (let i = 0; i < lines.length; i++) {
        const m = guardOpen.exec(lines[i]);
        if (!m)
            continue;
        const setName = m[1];
        if (!allowlistName.test(setName))
            continue;
        // Find matching `}` via brace depth tracking.
        let depth = 0;
        // Count braces on guard line first to seed depth.
        for (const ch of lines[i]) {
            if (ch === '{')
                depth++;
            else if (ch === '}')
                depth--;
        }
        if (depth <= 0)
            continue; // No opening brace on guard line, skip.
        let closeLine = -1;
        let bodyHasTerminator = false;
        const maxScan = Math.min(lines.length, i + 26);
        for (let j = i + 1; j < maxScan; j++) {
            const line = lines[j];
            if (terminator.test(line))
                bodyHasTerminator = true;
            for (const ch of line) {
                if (ch === '{')
                    depth++;
                else if (ch === '}')
                    depth--;
            }
            if (depth === 0) {
                closeLine = j;
                break;
            }
        }
        if (closeLine === -1 || !bodyHasTerminator)
            continue;
        for (let l = closeLine + 2; l <= lines.length; l++) {
            sanitizers.push({
                type: 'rust_set_allowlist_guard',
                method: 'if',
                line: l,
                sanitizes: [
                    'ssrf',
                    'open_redirect',
                    'command_injection',
                    'external_taint_escape',
                ],
            });
        }
    }
    return sanitizers;
}
/**
 * Detect Rust path-prefix guards using `canonicalize()` /
 * `starts_with()` (cognium-dev #115 FP-22).
 *
 * Pattern recognized:
 *
 *   let canonical = base.join(name).canonicalize()?;
 *   if !canonical.starts_with(&ROOT) {
 *       return Err(...);
 *   }
 *   fs::read(canonical)  // safe — bound to ROOT
 *
 * Conservative: require an explicit `if !x.starts_with(&Y) { ... }` shape
 * with a body terminator. The receiver `x` need not be named
 * `canonical` — `.canonicalize()?.starts_with(...)` chains also match.
 *
 * Emits per-line sanitizers downstream of the guard close brace.
 */
function findRustCanonicalizeGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // `if !<expr>.starts_with(<arg>)` — match the negated prefix check.
    // The expr may be a simple ident or a chain like `x.canonicalize()?`.
    const guardOpen = /^\s*if\s+!\s*[A-Za-z_][\w?.()&]*\.starts_with\s*\(/;
    const terminator = /\b(return|Err\s*\(|panic!\s*\(|HttpResponse::(?:Forbidden|BadRequest|Unauthorized|NotFound))/;
    for (let i = 0; i < lines.length; i++) {
        if (!guardOpen.test(lines[i]))
            continue;
        let depth = 0;
        for (const ch of lines[i]) {
            if (ch === '{')
                depth++;
            else if (ch === '}')
                depth--;
        }
        if (depth <= 0)
            continue;
        let closeLine = -1;
        let bodyHasTerminator = false;
        const maxScan = Math.min(lines.length, i + 26);
        for (let j = i + 1; j < maxScan; j++) {
            const line = lines[j];
            if (terminator.test(line))
                bodyHasTerminator = true;
            for (const ch of line) {
                if (ch === '{')
                    depth++;
                else if (ch === '}')
                    depth--;
            }
            if (depth === 0) {
                closeLine = j;
                break;
            }
        }
        if (closeLine === -1 || !bodyHasTerminator)
            continue;
        for (let l = closeLine + 2; l <= lines.length; l++) {
            sanitizers.push({
                type: 'rust_canonicalize_guard',
                method: 'if',
                line: l,
                sanitizes: [
                    'path_traversal',
                    'xss',
                    'ssrf',
                    'external_taint_escape',
                ],
            });
        }
    }
    return sanitizers;
}
// ---------------------------------------------------------------------------
// Sprint 73 (#216 Pattern A + B) — JS/Java safe-handler sanitizer
// recognition for the synthetic `external_taint_escape` (CWE-668) fallback
// flow, plus JS user-defined wrapper-function recognition for `xss` /
// `log_injection`.
//
// Suppression mechanism: `taint-propagation-pass.ts:198-232` already
// filters ETE flows when ANY sanitizer between source and sink lists
// `external_taint_escape` in its `sanitizes` array. These detectors emit
// the sanitizer entries so the existing filter can do its job.
//
// Conservative scoping: each detector restricts `sanitizes` to the
// minimum justifiable set so configured (real) sinks are unaffected.
// ---------------------------------------------------------------------------
/**
 * Java: Jackson `mapper.readValue(...)` and Gson `gson.fromJson(...)`
 * construct typed POJOs from JSON. Without `enableDefaultTyping` they
 * cannot instantiate attacker-chosen classes, so the synthetic ETE
 * fallback over-fires. The configured `deserialization` sink remains
 * unaffected (different sink_type, gated at the sink line).
 */
function findJavaSafeJsonParseSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    const safeParse = /\.(?:readValue|fromJson)\s*\(/;
    for (let i = 0; i < lines.length; i++) {
        if (!safeParse.test(lines[i]))
            continue;
        sanitizers.push({
            type: 'java_safe_json_parse',
            method: 'readValue',
            line: i + 1,
            sanitizes: ['external_taint_escape'],
        });
    }
    return sanitizers;
}
/**
 * JS: `JSON.parse(...)` produces only primitives / plain objects. It
 * cannot execute code (unlike `eval` / `Function` / `vm.runInNewContext`,
 * which remain configured sinks).
 */
function findJsSafeJsonParseSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    const safeParse = /\bJSON\.parse\s*\(/;
    for (let i = 0; i < lines.length; i++) {
        if (!safeParse.test(lines[i]))
            continue;
        sanitizers.push({
            type: 'js_safe_json_parse',
            method: 'JSON.parse',
            line: i + 1,
            sanitizes: ['external_taint_escape'],
        });
    }
    return sanitizers;
}
/**
 * JS: one-way crypto hashes destroy original content. Bcrypt/argon2/
 * scrypt/createHash...digest cannot be reversed. The `weak-password-hash`
 * rule fires independently for MD5/SHA1 algorithms.
 */
function findJsCryptoHashSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // bcrypt.hash(...) / bcrypt.hashSync(...)
    // argon2.hash(...)
    // crypto.scrypt(...) / crypto.scryptSync(...)
    // crypto.createHash(...) / hash.digest(...)
    const hashCall = /\b(?:bcrypt|argon2)\s*\.\s*hash(?:Sync)?\s*\(|\bcrypto\s*\.\s*(?:scrypt(?:Sync)?|createHash)\s*\(|\.digest\s*\(/;
    for (let i = 0; i < lines.length; i++) {
        if (!hashCall.test(lines[i]))
            continue;
        sanitizers.push({
            type: 'js_crypto_hash',
            method: 'hash',
            line: i + 1,
            sanitizes: ['external_taint_escape'],
        });
    }
    return sanitizers;
}
/**
 * JS: Excel-formula-injection sanitizer. Prepending a literal single
 * quote (`'`) to a CSV cell prevents Excel/LibreOffice from interpreting
 * the value as a formula. Scoped to ETE only — the `'` prefix does NOT
 * mitigate xss, command_injection, sql_injection, etc.
 */
function findJsCsvFormulaPrefixSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // Template literal `'${x}...` — leading `'` inside backticks.
    const tickPrefix = /`'\$\{/;
    // Concat form  "'" + x  or  '\'' + x
    const concatPrefix = /["']\\?'["']\s*\+\s*[A-Za-z_]/;
    for (let i = 0; i < lines.length; i++) {
        if (tickPrefix.test(lines[i]) || concatPrefix.test(lines[i])) {
            sanitizers.push({
                type: 'js_csv_formula_prefix',
                method: "'-prefix",
                line: i + 1,
                sanitizes: ['external_taint_escape'],
            });
        }
    }
    return sanitizers;
}
/**
 * JS: user-defined wrapper functions that perform a `.replace(...)`
 * against a recognizable threat-character class. Two-pass:
 *
 *   1. Discover wrappers — `function NAME(...) { ... .replace(/.../...) }`
 *      or arrow form `const NAME = (...) => { ... .replace(...) }`.
 *      Classify by the character class:
 *        - `[&<>"']` → xss + external_taint_escape
 *        - `[\r\n\t]` → log_injection + external_taint_escape
 *   2. For every call site `NAME(...)`, emit a sanitizer at that line
 *      listing the wrapper's kinds.
 *
 * Conservative: requires explicit `.replace` against a recognizable
 * threat-set. Custom wrappers using different escape strategies (e.g.
 * URL encode) are not yet covered.
 */
/** Return expression of a small JS wrapper (function or arrow) for #562 chain verdict. */
function jsWrapperBodyReplaceChainText(body) {
    const returnM = /\breturn\s+([^;}\n]+)/.exec(body);
    if (returnM)
        return returnM[1].trim();
    const arrowM = /=>\s*([^;}\n]+)/.exec(body);
    if (arrowM)
        return arrowM[1].trim();
    return null;
}
function findJsWrapperFunctionSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    const wrappers = new Map();
    const fnDeclRe = /\bfunction\s+([A-Za-z_]\w*)\s*\(/;
    const arrowDeclRe = /\b(?:const|let|var)\s+([A-Za-z_]\w*)\s*=\s*(?:\([^)]*\)|[A-Za-z_]\w*)\s*=>/;
    // Threat-char classes — must appear inside a .replace(/.../, ...) call.
    const xssCharClass = /\.replace\s*\(\s*\/[^/]*[&<>"'][^/]*\//;
    const crlfCharClass = /\.replace\s*\(\s*\/[^/]*(?:\\r|\\n|\\t)[^/]*\//;
    for (let i = 0; i < lines.length; i++) {
        const m = fnDeclRe.exec(lines[i]) ?? arrowDeclRe.exec(lines[i]);
        if (!m)
            continue;
        const name = m[1];
        // Scan up to 8 lines for the body's .replace(...) call.
        const body = lines.slice(i, Math.min(lines.length, i + 8)).join('\n');
        const kinds = new Set();
        if (xssCharClass.test(body)) {
            kinds.add('xss');
            kinds.add('external_taint_escape');
        }
        if (crlfCharClass.test(body)) {
            const chainText = jsWrapperBodyReplaceChainText(body);
            const verdict = chainText ? jsReplaceChainVerdict(chainText) : 'undecided';
            // #562 / #605: LF-only or CRLF-pair-only strips must not credit log_injection.
            if (verdict !== 'leaves-crlf') {
                kinds.add('log_injection');
                kinds.add('external_taint_escape');
            }
        }
        if (kinds.size > 0)
            wrappers.set(name, kinds);
    }
    if (wrappers.size === 0)
        return sanitizers;
    // A `<` in the replace pattern is not enough: the helper must escape the
    // characters that matter where its result is written (`<` and `>` in element
    // content, also `"` and `'` in an attribute value).
    const escapes = new Map();
    for (const [name, kinds] of wrappers) {
        if (kinds.has('xss'))
            escapes.set(name, jsHelperHtmlEscape(code, name));
    }
    for (let i = 0; i < lines.length; i++) {
        for (const [name, kinds] of wrappers) {
            // Skip the declaration line itself.
            const declSelf = new RegExp(`\\b(?:function|const|let|var)\\s+${name}\\b`);
            if (declSelf.test(lines[i]))
                continue;
            const callRe = new RegExp(`\\b${name}\\s*\\(`);
            const call = callRe.exec(lines[i]);
            if (!call)
                continue;
            const escape = escapes.get(name);
            const cleansHtml = escape === undefined || jsHelperCleansHtmlAt(escape, jsTextBeforeCall(lines, i + 1, call.index));
            const sanitizes = cleansHtml ? [...kinds] : [...kinds].filter(k => k !== 'xss');
            if (sanitizes.length === 0 || (sanitizes.length === 1 && sanitizes[0] === 'external_taint_escape' && !kinds.has('log_injection')))
                continue;
            sanitizers.push({
                type: 'js_wrapper_function',
                method: name,
                line: i + 1,
                sanitizes,
            });
        }
    }
    return sanitizers;
}
/**
 * JS/TS: SSRF allow-list guard sanitizer (cognium-dev #216 Sprint 75
 * Pattern D).
 *
 * Pattern recognized:
 *
 *   const ALLOWED = new Set(['api.example.com', 'cdn.example.com']);
 *   const url = new URL(req.query.target);
 *   if (!ALLOWED.has(url.hostname)) {
 *       return res.status(400).send('blocked');
 *   }
 *   fetch(url);            // safe — host is one of N fixed strings
 *
 * Or the bare-host shape:
 *
 *   const ALLOWED_HOSTS = ['api.example.com'];
 *   const host = req.query.host;
 *   if (!ALLOWED_HOSTS.includes(host)) {
 *       return res.status(400).end();
 *   }
 *   fetch(`https://${host}/data`);
 *
 * Set-membership against a fixed allow-list proves the value is byte-
 * identical to one of N developer-chosen literals. The detector is
 * **variable-aware**: it captures the guarded variable name AND any
 * upstream aliases (`new URL(<v>).hostname` / `.host`) and only emits
 * sanitizers on subsequent lines in the same block that reference one
 * of those names. This prevents over-suppressing an unrelated unguarded
 * variable later in the same handler (Sprint 74 TP-2 lesson).
 *
 * Existing `sink-filter-pass.ts:775-812` Stage 8 guard handles
 * `open_redirect` / `crlf` at the sink line; this detector expands the
 * mechanism to `ssrf` via the language-sources sanitizer path.
 *
 * Conservative shape:
 *   - guard call must be `<ALLOW>.has(<v>)` or `<ALLOW>.includes(<v>)`
 *     or `<ALLOW>.indexOf(<v>) < 0` (negation `!` or `< 0` required)
 *   - <ALLOW> identifier matches UPPER_SNAKE or allowed|whitelist|...
 *   - body must contain a terminator (return / throw / res.status...end)
 *   - String#includes substring check (`host.includes('example.com')`)
 *     does NOT qualify — TP-2 control proves this.
 */
function findJsSsrfAllowlistGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // Build alias map: `const <v> = new URL(<src>).hostname` (or .host).
    // Maps alias name → source identifier (e.g. `url` → req.query.target chain).
    // For the SSRF detector we only need the alias name itself so a Set is
    // sufficient — once an alias is allow-list-checked, the original `new URL`
    // expression input is also considered guarded by transitivity through it.
    const urlAliasToHostAlias = new Map();
    const urlAliasDecl = /\b(?:const|let|var)\s+([A-Za-z_]\w*)\s*=\s*new\s+URL\s*\(\s*([A-Za-z_][\w.[\]'"`]*)\s*\)/;
    const hostAliasDecl = /\b(?:const|let|var)\s+([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\.(?:hostname|host)\b/;
    // alias → upstream url-alias
    const hostFromUrl = new Map();
    for (const line of lines) {
        const ua = urlAliasDecl.exec(line);
        if (ua)
            urlAliasToHostAlias.set(ua[1], ua[2]);
        const ha = hostAliasDecl.exec(line);
        if (ha)
            hostFromUrl.set(ha[1], ha[2]);
    }
    // `ALLOW.has(<v>)`, `ALLOW.includes(<v>)`, `ALLOW.indexOf(<v>)`
    // (with leading `!` for has/includes, or `< 0` for indexOf).
    const allowlistName = /^(?:[A-Z][A-Z0-9_]+|.*?(allowed|accepted|whitelist|permitted|valid|approved).*)$/i;
    const guardHas = /if\s*\(\s*!\s*([A-Za-z_]\w*)\s*\.\s*(?:has|includes)\s*\(\s*([A-Za-z_]\w*)(?:\s*\.\s*(?:hostname|host))?\s*\)\s*\)/;
    const guardIndexOf = /if\s*\(\s*([A-Za-z_]\w*)\s*\.\s*indexOf\s*\(\s*([A-Za-z_]\w*)(?:\s*\.\s*(?:hostname|host))?\s*\)\s*<\s*0\s*\)/;
    const terminator = /\b(return|throw|res\s*\.\s*status\s*\([^)]*\)\s*\.\s*(?:send|end|json)\s*\()/;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        let m = guardHas.exec(line);
        let allow = null;
        let guardedVar = null;
        if (m) {
            allow = m[1];
            guardedVar = m[2];
        }
        else {
            m = guardIndexOf.exec(line);
            if (m) {
                allow = m[1];
                guardedVar = m[2];
            }
        }
        if (!allow || !guardedVar)
            continue;
        if (!allowlistName.test(allow))
            continue;
        // Find the guard block opening brace and matching close.
        // The brace may be on the same line (`if (...) {`) or the next.
        // We scan forward for a body terminator within ~25 lines.
        let bodyHasTerminator = false;
        let blockEnd = -1;
        const maxScan = Math.min(lines.length, i + 26);
        // Naive brace tracking: count `{` and `}` starting at the guard line.
        let braceDepth = 0;
        let started = false;
        for (let j = i; j < maxScan; j++) {
            const ln = lines[j];
            for (const ch of ln) {
                if (ch === '{') {
                    braceDepth++;
                    started = true;
                }
                else if (ch === '}') {
                    braceDepth--;
                    if (started && braceDepth === 0) {
                        blockEnd = j;
                        break;
                    }
                }
            }
            if (started && j > i && terminator.test(ln))
                bodyHasTerminator = true;
            if (blockEnd !== -1)
                break;
        }
        if (!started)
            continue;
        if (blockEnd === -1)
            continue;
        if (!bodyHasTerminator)
            continue;
        // Build set of names whose subsequent references are sanitized.
        // Start with guardedVar. When the inline guard reads `.hostname` /
        // `.host` of a known `new URL(<src>)` alias, guardedVar IS the url
        // alias itself (captured by `([A-Za-z_]\w*)` before `(?:\.hostname)?`),
        // so `fetch(url)` later naturally matches.
        const safeNames = new Set([guardedVar]);
        // If guardedVar is itself a host-alias declared as `const h = u.hostname`,
        // the upstream url alias is also safe.
        if (hostFromUrl.has(guardedVar)) {
            safeNames.add(hostFromUrl.get(guardedVar));
        }
        // If guardedVar IS a url alias, any host-alias derived from it is safe.
        for (const [hostName, urlName] of hostFromUrl) {
            if (urlName === guardedVar)
                safeNames.add(hostName);
        }
        // Silence unused-var lint for the upstream-url map: it is intentionally
        // built but not directly consulted in the current emission path
        // (guardedVar covers the url alias because the guard regex matches the
        // url identifier itself when `.hostname` is the inline accessor).
        void urlAliasToHostAlias;
        const refRes = [...safeNames].map((n) => new RegExp(`\\b${n}\\b`));
        // Var-aware emission: lines after the guard block referencing one of
        // the safe names get a sanitizer.
        for (let l = blockEnd + 2; l <= lines.length; l++) {
            const lineText = lines[l - 1];
            if (!refRes.some((re) => re.test(lineText)))
                continue;
            sanitizers.push({
                type: 'js_ssrf_allowlist_guard',
                method: 'if',
                line: l,
                sanitizes: ['ssrf', 'external_taint_escape'],
            });
        }
    }
    return sanitizers;
}
/**
 * JS/TS: custom-wrapper SSRF allow-list (flow-combo c08 / #1244).
 *
 * Recognizes helpers that validate `new URL(param).hostname` against a
 * fixed allow-list (`ALLOWED.has` / `includes`) and return the same param,
 * e.g. flow-sanitize `custom_wrapper` clean probes.
 */
function findJsSsrfAllowlistWrapperSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    const fnDeclRe = /\bfunction\s+([A-Za-z_]\w*)\s*\(\s*([A-Za-z_]\w*)\s*\)/;
    const arrowDeclRe = /\b(?:const|let|var)\s+([A-Za-z_]\w*)\s*=\s*\(\s*([A-Za-z_]\w*)\s*\)\s*=>/;
    const allowlistName = /^(?:[A-Z][A-Z0-9_]+|.*?(allowed|accepted|whitelist|permitted|valid|approved).*)$/i;
    const allowGuard = /!\s*([A-Za-z_]\w*)\s*\.\s*(?:has|includes)\s*\(/;
    const wrappers = new Set();
    for (let i = 0; i < lines.length; i++) {
        const m = fnDeclRe.exec(lines[i]) ?? arrowDeclRe.exec(lines[i]);
        if (!m)
            continue;
        const name = m[1];
        const param = m[2];
        const body = lines.slice(i, Math.min(lines.length, i + 12)).join('\n');
        if (!new RegExp(`new\\s+URL\\s*\\(\\s*${param}\\b`).test(body))
            continue;
        const gm = allowGuard.exec(body);
        if (!gm || !allowlistName.test(gm[1]))
            continue;
        if (!/\b(?:throw|return)\b/.test(body))
            continue;
        if (!new RegExp(`\\breturn\\s+${param}\\b`).test(body))
            continue;
        wrappers.add(name);
    }
    for (const name of wrappers) {
        for (let i = 0; i < lines.length; i++) {
            const declSelf = new RegExp(`\\b(?:function|const|let|var)\\s+${name}\\b`);
            if (declSelf.test(lines[i]))
                continue;
            if (!new RegExp(`\\b${name}\\s*\\(`).test(lines[i]))
                continue;
            sanitizers.push({
                type: 'js_ssrf_allowlist_wrapper',
                method: name,
                line: i + 1,
                sanitizes: ['ssrf', 'external_taint_escape'],
            });
        }
    }
    return sanitizers;
}
/**
 * JS/TS: argv-form `execFile`/`spawn`/`execFileSync`/`spawnSync` with
 * a string-literal program and an array literal argv (cognium-dev #216
 * Sprint 77b Pattern X).
 *
 * Pattern recognized:
 *
 *   execFile('echo', ['--', arg], () => {});
 *   spawn('grep', ['--', pattern, '/var/log/app.log']);
 *   execFileSync('cat', [path]);
 *
 * Argv-form exec with a string-literal program splits arguments into
 * the argv slot with no shell interpretation, so a tainted argv element
 * cannot smuggle shell metacharacters into a separate command.
 *
 * The shell-via-argv form `execFile('sh', ['-c', tainted])` is excluded
 * since `-c` re-enables shell parsing of the subsequent argv slot, and so is
 * a program that runs its argv as a command (`ssh`, `sudo`, `docker`, …;
 * cognium-dev#1066). A
 * tainted-program slot `execFile(prog, [arg])` is NOT matched (TP-2
 * control), nor is the single-string `exec("cmd " + arg)` form (TP-1
 * control — `exec` itself spawns a shell regardless).
 *
 * Emits a `command_injection` + `external_taint_escape` sanitizer at
 * that line.
 */
function findJsArgvFormExecSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // execFile/spawn (+Sync) with a string-literal program and array argv.
    // Quoted program slot, then comma, then `[`.
    const argvExecRe = /\b(?:execFile|spawn)(?:Sync)?\s*\(\s*(?:'[^']*'|"[^"]*"|`[^`]*`)\s*,\s*\[/;
    // Shell-via-argv exclusion: program is sh/bash/etc. (possibly with a
    // leading path like /bin/ or /usr/bin/) AND first argv is "-c".
    const shellArgvRe = /\b(?:execFile|spawn)(?:Sync)?\s*\(\s*['"`](?:[\w./-]*\/)?(?:sh|bash|zsh|ksh|dash|cmd(?:\.exe)?|powershell|pwsh)['"`]\s*,\s*\[\s*['"`]-c['"`]/;
    for (let i = 0; i < lines.length; i++) {
        const text = lines[i];
        if (!argvExecRe.test(text))
            continue;
        if (shellArgvRe.test(text))
            continue;
        // #1066: ssh / sudo / docker / xargs / … run their argv as a command.
        const prog = /\b(?:execFile|spawn)(?:Sync)?\s*\(\s*(['"`])([^'"`]*)\1/.exec(text);
        if (prog && runsArgvAsCommand(prog[2]))
            continue;
        // `shell: true` joins program and argv into a shell command line,
        // and an interpolated template program is not a fixed program.
        if (SHELL_OPTION_ON.test(text) || (prog && prog[1] === '`' && prog[2].includes('${')))
            continue;
        sanitizers.push({
            type: 'js_argv_form_exec',
            method: 'execFile',
            line: i + 1,
            sanitizes: ['command_injection', 'external_taint_escape'],
        });
    }
    return sanitizers;
}
/**
 * JS/TS: parameterized SQL query sanitizer (cognium-dev #216 Sprint 77b
 * Pattern X).
 *
 * Pattern recognized:
 *
 *   await pool.query('SELECT * FROM users WHERE name = $1', [name]);
 *   await conn.execute('SELECT * FROM users WHERE id = ?', [id]);
 *   await client.query(`UPDATE u SET name = $1 WHERE id = $2`, [name, id]);
 *
 * The query string is a STRING-LITERAL (`'...'` / `"..."` / `` `...` ``
 * with no `${}` interpolation) that contains positional placeholders
 * (`$1`-style PostgreSQL or `?` MySQL/SQLite), AND a second argument
 * that begins with `[` (array literal of bound parameters). The driver
 * binds those parameters at the protocol layer rather than splicing
 * them into the SQL text, so the tainted values cannot become SQL.
 *
 * The concat form `pool.query("SELECT * FROM u WHERE n = '" + name + "'")`
 * and the interpolated template literal
 * `` pool.query(`SELECT * FROM u WHERE n = '${name}'`) `` are NOT
 * matched and continue to fire `sql_injection` (TP-1 / TP-2 controls).
 *
 * Emits a `sql_injection` + `external_taint_escape` sanitizer at that
 * line.
 */
function findJsParameterizedSqlSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // `.query(...)` / `.execute(...)` with a non-interpolating string
    // literal containing $N or ? placeholders, followed by `, [`.
    // Single quotes:
    const singleRe = /\.\s*(?:query|execute)\s*\(\s*'([^'\\]*(?:\\.[^'\\]*)*)'\s*,\s*\[/;
    // Double quotes:
    const doubleRe = /\.\s*(?:query|execute)\s*\(\s*"([^"\\]*(?:\\.[^"\\]*)*)"\s*,\s*\[/;
    // Backticks WITHOUT `${...}` interpolation:
    const tickRe = /\.\s*(?:query|execute)\s*\(\s*`([^`]*)`\s*,\s*\[/;
    const placeholderRe = /(?:\$\d+|\?)/;
    for (let i = 0; i < lines.length; i++) {
        const text = lines[i];
        let sql = null;
        const s = singleRe.exec(text);
        if (s)
            sql = s[1];
        if (sql == null) {
            const d = doubleRe.exec(text);
            if (d)
                sql = d[1];
        }
        if (sql == null) {
            const t = tickRe.exec(text);
            // Reject template literals that interpolate values.
            if (t && !/\$\{/.test(t[1]))
                sql = t[1];
        }
        if (sql == null)
            continue;
        if (!placeholderRe.test(sql))
            continue;
        sanitizers.push({
            type: 'js_parameterized_sql',
            method: 'query',
            line: i + 1,
            sanitizes: ['sql_injection', 'external_taint_escape'],
        });
    }
    return sanitizers;
}
/**
 * JS/TS: `path.resolve(root, name)` (or `path.join`) + `.startsWith(root)`
 * guard sanitizer (cognium-dev #223 REG-144-20).
 *
 * Pattern recognized:
 *
 *   const full = path.resolve(root, name);
 *   if (!full.startsWith(root)) throw new Error('escape');
 *   return fs.readFileSync(full);
 *
 * The `path.resolve(root, name)` canonicalizes `..` traversal (an
 * absolute-path `name` replaces `root` entirely — that case is caught
 * by the subsequent `full.startsWith(root)` guard with a terminator).
 * Both the resolve/join and the matching startsWith guard must be
 * present to emit the sanitizer. Recall on plain `fs.readFile(name)`
 * without the canonicalize step is unchanged.
 *
 * Emits a `path_traversal` + `external_taint_escape` sanitizer at the
 * resolve line and at every subsequent line that references the
 * canonicalized variable.
 */
function findJsPathResolveStartsWithGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // <var> = path.resolve(<root>, ...) | path.join(<root>, ...) | path.normalize(...)
    // Also accepts `nodePath` / `Path` aliases (`import Path from 'path'`).
    const resolveDeclRe = /\b(?:const|let|var)\s+([A-Za-z_]\w*)\s*=\s*(?:(?:node:)?path|nodePath|Path)\s*\.\s*(?:resolve|join)\s*\(\s*([A-Za-z_]\w*(?:\.\w+)*)\s*,/;
    const startsWithGuardRe = (varName, rootName) => new RegExp(`if\\s*\\(\\s*!\\s*${varName}\\s*\\.\\s*startsWith\\s*\\(\\s*${rootName}\\b`);
    const terminatorRe = /\b(?:throw|return|res\s*\.\s*status\s*\([^)]*\)\s*\.\s*(?:send|end|json))/;
    const candidates = [];
    for (let i = 0; i < lines.length; i++) {
        const m = resolveDeclRe.exec(lines[i]);
        if (!m)
            continue;
        candidates.push({ line: i + 1, fullVar: m[1], rootVar: m[2] });
    }
    if (candidates.length === 0)
        return sanitizers;
    for (const c of candidates) {
        const guardRe = startsWithGuardRe(c.fullVar, c.rootVar);
        let guardLine = -1;
        for (let l = c.line; l < Math.min(lines.length, c.line + 6); l++) {
            if (!guardRe.test(lines[l]))
                continue;
            // Terminator on the guard line (single-line if) or the next one (block
            // form) — but never the enclosing function's own terminator reached past
            // a guard block that already closed. See `guardRejects` (#333).
            if (guardRejects(lines, l, terminatorRe, 2)) {
                guardLine = l + 1;
                break;
            }
        }
        if (guardLine < 0)
            continue;
        const varRefRe = new RegExp(`\\b${c.fullVar}\\b`);
        sanitizers.push({
            type: 'js_path_resolve_startswith_guard',
            method: 'startsWith',
            line: c.line,
            sanitizes: ['path_traversal', 'external_taint_escape'],
        });
        // only inside the function the guard is in, and only until `full` is reassigned (#1257 review B1)
        for (const l of jsGuardCreditLines(lines, c.line, c.fullVar)) {
            if (!varRefRe.test(lines[l]))
                continue;
            sanitizers.push({
                type: 'js_path_resolve_startswith_guard',
                method: 'startsWith',
                line: l + 1,
                sanitizes: ['path_traversal', 'external_taint_escape'],
            });
        }
    }
    return sanitizers;
}
/**
 * Whether a `split(…)` argument splits on both `/` and `\\` (#1416 review 2): a regex
 * literal whose body holds a backslash escape and a slash, e.g. `/[\\/]/`, `/[/\\]/`,
 * `/\\/|\\\\/`. A string (`'/'`), `path.sep` or any other argument is one separator.
 * `arg` has its whitespace removed.
 */
function splitsOnBothSeparators(arg) {
    const m = /^\/(.+)\/[a-z]*$/.exec(arg);
    if (!m)
        return false;
    const body = m[1];
    const hasBackslash = body.includes('\\\\');
    const hasSlash = body.replace(/\\\\/g, '').includes('/');
    return hasBackslash && hasSlash;
}
/**
 * Calls an argument of which is used as is (#1416 re-review 2): the path builders and the
 * path sinks. An allow-list: any other callee, a local wrapper included, may decode or
 * rewrite its argument, so a guard on the raw value does not cover its result. A builder
 * counts only when it comes from `path` / `node:path` (#1416 re-review 3): `path.join`
 * with `path` imported or required from it, or a bare `join` imported from it.
 */
const JS_PATH_BUILDERS = new Set(['join', 'resolve', 'normalize']);
const JS_PATH_SINK_CALLEES = new Set([
    'readFile', 'readFileSync', 'writeFile', 'writeFileSync', 'appendFile', 'appendFileSync',
    'createReadStream', 'createWriteStream', 'open', 'openSync', 'stat', 'statSync',
    'lstat', 'lstatSync', 'access', 'accessSync', 'existsSync', 'readdir', 'readdirSync',
    'mkdir', 'mkdirSync', 'rm', 'rmSync', 'rmdir', 'rmdirSync', 'unlink', 'unlinkSync',
    'copyFile', 'copyFileSync', 'rename', 'renameSync', 'sendFile', 'download',
]);
/** Sinks whose first two arguments are both paths: the other one must be constant too. */
const JS_TWO_PATH_SINKS = new Set(['copyFile', 'copyFileSync', 'rename', 'renameSync']);
const JS_PATH_MODULES = new Set(['path', 'node:path', 'path/posix', 'node:path/posix', 'path/win32', 'node:path/win32']);
const JS_IDENT = /^[A-Za-z_$][\w$]*$/;
/** The module named by a `'…'` / `"…"` string, or undefined. */
function quotedModule(text) {
    const t = text.trim();
    const q = t.charAt(0);
    if ((q !== "'" && q !== '"') || t.length < 2 || t.charAt(t.length - 1) !== q)
        return undefined;
    return t.slice(1, -1);
}
/** Records `{ a, b as c }` (import) or `{ a, b: c }` (require) taken from the path module. */
function addPathNamedBindings(inner, sep, b) {
    for (const part of inner.split(',')) {
        const t = part.trim();
        if (!t)
            continue;
        const at = sep === 'as' ? t.search(/\sas\s/) : t.indexOf(':');
        const imported = (at < 0 ? t : t.slice(0, at)).trim();
        const local = (at < 0 ? t : t.slice(at + (sep === 'as' ? 4 : 1))).trim();
        if (!JS_IDENT.test(local))
            continue;
        if (JS_PATH_BUILDERS.has(imported))
            b.builders.add(local);
        else if (imported === 'posix' || imported === 'win32')
            b.modules.add(local);
    }
}
/** The identifier that starts `text` (after leading whitespace), or undefined. A plain scan, no regex. */
function leadingIdentifier(text) {
    const t = text.trimStart();
    let k = 0;
    while (k < t.length && /[\w$]/.test(t[k]))
        k++;
    const id = t.slice(0, k);
    return id && JS_IDENT.test(id) ? id : undefined;
}
/** The index of the bracket that closes the `(` / `[` / `{` at `open`, skipping quoted strings; -1 if none. */
function matchingBracket(text, open) {
    let depth = 0;
    for (let k = open; k < text.length; k++) {
        const ch = text[k];
        if (ch === "'" || ch === '"' || ch === '`') {
            const q = ch;
            for (k++; k < text.length && text[k] !== q; k++)
                if (text[k] === '\\')
                    k++;
        }
        else if (ch === '(' || ch === '[' || ch === '{')
            depth++;
        else if ((ch === ')' || ch === ']' || ch === '}') && --depth === 0)
            return k;
    }
    return -1;
}
/**
 * `text` cut at its first top-level `;` or unbalanced closing bracket, then split at the
 * top-level `sep` characters; quoted strings and bracketed parts are kept whole.
 */
function splitTopLevel(text, sep) {
    const parts = [];
    let depth = 0;
    let from = 0;
    for (let k = 0; k < text.length; k++) {
        const ch = text[k];
        if (ch === "'" || ch === '"' || ch === '`') {
            const q = ch;
            for (k++; k < text.length && text[k] !== q; k++)
                if (text[k] === '\\')
                    k++;
        }
        else if (ch === '(' || ch === '[' || ch === '{')
            depth++;
        else if (ch === ')' || ch === ']' || ch === '}') {
            if (--depth < 0) {
                parts.push(text.slice(from, k));
                return parts;
            }
        }
        else if (depth === 0 && ch === ';') {
            parts.push(text.slice(from, k));
            return parts;
        }
        else if (depth === 0 && ch === sep) {
            parts.push(text.slice(from, k));
            from = k + 1;
        }
    }
    parts.push(text.slice(from));
    return parts;
}
/** Adds the names a binding target binds: `a`, `a: T`, `...a`, `{ a, b: c, d = 1 }`, `[a, [b]]`. */
function addBindingNames(target, out, depth = 0) {
    let t = target.trim();
    if (t.startsWith('...'))
        t = t.slice(3).trim();
    const c = t.charAt(0);
    if ((c === '{' || c === '[') && depth < 8) {
        const close = matchingBracket(t, 0);
        for (const part of splitTopLevel(t.slice(1, close < 0 ? t.length : close), ',')) {
            const element = splitTopLevel(part, '=')[0];
            const kv = c === '{' ? splitTopLevel(element, ':') : [element];
            addBindingNames(kv.length > 1 ? kv.slice(1).join(':') : kv[0], out, depth + 1);
        }
        return;
    }
    const id = leadingIdentifier(t);
    if (id !== undefined)
        out.push(id);
}
/** Adds the names a parameter list (the text inside its parentheses) binds; TS parameter-property modifiers are skipped. */
function addParameterNames(params, out) {
    for (const p of splitTopLevel(params, ',')) {
        const t = p.trim().replace(/^(?:(?:public|private|protected|readonly|override)\s+)+/, '');
        addBindingNames(splitTopLevel(t, '=')[0], out);
    }
}
/** Each `(` of the text mapped to the `)` that closes it, in one pass that skips quoted strings. */
function parenPairs(line) {
    const pairs = new Map();
    const open = [];
    for (let k = 0; k < line.length; k++) {
        const ch = line[k];
        if (ch === "'" || ch === '"' || ch === '`') {
            const q = ch;
            for (k++; k < line.length && line[k] !== q; k++)
                if (line[k] === '\\')
                    k++;
        }
        else if (ch === '(')
            open.push(k);
        else if (ch === ')' && open.length > 0)
            pairs.set(open.pop(), k);
    }
    return pairs;
}
/** Whether `text` ends with the word `function`, optionally followed by `*` (a generator). */
function endsWithFunctionKeyword(text) {
    let t = text.trimEnd();
    if (t.endsWith('*'))
        t = t.slice(0, -1).trimEnd();
    if (!t.endsWith('function'))
        return false;
    const before = t.charAt(t.length - 9);
    return before === '' || !/[\w$.]/.test(before);
}
/** Words that take a parenthesised head followed by a block, and so are not method definitions. */
const JS_BLOCK_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'with', 'return', 'typeof', 'await', 'function']);
/**
 * The file text the declaration scan reads (#1416 re-review 5): comments and the contents of
 * quoted strings and template literals blanked to spaces, newlines kept, and a `\x` escape
 * outside a string blanked, so no bracket or quote in them is counted. The contents of a regex
 * literal that starts where a regex may (`regexMayStart`) and ends on its line are blanked too.
 * A `'` or `"` string ends at the end of its line, and a quote left open (`/'/`) is blanked.
 */
function jsDeclarationText(code) {
    const c = code.split('');
    const blank = (from, to) => {
        for (let k = from; k < to && k < c.length; k++)
            if (c[k] !== '\n')
                c[k] = ' ';
    };
    for (let k = 0; k < c.length; k++) {
        const ch = c[k];
        if (ch === '\\') {
            blank(k, k + 2);
            k++;
        }
        else if (ch === "'" || ch === '"' || ch === '`') {
            const lineEnd = ch === '`' ? '`' : '\n';
            let e = k + 1;
            for (; e < c.length && c[e] !== ch && c[e] !== lineEnd; e++)
                if (c[e] === '\\')
                    e++;
            // an unclosed quote is blanked too, so every quote left in the text pairs on its line
            blank(c[e] === ch ? k + 1 : k, e);
            k = e;
        }
        else if (ch === '/' && c[k + 1] === '/') {
            const e = code.indexOf('\n', k);
            blank(k, e < 0 ? c.length : e);
            k = e < 0 ? c.length : e;
        }
        else if (ch === '/' && c[k + 1] === '*') {
            const e = code.indexOf('*/', k + 2);
            blank(k, e < 0 ? c.length : e + 2);
            k = e < 0 ? c.length : e + 1;
        }
        else if (ch === '/' && regexMayStart(c, k)) {
            // a regex literal on one line: its contents are blanked, so a `/*`, `//` or quote in it
            // (`/[/*]/`) opens nothing
            let e = k + 1;
            let inClass = false;
            for (; e < c.length && c[e] !== '\n'; e++) {
                if (c[e] === '\\' && c[e + 1] !== '\n')
                    e++;
                else if (c[e] === '[')
                    inClass = true;
                else if (c[e] === ']')
                    inClass = false;
                else if (c[e] === '/' && !inClass)
                    break;
            }
            if (c[e] === '/') {
                blank(k + 1, e);
                k = e;
            }
        }
    }
    return c.join('');
}
/** Words after which a `/` starts a regex literal, not a division (`return /re/`). */
const JS_REGEX_PREFIX_WORDS = new Set([
    'return', 'typeof', 'case', 'void', 'delete', 'throw', 'new', 'in', 'of', 'yield', 'await', 'else', 'do',
]);
/**
 * Whether a `/` at `k` (not followed by `/` or `*`) can start a regex literal rather than divide:
 * the previous non-blank character is one of `( , = : [ ! & | ? { } ; < > + - * % ~ ^` (so after
 * `=>` too), the previous word is a whole `return`, `typeof`, `case`, `void`, `delete`, `throw`,
 * `new`, `in`, `of`, `yield`, `await`, `else` or `do`, or there is nothing before it on its line
 * (#1416 re-review 6). Accepted misreads, of division: after a postfix `++` / `--`, after a `}`
 * that ends an expression, and on a continued line that starts with `/` (`total⏎  / 2 / n`).
 * The text between the two slashes is then blanked, which could hide a declaration only in
 * contrived code.
 */
function regexMayStart(c, k) {
    let p = k - 1;
    while (p >= 0 && (c[p] === ' ' || c[p] === '\t'))
        p--;
    if (p < 0 || '(,=:[!&|?{};<>+-*%~^\n'.includes(c[p]))
        return true;
    let w = p;
    while (w >= 0 && /[a-z]/.test(c[w]))
        w--;
    if (w === p || (w >= 0 && /[\w$.]/.test(c[w])))
        return false;
    return JS_REGEX_PREFIX_WORDS.has(c.slice(w + 1, p + 1).join(''));
}
/** The index of the first non-blank character at or after `k` (`text.length` if none). */
function skipBlank(text, k) {
    while (k < text.length && /\s/.test(text[k]))
        k++;
    return k;
}
/**
 * The end of a `const` / `let` / `var` declarator list that starts at `from`: its first `;` or
 * unbalanced closing bracket, or a line break outside brackets that neither follows nor precedes
 * a `,` or `=`. Brackets may span lines, so `const {⏎ join,⏎ } = h` is read whole.
 */
function declarationEnd(text, from) {
    let depth = 0;
    for (let k = from; k < text.length; k++) {
        const ch = text[k];
        if (ch === '(' || ch === '[' || ch === '{')
            depth++;
        else if (ch === ')' || ch === ']' || ch === '}') {
            if (--depth < 0)
                return k;
        }
        else if (depth === 0 && ch === ';')
            return k;
        else if (depth === 0 && ch === '\n') {
            const prev = text.slice(from, k).trimEnd().slice(-1);
            const next = text.charAt(skipBlank(text, k));
            if (prev !== ',' && prev !== '=' && next !== ',' && next !== '=')
                return k;
        }
    }
    return text.length;
}
/** How far past a `)` a return type is read before the scan gives up. */
const JS_TYPE_WINDOW = 2000;
/**
 * Where the body or arrow after a parameter list's `)` at `close` starts: the `{` or `=>` that
 * follows, after an optional TypeScript return type (`: T`, `: Promise<{ a: string }>`,
 * `: (a: string) => string`); -1 when none follows. A type may span lines inside brackets; a
 * line break outside them ends it unless the next line starts with `{`, `=>`, `|` or `&`.
 * A `{` at depth 0 is the body unless its matching `}` is followed by `=>`, `{`, `|`, `&` or
 * `[`: then the braces are an object type (`): { data: Buffer } => {`) and the scan goes on,
 * falling back to that `{` if nothing after it reads as a body (#1416 re-review 6).
 */
function parameterListBodyStart(text, close) {
    let k = skipBlank(text, close + 1);
    if (text[k] === '{' || text.startsWith('=>', k))
        return k;
    if (text[k] !== ':')
        return -1;
    let depth = 0;
    let objectType = -1;
    const end = Math.min(text.length, k + JS_TYPE_WINDOW);
    for (k++; k < end; k++) {
        const ch = text[k];
        if (ch === '=' && text[k + 1] === '>') {
            if (depth === 0)
                return k;
            k++;
        }
        else if (ch === '(' || ch === '[' || ch === '<')
            depth++;
        else if (ch === '{') {
            if (depth === 0) {
                const close = matchingBrace(text, k);
                const next = close < 0 ? -1 : skipBlank(text, close + 1);
                if (next < 0 || !(['{', '|', '&', '['].includes(text.charAt(next)) || text.startsWith('=>', next)))
                    return k;
                if (objectType < 0)
                    objectType = k;
                k = next - 1;
                continue;
            }
            depth++;
        }
        else if (ch === ')' || ch === ']' || ch === '>' || ch === '}') {
            if (--depth < 0)
                return objectType;
        }
        else if (depth === 0 && (ch === ';' || ch === ',' || ch === '='))
            return objectType;
        else if (depth === 0 && ch === '\n') {
            const next = skipBlank(text, k);
            if (!['{', '|', '&'].includes(text.charAt(next)) && !text.startsWith('=>', next))
                return objectType;
        }
    }
    return objectType;
}
/** The index of the `}` that closes the `{` at `open` (-1 if none). */
function matchingBrace(text, open) {
    let depth = 0;
    for (let k = open; k < text.length; k++) {
        if (text[k] === '{')
            depth++;
        else if (text[k] === '}' && --depth === 0)
            return k;
    }
    return -1;
}
/** `head` (the text before a `(`) with a trailing `<…>` type-parameter list removed. */
function withoutTypeParameters(head) {
    const t = head.trimEnd();
    if (!t.endsWith('>'))
        return t;
    let depth = 0;
    for (let k = t.length - 1; k >= 0; k--) {
        if (t[k] === '>' && t[k - 1] !== '=')
            depth++;
        else if (t[k] === '<' && --depth === 0)
            return t.slice(0, k).trimEnd();
    }
    return t;
}
/** How far back from a `(` the scan looks for the function or method name before it. */
const JS_HEAD_WINDOW = 400;
/**
 * Every name a file declares (#1416 re-review 5): `const` / `let` / `var` targets, destructuring
 * included; `function` and `class` names; the parameters of functions, arrows, methods and
 * `catch`; import bindings. It reads the whole file text with comments and string contents
 * blanked, not line by line, so a parameter list or destructuring pattern over several lines,
 * a TypeScript return type after `)` and `<…>` type parameters before `(` are all read. A plain
 * scan: it may also list a name that is not declared (that only costs a credit).
 */
function jsDeclaredNames(code) {
    const text = jsDeclarationText(code);
    const out = [];
    for (const m of text.matchAll(/^[ \t]*import\s([^;'"`]*?)\sfrom\s*['"]/gm)) {
        let clause = m[1].replace(/\s+/g, ' ').trim();
        if (clause.startsWith('type '))
            continue;
        const brace = clause.indexOf('{');
        if (brace >= 0) {
            const close = clause.indexOf('}', brace);
            for (const part of clause.slice(brace + 1, close > brace ? close : clause.length).split(',')) {
                const t = part.trim().replace(/^type\s/, '').trim();
                const at = t.lastIndexOf(' as ');
                const id = leadingIdentifier(at < 0 ? t : t.slice(at + 4));
                if (id !== undefined)
                    out.push(id);
            }
            clause = clause.slice(0, brace);
        }
        for (const part of clause.split(',')) {
            const t = part.trim();
            const id = leadingIdentifier(t.startsWith('*') ? t.slice(t.indexOf(' as ') + 4) : t);
            if (id !== undefined)
                out.push(id);
        }
    }
    for (const m of text.matchAll(/\b(?:const|let|var)\s/g)) {
        const from = m.index + m[0].length;
        for (const declarator of splitTopLevel(text.slice(from, declarationEnd(text, from)), ',')) {
            addBindingNames(splitTopLevel(declarator, '=')[0], out);
        }
    }
    for (const m of text.matchAll(/\b(?:function|class)\b/g)) {
        const id = leadingIdentifier(text.slice(m.index + m[0].length, m.index + m[0].length + JS_HEAD_WINDOW).replace(/^\s*\*/, ''));
        if (id !== undefined)
            out.push(id);
    }
    for (const [k, close] of parenPairs(text)) {
        const head = withoutTypeParameters(text.slice(Math.max(0, k - JS_HEAD_WINDOW), k));
        const name = trailingIdentifier(head);
        const before = name === undefined ? head : head.slice(0, -name.length).trimEnd();
        const body = parameterListBodyStart(text, close);
        const arrow = body >= 0 && text.startsWith('=>', body);
        const isFunction = name === 'function' || endsWithFunctionKeyword(before);
        // a method: `name(…) {` or `name(…): T {`; not `a ? f(x) : {…}`, `case f(x): {` or `o.f(x)`
        const method = name !== undefined && !JS_BLOCK_KEYWORDS.has(name) && body >= 0 && !arrow &&
            !/[.?]$/.test(before) && trailingIdentifier(before) !== 'case';
        if (arrow || isFunction || method)
            addParameterNames(text.slice(k + 1, close), out);
    }
    for (let k = text.indexOf('=>'); k >= 0; k = text.indexOf('=>', k + 2)) {
        const before = text.slice(Math.max(0, k - JS_HEAD_WINDOW), k);
        const id = trailingIdentifier(before);
        if (id !== undefined && !before.trimEnd().endsWith(')'))
            out.push(id);
    }
    return out;
}
/** `line` trimmed, without a trailing line comment or any block comment that closes on it. */
function withoutLineComments(line) {
    let out = '';
    for (let k = 0; k < line.length; k++) {
        if (line.startsWith('//', k))
            break;
        if (line.startsWith('/*', k)) {
            const e = line.indexOf('*/', k + 2);
            if (e < 0)
                break;
            out += ' ';
            k = e + 1;
        }
        else
            out += line[k];
    }
    return out.trim();
}
/**
 * The `path` bindings of a file, by a plain scan of its lines: `import path from 'path'`,
 * `import * as p from 'node:path'`, `import { join as j, posix } from 'path'` (on one line or
 * over several),
 * `const path = require('path')`, `const { join, resolve: r } = require('node:path')`.
 * A name the file declares more than once (re-declared or shadowed in any scope, as a
 * variable, function or parameter) is dropped from all three sets (#1416 re-review 4).
 */
function jsPathBindings(lines) {
    const b = { modules: new Set(), builders: new Set(), constants: new Map() };
    const declared = new Map();
    for (const n of jsDeclaredNames(lines.join('\n')))
        declared.set(n, (declared.get(n) ?? 0) + 1);
    for (let i = 0; i < lines.length; i++) {
        let line = lines[i].trim();
        // an import list over several lines (`import {` … `} from 'path';`) is read as one line
        if (line.startsWith('import ') && line.includes('{') && !line.includes('}')) {
            // a line or block comment in the list is dropped, so it hides no name after it
            line = withoutLineComments(line);
            while (i + 1 < lines.length && !line.includes('}'))
                line += ' ' + withoutLineComments(lines[++i]);
        }
        line = line.replace(/;$/, '').trimEnd();
        if (line.startsWith('import ')) {
            const from = line.lastIndexOf(' from ');
            if (from < 0)
                continue;
            const mod = quotedModule(line.slice(from + 6));
            if (mod === undefined || !JS_PATH_MODULES.has(mod))
                continue;
            let clause = line.slice(7, from).trim();
            if (clause.startsWith('type '))
                continue;
            const brace = clause.indexOf('{');
            if (brace >= 0) {
                const close = clause.indexOf('}', brace);
                if (close > brace)
                    addPathNamedBindings(clause.slice(brace + 1, close), 'as', b);
                clause = clause.slice(0, brace);
            }
            for (const part of clause.split(',')) {
                const t = part.trim();
                const local = t.startsWith('*') ? t.slice(t.indexOf(' as ') + 4).trim() : t;
                if (JS_IDENT.test(local))
                    b.modules.add(local);
            }
            continue;
        }
        const decl = /^(const|let|var)\s+/.exec(line);
        if (!decl)
            continue;
        const rest = line.slice(decl[0].length);
        const eq = rest.indexOf('=');
        if (eq < 0 || rest.charAt(eq + 1) === '=')
            continue;
        const target = rest.slice(0, eq).trim();
        const init = rest.slice(eq + 1).trim();
        if (init.startsWith('require(') && init.endsWith(')')) {
            const mod = quotedModule(init.slice(8, -1));
            if (mod !== undefined && JS_PATH_MODULES.has(mod)) {
                if (JS_IDENT.test(target))
                    b.modules.add(target);
                else if (target.startsWith('{') && target.endsWith('}'))
                    addPathNamedBindings(target.slice(1, -1), ':', b);
                continue;
            }
        }
        if (decl[1] === 'const' && JS_IDENT.test(target))
            b.constants.set(target, init);
    }
    // a name declared more than once means something else in some scope
    const once = (n) => declared.get(n) === 1;
    return {
        modules: new Set([...b.modules].filter(once)),
        builders: new Set([...b.builders].filter(once)),
        constants: new Map([...b.constants].filter(([n]) => once(n))),
    };
}
/** The identifier that ends `text` (after trailing whitespace), or undefined. A plain scan, no regex. */
function trailingIdentifier(text) {
    const t = text.trimEnd();
    let k = t.length;
    while (k > 0 && /[\w$]/.test(t[k - 1]))
        k--;
    const id = t.slice(k);
    return id && /^[A-Za-z_$][\w$]*$/.test(id) ? id : undefined;
}
/** Whether the receiver chain that ends `text` (`path`, `path.posix`) is the path module. */
function isPathModuleRef(text, b) {
    const recv = trailingIdentifier(text);
    if (recv === undefined)
        return false;
    const before = text.trimEnd().slice(0, -recv.length).trimEnd();
    if (!before.endsWith('.'))
        return b.modules.has(recv);
    // `x.posix` / `x.win32` where `x` is the module; any other member (`this.path`) is not
    if (recv !== 'posix' && recv !== 'win32')
        return false;
    const outer = before.slice(0, -1);
    const id = trailingIdentifier(outer);
    return id !== undefined && !outer.trimEnd().slice(0, -id.length).trimEnd().endsWith('.') && b.modules.has(id);
}
/** What `head` (the text before a call's `(`) names: a path builder, a path sink, or neither. */
function pathCallKind(head, b) {
    const callee = trailingIdentifier(head);
    if (!callee)
        return undefined;
    const rest = head.trimEnd().slice(0, -callee.length).trimEnd();
    const member = rest.endsWith('.');
    if (!member && b.builders.has(callee))
        return 'builder';
    if (member && JS_PATH_BUILDERS.has(callee) && isPathModuleRef(rest.slice(0, -1), b))
        return 'builder';
    if (JS_PATH_SINK_CALLEES.has(callee))
        return 'sink';
    return undefined;
}
/** The index of the `)` that closes the `(` at `open`, skipping quoted strings; -1 if not on the line. */
function closingParen(line, open) {
    let depth = 0;
    for (let k = open; k < line.length; k++) {
        const ch = line[k];
        if (ch === "'" || ch === '"' || ch === '`') {
            const q = ch;
            for (k++; k < line.length && line[k] !== q; k++)
                if (line[k] === '\\')
                    k++;
        }
        else if (ch === '(' || ch === '[' || ch === '{')
            depth++;
        else if (ch === ')' || ch === ']' || ch === '}') {
            if (--depth === 0)
                return ch === ')' ? k : -1;
        }
    }
    return -1;
}
/** The top-level arguments of the call whose `(` is at `open` and `)` at `close`, trimmed. */
function callArguments(line, open, close) {
    const args = [];
    let depth = 0;
    let from = open + 1;
    for (let k = open + 1; k < close; k++) {
        const ch = line[k];
        if (ch === "'" || ch === '"' || ch === '`') {
            const q = ch;
            for (k++; k < close && line[k] !== q; k++)
                if (line[k] === '\\')
                    k++;
        }
        else if (ch === '(' || ch === '[' || ch === '{')
            depth++;
        else if (ch === ')' || ch === ']' || ch === '}')
            depth--;
        else if (ch === ',' && depth === 0) {
            args.push(line.slice(from, k).trim());
            from = k + 1;
        }
    }
    args.push(line.slice(from, close).trim());
    return args;
}
/**
 * Whether `arg` is a constant path piece (#1416 re-review 3): a string literal, `__dirname`,
 * `process.cwd()`, a `const` bound once to one of these, or a path builder over them.
 */
function isConstantPathArg(arg, b, depth = 0) {
    const a = arg.trim();
    if (depth > 4 || a === '')
        return false;
    const q = a.charAt(0);
    if ((q === "'" || q === '"') && a.length >= 2 && a.charAt(a.length - 1) === q && !a.slice(1, -1).includes(q))
        return true;
    if (q === '`' && a.length >= 2 && a.charAt(a.length - 1) === '`' && !a.slice(1, -1).includes('`') && !a.includes('${'))
        return true;
    if (a === '__dirname' || a === 'process.cwd()' || a === 'import.meta.dirname')
        return true;
    if (JS_IDENT.test(a)) {
        const init = b.constants.get(a);
        return init !== undefined && isConstantPathArg(init.replace(/;$/, ''), b, depth + 1);
    }
    const open = a.indexOf('(');
    if (open > 0 && closingParen(a, open) === a.length - 1 && pathCallKind(a.slice(0, open), b) === 'builder') {
        return callArguments(a, open, a.length - 1).every((x) => isConstantPathArg(x, b, depth + 1));
    }
    return false;
}
/** The start of the callee expression (`fs.readFileSync`, `path?.join`) that ends just before `open`. */
function calleeStart(line, open) {
    let k = open;
    while (k > 0 && /\s/.test(line[k - 1]))
        k--;
    while (k > 0) {
        const ch = line[k - 1];
        if (/[\w$.]/.test(ch))
            k--;
        else if (ch === '?' && line[k] === '.')
            k--;
        else
            break;
    }
    return k;
}
/** The nearest unclosed `(` before `at`, or -1. */
function enclosingOpenParen(line, at) {
    let depth = 0;
    for (let k = at - 1; k >= 0; k--) {
        const ch = line[k];
        if (ch === ')')
            depth++;
        else if (ch === '(') {
            if (depth === 0)
                return k;
            depth--;
        }
    }
    return -1;
}
/**
 * Whether every mention of `v` on `line` uses the value as is (#1416 review 1, re-reviews 2
 * and 3): a direct argument of a path builder or a path sink, and every call around it up
 * to the sink a path builder too (`fs.readFileSync(path.join(ROOT, name))`). A method call
 * on it (`name.replace(…)`), an argument of any other call (`decodeURIComponent(name)`, a
 * local `dec(name)`), any call around the builder (`decodeURIComponent(path.join(ROOT,
 * name))`, `path.join(ROOT, name).replace(…)`), an assignment or any other expression
 * around it is not as is. The other arguments of a builder (and of a two-path sink such as
 * `rename`) must be constant (`isConstantPathArg`) or another guarded value in `carriers`,
 * so `path.join(ROOT, name, other)` with a tainted `other` is not as is. A builder that is
 * not inside a sink may stand only as `const|let|var x = <builder>(…);`; its result `x` is
 * returned in `boundTo` for the caller to follow.
 */
function jsPathUse(line, v, b, carriers) {
    const esc = v.replace(/\$/g, '\\$');
    const ref = new RegExp(`(?<![\\w$.])${esc}(?![\\w$])`, 'g');
    const otherOk = (arg) => carriers.has(arg) || isConstantPathArg(arg, b);
    let m;
    let any = false;
    let boundTo;
    while ((m = ref.exec(line)) !== null) {
        any = true;
        // the expression that carries the value: the mention, then each builder call around it
        let start = m.index;
        let end = m.index + v.length;
        let builders = 0;
        for (;;) {
            const prev = line.slice(0, start).trimEnd().slice(-1);
            const next = line.slice(end).trimStart().charAt(0);
            if ((prev === '(' || prev === ',') && (next === ')' || next === ',')) {
                const open = enclosingOpenParen(line, start);
                if (open < 0)
                    return { asIs: false };
                const kind = pathCallKind(line.slice(0, open), b);
                if (kind === undefined)
                    return { asIs: false };
                const close = closingParen(line, open);
                if (close < 0)
                    return { asIs: false };
                const args = callArguments(line, open, close);
                const mine = line.slice(start, end).trim();
                if (kind === 'sink') {
                    const callee = trailingIdentifier(line.slice(0, open)) ?? '';
                    if (JS_TWO_PATH_SINKS.has(callee) && !args.slice(0, 2).every((x) => x === mine || otherOk(x)))
                        return { asIs: false };
                    break; // the path is consumed here; what the sink returns is not a path
                }
                let own = false;
                for (const x of args) {
                    if (!own && x === mine) {
                        own = true;
                        continue;
                    }
                    if (!otherOk(x))
                        return { asIs: false };
                }
                start = calleeStart(line, open);
                end = close + 1;
                builders++;
                continue;
            }
            // not an argument: only a builder result bound on its own, `const x = <builder>(…);`
            if (builders === 0)
                return { asIs: false };
            const lhs = /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=$/.exec(line.slice(0, start).trim());
            const tail = line.slice(end).trim();
            if (!lhs || !(tail === '' || tail === ';' || tail.startsWith('//') || (tail.startsWith(';') && tail.slice(1).trim().startsWith('//')))) {
                return { asIs: false };
            }
            if (boundTo !== undefined && boundTo !== lhs[1])
                return { asIs: false };
            boundTo = lhs[1];
            break;
        }
    }
    return { asIs: any, boundTo };
}
/** `const|let|var x = <one of names>;` on its own: the alias name, or undefined. */
function plainAliasOf(line, names) {
    const m = /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)(?:\s*;)?(?:\s*\/\/.*)?$/.exec(line.trim());
    if (!m)
        return undefined;
    for (const n of names)
        if (n === m[2])
            return m[1];
    return undefined;
}
/**
 * JS/TS: absolute-path + `..`-segment reject guard (cognium-dev#1305 E4).
 *
 *   if (path.isAbsolute(name) || name.split(/[\\/]/).includes('..')) throw new Error('bad name');
 *   const full = path.join(ROOT, name);
 *   fs.readFileSync(full);
 *
 * A name that is not absolute and has no `..` segment, joined onto a root,
 * stays under that root — the two ways out are exactly the two rejected. BOTH
 * checks must be in one `||` condition on the same variable, and the guard must
 * reject (`guardRejects`, #333): either check alone leaves the other escape
 * open. The `..` check may be the substring test (`name.includes('..')`) or a
 * segment test that splits on BOTH separators (`name.split(/[\\/]/).includes('..')`):
 * `path.join` on Windows also splits on `\`, so a POSIX-only `split('/')` lets
 * `..\x` through and earns nothing. A negated check or an `&&` in the condition
 * is a different guard and earns nothing.
 *
 * Credits the guard line and every later line in the same block, until the
 * variable is reassigned (`jsGuardCreditLines`), where the variable is used as
 * is: a direct argument of a path builder or a path sink (`path.join(ROOT, name)`,
 * `fs.readFileSync(name)`). A line that decodes or rewrites it
 * (`decodeURIComponent(name)`, `name.replace(…)`, a local `dec(name)`, …) is not
 * credited: the guard checked the raw value, and `%2e%2e/` decodes to `../`
 * after it. Every call around the value up to the sink must be a path call too,
 * so `decodeURIComponent(path.join(ROOT, name))` is not credited, and a builder
 * counts only when it comes from `path` / `node:path`, so a local `normalize`
 * that decodes is not one. The other arguments of the builder must be constant
 * (`ROOT`, `'sub'`, `__dirname`): `path.join(ROOT, name, other)` is not credited.
 * A plain alias (`const safe = name`) and a builder's result (`const full =
 * path.join(ROOT, name)`) are followed, not credited: their later lines are
 * held to the same rule, so `decodeURIComponent(safe)` and
 * `decodeURIComponent(full)` still report. Only `path_traversal` is sanitized.
 */
function findJsAbsoluteDotDotGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    const terminatorRe = /\b(?:throw|return|continue|res\s*\.\s*status\s*\([^)]*\)\s*\.\s*(?:send|end|json))/;
    // Matched against the condition with its whitespace removed.
    const absRe = /(?<![!\w$.])(?:(?:path|nodePath|Path)\.(?:(?:posix|win32)\.)?)?isAbsolute\(([A-Za-z_$][\w$]*)\)/;
    let bindings;
    for (let i = 0; i < lines.length; i++) {
        const open = /\bif\s*\(/.exec(lines[i]);
        if (!open)
            continue;
        // The condition: the balanced parens after `if`, on this line only.
        let depth = 0;
        let end = -1;
        for (let k = open.index + open[0].length - 1; k < lines[i].length; k++) {
            if (lines[i][k] === '(')
                depth++;
            else if (lines[i][k] === ')' && --depth === 0) {
                end = k;
                break;
            }
        }
        if (end < 0)
            continue;
        const cond = lines[i].slice(open.index + open[0].length, end).replace(/\s+/g, '');
        if (cond.includes('&&') || !cond.includes('||'))
            continue;
        const abs = absRe.exec(cond);
        if (!abs)
            continue;
        const v = abs[1];
        const esc = v.replace(/\$/g, '\\$');
        const dotDot = new RegExp(`(?<![!\\w$.])${esc}(?:\\.split\\(([^)]*)\\))?\\.includes\\((['"\`])\\.\\.\\2\\)`);
        const dd = dotDot.exec(cond);
        // a segment test must split on both separators (not POSIX-only); no split = the substring test
        if (!dd || (dd[1] !== undefined && !splitsOnBothSeparators(dd[1])))
            continue;
        if (!guardRejects(lines, i, terminatorRe, 4))
            continue;
        const pb = (bindings ??= jsPathBindings(lines));
        const range = jsGuardCreditLines(lines, i, v);
        const inRange = new Set(range);
        // the guarded value and its plain aliases, each with the lines it is live on
        const carriers = new Map([[v, inRange]]);
        const refRe = (n) => new RegExp(`(?<![\\w$.])${n.replace(/\$/g, '\\$')}(?![\\w$])`);
        for (const l of range) {
            const named = [...carriers].filter(([n, live]) => live.has(l) && refRe(n).test(lines[l]));
            if (named.length === 0)
                continue;
            if (l !== i) {
                const alias = plainAliasOf(lines[l], named.map(([n]) => n));
                if (alias !== undefined) {
                    carriers.set(alias, new Set(jsGuardCreditLines(lines, l, alias).filter((x) => x > l && inRange.has(x))));
                    continue;
                }
                const live = new Set(named.map(([n]) => n));
                const uses = named.map(([n]) => jsPathUse(lines[l], n, pb, live));
                if (!uses.every((u) => u.asIs))
                    continue;
                const bound = new Set(uses.map((u) => u.boundTo));
                if (bound.size > 1)
                    continue;
                const [result] = bound;
                if (result !== undefined) {
                    // `const full = path.join(ROOT, name)`: followed like an alias, not credited on its own
                    carriers.set(result, new Set(jsGuardCreditLines(lines, l, result).filter((x) => x > l && inRange.has(x))));
                    continue;
                }
            }
            sanitizers.push({
                type: 'js_absolute_dotdot_guard',
                method: 'isAbsolute',
                line: l + 1,
                sanitizes: ['path_traversal'],
            });
        }
    }
    return sanitizers;
}
/**
 * JS/TS open_redirect: the same-site relative-path guard (CWE-601).
 *
 *   if (!next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return res.redirect('/');
 *   res.redirect(next);
 *
 *   if (next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\')) { res.redirect(next); }
 *   if (/^\/(?![\/\\])/.test(next)) { res.redirect(next); }
 *   res.redirect(next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/');
 *
 * A path that starts with one `/` and is not `//…` (protocol-relative) or `/\…` (which browsers read as
 * `//…`) stays on the same site, so the redirect cannot leave it. BOTH `//` and `/\` must be rejected: a guard
 * that only rejects `//` is still bypassable with `/\evil.example`, and is not credited. The reject form
 * (conditions joined by `||`, then a terminator) credits every later line that uses the variable; the accept
 * form (joined by `&&`, or one of the strict regex spellings) credits the lines of its block. Only
 * `open_redirect` is sanitized. Matching is by substring on the whitespace-free condition (no new regex).
 */
function findJsRelativeRedirectGuardSanitizers(code) {
    const sanitizers = [];
    if (!code.includes('startsWith') && !code.includes('.test('))
        return sanitizers;
    const lines = code.split('\n');
    const quotes = ["'", '"', '`'];
    const lit = (q, body) => `${q}${body}${q}`;
    const anyQ = (cond, f) => quotes.some((q) => cond.includes(f(q)));
    const strictRegexes = ['/^\\/(?![\\/\\\\])/.test(', '/^\\/(?!\\/|\\\\)/.test(', '/^\\/[^\\/\\\\]/.test('];
    const terminatorRe = /\b(?:throw|return|res\s*\.\s*status\s*\([^)]*\)\s*\.\s*(?:send|end|json))/;
    const varRefFor = (v) => new RegExp(`(?<![\\w$.])${v.replace(/[.$]/g, '\\$&')}(?![\\w$])`);
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const cond = raw.replace(/\s+/g, '');
        const isIf = /\bif\s*\(/.test(raw);
        // the ternary form on the redirect line itself: `res.redirect(<guard> ? next : '/')`
        if (!isIf && !(cond.includes('?') && cond.includes(':')))
            continue;
        // the guarded variable: the receiver of `.startsWith('//')`, or the argument of a strict regex's `.test(`
        let v;
        for (const q of quotes) {
            const at = cond.indexOf(`.startsWith(${lit(q, '//')})`);
            if (at > 0) {
                let k = at;
                while (k > 0 && /[\w$.]/.test(cond[k - 1]))
                    k--;
                v = cond.slice(k, at).replace(/^!+/, '');
                break;
            }
        }
        const regexAccept = strictRegexes.find((r) => cond.includes(r));
        if (!v && regexAccept) {
            const after = cond.slice(cond.indexOf(regexAccept) + regexAccept.length);
            const m = /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\)/.exec(after);
            v = m?.[1];
        }
        if (!v || !/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(v))
            continue;
        const slash = (q) => `${v}.startsWith(${lit(q, '/')})`;
        const dbl = (q) => `${v}.startsWith(${lit(q, '//')})`;
        const back = (q) => `${v}.startsWith(${lit(q, '/\\\\')})`;
        const reject = cond.includes('||') && !cond.includes('&&') &&
            anyQ(cond, (q) => `!${slash(q)}`) && anyQ(cond, dbl) && anyQ(cond, back) &&
            !anyQ(cond, (q) => `!${dbl(q)}`) && !anyQ(cond, (q) => `!${back(q)}`);
        const accept = (cond.includes('&&') && !cond.includes('||') &&
            anyQ(cond, slash) && !anyQ(cond, (q) => `!${slash(q)}`) &&
            anyQ(cond, (q) => `!${dbl(q)}`) && anyQ(cond, (q) => `!${back(q)}`)) ||
            (!!regexAccept && !cond.includes(`!${regexAccept}`) && !cond.includes('||'));
        const ref = varRefFor(v);
        if (!isIf) {
            // ternary: credited only when the guarded value is the consequent (`<guard> ? next : <fallback>`)
            if (accept && cond.includes(`?${v}:`))
                sanitizers.push({ type: 'js_relative_redirect_guard', method: 'startsWith', line: i + 1, sanitizes: ['open_redirect'] });
            continue;
        }
        if (reject && guardRejects(lines, i, terminatorRe, 2)) {
            // from the guard line itself, so a block-form guard's own `{ … }` is counted, not read as the function's end
            for (const l of jsGuardCreditLines(lines, i, v)) {
                if (ref.test(lines[l]))
                    sanitizers.push({ type: 'js_relative_redirect_guard', method: 'startsWith', line: l + 1, sanitizes: ['open_redirect'] });
            }
        }
        else if (accept) {
            const block = jsBracedBlockLines(lines, i);
            const body = block ?? [raw];
            for (let k = 0; k < body.length; k++) {
                if (ref.test(k === 0 ? raw.slice(raw.indexOf(')', raw.indexOf('if')) + 1) : body[k])) {
                    sanitizers.push({ type: 'js_relative_redirect_guard', method: 'startsWith', line: i + k + 1, sanitizes: ['open_redirect'] });
                }
            }
        }
    }
    return sanitizers;
}
/**
 * Java `!v.matches("[charset]")` early-return guards (cognium-dev #1246 xpath tier-1).
 * A rejecting `if` whose body returns/throws credits downstream uses of `v`.
 */
function findJavaRegexCharsetEarlyReturnGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    const charsetGuardRe = /(?:^|[^\w$])!\s*([A-Za-z_]\w*)\s*\.\s*matches\s*\(\s*"[^"]+"\s*\)/;
    const terminatorRe = /\b(throw|return)\b/;
    for (let i = 0; i < lines.length; i++) {
        if (!/\bif\s*\(/.test(lines[i]))
            continue;
        const m = charsetGuardRe.exec(lines[i]);
        if (!m)
            continue;
        if (!guardRejects(lines, i, terminatorRe, 6))
            continue;
        const name = m[1];
        const mention = new RegExp(String.raw `(?<![\w.])${name}\b`);
        const reassign = new RegExp(String.raw `^\s*(?:[\w.<>[\]]+\s+)?${name}\s*=(?!=)`);
        let start = i + 1;
        if (/\{\s*$/.test(lines[i])) {
            for (let d = 0, j = i; j < lines.length; j++) {
                for (const ch of lines[j]) {
                    if (ch === '{')
                        d++;
                    else if (ch === '}')
                        d--;
                }
                if (d <= 0) {
                    start = j + 1;
                    break;
                }
            }
        }
        for (let j = start, d = 0; j < lines.length; j++) {
            for (const ch of lines[j]) {
                if (ch === '{')
                    d++;
                else if (ch === '}')
                    d--;
            }
            if (d < 0)
                break;
            if (reassign.test(lines[j]))
                break;
            if (!mention.test(lines[j]))
                continue;
            const line = lines[j];
            // evaluate(..., new InputSource()) is not a second tainted operand beside `name`.
            if (!/\.\s*evaluate\s*\(/.test(line) && otherLocalOperand(line, name))
                continue;
            sanitizers.push({
                type: 'java_regex_charset_early_return_guard',
                method: 'matches',
                line: j + 1,
                sanitizes: ['xpath_injection', 'ldap_injection', 'sql_injection', 'command_injection',
                    'path_traversal', 'xss', 'open_redirect', 'external_taint_escape'],
            });
        }
    }
    return sanitizers;
}
/** RFC 4515 parenthesis escaping on a Java filter builder (cognium-dev #1246 ldap tier-1). */
function findJavaLdapRfc4515EscapeSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    const escaped = new Set();
    const assignHead = /^\s*(?:[\w.<>[\]]+\s+)?([A-Za-z_]\w*)\s*=(?!=)\s*(.*)$/;
    for (let i = 0; i < lines.length; i++) {
        let text = lines[i];
        let j = i;
        while (!/;\s*$/.test(text) && j + 1 < lines.length && j < i + 8) {
            j++;
            text += ' ' + lines[j].trim();
        }
        if (!/\.\s*replace\s*\(\s*"\("\s*,/.test(text) || !/\.\s*replace\s*\(\s*"\)"\s*,/.test(text)) {
            continue;
        }
        const m = assignHead.exec(lines[i]);
        if (m)
            escaped.add(m[1]);
    }
    if (escaped.size === 0)
        return sanitizers;
    const filterSafe = new Set(escaped);
    for (let pass = 0; pass < 8; pass++) {
        let grew = false;
        for (let i = 0; i < lines.length; i++) {
            const m = assignHead.exec(lines[i]);
            if (!m)
                continue;
            const lhs = m[1];
            if (filterSafe.has(lhs))
                continue;
            const rhs = m[2] ?? '';
            if (![...filterSafe].some((n) => new RegExp(String.raw `\b${n}\b`).test(rhs)))
                continue;
            if (!/\(uid=|\+/.test(rhs))
                continue;
            filterSafe.add(lhs);
            grew = true;
        }
        if (!grew)
            break;
    }
    for (let i = 0; i < lines.length; i++) {
        if (!/\.\s*search\s*\(/.test(lines[i]))
            continue;
        for (const name of filterSafe) {
            const built = new RegExp(`"[^"]*"\\s*\\+\\s*\\b${name}\\b|\\+\\s*\\b${name}\\b`);
            if (built.test(lines[i]) || new RegExp(`\\(\\s*"[^"]*"\\s*,\\s*\\b${name}\\b`).test(lines[i])) {
                sanitizers.push({
                    type: 'java_ldap_rfc4515_escape',
                    method: 'replace',
                    line: i + 1,
                    sanitizes: ['ldap_injection'],
                });
            }
        }
    }
    return sanitizers;
}
/** Same-file XPath literal wrapper helpers (`xpathLiteral`, concat-based) (#1246). */
function findJavaXpathLiteralWrapperSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    const declRe = /^\s*(?:public|private|protected)?\s*(?:static\s+)?String\s+([A-Za-z_]\w*)\s*\(/;
    const literalBody = /\breturn\s+(?:"[^"]*"\s*\+|concat\s*\(|'[^']*'\s*\+)/;
    const wrappers = new Set();
    for (let i = 0; i < lines.length; i++) {
        const m = declRe.exec(lines[i]);
        if (!m)
            continue;
        let end = Math.min(lines.length, i + 12);
        for (let j = i + 1; j < end; j++) {
            if (declRe.test(lines[j])) {
                end = j;
                break;
            }
        }
        if (literalBody.test(lines.slice(i, end).join('\n')))
            wrappers.add(m[1]);
    }
    if (wrappers.size === 0)
        return sanitizers;
    for (let i = 0; i < lines.length; i++) {
        for (const name of wrappers) {
            if (declRe.test(lines[i]) && new RegExp(`\\b${name}\\s*\\(`).test(lines[i]))
                continue;
            if (!new RegExp(`\\b${name}\\s*\\(`).test(lines[i]))
                continue;
            if (!/\.\s*evaluate\s*\(/.test(lines[i]) && !/XPath/.test(lines[i]))
                continue;
            sanitizers.push({
                type: 'java_xpath_literal_wrapper',
                method: name,
                line: i + 1,
                sanitizes: ['xpath_injection'],
            });
        }
    }
    return sanitizers;
}
/**
 * Java HttpServletResponse.sendRedirect open_redirect guards (cognium-dev #1246).
 *
 * (1) Same-site relative path: `startsWith("/")` with `//` and `/\` rejected.
 * (2) Parsed URI host equality: `new URI(v)` then `"host".equals(h)` / `h.equals("host")`
 *     before `sendRedirect(v)`.
 */
function findJavaOpenRedirectGuardSanitizers(code) {
    const lines = code.split('\n');
    return [
        ...findJavaRelativeRedirectGuardSanitizers(lines),
        ...findJavaUriHostRedirectGuardSanitizers(lines),
    ];
}
function findJavaRelativeRedirectGuardSanitizers(lines) {
    const sanitizers = [];
    const sendRe = /\bsendRedirect\s*\(/;
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const cond = raw.replace(/\s+/g, '');
        if (!/\bif\s*\(/.test(raw))
            continue;
        let v;
        const dblSuffix = '.startsWith("//")';
        const at = cond.indexOf(dblSuffix);
        if (at > 0) {
            let k = at;
            while (k > 0 && /[\w.]/.test(cond[k - 1]))
                k--;
            v = cond.slice(k, at).replace(/^!+/, '');
        }
        if (!v || !/^[A-Za-z_]\w*$/.test(v))
            continue;
        const slash = `${v}.startsWith("/")`;
        const dbl = `${v}.startsWith("//")`;
        const back = `${v}.startsWith("/\\\\")`;
        const accept = cond.includes('&&') &&
            !cond.includes('||') &&
            cond.includes(slash) &&
            !cond.includes(`!${slash}`) &&
            cond.includes(dbl) &&
            cond.includes(`!${dbl}`) &&
            cond.includes(back) &&
            cond.includes(`!${back}`);
        if (!accept)
            continue;
        const block = jsBracedBlockLines(lines, i);
        if (!block)
            continue;
        const ref = new RegExp(`\\b${v}\\b`);
        for (let k = 0; k < block.length; k++) {
            const ln = lines[i + k];
            if (sendRe.test(ln) && ref.test(ln)) {
                sanitizers.push({
                    type: 'java_relative_redirect_guard',
                    method: 'startsWith',
                    line: i + k + 1,
                    sanitizes: ['open_redirect'],
                });
            }
        }
    }
    return sanitizers;
}
function findJavaUriHostRedirectGuardSanitizers(lines) {
    const sanitizers = [];
    const sendRe = /\bsendRedirect\s*\(/;
    const parsedFrom = new Map();
    for (const line of lines) {
        const m = line.match(/\b([A-Za-z_]\w*)\s*=\s*new\s+URI\s*\(\s*([A-Za-z_]\w*)\s*\)/);
        if (m)
            parsedFrom.set(m[1], m[2]);
    }
    const hostFromUri = new Map();
    for (const line of lines) {
        const m = line.match(/\b(?:String\s+)?([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\s*\.\s*getHost\s*\(\s*\)/);
        if (m)
            hostFromUri.set(m[1], m[2]);
    }
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const literalEqualsHost = line.match(/\bif\s*\(\s*"(?:[^"\\]|\\.)*"\s*\.\s*equals\s*\(\s*([A-Za-z_]\w*)\s*\)/) ??
            line.match(/\bif\s*\(\s*([A-Za-z_]\w*)\s*\.\s*equals\s*\(\s*"(?:[^"\\]|\\.)*"\s*\)/);
        if (!literalEqualsHost)
            continue;
        const hostVar = literalEqualsHost[1];
        const uriVar = hostFromUri.get(hostVar);
        if (!uriVar)
            continue;
        const rawVar = parsedFrom.get(uriVar);
        if (!rawVar)
            continue;
        const block = jsBracedBlockLines(lines, i);
        if (!block)
            continue;
        const rawRe = new RegExp(`\\b${rawVar}\\b`);
        for (let k = 0; k < block.length; k++) {
            const ln = lines[i + k];
            if (sendRe.test(ln) && rawRe.test(ln)) {
                sanitizers.push({
                    type: 'java_uri_host_redirect_guard',
                    method: 'getHost',
                    line: i + k + 1,
                    sanitizes: ['open_redirect'],
                });
            }
        }
    }
    return sanitizers;
}
/**
 * The lines a guard on `v` at line index `from` may credit: from `from` to the end of the block that encloses it
 * (the handler or function the guard is in: the first `}` that closes a brace opened before `from`), stopping
 * before any reassignment of `v` (`v = …`, `v += …`, `let|const|var v = …`). Another handler in the same file, or the
 * variable after it is reassigned, is never credited by this guard. Braces inside string literals and comments
 * are not counted apart (a guard line with unbalanced quoted braces credits less, never more).
 */
function jsGuardCreditLines(lines, from, v) {
    const esc = v.replace(/[.$]/g, '\\$&');
    const reassign = new RegExp(`(?:^|[^\\w$.])(?:(?:let|const|var)\\s+)?${esc}\\s*(?:[+\\-*/%|&^]?=)(?!=)`);
    const out = [];
    let depth = 0;
    for (let l = from; l < lines.length; l++) {
        const line = lines[l];
        if (l > from && reassign.test(line))
            break;
        out.push(l);
        for (const c of line) {
            if (c === '{')
                depth++;
            else if (c === '}') {
                depth--;
                if (depth < 0)
                    return out; // the enclosing block closed on this line
            }
        }
    }
    return out;
}
/** Lines of one `{ ... }` block starting at `startLineIdx` (inclusive). */
function jsBracedBlockLines(lines, startLineIdx) {
    let depth = 0;
    let started = false;
    const out = [];
    for (let i = startLineIdx; i < lines.length; i++) {
        const l = lines[i];
        for (const c of l) {
            if (c === '{') {
                depth++;
                started = true;
            }
            else if (c === '}') {
                depth--;
            }
        }
        out.push(l);
        if (started && depth === 0)
            return out;
    }
    return null;
}
/**
 * True when `bodyLines` contains a rejecting allow-list guard on canonical path
 * variable `canon` (single-root startsWith or multi-root `.some` equality/prefix).
 */
function jsPathCanonicalAllowlistGuardRejects(bodyLines, canon, terminatorRe) {
    const esc = canon.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const singleRoot = new RegExp(`if\\s*\\(\\s*!\\s*${esc}\\s*\\.\\s*startsWith\\s*\\(`);
    const multiRootLine = (line) => /if\s*\(\s*!\s*[A-Za-z_\w]*\.some\s*\(/.test(line) &&
        new RegExp(`\\b${esc}\\b\\s*===\\s*\\w+\\s*\\|\\|\\s*\\b${esc}\\b\\.startsWith\\s*\\(`).test(line);
    for (let j = 0; j < bodyLines.length; j++) {
        const line = bodyLines[j];
        if (!singleRoot.test(line) && !multiRootLine(line))
            continue;
        if (guardRejects(bodyLines, j, terminatorRe, 2))
            return true;
    }
    return false;
}
/**
 * JS/TS: a helper returns `path.resolve(param)` only after a constant-root
 * allow-list guard (startsWith or ROOTS.some equality/prefix) with throw/return
 * on failure (cognium-dev#1146).
 */
function findJsPathAllowlistHelperSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    const terminatorRe = /\b(?:throw|return)\b/;
    const qualified = new Set();
    for (let i = 0; i < lines.length; i++) {
        const fnStart = lines[i].match(/\bfunction\s+([A-Za-z_]\w*)\s*\(\s*([A-Za-z_]\w*)\s*\)\s*\{/);
        if (!fnStart)
            continue;
        const fnName = fnStart[1];
        const param = fnStart[2];
        const bodyLines = jsBracedBlockLines(lines, i);
        if (!bodyLines)
            continue;
        const bodyText = bodyLines.join('\n');
        const resolveRe = new RegExp(`\\b(?:const|let|var)\\s+([A-Za-z_\\w]*)\\s*=\\s*(?:(?:node:)?path|nodePath|Path)\\s*\\.\\s*(?:resolve|normalize)\\s*\\(\\s*${param}\\s*\\)`);
        const resolveM = resolveRe.exec(bodyText);
        if (!resolveM)
            continue;
        const canon = resolveM[1];
        if (!jsPathCanonicalAllowlistGuardRejects(bodyLines, canon, terminatorRe))
            continue;
        if (!new RegExp(`\\breturn\\s+${canon}\\b`).test(bodyText))
            continue;
        qualified.add(fnName);
    }
    for (const fnName of qualified) {
        const escFn = fnName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const callAssign = new RegExp(`\\b(?:const|let|var)\\s+([A-Za-z_\\w]*)\\s*=\\s*${escFn}\\s*\\(`);
        for (let i = 0; i < lines.length; i++) {
            const m = callAssign.exec(lines[i]);
            if (!m)
                continue;
            const outVar = m[1];
            const varRef = new RegExp(`\\b${outVar}\\b`);
            for (let l = i; l < lines.length; l++) {
                if (!varRef.test(lines[l]))
                    continue;
                sanitizers.push({
                    type: 'js_path_allowlist_helper',
                    method: fnName,
                    line: l + 1,
                    sanitizes: ['path_traversal', 'external_taint_escape'],
                });
            }
        }
    }
    return sanitizers;
}
/**
 * JS/TS: bounded-command allowlist guard sanitizer (cognium-dev #223
 * REG-144-17/18/19).
 *
 * Pattern recognized:
 *
 *   const ALLOWED = ['npm', 'yarn', 'pnpm'];
 *   if (!ALLOWED.includes(tool)) throw new Error('unknown tool');
 *   execFile(tool, args);
 *
 * When a tainted variable is guarded by an `if (!ALLOW.includes(v))` /
 * `if (!ALLOW.has(v))` / `if (ALLOW.indexOf(v) < 0)` check followed by
 * a terminating `throw` / `return`, subsequent references to that
 * variable point at a value from the allowlist. The value is one of a
 * fixed set of literals — exec with that value as the program slot
 * cannot smuggle shell metacharacters. Emits a `command_injection` +
 * `external_taint_escape` sanitizer for every downstream reference.
 *
 * The allowlist name must look like an allowlist: SHOUTY_CASE
 * (`ALLOWED`, `TOOLS`, `CMDS`) OR contain a substring like `allowed`,
 * `accepted`, `whitelist`, `permitted`, `valid`, `approved`, `cmds`,
 * `commands`, `tools`. Conservative bias: an untyped
 * `if (!x.includes(v))` on an arbitrary `x` does NOT emit the
 * sanitizer.
 */
function findJsCommandAllowlistGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // Two-branch match: SHOUTY_CASE (case-sensitive) OR name containing
    // a known allowlist token (case-insensitive substring test done in
    // code, not via /i flag, so SHOUTY_CASE stays strict).
    const shoutyCase = /^[A-Z][A-Z0-9_]+$/;
    const allowlistTokens = /(?:allowed|accepted|whitelist|permitted|valid|approved|cmds|commands|tools)/i;
    const isAllowlistName = (n) => shoutyCase.test(n) || allowlistTokens.test(n);
    // `if (!ALLOW.has(v))` / `if (!ALLOW.includes(v))`
    const guardHas = /\bif\s*\(\s*!\s*([A-Za-z_]\w*)\s*\.\s*(?:has|includes)\s*\(\s*([A-Za-z_]\w*)\s*\)\s*\)/;
    // `if (ALLOW.indexOf(v) < 0)` / `=== -1`
    const guardIndexOf = /\bif\s*\(\s*([A-Za-z_]\w*)\s*\.\s*indexOf\s*\(\s*([A-Za-z_]\w*)\s*\)\s*(?:<\s*0|===\s*-1|==\s*-1)\s*\)/;
    const terminator = /\b(?:return|throw|res\s*\.\s*status\s*\([^)]*\)\s*\.\s*(?:send|end|json))/;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        let m = guardHas.exec(line);
        let allow = null;
        let guardedVar = null;
        if (m) {
            allow = m[1];
            guardedVar = m[2];
        }
        else {
            m = guardIndexOf.exec(line);
            if (m) {
                allow = m[1];
                guardedVar = m[2];
            }
        }
        if (!allow || !guardedVar)
            continue;
        if (!isAllowlistName(allow))
            continue;
        // Confirm the guard body terminates (throw / return). Same-line
        // single-statement form is common: `if (!A.includes(v)) throw ...;`
        let bodyHasTerminator = terminator.test(line);
        let blockEnd = i;
        if (!bodyHasTerminator) {
            // Block-form: scan forward for the closing brace and require a
            // terminator inside.
            let braceDepth = 0;
            let started = false;
            const maxScan = Math.min(lines.length, i + 26);
            for (let j = i; j < maxScan; j++) {
                const ln = lines[j];
                for (const ch of ln) {
                    if (ch === '{') {
                        braceDepth++;
                        started = true;
                    }
                    else if (ch === '}') {
                        braceDepth--;
                        if (started && braceDepth === 0) {
                            blockEnd = j;
                            break;
                        }
                    }
                }
                if (started && j > i && terminator.test(ln))
                    bodyHasTerminator = true;
                if (started && braceDepth === 0 && blockEnd !== i)
                    break;
            }
            if (!started || !bodyHasTerminator)
                continue;
        }
        const varRefRe = new RegExp(`\\b${guardedVar}\\b`);
        for (let l = blockEnd + 1; l < lines.length; l++) {
            if (!varRefRe.test(lines[l]))
                continue;
            sanitizers.push({
                type: 'js_command_allowlist_guard',
                method: 'if',
                line: l + 1,
                sanitizes: ['command_injection', 'external_taint_escape'],
            });
        }
    }
    return sanitizers;
}
/**
 * Java: Path.resolve(...).normalize() + startsWith(ROOT) guard
 * sanitizer (cognium-dev #216 Sprint 76 Pattern B).
 *
 * Pattern recognized:
 *
 *   private static final Path ROOT = Paths.get("/data");
 *   public Path safe(String name) throws Exception {
 *       Path full = ROOT.resolve(name).normalize();
 *       if (!full.startsWith(ROOT)) throw new SecurityException("escape");
 *       return full;
 *   }
 *
 * Note: `.normalize()` alone is not safe (absolute-path arguments
 * replace ROOT entirely); the load-bearing check is the subsequent
 * `<full>.startsWith(<ROOT>)` guard with a terminator. Both the
 * normalize chain and the matching guard must be present to emit
 * the sanitizer.
 *
 * Emits a `path_traversal` + `external_taint_escape` sanitizer at
 * the resolve line and at every subsequent line that references the
 * normalized variable.
 */
function findJavaPathNormalizeStartsWithGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // <var> = <root>.resolve(<arg>).normalize()
    // Also accepts Paths.get(<root>, <arg>).normalize() and
    // Path.of(<root>, <arg>).normalize() chained forms.
    const resolveNormalizeRe = /\b([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\s*\.\s*resolve\s*\([^)]*\)\s*\.\s*normalize\s*\(\s*\)/;
    const startsWithGuardRe = (varName, rootName) => new RegExp(`if\\s*\\(\\s*!\\s*${varName}\\s*\\.\\s*startsWith\\s*\\(\\s*${rootName}\\s*\\)\\s*\\)`);
    const terminatorRe = /\b(throw|return)\b/;
    // First pass: find every normalize-chain declaration and remember
    // its line + variable + root identifier.
    const candidates = [];
    for (let i = 0; i < lines.length; i++) {
        const m = resolveNormalizeRe.exec(lines[i]);
        if (!m)
            continue;
        candidates.push({ line: i + 1, fullVar: m[1], rootVar: m[2] });
    }
    if (candidates.length === 0)
        return sanitizers;
    // Second pass: confirm each candidate has a matching startsWith
    // guard with a terminator on the same or next line.
    for (const c of candidates) {
        const guardRe = startsWithGuardRe(c.fullVar, c.rootVar);
        let guardLine = -1;
        // Search ahead up to 6 lines for the guard.
        for (let l = c.line; l < Math.min(lines.length, c.line + 6); l++) {
            if (!guardRe.test(lines[l]))
                continue;
            // The terminator may be on the same line (single-line if) or on the next
            // line (block-form if) — but never the enclosing function's own
            // terminator reached past a guard block that already closed. See
            // `guardRejects` (#333).
            if (guardRejects(lines, l, terminatorRe, 2)) {
                guardLine = l + 1;
                break;
            }
        }
        if (guardLine < 0)
            continue;
        // Emit on the resolve line and on every subsequent line that
        // references the normalized variable (covers the `return full;`
        // / `Files.read(full)` / etc. sink sites).
        const varRefRe = new RegExp(`\\b${c.fullVar}\\b`);
        sanitizers.push({
            type: 'java_path_normalize_startswith_guard',
            method: 'normalize',
            line: c.line,
            sanitizes: ['path_traversal', 'external_taint_escape'],
        });
        for (let l = c.line; l < lines.length; l++) {
            if (!varRefRe.test(lines[l]))
                continue;
            sanitizers.push({
                type: 'java_path_normalize_startswith_guard',
                method: 'normalize',
                line: l + 1,
                sanitizes: ['path_traversal', 'external_taint_escape'],
            });
        }
    }
    return sanitizers;
}
/**
 * Java: `Path.getFileName()` path-traversal sanitizer (cognium-dev #239
 * C4 residual — 3.159.0).
 *
 * `java.nio.file.Path.getFileName()` returns the *last* name in the
 * path (the leaf filename) as a fresh `Path`. Any path-separator
 * content — including `..`/`../` traversal payloads — is stripped
 * because those are separators, not filename characters. Chained with
 * `.toString()` this is the canonical Java stanza for "keep only the
 * user-supplied filename, discard any directory prefix":
 *
 *   String leaf = Paths.get(request.getParameter("f"))
 *                     .getFileName().toString();
 *   Path target = Paths.get(BASE, leaf);            // safe
 *
 * Recognition is conservative and receiver-anchored: the `.getFileName()`
 * call must be chained directly onto `Paths.get(...)` or `Path.of(...)`
 * to distinguish this sanitizer from the *taint source* case of
 * `Part.getFileName()` (Servlet multipart) / `MultipartFile.getFileName()`
 * (Spring) / `MimeBodyPart.getFileName()` (Jakarta Mail), all of which
 * return the attacker-supplied filename and stay tainted.
 *
 * Emits a `path_traversal` + `external_taint_escape` sanitizer on the
 * assignment line and on every subsequent line that references the
 * bound variable (mirrors the `normalize()+startsWith()` emitter shape).
 */
/**
 * Java: `if (!<file>.getCanonicalPath().startsWith(<base>)) throw/return`
 * canonical-path containment guard (cognium-dev#269). The OWASP-recommended
 * java.io.File defence: resolve the file to its canonical (symlink- and
 * `..`-collapsed) path and reject anything that escapes the base directory
 * before any filesystem use. The nio `resolve().normalize()+startsWith` form is
 * handled by the sibling detector; this covers the java.io.File API.
 *
 * Reject polarity only (`!<file>.getCanonicalPath().startsWith(...)` with a
 * throwing/returning body). Credits the guarded File variable and its one-hop
 * derivations from the guard line forward.
 */
function findJavaCanonicalPathStartsWithGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    const guardRe = /\bif\s*\(\s*!\s*([A-Za-z_]\w*)\s*\.\s*getCanonicalPath\s*\(\s*\)\s*\.\s*startsWith\s*\(/;
    const terminatorRe = /\b(throw|return)\b/;
    const assignRe = /^\s*(?:[A-Za-z_][\w.<>[\]]*\s+)?([A-Za-z_]\w*)\s*=(?!=)\s*(.*)$/;
    for (let i = 0; i < lines.length; i++) {
        const m = guardRe.exec(lines[i]);
        if (!m)
            continue;
        if (!guardRejects(lines, i, terminatorRe, 6))
            continue;
        // cognium-dev#618: a string-prefix check against a canonical base with no
        // trailing separator is the prefix-confusion bypass, not a guard.
        const base = javaCallArgument(lines.slice(i).join('\n'), m.index + m[0].length - 1);
        if (base !== null && javaCanonicalBaseLacksSeparator(lines, i, base))
            continue;
        const guarded = new Set([m[1]]);
        const mentions = (t) => {
            for (const n of guarded)
                if (new RegExp(`\\b${n}\\b`).test(t))
                    return true;
            return false;
        };
        // Credit the guarded File across the whole scan, not just forward from the
        // guard: a canonical-path containment check proves the File is contained
        // regardless of where it was constructed, so the `new File(base, tainted)`
        // construction sink (which precedes the guard) is safe too. Derivations are
        // still tracked in source order.
        for (let l = 0; l < lines.length; l++) {
            const lt = lines[l];
            const a = assignRe.exec(lt);
            if (a) {
                if (mentions(a[2]))
                    guarded.add(a[1]);
                else if (a[1] !== m[1])
                    guarded.delete(a[1]);
            }
            if (mentions(lt)) {
                sanitizers.push({
                    type: 'java_canonical_startswith_guard',
                    method: 'getCanonicalPath',
                    line: l + 1,
                    sanitizes: ['path_traversal', 'external_taint_escape'],
                });
            }
        }
    }
    return sanitizers;
}
/**
 * Identifiers allowed in the initializer of a constant allowlist collection.
 * Anything else (a method parameter, a request read, a config lookup) means
 * the membership set is not a fixed set of literals.
 */
const JAVA_LITERAL_COLLECTION_IDENTS = new Set([
    'new', 'String', 'Set', 'List', 'of', 'copyOf', 'Arrays', 'asList',
    'HashSet', 'TreeSet', 'LinkedHashSet', 'ArrayList', 'LinkedList',
    'Collections', 'unmodifiableSet', 'unmodifiableList',
    'ImmutableSet', 'ImmutableList', 'java', 'util',
]);
/**
 * cognium-dev#668 — Java reflection allowlist guard.
 *
 *   private static final Set<String> ALLOWED = Set.of("a.Csv", "a.Json");
 *   if (!ALLOWED.contains(cls)) { throw new SecurityException("denied"); }
 *   return Class.forName(cls).getDeclaredConstructor().newInstance();
 *
 * Past a rejecting `!<SET>.contains(<v>)` guard, `<v>` is one of the set's
 * literals, so the class it names is chosen by the code, not the requester.
 * Positive evidence only: `<SET>` must be a `final` field or local of this
 * file whose initializer is nothing but string literals inside the standard
 * collection factories, and the guard must reject (throw / return). Credits
 * `<v>` on later lines of the enclosing method until `<v>` is reassigned.
 * Scoped to reflective instantiation sinks (`code_injection`, `deserialization`);
 * other sink types are untouched.
 */
function findJavaReflectionAllowlistGuardSanitizers(code, types) {
    const sanitizers = [];
    const lines = code.split('\n');
    const guardRe = /\bif\s*\(\s*!\s*(?:this\s*\.\s*|[A-Z]\w*\s*\.\s*)?([A-Za-z_]\w*)\s*\.\s*contains\s*\(\s*([A-Za-z_]\w*)\s*\)\s*\)/;
    const terminatorRe = /\b(throw|return)\b/;
    // Factory / constructor tokens that prove the initializer is a collection of
    // literals. A bare `final String ALLOWED = "…"` leaves no idents after string
    // stripping (so `.every` would pass) and `String.contains` is substring — not
    // an allowlist. Require at least one of these.
    const LITERAL_COLLECTION_FACTORIES = new Set([
        'of', 'copyOf', 'asList', 'HashSet', 'TreeSet', 'LinkedHashSet',
        'ArrayList', 'LinkedList', 'unmodifiableSet', 'unmodifiableList',
        'ImmutableSet', 'ImmutableList',
    ]);
    /**
     * Nearest declaration of `name` at or above `fromLine` (0-based). A closer
     * non-final binding (local, `var`, parameter) wins over an earlier `final`
     * field; only a nearest `final` literal collection returns true.
     */
    const isLiteralCollection = (name, fromLine) => {
        const finalDeclRe = new RegExp(`\\bfinal\\b[^=;(]*\\b${name}\\s*=(?!=)`);
        // Type/var declaration or use as a parameter (`Type name` before `=` / `;` / `,` / `)`).
        const anyDeclRe = new RegExp(`\\b(?:[A-Z][\\w.<>,\\[\\]?\\s]*|var)\\s+${name}\\s*[=;,)]`);
        for (let i = fromLine; i >= 0; i--) {
            const line = lines[i];
            if (!anyDeclRe.test(line) && !finalDeclRe.test(line))
                continue;
            const dm = finalDeclRe.exec(line);
            if (!dm)
                return false; // nearer non-final binding — not a fixed allowlist
            // Initializer up to the terminating `;` (may span a few lines).
            let init = line.slice(dm.index + dm[0].length);
            for (let j = i + 1; !init.includes(';') && j < Math.min(lines.length, i + 12); j++)
                init += ' ' + lines[j];
            if (!init.includes(';'))
                return false;
            init = init.slice(0, init.indexOf(';')).replace(/"(?:[^"\\]|\\.)*"/g, '""');
            if (!init.includes('""'))
                return false;
            const idents = init.match(/[A-Za-z_]\w*/g) ?? [];
            // Empty idents (string-only initializer) or no collection factory → not a set.
            if (!idents.some(id => LITERAL_COLLECTION_FACTORIES.has(id)))
                return false;
            if (!idents.every(id => JAVA_LITERAL_COLLECTION_IDENTS.has(id)))
                return false;
            // A mutable collection that is written anywhere is not a fixed set.
            const mutRe = new RegExp(`\\b${name}\\s*\\.\\s*(?:add|addAll|put|putAll|set|replaceAll)\\s*\\(`);
            return !lines.some(l => mutRe.test(l));
        }
        return false;
    };
    for (let i = 0; i < lines.length; i++) {
        const m = guardRe.exec(lines[i]);
        if (!m)
            continue;
        const [, setName, guarded] = m;
        if (!guardRejects(lines, i, terminatorRe, 6))
            continue;
        if (!isLiteralCollection(setName, i))
            continue;
        const method = types
            .flatMap(t => t.methods)
            .filter(mt => mt.start_line <= i + 1 && mt.end_line >= i + 1)
            .sort((a, b) => (a.end_line - a.start_line) - (b.end_line - b.start_line))[0];
        if (!method)
            continue;
        // The guard must sit in the method body's top-level block, so it dominates
        // every later line (not inside an `if` branch, loop or lambda body).
        const before = [...lines.slice(method.start_line - 1, i), lines[i].slice(0, m.index)]
            .join('\n').replace(/"(?:[^"\\]|\\.)*"/g, '""');
        const depth = (before.match(/\{/g) ?? []).length - (before.match(/\}/g) ?? []).length;
        if (depth !== 1)
            continue;
        // Braceless `if`/`for`/`while`/`else` keeps brace-depth 1, so also reject a
        // guard that is the body of a preceding braceless control statement — on the
        // same line (`if (strict) if (!SET.contains(v))`) or the previous statement
        // (`} else` / `else` / `if (x)` without `{`).
        const samePrefix = lines[i].slice(0, m.index).replace(/\/\/.*$/, '').trim();
        let prev = '';
        for (let p = i - 1; p >= method.start_line - 1; p--) {
            const t = lines[p].replace(/\/\/.*$/, '').trim();
            if (!t)
                continue;
            prev = t;
            break;
        }
        const openBraceless = (s) => {
            // Allow a leading `}` so `} else` counts as braceless else.
            const t = s.replace(/^\}+\s*/, '').trim();
            return /^(?:else(?:\s+if\b)?|if|for|while)\b/.test(t) && !s.includes('{');
        };
        if (openBraceless(samePrefix) || (prev && openBraceless(prev)))
            continue;
        const refRe = new RegExp(`(?<![\\w.])${guarded}\\b`);
        // Credit only lines where `<v>` is a whole call argument, `f(<v>)`, so a
        // second tainted value on the same line (`forName(v + other)`) still reports.
        const wholeArgRe = new RegExp(`\\(\\s*${guarded}\\s*\\)`);
        const reassignRe = new RegExp(`(?<![\\w.])${guarded}\\s*(?:=(?!=)|\\+=)`);
        for (let l = i + 1; l < Math.min(method.end_line, lines.length); l++) {
            const lt = lines[l];
            if (reassignRe.test(lt))
                break;
            if (!refRe.test(lt) || !wholeArgRe.test(lt))
                continue;
            sanitizers.push({
                type: 'java_reflection_allowlist_guard',
                method: 'contains',
                line: l + 1,
                sanitizes: ['code_injection', 'deserialization'],
            });
        }
    }
    return sanitizers;
}
/**
 * Does the `if (...)` guard on `lines[i]` actually **reject**?
 *
 * Path-containment guards (`!full.startsWith(root)`) only sanitise when the
 * failing branch leaves — returns or throws. A guard that merely logs lets
 * control fall through to the sink, so the path was never rejected and the
 * value is still attacker-controlled.
 *
 * cognium-dev#333: three guards got this wrong the same way. They scanned
 * forward from the guard line for a `return`/`throw` without noticing the
 * guard's own block had already closed, so
 *
 *     if (!full.startsWith(root)) { log("odd"); }
 *     return read(full);              // <- this return was credited
 *
 * found the *enclosing method's* terminator and suppressed a genuine
 * path_traversal. Rust's equivalent (`findRustCanonicalizeGuardSanitizers`) was
 * the only one written correctly — it requires the guard line to open a block,
 * brace-matches to the close, and demands the terminator inside. This gives the
 * other three the same discipline cheaply.
 *
 * `window` bounds the forward scan and preserves each caller's original reach:
 * the canonical-path guard scanned six lines, the normalize and path.resolve
 * guards only looked at the next one.
 */
function guardRejects(lines, i, terminatorRe, window) {
    // Single-line rejecting form: `if (!full.startsWith(root)) return null;`
    if (terminatorRe.test(lines[i]))
        return true;
    // Block opens and closes on the guard line with no terminator inside it, so
    // control falls through: `if (!full.startsWith(root)) { log("odd"); }`.
    const opens = (lines[i].match(/\{/g) ?? []).length;
    const closes = (lines[i].match(/\}/g) ?? []).length;
    if (opens > 0 && closes >= opens)
        return false;
    for (let j = i + 1; j < Math.min(lines.length, i + window); j++) {
        if (terminatorRe.test(lines[j]))
            return true;
        // Reached the end of the guard body without terminating.
        if (lines[j].includes('}'))
            return false;
    }
    return false;
}
/**
 * C# `Path.GetFullPath(...)` + `!x.StartsWith(root)` reject guard — the
 * canonicalize-then-contain path-traversal defence (cognium-dev#286 C).
 *
 * Counterpart of `findJavaCanonicalPathStartsWithGuardSanitizers` and
 * `findJsPathResolveStartsWithGuardSanitizers`; C# was the only one of the
 * three missing it, so the OWASP-canonical shape reported a false positive:
 *
 *   var root = Path.GetFullPath("/srv/data") + Path.DirectorySeparatorChar;
 *   var full = Path.GetFullPath(Path.Combine(root, input));
 *   if (!full.StartsWith(root)) return;
 *   File.ReadAllText(full);            // was path_traversal
 *
 * `Path.GetFileName` is already credited, but it cannot express this case —
 * it flattens the path, so a legitimate subdirectory cannot be preserved.
 *
 * One requirement the Java version gets for free. There, canonicalisation and
 * the containment test are the same expression
 * (`!f.getCanonicalPath().startsWith(base)`), so matching the guard proves the
 * value is canonical. In C# they are separate statements, and the guard alone
 * is just `full.StartsWith(root)` — indistinguishable from an ordinary string
 * prefix test. Crediting on the guard alone would silence path_traversal for
 * any `if (!name.StartsWith("x")) return;`. So the guarded variable must also
 * be traceable to an assignment whose right-hand side calls
 * `Path.GetFullPath(`.
 *
 * Scope note: only the **reject** polarity (`if (!x.StartsWith(root))` plus a
 * `return`/`throw`) is credited, matching the Java precedent. The enclosing
 * form `if (x.StartsWith(root)) { … }` still reports, and a test pins that so
 * the gap stays visible rather than silently assumed.
 */
/**
 * cognium-dev#293 (Java cell): membership in a literal allow-list followed by
 * a reject is a guard.
 *
 *   if (!Set.of("locale", "theme").contains(key)) throw new IllegalArgumentException();
 *   req.getSession().setAttribute(key, value);       // was trust_boundary on `key`
 *
 * Past the guard, `key` is one of the listed string constants. The set must
 * be written out as string literals: inline `Set.of` / `List.of` /
 * `Arrays.asList`, or a `static final` constant of the same file initialised
 * from one of them. A set built any other way (a parameter, a config read, a
 * mutable collection) is not credited: its contents are unknown.
 *
 * Only the guarded variable is credited, from the guard to the end of the
 * enclosing method or the variable's next reassignment, and only when the
 * guard rejects (`guardRejects`).
 */
const JAVA_OPERAND_KEYWORDS = new Set([
    'new', 'return', 'this', 'super', 'null', 'true', 'false', 'throw', 'if', 'else', 'instanceof',
    'int', 'long', 'short', 'byte', 'char', 'boolean', 'double', 'float', 'var', 'final',
]);
/**
 * True when `expr` is only `name`, string literals, `.length()` / `.size()`,
 * and `+` (no other locals or value-producing calls).
 */
function javaExprOnlyGuardedAndLits(expr, name) {
    let s = expr
        .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '')
        .replace(/\.\s*(?:length|size)\s*\(\s*\)/g, '')
        .replace(new RegExp(String.raw `\b${name}\b`, 'g'), '');
    s = s.replace(/[+\s()]/g, '');
    return s.length === 0;
}
/** Top-level comma-separated arguments of a call, respecting quotes and nesting. */
function javaSplitCallArgs(argsText) {
    const out = [];
    let depth = 0;
    let quote = null;
    let start = 0;
    for (let i = 0; i < argsText.length; i++) {
        const c = argsText[i];
        if (quote) {
            if (c === '\\') {
                i++;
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
        if (c === '(' || c === '[' || c === '{')
            depth++;
        else if (c === ')' || c === ']' || c === '}')
            depth--;
        else if (c === ',' && depth === 0) {
            out.push(argsText.slice(start, i).trim());
            start = i + 1;
        }
    }
    const last = argsText.slice(start).trim();
    if (last || out.length > 0)
        out.push(last);
    return out;
}
/**
 * True when a call on `line` (other than length/size) has an argument that is
 * not only string literals and the guarded variable — a raw operand.
 */
function javaCallHasRawArgument(line, name) {
    const re = /\b([A-Za-z_]\w*)\s*\(/g;
    let m;
    while ((m = re.exec(line)) !== null) {
        const method = m[1];
        if (method === 'length' || method === 'size')
            continue;
        const open = m.index + m[0].length - 1;
        let depth = 0;
        let quote = null;
        let end = -1;
        for (let i = open; i < line.length; i++) {
            const c = line[i];
            if (quote) {
                if (c === '\\') {
                    i++;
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
            else if (c === ')') {
                depth--;
                if (depth === 0) {
                    end = i;
                    break;
                }
            }
        }
        if (end < 0)
            continue;
        for (const arg of javaSplitCallArgs(line.slice(open + 1, end))) {
            if (!arg)
                continue;
            if (!javaExprOnlyGuardedAndLits(arg, name))
                return true;
        }
    }
    return false;
}
/**
 * True when `line` reads a lower-case identifier other than `name` as a value
 * (not a receiver, call name, member, type, constant or the assigned local),
 * or a call whose argument is not only string literals / `name` (a call-shaped
 * raw operand such as `req.getParameter("level")` beside the guarded local).
 */
function otherLocalOperand(line, name) {
    if (javaCallHasRawArgument(line, name))
        return true;
    const s = line
        .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""')
        .replace(/^\s*(?:[\w<>[\],.?]+\s+)?[A-Za-z_]\w*\s*=(?!=)/, ' ')
        .replace(/\.\s*[A-Za-z_]\w*/g, ' ')
        .replace(/\b[A-Za-z_]\w*(?=\s*[.(])/g, ' ');
    return (s.match(/\b[a-z_]\w*\b/g) ?? []).some(id => id !== name && !JAVA_OPERAND_KEYWORDS.has(id));
}
function findJavaLiteralAllowlistGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    const literalList = String.raw `(?:Set|List)\s*\.\s*of|Arrays\s*\.\s*asList`;
    const literalArgs = String.raw `\(\s*"(?:[^"\\]|\\.)*"(?:\s*,\s*"(?:[^"\\]|\\.)*")*\s*\)`;
    // Constants declared from a literal list in this file.
    const constants = new Set();
    const constRe = new RegExp(String.raw `\bstatic\s+final\s+[\w<>,.\s]+?\s([A-Za-z_]\w*)\s*=\s*(?:${literalList})\s*${literalArgs}\s*;`);
    for (const l of lines) {
        const m = constRe.exec(l);
        if (m)
            constants.add(m[1]);
    }
    const guardRe = new RegExp(String.raw `\bif\s*\(\s*!\s*(?:(?:${literalList})\s*${literalArgs}|([A-Za-z_]\w*))\s*\.\s*contains\s*\(\s*([A-Za-z_]\w*)\s*\)\s*\)`);
    const terminatorRe = /\b(throw|return)\b/;
    for (let i = 0; i < lines.length; i++) {
        const m = guardRe.exec(lines[i]);
        if (!m)
            continue;
        if (m[1] !== undefined && !constants.has(m[1]))
            continue;
        if (!guardRejects(lines, i, terminatorRe, 6))
            continue;
        const name = m[2];
        const mention = new RegExp(String.raw `(?<![\w.])${name}\b`);
        const reassign = new RegExp(String.raw `^\s*(?:[\w.<>[\]]+\s+)?${name}\s*=(?!=)`);
        // Skip the guard's own block, then credit to the end of the enclosing method.
        let start = i + 1;
        if (/\{\s*$/.test(lines[i])) {
            for (let d = 0, j = i; j < lines.length; j++) {
                for (const ch of lines[j]) {
                    if (ch === '{')
                        d++;
                    else if (ch === '}')
                        d--;
                }
                if (d <= 0) {
                    start = j + 1;
                    break;
                }
            }
        }
        for (let j = start, d = 0; j < lines.length; j++) {
            for (const ch of lines[j]) {
                if (ch === '{')
                    d++;
                else if (ch === '}')
                    d--;
            }
            if (d < 0)
                break;
            if (reassign.test(lines[j]))
                break;
            if (!mention.test(lines[j]))
                continue;
            // The credit is line-keyed: a line that also carries another local
            // (`"... n='" + who + "' ORDER BY " + col`) would clean `who` too.
            if (otherLocalOperand(lines[j], name))
                continue;
            sanitizers.push({
                type: 'java_literal_allowlist_guard',
                method: 'guard',
                line: j + 1,
                sanitizes: ['trust_boundary', 'sql_injection', 'command_injection', 'path_traversal', 'ssrf',
                    'ldap_injection', 'xpath_injection', 'log_injection', 'xss', 'open_redirect',
                    'external_taint_escape'],
            });
        }
    }
    return sanitizers;
}
/**
 * cognium-dev#272 — a validating predicate followed by an EARLY RETURN is a
 * guard, and the value reaching the sink afterwards is already validated.
 *
 *   if (Array.IndexOf(Allowed, u.Host) < 0) return;     // host allow-list
 *   await client.GetStringAsync(input);                 // reported ssrf
 *
 *   if (!input.All(char.IsLetterOrDigit)) return;       // char-class check
 *   doc.SelectSingleNode("/a[@b='" + input + "']");     // reported xpath
 *
 * Both safe mirrors are clean of their *family* finding after #272's earlier
 * fixes, and both still emit a finding because the guard itself is not
 * credited. The shape is shared with #286-B and with the Java `Set.contains`
 * guard in #293, so the recogniser is written around the PREDICATE rather than
 * around any one sink family.
 *
 * Deliberately limited to predicates that are self-evidently validating:
 * allow-list membership and character-class validation. A user-defined
 * boolean helper (`if (!IsAllowed(input)) return;`, #286-B) is NOT credited
 * here — crediting an arbitrary predicate by name would silence a real flow
 * whenever the helper does not actually validate, which is a false negative no
 * test would catch. That half needs its own evidence.
 *
 * Only the REJECTING direction counts, via `guardRejects`: a guard whose body
 * falls through has not stopped anything.
 */
function findCSharpEarlyReturnGuardSanitizers(code, language) {
    if (language !== 'csharp')
        return [];
    const sanitizers = [];
    const lines = code.split('\n');
    const terminatorRe = /\b(throw|return)\b/;
    // Allow-list membership, rejecting form:
    //   if (Array.IndexOf(Allowed, x) < 0) return;          (also System.Array, == -1)
    //   if (!Allowed.Contains(x)) return;
    // cognium-dev#809: the IndexOf form credits only a `static readonly`
    // string-literal array field the file never writes (see
    // `collectCSharpLiteralArrayFields`); any other array may hold the value.
    const literalArrays = collectCSharpLiteralArrayFields(code);
    const indexOfRe = /\bif\s*\(\s*(?:System\s*\.\s*)?Array\s*\.\s*IndexOf\s*\(\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_][\w.]*)\s*\)\s*(?:<\s*0|==\s*-\s*1)\s*\)/;
    const allowlistRes = [
        /\bif\s*\(\s*!\s*[A-Za-z_][\w.]*\s*\.\s*Contains\s*\(\s*([A-Za-z_][\w.]*)\s*\)\s*\)/,
    ];
    // Character-class validation, rejecting form:
    //   if (!input.All(char.IsLetterOrDigit)) return;
    const charClassRe = /\bif\s*\(\s*!\s*([A-Za-z_][\w.]*)\s*\.\s*All\s*\(\s*char\s*\.\s*Is[A-Za-z]+\s*\)\s*\)/;
    for (let i = 0; i < lines.length; i++) {
        let guardedExpr = null;
        const im = indexOfRe.exec(lines[i]);
        if (im && literalArrays.has(im[1]))
            guardedExpr = im[2];
        if (!guardedExpr)
            for (const re of allowlistRes) {
                const m = re.exec(lines[i]);
                if (m) {
                    guardedExpr = m[1];
                    break;
                }
            }
        if (!guardedExpr) {
            const m = charClassRe.exec(lines[i]);
            if (m)
                guardedExpr = m[1];
        }
        if (!guardedExpr)
            continue;
        if (!guardRejects(lines, i, terminatorRe, 6))
            continue;
        // The guarded expression may be a derivation of the tainted value
        // (`u.Host` guards `u`, and `u` came from `input`), so credit the root
        // identifier as well as the full expression.
        const root = guardedExpr.split('.')[0];
        const guarded = new Set([guardedExpr, root]);
        const assignRe = /^\s*(?:(?:var|string)\s+)?([A-Za-z_]\w*)\s*=(?!=)\s*(.*)$/;
        // Walk BACKWARD first: the guard often validates a DERIVATION of the
        // tainted value while the sink uses the original.
        //
        //   var u = new Uri(input);
        //   if (Array.IndexOf(Allowed, u.Host) < 0) return;   // guards u.Host
        //   await client.GetStringAsync(input);               // uses input
        //
        // Allow-listing the host of the URI built from `input` constrains where
        // `input` can point, so the original is guarded too. Bounded to the
        // identifiers that actually fed the guarded root, transitively.
        for (let b = i - 1; b >= 0; b--) {
            const a = assignRe.exec(lines[b]);
            if (!a || !guarded.has(a[1]))
                continue;
            for (const id of a[2].match(/[A-Za-z_]\w*/g) ?? [])
                guarded.add(id);
        }
        // Anything assigned FROM a guarded value downstream is guarded too.
        const mentions = (t) => {
            for (const n of guarded)
                if (new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(t))
                    return true;
            return false;
        };
        for (let l = i + 1; l < lines.length; l++) {
            const a = assignRe.exec(lines[l]);
            if (a && mentions(a[2]))
                guarded.add(a[1]);
            // cognium-dev#809: a reassignment from anything unguarded ends the
            // credit (`target = Console.ReadLine();` after the guard).
            else if (a)
                guarded.delete(a[1]);
            if (mentions(lines[l])) {
                sanitizers.push({
                    type: 'csharp_early_return_guard',
                    method: 'guard',
                    line: l + 1,
                    sanitizes: ['ssrf', 'xpath_injection', 'ldap_injection', 'path_traversal',
                        'command_injection', 'sql_injection', 'external_taint_escape'],
                });
            }
        }
    }
    return sanitizers;
}
/**
 * cognium-dev#809 — names of `static readonly string[]` fields initialised
 * with string literals only, that the file never writes:
 *
 *   private static readonly string[] KnownHosts = { "a.example", "b.example" };
 *
 * Past `if (Array.IndexOf(KnownHosts, x) < 0) throw …;`, `x` is one of those
 * literals. The C# counterpart of the Python literal-collection membership
 * guard (#563) and the Rust literal-equality guard (#293).
 *
 * `readonly` stops the field being rebound outside an initialiser, but array
 * elements stay writable, so any element store, `ref`/`out` pass,
 * `SetValue`, `Array.<mutator>(…)` naming the field, or plain assignment
 * after the declaration disqualifies it.
 */
function collectCSharpLiteralArrayFields(code) {
    const names = new Set();
    const lit = String.raw `(?:@"(?:[^"]|"")*"|"(?:[^"\\\n]|\\.)*")`;
    const elems = new RegExp(String.raw `^\s*${lit}(?:\s*,\s*${lit})*\s*,?\s*$`);
    const declRe = /((?:\b(?:public|private|protected|internal|static|readonly)\s+)+)string\s*\[\s*\]\s+([A-Za-z_]\w*)\s*=\s*(?:new\s+(?:string\s*)?\[\s*\]\s*)?\{([^{}]*)\}\s*;/g;
    for (const m of code.matchAll(declRe)) {
        const mods = m[1];
        const name = m[2];
        if (!/\bstatic\b/.test(mods) || !/\breadonly\b/.test(mods))
            continue;
        if (!elems.test(m[3]))
            continue;
        const rest = code.slice(0, m.index) + code.slice(m.index + m[0].length);
        const written = new RegExp(String.raw `\b${name}\s*(?:\[[^\]]*\]\s*)?(?:[-+*/%&|^]|\?\?)?=(?!=)` +
            String.raw `|\b(?:ref|out)\s+${name}\b` +
            String.raw `|\b${name}\s*\.\s*SetValue\s*\(` +
            String.raw `|\bArray\s*\.\s*(?:Clear|Copy|ConstrainedCopy|Fill|Resize|Reverse|Sort)\s*\([^;]*\b${name}\b`);
        if (written.test(rest))
            continue;
        names.add(name);
    }
    return names;
}
function findCSharpFullPathStartsWithGuardSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // Variables assigned from an expression that calls Path.GetFullPath(...).
    const assignRe = /^\s*(?:(?:var|string)\s+)?([A-Za-z_]\w*)\s*=(?!=)\s*(.*)$/;
    const fullPathRe = /\bPath\s*\.\s*GetFullPath\s*\(/;
    const canonicalVars = new Set();
    for (const line of lines) {
        const a = assignRe.exec(line);
        if (a && fullPathRe.test(a[2]))
            canonicalVars.add(a[1]);
    }
    if (canonicalVars.size === 0)
        return sanitizers;
    const guardRe = /\bif\s*\(\s*!\s*([A-Za-z_]\w*)\s*\.\s*StartsWith\s*\(/;
    const terminatorRe = /\b(throw|return)\b/;
    for (let i = 0; i < lines.length; i++) {
        const m = guardRe.exec(lines[i]);
        if (!m || !canonicalVars.has(m[1]))
            continue;
        if (!guardRejects(lines, i, terminatorRe, 6))
            continue;
        // Credit the guarded variable across the whole scan, as the Java version
        // does: a containment check proves the path is inside the root regardless
        // of where it was built, so a sink preceding the guard is safe too.
        // Derivations are still tracked in source order.
        const guarded = new Set([m[1]]);
        const mentions = (t) => {
            for (const n of guarded)
                if (new RegExp(`\\b${n}\\b`).test(t))
                    return true;
            return false;
        };
        for (let l = 0; l < lines.length; l++) {
            const lt = lines[l];
            const a = assignRe.exec(lt);
            if (a) {
                if (mentions(a[2]))
                    guarded.add(a[1]);
                else if (a[1] !== m[1])
                    guarded.delete(a[1]);
            }
            if (mentions(lt)) {
                sanitizers.push({
                    type: 'csharp_fullpath_startswith_guard',
                    method: 'GetFullPath',
                    line: l + 1,
                    sanitizes: ['path_traversal', 'external_taint_escape'],
                });
            }
        }
    }
    return sanitizers;
}
function findJavaPathGetFileNameSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // <var> = <rhs> where <rhs> contains `.getFileName()` and the chain
    // that produced its receiver starts with `Paths.get(` or `Path.of(`.
    // Two-step match keeps the regex simple and avoids nested-paren
    // counting on the argument to `Paths.get(...)` (which routinely
    // wraps another call such as `request.getParameter("f")`).
    const assignmentRe = /^\s*(?:(?:final\s+)?[A-Za-z_][\w.<>?,\s\[\]]*?\s+)?([A-Za-z_]\w*)\s*=\s*(.+?);\s*$/;
    const rhsHasGetFileNameRe = /\.\s*getFileName\s*\(\s*\)/;
    const rhsHasPathsChainRe = /\b(?:Paths\s*\.\s*get|Path\s*\.\s*of)\s*\(/;
    // cognium-dev#269: `new File(<arg>).getName()` — java.io.File.getName()
    // returns the last path segment (the leaf filename), stripping any directory
    // prefix and `..` traversal, exactly like nio `Path.getFileName()`. The
    // receiver must be an inline `new File(...)` to distinguish it from the
    // *taint-source* `Part.getName()` / `MultipartFile.getName()` cases (the
    // attacker-supplied upload filename), which have no `new File` receiver.
    const rhsNewFileGetNameRe = /\bnew\s+File\s*\([\s\S]*\)\s*\.\s*getName\s*\(\s*\)/;
    const candidates = [];
    for (let i = 0; i < lines.length; i++) {
        const m = assignmentRe.exec(lines[i]);
        if (!m)
            continue;
        const rhs = m[2];
        const isNioGetFileName = rhsHasGetFileNameRe.test(rhs) && rhsHasPathsChainRe.test(rhs);
        const isNewFileGetName = rhsNewFileGetNameRe.test(rhs);
        if (!isNioGetFileName && !isNewFileGetName)
            continue;
        candidates.push({ line: i + 1, boundVar: m[1] });
    }
    if (candidates.length === 0)
        return sanitizers;
    for (const c of candidates) {
        sanitizers.push({
            type: 'java_path_get_filename',
            method: 'getFileName',
            line: c.line,
            sanitizes: ['path_traversal', 'external_taint_escape'],
        });
        // Emit on every subsequent line that references the sanitized
        // variable so the sink-site line also carries the sanitizer
        // stamp (covers `Paths.get(BASE, leaf)`, `Files.newOutputStream(...)`,
        // `new File(BASE, leaf)`, etc.).
        const varRefRe = new RegExp(`\\b${c.boundVar}\\b`);
        for (let l = c.line; l < lines.length; l++) {
            if (!varRefRe.test(lines[l]))
                continue;
            sanitizers.push({
                type: 'java_path_get_filename',
                method: 'getFileName',
                line: l + 1,
                sanitizes: ['path_traversal', 'external_taint_escape'],
            });
        }
    }
    return sanitizers;
}
/**
 * Java: inline CRLF/tab-strip wrapper at log-call site (cognium-dev
 * #216 Sprint 76 Pattern B).
 *
 * Pattern recognized:
 *
 *   log.info("event=user_lookup value={}", user.replaceAll("[\\r\\n\\t]", "_"));
 *
 * The CRLF-strip `.replaceAll("[\\r\\n...]", ...)` (or
 * `.replace('\\n'|'\\r'|'\\t', ...)`) must appear as a *direct*
 * argument inside a recognized slf4j/log4j/JUL log-method call on
 * the same source line. A `.replaceAll(...)` on a different earlier
 * line (assigned to a temp variable) is NOT recognized — this
 * preserves TP firing on a separately-tainted log argument.
 *
 * Emits a `log_injection` + `external_taint_escape` sanitizer at
 * that line.
 */
/**
 * Java / Python user-defined CRLF-stripping wrapper — credited at its call
 * sites (cognium-dev#293).
 *
 * `findJavaInlineCrlfStripLogSanitizers` only credits a strip applied *on the
 * log line itself*. When the strip lives in a small helper, the sanitizer was
 * detected inside the helper body and never reached the call site:
 *
 *   private static String redact(String s) {
 *     return s.replace("\r", "_").replace("\n", "_");   // sanitizer seen HERE
 *   }
 *   logger.info("user=" + redact(req.getParameter("user")));  // still log_injection
 *
 * JS/TS has had this for a while (`findJsWrapperFunctionSanitizers`); Java and
 * Python did not, which is two of the seven fixtures on #293.
 *
 * Scoped to CRLF / `log_injection` deliberately. The JS version also infers an
 * `xss` wrapper from an HTML char class, but #293 supplies no Java or Python
 * xss-wrapper fixture, and a sanitizer credit with no fixture behind it is how
 * a false negative gets shipped.
 *
 * Accepts three strip forms, matching what Java and Python actually write:
 *   `.replaceAll("[\r\n]", …)`, `.replace('\n', …)`, `.replace("\r", …)`
 *   and Python's `re.sub(r"[\r\n\t]", …)`.
 * The double-quoted `replace("\r", …)` form is notably absent from the inline
 * detector above, which is part of why the fixture on #293 reported.
 *
 * A helper qualifies only if it is a *value-returning* declaration whose body
 * strips CRLF. In Java that means an explicit `String`/`CharSequence` return
 * type, which keeps `void` log-and-forget methods out.
 */
/** True when the Java text strips both `\r` and `\n` via replace / replaceAll (cognium-dev#605). */
function javaBodyStripsCrAndLf(body) {
    let cr = false;
    let lf = false;
    for (const m of body.matchAll(/\.\s*(replace|replaceAll)\s*\(\s*(?:"((?:\\.|[^"\\])*)"|'(\\.|[^'\\])')/g)) {
        const cov = javaReplaceCrLfCoverage(m[1], m[2] ?? m[3] ?? '');
        if (cov.cr)
            cr = true;
        if (cov.lf)
            lf = true;
    }
    return cr && lf;
}
/** True when the helper removes both `{` and `}` via replace/replaceAll (flow-sanitize ssti). */
function javaBodyStripsTemplateDelimiters(body) {
    let open = false;
    let close = false;
    for (const m of body.matchAll(/\.\s*(replace|replaceAll)\s*\(\s*(?:"((?:\\.|[^"\\])*)"|'(\\.|[^'\\])')/g)) {
        const lit = m[2] ?? m[3] ?? '';
        if (lit === '{')
            open = true;
        if (lit === '}')
            close = true;
    }
    return open && close;
}
/**
 * Java user-defined wrapper that strips Velocity/Jinja-style `{` `}` delimiters.
 * Mirrors flow-sanitize `ssti` / `custom_wrapper` safe mirrors (cognium-dev#947).
 */
function findJavaTemplateDelimiterWrapperSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    const declRe = /^\s*(?:public|private|protected)?\s*(?:static\s+)?(?:final\s+)?(?:String|CharSequence)\s+([A-Za-z_]\w*)\s*\(/;
    const bodyWindow = 10;
    const wrappers = new Set();
    for (let i = 0; i < lines.length; i++) {
        const m = declRe.exec(lines[i]);
        if (!m)
            continue;
        let end = Math.min(lines.length, i + bodyWindow);
        for (let j = i + 1; j < end; j++) {
            if (declRe.test(lines[j])) {
                end = j;
                break;
            }
        }
        const body = lines.slice(i, end).join('\n');
        if (javaBodyStripsTemplateDelimiters(body))
            wrappers.add(m[1]);
    }
    if (wrappers.size === 0)
        return sanitizers;
    const kinds = ['code_injection', 'external_taint_escape'];
    for (const name of wrappers) {
        const assignedCallRe = new RegExp(`\\b([A-Za-z_][A-Za-z0-9_]*)\\s*=\\s*${name}\\s*\\(`);
        const bareCallRe = new RegExp(`\\b${name}\\s*\\(`);
        for (let i = 0; i < lines.length; i++) {
            if (!bareCallRe.test(lines[i]))
                continue;
            if (declRe.test(lines[i]) && bareCallRe.test(lines[i]))
                continue;
            sanitizers.push({
                type: 'java_wrapper_template_delim_strip',
                method: name,
                line: i + 1,
                sanitizes: [...kinds],
            });
            const am = assignedCallRe.exec(lines[i]);
            if (!am)
                continue;
            const callIndent = lines[i].length - lines[i].trimStart().length;
            const validated = am[1];
            const validatedRe = new RegExp(`\\b${validated}\\b`);
            for (let j = i + 1; j < lines.length; j++) {
                const jline = lines[j];
                if (jline.trim() === '')
                    continue;
                const jindent = jline.length - jline.trimStart().length;
                if (jindent < callIndent)
                    break;
                if (validatedRe.test(jline)) {
                    sanitizers.push({
                        type: 'java_wrapper_template_delim_strip',
                        method: name,
                        line: j + 1,
                        sanitizes: [...kinds],
                    });
                }
            }
        }
    }
    return sanitizers;
}
function findCrlfWrapperFunctionSanitizers(code, language) {
    const sanitizers = [];
    const lines = code.split('\n');
    const declRe = language === 'java'
        ? /^\s*(?:public|private|protected)?\s*(?:static\s+)?(?:final\s+)?(?:String|CharSequence)\s+([A-Za-z_]\w*)\s*\(/
        : /^\s*def\s+([A-Za-z_]\w*)\s*\(/;
    // `\\[rnt]` matches the two-character escape as it appears in source text.
    const stripRe = language === 'java'
        ? /\.\s*replace(?:All)?\s*\(\s*(?:"[^"]*\\[rnt]|'\\[rnt]')/
        : /(?:re\s*\.\s*sub\s*\(\s*r?["'][^"']*\\[rnt]|\.\s*replace\s*\(\s*["']\\[rnt])/;
    const bodyWindow = 10;
    const wrappers = new Set();
    for (let i = 0; i < lines.length; i++) {
        const m = declRe.exec(lines[i]);
        if (!m)
            continue;
        if (language !== 'java') {
            const body = lines.slice(i, Math.min(lines.length, i + bodyWindow)).join('\n');
            if (stripRe.test(body))
                wrappers.add(m[1]);
            continue;
        }
        // Java: stop at the next declaration so one helper's body does not
        // credit the helper above it, and require the strip to cover BOTH CR and
        // LF. An LF-only `replace("\n", "")` leaves CR, which still forges a
        // log line (cognium-dev#605).
        let end = Math.min(lines.length, i + bodyWindow);
        for (let j = i + 1; j < end; j++) {
            if (declRe.test(lines[j])) {
                end = j;
                break;
            }
        }
        const body = lines.slice(i, end).join('\n');
        if (javaBodyStripsCrAndLf(body))
            wrappers.add(m[1]);
    }
    if (wrappers.size === 0)
        return sanitizers;
    for (let i = 0; i < lines.length; i++) {
        for (const name of wrappers) {
            // Never credit the declaration line itself.
            if (declRe.test(lines[i]) && new RegExp(`\\b${name}\\s*\\(`).test(lines[i]))
                continue;
            if (!new RegExp(`\\b${name}\\s*\\(`).test(lines[i]))
                continue;
            sanitizers.push({
                type: language === 'java' ? 'java_wrapper_crlf_strip' : 'python_wrapper_crlf_strip',
                method: name,
                line: i + 1,
                sanitizes: ['log_injection', 'external_taint_escape'],
            });
        }
    }
    return sanitizers;
}
function findJavaInlineCrlfStripLogSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // Recognized log method receivers: common slf4j / log4j / JUL
    // identifiers. Restricted set avoids matching arbitrary
    // `something.info(...)` calls.
    const logCallStart = /\b(?:log|logger|LOG|LOGGER|slog|LOGGER_)\s*\.\s*(?:info|warn|error|debug|trace|fatal|severe|warning|fine|finer|finest|config)\s*\(/;
    // Threat-char regex literal classes that count as a CRLF strip.
    // Java string-literal escapes use \\r / \\n / \\t inside a "..."
    // source. We accept either character-class `[...\r\n...]` or a
    // single-char `replace('\n', ...)` / `replace('\r', ...)` /
    // `replace('\t', ...)` form.
    const crlfReplaceAll = /\.\s*replaceAll\s*\(\s*"\[[^"]*\\\\?[rnt][^"]*\]"/;
    const crlfReplaceChar = /\.\s*replace\s*\(\s*'(?:\\\\?[rnt])'\s*,/;
    for (let i = 0; i < lines.length; i++) {
        const text = lines[i];
        if (!logCallStart.test(text))
            continue;
        if (!crlfReplaceAll.test(text) && !crlfReplaceChar.test(text))
            continue;
        sanitizers.push({
            type: 'java_inline_crlf_strip_log',
            method: 'replaceAll',
            line: i + 1,
            sanitizes: ['log_injection', 'external_taint_escape'],
        });
    }
    return sanitizers;
}
/**
 * Java: argv-form `Runtime.getRuntime().exec(new String[]{...})` and
 * `new ProcessBuilder(new String[]{...})` sanitizer (cognium-dev #216
 * Sprint 77a Pattern X).
 *
 * Pattern recognized:
 *
 *   Runtime.getRuntime().exec(new String[]{"echo", "--", arg});
 *   new ProcessBuilder(new String[]{"ls", "-l", dir});
 *
 * Argv-form exec splits the program and arguments into a fixed array
 * with no shell interpretation, so a tainted argv element cannot
 * smuggle shell metacharacters into a separate command. The
 * single-string form `exec("echo " + arg)` is NOT matched and remains
 * a `command_injection` finding (TP-1 control).
 *
 * Emits a `command_injection` + `external_taint_escape` sanitizer at
 * that line.
 *
 * cognium-dev #220 — DO NOT sanitize shell-in-string invocations of the
 * shape `{"/bin/sh", "-c", cmd}` / `{"bash", "-c", cmd}` /
 * `{"cmd.exe", "/c", cmd}` etc. In these shapes the shell is explicitly
 * invoked with a `-c` / `/c` command string, so a tainted trailing
 * element IS executed as shell code — the argv-splitting protection
 * does not apply. The exclusion is intentionally conservative: only
 * lines whose array literal begins with a recognised shell binary
 * followed by `-c` / `/c` are skipped.
 */
function findJavaArgvFormExecSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // .exec(new String[]{...}) -- Runtime, Process, Desktop, etc.
    const argvExecRe = /\.\s*exec\s*\(\s*new\s+String\s*\[\s*\]\s*\{/;
    // new ProcessBuilder(new String[]{...})
    const argvPbRe = /\bnew\s+ProcessBuilder\s*\(\s*new\s+String\s*\[\s*\]\s*\{/;
    // Shell-in-string exclusion (cognium-dev #220):
    //   new String[]{"/bin/sh", "-c", ...}
    //   new String[]{"sh", "-c", ...}
    //   new String[]{"bash", "-c", ...}
    //   new String[]{"/usr/bin/sh", "-c", ...}
    //   new String[]{"cmd.exe", "/c", ...} / {"cmd", "/c", ...}
    //   new String[]{"powershell.exe", "-Command", ...}
    const shellInStringRe = /new\s+String\s*\[\s*\]\s*\{\s*"(?:\/(?:usr\/)?bin\/(?:sh|bash|zsh|ksh|dash)|(?:sh|bash|zsh|ksh|dash)|cmd(?:\.exe)?|powershell(?:\.exe)?|pwsh)"\s*,\s*"(?:-c|\/c|-Command|-command)"/i;
    for (let i = 0; i < lines.length; i++) {
        const text = lines[i];
        if (!argvExecRe.test(text) && !argvPbRe.test(text))
            continue;
        // #220: shell-in-string invocations are NOT sanitized by argv splitting.
        if (shellInStringRe.test(text))
            continue;
        sanitizers.push({
            type: 'java_argv_form_exec',
            method: 'exec',
            line: i + 1,
            sanitizes: ['command_injection', 'external_taint_escape'],
        });
    }
    return sanitizers;
}
/**
 * Rust: argv-form `Command::new("literal").arg(...).arg(...)` sanitizer
 * (cognium-dev #216 Sprint 77a Pattern X).
 *
 * Pattern recognized:
 *
 *   Command::new("grep").arg(p).arg("/var/log/app.log").status();
 *
 * Argv-form exec with a string-literal program splits arguments into
 * the argv slot with no shell interpretation. Tainted-program slot
 * `Command::new(prog).arg(...)` is NOT matched (TP-2 control), and
 * explicit shell-via-argv `Command::new("sh").arg("-c")` /
 * `Command::new("bash").arg("-c")` is excluded since `-c` re-enables
 * shell parsing of the tainted slot.
 *
 * Emits a `command_injection` + `external_taint_escape` sanitizer at
 * that line.
 */
function findRustArgvCommandSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // Command::new("LITERAL").arg(... -- literal program + at least one .arg().
    const argvCommandRe = /\bCommand\s*::\s*new\s*\(\s*"[^"]*"\s*\)\s*\.\s*arg\s*\(/;
    // Shell-via-argv exclusion: Command::new("sh"/"bash"/...).arg("-c"/...)
    const shellArgvRe = /\bCommand\s*::\s*new\s*\(\s*"(?:sh|bash|zsh|ksh|dash|cmd(?:\.exe)?|powershell|pwsh)"\s*\)\s*\.\s*arg\s*\(\s*"-c"/;
    for (let i = 0; i < lines.length; i++) {
        const text = lines[i];
        if (!argvCommandRe.test(text))
            continue;
        if (shellArgvRe.test(text))
            continue;
        sanitizers.push({
            type: 'rust_argv_command',
            method: 'arg',
            line: i + 1,
            sanitizes: ['command_injection', 'external_taint_escape'],
        });
    }
    return sanitizers;
}
/**
 * Python: Jinja2 `Environment(..., autoescape=...)` + `.render(...)`
 * autoescape sanitizer (cognium-dev #216 Sprint 77a Pattern X).
 *
 * Pattern recognized:
 *
 *   env = Environment(loader=..., autoescape=select_autoescape(["html"]))
 *   env.get_template("hello.html").render(name=name)
 *
 * Autoescape-on environments html-escape all `.render(**ctx)` output
 * by default, blocking xss. `autoescape=False` / `None` / `0`
 * environments are NOT matched (TP-3 control), and only env vars
 * declared with an explicit `autoescape=` keyword argument are
 * recognized.
 *
 * Emits an `xss` + `external_taint_escape` sanitizer at every
 * `env.get_template(...).render(...)` chained call line.
 */
function findPythonJinjaAutoescapeSanitizers(code) {
    const sanitizers = [];
    const lines = code.split('\n');
    // Find Environment(...) assigned to an identifier and require an
    // autoescape= keyword somewhere on the same line. Two-regex form so
    // nested parens (e.g. PackageLoader("app", "templates")) inside the
    // Environment(...) call don't break the match.
    const envAssignRe = /\b([A-Za-z_]\w*)\s*=\s*Environment\s*\(/;
    const autoescapeOnRe = /\bautoescape\s*=/;
    // Explicit "off" forms that must NOT be recognized.
    const autoescapeOffRe = /\bautoescape\s*=\s*(?:False|None|0)\b/;
    const envVars = new Set();
    for (let i = 0; i < lines.length; i++) {
        const m = envAssignRe.exec(lines[i]);
        if (!m)
            continue;
        if (!autoescapeOnRe.test(lines[i]))
            continue;
        if (autoescapeOffRe.test(lines[i]))
            continue;
        envVars.add(m[1]);
    }
    if (envVars.size === 0)
        return sanitizers;
    // Emit at every `<env>.get_template(...).render(...)` chain.
    for (const envVar of envVars) {
        const renderChainRe = new RegExp(`\\b${envVar}\\s*\\.\\s*get_template\\s*\\([^)]*\\)\\s*\\.\\s*render\\s*\\(`);
        for (let i = 0; i < lines.length; i++) {
            if (!renderChainRe.test(lines[i]))
                continue;
            sanitizers.push({
                type: 'python_jinja_autoescape',
                method: 'render',
                line: i + 1,
                sanitizes: ['xss', 'external_taint_escape'],
            });
        }
    }
    return sanitizers;
}
// ---------------------------------------------------------------------------
// Sprint 70 (#151) — external-secret-exfiltration composed-flow detection.
//
// Models the trust-corpus FN-TQ-01 shape: an env-read secret variable that
// is transmitted in the BODY of an outbound HTTPS request to a non-internal
// host. The detector is intentionally narrow:
//
//   - SOURCE: env read assigned to a local var (Python `os.environ` /
//     `os.getenv`, JS/TS `process.env.X`, Go `os.Getenv`).
//   - SINK: HTTP POST/PUT/PATCH/DELETE/request to a literal URL whose host
//     is NOT internal (loopback, RFC1918, `.internal.`, `.local`, `.lan`,
//     `.corp`, or single-label intranet).
//   - GATE: secret var (or a JS carrier var defined from a secret) appears
//     in the request body / form args, NOT exclusively in headers /
//     Authorization context.
//
// CWE-200 (Exposure of Sensitive Information to an Unauthorized Actor).
// ---------------------------------------------------------------------------
function collectEnvSecretVars(lines, language) {
    const out = new Map();
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (language === 'python') {
            // var = os.environ["..."] | os.environ.get(...) | os.getenv(...)
            const m = line.match(/^\s*(\w+)\s*=\s*os\.(?:environ\s*[\[.]|getenv\b)/);
            if (m)
                out.set(m[1], i + 1);
        }
        else if (language === 'javascript' || language === 'typescript') {
            // const/let/var X = process.env.NAME | process.env["NAME"]
            const m = line.match(/(?:^|\s|;)(?:const|let|var)\s+(\w+)\s*=\s*process\.env\b/);
            if (m)
                out.set(m[1], i + 1);
        }
        else if (language === 'go') {
            // X := os.Getenv("...")  or  X = os.Getenv(...)
            const m = line.match(/^\s*(\w+)\s*:?=\s*os\.Getenv\s*\(/);
            if (m)
                out.set(m[1], i + 1);
        }
    }
    return out;
}
function isExternalHostUrl(url) {
    const lower = url.toLowerCase();
    if (!/^https?:\/\//.test(lower))
        return false;
    const host = lower.replace(/^https?:\/\//, '').split(/[/?#:]/)[0];
    if (!host)
        return false;
    if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1')
        return false;
    if (/^10\./.test(host))
        return false;
    if (/^192\.168\./.test(host))
        return false;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(host))
        return false;
    // Common internal markers
    if (host.includes('.internal.') || host.endsWith('.internal') || host.startsWith('internal.'))
        return false;
    if (host.endsWith('.local') || host.endsWith('.lan') || host.endsWith('.corp'))
        return false;
    // Single-label hostnames (no dot) are intranet
    if (!host.includes('.'))
        return false;
    return true;
}
// Walk forward from `start` (first char inside open paren) until the matching
// close paren is found. Honors string literals to avoid false matches.
function findBalancedCallEnd(code, start) {
    let depth = 1;
    let i = start;
    let inStr = null;
    while (i < code.length) {
        const ch = code[i];
        if (inStr) {
            if (ch === '\\') {
                i += 2;
                continue;
            }
            if (ch === inStr)
                inStr = null;
        }
        else {
            if (ch === '"' || ch === "'" || ch === '`')
                inStr = ch;
            else if (ch === '(')
                depth++;
            else if (ch === ')') {
                depth--;
                if (depth === 0)
                    return i;
            }
        }
        i++;
    }
    return -1;
}
// Walk forward from `start` until a top-level comma or end-of-args is found.
// Used to extract a kwarg's value substring (Python `headers=…` etc.).
function findKwargValueEnd(s, start) {
    let depth = 0;
    let inStr = null;
    for (let i = start; i < s.length; i++) {
        const ch = s[i];
        if (inStr) {
            if (ch === '\\') {
                i++;
                continue;
            }
            if (ch === inStr)
                inStr = null;
            continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') {
            inStr = ch;
            continue;
        }
        if (ch === '(' || ch === '[' || ch === '{')
            depth++;
        else if (ch === ')' || ch === ']' || ch === '}') {
            if (depth === 0)
                return i;
            depth--;
        }
        else if (ch === ',' && depth === 0) {
            return i;
        }
    }
    return s.length;
}
function lineOfCharIndex(code, charIdx) {
    let line = 1;
    for (let i = 0; i < charIdx && i < code.length; i++) {
        if (code[i] === '\n')
            line++;
    }
    return line;
}
function makeExfilFinding(file, line, snippet, fired, receiver) {
    return {
        id: `external-secret-exfiltration-${file}-${line}`,
        pass: 'language-sources',
        category: 'security',
        rule_id: 'external-secret-exfiltration',
        cwe: 'CWE-200',
        severity: 'high',
        level: 'error',
        message: `Environment secret(s) ${fired.join(', ')} transmitted in request body to external host via ${receiver}`,
        file,
        line,
        snippet: snippet.substring(0, 120),
    };
}
export function findExternalSecretExfiltrationFindings(code, file, language) {
    const out = [];
    const lines = code.split('\n');
    const secretVars = collectEnvSecretVars(lines, language);
    if (secretVars.size === 0)
        return out;
    if (language === 'python') {
        out.push(...findPythonExfilCalls(code, file, secretVars));
    }
    else if (language === 'javascript' || language === 'typescript') {
        out.push(...findJavaScriptExfilCalls(code, file, secretVars));
    }
    else if (language === 'go') {
        out.push(...findGoExfilCalls(code, file, secretVars));
    }
    return out;
}
function findPythonExfilCalls(code, file, secretVars) {
    const out = [];
    const callRe = /\b(requests|httpx)\.(post|put|patch|delete|request)\s*\(/g;
    let m;
    while ((m = callRe.exec(code))) {
        const argStart = m.index + m[0].length;
        const argEnd = findBalancedCallEnd(code, argStart);
        if (argEnd < 0)
            continue;
        const args = code.slice(argStart, argEnd);
        // First arg is URL literal (skip leading whitespace/newlines)
        const urlMatch = args.match(/^\s*["']([^"']+)["']/);
        if (!urlMatch)
            continue;
        if (!isExternalHostUrl(urlMatch[1]))
            continue;
        // Split into body-context vs headers-context
        const headersIdx = args.search(/\bheaders\s*=/);
        let headersStr = '';
        let bodyStr = args;
        if (headersIdx >= 0) {
            const eqIdx = args.indexOf('=', headersIdx);
            const valueStart = eqIdx + 1;
            const headersEnd = findKwargValueEnd(args, valueStart);
            headersStr = args.slice(valueStart, headersEnd);
            bodyStr = args.slice(0, headersIdx) + ' ' + args.slice(headersEnd);
        }
        const fired = [];
        for (const v of secretVars.keys()) {
            const re = new RegExp(`\\b${v}\\b`);
            if (re.test(bodyStr) && !re.test(headersStr))
                fired.push(v);
        }
        if (fired.length > 0) {
            const line = lineOfCharIndex(code, m.index);
            out.push(makeExfilFinding(file, line, code.slice(m.index, Math.min(argEnd + 1, m.index + 120)), fired, `${m[1]}.${m[2]}`));
        }
    }
    return out;
}
function findJavaScriptExfilCalls(code, file, secretVars) {
    const out = [];
    const allLines = code.split('\n');
    // Build carrier vars: any `const|let|var NAME = …<secret-ref>…`
    const carriers = new Set();
    const carrierRe = /(?:^|[\s;{])(?:const|let|var)\s+(\w+)\s*=\s*([^;\n]+)/g;
    let cm;
    while ((cm = carrierRe.exec(code))) {
        const name = cm[1];
        const rhs = cm[2];
        for (const v of secretVars.keys()) {
            if (new RegExp(`\\b${v}\\b`).test(rhs)) {
                carriers.add(name);
                break;
            }
        }
    }
    const taintedRefs = new Set([...secretVars.keys(), ...carriers]);
    // Match common outbound network call shapes
    const networkRe = /\b(https?\.(?:request|get)|fetch|axios\.(?:post|put|patch|request|delete))\s*\(/g;
    let m;
    while ((m = networkRe.exec(code))) {
        const argStart = m.index + m[0].length;
        const argEnd = findBalancedCallEnd(code, argStart);
        if (argEnd < 0)
            continue;
        const args = code.slice(argStart, argEnd);
        // URL literal (string or template)
        const urlMatch = args.match(/^\s*(?:["']([^"']+)["']|`([^`$]+)`)/);
        if (!urlMatch)
            continue;
        const url = urlMatch[1] || urlMatch[2];
        if (!isExternalHostUrl(url))
            continue;
        // Split body vs headers within the call args. JS uses object literal
        // fields `headers: {…}` and (optionally) `body: …`.
        const headersIdx = args.search(/\bheaders\s*:/);
        let headersStr = '';
        let restStr = args;
        if (headersIdx >= 0) {
            const valueStart = args.indexOf(':', headersIdx) + 1;
            const headersEnd = findKwargValueEnd(args, valueStart);
            headersStr = args.slice(valueStart, headersEnd);
            restStr = args.slice(0, headersIdx) + ' ' + args.slice(headersEnd);
        }
        const fired = new Set();
        for (const v of taintedRefs) {
            const re = new RegExp(`\\b${v}\\b`);
            if (re.test(restStr) && !re.test(headersStr))
                fired.add(v);
        }
        // Forward scan: req.write(VAR) / req.end(VAR) within next 20 lines
        const callLine = lineOfCharIndex(code, m.index);
        const windowEnd = Math.min(allLines.length, callLine + 20);
        const writeWindow = allLines.slice(callLine, windowEnd).join('\n');
        const writeRe = /\b\w+\.(?:write|end)\s*\(\s*(\w+)/g;
        let wm;
        while ((wm = writeRe.exec(writeWindow))) {
            if (taintedRefs.has(wm[1]))
                fired.add(wm[1]);
        }
        if (fired.size > 0) {
            out.push(makeExfilFinding(file, callLine, code.slice(m.index, Math.min(argEnd + 1, m.index + 120)), [...fired], m[1]));
        }
    }
    return out;
}
function findGoExfilCalls(code, file, secretVars) {
    const out = [];
    const patterns = [
        { re: /\bhttp\.PostForm\s*\(/g, urlArgIndex: 0, receiver: 'http.PostForm' },
        { re: /\bhttp\.Post\s*\(/g, urlArgIndex: 0, receiver: 'http.Post' },
        { re: /\bhttp\.NewRequest\s*\(/g, urlArgIndex: 1, receiver: 'http.NewRequest' },
    ];
    for (const { re, urlArgIndex, receiver } of patterns) {
        let m;
        while ((m = re.exec(code))) {
            const argStart = m.index + m[0].length;
            const argEnd = findBalancedCallEnd(code, argStart);
            if (argEnd < 0)
                continue;
            const args = code.slice(argStart, argEnd);
            // Skip the leading non-URL arg(s) when needed
            let urlSearchSlice = args;
            if (urlArgIndex === 1) {
                const firstComma = findKwargValueEnd(args, 0);
                if (firstComma >= args.length)
                    continue;
                urlSearchSlice = args.slice(firstComma + 1);
            }
            const urlMatch = urlSearchSlice.match(/^\s*["`]([^"`]+)["`]/);
            if (!urlMatch)
                continue;
            if (!isExternalHostUrl(urlMatch[1]))
                continue;
            const fired = [];
            for (const v of secretVars.keys()) {
                if (new RegExp(`\\b${v}\\b`).test(args))
                    fired.push(v);
            }
            if (fired.length > 0) {
                const line = lineOfCharIndex(code, m.index);
                out.push(makeExfilFinding(file, line, code.slice(m.index, Math.min(argEnd + 1, m.index + 120)), fired, receiver));
            }
        }
    }
    return out;
}
// ---------------------------------------------------------------------------
// Sprint 71 (#190) — Python pattern-finding extensions for cells where the
// existing detectors only cover non-Python shapes.
// ---------------------------------------------------------------------------
/**
 * Emit Python `cors-wildcard-origin`, `xfo-csp-mismatch`, and
 * `tls-verify-disabled` findings for the subscript-assignment / context-
 * assignment shapes that the language-agnostic detectors miss.
 *
 *   cors-wildcard-origin:
 *     `resp.headers['Access-Control-Allow-Origin'] = '*'`
 *
 *   xfo-csp-mismatch:
 *     `resp.headers['X-Frame-Options'] = 'DENY' | 'SAMEORIGIN'`
 *     correlated with
 *     `resp.headers['Content-Security-Policy'] = '... frame-ancestors *|http* ...'`
 *
 *   tls-verify-disabled:
 *     `ctx.verify_mode = ssl.CERT_NONE`  OR
 *     `ctx.check_hostname = False`
 */
export function findPythonPatternFindings(code, file) {
    const out = [];
    const lines = code.split('\n');
    // Subscript-style header assignment: `<recv>.headers['NAME'] = 'VAL'`
    // `NAME` is any quoted key (single or double). `VAL` is anything to EOL.
    const subscriptHeaderRe = /\.headers\s*\[\s*['"]([^'"]+)['"]\s*\]\s*=\s*(.+)$/;
    const xfoHits = [];
    const cspHits = [];
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('#'))
            continue;
        const lineNumber = i + 1;
        const sm = trimmed.match(subscriptHeaderRe);
        if (sm) {
            const headerName = sm[1];
            const rhs = sm[2].trim();
            const headerLower = headerName.toLowerCase();
            // 1. cors-wildcard-origin
            if (headerLower === 'access-control-allow-origin') {
                // Wildcard literal — single, double, or echoed back any-origin var.
                // Conservative: only fire on a bare '*' literal.
                const valMatch = rhs.match(/^['"]\*['"]/);
                if (valMatch) {
                    out.push({
                        id: `cors-wildcard-origin-${file}-${lineNumber}`,
                        pass: 'language-sources',
                        category: 'security',
                        rule_id: 'cors-wildcard-origin',
                        cwe: 'CWE-942',
                        severity: 'medium',
                        level: 'warning',
                        message: "CORS Access-Control-Allow-Origin set to wildcard '*': any origin may read responses",
                        file,
                        line: lineNumber,
                        snippet: trimmed.substring(0, 100),
                    });
                }
            }
            // Collect for xfo-csp correlation
            if (headerLower === 'x-frame-options') {
                xfoHits.push({ line: lineNumber, value: rhs });
            }
            else if (headerLower === 'content-security-policy') {
                cspHits.push({ line: lineNumber, value: rhs });
            }
        }
        // 3. tls-verify-disabled (ssl context post-create mutation)
        //    `<x>.verify_mode = ssl.CERT_NONE`   OR
        //    `<x>.check_hostname = False`
        if (/\bverify_mode\s*=\s*ssl\.CERT_NONE\b/.test(trimmed)) {
            out.push({
                id: `tls-verify-disabled-${file}-${lineNumber}`,
                pass: 'language-sources',
                category: 'security',
                rule_id: 'tls-verify-disabled',
                cwe: 'CWE-295',
                severity: 'high',
                level: 'error',
                message: 'TLS certificate verification disabled: ssl context verify_mode set to CERT_NONE',
                file,
                line: lineNumber,
                snippet: trimmed.substring(0, 100),
            });
        }
        else if (/\bcheck_hostname\s*=\s*False\b/.test(trimmed)) {
            out.push({
                id: `tls-verify-disabled-${file}-${lineNumber}`,
                pass: 'language-sources',
                category: 'security',
                rule_id: 'tls-verify-disabled',
                cwe: 'CWE-295',
                severity: 'high',
                level: 'error',
                message: 'TLS hostname verification disabled: ssl context check_hostname set to False',
                file,
                line: lineNumber,
                snippet: trimmed.substring(0, 100),
            });
        }
    }
    // 2. xfo-csp-mismatch — fire iff at least one XFO=DENY|SAMEORIGIN and at
    //    least one CSP with permissive `frame-ancestors` (wildcard or http*).
    //    The mismatch indicates the dev set XFO to deny framing but a
    //    permissive CSP `frame-ancestors` directive overrides XFO on modern
    //    browsers (CSP wins).
    const restrictiveXfo = xfoHits.find(h => /['"](?:DENY|SAMEORIGIN)['"]/i.test(h.value));
    const permissiveCsp = cspHits.find(h => {
        // Extract the policy string body.
        const pm = h.value.match(/['"]([^'"]+)['"]/);
        if (!pm)
            return false;
        const policy = pm[1];
        const faMatch = policy.match(/frame-ancestors\s+([^;]+)/i);
        if (!faMatch)
            return false;
        const directive = faMatch[1].trim();
        // Permissive iff bare *, contains http://, or contains https://* wildcard host
        return /(^|\s)\*(\s|$)/.test(directive) || /\bhttps?:\/\//i.test(directive);
    });
    if (restrictiveXfo && permissiveCsp) {
        out.push({
            id: `xfo-csp-mismatch-${file}-${restrictiveXfo.line}`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'xfo-csp-mismatch',
            cwe: 'CWE-1021',
            severity: 'medium',
            level: 'warning',
            message: 'X-Frame-Options/CSP frame-ancestors mismatch: XFO restricts framing but CSP frame-ancestors is permissive (CSP overrides on modern browsers)',
            file,
            line: restrictiveXfo.line,
            snippet: lines[restrictiveXfo.line - 1].trim().substring(0, 100),
        });
    }
    return out;
}
// ---------------------------------------------------------------------------
// Sprint 71 (#190) — Rust pattern-finding extensions.
// ---------------------------------------------------------------------------
/**
 * Emit Rust `tls-verify-disabled` for `reqwest`-style builders that opt out
 * of certificate / hostname validation:
 *
 *   `.danger_accept_invalid_certs(true)`
 *   `.danger_accept_invalid_hostnames(true)`
 *
 * Conservative: requires the literal `true` argument; `false` (re-enable) is
 * benign and is ignored.
 */
export function findRustPatternFindings(code, file) {
    const out = [];
    const lines = code.split('\n');
    const re = /\.\s*(danger_accept_invalid_certs|danger_accept_invalid_hostnames)\s*\(\s*true\s*\)/;
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('//'))
            continue;
        const m = trimmed.match(re);
        if (!m)
            continue;
        const method = m[1];
        const what = method === 'danger_accept_invalid_certs' ? 'certificate' : 'hostname';
        out.push({
            id: `tls-verify-disabled-${file}-${i + 1}`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'tls-verify-disabled',
            cwe: 'CWE-295',
            severity: 'high',
            level: 'error',
            message: `TLS ${what} verification disabled: reqwest builder ${method}(true)`,
            file,
            line: i + 1,
            snippet: trimmed.substring(0, 100),
        });
    }
    return out;
}
// ---------------------------------------------------------------------------
// Sprint 78 (#190) — Tier-2 misconfig pattern extensions for Rust, Java, Go,
// and JS that the dedicated misconfig passes don't yet recognize.
// ---------------------------------------------------------------------------
/**
 * Rust `hardcoded-credential` (CWE-798). Pattern:
 *   `(pub|const|static) <NAME>: &str = "literal";` where NAME matches
 *   /api[_]?key|secret|token|password|passwd|pwd|auth/i and the literal is
 *   non-trivial (length > 8 and not a placeholder).
 */
export function findRustHardcodedCredentialFindings(code, file) {
    const out = [];
    const lines = code.split('\n');
    const re = /\b(?:pub\s+)?(?:const|static)\s+([A-Z][A-Z0-9_]*)\s*:\s*&\s*'?[a-z_]*\s*str\s*=\s*"([^"]+)"/;
    const nameRe = /(?:^|_)(?:API[_]?KEY|SECRET|TOKEN|PASSWORD|PASSWD|PWD|AUTH)(?:_|$)/i;
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('//'))
            continue;
        const m = trimmed.match(re);
        if (!m)
            continue;
        const name = m[1];
        const value = m[2];
        if (!nameRe.test(name))
            continue;
        if (value.length < 8)
            continue;
        if (/^(?:xxx|todo|fixme|placeholder|changeme)/i.test(value))
            continue;
        out.push({
            id: `hardcoded-credential-${file}-${i + 1}`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'hardcoded-credential',
            cwe: 'CWE-798',
            severity: 'high',
            level: 'error',
            message: `Hardcoded credential: const ${name} contains a literal secret value`,
            file,
            line: i + 1,
            snippet: trimmed.substring(0, 100),
        });
    }
    return out;
}
/**
 * Rust `insecure-cookie` (CWE-1004 / CWE-614). Pattern:
 *   `Cookie::build(...)` chain that explicitly calls `.secure(false)` or
 *   `.http_only(false)` (or both). The dedicated `insecure-cookie-pass.ts`
 *   handles the `format!("Set-Cookie: ...")` shape but not the actix-web
 *   builder chain.
 */
export function findRustInsecureCookieFindings(code, file) {
    const out = [];
    const lines = code.split('\n');
    const builderRe = /\bCookie\s*::\s*build\s*\(/;
    const insecureFlagRe = /\.\s*(?:secure|http_only)\s*\(\s*false\s*\)/;
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('//'))
            continue;
        if (!builderRe.test(trimmed))
            continue;
        if (!insecureFlagRe.test(trimmed))
            continue;
        out.push({
            id: `insecure-cookie-${file}-${i + 1}`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'insecure-cookie',
            cwe: 'CWE-1004',
            severity: 'medium',
            level: 'warning',
            message: 'Insecure cookie: Cookie::build chain disables Secure / HttpOnly flag(s)',
            file,
            line: i + 1,
            snippet: trimmed.substring(0, 100),
        });
    }
    return out;
}
/**
 * Rust `jwt-verify-disabled` (CWE-347). Pattern:
 *   `.insecure_disable_signature_validation()` method call on a
 *   jsonwebtoken `Validation` value. Any presence of this method
 *   disables the signature check.
 */
export function findRustJwtVerifyDisabledFindings(code, file) {
    const out = [];
    const lines = code.split('\n');
    const re = /\.\s*insecure_disable_signature_validation\s*\(/;
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('//'))
            continue;
        if (!re.test(trimmed))
            continue;
        out.push({
            id: `jwt-verify-disabled-${file}-${i + 1}`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'jwt-verify-disabled',
            cwe: 'CWE-347',
            severity: 'critical',
            level: 'error',
            message: 'JWT signature verification disabled: ' +
                'Validation::insecure_disable_signature_validation() forfeits signature enforcement',
            file,
            line: i + 1,
            snippet: trimmed.substring(0, 100),
        });
    }
    return out;
}
/**
 * Rust `weak-crypto` (CWE-327). Pattern (raw ECB via `aes` crate):
 *   any line that calls `.encrypt_block(` or `.decrypt_block(` on a
 *   block-cipher receiver constructed via `Aes128::new` / `Aes192::new` /
 *   `Aes256::new` / `Aes128Ecb` / `Aes256Ecb`. We collect the cipher
 *   constructor lines in a first pass (variable name → seen) and emit
 *   on every `.encrypt_block(` / `.decrypt_block(` line in the same file.
 *
 *   The wrapped CBC/GCM/CTR forms go through `Cbc::<Aes128, ...>::new`
 *   or `Aes128Gcm::new` — those do NOT call `.encrypt_block` directly
 *   and so are not matched.
 */
export function findRustWeakCryptoEcbFindings(code, file) {
    const out = [];
    const lines = code.split('\n');
    const ctorRe = /\bAes(?:128|192|256)(?:Ecb)?\s*::\s*new\s*\(/;
    const blockOpRe = /\.\s*(encrypt_block|decrypt_block)\s*\(/;
    // First: confirm the file uses raw block-cipher construction (Aes*::new)
    // — without that, a stray `.encrypt_block(` on some other type isn't
    // necessarily ECB.
    let sawCtor = false;
    for (const line of lines) {
        if (ctorRe.test(line)) {
            sawCtor = true;
            break;
        }
    }
    if (!sawCtor)
        return out;
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('//'))
            continue;
        if (!blockOpRe.test(trimmed))
            continue;
        out.push({
            id: `weak-crypto-${file}-${i + 1}`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'weak-crypto',
            cwe: 'CWE-327',
            severity: 'high',
            level: 'error',
            message: 'Weak crypto (ECB mode): raw Aes::encrypt_block/decrypt_block ' +
                'leaks repeating-block patterns. Use AES-GCM, AES-CTR, or ' +
                'AES-CBC with an HMAC.',
            file,
            line: i + 1,
            snippet: trimmed.substring(0, 100),
        });
    }
    return out;
}
/**
 * Java pattern findings — Sprint 78 (#190):
 *   - `jwt-verify-disabled` (CWE-347): bare `JWT.decode(<token>)` on the
 *     auth0 `com.auth0.jwt.JWT` class. `decode` is documented as
 *     "decode the token without performing any verification"; only
 *     `JWT.require(...).build().verify(token)` enforces the signature.
 *   - `tls-verify-disabled` (CWE-295): anonymous `X509TrustManager`
 *     implementation whose `checkServerTrusted` body is empty
 *     (returns void without raising). This trust-nothing implementation
 *     accepts every certificate.
 */
export function findJavaPatternFindings(code, file) {
    const out = [];
    const lines = code.split('\n');
    // jwt-verify-disabled: `JWT.decode(<expr>)`. Anchored to the `JWT.`
    // receiver to avoid matching unrelated `decode(` calls on Base64,
    // URLDecoder, etc. Guarded against the safer `JWT.require(...).build()
    // .verify(...)` chain by requiring `decode` to appear without
    // `.verify(` later on the same line.
    const jwtDecodeRe = /\bJWT\s*\.\s*decode\s*\(/;
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*'))
            continue;
        if (!jwtDecodeRe.test(trimmed))
            continue;
        if (/\.\s*verify\s*\(/.test(trimmed))
            continue;
        out.push({
            id: `jwt-verify-disabled-${file}-${i + 1}-decode`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'jwt-verify-disabled',
            cwe: 'CWE-347',
            severity: 'critical',
            level: 'error',
            message: 'JWT signature not verified: auth0 `JWT.decode(token)` parses ' +
                'without checking the signature. Use `JWT.require(<algorithm>)' +
                '.build().verify(token)` to enforce verification.',
            file,
            line: i + 1,
            snippet: trimmed.substring(0, 100),
        });
    }
    // tls-verify-disabled: anonymous X509TrustManager with empty
    // checkServerTrusted body. Two-pass: locate the anonymous-class start
    // line (`new X509TrustManager() {`), then scan ahead for the
    // `checkServerTrusted(...)` method signature whose `{...}` body is
    // empty (no `throw`, no `if`).
    const anonStartRe = /\bnew\s+X509TrustManager\s*\(\s*\)\s*\{/;
    const checkServerSig = /\bcheckServerTrusted\s*\([^)]*\)\s*(?:throws\s+[^\{]*)?\{\s*\}/;
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        if (!anonStartRe.test(raw))
            continue;
        // Scan up to 15 lines ahead for the empty-body checkServerTrusted.
        const end = Math.min(lines.length, i + 16);
        let foundAt = -1;
        for (let j = i; j < end; j++) {
            if (checkServerSig.test(lines[j])) {
                foundAt = j;
                break;
            }
        }
        if (foundAt < 0)
            continue;
        out.push({
            id: `tls-verify-disabled-${file}-${foundAt + 1}`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'tls-verify-disabled',
            cwe: 'CWE-295',
            severity: 'high',
            level: 'error',
            message: 'TLS certificate verification disabled: anonymous X509TrustManager ' +
                'with empty checkServerTrusted body accepts every certificate.',
            file,
            line: foundAt + 1,
            snippet: lines[foundAt].trim().substring(0, 100),
        });
    }
    return out;
}
/**
 * Go pattern findings — Sprint 78 (#190):
 *   - `weak-crypto` (CWE-327): raw ECB usage via `aes.NewCipher(...)`
 *     followed by a direct `<cipher>.Encrypt(` / `.Decrypt(` call on the
 *     constructed value (no `cipher.NewCBCEncrypter` / `NewGCM` / `NewCTR`
 *     wrapper). The Go stdlib `aes.Cipher` exposes `Encrypt` / `Decrypt`
 *     that operate on a single 16-byte block — calling these directly is
 *     ECB mode.
 *
 *   Algorithm:
 *     1. Collect every `<v>, _ := aes.NewCipher(...)` cipher variable.
 *     2. If the file contains a `cipher.NewGCM(<v>)` / `cipher.NewCBC*(<v>)`
 *        / `cipher.NewCTR(<v>)` wrapping line for that variable, skip it
 *        (wrapped mode is not ECB).
 *     3. Otherwise emit on every `<v>.Encrypt(` / `<v>.Decrypt(` line.
 */
export function findGoPatternFindings(code, file) {
    const out = [];
    const lines = code.split('\n');
    const cipherVars = new Set();
    const ctorRe = /\b([a-zA-Z_]\w*)\s*(?:,\s*[a-zA-Z_]\w*)?\s*:?=\s*aes\.NewCipher\s*\(/;
    for (const line of lines) {
        const m = line.match(ctorRe);
        if (m)
            cipherVars.add(m[1]);
    }
    if (cipherVars.size === 0)
        return out;
    // Drop wrapped ciphers (CBC/GCM/CTR/OFB/CFB) — those are not ECB.
    for (const v of Array.from(cipherVars)) {
        const wrapRe = new RegExp(`\\bcipher\\.New(?:GCM|CBCEncrypter|CBCDecrypter|CTR|OFB|CFBEncrypter|CFBDecrypter)\\s*\\(\\s*${v}\\b`);
        for (const line of lines) {
            if (wrapRe.test(line)) {
                cipherVars.delete(v);
                break;
            }
        }
    }
    if (cipherVars.size === 0)
        return out;
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('//'))
            continue;
        for (const v of cipherVars) {
            const opRe = new RegExp(`\\b${v}\\s*\\.\\s*(?:Encrypt|Decrypt)\\s*\\(`);
            if (!opRe.test(trimmed))
                continue;
            out.push({
                id: `weak-crypto-${file}-${i + 1}`,
                pass: 'language-sources',
                category: 'security',
                rule_id: 'weak-crypto',
                cwe: 'CWE-327',
                severity: 'high',
                level: 'error',
                message: 'Weak crypto (ECB mode): raw aes.Cipher.Encrypt/Decrypt on a ' +
                    'block leaks repeating-block patterns. Wrap with cipher.NewGCM, ' +
                    'cipher.NewCTR, or cipher.NewCBCEncrypter + HMAC.',
                file,
                line: i + 1,
                snippet: trimmed.substring(0, 100),
            });
            break;
        }
    }
    return out;
}
/**
 * JS pattern findings — Sprint 78 (#190):
 *   - `xml-entity-expansion` (CWE-611 / CWE-776): libxmljs `parseXml`
 *     (and `parseXmlString`) called with `{ noent: true }` resolves
 *     external entities, enabling XXE / billion-laughs. The default is
 *     `noent: false`; only the explicit-true form is unsafe.
 */
export function findJsPatternFindings(code, file) {
    const out = [];
    const lines = code.split('\n');
    const parseRe = /\blibxml(?:js)?\s*\.\s*parseXml(?:String)?\s*\(/;
    const noentTrueRe = /\bnoent\s*:\s*true\b/;
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*'))
            continue;
        if (!parseRe.test(trimmed))
            continue;
        if (!noentTrueRe.test(trimmed))
            continue;
        out.push({
            id: `xml-entity-expansion-${file}-${i + 1}`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'xml-entity-expansion',
            cwe: 'CWE-611',
            severity: 'high',
            level: 'error',
            message: 'XML external entity resolution enabled: libxmljs parseXml ' +
                'called with `noent: true` resolves external entities (XXE / ' +
                'billion-laughs). Omit the flag or set `noent: false`.',
            file,
            line: i + 1,
            snippet: trimmed.substring(0, 100),
        });
    }
    return out;
}
// ---------------------------------------------------------------------------
// Sprint 81 (#189) — xss-cluster FN coverage. Six per-language pattern
// detectors that emit SastFinding{rule_id:'xss'} directly, bypassing the
// source→sink→flow construction where the engine can't yet build a flow
// (e.g. Python string-concat / f-string, Java receiver-chain typing).
// ---------------------------------------------------------------------------
/**
 * Go xss — `fmt.Fprint(f|ln)?(w, ...)` writing tainted data directly to an
 * `http.ResponseWriter`. Two-pass:
 *
 *   1. Discover ResponseWriter parameter names by scanning function
 *      signatures `(<name> http.ResponseWriter, ...)`.
 *   2. For every `fmt.Fprint(f|ln)?(<name>, <format>, <args...>)` whose
 *      first argument matches a discovered name, emit xss UNLESS one of
 *      the args is wrapped in a recognized HTML escaper
 *      (`html.EscapeString` / `template.HTMLEscapeString` /
 *      `template.HTMLEscaper`).
 *
 * A write whose every argument is a local holding an int or bool measure of
 * a value (`scalarVarsAt(line)`, #568 — `fmt.Fprintf(w, "%d", n)` with
 * `n := len(...)`) is skipped. Any other argument, including request reads
 * the taint engine has no source for (`r.URL.Path`), still reports.
 */
export function findGoXssFindings(code, file, scalarVarsAt = () => new Set()) {
    const out = [];
    const lines = code.split('\n');
    const rwNames = new Set();
    const sigRe = /\(\s*([A-Za-z_]\w*)\s+http\.ResponseWriter\b/g;
    for (const line of lines) {
        let m;
        sigRe.lastIndex = 0;
        while ((m = sigRe.exec(line)) !== null)
            rwNames.add(m[1]);
    }
    if (rwNames.size === 0)
        return out;
    const escaperRe = /\b(?:html|template)\.(?:EscapeString|HTMLEscapeString|HTMLEscaper|JSEscapeString|URLQueryEscaper)\s*\(/;
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('//'))
            continue;
        const callRe = /\bfmt\.Fprint(?:f|ln)?\s*\(\s*([A-Za-z_]\w*)\s*,\s*([\s\S]*)\)\s*(?:\/\/.*)?$/;
        const m = trimmed.match(callRe);
        if (!m)
            continue;
        if (!rwNames.has(m[1]))
            continue;
        const tail = m[2];
        if (escaperRe.test(tail))
            continue;
        // Require at least one identifier in tail outside string literals.
        if (!/[A-Za-z_]\w*/.test(tail.replace(/"[^"]*"|`[^`]*`/g, '')))
            continue;
        const idents = tail.replace(/"(?:[^"\\]|\\.)*"|`[^`]*`/g, '')
            .match(/[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*/g) ?? [];
        const scalars = scalarVarsAt(i + 1);
        if (idents.length > 0 && idents.every(id => scalars.has(id)))
            continue;
        out.push({
            id: `xss-${file}-${i + 1}`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'xss',
            cwe: 'CWE-79',
            severity: 'high',
            level: 'error',
            message: 'Reflected XSS: fmt.Fprint writes data to http.ResponseWriter ' +
                'without HTML escaping. Wrap user-controlled args with ' +
                'html.EscapeString / template.HTMLEscapeString.',
            file,
            line: i + 1,
            snippet: trimmed.substring(0, 100),
        });
    }
    return out;
}
/**
 * Java xss — `<recv>.getWriter().{print,println,write,printf,format,append}
 * (<arg>)` chained call where `<recv>` is typed `HttpServletResponse`.
 * The receiver-chain form bypasses the configured `PrintWriter.print`
 * sink because the engine doesn't yet trace `HttpServletResponse
 * .getWriter()` → `PrintWriter` type resolution.
 *
 * Conservative: only fires when the receiver token matches a parameter
 * named with the `HttpServletResponse` type AND no recognized HTML
 * encoder wraps the argument.
 *
 * Lines in `taintSinkLines` are skipped: the taint matcher resolved the
 * write as an xss sink there, so taint propagation decides whether user
 * input reaches it. Firing on shape alone at those lines flagged every
 * write of a constant or an encoded value.
 */
export function findJavaResponseWriterXssFindings(code, file, taintSinkLines = new Set()) {
    const out = [];
    const lines = code.split('\n');
    const respNames = new Set();
    const sigRe = /\bHttpServletResponse\s+([A-Za-z_]\w*)\b/g;
    for (const line of lines) {
        let m;
        sigRe.lastIndex = 0;
        while ((m = sigRe.exec(line)) !== null)
            respNames.add(m[1]);
    }
    if (respNames.size === 0)
        return out;
    const safeWrapRe = /\b(?:Encode\.(?:forHtml|forHtmlAttribute|forHtmlContent|forJavaScript)|StringEscapeUtils\.escape(?:Html3|Html4|EcmaScript|Xml)|HtmlUtils\.htmlEscape(?:Decimal|Hex)?|Escaper\.escapeHtml|HtmlEscapers\.(?:escapeHtml|htmlEscaper)|Encoder\.encodeForHTML(?:Attribute)?|Jsoup\.clean)\s*\(/;
    // cognium-dev#153 — same-file sanitized-variable tracking.
    // Collect names of local variables that were assigned from a recognized
    // HTML/attribute encoder in this file. When ALL non-literal identifiers
    // in the sink args are in this set, the write is treated as sanitized.
    const sanitizedVars = new Set();
    const sanAssignRe = /(?:^|[\s;{},(])(?:final\s+)?(?:[A-Za-z_][\w.<>\[\]]*\s+)?([A-Za-z_]\w*)\s*=\s*[^=]/;
    for (const line of lines) {
        const t = line.trim();
        if (!t || t.startsWith('//') || t.startsWith('*'))
            continue;
        if (!safeWrapRe.test(t))
            continue;
        const am = t.match(sanAssignRe);
        if (am)
            sanitizedVars.add(am[1]);
    }
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*'))
            continue;
        const chainRe = /\b([A-Za-z_]\w*)\s*\.\s*getWriter\s*\(\s*\)\s*\.\s*(print|println|write|printf|format|append)\s*\(([\s\S]*)\)\s*;?\s*(?:\/\/.*)?$/;
        const m = trimmed.match(chainRe);
        if (!m)
            continue;
        if (taintSinkLines.has(i + 1))
            continue;
        const recv = m[1];
        if (!respNames.has(recv))
            continue;
        const args = m[3];
        if (safeWrapRe.test(args))
            continue;
        // Skip when args is a pure string-literal call like `print("hello")`.
        // Anything else (`+`-concat, bare identifier, method call) is a write
        // of dynamic content that should have gone through an HTML encoder.
        const argsTrim = args.trim();
        if (/^"(?:\\.|[^"\\])*"$/.test(argsTrim))
            continue;
        if (!/[A-Za-z_]\w*/.test(argsTrim))
            continue;
        // cognium-dev#153 — if every non-literal identifier in the args is a
        // locally-sanitized var, the concatenation was pre-encoded. Skip.
        if (sanitizedVars.size > 0) {
            const stripped = argsTrim.replace(/"(?:\\.|[^"\\])*"/g, '');
            const idents = stripped.match(/\b[A-Za-z_]\w*\b/g) ?? [];
            const nonKeyword = idents.filter((x) => x !== 'null' && x !== 'true' && x !== 'false');
            if (nonKeyword.length > 0 &&
                nonKeyword.every((x) => sanitizedVars.has(x))) {
                continue;
            }
        }
        out.push({
            id: `xss-${file}-${i + 1}`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'xss',
            cwe: 'CWE-79',
            severity: 'high',
            level: 'error',
            message: 'Reflected XSS: HttpServletResponse.getWriter().' +
                m[2] +
                '(...) writes data to the response without HTML escaping. ' +
                'Wrap user-controlled values with OWASP Encode.forHtml / ' +
                'StringEscapeUtils.escapeHtml4 / Jsoup.clean.',
            file,
            line: i + 1,
            snippet: trimmed.substring(0, 100),
        });
    }
    return out;
}
/**
 * Vue xss — `template: '<...v-html="<var>"...>'` directive binding to a
 * variable that is sourced from a tainted location (URLSearchParams,
 * location.search/hash, route.query/params, fetch, etc.).
 *
 * Conservative: when the bound variable is a literal initializer
 * (`<var>: 'static'`) or sourced from a non-recognized location, no
 * finding is emitted.
 */
export function findJsVueVHtmlXssFindings(code, file) {
    const out = [];
    const lines = code.split('\n');
    const sourceRe = /\b(?:URLSearchParams|location\s*\.\s*(?:search|hash|href|pathname)|window\s*\.\s*location|route\s*\.\s*(?:query|params)|router\s*\.\s*(?:currentRoute|query)|\$route\s*\.\s*(?:query|params)|fetch\s*\(|axios\s*\.\s*(?:get|post)|XMLHttpRequest|document\s*\.\s*location)\b/;
    const tplRe = /\btemplate\s*:\s*(['"`])([\s\S]*?)\1/g;
    let tm;
    const boundVars = new Set();
    while ((tm = tplRe.exec(code)) !== null) {
        const tpl = tm[2];
        const vhRe = /\bv-html\s*=\s*"([^"]+)"/g;
        let vm;
        while ((vm = vhRe.exec(tpl)) !== null) {
            const expr = vm[1].trim();
            const idMatch = expr.match(/^([A-Za-z_$][\w$]*)/);
            if (idMatch)
                boundVars.add(idMatch[1]);
        }
    }
    if (boundVars.size === 0)
        return out;
    // Build a set of variables transitively tainted by a recognized source
    // pattern: `const params = new URLSearchParams(...)` taints `params`,
    // then `const q = params.get('q')` taints `q` (one-hop).
    const taintedSet = new Set();
    const assignRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;\n]+)/g;
    let am;
    // First pass: direct source-pattern assignments.
    assignRe.lastIndex = 0;
    while ((am = assignRe.exec(code)) !== null) {
        if (sourceRe.test(am[2]))
            taintedSet.add(am[1]);
    }
    // Second pass: one-hop through tainted vars (limit 3 iterations).
    for (let pass = 0; pass < 3; pass++) {
        assignRe.lastIndex = 0;
        const before = taintedSet.size;
        while ((am = assignRe.exec(code)) !== null) {
            if (taintedSet.has(am[1]))
                continue;
            for (const tv of taintedSet) {
                if (new RegExp(`\\b${tv}\\b`).test(am[2])) {
                    taintedSet.add(am[1]);
                    break;
                }
            }
        }
        if (taintedSet.size === before)
            break;
    }
    const taintedBindings = new Set();
    for (const v of boundVars) {
        const bindRe = new RegExp(`\\b${v}\\s*[:=]\\s*([^,;\\n]+)`);
        for (const line of lines) {
            const m = line.match(bindRe);
            if (!m)
                continue;
            const val = m[1];
            if (sourceRe.test(val)) {
                taintedBindings.add(v);
                break;
            }
            let found = false;
            for (const tv of taintedSet) {
                if (new RegExp(`\\b${tv}\\b`).test(val)) {
                    taintedBindings.add(v);
                    found = true;
                    break;
                }
            }
            if (found)
                break;
        }
        const propsRe = new RegExp(`\\bprops\\s*:\\s*\\[[^\\]]*['"\`]${v}['"\`][^\\]]*\\]`);
        if (propsRe.test(code))
            taintedBindings.add(v);
    }
    if (taintedBindings.size === 0)
        return out;
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        if (!/v-html\s*=/.test(raw))
            continue;
        const vm = raw.match(/v-html\s*=\s*"([^"]+)"/);
        if (!vm)
            continue;
        const idMatch = vm[1].trim().match(/^([A-Za-z_$][\w$]*)/);
        if (!idMatch || !taintedBindings.has(idMatch[1]))
            continue;
        out.push({
            id: `xss-${file}-${i + 1}`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'xss',
            cwe: 'CWE-79',
            severity: 'high',
            level: 'error',
            message: 'Vue v-html XSS: directive binds to "' +
                idMatch[1] +
                '" which is sourced from user-controlled input. Use {{ }} ' +
                'interpolation (auto-escapes) or sanitize the HTML with ' +
                'DOMPurify before binding.',
            file,
            line: i + 1,
            snippet: raw.trim().substring(0, 100),
        });
    }
    return out;
}
/** #1381 — when a subscribe callback forwards a tainted param into `this.meth(arg)`, seed the callee's parameter name for Stage-7 XSS retention in other methods. */
function seedJsCalleeParamsFromSubscribeForwarding(sourceCode, tainted) {
    const lines = sourceCode.split('\n');
    const THIS_FORWARD_RE = /\bthis\.(\w+)\s*\(\s*([^,)]+)\s*\)/g;
    for (let i = 0; i < lines.length; i++) {
        if (!/\.subscribe\s*\(/.test(lines[i]))
            continue;
        const window = lines.slice(i, Math.min(i + 10, lines.length)).join('\n');
        let m;
        THIS_FORWARD_RE.lastIndex = 0;
        while ((m = THIS_FORWARD_RE.exec(window)) !== null) {
            const methodName = m[1];
            const argExpr = m[2].trim();
            const argName = argExpr.replace(/[,):].*/, '').trim();
            if (!argName || !tainted.has(argName))
                continue;
            const paramRe = new RegExp(`\\b${methodName}\\s*\\(\\s*(?:[^:)]*?\\s+)?(\\w+)\\s*:`);
            const paramM = sourceCode.match(paramRe);
            const paramName = paramM?.[1];
            if (paramName && !tainted.has(paramName)) {
                tainted.set(paramName, i + 1);
            }
        }
    }
}
/**
 * Angular xss — `<recv>.bypassSecurityTrust(Html|Script|Url|ResourceUrl|
 * Style)(<arg>)` where `<recv>` is typed `DomSanitizer`. Skip when
 * `<arg>` is a string literal (intentional safe-by-author escape hatch).
 */
export function findTsAngularBypassXssFindings(code, file) {
    const out = [];
    const lines = code.split('\n');
    const sanitizerNames = new Set();
    const declRe = /\b(?:public|private|protected|readonly|\s)?\s*([A-Za-z_$][\w$]*)\s*:\s*DomSanitizer\b/g;
    let m;
    declRe.lastIndex = 0;
    while ((m = declRe.exec(code)) !== null)
        sanitizerNames.add(m[1]);
    if (sanitizerNames.size === 0)
        return out;
    const assignRe = /\bthis\s*\.\s*([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\b/g;
    let am;
    assignRe.lastIndex = 0;
    while ((am = assignRe.exec(code)) !== null) {
        if (sanitizerNames.has(am[2]))
            sanitizerNames.add(am[1]);
    }
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*'))
            continue;
        const callRe = /\b(?:this\s*\.\s*)?([A-Za-z_$][\w$]*)\s*\.\s*bypassSecurityTrust(Html|Script|Url|ResourceUrl|Style)\s*\(([\s\S]*?)\)/;
        const cm = trimmed.match(callRe);
        if (!cm)
            continue;
        const recv = cm[1];
        if (!sanitizerNames.has(recv))
            continue;
        const arg = cm[3].trim();
        if (/^(['"`])[^'"`]*\1$/.test(arg))
            continue;
        out.push({
            id: `xss-${file}-${i + 1}`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'xss',
            cwe: 'CWE-79',
            severity: 'high',
            level: 'error',
            message: 'Angular XSS: DomSanitizer.bypassSecurityTrust' +
                cm[2] +
                '() opts out of Angular\'s built-in sanitization for a ' +
                'non-literal argument. Prefer leaving Angular\'s default ' +
                'sanitizer in place, or sanitize the input with DOMPurify ' +
                'before bypassing.',
            file,
            line: i + 1,
            snippet: trimmed.substring(0, 100),
        });
    }
    return out;
}
/**
 * Python Flask xss — route function returning HTML built from a
 * `request.<args|form|values|files>.get(...)` value via string concat,
 * f-string, %, or .format(). Bypasses the engine's flow construction
 * gap for these string ops.
 *
 * Conservative: requires a Flask-style route decorator (`@<x>.route(`)
 * above the function; skip when the variable is escape()-wrapped.
 */
export function findPythonFlaskStringConcatXssFindings(code, file) {
    const out = [];
    const lines = code.split('\n');
    const fns = [];
    const defRe = /^(\s*)def\s+([A-Za-z_]\w*)\s*\(/;
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const dm = raw.match(defRe);
        if (!dm)
            continue;
        const indent = dm[1].length;
        let hasRoute = false;
        for (let j = i - 1; j >= 0; j--) {
            const prev = lines[j].trim();
            if (prev === '' || prev.startsWith('#'))
                continue;
            if (!prev.startsWith('@'))
                break;
            if (/@\s*[A-Za-z_]\w*\s*\.\s*route\s*\(/.test(prev) ||
                /@\s*route\s*\(/.test(prev)) {
                hasRoute = true;
            }
        }
        if (!hasRoute)
            continue;
        let end = lines.length;
        for (let k = i + 1; k < lines.length; k++) {
            const ln = lines[k];
            if (!ln.trim())
                continue;
            const ind = ln.match(/^(\s*)/)?.[1].length ?? 0;
            if (ind <= indent) {
                end = k;
                break;
            }
        }
        fns.push({ name: dm[2], startLine: i + 1, endLine: end });
    }
    if (fns.length === 0)
        return out;
    const requestSourceRe = /\b([A-Za-z_]\w*)\s*=\s*request\s*\.\s*(?:args|form|values|files|json|cookies|headers)(?:\s*\.\s*get\s*\(|\s*\[)/;
    const escapeWrapRe = /\b(?:html\.escape|markupsafe\.escape|escape|markupsafe\.Markup\s*\.\s*escape|werkzeug\.utils\.escape)\s*\(/;
    for (const fn of fns) {
        const taintedVars = new Set();
        for (let li = fn.startLine; li < fn.endLine; li++) {
            const raw = lines[li];
            const rm = raw.match(requestSourceRe);
            if (rm)
                taintedVars.add(rm[1]);
        }
        for (let li = fn.startLine; li < fn.endLine; li++) {
            const raw = lines[li];
            const trimmed = raw.trim();
            if (!trimmed || trimmed.startsWith('#'))
                continue;
            const retMatch = trimmed.match(/^(?:return|yield)\s+(.+)$/);
            if (!retMatch)
                continue;
            const expr = retMatch[1];
            const inlineSource = /\brequest\s*\.\s*(?:args|form|values|files|cookies|headers)(?:\s*\.\s*get\s*\(|\s*\[)/.test(expr);
            const hasTaintedVar = [...taintedVars].some(v => new RegExp(`\\b${v}\\b`).test(expr));
            if (!hasTaintedVar && !inlineSource)
                continue;
            if (escapeWrapRe.test(expr))
                continue;
            const buildsHtml = (/['"`]\s*\+/.test(expr) || /\+\s*['"`]/.test(expr)) ||
                // f-string with interpolation. Allow any non-`{` char between the
                // opening quote and the first `{` (Python f-strings may embed `"`
                // when single-quoted and vice-versa, e.g. f'<a href="{u}">').
                /\bf['"`][^{\n]*\{[^}]+\}/.test(expr) ||
                /['"`]\s*%\s*[^=]/.test(expr) ||
                /['"`]\.\s*format\s*\(/.test(expr);
            if (!buildsHtml)
                continue;
            out.push({
                id: `xss-${file}-${li + 1}`,
                pass: 'language-sources',
                category: 'security',
                rule_id: 'xss',
                cwe: 'CWE-79',
                severity: 'high',
                level: 'error',
                message: 'Reflected XSS: Flask route returns HTML built from request ' +
                    'input via string concatenation / f-string / format. Wrap ' +
                    'user input with markupsafe.escape() or render via a ' +
                    'Jinja2 template (autoescape on by default).',
                file,
                line: li + 1,
                snippet: trimmed.substring(0, 100),
            });
            break;
        }
    }
    return out;
}
/**
 * Python Jinja2 Markup-bypass xss — `Markup(<var>)` where `<var>` is
 * request-sourced, then passed into a `<X>.render(...)` call. The
 * `Markup` wrap deliberately disables Jinja autoescape for the value.
 *
 * Namespace-scoped alias tracking (Sprint 74 lesson): only treats
 * `Markup` as dangerous when imported from `markupsafe` or `flask`,
 * and only when no user-defined `class Markup` shadows the import.
 */
export function findPythonJinjaMarkupXssFindings(code, file) {
    const out = [];
    const lines = code.split('\n');
    const importRe = /^\s*from\s+(?:markupsafe|flask)\s+import\s+(?:[^#\n]*\b)?Markup\b/m;
    const classDefRe = /^\s*class\s+Markup\b/m;
    if (!importRe.test(code))
        return out;
    if (classDefRe.test(code))
        return out;
    const requestSourceRe = /\b([A-Za-z_]\w*)\s*=\s*request\s*\.\s*(?:args|form|values|files|json|cookies|headers)(?:\s*\.\s*get\s*\(|\s*\[)/;
    const taintedVars = new Set();
    for (const line of lines) {
        const m = line.match(requestSourceRe);
        if (m)
            taintedVars.add(m[1]);
    }
    if (taintedVars.size === 0)
        return out;
    if (!/\.\s*render\s*\(/.test(code))
        return out;
    const markupCallRe = /\bMarkup\s*\(\s*([A-Za-z_]\w*)\s*[,)]/g;
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('#'))
            continue;
        let mm;
        markupCallRe.lastIndex = 0;
        while ((mm = markupCallRe.exec(trimmed)) !== null) {
            const argName = mm[1];
            if (!taintedVars.has(argName))
                continue;
            out.push({
                id: `xss-${file}-${i + 1}`,
                pass: 'language-sources',
                category: 'security',
                rule_id: 'xss',
                cwe: 'CWE-79',
                severity: 'high',
                level: 'error',
                message: 'Jinja2 autoescape bypass: Markup(' +
                    argName +
                    ') wraps a request-derived value, disabling autoescape when ' +
                    'rendered. Pass the raw value to render() and let Jinja2 ' +
                    'auto-escape, or sanitize with bleach.clean first.',
                file,
                line: i + 1,
                snippet: trimmed.substring(0, 100),
            });
            break;
        }
    }
    return out;
}
/**
 * Go open_redirect — `<rw>.Header().Set("Location", <expr>)` where
 * `<rw>` is bound to `http.ResponseWriter`. The configured sink rows
 * for `Header.Set` are typed `crlf` (CWE-113); the same line is also a
 * CWE-601 open_redirect when the header key is exactly `"Location"`
 * (case-insensitive). This pattern detector emits the open_redirect
 * finding directly, complementing the engine's crlf classification.
 *
 * Sprint 82 (#189): closes go__v02_location_header.
 *
 * Conservative: only fires when the receiver matches a parameter typed
 * `http.ResponseWriter` AND the literal key value is `Location` AND no
 * recognized URL-allowlist sanitizer wraps the value argument.
 */
export function findGoLocationHeaderOpenRedirectFindings(code, file) {
    const out = [];
    const lines = code.split('\n');
    const rwNames = new Set();
    const sigRe = /\(\s*([A-Za-z_]\w*)\s+http\.ResponseWriter\b/g;
    for (const line of lines) {
        let m;
        sigRe.lastIndex = 0;
        while ((m = sigRe.exec(line)) !== null)
            rwNames.add(m[1]);
    }
    if (rwNames.size === 0)
        return out;
    // Recognized URL-allowlist / strict-equality sanitizers. Conservative
    // — keeps the FP set tight (Sprint 74 lesson). `url.Parse` alone is
    // not a sanitizer; we require an `IsAbs`/`Host`/`==` check.
    const safeWrapRe = /\b(?:net\/url|url)\.Parse\b[\s\S]{0,120}?\b(?:IsAbs|Host)\b|\bstrings\.HasPrefix\s*\(/;
    // Match: `<rw>.Header().Set("Location", <expr>)` — also accept
    // `Add` (header-stacking variant) which has the same redirect effect.
    const callRe = /\b([A-Za-z_]\w*)\s*\.\s*Header\s*\(\s*\)\s*\.\s*(?:Set|Add)\s*\(\s*(['"])([^'"]+)\2\s*,\s*([\s\S]*)\)\s*(?:\/\/.*)?$/;
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('//'))
            continue;
        const m = trimmed.match(callRe);
        if (!m)
            continue;
        const recv = m[1];
        if (!rwNames.has(recv))
            continue;
        const key = m[3];
        if (key.toLowerCase() !== 'location')
            continue;
        const valExpr = m[4];
        // Skip when the value is a pure string literal (no taint shape).
        const valTrim = valExpr.trim();
        if (/^"(?:\\.|[^"\\])*"$/.test(valTrim))
            continue;
        if (safeWrapRe.test(valExpr))
            continue;
        out.push({
            id: `open_redirect-${file}-${i + 1}`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'open_redirect',
            cwe: 'CWE-601',
            severity: 'high',
            level: 'error',
            message: 'Open redirect: ResponseWriter.Header().Set("Location", ...) ' +
                'writes a user-controlled value into the Location header without ' +
                'validating the target. Restrict to an allow-list of hosts/paths ' +
                'or compare against a known-safe set before issuing the redirect.',
            file,
            line: i + 1,
            snippet: trimmed.substring(0, 100),
        });
    }
    return out;
}
/**
 * Python Flask open_redirect — `<resp>.headers["Location"] = <expr>`
 * subscript-assignment shape. The engine's configured sinks for
 * Flask `Response.headers` model the dict-add form but not subscript
 * assignment, so the open_redirect signal is missed even though the
 * source (`request.args.get`) is detected.
 *
 * Sprint 82 (#189): closes py__v02_location_header.
 *
 * Conservative: requires the rhs to be a recognized request-source
 * variable OR an inline `request.<x>.get/[]` expression. Skips when
 * the value is wrapped in a recognized URL-allowlist call.
 */
export function findPythonHeadersSubscriptOpenRedirectFindings(code, file) {
    const out = [];
    const lines = code.split('\n');
    const requestSourceRe = /\b([A-Za-z_]\w*)\s*=\s*request\s*\.\s*(?:args|form|values|files|json|cookies|headers)(?:\s*\.\s*get\s*\(|\s*\[)/;
    const taintedVars = new Set();
    for (const line of lines) {
        const m = line.match(requestSourceRe);
        if (m)
            taintedVars.add(m[1]);
    }
    // Recognized URL-allowlist sanitizers (tight, Sprint 74 lesson).
    const safeWrapRe = /\b(?:urllib\.parse\.urlparse|urlparse)\s*\([\s\S]{0,120}?\bnetloc\b|\b(?:startswith)\s*\(/;
    const subscriptRe = /\b([A-Za-z_]\w*)\s*\.\s*headers\s*\[\s*(['"])([^'"]+)\2\s*\]\s*=\s*(.+)$/;
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('#'))
            continue;
        const m = trimmed.match(subscriptRe);
        if (!m)
            continue;
        const key = m[3];
        if (key.toLowerCase() !== 'location')
            continue;
        const rhs = m[4].replace(/\s*(?:#.*)?$/, '').trim();
        // Skip pure string literal.
        if (/^['"](?:\\.|[^'"\\])*['"]$/.test(rhs))
            continue;
        // Skip when wrapped in a recognized allowlist check.
        if (safeWrapRe.test(rhs))
            continue;
        const hasTaintedVar = [...taintedVars].some(v => new RegExp(`\\b${v}\\b`).test(rhs));
        const inlineSource = /\brequest\s*\.\s*(?:args|form|values|files|cookies|headers|json)(?:\s*\.\s*get\s*\(|\s*\[)/.test(rhs);
        if (!hasTaintedVar && !inlineSource)
            continue;
        out.push({
            id: `open_redirect-${file}-${i + 1}`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'open_redirect',
            cwe: 'CWE-601',
            severity: 'high',
            level: 'error',
            message: 'Open redirect: response.headers["Location"] = ... assigns a ' +
                'user-controlled value to the Location header. Validate the URL ' +
                'against an allow-list of trusted hosts before sending.',
            file,
            line: i + 1,
            snippet: trimmed.substring(0, 100),
        });
    }
    return out;
}
/**
 * Rust open_redirect — Actix/Rocket builder pattern
 * `<builder>.append_header(("Location", <expr>))` or
 * `.insert_header(("Location", <expr>))` where the value traces back
 * to a `web::Query` / `web::Path` / `Form` extractor. The tuple-arg
 * form is the idiomatic Actix HeaderName→HeaderValue API; the
 * engine's configured sinks model single-arg `set_header(value)` but
 * not the tuple builder shape.
 *
 * Sprint 82 (#189): closes rust__v01_redirect_param.
 *
 * Conservative: requires the function to accept a recognized
 * `web::Query` / `web::Path` / `web::Form` / `HttpRequest` parameter
 * and the value expression to reference it (directly, or transitively
 * via a `.get(...)` / `.cloned()` / `.unwrap_or_default()` chain).
 */
export function findRustAppendHeaderTupleOpenRedirectFindings(code, file) {
    const out = [];
    const lines = code.split('\n');
    // Discover request-extractor parameter names.
    const extractorRe = /\b([A-Za-z_]\w*)\s*:\s*(?:web\s*::\s*)?(?:Query|Path|Form|Json)\s*<|\b([A-Za-z_]\w*)\s*:\s*&?\s*HttpRequest\b/g;
    const extractorParams = new Set();
    for (const line of lines) {
        let m;
        extractorRe.lastIndex = 0;
        while ((m = extractorRe.exec(line)) !== null) {
            const name = m[1] ?? m[2];
            if (name)
                extractorParams.add(name);
        }
    }
    if (extractorParams.size === 0)
        return out;
    // Build transitive tainted-let set: `let v = <expr>` where <expr>
    // references an extractor param or a previously tainted var.
    const taintedVars = new Set(extractorParams);
    const letRe = /\blet\s+(?:mut\s+)?([A-Za-z_]\w*)\s*(?::[^=]+)?=\s*([^;]+);/g;
    for (let pass = 0; pass < 4; pass++) {
        const before = taintedVars.size;
        let lm;
        letRe.lastIndex = 0;
        while ((lm = letRe.exec(code)) !== null) {
            const name = lm[1];
            const rhs = lm[2];
            if (taintedVars.has(name))
                continue;
            for (const tv of taintedVars) {
                if (new RegExp(`\\b${tv}\\b`).test(rhs)) {
                    taintedVars.add(name);
                    break;
                }
            }
        }
        if (taintedVars.size === before)
            break;
    }
    const safeWrapRe = /\b(?:Url\s*::\s*parse|url\s*::\s*Url\s*::\s*parse)\s*\([\s\S]{0,160}?\b(?:host_str|host|origin)\b/;
    const tupleCallRe = /\.\s*(?:append_header|insert_header)\s*\(\s*\(\s*(['"])([^'"]+)\1\s*,\s*([^)]*?)\s*\)\s*\)/g;
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('//'))
            continue;
        let cm;
        tupleCallRe.lastIndex = 0;
        while ((cm = tupleCallRe.exec(raw)) !== null) {
            const key = cm[2];
            if (key.toLowerCase() !== 'location')
                continue;
            const valExpr = cm[3];
            if (/^['"](?:\\.|[^'"\\])*['"]$/.test(valExpr.trim()))
                continue;
            if (safeWrapRe.test(valExpr))
                continue;
            const hasTainted = [...taintedVars].some(v => new RegExp(`\\b${v}\\b`).test(valExpr));
            if (!hasTainted)
                continue;
            out.push({
                id: `open_redirect-${file}-${i + 1}`,
                pass: 'language-sources',
                category: 'security',
                rule_id: 'open_redirect',
                cwe: 'CWE-601',
                severity: 'high',
                level: 'error',
                message: 'Open redirect: HttpResponse builder ' +
                    '.append_header(("Location", ...)) sets the Location header from ' +
                    'a request-derived value without allow-list validation. Parse ' +
                    'with url::Url::parse and compare host_str against an allow-list.',
                file,
                line: i + 1,
                snippet: trimmed.substring(0, 100),
            });
            break;
        }
    }
    return out;
}
/**
 * JS/HTML DOM open_redirect — assignment / call patterns that drive
 * `location.href`, `window.location`, `document.location`,
 * `location.assign(...)`, `location.replace(...)`, or `<elem>.content
 * = '...;url=' + ...` (meta-refresh DOM shape) where the right-hand
 * side traces back to a DOM source (`location.search`,
 * `location.hash`, `URLSearchParams.get(...)`, `document.referrer`,
 * `window.name`).
 *
 * Sprint 82 (#189): closes html__v01_redirect_param,
 * html__v03_meta_refresh, htmljs__v03_meta_refresh.
 *
 * Conservative: only fires when the rhs expression contains (or
 * references a var that contains) a recognized DOM source token;
 * never fires on literal-only assignments.
 */
export function findJsDomOpenRedirectFindings(code, file) {
    const out = [];
    const lines = code.split('\n');
    // DOM source pattern — direct references to user-controlled URL
    // pieces. `document.referrer` / `window.name` round out the common
    // taint sources beyond URLSearchParams.
    const domSourceRe = /\blocation\s*\.\s*(?:search|hash|href|pathname)\b|\bwindow\s*\.\s*location\s*\.\s*(?:search|hash|href|pathname)\b|\bURLSearchParams\b|\bdocument\s*\.\s*(?:referrer|URL|location\s*\.\s*(?:search|hash|href|pathname))\b|\bwindow\s*\.\s*name\b/;
    // Transitive tainted variable set: `const x = <DOM source ...>`,
    // then `const y = x.get(...)`, etc.
    const taintedVars = new Set();
    const assignRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;\n]+)/g;
    let am;
    assignRe.lastIndex = 0;
    while ((am = assignRe.exec(code)) !== null) {
        if (domSourceRe.test(am[2]))
            taintedVars.add(am[1]);
    }
    for (let pass = 0; pass < 4; pass++) {
        const before = taintedVars.size;
        assignRe.lastIndex = 0;
        while ((am = assignRe.exec(code)) !== null) {
            if (taintedVars.has(am[1]))
                continue;
            for (const tv of taintedVars) {
                if (new RegExp(`\\b${tv}\\b`).test(am[2])) {
                    taintedVars.add(am[1]);
                    break;
                }
            }
        }
        if (taintedVars.size === before)
            break;
    }
    // Recognized sanitizers (tight): explicit allow-list check against a
    // known set / startsWith on a same-origin literal prefix.
    const safeWrapRe = /\b(?:startsWith|includes)\s*\(\s*['"`]\/[^'"`]*['"`]\s*\)|\bnew\s+URL\s*\([\s\S]{0,80}?\)\s*\.\s*(?:origin|hostname)\s*===/;
    const containsTaint = (expr) => {
        if (domSourceRe.test(expr))
            return true;
        for (const tv of taintedVars) {
            if (new RegExp(`\\b${tv}\\b`).test(expr))
                return true;
        }
        return false;
    };
    // Sink shape (a1): `[<X>.]location.href = <expr>`.
    const hrefSinkRe = /\b(?:(?:window|document|self|top|parent)\s*\.\s*)?location\s*\.\s*href\s*=\s*([^;\n]+?)\s*;?\s*(?:\/\/.*)?$/;
    // Sink shape (a2): `window.location = <expr>` etc.
    const locSinkRe = /\b(?:window|document|self|top|parent)\s*\.\s*location\s*=\s*([^;\n]+?)\s*;?\s*(?:\/\/.*)?$/;
    // Sink shape (a3): `<elem>.content = <expr>` — only counts when the
    // rhs looks like a meta-refresh string (`'...url=' + ...`). Allow `;`
    // inside string literals on the rhs (meta-refresh format is
    // `'<delay>;url=<...>'`), so match up to newline then trim trailing
    // semicolon/comment manually.
    const contentSinkRe = /\.\s*content\s*=\s*([^\n]+?)\s*$/;
    // Sink shape (b): `[<X>.]location.assign(<expr>)` /
    // `[<X>.]location.replace(<expr>)`.
    const callSinkRe = /\b(?:(?:window|document|self|top|parent)\s*\.\s*)?location\s*\.\s*(?:assign|replace)\s*\(\s*([^)]+)\)/;
    const emit = (line, msg, snippet) => {
        out.push({
            id: `open_redirect-${file}-${line}`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'open_redirect',
            cwe: 'CWE-601',
            severity: 'high',
            level: 'error',
            message: msg,
            file,
            line,
            snippet: snippet.substring(0, 100),
        });
    };
    const isLiteralOnly = (expr) => /^['"`](?:\\.|[^'"`\\])*['"`]$/.test(expr.trim());
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('//'))
            continue;
        let matched = false;
        // (a1) location.href = ...
        const hm = trimmed.match(hrefSinkRe);
        if (hm) {
            const rhs = hm[1].trim();
            if (!isLiteralOnly(rhs) && containsTaint(rhs) && !safeWrapRe.test(rhs)) {
                emit(i + 1, 'Open redirect: assignment to location.href uses a value ' +
                    'derived from a URL query/hash without allow-list validation. ' +
                    'Compare the target origin to a known-safe set before navigating.', trimmed);
                matched = true;
            }
        }
        // (a2) window.location = ... (skip if already matched as href)
        if (!matched) {
            const lm = trimmed.match(locSinkRe);
            if (lm) {
                const rhs = lm[1].trim();
                if (!isLiteralOnly(rhs) && containsTaint(rhs) && !safeWrapRe.test(rhs)) {
                    emit(i + 1, 'Open redirect: assignment to window.location uses a value ' +
                        'derived from a URL query/hash without allow-list validation. ' +
                        'Compare the target origin to a known-safe set before navigating.', trimmed);
                    matched = true;
                }
            }
        }
        // (a3) <elem>.content = '...url=' + ... (meta-refresh DOM shape)
        if (!matched) {
            const cm = trimmed.match(contentSinkRe);
            if (cm) {
                // Strip trailing `;` and comment from captured rhs.
                const rhs = cm[1].replace(/\s*\/\/.*$/, '').replace(/\s*;\s*$/, '').trim();
                if (!isLiteralOnly(rhs) &&
                    /['"`][^'"`]*\burl\s*=/i.test(rhs) &&
                    containsTaint(rhs) &&
                    !safeWrapRe.test(rhs)) {
                    emit(i + 1, 'Open redirect: DOM assignment to <meta>.content with a ' +
                        'meta-refresh URL built from a URL query/hash without ' +
                        'allow-list validation. Validate origin before navigating.', trimmed);
                    matched = true;
                }
            }
        }
        // (b) location.assign(...) / location.replace(...)
        if (!matched) {
            const callm = trimmed.match(callSinkRe);
            if (callm) {
                const arg = callm[1].trim();
                if (!isLiteralOnly(arg) && containsTaint(arg) && !safeWrapRe.test(arg)) {
                    emit(i + 1, 'Open redirect: location.assign / location.replace invoked ' +
                        'with a value derived from a URL query/hash without allow-' +
                        'list validation. Validate origin before navigating.', trimmed);
                }
            }
        }
    }
    return out;
}
// ---------------------------------------------------------------------------
// Sprint 83 (issue #189 — code_injection cluster, 8 FN cells)
// ---------------------------------------------------------------------------
// Per-language pattern detectors that close 4 remaining code_injection FN
// shapes that the configured-sink path does not cover:
//   - Go plugin.Open / plugin.Lookup with *http.Request-derived path
//   - JS indirect eval forms: (0, eval)(x), globalThis.eval(x), aliased eval
//   - Python code.InteractiveInterpreter / InteractiveConsole / compile_command
//   - Rust evalexpr crate, libloading dynamic load, mlua/rlua .load().exec
// ---------------------------------------------------------------------------
/**
 * Sprint 83 detector A — Go `plugin.Open(<tainted>)` / `plugin.Lookup(...)`.
 * Loading a Go plugin executes the loaded module's init() functions and
 * makes its exported symbols callable, which is a code-injection sink
 * equivalent to dynamic library loading. Fires when the path argument
 * traces back to an `*http.Request` extractor (FormValue / URL.Query /
 * PostFormValue / Header.Get / Cookie) within the same function.
 */
export function findGoPluginOpenCodeInjectionFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    if (!/\bplugin\s*\.\s*(?:Open|Lookup)\s*\(/.test(code))
        return findings;
    const lines = code.split('\n');
    const reqExtractRe = /\b\w+\s*\.\s*(?:FormValue|PostFormValue|URL\.Query\(\)\.Get|Header\.Get|Cookie)\s*\(/;
    const httpReqParamRe = /\*\s*http\.Request\b/;
    const callRe = /\bplugin\s*\.\s*(?:Open|Lookup)\s*\(\s*([^)]*)\s*\)/;
    const sinkLabel = (op) => op === 'Lookup'
        ? 'Go plugin.Lookup'
        : 'Go plugin.Open';
    const funcs = [];
    let cur = null;
    for (let i = 0; i < lines.length; i++) {
        const t = lines[i].trim();
        if (/^func\b/.test(t)) {
            if (cur) {
                cur.end = i - 1;
                funcs.push(cur);
            }
            cur = { start: i, end: lines.length - 1 };
        }
    }
    if (cur)
        funcs.push(cur);
    for (const fn of funcs) {
        const header = lines[fn.start];
        if (!httpReqParamRe.test(header))
            continue;
        const taintedVars = new Set();
        // Up to 3 passes: discover transitively-tainted vars from request extractors.
        for (let pass = 0; pass < 3; pass++) {
            const before = taintedVars.size;
            for (let i = fn.start; i <= fn.end; i++) {
                const line = lines[i];
                const trimmed = line.trim();
                const assignMatch = trimmed.match(/^(\w+)\s*(?::=|=)\s*(.+?)(?:\s*\/\/.*)?$/);
                if (!assignMatch)
                    continue;
                const lhs = assignMatch[1];
                const rhs = assignMatch[2];
                if (taintedVars.has(lhs))
                    continue;
                if (reqExtractRe.test(rhs)) {
                    taintedVars.add(lhs);
                    continue;
                }
                // Aliasing existing taint
                for (const v of taintedVars) {
                    const re = new RegExp(`\\b${v}\\b`);
                    if (re.test(rhs)) {
                        taintedVars.add(lhs);
                        break;
                    }
                }
            }
            if (taintedVars.size === before)
                break;
        }
        if (taintedVars.size === 0)
            continue;
        for (let i = fn.start; i <= fn.end; i++) {
            const line = lines[i];
            const m = line.match(callRe);
            if (!m)
                continue;
            const arg = m[1].trim();
            if (arg.length === 0)
                continue;
            // skip clear literal-only constants
            if (/^"[^"]*"$/.test(arg))
                continue;
            let tainted = false;
            // direct extractor call as argument
            if (reqExtractRe.test(arg))
                tainted = true;
            else {
                for (const v of taintedVars) {
                    const re = new RegExp(`\\b${v}\\b`);
                    if (re.test(arg)) {
                        tainted = true;
                        break;
                    }
                }
            }
            if (!tainted)
                continue;
            const op = /\bplugin\s*\.\s*Lookup\b/.test(line) ? 'Lookup' : 'Open';
            findings.push({
                id: `code_injection-${file}-${i + 1}-go-plugin-${op.toLowerCase()}`,
                pass: 'language-sources',
                category: 'security',
                rule_id: 'code_injection',
                cwe: 'CWE-94',
                severity: 'critical',
                level: 'error',
                message: `Code injection: ${sinkLabel(op)} called with a path/symbol derived ` +
                    'from an *http.Request without an allow-list. Loading a plugin ' +
                    'runs its init() and exposes arbitrary exported symbols. Restrict ' +
                    'the path to a trusted directory or use a fixed allow-list.',
                file,
                line: i + 1,
                snippet: line.trim(),
            });
        }
    }
    return findings;
}
/**
 * Sprint 83 detector B — JS indirect eval forms.
 * Configured `eval` sink matches direct `eval(x)` but misses:
 *   - `(0, eval)(x)` comma-operator indirect call
 *   - `globalThis.eval(x)` / `global.eval(x)` / `window.eval(x)` / `self.eval(x)`
 *   - aliased eval: `const f = eval; f(x)` then `f(taint)`
 * Fires when the argument traces back to req.body / req.query / req.params /
 * req.headers / req.cookies (Express/Koa-style request extractor).
 */
export function findJsIndirectEvalCodeInjectionFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    if (!/\beval\b/.test(code))
        return findings;
    const lines = code.split('\n');
    // request extractor (assignment rhs)
    const reqExtractRe = /\breq(?:uest)?\s*\.\s*(?:body|query|params|headers|cookies)\b/;
    // First: discover indirect-eval aliases: `const f = eval;`, `let f = eval`
    const aliasRe = /^\s*(?:const|let|var)\s+(\w+)\s*=\s*(?:globalThis\s*\.\s*eval|global\s*\.\s*eval|window\s*\.\s*eval|self\s*\.\s*eval|eval)\s*;?\s*$/;
    const aliases = new Set();
    for (const line of lines) {
        const m = line.match(aliasRe);
        if (m)
            aliases.add(m[1]);
    }
    // Discover transitively-tainted vars
    const taintedVars = new Set();
    const assignRe = /^\s*(?:const|let|var)\s+(\w+)\s*=\s*(.+?);?\s*$/;
    const reassignRe = /^\s*(\w+)\s*=\s*(.+?);?\s*$/;
    for (let pass = 0; pass < 3; pass++) {
        const before = taintedVars.size;
        for (const line of lines) {
            const m = line.match(assignRe) || line.match(reassignRe);
            if (!m)
                continue;
            const lhs = m[1];
            const rhs = m[2];
            if (taintedVars.has(lhs))
                continue;
            if (lhs === 'const' || lhs === 'let' || lhs === 'var')
                continue;
            if (reqExtractRe.test(rhs)) {
                taintedVars.add(lhs);
                continue;
            }
            for (const v of taintedVars) {
                const re = new RegExp(`\\b${v}\\b`);
                if (re.test(rhs)) {
                    taintedVars.add(lhs);
                    break;
                }
            }
        }
        if (taintedVars.size === before)
            break;
    }
    // Patterns: (0, eval)(x); globalThis.eval(x); aliased f(x)
    const indirectCommaRe = /\(\s*0\s*,\s*eval\s*\)\s*\(\s*([^)]*)\s*\)/;
    const indirectMemberRe = /\b(?:globalThis|global|window|self)\s*\.\s*eval\s*\(\s*([^)]*)\s*\)/;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        // skip comment lines and alias-declaration lines themselves
        if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*'))
            continue;
        if (aliasRe.test(line))
            continue;
        let arg = null;
        let formLabel = '';
        let m = trimmed.match(indirectCommaRe);
        if (m) {
            arg = m[1].trim();
            formLabel = '(0, eval)(...) indirect eval';
        }
        if (!arg) {
            m = trimmed.match(indirectMemberRe);
            if (m) {
                arg = m[1].trim();
                formLabel = 'globalThis.eval / window.eval / self.eval indirect eval';
            }
        }
        if (!arg && aliases.size > 0) {
            for (const a of aliases) {
                const aliasCallRe = new RegExp(`\\b${a}\\s*\\(\\s*([^)]*)\\s*\\)`);
                const mm = trimmed.match(aliasCallRe);
                if (mm) {
                    arg = mm[1].trim();
                    formLabel = `aliased eval reference \`${a}(...)\``;
                    break;
                }
            }
        }
        if (arg === null)
            continue;
        if (arg.length === 0)
            continue;
        // skip literal-only string args
        if (/^['"`][^'"`]*['"`]$/.test(arg))
            continue;
        let tainted = false;
        if (reqExtractRe.test(arg))
            tainted = true;
        else {
            for (const v of taintedVars) {
                const re = new RegExp(`\\b${v}\\b`);
                if (re.test(arg)) {
                    tainted = true;
                    break;
                }
            }
        }
        if (!tainted)
            continue;
        findings.push({
            id: `code_injection-${file}-${i + 1}-js-indirect-eval`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'code_injection',
            cwe: 'CWE-94',
            severity: 'critical',
            level: 'error',
            message: `Code injection: ${formLabel} called with a value derived from ` +
                'an HTTP request body/query/headers. Indirect eval forms still ' +
                'execute arbitrary code in the global scope. Remove the eval and ' +
                'parse the input with a safe data parser instead.',
            file,
            line: i + 1,
            snippet: trimmed,
        });
    }
    return findings;
}
/**
 * Sprint 83 detector C — Python `code` stdlib REPL / compile_command.
 * `code.InteractiveInterpreter().runsource(s)`, `runcode(c)`, `push(line)` and
 * `code.InteractiveConsole().push(line)`, plus `code.compile_command(s)` —
 * all execute or compile arbitrary Python source. Fires when the argument
 * traces back to a Flask `request.*` extractor; gated on `import code`
 * to avoid colliding with user-defined `code` variables.
 */
export function findPythonInteractiveInterpreterCodeInjectionFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    // Require `import code` namespace gate to avoid clashing with user-defined
    // identifiers named `code`.
    if (!/^\s*import\s+code\b/m.test(code))
        return findings;
    if (!/\bcode\s*\.\s*(?:InteractiveInterpreter|InteractiveConsole|compile_command)\b/.test(code)) {
        return findings;
    }
    const lines = code.split('\n');
    const reqExtractRe = /\brequest\s*\.\s*(?:args|form|values|files|json|cookies|headers|get_data|get_json)\b/;
    // Discover transitively-tainted vars
    const taintedVars = new Set();
    const assignRe = /^\s*(\w+)\s*=\s*(.+?)\s*(?:#.*)?$/;
    for (let pass = 0; pass < 3; pass++) {
        const before = taintedVars.size;
        for (const line of lines) {
            const m = line.match(assignRe);
            if (!m)
                continue;
            const lhs = m[1];
            const rhs = m[2];
            if (taintedVars.has(lhs))
                continue;
            if (reqExtractRe.test(rhs)) {
                taintedVars.add(lhs);
                continue;
            }
            for (const v of taintedVars) {
                const re = new RegExp(`\\b${v}\\b`);
                if (re.test(rhs)) {
                    taintedVars.add(lhs);
                    break;
                }
            }
        }
        if (taintedVars.size === before)
            break;
    }
    // Sink call patterns
    // a) code.InteractiveInterpreter(...).{runsource,runcode,push}(arg)
    // b) code.InteractiveConsole(...).{runsource,runcode,push,interact}(arg)
    // c) code.compile_command(arg, ...)
    const callRe = /\bcode\s*\.\s*(?:InteractiveInterpreter|InteractiveConsole)\s*\([^)]*\)\s*\.\s*(runsource|runcode|push|interact)\s*\(\s*([^),]+)/;
    const compileRe = /\bcode\s*\.\s*compile_command\s*\(\s*([^),]+)/;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        let arg = null;
        let formLabel = '';
        const m1 = trimmed.match(callRe);
        if (m1) {
            arg = m1[2].trim();
            formLabel = `code.${/Interpreter/.test(trimmed) ? 'InteractiveInterpreter' : 'InteractiveConsole'}().${m1[1]}`;
        }
        if (!arg) {
            const m2 = trimmed.match(compileRe);
            if (m2) {
                arg = m2[1].trim();
                formLabel = 'code.compile_command';
            }
        }
        if (arg === null)
            continue;
        if (arg.length === 0)
            continue;
        if (/^['"][^'"]*['"]$/.test(arg))
            continue;
        let tainted = false;
        if (reqExtractRe.test(arg))
            tainted = true;
        else {
            for (const v of taintedVars) {
                const re = new RegExp(`\\b${v}\\b`);
                if (re.test(arg)) {
                    tainted = true;
                    break;
                }
            }
        }
        if (!tainted)
            continue;
        findings.push({
            id: `code_injection-${file}-${i + 1}-py-interactive-interpreter`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'code_injection',
            cwe: 'CWE-94',
            severity: 'critical',
            level: 'error',
            message: `Code injection: ${formLabel}(...) called with a value derived from ` +
                'a Flask request extractor. The Python `code` module compiles and ' +
                'executes arbitrary source. Remove the call and validate input ' +
                'against a fixed allow-list instead.',
            file,
            line: i + 1,
            snippet: trimmed,
        });
    }
    return findings;
}
/**
 * Sprint 83 detector D — Rust eval-crate / dynamic-load sinks.
 * Rust has no language-level eval; the canonical sinks are:
 *   - `evalexpr::eval(...)` (and `_with_context|_boolean|_int|_float|_string|_tuple|_empty`)
 *   - `libloading::Library::new(...)` (dynamic library load)
 *   - `mlua::Lua::new().load(<src>).{exec,eval,call}(...)` / rlua equivalent
 * Fires when the argument traces back to an Actix-web extractor: a plain
 * `body: String|Bytes`, a `web::Query<T>` / `web::Path<T>` / `web::Form<T>` /
 * `web::Json<T>` / `HttpRequest` param, or `axum::body::Bytes`/`String` etc.
 */
export function findRustEvalCrateCodeInjectionFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    if (!/\b(?:evalexpr\s*::\s*eval|libloading\s*::\s*Library\s*::\s*new|\.\s*load\s*\([^)]*\)\s*\.\s*(?:exec|eval|call))/.test(code)) {
        return findings;
    }
    const lines = code.split('\n');
    // Discover per-function tainted params: scan `fn ...(params)` headers and
    // mark params with extractor types as tainted.
    const extractorTypeRe = /:\s*(?:String|Bytes|bytes::Bytes|axum::body::Bytes|web::Query\b|web::Path\b|web::Form\b|web::Json\b|HttpRequest\b|actix_web::HttpRequest\b)/;
    const fns = [];
    let cur = null;
    for (let i = 0; i < lines.length; i++) {
        const t = lines[i];
        if (/^\s*(?:pub\s+)?(?:async\s+)?fn\s+\w+\s*\(/.test(t)) {
            if (cur) {
                cur.end = i - 1;
                fns.push(cur);
            }
            cur = { start: i, end: lines.length - 1, tainted: new Set() };
            // collect param idents whose type matches extractor
            const headerJoined = (() => {
                let j = i;
                let s = '';
                while (j < lines.length && !/\{\s*$/.test(s)) {
                    s += lines[j];
                    if (/\{\s*$/.test(lines[j]))
                        break;
                    j++;
                    if (j - i > 12)
                        break;
                }
                return s;
            })();
            // params are between first '(' and matching ')'
            const open = headerJoined.indexOf('(');
            const close = headerJoined.lastIndexOf(')');
            if (open !== -1 && close > open) {
                const params = headerJoined.substring(open + 1, close);
                // Split by top-level commas
                let depth = 0;
                let buf = '';
                const parts = [];
                for (const ch of params) {
                    if (ch === '<' || ch === '(')
                        depth++;
                    else if (ch === '>' || ch === ')')
                        depth--;
                    if (ch === ',' && depth === 0) {
                        parts.push(buf);
                        buf = '';
                        continue;
                    }
                    buf += ch;
                }
                if (buf.trim().length > 0)
                    parts.push(buf);
                for (const p of parts) {
                    const pm = p.match(/(?:mut\s+)?(\w+)\s*:/);
                    if (!pm)
                        continue;
                    if (extractorTypeRe.test(p))
                        cur.tainted.add(pm[1]);
                }
            }
        }
    }
    if (cur)
        fns.push(cur);
    // Inside each function, scan assignments (let / let mut) to propagate
    // taint from existing tainted vars into new bindings.
    for (const fn of fns) {
        for (let pass = 0; pass < 3; pass++) {
            const before = fn.tainted.size;
            for (let i = fn.start; i <= fn.end; i++) {
                const t = lines[i].trim();
                const m = t.match(/^let\s+(?:mut\s+)?(\w+)\s*(?::\s*[^=]+)?=\s*(.+?);?$/);
                if (!m)
                    continue;
                const lhs = m[1];
                const rhs = m[2];
                if (fn.tainted.has(lhs))
                    continue;
                for (const v of fn.tainted) {
                    const re = new RegExp(`\\b${v}\\b`);
                    if (re.test(rhs)) {
                        fn.tainted.add(lhs);
                        break;
                    }
                }
            }
            if (fn.tainted.size === before)
                break;
        }
    }
    const evalExprRe = /\bevalexpr\s*::\s*eval(?:_with_context|_boolean|_int|_float|_string|_tuple|_empty)?\s*\(\s*([^)]+)\s*\)/;
    const libloadingRe = /\blibloading\s*::\s*Library\s*::\s*new\s*\(\s*([^)]+)\s*\)/;
    const luaLoadRe = /\.\s*load\s*\(\s*([^)]+)\s*\)\s*\.\s*(?:exec|eval|call)\b/;
    for (const fn of fns) {
        if (fn.tainted.size === 0)
            continue;
        for (let i = fn.start; i <= fn.end; i++) {
            const line = lines[i];
            const trimmed = line.trim();
            let arg = null;
            let formLabel = '';
            let m = trimmed.match(evalExprRe);
            if (m) {
                arg = m[1].trim();
                formLabel = 'evalexpr::eval';
            }
            if (!arg) {
                m = trimmed.match(libloadingRe);
                if (m) {
                    arg = m[1].trim();
                    formLabel = 'libloading::Library::new';
                }
            }
            if (!arg) {
                m = trimmed.match(luaLoadRe);
                if (m) {
                    arg = m[1].trim();
                    formLabel = 'mlua/rlua Lua::load().{exec|eval|call}';
                }
            }
            if (arg === null)
                continue;
            if (arg.length === 0)
                continue;
            // unwrap leading '&' borrow
            const unwrapped = arg.replace(/^&\s*/, '').trim();
            if (/^"[^"]*"$/.test(unwrapped))
                continue;
            let tainted = false;
            for (const v of fn.tainted) {
                const re = new RegExp(`\\b${v}\\b`);
                if (re.test(unwrapped)) {
                    tainted = true;
                    break;
                }
            }
            if (!tainted)
                continue;
            findings.push({
                id: `code_injection-${file}-${i + 1}-rust-eval-crate`,
                pass: 'language-sources',
                category: 'security',
                rule_id: 'code_injection',
                cwe: 'CWE-94',
                severity: 'critical',
                level: 'error',
                message: `Code injection: ${formLabel}(...) called with a value derived ` +
                    'from an HTTP request extractor (body / Query / Path / Form / ' +
                    'Json / HttpRequest). The expression / library / Lua chunk is ' +
                    'executed as code. Remove the dynamic-eval path or restrict ' +
                    'input to a fixed allow-list.',
                file,
                line: i + 1,
                snippet: trimmed,
            });
        }
    }
    return findings;
}
/**
 * Sprint 84 detector A (#189) — Go MongoDB driver nosql_injection.
 * The Go MongoDB driver call shape `coll.FindOne(ctx, bson.M{"k": <taint>})`
 * (and siblings: Find / InsertOne / InsertMany / UpdateOne / UpdateMany /
 * DeleteOne / DeleteMany / FindOneAndUpdate / FindOneAndDelete /
 * FindOneAndReplace / Aggregate) is not modeled by configured sinks (those
 * cover Node.js Mongo only). Fires when the filter argument (after `ctx`)
 * references a value transitively derived from `*http.Request` extractors
 * (URL.Query().Get / FormValue / PostFormValue / Header.Get / Cookie).
 */
export function findGoMongoNosqlInjectionFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    // Gate: require some hint of the mongo-driver / bson namespace usage.
    if (!/(\bbson\s*\.\s*[MDAE]\b|mongo-driver|\*\s*mongo\.Collection)/.test(code)) {
        return findings;
    }
    const lines = code.split('\n');
    const reqExtractRe = /\b\w+\s*\.\s*(?:FormValue|PostFormValue|URL\s*\.\s*Query\s*\(\s*\)\s*\.\s*Get|Header\s*\.\s*Get|Cookie)\s*\(/;
    const httpReqParamRe = /\*\s*http\.Request\b/;
    const opsAlt = '(?:FindOne|Find|InsertOne|InsertMany|UpdateOne|UpdateMany|DeleteOne|DeleteMany|FindOneAndUpdate|FindOneAndDelete|FindOneAndReplace|Aggregate)';
    // Match call-site head only; balanced parens for args are extracted below.
    const callHeadRe = new RegExp(`\\.\\s*(${opsAlt})\\s*\\(`);
    function extractBalanced(line, openIdx) {
        let depth = 0;
        for (let k = openIdx; k < line.length; k++) {
            const ch = line[k];
            if (ch === '(')
                depth++;
            else if (ch === ')') {
                depth--;
                if (depth === 0)
                    return line.substring(openIdx + 1, k);
            }
        }
        return null;
    }
    const funcs = [];
    let cur = null;
    for (let i = 0; i < lines.length; i++) {
        const t = lines[i].trim();
        if (/^func\b/.test(t)) {
            if (cur) {
                cur.end = i - 1;
                funcs.push(cur);
            }
            cur = { start: i, end: lines.length - 1 };
        }
    }
    if (cur)
        funcs.push(cur);
    for (const fn of funcs) {
        const header = lines[fn.start];
        if (!httpReqParamRe.test(header))
            continue;
        const taintedVars = new Set();
        for (let pass = 0; pass < 3; pass++) {
            const before = taintedVars.size;
            for (let i = fn.start; i <= fn.end; i++) {
                const trimmed = lines[i].trim();
                const assignMatch = trimmed.match(/^(\w+)\s*(?::=|=)\s*(.+?)(?:\s*\/\/.*)?$/);
                if (!assignMatch)
                    continue;
                const lhs = assignMatch[1];
                const rhs = assignMatch[2];
                if (taintedVars.has(lhs))
                    continue;
                if (reqExtractRe.test(rhs)) {
                    taintedVars.add(lhs);
                    continue;
                }
                for (const v of taintedVars) {
                    if (new RegExp(`\\b${v}\\b`).test(rhs)) {
                        taintedVars.add(lhs);
                        break;
                    }
                }
            }
            if (taintedVars.size === before)
                break;
        }
        if (taintedVars.size === 0)
            continue;
        for (let i = fn.start; i <= fn.end; i++) {
            const line = lines[i];
            const m = callHeadRe.exec(line);
            if (!m)
                continue;
            const op = m[1];
            const openIdx = m.index + m[0].length - 1;
            const args = extractBalanced(line, openIdx);
            if (args === null || args.length === 0)
                continue;
            let tainted = reqExtractRe.test(args);
            if (!tainted) {
                for (const v of taintedVars) {
                    if (new RegExp(`\\b${v}\\b`).test(args)) {
                        tainted = true;
                        break;
                    }
                }
            }
            if (!tainted)
                continue;
            findings.push({
                id: `nosql_injection-${file}-${i + 1}-go-mongo-${op.toLowerCase()}`,
                pass: 'language-sources',
                category: 'security',
                rule_id: 'nosql_injection',
                cwe: 'CWE-943',
                severity: 'critical',
                level: 'error',
                message: `NoSQL injection: Go MongoDB driver \`${op}(...)\` called with a ` +
                    'filter derived from *http.Request input. Untrusted values inside ' +
                    'a `bson.M` / `bson.D` filter can be operator objects (e.g. ' +
                    '`{"$ne": null}`) and bypass authentication/intent. Validate or ' +
                    'coerce the value to a primitive before building the filter.',
                file,
                line: i + 1,
                snippet: line.trim(),
            });
        }
    }
    return findings;
}
/**
 * Sprint 84 detector B (#189) — Java Mongo driver nosql_injection.
 * Mongo Java driver shape `users.find(eq("k", <taint>))` (and siblings)
 * is not modeled by configured sinks (those cover Node.js Mongo only).
 * Fires when the receiver call payload references a value transitively
 * derived from servlet request extractors (request.getParameter /
 * getHeader / getCookies / getReader / getQueryString / getPart).
 */
export function findJavaMongoNosqlInjectionFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    // Gate: require some hint of MongoCollection / Filters / Document use.
    if (!/(MongoCollection\b|com\.mongodb\b|\bFilters\b|\bnew\s+Document\s*\()/.test(code)) {
        return findings;
    }
    const lines = code.split('\n');
    const reqExtractRe = /\b\w+\s*\.\s*(?:getParameter|getParameterValues|getHeader|getHeaders|getCookies|getReader|getQueryString|getRequestURI|getInputStream|getPart|getParts)\s*\(/;
    const opsAlt = '(?:find|findOne|findOneAndUpdate|findOneAndDelete|findOneAndReplace|insertOne|insertMany|updateOne|updateMany|deleteOne|deleteMany|replaceOne|aggregate|countDocuments|distinct)';
    const callRe = new RegExp(`\\.\\s*(${opsAlt})\\s*\\(([\\s\\S]*?)\\)`);
    // Whole-file 3-pass taint propagation across simple `Type name = expr;`
    // and `name = expr;` assignments. Lightweight; suitable for the fixture
    // set without paying for full Java scope tracking.
    const taintedVars = new Set();
    for (let pass = 0; pass < 3; pass++) {
        const before = taintedVars.size;
        for (let i = 0; i < lines.length; i++) {
            const t = lines[i].trim();
            const a = t.match(/^(?:final\s+)?(?:[\w<>?,\[\]]+\s+)?(\w+)\s*=\s*(.+?);?$/);
            if (!a)
                continue;
            const lhs = a[1];
            const rhs = a[2];
            if (taintedVars.has(lhs))
                continue;
            if (reqExtractRe.test(rhs)) {
                taintedVars.add(lhs);
                continue;
            }
            for (const v of taintedVars) {
                if (new RegExp(`\\b${v}\\b`).test(rhs)) {
                    taintedVars.add(lhs);
                    break;
                }
            }
        }
        if (taintedVars.size === before)
            break;
    }
    if (taintedVars.size === 0)
        return findings;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const m = line.match(callRe);
        if (!m)
            continue;
        const op = m[1];
        const args = m[2];
        if (args.trim().length === 0)
            continue;
        let tainted = reqExtractRe.test(args);
        if (!tainted) {
            for (const v of taintedVars) {
                if (new RegExp(`\\b${v}\\b`).test(args)) {
                    tainted = true;
                    break;
                }
            }
        }
        if (!tainted)
            continue;
        findings.push({
            id: `nosql_injection-${file}-${i + 1}-java-mongo-${op.toLowerCase()}`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'nosql_injection',
            cwe: 'CWE-943',
            severity: 'critical',
            level: 'error',
            message: `NoSQL injection: Java Mongo driver \`${op}(...)\` called with a ` +
                'filter derived from servlet request input. Untrusted values can ' +
                'reach BSON operator positions and bypass intent. Validate the ' +
                'input type before constructing the filter (e.g. require String).',
            file,
            line: i + 1,
            snippet: line.trim(),
        });
    }
    return findings;
}
/**
 * Sprint 84 detector C (#189) — Python mongoengine `$where` JS-string injection.
 * The shape `User.objects(__raw__={'$where': "this.x == '" + n + "'"})`
 * (and aliases via `$where` key with string concat / f-string) bypasses
 * the configured nosql sinks. Fires when the `$where` value references
 * a value transitively derived from Flask/Django/FastAPI request input.
 */
export function findPythonMongoengineWhereNosqlInjectionFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    // Gate: require literal '$where' to appear in the file.
    if (!/['"]\$where['"]/.test(code))
        return findings;
    const lines = code.split('\n');
    const reqExtractRe = /\b(?:request\.(?:args|form|values|json|files|cookies|headers|data)\b|flask\.request\b)/;
    const taintedVars = new Set();
    for (let pass = 0; pass < 3; pass++) {
        const before = taintedVars.size;
        for (let i = 0; i < lines.length; i++) {
            const t = lines[i].trim();
            if (t.startsWith('#'))
                continue;
            const a = t.match(/^(\w+)\s*=\s*(.+?)$/);
            if (!a)
                continue;
            const lhs = a[1];
            const rhs = a[2];
            if (taintedVars.has(lhs))
                continue;
            if (reqExtractRe.test(rhs)) {
                taintedVars.add(lhs);
                continue;
            }
            for (const v of taintedVars) {
                if (new RegExp(`\\b${v}\\b`).test(rhs)) {
                    taintedVars.add(lhs);
                    break;
                }
            }
        }
        if (taintedVars.size === before)
            break;
    }
    const whereRe = /['"]\$where['"]\s*:\s*([^,}\n]+)/;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const m = line.match(whereRe);
        if (!m)
            continue;
        const valueExpr = m[1].trim();
        // Pure string literal (no concat, no f-string interp): safe.
        if (/^"[^"]*"$/.test(valueExpr) || /^'[^']*'$/.test(valueExpr))
            continue;
        let tainted = reqExtractRe.test(valueExpr);
        if (!tainted) {
            for (const v of taintedVars) {
                if (new RegExp(`\\b${v}\\b`).test(valueExpr)) {
                    tainted = true;
                    break;
                }
            }
        }
        if (!tainted)
            continue;
        findings.push({
            id: `nosql_injection-${file}-${i + 1}-py-mongoengine-where`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'nosql_injection',
            cwe: 'CWE-943',
            severity: 'critical',
            level: 'error',
            message: 'NoSQL injection: mongoengine `__raw__={"$where": ...}` payload ' +
                'derived from HTTP request input. The `$where` operator evaluates ' +
                'JavaScript on the server; tainted string concatenation lets an ' +
                'attacker inject arbitrary JS. Replace `$where` with field-based ' +
                'operators or validate the input.',
            file,
            line: i + 1,
            snippet: line.trim(),
        });
    }
    return findings;
}
/**
 * #221 (3.144.1) — host-allowlist sanitizer gate.
 *
 * Returns true when a line strictly BEFORE the sink line applies a
 * narrow host-allowlist check to a tainted variable that reaches the
 * sink. Two shapes are recognized (both deliberately narrow):
 *
 *   1. `<ALLOWLIST>.contains(<var>.getHost())` — Set/List membership
 *   2. `<var>.getHost().equals(literal)` /
 *      `<var>.getHost().equalsIgnoreCase(literal)`
 *
 * Per Sprint 85 design, scheme-only checks like
 * `url.startsWith("https://")` are NOT recognized — the host portion
 * remains attacker-controlled.
 */
function hasHostAllowlistBeforeSink(taintedVars, lines, sinkLineIdx) {
    for (let i = 0; i < sinkLineIdx; i++) {
        const t = lines[i];
        for (const v of taintedVars) {
            // Pattern 1: <ALLOWLIST>.contains(<var>.getHost())
            const containsRe = new RegExp(`\\.\\s*contains\\s*\\(\\s*${v}\\s*\\.\\s*getHost\\s*\\(\\s*\\)\\s*\\)`);
            if (containsRe.test(t))
                return true;
            // Pattern 2: <var>.getHost().equals(literal) / equalsIgnoreCase(literal)
            const equalsRe = new RegExp(`\\b${v}\\s*\\.\\s*getHost\\s*\\(\\s*\\)\\s*\\.\\s*equals(?:IgnoreCase)?\\s*\\(\\s*"[^"]+"\\s*\\)`);
            if (equalsRe.test(t))
                return true;
        }
    }
    return false;
}
/**
 * Sprint 85 detector (#189) — Java SSRF via `new URL(<tainted>)` →
 * `.openStream()` / `.openConnection()` / `.getContent()` receiver chains
 * that the configured `URL.openStream` / `URL.openConnection` sinks
 * recognize but the cross-statement flow construction misses (URL value
 * passes through an intermediate local variable). Also fires when the
 * tainted URL is gated only by a weak allowlist — a scheme-only check
 * such as `url.startsWith("https://")` is NOT a sanitizer because the
 * host is still attacker-controlled.
 */
export function findJavaUrlOpenStreamSsrfFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    // Gate: require URL construction + a fetch-style method call.
    if (!/\bnew\s+URL\s*\(/.test(code) &&
        !/\bURI\s*\.\s*create\s*\(/.test(code)) {
        return findings;
    }
    if (!/\.\s*(?:openStream|openConnection|getContent)\s*\(/.test(code)) {
        return findings;
    }
    const lines = code.split('\n');
    const reqExtractRe = /\b\w+\s*\.\s*(?:getParameter|getParameterValues|getHeader|getHeaders|getCookies|getReader|getQueryString|getRequestURI|getInputStream|getPart|getParts)\s*\(/;
    // Whole-file 3-pass taint propagation. Tracks straightforward
    // `Type name = expr;` / `name = expr;` assignments. Notably
    // includes the `new URL(<tainted>)` wrapper — substring match on
    // the rhs is sufficient because no built-in URL constructor erases
    // taint.
    const taintedVars = new Set();
    for (let pass = 0; pass < 3; pass++) {
        const before = taintedVars.size;
        for (let i = 0; i < lines.length; i++) {
            const t = lines[i].trim();
            const a = t.match(/^(?:final\s+)?(?:[\w<>?,\[\]]+\s+)?(\w+)\s*=\s*(.+?);?$/);
            if (!a)
                continue;
            const lhs = a[1];
            const rhs = a[2];
            if (taintedVars.has(lhs))
                continue;
            if (reqExtractRe.test(rhs)) {
                taintedVars.add(lhs);
                continue;
            }
            for (const v of taintedVars) {
                if (new RegExp(`\\b${v}\\b`).test(rhs)) {
                    taintedVars.add(lhs);
                    break;
                }
            }
        }
        if (taintedVars.size === before)
            break;
    }
    if (taintedVars.size === 0)
        return findings;
    const sinkRe = /\.\s*(openStream|openConnection|getContent)\s*\(/;
    const seen = new Set();
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const m = line.match(sinkRe);
        if (!m)
            continue;
        const op = m[1];
        const sinkIdx = line.indexOf(`.${op}`);
        if (sinkIdx < 0)
            continue;
        // Identify the receiver span: everything to the left of the `.op(`
        // call. The receiver may be a chained call (e.g.
        // `new URL(url).openStream()`) — treat the entire pre-call span as
        // the analysis target and ask whether any tainted var appears in it.
        const head = line.substring(0, sinkIdx + 1);
        let tainted = reqExtractRe.test(head);
        if (!tainted) {
            for (const v of taintedVars) {
                if (new RegExp(`\\b${v}\\b`).test(head)) {
                    tainted = true;
                    break;
                }
            }
        }
        if (!tainted)
            continue;
        // #221 (3.144.1) — host-allowlist sanitizer gate. Suppress the
        // finding when a narrow allowlist check on the tainted var's
        // `.getHost()` dominates the sink line.
        if (hasHostAllowlistBeforeSink(taintedVars, lines, i))
            continue;
        const key = `${i + 1}:${op}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        findings.push({
            id: `ssrf-${file}-${i + 1}-java-url-${op.toLowerCase()}`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'ssrf',
            cwe: 'CWE-918',
            severity: 'critical',
            level: 'error',
            message: `SSRF: Java \`URL.${op}()\` invoked on a URL derived from servlet ` +
                'request input. Even when an `if (url.startsWith("https://"))` ' +
                'guard is present, the host portion remains attacker-controlled — ' +
                'use a strict host allowlist (parse the URL, check `getHost()`) ' +
                'before issuing the request.',
            file,
            line: i + 1,
            snippet: line.trim(),
        });
    }
    return findings;
}
/**
 * Sprint 86 detector A (#189) — Python uncontrolled format-string.
 *
 * Two shapes:
 *   1. `<tainted> % args`                 — old-style percent formatting
 *   2. `<tainted>.format(args)`           — `str.format` API
 *
 * When the format string itself comes from HTTP request input, an
 * attacker can probe arbitrary attributes/items via `str.format`
 * (`{0.__class__.__init__.__globals__}`) or crash the process via
 * malformed `%` specifiers. CWE-134.
 */
export function findPythonTaintedFormatStringFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    // Gate: the file must use a Flask/Django/FastAPI request extractor.
    if (!/\b(?:request\.(?:args|form|values|json|files|cookies|headers|data)|flask\.request)\b/.test(code)) {
        return findings;
    }
    const lines = code.split('\n');
    const reqExtractRe = /\b(?:request\.(?:args|form|values|json|files|cookies|headers|data)\b|flask\.request\b)/;
    // 3-pass whole-file taint propagation across simple `name = expr`
    // assignments.
    const taintedVars = new Set();
    for (let pass = 0; pass < 3; pass++) {
        const before = taintedVars.size;
        for (let i = 0; i < lines.length; i++) {
            const t = lines[i].trim();
            if (t.startsWith('#'))
                continue;
            const a = t.match(/^(\w+)\s*=\s*(.+?)$/);
            if (!a)
                continue;
            const lhs = a[1];
            const rhs = a[2];
            if (taintedVars.has(lhs))
                continue;
            if (reqExtractRe.test(rhs)) {
                taintedVars.add(lhs);
                continue;
            }
            for (const v of taintedVars) {
                if (new RegExp(`\\b${v}\\b`).test(rhs)) {
                    taintedVars.add(lhs);
                    break;
                }
            }
        }
        if (taintedVars.size === before)
            break;
    }
    if (taintedVars.size === 0)
        return findings;
    // Percent format: `<name> % <rhs>` where `<name>` is tainted and not a
    // string literal. Avoid false-fire on `2 % x` etc. by gating on
    // taintedVar appearing as the LHS of `%`.
    const percentRe = /\b(\w+)\s*%\s*[\(\[\{"'\w]/;
    // str.format(...) or str.format_map({...}): `<name>.format(` /
    // `<name>.format_map(`. Both are the same receiver-taint risk shape;
    // format_map accepts a mapping instead of *args, but the attribute-
    // leak / DoS surface is identical. cognium-dev #264 (.format_map
    // extension, 3.181.0).
    const dotFormatRe = /\b(\w+)\s*\.\s*(?:format|format_map)\s*\(/;
    const seen = new Set();
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const t = line.trim();
        if (t.startsWith('#'))
            continue;
        // Percent format
        const pm = line.match(percentRe);
        if (pm && taintedVars.has(pm[1])) {
            // Avoid string literal LHS (already a literal would have been
            // assigned as a literal, but we double-check the var was tainted —
            // which the check above asserts).
            const key = `${i + 1}:percent`;
            if (!seen.has(key)) {
                seen.add(key);
                findings.push({
                    id: `format_string-${file}-${i + 1}-py-percent`,
                    pass: 'language-sources',
                    category: 'security',
                    rule_id: 'format_string',
                    cwe: 'CWE-134',
                    severity: 'high',
                    level: 'error',
                    message: 'Format-string injection: Python `<tainted> % args` uses an ' +
                        'HTTP-request-controlled format string. Malformed specifiers can ' +
                        'crash the handler (TypeError) and `%(name)s` access can reveal ' +
                        'arbitrary mapping keys. Use a literal format string and pass ' +
                        'untrusted values as arguments only.',
                    file,
                    line: i + 1,
                    snippet: line.trim(),
                });
            }
        }
        // str.format
        const dm = line.match(dotFormatRe);
        if (dm && taintedVars.has(dm[1])) {
            const key = `${i + 1}:dotformat`;
            if (!seen.has(key)) {
                seen.add(key);
                findings.push({
                    id: `format_string-${file}-${i + 1}-py-strformat`,
                    pass: 'language-sources',
                    category: 'security',
                    rule_id: 'format_string',
                    cwe: 'CWE-134',
                    severity: 'high',
                    level: 'error',
                    message: 'Format-string injection: Python `<tainted>.format(...)` lets ' +
                        'the attacker control the format template. Field-access shapes ' +
                        'such as `{0.__class__.__init__.__globals__}` can leak module ' +
                        'globals (e.g. secret keys). Use a literal template and pass ' +
                        'untrusted values as positional/keyword arguments only.',
                    file,
                    line: i + 1,
                    snippet: line.trim(),
                });
            }
        }
    }
    return findings;
}
/**
 * Sprint 86 detector B (#189) — JavaScript uncontrolled format-string
 * via Node `util.format(<tainted>, ...args)`. `util.format` honours
 * `%s`/`%d`/`%j`/`%O` specifiers; a tainted format string can fingerprint
 * argument types and is the documented sink for CWE-134 in Node.
 */
export function findJsUtilFormatFormatStringFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    if (!/\butil\s*\.\s*format\s*\(/.test(code))
        return findings;
    if (!/\breq\s*\.\s*(?:query|body|params|headers|cookies)\b/.test(code)) {
        return findings;
    }
    const lines = code.split('\n');
    const reqExtractRe = /\breq\s*\.\s*(?:query|body|params|headers|cookies)\b/;
    const taintedVars = new Set();
    for (let pass = 0; pass < 3; pass++) {
        const before = taintedVars.size;
        for (let i = 0; i < lines.length; i++) {
            const t = lines[i].trim();
            if (t.startsWith('//'))
                continue;
            const a = t.match(/^(?:const|let|var)\s+(\w+)\s*=\s*(.+?);?$/);
            if (!a)
                continue;
            const lhs = a[1];
            const rhs = a[2];
            if (taintedVars.has(lhs))
                continue;
            if (reqExtractRe.test(rhs)) {
                taintedVars.add(lhs);
                continue;
            }
            for (const v of taintedVars) {
                if (new RegExp(`\\b${v}\\b`).test(rhs)) {
                    taintedVars.add(lhs);
                    break;
                }
            }
        }
        if (taintedVars.size === before)
            break;
    }
    if (taintedVars.size === 0)
        return findings;
    // util.format(<firstArg>, ...) — check whether <firstArg> is tainted.
    const callRe = /\butil\s*\.\s*format\s*\(\s*([\w.]+)\s*[,)]/;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const m = line.match(callRe);
        if (!m)
            continue;
        const arg = m[1];
        // First token of dotted path is the var name.
        const root = arg.split('.')[0];
        if (!taintedVars.has(root) && !reqExtractRe.test(arg))
            continue;
        findings.push({
            id: `format_string-${file}-${i + 1}-js-util-format`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'format_string',
            cwe: 'CWE-134',
            severity: 'medium',
            level: 'error',
            message: 'Format-string injection: Node `util.format(<tainted>, ...)` uses ' +
                'an HTTP-request-controlled format string. The attacker can ' +
                'manipulate `%s`/`%j`/`%O` specifiers to alter the rendered ' +
                'output. Pass user input as a subsequent argument with a literal ' +
                'format string.',
            file,
            line: i + 1,
            snippet: line.trim(),
        });
    }
    return findings;
}
/**
 * Sprint 86 detector C (#189) — Python HTTP header CRLF injection via
 * Flask/Werkzeug `response.headers['X-Custom'] = <tainted concat>` or
 * `response.headers.add(...)` / `response.headers.set(...)`. CWE-113.
 */
export function findPythonHeaderCrlfInjectionFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    if (!/\b\w+\s*\.\s*headers\b/.test(code))
        return findings;
    if (!/\b(?:request\.(?:args|form|values|json|files|cookies|headers|data)|flask\.request)\b/.test(code)) {
        return findings;
    }
    const lines = code.split('\n');
    const reqExtractRe = /\b(?:request\.(?:args|form|values|json|files|cookies|headers|data)\b|flask\.request\b)/;
    const taintedVars = new Set();
    for (let pass = 0; pass < 3; pass++) {
        const before = taintedVars.size;
        for (let i = 0; i < lines.length; i++) {
            const t = lines[i].trim();
            if (t.startsWith('#'))
                continue;
            const a = t.match(/^(\w+)\s*=\s*(.+?)$/);
            if (!a)
                continue;
            const lhs = a[1];
            const rhs = a[2];
            if (taintedVars.has(lhs))
                continue;
            if (reqExtractRe.test(rhs)) {
                taintedVars.add(lhs);
                continue;
            }
            for (const v of taintedVars) {
                if (new RegExp(`\\b${v}\\b`).test(rhs)) {
                    taintedVars.add(lhs);
                    break;
                }
            }
        }
        if (taintedVars.size === before)
            break;
    }
    if (taintedVars.size === 0)
        return findings;
    // Patterns:
    //   resp.headers['X-Custom'] = <expr>
    //   resp.headers.add('X-Custom', <expr>)
    //   resp.headers.set('X-Custom', <expr>)
    //   resp.headers.update({'X-Custom': <expr>})
    const subscriptRe = /\b\w+\s*\.\s*headers\s*\[\s*['"][^'"]+['"]\s*\]\s*=\s*(.+)$/;
    const methodRe = /\b\w+\s*\.\s*headers\s*\.\s*(?:add|set|setdefault|append)\s*\(\s*['"][^'"]+['"]\s*,\s*(.+?)\)/;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const t = line.trim();
        if (t.startsWith('#'))
            continue;
        let expr = null;
        const sm = line.match(subscriptRe);
        if (sm)
            expr = sm[1];
        else {
            const mm = line.match(methodRe);
            if (mm)
                expr = mm[1];
        }
        if (!expr)
            continue;
        let tainted = reqExtractRe.test(expr);
        if (!tainted) {
            for (const v of taintedVars) {
                if (new RegExp(`\\b${v}\\b`).test(expr)) {
                    tainted = true;
                    break;
                }
            }
        }
        if (!tainted)
            continue;
        findings.push({
            id: `crlf-${file}-${i + 1}-py-headers`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'crlf',
            cwe: 'CWE-113',
            severity: 'medium',
            level: 'error',
            message: 'CRLF / header injection: Python Flask/Werkzeug ' +
                '`response.headers[...] = <tainted>` lets an attacker inject a ' +
                '`\\r\\n` sequence and forge additional headers or split the ' +
                'response body. Validate the value (reject control characters) or ' +
                'use a fixed allowlist.',
            file,
            line: i + 1,
            snippet: line.trim(),
        });
    }
    return findings;
}
/**
 * Sprint 87 detector A (#189) — JavaScript / TypeScript LDAP injection
 * via ldapjs / ldapts `client.search(base, { filter: <tainted>, ... })`.
 *
 * ldapjs and ldapts share the same call shape: `client.search(base, opts,
 * cb)` where `opts.filter` is the LDAP filter string. When an attacker
 * controls the filter content, they can break out of the intended filter
 * (e.g. `*)(uid=*` injection) to enumerate the directory. CWE-90.
 *
 * The detector tracks taint propagation from Express request extractors
 * (`req.query.X`, `req.body.X`, `req.params.X`, `req.headers.X`,
 * `req.cookies.X`) through both `let|const|var` assignments and
 * template-literal / `+`-concat construction of the filter string.
 */
export function findJsLdapInjectionFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    // Gate: must reference an ldapjs/ldapts-shaped `.search(...)` call AND
    // an Express-shaped request extractor.
    if (!/\.\s*search\s*\(/.test(code))
        return findings;
    if (!/\breq\s*\.\s*(?:query|body|params|headers|cookies)\b/.test(code)) {
        return findings;
    }
    // Soft library gate — only fire when ldapjs or ldapts is in the file.
    if (!/\b(?:ldapjs|ldapts|require\(['"]ldapjs['"]\)|from\s+['"]ldapts['"])\b/.test(code)) {
        return findings;
    }
    const lines = code.split('\n');
    const reqExtractRe = /\breq\s*\.\s*(?:query|body|params|headers|cookies)\b/;
    const taintedVars = new Set();
    // 3-pass whole-file taint propagation across `(const|let|var) x = expr`.
    for (let pass = 0; pass < 3; pass++) {
        const before = taintedVars.size;
        for (let i = 0; i < lines.length; i++) {
            const t = lines[i].trim();
            if (t.startsWith('//'))
                continue;
            const m = t.match(/^(?:const|let|var)\s+(\w+)(?:\s*:\s*[^=]+)?\s*=\s*(.+?);?$/);
            if (!m)
                continue;
            const lhs = m[1];
            const rhs = m[2];
            if (taintedVars.has(lhs))
                continue;
            if (reqExtractRe.test(rhs)) {
                taintedVars.add(lhs);
                continue;
            }
            for (const v of taintedVars) {
                if (new RegExp(`\\b${v}\\b`).test(rhs)) {
                    taintedVars.add(lhs);
                    break;
                }
            }
        }
        if (taintedVars.size === before)
            break;
    }
    if (taintedVars.size === 0)
        return findings;
    // Find lines containing `filter: <expr>` (object property) where the
    // expression resolves to a tainted symbol, plus the shorthand
    // `{ filter, ... }` / `{ ..., filter }` form (ES6 property shorthand
    // means `{ filter }` is equivalent to `{ filter: filter }`).
    const filterPropRe = /\bfilter\s*:\s*([^,}\n]+)/;
    const filterShorthandRe = /(?:^|[\{,])\s*filter\s*[,}]/;
    const seen = new Set();
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const fm = line.match(filterPropRe);
        let expr;
        if (fm) {
            expr = fm[1].trim();
        }
        else if (filterShorthandRe.test(line)) {
            // Shorthand: value is the local symbol named "filter".
            expr = 'filter';
        }
        else {
            continue;
        }
        // Tainted if any tainted var appears in the expression.
        let tainted = false;
        for (const v of taintedVars) {
            if (new RegExp(`\\b${v}\\b`).test(expr)) {
                tainted = true;
                break;
            }
        }
        if (!tainted)
            continue;
        if (seen.has(i + 1))
            continue;
        seen.add(i + 1);
        findings.push({
            id: `ldap_injection-${file}-${i + 1}-js-ldap-filter`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'ldap_injection',
            cwe: 'CWE-90',
            severity: 'critical',
            level: 'error',
            message: 'LDAP injection: ldapjs/ldapts `client.search(..., { filter: ' +
                '<tainted>, ... })` lets the attacker break out of the filter ' +
                'expression (e.g. `*)(uid=*`) and enumerate the directory. ' +
                'Escape the user input with a tight allowlist (`[A-Za-z0-9_-]+`) ' +
                'or use a structured filter builder.',
            file,
            line: i + 1,
            snippet: line.trim(),
        });
    }
    // cognium-dev #899: ldapjs also accepts the filter as the 2nd positional
    // argument (`client.search(base, '(mail=' + email + ')', cb)`), not only
    // as `opts.filter`. Flag when that argument is built from tainted data.
    // Base DN is often comma-separated; only match a quoted first argument.
    const positionalSearchRe = /\.\s*search\s*\(\s*(?:'[^']*'|"[^"]*")\s*,\s*([^,{]+)/;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const pm = line.match(positionalSearchRe);
        if (!pm)
            continue;
        const expr = pm[1].trim();
        if (expr.startsWith('{'))
            continue;
        let tainted = false;
        for (const v of taintedVars) {
            if (new RegExp(`\\b${v}\\b`).test(expr)) {
                tainted = true;
                break;
            }
        }
        if (!tainted)
            continue;
        const lineNo = i + 1;
        if (seen.has(lineNo))
            continue;
        seen.add(lineNo);
        findings.push({
            id: `ldap_injection-${file}-${lineNo}-js-ldap-positional-filter`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'ldap_injection',
            cwe: 'CWE-90',
            severity: 'critical',
            level: 'error',
            message: 'LDAP injection: ldapjs/ldapts `client.search(base, <tainted-filter>, ...)` ' +
                'lets the attacker break out of the filter expression. Escape user input ' +
                'or use a structured filter builder.',
            file,
            line: lineNo,
            snippet: line.trim(),
        });
    }
    return findings;
}
/**
 * cognium-dev #897 — ZIP local-file-header validation that fail-opens: after
 * rejecting an invalid PK\\x03\\x04 signature, returning a slice of the caller
 * buffer instead of throwing lets untrusted bytes through (CWE-20).
 */
export function findJsZipHeaderFailopenFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    const lines = code.split('\n');
    const hasPkLocalSig = lines.some((l) => {
        const t = l.trim();
        if (t.startsWith('//'))
            return false;
        return (/0x50/.test(t) &&
            /0x4[bB]/.test(t) &&
            /0x03/.test(t) &&
            /0x04/.test(t));
    });
    if (!hasPkLocalSig)
        return findings;
    const seen = new Set();
    for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (trimmed.startsWith('//'))
            continue;
        const failBranch = trimmed.match(/^if\s*\(\s*!(\w+)\s*\)\s*(.+)$/);
        if (!failBranch)
            continue;
        const tail = failBranch[2];
        if (/\bthrow\b/.test(tail))
            continue;
        if (!/\breturn\b/.test(tail))
            continue;
        if (!/\.(subarray|slice)\s*\(/.test(tail) &&
            !/Buffer\.from\s*\(/.test(tail)) {
            continue;
        }
        const lineNo = i + 1;
        if (seen.has(lineNo))
            continue;
        seen.add(lineNo);
        findings.push({
            id: `input_validation-${file}-${lineNo}-js-zip-header-failopen`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'input_validation',
            cwe: 'CWE-20',
            severity: 'high',
            level: 'error',
            message: 'Input validation fail-open: an invalid ZIP local header check still ' +
                'returns a slice of the caller-controlled buffer. On parse failure, ' +
                'throw or return empty — do not pass through untrusted bytes.',
            file,
            line: lineNo,
            snippet: trimmed.substring(0, 120),
        });
    }
    return findings;
}
/**
 * Sprint 87 detector B (#189) — Go LDAP injection via go-ldap/ldap.v3
 * `ldap.NewSearchRequest(base, scope, deref, sizeLimit, timeLimit,
 * typesOnly, <tainted-filter>, attributes, controls)`.
 *
 * The 7th positional argument is the LDAP filter. The detector tracks
 * tainted strings derived from `r.URL.Query().Get(...)` / `r.Form.Get`
 * / `r.PostForm.Get` / `r.FormValue` / `r.PostFormValue` through
 * `:=`/`=` assignments and `fmt.Sprintf` calls, then fires when the
 * filter slot resolves to a tainted symbol. CWE-90.
 */
export function findGoLdapInjectionFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    if (!/\bldap\s*\.\s*NewSearchRequest\s*\(/.test(code))
        return findings;
    if (!/\br\s*\.\s*(?:URL\s*\.\s*Query\s*\(\s*\)|Form|PostForm|FormValue|PostFormValue|Header)/.test(code)) {
        return findings;
    }
    const lines = code.split('\n');
    const reqExtractRe = /\br\s*\.\s*(?:URL\s*\.\s*Query\s*\(\s*\)\s*\.\s*Get|Form\s*\.\s*Get|PostForm\s*\.\s*Get|FormValue|PostFormValue|Header\s*\.\s*Get)\s*\(/;
    const taintedVars = new Set();
    for (let pass = 0; pass < 3; pass++) {
        const before = taintedVars.size;
        for (let i = 0; i < lines.length; i++) {
            const t = lines[i].trim();
            if (t.startsWith('//'))
                continue;
            // `name := expr` or `name = expr`
            const m = t.match(/^(\w+)\s*(?::=|=)\s*(.+?)$/);
            if (!m)
                continue;
            const lhs = m[1];
            const rhs = m[2];
            if (taintedVars.has(lhs))
                continue;
            if (reqExtractRe.test(rhs)) {
                taintedVars.add(lhs);
                continue;
            }
            for (const v of taintedVars) {
                if (new RegExp(`\\b${v}\\b`).test(rhs)) {
                    taintedVars.add(lhs);
                    break;
                }
            }
        }
        if (taintedVars.size === before)
            break;
    }
    if (taintedVars.size === 0)
        return findings;
    // Multiline-tolerant scan: NewSearchRequest call may span several
    // lines. Find each opener and collect its full argument span.
    const seen = new Set();
    for (let i = 0; i < lines.length; i++) {
        const openIdx = lines[i].indexOf('NewSearchRequest(');
        if (openIdx === -1)
            continue;
        // Aggregate text from `i` until we balance the parens.
        let depth = 0;
        let buf = '';
        let endLine = i;
        let started = false;
        for (let j = i; j < Math.min(i + 25, lines.length); j++) {
            for (const ch of lines[j]) {
                if (ch === '(') {
                    depth++;
                    started = true;
                }
                else if (ch === ')') {
                    depth--;
                }
                buf += ch;
                if (started && depth === 0) {
                    endLine = j;
                    break;
                }
            }
            if (started && depth === 0)
                break;
            buf += '\n';
        }
        // buf now contains "NewSearchRequest(...)". Strip prefix.
        const argsStart = buf.indexOf('(');
        if (argsStart === -1)
            continue;
        const args = buf.substring(argsStart + 1, buf.length - 1);
        // Top-level split on commas (string-literal aware).
        const parts = [];
        {
            let d = 0;
            let b = '';
            let inStr = null;
            for (let k = 0; k < args.length; k++) {
                const ch = args[k];
                if (inStr) {
                    if (ch === '\\') {
                        b += ch + (args[k + 1] ?? '');
                        k++;
                        continue;
                    }
                    if (ch === inStr)
                        inStr = null;
                    b += ch;
                    continue;
                }
                if (ch === '"' || ch === '`') {
                    inStr = ch;
                    b += ch;
                    continue;
                }
                if (ch === '(' || ch === '[' || ch === '{')
                    d++;
                else if (ch === ')' || ch === ']' || ch === '}')
                    d--;
                if (ch === ',' && d === 0) {
                    parts.push(b);
                    b = '';
                    continue;
                }
                b += ch;
            }
            if (b.trim().length > 0)
                parts.push(b);
        }
        if (parts.length < 7)
            continue;
        const filterExpr = parts[6].trim();
        let tainted = false;
        for (const v of taintedVars) {
            if (new RegExp(`\\b${v}\\b`).test(filterExpr)) {
                tainted = true;
                break;
            }
        }
        if (!tainted)
            continue;
        if (seen.has(i + 1))
            continue;
        seen.add(i + 1);
        findings.push({
            id: `ldap_injection-${file}-${i + 1}-go-newsearchrequest`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'ldap_injection',
            cwe: 'CWE-90',
            severity: 'critical',
            level: 'error',
            message: 'LDAP injection: go-ldap `ldap.NewSearchRequest(..., <tainted ' +
                'filter>, ...)` lets the attacker break out of the filter ' +
                'expression and enumerate the directory. Escape the user input ' +
                'with `ldap.EscapeFilter(...)` or use a structured filter ' +
                'builder.',
            file,
            line: i + 1,
            snippet: (lines[i] + (endLine > i ? ' …' : '')).trim(),
        });
    }
    return findings;
}
/**
 * Sprint 87 detector C (#189) — Rust LDAP injection via ldap3
 * `LdapConn::search(base, scope, &<tainted-filter>, attrs)` (and the
 * async `Ldap::search(...)` mirror).
 *
 * The 3rd positional argument is the LDAP filter. Tainted strings come
 * from actix-web `web::Query<HashMap<String, String>>` / `web::Path` /
 * `web::Form` / `web::Json` parameter types (extractor handlers) and
 * propagate through `let` bindings and `format!(...)` macros. CWE-90.
 */
export function findRustLdapInjectionFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    if (!/\.\s*search\s*\(/.test(code))
        return findings;
    if (!/\b(?:ldap3|LdapConn|Ldap)\b/.test(code))
        return findings;
    const lines = code.split('\n');
    const extractorTypeRe = /:\s*(?:String|Bytes|bytes::Bytes|axum::body::Bytes|web::Query\b|web::Path\b|web::Form\b|web::Json\b|HttpRequest\b|actix_web::HttpRequest\b)/;
    const fns = [];
    let cur = null;
    for (let i = 0; i < lines.length; i++) {
        const t = lines[i];
        if (/^\s*(?:pub\s+)?(?:async\s+)?fn\s+\w+\s*\(/.test(t)) {
            if (cur) {
                cur.end = i - 1;
                fns.push(cur);
            }
            cur = { start: i, end: lines.length - 1, tainted: new Set() };
            // Assemble multi-line header.
            let headerJoined = '';
            for (let j = i; j < Math.min(i + 12, lines.length); j++) {
                headerJoined += lines[j];
                if (/\{\s*$/.test(lines[j]))
                    break;
            }
            const open = headerJoined.indexOf('(');
            const close = headerJoined.lastIndexOf(')');
            if (open !== -1 && close > open) {
                const params = headerJoined.substring(open + 1, close);
                let depth = 0;
                let buf = '';
                const parts = [];
                for (const ch of params) {
                    if (ch === '<' || ch === '(')
                        depth++;
                    else if (ch === '>' || ch === ')')
                        depth--;
                    if (ch === ',' && depth === 0) {
                        parts.push(buf);
                        buf = '';
                        continue;
                    }
                    buf += ch;
                }
                if (buf.trim().length > 0)
                    parts.push(buf);
                for (const p of parts) {
                    const pm = p.match(/(?:mut\s+)?(\w+)\s*:/);
                    if (!pm)
                        continue;
                    if (extractorTypeRe.test(p))
                        cur.tainted.add(pm[1]);
                }
            }
        }
    }
    if (cur)
        fns.push(cur);
    // Propagate taint through `let` bindings.
    for (const fn of fns) {
        for (let pass = 0; pass < 3; pass++) {
            const before = fn.tainted.size;
            for (let i = fn.start; i <= fn.end; i++) {
                const t = lines[i].trim();
                const m = t.match(/^let\s+(?:mut\s+)?(\w+)\s*(?::\s*[^=]+)?=\s*(.+?);?$/);
                if (!m)
                    continue;
                const lhs = m[1];
                const rhs = m[2];
                if (fn.tainted.has(lhs))
                    continue;
                for (const v of fn.tainted) {
                    if (new RegExp(`\\b${v}\\b`).test(rhs)) {
                        fn.tainted.add(lhs);
                        break;
                    }
                }
            }
            if (fn.tainted.size === before)
                break;
        }
    }
    // Multiline-tolerant `.search(` call walker.
    const seen = new Set();
    for (const fn of fns) {
        if (fn.tainted.size === 0)
            continue;
        for (let i = fn.start; i <= fn.end; i++) {
            const searchIdx = lines[i].indexOf('.search(');
            if (searchIdx === -1)
                continue;
            // Assemble args span.
            let depth = 0;
            let buf = '';
            let started = false;
            for (let j = i; j < Math.min(i + 15, lines.length); j++) {
                const startCol = j === i ? searchIdx : 0;
                for (let k = startCol; k < lines[j].length; k++) {
                    const ch = lines[j][k];
                    if (ch === '(') {
                        depth++;
                        started = true;
                    }
                    else if (ch === ')') {
                        depth--;
                    }
                    buf += ch;
                    if (started && depth === 0)
                        break;
                }
                if (started && depth === 0)
                    break;
                buf += '\n';
            }
            const argsStart = buf.indexOf('(');
            if (argsStart === -1)
                continue;
            const args = buf.substring(argsStart + 1, buf.length - 1);
            // String-literal aware top-level comma split.
            const parts = [];
            {
                let d = 0;
                let b = '';
                let inStr = null;
                for (let k = 0; k < args.length; k++) {
                    const ch = args[k];
                    if (inStr) {
                        if (ch === '\\') {
                            b += ch + (args[k + 1] ?? '');
                            k++;
                            continue;
                        }
                        if (ch === inStr)
                            inStr = null;
                        b += ch;
                        continue;
                    }
                    if (ch === '"') {
                        inStr = ch;
                        b += ch;
                        continue;
                    }
                    if (ch === '(' || ch === '[' || ch === '{')
                        d++;
                    else if (ch === ')' || ch === ']' || ch === '}')
                        d--;
                    if (ch === ',' && d === 0) {
                        parts.push(b);
                        b = '';
                        continue;
                    }
                    b += ch;
                }
                if (b.trim().length > 0)
                    parts.push(b);
            }
            // ldap3 search signature: search(base, scope, filter, attrs)
            if (parts.length < 3)
                continue;
            const filterExpr = parts[2].trim();
            let tainted = false;
            for (const v of fn.tainted) {
                if (new RegExp(`\\b${v}\\b`).test(filterExpr)) {
                    tainted = true;
                    break;
                }
            }
            if (!tainted)
                continue;
            if (seen.has(i + 1))
                continue;
            seen.add(i + 1);
            findings.push({
                id: `ldap_injection-${file}-${i + 1}-rust-ldap3-search`,
                pass: 'language-sources',
                category: 'security',
                rule_id: 'ldap_injection',
                cwe: 'CWE-90',
                severity: 'critical',
                level: 'error',
                message: 'LDAP injection: ldap3 `LdapConn::search(..., &<tainted ' +
                    'filter>, ...)` lets the attacker break out of the filter ' +
                    'expression and enumerate the directory. Escape the user input ' +
                    'or use a structured filter builder.',
                file,
                line: i + 1,
                snippet: lines[i].trim(),
            });
        }
    }
    return findings;
}
/** Identifier mention with word boundaries; avoids dynamic `RegExp` (regex-lint). */
function exprMentionsIdent(expr, ident) {
    if (!ident)
        return false;
    let from = 0;
    for (;;) {
        const idx = expr.indexOf(ident, from);
        if (idx === -1)
            return false;
        const before = idx > 0 ? expr.charAt(idx - 1) : ' ';
        const after = expr.charAt(idx + ident.length);
        if (!/[A-Za-z0-9_]/.test(before) && !/[A-Za-z0-9_]/.test(after))
            return true;
        from = idx + 1;
    }
}
/**
 * flow-quartet tier-1 rust `format_string` (#1245): `HttpResponse::Ok().body(format!(...))`
 * with actix `web::Query` / path data in the macro arguments. Gates classify this as
 * CWE-134 (`format_string`), not only CWE-79 xss on `.body(...)`.
 */
export function findRustActixBodyFormatFormatStringSinks(code) {
    const sinks = [];
    if (typeof code !== 'string' || code.length === 0)
        return sinks;
    if (!/HttpResponse::\w+\(\)\s*\.\s*body\s*\(\s*format!\s*\(/.test(code)) {
        return sinks;
    }
    const lines = code.split('\n');
    const extractorTypeRe = /:\s*(?:String|Bytes|bytes::Bytes|axum::body::Bytes|web::Query\b|web::Path\b|web::Form\b|web::Json\b|HttpRequest\b|actix_web::HttpRequest\b)/;
    const httpGetRe = /\.get\s*\(\s*"[^"]+"\s*\)/;
    const fns = [];
    let cur = null;
    for (let i = 0; i < lines.length; i++) {
        const t = lines[i];
        if (/^\s*(?:pub\s+)?(?:async\s+)?fn\s+\w+\s*\(/.test(t)) {
            if (cur) {
                cur.end = i - 1;
                fns.push(cur);
            }
            cur = { start: i, end: lines.length - 1, tainted: new Set() };
            let headerJoined = '';
            for (let j = i; j < Math.min(i + 12, lines.length); j++) {
                headerJoined += lines[j];
                if (/\{\s*$/.test(lines[j]))
                    break;
            }
            const open = headerJoined.indexOf('(');
            const close = headerJoined.lastIndexOf(')');
            if (open !== -1 && close > open) {
                const params = headerJoined.substring(open + 1, close);
                let depth = 0;
                let buf = '';
                const parts = [];
                for (const ch of params) {
                    if (ch === '<' || ch === '(')
                        depth++;
                    else if (ch === '>' || ch === ')')
                        depth--;
                    if (ch === ',' && depth === 0) {
                        parts.push(buf);
                        buf = '';
                        continue;
                    }
                    buf += ch;
                }
                if (buf.trim().length > 0)
                    parts.push(buf);
                for (const p of parts) {
                    const pm = p.match(/(?:mut\s+)?(\w+)\s*:/);
                    if (!pm)
                        continue;
                    if (extractorTypeRe.test(p))
                        cur.tainted.add(pm[1]);
                }
            }
        }
    }
    if (cur)
        fns.push(cur);
    const bodyFormatRe = /HttpResponse::\w+\(\)\s*\.\s*body\s*\(\s*format!\s*\(\s*([^)]+)\)\s*\)/;
    const splitFormatArgs = (argSpan) => {
        const parts = [];
        let d = 0;
        let b = '';
        let inStr = null;
        for (let k = 0; k < argSpan.length; k++) {
            const ch = argSpan[k];
            if (inStr) {
                if (ch === '\\') {
                    b += ch + (argSpan[k + 1] ?? '');
                    k++;
                    continue;
                }
                if (ch === inStr)
                    inStr = null;
                b += ch;
                continue;
            }
            if (ch === '"') {
                inStr = ch;
                b += ch;
                continue;
            }
            if (ch === '(' || ch === '[' || ch === '{')
                d++;
            else if (ch === ')' || ch === ']' || ch === '}')
                d--;
            if (ch === ',' && d === 0) {
                parts.push(b);
                b = '';
                continue;
            }
            b += ch;
        }
        if (b.trim().length > 0)
            parts.push(b);
        return parts;
    };
    for (const fn of fns) {
        for (let pass = 0; pass < 3; pass++) {
            const before = fn.tainted.size;
            for (let i = fn.start; i <= fn.end; i++) {
                const t = lines[i].trim();
                const letM = t.match(/^let\s+(?:mut\s+)?(\w+)\s*(?::\s*[^=]+)?=\s*(.+?);?$/);
                if (letM) {
                    const lhs = letM[1];
                    const rhs = letM[2];
                    if (!fn.tainted.has(lhs)) {
                        if (httpGetRe.test(rhs))
                            fn.tainted.add(lhs);
                        else {
                            for (const v of fn.tainted) {
                                if (exprMentionsIdent(rhs, v)) {
                                    fn.tainted.add(lhs);
                                    break;
                                }
                            }
                        }
                    }
                }
            }
            if (fn.tainted.size === before)
                break;
        }
        if (fn.tainted.size === 0)
            continue;
        for (let i = fn.start; i <= fn.end; i++) {
            const line = lines[i];
            const m = bodyFormatRe.exec(line);
            if (!m)
                continue;
            const argParts = splitFormatArgs(m[1]);
            if (argParts.length < 2)
                continue;
            let hit = false;
            for (let p = 1; p < argParts.length; p++) {
                for (const v of fn.tainted) {
                    if (exprMentionsIdent(argParts[p], v)) {
                        hit = true;
                        break;
                    }
                }
                if (hit)
                    break;
            }
            if (!hit)
                continue;
            if (!sinks.some((s) => s.sinkLine === i + 1)) {
                sinks.push({ sinkLine: i + 1 });
            }
        }
    }
    return sinks;
}
/**
 * Sprint 87 detector D (#189) — Rust log injection via the `log` crate
 * macros (`info!`, `warn!`, `error!`, `debug!`, `trace!`) where a
 * tainted value is interpolated into the format args.
 *
 * Unsanitized CRLF in log lines can split log entries, forge
 * authentication events, or escape into log-aggregation pipelines that
 * parse newlines as record boundaries. CWE-117.
 */
export function findRustLogInjectionFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    if (!/\b(?:info|warn|error|debug|trace)\s*!\s*\(/.test(code))
        return findings;
    if (!/\b(?:log|tracing)\b/.test(code))
        return findings;
    const lines = code.split('\n');
    const extractorTypeRe = /:\s*(?:String|Bytes|bytes::Bytes|axum::body::Bytes|web::Query\b|web::Path\b|web::Form\b|web::Json\b|HttpRequest\b|actix_web::HttpRequest\b)/;
    const fns = [];
    let cur = null;
    for (let i = 0; i < lines.length; i++) {
        const t = lines[i];
        if (/^\s*(?:pub\s+)?(?:async\s+)?fn\s+\w+\s*\(/.test(t)) {
            if (cur) {
                cur.end = i - 1;
                fns.push(cur);
            }
            cur = { start: i, end: lines.length - 1, tainted: new Set() };
            let headerJoined = '';
            for (let j = i; j < Math.min(i + 12, lines.length); j++) {
                headerJoined += lines[j];
                if (/\{\s*$/.test(lines[j]))
                    break;
            }
            const open = headerJoined.indexOf('(');
            const close = headerJoined.lastIndexOf(')');
            if (open !== -1 && close > open) {
                const params = headerJoined.substring(open + 1, close);
                let depth = 0;
                let buf = '';
                const parts = [];
                for (const ch of params) {
                    if (ch === '<' || ch === '(')
                        depth++;
                    else if (ch === '>' || ch === ')')
                        depth--;
                    if (ch === ',' && depth === 0) {
                        parts.push(buf);
                        buf = '';
                        continue;
                    }
                    buf += ch;
                }
                if (buf.trim().length > 0)
                    parts.push(buf);
                for (const p of parts) {
                    const pm = p.match(/(?:mut\s+)?(\w+)\s*:/);
                    if (!pm)
                        continue;
                    if (extractorTypeRe.test(p))
                        cur.tainted.add(pm[1]);
                }
            }
        }
    }
    if (cur)
        fns.push(cur);
    for (const fn of fns) {
        for (let pass = 0; pass < 3; pass++) {
            const before = fn.tainted.size;
            for (let i = fn.start; i <= fn.end; i++) {
                const t = lines[i].trim();
                const m = t.match(/^let\s+(?:mut\s+)?(\w+)\s*(?::\s*[^=]+)?=\s*(.+?);?$/);
                if (!m)
                    continue;
                const lhs = m[1];
                const rhs = m[2];
                if (fn.tainted.has(lhs))
                    continue;
                for (const v of fn.tainted) {
                    if (new RegExp(`\\b${v}\\b`).test(rhs)) {
                        fn.tainted.add(lhs);
                        break;
                    }
                }
            }
            if (fn.tainted.size === before)
                break;
        }
    }
    const macroRe = /\b(info|warn|error|debug|trace)\s*!\s*\(\s*([^;]+?)\)\s*;?\s*$/;
    const seen = new Set();
    for (const fn of fns) {
        if (fn.tainted.size === 0)
            continue;
        for (let i = fn.start; i <= fn.end; i++) {
            const line = lines[i];
            const m = line.match(macroRe);
            if (!m)
                continue;
            const macroName = m[1];
            const argSpan = m[2];
            // Split on top-level commas to separate the fmt-string from args.
            const parts = [];
            {
                let d = 0;
                let b = '';
                let inStr = null;
                for (let k = 0; k < argSpan.length; k++) {
                    const ch = argSpan[k];
                    if (inStr) {
                        if (ch === '\\') {
                            b += ch + (argSpan[k + 1] ?? '');
                            k++;
                            continue;
                        }
                        if (ch === inStr)
                            inStr = null;
                        b += ch;
                        continue;
                    }
                    if (ch === '"') {
                        inStr = ch;
                        b += ch;
                        continue;
                    }
                    if (ch === '(' || ch === '[' || ch === '{')
                        d++;
                    else if (ch === ')' || ch === ']' || ch === '}')
                        d--;
                    if (ch === ',' && d === 0) {
                        parts.push(b);
                        b = '';
                        continue;
                    }
                    b += ch;
                }
                if (b.trim().length > 0)
                    parts.push(b);
            }
            if (parts.length < 2)
                continue;
            // Any of the format args (parts[1..]) being tainted = fire.
            let tainted = false;
            for (let p = 1; p < parts.length; p++) {
                for (const v of fn.tainted) {
                    if (new RegExp(`\\b${v}\\b`).test(parts[p])) {
                        tainted = true;
                        break;
                    }
                }
                if (tainted)
                    break;
            }
            if (!tainted)
                continue;
            const key = `${i + 1}:${macroName}`;
            if (seen.has(key))
                continue;
            seen.add(key);
            findings.push({
                id: `log_injection-${file}-${i + 1}-rust-${macroName}`,
                pass: 'language-sources',
                category: 'security',
                rule_id: 'log_injection',
                cwe: 'CWE-117',
                severity: 'medium',
                level: 'warning',
                message: `Log injection: Rust \`${macroName}!(...)\` interpolates a ` +
                    'tainted value into the log line. Unsanitized CRLF lets an ' +
                    'attacker forge log entries or split records. Strip control ' +
                    'characters or use a structured logging API.',
                file,
                line: i + 1,
                snippet: line.trim(),
            });
        }
    }
    return findings;
}
/**
 * Sprint 89 detector A (#189) — Go insecure deserialization via
 * `encoding/gob` `gob.NewDecoder(<req-body>).Decode(&v)`.
 *
 * The `gob` package will reconstruct arbitrary Go values, and any
 * registered concrete type can be instantiated by the attacker through
 * `gob.Register(...)` side effects. Decoding directly from
 * `r.Body` (`*http.Request`) without authenticated framing is unsafe.
 * CWE-502.
 */
export function findGoGobDeserializationFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    if (!/\bgob\s*\.\s*NewDecoder\s*\(/.test(code))
        return findings;
    if (!/\*http\.Request\b/.test(code) && !/\bhttp\.HandlerFunc\b/.test(code)) {
        return findings;
    }
    const lines = code.split('\n');
    // Track variables holding a *gob.Decoder constructed from req body.
    const decoderFromBody = new Set();
    const newDecoderAssignRe = /^(\w+)\s*(?::=|=)\s*gob\s*\.\s*NewDecoder\s*\(\s*([^)]+)\)/;
    for (const raw of lines) {
        const t = raw.trim();
        if (t.startsWith('//'))
            continue;
        const m = t.match(newDecoderAssignRe);
        if (!m)
            continue;
        const lhs = m[1];
        const arg = m[2];
        if (/\b\w+\s*\.\s*Body\b/.test(arg)) {
            decoderFromBody.add(lhs);
        }
    }
    const seen = new Set();
    if (decoderFromBody.size > 0) {
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (line.trim().startsWith('//'))
                continue;
            const m = line.match(/\b(\w+)\s*\.\s*Decode\s*\(/);
            if (!m)
                continue;
            if (!decoderFromBody.has(m[1]))
                continue;
            if (seen.has(i + 1))
                continue;
            seen.add(i + 1);
            findings.push({
                id: `insecure_deserialization-${file}-${i + 1}-go-gob`,
                pass: 'language-sources',
                category: 'security',
                rule_id: 'insecure_deserialization',
                cwe: 'CWE-502',
                severity: 'critical',
                level: 'error',
                message: 'Insecure deserialization: `gob.NewDecoder(req.Body).Decode(...)` ' +
                    'reconstructs arbitrary registered Go types from attacker-controlled ' +
                    'bytes. Use an authenticated framing (signed/MAC payloads), avoid ' +
                    'decoding interface{} values, or switch to a schema-bound format ' +
                    '(JSON with explicit types, Protocol Buffers).',
                file,
                line: i + 1,
                snippet: line.trim(),
            });
        }
    }
    // Inline form — `gob.NewDecoder(req.Body).Decode(&v)`.
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.trim().startsWith('//'))
            continue;
        if (!/\bgob\s*\.\s*NewDecoder\s*\(\s*\w+\s*\.\s*Body\s*\)\s*\.\s*Decode\s*\(/.test(line)) {
            continue;
        }
        if (seen.has(i + 1))
            continue;
        seen.add(i + 1);
        findings.push({
            id: `insecure_deserialization-${file}-${i + 1}-go-gob-inline`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'insecure_deserialization',
            cwe: 'CWE-502',
            severity: 'critical',
            level: 'error',
            message: 'Insecure deserialization: `gob.NewDecoder(req.Body).Decode(...)` ' +
                'reconstructs arbitrary registered Go types from attacker-controlled ' +
                'bytes. Use an authenticated framing (signed/MAC payloads), avoid ' +
                'decoding interface{} values, or switch to a schema-bound format ' +
                '(JSON with explicit types, Protocol Buffers).',
            file,
            line: i + 1,
            snippet: line.trim(),
        });
    }
    return findings;
}
/**
 * Blank the contents of JS/TS string and template literals and comments,
 * keeping newlines and every offset, so a line scanner does not match code
 * that only appears as text (a message describing `JSON.parse(req.body)`).
 */
function maskJsLiteralsAndComments(code) {
    const out = code.split('');
    let i = 0;
    const blank = (from, to) => {
        for (let k = from; k < to; k++)
            if (out[k] !== '\n')
                out[k] = ' ';
    };
    while (i < code.length) {
        const c = code[i];
        const n = code[i + 1];
        if (c === '/' && n === '/') {
            let j = i;
            while (j < code.length && code[j] !== '\n')
                j++;
            blank(i, j);
            i = j;
        }
        else if (c === '/' && n === '*') {
            const end = code.indexOf('*/', i + 2);
            const j = end < 0 ? code.length : end + 2;
            blank(i, j);
            i = j;
        }
        else if (c === '"' || c === "'" || c === '`') {
            let j = i + 1;
            while (j < code.length && code[j] !== c) {
                if (code[j] === '\\')
                    j++;
                else if (c !== '`' && code[j] === '\n')
                    break;
                j++;
            }
            blank(i + 1, Math.min(j, code.length));
            i = j + 1;
        }
        else {
            i++;
        }
    }
    return out.join('');
}
/**
 * True when the call spanning `[start, end)` of masked line `i` is a whole
 * expression statement whose value is dropped: a statement starts right
 * before it (start of code, or after `;`, `{` or `}`) and `;` follows it.
 * Anything else (assignment, argument, `return`, chained access, a call
 * the line regex cut short at an inner `)`) is not treated as discarded.
 */
function isDiscardedJsCallStatement(codeLines, i, start, end) {
    if (!codeLines[i].slice(end).trimStart().startsWith(';'))
        return false;
    let before = codeLines[i].slice(0, start).trimEnd();
    for (let k = i - 1; before === '' && k >= 0; k--) {
        before = codeLines[k].trimEnd();
    }
    return before === '' || /[;{}]$/.test(before);
}
/**
 * Sprint 89 detector B (#189) — JS insecure deserialization via
 * `JSON.parse(req.body)`.
 *
 * Express applications that register `express.text(...)` or
 * `bodyParser.raw(...)` middleware leave `req.body` as an
 * attacker-controlled string. Passing it through `JSON.parse(...)`
 * exposes prototype-pollution paths if the parsed object is then
 * merged into trusted state or used as a property bag. CWE-502 /
 * CWE-1321 (prototype-pollution adjacent).
 *
 * Conservative gate: only fire on `JSON.parse(<expr>)` where
 * `<expr>` resolves to `req.body` (the only express extractor that
 * is genuinely a raw string when text/raw bodyparsing is used).
 */
export function findJsJsonParseBodyFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    if (!/\bJSON\s*\.\s*parse\s*\(/.test(code))
        return findings;
    if (!/\breq\s*\.\s*body\b/.test(code))
        return findings;
    const lines = code.split('\n');
    const reqBodyRe = /\breq\s*\.\s*body\b/;
    const taintedVars = new Set();
    for (let pass = 0; pass < 3; pass++) {
        const before = taintedVars.size;
        for (let i = 0; i < lines.length; i++) {
            const t = lines[i].trim();
            if (t.startsWith('//'))
                continue;
            const m = t.match(/^(?:const|let|var)\s+(\w+)(?:\s*:\s*[^=]+)?\s*=\s*(.+?);?$/);
            if (!m)
                continue;
            const lhs = m[1];
            const rhs = m[2];
            if (taintedVars.has(lhs))
                continue;
            if (reqBodyRe.test(rhs)) {
                taintedVars.add(lhs);
                continue;
            }
            for (const v of taintedVars) {
                if (new RegExp(`\\b${v}\\b`).test(rhs)) {
                    taintedVars.add(lhs);
                    break;
                }
            }
        }
        if (taintedVars.size === before)
            break;
    }
    const callRe = /\bJSON\s*\.\s*parse\s*\(\s*([^)]+?)\s*\)/g;
    const seen = new Set();
    // Calls only: `JSON.parse(req.body)` inside a string or comment is text.
    const codeLines = maskJsLiteralsAndComments(code).split('\n');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const codeLine = codeLines[i] ?? '';
        callRe.lastIndex = 0;
        let m;
        while ((m = callRe.exec(codeLine)) !== null) {
            const arg = m[1];
            let tainted = reqBodyRe.test(arg);
            if (!tainted) {
                for (const v of taintedVars) {
                    if (new RegExp(`\\b${v}\\b`).test(arg)) {
                        tainted = true;
                        break;
                    }
                }
            }
            if (!tainted)
                continue;
            // #1332: `JSON.parse(x);` on its own only checks the syntax; with
            // the result thrown away no parsed object reaches a property lookup.
            if (isDiscardedJsCallStatement(codeLines, i, m.index, m.index + m[0].length))
                continue;
            if (seen.has(i + 1))
                continue;
            seen.add(i + 1);
            findings.push({
                id: `insecure_deserialization-${file}-${i + 1}-js-jsonparse-body`,
                pass: 'language-sources',
                category: 'security',
                rule_id: 'insecure_deserialization',
                cwe: 'CWE-502',
                severity: 'high',
                level: 'warning',
                message: '`JSON.parse(req.body)` deserializes attacker-controlled bytes ' +
                    'directly. With `express.text()` / `bodyParser.raw()` middleware ' +
                    '`req.body` is an unvetted string; the parsed object can carry a ' +
                    '`__proto__` payload that pollutes downstream property lookups. ' +
                    'Validate against a schema (zod/ajv) before consuming the value.',
                file,
                line: i + 1,
                snippet: line.trim(),
            });
        }
    }
    return findings;
}
/**
 * Sprint 89 detector C (#189) — JS DOM XPath injection via
 * `document.evaluate(<tainted>, ...)`.
 *
 * The DOM `XPathEvaluator.evaluate()` API takes a string XPath
 * expression as its first argument. When that string is built from
 * `location.search` / `location.hash` / URLSearchParams without
 * escaping, the attacker can rewrite the query (e.g. injecting
 * `' or '1'='1`-style predicates) and exfiltrate other nodes. CWE-643.
 *
 * Gate: file must reference `XPathResult` (strong DOM-XPath signal)
 * AND call `.evaluate(`, AND contain a browser taint source
 * (`location.search`, `location.hash`, `URLSearchParams`).
 */
export function findJsDomXpathInjectionFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    if (!/\.\s*evaluate\s*\(/.test(code))
        return findings;
    if (!/\bXPathResult\b/.test(code))
        return findings;
    const browserSourceRe = /\b(?:location\s*\.\s*(?:search|hash|href)|URLSearchParams|window\s*\.\s*name|document\s*\.\s*cookie)\b/;
    if (!browserSourceRe.test(code))
        return findings;
    const lines = code.split('\n');
    const taintedVars = new Set();
    for (let pass = 0; pass < 3; pass++) {
        const before = taintedVars.size;
        for (let i = 0; i < lines.length; i++) {
            const t = lines[i].trim();
            if (t.startsWith('//'))
                continue;
            const m = t.match(/^(?:const|let|var)\s+(\w+)(?:\s*:\s*[^=]+)?\s*=\s*(.+?);?$/);
            if (!m)
                continue;
            const lhs = m[1];
            const rhs = m[2];
            if (taintedVars.has(lhs))
                continue;
            if (browserSourceRe.test(rhs)) {
                taintedVars.add(lhs);
                continue;
            }
            for (const v of taintedVars) {
                if (new RegExp(`\\b${v}\\b`).test(rhs)) {
                    taintedVars.add(lhs);
                    break;
                }
            }
        }
        if (taintedVars.size === before)
            break;
    }
    if (taintedVars.size === 0)
        return findings;
    const evalRe = /\.\s*evaluate\s*\(\s*([^,)]+)/;
    const seen = new Set();
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.trim().startsWith('//'))
            continue;
        const m = line.match(evalRe);
        if (!m)
            continue;
        const arg = m[1].trim();
        let tainted = false;
        for (const v of taintedVars) {
            if (new RegExp(`\\b${v}\\b`).test(arg)) {
                tainted = true;
                break;
            }
        }
        if (!tainted)
            continue;
        if (seen.has(i + 1))
            continue;
        seen.add(i + 1);
        findings.push({
            id: `xpath_injection-${file}-${i + 1}-js-dom-evaluate`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'xpath_injection',
            cwe: 'CWE-643',
            severity: 'high',
            level: 'warning',
            message: 'XPath injection: `document.evaluate(<tainted>, ...)` lets the ' +
                'attacker break out of the XPath expression and read sibling ' +
                'nodes. Bind user input through XPath variables / parameterized ' +
                'expressions, or escape with an allowlist before concatenation.',
            file,
            line: i + 1,
            snippet: line.trim(),
        });
    }
    return findings;
}
/**
 * Sprint 90 detector A (#189) — Go XXE via `encoding/xml` decoder with
 * `d.Strict = false` (allows DTD-like constructs and custom Entity
 * resolution to be configured on the decoder). When the source stream
 * is `*http.Request.Body`, the attacker can submit a payload that
 * triggers entity-expansion / external-entity reads through the
 * `Entity` map. CWE-611 / CWE-776.
 */
export function findGoXmlDecoderXxeFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    if (!/\bxml\s*\.\s*NewDecoder\s*\(/.test(code))
        return findings;
    if (!/\*http\.Request\b/.test(code) && !/\bhttp\.HandlerFunc\b/.test(code)) {
        return findings;
    }
    const lines = code.split('\n');
    // Track decoder vars constructed from req.Body.
    const decoderFromBody = new Map(); // var -> line idx
    for (let i = 0; i < lines.length; i++) {
        const t = lines[i].trim();
        if (t.startsWith('//'))
            continue;
        const m = t.match(/^(\w+)\s*(?::=|=)\s*xml\s*\.\s*NewDecoder\s*\(\s*([^)]+)\)/);
        if (!m)
            continue;
        if (/\b\w+\s*\.\s*Body\b/.test(m[2]))
            decoderFromBody.set(m[1], i);
    }
    if (decoderFromBody.size === 0)
        return findings;
    // Only fire if downstream we see `<dec>.Strict = false` or
    // `<dec>.Entity = ...` (entity-map override).
    const seen = new Set();
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.trim().startsWith('//'))
            continue;
        const m = line.match(/\b(\w+)\s*\.\s*(?:Strict\s*=\s*false|Entity\s*=)\b/);
        if (!m)
            continue;
        if (!decoderFromBody.has(m[1]))
            continue;
        if (seen.has(i + 1))
            continue;
        seen.add(i + 1);
        findings.push({
            id: `xml_entity_expansion-${file}-${i + 1}-go-xml-decoder`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'xml_entity_expansion',
            cwe: 'CWE-611',
            severity: 'high',
            level: 'warning',
            message: 'XXE: Go `xml.NewDecoder(req.Body)` with `Strict = false` (or a ' +
                'custom `Entity` map) allows entity references that the standard ' +
                'library normally rejects. Keep `Strict = true` and avoid setting ' +
                '`Entity` from attacker-controlled inputs.',
            file,
            line: i + 1,
            snippet: line.trim(),
        });
    }
    return findings;
}
/**
 * Sprint 90 detector B (#189) — Python SSTI via Jinja2
 * `Template(<tainted>).render(...)`.
 *
 * Constructing a `jinja2.Template` from attacker-controlled source
 * gives the attacker the entire Jinja sandbox-escape surface
 * (`{{ ''.__class__.__mro__[1].__subclasses__() ... }}`). CWE-1336.
 *
 * Gate: file must import `jinja2.Template` AND construct it from a
 * Flask/FastAPI request extractor (request.args/form/values/json/data).
 */
export function findPythonJinjaTemplateSstiFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    if (!/\bfrom\s+jinja2\s+import\s+[^#\n]*\bTemplate\b/.test(code) &&
        !/\bjinja2\s*\.\s*Template\b/.test(code)) {
        return findings;
    }
    const reqExtractRe = /\brequest\s*\.\s*(?:args|form|values|json|data|cookies|headers)\b/;
    if (!reqExtractRe.test(code))
        return findings;
    const lines = code.split('\n');
    const taintedVars = new Set();
    for (let pass = 0; pass < 3; pass++) {
        const before = taintedVars.size;
        for (let i = 0; i < lines.length; i++) {
            const t = lines[i].trim();
            if (t.startsWith('#'))
                continue;
            const m = t.match(/^(\w+)\s*=\s*(.+?)$/);
            if (!m)
                continue;
            const lhs = m[1];
            const rhs = m[2];
            if (taintedVars.has(lhs))
                continue;
            if (reqExtractRe.test(rhs)) {
                taintedVars.add(lhs);
                continue;
            }
            for (const v of taintedVars) {
                if (new RegExp(`\\b${v}\\b`).test(rhs)) {
                    taintedVars.add(lhs);
                    break;
                }
            }
        }
        if (taintedVars.size === before)
            break;
    }
    if (taintedVars.size === 0)
        return findings;
    const ctorRe = /\b(?:jinja2\s*\.\s*)?Template\s*\(\s*([^)]+?)\s*\)/;
    const seen = new Set();
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.trim().startsWith('#'))
            continue;
        const m = line.match(ctorRe);
        if (!m)
            continue;
        const arg = m[1].trim();
        let tainted = reqExtractRe.test(arg);
        if (!tainted) {
            for (const v of taintedVars) {
                if (new RegExp(`\\b${v}\\b`).test(arg)) {
                    tainted = true;
                    break;
                }
            }
        }
        if (!tainted)
            continue;
        if (seen.has(i + 1))
            continue;
        seen.add(i + 1);
        findings.push({
            id: `template_injection-${file}-${i + 1}-py-jinja-template`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'template_injection',
            cwe: 'CWE-1336',
            severity: 'critical',
            level: 'error',
            message: 'Server-side template injection: `jinja2.Template(<tainted>).render()` ' +
                'compiles attacker-controlled source. Sandbox-escape gadgets such as ' +
                '`{{ ().__class__.__bases__[0].__subclasses__() }}` lead to RCE. ' +
                'Render fixed templates with user data passed as context variables.',
            file,
            line: i + 1,
            snippet: line.trim(),
        });
    }
    return findings;
}
/**
 * The text of the first argument of a call whose `(` ends just before
 * `start` on `line`: up to the first top-level `,` or the closing `)`, or
 * to the end of the line when the call continues on the next one.
 */
export function firstJsCallArg(line, start) {
    let depth = 0;
    for (let k = start; k < line.length; k++) {
        const ch = line[k];
        if (ch === "'" || ch === '"' || ch === '`') {
            const end = line.indexOf(ch, k + 1);
            if (end < 0)
                return line.slice(start);
            // Skip escaped quotes.
            let e = end;
            while (e > 0 && line[e - 1] === '\\') {
                const next = line.indexOf(ch, e + 1);
                if (next < 0)
                    return line.slice(start);
                e = next;
            }
            k = e;
            continue;
        }
        if (ch === '(' || ch === '[' || ch === '{')
            depth++;
        else if (ch === ')' || ch === ']' || ch === '}') {
            if (depth === 0)
                return line.slice(start, k);
            depth--;
        }
        else if (ch === ',' && depth === 0)
            return line.slice(start, k);
    }
    return line.slice(start);
}
/**
 * For `const { a, b: c, d = 1 } = <rhs>` whose `<rhs>` reads the request
 * (`reqRe`), the bound names (`a`, `c`, `d`); otherwise null.
 */
export function jsDestructuredFromRequest(stmt, reqRe) {
    const kw = ['const ', 'let ', 'var '].find(k => stmt.startsWith(k));
    if (!kw)
        return null;
    const t = stmt.slice(kw.length).trimStart();
    if (!t.startsWith('{'))
        return null;
    const close = t.indexOf('}');
    if (close < 0)
        return null;
    const rest = t.slice(close + 1).trimStart();
    if (!rest.startsWith('=') || !reqRe.test(blankJsStringText(rest.slice(1))))
        return null;
    const names = [];
    for (const raw of t.slice(1, close).split(',')) {
        let p = raw.trim();
        const eq = p.indexOf('=');
        if (eq >= 0)
            p = p.slice(0, eq).trim();
        const colon = p.indexOf(':');
        const bound = (colon >= 0 ? p.slice(colon + 1) : p).trim();
        if (/^[A-Za-z_$][\w$]*$/.test(bound))
            names.push(bound);
    }
    return names.length > 0 ? names : null;
}
/**
 * `expr` with the text of its string literals blanked: quoted strings become
 * `''`, a template literal keeps only its `${…}` substitutions. What remains
 * is the code that can read a variable.
 */
export function blankJsStringText(expr) {
    let out = '';
    let k = 0;
    while (k < expr.length) {
        const ch = expr[k];
        if (ch === "'" || ch === '"') {
            let e = k + 1;
            while (e < expr.length && expr[e] !== ch)
                e += expr[e] === '\\' ? 2 : 1;
            out += "''";
            k = e + 1;
            continue;
        }
        if (ch === '`') {
            let e = k + 1;
            let subs = '';
            while (e < expr.length && expr[e] !== '`') {
                if (expr[e] === '\\') {
                    e += 2;
                    continue;
                }
                if (expr[e] === '$' && expr[e + 1] === '{') {
                    const close = expr.indexOf('}', e + 2);
                    if (close < 0) {
                        subs += ` ${expr.slice(e + 2)}`;
                        e = expr.length;
                        break;
                    }
                    subs += ` ${expr.slice(e + 2, close)}`;
                    e = close + 1;
                    continue;
                }
                e++;
            }
            out += `''${subs}`;
            k = e + 1;
            continue;
        }
        out += ch;
        k++;
    }
    return out;
}
/**
 * Sprint 90 detector C (#189) — JS SSTI via `Handlebars.compile(<tainted>)`
 * or `ejs.render(<tainted>, ...)` / `ejs.compile(<tainted>)`; also
 * `handlebars.compile`, `pug.render` / `pug.compile` and
 * `nunjucks.renderString`. Only the code of the first argument counts: a
 * fixed template literal that names a context variable is not tainted.
 *
 * Compiling an attacker-controlled template lets the attacker execute
 * arbitrary code through helper-shadowing / prototype gadgets
 * (Handlebars CVE-2019-19919 chains, EJS render-options escape). CWE-1336.
 */
export function findJsTemplateInjectionSstiFindings(code, file) {
    const findings = [];
    if (typeof code !== 'string' || code.length === 0)
        return findings;
    if (!/\b[Hh]andlebars\s*\.\s*compile\s*\(/.test(code) &&
        !/\b(?:ejs|pug)\s*\.\s*(?:render|compile)\s*\(/.test(code) &&
        !/\bnunjucks\s*\.\s*renderString\s*\(/.test(code)) {
        return findings;
    }
    if (!/\breq\s*\.\s*(?:query|body|params|headers|cookies)\b/.test(code)) {
        return findings;
    }
    const lines = code.split('\n');
    const reqExtractRe = /\breq\s*\.\s*(?:query|body|params|headers|cookies)\b/;
    const taintedVars = new Set();
    for (let pass = 0; pass < 3; pass++) {
        const before = taintedVars.size;
        for (let i = 0; i < lines.length; i++) {
            const t = lines[i].trim();
            if (t.startsWith('//'))
                continue;
            // `const { a, b: c } = req.body;` binds every destructured name.
            const destructured = jsDestructuredFromRequest(t, reqExtractRe);
            if (destructured) {
                for (const name of destructured)
                    taintedVars.add(name);
                continue;
            }
            const m = t.match(/^(?:const|let|var)\s+(\w+)(?:\s*:\s*[^=]+)?\s*=\s*(.+?);?$/);
            if (!m)
                continue;
            const lhs = m[1];
            // A name inside a string literal is text, not a read (`'<p><%= name %></p>'`).
            const rhs = blankJsStringText(m[2]);
            if (taintedVars.has(lhs))
                continue;
            if (reqExtractRe.test(rhs)) {
                taintedVars.add(lhs);
                continue;
            }
            for (const v of taintedVars) {
                if (new RegExp(`\\b${v}\\b`).test(rhs)) {
                    taintedVars.add(lhs);
                    break;
                }
            }
        }
        if (taintedVars.size === before)
            break;
    }
    if (taintedVars.size === 0)
        return findings;
    const callRe = /\b([Hh]andlebars\s*\.\s*compile|(?:ejs|pug)\s*\.\s*(?:render|compile)|nunjucks\s*\.\s*renderString)\s*\(/;
    const seen = new Set();
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.trim().startsWith('//'))
            continue;
        const m = line.match(callRe);
        if (!m || m.index === undefined)
            continue;
        // The template source is the first argument; only its code counts —
        // the text of a string literal (a fixed template that names a context
        // variable) and the context object after it do not.
        const arg = blankJsStringText(firstJsCallArg(line, m.index + m[0].length)).trim();
        if (arg === '')
            continue;
        let tainted = reqExtractRe.test(arg);
        if (!tainted) {
            for (const v of taintedVars) {
                if (new RegExp(`\\b${v}\\b`).test(arg)) {
                    tainted = true;
                    break;
                }
            }
        }
        if (!tainted)
            continue;
        if (seen.has(i + 1))
            continue;
        seen.add(i + 1);
        findings.push({
            id: `template_injection-${file}-${i + 1}-js-${m[1].replace(/[\s.]/g, '').toLowerCase()}`,
            pass: 'language-sources',
            category: 'security',
            rule_id: 'template_injection',
            cwe: 'CWE-1336',
            severity: 'critical',
            level: 'error',
            message: 'Server-side template injection: compiling/rendering a template ' +
                'whose source is attacker-controlled (`Handlebars.compile(...)` / ' +
                '`ejs.render(...)` / `pug.render(...)` / `nunjucks.renderString(...)`) ' +
                'opens helper-shadowing, prototype-gadget and template-code RCE ' +
                'paths. Use a fixed template and pass user data as context.',
            file,
            line: i + 1,
            snippet: line.trim(),
        });
    }
    return findings;
}
// ---------------------------------------------------------------------------
// cognium-dev#566 — Spring MVC return-as-body XSS (Java)
// ---------------------------------------------------------------------------
const SPRING_MAPPING_ANN = /^(?:Get|Post|Put|Delete|Patch|Request)Mapping\b/;
const SPRING_WEB_PARAM_ANN = /^(?:RequestParam|PathVariable|RequestHeader|CookieValue|MatrixVariable)\b/;
/**
 * Value of `produces = …` on a `@*Mapping` annotation, or null when absent.
 * Only the produces value is considered — a path like `/widgets.html` must not
 * look like an HTML media type.
 */
function springProducesValue(annotations) {
    for (const a of annotations) {
        if (!/^\w+Mapping\b/.test(a) || !/\bproduces\s*=/.test(a))
            continue;
        const m = /\bproduces\s*=\s*(?:\{([^}]*)\}|([^,)]+))/.exec(a);
        if (!m)
            continue;
        return (m[1] ?? m[2] ?? '').trim();
    }
    return null;
}
/** True when a produces value names a non-HTML media type. */
function springProducesValueIsNonHtml(value) {
    return !/html/i.test(value);
}
/** Markup or string concatenation around a value (the Python return-XSS gate, #368). */
function javaExprLooksLikeHtml(expr) {
    return /"[^"]*<[^"]*"/.test(expr) || /"\s*\+/.test(expr) || /\+\s*"/.test(expr);
}
/** Parentheses outside string literals never close below depth 0 and end at 0. */
function javaParensBalanced(expr) {
    let depth = 0;
    for (const ch of expr.replace(/"(?:[^"\\]|\\.)*"/g, '""')) {
        if (ch === '(')
            depth++;
        else if (ch === ')' && --depth < 0)
            return false;
    }
    return depth === 0;
}
/**
 * cognium-dev#566 — the value a Spring MVC handler returns is the response
 * body when the class is `@RestController` (or `@ResponseBody` sits on the
 * class or the method), and always when the handler returns a
 * `ResponseEntity`. A `String` body is written with the negotiated content
 * type, so a browser request gets it as `text/html`: request data
 * concatenated into markup there is reflected XSS.
 *
 * Positive evidence only:
 *   - the method carries a `@*Mapping` annotation;
 *   - it returns `String` under a body-writing controller, or
 *     `ResponseEntity<String>` via `ResponseEntity.ok(x)` /
 *     `new ResponseEntity<>(x, …)`, or `ResponseEntity.ok().body(x)` /
 *     `ResponseEntity.status(...).body(x)` on a body-writing controller);
 *   - the returned expression references a request-bound parameter
 *     (`@RequestParam`, `@PathVariable`, `@RequestHeader`, `@CookieValue`,
 *     `@MatrixVariable`, a `String` `@RequestBody`) or an in-method source,
 *     directly or through a local assigned from it, and looks like HTML
 *     (markup or string concatenation, directly or in that local's assignment).
 *
 * Not a sink: a plain `@Controller` returning a `String` (a view name),
 * `produces = ` a non-HTML media type on the method or class mapping, a
 * non-`String` return (serialised as JSON), a returned value that does not
 * look like markup, and any handler with an xss-covering sanitizer between
 * its start and the return.
 */
export function findJavaSpringReturnXSSSinks(code, types, sources, xssSanitizerLines) {
    const out = [];
    const lines = code.split('\n');
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const stripStrings = (s) => s.replace(/"(?:[^"\\]|\\.)*"/g, '""');
    const refers = (expr, name) => new RegExp(`(?<![\\w.])${esc(name)}\\b`).test(stripStrings(expr));
    for (const t of types) {
        const ann = t.annotations ?? [];
        const isRest = ann.some(a => /^RestController\b/.test(a));
        if (!isRest && !ann.some(a => /^Controller\b/.test(a)))
            continue;
        const classProduces = springProducesValue(ann);
        const classBody = isRest || ann.some(a => /^ResponseBody\b/.test(a));
        for (const m of t.methods) {
            if (!m.annotations.some(a => SPRING_MAPPING_ANN.test(a)))
                continue;
            // Method-level produces overrides class-level; only non-HTML suppresses.
            const methodProduces = springProducesValue(m.annotations);
            const produces = methodProduces ?? classProduces;
            if (produces != null && springProducesValueIsNonHtml(produces))
                continue;
            const rt = (m.return_type ?? '').replace(/\s+/g, '');
            const entity = rt === 'ResponseEntity<String>';
            const body = rt === 'String' && (classBody || m.annotations.some(a => /^ResponseBody\b/.test(a)));
            if (!entity && !body)
                continue;
            // Seeds: request-bound parameters, then in-method sources with a variable.
            const seeds = new Map();
            for (const p of m.parameters) {
                // Spring converts to the declared type first: a number, boolean,
                // UUID or date cannot carry markup.
                if (isJavaNonTextParamType(p.type))
                    continue;
                const bound = p.annotations.some(a => SPRING_WEB_PARAM_ANN.test(a))
                    || (p.annotations.some(a => /^RequestBody\b/.test(a)) && p.type === 'String');
                if (bound)
                    seeds.set(p.name, p.line ?? m.start_line);
            }
            for (const s of sources) {
                // A plain parameter of the handler is not request data by itself.
                if (s.type === 'interprocedural_param')
                    continue;
                if (!s.variable || !/^[A-Za-z_]\w*$/.test(s.variable))
                    continue;
                if (s.line > m.start_line && s.line <= m.end_line && !seeds.has(s.variable))
                    seeds.set(s.variable, s.line);
            }
            if (seeds.size === 0)
                continue;
            // Locals assigned from a seed (method body only), each tied to its seed's line.
            const bodyText = lines.slice(m.start_line - 1, m.end_line).join('\n');
            const carriers = new Map();
            for (const [n, l] of seeds)
                carriers.set(n, { sourceLine: l, assignLine: l });
            const derived = [...buildJavaTaintedVars(bodyText, new Set(seeds.keys()))].sort((a, b) => a[1] - b[1]);
            for (const [n, rel] of derived) {
                if (carriers.has(n))
                    continue;
                const assignLine = m.start_line + rel - 1;
                const from = [...carriers].find(([c]) => refers(lines[assignLine - 1] ?? '', c));
                carriers.set(n, { sourceLine: from ? from[1].sourceLine : m.start_line, assignLine });
            }
            for (let i = m.start_line - 1; i < Math.min(m.end_line, lines.length); i++) {
                if (!/^\s*return\b/.test(lines[i] ?? ''))
                    continue;
                let stmt = lines[i];
                for (let j = i + 1; !stmt.includes(';') && j < Math.min(m.end_line, lines.length); j++)
                    stmt += ' ' + lines[j];
                stmt = stmt.replace(/^\s*return\b/, '').replace(/;[^;]*$/, '');
                const sinkLine = i + 1;
                let expr = stmt;
                if (entity) {
                    // `ResponseEntity.ok(x)` / `new ResponseEntity<>(x, status)` /
                    // `ResponseEntity.ok().body(x)` / `ResponseEntity.status(...).body(x)`.
                    const em = /^\s*ResponseEntity\s*\.\s*ok\s*\(\s*\)\s*\.\s*body\s*\(([\s\S]+)\)\s*$/.exec(stmt)
                        ?? /^\s*ResponseEntity\s*\.\s*status\s*\(([\s\S]+)\)\s*\.\s*body\s*\(([\s\S]+)\)\s*$/.exec(stmt)
                        ?? /^\s*ResponseEntity\s*\.\s*ok\s*\(([\s\S]+)\)\s*$/.exec(stmt)
                        ?? /^\s*new\s+ResponseEntity\s*(?:<[^>]*>)?\s*\(([\s\S]+),[^,()]*\)\s*$/.exec(stmt);
                    if (!em)
                        continue;
                    const payload = em.length === 3 ? em[2] : em[1];
                    if (!payload || !javaParensBalanced(payload))
                        continue;
                    if (em.length === 3 && !javaParensBalanced(em[1]))
                        continue;
                    expr = payload;
                }
                const hit = [...carriers].find(([c, info]) => info.assignLine <= sinkLine && refers(expr, c));
                if (!hit)
                    continue;
                const [name, info] = hit;
                let htmlish = javaExprLooksLikeHtml(expr);
                if (!htmlish && new RegExp(`^\\s*${esc(name)}\\s*$`).test(expr) && info.assignLine !== info.sourceLine) {
                    htmlish = javaExprLooksLikeHtml(lines[info.assignLine - 1] ?? '');
                }
                if (!htmlish)
                    continue;
                // Suppress only when an xss sanitizer's operand is the returned carrier
                // (or the carrier local was assigned from that sanitizer). Escaping a
                // different variable must not clear a return of another carrier.
                const xssEscapeOpRe = /\b(?:Encode\.(?:forHtml|forHtmlAttribute|forHtmlContent|forJavaScript)|StringEscapeUtils\.escape(?:Html3|Html4|EcmaScript|Xml)|HtmlUtils\.htmlEscape(?:Decimal|Hex)?|Escaper\.escapeHtml|HtmlEscapers\.(?:escapeHtml|htmlEscaper)|Encoder\.encodeForHTML(?:Attribute)?|Jsoup\.clean)\s*\(\s*([A-Za-z_]\w*)/;
                const sanitizerCoversCarrier = xssSanitizerLines.some(l => {
                    if (l < m.start_line || l > sinkLine)
                        return false;
                    const line = lines[l - 1] ?? '';
                    const ops = [];
                    let sm;
                    const re = new RegExp(xssEscapeOpRe.source, 'g');
                    while ((sm = re.exec(line)) !== null)
                        ops.push(sm[1]);
                    // Unparsed shapes (e.g. static-import `htmlEscape(title)`) do not suppress.
                    if (ops.length === 0)
                        return false;
                    // Operand is the returned carrier.
                    if (ops.some(op => op === name))
                        return true;
                    // Carrier assigned from the sanitizer call itself (`body = HtmlUtils.htmlEscape(x)`),
                    // not a concat that merely mentions a sanitizer on the assignment line.
                    if (l === info.assignLine) {
                        const stripped = line.replace(/"(?:[^"\\]|\\.)*"/g, '""').trim();
                        const am = new RegExp(`\\b${esc(name)}\\s*=\\s*(.+)$`).exec(stripped);
                        if (!am)
                            return false;
                        const rhs = am[1].replace(/;\s*$/, '').trim();
                        const call = xssEscapeOpRe.exec(rhs);
                        if (!call || call.index !== 0)
                            return false;
                        // Whole RHS is one sanitizer invocation (no concatenation outside the call).
                        let depth = 0;
                        let ended = -1;
                        for (let k = call.index; k < rhs.length; k++) {
                            const ch = rhs[k];
                            if (ch === '(')
                                depth++;
                            else if (ch === ')') {
                                depth--;
                                if (depth === 0) {
                                    ended = k;
                                    break;
                                }
                            }
                        }
                        return ended >= 0 && rhs.slice(ended + 1).trim() === '';
                    }
                    return false;
                });
                if (sanitizerCoversCarrier)
                    continue;
                out.push({ sinkLine, sourceLine: info.sourceLine });
            }
        }
    }
    return out;
}
//# sourceMappingURL=language-sources-pass.js.map