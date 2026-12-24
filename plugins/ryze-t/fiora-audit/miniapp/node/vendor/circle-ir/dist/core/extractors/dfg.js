/**
 * DFG (Data Flow Graph) builder
 *
 * Tracks variable definitions and uses for data flow analysis.
 */
import { findNodes, walkTree, getNodeText, getNodesFromCache } from '../parser.js';
/** While `buildJavaDFG` runs, Java defs/uses gain a column like JS/TS (cognium-dev#1196). */
let javaDefUseColumns = false;
/**
 * The 0-based column of `node` as a def/use property on the
 * JavaScript/TypeScript path (and on Java while `buildJavaDFG` runs). C# defs
 * created outside these helpers keep their shape. With the column, a def or use
 * on a line it shares with a nested function can be placed in the right body.
 */
function jsColumn(node, isJavaScript) {
    return isJavaScript || javaDefUseColumns ? { column: node.startPosition.column } : {};
}
/**
 * Detect language from tree structure.
 */
function detectLanguage(tree) {
    const root = tree.rootNode;
    // Check for JavaScript-specific nodes
    const jsNodeTypes = new Set([
        'arrow_function', 'lexical_declaration', 'function_declaration',
        'export_statement', 'import_statement', 'const', 'let'
    ]);
    // Check for Java-specific nodes
    const javaNodeTypes = new Set([
        'package_declaration', 'import_declaration', 'class_declaration',
        'method_declaration', 'annotation', 'throws'
    ]);
    let jsScore = 0;
    let javaScore = 0;
    // Walk first level children to detect language
    for (let i = 0; i < Math.min(root.childCount, 20); i++) {
        const child = root.child(i);
        if (!child)
            continue;
        if (jsNodeTypes.has(child.type))
            jsScore++;
        if (javaNodeTypes.has(child.type))
            javaScore++;
        // Check deeper for function bodies
        if (child.type === 'expression_statement') {
            const expr = child.child(0);
            if (expr?.type === 'call_expression')
                jsScore++;
        }
    }
    return jsScore > javaScore ? 'javascript' : 'java';
}
/**
 * Build DFG for all methods in the tree.
 */
export function buildDFG(tree, cache, language) {
    // Auto-detect language if not provided
    const effectiveLanguage = language ?? detectLanguage(tree);
    const isJavaScript = effectiveLanguage === 'javascript' || effectiveLanguage === 'typescript' || effectiveLanguage === 'tsx';
    if (isJavaScript) {
        return buildJavaScriptDFG(tree, cache);
    }
    if (effectiveLanguage === 'rust') {
        return buildRustDFG(tree, cache);
    }
    if (effectiveLanguage === 'bash') {
        return buildBashDFG(tree);
    }
    if (effectiveLanguage === 'go') {
        return buildGoDFG(tree);
    }
    if (effectiveLanguage === 'csharp') {
        return buildCSharpDFG(tree, cache);
    }
    return buildJavaDFG(tree, cache);
}
/**
 * Build DFG for C# (cognium-dev C#/.NET Phase-1, Slice 4).
 *
 * The spike found `buildJavaDFG` yields 0 defs on C# because the def-site node
 * names diverge (`parameter` vs `formal_parameter`, `local_declaration_statement`
 * vs `local_variable_declaration`). This is a self-contained C# builder — it
 * reuses the shared `extractUses`/`computeChains`/`currentScope`/
 * `extractParameterDefs` (the latter now recognises `parameter`) but does its own
 * C#-node def collection, so the delicate Java/JS path is untouched.
 *
 * Defs: method parameters, local declarations (`variable_declarator`), and
 * assignment targets (`assignment_expression.left` identifiers). Uses: every
 * identifier reference in a method body, with reaching defs resolved from scope.
 */
function buildCSharpDFG(tree, cache) {
    const defs = [];
    const uses = [];
    let defIdCounter = 1;
    let useIdCounter = 1;
    const scopeStack = [new Map()];
    const methods = [
        ...getNodesFromCache(tree.rootNode, 'method_declaration', cache),
        ...getNodesFromCache(tree.rootNode, 'constructor_declaration', cache),
        ...getNodesFromCache(tree.rootNode, 'local_function_statement', cache),
    ];
    for (const method of methods) {
        scopeStack.push(new Map());
        // Where this method's defs begin, so the reaching-def correction below stays
        // inside the method — `defs` accumulates across every method in the file.
        const methodDefStart = defs.length;
        // Parameters (kind: param).
        const params = method.childForFieldName('parameters');
        if (params) {
            for (const def of extractParameterDefs(params, defIdCounter)) {
                defs.push(def);
                currentScope(scopeStack).set(def.variable, def.id);
                defIdCounter++;
            }
        }
        const body = method.childForFieldName('body');
        if (body) {
            // Local declaration defs: `var q = …;` → variable_declarator.name.
            for (const decl of findNodes(body, 'variable_declarator')) {
                const nameNode = decl.childForFieldName('name');
                if (nameNode?.type === 'identifier') {
                    const name = getNodeText(nameNode);
                    const def = { id: defIdCounter++, variable: name, line: decl.startPosition.row + 1, kind: 'local' };
                    defs.push(def);
                    currentScope(scopeStack).set(name, def.id);
                }
            }
            // Assignment target defs: `x = …;` → assignment_expression.left.
            // `plainTargets` collects the targets of plain `=` assignments: the name
            // on the left is written, not read (`x += …` does read it).
            const plainTargets = [];
            for (const asn of findNodes(body, 'assignment_expression')) {
                const left = asn.childForFieldName('left');
                if (left?.type === 'identifier') {
                    const name = getNodeText(left);
                    const def = { id: defIdCounter++, variable: name, line: asn.startPosition.row + 1, kind: 'local' };
                    defs.push(def);
                    currentScope(scopeStack).set(name, def.id);
                    if (asn.children.some(c => c?.type === '=')) {
                        plainTargets.push({ name, line: left.startPosition.row + 1 });
                    }
                }
            }
            // Uses: all identifier references, reaching defs resolved from scope.
            const bodyUses = extractUses(body, useIdCounter, scopeStack, false);
            // `extractUses` reports the left-hand name of `s = q;` as a read of `s`,
            // which chains the previous `s` into the new one although nothing flows
            // between them. A sanitizer on the old value was then credited to the
            // new one (cognium-dev#579: encode, reassign to raw input, write). Uses
            // arrive in source order, so the target is the first use of that name on
            // its line.
            for (const target of plainTargets) {
                const idx = bodyUses.uses.findIndex(u => u.variable === target.name && u.line === target.line);
                if (idx !== -1)
                    bodyUses.uses.splice(idx, 1);
            }
            resolveReassignedUses(defs.slice(methodDefStart), bodyUses.uses);
            uses.push(...bodyUses.uses);
            useIdCounter = bodyUses.nextId;
        }
        scopeStack.pop();
    }
    // Field defs.
    const classes = getNodesFromCache(tree.rootNode, 'class_declaration', cache);
    for (const cls of classes) {
        const body = cls.childForFieldName('body');
        if (body) {
            for (const def of extractFieldDefs(body, defIdCounter)) {
                defs.push(def);
                currentScope(scopeStack).set(def.variable, def.id);
                defIdCounter++;
            }
        }
    }
    const chains = computeChains(defs, uses);
    return { defs, uses, chains };
}
/**
 * Build DFG for Java code.
 */
function buildJavaDFG(tree, cache) {
    multiLineValueLinks = [];
    javaDefUseColumns = true;
    try {
        return buildJavaDFGBody(tree, cache);
    }
    finally {
        javaDefUseColumns = false;
    }
}
function buildJavaDFGBody(tree, cache) {
    const defs = [];
    const uses = [];
    let defIdCounter = 1;
    let useIdCounter = 1;
    // Track definitions by variable name and scope for reaching definitions
    const scopeStack = [new Map()];
    // Find all method/constructor bodies
    const methods = [
        ...getNodesFromCache(tree.rootNode, 'method_declaration', cache),
        ...getNodesFromCache(tree.rootNode, 'constructor_declaration', cache),
    ];
    for (const method of methods) {
        // Start new scope for method
        scopeStack.push(new Map());
        // Extract parameters as definitions
        const params = method.childForFieldName('parameters');
        if (params) {
            const paramDefs = extractParameterDefs(params, defIdCounter);
            for (const def of paramDefs) {
                defs.push(def);
                currentScope(scopeStack).set(def.variable, def.id);
                defIdCounter++;
            }
        }
        // Process method body
        const body = method.childForFieldName('body');
        if (body) {
            const result = processBlock(body, defIdCounter, useIdCounter, scopeStack, false);
            defs.push(...result.defs);
            uses.push(...result.uses);
            defIdCounter = result.nextDefId;
            useIdCounter = result.nextUseId;
        }
        // Pop method scope
        scopeStack.pop();
    }
    // Static and instance initializer blocks run like method bodies
    for (const block of javaInitializerBlocks(tree, cache)) {
        scopeStack.push(new Map());
        const result = processBlock(block, defIdCounter, useIdCounter, scopeStack, false);
        defs.push(...result.defs);
        uses.push(...result.uses);
        defIdCounter = result.nextDefId;
        useIdCounter = result.nextUseId;
        scopeStack.pop();
    }
    // Also extract field definitions
    const classes = getNodesFromCache(tree.rootNode, 'class_declaration', cache);
    for (const cls of classes) {
        const body = cls.childForFieldName('body');
        if (body) {
            const fieldDefs = extractFieldDefs(body, defIdCounter);
            for (const def of fieldDefs) {
                defs.push(def);
                currentScope(scopeStack).set(def.variable, def.id);
                defIdCounter++;
            }
        }
    }
    // Compute def-use chains
    const chains = computeChains(defs, uses);
    linkMultiLineValues(chains, uses);
    return { defs, uses, chains };
}
/**
 * The bodies of `static { … }` blocks and of instance initializers (a block
 * directly in a class or enum body), in source order. A block of an anonymous
 * or local class inside a method, constructor, lambda or another initializer
 * is left out: it is already processed as part of that enclosing body.
 */
function javaInitializerBlocks(tree, cache) {
    const blocks = [];
    for (const init of getNodesFromCache(tree.rootNode, 'static_initializer', cache)) {
        const block = init.namedChildren.find(c => c?.type === 'block');
        if (block && !insideJavaBody(init))
            blocks.push(block);
    }
    for (const type of ['class_body', 'enum_body_declarations']) {
        for (const body of getNodesFromCache(tree.rootNode, type, cache)) {
            if (insideJavaBody(body))
                continue;
            for (const child of body.namedChildren) {
                if (child?.type === 'block')
                    blocks.push(child);
            }
        }
    }
    return blocks.sort((a, b) => a.startIndex - b.startIndex);
}
/** Whether `node` sits inside a method, constructor, lambda or initializer block. */
function insideJavaBody(node) {
    for (let cur = node.parent; cur; cur = cur.parent) {
        switch (cur.type) {
            case 'method_declaration':
            case 'constructor_declaration':
            case 'lambda_expression':
            case 'static_initializer':
                return true;
            case 'block':
                if (cur.parent?.type === 'class_body' || cur.parent?.type === 'enum_body_declarations')
                    return true;
        }
    }
    return false;
}
/**
 * Build DFG for JavaScript/TypeScript code.
 */
function buildJavaScriptDFG(tree, cache) {
    const defs = [];
    const uses = [];
    let defIdCounter = 1;
    let useIdCounter = 1;
    // Track definitions by variable name and scope for reaching definitions
    const scopeStack = [new Map()];
    // Find all function bodies (function declarations, arrow functions, method definitions)
    const functions = [
        ...getNodesFromCache(tree.rootNode, 'function_declaration', cache),
        ...getNodesFromCache(tree.rootNode, 'arrow_function', cache),
        ...getNodesFromCache(tree.rootNode, 'method_definition', cache),
        ...getNodesFromCache(tree.rootNode, 'function', cache),
        ...getNodesFromCache(tree.rootNode, 'function_expression', cache),
    ];
    for (const func of functions) {
        // Start new scope for function
        scopeStack.push(new Map());
        // Extract parameters as definitions
        const params = func.childForFieldName('parameters') ?? func.childForFieldName('parameter');
        if (params) {
            const paramDefs = extractJSParameterDefs(params, defIdCounter);
            for (const def of paramDefs) {
                defs.push(def);
                currentScope(scopeStack).set(def.variable, def.id);
                defIdCounter++;
            }
        }
        // Process function body
        const body = func.childForFieldName('body');
        if (body) {
            if (body.type === 'statement_block') {
                const result = processBlock(body, defIdCounter, useIdCounter, scopeStack, true);
                defs.push(...result.defs);
                uses.push(...result.uses);
                defIdCounter = result.nextDefId;
                useIdCounter = result.nextUseId;
            }
            else {
                // Arrow function with expression body
                const exprUses = extractUses(body, useIdCounter, scopeStack, true);
                uses.push(...exprUses.uses);
                useIdCounter = exprUses.nextId;
            }
        }
        // Pop function scope
        scopeStack.pop();
    }
    // Process top-level variable declarations
    const topLevelDecls = [
        ...getNodesFromCache(tree.rootNode, 'lexical_declaration', cache),
        ...getNodesFromCache(tree.rootNode, 'variable_declaration', cache),
    ].filter(node => node.parent?.type === 'program' || node.parent?.type === 'export_statement');
    for (const decl of topLevelDecls) {
        const declarators = findNodes(decl, 'variable_declarator');
        for (const declarator of declarators) {
            const nameNode = declarator.childForFieldName('name');
            if (nameNode && nameNode.type === 'identifier') {
                const name = getNodeText(nameNode);
                const def = {
                    id: defIdCounter++,
                    variable: name,
                    line: declarator.startPosition.row + 1,
                    column: declarator.startPosition.column,
                    kind: 'local',
                };
                defs.push(def);
                currentScope(scopeStack).set(name, def.id);
                // Process initializer for uses
                const init = declarator.childForFieldName('value');
                if (init) {
                    const initUses = extractUses(init, useIdCounter, scopeStack, true);
                    uses.push(...initUses.uses);
                    useIdCounter = initUses.nextId;
                }
            }
        }
    }
    // Process top-level expression statements (e.g., eval(payload), func calls)
    // These are not inside any function body, so they need explicit handling
    const topLevelStmts = tree.rootNode.children.filter(node => node.type === 'expression_statement');
    for (const stmt of topLevelStmts) {
        const expr = stmt.child(0);
        if (expr) {
            const result = processExpression(expr, defIdCounter, useIdCounter, scopeStack, true);
            defs.push(...result.defs);
            uses.push(...result.uses);
            defIdCounter = result.nextDefId;
            useIdCounter = result.nextUseId;
        }
    }
    // Also extract class field definitions
    const classes = getNodesFromCache(tree.rootNode, 'class_declaration', cache);
    for (const cls of classes) {
        const body = cls.childForFieldName('body');
        if (body) {
            const fieldDefs = extractJSFieldDefs(body, defIdCounter);
            for (const def of fieldDefs) {
                defs.push(def);
                currentScope(scopeStack).set(def.variable, def.id);
                defIdCounter++;
            }
        }
    }
    // Compute def-use chains
    const chains = computeChains(defs, uses);
    linkMultiLineValues(chains, uses);
    return { defs, uses, chains };
}
/**
 * Process a block of statements.
 */
function processBlock(block, startDefId, startUseId, scopeStack, isJavaScript) {
    const defs = [];
    const uses = [];
    let defId = startDefId;
    let useId = startUseId;
    // Process each statement
    for (let i = 0; i < block.childCount; i++) {
        const stmt = block.child(i);
        if (!stmt)
            continue;
        const result = processStatement(stmt, defId, useId, scopeStack, isJavaScript);
        defs.push(...result.defs);
        uses.push(...result.uses);
        defId = result.nextDefId;
        useId = result.nextUseId;
    }
    return { defs, uses, nextDefId: defId, nextUseId: useId };
}
/**
 * A local whose initializer wraps over several lines holds uses on lines after
 * the definition's own line, and `computeChains` links a use to a definition
 * only on the same line. Java (`label = new String(\n  Base64.decode(\n
 * picked.getBytes()));`, cognium-dev#597) and JavaScript / TypeScript (a
 * multi-line object literal `const doc = {\n  issuer: 'https://' + host,\n};`,
 * cognium-dev#900) record each such definition here with the uses of its value;
 * `buildJavaDFG` and `buildJavaScriptDFG` link them once every use has its final
 * reaching definition.
 */
let multiLineValueLinks = [];
/** Nodes inside a value that have their own statements: their uses do not feed the value itself. */
const JAVA_OWN_BODY_NODES = ['lambda_expression', 'class_body', 'switch_expression'];
const JS_OWN_BODY_NODES = ['arrow_function', 'function_expression', 'function', 'generator_function', 'class', 'class_body', 'method_definition'];
function recordMultiLineValue(value, defId, valueUses, isJavaScript) {
    if (value.endPosition.row <= value.startPosition.row)
        return;
    // A lambda, function, class or switch expression inside the value has its own
    // statements; their uses do not feed the value itself. Leave those alone.
    if ((isJavaScript ? JS_OWN_BODY_NODES : JAVA_OWN_BODY_NODES).some(t => findNodes(value, t).length > 0))
        return;
    const useIds = valueUses.filter(u => u.line > value.startPosition.row + 1).map(u => u.id);
    if (useIds.length > 0)
        multiLineValueLinks.push({ defId, useIds });
}
/** Chain each use inside a wrapped value to the definition it feeds (#597). */
function linkMultiLineValues(chains, uses) {
    if (multiLineValueLinks.length === 0)
        return;
    const useById = new Map();
    for (const u of uses)
        useById.set(u.id, u);
    const seen = new Set(chains.map(c => `${c.from_def}|${c.to_def}|${c.via}`));
    for (const { defId, useIds } of multiLineValueLinks) {
        for (const id of useIds) {
            const u = useById.get(id);
            if (!u || u.def_id === null || u.def_id === defId)
                continue;
            const key = `${u.def_id}|${defId}|${u.variable}`;
            if (seen.has(key))
                continue;
            seen.add(key);
            chains.push({ from_def: u.def_id, to_def: defId, via: u.variable });
        }
    }
    chains.sort((a, b) => a.from_def - b.from_def || a.to_def - b.to_def);
    multiLineValueLinks = [];
}
/**
 * Process a single statement.
 */
function processStatement(stmt, startDefId, startUseId, scopeStack, isJavaScript) {
    const defs = [];
    const uses = [];
    let defId = startDefId;
    let useId = startUseId;
    switch (stmt.type) {
        case 'local_variable_declaration':
        case 'lexical_declaration':
        case 'variable_declaration': {
            // Extract variable definitions (Java: local_variable_declaration, JS: lexical_declaration/variable_declaration)
            const declarators = findNodes(stmt, 'variable_declarator');
            for (const decl of declarators) {
                const nameNode = decl.childForFieldName('name');
                let declaredDefId = null;
                if (nameNode) {
                    // Handle simple identifiers
                    if (nameNode.type === 'identifier') {
                        const name = getNodeText(nameNode);
                        const def = {
                            id: defId++,
                            variable: name,
                            line: decl.startPosition.row + 1,
                            ...jsColumn(decl, isJavaScript),
                            kind: 'local',
                        };
                        defs.push(def);
                        currentScope(scopeStack).set(name, def.id);
                        markDeclared(currentScope(scopeStack), name);
                        declaredDefId = def.id;
                    }
                    else if (isJavaScript) {
                        // Handle destructuring patterns in JavaScript
                        const destructDefs = extractDestructuringDefs(nameNode, defId);
                        for (const def of destructDefs) {
                            defs.push(def);
                            currentScope(scopeStack).set(def.variable, def.id);
                            defId++;
                        }
                    }
                    // Process initializer for uses
                    const init = decl.childForFieldName('value');
                    if (init) {
                        if (javaDefUseColumns) {
                            for (const lam of findNodes(init, 'lambda_expression')) {
                                const lamResult = processJavaLambdaExpression(lam, defId, useId, scopeStack);
                                defs.push(...lamResult.defs);
                                uses.push(...lamResult.uses);
                                defId = lamResult.nextDefId;
                                useId = lamResult.nextUseId;
                            }
                        }
                        const initUses = extractUses(init, useId, scopeStack, isJavaScript);
                        uses.push(...initUses.uses);
                        useId = initUses.nextId;
                        if (declaredDefId !== null)
                            recordMultiLineValue(init, declaredDefId, initUses.uses, isJavaScript);
                    }
                }
            }
            break;
        }
        case 'expression_statement': {
            // Process the expression for defs and uses
            const expr = stmt.child(0);
            if (expr) {
                const result = processExpression(expr, defId, useId, scopeStack, isJavaScript);
                defs.push(...result.defs);
                uses.push(...result.uses);
                defId = result.nextDefId;
                useId = result.nextUseId;
            }
            break;
        }
        case 'return_statement': {
            // Extract uses from return expression
            const returnExpr = stmt.child(1); // Skip 'return' keyword
            if (returnExpr && returnExpr.type !== ';') {
                const exprUses = extractUses(returnExpr, useId, scopeStack, isJavaScript);
                uses.push(...exprUses.uses);
                useId = exprUses.nextId;
            }
            break;
        }
        case 'if_statement': {
            // Process condition
            const condition = stmt.childForFieldName('condition');
            if (condition) {
                const condUses = extractUses(condition, useId, scopeStack, isJavaScript);
                uses.push(...condUses.uses);
                useId = condUses.nextId;
            }
            // Process branches
            const consequence = stmt.childForFieldName('consequence');
            const alternative = stmt.childForFieldName('alternative');
            const topAlts = alternateDefs.get(currentScope(scopeStack));
            const before = new Map();
            if (topAlts)
                for (const [name, ids] of topAlts)
                    before.set(name, [...ids]);
            let armA = null;
            let armB = null;
            if (consequence) {
                const result = processArm(consequence, defId, useId, scopeStack, isJavaScript);
                armA = result.popped;
                defs.push(...result.defs);
                uses.push(...result.uses);
                defId = result.nextDefId;
                useId = result.nextUseId;
            }
            if (alternative) {
                const result = processArm(alternative, defId, useId, scopeStack, isJavaScript);
                armB = result.popped;
                defs.push(...result.defs);
                uses.push(...result.uses);
                defId = result.nextDefId;
                useId = result.nextUseId;
            }
            // An `else if` arm is merged too: its own merge has already put the chain's
            // final def on the arm's scope only when every arm of the chain assigns, so
            // a chain with no final `else` (or one arm that skips the name) keeps the
            // reaching def.
            if (armA && armB) {
                mergeIfElseDefs(armA, armB, before, scopeStack);
            }
            break;
        }
        case 'for_statement':
        case 'enhanced_for_statement':
        case 'for_in_statement':
        case 'for_of_statement':
        case 'while_statement':
        case 'do_statement': {
            // Process loop variable definitions (Java: enhanced for, JS: for-in/for-of)
            if (stmt.type === 'enhanced_for_statement') {
                const varName = stmt.childForFieldName('name');
                if (varName) {
                    const def = {
                        id: defId++,
                        variable: getNodeText(varName),
                        line: varName.startPosition.row + 1,
                        kind: 'local',
                    };
                    defs.push(def);
                    currentScope(scopeStack).set(def.variable, def.id);
                }
                const value = stmt.childForFieldName('value');
                if (value) {
                    const valueUses = extractUses(value, useId, scopeStack, isJavaScript);
                    uses.push(...valueUses.uses);
                    useId = valueUses.nextId;
                }
            }
            else if (isJavaScript && (stmt.type === 'for_in_statement' || stmt.type === 'for_of_statement')) {
                // Handle for-in/for-of in JavaScript
                const left = stmt.childForFieldName('left');
                if (left) {
                    if (left.type === 'identifier') {
                        const def = {
                            id: defId++,
                            variable: getNodeText(left),
                            line: left.startPosition.row + 1,
                            column: left.startPosition.column,
                            kind: 'local',
                        };
                        defs.push(def);
                        currentScope(scopeStack).set(def.variable, def.id);
                    }
                    else if (left.type === 'lexical_declaration' || left.type === 'variable_declaration') {
                        // const x of array
                        const declarators = findNodes(left, 'variable_declarator');
                        for (const decl of declarators) {
                            const nameNode = decl.childForFieldName('name');
                            if (nameNode && nameNode.type === 'identifier') {
                                const def = {
                                    id: defId++,
                                    variable: getNodeText(nameNode),
                                    line: nameNode.startPosition.row + 1,
                                    column: nameNode.startPosition.column,
                                    kind: 'local',
                                };
                                defs.push(def);
                                currentScope(scopeStack).set(def.variable, def.id);
                            }
                        }
                    }
                }
                const right = stmt.childForFieldName('right');
                if (right) {
                    const rightUses = extractUses(right, useId, scopeStack, isJavaScript);
                    uses.push(...rightUses.uses);
                    useId = rightUses.nextId;
                }
            }
            // Process condition
            const condition = stmt.childForFieldName('condition');
            if (condition) {
                const condUses = extractUses(condition, useId, scopeStack, isJavaScript);
                uses.push(...condUses.uses);
                useId = condUses.nextId;
            }
            // Process body
            const body = stmt.childForFieldName('body');
            if (body) {
                const result = processArm(body, defId, useId, scopeStack, isJavaScript);
                defs.push(...result.defs);
                uses.push(...result.uses);
                defId = result.nextDefId;
                useId = result.nextUseId;
            }
            break;
        }
        case 'switch_expression':
        case 'switch_statement': {
            // Java parses a switch statement as `switch_expression` (condition +
            // switch_block of statement groups / `->` rules); JS as
            // `switch_statement` (value + switch_body of switch_case). Without this
            // case a switch fell to `default` and only had its uses extracted, so
            // `case 'A': bar = param;` recorded no def of `bar` and its taint never
            // reached a later sink.
            const value = stmt.childForFieldName('condition') ?? stmt.childForFieldName('value');
            if (value) {
                const valueUses = extractUses(value, useId, scopeStack, isJavaScript);
                uses.push(...valueUses.uses);
                useId = valueUses.nextId;
            }
            const body = stmt.childForFieldName('body');
            if (body) {
                // One scope for the whole body: Java and JS cases share it.
                scopeStack.push(new Map());
                for (let i = 0; i < body.childCount; i++) {
                    const group = body.child(i);
                    if (!group)
                        continue;
                    // JS (#582): each `case` / `default` gets a scope of its own and its
                    // defs are parked beside the others, so a constant in `default` does
                    // not replace a tainted assignment in an earlier `case`.
                    if (isJavaScript)
                        scopeStack.push(new Map());
                    const result = processBlock(group, defId, useId, scopeStack, isJavaScript);
                    defs.push(...result.defs);
                    uses.push(...result.uses);
                    defId = result.nextDefId;
                    useId = result.nextUseId;
                    if (isJavaScript)
                        carryBranchDefsOut(scopeStack.pop(), scopeStack, false);
                }
                // Alternates parked on the switch scope go on to the enclosing scope.
                const poppedSwitch = scopeStack.pop();
                carryBranchDefsOut(poppedSwitch, scopeStack, false, true);
            }
            break;
        }
        case 'block':
        case 'statement_block': {
            // New scope for block
            scopeStack.push(new Map());
            const result = processBlock(stmt, defId, useId, scopeStack, isJavaScript);
            defs.push(...result.defs);
            uses.push(...result.uses);
            defId = result.nextDefId;
            useId = result.nextUseId;
            const popped = scopeStack.pop();
            // A bare `{ … }` (or `synchronized (x) { … }`) always runs, so its defs
            // replace the enclosing scope's; an if/loop/try/switch/lambda body may
            // not, so its defs are kept beside them.
            // JS: a bare `{ … }` inside a statement_block likewise always runs; the
            // block of an `if` / `else` / loop / `try` may not, so (#582) its defs are
            // carried out as alternates, as for Java (#692).
            const alwaysRuns = stmt.parent?.type === 'block' || stmt.parent?.type === 'synchronized_statement' ||
                (isJavaScript && stmt.parent?.type === 'statement_block');
            lastPoppedBlock = popped;
            carryBranchDefsOut(popped, scopeStack, alwaysRuns);
            break;
        }
        case 'try_statement':
        case 'try_with_resources_statement': {
            // Before this case a `try` recorded uses only, so no local declared in a
            // try body, catch or finally — nor a try-with-resources resource — had a
            // def, and nothing used inside or after it had a reaching def.
            if (isJavaScript) {
                // JavaScript / TypeScript: `try { } catch (e | { pattern }) { } finally { }`
                const tryBody = stmt.childForFieldName('body');
                if (tryBody) {
                    const r = processStatement(tryBody, defId, useId, scopeStack, isJavaScript);
                    defs.push(...r.defs);
                    uses.push(...r.uses);
                    defId = r.nextDefId;
                    useId = r.nextUseId;
                }
                const handler = stmt.childForFieldName('handler');
                if (handler) {
                    scopeStack.push(new Map());
                    const param = handler.childForFieldName('parameter');
                    if (param) {
                        const paramDefs = param.type === 'identifier'
                            ? [{ id: defId, variable: getNodeText(param), line: param.startPosition.row + 1, column: param.startPosition.column, kind: 'local' }]
                            : extractDestructuringDefs(param, defId);
                        for (const def of paramDefs) {
                            defs.push(def);
                            currentScope(scopeStack).set(def.variable, def.id);
                            markDeclared(currentScope(scopeStack), def.variable);
                            defId++;
                        }
                    }
                    const handlerBody = handler.childForFieldName('body');
                    if (handlerBody) {
                        const r = processStatement(handlerBody, defId, useId, scopeStack, isJavaScript);
                        defs.push(...r.defs);
                        uses.push(...r.uses);
                        defId = r.nextDefId;
                        useId = r.nextUseId;
                    }
                    carryBranchDefsOut(scopeStack.pop(), scopeStack, false);
                }
                const finalizer = stmt.childForFieldName('finalizer');
                const finallyBody = finalizer?.childForFieldName('body');
                if (finallyBody) {
                    const r = processStatement(finallyBody, defId, useId, scopeStack, isJavaScript);
                    defs.push(...r.defs);
                    uses.push(...r.uses);
                    defId = r.nextDefId;
                    useId = r.nextUseId;
                }
                break;
            }
            // Resources are scoped to the statement: visible in the body, gone after it.
            scopeStack.push(new Map());
            const resources = stmt.childForFieldName('resources');
            for (const res of resources?.namedChildren ?? []) {
                if (!res || res.type !== 'resource')
                    continue;
                const nameNode = res.childForFieldName('name');
                const value = res.childForFieldName('value');
                if (value) {
                    const valueUses = extractUses(value, useId, scopeStack, isJavaScript);
                    uses.push(...valueUses.uses);
                    useId = valueUses.nextId;
                }
                if (nameNode && nameNode.type === 'identifier') {
                    const def = { id: defId++, variable: getNodeText(nameNode), line: nameNode.startPosition.row + 1, column: nameNode.startPosition.column, kind: 'local' };
                    defs.push(def);
                    currentScope(scopeStack).set(def.variable, def.id);
                    markDeclared(currentScope(scopeStack), def.variable);
                }
                else if (!value) {
                    // `try (existing)`: an effectively final variable or field, a use
                    const resUses = extractUses(res, useId, scopeStack, isJavaScript);
                    uses.push(...resUses.uses);
                    useId = resUses.nextId;
                }
            }
            for (const part of stmt.namedChildren) {
                if (!part)
                    continue;
                if (part.type === 'block') {
                    // the try body: a block whose parent is the try, so its defs are carried
                    // out as alternates (it may stop part way)
                    const r = processStatement(part, defId, useId, scopeStack, isJavaScript);
                    defs.push(...r.defs);
                    uses.push(...r.uses);
                    defId = r.nextDefId;
                    useId = r.nextUseId;
                }
                else if (part.type === 'catch_clause') {
                    scopeStack.push(new Map());
                    for (const param of part.namedChildren) {
                        if (!param || param.type !== 'catch_formal_parameter')
                            continue;
                        const pname = param.childForFieldName('name');
                        if (pname) {
                            const def = { id: defId++, variable: getNodeText(pname), line: pname.startPosition.row + 1, column: pname.startPosition.column, kind: 'local' };
                            defs.push(def);
                            currentScope(scopeStack).set(def.variable, def.id);
                            markDeclared(currentScope(scopeStack), def.variable);
                        }
                    }
                    const body = part.childForFieldName('body');
                    if (body) {
                        const r = processStatement(body, defId, useId, scopeStack, isJavaScript);
                        defs.push(...r.defs);
                        uses.push(...r.uses);
                        defId = r.nextDefId;
                        useId = r.nextUseId;
                    }
                    carryBranchDefsOut(scopeStack.pop(), scopeStack, false);
                }
                else if (part.type === 'finally_clause') {
                    for (const b of part.namedChildren) {
                        if (!b || b.type !== 'block')
                            continue;
                        const r = processStatement(b, defId, useId, scopeStack, isJavaScript);
                        defs.push(...r.defs);
                        uses.push(...r.uses);
                        defId = r.nextDefId;
                        useId = r.nextUseId;
                    }
                }
            }
            carryBranchDefsOut(scopeStack.pop(), scopeStack, false);
            break;
        }
        case 'else_clause': {
            // JavaScript: `else { … }` / `else if (…) { … }` hold their arm one level
            // down; without this the arm fell to `default` and recorded no defs, so an
            // assignment in an `else` never reached a use after the `if` (#582).
            for (let i = 0; i < stmt.childCount; i++) {
                const arm = stmt.child(i);
                if (!arm || arm.type === 'else')
                    continue;
                const result = processStatement(arm, defId, useId, scopeStack, isJavaScript);
                defs.push(...result.defs);
                uses.push(...result.uses);
                defId = result.nextDefId;
                useId = result.nextUseId;
            }
            break;
        }
        default: {
            // For other statements, just extract uses
            const stmtUses = extractUses(stmt, useId, scopeStack, isJavaScript);
            uses.push(...stmtUses.uses);
            useId = stmtUses.nextId;
        }
    }
    return { defs, uses, nextDefId: defId, nextUseId: useId };
}
/**
 * Process an expression for definitions and uses.
 */
function processExpression(expr, startDefId, startUseId, scopeStack, isJavaScript) {
    const defs = [];
    const uses = [];
    let defId = startDefId;
    let useId = startUseId;
    if (expr.type === 'assignment_expression') {
        // For chained assignments like o1 = o2 = o3 = value, we need to:
        // 1. Process the right side first (to handle nested assignments)
        // 2. Then create a def for the left side
        const left = expr.childForFieldName('left');
        const right = expr.childForFieldName('right');
        let assignedValueUses = [];
        // Process right side first - may contain nested assignments
        if (right) {
            if (right.type === 'assignment_expression') {
                // Recursively process nested assignment expression
                const result = processExpression(right, defId, useId, scopeStack, isJavaScript);
                defs.push(...result.defs);
                uses.push(...result.uses);
                defId = result.nextDefId;
                useId = result.nextUseId;
            }
            else {
                // Normal right side - extract uses
                const rightUses = extractUses(right, useId, scopeStack, isJavaScript);
                uses.push(...rightUses.uses);
                useId = rightUses.nextId;
                assignedValueUses = rightUses.uses;
            }
        }
        // Now process left side as a definition
        if (left && left.type === 'identifier') {
            const name = getNodeText(left);
            const def = {
                id: defId++,
                variable: name,
                line: left.startPosition.row + 1,
                ...jsColumn(left, isJavaScript),
                kind: 'local',
            };
            defs.push(def);
            currentScope(scopeStack).set(name, def.id);
            if (right && assignedValueUses.length > 0)
                recordMultiLineValue(right, def.id, assignedValueUses, isJavaScript);
            // A straight-line reassignment replaces any branch defs carried out (#596).
            alternateDefs.get(currentScope(scopeStack))?.delete(name);
        }
        else if (left) {
            // Field access or array access - extract uses
            const leftUses = extractUses(left, useId, scopeStack, isJavaScript);
            uses.push(...leftUses.uses);
            useId = leftUses.nextId;
        }
    }
    else if (expr.type === 'update_expression') {
        // ++i or i++ is both a use and a def
        const operand = expr.childForFieldName('operand') ?? expr.child(0) ?? expr.child(1);
        if (operand && operand.type === 'identifier') {
            const name = getNodeText(operand);
            // Use first
            const reachingDef = findReachingDef(name, scopeStack);
            const use = {
                id: useId++,
                variable: name,
                line: operand.startPosition.row + 1,
                ...jsColumn(operand, isJavaScript),
                def_id: reachingDef,
            };
            uses.push(use);
            // Then def
            const def = {
                id: defId++,
                variable: name,
                line: operand.startPosition.row + 1,
                ...jsColumn(operand, isJavaScript),
                kind: 'local',
            };
            defs.push(def);
            currentScope(scopeStack).set(name, def.id);
        }
    }
    else {
        // Other expressions - just extract uses
        const exprUses = extractUses(expr, useId, scopeStack, isJavaScript);
        uses.push(...exprUses.uses);
        useId = exprUses.nextId;
    }
    return { defs, uses, nextDefId: defId, nextUseId: useId };
}
/**
 * Extract uses from an expression.
 */
function processJavaLambdaExpression(lam, startDefId, startUseId, scopeStack) {
    const defs = [];
    const uses = [];
    let defId = startDefId;
    let useId = startUseId;
    scopeStack.push(new Map());
    const params = lam.childForFieldName('parameters');
    if (params) {
        const paramDefs = extractParameterDefs(params, defId);
        for (const p of paramDefs) {
            defs.push(p);
            currentScope(scopeStack).set(p.variable, p.id);
        }
        defId += paramDefs.length;
    }
    const body = lam.childForFieldName('body');
    if (body) {
        if (body.type === 'block') {
            const r = processBlock(body, defId, useId, scopeStack, false);
            defs.push(...r.defs);
            uses.push(...r.uses);
            defId = r.nextDefId;
            useId = r.nextUseId;
        }
        else {
            const r = extractUses(body, useId, scopeStack, false);
            uses.push(...r.uses);
            useId = r.nextId;
        }
    }
    scopeStack.pop();
    return { defs, uses, nextDefId: defId, nextUseId: useId };
}
function walkTreeForUses(node, visitor) {
    const stack = [node];
    while (stack.length > 0) {
        const current = stack.pop();
        visitor(current);
        if (current.type === 'lambda_expression' && javaDefUseColumns)
            continue;
        for (let i = current.childCount - 1; i >= 0; i--) {
            const child = current.child(i);
            if (child)
                stack.push(child);
        }
    }
}
function extractUses(node, startId, scopeStack, isJavaScript) {
    const uses = [];
    let id = startId;
    walkTreeForUses(node, (n) => {
        if (n.type === 'identifier') {
            // Check if it's not a method name or type name
            const parent = n.parent;
            if (parent) {
                // Skip if it's a method name (Java: method_invocation, JS: call_expression)
                if (parent.type === 'method_invocation') {
                    const nameNode = parent.childForFieldName('name');
                    if (nameNode === n)
                        return;
                }
                if (isJavaScript && parent.type === 'call_expression') {
                    const funcNode = parent.childForFieldName('function');
                    if (funcNode === n)
                        return;
                }
                // Skip if it's a property name in member expression (JS)
                if (isJavaScript && parent.type === 'member_expression') {
                    const propNode = parent.childForFieldName('property');
                    if (propNode === n)
                        return;
                }
                // Skip if it's a type name
                if (parent.type === 'type_identifier' ||
                    parent.type === 'class_declaration' ||
                    parent.type === 'interface_declaration') {
                    return;
                }
                // Skip if it's a field name in declaration
                if (parent.type === 'variable_declarator') {
                    const nameNode = parent.childForFieldName('name');
                    if (nameNode === n)
                        return;
                }
                // Skip if it's a property name in object (JS)
                if (isJavaScript && parent.type === 'pair') {
                    const keyNode = parent.childForFieldName('key');
                    if (keyNode === n)
                        return;
                }
                // Skip if it's a shorthand property in object (JS)
                if (isJavaScript && parent.type === 'shorthand_property_identifier_pattern') {
                    return;
                }
                // Skip if it's a function/method name (JS)
                if (isJavaScript && (parent.type === 'function_declaration' || parent.type === 'method_definition')) {
                    const nameNode = parent.childForFieldName('name');
                    if (nameNode === n)
                        return;
                }
                // Skip if it's a formal parameter name
                if (parent.type === 'formal_parameter' || parent.type === 'required_parameter' || parent.type === 'optional_parameter') {
                    const nameNode = parent.childForFieldName('name') ?? parent.childForFieldName('pattern');
                    if (nameNode === n)
                        return;
                }
                if (parent.type === 'inferred_parameters')
                    return;
            }
            const name = getNodeText(n);
            const reachingDef = findReachingDef(name, scopeStack);
            uses.push({
                id: id++,
                variable: name,
                line: n.startPosition.row + 1,
                ...jsColumn(n, isJavaScript),
                def_id: reachingDef,
            });
            // A def made inside a nested block may also reach this use (#596).
            for (const alt of findAlternateDefs(name, scopeStack)) {
                if (alt === reachingDef)
                    continue;
                uses.push({ id: id++, variable: name, line: n.startPosition.row + 1, ...jsColumn(n, isJavaScript), def_id: alt });
            }
        }
    });
    return { uses, nextId: id };
}
/**
 * Extract parameter definitions.
 */
function extractParameterDefs(params, startId) {
    const defs = [];
    let id = startId;
    if (params.type === 'inferred_parameters') {
        for (let j = 0; j < params.childCount; j++) {
            const idNode = params.child(j);
            if (idNode?.type === 'identifier') {
                defs.push({
                    id: id++,
                    variable: getNodeText(idNode),
                    line: idNode.startPosition.row + 1,
                    ...jsColumn(idNode, false),
                    kind: 'param',
                });
            }
        }
        return defs;
    }
    for (let i = 0; i < params.childCount; i++) {
        const param = params.child(i);
        if (!param)
            continue;
        // `formal_parameter`/`spread_parameter` = Java; `parameter` = C# (both
        // expose a `name` field). C#-only node name, so this is safe for Java/JS.
        if (param.type === 'formal_parameter' || param.type === 'spread_parameter' || param.type === 'parameter') {
            const nameNode = param.childForFieldName('name');
            if (nameNode) {
                defs.push({
                    id: id++,
                    variable: getNodeText(nameNode),
                    line: param.startPosition.row + 1,
                    ...jsColumn(nameNode, false),
                    kind: 'param',
                });
            }
        }
    }
    return defs;
}
/**
 * Extract field definitions from a class body.
 */
function extractFieldDefs(body, startId) {
    const defs = [];
    let id = startId;
    for (let i = 0; i < body.childCount; i++) {
        const child = body.child(i);
        if (!child)
            continue;
        if (child.type === 'field_declaration') {
            const declarators = findNodes(child, 'variable_declarator');
            for (const decl of declarators) {
                const nameNode = decl.childForFieldName('name');
                if (nameNode) {
                    defs.push({
                        id: id++,
                        variable: getNodeText(nameNode),
                        line: decl.startPosition.row + 1,
                        kind: 'field',
                    });
                }
            }
        }
    }
    return defs;
}
/**
 * Extract JavaScript parameter definitions.
 * Handles: simple params, default params, rest params, destructuring patterns
 */
function extractJSParameterDefs(params, startId) {
    const defs = [];
    let id = startId;
    // A lone arrow parameter written without parentheses (`x => …`, the
    // arrow's `parameter` field) is the identifier itself, not a list: the
    // same param def as `(x) => …`.
    if (params.type === 'identifier') {
        defs.push({
            id: id++,
            variable: getNodeText(params),
            line: params.startPosition.row + 1,
            column: params.startPosition.column,
            kind: 'param',
        });
        return defs;
    }
    // TypeScript wraps every parameter in required_parameter / optional_parameter.
    // The pattern may be an identifier or a destructuring pattern (`{ id }`,
    // `{ a: { b } }`, `{ id } = default`). Bound names are param defs, matching
    // the JavaScript object_pattern / array_pattern branches. (cognium-dev#664)
    // `at` is the parameter node: every def it binds takes the parameter's position.
    const addPatternDefs = (patternNode, at) => {
        if (patternNode.type === 'identifier' || patternNode.type === 'shorthand_property_identifier_pattern') {
            defs.push({
                id: id++,
                variable: getNodeText(patternNode),
                line: at.startPosition.row + 1,
                column: at.startPosition.column,
                kind: 'param',
            });
            return;
        }
        if (patternNode.type === 'rest_pattern' || patternNode.type === 'rest_element') {
            const nameNode = patternNode.namedChildCount > 0 ? patternNode.namedChild(0) : null;
            if (!nameNode)
                return;
            addPatternDefs(nameNode, at);
            return;
        }
        if (isDestructuringDefaultPattern(patternNode.type)) {
            const leftNode = patternNode.childForFieldName('left');
            if (leftNode)
                addPatternDefs(leftNode, at);
            return;
        }
        if (patternNode.type === 'object_pattern' || patternNode.type === 'array_pattern') {
            const destructDefs = extractDestructuringDefs(patternNode, id);
            for (const def of destructDefs) {
                def.kind = 'param';
                defs.push(def);
                id++;
            }
        }
    };
    for (let i = 0; i < params.childCount; i++) {
        const param = params.child(i);
        if (!param)
            continue;
        // Skip punctuation
        if (param.type === ',' || param.type === '(' || param.type === ')')
            continue;
        // Simple identifier parameter
        if (param.type === 'identifier') {
            defs.push({
                id: id++,
                variable: getNodeText(param),
                line: param.startPosition.row + 1,
                column: param.startPosition.column,
                kind: 'param',
            });
        }
        // Rest parameter (...args)
        else if (param.type === 'rest_pattern' || param.type === 'rest_element') {
            const nameNode = param.namedChildCount > 0 ? param.namedChild(0) : null;
            if (nameNode && nameNode.type === 'identifier') {
                defs.push({
                    id: id++,
                    variable: getNodeText(nameNode),
                    line: param.startPosition.row + 1,
                    column: param.startPosition.column,
                    kind: 'param',
                });
            }
        }
        // Assignment pattern (default value): name = defaultValue
        else if (isDestructuringDefaultPattern(param.type)) {
            const leftNode = param.childForFieldName('left');
            if (leftNode && leftNode.type === 'identifier') {
                defs.push({
                    id: id++,
                    variable: getNodeText(leftNode),
                    line: param.startPosition.row + 1,
                    column: param.startPosition.column,
                    kind: 'param',
                });
            }
            else if (leftNode) {
                // Could be destructuring with default
                const destructDefs = extractDestructuringDefs(leftNode, id);
                for (const def of destructDefs) {
                    def.kind = 'param';
                    defs.push(def);
                    id++;
                }
            }
        }
        // Destructuring pattern
        else if (param.type === 'object_pattern' || param.type === 'array_pattern') {
            const destructDefs = extractDestructuringDefs(param, id);
            for (const def of destructDefs) {
                def.kind = 'param';
                defs.push(def);
                id++;
            }
        }
        // TypeScript formal parameters
        else if (param.type === 'required_parameter' || param.type === 'optional_parameter') {
            const patternNode = param.childForFieldName('pattern');
            if (patternNode)
                addPatternDefs(patternNode, param);
        }
    }
    return defs;
}
/**
 * Extract JavaScript field definitions from a class body.
 */
function extractJSFieldDefs(body, startId) {
    const defs = [];
    let id = startId;
    for (let i = 0; i < body.childCount; i++) {
        const child = body.child(i);
        if (!child)
            continue;
        // Class field definition (public_field_definition in tree-sitter-javascript)
        if (child.type === 'public_field_definition' || child.type === 'field_definition') {
            const nameNode = child.childForFieldName('name');
            if (nameNode && nameNode.type === 'property_identifier') {
                defs.push({
                    id: id++,
                    variable: getNodeText(nameNode),
                    line: child.startPosition.row + 1,
                    column: child.startPosition.column,
                    kind: 'field',
                });
            }
        }
    }
    return defs;
}
/** Tree-sitter-javascript object destructuring default (`{ sort = "name" }`). */
function isDestructuringDefaultPattern(type) {
    return type === 'assignment_pattern' || type === 'object_assignment_pattern';
}
/**
 * Extract definitions from destructuring patterns.
 */
function extractDestructuringDefs(node, startId) {
    const defs = [];
    let id = startId;
    if (node.type === 'object_pattern') {
        for (let i = 0; i < node.namedChildCount; i++) {
            const child = node.namedChild(i);
            if (!child)
                continue;
            if (child.type === 'shorthand_property_identifier_pattern') {
                // { foo } shorthand
                defs.push({
                    id: id++,
                    variable: getNodeText(child),
                    line: child.startPosition.row + 1,
                    column: child.startPosition.column,
                    kind: 'local',
                });
            }
            else if (child.type === 'pair_pattern') {
                // { key: value }
                const valueNode = child.childForFieldName('value');
                if (valueNode && valueNode.type === 'identifier') {
                    defs.push({
                        id: id++,
                        variable: getNodeText(valueNode),
                        line: valueNode.startPosition.row + 1,
                        column: valueNode.startPosition.column,
                        kind: 'local',
                    });
                }
                else if (valueNode) {
                    // Nested destructuring
                    const nestedDefs = extractDestructuringDefs(valueNode, id);
                    defs.push(...nestedDefs);
                    id += nestedDefs.length;
                }
            }
            else if (child.type === 'rest_pattern') {
                // { ...rest }
                const nameNode = child.namedChildCount > 0 ? child.namedChild(0) : null;
                if (nameNode && nameNode.type === 'identifier') {
                    defs.push({
                        id: id++,
                        variable: getNodeText(nameNode),
                        line: child.startPosition.row + 1,
                        column: child.startPosition.column,
                        kind: 'local',
                    });
                }
            }
            else if (isDestructuringDefaultPattern(child.type)) {
                // { foo = defaultValue }
                const leftNode = child.childForFieldName('left');
                if (leftNode && leftNode.type === 'shorthand_property_identifier_pattern') {
                    defs.push({
                        id: id++,
                        variable: getNodeText(leftNode),
                        line: leftNode.startPosition.row + 1,
                        column: leftNode.startPosition.column,
                        kind: 'local',
                    });
                }
                else if (leftNode && leftNode.type === 'identifier') {
                    defs.push({
                        id: id++,
                        variable: getNodeText(leftNode),
                        line: leftNode.startPosition.row + 1,
                        column: leftNode.startPosition.column,
                        kind: 'local',
                    });
                }
            }
        }
    }
    else if (node.type === 'array_pattern') {
        for (let i = 0; i < node.namedChildCount; i++) {
            const child = node.namedChild(i);
            if (!child)
                continue;
            if (child.type === 'identifier') {
                defs.push({
                    id: id++,
                    variable: getNodeText(child),
                    line: child.startPosition.row + 1,
                    column: child.startPosition.column,
                    kind: 'local',
                });
            }
            else if (child.type === 'rest_pattern') {
                const nameNode = child.namedChildCount > 0 ? child.namedChild(0) : null;
                if (nameNode && nameNode.type === 'identifier') {
                    defs.push({
                        id: id++,
                        variable: getNodeText(nameNode),
                        line: child.startPosition.row + 1,
                        column: child.startPosition.column,
                        kind: 'local',
                    });
                }
            }
            else if (isDestructuringDefaultPattern(child.type)) {
                // [x = defaultValue]
                const leftNode = child.childForFieldName('left');
                if (leftNode && leftNode.type === 'identifier') {
                    defs.push({
                        id: id++,
                        variable: getNodeText(leftNode),
                        line: leftNode.startPosition.row + 1,
                        column: leftNode.startPosition.column,
                        kind: 'local',
                    });
                }
            }
            else if (child.type === 'object_pattern' || child.type === 'array_pattern') {
                // Nested destructuring
                const nestedDefs = extractDestructuringDefs(child, id);
                defs.push(...nestedDefs);
                id += nestedDefs.length;
            }
        }
    }
    return defs;
}
/**
 * Get the current scope.
 */
function currentScope(scopeStack) {
    return scopeStack[scopeStack.length - 1];
}
/**
 * Java: an assignment inside a braced block to a variable declared outside it
 * was bound in the block's own scope, so it was dropped when the block ended
 * and later uses saw only the outer def (cognium-dev#596 / #597:
 * `String t = ""; if (a) { if (b) t = tainted; } exec(c + t)` had no flow).
 * The block def may or may not run, so it is kept as an *alternate* reaching
 * def of the enclosing scope, next to the outer one, not in place of it.
 */
/** The scope the most recent `block` / `statement_block` case popped (read right after processing a block arm). */
let lastPoppedBlock = null;
/**
 * True when the `if` / loop that owns `arm` sits directly in a bare `{ … }` or
 * `synchronized` block. Only there is a braceless body given a scope of its own:
 * at method level a braceless `if (!ALLOWED.contains(c)) c = "name";` overwrites
 * the def on purpose (the allowlist idiom).
 */
function inAlwaysRunBlock(arm) {
    let n = arm.parent;
    while (n && (n.type === 'if_statement' || n.type === 'for_statement' || n.type === 'enhanced_for_statement' ||
        n.type === 'while_statement' || n.type === 'do_statement'))
        n = n.parent;
    return !!n && n.type === 'block' && !!n.parent &&
        (n.parent.type === 'block' || n.parent.type === 'synchronized_statement');
}
/**
 * True when the `if` / loop that owns the braceless `arm` sits in a braced
 * block that is not a method body (a braced `if` / `else` / loop / `try` arm, or
 * a bare / `synchronized` block). That block shares one scope slot per name, so
 * a braceless body there must not assign into it: the write may not run, and it
 * would hide an earlier write in the same block.
 */
/** Braceless `if` / `else` arm at statement level (parent has an alternative). */
function isBracelessIfElseArm(arm) {
    const parent = arm.parent;
    if (!parent || parent.type !== 'if_statement')
        return false;
    return parent.childForFieldName('alternative') != null;
}
function inNestedBlock(arm) {
    let n = arm.parent;
    while (n && (n.type === 'if_statement' || n.type === 'for_statement' || n.type === 'enhanced_for_statement' ||
        n.type === 'while_statement' || n.type === 'do_statement'))
        n = n.parent;
    if (!n || n.type !== 'block' || !n.parent)
        return false;
    switch (n.parent.type) {
        case 'block':
        case 'synchronized_statement':
        case 'if_statement':
        case 'for_statement':
        case 'enhanced_for_statement':
        case 'while_statement':
        case 'do_statement':
        case 'try_statement':
        case 'try_with_resources_statement':
        case 'catch_clause':
        case 'finally_clause':
        case 'labeled_statement':
            return true;
        default:
            return false;
    }
}
/**
 * Process the body of an `if` / `else` / loop. A braced body is a `block` and
 * pops its own scope. A braceless body (`if (c) t = x;`) is a single statement
 * that would otherwise assign in the enclosing scope as if it always ran, so for
 * Java inside an always-run block it gets a scope of its own and its defs are
 * carried out as alternates. Returns the scope the body assigned in (null
 * elsewhere), for `if` / `else` merging.
 */
function processArm(node, defId, useId, scopeStack, isJavaScript) {
    const isBlock = node.type === 'block' || node.type === 'statement_block';
    const bracelessTopIfElse = !isBlock && isBracelessIfElseArm(node);
    if (isJavaScript || (isBlock ? !inAlwaysRunBlock(node) : !inNestedBlock(node) && !bracelessTopIfElse)) {
        lastPoppedBlock = null;
        const result = processStatement(node, defId, useId, scopeStack, isJavaScript);
        return { ...result, popped: null };
    }
    if (isBlock) {
        lastPoppedBlock = null;
        const result = processStatement(node, defId, useId, scopeStack, isJavaScript);
        return { ...result, popped: lastPoppedBlock };
    }
    scopeStack.push(new Map());
    const result = processStatement(node, defId, useId, scopeStack, isJavaScript);
    const popped = scopeStack.pop();
    carryBranchDefsOut(popped, scopeStack, false);
    return { ...result, popped };
}
/**
 * After an `if` / `else` whose two arms both assign `name` directly, every path
 * writes it: the arm defs replace the reaching def (and the alternates that
 * existed before the `if`) instead of sitting beside them.
 */
function mergeIfElseDefs(armA, armB, before, scopeStack) {
    const top = scopeStack[scopeStack.length - 1];
    if (!top)
        return;
    const alts = alternateDefs.get(top);
    for (const [name, idA] of armA) {
        const idB = armB.get(name);
        if (idB === undefined)
            continue;
        if (declaredNames.get(armA)?.has(name) || declaredNames.get(armB)?.has(name))
            continue;
        if (!scopeStack.some((scope) => scope.has(name)))
            continue;
        const prior = new Set(before.get(name) ?? []);
        const arms = (alts?.get(name) ?? []).filter((id) => !prior.has(id) && id !== idB);
        if (!arms.includes(idA))
            arms.push(idA);
        top.set(name, idB);
        let map = alts;
        if (!map) {
            map = new Map();
            alternateDefs.set(top, map);
        }
        map.set(name, arms);
    }
}
const declaredNames = new WeakMap();
const alternateDefs = new WeakMap();
function markDeclared(scope, name) {
    let set = declaredNames.get(scope);
    if (!set) {
        set = new Set();
        declaredNames.set(scope, set);
    }
    set.add(name);
    alternateDefs.get(scope)?.delete(name);
}
function carryBranchDefsOut(popped, scopeStack, alwaysRuns = false, altsOnly = false) {
    const declared = declaredNames.get(popped);
    const poppedAlts = alternateDefs.get(popped);
    const top = scopeStack[scopeStack.length - 1];
    if (!top)
        return;
    if (alwaysRuns) {
        // Straight-line block: its defs run whenever it does, so they are as if
        // made directly in the enclosing scope. They become that scope's reaching
        // def and drop the alternates for the name; defs the block itself held as
        // alternates stay alternates. (A def under a braceless `if` / loop body
        // never lands in `popped`: that body has its own scope, see `processArm`.)
        for (const [name, id] of popped) {
            if (declared?.has(name))
                continue;
            if (!scopeStack.some((scope) => scope.has(name)))
                continue;
            top.set(name, id);
            let alts = alternateDefs.get(top);
            if (!alts) {
                alts = new Map();
                alternateDefs.set(top, alts);
            }
            alts.delete(name);
            const kept = poppedAlts?.get(name);
            if (kept && kept.length > 0)
                alts.set(name, [...kept]);
        }
        // Alternates for a name the block did not assign itself stay alternates.
        if (poppedAlts)
            for (const [name, ids] of poppedAlts)
                if (!popped.has(name))
                    carry(name, ids);
        return;
    }
    // The alternate is parked on the immediate parent whenever some outer scope
    // declares the name, so a later assignment in that parent (or an enclosing
    // straight-line block) can still kill it; the parent hands it on when it ends.
    function carry(name, ids) {
        if (declared?.has(name))
            return;
        if (!scopeStack.some((scope) => scope.has(name)))
            return;
        let alts = alternateDefs.get(top);
        if (!alts) {
            alts = new Map();
            alternateDefs.set(top, alts);
        }
        const list = alts.get(name) ?? [];
        for (const id of ids)
            if (!list.includes(id))
                list.push(id);
        alts.set(name, list);
    }
    if (!altsOnly)
        for (const [name, id] of popped)
            carry(name, [id]);
    if (poppedAlts)
        for (const [name, ids] of poppedAlts)
            carry(name, ids);
}
/** Alternate reaching defs of `name`: those parked on every scope down to the one that binds it. */
function findAlternateDefs(name, scopeStack) {
    const out = [];
    for (let i = scopeStack.length - 1; i >= 0; i--) {
        const alts = alternateDefs.get(scopeStack[i])?.get(name);
        if (alts)
            for (const id of alts)
                if (!out.includes(id))
                    out.push(id);
        if (scopeStack[i].has(name))
            break;
    }
    return out;
}
/**
 * Find the reaching definition for a variable.
 */
function findReachingDef(name, scopeStack) {
    // Search from innermost scope to outermost
    for (let i = scopeStack.length - 1; i >= 0; i--) {
        const defId = scopeStack[i].get(name);
        if (defId !== undefined) {
            return defId;
        }
    }
    return null;
}
/**
 * Point uses of a *reassigned* variable at the nearest preceding definition.
 *
 * `DFGUse.def_id` is specified as the reaching definition, but the C# builder
 * collects every def in a method body before it resolves any use, so the scope
 * map holds only the LAST def of each variable by the time uses are resolved.
 * With one def per variable last == reaching and nothing is wrong; a reassigned
 * variable binds every use to its final def, which breaks taint two ways
 * (cognium-dev#287):
 *
 *   var v = input;   // def A
 *   v = v + "";      // def B — the right-hand `v` resolved to B, i.e. itself
 *   sink(v);         // resolved to B
 *
 * `computeChains` skips a use whose def_id is the def it is building, so the
 * self-reference produced no A -> B chain and taint stopped at A, while the
 * sink read B. It also emitted a *backwards* B -> A chain, because the use of
 * `v` on def A's own line resolved to B. Net effect: `v = v.Trim()`,
 * `v = v.Replace(...)`, `v = v + x` silently cleared taint — a false negative,
 * which leaves no trace to notice.
 *
 * Deliberately narrow. A use is repointed only when its variable has more than
 * one definition AND a strictly-preceding one exists, so single-def variables
 * and one-line `var sb = new StringBuilder(); sb.Append(x)` shapes keep exactly
 * the binding they have today. Same-line ties resolve to the earlier def
 * because in `v = f(v)` the right-hand side is evaluated before the assignment.
 *
 * Scoped to `local` and `param` defs. Fields are excluded on purpose: they are
 * registered after the method loop and resolving them here would newly enable
 * cross-method field-carried taint, which is a separate feature (the
 * `San08FieldStore` half of #287), not this correction.
 *
 * Call this per method, with only that method's defs, or a local in one method
 * will bind to a same-named local in another.
 */
function resolveReassignedUses(methodDefs, methodUses) {
    const defsByVar = new Map();
    for (const def of methodDefs) {
        if (def.kind !== 'local' && def.kind !== 'param')
            continue;
        const existing = defsByVar.get(def.variable);
        if (existing)
            existing.push(def);
        else
            defsByVar.set(def.variable, [def]);
    }
    for (const list of defsByVar.values()) {
        if (list.length > 1)
            list.sort((a, b) => a.line - b.line || a.id - b.id);
    }
    for (const use of methodUses) {
        const list = defsByVar.get(use.variable);
        if (!list || list.length < 2)
            continue; // not reassigned — leave untouched
        // Prefer the last def strictly before this use: in `v = f(v)` the
        // right-hand side is evaluated before the assignment, so the read sees the
        // previous value. Falling back to a def on the use's own line keeps the
        // declaration site (`var v = input`) bound to itself instead of to a later
        // reassignment — that mis-binding is what emitted a *backwards* chain from
        // the second def to the first.
        let strictlyBefore;
        let sameLine;
        for (const def of list) {
            if (def.line < use.line)
                strictlyBefore = def;
            else if (def.line === use.line)
                sameLine = def;
        }
        const reaching = strictlyBefore ?? sameLine;
        if (reaching)
            use.def_id = reaching.id;
    }
}
/**
 * Compute def-use chains.
 *
 * A chain connects a definition to another definition when the first
 * definition's value flows to create the second definition.
 *
 * Example:
 *   int x = getInput();  // def1: x
 *   int y = x + 1;       // use1: x (def_id=1), def2: y
 *
 * Chain: { from_def: 1, to_def: 2, via: "x" }
 */
function computeChains(defs, uses) {
    const chains = [];
    // Create a map of def_id -> def for quick lookup
    const defById = new Map();
    for (const def of defs) {
        defById.set(def.id, def);
    }
    // Group uses by line to find uses in definitions
    const usesByLine = new Map();
    for (const use of uses) {
        const existing = usesByLine.get(use.line) ?? [];
        existing.push(use);
        usesByLine.set(use.line, existing);
    }
    // For each definition, find uses on the same line that might be in its initializer
    // This is a heuristic - more precise would require tracking def-use relationships in AST
    // Dedup via a Set keyed on (from_def, to_def, via) — an `Array.some` scan per
    // insertion was O(chains²) on large files (cognium-ai#305).
    const seenChains = new Set();
    for (const def of defs) {
        if (def.kind === 'local') {
            const usesOnLine = usesByLine.get(def.line) ?? [];
            for (const use of usesOnLine) {
                // If this use has a reaching def, create a chain
                if (use.def_id !== null && use.def_id !== def.id) {
                    const key = `${use.def_id}\0${def.id}\0${use.variable}`;
                    if (!seenChains.has(key)) {
                        seenChains.add(key);
                        chains.push({
                            from_def: use.def_id,
                            to_def: def.id,
                            via: use.variable,
                        });
                    }
                }
            }
        }
    }
    // Sort chains for consistent output
    chains.sort((a, b) => a.from_def - b.from_def || a.to_def - b.to_def);
    return chains;
}
/**
 * Build DFG for Bash/Shell code.
 *
 * Bash has dynamic scoping — all variables are global unless declared with
 * `local`.  We track:
 *   - DFGDef from `variable_assignment` (VAR=value)
 *   - DFGDef from `read` commands (read VAR)
 *   - DFGDef from `for_statement` loop variable
 *   - DFGUse from `simple_expansion` ($VAR) and `expansion` (${VAR})
 */
function buildBashDFG(tree) {
    const defs = [];
    const uses = [];
    let defIdCounter = 1;
    let useIdCounter = 1;
    // Single global scope (Bash dynamic scoping)
    const scopeStack = [new Map()];
    // Positional parameters ($1–$9, $@, $*) are always external input.
    // Create synthetic defs at line 0 so they get reaching-def chains.
    const positionalParams = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '@', '*'];
    for (const p of positionalParams) {
        const def = {
            id: defIdCounter++,
            variable: p,
            line: 0,
            kind: 'param',
        };
        defs.push(def);
        currentScope(scopeStack).set(p, def.id);
    }
    // Positional parameters inside a function body are that function's own
    // arguments, not the script's (cognium-dev dogfood: a script-level `$2`
    // source reached every `"$2"` inside every helper function). Each
    // function gets its own synthetic positional defs at its header line;
    // a call `fname a b` chains the caller's defs used in argument k into the
    // function's def for `$k` (`"$@"` / `"$*"` into all of them).
    const bashFnDefs = new Map();
    const bashFnByNodeId = new Map();
    for (const fn of findNodes(tree.rootNode, 'function_definition')) {
        const nameNode = fn.childForFieldName('name');
        if (!nameNode)
            continue;
        const fnName = getNodeText(nameNode);
        if (!fnName || bashFnDefs.has(fnName))
            continue;
        const m = new Map();
        for (const p of positionalParams) {
            const def = {
                id: defIdCounter++,
                variable: p,
                line: fn.startPosition.row + 1,
                kind: 'param',
                expression: `bash-fn:${fnName}`,
            };
            defs.push(def);
            m.set(p, def.id);
        }
        bashFnDefs.set(fnName, m);
        bashFnByNodeId.set(fn.id, fnName);
    }
    const enclosingBashFn = (node) => {
        let cur = node.parent;
        while (cur) {
            if (cur.type === 'function_definition')
                return bashFnByNodeId.get(cur.id) ?? null;
            cur = cur.parent;
        }
        return null;
    };
    const positionalDef = (varName, node, fallback) => {
        if (!positionalParams.includes(varName))
            return fallback;
        const fnName = enclosingBashFn(node);
        if (!fnName)
            return fallback;
        return bashFnDefs.get(fnName)?.get(varName) ?? fallback;
    };
    walkTree(tree.rootNode, (node) => {
        if (node.type === 'variable_assignment') {
            // VAR=value  — Tree-sitter Bash: variable_assignment has `name` and `value` fields
            const nameNode = node.childForFieldName('name');
            if (nameNode) {
                const varName = getNodeText(nameNode);
                const def = {
                    id: defIdCounter++,
                    variable: varName,
                    line: node.startPosition.row + 1,
                    kind: 'local',
                };
                defs.push(def);
                currentScope(scopeStack).set(varName, def.id);
                // Value-side uses ($VAR, ${VAR}) are picked up by the main walkTree
                // descending into children — no need for a separate extraction pass.
            }
        }
        else if (node.type === 'command') {
            // Check for `read` builtin: read VAR1 VAR2 ...
            const nameNode = node.childForFieldName('name');
            if (nameNode && getNodeText(nameNode) === 'read') {
                // Arguments after `read` are variable names being defined
                for (let i = 0; i < node.namedChildCount; i++) {
                    const arg = node.namedChild(i);
                    if (!arg || arg === nameNode)
                        continue;
                    // Skip flags like -r, -p, etc.
                    if (arg.type === 'word') {
                        const text = getNodeText(arg);
                        if (text.startsWith('-'))
                            continue;
                        const def = {
                            id: defIdCounter++,
                            variable: text,
                            line: node.startPosition.row + 1,
                            kind: 'local',
                        };
                        defs.push(def);
                        currentScope(scopeStack).set(text, def.id);
                    }
                }
            }
        }
        else if (node.type === 'for_statement') {
            // for VAR in ...; do ...; done
            const varNode = node.childForFieldName('variable');
            if (varNode) {
                const varName = getNodeText(varNode);
                const def = {
                    id: defIdCounter++,
                    variable: varName,
                    line: node.startPosition.row + 1,
                    kind: 'local',
                };
                defs.push(def);
                currentScope(scopeStack).set(varName, def.id);
            }
        }
        else if (node.type === 'simple_expansion') {
            // $VAR — child is a `variable_name` node
            const varNameNode = node.namedChildCount > 0 ? node.namedChild(0) : null;
            if (varNameNode) {
                const varName = getNodeText(varNameNode);
                if (varName && !varName.startsWith('?') && !varName.startsWith('#')) {
                    let reachingDef = positionalDef(varName, node, findReachingDef(varName, scopeStack));
                    // If the variable has no reaching def (i.e. it's an env var or an
                    // unbound identifier), synthesize a `param`-kind def at line 0 so that
                    // env-sourced taint can be seeded and propagated through the DFG.
                    // Skip single-character special parameters (already created above).
                    if (reachingDef === null && !positionalParams.includes(varName)) {
                        const def = {
                            id: defIdCounter++,
                            variable: varName,
                            line: 0,
                            kind: 'param',
                        };
                        defs.push(def);
                        scopeStack[0].set(varName, def.id);
                        reachingDef = def.id;
                    }
                    uses.push({
                        id: useIdCounter++,
                        variable: varName,
                        line: node.startPosition.row + 1,
                        def_id: reachingDef,
                    });
                }
            }
        }
        else if (node.type === 'expansion') {
            // ${VAR}, ${VAR:-default}, etc. — first named child is usually `variable_name`
            // or the operator expression
            const varNameNode = node.namedChildCount > 0 ? node.namedChild(0) : null;
            if (varNameNode && varNameNode.type === 'variable_name') {
                const varName = getNodeText(varNameNode);
                let reachingDef = positionalDef(varName, node, findReachingDef(varName, scopeStack));
                if (reachingDef === null && !positionalParams.includes(varName)) {
                    const def = {
                        id: defIdCounter++,
                        variable: varName,
                        line: 0,
                        kind: 'param',
                    };
                    defs.push(def);
                    scopeStack[0].set(varName, def.id);
                    reachingDef = def.id;
                }
                uses.push({
                    id: useIdCounter++,
                    variable: varName,
                    line: node.startPosition.row + 1,
                    def_id: reachingDef,
                });
            }
        }
    });
    const chains = computeChains(defs, uses);
    chains.push(...bashCallArgChains(tree, bashFnDefs, uses, positionalParams));
    return { defs, uses, chains };
}
/**
 * Bash: chain the caller's defs used in each argument of a call to a function
 * defined in the same file into that function's positional defs. A body that
 * uses `shift` or `set --` renumbers its parameters, so there every argument
 * reaches every positional def of the function.
 */
function bashCallArgChains(tree, bashFnDefs, uses, positionalParams) {
    const chains = [];
    if (bashFnDefs.size === 0)
        return chains;
    const renumbers = new Set();
    for (const fn of findNodes(tree.rootNode, 'function_definition')) {
        const nameNode = fn.childForFieldName('name');
        if (!nameNode)
            continue;
        if (/\bshift\b|\bset\s+--/.test(getNodeText(fn)))
            renumbers.add(getNodeText(nameNode));
    }
    const usesByLine = new Map();
    for (const u of uses) {
        const l = usesByLine.get(u.line) ?? [];
        l.push(u);
        usesByLine.set(u.line, l);
    }
    for (const cmd of findNodes(tree.rootNode, 'command')) {
        const nameNode = cmd.childForFieldName('name');
        if (!nameNode)
            continue;
        const fnDefs = bashFnDefs.get(getNodeText(nameNode));
        if (!fnDefs)
            continue;
        const fnName = getNodeText(nameNode);
        let position = 0;
        for (let i = 0; i < cmd.childCount; i++) {
            const arg = cmd.child(i);
            if (!arg || arg.id === nameNode.id)
                continue;
            if (arg.type.includes('redirect') || arg.type === 'heredoc_body' || arg.type === 'file_descriptor')
                continue;
            const text = getNodeText(arg);
            if (!text.trim())
                continue;
            position++;
            const names = new Set();
            const re = /\$\{?([A-Za-z_][A-Za-z0-9_]*|[0-9@*])/g;
            let m;
            while ((m = re.exec(text)) !== null)
                names.add(m[1]);
            if (names.size === 0)
                continue;
            const spreads = /\$\{?[@*]/.test(text);
            const targets = spreads || renumbers.has(fnName)
                ? positionalParams.map(p => fnDefs.get(p)).filter((d) => d !== undefined)
                : [fnDefs.get(String(position))].filter((d) => d !== undefined);
            const lineUses = usesByLine.get(arg.startPosition.row + 1) ?? [];
            for (const name of names) {
                for (const u of lineUses) {
                    if (u.variable !== name || u.def_id === null)
                        continue;
                    for (const t of targets)
                        chains.push({ from_def: u.def_id, to_def: t, via: name });
                }
            }
        }
    }
    return chains;
}
/**
 * Build DFG for Rust code.
 */
function buildRustDFG(tree, cache) {
    const defs = [];
    const uses = [];
    let defIdCounter = 1;
    const useIdCounter = 1;
    // Track definitions by variable name and scope for reaching definitions
    const scopeStack = [new Map()];
    // Find all function bodies
    const functions = findNodes(tree.rootNode, 'function_item');
    for (const func of functions) {
        // Start new scope for function
        scopeStack.push(new Map());
        // Extract parameters as definitions
        const params = func.childForFieldName('parameters');
        if (params) {
            for (let i = 0; i < params.childCount; i++) {
                const param = params.child(i);
                if (param?.type === 'parameter') {
                    const patternNode = param.childForFieldName('pattern');
                    if (patternNode) {
                        const varName = getNodeText(patternNode);
                        const def = {
                            id: defIdCounter++,
                            variable: varName,
                            kind: 'param',
                            line: param.startPosition.row + 1,
                            column: param.startPosition.column,
                            expression: getNodeText(param),
                        };
                        defs.push(def);
                        currentScope(scopeStack).set(varName, def.id);
                    }
                }
            }
        }
        // Process function body
        const body = func.childForFieldName('body');
        if (body) {
            processRustBlock(body, defs, uses, defIdCounter, useIdCounter, scopeStack);
        }
        // Pop function scope
        scopeStack.pop();
    }
    // Build chains from defs and uses
    const chains = computeChains(defs, uses);
    return { defs, uses, chains };
}
/**
 * Process a Rust block and extract definitions and uses.
 */
function processRustBlock(node, defs, uses, defIdCounter, useIdCounter, scopeStack) {
    walkTree(node, (child) => {
        if (child.type === 'let_declaration') {
            // Extract variable definition from let binding
            const patternNode = child.childForFieldName('pattern');
            const valueNode = child.childForFieldName('value');
            if (patternNode) {
                const varName = getNodeText(patternNode);
                const def = {
                    id: defIdCounter++,
                    variable: varName,
                    kind: 'local',
                    line: child.startPosition.row + 1,
                    column: child.startPosition.column,
                    expression: valueNode ? getNodeText(valueNode) : undefined,
                };
                defs.push(def);
                currentScope(scopeStack).set(varName, def.id);
            }
            // Extract uses from the value expression
            if (valueNode) {
                extractRustUses(valueNode, uses, useIdCounter, scopeStack);
            }
        }
        else if (child.type === 'assignment_expression') {
            // Handle reassignment
            const leftNode = child.childForFieldName('left');
            const rightNode = child.childForFieldName('right');
            if (leftNode && leftNode.type === 'identifier') {
                const varName = getNodeText(leftNode);
                const def = {
                    id: defIdCounter++,
                    variable: varName,
                    kind: 'local',
                    line: child.startPosition.row + 1,
                    column: child.startPosition.column,
                    expression: rightNode ? getNodeText(rightNode) : undefined,
                };
                defs.push(def);
                currentScope(scopeStack).set(varName, def.id);
            }
            // Extract uses from right side
            if (rightNode) {
                extractRustUses(rightNode, uses, useIdCounter, scopeStack);
            }
        }
        else if (child.type === 'call_expression') {
            // Extract uses from call arguments
            const argsNode = child.childForFieldName('arguments');
            if (argsNode) {
                extractRustUses(argsNode, uses, useIdCounter, scopeStack);
            }
        }
    });
    return { defId: defIdCounter, useId: useIdCounter };
}
/**
 * Extract variable uses from a Rust expression.
 */
function extractRustUses(node, uses, useIdCounter, scopeStack) {
    walkTree(node, (child) => {
        if (child.type === 'identifier') {
            const varName = getNodeText(child);
            // Skip keywords and type names (simple heuristic: starts with uppercase = type)
            if (varName.length > 0 && !isRustKeyword(varName) && varName[0] === varName[0].toLowerCase()) {
                const defId = findReachingDef(varName, scopeStack);
                uses.push({
                    id: useIdCounter++,
                    variable: varName,
                    line: child.startPosition.row + 1,
                    column: child.startPosition.column,
                    def_id: defId,
                });
            }
        }
    });
    return useIdCounter;
}
/**
 * Check if a name is a Rust keyword.
 */
function isRustKeyword(name) {
    const keywords = new Set([
        'as', 'break', 'const', 'continue', 'crate', 'else', 'enum', 'extern',
        'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod',
        'move', 'mut', 'pub', 'ref', 'return', 'self', 'Self', 'static', 'struct',
        'super', 'trait', 'true', 'type', 'unsafe', 'use', 'where', 'while',
        'async', 'await', 'dyn', 'abstract', 'become', 'box', 'do', 'final',
        'macro', 'override', 'priv', 'typeof', 'unsized', 'virtual', 'yield',
    ]);
    return keywords.has(name);
}
// =============================================================================
// Go DFG Builder
// =============================================================================
const GO_KEYWORDS = new Set([
    'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else',
    'fallthrough', 'for', 'func', 'go', 'goto', 'if', 'import', 'interface',
    'map', 'package', 'range', 'return', 'select', 'struct', 'switch', 'type',
    'var', 'true', 'false', 'nil', 'iota', 'append', 'cap', 'close', 'complex',
    'copy', 'delete', 'imag', 'len', 'make', 'new', 'panic', 'print', 'println',
    'real', 'recover', 'string', 'int', 'int8', 'int16', 'int32', 'int64',
    'uint', 'uint8', 'uint16', 'uint32', 'uint64', 'float32', 'float64',
    'complex64', 'complex128', 'byte', 'rune', 'bool', 'error', 'any',
]);
/**
 * Build DFG for Go code.
 *
 * Go has block scoping with := introducing new variables. Track:
 *   - DFGDef from function/method parameters
 *   - DFGDef from short_var_declaration (:=)
 *   - DFGDef from var_declaration
 *   - DFGDef from assignment_statement (=) — reassignment
 *   - DFGDef from range_clause loop variables
 *   - DFGUse from identifier references in expressions
 */
function buildGoDFG(tree) {
    const defs = [];
    const uses = [];
    // Explicit chains for multi-line composite-literal assignments (#267) —
    // `computeChains` only links same-line use→def, so a struct/slice literal
    // that spans lines (`req := T{ … tainted … }`) would not propagate taint
    // from the tainted field to the assigned var.
    const extraChains = [];
    let defIdCounter = 1;
    let useIdCounter = 1;
    const scopeStack = [new Map()];
    // Process each function/method declaration
    const functions = [
        ...findNodes(tree.rootNode, 'function_declaration'),
        ...findNodes(tree.rootNode, 'method_declaration'),
    ];
    for (const func of functions) {
        scopeStack.push(new Map());
        // Extract parameters
        const params = func.childForFieldName('parameters');
        if (params) {
            extractGoParamDefs(params, defs, defIdCounter, scopeStack);
            defIdCounter = defs.length + 1;
        }
        // For method declarations, extract receiver as a def
        const receiver = func.childForFieldName('receiver');
        if (receiver) {
            extractGoParamDefs(receiver, defs, defIdCounter, scopeStack);
            defIdCounter = defs.length + 1;
        }
        // Process function body
        const body = func.childForFieldName('body');
        if (body) {
            processGoBlock(body, defs, uses, scopeStack, { defId: defIdCounter, useId: useIdCounter }, extraChains);
            defIdCounter = defs.length + 1;
            useIdCounter = uses.length + 1;
        }
        scopeStack.pop();
    }
    // Also process top-level var declarations (package-level)
    for (let i = 0; i < tree.rootNode.childCount; i++) {
        const child = tree.rootNode.child(i);
        if (!child)
            continue;
        if (child.type === 'var_declaration') {
            processGoVarDecl(child, defs, scopeStack, { defId: defIdCounter });
            defIdCounter = defs.length + 1;
        }
    }
    // Merge same-line chains with the explicit multi-line composite-literal
    // chains (cognium-dev #267), deduplicating on (from_def, to_def, via).
    const chains = computeChains(defs, uses);
    const seen = new Set(chains.map(c => `${c.from_def}|${c.to_def}|${c.via}`));
    for (const ch of extraChains) {
        const key = `${ch.from_def}|${ch.to_def}|${ch.via}`;
        if (!seen.has(key)) {
            seen.add(key);
            chains.push(ch);
        }
    }
    chains.sort((a, b) => a.from_def - b.from_def || a.to_def - b.to_def);
    return { defs, uses, chains };
}
/**
 * Extract parameter definitions from a Go parameter_list.
 */
function extractGoParamDefs(params, defs, _startId, scopeStack) {
    for (let i = 0; i < params.childCount; i++) {
        const param = params.child(i);
        if (!param || param.type !== 'parameter_declaration')
            continue;
        // parameter_declaration can have multiple names: (a, b int)
        const typeNode = param.childForFieldName('type');
        for (let j = 0; j < param.childCount; j++) {
            const nameNode = param.child(j);
            if (!nameNode || nameNode.type !== 'identifier')
                continue;
            if (nameNode === typeNode)
                continue;
            const varName = getNodeText(nameNode);
            if (varName === '_')
                continue;
            const def = {
                id: defs.length + 1,
                variable: varName,
                kind: 'param',
                line: param.startPosition.row + 1,
            };
            defs.push(def);
            currentScope(scopeStack).set(varName, def.id);
        }
    }
}
/**
 * Process a Go block (function body, if body, etc.) for definitions and uses.
 */
function processGoBlock(node, defs, uses, scopeStack, counters, extraChains = []) {
    // cognium-dev #267 — link resolved RHS uses to LHS local defs when the
    // RHS spans multiple lines (a struct/slice composite literal in gofmt
    // style). `computeChains` only links same-line use→def, so without this a
    // tainted value used deep inside a multi-line literal never reaches the
    // assigned variable. Single-line RHS is already covered by computeChains.
    const linkMultiLineRhs = (right, useStart, useEnd, defStart, defEnd) => {
        if (right.endPosition.row <= right.startPosition.row)
            return; // single line
        for (let ui = useStart; ui < useEnd; ui++) {
            const u = uses[ui];
            if (!u || u.def_id === null)
                continue;
            for (let di = defStart; di < defEnd; di++) {
                const d = defs[di];
                if (d && d.kind === 'local' && d.id !== u.def_id) {
                    extraChains.push({ from_def: u.def_id, to_def: d.id, via: u.variable });
                }
            }
        }
    };
    walkGoJoiningIfArms(node, scopeStack, (child) => {
        if (child.type === 'short_var_declaration') {
            // x, y := expr
            const left = child.childForFieldName('left');
            const right = child.childForFieldName('right');
            // Extract uses from right side first
            const usesBefore = uses.length;
            if (right) {
                extractGoUses(right, uses, scopeStack);
            }
            // Then create defs for left side
            const defsBefore = defs.length;
            if (left) {
                extractGoLhsDefs(left, defs, scopeStack, child.startPosition.row + 1);
            }
            if (right)
                linkMultiLineRhs(right, usesBefore, uses.length, defsBefore, defs.length);
        }
        else if (child.type === 'var_declaration') {
            processGoVarDecl(child, defs, scopeStack, counters);
        }
        else if (child.type === 'assignment_statement') {
            const left = child.childForFieldName('left');
            const right = child.childForFieldName('right');
            // Uses from right side
            const usesBefore = uses.length;
            if (right) {
                extractGoUses(right, uses, scopeStack);
            }
            // Defs for left side (reassignment)
            const defsBefore = defs.length;
            if (left) {
                extractGoLhsDefs(left, defs, scopeStack, child.startPosition.row + 1);
            }
            if (right)
                linkMultiLineRhs(right, usesBefore, uses.length, defsBefore, defs.length);
        }
        else if (child.type === 'for_statement') {
            // range clause: for k, v := range expr
            const rangeClause = findChildByTypeGo(child, 'range_clause');
            if (rangeClause) {
                const right = rangeClause.childForFieldName('right');
                // Record uses of the range source on the same line as the loop-var
                // defs, so `computeChains` links the source def → loop-var def, which
                // is what carries taint into the loop body. Emit before defs so RHS
                // uses see the outer binding, not the new loop var. (Issue #243.)
                if (right) {
                    extractGoUses(right, uses, scopeStack);
                }
                const left = rangeClause.childForFieldName('left');
                if (left) {
                    extractGoLhsDefs(left, defs, scopeStack, child.startPosition.row + 1);
                }
            }
        }
        else if (child.type === 'call_expression') {
            // Extract uses from call arguments
            extractGoUses(child, uses, scopeStack);
            // Opaque-codec destination re-def (cognium-dev #243).
            //
            // Calls like `json.Unmarshal(bytes, &dest)`, `xml.Unmarshal(...)`,
            // `gob.NewDecoder(r).Decode(&dest)`, `yaml.Unmarshal(...)` populate
            // `dest` via reflection. Model that as a re-definition of `dest` on
            // this line so `computeChains` links the source-arg use to a fresh
            // `dest` def and taint propagates through the codec.
            recordGoOpaqueCodecDestDef(child, defs, scopeStack);
        }
        else if (child.type === 'return_statement') {
            // Extract uses from return expressions
            for (let i = 0; i < child.childCount; i++) {
                const expr = child.child(i);
                if (expr && expr.type !== 'return') {
                    extractGoUses(expr, uses, scopeStack);
                }
            }
        }
    });
}
function snapshotGoScope(scopeStack) {
    const top = currentScope(scopeStack);
    const alts = new Map();
    for (const [name, ids] of alternateDefs.get(top) ?? [])
        alts.set(name, [...ids]);
    return { defs: new Map(top), alts };
}
function restoreGoScope(scopeStack, state) {
    const top = currentScope(scopeStack);
    top.clear();
    for (const [name, id] of state.defs)
        top.set(name, id);
    const alts = new Map();
    for (const [name, ids] of state.alts)
        alts.set(name, [...ids]);
    alternateDefs.set(top, alts);
}
/**
 * Join the two arms of a Go `if`. `thenArm` is the scope after the
 * consequence; the live scope is the one after the alternative, or the scope
 * from before the `if` when there is none. A name the two leave bound to
 * different defs is reached by both after the `if`: the live one stays the
 * reaching def and the other becomes an alternate. A name both arms assign
 * keeps only the arm defs, since every path writes it.
 */
function joinGoIfArms(scopeStack, thenArm) {
    const top = currentScope(scopeStack);
    const alts = alternateDefs.get(top) ?? new Map();
    const names = new Set([...thenArm.defs.keys(), ...top.keys(), ...thenArm.alts.keys()]);
    for (const name of names) {
        const a = thenArm.defs.get(name);
        const b = top.get(name);
        const ids = new Set([...(thenArm.alts.get(name) ?? []), ...(alts.get(name) ?? [])]);
        let primary = b;
        if (a !== undefined && a !== b) {
            if (b === undefined)
                primary = a;
            else
                ids.add(a);
        }
        if (primary !== undefined) {
            top.set(name, primary);
            ids.delete(primary);
        }
        if (ids.size > 0)
            alts.set(name, [...ids]);
        else
            alts.delete(name);
    }
    alternateDefs.set(top, alts);
}
/**
 * Pre-order walk of a Go function body, as `walkTree`, except that the arms of
 * an `if` may or may not run. A def made in one arm no longer replaces the def
 * that reached the `if`: after it both reach, so
 *
 *     dest := r.URL.Query().Get("to")
 *     if dest == "" { dest = "/home" }
 *     http.Redirect(w, r, dest, http.StatusFound)
 *
 * gives the `dest` use on the last line both defs. The alternative arm starts
 * from the scope before the `if`, not from what the consequence assigned.
 */
function walkGoJoiningIfArms(root, scopeStack, visitor) {
    const stack = [root];
    while (stack.length > 0) {
        const current = stack.pop();
        if (typeof current === 'function') {
            current();
            continue;
        }
        visitor(current);
        const items = [];
        const consequence = current.type === 'if_statement' ? current.childForFieldName('consequence') : null;
        if (consequence) {
            const frame = {};
            for (let i = 0; i < current.childCount; i++) {
                const child = current.child(i);
                if (!child)
                    continue;
                if (child.id === consequence.id) {
                    items.push(() => { frame.before = snapshotGoScope(scopeStack); }, child, () => {
                        frame.thenArm = snapshotGoScope(scopeStack);
                        if (frame.before)
                            restoreGoScope(scopeStack, frame.before);
                    });
                }
                else {
                    items.push(child);
                }
            }
            items.push(() => { if (frame.thenArm)
                joinGoIfArms(scopeStack, frame.thenArm); });
        }
        else {
            for (let i = 0; i < current.childCount; i++) {
                const child = current.child(i);
                if (child)
                    items.push(child);
            }
        }
        for (let i = items.length - 1; i >= 0; i--)
            stack.push(items[i]);
    }
}
/**
 * Process a Go var declaration (var x = value or var x type = value).
 */
function processGoVarDecl(node, defs, scopeStack, _counters) {
    // var_declaration contains var_spec children
    for (let i = 0; i < node.childCount; i++) {
        const spec = node.child(i);
        if (!spec || spec.type !== 'var_spec')
            continue;
        // var_spec has name(s) and optionally a type and value
        for (let j = 0; j < spec.childCount; j++) {
            const nameNode = spec.child(j);
            if (!nameNode || nameNode.type !== 'identifier')
                continue;
            const varName = getNodeText(nameNode);
            if (varName === '_')
                continue;
            const def = {
                id: defs.length + 1,
                variable: varName,
                kind: 'local',
                line: spec.startPosition.row + 1,
            };
            defs.push(def);
            currentScope(scopeStack).set(varName, def.id);
            alternateDefs.get(currentScope(scopeStack))?.delete(varName);
        }
    }
}
/**
 * Extract definitions from the left side of := or = in Go.
 */
function extractGoLhsDefs(left, defs, scopeStack, line) {
    if (left.type === 'identifier') {
        const varName = getNodeText(left);
        if (varName === '_')
            return;
        const def = {
            id: defs.length + 1,
            variable: varName,
            kind: 'local',
            line,
        };
        defs.push(def);
        currentScope(scopeStack).set(varName, def.id);
        alternateDefs.get(currentScope(scopeStack))?.delete(varName);
    }
    else if (left.type === 'expression_list') {
        // Multiple return: x, err := ...
        for (let i = 0; i < left.childCount; i++) {
            const item = left.child(i);
            if (item && item.type === 'identifier') {
                const varName = getNodeText(item);
                if (varName === '_')
                    continue;
                const def = {
                    id: defs.length + 1,
                    variable: varName,
                    kind: 'local',
                    line,
                };
                defs.push(def);
                currentScope(scopeStack).set(varName, def.id);
                alternateDefs.get(currentScope(scopeStack))?.delete(varName);
            }
        }
    }
}
/**
 * Extract variable uses from a Go expression.
 */
function extractGoUses(node, uses, scopeStack) {
    walkTree(node, (child) => {
        if (child.type === 'identifier') {
            const varName = getNodeText(child);
            if (varName === '_' || GO_KEYWORDS.has(varName))
                return;
            // Skip if this is a function name in a call (selector field)
            const parent = child.parent;
            if (parent?.type === 'selector_expression' && parent.childForFieldName('field') === child) {
                return; // This is the method name, not a variable use
            }
            // Skip type names in declarations
            if (parent?.type === 'parameter_declaration' && parent.childForFieldName('type') === child) {
                return;
            }
            // Skip type identifier nodes (tree-sitter uses type_identifier for type references)
            if (parent?.type === 'type_identifier') {
                return;
            }
            const defId = findReachingDef(varName, scopeStack);
            uses.push({
                id: uses.length + 1,
                variable: varName,
                line: child.startPosition.row + 1,
                def_id: defId,
            });
            // A def made in one arm of an earlier `if` also reaches this use.
            for (const alt of findAlternateDefs(varName, scopeStack)) {
                if (alt === defId)
                    continue;
                uses.push({ id: uses.length + 1, variable: varName, line: child.startPosition.row + 1, def_id: alt });
            }
        }
    });
}
/**
 * Find a child node by type in Go AST.
 */
function findChildByTypeGo(node, type) {
    for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (child?.type === type)
            return child;
    }
    return null;
}
/**
 * cognium-dev #243 — opaque codec destination re-defs for Go.
 *
 * Package/method pairs whose second (or only) arg is a destination that the
 * call populates via reflection. Modelling them as re-defs of the dest lets
 * `computeChains` link source-arg → dest and taint propagates through the
 * codec.
 */
const GO_OPAQUE_CODEC_METHODS = new Set([
    'Unmarshal', // json/xml/yaml/toml/gob
    'Decode', // json.NewDecoder(r).Decode(&dest), gob.Decoder.Decode
    'NewDecoder', // wrapper; handled via chained Decode above
    'UnmarshalYAML',
    'UnmarshalJSON',
    'UnmarshalText',
    'UnmarshalBinary',
    // Go web framework body binders (cognium-dev #213 ninth slice).
    // `c.BindJSON(&q)` / `c.BodyParser(&q)` / `c.Bind(&q)` /
    // `c.ShouldBindJSON(&q)` / `c.BindQuery(&q)` etc. populate `q` via
    // reflection from the HTTP request body — same shape as
    // json.Unmarshal so we model them as a dest re-def on the call line.
    // Same source-side entries in DEFAULT_SOURCES flag the return, but
    // the destination-through-pointer shape needs this DFG hook.
    'BindJSON',
    'ShouldBindJSON',
    'Bind',
    'ShouldBind',
    'BindQuery',
    'ShouldBindQuery',
    'BindUri',
    'ShouldBindUri',
    'BindXML',
    'ShouldBindXML',
    'BindYAML',
    'ShouldBindYAML',
    'BindHeader',
    'ShouldBindHeader',
    'BodyParser', // Fiber
    'QueryParser', // Fiber
    'ParamsParser', // Fiber
]);
function recordGoOpaqueCodecDestDef(call, defs, scopeStack) {
    // Only handle direct selector calls: `pkg.Method(...)` or `receiver.Decode(...)`.
    const fn = call.childForFieldName('function');
    if (!fn || fn.type !== 'selector_expression')
        return;
    const fieldNode = fn.childForFieldName('field');
    if (!fieldNode)
        return;
    const method = getNodeText(fieldNode);
    if (!GO_OPAQUE_CODEC_METHODS.has(method))
        return;
    const argsNode = call.childForFieldName('arguments');
    if (!argsNode)
        return;
    // Positional args (skip commas / parens).
    const args = [];
    for (let i = 0; i < argsNode.childCount; i++) {
        const c = argsNode.child(i);
        if (!c)
            continue;
        if (c.type === ',' || c.type === '(' || c.type === ')')
            continue;
        args.push(c);
    }
    if (args.length === 0)
        return;
    // Destination convention:
    //   - Unmarshal(bytes, &dest) → args[1]
    //   - Decode(&dest)           → args[0]
    const destArg = args.length >= 2 ? args[1] : args[0];
    const destName = extractGoAddressableVarName(destArg);
    if (!destName || destName === '_')
        return;
    const line = call.startPosition.row + 1;
    const def = {
        id: defs.length + 1,
        variable: destName,
        kind: 'local',
        line,
    };
    defs.push(def);
    currentScope(scopeStack).set(destName, def.id);
}
/**
 * Return the addressed variable name for an opaque-codec destination arg.
 * Handles `&x`, bare `x`, and `&pkg.Y`-style receivers (returns `Y` — the
 * codec still populates that concrete addressable location).
 */
function extractGoAddressableVarName(node) {
    if (node.type === 'unary_expression') {
        // &x — operand carries the identifier
        const operand = node.childForFieldName('operand') ?? node.child(1) ?? null;
        if (operand)
            return extractGoAddressableVarName(operand);
        return null;
    }
    if (node.type === 'identifier') {
        return getNodeText(node);
    }
    if (node.type === 'selector_expression') {
        const field = node.childForFieldName('field');
        if (field)
            return getNodeText(field);
    }
    return null;
}
//# sourceMappingURL=dfg.js.map