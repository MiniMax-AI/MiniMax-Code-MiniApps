/**
 * Circle-IR Analyzer
 *
 * Main entry point for analyzing source code and producing Circle-IR output.
 * This is the core static analyzer. LLM-based verification and discovery are out of scope for this library.
 *
 * The analysis pipeline runs forty sequential passes over a shared CodeGraph:
 *   1. TaintMatcherPass        — config-based source/sink extraction
 *   2. ConstantPropagationPass — dead-code detection, symbol table, field taint
 *   3. LanguageSourcesPass     — language-specific sources/sinks (JS, Python, getters)
 *   4. SinkFilterPass          — four-stage false-positive elimination
 *   5. TaintPropagationPass    — DFG-based flow verification
 *   6. InterproceduralPass     — cross-method taint propagation
 *   7. DeadCodePass            — CFG blocks unreachable from entry (CWE-561)
 *   8. MissingAwaitPass        — unawaited async calls in JS/TS (CWE-252)
 *   9. NPlusOnePass            — DB/HTTP calls inside loop bodies (CWE-1049)
 *  10. MissingPublicDocPass    — public methods/types without doc comments
 *  11. TodoInProdPass          — TODO/FIXME/HACK markers in production code
 *  12. StringConcatLoopPass    — string += inside loops, O(n²) allocations (CWE-1046)
 *  13. SyncIoAsyncPass         — blocking *Sync calls inside async functions (CWE-1050)
 *  14. UncheckedReturnPass     — ignored boolean return from File.delete etc. (CWE-252)
 *  15. NullDerefPass           — null-assigned var dereferenced without guard (CWE-476)
 *  16. ResourceLeakPass        — stream/connection opened but never closed (CWE-772)
 *  17. VariableShadowingPass   — inner scope re-declares outer name (CWE-1109)
 *  18. LeakedGlobalPass        — assignment without declaration in JS/TS (CWE-1109)
 *  19. UnusedVariablePass      — local variable declared but value never read (CWE-561)
 *  20. DependencyFanOutPass    — module imports 20+ other modules (architecture smell)
 *  21. StaleDocRefPass         — doc comment references unknown symbol (CWE: none)
 *  22. InfiniteLoopPass        — loops with no reachable exit edge (CWE-835)
 *  23. DeepInheritancePass     — class inheritance depth > 5 (CWE-1086)
 *  24. RedundantLoopPass       — loop-invariant .length/.size()/Math.* (CWE-1050)
 *  25. UnboundedCollectionPass — collection grows in loop with no size limit (CWE-770)
 *  26. SerialAwaitPass         — sequential awaits with no data dependency (performance)
 *  27. ReactInlineJsxPass      — inline objects/functions in JSX props (performance)
 *  28. SwallowedExceptionPass  — catch blocks with no throw/log/return (CWE-390)
 *  29. BroadCatchPass          — catch(Exception) / bare except (CWE-396)
 *  30. UnhandledExceptionPass  — throw/raise outside any try/catch (CWE-390)
 *  31. DoubleClosePass         — resource closed twice in same method (CWE-675)
 *  32. UseAfterClosePass       — method call on resource after close() (CWE-672)
 *  33. CleanupVerifyPass       — close() does not post-dominate acquisition (CWE-772)
 *  34. MissingOverridePass     — overriding method lacks @Override (Java)
 *  35. UnusedInterfaceMethodPass — interface method never called in file
 *  36. BlockingMainThreadPass  — blocking crypto/*Sync calls in request handlers (CWE-1050)
 *  37. ExcessiveAllocationPass — collection/object allocation inside loop bodies (CWE-770)
 *  38. MissingStreamPass       — whole-file read without streaming (performance)
 *  39. GodClassPass            — class with high WMC/LCOM2/CBO metrics (CWE-1060)
 *  40. NamingConventionPass    — class/method names violate language conventions
 *  41. ScanSecretsPass         — hardcoded credentials: provider regexes + Shannon entropy (CWE-798)
 *  42. Spring4ShellPass        — Spring MVC implicit form-data binding RCE (CVE-2022-22965, CWE-94)
 *  43. MissingSanitizerGatePass — HTML output reached without sanitizer call on dominating path (CWE-79, speculative)
 *
 * Removed from default pipeline (raw IR signals still available for circle-ir-ai):
 *  – MissingGuardDomPass  — false positives in framework-auth codebases (see pass file)
 *  – FeatureEnvyPass      — fires on legitimate delegation patterns (see pass file)
 */
import { initParser, parse, disposeTree, extractParseStatus, hasGrammar, extractMeta, extractTypes, extractCalls, extractImports, extractExports, buildCFG, buildDFG, extractRuntimeRegistrations, collectAllNodes, } from './core/index.js';
import { enrichTsDeclarations, extractTsExports } from './core/extractors/ts-declaration-detail.js';
import { analyzeTaint, getDefaultConfig, detectUnresolved, analyzeConstantPropagation, isFalsePositive, } from './analysis/index.js';
import { emitFindingsInstrumentation } from './analysis/findings-instrumentation.js';
import { applyPerFileFindingCap, DEFAULT_PER_FILE_FINDING_CAP, } from './analysis/per-file-finding-cap.js';
import { applyConfidenceFilter } from './analysis/confidence-filter.js';
import { applyLibraryApiSurfaceDowngrade } from './analysis/library-api-surface-downgrade.js';
import { coalesceNoteLevelFindings } from './analysis/note-coalescer.js';
import { applyRequireEntryPath } from './analysis/require-entry-path.js';
import { applyConstantCallerGate, applySingleFileJavaMapConstantCallerGate } from './analysis/constant-caller-gate.js';
import { promoteCrossFilePathsToSinkFlows } from './analysis/promote-cross-file-flows.js';
import { addFlowCarrierSteps } from './analysis/carrier-steps.js';
import { markCrossFileToolArgumentPaths, markToolArgumentFlows } from './analysis/tool-arguments.js';
import { dropJsTestToProductionTaintPaths } from './analysis/test-to-production-taint-gate.js';
import { dropEscapesToProjectCallees } from './analysis/project-callee-escape-gate.js';
import { dropEscapesExplainedByTaintPaths } from './analysis/explained-escape-gate.js';
import { reportTemplateInjection, ruleSinkType } from './analysis/template-injection.js';
import { applyProjectProfileTransform } from './analysis/project-profile-transform.js';
import { registerBuiltinPlugins } from './languages/index.js';
import { logger } from './utils/logger.js';
import { CodeGraph, AnalysisPipeline, ProjectGraph } from './graph/index.js';
import { CrossFilePass } from './analysis/passes/cross-file-pass.js';
// HTML preprocessor
import { extractHtmlContent, extractScriptSrcs } from './analysis/html/html-extractor.js';
import { runHtmlAttributeSecurityChecks } from './analysis/html/html-attribute-security-pass.js';
import { collectVueHtmlBindings, buildVueTemplateProbes, mapVueProbeFlows, vueTemplateText, } from './analysis/html/vue-template-xss-pass.js';
import { mergeHtmlResults } from './analysis/html/html-merge.js';
import { gateJsxUrlAttributeFlows, reactBlocksJavascriptUrls } from './analysis/jsx-url-attribute-gate.js';
import { gateVueRoutePathFlows } from './analysis/vue-route-sources.js';
import { findJsResponseDataFlows, jsResponseDataSinkLines } from './analysis/js-response-data-flows.js';
import { findFlaskAuthzFlows, pythonProjectOwnedModels } from './analysis/python-flask-authz.js';
import { dropFieldPickedMassAssignmentFlows, findJsMassAssignment, jsOrmEvidence, jsWholeBodyArgument, JS_MASS_ASSIGNMENT_SINK, } from './analysis/js-mass-assignment.js';
import { gateJsStoredContentFlows, gateJsStoredContentPaths, isJsStoredContentSource, jsParameterisedReadDefIds, jsStoredContentIndex, remoteResponseCallLines, } from './analysis/js-stored-content.js';
import { addUntypedQueryFlows, findJsUntypedQueryFlows } from './analysis/js-untyped-query.js';
import { castReachIn } from './analysis/js-untyped-query-reach.js';
import { projectExpressHandlers } from './analysis/js-express-handlers.js';
// Pass classes
import { TaintMatcherPass } from './analysis/passes/taint-matcher-pass.js';
import { ConstantPropagationPass } from './analysis/passes/constant-propagation-pass.js';
import { LanguageSourcesPass } from './analysis/passes/language-sources-pass.js';
import { SourceSemanticsPass } from './analysis/passes/source-semantics-pass.js';
import { LibraryProfileSourceGatePass } from './analysis/passes/library-profile-source-gate-pass.js';
import { MyBatisAnnotationSqlSinkPass } from './analysis/passes/mybatis-annotation-sql-sink-pass.js';
import { SinkFilterPass, javaProjectOpensResponseStream, filterCleanVariableSinks, filterSanitizedSinks, filterJavaArgvWrapperFlowsWithoutShellCaller, synthesizeCrossFileArgvWrapperFlows, } from './analysis/passes/sink-filter-pass.js';
import { SinkSemanticsPass } from './analysis/passes/sink-semantics-pass.js';
import { DeserializationSafetyGatePass } from './analysis/passes/deserialization-safety-gate-pass.js';
import { PromptInjectionSafetyGatePass } from './analysis/passes/prompt-injection-safety-gate-pass.js';
import { SpeculativePromptParamSourcePass, detectPromptConstructionFlows } from './analysis/passes/speculative-prompt-param-source-pass.js';
import { ParamSourceFlowGatePass } from './analysis/passes/param-source-flow-gate-pass.js';
import { ValueShapeFlowGatePass } from './analysis/passes/value-shape-flow-gate-pass.js';
import { CliMainReflectionSuppressPass } from './analysis/passes/cli-main-reflection-suppress-pass.js';
import { LibraryProfileSinkGatePass, LibraryProfileCwe22PathGatePass } from './analysis/passes/library-profile-sink-gate-pass.js';
import { LibraryProfileXssGatePass } from './analysis/passes/library-profile-xss-gate-pass.js';
import { TaintPropagationPass } from './analysis/passes/taint-propagation-pass.js';
import { InterproceduralPass } from './analysis/passes/interprocedural-pass.js';
import { DeadCodePass } from './analysis/passes/dead-code-pass.js';
import { MissingAwaitPass } from './analysis/passes/missing-await-pass.js';
import { NPlusOnePass } from './analysis/passes/n-plus-one-pass.js';
import { MissingPublicDocPass } from './analysis/passes/missing-public-doc-pass.js';
import { TodoInProdPass } from './analysis/passes/todo-in-prod-pass.js';
import { StringConcatLoopPass } from './analysis/passes/string-concat-loop-pass.js';
import { SyncIoAsyncPass } from './analysis/passes/sync-io-async-pass.js';
import { UncheckedReturnPass } from './analysis/passes/unchecked-return-pass.js';
import { NullDerefPass } from './analysis/passes/null-deref-pass.js';
import { ResourceLeakPass } from './analysis/passes/resource-leak-pass.js';
import { VariableShadowingPass } from './analysis/passes/variable-shadowing-pass.js';
import { LeakedGlobalPass } from './analysis/passes/leaked-global-pass.js';
import { UnusedVariablePass } from './analysis/passes/unused-variable-pass.js';
import { DependencyFanOutPass } from './analysis/passes/dependency-fan-out-pass.js';
import { StaleDocRefPass } from './analysis/passes/stale-doc-ref-pass.js';
import { InfiniteLoopPass } from './analysis/passes/infinite-loop-pass.js';
import { DeepInheritancePass } from './analysis/passes/deep-inheritance-pass.js';
import { RedundantLoopPass } from './analysis/passes/redundant-loop-pass.js';
import { UnboundedCollectionPass } from './analysis/passes/unbounded-collection-pass.js';
import { SerialAwaitPass } from './analysis/passes/serial-await-pass.js';
import { ReactInlineJsxPass } from './analysis/passes/react-inline-jsx-pass.js';
import { SwallowedExceptionPass } from './analysis/passes/swallowed-exception-pass.js';
import { BroadCatchPass } from './analysis/passes/broad-catch-pass.js';
import { UnhandledExceptionPass } from './analysis/passes/unhandled-exception-pass.js';
import { DoubleClosePass } from './analysis/passes/double-close-pass.js';
import { UseAfterClosePass } from './analysis/passes/use-after-close-pass.js';
import { CleanupVerifyPass } from './analysis/passes/cleanup-verify-pass.js';
import { MissingOverridePass } from './analysis/passes/missing-override-pass.js';
import { UnusedInterfaceMethodPass } from './analysis/passes/unused-interface-method-pass.js';
import { BlockingMainThreadPass } from './analysis/passes/blocking-main-thread-pass.js';
import { ExcessiveAllocationPass } from './analysis/passes/excessive-allocation-pass.js';
import { MissingStreamPass } from './analysis/passes/missing-stream-pass.js';
import { GodClassPass } from './analysis/passes/god-class-pass.js';
import { NamingConventionPass } from './analysis/passes/naming-convention-pass.js';
import { SecurityHeadersPass, checkInheritedCorsHeaders } from './analysis/passes/security-headers-pass.js';
import { ScanSecretsPass } from './analysis/passes/scan-secrets-pass.js';
import { PythonReceiverTaintFormatPass } from './analysis/passes/python-receiver-taint-format-pass.js';
import { Spring4ShellPass } from './analysis/passes/spring4shell-pass.js';
import { scanProjectResources } from './analysis/project-resources.js';
import { gateProjectFramingFindings, gateSpring4ShellByVersion } from './analysis/project-noise-gates.js';
import { InsecureCookiePass } from './analysis/passes/insecure-cookie-pass.js';
import { WeakHashPass } from './analysis/passes/weak-hash-pass.js';
import { WeakCryptoPass } from './analysis/passes/weak-crypto-pass.js';
import { WeakRandomPass } from './analysis/passes/weak-random-pass.js';
import { WeakPasswordHashPass } from './analysis/passes/weak-password-hash-pass.js';
import { WeakPasswordEncodingPass } from './analysis/passes/weak-password-encoding-pass.js';
import { InfoDisclosureStacktracePass } from './analysis/passes/info-disclosure-stacktrace-pass.js';
import { UnrestrictedFileUploadPass } from './analysis/passes/unrestricted-file-upload-pass.js';
import { MissingSanitizerGatePass } from './analysis/passes/missing-sanitizer-gate-pass.js';
import { InsecureDeserializationConfigPass } from './analysis/passes/insecure-deserialization-config-pass.js';
import { PlaintextPasswordStoragePass } from './analysis/passes/plaintext-password-storage-pass.js';
import { CleartextCredentialTransportPass } from './analysis/passes/cleartext-credential-transport-pass.js';
import { TlsVerifyDisabledPass } from './analysis/passes/tls-verify-disabled-pass.js';
import { ModuleSideEffectPass } from './analysis/passes/module-side-effect-pass.js';
import { CacheNoVaryPass } from './analysis/passes/cache-no-vary-pass.js';
import { JwtVerifyDisabledPass } from './analysis/passes/jwt-verify-disabled-pass.js';
import { SensitiveDataInLogPass } from './analysis/passes/sensitive-data-in-log-pass.js';
import { RedosRegexLiteralPass } from './analysis/passes/redos-regex-literal-pass.js';
import { HardcodedSecretArgumentPass } from './analysis/passes/hardcoded-secret-argument-pass.js';
import { MissingAuthMiddlewarePass } from './analysis/passes/missing-auth-middleware-pass.js';
import { PrototypePollutionPass } from './analysis/passes/prototype-pollution-pass.js';
import { CsrfSameSiteNoneSessionPass } from './analysis/passes/csrf-samesite-none-session-pass.js';
import { CsrfProtectionDisabledPass } from './analysis/passes/csrf-protection-disabled-pass.js';
import { XmlEntityExpansionPass } from './analysis/passes/xml-entity-expansion-pass.js';
import { MassAssignmentPass } from './analysis/passes/mass-assignment-pass.js';
// Project-level pass imports
import { ImportGraph } from './graph/import-graph.js';
import { CircularDependencyPass } from './analysis/passes/circular-dependency-pass.js';
import { OrphanModulePass } from './analysis/passes/orphan-module-pass.js';
// Metrics
import { MetricRunner } from './analysis/metrics/index.js';
// Helpers used by analyzeForAPI
import { buildPythonTaintedVars, buildPythonSanitizedVars, findPythonTrustBoundaryViolations, } from './analysis/passes/language-sources-pass.js';
// Pass result types (used to read typed results from the pipeline map)
import { boundedMakeDefIds, preparedStatementWriteMetadataDefIds, scalarDerivedDefIds, } from './analysis/scalar-derivation.js';
import { constTableLookupDefIds } from './analysis/const-table-lookup.js';
import { honoEnvDefIds } from './analysis/hono-env.js';
import { makeCommentOnlyLineTest } from './analysis/comment-lines.js';
import { analyzeCrossService, applySuperseded, crossServiceTreeFiles } from './analysis/cross-service/index.js';
let initialized = false;
/**
 * Initialize the analyzer. Must be called before analyze().
 */
export async function initAnalyzer(options = {}) {
    if (initialized)
        return;
    // Register built-in language plugins
    registerBuiltinPlugins();
    await initParser({
        wasmPath: options.wasmPath,
        wasmModule: options.wasmModule,
        languagePaths: options.languagePaths,
        languageModules: options.languageModules,
    });
    // Lazy-init guard: two concurrent callers can both pass the check and
    // initialise, but initialisation is idempotent, so the cost is a
    // repeated call rather than corrupted state.
    // eslint-disable-next-line require-atomic-updates
    initialized = true;
}
/**
 * Build enriched metadata section from analysis results.
 */
/**
 * Escape a string for safe interpolation into a `new RegExp(...)` pattern.
 * cognium-dev#458 — Python starred parameter names (`*args`, `**kwargs`) reach
 * the tainted-var map with their stars, and `*` is a quantifier.
 */
/**
 * Java: the method names some type in the file declares more than once.
 * Calls to these names get argument types so inter-procedural taint can
 * choose the overload (see `CallExtractionOptions.overloadedMethodNames`).
 */
function javaOverloadedMethodNames(types) {
    const out = new Set();
    for (const t of types) {
        const seen = new Set();
        for (const m of t.methods) {
            if (seen.has(m.name))
                out.add(m.name);
            seen.add(m.name);
        }
    }
    return out;
}
function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function buildEnriched(types, _calls, sources, sinks) {
    // Classify functions by role based on analysis
    const functions = [];
    for (const type of types) {
        for (const method of type.methods) {
            // Determine role based on annotations and naming
            let role = 'utility';
            let trustBoundary = 'internal';
            // Check for controller annotations
            if (method.annotations.some(a => a.includes('RequestMapping') ||
                a.includes('GetMapping') ||
                a.includes('PostMapping') ||
                a.includes('RestController') ||
                a.includes('Controller'))) {
                role = 'controller';
                trustBoundary = 'entry_point';
            }
            // Check for repository/DAO patterns
            else if (type.name.toLowerCase().includes('repository') ||
                type.name.toLowerCase().includes('dao') ||
                method.annotations.some(a => a.includes('Repository'))) {
                role = 'repository';
            }
            // Check for service patterns
            else if (type.name.toLowerCase().includes('service') ||
                method.annotations.some(a => a.includes('Service'))) {
                role = 'service';
            }
            // Determine risk level
            const hasSources = sources.some(s => s.method === method.name);
            const hasSinks = sinks.some(s => s.method === method.name);
            let risk = 'low';
            if (hasSinks)
                risk = 'high';
            else if (hasSources)
                risk = 'medium';
            // Only include functions with meaningful roles
            if (role !== 'utility' || risk !== 'low') {
                functions.push({
                    method_name: `${type.name}.${method.name}`,
                    role,
                    risk,
                    trust_boundary: trustBoundary,
                    summary: `${role} method in ${type.name}`,
                });
            }
        }
    }
    return {
        functions: functions.length > 0 ? functions : undefined,
    };
}
// ---------------------------------------------------------------------------
// Node type collection — shared by analyze() and analyzeForAPI()
// ---------------------------------------------------------------------------
function getNodeTypesForLanguage(language) {
    switch (language) {
        case 'rust':
            return new Set([
                'call_expression', 'macro_invocation', 'function_item', 'struct_item',
                'impl_item', 'enum_item', 'trait_item', 'mod_item', 'use_declaration',
                'let_declaration', 'field_expression', 'scoped_identifier',
                'attribute_item', 'static_item',
            ]);
        case 'python':
            return new Set([
                'call', 'function_definition', 'class_definition', 'import_statement',
                'import_from_statement', 'assignment', 'attribute', 'subscript',
                'decorated_definition', 'decorator',
            ]);
        case 'javascript':
        case 'typescript':
        case 'tsx':
            return new Set([
                'call_expression', 'new_expression', 'class_declaration', 'function_declaration',
                'arrow_function', 'method_definition', 'variable_declaration', 'lexical_declaration',
                'import_statement', 'export_statement', 'member_expression', 'assignment_expression',
                // JSX node types — tree-sitter-tsx grammar (.tsx/.jsx routing)
                'jsx_element', 'jsx_self_closing_element', 'jsx_opening_element',
                'jsx_attribute', 'jsx_expression',
                // buildCFG containers (3.172.0 T2-A) — the two below are legacy
                // tree-sitter-javascript node types for anonymous / expression
                // functions; declaring them here lets `collectAllNodes` populate
                // the cache in the same pass so `buildCFG` skips its per-type walk.
                'function', 'function_expression',
            ]);
        case 'bash':
            return new Set([
                'command', 'function_definition', 'variable_assignment', 'declaration_command',
                'if_statement', 'for_statement', 'c_style_for_statement', 'while_statement',
            ]);
        case 'html':
        case 'vue':
            return new Set([
                'element', 'script_element', 'style_element', 'attribute',
                'start_tag', 'self_closing_tag', 'text',
            ]);
        case 'go':
            return new Set([
                'call_expression', 'function_declaration', 'method_declaration',
                'package_clause', 'import_declaration', 'import_spec',
                'var_declaration', 'short_var_declaration', 'assignment_statement',
                'type_declaration', 'if_statement', 'for_statement',
                'return_statement', 'defer_statement', 'go_statement',
                'selector_expression', 'identifier',
            ]);
        case 'csharp':
            // Superset of the Java default (shared: class/method/constructor/field/
            // import) plus the C#-only `buildCSharpCFG` containers, so
            // `collectAllNodes` populates the cache in one pass and `buildCSharpCFG`
            // skips its per-type `findNodes` walk on every C# file.
            return new Set([
                'method_invocation', 'object_creation_expression', 'class_declaration',
                'method_declaration', 'constructor_declaration', 'field_declaration',
                'import_declaration', 'interface_declaration', 'enum_declaration',
                'package_declaration', 'local_variable_declaration',
                // buildCSharpCFG method-like containers
                'destructor_declaration', 'operator_declaration',
                'local_function_statement', 'accessor_declaration',
            ]);
        default:
            // Java default. `method_declaration` / `constructor_declaration` /
            // `import_declaration` are reused by `buildCFG` and `extractImports`
            // (3.172.0 T2-A/T2-C) so the cache is populated once.
            // `package_declaration` / `local_variable_declaration` added in
            // 3.173.0 (T2-D) — `buildResolutionContext` in extractors/calls.ts
            // queries both at tree-root scope; without cache membership each
            // query fell back to a full-tree `findNodes` walk per file.
            // `explicit_constructor_invocation` (`super(…)` / `this(…)`) is read by
            // `extractCalls` under `navigationTypes`; `method_reference` by
            // `extractCalls` always.
            return new Set([
                'method_invocation', 'object_creation_expression', 'class_declaration',
                'method_declaration', 'constructor_declaration', 'field_declaration',
                'import_declaration', 'interface_declaration', 'enum_declaration',
                'package_declaration', 'local_variable_declaration',
                'explicit_constructor_invocation', 'method_reference',
            ]);
    }
}
// ---------------------------------------------------------------------------
// Project-profile resolver helper
// ---------------------------------------------------------------------------
/**
 * Build a `ProfileResolver` from the caller-supplied `projectProfile`
 * option. Three forms are supported (see `AnalyzerOptions.projectProfile`):
 *
 *  - `undefined` → every file resolves to `'unknown'` (no profile-conditional
 *    transform applied; preserves 3.105.0 behavior).
 *  - single `ProjectProfile` string → every file resolves to that profile.
 *  - `Map<file, ProjectProfile>` → per-file lookup; files missing from the
 *    map fall back to `'unknown'`.
 *
 * Added in circle-ir 3.106.0 (#169). See `docs/ARCHITECTURE.md` ADR-008.
 */
function makeProfileResolver(p) {
    if (p === undefined)
        return () => 'unknown';
    if (typeof p === 'string')
        return () => p;
    return (file) => p.get(file) ?? 'unknown';
}
/**
 * Compute a per-scan rollup of resolved `ProjectProfile` values across a
 * set of per-file analyses. Returns `null` if none of the analyses carry
 * a `meta.projectProfile` field (i.e. the caller did not supply
 * `options.projectProfile`).
 *
 * Buckets:
 *  - `byShape` counts the leading `ProjectShape` segment (or `'unknown'`)
 *  - `byEnv`   counts the trailing `ProjectEnv` segment (or `'unknown'`)
 *  - `totalFiles` is the total number of analyzed files
 *
 * Added in circle-ir 3.150.1 (#235). See `docs/ARCHITECTURE.md` ADR-008.
 */
function computeProjectProfileSummary(fileAnalyses) {
    const byShape = {
        library: 0, application: 0, cli: 0, server: 0, plugin: 0, unknown: 0,
    };
    const byEnv = {
        production: 0, dev: 0, sample: 0, benchmark: 0, test: 0, unknown: 0,
    };
    for (const { analysis } of fileAnalyses) {
        const profile = analysis.meta.projectProfile ?? 'unknown';
        if (profile === 'unknown') {
            byShape.unknown += 1;
            byEnv.unknown += 1;
            continue;
        }
        const slash = profile.indexOf('/');
        const shape = profile.slice(0, slash);
        const env = profile.slice(slash + 1);
        byShape[shape] += 1;
        byEnv[env] += 1;
    }
    return { byShape, byEnv, totalFiles: fileAnalyses.length };
}
// ---------------------------------------------------------------------------
// Main analysis function
// ---------------------------------------------------------------------------
/**
 * Analyze source code and produce Circle-IR output.
 */
/**
 * Longest single line in `code`, by a single O(n) scan (no split — a huge
 * array-spread would risk a stack overflow on a one-line bundle). cognium-dev#460.
 */
function longestLineLength(code) {
    let max = 0, start = 0;
    for (let i = 0; i < code.length; i++) {
        if (code.charCodeAt(i) === 10 /* \n */) {
            if (i - start > max)
                max = i - start;
            start = i + 1;
        }
    }
    if (code.length - start > max)
        max = code.length - start;
    return max;
}
// A single line longer than this is minified / generated, not hand-written
// source; taint analysis of it is both pathological (O(line²)) and valueless.
const MAX_ANALYZABLE_LINE_LENGTH = 10_000;
/**
 * Replace each line longer than {@link MAX_ANALYZABLE_LINE_LENGTH} with an
 * empty line, preserving the newline so later lines keep their numbers.
 * A file that is one enormous line becomes empty (#460). A hand-written
 * file with one oversized literal keeps every other line (#593).
 */
function neutralizeOverlongLines(code) {
    if (longestLineLength(code) <= MAX_ANALYZABLE_LINE_LENGTH) {
        return { code, dropped: 0 };
    }
    let out = '';
    let start = 0;
    let dropped = 0;
    for (let i = 0; i <= code.length; i++) {
        if (i !== code.length && code.charCodeAt(i) !== 10)
            continue;
        if (i - start > MAX_ANALYZABLE_LINE_LENGTH)
            dropped++;
        else if (i > start)
            out += code.slice(start, i);
        if (i < code.length)
            out += '\n';
        start = i + 1;
    }
    return { code: out, dropped };
}
/**
 * Thrown by `analyze()` when `AnalyzerOptions.fileTimeoutMs` is set and the
 * file's analysis passes it (cognium-dev#1007).
 */
export class AnalysisTimeoutError extends Error {
    file;
    elapsedMs;
    phase;
    constructor(file, elapsedMs, phase) {
        super(`analysis of ${file} timed out after ${elapsedMs}ms (at ${phase})`);
        this.name = 'AnalysisTimeoutError';
        this.file = file;
        this.elapsedMs = elapsedMs;
        this.phase = phase;
    }
}
export async function analyze(code, filePath, language, options = {}) {
    return analyzeKeepingTree(code, filePath, language, options);
}
/**
 * `analyze()`, handing the file's syntax tree to `keep` when the whole file
 * was parsed as written (no over-long line blanked). `keep` returns true to
 * take the tree over (the caller then disposes it); otherwise it is disposed
 * here as usual.
 */
async function analyzeKeepingTree(code, filePath, language, options, keep) {
    options.onFileStart?.(filePath);
    try {
        return await analyzeFile(code, filePath, language, options, keep);
    }
    finally {
        options.onFileEnd?.(filePath);
    }
}
async function analyzeFile(code, filePath, language, options, keep) {
    if (!initialized) {
        await initAnalyzer(options);
    }
    const fileTimeoutMs = options.fileTimeoutMs ?? 0;
    // Wall-clock via Date.now(): --file-timeout-ms and --cross-file-budget-ms are wall-clock, so a scan with either one set can change between identical runs when the host is busy. Reproducible or CI-gated scans should leave both at 0 (cognium CLI flag help).
    const fileDeadline = fileTimeoutMs > 0 ? Date.now() + fileTimeoutMs : 0;
    // Markup preprocessor path (HTML + Vue SFC) — extract scripts and
    // delegate to the JS/TS analyzer. Vue SFCs are HTML-syntax-wrapped, so
    // the tree-sitter-html grammar parses `<template>` / `<script>` /
    // `<style>` blocks identically. (cognium-dev #184 sprint 1 of 2 —
    // adds .vue routing; template-attribute sinks like v-html land in
    // the follow-up sprint.)
    if (language === 'html' || language === 'vue') {
        return analyzeMarkupFile(code, filePath, options, language);
    }
    // JSX/TSX routing: tree-sitter-typescript does NOT parse JSX. Route
    // `.tsx`/`.jsx` files to the sibling `tree-sitter-tsx` grammar (loaded
    // from `tree-sitter-tsx.wasm`) which is a JSX-aware superset. We keep
    // `language` as 'javascript'/'typescript' so all downstream extractors
    // and passes treat the tree the same way; only the grammar used to
    // produce the tree differs. (cognium-dev #88.2)
    //
    // `'tsx'` is also a public `SupportedLanguage` value, so a caller doing its
    // own extension detection can legally pass it — and that used to bypass this
    // whole design. Every `languages: ['javascript', 'typescript']` scope (134
    // sinks, 27 sources) and every `language === 'typescript'` pass gate omits
    // `'tsx'`, so the file parsed cleanly and then reported almost nothing: on a
    // handler with an exec, an innerHTML write and a redirect, `'typescript'`
    // yields 4 flows and `'tsx'` yielded 0. It failed silently, which is the
    // worst shape for it to fail in. Normalising here makes the value harmless
    // instead of quietly destructive. The CLI already maps `.tsx` →
    // `'typescript'`, so scans through it were never affected.
    let parseGrammar = language;
    if (language === 'tsx') {
        parseGrammar = 'tsx';
        language = 'typescript';
    }
    if (language === 'javascript' || language === 'typescript') {
        const lower = filePath.toLowerCase();
        if (lower.endsWith('.tsx') || lower.endsWith('.jsx')) {
            parseGrammar = 'tsx';
        }
    }
    // #593 — blank only the over-long lines, then analyse what remains. Doing
    // this before parse means a 73 KB one-line bundle (#460) never reaches the
    // DFG, and a sibling sink on the next line still does.
    const neutralized = neutralizeOverlongLines(code);
    // The tree of edited text is not the file's: nobody else may take it.
    if (neutralized.dropped > 0)
        keep = undefined;
    if (neutralized.dropped > 0) {
        logger.warn('Neutralized over-long lines before analysis', {
            filePath, language, droppedLines: neutralized.dropped,
        });
        code = neutralized.code;
    }
    logger.debug('Analyzing file', { filePath, language, parseGrammar, codeLength: code.length });
    // #254: opt-in sub-phase timing for the parse+graph bucket. Reuses the
    // same `__circleIrPassTiming` global as AnalysisPipeline (see
    // graph/analysis-pass.ts:127). Emits `[phase-timing] <phase> <ms>ms file=<path>`
    // to stderr. Browser-safe (no `process` access). Zero cost when disabled.
    const phaseTimingEnabled = globalThis.__circleIrPassTiming === true;
    const phaseStart = () => (phaseTimingEnabled ? Date.now() : 0);
    const phaseEnd = (label, t0) => {
        if (!phaseTimingEnabled)
            return;
        // eslint-disable-next-line no-console
        console.error(`[phase-timing] ${label} ${Date.now() - t0}ms file=${filePath}`);
    };
    // Parse the code. The Tree holds tree-sitter WASM memory; we MUST dispose
    // it before returning, otherwise the WASM heap grows unboundedly across
    // many analyze() calls in the same process (issue #16).
    // #1007: the per-file limit is also checked after each extraction phase
    // below. On Bash those phases (types, DFG, node collection, imports) are
    // about half the time, and before this the first check after parsing was
    // the first pipeline pass, so a file could overrun its limit by that much.
    const checkDeadline = (phase) => {
        if (fileDeadline > 0 && Date.now() > fileDeadline) {
            throw new AnalysisTimeoutError(filePath, Date.now() - (fileDeadline - fileTimeoutMs), phase);
        }
    };
    // #1307: C and C++ are `SupportedLanguage` values with no bundled grammar.
    // Report the file as unsupported instead of throwing ENOENT on the wasm.
    if (!hasGrammar(parseGrammar)) {
        return unsupportedLanguageIR(code, filePath, language);
    }
    const tParse = phaseStart();
    const tree = await parse(code, parseGrammar);
    phaseEnd('parse', tParse);
    let analysed = false;
    try {
        if (fileDeadline > 0 && Date.now() > fileDeadline) {
            throw new AnalysisTimeoutError(filePath, Date.now() - (fileDeadline - fileTimeoutMs), 'parse');
        }
        logger.trace('Parsed AST', { rootNodeType: tree.rootNode.type });
        // Issue #27: surface parse health to the caller. Tree-sitter happily
        // returns a Tree object for files it can't fully grok (it inserts
        // ERROR / MISSING nodes and recovers), so downstream silence is not a
        // signal that the file parsed cleanly. Compute the report once here and
        // attach it to the IR so consumers can distinguish "no findings" from
        // "no findings because the parser dropped half the file".
        const tParseStatus = phaseStart();
        const parseStatus = extractParseStatus(tree);
        phaseEnd('extractParseStatus', tParseStatus);
        checkDeadline('extractParseStatus');
        if (parseStatus.has_errors) {
            logger.warn('Partial parse — IR may be incomplete', {
                filePath,
                language,
                errorCount: parseStatus.error_count,
                firstErrorLine: parseStatus.error_locations[0]?.line,
            });
        }
        // Collect all node types in a single traversal for better performance
        const tCollect = phaseStart();
        const nodeCache = collectAllNodes(tree.rootNode, getNodeTypesForLanguage(language));
        phaseEnd('collectAllNodes', tCollect);
        checkDeadline('collectAllNodes');
        // Extract all IR components
        const tMeta = phaseStart();
        const meta = extractMeta(code, tree, filePath, language);
        // #235 (3.150.1) — surface the resolved ProjectProfile on per-file meta
        // when the caller supplied one, so downstream consumers can see the exact
        // profile the ADR-008 transform used. Absent when the caller did not pass
        // `options.projectProfile` (preserves 3.150.0 behavior).
        if (options.projectProfile !== undefined) {
            meta.projectProfile = makeProfileResolver(options.projectProfile)(filePath);
        }
        phaseEnd('extractMeta', tMeta);
        checkDeadline('extractMeta');
        // cognium-dev#460 — residual backstop. Over-long lines are already blanked
        // above; this still returns a minimal IR if one remains, so a minified
        // bundle cannot reach the super-linear DFG. A file whose only long line was
        // blanked is analysed normally (#593).
        if (longestLineLength(code) > MAX_ANALYZABLE_LINE_LENGTH) {
            logger.warn('Skipping analysis of a minified / single-line file', {
                filePath, language, codeLength: code.length,
            });
            return {
                meta, types: [], calls: [], cfg: { blocks: [], edges: [] },
                dfg: { defs: [], uses: [], chains: [] },
                taint: { sources: [], sinks: [], sanitizers: [] },
                imports: [], exports: [], unresolved: [], enriched: {},
                metrics: { file: filePath, metrics: [] },
                parse_status: parseStatus,
            };
        }
        const tTypes = phaseStart();
        let types;
        if (parseGrammar === 'typescript') {
            const { hasExportTailProgramError } = await import('./core/ts-grammar-workarounds.js');
            const { extractTypeScriptTypesWithExportRecovery } = await import('./core/extractors/types.js');
            if (hasExportTailProgramError(tree.rootNode)) {
                types = await extractTypeScriptTypesWithExportRecovery(tree, nodeCache, code, 'typescript');
            }
            else {
                types = extractTypes(tree, nodeCache, language, { navigationTypes: options.navigationTypes });
            }
        }
        else {
            types = extractTypes(tree, nodeCache, language, { navigationTypes: options.navigationTypes });
        }
        // cognium-dev#1307 — keep the declarations a partial parse folded into an
        // ERROR node (JS / TS) or into an unclosed method body (Java).
        if (parseStatus.has_errors) {
            const { recoverPartialParseTypes } = await import('./core/partial-parse-recovery.js');
            types = await recoverPartialParseTypes(tree, code, language, parseGrammar, types, {
                navigationTypes: options.navigationTypes,
            });
        }
        phaseEnd('extractTypes', tTypes);
        checkDeadline('extractTypes');
        const tCalls = phaseStart();
        const calls = extractCalls(tree, nodeCache, language, {
            navigationTypes: options.navigationTypes,
            overloadedMethodNames: language === 'java' ? javaOverloadedMethodNames(types) : undefined,
        });
        phaseEnd('extractCalls', tCalls);
        checkDeadline('extractCalls');
        const tImports = phaseStart();
        const imports = extractImports(tree, language, nodeCache);
        phaseEnd('extractImports', tImports);
        checkDeadline('extractImports');
        const tExports = phaseStart();
        if (options.declarationDetail && (language === 'typescript' || language === 'javascript'))
            enrichTsDeclarations(tree, types);
        const exports = (options.declarationDetail && (language === 'typescript' || language === 'javascript') ? extractTsExports(types) : null)
            ?? extractExports(types);
        phaseEnd('extractExports', tExports);
        checkDeadline('extractExports');
        const tCFG = phaseStart();
        const cfg = buildCFG(tree, language, nodeCache);
        phaseEnd('buildCFG', tCFG);
        checkDeadline('buildCFG');
        const tDFG = phaseStart();
        const dfg = buildDFG(tree, nodeCache, language);
        phaseEnd('buildDFG', tDFG);
        checkDeadline('buildDFG');
        const tRuntime = phaseStart();
        const runtimeRegistrations = extractRuntimeRegistrations(tree, nodeCache, language, imports);
        phaseEnd('extractRuntimeRegistrations', tRuntime);
        checkDeadline('extractRuntimeRegistrations');
        // Build CodeGraph once — shared across all passes.
        // JS/TS: the syntax-tree facts the database-read and remote-response rules share.
        const storedContent = language === 'javascript' || language === 'typescript' ? jsStoredContentIndex(tree.rootNode, code) : undefined;
        // Taint is empty at construction time; sources/sinks/sanitizers are populated by passes.
        const tGraph = phaseStart();
        const graph = new CodeGraph({
            meta, types, calls, cfg, dfg,
            taint: { sources: [], sinks: [], sanitizers: [] },
            imports, exports, unresolved: [], enriched: {},
        });
        graph.taintBarrierDefIds = new Set([
            ...scalarDerivedDefIds(dfg.defs, code, language),
            ...boundedMakeDefIds(dfg.defs, code, language),
            ...preparedStatementWriteMetadataDefIds(dfg.defs, code, language),
            ...constTableLookupDefIds(dfg.defs, code, language),
            ...honoEnvDefIds(dfg.defs, dfg.uses, code, language),
            ...jsParameterisedReadDefIds(dfg.defs, storedContent, language),
        ]);
        phaseEnd('buildCodeGraph', tGraph);
        checkDeadline('buildCodeGraph');
        const config = options.taintConfig ?? getDefaultConfig();
        // Build the analysis pipeline with configurable pass options
        const disabledPasses = new Set(options.disabledPasses ?? []);
        const passOpts = options.passOptions ?? {};
        const pipeline = new AnalysisPipeline();
        // Core taint analysis passes (always enabled)
        pipeline.add(new TaintMatcherPass());
        pipeline.add(new ConstantPropagationPass(tree));
        pipeline.add(new LanguageSourcesPass(storedContent));
        // cognium-dev #138: tags sources with constant/spi/demoPath booleans;
        // consumed by findings.ts:sourceSemanticsAllowed (via
        // TaintPropagationPass) and by scan-secrets-pass demo-path downgrade.
        // Guarded on disabledPasses so users can opt out.
        if (!disabledPasses.has('source-semantics'))
            pipeline.add(new SourceSemanticsPass());
        // cognium-dev #236: under `library/*` project profile, drop
        // speculative `interprocedural_param` / `constructor_field` sources
        // before flow generation so `external_taint_escape` (CWE-668) and
        // other `interprocedural_param → *` flows are never emitted. Reads
        // `graph.ir.meta.projectProfile` (populated in 3.150.1 via #235).
        // No-op when profile is absent, `'unknown'`, or non-library shape.
        // cognium-dev #241 Java: scan MyBatis @Select/@Update/@Insert/@Delete
        // annotation bodies for `${varname}` interpolation and emit synthetic
        // `sql_injection` sinks on the call sites of the annotated Mapper
        // methods. Runs before SinkFilterPass so the four-stage FP-elimination
        // filter sees the added sinks. Java-only; no-op on other languages.
        if (!disabledPasses.has('mybatis-annotation-sql-sink'))
            pipeline.add(new MyBatisAnnotationSqlSinkPass());
        pipeline.add(new SinkFilterPass(options.javaOpensResponseStream === true, language === 'javascript' || language === 'typescript' ? jsResponseDataSinkLines(tree.rootNode, code) : undefined));
        // cognium-dev #139 Tier A: drops sinks whose SinkType label disagrees
        // with the curated <Class>#<method> registry (configs/sink-semantics.json).
        // Runs after SinkFilterPass so upstream FP suppressions have already fired,
        // and before TaintPropagationPass so flow generators never see dropped sinks.
        if (!disabledPasses.has('sink-semantics'))
            pipeline.add(new SinkSemanticsPass());
        // cognium-dev #258: drops `deserialization` sinks defused by library
        // configuration — Fastjson `*_noneautotype` build (from
        // AnalyzerOptions.dependencyContext.java.pomXml), Jackson polymorphism
        // not enabled in-file, SnakeYAML SafeConstructor in-file. Java-only.
        // Runs after SinkSemanticsPass so its curated drops fire first, and
        // before TaintPropagationPass so flow generators never see the
        // dropped sinks. Each sub-gate is defensive: on missing signal it
        // defaults to *do not drop* (the sink continues to fire).
        if (!disabledPasses.has('deserialization-safety-gate'))
            pipeline.add(new DeserializationSafetyGatePass(options.dependencyContext));
        // cognium-dev #267: drops `prompt_injection` (CWE-1427) sinks whose
        // untrusted content is placed safely — delimited or role-separated user
        // input, not mixed into the instruction channel. Removes the safe-mirror
        // FP on OWASP-LLM LLM01 probe pairs while keeping genuine flows
        // (untrusted concatenated into instructions / in a system role). Runs
        // before TaintPropagationPass so flow generators never see a dropped sink.
        if (!disabledPasses.has('prompt-injection-safety-gate'))
            pipeline.add(new PromptInjectionSafetyGatePass());
        // cognium-dev #267: OPT-IN, off-by-default. Seeds function parameters as
        // untrusted sources inside functions with a prompt_injection sink, for
        // library/agent code whose untrusted entry is a bare param. Gated by
        // `options.speculativeParamSources` (unset on the precision benchmarks).
        // Runs after the prompt gate (final sink set) and before flow generation.
        pipeline.add(new SpeculativePromptParamSourcePass(options.speculativeParamSources === true));
        // cognium-dev #162 Option B: drops Java reflection `code_injection`
        // sinks in files that declare `main(String[])` AND carry no
        // web-framework Tier-1 signal (annotation OR supertype OR method
        // annotation). Same trust-boundary reasoning as `javac` / `java -jar`:
        // the user IS the CLI. Runs after SinkSemanticsPass so its curated
        // drops fire first, and before TaintPropagationPass so flow
        // generators never see the dropped sinks.
        if (!disabledPasses.has('cli-main-reflection-suppress'))
            pipeline.add(new CliMainReflectionSuppressPass());
        // cognium-dev #232: under `library/*` project profile, drop the
        // entire `log_injection` (CWE-117) sink class before flow generation.
        // Rationale: CWE-117 requires a downstream log-viewer executing
        // content — an application-integration concern, not a library defect.
        // Empirically ~10% of H+C findings on Tier 2 library repos are
        // `log_injection` (cognium-ai#189 §1). Sink-side companion to #236
        // (source-side drop). Reads `graph.ir.meta.projectProfile` (#235).
        // No-op when profile is absent, `'unknown'`, or non-library shape.
        if (!disabledPasses.has('library-profile-sink-gate'))
            pipeline.add(new LibraryProfileSinkGatePass());
        // cognium-dev #244: under `library/*` project profile, drop `xss`
        // (CWE-79) sinks whose simple-name receiver class is on a curated
        // non-HTML-output denylist (`StringBuilder`, `PrintStream`,
        // `HttpSession`, `HttpRequest`, jedis wire-writers, JSON parsers,
        // Loggers, Zuul `RequestContext`, Sentinel `Context`). Runs after
        // #112 so the sink list is already free of `log_injection` sinks;
        // runs before `TaintPropagationPass` so flow generators never see
        // the dropped sinks. Empirically drops 507 H+C FPs across the 10-repo
        // Tier 2 cohort (cognium-ai#189 §3, 2026-07).
        if (!disabledPasses.has('library-profile-xss-gate'))
            pipeline.add(new LibraryProfileXssGatePass());
        // cognium-dev #236 / #288: under `library/*`, drop the speculative
        // `interprocedural_param` / `constructor_field` sources.
        //
        // Ordering is load-bearing in BOTH directions:
        //   - AFTER `SinkFilterPass`, because the authoritative source list is that
        //     pass's result. `graph.ir.taint.sources` is never populated (the graph
        //     is constructed with empty taint arrays), so the original registration
        //     ahead of `SinkFilterPass` filtered an empty array and did nothing.
        //   - BEFORE `TaintPropagationPass`, because that is where flows are
        //     generated from `SinkFilterResult.sources`. Gating any later leaves
        //     flows alive that cite a source type no longer present in `sources[]`.
        //     Placing it before `InterproceduralPass` is NOT sufficient — the flows
        //     already exist by then. (#288)
        // No-op when profile is absent, `'unknown'`, or non-library shape.
        if (!disabledPasses.has('library-profile-source-gate'))
            pipeline.add(new LibraryProfileSourceGatePass());
        pipeline.add(new TaintPropagationPass());
        pipeline.add(new InterproceduralPass({
            enableEntryPointGate: options.enableEntryPointGate ?? true,
        }));
        // cognium-dev #292: drop flows whose only source is a bare function
        // parameter (`interprocedural_param`) unless `speculativeParamSources` is
        // set — the default path honours the #267 opt-in contract for every sink
        // type, not only the prompt seeding. Java / C# and recognised framework
        // handlers are exempt (see the pass header). Runs post-InterproceduralPass
        // so it filters the authoritative flow list; sources are left intact.
        if (!disabledPasses.has('param-source-flow-gate'))
            pipeline.add(new ParamSourceFlowGatePass(options.speculativeParamSources === true));
        // Python log_injection: drop flows that reach the log call only as len(x),
        // json.dumps(x) or the keys of a **kwargs dict (value shape, not content).
        if (!disabledPasses.has('value-shape-flow-gate'))
            pipeline.add(new ValueShapeFlowGatePass());
        // cognium-dev #245 RC1 (belt-and-suspenders): under `library/*`
        // profile, drop CWE-22 (`path_traversal`) flows whose source shape
        // is `interprocedural_param` / `constructor_field` — the same
        // speculative shapes `LibraryProfileSourceGatePass` (#236) already
        // drops from `graph.ir.taint.sources`. Belt-and-suspenders because
        // 170/246 CWE-22 H+C findings on the Tier 2 10-repo cohort
        // (cognium-ai#189 §4) carried an `interprocedural_param` source
        // with empty `source.code`. Runs post-`InterproceduralPass` so it
        // filters the authoritative `taint.flows` list. No-op when profile
        // is absent, `'unknown'`, or non-library shape.
        if (!disabledPasses.has('library-profile-cwe22-path-gate'))
            pipeline.add(new LibraryProfileCwe22PathGatePass());
        // Secret scanner runs after LanguageSourcesPass so the legacy Bash
        // `hardcoded-credential` findings are already in the dedup buffer.
        if (!disabledPasses.has('scan-secrets'))
            pipeline.add(new ScanSecretsPass());
        // cognium-dev #264 Python receiver-taint: emits format_string
        // (CWE-134) findings for Python `.format(...)` calls whose
        // receiver appears in the constant-propagation tainted set.
        // Direct-finding emission (not sink emission) — no downstream flow
        // generation needed since the tainted set implicitly encodes the
        // source-to-receiver trace. Python-only; no-op on other languages.
        if (!disabledPasses.has('python-receiver-taint-format'))
            pipeline.add(new PythonReceiverTaintFormatPass());
        // Optional passes — can be disabled via disabledPasses
        if (!disabledPasses.has('dead-code'))
            pipeline.add(new DeadCodePass());
        if (!disabledPasses.has('missing-await'))
            pipeline.add(new MissingAwaitPass());
        if (!disabledPasses.has('n-plus-one'))
            pipeline.add(new NPlusOnePass());
        if (!disabledPasses.has('missing-public-doc'))
            pipeline.add(new MissingPublicDocPass());
        if (!disabledPasses.has('todo-in-prod'))
            pipeline.add(new TodoInProdPass());
        if (!disabledPasses.has('string-concat-loop'))
            pipeline.add(new StringConcatLoopPass());
        if (!disabledPasses.has('sync-io-async'))
            pipeline.add(new SyncIoAsyncPass());
        if (!disabledPasses.has('unchecked-return'))
            pipeline.add(new UncheckedReturnPass());
        if (!disabledPasses.has('null-deref'))
            pipeline.add(new NullDerefPass());
        if (!disabledPasses.has('resource-leak'))
            pipeline.add(new ResourceLeakPass());
        if (!disabledPasses.has('variable-shadowing'))
            pipeline.add(new VariableShadowingPass());
        if (!disabledPasses.has('leaked-global'))
            pipeline.add(new LeakedGlobalPass());
        if (!disabledPasses.has('unused-variable'))
            pipeline.add(new UnusedVariablePass());
        if (!disabledPasses.has('dependency-fan-out'))
            pipeline.add(new DependencyFanOutPass(passOpts.dependencyFanOut));
        if (!disabledPasses.has('stale-doc-ref'))
            pipeline.add(new StaleDocRefPass());
        if (!disabledPasses.has('infinite-loop'))
            pipeline.add(new InfiniteLoopPass());
        if (!disabledPasses.has('deep-inheritance'))
            pipeline.add(new DeepInheritancePass());
        if (!disabledPasses.has('redundant-loop-computation'))
            pipeline.add(new RedundantLoopPass());
        if (!disabledPasses.has('unbounded-collection'))
            pipeline.add(new UnboundedCollectionPass(passOpts.unboundedCollection));
        if (!disabledPasses.has('serial-await'))
            pipeline.add(new SerialAwaitPass());
        if (!disabledPasses.has('react-inline-jsx'))
            pipeline.add(new ReactInlineJsxPass());
        if (!disabledPasses.has('swallowed-exception'))
            pipeline.add(new SwallowedExceptionPass());
        if (!disabledPasses.has('broad-catch'))
            pipeline.add(new BroadCatchPass());
        if (!disabledPasses.has('unhandled-exception'))
            pipeline.add(new UnhandledExceptionPass());
        if (!disabledPasses.has('double-close'))
            pipeline.add(new DoubleClosePass());
        if (!disabledPasses.has('use-after-close'))
            pipeline.add(new UseAfterClosePass());
        if (!disabledPasses.has('cleanup-verify'))
            pipeline.add(new CleanupVerifyPass());
        if (!disabledPasses.has('missing-override'))
            pipeline.add(new MissingOverridePass());
        if (!disabledPasses.has('unused-interface-method'))
            pipeline.add(new UnusedInterfaceMethodPass());
        if (!disabledPasses.has('blocking-main-thread'))
            pipeline.add(new BlockingMainThreadPass());
        if (!disabledPasses.has('excessive-allocation'))
            pipeline.add(new ExcessiveAllocationPass());
        if (!disabledPasses.has('missing-stream'))
            pipeline.add(new MissingStreamPass());
        if (!disabledPasses.has('god-class'))
            pipeline.add(new GodClassPass());
        if (!disabledPasses.has('naming-convention'))
            pipeline.add(new NamingConventionPass(passOpts.namingConvention));
        if (!disabledPasses.has('security-headers'))
            pipeline.add(new SecurityHeadersPass(passOpts.securityHeaders));
        if (!disabledPasses.has('spring4shell'))
            pipeline.add(new Spring4ShellPass());
        if (!disabledPasses.has('insecure-cookie'))
            pipeline.add(new InsecureCookiePass());
        if (!disabledPasses.has('weak-hash'))
            pipeline.add(new WeakHashPass());
        if (!disabledPasses.has('weak-crypto'))
            pipeline.add(new WeakCryptoPass());
        if (!disabledPasses.has('weak-random'))
            pipeline.add(new WeakRandomPass());
        if (!disabledPasses.has('weak-password-hash'))
            pipeline.add(new WeakPasswordHashPass());
        if (!disabledPasses.has('weak-password-encoding'))
            pipeline.add(new WeakPasswordEncodingPass());
        if (!disabledPasses.has('plaintext-password-storage'))
            pipeline.add(new PlaintextPasswordStoragePass());
        if (!disabledPasses.has('cleartext-credential-transport'))
            pipeline.add(new CleartextCredentialTransportPass());
        if (!disabledPasses.has('tls-verify-disabled'))
            pipeline.add(new TlsVerifyDisabledPass());
        if (!disabledPasses.has('module-side-effect'))
            pipeline.add(new ModuleSideEffectPass());
        if (!disabledPasses.has('cache-no-vary'))
            pipeline.add(new CacheNoVaryPass());
        if (!disabledPasses.has('jwt-verify-disabled'))
            pipeline.add(new JwtVerifyDisabledPass());
        if (!disabledPasses.has('sensitive-data-in-log'))
            pipeline.add(new SensitiveDataInLogPass());
        if (!disabledPasses.has('redos-regex-literal'))
            pipeline.add(new RedosRegexLiteralPass());
        if (!disabledPasses.has('hardcoded-secret-argument'))
            pipeline.add(new HardcodedSecretArgumentPass());
        if (!disabledPasses.has('missing-auth-middleware'))
            pipeline.add(new MissingAuthMiddlewarePass());
        if (!disabledPasses.has('prototype-pollution'))
            pipeline.add(new PrototypePollutionPass());
        if (!disabledPasses.has('csrf-protection-disabled'))
            pipeline.add(new CsrfProtectionDisabledPass());
        if (!disabledPasses.has('csrf-samesite-none-session'))
            pipeline.add(new CsrfSameSiteNoneSessionPass());
        if (!disabledPasses.has('xml-entity-expansion'))
            pipeline.add(new XmlEntityExpansionPass());
        if (!disabledPasses.has('mass-assignment'))
            pipeline.add(new MassAssignmentPass());
        if (!disabledPasses.has('info-disclosure-stacktrace'))
            pipeline.add(new InfoDisclosureStacktracePass());
        if (!disabledPasses.has('unrestricted-file-upload'))
            pipeline.add(new UnrestrictedFileUploadPass());
        if (!disabledPasses.has('missing-sanitizer-gate'))
            pipeline.add(new MissingSanitizerGatePass());
        if (!disabledPasses.has('insecure-deserialization-config'))
            pipeline.add(new InsecureDeserializationConfigPass());
        // Run the pipeline
        const { results, findings } = pipeline.run(graph, code, language, config, options.resources, fileDeadline > 0 ? { deadline: fileDeadline, onExpired: (phase) => new AnalysisTimeoutError(filePath, Date.now() - (fileDeadline - fileTimeoutMs), phase) } : undefined);
        const sinkFilter = results.get('sink-filter');
        const interProc = results.get('interprocedural');
        const taint = {
            sources: sinkFilter.sources,
            sinks: [...sinkFilter.sinks, ...interProc.additionalSinks],
            sanitizers: sinkFilter.sanitizers,
            flows: interProc.additionalFlows,
            interprocedural: interProc.interprocedural,
        };
        // cognium-dev #267 (speculative, OFF by default): client-less
        // prompt-construction flows — a function that returns/assigns an
        // instruction-literal concatenated with one of its own parameters builds
        // a prompt from untrusted input even with no LLM-client call. Emitted
        // directly (no call sink for the flow generators to match), deduped
        // against existing flows. Gated by `speculativeParamSources` so the
        // precision benchmarks never see it.
        if (options.speculativeParamSources === true) {
            const existingFlowKeys = new Set((taint.flows ?? []).map(f => `${f.source_line}|${f.sink_line}|${f.sink_type}`));
            const constructionFlows = detectPromptConstructionFlows(code.split('\n'), types).filter(f => !existingFlowKeys.has(`${f.source_line}|${f.sink_line}|${f.sink_type}`));
            if (constructionFlows.length > 0) {
                taint.flows = [...(taint.flows ?? []), ...constructionFlows];
            }
        }
        // cognium-dev#999 — drop taint sinks, sources and flows that sit on a line
        // holding only a comment (doc comments quoting `JSON.parse(req.body)` and
        // the like). Line-scanning passes match raw text; the syntax tree knows the
        // line is a comment.
        const isCommentOnlyLine = makeCommentOnlyLineTest(tree.rootNode, code);
        taint.sinks = taint.sinks.filter(s => !isCommentOnlyLine(s.line));
        taint.sources = taint.sources.filter(s => !isCommentOnlyLine(s.line));
        if (taint.flows) {
            taint.flows = taint.flows.filter(f => !isCommentOnlyLine(f.sink_line) && !isCommentOnlyLine(f.source_line));
        }
        // `<a href={x}>` / `<iframe src={x}>` / `<script src={x}>` are sinks for
        // browser and URL input only, and not where the URL is checked.
        // Data an HTTP client hands back (`res.data`, `await r.json()`, React state
        // set from it) reaching an HTML or URL sink is stored XSS.
        if (language === 'javascript' || language === 'typescript') {
            const response = findJsResponseDataFlows(tree.rootNode, code, taint.sinks);
            if (response.length > 0) {
                const have = new Set((taint.flows ?? []).map(f => `${f.source_line}|${f.sink_line}|${f.sink_type}`));
                const added = response.filter(f => !have.has(`${f.source_line}|${f.sink_line}|${f.sink_type}`));
                if (added.length > 0)
                    taint.flows = [...(taint.flows ?? []), ...added];
            }
            gateJsxUrlAttributeFlows(taint, types, code, { calls, reactBlocksJavascriptUrls: reactBlocksJavascriptUrls(options.dependencyContext) });
            // Vue Router `route.path` / `fullPath` reach HTML sinks only.
            gateVueRoutePathFlows(taint, code);
        }
        // A database read is followed into an HTML response only (stored XSS), a
        // remote API response into SQL, command, path and HTML sinks; both at a
        // lower confidence than request input.
        if (language === 'javascript' || language === 'typescript')
            gateJsStoredContentFlows(taint, types, code, filePath, storedContent);
        // Express query values used as strings without a type check (CWE-1287).
        if (language === 'javascript' || language === 'typescript') {
            addUntypedQueryFlows(taint, findJsUntypedQueryFlows(code, language, { includeSpeculative: options.includeSpeculative === true }));
        }
        // Flask: a record loaded by a path id and deleted or changed with no
        // ownership check (CWE-639, speculative: only with `includeSpeculative`);
        // `form.populate_obj(record)` (CWE-915).
        if (language === 'python') {
            const authz = findFlaskAuthzFlows(tree.rootNode, code, {
                idor: options.includeSpeculative === true,
                ...(options.pythonOwnedModels ? { ownedModels: options.pythonOwnedModels } : {}),
            });
            for (const sink of authz.sinks) {
                if (!taint.sinks.some(s => s.line === sink.line && s.type === sink.type))
                    taint.sinks.push(sink);
            }
            const have = new Set((taint.flows ?? []).map(f => `${f.sink_line}|${f.sink_type}`));
            const added = authz.flows.filter(f => !have.has(`${f.sink_line}|${f.sink_type}`));
            if (added.length > 0)
                taint.flows = [...(taint.flows ?? []), ...added];
        }
        // The whole request body written by an ORM (`Model.create(req.body)`,
        // `db.update(t).set(obj)`) is mass assignment; explicit fields are not.
        if (language === 'javascript' || language === 'typescript') {
            if (taint.flows)
                taint.flows = dropFieldPickedMassAssignmentFlows(taint.flows, calls);
            const mass = findJsMassAssignment(tree.rootNode, code, options.jsOrmEvidence ? { file: filePath, evidence: options.jsOrmEvidence } : undefined);
            for (const sink of mass.sinks) {
                if (!taint.sinks.some(s => s.line === sink.line && s.type === sink.type))
                    taint.sinks.push(sink);
            }
            const have = new Set((taint.flows ?? []).filter(f => f.sink_type === 'mass_assignment').map(f => f.sink_line));
            const added = mass.flows.filter(f => !have.has(f.sink_line));
            if (added.length > 0)
                taint.flows = [...(taint.flows ?? []), ...added];
        }
        // 3.105.0 — propagate tags from `TaintSink.tags` onto every emitted
        // `TaintFlowInfo.tags` so downstream consumers (CLI, SARIF) can apply
        // policy-aware rendering. Matched by (sink_line, sink_type). Sinks
        // without tags are no-ops; existing flow.tags are preserved.
        if (taint.flows && taint.flows.length > 0 && taint.sinks.length > 0) {
            const sinkTagsByKey = new Map();
            for (const s of taint.sinks) {
                if (!s.tags || s.tags.length === 0)
                    continue;
                sinkTagsByKey.set(`${s.line}:${s.type}`, s.tags);
            }
            if (sinkTagsByKey.size > 0) {
                for (const f of taint.flows) {
                    const tags = sinkTagsByKey.get(`${f.sink_line}:${f.sink_type}`);
                    if (tags)
                        f.tags = [...new Set([...(f.tags ?? []), ...tags])];
                }
            }
        }
        // Template-engine sinks ran through the code-injection rules above; report
        // them, and the flows into them, as `template_injection` (CWE-1336).
        reportTemplateInjection(taint);
        // A path-traversal flow from the tool's own arguments (Java: `main`'s
        // `String[]`, a commons-cli option, a Mojo `@Parameter`; JS/TS: the
        // command line, `process.argv`) is tagged and reported at half its
        // confidence.
        if (language === 'java')
            markToolArgumentFlows({ meta, types, calls, imports, taint });
        if (language === 'javascript' || language === 'typescript') {
            markToolArgumentFlows({ meta, types, calls, imports, taint, dfg }, code.split('\n'));
        }
        // Python, JS/TS, Go: each flow lists the assignments that carry the value
        // from its source to its sink (`TaintFlowInfo.steps`).
        addFlowCarrierSteps({ meta, types, calls, dfg, taint }, code.split('\n'));
        const unresolved = detectUnresolved(calls, types, dfg);
        const enriched = buildEnriched(types, calls, taint.sources, taint.sinks);
        // Compute software metrics (CK suite, Halstead, composite scores)
        const metricValues = new MetricRunner().run({ meta, types, calls, cfg, dfg, taint, imports, exports, unresolved, enriched }, code, language);
        logger.debug('Analysis complete', {
            filePath,
            finalSources: taint.sources.length,
            finalSinks: taint.sinks.length,
            flows: taint.flows?.length ?? 0,
            unresolvedItems: unresolved.length,
        });
        // #145 PR B — opt-in per-file findings instrumentation. No-op unless
        // toggled via setFindingsInstrumentation(true). Strictly read-only.
        // Runs before the confidence filter + per-file cap so diagnostics observe
        // the uncapped, unfiltered stream.
        emitFindingsInstrumentation(filePath, findings, taint);
        // #153 pre-req (3.94.0) — confidence-based suppression. By default, drop
        // speculative (`confidence: 'medium' | 'low'`) findings; with
        // `options.includeSpeculative === true`, preserve the full stream for
        // downstream adjudication. Existing passes (which do not set `confidence`)
        // are treated as `'high'` and pass through unchanged.
        // cognium-dev#999 — a security finding whose line is only a comment is a
        // text match inside documentation, not code. Line 1 is exempt: file-level
        // findings (`missing-x-frame-options`, header checks) anchor there, and a
        // file often opens with a doc comment.
        const codeFindings = findings.filter(f => f.category !== 'security' || f.line <= 1 || !isCommentOnlyLine(f.line));
        const verifiedFindings = applyConfidenceFilter(codeFindings, options.includeSpeculative === true);
        // #161/#165/#168 (3.105.0) — central library-API-surface downgrade. Findings
        // carrying the `library-api-surface:caller-responsibility` tag (emitted by
        // SinkFilterPass Stages 9e/9f/9g) are downgraded to medium/warning. Non-tagged
        // findings pass through unchanged. The pre-downgrade severity is preserved
        // on each downgraded finding as `original_severity` so the profile transform
        // below can restore it under `application` profile.
        const downgradedFindings = applyLibraryApiSurfaceDowngrade(verifiedFindings);
        // #169 (3.106.0) — project-profile-conditional transform. Under `library`
        // profile, eligible tagged findings get CRIT-protected bucketing; under
        // `application` profile, tagged findings are restored to `original_severity`.
        // `unknown` (default) is a no-op. See `docs/ARCHITECTURE.md` ADR-008.
        const profiledFindings = applyProjectProfileTransform(downgradedFindings, makeProfileResolver(options.projectProfile));
        // cognium-dev #143 — note-level coalescer. Folds groups of ≥ 2
        // `level === 'note'` findings at the same (file, line) into a single
        // record, exposing the co-located rule_ids via `labels[]`. Mixed-
        // level groups (any warning/error present) pass through un-coalesced
        // so higher-severity visibility is never diminished. Idempotent when
        // rerun. Runs before the per-file finding cap so the cap sees the
        // coalesced count (not the pre-fold advisory-noise cardinality).
        const coalescedFindings = coalesceNoteLevelFindings(profiledFindings);
        // #142 defensive per-file finding cap. If a file produces more than
        // `cap` findings, drop the individual results and emit a single
        // `saturated-file` advisory in their place. Default cap = 1000;
        // `perFileFindingCap: 0` disables.
        const cappedFindings = applyPerFileFindingCap(filePath, coalescedFindings, options.perFileFindingCap ?? DEFAULT_PER_FILE_FINDING_CAP);
        // cognium-dev #913 S5 — per-file OWASP map helpers (getTheValue + map shuffle).
        if (language === 'java' && (taint.flows ?? []).some(f => f.source_type === 'plugin_param')) {
            applySingleFileJavaMapConstantCallerGate(filePath, {
                meta, types, calls, cfg, dfg, taint, imports, exports, unresolved, enriched,
            }, code.split('\n'));
        }
        analysed = true;
        return {
            meta, types, calls, cfg, dfg, taint, imports, exports, unresolved, enriched,
            findings: cappedFindings.length > 0 ? cappedFindings : undefined,
            metrics: { file: filePath, metrics: metricValues },
            runtime_registrations: runtimeRegistrations.length > 0 ? runtimeRegistrations : undefined,
            parse_status: parseStatus,
        };
    }
    finally {
        if (!(analysed && keep?.(tree)))
            disposeTree(tree);
    }
}
/**
 * Empty IR for a file whose language has no grammar (#1307), with
 * `parse_status.state: 'unsupported'` so callers can tell it apart from a
 * clean file with no findings.
 */
function unsupportedLanguageIR(code, filePath, language) {
    return {
        meta: extractMeta(code, null, filePath, language),
        types: [],
        calls: [],
        cfg: { blocks: [], edges: [] },
        dfg: { defs: [], uses: [] },
        taint: { sources: [], sinks: [] },
        imports: [],
        exports: [],
        unresolved: [],
        enriched: {},
        parse_status: {
            state: 'unsupported',
            reason: `no ${language} grammar is available`,
            success: false,
            has_errors: false,
            error_count: 0,
            error_locations: [],
        },
    };
}
// ---------------------------------------------------------------------------
// HTML preprocessor
/**
 * Cross-file paths into a JS/TS write of a whole function parameter (see
 * `findJsMassAssignment`) are mass assignment only when the caller passes the
 * whole request body for that parameter: the path must start at a request
 * body read, and the call must hand that body (or a local bound to it whole)
 * to the parameter the write persists. A caller passing `{ name: body.name }`,
 * a parse result or another request value is not reported.
 */
/**
 * For each JS/TS file whose analysis has a remote API response source: the
 * line of the call that returned the response, by line of each read of its
 * text (`remoteResponseCallLines`), read from a fresh parse of the file.
 */
async function jsRemoteResponseCallLines(fileAnalyses, sourceLines) {
    const out = new Map();
    for (const { file, analysis } of fileAnalyses) {
        const language = analysis.meta.language;
        if (language !== 'javascript' && language !== 'typescript')
            continue;
        if (!analysis.taint.sources.some(s => s.type === 'network_input' && isJsStoredContentSource(s)))
            continue;
        const lines = sourceLines.get(file);
        if (!lines)
            continue;
        const code = lines.join('\n');
        const tree = await parse(code, /\.[jt]sx$/i.test(file) ? 'tsx' : language);
        try {
            out.set(file, remoteResponseCallLines(jsStoredContentIndex(tree.rootNode, code)));
        }
        finally {
            disposeTree(tree);
        }
    }
    return out;
}
async function keepWholeBodyMassAssignmentPaths(fileAnalyses, paths, sourceLines) {
    if (!paths.some(p => p.sink.type === 'mass_assignment'))
        return paths;
    const byFile = new Map(fileAnalyses.map(f => [f.file, f.analysis]));
    const trees = new Map();
    const treeOf = async (file, language) => {
        if (trees.has(file))
            return trees.get(file) ?? null;
        const lines = sourceLines.get(file);
        const grammar = /\.[jt]sx$/i.test(file) ? 'tsx' : language === 'typescript' ? 'typescript' : 'javascript';
        const tree = lines ? await parse(lines.join('\n'), grammar) : null;
        trees.set(file, tree);
        return tree;
    };
    try {
        const kept = [];
        for (const p of paths) {
            if (p.sink.type !== 'mass_assignment') {
                kept.push(p);
                continue;
            }
            const sinkIr = byFile.get(p.sink.file);
            const sink = sinkIr?.taint.sinks.find(s => s.line === p.sink.line && s.type === 'mass_assignment' && s.location.startsWith(JS_MASS_ASSIGNMENT_SINK));
            if (!sinkIr || !sink) {
                kept.push(p);
                continue;
            }
            const callerIr = byFile.get(p.source.file);
            const lang = callerIr?.meta.language;
            if (p.source.type !== 'http_body' || !callerIr || (lang !== 'javascript' && lang !== 'typescript'))
                continue;
            const method = sinkIr.types.flatMap(t => t.methods)
                .filter(m => m.start_line <= sink.line && sink.line <= m.end_line)
                .sort((a, b) => b.start_line - a.start_line)[0];
            const param = sink.location.slice(sink.location.lastIndexOf(': ') + 2);
            const index = method ? method.parameters.findIndex(x => x.name === param) : -1;
            if (!method || index < 0)
                continue;
            const callerHops = p.hops.filter(h => h.file === p.source.file);
            const callLine = callerHops.length > 0 ? callerHops[callerHops.length - 1].line : p.source.line;
            const tree = await treeOf(p.source.file, lang);
            const whole = tree ? jsWholeBodyArgument(tree.rootNode, callLine, method.name, index) : null;
            if (!whole || whole.bag.startPosition.row + 1 !== p.source.line)
                continue;
            // The locals the body passed through on its way to the call (`const record: Account = payload`).
            const callAt = p.hops.findIndex(h => h.file === p.source.file && h.line === callLine);
            const callHop = callAt >= 0 ? p.hops[callAt] : undefined;
            if (callHop) {
                const lines = sourceLines.get(p.source.file) ?? [];
                const have = new Set(p.hops.filter(h => h.file === p.source.file).map(h => h.line));
                const added = whole.steps
                    .filter(st => !have.has(st.line) && st.line > p.source.line && st.line < callLine)
                    .map(st => ({ file: p.source.file, method: callHop.method, line: st.line, code: (lines[st.line - 1] ?? '').trim(), variable: st.name }));
                if (added.length > 0)
                    p.hops = [...p.hops.slice(0, callAt), ...added, ...p.hops.slice(callAt)];
            }
            kept.push(p);
        }
        return kept;
    }
    finally {
        for (const t of trees.values())
            disposeTree(t);
    }
}
// ---------------------------------------------------------------------------
/**
 * Analyze an HTML-grammar markup file (`.html`, `.htm`, `.xhtml`, `.vue`)
 * by extracting script blocks and event handlers, delegating JS analysis
 * to the standard pipeline, and running attribute-level security checks.
 *
 * Vue SFCs reuse this path because `<template>` / `<script>` / `<style>`
 * blocks parse identically under tree-sitter-html (cognium-dev #184).
 */
async function analyzeMarkupFile(code, filePath, options, language) {
    logger.debug('Analyzing markup file', { filePath, language, codeLength: code.length });
    // Parse with the HTML grammar (Vue SFCs are HTML-syntax-wrapped).
    const tree = await parse(code, 'html');
    try {
        const meta = extractMeta(code, tree, filePath, language);
        const htmlParseStatus = extractParseStatus(tree);
        if (htmlParseStatus.has_errors) {
            logger.warn('Partial parse — IR may be incomplete', {
                filePath,
                language,
                errorCount: htmlParseStatus.error_count,
                firstErrorLine: htmlParseStatus.error_locations[0]?.line,
            });
        }
        // Extract script blocks and event handlers
        const { scriptBlocks, eventHandlers } = extractHtmlContent(tree.rootNode);
        logger.debug('HTML extraction', {
            filePath,
            inlineScripts: scriptBlocks.filter(b => b.kind === 'inline').length,
            externalScripts: scriptBlocks.filter(b => b.kind === 'external-src').length,
            eventHandlers: eventHandlers.length,
        });
        // Analyze each inline script block via standard JS pipeline
        const scriptResults = [];
        const analyzedBlocks = [];
        for (const block of scriptBlocks) {
            if (block.kind !== 'inline' || !block.code.trim())
                continue;
            // Determine script language from type/lang attribute
            const scriptLang = block.scriptType === 'ts' || block.scriptType === 'typescript' ||
                block.scriptType === 'text/typescript'
                ? 'typescript'
                : 'javascript';
            try {
                const ir = await analyze(block.code, filePath, scriptLang, options);
                scriptResults.push({ ir, lineOffset: block.lineOffset });
                analyzedBlocks.push({ code: block.code, lang: scriptLang, lineOffset: block.lineOffset, ir });
            }
            catch (e) {
                logger.warn('Failed to analyze script block', {
                    filePath,
                    lineOffset: block.lineOffset,
                    error: e instanceof Error ? e.message : String(e),
                });
            }
        }
        // Analyze inline event handlers (wrap in synthetic function)
        for (const handler of eventHandlers) {
            const wrappedCode = `function __${handler.eventName}_handler() { ${handler.code} }`;
            try {
                const ir = await analyze(wrappedCode, filePath, 'javascript', options);
                scriptResults.push({ ir, lineOffset: handler.line });
            }
            catch (e) {
                logger.warn('Failed to analyze event handler', {
                    filePath,
                    eventName: handler.eventName,
                    line: handler.line,
                    error: e instanceof Error ? e.message : String(e),
                });
            }
        }
        // Run attribute-level security checks
        const attributeFindings = runHtmlAttributeSecurityChecks(tree.rootNode, filePath);
        // Vue-only: a `<template>` binding that writes raw HTML (`v-html`,
        // `:innerHTML`, …) is a DOM sink for its expression. Each script block is
        // re-analysed as a probe in which those bindings are sinks, and the flows
        // that reach them are reported at the template line.
        const templateFlows = [];
        const templateSinks = [];
        const templateSources = [];
        if (language === 'vue') {
            const bindings = collectVueHtmlBindings(tree.rootNode);
            for (const block of bindings.length > 0 ? analyzedBlocks : []) {
                let scriptTree = null;
                try {
                    scriptTree = await parse(block.code, block.lang);
                    for (const probe of buildVueTemplateProbes(block.code, scriptTree.rootNode, bindings)) {
                        const probeIr = await analyze(probe.code, filePath, block.lang, options);
                        const mapped = mapVueProbeFlows(probeIr, probe, block.lineOffset, block.ir);
                        templateFlows.push(...mapped.flows);
                        templateSinks.push(...mapped.sinks.filter(s => !templateSinks.some(t => t.line === s.line)));
                        templateSources.push(...mapped.sources);
                    }
                }
                catch (e) {
                    logger.warn('Failed to analyze Vue template bindings', {
                        filePath,
                        lineOffset: block.lineOffset,
                        error: e instanceof Error ? e.message : String(e),
                    });
                }
                finally {
                    disposeTree(scriptTree);
                }
            }
        }
        // Merge everything
        const result = mergeHtmlResults(meta, scriptResults, attributeFindings);
        result.parse_status = htmlParseStatus;
        // A `<script setup>` binding the template reads is used, not unused.
        if (language === 'vue' && result.findings) {
            const template = vueTemplateText(tree.rootNode, code);
            result.findings = result.findings.filter(f => {
                const name = f.rule_id === 'unused-variable' ? f.evidence?.variable : undefined;
                if (typeof name !== 'string' || !/^[A-Za-z_$][\w$]*$/.test(name))
                    return true;
                return !new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(template);
            });
            if (result.findings.length === 0)
                result.findings = undefined;
        }
        if (templateFlows.length > 0) {
            result.taint.flows = [...(result.taint.flows ?? []), ...templateFlows];
            result.taint.sinks.push(...templateSinks);
            for (const src of templateSources) {
                if (!result.taint.sources.some(s => s.line === src.line && s.type === src.type))
                    result.taint.sources.push(src);
            }
        }
        logger.debug('HTML analysis complete', {
            filePath,
            scriptBlocks: scriptResults.length,
            attributeFindings: attributeFindings.length,
            totalFindings: result.findings?.length ?? 0,
        });
        return result;
    }
    finally {
        disposeTree(tree);
    }
}
// ---------------------------------------------------------------------------
// Simplified API response format
// ---------------------------------------------------------------------------
/**
 * Analyze code and return a simplified API response format.
 */
export async function analyzeForAPI(code, filePath, language, options = {}) {
    const startTime = performance.now();
    if (!initialized) {
        await initAnalyzer(options);
    }
    const parseStart = performance.now();
    const tree = await parse(code, language);
    const parseTime = performance.now() - parseStart;
    try {
        const analysisStart = performance.now();
        const nodeCache = collectAllNodes(tree.rootNode, getNodeTypesForLanguage(language));
        const types = extractTypes(tree, nodeCache, language);
        const calls = extractCalls(tree, nodeCache, language);
        // Run constant propagation
        const constPropResult = analyzeConstantPropagation(tree, code);
        const config = options.taintConfig ?? getDefaultConfig();
        const taint = analyzeTaint(calls, types, config, undefined, language, code);
        // Filter sinks in dead code
        let filteredSinks = taint.sinks.filter(sink => !constPropResult.unreachableLines.has(sink.line));
        // Filter sinks whose arguments are proven clean (string literals, constants, etc.)
        filteredSinks = filterCleanVariableSinks(filteredSinks, calls, constPropResult.tainted, constPropResult.symbols, undefined, constPropResult.sanitizedVars, constPropResult.synchronizedLines);
        // Filter sinks wrapped by sanitizers on the same line
        filteredSinks = filterSanitizedSinks(filteredSinks, taint.sanitizers ?? [], calls, taint.sources);
        // Python: reduce XPath false-positives using forward taint propagation +
        // apostrophe-guard sanitizer detection.
        let pythonTaintedVars = new Map();
        if (language === 'python') {
            pythonTaintedVars = buildPythonTaintedVars(code);
            const pythonSanitizedVars = buildPythonSanitizedVars(code, pythonTaintedVars);
            const sourceLines = code.split('\n');
            filteredSinks = filteredSinks.filter(sink => {
                if (sink.type !== 'xpath_injection')
                    return true;
                const sinkLineText = sourceLines[sink.line - 1] ?? '';
                // cognium-dev#458 — a tainted-var key can be a Python starred parameter
                // (`*args`, `**kwargs`, `**httplib_request_kw`), and `*` is a regex
                // quantifier, so an unescaped `new RegExp(\`\\b${v}\\b\`)` throws
                // "Nothing to repeat" and (via analyzeForAPI) fails the whole project
                // closed. Escape every interpolated key before compiling. A starred key
                // never matches a `\b`-anchored sink line, so this only fixes the crash;
                // it changes no finding.
                const taintedVarOnLine = [...pythonTaintedVars.keys()].find(v => new RegExp(`\\b${escapeRegExp(v)}\\b`).test(sinkLineText));
                if (!taintedVarOnLine)
                    return false;
                if (pythonSanitizedVars.has(taintedVarOnLine))
                    return false;
                const escVar = escapeRegExp(taintedVarOnLine);
                if (new RegExp(`\\.xpath\\s*\\([^)]*\\b\\w+\\s*=\\s*\\b${escVar}\\b`).test(sinkLineText))
                    return false;
                return true;
            });
        }
        // Generate vulnerabilities from source-sink pairs
        const vulnerabilities = findVulnerabilities(taint.sources, filteredSinks, calls, constPropResult);
        // Python: detect trust boundary violations (flask.session[key] = taintedVal)
        if (language === 'python') {
            const trustViolations = findPythonTrustBoundaryViolations(code, pythonTaintedVars);
            for (const v of trustViolations) {
                const alreadyReported = vulnerabilities.some(existing => existing.sink.line === v.sinkLine && existing.type === 'trust_boundary');
                if (!alreadyReported) {
                    vulnerabilities.push({
                        type: 'trust_boundary',
                        cwe: 'CWE-501',
                        severity: 'medium',
                        source: { line: v.sourceLine, type: 'http_param' },
                        sink: { line: v.sinkLine, type: 'trust_boundary' },
                        confidence: 0.85,
                    });
                }
            }
        }
        const analysisTime = performance.now() - analysisStart;
        const totalTime = performance.now() - startTime;
        return {
            success: true,
            analysis: {
                sources: taint.sources,
                sinks: filteredSinks,
                vulnerabilities,
            },
            meta: {
                parseTimeMs: Math.round(parseTime),
                analysisTimeMs: Math.round(analysisTime),
                totalTimeMs: Math.round(totalTime),
            },
        };
    }
    finally {
        disposeTree(tree);
    }
}
// ---------------------------------------------------------------------------
// Vulnerability matching (used by analyzeForAPI)
// ---------------------------------------------------------------------------
/**
 * Find potential vulnerabilities by matching sources to sinks.
 */
function findVulnerabilities(sources, sinks, calls, constPropResult) {
    const vulnerabilities = [];
    const sourceToSinkMapping = {
        http_param: ['sql_injection', 'command_injection', 'path_traversal', 'xss', 'xpath_injection', 'ldap_injection', 'ssrf'],
        http_body: ['sql_injection', 'command_injection', 'deserialization', 'xxe', 'xss', 'code_injection'],
        http_header: ['sql_injection', 'xss', 'ssrf'],
        http_cookie: ['sql_injection', 'xss'],
        http_path: ['path_traversal', 'sql_injection', 'ssrf'],
        http_query: ['sql_injection', 'command_injection', 'xss', 'ssrf'],
        io_input: ['command_injection', 'path_traversal', 'deserialization', 'xxe', 'code_injection', 'xss'],
        env_input: ['command_injection', 'path_traversal'],
        db_input: ['xss', 'sql_injection'],
        file_input: ['deserialization', 'xxe', 'path_traversal', 'command_injection', 'code_injection', 'xss'],
        network_input: ['sql_injection', 'command_injection', 'xss', 'ssrf'],
        config_param: ['sql_injection', 'command_injection', 'path_traversal', 'xss', 'ssrf'],
        interprocedural_param: ['sql_injection', 'command_injection', 'path_traversal', 'xss', 'xpath_injection', 'ldap_injection', 'ssrf', 'code_injection'],
        plugin_param: ['sql_injection', 'command_injection', 'path_traversal', 'xss', 'code_injection'],
        constructor_field: ['sql_injection', 'command_injection', 'path_traversal', 'xss', 'xpath_injection', 'ldap_injection', 'ssrf', 'code_injection', 'deserialization', 'xxe'],
    };
    for (const source of sources) {
        const potentialSinks = sourceToSinkMapping[source.type] ?? [];
        for (const sink of sinks) {
            if (potentialSinks.includes(ruleSinkType(sink.type))) {
                // Check if we have constant propagation data to verify actual taint flow
                if (calls && constPropResult) {
                    const sinkCall = calls.find(c => c.location.line === sink.line);
                    if (sinkCall) {
                        if (sink.type === 'sql_injection' && sinkCall.arguments.length > 0) {
                            const queryArg = sinkCall.arguments[0];
                            if (queryArg.variable) {
                                const isConstant = constPropResult.symbols.has(queryArg.variable) &&
                                    constPropResult.symbols.get(queryArg.variable)?.type === 'string';
                                const isTainted = constPropResult.tainted.has(queryArg.variable);
                                if (isConstant && !isTainted) {
                                    continue;
                                }
                            }
                            if (queryArg.expression) {
                                const hasConcatenation = queryArg.expression.includes('+');
                                if (!hasConcatenation) {
                                    const anyArgTainted = sinkCall.arguments.some(arg => arg.variable && constPropResult.tainted.has(arg.variable));
                                    if (!anyArgTainted || !queryArg.expression?.includes('+')) {
                                        const queryValue = constPropResult.symbols.get(queryArg.variable || '')?.value;
                                        if (typeof queryValue === 'string' &&
                                            (queryValue.includes('?') || queryValue.includes('$') || queryValue.includes(':'))) {
                                            continue;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                const confidence = calculateVulnConfidence(source, sink);
                vulnerabilities.push({
                    type: sink.type,
                    cwe: sink.cwe,
                    severity: sink.confidence > 0.9 ? 'critical' : 'high',
                    source: {
                        line: source.line,
                        type: source.type,
                    },
                    sink: {
                        line: sink.line,
                        type: sink.type,
                    },
                    confidence,
                });
            }
        }
    }
    // Deduplicate vulnerabilities
    const vulnMap = new Map();
    for (const vuln of vulnerabilities) {
        const key = `${vuln.source.line}:${vuln.sink.line}:${vuln.type}`;
        const existing = vulnMap.get(key);
        if (!existing || vuln.confidence > existing.confidence) {
            vulnMap.set(key, vuln);
        }
    }
    const dedupedVulns = Array.from(vulnMap.values());
    dedupedVulns.sort((a, b) => b.confidence - a.confidence);
    return dedupedVulns;
}
function calculateVulnConfidence(source, sink) {
    let confidence = 0.5;
    const lineDiff = Math.abs(source.line - sink.line);
    if (lineDiff < 10) {
        confidence += 0.3;
    }
    else if (lineDiff < 50) {
        confidence += 0.15;
    }
    if (source.severity === 'high') {
        confidence += 0.1;
    }
    confidence = confidence * sink.confidence;
    return Math.min(confidence, 1.0);
}
// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------
/**
 * Check if the analyzer is initialized.
 */
export function isAnalyzerInitialized() {
    return initialized;
}
/**
 * Reset the analyzer (mainly for testing).
 */
export function resetAnalyzer() {
    initialized = false;
}
// ---------------------------------------------------------------------------
// Project-level analysis (multi-file)
// ---------------------------------------------------------------------------
/**
 * Analyze a set of files as a project, finding cross-file taint flows.
 *
 * Runs single-file `analyze()` on each file in order, then uses
 * `ProjectGraph` + `CrossFileResolver` to surface flows that cross file
 * boundaries.  The per-file `CircleIR` outputs are preserved unchanged in
 * `ProjectAnalysis.files`.
 *
 * `findings` is always empty — it requires LLM enrichment which is out of
 * scope for this library (see CLAUDE.md and SPEC.md section 11).
 */
export async function analyzeProject(files, options = {}) {
    // Trees the per-file phase hands to the HTTP-route phase; whatever is left is disposed here.
    const keptTrees = new Map();
    try {
        return await analyzeProjectKeepingTrees(files, options, keptTrees);
    }
    finally {
        for (const t of keptTrees.values())
            disposeTree(t);
    }
}
async function analyzeProjectKeepingTrees(files, options, keptTrees) {
    const fileAnalyses = [];
    const timedOutFiles = [];
    const failedFiles = [];
    const projectGraph = new ProjectGraph();
    const sourceLinesByFile = new Map();
    // Page → its <script src> values, so a script only a page loads is in use.
    const scriptSrcsByPage = new Map();
    // 1. Per-file analysis
    //    #366 — optional wall-clock bound. The check is between files, which is
    //    the only interruption point available without threads: `analyze()` is
    //    synchronous once entered. That is sufficient here because no single
    //    file is the problem — on nifi's 5435 files not one exceeded 3s; the
    //    cost is the aggregate.
    const perFileBudgetMs = options.perFileBudgetMs ?? 0;
    const perFileStart = Date.now();
    let perFileBudgetExceeded = false;
    // #424 — size ceiling. Both default to 0 (off), so an existing caller sees
    // no change. Checked BEFORE `analyze()` so the file that would cross the
    // ceiling is never added, keeping the retained set within the budget.
    const maxProjectSourceChars = options.maxProjectSourceChars ?? 0;
    const maxProjectFiles = options.maxProjectFiles ?? 0;
    let projectSourceChars = 0;
    let projectSizeBudgetExceeded = false;
    // A servlet can wrap the response in a `PrintStream` and pass it to a helper
    // in another file, so whether a Java print to a `PrintStream` is xss is
    // decided for the whole project, not per file (sink filter Stage 15e).
    const fileOptions = {
        ...options,
        ...(options.javaOpensResponseStream === undefined && javaProjectOpensResponseStream(files) ? { javaOpensResponseStream: true } : {}),
        // JS/TS: what each project module defines as an ORM model, repository or data source.
        ...(options.jsOrmEvidence === undefined ? { jsOrmEvidence: jsOrmEvidence(files) } : {}),
        // The Flask IDOR rule needs to know which models are owned, which another
        // module (`models.py`) usually declares.
        ...(options.includeSpeculative === true && options.pythonOwnedModels === undefined
            ? { pythonOwnedModels: pythonProjectOwnedModels(files) }
            : {}),
    };
    // The HTTP-route phase (2.3.6) reads the trees of the backend and client
    // files again: keep them from this loop instead of parsing twice. Only an
    // in-process analysis has them, and they are disposed after that phase.
    const treeFiles = !options.analyzeFile && !(options.disabledPasses ?? []).includes('cross-service-taint')
        ? crossServiceTreeFiles(files) : new Set();
    for (const { code, filePath, language } of files) {
        if (maxProjectFiles > 0 && fileAnalyses.length >= maxProjectFiles) {
            projectSizeBudgetExceeded = true;
            logger.warn('analyzeProject: file-count ceiling reached, skipping remaining files', {
                analysed: fileAnalyses.length,
                total: files.length,
                maxProjectFiles,
            });
            break;
        }
        if (maxProjectSourceChars > 0 && projectSourceChars + code.length > maxProjectSourceChars) {
            projectSizeBudgetExceeded = true;
            logger.warn('analyzeProject: source-size ceiling reached, skipping remaining files', {
                analysed: fileAnalyses.length,
                total: files.length,
                sourceChars: projectSourceChars,
                maxProjectSourceChars,
            });
            break;
        }
        if (perFileBudgetMs > 0 && Date.now() - perFileStart > perFileBudgetMs) {
            perFileBudgetExceeded = true;
            logger.warn('analyzeProject: per-file budget exceeded, skipping remaining files', {
                analysed: fileAnalyses.length,
                total: files.length,
                budgetMs: perFileBudgetMs,
            });
            break;
        }
        let ir;
        const keep = treeFiles.has(filePath)
            ? (tree) => { keptTrees.set(filePath, tree); return true; }
            : undefined;
        try {
            ir = options.analyzeFile
                ? await options.analyzeFile(code, filePath, language)
                : await analyzeKeepingTree(code, filePath, language, fileOptions, keep);
        }
        catch (err) {
            if (err instanceof AnalysisTimeoutError) {
                timedOutFiles.push({ file: filePath, elapsed_ms: err.elapsedMs, phase: err.phase });
                logger.warn('analyzeProject: file analysis timed out, skipping it', {
                    file: filePath, elapsedMs: err.elapsedMs, phase: err.phase,
                });
                continue;
            }
            const message = err instanceof Error ? err.message : String(err);
            failedFiles.push({ file: filePath, message });
            logger.warn('analyzeProject: file analysis failed, skipping it', {
                file: filePath, message,
            });
            continue;
        }
        fileAnalyses.push({ file: filePath, analysis: ir });
        projectGraph.addFile(filePath, new CodeGraph(ir));
        sourceLinesByFile.set(filePath, code.split('\n'));
        projectSourceChars += code.length;
        if (language === 'html' || language === 'vue') {
            const srcs = extractScriptSrcs(code);
            if (srcs.length > 0)
                scriptSrcsByPage.set(filePath, srcs);
        }
    }
    // 1.5 (#637) — a C# call that resolves to a method in another project file
    //     is not an `external_taint_escape`; drop it before the cross-file phase
    //     so the callee-reach check decides what is reported. Java and TypeScript
    //     do the same for a call through an injected receiver, and JS/TS for a
    //     call through an import to a function another module exports. The
    //     resolver reads TypeScript injected receivers and a JS/TS module's
    //     default export from source text, so it gets the lines first.
    projectGraph.resolver.setSourceLines(sourceLinesByFile);
    dropEscapesToProjectCallees(fileAnalyses, projectGraph);
    // 1.55 — JS/TS: an Express handler another project file registers
    //     (`router.get('/u', users.list)`) is checked for untyped query values,
    //     and a query value a handler casts to string is followed into the
    //     project files it is passed to, to a string check there (shape 1b).
    {
        const projectHandlers = projectExpressHandlers(fileAnalyses, sourceLinesByFile);
        const irs = new Map(fileAnalyses.map(f => [f.file, f.analysis]));
        for (const fa of fileAnalyses) {
            const language = fa.analysis.meta.language;
            if (language !== 'javascript' && language !== 'typescript')
                continue;
            const lines = sourceLinesByFile.get(fa.file);
            if (!lines)
                continue;
            const names = projectHandlers.get(fa.file);
            const code = lines.join('\n');
            if (!names && !(code.includes('.query') && code.includes('string')))
                continue;
            addUntypedQueryFlows(fa.analysis.taint, findJsUntypedQueryFlows(code, language, {
                includeSpeculative: options.includeSpeculative === true,
                ...(names ? { registeredHandlers: names } : {}),
                castReach: castReachIn(fa.file, irs, sourceLinesByFile, projectGraph.resolver),
            }));
        }
    }
    // 2. Cross-file analysis
    //    Apply default budget of 300s if not specified by caller. `0` disables.
    const crossFileBudgetMs = options.crossFileBudgetMs ?? 300_000;
    const crossFileResult = new CrossFilePass().run(projectGraph, sourceLinesByFile, { budgetMs: crossFileBudgetMs });
    // 2.3.5 (#1187) — JS/TS test-only sources must not taint production sinks.
    crossFileResult.taintPaths = dropJsTestToProductionTaintPaths(crossFileResult.taintPaths);
    crossFileResult.taintPaths = await keepWholeBodyMassAssignmentPaths(fileAnalyses, crossFileResult.taintPaths, sourceLinesByFile);
    let crossServiceSkipped = [];
    // 2.3.6 — HTTP routes between a backend and a front end in this project:
    //   request data a route returns, or stores and later returns, followed into
    //   the front end's HTML sinks and into Thymeleaf templates. A per-file flow
    //   whose source is the response of a call to a project route is decided by
    //   that route instead (cross-service/index.ts).
    if (!(options.disabledPasses ?? []).includes('cross-service-taint')) {
        // Only files the per-file phase analysed, so its size and time ceilings hold here too.
        const analysed = new Set(fileAnalyses.map(f => f.file));
        const crossService = await analyzeCrossService({
            files: files.filter(f => analysed.has(f.filePath)),
            analyses: fileAnalyses,
            trees: keptTrees,
            includeSpeculative: options.includeSpeculative === true,
        });
        crossFileResult.taintPaths = applySuperseded(fileAnalyses, crossFileResult.taintPaths, crossService.superseded);
        crossFileResult.taintPaths.push(...crossService.taintPaths);
        crossServiceSkipped = crossService.skipped;
        if (crossService.stats.matchedCalls > 0 || crossService.taintPaths.length > 0) {
            logger.debug('analyzeProject: cross-service routes', { ...crossService.stats });
        }
    }
    for (const t of keptTrees.values())
        disposeTree(t);
    keptTrees.clear();
    // 2.4 (#684) — per-file flows on sink files for cross-file paths (gate parity).
    // 2.3.6 — a database read or a remote API response reaches only the sinks
    //         it is followed into in one file (js-stored-content.ts).
    crossFileResult.taintPaths = gateJsStoredContentPaths(crossFileResult.taintPaths, fileAnalyses, sourceLinesByFile, await jsRemoteResponseCallLines(fileAnalyses, sourceLinesByFile));
    promoteCrossFilePathsToSinkFlows(fileAnalyses, crossFileResult.taintPaths);
    markCrossFileToolArgumentPaths(fileAnalyses, crossFileResult.taintPaths, sourceLinesByFile);
    synthesizeCrossFileArgvWrapperFlows(fileAnalyses, projectGraph, sourceLinesByFile, crossFileResult.taintPaths);
    filterJavaArgvWrapperFlowsWithoutShellCaller(fileAnalyses, projectGraph, sourceLinesByFile);
    // 2.5 Cross-file security-header inheritance (CORS via virtual methods)
    const disabledPasses = options.disabledPasses ?? [];
    if (!disabledPasses.includes('security-headers')) {
        const inheritedFindings = checkInheritedCorsHeaders(fileAnalyses, projectGraph.typeHierarchy, sourceLinesByFile);
        for (const finding of inheritedFindings) {
            const fa = fileAnalyses.find(f => f.file === finding.file);
            if (fa) {
                fa.analysis.findings = [...(fa.analysis.findings ?? []), finding];
            }
        }
    }
    // 2.6 (RealVuln study fix 3) — project-level precision gates: framing
    //     headers are a project fact (one finding, or none when a global
    //     defence exists), and Spring4Shell needs a vulnerable Spring version.
    if (!disabledPasses.includes('security-headers')) {
        gateProjectFramingFindings(fileAnalyses, sourceLinesByFile, options.resources);
    }
    if (!disabledPasses.includes('spring4shell')) {
        gateSpring4ShellByVersion(fileAnalyses, options.resources);
    }
    // 3. Import-graph analysis (circular deps + orphan modules)
    const importGraph = new ImportGraph(projectGraph, scriptSrcsByPage);
    const circularFindings = disabledPasses.includes('circular-dependency')
        ? []
        : new CircularDependencyPass().run(projectGraph, importGraph);
    const orphanFindings = disabledPasses.includes('orphan-module')
        ? []
        : new OrphanModulePass().run(projectGraph, importGraph);
    // Attach project-level findings to the appropriate per-file CircleIR.findings
    for (const finding of [...circularFindings, ...orphanFindings]) {
        const fa = fileAnalyses.find(f => f.file === finding.file);
        if (fa) {
            fa.analysis.findings = [...(fa.analysis.findings ?? []), finding];
        }
    }
    // 3.5 (3.153.0, #234) — require-entry-path gate. After every pass has
    // deposited its findings into per-file `analysis.findings`, walk the
    // full project method graph and drop H+C security findings that have
    // no reachable path from a classified Tier-1 entry point. Findings
    // that ARE reachable get annotated with `entryPath[]`. Runs BEFORE
    // ProjectMeta assembly so downstream consumers see the gated stream.
    // No-op when the caller disabled the rule via `disabledPasses`.
    const entryPathDropped = applyRequireEntryPath(fileAnalyses, {
        projectProfile: options.projectProfile,
        disabledPasses: options.disabledPasses,
        crossFileTaintPaths: crossFileResult.taintPaths,
    });
    // 3.6 (#636 / #614) — constant-caller gate. Drops a C#/Java parameter-seeded sink flow
    // when every in-project caller passes a constant at that parameter.
    applyConstantCallerGate(fileAnalyses, projectGraph, sourceLinesByFile);
    // 3.7 — an `external_taint_escape` at a call that a resolved path from the
    //       same source follows into another file, to a real sink, is the same
    //       defect told twice: drop the escape (explained-escape-gate.ts).
    crossFileResult.taintPaths = dropEscapesExplainedByTaintPaths(fileAnalyses, crossFileResult.taintPaths);
    // 4. Assemble ProjectMeta
    const filePaths = files.map(f => f.filePath);
    const totalLoc = fileAnalyses.reduce((sum, f) => sum + (f.analysis.meta.loc ?? 0), 0);
    const meta = {
        name: deriveProjectName(filePaths),
        root: deriveProjectRoot(filePaths),
        language: files[0]?.language ?? 'java',
        total_files: files.length,
        total_loc: totalLoc,
        analyzed_at: new Date().toISOString(),
    };
    // #235 (3.150.1) — attach a per-scan ProjectProfile rollup so consumers
    // (cognium-ai#189 Tier 2 audit; cognium-ai#130 detector; downstream
    // ledgers) can verify what fraction of the repo was classified as
    // `library/*` before treating tagged findings as caller-driven FPs.
    // Only emitted when the caller supplied `options.projectProfile`; a
    // no-op absence preserves 3.150.0 output shape.
    if (options.projectProfile !== undefined) {
        meta.projectProfileSummary = computeProjectProfileSummary(fileAnalyses);
    }
    const projectAnalysis = {
        meta,
        files: fileAnalyses,
        type_hierarchy: crossFileResult.typeHierarchy,
        cross_file_calls: crossFileResult.crossFileCalls,
        taint_paths: crossFileResult.taintPaths,
        findings: [],
    };
    if (crossFileResult.budgetExceeded) {
        projectAnalysis.cross_file_budget_exceeded = true;
    }
    if (perFileBudgetExceeded) {
        projectAnalysis.per_file_budget_exceeded = true;
    }
    if (timedOutFiles.length > 0) {
        projectAnalysis.timed_out_files = timedOutFiles;
    }
    if (failedFiles.length > 0) {
        projectAnalysis.failed_files = failedFiles;
    }
    if (projectSizeBudgetExceeded) {
        projectAnalysis.project_size_budget_exceeded = true;
    }
    if (crossServiceSkipped.length > 0) {
        projectAnalysis.cross_service_skipped = crossServiceSkipped;
    }
    if (entryPathDropped > 0) {
        projectAnalysis.entry_path_dropped = entryPathDropped;
    }
    // #1311: property lists are not source files; scan them for credentials here.
    // RealVuln study fix 2: application config files (`*.properties`, `*.yml`,
    // compose files, `.env`) are scanned for hardcoded credentials / keys and
    // insecure session, cookie, actuator and debug settings (config-secrets.ts).
    if (options.resources !== undefined && !disabledPasses.includes('scan-secrets')) {
        const resourceFindings = scanProjectResources(options.resources);
        if (resourceFindings.length > 0)
            projectAnalysis.resource_findings = resourceFindings;
    }
    return projectAnalysis;
}
/** Derive a project name from the common root directory of the file paths. */
function deriveProjectName(paths) {
    if (paths.length === 0)
        return 'unknown';
    const root = deriveProjectRoot(paths);
    return root.split('/').filter(Boolean).pop() ?? 'unknown';
}
/** Derive the common ancestor directory from a list of file paths. */
function deriveProjectRoot(paths) {
    if (paths.length === 0)
        return '/';
    const segments = paths[0].split('/');
    let common = segments.slice(0, -1); // strip filename
    for (const p of paths.slice(1)) {
        const segs = p.split('/');
        common = common.filter((seg, i) => segs[i] === seg);
    }
    return common.join('/') || '/';
}
// Re-export isFalsePositive for consumers that use it directly
export { isFalsePositive };
//# sourceMappingURL=analyzer.js.map