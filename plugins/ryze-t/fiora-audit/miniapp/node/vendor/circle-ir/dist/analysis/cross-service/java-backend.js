import { lineOf, literalString, nodesWithin, beanProperty } from './syntax.js';
import { joinSegments } from './paths.js';
import { asText, fieldsOf, isTainted, member, merge, mergeAll, withHop, withPrefix } from './value.js';
import { emptyFacts } from './types.js';
const INTERFACE = /\binterface\s+(\w+)/g;
const RECORD = /\brecord\s+(\w+)/g;
/** The text after a declaration's name up to `stop` (`{` for an interface head, `)` for a record header). */
function headAfter(code, from, stop) {
    const end = code.indexOf(stop, from);
    return end < 0 || end - from > 2000 ? null : code.slice(from, end);
}
export function buildJavaIndex(entries) {
    const classes = new Map();
    const repoEntity = new Map();
    for (const { file, ir, code } of entries) {
        for (const t of ir.types ?? []) {
            const fields = new Map();
            for (const f of t.fields ?? [])
                fields.set(f.name, { type: f.type ?? '', annotations: f.annotations ?? [], modifiers: f.modifiers ?? [] });
            const methods = new Map();
            for (const m of t.methods ?? [])
                methods.set(m.name, { returnType: m.return_type ?? null });
            classes.set(t.name, {
                name: t.name, file, kind: t.kind, extends: t.extends ?? null,
                annotations: t.annotations ?? [], fields, methods,
            });
        }
        for (const m of code.matchAll(INTERFACE)) {
            const head = headAfter(code, (m.index ?? 0) + m[0].length, '{');
            const ext = head?.split(/\bextends\b/)[1];
            if (!ext)
                continue;
            // `extends JpaRepository<Item, Long>`, `extends org.x.CrudRepository<Item, Long>, Other`
            for (const base of splitTopLevel(ext)) {
                const lt = base.indexOf('<');
                if (lt < 0)
                    continue;
                const name = base.slice(0, lt).trim().split('.').pop() ?? '';
                const first = splitTopLevel(base.slice(lt + 1))[0]?.trim().split('.').pop() ?? '';
                if (/(?:Repository|Repo|Dao)$/.test(name) && /^\w+$/.test(first)) {
                    repoEntity.set(m[1], first);
                    break;
                }
            }
        }
        for (const m of code.matchAll(RECORD)) {
            const after = (m.index ?? 0) + m[0].length;
            const open = code.indexOf('(', after);
            if (open < 0 || /[{;=]/.test(code.slice(after, open)))
                continue;
            const header = headAfter(code, open + 1, ')');
            if (header === null)
                continue;
            const components = [];
            for (const part of splitTopLevel(header)) {
                const tokens = part.replace(/@\w+(?:\([^)]*\))?/g, ' ').trim().split(/\s/).filter(Boolean);
                const name = tokens.pop();
                if (name && /^\w+$/.test(name) && tokens.length > 0)
                    components.push({ type: tokens.join(' '), name });
            }
            const existing = classes.get(m[1]);
            if (existing)
                existing.components = components;
            else
                classes.set(m[1], { name: m[1], file, kind: 'record', extends: null, annotations: [], fields: new Map(), methods: new Map(), components });
        }
    }
    return { classes, repoEntity };
}
function splitTopLevel(s) {
    const out = [];
    let depth = 0;
    let cur = '';
    for (const c of s) {
        if (c === '<')
            depth++;
        else if (c === '>')
            depth--;
        if (depth < 0)
            break;
        if (c === ',' && depth === 0) {
            out.push(cur);
            cur = '';
        }
        else
            cur += c;
    }
    if (cur.trim())
        out.push(cur);
    return out;
}
const PERSISTENCE = /^(?:Entity|Document|Table|Node|RedisHash|Embeddable|MappedSuperclass|Container)\b/;
/** Whether `cls` is a persistence entity (`@Entity`, `@Document`, ...). */
function isEntity(cls, index) {
    return index.classes.get(cls)?.annotations.some(a => PERSISTENCE.test(a)) === true;
}
const TEXT_TYPE = /^(?:String|CharSequence|char\[\]|String\[\]|(?:List|Set|Collection|Optional|Iterable)<\s*String\s*>)$/;
/** Whether a Java type spells text a value of which can carry markup. */
export function isTextType(t) {
    return !!t && TEXT_TYPE.test(t.trim());
}
const NUMERIC_TYPE = /^(?:int|long|short|byte|double|float|boolean|char|Integer|Long|Short|Byte|Double|Float|Boolean|BigDecimal|BigInteger|Number|UUID|LocalDate|LocalDateTime|Instant|Date|ZonedDateTime|OffsetDateTime|void|Void)$/;
/** The simple type names a type spells, outermost first (`ResponseEntity<List<Item>>` → three). */
function typeNames(t) {
    if (!t)
        return [];
    return t.match(/[A-Za-z_]\w*/g)?.map(n => n.replace(/^.*\./, '')) ?? [];
}
const CONTAINER = new Set(['List', 'Set', 'Collection', 'Iterable', 'Optional', 'Page', 'Slice', 'Stream', 'Flux', 'Mono', 'ResponseEntity', 'CompletableFuture', 'ArrayList', 'HashSet', 'LinkedList']);
/** The project class a type holds (`List<Product>` → `Product`), if any. */
export function elementClass(t, index) {
    return typeNames(t).find(n => !CONTAINER.has(n) && index.classes.has(n));
}
/**
 * Text fields a request can set on `cls`: through setters for form binding,
 * through setters, getters (Jackson infers the mutator) or public fields for
 * a JSON body. Returns their JSON names.
 */
export function bindableTextFields(cls, index, json, depth = 0) {
    const c = index.classes.get(cls);
    if (!c || depth > 3)
        return [];
    if (c.components)
        return c.components.filter(p => isTextType(p.type)).map(p => p.name);
    const lombokSetter = c.annotations.some(a => /^(?:Data|Setter)\b/.test(a));
    const lombokGetter = c.annotations.some(a => /^(?:Data|Getter|Value)\b/.test(a));
    const out = [];
    for (const [name, f] of c.fields) {
        if (!isTextType(f.type) || f.modifiers.includes('static'))
            continue;
        const cap = name.charAt(0).toUpperCase() + name.slice(1);
        const jsonName = /^JsonProperty\(\s*(?:value\s*=\s*)?"([^"]+)"/.exec(f.annotations.find(a => a.startsWith('JsonProperty')) ?? '')?.[1];
        const settable = !f.modifiers.includes('final') && (c.methods.has('set' + cap) || lombokSetter || f.annotations.some(a => a.startsWith('Setter')) || f.modifiers.includes('public'));
        const jsonSettable = json && (settable || c.methods.has('get' + cap) || lombokGetter || jsonName !== undefined);
        if (settable || jsonSettable)
            out.push(jsonName ?? name);
    }
    if (c.extends)
        out.push(...bindableTextFields(c.extends.split('<')[0], index, json, depth + 1));
    return out;
}
// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------
const MAPPINGS = {
    GetMapping: 'GET', PostMapping: 'POST', PutMapping: 'PUT', DeleteMapping: 'DELETE', PatchMapping: 'PATCH', RequestMapping: null,
};
const PARAM_SOURCES = {
    RequestParam: 'http_param', PathVariable: 'http_path', RequestHeader: 'http_header', CookieValue: 'http_cookie',
    MatrixVariable: 'http_param', RequestPart: 'http_body', RequestBody: 'http_body', ModelAttribute: 'http_param',
};
const NOT_BOUND_TYPES = /^(?:Model|ModelMap|ModelAndView|BindingResult|Errors|Principal|Authentication|HttpSession|Locale|TimeZone|ZoneId|RedirectAttributes|HttpServletResponse|ServletResponse|SessionStatus|UriComponentsBuilder|Pageable|Sort|HttpEntity|HttpHeaders|InputStream|OutputStream|Writer|Reader)\b/;
const REQUEST_TYPES = /^(?:HttpServletRequest|ServletRequest|WebRequest|NativeWebRequest|ServerHttpRequest|MultipartHttpServletRequest|MultipartFile|Part)\b/;
const SAVE_METHOD = /^(?:save|saveAndFlush|saveAll|saveAllAndFlush|persist|merge|insert|create|store|upsert|add|update|put)\w*$/;
const READ_METHOD = /^(?:find|get|list|search|load|fetch|read|query|all|select|retrieve|lookup|stream)\w*$/;
const INHERITED_READS = new Set(['findAll', 'findById', 'getById', 'getReferenceById', 'getOne', 'findAllById', 'findOne', 'findBy']);
const CLEAN_METHODS = new Set([
    'length', 'size', 'isEmpty', 'isBlank', 'equals', 'equalsIgnoreCase', 'contains', 'containsKey', 'startsWith', 'endsWith',
    'compareTo', 'hashCode', 'indexOf', 'lastIndexOf', 'matches', 'count', 'isPresent', 'longValue', 'intValue', 'getId',
    'getSize', 'hasErrors', 'parseInt', 'parseLong', 'parseDouble', 'parseBoolean', 'valueOf', 'fromString', 'getContentType',
    'htmlEscape', 'escapeHtml4', 'escapeHtml3', 'escapeXml10', 'escapeXml11', 'escapeEcmaScript', 'forHtml', 'forHtmlContent',
    'forHtmlAttribute', 'encodeForHTML', 'encodeForHTMLAttribute', 'clean', 'sanitize', 'encode', 'getStatusCode', 'exists',
    'existsById', 'deleteById', 'delete', 'count',
]);
const PASS_THROUGH = new Set([
    'ok', 'body', 'of', 'ofNullable', 'orElse', 'orElseThrow', 'orElseGet', 'get', 'join', 'format', 'formatted', 'concat',
    'trim', 'strip', 'toLowerCase', 'toUpperCase', 'replace', 'replaceAll', 'substring', 'toString', 'valueOf', 'asList',
    'singletonList', 'singleton', 'unmodifiableList', 'copyOf', 'stream', 'toList', 'collect', 'filter', 'sorted', 'limit',
    'status', 'created', 'accepted', 'just', 'append', 'repeat', 'intern', 'block', 'getBody',
]);
function hopAt(ctx, n, variable = '') {
    const line = lineOf(n);
    return { file: ctx.file, method: ctx.method, line, code: (ctx.lines[line - 1] ?? '').trim(), variable };
}
function originAt(ctx, n, type) {
    const line = lineOf(n);
    return { file: ctx.file, line, code: (ctx.lines[line - 1] ?? '').trim(), type, hops: [] };
}
function annotationsOf(n) {
    const mods = n.namedChildren.find(c => c.type === 'modifiers');
    if (!mods)
        return [];
    return mods.namedChildren
        .filter(c => c.type === 'annotation' || c.type === 'marker_annotation')
        .map(c => ({ name: (c.childForFieldName('name')?.text ?? '').replace(/^.*\./, ''), args: c.childForFieldName('arguments') }));
}
/** Path strings of a mapping annotation (`value`/`path`, a positional string or an array). */
function mappingPaths(args) {
    if (!args)
        return [''];
    const fromValue = (v) => {
        if (v.type === 'element_value_array_initializer')
            return v.namedChildren.map(literalString).filter((s) => s !== null);
        const s = literalString(v);
        return s !== null ? [s] : [];
    };
    for (const a of args.namedChildren) {
        if (a.type === 'element_value_pair') {
            const key = a.childForFieldName('key')?.text;
            const value = a.childForFieldName('value');
            if ((key === 'value' || key === 'path') && value) {
                const p = fromValue(value);
                if (p.length > 0)
                    return p;
            }
        }
        else {
            const p = fromValue(a);
            if (p.length > 0)
                return p;
        }
    }
    return [''];
}
function mappingMethods(name, args) {
    const fixed = MAPPINGS[name];
    if (fixed)
        return new Set([fixed]);
    if (!args)
        return null;
    for (const a of args.namedChildren) {
        if (a.type === 'element_value_pair' && a.childForFieldName('key')?.text === 'method') {
            const found = a.childForFieldName('value')?.text.match(/\b(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\b/g);
            if (found && found.length > 0)
                return new Set(found);
        }
    }
    return null;
}
/** Analyse one Java file: Spring routes, saves, and view models. */
export function analyzeJavaFile(file, root, lines, index) {
    const facts = emptyFacts();
    const classes = nodesWithin(root, () => false).filter(n => n.type === 'class_declaration');
    for (const cls of classes) {
        const classAnn = annotationsOf(cls);
        const isController = classAnn.some(a => a.name === 'RestController' || a.name === 'Controller');
        const body = cls.childForFieldName('body');
        if (!body)
            continue;
        const methods = body.namedChildren
            .filter(c => c.type === 'method_declaration')
            .map(m => ({
            node: m,
            name: m.childForFieldName('name')?.text ?? '',
            returnType: m.childForFieldName('type')?.text ?? '',
            annotations: annotationsOf(m),
        }));
        const hasMapping = methods.some(m => m.annotations.some(a => a.name in MAPPINGS));
        const classFields = new Map();
        for (const f of body.namedChildren.filter(c => c.type === 'field_declaration')) {
            const type = f.childForFieldName('type')?.text ?? '';
            for (const d of f.namedChildren.filter(c => c.type === 'variable_declarator')) {
                const n = d.childForFieldName('name')?.text;
                if (n)
                    classFields.set(n, type);
            }
        }
        // Constructor-injected dependencies without a field declaration (records, Lombok) still type their names.
        for (const ctor of body.namedChildren.filter(c => c.type === 'constructor_declaration')) {
            for (const p of ctor.childForFieldName('parameters')?.namedChildren ?? []) {
                const n = p.childForFieldName('name')?.text;
                const t = p.childForFieldName('type')?.text;
                if (n && t && !classFields.has(n))
                    classFields.set(n, t);
            }
        }
        const rest = classAnn.some(a => a.name === 'RestController' || a.name === 'ResponseBody');
        const prefixes = mappingPaths(classAnn.find(a => a.name === 'RequestMapping')?.args ?? null);
        for (const m of methods) {
            const mapping = m.annotations.find(a => a.name in MAPPINGS);
            const ctx = { file, lines, index, classFields, method: m.name };
            const evalResult = evalHandler(m, ctx, !!mapping && (isController || hasMapping));
            facts.writes.push(...evalResult.writes);
            if (!mapping || !(isController || hasMapping))
                continue;
            const json = rest || m.annotations.some(a => a.name === 'ResponseBody') || /^(?:ResponseEntity|HttpEntity)\b/.test(m.returnType);
            const methodsSet = mappingMethods(mapping.name, mapping.args);
            if (json) {
                for (const pre of prefixes) {
                    for (const p of mappingPaths(mapping.args)) {
                        facts.routes.push({
                            methods: methodsSet,
                            segments: joinSegments(pre, p),
                            file,
                            line: lineOf(m.node.childForFieldName('name') ?? m.node),
                            handler: m.name,
                            response: evalResult.response,
                            responseLine: evalResult.responseLine || lineOf(m.node),
                        });
                    }
                }
            }
            else if (evalResult.views.length > 0) {
                for (const view of evalResult.views)
                    facts.views.push({ view, attrs: evalResult.attrs });
            }
        }
    }
    return facts;
}
function evalHandler(m, ctx, isHandler) {
    const env = new Map();
    const types = new Map();
    const params = m.node.childForFieldName('parameters')?.namedChildren ?? [];
    for (const p of params) {
        const name = p.childForFieldName('name')?.text;
        const type = (p.childForFieldName('type')?.text ?? '').trim();
        if (!name)
            continue;
        types.set(name, type);
        env.set(name, null);
        if (!isHandler)
            continue;
        const ann = annotationsOf(p);
        const bindAnn = ann.find(a => a.name in PARAM_SOURCES);
        const valid = ann.some(a => a.name === 'Valid' || a.name === 'Validated');
        env.set(name, paramValue(p, name, type, bindAnn?.name, valid, ctx));
    }
    const result = { response: null, responseLine: 0, writes: [], views: [], attrs: new Map() };
    const body = m.node.childForFieldName('body');
    if (!body)
        return result;
    const ev = new JavaEval(ctx, env, types);
    const nodes = nodesWithin(body, n => n.type === 'lambda_expression' || n.type === 'class_body');
    for (let pass = 0; pass < 2; pass++) {
        const last = pass === 1;
        for (const n of nodes) {
            switch (n.type) {
                case 'local_variable_declaration': {
                    const type = n.childForFieldName('type')?.text ?? '';
                    for (const d of n.namedChildren.filter(c => c.type === 'variable_declarator')) {
                        const name = d.childForFieldName('name')?.text;
                        const value = d.childForFieldName('value');
                        if (!name)
                            continue;
                        if (type !== 'var')
                            types.set(name, type);
                        else if (value?.type === 'object_creation_expression')
                            types.set(name, value.childForFieldName('type')?.text ?? '');
                        if (value)
                            env.set(name, merge(last ? env.get(name) : null, ev.eval(value)));
                        else if (!env.has(name))
                            env.set(name, null);
                    }
                    break;
                }
                case 'enhanced_for_statement': {
                    const name = n.childForFieldName('name')?.text;
                    const value = n.childForFieldName('value');
                    if (name && value) {
                        types.set(name, n.childForFieldName('type')?.text ?? '');
                        env.set(name, ev.eval(value));
                    }
                    break;
                }
                case 'assignment_expression': {
                    const left = n.childForFieldName('left');
                    const right = n.childForFieldName('right');
                    if (!left || !right)
                        break;
                    if (left.type === 'identifier')
                        env.set(left.text, merge(env.get(left.text), ev.eval(right)));
                    else if (left.type === 'field_access') {
                        const obj = left.childForFieldName('object');
                        const f = left.childForFieldName('field')?.text;
                        if (obj?.type === 'identifier' && f)
                            ev.setField(obj.text, f, right, n);
                    }
                    break;
                }
                case 'method_invocation':
                    if (last)
                        ev.sideEffects(n, result);
                    else
                        ev.setterEffect(n);
                    break;
                case 'object_creation_expression': {
                    // `new ModelAndView("view")`, `new ModelAndView("view", "name", value)`
                    if (!last || !/^ModelAndView\b/.test(n.childForFieldName('type')?.text ?? ''))
                        break;
                    const args = n.childForFieldName('arguments')?.namedChildren ?? [];
                    const view = literalString(args[0]);
                    if (view !== null)
                        result.views.push(view);
                    const name = literalString(args[1]);
                    if (name !== null && args[2]) {
                        const line = lineOf(n);
                        result.attrs.set(name, { value: ev.eval(args[2]), file: ctx.file, line, code: (ctx.lines[line - 1] ?? '').trim(), method: ctx.method });
                    }
                    break;
                }
                case 'return_statement': {
                    if (!last)
                        break;
                    const e = n.namedChildren[0];
                    if (!e)
                        break;
                    const lit = literalString(e);
                    if (lit !== null)
                        result.views.push(lit);
                    else if (e.type === 'ternary_expression') {
                        for (const b of [e.childForFieldName('consequence'), e.childForFieldName('alternative')]) {
                            const s = literalString(b);
                            if (s !== null)
                                result.views.push(s);
                        }
                    }
                    const v = ev.eval(e, m.returnType);
                    if (v) {
                        result.response = merge(result.response, withHop(v, hopAt(ctx, n)));
                        result.responseLine ||= lineOf(n);
                    }
                    break;
                }
            }
        }
    }
    result.views = [...new Set(result.views.filter(v => !/^(?:redirect|forward):/.test(v)))];
    if (m.returnType && NUMERIC_TYPE.test(m.returnType))
        result.response = null;
    return result;
}
function paramValue(p, name, type, bind, valid, ctx) {
    const t = type.replace(/^final\s+/, '');
    if (NOT_BOUND_TYPES.test(t))
        return null;
    if (NUMERIC_TYPE.test(t))
        return null;
    const nameNode = p.childForFieldName('name') ?? p;
    if (REQUEST_TYPES.test(t))
        return { whole: originAt(ctx, nameNode, 'http_param') };
    const cls = elementClass(t, ctx.index);
    const sourceType = bind ? PARAM_SOURCES[bind] : 'http_param';
    if (cls && !isTextType(t)) {
        // An object parameter is bound field by field: @RequestBody through
        // Jackson, anything else (@ModelAttribute, @Valid, no annotation) by the
        // data binder through its setters.
        const json = bind === 'RequestBody';
        const names = bindableTextFields(cls, ctx.index, json);
        return fieldsOf(names, originAt(ctx, nameNode, json ? 'http_body' : 'http_param'));
    }
    if (bind || valid || isTextType(t) || /^(?:Map|MultiValueMap|Object|JsonNode)\b/.test(t)) {
        return { whole: originAt(ctx, nameNode, sourceType) };
    }
    return null;
}
class JavaEval {
    ctx;
    env;
    types;
    constructor(ctx, env, types) {
        this.ctx = ctx;
        this.env = env;
        this.types = types;
    }
    /** Whether `n` names a request-object parameter (`HttpServletRequest`, `MultipartFile`). */
    isRequest(n) {
        return n?.type === 'identifier' && REQUEST_TYPES.test(this.types.get(n.text) ?? '') && this.env.get(n.text)?.whole !== undefined;
    }
    typeOfReceiver(n) {
        if (!n)
            return undefined;
        if (n.type === 'identifier')
            return this.types.get(n.text) ?? this.ctx.classFields.get(n.text);
        if (n.type === 'field_access' && n.childForFieldName('object')?.type === 'this') {
            return this.ctx.classFields.get(n.childForFieldName('field')?.text ?? '');
        }
        return undefined;
    }
    /** The project class a value of `n` holds, from declarations. */
    typeOf(n) {
        if (n.type === 'identifier')
            return elementClass(this.types.get(n.text), this.ctx.index);
        if (n.type === 'object_creation_expression')
            return elementClass(n.childForFieldName('type')?.text, this.ctx.index);
        if (n.type === 'method_invocation') {
            const recvType = this.typeOfReceiver(n.childForFieldName('object'));
            const name = n.childForFieldName('name')?.text ?? '';
            if (recvType) {
                const rt = this.ctx.index.classes.get(typeNames(recvType)[0] ?? '')?.methods.get(name)?.returnType;
                const c = elementClass(rt, this.ctx.index);
                if (c)
                    return c;
                const repo = this.ctx.index.repoEntity.get(typeNames(recvType)[0] ?? '');
                if (repo)
                    return repo;
            }
        }
        return undefined;
    }
    setField(obj, field, valueNode, at) {
        const v = withPrefix(withHop(this.eval(valueNode), hopAt(this.ctx, at, obj)), leadingConstant(valueNode));
        const cur = this.env.get(obj) ?? null;
        const fields = new Map(cur?.fields ?? []);
        if (v && isTainted(v))
            fields.set(field.toLowerCase(), v);
        else
            fields.delete(field.toLowerCase());
        this.env.set(obj, { ...(cur ?? {}), fields });
    }
    setterEffect(n) {
        const obj = n.childForFieldName('object');
        const name = n.childForFieldName('name')?.text ?? '';
        const args = n.childForFieldName('arguments')?.namedChildren ?? [];
        const prop = beanProperty(name, 'set');
        if (obj?.type === 'identifier' && prop && args.length === 1 && this.types.has(obj.text)) {
            this.setField(obj.text, prop, args[0], n);
        }
    }
    sideEffects(n, result) {
        this.setterEffect(n);
        const obj = n.childForFieldName('object');
        const name = n.childForFieldName('name')?.text ?? '';
        const args = n.childForFieldName('arguments')?.namedChildren ?? [];
        const recvType = this.typeOfReceiver(obj) ?? '';
        if (SAVE_METHOD.test(name) && obj && args.length >= 1 && !/^(?:List|Set|Map|Collection|Model|ModelMap|ModelAndView|StringBuilder|HttpHeaders)\b/.test(recvType)) {
            for (const a of args) {
                const cls = this.typeOf(a);
                const v = this.eval(a);
                if (cls && v && isTainted(v)) {
                    result.writes.push({ key: 'java:' + cls, value: withHop(v, hopAt(this.ctx, n)) });
                }
            }
        }
        const modelish = /^(?:Model|ModelMap|ExtendedModelMap|ModelAndView|RedirectAttributes)\b/.test(recvType) || obj?.text === 'model';
        if (modelish && /^(?:addAttribute|addObject|put|addAllAttributes)$/.test(name)) {
            const key = literalString(args[0]);
            if (key !== null && args.length >= 2) {
                result.attrs.set(key, { value: this.eval(args[1]), ...this.where(n) });
            }
            else if (args.length === 1 && name !== 'addAllAttributes') {
                const cls = this.typeOf(args[0]);
                const declared = args[0].type === 'identifier' ? this.types.get(args[0].text) ?? '' : '';
                if (cls) {
                    const plural = /^(?:List|Set|Collection|Iterable)\b/.test(declared);
                    const attr = cls.charAt(0).toLowerCase() + cls.slice(1) + (plural ? 'List' : '');
                    result.attrs.set(attr, { value: this.eval(args[0]), ...this.where(n) });
                }
            }
        }
        if (/ModelAndView/.test(recvType) && name === 'setViewName') {
            const v = literalString(args[0]);
            if (v !== null)
                result.views.push(v);
        }
    }
    where(n) {
        const line = lineOf(n);
        return { file: this.ctx.file, line, code: (this.ctx.lines[line - 1] ?? '').trim(), method: this.ctx.method };
    }
    eval(n, expectType) {
        if (!n)
            return null;
        switch (n.type) {
            case 'identifier':
                if (this.env.has(n.text))
                    return this.env.get(n.text) ?? null;
                // A class field or another name the handler does not bind: unknown, unless a constant.
                return /^[A-Z][A-Z0-9_]*$/.test(n.text) ? null : { opaque: true };
            case 'parenthesized_expression':
                return this.eval(n.namedChildren[0], expectType);
            case 'cast_expression':
                return this.eval(n.childForFieldName('value'), expectType);
            case 'ternary_expression':
                return merge(this.eval(n.childForFieldName('consequence'), expectType), this.eval(n.childForFieldName('alternative'), expectType));
            case 'binary_expression': {
                const op = n.children.find(c => !c.isNamed)?.text ?? '';
                if (op !== '+')
                    return null;
                return asText(merge(this.eval(n.childForFieldName('left')), this.eval(n.childForFieldName('right'))));
            }
            case 'field_access': {
                const obj = n.childForFieldName('object');
                const f = n.childForFieldName('field')?.text ?? '';
                if (obj?.type === 'this')
                    return null;
                return member(this.eval(obj), f);
            }
            case 'array_access':
                return this.eval(n.childForFieldName('array'));
            case 'object_creation_expression':
                return this.evalNew(n);
            case 'method_invocation':
                return this.evalCall(n, expectType);
            case 'array_creation_expression':
            case 'array_initializer':
                return mergeAll(n.namedChildren.map(c => this.eval(c)));
            default:
                return null;
        }
    }
    evalNew(n) {
        const type = n.childForFieldName('type')?.text ?? '';
        const args = n.childForFieldName('arguments')?.namedChildren ?? [];
        const values = args.map(a => this.eval(a));
        const cls = elementClass(type, this.ctx.index);
        if (cls && !/^(?:ResponseEntity|ModelAndView)\b/.test(type)) {
            // A constructor that takes request data: which field each argument sets is
            // not followed, so every text field of the entity counts as set from it.
            const origin = values.map(v => v?.whole).find(o => o !== undefined);
            return origin ? fieldsOf(bindableTextFields(cls, this.ctx.index, true).concat(this.ctx.index.classes.get(cls)?.components?.map(c => c.name) ?? []), origin) : null;
        }
        if (/^(?:ModelAndView)\b/.test(type))
            return null;
        return mergeAll(values);
    }
    evalCall(n, expectType) {
        const obj = n.childForFieldName('object');
        const name = n.childForFieldName('name')?.text ?? '';
        const args = n.childForFieldName('arguments')?.namedChildren ?? [];
        const objText = obj?.text ?? '';
        if (CLEAN_METHODS.has(name) && !(name === 'valueOf' && objText === 'String'))
            return null;
        if (/^(?:Integer|Long|Short|Byte|Double|Float|Boolean|UUID|Math|Objects|HtmlUtils|StringEscapeUtils|Encode|ESAPI|Jsoup|URLEncoder)$/.test(objText) && name !== 'toString') {
            return null;
        }
        if (objText === 'Map' && (name === 'of' || name === 'ofEntries'))
            return this.mapOf(args);
        if (objText === 'Collections' && name === 'singletonMap' && args.length === 2)
            return this.mapOf(args);
        if (objText === 'Map' && name === 'entry' && args.length === 2)
            return this.mapOf(args);
        // `request.getParameter("q")`, `file.getOriginalFilename()`: the source is the read.
        if (this.isRequest(obj)) {
            const type = /Header/.test(name) ? 'http_header' : /Cookie/.test(name) ? 'http_cookie' : /Filename|Part|InputStream|Bytes/.test(name) ? 'file_input' : 'http_param';
            return { whole: originAt(this.ctx, n, type) };
        }
        // An injected dependency or a class (`repository.findAll()`, `List.of(...)`) carries nothing itself.
        const neutral = obj?.type === 'identifier' && !this.env.has(obj.text)
            && (this.ctx.classFields.has(obj.text) || /^[A-Z]/.test(obj.text));
        const recv = obj && obj.type !== 'this' && !neutral ? this.eval(obj) : null;
        const argValues = args.map(a => a.type === 'lambda_expression' ? null : this.eval(a));
        // `optional.map(x -> f(x))`: the lambda sees the receiver.
        if ((name === 'map' || name === 'flatMap' || name === 'thenApply') && args[0]?.type === 'lambda_expression' && recv) {
            return this.evalLambda(args[0], recv) ?? recv;
        }
        const getter = beanProperty(name, 'get');
        if (getter && args.length === 0 && recv)
            return member(recv, getter);
        if (name === 'getOriginalFilename' || name === 'getName' || name === 'getParameter' || name === 'getHeader') {
            if (recv)
                return asText(recv);
        }
        // A read from a repository or service: what the store holds.
        const recvType = this.typeOfReceiver(obj);
        if (recvType && READ_METHOD.test(name) && !recv) {
            const simple = typeNames(recvType)[0] ?? '';
            const repo = this.ctx.index.repoEntity.get(simple);
            const declared = this.ctx.index.classes.get(simple)?.methods.get(name)?.returnType;
            const cls = elementClass(declared, this.ctx.index)
                ?? (repo && (INHERITED_READS.has(name) || /^find|^get|^read|^query|^stream/.test(name)) ? repo : undefined)
                ?? elementClass(expectType, this.ctx.index);
            if (declared && NUMERIC_TYPE.test(declared))
                return null;
            // Only a repository or a persistence entity is a store; another class's getter is unknown.
            if (cls && (repo !== undefined || isEntity(cls, this.ctx.index))) {
                const line = lineOf(n);
                return { reads: [{ key: 'java:' + cls, path: [], file: this.ctx.file, line, code: (this.ctx.lines[line - 1] ?? '').trim(), method: this.ctx.method }] };
            }
            return { opaque: true };
        }
        // `repository.save(entity)` hands the entity back.
        if (SAVE_METHOD.test(name) && args.length === 1)
            return argValues[0];
        const all = merge(recv, mergeAll(argValues));
        if (PASS_THROUGH.has(name)) {
            return /^(?:format|formatted|join|concat|toString|replace|replaceAll|substring|trim|strip|toLowerCase|toUpperCase|repeat|append)$/.test(name)
                ? asText(all) : all;
        }
        if (recvType) {
            const declared = this.ctx.index.classes.get(typeNames(recvType)[0] ?? '')?.methods.get(name)?.returnType;
            if (declared && NUMERIC_TYPE.test(declared))
                return null;
        }
        if (all && isTainted(all))
            return asText(all);
        // A call into a dependency the analysis does not model.
        if (recvType && !recv)
            return { opaque: true };
        return all;
    }
    evalLambda(lambda, param) {
        const params = lambda.childForFieldName('parameters');
        const pname = params?.type === 'identifier' ? params.text : params?.namedChildren.find(c => c.type === 'identifier')?.text;
        const body = lambda.childForFieldName('body');
        if (!pname || !body || body.type === 'block')
            return null;
        const saved = this.env.get(pname);
        this.env.set(pname, param);
        const out = this.eval(body);
        if (saved === undefined)
            this.env.delete(pname);
        else
            this.env.set(pname, saved);
        return out;
    }
    mapOf(args) {
        const fields = new Map();
        for (let i = 0; i + 1 < args.length; i += 2) {
            const key = literalString(args[i]);
            const v = this.eval(args[i + 1]);
            if (key !== null && v)
                fields.set(key.toLowerCase(), v);
        }
        // `Map.ofEntries(entry(...))` and friends.
        if (args.length === 1)
            return this.eval(args[0]);
        return fields.size > 0 ? { fields } : null;
    }
}
/** The constant text a concatenation starts with (`"/uploads/" + name` → `/uploads/`). */
export function leadingConstant(n) {
    let cur = n;
    while (cur && cur.type === 'binary_expression')
        cur = cur.childForFieldName('left');
    const s = literalString(cur);
    return s !== null && s.length > 0 && cur !== n ? s : undefined;
}
//# sourceMappingURL=java-backend.js.map