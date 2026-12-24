/**
 * Taint Propagation Engine
 *
 * Tracks taint through variable assignments, method returns, and field accesses
 * using the DFG (Data Flow Graph) to find precise source-to-sink paths.
 */
import { CodeGraph } from '../graph/index.js';
import { walkBackwardDefs } from './dfg-walk.js';
import { sanitizerCoversSink } from './sanitizer-index.js';
import { HTML_CONTEXT_ENCODER_METHODS, HTML_CONTEXT_ENCODER_UNCOVERED_SINKS } from './constant-propagation/patterns.js';
import { isPythonWebParamSource } from './python-web-params.js';
import { jsTemplateContinuation } from './js-source-text.js';
/**
 * Build a line → sanitizers index from a list of sanitizers.
 *
 * Used when `CodeGraph` was constructed before TaintMatcherPass ran (the
 * common case in `analyze()`), so `graph.sanitizersByLine` is an empty Map.
 */
function buildSanitizersByLine(sanitizers) {
    const out = new Map();
    for (const san of sanitizers) {
        const existing = out.get(san.line);
        if (existing)
            existing.push(san);
        else
            out.set(san.line, [san]);
    }
    return out;
}
/**
 * Propagate taint through the dataflow graph.
 *
 * Accepts either a CodeGraph (preferred) or the legacy (dfg, calls, ...) signature
 * for backward compatibility with existing call sites and tests.
 */
/** Number of `${…}` interpolations in a JS/TS template-literal argument. */
function templateInterpolationCount(expression) {
    if (!expression.trimStart().startsWith('`'))
        return 0;
    return (expression.match(/\$\{/g) ?? []).length;
}
/** True when `+` appears outside string literals. */
function concatOutsideStrings(expression) {
    return expression.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, ' ').includes('+');
}
export function propagateTaint(graphOrDfg, callsOrSources, sourcesOrSinks, sinksOrSanitizers, sanitizersArg, 
/** Optional source text — used when DFG defs lack `expression` (Java locals). */
sourceCode) {
    let graph;
    let sources;
    let sinks;
    let sanitizers;
    if (graphOrDfg instanceof CodeGraph) {
        // New signature: (graph, sources, sinks, sanitizers)
        graph = graphOrDfg;
        sources = callsOrSources;
        sinks = sourcesOrSinks;
        sanitizers = sinksOrSanitizers;
    }
    else {
        // Legacy signature: (dfg, calls, sources, sinks, sanitizers)
        const dfg = graphOrDfg;
        const calls = callsOrSources;
        sources = sourcesOrSinks;
        sinks = sinksOrSanitizers;
        sanitizers = sanitizersArg ?? [];
        graph = new CodeGraph({
            meta: { circle_ir: '3.0', file: '', language: 'java', loc: 0, hash: '' },
            types: [], calls, cfg: { blocks: [], edges: [] }, dfg,
            taint: { sources: [], sinks: [], sanitizers },
            imports: [], exports: [], unresolved: [], enriched: {},
        });
    }
    const taintedVars = [];
    const flows = [];
    const javaConcat = graph.ir.meta.language === 'java';
    const jsLike = graph.ir.meta.language === 'javascript' || graph.ir.meta.language === 'typescript';
    const reachableSinks = new Map();
    // Use pre-computed indexes from CodeGraph — no local map building needed
    const defsByLine = graph.defsByLine;
    const usesByLine = graph.usesByLine;
    const callsByLine = graph.callsByLine;
    // The CodeGraph is constructed in analyzer.ts BEFORE TaintMatcherPass runs,
    // so `graph.ir.taint.sanitizers` is empty and `graph.sanitizersByLine` is an
    // empty Map. Build the sanitizer index from the `sanitizers` parameter
    // (populated by TaintMatcherPass / SinkFilterPass) instead. Fall back to
    // graph.sanitizersByLine if the parameter is empty (legacy callers).
    const sanitizersByLine = sanitizers.length > 0
        ? buildSanitizersByLine(sanitizers)
        : graph.sanitizersByLine;
    const defById = graph.defById;
    const sourceLines = typeof sourceCode === 'string' ? sourceCode.split('\n') : [];
    const lineText = (line) => {
        const raw = sourceLines[line - 1];
        return raw !== undefined ? raw : undefined;
    };
    // Step 1: Identify initial tainted definitions (from sources)
    const rawInitialTaint = findInitialTaint(sources, callsByLine, defsByLine, graph.chainsByFromDef, jsLike, lineText);
    // Filter variables added via the "next-line" heuristic that are actually the
    // result of a sanitizer call.  The source variable itself (tv.line ===
    // tv.sourceLine) is always tainted; next-line additions need an extra check.
    const filteredInitialTaint = rawInitialTaint.filter(tv => {
        if (tv.line === tv.sourceLine)
            return true;
        if (graph.taintBarrierDefIds.has(tv.defId))
            return false;
        const sanCheck = checkSanitized(tv.sourceLine, tv.line, tv.sourceType, sanitizersByLine);
        return !sanCheck.sanitized;
    });
    // Propagation is a BFS that credits each definition to the first seed that
    // reaches it. A bare function parameter (`interprocedural_param`) is only
    // speculative evidence, and its line usually precedes the handler that
    // reads real input, so seeding it first let it claim definitions that a
    // real source also reaches: `const ident = async (x) => x; … v = await
    // ident(req.query.u)` credited `v` to `x`, and the flow was then dropped
    // as parameter-only. Seed real sources first so they win any shared
    // definition; parameter-only reach is unchanged.
    const initialTaint = [
        ...filteredInitialTaint.filter(tv => tv.sourceType !== 'interprocedural_param'),
        ...filteredInitialTaint.filter(tv => tv.sourceType === 'interprocedural_param'),
    ].map(tv => withJsonTransforms(tv, jsonTransformsAt(sanitizersByLine.get(tv.line))));
    taintedVars.push(...initialTaint);
    // Step 2: Propagate taint through def-use chains
    const propagatedTaint = propagateThroughChains(initialTaint, graph.chainsByFromDef, defById, sanitizersByLine, graph.taintBarrierDefIds, lineText, jsLike && sourceLines.length > 0 ? jsTemplateSpanFinder(sourceLines) : undefined);
    // #589: variables that survived only an HTML-encoder hop (`survivesOnlyFor`)
    // are not general taint, so they stay out of the reported `taintedVars`; they
    // still seed the sink check below, which lets them reach only the sink types
    // the encoder does not clean (`trust_boundary`).
    taintedVars.push(...propagatedTaint.filter(tv => !tv.survivesOnlyFor));
    // Combine all tainted definitions
    const allTaintedDefIds = new Set();
    const taintByDefId = new Map();
    for (const tv of [...taintedVars, ...propagatedTaint.filter(tv => tv.survivesOnlyFor)]) {
        allTaintedDefIds.add(tv.defId);
        if (!yieldsToRealSource(taintByDefId.get(tv.defId), tv))
            taintByDefId.set(tv.defId, tv);
    }
    // Step 3: Check which sinks are reachable from tainted variables
    for (const sink of sinks) {
        const usesAtSink = usesByLine.get(sink.line) ?? [];
        const callsAtSink = callsByLine.get(sink.line) ?? [];
        // Check if any argument to the sink call is tainted
        for (const call of callsAtSink) {
            for (const arg of call.arguments) {
                // Skip safe argument positions when the sink specifies dangerous ones.
                // execSync(cmd, opts) has arg_positions: [0] — only arg 0 (the
                // command string) is a sink; arg 1 (options with cwd) is safe.
                if (sink.argPositions && sink.argPositions.length > 0) {
                    if (!sink.argPositions.includes(arg.position)) {
                        continue;
                    }
                }
                // Match set:
                //   - bare identifier args → arg.variable
                //   - compound expressions (e.g. `"..." + v`, `fmt.Sprintf(t, v)`) →
                //     any use at the sink line whose reaching def is tainted, since
                //     the compound expression cannot be reduced to a single variable
                //     name but its constituent identifiers appear in usesAtSink.
                //     (cognium-dev #243 — Go loop-carried range / helper-var shapes.)
                //   - `cmd + bar` still has arg.variable set to the first identifier.
                //     A constant prefix must not hide a later tainted operand
                //     (cognium-dev#627).
                const expr = typeof arg.expression === 'string' ? arg.expression : '';
                // cognium-dev#563: a JS/TS template literal names its first
                // interpolated identifier as `arg.variable`; a sanitized first value
                // (`${n}` from `parseInt`) must not hide a raw `${to}` after it.
                const compoundConcat = !!arg.variable && expr !== arg.variable && ((javaConcat && concatOutsideStrings(expr)) ||
                    (jsLike && templateInterpolationCount(expr) > 1));
                const candidateUses = arg.variable && !compoundConcat
                    ? usesAtSink.filter(u => u.variable === arg.variable)
                    : usesAtSink;
                {
                    // Find if this variable use is tainted
                    for (const use of candidateUses) {
                        if (use.def_id !== null) {
                            if (allTaintedDefIds.has(use.def_id)) {
                                // For compound expressions, require the identifier to appear
                                // in this arg's expression text (word-boundary) so we don't
                                // credit uses that belong to sibling args or unrelated call
                                // parts on the same line.
                                if (!arg.variable || compoundConcat) {
                                    if (typeof arg.expression !== 'string' || arg.expression.length === 0)
                                        continue;
                                    const re = new RegExp(`(?:^|[^A-Za-z0-9_$])${use.variable.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[^A-Za-z0-9_$]|$)`);
                                    if (!re.test(arg.expression))
                                        continue;
                                }
                                const taintInfo = taintByDefId.get(use.def_id);
                                // #589: taint that survived only an HTML-encoder hop is clean for
                                // every sink type except the ones it still reaches.
                                if (taintInfo?.survivesOnlyFor && !taintInfo.survivesOnlyFor.has(sink.type))
                                    continue;
                                if (taintInfo) {
                                    // Check if sanitized.
                                    //
                                    // cognium-dev #238 — pass a SanitizerCheckCtx so
                                    // checkSanitized can walk the DFG backward from the sink
                                    // use's reaching def, crediting sanitizers along the
                                    // sanitize-then-sink chain (`safe = escape(x); sink(safe)`).
                                    // Cycle-safe + bounded (hop cap 32).
                                    // A sanitizer on the sink line covers its own operand, not
                                    // every operand (#641). `escape(a) + b` still reaches the
                                    // sink through `b`. An earlier `b = escape(b)` still credits.
                                    let sanMap = sanitizersByLine;
                                    if (identifierOutsideSanitizerCalls(use.variable, callsAtSink, sanitizersByLine.get(sink.line) ?? [], sink.type)) {
                                        const stripped = new Map(sanitizersByLine);
                                        const kept = (sanitizersByLine.get(sink.line) ?? []).filter(s => !sanitizerCoversSink(s, sink.type));
                                        if (kept.length === 0)
                                            stripped.delete(sink.line);
                                        else
                                            stripped.set(sink.line, kept);
                                        sanMap = stripped;
                                    }
                                    const isSanitized = checkSanitized(taintInfo.line, sink.line, sink.type, sanMap, {
                                        startDefId: use.def_id,
                                        chainsByToDef: graph.chainsByToDef,
                                        defById,
                                    });
                                    // #1372: a JSON call earlier on this value's path, before a
                                    // later assignment the walk above starts from.
                                    const jsonCredit = taintInfo.jsonTransforms?.some(s => sanitizerCoversSink(s, sink.type)) ?? false;
                                    if (!isSanitized.sanitized && !jsonCredit) {
                                        // Find the source
                                        const source = sources.find(s => s.line === taintInfo.sourceLine);
                                        if (source) {
                                            // Record the flow
                                            const flow = buildTaintFlow(source, sink, taintInfo);
                                            flows.push(flow);
                                            // Record reachable sink
                                            const existingSources = reachableSinks.get(sink) ?? [];
                                            if (!existingSources.some(s => s.line === source.line)) {
                                                existingSources.push(source);
                                            }
                                            reachableSinks.set(sink, existingSources);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    // Dedup: multiple uses of the same tainted variable at the same sink line
    // (e.g. `x = f(x)` or repeated identifier occurrences in a concat
    // expression) can emit duplicate flows with the same (source_line,
    // sink_line, path). Collapse on the source/sink/path key so downstream
    // dedup on (source_line, sink_line, sink_type) still sees a single record
    // and reachableSinks reflects unique source→sink pairs.
    const seen = new Set();
    const deduped = [];
    for (const f of flows) {
        const key = `${f.source.line}|${f.sink.line}|${f.sink.type}|${f.path.map(p => p.variable).join('>')}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        deduped.push(f);
    }
    return { taintedVars, flows: deduped, reachableSinks };
}
/**
 * Find initial tainted definitions from sources.
 */
/** Locations of sources that name exactly one parameter binding (#586, #587). */
const PARAM_SCOPED_SOURCE_RE = /^(?:GraphQL \w+\.\w+ resolver args|Express handler destructured request) /;
const IDENT_START = /[A-Za-z_$]/;
const IDENT_PART = /[\w$]/;
const WORD_CHAR = /\w/;
const isSpace = (ch) => ch.trim() === '';
/**
 * The method a call source's location names: `readFileSync` in
 * `"readFileSync() in load"` or `"fs.readFileSync()"`. Same result as
 * `/([A-Za-z_$][\w$]*)\s*\(\)(?:\s+in\b|$)/.exec(location)?.[1]`, scanned by
 * hand so a long run of name characters does not backtrack.
 */
export function calledMethodInLocation(location) {
    for (let at = location.indexOf('()'); at >= 0; at = location.indexOf('()', at + 1)) {
        const after = at + 2;
        if (after < location.length) {
            let w = after;
            while (w < location.length && isSpace(location[w]))
                w++;
            if (w === after || location.slice(w, w + 2) !== 'in' || WORD_CHAR.test(location[w + 2] ?? ''))
                continue;
        }
        let end = at;
        while (end > 0 && isSpace(location[end - 1]))
            end--;
        let start = end;
        while (start > 0 && IDENT_PART.test(location[start - 1]))
            start--;
        while (start < end && !IDENT_START.test(location[start]))
            start++;
        if (start < end)
            return location.slice(start, end);
    }
    return undefined;
}
/**
 * cognium-dev the callback parameters on a call source's line that the
 * source call itself reads. In
 * `fs.readdirSync(dir).map((e) => fs.readFileSync(path.join(dir, e)))` the
 * read is the source and `e` shares its line, but `e` is bound before the read
 * runs, so the read's content cannot define it. Seeding `e` made the content
 * taint the read's own path argument. A parameter the call does not read
 * (`getInput().map((x) => x)`) is still seeded.
 */
function paramsConsumedBySourceCall(source, defsOnLine, calls) {
    if (source.type === 'interprocedural_param' || !calls)
        return null;
    const method = source.method ?? calledMethodInLocation(source.location ?? '');
    if (!method)
        return null;
    const params = defsOnLine.filter(d => d.kind === 'param' && /^[A-Za-z_$][\w$]*$/.test(d.variable));
    if (params.length === 0)
        return null;
    const out = new Set();
    for (const call of calls) {
        if (call.method_name !== method)
            continue;
        for (const p of params) {
            const re = new RegExp(String.raw `(?<![.\w$])${p.variable.replace(/\$/g, '\\$')}(?![\w$])`);
            if (call.arguments.some(a => re.test(a.expression)))
                out.add(p.variable);
        }
    }
    return out.size > 0 ? out : null;
}
/**
 * True when `code` (one trimmed source line) is an `if` / `else if` / `while`
 * header whose parenthesised condition closes on that same line.
 */
function isCompleteConditionHeader(code) {
    if (!code)
        return false;
    const m = /^(?:\}\s*)?(?:else\s+)?(?:if|while)\s*\(/.exec(code);
    if (!m)
        return false;
    // Blank out string / char literals so their parens do not count.
    const text = code.slice(m[0].length - 1).replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""');
    let depth = 0;
    for (const ch of text) {
        if (ch === '(')
            depth++;
        else if (ch === ')' && --depth === 0)
            return true;
    }
    return false;
}
/**
 * True when `code` (one trimmed source line) holds a second statement after a
 * `;` (`a := f(); b := "x"`). A `for (…;…;…)` header and a trailing comment
 * or closing brace do not count.
 */
function hasSecondStatement(code) {
    if (!code || /^for\b/.test(code))
        return false;
    const text = code.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""');
    return /;\s*(?!\/\/|\/\*|#|\}|\)|$)\S/.test(text);
}
/**
 * #490: on a line that holds several statements, true when the one statement
 * that defines `variable` is positively known not to read `via`. The data-flow
 * graph links a use to every definition on its line, so in
 * `const q = req.query.q; const tool = "ls";` the handler parameter `req` would
 * otherwise reach `tool`. Returns false whenever the defining statement cannot
 * be isolated (no match, more than one match, a destructuring or other form the
 * scan does not read) so the line-granular behaviour is kept.
 */
function lineDefinitionLacksUse(lineCode, variable, via) {
    if (!/^[A-Za-z_$][\w$]*$/.test(variable) || !/^[A-Za-z_$][\w$]*$/.test(via))
        return false;
    // Blank string / char / template literals so `;` and identifiers inside them do not count.
    let text = lineCode.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, m => '"' + ' '.repeat(Math.max(0, m.length - 2)) + '"');
    // Drop a trailing `//` comment. Any `/` left over may open a regex literal
    // (`/;/.test(q)`) whose `;` or `=` would mislead the scan, so keep the
    // line-granular behaviour.
    text = text.replace(/(^|[\s;{}])\/\/.*$/, '$1');
    if (text.includes('/'))
        return false;
    const name = variable.replace(/\$/g, '\\$');
    // A second write to the variable on the line (compound assignment, `++`/`--`,
    // or a destructuring assignment target such as `[a, b] = [b, a]`) means the
    // first initializer is not its only value.
    if (new RegExp(String.raw `(?<![.\w$])${name}\s*(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*%&|^])=`).test(text))
        return false;
    if (new RegExp(String.raw `(?<![.\w$])${name}\s*(?:\+\+|--)|(?:\+\+|--)\s*${name}(?![\w$])`).test(text))
        return false;
    for (const d of text.matchAll(/[\[{]([^[\]{}]*)[\]}]\s*=(?![=>])/g)) {
        if (new RegExp(String.raw `(?<![.\w$])${name}(?![\w$])`).test(d[1]))
            return false;
    }
    const declRe = new RegExp(String.raw `(?<![.\w$])${name}\s*(?::=|=|:[^=;]*=)(?![=>])`, 'g');
    const matches = [...text.matchAll(declRe)];
    if (matches.length !== 1)
        return false;
    const m = matches[0];
    // The initializer runs to the next `;` at its own nesting depth, or to the
    // closer of the block / call it sits in. When neither is on this line the
    // initializer wraps (`'ls ' +` / `(` then `q);` below), so it cannot be judged.
    let depth = 0;
    let end = -1;
    for (let i = m.index + m[0].length; i < text.length; i++) {
        const c = text[i];
        if (c === '(' || c === '[' || c === '{')
            depth++;
        else if (c === ')' || c === ']' || c === '}') {
            if (--depth < 0) {
                end = i;
                break;
            }
        }
        else if (c === ';' && depth === 0) {
            end = i;
            break;
        }
    }
    if (end < 0)
        return false;
    const bounded = text.slice(m.index + m[0].length, end).trim();
    if (bounded === '' || /[-+*%&|^!~<>=?:,.([{]$/.test(bounded))
        return false;
    // Judge the original text of the initializer: an identifier inside a literal
    // (`$"make {q}"`, `f"{q}"`, `${q}`) counts as a read. Blanking keeps offsets.
    const rhs = lineCode.slice(m.index + m[0].length, end);
    return !new RegExp(String.raw `(?<![.\w$])${via.replace(/\$/g, '\\$')}(?![\w$])`).test(rhs);
}
/**
 * #1305 E2: the names a JavaScript / TypeScript `catch (…)` clause at the start
 * of `code` (one trimmed source line) binds: `e` in `} catch (e: unknown) {`,
 * `message` in `catch ({ message })`. Empty when the line opens no catch clause.
 */
function catchBindingNames(code) {
    const m = code ? /^(?:\}\s*)?catch\s*\(([^)]*)\)/.exec(code) : null;
    if (!m)
        return new Set();
    const binding = /^\s*[{[]/.test(m[1]) ? m[1] : m[1].split(':')[0];
    return new Set(binding.match(/[A-Za-z_$][\w$]*/g) ?? []);
}
function findInitialTaint(sources, callsByLine, defsByLine, chainsByFromDef, jsLike = false, lineText) {
    const tainted = [];
    for (const source of sources) {
        // Find definitions on the same line as the source
        const defsOnLine = defsByLine.get(source.line) ?? [];
        // cognium-dev#490: `q := r.FormValue("q"); x := "fixed"` puts two
        // statements on the source line. Only the source's own binding, and a
        // same-line definition the data-flow graph derives from it
        // (`w := r.FormValue("w"); cmd := "x " + w`), is tainted; an unrelated
        // neighbour statement's definition is not.
        let seedable = null;
        // The whole line, not just the text from the source: a statement before the
        // read (`const tool = "ls"; const q = req.query.q;`) is a second statement too.
        const lineCode = lineText?.(source.line)?.trim() || source.code;
        if (source.variable && hasSecondStatement(lineCode)) {
            const own = defsOnLine.filter(d => d.variable === source.variable);
            if (own.length > 0) {
                seedable = new Set(own.map(d => d.id));
                for (const d of own) {
                    for (const c of chainsByFromDef.get(d.id) ?? []) {
                        const to = defsOnLine.find(o => o.id === c.to_def);
                        if (!to)
                            continue;
                        // The graph links a use to every definition on its line; keep the
                        // neighbour only when its own statement reads the linked variable.
                        if (c.via && lineCode && lineDefinitionLacksUse(lineCode, to.variable, c.via))
                            continue;
                        seedable.add(c.to_def);
                    }
                }
            }
        }
        const consumedParams = jsLike ? paramsConsumedBySourceCall(source, defsOnLine, callsByLine.get(source.line)) : null;
        for (const def of defsOnLine) {
            if (seedable && !seedable.has(def.id))
                continue;
            if (consumedParams?.has(def.variable))
                continue;
            // cognium-dev #308 (from cognium-ai#326 / #289): an
            // `interprocedural_param` source names exactly one parameter
            // (`source.variable`, set for Java/C#). Every parameter shares the
            // signature line, so seeding *all* param defs on that line co-tainted
            // non-taintable neighbours — `SqlConnection conn` beside
            // `string input` — and `new SqlCommand(constSql, conn)` then carried
            // the bogus taint into `cmd.ExecuteReader()`. Taintable neighbours
            // (`string tableName`) get their own source, so restricting the seed
            // to the named parameter loses nothing.
            // cognium-dev#586 / #587: framework parameter sources (GraphQL resolver
            // `args`, Express destructured request keys) also name exactly one
            // binding; `parent` / `context` / `res` share the signature line.
            if ((source.type === 'interprocedural_param' ||
                PARAM_SCOPED_SOURCE_RE.test(source.location ?? '') ||
                isPythonWebParamSource(source)) &&
                source.variable &&
                def.kind === 'param' &&
                def.variable !== source.variable) {
                continue;
            }
            // A parameter source stands for the parameter's binding only. Other
            // definitions that share the signature line are not the parameter:
            // `const ident = async (x) => x;` defines `ident` there, and seeding it
            // tainted every `ident(…)` result with the parameter's taint (#490).
            if (source.type === 'interprocedural_param' && def.kind !== 'param') {
                continue;
            }
            tainted.push({
                variable: def.variable,
                defId: def.id,
                line: def.line,
                sourceType: source.type,
                sourceLine: source.line,
                confidence: source.confidence,
            });
        }
        // Also check the next line (for cases like: String x = request.getParameter("foo"))
        //
        // cognium-dev #101 (Sprint 14 Phase E): when the source carries a binding
        // variable (Java/JS/Python now set this via the LHS-recovery postprocess
        // in `taint-matcher.ts`), restrict next-line seeding to defs whose
        // variable matches `source.variable`. Without this guard, a bare
        // declaration on `source.line + 1` (e.g. `String cmd;` immediately after
        // `String type = req.getParameter("type");`) would be marked tainted
        // purely by line adjacency, then `propagateThroughChains` carries the
        // bogus taint forward to any sink that consumes `cmd` later in the
        // method — that was the FP-03 root cause from issue #101.
        //
        // cognium-dev#596: a source inside a complete `if (…)` / `while (…)` header
        // (`if (request.getParameter("a") != null)`) is a condition, not the start
        // of an expression that continues on the next line. The next line is the
        // body, so `target = "safe";` there must not be seeded by adjacency.
        //
        // cognium-dev#563: a source line that is a complete assignment
        // (`const qty = parseInt(req.query.qty, 10);`) does not continue on the
        // next line either; a local declared there (`const label = 'units';`)
        // is a new statement and gets no taint by adjacency. JavaScript /
        // TypeScript only, the languages this was measured on: in Java the next
        // line can overwrite a servlet field (`name = "abc";`) that other
        // requests share, and SecuriBench StrongUpdates4 expects that flow kept.
        const closesOwnStatement = jsLike && defsOnLine.length > 0 && /;\s*(?:\/\/.*)?$/.test(source.code ?? '');
        const defsNextLine = isCompleteConditionHeader(source.code)
            ? []
            : (defsByLine.get(source.line + 1) ?? []).filter(d => !(closesOwnStatement && d.kind === 'local'));
        // cognium-dev#490: a source with no binding of its own (a handler signature)
        // seeds the first body line by adjacency. When that line holds several
        // statements, a definition whose own statement reads nothing defined on the
        // source line (`const tool = "ls";` beside `const q = req.query.q;`) is not
        // a continuation of it.
        const nextCode = lineText && !source.variable ? lineText(source.line + 1)?.trim() : undefined;
        const nextMulti = !!nextCode && hasSecondStatement(nextCode);
        const sourceLineNames = [...new Set(defsOnLine.map(d => d.variable))];
        // #1305 E2: a source that ends a `try` body is followed by `} catch (e) {`.
        // The caught error is the program's own value (an `Error` it threw, with its
        // own message), not a continuation of the source's expression.
        const nextCatchNames = jsLike ? catchBindingNames(lineText?.(source.line + 1)?.trim()) : null;
        for (const def of defsNextLine) {
            if (nextCatchNames?.has(def.variable))
                continue;
            // Only include if there's a call on the source line
            const callsOnSourceLine = callsByLine.get(source.line) ?? [];
            if (callsOnSourceLine.length > 0) {
                if (source.variable && def.variable !== source.variable)
                    continue;
                if (nextMulti && sourceLineNames.length > 0 &&
                    sourceLineNames.every(n => lineDefinitionLacksUse(nextCode, def.variable, n)))
                    continue;
                tainted.push({
                    variable: def.variable,
                    defId: def.id,
                    line: def.line,
                    sourceType: source.type,
                    sourceLine: source.line,
                    confidence: source.confidence * 0.9, // Slightly lower confidence
                });
            }
        }
        // Bash positional params ($1..$9, $@, $*) are extracted as synthetic param
        // defs at line 0 in the DFG, but the source emission happens at the use line
        // (the line the param is referenced on). Seed by variable name against line-0
        // param defs so the taint enters the DFG. Guarded on def.kind === 'param' to
        // keep the new path narrow.
        if (source.variable) {
            const paramDefs = defsByLine.get(0) ?? [];
            for (const def of paramDefs) {
                if (def.kind === 'param' && def.variable === source.variable) {
                    tainted.push({
                        variable: def.variable,
                        defId: def.id,
                        line: def.line,
                        sourceType: source.type,
                        sourceLine: source.line,
                        confidence: source.confidence,
                    });
                }
            }
        }
    }
    return tainted;
}
/**
 * #589: true when `variable` still appears in a def expression after HTML-encoder
 * calls are masked — e.g. `escapeHtml(a) + b` keeps `b` as a raw operand.
 */
function identifierOutsideHtmlEncoderCalls(variable, expression, sans) {
    if (!expression || !sans || sans.length === 0)
        return false;
    if (!/^[A-Za-z_$][\w$]*$/.test(variable))
        return false;
    const refs = [];
    for (const san of sans) {
        if (!isHtmlContextEncoder(san))
            continue;
        const m = /(?:(\w+)\.)?(\w+)\(\)/.exec(san.method);
        if (!m?.[2])
            continue;
        refs.push({ receiver: m[1], methodName: m[2] });
    }
    if (refs.length === 0)
        return false;
    const masked = maskSanitizerCalls(expression, refs);
    if (masked === expression)
        return false;
    const re = new RegExp(`(?:^|[^A-Za-z0-9_$])${variable.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[^A-Za-z0-9_$]|$)`);
    return re.test(blankStringLiterals(masked));
}
/**
 * True when `next` is a bare-parameter seed and `existing` already credits the
 * same definition to a real source: the real source keeps the definition.
 */
function yieldsToRealSource(existing, next) {
    return existing !== undefined &&
        next.sourceType === 'interprocedural_param' &&
        existing.sourceType !== 'interprocedural_param';
}
/**
 * `def` → the multi-line template literal it is initialised with
 * (`const html = \`` then markup lines with `${row.name}`), or undefined.
 */
function jsTemplateSpanFinder(lines) {
    const cache = new Map();
    return (def) => {
        if (cache.has(def.id))
            return cache.get(def.id);
        let span;
        const text = lines[def.line - 1];
        if (def.kind === 'local' && text !== undefined && def.column !== undefined) {
            const esc = def.variable.replace(/\$/g, '\\$');
            const m = new RegExp(`^${esc}\\s*(?::[^=;]+?)?=(?![=>])\\s*`).exec(text.slice(def.column));
            const rhs = m ? jsTemplateContinuation(lines, def.line - 1, def.column + m[0].length) : undefined;
            if (rhs !== undefined)
                span = { endLine: def.line + (rhs.match(/\n/g)?.length ?? 0), text: rhs };
        }
        cache.set(def.id, span);
        return span;
    };
}
/** The sanitizers on lines `from`..`to`. */
function sanitizersInSpan(byLine, from, to) {
    const out = [];
    for (let l = from; l <= to; l++)
        out.push(...(byLine.get(l) ?? []));
    return out;
}
/**
 * #1372: `JSON.stringify` / `JSON.parse` return the same strings they were
 * given, cleaned only for the sink types their rows name. A definition hop
 * through one keeps the taint; the sink check credits them per sink type.
 */
function isJsonValueTransform(san) {
    return /^JSON\.(?:parse|stringify)\b/.test(san.method ?? '');
}
function jsonTransformsAt(sans) {
    return sans ? sans.filter(isJsonValueTransform) : [];
}
/** `tv` with `added` appended to the JSON calls its value passed through. */
function withJsonTransforms(tv, added) {
    if (added.length === 0)
        return tv;
    return { ...tv, jsonTransforms: [...(tv.jsonTransforms ?? []), ...added] };
}
/**
 * #1372: true when `variable` appears in the right-hand side of `def` outside
 * every `JSON.*` call in `jsonSans`. `JSON.stringify(raw) + raw` keeps `raw`
 * raw, so that hop does not record the JSON call. Without the text, or when
 * no JSON call is found in it, the line-level credit is kept.
 */
function identifierOutsideJsonCalls(variable, def, text, jsonSans) {
    if (!text || !/^[A-Za-z_$][\w$]*$/.test(variable))
        return false;
    const v = def.variable.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const lhs = new RegExp(`(?:^|[^\\w$.])${v}\\s*(?::[^=;]+?)?=(?![=>])`).exec(text);
    const rhs = lhs ? text.slice(lhs.index + lhs[0].length) : text;
    const refs = [];
    for (const san of jsonSans) {
        const m = /^JSON\.(\w+)/.exec(san.method ?? '');
        // Whole `JSON.<m>` as the needle, so `qs.stringify(raw)` is not masked.
        if (m?.[1])
            refs.push({ methodName: `JSON.${m[1]}` });
    }
    const masked = maskSanitizerCalls(rhs, refs);
    if (masked === rhs)
        return false;
    const re = new RegExp(`(?:^|[^A-Za-z0-9_$])${variable.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[^A-Za-z0-9_$]|$)`);
    return re.test(blankStringLiterals(masked));
}
function withoutJsonValueTransforms(sanitizersByLine) {
    const hasJson = [...sanitizersByLine.values()].some(sans => sans.some(isJsonValueTransform));
    if (!hasJson)
        return sanitizersByLine;
    const out = new Map();
    for (const [line, sans] of sanitizersByLine) {
        const kept = sans.filter(s => !isJsonValueTransform(s));
        if (kept.length > 0)
            out.set(line, kept);
    }
    return out;
}
/**
 * Propagate taint through def-use chains.
 * Accepts a pre-computed chainsByFromDef index (from CodeGraph) — no internal
 * adjacency list building needed.
 */
function propagateThroughChains(initialTaint, chainsByFromDef, defById, sanitizersByLine, taintBarrierDefIds, lineText, templateSpan) {
    const propagated = [];
    const hopSanitizersByLine = withoutJsonValueTransforms(sanitizersByLine);
    const taintedDefIds = new Set(initialTaint.map(t => t.defId));
    const taintInfoByDefId = new Map();
    for (const t of initialTaint) {
        if (!yieldsToRealSource(taintInfoByDefId.get(t.defId), t))
            taintInfoByDefId.set(t.defId, t);
    }
    // BFS to propagate taint
    const queue = [...initialTaint.map(t => t.defId)];
    const visited = new Set(queue);
    while (queue.length > 0) {
        const currentDefId = queue.shift();
        const currentTaint = taintInfoByDefId.get(currentDefId);
        if (!currentTaint)
            continue;
        const outgoingChains = chainsByFromDef.get(currentDefId) ?? [];
        for (const chain of outgoingChains) {
            // A measure/test of the value or a constant-table lookup (#568, #667).
            if (taintBarrierDefIds.has(chain.to_def))
                continue;
            const targetDef = defById.get(chain.to_def);
            if (!targetDef)
                continue;
            // #490: the graph links a use to every definition on its line; on a line
            // with a second statement the link holds only when the use is in the
            // definition's own statement.
            if (chain.via && lineText) {
                const code = lineText(targetDef.line)?.trim();
                if (code && hasSecondStatement(code) && lineDefinitionLacksUse(code, targetDef.variable, chain.via))
                    continue;
            }
            // A def initialised by a template literal over several lines: the
            // sanitizers anywhere in the template count as on its line.
            const span = templateSpan?.(targetDef);
            const spanSans = span ? sanitizersInSpan(hopSanitizersByLine, targetDef.line, span.endLine) : undefined;
            // Check if there's a sanitizer between source and this def
            const sanitizeCheck = checkSanitized(currentTaint.sourceLine, targetDef.line, currentTaint.sourceType, spanSans ? new Map([[targetDef.line, spanSans]]) : hopSanitizersByLine);
            const sansAtTarget = spanSans ?? hopSanitizersByLine.get(targetDef.line);
            // #589: decide encoder-only per operand, not per line. A raw sibling on
            // `escapeHtml(a) + b` is unrestricted even though the line has an encoder.
            const viaName = chain.via || currentTaint.variable;
            const rawOperand = identifierOutsideHtmlEncoderCalls(viaName, span?.text ?? targetDef.expression ?? lineText?.(targetDef.line), sansAtTarget);
            const effectivelySanitized = sanitizeCheck.sanitized && !rawOperand;
            // #589: a hop through a context-specific HTML encoder keeps the taint
            // alive for the sink types the encoder does not clean (`trust_boundary`).
            const encoderOnly = effectivelySanitized && sanitizersAreHtmlContextEncoders(sansAtTarget);
            if (!effectivelySanitized || encoderOnly) {
                // #1372: the hop keeps the taint through a JSON call; remember the call
                // so the sink check can credit it for its own sink types.
                const jsonAtTarget = jsonTransformsAt(span ? sanitizersInSpan(sanitizersByLine, targetDef.line, span.endLine) : sanitizersByLine.get(targetDef.line));
                const jsonHop = jsonAtTarget.length > 0 &&
                    !identifierOutsideJsonCalls(viaName, targetDef, span?.text ?? targetDef.expression ?? lineText?.(targetDef.line), jsonAtTarget)
                    ? jsonAtTarget : [];
                const jsonTransforms = [...(currentTaint.jsonTransforms ?? []), ...jsonHop];
                const newTaint = {
                    variable: targetDef.variable,
                    defId: targetDef.id,
                    line: targetDef.line,
                    sourceType: currentTaint.sourceType,
                    sourceLine: currentTaint.sourceLine,
                    confidence: currentTaint.confidence * 0.95, // Decay confidence slightly
                    ...(encoderOnly
                        ? { survivesOnlyFor: HTML_CONTEXT_ENCODER_UNCOVERED_SINKS }
                        : currentTaint.survivesOnlyFor ? { survivesOnlyFor: currentTaint.survivesOnlyFor } : {}),
                    ...(jsonTransforms.length > 0 ? { jsonTransforms } : {}),
                };
                const existing = taintInfoByDefId.get(targetDef.id);
                if (visited.has(chain.to_def)) {
                    // #589: first-wins `visited` kept an encoder-only predecessor; a later
                    // unrestricted chain must replace it and keep propagating.
                    // #1372: likewise a predecessor that went through a JSON call must
                    // not hide a later chain that reaches this def without one.
                    const widensEncoder = !!existing?.survivesOnlyFor && !newTaint.survivesOnlyFor;
                    const widensJson = !!existing?.jsonTransforms && !newTaint.jsonTransforms &&
                        (!newTaint.survivesOnlyFor || !!existing.survivesOnlyFor);
                    if (!widensEncoder && !widensJson)
                        continue;
                    const idx = propagated.findIndex(t => t.defId === targetDef.id);
                    if (idx >= 0)
                        propagated[idx] = newTaint;
                    else
                        propagated.push(newTaint);
                    taintedDefIds.add(targetDef.id);
                    taintInfoByDefId.set(targetDef.id, newTaint);
                    queue.push(targetDef.id);
                    continue;
                }
                propagated.push(newTaint);
                taintedDefIds.add(targetDef.id);
                taintInfoByDefId.set(targetDef.id, newTaint);
                visited.add(targetDef.id);
                queue.push(targetDef.id);
            }
        }
    }
    return propagated;
}
// Sink types recognised by the sanitizer patterns.  Used to distinguish
// "propagation context" (sinkType is a source type like 'request_param') from
// "sink-check context" (sinkType is a real sink type like 'sql_injection').
const KNOWN_SINK_TYPES = new Set([
    'sql_injection', 'xss', 'path_traversal', 'command_injection',
    'ssrf', 'ldap_injection', 'xpath_injection', 'log_injection',
    'xxe', 'deserialization', 'code_injection', 'template_injection', 'mybatis_mapper_call',
    'redos', 'format_string', 'crlf', 'mass_assignment',
]);
/**
 * Check if a taint flow is sanitized at the target line.
 *
 * Strategy: check for a sanitizer call AT `toLine` only — NOT a range scan
 * between fromLine and toLine. A range scan is intentionally avoided because
 * it was too aggressive: a sanitizer on a *different* variable (e.g.
 * `clean = sanitize(name); sink(name)`) would incorrectly mark the unsanitized
 * path as safe.
 *
 * Checking AT `toLine` is variable-specific: in the propagation chain
 * `from_def → to_def`, if there is a sanitizer at `to_def.line`, the
 * assignment is `to_def.variable = sanitizer(from_def.variable)` — the
 * result variable is the sanitized output and taint should not propagate.
 *
 * Context differentiation via `sinkType`:
 *   Known sink type (e.g. 'sql_injection') — sink-check context; require the
 *     sanitizer to cover that specific type.
 *   Unknown / source type (e.g. 'request_param') — propagation context; accept
 *     any recognised sanitizer, since the eventual sink type is not yet known.
 *     This may miss cross-type scenarios (XSS sanitizer applied to data that
 *     later flows to a SQL sink) but eliminates false positives for correctly
 *     sanitized code.
 */
function readBalancedArg(text, openParen) {
    let depth = 0;
    let quote = null;
    let escaped = false;
    for (let i = openParen; i < text.length; i++) {
        const c = text[i];
        if (quote) {
            if (escaped) {
                escaped = false;
                continue;
            }
            if (c === '\\') {
                escaped = true;
                continue;
            }
            if (c === quote)
                quote = null;
            continue;
        }
        if (c === '"' || c === "'") {
            quote = c;
            continue;
        }
        if (c === '(')
            depth++;
        else if (c === ')') {
            depth--;
            if (depth === 0)
                return text.slice(openParen + 1, i);
        }
    }
    return null;
}
function sanitizerCallRefs(sanitizers, sinkType) {
    const refs = [];
    for (const san of sanitizers) {
        if (!sanitizerCoversSink(san, sinkType))
            continue;
        const m = /(?:(\w+)\.)?(\w+)\(\)/.exec(san.method);
        if (!m?.[2])
            continue;
        refs.push({ receiver: m[1], methodName: m[2] });
    }
    return refs;
}
function sanitizerCallRefsForTextMask(sanitizers, sinkType) {
    const refs = sanitizerCallRefs(sanitizers, sinkType);
    const seen = new Set(refs.map(r => `${r.receiver ?? ''}:${r.methodName}`));
    for (const san of sanitizers) {
        if (!sanitizerCoversSink(san, sinkType))
            continue;
        const methodSansParens = (san.method ?? '').replace(/\(\)$/, '');
        if (!methodSansParens.includes('.'))
            continue;
        const tail = sanitizerMethodTail(san);
        if (!tail)
            continue;
        const key = `:${tail}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        refs.push({ receiver: undefined, methodName: tail });
    }
    return refs;
}
function maskSanitizerCalls(expr, refs) {
    let out = expr;
    for (const ref of refs) {
        const needles = ref.receiver
            ? [`${ref.receiver}.${ref.methodName}`, ref.methodName]
            : [ref.methodName];
        for (const needle of needles) {
            const re = new RegExp(`\\b${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\(`);
            for (let guard = 0; guard < 8; guard++) {
                const m = re.exec(out);
                if (!m)
                    break;
                const open = m.index + m[0].length - 1;
                const arg = readBalancedArg(out, open);
                if (arg === null)
                    break;
                out = out.slice(0, m.index) + ' ' + out.slice(open + arg.length + 2);
            }
        }
    }
    return out;
}
function maskLengthOf(expr) {
    return expr
        .replace(/\b(?:len|strlen|count)\s*\(\s*[\w$.]+\s*\)/g, ' 0 ')
        .replace(/[\w$.]+\s*\.\s*(?:length|size|count)\s*(?:\(\s*\))?(?![\w$(])/g, ' 0 ');
}
function blankStringLiterals(expr) {
    return expr
        .replace(/"(?:[^"\\]|\\.)*"/g, '""')
        .replace(/'(?:[^'\\]|\\.)*'/g, "''");
}
/**
 * True when `variable` still appears in a sink-call argument after covering
 * sanitizer calls on that line are removed (cognium-dev#641).
 *
 * `println(escapeHtml4(a) + b)` keeps `b`. `escapeHtml4(a) + escapeHtml4(b)`
 * keeps nothing. The sanitizer call itself is skipped, so its own argument
 * is not a raw operand.
 */
export function identifierOutsideSanitizerCalls(variable, calls, sanitizers, sinkType) {
    if (!/^[A-Za-z_$][\w$]*$/.test(variable))
        return false;
    const refs = sanitizerCallRefs(sanitizers, sinkType);
    if (refs.length === 0)
        return false;
    const re = new RegExp(`(?:^|[^A-Za-z0-9_$])${variable.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[^A-Za-z0-9_$]|$)`);
    for (const call of calls) {
        if (refs.some(r => r.methodName === call.method_name))
            continue;
        // A same-line guard (`IsLocalUrl(next); Redirect(next)`) is not a
        // partial wrap. Only a call with an argument that itself contains the
        // sanitizer call can leave a raw operand: in that argument, or in a
        // sibling argument of the same call (`Printf("%s %s", clean(a), b)`).
        const masked = call.arguments.map(arg => {
            const expr = arg.expression ?? '';
            return { expr, masked: expr ? maskSanitizerCalls(expr, refs) : expr };
        });
        if (!masked.some(m => m.masked !== m.expr))
            continue;
        for (const m of masked) {
            if (!m.masked)
                continue;
            // A sibling that passes only the value's length (`len(s)`,
            // `s.length()`, `s.size()`) carries no attacker-controlled text.
            const text = m.masked === m.expr ? maskLengthOf(m.masked) : m.masked;
            if (re.test(blankStringLiterals(text)))
                return true;
        }
    }
    return false;
}
/**
 * True when `variable` appears in `text` once covering sanitizer calls are
 * removed. Returns `null` when no covering sanitizer call is found in `text`
 * (the caller cannot tell a wrapped operand from a raw one).
 *
 * #589: `mixed = escapeHtml(a) + b` keeps `b`; `both = escapeHtml(a) +
 * escapeHtml(b)` keeps nothing.
 */
export function identifierOutsideSanitizerCallsInConcatOperand(variable, text, sanitizers, sinkType) {
    const refs = sanitizerCallRefsForTextMask(sanitizers, sinkType);
    if (refs.length === 0)
        return null;
    const masked = maskSanitizerCalls(text, refs);
    if (masked === text)
        return null;
    if (!/^[A-Za-z_$][\w$]*$/.test(variable))
        return true;
    const re = new RegExp(`(?:^|[^A-Za-z0-9_$])${variable.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[^A-Za-z0-9_$]|$)`);
    return re.test(blankStringLiterals(masked));
}
export function identifierOutsideSanitizerCallsInText(variable, text, sanitizers, sinkType) {
    const refs = sanitizerCallRefs(sanitizers, sinkType);
    if (refs.length === 0)
        return null;
    const masked = maskSanitizerCalls(text, refs);
    if (masked === text)
        return null;
    if (!/^[A-Za-z_$][\w$]*$/.test(variable))
        return true;
    const re = new RegExp(`(?:^|[^A-Za-z0-9_$])${variable.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[^A-Za-z0-9_$]|$)`);
    return re.test(blankStringLiterals(masked));
}
/**
 * True when every operand of `text` sits inside a covering sanitizer call:
 * after those calls are removed and string literals blanked, no identifier is
 * left. `shlex.quote(request.args.get("t"))` qualifies; `quote(a) + b` does
 * not (#582).
 */
export function expressionFullyWrappedBySanitizer(text, sanitizers, sinkType) {
    const refs = sanitizerCallRefs(sanitizers, sinkType);
    if (refs.length === 0)
        return false;
    const masked = maskSanitizerCalls(text, refs);
    if (masked === text)
        return false;
    // A qualified call (`os.path.basename(x)`) leaves its module prefix (`os. `) behind.
    const rest = blankStringLiterals(masked).replace(/\b[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*\.(?=\s)/g, ' ');
    return !/[A-Za-z_]/.test(rest);
}
/** Last segment of a sanitizer's method name, without the call parens (`ESAPI.encoder().encodeForHTML()` -> `encodeForHTML`). */
function sanitizerMethodTail(san) {
    const m = san.method ?? '';
    return m.replace(/\(\)$/, '').split('.').pop() ?? '';
}
/** #589: a method-call sanitizer that is a context-specific HTML / markup encoder. */
function isHtmlContextEncoder(san) {
    if (san.type === 'derived_html_encoder')
        return true; // same-file wrapper of an HTML encoder (#589)
    return san.type === 'method_call' && HTML_CONTEXT_ENCODER_METHODS.has(sanitizerMethodTail(san));
}
function sanitizersAreHtmlContextEncoders(sans) {
    return !!sans && sans.length > 0 && sans.every(isHtmlContextEncoder);
}
function checkSanitized(fromLine, toLine, sinkType, sanitizersByLine, ctx) {
    const isKnownSinkType = KNOWN_SINK_TYPES.has(sinkType);
    // Per-line fast path — preserves 3.154.0 semantics for site #1 (propagation
    // hop check) and site #3 (interprocedural fallback), and remains the primary
    // hit for site #2 whenever the sanitizer lives at the sink line itself.
    const sanitizersAtTarget = sanitizersByLine.get(toLine);
    if (sanitizersAtTarget && sanitizersAtTarget.length > 0) {
        for (const san of sanitizersAtTarget) {
            // #589: an HTML-context encoder does not clean a `trust_boundary` sink.
            if (HTML_CONTEXT_ENCODER_UNCOVERED_SINKS.has(sinkType) && isHtmlContextEncoder(san))
                continue;
            if (isKnownSinkType) {
                // H8 (#254 3.171.0): Set-backed lookup — O(1) after first call.
                if (sanitizerCoversSink(san, sinkType)) {
                    return { sanitized: true, sanitizer: san };
                }
            }
            else if (san.sanitizes.length > 0) {
                return { sanitized: true, sanitizer: san };
            }
        }
    }
    // cognium-dev #238 — widen the search to the transitive reaching-def chain
    // of the tainted use. Only fires when the caller opts in via `ctx` (site #2
    // sink-reachability check). Cycle-safe + bounded via walkBackwardDefs.
    //
    // cognium-dev #249 3.162.0 — bound sanitizer credit to lines >= fromLine.
    // When a re-taint source (e.g. `URLDecoder.decode` on a previously-encoded
    // value) sits between an upstream sanitizer and the sink, the backward
    // reaching-def walk crosses through the re-taint source. Sanitizers on
    // lines strictly before the current taint's origin cannot cover the
    // freshly re-introduced taint (SecuriBench Micro `sanitizers/Sanitizers5.java`
    // encode-then-decode bypass). The upper hop cap already bounds the walk;
    // this lower bound closes the semantic gap without affecting the classical
    // `safe = escape(x); sink(safe)` credit path (that sanitizer is at
    // `fromLine == taintInfo.line`, which the `>=` check preserves).
    if (ctx) {
        const walk = walkBackwardDefs(ctx.startDefId, ctx.chainsByToDef, ctx.defById, { maxHops: ctx.maxHops ?? 32 });
        for (const line of walk.lines) {
            if (line === toLine)
                continue; // already checked above
            if (line < fromLine)
                continue; // upstream of the current taint's origin
            const sansAtLine = sanitizersByLine.get(line);
            if (!sansAtLine || sansAtLine.length === 0)
                continue;
            for (const san of sansAtLine) {
                if (HTML_CONTEXT_ENCODER_UNCOVERED_SINKS.has(sinkType) && isHtmlContextEncoder(san))
                    continue;
                if (isKnownSinkType) {
                    // H8 (#254 3.171.0): Set-backed lookup — O(1) after first call.
                    if (sanitizerCoversSink(san, sinkType)) {
                        return { sanitized: true, sanitizer: san };
                    }
                }
                else if (san.sanitizes.length > 0) {
                    return { sanitized: true, sanitizer: san };
                }
            }
        }
    }
    return { sanitized: false };
}
/**
 * Build a taint flow path from source to sink.
 */
function buildTaintFlow(source, sink, taintInfo) {
    const path = [];
    // Start with source.
    //
    // Label this step with the SOURCE's own variable, not the propagated one.
    // Using `taintInfo.variable` here named the sink-side variable at the
    // source's line — for `void Run(string input) { var v = input; … sink(v); }`
    // the first step read `v@4`, a variable that does not exist on line 4.
    //
    // That is not only wrong in rendered output: `TaintPropagationPass` runs
    // every path step through the const-prop FP check, so the check was asked
    // "is `v` tainted at line 4?" instead of "is `input` tainted at line 4?".
    // For a reassigned local const-prop tracks but never marks tainted (its
    // intra-procedural seeding does not model `interprocedural_param`), the
    // answer suppressed a real flow. Same class as the two FN regressions
    // already recorded on that check — cognium-dev#77 (JS) and #104 (OOP field
    // paths) — with the fix here at the mislabelled input rather than by
    // weakening the guard. cognium-dev#287.
    path.push({
        variable: source.variable ?? taintInfo.variable,
        line: source.line,
        type: 'source',
        description: `Tainted data enters via ${source.type}`,
    });
    // Add intermediate assignments if we can trace them
    // For now, just add the tainted variable assignment
    if (taintInfo.line !== source.line) {
        path.push({
            variable: taintInfo.variable,
            line: taintInfo.line,
            type: 'assignment',
            description: `Tainted value assigned to ${taintInfo.variable}`,
        });
    }
    // End with sink
    path.push({
        variable: taintInfo.variable,
        line: sink.line,
        type: 'sink',
        description: `Tainted value reaches ${sink.type} sink`,
    });
    return {
        source,
        sink,
        path,
        sanitized: false,
        confidence: taintInfo.confidence * 0.9, // Factor in path length
    };
}
/**
 * Analyze method returns to propagate taint through return values.
 */
export function analyzeMethodReturns(dfg, calls, taintedVars) {
    const additionalTaint = [];
    const taintedDefIds = new Set(taintedVars.map(t => t.defId));
    // Find return statements that return tainted values
    const returnDefs = dfg.defs.filter(d => d.kind === 'return');
    // For each return def, check if the returned value is tainted
    for (const returnDef of returnDefs) {
        // Find uses on the same line that might be the returned value
        const usesOnLine = dfg.uses.filter(u => u.line === returnDef.line);
        for (const use of usesOnLine) {
            if (use.def_id !== null && taintedDefIds.has(use.def_id)) {
                // This return statement returns a tainted value
                // Now find calls to this method and taint their results
                // (This would require method-level analysis which we'll add later)
            }
        }
    }
    return additionalTaint;
}
/**
 * Calculate confidence score for a taint flow.
 */
export function calculateFlowConfidence(flow) {
    let confidence = 1.0;
    // Factor 1: Source confidence
    confidence *= flow.source.confidence;
    // Factor 2: Path length (longer paths = less confident)
    const pathLength = flow.path.length;
    confidence *= Math.pow(0.95, pathLength - 2); // -2 for source and sink
    // Factor 3: Sanitization
    if (flow.sanitized) {
        confidence = 0;
    }
    return Math.max(0, Math.min(1, confidence));
}
/**
 * Get summary statistics for taint propagation.
 */
export function getTaintStats(result) {
    const flowsBySinkType = new Map();
    for (const flow of result.flows) {
        const count = flowsBySinkType.get(flow.sink.type) ?? 0;
        flowsBySinkType.set(flow.sink.type, count + 1);
    }
    const avgConfidence = result.flows.length > 0
        ? result.flows.reduce((sum, f) => sum + f.confidence, 0) / result.flows.length
        : 0;
    return {
        totalTaintedVars: result.taintedVars.length,
        totalFlows: result.flows.length,
        flowsBySinkType,
        avgConfidence,
    };
}
//# sourceMappingURL=taint-propagation.js.map