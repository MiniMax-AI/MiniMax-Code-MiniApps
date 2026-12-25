/**
 * Entry-point recognition data for Java (`entry-index@0.1`).
 *
 * Framework knowledge as tables: an annotation (by package and simple name)
 * marks a method or a class as an entry of some kind. A consumer may pass
 * its own tables to `buildJavaGraph`.
 */
import type { EntryKind } from './ts-entry-tables.js';
export interface JavaAnnotationRow {
    /** Packages the annotation may come from; an import, a wildcard or a qualified name must match one. */
    packages: readonly string[];
    names: readonly string[];
    kind: EntryKind;
    on: 'method' | 'class';
}
export interface JavaRouteRow {
    packages: readonly string[];
    /** Method annotation → HTTP method; `null` reads the method from a `method =` attribute (Spring `@RequestMapping`), else `ANY`. */
    verbs: Readonly<Record<string, string | null>>;
    /** The annotation carrying a path (class prefix, and on methods where the verb annotation has none). */
    pathAnnotation?: string;
    framework: string;
}
export interface JavaServletRow {
    packages: readonly string[];
    /** The supertype (simple name) that makes a class a servlet or filter. */
    supertype: string;
    /** Method name → HTTP method (`USE` for filters), or `lifecycle`. */
    methods: Readonly<Record<string, string>>;
    /** The class annotation whose `value` / `urlPatterns` give the path. */
    pathAnnotation: string;
    surface?: 'middleware';
    framework: string;
}
/**
 * A type the framework instantiates and calls by method name: marked by a
 * class annotation or by a supertype. The named methods it declares are
 * entries, and so are its constructors (or the type, when it declares
 * none) when the framework constructs it.
 */
export interface JavaTypeEntryRow {
    /** Packages the annotation or the supertype must come from (an import, a wildcard or a qualified name). */
    packages: readonly string[];
    /** Class annotations (simple names) that mark the type. */
    annotations?: readonly string[];
    /** Direct supertypes (simple names, `extends` or `implements`) that mark the type. */
    supertypes?: readonly string[];
    /** Method name → the entry kind of that method. */
    methods: Readonly<Record<string, EntryKind>>;
    /**
     * The parameter count the framework calls the named methods with. Only an
     * overload with that count is an entry; any count when absent.
     */
    arity?: number;
    /** The entry kind of the constructors, when the framework constructs the type. */
    constructs?: EntryKind;
    /** An annotation attribute whose string value names the entry (a goal, a command), shown in the evidence. */
    nameAttribute?: string;
    framework: string;
}
export interface JavaEntryTables {
    routes: readonly JavaRouteRow[];
    servlets: readonly JavaServletRow[];
    annotations: readonly JavaAnnotationRow[];
    /** Types the framework runs by method name (Maven goals). Absent in older tables: none. */
    types?: readonly JavaTypeEntryRow[];
    /** Repository paths of test sources. */
    testFile: RegExp;
}
export declare const DEFAULT_JAVA_ENTRY_TABLES: JavaEntryTables;
//# sourceMappingURL=java-entry-tables.d.ts.map