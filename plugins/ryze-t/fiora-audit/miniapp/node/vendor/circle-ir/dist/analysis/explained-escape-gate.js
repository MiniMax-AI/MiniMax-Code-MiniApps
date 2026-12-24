/**
 * Escapes explained by a resolved taint path.
 *
 * A file analysed on its own cannot see a function defined in another file,
 * so passing a tainted value to one is reported as an `external_taint_escape`
 * at the call: the value leaves the code the analysis can see. In a project
 * scan the cross-file phase may follow the same value through that call to a
 * real sink in the other file:
 *
 *   main.go      6  target := r.URL.Query().Get("next")
 *                7  redirectTo(w, r, target)          ← escape (per file)
 *   redirect.go  6  http.Redirect(w, r, target, 302)  ← open redirect (path)
 *
 * The escape at line 7 then tells the same defect a second time, less
 * precisely. After the cross-file phase, an escape is dropped (its per-file
 * flow, its sink when no flow into it is left, and any cross-file path that
 * ends in it) when a resolved path to a sink of another type starts at the
 * same source (file and line) and hands the value to another file at the
 * escape's line. An escape with no such path keeps its meaning — the value
 * left the analysed code here — and is kept, and so is an escape on the
 * source's own line when the path leaves the file later.
 */
const ESCAPE = 'external_taint_escape';
const key = (sourceFile, sourceLine, file, line) => `${sourceFile}:${sourceLine}|${file}:${line}`;
/**
 * Does a hand-off name the escape's call? A hand-off or an escape that does
 * not name its call (an older path shape) matches any call on the line.
 */
function sameCall(h, s) {
    if (h.callee !== undefined && s.method !== undefined && h.callee !== s.method)
        return false;
    if (h.column !== undefined && s.callColumn !== undefined && h.column !== s.callColumn)
        return false;
    return true;
}
/**
 * Drop the escapes that a resolved path explains. Per-file flows and sinks are
 * changed in place; the kept taint paths are returned.
 *
 * Escapes are matched by call, not by line: `redirectTo(w, r, target);
 * metrics.Count(target)` holds two escaping calls, and a path through
 * `redirectTo` explains that call's escape, not the one into `Count`. A flow
 * (reported per line) is dropped only when every escape on its line is
 * explained by a path from its source.
 */
export function dropEscapesExplainedByTaintPaths(fileAnalyses, taintPaths) {
    // Every (source, line) where a resolved non-escape path hands the value to
    // another file — a hop whose next hop (or, for the last hop, the sink) is in
    // a different file — with the call it does it through.
    const explained = new Map();
    for (const p of taintPaths) {
        if (!p.path_exists || p.sink.type === ESCAPE)
            continue;
        const hops = p.hops;
        for (let i = 0; i < hops.length; i++) {
            const h = hops[i];
            const nextFile = i + 1 < hops.length ? hops[i + 1].file : p.sink.file;
            if (nextFile === h.file)
                continue;
            const k = key(p.source.file, p.source.line, h.file, h.line);
            const list = explained.get(k) ?? [];
            list.push({
                ...(h.callee !== undefined ? { callee: h.callee } : {}),
                ...(h.column !== undefined ? { column: h.column } : {}),
            });
            explained.set(k, list);
        }
    }
    if (explained.size === 0)
        return taintPaths;
    const escapesOf = (ir, line) => (ir?.taint.sinks ?? []).filter(s => s.type === ESCAPE && s.line === line);
    const explains = (sourceFile, sourceLine, file, s) => (explained.get(key(sourceFile, sourceLine, file, s.line)) ?? []).some(h => sameCall(h, s));
    /** Every escape on `line` of `file` explained by a path from the source (a line with no escape sink left: any path). */
    const lineExplained = (ir, sourceFile, sourceLine, file, line) => {
        const escapes = escapesOf(ir, line);
        if (escapes.length === 0)
            return explained.has(key(sourceFile, sourceLine, file, line));
        return escapes.every(s => explains(sourceFile, sourceLine, file, s));
    };
    for (const fa of fileAnalyses) {
        const taint = fa.analysis.taint;
        const flows = taint.flows ?? [];
        if (!flows.some(f => f.sink_type === ESCAPE))
            continue;
        // Sources of the escape flows on each line, before any is dropped.
        const sourcesByLine = new Map();
        for (const f of flows) {
            if (f.sink_type !== ESCAPE)
                continue;
            const list = sourcesByLine.get(f.sink_line) ?? [];
            list.push({ file: f.source_file ?? fa.file, line: f.source_line });
            sourcesByLine.set(f.sink_line, list);
        }
        for (let i = flows.length - 1; i >= 0; i--) {
            const f = flows[i];
            if (f.sink_type !== ESCAPE)
                continue;
            if (!lineExplained(fa.analysis, f.source_file ?? fa.file, f.source_line, fa.file, f.sink_line))
                continue;
            flows.splice(i, 1);
        }
        // An escape sink is dropped when a path from one of its line's sources
        // explains it and every flow still on that line comes from a source whose
        // path explains it too.
        const kept = new Map();
        for (const f of flows) {
            if (f.sink_type !== ESCAPE)
                continue;
            const list = kept.get(f.sink_line) ?? [];
            list.push({ file: f.source_file ?? fa.file, line: f.source_line });
            kept.set(f.sink_line, list);
        }
        const sinks = taint.sinks;
        for (let i = sinks.length - 1; i >= 0; i--) {
            const s = sinks[i];
            if (s.type !== ESCAPE)
                continue;
            const sources = sourcesByLine.get(s.line) ?? [];
            if (!sources.some(src => explains(src.file, src.line, fa.file, s)))
                continue;
            if ((kept.get(s.line) ?? []).some(src => !explains(src.file, src.line, fa.file, s)))
                continue;
            sinks.splice(i, 1);
        }
    }
    const irOf = new Map(fileAnalyses.map(fa => [fa.file, fa.analysis]));
    return taintPaths.filter(p => p.sink.type !== ESCAPE
        || !lineExplained(irOf.get(p.sink.file), p.source.file, p.source.line, p.sink.file, p.sink.line));
}
//# sourceMappingURL=explained-escape-gate.js.map