/**
 * Known-vulnerability matching of a resolved dependency set against advisory
 * records in the OSV schema (https://ossf.github.io/osv-schema/).
 *
 * The library ships no advisory data and fetches none: the caller parses the
 * records of a snapshot it chose (for example the unzipped per-ecosystem
 * export of OSV.dev) and passes them in, so the same set, records and engine
 * version always give the same answer. Facts only: which advisory affects
 * which coordinate, by which range, and which later versions are fixed.
 * Severity is copied from the record; nothing is ranked or scored here.
 *
 * Ecosystems with an ordering (see {@link ADVISORY_ECOSYSTEMS}): `Maven`
 * (Maven's `ComparableVersion` order, `ECOSYSTEM` ranges), `npm` (SemVer
 * 2.0 precedence, `SEMVER` ranges) and `PyPI` (PEP 440 order, `ECOSYSTEM`
 * ranges, PEP 503 names). Any other ecosystem name keeps the
 * original behaviour: Maven order over `ECOSYSTEM` ranges, names as given.
 */
import { compareMavenVersions } from './maven-version.js';
import { compareSemver, parseSemver } from './semver-version.js';
import { comparePep440, parsePep440, normalizePypiName } from './pep440-version.js';
const asIs = (n) => n;
/** The ecosystems this library can order, keyed by OSV name. */
export const ADVISORY_ECOSYSTEMS = {
    Maven: {
        osv: 'Maven',
        dependency: 'maven',
        compare: compareMavenVersions,
        rangeTypes: ['ECOSYSTEM'],
        isVersion: () => true,
        normalizeName: asIs,
    },
    npm: {
        osv: 'npm',
        dependency: 'npm',
        compare: compareSemver,
        rangeTypes: ['SEMVER', 'ECOSYSTEM'],
        isVersion: (v) => parseSemver(v) !== null,
        normalizeName: asIs,
    },
    PyPI: {
        osv: 'PyPI',
        dependency: 'pypi',
        compare: comparePep440,
        rangeTypes: ['ECOSYSTEM'],
        isVersion: (v) => parsePep440(v) !== null,
        isConcrete: (v) => /^[0-9A-Za-z][\w.+!-]*$/.test(v),
        sameVersion: (a, b) => comparePep440(a, b) === 0,
        normalizeName: normalizePypiName,
    },
};
/** Rules for an index; unknown ecosystems keep the original Maven behaviour. */
function rulesFor(ecosystem) {
    const known = ADVISORY_ECOSYSTEMS[ecosystem];
    if (known)
        return { ...known, filterDependencies: known.osv !== 'Maven' };
    return { ...ADVISORY_ECOSYSTEMS.Maven, osv: ecosystem, filterDependencies: false };
}
/** Version order for a dependency's ecosystem (Maven order when unknown). */
function compareForDependency(eco) {
    for (const r of Object.values(ADVISORY_ECOSYSTEMS))
        if (r.dependency === eco)
            return r.compare;
    return compareMavenVersions;
}
/**
 * Read one OSV record from JSON text or an already-parsed value. Returns null
 * for anything that is not a record (no string `id` or `modified`), so a
 * stray file in a snapshot directory is skipped rather than fatal.
 */
export function parseOsvRecord(input) {
    let value = input;
    if (typeof input === 'string') {
        try {
            value = JSON.parse(input);
        }
        catch {
            return null;
        }
    }
    if (!value || typeof value !== 'object')
        return null;
    const r = value;
    if (typeof r.id !== 'string' || typeof r.modified !== 'string')
        return null;
    return r;
}
function aliasOrder(a, b) {
    const rank = (s) => (s.startsWith('CVE-') ? 0 : s.startsWith('GHSA-') ? 1 : 2);
    return rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0);
}
/**
 * Build the matching index for one ecosystem. Records whose ids or aliases
 * intersect are merged into one group, so a vulnerability published under two
 * ids is reported once. Withdrawn records are listed and never matched.
 */
export function buildAdvisoryIndex(records, ecosystem = 'Maven') {
    const rules = rulesFor(ecosystem);
    let snapshotDate = null;
    const withdrawn = [];
    const live = [];
    let affectedWithoutPackage = 0;
    for (const r of records) {
        for (const a of r.affected ?? [])
            if (!a.package)
                affectedWithoutPackage++;
        if (snapshotDate === null || r.modified > snapshotDate)
            snapshotDate = r.modified;
        if (r.withdrawn) {
            withdrawn.push({ id: r.id, aliases: [...(r.aliases ?? [])].sort(aliasOrder), withdrawnAt: r.withdrawn });
            continue;
        }
        if (r.affected?.some((a) => a.package?.ecosystem === ecosystem))
            live.push(r);
    }
    withdrawn.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    // Union-find over every id and alias.
    const parent = new Map();
    const find = (x) => {
        let root = x;
        while (parent.get(root) !== root)
            root = parent.get(root);
        let cur = x;
        while (parent.get(cur) !== root) {
            const next = parent.get(cur);
            parent.set(cur, root);
            cur = next;
        }
        return root;
    };
    const add = (x) => {
        if (!parent.has(x))
            parent.set(x, x);
    };
    const union = (a, b) => {
        add(a);
        add(b);
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb)
            parent.set(ra, rb);
    };
    for (const r of live) {
        add(r.id);
        for (const al of r.aliases ?? [])
            union(r.id, al);
    }
    const groups = new Map();
    for (const r of live) {
        const root = find(r.id);
        const list = groups.get(root) ?? [];
        list.push(r);
        groups.set(root, list);
    }
    const byPackage = new Map();
    for (const recs of groups.values()) {
        recs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        const ids = new Set();
        for (const r of recs) {
            ids.add(r.id);
            for (const al of r.aliases ?? [])
                ids.add(al);
        }
        const sorted = [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        const recordIds = new Set(recs.map((r) => r.id));
        const id = sorted.find((x) => x.startsWith('GHSA-') && recordIds.has(x)) ?? [...recordIds].sort()[0];
        const group = { id, aliases: sorted.filter((x) => x !== id).sort(aliasOrder), records: recs };
        const names = new Set();
        for (const r of recs)
            for (const a of r.affected ?? [])
                if (a.package?.ecosystem === ecosystem)
                    names.add(rules.normalizeName(a.package.name));
        for (const n of names) {
            const list = byPackage.get(n) ?? [];
            list.push(group);
            byPackage.set(n, list);
        }
    }
    for (const list of byPackage.values())
        list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { ecosystem, records: live.length, ...(affectedWithoutPackage ? { affectedWithoutPackage } : {}), snapshotDate, withdrawn, byPackage };
}
const cmp = compareMavenVersions;
/**
 * Turn one range's events into intervals, in version order (Maven order unless
 * another `compare` is given).
 */
export function rangeIntervals(range, compare = cmp) {
    const events = range.events
        .filter((e) => e.introduced !== undefined || e.fixed !== undefined || e.last_affected !== undefined)
        .map((e) => {
        const v = (e.introduced ?? e.fixed ?? e.last_affected);
        return { e, v };
    })
        .sort((a, b) => {
        if (a.v === '0' || b.v === '0')
            return a.v === b.v ? 0 : a.v === '0' ? -1 : 1;
        return compare(a.v, b.v);
    });
    const out = [];
    let open = null;
    for (const { e, v } of events) {
        if (e.introduced !== undefined) {
            if (!open)
                open = { introduced: v };
        }
        else if (open) {
            if (e.fixed !== undefined)
                open.fixed = v;
            else
                open.lastAffected = v;
            out.push(open);
            open = null;
        }
    }
    if (open)
        out.push(open);
    return out;
}
function inInterval(version, iv, compare) {
    if (iv.introduced !== '0' && compare(version, iv.introduced) < 0)
        return false;
    if (iv.fixed !== undefined)
        return compare(version, iv.fixed) < 0;
    if (iv.lastAffected !== undefined)
        return compare(version, iv.lastAffected) <= 0;
    return true;
}
function advisoryRef(g) {
    const first = g.records[0];
    const severity = [];
    const seenSev = new Set();
    let databaseSeverity;
    let modified = first.modified;
    let published;
    let summary;
    const references = new Set();
    for (const r of g.records) {
        for (const s of r.severity ?? []) {
            const k = `${s.type}|${s.score}`;
            if (!seenSev.has(k)) {
                seenSev.add(k);
                severity.push({ type: s.type, score: s.score });
            }
        }
        if (!databaseSeverity && typeof r.database_specific?.severity === 'string')
            databaseSeverity = r.database_specific.severity;
        if (r.modified > modified)
            modified = r.modified;
        if (r.published && (!published || r.published < published))
            published = r.published;
        if (!summary && r.summary)
            summary = r.summary;
        for (const ref of r.references ?? [])
            references.add(ref.url);
    }
    return {
        id: g.id,
        aliases: g.aliases,
        ...(summary ? { summary } : {}),
        ...(published ? { published } : {}),
        modified,
        severity,
        ...(databaseSeverity ? { databaseSeverity } : {}),
        references: [...references].sort(),
    };
}
/**
 * Match each dependency against the index. A dependency whose version is not
 * concrete (`unknown`, a range, an unresolved property) is never matched: the
 * caller reports it as unresolved. One match per (dependency, vulnerability).
 */
export function matchAdvisories(deps, index) {
    const rules = rulesFor(index.ecosystem);
    const c = rules.compare;
    const concrete = rules.isConcrete ?? isConcreteVersion;
    const same = rules.sameVersion ?? ((x, y) => x === y);
    const out = [];
    for (const d of deps) {
        if (rules.filterDependencies && d.ecosystem !== rules.dependency)
            continue;
        if (d.version === 'unknown' || !concrete(d.version) || !rules.isVersion(d.version))
            continue;
        const name = rules.normalizeName(d.name);
        const groups = index.byPackage.get(name);
        if (!groups)
            continue;
        for (const g of groups) {
            const ranges = [];
            const fixed = new Set();
            let hitRange = false;
            let hitList = false;
            for (const r of g.records) {
                for (const a of r.affected ?? []) {
                    if (a.package?.ecosystem !== index.ecosystem || rules.normalizeName(a.package.name) !== name)
                        continue;
                    if (a.versions?.some((v) => same(v, d.version)))
                        hitList = true;
                    for (const range of a.ranges ?? []) {
                        if (!rules.rangeTypes.includes(range.type))
                            continue;
                        for (const iv of rangeIntervals(range, c)) {
                            if (!inInterval(d.version, iv, c))
                                continue;
                            hitRange = true;
                            if (!ranges.some((x) => x.introduced === iv.introduced && x.fixed === iv.fixed && x.lastAffected === iv.lastAffected))
                                ranges.push(iv);
                            if (iv.fixed !== undefined)
                                fixed.add(iv.fixed);
                        }
                    }
                }
            }
            if (!hitRange && !hitList)
                continue;
            // Later fixed bounds of the same package (other branches) are fix candidates too.
            for (const r of g.records) {
                for (const a of r.affected ?? []) {
                    if (a.package?.ecosystem !== index.ecosystem || rules.normalizeName(a.package.name) !== name)
                        continue;
                    for (const range of a.ranges ?? []) {
                        if (!rules.rangeTypes.includes(range.type))
                            continue;
                        for (const iv of rangeIntervals(range, c))
                            if (iv.fixed !== undefined && c(iv.fixed, d.version) > 0)
                                fixed.add(iv.fixed);
                    }
                }
            }
            out.push({
                dependency: d,
                advisory: advisoryRef(g),
                affected: { ranges, viaVersionsList: hitList && !hitRange },
                fixedIn: [...fixed].filter((f) => c(f, d.version) > 0).sort(c),
            });
        }
    }
    return out;
}
/** A version the matcher may compare: one token, no range or unresolved reference. */
export function isConcreteVersion(version) {
    return /^[0-9A-Za-z][\w.+-]*$/.test(version) && version !== 'unknown';
}
const byKey = (m) => `${m.dependency.ecosystem}\u0000${m.dependency.name}\u0000${m.advisory.id}`;
function group(matches) {
    const out = new Map();
    for (const m of matches) {
        const k = byKey(m);
        const list = out.get(k) ?? [];
        list.push(m);
        out.set(k, list);
    }
    return out;
}
const versionsOf = (ms) => ms ? [...new Set(ms.map((m) => m.dependency.version))].sort(compareForDependency(ms[0].dependency.ecosystem)) : [];
/**
 * Advisory delta between two pins matched under the same records. Each entry
 * is a full match (the head side for `added` and `persisting`, the baseline
 * side for `removed`) carrying the versions seen on both sides.
 */
export function diffAdvisoryMatches(baseline, head) {
    const b = group(baseline);
    const h = group(head);
    const delta = { removed: [], added: [], persisting: [] };
    const keys = [...new Set([...b.keys(), ...h.keys()])].sort();
    for (const k of keys) {
        const bs = b.get(k);
        const hs = h.get(k);
        const base = (hs ?? bs);
        const entry = { ...base[0], baselineVersions: versionsOf(bs), headVersions: versionsOf(hs) };
        if (bs && hs)
            delta.persisting.push(entry);
        else if (bs)
            delta.removed.push(entry);
        else
            delta.added.push(entry);
    }
    return delta;
}
/** Resolved-set drift between two pins, by package name. */
export function diffDependencySets(baseline, head) {
    const index = (deps) => {
        const m = new Map();
        for (const d of deps) {
            const k = `${d.ecosystem}\u0000${d.name}`;
            m.set(k, [...(m.get(k) ?? []), d]);
        }
        return m;
    };
    const b = index(baseline);
    const h = index(head);
    const out = { added: [], removed: [], changed: [] };
    for (const key of [...new Set([...b.keys(), ...h.keys()])].sort()) {
        const bs = b.get(key);
        const hs = h.get(key);
        if (!bs)
            out.added.push(...hs);
        else if (!hs)
            out.removed.push(...bs);
        else {
            const order = compareForDependency(hs[0].ecosystem);
            const from = [...new Set(bs.map((d) => d.version))].sort(order);
            const to = [...new Set(hs.map((d) => d.version))].sort(order);
            if (from.join('\u0000') !== to.join('\u0000'))
                out.changed.push({ name: hs[0].name, from, to, head: hs });
        }
    }
    return out;
}
//# sourceMappingURL=advisories.js.map