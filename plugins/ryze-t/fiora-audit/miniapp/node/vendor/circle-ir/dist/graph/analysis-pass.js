/**
 * Analysis Pass Interface
 *
 * Defines the contract for modular analysis passes that operate on a CodeGraph.
 * Passes are run sequentially by AnalysisPipeline; each pass reads prior results
 * via context.getResult() and returns a typed result stored under its name.
 */
/**
 * Runs a sequence of AnalysisPasses, threading context between them.
 *
 * Usage:
 *   const { results, findings } = new AnalysisPipeline()
 *     .add(new TaintMatcherPass(config))
 *     .add(new ConstantPropagationPass(tree))
 *     .run(graph, code, language, config);
 */
export class AnalysisPipeline {
    passes = [];
    add(pass) {
        this.passes.push(pass);
        return this;
    }
    run(graph, code, language, config, resources, limit) {
        const results = new Map();
        const findings = [];
        const context = {
            graph,
            code,
            language,
            config,
            ...(resources !== undefined ? { resources } : {}),
            getResult(passName) {
                if (!results.has(passName)) {
                    throw new Error(`Pass '${passName}' result not available. Check pass ordering.`);
                }
                return results.get(passName);
            },
            hasResult(passName) {
                return results.has(passName);
            },
            addFinding(finding) {
                findings.push(finding);
            },
            getFindings() {
                return findings;
            },
        };
        // Diagnostic: per-pass timing. Enabled when
        // (globalThis as any).__circleIrPassTiming === true. Emits to console.error
        // — browser-safe (no `process` access). Used by #141 investigation.
        const timingEnabled = globalThis.__circleIrPassTiming === true;
        for (const pass of this.passes) {
            // cognium-dev#1007: opt-in per-file time limit, checked between passes.
            if (limit && Date.now() > limit.deadline)
                throw limit.onExpired(pass.name);
            if (timingEnabled) {
                // eslint-disable-next-line no-console
                console.error(`[pass-start] ${pass.name} file=${graph.ir.meta.file}`);
            }
            const t0 = timingEnabled ? Date.now() : 0;
            const result = pass.run(context);
            if (timingEnabled) {
                const dt = Date.now() - t0;
                // eslint-disable-next-line no-console
                console.error(`[pass-timing] ${pass.name} ${dt}ms file=${graph.ir.meta.file}`);
            }
            results.set(pass.name, result);
        }
        return { results, findings };
    }
}
//# sourceMappingURL=analysis-pass.js.map