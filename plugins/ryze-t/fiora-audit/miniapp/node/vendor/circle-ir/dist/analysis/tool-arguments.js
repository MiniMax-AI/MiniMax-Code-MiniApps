export const TOOL_ARGUMENTS_TAG = 'tool-arguments:local-input';
/** The words a reader sees next to a tagged finding. */
export const TOOL_ARGUMENTS_NOTE = "input from the tool's own arguments (lower risk for a local tool)";
const CONFIDENCE_FACTOR = 0.5;
/** `CommandLine` reads that return what the user typed. */
const COMMONS_CLI_READS = new Set([
    'getOptionValue', 'getOptionValues', 'getOptionProperties', 'getParsedOptionValue', 'getArgs', 'getArgList',
]);
const COMMONS_CLI_PARSERS = new Set([
    'CommandLineParser', 'DefaultParser', 'BasicParser', 'GnuParser', 'PosixParser',
]);
const annotationName = (a) => (a.match(/^[\w.]+/)?.[0] ?? '').split('.').pop();
const isStringArray = (type) => type !== null && type.replace(/\s+/g, '') === 'String[]';
const isMain = (m) => m.name === 'main' && m.modifiers.includes('static')
    && m.parameters.length === 1 && isStringArray(m.parameters[0].type);
function isMojo(t) {
    return t.extends === 'AbstractMojo' || t.annotations.some(a => annotationName(a) === 'Mojo');
}
/** The innermost method around `line` that declares a parameter named `variable`. */
function methodOfParam(ir, line, variable) {
    let best;
    for (const type of ir.types) {
        for (const method of type.methods) {
            if (line < method.start_line || line > method.end_line)
                continue;
            if (!method.parameters.some(p => p.name === variable))
                continue;
            if (!best || method.end_line - method.start_line < best.method.end_line - best.method.start_line)
                best = { type, method };
        }
    }
    return best;
}
/**
 * A non-public `String[]` method whose every call in the file is `main`
 * handing over its own array, as in `loadConfig(args)`.
 */
function receivesOnlyMainArgs(ir, type, method) {
    if (method.modifiers.includes('public') || method.parameters.length !== 1 || !isStringArray(method.parameters[0].type))
        return false;
    const main = type.methods.find(isMain);
    if (!main)
        return false;
    const mainArgs = main.parameters[0].name;
    const calls = ir.calls.filter(c => c.method_name === method.name && (c.receiver === null || c.receiver === 'this' || c.receiver === type.name));
    return calls.length > 0 && calls.every(c => c.in_method === 'main'
        && c.location.line >= main.start_line && c.location.line <= main.end_line
        && c.arguments.length === 1 && c.arguments[0].expression.trim() === mainArgs);
}
/** The setter Maven calls for a Mojo `@Parameter` field: `setReportFile` for `reportFile`. */
function isMojoParameterSetter(type, method) {
    if (!isMojo(type) || method.parameters.length !== 1 || !/^set[A-Z]/.test(method.name))
        return false;
    const field = method.name.charAt(3).toLowerCase() + method.name.slice(4);
    return type.fields.some(f => f.name === field && f.annotations.some(a => annotationName(a) === 'Parameter'));
}
function importsCommonsCli(ir) {
    return ir.imports.some(i => i.from_package === 'org.apache.commons.cli' || (i.from_package ?? '').startsWith('org.apache.commons.cli.'));
}
function readsCommandLine(ir, line) {
    return ir.calls.some(c => c.location.line === line && ((COMMONS_CLI_READS.has(c.method_name) && c.receiver_type === 'CommandLine')
        || (c.method_name === 'parse' && COMMONS_CLI_PARSERS.has(c.receiver_type ?? ''))));
}
// ---------------------------------------------------------------------------
// JS/TS: a Node CLI's command line
// ---------------------------------------------------------------------------
/** The text a source reads: its location without the trailing ` in <function>`. */
function sourceRead(s) {
    const loc = s.location ?? '';
    const at = loc.lastIndexOf(' in ');
    return at >= 0 ? loc.slice(0, at) : loc;
}
/** `string targetPath in runScan` → `{ param: 'targetPath', fn: 'runScan' }`. */
function interproceduralParam(s) {
    const loc = s.location ?? '';
    const at = loc.lastIndexOf(' in ');
    if (at < 0)
        return undefined;
    const head = loc.slice(0, at).trim();
    const param = head.slice(head.lastIndexOf(' ') + 1);
    const fn = loc.slice(at + 4).trim();
    return /^[A-Za-z_$][\w$]*$/.test(param) && /^[A-Za-z_$][\w$]*$/.test(fn) ? { param, fn } : undefined;
}
/** A read of the process's command line: `process.argv` (directly or handed to a parser). */
const isArgvRead = (s) => s.type !== 'interprocedural_param' && /(?<![\w$.])process\s*\.\s*argv\b/.test(sourceRead(s));
const wordRe = (name) => new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}(?![\\w$])`);
/**
 * Is the module function `name` only ever called in the file — not exported,
 * not handed out as a value (`.action(name)`, `app.get('/x', name)`)? Then
 * every value its parameters receive comes from the calls the file makes.
 */
function onlyCalledHere(lines, name, fn) {
    const re = new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}(?![\\w$])`, 'g');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? '';
        if (/(?:^|[;{}]\s*)export\b/.test(line) && re.test(line))
            return false;
        re.lastIndex = 0;
        if (/\b(?:module\.)?exports\b/.test(line) && re.test(line))
            return false;
        re.lastIndex = 0;
        for (let m = re.exec(line); m; m = re.exec(line)) {
            // The declaration `function name(` / `name(` of a method shorthand, or a call.
            if (i + 1 === fn.start_line)
                continue;
            if (/^\s*\(/.test(line.slice(m.index + name.length)))
                continue;
            return false;
        }
    }
    return true;
}
/** The names DFG-derived, in `ir`, from the defs on `lines` (and from `seedDefIds`). */
function derivedNames(ir, lines, seedDefIds) {
    const defs = ir.dfg?.defs ?? [];
    const chains = ir.dfg?.chains ?? [];
    const seen = new Set(seedDefIds);
    for (const d of defs)
        if (lines.has(d.line))
            seen.add(d.id);
    const frontier = [...seen];
    while (frontier.length > 0) {
        const cur = frontier.pop();
        for (const c of chains) {
            if (c.from_def !== cur || seen.has(c.to_def))
                continue;
            seen.add(c.to_def);
            frontier.push(c.to_def);
        }
    }
    const names = new Set();
    for (const d of defs)
        if (seen.has(d.id) && d.variable)
            names.add(d.variable);
    return names;
}
/**
 * JS/TS: the parameters (`function#index`) of module functions that receive
 * only the tool's own arguments: every call of the function in the file
 * passes, at that position, a value derived from `process.argv` or from such
 * a parameter of the calling function. The function is not exported and not
 * used as a value, so the file's calls are all its calls.
 */
function jsToolArgumentParams(ir, lines) {
    const fns = ir.types.find(t => t.name === '<module>')?.methods ?? [];
    const argvLines = new Set(ir.taint.sources.filter(isArgvRead).map(s => s.line));
    const params = new Set();
    const enclosing = (line) => {
        let best;
        for (const m of fns) {
            if (line < m.start_line || line > m.end_line)
                continue;
            if (!best || m.end_line - m.start_line < best.end_line - best.start_line)
                best = m;
        }
        return best;
    };
    const candidates = fns.filter(f => f.parameters.length > 0 && onlyCalledHere(lines, f.name, f));
    for (let round = 0; round < 5; round++) {
        let grew = false;
        // What each function holds that came from the command line.
        const derived = new Map();
        const holdings = (m) => {
            if (!m)
                return new Set();
            let names = derived.get(m);
            if (!names) {
                const inside = new Set([...argvLines].filter(l => l >= m.start_line && l <= m.end_line));
                const seeds = (ir.dfg?.defs ?? [])
                    .filter(d => d.kind === 'param' && d.line >= m.start_line && d.line <= m.end_line
                    && m.parameters.some((p, i) => p.name === d.variable && params.has(`${m.name}#${i}`)))
                    .map(d => d.id);
                names = derivedNames(ir, inside, seeds);
                m.parameters.forEach((p, i) => { if (params.has(`${m.name}#${i}`))
                    names.add(p.name); });
                derived.set(m, names);
            }
            return names;
        };
        for (const f of candidates) {
            const calls = ir.calls.filter(c => c.receiver === null && c.method_name === f.name);
            if (calls.length === 0)
                continue;
            f.parameters.forEach((_, i) => {
                const key = `${f.name}#${i}`;
                if (params.has(key))
                    return;
                const all = calls.every(c => {
                    const expr = (c.arguments[i]?.expression ?? '').trim();
                    if (expr === '')
                        return false;
                    if (/(?<![\w$.])process\s*\.\s*argv\b/.test(expr))
                        return true;
                    const held = holdings(enclosing(c.location.line));
                    return [...held].some(n => wordRe(n).test(expr));
                });
                if (all) {
                    params.add(key);
                    grew = true;
                }
            });
        }
        if (!grew)
            break;
    }
    return params;
}
/** JS/TS: `line:type` keys of the sources that are the tool's own command line. */
function jsToolArgumentSourceKeys(ir, lines) {
    const keys = new Set();
    const argv = ir.taint.sources.filter(isArgvRead);
    for (const s of argv)
        keys.add(`${s.line}:${s.type}`);
    const params = argv.length > 0 ? jsToolArgumentParams(ir, lines) : new Set();
    if (params.size === 0)
        return keys;
    const fns = ir.types.find(t => t.name === '<module>')?.methods ?? [];
    for (const s of ir.taint.sources) {
        if (s.type !== 'interprocedural_param')
            continue;
        const at = interproceduralParam(s);
        const fn = at && fns.find(m => m.name === at.fn && s.line >= m.start_line && s.line <= m.end_line);
        const index = fn ? fn.parameters.findIndex(p => p.name === at.param) : -1;
        if (fn && index >= 0 && params.has(`${fn.name}#${index}`))
            keys.add(`${s.line}:${s.type}`);
    }
    return keys;
}
/** `line:type` keys of the file's taint sources that are the tool's own arguments. */
export function toolArgumentSourceKeys(ir, lines) {
    const keys = new Set();
    if ((ir.meta.language === 'javascript' || ir.meta.language === 'typescript') && lines) {
        return jsToolArgumentSourceKeys(ir, lines);
    }
    if (ir.meta.language !== 'java')
        return keys;
    const cli = importsCommonsCli(ir);
    for (const s of ir.taint.sources) {
        if (s.type === 'interprocedural_param' && s.variable) {
            const at = methodOfParam(ir, s.line, s.variable);
            if (at && (isMain(at.method) || receivesOnlyMainArgs(ir, at.type, at.method) || isMojoParameterSetter(at.type, at.method))) {
                keys.add(`${s.line}:${s.type}`);
            }
        }
        else if (s.type === 'io_input' && cli && readsCommandLine(ir, s.line)) {
            keys.add(`${s.line}:${s.type}`);
        }
    }
    return keys;
}
function mark(item) {
    item.tags = [...(item.tags ?? []), TOOL_ARGUMENTS_TAG];
    item.confidence *= CONFIDENCE_FACTOR;
}
/** Tag the file's own path-traversal flows whose source is a tool argument (`lines`: the file's source, for JS/TS). */
export function markToolArgumentFlows(ir, lines) {
    const flows = ir.taint.flows ?? [];
    if (!flows.some(f => f.sink_type === 'path_traversal'))
        return;
    const keys = toolArgumentSourceKeys(ir, lines);
    if (keys.size === 0)
        return;
    for (const f of flows) {
        if (f.sink_type === 'path_traversal' && keys.has(`${f.source_line}:${f.source_type}`) && !f.tags?.includes(TOOL_ARGUMENTS_TAG))
            mark(f);
    }
}
/**
 * Tag cross-file path-traversal paths whose source, in its own file, is a
 * tool argument, and the copy of each in the sink file's flows
 * (`promoteCrossFilePathsToSinkFlows`).
 */
export function markCrossFileToolArgumentPaths(fileAnalyses, taintPaths, sourceLines) {
    const keysByFile = new Map();
    for (const tp of taintPaths) {
        if (tp.sink.type !== 'path_traversal' || tp.tags?.includes(TOOL_ARGUMENTS_TAG))
            continue;
        let keys = keysByFile.get(tp.source.file);
        if (!keys) {
            const fa = fileAnalyses.find(f => f.file === tp.source.file);
            keys = fa ? toolArgumentSourceKeys(fa.analysis, sourceLines?.get(tp.source.file)) : new Set();
            keysByFile.set(tp.source.file, keys);
        }
        if (!keys.has(`${tp.source.line}:${tp.source.type}`))
            continue;
        mark(tp);
        if (tp.source.file === tp.sink.file)
            continue;
        const sinkFlows = fileAnalyses.find(f => f.file === tp.sink.file)?.analysis.taint.flows ?? [];
        for (const f of sinkFlows) {
            if (f.sink_line === tp.sink.line && f.sink_type === tp.sink.type && f.source_line === tp.source.line
                && f.source_type === tp.source.type && !f.tags?.includes(TOOL_ARGUMENTS_TAG))
                mark(f);
        }
    }
}
//# sourceMappingURL=tool-arguments.js.map