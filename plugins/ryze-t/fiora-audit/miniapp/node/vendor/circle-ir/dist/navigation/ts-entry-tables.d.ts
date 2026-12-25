/**
 * Entry-point recognition data for TypeScript/JavaScript (`entry-index@0.1`).
 *
 * Framework knowledge lives here as tables, not as branches in the
 * extractor: adding a framework is a row plus fixtures. A consumer may pass
 * its own tables to `buildTsCallGraph` in place of these defaults.
 */
export type EntryKind = 'route' | 'listener' | 'scheduled' | 'main' | 'export' | 'bean' | 'reflection' | 'lifecycle' | 'test' | 'osgi-ds' | 'extension-point';
/** `declared` and `conventional` can close a path; `inferred` only keeps code alive. */
export type EntryCertainty = 'declared' | 'conventional' | 'inferred';
export interface RouteRegistrarTable {
    /** Packages whose default or named export creates a router or app. */
    packages: readonly string[];
    /** Method names on the router that register a handler under a path. */
    verbs: readonly string[];
    /** Method names that mount a router or middleware under an optional prefix (`app.use('/api', r)`). */
    mountVerbs?: readonly string[];
    /** Method name that scopes a path for chained verbs (`router.route('/x').get(h)`). */
    routeChain?: string;
}
export interface ReactRouterTable {
    packages: readonly string[];
    /** JSX elements that declare a route (`<Route path="/x" element={<Page/>}/>`). */
    routeElements: readonly string[];
    /** Functions taking an array of route objects (`createBrowserRouter([...])`). */
    routerFactories: readonly string[];
}
export interface FileRoutesTable {
    /** The dependency in `package.json` that turns the file conventions on. */
    dependency: string;
}
export interface DecoratorEntryRow {
    /** The package the decorator is imported from. */
    package: string;
    names: readonly string[];
    kind: EntryKind;
    /** What the decorator marks: a method is the entry, or the class (its constructor). */
    on: 'method' | 'class';
    /** For routes: the class decorator whose first string argument is the path prefix. */
    prefixFrom?: string;
}
export interface TestRunnerTable {
    /** Global functions whose function arguments the runner calls. */
    functions: readonly string[];
    /** Files the runner loads, by repository-relative path. */
    filePattern: RegExp;
}
/** Programs. A `package.json` script argument that names a code file in the tree is one. */
export interface ScriptTable {
    /** Directories, relative to a package root, whose files are run as programs. */
    dirs: readonly string[];
    /** A file starting with `#!` is a program. */
    shebang: boolean;
}
/**
 * A file a tool loads by its name or place (`metro.config.js`, `__mocks__/`),
 * recognised only when the package depends on one of `dependencies`.
 */
export interface ToolFileRow {
    dependencies: readonly string[];
    /** Matched against the path relative to the package root. */
    pattern: RegExp;
    kind: EntryKind;
    /** The tool, named in the entry's evidence and `framework`. */
    tool: string;
}
/** Expo: expo-router file routes under `app/` and config plugins named in `app.json` / `app.config.*`. */
export interface ExpoTable {
    /** Any of these dependencies turns the conventions on. */
    dependencies: readonly string[];
}
/**
 * React Native platform files: Metro resolves `import './Button'` to
 * `Button.ios.tsx`, `Button.android.tsx`, `Button.native.tsx` or
 * `Button.web.tsx` by the platform it builds for, so every variant is as
 * live as the import. Recognised only when the package depends on one of
 * `dependencies`.
 */
export interface PlatformFilesTable {
    dependencies: readonly string[];
    /** Platform suffixes, without the dot. */
    platforms: readonly string[];
}
export interface EntryTables {
    routes: RouteRegistrarTable;
    decorators: readonly DecoratorEntryRow[];
    tests: TestRunnerTable;
    /** React Router route declarations; absent turns them off. */
    reactRouter?: ReactRouterTable;
    /** Next.js file routes (`pages/`, `app/`, `middleware`); absent turns them off. */
    nextFileRoutes?: FileRoutesTable;
    /** Programs: files named in `package.json` scripts, script directories, shebang files; absent turns them off. */
    scripts?: ScriptTable;
    /** Tool-loaded files (React Native, Expo, Jest, Vitest, Vite); absent turns them off. */
    toolFiles?: readonly ToolFileRow[];
    /** Expo routes and config plugins; absent turns them off. */
    expo?: ExpoTable;
    /** React Native platform-specific files; absent turns them off. */
    platformFiles?: PlatformFilesTable;
}
/**
 * Platform suffixes React Native resolves (`Button.ios.tsx`, `index.android.js`):
 * the core platforms, `native` and `web`, and `windows` / `macos` for
 * react-native-windows and react-native-macos. One list for the platform-file
 * and entry rows below.
 */
export declare const RN_PLATFORM_SUFFIXES: readonly string[];
export declare const DEFAULT_ENTRY_TABLES: EntryTables;
//# sourceMappingURL=ts-entry-tables.d.ts.map