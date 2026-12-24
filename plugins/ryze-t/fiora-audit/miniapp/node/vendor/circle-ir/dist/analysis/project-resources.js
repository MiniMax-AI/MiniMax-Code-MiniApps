/**
 * Project resources and project-level gates for callers that run their own
 * per-file analysis instead of
 * `analyzeProject()` (RealVuln study fixes 2 and 3).
 *
 * `analyzeProject()` gets the project's non-source files in
 * `AnalyzerOptions.resources`, scans them (`resource_findings`) and applies
 * the project noise gates to the per-file findings. A caller that analyses
 * files one by one can reach the same result with:
 *
 *  - `isProjectResourceFile(path)`: which files to collect as resources (the
 *    same list the cognium CLI passes);
 *  - `scanProjectResources(resources)`: the resource findings;
 *  - `applyProjectNoiseGates(findings, ...)`: the framing-header and
 *    Spring4Shell gates over findings of any shape;
 *  - `INTERNAL_MARKER_TYPES`: sink types that are analysis markers, not
 *    findings (`external_taint_escape`), to leave out of a report.
 */
import { isScannableConfigResource, scanConfigResource } from './config-secrets.js';
import { gateProjectFramingFindings, gateSpring4ShellByVersion } from './project-noise-gates.js';
import { scanPlistSecrets } from './passes/scan-secrets-pass.js';
const RESOURCE_FILE_RE = /(?:\.(?:properties|plist|ya?ml)|(?:^|[\\/])(?:\.env(?:\.[\w.-]+)?|[^\\/]+\.env|pom\.xml|build\.gradle(?:\.kts)?))$/i;
/** Lockfiles and other generated YAML: large, and never application config. */
const RESOURCE_SKIP_RE = /(?:^|[\\/])(?:pnpm-lock\.ya?ml|yarn\.lock|[^\\/]*-lock\.ya?ml)$/i;
const DOT_RESOURCE_RE = /^\.env(?:\.[\w.-]+)?$/i;
/** Largest resource file worth reading (bytes); the CLI uses the same cap. */
export const MAX_RESOURCE_BYTES = 1_000_000;
/** True when `path` is a project resource (config, plist, build manifest). */
export function isProjectResourceFile(path) {
    return RESOURCE_FILE_RE.test(path) && !RESOURCE_SKIP_RE.test(path);
}
/** True for a dot-file name that is still a resource (`.env`, `.env.local`, ...). */
export function isDotResourceName(name) {
    return DOT_RESOURCE_RE.test(name);
}
/** Sink types that mark an analysis boundary rather than a defect. */
export const INTERNAL_MARKER_TYPES = new Set(['external_taint_escape']);
/** The findings `analyzeProject()` reports in `resource_findings` for these resources. */
export function scanProjectResources(resources) {
    const out = [];
    for (const [path, text] of resources) {
        if (/\.plist$/i.test(path))
            out.push(...scanPlistSecrets(path, text));
        else if (isScannableConfigResource(path))
            out.push(...scanConfigResource(path, text));
    }
    return out;
}
/**
 * The project noise gates of `analyzeProject()` step 2.6 over findings of any
 * shape: drops framing-header findings when the project has a framing
 * defence (else keeps one per rule), and Spring4Shell findings when the build
 * pins a fixed Spring. Returns the findings kept, in their original order.
 */
export function applyProjectNoiseGates(findings, opts) {
    const byFile = new Map();
    const wrapped = findings.map(f => {
        const w = { rule_id: opts.ruleOf(f), message: '', __orig: f };
        const file = opts.fileOf(f);
        const list = byFile.get(file) ?? [];
        list.push(w);
        byFile.set(file, list);
        return w;
    });
    const fileAnalyses = [...byFile].map(([file, fs]) => ({ file, analysis: { findings: fs } }));
    const disabled = opts.disabledPasses ?? [];
    if (!disabled.includes('security-headers'))
        gateProjectFramingFindings(fileAnalyses, opts.sourceLinesByFile, opts.resources);
    if (!disabled.includes('spring4shell'))
        gateSpring4ShellByVersion(fileAnalyses, opts.resources);
    const kept = new Set();
    for (const fa of fileAnalyses)
        for (const f of fa.analysis.findings ?? [])
            kept.add(f);
    if (opts.onCollapsed) {
        for (const w of kept) {
            const m = /; (\d+) handler files affected\)$/.exec(w.message);
            if (m)
                opts.onCollapsed(w.__orig, Number(m[1]));
        }
    }
    return wrapped.filter(w => kept.has(w)).map(w => w.__orig);
}
//# sourceMappingURL=project-resources.js.map