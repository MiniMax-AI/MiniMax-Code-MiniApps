/**
 * CrossFilePass
 *
 * Project-level pass that uses the CrossFileResolver to surface taint flows
 * that cross file boundaries and to map resolved inter-file calls.
 *
 * Unlike the single-file AnalysisPass instances, CrossFilePass operates across
 * the full set of files in a ProjectGraph and is invoked once after all
 * per-file analyses are complete.
 *
 * Depends on: ProjectGraph (with all files registered)
 */
import { logger } from '../../utils/logger.js';
import { sanitizerCoversSink } from '../sanitizer-index.js';
import { CSharpCredit } from './csharp-sanitizer-credit.js';
import { calleeReturnMayCarryParam, csharpParamReachesSink } from './interprocedural-pass.js';
import { addCallerCarrierHops } from '../carrier-steps.js';
export class CrossFilePass {
    run(projectGraph, 
    /** Raw source lines per file (used to populate `code` fields in paths). */
    sourceLines, options = {}) {
        const resolver = projectGraph.resolver;
        const budgetMs = options.budgetMs ?? 0;
        const startMs = Date.now();
        const budgetExceeded = () => budgetMs > 0 && Date.now() - startMs > budgetMs;
        const fileCount = projectGraph.filePaths.length;
        logger.info('cross-file: starting', { files: fileCount, budgetMs });
        // --- 1. Cross-file taint flows → TaintPath[] ----------------------------
        const phase1Start = Date.now();
        logger.debug('cross-file: phase 1/4 starting (findCrossFileTaintFlows)');
        resolver.setSourceLines?.(sourceLines); // optional: resolver stubs in tests lack it
        const flows = resolver.findCrossFileTaintFlows(budgetExceeded);
        // #366 — phase 1 can now stop mid-walk, so the flag has to be set here
        // too; previously `exceeded` could only become true at a phase boundary.
        const phase1Truncated = budgetExceeded();
        logger.info('cross-file: phase 1/4 done', {
            flows: flows.length,
            elapsedMs: Date.now() - phase1Start,
        });
        const taintPaths = flows.flatMap((flow, idx) => {
            const srcLines = sourceLines.get(flow.sourceFile) ?? [];
            const tgtLines = sourceLines.get(flow.targetFile) ?? [];
            // Look up matched sink from the target file's IR to get type + cwe.
            // Skip flows where no known sink exists at the target line — we never
            // default to 'sql_injection' because that produces massive false positives
            // for any TypeScript project that uses string manipulation helpers.
            const targetIR = projectGraph.getIR(flow.targetFile);
            if (!targetIR || targetIR.taint.sinks.length === 0)
                return [];
            const matchedSink = targetIR.taint.sinks.find(s => s.line === flow.targetLine);
            if (!matchedSink)
                return [];
            if (targetIR.meta.language === 'csharp' &&
                !csharpCalleeReachesSink(targetIR, tgtLines, flow.targetMethod, flow.taintedArgPositions, matchedSink, flow.callLine !== undefined ? srcLines[flow.callLine - 1] : undefined)) {
                return [];
            }
            return [{
                    id: `cf-${idx}`,
                    source: {
                        file: flow.sourceFile,
                        line: flow.sourceLine,
                        type: flow.sourceType,
                        code: srcLines[flow.sourceLine - 1] ?? '',
                    },
                    sink: {
                        file: flow.targetFile,
                        line: flow.targetLine,
                        type: matchedSink.type,
                        cwe: matchedSink.cwe,
                        code: tgtLines[flow.targetLine - 1] ?? '',
                    },
                    hops: [
                        {
                            file: flow.sourceFile,
                            method: '',
                            line: flow.sourceLine,
                            code: srcLines[flow.sourceLine - 1] ?? '',
                            variable: '',
                            // The call on the source's own line hands the value on from here.
                            ...(flow.callLine === flow.sourceLine ? handoff(flow) : {}),
                        },
                        // The call that hands the value to the other file, when it is not on
                        // the source line: the path reads source → call → sink.
                        ...(flow.callLine !== undefined && flow.callLine !== flow.sourceLine
                            ? [{
                                    file: flow.sourceFile,
                                    method: flow.callMethod ?? '',
                                    line: flow.callLine,
                                    code: srcLines[flow.callLine - 1] ?? '',
                                    variable: '',
                                    ...handoff(flow),
                                }]
                            : []),
                        {
                            file: flow.targetFile,
                            method: flow.targetMethod,
                            line: flow.targetLine,
                            code: tgtLines[flow.targetLine - 1] ?? '',
                            variable: '',
                        },
                    ],
                    sanitizers_in_path: [],
                    path_exists: true,
                    confidence: 0.7,
                }];
        });
        // --- 1b. Inter-procedural multi-hop taint chains -----------------------
        // Source in callee A → caller-side wrapper-return → caller-side sink-call
        // → sink in callee B.  These are flows that `findCrossFileTaintFlows()`
        // can't see because no single file has both source and sink.
        //
        // Also includes cross-instance field-binding flows
        // (`findFieldBindingTaintPaths()`): canonical Jenkins shape where one
        // class writes `this.field = param` in a `@DataBoundConstructor` and
        // another class reads that field on an aliased instance and forwards to
        // a sink.
        //
        // Phases 2-4 are individually budget-gated so a pathological 3rd phase
        // (e.g. quadratic aliasing on a large Java monorepo) cannot block
        // delivery of phase-1/2 taint paths. See #141 / 3.89.0 CHANGELOG.
        let exceeded = phase1Truncated;
        const ipPaths = [];
        if (budgetExceeded()) {
            exceeded = true;
            logger.warn('cross-file: budget exceeded after phase 1/4, skipping phases 2-4', {
                budgetMs, elapsedMs: Date.now() - startMs, partialPaths: taintPaths.length,
            });
        }
        else {
            const phase2Start = Date.now();
            logger.debug('cross-file: phase 2/4 starting (findInterproceduralTaintPaths)');
            const phase2 = resolver.findInterproceduralTaintPaths(budgetExceeded);
            ipPaths.push(...phase2);
            // JS/TS: values a module function hands back through a callback.
            ipPaths.push(...(resolver.findJsCallbackTaintPaths?.(budgetExceeded) ?? []));
            logger.info('cross-file: phase 2/4 done', {
                paths: phase2.length, elapsedMs: Date.now() - phase2Start,
            });
        }
        if (!exceeded && budgetExceeded()) {
            exceeded = true;
            logger.warn('cross-file: budget exceeded after phase 2/4, skipping phases 3-4', {
                budgetMs, elapsedMs: Date.now() - startMs, partialPaths: taintPaths.length + ipPaths.length,
            });
        }
        else if (!exceeded) {
            const phase3Start = Date.now();
            logger.debug('cross-file: phase 3/4 starting (findFieldBindingTaintPaths)');
            const phase3 = resolver.findFieldBindingTaintPaths(budgetExceeded);
            ipPaths.push(...phase3);
            const phase3b = resolver.findCSharpStaticFieldTaintPaths(budgetExceeded);
            const phase3c = resolver.findJavaStaticFieldTaintPaths(budgetExceeded);
            ipPaths.push(...phase3b, ...phase3c);
            logger.info('cross-file: phase 3/4 done', {
                paths: phase3.length + phase3b.length, elapsedMs: Date.now() - phase3Start,
            });
        }
        if (!exceeded && budgetExceeded()) {
            exceeded = true;
            logger.warn('cross-file: budget exceeded after phase 3/4, skipping phase 4', {
                budgetMs, elapsedMs: Date.now() - startMs, partialPaths: taintPaths.length + ipPaths.length,
            });
        }
        else if (!exceeded) {
            const phase4Start = Date.now();
            logger.debug('cross-file: phase 4/4 starting (findCrossInstanceAliasingPaths)');
            const phase4 = findCrossInstanceAliasingPaths(projectGraph, sourceLines);
            ipPaths.push(...phase4);
            logger.info('cross-file: phase 4/4 done', {
                paths: phase4.length, elapsedMs: Date.now() - phase4Start,
            });
        }
        for (let i = 0; i < ipPaths.length; i++) {
            const p = ipPaths[i];
            const sinkIR = projectGraph.getIR(p.sink.file);
            if (!sinkIR)
                continue;
            const matchedSink = sinkIR.taint.sinks.find(s => s.line === p.sink.line);
            if (!matchedSink)
                continue;
            const sinkHop = p.hops[p.hops.length - 1];
            const callHop = p.hops[p.hops.length - 2];
            if (sinkIR.meta.language === 'csharp' && p.calleeArgPositions && sinkHop?.kind === 'sink' &&
                !csharpCalleeReachesSink(sinkIR, sourceLines.get(p.sink.file) ?? [], sinkHop.method, p.calleeArgPositions, matchedSink, callHop?.kind === 'sink_call' ? sourceLines.get(callHop.file)?.[callHop.line - 1] : undefined)) {
                continue;
            }
            if (sinkIR.meta.language === 'java' &&
                javaHelperStopsCallerPath(sinkIR, sourceLines.get(p.sink.file) ?? [], p)) {
                continue;
            }
            const srcLines = sourceLines.get(p.source.file) ?? [];
            const tgtLines = sourceLines.get(p.sink.file) ?? [];
            // Dedup against any direct cross-file taint already emitted at the same
            // source/sink coordinates AND sink type. A field-binding / interprocedural
            // flow can legitimately land at the same coordinates as a direct flow
            // with a different vuln class (e.g. command_injection vs code_injection
            // at the same `execute()` call site). Without the type axis those get
            // silently dropped.
            const dupId = `${p.source.file}:${p.source.line}→${p.sink.file}:${p.sink.line}`;
            if (taintPaths.some(tp => tp.source.file === p.source.file && tp.source.line === p.source.line &&
                tp.sink.file === p.sink.file && tp.sink.line === p.sink.line &&
                tp.sink.type === matchedSink.type)) {
                continue;
            }
            taintPaths.push({
                id: `cf-ip-${i}-${dupId}`,
                source: {
                    file: p.source.file,
                    line: p.source.line,
                    type: p.source.type,
                    code: srcLines[p.source.line - 1] ?? '',
                },
                sink: {
                    file: p.sink.file,
                    line: p.sink.line,
                    type: matchedSink.type,
                    cwe: matchedSink.cwe,
                    code: tgtLines[p.sink.line - 1] ?? '',
                },
                hops: p.hops.map(h => ({
                    file: h.file,
                    method: h.method,
                    line: h.line,
                    code: (sourceLines.get(h.file) ?? [])[h.line - 1] ?? '',
                    variable: '',
                    ...(h.callee !== undefined ? { callee: h.callee } : {}),
                    ...(h.column !== undefined ? { column: h.column } : {}),
                })),
                sanitizers_in_path: [],
                path_exists: true,
                confidence: p.confidence,
            });
        }
        // --- 2. Resolved inter-file calls → CrossFileCall[] --------------------
        // `args_mapping[].taint_propagates` is populated from the callee's
        // `taintedParams` summary so callers can see at a glance which args of
        // a cross-file call lead to a downstream sink.
        const crossFileCalls = [];
        for (const filePath of projectGraph.filePaths) {
            const resolved = resolver.getResolvedCallsFromFile(filePath);
            for (const rc of resolved) {
                if (rc.sourceFile === rc.targetFile)
                    continue; // same-file, skip
                const calleeInfo = resolver.getMethodTaintInfo(rc.targetMethod);
                const taintedParamSet = new Set(calleeInfo?.taintedParams ?? []);
                crossFileCalls.push({
                    id: `${rc.sourceFile}:${rc.call.location.line}:${rc.targetMethod}`,
                    from: {
                        file: rc.sourceFile,
                        method: rc.call.in_method ?? '',
                        line: rc.call.location.line,
                    },
                    to: {
                        file: rc.targetFile,
                        method: rc.targetMethod,
                        line: 0, // target line resolved via symbol table if needed
                    },
                    args_mapping: (rc.call.arguments ?? []).map((_, i) => ({
                        caller_arg: i,
                        callee_param: i,
                        taint_propagates: taintedParamSet.has(i),
                    })),
                    resolved: rc.resolution === 'exact',
                });
            }
        }
        // --- 2b. Sanitizer post-filter (cognium-dev #239 C4 residual — 3.159.0)
        // ---------------------------------------------------------------------
        // The per-file `TaintPropagationPass` already consults sanitizers, but
        // the cross-file phases (1 direct, 2 interprocedural, 3 field-binding,
        // 4 aliasing) build flows from raw source/sink coordinates without
        // consulting either file's sanitizers. When the same source and sink
        // live in the same file (a legitimate output shape when the cross-file
        // resolver picks up a chain that never actually escapes the file), a
        // sanitizer between them was previously ignored — producing an
        // "intra-file" FP surface via the cross-file result.
        //
        // Filter is two-tier:
        //   - Same-file paths: drop when any sanitizer between source.line and
        //     sink.line covers sink.type.
        //   - Cross-file paths: drop when a sanitizer AT sink.line covers
        //     sink.type in the sink-file's IR (mirrors InterproceduralPass).
        const filteredTaintPaths = taintPaths.filter(tp => {
            const sinkIR = projectGraph.getIR(tp.sink.file);
            if (!sinkIR)
                return true;
            const sinkTypeStr = tp.sink.type;
            if (tp.source.file === tp.sink.file) {
                const lo = Math.min(tp.source.line, tp.sink.line);
                const hi = Math.max(tp.source.line, tp.sink.line);
                for (const san of sinkIR.taint.sanitizers ?? []) {
                    if (san.line < lo || san.line > hi)
                        continue;
                    if (sanitizerCoversSink(san, sinkTypeStr)) {
                        return false;
                    }
                }
                return true;
            }
            for (const san of sinkIR.taint.sanitizers ?? []) {
                if (san.line !== tp.sink.line)
                    continue;
                if (sanitizerCoversSink(san, sinkTypeStr)) {
                    return false;
                }
            }
            return true;
        });
        // --- 2c. Caller-side steps --------------------------------------------
        // The assignments between the source and the call that carry the value
        // (`data = schema.load(payload)`, `url = data.pop('u')`) become hops.
        addCallerCarrierHops(filteredTaintPaths, file => projectGraph.getIR(file), sourceLines);
        // --- 3. Type hierarchy --------------------------------------------------
        const typeHierarchy = projectGraph.typeHierarchy.toTypeHierarchyData();
        logger.info('cross-file: complete', {
            totalMs: Date.now() - startMs,
            paths: filteredTaintPaths.length,
            crossFileCalls: crossFileCalls.length,
            budgetExceeded: exceeded,
        });
        const result = { crossFileCalls, taintPaths: filteredTaintPaths, typeHierarchy };
        if (exceeded)
            result.budgetExceeded = true;
        return result;
    }
}
/** The hop fields naming the call a cross-file flow hands its value on through. */
function handoff(flow) {
    return {
        ...(flow.callee !== undefined ? { callee: flow.callee } : {}),
        ...(flow.callColumn !== undefined ? { column: flow.callColumn } : {}),
    };
}
const csharpFileCache = new WeakMap();
/**
 * Does a tainted argument passed into a C# callee in another file reach the
 * sink there (cognium-dev#637)? The per-file inter-procedural phase applies
 * the same check to same-file callees; without it here, a parameterised query
 * in another file (`cmd.Parameters.AddWithValue("@p", p)`) was reported.
 * When the callee cannot be located the path is kept.
 */
function csharpCalleeReachesSink(ir, lines, targetMethod, taintedArgs, sink, callText) {
    const shortName = targetMethod.split('.').pop() ?? targetMethod;
    const method = ir.types
        .flatMap(t => t.methods)
        .find(m => m.name === shortName && sink.line >= m.start_line && sink.line <= m.end_line);
    if (!method)
        return true;
    // The positions are call-argument indexes. They name the wrong parameter
    // when the call uses named arguments (`Find(val: x, table: "t")`) or the
    // callee is an extension method, whose `this` parameter is the receiver.
    if (callText !== undefined && /[(,]\s*@?[A-Za-z_]\w*\s*:(?!:)/.test(callText))
        return true;
    const declaration = lines.slice(method.start_line - 1, method.start_line + 2).join(' ');
    if (new RegExp(`\\b${shortName}\\s*(?:<[^>]*>)?\\s*\\(\\s*this\\s`).test(declaration))
        return true;
    let file = csharpFileCache.get(ir);
    if (!file) {
        const code = lines.join('\n');
        file = { code, credit: new CSharpCredit(code, ir.types.flatMap(t => t.methods)) };
        csharpFileCache.set(ir, file);
    }
    return csharpParamReachesSink(file.code, { parameters: method.parameters.map((p, position) => ({ name: p.name, position })), startLine: method.start_line }, taintedArgs ?? [], sink, file.credit);
}
/**
 * Issue #78 round 2 — Cross-instance aliasing via constructor-stored receiver.
 *
 * Pattern:
 *   // Service.java
 *   class Service {
 *     private Repo repo;
 *     public Service(Repo r) { this.repo = r; }      // stores alias
 *     public void handle(HttpServletRequest req) {
 *       this.repo.sql = req.getParameter("c");        // tainted write
 *     }
 *   }
 *   // Repo.java
 *   class Repo {
 *     public String sql;
 *     public Statement stmt;
 *     public void run() throws Exception {
 *       stmt.executeQuery(sql);                       // sink reads field
 *     }
 *   }
 *
 * Algorithm:
 *   For each loaded Java class S, walk its method bodies for assignments
 *   of shape `this.<aliasField>.<innerField> = <rhs>`. Gate strictly:
 *     - aliasField is a declared field of S whose type T is a Java class
 *       defined elsewhere in the project, AND
 *     - innerField is a declared field of T, AND
 *     - RHS matches a known HTTP source.
 *   When the trigger fires, scan T's methods for sinks whose call
 *   arguments contain `\b<innerField>\b`. Emit one
 *   `InterproceduralTaintPath` per (write, sink) pair.
 *
 * Confidence 0.65 — strictly gated but the cross-instance reasoning is
 * still pattern-based.
 */
function findCrossInstanceAliasingPaths(projectGraph, _sourceLines) {
    const paths = [];
    const javaHttpPattern = /\b(?:req|request|httpRequest|servletRequest|httpServletRequest)\.(?:getParameter|getParameterValues|getParameterMap|getHeader|getHeaders|getCookies|getQueryString|getPathInfo|getRequestURI|getRequestURL|getInputStream|getReader)\b/;
    const aliasWriteRe = /^\s*this\.([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*=\s*(.+?)(?:;\s*)?$/;
    // Build a project-wide simple-name → (file, type, IR) index for Java classes.
    const typeIndex = new Map();
    for (const filePath of projectGraph.filePaths) {
        const ir = projectGraph.getIR(filePath);
        if (!ir)
            continue;
        if (ir.meta.language !== 'java')
            continue;
        for (const t of ir.types) {
            if (t.kind === 'class')
                typeIndex.set(t.name, { file: filePath, type: t, ir });
        }
    }
    if (typeIndex.size === 0)
        return paths;
    for (const filePath of projectGraph.filePaths) {
        const ir = projectGraph.getIR(filePath);
        if (!ir)
            continue;
        if (ir.meta.language !== 'java')
            continue;
        const lines = _sourceLines.get(filePath);
        if (!lines || lines.length === 0)
            continue;
        for (const type of ir.types) {
            if (type.kind !== 'class')
                continue;
            // Map<aliasFieldName, aliasFieldDeclaredType>
            const aliasFields = new Map();
            for (const f of type.fields) {
                if (!f.type)
                    continue;
                // Strip generics; keep simple class name.
                const simple = f.type.replace(/<.*>/g, '').replace(/\[\]$/, '').trim();
                if (typeIndex.has(simple))
                    aliasFields.set(f.name, simple);
            }
            if (aliasFields.size === 0)
                continue;
            for (const m of type.methods) {
                if (m.name === type.name)
                    continue; // skip constructor
                const mStart = m.start_line;
                const mEnd = m.end_line;
                for (let i = mStart - 1; i < Math.min(mEnd, lines.length); i++) {
                    const trimmed = (lines[i] ?? '').trim();
                    if (!trimmed || trimmed.startsWith('//'))
                        continue;
                    const wm = trimmed.match(aliasWriteRe);
                    if (!wm)
                        continue;
                    const aliasField = wm[1];
                    const innerField = wm[2];
                    const rhs = wm[3].trim().replace(/;\s*$/, '');
                    const aliasType = aliasFields.get(aliasField);
                    if (!aliasType)
                        continue;
                    const target = typeIndex.get(aliasType);
                    if (!target)
                        continue;
                    if (!target.type.fields.some(f => f.name === innerField))
                        continue;
                    if (!javaHttpPattern.test(rhs))
                        continue;
                    // Find sinks in any method of the aliased type whose call args
                    // reference the inner field by name.
                    const innerRe = new RegExp(`\\b${innerField}\\b`);
                    for (const tm of target.type.methods) {
                        const sinksInTarget = target.ir.taint.sinks.filter(s => s.line >= tm.start_line && s.line <= tm.end_line);
                        for (const sink of sinksInTarget) {
                            const callsAtSink = target.ir.calls.filter(c => c.location.line === sink.line);
                            let matched = false;
                            for (const c of callsAtSink) {
                                for (const a of c.arguments ?? []) {
                                    if (innerRe.test(a.expression ?? '') || a.variable === innerField) {
                                        matched = true;
                                        break;
                                    }
                                }
                                if (matched)
                                    break;
                            }
                            if (!matched)
                                continue;
                            paths.push({
                                source: { file: filePath, line: i + 1, type: 'http_param' },
                                sink: { file: target.file, line: sink.line, type: sink.type, cwe: sink.cwe },
                                hops: [
                                    { file: filePath, line: i + 1, method: m.name, kind: 'source' },
                                    { file: filePath, line: i + 1, method: m.name, kind: 'field_write' },
                                    { file: target.file, line: tm.start_line, method: tm.name, kind: 'field_read' },
                                    { file: target.file, line: sink.line, method: tm.name, kind: 'sink' },
                                ],
                                confidence: 0.65,
                            });
                        }
                    }
                }
            }
        }
    }
    return paths;
}
/**
 * Java (#976): the interprocedural walker follows the caller's DFG chains
 * through `bar = new Test().doSomething(request, param)` without asking whether
 * that same-file helper can return its argument. Re-walk the caller side from
 * the last hop before the sink, stopping at defs assigned from a same-file
 * method that #1010's helper-return gate shows returns no parameter (a
 * constant-folding ternary, a list read of a safe slot). True when the sink is
 * then no longer reached. Without chains, or with nothing to stop, nothing changes.
 */
/**
 * A same-file Java helper whose every `return` hands back a value already
 * sanitized for `sinkType` (#915): a string literal, a sanitizer call
 * (`ESAPI.encoder().encodeForHTML(param)`), or a local assigned exactly once,
 * from such a call. OWASP xss-04 `private static String doSomething(request,
 * param) { String bar = ESAPI.encoder().encodeForHTML(param); return bar; }`.
 * The sanitizer is read from `ir.taint.sanitizers`, so only calls the engine
 * already credits for that sink type count.
 */
function javaHelperReturnsOnlySanitized(ir, lines, start, end, sinkType) {
    const sanitizingLine = (line, expr) => (ir.taint.sanitizers ?? []).some(san => san.line === line && sanitizerCoversSink(san, sinkType) &&
        new RegExp(`(?:^|\\.)\\s*${escapeRe(lastSegment(san.method))}\\s*\\(`).test(expr) &&
        /\)\s*$/.test(expr));
    const strip = (t) => t.replace(/\/\/.*$/, '').trim();
    const returns = [];
    for (let l = start; l <= end; l++) {
        const text = strip(lines[l - 1] ?? '');
        const m = /^(?:\}\s*)?return\s+(.+?)\s*;$/.exec(text);
        if (m)
            returns.push({ line: l, expr: m[1] });
        else if (/\breturn\b/.test(text))
            return false;
    }
    if (returns.length === 0)
        return false;
    for (const r of returns) {
        if (/^"(?:[^"\\]|\\.)*"$/.test(r.expr))
            continue;
        if (sanitizingLine(r.line, r.expr))
            continue;
        const id = /^([A-Za-z_]\w*)$/.exec(r.expr)?.[1];
        if (!id)
            return false;
        const assign = new RegExp(`(?<![\\w.])${id}\\s*(?:[-+*/%&|^]|<<|>>>?)?=(?!=)`);
        const decl = new RegExp(`^(?:final\\s+)?[\\w<>\\[\\].]+\\s+${id}\\s*=\\s*(.+?)\\s*;$`);
        let assigned = 0;
        let ok = false;
        for (let l = start; l <= end; l++) {
            const text = strip(lines[l - 1] ?? '').replace(/"(?:[^"\\]|\\.)*"/g, '""');
            if (!assign.test(text) && !new RegExp(`(?:\\+\\+|--)\\s*${id}\\b|\\b${id}\\s*(?:\\+\\+|--)`).test(text))
                continue;
            assigned++;
            const d = decl.exec(strip(lines[l - 1] ?? ''));
            ok = !!d && sanitizingLine(l, d[1]);
        }
        if (assigned !== 1 || !ok)
            return false;
    }
    return true;
}
function lastSegment(method) {
    return method.replace(/\(\s*\)\s*$/, '').split('.').pop() ?? method;
}
function escapeRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function javaHelperStopsCallerPath(ir, lines, p) {
    const chains = ir.dfg.chains;
    if (!chains || chains.length === 0 || lines.length === 0)
        return false;
    const hops = p.hops;
    const before = hops.length >= 2 ? hops[hops.length - 2] : undefined;
    if (!before || before.file !== p.sink.file || before.line >= p.sink.line)
        return false;
    const code = lines.join('\n');
    const localMethods = new Map();
    for (const t of ir.types)
        for (const m of t.methods) {
            const arr = localMethods.get(m.name) ?? [];
            arr.push({ start: m.start_line, end: m.end_line });
            localMethods.set(m.name, arr);
        }
    const blockedLine = new Map();
    const isBlocked = (line) => {
        let b = blockedLine.get(line);
        if (b !== undefined)
            return b;
        b = false;
        for (const c of ir.calls) {
            if (c.location.line !== line)
                continue;
            const ms = localMethods.get(c.method_name);
            if (!ms || ms.length !== 1)
                continue;
            if (!calleeReturnMayCarryParam(code, ms[0].start, ms[0].end, [])) {
                b = true;
                break;
            }
            if (javaHelperReturnsOnlySanitized(ir, lines, ms[0].start, ms[0].end, p.sink.type)) {
                b = true;
                break;
            }
        }
        blockedLine.set(line, b);
        return b;
    };
    const lineOf = new Map();
    for (const d of ir.dfg.defs)
        lineOf.set(d.id, d.line);
    const seeds = ir.dfg.defs.filter(d => d.line === before.line && d.kind === 'local').map(d => d.id);
    if (seeds.length === 0)
        return false;
    let stopped = false;
    const reached = new Set(seeds);
    const frontier = [...seeds];
    while (frontier.length > 0) {
        const cur = frontier.pop();
        for (const ch of chains) {
            if (ch.from_def !== cur || reached.has(ch.to_def))
                continue;
            const l = lineOf.get(ch.to_def);
            if (l !== undefined && l !== before.line && isBlocked(l)) {
                stopped = true;
                continue;
            }
            reached.add(ch.to_def);
            frontier.push(ch.to_def);
        }
    }
    if (!stopped)
        return false;
    // The sink statement may wrap: its arguments can sit on later lines.
    let end = p.sink.line;
    while (end < lines.length && !/[;{}]\s*$/.test((lines[end - 1] ?? '').replace(/\/\/.*$/, '').trimEnd()))
        end++;
    return !ir.dfg.uses.some(u => u.line >= p.sink.line && u.line <= end && u.def_id !== null && reached.has(u.def_id));
}
//# sourceMappingURL=cross-file-pass.js.map