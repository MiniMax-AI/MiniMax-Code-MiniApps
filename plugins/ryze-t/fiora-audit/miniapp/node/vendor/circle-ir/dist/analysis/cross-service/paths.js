/** Stands for a dynamic part of a client URL while it is built up as text. */
export const DYNAMIC = '\u0001';
/** Stands for the leading part of a URL that is the project's own API, text unknown. */
export const OWN = '\u0002';
export const PARAM = '{}';
/** Segments of a backend route path. */
export function routeSegments(raw) {
    const path = raw.split('?')[0];
    const out = [];
    for (const seg of path.split('/')) {
        if (seg === '')
            continue;
        if (/^[:*]/.test(seg) || /^\{.*\}$/.test(seg) || /^<.*>$/.test(seg))
            out.push(PARAM);
        else
            out.push(seg);
    }
    return out;
}
/** Join route path parts (`/api` + `items` + `/{id}`) into segments. */
export function joinSegments(...parts) {
    const out = [];
    for (const p of parts)
        out.push(...(Array.isArray(p) ? p : routeSegments(p)));
    return out;
}
const LOOPBACK_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])$/i;
/** The host of an absolute URL's authority (`user@host:port`). */
function hostOf(authority) {
    const at = authority.lastIndexOf('@');
    const hp = at >= 0 ? authority.slice(at + 1) : authority;
    return hp.startsWith('[') ? hp.slice(0, hp.indexOf(']') + 1) : hp.replace(/:\d*$/, '');
}
/** Whether an absolute URL text names a loopback host (`http://localhost:3000/api`). */
export function isLoopbackUrl(text) {
    const m = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]*)/.exec(text) ?? /^\/\/([^/?#]*)/.exec(text);
    return !!m && LOOPBACK_HOST.test(hostOf(m[1]));
}
/**
 * Whether URL text reaches the page's own server: a relative path, an
 * `OWN` base, an origin left empty (`location.protocol + '//' + location.host`),
 * or a loopback host.
 */
export function isOwnUrlText(text) {
    if (text.startsWith(OWN))
        return true;
    if (text.startsWith(DYNAMIC))
        return false;
    const abs = /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:)?\/\/([^/?#]*)/.exec(text);
    if (abs) {
        const host = hostOf(abs[1]);
        return host === '' || LOOPBACK_HOST.test(host);
    }
    return !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(text);
}
/** The path, query and fragment of an absolute URL text (`https://h/api?x` → `/api?x`); other text unchanged. */
export function stripOrigin(text) {
    const m = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*/.exec(text) ?? /^\/\/[^/?#]*/.exec(text);
    return m ? text.slice(m[0].length) : text;
}
/**
 * Parse a client URL built as text, with `DYNAMIC` for every part the
 * analysis could not read and a leading `OWN` for the project's own API
 * base. Returns `null` for a URL whose base is unknown (or that is entirely
 * dynamic), or that names another scheme.
 */
export function clientUrl(text) {
    let t = text;
    let base = 'path';
    if (t.startsWith(DYNAMIC))
        return null;
    if (t.startsWith(OWN)) {
        base = 'own';
        while (t.startsWith(OWN) || t.startsWith(DYNAMIC))
            t = t.slice(1);
        // `${base}/x` and `${base}x` alike; a base with a trailing slash leaves `x`.
        if (!t.startsWith('/'))
            t = '/' + t;
    }
    const scheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*/.exec(t);
    if (scheme) {
        if (base === 'path' && !isLoopbackUrl(t))
            base = 'host';
        t = t.slice(scheme[0].length);
    }
    else if (/^\/\//.test(t)) {
        // A scheme-relative URL; an empty host (`location.protocol + '//' + location.host`) is the page's.
        if (base === 'path' && !isOwnUrlText(t))
            base = 'host';
        t = t.replace(/^\/\/[^/?#]*/, '');
    }
    else if (!t.startsWith('/') && base === 'path') {
        // A relative URL (`api/items`) resolves against the page; treat it as rooted.
        if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(t))
            return null;
        t = '/' + t;
    }
    const cut = t.search(/[?#]/);
    if (cut >= 0)
        t = t.slice(0, cut);
    const segments = [];
    for (const seg of t.split('/')) {
        if (seg === '' || seg === '.')
            continue;
        segments.push(seg.includes(DYNAMIC) || seg.includes(OWN) ? PARAM : seg);
    }
    if (segments.length === 0 && base === 'own')
        return null;
    return { segments, base };
}
/**
 * The confidence of a cross-service path through a match of that strength.
 * Only an `exact` match decides the call's per-file flows; a `weak` one is
 * reported only when speculative results are asked for.
 */
export const MATCH_CONFIDENCE = { exact: 0.8, tail: 0.6, weak: 0.4 };
function segScore(fe, be) {
    // A catch-all route serves any path (often the page itself).
    if (be === '**')
        return { score: 0.25, weak: true };
    if (fe === PARAM && be === PARAM)
        return { score: 2, weak: false };
    if (fe === be)
        return { score: 3, weak: false };
    if (be === PARAM)
        return { score: 1, weak: false };
    // A dynamic client segment may well be this literal, but nothing shows it is.
    if (fe === PARAM)
        return { score: 0.5, weak: true };
    return null;
}
/** Match of a client URL against a backend path, or `null` when they differ. */
export function matchScore(fe, be) {
    const f = fe.segments;
    if (fe.base === 'own') {
        if (f.length > be.length)
            return null;
    }
    else if (f.length !== be.length) {
        return null;
    }
    const off = be.length - f.length;
    let score = 0;
    let weak = fe.base === 'host';
    for (let i = 0; i < f.length; i++) {
        const s = segScore(f[i], be[off + i]);
        if (!s)
            return null;
        score += s.score;
        weak ||= s.weak;
    }
    const strength = weak ? 'weak' : fe.base === 'own' ? 'tail' : 'exact';
    // An exact-length match beats a suffix match of the same segments.
    return { score: score - off * 0.1, strength };
}
const RANK = { exact: 2, tail: 1, weak: 0 };
/**
 * The backend routes a client call reaches: same method, best-matching path.
 * Literal segments beat parameters, as the frameworks resolve them.
 */
export function matchRoutes(method, url, routes, globalPrefixes) {
    let best = -Infinity;
    let found = [];
    let strength = 'exact';
    const m = method.toUpperCase();
    for (const r of routes) {
        if (r.methods && !r.methods.has(m))
            continue;
        const variants = [r.segments];
        for (const g of globalPrefixes)
            variants.push(joinSegments(g, r.segments));
        let hit = null;
        for (const v of variants) {
            const s = matchScore(url, v);
            if (s !== null && (hit === null || s.score > hit.score))
                hit = s;
        }
        if (hit === null)
            continue;
        if (hit.score > best) {
            best = hit.score;
            found = [r];
            strength = hit.strength;
        }
        else if (hit.score === best) {
            found.push(r);
            if (RANK[hit.strength] < RANK[strength])
                strength = hit.strength;
        }
    }
    return { routes: found, strength };
}
//# sourceMappingURL=paths.js.map