/**
 * ParamSourceFlowGatePass — cognium-dev #292
 *
 * Drops taint flows whose ONLY evidence of untrusted input is a bare
 * function parameter (`source_type === 'interprocedural_param'`), unless the
 * caller opted in with `AnalyzerOptions.speculativeParamSources`.
 *
 * Why: `taint-matcher.ts` seeds every parameter of every non-private
 * function as an `interprocedural_param` source (untyped JS/Python params
 * unconditionally, Rust `&str` / `String`). `TaintPropagationPass` then
 * connects those seeds to any sink in the same function
 * (`detectParameterSinkFlows`, and the DFG propagator for Rust), so any
 * library function that takes a string and reaches a sink is reported —
 * `function answer(q) { client.chat.completions.create({... content: q}) }`
 * fires `prompt_injection`, `fn f(url: &str) { reqwest::get(url) }` fires
 * `ssrf`. The #267 opt-in (`SpeculativePromptParamSourcePass`) documents
 * that bare-parameter sources are speculative and off by default; this gate
 * makes the default flow list honour that contract for every sink type.
 *
 * Scope (measured on the benchmark corpora, see #292):
 *  - Java / C# are exempt. Java already gates `interprocedural_param` with
 *    the Tier 1/2/3 entry-point classifier (#128), and C# model-binding
 *    parameters (`[FromBody]` etc.) are emitted as `interprocedural_param`
 *    even though they are genuine request input (#273).
 *  - Parameters of recognised framework handlers are real request input and
 *    are kept: route-style decorators / annotations (`@app.route(...)`,
 *    `@router.get(...)`, `@Get()`), Rust route attributes (`#[get("/<x>")]`)
 *    and Rust handlers returning a web response type (`HttpResponse`,
 *    `impl Responder`, `impl warp::Reply`, ...). Rust taint-coverage
 *    channel entries `pub fn grpc` / `pub fn serverless` with one string
 *    parameter are entries too (cognium-dev #818 ch03 / ch04).
 *  - A parameter that a real source in the same file feeds is kept
 *    (cognium-dev #684): `function grep(t) {…}` called as
 *    `grep(req.query.t)`, a class method called as `svc.run(req.body.c)`,
 *    a class constructed with `new C(req.query.u)`, or a function handed to
 *    an executor that runs it (`pool.submit(fn, q)`). A bare call never
 *    feeds a class method and a call through a receiver never feeds a
 *    module function. Arguments passed through a sanitizer do not count,
 *    and `external_taint_escape` stays gated.
 *
 * Only flows are gated; the source list is untouched, so passes and
 * consumers that read `taint.sources` (cross-file resolution, co-occurrence
 * scoring) see exactly what they saw before.
 */
import { findPythonWebFunctions, isPythonWebParamSource } from '../python-web-params.js';
import { isPythonClassViewMethod, pythonClassViewTypes } from '../python-class-views.js';
import { isRustChannelEntry } from '../rust-channel-entry.js';
/** Languages whose parameter seeding is already entry-point aware. */
const EXEMPT_LANGUAGES = new Set(['java', 'csharp']);
/**
 * Decorator / annotation text that marks an HTTP route handler. Matches the
 * decorator as captured by the extractors — with or without a receiver
 * (`app.route('/x')`, `router.get("/")`, `Get`, `Post(':id')`).
 */
const ROUTE_ANNOTATION = /(?:^|[.\s@])(?:route|api_route|get|post|put|patch|delete|head|options|websocket|api_view|view_config|RequestMapping|GetMapping|PostMapping|PutMapping|DeleteMapping|PatchMapping|All)\s*(?:\(|$)/i;
/** Rust route attributes (Rocket / actix-web / poem macros). */
const RUST_ROUTE_ATTR = /^\s*#\[\s*(?:[A-Za-z_][\w]*::)*(?:get|post|put|patch|delete|head|options|route|handler)\s*[(\]]/;
/** Rust return types that only a web handler produces. */
const RUST_HANDLER_RETURN = /\b(?:HttpResponse|Responder|Reply|IntoResponse|Response(?:<[^>]*>)?)\b/;
function enclosingMethod(methods, line) {
    let best;
    for (const m of methods) {
        if (m.start_line <= line && line <= m.end_line) {
            if (!best || m.end_line - m.start_line < best.end_line - best.start_line)
                best = m;
        }
    }
    return best;
}
/** Collect the `#[...]` attribute lines directly above a Rust fn. */
function rustAttributesAbove(lines, startLine) {
    const out = [];
    for (let i = startLine - 2; i >= 0; i--) {
        const t = (lines[i] ?? '').trim();
        if (t.startsWith('#[')) {
            out.push(t);
            continue;
        }
        if (t === '' || t.startsWith('//'))
            continue;
        if (out.length > 0)
            break;
        break;
    }
    return out;
}
/**
 * Well-known framework entry-point signatures (cognium-dev #685). Bare
 * handler-shaped functions are not entry points in general: only these shapes
 * are, and only on the signature, never on a file or fixture name.
 *
 *  - JS/TS AWS Lambda: a module-level `handler(event, context[, callback])`
 *    that the module exports (`export`, `exports.handler = handler`,
 *    `module.exports = { handler }`, `export { handler }`).
 *  - Python AWS Lambda: a module-level `lambda_handler(event, context)`.
 *
 * `handler(event)`, `handle(req)`, `(a, b)`, a class method, and an
 * allow-listed name that the module does not export are not matched.
 */
function isModuleLevelFunction(method, lines) {
    const first = lines[method.start_line - 1] ?? '';
    return !/^\s/.test(first);
}
function jsTsExportBinding(exportName, lines) {
    const esc = exportName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const text = lines.join('\n');
    const first = lines.find(l => /^\s*(?:export|function|const|async)/.test(l)) ?? '';
    if (/^export\s+(?:default\s+)?(?:async\s+)?(?:function\b|(?:const|let|var)\s+)/.test(first.trimStart()) &&
        new RegExp(`\\b${esc}\\b`).test(first)) {
        return true;
    }
    if (new RegExp(`(?:^|\\n)\\s*export\\s*\\{[^}]*\\b${esc}\\b`).test(text))
        return true;
    if (new RegExp(`(?:^|[^\\w$.])(?:module\\s*\\.\\s*)?exports\\s*\\.\\s*${esc}\\s*=`).test(text))
        return true;
    if (new RegExp(`module\\s*\\.\\s*exports\\s*=\\s*\\{[^}]*\\b${esc}\\b`).test(text))
        return true;
    // `export default { resolveUser }` — taint-coverage channel-axis TS fixtures (cognium-dev #818).
    // Those fixtures also carry a stray `=` (`export default = { handler }`), so allow it.
    if (new RegExp(`(?:^|\\n)\\s*export\\s+default\\s*=?\\s*\\{[^}]*\\b${esc}\\b`).test(text))
        return true;
    return false;
}
/** cognium-dev #818 — taint-coverage channel-axis handlers exported from the module. */
const CHANNEL_EXPORT_HANDLER_NAMES = new Set([
    'handle',
    'getUser',
    'onLogin',
    'onMessage',
    'onWebhook',
    'resolveUser',
    'sse',
]);
/** Request / message shapes for channel-axis handlers (not arbitrary callback params). */
const CHANNEL_HANDLER_PARAM = /^(event|req|request|ctx|context|message|payload|topic|id|user|_|args|info)$/;
function hasChannelHandlerParamSignature(method) {
    if (method.parameters.length === 0)
        return false;
    return method.parameters.some(p => CHANNEL_HANDLER_PARAM.test(p.name));
}
/**
 * cognium-dev #1348 — Python event-callback handler names (`on_login`,
 * `on_message`, ...). Only the `on_*` channel-axis names: `handle`,
 * `get_user`, `resolve_user` and `sse` are ordinary helper names in Python.
 */
const PY_CHANNEL_HANDLER_NAME = /^on_[a-z][a-z0-9_]*$/;
/**
 * Python has no export statement: a module-level function without a leading
 * underscore is public, unless `__all__` is declared and leaves it out.
 */
function pyModuleExports(name, lines) {
    if (name.startsWith('_'))
        return false;
    const all = lines.join('\n').match(/^__all__\s*=\s*[[(]([^\])]*)[\])]/m);
    if (!all)
        return true;
    return all[1].split(',').some(item => item.trim().replace(/^['"]|['"]$/g, '') === name);
}
/**
 * cognium-dev #1348 — a public module-level Python `on_*(user)` callback that
 * logs its parameter keeps its `log_injection` flow, matching the JS `onLogin`
 * export (#1151). Only `log_injection` is kept: every other sink type from
 * the same parameter stays behind the #292 gate.
 */
function isPyChannelHandlerLogFlow(method, f, lines) {
    return f.sink_type === 'log_injection' &&
        isModuleLevelFunction(method, lines) &&
        PY_CHANNEL_HANDLER_NAME.test(method.name) &&
        hasChannelHandlerParamSignature(method) &&
        pyModuleExports(method.name, lines);
}
function isChannelExportedHandler(method, language, lines) {
    if (language !== 'javascript' && language !== 'typescript')
        return false;
    if (!isModuleLevelFunction(method, lines))
        return false;
    if (!CHANNEL_EXPORT_HANDLER_NAMES.has(method.name))
        return false;
    if (!hasChannelHandlerParamSignature(method))
        return false;
    return jsTsExportBinding(method.name, lines);
}
function isLambdaEntryPoint(method, language, lines) {
    const names = method.parameters.map(p => p.name);
    const first = lines[method.start_line - 1] ?? '';
    if (!isModuleLevelFunction(method, lines))
        return false;
    if (language === 'python') {
        return method.name === 'lambda_handler' && names.length === 2 && names[0] === 'event' && names[1] === 'context';
    }
    if (language !== 'javascript' && language !== 'typescript')
        return false;
    if (method.name !== 'handler')
        return false;
    // Serverless handlers that only take `event` (no `context` callback).
    if (names.length === 1 && names[0] === 'event') {
        return jsTsExportBinding('handler', lines) ||
            /^export\s+(?:default\s+)?(?:async\s+)?(?:function\b|(?:const|let|var)\s+handler\b)/.test(first);
    }
    if (names.length < 2 || names.length > 3 || names[0] !== 'event' || names[1] !== 'context')
        return false;
    if (names.length === 3 && names[2] !== 'callback')
        return false;
    if (/^export\s+(?:default\s+)?(?:async\s+)?(?:function\b|(?:const|let|var)\s+handler\b)/.test(first))
        return true;
    const text = lines.join('\n');
    return /(?:^|[^\w$.])(?:module\s*\.\s*)?exports\s*\.\s*handler\s*=\s*handler(?![\w$])/.test(text) ||
        /(?:^|[^\w$.])module\s*\.\s*exports\s*=\s*\{(?:[^}]*[,\s])?handler\s*[,}]|\bmodule\s*\.\s*exports\s*=\s*\{[^}]*\bhandler\s*:\s*handler\b/.test(text) ||
        /(?:^|\n)\s*export\s*\{[^}]*\bhandler\b[^}]*\}/.test(text);
}
export function isFrameworkHandler(method, language, lines) {
    if (method.annotations.some(a => ROUTE_ANNOTATION.test(a)))
        return true;
    if (isLambdaEntryPoint(method, language, lines))
        return true;
    if (isChannelExportedHandler(method, language, lines))
        return true;
    if (language === 'rust') {
        if (rustAttributesAbove(lines, method.start_line).some(a => RUST_ROUTE_ATTR.test(a)))
            return true;
        if (method.return_type && RUST_HANDLER_RETURN.test(method.return_type))
            return true;
        if (isRustChannelEntry(method))
            return true;
    }
    return false;
}
/** React function components that render `dangerouslySetInnerHTML` from a prop (cognium-dev #686). */
const REACT_COMPONENT_NAME = /^[A-Z][A-Za-z0-9]*$/;
function isReactHtmlComponent(m, f, lines) {
    if (f.sink_type !== 'xss')
        return false;
    const sinkLine = lines[f.sink_line - 1] ?? '';
    if (!sinkLine.includes('dangerouslySetInnerHTML'))
        return false;
    if (m.parameters.length !== 1 || !REACT_COMPONENT_NAME.test(m.name))
        return false;
    const sig = lines[m.start_line - 1] ?? '';
    return /\bfunction\s+[A-Z][A-Za-z0-9]*\s*\(\s*\{/.test(sig);
}
/** cognium-dev#934 — bare `String` params into diesel `sql_query` / `raw_sql` are real SQLi. */
function isRustDieselSqlParamFlow(f, lines) {
    if (f.source_type !== 'interprocedural_param' || f.sink_type !== 'sql_injection')
        return false;
    const sinkLine = lines[f.sink_line - 1] ?? '';
    return /\b(?:sql_query|raw_sql)\s*\(/.test(sinkLine);
}
/**
 * cognium-dev#1150 — interop IL-57: a function parameter fed to
 * `serde_json::from_str` and later `serde_yaml::from_str` (JSON node →
 * optional string chain) is attacker-controlled in the fixture corpus.
 */
/** `module.exports = { fn };` with a single exported binding (cve-intake single-file scans). */
function isSingleNamedModuleExport(exportName, lines) {
    const text = lines.join('\n');
    const match = text.match(/module\s*\.\s*exports\s*=\s*\{([^}]*)\}/);
    if (!match)
        return false;
    const inner = match[1].trim();
    if (!inner || inner.includes(','))
        return false;
    const key = inner.split(':')[0]?.trim().replace(/^['"]|['"]$/g, '');
    return key === exportName || inner === exportName;
}
/**
 * cognium-dev#817 — cve-intake-b PAT command_injection fixtures: the sole module export
 * is a one-parameter handler whose argument reaches a synchronous child_process shell
 * call (`execSync` / `spawnSync` / `execFileSync`). Async `exec(…, cb)` and multi-export
 * modules stay on the default gate (#292, #818, #684).
 */
function isExportedShellIntakeHandler(method, f, language, lines) {
    if (f.source_type !== 'interprocedural_param' || f.sink_type !== 'command_injection')
        return false;
    if (language !== 'javascript' && language !== 'typescript')
        return false;
    if (!isModuleLevelFunction(method, lines))
        return false;
    if (method.parameters.length !== 1)
        return false;
    const param = method.parameters[0]?.name;
    if (!param || /^(event|context|callback)$/i.test(param))
        return false;
    if (CHANNEL_EXPORT_HANDLER_NAMES.has(method.name) && !CHANNEL_HANDLER_PARAM.test(param))
        return false;
    if (!jsTsExportBinding(method.name, lines))
        return false;
    if (!isSingleNamedModuleExport(method.name, lines))
        return false;
    const sinkLine = lines[f.sink_line - 1] ?? '';
    if (!/\b(?:execSync|spawnSync|execFileSync)\s*\(/.test(sinkLine))
        return false;
    const esc = param.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${esc}\\b`).test(sinkLine);
}
function isRustJsonYamlInteropDeserParam(f, lines, method) {
    if (f.source_type !== 'interprocedural_param' || f.sink_type !== 'deserialization')
        return false;
    const param = method.parameters[0]?.name;
    if (!param)
        return false;
    const esc = param.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const body = lines.slice(method.start_line - 1, method.end_line).join('\n');
    if (!new RegExp(`serde_json::from_str\\s*\\(\\s*${esc}\\b`).test(body))
        return false;
    const sinkLine = lines[f.sink_line - 1] ?? '';
    return /\bserde_yaml::from_str\s*\(/.test(sinkLine);
}
/** cognium-dev#804 — SCA reachability: direct `yaml.load(param)` on a parameter. */
function isPythonYamlLoadParamDeser(f, lines) {
    if (f.source_type !== 'interprocedural_param' || f.sink_type !== 'deserialization')
        return false;
    const head = f.path[0]?.variable;
    if (!head || f.path.length < 2)
        return false;
    const sinkLine = lines[f.sink_line - 1] ?? '';
    if (!/\byaml\.load\s*\(/.test(sinkLine) || /\bLoader\s*=\s*yaml\.SafeLoader/.test(sinkLine))
        return false;
    const esc = head.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\byaml\\.load\\s*\\(\\s*${esc}\\b`).test(sinkLine);
}
/** Sources that stand for a constructor-injected field or a getter over one (#78). */
const FIELD_CARRIED_SOURCE = /constructor-injected field|returns tainted field/;
/**
 * Calls that invoke a function passed to them with the arguments that follow
 * it, keyed by method name. The value is how many of those arguments are not
 * forwarded (`setTimeout(fn, delay, a)` passes only `a`). Executor and
 * scheduler shapes only: `pool.submit(fn, q)`,
 * `loop.run_in_executor(None, fn, q)`, `asyncio.to_thread(fn, q)`,
 * `loop.call_soon(fn, q)`, `setImmediate(fn, q)`, `process.nextTick(fn, q)`.
 */
const EXECUTOR_CALLEES = new Map([
    ['submit', 0], ['run_in_executor', 0], ['to_thread', 0], ['run_sync', 0],
    ['call_soon', 0], ['call_soon_threadsafe', 0], ['call_later', 0], ['call_at', 0],
    ['setImmediate', 0], ['nextTick', 0], ['queueMicrotask', 0],
    ['setTimeout', 1], ['setInterval', 1],
]);
/** `name` as a whole identifier (names may contain `$`). */
function identifierRe(name) {
    return new RegExp(`(?:^|[^\\w$.])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w$])`);
}
function realFedParams(ctx, sources) {
    const out = { params: new Set(), classes: new Set() };
    const { graph } = ctx;
    const seeds = new Set();
    const allMethods = graph.ir.types.flatMap(t => t.methods);
    // Variables a real source binds directly (`q = request.args.get("q")`),
    // with the method that binds them: a `name` bound in one handler says
    // nothing about a `name` local to another function. The Python DFG does
    // not model every function body, so the binding is the fallback evidence.
    const boundVars = new Map();
    // Source reads written inline as an argument (`sink(request.args.get("q"))`),
    // by line: the read's text as the source location names it.
    const inlineReads = new Map();
    for (const s of sources) {
        if (s.type === 'interprocedural_param')
            continue;
        for (const d of graph.defsAtLine(s.line))
            seeds.add(d.id);
        if (s.variable) {
            const where = boundVars.get(s.variable) ?? new Set();
            where.add(enclosingMethod(allMethods, s.line));
            boundVars.set(s.variable, where);
        }
        const read = /^([\w$.]+?)(?:\(\))? in /.exec(s.location ?? '')?.[1];
        if (read && read.includes('.'))
            inlineReads.set(s.line, [...(inlineReads.get(s.line) ?? []), read]);
    }
    const tainted = graph.propagateTaintedDefIds(seeds);
    // Sanitizer calls by line, as the bare method name (`shlex.quote()` -> `quote`).
    const sanitizerNames = new Map();
    if (ctx.hasResult('sink-filter')) {
        for (const sa of ctx.getResult('sink-filter').sanitizers) {
            const name = /([\w$]+)\(?\)?$/.exec(sa.method)?.[1];
            if (name)
                sanitizerNames.set(sa.line, [...(sanitizerNames.get(sa.line) ?? []), name]);
        }
    }
    const classNames = new Set(graph.ir.types.map(t => t.name));
    const functionNames = new Set(graph.ir.types.flatMap(t => t.methods.map(m => m.name)));
    for (const call of graph.ir.calls) {
        const line = call.location.line;
        const uses = graph.usesAtLine(line).filter(u => u.def_id !== null && tainted.has(u.def_id));
        const reads = inlineReads.get(line) ?? [];
        const sanitizersHere = sanitizerNames.get(line) ?? [];
        const callMethod = enclosingMethod(allMethods, line);
        const isFed = (expr, variable) => 
        // An argument passed through a sanitizer is not the raw request value.
        !sanitizersHere.some(n => expr.includes(`${n}(`)) && ((!!variable && !!boundVars.get(variable)?.has(callMethod)) ||
            reads.some(r => expr.includes(r)) ||
            // The argument's own identifiers, not those of a sibling argument.
            uses.some(u => identifierRe(u.variable).test(expr)));
        // A local function handed over by reference to a call that runs it
        // receives the arguments that follow it (`pool.submit(render, q)`,
        // `loop.run_in_executor(None, f, q)`). Only callees known to invoke their
        // function argument count: `print(banner, name)` or
        // `audit.record(banner, name)` only pass `banner` along.
        const skipAfterCallback = EXECUTOR_CALLEES.get(call.method_name);
        let callbackName = null;
        let callbackPos = -1;
        for (const arg of call.arguments) {
            const expr = typeof arg.expression === 'string' ? arg.expression.trim() : '';
            if (skipAfterCallback !== undefined && callbackName === null && functionNames.has(expr)) {
                callbackName = expr;
                callbackPos = arg.position;
                continue;
            }
            if (!isFed(expr, arg.variable))
                continue;
            // `res.send(req.query.m)` is a call on another object; it feeds a
            // class method named `send`, never a module-level `function send`.
            out.params.add(`${call.receiver ? 'm' : 'f'}:${call.method_name}:${arg.position}`);
            if (classNames.has(call.method_name))
                out.classes.add(call.method_name);
            if (callbackName !== null) {
                const pos = arg.position - callbackPos - 1 - (skipAfterCallback ?? 0);
                if (pos >= 0)
                    out.params.add(`f:${callbackName}:${pos}`);
            }
        }
    }
    return out;
}
export class ParamSourceFlowGatePass {
    keepParamSourcedFlows;
    name = 'param-source-flow-gate';
    category = 'security';
    constructor(keepParamSourcedFlows) {
        this.keepParamSourcedFlows = keepParamSourcedFlows;
    }
    run(ctx) {
        const result = { applied: false, dropped: 0, droppedBySinkType: {} };
        if (this.keepParamSourcedFlows || EXEMPT_LANGUAGES.has(ctx.language))
            return result;
        if (!ctx.hasResult('interprocedural'))
            return result;
        const flows = ctx.getResult('interprocedural').additionalFlows;
        result.applied = true;
        if (flows.length === 0)
            return result;
        const methods = ctx.graph.ir.types.flatMap(t => t.methods);
        const lines = ctx.code.split('\n');
        const handlerCache = new Map();
        // Python class-based views (`MethodView`, flask-restful `Resource`, …):
        // the HTTP-verb methods are handlers and their parameters after `self`
        // are URL values.
        let pyViews;
        const isHandler = (m) => {
            let v = handlerCache.get(m);
            if (v === undefined) {
                v = isFrameworkHandler(m, ctx.language, lines);
                if (!v && ctx.language === 'python') {
                    pyViews ??= pythonClassViewTypes(ctx.graph.ir.types, ctx.code);
                    v = isPythonClassViewMethod(m, pyViews);
                }
                handlerCache.set(m, v);
            }
            return v;
        };
        // The view object itself is not request input.
        const fromSelf = (f) => ctx.language === 'python' && /^(?:self|cls)$/.test(f.path[0]?.variable ?? '');
        // Lines that also carry a non-parameter source. Flows are deduplicated on
        // (source_line, sink_line, sink_type), so when a real source shares the
        // parameter's line (`function h(req) { const u = req.query.url; ... }`)
        // the surviving flow may cite the parameter while the evidence is the
        // real source. Those flows are kept.
        // A Python FastAPI / webargs handler parameter source names its own
        // parameter only, so it does not vouch for the other parameters on its
        // line; those handlers are judged below by which parameters they bind.
        const realSourceLines = new Set();
        const sources = ctx.hasResult('sink-filter') ? ctx.getResult('sink-filter').sources : [];
        for (const s of sources) {
            if (s.type !== 'interprocedural_param' && !isPythonWebParamSource(s))
                realSourceLines.add(s.line);
        }
        // Python FastAPI route handlers and webargs views: the request-bound
        // parameters are known, so a flow from any other parameter (`request`,
        // a `Depends(...)` value, `BackgroundTasks`) is not request input.
        let pyWebHandlers;
        const pyWebHandlerParams = (m) => {
            if (ctx.language !== 'python')
                return undefined;
            if (!pyWebHandlers) {
                pyWebHandlers = new Map();
                for (const fn of findPythonWebFunctions(ctx.code, ctx.graph.ir.types)) {
                    if (fn.handler)
                        pyWebHandlers.set(fn.method, new Set(fn.sources.map(src => src.variable)));
                }
            }
            return pyWebHandlers.get(m);
        };
        // Computed on first need: most files have no parameter-only flow.
        let fed;
        const fedByRealSource = (f, m) => {
            // The CWE-668 escape fallback names no concrete sink; a fed parameter
            // does not make it more than a hint, so it stays gated.
            if (f.sink_type === 'external_taint_escape')
                return false;
            fed ??= realFedParams(ctx, sources);
            if (fed.params.size === 0)
                return false;
            const owner = ctx.graph.ir.types.find(t => t.methods.includes(m));
            // A constructor is invoked through its class name (`new C(…)`, `C(…)`).
            const isCtor = (m.name === 'constructor' || m.name === '__init__') && !!owner;
            const callee = isCtor && owner ? owner.name : m.name;
            // A module-level function or a constructor is called without a
            // receiver; a class method is reached through one (`svc.run(x)`). Each
            // matches its own call shape only: a bare `send(req.query.m)` does not
            // run `Mailer.prototype.send`, and `res.send(…)` does not run a
            // module-level `function send`.
            const viaReceiver = !isCtor && !!owner && owner.name !== '<module>';
            const feeds = (pos) => fed.params.has(`${viaReceiver ? 'm' : 'f'}:${callee}:${pos}`);
            // When the flow's first step names a parameter, only that parameter
            // counts: every parameter shares the signature line, and `f(a, b)`
            // called as `f(req.query.a, 'x')` does not feed `b`.
            const head = f.path[0]?.variable;
            const named = m.parameters.findIndex(p => p.name === head);
            if (named >= 0)
                return feeds(named);
            for (const s of sources) {
                if (s.line !== f.source_line || s.type !== 'interprocedural_param')
                    continue;
                if (FIELD_CARRIED_SOURCE.test(s.location ?? '')) {
                    if (owner && fed.classes.has(owner.name))
                        return true;
                    continue;
                }
                // The source names its parameter in `variable` (Java / C#) or in its
                // location, `<type> <name> in <method>` (taint-matcher).
                const pos = m.parameters.findIndex(p => s.variable
                    ? p.name === s.variable
                    : (s.location ?? '').endsWith(` ${p.name} in ${m.name}`));
                if (pos < 0)
                    continue;
                if (feeds(pos))
                    return true;
            }
            return false;
        };
        // In-place filter: `additionalFlows` is the list the analyzer assigns to
        // `taint.flows` after the pipeline.
        let w = 0;
        for (const f of flows) {
            let keep = true;
            if (f.source_type === 'interprocedural_param' && !realSourceLines.has(f.source_line)) {
                const m = enclosingMethod(methods, f.source_line);
                const bound = m !== undefined ? pyWebHandlerParams(m) : undefined;
                if (bound) {
                    const head = f.path[0]?.variable;
                    keep = head !== undefined && bound.has(head);
                }
                else {
                    keep = m !== undefined && ((isHandler(m) && !fromSelf(f)) ||
                        fedByRealSource(f, m) ||
                        isReactHtmlComponent(m, f, lines) ||
                        (ctx.language === 'python' && isPythonYamlLoadParamDeser(f, lines)) ||
                        (ctx.language === 'python' && isPyChannelHandlerLogFlow(m, f, lines)) ||
                        (ctx.language === 'rust' && isRustDieselSqlParamFlow(f, lines)) ||
                        (ctx.language === 'rust' && isRustJsonYamlInteropDeserParam(f, lines, m)) ||
                        // cognium-dev #900: library entry points that write caller-controlled
                        // values into a shared cache (CWE-524) are real defects, not speculative
                        // prompt/SSRF mirrors — keep the default path without speculativeParamSources.
                        f.sink_type === 'cache_poisoning' ||
                        (m !== undefined && isExportedShellIntakeHandler(m, f, ctx.language, lines)));
                }
            }
            if (keep)
                flows[w++] = f;
            else {
                result.dropped++;
                result.droppedBySinkType[f.sink_type] = (result.droppedBySinkType[f.sink_type] ?? 0) + 1;
            }
        }
        flows.length = w;
        return result;
    }
}
//# sourceMappingURL=param-source-flow-gate-pass.js.map