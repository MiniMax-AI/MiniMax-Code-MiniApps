/**
 * The assignments that carry a tainted value from the line that reads it to
 * the call or sink that uses it, in one function:
 *
 *   17  payload = request.get_json()           ← source
 *   18  data = self.schema.load(payload)       ← carries it
 *   22  label = data.get('title', '')          (does not reach the call)
 *   24  target_url = data.pop('target_url')    ← carries it
 *   25  if not probe_ok(target_url):           ← the call
 *
 * A finding's trace lists 18 and 24 between the source and the call, so a
 * reader sees where `target_url` came from. Only a binding on a chain from the
 * source to the call's arguments is listed: one whose right-hand side holds
 * the value, assigned to a name that a later step, or the call, reads.
 *
 * JavaScript / TypeScript and Go follow the def-use chains of the data-flow
 * graph backwards from the call's arguments; Python, which has none, follows
 * the text-level derivation the cross-file resolver uses
 * (`python-derived-names.ts`). Browser-safe, no dependencies.
 */
import { pythonDerivedNames, pythonLogicalLine, pythonMentionedNames, pythonSanitizerNamesFor, } from './python-derived-names.js';
/** Most carrying assignments a trace lists; the ones nearest the call are kept. */
export const MAX_CARRIER_STEPS = 8;
/** Languages whose traces list carrying assignments. */
const TRACED_LANGUAGES = new Set(['python', 'javascript', 'typescript', 'go']);
/** Does `language` list carrying assignments in its traces? */
export function tracesCarriers(language) {
    return language !== undefined && TRACED_LANGUAGES.has(language);
}
/** The note a trace gives a carrying assignment. */
export function carrierNote(step) {
    const names = step.variables.map(v => `\`${v}\``);
    return names.length > 1 ? `${names.join(', ')} hold the tainted value` : `${names[0] ?? 'A local'} holds the tainted value`;
}
/**
 * The assignments between `source` and `target` that carry the value, in
 * line order, at most `MAX_CARRIER_STEPS` (the nearest the target). Empty when
 * the target is not after the source, when the language is not traced, or
 * when no chain from the source reaches the target's arguments.
 */
export function carrierSteps(ir, lines, source, target, indexes = fileIndexes(ir)) {
    if (target.line <= source.line + 1 || !tracesCarriers(ir.meta.language))
        return [];
    const steps = ir.meta.language === 'python'
        ? pythonCarriers(ir, lines, source, target)
        : dfgCarriers(ir, source, target, indexes.dfg);
    return steps
        .filter(s => s.line > source.line && s.line < target.line)
        .sort((a, b) => a.line - b.line)
        .slice(-MAX_CARRIER_STEPS);
}
/**
 * The argument texts of the calls on `line` that may carry the value: the
 * arguments a sink names (its method, its argument positions) when one is
 * given, else every argument of every call that starts there. Undefined when
 * no call starts on the line.
 */
export function callArgTexts(ir, line, sink, byLine = callsByLine(ir.calls)) {
    let calls = byLine.get(line) ?? [];
    if (sink?.method) {
        const named = calls.filter(c => c.method_name === sink.method);
        if (named.length > 0)
            calls = named;
    }
    if (calls.length === 0)
        return undefined;
    const positions = sink?.argPositions && sink.argPositions.length > 0 ? new Set(sink.argPositions) : undefined;
    const texts = [];
    for (const c of calls) {
        for (const a of c.arguments) {
            if (positions && !positions.has(a.position))
                continue;
            const text = a.expression ?? a.variable ?? '';
            if (text !== '')
                texts.push(text);
        }
    }
    return texts;
}
/** A file's calls by the line they start on. */
function callsByLine(calls) {
    const idx = new Map();
    for (const c of calls) {
        const at = idx.get(c.location.line);
        if (at)
            at.push(c);
        else
            idx.set(c.location.line, [c]);
    }
    return idx;
}
export function fileIndexes(ir) {
    return { calls: callsByLine(ir.calls), dfg: dfgIndex(ir.dfg) };
}
function dfgIndex(dfg) {
    const idx = { defById: new Map(), defsByLine: new Map(), usesByLine: new Map(), feeders: new Map() };
    for (const d of dfg.defs) {
        idx.defById.set(d.id, d);
        const at = idx.defsByLine.get(d.line);
        if (at)
            at.push(d);
        else
            idx.defsByLine.set(d.line, [d]);
    }
    for (const u of dfg.uses) {
        if (u.def_id === null)
            continue;
        const at = idx.usesByLine.get(u.line);
        if (at)
            at.push(u);
        else
            idx.usesByLine.set(u.line, [u]);
    }
    for (const ch of dfg.chains ?? []) {
        const at = idx.feeders.get(ch.to_def);
        if (at)
            at.push(ch.from_def);
        else
            idx.feeders.set(ch.to_def, [ch.from_def]);
    }
    return idx;
}
/** Most defs one backward walk visits. */
const MAX_WALK = 4000;
const JS_IDENTIFIER = /[A-Za-z_$][\w$]*/g;
function dfgCarriers(ir, source, target, idx) {
    if (ir.dfg.defs.length === 0)
        return [];
    const atSource = idx.defsByLine.get(source.line) ?? [];
    const named = source.variable ? atSource.filter(d => d.variable === source.variable) : [];
    const seeds = new Set((named.length > 0 ? named : atSource).map(d => d.id));
    if (seeds.size === 0)
        return [];
    // The uses the target's arguments make: on the call's line and the lines its
    // arguments run on.
    const argNames = target.args ? new Set(target.args.flatMap(a => a.match(JS_IDENTIFIER) ?? [])) : undefined;
    const span = target.args ? Math.max(0, ...target.args.map(a => a.split('\n').length - 1)) : 0;
    const starts = [];
    for (let ln = target.line; ln <= target.line + span; ln++) {
        for (const u of idx.usesByLine.get(ln) ?? []) {
            if (argNames && !argNames.has(u.variable))
                continue;
            starts.push(u.def_id);
        }
    }
    const inRange = (d) => d !== undefined && d.line > source.line && d.line < target.line;
    const memo = new Map();
    let budget = MAX_WALK;
    const reaches = (id) => {
        if (seeds.has(id))
            return true;
        const known = memo.get(id);
        if (known !== undefined)
            return known;
        memo.set(id, false); // a cycle back here does not prove anything
        if (--budget < 0 || !inRange(idx.defById.get(id)))
            return false;
        let ok = false;
        for (const from of idx.feeders.get(id) ?? [])
            if (reaches(from))
                ok = true;
        memo.set(id, ok);
        return ok;
    };
    const carried = [];
    const seen = new Set();
    const queue = starts.filter(id => reaches(id));
    while (queue.length > 0) {
        const id = queue.pop();
        if (seen.has(id) || seeds.has(id))
            continue;
        seen.add(id);
        const d = idx.defById.get(id);
        if (!d)
            continue;
        carried.push(d);
        for (const from of idx.feeders.get(id) ?? [])
            if (reaches(from))
                queue.push(from);
    }
    // One step per line, its names in the order they are written.
    const byLine = new Map();
    for (const d of carried.sort((x, y) => (x.column ?? 0) - (y.column ?? 0) || x.id - y.id)) {
        const at = byLine.get(d.line);
        if (!at)
            byLine.set(d.line, [d.variable]);
        else if (!at.includes(d.variable))
            at.push(d.variable);
    }
    return [...byLine].map(([line, variables]) => ({ line, variables }));
}
// ---------------------------------------------------------------------------
// Python
/** A Python statement `name = …` / `a, b = …`: the names it binds. */
const PY_ASSIGN_TARGET = /^\s*([\p{L}_][\p{L}\p{N}_]*(?:\s*,\s*[\p{L}_][\p{L}\p{N}_]*)*)\s*(?::[^=]*)?=(?!=)/u;
/** The innermost method around `line`, as [start, end]; undefined at module level. */
function methodSpanAt(ir, line) {
    let best;
    for (const t of ir.types) {
        for (const m of t.methods) {
            if (line < m.start_line || line > m.end_line)
                continue;
            if (!best || m.end_line - m.start_line < best[1] - best[0])
                best = [m.start_line, m.end_line];
        }
    }
    return best;
}
function pythonCarriers(ir, lines, source, target) {
    // One function: the target inside the function the source is read in.
    const scope = methodSpanAt(ir, source.line);
    if (scope ? target.line > scope[1] : methodSpanAt(ir, target.line) !== undefined)
        return [];
    const seed = source.variable ?? PY_ASSIGN_TARGET.exec(lines[source.line - 1] ?? '')?.[1]?.split(',')[0]?.trim();
    if (!seed)
        return [];
    const sanitizersAt = target.sinkType ? pythonSanitizerNamesFor(ir, target.sinkType) : () => [];
    const trace = [];
    const from = pythonLogicalLine(lines, source.line).last + 1;
    const derived = pythonDerivedNames(lines, from, target.line - 1, [seed], sanitizersAt, trace);
    const targetText = target.args ? target.args.join(' , ') : pythonLogicalLine(lines, target.line).text;
    const needed = pythonMentionedNames(targetText, derived, sanitizersAt(target.line));
    if (needed.length === 0)
        return [];
    const byName = new Map();
    for (const d of trace) {
        for (const t of d.targets) {
            const at = byName.get(t);
            if (at)
                at.push(d);
            else
                byName.set(t, [d]);
        }
    }
    /** The derivation of `name` that a statement on line `before` reads: the latest one above it. */
    const latest = (name, before) => {
        let best;
        for (const d of byName.get(name) ?? [])
            if (d.line < before && (!best || d.line > best.line))
                best = d;
        return best;
    };
    const memo = new Map();
    const reaches = (d) => {
        const known = memo.get(d);
        if (known !== undefined)
            return known;
        memo.set(d, false);
        let ok = false;
        for (const f of d.from) {
            const prev = latest(f, d.line);
            if (prev ? reaches(prev) : f === seed)
                ok = true;
        }
        memo.set(d, ok);
        return ok;
    };
    const carried = new Map();
    const queue = needed.map(name => ({ name, before: target.line }));
    while (queue.length > 0) {
        const { name, before } = queue.pop();
        const d = latest(name, before);
        if (!d || !reaches(d))
            continue;
        const names = carried.get(d);
        if (names?.has(name))
            continue;
        if (names)
            names.add(name);
        else
            carried.set(d, new Set([name]));
        for (const f of d.from)
            queue.push({ name: f, before: d.line });
    }
    // One step per line, its names in the order the binding writes them.
    const byLine = new Map();
    for (const [d, names] of carried) {
        const at = byLine.get(d.line) ?? [];
        for (const t of d.targets)
            if (names.has(t) && !at.includes(t))
                at.push(t);
        byLine.set(d.line, at);
    }
    return [...byLine].map(([line, variables]) => ({ line, variables }));
}
// ---------------------------------------------------------------------------
// Per-file flows
/**
 * Give each flow of a traced language the carrying assignments between its
 * source and its sink as `steps` (`TaintFlowInfo.steps`), after any steps it
 * already has. A flow whose source is in another file is left as it is: its
 * steps come from the cross-file path.
 */
export function addFlowCarrierSteps(ir, lines) {
    if (!tracesCarriers(ir.meta.language) || !ir.taint.flows || ir.taint.flows.length === 0)
        return;
    const indexes = fileIndexes(ir);
    for (const f of ir.taint.flows) {
        if (f.source_file !== undefined && f.source_file !== ir.meta.file)
            continue;
        const steps = flowCarrierSteps(ir, lines, f, indexes);
        if (steps.length === 0)
            continue;
        const have = new Set((f.steps ?? []).map(s => `${s.file}:${s.line}`));
        const added = steps
            .filter(s => !have.has(`${ir.meta.file}:${s.line}`))
            .map(s => ({ file: ir.meta.file, line: s.line, note: carrierNote(s) }));
        if (added.length === 0)
            continue;
        f.steps = [...(f.steps ?? []), ...added].sort((a, b) => a.line - b.line).slice(-MAX_CARRIER_STEPS);
    }
}
function flowCarrierSteps(ir, lines, f, indexes) {
    const variable = ir.taint.sources.find(s => s.line === f.source_line && s.type === f.source_type && s.variable)?.variable
        ?? ir.taint.sources.find(s => s.line === f.source_line && s.variable)?.variable
        ?? undefined;
    const sink = ir.taint.sinks.find(s => s.line === f.sink_line && s.type === f.sink_type);
    const args = sink ? callArgTexts(ir, f.sink_line, sink, indexes.calls) : undefined;
    return carrierSteps(ir, lines, { line: f.source_line, ...(variable ? { variable } : {}) }, {
        line: f.sink_line,
        ...(args ? { args } : {}),
        sinkType: f.sink_type,
    }, indexes);
}
// ---------------------------------------------------------------------------
// Cross-file paths
/**
 * Insert, after the source hop of each path, the assignments in the source's
 * function that carry the value to the call that hands it on (or, for a path
 * that never leaves its file, to the sink): `payload = request.get_json()` →
 * `data = schema.load(payload)` → `url = data.pop('u')` → `check(url)`. Only a
 * path whose source hop is followed by exactly one more hop in its file is
 * changed. Inserted hops carry the names they bind (`variable`) and a `note`.
 */
export function addCallerCarrierHops(paths, irOf, sourceLines) {
    const indexes = new Map();
    for (const p of paths) {
        const hops = p.hops;
        const first = hops[0];
        if (!first || first.file !== p.source.file || first.line !== p.source.line)
            continue;
        let k = 1;
        while (k < hops.length && hops[k].file === p.source.file)
            k++;
        if (k !== 2)
            continue;
        const to = hops[1];
        const ir = irOf(p.source.file);
        const lines = sourceLines.get(p.source.file);
        if (!ir || !lines || !tracesCarriers(ir.meta.language))
            continue;
        let idx = indexes.get(p.source.file);
        if (!idx)
            indexes.set(p.source.file, idx = fileIndexes(ir));
        const sink = k === hops.length ? ir.taint.sinks.find(s => s.line === to.line && s.type === p.sink.type) : undefined;
        const args = callArgTexts(ir, to.line, sink, idx.calls);
        const variable = ir.taint.sources.find(s => s.line === p.source.line && s.type === p.source.type && s.variable)?.variable
            ?? ir.taint.sources.find(s => s.line === p.source.line && s.variable)?.variable;
        const steps = carrierSteps(ir, lines, { line: first.line, ...(variable ? { variable } : {}) }, {
            line: to.line,
            ...(args ? { args } : {}),
            sinkType: p.sink.type,
        }, idx);
        if (steps.length === 0)
            continue;
        hops.splice(1, 0, ...steps.map(s => ({
            file: p.source.file,
            method: to.method,
            line: s.line,
            code: lines[s.line - 1] ?? '',
            variable: s.variables.join(', '),
            note: carrierNote(s),
        })));
    }
}
/**
 * The steps of a flow mirrored from a cross-file path: its hops between the
 * source and the sink, each with its note, or "passed to `fn`" for the call
 * that hands the value to another file.
 */
export function pathSteps(p) {
    const out = [];
    const hops = p.hops;
    for (let i = 0; i < hops.length; i++) {
        const h = hops[i];
        if (h.file === p.source.file && h.line === p.source.line)
            continue;
        if (h.file === p.sink.file && h.line === p.sink.line)
            continue;
        if (out.some(s => s.file === h.file && s.line === h.line))
            continue;
        const next = hops[i + 1];
        const nextFile = next ? next.file : p.sink.file;
        const callee = next && next.file !== h.file ? (next.method.split('.').pop() ?? '') : '';
        const note = h.note
            ?? (nextFile !== h.file ? (callee && callee !== '<module>' ? `Passed to \`${callee}\`` : 'Passed to another file')
                : h.method ? `Step in ${h.method}` : 'Step');
        out.push({ file: h.file, line: h.line, note });
    }
    return out;
}
//# sourceMappingURL=carrier-steps.js.map