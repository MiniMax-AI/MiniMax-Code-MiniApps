/**
 * InterproceduralPass
 *
 * Performs inter-procedural taint analysis: finds taint escaping the current
 * method into callees and surfaces sinks inside those callees.
 *
 * Handles two scenarios:
 *   A) Sources + sinks already found → find additional sinks inside callees
 *      and generate inter-procedural flows between them.
 *   B) Sources found but no sinks yet → detect external taint escapes
 *      (CWE-668 "external_taint_escape") as a fallback.
 *
 * Depends on: sink-filter, constant-propagation, taint-propagation
 */
import { CSharpCredit } from './csharp-sanitizer-credit.js';
import { isInJavaSanitizedMethod } from './taint-propagation-pass.js';
import { analyzeInterprocedural, findTaintBridges, shouldSuppressGatedLoggerLogInjection, } from '../interprocedural.js';
import { attachSourceLineCode } from '../taint-matcher.js';
import { shouldGateInterproceduralParam } from '../entry-point-detection.js';
import { sanitizerCoversSink } from '../sanitizer-index.js';
import { identifierOutsideSanitizerCalls } from '../taint-propagation.js';
import { buildJavaTaintedVars, computeDeadJavaBranchLines } from './language-sources-pass.js';
export class InterproceduralPass {
    name = 'interprocedural';
    category = 'security';
    enableEntryPointGate;
    constructor(options) {
        this.enableEntryPointGate = options?.enableEntryPointGate ?? true;
    }
    run(ctx) {
        const { graph } = ctx;
        const constProp = ctx.getResult('constant-propagation');
        const sinkFilter = ctx.getResult('sink-filter');
        const taintProp = ctx.getResult('taint-propagation');
        const langSources = ctx.getResult('language-sources');
        const taintedVariables = (() => {
            const merged = new Set(constProp.tainted);
            const lang = graph.ir.meta.language;
            if ((lang === 'javascript' || lang === 'typescript') &&
                langSources.jsSubscribeInterproceduralVars.size > 0) {
                for (const name of langSources.jsSubscribeInterproceduralVars)
                    merged.add(name);
            }
            return merged;
        })();
        const { sources, sinks, sanitizers } = sinkFilter;
        if (sources.length === 0) {
            // Preserve flows synthesized by TaintPropagationPass (e.g. Python alias
            // expansion for-loop / inline-source cases from cognium-dev #76/#83 where
            // no real source was registered but a derived var reaches a sink).
            return { additionalSinks: [], additionalFlows: [...taintProp.flows] };
        }
        const additionalSinks = [];
        const additionalFlows = [...taintProp.flows];
        let interprocedural;
        // cognium-dev #128 — build a method-name → {method, type} lookup for the
        // entry-point classifier gate. Used in Scenario A below to drop speculative
        // `interprocedural_param` sources whose enclosing method classifies as
        // TIER_3_LIBRARY_API (e.g. `RuntimeUtil.exec`, `FreemarkerEngine.render`).
        // Built once per pass; O(types * methods) but only consulted for
        // interprocedural_param sources, which are the FP cluster being suppressed.
        const methodNameIndex = new Map();
        for (const type of graph.ir.types ?? []) {
            for (const method of type.methods ?? []) {
                if (method.name && !methodNameIndex.has(method.name)) {
                    methodNameIndex.set(method.name, { method, type });
                }
            }
        }
        const language = graph.ir.meta.language;
        const csCredit = language === 'csharp' && typeof ctx.code === 'string'
            ? new CSharpCredit(ctx.code, graph.ir.types.flatMap(t => t.methods))
            : null;
        // --- Scenario A: sources AND sinks present --------------------------------
        if (sinks.length > 0) {
            const interProc = analyzeInterprocedural(graph, sources, sinks, sanitizers, {
                taintedVariables,
                sourceCode: typeof ctx.code === 'string' ? ctx.code : undefined,
            });
            // Collect propagated sinks (skip external_taint_escape — only used in fallback)
            for (const sink of interProc.propagatedSinks) {
                if (sink.type === 'external_taint_escape')
                    continue;
                if (!sinks.some(s => s.line === sink.line)) {
                    additionalSinks.push(sink);
                }
            }
            // Build inter-procedural flows for newly surfaced sinks
            if (interProc.propagatedSinks.length > 0) {
                const sanitizerMethodNames = new Set();
                for (const san of sanitizers) {
                    if (san.type === 'javadoc_sanitizer') {
                        const match = san.method.match(/^(\w+)\(\)$/);
                        sanitizerMethodNames.add(match ? match[1] : san.method);
                    }
                }
                const isJs = language === 'javascript' || language === 'typescript';
                const sourceReachesCaller = isJs
                    ? makeSourceReachesCaller(graph.ir, interProc.callEdges)
                    : () => true;
                for (const sink of interProc.propagatedSinks) {
                    if (sink.type === 'external_taint_escape')
                        continue;
                    for (const edge of interProc.callEdges) {
                        if (!interProc.taintedMethods.has(edge.calleeMethod))
                            continue;
                        const method = interProc.methodNodes.get(edge.calleeMethod);
                        if (!method)
                            continue;
                        if (sink.line < method.startLine || sink.line > method.endLine)
                            continue;
                        if (sanitizerMethodNames.has(method.name))
                            continue;
                        // cognium-dev#518 / #286 A: a tainted argument reaches a sink in
                        // the callee only if the parameter, or something derived from it,
                        // is what the sink receives.
                        if (language === 'csharp' && typeof ctx.code === 'string' &&
                            !csharpParamReachesSink(ctx.code, method, edge.taintedArgs, sink, csCredit)) {
                            continue;
                        }
                        // A callee sink whose arguments are built from literals alone
                        // (`console.error(bold('═══'))`, `console.error(colors.red('Error: …'))`)
                        // receives nothing from the tainted parameter (dogfood 2026-11-02).
                        if ((language === 'javascript' || language === 'typescript') &&
                            jsSinkArgsAreConstant(graph.ir, method, sink)) {
                            continue;
                        }
                        // Java: a source in another method than the call reaches it
                        // through the call graph, wherever that method is declared; the
                        // line test is for a source in the calling method itself (C5 F4).
                        const callerRange = language === 'java' ? enclosingMethodRange(graph.ir.types, edge.callLine) : null;
                        let flowAdded = false;
                        for (const source of sources) {
                            if (source.line > edge.callLine &&
                                !(callerRange !== null && (source.line < callerRange[0] || source.line > callerRange[1])))
                                continue;
                            if (source.type === 'interprocedural_param' && source.confidence < 0.6)
                                continue;
                            // JS/TS (dogfood 2026-11-03): the source must be able to reach this
                            // call — in the calling function, or in a function that calls it
                            // (directly or through others). A read in an unrelated function
                            // above the call (`loadRules()` while `scan()` calls
                            // `this.saveReport(report, outputDir)`) passes nothing to it.
                            if (isJs && !sourceReachesCaller(source.line, edge.callerMethod)) {
                                const code = typeof ctx.code === 'string' ? ctx.code : '';
                                if (!(source.type === 'http_body' &&
                                    source.variable &&
                                    code &&
                                    isSubscribeCallbackForwardingToCallee(code, edge.callLine, source.variable, method.name))) {
                                    continue;
                                }
                            }
                            // cognium-dev #128 — drop `interprocedural_param` sources whose
                            // enclosing method is a TIER_3_LIBRARY_API surface (utility/helper
                            // classes, template/engine packages, JDK facade implementers, or
                            // any non-entry-point Java method). Preserves recall for
                            // entry-point-anchored sources (Spring @RequestMapping, JAX-RS,
                            // Servlet doGet, `main`, etc.) and for non-Java languages
                            // (UNKNOWN tier → pass-through).
                            // cognium-dev #137 (3.95.0) — gate guarded by
                            // `this.enableEntryPointGate` (default `true`); callers can
                            // disable to receive the un-gated pre-#128 source set.
                            if (this.enableEntryPointGate &&
                                source.type === 'interprocedural_param' &&
                                source.in_method) {
                                const enclosing = methodNameIndex.get(source.in_method);
                                if (shouldGateInterproceduralParam(source.type, enclosing?.method, enclosing?.type, {
                                    language,
                                    types: graph.ir.types,
                                    filePath: graph.ir.meta.file,
                                    calls: graph.ir.calls,
                                    runtimeRegistrations: graph.ir.runtime_registrations ?? null,
                                })) {
                                    continue;
                                }
                            }
                            if (additionalFlows.some(f => f.source_line === source.line && f.sink_line === sink.line))
                                continue;
                            additionalFlows.push({
                                source_line: source.line,
                                sink_line: sink.line,
                                source_type: source.type,
                                sink_type: sink.type,
                                path: [
                                    { variable: source.location, line: source.line, type: 'source' },
                                    { variable: `call to ${method.name}()`, line: edge.callLine, type: 'use' },
                                    { variable: sink.location, line: sink.line, type: 'sink' },
                                ],
                                confidence: sink.confidence * source.confidence * 0.85,
                                sanitized: false,
                            });
                            flowAdded = true;
                            break; // one source per sink is enough
                        }
                        // One call edge per sink is enough. Java: the first edge that
                        // yields a flow, so the answer does not hang on which caller of
                        // the method comes first in the file.
                        if (language !== 'java' || flowAdded)
                            break;
                    }
                }
            }
            appendCalleeSourceCallerSinkFlows(graph, sources, sinks, interProc, additionalFlows, language === 'java' ? ctx.code : undefined, language === 'java' ? constProp : undefined, language === 'java' || language === 'javascript' || language === 'typescript' ? ctx.code : undefined);
            const taintBridges = findTaintBridges(interProc);
            interprocedural = {
                tainted_methods: Array.from(interProc.taintedMethods),
                taint_bridges: taintBridges,
                method_flows: interProc.callEdges
                    .filter(edge => interProc.taintedMethods.has(edge.calleeMethod))
                    .map(edge => ({
                    caller: edge.callerMethod,
                    callee: edge.calleeMethod,
                    call_line: edge.callLine,
                    tainted_args: edge.taintedArgs,
                    returns_taint: interProc.taintedReturns.has(edge.calleeMethod),
                })),
            };
        }
        // --- Scenario B: sources present, no sinks --------------------------------
        if (sinks.length === 0) {
            // `constructor_field` sources are generated by the Java getter pattern
            // detector and are not real external inputs in TypeScript/library code.
            // `interprocedural_param` sources represent "this method's parameter MIGHT be
            // tainted when called with tainted data" — they are speculative signals, not
            // confirmed external inputs.  Using them in Scenario B (no YAML sinks) produces
            // false-positive `external_taint_escape` findings on every internal library
            // method whose typed parameters flow into arithmetic or other operations
            // (e.g. `run(ctx: MetricContext)` computing metrics from `ctx.accumulated`).
            // Real cross-file flows from true web inputs are surfaced by CrossFilePass;
            // there is no value in re-surfacing them here as unvalidated escapes.
            const fallbackSources = sources.filter(s => s.type !== 'constructor_field' &&
                s.type !== 'interprocedural_param');
            if (fallbackSources.length === 0) {
                return { additionalSinks, additionalFlows, interprocedural };
            }
            const interProc = analyzeInterprocedural(graph, fallbackSources, [], sanitizers, {
                taintedVariables,
                sourceCode: typeof ctx.code === 'string' ? ctx.code : undefined,
            });
            // A call the sink registry matched and SinkFilterPass then cleared (a
            // guard above `res.redirect(x)`, a literal header value, ...) is not an
            // unknown external method for the arguments that sink covers.
            // Re-reporting them as an escape would undo the filter's verdict on the
            // same call. Other tainted arguments (the data in
            // `writeFileSync(constPath, data)`) still escape.
            const cleared = ctx.hasResult('taint-matcher')
                ? ctx.getResult('taint-matcher').sinks.filter(s => s.method && !sinks.some(k => k.line === s.line && k.method === s.method))
                : [];
            const isClearedCall = (esc) => cleared.some(s => s.line === esc.line && s.method === esc.method &&
                (!s.argPositions?.length || !esc.argPositions?.length ||
                    esc.argPositions.every(p => s.argPositions.includes(p))));
            for (const sink of interProc.propagatedSinks) {
                if (sink.type === 'external_taint_escape' && isClearedCall(sink))
                    continue;
                // Bash reports the fallback as an unquoted-argument command_injection.
                // A curl/wget whose ssrf sink Stage 15m cleared has only double-quoted
                // fixed-host URL words, so no argument can be split or read as a flag.
                if (language === 'bash' && cleared.some(s => s.type === 'ssrf' && s.line === sink.line && s.method === sink.method))
                    continue;
                if (!constProp.unreachableLines.has(sink.line)) {
                    additionalSinks.push(sink);
                }
            }
            if (interProc.taintedMethods.size > 0 || interProc.propagatedSinks.length > 0) {
                const taintBridges = findTaintBridges(interProc);
                interprocedural = {
                    tainted_methods: Array.from(interProc.taintedMethods),
                    taint_bridges: taintBridges,
                    method_flows: interProc.callEdges
                        .filter(edge => interProc.taintedMethods.has(edge.calleeMethod))
                        .map(edge => ({
                        caller: edge.callerMethod,
                        callee: edge.calleeMethod,
                        call_line: edge.callLine,
                        tainted_args: edge.taintedArgs,
                        returns_taint: interProc.taintedReturns.has(edge.calleeMethod),
                    })),
                };
            }
            // Generate simple source→sink flows for any newly-found sinks
            if (additionalSinks.length > 0 && sources.length > 0) {
                for (const sink of additionalSinks) {
                    // Java: the earliest source in the sink's own method, at or above
                    // the sink, when there is one. `sources[0]` is whichever source
                    // comes first in the file, so moving a method changed the source
                    // (and with it the line range the sanitizer filter below reads),
                    // which dropped live escapes (C5 F4, WebGoat `VerifyAccount`).
                    const source = (language === 'java' ? sourceInSinkMethod(graph.ir.types, fallbackSources, sink.line) : null) ?? sources[0];
                    // Several escaping calls on one line are one flow.
                    if (additionalFlows.some(f => f.source_line === source.line && f.sink_line === sink.line && f.sink_type === sink.type))
                        continue;
                    additionalFlows.push({
                        source_line: source.line,
                        sink_line: sink.line,
                        source_type: source.type,
                        sink_type: sink.type,
                        path: [
                            { variable: 'input', line: source.line, type: 'source' },
                            { variable: 'input', line: sink.line, type: 'sink' },
                        ],
                        confidence: source.confidence * sink.confidence,
                        sanitized: false,
                    });
                }
            }
        }
        // Attach trimmed source-line text to each emitted sink so consumers
        // (LLM enrichment, SARIF reporters) can render the offending line without
        // re-reading the file. Idempotent — only fills `code` when missing.
        if (additionalSinks.length > 0) {
            attachSourceLineCode([], additionalSinks, ctx.code);
        }
        // Sprint 24 (cognium-dev #102 FP-27) — apply the uniform line-keyed
        // sanitizer filter to inter-procedural fallback flows too. Scenario B
        // generates external_taint_escape flows after TaintPropagationPass has
        // already run, so its sanitizer filter never saw them. Drop any flow
        // whose source→sink range overlaps a registered sanitizer covering
        // `sink_type`.
        let filteredAdditionalFlows = additionalFlows;
        let filteredAdditionalSinks = additionalSinks;
        if (sanitizers && sanitizers.length > 0) {
            const sanitizersByLine = new Map();
            for (const san of sanitizers) {
                const arr = sanitizersByLine.get(san.line) ?? [];
                arr.push(san);
                sanitizersByLine.set(san.line, arr);
            }
            const sanitizedSinkKeys = new Set();
            filteredAdditionalFlows = additionalFlows.filter(f => {
                // Two-tier filter (mirrors TaintPropagationPass):
                //   - external_taint_escape: any sanitizer covering sink_type on
                //     the source→sink line range suppresses (FP-27).
                //   - configured sinks: sanitizer must be AT sink_line and cover
                //     sink_type (FP-20 map-allowlist guard at http.Get line).
                if (f.sink_type === 'external_taint_escape') {
                    const lo = Math.min(f.source_line, f.sink_line);
                    const hi = Math.max(f.source_line, f.sink_line);
                    for (let line = lo; line <= hi; line++) {
                        const sansAtLine = sanitizersByLine.get(line);
                        if (!sansAtLine)
                            continue;
                        for (const san of sansAtLine) {
                            if (sanitizerCoversSink(san, f.sink_type)) {
                                sanitizedSinkKeys.add(`${f.sink_line}:${f.sink_type}`);
                                return false;
                            }
                        }
                    }
                    return true;
                }
                const sansAtSink = sanitizersByLine.get(f.sink_line);
                if (!sansAtSink || sansAtSink.length === 0)
                    return true;
                const callsAtSink = graph.callsByLine.get(f.sink_line) ?? [];
                const sinkVar = f.path.length > 0 ? f.path[f.path.length - 1]?.variable : undefined;
                for (const san of sansAtSink) {
                    if (!sanitizerCoversSink(san, f.sink_type))
                        continue;
                    // A sanitizer on the sink line covers its own operand. A raw
                    // operand beside it still flows (#641).
                    if (sinkVar &&
                        identifierOutsideSanitizerCalls(sinkVar, callsAtSink, sansAtSink, f.sink_type)) {
                        continue;
                    }
                    return false;
                }
                return true;
            });
            // Also drop additionalSinks whose flows were all filtered out and
            // which are synthetic external_taint_escape (otherwise the sink
            // remains in r.taint.sinks producing a stale finding).
            filteredAdditionalSinks = additionalSinks.filter(s => {
                if (s.type !== 'external_taint_escape')
                    return true;
                return !sanitizedSinkKeys.has(`${s.line}:${s.type}`);
            });
        }
        // cognium-dev#518: the escape fallback has no sink type, so the typed C#
        // credit in SinkFilterPass never sees it. A value that was encoded,
        // validated or sent to a constant host is not an unvalidated escape.
        if (csCredit) {
            const csSeeds = sources.flatMap(s => (s.variable ? [{ variable: s.variable, line: s.line }] : []));
            const credited = new Set();
            filteredAdditionalFlows = filteredAdditionalFlows.filter(f => {
                if (f.sink_type !== 'external_taint_escape' || !csCredit.creditedOnLine(f.sink_line, csSeeds))
                    return true;
                credited.add(f.sink_line);
                return false;
            });
            filteredAdditionalSinks = filteredAdditionalSinks.filter(s => !(s.type === 'external_taint_escape' && credited.has(s.line)));
        }
        // cognium-dev#468 S2 (Decision 468-1 A): gated SLF4J/Log4j loggers should not
        // also emit log_injection (Go #455 duplicate). java.util.logging is kept for
        // flow-sanitize recall (#947).
        if (language === 'java') {
            filteredAdditionalFlows = filteredAdditionalFlows.filter(f => {
                const callsAtSink = graph.callsByLine.get(f.sink_line) ?? [];
                return !shouldSuppressGatedLoggerLogInjection(f, callsAtSink);
            });
        }
        // The method-level Java guards (#101: a hardened XML factory, the
        // canonical-path check) protect the sink's method whichever way taint
        // reached it. TaintPropagationPass applies them to its own flows; the
        // flows added above came after that filter, so apply them here too.
        if (language === 'java' && typeof ctx.code === 'string') {
            const code = ctx.code;
            filteredAdditionalFlows = filteredAdditionalFlows.filter(f => (f.sink_type !== 'xxe' && f.sink_type !== 'path_traversal') ||
                !isInJavaSanitizedMethod(code, graph.ir.types, f.sink_line, f.sink_type));
        }
        return { additionalSinks: filteredAdditionalSinks, additionalFlows: filteredAdditionalFlows, interprocedural };
    }
}
/**
 * Does a tainted argument passed to a C# callee reach `sink` inside it?
 *
 * Scenario A used to emit a flow for every sink in a method that received a
 * tainted argument, whatever the sink was given. That flagged a parameterised
 * query (`cmd.Parameters.AddWithValue("@name", name); cmd.ExecuteNonQuery();`)
 * and a constructor with constant arguments in a method that escapes its
 * parameter before using it.
 *
 * Reads the callee top to bottom up to the sink. A name is derived from the
 * parameter when it is assigned an expression that mentions a derived name, or
 * is an object written through a property or a mutating call with one
 * (`cmd.CommandText = … + name`, `sb.Append(name)`). A nested member such as
 * `cmd.Parameters.AddWithValue(…)` binds a value and does not taint `cmd`.
 * The sink is reached when its statement mentions a derived name that is not
 * sanitized or guarded there.
 */
/**
 * True when constant propagation tracked `variable` in `method` and did not
 * mark it tainted. Only a tracked symbol counts: "not in the tainted set" alone
 * also means "never looked at" (see `isFalsePositive` reason 3).
 */
function assigneeIsConstPropClean(constProp, method, variable) {
    if (!method)
        return false;
    const scoped = `${method}:${variable}`;
    if (!constProp.symbols.has(scoped))
        return false;
    if (constProp.tainted.has(scoped))
        return false;
    for (const t of constProp.tainted) {
        if (t.startsWith(`${method}:`) && t.endsWith(`:${variable}`))
            return false;
    }
    if (constProp.sanitizedVarUncovered?.has(scoped))
        return false;
    return true;
}
function constPropTaints(constProp, method, variable) {
    if (constProp.tainted.has(`${method}:${variable}`))
        return true;
    for (const t of constProp.tainted) {
        if (t.startsWith(`${method}:`) && t.endsWith(`:${variable}`))
            return true;
    }
    return false;
}
/** Does a call on `line` in `method` take an argument const-prop holds tainted? */
function callArgumentIsConstPropTainted(graph, constProp, method, line) {
    if (!method)
        return false;
    for (const call of graph.ir.calls) {
        if (call.location.line !== line)
            continue;
        for (const arg of call.arguments) {
            const names = arg.variable
                ? [arg.variable]
                : (arg.expression ?? '').match(/[A-Za-z_]\w*/g) ?? [];
            if (names.some(n => constPropTaints(constProp, method, n)))
                return true;
        }
    }
    return false;
}
/**
 * Does the callee `return` a variable const-prop holds tainted elements or keys
 * for (`vars[i] = "X=" + param; return vars;`)? Const-prop does not carry that
 * into the call's result, so its "clean" assignee is not proof here.
 */
function calleeReturnsTaintedContainer(constProp, code, startLine, endLine) {
    const lines = code.split('\n');
    for (let l = startLine; l <= endLine; l++) {
        const m = /^\s*return\s+([A-Za-z_]\w*)\s*;/.exec(lines[l - 1] ?? '');
        if (!m)
            continue;
        if ((constProp.taintedArrayElements.get(m[1])?.size ?? 0) > 0)
            return true;
        if ((constProp.taintedCollections.get(m[1])?.size ?? 0) > 0)
            return true;
    }
    return false;
}
/**
 * Sink types whose parameter-sourced helper flows are dropped when the
 * parameter reaches the helper's return only through a constant-dead branch
 * (`if ((7 * 42) - num > 200) bar = "safe"; else bar = param;`).
 */
const DEAD_BRANCH_CHECKED_SINKS = new Set([
    'sql_injection', 'trust_boundary', 'path_traversal', 'ldap_injection', 'xpath_injection',
]);
/**
 * Do the defs a callee source creates reach a `return` of the callee? (Java, JS, TS)
 * Follows def-use chains forward (a use of a reached def reaches the locals
 * defined on its line), so an overwrite before the return ends the chain.
 * A source on the return line itself reaches it.
 */
function calleeSourceReachesReturn(graph, code, startLine, endLine, sourceLine) {
    const lines = code.split('\n');
    const returnLines = new Set();
    for (let l = startLine; l <= endLine; l++) {
        if (/^\s*return\b/.test(lines[l - 1] ?? ''))
            returnLines.add(l);
    }
    if (returnLines.size === 0)
        return true; // nothing to prove against: keep the source
    if (returnLines.has(sourceLine))
        return true;
    const inRange = (l) => l >= startLine && l <= endLine;
    // A statement can span lines (`String e =\n new String(\n … d.getBytes()));`):
    // the def sits on its first line, the uses on later ones.
    const ends = (l) => /[;{}]\s*$/.test((lines[l - 1] ?? '').replace(/\/\/.*$/, '').trimEnd());
    const statementStart = (l) => {
        let s = l;
        while (s > startLine && !ends(s - 1) && (lines[s - 2] ?? '').trim() !== '')
            s--;
        return s;
    };
    const reached = new Set(graph.ir.dfg.defs.filter(d => d.line === sourceLine && d.kind === 'local').map(d => d.id));
    if (reached.size === 0)
        return true; // the source defines nothing we can follow
    let changed = true;
    while (changed) {
        changed = false;
        for (const u of graph.ir.dfg.uses) {
            if (u.def_id === null || !reached.has(u.def_id) || !inRange(u.line))
                continue;
            const stmt = statementStart(u.line);
            if (returnLines.has(u.line) || returnLines.has(stmt))
                return true;
            for (const d of graph.ir.dfg.defs) {
                if ((d.line === u.line || d.line === stmt) && d.kind === 'local' && !reached.has(d.id)) {
                    reached.add(d.id);
                    changed = true;
                }
            }
            // An element or field store (`arr[i] = name + "=" + value;`, `o.f = value;`)
            // defines no local, but the value now lives in the base: follow the base's
            // def (plexus-utils `getEnvironmentVariables()` fills an array it returns).
            // Container calls (`map.put`, `list.add`) are not followed: the keyed
            // overwrite cases above depend on them ending the chain.
            const base = storeBase(lines[stmt - 1] ?? '');
            if (base && base !== u.variable) {
                for (const b of graph.ir.dfg.uses) {
                    if ((b.line === u.line || b.line === stmt) && b.variable === base &&
                        b.def_id !== null && !reached.has(b.def_id)) {
                        reached.add(b.def_id);
                        changed = true;
                    }
                }
            }
        }
    }
    return false;
}
/** `arr[i] = …` / `arr[i][j] = …` / `obj.field = …` → the base local's name; else null. */
function storeBase(line) {
    const m = /^\s*([A-Za-z_]\w*)\s*(?:\[[^\]=]*\]\s*)+=(?!=)/.exec(line) ??
        /^\s*([A-Za-z_]\w*)\s*\.\s*[A-Za-z_]\w*\s*=(?!=)/.exec(line);
    if (!m || m[1] === 'this')
        return null;
    return m[1];
}
/** cognium-dev#590 — connect a source inside a callee to a sink in the caller. */
function appendCalleeSourceCallerSinkFlows(graph, sources, sinks, interProc, additionalFlows, fileCode, constProp, returnReachCode) {
    const types = graph.ir.types ?? [];
    for (const edge of interProc.callEdges) {
        const callee = interProc.methodNodes.get(edge.calleeMethod);
        if (!callee)
            continue;
        // Java and JS/TS (with #992's try defs): a source the callee overwrites before it returns
        // (`bar = map.get("keyB"); bar = map.get("keyA"); return bar;`) does not
        // reach the caller. Parameters are kept here; their live reach is the
        // dead-branch check below.
        const calleeSources = sources.filter(s => s.line >= callee.startLine && s.line <= callee.endLine &&
            (!returnReachCode || s.type === 'interprocedural_param' ||
                calleeSourceReachesReturn(graph, returnReachCode, callee.startLine, callee.endLine, s.line)));
        if (calleeSources.length === 0)
            continue;
        const assignee = graph.ir.dfg.defs.find(d => d.line === edge.callLine && d.kind === 'local');
        if (!assignee?.variable)
            continue;
        // A source inside the callee taints the caller only through the value the
        // callee returns. Constant propagation evaluates that return with the
        // callee's arguments (map keys, list indexes, constant branches, switch
        // arms), and the DFG flows it vetoes are not reported either. When it has
        // the assignee as a tracked, untainted value, the callee's source does not
        // reach the return (OWASP `doSomething` helpers: `map.get("keyA")` after a
        // `map.get("keyB")`, `if ((7 * 42) - num > 200)`, `valuesList.get(1)`).
        // Its verdict is informed only when it saw tainted data go into the call:
        // a value from another file (`scr.getTheParameter(…)`) is not a source to
        // it, and then "clean" means "never tainted here", not "the callee drops it".
        if (constProp &&
            callArgumentIsConstPropTainted(graph, constProp, edge.callerMethod, edge.callLine) &&
            assigneeIsConstPropClean(constProp, edge.callerMethod, assignee.variable) &&
            !(fileCode && calleeReturnsTaintedContainer(constProp, fileCode, callee.startLine, callee.endLine))) {
            continue;
        }
        const derivedLocals = localsDerivedFromAssignee(graph, assignee.variable, assignee.line);
        for (const sink of sinks) {
            if (sink.type === 'external_taint_escape')
                continue;
            if (sink.line <= edge.callLine)
                continue;
            if (enclosingMethodName(types, sink.line) !== edge.callerMethod)
                continue;
            const sinkVar = sinkVariableConsumingDerived(graph, sink, derivedLocals);
            if (!sinkVar)
                continue;
            if (additionalFlows.some(f => f.source_line === calleeSources[0].line && f.sink_line === sink.line)) {
                continue;
            }
            const source = calleeSources[0];
            if (fileCode &&
                source.type === 'interprocedural_param' &&
                source.variable &&
                DEAD_BRANCH_CHECKED_SINKS.has(sink.type) &&
                interproceduralParamReachIsDeadBranchOnly(fileCode, callee.startLine, callee.endLine, source.variable, assignee.variable)) {
                continue;
            }
            // cognium-dev#913 / #914 / #916 / #917 — the helper's return value cannot
            // carry any of its parameters on a live path (constant / literal-slot /
            // folded-ternary returns). Every source inside the callee must be a
            // parameter source, and none may reach the return: a helper taking
            // `(request, param)` is judged on both, and a real source inside the
            // callee is never gated here.
            if (fileCode &&
                HELPER_RETURN_GATED_SINKS.has(sink.type) &&
                calleeSources.every(s => (s.type === 'interprocedural_param' || s.type === 'plugin_param') && !!s.variable) &&
                !calleeReturnMayCarryParam(fileCode, callee.startLine, callee.endLine, calleeSources.map(s => s.variable))) {
                continue;
            }
            // cognium-dev#917 S4 / #913 S4 / #914 S4 / #1197 — pass-through helpers must not reach sinks when
            // the matching caller argument has no request-derived source (SeparateClassRequest.getTheValue).
            // sql_injection / command_injection / path_traversal / xss / format_string / ldap_injection (#1197): instance inner-class helpers only;
            // static helpers can still carry param (e.g. #913 BenchmarkTest02625, #914 BenchmarkTest01929).
            if (fileCode &&
                (sink.type === 'trust_boundary' ||
                    ((sink.type === 'sql_injection' ||
                        sink.type === 'command_injection' ||
                        sink.type === 'path_traversal' ||
                        sink.type === 'xss' ||
                        sink.type === 'format_string' ||
                        sink.type === 'ldap_injection') &&
                        javaHelperCallHasInstanceReceiver(graph, edge))) &&
                calleeSources.every(s => (s.type === 'interprocedural_param' || s.type === 'plugin_param') && !!s.variable) &&
                skipPassThroughTrustBoundaryWithoutHttpArg(graph, fileCode, edge, callee.startLine, callee.endLine, sources, calleeSources.map(s => s.variable))) {
                continue;
            }
            additionalFlows.push({
                source_line: source.line,
                sink_line: sink.line,
                source_type: source.type,
                sink_type: sink.type,
                path: [
                    { variable: source.location, line: source.line, type: 'source' },
                    { variable: assignee.variable, line: edge.callLine, type: 'use' },
                    { variable: sinkVar, line: sink.line, type: 'sink' },
                ],
                confidence: sink.confidence * source.confidence * 0.85,
                sanitized: false,
            });
        }
    }
}
/**
 * True when `param` would taint `local` only if dead-branch lines are counted
 * (e.g. OWASP #913 `else bar = param`), not when live propagation also reaches
 * `local` (list/Base64 helpers — cognium-dev#913 round 2).
 */
function interproceduralParamReachIsDeadBranchOnly(code, startLine, endLine, paramName, localName) {
    if (paramName === localName)
        return false;
    const lines = code.split('\n');
    const slice = lines.slice(startLine - 1, endLine);
    const sliceText = slice.join('\n');
    const dead = computeDeadJavaBranchLines(slice);
    const onLivePaths = buildJavaTaintedVars(sliceText, new Set([paramName]), dead);
    const ifDeadLinesCount = buildJavaTaintedVars(sliceText, new Set([paramName]), new Set());
    return ifDeadLinesCount.has(localName) && !onLivePaths.has(localName);
}
/**
 * cognium-dev#915 — return expressions that are only a context HTML encoder call
 * (no raw parameter passthrough), e.g. OWASP BenchmarkTest01048 inner-class `Test`.
 */
function javaCalleeReturnIsHtmlEncoderOnly(expr) {
    const t = expr.trim();
    if (!t)
        return false;
    const enc = /^(?:(?:org\.springframework\.web\.util\.)?HtmlUtils\.htmlEscape(?:Decimal|Hex)?|(?:org\.apache\.commons\.lang\.)?StringEscapeUtils\.escapeHtml(?:3|4)?|org\.owasp\.esapi\.ESAPI\.encoder\(\)\.encodeForHTML|Encode\.forHtml(?:Content|Attribute)?|Escaper\.escapeHtml|HtmlEscapers\.escapeHtml)\s*\([^)]*\)\s*$/;
    if (enc.test(t))
        return true;
    if (/^new\s+String\s*\([^)]*\)\s*$/.test(t))
        return false;
    return false;
}
/** Sink types whose caller-side flow is dropped when the helper cannot return the parameter. */
const HELPER_RETURN_GATED_SINKS = new Set([
    'sql_injection',
    'trust_boundary',
    'command_injection',
    'path_traversal',
    // #976: the same helper shapes feed LDAP and XPath sinks (OWASP ldapi/xpathi).
    'ldap_injection',
    'xpath_injection',
    // #915: the same helper shapes feed XSS sinks (OWASP xss inner-class `Test`), and a
    // `getWriter().format(locale, bar, …)` sink is both xss and format_string on one line.
    'xss',
    'format_string',
]);
/**
 * Can the callee's return value carry any of `sourceVars` (or a declared
 * parameter) on a live path?
 * cognium-dev#913 / #914 / #916 / #917.
 *
 * Conservative: answers false (gate the flow) only when every `return` on a live
 * path is understood and none can carry the parameter. A return expression that
 * mentions the parameter or anything derived from it, or a callee with no
 * readable `return`, answers true.
 * Derivation uses `buildJavaTaintedVars` with slot tracking, so `list.get(1)`
 * after `list.remove(0)`, `map.get("<literal key>")` and a ternary whose
 * condition folds to a constant pick the value actually returned.
 */
export function calleeReturnMayCarryParam(code, startLine, endLine, sourceVars) {
    const raw = code.split('\n').slice(startLine - 1, endLine);
    // Seed with the helper's declared parameters as well as the sources found in
    // it: a `plugin_param` on `bar = (String) map.get("keyB")` stands for the
    // parameter stored under that key, which the slot tables resolve.
    const paramNames = [...sourceVars, ...javaMethodParamNames(raw)];
    const dead = computeDeadJavaBranchLines(raw);
    const inlined = new Set();
    const slice = joinWrappedStatements(raw, inlined);
    // The tracker follows assignments. A receiver mutated by a call with a carried
    // argument (`sb.append(param)`, `parts.addAll(list)`) carries it too, so it is
    // added as a seed and the tracker re-run until nothing new is reached.
    const text = slice.join('\n');
    const seeds = new Set(paramNames);
    // Receivers that carry a value only because they were mutated with it: their
    // declaration (`new String[n]`, `new StringBuilder()`) never does.
    const mutated = new Set();
    let live = new Set(seeds);
    for (let round = 0; round < 8; round++) {
        live = new Set([...seeds, ...buildJavaTaintedVars(text, seeds, dead, { trackSlots: true }).keys()]);
        let grew = false;
        for (let i = 0; i < slice.length; i++) {
            if (dead.has(i))
                continue;
            for (const call of slice[i].matchAll(/([A-Za-z_]\w*)\s*\.\s*[A-Za-z_]\w*\s*\(([^;]*)\)/g)) {
                if (live.has(call[1]))
                    continue;
                const args = call[2].replace(/"(?:[^"\\]|\\.)*"/g, ' ').match(/[\p{L}\p{N}_]+/gu) ?? [];
                if (args.some(t => live.has(t))) {
                    seeds.add(call[1]);
                    mutated.add(call[1]);
                    grew = true;
                }
            }
            // An element or field store (`vars[i] = name + "=" + value;`, `o.f = value;`)
            // carries the value into its base (plexus-utils getEnvironmentVariables()).
            const store = /^\s*([A-Za-z_]\w*)\s*(?:(?:\[[^\]=]*\]\s*)+|\.\s*[A-Za-z_]\w*\s*)=(?!=)\s*(.*?);?\s*$/.exec(slice[i]);
            if (store && store[1] !== 'this' && !live.has(store[1])) {
                const rhs = store[2].replace(/"(?:[^"\\]|\\.)*"/g, ' ').match(/[\p{L}\p{N}_]+/gu) ?? [];
                if (rhs.some(t => live.has(t))) {
                    seeds.add(store[1]);
                    mutated.add(store[1]);
                    grew = true;
                }
            }
        }
        if (!grew)
            break;
    }
    let sawReturn = false;
    for (let i = 0; i < slice.length; i++) {
        if (dead.has(i) || !/^\s*return\b/.test(slice[i]))
            continue;
        const m = /^\s*return\b\s*(.*?)\s*;\s*(?:\/\/.*)?$/.exec(slice[i]);
        if (!m)
            return true; // could not read this return
        sawReturn = true;
        const expr = m[1];
        if (javaCalleeReturnIsHtmlEncoderOnly(expr))
            continue;
        const bare = /^[A-Za-z_]\w*$/.test(expr) ? expr : null;
        if (bare && mutated.has(bare))
            return true;
        if (bare && live.has(bare)) {
            // The tracker is flow-insensitive: `bar = map.get("tainted-key"); bar =
            // map.get("safe-key"); return bar;` reaches it either way. Judge the
            // assignment that actually reaches this return instead, when there is one.
            const def = mustReachingAssignment(slice, dead, i, bare, inlined);
            if (!def)
                return true;
            if (javaCalleeReturnIsHtmlEncoderOnly(def.rhs))
                continue;
            const upTo = slice.slice(0, def.line);
            upTo.push(`__helperReturn = ${def.rhs};`);
            const atDef = buildJavaTaintedVars(upTo.join('\n'), seeds, dead, { trackSlots: true });
            if (atDef.has('__helperReturn'))
                return true;
            continue;
        }
        const idents = (expr.replace(/"(?:[^"\\]|\\.)*"/g, ' ').replace(/'(?:[^'\\]|\\.)'/g, ' ').match(/[\p{L}\p{N}_]+/gu) ?? []);
        if (idents.some(t => live.has(t)))
            return true;
    }
    return !sawReturn;
}
/** Parameter names from a Java method header (the lines before its body's `{`). */
function javaMethodParamNames(lines) {
    const header = lines.join('\n').split('{')[0];
    const open = header.indexOf('(');
    if (open < 0)
        return [];
    let depth = 0;
    let end = -1;
    for (let k = open; k < header.length; k++) {
        if (header[k] === '(')
            depth++;
        else if (header[k] === ')' && --depth === 0) {
            end = k;
            break;
        }
    }
    if (end < 0)
        return [];
    const names = [];
    let angle = 0;
    let piece = '';
    for (const c of header.slice(open + 1, end) + ',') {
        if (c === '<')
            angle++;
        else if (c === '>')
            angle--;
        if (c === ',' && angle === 0) {
            const m = /([A-Za-z_]\w*)\s*(?:\[\s*\])*\s*$/.exec(piece.trim());
            if (m)
                names.push(m[1]);
            piece = '';
        }
        else
            piece += c;
    }
    return names;
}
/**
 * Join each statement that wraps over several lines onto its first line and
 * leave the continuation lines blank, so line indices (and dead-branch lines)
 * still line up: `bar =\n  new String(\n    param.getBytes());` reads as one
 * assignment. Control-flow headers (`if (x)` with the statement on the next
 * line) and annotations are left as they are, as are comment lines.
 */
function joinWrappedStatements(lines, inlined) {
    const out = [...lines];
    const ends = /[;{}:]\s*(?:\/\/.*)?$/;
    const header = /^\s*(?:if|else|for|while|do|switch|case|default|try|catch|finally|synchronized)\b|^\s*@|^\s*(?:\/\/|\/?\*)/;
    for (let i = 0; i < out.length; i++) {
        const line = out[i];
        if (line.trim() === '' || ends.test(line) || header.test(line))
            continue;
        let joined = line;
        let j = i + 1;
        for (; j < out.length && j < i + 15; j++) {
            joined += ' ' + out[j].trim();
            if (ends.test(out[j]))
                break;
        }
        if (j >= out.length || j >= i + 15)
            continue; // never terminated: leave it alone
        out[i] = joined;
        for (let k = i + 1; k <= j; k++)
            out[k] = '';
        i = j;
    }
    return out.map((line, i) => {
        const body = inlineControlBody(line);
        if (body !== line)
            inlined.add(i);
        return body;
    });
}
/**
 * `if (c) bar = param;` → `bar = param;` (also `else …`, `else if (c) …`,
 * `for (…) …`, `while (…) …`). The tracker anchors assignments at the start of
 * the line, so a one-line branch body was invisible to it. Dead branches were
 * already computed on the original lines, so only the reading changes.
 */
function inlineControlBody(line) {
    let rest = line;
    const indent = /^\s*/.exec(line)[0];
    for (let guard = 0; guard < 4; guard++) {
        const t = rest.trimStart();
        const elseM = /^(?:\}\s*)?else\b\s*/.exec(t);
        if (elseM && !/^(?:\}\s*)?else\s+if\b/.test(t)) {
            rest = t.slice(elseM[0].length);
            continue;
        }
        const head = /^(?:\}\s*)?(?:else\s+)?(?:if|for|while)\s*\(/.exec(t);
        if (!head)
            break;
        // Skip the balanced condition.
        let depth = 1;
        let k = head[0].length;
        for (; k < t.length && depth > 0; k++) {
            if (t[k] === '(')
                depth++;
            else if (t[k] === ')')
                depth--;
        }
        if (depth !== 0)
            return line;
        rest = t.slice(k);
    }
    const body = rest.trim();
    if (body === '' || body === rest.trim() && body === line.trim() || body.startsWith('{'))
        return line;
    return indent + body;
}
/**
 * The assignment to `name` that must reach the `return` on slice line `retLine`:
 * the closest preceding single-line `name = …;` in the same block, with no
 * assignment to `name` in a nested block after it and no exit from the block in
 * between. `null` when there is no such assignment (the caller then stays
 * conservative).
 */
function mustReachingAssignment(slice, dead, retLine, name, 
/** lines that were a one-line branch body: an assignment there is conditional */
inlined) {
    // Brace depth at the start of each line, string and char literals skipped.
    const depth = [];
    let d = 0;
    for (const line of slice) {
        depth.push(d);
        const code = line.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/'(?:[^'\\]|\\.)'/g, "''").replace(/\/\/.*$/, '');
        for (const c of code) {
            if (c === '{')
                d++;
            else if (c === '}')
                d--;
        }
    }
    const target = depth[retLine];
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const assign = new RegExp(`^\\s*(?:(?:final\\s+)?[A-Za-z_][\\w.]*(?:\\s*<[^>]*>)?(?:\\s*\\[\\s*\\])*\\s+)?${esc}\\s*=\\s*(.+?);\\s*(?://.*)?$`);
    const mentionsAssign = new RegExp(`(?<![\\w.])${esc}\\s*=(?!=)`);
    for (let j = retLine - 1; j >= 0; j--) {
        if (depth[j] < target)
            return null; // left the return's block
        if (dead.has(j))
            continue;
        if (!mentionsAssign.test(slice[j]))
            continue;
        if (depth[j] > target || inlined.has(j))
            return null; // a conditional reassignment
        const m = assign.exec(slice[j]);
        if (!m)
            return null; // wrapped or compound assignment
        return { line: j, rhs: m[1] };
    }
    return null;
}
/** DFG-forward names reachable from a helper-return assignment LHS (same file). */
function localsDerivedFromAssignee(graph, seedVar, seedLine) {
    const defs = graph.ir.dfg.defs;
    const chains = graph.ir.dfg.chains ?? [];
    const seedDefs = defs.filter(d => d.variable === seedVar && d.line === seedLine && d.kind === 'local');
    if (seedDefs.length === 0)
        return new Set([seedVar]);
    const defIds = new Set(seedDefs.map(d => d.id));
    const frontier = seedDefs.map(d => d.id);
    const visited = new Set(frontier);
    while (frontier.length > 0) {
        const cur = frontier.shift();
        for (const ch of chains) {
            if (ch.from_def !== cur || visited.has(ch.to_def))
                continue;
            visited.add(ch.to_def);
            defIds.add(ch.to_def);
            frontier.push(ch.to_def);
        }
    }
    const names = new Set([seedVar]);
    for (const d of defs) {
        if (d.variable && defIds.has(d.id))
            names.add(d.variable);
    }
    return names;
}
function sinkVariableConsumingDerived(graph, sink, derived) {
    for (const u of graph.usesAtLine(sink.line)) {
        if (u.variable && derived.has(u.variable))
            return u.variable;
    }
    for (const call of graph.callsByLine.get(sink.line) ?? []) {
        for (const arg of call.arguments ?? []) {
            if (arg.variable && derived.has(arg.variable))
                return arg.variable;
            if (arg.expression) {
                for (const v of derived) {
                    const re = new RegExp(`\\b${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
                    if (re.test(arg.expression))
                        return v;
                }
            }
        }
    }
    return undefined;
}
function enclosingMethodName(types, line) {
    for (const type of types) {
        for (const method of type.methods) {
            if (line >= method.start_line && line <= method.end_line) {
                return method.name;
            }
        }
    }
    return null;
}
/**
 * Skip interprocedural trust_boundary when every callee parameter maps to a
 * caller argument fed only by SeparateClassRequest.getTheValue (OWASP safe
 * BenchmarkTest01802), not getTheParameter or other http-tainted inputs.
 */
function javaHelperCallHasInstanceReceiver(graph, edge) {
    const callSite = graph.ir.calls?.find(c => c.location.line === edge.callLine && (c.in_method ?? null) === edge.callerMethod);
    const recv = callSite?.receiver?.trim();
    return !!recv;
}
function skipPassThroughTrustBoundaryWithoutHttpArg(graph, fileCode, edge, calleeStart, calleeEnd, fileSources, paramVars) {
    const lines = fileCode.split('\n');
    const paramNames = javaMethodParamNames(lines.slice(calleeStart - 1, calleeEnd));
    const callSite = graph.ir.calls?.find(c => c.location.line === edge.callLine && (c.in_method ?? null) === edge.callerMethod);
    for (const paramVar of paramVars) {
        const idx = paramNames.indexOf(paramVar);
        if (idx < 0)
            continue;
        const fromCall = callSite?.arguments?.find(a => a.position === idx);
        const argVar = fromCall?.variable ??
            (fromCall?.expression && /^[A-Za-z_]\w*$/.test(fromCall.expression.trim())
                ? fromCall.expression.trim()
                : undefined);
        if (!argVar)
            return false;
        const hasHttp = fileSources.some(s => s.variable === argVar &&
            s.line <= edge.callLine &&
            s.line < calleeStart &&
            s.type.startsWith('http_') &&
            (s.in_method ? s.in_method === edge.callerMethod : true));
        if (hasHttp)
            return false;
        if (!callerArgFromSeparateClassGetTheValue(fileCode, edge.callLine, argVar)) {
            return false;
        }
    }
    return true;
}
/** True when `argVar` is assigned from SeparateClassRequest.getTheValue before `callLine`. */
function callerArgFromSeparateClassGetTheValue(fileCode, callLine, argVar) {
    const lines = fileCode.split('\n');
    const assignRe = new RegExp(`\\b${argVar}\\s*=`);
    for (let i = callLine - 2; i >= 0; i--) {
        const line = lines[i] ?? '';
        if (!assignRe.test(line))
            continue;
        if (/\.getTheValue\s*\(/.test(line))
            return true;
        if (/\.getTheParameter\s*\(/.test(line))
            return false;
        return false;
    }
    return false;
}
/**
 * JS/TS: true when every argument of the sink call is built from literals
 * alone, so no parameter of the callee (or anything derived from it) can be
 * what the sink receives. A literal may be passed through calls whose callee
 * is not a value of the method (`bold('…')`, `colors.red('…')`,
 * `' '.repeat(60)`); any other identifier, an interpolation hole, `this`, or a
 * call on a parameter or local of the method keeps the sink. Unknown shape
 * (the call is not found) keeps the sink.
 */
export function jsSinkArgsAreConstant(ir, method, sink) {
    const atLine = ir.calls.filter(c => c.location.line === sink.line &&
        (!sink.method || c.method_name === sink.method) &&
        (sink.callColumn === undefined || c.location.column === sink.callColumn));
    if (atLine.length !== 1)
        return false;
    const args = atLine[0].arguments;
    if (args.length === 0)
        return false;
    const values = new Set(method.parameters.map(p => p.name));
    for (const def of ir.dfg?.defs ?? []) {
        if (def.line >= method.startLine && def.line <= method.endLine)
            values.add(def.variable);
    }
    return args.every(a => jsExpressionIsConstant(a.expression ?? '', values));
}
const JS_KEYWORD_CONSTANTS = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity']);
/** True when `expr` holds no value other than literals (see `jsSinkArgsAreConstant`). */
export function jsExpressionIsConstant(expr, values) {
    if (expr.trim() === '')
        return false;
    // A template literal with an interpolation hole is not a constant.
    if (/`(?:[^`\\]|\\.)*\$\{/.test(expr))
        return false;
    const bare = expr
        .replace(/`(?:[^`\\]|\\.)*`/g, ' 0 ')
        .replace(/'(?:[^'\\\n]|\\.)*'/g, ' 0 ')
        .replace(/"(?:[^"\\\n]|\\.)*"/g, ' 0 ');
    if (/[`'"]/.test(bare))
        return false; // unbalanced quote: not a shape we read
    // Built from literals: a bare call such as `security.denyAll()` carries no
    // literal and stays a sink (its value is not read off the text).
    if (!/\b0\b|\b\d/.test(bare))
        return false;
    // Callee chains: `bold(`, `colors.red(`, `.repeat(` — the root must not be a
    // value of the method, and the chain must be called.
    const callee = /(?<![\w$.])([A-Za-z_$][\w$]*)((?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*\(/g;
    let rest = bare;
    for (const m of bare.matchAll(callee)) {
        if (m[1] === 'this' || values.has(m[1]))
            return false;
    }
    rest = rest.replace(callee, ' (').replace(/\.\s*[A-Za-z_$][\w$]*\s*\(/g, ' (');
    rest = rest.replace(/\b\d[\w.]*\b/g, ' ');
    for (const id of rest.match(/[A-Za-z_$][\w$]*/g) ?? []) {
        if (!JS_KEYWORD_CONSTANTS.has(id))
            return false;
    }
    return true;
}
export function csharpParamReachesSink(code, method, taintedArgs, sink, credit) {
    // CRLF files leave `\r` on every line, which `.` and `$` will not cross.
    const lines = code.split(/\r?\n/);
    const params = taintedArgs.length > 0
        ? method.parameters.filter(p => taintedArgs.includes(p.position))
        : method.parameters;
    if (params.length === 0)
        return true;
    const derived = new Set(params.map(p => p.name));
    // A name inside a string literal is text, not a use: `"… WHERE name = @name"`
    // does not mention the parameter `name`. Interpolation holes are real uses.
    const codeOf = (text) => text
        .replace(/\$@?"(?:[^"\\]|\\.)*"/g, lit => ' ' + [...lit.matchAll(/\{([^}]*)\}/g)].map(x => x[1]).join(' ') + ' ')
        .replace(/@?"(?:[^"\\]|\\.)*"/g, ' ')
        .replace(/'(?:[^'\\]|\\.)'/g, ' ');
    const mentionsDerived = (text) => {
        const bare = codeOf(text);
        return [...derived].filter(v => new RegExp(`(?<![\\w.])${v}(?![\\w])`).test(bare));
    };
    const assignRe = /^\s*(?:var\s+|[A-Za-z_][\w.<>[\]?]*\s+)?([A-Za-z_]\w*)\s*=(?!=)\s*(.+)$/;
    const objectWriteRe = /^\s*([A-Za-z_]\w*)\s*\.\s*[A-Za-z_]\w*\s*(?:\+?=(?!=)|\()(.*)$/;
    for (let i = method.startLine + 1; i < sink.line; i++) {
        const text = lines[i - 1] ?? '';
        const assign = assignRe.exec(text);
        if (assign) {
            if (mentionsDerived(assign[2]).length > 0)
                derived.add(assign[1]);
            else if (!params.some(p => p.name === assign[1]))
                derived.delete(assign[1]);
            continue;
        }
        const write = objectWriteRe.exec(text);
        if (write && mentionsDerived(write[2]).length > 0)
            derived.add(write[1]);
    }
    // The sink statement, joined when it wraps over several lines.
    let statement = lines[sink.line - 1] ?? '';
    for (let i = sink.line; i < lines.length && i < sink.line + 6 && !/[;{}]\s*$/.test(statement.trimEnd()); i++) {
        statement += ' ' + (lines[i] ?? '').trim();
    }
    const reaching = mentionsDerived(statement);
    if (reaching.length === 0)
        return false;
    if (!credit)
        return true;
    const safe = new Set([...credit.sanitizedVarsAt(sink.type, sink.line), ...credit.guardedVarsAt(sink.type, sink.line)]);
    return reaching.some(v => !safe.has(v));
}
/**
 * JS/TS: a test of whether a source on a given line can reach a call made in a
 * given function, judged on the call graph: the source sits in that function,
 * in one that calls it directly or through others, or outside every function
 * (module scope). Function names are matched by simple name, so two methods of
 * the same name in different classes both count (the looser answer).
 */
/**
 * cognium-dev #1381 — RxJS subscribe callbacks are extracted as synthetic
 * `subscribe_handler` callers; http_body sources on the enclosing `.subscribe(`
 * line still sit in `load()`. Accept when the call line forwards the source
 * param into this callee.
 */
function isSubscribeCallbackForwardingToCallee(code, callLine, sourceVar, calleeMethodName) {
    const lines = code.split('\n');
    const start = Math.max(0, callLine - 4);
    const window = lines.slice(start, Math.min(callLine + 2, lines.length)).join('\n');
    if (!/\.subscribe\s*\(/.test(window))
        return false;
    const callLineText = lines[callLine - 1] ?? '';
    const escaped = sourceVar.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const calleeShort = calleeMethodName.split('.').pop() ?? calleeMethodName;
    return new RegExp(`\\bthis\\.${calleeShort}\\s*\\(\\s*${escaped}\\b`).test(callLineText);
}
function makeSourceReachesCaller(ir, edges) {
    const callersOf = new Map();
    for (const e of edges) {
        const callee = e.calleeMethod.split('.').pop() ?? e.calleeMethod;
        let set = callersOf.get(callee);
        if (!set) {
            set = new Set();
            callersOf.set(callee, set);
        }
        set.add(e.callerMethod);
    }
    const ancestors = new Map();
    const ancestorsOf = (fn) => {
        const cached = ancestors.get(fn);
        if (cached)
            return cached;
        const seen = new Set([fn]);
        const queue = [fn];
        while (queue.length > 0) {
            for (const c of callersOf.get(queue.shift()) ?? []) {
                if (!seen.has(c)) {
                    seen.add(c);
                    queue.push(c);
                }
            }
        }
        ancestors.set(fn, seen);
        return seen;
    };
    const methodOfLine = (line) => {
        let best = null;
        for (const t of ir.types ?? []) {
            for (const m of t.methods ?? []) {
                if (line < m.start_line || line > m.end_line)
                    continue;
                if (!best || m.end_line - m.start_line < best.end_line - best.start_line)
                    best = m;
            }
        }
        return best?.name ?? null;
    };
    return (sourceLine, callerMethod) => {
        const fn = methodOfLine(sourceLine);
        if (fn === null)
            return true;
        return ancestorsOf(callerMethod.split('.').pop() ?? callerMethod).has(fn);
    };
}
/** The line range of the innermost method around `line`, or `null`. */
function enclosingMethodRange(types, line) {
    let best = null;
    for (const t of types) {
        for (const m of t.methods) {
            if (line < m.start_line || line > m.end_line)
                continue;
            if (best === null || m.end_line - m.start_line < best[1] - best[0])
                best = [m.start_line, m.end_line];
        }
    }
    return best;
}
/** The earliest source inside the innermost method around `sinkLine`, at or above it, or `null`. */
function sourceInSinkMethod(types, sources, sinkLine) {
    const range = enclosingMethodRange(types, sinkLine);
    if (range === null)
        return null;
    let best = null;
    for (const s of sources) {
        if (s.line < range[0] || s.line > sinkLine)
            continue;
        if (best === null || s.line < best.line)
            best = s;
    }
    return best;
}
//# sourceMappingURL=interprocedural-pass.js.map