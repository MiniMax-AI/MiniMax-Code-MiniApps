/**
 * Project-level precision gates (RealVuln study, fix 3).
 *
 * Two security rules are decided per file but are really facts about the
 * whole project:
 *
 *  - `missing-x-frame-options` / `missing-csp-frame-ancestors` fire at line 1
 *    of every handler file that does not set the header itself. Framing
 *    defence is almost always global (Spring Security's default headers,
 *    helmet, Talisman, Django's XFrameOptionsMiddleware, a filter that sets
 *    the header for every response). `gateProjectFramingFindings` drops them
 *    when the project has such a defence anywhere, and otherwise keeps one
 *    finding per rule for the project instead of one per file.
 *
 *  - `spring4shell` (CVE-2022-22965) fires on every controller method that
 *    binds a POJO, whatever the Spring version. The CVE is fixed in Spring
 *    Framework 5.3.18 / 5.2.20 (Spring Boot 2.5.12 / 2.6.6) and needs JDK 9+.
 *    `gateSpring4ShellByVersion` drops the findings when the build manifests
 *    in `AnalyzerOptions.resources` pin a fixed Spring version (or Java 8).
 *    With no manifest, or a version it cannot read, the findings stay.
 */
const FRAMING_RULES = new Set(['missing-x-frame-options', 'missing-csp-frame-ancestors']);
/**
 * Source text that installs a framing defence for every response. Matched
 * per line; comment-only lines are ignored by the caller.
 */
const FRAMING_DEFENCE_RE = new RegExp([
    // Spring Security (headers on by default once it is configured)
    String.raw `@EnableWebSecurity\b`, String.raw `@EnableWebFluxSecurity\b`, String.raw `\bSecurityFilterChain\b`,
    String.raw `\bSecurityWebFilterChain\b`, String.raw `\bWebSecurityConfigurerAdapter\b`, String.raw `\bframeOptions\s*\(`,
    // Node
    String.raw `\bhelmet\b`, String.raw `\bframeguard\b`, String.raw `\blusca\b`,
    // Python
    String.raw `\bTalisman\s*\(`, String.raw `XFrameOptionsMiddleware`, String.raw `\bsecure\.Secure\s*\(`, String.raw `\bX_FRAME_OPTIONS\s*=`,
    // A header set by hand somewhere (filter, middleware, next.config headers())
    String.raw `["'\x60]X-Frame-Options["'\x60]`, String.raw `frame-ancestors`,
].join('|'), 'i');
const MANIFEST_FRAMING_RE = /spring-boot-starter-security|spring-security-(?:web|config)|org\.springframework\.security/;
function isCommentLine(line) {
    const t = line.trimStart();
    return t.startsWith('//') || t.startsWith('#') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('<!--');
}
/** True when any project file (or build manifest) installs a global framing defence. */
export function projectHasFramingDefence(sourceLinesByFile, resources) {
    for (const lines of sourceLinesByFile.values()) {
        for (const line of lines) {
            if (line.length > 2000 || isCommentLine(line))
                continue;
            if (FRAMING_DEFENCE_RE.test(line))
                return true;
        }
    }
    if (resources) {
        for (const [path, text] of resources) {
            if (/(?:^|[\\/])(?:pom\.xml|build\.gradle(?:\.kts)?)$/i.test(path) && MANIFEST_FRAMING_RE.test(text))
                return true;
        }
    }
    return false;
}
/**
 * Drop or collapse the per-file `missing-*` framing findings (see module doc).
 * Mutates `fileAnalyses[].analysis.findings`. Returns the number removed.
 */
export function gateProjectFramingFindings(fileAnalyses, sourceLinesByFile, resources) {
    const hits = [];
    for (const fa of fileAnalyses) {
        for (const f of fa.analysis.findings ?? [])
            if (FRAMING_RULES.has(f.rule_id))
                hits.push({ fa, f });
    }
    if (hits.length === 0)
        return 0;
    const defended = projectHasFramingDefence(sourceLinesByFile, resources);
    const keep = new Set();
    if (!defended) {
        // One finding per rule for the project, on the first file in path order.
        const byRule = new Map();
        for (const h of hits) {
            const list = byRule.get(h.f.rule_id) ?? [];
            list.push(h);
            byRule.set(h.f.rule_id, list);
        }
        for (const list of byRule.values()) {
            list.sort((a, b) => (a.fa.file < b.fa.file ? -1 : a.fa.file > b.fa.file ? 1 : 0));
            const first = list[0].f;
            if (list.length > 1) {
                first.message = `${first.message} (no framing defence found in the project; ${list.length} handler files affected)`;
            }
            keep.add(first);
        }
    }
    let removed = 0;
    for (const fa of fileAnalyses) {
        const fs = fa.analysis.findings;
        if (!fs || fs.length === 0)
            continue;
        const kept = fs.filter(f => !FRAMING_RULES.has(f.rule_id) || keep.has(f));
        removed += fs.length - kept.length;
        if (kept.length !== fs.length)
            fa.analysis.findings = kept;
    }
    return removed;
}
// ---------------------------------------------------------------------------
// Spring4Shell version gate
// ---------------------------------------------------------------------------
/** `[major, minor, patch]` of a dotted version (`2.7.18`, `5.3.20.RELEASE`), or null. */
export function parseVersion(v) {
    const m = /^\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(v);
    if (!m)
        return null;
    return [+m[1], +(m[2] ?? 0), +(m[3] ?? 0)];
}
function cmp(a, b) {
    return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}
/** Spring Framework version fixed for CVE-2022-22965. */
export function springFrameworkFixed(v) {
    if (v[0] >= 6)
        return true;
    if (v[0] === 5 && v[1] === 3)
        return cmp(v, [5, 3, 18]) >= 0;
    if (v[0] === 5 && v[1] === 2)
        return cmp(v, [5, 2, 20]) >= 0;
    return v[0] === 5 && v[1] > 3;
}
/** Spring Boot version whose managed Spring Framework is fixed for CVE-2022-22965. */
export function springBootFixed(v) {
    if (v[0] >= 3)
        return true;
    if (v[0] === 2 && v[1] >= 7)
        return true;
    if (v[0] === 2 && v[1] === 6)
        return cmp(v, [2, 6, 6]) >= 0;
    if (v[0] === 2 && v[1] === 5)
        return cmp(v, [2, 5, 12]) >= 0;
    return false;
}
function resolveProp(text, value) {
    const ref = /^\$\{([^}]+)\}$/.exec(value.trim());
    if (!ref)
        return value.trim();
    const esc = ref[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`<${esc}>\\s*([^<\\s]+)\\s*</${esc}>`).exec(text)
        ?? new RegExp(`(?:^|\\n)\\s*(?:val\\s+|def\\s+|ext\\.)?${esc}\\s*=\\s*["']([^"']+)["']`).exec(text);
    return m ? m[1] : null;
}
/**
 * What the build manifests say about Spring4Shell exposure: `fixed` when every
 * Spring version they declare is fixed (or the build targets Java 8, which the
 * exploit needs 9+ for), `vulnerable` when one is not, `unknown` otherwise.
 */
export function springVersionVerdict(resources) {
    if (!resources)
        return 'unknown';
    let sawFixed = false;
    let sawVulnerable = false;
    let java8 = false;
    for (const [path, text] of resources) {
        const isPom = /(?:^|[\\/])pom\.xml$/i.test(path);
        const isGradle = /(?:^|[\\/])build\.gradle(?:\.kts)?$/i.test(path);
        if (!isPom && !isGradle)
            continue;
        const versions = [];
        if (isPom) {
            const parent = /<parent>[\s\S]*?<\/parent>/.exec(text)?.[0];
            if (parent && /<artifactId>\s*spring-boot-starter-parent\s*<\/artifactId>/.test(parent)) {
                const v = /<version>\s*([^<\s]+)\s*<\/version>/.exec(parent);
                if (v)
                    versions.push({ kind: 'boot', raw: v[1] });
            }
            for (const m of text.matchAll(/<artifactId>\s*spring-boot-dependencies\s*<\/artifactId>\s*<version>\s*([^<\s]+)\s*<\/version>/g))
                versions.push({ kind: 'boot', raw: m[1] });
            for (const m of text.matchAll(/<spring-boot\.version>\s*([^<\s]+)\s*<\/spring-boot\.version>/g))
                versions.push({ kind: 'boot', raw: m[1] });
            for (const m of text.matchAll(/<(?:spring|spring-framework|springframework|spring\.framework)\.version>\s*([^<\s]+)\s*<\/(?:spring|spring-framework|springframework|spring\.framework)\.version>/g))
                versions.push({ kind: 'framework', raw: m[1] });
            for (const m of text.matchAll(/<groupId>\s*org\.springframework\s*<\/groupId>\s*<artifactId>\s*spring-(?:webmvc|web|beans|core|context)\s*<\/artifactId>\s*<version>\s*([^<\s]+)\s*<\/version>/g))
                versions.push({ kind: 'framework', raw: m[1] });
            if (/<(?:java\.version|maven\.compiler\.(?:source|target|release))>\s*(?:1\.8|8)\s*</.test(text))
                java8 = true;
        }
        else {
            for (const m of text.matchAll(/id\s*(?:\(\s*)?["']org\.springframework\.boot["'](?:\s*\))?\s*version\s*["']([^"']+)["']/g))
                versions.push({ kind: 'boot', raw: m[1] });
            for (const m of text.matchAll(/spring-boot-gradle-plugin:([^"'\s)]+)/g))
                versions.push({ kind: 'boot', raw: m[1] });
            for (const m of text.matchAll(/springBootVersion\s*=\s*["']([^"']+)["']/g))
                versions.push({ kind: 'boot', raw: m[1] });
            for (const m of text.matchAll(/org\.springframework:spring-(?:webmvc|web|beans|core|context):([^"'\s)]+)/g))
                versions.push({ kind: 'framework', raw: m[1] });
            if (/(?:sourceCompatibility|targetCompatibility)\s*=\s*(?:JavaVersion\.VERSION_1_8|["']?1\.8["']?)|languageVersion(?:\.set\(|\s*=)\s*JavaLanguageVersion\.of\(\s*8\s*\)/.test(text))
                java8 = true;
        }
        for (const { kind, raw } of versions) {
            const resolved = resolveProp(text, raw);
            const v = resolved ? parseVersion(resolved) : null;
            if (!v)
                continue;
            const fixed = kind === 'boot' ? springBootFixed(v) : springFrameworkFixed(v);
            if (fixed)
                sawFixed = true;
            else
                sawVulnerable = true;
        }
    }
    if (sawVulnerable && !java8)
        return 'vulnerable';
    if (sawFixed || (sawVulnerable && java8))
        return 'fixed';
    return 'unknown';
}
/**
 * Drop `spring4shell` findings when the build manifests show a fixed Spring
 * (see `springVersionVerdict`). Mutates `fileAnalyses`; returns the number removed.
 */
export function gateSpring4ShellByVersion(fileAnalyses, resources) {
    let any = false;
    for (const fa of fileAnalyses)
        if ((fa.analysis.findings ?? []).some(f => f.rule_id === 'spring4shell')) {
            any = true;
            break;
        }
    if (!any || springVersionVerdict(resources) !== 'fixed')
        return 0;
    let removed = 0;
    for (const fa of fileAnalyses) {
        const fs = fa.analysis.findings;
        if (!fs)
            continue;
        const kept = fs.filter(f => f.rule_id !== 'spring4shell');
        removed += fs.length - kept.length;
        if (kept.length !== fs.length)
            fa.analysis.findings = kept;
    }
    return removed;
}
//# sourceMappingURL=project-noise-gates.js.map