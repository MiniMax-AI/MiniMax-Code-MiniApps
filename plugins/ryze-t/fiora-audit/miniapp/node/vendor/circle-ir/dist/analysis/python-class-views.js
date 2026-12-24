/**
 * Python class-based request handlers.
 *
 * Flask's `MethodView` dispatches a request to the method named after its
 * HTTP verb (`get`, `post`, `put`, `patch`, `delete`, `head`, `options`) and
 * passes the URL rule's variables to it as arguments. flask-smorest views are
 * `MethodView` subclasses, and so is flask-apispec's `MethodResource`.
 * flask-restful's and flask-restx's `Resource` dispatch the same way. Those
 * methods are request handlers, and their parameters after `self` are URL
 * values.
 *
 * A class counts when one of its bases is `MethodView` or `MethodResource`
 * (bare or qualified), `Resource` in a file that imports flask-restful /
 * flask-restx, or another class of the same file that counts. Text-based on
 * the extracted types; library code (no Node.js APIs).
 */
const VERB_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);
/** Bases that only Flask's class-based views (and views built on them) use. */
const VIEW_BASES = new Set(['MethodView', 'MethodResource']);
const RESOURCE_IMPORT_RE = /^[ \t]*(?:from[ \t]+(?:flask_restful|flask_restx|flask_restplus)(?:\.[\w.]+)?[ \t]+import\b|import[ \t]+(?:flask_restful|flask_restx|flask_restplus)\b)/m;
const lastSegment = (name) => name.split('.').pop().trim();
/** The classes of one Python file that are class-based views. */
export function pythonClassViewTypes(types, code) {
    const restful = RESOURCE_IMPORT_RE.test(code);
    const baseNames = (t) => [t.extends ?? '', ...(t.implements ?? [])].filter(b => b !== '');
    const views = new Set();
    const names = new Set();
    for (let changed = true; changed;) {
        changed = false;
        for (const t of types) {
            if (views.has(t) || t.kind !== 'class')
                continue;
            const isView = baseNames(t).some(b => {
                const leaf = lastSegment(b);
                if (VIEW_BASES.has(leaf))
                    return true;
                if (leaf === 'Resource' && (restful || /^(?:flask_restful|flask_restx|flask_restplus)\./.test(b)))
                    return true;
                return !b.includes('.') && names.has(b);
            });
            if (isView) {
                views.add(t);
                names.add(t.name);
                changed = true;
            }
        }
    }
    return views;
}
/** True when `method` is the HTTP-verb method of a class-based view in `views`. */
export function isPythonClassViewMethod(method, views) {
    if (!VERB_METHODS.has(method.name))
        return false;
    for (const t of views)
        if (t.methods.includes(method))
            return true;
    return false;
}
//# sourceMappingURL=python-class-views.js.map