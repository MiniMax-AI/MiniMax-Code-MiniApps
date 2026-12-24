/**
 * Circle-IR TypeScript Library
 *
 * A universal library for static analysis and taint tracking.
 */
// Main analyzer
export { initAnalyzer, analyze, analyzeForAPI, analyzeProject, isAnalyzerInitialized, AnalysisTimeoutError, resetAnalyzer, } from './analyzer.js';
export { javaProjectOpensResponseStream } from './analysis/passes/sink-filter-pass.js';
export { jsOrmEvidence } from './analysis/js-mass-assignment.js';
export { pythonProjectOwnedModels } from './analysis/python-flask-authz.js';
export { isProjectResourceFile, isDotResourceName, scanProjectResources, applyProjectNoiseGates, INTERNAL_MARKER_TYPES, MAX_RESOURCE_BYTES, } from './analysis/project-resources.js';
export { findRouteHandlers, findAuthConfigLines, buildRouteAuditBatches, isRouteSourceFile, isRouteConfigFile, isRouteAuditSkippedPath, MAX_ROUTE_FILE_LINES, } from './analysis/route-handlers.js';
export { TOOL_ARGUMENTS_TAG, TOOL_ARGUMENTS_NOTE } from './analysis/tool-arguments.js';
export { REACT_BLOCKS_JAVASCRIPT_URL_TAG, REACT_BLOCKS_JAVASCRIPT_URL_NOTE } from './analysis/jsx-url-attribute-gate.js';
// SBOM generation (deterministic — CycloneDX 1.5 / SPDX 2.3 from manifests)
export { parseNpmDependencies, parseNpmLockDependencies, parsePnpmLockDependencies, parseYarnLockDependencies, pnpmLockImporters, parsePnpmLockImporterDependencies, parsePypiDependencies, parsePyprojectDependencies, parseMavenDependencies, parseTychoTargetDependencies, parseGradleDependencies, parseGradleLockfile, parseMavenResolvedDependencies, parseMavenModuleDependencies, parseGradleProjectDependencies, parseCargoDependencies, parseCargoLockDependencies, parsePoetryLockDependencies, parseGoDependencies, collectDependencies, licenseFromPackageJson, applyLicenses, toCycloneDx, toSpdx, } from './analysis/sbom.js';
// Known-vulnerability matching against caller-supplied OSV records (deterministic)
export { compareMavenVersions, canonicalMavenVersion } from './analysis/maven-version.js';
export { compareSemver, parseSemver } from './analysis/semver-version.js';
export { comparePep440, parsePep440, normalizePypiName } from './analysis/pep440-version.js';
export { MavenDeclaredIndex } from './analysis/maven-declared.js';
export { parseOsvRecord, buildAdvisoryIndex, matchAdvisories, rangeIntervals, isConcreteVersion, diffAdvisoryMatches, diffDependencySets, ADVISORY_ECOSYSTEMS, } from './analysis/advisories.js';
// Runtime values, not just types. `SourceType` / `SinkType` above are
// `export type`, so re-exporting the unions alone gives consumers nothing to
// import at runtime — which is exactly what happened in 3.197.0, where the
// release note claimed `SOURCE_TYPES` was available and the built module did
// not carry it. A consumer switching on `TaintSource.type` / `TaintSink.type`
// can build an exhaustive map from these instead of hand-copying the list, so
// an unmatched value fails a test on their side rather than falling through
// to a default branch. Locked by tests/public-entry-exports.test.ts.
export { SOURCE_TYPES, SINK_TYPES } from './types/index.js';
// Pass registry (docs/PASSES.md as code)
export { PASS_REGISTRY, shippedPasses, getPassInfo } from './analysis/pass-registry.js';
// Modelled-CWE export (#393) — which weakness classes the taint engine covers,
// derived from the live sink registries.
export { getModelledCwes, isModelledCwe, RELATED_CWE, } from './analysis/modelled-cwes.js';
export { getEmittedCwes, assertEmittedCwesCwe5Policy, CWE_5_QUALITY_EXEMPT, CWE_5_DEPRECATED_EMIT_BAN, } from './analysis/emitted-cwes.js';
export { CWE_SARIF_TAXONOMY_GUID, CWE_SARIF_TAXONOMY_VERSION, buildCweSarifTaxonomy, cweSupportedTaxonomyRef, cweResultTaxa, cweNumericId, applyCweTaxonomyToSarifRun, applyCweTaxaToSarifResult, applyCweTaxonomyToSarifRunResults, applyCweTaxonomyToSarifLog, } from './analysis/sarif-cwe-taxonomy.js';
// Core utilities (for advanced usage)
export { initParser, parse, walkTree, findNodes, findAncestor, getNodeText, collectAllNodes, } from './core/index.js';
// Core extractors
export { extractMeta, extractTypes, extractCalls, extractImports, extractExports, buildCFG, buildDFG, } from './core/index.js';
// Analysis utilities
export { getDefaultConfig, createTaintConfig, analyzeTaint, attachSourceLineCode, detectUnresolved, propagateTaint, generateFindings, isNonExecutableSourceLine, setFindingsInstrumentation, isFindingsInstrumentationEnabled, analyzeConstantPropagation, ConstantPropagator, isKnown, createUnknown, getNodeLine, DEFAULT_SOURCES, DEFAULT_SINKS, DEFAULT_SANITIZERS, } from './analysis/index.js';
// Rule definitions
export { getRuleInfo, ruleTitle, RULE_DEFINITIONS, } from './analysis/rules.js';
// Graph utilities
export { DominatorGraph } from './graph/dominator-graph.js';
export { ExceptionFlowGraph } from './graph/exception-flow-graph.js';
// Resolution utilities
export { TypeHierarchyResolver, createWithJdkTypes, SymbolTable, buildSymbolTable, CrossFileResolver, buildCrossFileResolver, } from './resolution/index.js';
// Navigation queries — callers and callees, each answer carrying its tier and
// each non-answer its reason. Additive: nothing in the resolution path above
// changes, because the SAST passes and the taint corpora depend on it exactly.
export { buildNavigationIndex, NavigationIndex, buildTsCallGraph, TS_CALL_EDGES_SCHEME, COMPUTED_MODULE_LOAD, DEFAULT_ENTRY_TABLES, buildJavaGraph, JAVA_GRAPH_SCHEME, DEFAULT_JAVA_ENTRY_TABLES, registrationFileKind, scanRegistrations, buildPythonGraph, PYTHON_GRAPH_SCHEME, buildGoGraph, GO_GRAPH_SCHEME, } from './navigation/index.js';
// Graph facts over stable ids (experimental): the reach core and dead code.
export { REACH_SCHEME, reach, blastRadius, impactedTests, ReachGraph, DEAD_CODE_SCHEME, deadCode, REMOVAL_REACH_SCHEME, removalReach, entryIndexDigest, partialFileDetails, DEPENDENCY_CALLS_SCHEME, dependencyCalls, MAVEN_PACKAGE_FALLBACK, UnknownArtifact, jarPackages, mavenArtifact, mavenPackages, zipEntryNames } from './graph-facts/index.js';
// Stable code ids (ids@0.1, experimental and opt-in): declaration ids from
// qualified name + signature, body ids from a normalized body hash, node ids
// scoped to one body. TypeScript/JavaScript only; analyze() does not call it.
export { STABLE_ID_SCHEME, deriveStableIds, deriveTypeScriptIds, stableIdsSupport, moduleNameFor, assignNodeIds, nodeIdBytes, nodeIdBytesOfPrinted, printedNodeId, STABLE_FILE_KIND, fileId, fileIdBytes, diffStableIds, deriveJavaIds, eraseJavaType, derivePythonIds, pythonModuleName, deriveGoIds, goPackageDir, detectMoves, bodySimilarity, } from './stable-ids/index.js';
// Function fingerprints (fp@0, experimental and opt-in): a name-free labelled
// program dependence graph per function, an order-free exact hash and
// Weisfeiler-Lehman feature bags for similarity. Java, TypeScript and
// JavaScript; analyze() does not call it.
export { FINGERPRINT_SCHEME, deriveFunctionFingerprints, fingerprintTree, fingerprintSupport, wlSimilarity, } from './fingerprint/index.js';
// `facts@1`: the fact relations as columns in
// canonical order (sets, no nulls) keyed by `ids@0.1`, and their Arrow IPC wire form.
// Opt-in through `buildJavaGraph(files, { emitFacts: 'arrow' })`; needs the
// optional dependency `apache-arrow`, loaded on first use.
export { FACTS_SCHEME, FACTS_ID_WIDTH, FACTS_CHUNK_ROWS, FACTS_RELATION_NAMES, FACTS_RELATIONS, sortColumns as factsSortColumns, rowComparator as factsRowComparator, canonicalRows as factsCanonicalRows, canonicalSet as factsCanonicalSet, canonicalTable as factsCanonicalTable, tableFromRows as factsTableFromRows, tableRows as factsTableRows, keyCollisions as factsKeyCollisions, compareCodePoints, idBytes, javaGraphFacts, javaGraphFactSet, factsToArrow, } from './facts/index.js';
// `facts@2`: the successor schema (stable file keys, site lines relative to
// their declaration, decl_pos, ref, registration, parse_error). The default of
// `buildJavaGraph(files, { emitFacts: 'arrow' })`;
// `factsScheme: 'facts@1'` still writes facts@1. Also `javaGraphFact2Set` /
// `tsGraphFact2Set` and `facts2ToArrow`.
export { FACTS2_SCHEME, FACTS2_RELATION_NAMES, FACTS2_RELATIONS, FACTS2_STORE_ONLY, FACTS_REGISTRATION_REASONS, fileKey as factsFileKey, javaGraphFact2Set, tsGraphFact2Set, facts2ToArrow, } from './facts/index.js';
// Graph-store T6 walked by the producer over `facts@2`: blast radius, reach
// from declared entries and impacted tests, as a store's rules must answer them.
export { T6Graph, t6RowsFromArrow } from './facts/index.js';
// Remedy-class tables: reader and digest for caller-supplied
// `safe-construct-table@0.1` inputs (the library ships no table).
export { SAFE_CONSTRUCT_TABLE_FORMAT, loadSafeConstructTable, sha256Bytes, sha256Digest, remedyClassOf, TableRefused, htmlContextAt, markupBefore, javaStringLiterals, } from './remedy-class/index.js';
// Path sets: every source-to-sink path of one CWE, keyed across versions of a
// tree, and the difference between two versions.
export { PATH_KEY_SCHEME, pathSetOf, pathSetDiff, diffPathSets, pinFacts, pathKey, declAt, changeOf, normalizeCwe, lineDominates, deriveBranchFacts, sideOf, deriveTemplateFacts, templateEngineOf, expressionNames, handedNames, findingDiff, diffLines, splitLines, } from './path-set/index.js';
// Language plugins
export { getLanguageRegistry, registerLanguage, getLanguagePlugin, getLanguageForFile, detectLanguage, isLanguageSupported, registerBuiltinPlugins, JavaPlugin, JavaScriptPlugin, PythonPlugin, RustPlugin, HtmlPlugin, BaseLanguagePlugin, } from './languages/index.js';
// Logger (dependency injection)
export { logger, setLogger, configureLogger, setLogLevel, getLogLevel, } from './utils/logger.js';
//# sourceMappingURL=index.js.map