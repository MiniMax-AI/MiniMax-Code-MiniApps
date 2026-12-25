import { pathSteps } from './carrier-steps.js';
export function promoteCrossFilePathsToSinkFlows(fileAnalyses, taintPaths) {
    for (const tp of taintPaths) {
        if (!tp.path_exists)
            continue;
        const fa = fileAnalyses.find(f => f.file === tp.sink.file);
        if (!fa)
            continue;
        // A path that never leaves its file is the per-file analysis' to report.
        // A JS/TS one that returns to its file through another (a value a module
        // function hands to the caller's callback) is not.
        if (tp.source.file === tp.sink.file) {
            const lang = fa.analysis.meta?.language;
            if (lang !== 'javascript' && lang !== 'typescript')
                continue;
            if (tp.hops.every(h => h.file === tp.sink.file))
                continue;
        }
        const flows = fa.analysis.taint.flows ?? [];
        const exists = flows.some(f => f.sink_line === tp.sink.line
            && f.sink_type === tp.sink.type
            && f.source_line === tp.source.line
            && f.source_type === tp.source.type);
        if (exists)
            continue;
        const path = tp.hops.map((h, i) => ({
            variable: h.variable,
            line: h.line,
            type: i === 0 ? 'source' : i === tp.hops.length - 1 ? 'sink' : 'use',
        }));
        const steps = pathSteps(tp);
        flows.push({
            source_line: tp.source.line,
            source_file: tp.source.file,
            sink_line: tp.sink.line,
            source_type: tp.source.type,
            sink_type: tp.sink.type,
            path,
            confidence: tp.confidence,
            sanitized: false,
            ...(steps.length > 0 ? { steps } : {}),
        });
        fa.analysis.taint.flows = flows;
    }
}
//# sourceMappingURL=promote-cross-file-flows.js.map