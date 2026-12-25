/**
 * CFG (Control Flow Graph) builder
 */
import { getNodesFromCache } from '../parser.js';
/** 0-based column of the last character of `node`: where a block placed on a statement's end starts. */
function lastColumn(node) {
    return Math.max(0, node.endPosition.column - 1);
}
/**
 * Detect language from tree structure.
 */
function detectLanguage(tree) {
    const root = tree.rootNode;
    // Check for JavaScript-specific nodes
    const jsNodeTypes = new Set([
        'arrow_function', 'lexical_declaration', 'function_declaration',
        'export_statement', 'import_statement'
    ]);
    // Check for Java-specific nodes
    const javaNodeTypes = new Set([
        'package_declaration', 'import_declaration', 'class_declaration',
        'method_declaration', 'annotation'
    ]);
    let jsScore = 0;
    let javaScore = 0;
    for (let i = 0; i < Math.min(root.childCount, 20); i++) {
        const child = root.child(i);
        if (!child)
            continue;
        if (jsNodeTypes.has(child.type))
            jsScore++;
        if (javaNodeTypes.has(child.type))
            javaScore++;
    }
    return jsScore > javaScore ? 'javascript' : 'java';
}
/**
 * Build CFG for all methods in the tree.
 *
 * `cache` (added in 3.172.0, cognium-dev#254 T2-A): when provided, top-level
 * `findNodes` walks for function/method containers are replaced with O(1)
 * cache lookups populated by `collectAllNodes` at analyzer entry. Java's
 * `method_declaration`/`import_declaration` and JS's `function_declaration`/
 * `arrow_function`/`method_definition` are already in the language-cache set;
 * `constructor_declaration`, `function`, `function_expression` are added by
 * this ship. Falls back to `findNodes` when cache is absent (test / library
 * callers that build a Tree directly).
 */
export function buildCFG(tree, language, cache) {
    const effectiveLanguage = language ?? detectLanguage(tree);
    const isJavaScript = effectiveLanguage === 'javascript' || effectiveLanguage === 'typescript' || effectiveLanguage === 'tsx';
    const allBlocks = [];
    const allEdges = [];
    let blockIdCounter = 0;
    if (effectiveLanguage === 'bash') {
        return buildBashCFG(tree, blockIdCounter, cache);
    }
    if (effectiveLanguage === 'go') {
        return buildGoCFG(tree, blockIdCounter, cache);
    }
    if (effectiveLanguage === 'csharp') {
        return buildCSharpCFG(tree, blockIdCounter, cache);
    }
    if (isJavaScript) {
        // Find all JavaScript function bodies
        const functions = [
            ...getNodesFromCache(tree.rootNode, 'function_declaration', cache),
            ...getNodesFromCache(tree.rootNode, 'arrow_function', cache),
            ...getNodesFromCache(tree.rootNode, 'method_definition', cache),
            ...getNodesFromCache(tree.rootNode, 'function', cache),
            ...getNodesFromCache(tree.rootNode, 'function_expression', cache),
        ];
        for (const func of functions) {
            const body = func.childForFieldName('body');
            if (!body)
                continue;
            // Arrow functions can have expression bodies
            if (body.type === 'statement_block') {
                const { blocks, edges, nextId } = buildMethodCFG(body, blockIdCounter, 'js');
                allBlocks.push(...blocks);
                allEdges.push(...edges);
                blockIdCounter = nextId;
            }
            else {
                // Expression body (arrow function with implicit return)
                const block = {
                    id: blockIdCounter++,
                    type: 'normal',
                    start_line: body.startPosition.row + 1,
                    end_line: body.endPosition.row + 1,
                    start_column: body.startPosition.column,
                };
                allBlocks.push(block);
            }
        }
    }
    else {
        // Find all Java method bodies
        const methods = [
            ...getNodesFromCache(tree.rootNode, 'method_declaration', cache),
            ...getNodesFromCache(tree.rootNode, 'constructor_declaration', cache),
        ];
        for (const method of methods) {
            const body = method.childForFieldName('body');
            if (!body)
                continue;
            const { blocks, edges, nextId } = buildMethodCFG(body, blockIdCounter, 'java');
            allBlocks.push(...blocks);
            allEdges.push(...edges);
            blockIdCounter = nextId;
        }
    }
    return { blocks: allBlocks, edges: allEdges };
}
/**
 * Build CFG for C# code.
 *
 * C# shares most control-flow node names with Java (`if_statement`,
 * `for_statement`, `while_statement`, `do_statement`, `try_statement`,
 * `switch_statement`, `return_statement`, `block`) but diverges on
 * declarations (`local_declaration_statement`), iteration (`foreach_statement`),
 * scoped blocks (`using_statement` / `lock_statement`) and switch bodies
 * (`switch_section`). The shared statement processors handle those via the
 * `'csharp'` dialect. Method-like containers include property accessors,
 * local functions and operators in addition to methods/constructors.
 */
function buildCSharpCFG(tree, blockIdCounter, cache) {
    const allBlocks = [];
    const allEdges = [];
    const containers = [
        ...getNodesFromCache(tree.rootNode, 'method_declaration', cache),
        ...getNodesFromCache(tree.rootNode, 'constructor_declaration', cache),
        ...getNodesFromCache(tree.rootNode, 'destructor_declaration', cache),
        ...getNodesFromCache(tree.rootNode, 'operator_declaration', cache),
        ...getNodesFromCache(tree.rootNode, 'local_function_statement', cache),
        ...getNodesFromCache(tree.rootNode, 'accessor_declaration', cache),
    ];
    for (const container of containers) {
        // Only block-bodied members produce a CFG; expression-bodied members
        // (`=> expr`) carry no branch structure (complexity 1) and are skipped.
        const body = container.childForFieldName('body');
        if (!body || body.type !== 'block')
            continue;
        const { blocks, edges, nextId } = buildMethodCFG(body, blockIdCounter, 'csharp');
        allBlocks.push(...blocks);
        allEdges.push(...edges);
        blockIdCounter = nextId;
    }
    return { blocks: allBlocks, edges: allEdges };
}
/**
 * Build CFG for a method body.
 */
function buildMethodCFG(body, startId, dialect) {
    const blocks = [];
    const edges = [];
    let currentId = startId;
    // Create entry block
    const entryBlock = {
        id: currentId++,
        type: 'entry',
        start_line: body.startPosition.row + 1,
        end_line: body.startPosition.row + 1,
        start_column: body.startPosition.column,
    };
    blocks.push(entryBlock);
    // Process statements in the body
    const result = processStatements(body, currentId, blocks, edges, dialect);
    currentId = result.nextId;
    // Connect entry to first statement
    if (result.entryId !== -1) {
        edges.push({
            from: entryBlock.id,
            to: result.entryId,
            type: 'sequential',
        });
    }
    // Create exit block
    const exitBlock = {
        id: currentId++,
        type: 'exit',
        start_line: body.endPosition.row + 1,
        end_line: body.endPosition.row + 1,
        start_column: lastColumn(body),
    };
    blocks.push(exitBlock);
    // Connect last statements to exit
    for (const exitId of result.exitIds) {
        edges.push({
            from: exitId,
            to: exitBlock.id,
            type: 'sequential',
        });
    }
    // If body is empty, connect entry directly to exit
    if (result.entryId === -1) {
        edges.push({
            from: entryBlock.id,
            to: exitBlock.id,
            type: 'sequential',
        });
    }
    return { blocks, edges, nextId: currentId };
}
/**
 * Process statements in a block.
 */
function processStatements(container, startId, blocks, edges, dialect) {
    let currentId = startId;
    let firstBlockId = -1;
    let lastExitIds = [];
    for (let i = 0; i < container.childCount; i++) {
        const stmt = container.child(i);
        if (!stmt)
            continue;
        // Skip non-statement nodes
        if (!isStatement(stmt, dialect))
            continue;
        const result = processStatement(stmt, currentId, blocks, edges, dialect);
        currentId = result.nextId;
        if (firstBlockId === -1) {
            firstBlockId = result.entryId;
        }
        else {
            // Connect previous exits to this entry
            for (const exitId of lastExitIds) {
                edges.push({
                    from: exitId,
                    to: result.entryId,
                    type: 'sequential',
                });
            }
        }
        lastExitIds = result.exitIds;
    }
    return {
        entryId: firstBlockId,
        exitIds: lastExitIds,
        nextId: currentId,
    };
}
/**
 * Process a single statement.
 */
function processStatement(stmt, startId, blocks, edges, dialect) {
    switch (stmt.type) {
        case 'if_statement':
            return processIfStatement(stmt, startId, blocks, edges, dialect);
        case 'for_statement':
        case 'enhanced_for_statement':
        case 'for_in_statement':
        case 'for_of_statement':
        case 'foreach_statement': // C#
            return processForStatement(stmt, startId, blocks, edges, dialect);
        case 'while_statement':
            return processWhileStatement(stmt, startId, blocks, edges, dialect);
        case 'do_statement':
            return processDoWhileStatement(stmt, startId, blocks, edges, dialect);
        case 'try_statement':
            return processTryStatement(stmt, startId, blocks, edges, dialect);
        case 'switch_expression':
        case 'switch_statement':
            return processSwitchStatement(stmt, startId, blocks, edges, dialect);
        // C# scoped blocks add no branching — flow through the inner block so its
        // nested statements are still captured.
        case 'using_statement':
        case 'lock_statement':
        case 'checked_statement':
        case 'unsafe_statement': {
            const inner = stmt.childForFieldName('body') ?? lastBlockChild(stmt);
            if (inner)
                return processStatement(inner, startId, blocks, edges, dialect);
            return processSimpleStatement(stmt, startId, blocks);
        }
        case 'block':
        case 'statement_block':
            return processStatements(stmt, startId, blocks, edges, dialect);
        default:
            return processSimpleStatement(stmt, startId, blocks);
    }
}
/** Last direct `block` child of a node (C# `lock`/`unsafe` bodies are unnamed). */
function lastBlockChild(node) {
    for (let i = node.childCount - 1; i >= 0; i--) {
        const c = node.child(i);
        if (c && c.type === 'block')
            return c;
    }
    return null;
}
/**
 * Process a simple (non-control-flow) statement.
 */
function processSimpleStatement(stmt, startId, blocks) {
    const block = {
        id: startId,
        type: 'normal',
        start_line: stmt.startPosition.row + 1,
        end_line: stmt.endPosition.row + 1,
        start_column: stmt.startPosition.column,
    };
    blocks.push(block);
    return {
        entryId: startId,
        exitIds: [startId],
        nextId: startId + 1,
    };
}
/**
 * Process an if statement.
 */
function processIfStatement(stmt, startId, blocks, edges, dialect) {
    let currentId = startId;
    // Create conditional block
    const condBlock = {
        id: currentId++,
        type: 'conditional',
        start_line: stmt.startPosition.row + 1,
        end_line: stmt.startPosition.row + 1,
        start_column: stmt.startPosition.column,
    };
    blocks.push(condBlock);
    const exitIds = [];
    // Process consequence (then branch)
    const consequence = stmt.childForFieldName('consequence');
    if (consequence) {
        const thenResult = processStatement(consequence, currentId, blocks, edges, dialect);
        currentId = thenResult.nextId;
        edges.push({
            from: condBlock.id,
            to: thenResult.entryId,
            type: 'true',
        });
        exitIds.push(...thenResult.exitIds);
    }
    // Process alternative (else branch)
    const alternative = stmt.childForFieldName('alternative');
    if (alternative) {
        const elseResult = processStatement(alternative, currentId, blocks, edges, dialect);
        currentId = elseResult.nextId;
        edges.push({
            from: condBlock.id,
            to: elseResult.entryId,
            type: 'false',
        });
        exitIds.push(...elseResult.exitIds);
    }
    else {
        // No else branch - condition block can exit directly
        exitIds.push(condBlock.id);
    }
    return {
        entryId: condBlock.id,
        exitIds,
        nextId: currentId,
    };
}
/**
 * Process a for statement.
 */
function processForStatement(stmt, startId, blocks, edges, dialect) {
    let currentId = startId;
    // Create loop header block
    const loopBlock = {
        id: currentId++,
        type: 'loop',
        start_line: stmt.startPosition.row + 1,
        end_line: stmt.startPosition.row + 1,
        start_column: stmt.startPosition.column,
    };
    blocks.push(loopBlock);
    // Process body
    const body = stmt.childForFieldName('body');
    if (body) {
        const bodyResult = processStatement(body, currentId, blocks, edges, dialect);
        currentId = bodyResult.nextId;
        // Connect loop to body (true branch)
        edges.push({
            from: loopBlock.id,
            to: bodyResult.entryId,
            type: 'true',
        });
        // Connect body exits back to loop (back edge)
        for (const exitId of bodyResult.exitIds) {
            edges.push({
                from: exitId,
                to: loopBlock.id,
                type: 'back',
            });
        }
    }
    return {
        entryId: loopBlock.id,
        exitIds: [loopBlock.id], // Exit when condition is false
        nextId: currentId,
    };
}
/**
 * Process a while statement.
 */
function processWhileStatement(stmt, startId, blocks, edges, dialect) {
    // Similar to for statement
    return processForStatement(stmt, startId, blocks, edges, dialect);
}
/**
 * Process a do-while statement.
 */
function processDoWhileStatement(stmt, startId, blocks, edges, dialect) {
    let currentId = startId;
    // Process body first
    const body = stmt.childForFieldName('body');
    let bodyEntryId = currentId;
    let bodyExitIds = [];
    if (body) {
        const bodyResult = processStatement(body, currentId, blocks, edges, dialect);
        currentId = bodyResult.nextId;
        bodyEntryId = bodyResult.entryId;
        bodyExitIds = bodyResult.exitIds;
    }
    // Create condition block
    const condBlock = {
        id: currentId++,
        type: 'loop',
        start_line: stmt.endPosition.row + 1,
        end_line: stmt.endPosition.row + 1,
        start_column: lastColumn(stmt),
    };
    blocks.push(condBlock);
    // Connect body to condition
    for (const exitId of bodyExitIds) {
        edges.push({
            from: exitId,
            to: condBlock.id,
            type: 'sequential',
        });
    }
    // Back edge from condition to body
    edges.push({
        from: condBlock.id,
        to: bodyEntryId,
        type: 'back',
    });
    return {
        entryId: bodyEntryId,
        exitIds: [condBlock.id],
        nextId: currentId,
    };
}
/**
 * Process a try statement.
 */
function processTryStatement(stmt, startId, blocks, edges, dialect) {
    let currentId = startId;
    const exitIds = [];
    // Process try body
    const body = stmt.childForFieldName('body');
    let tryEntryId = -1;
    if (body) {
        const bodyResult = processStatements(body, currentId, blocks, edges, dialect);
        currentId = bodyResult.nextId;
        tryEntryId = bodyResult.entryId;
        exitIds.push(...bodyResult.exitIds);
    }
    // Process catch clauses
    for (let i = 0; i < stmt.childCount; i++) {
        const child = stmt.child(i);
        if (child?.type === 'catch_clause') {
            const catchBody = child.childForFieldName('body');
            if (catchBody) {
                const catchResult = processStatements(catchBody, currentId, blocks, edges, dialect);
                currentId = catchResult.nextId;
                // Add exception edges from try blocks to catch
                if (tryEntryId !== -1) {
                    edges.push({
                        from: tryEntryId,
                        to: catchResult.entryId,
                        type: 'exception',
                    });
                }
                exitIds.push(...catchResult.exitIds);
            }
        }
    }
    // Process finally clause (Java: finally, JS: finalizer). C# has no field —
    // the `finally_clause` is a child node whose body is a `block`.
    let finallyClause = stmt.childForFieldName('finally') ?? stmt.childForFieldName('finalizer');
    if (!finallyClause && dialect === 'csharp') {
        for (let i = 0; i < stmt.childCount; i++) {
            const child = stmt.child(i);
            if (child?.type === 'finally_clause') {
                finallyClause = lastBlockChild(child);
                break;
            }
        }
    }
    if (finallyClause) {
        const finallyResult = processStatements(finallyClause, currentId, blocks, edges, dialect);
        currentId = finallyResult.nextId;
        // Connect all exits to finally
        for (const exitId of exitIds) {
            edges.push({
                from: exitId,
                to: finallyResult.entryId,
                type: 'sequential',
            });
        }
        return {
            entryId: tryEntryId !== -1 ? tryEntryId : finallyResult.entryId,
            exitIds: finallyResult.exitIds,
            nextId: currentId,
        };
    }
    return {
        entryId: tryEntryId,
        exitIds,
        nextId: currentId,
    };
}
/**
 * Process a switch statement.
 */
function processSwitchStatement(stmt, startId, blocks, edges, dialect) {
    let currentId = startId;
    // Create conditional block for switch expression
    const switchBlock = {
        id: currentId++,
        type: 'conditional',
        start_line: stmt.startPosition.row + 1,
        end_line: stmt.startPosition.row + 1,
        start_column: stmt.startPosition.column,
    };
    blocks.push(switchBlock);
    const exitIds = [];
    // Find switch body
    const body = stmt.childForFieldName('body');
    if (body) {
        // Per-case containers: JS `switch_case`/`switch_default`,
        // C# `switch_section`, Java `switch_block_statement_group`/`switch_rule`.
        const caseTypes = dialect === 'js'
            ? ['switch_case', 'switch_default']
            : dialect === 'csharp'
                ? ['switch_section']
                : ['switch_block_statement_group', 'switch_rule'];
        for (let i = 0; i < body.childCount; i++) {
            const child = body.child(i);
            if (child && caseTypes.includes(child.type)) {
                const caseResult = processStatements(child, currentId, blocks, edges, dialect);
                currentId = caseResult.nextId;
                if (caseResult.entryId !== -1) {
                    edges.push({
                        from: switchBlock.id,
                        to: caseResult.entryId,
                        type: 'sequential',
                    });
                    exitIds.push(...caseResult.exitIds);
                }
            }
        }
    }
    // If no cases, switch exits directly
    if (exitIds.length === 0) {
        exitIds.push(switchBlock.id);
    }
    return {
        entryId: switchBlock.id,
        exitIds,
        nextId: currentId,
    };
}
/**
 * Build CFG for Bash/Shell code.
 *
 * Processes function_definition bodies and the top-level program body
 * as a synthetic "main" function.
 */
function buildBashCFG(tree, startId, cache) {
    const allBlocks = [];
    const allEdges = [];
    let blockIdCounter = startId;
    // Process function_definition nodes. `getNodesFromCache` reuses the
    // per-file node cache populated by `collectAllNodes` at analyzer entry
    // (`function_definition` is in the Bash cache set); falls back to a
    // fresh `findNodes` walk when the cache is absent (library callers).
    // cognium-dev #254 T2#9.
    const functions = getNodesFromCache(tree.rootNode, 'function_definition', cache);
    for (const func of functions) {
        const body = func.childForFieldName('body');
        if (!body)
            continue;
        const { blocks, edges, nextId } = buildMethodCFG(body, blockIdCounter, 'java');
        allBlocks.push(...blocks);
        allEdges.push(...edges);
        blockIdCounter = nextId;
    }
    // Process top-level program body as a synthetic "main"
    // Filter out function_definition nodes to avoid duplicating them
    const topLevelStatements = [];
    for (let i = 0; i < tree.rootNode.childCount; i++) {
        const child = tree.rootNode.child(i);
        if (child && child.type !== 'function_definition' && isBashStatement(child)) {
            topLevelStatements.push(child);
        }
    }
    if (topLevelStatements.length > 0) {
        // Create entry block
        const entryBlock = {
            id: blockIdCounter++,
            type: 'entry',
            start_line: topLevelStatements[0].startPosition.row + 1,
            end_line: topLevelStatements[0].startPosition.row + 1,
        };
        allBlocks.push(entryBlock);
        let lastExitIds = [];
        let firstBlockId = -1;
        for (const stmt of topLevelStatements) {
            const result = processStatement(stmt, blockIdCounter, allBlocks, allEdges, 'java');
            blockIdCounter = result.nextId;
            if (firstBlockId === -1) {
                firstBlockId = result.entryId;
            }
            else {
                for (const exitId of lastExitIds) {
                    allEdges.push({ from: exitId, to: result.entryId, type: 'sequential' });
                }
            }
            lastExitIds = result.exitIds;
        }
        // Connect entry to first statement
        if (firstBlockId !== -1) {
            allEdges.push({ from: entryBlock.id, to: firstBlockId, type: 'sequential' });
        }
        // Create exit block
        const exitBlock = {
            id: blockIdCounter,
            type: 'exit',
            start_line: topLevelStatements[topLevelStatements.length - 1].endPosition.row + 1,
            end_line: topLevelStatements[topLevelStatements.length - 1].endPosition.row + 1,
        };
        allBlocks.push(exitBlock);
        for (const exitId of lastExitIds) {
            allEdges.push({ from: exitId, to: exitBlock.id, type: 'sequential' });
        }
    }
    return { blocks: allBlocks, edges: allEdges };
}
/**
 * Check if a Bash node is a statement-like construct.
 */
function isBashStatement(node) {
    const bashStatementTypes = new Set([
        'command',
        'variable_assignment',
        'if_statement',
        'for_statement',
        'while_statement',
        'case_statement',
        'pipeline',
        'list',
        'redirected_statement',
        'compound_statement',
        'subshell',
        'declaration_command',
    ]);
    return bashStatementTypes.has(node.type);
}
/**
 * Check if a node is a statement.
 */
function isStatement(node, dialect) {
    if (dialect === 'csharp')
        return csharpStatementTypes.has(node.type);
    const javaStatementTypes = new Set([
        'local_variable_declaration',
        'expression_statement',
        'if_statement',
        'for_statement',
        'enhanced_for_statement',
        'while_statement',
        'do_statement',
        'try_statement',
        'switch_statement',
        'switch_expression',
        'return_statement',
        'throw_statement',
        'break_statement',
        'continue_statement',
        'assert_statement',
        'synchronized_statement',
        'block',
    ]);
    const jsStatementTypes = new Set([
        'lexical_declaration',
        'variable_declaration',
        'expression_statement',
        'if_statement',
        'for_statement',
        'for_in_statement',
        'for_of_statement',
        'while_statement',
        'do_statement',
        'try_statement',
        'switch_statement',
        'return_statement',
        'throw_statement',
        'break_statement',
        'continue_statement',
        'statement_block',
        'with_statement',
        'labeled_statement',
        'debugger_statement',
        'empty_statement',
        'export_statement',
        'import_statement',
    ]);
    return dialect === 'js' ? jsStatementTypes.has(node.type) : javaStatementTypes.has(node.type);
}
// C# statement node types (grammar diverges from Java on declarations,
// iteration and scoped blocks). Kept module-level so `isStatement` allocates
// it once rather than per call.
const csharpStatementTypes = new Set([
    'local_declaration_statement',
    'expression_statement',
    'if_statement',
    'for_statement',
    'foreach_statement',
    'while_statement',
    'do_statement',
    'try_statement',
    'switch_statement',
    'return_statement',
    'throw_statement',
    'break_statement',
    'continue_statement',
    'using_statement',
    'lock_statement',
    'checked_statement',
    'unsafe_statement',
    'yield_statement',
    'goto_statement',
    'block',
]);
// =============================================================================
// Go CFG Builder
// =============================================================================
/**
 * Build CFG for Go code.
 *
 * Processes function_declaration and method_declaration bodies.
 * Top-level source_file statements are treated as a synthetic main.
 */
function buildGoCFG(tree, blockIdCounter, cache) {
    const allBlocks = [];
    const allEdges = [];
    // Both `function_declaration` and `method_declaration` are in the Go
    // cache set (see getNodeTypesForLanguage 'go' in analyzer.ts). Cache
    // lookup is O(1); falls back to `findNodes` when absent.
    // cognium-dev #254 T2#9.
    const functions = [
        ...getNodesFromCache(tree.rootNode, 'function_declaration', cache),
        ...getNodesFromCache(tree.rootNode, 'method_declaration', cache),
    ];
    for (const func of functions) {
        const body = func.childForFieldName('body');
        if (!body || body.type !== 'block')
            continue;
        const { blocks, edges, nextId } = buildMethodCFG(body, blockIdCounter, 'java');
        allBlocks.push(...blocks);
        allEdges.push(...edges);
        blockIdCounter = nextId;
    }
    // Process top-level var/const declarations as a synthetic block
    const hasTopLevelDecls = tree.rootNode.children.some(c => c !== null && isGoStatement(c));
    if (hasTopLevelDecls) {
        // Create a single block for top-level declarations
        const block = {
            id: blockIdCounter,
            type: 'normal',
            start_line: 1,
            end_line: tree.rootNode.endPosition.row + 1,
        };
        allBlocks.push(block);
    }
    return { blocks: allBlocks, edges: allEdges };
}
/**
 * Check if a Go node is a statement-like construct.
 */
function isGoStatement(node) {
    const goStatementTypes = new Set([
        'short_var_declaration',
        'var_declaration',
        'assignment_statement',
        'expression_statement',
        'if_statement',
        'for_statement',
        'switch_statement',
        'type_switch_statement',
        'select_statement',
        'return_statement',
        'go_statement',
        'defer_statement',
        'send_statement',
        'inc_statement',
        'dec_statement',
        'block',
        'type_declaration',
        'const_declaration',
    ]);
    return goStatementTypes.has(node.type);
}
//# sourceMappingURL=cfg.js.map