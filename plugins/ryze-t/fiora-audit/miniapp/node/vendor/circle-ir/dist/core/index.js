/**
 * Core module index - re-exports parser and extractors
 */
// Parser
export { initParser, loadLanguage, createParser, createFreshParser, parse, disposeTree, extractParseStatus, walkTree, findNodes, findAncestor, getNodeText, collectAllNodes, getNodesFromCache, isInitialized, isLanguageLoaded, hasGrammar, resetParser, } from './parser.js';
// Extractors
export { extractMeta, extractTypes, extractCalls, extractImports, extractExports, buildCFG, buildDFG, extractRuntimeRegistrations, } from './extractors/index.js';
//# sourceMappingURL=index.js.map