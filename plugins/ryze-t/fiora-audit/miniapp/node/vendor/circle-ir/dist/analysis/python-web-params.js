/**
 * Python web-framework parameter sources.
 *
 * Some Python frameworks hand request input to a handler as ordinary function
 * parameters instead of through a `request` object, so no call or property
 * read marks the value as a source:
 *
 * - **FastAPI.** A function decorated with `@<app>.get(...)` (also `post`,
 *   `put`, `patch`, `delete`, `head`, `options`, `trace`, `api_route`,
 *   `websocket`), where `<app>` is bound in the same file to `FastAPI()` or
 *   `APIRouter()`, receives its path, query, header, cookie, form, file and
 *   body values as parameters. Each parameter is a source unless it is a
 *   framework object (`Request`, `Response`, `BackgroundTasks`, `WebSocket`,
 *   …), is injected with `Depends(...)` / `Security(...)`, or is typed so that
 *   Pydantic converts it to a value that is not text before the handler runs
 *   (`int`, `float`, `bool`, `UUID`, `date` / `datetime`, `Decimal`, an
 *   `Enum` declared in the file, `Literal[...]`, and `Optional[...]` or lists
 *   of these). `str`, `bytes`, URL and e-mail types, Pydantic models and a
 *   union with any text arm stay sources.
 *   A parameter that carries a FastAPI marker — `Annotated[T, Query()]` or a
 *   default of `Query(...)` (also `Path`, `Body`, `Form`, `Header`, `Cookie`,
 *   `File`) — is a source in any function, since the marker only means
 *   something when FastAPI binds it from the request (a dependency function
 *   declares its inputs the same way). The marker must be imported from
 *   `fastapi` / `fastapi.params` or written on the module (`fastapi.Query`),
 *   so `pathlib.Path("/srv")` as a default is not one.
 * - **webargs, flask-apispec.** A function decorated with `@use_kwargs(...)`
 *   or `@use_args(...)` from a `webargs` parser (`webargs.flaskparser`,
 *   `aiohttpparser`, `djangoparser`, `tornadoparser`, …) or from
 *   `flask_apispec` (thin wrappers over webargs, same `location=` and
 *   default) receives the parsed request values as parameters. A bare
 *   decorator name must be one the file imported from either package, under
 *   its own name or an `as` alias. For `use_kwargs` with a literal field
 *   dictionary only the parameters named by its keys are sources; otherwise
 *   every parameter except `self`, `cls` and the framework request object.
 *   A `**kwargs` parameter of a `use_kwargs` view holds the parsed values no
 *   named parameter takes (`use_kwargs(SomeSchema)` then `kwargs['x']`), so
 *   it is a source too. The `<name>` placeholders of a route
 *   decorator on the same view (`@bp.route('/docs/<slug>')`) are request
 *   input as well.
 *
 * Every source names its parameter (`variable`) and enclosing function
 * (`in_method`), so the data-flow seed covers that binding only.
 *
 * Text-based, like the other Python source detectors: the signature is read
 * from the source starting at the function's `def` line.
 */
import { isPythonClassViewMethod, pythonClassViewTypes } from './python-class-views.js';
/**
 * Index of the bracket that closes the one at `open`, skipping string
 * literals. -1 when it does not close.
 */
function closeBracket(text, open) {
    let depth = 0;
    for (let i = open; i < text.length; i++) {
        const ch = text[i];
        if (ch === '"' || ch === "'") {
            i = skipString(text, i);
            continue;
        }
        if (ch === '#') {
            const nl = text.indexOf('\n', i);
            if (nl < 0)
                return -1;
            i = nl;
            continue;
        }
        if (ch === '(' || ch === '[' || ch === '{')
            depth++;
        else if (ch === ')' || ch === ']' || ch === '}') {
            depth--;
            if (depth === 0)
                return i;
        }
    }
    return -1;
}
/** Index of the closing quote of the string literal opening at `start`. */
function skipString(text, start) {
    const q = text[start];
    const triple = text.startsWith(q.repeat(3), start);
    if (triple) {
        const end = text.indexOf(q.repeat(3), start + 3);
        return end < 0 ? text.length : end + 2;
    }
    for (let i = start + 1; i < text.length; i++) {
        if (text[i] === '\\') {
            i++;
            continue;
        }
        if (text[i] === q || text[i] === '\n')
            return i;
    }
    return text.length;
}
/**
 * Split `text` at top-level occurrences of `sep` (outside brackets and
 * strings). Returns each piece with its offset.
 */
function splitTopLevel(text, sep) {
    const out = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === '"' || ch === "'") {
            i = skipString(text, i);
            continue;
        }
        if (ch === '#') {
            const nl = text.indexOf('\n', i);
            i = nl < 0 ? text.length : nl;
            continue;
        }
        if (ch === '(' || ch === '[' || ch === '{')
            depth++;
        else if (ch === ')' || ch === ']' || ch === '}')
            depth--;
        else if (depth === 0 && text.startsWith(sep, i)) {
            out.push({ text: text.slice(start, i), offset: start });
            start = i + sep.length;
            i += sep.length - 1;
        }
    }
    out.push({ text: text.slice(start), offset: start });
    return out;
}
/** Index of the first top-level `=` that is an assignment (not `==`, `<=`, …). */
function topLevelEquals(text) {
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === '"' || ch === "'") {
            i = skipString(text, i);
            continue;
        }
        if (ch === '(' || ch === '[' || ch === '{')
            depth++;
        else if (ch === ')' || ch === ']' || ch === '}')
            depth--;
        else if (ch === '=' && depth === 0) {
            const prev = text[i - 1];
            const next = text[i + 1];
            if (next === '=' || prev === '=' || prev === '!' || prev === '<' || prev === '>')
                continue;
            return i;
        }
    }
    return -1;
}
/** Index of the first top-level `:`. */
function topLevelColon(text) {
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === '"' || ch === "'") {
            i = skipString(text, i);
            continue;
        }
        if (ch === '(' || ch === '[' || ch === '{')
            depth++;
        else if (ch === ')' || ch === ']' || ch === '}')
            depth--;
        else if (ch === ':' && depth === 0)
            return i;
    }
    return -1;
}
/**
 * The parameter list of the function whose `def` sits on 1-based `defLine`.
 * Returns null when the signature cannot be read.
 */
function readSignature(lines, defLine) {
    const idx = defLine - 1;
    if (idx < 0 || idx >= lines.length)
        return null;
    // A signature rarely spans more than a few dozen lines.
    const text = lines.slice(idx, Math.min(lines.length, idx + 60)).join('\n');
    const m = /\bdef\s+[\p{L}\p{N}_]+\s*\(/u.exec(text);
    if (!m)
        return null;
    const open = m.index + m[0].length - 1;
    const close = closeBracket(text, open);
    if (close < 0)
        return null;
    const inner = text.slice(open + 1, close);
    const params = [];
    for (const piece of splitTopLevel(inner, ',')) {
        const raw = piece.text;
        const lead = raw.length - raw.trimStart().length;
        const entry = raw.trim();
        if (entry === '')
            continue;
        const offset = open + 1 + piece.offset + lead;
        if (entry === '*' || entry === '/' || entry.startsWith('*')) {
            params.push({
                name: entry.replace(/^\*+/, '').split(/[:=]/)[0].trim(), annotation: '', defaultValue: '', special: true,
                ...(entry.startsWith('**') ? { doubleStar: true } : {}), offset,
            });
            continue;
        }
        const eq = topLevelEquals(entry);
        const head = eq >= 0 ? entry.slice(0, eq) : entry;
        const defaultValue = eq >= 0 ? entry.slice(eq + 1).trim() : '';
        const colon = topLevelColon(head);
        const name = (colon >= 0 ? head.slice(0, colon) : head).trim();
        const annotation = colon >= 0 ? head.slice(colon + 1).trim() : '';
        if (!/^[\p{L}_][\p{L}\p{N}_]*$/u.test(name))
            continue;
        params.push({ name, annotation, defaultValue, special: false, offset });
    }
    return { params, startLine: defLine, text };
}
/** 1-based line of `offset` inside a signature text that starts at `startLine`. */
function lineOfOffset(text, offset, startLine) {
    let line = startLine;
    for (let i = 0; i < offset && i < text.length; i++)
        if (text[i] === '\n')
            line++;
    return line;
}
// ---------------------------------------------------------------------------
// FastAPI
// ---------------------------------------------------------------------------
const FASTAPI_IMPORT_RE = /^[ \t]*(?:from[ \t]+fastapi(?:\.[\w.]+)?[ \t]+import\b|import[ \t]+fastapi\b)/m;
/** Names bound in the file to `FastAPI(...)` or `APIRouter(...)`. */
function fastApiReceivers(code) {
    const names = new Set();
    const re = /^[ \t]*([\p{L}_][\p{L}\p{N}_]*)\s*(?::\s*[\w.]+\s*)?=\s*(?:fastapi\s*\.\s*)?(?:FastAPI|APIRouter)\s*\(/gmu;
    for (const m of code.matchAll(re))
        names.add(m[1]);
    return names;
}
const FASTAPI_ROUTE_DECORATOR_RE = /^\s*([\p{L}_][\p{L}\p{N}_]*)\s*\.\s*(?:get|post|put|patch|delete|head|options|trace|api_route|websocket)\s*\(/u;
/**
 * FastAPI parameter markers and the source type each one binds. `Path` is a
 * URL segment and `Form` an urlencoded field: both are plain request strings,
 * typed `http_param` so every string sink is in reach.
 */
const FASTAPI_MARKERS = {
    Query: 'http_param',
    Path: 'http_param',
    Form: 'http_param',
    Body: 'http_body',
    Header: 'http_header',
    Cookie: 'http_cookie',
    File: 'file_input',
};
/** `Query as Q` → ['Query', 'Q']; `Query` → ['Query', undefined]. */
function nameAndAlias(part) {
    const words = part.split(/\s/).filter(Boolean);
    return words.length === 3 && words[1] === 'as' ? [words[0], words[2]] : [words[0] ?? '', undefined];
}
function fastApiMarkerNames(code) {
    const out = { local: new Map(), modules: new Set(), star: false };
    const fromRe = /^[ \t]*from[ \t]+(fastapi(?:\.params)?)[ \t]+import[ \t]+(\([^)]*\)|[^\n#]*)/gm;
    for (const m of code.matchAll(fromRe)) {
        const list = m[2].replace(/^\(|\)$/g, '');
        for (const part of list.split(',')) {
            const [name, alias] = nameAndAlias(part);
            if (!name)
                continue;
            if (name === '*') {
                out.star = true;
                continue;
            }
            const bound = alias || name;
            if (Object.hasOwn(FASTAPI_MARKERS, name))
                out.local.set(bound, name);
            else if (m[1] === 'fastapi' && name === 'params')
                out.modules.add(bound);
        }
    }
    const importRe = /^[ \t]*import[ \t]+([^\n#]+)/gm;
    for (const m of code.matchAll(importRe)) {
        for (const part of m[1].split(',')) {
            const [mod, alias] = nameAndAlias(part);
            if (mod === 'fastapi' || mod === 'fastapi.params') {
                // `import fastapi.params` binds `fastapi`; with `as x` it binds the submodule.
                out.modules.add(alias || 'fastapi');
            }
        }
    }
    return out;
}
/** Injected (not request-bound) parameters. */
const FASTAPI_INJECTION_MARKER_RE = /^(?:fastapi\s*\.\s*|params\s*\.\s*)?(?:Depends|Security)\s*\(/;
/** Framework objects FastAPI passes in by type. These are not request values themselves. */
const FASTAPI_FRAMEWORK_TYPES = new Set([
    'Request', 'Response', 'BackgroundTasks', 'WebSocket', 'HTTPConnection',
    'SecurityScopes', 'JSONResponse', 'HTMLResponse', 'PlainTextResponse',
    'StreamingResponse', 'FileResponse', 'RedirectResponse',
]);
/** Scalar annotations FastAPI binds from the path or query string. */
const SCALAR_TYPE_RE = /^(?:str|int|float|bool|bytes|complex|Decimal|UUID|uuid\.UUID|date|datetime|time|timedelta|datetime\.\w+|EmailStr|HttpUrl|AnyUrl|AnyHttpUrl|constr\b.*|conint\b.*|confloat\b.*|Literal\[.*\]|None)$/;
/**
 * Annotations Pydantic converts to a value that is not text before the
 * handler runs: numbers, booleans, UUIDs, dates and times, and Pydantic's
 * constrained and strict forms of these. A request value that does not
 * convert is rejected with a 422, so the parameter cannot carry injected
 * text. `Literal[...]` admits only its listed constants. `None` is the empty
 * arm of `Optional[T]`.
 */
const NON_TEXT_TYPES = new Set([
    'int', 'float', 'bool', 'complex', 'Decimal',
    'UUID', 'UUID1', 'UUID3', 'UUID4', 'UUID5',
    'date', 'datetime', 'time', 'timedelta',
    'conint', 'confloat', 'condecimal', 'condate',
    'PositiveInt', 'NegativeInt', 'NonNegativeInt', 'NonPositiveInt',
    'PositiveFloat', 'NegativeFloat', 'NonNegativeFloat', 'NonPositiveFloat', 'FiniteFloat',
    'StrictInt', 'StrictFloat', 'StrictBool',
    'PastDate', 'FutureDate', 'PastDatetime', 'FutureDatetime', 'AwareDatetime', 'NaiveDatetime',
    'Literal', 'None', 'NoneType',
]);
/** The type's own name: `uuid.UUID` → `UUID`, `conint(gt=0)` → `conint`, `Literal['a']` → `Literal`. */
function typeHead(annotation) {
    const t = annotation.trim().replace(/^["']|["']$/g, '');
    const cut = t.search(/[([]/);
    return lastSegment(cut >= 0 ? t.slice(0, cut) : t);
}
/** Classes this file declares as enumerations (`class Color(str, Enum):`, and their subclasses). */
function enumClasses(code) {
    const enums = new Set();
    const re = /^[ \t]*class\s+([\p{L}_][\p{L}\p{N}_]*)\s*\(([^)]*)\)\s*:/gmu;
    const declared = [];
    for (const m of code.matchAll(re))
        declared.push([m[1], m[2].split(',').map(b => lastSegment(b.trim()))]);
    const ENUM_BASES = new Set(['Enum', 'IntEnum', 'StrEnum', 'Flag', 'IntFlag']);
    let changed = true;
    while (changed) {
        changed = false;
        for (const [name, bases] of declared) {
            if (enums.has(name))
                continue;
            if (bases.some(b => ENUM_BASES.has(b) || enums.has(b))) {
                enums.add(name);
                changed = true;
            }
        }
    }
    return enums;
}
/** True when every arm of the annotation converts to a value that is not text (see `NON_TEXT_TYPES`). */
function isNonTextAnnotation(bases, enums) {
    if (bases.length === 0)
        return false;
    const heads = bases.map(typeHead);
    return heads.every(h => NON_TEXT_TYPES.has(h) || enums.has(h)) && heads.some(h => h !== 'None' && h !== 'NoneType');
}
/** `Annotated[T, m1, m2]` → { inner: 'T', metadata: ['m1', 'm2'] }; otherwise null. */
function splitAnnotated(annotation) {
    const m = /^(?:typing\s*\.\s*|typing_extensions\s*\.\s*)?Annotated\s*\[/.exec(annotation);
    if (!m)
        return null;
    const open = m[0].length - 1;
    const close = closeBracket(annotation, open);
    if (close < 0)
        return null;
    const parts = splitTopLevel(annotation.slice(open + 1, close), ',').map(p => p.text.trim()).filter(Boolean);
    if (parts.length === 0)
        return null;
    return { inner: parts[0], metadata: parts.slice(1) };
}
/**
 * The FastAPI marker a `Query(...)`-style expression names, if any: a name
 * imported from `fastapi` / `fastapi.params`, or `<module>.Query(...)` on a
 * name bound to one of those modules.
 */
function markerOf(expr, names) {
    const m = /^((?:[\p{L}_][\p{L}\p{N}_]*\s*\.\s*)*)([A-Z]\w*)\s*\(/u.exec(expr.trim());
    if (!m)
        return undefined;
    if (m[1] !== '') {
        // `fa.Query(...)`, `fastapi.params.Query(...)`.
        const q = m[1].replace(/\s+/g, '').replace(/\.$/, '');
        const bound = names.modules.has(q) || (q.endsWith('.params') && names.modules.has(q.slice(0, -'.params'.length)));
        return bound && Object.hasOwn(FASTAPI_MARKERS, m[2]) ? m[2] : undefined;
    }
    const local = names.local.get(m[2]);
    if (local)
        return local;
    return names.star && Object.hasOwn(FASTAPI_MARKERS, m[2]) ? m[2] : undefined;
}
/** Peel `Optional[T]`, `T | None`, `Union[T, None]`, `list[T]`, `List[T]` down to the base names. */
function baseTypeNames(annotation) {
    const t = annotation.trim();
    if (t === '')
        return [];
    const union = splitTopLevel(t, '|');
    if (union.length > 1)
        return union.flatMap(u => baseTypeNames(u.text));
    const generic = /^(?:typing\s*\.\s*)?(Optional|Union|List|list|Set|set|Sequence|FrozenSet|frozenset|Tuple|tuple)\s*\[/.exec(t);
    if (generic) {
        const open = generic[0].length - 1;
        const close = closeBracket(t, open);
        if (close > 0) {
            return splitTopLevel(t.slice(open + 1, close), ',').flatMap(p => baseTypeNames(p.text));
        }
    }
    return [t.replace(/^["']|["']$/g, '')];
}
/** Last dotted segment: `fastapi.Request` → `Request`. */
const lastSegment = (name) => name.split('.').pop().trim();
/** Classes this file declares as Pydantic models (`class Item(BaseModel):`). */
function pydanticModels(code) {
    const models = new Set();
    const re = /^[ \t]*class\s+([\p{L}_][\p{L}\p{N}_]*)\s*\(([^)]*)\)\s*:/gmu;
    const declared = [];
    for (const m of code.matchAll(re)) {
        declared.push([m[1], m[2].split(',').map(b => lastSegment(b.trim()))]);
    }
    // Fixed point so `class B(A)` with `class A(BaseModel)` counts as well.
    let changed = true;
    while (changed) {
        changed = false;
        for (const [name, bases] of declared) {
            if (models.has(name))
                continue;
            if (bases.some(b => b === 'BaseModel' || models.has(b))) {
                models.add(name);
                changed = true;
            }
        }
    }
    return models;
}
/**
 * Source type for one FastAPI parameter, or null when it is not request
 * input. `route` is true when the function is a route handler of a FastAPI
 * app or router in this file.
 */
function fastApiParamSource(p, route, ctx) {
    if (p.special)
        return null;
    if (p.name === 'self' || p.name === 'cls')
        return null;
    let annotation = p.annotation;
    let marker;
    const annotated = splitAnnotated(annotation);
    if (annotated) {
        if (annotated.metadata.some(md => FASTAPI_INJECTION_MARKER_RE.test(md)))
            return null;
        for (const md of annotated.metadata) {
            marker = markerOf(md, ctx.markers);
            if (marker)
                break;
        }
        annotation = annotated.inner;
    }
    if (FASTAPI_INJECTION_MARKER_RE.test(p.defaultValue))
        return null;
    if (!marker && p.defaultValue)
        marker = markerOf(p.defaultValue, ctx.markers);
    // Outside a route only a marker binds the parameter to the request.
    if (!marker && !route)
        return null;
    const rawBases = baseTypeNames(annotation);
    const bases = rawBases.map(typeHead);
    if (bases.some(b => FASTAPI_FRAMEWORK_TYPES.has(b)))
        return null;
    // `item_id: int`, `when: date`, `kind: Color` (an Enum), `mode: Literal['a', 'b']`:
    // Pydantic has converted the value before the handler runs.
    if (isNonTextAnnotation(rawBases, ctx.enums))
        return null;
    const models = ctx.models;
    const isUpload = bases.some(b => b === 'UploadFile');
    if (marker)
        return isUpload ? 'file_input' : FASTAPI_MARKERS[marker];
    if (isUpload)
        return 'file_input';
    // No marker: scalars come from the path or query string, a model from the
    // JSON body.
    if (bases.length > 0 && bases.every(b => !SCALAR_TYPE_RE.test(b)) &&
        bases.some(b => models.has(b) || /^[A-Z]/.test(b))) {
        return 'http_body';
    }
    return 'http_param';
}
function findFastApiFunctions(code, lines, types) {
    if (!FASTAPI_IMPORT_RE.test(code))
        return [];
    const receivers = fastApiReceivers(code);
    const ctx = { markers: fastApiMarkerNames(code), models: pydanticModels(code), enums: enumClasses(code) };
    const out = [];
    for (const method of allFunctions(types)) {
        const route = method.annotations.some(a => {
            const m = FASTAPI_ROUTE_DECORATOR_RE.exec(a);
            return !!m && receivers.has(m[1]);
        });
        const sig = readSignature(lines, method.start_line);
        if (!sig)
            continue;
        const sources = [];
        for (const p of sig.params) {
            const type = fastApiParamSource(p, route, ctx);
            if (!type)
                continue;
            sources.push(paramSource(type, `${FASTAPI_LOCATION} '${p.name}' in ${method.name}`, p, method, sig));
        }
        if (route || sources.length > 0)
            out.push({ method, handler: route, sources });
    }
    return out;
}
// ---------------------------------------------------------------------------
// webargs
// ---------------------------------------------------------------------------
/**
 * `from webargs[.x] import ...` / `from flask_apispec[.x] import ...` (also
 * parenthesised, multi-line) and `import webargs` / `import flask_apispec`.
 * flask-apispec's `use_kwargs` / `use_args` wrap the webargs ones with the
 * same `location=` argument and default.
 */
const WEBARGS_FROM_IMPORT_RE = /^[ \t]*from[ \t]+(?:webargs|flask_apispec)(?:\.[\w.]+)?[ \t]+import[ \t]+(\([^)]*\)|[^\n#]*)/gm;
const WEBARGS_MODULE_IMPORT_RE = /^[ \t]*import[ \t]+(?:webargs|flask_apispec)\b/m;
const WEBARGS_DECORATOR_NAMES = new Set(['use_kwargs', 'use_args']);
/** `@<name>(...)` or `@<receiver>.<name>(...)`; group 1 = receiver chain, group 2 = name. */
const WEBARGS_DECORATOR_RE = /^\s*((?:[\p{L}_][\p{L}\p{N}_]*\s*\.\s*)*)([\p{L}_][\p{L}\p{N}_]*)\s*\(/u;
/**
 * The webargs / flask-apispec decorators this file can name. `bare` maps a
 * local name (the imported one or its `as` alias) to `use_kwargs` /
 * `use_args`; `module` is true when either package is imported at all, which
 * is what an attribute form (`@parser.use_args(...)`) needs.
 */
function webargsDecorators(code) {
    const bare = new Map();
    let module = WEBARGS_MODULE_IMPORT_RE.test(code);
    for (const m of code.matchAll(WEBARGS_FROM_IMPORT_RE)) {
        module = true;
        const list = m[1].replace(/^\(|\)$/g, '').replace(/#[^\n]*/g, '');
        for (const item of list.split(',')) {
            // `name` or `name as alias`.
            const [name, alias] = nameAndAlias(item);
            if (name === '*') {
                for (const d of WEBARGS_DECORATOR_NAMES)
                    bare.set(d, d);
                continue;
            }
            if (!WEBARGS_DECORATOR_NAMES.has(name))
                continue;
            const local = alias ?? name;
            if (/^[\p{L}_][\p{L}\p{N}_]*$/u.test(local))
                bare.set(local, name);
        }
    }
    return { bare, module };
}
/** The handler's own request / view objects, passed positionally ahead of the parsed values. */
const WEBARGS_NON_INPUT = new Set(['self', 'cls', 'request', 'req']);
/** webargs `location=` → source type. The webargs default location is the JSON body. */
const WEBARGS_LOCATIONS = {
    json: 'http_body',
    json_or_form: 'http_body',
    form: 'http_param',
    query: 'http_param',
    querystring: 'http_param',
    headers: 'http_header',
    cookies: 'http_cookie',
    files: 'file_input',
    view_args: 'http_param',
    match_info: 'http_param',
    path: 'http_param',
};
/** marshmallow / webargs fields whose parsed value is not a string. */
const NON_TEXT_FIELD_RE = /^\s*(?:[\p{L}_][\p{L}\p{N}_]*\s*\.\s*)?fields\s*\.\s*(?:Int|Integer|Float|Decimal|Number|Bool|Boolean|UUID|Date|DateTime|NaiveDateTime|AwareDateTime|Time|TimeDelta)\s*\(/u;
/** A route decorator: `@app.route(...)`, `@bp.get(...)`, `@blueprint.route(...)`. */
const ROUTE_DECORATOR_RE = /^\s*(?:[\p{L}_][\p{L}\p{N}_]*\s*\.\s*)+(?:route|get|post|put|patch|delete)\s*\(\s*(?:rule\s*=\s*)?[rRuU]?(['"])(.*?)\1/u;
/** Names of the `<name>` / `<converter:name>` placeholders in the route decorators of a view. */
function routePlaceholders(annotations) {
    const names = new Set();
    for (const a of annotations) {
        const m = ROUTE_DECORATOR_RE.exec(a);
        if (!m)
            continue;
        for (const ph of m[2].matchAll(/<(?:[\p{L}_][\p{L}\p{N}_]*(?:\([^)>]*\))?:)?([\p{L}_][\p{L}\p{N}_]*)>/gu))
            names.add(ph[1]);
    }
    return names;
}
function findWebargsFunctions(code, lines, types) {
    const known = webargsDecorators(code);
    if (!known.module)
        return [];
    const out = [];
    const views = pythonClassViewTypes(types, code);
    for (const method of allFunctions(types)) {
        const decorators = [];
        for (const a of method.annotations) {
            const m = WEBARGS_DECORATOR_RE.exec(a);
            if (!m)
                continue;
            // A bare name must be one this file imported from webargs / flask-apispec;
            // an attribute form (`parser.use_args`) is the webargs parser method.
            const kind = m[1] ? (WEBARGS_DECORATOR_NAMES.has(m[2]) ? m[2] : undefined) : known.bare.get(m[2]);
            if (kind)
                decorators.push({ text: a, open: m[0].length - 1, kind });
        }
        if (decorators.length === 0)
            continue;
        const sig = readSignature(lines, method.start_line);
        if (!sig)
            continue;
        // Names a literal `use_kwargs({...})` binds; null = any parameter.
        let kwargNames = new Set();
        let type = 'http_body';
        let bindsKwargs = false;
        for (const d of decorators) {
            const open = d.open;
            const close = closeBracket(d.text, open);
            const args = close > 0 ? splitTopLevel(d.text.slice(open + 1, close), ',').map(a => a.text.trim()) : [];
            // `location='query'`, or flask-apispec's older `locations=('query',)`.
            const loc = args
                .map(a => /^location\s*=\s*(['"])(\w+)\1$/.exec(a) ?? /^locations\s*=\s*[([]\s*(['"])(\w+)\1/.exec(a))
                .find(x => x);
            if (loc && Object.hasOwn(WEBARGS_LOCATIONS, loc[2]))
                type = WEBARGS_LOCATIONS[loc[2]];
            if (d.kind === 'use_kwargs')
                bindsKwargs = true;
            const first = args[0] ?? '';
            if (d.kind === 'use_kwargs' && first.startsWith('{') && kwargNames) {
                for (const entry of splitTopLevel(first.slice(1, -1), ',')) {
                    const key = /^\s*(['"])([\p{L}_][\p{L}\p{N}_]*)\1\s*:/u.exec(entry.text);
                    if (!key)
                        continue;
                    // The parser converts a numeric, boolean, UUID or date field before
                    // the view sees it: that value cannot carry injected text.
                    if (NON_TEXT_FIELD_RE.test(entry.text.slice(key[0].length)))
                        continue;
                    kwargNames.add(key[2]);
                }
            }
            else {
                kwargNames = null;
            }
        }
        const routeNames = routePlaceholders(method.annotations);
        // A class-based view's verb method gets the URL rule's variables as its
        // other parameters.
        const urlParams = isPythonClassViewMethod(method, views);
        const sources = [];
        for (const p of sig.params) {
            if (p.special) {
                // `use_kwargs(...)` hands every parsed value to `**kwargs`.
                if (p.doubleStar && bindsKwargs && p.name) {
                    sources.push(paramSource(type, `${WEBARGS_LOCATION} '${p.name}' in ${method.name}`, p, method, sig));
                }
                continue;
            }
            if (WEBARGS_NON_INPUT.has(p.name))
                continue;
            if (kwargNames && !kwargNames.has(p.name)) {
                if (routeNames.has(p.name) || (urlParams && !p.defaultValue)) {
                    sources.push(paramSource('http_param', `${WEBARGS_LOCATION} '${p.name}' in ${method.name}`, p, method, sig));
                }
                continue;
            }
            sources.push(paramSource(type, `${WEBARGS_LOCATION} '${p.name}' in ${method.name}`, p, method, sig));
        }
        out.push({ method, handler: true, sources });
    }
    return out;
}
// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------
const FASTAPI_LOCATION = 'FastAPI parameter';
const WEBARGS_LOCATION = 'webargs parameter';
/**
 * Names of the catch-all `**kwargs` parameters of the function whose `def` is
 * on 1-based `defLine`. Empty when there is none or the signature cannot be read.
 */
export function pythonCatchAllParams(lines, defLine) {
    const sig = readSignature(lines, defLine);
    if (!sig)
        return [];
    return sig.params.filter(p => p.doubleStar && p.name).map(p => p.name);
}
/**
 * True for a source this module emitted. Such a source names exactly one
 * parameter (`variable`); the other parameters on its signature line —
 * `request`, a `Depends(...)` value — must not share its seed.
 */
export function isPythonWebParamSource(source) {
    const loc = source.location ?? '';
    return source.variable !== undefined &&
        (loc.startsWith(`${FASTAPI_LOCATION} '`) || loc.startsWith(`${WEBARGS_LOCATION} '`));
}
function* allFunctions(types) {
    for (const t of types)
        for (const m of t.methods)
            yield m;
}
function paramSource(type, location, p, method, sig) {
    const line = method.parameters.find(mp => mp.name === p.name)?.line
        ?? lineOfOffset(sig.text, p.offset, sig.startLine);
    return {
        type,
        location,
        severity: 'high',
        line,
        confidence: 0.95,
        variable: p.name,
        in_method: method.name,
    };
}
/**
 * FastAPI route handlers, functions with FastAPI parameter markers, and
 * webargs-decorated views in one Python file.
 */
export function findPythonWebFunctions(code, types) {
    const lines = code.split('\n');
    return [
        ...findFastApiFunctions(code, lines, types),
        ...findWebargsFunctions(code, lines, types),
    ];
}
/**
 * Parameter sources for FastAPI route handlers and webargs-decorated views in
 * one Python file. See the module comment for what counts.
 */
export function findPythonWebParamSources(code, types) {
    return findPythonWebFunctions(code, types).flatMap(f => f.sources);
}
//# sourceMappingURL=python-web-params.js.map