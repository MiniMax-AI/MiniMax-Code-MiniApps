/**
 * Taint source/sink matcher
 *
 * Matches method calls and annotations against taint configurations.
 */
import { runsArgvAsCommand } from './arg-executing-programs.js';
import { SHELL_OPTION_ON } from './js-spawn-argv.js';
import { jsHelperReturnsNoParam, jsHelperReturnsNumber } from './js-helper-return.js';
import { javaWikiTagInheritedContextReceiver } from './passes/language-sources-pass.js';
import { DOM_ASSIGNMENT_SINK_METHODS, isProvablyLiteralExpression } from './literal-expression.js';
import { getDefaultConfig } from './config-loader.js';
import { javaReplaceCrLfCoverage } from './java-crlf-strip.js';
import { jsChainTextAt, jsReplaceChainVerdict } from './js-crlf-strip.js';
import { HTML_CONTEXT_ENCODER_METHODS } from './constant-propagation/patterns.js';
import { jsHelperCallCleansHtml } from './js-html-escape-helper.js';
import { resolveIdentifierType, resolveCallReturnType, isBoundedClassType, } from './arg-type-resolver.js';
/**
 * Python tainted access patterns (regex-based).
 * Handles request.args['id'], request.GET['key'] etc. (subscript access — not call nodes).
 */
const PYTHON_TAINTED_PATTERNS = [
    { pattern: /\brequest\.args\b/, sourceType: 'http_param' },
    { pattern: /\brequest\.form\b/, sourceType: 'http_body' },
    { pattern: /\brequest\.json\b/, sourceType: 'http_body' },
    { pattern: /\brequest\.data\b/, sourceType: 'http_body' },
    { pattern: /\brequest\.files?\b/, sourceType: 'file_input' },
    { pattern: /\brequest\.headers?\b/, sourceType: 'http_header' },
    { pattern: /\brequest\.cookies\b/, sourceType: 'http_cookie' },
    { pattern: /\brequest\.GET\b/, sourceType: 'http_param' },
    { pattern: /\brequest\.POST\b/, sourceType: 'http_body' },
    { pattern: /\brequest\.META\b/, sourceType: 'http_header' },
    { pattern: /\brequest\.FILES\b/, sourceType: 'file_input' },
    { pattern: /\brequest\.query_params\b/, sourceType: 'http_param' },
    { pattern: /\brequest\.path_params\b/, sourceType: 'http_param' },
    // Sprint 72 (#183 residual): builtin `input()` is a stdin user-input
    // source. Already registered in configs/sources/python.json; add to the
    // regex registry so it's recognized in subscript/var contexts.
    { pattern: /\binput\s*\(/, sourceType: 'io_input' },
];
/**
 * Analyze code for taint sources, sinks, and sanitizers.
 *
 * When `code` is provided, each emitted TaintSource/TaintSink is annotated with
 * its trimmed source-line text in the `code` field. Consumers (LLM enrichment
 * pipelines, SARIF reporters) can then render the offending line without
 * re-reading the file.
 */
/**
 * cognium-dev #302 (from cognium-ai#330) — a zero-argument constructor is not
 * an injection point.
 *
 * The canonical Juliet/ASP.NET shape is three statements:
 *
 *   SqlCommand cmd = new SqlCommand();                 // (a) zero-arg ctor
 *   cmd.CommandText = "select … '" + data + "'";       // (b) taint enters obj
 *   object x = cmd.ExecuteScalar();                    // (c) INJECTION POINT
 *
 * `SqlCommand` and `CommandText` are both registered sinks, and the C#
 * extractor surfaces (a) as a constructor call and (b) as a synthetic call, so
 * one bug produced three `sql_injection` sinks at three lines. Two of them
 * cannot be triaged or patched: a zero-argument constructor cannot carry taint
 * through an argument at all, and the `CommandText` write is the waypoint that
 * loads the command object — #271's object-carried propagation already carries
 * that taint forward to (c).
 *
 * `new SqlCommand()` takes no argument, so it cannot carry taint through one;
 * it is a waypoint on the object-carried flow, not a sink. The duplicate
 * between the `CommandText` write and the later `Execute*` is removed at the
 * flow level in TaintPropagationPass, where it can be proven that the
 * execution is actually reported.
 */
function dropCSharpObjectCarriedWaypoints(sinks, calls) {
    // `line:method` of every zero-argument constructor call.
    const zeroArgCtors = new Set();
    for (const call of calls) {
        if (call.is_constructor && call.arguments.length === 0) {
            zeroArgCtors.add(`${call.location.line}:${call.method_name}`);
        }
    }
    return sinks.filter(sink => {
        if (sink.type !== 'sql_injection')
            return true;
        // (a) A zero-argument constructor has no argument to carry taint.
        if (sink.method && zeroArgCtors.has(`${sink.line}:${sink.method}`)) {
            return false;
        }
        return true;
    });
}
export function analyzeTaint(calls, types, config = getDefaultConfig(), typeHierarchy, language, code, imports) {
    const sourceLines = code !== undefined ? code.split('\n') : undefined;
    const sources = findSources(calls, types, config.sources, sourceLines, language, imports);
    let sinkPatterns = config.sinks.filter((p) => sinkPatternImportApplies(p, imports));
    sinkPatterns = expandPromisifyAliases(sinkPatterns, sourceLines, language);
    sinkPatterns = expandIndirectEvalAliases(sinkPatterns, sourceLines, language);
    const jsBindings = language === 'javascript' || language === 'typescript' ? jsModuleBindings(imports) : undefined;
    const sinks = findSinks(calls, sinkPatterns, typeHierarchy, language, sourceLines, types, jsBindings);
    const gatedSinks = language === 'csharp' ? dropCSharpObjectCarriedWaypoints(sinks, calls) : sinks;
    const sanitizers = findSanitizers(calls, types, config.sanitizers, sourceLines, language);
    return { sources, sinks: gatedSinks, sanitizers };
}
/**
 * Bound-parameter call on an import-gated SQL sink (see `findSinks`).
 */
function isBoundParameterCall(call, pattern, sourceLines) {
    if (!pattern.requires_import || pattern.type !== 'sql_injection')
        return false;
    const first = call.arguments[0]?.expression?.trim() ?? '';
    if (first.startsWith('[') || first.startsWith('{'))
        return true;
    const receiver = call.receiver;
    if (!receiver || !sourceLines || !/^[A-Za-z_$][\w$]*$/.test(receiver))
        return false;
    const assignedFromPrepare = new RegExp(`\\b${receiver.replace(/\$/g, '\\$')}\\s*(?::[^=]+)?=\\s*(?:await\\s+)?[\\w$.]+\\.prepare\\s*\\(`);
    return sourceLines.some((line) => assignedFromPrepare.test(line));
}
/**
 * `SinkPattern.requires_import`: the file imports one of the listed modules
 * (exact name, or a subpath of it). Patterns without the field always apply.
 */
export function sinkPatternImportApplies(pattern, imports) {
    return importsOneOf(pattern.requires_import, imports);
}
/**
 * The file imports one of `required` (exact name, or a subpath of it); true
 * when nothing is required. Shared by sink and source `requires_import`.
 */
function importsOneOf(required, imports) {
    if (!required || required.length === 0)
        return true;
    if (!imports || imports.length === 0)
        return false;
    return imports.some((imp) => {
        const from = imp.from_package;
        if (!from)
            return false;
        return required.some((m) => from === m || from.startsWith(m + '/'));
    });
}
function jsModuleBindings(imports) {
    if (!imports || imports.length === 0)
        return undefined;
    const namespaces = new Map();
    const named = new Map();
    for (const imp of imports) {
        if (!imp.from_package)
            continue;
        const module = imp.from_package.replace(/^node:/, '');
        const local = imp.alias ?? (imp.is_wildcard ? null : imp.imported_name);
        if (!local)
            continue;
        if (imp.is_wildcard || imp.imported_name === 'default')
            namespaces.set(local, module);
        else if (module === 'fs' && imp.imported_name === 'promises')
            namespaces.set(local, 'fs/promises');
        else
            named.set(local, { module, name: imp.imported_name });
    }
    return namespaces.size > 0 || named.size > 0 ? { namespaces, named } : undefined;
}
/**
 * A class-scoped sink whose `class` is a module path (`fs/promises`; a `/`
 * cannot appear in a class name) matches a call made through a binding of
 * that module: `m.readFile(p)` with
 * `m` bound to the module, `m.promises.readFile(p)` with `m` bound to `fs`
 * (or the conventional `fs.promises.readFile(p)`), and a bare `g(p)` where
 * `g` is the module's `readFile` export under any local name.
 */
function jsModuleBindingMatches(call, pattern, b) {
    const cls = pattern.class;
    // Module paths only: bare module names (`fs`, `child_process`) keep the
    // receiver-name matching they have always had.
    if (!cls || !cls.includes('/'))
        return false;
    const receiver = call.receiver?.trim();
    if (!receiver) {
        const imported = b.named.get(call.method_name);
        return !!imported && imported.module === cls && imported.name === pattern.method;
    }
    if (call.method_name !== pattern.method)
        return false;
    if (b.namespaces.get(receiver) === cls)
        return true;
    const viaPromises = /^([A-Za-z_$][\w$]*)\s*\.\s*promises$/.exec(receiver);
    return !!viaPromises && cls === 'fs/promises' &&
        (viaPromises[1] === 'fs' || b.namespaces.get(viaPromises[1]) === 'fs');
}
/**
 * Language scoping for a sink pattern: `languages` is an allowlist,
 * `exclude_languages` a denylist applied on top. Used by every site that
 * pre-filters patterns for the file under analysis, so the two fields cannot
 * drift apart. When `language` is undefined (language-agnostic call path) the
 * pattern always applies — matching the pre-existing `languages` behaviour.
 */
function sinkPatternAppliesTo(pattern, language) {
    if (language === undefined)
        return true;
    if (pattern.languages && pattern.languages.length > 0 && !pattern.languages.includes(language)) {
        return false;
    }
    if (pattern.exclude_languages && pattern.exclude_languages.includes(language)) {
        return false;
    }
    return true;
}
/**
 * cognium-dev #187 Sprint 54 — JS/TS only: detect `util.promisify(<sink>)`
 * aliases and synthesize sink patterns for the resulting alias name.
 *
 * `const execAsync = util.promisify(exec)` wraps a callback-style sink into
 * a Promise-returning function with the same dangerous-argument shape. The
 * wrapped name is a pure alias for sink-matching purposes — tainted args
 * still reach the underlying exec/execFile/spawn binding at runtime.
 *
 * Strategy: for each `(?:const|let|var)\s+<name>\s*=\s*(?:util\.)?promisify\(<inner>)`
 * line, synthesize a classless sink pattern with `method: <name>` mirroring
 * the inner sink's type/cwe/severity/arg_positions. Matching is regex-fast
 * and downstream filters (sanitizer recognition, FP gates) work unchanged.
 */
function expandPromisifyAliases(patterns, sourceLines, language) {
    if (!sourceLines || sourceLines.length === 0)
        return patterns;
    if (language !== 'javascript' && language !== 'typescript')
        return patterns;
    const PROMISIFY_RE = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:util\s*\.\s*)?promisify\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/;
    // Build inner-method → representative pattern (prefer classless variants
    // since the promisified alias loses any class context).
    const innerToPattern = new Map();
    for (const p of patterns) {
        if (!sinkPatternAppliesTo(p, language))
            continue;
        if (p.class !== undefined)
            continue;
        if (!innerToPattern.has(p.method))
            innerToPattern.set(p.method, p);
    }
    for (const p of patterns) {
        if (!sinkPatternAppliesTo(p, language))
            continue;
        if (innerToPattern.has(p.method))
            continue;
        innerToPattern.set(p.method, p);
    }
    const aliasPatterns = [];
    const seenAliases = new Set();
    for (const line of sourceLines) {
        const m = PROMISIFY_RE.exec(line);
        if (!m)
            continue;
        const aliasName = m[1];
        const innerName = m[2];
        if (!aliasName || !innerName)
            continue;
        if (seenAliases.has(aliasName))
            continue;
        const template = innerToPattern.get(innerName);
        if (!template)
            continue;
        seenAliases.add(aliasName);
        aliasPatterns.push({
            method: aliasName,
            type: template.type,
            cwe: template.cwe,
            severity: template.severity,
            arg_positions: template.arg_positions,
            languages: [language],
            note: `util.promisify alias of ${innerName} — cognium-dev #187`,
        });
    }
    return aliasPatterns.length === 0 ? patterns : patterns.concat(aliasPatterns);
}
/**
 * Sprint 58 — #188 (final): detect `const f = eval` / `let F = Function`
 * direct-reference aliases of JS dynamic-execution globals and synthesize
 * code_injection sink patterns for the alias name.
 *
 * The mechanism mirrors `expandPromisifyAliases` (Sprint 54 #187): a per-
 * source-line regex picks up `(?:const|let|var) <name> = (eval|Function)`
 * without a following `(` — distinguishing an alias assignment from a
 * direct call — and copies the canonical eval / Function sink template
 * to a new pattern with `method: <name>`. Standard `findSinks` matching
 * then handles the alias call site (`f(taint)`) unchanged.
 *
 * Limitations (documented in `js-indirect-eval-fn.test.ts`):
 * - Transitive aliases (`const g = eval; const f = g`) require DFG-based
 *   alias propagation, not the single-line regex used here. Deferred.
 * - Property aliases (`const m = obj.method`) covered by other matchers.
 */
function expandIndirectEvalAliases(patterns, sourceLines, language) {
    if (!sourceLines || sourceLines.length === 0)
        return patterns;
    if (language !== 'javascript' && language !== 'typescript')
        return patterns;
    // `(?!\s*\()` ensures we don't match `const x = eval(arg)` (a direct call,
    // already covered by the eval sink itself). TypeScript type-annotation
    // form `const f: any = eval` is handled by the optional `(?::[^=]+)?`
    // group between the name and `=`.
    const INDIRECT_EVAL_RE = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(eval|Function)\b(?!\s*\()/;
    // Build inner-name → canonical sink template lookup (prefer classless;
    // both `eval` and `Function` are registered classless in nodejs.json).
    const innerToPattern = new Map();
    for (const p of patterns) {
        if (!sinkPatternAppliesTo(p, language))
            continue;
        if (p.class !== undefined)
            continue;
        if (p.method !== 'eval' && p.method !== 'Function')
            continue;
        if (!innerToPattern.has(p.method))
            innerToPattern.set(p.method, p);
    }
    if (innerToPattern.size === 0)
        return patterns;
    const aliasPatterns = [];
    const seenAliases = new Set();
    for (const line of sourceLines) {
        const m = INDIRECT_EVAL_RE.exec(line);
        if (!m)
            continue;
        const aliasName = m[1];
        const innerName = m[2];
        if (!aliasName || !innerName)
            continue;
        if (seenAliases.has(aliasName))
            continue;
        const template = innerToPattern.get(innerName);
        if (!template)
            continue;
        seenAliases.add(aliasName);
        aliasPatterns.push({
            method: aliasName,
            type: template.type,
            cwe: template.cwe,
            severity: template.severity,
            arg_positions: template.arg_positions,
            languages: [language],
            note: `indirect ${innerName} alias — cognium-dev #188`,
        });
    }
    return aliasPatterns.length === 0 ? patterns : patterns.concat(aliasPatterns);
}
/**
 * Attach trimmed source-line text to each TaintSource / TaintSink at its
 * recorded line. Idempotent — only fills `code` when missing. Used by passes
 * that emit sources/sinks outside of `analyzeTaint()` (e.g. LanguageSourcesPass).
 */
export function attachSourceLineCode(sources, sinks, code) {
    const lines = code.split('\n');
    for (const s of sources) {
        if (s.code === undefined) {
            s.code = lines[s.line - 1]?.trim();
        }
    }
    for (const s of sinks) {
        if (s.code === undefined) {
            s.code = lines[s.line - 1]?.trim();
        }
    }
}
/**
 * Find taint sources in method calls and annotated parameters.
 */
function findSources(calls, types, patterns, sourceLines, language, imports) {
    const sources = [];
    // #254 T2#7: pre-filter patterns by language once at function entry.
    // Previously the same 4-clause `pattern.languages && … !includes(language)`
    // check ran inside all 3 pattern iteration loops below (call-based,
    // annotation-based param, method-level annotation). The check honours
    // language restrictions declared by patterns — e.g. Rust Axum's `Path<T>`
    // extractor must not match Python `pathlib.Path(raw)`; TypeGraphQL's
    // JS/TS `@Query` must not fire on Spring Data Java `@Query`. Filtering
    // once and reusing the filtered set keeps the same semantics with fewer
    // per-iteration comparisons.
    const patternsForLanguage = (language === undefined
        ? patterns
        : patterns.filter((p) => !p.languages || p.languages.length === 0 || p.languages.includes(language))).filter((p) => importsOneOf(p.requires_import, imports));
    // Check method calls
    for (const call of calls) {
        // cognium-dev#985 — the source twin of #997/#1061: `this.memoryCache.get(k)`
        // with `memoryCache = new Map()` matched the JS/TS `cache.get` db_input
        // source through the receiver-name heuristic, then paired with an unrelated
        // `.get()` SQL sink on the next line. A receiver this file declares as a
        // Map/WeakMap is an in-memory lookup, not a cache or database read. An
        // untyped or injected receiver (`this.redisCache = c`) keeps the source.
        const inMemoryMapGet = call.method_name === 'get' &&
            (language === 'javascript' || language === 'typescript') &&
            isInMemoryMapGetReceiver(call.receiver, sourceLines);
        for (const pattern of patternsForLanguage) {
            if (inMemoryMapGet && pattern.type === 'db_input')
                continue;
            if (matchesSourcePattern(call, pattern, language, types, imports)) {
                sources.push({
                    type: pattern.type,
                    location: formatCallLocation(call),
                    severity: pattern.severity,
                    line: call.location.line,
                    confidence: 1.0,
                    in_method: call.in_method ?? undefined,
                });
            }
        }
    }
    // Check annotated parameters
    for (const type of types) {
        for (const method of type.methods) {
            for (const param of method.parameters) {
                for (const pattern of patternsForLanguage) {
                    if (pattern.annotation && pattern.param_tainted) {
                        if (matchesAnnotation(param.annotations, pattern.annotation)) {
                            // Use parameter line if available, fallback to method start line
                            const paramLine = param.line ?? method.start_line;
                            sources.push({
                                type: pattern.type,
                                location: `@${pattern.annotation} ${param.name} in ${method.name}`,
                                severity: pattern.severity,
                                line: paramLine,
                                confidence: 1.0,
                                in_method: method.name,
                            });
                        }
                    }
                }
            }
        }
    }
    // Check methods/constructors with a method-level annotation that taints ALL params.
    // E.g. Jenkins @DataBoundConstructor: every constructor parameter is user-controlled
    // because Jenkins wires them from form/JSON binding at construction time.
    for (const type of types) {
        for (const method of type.methods) {
            for (const pattern of patternsForLanguage) {
                if (!pattern.method_annotation)
                    continue;
                if (!matchesAnnotation(method.annotations, pattern.method_annotation))
                    continue;
                for (const param of method.parameters) {
                    const paramLine = param.line ?? method.start_line;
                    sources.push({
                        type: pattern.type,
                        location: `@${pattern.method_annotation} ${param.name} in ${method.name}`,
                        severity: pattern.severity,
                        line: paramLine,
                        confidence: 1.0,
                        in_method: method.name,
                    });
                }
            }
        }
    }
    // Rust web framework extractors: Axum/Actix/Rocket parameter types that carry HTTP input.
    // The parameter type after Tree-sitter extraction may be the bare name
    // (`Path<String>`) or the qualified name (`web::Path<String>` for actix,
    // `axum::extract::Path<T>` for axum). cognium-dev #71.
    //
    // Source-type assignment is sink-coverage aware (see findings.ts
    // canSourceReachSink): `http_body` does not cover `path_traversal`/`ssrf`,
    // so `Form`/`Query`/`Path` extractors are modelled as `http_param` (which
    // covers the full sink set the issue lists). `Json`/`Multipart`/`Body`/
    // `Bytes` remain `http_body` — they're typically deserialized payloads.
    //
    // MUST stay language-scoped (cognium-ai#264 "Defect A"). The regex matches
    // the *bare* extractor name via `(?:<|$)`, so without the `language === 'rust'`
    // guard every Java `java.nio.file.Path outDir` ctor param — plus bare Java
    // types named `Form`/`Query`/`Json`/`Body` — is mis-emitted as `http_param`,
    // which downstream promotes to an uncapped trust boundary and floods
    // `path_traversal` C+H. #254 already language-filtered the *config-pattern*
    // form of this Axum-`Path` vs `pathlib.Path` collision; this hardcoded
    // extractor loop needs the equivalent guard.
    const RUST_EXTRACTOR_KIND = /(?:^|::)(Json|Form|Query|Path|Extension|Multipart|Body|Bytes)(?:<|$)/;
    if (language === 'rust') {
        for (const type of types) {
            for (const method of type.methods) {
                for (const param of method.parameters) {
                    if (!param.type)
                        continue;
                    const kindMatch = RUST_EXTRACTOR_KIND.exec(param.type);
                    if (!kindMatch)
                        continue;
                    const kind = kindMatch[1];
                    // `Extension<T>` carries shared app state, not HTTP input — skip.
                    if (kind === 'Extension')
                        continue;
                    const sourceType = (kind === 'Form' || kind === 'Query' || kind === 'Path') ? 'http_param' : 'http_body';
                    const paramLine = param.line ?? method.start_line;
                    const alreadyExists = sources.some(s => s.line === paramLine && s.variable === param.name);
                    if (alreadyExists)
                        continue;
                    sources.push({
                        type: sourceType,
                        location: `${param.type} ${param.name} in ${method.name}`,
                        severity: 'high',
                        line: paramLine,
                        confidence: 1.0,
                        variable: param.name,
                        in_method: method.name,
                    });
                }
            }
        }
    }
    // Inter-procedural: treat certain method parameters as potential taint sources
    // This handles cases where tainted data flows from another class/method.
    //
    // NB (#128): the `interprocedural_param` emission is intentionally
    // *not* gated here — downstream passes (constant propagation,
    // constructor-field tracking in `language-sources-pass.ts`) need the
    // raw seed sources to correctly track taint through DTO chains
    // (`new User(input)` → `user.getName()` → SQL sink). The
    // entry-point classification gate lives at the flow-construction
    // boundary in `interprocedural-pass.ts` instead, where it can drop
    // speculative flows without breaking the propagator's seed set.
    for (const type of types) {
        for (const method of type.methods) {
            // Skip private methods (can only be called from within the class)
            if (method.modifiers.includes('private'))
                continue;
            // Skip standard methods that are unlikely to receive tainted data
            const skipMethods = ['toString', 'hashCode', 'equals', 'compareTo'];
            if (skipMethods.includes(method.name))
                continue;
            for (const param of method.parameters) {
                // Check if parameter type could carry tainted data
                // For typed languages (Java), check the type
                // For untyped languages (JavaScript), treat all params as potentially tainted
                //
                // C# ASP.NET model binding: a `[FromBody]`/`[FromQuery]`/`[FromRoute]`/
                // `[FromForm]`/`[FromHeader]` parameter is attacker-controlled even when
                // its type is a custom DTO (not a primitive) — the whole object and its
                // properties come from the request. Seed those regardless of type; the
                // tainted-var scan bridges `d` and its member accesses (`d.Name`) to
                // sinks. (cognium-dev#273 DTO-property propagation.)
                const hasCSharpBindingAttr = language === 'csharp' &&
                    param.annotations.some((a) => CSHARP_BINDING_ATTRS.has(a));
                // A destructuring pattern binds values. `{ id }: { id: string }` is
                // the same parameter as JavaScript `{ id }`; the object type on the
                // pattern must not drop the seed. (cognium-dev#664)
                const isDestructureBinding = param.name.startsWith('{') || param.name.startsWith('[');
                const isTaintable = hasCSharpBindingAttr
                    ? true
                    : isDestructureBinding
                        ? true
                        : param.type
                            ? isInterproceduralTaintableType(param.type, language)
                            : true; // JavaScript/Python - no type means any value
                if (isTaintable) {
                    // Use parameter line if available, fallback to method start line
                    const paramLine = param.line ?? method.start_line;
                    sources.push({
                        type: 'interprocedural_param',
                        location: `${param.type || 'any'} ${param.name} in ${method.name}`,
                        severity: 'medium',
                        line: paramLine,
                        confidence: param.type ? 0.7 : 0.5, // Lower confidence for untyped params
                        in_method: method.name,
                        // cognium-dev #220 — expose the parameter name to variable-scan flow
                        // detection so uses of the param (including through concat-derived
                        // aliases via `buildJavaTaintedVars`) can be bridged to sinks.
                        //
                        // Java-only: the Python/Rust alias-expansion branches in
                        // taint-propagation-pass.ts use the earliest sourcesWithVar entry
                        // as the anchor for synthetic derived sources. Adding
                        // interprocedural_param to sourcesWithVar in those languages
                        // would cause the anchor to become the low-confidence
                        // interprocedural_param at the method decl line instead of the
                        // real HTTP source, breaking downstream sink-type filters
                        // (regressed #78, #92.1, #105 FP-31, #215 recall).
                        ...(language === 'java' || language === 'csharp' ? { variable: param.name } : {}),
                    });
                }
            }
        }
    }
    // JavaScript/Node.js: Detect Express request property access patterns as sources
    // This handles patterns like db.query("SELECT * FROM users WHERE id = " + req.params.id)
    // Get property-based source patterns
    const propertyPatterns = patterns.filter(p => p.property && p.object && p.property_tainted);
    const hasPropertyPatterns = propertyPatterns.length > 0;
    const jsCode = (language === 'javascript' || language === 'typescript') && sourceLines ? sourceLines.join('\n') : undefined;
    const noParamHelper = new Map();
    for (const call of calls) {
        // #992: a request value passed to a same-file helper that returns none of
        // its parameters (`pick(req.query.x)` → `return ['safe', x][0]`) is not a
        // source at this call.
        if (jsCode !== undefined && !call.receiver) {
            let drop = noParamHelper.get(call.method_name);
            if (drop === undefined)
                noParamHelper.set(call.method_name, drop = jsHelperReturnsNoParam(jsCode, call.method_name));
            if (drop)
                continue;
        }
        for (const arg of call.arguments) {
            if (arg.expression) {
                const taintCheck = isJavaScriptTaintedArgument(arg.expression, hasPropertyPatterns ? patterns : undefined);
                if (taintCheck.isTainted && taintCheck.sourceType) {
                    const location = `${arg.expression} in ${call.in_method || 'anonymous'}`;
                    // cognium-dev #900 S2 — multiple `req.query.*` / `req.params.*` on one
                    // line must each register (dedup was line+type only, dropping the 2nd arg).
                    const alreadyExists = sources.some(s => s.line === call.location.line && s.type === taintCheck.sourceType && s.location === location);
                    if (!alreadyExists) {
                        sources.push({
                            type: taintCheck.sourceType,
                            location,
                            severity: 'high',
                            line: call.location.line,
                            confidence: 1.0,
                            in_method: call.in_method ?? undefined,
                        });
                    }
                }
            }
        }
    }
    // Python/Flask/Django: Detect request property access patterns as sources.
    // Handles subscript access like request.args['id'] which is NOT a call node —
    // instead it appears as an argument expression inside the actual sink call.
    for (const call of calls) {
        for (const arg of call.arguments) {
            if (!arg.expression)
                continue;
            for (const { pattern, sourceType } of PYTHON_TAINTED_PATTERNS) {
                if (pattern.test(arg.expression)) {
                    const alreadyExists = sources.some(s => s.line === call.location.line && s.type === sourceType);
                    if (!alreadyExists) {
                        sources.push({
                            type: sourceType,
                            location: `${arg.expression} in ${call.in_method || 'anonymous'}`,
                            severity: 'high',
                            line: call.location.line,
                            confidence: 1.0,
                            in_method: call.in_method ?? undefined,
                        });
                    }
                    break;
                }
            }
        }
    }
    // Deduplicate sources by line+type, keeping highest confidence.
    //
    // cognium-dev #308: `interprocedural_param` sources are keyed by parameter
    // as well. Every parameter of a method shares the signature line, so the
    // line+type key collapsed `(string input, string tableName)` to a single
    // source and the second parameter's taint only survived through the
    // same-line co-tainting in `findInitialTaint` — which is exactly the
    // over-approximation that also tainted `SqlConnection conn`. Keeping one
    // source per named parameter lets the propagator seed each taintable
    // parameter precisely. Flows are still deduplicated on
    // (source_line, sink_line, sink_type), so reported counts do not change.
    const sourceMap = new Map();
    for (const source of sources) {
        const key = source.type === 'interprocedural_param' && source.variable
            ? `${source.line}:${source.type}:${source.variable}`
            : `${source.line}:${source.type}:${source.location}`;
        const existing = sourceMap.get(key);
        if (!existing || source.confidence > existing.confidence) {
            sourceMap.set(key, source);
        }
    }
    const result = Array.from(sourceMap.values());
    if (sourceLines) {
        for (const s of result) {
            s.code = sourceLines[s.line - 1]?.trim();
        }
    }
    // Rust: method-call sources (e.g. `req.match_info()`, `req.uri()`) land on
    // the source-line without a `variable` field — `detectExpressionScanFlows`
    // (taint-propagation-pass.ts) needs the variable name to scan downstream
    // sink-line arguments. Recover it from the surrounding `let <var> = ...`
    // binding, which is the idiomatic shape in actix/axum/rocket handlers.
    // cognium-dev #71.
    if (language === 'rust' && sourceLines) {
        const LET_BINDING = /^\s*let\s+(?:mut\s+)?([A-Za-z_]\w*)\s*(?::\s*[^=]+)?=/;
        for (const s of result) {
            if (s.variable && s.variable.length > 0)
                continue;
            const lineText = sourceLines[s.line - 1] ?? '';
            const m = LET_BINDING.exec(lineText);
            if (m)
                s.variable = m[1];
        }
    }
    // Java: YAML/call-pattern source emission (above) records the call site but
    // not the binding identifier. Variable-scoped sanitizer detectors
    // (`isReassignedToLiteralBetween`, allowlist-bounded variable checks,
    // expression-scan sourcesWithVar gate) all short-circuit when
    // `source.variable` is undefined. Recover the LHS from the source line so
    // they keep working for Java tainted-variable patterns. cognium-dev #101.
    //
    // Covers:
    //   `String x = req.getParameter(...)`         → x
    //   `int id = Integer.parseInt(req.getParameter("id"))` → id  (parseInt
    //                                                              sanitizer
    //                                                              clears
    //                                                              downstream)
    //   `final List<String> xs = req.getParameter(...)` → xs
    //   `x = req.getParameter(...)`                → x  (no type)
    //
    // SKIPPED — RHS is `new <Ctor>(...)`: when a source call is nested inside a
    // constructor, the LHS holds the constructor's result, not the source's
    // tainted value. Example (Zip-Slip, cognium-dev #52):
    //   `File outFile = new File(destDir, entry.getName());`
    // Here `outFile` is a File handle, not the tainted entry name; binding
    // `entry.getName()` to `outFile` would break the same-line source→sink
    // flow detection that #52 depends on. The regex rejects `= new ` via the
    // `(?!new\b)` lookahead after the `=`.
    //
    // Conservative: when no clear LHS, leave variable undefined (no regression
    // vs. today's behaviour). `==` is excluded via `(?!=)`.
    if (language === 'java' && sourceLines) {
        // `(?!=)` rejects `==` so the LHS regex doesn't fire on equality
        // comparisons.
        const JAVA_ASSIGN_LHS = /^\s*(?:(?:final|public|private|protected|static|synchronized|volatile|transient)\s+)*(?:[A-Za-z_][\w.]*(?:\s*<[^=]*>)?(?:\s*\[\s*\])*\s+)?([A-Za-z_]\w*)\s*=(?!=)/;
        for (const s of result) {
            if (s.variable && s.variable.length > 0)
                continue;
            const lineText = sourceLines[s.line - 1] ?? '';
            const m = JAVA_ASSIGN_LHS.exec(lineText);
            if (!m)
                continue;
            // RHS guard — refuse to bind when the source is nested inside a
            // constructor call. Done in JS (not via regex lookahead) because the
            // post-`=` `\s*` would backtrack to zero and defeat the lookahead.
            const rhs = lineText.slice(m[0].length).trimStart();
            if (/^new\b/.test(rhs))
                continue;
            s.variable = m[1];
        }
    }
    // Go: method-call sources (`r.URL.Query().Get("h")`,
    // `r.Header.Get("X-Forwarded-For")`) land on the source line without a
    // `variable` field, so `detectExpressionScanFlows` cannot match the
    // bound identifier in downstream concatenated sink arguments
    // (`exec.Command("sh", "-c", "ping " + host)`). Recover the LHS from
    // the surrounding Go assignment shape. cognium-dev #53.
    //
    // Covers:
    //   `host := r.URL.Query().Get("h")`         → host  (short-var)
    //   `var host = r.URL.Query().Get("h")`      → host  (typed declaration)
    //   `var host string = r.URL.Query().Get("h")` → host (with explicit type)
    //   `host = r.URL.Query().Get("h")`          → host  (reassignment)
    //   `host, ok := r.URL.Query()["h"]`         → host  (first ident of multi-LHS)
    //
    // `(?!=)` rejects `==` so the regex doesn't fire on equality. A leading
    // tuple `name, ok := ...` keeps only the first identifier because that
    // is the value-binding; the rest are status / error idiomatic Go.
    if (language === 'go' && sourceLines) {
        const GO_ASSIGN_LHS = /^\s*(?:var\s+)?([A-Za-z_]\w*)(?:\s*,\s*[A-Za-z_]\w*)*\s*(?::\s*[A-Za-z_][\w.]*\s*)?(?::?=)(?!=)/;
        for (const s of result) {
            if (s.variable && s.variable.length > 0)
                continue;
            const lineText = sourceLines[s.line - 1] ?? '';
            const m = GO_ASSIGN_LHS.exec(lineText);
            if (m)
                s.variable = m[1];
        }
    }
    return result;
}
/** ASP.NET model-binding attributes — a so-annotated parameter is request-controlled. */
const CSHARP_BINDING_ATTRS = new Set([
    'FromBody', 'FromQuery', 'FromRoute', 'FromForm', 'FromHeader',
]);
/**
 * Check if a parameter type could carry tainted data in inter-procedural analysis.
 * These are types commonly used to pass user-controlled data between methods.
 */
function isInterproceduralTaintableType(typeName, language) {
    // Normalize type name (remove generics)
    const baseType = typeName.split('<')[0].trim();
    // Types that are already handled by regular taint source patterns
    // These have specific methods that are taint sources (getParameter, getCookies, etc.)
    // and should NOT be treated as interprocedural sources
    const excludedTypes = [
        // Servlet framework - taint comes from specific methods, not the parameter itself
        'HttpServletRequest', 'HttpServletResponse',
        'ServletRequest', 'ServletResponse',
        'HttpSession', 'ServletContext',
        // Spring framework
        'Model', 'ModelMap', 'ModelAndView',
        'WebRequest', 'NativeWebRequest',
        // Other framework types
        'FilterChain', 'RequestDispatcher',
    ];
    if (excludedTypes.includes(baseType)) {
        return false;
    }
    // Types that could carry tainted user data
    const taintableTypes = [
        // Most generic
        'Object',
        // Java Strings
        'String', 'CharSequence', 'StringBuilder', 'StringBuffer',
        // Java Collections
        'Collection', 'List', 'Set', 'Map', 'Queue', 'Deque',
        'ArrayList', 'LinkedList', 'HashSet', 'TreeSet', 'HashMap', 'TreeMap',
        'LinkedHashMap', 'LinkedHashSet', 'Vector', 'Stack',
        'ConcurrentHashMap', 'CopyOnWriteArrayList',
        // Arrays (handled by suffix check below)
        // Streams
        'Stream', 'Optional',
        // Iterators
        'Iterator', 'Iterable',
        // Rust types
        '&str', 'str', '&String', '&mut str', '&mut String',
        'Vec', '&Vec', '&[u8]', '&[String]',
        'Option', 'Result',
    ];
    if (taintableTypes.includes(baseType)) {
        return true;
    }
    // C# types (Phase-0 spike) — scoped to C# so the lowercase `string`/`object`
    // aliases do NOT leak into Go (which also uses lowercase `string` and whose
    // bare params must stay non-taintable-by-default — the #267 moat).
    if (language === 'csharp') {
        const csharpTaintable = [
            'string', 'object', 'IEnumerable', 'ICollection', 'IList',
            'List', 'Hashtable', 'ArrayList',
            'Dictionary', 'IDictionary', 'IReadOnlyList', 'IReadOnlyCollection',
            // Byte/stream payloads carry deserialization / upload input.
            'Stream', 'byte[]', 'Byte[]', 'MemoryStream',
        ];
        // C# types are often fully qualified (`System.IO.Stream`); match the leaf.
        const leaf = baseType.split('.').pop() ?? baseType;
        if (csharpTaintable.includes(baseType) || csharpTaintable.includes(leaf))
            return true;
    }
    // Rust: handler DTO parameters (`WebhookEvent`, `&Request`) must seed like `String`
    // so actix/rocket route handlers keep flows past the #292 gate (cognium-dev #818).
    if (language === 'rust') {
        const trimmed = typeName.trim();
        const unref = trimmed.replace(/^&mut\s+/, '').replace(/^&\s*/, '');
        const rustBase = unref.split('<')[0].trim();
        const rustScalars = [
            'String', 'str', 'bool', 'char',
            'i8', 'i16', 'i32', 'i64', 'i128', 'isize',
            'u8', 'u16', 'u32', 'u64', 'u128', 'usize',
            'f32', 'f64',
        ];
        if (rustScalars.includes(rustBase))
            return true;
        if (rustBase === '()' || rustBase === '!')
            return false;
        if (unref.startsWith('Vec<') || unref.startsWith('Option<') || unref.startsWith('Result<')) {
            return true;
        }
        if (/^[A-Z][A-Za-z0-9_]*$/.test(rustBase))
            return true;
    }
    // JavaScript / TypeScript: untyped params are already seeded; typed TS annotations
    // must match that posture so framework handlers (cognium-dev #818 channel axis)
    // keep interprocedural_param sources before the #292 gate.
    if (language === 'javascript' || language === 'typescript') {
        const trimmed = typeName.trim();
        const jsScalars = ['string', 'number', 'boolean', 'bigint', 'any', 'unknown', 'object'];
        if (jsScalars.includes(baseType))
            return true;
        if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.startsWith('('))
            return true;
        if (/\bRecord\s*</.test(trimmed))
            return true;
        if (['void', 'undefined', 'null', 'never'].includes(baseType))
            return false;
        // Interface / alias / enum references (e.g. APIGatewayProxyEvent).
        if (/^[A-Za-z_][\w.$]*$/.test(baseType))
            return true;
    }
    // Check for array types
    if (typeName.endsWith('[]')) {
        const elementType = typeName.slice(0, -2);
        // String arrays, Object arrays, and byte arrays are commonly tainted
        if (elementType === 'String' || elementType === 'Object' || elementType === 'byte') {
            return true;
        }
        // C# aliases (cognium-dev#638): `string[]` / `object[]` cross-file carriers.
        if (language === 'csharp' && (elementType === 'string' || elementType === 'object')) {
            return true;
        }
    }
    return false;
}
/**
 * Check if a SQL query call uses parameterized query pattern.
 * Parameterized queries are safe because user input is passed as bound
 * parameters, not concatenated into the query string.
 *
 * Recognized patterns:
 * - db.query(sql, [params], callback)  — Node.js mysql/pg
 * - db.query(sql, [params])            — Node.js mysql2
 * - knex.raw(sql, [params])            — Knex.js
 * - db.Query("SELECT ... WHERE id = ?", input)  — Go database/sql
 * - cursor.execute("SELECT ... WHERE id = %s", (param,))  — Python DB-API
 * - jdbcTemplate.query("SELECT ... WHERE id = ?", mapper)  — Java Spring
 * - stmt.executeQuery("SELECT ... WHERE id = ?")           — Java PreparedStatement
 */
function isParameterizedQueryCall(call, pattern) {
    // Only applies to SQL injection sinks
    if (pattern.type !== 'sql_injection')
        return false;
    // The query string is arg[0] for the usual forms and arg[1] for Go
    // `*Context` methods (`QueryContext(ctx, query, args...)`, #583).
    // Arg-0 behaviour is unchanged: a placeholder literal plus any further
    // argument is parameterized. Context forms look at the query argument
    // the sink names, and require a bound argument after it.
    // A sink loaded from an untyped rules file can omit `arg_positions`;
    // treat that as empty, as the subtype-arity check does (#683).
    const positions = pattern.arg_positions ?? [];
    const queryPos = positions.length > 0
        ? Math.min(...positions)
        : 0;
    const queryArg = call.arguments.find(a => a.position === queryPos);
    if (queryArg) {
        const queryText = queryArg.literal ?? queryArg.expression ?? '';
        // SQL placeholders: ?, $1, $2, :name, %s
        // The ? can appear mid-string ("WHERE id = ? AND") or at end ("WHERE id = ?")
        const hasPlaceholders = /(\?(?:\s|,|$|\))|\$\d+|:\w+|%s)/.test(queryText);
        // String concatenation indicators (unsafe even with placeholders)
        const hasConcatenation = /\+\s*[^+]/.test(queryText) || queryText.includes('${');
        const hasBoundArg = queryPos === 0
            ? call.arguments.length >= 2
            : call.arguments.some(a => a.position > queryPos);
        if (hasPlaceholders && !hasConcatenation && hasBoundArg) {
            return true;
        }
    }
    // Existing check: second arg is a non-empty array literal [params]
    // (Node.js `db.query(sql, [id])` shape). An **empty** array literal `[]`
    // is not evidence of a parameterized query — the driver cannot bind any
    // values, so if `sql` was assembled with string interpolation the call
    // is still injectable. #251 pinning: `conn.execute(&sql, [])` on
    // rusqlite where `sql` is `format!("... {}", user_id)` MUST still fire.
    if (call.arguments.length >= 2) {
        const secondArg = call.arguments.find(a => a.position === 1);
        if (secondArg?.expression) {
            const expr = secondArg.expression.trim();
            // Reject an empty array literal (possibly with whitespace inside).
            // Genuine parameterized-query calls always pass ≥1 bound value.
            if (expr.startsWith('[') && !/^\[\s*\]$/.test(expr)) {
                return true;
            }
        }
    }
    return false;
}
/**
 * Check if a Python subprocess.* call is safe-by-shape: arg[0] is a list
 * literal AND `shell=True` is NOT present. In that shape Python invokes
 * `execve(argv)` directly with no shell interpolation, so a tainted element
 * inside the list cannot escape into shell metacharacters.
 *
 * Cases:
 *   subprocess.run(["ping", "-c", host])                  → safe  (list, default shell=False)
 *   subprocess.run(["ping", "-c", host], shell=False)     → safe  (list, explicit shell=False)
 *   subprocess.run(["ping", "-c", host], shell=True)      → unsafe (shell=True with list — Python
 *                                                                  passes argv[0] as the shell command,
 *                                                                  so behaviour is surprising but per
 *                                                                  CWE-78 keep flagging)
 *   subprocess.run("ping " + host)                        → unsafe (single-string form: a tainted
 *                                                                  command name is a real attack vector)
 *   subprocess.run("ping " + host, shell=True)            → unsafe (classic shell injection)
 *
 * Only applies to the `subprocess` class — `os.system`, `os.exec*` etc. have
 * their own semantics and are handled by their own sink entries.
 */
function isSafePythonSubprocessCall(call, pattern, language) {
    if (language !== 'python')
        return false;
    if (pattern.type !== 'command_injection')
        return false;
    if (pattern.class !== 'subprocess')
        return false;
    // arg[0] must be a list literal (Python `[...]`).
    const arg0 = call.arguments.find(a => a.position === 0);
    if (!arg0)
        return false;
    const expr0 = (arg0.literal ?? arg0.expression ?? '').trim();
    if (!expr0.startsWith('['))
        return false;
    // shell=True (any kwarg form) disqualifies the safe-shape skip.
    for (const a of call.arguments) {
        const e = (a.expression ?? '').trim();
        if (/^shell\s*=\s*True\b/.test(e))
            return false;
    }
    // #1072 — the list's argv[0] decides it, as in the JS/Go/Rust/C# gates: a shell, a
    // program that runs its argv as a command (#1066), or an interpreter given code with
    // `-c` / `-e` keeps the sink. A non-literal argv[0] keeps today's safe-shape skip.
    const first = /^\[\s*(?:[rbuRBU]{0,2})(['"])([^'"]*)\1\s*(?:,|\])/.exec(expr0);
    if (first) {
        const program = (first[2].split(/[\\/]/).pop() ?? first[2]).toLowerCase().replace(/\.exe$/, '');
        if (PYTHON_LIST_SHELLS.has(program) || runsArgvAsCommand(program))
            return false;
        if (PYTHON_LIST_INTERPRETERS.test(program) && /,\s*(?:[rbuRBU]{0,2})(['"])-(?:c|e|-eval|-command)\1/.test(expr0))
            return false;
    }
    return true;
}
/** Shells for the Python list-form gate (#1072). */
const PYTHON_LIST_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ash', 'ksh', 'csh', 'tcsh', 'fish', 'cmd', 'powershell', 'pwsh']);
/** Interpreters that run code given with `-c` / `-e` (#1072). */
const PYTHON_LIST_INTERPRETERS = /^(?:python[\d.]*|pypy[\d.]*|perl|ruby|node|nodejs|php|lua|osascript)$/;
/**
 * Check if a Go `exec.Command(...)` / `exec.CommandContext(...)` call is
 * safe-by-shape: arg[0] (program) is a string literal AND that literal is
 * NOT a shell program. In that shape Go invokes `execve(program, argv)`
 * directly with no shell interpolation, so tainted subsequent arguments
 * are just argv elements and cannot escape into shell metacharacters.
 *
 * Cases:
 *   exec.Command("ping", "-c", "1", host)           → safe (non-shell program)
 *   exec.Command("git", "clone", taintedURL)        → safe (non-shell program)
 *   exec.Command("/bin/sh", "-c", taintedCmd)       → unsafe (shell program via basename)
 *   exec.Command("sh", "-c", taintedCmd)            → unsafe (shell program, Sprint 23 #53 lock)
 *   exec.Command("bash", "-c", taintedCmd)          → unsafe (shell program)
 *   exec.Command(taintedProg, "-c", "code")         → unsafe (program itself tainted)
 *
 * Sprint 23 widened the exec.Command argPositions to `[]` in the Go plugin
 * so all variadic positions are scanned (#53 shell-shape recall). That
 * widening regressed precision on fixed-argv calls. This shape filter
 * restores precision while preserving #53.
 *
 * cognium-dev #102 FP-25.
 */
function isSafeGoExecCommandCall(call, pattern, language) {
    if (language !== 'go')
        return false;
    if (pattern.type !== 'command_injection')
        return false;
    if (pattern.class !== 'exec')
        return false;
    if (pattern.method !== 'Command' && pattern.method !== 'CommandContext')
        return false;
    // CommandContext shifts: arg[0]=ctx, arg[1]=program
    const programArgPos = pattern.method === 'CommandContext' ? 1 : 0;
    const programArg = call.arguments.find(a => a.position === programArgPos);
    if (!programArg)
        return false;
    // Prefer the unquoted `literal` field when present — it's non-null only
    // for string-literal arguments. If absent, fall back to the raw
    // `expression` text (which may still be a quoted literal). A bare
    // identifier (e.g. `taintedProg`) sets `literal=null` and `expression`
    // to the identifier text with no surrounding quote — keep dangerous.
    let program;
    if (programArg.literal !== null && programArg.literal !== undefined) {
        program = String(programArg.literal).split('/').pop() ?? String(programArg.literal);
    }
    else {
        const expr = (programArg.expression ?? '').trim();
        if (!(expr.startsWith('"') || expr.startsWith('`') || expr.startsWith("'"))) {
            return false; // unknown / variable program — assume dangerous
        }
        const stripped = expr.slice(1, -1);
        program = stripped.split('/').pop() ?? stripped;
    }
    // Shell programs interpret subsequent args as shell — keep dangerous.
    const SHELL_PROGRAMS = new Set([
        'sh', 'bash', 'zsh', 'dash', 'ash', 'ksh',
        'cmd', 'cmd.exe', 'powershell', 'pwsh',
        'powershell.exe', 'pwsh.exe',
    ]);
    if (SHELL_PROGRAMS.has(program))
        return false;
    if (runsArgvAsCommand(program))
        return false; // #1066
    // cognium-dev #218 (CVE-2026-33634) — package-manager install/exec
    // subcommands fetch and execute code from user-controlled package
    // identifiers. Even though `go`, `npm`, `pip`, etc. are not shell
    // interpreters, the install/run/get subcommands amount to RCE
    // when the package identifier or URL is attacker-controlled
    // (module init(), install hooks, arbitrary Go code executed at
    // build/run time). Treat as CWE-078 command_injection.
    //
    // Only fires when argv[1] (subcommand for Command / argv[2] for
    // CommandContext) is a code-executing subcommand literal. Fixed
    // argv `exec.Command("go", "version")` or
    // `exec.Command("git", "clone", tainted)` remain safe-by-shape.
    const PACKAGE_MANAGER_EXEC_SUBCOMMANDS = {
        go: new Set(['install', 'run', 'get']),
        npm: new Set(['install', 'i', 'exec']),
        npx: new Set(['*']),
        pip: new Set(['install']),
        pip3: new Set(['install']),
        gem: new Set(['install']),
        cargo: new Set(['install', 'run']),
        yarn: new Set(['add', 'install', 'exec', 'dlx']),
        pnpm: new Set(['add', 'install', 'exec', 'dlx']),
    };
    const pmSubcommands = PACKAGE_MANAGER_EXEC_SUBCOMMANDS[program];
    if (pmSubcommands !== undefined) {
        const subcommandArgPos = pattern.method === 'CommandContext' ? 2 : 1;
        const subcommandArg = call.arguments.find(a => a.position === subcommandArgPos);
        if (!subcommandArg)
            return false; // no subcommand visible → assume dangerous
        let subcommand;
        if (subcommandArg.literal !== null && subcommandArg.literal !== undefined) {
            subcommand = String(subcommandArg.literal);
        }
        else {
            const expr = (subcommandArg.expression ?? '').trim();
            if (expr.startsWith('"') || expr.startsWith('`') || expr.startsWith("'")) {
                subcommand = expr.slice(1, -1);
            }
        }
        if (subcommand === undefined)
            return false; // dynamic subcommand → dangerous
        if (pmSubcommands.has('*') || pmSubcommands.has(subcommand)) {
            return false; // code-executing subcommand → keep dangerous
        }
    }
    // cognium-dev #903 — `git ls-remote` treats a leading `-` ref as an option.
    // Without an explicit `--` separator, a tainted URL/ref must reach the sink.
    if (program === 'git') {
        const subcommandArgPos = pattern.method === 'CommandContext' ? 2 : 1;
        const subcommandArg = call.arguments.find((a) => a.position === subcommandArgPos);
        let subcommand;
        if (subcommandArg?.literal !== null && subcommandArg?.literal !== undefined) {
            subcommand = String(subcommandArg.literal);
        }
        else {
            const expr = (subcommandArg?.expression ?? '').trim();
            if (expr.startsWith('"') || expr.startsWith('`') || expr.startsWith("'")) {
                subcommand = expr.slice(1, -1);
            }
        }
        if (subcommand === 'ls-remote') {
            const hasEndOfOptions = call.arguments.some((a) => {
                if (a.literal !== null && a.literal !== undefined) {
                    return String(a.literal) === '--';
                }
                const expr = (a.expression ?? '').trim();
                return expr === '"--"' || expr === "'--'" || expr === '`--`';
            });
            if (!hasEndOfOptions) {
                return false;
            }
        }
    }
    // Non-shell program literal: subsequent args are argv elements, not
    // shell metacharacters. Sink is safe.
    return true;
}
/**
 * cognium-dev #187 Sprint 54 — JS shell-shape safe gate.
 *
 * Check if a JS/TS `spawn()` / `spawnSync()` / `execFile()` / `execFileSync()`
 * call is safe-by-shape: arg[0] (program) is a string literal AND that
 * literal is NOT a shell program. Node.js child_process invokes
 * `execve(program, argv)` directly with no shell interpolation, so tainted
 * argv elements (`arg[1]` array) cannot escape into shell metacharacters.
 *
 * Cases:
 *   spawn('git', ['clone', tainted])              → safe (non-shell program)
 *   spawn('ls', ['-la', tainted])                 → safe (non-shell program)
 *   spawn('/bin/sh', ['-c', tainted])             → unsafe (shell program)
 *   spawn('sh', ['-c', tainted])                  → unsafe (shell program)
 *   spawn('bash', ['-c', tainted])                → unsafe (shell program)
 *   spawn(taintedProg, ['arg', ...])              → unsafe (program tainted)
 *   execFile('/bin/sh', ['-c', tainted])          → unsafe (shell program)
 *   execFile('git', ['clone', tainted])           → safe (non-shell program)
 *
 * Only suppresses when the program literal is statically resolvable AND
 * non-shell. Variable / unknown programs stay dangerous.
 *
 * Mirror of `isSafeGoExecCommandCall` (cognium-dev #102 FP-25).
 */
function isSafeJSChildProcessCall(call, pattern, language) {
    if (language !== 'javascript' && language !== 'typescript')
        return false;
    if (pattern.type !== 'command_injection')
        return false;
    // Only applies to spawn/spawnSync/execFile/execFileSync — these take a
    // program + argv-array shape. `exec`/`execSync` are single-string shell
    // calls and are always dangerous when tainted.
    const m = call.method_name;
    if (m !== 'spawn' && m !== 'spawnSync' && m !== 'execFile' && m !== 'execFileSync')
        return false;
    const programArg = call.arguments.find(a => a.position === 0);
    if (!programArg)
        return false;
    // `{ shell: true }` (or any value but `false`) runs the command
    // line through a shell, so argv is no longer inert.
    if (call.arguments.some(a => SHELL_OPTION_ON.test(a.expression ?? '')))
        return false;
    let program;
    if (programArg.literal !== null && programArg.literal !== undefined) {
        program = String(programArg.literal).split('/').pop() ?? String(programArg.literal);
    }
    else {
        const expr = (programArg.expression ?? '').trim();
        if (!(expr.startsWith('"') || expr.startsWith('`') || expr.startsWith("'"))) {
            return false; // unknown / variable program — assume dangerous
        }
        if (expr.startsWith('`') && expr.includes('${'))
            return false; // interpolated program
        const stripped = expr.slice(1, -1);
        program = stripped.split('/').pop() ?? stripped;
    }
    const SHELL_PROGRAMS = new Set([
        'sh', 'bash', 'zsh', 'dash', 'ash', 'ksh',
        'cmd', 'cmd.exe', 'powershell', 'pwsh',
        'powershell.exe', 'pwsh.exe',
    ]);
    if (SHELL_PROGRAMS.has(program))
        return false;
    if (runsArgvAsCommand(program))
        return false; // #1066
    return true;
}
/**
 * C# `Process.Start(fileName, arguments)` argv-overload safe-shape gate
 * (cognium-ai#328). Mirror of the JS/Go/Rust execFile gates: when the executable
 * is a constant NON-shell binary, .NET passes `arguments` to it directly (no
 * shell → no metacharacter interpretation), so tainted `arguments` cannot inject
 * a command. The single-string overload (`Process.Start("sh -c " + x)`, one
 * arg) and a shell executable (`Process.Start("/bin/sh", "-c " + x)` — kept
 * firing for #276) stay dangerous. A variable executable stays dangerous.
 */
const CSHARP_SHELL_PROGRAMS = new Set([
    'sh', 'bash', 'zsh', 'dash', 'ash', 'ksh',
    'cmd', 'powershell', 'pwsh',
]);
/** True when a `"prog"` / `@"C:\prog.exe"` literal names a non-shell program. */
function isConstNonShellExe(raw) {
    if (!raw)
        return false;
    const t = raw.trim();
    // constant string literal only ("git", @"C:\git.exe"); a variable exe is dangerous.
    if (!/^@?"[^"]*"$/.test(t))
        return false;
    const program = (t.replace(/^@?"|"$/g, '').split(/[\\/]/).pop() ?? '')
        .toLowerCase().replace(/\.exe$/, '');
    return !CSHARP_SHELL_PROGRAMS.has(program) && !runsArgvAsCommand(program); // #1066
}
// Extract the executable literal from a `new ProcessStartInfo("exe", …)`
// expression, or by resolving a bare `psi` variable back to its
// `psi = new ProcessStartInfo("exe", …)` construction in the file. Returns the
// raw literal (e.g. `"grep"`) or null when it cannot be determined statically.
const PSI_CTOR_EXE_RE = /\bnew\s+ProcessStartInfo\s*(?:<[^>]*>)?\s*\(\s*(@?"[^"]*")/;
function processStartInfoExe(expr, sourceLines) {
    const inline = PSI_CTOR_EXE_RE.exec(expr);
    if (inline)
        return inline[1];
    // Bare identifier — resolve its construction from the file text.
    if (sourceLines && /^[A-Za-z_]\w*$/.test(expr.trim())) {
        const varName = expr.trim();
        const assignRe = new RegExp(`\\b${varName}\\s*=\\s*new\\s+ProcessStartInfo\\s*(?:<[^>]*>)?\\s*\\(\\s*(@?"[^"]*")`);
        for (const line of sourceLines) {
            const m = assignRe.exec(line);
            if (m)
                return m[1];
        }
    }
    return null;
}
// ---------------------------------------------------------------------------
// Rust `serde_json` parse into `serde_json::Value` (cognium-dev#674).
//
// `serde_json` is a data-only parser: parsing into the dynamic `Value` tree
// cannot instantiate an attacker-chosen type, so it is not CWE-502. A typed
// target (`let c: Config = serde_json::from_str(..)`), an undeclared target
// and every other format crate (`serde_yaml`, `toml`, ...) keep their sink.
// Positive evidence only: the statement must carry an explicit `Value`
// annotation on the binding it assigns to.
// ---------------------------------------------------------------------------
const RUST_VALUE_LET_RE = /\blet\s+(?:mut\s+)?[A-Za-z_]\w*\s*:\s*(?:[A-Za-z_]\w*::)*Value\s*=\s*[^;]*\bfrom_(?:str|slice|reader)\b/;
function isRustSerdeJsonValueParse(call, pattern, language, sourceLines) {
    if (language !== 'rust' || pattern.class !== 'serde_json' || pattern.type !== 'deserialization')
        return false;
    if (!sourceLines)
        return false;
    const lineNo = call.location.line;
    const line = sourceLines[lineNo - 1];
    if (line === undefined)
        return false;
    // A `let x: Value =` that rustfmt wrapped before the call lands on the previous line.
    const prev = lineNo >= 2 ? (sourceLines[lineNo - 2] ?? '') : '';
    const stmt = (prev.trimEnd().endsWith('=') ? prev + ' ' : '') + line;
    // Two parse calls in one statement text: cannot attribute the annotation to this call.
    const parseSegments = stmt.split(';').filter((seg) => /\bfrom_(?:str|slice|reader)\b/.test(seg));
    if (parseSegments.length !== 1)
        return false;
    return RUST_VALUE_LET_RE.test(parseSegments[0]);
}
function isSafeCSharpProcessStartCall(call, pattern, language, sourceLines) {
    if (language !== 'csharp')
        return false;
    if (pattern.type !== 'command_injection')
        return false;
    const method = call.method_name;
    if (method !== 'Start' && method !== 'ProcessStartInfo')
        return false;
    // argv forms: `Process.Start(exe, args)` and the inline
    // `new ProcessStartInfo(exe, args)` constructor (cognium-ai#328 shape 2) —
    // executable at [0], argument string at [1]. A constant non-shell exe means
    // the arguments are passed argv (no shell), so a tainted [1] is not injection.
    if (call.arguments.length >= 2) {
        const fileArg = call.arguments.find(a => a.position === 0);
        const raw = fileArg?.literal != null ? String(fileArg.literal) : fileArg?.expression;
        return isConstNonShellExe(raw);
    }
    // Single-arg `Process.Start(psi)` where `psi` is an inline or variable
    // ProcessStartInfo built with a constant non-shell exe — argv/`ArgumentList`
    // or a non-shell `Arguments` string, still no shell (cognium-ai#328 shape 2,
    // object-carried variant).
    if (method === 'Start' && call.arguments.length === 1) {
        const arg0 = call.arguments.find(a => a.position === 0);
        const expr = (arg0?.expression ?? '').trim();
        // `proc.Start()` surfaces its receiver as the only argument (#594): the
        // executable rides the `Process` object (`proc.StartInfo.FileName = …`), not a
        // `ProcessStartInfo` of the same name built elsewhere in the file, so a name
        // lookup for a constant-exe construction proves nothing here.
        if (call.receiver != null && call.receiver.trim() === expr)
            return false;
        return isConstNonShellExe(processStartInfoExe(expr, sourceLines));
    }
    return false;
}
// ---------------------------------------------------------------------------
// C# SSRF inline host-allowlist guard (cognium-ai#328 shape 1).
//
// An exact string-equality check against a constant is the strongest allowlist;
// when it *dominates* the sink the flowing URL/host is pinned to a constant and
// there is no SSRF. Correctness hinges on the operator AND the sink's position,
// not merely the guard's presence:
//   if (host == "c") sink(host);       // == , sink INSIDE then  → SAFE
//   if (host != "c") return; sink(host);// != , then is early-exit → SAFE
//   if (host == "c") return; sink(host);// == , early-exit (blocklist) → UNSAFE
//   if (host != "c") sink(host);        // != , sink INSIDE then     → UNSAFE
// A naive "an == guard appears above the sink" heuristic would wrongly suppress
// the two blocklist forms, so we resolve the then-block structurally.
/** Strip C# string/char literals and `//` comments so brace/paren scans are clean. */
function stripCsLiterals(line) {
    return line
        .replace(/\/\/.*$/, '')
        .replace(/@?"(?:[^"\\]|\\.)*"/g, '""')
        .replace(/'(?:[^'\\]|\\.)'/g, "''");
}
/** Cumulative `{` depth before line `idx` (string/comment-safe). */
// One-slot cache of the cumulative brace-depth prefix for a `lines` array.
// `csBraceDepthBefore` is called per C# sink (and per guard candidate) and used
// to re-scan every line from 0..idx, stripping literals each time — O(lines) per
// call, O(sinks × lines) across a file (cognium-ai#305). Building the prefix once
// per distinct `lines` reference makes each lookup O(1) with identical results.
let _csDepthLines;
let _csDepthPrefix;
function csBraceDepthBefore(lines, idx) {
    if (lines !== _csDepthLines) {
        const pref = new Int32Array(lines.length + 1);
        let depth = 0;
        for (let i = 0; i < lines.length; i++) {
            pref[i] = depth; // depth BEFORE line i
            for (const ch of stripCsLiterals(lines[i])) {
                if (ch === '{')
                    depth++;
                else if (ch === '}')
                    depth--;
            }
        }
        pref[lines.length] = depth;
        _csDepthLines = lines;
        _csDepthPrefix = pref;
    }
    const clamped = idx < 0 ? 0 : idx > lines.length ? lines.length : idx;
    return _csDepthPrefix[clamped];
}
/** Net `{` minus `}` in a code fragment (caller strips literals first). */
function netBraces(fragment) {
    let n = 0;
    for (const ch of fragment) {
        if (ch === '{')
            n++;
        else if (ch === '}')
            n--;
    }
    return n;
}
/** Split `if (cond) rest…` on one line; null if the condition spans lines. */
function splitCsIf(line) {
    const m = /\bif\s*\(/.exec(line);
    if (!m)
        return null;
    const ifCol = m.index;
    let i = m.index + m[0].length;
    let depth = 1;
    let inStr = false;
    let strCh = '';
    for (; i < line.length; i++) {
        const c = line[i];
        if (inStr) {
            if (c === '\\') {
                i++;
                continue;
            }
            if (c === strCh)
                inStr = false;
            continue;
        }
        if (c === '"' || c === "'") {
            inStr = true;
            strCh = c;
            continue;
        }
        if (c === '(')
            depth++;
        else if (c === ')') {
            depth--;
            if (depth === 0)
                break;
        }
    }
    if (depth !== 0)
        return null;
    return { cond: line.slice(m.index + m[0].length, i), rest: line.slice(i + 1), ifCol };
}
/** Extract `{op, exprSide}` from a `EXPR == "lit"` / `"lit" != EXPR` condition. */
function csEqualityGuard(cond) {
    const c = cond.trim();
    let m = /^(.*?)\s*(==|!=)\s*@?"[^"]*"\s*$/.exec(c);
    if (m)
        return { op: m[2], exprSide: m[1].trim() };
    m = /^@?"[^"]*"\s*(==|!=)\s*(.*)$/.exec(c);
    if (m)
        return { op: m[1], exprSide: m[2].trim() };
    return null;
}
const CS_IDENT_RE = /[A-Za-z_]\w*/g;
function csIdentifiers(expr) {
    return new Set((expr.match(CS_IDENT_RE) ?? []));
}
/**
 * Resolve the then-block of an `if` at `ifIdx`, whose condition-line remainder
 * is `rest`. Returns the inclusive line range plus whether the block is an
 * early exit (only return/throw/continue/break).
 */
function csThenBlock(lines, ifIdx, rest) {
    const isExit = (s) => /^\s*(?:return|throw|continue|break)\b/.test(s);
    // The then-target begins in the if-line remainder (`rest`), else on the next
    // non-empty line. When it starts on the if-line we must scan only `rest`, not
    // the whole line — earlier braces on that line (class/method `{`) are not ours.
    let firstIdx;
    let firstText;
    if (rest.trim()) {
        firstIdx = ifIdx;
        firstText = rest;
    }
    else {
        let j = ifIdx + 1;
        while (j < lines.length && stripCsLiterals(lines[j]).trim() === '')
            j++;
        firstIdx = j;
        firstText = lines[j] ?? '';
    }
    if (firstText.trim().startsWith('{')) {
        // Braced block: brace-match from the block's own `{`, collecting the body so
        // early-exit is judged from the block's first statement, not the `if` line.
        let depth = 0;
        let started = false;
        let endLine = lines.length - 1;
        let body = '';
        for (let i = firstIdx; i < lines.length; i++) {
            const stripped = stripCsLiterals(i === firstIdx ? firstText : lines[i]);
            let broke = false;
            for (const ch of stripped) {
                if (ch === '{') {
                    depth++;
                    started = true;
                    if (depth === 1)
                        continue;
                }
                else if (ch === '}') {
                    depth--;
                    if (depth === 0) {
                        endLine = i;
                        broke = true;
                        break;
                    }
                }
                if (started && depth >= 1)
                    body += ch;
            }
            if (broke)
                break;
            if (started)
                body += ' ';
        }
        return { start: ifIdx, end: endLine, earlyExit: isExit(body.trim()) };
    }
    // Single-statement then (same line as the `if`, or the next line).
    return { start: ifIdx, end: firstIdx, earlyExit: isExit(firstText.trim()) };
}
// One-slot cache: identifier → equality-guard `if` lines that test it. Building
// this once per `sourceLines` reference lets the SSRF host-allowlist check visit
// only guards that reference the sink's argument identifiers, instead of
// re-scanning every line 0..sinkIdx per sink — the last O(sinks × lines) path on
// large C# files (cognium-ai#305).
let _csGuardLines;
let _csGuardMap;
function csEqualityGuardIndex(lines) {
    if (lines === _csGuardLines && _csGuardMap)
        return _csGuardMap;
    const map = new Map();
    for (let i = 0; i < lines.length; i++) {
        const parts = splitCsIf(lines[i]);
        if (!parts)
            continue;
        const guard = csEqualityGuard(parts.cond);
        if (!guard)
            continue;
        const entry = { i, rest: parts.rest, ifCol: parts.ifCol, op: guard.op };
        for (const id of csIdentifiers(guard.exprSide)) {
            let arr = map.get(id);
            if (!arr) {
                arr = [];
                map.set(id, arr);
            }
            arr.push(entry);
        }
    }
    _csGuardLines = lines;
    _csGuardMap = map;
    return map;
}
function isCSharpSsrfHostAllowlistGuarded(call, pattern, language, sourceLines) {
    if (language !== 'csharp')
        return false;
    if (pattern.type !== 'ssrf')
        return false;
    if (!sourceLines || sourceLines.length === 0)
        return false;
    const candidates = new Set();
    for (const a of call.arguments) {
        if (a.variable)
            candidates.add(a.variable);
        for (const id of csIdentifiers(a.expression ?? ''))
            candidates.add(id);
    }
    if (candidates.size === 0)
        return false;
    const sinkIdx = call.location.line - 1;
    const sinkDepth = csBraceDepthBefore(sourceLines, sinkIdx);
    // Only guards whose tested expression references a variable flowing to the
    // sink can credit it. Look those up directly rather than scanning every line.
    // The result is an existential boolean, so guard order does not matter; a
    // shared entry is checked once via `checked`.
    const guardMap = csEqualityGuardIndex(sourceLines);
    const checked = new Set();
    for (const cand of candidates) {
        const guards = guardMap.get(cand);
        if (!guards)
            continue;
        for (const g of guards) {
            // cognium-dev #285: `g.i <= sinkIdx`, not `<`. A compact
            // `if (host == "const") <sink>;` puts the guard and the sink on the SAME
            // line, and skipping equality here dropped that guard entirely — so
            // adding a single newline between them flipped a false positive to clean
            // with no AST or token change. `csThenBlock` already returns
            // `start === end === ifIdx` for a same-line then, so the positive-allowlist
            // containment check below handles it unchanged. The `!=` reject-guard
            // branch requires `sinkIdx > block.end`, which a same-line guard can never
            // satisfy, so it stays conservative.
            if (g.i > sinkIdx || checked.has(g))
                continue;
            checked.add(g);
            const block = csThenBlock(sourceLines, g.i, g.rest);
            if (g.op === '==') {
                // Positive allowlist: safe only when the sink sits inside the then-block.
                if (sinkIdx >= block.start && sinkIdx <= block.end)
                    return true;
            }
            else {
                // Reject guard: safe only when the then-block is an early exit and the
                // sink follows it at the same enclosing depth (dominated by the guard).
                // The guard's depth includes any braces opened before `if` on its line
                // (compact `{ if (…)` layouts), so this is layout-independent.
                const guardDepth = csBraceDepthBefore(sourceLines, g.i) +
                    netBraces(stripCsLiterals(sourceLines[g.i]).slice(0, g.ifCol));
                if (block.earlyExit && sinkIdx > block.end && guardDepth === sinkDepth) {
                    return true;
                }
            }
        }
    }
    return false;
}
/**
 * Check if a Rust `Command::new(...).arg(...).args(...).spawn().output()`
 * chain is safe-by-shape: the program (bound at `Command::new("prog")`) is a
 * string literal AND not a shell program. In that shape Rust invokes
 * `execvp(program, argv)` directly without spawning a shell, so tainted argv
 * elements passed via `.arg()` / `.args()` cannot escape into shell
 * metacharacters.
 *
 * Cases:
 *   Command::new("ls")                                  → safe (constructor, non-shell literal)
 *   Command::new("ls").args(&[user_input])              → safe (chained, literal program)
 *   Command::new("ls").arg(user_input).spawn()          → safe (chained, literal program)
 *   Command::new("sh").arg("-c").arg(taintedCmd)        → unsafe (shell program)
 *   Command::new(taintedProg)                           → unsafe (program itself tainted)
 *   let cmd = Command::new("ls"); cmd.args(&[x]);       → unsafe-by-default
 *                                                         (binding tracking out
 *                                                         of scope; safe only
 *                                                         via direct chain)
 *
 * Only suppresses when the program literal can be read DIRECTLY from the call
 * or its receiver chain text — variable-bound receivers stay dangerous.
 *
 * cognium-dev #115 FP-21.
 */
function isSafeRustCommandCall(call, pattern, language) {
    if (language !== 'rust')
        return false;
    if (pattern.type !== 'command_injection')
        return false;
    // Two source rules emit Rust Command sinks (config-loader.ts):
    //   (a) `{ method: 'arg'|'args'|'new'|'spawn'|'output', class: 'Command', ... }`
    //       — the per-class rules (rust.json + L1798).
    //   (b) `{ method: 'spawn', languages: [...'rust'], ... }` (L662) — a
    //       class-less universal-spawn rule that fires for Rust too.
    // Allow both shapes through to the per-method shape checks below.
    if (pattern.class !== undefined && pattern.class !== 'Command')
        return false;
    const SHELL_PROGRAMS = new Set([
        'sh', 'bash', 'zsh', 'dash', 'ash', 'ksh',
        'cmd', 'cmd.exe', 'powershell', 'pwsh',
        'powershell.exe', 'pwsh.exe',
    ]);
    // Extract a program literal from text containing `Command::new("...")`
    // or `Command::new('...')` (anywhere in the receiver chain — Rust builder
    // patterns can put any number of `.arg()` calls between the constructor
    // and the eventual sink method).
    // Returns the basename, or null if no literal.
    const PROGRAM_RE = /\bCommand\s*::\s*new\s*\(\s*(?:r?"([^"]*)"|'([^']*)')/;
    const extractProgram = (text) => {
        const m = PROGRAM_RE.exec(text);
        if (!m)
            return null;
        const lit = m[1] ?? m[2] ?? '';
        return lit.split('/').pop() ?? lit;
    };
    if (pattern.method === 'new') {
        // Constructor: arg[0] is the program. Check the literal directly.
        const programArg = call.arguments.find(a => a.position === 0);
        if (!programArg)
            return false;
        let program;
        if (programArg.literal !== null && programArg.literal !== undefined) {
            program = String(programArg.literal).split('/').pop() ?? String(programArg.literal);
        }
        else {
            const expr = (programArg.expression ?? '').trim();
            if (!(expr.startsWith('"') || expr.startsWith("'"))) {
                return false; // non-literal program — keep dangerous
            }
            const stripped = expr.slice(1, -1);
            program = stripped.split('/').pop() ?? stripped;
        }
        return !SHELL_PROGRAMS.has(program) && !runsArgvAsCommand(program); // #1066
    }
    if (pattern.method === 'arg' ||
        pattern.method === 'args' ||
        pattern.method === 'spawn' ||
        pattern.method === 'output') {
        // Chained call: receiver text should start with `Command::new("literal")`.
        // If the receiver is a bare identifier (variable-bound), we cannot prove
        // safety without binding tracking — keep dangerous.
        const receiverText = call.receiver ?? '';
        const program = extractProgram(receiverText);
        if (program === null)
            return false;
        return !SHELL_PROGRAMS.has(program) && !runsArgvAsCommand(program); // #1066
    }
    return false;
}
/**
 * Match a Java class-literal expression: `Foo.class`, `com.example.Foo.class`,
 * `User<T>.class` (loose), `Foo[].class`. Does NOT match `Class.forName(...)`,
 * `getClass()`, locals, or any non-literal expression — those remain dangerous
 * for typed-overload deserialization sinks.
 */
const CLASS_LITERAL_RE = /^(?:[A-Za-z_][\w]*\.)*[A-Z][\w]*(?:\[\])*\.class$/;
/**
 * Check if a call's argument at `position` is a fixed-at-compile-time class
 * literal (e.g. `User.class`). Used by SinkPattern.safe_if_class_literal_at to
 * suppress typed deserialization overloads. The untyped 1-arg form and the
 * dynamic-class form (`Class.forName(x)`) never match.
 *
 * When `types` is provided, also recognises indirected shapes whose declared
 * type resolves to `Class<...>` in the same file (cognium-dev #256):
 *   - a bare-identifier arg (param or field) typed as `Class<T>` /
 *     `Class<? extends Foo>` etc.
 *   - a same-file method-call arg whose return type is `Class<...>`.
 * `Class.forName(x)` / `getClass()` remain dangerous — those callees are
 * not in `ir.types` (JDK reflection), so the resolver returns null and
 * we fall through to the default-dangerous behavior.
 */
function argIsClassLiteral(call, position, types) {
    const arg = call.arguments.find(a => a.position === position);
    if (!arg)
        return false;
    const expr = (arg.literal ?? arg.expression ?? '').trim();
    if (!expr)
        return false;
    if (CLASS_LITERAL_RE.test(expr))
        return true;
    // Added 3.153.0 (cognium-dev #233): recognise Jackson `TypeReference<T>`
    // and Gson `TypeToken<T>` typed generics — the anonymous inner class
    // captures the generic type at compile time exactly like `Foo.class`
    // does for the raw type. Only the empty-body form matches; bodied
    // subclasses (`new TypeReference<...>() { @Override … }`) are treated
    // as dynamic to preserve recall on suspicious overrides.
    if (TYPE_TOKEN_RE.test(expr))
        return true;
    // Added 3.176.0 (cognium-dev #256): indirection resolution — same-file
    // param/field/local-method-return-type lookup. Callers that don't have
    // TypeInfo (unit tests, minimal invocations) get the original behavior.
    if (!types || types.length === 0)
        return false;
    const argExpr = (arg.expression ?? '').trim();
    const varName = arg.variable ?? '';
    const isBareIdentifier = varName !== '' && argExpr === varName && !/[(.]/.test(argExpr);
    if (isBareIdentifier) {
        const t = resolveIdentifierType(varName, call.in_method, types);
        if (isBoundedClassType(t))
            return true;
    }
    // Method-call arg: `variable` holds the callee name, `expression` has
    // parens. Match `<name>(` at the start of the expression.
    const isCallExpr = varName !== '' && new RegExp(`^${escapeRe(varName)}\\s*\\(`).test(argExpr);
    if (isCallExpr) {
        const t = resolveCallReturnType(varName, call.in_method, types);
        if (isBoundedClassType(t))
            return true;
    }
    return false;
}
/** Escape regex metacharacters in a bare identifier for safe pattern building. */
function escapeRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
/**
 * Matches `new TypeReference<...>() {}` (Jackson) and
 * `new TypeToken<...>() {}` (Gson) with an empty anonymous body — the
 * two canonical shapes for expressing a compile-time-fixed generic
 * type at a Java call site.
 *
 * Whitespace is tolerated between tokens; nested generics
 * (`<Map<String, List<User>>>`) are captured non-greedily and the
 * body must be empty (`{}` with only whitespace inside).
 */
const TYPE_TOKEN_RE = /^new\s+(?:TypeReference|TypeToken)\s*<[\s\S]*>\s*\(\s*\)\s*\{\s*\}$/;
/**
 * Returns true when the call's argument at `position` is a compile-time
 * string literal (not a variable / expression / concatenation).
 *
 * Used by `SinkPattern.safe_if_string_literal_at` — added 3.153.0 for
 * JDBC `JdbcTemplate` query-family sinks that carry `?` placeholders
 * (parameterised queries cannot be tainted at the SQL layer).
 */
/**
 * Returns true when the call's argument at `position` is recognisably a
 * STREAM-valued expression (not a filesystem path).
 *
 * Used by `SinkPattern.safe_if_stream_arg_at` — cognium-dev#502. `StreamReader`
 * and `StreamWriter` are registered as path_traversal sinks for their
 * `(string path)` overload; the `(Stream)` overload takes no path at all, so
 * `new StreamReader(tcp.GetStream())` reporting CWE-22 is a false positive.
 * That FP was latent while C# had no socket/file source model and became live
 * with #502.
 *
 * Positive evidence only — an expression this does not recognise still fires,
 * so the gate cannot remove a detection it was not written for.
 */
function argIsStreamExpression(call, position) {
    const arg = call.arguments.find(a => a.position === position);
    if (!arg)
        return false;
    const expr = (arg.expression ?? '').trim();
    if (!expr)
        return false;
    return (
    // `new MemoryStream(...)`, `new FileStream(...)`, `new GZipStream(...)`
    /^new\s+[A-Za-z_][\w.]*Stream\s*\(/.test(expr) ||
        // `tcp.GetStream()`, `resp.GetResponseStream()`, `file.OpenReadStream()`
        /\.\s*Get(?:Response)?Stream\s*\(/.test(expr) ||
        /\.\s*OpenReadStream\s*\(/.test(expr) ||
        // `wc.OpenRead(url)` returns a Stream (WebClient), as does `File.OpenRead`
        /\.\s*OpenRead\s*\(/.test(expr) ||
        // `Request.Body`, `x.BaseStream`
        /\.\s*(?:Body|BaseStream)\s*$/.test(expr) ||
        // a local whose name is stream-ish and is not a path string
        /^(?:[A-Za-z_]\w*\.)*[A-Za-z_]*[sS]tream\d*$/.test(expr));
}
/**
 * Returns true when the call's argument at `position` is recognisably a Go
 * `context.Context` value: a local named `ctx` (or ending in `Ctx`),
 * `context.Background()` / `context.TODO()` / `context.WithX(...)`, or a
 * `.Context()` accessor (`r.Context()`, `c.Request.Context()`).
 *
 * Used by `SinkPattern.safe_if_context_arg_at`. Positive evidence only.
 */
function argIsContextExpression(call, position) {
    const arg = call.arguments.find(a => a.position === position);
    if (!arg)
        return false;
    const expr = (arg.expression ?? '').trim();
    if (!expr)
        return false;
    return (/^(?:ctx|[A-Za-z_]\w*Ctx)$/.test(expr) ||
        /^context\.\w+\(/.test(expr) ||
        /\.Context\(\)$/.test(expr));
}
function argIsStringLiteral(call, position) {
    const arg = call.arguments.find(a => a.position === position);
    if (!arg)
        return false;
    // Prefer `arg.literal` (the extractor's normalised literal value)
    // when populated; fall back to `arg.expression` for languages whose
    // extractor does not split literals out separately.
    if (arg.literal !== undefined && arg.literal !== null && arg.literal !== '')
        return true;
    const expr = (arg.expression ?? '').trim();
    if (!expr)
        return false;
    // Double-quoted, single-quoted (Groovy / Bash), or Java text-block (`"""…"""`).
    return ((expr.startsWith('"') && expr.endsWith('"') && expr.length >= 2) ||
        (expr.startsWith("'") && expr.endsWith("'") && expr.length >= 2) ||
        (expr.startsWith('"""') && expr.endsWith('"""')));
}
/**
 * CWE-78 (OS Command Injection) receiver-class allowlist (#129).
 *
 * Unscoped catch-all sinks in `configs/sinks/command.yaml` (e.g. `exec`,
 * `executeCommand`, `runCommand`, `system`, `shell`) match ANY receiver
 * with the method name. On Java OSS top-25, `redis/jedis`'s
 * `UnifiedJedis.executeCommand` (RESP protocol over TCP — NOT shell)
 * produced 1,680 of 1,968 high CWE-78 findings (85.4% FP rate).
 *
 * This allowlist gates emission of `command_injection` sinks behind a
 * known set of OS-command-invoking receiver classes. Calls whose
 * `receiver_type` is statically resolved to a non-allowlist class are
 * suppressed. Calls whose receiver_type is unresolved (dynamic
 * dispatch — typical for JS `child_process.exec`, Python
 * `subprocess.run`, Go `exec.Command`) fall through to preserve recall.
 *
 * Class-scoped sinks for the real OS APIs already exist in command.yaml
 * (Runtime.exec, ProcessBuilder.command, DefaultExecutor.execute,
 * Launcher.launch, etc.); this gate adds the inverse — suppressing
 * non-OS receivers from the unscoped catch-all patterns.
 */
const CWE_78_RECEIVER_ALLOWLIST = new Set([
    // java.lang.*
    'Runtime', 'ProcessBuilder', 'Process',
    // Apache Commons Exec
    'CommandLine', 'DefaultExecutor', 'Executor',
    // Gradle
    'Exec',
    // Jenkins
    'Launcher', 'ProcStarter',
    // Spring
    'ProcessExecutor',
    // hutool
    'RuntimeUtil',
]);
/**
 * Detect a JS/TS argument that is *definitively* a function/arrow-function
 * literal (i.e. a callback). Used to suppress CWE-94 emissions on
 * `setInterval`/`setTimeout` calls whose first argument is a callback —
 * those have no implicit-eval semantics and are the common benign shape.
 *
 * The eval-style semantics of `setInterval`/`setTimeout` only fires when
 * arg[0] is a string (e.g. `setInterval("alert(1)", 100)`). The far more
 * common form is a callback:
 *
 *   setInterval(() => tick(), 80)         → callback (suppress sink)
 *   setInterval(function () { ... }, 80)  → callback (suppress sink)
 *   setInterval(async () => save(), 80)   → callback (suppress sink)
 *   setInterval(handler, 80)              → identifier — keep sink so
 *                                            taint flow can decide
 *   setInterval("alert(1)", 100)          → string literal — keep sink
 *
 * Conservative bias: only return `true` when the argument is unambiguously
 * a function literal. Bare identifiers, member expressions, and any other
 * non-literal expression return `false` so the sink stays and taint
 * propagation decides whether to emit a flow.
 *
 * Detection signal (no AST node access at this layer): the IR extractor's
 * `analyzeJSArgument()` preserves the raw `expression` text verbatim for
 * function and arrow-function arguments; that text starts with `(` for
 * arrow forms (after an optional `async ` prefix) or `function` for
 * function-expression forms. `arg.literal` is reliably null for these
 * forms; `arg.variable` is NOT a reliable signal because the extractor
 * surfaces the first identifier referenced inside the body (e.g.
 * `console` for `() => console.log(...)`), so detection drives off the
 * expression shape.
 *
 * cognium-dev #152.
 */
/**
 * cognium-dev #310 — is `receiver` a JavaScript regular-expression value?
 * True for a regex literal (`/^\w+$/i`), a `new RegExp(...)` / `RegExp(...)`
 * expression, or an identifier that is declared with one of those shapes
 * anywhere in the file (`const RE = /x/;` … `RE.exec(input)`). Text-level on
 * purpose: JS receiver types are rarely resolved, and a regex literal cannot
 * be mistaken for a child_process handle.
 */
function isRegexReceiver(receiver, sourceLines) {
    const r = (receiver ?? '').trim();
    if (r.length === 0)
        return false;
    if (r.startsWith('/') && /\/[a-z]*$/.test(r))
        return true;
    if (/^(?:new\s+)?RegExp\s*\(/.test(r))
        return true;
    if (!/^[A-Za-z_$][\w$]*$/.test(r) || !sourceLines)
        return false;
    const n = escapeRe(r);
    const decl = new RegExp(`(?:const|let|var)\\s+${n}\\s*(?::\\s*RegExp\\s*)?=\\s*(?:/|(?:new\\s+)?RegExp\\s*\\()`);
    if (sourceLines.some(l => decl.test(l)))
        return true;
    // The literal on the next line (`const METHOD_DECL =\n  /…/;`, dogfood
    // 2026-10-31: cognium-ai juliet-method-scope.ts `METHOD_DECL.exec(line)` was
    // a command_injection), or a `: RegExp` annotation with no initializer here.
    const wrapped = new RegExp(`(?:const|let|var)\\s+${n}\\s*(?::\\s*RegExp\\s*)?=\\s*$`);
    const typed = new RegExp(`\\b${n}\\s*[?!]?\\s*:\\s*RegExp\\b`);
    return sourceLines.some((l, i) => typed.test(l) ||
        (wrapped.test(l) && /^\s*(?:\/|(?:new\s+)?RegExp\s*\()/.test(sourceLines[i + 1] ?? '')));
}
/**
 * cognium-dev#985 follow-up (dogfood 2026-10-31) — the receiver's last property
 * is declared in this file with an explicit type that names no database
 * (`private backend: CacheBackend` → `this.backend.get(key)`). That is positive
 * evidence the `.get` is not sqlite's `db.get(sql)`; an untyped or DB-looking
 * declaration (`db: Database`, `pool: Pool`, `conn: Connection`) keeps the sink.
 */
const DB_TYPE_NAME = /(?:connection|database|\bdb\b|db$|^db|pool|client|knex|sql|statement|prisma|sequelize|repository|transaction|query|store)/i;
function isTypedNonDbReceiver(receiver, sourceLines) {
    const raw = (receiver ?? '').trim();
    if (!raw || !sourceLines)
        return false;
    const lastDot = raw.lastIndexOf('.');
    const name = (lastDot >= 0 ? raw.slice(lastDot + 1) : raw).trim();
    if (!/^[A-Za-z_$][\w$]*$/.test(name) || DB_TYPE_NAME.test(name))
        return false;
    // A `this.x` receiver is the class field: read only field declarations
    // (`private backend: CacheBackend;`), not same-named parameters or literals.
    const decl = raw.startsWith('this.')
        ? new RegExp(`^\\s*(?:(?:private|protected|public|readonly|static|declare)\\s+)+${escapeRe(name)}\\s*[?!]?\\s*:\\s*([A-Za-z_$][\\w$]*)\\s*[;=]`)
        : new RegExp(`\\b${escapeRe(name)}\\s*\\??\\s*:\\s*([A-Za-z_$][\\w$]*)\\s*[;,)=]`);
    let typed;
    for (const l of sourceLines) {
        const m = decl.exec(l);
        if (!m)
            continue;
        if (typed !== undefined && typed !== m[1])
            return false; // two declarations disagree
        typed = m[1];
    }
    return typed !== undefined && !DB_TYPE_NAME.test(typed) && !/^(?:any|unknown|object)$/.test(typed);
}
/**
 * is this receiver exactly an HTTP request object (`req`, `request`,
 * `c.req`, `ctx.req`, `ctx.request`, `this.req`)? Hono `c.req.query(key)`,
 * Fastify / Koa `request.query` and friends read a URL parameter; they never
 * run SQL. Only the whole receiver counts: a longer chain through a request
 * object (`req.app.get("db")`, `req.app.locals.em`, `c.env.req`) can still
 * reach a database client.
 */
const REQUEST_OBJECT_RECEIVERS = new Set(['req', 'request', 'c.req', 'ctx.req', 'ctx.request', 'this.req']);
function isRequestObjectReceiver(receiver) {
    return REQUEST_OBJECT_RECEIVERS.has((receiver ?? '').trim());
}
/**
 * cognium-dev#1000 — is this receiver named like a navigation object
 * (`router`, `this.router`, `history`, `navigation`, `navigator`, `nav`)?
 * Used to keep `Array.prototype.push` off the `router.push` open-redirect sink
 * when the receiver's type is unresolved.
 */
function isNavigationReceiverName(receiver) {
    const r = (receiver ?? '').trim();
    if (!r)
        return false;
    const last = r.slice(r.lastIndexOf('.') + 1).replace(/\(\)$/, '');
    return /router|history|navigat|^nav$/i.test(last);
}
/**
 * cognium-dev#985 — JS/TS `Connection.get` carries `allow_unresolved_receiver`,
 * so in-memory `Map` / property-bag `.get()` calls (e.g. `properties.get(prop)`,
 * `memoryCache.get(digest)`) were misclassified as SQL executes. Same class of
 * bug as #358's `/re/.exec` → sql_injection pairing.
 */
/**
 * cognium-dev#900 S2 — the key of a cache write (argument 0) names the viewer
 * (`'mr-title-' + mr.id + '-' + viewer.id`), so each viewer gets their own entry:
 * what one caller wrote is not served to another. An identifier of the key, or
 * its first member, is matched as a whole word against the viewer names below.
 */
const CACHE_VIEWER_KEY_NAMES = new Set([
    'viewer', 'user', 'currentuser', 'userid', 'user_id', 'session', 'sessionid', 'principal', 'account', 'accountid', 'actor', 'actorid',
]);
function cacheKeyNamesViewer(call) {
    const raw = call.arguments.find((a) => a.position === 0)?.expression;
    if (!raw)
        return false;
    // string text is not a name: drop quoted strings, keep only the `${…}` parts of a template
    const key = raw
        .replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, '""')
        .replace(/`(?:\\.|[^`\\])*`/g, (t) => [...t.matchAll(/\$\{([^}]*)\}/g)].map((x) => x[1]).join(' + '));
    for (const m of key.matchAll(/(?<![\w$.'"`])([A-Za-z_$][\w$]*)(?:\s*\.\s*([A-Za-z_$][\w$]*))?/g)) {
        if (CACHE_VIEWER_KEY_NAMES.has(m[1].toLowerCase()))
            return true;
        if (m[1] === 'req' || m[1] === 'request' || m[1] === 'ctx') {
            if (m[2] && CACHE_VIEWER_KEY_NAMES.has(m[2].toLowerCase()))
                return true;
        }
    }
    return false;
}
/**
 * cognium-dev#1509 — the cache sinks model the key/value store contract:
 * `set(key, value[, ttl | options])` (Map, lru-cache, node-cache, keyv,
 * cache-manager), Redis-style `set(key, value, 'EX', ttl)`, and
 * `fetch(key, loader[, options])`. Argument 1 is the cached value only under
 * that contract. A call with four or more arguments whose third argument is
 * not a literal TTL, option token or options object is a project-defined port
 * whose key has several parts (`cache.set(query, tenantId, mode, result, tier)`):
 * argument 1 is another key component. A tainted key part only selects an entry;
 * it does not choose what another caller is served, so it is not a CWE-524 sink.
 */
function cacheCallHasCompositeKey(call) {
    const args = call.arguments ?? [];
    if (args.length < 4)
        return false;
    const third = args.find((a) => a.position === 2)?.expression?.trim() ?? '';
    if (third === '')
        return false;
    const literalOption = /^(?:'[^']*'|"[^"]*"|`[^`$]*`)$/.test(third) || // 'EX', 'PX', 'NX', …
        /^-?\d[\d_]*(?:\.\d+)?(?:\s*[*+]\s*\d[\d_]*)*$/.test(third) || // 60, 60 * 5
        third.startsWith('{') || // { ttl: … }
        /^(?:undefined|null|true|false)$/.test(third);
    return !literalOption;
}
/** cognium-dev#584 / #985 — local Map receiver never passed as a call argument. */
function localMapReceiverDoesNotEscape(lines, recv) {
    const escapeRe = new RegExp(`\\w\\s*\\([^)]*(?<![\\w.])${recv}(?![\\w.])[^)]*\\)`);
    for (const l of lines) {
        if (!escapeRe.test(l))
            continue;
        const stripped = l.replace(new RegExp(`\\b(?:this\\.)?${recv}\\s*\\.\\s*\\w+\\s*\\(`, 'g'), 'X(');
        if (escapeRe.test(stripped))
            return false;
    }
    return true;
}
/** True when `receiver` is declared as `new Map()` / typed Map in this file (#985, #900). */
function isJsMapTypedReceiver(receiver, sourceLines) {
    const raw = (receiver ?? '').trim();
    if (!raw || !sourceLines)
        return false;
    const lastDot = raw.lastIndexOf('.');
    let r = (lastDot >= 0 ? raw.slice(lastDot + 1) : raw).trim();
    if (r.startsWith('#'))
        r = r.slice(1);
    if (!/^[A-Za-z_$][\w$]*$/.test(r))
        return false;
    const n = escapeRe(r);
    const mapCtor = new RegExp(`\\b#?${n}\\s*(?::[^=;]*)?=\\s*new\\s+(?:Weak)?Map\\s*(?:<.*>)?\\s*\\(`);
    const mapType = new RegExp(`\\b#?${n}\\s*\\??\\s*:\\s*(?:Readonly)?(?:Weak)?Map\\s*<`);
    return sourceLines.some(l => mapCtor.test(l) || mapType.test(l));
}
function isInMemoryMapGetReceiver(receiver, sourceLines) {
    const raw = (receiver ?? '').trim();
    if (!raw || !sourceLines)
        return false;
    if (/\.properties$/i.test(raw))
        return true;
    // cognium-dev#997 — a member read (`this.memoryCache`, `ctx.imports`,
    // `fileImport.resolved`, `state().perFileCounters`) is resolved against the
    // declaration of its LAST property name in this file — a class field, an
    // interface/type member or a local — exactly like a bare local. Only a
    // declaration that positively says Map/WeakMap suppresses the sink, so a
    // real `req.db.get(sql)` (no Map-typed `db`) keeps firing.
    const lastDot = raw.lastIndexOf('.');
    let r = (lastDot >= 0 ? raw.slice(lastDot + 1) : raw).trim();
    if (r.startsWith('#'))
        r = r.slice(1);
    if (/^(properties|memoryCache)$/i.test(r))
        return true;
    return isJsMapTypedReceiver(receiver, sourceLines);
}
/**
 * cognium-dev#358 — is this argument a NAMED reference to a function declared
 * in this file? `setTimeout(connect, delay)` is the same benign shape as
 * `setTimeout(() => connect(), delay)`, but `isFunctionCallbackArgument` only
 * recognises the inline forms (it drives off expression text starting with
 * `(` or `function`), so a bare identifier fell through and the CWE-94 sink
 * was emitted — then paired with a method parameter to produce a
 * code_injection finding on a reconnect timer.
 *
 * Resolves the identifier against file-level declarations, the same text-level
 * technique `isRegexReceiver` (#310) uses for regex receivers. Only a bare
 * identifier qualifies, and only when a matching declaration is visible; an
 * identifier with no function-shaped declaration anywhere keeps the sink,
 * because a string-valued variable (`setTimeout(userCode, 0)`) is the genuine
 * implicit-eval shape.
 *
 * KNOWN LIMITATION, measured rather than assumed. The lookup is FILE-WIDE and
 * unscoped, so any declaration of that name anywhere suppresses the sink —
 * including an unrelated one. In minified code that is close to
 * unconditional: the corpus differential for #358 dropped three sinks in
 * vendored minified bundles (`dat.gui.min.js` ×2, `raphael-min.js`) where the
 * argument was actually a callback *parameter*, and the declarations that
 * satisfied this test were unrelated same-letter bindings — `function a(c)`,
 * `var a=function(a,d)`, `function e()`. Those three drops are correct
 * (`defer:function(a){setTimeout(a,0)}` and a requestAnimationFrame polyfill
 * are not code injection), but they are correct by accident.
 *
 * The residual recall cost is a string-valued variable that shares its name
 * with a function declaration in the same file — real shadowing. That is
 * accepted deliberately: the alternative fires on every idiomatic
 * `setTimeout(callbackParam, 0)`, which is what #358 reported. Scoping the
 * lookup to the enclosing function would remove the accident; it needs scope
 * information this text-level check does not have.
 */
function isDeclaredFunctionReference(arg, sourceLines) {
    if (arg.literal !== null && arg.literal !== undefined)
        return false;
    if (!sourceLines)
        return false;
    const name = (arg.expression ?? '').trim();
    if (!/^[A-Za-z_$][\w$]*$/.test(name))
        return false;
    const n = escapeRe(name);
    const decls = [
        // function connect() {}   /   async function connect() {}
        new RegExp(`\\bfunction\\s+${n}\\s*\\(`),
        // const connect = () => / function / async () =>
        new RegExp(`\\b(?:const|let|var)\\s+${n}\\s*=\\s*(?:async\\s+)?(?:function\\b|\\(|[A-Za-z_$][\\w$]*\\s*=>)`),
        // A Promise executor's resolve / reject: `new Promise((r) => setTimeout(r, ms))`,
        // the sleep idiom (dogfood 2026-10-31).
        new RegExp(`\\bnew\\s+Promise\\s*(?:<[^>]*>)?\\s*\\(\\s*(?:async\\s+)?(?:\\(\\s*(?:[A-Za-z_$][\\w$]*\\s*,\\s*)?${n}\\s*[,)]|${n}\\s*=>|function\\s*\\(\\s*(?:[A-Za-z_$][\\w$]*\\s*,\\s*)?${n}\\s*[,)])`),
    ];
    return sourceLines.some(l => decls.some(re => re.test(l)));
}
function isFunctionCallbackArgument(arg) {
    // A string literal sets `literal` to the unquoted value — definitively
    // NOT a function literal.
    if (arg.literal !== null && arg.literal !== undefined)
        return false;
    // Note: `arg.variable` is unreliable for inline function/arrow
    // expressions — `analyzeJSArgument()` extracts the first identifier
    // referenced inside the body (e.g. `console` for
    // `() => console.log()`). We therefore drive detection from the raw
    // `expression` text, which is preserved verbatim for function/arrow
    // forms and starts with `(` (after optional `async `) or `function`.
    const expr = (arg.expression ?? '').trim();
    if (expr.length === 0)
        return false;
    // Arrow function: `() => ...`, `(a, b) => ...`, optionally prefixed
    // with `async `. The leading `async` keyword is the only non-`(` token
    // we need to strip before checking the arrow shape.
    const body = expr.startsWith('async ') ? expr.slice(6).trimStart() : expr;
    if (body.startsWith('('))
        return true;
    // Function expression: `function () { ... }` or `function named() ...`.
    if (/^function\b/.test(body))
        return true;
    return false;
}
/**
 * Scan `sourceLines` backward from `callLine` (1-based) to locate the
 * nearest declaration of `varName`. Returns a `GoLocalDeclResult` capturing
 * the kind of declaration and the type text where applicable.
 *
 * Conservative: only matches a handful of well-defined Go declaration
 * shapes. Anything ambiguous returns `{kind: 'untyped'}` (which the
 * classifier maps to `'unknown'` → keep the sink) or `null` (no match → keep
 * the sink). Stops at the first match per identifier, walking from the call
 * site upward. Window capped at ~50 lines to avoid pathological scans on
 * large files.
 *
 * cognium-dev #148.
 */
function findGoLocalDeclaredType(varName, callLine, sourceLines) {
    if (!varName)
        return null;
    const WINDOW = 50;
    // callLine is 1-based; convert to 0-based and start one line above the call
    const startIdx = Math.max(0, callLine - 2);
    const endIdx = Math.max(0, startIdx - WINDOW);
    // Token-safe identifier embed
    const name = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // `var <name> <Type>`  — type without `=` follow. Type is the rest of the
    // line after the name (trimmed of trailing comment/semicolon).
    const VAR_DECL_RE = new RegExp(`^\\s*var\\s+${name}\\s+([^=\\n][^\\n]*)$`);
    // `var <name> = <Expr>` and `var <name> <Type> = <Expr>` — capture RHS
    const VAR_INIT_RE = new RegExp(`^\\s*var\\s+${name}(?:\\s+[^=\\n]*?)?\\s*=\\s*(.+)$`);
    // `<name> := <Expr>` — short declaration
    const SHORT_INIT_RE = new RegExp(`^\\s*${name}\\s*:=\\s*(.+)$`);
    for (let i = startIdx; i >= endIdx; i--) {
        const raw = sourceLines[i];
        if (raw === undefined)
            continue;
        // Strip trailing line comments (// ...) for cleaner matching, preserving
        // anything inside string literals would require a real lexer — but Go
        // source rarely puts `//` inside strings on declaration lines.
        const line = raw.replace(/\/\/.*$/, '').trimEnd();
        let m = VAR_DECL_RE.exec(line);
        if (m) {
            return { kind: 'typed-decl', text: m[1].trim() };
        }
        m = VAR_INIT_RE.exec(line);
        if (m) {
            return classifyGoRhs(m[1].trim());
        }
        m = SHORT_INIT_RE.exec(line);
        if (m) {
            return classifyGoRhs(m[1].trim());
        }
    }
    return null;
}
/**
 * Map the RHS of a `var <n> = <Expr>` / `<n> := <Expr>` form to a
 * `GoLocalDeclResult`. Only composite literals of a named type are
 * promoted to `typed-init`; anything else (function call, `make(...)`,
 * conversion, untyped composite) is `untyped`.
 */
function classifyGoRhs(rhs) {
    // Strip leading `&` for pointer-to-composite (`&dto{...}`).
    const body = rhs.startsWith('&') ? rhs.slice(1).trimStart() : rhs;
    // `make(...)` allocates an untyped-container value. Even when the
    // type arg is `map[string]interface{}`, the destination is the
    // dangerous untyped shape — treat as ambiguous.
    if (/^make\s*\(/.test(body)) {
        return { kind: 'untyped' };
    }
    // A function/conversion call before any composite literal `(...)`
    // before `{` — e.g. `newDto()`, `*(&d)`, type assertion `x.(T)`.
    // We can't safely infer the type from a call site; bail.
    const parenIdx = body.indexOf('(');
    const braceIdx = body.indexOf('{');
    if (parenIdx >= 0 && (braceIdx < 0 || parenIdx < braceIdx)) {
        return { kind: 'untyped' };
    }
    // Composite literal `TypeTag{...}` — TypeTag is the captured prefix
    // up to the first `{`. Accept named types: `dto`, `pkg.Type`,
    // `[]User`, `map[string]string`, etc.
    if (braceIdx > 0) {
        const tag = body.slice(0, braceIdx).trim();
        if (tag.length > 0) {
            // Reject untyped composite literal forms like
            // `map[string]interface{}{...}` or `[]any{...}`.
            if (/\binterface\s*\{\s*\}/.test(tag))
                return { kind: 'untyped' };
            if (/\bany\b/.test(tag))
                return { kind: 'untyped' };
            return { kind: 'typed-init', text: tag };
        }
    }
    // Unknown shape (conversion, literal, identifier-only RHS) —
    // ambiguous from a safety standpoint. Return `untyped` so the
    // classifier yields `unknown` and the gate keeps the sink.
    return { kind: 'untyped' };
}
/**
 * Classify a `GoLocalDeclResult` into the gate's three-way verdict.
 *
 *   `'safe'`    → destination is a confidently-typed struct/slice/map/pointer.
 *                 Suppress the deserialization sink.
 *   `'unsafe'`  → destination is explicitly untyped (`interface{}`, `any`,
 *                 `map[string]interface{}`). Keep the sink.
 *   `'unknown'` → ambiguous shape. Keep the sink (conservative bias).
 *
 * cognium-dev #148.
 */
function classifyGoDestinationType(decl) {
    if (decl === null)
        return 'unknown';
    if (decl.kind === 'untyped')
        return 'unknown';
    const text = decl.text;
    // Untyped containers: `interface{}`, `any` (standalone token),
    // `map[*]interface{}`. Whole-token match for `any` so `MyAny` /
    // `anything` are not flagged.
    if (/\binterface\s*\{\s*\}/.test(text))
        return 'unsafe';
    if (/\bany\b/.test(text))
        return 'unsafe';
    // Typed shape: named identifier, possibly prefixed/suffixed with
    // `*`, `[]`, `map[K]`, `pkg.`, generic args. As long as it doesn't
    // include the untyped tokens above, treat it as safe.
    return 'safe';
}
/**
 * #456 — true when a Go `fmt.Fprint` / `Fprintf` / `Fprintln` xss sink's
 * writer (arg[0]) does NOT resolve to an `http.ResponseWriter` parameter of
 * the enclosing function. Only the plain identifier form is recognised (`w`,
 * `rw`, `resp`); the signature may wrap, so up to four lines from the nearest
 * preceding `func` are joined before matching. Anything else — a field, a
 * call result, a shadowed name — is treated as not a response writer.
 */
function isGoFprintToNonResponseWriter(call, pattern, language, sourceLines) {
    if (language !== 'go')
        return false;
    if (pattern.type !== 'xss' || pattern.class !== 'fmt')
        return false;
    if (!/^Fprint(?:f|ln)?$/.test(call.method_name))
        return false;
    if (!sourceLines)
        return true;
    const writer = call.arguments.find(a => a.position === 0);
    const name = (writer?.expression ?? '').trim();
    if (!/^[A-Za-z_]\w*$/.test(name))
        return true;
    // Walk up to the nearest enclosing `func` header — a top-level declaration OR
    // an inline closure (`router.GET("/", func(w http.ResponseWriter, …) {`), which
    // is the common handler shape and does not start the line. The first `func`
    // above the call whose parameter list names the writer as an http.ResponseWriter
    // keeps the sink; the first one that does not drops it.
    const rwRe = new RegExp(`\\b${name}\\s+(?:net/)?http\\.ResponseWriter\\b`);
    for (let i = call.location.line - 1; i >= 0; i--) {
        const line = sourceLines[i] ?? '';
        const funcIdx = line.search(/\bfunc\b/);
        if (funcIdx < 0)
            continue;
        // Parameter list is between this `func` and the opening brace of its body,
        // which may be a few lines down when the signature wraps.
        const header = sourceLines.slice(i, i + 4).join(' ');
        const brace = header.indexOf('{');
        const params = header.slice(funcIdx, brace >= 0 ? brace : header.length);
        if (rwRe.test(params))
            return false; // writer is this scope's ResponseWriter
        // A named function that does not take the writer: the name is not a
        // response writer here. An inline closure that does not either — keep
        // climbing, an outer scope may still bind it.
        if (/^\s*func\b/.test(line))
            return true;
    }
    return true;
}
/**
 * JDK types whose `getOutputStream()` is an outbound channel (a remote server,
 * a peer socket, a child process) rather than the servlet response.
 */
const JAVA_OUTBOUND_STREAM_OWNERS = 'HttpURLConnection|HttpsURLConnection|URLConnection|JarURLConnection|Socket|SSLSocket|Process';
/**
 * #671 — true when a Java xss sink is `<base>.getOutputStream().<write>(...)`
 * and `<base>` is declared in this file as a `URLConnection` / `Socket` /
 * `Process` (or the chain is `….openConnection().getOutputStream()`). Bytes
 * written there leave for another host or process; nothing is rendered in the
 * requester's browser. Positive evidence only: an unresolved base keeps the
 * sink.
 */
function isJavaOutboundOutputStreamWrite(call, pattern, language, sourceLines) {
    if (language !== 'java' || pattern.type !== 'xss')
        return false;
    const receiver = (call.receiver ?? '').replace(/\s+/g, '');
    if (!receiver.endsWith('.getOutputStream()'))
        return false;
    if (/\.openConnection\(\)\)?\.getOutputStream\(\)$/.test(receiver))
        return true;
    const m = receiver.match(/^\(?([A-Za-z_]\w*)\)?\.getOutputStream\(\)$/);
    if (!m || !sourceLines)
        return false;
    const declRe = new RegExp(`\\b(?:[\\w.]+\\.)?(?:${JAVA_OUTBOUND_STREAM_OWNERS})\\s+${m[1]}\\s*[=;,)]`);
    // Nearest declaration above the call wins; a re-declaration with another
    // type (shadowing) stops the walk.
    // `var x = …` (inferred type) also shadows, and its type is unknown here.
    const anyDeclRe = new RegExp(`\\b(?:[A-Z][\\w.<>,\\[\\]]*|var)\\s+${m[1]}\\s*[=;,)]`);
    for (let i = call.location.line - 1; i >= 0; i--) {
        // Strip string literals, `//` comments and `/* … */` block comments so a
        // commented-out declaration cannot match either regex.
        const line = (sourceLines[i] ?? '')
            .replace(/"(?:[^"\\]|\\.)*"/g, '""')
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/\/\/.*$/, '');
        if (declRe.test(line))
            return true;
        if (anyDeclRe.test(line))
            return false;
    }
    return false;
}
/**
 * Gate for Go `json.Unmarshal(data, &dst)` / `json.NewDecoder(r).Decode(&dst)`
 * deserialization (CWE-502) sinks. Returns `true` when the destination is a
 * provably typed value (concrete struct, typed slice/map, pointer to named
 * type) — Go's encoding/json package can only populate the declared fields
 * of the destination type and cannot instantiate attacker-chosen gadgets
 * the way Python pickle / Java native serialization can. Returns `false`
 * for untyped (`interface{}`, `any`, `map[string]interface{}`) and any
 * unresolvable shape (conservative bias).
 *
 * IR shape notes:
 *  - For `json.Unmarshal(data, &d)` the destination is arg[1].
 *  - For `dec.Decode(&d)` the destination is arg[0].
 *  - `arg.variable` is null for `&d` (unary-expression form) on the Go
 *    plugin, so destination-name extraction reads the raw `expression`
 *    text (`&d`, `&dto{...}`, etc.) via regex.
 *  - Per-local declared types are not present in `DFGDef`; this helper
 *    therefore walks `sourceLines` backward to locate the variable's
 *    declaration.
 *
 * cognium-dev #148.
 */
function isSafeGoJsonUnmarshalCall(call, pattern, language, sourceLines) {
    if (language !== 'go')
        return false;
    if (pattern.type !== 'deserialization')
        return false;
    if (!sourceLines)
        return false;
    const method = call.method_name;
    let destPos;
    if (method === 'Unmarshal' && pattern.class === 'json') {
        destPos = 1;
    }
    else if (method === 'Decode' && pattern.class === 'Decoder') {
        destPos = 0;
    }
    else {
        return false;
    }
    const destArg = call.arguments.find(a => a.position === destPos);
    if (!destArg)
        return false;
    const expr = (destArg.expression ?? '').trim();
    if (expr.length === 0)
        return false;
    // Pointer-to-composite-literal: `&dto{...}` — type is captured directly
    // from the expression text without needing a backward scan.
    if (expr.startsWith('&')) {
        const inner = expr.slice(1).trimStart();
        const compIdx = inner.indexOf('{');
        if (compIdx > 0) {
            const decl = { kind: 'typed-init', text: inner.slice(0, compIdx).trim() };
            return classifyGoDestinationType(decl) === 'safe';
        }
        // Bare `&<ident>` — fall through to varname lookup.
        const m = /^&([A-Za-z_]\w*)$/.exec(expr);
        if (!m)
            return false;
        const varName = m[1];
        const decl = findGoLocalDeclaredType(varName, call.location.line, sourceLines);
        return classifyGoDestinationType(decl) === 'safe';
    }
    // Bare identifier `d` — Decoder/Decode pointer-typed param, or pointer
    // already bound. Look up its declaration.
    const idMatch = /^([A-Za-z_]\w*)$/.exec(expr);
    if (idMatch) {
        const decl = findGoLocalDeclaredType(idMatch[1], call.location.line, sourceLines);
        return classifyGoDestinationType(decl) === 'safe';
    }
    return false;
}
/**
 * #147 — Jinja2 safe render-context.
 *
 * The cross-file taint walker (resolution/cross-file.ts) paints a path
 * whenever a tainted variable name appears anywhere in
 * `call.arguments[].expression` on a sink line — the sink config's
 * `arg_positions: [0]` is not honoured at that layer. Jinja2's
 * `render(...)` / `render_template_string(...)` accept the dangerous
 * template string at position 0 and a benign auto-escaped context at
 * positions 1+ / kwargs; when the tainted variable enters only via the
 * context the engine still emits an XSS / SSTI path.
 *
 * This gate suppresses the sink emission for three exact shapes whose
 * template SOURCE is a single quoted string literal:
 *
 *   render_template_string("<literal>", **context)
 *   Template("<literal>")               (jinja2 constructor)
 *   Template("<literal>").render(**ctx) (chained render)
 *
 * Tainted-template-source variants (concat, identifier, function call,
 * f-string) keep the sink — those are real SSTI/XSS.
 *
 * Out of scope: `Markup(...)` / `mark_safe(...)` / `format_html(...)`
 * are explicit "trust this as safe HTML" markers; tainted args there
 * ARE real XSS and the method-name allowlist below excludes them.
 */
const TEMPLATE_LITERAL_RECEIVER_RE = /^Template\(\s*(?:"[^"\\]*"|'[^'\\]*')\s*\)$/;
// #219 — Jinja Environment autoescape detection.
// Matches `Environment(...autoescape=True...)` or
// `Environment(...autoescape=select_autoescape(...)...)` anywhere in the
// file. Autoescape=True and select_autoescape both cause Jinja to HTML-
// escape context values at render time, so tainted context is safe.
const JINJA_AUTOESCAPE_TRUE_RE = /\bEnvironment\s*\([^)]*\bautoescape\s*=\s*True\b/;
const JINJA_SELECT_AUTOESCAPE_RE = /\bEnvironment\s*\([^)]*\bautoescape\s*=\s*select_autoescape\s*\(/;
// Presence of Environment(...autoescape=False...) disables the gate to
// avoid masking real FPs where both a safe and unsafe env coexist.
const JINJA_AUTOESCAPE_FALSE_RE = /\bEnvironment\s*\([^)]*\bautoescape\s*=\s*False\b/;
function fileHasSafeJinjaEnvironment(sourceLines) {
    if (!sourceLines || sourceLines.length === 0)
        return false;
    const text = sourceLines.join('\n');
    if (JINJA_AUTOESCAPE_FALSE_RE.test(text))
        return false;
    return (JINJA_AUTOESCAPE_TRUE_RE.test(text) ||
        JINJA_SELECT_AUTOESCAPE_RE.test(text));
}
function isSafeJinjaRenderCall(call, pattern, language, sourceLines) {
    if (language !== 'python')
        return false;
    if (pattern.type !== 'xss' && pattern.type !== 'code_injection')
        return false;
    const method = call.method_name;
    // Case A: render_template_string(literal, **context).
    if (method === 'render_template_string') {
        const arg0 = call.arguments.find(a => a.position === 0);
        return typeof arg0?.literal === 'string';
    }
    // Case B: Template(literal) / from_string(literal) — direct constructor
    // sinks for jinja2 templates.
    if (method === 'Template' || method === 'from_string') {
        const arg0 = call.arguments.find(a => a.position === 0);
        return typeof arg0?.literal === 'string';
    }
    // Case C: Template(literal).render(**context) — chained.
    // The render() call carries the Template(...) source in its receiver
    // string verbatim; accept only the strict literal shape (no operators,
    // no identifiers, no nested calls inside the parens).
    if (method === 'render') {
        const receiver = (call.receiver ?? '').trim();
        if (TEMPLATE_LITERAL_RECEIVER_RE.test(receiver))
            return true;
        // Case D (#219) — `env.get_template(...).render(**ctx)` or
        // `template.render(**ctx)` where the file constructs a jinja2
        // Environment with autoescape enabled (True or select_autoescape).
        // Jinja escapes context values at render time in that mode, so the
        // tainted context arg does NOT produce XSS/SSTI. The gate is
        // whole-file: any Environment(autoescape=False) elsewhere in the
        // file disables it, preserving recall on mixed shapes.
        if (fileHasSafeJinjaEnvironment(sourceLines))
            return true;
    }
    return false;
}
/**
 * cognium-dev#629 — `res.status(400).end()` writes nothing. The call still
 * matched the Express `Response.end` XSS sink (`arg_positions: [0]`), and a
 * sibling call on the same line (`.test(name)`) then supplied argument 0, so
 * the guard variable was reported as flowing into `.end()`.
 *
 * A response writer is an XSS sink only when one of its dangerous argument
 * positions is actually present. `res.end(name)` and `res.send(html)` keep
 * the sink; a zero-argument `.end()` / `.send()` / `.write()` does not.
 * Scoped to the `class: 'Response'` XSS rows so receiver-carried sinks
 * (an argument-less `ExecuteReader()`) stay untouched.
 */
function isArgumentlessJsResponseWriter(call, pattern, language) {
    if (pattern.type !== 'xss' || pattern.class !== 'Response')
        return false;
    if (language !== 'javascript' && language !== 'typescript')
        return false;
    const positions = pattern.arg_positions;
    if (!positions || positions.length === 0)
        return false;
    const argc = call.arguments?.length ?? 0;
    return positions.every((pos) => pos >= argc);
}
/**
 * Find taint sinks in method calls.
 * Deduplicates sinks at the same location+line+cwe, keeping highest confidence.
 */
function findSinks(calls, patterns, typeHierarchy, language, sourceLines, types, jsBindings) {
    // #254 T2#7: pre-filter patterns by language once at function entry.
    // Previously the same language check ran inside `matchesSinkPattern`
    // for every `(call, pattern)` pair. The check is left in place there
    // as defence-in-depth for any other future caller; on this call path
    // pre-filtering means we never construct those pairs to begin with.
    const patternsForLanguage = language === undefined
        ? patterns
        : patterns.filter((p) => sinkPatternAppliesTo(p, language));
    // Use a map to deduplicate by location+line+cwe
    const sinkMap = new Map();
    for (const call of calls) {
        for (const pattern of patternsForLanguage) {
            const patternMatches = matchesSinkPattern(call, pattern, typeHierarchy, language) ||
                (jsBindings !== undefined && jsModuleBindingMatches(call, pattern, jsBindings)) ||
                (pattern.type === 'cache_poisoning' &&
                    pattern.class === 'Map' &&
                    pattern.method === 'set' &&
                    isJsMapTypedReceiver(call.receiver, sourceLines));
            if (patternMatches) {
                // Shared-cache writes only — drop function-local Maps that never escape (#900 S1).
                if (pattern.type === 'cache_poisoning' &&
                    pattern.class === 'Map' &&
                    call.receiver &&
                    sourceLines &&
                    isJsMapTypedReceiver(call.receiver, sourceLines)) {
                    const raw = call.receiver.trim();
                    const lastDot = raw.lastIndexOf('.');
                    const recv = (lastDot >= 0 ? raw.slice(lastDot + 1) : raw).trim();
                    // Top-level binding only — indented `const x = new Map()` inside a function is local.
                    const moduleScope = sourceLines.some((l) => new RegExp(`^(?:export\\s+)?(?:const|let|var)\\s+${recv}\\s*=`).test(l));
                    if (!moduleScope && localMapReceiverDoesNotEscape(sourceLines, recv)) {
                        continue;
                    }
                }
                // A cache entry keyed by the viewer is per viewer, not shared (#900 S2 key shape).
                if (pattern.type === 'cache_poisoning' && cacheKeyNamesViewer(call)) {
                    continue;
                }
                // Argument 1 of a composite-key cache port is a key part, not the cached value (#1509).
                if (pattern.type === 'cache_poisoning' && cacheCallHasCompositeKey(call)) {
                    continue;
                }
                // Skip parameterized queries (safe pattern for SQL injection)
                if (isParameterizedQueryCall(call, pattern)) {
                    continue;
                }
                // JS/TS: a query sink called with no arguments has no query text to
                // carry (`collection.find().exec()`, an RxDB / Mongoose query being
                // run). Its query was built earlier, where the builder call is the
                // sink.
                if ((language === 'javascript' || language === 'typescript') &&
                    (pattern.type === 'sql_injection' || pattern.type === 'nosql_injection') &&
                    call.arguments.length === 0 &&
                    pattern.arg_positions.every((p) => p >= 0)) {
                    continue;
                }
                // Skip a bound-parameter call on an import-gated SQL API: arg 0 is
                // an array/object literal (`stmt.execute([v])`, `executeNamed({…})`
                // on a prepared statement) or the receiver was assigned from
                // `.prepare(...)` in this file. Values bound to a prepared statement
                // are parameters, not SQL text.
                if (isBoundParameterCall(call, pattern, sourceLines)) {
                    continue;
                }
                // Skip Python subprocess.* calls in safe shape: list arg[0] without
                // shell=True. Python invokes execve() directly with no shell
                // interpolation, so tainted list elements can never escape into
                // shell metacharacters. cognium-dev #48 pt1.
                if (isSafePythonSubprocessCall(call, pattern, language)) {
                    continue;
                }
                // Skip Go exec.Command/CommandContext calls in safe shape: arg[0]
                // (program) is a non-shell string literal. Go invokes execve()
                // directly so subsequent argv elements cannot escape into shell
                // metacharacters. Preserves Sprint 23 #53 shell-shape recall
                // (sh/bash/zsh/etc.) while restoring fixed-argv precision.
                // cognium-dev #102 FP-25.
                if (isSafeGoExecCommandCall(call, pattern, language)) {
                    continue;
                }
                // Skip Rust Command::new("prog").arg/args/spawn/output calls in
                // safe shape: program literal is a non-shell binary. Rust invokes
                // execvp() directly so subsequent argv elements cannot escape into
                // shell metacharacters. cognium-dev #115 FP-21.
                if (isSafeRustCommandCall(call, pattern, language)) {
                    continue;
                }
                // Skip JS/TS spawn/spawnSync/execFile/execFileSync calls in safe
                // shape: program literal is a non-shell binary. Node child_process
                // invokes execve() directly so subsequent argv elements cannot
                // escape into shell metacharacters. cognium-dev #187 Sprint 54.
                if (isSafeJSChildProcessCall(call, pattern, language)) {
                    continue;
                }
                // Skip C# `Process.Start(constNonShellExe, arguments)` argv calls —
                // a non-shell executable receives the arguments directly (no shell),
                // so tainted arguments cannot inject a command. cognium-ai#328.
                if (isSafeCSharpProcessStartCall(call, pattern, language, sourceLines)) {
                    continue;
                }
                // Skip `serde_json::from_*` parses whose declared target is
                // `serde_json::Value` — a data-only parse, not CWE-502. #674.
                if (isRustSerdeJsonValueParse(call, pattern, language, sourceLines)) {
                    continue;
                }
                // Skip C# SSRF sinks dominated by an inline exact-equality host
                // allowlist (`if (host == "c") sink` / `if (host != "c") return; sink`).
                // cognium-ai#328 shape 1.
                if (isCSharpSsrfHostAllowlistGuarded(call, pattern, language, sourceLines)) {
                    continue;
                }
                // Skip typed deserialization overloads where the target type is a
                // compile-time class literal (e.g. `ObjectMapper.readValue(json,
                // User.class)`). Jackson/Gson/FastJson cannot deserialize arbitrary
                // gadgets when the type is fixed; the dangerous shape is the untyped
                // 1-arg form or a dynamic-class second arg (`Class.forName(x)`).
                if (pattern.safe_if_class_literal_at !== undefined &&
                    argIsClassLiteral(call, pattern.safe_if_class_literal_at, types)) {
                    continue;
                }
                // Skip parameterised SQL query overloads whose SQL is a compile-time
                // string literal (e.g. `JdbcTemplate.queryForObject("SELECT ... WHERE
                // id = ?", args, RowMapper)`) — `?` placeholders are bound by the
                // driver, so a literal at the query position cannot carry taint.
                // Non-literal overloads (variable, concat, `String.format`) still
                // match. Added 3.153.0 (cognium-dev #233).
                if (pattern.safe_if_string_literal_at !== undefined &&
                    argIsStringLiteral(call, pattern.safe_if_string_literal_at)) {
                    continue;
                }
                // #502 — the `(Stream)` overload of a path-taking constructor is not a
                // path sink. Positive-evidence only, so an unrecognised argument still
                // matches and no existing detection is lost.
                if (pattern.safe_if_stream_arg_at !== undefined &&
                    argIsStreamExpression(call, pattern.safe_if_stream_arg_at)) {
                    continue;
                }
                // A context in a sqlx destination slot: another library's `Get`.
                if (pattern.safe_if_context_arg_at !== undefined &&
                    argIsContextExpression(call, pattern.safe_if_context_arg_at)) {
                    continue;
                }
                // #129 — CWE-78 receiver-class allowlist gate.
                // Suppress command_injection emissions on receivers known NOT
                // to invoke OS commands. Constructors check method_name (which
                // equals the class being constructed). Non-constructor calls
                // check receiver_type only when statically resolved;
                // unresolved receivers fall through to preserve recall for
                // dynamic-language module-binding calls (child_process.exec,
                // subprocess.run, os/exec.Command).
                if (pattern.type === 'command_injection') {
                    if (call.is_constructor) {
                        if (!CWE_78_RECEIVER_ALLOWLIST.has(call.method_name)) {
                            continue;
                        }
                    }
                    else {
                        const receiverClass = call.receiver_type;
                        if (receiverClass && !CWE_78_RECEIVER_ALLOWLIST.has(receiverClass)) {
                            continue;
                        }
                    }
                }
                // #152 / #188 — setInterval/setTimeout/setImmediate CWE-94 only
                // applies when arg[0] is a string (the implicit-eval shape). A
                // function/arrow-function callback at arg[0] is the common, benign
                // form. Drop the sink emission in that case so taint flow doesn't
                // fabricate a code_injection finding on `setInterval(() => tick(), 80)`
                // or `setImmediate(cb)`. (Sprint 55 adds setImmediate to the gate.)
                if (pattern.type === 'code_injection' &&
                    (call.method_name === 'setInterval' ||
                        call.method_name === 'setTimeout' ||
                        call.method_name === 'setImmediate')) {
                    const firstArg = call.arguments.find(a => a.position === 0);
                    if (firstArg &&
                        (isFunctionCallbackArgument(firstArg) ||
                            isDeclaredFunctionReference(firstArg, sourceLines))) {
                        continue;
                    }
                }
                // cognium-dev #310 (from cognium-ai#195) — the classless `exec`
                // CWE-78 sink exists to catch destructured `child_process.exec`, but
                // `RegExp.prototype.exec` shares the name. A receiver that is a regex
                // literal (`/re/.exec(x)`), a `new RegExp(...)` expression, or a
                // variable bound to either in this file is a pattern match, not a
                // shell. Scoped to JS/TS so Java `Runtime.exec` is untouched.
                // cognium-dev#358 — a DOM assignment whose right-hand side is
                // provably literal is not an xss sink. The JS extractor emits a
                // synthetic CallInfo for `el.innerHTML = <rhs>`, which matches the
                // configured `innerHTML` method sink, so a fully static assignment
                // was reported and then paired with whatever source the file carried.
                // `cssText` came only from the line scan in LanguageSourcesPass and so
                // was fixed there; `innerHTML` has BOTH paths and needs both guards.
                if (pattern.type === 'xss' &&
                    (language === 'javascript' || language === 'typescript') &&
                    DOM_ASSIGNMENT_SINK_METHODS.has(call.method_name) &&
                    call.arguments.length > 0) {
                    const rhs = call.arguments.find(a => a.position === 0);
                    if (rhs && isProvablyLiteralExpression(rhs.expression ?? '')) {
                        continue;
                    }
                }
                // cognium-dev#629 — no-argument response writers are not XSS sinks.
                if (isArgumentlessJsResponseWriter(call, pattern, language)) {
                    continue;
                }
                // cognium-dev#1000 — the Next.js `router.push` / `router.replace`
                // CWE-601 entries (class `router`) were reached through the
                // receiver-name heuristic, which accepts any short receiver that is a
                // substring of `router` (`out`, `rout…`). `out.push(x)` on an array is
                // the common case. With no resolved receiver type, require the
                // receiver's last name to actually be a router / history / navigation
                // object; a resolved type (`useRouter()`) is matched before this point.
                if (pattern.type === 'open_redirect' &&
                    (language === 'javascript' || language === 'typescript') &&
                    (call.method_name === 'push' || call.method_name === 'replace') &&
                    (pattern.class ?? '').toLowerCase() === 'router' &&
                    !call.receiver_type &&
                    !call.receiver_type_fqn &&
                    !isNavigationReceiverName(call.receiver)) {
                    continue;
                }
                // cognium-dev#358 extends this to `sql_injection`: the JS/TS
                // `Connection.exec` CWE-89 entry carries `allow_unresolved_receiver`,
                // and a regex literal IS an unresolved receiver, so `/re/.exec(url)`
                // matched as a SQL execute. Same receiver test, both sink types — the
                // command_injection half was fixed in #310 and the SQL half was left,
                // which is why cognium-ai saw the CWE-78 row disappear and the CWE-89
                // row stay.
                if ((pattern.type === 'command_injection' || pattern.type === 'sql_injection') &&
                    call.method_name === 'exec' &&
                    (language === 'javascript' || language === 'typescript') &&
                    isRegexReceiver(call.receiver, sourceLines)) {
                    continue;
                }
                // `query` on a request object reads a URL parameter
                // (Hono `c.req.query(key)`); it is a source, never a SQL execute.
                // Covers the classless `query` sink (its safe-receiver list compares
                // the whole receiver, so `c.req` slipped past `req`) and the
                // `Client` / `Pool` / `Connection` rows.
                if (pattern.type === 'sql_injection' &&
                    call.method_name === 'query' &&
                    (language === 'javascript' || language === 'typescript') &&
                    isRequestObjectReceiver(call.receiver)) {
                    continue;
                }
                if (pattern.type === 'sql_injection' &&
                    call.method_name === 'get' &&
                    pattern.class === 'Connection' &&
                    (language === 'javascript' || language === 'typescript') &&
                    (isInMemoryMapGetReceiver(call.receiver, sourceLines) ||
                        isTypedNonDbReceiver(call.receiver, sourceLines))) {
                    continue;
                }
                // Dogfood 2026-10-31: the same Map evidence holds for every `.get`
                // sink, not just SQL — `tps.get(path)` with `tps: ReadonlyMap<…>`
                // matched `https.get` (SSRF) through the receiver-name heuristic.
                if (call.method_name === 'get' &&
                    (language === 'javascript' || language === 'typescript') &&
                    isInMemoryMapGetReceiver(call.receiver, sourceLines)) {
                    continue;
                }
                // cognium-dev #311 (from cognium-ai#196) — Python's classless
                // `compile` CWE-94 sink models the builtin `compile(src, name, mode)`.
                // Any `<receiver>.compile(...)` is a library method instead
                // (`re.compile`, `workflow.compile`, `jinja_env.compile`) and cannot
                // execute the argument. Only the bare builtin (or an explicit
                // `builtins.compile`) keeps the sink; `re.compile` has its own
                // `redos` sink so nothing is lost there.
                if (pattern.type === 'code_injection' &&
                    language === 'python' &&
                    call.method_name === 'compile' &&
                    call.receiver &&
                    call.receiver !== 'builtins') {
                    continue;
                }
                // #148 — Go json.Unmarshal(data, &typedStruct) and
                // json.NewDecoder(...).Decode(&typedStruct) are safe when the
                // destination is a concrete typed value (typed struct, typed map,
                // pointer to named type). The Go encoding/json package can only
                // populate the declared fields of the destination type; it cannot
                // instantiate attacker-chosen gadgets the way Python pickle or
                // Java native deserialization can. Drop the sink emission for
                // confidently-typed destinations; keep it for untyped
                // (interface{}, any, map[string]interface{}) and unresolvable
                // shapes.
                if (isSafeGoJsonUnmarshalCall(call, pattern, language, sourceLines)) {
                    continue;
                }
                // #456 — Go fmt.Fprint*(writer, …) is xss only when the writer is the
                // enclosing handler's http.ResponseWriter. Any other writer (stderr,
                // a file, a buffer) keeps the CWE-134 format_string sink and nothing
                // else. Unresolvable writers are dropped: an xss finding that names
                // the wrong sphere is worse than the low-confidence escape it
                // replaces.
                if (isGoFprintToNonResponseWriter(call, pattern, language, sourceLines)) {
                    continue;
                }
                // #671 — `conn.getOutputStream().write(...)` on an outbound
                // URLConnection / Socket / Process writes to a remote peer or child
                // process, not to the HTTP response. Not xss.
                if (isJavaOutboundOutputStreamWrite(call, pattern, language, sourceLines)) {
                    continue;
                }
                // #147 — Jinja2 safe render-context. Template("literal").render(**ctx)
                // and render_template_string("literal", **ctx) and Template("literal")
                // alone are safe: the template SOURCE is a constant string and Jinja2
                // auto-escapes context values by default. Tainted-template-source
                // variants (concat, identifier, function call) keep the sink.
                if (isSafeJinjaRenderCall(call, pattern, language, sourceLines)) {
                    continue;
                }
                const location = formatCallLocation(call);
                // Column disambiguates multiple constructor sinks on one line (e.g.
                // `new File(new File(parent), child)` — cognium-dev#590).
                const key = `${location}:${call.location.line}:${call.location.column}:${pattern.cwe}`;
                const confidence = calculateSinkConfidence(call, pattern);
                const existing = sinkMap.get(key);
                if (!existing || confidence > existing.confidence) {
                    // Reduce fully-qualified receiver types to their simple-name tail
                    // so downstream consumers (SinkSemanticsPass — cognium-dev #139)
                    // can key the registry on `<SimpleClass>#<method>` without
                    // per-repo package variance. Unresolved receivers leave the
                    // field undefined; the registry then falls through.
                    const receiverType = call.receiver_type;
                    const simpleClass = receiverType
                        ? receiverType.split('.').pop() || undefined
                        : undefined;
                    sinkMap.set(key, {
                        type: pattern.type,
                        cwe: pattern.cwe,
                        location,
                        line: call.location.line,
                        callColumn: call.location.column,
                        confidence,
                        method: call.method_name,
                        argPositions: pattern.arg_positions,
                        class: simpleClass,
                    });
                }
            }
        }
    }
    const result = Array.from(sinkMap.values());
    if (sourceLines) {
        for (const s of result) {
            s.code = sourceLines[s.line - 1]?.trim();
        }
    }
    return result;
}
/**
 * Check if a call matches a source pattern.
 */
function matchesSourcePattern(call, pattern, language, types, imports) {
    // Method-based matching
    if (pattern.method) {
        if (call.method_name !== pattern.method) {
            return false;
        }
        // If class is specified, check receiver
        if (pattern.class && pattern.class !== 'constructor') {
            // Prefer IR-resolved receiver type when available (Java/TS plugins).
            if (call.receiver_type && call.receiver_type === pattern.class) {
                // resolved type matches — accept
            }
            else if (call.receiver_type &&
                call.receiver_type.includes('.') &&
                call.receiver_type.endsWith('.' + pattern.class)) {
                // FQN receiver (e.g. org.owasp…SeparateClassRequest) matches short pattern class
            }
            else if (call.receiver_type_fqn && call.receiver_type_fqn.endsWith('.' + pattern.class)) {
                // FQN tail matches
            }
            else if (!call.receiver) {
                // Bare function call: accept when import resolution produced a fully
                // qualified target whose tail is `<pattern.class>.<pattern.method>`.
                // Handles Python `from urllib.request import urlopen; urlopen(x)`
                // where `call.resolution.target === 'urllib.request.urlopen'`.
                const target = call.resolution?.target;
                const expectedTail = `${pattern.class}.${pattern.method}`;
                if (pattern.class === 'fs' && (language === 'javascript' || language === 'typescript')) {
                    // A function imported from the Node `fs` modules resolves to `fs.*`
                    // so its path argument is a sink; what it reads is not a new source.
                    return false;
                }
                else if (target && (target === expectedTail || target.endsWith('.' + expectedTail))) {
                    // Resolved bare-import alias matches the class-qualified pattern.
                }
                else {
                    // A bare function call with no receiver can never match a class-qualified method.
                    // Without this guard, ANY call named `get()` matches ALL Map/HashMap/Properties
                    // patterns, producing false positives for unrelated local functions (e.g. a
                    // metric helper `const get = (name) => acc.find(...)`).
                    return false;
                }
            }
            else if (language === 'java' &&
                types &&
                imports &&
                call.receiver &&
                pattern.class &&
                javaWikiTagInheritedContextReceiver(call.receiver, pattern.class, call, types, imports)) {
                // JSPWiki tag handler inherited m_wikiContext (cognium-dev#624)
            }
            else if (language === 'java' &&
                pattern.type === 'db_input' &&
                pattern.class === 'ResultSet' &&
                call.receiver_type &&
                call.receiver_type !== 'var' &&
                !/(?:ResultSet|RowSet)$/.test(call.receiver_type)) {
                // A receiver declared as another type is not a database read:
                // `JSONObject result; result.getString("path")` matched `ResultSet`
                // by its name only and seeded JSON field reads as db_input. Only the
                // ResultSet rows: a `JedisCluster` is not a `Jedis` subtype by name.
                // `var result = new JSONObject()` now carries its initializer type
                // (cognium-dev#1447, #1454). A `var` local whose initializer type is
                // unknown keeps the name match.
                return false;
            }
            else if (!receiverMightBeClass(call.receiver, pattern.class)) {
                // The receiver might be a variable name, not the class name
                // For now, we do a simple match - in a full implementation,
                // we'd need type inference
                return false;
            }
        }
        // cognium-dev #920 — JS plugin Express request accessors (query/body/params/
        // headers/cookies) ship as classless return_tainted method sources. Without a
        // receiver guard, `db.query(...)`, `logger.info(body)`, etc. register as HTTP
        // sources and pair with SQL sinks on the same line. User input still flows via
        // `req.query` / `request.body` property patterns in DEFAULT_SOURCES.
        if (!pattern.class &&
            pattern.return_tainted &&
            pattern.method &&
            (language === 'javascript' || language === 'typescript')) {
            const expressRequestAccessors = new Set(['query', 'body', 'params', 'headers', 'cookies']);
            if (expressRequestAccessors.has(pattern.method)) {
                const recv = call.receiver?.toLowerCase() ?? '';
                if (recv !== 'req' && recv !== 'request' && recv !== 'ctx') {
                    return false;
                }
            }
        }
        return pattern.return_tainted === true;
    }
    return false;
}
const JS_SOURCE_PATTERN_CACHE = new WeakMap();
// Fallback hardcoded patterns — compiled exactly once at module load.
const JS_FALLBACK_COMPILED = (() => {
    const bases = [
        { base: 'req\\.params', sourceType: 'http_param' },
        { base: 'req\\.query', sourceType: 'http_param' },
        { base: 'req\\.body', sourceType: 'http_body' },
        { base: 'req\\.headers', sourceType: 'http_header' },
        { base: 'req\\.cookies', sourceType: 'http_cookie' },
        { base: 'req\\.url', sourceType: 'http_path' },
        { base: 'req\\.path', sourceType: 'http_path' },
        { base: 'req\\.originalUrl', sourceType: 'http_path' },
        { base: 'req\\.file', sourceType: 'file_input' },
        { base: 'req\\.files', sourceType: 'file_input' },
        { base: 'request\\.params', sourceType: 'http_param' },
        { base: 'request\\.query', sourceType: 'http_param' },
        { base: 'request\\.body', sourceType: 'http_body' },
        { base: 'request\\.headers', sourceType: 'http_header' },
        { base: 'process\\.env', sourceType: 'env_input' },
        { base: 'process\\.argv', sourceType: 'io_input' },
        { base: 'ctx\\.query', sourceType: 'http_param' },
        { base: 'ctx\\.params', sourceType: 'http_param' },
        { base: 'ctx\\.request', sourceType: 'http_body' },
    ];
    const exact = [];
    const contained = [];
    for (const { base, sourceType } of bases) {
        exact.push({ pattern: new RegExp(`^${base}\\b`), sourceType });
        contained.push({ pattern: new RegExp(`\\b${base}\\b`), sourceType });
    }
    return { exact, contained };
})();
function compileJsSourcePatterns(sourcePatterns) {
    const cached = JS_SOURCE_PATTERN_CACHE.get(sourcePatterns);
    if (cached)
        return cached;
    const exact = [];
    const contained = [];
    // Names are matched literally, and `(?<![\w$])` stands in for `\b` so an object
    // that starts with `$` (Vue's `$route`) still matches after `this.`.
    const escape = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const sp of sourcePatterns) {
        if (sp.property && sp.object && sp.property_tainted) {
            const member = `${escape(sp.object)}\\.${escape(sp.property)}\\b`;
            exact.push({
                pattern: new RegExp(`^${member}`),
                sourceType: sp.type,
            });
            contained.push({
                pattern: new RegExp(`(?<![\\w$])${member}`),
                sourceType: sp.type,
            });
        }
    }
    const compiled = { exact, contained };
    JS_SOURCE_PATTERN_CACHE.set(sourcePatterns, compiled);
    return compiled;
}
/**
 * Check if a call's arguments contain tainted Express/Node.js property access patterns.
 * This handles patterns like req.params.id, req.query.name, req.body.data
 * Also handles binary expressions like 'str' + req.params.id
 */
function isJavaScriptTaintedArgument(argExpression, sourcePatterns) {
    // H1 (#254 3.171.0): compile once and reuse. See CompiledJsSourcePatterns.
    let compiled;
    if (sourcePatterns && sourcePatterns.length > 0) {
        compiled = compileJsSourcePatterns(sourcePatterns);
        // If the supplied array yielded no property-based patterns, fall back
        // to the hardcoded set (preserves prior behavior).
        if (compiled.exact.length === 0) {
            compiled = JS_FALLBACK_COMPILED;
        }
    }
    else {
        compiled = JS_FALLBACK_COMPILED;
    }
    // First check exact patterns (direct argument like req.params.id)
    for (const { pattern, sourceType } of compiled.exact) {
        if (pattern.test(argExpression)) {
            return { isTainted: true, sourceType };
        }
    }
    // Then check contained patterns (binary expressions like 'str' + req.params.id)
    for (const { pattern, sourceType } of compiled.contained) {
        if (pattern.test(argExpression)) {
            return { isTainted: true, sourceType };
        }
    }
    return { isTainted: false, sourceType: null };
}
/**
 * Receivers that are known NOT to be dangerous for a given method name.
 *
 * This prevents classless sink patterns (e.g. generic "exec()" for
 * Runtime.getRuntime().exec()) from matching unrelated APIs that happen
 * to share the same method name (e.g. RegExp.exec(), db.exec()).
 *
 * Keys are method names; values are lowercase receiver prefixes/names
 * that should be excluded from matching.
 */
const SAFE_RECEIVERS_BY_METHOD = {
    // RegExp.exec(), Pattern.exec() — not command/code execution
    exec: new Set([
        'regex', 'regexp', 'pattern', 're', 'rx', 'match', 'matcher',
        // Database APIs — db.exec() is SQL, not command injection
        'db', 'database', 'sqlite', 'conn', 'con', 'connection', 'client',
        'pool', 'knex', 'prisma', 'sequelize', 'transaction', 'tx',
        'stmt', 'statement', 'cursor',
    ]),
    // query() is only a SQL sink when receiver is a database handle — not URL builders,
    // DOM selectors, GraphQL clients, DNS resolvers, loggers, etc.
    query: new Set([
        'uri', 'url', 'builder', 'uribuilder', 'uricomponents', 'uricomponentsbuilder',
        'servleturicomponentsbuilder', 'httpurl', 'urlbuilder', 'webclient',
        'request', 'req', 'router', 'route', 'app', 'express',
        'parser', 'selector', 'jquery', 'dom', 'document', 'element',
        'xmlpath', 'xpath', 'dns', 'resolver',
        'graphql', 'apollo', 'querybuilder', 'criteria',
        // Loggers — winston exposes a real `.query()` for querying log records;
        // `logger.query(userInput)` is a log lookup, not SQL. Real SQL receivers
        // (db/pool/client/connection/…) are absent here, so recall is untouched.
        'logger', 'logging', 'winston', 'pino', 'bunyan', 'console',
    ]),
    // authenticate() — safe on auth framework objects (token verification, not code exec)
    authenticate: new Set([
        'auth', 'authenticator', 'authmanager', 'authprovider',
        'authenticationmanager', 'authservice', 'oauth', 'token',
        'jwt', 'passport', 'session', 'security', 'credentials',
        'identityprovider', 'ldap', 'saml', 'oidc',
    ]),
    // ES template tag `String.raw` — not SQL (Knex/Objection `.raw(sql)` keeps sinking).
    raw: new Set(['string']),
    // add() is extremely generic — safe on collections, UI containers, builders, etc.
    add: new Set([
        'list', 'set', 'map', 'collection', 'array', 'queue', 'deque',
        'stack', 'vector', 'builder', 'panel', 'container', 'group',
        'layout', 'menu', 'toolbar', 'model', 'registry', 'context',
        'config', 'options', 'params', 'headers', 'attributes',
        'listeners', 'handlers', 'filters', 'interceptors', 'validators',
        'extensions', 'plugins', 'modules', 'components', 'children',
        'items', 'elements', 'entries', 'rows', 'columns', 'fields',
        'properties', 'descriptors', 'nodes', 'actions', 'results',
        'errors', 'warnings', 'messages', 'notifications', 'events',
        'subscribers', 'observers', 'providers', 'services', 'beans',
        'tasks', 'jobs', 'workers', 'threads', 'schedulers',
    ]),
};
/**
 * Check if a receiver is known to be safe (non-dangerous) for a given
 * method name and sink type.  Used to suppress false positives from
 * classless sink patterns.
 */
function isKnownSafeReceiverForMethod(receiver, method, sinkType) {
    // fromXML/unmarshal are deserialization sinks (CWE-502), NOT command injection (CWE-78).
    // Suppress command_injection on any receiver — the deserialization sink pattern handles it.
    const lowerMethod = method.toLowerCase();
    if ((lowerMethod === 'fromxml' || lowerMethod === 'unmarshal') && sinkType === 'command_injection') {
        return true;
    }
    const safeReceivers = SAFE_RECEIVERS_BY_METHOD[method];
    if (!safeReceivers)
        return false;
    const lowerReceiver = receiver.toLowerCase();
    // Check direct match or prefix match (e.g. "regexPattern" starts with "regex")
    for (const safe of safeReceivers) {
        if (lowerReceiver === safe || lowerReceiver.startsWith(safe)) {
            return true;
        }
    }
    return false;
}
/**
 * Known false-positive FQN doppelgangers per sink type. A receiver whose
 * resolved fully-qualified type starts with one of these prefixes is
 * dropped from sink matching even when the method name and simple class
 * name would otherwise match.
 *
 * Rationale — Java in particular has multiple libraries that reuse the
 * same simple class name as the JDBC API but with completely different
 * semantics. JSqlParser (`net.sf.jsqlparser.*`) ships a
 * `Statement` type with `execute(StatementVisitor)` and `accept(...)`
 * methods that are visitor-pattern dispatch over an in-memory SQL AST —
 * not database execution. The simple-name pattern `Statement.execute()`
 * cannot tell them apart, so without this filter every JSqlParser
 * visitor call becomes a critical `sql_injection` finding.
 *
 * Prefixes are package-level (trailing dot) so they cover everything in
 * the namespace. Drops are silent — no finding is emitted, so downstream
 * consumers see consistent absence rather than a downgraded finding.
 *
 * `receiver_type_fqn` is populated by Java call extraction (see
 * `src/core/extractors/calls.ts`). When the FQN is unresolvable (e.g.
 * wildcard imports), the exclusion does not fire and the call is
 * processed by the normal heuristic path — conservative on both sides.
 */
const SINK_FQN_EXCLUSIONS = {
    sql_injection: [
        // JSqlParser AST library: Statement.execute(StatementVisitor),
        // Select.accept(SelectVisitor), Insert/Update/Delete.execute(...),
        // Expression.accept(ExpressionVisitor), etc.
        'net.sf.jsqlparser.',
    ],
    path_traversal: [
        // Spring `ResourceLoader.getResource(location)` resolves a classpath /
        // URL location, not a file path. A receiver named `loader` would
        // otherwise be taken for `ClassLoader` by the receiver-name heuristic
        // (the ClassLoader.getResource sink, #621).
        'org.springframework.core.io.ResourceLoader',
        'org.springframework.core.io.support.ResourcePatternResolver',
    ],
};
/**
 * Sink classes whose receiver-name heuristic is skipped when the declared
 * receiver type is positively known NOT to be the sink class.
 * `ClassLoader.getResource` is keyed on a receiver named like `loader`, which
 * would otherwise also take Spring's `ResourceLoader loader` for a ClassLoader
 * (#621 follow-up). A declared type that is merely unresolved (a user type
 * from another file, a type parameter, `var`, a chained call) keeps the
 * heuristic: it may well be a ClassLoader subclass.
 */
const DECLARED_TYPE_STRICT_SINK_CLASSES = {
    path_traversal: ['ClassLoader'],
};
/**
 * Declared receiver types known not to be a `ClassLoader`, matched by simple
 * name so a wildcard import (`import org.springframework.core.io.*;`), which
 * leaves `receiver_type_fqn` unresolved, is covered too.
 */
const KNOWN_NON_CLASSLOADER_SIMPLE_NAMES = new Set([
    'ResourceLoader',
    'ResourcePatternResolver',
    'Object',
]);
/** Spring resource abstractions: none of them is a `ClassLoader`. */
const KNOWN_NON_CLASSLOADER_FQN_PREFIXES = ['org.springframework.core.io.'];
/**
 * True when the type hierarchy knows `typeName` and its whole superclass chain,
 * and that chain ends without reaching a ClassLoader. Any link that is not in
 * the hierarchy (a parent declared in another file) means "unknown", never
 * "not a ClassLoader". Interfaces and enums are never ClassLoaders.
 */
function hierarchyKnowsNotSubtype(typeName, sinkClass, typeHierarchy) {
    let node = typeHierarchy.getType(typeName);
    if (!node)
        return false;
    const seen = new Set();
    while (node) {
        if (seen.has(node.fqn))
            return false;
        seen.add(node.fqn);
        if (node.name === sinkClass || typeHierarchy.isSubtypeOf(node.fqn, sinkClass))
            return false;
        if (node.kind === 'interface' || node.kind === 'enum')
            return true;
        if (!node.extends)
            return true;
        const parent = node.extends.replace(/<.*$/, '').trim();
        if (parent.split('.').pop() === sinkClass)
            return false;
        node = typeHierarchy.getType(parent);
    }
    return false;
}
/**
 * True when the call's declared receiver type is positively known not to be
 * `pattern.class` (a ClassLoader): a Spring resource loader / resolver, `Object`,
 * or a type the hierarchy resolves (e.g. declared in this file) without
 * reaching ClassLoader. Unresolved types return false so the receiver-name
 * heuristic still decides.
 */
function declaredReceiverTypeExcludes(call, pattern, typeHierarchy) {
    if (!pattern.class || !DECLARED_TYPE_STRICT_SINK_CLASSES[pattern.type]?.includes(pattern.class)) {
        return false;
    }
    const fqn = call.receiver_type_fqn?.replace(/<.*$/, '').trim();
    const simpleDeclared = call.receiver_type?.replace(/<.*$/, '').trim();
    if (fqn && KNOWN_NON_CLASSLOADER_FQN_PREFIXES.some((prefix) => fqn.startsWith(prefix))) {
        return true;
    }
    if (fqn === 'java.lang.Object')
        return true;
    const declared = fqn || simpleDeclared;
    if (!declared)
        return false;
    const simple = declared.split('.').pop() ?? '';
    if (simple === '' || simple === 'var')
        return false;
    // A simple name only counts when no other FQN was resolved for it
    // (`com.acme.ResourceLoader` is a user type, not Spring's).
    if (KNOWN_NON_CLASSLOADER_SIMPLE_NAMES.has(simple) && (!fqn || fqn === simple)) {
        return true;
    }
    return typeHierarchy !== undefined && hierarchyKnowsNotSubtype(declared, pattern.class, typeHierarchy);
}
/**
 * Check if a call matches a sink pattern.
 */
function matchesSinkPattern(call, pattern, typeHierarchy, language) {
    // Language scoping: when the pattern declares a language list, only match
    // calls from a file in that language. Prevents cross-language name collisions
    // (e.g. Python/Rust `cursor.execute(sql)` matching Java `Executor.execute(Runnable)`).
    if (!sinkPatternAppliesTo(pattern, language)) {
        return false;
    }
    // Method name must match
    // Handle fully qualified names (e.g., "java.io.FileInputStream" should match "FileInputStream")
    const callMethodName = call.method_name;
    const patternMethod = pattern.method;
    // Direct match
    let methodMatches = callMethodName === patternMethod;
    // If not direct match, check if fully qualified name ends with pattern
    if (!methodMatches && callMethodName.includes('.')) {
        const simpleName = callMethodName.substring(callMethodName.lastIndexOf('.') + 1);
        methodMatches = simpleName === patternMethod;
    }
    if (!methodMatches) {
        return false;
    }
    // FQN doppelganger exclusion: drop the match if the receiver's resolved
    // fully-qualified type belongs to a library known to share simple class
    // names with the sink target without sharing the dangerous semantics.
    // Skipped when receiver_type_fqn is undefined/null (i.e. the simple-name
    // matcher remains the source of truth for unresolvable receivers).
    if (call.receiver_type_fqn) {
        const exclusions = SINK_FQN_EXCLUSIONS[pattern.type];
        if (exclusions) {
            for (const prefix of exclusions) {
                if (call.receiver_type_fqn.startsWith(prefix)) {
                    return false;
                }
            }
        }
    }
    // Check class if specified
    if (pattern.class) {
        if (pattern.class === 'constructor') {
            // Constructor call - method name is the class name
            return true;
        }
        // Prefer the IR-resolved receiver type when the language plugin populates it
        // (Java/TS resolve simple types). Falls back to the receiver-name heuristic
        // when the type is unresolved.
        //
        // Subtype-based matches (`isSubtypeOf`) are additionally gated on the call
        // site providing the arguments the sink actually inspects — otherwise the
        // JDBC-style `PreparedStatement.executeQuery()` (0 args) would spuriously
        // match `Statement.executeQuery(String)` (arg_positions [0]) via the
        // `PreparedStatement extends Statement` fact. The direct-name path is not
        // gated to preserve legacy behaviour where sink pattern arity was checked
        // downstream. — cognium-dev #241 Java
        const subtypeArgArityOk = !pattern.arg_positions ||
            pattern.arg_positions.length === 0 ||
            pattern.arg_positions.every((pos) => pos < (call.arguments?.length ?? 0));
        if (call.receiver_type && call.receiver_type === pattern.class) {
            // Resolved type matches — accept directly.
        }
        else if (call.receiver_type &&
            typeHierarchy &&
            subtypeArgArityOk &&
            typeHierarchy.isSubtypeOf(call.receiver_type, pattern.class)) {
            // Resolved type is a subtype of the sink class via TypeHierarchyResolver.
            // Enables sink patterns keyed on a base interface/class (e.g.
            // `HttpClient.execute`) to match subtype receivers (Apache
            // `CloseableHttpClient`, `InternalHttpClient`, etc.) whose hierarchy is
            // pre-registered via `registerCommonLibraries()`. — cognium-dev #241 Java
        }
        else if (call.receiver_type_fqn && call.receiver_type_fqn.endsWith('.' + pattern.class)) {
            // FQN tail matches simple class name.
        }
        else if (call.receiver_type_fqn &&
            typeHierarchy &&
            subtypeArgArityOk &&
            typeHierarchy.isSubtypeOf(call.receiver_type_fqn, pattern.class)) {
            // FQN receiver type is a subtype of the sink class via
            // TypeHierarchyResolver. Same rationale as the simple-name subtype
            // check above; covers the case where the language plugin resolves the
            // receiver to a fully qualified name.
        }
        else if (!call.receiver_type &&
            !call.receiver_type_fqn &&
            call.receiver &&
            typeHierarchy &&
            subtypeArgArityOk &&
            (() => {
                const factoryReturn = typeHierarchy.resolveFactoryReturnType(call.receiver);
                return factoryReturn !== null && typeHierarchy.isSubtypeOf(factoryReturn, pattern.class);
            })()) {
            // Static-factory receiver resolution: when the receiver is a chained
            // static factory call (e.g. `HttpClients.createDefault().execute(req)`)
            // that the language plugin has not annotated with a `receiver_type`,
            // consult the factory-return-type registry on TypeHierarchyResolver.
            // If the mapped return type is a subtype of the sink class, accept.
            // — cognium-dev #241 Java
        }
        else if (declaredReceiverTypeExcludes(call, pattern, typeHierarchy)) {
            // Declared receiver type is positively known not to be the sink class
            // (Spring `ResourceLoader`, `Object`, a same-file class that does not
            // extend ClassLoader): the receiver-name heuristic below must not turn
            // it into the sink class. Unresolved types still use the heuristic.
            return false;
        }
        else if (jsAccessorReceiver(call.receiver, language) !== undefined
            && receiverMightBeClass(jsAccessorReceiver(call.receiver, language), pattern.class)) {
            // JS/TS: `db().exec(sql)` / `getPool().query(sql)` — a zero-argument
            // accessor returns the handle its name says (`db`, `pool`, `connection`).
        }
        else if (call.receiver && !receiverMightBeClass(call.receiver, pattern.class)) {
            // Heuristic match failed; fall back to TypeHierarchyResolver if available
            if (typeHierarchy && typeHierarchy.couldBeType(call.receiver, pattern.class)) {
                return true;
            }
            // cognium-dev #186 Sprint 55: when the language plugin has authoritatively
            // resolved the call target to `<class>.<method>` (e.g. the JS plugin
            // resolves `db.all(...)` to `Connection.all` via the sqlite3
            // `new sqlite3.Database()` init chain), accept the match even though
            // the receiver name `db` does not look like the simple class `Connection`.
            const resolvedTarget = call.resolution?.target;
            const expectedClassMethodTail = `${pattern.class}.${pattern.method}`;
            if (resolvedTarget &&
                (resolvedTarget === expectedClassMethodTail ||
                    resolvedTarget.endsWith('.' + expectedClassMethodTail))) {
                return true;
            }
            // Last-resort opt-in: when the sink declares allow_unresolved_receiver
            // and the call has an unresolved type with a dotted receiver expression
            // (e.g. `req.db.query`, `ctx.app.db.execute` — Express-style runtime
            // decoration), accept the match. Strictly gated to avoid widening the
            // FP surface on every sink. (cognium-dev #95)
            if (pattern.allow_unresolved_receiver &&
                !call.receiver_type &&
                !call.receiver_type_fqn &&
                call.receiver.includes('.')) {
                return true;
            }
            return false;
        }
        else if (!call.receiver && !call.receiver_type) {
            // Bare function call: accept when import resolution produced a fully
            // qualified target whose tail is `<pattern.class>.<pattern.method>`.
            // Handles `from urllib.request import urlopen; urlopen(x)` against
            // sink pattern { method: 'urlopen', class: 'urllib.request' }.
            //
            // cognium-dev#484/#294 — the expected tail is built with a DOT, and the
            // motivating case (`from urllib.request import urlopen`) is Python, which
            // is dot-separated. Rust resolution stores the path with `::`, so
            //
            //     use serde_json::from_str;  from_str(&body)
            //       -> resolution.target = "serde_json::from_str"
            //
            // never matched `{ method: 'from_str', class: 'serde_json' }`: the
            // resolution was correct and complete, the comparison simply could not
            // see it. Every imported serde_json / serde_yaml / toml form was silent
            // and only the path-qualified `serde_json::from_str(...)` matched — which
            // is why #294 could not drop the classless `from_str` rows without
            // opening a false negative.
            //
            // Normalised for Rust only. `::` is also PHP static-call and C++ scope
            // resolution, and widening this needs its own measurement on those
            // ecosystems rather than an assumption.
            const target = call.resolution?.target;
            const normalisedTarget = language === 'rust' ? target?.replace(/::/g, '.') : target;
            const expectedTail = `${pattern.class}.${pattern.method}`;
            if (normalisedTarget &&
                (normalisedTarget === expectedTail || normalisedTarget.endsWith('.' + expectedTail))) {
                // accept
            }
            else {
                // If no receiver and no resolved type but class is required, don't match
                return false;
            }
        }
    }
    // If no class specified but the call has a receiver, check that the receiver
    // is not a known non-dangerous API.  Without this guard, classless patterns
    // such as the generic "exec()" command-injection entry (intended for
    // Runtime.getRuntime().exec()) match unrelated methods like RegExp.exec().
    // Import-gated patterns (`requires_import`) carry their own evidence: the
    // safe lists below exist for classless command sinks (`db.exec()` is SQL),
    // not for the library's own `con.exec(sql)`.
    if (!pattern.class && call.receiver && !pattern.requires_import) {
        if (isKnownSafeReceiverForMethod(call.receiver, call.method_name, pattern.type)) {
            return false;
        }
        // `getDb().exec(sql)` is the handle's method, like `db.exec(sql)`.
        const accessor = jsAccessorReceiver(call.receiver, language);
        if (accessor !== undefined && isKnownSafeReceiverForMethod(accessor, call.method_name, pattern.type)) {
            return false;
        }
    }
    // If no class specified, match any receiver (or no receiver)
    return true;
}
/**
 * JS/TS: the handle name a zero-argument accessor call receiver stands for:
 * `db()` → `db`, `getPool()` → `pool`, `getConnection()` → `connection`.
 * Undefined for any other receiver or language.
 */
function jsAccessorReceiver(receiver, language) {
    if (!receiver || (language !== 'javascript' && language !== 'typescript' && language !== 'tsx'))
        return undefined;
    if (!receiver.endsWith('()'))
        return undefined;
    const name = receiver.slice(0, -2);
    if (!/^[A-Za-z_$][\w$]*$/.test(name))
        return undefined;
    return /^get[A-Z]/.test(name) ? name.charAt(3).toLowerCase() + name.slice(4) : name;
}
/**
 * Check if an annotation list contains a specific annotation.
 */
function matchesAnnotation(annotations, targetAnnotation) {
    for (const ann of annotations) {
        // Handle both "RequestParam" and "RequestParam(value=...)" formats
        const annName = ann.split('(')[0].trim();
        if (annName === targetAnnotation) {
            return true;
        }
    }
    return false;
}
/**
 * Check if a receiver variable might be an instance of a class.
 * This is a heuristic - full type inference would be more accurate.
 */
/**
 * Result cache for `receiverMightBeClass`. The impl is a pure function of
 * `(receiver, className)` so results are safe to share across files and
 * analysis sessions. Bounded via `RECEIVER_MIGHT_BE_CLASS_CACHE_CAP` — when
 * the cap is reached the cache clears entirely (crude but O(1) amortized
 * and keeps memory bounded in long-running processes).
 *
 * cognium-dev #254 T1#5: on the `?254` deep-dive, this function was called
 * ~2M times per file on the 500-file langchain4j benchmark from within a
 * triple-nested `(call × sourcePattern × class-scoped-pattern)` loop. The
 * body performs regex allocation and `.toLowerCase()` allocations per call;
 * memoizing the result eliminates that work for repeated `(receiver,
 * className)` pairs. In-tree microbench on the vitest corpus shows a 2.83×
 * dedup ratio; production-scale dedup is expected to be higher because
 * class-scoped sink patterns typically reuse the same few className values
 * across many receiver identifiers in a single file.
 */
const RECEIVER_MIGHT_BE_CLASS_CACHE = new Map();
const RECEIVER_MIGHT_BE_CLASS_CACHE_CAP = 10_000;
function receiverMightBeClass(receiver, className) {
    const key = receiver + '\0' + className;
    const cached = RECEIVER_MIGHT_BE_CLASS_CACHE.get(key);
    if (cached !== undefined)
        return cached;
    const result = receiverMightBeClassImpl(receiver, className);
    if (RECEIVER_MIGHT_BE_CLASS_CACHE.size >= RECEIVER_MIGHT_BE_CLASS_CACHE_CAP) {
        RECEIVER_MIGHT_BE_CLASS_CACHE.clear();
    }
    RECEIVER_MIGHT_BE_CLASS_CACHE.set(key, result);
    return result;
}
function receiverMightBeClassImpl(receiver, className) {
    // Suffix-wildcard pattern (e.g. `*Mapper`, `*Repository`) — matches any
    // identifier whose simple name ends in the suffix (case-insensitive).
    // Used by MyBatis ORM patterns (UserMapper, OrderMapper, …) and similar
    // framework conventions where the class name follows a fixed naming pattern
    // rather than a single hardcoded class.
    if (className.startsWith('*') && className.length > 1) {
        const suffix = className.slice(1).toLowerCase();
        // Simple-name view: drop trailing `()` chains and any dotted prefix
        // (e.g. `org.example.userMapper` → `userMapper`).
        let simpleReceiver = receiver;
        if (simpleReceiver.includes('.') && !simpleReceiver.endsWith(')')) {
            simpleReceiver = simpleReceiver.substring(simpleReceiver.lastIndexOf('.') + 1);
        }
        return simpleReceiver.toLowerCase().endsWith(suffix);
    }
    // Direct match
    if (receiver === className) {
        return true;
    }
    // Inline CommonJS require receiver: `require('child_process').exec(x)`.
    // The module is named at the call, so match it as if it were bound to a
    // name (`const cp = require('child_process'); cp.exec(x)`). (cognium-dev#682)
    const inlineRequire = receiver.match(/^require\(\s*['"`](?:node:)?([\w./-]+)['"`]\s*\)$/);
    if (inlineRequire && inlineRequire[1] === className) {
        return true;
    }
    // Chained JDK ClassLoader accessors: `Thread.currentThread()
    // .getContextClassLoader().loadClass(x)`, `getClass().getClassLoader()
    // .loadClass(x)`, `ClassLoader.getSystemClassLoader().loadClass(x)`.
    // These return a ClassLoader, so match the receiver as one. (cognium-dev#623)
    if (className === 'ClassLoader' &&
        /(?:^|\.)(?:getContextClassLoader|getClassLoader|getSystemClassLoader)\(\s*\)$/.test(receiver.replace(/\s+/g, ''))) {
        return true;
    }
    // Constructor-call receiver: `ClassName(args)` — Python `Path(raw)`,
    // JS `new URL(s)` (handled separately), etc. When the receiver is a
    // direct function call whose function name equals the target class
    // name, the resulting object is an instance of that class.
    // Required for the `pathlib.Path(x).resolve()` sanitizer to match
    // class: "Path" against receiver "Path(raw)" — Sprint 9 #48.2.
    if (receiver.endsWith(')')) {
        const ctorMatch = receiver.match(/^(\w+)\(/);
        if (ctorMatch) {
            const ctorName = ctorMatch[1];
            if (ctorName === className || ctorName.toLowerCase() === className.toLowerCase()) {
                return true;
            }
        }
    }
    // Chained method-call receiver: `<expr>.ClassName()` — e.g. Go
    // `w.Header()` where `http.ResponseWriter.Header()` returns
    // `http.Header`. Required for sinks like `{ class: 'Header', method:
    // 'Set' }` to match `w.Header().Set(k, v)`. (cognium-dev #111)
    const chainedCallSuffix = `.${className}()`;
    if (receiver.endsWith(chainedCallSuffix) ||
        receiver.toLowerCase().endsWith(chainedCallSuffix.toLowerCase())) {
        return true;
    }
    // Rust/C++ scoped receivers: extract the type name before ::
    // Handles both single-line and multi-line chained calls, e.g.:
    //   "Command::new(\"sh\").arg(\"-c\").arg(&input)"          (single-line)
    //   "Command::new(\"sh\")\n  .arg(\"-c\")\n  .arg(&input)"  (multi-line)
    if (receiver.includes('::')) {
        const scopePrefix = receiver.match(/^(\w+)::/);
        if (scopePrefix) {
            const typeName = scopePrefix[1];
            if (typeName === className || typeName.toLowerCase() === className.toLowerCase()) {
                return true;
            }
        }
    }
    // Handle fully qualified paths like "org.owasp.benchmark.helpers.DatabaseHelper.JDBCtemplate"
    // Check if the receiver ends with the class name (case insensitive).
    //
    // Word-boundary requirement (cognium-dev #241 3.161.0): the bare
    // `endsWith(lowerClass)` variant used to accept any suffix match, which
    // caused false collisions between related package names — most notably
    // `'fasthttp'.endsWith('http') === true` letting a Go `class: 'http'`
    // sink pattern hijack the `fasthttp.Get(...)` call site and vice versa.
    // Now the bare suffix path requires case-insensitive equality; qualified
    // paths still match via the `.className` boundary.
    const lowerReceiver = receiver.toLowerCase();
    const lowerClass = className.toLowerCase();
    if (lowerReceiver === lowerClass || lowerReceiver.endsWith('.' + lowerClass)) {
        return true;
    }
    // Extract last part of dotted path (without method calls)
    if (receiver.includes('.') && !receiver.endsWith(')')) {
        const lastPart = receiver.substring(receiver.lastIndexOf('.') + 1);
        if (lastPart.toLowerCase() === lowerClass) {
            return true;
        }
        // Also check common naming patterns in the last part
        if (lastPart.toLowerCase().includes(lowerClass)) {
            return true;
        }
    }
    // Handle chained calls like "response.getWriter()" - extract last method call
    // and check if it returns the expected type
    if (receiver.includes('.') && receiver.endsWith(')')) {
        const methodCallMatch = receiver.match(/\.(\w+)\(\)$/);
        if (methodCallMatch) {
            const methodName = methodCallMatch[1];
            const returnTypeMappings = {
                'getWriter': ['PrintWriter'],
                'getOutputStream': ['OutputStream', 'ServletOutputStream'],
                'getReader': ['BufferedReader'],
                'getInputStream': ['InputStream', 'ServletInputStream'],
                'getConnection': ['Connection'],
                'createStatement': ['Statement'],
                'prepareStatement': ['PreparedStatement'],
                'getRuntime': ['Runtime'],
                'builder': ['Response', 'ResponseBuilder', 'HttpResponseBuilder'],
                'stdin': ['stdin', 'Stdin', 'BufReader'],
                'lock': ['stdin', 'Stdin', 'StdinLock', 'BufReader'],
            };
            const expectedTypes = returnTypeMappings[methodName];
            if (Array.isArray(expectedTypes) && expectedTypes.includes(className)) {
                return true;
            }
        }
        // Chained-call-with-args return-type heuristics for Go text/template
        // factories (cognium-dev#88). The standard idiom is e.g.
        //   `template.Must(template.New("p").Parse(src)).Execute(w, data)`
        // where the receiver is the chained `template.Must(...)` returning
        // *Template. The factory names are sufficiently specific that we only
        // recognise them in the `template.X(...)` form (receiver-prefix gated)
        // to avoid colliding with unrelated Parse/Clone/New methods.
        const goTemplateFactoryMatch = receiver.match(/\.(Must|New|Parse|ParseFiles|ParseGlob|ParseFS|Clone|Funcs|Option|Lookup|Delims)\(.+\)$/);
        if (goTemplateFactoryMatch && className === 'Template') {
            // Receiver must start with `template.` or `tmpl.` or an aliased template
            // package — keep this conservative by requiring the chain to contain
            // a literal `template.` segment.
            if (/(?:^|\b)template\./.test(receiver) || /(?:^|\b)tmpl\./.test(receiver)) {
                return true;
            }
        }
        // Logger factory return-type heuristic (cognium-dev #196): the static
        // factories `Logger.getLogger("…")` (java.util.logging) and
        // `LoggerFactory.getLogger(Foo.class)` (SLF4J) return a `Logger`
        // instance. Allows `Logger.getLogger("app").warning(msg)` and
        // `LoggerFactory.getLogger(C.class).warn(msg)` to match the
        // `class: 'Logger'` sink pattern even when no local variable binds
        // the result. Conservative: only triggers when className is exactly
        // `Logger` and the receiver tail is `.getLogger(...)`.
        if (className === 'Logger' && /\.getLogger\(.*\)$/.test(receiver)) {
            return true;
        }
    }
    // Handle Rust scoped calls like "Response::builder()" — extract type before ::
    // and function name after :: for return-type heuristics (e.g., io::stdin() returns Stdin)
    if (receiver.includes('::') && receiver.endsWith(')')) {
        const scopedMatch = receiver.match(/^(\w+)::(\w+)\(.*\)$/);
        if (scopedMatch) {
            const typeName = scopedMatch[1];
            const funcName = scopedMatch[2];
            if (typeName === className || typeName.toLowerCase() === lowerClass) {
                return true;
            }
            // Check if the function name matches or returns the expected class
            if (funcName === className || funcName.toLowerCase() === lowerClass) {
                return true;
            }
        }
    }
    // Denylist: identifiers whose lowercased form is a well-known standalone JDK
    // type / generic concept name. For these, skip the loose substring/suffix
    // heuristics — only explicit `commonMappings` (below) should resolve them.
    // Prevents e.g. variable `executor` (j.u.c.Executor) wrongly matching pattern
    // class `DefaultExecutor` (Apache Commons Exec) just because
    // 'defaultexecutor'.includes('executor'). See issue #14.
    const ambiguousIdentifiers = new Set([
        'executor', 'pool', 'connection', 'manager',
        'handler', 'controller', 'task', 'thread', 'job',
        // Short Python DB abbreviation; would otherwise prefix-match obscure XSS
        // sink classes like XWiki's `CurrentTimePlugin` ('current'.startsWith('cur'))
        // via the CamelCase word prefix heuristic and produce an xss FP on every
        // `cur.execute(...)`. Resolved via commonMappings → ['Cursor']. See #65 / #48 pt3.
        'cur',
    ]);
    const isAmbiguous = ambiguousIdentifiers.has(lowerReceiver);
    // e.g., "request" might be HttpServletRequest
    // Match when receiver is contained in class name, but only if:
    //   (a) the receiver is ≥ 5 chars (avoids short generic names), OR
    //   (b) the receiver is 3-4 chars AND occupies ≥ 40% of the class name
    // This prevents "auth" (4/34=0.12) matching "DefaultOAuth2RequestAuthenticator"
    // while allowing "stmt" (4/9=0.44) to match "Statement".
    if (!isAmbiguous && lowerReceiver.length >= 3 && lowerClass.includes(lowerReceiver)) {
        if (lowerReceiver.length >= 5 || lowerReceiver.length / lowerClass.length >= 0.4) {
            return true;
        }
    }
    // Short-prefix/suffix heuristic: "stmt" might be StatementImpl (prefix),
    // "sink" might be CustomSink (suffix).
    // Require the receiver to cover ≥40% of the class name (mirroring the
    // `includes` heuristic at line 922) so short receivers like `cur` do not
    // loosely match unrelated long class names (e.g. `cur` vs
    // `CurrentTimePlugin` — the XWiki XSS sink that caused #65 / #48 pt3).
    // Receivers with explicit commonMappings entries (`ev`, `sb`, `pb`, etc.)
    // are still resolved by the commonMappings check below.
    if (!isAmbiguous && lowerReceiver.length >= 2) {
        if (lowerClass.startsWith(lowerReceiver) || lowerClass.endsWith(lowerReceiver)) {
            if (lowerReceiver.length / lowerClass.length >= 0.4) {
                return true;
            }
        }
    }
    // CamelCase word prefix heuristic: "req" might be CustomRequest (starts a word),
    // "lang" might be SimpleLanguage.  Check if the receiver matches the start of
    // any CamelCase segment and covers ≥ 40% of that word.
    // This prevents "auth" (4/13=0.31) matching "authenticator" while allowing
    // "req" (3/7=0.43) to match "request" and "lang" (4/8=0.50) to match "language".
    if (!isAmbiguous && lowerReceiver.length >= 3) {
        const words = className.replace(/([a-z])([A-Z])/g, '$1\0$2').toLowerCase().split('\0');
        for (const word of words) {
            if (word.startsWith(lowerReceiver) && lowerReceiver.length / word.length >= 0.4) {
                return true;
            }
        }
    }
    // Common abbreviations
    const commonMappings = {
        // HTTP/Servlet
        request: ['HttpServletRequest', 'ServletRequest'],
        response: ['HttpServletResponse', 'ServletResponse'],
        session: ['HttpSession'],
        // Database
        stmt: ['Statement', 'PreparedStatement'],
        conn: ['Connection'],
        em: ['EntityManager'],
        ps: ['PreparedStatement'],
        rs: ['ResultSet'],
        // `template` resolves to either Spring's JdbcTemplate (Java) or Go's
        // text/template `Template` — both are common idioms and the sink patterns
        // they participate in are language-scoped, so the joint mapping is safe.
        template: ['JdbcTemplate', 'Template'],
        tmpl: ['Template'], // Go text/template idiom (cognium-dev#88)
        cur: ['Cursor'], // Python DB-API cursor — see ambiguousIdentifiers note
        cursor: ['Cursor'],
        // I/O
        writer: ['PrintWriter'],
        out: ['PrintWriter', 'OutputStream'],
        reader: ['BufferedReader'],
        // Process/Runtime
        runtime: ['Runtime'],
        pb: ['ProcessBuilder'],
        // Scripting / Expression evaluation
        engine: ['ScriptEngine'],
        ev: ['ExpressionEvaluator', 'ScriptEvaluator', 'ClassBodyEvaluator'],
        evaluator: ['ExpressionEvaluator', 'ScriptEvaluator', 'ClassBodyEvaluator'],
        // LDAP
        ctx: ['Context', 'InitialContext', 'DirContext', 'InitialDirContext', 'LdapContext'],
        context: ['Context', 'InitialContext', 'DirContext', 'InitialDirContext', 'LdapContext'],
        dirCtx: ['DirContext', 'InitialDirContext'],
        ldapCtx: ['LdapContext'],
        idc: ['InitialDirContext'],
        ic: ['InitialContext'],
        dc: ['DirContext'],
        lc: ['LdapContext'],
        // XML/XPath
        xpath: ['XPath'],
        xp: ['XPath'],
        doc: ['Document', 'DocumentBuilder'],
        document: ['Document'],
        builder: ['DocumentBuilder', 'SAXParserFactory'],
        parser: ['SAXParser', 'XMLReader', 'DocumentBuilder'],
        saxParser: ['SAXParser'],
        xmlReader: ['XMLReader'],
        transformer: ['Transformer', 'TransformerFactory'],
        tf: ['TransformerFactory'],
        unmarshaller: ['Unmarshaller'],
        jaxb: ['Unmarshaller'],
        // HTTP Clients (SSRF)
        url: ['URL'],
        uri: ['URI'],
        client: ['HttpClient', 'WebClient'],
        httpClient: ['HttpClient'],
        webClient: ['WebClient'],
        restTemplate: ['RestTemplate'],
        rest: ['RestTemplate'],
        // Deserialization
        ois: ['ObjectInputStream'],
        objectInput: ['ObjectInputStream'],
        xstream: ['XStream'],
        mapper: ['ObjectMapper'],
        objectMapper: ['ObjectMapper'],
        // Files
        files: ['Files'],
        // Mail/MIME parts (JavaMail)
        part: ['Part', 'MimePart', 'BodyPart', 'MimeBodyPart'],
        bodyPart: ['BodyPart', 'MimeBodyPart'],
        mimePart: ['MimePart', 'MimeBodyPart'],
        mimeBodyPart: ['MimeBodyPart'],
        message: ['Message', 'MimeMessage'],
        mimeMessage: ['MimeMessage'],
        multipart: ['Multipart', 'MimeMultipart'],
        mp: ['Multipart', 'MimeMultipart'],
        // Zip/Archive
        zipEntry: ['ZipEntry'],
        entry: ['ZipEntry', 'TarArchiveEntry', 'JarEntry'],
        jarEntry: ['JarEntry'],
        // String builders/buffers (XSS via HTML construction)
        sb: ['StringBuilder', 'StringBuffer'],
        buffer: ['StringBuilder', 'StringBuffer'],
        result: ['StringBuilder', 'StringBuffer'],
        html: ['StringBuilder', 'StringBuffer'],
        output: ['StringBuilder', 'StringBuffer'],
        buf: ['StringBuilder', 'StringBuffer'],
        m_result: ['StringBuilder', 'StringBuffer'],
        stringBuffer: ['StringBuffer'],
        stringBuilder: ['StringBuilder'],
        // Maps/Collections (plugin parameters, config values)
        params: ['Map', 'HashMap', 'LinkedHashMap', 'TreeMap'],
        parameters: ['Map', 'HashMap'],
        args: ['Map', 'HashMap'],
        options: ['Map', 'HashMap'],
        config: ['Map', 'HashMap', 'Properties'],
        props: ['Properties', 'Map'],
        map: ['Map', 'HashMap', 'LinkedHashMap', 'TreeMap'],
        m_params: ['Map', 'HashMap'],
        // JavaScript/Node.js/Express mappings
        req: ['Request', 'HttpServletRequest'],
        res: ['Response', 'HttpServletResponse'],
        app: ['Express', 'Application'],
        router: ['Router'],
        fs: ['fs'],
        path: ['path'],
        http: ['http'],
        https: ['https'],
        child_process: ['child_process'],
        crypto: ['crypto'],
        exec: ['child_process'],
        spawn: ['child_process'],
        db: ['Connection', 'Pool', 'mysql'],
        pool: ['Pool', 'Connection'],
        mysql: ['mysql'],
        knex: ['knex'],
        prisma: ['prisma'],
        axios: ['axios'],
        fetch: ['fetch'],
        // Go idioms (single-letter receivers)
        r: ['Request'],
        w: ['ResponseWriter'],
    };
    const mappings = commonMappings[lowerReceiver];
    if (mappings && Array.isArray(mappings) && mappings.includes(className)) {
        return true;
    }
    // Try stripping trailing digits from receiver (e.g., XSTREAM2 → xstream → XStream)
    const strippedReceiver = lowerReceiver.replace(/\d+$/, '');
    if (strippedReceiver !== lowerReceiver && strippedReceiver.length >= 2) {
        const strippedMappings = commonMappings[strippedReceiver];
        if (strippedMappings && Array.isArray(strippedMappings) && strippedMappings.includes(className)) {
            return true;
        }
        // Also check if the stripped receiver matches via the heuristic checks above
        // (e.g., xstream2 → xstream → starts with 'xstream' which is the class XStream)
        if (lowerClass.startsWith(strippedReceiver) || strippedReceiver.startsWith(lowerClass)) {
            return true;
        }
    }
    return false;
}
/**
 * Format call location for human-readable output.
 */
function formatCallLocation(call) {
    const parts = [];
    if (call.receiver) {
        parts.push(`${call.receiver}.${call.method_name}()`);
    }
    else {
        parts.push(`${call.method_name}()`);
    }
    if (call.in_method) {
        parts.push(`in ${call.in_method}`);
    }
    return parts.join(' ');
}
/**
 * Calculate confidence score for a sink match.
 */
function calculateSinkConfidence(call, pattern) {
    let confidence = 0.8; // Base confidence
    // Higher confidence if we have a receiver that matches
    if (pattern.class && call.receiver) {
        if (receiverMightBeClass(call.receiver, pattern.class)) {
            confidence += 0.1;
            // cognium-dev #260 — EXACT-match tiebreaker. When two patterns
            // for the same `(method, cwe)` both accept the receiver — one
            // exactly (e.g. class: 'Ctx' vs receiver 'Ctx') and one via
            // `receiverMightBeClass` fuzzy heuristics (e.g. class: 'Context'
            // vs receiver 'Ctx' via the includes/40%-length rule at
            // taint-matcher.ts:2366) — the fuzzy match used to win the
            // `sinkMap` dedup slot when it iterated first (both had the same
            // 0.9 confidence). The extra boost here guarantees the exact-
            // match pattern's `arg_positions` are the ones emitted on the
            // final sink. Fixes the fiber `c.Redirect(next)` shape whose
            // sink was emitted with the gin `class: 'Context'` pattern's
            // `arg_positions: [1]` instead of fiber `class: 'Ctx'`'s
            // `arg_positions: [0]`, dropping the taint flow silently.
            const receiverLc = call.receiver.toLowerCase();
            const classLc = pattern.class.toLowerCase();
            if (call.receiver === pattern.class || receiverLc === classLc) {
                confidence += 0.05;
            }
        }
    }
    // Higher confidence for critical severity patterns
    if (pattern.severity === 'critical') {
        confidence += 0.1;
    }
    return Math.min(confidence, 1.0);
}
/**
 * Check if a variable at a given position flows to a dangerous sink argument.
 */
export function isInDangerousPosition(argPosition, pattern) {
    return pattern.arg_positions.includes(argPosition);
}
/**
 * Find sanitizers in method calls and annotated parameters.
 */
/** Node `path` calls that build or tidy a path without confining it. */
const JS_PATH_NON_SANITIZERS = new Set(['normalize', 'resolve']);
function findSanitizers(calls, types, allPatterns, sourceLines, language) {
    const sanitizers = [];
    // A pattern scoped to other languages (`languages: ['rust']`) does not apply.
    const patterns = allPatterns.filter(p => !p.languages || !language || p.languages.includes(language));
    const javaReplace = (call) => {
        if (!sourceLines || (call.method_name !== 'replace' && call.method_name !== 'replaceAll'))
            return null;
        if (language === 'java') {
            return javaReplaceChainCredit(javaChainTextAt(sourceLines, call.location.line, call.location.column));
        }
        if (language === 'javascript' || language === 'typescript' || language === 'tsx') {
            // #562: the class-less `replace` row credits log_injection; keep it only
            // when the literal chain strips both CR and LF, or cannot be decided.
            const verdict = jsReplaceChainVerdict(jsChainTextAt(sourceLines, call.location.line, call.location.column));
            return verdict === 'leaves-crlf' ? [] : null;
        }
        return null;
    };
    // Build a set of method names with @sanitizer annotation (from Javadoc comments)
    const sanitizerMethods = new Set();
    for (const type of types) {
        for (const method of type.methods) {
            if (method.annotations.includes('sanitizer')) {
                sanitizerMethods.add(method.name);
            }
        }
    }
    // Sprint 9 #79 (Phase L): derive wrapper sanitizers.
    // A method qualifies when its body is `return <sanitizer-expr>(<param>)`
    // (optionally `await`-prefixed), span ≤ 2 lines (signature + single return).
    // We require:
    //   1. One non-recursive call, OR every inner call is `replace` / `replaceAll`
    //      (#517): use the call with the longest receiver for argument-aware credit.
    //   2. That call matches a configured sanitizer pattern with non-empty
    //      `removes` (Java `replace` chains use `javaReplaceChainCredit`).
    //   3. The inner call's argument is a wrapper param, or (replace-chain only)
    //      the receiver text starts with a param name.
    //   4. When source is available, the return expression is a single sanitizer
    //      call or a param-rooted replace chain ending with `)` — rejecting shapes
    //      like `return x + shlex.quote(x)`.
    const wrapperSanitizers = new Map();
    // #589: wrappers whose single inner call is a context-specific HTML encoder
    // (every same-named wrapper, so an overload cannot lend its credit).
    const wrapperEncoderOnly = new Map();
    for (const type of types) {
        for (const method of type.methods) {
            const bodySize = method.end_line - method.start_line;
            if (bodySize < 0 || bodySize > 2)
                continue;
            const paramNames = new Set(method.parameters.map(p => p.name));
            if (paramNames.size === 0)
                continue;
            const inside = [];
            for (const c of calls) {
                if (c.location.line < method.start_line || c.location.line > method.end_line)
                    continue;
                if (c.method_name === method.name)
                    continue; // recursion guard
                inside.push(c);
            }
            if (inside.length === 0)
                continue;
            const allReplaceCalls = inside.every(c => c.method_name === 'replace' || c.method_name === 'replaceAll');
            let innerCall;
            let replaceChainHelper = false;
            if (inside.length === 1) {
                innerCall = inside[0];
            }
            else if (allReplaceCalls) {
                replaceChainHelper = true;
                innerCall = inside.reduce((best, c) => (c.receiver ?? '').length > (best.receiver ?? '').length ? c : best);
            }
            else {
                continue;
            }
            let matched;
            const replaceCredit = javaReplace(innerCall);
            if (replaceCredit) {
                matched = replaceCredit.length > 0 ? { method: innerCall.method_name, removes: replaceCredit } : undefined;
            }
            else {
                for (const pattern of patterns) {
                    if (matchesSanitizerPattern(innerCall, pattern)) {
                        matched = pattern;
                        break;
                    }
                }
            }
            if (!matched || !matched.removes || matched.removes.length === 0)
                continue;
            let argOk = false;
            if (replaceChainHelper) {
                const recv = innerCall.receiver?.trim() ?? '';
                for (const p of paramNames) {
                    if (recv === p || recv.startsWith(`${p}.`)) {
                        argOk = true;
                        break;
                    }
                }
            }
            else {
                for (const arg of innerCall.arguments) {
                    if (arg.variable && paramNames.has(arg.variable)) {
                        argOk = true;
                        break;
                    }
                }
            }
            if (!argOk)
                continue;
            if (sourceLines) {
                const lineText = sourceLines[innerCall.location.line - 1] ?? '';
                const stripped = lineText.trim();
                const returnMatch = stripped.match(/^return\s+(?:await\s+)?(.*)$/);
                if (!returnMatch)
                    continue;
                const after = returnMatch[1].replace(/;\s*$/, '').trimEnd();
                if (replaceChainHelper) {
                    const startsWithParam = [...paramNames].some(p => after === p || after.startsWith(`${p}.`));
                    if (!startsWithParam)
                        continue;
                }
                else {
                    const callPrefix = innerCall.receiver
                        ? `${innerCall.receiver}.${innerCall.method_name}(`
                        : `${innerCall.method_name}(`;
                    if (!after.startsWith(callPrefix))
                        continue;
                }
                if (!after.endsWith(')'))
                    continue;
            }
            const encoderWrapper = !replaceCredit && method.parameters.length === 1 &&
                HTML_CONTEXT_ENCODER_METHODS.has(innerCall.method_name);
            wrapperEncoderOnly.set(method.name, (wrapperEncoderOnly.get(method.name) ?? true) && encoderWrapper);
            const existing = wrapperSanitizers.get(method.name);
            if (existing) {
                const set = new Set([...existing, ...matched.removes]);
                wrapperSanitizers.set(method.name, Array.from(set));
            }
            else {
                wrapperSanitizers.set(method.name, [...matched.removes]);
            }
        }
    }
    // #589: delegate to an encoder-only wrapper in one hop (wrapEncode → encodeForPage → escapeHtml).
    let transitiveWrapperAdded = true;
    while (transitiveWrapperAdded) {
        transitiveWrapperAdded = false;
        for (const type of types) {
            for (const method of type.methods) {
                if (wrapperSanitizers.has(method.name))
                    continue;
                const bodySize = method.end_line - method.start_line;
                if (bodySize < 0 || bodySize > 2)
                    continue;
                const paramNames = new Set(method.parameters.map(p => p.name));
                if (paramNames.size === 0)
                    continue;
                const inside = [];
                for (const c of calls) {
                    if (c.location.line < method.start_line || c.location.line > method.end_line)
                        continue;
                    if (c.method_name === method.name)
                        continue;
                    inside.push(c);
                }
                if (inside.length !== 1)
                    continue;
                const innerCall = inside[0];
                const delegateRemoves = wrapperSanitizers.get(innerCall.method_name);
                if (!delegateRemoves || delegateRemoves.length === 0)
                    continue;
                let argOk = false;
                for (const arg of innerCall.arguments) {
                    if (arg.variable && paramNames.has(arg.variable)) {
                        argOk = true;
                        break;
                    }
                }
                if (!argOk)
                    continue;
                if (sourceLines) {
                    const lineText = sourceLines[innerCall.location.line - 1] ?? '';
                    const stripped = lineText.trim();
                    const returnMatch = stripped.match(/^return\s+(?:await\s+)?(.*)$/);
                    if (!returnMatch)
                        continue;
                    const after = returnMatch[1].replace(/;\s*$/, '').trimEnd();
                    const callPrefix = innerCall.receiver
                        ? `${innerCall.receiver}.${innerCall.method_name}(`
                        : `${innerCall.method_name}(`;
                    if (!after.startsWith(callPrefix) || !after.endsWith(')'))
                        continue;
                }
                const encoderDelegate = wrapperEncoderOnly.get(innerCall.method_name) === true;
                wrapperEncoderOnly.set(method.name, encoderDelegate);
                wrapperSanitizers.set(method.name, [...delegateRemoves]);
                transitiveWrapperAdded = true;
            }
        }
    }
    // Emit a derived-sanitizer entry at each call site to a wrapper method.
    for (const call of calls) {
        const removes = wrapperSanitizers.get(call.method_name);
        if (!removes)
            continue;
        sanitizers.push({
            // #589: a wrapper of an HTML encoder cleans `xss` but not `trust_boundary`,
            // like the encoder itself, so it is told apart from other wrappers.
            type: wrapperEncoderOnly.get(call.method_name) ? 'derived_html_encoder' : 'derived_wrapper',
            method: formatSanitizerMethod(call),
            line: call.location.line,
            sanitizes: removes,
        });
    }
    // a same-file JS/TS helper that returns a number on every path
    // (`parseHours(raw)` → `Number(raw)` after a range check, or a literal
    // default) cleans what a numeric coercion cleans.
    if (sourceLines && (language === 'javascript' || language === 'typescript' || language === 'tsx')) {
        const numericRemoves = patterns.find(p => p.method === 'Number' && !p.class)?.removes ?? [];
        const jsCode = sourceLines.join('\n');
        const numericHelper = new Map();
        for (const call of calls) {
            if (call.receiver || wrapperSanitizers.has(call.method_name) || numericRemoves.length === 0)
                continue;
            let numeric = numericHelper.get(call.method_name);
            if (numeric === undefined)
                numericHelper.set(call.method_name, numeric = jsHelperReturnsNumber(jsCode, call.method_name));
            if (!numeric)
                continue;
            sanitizers.push({
                type: 'derived_wrapper',
                method: formatSanitizerMethod(call),
                line: call.location.line,
                sanitizes: [...numericRemoves],
            });
        }
    }
    const noopLocalHelpers = !sourceLines
        ? new Set()
        : language === 'java'
            ? findJavaNoopHelpers(types, sourceLines)
            : language === 'python'
                ? findPythonNoopHelpers(types, sourceLines)
                : language === 'go'
                    ? findGoNoopHelpers(types, sourceLines)
                    : language === 'javascript' || language === 'typescript' || language === 'tsx'
                        ? findJsNoopHelpers(types, sourceLines)
                        : new Set();
    const jsLikeLanguage = language === 'javascript' || language === 'typescript' || language === 'tsx';
    // Check method calls for sanitizer methods
    for (const call of calls) {
        // Check if this call is to a method with @sanitizer annotation
        if (sanitizerMethods.has(call.method_name)) {
            sanitizers.push({
                type: 'javadoc_sanitizer',
                method: formatSanitizerMethod(call),
                line: call.location.line,
                sanitizes: ['xss', 'sql_injection', 'path_traversal', 'command_injection', 'ssrf'], // Generic sanitizer removes all
            });
            continue; // Skip pattern matching - already added as sanitizer
        }
        const replaceCredit = javaReplace(call);
        if (replaceCredit) {
            if (replaceCredit.length > 0) {
                sanitizers.push({
                    type: 'method_call',
                    method: formatSanitizerMethod(call),
                    line: call.location.line,
                    sanitizes: replaceCredit,
                });
            }
            continue;
        }
        for (const pattern of patterns) {
            if (matchesSanitizerPattern(call, pattern)) {
                if (!pattern.class && noopLocalHelpers.has(call.method_name) && (!call.receiver || call.receiver === 'this' || call.receiver === 'self')) {
                    continue; // same-file helper that does no escaping: not credited by name (#581)
                }
                if (!pattern.class && jsLikeLanguage && call.receiver === 'JSON') {
                    continue; // the JS `JSON` built-in has its own class rows; a class-less `parse` coercion row is not one (#1372)
                }
                // Node's `path.normalize(p)` and `path.resolve(base, p)` keep a leading
                // `..` (or resolve it out of `base`), so on their own they do not stop a
                // traversal; a containment check after them is credited separately.
                if (JS_PATH_NON_SANITIZERS.has(call.method_name) && pattern.class?.toLowerCase() === 'path'
                    && (language === 'javascript' || language === 'typescript' || language === 'tsx')) {
                    continue;
                }
                let removes = pattern.removes;
                // A same-file helper named like an HTML escape (`escapeHtml`) is credited
                // for XSS only where what it escapes covers the place its result is
                // written: a DOM-text escape (`& < >`) inside `alt="…"` is not
                // (js-html-escape-helper.ts).
                if (!pattern.class && !call.receiver && removes.includes('xss') && sourceLines
                    && (language === 'javascript' || language === 'typescript' || language === 'tsx')
                    && !jsHelperCallCleansHtml(jsCodeOf(sourceLines), sourceLines, call.method_name, call.location.line, call.location.column)) {
                    removes = removes.filter(r => r !== 'xss');
                    if (removes.length === 0)
                        continue;
                }
                sanitizers.push({
                    type: determineSanitizerType(pattern),
                    method: formatSanitizerMethod(call),
                    line: call.location.line,
                    sanitizes: removes,
                });
            }
        }
    }
    // Check annotated parameters for sanitizer annotations
    for (const type of types) {
        for (const method of type.methods) {
            for (const param of method.parameters) {
                for (const pattern of patterns) {
                    if (pattern.annotation && matchesAnnotation(param.annotations, pattern.annotation)) {
                        sanitizers.push({
                            type: 'annotation',
                            method: `@${pattern.annotation} ${param.name} in ${method.name}`,
                            line: method.start_line,
                            sanitizes: pattern.removes,
                        });
                    }
                }
            }
        }
    }
    return sanitizers;
}
/**
 * Names of methods defined in this file whose every definition is a no-op
 * shape: a single `return <expr>;` built only from the method's own
 * parameters, string literals, `+` and the pass-through calls `trim`, `strip`,
 * `toString`, `toLowerCase` and `toUpperCase`. A class-less sanitizer row must
 * not credit a call to such a helper by name (#581). Any other body (a
 * `replace`, a library call, a branch, a loop) keeps the by-name credit, and so
 * does a name that has a non-no-op overload.
 */
function findJavaNoopHelpers(types, sourceLines) {
    const noop = new Set();
    const other = new Set();
    for (const type of types) {
        for (const method of type.methods) {
            (isJavaNoopBody(method, sourceLines) ? noop : other).add(method.name);
        }
    }
    for (const name of other)
        noop.delete(name);
    return noop;
}
function isJavaNoopBody(method, sourceLines) {
    if (method.parameters.length === 0)
        return false;
    const text = sourceLines.slice(method.start_line - 1, method.end_line).join('\n');
    const open = text.indexOf('{');
    const close = text.lastIndexOf('}');
    if (open < 0 || close < open)
        return false;
    const m = /^\s*return\s+([^;{}]+);\s*$/.exec(text.slice(open + 1, close));
    if (!m)
        return false;
    const params = new Set(method.parameters.map(p => p.name));
    const expr = m[1]
        .replace(/"(?:\\.|[^"\\])*"/g, '""')
        .replace(/\.(?:trim|strip|toString|toLowerCase|toUpperCase)\(\)/g, '');
    const leftovers = expr.replace(/""|[+()\s]/g, ' ').trim();
    if (leftovers === '')
        return true;
    return leftovers.split(/\s+/).every(tok => params.has(tok));
}
/**
 * Python twin of `findJavaNoopHelpers` (#581): a `def` whose body is one
 * `return <expr>` built only from its own parameters, string literals, `+`, the
 * pass-through methods `strip` / `lstrip` / `rstrip` / `lower` / `upper` and the
 * `str()` call. Any other body (a `re.sub`, `replace`, `html.escape`, a branch,
 * a loop, a second statement) keeps the by-name credit, and so does a name with a
 * non-no-op definition elsewhere in the file.
 */
function findPythonNoopHelpers(types, sourceLines) {
    const noop = new Set();
    const other = new Set();
    for (const type of types) {
        for (const method of type.methods) {
            (isPythonNoopBody(method, sourceLines) ? noop : other).add(method.name);
        }
    }
    for (const name of other)
        noop.delete(name);
    return noop;
}
function isPythonNoopBody(method, sourceLines) {
    if (method.parameters.length === 0)
        return false;
    const text = sourceLines.slice(method.start_line - 1, method.end_line).join('\n');
    // `def name(params) -> T:` then the body, on the same line or below. The header is
    // matched without crossing a newline inside a default value or annotation. The
    // annotation starts and ends on a non-space so no two quantifiers share a run of
    // spaces: `\s*[\w.\[\], ]+\s*` backtracked cubically on a long gap (#1305 R2).
    const header = /^\s*(?:async\s+)?def\s+\w+\s*\(([^()]*)\)\s*(?:->\s*[\w.\[\],](?:[\w.\[\], ]*[\w.\[\],])?\s*)?:/.exec(text);
    if (!header)
        return false;
    const body = text.slice(header[0].length).replace(/#.*$/gm, '').trim();
    const m = /^return\s+([^\n;]+)$/.exec(body);
    if (!m)
        return false;
    const params = new Set(method.parameters.map(p => p.name.replace(/^\*+/, '')));
    const expr = m[1]
        .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""')
        .replace(/\.(?:strip|lstrip|rstrip|lower|upper)\(\)/g, '')
        .replace(/\bstr\(/g, '(');
    const leftovers = expr.replace(/""|[+()\s]/g, ' ').trim();
    if (leftovers === '')
        return true;
    return leftovers.split(/\s+/).every(tok => params.has(tok));
}
/**
 * Go twin of `findJavaNoopHelpers` (#581): a `func` whose body is one
 * `return <expr>` built only from its own parameters, string literals, `+`, the
 * pass-through calls `strings.TrimSpace` / `strings.ToLower` / `strings.ToUpper`
 * and the `string()` conversion. Any other body (a `strings.ReplaceAll`, an
 * escaper call, a branch, a loop, a second statement) keeps the by-name credit,
 * and so does a name with a non-no-op definition elsewhere in the file, a method
 * or a function alike.
 */
function findGoNoopHelpers(types, sourceLines) {
    const noop = new Set();
    const other = new Set();
    for (const type of types) {
        for (const method of type.methods) {
            (isGoNoopBody(method, sourceLines) ? noop : other).add(method.name);
        }
    }
    for (const name of other)
        noop.delete(name);
    // A local of the same name (`sanitize := func(v string) string { … }`) is a
    // different helper whose body is not read here.
    const src = sourceLines.join('\n');
    for (const name of [...noop]) {
        if (new RegExp(`(?<![\\w.])${name}\\s*(?::=|=(?!=)|,\\s*\\w+\\s*:=)`).test(src))
            noop.delete(name);
    }
    return noop;
}
function isGoNoopBody(method, sourceLines) {
    if (method.parameters.length === 0)
        return false;
    const text = sourceLines.slice(method.start_line - 1, method.end_line).join('\n');
    // `func name(params) T {` — a plain function; a method (`func (s *T) name`) is judged by a
    // call through its receiver, which is never skipped, so it is not a no-op helper here.
    // The result is `(…)` or a type that starts and ends on a non-space, so no two
    // quantifiers share a run of spaces: `\s*\(?[\w.\[\]*, ]*\)?\s*` backtracked
    // cubically on a long gap (#1305 R2).
    const header = /^\s*func\s+\w+\s*\(([^()]*)\)\s*(?:(?:\([\w.\[\]*, ]*\)|[\w.\[\]*,](?:[\w.\[\]*, ]*[\w.\[\]*,])?)\s*)?\{/.exec(text);
    if (!header)
        return false;
    const close = text.lastIndexOf('}');
    if (close < header[0].length)
        return false;
    const body = text.slice(header[0].length, close).replace(/\/\/.*$/gm, '').trim();
    const m = /^return\s+([^;{}]+)$/.exec(body);
    if (!m)
        return false;
    const params = new Set(method.parameters.map(p => p.name.replace(/^\.+/, '')));
    for (const seg of header[1].split(',')) {
        const name = seg.trim().split(/\s+/)[0]?.replace(/^\.+/, '');
        if (name)
            params.add(name);
    }
    const expr = m[1]
        .replace(/"(?:\\.|[^"\\])*"|`[^`]*`/g, '""')
        .replace(/\bstrings\s*\.\s*(?:TrimSpace|ToLower|ToUpper)\s*\(/g, '(')
        .replace(/\bstring\s*\(/g, '(');
    const leftovers = expr.replace(/""|[+()\s]/g, ' ').trim();
    if (leftovers === '')
        return true;
    return leftovers.split(/\s+/).every(tok => params.has(tok));
}
/**
 * JavaScript / TypeScript twin of `findJavaNoopHelpers` (#581): a `function` or
 * method whose body is one `return <expr>` (or an arrow expression) built only
 * from its own parameters, string literals, `+`, and the pass-through calls
 * `trim` / `toLowerCase` / `toUpperCase` / `toString` / `String()`. Any other
 * body keeps the by-name credit, and so does a name with a non-no-op overload.
 */
const JS_CODE_OF = new WeakMap();
/** The file text of `sourceLines`, joined once per array. */
function jsCodeOf(sourceLines) {
    let code = JS_CODE_OF.get(sourceLines);
    if (code === undefined)
        JS_CODE_OF.set(sourceLines, code = sourceLines.join('\n'));
    return code;
}
function findJsNoopHelpers(types, sourceLines) {
    const fromDecl = new Set();
    const otherDecl = new Set();
    for (const type of types) {
        for (const method of type.methods) {
            (isJsNoopBody(method, sourceLines) ? fromDecl : otherDecl).add(method.name);
        }
    }
    for (const name of otherDecl)
        fromDecl.delete(name);
    const src = sourceLines.join('\n');
    for (const name of [...fromDecl]) {
        if (new RegExp(`(?:const|let|var)\\s+${name}\\s*=`).test(src))
            fromDecl.delete(name);
    }
    const fromBinding = new Set();
    const otherBinding = new Set();
    for (const line of sourceLines) {
        const arrow = /(?:const|let|var)\s+(\w+)\s*=\s*\(([^)]*)\)\s*=>\s*([^;{]+)\s*;/.exec(line);
        if (arrow) {
            const params = jsParamNamesFromList(arrow[2]);
            if (params.size > 0 && jsNoopReturnExpr(arrow[3], params))
                fromBinding.add(arrow[1]);
            else
                otherBinding.add(arrow[1]);
        }
        const fnExpr = /(?:const|let|var)\s+(\w+)\s*=\s*function\s*\(([^)]*)\)\s*\{\s*return\s+([^;{}]+);\s*\}\s*;/.exec(line);
        if (fnExpr) {
            const params = jsParamNamesFromList(fnExpr[2]);
            if (params.size > 0 && jsNoopReturnExpr(fnExpr[3], params))
                fromBinding.add(fnExpr[1]);
            else
                otherBinding.add(fnExpr[1]);
        }
    }
    for (const name of otherBinding)
        fromBinding.delete(name);
    return new Set([...fromDecl, ...fromBinding]);
}
function jsParamNamesFromList(list) {
    const params = new Set();
    for (const seg of list.split(',')) {
        const name = seg.trim().split(':')[0]?.trim().replace(/^\.\.\./, '');
        if (name)
            params.add(name);
    }
    return params;
}
function isJsNoopBody(method, sourceLines) {
    if (method.parameters.length === 0)
        return false;
    const text = sourceLines.slice(method.start_line - 1, method.end_line).join('\n');
    const params = new Set(method.parameters.map(p => p.name.replace(/^\.\.\./, '')));
    const arrowExpr = /(?:\([^)]*\)|[\w$]+)\s*=>\s*([^{;]+?)\s*$/.exec(text.trim());
    if (arrowExpr) {
        return jsNoopReturnExpr(arrowExpr[1], params);
    }
    const open = text.indexOf('{');
    const close = text.lastIndexOf('}');
    if (open < 0 || close < open)
        return false;
    const body = text.slice(open + 1, close).replace(/\/\/.*$/gm, '').trim();
    const m = /^\s*return\s+([^;{}]+);\s*$/.exec(body);
    if (!m)
        return false;
    return jsNoopReturnExpr(m[1], params);
}
function jsNoopReturnExpr(expr, params) {
    const stripped = expr
        .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, '""')
        .replace(/\.(?:trim|toLowerCase|toUpperCase|toString)\(\)/g, '')
        .replace(/\bString\s*\(/g, '(');
    const leftovers = stripped.replace(/""|[+()\s]/g, ' ').trim();
    if (leftovers === '')
        return true;
    return leftovers.split(/\s+/).every(tok => params.has(tok));
}
const JAVA_LIT = String.raw `(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')`;
const JAVA_REPLACE_ARGS_RE = new RegExp(String.raw `\.(replace|replaceAll)\(\s*${JAVA_LIT}\s*,\s*${JAVA_LIT}\s*\)`, 'g');
/**
 * The text of the call chain that starts at (line, column): the receiver
 * expression plus the `.method(...)` segments after it, up to the first
 * character that cannot continue the chain at nesting depth 0 (`;`, `,`, an
 * operator, an unmatched closing bracket). A call reports the start of the
 * whole chain it ends, so `a.replace("\n", "")` and `b.replace("\r", "")` on one
 * line start at different columns and never credit each other. The chain may
 * continue over following lines.
 */
function javaChainTextAt(sourceLines, line, column) {
    const text = [(sourceLines[line - 1] ?? '').slice(column), ...sourceLines.slice(line, line + 7)].join('\n');
    let depth = 0;
    let i = 0;
    for (; i < text.length; i++) {
        const c = text[i];
        if (c === '"' || c === "'") {
            for (i++; i < text.length && text[i] !== c; i++)
                if (text[i] === '\\')
                    i++;
            continue;
        }
        if (c === '(' || c === '[') {
            depth++;
            continue;
        }
        if (c === ')' || c === ']') {
            if (depth === 0)
                break;
            depth--;
            continue;
        }
        if (depth === 0 && !/[\w$.\s]/.test(c))
            break;
    }
    return text.slice(0, i);
}
/**
 * Java `String.replace` / `replaceAll` credit, decided from the literal
 * arguments of the replace chain that contains the call instead of the method name
 * (cognium-dev#562 / #605 / #517). The class-less `replace` row credited any
 * replace as a log-injection sanitizer, so an LF-only strip silenced the
 * finding while `replaceAll("[\r\n]", "")` got no credit at all.
 *   - `log_injection`: the chain strips both CR and LF (double-quoted String or single-quoted char literals).
 *   - `xss`: the chain maps both `<` and `>` to an entity.
 *   - `code_injection`: the chain strips both `{` and `}` (flow-sanitize ssti custom_wrapper).
 * Returns the credited sink types (possibly empty).
 */
function javaReplaceChainCredit(chainText) {
    let cr = false;
    let lf = false;
    let lt = false;
    let gt = false;
    let openBrace = false;
    let closeBrace = false;
    for (const m of chainText.matchAll(JAVA_REPLACE_ARGS_RE)) {
        const kind = m[1];
        const rawFrom = m[2] ?? m[3] ?? '';
        const from = rawFrom.replace(/\\\\/g, '\\');
        const to = m[4] ?? m[5] ?? '';
        const cov = javaReplaceCrLfCoverage(kind, rawFrom);
        if (cov.cr)
            cr = true;
        if (cov.lf)
            lf = true;
        if (from === '<' && to.startsWith('&'))
            lt = true;
        if (from === '>' && to.startsWith('&'))
            gt = true;
        if (from === '{')
            openBrace = true;
        if (from === '}')
            closeBrace = true;
    }
    const out = [];
    if (cr && lf)
        out.push('log_injection');
    if (lt && gt)
        out.push('xss');
    if (openBrace && closeBrace)
        out.push('code_injection');
    return out;
}
/**
 * Check if a call matches a sanitizer pattern.
 */
function matchesSanitizerPattern(call, pattern) {
    // Method-based matching
    if (pattern.method) {
        if (call.method_name !== pattern.method) {
            return false;
        }
        // If class is specified, check receiver
        if (pattern.class) {
            if (!call.receiver) {
                // Bare function call: accept when import resolution produced a
                // fully-qualified target whose tail is `<pattern.class>.<method>`.
                // Mirrors the source-side bare-call handling in
                // matchesSourcePattern (line ~1719). Without this, Python
                // `from urllib.parse import quote; quote(x)` never matches the
                // class-scoped `urllib.parse` sanitizer even though the resolver
                // has already tied the call to the correct import.
                //
                // Deliberately narrower than the source-side change: only the
                // bare-call branch is added here. Widening to `receiver_type` /
                // `receiver_type_fqn` matches would activate previously-dormant
                // Java sanitizer entries (e.g. `Path.normalize`) whose semantic
                // scope is not what their `removes:['path_traversal']` claims
                // (`.normalize()` alone does not stop `/etc/passwd`-style
                // absolute-path bypass — the load-bearing check is `startsWith`,
                // asserted by tests/issue-216-pattern-b-java.test.ts).
                const target = call.resolution?.target;
                const expectedTail = `${pattern.class}.${pattern.method}`;
                if (target && (target === expectedTail || target.endsWith('.' + expectedTail))) {
                    // resolved bare-import alias matches — accept
                }
                else {
                    return false;
                }
            }
            else if (!receiverMightBeClass(call.receiver, pattern.class)) {
                return false;
            }
        }
        return true;
    }
    return false;
}
/**
 * Determine the type of sanitizer based on pattern.
 */
function determineSanitizerType(pattern) {
    if (pattern.annotation) {
        return 'annotation';
    }
    if (pattern.method) {
        return 'method_call';
    }
    return 'unknown';
}
/**
 * Format sanitizer method for human-readable output.
 */
function formatSanitizerMethod(call) {
    if (call.receiver) {
        return `${call.receiver}.${call.method_name}()`;
    }
    return `${call.method_name}()`;
}
//# sourceMappingURL=taint-matcher.js.map