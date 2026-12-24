/**
 * Navigation queries — callers and callees, each answer carrying how it was
 * reached and each non-answer carrying why. See `navigation-index.ts`.
 */
export { buildNavigationIndex, NavigationIndex } from './navigation-index.js';
export { buildTsCallGraph, TS_CALL_EDGES_SCHEME, joinRoutePath, COMPUTED_MODULE_LOAD, } from './ts-call-edges.js';
export { DEFAULT_ENTRY_TABLES, } from './ts-entry-tables.js';
export { buildJavaGraph, JAVA_GRAPH_SCHEME, } from './java-graph.js';
export { buildGoGraph, GO_GRAPH_SCHEME, } from './go-graph.js';
export { buildPythonGraph, PYTHON_GRAPH_SCHEME, } from './python-graph.js';
export { registrationFileKind, scanRegistrations, } from './java-registrations.js';
export { DEFAULT_JAVA_ENTRY_TABLES, } from './java-entry-tables.js';
//# sourceMappingURL=index.js.map