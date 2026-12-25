/**
 * Function fingerprints (`fp@0`) — experimental, opt-in.
 *
 * Nothing in `analyze()` calls this module, so analysis output is unchanged;
 * a consumer that wants fingerprints calls `deriveFunctionFingerprints`.
 * Covers Java, TypeScript and JavaScript.
 *
 * Each function body becomes a labelled program dependence graph (see
 * `graph.ts`) whose labels carry operations, library names, small literals
 * and erased types, never names declared in the file (`labels.ts`). From it:
 * - `fp_exact`: an order-free hash; equal bodies up to renaming and the
 *   order of independent statements share it.
 * - `fp_wl`: Weisfeiler-Lehman feature bags at depths 1–3 for similarity
 *   (`wlSimilarity`, weighted Jaccard).
 * When `ids@0.1` covers the function, its `decl` and `body` ids are attached.
 */
import { disposeTree, parse } from '../core/parser.js';
import { deriveJavaIds } from '../stable-ids/java.js';
import { deriveTypeScriptIds } from '../stable-ids/typescript.js';
import { PdgBuilder, erasedSignature } from './graph.js';
import { FINGERPRINT_SCHEME, fingerprintGraph } from './hash.js';
export { FINGERPRINT_SCHEME, wlSimilarity } from './hash.js';
export { eraseType } from './labels.js';
/** True when `fp@0` covers the language. */
export function fingerprintSupport(language) {
    return language === 'java' || language === 'typescript' || language === 'javascript' || language === 'tsx';
}
const JAVA_FUNCTIONS = new Set(['method_declaration', 'constructor_declaration', 'lambda_expression']);
const TS_FUNCTIONS = new Set([
    'function_declaration', 'generator_function_declaration', 'method_definition',
    'arrow_function', 'function_expression', 'function', 'generator_function',
]);
const NESTED_FUNCTIONS = new Set([...JAVA_FUNCTIONS, ...TS_FUNCTIONS]);
const TYPE_DECLS = new Set([
    'class_declaration', 'interface_declaration', 'enum_declaration', 'record_declaration',
    'type_alias_declaration', 'abstract_class_declaration', 'annotation_type_declaration', 'class',
]);
function walk(node, visit) {
    const stack = [node];
    while (stack.length > 0) {
        const n = stack.pop();
        visit(n);
        for (let i = n.namedChildCount - 1; i >= 0; i--) {
            const c = n.namedChild(i);
            if (c)
                stack.push(c);
        }
    }
}
function patternNames(node) {
    if (!node)
        return [];
    if (node.type === 'identifier' || node.type === 'shorthand_property_identifier_pattern')
        return [node.text];
    const out = [];
    walk(node, n => {
        if (n !== node && (n.type === 'identifier' || n.type === 'shorthand_property_identifier_pattern')) {
            // Skip default values' reads and type names.
            const p = n.parent;
            if (p && (p.type === 'assignment_pattern' || p.type === 'object_assignment_pattern') && p.childForFieldName('right')?.id === n.id)
                return;
            out.push(n.text);
        }
    });
    return out;
}
const BINDING_FUNCTIONS = new Set(['arrow_function', 'function_expression', 'function']);
const METHOD_LIKE = new Set([
    'method_declaration', 'constructor_declaration', 'function_declaration', 'generator_function_declaration',
    'method_definition', 'method_signature', 'abstract_method_signature',
]);
/** The only node kinds the scan reads; any other node is stepped over without being materialised. */
const INTEREST = new Set([
    ...TYPE_DECLS, ...METHOD_LIKE, ...NESTED_FUNCTIONS,
    'variable_declarator', 'field_declaration', 'public_field_definition', 'property_signature',
    'field_definition', 'pair', 'enum_constant', 'import_statement',
    'enhanced_for_statement', 'for_in_statement', 'catch_formal_parameter', 'catch_clause', 'resource',
]);
/**
 * One pass over the tree with a cursor: the names the file declares, and one
 * frame per function with a body (in source order, a parent before the
 * functions nested in it) holding that function's own locals.
 */
function scan(tree, language, kinds) {
    const names = { functions: new Set(), methods: new Set(), types: new Set(), members: new Set(), imports: new Map() };
    const frames = [];
    const open = [];
    const addLocals = (xs) => {
        if (open.length === 0)
            return;
        const locals = open[open.length - 1].frame.locals;
        for (const x of xs)
            locals.add(x);
    };
    const visit = (n, depth) => {
        const t = n.type;
        if (TYPE_DECLS.has(t)) {
            const nm = n.childForFieldName('name');
            if (nm)
                names.types.add(nm.text);
        }
        if (METHOD_LIKE.has(t)) {
            const nm = n.childForFieldName('name');
            if (nm) {
                names.functions.add(nm.text);
                if (t !== 'function_declaration' && t !== 'generator_function_declaration')
                    names.methods.add(nm.text);
                if (t === 'function_declaration' && open.length > 0)
                    open[open.length - 1].frame.locals.add(nm.text);
            }
        }
        else if (t === 'variable_declarator') {
            const nameNode = n.childForFieldName('name');
            if (language === 'typescript') {
                const v = n.childForFieldName('value');
                if (v && nameNode && nameNode.type === 'identifier' && BINDING_FUNCTIONS.has(v.type))
                    names.functions.add(nameNode.text);
            }
            addLocals(patternNames(nameNode));
        }
        else if (t === 'field_declaration') {
            for (const d of n.namedChildren)
                if (d.type === 'variable_declarator') {
                    const nm = d.childForFieldName('name');
                    if (nm)
                        names.members.add(nm.text);
                }
        }
        else if (t === 'public_field_definition' || t === 'property_signature' || t === 'field_definition') {
            const nm = n.childForFieldName('name') ?? n.childForFieldName('property');
            if (nm)
                names.members.add(nm.text.replace(/^#/, ''));
        }
        else if (t === 'pair') {
            const k = n.childForFieldName('key');
            if (k && k.type === 'property_identifier')
                names.members.add(k.text);
        }
        else if (t === 'enum_constant') {
            const nm = n.childForFieldName('name');
            if (nm)
                names.members.add(nm.text);
        }
        else if (t === 'import_statement' && language === 'typescript') {
            const src = n.childForFieldName('source');
            const mod = src ? src.text.slice(1, -1) : '';
            const relative = mod.startsWith('.') || mod.startsWith('/');
            walk(n, m => {
                if (m.type === 'import_specifier') {
                    const orig = m.childForFieldName('name');
                    const alias = m.childForFieldName('alias') ?? orig;
                    if (alias && orig)
                        names.imports.set(alias.text, relative ? 'local' : `lib:${mod}.${orig.text}`);
                }
                else if (m.type === 'namespace_import') {
                    const id = m.namedChildren.find(x => x.type === 'identifier');
                    if (id)
                        names.imports.set(id.text, relative ? 'local' : `lib:${mod}`);
                }
                else if (m.type === 'import_clause') {
                    const id = m.namedChildren.find(x => x.type === 'identifier');
                    if (id)
                        names.imports.set(id.text, relative ? 'local' : `lib:${mod}.default`);
                }
            });
        }
        else if (t === 'enhanced_for_statement') {
            const nm = n.childForFieldName('name');
            if (nm)
                addLocals([nm.text]);
        }
        else if (t === 'for_in_statement') {
            addLocals(patternNames(n.childForFieldName('left')));
        }
        else if (t === 'catch_formal_parameter' || t === 'resource') {
            const nm = n.childForFieldName('name');
            if (nm)
                addLocals([nm.text]);
        }
        else if (t === 'catch_clause') {
            addLocals(patternNames(n.childForFieldName('parameter')));
        }
        if (kinds.has(t) && n.childForFieldName('body')) {
            const parts = functionParts(n, language);
            const frame = { node: n, parent: open.length > 0 ? open[open.length - 1].frame : null, parts, locals: new Set(parts.params) };
            frames.push(frame);
            open.push({ depth, frame });
        }
    };
    const cur = tree.walk();
    let depth = 0;
    for (;;) {
        if (cur.nodeIsNamed && INTEREST.has(cur.nodeType))
            visit(cur.currentNode, depth);
        if (cur.gotoFirstChild()) {
            depth++;
            continue;
        }
        for (;;) {
            if (cur.gotoNextSibling()) {
                while (open.length > 0 && open[open.length - 1].depth >= depth)
                    open.pop();
                break;
            }
            if (!cur.gotoParent()) {
                cur.delete();
                return { names, frames };
            }
            depth--;
            while (open.length > 0 && open[open.length - 1].depth > depth)
                open.pop();
        }
    }
}
function functionParts(fn, language) {
    let name = fn.childForFieldName('name')?.text ?? null;
    if (name === null && (fn.type === 'arrow_function' || fn.type === 'function_expression' || fn.type === 'function')) {
        const p = fn.parent;
        if (p && p.type === 'variable_declarator')
            name = p.childForFieldName('name')?.text ?? null;
        else if (p && (p.type === 'public_field_definition' || p.type === 'field_definition'))
            name = (p.childForFieldName('name') ?? p.childForFieldName('property'))?.text ?? null;
        else if (p && p.type === 'pair')
            name = p.childForFieldName('key')?.text ?? null;
    }
    const params = [];
    const paramTypes = [];
    const plist = fn.childForFieldName('parameters') ?? fn.childForFieldName('parameter');
    if (plist) {
        if (plist.type === 'identifier') {
            params.push(plist.text);
            paramTypes.push(null);
        }
        else
            for (const p of plist.namedChildren) {
                if (language === 'java') {
                    if (p.type === 'formal_parameter' || p.type === 'spread_parameter' || p.type === 'receiver_parameter') {
                        const nm = p.childForFieldName('name') ?? p.namedChildren.find(x => x.type === 'variable_declarator')?.childForFieldName('name') ?? null;
                        const ty = p.childForFieldName('type') ?? p.namedChildren.find(x => /type/.test(x.type)) ?? null;
                        params.push(nm?.text ?? `_${params.length}`);
                        paramTypes.push(p.type === 'spread_parameter' ? `${ty?.text ?? ''}[]` : ty?.text ?? null);
                    }
                    else if (p.type === 'identifier') {
                        params.push(p.text);
                        paramTypes.push(null);
                    }
                }
                else if (p.type === 'required_parameter' || p.type === 'optional_parameter' || p.type === 'identifier' || p.type === 'rest_pattern' || p.type === 'assignment_pattern' || p.type === 'object_pattern' || p.type === 'array_pattern') {
                    const pat = p.childForFieldName('pattern') ?? p.childForFieldName('left') ?? p;
                    const ty = p.childForFieldName('type');
                    const ns = patternNames(pat);
                    if (ns.length === 0)
                        ns.push(`_${params.length}`);
                    for (const nm of ns) {
                        params.push(nm);
                        paramTypes.push(ty?.text ?? null);
                    }
                }
            }
    }
    const ret = fn.type === 'constructor_declaration' ? 'void' : (fn.childForFieldName('type') ?? fn.childForFieldName('return_type'))?.text ?? null;
    return { name, params, paramTypes, returnType: ret, body: fn.childForFieldName('body') };
}
class FileFingerprinter {
    language;
    names;
    memo = new Map();
    frameOf = new Map();
    constructor(language, names, frames) {
        this.language = language;
        this.names = names;
        for (const f of frames)
            this.frameOf.set(f.node.id, f);
    }
    graph(frame) {
        const hit = this.memo.get(frame.node.id);
        if (hit)
            return hit;
        const { parts, locals } = frame;
        const captured = new Set();
        for (let p = frame.parent; p !== null; p = p.parent)
            for (const x of p.locals)
                if (!locals.has(x))
                    captured.add(x);
        const scope = {
            language: this.language,
            names: this.names,
            selfName: parts.name,
            locals,
            captured,
            closure: node => {
                const f = this.frameOf.get(node.id);
                return f ? this.graph(f).exact : '?';
            },
        };
        const builder = new PdgBuilder(scope, erasedSignature(parts.paramTypes, parts.returnType), parts.params);
        const pdg = parts.body ? builder.build(parts.body) : builder.build(frame.node);
        const { exact, wl } = fingerprintGraph(pdg, 3);
        const out = { pdg, exact, wl };
        this.memo.set(frame.node.id, out);
        return out;
    }
}
/** Declarations by end position, so a function finds its `ids@0.1` entry without a scan of the file. */
function indexDecls(decls) {
    const byEnd = new Map();
    for (const d of decls) {
        if (d.kind !== 'function' && d.kind !== 'method')
            continue;
        const key = `${d.end_line}:${d.end_column}`;
        const list = byEnd.get(key);
        if (list)
            list.push(d);
        else
            byEnd.set(key, [d]);
    }
    return byEnd;
}
function matchDecl(byEnd, fn) {
    const list = byEnd.get(`${fn.endPosition.row + 1}:${fn.endPosition.column}`);
    if (!list)
        return null;
    const start = fn.startPosition.row + 1;
    let best = null;
    for (const d of list) {
        if (d.start_line > start)
            continue;
        if (best === null || d.start_line > best.start_line || (d.start_line === best.start_line && d.start_column > best.start_column))
            best = d;
    }
    return best;
}
/**
 * Fingerprint every function of an already-parsed tree. Reuse the tree an
 * analysis already holds: nothing here parses.
 */
export function fingerprintTree(tree, filePath, language, options = {}) {
    const rules = language === 'java' ? 'java' : 'typescript';
    const { names, frames } = scan(tree, rules, rules === 'java' ? JAVA_FUNCTIONS : TS_FUNCTIONS);
    const fp = new FileFingerprinter(rules, names, frames);
    const byEnd = indexDecls(options.ids?.decls ?? []);
    const functions = [];
    const graphs = [];
    for (const frame of frames) {
        const { pdg, exact, wl } = fp.graph(frame);
        const node = frame.node;
        const decl = matchDecl(byEnd, node);
        functions.push({
            scheme: FINGERPRINT_SCHEME,
            name: frame.parts.name,
            kind: node.type,
            start_line: node.startPosition.row + 1,
            end_line: node.endPosition.row + 1,
            decl: decl?.id ?? null,
            body: decl?.body_id ?? null,
            nodes: pdg.nodes.length,
            edges: pdg.edges.length,
            fp_exact: exact,
            fp_wl: wl,
        });
        if (options.keepGraph)
            graphs.push(pdg);
    }
    return {
        scheme: FINGERPRINT_SCHEME,
        file: filePath,
        language,
        functions,
        partial: tree.rootNode.hasError,
        ...(options.keepGraph ? { graphs } : {}),
    };
}
/**
 * Parse `code` and fingerprint every function in it. `.tsx`/`.jsx` files (or
 * `language: 'tsx'`) parse with the JSX-aware grammar.
 */
export async function deriveFunctionFingerprints(code, filePath, language, options = {}) {
    if (!fingerprintSupport(language)) {
        throw new Error(`fingerprint: ${language} is not covered by fp@0 (Java, TypeScript and JavaScript)`);
    }
    const withIds = options.stableIds !== false;
    if (language === 'java') {
        const tree = await parse(code, 'java');
        try {
            return fingerprintTree(tree, filePath, 'java', { ...options, ids: withIds ? deriveJavaIds(tree, filePath) : undefined });
        }
        finally {
            disposeTree(tree);
        }
    }
    const lower = filePath.toLowerCase();
    const jsx = language === 'tsx' || lower.endsWith('.tsx') || lower.endsWith('.jsx');
    const lang = language === 'javascript' ? 'javascript' : 'typescript';
    const tree = await parse(code, jsx ? 'tsx' : lang);
    try {
        return fingerprintTree(tree, filePath, lang, { ...options, ids: withIds ? deriveTypeScriptIds(tree, filePath, lang) : undefined });
    }
    finally {
        disposeTree(tree);
    }
}
//# sourceMappingURL=index.js.map