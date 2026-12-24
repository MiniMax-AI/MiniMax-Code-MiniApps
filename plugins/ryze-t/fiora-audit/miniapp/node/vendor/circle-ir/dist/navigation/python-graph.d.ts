/**
 * Python graph facts keyed by stable ids (`python-graph@0.1`): the reach
 * core's input for Python.
 *
 * - **Declarations** from `derivePythonIds` (`ids@0.1`).
 * - **Call edges**, resolved from the syntax tree:
 *   - `exact`: a name bound in the module or imported from a project module,
 *     `module.f` through an import alias, `Class.m`, `self.m` / `cls.m` in a
 *     method (the class's own or an inherited member), `super().m`, and
 *     `Class(...)` (the class and its `__init__`).
 *   - `polymorphic`: `self.m` also reaches the overrides in project subclasses.
 *   - `inferred`: `obj.m` on a receiver of unknown type reaches every project
 *     method named `m`, up to `maxInferred`; beyond it the site is unresolved.
 *   A target outside the project is an unresolved site (`external`), never
 *   dropped; `getattr` and friends are `dynamic`.
 * - **References**: a project function or class used as a value.
 * - **Imports**: a module loads the project modules it imports.
 * - **Loads**: a class reaches its dunder methods (`__str__`, `__enter__`, …),
 *   which the runtime calls without a call site.
 * - **Entries** (`entry-index@0.1`): Flask and FastAPI routes (blueprint and
 *   router prefixes composed), Django `urls.py` routes (`include()` prefixes
 *   composed, inline and across project urls modules; DRF `@api_view` and
 *   generic-view verbs), click commands,
 *   `if __name__ == "__main__"` blocks and `main` files, console scripts,
 *   Celery tasks, Django management commands, pytest and unittest tests.
 * - **typeOnly**: `Protocol` classes, `@overload` stubs and `.pyi` files.
 *
 * Library code: no file access; the caller passes the sources.
 */
import type { StableIdFile } from '../stable-ids/types.js';
import type { EntryKind } from './ts-entry-tables.js';
import type { CallEdge, ImportEdge, ReferenceEdge, TsEntry, UnresolvedCall, UnresolvedRegistration } from './ts-call-edges.js';
export declare const PYTHON_GRAPH_SCHEME: 'python-graph@0.1';
export interface PythonSourceFile {
    /** Repository-relative path, `/`-separated. */
    path: string;
    code: string;
    /** The module's dotted name; derived from the path when absent. */
    module?: string;
}
export interface PythonGraphOptions {
    /** Files run as programs (`main` entries on the module), in addition to `__main__` blocks. */
    mainFiles?: readonly string[];
    /** Console scripts as `pkg.mod:func` (from `pyproject.toml` / `setup.cfg`); each is a `main` entry. */
    consoleScripts?: readonly string[];
    /** Most `inferred` edges one site may carry; beyond it the site is unresolved. Default 16. */
    maxInferred?: number;
}
export interface PythonGraph {
    scheme: typeof PYTHON_GRAPH_SCHEME;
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
 * Build the Python graph facts for a set of files. Each file is parsed once;
 * nothing is read from disk.
 */
export declare function buildPythonGraph(files: readonly PythonSourceFile[], options?: PythonGraphOptions): Promise<PythonGraph>;
export type { EntryKind };
//# sourceMappingURL=python-graph.d.ts.map