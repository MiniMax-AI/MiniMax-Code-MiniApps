/**
 * Cross-File Call Resolution
 *
 * Resolves method calls to their definitions across file boundaries,
 * enabling cross-file taint tracking.
 */
import { SymbolTable } from './symbol-table.js';
import { TypeHierarchyResolver } from './type-hierarchy.js';
import { constLookupTables, isConstTableLookup } from '../analysis/const-table-lookup.js';
import { defaultValueBranchKeepsTaint } from '../analysis/branch-arms.js';
import { isJavaNonTextParamType } from '../analysis/java-param-types.js';
import { isTestPath } from '../analysis/path-classification.js';
import { goDeclarationsOf, goInterfaceMethods, goMethodReceiver, goNamedType, goPackageVars, goResultType, } from './go-receivers.js';
import { blankCalls, pythonDerivedNames, pythonMentions, pythonSanitizerNamesFor } from '../analysis/python-derived-names.js';
export function buildFileIndex(ir) {
    const callsByLine = new Map();
    for (const c of ir.calls) {
        const ln = c.location.line;
        let arr = callsByLine.get(ln);
        if (!arr) {
            arr = [];
            callsByLine.set(ln, arr);
        }
        arr.push(c);
    }
    const defsByLine = new Map();
    for (const d of ir.dfg.defs) {
        let arr = defsByLine.get(d.line);
        if (!arr) {
            arr = [];
            defsByLine.set(d.line, arr);
        }
        arr.push(d);
    }
    const usesByLine = new Map();
    for (const u of ir.dfg.uses) {
        let arr = usesByLine.get(u.line);
        if (!arr) {
            arr = [];
            usesByLine.set(u.line, arr);
        }
        arr.push(u);
    }
    // Sort once for efficient range slicing per method.
    const callsSorted = [...ir.calls].sort((a, b) => a.location.line - b.location.line);
    const sinksSorted = [...ir.taint.sinks].sort((a, b) => a.line - b.line);
    const defsSorted = [...ir.dfg.defs].sort((a, b) => a.line - b.line);
    const callsByMethod = new Map();
    const sinksByMethod = new Map();
    const defsByMethod = new Map();
    for (const type of ir.types) {
        for (const method of type.methods) {
            const start = method.start_line;
            const end = method.end_line;
            const inCalls = [];
            for (const c of callsSorted) {
                const ln = c.location.line;
                if (ln < start)
                    continue;
                if (ln > end)
                    break;
                inCalls.push(c);
            }
            callsByMethod.set(method, inCalls);
            const inSinks = [];
            for (const s of sinksSorted) {
                if (s.line < start)
                    continue;
                if (s.line > end)
                    break;
                inSinks.push(s);
            }
            sinksByMethod.set(method, inSinks);
            const inDefs = [];
            for (const d of defsSorted) {
                if (d.line < start)
                    continue;
                if (d.line > end)
                    break;
                inDefs.push(d);
            }
            defsByMethod.set(method, inDefs);
        }
    }
    return { callsByLine, defsByLine, usesByLine, callsByMethod, sinksByMethod, defsByMethod };
}
/**
 * CrossFileResolver - Resolves calls and tracks taint across files
 */
/**
 * Escape a string for safe interpolation into a `new RegExp(...)`. A method
 * parameter name can be a Python starred parameter (`*args`, `**kwargs`), and
 * `*` is a regex quantifier — an unescaped interpolation throws "Nothing to
 * repeat" and fails the whole project analysis closed (cognium-dev#458). Such a
 * key never matches a `\b`-anchored expression, so escaping fixes the crash
 * without changing any resolved flow.
 */
/** Decorators that keep a Python function's parameters as written. */
const PY_SIGNATURE_KEEPING_DECORATORS = new Set([
    'staticmethod', 'classmethod', 'property', 'cached_property', 'abstractmethod', 'override',
    'overload', 'lru_cache', 'cache', 'wraps', 'setter', 'getter', 'deleter',
]);
/** A Python keyword argument: `term=q` → `term`. */
const PY_KEYWORD_ARG = /^\s*([\p{L}_][\p{L}\p{N}_]*)\s*=(?!=)/u;
/**
 * The parameters of Python `method` that the arguments at `positions` of
 * `call` bind: a keyword argument (`term=q`) by its name, a positional one by
 * its position, after the `self` / `cls` a bound method call fills. When the
 * positions cannot be trusted every parameter but `self` / `cls` is returned,
 * as the match by name did before: a decorator other than a few that keep the
 * signature (one may inject an argument, `@with_conn def search(self, db,
 * owner_id, term)`), a `*` / `**` argument or parameter, more positional
 * arguments than parameters, or a keyword the signature does not name.
 */
function pythonBoundParams(ir, method, call, positions) {
    const names = method.parameters.map(p => p.name);
    const all = names.map(n => n.replace(/^\*+/, '')).filter(n => n && n !== 'self' && n !== 'cls');
    const owner = ir.types.find(t => t.methods.includes(method));
    const decorators = method.annotations.map(a => {
        const paren = a.indexOf('(');
        return (paren >= 0 ? a.slice(0, paren) : a).split('.').pop()?.trim() ?? '';
    });
    if (decorators.some(d => !PY_SIGNATURE_KEEPING_DECORATORS.has(d)))
        return all;
    if (names.some(n => n.startsWith('*')))
        return all;
    const isStatic = decorators.includes('staticmethod');
    // `obj.m(x)` and `Cls.m(x)` on a classmethod fill the first parameter;
    // `Cls.m(obj, x)` on a plain method does not.
    const unbound = owner !== undefined && call.receiver === owner.name && !decorators.includes('classmethod');
    const bound = owner !== undefined && owner.name !== '<module>' && !isStatic && !unbound;
    const params = bound ? names.slice(1) : names;
    const out = new Set();
    let positional = 0;
    for (const arg of call.arguments) {
        const expr = arg.expression ?? '';
        if (expr.trimStart().startsWith('*'))
            return all;
        const kw = PY_KEYWORD_ARG.exec(expr);
        if (kw) {
            if (!params.includes(kw[1]))
                return all;
            if (positions.includes(arg.position))
                out.add(kw[1]);
            continue;
        }
        if (positional >= params.length)
            return all;
        if (positions.includes(arg.position))
            out.add(params[positional]);
        positional++;
    }
    return out.size > 0 ? [...out] : all;
}
/** `pkg` + `mod` → `pkg.mod`; `.` + `mod` → `.mod`; `..` + `x` → `..x`. */
function joinPythonModuleSpec(pkg, name) {
    return pkg.endsWith('.') ? `${pkg}${name}` : `${pkg}.${name}`;
}
/**
 * A test source: a file under a test directory (`src/test/java/…`, `test/`,
 * `tests/`, `__tests__/`) or a test file by its name (`*Test.java`,
 * `*.spec.ts`, `*_test.go`). Test code is not on the production classpath or
 * in the production bundle, so a production call never dispatches into it.
 */
function isTestSource(file) {
    return /(?:^|[\\/])(?:test|tests|__tests__)[\\/]/i.test(file) || isTestPath(file);
}
function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
/**
 * First elements of Go standard library import paths (`net/http`, `os/exec`).
 * An import path whose first element has no dot and is one of these is a
 * standard library package, never a project package of the same last name.
 */
const GO_STD_ROOTS = new Set([
    'archive', 'bufio', 'builtin', 'bytes', 'cmp', 'compress', 'container', 'context', 'crypto', 'database',
    'debug', 'embed', 'encoding', 'errors', 'expvar', 'flag', 'fmt', 'go', 'hash', 'html', 'image', 'index',
    'io', 'iter', 'log', 'maps', 'math', 'mime', 'net', 'os', 'path', 'plugin', 'reflect', 'regexp',
    'runtime', 'slices', 'sort', 'strconv', 'strings', 'sync', 'syscall', 'testing', 'text', 'time',
    'unicode', 'unique', 'unsafe', 'weak',
]);
/** Directory part of a file path (`/`- or `\\`-separated); '' when there is none. */
function dirOf(file) {
    const i = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'));
    return i < 0 ? '' : file.slice(0, i);
}
function isJavaIdent(s) {
    if (!s)
        return false;
    const first = s[0];
    if (first !== '_' && !((first >= 'A' && first <= 'Z') || (first >= 'a' && first <= 'z')))
        return false;
    for (let i = 1; i < s.length; i++) {
        const c = s[i];
        if (c === '_' || (c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z'))
            continue;
        return false;
    }
    return true;
}
/** Single-statement body `fieldName = paramName` for a one-param static setter. */
function parseJavaStaticFieldAssignment(inner) {
    let s = inner.trim();
    if (s.endsWith(';'))
        s = s.slice(0, -1).trim();
    const eq = s.indexOf('=');
    if (eq < 0)
        return null;
    const field = s.slice(0, eq).trim();
    const param = s.slice(eq + 1).trim();
    if (!isJavaIdent(field) || !isJavaIdent(param))
        return null;
    if (s.slice(eq + 1).includes('='))
        return null;
    return { field, param };
}
/** Body that is only `return fieldName` or `return this.fieldName`. */
function parseJavaStaticGetterReturn(inner) {
    let s = inner.trim();
    if (!s.startsWith('return'))
        return null;
    s = s.slice('return'.length).trim();
    if (s.endsWith(';'))
        s = s.slice(0, -1).trim();
    if (s.startsWith('this.'))
        s = s.slice(5);
    if (!isJavaIdent(s))
        return null;
    return s;
}
/** Body `return OtherType.staticMethod()`. */
function parseJavaStaticDelegateReturn(inner) {
    let s = inner.trim();
    if (!s.startsWith('return'))
        return null;
    s = s.slice('return'.length).trim();
    if (s.endsWith(';'))
        s = s.slice(0, -1).trim();
    const paren = s.indexOf('(');
    if (paren < 0 || !s.endsWith(')'))
        return null;
    const call = s.slice(0, paren).trim();
    const dot = call.lastIndexOf('.');
    if (dot < 0)
        return null;
    const type = call.slice(0, dot);
    const method = call.slice(dot + 1);
    if (!isJavaIdent(type) || !isJavaIdent(method))
        return null;
    if (s.slice(paren + 1, -1).trim() !== '')
        return null;
    return { type, method };
}
/** Field annotations that mark a framework-injected field (Spring, JSR-330, Jakarta). */
const JAVA_INJECT_ANNOTATIONS = new Set(['Autowired', 'Inject', 'Resource']);
/** `GetMapping("/x")` → `GetMapping`; `lombok.RequiredArgsConstructor` → `RequiredArgsConstructor`. */
function annotationName(annotation) {
    const paren = annotation.indexOf('(');
    const bare = (paren >= 0 ? annotation.slice(0, paren) : annotation).trim();
    return bare.slice(bare.lastIndexOf('.') + 1);
}
/**
 * The type a declaration names, without type arguments: `Repo<User>` → `Repo`,
 * `com.x.Repo` stays qualified. Null for arrays, unions, function types and
 * anything else that is not one named type.
 */
function declaredTypeName(text) {
    const s = text.trim();
    const lt = s.indexOf('<');
    if (lt >= 0 && !s.endsWith('>'))
        return null;
    const t = (lt >= 0 ? s.slice(0, lt) : s).trim();
    return /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(t) ? t : null;
}
/**
 * Java fields a class receives by dependency injection, as receiver
 * expression (`repo`, `this.repo`) → declared type. A field counts when it is
 * annotated `@Autowired` / `@Inject` / `@Resource`, when a constructor takes a
 * parameter of its type (constructor injection, with or without
 * `@Autowired`), or when Lombok generates that constructor
 * (`@RequiredArgsConstructor` for final fields, `@AllArgsConstructor`).
 */
function javaInjectedFields(type) {
    const out = new Map();
    const classAnnotations = new Set(type.annotations.map(annotationName));
    const lombokRequired = classAnnotations.has('RequiredArgsConstructor');
    const lombokAll = classAnnotations.has('AllArgsConstructor');
    const ctorParamTypes = new Set();
    for (const m of type.methods) {
        if (m.name !== type.name)
            continue;
        for (const p of m.parameters) {
            const t = p.type ? declaredTypeName(p.type) : null;
            if (t)
                ctorParamTypes.add(t);
        }
    }
    for (const f of type.fields) {
        if (!f.type || f.modifiers.includes('static'))
            continue;
        const t = declaredTypeName(f.type);
        if (!t)
            continue;
        const injected = f.annotations.some(a => JAVA_INJECT_ANNOTATIONS.has(annotationName(a)))
            || ctorParamTypes.has(t)
            || lombokAll
            || (lombokRequired && f.modifiers.includes('final'));
        if (!injected)
            continue;
        out.set(f.name, f.type);
        out.set(`this.${f.name}`, f.type);
    }
    return out;
}
/**
 * TypeScript constructor parameters a class keeps as members, as receiver
 * expression (`this.svc`) → declared type: parameter properties
 * (`constructor(private svc: PingService)`, `private readonly`, `public`,
 * `protected`, `readonly`) and parameters the constructor body assigns
 * (`this.svc = svc`). The IR does not record parameter modifiers, so this reads
 * the constructor's source text.
 */
function tsInjectedProperties(type, lines) {
    const out = new Map();
    if (!lines)
        return out;
    const ctor = type.methods.find(m => m.name === 'constructor');
    if (!ctor)
        return out;
    const text = lines.slice(ctor.start_line - 1, ctor.end_line).join('\n');
    for (const p of ctor.parameters) {
        if (!p.type || !/^[A-Za-z_$][\w$]*$/.test(p.name))
            continue;
        const name = escapeRegExp(p.name);
        const property = new RegExp(`(?:^|[\\s(,])(?:public|private|protected|readonly)\\s+(?:readonly\\s+)?${name}\\s*\\??\\s*:`);
        if (property.test(text))
            out.set(`this.${p.name}`, p.type);
        const assigned = new RegExp(`\\bthis\\.([A-Za-z_$][\\w$]*)\\s*=\\s*${name}\\s*(?=[;}\\n]|$)`, 'g');
        for (const m of text.matchAll(assigned))
            out.set(`this.${m[1]}`, p.type);
    }
    return out;
}
/** `a/b/./c/../d` → `a/b/d`, keeping a leading `/`. */
function normalizeModulePath(p) {
    const parts = [];
    for (const part of p.split('/')) {
        if (part === '' || part === '.')
            continue;
        if (part === '..')
            parts.pop();
        else
            parts.push(part);
    }
    return (p.startsWith('/') ? '/' : '') + parts.join('/');
}
/** File path without a JS/TS extension. */
function withoutScriptExtension(file) {
    return file.replace(/\.(?:d\.)?[cm]?[jt]sx?$/, '');
}
/**
 * Can the module specifier `spec`, imported in `fromFile`, name `file`? A
 * relative specifier must resolve to it (`./ping.service`, `./ping.service.js`,
 * `./ping` for `ping/index.ts`); any other (a path alias such as
 * `src/ping/ping.service` or `@app/ping.service`) must end in its base name.
 */
function moduleSpecifierNames(spec, fromFile, file) {
    const target = withoutScriptExtension(file);
    const bare = withoutScriptExtension(spec);
    if (spec.startsWith('.')) {
        const slash = fromFile.lastIndexOf('/');
        const base = normalizeModulePath(slash >= 0 ? `${fromFile.slice(0, slash)}/${bare}` : bare);
        return target === base || target === `${base}/index`;
    }
    const last = bare.slice(bare.lastIndexOf('/') + 1);
    return last !== '' && (target === last || target.endsWith(`/${last}`));
}
export class CrossFileResolver {
    // -- pre-3.89.0 pre-index cache (see FileIndex above) --
    fileIndexes = new WeakMap();
    getFileIndex(ir) {
        let idx = this.fileIndexes.get(ir);
        if (idx)
            return idx;
        idx = buildFileIndex(ir);
        this.fileIndexes.set(ir, idx);
        return idx;
    }
    symbolTable;
    typeHierarchy;
    // Cache: file -> IR
    fileIRs = new Map();
    sourceLines;
    // Cache: method FQN -> taint info
    methodTaintInfo = new Map();
    /**
     * The same summaries keyed `${file}#${methodFqn}`. JS/TS module functions
     * share the FQN `<module>.<name>` across files, so a lookup by FQN alone can
     * return another file's function of the same name.
     */
    methodTaintInfoByFile = new Map();
    // Cache: `${typeFqn}.${fieldName}` -> field taint info
    fieldTaintInfo = new Map();
    /** cognium-dev#638 step 4 — `ClassName.staticField` written from a real source. */
    csharpStaticFieldWriters = new Map();
    /** cognium-dev#1455 — Java static field set from a cross-file param (`remember(v)`). */
    javaStaticFieldWriters = {};
    /** `${typeFqn}.${fieldName}` → static getter method FQN (e.g. `ShadowState.last`). */
    javaStaticFieldGetters = {};
    /** Wrapper static getter FQN → canonical getter FQN it delegates to. */
    javaStaticGetterDelegates = {};
    // Resolved calls cache
    resolvedCalls = new Map();
    /** Per file: lines holding a call that resolves into another file (see `forwardReachableDefs`). */
    crossFileCallLinesByFile = new Map();
    /** Per file: `variable@line` of a source → what `collectTaintReachable` found for it. */
    taintReachableByFile = new Map();
    /** Per file: the constant lookup tables its source declares (see `constTablesOf`). */
    constTablesByFile = new Map();
    /** Go: the project's Go files by directory (package), built on first use. */
    goFilesByDir;
    /** Go: every struct type of a project Go file outside tests, built on first use. */
    goStructs;
    /** Call sites `resolveCall` found no target for (same keys as `resolvedCalls`). */
    unresolvedCalls = new Set();
    /** Go: per directory, its package-level variables (see `goPackageVar`). */
    goPackageVarsByDir = new Map();
    /** JS/TS file → the `<module>` method it exports as default (null: none found). */
    jsDefaultExportNames = new Map();
    /** Per file: class → injected receiver expression → declared type (see `injectedReceiverType`). */
    injectedReceivers = new Map();
    /** Project classes and interfaces by FQN and by simple name, built on first use. */
    projectTypeIndex;
    constructor(symbolTable, typeHierarchy) {
        this.symbolTable = symbolTable;
        this.typeHierarchy = typeHierarchy;
    }
    /**
     * Add a file's IR for analysis
     */
    /**
     * Raw source lines per file. Optional: the JS/TS parameter-to-sink check reads a
     * def's right-hand side from them (the DFG carries none) to stop at literal-only
     * values; without them the check still runs, only less precisely.
     */
    setSourceLines(lines) {
        if (this.sourceLines !== lines) {
            // TypeScript injected receivers are read from source text: drop any
            // binding resolved before it was available.
            this.injectedReceivers.clear();
            this.resolvedCalls.clear();
            this.pythonSinkReach.clear();
            this.clearReachabilityCaches();
        }
        this.sourceLines = lines;
        this.jsDefaultExportNames.clear();
        this.jsNewBindings.clear();
        for (const [path, ir] of this.fileIRs) {
            this.analyzeJavaStaticFieldPairs(ir, path);
        }
    }
    addFile(filePath, ir) {
        this.projectTypeIndex = undefined;
        this.pythonFilesByModuleName = undefined;
        this.pythonSinkReach.clear();
        this.injectedReceivers.delete(filePath);
        this.jsNewBindings.delete(filePath);
        // Which calls resolve into another file depends on every file.
        this.clearReachabilityCaches();
        this.fileIRs.set(filePath, ir);
        this.symbolTable.addFromIR(ir, filePath);
        this.typeHierarchy.addFromIR(ir, filePath);
        // Analyze methods for taint propagation characteristics
        this.analyzeMethodTaint(ir, filePath);
        // Analyze cross-instance field bindings (constructor + setter writers)
        this.analyzeFieldTaint(ir, filePath);
        this.analyzeCSharpStaticFieldWriters(ir, filePath);
    }
    /**
     * Resolve a call to its target method(s)
     */
    resolveCall(call, fromFile) {
        // One entry per call site: `a.run(x) + b.run(y)` holds two calls of the
        // same name on one line, with different receivers and columns.
        const cacheKey = `${fromFile}:${call.location.line}:${call.location.column}:${call.receiver ?? ''}:${call.method_name}:${call.arguments.length}`;
        if (this.resolvedCalls.has(cacheKey)) {
            return this.resolvedCalls.get(cacheKey);
        }
        if (this.unresolvedCalls.has(cacheKey))
            return undefined;
        let resolved;
        // JS/TS: a call made through an import of a relative module resolves to
        // the function that module exports, before any name-based guess. Python:
        // the same for a module or function the file imports.
        const lang = this.fileIRs.get(fromFile)?.meta.language;
        if (lang === 'javascript' || lang === 'typescript') {
            resolved = this.resolveJsImportedCall(call, fromFile);
            // A receiver holding an instance of a known class is that class's
            // method; a class outside the project (or one without the method) is
            // not a project method that merely shares the name.
            if (!resolved) {
                const constructed = this.resolveJsConstructedReceiver(call, fromFile);
                if (constructed === null)
                    return undefined;
                resolved = constructed;
            }
        }
        else if (lang === 'python') {
            resolved = this.resolvePythonImportedCall(call, fromFile);
        }
        else if (lang === 'go') {
            // A call on a value is the method of the value's static type, or no
            // project method at all; a plain or package-qualified call is a
            // function of that package.
            const go = this.resolveGoCall(call, fromFile);
            if (go === null) {
                this.unresolvedCalls.add(cacheKey);
                return undefined;
            }
            resolved = go;
        }
        if (!resolved) {
            // Try to resolve based on receiver type; else a static or same-class call.
            resolved = call.receiver
                ? this.resolveWithReceiver(call, fromFile)
                : this.resolveStaticOrLocal(call, fromFile);
        }
        if (resolved) {
            this.resolvedCalls.set(cacheKey, resolved);
        }
        else {
            this.unresolvedCalls.add(cacheKey);
        }
        return resolved;
    }
    /**
     * Resolve call with a receiver (instance method call)
     */
    resolveWithReceiver(call, fromFile) {
        const receiver = call.receiver;
        // An injected receiver (`repo.find(q)` on a constructor-injected field,
        // `this.svc.ping(h)` on a parameter property) is typed by its declaration.
        // When that type is known not to hold the method in the project, no other
        // class's method of the same name is the target either.
        const injected = this.resolveInjectedReceiver(call, fromFile);
        if (injected !== undefined)
            return injected ?? undefined;
        // Preflight (#74 follow-up / Java cross-file E): the Java extractor
        // already populates `receiver_type_fqn` for invocations whose receiver
        // type can be resolved via imports/locals/fields. Honour it before
        // falling through to context-derived inference (which only handles a
        // few common abbreviations and constructor-defined locals).
        let receiverType = call.receiver_type_fqn ?? this.inferReceiverType(receiver, fromFile);
        if (!receiverType && call.receiver_type) {
            receiverType = this.symbolTable.resolveTypeName(call.receiver_type, fromFile);
        }
        if (receiverType) {
            // Look for method in the type
            const methodSymbol = this.symbolTable.findMethod(receiverType, call.method_name);
            if (methodSymbol) {
                // If the resolved method's parent is an interface, prefer a unique
                // implementor when one exists (Java cross-file E — interface
                // dispatch). The interface declaration carries no body so
                // taint-flow analysis through it is a dead end.
                const parent = methodSymbol.parentType
                    ? this.symbolTable.getSymbol(methodSymbol.parentType)
                    : undefined;
                if (parent && parent.kind === 'interface') {
                    const candidates = this.findPolymorphicCandidates(receiverType, call.method_name);
                    if (candidates.length > 0) {
                        const primary = candidates[0];
                        return {
                            call,
                            sourceFile: fromFile,
                            targetFile: primary.file,
                            targetMethod: primary.fqn,
                            targetClass: primary.parentType || receiverType,
                            resolution: 'polymorphic',
                            candidates: candidates.map(c => c.fqn),
                        };
                    }
                }
                return {
                    call,
                    sourceFile: fromFile,
                    targetFile: methodSymbol.file,
                    targetMethod: methodSymbol.fqn,
                    targetClass: methodSymbol.parentType || receiverType,
                    resolution: 'exact',
                };
            }
            // Check for polymorphic dispatch (interface/superclass)
            const candidates = this.findPolymorphicCandidates(receiverType, call.method_name);
            if (candidates.length > 0) {
                const primary = candidates[0];
                return {
                    call,
                    sourceFile: fromFile,
                    targetFile: primary.file,
                    targetMethod: primary.fqn,
                    targetClass: primary.parentType || receiverType,
                    resolution: 'polymorphic',
                    candidates: candidates.map(c => c.fqn),
                };
            }
        }
        // A JDK receiver (`System.getProperty`, `props.getProperty` on a
        // `java.util.Properties`, `Integer.parseInt`) is not a project method that
        // happens to share the name: OWASP's `System.getProperty("os.name")` resolved to the project's
        // `PropertiesManager.getProperty` and made a `config_param` source (#976).
        // Only a project type of that simple name may shadow it, and that case was
        // resolved above.
        const lang = this.fileIRs.get(fromFile)?.meta.language;
        if (receiverType ? isJdkType(receiverType, lang) : isJdkClassReceiver(receiver, lang))
            return undefined;
        // JS/TS: `signer.getAddress()` on a receiver of unknown type is a method of
        // that object, not a module-level function that happens to share the name
        // (juice-shop: the ethers Signer resolved to routes/address.ts getAddress and
        // made req.body a source in the frontend, #992). Only a receiver bound by an
        // import (`import * as addr from './address'`) may reach a module function.
        if (!receiverType && (lang === 'javascript' || lang === 'typescript')) {
            const byName = this.resolveByMethodName(call, fromFile);
            if (byName && byName.targetClass === '<module>' && !this.isImportBinding(fromFile, receiver))
                return undefined;
            return byName;
        }
        // Fallback: search by method name
        return this.resolveByMethodName(call, fromFile);
    }
    /** Is `name` bound by an import in `file` (alias, default or namespace import)? */
    isImportBinding(file, name) {
        const ir = this.fileIRs.get(file);
        return (ir?.imports ?? []).some(i => (i.alias ?? i.imported_name) === name);
    }
    /**
     * JS/TS: resolve a call made through the caller's import of a relative
     * module to the function that module exports:
     *   - `const { fn } = require('./h')` / `import { fn as go } from './h'`,
     *     then `fn(…)` / `go(…)`: the export `fn`;
     *   - `const ping = require('./h')` / `import ping from './h'`, then
     *     `ping(…)`: the module's default export (`module.exports = function`,
     *     `export default function`);
     *   - `const h = require('./h')`, `import * as h from './h'` or
     *     `import h from './h'`, then `h.fn(…)`: the export `fn`.
     * Re-exports (`export * from`, `export { fn } from`) are followed up to
     * three hops. Undefined when the call is not made through such an import
     * or the function is not found; resolution then falls back to the
     * name-based search.
     */
    resolveJsImportedCall(call, fromFile) {
        const ir = this.fileIRs.get(fromFile);
        if (!ir)
            return undefined;
        const receiver = call.receiver ?? null;
        if (receiver !== null && !/^[A-Za-z_$][\w$]*$/.test(receiver))
            return undefined;
        const binding = receiver ?? call.method_name;
        const imp = (ir.imports ?? []).find(i => !i.is_type_only && !!i.from_package && i.from_package.startsWith('.')
            && (i.alias ?? i.imported_name) === binding);
        if (!imp?.from_package)
            return undefined;
        const wholeModule = imp.is_wildcard || imp.imported_name === 'default';
        let symbol;
        if (receiver === null)
            symbol = wholeModule ? 'default' : imp.imported_name;
        else if (wholeModule)
            symbol = call.method_name;
        else
            return undefined; // a named import used as an object: left to the type-based paths
        const targetFile = this.resolveJsModuleFile(fromFile, imp.from_package);
        if (!targetFile)
            return undefined;
        const found = this.findJsExportedFunction(targetFile, symbol, 0, new Set());
        if (!found)
            return undefined;
        const pkg = found.ir.meta.package || '';
        const typeFqn = pkg ? `${pkg}.<module>` : '<module>';
        return {
            call,
            sourceFile: fromFile,
            targetFile: found.file,
            targetMethod: `${typeFqn}.${found.method.name}`,
            targetClass: typeFqn,
            resolution: 'exact',
            moduleExport: true,
        };
    }
    /**
     * Python: resolve a call made through an import to the module-level
     * function of a project module:
     *   - `from . import search`, `from pkg import mod`, `import pkg.mod as m`,
     *     then `search.run(…)`, `mod.run(…)`, `m.run(…)`; `import pkg.mod`, then
     *     `pkg.mod.run(…)`;
     *   - `from .mod import run`, `from pkg.mod import run as go`,
     *     `from pkg.mod import *`, then `run(…)` / `go(…)`.
     * Relative imports resolve from the caller's package directory; an absolute
     * module path resolves to the project file whose path ends with it (the one
     * nearest the caller when several do). A name the module itself imports
     * (`from .impl import run` in `pkg/__init__.py`) is followed up to three
     * hops. Undefined when the call is not made through such an import or the
     * function is not found in a project file; the name-based search then runs
     * as before.
     */
    resolvePythonImportedCall(call, fromFile) {
        const ir = this.fileIRs.get(fromFile);
        if (!ir)
            return undefined;
        const imports = ir.imports ?? [];
        const receiver = call.receiver ?? null;
        let found;
        if (receiver === null) {
            for (const imp of imports) {
                if (!imp.from_package || imp.is_wildcard || imp.imported_name === imp.from_package)
                    continue;
                if ((imp.alias ?? imp.imported_name) !== call.method_name)
                    continue;
                const file = this.resolvePythonModuleFile(fromFile, imp.from_package);
                found = file ? this.findPythonFunction(file, imp.imported_name, 0, new Set()) : undefined;
                if (found)
                    break;
            }
            if (!found) {
                for (const imp of imports) {
                    if (!imp.is_wildcard || !imp.from_package)
                        continue;
                    const file = this.resolvePythonModuleFile(fromFile, imp.from_package);
                    found = file ? this.findPythonFunction(file, call.method_name, 0, new Set()) : undefined;
                    if (found)
                        break;
                }
            }
        }
        else {
            if (!/^[\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}_][\p{L}\p{N}_]*)*$/u.test(receiver))
                return undefined;
            for (const imp of imports) {
                if (imp.is_wildcard)
                    continue;
                const spec = !imp.from_package
                    ? imp.imported_name
                    : imp.imported_name === imp.from_package
                        ? imp.from_package
                        : joinPythonModuleSpec(imp.from_package, imp.imported_name);
                const bound = imp.alias ?? imp.imported_name;
                if (bound !== receiver && !(imp.alias === null && spec === receiver))
                    continue;
                const file = this.resolvePythonModuleFile(fromFile, spec);
                found = file ? this.findPythonFunction(file, call.method_name, 0, new Set()) : undefined;
                if (found)
                    break;
            }
        }
        if (!found)
            return undefined;
        const pkg = found.ir.meta.package || '';
        const typeFqn = pkg ? `${pkg}.<module>` : '<module>';
        return {
            call,
            sourceFile: fromFile,
            targetFile: found.file,
            targetMethod: `${typeFqn}.${found.method.name}`,
            targetClass: typeFqn,
            resolution: 'exact',
            moduleExport: true,
        };
    }
    /** Python project files by module name (file stem, or package directory for `__init__.py`). */
    pythonFilesByModuleName;
    /**
     * The project file a Python module path names, from `fromFile`: `.mod` /
     * `..pkg.mod` relative to the caller's package, `pkg.mod` by path suffix.
     */
    resolvePythonModuleFile(fromFile, spec) {
        const dots = /^\.*/.exec(spec)[0].length;
        const rest = spec.slice(dots).split('.').filter(s => s !== '');
        if (dots > 0) {
            const parts = fromFile.split('/');
            parts.pop();
            for (let i = 1; i < dots; i++)
                parts.pop();
            const base = [...parts, ...rest].join('/');
            const candidates = rest.length > 0 ? [`${base}.py`, `${base}/__init__.py`] : [`${base}/__init__.py`];
            return candidates.find(c => this.fileIRs.has(c));
        }
        if (rest.length === 0)
            return undefined;
        if (!this.pythonFilesByModuleName) {
            const index = new Map();
            for (const [file, other] of this.fileIRs) {
                if (other.meta.language !== 'python')
                    continue;
                const segs = file.split('/');
                const leaf = segs[segs.length - 1] === '__init__.py' ? segs[segs.length - 2] : segs[segs.length - 1].replace(/\.py$/, '');
                if (!leaf)
                    continue;
                index.set(leaf, [...(index.get(leaf) ?? []), file]);
            }
            this.pythonFilesByModuleName = index;
        }
        const path = rest.join('/');
        const matches = (this.pythonFilesByModuleName.get(rest[rest.length - 1]) ?? []).filter(f => [`${path}.py`, `${path}/__init__.py`].some(s => f === s || f.endsWith(`/${s}`)));
        if (matches.length <= 1)
            return matches[0];
        // Several files end with the module path: take the one nearest the caller.
        const callerDirs = fromFile.split('/').slice(0, -1);
        const shared = (f) => {
            const dirs = f.split('/');
            let n = 0;
            while (n < callerDirs.length && dirs[n] === callerDirs[n])
                n++;
            return n;
        };
        const ranked = matches.map(f => ({ f, n: shared(f) })).sort((a, b) => b.n - a.n);
        return ranked[0].n > ranked[1].n ? ranked[0].f : undefined;
    }
    /** The module-level function `name` of Python `file`, following the module's own imports. */
    findPythonFunction(file, name, depth, visited) {
        const ir = this.fileIRs.get(file);
        const key = `${file}#${name}`;
        if (!ir || ir.meta.language !== 'python' || visited.has(key))
            return undefined;
        visited.add(key);
        const method = ir.types.find(t => t.name === '<module>')?.methods.find(m => m.name === name);
        if (method)
            return { file, ir, method };
        if (depth >= 3)
            return undefined;
        for (const imp of ir.imports ?? []) {
            if (!imp.from_package || imp.imported_name === imp.from_package)
                continue;
            if (!imp.is_wildcard && (imp.alias ?? imp.imported_name) !== name)
                continue;
            const next = this.resolvePythonModuleFile(file, imp.from_package);
            if (!next || next === file)
                continue;
            const found = this.findPythonFunction(next, imp.is_wildcard ? name : imp.imported_name, depth + 1, visited);
            if (found)
                return found;
        }
        return undefined;
    }
    /**
     * JS/TS: resolve `svc.method(…)` when `svc` holds an instance of a class:
     *   - `const svc = new Svc(…)` at module level, or earlier in the function
     *     the call is in;
     *   - an import of a relative module that exports an instance
     *     (`import svc from './svc'` with `export default new Svc()`,
     *     `const svc = require('./svc')` with `module.exports = new Svc()`,
     *     `import { svc } from './svc'` with `export const svc = new Svc()`).
     * `Svc` is a class the file declares, or one it imports from a relative
     * module (default, named or namespace import, CommonJS require, through
     * re-exports). The target is the method on that class or its nearest
     * project superclass.
     *
     * Returns undefined when the receiver is not such a binding, or the class
     * cannot be decided; null when the class is known not to be a project
     * class holding the method (an imported library class, a built-in such as
     * `Map`, a project class without that method).
     */
    resolveJsConstructedReceiver(call, fromFile) {
        const receiver = call.receiver;
        if (!receiver || !/^[A-Za-z_$][\w$]*$/.test(receiver))
            return undefined;
        const ir = this.fileIRs.get(fromFile);
        if (!ir)
            return undefined;
        let ctor;
        const local = this.jsConstructedBinding(fromFile, ir, receiver, call.location.line);
        if (local) {
            ctor = { name: local, file: fromFile, ir };
        }
        else {
            const imp = (ir.imports ?? []).find(i => !i.is_type_only && !!i.from_package && i.from_package.startsWith('.')
                && (i.alias ?? i.imported_name) === receiver);
            if (!imp?.from_package)
                return undefined;
            const targetFile = this.resolveJsModuleFile(fromFile, imp.from_package);
            const targetIR = targetFile ? this.fileIRs.get(targetFile) : undefined;
            if (!targetFile || !targetIR)
                return undefined;
            const exported = imp.is_wildcard || imp.imported_name === 'default' ? 'default' : imp.imported_name;
            const name = this.jsExportedInstanceClass(targetFile, exported);
            if (!name)
                return undefined;
            ctor = { name, file: targetFile, ir: targetIR };
        }
        const type = this.resolveJsClass(ctor.name, ctor.file, ctor.ir, 0, new Set());
        if (!type)
            return type;
        const owner = this.typeDeclaringMethod(type, call.method_name, 0);
        if (!owner)
            return null;
        return {
            call,
            sourceFile: fromFile,
            targetFile: owner.file,
            targetMethod: `${owner.fqn}.${call.method_name}`,
            targetClass: owner.fqn,
            resolution: 'exact',
            constructed: true,
        };
    }
    /** `const NAME = new X(…)` (optionally `await`ed, type-annotated) → X, per line. */
    static JS_NEW_BINDING = /(?<![\w$.])(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*new\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\s*(?:<[^>()]*>\s*)?\(/g;
    /** Per file: binding name → the `new X(…)` declarations of it (line, X). */
    jsNewBindings = new Map();
    jsNewBindingsOf(file) {
        const cached = this.jsNewBindings.get(file);
        if (cached)
            return cached;
        const out = new Map();
        const lines = this.sourceLines?.get(file) ?? [];
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i] ?? '';
            if (!line.includes('new'))
                continue;
            for (const m of line.matchAll(CrossFileResolver.JS_NEW_BINDING)) {
                const list = out.get(m[1]) ?? [];
                list.push({ line: i + 1, className: m[2] });
                out.set(m[1], list);
            }
        }
        this.jsNewBindings.set(file, out);
        return out;
    }
    /**
     * The class `receiver` was created from at `line`: its `new X(…)`
     * declaration in the innermost function around the call (the last one before
     * the call), else its only module-level declaration.
     */
    jsConstructedBinding(file, ir, receiver, line) {
        const decls = this.jsNewBindingsOf(file).get(receiver);
        if (!decls || decls.length === 0)
            return undefined;
        const methods = ir.types.flatMap(t => t.methods);
        const inside = (l, m) => l >= m.start_line && l <= m.end_line;
        let owner;
        for (const m of methods) {
            if (inside(line, m) && (!owner || m.end_line - m.start_line < owner.end_line - owner.start_line))
                owner = m;
        }
        if (owner) {
            const own = decls.filter(d => d.line <= line && inside(d.line, owner));
            if (own.length > 0)
                return own[own.length - 1].className;
        }
        const moduleLevel = decls.filter(d => !methods.some(m => inside(d.line, m)));
        return moduleLevel.length === 1 ? moduleLevel[0].className : undefined;
    }
    /**
     * The class of the instance a JS/TS module exports as `symbol`
     * (`default` for `export default new X()` / `module.exports = new X()`;
     * a name for `export const svc = new X()` / `exports.svc = new X()`).
     */
    jsExportedInstanceClass(file, symbol) {
        const lines = this.sourceLines?.get(file);
        if (!lines)
            return undefined;
        const NEW = String.raw `(?:await\s+)?new\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\s*(?:<[^>()]*>\s*)?\(`;
        // `$` is legal in a JS identifier and a RegExp anchor: escape the name.
        const name = escapeRegExp(symbol);
        const res = symbol === 'default'
            ? [new RegExp(String.raw `^(?:export\s+default|module\.exports\s*=)\s*${NEW}`)]
            : [new RegExp(String.raw `^export\s+(?:const|let|var)\s+${name}\s*(?::[^=]+)?=\s*${NEW}`),
                new RegExp(String.raw `^(?:module\.)?exports\.${name}\s*=\s*${NEW}`)];
        for (const raw of lines) {
            const text = raw.trim();
            for (const re of res) {
                const m = re.exec(text);
                if (m)
                    return m[1];
            }
        }
        // `const svc = new X(); export default svc;` / `module.exports = svc;`
        const bare = symbol === 'default'
            ? lines.map(l => /^(?:export\s+default|module\.exports\s*=)\s*([A-Za-z_$][\w$]*)\s*;?$/.exec(l.trim())?.[1]).find(Boolean)
            : undefined;
        if (bare) {
            const ir = this.fileIRs.get(file);
            const decls = this.jsNewBindingsOf(file).get(bare) ?? [];
            const methods = ir?.types.flatMap(t => t.methods) ?? [];
            const top = decls.filter(d => !methods.some(m => d.line >= m.start_line && d.line <= m.end_line));
            if (top.length === 1)
                return top[0].className;
        }
        return undefined;
    }
    /**
     * The project class `name` denotes in `file`: one the file declares, or one
     * it imports from a relative module (following re-exports up to three
     * hops). `ns.X` names `X` in the module bound to `ns`. null for a name
     * bound to a package import, or a name neither declared nor imported that
     * no project class has (a built-in such as `Map` or `URL`); undefined when
     * it cannot be decided.
     */
    resolveJsClass(name, file, ir, depth, visited) {
        const key = `${file}#${name}`;
        if (visited.has(key) || depth > 3)
            return undefined;
        visited.add(key);
        const index = this.projectTypes();
        const dot = name.indexOf('.');
        const head = dot < 0 ? name : name.slice(0, dot);
        const member = dot < 0 ? undefined : name.slice(dot + 1);
        if (member === undefined) {
            const own = (index.byName.get(name) ?? []).filter(t => t.file === file && t.type.kind === 'class');
            if (own.length === 1)
                return own[0];
            if (own.length > 1)
                return undefined;
        }
        const imp = (ir.imports ?? []).find(i => !i.is_type_only && (i.alias ?? i.imported_name) === head);
        if (!imp) {
            if (member !== undefined)
                return undefined;
            const anywhere = index.byName.get(name) ?? [];
            return anywhere.length === 0 ? null : undefined;
        }
        const spec = imp.from_package ?? '';
        if (!spec.startsWith('.'))
            return null;
        const target = this.resolveJsModuleFile(file, spec);
        const targetIR = target ? this.fileIRs.get(target) : undefined;
        if (!target || !targetIR)
            return undefined;
        const wholeModule = imp.is_wildcard || imp.imported_name === 'default';
        let exported;
        if (member !== undefined) {
            if (!wholeModule)
                return undefined;
            exported = member;
        }
        else {
            exported = wholeModule ? 'default' : imp.imported_name;
        }
        return this.findJsExportedClass(target, targetIR, exported, depth, visited);
    }
    /** The class `file` exports as `symbol` (`default` for its default export). */
    findJsExportedClass(file, ir, symbol, depth, visited) {
        const index = this.projectTypes();
        let name = symbol;
        if (symbol === 'default') {
            const lines = this.sourceLines?.get(file) ?? [];
            name = undefined;
            for (const raw of lines) {
                const t = raw.trim();
                const m = /^(?:export\s+default\s+(?:abstract\s+)?class\s+|module\.exports\s*=\s*class\s+)([A-Za-z_$][\w$]*)/.exec(t)
                    ?? /^(?:export\s+default|module\.exports\s*=)\s*([A-Za-z_$][\w$]*)\s*;?$/.exec(t)
                    ?? /^export\s*\{[^}]*?\b([A-Za-z_$][\w$]*)\s+as\s+default\b[^}]*\}/.exec(t);
                if (m) {
                    name = m[1];
                    break;
                }
            }
            if (!name)
                return undefined;
        }
        const own = (index.byName.get(name) ?? []).filter(t => t.file === file && t.type.kind === 'class');
        if (own.length === 1)
            return own[0];
        if (own.length > 1)
            return undefined;
        // Imported into the module and re-exported under that name, or `export * from`.
        const viaImport = this.resolveJsClass(name, file, ir, depth + 1, visited);
        if (viaImport)
            return viaImport;
        for (const imp of ir.imports ?? []) {
            if (!imp.is_wildcard || imp.alias !== null || !imp.from_package?.startsWith('.'))
                continue;
            const next = this.resolveJsModuleFile(file, imp.from_package);
            const nextIR = next ? this.fileIRs.get(next) : undefined;
            if (!next || !nextIR || next === file)
                continue;
            const found = this.findJsExportedClass(next, nextIR, symbol, depth + 1, visited);
            if (found)
                return found;
        }
        return undefined;
    }
    /**
     * Bind a call made through an injected receiver to the receiver's declared
     * type (Java, TypeScript). The target is the declared class, the nearest
     * project superclass declaring the method, or, for an interface or an
     * abstract method, the one project class that implements it.
     *
     * Returns `undefined` when the receiver is not an injected one, or when the
     * declared type cannot be decided (several project types share its name, an
     * interface has several implementations): the general resolution then runs
     * as before. Returns `null` when the declared type is known and does not
     * hold the method in the project (a library type, an interface with no
     * implementation, a method inherited from a library base class).
     */
    resolveInjectedReceiver(call, fromFile) {
        const ir = this.fileIRs.get(fromFile);
        if (!ir)
            return undefined;
        const lang = ir.meta.language;
        if (lang !== 'java' && lang !== 'typescript')
            return undefined;
        const declared = this.injectedReceiverType(call, fromFile, ir);
        if (!declared)
            return undefined;
        const declaredType = this.resolveDeclaredType(declared, fromFile, ir);
        if (declaredType === undefined || declaredType === null)
            return declaredType;
        let owner = declaredType.type.kind === 'interface'
            ? undefined
            : this.typeDeclaringMethod(declaredType, call.method_name, 0);
        const abstractMethod = owner?.type.methods.find(m => m.name === call.method_name)?.modifiers.includes('abstract');
        // Java: an interface `default` method is the body an implementation
        // that does not override it runs.
        const interfaceDefault = ir.meta.language === 'java' && declaredType.type.kind === 'interface'
            && declaredType.type.methods.some(m => m.name === call.method_name && m.modifiers.includes('default'));
        let dispatched = false;
        if (!owner || abstractMethod) {
            if (owner === undefined && declaredType.type.kind !== 'interface')
                return null;
            const lookup = declaredType.type.kind === 'interface'
                ? this.typeHierarchy.getAllImplementations(declaredType.fqn)
                : this.typeHierarchy.getAllSubtypes(declaredType.fqn);
            const concrete = new Map();
            for (const fqn of lookup) {
                const types = (this.projectTypes().byFqn.get(fqn) ?? []).filter(t => !isTestSource(t.file));
                if (types.length > 1)
                    return undefined;
                const t = types[0];
                // A class only test sources declare is not on the production classpath.
                if (!t || t.type.kind !== 'class')
                    continue;
                const impl = this.typeDeclaringMethod(t, call.method_name, 0);
                if (impl && !impl.type.methods.find(m => m.name === call.method_name)?.modifiers.includes('abstract')) {
                    concrete.set(impl.fqn, impl);
                }
                else if (!impl && interfaceDefault) {
                    concrete.set(declaredType.fqn, declaredType);
                }
            }
            if (concrete.size === 0 && interfaceDefault)
                concrete.set(declaredType.fqn, declaredType);
            if (concrete.size === 0)
                return null;
            if (concrete.size > 1)
                return undefined;
            owner = [...concrete.values()][0];
            dispatched = true;
        }
        const targetMethod = `${owner.fqn}.${call.method_name}`;
        return {
            call,
            sourceFile: fromFile,
            targetFile: owner.file,
            targetMethod,
            targetClass: owner.fqn,
            resolution: dispatched ? 'polymorphic' : 'exact',
            ...(dispatched ? { candidates: [targetMethod] } : {}),
            injected: true,
        };
    }
    /**
     * The project file a relative JS/TS module specifier names, trying the
     * TypeScript and JavaScript extensions and `index` files. A `.js` / `.mjs`
     * / `.cjs` / `.jsx` specifier may name its TypeScript source.
     */
    resolveJsModuleFile(fromFile, spec) {
        const parts = fromFile.split('/');
        parts.pop();
        for (const seg of spec.split('/')) {
            if (seg === '' || seg === '.')
                continue;
            if (seg === '..') {
                if (parts.length > 1 || (parts.length === 1 && parts[0] !== ''))
                    parts.pop();
            }
            else {
                parts.push(seg);
            }
        }
        const base = parts.join('/');
        const stem = base.replace(/\.(?:[mc]?js|jsx)$/, '');
        const exts = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
        const candidates = [base, ...exts.map(e => stem + e), ...exts.map(e => `${base}/index${e}`)];
        return candidates.find(c => this.fileIRs.has(c));
    }
    /**
     * The module-level function `file` exports as `symbol` (`default` for the
     * default export), following re-exports and re-exported imports.
     */
    findJsExportedFunction(file, symbol, depth, visited) {
        const ir = this.fileIRs.get(file);
        const key = `${file}#${symbol}`;
        if (!ir || visited.has(key))
            return undefined;
        visited.add(key);
        const lang = ir.meta.language;
        if (lang !== 'javascript' && lang !== 'typescript')
            return undefined;
        const name = symbol === 'default' ? this.jsDefaultExportName(file, ir) : symbol;
        const method = name
            ? ir.types.find(t => t.name === '<module>')?.methods.find(m => m.name === name)
            : undefined;
        if (method)
            return { file, ir, method };
        if (depth >= 3)
            return undefined;
        for (const imp of ir.imports ?? []) {
            if (!imp.from_package?.startsWith('.') || imp.is_type_only)
                continue;
            const reExport = imp.is_wildcard && imp.alias === null;
            if (!reExport && (name === undefined || (imp.alias ?? imp.imported_name) !== name))
                continue;
            const next = this.resolveJsModuleFile(file, imp.from_package);
            if (!next || next === file)
                continue;
            const nextSymbol = reExport ? symbol : imp.is_wildcard ? 'default' : imp.imported_name;
            const found = this.findJsExportedFunction(next, nextSymbol, depth + 1, visited);
            if (found)
                return found;
        }
        return undefined;
    }
    /**
     * Name of the `<module>` method a JS/TS file exports as its default:
     * `default` for an anonymous one, else the name given by
     * `export default function f` / `export default f` /
     * `module.exports = function f` / `module.exports = f` /
     * `export { f as default }`.
     */
    jsDefaultExportName(file, ir) {
        const methods = ir.types.find(t => t.name === '<module>')?.methods ?? [];
        if (methods.some(m => m.name === 'default'))
            return 'default';
        const lines = this.sourceLines?.get(file);
        if (!lines)
            return undefined;
        if (this.jsDefaultExportNames.has(file))
            return this.jsDefaultExportNames.get(file) ?? undefined;
        const name = this.readJsDefaultExportName(lines, methods);
        this.jsDefaultExportNames.set(file, name ?? null);
        return name;
    }
    /** The default export named by a top-level statement of `lines`, among `methods`. */
    readJsDefaultExportName(lines, methods) {
        const known = (name) => !!name && methods.some(x => x.name === name);
        for (const raw of lines) {
            const line = raw.trim().replace(/;$/, '');
            const fn = /^(?:export\s+default|module\.exports\s*=)\s*(?:async\s+)?function[\s*]*([A-Za-z_$][\w$]*)/.exec(line)?.[1];
            if (known(fn))
                return fn;
            const bare = /^(?:export\s+default|module\.exports\s*=)\s*([A-Za-z_$][\w$]*)$/.exec(line)?.[1];
            if (known(bare))
                return bare;
            const list = /^export\s*\{([^}]*)\}$/.exec(line)?.[1];
            for (const entry of list?.split(',') ?? []) {
                const alias = /^([A-Za-z_$][\w$]*)\s+as\s+default$/.exec(entry.trim())?.[1];
                if (known(alias))
                    return alias;
            }
        }
        return undefined;
    }
    /**
     * The declared type of `call.receiver` when it is an injected member of the
     * class the call is in (see `javaInjectedFields` / `tsInjectedProperties`).
     * A bare Java name that a local or parameter of the enclosing method hides
     * is not the field.
     */
    injectedReceiverType(call, fromFile, ir) {
        const receiver = call.receiver;
        if (!receiver)
            return undefined;
        const line = call.location.line;
        let owner;
        for (const t of ir.types) {
            if (line < t.start_line || line > t.end_line)
                continue;
            if (!owner || t.end_line - t.start_line < owner.end_line - owner.start_line)
                owner = t;
        }
        if (!owner)
            return undefined;
        let byType = this.injectedReceivers.get(fromFile);
        if (!byType) {
            byType = new Map();
            for (const t of ir.types) {
                if (t.kind !== 'class')
                    continue;
                const receivers = ir.meta.language === 'java'
                    ? javaInjectedFields(t)
                    : tsInjectedProperties(t, this.sourceLines?.get(fromFile));
                if (receivers.size > 0)
                    byType.set(t, receivers);
            }
            this.injectedReceivers.set(fromFile, byType);
        }
        const declared = byType.get(owner)?.get(receiver);
        if (!declared)
            return undefined;
        if (ir.meta.language === 'java' && !receiver.startsWith('this.')) {
            if (call.receiver_type && declaredTypeName(call.receiver_type) !== declaredTypeName(declared))
                return undefined;
            const method = owner.methods.find(m => line >= m.start_line && line <= m.end_line);
            if (method && (this.getFileIndex(ir).defsByMethod.get(method) ?? [])
                .some(d => d.variable === receiver && (d.kind === 'local' || d.kind === 'param')))
                return undefined;
        }
        return declared;
    }
    /**
     * The project type a declaration's type text names, seen from `fromFile`.
     * `null` when it names a type outside the project; `undefined` when it
     * cannot be decided.
     *
     * Java: an explicit import, then the file's own package, then wildcard
     * imports; an explicitly imported or qualified name that is not a project
     * type is a library type. Last, a simple name only one project type has.
     * TypeScript: the class an import binding names, in the file its module
     * specifier names; or a class the file declares itself. A name bound by an
     * import of a module outside the project is a library type.
     */
    resolveDeclaredType(typeText, fromFile, ir) {
        const name = declaredTypeName(typeText);
        if (!name)
            return undefined;
        const index = this.projectTypes();
        const unique = (types) => !types || types.length === 0 ? null : types.length === 1 ? types[0] : undefined;
        if (ir.meta.language === 'java') {
            const explicit = ir.imports.find(i => !i.is_wildcard && i.from_package && i.imported_name === name);
            const candidates = [];
            if (name.includes('.')) {
                candidates.push(name);
            }
            else if (explicit) {
                candidates.push(`${explicit.from_package}.${name}`);
            }
            else {
                const pkg = ir.meta.package || '';
                candidates.push(pkg ? `${pkg}.${name}` : name);
                for (const i of ir.imports) {
                    if (i.is_wildcard && i.from_package)
                        candidates.push(`${i.from_package}.${name}`);
                }
            }
            for (const fqn of candidates) {
                const found = index.byFqn.get(fqn);
                if (found && found.length > 0)
                    return found.length === 1 ? found[0] : undefined;
            }
            // A package-qualified or imported name that is not a project type is a
            // library type. A nested type (`Outer.Inner`, `import a.Outer.Inner`) is
            // not indexed under that name, so it stays undecided.
            const qualifier = name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : explicit?.from_package;
            if (qualifier)
                return /(?:^|\.)[A-Z][\w$]*$/.test(qualifier) ? undefined : null;
            return unique(index.byName.get(name));
        }
        const binding = ir.imports.find(i => (i.alias ?? i.imported_name) === name);
        if (binding) {
            const spec = binding.from_package ?? '';
            const sameName = index.byName.get(binding.imported_name) ?? [];
            const named = sameName.filter(t => moduleSpecifierNames(spec, fromFile, t.file));
            if (named.length > 0)
                return unique(named);
            if (sameName.length === 0)
                return null;
            // The specifier names no file that declares the class: a re-exporting
            // index module (relative) takes the one project class of that name; a
            // path alias the scan cannot map stays undecided.
            return spec.startsWith('.') && sameName.length === 1 ? sameName[0] : undefined;
        }
        const local = (index.byName.get(name) ?? []).filter(t => t.file === fromFile);
        return local.length === 1 ? local[0] : local.length === 0 ? null : undefined;
    }
    /**
     * `type` itself when it declares `methodName`, else the nearest project
     * superclass that does (at most four levels up).
     */
    typeDeclaringMethod(type, methodName, depth) {
        if (type.type.methods.some(m => m.name === methodName))
            return type;
        if (!type.type.extends || depth >= 4)
            return undefined;
        const ir = this.fileIRs.get(type.file);
        if (!ir)
            return undefined;
        const parent = this.resolveDeclaredType(type.type.extends, type.file, ir);
        return parent ? this.typeDeclaringMethod(parent, methodName, depth + 1) : undefined;
    }
    /** Project classes and interfaces, indexed by FQN and by simple name. */
    projectTypes() {
        if (this.projectTypeIndex)
            return this.projectTypeIndex;
        const byFqn = new Map();
        const byName = new Map();
        for (const [file, ir] of this.fileIRs) {
            for (const type of ir.types) {
                if (type.kind !== 'class' && type.kind !== 'interface')
                    continue;
                const pkg = type.package || ir.meta.package || '';
                const entry = { file, type, fqn: pkg ? `${pkg}.${type.name}` : type.name };
                for (const [map, key] of [[byFqn, entry.fqn], [byName, type.name]]) {
                    const list = map.get(key);
                    if (list)
                        list.push(entry);
                    else
                        map.set(key, [entry]);
                }
            }
        }
        this.projectTypeIndex = { byFqn, byName };
        return this.projectTypeIndex;
    }
    /**
     * Resolve static or local method call
     */
    resolveStaticOrLocal(call, fromFile) {
        // First check current file's types
        const ir = this.fileIRs.get(fromFile);
        if (ir) {
            for (const type of ir.types) {
                const pkg = type.package || ir.meta.package || '';
                const typeFqn = pkg ? `${pkg}.${type.name}` : type.name;
                for (const method of type.methods) {
                    if (method.name === call.method_name) {
                        return {
                            call,
                            sourceFile: fromFile,
                            targetFile: fromFile,
                            targetMethod: `${typeFqn}.${method.name}`,
                            targetClass: typeFqn,
                            resolution: 'exact',
                        };
                    }
                }
            }
        }
        // Check imports and resolve
        return this.resolveByMethodName(call, fromFile);
    }
    /**
     * Resolve by searching all known methods
     */
    resolveByMethodName(call, fromFile) {
        // Get all possible FQNs for the method name
        const possibleFqns = this.symbolTable.getPossibleFqns(call.method_name);
        for (const fqn of possibleFqns) {
            const symbol = this.symbolTable.getSymbol(fqn);
            if (symbol && symbol.kind === 'method') {
                return {
                    call,
                    sourceFile: fromFile,
                    targetFile: symbol.file,
                    targetMethod: symbol.fqn,
                    targetClass: symbol.parentType || '',
                    resolution: 'inferred',
                };
            }
        }
        return undefined;
    }
    /**
     * Infer the type of a receiver variable
     */
    inferReceiverType(receiver, fromFile) {
        // Check if receiver is a known type name directly
        const directType = this.symbolTable.resolveTypeName(receiver, fromFile);
        if (directType)
            return directType;
        const newExpr = /^new\s+([A-Za-z_][\w.$]*)\s*(?:<[^>]*>)?\s*\(/.exec(receiver.trim());
        if (newExpr) {
            return this.symbolTable.resolveTypeName(newExpr[1], fromFile);
        }
        // Check file's IR for variable declarations
        const ir = this.fileIRs.get(fromFile);
        if (ir) {
            // Look in DFG defs for type hints
            for (const def of ir.dfg.defs) {
                if (def.variable === receiver) {
                    // Try to find type from calls at this line
                    const callsAtLine = ir.calls.filter(c => c.location.line === def.line);
                    for (const call of callsAtLine) {
                        // Constructor call?
                        if (call.method_name === receiver || call.method_name === '<init>') {
                            return this.symbolTable.resolveTypeName(receiver, fromFile);
                        }
                    }
                }
            }
        }
        // Try common type abbreviations
        const commonTypes = {
            'stmt': 'java.sql.Statement',
            'pstmt': 'java.sql.PreparedStatement',
            'conn': 'java.sql.Connection',
            'rs': 'java.sql.ResultSet',
            'request': 'javax.servlet.http.HttpServletRequest',
            'response': 'javax.servlet.http.HttpServletResponse',
            'req': 'javax.servlet.http.HttpServletRequest',
            'res': 'javax.servlet.http.HttpServletResponse',
            'session': 'javax.servlet.http.HttpSession',
            'runtime': 'java.lang.Runtime',
            'out': 'java.io.PrintWriter',
        };
        const lowerReceiver = receiver.toLowerCase();
        const commonEntries = Object.entries(commonTypes);
        for (const [abbrev, type] of commonEntries) {
            if (lowerReceiver.includes(abbrev)) {
                return type;
            }
        }
        return undefined;
    }
    /**
     * Find polymorphic candidates (implementations/subclasses)
     */
    findPolymorphicCandidates(typeName, methodName) {
        const candidates = [];
        // Get all implementations if it's an interface
        const implementations = this.typeHierarchy.getAllImplementations(typeName);
        for (const impl of implementations) {
            const method = this.symbolTable.findMethod(impl, methodName);
            if (method) {
                candidates.push(method);
            }
        }
        // Get all subtypes if it's a class
        const subtypes = this.typeHierarchy.getAllSubtypes(typeName);
        for (const subtype of subtypes) {
            const method = this.symbolTable.findMethod(subtype, methodName);
            if (method) {
                candidates.push(method);
            }
        }
        return candidates;
    }
    /**
     * Analyze methods for taint propagation characteristics
     */
    analyzeMethodTaint(ir, filePath) {
        const pkg = ir.meta.package || '';
        for (const type of ir.types) {
            const typeFqn = pkg ? `${pkg}.${type.name}` : type.name;
            for (const method of type.methods) {
                const methodFqn = `${typeFqn}.${method.name}`;
                // Check if method is a taint source (excludes synthetic interprocedural_param)
                const isSource = this.isMethodTaintSource(method, ir.taint.sources);
                // Check if method propagates taint from parameters.
                // Combines (a) annotation-based params (e.g. @RequestParam) with
                // (b) per-file sink arg matching: any sink in the method body whose
                // call expression references a param by name marks that param as
                // taint-propagating to a sink — this is the summary needed for
                // cross-file chaining of `wrapper(taintedArg)` → sink calls.
                const taintedParams = this.findTaintedParams(method, ir);
                // Check if method sanitizes
                const sanitizes = method.annotations.includes('sanitizer') ||
                    this.isSanitizerMethod(method.name);
                const taintInfo = {
                    methodFqn,
                    file: filePath,
                    taintedParams,
                    returnsSource: isSource,
                    sourceType: isSource ? this.getSourceType(method, ir.taint.sources) : undefined,
                    sanitizes,
                    sanitizedTypes: sanitizes ? this.getSanitizedTypes(method.name) : undefined,
                };
                this.methodTaintInfo.set(methodFqn, taintInfo);
                this.methodTaintInfoByFile.set(`${filePath}#${methodFqn}`, taintInfo);
            }
        }
    }
    /**
     * Per-file analysis of cross-instance field bindings.
     *
     * Records `FieldTaintInfo` entries for fields written by:
     *   1. `@DataBoundConstructor`-style constructors  — surfaced as
     *      `constructor_field` sources by `LanguageSourcesPass`.
     *   2. Setter methods `set<Field>(<param>)` — assume the canonical
     *      `this.<field> = <param>` body shape, so the setter PARAMETER acts
     *      as the taint conduit at call sites.
     *   3. `@Autowired` field annotations — the field itself is a framework
     *      injection point; the writer is synthetic (line = field decl).
     *
     * The entries are keyed `${typeFqn}.${fieldName}` and consumed by
     * `findFieldBindingTaintPaths()` to surface flows of the canonical Jenkins
     * shape: ctor writes field → another class reads instance.field → sink.
     */
    analyzeFieldTaint(ir, filePath) {
        const pkg = ir.meta.package || '';
        // (1) Constructor-bound fields surfaced by LanguageSourcesPass via
        //     `constructor_field` sources. Location string format:
        //       `${className}.${methodName}() returns tainted field '${field}'
        //        (from constructor param '${sourceParam}')`
        const ctorFieldRe = /^(\w+)\.(\w+)\(\) returns tainted field '([^']+)' \(from constructor param '([^']+)'\)/;
        for (const src of ir.taint.sources) {
            if (src.type !== 'constructor_field')
                continue;
            const m = ctorFieldRe.exec(src.location);
            if (!m)
                continue;
            const [, className, , fieldName, sourceParam] = m;
            const typeFqn = pkg ? `${pkg}.${className}` : className;
            const type = ir.types.find(t => t.name === className);
            if (!type)
                continue;
            // Locate the constructor (or first method) whose param name matches.
            const writerMethod = type.methods.find(mth => mth.name === className && mth.parameters.some(p => p.name === sourceParam)) ??
                type.methods.find(mth => mth.parameters.some(p => p.name === sourceParam));
            if (!writerMethod)
                continue;
            const field = type.fields?.find(f => f.name === fieldName);
            const key = `${typeFqn}.${fieldName}`;
            const existing = this.fieldTaintInfo.get(key);
            const writer = {
                methodFqn: `${typeFqn}.${writerMethod.name}`,
                methodName: writerMethod.name,
                writeLine: writerMethod.start_line,
                sourceType: 'constructor_field',
                sourceLine: src.line,
            };
            if (existing) {
                if (!existing.writers.some(w => w.methodFqn === writer.methodFqn)) {
                    existing.writers.push(writer);
                }
            }
            else {
                this.fieldTaintInfo.set(key, {
                    typeFqn,
                    fieldName,
                    fieldType: field?.type ?? null,
                    file: filePath,
                    writers: [writer],
                });
            }
        }
        // (2) Setter chains: `setX(x)` with one param. The PARAMETER acts as the
        //     taint conduit — the writer record reflects this so caller-side
        //     `obj.setX(tainted)` followed by `obj.x` read can be wired by
        //     `findFieldBindingTaintPaths()`. We do NOT pre-mark the field as
        //     tainted; tainting requires a tainted argument at call site (handled
        //     by the consumer pass).
        for (const type of ir.types) {
            const typeFqn = pkg ? `${pkg}.${type.name}` : type.name;
            for (const method of type.methods) {
                if (!method.name.startsWith('set') || method.name.length <= 3)
                    continue;
                if (method.parameters.length !== 1)
                    continue;
                const fieldName = method.name.charAt(3).toLowerCase() + method.name.substring(4);
                const field = type.fields?.find(f => f.name === fieldName);
                if (!field)
                    continue;
                const key = `${typeFqn}.${fieldName}`;
                const writer = {
                    methodFqn: `${typeFqn}.${method.name}`,
                    methodName: method.name,
                    writeLine: method.start_line,
                    sourceType: 'setter_param',
                    sourceLine: method.start_line,
                };
                const existing = this.fieldTaintInfo.get(key);
                if (existing) {
                    if (!existing.writers.some(w => w.methodFqn === writer.methodFqn)) {
                        existing.writers.push(writer);
                    }
                }
                else {
                    this.fieldTaintInfo.set(key, {
                        typeFqn,
                        fieldName,
                        fieldType: field.type ?? null,
                        file: filePath,
                        writers: [writer],
                    });
                }
            }
        }
        // (3) @Autowired / @Inject fields: framework-injected. Treat the field
        //     as unconditionally tainted (writer is synthetic at the field's
        //     declaration line). Covers Spring `@Autowired`, JSR-330 `@Inject`,
        //     CDI `@Inject`, Micronaut `@Inject`, Quarkus `@Inject`.
        for (const type of ir.types) {
            const typeFqn = pkg ? `${pkg}.${type.name}` : type.name;
            for (const field of type.fields ?? []) {
                if (!field.annotations?.some(a => JAVA_INJECT_ANNOTATIONS.has(a)))
                    continue;
                const key = `${typeFqn}.${field.name}`;
                const writer = {
                    methodFqn: `${typeFqn}.<injected>`,
                    methodName: '<injected>',
                    writeLine: type.start_line,
                    sourceType: 'autowired_field',
                    sourceLine: type.start_line,
                };
                const existing = this.fieldTaintInfo.get(key);
                if (existing) {
                    if (!existing.writers.some(w => w.methodFqn === writer.methodFqn)) {
                        existing.writers.push(writer);
                    }
                }
                else {
                    this.fieldTaintInfo.set(key, {
                        typeFqn,
                        fieldName: field.name,
                        fieldType: field.type ?? null,
                        file: filePath,
                        writers: [writer],
                    });
                }
            }
        }
    }
    /**
     * Check if method is a taint source.
     *
     * Excludes synthetic `interprocedural_param` sources — those are per-file
     * meta-analysis signals saying "this method's parameter MIGHT be tainted
     * when called with tainted data", not confirmed external inputs.  Treating
     * them as sources for cross-file `returnsSource` would propagate ghost
     * taint into every callee with typed parameters.
     */
    isMethodTaintSource(method, sources) {
        // Check annotation-based sources
        const sourceAnnotations = ['RequestParam', 'RequestBody', 'PathVariable', 'QueryParam'];
        for (const param of method.parameters) {
            if (param.annotations.some(a => sourceAnnotations.includes(a))) {
                return true;
            }
        }
        // Check if any REAL source is within this method
        for (const source of sources) {
            if (source.type === 'interprocedural_param')
                continue;
            if (source.line >= method.start_line && source.line <= method.end_line) {
                return true;
            }
        }
        return false;
    }
    /**
     * Get source type for a method (excluding synthetic interprocedural_param)
     */
    getSourceType(method, sources) {
        for (const source of sources) {
            if (source.type === 'interprocedural_param')
                continue;
            if (source.line >= method.start_line && source.line <= method.end_line) {
                return source.type;
            }
        }
        return undefined;
    }
    /**
     * Find which parameters propagate taint to a sink within this method.
     *
     * Two heuristics, combined:
     *   1. Annotation-based: params with @RequestParam/@RequestBody/@PathVariable.
     *   2. Sink-arg matching: if a known sink call in the method body references
     *      a param by name in its arguments, that param propagates taint to a
     *      sink — this is the summary that cross-file chaining needs to link
     *      a caller's tainted argument to a downstream dangerous operation.
     */
    findTaintedParams(method, ir) {
        const taintedParams = new Set();
        const numParams = method.parameters.length;
        // Heuristic 1: annotation-based
        for (let i = 0; i < numParams; i++) {
            const param = method.parameters[i];
            if (param.annotations.some(a => ['RequestParam', 'RequestBody', 'PathVariable'].includes(a))) {
                taintedParams.add(i);
            }
        }
        // Heuristic 2: sink-arg matching.  For each sink inside this method, look
        // at the corresponding call expression's argument variables and mark any
        // matching parameter as taint-propagating.
        const paramNameToIndex = new Map();
        for (let i = 0; i < numParams; i++) {
            const name = method.parameters[i].name;
            if (name)
                paramNameToIndex.set(name, i);
        }
        // Java: methods with `interprocedural_param` sources propagate that parameter
        // cross-file (e.g. `remember(String v)` storing into a static field).
        if (ir.meta.language === 'java') {
            for (const src of ir.taint.sources) {
                if (src.type !== 'interprocedural_param' || !src.variable)
                    continue;
                if (src.line < method.start_line || src.line > method.end_line)
                    continue;
                const idx = method.parameters.findIndex(p => p.name === src.variable);
                if (idx >= 0)
                    taintedParams.add(idx);
            }
        }
        const isJs = ir.meta.language === 'javascript' || ir.meta.language === 'typescript';
        for (const sink of ir.taint.sinks) {
            if (sink.line < method.start_line || sink.line > method.end_line)
                continue;
            // Find the call(s) at the sink line — match by line number.
            // JS/TS (#1120): only the sink call itself, at its dangerous positions —
            // in `fs.writeFileSync(file, JSON.stringify(data))` the parameter `data`
            // is written, not used as a path.
            const callsAtSink = ir.calls.filter(c => c.location.line === sink.line
                && (!isJs || !sink.method || this.callMatchesSink(sink, c)));
            for (const call of callsAtSink) {
                for (const arg of call.arguments) {
                    if (isJs && sink.argPositions && sink.argPositions.length > 0
                        && !sink.argPositions.includes(arg.position))
                        continue;
                    // Argument that's a direct variable reference.
                    const candidates = [];
                    if (arg.variable)
                        candidates.push(arg.variable);
                    if (arg.expression) {
                        // Heuristic: scan the expression for whole-word param-name tokens.
                        // Catches concatenations / nested expressions like `prefix + url`.
                        for (const [name] of paramNameToIndex) {
                            const re = new RegExp(`\\b${escapeRegExp(name)}\\b`);
                            if (re.test(arg.expression))
                                candidates.push(name);
                        }
                    }
                    for (const cand of candidates) {
                        const idx = paramNameToIndex.get(cand);
                        if (idx !== undefined)
                            taintedParams.add(idx);
                    }
                }
            }
        }
        return [...taintedParams].sort((a, b) => a - b);
    }
    /**
     * Check if method name suggests sanitization
     */
    isSanitizerMethod(methodName) {
        const sanitizerPatterns = [
            'escape', 'encode', 'sanitize', 'validate', 'filter',
            'htmlEncode', 'urlEncode', 'prepareStatement',
        ];
        const lowerName = methodName.toLowerCase();
        return sanitizerPatterns.some(p => lowerName.includes(p.toLowerCase()));
    }
    /**
     * Get types sanitized by a method
     */
    getSanitizedTypes(methodName) {
        const lowerName = methodName.toLowerCase();
        const types = [];
        if (lowerName.includes('html') || lowerName.includes('xss')) {
            types.push('xss');
        }
        if (lowerName.includes('sql') || lowerName.includes('prepare')) {
            types.push('sql_injection');
        }
        if (lowerName.includes('url')) {
            types.push('ssrf', 'path_traversal');
        }
        if (lowerName.includes('command') || lowerName.includes('shell')) {
            types.push('command_injection');
        }
        return types.length > 0 ? types : ['unknown'];
    }
    /**
     * Find all callers of a method across the project
     */
    findCallers(methodFqn) {
        const callers = [];
        for (const [filePath, ir] of this.fileIRs) {
            for (const call of ir.calls) {
                const resolved = this.resolveCall(call, filePath);
                if (resolved && resolved.targetMethod === methodFqn) {
                    callers.push(resolved);
                }
            }
        }
        return callers;
    }
    /**
     * Find cross-file taint flows
     */
    /**
     * Optional wall-clock deadline for the three project-wide walks
     * (cognium-dev#366). Returns true once the caller's budget is spent.
     *
     * `CrossFilePass` already had a budget, but it was only evaluated BETWEEN
     * phases, so a single phase ran unbounded and the documented "bounded"
     * contract did not hold — which is what makes a large multi-module repo look
     * like a sync hang to a consumer whose own `Promise.race` timeout cannot
     * interrupt synchronous work. These walks are the O(F·T·M) ones called out
     * at the top of this file, so the check goes in their OUTER per-file loops:
     * frequent enough to bound the work, cheap enough not to matter (one
     * `Date.now()` per file).
     *
     * When the deadline fires the walk returns what it has found so far, which
     * is the pre-existing `budgetExceeded` semantic — partial results, kept.
     */
    findCrossFileTaintFlows(deadline) {
        const flows = [];
        // Deduplicate: same source + target sink should only emit one flow
        const seen = new Set();
        for (const [filePath, ir] of this.fileIRs) {
            if (deadline?.())
                break;
            // Check each source in the file
            for (const source of ir.taint.sources) {
                // `interprocedural_param` sources represent "this method's parameter MIGHT be
                // tainted when called by tainted code" — they are a per-file meta-analysis result
                // and are not confirmed external inputs suitable for cross-file taint flows.
                // Using them here causes false positives on every internal library function that
                // has typed parameters and happens to call another file that contains any sink.
                if (source.type === 'interprocedural_param')
                    continue;
                // Derive the variable that holds the source value (if it's assigned).
                // When known, require the cross-file call's arguments to actually
                // reference it — otherwise the flow is at best speculative and at
                // worst a false positive when the value is sanitized in between.
                const sourceVar = source.variable ?? this.getLocalDefVarAt(ir, source.line)
                    ?? this.annotatedParamName(ir, source);
                // Expand the source variable to the set of locals DFG-derived from
                // it (cognium-dev #146). The variable-connectivity gate below then
                // accepts a call arg that references the source var OR any variable
                // rebound from it. Without this, a source whose value is passed
                // through an intermediate binding before the cross-file call is
                // dropped — e.g. Rust actix `handle(q: web::Query<…>)` where the
                // source variable is the param `q` but the call passes
                // `cmd` from `let cmd = q.get("cmd").unwrap()`. Java/TS already
                // pass because their property-source detection records the LHS of
                // the assignment as `source.variable`; Rust's param-based source
                // records the extractor param, so the derivation must be followed
                // via `dfg.chains`. Computed once per source (independent of the
                // call being tested).
                const reachable = sourceVar
                    ? this.collectTaintReachable(ir, sourceVar, source.line, filePath)
                    : undefined;
                // Python has no data-flow graph: follow the source variable through
                // the locals the enclosing function derives from it, by text
                // (`data = schema.load(payload)`, `url = data.pop('target_url')`).
                // Sanitizers are judged per sink below.
                const pyLines = ir.meta.language === 'python' ? this.sourceLines?.get(filePath) : undefined;
                if (reachable && sourceVar && pyLines) {
                    const end = this.enclosingMethodEnd(ir, source.line) ?? pyLines.length;
                    for (const n of pythonDerivedNames(pyLines, source.line + 1, end, [sourceVar], () => []))
                        reachable.names.add(n);
                }
                // Find calls at or after the source line
                for (const call of ir.calls) {
                    if (call.location.line < source.line)
                        continue;
                    // A source with no variable (`parse(fs.readFileSync(p))`) can reach
                    // only the call it is nested in, on its own line — not every later
                    // cross-file call in the file (dogfood 2026-10-31: one principles.md
                    // read in security-scan/scanner.ts reached readFileSync in 12 files).
                    if (!reachable && call.location.line !== source.line)
                        continue;
                    const resolved = this.resolveCall(call, filePath);
                    if (!resolved || resolved.targetFile === filePath)
                        continue;
                    let carriedPositions;
                    // Variable-connectivity gate: when we know the source variable, the
                    // call's arguments must reference it — or a variable DFG-derived
                    // from it (#146) — directly or by expression.
                    if (reachable) {
                        carriedPositions = this.carriedArgPositions(ir, call, reachable)
                            ?? this.jsArgsHoldingSourceRead(ir, call, source);
                        if (!carriedPositions)
                            continue;
                    }
                    // The method the value ends in: the callee itself, or, for C# and for a
                    // call through an injected receiver, the methods at the end of a pure
                    // forwarder chain (cognium-dev#637; a controller → service → repository).
                    const startIR = this.fileIRs.get(resolved.targetFile);
                    const startPositions = carriedPositions ?? call.arguments.map((_, i) => i);
                    const terminals = startIR?.meta.language === 'csharp' || resolved.injected || resolved.constructed
                        ? this.forwarderChainTerminals(resolved.targetFile, resolved.targetMethod, startPositions, 0, new Set())
                        : startIR?.meta.language === 'go'
                            ? this.goChainTerminals(resolved.targetFile, resolved.targetMethod, startPositions, 0, new Set())
                            : [{ file: resolved.targetFile, method: resolved.targetMethod, positions: startPositions }];
                    for (const term of terminals) {
                        // Only proceed if the target file has any YAML-matched sinks at all.
                        // Skipping sink-free files prevents the cartesian explosion of flows into
                        // utility modules (AST helpers, string utilities, etc.) that have no
                        // dangerous operations.
                        const targetIR = this.fileIRs.get(term.file);
                        if (!targetIR || targetIR.taint.sinks.length === 0)
                            continue;
                        // Find the target method in the target file so we can locate sinks within it.
                        // `resolved.targetMethod` is a FQN like "ClassName.methodName"; we match on
                        // the suffix after the last dot.
                        const targetMethod = this.methodByFqn(targetIR, term.method);
                        if (!targetMethod)
                            continue;
                        // Only emit a flow when at least one known sink falls inside the target method.
                        // This means `targetLine` now correctly points to an actual dangerous operation
                        // in the target file (not the caller's line in the source file).
                        const targetIdx = this.getFileIndex(targetIR);
                        const sinksInMethod = targetIdx.sinksByMethod.get(targetMethod) ?? [];
                        if (sinksInMethod.length === 0)
                            continue;
                        for (const sink of sinksInMethod) {
                            // JS/TS: the carried parameter must reach the sink's own arguments, not just
                            // any line of the callee (dogfood 2026-11-01: a route value bound as a `?`
                            // parameter was credited to `db.prepare(<constant SQL>)` in the same method).
                            // Every parameter is tried, not only `term.positions`: the caller-side carried
                            // positions can miss the real carrier (juice-shop `downloadToFile(imageUrl, dest)`
                            // reported [1] only), and this check must not lose a flow on that.
                            if ((targetIR.meta.language === 'javascript' || targetIR.meta.language === 'typescript')
                                && !this.jsParamReachesSinkArgs(targetIR, targetMethod, targetMethod.parameters.map((_, i) => i), sink, term.file))
                                continue;
                            // Java, through an injected receiver: the same check on the carried
                            // parameters, so a service method whose sink is fed by something
                            // else (a constant, a field) is not credited with the caller's value.
                            if (resolved.injected && targetIR.meta.language === 'java'
                                && !this.jsParamReachesSinkArgs(targetIR, targetMethod, term.positions, sink, term.file))
                                continue;
                            // Python: a parameter, or a local the callee derives from one, must
                            // reach the sink's arguments; on the caller side the source value
                            // must reach the call without a sanitizer for this sink type.
                            if (targetIR.meta.language === 'python'
                                && !this.pythonParamReachesSinkArgs(targetIR, targetMethod, sink, term.file, pythonBoundParams(targetIR, targetMethod, call, term.positions)))
                                continue;
                            if (ir.meta.language === 'python' && sourceVar
                                && !this.pythonCallerCarries(ir, filePath, call, sourceVar, source.line, sink.type))
                                continue;
                            if (ir.meta.language === 'python' && !sourceVar && call.location.line === source.line
                                && !this.pythonInlineReadCarried(ir, call, source, sink.type))
                                continue;
                            const key = `${filePath}:${source.line}→${term.file}:${sink.line}`;
                            if (seen.has(key))
                                continue;
                            seen.add(key);
                            flows.push({
                                sourceFile: filePath,
                                sourceLine: source.line,
                                sourceType: source.type,
                                targetFile: term.file,
                                targetLine: sink.line, // actual sink line in target file
                                targetMethod: term.method,
                                flowType: 'call_arg',
                                taintedArgPositions: term.positions,
                                callLine: call.location.line,
                                ...(call.in_method ? { callMethod: call.in_method } : {}),
                                callee: call.method_name,
                                callColumn: call.location.column,
                            });
                        }
                    }
                }
            }
        }
        return flows;
    }
    /**
     * The argument positions of `call` that carry a value of `reachable` (the
     * source variable and the locals DFG-derived from it), or undefined when
     * none does or the DFG proves the carried variable was reassigned away from
     * the source before the call.
     */
    carriedArgPositions(ir, call, reachable) {
        // Name-based acceptance (#146): find which reachable variable
        // name the call carries (bare arg or inside an expression like
        // `&a` / `"p" + a`), so the #266 clobber check can key on it.
        let matchedName;
        for (const arg of call.arguments) {
            if (arg.variable && reachable.names.has(arg.variable)) {
                matchedName = arg.variable;
                break;
            }
            if (arg.expression) {
                for (const v of reachable.names) {
                    if (new RegExp(`\\b${escapeRegExp(v)}\\b`).test(arg.expression)) {
                        matchedName = v;
                        break;
                    }
                }
                if (matchedName)
                    break;
            }
        }
        if (!matchedName)
            return undefined;
        // The arguments that carry the source (cognium-dev#637): the
        // callee reach check follows only those parameters.
        const names = [...reachable.names];
        const carried = call.arguments.flatMap((arg, i) => (arg.variable && reachable.names.has(arg.variable)) ||
            names.some(v => arg.expression && new RegExp(`\\b${escapeRegExp(v)}\\b`).test(arg.expression))
            ? [i] : []);
        // Redefinition override (cognium-dev #266): the name-based gate
        // cannot distinguish a source-named variable from a later
        // same-named redefinition to an untainted value
        // (`a = req.getParameter(); a = "safe"; helper.run(a)`). When
        // the DFG *positively* proves the matched variable's reaching
        // def at the call line is such a redefinition — a known def_id
        // NOT in the source's reachable def set — reject the flow.
        // Fires only when the DFG can prove it; empty/imprecise DFG
        // (e.g. Python) → no rejection, #146 name decision stands.
        if (this.taintClobbered(ir, call.location.line, matchedName, reachable.defIds))
            return undefined;
        return carried;
    }
    /**
     * The callee parameter index the argument at `argIdx` of `call` binds. For a
     * Python caller a keyword argument (`owner_id=x`) binds the parameter it
     * names; otherwise the argument index is used, as before.
     */
    boundParamIndex(callerIR, call, argIdx, methodIndex, resolved) {
        if (callerIR.meta.language !== 'python')
            return argIdx;
        const kw = PY_KEYWORD_ARG.exec(call.arguments[argIdx]?.expression ?? '');
        if (!kw)
            return argIdx;
        const params = this.calleeNodeOf(methodIndex, resolved)?.method.parameters ?? [];
        const at = params.findIndex(p => p.name === kw[1]);
        return at >= 0 ? at : argIdx;
    }
    /** Last line of the innermost method of `ir` that contains `line`. */
    enclosingMethodEnd(ir, line) {
        let best;
        for (const t of ir.types) {
            for (const m of t.methods) {
                if (line < m.start_line || line > m.end_line)
                    continue;
                if (!best || m.end_line - m.start_line < best.end_line - best.start_line)
                    best = m;
            }
        }
        return best?.end_line;
    }
    /**
     * Python: does one of `params` (parameters of `method`, see
     * `pythonBoundParams`) reach the arguments of `sink`? Locals
     * the body assigns from an expression naming a parameter (or such a local)
     * count as well — `query = "… {0} …".format(term)`, `path = os.path.join(d,
     * name)`, `for row in rows:` — and so does a `with … as x` target. String
     * literal text is not a use, an f-string hole is, and neither is anything
     * inside a call to a sanitizer that covers the sink's type
     * (`shlex.quote(target)`, `os.path.basename(name)`). Conservative: true when
     * the source text or the sink call cannot be found.
     */
    pythonParamReachesSinkArgs(ir, method, sink, file, params) {
        const key = `${file}#${method.start_line}#${sink.line}#${sink.type}#${params.join(',')}`;
        let cached = this.pythonSinkReach.get(key);
        if (cached === undefined) {
            cached = this.computePythonParamReachesSinkArgs(ir, method, sink, file, params);
            this.pythonSinkReach.set(key, cached);
        }
        return cached;
    }
    /** `pythonParamReachesSinkArgs` results by callee file, method, sink line and type. */
    pythonSinkReach = new Map();
    computePythonParamReachesSinkArgs(ir, method, sink, file, params) {
        const lines = this.sourceLines?.get(file);
        if (!lines)
            return true;
        if (params.length === 0)
            return false;
        const sanitizersAt = pythonSanitizerNamesFor(ir, sink.type);
        const derived = pythonDerivedNames(lines, method.start_line, method.end_line, params, sanitizersAt);
        const calls = ir.calls.filter(c => c.location.line === sink.line && (!sink.method || c.method_name === sink.method));
        if (calls.length === 0)
            return true;
        return calls.some(c => c.arguments.some(a => (!sink.argPositions || sink.argPositions.length === 0 || sink.argPositions.includes(a.position)) &&
            pythonMentions(a.expression ?? a.variable ?? '', derived, sanitizersAt(sink.line))));
    }
    /**
     * Python caller side: does the value of `sourceVar` (bound at `sourceLine`),
     * or a local derived from it before the call, reach an argument of `call`
     * without passing through a sanitizer that covers `sinkType`?
     * `payload = request.get_json()`, `data = self.schema.load(payload)`,
     * `url = data.pop('target_url')`, `check(url)`. Conservative: true when the
     * source text is not available.
     */
    pythonCallerCarries(ir, file, call, sourceVar, sourceLine, sinkType) {
        const lines = this.sourceLines?.get(file);
        if (!lines)
            return true;
        const sanitizersAt = pythonSanitizerNamesFor(ir, sinkType);
        const derived = pythonDerivedNames(lines, sourceLine + 1, call.location.line - 1, [sourceVar], sanitizersAt);
        return call.arguments.some(a => pythonMentions(a.expression ?? a.variable ?? '', derived, sanitizersAt(call.location.line)));
    }
    /**
     * Python: a variable-less source read inline in the call's arguments
     * (`tasks.run_ping(shlex.quote(request.args['host']))`, reported as
     * `<read> in <method>`) reaches the call unless every argument holding the
     * read holds it inside a sanitizer call for `sinkType`. A read reported
     * around the call itself (`f(g(request.args['p']))` as a whole) is judged by
     * the narrower reads of the same line nested in it. True when no argument
     * holds a read.
     */
    pythonInlineReadCarried(ir, call, source, sinkType) {
        const readOf = (s) => {
            const suffix = ` in ${s.in_method || 'anonymous'}`;
            const at = s.location.lastIndexOf(suffix);
            return at > 0 ? s.location.slice(0, at).trim() : undefined;
        };
        const own = readOf(source);
        if (own === undefined)
            return true;
        const args = call.arguments.map(a => a.expression ?? '');
        const reads = [own];
        if (!args.some(e => e.includes(own))) {
            for (const s of ir.taint.sources) {
                if (s === source || s.line !== source.line || s.variable || s.in_method !== source.in_method)
                    continue;
                const r = readOf(s);
                if (r && r !== own && own.includes(r))
                    reads.push(r);
            }
        }
        const holding = args.filter(e => reads.some(r => e.includes(r)));
        if (holding.length === 0)
            return true;
        const sans = pythonSanitizerNamesFor(ir, sinkType)(call.location.line);
        return holding.some(e => {
            const open = blankCalls(e, sans);
            return reads.some(r => open.includes(r));
        });
    }
    /**
     * JS/TS: the argument positions of `call` that hold the request read a
     * variable-less source names (`svc.read(req.query.name)`, reported as
     * `req.query.name in <method>`), on the source's own line. Such a source is
     * otherwise bound to the line's assigned local (`const data = await
     * svc.read(req.query.name)` → `data`), which the call's arguments do not
     * mention. Undefined when no argument holds it.
     */
    jsArgsHoldingSourceRead(ir, call, source) {
        if (ir.meta.language !== 'javascript' && ir.meta.language !== 'typescript')
            return undefined;
        if (source.variable || call.location.line !== source.line)
            return undefined;
        const suffix = ` in ${source.in_method || 'anonymous'}`;
        if (!source.location.endsWith(suffix))
            return undefined;
        const read = source.location.slice(0, -suffix.length).trim();
        if (!/^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*|\[[^\]]*\])+$/.test(read))
            return undefined;
        const re = new RegExp(`(?<![\\w$.])${escapeRegExp(read)}(?![\\w$])`);
        const positions = call.arguments.flatMap((a, i) => re.test(a.expression ?? '') ? [i] : []);
        return positions.length > 0 ? positions : undefined;
    }
    /**
     * JS/TS: does a value in one of the parameters at `positions` of `method` reach the
     * arguments of `sink`? Names derived from those parameters by def-use chains are matched
     * against the sink call's dangerous arguments (`argPositions`, else all). Conservative:
     * true when the sink call or the parameter defs cannot be found, so it only drops a
     * flow whose sink call is present and mentions none of those names.
     */
    jsParamReachesSinkArgs(ir, method, positions, sink, file) {
        const params = positions.map(i => method.parameters[i]?.name).filter((n) => !!n);
        if (params.length === 0)
            return true;
        const calls = (this.getFileIndex(ir).callsByLine.get(sink.line) ?? [])
            .filter(c => c.method_name === sink.method
            && (sink.callColumn === undefined || c.location.column === undefined || c.location.column === sink.callColumn));
        if (calls.length === 0)
            return true;
        const names = this.jsNamesFromParams(ir, method, params, file, sink.type);
        const res = [...names].map(n => new RegExp(`(?<![\\w$.])${escapeRegExp(n)}(?![\\w$])`));
        return calls.some(c => c.arguments
            .filter(a => !sink.argPositions || sink.argPositions.length === 0 || sink.argPositions.includes(a.position))
            .some(a => (a.variable && names.has(a.variable)) || res.some(re => re.test(a.expression ?? ''))));
    }
    /**
     * JS/TS: the parameter names `params` of `method` and the locals derived from
     * them by def-use chains inside the method. The walk does not pass through a
     * def whose value is literal-only (`const where = options.id ? 'WHERE id = ?'
     * : ''`): the parameter decides which literal, but the value carries none of it.
     */
    jsNamesFromParams(ir, method, params, file, sinkType) {
        const names = new Set(params);
        const seeds = ir.dfg.defs
            .filter(d => params.includes(d.variable) && d.line >= method.start_line && d.line <= method.end_line)
            .map(d => d.id);
        if (seeds.length === 0)
            return names;
        const lines = this.sourceLines?.get(file);
        const defById = new Map(ir.dfg.defs.map(d => [d.id, d]));
        const visited = new Set(seeds);
        const frontier = [...seeds];
        while (frontier.length > 0) {
            const cur = frontier.shift();
            for (const ch of ir.dfg.chains ?? []) {
                if (ch.from_def !== cur || visited.has(ch.to_def))
                    continue;
                visited.add(ch.to_def);
                const d = defById.get(ch.to_def);
                if (!d || (lines && literalOnlyAssignment(lines[d.line - 1] ?? '', d.variable)))
                    continue;
                // `const p = join(dir, basename(name))`: a sanitizer for the sink's
                // type holds every use of the carried names on that line.
                if (sinkType && lines && sanitizedAssignment(ir, lines[d.line - 1] ?? '', d.line, d.variable, names, sinkType))
                    continue;
                if (d.variable)
                    names.add(d.variable);
                frontier.push(ch.to_def);
            }
        }
        return names;
    }
    /** Sink call on this line (method + optional column), same filter as `jsParamReachesSinkArgs`. */
    callMatchesSink(sink, call) {
        return call.method_name === sink.method
            && (sink.callColumn === undefined
                || call.location?.column === undefined
                || call.location.column === sink.callColumn);
    }
    /** Arguments the sink marks dangerous (`argPositions`, else all). */
    dangerousSinkArguments(sink, call) {
        const args = call.arguments ?? [];
        if (!sink.argPositions || sink.argPositions.length === 0)
            return args;
        return args.filter(a => sink.argPositions.includes(a.position));
    }
    /**
     * The methods a value ends in after a chain of pure forwarders (C#,
     * cognium-dev#637; Java and TypeScript from a call through an injected
     * receiver). A callee that holds a sink is its own terminal. One that holds no
     * sink only passes the tainted parameter, as a bare argument, to calls that each
     * resolve exactly (or through an injected receiver) to a method in another
     * file; those are followed (depth <= 4, a visited set stops cycles). Anything
     * else — a transformed argument, an unresolved call, a forwarder with no
     * onward call — contributes no terminal.
     */
    forwarderChainTerminals(file, methodFqn, positions, depth, visited) {
        const ir = this.fileIRs.get(file);
        if (!ir)
            return [];
        // The method of the type the FQN names, not the first of that name.
        const method = this.methodByFqn(ir, methodFqn);
        if (!method)
            return [];
        const idx = this.getFileIndex(ir);
        const here = [{ file, method: methodFqn, positions }];
        if ((idx.sinksByMethod.get(method) ?? []).length > 0)
            return here;
        if (depth >= 4)
            return [];
        const key = `${file}#${methodFqn}`;
        if (visited.has(key))
            return [];
        visited.add(key);
        const names = positions.map(i => method.parameters[i]?.name).filter((n) => !!n);
        if (names.length === 0)
            return [];
        const out = [];
        for (const call of idx.callsByMethod.get(method) ?? []) {
            const carried = call.arguments.flatMap((a, i) => names.some(n => new RegExp(`(?<![\\w.])${escapeRegExp(n)}(?!\\w)`).test(a.expression ?? '')) ? [i] : []);
            if (carried.length === 0)
                continue;
            if (!carried.every(i => names.includes((call.arguments[i].expression ?? '').trim())))
                continue;
            const r = this.resolveCall(call, file);
            if (!r || (r.resolution !== 'exact' && !r.injected) || r.targetFile === file)
                continue;
            out.push(...this.forwarderChainTerminals(r.targetFile, r.targetMethod, carried, depth + 1, visited));
        }
        visited.delete(key);
        return out;
    }
    /**
     * JS/TS: taint a module function hands back to its caller through a
     * callback.
     *
     *   // app.js
     *   withHost(req.query.host, (h) => exec(`ping ${h}`));
     *   // host.js
     *   exports.withHost = (value, cb) => { cb(value.trim()); };
     *
     * The caller passes a source to a function in another file, and that
     * function calls one of its own parameters with a value derived from the
     * tainted parameter. The function the caller passed in that position (an
     * inline function, or a function of the caller's file named there) receives
     * the value in the matching parameter; a sink inside it whose dangerous
     * arguments read that parameter, directly or through a derived local, is
     * reported. A callee that calls back with a constant or an unrelated value
     * carries nothing.
     */
    findJsCallbackTaintPaths(deadline) {
        const paths = [];
        const seen = new Set();
        const wordRe = (n) => new RegExp(`(?<![\\w$.])${escapeRegExp(n)}(?![\\w$])`);
        for (const [filePath, ir] of this.fileIRs) {
            if (deadline?.())
                break;
            if (ir.meta.language !== 'javascript' && ir.meta.language !== 'typescript')
                continue;
            if (ir.taint.sinks.length === 0)
                continue;
            const lines = this.sourceLines?.get(filePath);
            if (!lines)
                continue;
            const idx = this.getFileIndex(ir);
            for (const source of ir.taint.sources) {
                if (source.type === 'interprocedural_param')
                    continue;
                const sourceVar = source.variable ?? this.getLocalDefVarAt(ir, source.line);
                if (!sourceVar)
                    continue;
                const reachable = this.collectTaintReachable(ir, sourceVar, source.line, filePath);
                for (const call of ir.calls) {
                    if (call.location.line < source.line || call.arguments.length < 2)
                        continue;
                    const carried = this.carriedArgPositions(ir, call, reachable);
                    if (!carried)
                        continue;
                    const resolved = this.resolveCall(call, filePath);
                    if (!resolved || resolved.targetFile === filePath)
                        continue;
                    const targetIR = this.fileIRs.get(resolved.targetFile);
                    if (!targetIR || (targetIR.meta.language !== 'javascript' && targetIR.meta.language !== 'typescript'))
                        continue;
                    const shortName = resolved.targetMethod.split('.').pop() ?? resolved.targetMethod;
                    const ownerName = resolved.targetClass.split('.').pop();
                    const callee = targetIR.types.find(t => t.name === ownerName)?.methods.find(m => m.name === shortName)
                        ?? targetIR.types.flatMap(t => t.methods).find(m => m.name === shortName);
                    if (!callee)
                        continue;
                    const tainted = carried.map(i => callee.parameters[i]?.name).filter((n) => !!n);
                    if (tainted.length === 0)
                        continue;
                    const derived = this.jsNamesFromParams(targetIR, callee, tainted, resolved.targetFile);
                    const derivedRes = [...derived].map(wordRe);
                    const calleeCalls = this.getFileIndex(targetIR).callsByMethod.get(callee) ?? [];
                    const tables = this.constTablesOf(resolved.targetFile, targetIR);
                    for (let j = 0; j < callee.parameters.length && j < call.arguments.length; j++) {
                        const cbName = callee.parameters[j]?.name;
                        if (!cbName || carried.includes(j) || !/^[A-Za-z_$][\w$]*$/.test(cbName))
                            continue;
                        const fn = this.jsCallbackFunction(ir, lines, call, j);
                        if (!fn)
                            continue;
                        for (const cbCall of calleeCalls) {
                            if (cbCall.receiver || cbCall.method_name !== cbName)
                                continue;
                            for (const arg of cbCall.arguments) {
                                const carriesValue = (!!arg.variable && derived.has(arg.variable))
                                    || derivedRes.some(re => re.test(arg.expression ?? ''));
                                if (!carriesValue)
                                    continue;
                                // `cb(cond ? 'a' : 'b')`, `cb(String(…))` of one, or `cb(TABLE[key])`
                                // on a constant table: the parameter picks the value, it is not in it.
                                const expr = (arg.expression ?? '').trim();
                                const inner = /^String\s*\(([\s\S]*)\)$/.exec(expr)?.[1]?.trim() ?? expr;
                                if (LITERAL_RHS.test(inner) || isConstTableLookup(inner, tables))
                                    continue;
                                const param = fn.params[arg.position];
                                if (!param)
                                    continue;
                                const names = [...this.jsNamesFromParams(ir, fn, [param], filePath)].map(wordRe);
                                for (const sink of ir.taint.sinks) {
                                    if (sink.line < fn.start_line || sink.line > fn.end_line)
                                        continue;
                                    const sinkCalls = (idx.callsByLine.get(sink.line) ?? []).filter(c => this.callMatchesSink(sink, c));
                                    const reads = sinkCalls.some(c => this.dangerousSinkArguments(sink, c)
                                        .some(a => names.some(re => re.test(a.expression ?? ''))));
                                    if (!reads)
                                        continue;
                                    const key = `${filePath}:${source.line}→${filePath}:${sink.line}:${sink.type}`;
                                    if (seen.has(key))
                                        continue;
                                    seen.add(key);
                                    const hops = [
                                        { file: filePath, line: source.line, method: '', kind: 'source' },
                                        { file: filePath, line: call.location.line, method: call.in_method ?? '', kind: 'sink_call', callee: call.method_name, column: call.location.column },
                                        { file: resolved.targetFile, line: cbCall.location.line, method: resolved.targetMethod, kind: 'callback' },
                                        { file: filePath, line: sink.line, method: fn.name, kind: 'sink' },
                                    ];
                                    paths.push({
                                        source: { file: filePath, line: source.line, type: source.type },
                                        sink: { file: filePath, line: sink.line, type: sink.type, cwe: sink.cwe },
                                        hops,
                                        confidence: Math.max(0.3, Math.pow(0.85, hops.length - 1)),
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }
        return paths;
    }
    /** The constant lookup tables `file` declares, read once per file. */
    constTablesOf(file, ir) {
        let tables = this.constTablesByFile.get(file);
        if (!tables) {
            const lines = this.sourceLines?.get(file);
            tables = lines ? constLookupTables(lines.join('\n'), ir.meta.language) : new Set();
            this.constTablesByFile.set(file, tables);
        }
        return tables;
    }
    /**
     * The function a JS/TS call passes as its argument `j`: an inline arrow
     * function or function expression (its line range found in `lines` from
     * the call's line), or the name of a function declared in the caller's
     * file. Parameter names keep their positions; a destructuring pattern is ''.
     */
    jsCallbackFunction(ir, lines, call, j) {
        const expr = (call.arguments[j]?.expression ?? '').trim();
        if (/^[A-Za-z_$][\w$]*$/.test(expr)) {
            const m = ir.types.find(t => t.name === '<module>')?.methods.find(x => x.name === expr);
            return m ? { name: m.name, start_line: m.start_line, end_line: m.end_line, params: m.parameters.map(p => p.name) } : undefined;
        }
        const head = /^(?:async\s+)?(?:function\b[^(]*\(([^)]*)\)|\(([^)]*)\)\s*(?::[^=]*)?=>|([A-Za-z_$][\w$]*)\s*=>)/.exec(expr);
        if (!head)
            return undefined;
        const list = head[1] ?? head[2] ?? head[3] ?? '';
        const params = list.split(',').map(raw => {
            let p = raw.trim();
            if (p.startsWith('...'))
                p = p.slice(3);
            const cut = p.search(/[=:?]/);
            if (cut >= 0)
                p = p.slice(0, cut);
            p = p.trim();
            return /^[A-Za-z_$][\w$]*$/.test(p) ? p : '';
        });
        const first = expr.split('\n')[0].trim();
        const from = call.location.line - 1;
        for (let i = from; i < Math.min(lines.length, from + 50); i++) {
            if (!(lines[i] ?? '').includes(first))
                continue;
            return { name: '', start_line: i + 1, end_line: i + expr.split('\n').length, params };
        }
        return undefined;
    }
    // ---------------------------------------------------------------------------
    // Go: calls resolved by Go's own scoping and static types
    // ---------------------------------------------------------------------------
    /**
     * Go: the target of a call.
     *   - A call on a value (`s.next.Add(v)`, `t.Add(v)`) calls the method
     *     of the value's static type: read from the method's receiver, a
     *     parameter, a local's declaration, a package-level variable, and the
     *     struct fields along the selector. An interface type calls the one
     *     project type that implements it. When that type is not known, or is
     *     not a project type declaring the method, the result is `null`: no
     *     other method of the same name is the target.
     *   - A plain call (`redirectTo(…)`) calls a function of the caller's own
     *     package (directory); a package-qualified one (`nav.Back(…)`) a
     *     function of the package the qualifier imports. `null` for a standard
     *     library package.
     * `undefined` leaves the call to the name-based search: a file with a dot
     * import, or an import more than one project directory could be.
     */
    resolveGoCall(call, fromFile) {
        const ir = this.fileIRs.get(fromFile);
        if (!ir)
            return undefined;
        const receiver = call.receiver?.trim();
        const fn = this.goEnclosingFunction(ir, call.location.line);
        if (!receiver) {
            const found = this.goFunctionIn(dirOf(fromFile), call.method_name, fromFile);
            if (found)
                return this.goResolved(call, fromFile, found, 'exact');
            return ir.imports.some(i => i.alias === '.') ? undefined : null;
        }
        const path = /^[A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*$/.test(receiver)
            ? receiver.split('.').map(p => p.trim())
            : undefined;
        if (path && path.length === 1 && !this.goValueBound(fromFile, fn, path[0], call.location.line)) {
            const dir = this.goImportDir(ir, path[0]);
            if (dir !== undefined) {
                // A package-qualified call.
                if (dir === null)
                    return null;
                if (dir === false)
                    return undefined;
                const found = this.goFunctionIn(dir, call.method_name);
                return found ? this.goResolved(call, fromFile, found, 'exact') : null;
            }
        }
        if (!path)
            return null;
        const type = this.goValueType(fromFile, ir, fn, path, call.location.line, 0);
        return type ? this.goMethodOf(type, call, fromFile) : null;
    }
    goResolved(call, fromFile, target, resolution) {
        const typeFqn = target.type.package ? `${target.type.package}.${target.type.name}` : target.type.name;
        const targetMethod = `${typeFqn}.${call.method_name}`;
        return {
            call,
            sourceFile: fromFile,
            targetFile: target.file,
            targetMethod,
            targetClass: typeFqn,
            resolution,
            ...(resolution === 'polymorphic' ? { candidates: [targetMethod] } : {}),
        };
    }
    /** The innermost function or method declared around `line`. */
    goEnclosingFunction(ir, line) {
        let owner;
        for (const t of ir.types) {
            for (const m of t.methods) {
                if (line < m.start_line || line > m.end_line)
                    continue;
                if (!owner || m.end_line - m.start_line < owner.end_line - owner.start_line)
                    owner = m;
            }
        }
        return owner;
    }
    /** The Go files of the project in `dir` (`first` before the others). */
    goFilesIn(dir, first) {
        if (!this.goFilesByDir) {
            this.goFilesByDir = new Map();
            for (const [file, ir] of this.fileIRs) {
                if (ir.meta.language !== 'go')
                    continue;
                const list = this.goFilesByDir.get(dirOf(file));
                if (list)
                    list.push({ file, ir });
                else
                    this.goFilesByDir.set(dirOf(file), [{ file, ir }]);
            }
        }
        const files = this.goFilesByDir.get(dir) ?? [];
        const own = first === undefined ? -1 : files.findIndex(f => f.file === first);
        return own <= 0 ? files : [files[own], ...files.filter((_, i) => i !== own)];
    }
    /** A package-level function `name` of the package in `dir`. */
    goFunctionIn(dir, name, first) {
        for (const { file, ir } of this.goFilesIn(dir, first)) {
            const type = ir.types.find(t => t.name === '<module>');
            const method = type?.methods.find(m => m.name === name);
            if (type && method)
                return { file, type, method };
        }
        return undefined;
    }
    /** The named types (structs, interfaces) the package in `dir` declares as `name`. */
    goTypesIn(dir, name) {
        const out = [];
        for (const { file, ir } of this.goFilesIn(dir)) {
            for (const type of ir.types)
                if (type.name === name)
                    out.push({ file, type });
        }
        return out;
    }
    goDirSet() {
        this.goFilesIn('');
        return this.goFilesByDir.keys();
    }
    /**
     * The project directory of the package a Go file imports as `qualifier`:
     * the directory whose path shares the most trailing segments with the import
     * path. `undefined` when `qualifier` is not an import of the file; `null`
     * for a standard library package or one no project directory matches;
     * `false` when several directories match equally.
     */
    goImportDir(ir, qualifier) {
        const imp = ir.imports.find(i => (i.alias ?? i.imported_name) === qualifier && !!i.from_package);
        if (!imp?.from_package)
            return undefined;
        const want = imp.from_package.split('/');
        if (!want[0].includes('.') && GO_STD_ROOTS.has(want[0]))
            return null;
        let best = null;
        let bestLen = 0;
        let tie = false;
        for (const dir of this.goDirSet()) {
            const have = dir.split(/[\\/]/);
            let k = 0;
            while (k < want.length && k < have.length && want[want.length - 1 - k] === have[have.length - 1 - k])
                k++;
            if (k === 0)
                continue;
            if (k > bestLen) {
                best = dir;
                bestLen = k;
                tie = false;
            }
            else if (k === bestLen)
                tie = true;
        }
        return tie ? false : best;
    }
    /** Is `name` a value in scope at `line`: the receiver, a parameter or a local of `fn`? */
    goValueBound(file, fn, name, line) {
        return this.goBindingsOf(file, fn, name, line).length > 0;
    }
    /**
     * The declarations of `name` in `fn` up to `line`: its receiver, a
     * parameter, its locals. The call extractor writes a receiver that is the
     * method's receiver or a parameter as that one's type name (`c.Redirect`
     * on `c *gin.Context` reads `Context`, for the sink registry): a name that
     * no declaration binds but a receiver or parameter type ends in stands for
     * that receiver or parameter.
     */
    goBindingsOf(file, fn, name, line) {
        if (!fn)
            return [];
        const out = [];
        const lines = this.sourceLines?.get(file);
        const recv = lines ? goMethodReceiver(lines[fn.start_line - 1] ?? '') : undefined;
        if (recv?.name === name)
            out.push({ kind: 'type', text: recv.type });
        for (const p of fn.parameters) {
            if (p.name === name)
                out.push(p.type ? { kind: 'type', text: p.type } : { kind: 'unknown' });
        }
        if (lines) {
            for (let l = fn.start_line + 1; l <= Math.min(line, fn.end_line); l++) {
                out.push(...goDeclarationsOf(lines[l - 1] ?? '', name));
            }
        }
        if (out.length === 0) {
            const typed = [...(recv ? [recv.type] : []), ...fn.parameters.map(p => p.type ?? '')];
            for (const t of typed)
                if (goNamedType(t)?.name === name)
                    out.push({ kind: 'type', text: t });
        }
        return out;
    }
    /** A package-level variable `name` of the package in `dir`. */
    goPackageVar(dir, name) {
        let vars = this.goPackageVarsByDir.get(dir);
        if (!vars) {
            vars = new Map();
            for (const { file } of this.goFilesIn(dir)) {
                for (const [n, bindings] of goPackageVars(this.sourceLines?.get(file) ?? [])) {
                    const list = vars.get(n) ?? [];
                    for (const binding of bindings)
                        list.push({ file, binding });
                    vars.set(n, list);
                }
            }
            this.goPackageVarsByDir.set(dir, vars);
        }
        return vars.get(name) ?? [];
    }
    /**
     * The static type of the value `path` names (`s`, `s.next`, `cfg.store.db`)
     * at `line` of `fn`, as a type of a project package directory. Undefined
     * when it cannot be read.
     */
    goValueType(file, ir, fn, path, line, depth) {
        if (depth > 3 || path.length === 0)
            return undefined;
        const [head, ...rest] = path;
        let type;
        const local = this.goBindingsOf(file, fn, head, line);
        if (local.length > 0) {
            type = this.goUniqueType(local.map(binding => ({ file, binding })), fn, line, depth);
        }
        else {
            const dir = this.goImportDir(ir, head);
            if (dir === undefined) {
                type = this.goUniqueType(this.goPackageVar(dirOf(file), head), undefined, line, depth);
            }
            else {
                // `pkg.Var`: a package-level variable of an imported project package.
                const name = rest.shift();
                if (typeof dir !== 'string' || !name)
                    return undefined;
                type = this.goUniqueType(this.goPackageVar(dir, name), undefined, line, depth);
            }
        }
        for (const field of rest) {
            if (!type)
                return undefined;
            type = this.goFieldType(type, field);
        }
        return type;
    }
    /** The one type all `bindings` give, or undefined when one is unknown or they differ. */
    goUniqueType(bindings, fn, line, depth) {
        let found;
        if (bindings.length === 0)
            return undefined;
        for (const { file, binding } of bindings) {
            const t = this.goTypeOfBinding(file, binding, fn, line, depth);
            if (!t || (found && (found.dir !== t.dir || found.name !== t.name)))
                return undefined;
            found = t;
        }
        return found;
    }
    goTypeOfBinding(file, binding, fn, line, depth) {
        const ir = this.fileIRs.get(file);
        if (!ir)
            return undefined;
        switch (binding.kind) {
            case 'type':
                return this.goTypeRef(file, ir, binding.text);
            case 'value':
                return this.goValueType(file, ir, fn, binding.path.split('.'), line, depth + 1);
            case 'call': {
                const dot = binding.callee.indexOf('.');
                const qualifier = dot < 0 ? undefined : binding.callee.slice(0, dot);
                const name = dot < 0 ? binding.callee : binding.callee.slice(dot + 1);
                let dir = dirOf(file);
                if (qualifier !== undefined) {
                    if (this.goBindingsOf(file, fn, qualifier, line).length > 0)
                        return undefined; // a method's result
                    const imported = this.goImportDir(ir, qualifier);
                    if (typeof imported !== 'string')
                        return undefined;
                    dir = imported;
                }
                const ctor = this.goFunctionIn(dir, name);
                if (ctor) {
                    const result = goResultType(ctor.method.return_type, binding.index);
                    const ctorIR = this.fileIRs.get(ctor.file);
                    return result && ctorIR ? this.goTypeRef(ctor.file, ctorIR, result) : undefined;
                }
                // A conversion `T(x)` to a project type.
                return binding.index === 0 && this.goTypesIn(dir, name).length > 0 ? { dir, name } : undefined;
            }
            default:
                return undefined;
        }
    }
    /** The project package directory and name of the type `text` names in `file`. */
    goTypeRef(file, ir, text) {
        const named = goNamedType(text);
        if (!named)
            return undefined;
        if (!named.qualifier)
            return { dir: dirOf(file), name: named.name };
        const dir = this.goImportDir(ir, named.qualifier);
        return typeof dir === 'string' ? { dir, name: named.name } : undefined;
    }
    /** The type of field `field` of the struct `type`. */
    goFieldType(type, field) {
        for (const decl of this.goTypesIn(type.dir, type.name)) {
            const f = decl.type.fields.find(x => x.name === field);
            const declIR = this.fileIRs.get(decl.file);
            if (f && declIR)
                return f.type ? this.goTypeRef(decl.file, declIR, f.type) : undefined;
        }
        return undefined;
    }
    /**
     * The method `call` names on the project type `type`: declared on it, or,
     * for an interface, on the one project type (outside test files) whose
     * methods cover the interface's. `null` when there is none or several.
     */
    goMethodOf(type, call, fromFile) {
        const decls = this.goTypesIn(type.dir, type.name);
        const iface = decls.find(d => d.type.kind === 'interface');
        if (!iface) {
            const owner = decls.find(d => d.type.methods.some(m => m.name === call.method_name));
            return owner ? this.goResolved(call, fromFile, owner, 'exact') : null;
        }
        const lines = this.sourceLines?.get(iface.file);
        if (!lines)
            return null;
        const listed = goInterfaceMethods(lines, iface.type.start_line, iface.type.end_line).methods;
        const required = new Set([...listed, call.method_name]);
        if (!this.goStructs) {
            this.goStructs = [];
            for (const [file, ir] of this.fileIRs) {
                if (ir.meta.language !== 'go' || /_test\.go$/.test(file))
                    continue;
                for (const t of ir.types)
                    if (t.kind === 'class' && t.name !== '<module>')
                        this.goStructs.push({ file, type: t });
            }
        }
        const impls = this.goStructs.filter(({ type: t }) => {
            const names = new Set(t.methods.map(m => m.name));
            return [...required].every(n => names.has(n));
        });
        return impls.length === 1 ? this.goResolved(call, fromFile, impls[0], 'polymorphic') : null;
    }
    /**
     * The method `fqn` (`pkg.Type.method`) names in `ir`: the method of that
     * type. Go: only that type's (a method of another type, or a package
     * function, is a different target). Other languages fall back to the first
     * method of that name, as the FQN may not spell the type as the IR does.
     */
    methodByFqn(ir, fqn) {
        const parts = fqn.split('.');
        const name = parts.pop() ?? fqn;
        const owner = parts.pop();
        const typed = owner === undefined ? undefined
            : ir.types.find(t => t.name === owner && t.methods.some(m => m.name === name));
        if (typed || ir.meta.language === 'go')
            return typed?.methods.find(m => m.name === name);
        return ir.types.flatMap(t => t.methods).find(m => m.name === name);
    }
    /**
     * Go: the methods a value passed into `methodFqn` (at `positions`) ends in.
     * The callee itself when it holds a sink; otherwise the callees of the pure
     * forwarding calls it makes — the parameter passed on unchanged
     * (`back(w, r, target)` → `redirectTo(w, r, target)`) — in the same file or
     * in another file of the same package, up to four hops. Without this a
     * handler → helper → helper path stopped at the first helper, which holds
     * no sink of its own.
     */
    goChainTerminals(file, methodFqn, positions, depth, visited) {
        const ir = this.fileIRs.get(file);
        if (!ir)
            return [];
        // The method of the type the FQN names (`pkg.Shell.Add`), not the first
        // method of that name in the file (`Notes.Add`).
        const method = this.methodByFqn(ir, methodFqn);
        if (!method)
            return [];
        const idx = this.getFileIndex(ir);
        if ((idx.sinksByMethod.get(method) ?? []).length > 0)
            return [{ file, method: methodFqn, positions }];
        if (depth >= 4)
            return [];
        const key = `${file}#${methodFqn}`;
        if (visited.has(key))
            return [];
        visited.add(key);
        const names = positions.map(i => method.parameters[i]?.name).filter((n) => !!n);
        const out = [];
        for (const call of names.length > 0 ? idx.callsByMethod.get(method) ?? [] : []) {
            const carried = call.arguments.flatMap((a, i) => names.includes((a.expression ?? '').trim()) ? [i] : []);
            if (carried.length === 0)
                continue;
            // A method call resolves by its receiver's static type, a plain or
            // package-qualified call to that package's function (`resolveGoCall`).
            // A name-only match, left when the package is ambiguous, counts inside
            // the caller's own package (directory).
            const r = this.resolveCall(call, file);
            if (!r || (r.resolution === 'inferred' && dirOf(r.targetFile) !== dirOf(file)))
                continue;
            out.push(...this.goChainTerminals(r.targetFile, r.targetMethod, carried, depth + 1, visited));
        }
        visited.delete(key);
        return out;
    }
    /**
     * Find inter-procedural taint chains spanning multiple files / call sites.
     *
     * Bridges the gap that `findCrossFileTaintFlows()` cannot cover: a real
     * source lives in callee A, its return value bubbles up to caller C as a
     * tainted local, and C then passes that local to callee B which contains
     * the actual dangerous sink.  Neither A nor C alone has a co-located
     * source-and-sink, but the chain A → C → B is a real vulnerability.
     *
     * Algorithm (per caller method M):
     *   1. Seed `tainted` with real (non-`interprocedural_param`) sources in M.
     *   2. Walk calls in M in line order:
     *      a. If callee has `returnsSource = true` and is not a sanitizer,
     *         mark every `local` DFG def at this line as tainted, anchored to
     *         the callee's source.
     *      b. For each tainted arg in this call, if the callee's
     *         `taintedParams` covers that position, emit one
     *         `InterproceduralTaintPath` per sink inside the callee body.
     */
    findInterproceduralTaintPaths(deadline) {
        const paths = [];
        const seen = new Set();
        // Cache: method FQN → { ir, method }
        const methodIndex = this.buildMethodIndex();
        this.primeJavaStaticFieldWriters(methodIndex, deadline);
        for (const [callerFile, callerIR] of this.fileIRs) {
            if (deadline?.())
                break; // cognium-dev#366 — bound the O(F·T·M) walk
            const callerIdx = this.getFileIndex(callerIR);
            for (const type of callerIR.types) {
                for (const method of type.methods) {
                    // 1. Seed tainted vars with real sources inside this method.
                    const tainted = new Map();
                    for (const src of callerIR.taint.sources) {
                        if (src.line < method.start_line || src.line > method.end_line)
                            continue;
                        if (!src.variable)
                            continue;
                        if (src.type === 'interprocedural_param')
                            continue;
                        tainted.set(src.variable, {
                            file: callerFile,
                            line: src.line,
                            type: src.type,
                            hopChain: [{ file: callerFile, line: src.line, method: method.name, kind: 'source' }],
                            defIds: this.collectTaintReachable(callerIR, src.variable, src.line, callerFile).defIds,
                        });
                    }
                    // 2. Walk calls in M in line order (pre-indexed; sorted ASC).
                    const callsInMethod = callerIdx.callsByMethod.get(method) ?? [];
                    for (const call of callsInMethod) {
                        const resolved = this.resolveCall(call, callerFile);
                        if (!resolved)
                            continue;
                        const callee = this.calleeTaintInfo(resolved);
                        if (!callee)
                            continue;
                        // 2a. If callee returns a source and is NOT a sanitizer, mark every
                        //     local def on this caller line as tainted (the assignment LHS).
                        const calleeNode0 = this.calleeNodeOf(methodIndex, resolved);
                        if (callee.returnsSource && !callee.sanitizes && callee.sourceType &&
                            !(calleeNode0 && this.sourcesOnlySteerBranches(callee.file, calleeNode0.ir, calleeNode0.method)) &&
                            !(calleeNode0 && this.javaSourcesMissReturn(callee.file, calleeNode0.ir, calleeNode0.method))) {
                            const calleeNode = calleeNode0;
                            const calleeSourceLine = calleeNode
                                ? this.findRealSourceLineInMethod(calleeNode.ir, calleeNode.method)
                                : undefined;
                            const sourceLine = calleeSourceLine ?? call.location.line;
                            const sourceFile = callee.file;
                            const sourceType = callee.sourceType;
                            const defsAtLine = (callerIdx.defsByLine.get(call.location.line) ?? [])
                                .filter(d => d.kind === 'local');
                            for (const def of defsAtLine) {
                                if (!def.variable)
                                    continue;
                                const baseChain = [
                                    { file: sourceFile, line: sourceLine, method: resolved.targetMethod, kind: 'source' },
                                    { file: callerFile, line: call.location.line, method: method.name, kind: 'wrapper_return' },
                                ];
                                tainted.set(def.variable, {
                                    file: sourceFile,
                                    line: sourceLine,
                                    type: sourceType,
                                    hopChain: baseChain,
                                    defIds: this.forwardReachableDefs(callerIR, [def.id], callerFile),
                                });
                            }
                        }
                        // 2b. For each tainted arg passed to a callee param that propagates
                        //     to a sink, emit a multi-hop path.
                        if (callee.taintedParams.length === 0 || callee.sanitizes)
                            continue;
                        for (let argIdx = 0; argIdx < call.arguments.length; argIdx++) {
                            if (!callee.taintedParams.includes(this.boundParamIndex(callerIR, call, argIdx, methodIndex, resolved)))
                                continue;
                            const arg = call.arguments[argIdx];
                            const matched = this.matchTaintedArg(arg, tainted, callerIR.meta.language === 'javascript' || callerIR.meta.language === 'typescript');
                            if (!matched)
                                continue;
                            // #266: skip when the matched var's value was reassigned away
                            // from the source before this call (DFG-proven clobber). Keyed
                            // on the matched name so it covers expression args too.
                            if (this.taintClobbered(callerIR, call.location.line, matched.var, matched.origin.defIds)) {
                                continue;
                            }
                            const calleeNode = this.calleeNodeOf(methodIndex, resolved);
                            if (!calleeNode)
                                continue;
                            this.noteJavaStaticFieldWriteFromParam(resolved.targetMethod, calleeNode, matched, argIdx);
                            const calleeIdx = this.getFileIndex(calleeNode.ir);
                            const sinksInCallee = calleeIdx.sinksByMethod.get(calleeNode.method) ?? [];
                            for (const sink of sinksInCallee) {
                                const key = `${matched.origin.file}:${matched.origin.line}→${callee.file}:${sink.line}`;
                                if (seen.has(key))
                                    continue;
                                seen.add(key);
                                const hops = [
                                    ...matched.origin.hopChain,
                                    { file: callerFile, line: call.location.line, method: method.name, kind: 'sink_call', callee: call.method_name, column: call.location.column },
                                    { file: callee.file, line: sink.line, method: resolved.targetMethod, kind: 'sink' },
                                ];
                                // Confidence: decay by 0.85 per hop beyond the first.
                                const decay = Math.max(0.3, Math.pow(0.85, Math.max(hops.length - 1, 0)));
                                paths.push({
                                    source: {
                                        file: matched.origin.file,
                                        line: matched.origin.line,
                                        type: matched.origin.type,
                                    },
                                    sink: {
                                        file: callee.file,
                                        line: sink.line,
                                        type: sink.type,
                                        cwe: sink.cwe,
                                    },
                                    hops,
                                    confidence: decay,
                                    calleeArgPositions: [argIdx],
                                });
                            }
                        }
                    }
                    // 2b.5 — cognium-dev#590: wrapper-return marks the assignment LHS tainted,
                    //     but caller-body sinks often consume a derived local (`sql = "…" + x`).
                    //     Extend the tainted set with DFG-reachable names before sink matching.
                    if (tainted.size > 0) {
                        this.extendInterproceduralTaintedVars(callerIR, callerFile, tainted);
                    }
                    // 2c. Caller-body sinks: after marking locals tainted via wrapper-return,
                    //     check whether any sink in the CALLER'S OWN method body consumes a
                    //     tainted variable. This closes the canonical Jenkins shape where the
                    //     final sink (e.g. `Paths.get(p)`, `Runtime.exec(cmd)`) lives in the
                    //     caller's file rather than in a cross-file callee.
                    if (tainted.size > 0) {
                        const sinksInCaller = callerIdx.sinksByMethod.get(method) ?? [];
                        const isJs = callerIR.meta.language === 'javascript' || callerIR.meta.language === 'typescript';
                        for (const sink of sinksInCaller) {
                            const callsAtSink = (callerIdx.callsByLine.get(sink.line) ?? [])
                                .filter(c => this.callMatchesSink(sink, c));
                            for (const sinkCall of callsAtSink) {
                                for (const arg of this.dangerousSinkArguments(sink, sinkCall)) {
                                    const matched = this.matchTaintedArg(arg, tainted, isJs);
                                    if (!matched)
                                        continue;
                                    // #915: the source's value is overwritten before the sink
                                    // (`bar = map.get("keyB"); bar = map.get("keyA"); write(bar)`).
                                    if (callerIR.meta.language === 'java' && matched.origin.defIds &&
                                        this.noReachingDefIn(callerIR, sink.line, matched.var, this.allChainReachableDefs(callerIR, matched.origin.defIds)))
                                        continue;
                                    const key = `${matched.origin.file}:${matched.origin.line}→${callerFile}:${sink.line}`;
                                    if (seen.has(key))
                                        continue;
                                    seen.add(key);
                                    const hops = [
                                        ...matched.origin.hopChain,
                                        { file: callerFile, line: sink.line, method: method.name, kind: 'sink' },
                                    ];
                                    const decay = Math.max(0.3, Math.pow(0.85, Math.max(hops.length - 1, 0)));
                                    paths.push({
                                        source: {
                                            file: matched.origin.file,
                                            line: matched.origin.line,
                                            type: matched.origin.type,
                                        },
                                        sink: {
                                            file: callerFile,
                                            line: sink.line,
                                            type: sink.type,
                                            cwe: sink.cwe,
                                        },
                                        hops,
                                        confidence: decay,
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }
        return paths;
    }
    /**
     * Find cross-instance field-binding taint paths.
     *
     * Closes the canonical Jenkins / framework-DI shape that
     * `findInterproceduralTaintPaths()` cannot cover because the "source" lives
     * on an aliased object's field, not in a callee return:
     *
     *   File A:  class C { @DataBoundConstructor C(p) { this.f = p; } }
     *   File B:  class E { final C step; E(C step){ this.step = step; }
     *                      m() { String x = step.f; sink(x); } }
     *
     * Algorithm (per caller method M in file B):
     *   1. Seed `tainted` with sources inside M (mirrors findInterproc step 1).
     *   2. Scan M's local-def DFG entries for expressions of shape
     *      `<receiver>.<field>` where receiver's declared type owns `<field>`
     *      in the FieldTaintInfo cache. Mark the LHS local as tainted, anchor
     *      its origin to the field-binding writer (e.g. the ctor in file A).
     *   3. After seeding, walk caller-body sinks the same way
     *      `findInterproceduralTaintPaths()` step 2c does, and also forward
     *      tainted locals into cross-file callees whose `taintedParams` mark
     *      the arg position as sink-propagating.
     */
    findFieldBindingTaintPaths(deadline) {
        const paths = [];
        const seen = new Set();
        if (this.fieldTaintInfo.size === 0)
            return paths;
        const fieldExprRe = /^(\w+)\.(\w+)$/;
        const methodIndex = this.buildMethodIndex();
        for (const [callerFile, callerIR] of this.fileIRs) {
            if (deadline?.())
                break; // cognium-dev#366 — bound the O(F·T·M) walk
            const callerIdx = this.getFileIndex(callerIR);
            for (const type of callerIR.types) {
                const callerTypeFqn = callerIR.meta.package
                    ? `${callerIR.meta.package}.${type.name}`
                    : type.name;
                for (const method of type.methods) {
                    const tainted = new Map();
                    for (const src of callerIR.taint.sources) {
                        if (src.type === 'interprocedural_param')
                            continue;
                        if (src.line < method.start_line || src.line > method.end_line)
                            continue;
                        if (!src.variable)
                            continue;
                        tainted.set(src.variable, {
                            file: callerFile,
                            line: src.line,
                            type: src.type,
                            hopChain: [{ file: callerFile, line: src.line, method: method.name, kind: 'source' }],
                        });
                    }
                    // 2. Scan local defs for `receiver.field` patterns.
                    //
                    // DFG defs don't carry RHS expressions on locals, so we co-locate:
                    //   - a `local` def at line L
                    //   - two uses at line L: a known receiver variable (param or
                    //     containing-class field) AND a token matching a field on the
                    //     receiver's declared type.
                    const defsInMethod = (callerIdx.defsByMethod.get(method) ?? []).filter(d => d.kind === 'local' && !!d.variable);
                    for (const def of defsInMethod) {
                        const usesAtLine = callerIdx.usesByLine.get(def.line) ?? [];
                        if (usesAtLine.length < 2)
                            continue;
                        // First pass: expression-based (preferred if available).
                        let receiver = null;
                        let fieldName = null;
                        if (def.expression) {
                            const exprMatch = fieldExprRe.exec(def.expression.trim());
                            if (exprMatch) {
                                receiver = exprMatch[1];
                                fieldName = exprMatch[2];
                            }
                        }
                        // Resolve receiver type from local context.
                        const resolveReceiverType = (rcv) => {
                            const param = method.parameters.find(p => p.name === rcv);
                            if (param?.type)
                                return param.type;
                            const fieldOnSelf = type.fields?.find(f => f.name === rcv);
                            if (fieldOnSelf?.type)
                                return fieldOnSelf.type;
                            return null;
                        };
                        // Fallback: co-located uses heuristic. For each (receiverUse,
                        // fieldUse) pair, check whether receiver's declared type owns
                        // fieldUse.variable as a field.
                        let receiverType = null;
                        if (receiver && fieldName) {
                            receiverType = resolveReceiverType(receiver);
                        }
                        if (!receiverType) {
                            for (const rcvUse of usesAtLine) {
                                if (!rcvUse.variable || rcvUse.variable === def.variable)
                                    continue;
                                const rt = resolveReceiverType(rcvUse.variable);
                                if (!rt)
                                    continue;
                                // Find any other use at this line matching a field on rt.
                                const fieldUse = usesAtLine.find(u => u !== rcvUse &&
                                    !!u.variable &&
                                    u.variable !== def.variable &&
                                    u.variable !== rcvUse.variable &&
                                    this.typeHasField(rt, u.variable));
                                if (fieldUse) {
                                    receiver = rcvUse.variable;
                                    fieldName = fieldUse.variable;
                                    receiverType = rt;
                                    break;
                                }
                            }
                        }
                        if (!receiver || !fieldName || !receiverType)
                            continue;
                        // FieldTaintInfo is keyed by FQN, but the receiver type may be a
                        // simple name. Resolve via symbol table / scan fileIRs.
                        const fieldKey = this.resolveFieldTaintKey(receiverType, fieldName, callerIR);
                        if (!fieldKey)
                            continue;
                        const fieldInfo = this.fieldTaintInfo.get(fieldKey);
                        if (!fieldInfo || fieldInfo.writers.length === 0)
                            continue;
                        // Anchor origin to the most informative writer (prefer ctor /
                        // autowired over setter). Setter writers require a tainted arg
                        // at call-site to be relevant; without seeing the call we treat
                        // them as non-anchoring here.
                        const writer = fieldInfo.writers.find(w => w.sourceType === 'constructor_field' || w.sourceType === 'autowired_field') ?? null;
                        if (!writer)
                            continue;
                        const hopChain = [
                            {
                                file: fieldInfo.file,
                                line: writer.sourceLine,
                                method: writer.methodName,
                                kind: 'source',
                            },
                            {
                                file: fieldInfo.file,
                                line: writer.writeLine,
                                method: writer.methodName,
                                kind: 'field_write',
                            },
                            {
                                file: callerFile,
                                line: def.line,
                                method: method.name,
                                kind: 'field_read',
                            },
                        ];
                        tainted.set(def.variable, {
                            file: fieldInfo.file,
                            line: writer.sourceLine,
                            type: writer.sourceType,
                            hopChain,
                        });
                    }
                    if (tainted.size === 0)
                        continue;
                    // 3a. Caller-body sinks consuming a tainted local.
                    const sinksInCaller = callerIdx.sinksByMethod.get(method) ?? [];
                    for (const sink of sinksInCaller) {
                        const callsAtSink = (callerIdx.callsByLine.get(sink.line) ?? [])
                            .filter(c => this.callMatchesSink(sink, c));
                        for (const sinkCall of callsAtSink) {
                            for (const arg of this.dangerousSinkArguments(sink, sinkCall)) {
                                const matched = this.matchTaintedArg(arg, tainted);
                                if (!matched)
                                    continue;
                                const key = `fb:${matched.origin.file}:${matched.origin.line}→${callerFile}:${sink.line}`;
                                if (seen.has(key))
                                    continue;
                                seen.add(key);
                                const hops = [
                                    ...matched.origin.hopChain,
                                    { file: callerFile, line: sink.line, method: method.name, kind: 'sink' },
                                ];
                                const decay = Math.max(0.3, Math.pow(0.85, Math.max(hops.length - 1, 0)));
                                paths.push({
                                    source: {
                                        file: matched.origin.file,
                                        line: matched.origin.line,
                                        type: matched.origin.type,
                                    },
                                    sink: {
                                        file: callerFile,
                                        line: sink.line,
                                        type: sink.type,
                                        cwe: sink.cwe,
                                    },
                                    hops,
                                    confidence: decay,
                                });
                            }
                        }
                    }
                    // 3b. Cross-file callees: forward tainted locals into resolved
                    //     callees whose taintedParams mark the arg as sink-propagating.
                    const callsInMethod = callerIdx.callsByMethod.get(method) ?? [];
                    for (const call of callsInMethod) {
                        const resolved = this.resolveCall(call, callerFile);
                        if (!resolved)
                            continue;
                        const callee = this.calleeTaintInfo(resolved);
                        if (!callee || callee.sanitizes || callee.taintedParams.length === 0)
                            continue;
                        for (let argIdx = 0; argIdx < call.arguments.length; argIdx++) {
                            if (!callee.taintedParams.includes(this.boundParamIndex(callerIR, call, argIdx, methodIndex, resolved)))
                                continue;
                            const matched = this.matchTaintedArg(call.arguments[argIdx], tainted);
                            if (!matched)
                                continue;
                            const calleeNode = this.calleeNodeOf(methodIndex, resolved);
                            if (!calleeNode)
                                continue;
                            const calleeIdx = this.getFileIndex(calleeNode.ir);
                            const sinksInCallee = calleeIdx.sinksByMethod.get(calleeNode.method) ?? [];
                            for (const sink of sinksInCallee) {
                                const key = `fb:${matched.origin.file}:${matched.origin.line}→${callee.file}:${sink.line}`;
                                if (seen.has(key))
                                    continue;
                                seen.add(key);
                                const hops = [
                                    ...matched.origin.hopChain,
                                    { file: callerFile, line: call.location.line, method: method.name, kind: 'sink_call', callee: call.method_name, column: call.location.column },
                                    { file: callee.file, line: sink.line, method: resolved.targetMethod, kind: 'sink' },
                                ];
                                const decay = Math.max(0.3, Math.pow(0.85, Math.max(hops.length - 1, 0)));
                                paths.push({
                                    source: {
                                        file: matched.origin.file,
                                        line: matched.origin.line,
                                        type: matched.origin.type,
                                    },
                                    sink: {
                                        file: callee.file,
                                        line: sink.line,
                                        type: sink.type,
                                        cwe: sink.cwe,
                                    },
                                    hops,
                                    confidence: decay,
                                });
                            }
                        }
                    }
                    // (silence unused warning for callerTypeFqn — reserved for future
                    //  same-class field-read detection)
                    void callerTypeFqn;
                }
            }
        }
        return paths;
    }
    /**
     * Cross-file C# flows through a static field (`A.stored = req…` in file A,
     * `data = A.stored` → sink in file B). cognium-dev#638 `_68`.
     */
    findCSharpStaticFieldTaintPaths(deadline) {
        const paths = [];
        const seen = new Set();
        if (this.csharpStaticFieldWriters.size === 0)
            return paths;
        for (const [readerFile, callerIR] of this.fileIRs) {
            if (deadline?.())
                break;
            if (callerIR.meta.language !== 'csharp')
                continue;
            const callerIdx = this.getFileIndex(callerIR);
            for (const type of callerIR.types) {
                for (const method of type.methods) {
                    const tainted = new Map();
                    const defsInMethod = (callerIdx.defsByMethod.get(method) ?? []).filter(d => d.kind === 'local' && !!d.variable);
                    for (const def of defsInMethod) {
                        const usesAtLine = callerIdx.usesByLine.get(def.line) ?? [];
                        const fieldKey = this.resolveCSharpStaticFieldReadKey(type, usesAtLine);
                        if (!fieldKey)
                            continue;
                        const writer = this.csharpStaticFieldWriters.get(fieldKey);
                        if (!writer)
                            continue;
                        const hopChain = [
                            { file: writer.file, line: writer.line, method: writer.methodName, kind: 'source' },
                            { file: writer.file, line: writer.line, method: writer.methodName, kind: 'field_write' },
                            { file: readerFile, line: def.line, method: method.name, kind: 'field_read' },
                        ];
                        tainted.set(def.variable, {
                            file: writer.file,
                            line: writer.line,
                            type: writer.type,
                            hopChain,
                        });
                    }
                    if (tainted.size === 0)
                        continue;
                    const sinksInCaller = callerIdx.sinksByMethod.get(method) ?? [];
                    for (const sink of sinksInCaller) {
                        const callsAtSink = callerIdx.callsByLine.get(sink.line) ?? [];
                        for (const sinkCall of callsAtSink) {
                            for (const arg of sinkCall.arguments ?? []) {
                                const matched = this.matchTaintedArg(arg, tainted);
                                if (!matched)
                                    continue;
                                const key = `csf:${matched.origin.file}:${matched.origin.line}→${readerFile}:${sink.line}`;
                                if (seen.has(key))
                                    continue;
                                seen.add(key);
                                const hops = [
                                    ...matched.origin.hopChain,
                                    { file: readerFile, line: sink.line, method: method.name, kind: 'sink' },
                                ];
                                const decay = Math.max(0.3, Math.pow(0.85, Math.max(hops.length - 1, 0)));
                                paths.push({
                                    source: {
                                        file: matched.origin.file,
                                        line: matched.origin.line,
                                        type: matched.origin.type,
                                    },
                                    sink: {
                                        file: readerFile,
                                        line: sink.line,
                                        type: sink.type,
                                        cwe: sink.cwe,
                                    },
                                    hops,
                                    confidence: decay,
                                });
                            }
                        }
                    }
                }
            }
        }
        return paths;
    }
    primeJavaStaticFieldWriters(methodIndex, deadline) {
        for (const [callerFile, callerIR] of this.fileIRs) {
            if (deadline?.())
                break;
            const callerIdx = this.getFileIndex(callerIR);
            for (const type of callerIR.types) {
                for (const method of type.methods) {
                    const tainted = new Map();
                    for (const src of callerIR.taint.sources) {
                        if (src.line < method.start_line || src.line > method.end_line)
                            continue;
                        if (!src.variable)
                            continue;
                        tainted.set(src.variable, {
                            file: callerFile,
                            line: src.line,
                            type: src.type,
                            hopChain: [{ file: callerFile, line: src.line, method: method.name, kind: 'source' }],
                            defIds: this.collectTaintReachable(callerIR, src.variable, src.line, callerFile).defIds,
                        });
                    }
                    for (const call of callerIdx.callsByMethod.get(method) ?? []) {
                        const resolved = this.resolveCall(call, callerFile);
                        if (!resolved)
                            continue;
                        const callee = this.calleeTaintInfo(resolved);
                        if (!callee || callee.taintedParams.length === 0 || callee.sanitizes)
                            continue;
                        const calleeNode = this.calleeNodeOf(methodIndex, resolved);
                        if (!calleeNode)
                            continue;
                        for (let argIdx = 0; argIdx < call.arguments.length; argIdx++) {
                            if (!callee.taintedParams.includes(this.boundParamIndex(callerIR, call, argIdx, methodIndex, resolved)))
                                continue;
                            const matched = this.matchTaintedArg(call.arguments[argIdx], tainted);
                            if (!matched)
                                continue;
                            if (this.taintClobbered(callerIR, call.location.line, matched.var, matched.origin.defIds)) {
                                continue;
                            }
                            this.noteJavaStaticFieldWriteFromParam(resolved.targetMethod, calleeNode, matched, argIdx);
                        }
                    }
                }
            }
        }
    }
    analyzeJavaStaticFieldPairs(ir, filePath) {
        if (ir.meta.language !== 'java')
            return;
        const lines = this.sourceLines?.get(filePath);
        if (!lines)
            return;
        const pkg = ir.meta.package || '';
        for (const type of ir.types) {
            const typeFqn = pkg ? `${pkg}.${type.name}` : type.name;
            const pairs = new Map();
            for (const m of type.methods) {
                if (!m.modifiers.includes('static'))
                    continue;
                const body = lines.slice(m.start_line - 1, m.end_line).join('\n');
                const open = body.indexOf('{');
                const close = body.lastIndexOf('}');
                if (open < 0 || close <= open)
                    continue;
                const inner = body.slice(open + 1, close).replace(/\/\/[^\n]*/g, '').trim();
                if (m.parameters.length === 1) {
                    const stm = parseJavaStaticFieldAssignment(inner);
                    if (stm && stm.param === m.parameters[0].name) {
                        const entry = pairs.get(stm.field) ?? {};
                        entry.setter = m.name;
                        pairs.set(stm.field, entry);
                        continue;
                    }
                }
                if (m.parameters.length === 0) {
                    const field = parseJavaStaticGetterReturn(inner);
                    if (field) {
                        const entry = pairs.get(field) ?? {};
                        entry.getter = m.name;
                        pairs.set(field, entry);
                    }
                }
            }
            for (const [fieldName, { getter }] of pairs) {
                if (!getter)
                    continue;
                const getterFqn = `${typeFqn}.${getter}`;
                this.javaStaticFieldGetters[`${typeFqn}.${fieldName}`] = getterFqn;
            }
            for (const m of type.methods) {
                if (!m.modifiers.includes('static') || m.parameters.length !== 0)
                    continue;
                const body = lines.slice(m.start_line - 1, m.end_line).join('\n');
                const open = body.indexOf('{');
                const close = body.lastIndexOf('}');
                if (open < 0 || close <= open)
                    continue;
                const inner = body.slice(open + 1, close).replace(/\/\/[^\n]*/g, '').trim();
                const dm = parseJavaStaticDelegateReturn(inner);
                if (!dm)
                    continue;
                const delegateTypeFqn = pkg ? `${pkg}.${dm.type}` : dm.type;
                const delegateFqn = `${delegateTypeFqn}.${dm.method}`;
                this.javaStaticGetterDelegates[`${typeFqn}.${m.name}`] = delegateFqn;
            }
        }
    }
    noteJavaStaticFieldWriteFromParam(targetMethod, calleeNode, matched, argIdx) {
        if (calleeNode.ir.meta.language !== 'java')
            return;
        const m = calleeNode.method;
        if (!m.modifiers.includes('static') || m.parameters.length !== 1)
            return;
        if (argIdx !== 0)
            return;
        const filePath = this.filePathForIr(calleeNode.ir);
        const lines = filePath ? (this.sourceLines?.get(filePath) ?? []) : [];
        const body = lines.slice(m.start_line - 1, m.end_line).join('\n');
        const open = body.indexOf('{');
        const close = body.lastIndexOf('}');
        if (open < 0 || close <= open)
            return;
        const inner = body.slice(open + 1, close).replace(/\/\/[^\n]*/g, '').trim();
        const stm = parseJavaStaticFieldAssignment(inner);
        if (!stm || stm.param !== m.parameters[0].name)
            return;
        const typeFqn = targetMethod.replace(/\.[^.]+$/, '');
        const fieldKey = `${typeFqn}.${stm.field}`;
        const getterFqn = this.javaStaticFieldGetters[fieldKey];
        if (!getterFqn)
            return;
        this.javaStaticFieldWriters[fieldKey] = {
            file: matched.origin.file,
            line: matched.origin.line,
            type: matched.origin.type,
            methodName: m.name,
        };
        const promoteReturnsSource = (fqn) => {
            const info = this.methodTaintInfo.get(fqn);
            if (info) {
                info.returnsSource = true;
                info.sourceType = matched.origin.type;
            }
        };
        promoteReturnsSource(getterFqn);
        for (const wrapper of Object.keys(this.javaStaticGetterDelegates)) {
            const target = this.javaStaticGetterDelegates[wrapper];
            if (target === getterFqn)
                promoteReturnsSource(wrapper);
        }
    }
    findJavaStaticFieldTaintPaths(deadline) {
        const paths = [];
        const seen = new Set();
        if (Object.keys(this.javaStaticFieldWriters).length === 0)
            return paths;
        for (const [readerFile, callerIR] of this.fileIRs) {
            if (deadline?.())
                break;
            if (callerIR.meta.language !== 'java')
                continue;
            const callerIdx = this.getFileIndex(callerIR);
            for (const type of callerIR.types) {
                for (const method of type.methods) {
                    const tainted = new Map();
                    const defsInMethod = (callerIdx.defsByMethod.get(method) ?? []).filter(d => d.kind === 'local' && !!d.variable);
                    for (const def of defsInMethod) {
                        const usesAtLine = callerIdx.usesByLine.get(def.line) ?? [];
                        const fieldKey = this.resolveJavaStaticFieldReadKey(callerIR, type, usesAtLine);
                        if (!fieldKey)
                            continue;
                        const writer = this.javaStaticFieldWriters[fieldKey];
                        if (!writer)
                            continue;
                        const hopChain = [
                            { file: writer.file, line: writer.line, method: writer.methodName, kind: 'source' },
                            { file: writer.file, line: writer.line, method: writer.methodName, kind: 'field_write' },
                            { file: readerFile, line: def.line, method: method.name, kind: 'field_read' },
                        ];
                        tainted.set(def.variable, {
                            file: writer.file,
                            line: writer.line,
                            type: writer.type,
                            hopChain,
                        });
                    }
                    if (tainted.size === 0)
                        continue;
                    const sinksInCaller = callerIdx.sinksByMethod.get(method) ?? [];
                    for (const sink of sinksInCaller) {
                        const callsAtSink = callerIdx.callsByLine.get(sink.line) ?? [];
                        for (const sinkCall of callsAtSink) {
                            for (const arg of sinkCall.arguments ?? []) {
                                const matched = this.matchTaintedArg(arg, tainted);
                                if (!matched)
                                    continue;
                                const key = `jsf:${matched.origin.file}:${matched.origin.line}→${readerFile}:${sink.line}`;
                                if (seen.has(key))
                                    continue;
                                seen.add(key);
                                paths.push({
                                    source: {
                                        file: matched.origin.file,
                                        line: matched.origin.line,
                                        type: matched.origin.type,
                                    },
                                    sink: {
                                        file: readerFile,
                                        line: sink.line,
                                        type: sink.type,
                                        cwe: sink.cwe,
                                    },
                                    hops: [
                                        ...matched.origin.hopChain,
                                        { file: readerFile, line: sink.line, method: method.name, kind: 'sink' },
                                    ],
                                    confidence: 0.7,
                                });
                            }
                        }
                    }
                }
            }
        }
        return paths;
    }
    resolveJavaStaticFieldReadKey(callerIR, containingType, usesAtLine) {
        const names = usesAtLine.filter(u => u.def_id === null && u.variable).map(u => u.variable);
        const pkg = callerIR.meta.package || '';
        const typeFqn = pkg ? `${pkg}.${containingType.name}` : containingType.name;
        for (const name of names) {
            const field = containingType.fields?.find(f => f.name === name);
            if (!field?.modifiers?.includes('static'))
                continue;
            const key = `${typeFqn}.${name}`;
            if (Object.hasOwn(this.javaStaticFieldWriters, key))
                return key;
        }
        for (let i = 0; i < names.length; i++) {
            for (let j = 0; j < names.length; j++) {
                if (i === j)
                    continue;
                const key = `${names[i]}.${names[j]}`;
                if (Object.hasOwn(this.javaStaticFieldWriters, key))
                    return key;
            }
        }
        return null;
    }
    filePathForIr(ir) {
        for (const [path, candidate] of this.fileIRs) {
            if (candidate === ir)
                return path;
        }
        return ir.meta.file || undefined;
    }
    analyzeCSharpStaticFieldWriters(ir, filePath) {
        if (ir.meta.language !== 'csharp')
            return;
        for (const type of ir.types) {
            const staticFields = new Set((type.fields ?? [])
                .filter(f => f.modifiers?.includes('static'))
                .map(f => f.name));
            if (staticFields.size === 0)
                continue;
            for (const src of ir.taint.sources ?? []) {
                if (src.type === 'interprocedural_param')
                    continue;
                if (!src.variable)
                    continue;
                const fieldName = src.variable.replace(/^this\./, '');
                if (!staticFields.has(fieldName))
                    continue;
                const method = type.methods.find(m => src.line >= m.start_line && src.line <= m.end_line);
                const key = `${type.name}.${fieldName}`;
                this.csharpStaticFieldWriters.set(key, {
                    file: filePath,
                    line: src.line,
                    type: src.type,
                    methodName: method?.name ?? '',
                });
            }
        }
    }
    resolveCSharpStaticFieldReadKey(containingType, usesAtLine) {
        const extUses = usesAtLine.filter(u => u.def_id === null && u.variable);
        const names = extUses.map(u => u.variable);
        for (let i = 0; i < names.length; i++) {
            for (let j = 0; j < names.length; j++) {
                if (i === j)
                    continue;
                const key = `${names[i]}.${names[j]}`;
                if (this.csharpStaticFieldWriters.has(key))
                    return key;
            }
        }
        for (const name of names) {
            const field = containingType.fields?.find(f => f.name === name);
            if (!field?.modifiers?.includes('static'))
                continue;
            const key = `${containingType.name}.${name}`;
            if (this.csharpStaticFieldWriters.has(key))
                return key;
        }
        return null;
    }
    /**
     * Check whether any loaded type with name `typeName` (simple or FQN suffix)
     * declares a field named `fieldName`.
     */
    typeHasField(typeName, fieldName) {
        for (const [, ir] of this.fileIRs) {
            for (const t of ir.types) {
                if (t.name !== typeName)
                    continue;
                if ((t.fields ?? []).some(f => f.name === fieldName))
                    return true;
            }
        }
        return false;
    }
    /**
     * Resolve a receiver type-name + field-name to the cache key used by
     * `fieldTaintInfo`. Handles simple-name receivers (e.g. `ReadTrustedStep`)
     * by looking up matching FQN keys across loaded files.
     */
    resolveFieldTaintKey(receiverType, fieldName, _callerIR) {
        // Exact FQN hit.
        const direct = `${receiverType}.${fieldName}`;
        if (this.fieldTaintInfo.has(direct))
            return direct;
        // Simple-name match: scan keys for `*.<receiver>.<field>` suffix.
        const suffix = `.${receiverType}.${fieldName}`;
        for (const key of this.fieldTaintInfo.keys()) {
            if (key === direct)
                return key;
            if (key.endsWith(suffix))
                return key;
        }
        return undefined;
    }
    /**
     * Find which method a tainted arg expression references.
     */
    /**
     * After cross-file wrapper-return seeding (step 2a), add same-file locals
     * DFG-derived from that assignment so caller-body sinks see `sql` as well
     * as `invoice` (cognium-dev#590). In-method sources already reach derived
     * names via `findCrossFileTaintFlows` / `collectTaintReachable`; extending
     * those here duplicates paths and emits `external_taint_escape` on calls
     * that bypass pass-level suppressions (cognium-dev#412).
     */
    extendInterproceduralTaintedVars(callerIR, callerFile, tainted) {
        for (const [varName, origin] of [...tainted.entries()]) {
            const wrapperHop = origin.hopChain.find(h => h.kind === 'wrapper_return' && h.file === callerFile);
            if (!wrapperHop)
                continue;
            const anchorLine = wrapperHop.line;
            const reachable = this.collectTaintReachable(callerIR, varName, anchorLine, callerFile);
            for (const derived of reachable.names) {
                if (derived === varName || tainted.has(derived))
                    continue;
                tainted.set(derived, { ...origin, defIds: reachable.defIds });
            }
        }
    }
    matchTaintedArg(arg, tainted, 
    /** JS/TS: a name after a single `.` is a property (`args.output`), not the tainted local `output` (a spread `...output` still is). */
    jsMember = false) {
        if (tainted.size === 0)
            return null;
        // JS/TS (#1137): `name.length` is a number, so an argument that uses the
        // tainted name only as `name.length` carries no taint across the call.
        const lengthOnly = (tv) => arg.expression?.replace(new RegExp(`(?<![\\w$.])${escapeRegExp(tv)}\\s*\\??\\.\\s*length(?![\\w$(\\[])`, 'g'), '0');
        // Direct variable reference
        if (arg.variable && tainted.has(arg.variable)) {
            const rest = jsMember ? lengthOnly(arg.variable) : undefined;
            if (rest === undefined || rest === arg.expression
                || new RegExp(`(?<![\\w$])${escapeRegExp(arg.variable)}(?![\\w$])`).test(rest)) {
                return { var: arg.variable, origin: tainted.get(arg.variable) };
            }
        }
        // Whole-word scan inside the expression (handles `prefix + url`, `url.trim()`, etc.)
        if (arg.expression) {
            for (const [tv, origin] of tainted) {
                const re = jsMember
                    ? new RegExp(`(?<![\\w$])(?<!(?:^|[^.])\\.)${escapeRegExp(tv)}(?![\\w$])`)
                    : new RegExp(`\\b${escapeRegExp(tv)}\\b`);
                if (re.test(jsMember ? lengthOnly(tv) : arg.expression))
                    return { var: tv, origin };
            }
        }
        return null;
    }
    /**
     * Index methods by FQN for quick lookup during chain construction, and by
     * `${file}#${fqn}` (see `methodTaintInfoByFile`).
     */
    buildMethodIndex() {
        const idx = new Map();
        for (const [file, ir] of this.fileIRs) {
            const pkg = ir.meta.package || '';
            for (const type of ir.types) {
                const typeFqn = pkg ? `${pkg}.${type.name}` : type.name;
                for (const method of type.methods) {
                    idx.set(`${typeFqn}.${method.name}`, { ir, method });
                    idx.set(`${file}#${typeFqn}.${method.name}`, { ir, method });
                }
            }
        }
        return idx;
    }
    /** Taint summary of the method a call resolved to, in the file it resolved to. */
    calleeTaintInfo(resolved) {
        return this.methodTaintInfoByFile.get(`${resolved.targetFile}#${resolved.targetMethod}`)
            ?? this.methodTaintInfo.get(resolved.targetMethod);
    }
    /** The method a call resolved to, in the file it resolved to. */
    calleeNodeOf(methodIndex, resolved) {
        return methodIndex.get(`${resolved.targetFile}#${resolved.targetMethod}`)
            ?? methodIndex.get(resolved.targetMethod);
    }
    /** Return the first local-def variable name at a given line, if any. */
    getLocalDefVarAt(ir, line) {
        for (const def of ir.dfg.defs) {
            if (def.line === line && def.kind === 'local' && def.variable)
                return def.variable;
        }
        return undefined;
    }
    /**
     * The parameter an annotated-parameter source binds (`@RequestParam q in
     * search`, `@Query host in ping`). Such a source names no variable and sits
     * on the signature line, which defines no local, so without it the source
     * could reach only a call on that same line. Undefined unless the method
     * the source names declares that parameter around the source line.
     */
    annotatedParamName(ir, source) {
        const m = /^@[\w$.]+ ([A-Za-z_$][\w$]*) in ([A-Za-z_$][\w$]*)$/.exec(source.location ?? '');
        if (!m)
            return undefined;
        const [, param, methodName] = m;
        let declared;
        for (const t of ir.types) {
            for (const method of t.methods) {
                if (method.name !== methodName || source.line < method.start_line || source.line > method.end_line)
                    continue;
                declared ??= method.parameters.find(p => p.name === param);
            }
        }
        if (!declared)
            return undefined;
        // Java: the framework converts the request value to the declared type
        // first. A number, boolean, UUID, date or enum carries no text onward,
        // as in the single-file analysis of the handler.
        if (ir.meta.language === 'java' && (isJavaNonTextParamType(declared.type) || this.isJavaProjectEnum(declared.type))) {
            return undefined;
        }
        return param;
    }
    /** Is `typeText` (simple or qualified) the name of an enum a project Java file declares? */
    isJavaProjectEnum(typeText) {
        const name = (typeText ?? '').trim().replace(/^(?:[\w]+\.)+/, '');
        if (!/^[A-Za-z_$][\w$]*$/.test(name))
            return false;
        for (const ir of this.fileIRs.values()) {
            if (ir.meta.language === 'java' && ir.types.some(t => t.kind === 'enum' && t.name === name))
                return true;
        }
        return false;
    }
    /**
     * Collect the set of variable names DFG-reachable from `sourceVar` within
     * a single file — the source variable itself plus every local whose
     * definition transitively consumes it via def-use chains (cognium-dev
     * #146). Bounded forward BFS over `dfg.chains`.
     *
     * Used by the cross-file variable-connectivity gate so a tainted value
     * that is rebound before the cross-file call still connects. Example
     * (Rust actix): the source variable is the extractor param `q`, but the
     * call passes `cmd` from `let cmd = q.get("cmd").unwrap()`; the chain
     * `q → cmd` makes `cmd` reachable.
     *
     * Soundness guard: the walk does NOT follow a derivation whose def is
     * produced on a line carrying a *cross-file-resolvable call*. Such a
     * value crossed a file boundary and may have been transformed or
     * sanitized (e.g. `String safe = sanitizer.sanitizeUrl(raw)` — the
     * wrapper-sanitizer negative control). Verifying whether that call
     * preserves taint is the job of `findInterproceduralTaintPaths`, which
     * is sanitizer-aware; this coarse pass must stay conservative and stop
     * at the boundary. Same-file / stdlib accessor calls (`q.get(...)`,
     * `.unwrap()`) do not resolve cross-file, so genuine taint derivatives
     * are still followed.
     */
    collectTaintReachable(ir, sourceVar, sourceLine, filePath) {
        // The walks call this once per source and caller; the result depends only
        // on the file, the variable and the line. Callers may add to the sets, so
        // each gets its own copy.
        let byKey = this.taintReachableByFile.get(filePath);
        if (!byKey) {
            byKey = new Map();
            this.taintReachableByFile.set(filePath, byKey);
        }
        const key = `${sourceVar}@${sourceLine}`;
        let found = byKey.get(key);
        if (!found) {
            found = this.computeTaintReachable(ir, sourceVar, sourceLine, filePath);
            byKey.set(key, found);
        }
        return { names: new Set(found.names), defIds: new Set(found.defIds) };
    }
    computeTaintReachable(ir, sourceVar, sourceLine, filePath) {
        // Seed with the source's OWN def — line-anchored so a later same-named
        // redefinition is not treated as the source (cognium-dev #266). Prefer
        // the def named sourceVar at the source line; fall back to the earliest
        // def with that name (still the source in the reassign-to-untainted
        // shape, since the redefinition comes later).
        const defs = ir.dfg.defs;
        let seedDefs = defs.filter(d => d.variable === sourceVar && d.line === sourceLine);
        if (seedDefs.length === 0) {
            const named = defs
                .filter(d => d.variable === sourceVar)
                .sort((a, b) => a.line - b.line);
            if (named.length > 0)
                seedDefs = [named[0]];
        }
        const defIds = this.forwardReachableDefs(ir, seedDefs.map(d => d.id), filePath);
        const names = new Set([sourceVar]);
        for (const d of defs) {
            if (d.variable && defIds.has(d.id))
                names.add(d.variable);
        }
        return { names, defIds };
    }
    /**
     * Forward-reachable def set from a seed set of def ids, following
     * `dfg.chains` (cognium-dev #146/#266). Stops at any def produced on a
     * line carrying a cross-file-resolvable call (potential sanitizer
     * boundary — the #146 soundness guard). Returns the seed ∪ all
     * transitively derived def ids. Empty/absent DFG → just the seed.
     */
    forwardReachableDefs(ir, seedDefIds, filePath) {
        const defIds = new Set(seedDefIds);
        const chains = ir.dfg.chains;
        if (!chains || chains.length === 0 || seedDefIds.length === 0)
            return defIds;
        const lineByDefId = new Map();
        for (const d of ir.dfg.defs)
            lineByDefId.set(d.id, d.line);
        let crossFileCallLines = this.crossFileCallLinesByFile.get(filePath);
        if (!crossFileCallLines) {
            crossFileCallLines = new Set();
            for (const call of ir.calls) {
                const resolved = this.resolveCall(call, filePath);
                if (resolved && resolved.targetFile !== filePath) {
                    crossFileCallLines.add(call.location.line);
                }
            }
            this.crossFileCallLinesByFile.set(filePath, crossFileCallLines);
        }
        const frontier = [...seedDefIds];
        const visited = new Set(frontier);
        while (frontier.length > 0) {
            const cur = frontier.shift();
            for (const ch of chains) {
                if (ch.from_def !== cur || visited.has(ch.to_def))
                    continue;
                visited.add(ch.to_def);
                const toLine = lineByDefId.get(ch.to_def);
                if (toLine !== undefined && crossFileCallLines.has(toLine))
                    continue;
                defIds.add(ch.to_def);
                frontier.push(ch.to_def);
            }
        }
        return defIds;
    }
    /**
     * Def-precise clobber check for the interprocedural walker (cognium-dev
     * #266). Given a bare-variable call arg matched to a tainted var whose
     * caller-side taint reaches `taintDefIds`, returns true when the DFG
     * proves the arg's reaching def at the call line is NOT one of those
     * defs — i.e. the variable was reassigned to a non-tainted value between
     * the taint point and the call (`a = source(); a = "safe"; run(a)`).
     *
     * Conservative: returns false whenever the proof is unavailable (no bare
     * variable, no precise reaching def, empty def set / DFG), so it only
     * removes flows the DFG positively disproves — recall risk stays minimal
     * for the shared interprocedural pass, and empty-DFG languages (Python)
     * are unaffected.
     */
    /**
     * Def-precise clobber check for the cross-file gates (cognium-dev #266).
     * Given the matched taint variable `varName` carried by a call at
     * `callLine` and the source's reachable def set `taintDefIds`, returns
     * true when the DFG proves `varName`'s reaching def at the call is NOT
     * one of those defs — i.e. the variable was reassigned to a non-tainted
     * value between the taint point and the call
     * (`a = source(); a = "safe"; run(a)` / `run(&a)`). Keyed on the variable
     * name (not `arg.variable`) so it also covers expression args
     * (Rust `&a`, `"p" + a`, …).
     *
     * Conservative: returns false whenever the proof is unavailable (no
     * precise reaching def, empty def set / DFG), so it only removes flows
     * the DFG positively disproves — recall risk stays minimal for the
     * shared cross-file passes, and empty-DFG languages (Python) are
     * unaffected.
     */
    taintClobbered(ir, callLine, varName, taintDefIds) {
        if (!taintDefIds || taintDefIds.size === 0)
            return false;
        if (ir.meta.language === 'go')
            return this.goTaintClobbered(ir, callLine, varName, taintDefIds);
        const use = ir.dfg.uses.find(u => u.line === callLine && u.variable === varName && u.def_id !== null);
        if (!use || use.def_id === null)
            return false;
        return !taintDefIds.has(use.def_id);
    }
    /**
     * Go half of `taintClobbered`. The Go DFG joins the arms of an `if`, so a use
     * can have several reaching defs. Clobbered when none of them carries the
     * taint, or when one that does not was made in an `if` arm, as the literal
     * fallback of an allowlist check is. The exception is a literal that only
     * replaces a default value (`if v == "" { v = "/home" }`): the tainted value
     * passes that `if` unchanged.
     */
    goTaintClobbered(ir, callLine, varName, taintDefIds) {
        const reaching = new Set();
        for (const u of ir.dfg.uses) {
            if (u.line === callLine && u.variable === varName && u.def_id !== null)
                reaching.add(u.def_id);
        }
        if (reaching.size === 0)
            return false;
        const taintedLines = [];
        const clean = [];
        const lineOf = new Map();
        for (const d of ir.dfg.defs)
            lineOf.set(d.id, d.line);
        for (const id of reaching) {
            if (taintDefIds.has(id))
                taintedLines.push(lineOf.get(id) ?? 0);
            else
                clean.push(id);
        }
        if (taintedLines.length === 0)
            return true;
        if (clean.length === 0)
            return false;
        const lines = this.linesOfIR(ir);
        if (!lines)
            return true;
        const from = Math.min(...taintedLines);
        return clean.some(id => {
            const line = lineOf.get(id);
            return line === undefined || !defaultValueBranchKeepsTaint(lines, line - 1, varName, from, callLine, 'go');
        });
    }
    /** Source lines of the file `ir` was built from, when known. */
    linesOfIR(ir) {
        const direct = this.sourceLines?.get(ir.meta.file);
        if (direct)
            return direct;
        for (const [file, other] of this.fileIRs) {
            if (other === ir)
                return this.sourceLines?.get(file);
        }
        return undefined;
    }
    /**
     * True when every real source inside `method` lands in a local that is only
     * ever read in a branch condition (`if (...)`, `while (...)`) after it is
     * assigned, so no source value can reach what the method returns (#914).
     *
     * OWASP `Utils.getOSCommandString(append)` reads
     * `String osName = System.getProperty("os.name");` only to choose between
     * `"cmd.exe /c " + append` and `append`. Without this, `returnsSource`
     * marks the method's return as `env_input` and every caller's
     * `exec(... getOSCommandString("ls ") ...)` became a command_injection path.
     *
     * Java / JS / TS when the source text is available; otherwise false
     * (the method keeps `returnsSource`).
     */
    sourcesOnlySteerBranches(file, ir, method) {
        const lang = ir.meta.language;
        if (lang !== 'java' && lang !== 'javascript' && lang !== 'typescript')
            return false;
        const lines = this.sourceLines?.get(file);
        if (!lines)
            return false;
        const real = ir.taint.sources.filter(s => s.type !== 'interprocedural_param' && s.line >= method.start_line && s.line <= method.end_line);
        if (real.length === 0)
            return false;
        for (const src of real) {
            if (lang === 'java') {
                if (!this.javaSourceOnlySteersBranches(lines, method, src))
                    return false;
            }
            else if (!this.jsTsSourceOnlySteersBranches(lines, method, src)) {
                return false;
            }
        }
        return true;
    }
    /**
     * True when the DFG proves no source value inside a Java `method` reaches
     * any of its `return` statements, so its return is not a source for
     * cross-file chaining (#915).
     *
     * OWASP helpers read the request value back out of a local map
     * (`c = (String) map.get("key")`, a `plugin_param` source) and then return
     * something else: the literal entry (`bar = (String) map.get("keyA")`) or an
     * unrelated value (`bar = thing.doSomething("barbarians_at_the_gate")`).
     *
     * Conservative: every source must name its local, and every `return` must
     * be a string literal or a plain local whose reaching def the DFG knows.
     * The walk follows every def-use chain, with no stop at cross-file calls.
     *
     * A missing chain alone is not proof: the Java DFG has no chain through a
     * container or an object (`sb.append(c)`, `arr[0] = c`, `l.add(c)`,
     * `h.v = c`). So every use of a source-carrying def must be accounted for:
     * a plain local assignment whose def the DFG chains, a branch condition, or
     * a `return`. Any other use, and any lambda or anonymous class body in the
     * method (its `return`s are not the method's), keeps the return a source.
     * A `return` split over lines does not match the one-line pattern, so it
     * keeps the return a source too.
     */
    javaSourcesMissReturn(file, ir, method) {
        if (ir.meta.language !== 'java')
            return false;
        const lines = this.sourceLines?.get(file);
        const chains = ir.dfg.chains;
        if (!lines || !chains || chains.length === 0)
            return false;
        const real = ir.taint.sources.filter(s => s.type !== 'interprocedural_param' && s.line >= method.start_line && s.line <= method.end_line);
        if (real.length === 0)
            return false;
        const seeds = new Set();
        for (const src of real) {
            if (!src.variable)
                return false;
            const defs = ir.dfg.defs.filter(d => d.variable === src.variable && d.line === src.line);
            if (defs.length === 0)
                return false;
            for (const d of defs)
                seeds.add(d.id);
        }
        const reached = this.allChainReachableDefs(ir, seeds);
        const stmt = (l) => {
            const raw = lines[l - 1] ?? '';
            const slash = raw.indexOf('//');
            const text = (slash >= 0 ? raw.slice(0, slash) : raw).trim();
            return text.startsWith('}') ? text.slice(1).trimStart() : text;
        };
        for (let l = method.start_line + 1; l <= method.end_line; l++) {
            const t = stmt(l);
            // String literals are blanked first, so `"->"` in a literal does not count.
            const code = CrossFileResolver.blankJavaLiterals(t);
            if (code.includes('->') || (/\bnew\s/.test(code) && /\)\s*\{$/.test(code)))
                return false;
        }
        const useLines = new Set();
        for (const u of ir.dfg.uses) {
            if (u.def_id !== null && reached.has(u.def_id) &&
                u.line >= method.start_line && u.line <= method.end_line)
                useLines.add(u.line);
        }
        // A statement may span lines (`String e =` / `new String(d.getBytes());`):
        // read the whole statement around a use.
        const ends = (t) => /[;{}]$/.test(t);
        for (const l of useLines) {
            let first = l;
            while (first > method.start_line + 1 && !ends(stmt(first - 1)))
                first--;
            let last = l;
            while (last < method.end_line && !ends(stmt(last)))
                last++;
            const parts = [];
            for (let k = first; k <= last; k++)
                parts.push(stmt(k));
            const text = CrossFileResolver.blankJavaLiterals(parts.join(' '));
            if (/^return\b/.test(text))
                continue;
            if (/\.(?:append|insert|add\w*|put\w*|set\w*|push|offer\w*|write|print\w*)\s*\(/.test(text))
                return false;
            // The source handed to another object's method (`ref.getAndSet(c)`,
            // `map.replace(k, c)`) may be stored there, whatever the method's name.
            const names = new Set();
            for (const u of ir.dfg.uses) {
                if (u.def_id !== null && reached.has(u.def_id) && u.line >= first && u.line <= last)
                    names.add(u.variable);
            }
            if (CrossFileResolver.passesToForeignCall(text, names))
                return false;
            const eq = text.search(/(?<![=!<>])=(?!=)/);
            if (/^(?:else\s+)?(?:if|while)\s*\(/.test(text) && eq < 0)
                continue;
            // A chained assignment (`p = arr[0] = c`, `r = h.v = c`) also stores
            // into the inner target.
            if (eq > 0 && /(?<![=!<>])=(?!=)/.test(text.slice(eq + 1)))
                return false;
            // `[final] [Type] name = …;`: the last token before `=` names a local
            // (`arr[0]` and `h.v` do not).
            const lhs = eq > 0 && text.endsWith(';') ? text.slice(0, eq).trim().split(/\s/).pop() : undefined;
            if (!lhs || !/^[A-Za-z_$][\w$]*$/.test(lhs) || !ir.dfg.defs.some(d => d.line >= first && d.line <= last && d.variable === lhs && reached.has(d.id)))
                return false;
        }
        let returns = 0;
        for (let l = method.start_line; l <= method.end_line; l++) {
            const text = stmt(l);
            if (!/\breturn\b/.test(text))
                continue;
            const m = /^return\s(.*);$/.exec(text);
            if (!m)
                return false;
            returns++;
            const expr = m[1].trim();
            if (/^"(?:[^"\\]|\\.)*"$/.test(expr))
                continue;
            const id = /^([A-Za-z_$][\w$]*)$/.exec(expr)?.[1];
            if (!id || !this.noReachingDefIn(ir, l, id, reached))
                return false;
        }
        return returns > 0;
    }
    /**
     * Java string and char literals replaced by empty ones (`"a=b"` → `""`), in
     * one left-to-right pass so a quote inside the other kind (`'"'`) does not
     * open a literal.
     */
    static blankJavaLiterals(text) {
        return text.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, m => m[0] + m[0]);
    }
    /**
     * Static JDK and library methods known not to keep their arguments (#915),
     * as `Class.method` → the class's package. A static call outside this list
     * may store its argument in static state (`Other.remember(c)`), and an
     * upper-case receiver may be an instance constant (`STORE.remember(c)`).
     */
    static PURE_STATICS = new Map([
        ...['valueOf', 'format', 'join', 'copyValueOf'].map(m => [`String.${m}`, 'java.lang']),
        ...['Integer', 'Long', 'Short', 'Byte', 'Double', 'Float', 'Boolean'].flatMap(c => ['valueOf', 'toString', `parse${c === 'Integer' ? 'Int' : c}`].map(m => [`${c}.${m}`, 'java.lang'])),
        ['Objects.toString', 'java.util'],
        ['Arrays.copyOf', 'java.util'],
        ['Arrays.copyOfRange', 'java.util'],
        ['Arrays.toString', 'java.util'],
        ['URLDecoder.decode', 'java.net'],
        ['URLEncoder.encode', 'java.net'],
        ['Base64.encodeBase64', 'org.apache.commons.codec.binary'],
        ['Base64.decodeBase64', 'org.apache.commons.codec.binary'],
        ['StringEscapeUtils.escapeHtml', 'org.apache.commons.lang'],
        ['HtmlUtils.htmlEscape', 'org.springframework.web.util'],
    ]);
    /** True when `segments.callee(…)` names a method in `PURE_STATICS`. */
    static isPureStatic(segments, callee) {
        const cls = segments[segments.length - 1];
        const pkg = CrossFileResolver.PURE_STATICS.get(`${cls}.${callee}`);
        return pkg !== undefined && (segments.length === 1 || segments.slice(0, -1).join('.') === pkg);
    }
    /**
     * True when `text` (one Java statement, literals blanked) passes one of
     * `names` as an argument to a call that may keep it (#915). Accepted calls:
     * a method on one of `names` (`c.substring(1)`), and a constructor
     * (`new String(d)`) or a known pure static call (`String.valueOf(c)`,
     * `java.net.URLDecoder.decode(c, "UTF-8")`, see `PURE_STATICS`) whose other
     * arguments are not plain locals that could be written to. Any other call
     * that takes one of `names` (`ref.getAndSet(c)`, `map.replace(k, c)`,
     * `this.keep(c)`, `keep(c)`, `Other.remember(c)`, `STORE.remember(c)`)
     * counts.
     */
    static passesToForeignCall(text, names) {
        if (names.size === 0)
            return false;
        const isId = (ch) => ch !== undefined && /[\w$]/.test(ch);
        const mentions = (s) => {
            for (const m of s.matchAll(/[A-Za-z_$][\w$]*/g)) {
                if ((m.index === 0 || !/[\w$.]/.test(s[m.index - 1])) && names.has(m[0]))
                    return true;
            }
            return false;
        };
        // Index just past the identifier ending before `end` (whitespace skipped),
        // or -1 when there is none.
        const idBefore = (end) => {
            let e = end;
            while (e > 0 && /\s/.test(text[e - 1]))
                e--;
            let st = e;
            while (st > 0 && isId(text[st - 1]))
                st--;
            return st < e && /[A-Za-z_$]/.test(text[st]) ? [st, e] : [-1, -1];
        };
        for (let i = 0; i < text.length; i++) {
            if (text[i] !== '(')
                continue;
            let depth = 0;
            let close = -1;
            for (let k = i; k < text.length; k++) {
                if (text[k] === '(')
                    depth++;
                else if (text[k] === ')' && --depth === 0) {
                    close = k;
                    break;
                }
            }
            if (close < 0)
                return true;
            const inner = text.slice(i + 1, close);
            if (!mentions(inner))
                continue;
            // The callee name, skipping type arguments (`AtomicReference<String>(`).
            let end = i;
            while (end > 0 && /\s/.test(text[end - 1]))
                end--;
            if (text[end - 1] === '>') {
                let d = 0;
                let k = end - 1;
                for (; k >= 0; k--) {
                    if (text[k] === '>')
                        d++;
                    else if (text[k] === '<' && --d === 0)
                        break;
                }
                if (k < 0)
                    return true;
                end = k;
            }
            const [cs, ce] = idBefore(end);
            if (cs < 0)
                continue; // a cast or a grouping paren
            if (/^(?:if|while|for|switch|catch|synchronized|return)$/.test(text.slice(cs, ce)))
                continue;
            // The receiver chain before `.callee`, read backwards: names, calls, indexes.
            let p = cs;
            while (p > 0 && /\s/.test(text[p - 1]))
                p--;
            const segments = [];
            let plain = true;
            while (text[p - 1] === '.') {
                p--;
                while (p > 0 && /\s/.test(text[p - 1]))
                    p--;
                while (text[p - 1] === ')' || text[p - 1] === ']') {
                    plain = false;
                    const open = text[p - 1] === ')' ? '(' : '[';
                    const shut = text[p - 1];
                    let d = 0;
                    let k = p - 1;
                    for (; k >= 0; k--) {
                        if (text[k] === shut)
                            d++;
                        else if (text[k] === open && --d === 0)
                            break;
                    }
                    if (k < 0)
                        return true;
                    p = k;
                    while (p > 0 && /\s/.test(text[p - 1]))
                        p--;
                }
                const [ss, se] = idBefore(p);
                if (ss < 0)
                    return true;
                segments.unshift(text.slice(ss, se));
                p = ss;
                while (p > 0 && /\s/.test(text[p - 1]))
                    p--;
            }
            const head = text.slice(0, p);
            const isNew = head.endsWith('new') && !isId(head[head.length - 4]);
            if (!isNew && segments.length > 0 && names.has(segments[0]))
                continue; // a method on the value itself
            const isStatic = !isNew && plain && segments.length > 0 &&
                CrossFileResolver.isPureStatic(segments, text.slice(cs, ce));
            if (!isNew && !isStatic)
                return true;
            // A constructor or static call may still write into another argument
            // (`Collections.addAll(list, c)`): any other plain-local argument counts.
            let d = 0;
            let startArg = 0;
            const args = [];
            for (let k = 0; k <= inner.length; k++) {
                const ch = inner[k];
                if (k === inner.length || (ch === ',' && d === 0)) {
                    args.push(inner.slice(startArg, k).trim());
                    startArg = k + 1;
                }
                else if (ch === '(' || ch === '[' || ch === '{')
                    d++;
                else if (ch === ')' || ch === ']' || ch === '}')
                    d--;
            }
            if (args.some(a => /^[A-Za-z_$][\w$]*$/.test(a) && !names.has(a) &&
                !/^(?:null|true|false|this)$/.test(a) && !/^[A-Z][A-Z0-9_]*$/.test(a)))
                return true;
        }
        return false;
    }
    /**
     * `seeds` plus every def they reach over `dfg.chains` (#915). Unlike
     * `forwardReachableDefs`, it does not stop at cross-file calls, so a value
     * passed through a helper in another file (`bar = Util.trim(bar)`) still
     * counts as carrying the source.
     */
    allChainReachableDefs(ir, seeds) {
        const reached = new Set(seeds);
        const chains = ir.dfg.chains ?? [];
        const frontier = [...reached];
        while (frontier.length > 0) {
            const cur = frontier.pop();
            for (const ch of chains) {
                if (ch.from_def !== cur || reached.has(ch.to_def))
                    continue;
                reached.add(ch.to_def);
                frontier.push(ch.to_def);
            }
        }
        return reached;
    }
    /**
     * True when `varName` is used at `line` and none of its reaching defs there
     * is in `taintDefIds` (#915). Unlike `taintClobbered`, which reads the first
     * use only, this checks every reaching def: the Java DFG lists one use per
     * def that may reach it (`data = ""; if (…) data = source; sink(data)`).
     * False when the DFG has no reaching def for the use.
     */
    noReachingDefIn(ir, line, varName, taintDefIds) {
        if (!taintDefIds || taintDefIds.size === 0)
            return false;
        const uses = ir.dfg.uses.filter(u => u.line === line && u.variable === varName && u.def_id !== null);
        return uses.length > 0 && uses.every(u => !taintDefIds.has(u.def_id));
    }
    /** #914 — local assigned from a source, then only read in branch conditions. */
    javaSourceOnlySteersBranches(lines, method, src) {
        const v = src.variable;
        if (!v || !/^[A-Za-z_$][\w$]*$/.test(v))
            return false;
        const decl = new RegExp(`^\\s*(?:final\\s+)?[\\w<>\\[\\].]+\\s+${escapeRegExp(v)}\\s*=[^;]*;\\s*$`);
        if (!decl.test(stripJavaLiterals(lines[src.line - 1] ?? '')))
            return false;
        const mention = new RegExp(`(?<![\\w$.])${v.replace(/\$/g, '\\$')}(?![\\w$])`);
        for (let l = src.line + 1; l <= method.end_line; l++) {
            const text = withoutLeadingConditions(stripJavaLiterals(lines[l - 1] ?? ''));
            if (mention.test(text))
                return false;
        }
        return true;
    }
    /**
     * #1136 — JS/TS counterpart of #914: a read used only to steer a branch
     * (including inline `if (guard(read(...))) push(path)`) does not taint the
     * helper's return for cross-file chaining.
     */
    jsTsSourceOnlySteersBranches(lines, method, src) {
        const v = src.variable;
        if (v && /^[A-Za-z_$][\w$]*$/.test(v)) {
            const decl = new RegExp(`^\\s*(?:const|let|var)\\s+${v.replace(/\$/g, '\\$')}\\s*=`);
            if (decl.test(stripJavaLiterals(lines[src.line - 1] ?? ''))) {
                const mention = new RegExp(`(?<![\\w$.])${v.replace(/\$/g, '\\$')}(?![\\w$])`);
                for (let l = src.line + 1; l <= method.end_line; l++) {
                    const text = withoutLeadingConditions(stripJavaLiterals(lines[l - 1] ?? ''));
                    if (mention.test(text))
                        return false;
                }
                return true;
            }
        }
        const anchor = this.jsTsBranchOnlyAnchor(lines, src);
        if (!anchor)
            return false;
        for (let l = method.start_line; l <= method.end_line; l++) {
            const text = stripJavaLiterals(lines[l - 1] ?? '');
            if (!text.includes(anchor))
                continue;
            const outsideCond = withoutLeadingConditions(text);
            if (outsideCond.includes(anchor))
                return false;
        }
        return true;
    }
    /** Stable substring for an inline read (e.g. `readFileSync`) on the source line. */
    jsTsBranchOnlyAnchor(lines, src) {
        const line = stripJavaLiterals(lines[src.line - 1] ?? '');
        const readCall = line.match(/\b(readFileSync|readFile|readSync)\s*\(/);
        if (readCall)
            return readCall[1];
        if (src.location) {
            const m = src.location.match(/\b(readFileSync|readFile|readSync)\b/);
            if (m)
                return m[1];
        }
        return undefined;
    }
    findRealSourceLineInMethod(ir, method) {
        for (const src of ir.taint.sources) {
            if (src.type === 'interprocedural_param')
                continue;
            if (src.line >= method.start_line && src.line <= method.end_line) {
                return src.line;
            }
        }
        return undefined;
    }
    /**
     * Get taint info for a method
     */
    getMethodTaintInfo(methodFqn) {
        return this.methodTaintInfo.get(methodFqn);
    }
    /**
     * Get all resolved calls from a file
     */
    getResolvedCallsFromFile(filePath) {
        const ir = this.fileIRs.get(filePath);
        if (!ir)
            return [];
        const resolved = [];
        for (const call of ir.calls) {
            const r = this.resolveCall(call, filePath);
            if (r) {
                resolved.push(r);
            }
        }
        return resolved;
    }
    /**
     * Get statistics
     */
    getStats() {
        let totalCalls = 0;
        let crossFileCalls = 0;
        for (const [filePath, ir] of this.fileIRs) {
            totalCalls += ir.calls.length;
            for (const call of ir.calls) {
                const resolved = this.resolveCall(call, filePath);
                if (resolved && resolved.targetFile !== filePath) {
                    crossFileCalls++;
                }
            }
        }
        return {
            totalFiles: this.fileIRs.size,
            totalCalls,
            resolvedCalls: this.resolvedCalls.size,
            crossFileCalls,
            methodsWithTaintInfo: this.methodTaintInfo.size,
        };
    }
    /**
     * Clear all caches
     */
    clear() {
        this.fileIRs.clear();
        this.methodTaintInfo.clear();
        this.methodTaintInfoByFile.clear();
        this.fieldTaintInfo.clear();
        this.resolvedCalls.clear();
        this.jsDefaultExportNames.clear();
        this.pythonSinkReach.clear();
        this.pythonFilesByModuleName = undefined;
        this.clearReachabilityCaches();
    }
    clearReachabilityCaches() {
        this.crossFileCallLinesByFile.clear();
        this.taintReachableByFile.clear();
        this.constTablesByFile.clear();
        this.goFilesByDir = undefined;
        this.goStructs = undefined;
        this.goPackageVarsByDir.clear();
        this.unresolvedCalls.clear();
    }
    /** Expose field-taint summary (for tests + diagnostics). */
    getFieldTaintInfo(typeFqn, fieldName) {
        return this.fieldTaintInfo.get(`${typeFqn}.${fieldName}`);
    }
}
/** A Java line with comments and string / char literals blanked. */
function stripJavaLineComment(text) {
    const idx = text.indexOf('//');
    return idx >= 0 ? text.slice(0, idx) : text;
}
function stripJavaLiterals(text) {
    return text
        .replace(/"(?:[^"\\]|\\.)*"/g, '""')
        .replace(/'(?:[^'\\]|\\.)'/g, "''")
        .split('\n')
        .map(stripJavaLineComment)
        .join('\n');
}
/**
 * The line with the parenthesised condition of every `if` / `else if` /
 * `while` it opens removed, so what remains is what the line does with
 * data. An unbalanced condition (it wraps to the next line) is left in
 * place, which only makes the caller more conservative.
 */
function withoutLeadingConditions(text) {
    let out = text;
    for (;;) {
        const m = /\b(?:if|while)\s*\(/.exec(out);
        if (!m)
            return out;
        const open = m.index + m[0].length - 1;
        let depth = 0;
        let close = -1;
        for (let i = open; i < out.length; i++) {
            if (out[i] === '(')
                depth++;
            else if (out[i] === ')' && --depth === 0) {
                close = i;
                break;
            }
        }
        if (close < 0)
            return out;
        out = out.slice(0, m.index) + out.slice(close + 1);
    }
}
/**
 * Build a cross-file resolver from multiple IR results
 */
export function buildCrossFileResolver(files, symbolTable, typeHierarchy) {
    const table = symbolTable || new SymbolTable();
    const hierarchy = typeHierarchy || new TypeHierarchyResolver();
    const resolver = new CrossFileResolver(table, hierarchy);
    for (const { ir, path } of files) {
        resolver.addFile(path, ir);
    }
    return resolver;
}
/** java.lang classes callers name unqualified, plus anything qualified under java./javax. */
const JAVA_LANG_CLASSES = new Set([
    'System', 'Math', 'StrictMath', 'Integer', 'Long', 'Short', 'Byte', 'Double', 'Float',
    'Boolean', 'Character', 'String', 'StringBuilder', 'StringBuffer', 'Objects', 'Thread',
    'Runtime', 'Class', 'ClassLoader', 'Enum', 'Process', 'ProcessBuilder', 'Number',
]);
/** A resolved receiver type in the JDK (`java.lang.System`, `java.util.Properties`). */
function isJdkType(fqn, language) {
    return (language === undefined || language === 'java') && /^javax?\.[a-z]/.test(fqn);
}
function isJdkClassReceiver(receiver, language) {
    if (language !== undefined && language !== 'java')
        return false;
    if (/^javax?\.[a-z]/.test(receiver))
        return true;
    return JAVA_LANG_CLASSES.has(receiver);
}
// A JS literal: quoted string, a template literal without `${…}`, number, boolean, null, undefined.
const JS_LITERAL = '(?:\'(?:[^\'\\\\]|\\\\.)*\'|"(?:[^"\\\\]|\\\\.)*"|`[^`$\\\\]*`|-?\\d+(?:\\.\\d+)?|true|false|null|undefined)';
const LITERAL_RHS = new RegExp(`^(?:${JS_LITERAL}|[^?;]+\\?\\s*${JS_LITERAL}\\s*:\\s*${JS_LITERAL})$`);
/**
 * JS/TS: on the line of `variable`'s assignment, does a sanitizer of
 * `sinkType` recorded on that line (`path.basename(…)`) enclose every
 * mention of the `carried` names in the right-hand side? Then the assigned
 * value is the sanitizer's result, not the carried value.
 */
function sanitizedAssignment(ir, lineText, line, variable, carried, sinkType) {
    const sans = (ir.taint.sanitizers ?? []).filter(s => s.line === line && s.sanitizes.includes(sinkType));
    if (sans.length === 0)
        return false;
    const eq = new RegExp(`(?<![\\w$.])${escapeRegExp(variable)}\\s*(?::[^=]+)?=(?![=>])`).exec(lineText);
    if (!eq)
        return false;
    let rhs = lineText.slice(eq.index + eq[0].length);
    let masked = false;
    for (const san of sans) {
        const callee = san.method.replace(/\(\)$/, '');
        if (!/^[A-Za-z_$][\w$.]*$/.test(callee))
            continue;
        const re = new RegExp(`(?<![\\w$.])${escapeRegExp(callee)}\\s*\\(`, 'g');
        for (let m = re.exec(rhs); m; m = re.exec(rhs)) {
            const open = m.index + m[0].length - 1;
            let depth = 0;
            let close = -1;
            for (let i = open; i < rhs.length; i++) {
                if (rhs[i] === '(')
                    depth++;
                else if (rhs[i] === ')' && --depth === 0) {
                    close = i;
                    break;
                }
            }
            if (close < 0)
                break;
            rhs = rhs.slice(0, open + 1) + ' '.repeat(close - open - 1) + rhs.slice(close);
            masked = true;
        }
    }
    if (!masked)
        return false;
    return ![...carried].some(n => new RegExp(`(?<![\\w$.])${escapeRegExp(n)}(?![\\w$])`).test(rhs));
}
/**
 * True when the line assigns `variable` a literal-only value: a literal, or a
 * conditional whose two branches are literals (`x = cond ? 'a' : ''`).
 */
function literalOnlyAssignment(line, variable) {
    const m = new RegExp(`(?:^|[^\\w$.])${escapeRegExp(variable)}\\s*(?::[^=]+)?=(?!=)\\s*(.+?);?\\s*$`).exec(line);
    return m !== null && LITERAL_RHS.test(m[1].trim());
}
//# sourceMappingURL=cross-file.js.map