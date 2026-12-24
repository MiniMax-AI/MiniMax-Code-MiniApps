import { parse, disposeTree } from './parser.js';
/** Parenthesize unparenthesized conditional type defaults in type-parameter lists. */
export function stabilizeTypeScriptConditionalDefaults(code) {
    const re = /(=\s*)([A-Za-z_$][\w$.]*)\s+extends\s+((?:[^{}]|\{[^{}]*\})*)\?\s*([^:]+):\s*([^,>\n]+)/g;
    return code.replace(re, (full, eq, name, cond, a, b, offset) => {
        // `export type A<T> = T extends …` — value conditional, not a type-param default (#1585).
        const before = code.slice(Math.max(0, offset - 8), offset);
        if (/>\s*$/.test(before))
            return full;
        return `${eq}(${name} extends ${cond} ? ${a} : ${b})`;
    });
}
/** Split a module into top-level `export …` statement sources (order preserved). */
export function splitTopLevelExportStatements(code) {
    return code
        .split(/(?=^export )/m)
        .map((s) => s.trim())
        .filter(Boolean);
}
/** True when the grammar grouped one or more trailing exports into a program-level ERROR. */
export function hasExportTailProgramError(root) {
    return root.type === 'program' && root.namedChildren.some((c) => c?.type === 'ERROR');
}
/**
 * Parse each top-level export in isolation. Used when a full-file parse leaves a
 * program-level ERROR so later declarations never appear in the combined tree.
 */
export async function parseTypeScriptExportChunkTrees(code, language = 'typescript') {
    const stabilized = stabilizeTypeScriptConditionalDefaults(code);
    const chunks = splitTopLevelExportStatements(stabilized);
    const trees = [];
    for (const chunk of chunks) {
        trees.push(await parse(chunk, language));
    }
    return trees;
}
export async function withTypeScriptExportChunkTrees(code, language, fn) {
    const trees = await parseTypeScriptExportChunkTrees(code, language);
    try {
        return fn(trees);
    }
    finally {
        for (const t of trees)
            disposeTree(t);
    }
}
//# sourceMappingURL=ts-grammar-workarounds.js.map