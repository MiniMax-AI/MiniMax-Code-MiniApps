/**
 * Java entry points declared outside Java source (`entry-index@0.1`): the
 * classes and methods a runtime instantiates or calls because a registering
 * file names them. The call graph cannot see these; without them every such
 * class looks unreached.
 *
 * The caller passes the files as text (the library reads none). Recognised by
 * path (`registrationFileKind`):
 *
 * - **OSGi Declarative Services** component descriptions (`OSGI-INF/*.xml`):
 *   each component's `implementation` class (`osgi-ds`), and the methods the
 *   runtime calls by name: `activate` / `deactivate` / `modified` on the
 *   component and `bind` / `unbind` / `updated` on its references
 *   (`declared`), plus the specification's default `activate` / `deactivate`
 *   when the class has them (`conventional`). `provide` interfaces are
 *   contracts, not entries: the implementation is the entry.
 * - **`META-INF/MANIFEST.MF`**: `Bundle-Activator` (`lifecycle`); and the
 *   packages of `Export-Package`, whose public top-level types are `export`
 *   entries only when the caller asks for them (a library's surface).
 * - **Eclipse `plugin.xml` / `fragment.xml`**: every `class` attribute inside
 *   an `<extension>`, any `:data` suffix dropped (`extension-point`, the
 *   source naming the point).
 * - **Servlet `web.xml` / `web-fragment.xml`**: `servlet-class` (`route`, its
 *   `servlet-mapping` URL patterns as paths), `filter-class` (`route`,
 *   middleware) and `listener-class` (`lifecycle`).
 *
 * This module only reads the files. `buildJavaGraph` resolves the names
 * against the tree's declarations (a type for a class name, a method for a
 * member name, looked up through in-tree superclasses) and records a name it
 * cannot resolve as an unresolved registration, never dropping it.
 */
import type { EntryCertainty, EntryKind } from './ts-entry-tables.js';
/** A registering file as the caller read it. */
export interface RegistrationFile {
    /** Repository-relative path, `/`-separated. */
    path: string;
    text: string;
}
export type RegistrationFileKind = 'osgi-ds' | 'manifest' | 'plugin' | 'web';
/** Which kind of registering file `path` is, by its name and directory; `null` for any other file. */
export declare function registrationFileKind(path: string): RegistrationFileKind | null;
/** One name a registering file gives, before it is resolved. */
export interface Registration {
    kind: EntryKind;
    /**
     * The registration form (`OSGI-INF implementation`, `Bundle-Activator`,
     * `plugin.xml <point>`, `web.xml servlet-class` …): the entry's evidence and
     * its `facts@1` `source`. Never a path or a line, so a moved registration keeps its key.
     */
    source: string;
    certainty: EntryCertainty;
    /** The class as written: a binary (`a.B$C`) or canonical (`a.B.C`) name. */
    className: string;
    /** A method of the class the runtime calls by name. */
    member?: string;
    /** Only an entry when the class has the member; otherwise nothing, not an unresolved name. */
    optional?: boolean;
    framework: string;
    /** Routes: the HTTP method (`ANY` for a servlet, `USE` for a filter). */
    method?: string;
    path?: string;
    surface?: 'middleware';
    file: string;
    /** 1-based line and 0-based column of the registration in its file. */
    line: number;
    col: number;
}
/** A package a bundle exports (`Export-Package`). */
export interface ExportedPackage {
    name: string;
    file: string;
    line: number;
}
export interface RegistrationScan {
    registrations: Registration[];
    exportedPackages: ExportedPackage[];
}
/** Read every registering file; files of no known kind are ignored. Deterministic in the input order. */
export declare function scanRegistrations(files: readonly RegistrationFile[]): RegistrationScan;
interface Header {
    value: string;
    line: number;
}
/**
 * Main-section headers, keyed by lower-cased name (header names are
 * case-insensitive in a JAR manifest); a line starting with one space
 * continues the previous header.
 */
export declare function manifestHeaders(text: string): Map<string, Header>;
/** The package names of an `Export-Package` value (`a;b;version="1"` exports `a` and `b`). */
export declare function exportedPackageNames(value: string): string[];
export {};
//# sourceMappingURL=java-registrations.d.ts.map