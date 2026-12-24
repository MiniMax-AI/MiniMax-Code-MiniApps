/**
 * Go graph facts keyed by stable ids (`go-graph@0.1`): the reach core's
 * input for Go.
 *
 * - **Declarations** from `deriveGoIds` (`ids@0.1`); a package is a directory.
 * - **Call edges**, resolved from the syntax tree:
 *   - `exact`: a function of the same package, `pkg.F` through an import of
 *     a project package, `recv.M` on the method's own receiver, `T.M` method
 *     expressions, and `T{}` / `&T{}` composite literals (a reference to `T`).
 *   - `inferred`: `x.M` on a value of unknown type reaches every project
 *     method named `M`, up to `maxInferred`; beyond it the site is unresolved.
 *   A target outside the project (the standard library, modules) is an
 *   unresolved `external` site, never dropped.
 * - **References**: a project function or method used as a value (a handler
 *   passed to a router, a callback).
 * - **Imports**: a file loads the project packages it imports; a package's
 *   files load each other.
 * - **Entries** (`entry-index@0.1`): `main` in package `main`, `init`,
 *   net/http (`HandleFunc`, `Handle`, Go 1.22 method patterns), gin, echo and
 *   chi routes with group and route prefixes composed, `_test.go` tests,
 *   benchmarks, examples and fuzz targets, and the exported API of packages
 *   the caller names as libraries.
 * - **typeOnly**: interface types.
 *
 * Library code: no file access; the caller passes the sources.
 */
import type { StableIdFile } from '../stable-ids/types.js';
import type { CallEdge, ImportEdge, ReferenceEdge, TsEntry, UnresolvedCall, UnresolvedRegistration } from './ts-call-edges.js';
export declare const GO_GRAPH_SCHEME: 'go-graph@0.1';
export interface GoSourceFile {
    /** Repository-relative path, `/`-separated. */
    path: string;
    code: string;
}
export interface GoGraphOptions {
    /** The module path from `go.mod` (`example.com/app`); imports under it map to directories. Without it, imports map by directory suffix. */
    modulePath?: string;
    /** Package directories whose exported functions, types and methods are `export` entries (a library's API). */
    libraryPackages?: readonly string[];
    /** Most `inferred` edges one site may carry; beyond it the site is unresolved. Default 16. */
    maxInferred?: number;
}
export interface GoGraph {
    scheme: typeof GO_GRAPH_SCHEME;
    ids: 'ids@0.1';
    files: StableIdFile[];
    edges: CallEdge[];
    unresolved: UnresolvedCall[];
    references: ReferenceEdge[];
    imports: ImportEdge[];
    loads: {
        from: string;
        to: string;
    }[];
    entryScheme: 'entry-index@0.1';
    entries: TsEntry[];
    unresolvedRegistrations: UnresolvedRegistration[];
    partial: string[];
    typeOnly: string[];
    /** Call sites walked; equals the distinct sites over `edges` and `unresolved`. */
    sites: number;
}
/**
 * Build the Go graph facts for a set of files. Each file is parsed once;
 * nothing is read from disk.
 */
export declare function buildGoGraph(files: readonly GoSourceFile[], options?: GoGraphOptions): Promise<GoGraph>;
//# sourceMappingURL=go-graph.d.ts.map