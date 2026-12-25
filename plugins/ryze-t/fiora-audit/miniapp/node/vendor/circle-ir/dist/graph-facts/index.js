/**
 * Graph facts over stable ids: the reach core and the answers built on it.
 * Experimental and opt-in; `analyze()` does not call them.
 */
export { REACH_SCHEME, ALL_ENTRY_KINDS, ReachGraph, reach, blastRadius, impactedTests, walkFrom, reachedIds, couldReach, COMPUTED_LOAD, partialFileDetails, } from './reach.js';
export { DEAD_CODE_SCHEME, deadCode, deadCodeConsistencyViolations, } from './dead-code.js';
export { REMOVAL_REACH_SCHEME, removalReach, entryIndexDigest, } from './removal-reach.js';
export { DEPENDENCY_CALLS_SCHEME, dependencyCalls, } from './dependency-calls.js';
export { MAVEN_PACKAGE_FALLBACK, UnknownArtifact, jarPackages, mavenArtifact, mavenPackages, zipEntryNames, } from './maven-packages.js';
//# sourceMappingURL=index.js.map