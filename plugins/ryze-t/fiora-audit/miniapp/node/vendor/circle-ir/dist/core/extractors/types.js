/**
 * Type extractor - extracts classes, interfaces, enums, methods, and fields
 */
import { findNodes, getNodeText, getNodesFromCache } from '../parser.js';
/**
 * Detect language from tree structure.
 */
function detectLanguage(tree) {
    const root = tree.rootNode;
    const jsNodeTypes = new Set([
        'arrow_function', 'lexical_declaration', 'function_declaration',
        'export_statement', 'import_statement'
    ]);
    const javaNodeTypes = new Set([
        'package_declaration', 'import_declaration', 'method_declaration',
        'annotation'
    ]);
    const pythonNodeTypes = new Set([
        'class_definition', 'function_definition', 'decorated_definition',
        'import_from_statement', 'import_statement'
    ]);
    const rustNodeTypes = new Set([
        'struct_item', 'impl_item', 'function_item', 'use_declaration',
        'mod_item', 'trait_item', 'enum_item', 'macro_invocation'
    ]);
    let jsScore = 0;
    let javaScore = 0;
    let pythonScore = 0;
    let rustScore = 0;
    for (let i = 0; i < Math.min(root.childCount, 20); i++) {
        const child = root.child(i);
        if (!child)
            continue;
        if (jsNodeTypes.has(child.type))
            jsScore++;
        if (javaNodeTypes.has(child.type))
            javaScore++;
        if (pythonNodeTypes.has(child.type))
            pythonScore++;
        if (rustNodeTypes.has(child.type))
            rustScore++;
    }
    if (rustScore > jsScore && rustScore > javaScore && rustScore > pythonScore)
        return 'rust';
    if (pythonScore > jsScore && pythonScore > javaScore)
        return 'python';
    return jsScore > javaScore ? 'javascript' : 'java';
}
/**
 * Extract all type definitions from the tree.
 */
export function extractTypes(tree, cache, language, options) {
    const effectiveLanguage = language ?? detectLanguage(tree);
    const isJavaScript = effectiveLanguage === 'javascript' || effectiveLanguage === 'typescript' || effectiveLanguage === 'tsx';
    const isPython = effectiveLanguage === 'python';
    const isRust = effectiveLanguage === 'rust';
    if (effectiveLanguage === 'go') {
        return extractGoTypes(tree, cache);
    }
    if (isRust) {
        return extractRustTypes(tree, cache);
    }
    if (isPython) {
        return extractPythonTypes(tree, cache);
    }
    if (isJavaScript) {
        return extractJavaScriptTypes(tree, cache);
    }
    if (effectiveLanguage === 'csharp') {
        return extractCSharpTypes(tree, cache);
    }
    return extractJavaTypes(tree, cache, options);
}
/**
 * C# type extraction (Phase-0 spike — cognium-dev C#/.NET epic).
 *
 * Walks `class_declaration`/`record_declaration`/`struct_declaration` →
 * `method_declaration` (nested under a `declaration_list` body, unlike Java's
 * `class_body`) → `parameter_list`/`parameter`. Enough to seed method
 * parameters as interprocedural taint sources; fields/inheritance/attributes
 * are left minimal for the spike.
 */
/**
 * Direct members of a C# `declaration_list`, with conditional-compilation
 * wrappers flattened (cognium-dev#539).
 *
 * tree-sitter's C# grammar keeps a member declared inside `#if …/#endif` in the
 * tree, but nests it one level down under a `preproc_*` node:
 *
 *     declaration_list
 *       preproc_if            [#if, parenthesized_expression, method_declaration, #endif]
 *
 * A loop over `body.child(i)` therefore sees `preproc_if` instead of the
 * method and skips it, so a class whose members are all guarded contributes
 * **zero** methods and fields. That is not a corner case: `#if DEBUG` /
 * `#if NET6_0_OR_GREATER` are ordinary C#, and every NIST Juliet C# file wraps
 * its members in `#if (!OMITBAD)` / `#if (!OMITGOOD)`.
 *
 * The consequence was silent and wide: `ir.types[].methods[].start_line` /
 * `end_line` is what the #361 method-scoping gate scopes a source→sink pairing
 * against, so with no ranges the gate cannot refuse a pairing that crosses a
 * method boundary.
 *
 * Both arms of a `#if`/`#else` are yielded. Which arm a given build would
 * compile depends on symbols defined outside the file, and for taint analysis
 * the sound choice is to consider every member that could be compiled rather
 * than guess a configuration. Nesting recurses, so `#if` inside `#if` works.
 */
function csharpMemberNodes(body) {
    if (!body)
        return [];
    const out = [];
    const visit = (parent, depth) => {
        // Guard against a pathological grammar nesting; real code never approaches this.
        if (depth > 32)
            return;
        for (let i = 0; i < parent.childCount; i++) {
            const c = parent.child(i);
            if (!c)
                continue;
            if (c.type.startsWith('preproc_'))
                visit(c, depth + 1);
            else
                out.push(c);
        }
    };
    visit(body, 0);
    return out;
}
function extractCSharpTypes(tree, cache) {
    const types = [];
    const KINDS = {
        class_declaration: 'class',
        record_declaration: 'class',
        struct_declaration: 'class',
        interface_declaration: 'interface',
        enum_declaration: 'enum',
    };
    for (const kindNode of Object.keys(KINDS)) {
        for (const node of getNodesFromCache(tree.rootNode, kindNode, cache)) {
            const nameNode = node.childForFieldName('name');
            const body = node.childForFieldName('body');
            const methods = [];
            const fields = extractCSharpFields(body);
            if (body) {
                for (const m of csharpMemberNodes(body)) {
                    if (m.type !== 'method_declaration')
                        continue;
                    const mName = m.childForFieldName('name');
                    const paramList = m.childForFieldName('parameters');
                    const parameters = [];
                    if (paramList) {
                        for (let j = 0; j < paramList.childCount; j++) {
                            const pnode = paramList.child(j);
                            if (!pnode || pnode.type !== 'parameter')
                                continue;
                            const pName = pnode.childForFieldName('name');
                            const pType = pnode.childForFieldName('type');
                            if (pName) {
                                parameters.push({
                                    name: getNodeText(pName),
                                    type: pType ? getNodeText(pType) : null,
                                    annotations: extractCSharpParamAnnotations(pnode),
                                    line: pnode.startPosition.row + 1,
                                });
                            }
                        }
                    }
                    const returns = m.childForFieldName('returns');
                    methods.push({
                        name: mName ? getNodeText(mName) : 'unknown',
                        return_type: returns ? getNodeText(returns) : null,
                        parameters,
                        annotations: [],
                        modifiers: extractCSharpModifiers(m),
                        start_line: m.startPosition.row + 1,
                        end_line: m.endPosition.row + 1,
                    });
                }
            }
            types.push({
                name: nameNode ? getNodeText(nameNode) : 'anonymous',
                kind: KINDS[kindNode],
                package: null,
                extends: null,
                implements: [],
                annotations: [],
                methods,
                fields,
                start_line: node.startPosition.row + 1,
                end_line: node.endPosition.row + 1,
            });
        }
    }
    return types;
}
/**
 * Extract C# instance state — `field_declaration`s (incl. multi-declarator
 * `int a, b;`) and `property_declaration`s (auto-properties hold state too).
 * Both are class members that methods reference by name, so both count toward
 * cohesion metrics (LCOM). Returns [] for a null body (e.g. expression-bodied
 * or partial declarations without an inline body).
 */
function extractCSharpFields(body) {
    const fields = [];
    if (!body)
        return fields;
    for (const c of csharpMemberNodes(body)) {
        if (c.type === 'field_declaration') {
            let varDecl = null;
            for (let k = 0; k < c.childCount; k++) {
                const cc = c.child(k);
                if (cc?.type === 'variable_declaration') {
                    varDecl = cc;
                    break;
                }
            }
            if (!varDecl)
                continue;
            const typeNode = varDecl.childForFieldName('type');
            const type = typeNode ? getNodeText(typeNode) : null;
            const modifiers = extractCSharpModifiers(c);
            for (let k = 0; k < varDecl.childCount; k++) {
                const decl = varDecl.child(k);
                if (decl?.type !== 'variable_declarator')
                    continue;
                const nameNode = decl.childForFieldName('name');
                fields.push({ name: nameNode ? getNodeText(nameNode) : 'unknown', type, modifiers, annotations: [] });
            }
        }
        else if (c.type === 'property_declaration') {
            const nameNode = c.childForFieldName('name');
            if (!nameNode)
                continue;
            const typeNode = c.childForFieldName('type');
            fields.push({
                name: getNodeText(nameNode),
                type: typeNode ? getNodeText(typeNode) : null,
                modifiers: extractCSharpModifiers(c),
                annotations: [],
            });
        }
    }
    return fields;
}
/**
 * Attribute names on a C# `parameter` node — e.g. `[FromBody]` / `[FromQuery]`
 * → `['FromBody']` / `['FromQuery']`. Used to recognise ASP.NET model-binding
 * parameters (including DTO types) as taint sources.
 */
function extractCSharpParamAnnotations(param) {
    const out = [];
    for (let i = 0; i < param.childCount; i++) {
        const list = param.child(i);
        if (list?.type !== 'attribute_list')
            continue;
        for (let j = 0; j < list.childCount; j++) {
            const attr = list.child(j);
            if (attr?.type !== 'attribute')
                continue;
            const name = attr.childForFieldName('name');
            if (name)
                out.push(getNodeText(name));
        }
    }
    return out;
}
/** Leading `modifier` tokens (public/static/…) of a C# declaration node. */
function extractCSharpModifiers(node) {
    const mods = [];
    for (let i = 0; i < node.childCount; i++) {
        const c = node.child(i);
        if (c && c.type === 'modifier')
            mods.push(getNodeText(c));
    }
    return mods;
}
/**
 * Extract Java types.
 */
function extractJavaTypes(tree, cache, options) {
    const types = [];
    // Extract classes
    const classes = getNodesFromCache(tree.rootNode, 'class_declaration', cache);
    for (const cls of classes) {
        types.push(extractClassInfo(cls));
    }
    // Extract interfaces
    const interfaces = getNodesFromCache(tree.rootNode, 'interface_declaration', cache);
    for (const iface of interfaces) {
        types.push(extractInterfaceInfo(iface));
    }
    // Extract enums
    const enums = getNodesFromCache(tree.rootNode, 'enum_declaration', cache);
    for (const enumDecl of enums) {
        types.push(extractEnumInfo(enumDecl));
    }
    if (!options?.navigationTypes)
        return types;
    // A varargs parameter, which the default path reports with no type and a
    // placeholder name: `spread_parameter` carries neither a `type` nor a
    // `name` field. Overload selection needs both the element type and the
    // fact that it is varargs, so it is spelled `String...` here.
    const methodsByStart = new Map();
    for (const t of types) {
        for (const m of t.methods)
            methodsByStart.set(`${m.start_line}:${m.name}`, m);
    }
    for (const kind of ['method_declaration', 'constructor_declaration']) {
        for (const node of getNodesFromCache(tree.rootNode, kind, cache)) {
            const params = node.childForFieldName('parameters');
            const name = getIdentifier(node, 'name');
            const info = name ? methodsByStart.get(`${node.startPosition.row + 1}:${name}`) : undefined;
            if (!params || !info)
                continue;
            let pos = 0;
            for (let i = 0; i < params.childCount; i++) {
                const child = params.child(i);
                if (child?.type !== 'formal_parameter' && child?.type !== 'spread_parameter')
                    continue;
                const p = info.parameters[pos++];
                if (child.type !== 'spread_parameter' || !p)
                    continue;
                const typeNode = child.namedChildren.find(c => c !== null && /type/.test(c.type));
                const decl = child.namedChildren.find(c => c?.type === 'variable_declarator');
                if (typeNode)
                    p.type = `${getNodeText(typeNode)}...`;
                const declName = decl ? getIdentifier(decl, 'name') : null;
                if (declName)
                    p.name = declName;
            }
        }
    }
    // Records, which the default path omits entirely. A record's body holds
    // ordinary method declarations, so `extractClassInfo` reads it unchanged;
    // only the node type and the `is_record` marker differ.
    for (const rec of getNodesFromCache(tree.rootNode, 'record_declaration', cache)) {
        const info = extractClassInfo(rec);
        info.is_record = true;
        // A record's components are its fields and its accessors. Both are
        // declared by the header, not written in the body, so neither
        // `extractFields` nor `extractMethods` can see them.
        for (const comp of recordComponents(rec)) {
            if (!info.fields.some(f => f.name === comp.name)) {
                info.fields.push({
                    name: comp.name,
                    type: comp.type,
                    modifiers: ['private', 'final'],
                    annotations: [],
                });
            }
            if (!info.methods.some(m => m.name === comp.name)) {
                info.methods.push({
                    name: comp.name,
                    return_type: comp.type,
                    parameters: [],
                    annotations: [],
                    modifiers: ['public'],
                    start_line: rec.startPosition.row + 1,
                    end_line: rec.startPosition.row + 1,
                });
            }
        }
        types.push(info);
    }
    // Nesting, which the default path flattens. Walking every emitted type's
    // ancestors is cheaper than threading the path through five extractors.
    const declNodes = [
        ...classes,
        ...interfaces,
        ...enums,
        ...getNodesFromCache(tree.rootNode, 'record_declaration', cache),
    ];
    for (const t of types) {
        const node = declNodes.find(n => n.startPosition.row + 1 === t.start_line && getIdentifier(n, 'name') === t.name);
        const path = node ? enclosingTypePath(node) : [];
        if (path.length > 0)
            t.enclosing_type = path.join('.');
        const tp = typeParameters(node);
        if (tp.names.length > 0)
            t.type_parameters = tp.names;
        if (Object.keys(tp.bounds).length > 0)
            t.type_parameter_bounds = tp.bounds;
    }
    // A generic method's own type parameters. A parameter declared `K` or
    // `M extends Map<K, V>` is matched against a query by its erasure — `Object`,
    // `Map` — the way the compiler and every bytecode-level tool name it.
    const allMethods = new Map();
    for (const t of types) {
        for (const m of t.methods)
            allMethods.set(`${m.start_line}:${m.name}`, m);
    }
    for (const kind of ['method_declaration', 'constructor_declaration']) {
        for (const node of getNodesFromCache(tree.rootNode, kind, cache)) {
            const name = getIdentifier(node, 'name');
            const info = name ? allMethods.get(`${node.startPosition.row + 1}:${name}`) : undefined;
            if (!info)
                continue;
            const tp = typeParameters(node);
            if (tp.names.length > 0)
                info.type_parameters = tp.names;
            if (Object.keys(tp.bounds).length > 0)
                info.type_parameter_bounds = tp.bounds;
        }
    }
    return types;
}
/**
 * A declaration's `<…>` type parameters: names in order, and each bounded
 * one's leftmost bound as written (`T extends A<T> & B` → `A<T>`), which is
 * what it erases to.
 */
function typeParameters(node) {
    const names = [];
    const bounds = {};
    const list = node
        ? node.childForFieldName('type_parameters') ?? node.namedChildren.find(c => c?.type === 'type_parameters') ?? null
        : null;
    if (!list)
        return { names, bounds };
    for (const c of list.namedChildren) {
        if (c?.type !== 'type_parameter')
            continue;
        const id = c.namedChildren.find(x => x?.type === 'type_identifier' || x?.type === 'identifier');
        const name = id ? getNodeText(id) : '';
        if (!name)
            continue;
        names.push(name);
        const bound = c.namedChildren.find(x => x?.type === 'type_bound');
        const first = bound?.namedChildren.find(x => x !== null && x.type !== 'annotation' && x.type !== 'marker_annotation');
        if (first)
            bounds[name] = getNodeText(first);
    }
    return { names, bounds };
}
/** The `(String host, int port)` header of a `record_declaration`. */
function recordComponents(node) {
    const out = [];
    const params = node.childForFieldName('parameters');
    if (!params)
        return out;
    for (let i = 0; i < params.childCount; i++) {
        const c = params.child(i);
        if (!c || c.type !== 'formal_parameter')
            continue;
        const name = c.childForFieldName('name');
        const type = c.childForFieldName('type');
        if (name)
            out.push({ name: getNodeText(name), type: type ? getNodeText(type) : null });
    }
    return out;
}
/** The names of the types a declaration sits inside, outermost first. */
function enclosingTypePath(node) {
    const DECLS = new Set([
        'class_declaration',
        'interface_declaration',
        'enum_declaration',
        'record_declaration',
    ]);
    const path = [];
    for (let p = node.parent; p; p = p.parent) {
        if (!DECLS.has(p.type))
            continue;
        const n = getIdentifier(p, 'name');
        if (n)
            path.unshift(n);
    }
    return path;
}
/**
 * Extract JavaScript/TypeScript types.
 */
function mergeTypeInfos(base, extra) {
    const byKey = new Map();
    for (const t of base)
        byKey.set(`${t.kind}:${t.name}`, t);
    for (const t of extra) {
        const key = `${t.kind}:${t.name}`;
        if (!byKey.has(key))
            byKey.set(key, t);
    }
    let module = byKey.get('class:<module>');
    for (const t of extra) {
        if (t.name === '<module>' && t.kind === 'class') {
            if (module) {
                const seen = new Set(module.methods.map((m) => `${m.name}:${m.start_line}`));
                for (const m of t.methods) {
                    const k = `${m.name}:${m.start_line}`;
                    if (!seen.has(k)) {
                        module.methods.push(m);
                        seen.add(k);
                    }
                }
            }
            else {
                byKey.set('class:<module>', { ...t, methods: [...t.methods] });
                module = byKey.get('class:<module>');
            }
            continue;
        }
        const key = `${t.kind}:${t.name}`;
        if (!byKey.has(key))
            byKey.set(key, t);
    }
    return [...byKey.values()];
}
function extractJavaScriptTypes(tree, cache) {
    const types = [];
    // Extract classes
    const classes = getNodesFromCache(tree.rootNode, 'class_declaration', cache);
    for (const cls of classes) {
        types.push(extractJSClassInfo(cls));
    }
    // Extract TypeScript interfaces. Only the TS/TSX grammars produce
    // `interface_declaration`, so this is a no-op for plain JavaScript.
    const interfaces = getNodesFromCache(tree.rootNode, 'interface_declaration', cache);
    for (const iface of interfaces) {
        types.push(extractTSInterfaceInfo(iface));
    }
    const globalDecls = extractDeclareGlobalBlockTypes(tree, cache);
    types.push(...globalDecls.types);
    if (globalDecls.moduleMethods.length > 0) {
        appendTopLevelModuleMethods(types, globalDecls.moduleMethods, tree.rootNode);
    }
    // Extract standalone functions as a module-like type
    const functions = getNodesFromCache(tree.rootNode, 'function_declaration', cache);
    if (functions.length > 0) {
        const moduleFunctions = [];
        for (const func of functions) {
            moduleFunctions.push(extractJSFunctionInfo(func));
        }
        // Create a synthetic module type for standalone functions
        if (moduleFunctions.length > 0) {
            types.push({
                name: '<module>',
                kind: 'class',
                package: null,
                extends: null,
                implements: [],
                annotations: [],
                methods: moduleFunctions,
                fields: [],
                start_line: 1,
                end_line: tree.rootNode.endPosition.row + 1,
            });
        }
    }
    // Extract arrow functions assigned to const/let, then the functions a
    // module exports under a key rather than a declared name.
    const arrowFuncs = extractNamedArrowFunctions(tree, cache);
    const declared = new Set([
        ...(types.find(t => t.name === '<module>')?.methods ?? []).map(m => m.name),
        ...arrowFuncs.map(m => m.name),
    ]);
    for (const m of extractModuleExportFunctions(tree.rootNode)) {
        if (declared.has(m.name))
            continue;
        declared.add(m.name);
        arrowFuncs.push(m);
    }
    if (arrowFuncs.length > 0) {
        // Add to existing module or create one
        const moduleType = types.find(t => t.name === '<module>');
        if (moduleType) {
            moduleType.methods.push(...arrowFuncs);
        }
        else {
            types.push({
                name: '<module>',
                kind: 'class',
                package: null,
                extends: null,
                implements: [],
                annotations: [],
                methods: arrowFuncs,
                fields: [],
                start_line: 1,
                end_line: tree.rootNode.endPosition.row + 1,
            });
        }
    }
    return types;
}
function ambientDeclarationIsGlobal(node) {
    for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (child?.type === 'global')
            return true;
    }
    return false;
}
function statementBlockOfAmbient(node) {
    for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (child?.type === 'statement_block')
            return child;
    }
    return undefined;
}
/** Declarations inside `declare global { … }` (cognium-dev#1194). */
function extractDeclareGlobalBlockTypes(tree, cache) {
    const types = [];
    const moduleMethods = [];
    const ambients = getNodesFromCache(tree.rootNode, 'ambient_declaration', cache);
    for (const amb of ambients) {
        if (!ambientDeclarationIsGlobal(amb))
            continue;
        const body = statementBlockOfAmbient(amb);
        if (!body)
            continue;
        for (let i = 0; i < body.namedChildCount; i++) {
            const member = body.namedChild(i);
            if (!member)
                continue;
            if (member.type === 'interface_declaration') {
                types.push(extractTSInterfaceInfo(member));
            }
            else if (member.type === 'function_signature') {
                moduleMethods.push(extractTSFunctionSignatureInfo(member));
            }
        }
    }
    return { types, moduleMethods };
}
function extractTSFunctionSignatureInfo(node) {
    const nameNode = node.childForFieldName('name');
    const name = nameNode ? getNodeText(nameNode) : 'anonymous';
    const params = node.childForFieldName('parameters') ??
        node.children.find((c) => c?.type === 'formal_parameters');
    const typeAnn = node.childForFieldName('return_type') ??
        node.children.find((c) => c?.type === 'type_annotation');
    return {
        name,
        return_type: typeAnn ? getNodeText(typeAnn).replace(/^:\s*/, '') : null,
        parameters: params ? extractJSParameters(params) : [],
        annotations: [],
        modifiers: [],
        start_line: node.startPosition.row + 1,
        end_line: node.endPosition.row + 1,
    };
}
function appendTopLevelModuleMethods(types, methods, root) {
    if (methods.length === 0)
        return;
    const moduleType = types.find((t) => t.name === '<module>');
    if (moduleType) {
        moduleType.methods.push(...methods);
        return;
    }
    types.push({
        name: '<module>',
        kind: 'class',
        package: null,
        extends: null,
        implements: [],
        annotations: [],
        methods,
        fields: [],
        start_line: 1,
        end_line: root.endPosition.row + 1,
    });
}
/**
 * When a full-file TypeScript parse leaves a program-level ERROR, re-extract types
 * from each top-level export in isolation and merge (cognium-dev#1193).
 */
export async function extractTypeScriptTypesWithExportRecovery(tree, cache, sourceCode, language) {
    const { parseTypeScriptExportChunkTrees, hasExportTailProgramError } = await import('../ts-grammar-workarounds.js');
    const { disposeTree } = await import('../parser.js');
    const base = extractJavaScriptTypes(tree, cache);
    if (!hasExportTailProgramError(tree.rootNode))
        return base;
    const chunkTrees = await parseTypeScriptExportChunkTrees(sourceCode, language);
    let merged = base;
    try {
        for (const ct of chunkTrees) {
            // Chunk trees are disjoint ASTs — the full-file node cache must not be reused here
            // or getNodesFromCache returns nodes from the main tree only (cognium-dev#1193).
            merged = mergeTypeInfos(merged, extractJavaScriptTypes(ct));
        }
    }
    finally {
        for (const ct of chunkTrees)
            disposeTree(ct);
    }
    return merged;
}
/**
 * Extract Python types.
 */
function extractPythonTypes(tree, cache) {
    const types = [];
    // Extract classes (including decorated classes)
    const classes = getNodesFromCache(tree.rootNode, 'class_definition', cache);
    for (const cls of classes) {
        types.push(extractPythonClassInfo(cls));
    }
    // Extract standalone functions as a module-like type
    const functions = getNodesFromCache(tree.rootNode, 'function_definition', cache);
    const topLevelFunctions = [];
    for (const func of functions) {
        // Only include top-level functions (not methods inside classes)
        if (func.parent?.type === 'module' || func.parent?.type === 'decorated_definition') {
            // Check if this is inside a class (nested in decorated_definition that's in a class)
            let parent = func.parent;
            let isInsideClass = false;
            while (parent) {
                if (parent.type === 'class_definition') {
                    isInsideClass = true;
                    break;
                }
                if (parent.type === 'module')
                    break;
                parent = parent.parent;
            }
            if (!isInsideClass) {
                topLevelFunctions.push(extractPythonFunctionInfo(func));
            }
        }
    }
    // Create a synthetic module type for standalone functions
    if (topLevelFunctions.length > 0 || types.length === 0) {
        const moduleType = types.find(t => t.name === '<module>');
        if (moduleType) {
            moduleType.methods.push(...topLevelFunctions);
        }
        else {
            types.push({
                name: '<module>',
                kind: 'class',
                package: null,
                extends: null,
                implements: [],
                annotations: [],
                methods: topLevelFunctions,
                fields: [],
                start_line: 1,
                end_line: tree.rootNode.endPosition.row + 1,
            });
        }
    }
    return types;
}
/**
 * Extract Python class information.
 */
function extractPythonClassInfo(node) {
    const nameNode = node.childForFieldName('name');
    const name = nameNode ? getNodeText(nameNode) : 'Anonymous';
    // Extract base classes (Python supports multiple inheritance)
    let extendsType = null;
    const implementsList = [];
    const superclassNode = node.childForFieldName('superclasses');
    if (superclassNode) {
        const baseClasses = extractPythonBaseClasses(superclassNode);
        if (baseClasses.length > 0) {
            extendsType = baseClasses[0];
            implementsList.push(...baseClasses.slice(1));
        }
    }
    // Extract decorators as annotations
    const annotations = extractPythonDecorators(node);
    // Extract body
    const body = node.childForFieldName('body');
    const methods = body ? extractPythonMethods(body) : [];
    const fields = body ? extractPythonFields(body, methods) : [];
    return {
        name,
        kind: 'class',
        package: null, // Python uses module paths, not package declarations
        extends: extendsType,
        implements: implementsList,
        annotations,
        methods,
        fields,
        start_line: node.startPosition.row + 1,
        end_line: node.endPosition.row + 1,
    };
}
/**
 * Extract base classes from Python superclasses node.
 */
function extractPythonBaseClasses(node) {
    const bases = [];
    for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (!child)
            continue;
        // Skip punctuation
        if (child.type === ',' || child.type === '(' || child.type === ')')
            continue;
        if (child.type === 'identifier' || child.type === 'attribute') {
            bases.push(getNodeText(child));
        }
        else if (child.type === 'argument_list') {
            // For class Foo(Base1, Base2):
            for (let j = 0; j < child.childCount; j++) {
                const arg = child.child(j);
                if (arg && (arg.type === 'identifier' || arg.type === 'attribute')) {
                    bases.push(getNodeText(arg));
                }
            }
        }
    }
    return bases;
}
/**
 * Extract decorators from a Python class or function.
 */
function extractPythonDecorators(node) {
    const decorators = [];
    // Check if this node is wrapped in a decorated_definition
    const parent = node.parent;
    if (parent?.type === 'decorated_definition') {
        for (let i = 0; i < parent.childCount; i++) {
            const child = parent.child(i);
            if (child?.type === 'decorator') {
                let text = getNodeText(child);
                // Remove the @ prefix
                if (text.startsWith('@')) {
                    text = text.substring(1);
                }
                decorators.push(text);
            }
        }
    }
    return decorators;
}
/**
 * Extract methods from a Python class body.
 */
function extractPythonMethods(body) {
    const methods = [];
    for (let i = 0; i < body.childCount; i++) {
        const child = body.child(i);
        if (!child)
            continue;
        if (child.type === 'function_definition') {
            methods.push(extractPythonMethodInfo(child));
        }
        else if (child.type === 'decorated_definition') {
            // Find the function inside the decorated definition
            for (let j = 0; j < child.childCount; j++) {
                const inner = child.child(j);
                if (inner?.type === 'function_definition') {
                    methods.push(extractPythonMethodInfo(inner));
                    break;
                }
            }
        }
    }
    return methods;
}
/**
 * Extract Python method information.
 */
function extractPythonMethodInfo(node) {
    const nameNode = node.childForFieldName('name');
    const name = nameNode ? getNodeText(nameNode) : 'anonymous';
    // Extract parameters
    const params = node.childForFieldName('parameters');
    const parameters = params ? extractPythonParameters(params) : [];
    // Extract return type annotation
    const returnTypeNode = node.childForFieldName('return_type');
    const returnType = returnTypeNode ? getNodeText(returnTypeNode) : null;
    // Extract decorators as annotations
    const annotations = extractPythonDecorators(node);
    // Determine modifiers from decorators and method name
    const modifiers = [];
    if (annotations.includes('staticmethod'))
        modifiers.push('static');
    if (annotations.includes('classmethod'))
        modifiers.push('classmethod');
    if (annotations.includes('property'))
        modifiers.push('property');
    // Check for async
    for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (child?.type === 'async') {
            modifiers.push('async');
            break;
        }
    }
    return {
        name,
        return_type: returnType,
        parameters,
        annotations,
        modifiers,
        start_line: node.startPosition.row + 1,
        end_line: node.endPosition.row + 1,
    };
}
/**
 * Extract Python function information (standalone function).
 */
function extractPythonFunctionInfo(node) {
    // Same as method info extraction
    return extractPythonMethodInfo(node);
}
/**
 * Extract Python parameters.
 */
function extractPythonParameters(params) {
    const parameters = [];
    for (let i = 0; i < params.childCount; i++) {
        const child = params.child(i);
        if (!child)
            continue;
        // Skip punctuation
        if (child.type === ',' || child.type === '(' || child.type === ')' || child.type === ':')
            continue;
        if (child.type === 'identifier') {
            parameters.push({
                name: getNodeText(child),
                type: null,
                annotations: [],
                line: child.startPosition.row + 1,
            });
        }
        else if (child.type === 'typed_parameter') {
            const nameNode = child.namedChild(0);
            const typeNode = child.childForFieldName('type');
            parameters.push({
                name: nameNode ? getNodeText(nameNode) : 'arg',
                type: typeNode ? getNodeText(typeNode) : null,
                annotations: [],
                line: child.startPosition.row + 1,
            });
        }
        else if (child.type === 'default_parameter' || child.type === 'typed_default_parameter') {
            const nameNode = child.childForFieldName('name');
            const typeNode = child.childForFieldName('type');
            parameters.push({
                name: nameNode ? getNodeText(nameNode) : 'arg',
                type: typeNode ? getNodeText(typeNode) : null,
                annotations: [],
                line: child.startPosition.row + 1,
            });
        }
        else if (child.type === 'list_splat_pattern' || child.type === 'dictionary_splat_pattern') {
            // *args or **kwargs
            const nameNode = child.namedChild(0);
            const prefix = child.type === 'dictionary_splat_pattern' ? '**' : '*';
            parameters.push({
                name: prefix + (nameNode ? getNodeText(nameNode) : 'args'),
                type: null,
                annotations: [],
                line: child.startPosition.row + 1,
            });
        }
    }
    return parameters;
}
/**
 * Extract Python class fields from assignments in the class body.
 */
function extractPythonFields(body, methods) {
    const fields = [];
    const fieldNames = new Set();
    // Look for class-level assignments
    for (let i = 0; i < body.childCount; i++) {
        const child = body.child(i);
        if (!child)
            continue;
        if (child.type === 'expression_statement') {
            const expr = child.namedChild(0);
            if (expr?.type === 'assignment') {
                const left = expr.childForFieldName('left');
                if (left?.type === 'identifier') {
                    const name = getNodeText(left);
                    if (!fieldNames.has(name)) {
                        fieldNames.add(name);
                        fields.push({
                            name,
                            type: null,
                            modifiers: [],
                            annotations: [],
                        });
                    }
                }
            }
        }
    }
    // Also extract self.field assignments from __init__ method
    const initMethod = methods.find(m => m.name === '__init__');
    if (initMethod) {
        // We need to look at the actual __init__ body for self.x = ... assignments
        // This requires re-finding the __init__ method node
        for (let i = 0; i < body.childCount; i++) {
            const child = body.child(i);
            if (!child)
                continue;
            let funcNode = null;
            if (child.type === 'function_definition') {
                funcNode = child;
            }
            else if (child.type === 'decorated_definition') {
                for (let j = 0; j < child.childCount; j++) {
                    const inner = child.child(j);
                    if (inner?.type === 'function_definition') {
                        funcNode = inner;
                        break;
                    }
                }
            }
            if (funcNode) {
                const nameNode = funcNode.childForFieldName('name');
                if (nameNode && getNodeText(nameNode) === '__init__') {
                    const funcBody = funcNode.childForFieldName('body');
                    if (funcBody) {
                        extractSelfAssignments(funcBody, fields, fieldNames);
                    }
                    break;
                }
            }
        }
    }
    return fields;
}
/**
 * Extract self.field assignments from a function body.
 */
function extractSelfAssignments(body, fields, fieldNames) {
    for (let i = 0; i < body.childCount; i++) {
        const child = body.child(i);
        if (!child)
            continue;
        if (child.type === 'expression_statement') {
            const expr = child.namedChild(0);
            if (expr?.type === 'assignment') {
                const left = expr.childForFieldName('left');
                if (left?.type === 'attribute') {
                    const obj = left.childForFieldName('object');
                    const attr = left.childForFieldName('attribute');
                    if (obj && getNodeText(obj) === 'self' && attr) {
                        const name = getNodeText(attr);
                        if (!fieldNames.has(name)) {
                            fieldNames.add(name);
                            fields.push({
                                name,
                                type: null,
                                modifiers: [],
                                annotations: [],
                            });
                        }
                    }
                }
            }
        }
    }
}
/**
 * Extract JavaScript class information.
 */
/**
 * Extract a TypeScript `interface_declaration` as a `TypeInfo`.
 *
 * The TS grammar produces `interface_declaration` → `interface_body`, whose
 * members are `property_signature` (fields, including function-typed ones
 * such as `onEvent: (e: string) => void`) and `method_signature` (methods).
 * Java interfaces are handled separately by `extractInterfaceInfo`, whose body
 * shape is different — the two cannot share an implementation.
 *
 * Needed because a type contract declared as an interface was previously
 * dropped entirely: `interface UserRepo` alongside
 * `class SqlUserRepo implements UserRepo` yielded one `TypeInfo`, the class.
 * Cross-instance taint analysis (Issue #1) needs the declared contract to
 * resolve a field's type when the declaration site is an interface.
 */
function extractTSInterfaceInfo(node) {
    const name = getIdentifier(node, 'name') ?? 'Anonymous';
    // `interface A extends B, C` — tree-sitter-typescript wraps these in an
    // `extends_type_clause`. `TypeInfo.extends` is a single string, so the first
    // parent goes there and the rest land in `implements`, which mirrors how a
    // consumer reads "the contracts this type carries".
    const parents = [];
    for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (!child || child.type !== 'extends_type_clause')
            continue;
        for (let j = 0; j < child.childCount; j++) {
            const gc = child.child(j);
            if (!gc)
                continue;
            if (gc.type === 'type_identifier' || gc.type === 'generic_type' || gc.type === 'nested_type_identifier') {
                parents.push(getNodeText(gc));
            }
        }
    }
    const body = node.childForFieldName('body');
    const methods = [];
    const fields = [];
    if (body) {
        for (let i = 0; i < body.childCount; i++) {
            const member = body.child(i);
            if (!member)
                continue;
            if (member.type === 'method_signature' || member.type === 'call_signature') {
                const methodName = member.type === 'call_signature'
                    ? '(call)'
                    : (getIdentifier(member, 'name') ?? getNodeText(member.child(0) ?? member));
                const params = member.childForFieldName('parameters');
                const typeAnn = member.childForFieldName('return_type') ?? member.childForFieldName('type');
                methods.push({
                    name: methodName,
                    return_type: typeAnn ? getNodeText(typeAnn).replace(/^:\s*/, '') : null,
                    parameters: params ? extractJSParameters(params) : [],
                    annotations: [],
                    // An interface member has no body and therefore no modifiers in the
                    // class sense; `readonly` / `?` live on property signatures.
                    modifiers: [],
                    start_line: member.startPosition.row + 1,
                    end_line: member.endPosition.row + 1,
                });
                continue;
            }
            if (member.type === 'property_signature') {
                const fieldName = getIdentifier(member, 'name') ?? getNodeText(member.child(0) ?? member);
                const typeNode = member.childForFieldName('type');
                const modifiers = [];
                const text = getNodeText(member);
                if (/^\s*readonly\b/.test(text))
                    modifiers.push('readonly');
                if (/\?\s*:/.test(text))
                    modifiers.push('optional');
                fields.push({
                    name: fieldName,
                    type: typeNode ? getNodeText(typeNode).replace(/^:\s*/, '') : null,
                    modifiers,
                    annotations: [],
                });
            }
        }
    }
    return {
        name,
        kind: 'interface',
        package: null,
        extends: parents[0] ?? null,
        implements: parents.slice(1),
        annotations: [],
        methods,
        fields,
        start_line: node.startPosition.row + 1,
        end_line: node.endPosition.row + 1,
    };
}
function extractJSClassInfo(node) {
    const name = getIdentifier(node, 'name') ?? 'Anonymous';
    // Extract superclass (extends)
    let extendsType = null;
    // Try to find class_heritage or heritage node
    for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (!child)
            continue;
        // In tree-sitter-javascript, extends is a class_heritage node
        if (child.type === 'class_heritage') {
            // Find the identifier inside class_heritage
            for (let j = 0; j < child.childCount; j++) {
                const grandChild = child.child(j);
                if (grandChild && grandChild.type === 'identifier') {
                    extendsType = getNodeText(grandChild);
                    break;
                }
                // Also check for member_expression (e.g., Module.Class)
                if (grandChild && grandChild.type === 'member_expression') {
                    extendsType = getNodeText(grandChild);
                    break;
                }
            }
            break;
        }
    }
    // Extract body
    const body = node.childForFieldName('body');
    const methods = body ? extractJSMethods(body) : [];
    const fields = body ? extractJSFields(body) : [];
    return {
        name,
        kind: 'class',
        package: null,
        extends: extendsType,
        implements: [],
        annotations: [],
        methods,
        fields,
        start_line: node.startPosition.row + 1,
        end_line: node.endPosition.row + 1,
    };
}
/**
 * Extract the name of a `decorator` node (TypeScript / NestJS / Angular etc).
 *
 * The grammar permits three shapes:
 *   @Foo            → decorator > identifier
 *   @Foo('bar')     → decorator > call_expression > identifier
 *   @ns.Foo         → decorator > member_expression (use .property)
 *   @ns.Foo('bar')  → decorator > call_expression > member_expression
 */
function extractDecoratorName(node) {
    // tree-sitter-typescript stores the decorator expression as namedChild(0)
    const child = node.namedChildCount > 0 ? node.namedChild(0) : null;
    if (!child)
        return null;
    if (child.type === 'identifier')
        return getNodeText(child);
    if (child.type === 'call_expression') {
        const fn = child.childForFieldName('function');
        if (fn) {
            if (fn.type === 'identifier')
                return getNodeText(fn);
            if (fn.type === 'member_expression') {
                const propNode = fn.childForFieldName('property');
                if (propNode)
                    return getNodeText(propNode);
            }
        }
    }
    if (child.type === 'member_expression') {
        const propNode = child.childForFieldName('property');
        if (propNode)
            return getNodeText(propNode);
    }
    return null;
}
/**
 * Extract JavaScript methods from a class body.
 *
 * Method-level decorators (TS / NestJS / Angular) appear as preceding
 * `decorator` siblings of `method_definition` inside `class_body`. We accumulate
 * them as we walk children and attach to the very next `method_definition`.
 *
 * IMPORTANT: `pendingDecorators` is reset on ANY non-decorator class member
 * (field, accessor, abstract signature, …), not just method_definition. A
 * decorator preceding a field like
 *
 *   @Inject('USER_REPO') private repo: Repository<User>;
 *   @Get('search') async search(...) { ... }
 *
 * belongs to the field, not the method below. Failing to reset after the
 * field_definition would silently transfer `Inject` onto `search.annotations`,
 * polluting the IR consumed by taint-matcher.ts (`matchesAnnotation` against
 * `pattern.method_annotation`).
 */
function extractJSMethods(body) {
    const methods = [];
    let pendingDecorators = [];
    for (let i = 0; i < body.childCount; i++) {
        const child = body.child(i);
        if (!child)
            continue;
        if (child.type === 'decorator') {
            const name = extractDecoratorName(child);
            if (name)
                pendingDecorators.push(name);
            continue;
        }
        // Tree-sitter emits comments as anonymous children of `class_body`.
        // A `// note` line between a decorator and its method must NOT clear
        // the pending decorator list — skip without resetting.
        if (child.type === 'comment')
            continue;
        if (child.type === 'method_definition') {
            const m = extractJSMethodInfo(child);
            if (pendingDecorators.length > 0) {
                m.annotations = pendingDecorators;
            }
            methods.push(m);
        }
        // Reset pending decorators on ANY non-decorator, non-comment child
        // (method, field, accessor, abstract_method_signature,
        // public_field_definition, …). Decorators only ever apply to the
        // immediately-following member.
        pendingDecorators = [];
    }
    return methods;
}
/**
 * Extract JavaScript method information.
 */
function extractJSMethodInfo(node) {
    const nameNode = node.childForFieldName('name');
    const name = nameNode ? getNodeText(nameNode) : 'anonymous';
    // Extract parameters
    const params = node.childForFieldName('parameters');
    const parameters = params ? extractJSParameters(params) : [];
    // Check if it's a getter/setter
    const modifiers = [];
    for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (child) {
            if (child.type === 'get')
                modifiers.push('getter');
            if (child.type === 'set')
                modifiers.push('setter');
            if (child.type === 'static')
                modifiers.push('static');
            if (child.type === 'async')
                modifiers.push('async');
        }
    }
    return {
        name,
        return_type: null, // JavaScript doesn't have explicit return types
        parameters,
        annotations: [],
        modifiers,
        start_line: node.startPosition.row + 1,
        end_line: node.endPosition.row + 1,
    };
}
/**
 * Extract JavaScript function declaration information.
 */
function extractJSFunctionInfo(node) {
    const nameNode = node.childForFieldName('name');
    const name = nameNode ? getNodeText(nameNode) : 'anonymous';
    // Extract parameters
    const params = node.childForFieldName('parameters');
    const parameters = params ? extractJSParameters(params) : [];
    // Check for async/generator
    const modifiers = [];
    for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (child) {
            if (child.type === 'async')
                modifiers.push('async');
            if (child.type === '*')
                modifiers.push('generator');
        }
    }
    return {
        name,
        return_type: null,
        parameters,
        annotations: [],
        modifiers,
        start_line: node.startPosition.row + 1,
        end_line: node.endPosition.row + 1,
    };
}
/**
 * Extract named arrow functions (const foo = () => {})
 */
function extractNamedArrowFunctions(tree, cache) {
    const functions = [];
    // Find top-level variable declarations with arrow functions
    const declarations = [
        ...getNodesFromCache(tree.rootNode, 'lexical_declaration', cache),
        ...getNodesFromCache(tree.rootNode, 'variable_declaration', cache),
    ];
    for (const decl of declarations) {
        // Only process top-level declarations
        if (decl.parent?.type !== 'program' && decl.parent?.type !== 'export_statement') {
            continue;
        }
        const declarators = findNodes(decl, 'variable_declarator');
        for (const declarator of declarators) {
            const nameNode = declarator.childForFieldName('name');
            const valueNode = declarator.childForFieldName('value');
            if (nameNode && nameNode.type === 'identifier' && valueNode && isJSFunctionValue(valueNode)) {
                functions.push(jsFunctionValueInfo(getNodeText(nameNode), valueNode, declarator));
            }
        }
    }
    return functions;
}
/** An arrow function or a function expression. */
function isJSFunctionValue(node) {
    return node.type === 'arrow_function' || node.type === 'function_expression' || node.type === 'function';
}
/**
 * A `<module>` method for the function value `fn` bound under `name`,
 * spanning `range` (the declarator, assignment or property that binds it).
 */
function jsFunctionValueInfo(name, fn, range) {
    const params = fn.childForFieldName('parameters');
    const parameters = params ? extractJSParameters(params) : [];
    // A single arrow parameter without parentheses: `x => …`.
    if (!params) {
        const paramNode = fn.childForFieldName('parameter');
        if (paramNode && paramNode.type === 'identifier') {
            parameters.push({
                name: getNodeText(paramNode),
                type: null,
                annotations: [],
                line: paramNode.startPosition.row + 1,
            });
        }
    }
    const modifiers = [];
    for (let i = 0; i < fn.childCount; i++) {
        const child = fn.child(i);
        if (child && child.type === 'async') {
            modifiers.push('async');
            break;
        }
    }
    return {
        name,
        return_type: null,
        parameters,
        annotations: [],
        modifiers,
        start_line: range.startPosition.row + 1,
        end_line: range.endPosition.row + 1,
    };
}
/** `exports` or `module.exports`. */
function isCommonJsExportsObject(node) {
    if (!node)
        return false;
    if (node.type === 'identifier')
        return getNodeText(node) === 'exports';
    if (node.type !== 'member_expression')
        return false;
    const obj = node.childForFieldName('object');
    const prop = node.childForFieldName('property');
    return obj?.type === 'identifier' && getNodeText(obj) === 'module'
        && !!prop && getNodeText(prop) === 'exports';
}
/** The property name of an object key node (`fn`, `'fn'`, `"fn"`), or null when computed. */
function jsPropertyKeyName(key) {
    if (!key)
        return null;
    if (key.type === 'property_identifier' || key.type === 'identifier')
        return getNodeText(key);
    if (key.type === 'string') {
        const m = /^(['"])([A-Za-z_$][\w$]*)\1$/.exec(getNodeText(key));
        return m ? m[2] : null;
    }
    return null;
}
/**
 * Functions a module exports without declaring them under that name, as
 * `<module>` methods named by the exported key, so a call from another file
 * can be resolved to them:
 *   - CommonJS `exports.fn = …` and `module.exports.fn = …`;
 *   - the function-valued properties and methods of `module.exports = { … }`
 *     and of `export default { … }`;
 *   - `module.exports = function …` / `module.exports = (…) => …` and an
 *     anonymous `export default function …` / `export default (…) => …`,
 *     named by the function's own name when it has one, else `default`.
 * Only top-level statements count.
 */
function extractModuleExportFunctions(root) {
    const out = [];
    const fromObject = (obj) => {
        for (let i = 0; i < obj.namedChildCount; i++) {
            const member = obj.namedChild(i);
            if (!member)
                continue;
            if (member.type === 'pair') {
                const name = jsPropertyKeyName(member.childForFieldName('key'));
                const value = member.childForFieldName('value');
                if (name && value && isJSFunctionValue(value))
                    out.push(jsFunctionValueInfo(name, value, member));
            }
            else if (member.type === 'method_definition') {
                const name = jsPropertyKeyName(member.childForFieldName('name'));
                if (name)
                    out.push(jsFunctionValueInfo(name, member, member));
            }
        }
    };
    const ownName = (fn) => {
        const n = fn.childForFieldName('name');
        return n ? getNodeText(n) : 'default';
    };
    for (let i = 0; i < root.namedChildCount; i++) {
        const stmt = root.namedChild(i);
        if (!stmt)
            continue;
        if (stmt.type === 'expression_statement') {
            const asn = stmt.namedChild(0);
            if (asn?.type !== 'assignment_expression')
                continue;
            const left = asn.childForFieldName('left');
            const right = asn.childForFieldName('right');
            if (!left || !right || left.type !== 'member_expression')
                continue;
            if (isCommonJsExportsObject(left)) {
                if (getNodeText(left) !== 'module.exports')
                    continue;
                if (isJSFunctionValue(right))
                    out.push(jsFunctionValueInfo(ownName(right), right, stmt));
                else if (right.type === 'object')
                    fromObject(right);
            }
            else if (isCommonJsExportsObject(left.childForFieldName('object'))) {
                const name = jsPropertyKeyName(left.childForFieldName('property'));
                if (name && isJSFunctionValue(right))
                    out.push(jsFunctionValueInfo(name, right, stmt));
            }
        }
        else if (stmt.type === 'export_statement') {
            const value = stmt.childForFieldName('value');
            if (!value)
                continue;
            if (isJSFunctionValue(value))
                out.push(jsFunctionValueInfo(ownName(value), value, stmt));
            else if (value.type === 'object')
                fromObject(value);
        }
    }
    return out;
}
/**
 * Extract JavaScript parameters.
 */
function extractJSParameters(params) {
    const parameters = [];
    for (let i = 0; i < params.childCount; i++) {
        const child = params.child(i);
        if (!child)
            continue;
        // Skip punctuation
        if (child.type === ',' || child.type === '(' || child.type === ')')
            continue;
        if (child.type === 'identifier') {
            parameters.push({
                name: getNodeText(child),
                type: null,
                annotations: [],
                line: child.startPosition.row + 1,
            });
        }
        else if (child.type === 'assignment_pattern') {
            // Default parameter: x = defaultValue
            const leftNode = child.childForFieldName('left');
            if (leftNode && leftNode.type === 'identifier') {
                parameters.push({
                    name: getNodeText(leftNode),
                    type: null,
                    annotations: [],
                    line: child.startPosition.row + 1,
                });
            }
        }
        else if (child.type === 'rest_pattern' || child.type === 'rest_element') {
            // Rest parameter: ...args
            const nameNode = child.namedChildCount > 0 ? child.namedChild(0) : null;
            if (nameNode && nameNode.type === 'identifier') {
                parameters.push({
                    name: '...' + getNodeText(nameNode),
                    type: null,
                    annotations: [],
                    line: child.startPosition.row + 1,
                });
            }
        }
        else if (child.type === 'object_pattern' || child.type === 'array_pattern') {
            // Destructuring parameter
            parameters.push({
                name: getNodeText(child),
                type: null,
                annotations: [],
                line: child.startPosition.row + 1,
            });
        }
        else if (child.type === 'required_parameter' || child.type === 'optional_parameter') {
            // TypeScript-grammar parameter: pattern (identifier or destructuring) + optional type_annotation
            const patternNode = child.childForFieldName('pattern');
            if (!patternNode)
                continue;
            let paramName;
            if (patternNode.type === 'identifier') {
                paramName = getNodeText(patternNode);
            }
            else if (patternNode.type === 'rest_pattern' || patternNode.type === 'rest_element') {
                const inner = patternNode.namedChildCount > 0 ? patternNode.namedChild(0) : null;
                if (!inner)
                    continue;
                paramName = '...' + getNodeText(inner);
            }
            else {
                // object_pattern, array_pattern, or assignment_pattern with default
                paramName = getNodeText(patternNode);
            }
            const typeNode = child.childForFieldName('type');
            let paramType = null;
            if (typeNode) {
                // type_annotation includes the leading ':'; strip it for storage parity with other languages
                paramType = getNodeText(typeNode).replace(/^:\s*/, '');
            }
            // Parameter decorators (NestJS @Query/@Param/@Body, Angular @Inject, etc.)
            // appear as `decorator` children of the required_parameter node itself.
            const decorators = [];
            for (let j = 0; j < child.childCount; j++) {
                const c = child.child(j);
                if (c && c.type === 'decorator') {
                    const name = extractDecoratorName(c);
                    if (name)
                        decorators.push(name);
                }
            }
            parameters.push({
                name: paramName,
                type: paramType,
                annotations: decorators,
                line: child.startPosition.row + 1,
            });
        }
    }
    return parameters;
}
/**
 * Extract JavaScript class fields.
 */
function extractJSFields(body) {
    const fields = [];
    for (let i = 0; i < body.childCount; i++) {
        const child = body.child(i);
        if (!child)
            continue;
        if (child.type === 'public_field_definition' || child.type === 'field_definition') {
            const nameNode = child.childForFieldName('name');
            const name = nameNode ? getNodeText(nameNode) : 'unknown';
            const modifiers = [];
            for (let j = 0; j < child.childCount; j++) {
                const modifier = child.child(j);
                if (modifier && modifier.type === 'static') {
                    modifiers.push('static');
                }
            }
            fields.push({
                name,
                type: null,
                modifiers,
                annotations: [],
            });
        }
    }
    return fields;
}
/**
 * Extract class information.
 */
function extractClassInfo(node) {
    const name = getIdentifier(node, 'name') ?? 'Unknown';
    const annotations = extractAnnotations(node);
    const modifiers = extractModifiers(node);
    // Extract superclass
    const superclass = node.childForFieldName('superclass');
    const extendsType = superclass ? extractTypeName(superclass) : null;
    // Extract interfaces - search for super_interfaces node
    const implementsList = extractImplementsList(node);
    // Extract body
    const body = node.childForFieldName('body');
    const methods = body ? extractMethods(body) : [];
    const fields = body ? extractFields(body) : [];
    // Get package from ancestors
    const pkg = extractPackageFromAncestors(node);
    return {
        name,
        kind: 'class',
        package: pkg,
        extends: extendsType,
        implements: implementsList,
        annotations,
        methods,
        fields,
        start_line: node.startPosition.row + 1,
        end_line: node.endPosition.row + 1,
    };
}
/**
 * Extract interface information.
 */
function extractInterfaceInfo(node) {
    const name = getIdentifier(node, 'name') ?? 'Unknown';
    const annotations = extractAnnotations(node);
    // Extract extended interfaces
    const extendsClause = node.childForFieldName('extends');
    const extendsList = extendsClause ? extractTypeList(extendsClause) : [];
    // Extract body
    const body = node.childForFieldName('body');
    const methods = body ? extractMethods(body) : [];
    const fields = body ? extractFields(body) : [];
    const pkg = extractPackageFromAncestors(node);
    return {
        name,
        kind: 'interface',
        package: pkg,
        extends: extendsList.length > 0 ? extendsList[0] : null,
        implements: extendsList.slice(1),
        annotations,
        methods,
        fields,
        start_line: node.startPosition.row + 1,
        end_line: node.endPosition.row + 1,
    };
}
/**
 * Extract enum information.
 */
function extractEnumInfo(node) {
    const name = getIdentifier(node, 'name') ?? 'Unknown';
    const annotations = extractAnnotations(node);
    // Extract interfaces
    const implementsList = extractImplementsList(node);
    // Extract body. After the constants, an enum's methods, constructors and
    // fields sit inside `enum_body_declarations`, one level below `enum_body`;
    // without walking it a static factory such as `Kind.fromInt(…)` is
    // declared nowhere (#1308).
    const body = node.childForFieldName('body');
    const methods = body ? extractMethods(body) : [];
    const fields = body ? extractFields(body) : [];
    for (const decls of body?.children ?? []) {
        if (decls?.type !== 'enum_body_declarations')
            continue;
        methods.push(...extractMethods(decls));
        fields.push(...extractFields(decls));
    }
    const pkg = extractPackageFromAncestors(node);
    return {
        name,
        kind: 'enum',
        package: pkg,
        extends: null,
        implements: implementsList,
        annotations,
        methods,
        fields,
        start_line: node.startPosition.row + 1,
        end_line: node.endPosition.row + 1,
    };
}
/**
 * Extract methods from a class/interface body.
 */
function extractMethods(body) {
    const methods = [];
    let precedingComment = null;
    for (let i = 0; i < body.childCount; i++) {
        const child = body.child(i);
        if (!child)
            continue;
        // Track block comments (Javadoc)
        if (child.type === 'block_comment') {
            precedingComment = child;
            continue;
        }
        if (child.type === 'method_declaration' || child.type === 'constructor_declaration') {
            methods.push(extractMethodInfo(child, precedingComment));
            precedingComment = null; // Reset after using
        }
        else if (child.type === 'compact_constructor_declaration') {
            // A record's `Name { … }` constructor: its parameters are the record
            // header's components, which the declaration does not repeat (#1308).
            const info = extractMethodInfo(child, precedingComment);
            const rec = body.parent?.type === 'record_declaration' ? body.parent : null;
            const params = rec?.childForFieldName('parameters');
            if (params)
                info.parameters = extractParameters(params);
            methods.push(info);
            precedingComment = null;
        }
        else {
            // Non-method, non-comment node - reset preceding comment
            precedingComment = null;
        }
    }
    return methods;
}
/**
 * Extract method information.
 */
function extractMethodInfo(node, precedingComment = null) {
    const isConstructor = node.type === 'constructor_declaration' || node.type === 'compact_constructor_declaration';
    const name = getIdentifier(node, 'name') ?? (isConstructor ? '<init>' : 'unknown');
    // Extract return type
    const returnTypeNode = node.childForFieldName('type');
    const returnType = returnTypeNode ? getNodeText(returnTypeNode) : (isConstructor ? null : 'void');
    // Extract parameters
    const params = node.childForFieldName('parameters');
    const parameters = params ? extractParameters(params) : [];
    // Extract annotations and modifiers
    const annotations = extractAnnotations(node);
    const modifiers = extractModifiers(node);
    // Check for @sanitizer in Javadoc comment
    if (precedingComment) {
        const commentText = getNodeText(precedingComment);
        if (commentText.includes('@sanitizer')) {
            annotations.push('sanitizer');
        }
    }
    return {
        name,
        return_type: returnType,
        parameters,
        annotations,
        modifiers,
        start_line: node.startPosition.row + 1,
        end_line: node.endPosition.row + 1,
    };
}
/**
 * Extract parameters from a formal_parameters node.
 */
function extractParameters(params) {
    const parameters = [];
    for (let i = 0; i < params.childCount; i++) {
        const child = params.child(i);
        if (!child)
            continue;
        if (child.type === 'formal_parameter' || child.type === 'spread_parameter') {
            const name = getIdentifier(child, 'name') ?? `arg${i}`;
            const typeNode = child.childForFieldName('type');
            const type = typeNode ? getNodeText(typeNode) : null;
            const annotations = extractAnnotations(child);
            const line = child.startPosition.row + 1;
            parameters.push({ name, type, annotations, line });
        }
    }
    return parameters;
}
/**
 * Extract fields from a class body.
 */
function extractFields(body) {
    const fields = [];
    for (let i = 0; i < body.childCount; i++) {
        const child = body.child(i);
        if (!child)
            continue;
        if (child.type === 'field_declaration') {
            const typeNode = child.childForFieldName('type');
            const type = typeNode ? getNodeText(typeNode) : null;
            const annotations = extractAnnotations(child);
            const modifiers = extractModifiers(child);
            // Extract declarators (there can be multiple: int a, b, c;)
            const declarators = findNodes(child, 'variable_declarator');
            for (const decl of declarators) {
                const name = getIdentifier(decl, 'name') ?? 'unknown';
                fields.push({ name, type, modifiers, annotations });
            }
        }
    }
    return fields;
}
/**
 * Extract annotations from a node.
 */
function extractAnnotations(node) {
    const annotations = [];
    // Look for modifiers node which contains annotations
    for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (!child)
            continue;
        if (child.type === 'modifiers') {
            for (let j = 0; j < child.childCount; j++) {
                const modifier = child.child(j);
                if (modifier?.type === 'marker_annotation' || modifier?.type === 'annotation') {
                    // Get the full annotation text without the @ symbol
                    let text = getNodeText(modifier);
                    if (text.startsWith('@')) {
                        text = text.substring(1);
                    }
                    annotations.push(text);
                }
            }
        }
        // Also check direct annotation children
        if (child.type === 'marker_annotation' || child.type === 'annotation') {
            let text = getNodeText(child);
            if (text.startsWith('@')) {
                text = text.substring(1);
            }
            annotations.push(text);
        }
    }
    return annotations;
}
/**
 * Extract modifiers (public, private, static, etc.) from a node.
 */
function extractModifiers(node) {
    const modifiers = [];
    const modifierKeywords = new Set([
        'public', 'private', 'protected', 'static', 'final',
        'abstract', 'synchronized', 'native', 'transient', 'volatile',
        // Java interface method with a body (`default void f() { … }`).
        'default',
    ]);
    for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (!child)
            continue;
        if (child.type === 'modifiers') {
            for (let j = 0; j < child.childCount; j++) {
                const modifier = child.child(j);
                if (modifier && modifierKeywords.has(modifier.type)) {
                    modifiers.push(modifier.type);
                }
            }
        }
        // Direct modifier children
        if (modifierKeywords.has(child.type)) {
            modifiers.push(child.type);
        }
    }
    return modifiers;
}
/**
 * Extract implements list from a class declaration.
 */
function extractImplementsList(node) {
    // Try field name first - this returns super_interfaces node
    let interfaces = node.childForFieldName('interfaces');
    // Also search for super_interfaces node directly
    if (!interfaces) {
        for (let i = 0; i < node.childCount; i++) {
            const child = node.child(i);
            if (child && child.type === 'super_interfaces') {
                interfaces = child;
                break;
            }
        }
    }
    if (!interfaces) {
        return [];
    }
    // super_interfaces contains a type_list - find it
    for (let i = 0; i < interfaces.childCount; i++) {
        const child = interfaces.child(i);
        if (child && child.type === 'type_list') {
            return extractTypeList(child);
        }
    }
    // Fallback to extracting directly from super_interfaces
    return extractTypeList(interfaces);
}
/**
 * Extract a list of types from a type_list or extends clause.
 */
function extractTypeList(node) {
    const types = [];
    for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (!child)
            continue;
        if (child.type === 'type_identifier' || child.type === 'generic_type' || child.type === 'scoped_type_identifier') {
            types.push(getNodeText(child));
        }
    }
    return types;
}
/**
 * Get identifier from a node by field name.
 */
function getIdentifier(node, fieldName) {
    const field = node.childForFieldName(fieldName);
    if (field) {
        return getNodeText(field);
    }
    return null;
}
/**
 * Extract type name from a type node, handling various type structures.
 */
function extractTypeName(node) {
    // For type_identifier, generic_type, scoped_type_identifier - use the text
    if (node.type === 'type_identifier' ||
        node.type === 'generic_type' ||
        node.type === 'scoped_type_identifier') {
        return getNodeText(node);
    }
    // For superclass node, find the actual type inside
    for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (child && (child.type === 'type_identifier' ||
            child.type === 'generic_type' ||
            child.type === 'scoped_type_identifier')) {
            return getNodeText(child);
        }
    }
    // Fallback to the node text
    return getNodeText(node);
}
/**
 * Extract package from ancestor nodes.
 */
function extractPackageFromAncestors(node) {
    let current = node.parent;
    while (current) {
        if (current.type === 'program') {
            const packageDecls = findNodes(current, 'package_declaration');
            if (packageDecls.length > 0) {
                const pkgDecl = packageDecls[0];
                // Try field name first
                const pkgNode = pkgDecl.childForFieldName('name');
                if (pkgNode) {
                    return getNodeText(pkgNode);
                }
                // Fall back to finding scoped_identifier or identifier
                for (let i = 0; i < pkgDecl.childCount; i++) {
                    const child = pkgDecl.child(i);
                    if (child && (child.type === 'scoped_identifier' || child.type === 'identifier')) {
                        return getNodeText(child);
                    }
                }
            }
        }
        current = current.parent;
    }
    return null;
}
// =============================================================================
// Rust Type Extraction
// =============================================================================
/**
 * Extract Rust types (structs, enums, traits, impl blocks, functions).
 */
function extractRustTypes(tree, cache) {
    const types = [];
    const root = tree.rootNode;
    // Extract structs
    const structs = getNodesFromCache(root, 'struct_item', cache);
    for (const structNode of structs) {
        types.push(extractRustStructInfo(structNode));
    }
    // Extract enums
    const enums = getNodesFromCache(root, 'enum_item', cache);
    for (const enumNode of enums) {
        types.push(extractRustEnumInfo(enumNode));
    }
    // Extract traits (as interfaces)
    const traits = getNodesFromCache(root, 'trait_item', cache);
    for (const traitNode of traits) {
        types.push(extractRustTraitInfo(traitNode));
    }
    // Extract impl blocks and merge methods into their types
    const impls = getNodesFromCache(root, 'impl_item', cache);
    for (const implNode of impls) {
        const implInfo = extractRustImplInfo(implNode);
        // Find existing type and add methods
        const existingType = types.find(t => t.name === implInfo.typeName);
        if (existingType) {
            existingType.methods.push(...implInfo.methods);
            if (implInfo.traitName) {
                existingType.implements.push(implInfo.traitName);
            }
        }
        else {
            // Create synthetic type for impl without struct definition
            types.push({
                name: implInfo.typeName,
                kind: 'class',
                package: null,
                extends: null,
                implements: implInfo.traitName ? [implInfo.traitName] : [],
                annotations: [],
                methods: implInfo.methods,
                fields: [],
                start_line: implNode.startPosition.row + 1,
                end_line: implNode.endPosition.row + 1,
            });
        }
    }
    // Extract standalone functions as a module-like type
    const functions = getNodesFromCache(root, 'function_item', cache);
    const topLevelFunctions = [];
    for (const func of functions) {
        // Only include top-level functions (not inside impl blocks)
        if (func.parent?.type === 'source_file') {
            topLevelFunctions.push(extractRustFunctionInfo(func));
        }
    }
    // Create a synthetic module type for standalone functions
    if (topLevelFunctions.length > 0) {
        types.push({
            name: '<module>',
            kind: 'class',
            package: null,
            extends: null,
            implements: [],
            annotations: [],
            methods: topLevelFunctions,
            fields: [],
            start_line: 1,
            end_line: root.endPosition.row + 1,
        });
    }
    return types;
}
/**
 * Extract Rust struct information.
 */
function extractRustStructInfo(node) {
    const nameNode = node.childForFieldName('name');
    const name = nameNode ? getNodeText(nameNode) : 'Anonymous';
    // Extract fields from field_declaration_list
    const fields = [];
    const fieldList = findChildByType(node, 'field_declaration_list');
    if (fieldList) {
        for (let i = 0; i < fieldList.childCount; i++) {
            const child = fieldList.child(i);
            if (child?.type === 'field_declaration') {
                const fieldNameNode = child.childForFieldName('name');
                const fieldTypeNode = child.childForFieldName('type');
                const visibility = extractRustVisibility(child);
                fields.push({
                    name: fieldNameNode ? getNodeText(fieldNameNode) : 'unknown',
                    type: fieldTypeNode ? getNodeText(fieldTypeNode) : null,
                    modifiers: visibility ? [visibility] : [],
                    annotations: [],
                });
            }
        }
    }
    // Extract visibility
    const visibility = extractRustVisibility(node);
    const annotations = visibility ? [visibility] : [];
    // Extract derive macros as annotations
    const derives = extractRustDerives(node);
    annotations.push(...derives);
    return {
        name,
        kind: 'class',
        package: null,
        extends: null,
        implements: [],
        annotations,
        methods: [], // Methods are added from impl blocks
        fields,
        start_line: node.startPosition.row + 1,
        end_line: node.endPosition.row + 1,
    };
}
/**
 * Extract Rust enum information.
 */
function extractRustEnumInfo(node) {
    const nameNode = node.childForFieldName('name');
    const name = nameNode ? getNodeText(nameNode) : 'Anonymous';
    // Extract variants as fields
    const fields = [];
    const body = node.childForFieldName('body');
    if (body) {
        for (let i = 0; i < body.childCount; i++) {
            const child = body.child(i);
            if (child?.type === 'enum_variant') {
                const variantName = child.childForFieldName('name');
                fields.push({
                    name: variantName ? getNodeText(variantName) : 'unknown',
                    type: null,
                    modifiers: [],
                    annotations: [],
                });
            }
        }
    }
    const visibility = extractRustVisibility(node);
    const annotations = visibility ? [visibility] : [];
    const derives = extractRustDerives(node);
    annotations.push(...derives);
    return {
        name,
        kind: 'enum',
        package: null,
        extends: null,
        implements: [],
        annotations,
        methods: [],
        fields,
        start_line: node.startPosition.row + 1,
        end_line: node.endPosition.row + 1,
    };
}
/**
 * Extract Rust trait information.
 */
function extractRustTraitInfo(node) {
    const nameNode = node.childForFieldName('name');
    const name = nameNode ? getNodeText(nameNode) : 'Anonymous';
    // Extract methods from trait body
    const methods = [];
    const body = node.childForFieldName('body');
    if (body) {
        for (let i = 0; i < body.childCount; i++) {
            const child = body.child(i);
            if (child?.type === 'function_signature_item' || child?.type === 'function_item') {
                methods.push(extractRustFunctionInfo(child));
            }
        }
    }
    const visibility = extractRustVisibility(node);
    return {
        name,
        kind: 'interface',
        package: null,
        extends: null,
        implements: [],
        annotations: visibility ? [visibility] : [],
        methods,
        fields: [],
        start_line: node.startPosition.row + 1,
        end_line: node.endPosition.row + 1,
    };
}
/**
 * Extract Rust impl block information.
 */
function extractRustImplInfo(node) {
    // impl Trait for Type or impl Type
    let typeName = 'Unknown';
    let traitName = null;
    const typeNode = node.childForFieldName('type');
    if (typeNode) {
        typeName = getNodeText(typeNode);
    }
    // Check for trait impl (impl Trait for Type)
    const traitNode = node.childForFieldName('trait');
    if (traitNode) {
        traitName = getNodeText(traitNode);
    }
    // Extract methods
    const methods = [];
    const body = node.childForFieldName('body');
    if (body) {
        for (let i = 0; i < body.childCount; i++) {
            const child = body.child(i);
            if (child?.type === 'function_item') {
                methods.push(extractRustFunctionInfo(child));
            }
        }
    }
    return { typeName, traitName, methods };
}
/**
 * Extract Rust function/method information.
 */
function extractRustFunctionInfo(node) {
    const nameNode = node.childForFieldName('name');
    const name = nameNode ? getNodeText(nameNode) : 'anonymous';
    // Extract parameters
    const paramsNode = node.childForFieldName('parameters');
    const parameters = paramsNode ? extractRustParameters(paramsNode) : [];
    // Extract return type
    const returnTypeNode = node.childForFieldName('return_type');
    const returnType = returnTypeNode ? getNodeText(returnTypeNode) : null;
    // Extract visibility and async modifier
    const modifiers = [];
    const visibility = extractRustVisibility(node);
    if (visibility)
        modifiers.push(visibility);
    // Check for async
    const functionModifiers = findChildByType(node, 'function_modifiers');
    if (functionModifiers) {
        for (let i = 0; i < functionModifiers.childCount; i++) {
            const child = functionModifiers.child(i);
            if (child?.type === 'async') {
                modifiers.push('async');
            }
        }
    }
    // Extract body for line count
    const body = node.childForFieldName('body');
    return {
        name,
        return_type: returnType,
        parameters,
        modifiers,
        annotations: [],
        start_line: node.startPosition.row + 1,
        end_line: node.endPosition.row + 1,
    };
}
/**
 * Extract Rust function parameters.
 */
function extractRustParameters(paramsNode) {
    const parameters = [];
    for (let i = 0; i < paramsNode.childCount; i++) {
        const child = paramsNode.child(i);
        if (!child)
            continue;
        if (child.type === 'parameter') {
            const pattern = child.childForFieldName('pattern');
            const typeNode = child.childForFieldName('type');
            parameters.push({
                name: pattern ? getNodeText(pattern) : 'arg',
                type: typeNode ? getNodeText(typeNode) : null,
                annotations: [],
                line: child.startPosition.row + 1,
            });
        }
        else if (child.type === 'self_parameter') {
            // &self, &mut self, self
            parameters.push({
                name: getNodeText(child),
                type: 'Self',
                annotations: [],
                line: child.startPosition.row + 1,
            });
        }
    }
    return parameters;
}
/**
 * Extract Rust visibility modifier (pub, pub(crate), etc.).
 */
function extractRustVisibility(node) {
    for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (child?.type === 'visibility_modifier') {
            return getNodeText(child);
        }
    }
    return null;
}
/**
 * Extract derive macros from Rust struct/enum.
 */
function extractRustDerives(node) {
    const derives = [];
    // Check for attribute items before the struct/enum
    let prev = node.previousSibling;
    while (prev) {
        if (prev.type === 'attribute_item') {
            const text = getNodeText(prev);
            // Parse #[derive(X, Y, Z)]
            const match = text.match(/#\[derive\(([^)]+)\)\]/);
            if (match) {
                const items = match[1].split(',').map(s => s.trim());
                derives.push(...items.map(d => `derive(${d})`));
            }
            else {
                // Other attributes like #[serde(rename_all = "camelCase")]
                derives.push(text.replace(/^#\[/, '').replace(/\]$/, ''));
            }
        }
        else {
            break;
        }
        prev = prev.previousSibling;
    }
    return derives;
}
// =============================================================================
// Go Type Extraction
// =============================================================================
/**
 * Extract Go types (structs, interfaces, and functions).
 */
function extractGoTypes(tree, cache) {
    const types = [];
    const root = tree.rootNode;
    // Extract type declarations (struct and interface)
    const typeDecls = getNodesFromCache(root, 'type_declaration', cache);
    for (const decl of typeDecls) {
        for (let i = 0; i < decl.childCount; i++) {
            const spec = decl.child(i);
            if (!spec || spec.type !== 'type_spec')
                continue;
            const nameNode = spec.childForFieldName('name');
            const typeNode = spec.childForFieldName('type');
            if (!nameNode || !typeNode)
                continue;
            const name = getNodeText(nameNode);
            const isInterface = typeNode.type === 'interface_type';
            const isStruct = typeNode.type === 'struct_type';
            if (!isStruct && !isInterface)
                continue;
            const fields = [];
            const methods = [];
            if (isStruct) {
                // Extract struct fields from field_declaration_list
                const fieldList = findChildByType(typeNode, 'field_declaration_list');
                if (fieldList) {
                    for (let j = 0; j < fieldList.childCount; j++) {
                        const field = fieldList.child(j);
                        if (!field || field.type !== 'field_declaration')
                            continue;
                        const fieldType = field.childForFieldName('type');
                        // `x, y int` declares two fields of one type.
                        for (let k = 0; k < field.childCount; k++) {
                            const fieldName = field.child(k);
                            if (!fieldName || fieldName.type !== 'field_identifier')
                                continue;
                            fields.push({
                                name: getNodeText(fieldName),
                                type: fieldType ? getNodeText(fieldType) : null,
                                modifiers: [],
                                annotations: [],
                            });
                        }
                    }
                }
            }
            // Find methods declared for this type (method_declaration with matching receiver)
            const methodDecls = getNodesFromCache(root, 'method_declaration', cache);
            for (const md of methodDecls) {
                const receiver = md.childForFieldName('receiver');
                if (!receiver)
                    continue;
                // The receiver's base type is this type: `(s *Service)`, `(Service)`,
                // `(s *Set[T])` — not a type whose name merely contains this one.
                if (goReceiverTypeName(receiver) === name) {
                    const methodNameNode = md.childForFieldName('name');
                    const params = md.childForFieldName('parameters');
                    const result = md.childForFieldName('result');
                    if (methodNameNode) {
                        methods.push({
                            name: getNodeText(methodNameNode),
                            return_type: result ? getNodeText(result) : null,
                            parameters: params ? extractGoParameters(params) : [],
                            annotations: [],
                            modifiers: [],
                            start_line: md.startPosition.row + 1,
                            end_line: md.endPosition.row + 1,
                        });
                    }
                }
            }
            // Extract package from package_clause
            let pkg = null;
            const pkgClause = findChildByType(root, 'package_clause');
            if (pkgClause) {
                for (let j = 0; j < pkgClause.childCount; j++) {
                    const child = pkgClause.child(j);
                    if (child && child.type === 'package_identifier') {
                        pkg = getNodeText(child);
                        break;
                    }
                }
            }
            types.push({
                name,
                kind: isInterface ? 'interface' : 'class',
                package: pkg,
                extends: null,
                implements: [],
                annotations: [],
                methods,
                fields,
                start_line: decl.startPosition.row + 1,
                end_line: decl.endPosition.row + 1,
            });
        }
    }
    // Extract standalone functions as a module-like type
    const functions = getNodesFromCache(root, 'function_declaration', cache);
    if (functions.length > 0) {
        const moduleFunctions = [];
        for (const func of functions) {
            const nameNode = func.childForFieldName('name');
            const params = func.childForFieldName('parameters');
            const result = func.childForFieldName('result');
            if (nameNode) {
                moduleFunctions.push({
                    name: getNodeText(nameNode),
                    return_type: result ? getNodeText(result) : null,
                    parameters: params ? extractGoParameters(params) : [],
                    annotations: [],
                    modifiers: [],
                    start_line: func.startPosition.row + 1,
                    end_line: func.endPosition.row + 1,
                });
            }
        }
        if (moduleFunctions.length > 0) {
            types.push({
                name: '<module>',
                kind: 'class',
                package: null,
                extends: null,
                implements: [],
                annotations: [],
                methods: moduleFunctions,
                fields: [],
                start_line: 1,
                end_line: root.endPosition.row + 1,
            });
        }
    }
    return types;
}
/**
 * The base type a Go method receiver (`parameter_list` node) names:
 * `(s *Service)` → `Service`, `(Service)` → `Service`, `(s *Set[T])` → `Set`.
 */
function goReceiverTypeName(receiver) {
    let decl = null;
    for (let i = 0; i < receiver.namedChildCount; i++) {
        const c = receiver.namedChild(i);
        if (c?.type === 'parameter_declaration') {
            decl = c;
            break;
        }
    }
    let t = decl?.childForFieldName('type') ?? null;
    for (let guard = 0; t && guard < 4; guard++) {
        if (t.type === 'type_identifier')
            return getNodeText(t);
        if (t.type === 'generic_type')
            t = t.childForFieldName('type');
        else if (t.type === 'pointer_type' || t.type === 'parenthesized_type')
            t = t.namedChild(0);
        else
            return undefined;
    }
    return undefined;
}
/**
 * Extract parameters from a Go parameter_list node. `a, b string` declares
 * two parameters of one type, at positions 0 and 1.
 */
function extractGoParameters(params) {
    const parameters = [];
    for (let i = 0; i < params.childCount; i++) {
        const child = params.child(i);
        if (!child || child.type !== 'parameter_declaration')
            continue;
        const typeNode = child.childForFieldName('type');
        for (let j = 0; j < child.childCount; j++) {
            const nameNode = child.child(j);
            if (!nameNode || nameNode.type !== 'identifier' || nameNode === typeNode)
                continue;
            parameters.push({
                name: getNodeText(nameNode),
                type: typeNode ? getNodeText(typeNode) : null,
                annotations: [],
                line: child.startPosition.row + 1,
            });
        }
    }
    return parameters;
}
/**
 * Find child node by type.
 */
function findChildByType(node, type) {
    for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (child?.type === type) {
            return child;
        }
    }
    return null;
}
//# sourceMappingURL=types.js.map