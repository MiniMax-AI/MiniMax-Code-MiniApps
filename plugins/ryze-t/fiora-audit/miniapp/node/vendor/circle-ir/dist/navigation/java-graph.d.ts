/**
 * Java graph facts keyed by stable ids (`java-graph@0.1`): the reach core's
 * input for Java.
 *
 * - **Declarations** from `deriveJavaIds` (`ids@0.1`).
 * - **Call edges** from the Java navigation index (`callSites`), each target
 *   located by file and declaration line and keyed to its declaration id,
 *   with the index's tiers. A target the ids do not hold is an unresolved
 *   site, never dropped.
 * - **References**: method references (`Type::m`, `this::m`, `Type::new`).
 * - **Loads**: a member initializes its class (static initializer, fields).
 * - **Entries** (`entry-index@0.1`): Spring and JAX-RS routes with class
 *   prefixes, servlets and filters, Spring beans, lifecycle, scheduled and
 *   listener methods, `main`, JUnit/TestNG tests and test files,
 *   `Class.forName` literals and `META-INF/services` files; and the classes
 *   and methods registering files name (OSGi DS component descriptions,
 *   `MANIFEST.MF`, Eclipse `plugin.xml`, servlet `web.xml`; see
 *   `java-registrations.ts`).
 * - **typeOnly**: interfaces, annotation types and body-less methods.
 *
 * Library code: no file access; the caller passes the sources (and may pass
 * each file's IR, which must come from `analyze` with `navigationTypes`) and
 * any registering files as text.
 */
import type { StableIdFile } from '../stable-ids/types.js';
import type { CircleIR } from '../types/index.js';
import { type JavaEntryTables } from './java-entry-tables.js';
import { type RegistrationFile } from './java-registrations.js';
import type { CallEdge, ReferenceEdge, TsEntry, UnresolvedCall, UnresolvedRegistration } from './ts-call-edges.js';
import { type Facts2Arrow, type FactsArrow, type FactsArrowOptions } from '../facts/arrow.js';
export declare const JAVA_GRAPH_SCHEME: 'java-graph@0.1';
export interface JavaSourceFile {
    /** Repository-relative path, `/`-separated. */
    path: string;
    code: string;
    /** The file's IR from `analyze(code, path, 'java', { navigationTypes: true })`; computed when absent. */
    ir?: CircleIR;
}
export interface JavaGraphOptions {
    /** `META-INF/services/<interface>` files: each listed class is a `reflection` entry. */
    serviceFiles?: readonly {
        path: string;
        text: string;
    }[];
    /** Files run as programs, in addition to `main` methods. */
    mainFiles?: readonly string[];
    /**
     * Registering files, as text: OSGi DS component descriptions
     * (`OSGI-INF/*.xml`), `META-INF/MANIFEST.MF`, Eclipse `plugin.xml` /
     * `fragment.xml` and servlet `web.xml` / `web-fragment.xml`, recognised by
     * path (`registrationFileKind`); other files are ignored. Each class they
     * name is an entry on its type (`osgi-ds`, `lifecycle`, `extension-point`,
     * `route`), each method on that method (found in the class or an in-tree
     * superclass); a name the tree does not declare is a `manifest-unresolved`
     * registration.
     */
    registrationFiles?: readonly RegistrationFile[];
    /**
     * The public top-level types of every `Export-Package` package in the
     * registering files' manifests are `export` entries: a library's surface,
     * so roots only in a library's reach. Off by default.
     */
    exportedPackages?: boolean;
    entryTables?: JavaEntryTables;
    /**
     * `'arrow'`: also emit the `facts@2` relations (or
     * `facts@1` under `factsScheme: 'facts@1'`) as
     * Arrow IPC file bytes in `JavaGraph.facts`, derived from the finished
     * graph as a post-pass (relations are sets: exact duplicates of the graph's
     * rows collapse, counted in the manifest); `flow` comes from each file's
     * DFG on fixed-width `ids@0.1` node ids. Off by default, and when off the graph is
     * exactly what it was: no `facts` key, same JSON. Needs the optional
     * dependency `apache-arrow`.
     */
    emitFacts?: 'arrow';
    /**
     * The fact schema `emitFacts` writes: `facts@2` (the default since
     * stable file keys, site lines relative to their
     * declaration, `decl_pos`, `ref`, `registration`, `parse_error`; see
     * `schemas/facts@2.json`) or `facts@1`. Only read with `emitFacts`.
     */
    factsScheme?: 'facts@1' | 'facts@2';
    /** Metadata written with the facts (`engine`, `parser`); only read with `emitFacts`. */
    facts?: FactsArrowOptions;
}
export interface JavaGraph {
    scheme: typeof JAVA_GRAPH_SCHEME;
    ids: 'ids@0.1';
    files: StableIdFile[];
    edges: CallEdge[];
    unresolved: UnresolvedCall[];
    references: ReferenceEdge[];
    loads: {
        from: string;
        to: string;
    }[];
    entryScheme: 'entry-index@0.1';
    entries: TsEntry[];
    unresolvedRegistrations: UnresolvedRegistration[];
    partial: string[];
    typeOnly: string[];
    /** Call sites from the navigation index; equals the distinct sites over `edges` and `unresolved`. */
    sites: number;
    /** The fact relations as Arrow IPC bytes (`facts@2`, or `facts@1` under `factsScheme`); present only under `emitFacts: 'arrow'`. */
    facts?: FactsArrow | Facts2Arrow;
}
/** Java graph facts for a set of files. Deterministic: the same files give the same graph. */
export declare function buildJavaGraph(files: readonly JavaSourceFile[], options?: JavaGraphOptions): Promise<JavaGraph>;
//# sourceMappingURL=java-graph.d.ts.map