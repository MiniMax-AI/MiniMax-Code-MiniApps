/**
 * Path sets: every source-to-sink path of one CWE in an analysed tree, keyed
 * so a path is found again in another version of the tree, and the
 * difference between two versions with unresolved edges counted.
 */
export { pathSetOf, pathSetDiff, diffPathSets, pinFacts, pathKey, declAt, changeOf, normalizeCwe, lineDominates, handedNames, } from './path-set.js';
export { deriveBranchFacts, sideOf } from './branches.js';
export { findingDiff } from './finding-diff.js';
export { diffLines, splitLines } from './line-diff.js';
export { deriveTemplateFacts, templateEngineOf, expressionNames } from './templates.js';
export { PATH_KEY_SCHEME } from './types.js';
//# sourceMappingURL=index.js.map