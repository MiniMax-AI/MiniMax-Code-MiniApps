/**
 * TypeScript/JavaScript call edges keyed by stable declaration ids.
 *
 * Every call site in a set of files becomes either an **edge** from the
 * enclosing declaration to the declaration(s) it can run, labelled with the
 * same tiers as the Java navigation index, or an **unresolved** site with a
 * reason from the same closed vocabulary. Nothing is dropped silently: the
 * two lists together account for every call and `new` expression walked.
 *
 * Tiers:
 * - `exact` — the callee is a single declaration with a body, bound through
 *   lexical scope, an import, a namespace, a class name, or a receiver whose
 *   type is known (a type annotation, a `new` initializer, `this`, `super`)
 *   and whose method no subtype in the tree overrides.
 * - `polymorphic` — the receiver's type is known and dispatch is open: the
 *   method is abstract or on an interface, or a subtype overrides it. One
 *   edge per body that could run, each carrying `via` (the declaring member).
 * - `inferred` — a member call on a receiver of unknown type, bound by the
 *   method's name alone to every method of that name in the tree. Reported
 *   and labelled, never promoted.
 *
 * Bounds of this version, each surfacing as an unresolved site rather than
 * a guess: no type inference beyond the shapes above (a call's return type is
 * not followed); `tsconfig` path aliases only through `moduleAliases`; JSX
 * element rendering is not a call; module-level names are importable whether
 * or not they are exported.
 */
import type { StableIdFile, StableIdOptions } from '../stable-ids/types.js';
import type { Tier, UnresolvedReason } from './types.js';
import { type EntryCertainty, type EntryKind, type EntryTables } from './ts-entry-tables.js';
export declare const TS_CALL_EDGES_SCHEME: 'ts-call-edges@0.1';
export interface TsSourceFile {
    /** Repository-relative path, `/`-separated. */
    path: string;
    code: string;
    /** Stable-id options for this file (package name and root, module). */
    ids?: StableIdOptions;
}
export interface TsPackageManifest {
    /** The package's directory, repository-relative (`''` for the root). */
    root: string;
    /** The text of its `package.json`. */
    packageJson: string;
    /** The text of its Expo `app.json`, when there is one (config plugins). */
    appJson?: string;
}
export interface TsCallGraphOptions {
    /** Non-relative import prefixes mapped to repository paths, e.g. `{ '@app/': 'src/' }`. */
    moduleAliases?: Readonly<Record<string, string>>;
    /** Most `inferred` edges one site may carry; beyond it the site is unresolved. Default 16. */
    maxInferred?: number;
    /** Package manifests: `main`/`module`/`exports` files give `export` entries, `bin` files `main` entries. */
    packages?: readonly TsPackageManifest[];
    /** Files whose exports are entries, in addition to the manifests'. */
    exportRoots?: readonly string[];
    /** Files run as programs (`main` entries), in addition to `bin`. */
    mainFiles?: readonly string[];
    /** Framework recognition data; defaults to `DEFAULT_ENTRY_TABLES`. */
    entryTables?: EntryTables;
    /**
     * Turn on file-route conventions for these repository directories even
     * without a manifest naming the framework (`{ next: [''] }` for a Next.js
     * app at the root).
     */
    fileRouteRoots?: {
        next?: readonly string[];
    };
}
/** An entry point: a declaration the program's environment runs (`entry-index@0.1`). */
export interface TsEntry {
    /** The handler's declaration id (the module's for `main` and test files). */
    id: string;
    kind: EntryKind;
    certainty: EntryCertainty;
    framework?: string;
    /** Routes: the HTTP method, upper case. */
    method?: string;
    /**
     * Routes: the full path — mount prefixes composed (`app.use('/api', r)`,
     * nested React Router routes), file routes from the file's path. One entry
     * per distinct mount chain.
     */
    path?: string;
    /** Routes: the path as registered, when mounts changed it. */
    registeredPath?: string;
    /** Routes: the mount prefixes applied, outermost first, when there are any. */
    mounts?: string[];
    /** Routes: what the route serves — an API handler, a page, a layout around pages, or middleware. */
    surface?: 'api' | 'page' | 'layout' | 'middleware';
    file: string;
    line: number;
    evidence: string;
    /**
     * Java: the constructors the runtime that registered the class runs when it
     * instantiates it (a registering file's class, a `META-INF/services` class;
     * not `Class.forName`, which only loads). Reach roots them with the type.
     */
    constructors?: string[];
}
/** A registration the recognizers saw but could not tie to a declaration. */
export interface UnresolvedRegistration {
    site: CallEdgeSite;
    reason: 'handler-unresolved' | 'manifest-unresolved' | 'mount-unresolved';
    evidence: string;
    /** The declaration whose body holds the site (Java, #1092); reach counts the site only when it is reached. */
    from?: string;
    /** The type the loaded class must be, as written or imported (Java, #1092), when the site's method says so. */
    bound?: string[];
    /**
     * The in-tree types that satisfy `bound` (the type and its subtypes). When present, the
     * site can only name declarations of these types; empty means it names nothing in the tree.
     */
    boundTypes?: string[];
}
/** A function or class used as a value (passed, stored, returned, rendered): it may run. */
export interface ReferenceEdge {
    from: string;
    to: string;
    site: CallEdgeSite;
}
/** Resolved `extends` target for a class declaration. */
export type ClassExtendsTarget = {
    kind: 'in-tree';
    to: string;
} | {
    kind: 'external';
    name: string;
    module: string | null;
};
/** Class heritage (`extends` / `implements`) at the declaration site. */
export interface ClassHeritage {
    class: string;
    extends?: ClassExtendsTarget;
    implements: string[];
    site: CallEdgeSite;
}
/**
 * A body reads or writes a field of its own class (`this.x`, also through an
 * accessor): whenever the body runs, the field is in use.
 */
export interface FieldUseEdge {
    from: string;
    to: string;
    site: CallEdgeSite;
}
/** A module loads another (static import, re-export or `require`). Module declaration ids. */
export interface ImportEdge {
    from: string;
    to: string;
}
/**
 * A body loads a module when it runs: `import('./m')` or `require('./m')`
 * with a literal specifier inside a function. `from` is the enclosing
 * declaration, `to` the loaded module's declaration. Top-level loads are
 * `imports` instead.
 */
export interface LoadEdge {
    from: string;
    to: string;
    site: CallEdgeSite;
}
/** `methodName` of an unresolved site that loads a module by a computed specifier (`import(name)`). */
export declare const COMPUTED_MODULE_LOAD: '<module>';
export interface CallEdgeSite {
    file: string;
    /** 1-based. */
    line: number;
    /** 0-based. */
    col: number;
}
export interface CallEdge {
    /** The enclosing declaration's id (the module's for top-level code). */
    from: string;
    /** The declaration that can run. */
    to: string;
    tier: Tier;
    /** The name as written at the site (`new` sites: the class name). */
    methodName: string;
    site: CallEdgeSite;
    /** On `polymorphic`: the member the receiver's static type declares. */
    via?: string;
    /** How the tier was reached, in one line. */
    evidence: string;
}
export interface UnresolvedCall {
    from: string;
    methodName: string;
    site: CallEdgeSite;
    reason: UnresolvedReason;
    evidence: string;
    /** Java `external` sites: the library type the call lands on (`java-graph@0.1`). */
    receiver?: string;
    /**
     * npm package of an `external` site (`semver`, `@scope/name`), the bare
     * package of the import specifier. Absent on a Java site, a global, and a
     * built-in type's method.
     */
    package?: string;
    /**
     * Set when a computed property call names only these declarations: the
     * exports of a module namespace, or the members of the class of `this`.
     * Absent on a computed callee whose receiver is unknown, which can name
     * any declaration.
     */
    binds?: readonly string[];
}
/** A `this[k]` read or an escaping `this`: the body may read `to` without naming it. */
export interface OpenField {
    from: string;
    to: string;
    site: CallEdgeSite;
}
export interface TsCallGraph {
    scheme: typeof TS_CALL_EDGES_SCHEME;
    ids: 'ids@0.1';
    /** The stable ids of every file, in path order. */
    files: StableIdFile[];
    edges: CallEdge[];
    unresolved: UnresolvedCall[];
    /** Files that did not parse cleanly; their sites may be missing. */
    partial: string[];
    /** Call and `new` sites walked; equals the distinct sites over `edges` and `unresolved`. */
    sites: number;
    references: ReferenceEdge[];
    /** `extends` / `implements` on class declarations (additive; empty when none). */
    heritage: ClassHeritage[];
    /** `this.x` reads and writes of the enclosing class's fields and accessors. */
    fieldUses: FieldUseEdge[];
    /** `this[k]` reads and escaping `this`: any field of the class may be read. */
    openFields: OpenField[];
    imports: ImportEdge[];
    /** Module loads inside bodies (`import()` / `require()` with a literal specifier). */
    loads: LoadEdge[];
    /** Declarations that exist only for the type checker: interfaces, type aliases, signatures, ambient declarations. */
    typeOnly: string[];
    entryScheme: 'entry-index@0.1';
    entries: TsEntry[];
    unresolvedRegistrations: UnresolvedRegistration[];
}
/** Join route segments: one `/` between parts, none trailing (except the root). */
export declare function joinRoutePath(parts: readonly string[]): string;
/**
 * Call edges for a set of TypeScript/JavaScript files. Files of other
 * extensions are ignored. Deterministic: the same files give the same graph.
 */
export declare function buildTsCallGraph(files: readonly TsSourceFile[], options?: TsCallGraphOptions): Promise<TsCallGraph>;
//# sourceMappingURL=ts-call-edges.d.ts.map