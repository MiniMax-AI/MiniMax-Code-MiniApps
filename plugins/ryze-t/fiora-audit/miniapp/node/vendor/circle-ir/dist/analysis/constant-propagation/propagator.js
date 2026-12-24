/**
 * Main Constant Propagator class.
 *
 * Tracks constant values through variable assignments and evaluates expressions
 * to detect dead code and reduce false positives in taint analysis.
 */
import { isKnown, createUnknown, getNodeText, getNodeLine } from './ast-utils.js';
import { ExpressionEvaluator } from './evaluator.js';
import { TAINT_PATTERN_REGEX, SANITIZER_METHODS, PROPAGATOR_METHODS, ANTI_SANITIZER_METHODS, HTML_CONTEXT_ENCODER_METHODS, HTML_CONTEXT_ENCODER_UNCOVERED_SINKS, } from './patterns.js';
import { javaArrayElementStorageKey } from '../java-array-element-keys.js';
/**
 * Constant Propagator for taint analysis.
 *
 * Key features:
 * - Tracks variable → constant value mappings
 * - Evaluates arithmetic, comparison, and string expressions
 * - Detects dead/unreachable code via if/switch/ternary evaluation
 * - Integrates with taint analysis to skip false positives
 */
export class ConstantPropagator {
    symbols = new Map();
    tainted = new Set();
    unreachableLines = new Set();
    taintedCollections = new Map();
    // Track variables explicitly assigned from sanitizer calls
    sanitizedVars = new Set();
    /** #589: per sanitized variable, the sink types its context-specific encoder does NOT clean. */
    sanitizedVarUncovered = new Map();
    source = '';
    evaluator;
    // Track the expression node that defined each variable (for refinement)
    definitionNodes = new Map();
    // Track if we're inside a conditional branch (for conservative taint handling)
    inConditionalBranch = false;
    // Track which methods always return constants (inter-procedural analysis)
    methodReturnsConstant = new Set();
    // Track which methods always return sanitized values (inter-procedural analysis)
    methodReturnsSanitized = new Set();
    /** #581: same-file helpers named like a class-less sanitizer but not actually sanitizing. */
    localNonSanitizing = new Set();
    /**
     * #589: same-file helpers whose every reachable return is a direct call to a
     * context-specific HTML encoder (`return StringEscapeUtils.escapeHtml(v);`).
     * Such a helper cleans `xss` like the encoder it wraps, but not `trust_boundary`.
     */
    methodReturnsHtmlEncoderOnly = new Set();
    methodNotHtmlEncoderOnly = new Set();
    // Track which methods return a specific parameter (index) - for taint propagation
    methodReturnsParameter = new Map();
    // Track which methods return safe (non-tainted) values even with tainted input
    methodReturnsSafeValue = new Set();
    /** Go locals (method-scoped) that were ever assigned a value const-prop cannot prove clean (#751). */
    goUnknownVars = new Set();
    /** Every method-scoped name handleGoAssignment wrote; these get no unscoped alias in the result. */
    goScopedNames = new Set();
    // Additional taint patterns (for test harnesses to inject custom patterns)
    additionalTaintPatterns = [];
    // Track list elements by index for precise list taint tracking
    listElements = new Map();
    /** Lists that received taint via addAll (SecuriBench Collections8 get(0) recall). */
    listAddAllFromTainted = new Set();
    // Track loop variables (should not be overwritten with constant values)
    loopVariables = new Set();
    // Track tainted array elements: array name → set of tainted indices (or '*' for whole array)
    taintedArrayElements = new Map();
    // Track current method name for scoping local variables
    currentMethod = null;
    /** Start lines of nested `{ ... }` blocks — disambiguate same-named locals (#476 Collections10). */
    blockScopeStack = [];
    lineBlockScopes = new Map();
    /** Skip block-scope push on the method/constructor body `{ ... }` (#476). */
    skipMethodBodyBlockScope = false;
    // Track conditional taints: which variables were tainted under which conditions
    // Maps condition expression string → set of variables tainted under that condition
    conditionalTaints = new Map();
    // Stack of condition expressions we're currently inside (for nested ifs)
    conditionStack = [];
    // Track which lines are under which conditions
    lineConditions = new Map();
    // Track lines that are inside synchronized blocks (where field strong updates are safe)
    synchronizedLines = new Set();
    // Track if we're currently inside a synchronized block
    inSynchronizedBlock = false;
    // Track iterator sources: iterator variable name → collection name it was created from
    iteratorSources = new Map();
    /** Vars assigned from `iter.next()` — do not retro-clear on later iterator rebind (#476). */
    taintedFromIteratorNext = new Set();
    // Track class field names (declared at class level, not local variables)
    classFields = new Set();
    // Track tainted method parameters for inter-procedural analysis
    taintedParametersList = [];
    // Track instance fields assigned from tainted constructor parameters
    instanceFieldTaint = new Map();
    // Track current class name for field taint tracking
    currentClassName = null;
    // Track if we're currently inside a constructor (vs regular method)
    inConstructor = false;
    // Map constructor parameter names to their positions (0-indexed)
    constructorParamPositions = new Map();
    // Sprint 9 #58.1 — names of `static final Pattern` fields whose compiled
    // regex is strict-anchored (provably matches a bounded character set).
    // Populated lazily on first access via `getSafePatternFields()`.
    safePatternFieldsCache = null;
    // Sprint 36 #141 — per-top-level memoization for isTaintedExpression.
    // Allocated on entry to top-level isTaintedExpression calls and cleared on
    // exit. Prevents exponential blowup on deeply nested method-invocation
    // chains (e.g. `Stream.builder().add(...).add(...)...`), where the step's
    // explicit recursion on `objectNode` and the wrapper's iterative descent
    // would otherwise re-walk the same chain spine repeatedly.
    // Kept per-call (not per-analyze) so mutations to `this.tainted` between
    // top-level calls cannot return stale `false` for newly-tainted subtrees.
    // Keyed by `Node.id` (tree-sitter's unique pointer-cast id) — Node objects
    // are fresh JS wrappers per traversal, so identity-keyed Map<Node, ...>
    // would never hit between the explicit recursion at line 2245 and the
    // wrapper's iterative child descent.
    isTaintedExpressionCache = null;
    /**
     * cognium-dev#814 S2: per-iteration overlay of callee parameter names that
     * received tainted actuals at same-file call sites. Filled by a fixpoint
     * loop so callee bodies are analyzed with correct param taint regardless of
     * method declaration order.
     */
    javaCalleeParameterOverlay;
    /**
     * Analyze source code and build constant propagation state.
     */
    analyze(tree, sourceCode, additionalTaintPatterns = [], sanitizerMethods = [], taintedParameters = [], language) {
        this.source = sourceCode;
        this.additionalTaintPatterns = additionalTaintPatterns;
        this.taintedParametersList = taintedParameters;
        const omitJavaUnscopedTaintAliases = language === 'java';
        this.symbols.clear();
        this.tainted.clear();
        this.unreachableLines.clear();
        this.taintedCollections.clear();
        this.definitionNodes.clear();
        this.inConditionalBranch = false;
        this.methodReturnsConstant.clear();
        this.goUnknownVars.clear();
        this.goScopedNames.clear();
        this.methodReturnsSanitized.clear();
        this.localNonSanitizing.clear();
        this.methodReturnsHtmlEncoderOnly.clear();
        this.methodNotHtmlEncoderOnly.clear();
        this.methodReturnsParameter.clear();
        this.methodReturnsSafeValue.clear();
        this.listElements.clear();
        this.listAddAllFromTainted.clear();
        this.loopVariables.clear();
        this.taintedArrayElements.clear();
        this.sanitizedVars.clear();
        this.sanitizedVarUncovered.clear();
        this.currentMethod = null;
        this.blockScopeStack = [];
        this.lineBlockScopes.clear();
        this.skipMethodBodyBlockScope = false;
        this.conditionalTaints.clear();
        this.conditionStack = [];
        this.lineConditions.clear();
        this.synchronizedLines.clear();
        this.inSynchronizedBlock = false;
        this.iteratorSources.clear();
        this.taintedFromIteratorNext.clear();
        this.classFields.clear();
        this.instanceFieldTaint.clear();
        this.currentClassName = null;
        this.inConstructor = false;
        this.constructorParamPositions.clear();
        this.safePatternFieldsCache = null;
        this.isTaintedExpressionCache = null;
        this.javaCalleeParameterOverlay = undefined;
        // Pre-pass: single tree walk that collects class fields (previously
        // `collectClassFields`) AND method nodes (previously `findAllMethods`,
        // called from `analyzeMethodReturns`). Both prior walks did a full
        // iterative DFS over `tree.rootNode`; fusing halves the file-level
        // pre-pass walk cost. cognium-dev #254 T1#2.
        const prePassMethods = this.collectClassFieldsAndMethods(tree.rootNode);
        // Pre-populate methodReturnsSanitized with methods marked with @sanitizer annotation
        for (const methodName of sanitizerMethods) {
            this.methodReturnsSanitized.add(methodName);
        }
        // Create evaluator with symbol lookup that handles scoped names
        this.evaluator = new ExpressionEvaluator(this.source, (name) => this.lookupSymbol(name));
        // Pre-pass: identify methods that always return constants or sanitized values
        this.analyzeMethodReturns(prePassMethods);
        // Sprint 9 #55 — Pre-pass: fold Python module-level constant assignments
        // (`DEBUG = False`, `FOO = "bar"`) into the symbol table so dead-code
        // detection of `if DEBUG:` guards inside functions can mark the body
        // unreachable. We do this only for top-level `assignment` nodes whose
        // RHS is a primitive literal — keeps the change narrow and avoids the
        // recursion hazards of dispatching the full `handleAssignment` path
        // on Python ASTs.
        this.seedPythonModuleConstants(tree.rootNode);
        const javaMethodParamIndex = this.buildJavaMethodParameterIndex(prePassMethods);
        const javaCalleeOverlay = new Map();
        // cognium-dev#1320: class fields tainted by an earlier round. A field
        // written in one method is read in another (`dataBad = data;` in bad(),
        // `String data = dataBad;` in badSink()), so it is seeded unscoped for
        // every method, as the result below already reports it.
        const javaFieldCarry = new Set();
        // A parameter or local that shadows a field is stored under the same
        // `method:x` key as a bare write to the field, so only a key whose name is
        // not declared in that method counts as a write to the field.
        const javaMethodLocals = omitJavaUnscopedTaintAliases && this.classFields.size > 0
            ? this.collectJavaMethodLocals(tree.rootNode)
            : new Map();
        if (omitJavaUnscopedTaintAliases && (javaMethodParamIndex.arityKeyToParams.size > 0 || this.classFields.size > 0)) {
            // Fixpoint: same-file calls pass taint into callees; const-prop order
            // follows declaration order, so seed params from call sites iteratively.
            let prevSig = 'fields:[]';
            for (let round = 0; round < 16; round++) {
                this.resetStateForJavaFixpointRound();
                for (const field of javaFieldCarry)
                    this.tainted.add(field);
                this.javaCalleeParameterOverlay = javaCalleeOverlay;
                this.visit(tree.rootNode);
                this.refineTaintFromConstants();
                this.javaCalleeParameterOverlay = undefined;
                const discovered = javaMethodParamIndex.arityKeyToParams.size > 0
                    ? this.collectJavaCalleeParameterSeedsFromCalls(tree.rootNode, javaMethodParamIndex)
                    : new Map();
                let sig = '';
                for (const [m, ps] of [...discovered.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
                    sig += `${m}:[${[...ps].sort().join(',')}];`;
                }
                for (const field of this.javaFieldsWrittenWithTaint(javaMethodLocals))
                    javaFieldCarry.add(field);
                sig += `fields:[${[...javaFieldCarry].sort().join(',')}]`;
                if (sig === prevSig) {
                    break;
                }
                prevSig = sig;
                for (const [m, ps] of discovered) {
                    let acc = javaCalleeOverlay.get(m);
                    if (!acc) {
                        acc = new Set();
                        javaCalleeOverlay.set(m, acc);
                    }
                    for (const p of ps) {
                        acc.add(p);
                    }
                }
            }
        }
        else {
            this.visit(tree.rootNode);
            this.refineTaintFromConstants();
        }
        // Build result with both scoped and unscoped names for backward compatibility
        // Unscoped names are needed for legacy code and tests
        const resultTainted = new Set(this.tainted);
        const resultSanitized = new Set(this.sanitizedVars);
        const resultSymbols = new Map(this.symbols);
        // Add unscoped versions of scoped names for backward compatibility
        for (const name of this.tainted) {
            if (name.includes(':')) {
                if (/^[^:]+:b\d+:/.test(name)) {
                    continue;
                }
                if (omitJavaUnscopedTaintAliases) {
                    continue;
                }
                const unscoped = name.substring(name.indexOf(':') + 1);
                resultTainted.add(unscoped);
            }
        }
        if (omitJavaUnscopedTaintAliases) {
            for (const field of this.javaFieldsWrittenWithTaint(javaMethodLocals)) {
                resultTainted.add(field);
            }
        }
        // #589 review: do NOT copy sanitizedVarUncovered onto the bare name.
        // The unscoped sanitizedVars alias stays for legacy readers, but uncovered
        // sink types are decided from the scoped `method:var` key only — otherwise
        // a sibling method's local of the same name inherits the encoder set.
        const resultScopes = new Map(this.sanitizedVarUncovered);
        for (const name of this.sanitizedVars) {
            if (name.includes(':')) {
                const unscoped = name.substring(name.indexOf(':') + 1);
                resultSanitized.add(unscoped);
            }
        }
        // Add unscoped symbols for backward compatibility with tests
        // The scoped versions take priority in filterCleanVariableSinks
        for (const [name, value] of this.symbols) {
            // cognium-dev#751: a Go local is only meaningful in its own function. An
            // unscoped alias would let `query := "SELECT 1"` in one function make
            // every other function's `query` look clean to the veto.
            if (this.goScopedNames.has(name))
                continue;
            if (name.includes(':')) {
                if (/^[^:]+:b\d+:/.test(name)) {
                    continue;
                }
                const unscoped = name.substring(name.indexOf(':') + 1);
                // Only add if not already present (scoped version wins on conflict)
                if (!resultSymbols.has(unscoped)) {
                    resultSymbols.set(unscoped, value);
                }
            }
        }
        return {
            symbols: resultSymbols,
            tainted: resultTainted,
            lineBlockScopes: new Map(this.lineBlockScopes),
            unreachableLines: new Set(this.unreachableLines),
            taintedCollections: new Map(this.taintedCollections),
            taintedArrayElements: new Map(this.taintedArrayElements),
            sanitizedVars: resultSanitized,
            sanitizedVarUncovered: resultScopes,
            conditionalTaints: new Map(this.conditionalTaints),
            lineConditions: new Map(this.lineConditions),
            synchronizedLines: new Set(this.synchronizedLines),
            instanceFieldTaint: new Map(this.instanceFieldTaint),
            constantReturningMethods: new Set(this.methodReturnsConstant),
        };
    }
    /**
     * cognium-dev#1320: class fields the current state shows taint written to:
     * `this.x = …` (key `this.x`), or a bare `x = …` in a method (key
     * `method:x`) where `x` is not a parameter or local of that method.
     */
    javaFieldsWrittenWithTaint(methodLocals) {
        const out = new Set();
        for (const name of this.tainted) {
            if (name.startsWith('this.')) {
                const field = name.substring(5);
                if (this.classFields.has(field))
                    out.add(field);
                continue;
            }
            if (!name.includes(':') || /^[^:]+:b\d+:/.test(name))
                continue;
            const method = name.substring(0, name.indexOf(':'));
            const field = name.substring(name.indexOf(':') + 1);
            if (!this.classFields.has(field))
                continue;
            if (methodLocals.get(method)?.has(field))
                continue;
            out.add(field);
        }
        return out;
    }
    /**
     * Java: parameter and local names declared in each method or constructor,
     * keyed by simple name (overloads are merged). Bodies of nested and
     * anonymous classes belong to their own methods and are not included.
     */
    collectJavaMethodLocals(root) {
        const out = new Map();
        const addName = (set, n) => {
            if (n && n.type === 'identifier')
                set.add(getNodeText(n, this.source));
        };
        const stack = [root];
        while (stack.length > 0) {
            const n = stack.pop();
            if (!n)
                continue;
            for (const child of n.children)
                if (child)
                    stack.push(child);
            if (n.type !== 'method_declaration' && n.type !== 'constructor_declaration')
                continue;
            const nameNode = n.childForFieldName('name');
            if (!nameNode)
                continue;
            const methodName = getNodeText(nameNode, this.source);
            let names = out.get(methodName);
            if (!names) {
                names = new Set();
                out.set(methodName, names);
            }
            for (const p of this.getMethodParameters(n))
                names.add(p);
            const body = n.childForFieldName('body');
            const inner = body ? [body] : [];
            while (inner.length > 0) {
                const b = inner.pop();
                if (!b)
                    continue;
                switch (b.type) {
                    case 'class_body':
                    case 'method_declaration':
                    case 'constructor_declaration':
                        continue;
                    case 'variable_declarator':
                    case 'formal_parameter':
                    case 'catch_formal_parameter':
                    case 'enhanced_for_statement':
                    case 'resource':
                        addName(names, b.childForFieldName('name'));
                        break;
                    case 'lambda_expression': {
                        const params = b.childForFieldName('parameters');
                        addName(names, params);
                        break;
                    }
                    case 'inferred_parameters':
                        for (const id of b.children)
                            addName(names, id);
                        break;
                }
                for (const child of b.children)
                    if (child)
                        inner.push(child);
            }
        }
        return out;
    }
    /**
     * Clear per-visit const-prop state between Java fixpoint rounds. Keeps
     * `classFields` from the one-time collection pass.
     */
    resetStateForJavaFixpointRound() {
        this.symbols.clear();
        this.tainted.clear();
        this.unreachableLines.clear();
        this.taintedCollections.clear();
        this.definitionNodes.clear();
        this.inConditionalBranch = false;
        this.goUnknownVars.clear();
        this.goScopedNames.clear();
        this.listElements.clear();
        this.listAddAllFromTainted.clear();
        this.loopVariables.clear();
        this.taintedArrayElements.clear();
        this.sanitizedVars.clear();
        this.sanitizedVarUncovered.clear();
        this.currentMethod = null;
        this.blockScopeStack = [];
        this.lineBlockScopes.clear();
        this.skipMethodBodyBlockScope = false;
        this.conditionalTaints.clear();
        this.conditionStack = [];
        this.lineConditions.clear();
        this.synchronizedLines.clear();
        this.inSynchronizedBlock = false;
        this.iteratorSources.clear();
        this.taintedFromIteratorNext.clear();
        this.instanceFieldTaint.clear();
        this.currentClassName = null;
        this.inConstructor = false;
        this.constructorParamPositions.clear();
        this.isTaintedExpressionCache = null;
    }
    /**
     * Index same-file Java callables by `simpleName#argCount` with arity-only
     * keys. If two overloads share the same simple name and parameter count,
     * that key is marked ambiguous and callee-param seeding skips it (avoids
     * wiring the wrong formal list).
     */
    buildJavaMethodParameterIndex(methods) {
        const byKey = new Map();
        for (const m of methods) {
            const nameNode = m.childForFieldName('name');
            const methodName = nameNode ? getNodeText(nameNode, this.source) : null;
            if (!methodName)
                continue;
            const params = this.getMethodParameters(m);
            if (params.length === 0)
                continue;
            const key = `${methodName}#${params.length}`;
            let list = byKey.get(key);
            if (!list) {
                list = [];
                byKey.set(key, list);
            }
            list.push(params);
        }
        const arityKeyToParams = new Map();
        const ambiguousArityKeys = new Set();
        for (const [key, lists] of byKey) {
            if (lists.length > 1) {
                const first = lists[0];
                const namesMatch = lists.every((p) => p.length === first.length && p.every((name, i) => name === first[i]));
                if (!namesMatch) {
                    ambiguousArityKeys.add(key);
                    continue;
                }
            }
            arityKeyToParams.set(key, lists[0]);
        }
        return { arityKeyToParams, ambiguousArityKeys };
    }
    /**
     * After a fixpoint round, find simple same-file `foo(arg)` calls where the
     * callee `foo` is declared in this compilation unit and an argument is
     * tainted; record those formal parameter names for the next overlay.
     */
    collectJavaCalleeParameterSeedsFromCalls(root, index) {
        const out = new Map();
        const walk = (node) => {
            if (node.type === 'method_declaration' ||
                node.type === 'function_declaration' ||
                node.type === 'constructor_declaration') {
                const nameNode = node.childForFieldName('name');
                const mName = nameNode ? getNodeText(nameNode, this.source) : null;
                const prev = this.currentMethod;
                this.currentMethod = mName;
                for (const c of node.children) {
                    walk(c);
                }
                this.currentMethod = prev;
                return;
            }
            if (node.type === 'method_invocation') {
                const calleeName = this.extractJavaCalleeSimpleName(node);
                if (calleeName) {
                    const argsNode = node.childForFieldName('arguments');
                    if (argsNode) {
                        const args = argsNode.children.filter((c) => c.type !== '(' && c.type !== ')' && c.type !== ',');
                        const arityKey = `${calleeName}#${args.length}`;
                        if (!index.ambiguousArityKeys.has(arityKey)) {
                            const formalList = index.arityKeyToParams.get(arityKey);
                            if (formalList && formalList.length > 0) {
                                for (let i = 0; i < args.length && i < formalList.length; i++) {
                                    const formal = formalList[i];
                                    if (!formal)
                                        continue;
                                    if (!this.isTaintedExpression(args[i]))
                                        continue;
                                    let acc = out.get(calleeName);
                                    if (!acc) {
                                        acc = new Set();
                                        out.set(calleeName, acc);
                                    }
                                    acc.add(formal);
                                }
                            }
                        }
                    }
                }
            }
            for (const c of node.children) {
                walk(c);
            }
        };
        walk(root);
        return out;
    }
    /**
     * Evaluate an expression to determine its constant value.
     */
    evaluateExpression(node) {
        return this.evaluator.evaluate(node);
    }
    /**
     * Check if a variable has a known constant value.
     */
    getValue(varName) {
        return this.symbols.get(varName);
    }
    /**
     * Check if a variable is tainted.
     */
    isTainted(varName) {
        return this.tainted.has(varName);
    }
    /**
     * Check if a line is reachable (not dead code).
     */
    isLineReachable(line) {
        return !this.unreachableLines.has(line);
    }
    // ===========================================================================
    // Inter-procedural Analysis
    // ===========================================================================
    /**
     * Pre-pass: Analyze all methods to detect those that always return constants or sanitized values.
     */
    analyzeMethodReturns(methods) {
        for (const method of methods) {
            const methodName = this.getMethodName(method);
            if (!methodName)
                continue;
            const body = method.childForFieldName('body');
            if (!body)
                continue;
            // Find all return statements
            const returns = [];
            const findReturns = (n) => {
                if (n.type === 'return_statement') {
                    returns.push(n);
                }
                for (const child of n.children) {
                    findReturns(child);
                }
            };
            findReturns(body);
            if (returns.length === 0)
                continue;
            // Create temp propagator for analysis
            const tempPropagator = new ConstantPropagator();
            tempPropagator.source = this.source;
            tempPropagator.additionalTaintPatterns = this.additionalTaintPatterns;
            // Mark parameters as tainted for parameter-return tracking
            const params = this.getMethodParameters(method);
            for (const paramName of params) {
                tempPropagator.tainted.add(paramName);
            }
            // Initialize evaluator for temp propagator
            tempPropagator.evaluator = new ExpressionEvaluator(tempPropagator.source, (name) => tempPropagator.symbols.get(name));
            tempPropagator.visit(body);
            // Analyze returns
            let allReturnsConstant = true;
            let allReturnsSanitized = true;
            let allReturnsSafe = true; // Track if all returns are non-tainted
            let allReturnsHtmlEncoder = true; // #589: every return is a direct HTML-encoder call
            let returnedParamIndex = -1;
            let hasReachableReturn = false;
            for (const ret of returns) {
                const retLine = getNodeLine(ret);
                if (tempPropagator.unreachableLines.has(retLine)) {
                    continue;
                }
                hasReachableReturn = true;
                const valueNode = this.returnExpressionValueNode(ret);
                if (!valueNode) {
                    allReturnsConstant = false;
                    allReturnsSanitized = false;
                    allReturnsHtmlEncoder = false;
                    allReturnsSafe = false; // void return or unknown - not safe
                    continue;
                }
                // #589: direct encoder return, or `String bar = escapeHtml(param); return bar;` (#589 S4).
                if (!this.returnExpressionIsHtmlEncoderOnly(valueNode, body, params)) {
                    allReturnsHtmlEncoder = false;
                }
                const value = tempPropagator.evaluateExpression(valueNode);
                if (!isKnown(value)) {
                    allReturnsConstant = false;
                }
                if (!this.isSanitizerCall(valueNode, body)) {
                    allReturnsSanitized = false;
                }
                // Check if return value is tainted
                if (tempPropagator.isTaintedExpression(valueNode)) {
                    allReturnsSafe = false;
                }
                if (params.length > 0) {
                    const returnExpr = getNodeText(valueNode, this.source);
                    const directParamIdx = params.indexOf(returnExpr);
                    if (directParamIdx >= 0) {
                        if (returnedParamIndex >= 0 && returnedParamIndex !== directParamIdx) {
                            returnedParamIndex = -2;
                        }
                        else if (returnedParamIndex !== -2) {
                            returnedParamIndex = directParamIdx;
                        }
                    }
                    else if (valueNode.type === 'identifier' && tempPropagator.tainted.has(returnExpr)) {
                        const derivedFrom = this.findParameterSource(body, returnExpr, params);
                        if (derivedFrom >= 0) {
                            if (returnedParamIndex >= 0 && returnedParamIndex !== derivedFrom) {
                                returnedParamIndex = -2;
                            }
                            else if (returnedParamIndex !== -2) {
                                returnedParamIndex = derivedFrom;
                            }
                        }
                    }
                }
            }
            if (hasReachableReturn) {
                // #589: an encoder-only helper is recorded only when no other method of
                // this name (an overload, an annotated sanitizer) returns anything else.
                if (allReturnsHtmlEncoder && allReturnsSanitized && !this.methodNotHtmlEncoderOnly.has(methodName) &&
                    (!this.methodReturnsSanitized.has(methodName) || this.methodReturnsHtmlEncoderOnly.has(methodName))) {
                    this.methodReturnsHtmlEncoderOnly.add(methodName);
                }
                else {
                    this.methodNotHtmlEncoderOnly.add(methodName);
                    this.methodReturnsHtmlEncoderOnly.delete(methodName);
                }
                if (allReturnsConstant) {
                    this.methodReturnsConstant.add(methodName);
                }
                if (allReturnsSanitized) {
                    this.methodReturnsSanitized.add(methodName);
                }
                if (hasReachableReturn && SANITIZER_METHODS.has(methodName) && !allReturnsSanitized) {
                    this.localNonSanitizing.add(methodName);
                }
                if (returnedParamIndex >= 0) {
                    this.methodReturnsParameter.set(methodName, returnedParamIndex);
                }
                // Track methods that return safe values even with tainted input
                // Only add if it's not already covered by constant/sanitized returns
                if (allReturnsSafe && !allReturnsConstant && !allReturnsSanitized) {
                    this.methodReturnsSafeValue.add(methodName);
                }
            }
        }
    }
    findParameterSource(body, varName, params) {
        const visited = new Set();
        const queue = [varName];
        while (queue.length > 0) {
            const current = queue.shift();
            if (visited.has(current))
                continue;
            visited.add(current);
            const paramIdx = params.indexOf(current);
            if (paramIdx >= 0) {
                return paramIdx;
            }
            const findAssignment = (n) => {
                if (n.type === 'local_variable_declaration') {
                    const declarator = n.children.find(c => c.type === 'variable_declarator');
                    if (declarator) {
                        const nameNode = declarator.childForFieldName('name');
                        const valueNode = declarator.childForFieldName('value');
                        if (nameNode && valueNode) {
                            const name = getNodeText(nameNode, this.source);
                            if (name === current) {
                                return this.extractSourceVariable(valueNode, params);
                            }
                        }
                    }
                }
                if (n.type === 'assignment_expression') {
                    const left = n.childForFieldName('left');
                    const right = n.childForFieldName('right');
                    if (left && right) {
                        const name = getNodeText(left, this.source);
                        if (name === current) {
                            return this.extractSourceVariable(right, params);
                        }
                    }
                }
                for (const child of n.children) {
                    const result = findAssignment(child);
                    if (result)
                        return result;
                }
                return null;
            };
            const source = findAssignment(body);
            if (source) {
                queue.push(source);
            }
        }
        return -1;
    }
    extractSourceVariable(node, params) {
        if (node.type === 'identifier') {
            return getNodeText(node, this.source);
        }
        if (node.type === 'method_invocation' || node.type === 'object_creation_expression') {
            const argsNode = node.childForFieldName('arguments');
            if (argsNode) {
                for (const arg of argsNode.children) {
                    if (arg.type === 'identifier') {
                        const argName = getNodeText(arg, this.source);
                        if (params.includes(argName)) {
                            return argName;
                        }
                    }
                }
            }
            const obj = node.childForFieldName('object');
            if (obj && obj.type === 'identifier') {
                const objName = getNodeText(obj, this.source);
                if (params.includes(objName)) {
                    return objName;
                }
            }
        }
        if (node.type === 'ternary_expression') {
            const consequence = node.childForFieldName('consequence');
            const alternative = node.childForFieldName('alternative');
            if (consequence) {
                const consVar = this.extractSourceVariable(consequence, params);
                if (consVar && params.includes(consVar))
                    return consVar;
            }
            if (alternative) {
                const altVar = this.extractSourceVariable(alternative, params);
                if (altVar && params.includes(altVar))
                    return altVar;
            }
        }
        if (node.type === 'binary_expression') {
            const left = node.childForFieldName('left');
            const right = node.childForFieldName('right');
            if (left) {
                const leftVar = this.extractSourceVariable(left, params);
                if (leftVar && params.includes(leftVar))
                    return leftVar;
            }
            if (right) {
                const rightVar = this.extractSourceVariable(right, params);
                if (rightVar && params.includes(rightVar))
                    return rightVar;
            }
        }
        return null;
    }
    /** Return the expression node from a `return_statement` (Java, Go, Python, …). */
    returnExpressionValueNode(ret) {
        const byField = ret.childForFieldName('result');
        if (byField)
            return byField;
        const candidates = ret.children.filter((c) => c.type !== 'return' && c.type !== ';' && c.type !== 'comment');
        let valueNode = candidates[0];
        if (valueNode?.type === 'expression_list') {
            valueNode = valueNode.children.find((c) => c.type !== '(' && c.type !== ')' && c.type !== ',');
        }
        return valueNode;
    }
    getMethodParameters(method) {
        const params = [];
        const paramsNode = method.childForFieldName('parameters');
        if (!paramsNode)
            return params;
        for (const child of paramsNode.children) {
            if (child.type === 'formal_parameter' || child.type === 'spread_parameter') {
                const nameNode = child.childForFieldName('name');
                if (nameNode) {
                    params.push(getNodeText(nameNode, this.source));
                }
            }
            else if (child.type === 'parameter_declaration') {
                const nameNode = child.childForFieldName('name');
                if (nameNode) {
                    if (nameNode.type === 'identifier') {
                        params.push(getNodeText(nameNode, this.source));
                    }
                    else {
                        for (const id of nameNode.children) {
                            if (id.type === 'identifier')
                                params.push(getNodeText(id, this.source));
                        }
                    }
                }
            }
        }
        return params;
    }
    isSanitizerCall(node, methodBody) {
        if (node.type === 'method_invocation') {
            const methodName = this.extractJavaCalleeSimpleName(node);
            if (methodName && SANITIZER_METHODS.has(methodName) && !this.localNonSanitizing.has(methodName)) {
                return true;
            }
        }
        if (node.type === 'identifier' && methodBody) {
            const varName = getNodeText(node, this.source);
            if (this.variableIsAssignedFromSanitizer(varName, methodBody)) {
                return true;
            }
        }
        return false;
    }
    /** #589 S4: `return escapeHtml(param)` or `bar = escapeHtml(param); return bar;`. */
    returnExpressionIsHtmlEncoderOnly(valueNode, methodBody, params) {
        if (valueNode.type === 'method_invocation') {
            return this.htmlEncoderCallUsesDeclaredParam(valueNode, params);
        }
        if (valueNode.type === 'identifier') {
            const varName = getNodeText(valueNode, this.source);
            return this.variableIsAssignedFromHtmlEncoderOnParam(varName, methodBody, params);
        }
        return false;
    }
    htmlEncoderCallUsesDeclaredParam(node, params) {
        if (node.type !== 'method_invocation')
            return false;
        const methodName = this.extractJavaCalleeSimpleName(node);
        if (!methodName || !HTML_CONTEXT_ENCODER_METHODS.has(methodName))
            return false;
        const argsNode = node.childForFieldName('arguments');
        if (!argsNode)
            return false;
        const args = argsNode.children.filter((c) => c.type !== '(' && c.type !== ')' && c.type !== ',');
        if (args.length !== 1)
            return false;
        const argText = getNodeText(args[0], this.source);
        return params.includes(argText);
    }
    variableIsAssignedFromHtmlEncoderOnParam(varName, methodBody, params) {
        const findAssignments = (n) => {
            if (n.type === 'local_variable_declaration') {
                const declarator = n.children.find(c => c.type === 'variable_declarator');
                if (declarator) {
                    const nameNode = declarator.childForFieldName('name');
                    const valueNode = declarator.childForFieldName('value');
                    if (nameNode && valueNode) {
                        const name = getNodeText(nameNode, this.source);
                        if (name === varName) {
                            return this.htmlEncoderCallUsesDeclaredParam(valueNode, params);
                        }
                    }
                }
            }
            if (n.type === 'assignment_expression') {
                const leftNode = n.childForFieldName('left');
                const rightNode = n.childForFieldName('right');
                if (leftNode && rightNode) {
                    const name = getNodeText(leftNode, this.source);
                    if (name === varName) {
                        return this.htmlEncoderCallUsesDeclaredParam(rightNode, params);
                    }
                }
            }
            for (const child of n.children) {
                if (findAssignments(child))
                    return true;
            }
            return false;
        };
        return findAssignments(methodBody);
    }
    noteHtmlEncoderHelperAssignment(scopedName, valueNode) {
        if (valueNode.type !== 'method_invocation')
            return false;
        const callee = this.extractJavaCalleeSimpleName(valueNode);
        if (!callee || !this.methodReturnsHtmlEncoderOnly.has(callee))
            return false;
        this.sanitizedVars.add(scopedName);
        this.sanitizedVarUncovered.set(scopedName, HTML_CONTEXT_ENCODER_UNCOVERED_SINKS);
        return true;
    }
    variableIsAssignedFromSanitizer(varName, methodBody) {
        const findAssignments = (n) => {
            if (n.type === 'local_variable_declaration') {
                const declarator = n.children.find(c => c.type === 'variable_declarator');
                if (declarator) {
                    const nameNode = declarator.childForFieldName('name');
                    const valueNode = declarator.childForFieldName('value');
                    if (nameNode && valueNode) {
                        const name = getNodeText(nameNode, this.source);
                        if (name === varName) {
                            return this.isSanitizerCall(valueNode);
                        }
                    }
                }
            }
            if (n.type === 'assignment_expression') {
                const leftNode = n.childForFieldName('left');
                const rightNode = n.childForFieldName('right');
                if (leftNode && rightNode) {
                    const name = getNodeText(leftNode, this.source);
                    if (name === varName) {
                        return this.isSanitizerCall(rightNode);
                    }
                }
            }
            for (const child of n.children) {
                if (findAssignments(child)) {
                    return true;
                }
            }
            return false;
        };
        return findAssignments(methodBody);
    }
    /**
     * Collect all class field names (instance/static variables declared at class level).
     * These are variables declared directly in the class body, not inside methods.
     */
    collectClassFieldsAndMethods(root) {
        // Single iterative DFS that fuses the prior `collectClassFields` +
        // `findAllMethods` walks. Both previously did a full traversal from
        // `tree.rootNode`; walking once populates `this.classFields` AND
        // returns the method-declaration array. cognium-dev #254 T1#2.
        //
        // Iterative to guard against stack overflow on deeply nested AST
        // shapes such as `"a" + "b" + "c" + ...` chains in generated Java
        // sources (cognium-ai#88). Only `class_body` direct children qualify
        // as class fields; nested classes are still walked because their
        // bodies are pushed onto the stack. `method_declaration` /
        // `function_declaration` nodes are collected wherever they appear
        // (top-level, inside class body, or nested).
        const methods = [];
        const stack = [root];
        while (stack.length > 0) {
            const n = stack.pop();
            if (!n)
                continue;
            if (n.type === 'method_declaration' || n.type === 'function_declaration') {
                methods.push(n);
            }
            if (n.type === 'class_body') {
                for (const child of n.children) {
                    if (child.type === 'field_declaration') {
                        for (const declarator of child.children) {
                            if (declarator.type === 'variable_declarator') {
                                const nameNode = declarator.childForFieldName('name');
                                if (nameNode) {
                                    const fieldName = getNodeText(nameNode, this.source);
                                    this.classFields.add(fieldName);
                                }
                            }
                        }
                    }
                    if (child)
                        stack.push(child);
                }
                continue;
            }
            for (const child of n.children) {
                if (child)
                    stack.push(child);
            }
        }
        return methods;
    }
    /**
     * Sprint 9 #55 — seed the symbol table with Python module-level constant
     * assignments. Walks only direct children of the `module` root and adds
     * `IDENT = <primitive literal>` to `symbols` so `if IDENT:` guards inside
     * downstream functions can be folded to dead code.
     *
     * Recognized literal RHS kinds: `true`/`false` (booleans), integer/float
     * literals, string literals. The ExpressionEvaluator already understands
     * each via the same lookup callback; we just need the symbol present.
     */
    /**
     * Sprint 9 #55 — gate `field_declaration` folding to primitive literals.
     *
     * The deep-nesting regression (cognium-ai#88) constructs a Java
     * `static final String hyphenData = "a" + "b" + ... (10k segments)` at the
     * class level. `handleVariableDeclaration` would otherwise dispatch
     * `evaluateExpression` on the deeply nested binary AST and blow the V8
     * stack. The dead-code-by-const-guard pattern (`if (DEBUG)`) only requires
     * `boolean`/`integer`/`string` (single-literal) RHS folding, so restrict
     * to those node types.
     */
    fieldDeclHasPrimitiveLiteralValue(node) {
        const primitive = new Set([
            // Java literal node types
            'true', 'false', 'null_literal',
            'decimal_integer_literal', 'hex_integer_literal',
            'octal_integer_literal', 'binary_integer_literal',
            'decimal_floating_point_literal',
            'hex_floating_point_literal',
            'character_literal', 'string_literal',
            // JS/TS literal node types (defensive, in case other langs reuse it)
            'number', 'string',
        ]);
        for (const child of node.children) {
            if (child.type !== 'variable_declarator')
                continue;
            const value = child.childForFieldName('value');
            if (!value)
                continue;
            if (!primitive.has(value.type))
                return false;
        }
        return true;
    }
    /**
     * Sprint 9 #58.1 — collect the set of class-level `Pattern` field names
     * whose compiled regex is strict-anchored, i.e. provably matches a
     * bounded character set with no wildcard escape. A subsequent
     * `if (!FIELD.matcher(var).matches()) throw ...;` guard then proves
     * `var` is sanitized after the if.
     *
     * Recognized initializer shapes (scanned via source-text regex to avoid
     * threading another AST walk):
     *   `static final Pattern FIELD = Pattern.compile("regex");`
     *
     * Strict-anchored regex criteria:
     *   - starts with `^` and ends with `$`
     *   - after stripping `[...]` character classes, must not contain `.` or
     *     `|` (a `.` could match anything; `|` admits an arbitrary alternative)
     */
    getSafePatternFields() {
        if (this.safePatternFieldsCache !== null)
            return this.safePatternFieldsCache;
        const set = new Set();
        // Match `static final Pattern NAME = Pattern.compile("REGEX")` allowing
        // arbitrary modifier order and optional `public/private/protected`.
        const re = /\b(?:public\s+|private\s+|protected\s+)?(?:static\s+final|final\s+static)\s+(?:java\.util\.regex\.)?Pattern\s+(\w+)\s*=\s*(?:java\.util\.regex\.)?Pattern\s*\.\s*compile\s*\(\s*"((?:[^"\\]|\\.)*)"/g;
        let m;
        while ((m = re.exec(this.source)) !== null) {
            const name = m[1];
            const regex = m[2];
            if (this.isStrictAnchoredRegex(regex))
                set.add(name);
        }
        this.safePatternFieldsCache = set;
        return set;
    }
    isStrictAnchoredRegex(re) {
        if (!re.startsWith('^') || !re.endsWith('$'))
            return false;
        // Strip [..] character classes (and escaped brackets) — wildcards inside
        // a class are fine because they only match the listed characters.
        const stripped = re.replace(/\[(?:[^\]\\]|\\.)*\]/g, '');
        // Forbid bare `.` (any char) and `|` (alternation) outside classes.
        // `\.` (escaped dot) is fine; same for `\|`.
        const cleaned = stripped.replace(/\\./g, '');
        if (cleaned.includes('.'))
            return false;
        if (cleaned.includes('|'))
            return false;
        return true;
    }
    /**
     * Sprint 9 #58.1 — detect the regex-allowlist guard pattern.
     *
     *   if (!SAFE_NAME.matcher(var).matches()) { throw ...; }
     *
     * Returns the guarded variable name if the pattern matches AND
     * `SAFE_NAME` is a recognized strict-anchored Pattern field, otherwise
     * null. Caller drops the variable from `tainted` after the if-block.
     */
    detectRegexAllowlistGuard(condition, consequence) {
        if (!consequence)
            return null;
        let condText = getNodeText(condition, this.source).replace(/\s+/g, '');
        // Strip balanced outer parens (Java's `if_statement` condition is a
        // `parenthesized_expression`, so `(!SAFE.matcher(x).matches())` arrives
        // wrapped). Repeat in case of redundant parens.
        while (condText.startsWith('(') && condText.endsWith(')')) {
            const inner = condText.slice(1, -1);
            let depth = 0;
            let balanced = true;
            for (let i = 0; i < inner.length; i++) {
                if (inner[i] === '(')
                    depth++;
                else if (inner[i] === ')')
                    depth--;
                if (depth < 0) {
                    balanced = false;
                    break;
                }
            }
            if (!balanced || depth !== 0)
                break;
            condText = inner;
        }
        const m = condText.match(/^!(\w+)\.matcher\((\w+)\)\.matches\(\)$/);
        if (!m)
            return null;
        const patternName = m[1];
        const varName = m[2];
        if (!this.getSafePatternFields().has(patternName))
            return null;
        if (!this.consequenceContainsThrow(consequence))
            return null;
        return varName;
    }
    consequenceContainsThrow(node) {
        if (node.type === 'throw_statement')
            return true;
        // For block bodies, look for any throw_statement child.
        const stack = [node];
        while (stack.length > 0) {
            const n = stack.pop();
            if (!n)
                continue;
            if (n.type === 'throw_statement')
                return true;
            // Don't descend into nested control-flow that may not actually throw.
            if (n.type === 'if_statement' || n.type === 'switch_statement')
                continue;
            for (const c of n.children)
                stack.push(c);
        }
        return false;
    }
    seedPythonModuleConstants(root) {
        if (root.type !== 'module')
            return; // Python-only — Java/JS roots differ.
        for (const child of root.children) {
            // Top-level Python statements are wrapped in an `expression_statement`
            // whose first child is the actual expression. Module-level `x = y`
            // produces `expression_statement → assignment`.
            const target = child.type === 'assignment'
                ? child
                : child.type === 'expression_statement' && child.children.length > 0
                    ? child.children[0]
                    : null;
            if (!target || target.type !== 'assignment')
                continue;
            const left = target.childForFieldName('left');
            const right = target.childForFieldName('right');
            if (!left || !right)
                continue;
            if (left.type !== 'identifier')
                continue;
            // Constrain RHS to PRIMITIVE literal nodes only. Evaluating compound
            // expressions (e.g. `"a" + "b" + ...`) via the full evaluator can
            // recurse arbitrarily deep on pathological generated sources — the
            // deep-nesting regression (cognium-ai#88) constructs 10k-segment
            // string concatenations at module level. We don't need that here.
            const allowed = new Set([
                'true', 'false', 'none',
                'integer', 'float',
                'string',
            ]);
            if (!allowed.has(right.type))
                continue;
            const name = getNodeText(left, this.source);
            if (!name)
                continue;
            const value = this.evaluateExpression(right);
            if (!isKnown(value))
                continue;
            this.symbols.set(name, value);
        }
    }
    getMethodName(method) {
        const nameNode = method.childForFieldName('name');
        if (nameNode) {
            return getNodeText(nameNode, this.source);
        }
        return null;
    }
    // ===========================================================================
    // Taint Refinement
    // ===========================================================================
    /** True when `node` is `iter.next()` (possibly under a cast). */
    isIteratorNextExpression(node) {
        const text = getNodeText(node, this.source);
        if (/\.\s*next\s*\(/.test(text))
            return true;
        let current = node;
        if (current.type === 'cast_expression' || current.type === 'parenthesized_expression') {
            current = current.childForFieldName('operand') ?? current.childForFieldName('expression');
        }
        if (!current || current.type !== 'method_invocation')
            return false;
        const nameNode = current.childForFieldName('name');
        return nameNode ? getNodeText(nameNode, this.source) === 'next' : false;
    }
    refineTaintFromConstants() {
        let changed = true;
        let iterations = 0;
        const maxIterations = 10;
        while (changed && iterations < maxIterations) {
            changed = false;
            iterations++;
            const toRemove = [];
            for (const varName of this.tainted) {
                if (this.taintedFromIteratorNext.has(varName)) {
                    continue;
                }
                const symbol = this.symbols.get(varName);
                if (symbol && symbol.type !== 'unknown') {
                    toRemove.push(varName);
                    continue;
                }
                const defNode = this.definitionNodes.get(varName);
                if (defNode) {
                    // Extract method name from scoped variable name for proper taint lookup
                    // e.g., "handleRequest:param" -> currentMethod = "handleRequest"
                    const prevMethod = this.currentMethod;
                    if (varName.includes(':')) {
                        this.currentMethod = varName.substring(0, varName.indexOf(':'));
                    }
                    const isTainted = this.isTaintedExpression(defNode);
                    // Restore previous method context
                    this.currentMethod = prevMethod;
                    if (!isTainted) {
                        toRemove.push(varName);
                    }
                }
            }
            for (const varName of toRemove) {
                this.tainted.delete(varName);
                this.definitionNodes.delete(varName);
                changed = true;
            }
        }
    }
    // ===========================================================================
    // AST Visitor
    // ===========================================================================
    visit(node) {
        // Iterative pre-order DFS with explicit stack — guards against stack
        // overflow on pathological ASTs (e.g. 4500+ segment string concatenation
        // chains in generated Java sources, cognium-ai#88).
        //
        // The structured handlers (method/if/switch/loop/synchronized) keep
        // managing their own descent because their semantics depend on scope
        // and control-flow ordering. For unhandled node types we push children
        // onto our own stack instead of recursing.
        const stack = [node];
        while (stack.length > 0) {
            const current = stack.pop();
            if (this.visitOne(current))
                continue; // handler took care of descent
            for (let i = current.children.length - 1; i >= 0; i--) {
                stack.push(current.children[i]);
            }
        }
    }
    /**
     * Visit a single node. Returns true if the handler already descended into
     * children (and the caller should NOT push them), false to fall through to
     * the default pre-order descent.
     */
    visitOne(node) {
        const line = getNodeLine(node);
        if (this.unreachableLines.has(line)) {
            return true; // skip subtree
        }
        if (this.blockScopeStack.length > 0) {
            this.lineBlockScopes.set(line, this.blockScopeStack[this.blockScopeStack.length - 1]);
        }
        // Track which condition this line is under for correlated predicate analysis
        if (this.conditionStack.length > 0 && !this.lineConditions.has(line)) {
            // Use the innermost (most recent) condition
            this.lineConditions.set(line, this.conditionStack[this.conditionStack.length - 1]);
        }
        switch (node.type) {
            case 'method_declaration':
            case 'function_declaration':
            case 'constructor_declaration':
                this.handleMethodDeclaration(node);
                return true; // Don't visit children directly, handleMethodDeclaration does it
            case 'local_variable_declaration':
                this.handleVariableDeclaration(node);
                return false;
            case 'field_declaration':
                // Sprint 9 #55 — fold class-level `static final` constants into the
                // symbols table so `if (DEBUG) { ... }` style guards can be evaluated
                // and the unreachable branch marked as dead code. Structurally
                // identical to `local_variable_declaration` (both have
                // `variable_declarator` children with `name`/`value`), so the same
                // handler applies.
                //
                // Constrain to primitive-literal initializers only. Java
                // `public static final String hyphenData = "a" + "b" + ...` at the
                // class level can be arbitrarily deep (cognium-ai#88), and the
                // evaluator's binary recursion blows the stack at ~5k segments. The
                // dead-code-by-const-guard pattern (`if (DEBUG)`) only needs
                // booleans/numbers/single strings folded; nothing else.
                if (this.fieldDeclHasPrimitiveLiteralValue(node)) {
                    this.handleVariableDeclaration(node);
                }
                return false;
            case 'assignment_expression':
                this.handleAssignment(node);
                return false;
            case 'short_var_declaration':
            case 'assignment_statement':
                this.handleGoAssignment(node);
                return false;
            case 'var_declaration':
                this.handleGoVarDeclaration(node);
                return false;
            case 'update_expression':
                this.handleUpdateExpression(node);
                return false;
            case 'if_statement':
                this.handleIfStatement(node);
                return true;
            case 'block': {
                if (this.skipMethodBodyBlockScope) {
                    this.skipMethodBodyBlockScope = false;
                }
                for (const child of node.children) {
                    this.visit(child);
                }
                return true;
            }
            case 'switch_expression':
            case 'switch_statement':
                this.handleSwitch(node);
                return true;
            case 'ternary_expression':
                this.handleTernary(node);
                return false;
            case 'expression_statement':
                this.handleExpressionStatement(node);
                return false;
            case 'for_statement':
            case 'enhanced_for_statement':
            case 'while_statement':
            case 'do_statement':
                this.handleLoopStatement(node);
                return true;
            case 'synchronized_statement':
                this.handleSynchronizedStatement(node);
                return true;
            case 'try_statement':
            case 'try_with_resources_statement':
                this.handleTryStatement(node);
                return true;
            default:
                return false;
        }
    }
    /**
     * Handle method declarations - scope local variables to this method.
     * This prevents local variables from one method bleeding into another.
     */
    handleMethodDeclaration(node) {
        const nameNode = node.childForFieldName('name');
        const methodName = nameNode ? getNodeText(nameNode, this.source) : null;
        // Save the previous method context
        const prevMethod = this.currentMethod;
        const prevInConstructor = this.inConstructor;
        const prevClassName = this.currentClassName;
        this.currentMethod = methodName;
        // Detect if this is a constructor
        this.inConstructor = node.type === 'constructor_declaration';
        this.constructorParamPositions.clear();
        // For constructors, find the parent class name
        if (this.inConstructor) {
            let parent = node.parent;
            while (parent) {
                if (parent.type === 'class_declaration' || parent.type === 'class_body') {
                    if (parent.type === 'class_declaration') {
                        const classNameNode = parent.childForFieldName('name');
                        if (classNameNode) {
                            this.currentClassName = getNodeText(classNameNode, this.source);
                        }
                        break;
                    }
                    else {
                        // class_body - look at parent for class_declaration
                        parent = parent.parent;
                    }
                }
                else {
                    parent = parent.parent;
                }
            }
        }
        // Mark inter-procedural tainted parameters and track positions for constructors
        const parameters = node.childForFieldName('parameters');
        if (parameters) {
            let paramPosition = 0;
            for (const param of parameters.children) {
                if (param.type === 'formal_parameter' || param.type === 'spread_parameter') {
                    const paramNameNode = param.childForFieldName('name');
                    if (paramNameNode) {
                        const paramName = getNodeText(paramNameNode, this.source);
                        // Track constructor parameter positions
                        if (this.inConstructor) {
                            this.constructorParamPositions.set(paramName, paramPosition);
                        }
                        // Check if this parameter should be marked as tainted
                        if (methodName) {
                            for (const tp of this.taintedParametersList) {
                                if (tp.methodName === methodName && tp.paramName === paramName) {
                                    const scopedName = this.getScopedName(paramName);
                                    this.tainted.add(scopedName);
                                    this.tainted.add(paramName); // Also add unscoped for flexibility
                                }
                            }
                            // #814 S2: callee formals that received tainted actuals at a same-file
                            // call site (fixpoint overlay; arity-resolved; same-name+arity overload
                            // conflicts skip seeding).
                            const overlay = this.javaCalleeParameterOverlay?.get(methodName);
                            if (overlay?.has(paramName)) {
                                const scopedName = this.getScopedName(paramName);
                                this.tainted.add(scopedName);
                                this.tainted.add(paramName);
                            }
                        }
                        paramPosition++;
                    }
                }
            }
        }
        // Visit the method body (do not treat the outer `{ ... }` as a nested block scope)
        const body = node.childForFieldName('body');
        if (body) {
            this.skipMethodBodyBlockScope = true;
            this.visit(body);
            this.skipMethodBodyBlockScope = false;
        }
        // Restore the previous method context
        this.currentMethod = prevMethod;
        this.inConstructor = prevInConstructor;
        this.currentClassName = prevClassName;
    }
    /**
     * Get the scoped name for a variable (includes method name if in a method).
     * This ensures local variables from different methods don't conflict.
     */
    getScopedName(varName) {
        // If the variable already has scope indicators (contains . or :), use as-is
        if (varName.includes('.') || varName.includes(':')) {
            return varName;
        }
        const blockId = this.blockScopeStack.length > 0
            ? this.blockScopeStack[this.blockScopeStack.length - 1]
            : undefined;
        if (this.currentMethod) {
            return blockId !== undefined
                ? `${this.currentMethod}:b${blockId}:${varName}`
                : `${this.currentMethod}:${varName}`;
        }
        return blockId !== undefined ? `b${blockId}:${varName}` : varName;
    }
    /** Innermost block → method → unscoped, for reads that may bind to an outer declaration. */
    getScopedNameCandidates(varName) {
        if (varName.includes('.') || varName.includes(':')) {
            return [varName];
        }
        const out = [];
        for (let i = this.blockScopeStack.length - 1; i >= 0; i--) {
            const blockId = this.blockScopeStack[i];
            if (this.currentMethod) {
                out.push(`${this.currentMethod}:b${blockId}:${varName}`);
            }
            else {
                out.push(`b${blockId}:${varName}`);
            }
        }
        if (this.currentMethod) {
            out.push(`${this.currentMethod}:${varName}`);
        }
        out.push(varName);
        return out;
    }
    /**
     * Look up a variable value, checking both scoped and unscoped names.
     * This handles cases where we need to find a variable that might be
     * either local (scoped) or global (unscoped, like class fields).
     */
    lookupSymbol(varName) {
        if (!varName.includes('.') && !varName.includes(':')) {
            for (const scopedName of this.getScopedNameCandidates(varName)) {
                const scopedValue = this.symbols.get(scopedName);
                if (scopedValue) {
                    return scopedValue;
                }
            }
        }
        // Fall back to unscoped name (class fields, etc.)
        return this.symbols.get(varName);
    }
    handleLoopStatement(node) {
        // For loops: mark the loop variable as unknown since it changes during iteration
        // This prevents false dead code detection for conditions depending on loop variables
        const loopVarNames = new Set();
        if (node.type === 'for_statement') {
            // Find the init part and extract variable names
            const initNode = node.childForFieldName('init');
            if (initNode) {
                this.collectLoopVariableNames(initNode, loopVarNames);
            }
            // Also check update expression for variables that are modified
            const updateNode = node.childForFieldName('update');
            if (updateNode) {
                this.collectLoopVariableNames(updateNode, loopVarNames);
            }
        }
        else if (node.type === 'enhanced_for_statement') {
            // Enhanced for: for (Type item : collection)
            const nameNode = node.childForFieldName('name');
            if (nameNode) {
                const varName = getNodeText(nameNode, this.source);
                loopVarNames.add(varName);
                // Sprint 8 #84: propagate taint from iterated collection to the loop variable.
                // If the collection is tainted (whole-collection taint), or contains tainted
                // elements/keys, mark the loop variable as tainted so downstream uses at
                // sinks fire as expected.
                const collectionNode = node.childForFieldName('value');
                if (collectionNode) {
                    const collectionName = getNodeText(collectionNode, this.source);
                    const scopedCollection = this.currentMethod
                        ? `${this.currentMethod}:${collectionName}`
                        : collectionName;
                    let elementIsTainted = this.tainted.has(collectionName) || this.tainted.has(scopedCollection);
                    if (!elementIsTainted) {
                        const taintedIndices = this.taintedArrayElements.get(collectionName);
                        if (taintedIndices && taintedIndices.size > 0)
                            elementIsTainted = true;
                    }
                    if (!elementIsTainted) {
                        const taintedKeys = this.taintedCollections.get(collectionName);
                        if (taintedKeys && taintedKeys.size > 0)
                            elementIsTainted = true;
                    }
                    if (elementIsTainted) {
                        const scopedVar = this.currentMethod ? `${this.currentMethod}:${varName}` : varName;
                        this.tainted.add(varName);
                        this.tainted.add(scopedVar);
                    }
                }
            }
        }
        // Mark all loop variables as unknown BEFORE visiting children
        // Also add to loopVariables set so they're not overwritten in handleVariableDeclaration
        for (const varName of loopVarNames) {
            this.symbols.set(varName, createUnknown(getNodeLine(node)));
            this.loopVariables.add(varName);
        }
        // Track iterator assignments in for-loop init (e.g., for(Iterator iter = list.iterator(); ...))
        if (node.type === 'for_statement') {
            const initNode = node.childForFieldName('init');
            if (initNode) {
                this.trackIteratorsInNode(initNode);
            }
        }
        // #476: shadowing loop locals (`String str` per while) — scope the body block only.
        if (node.type === 'while_statement' || node.type === 'do_statement') {
            const body = node.childForFieldName('body');
            for (const child of node.children) {
                if (child !== body)
                    this.visit(child);
            }
            if (body?.type === 'block') {
                this.blockScopeStack.push(getNodeLine(body));
                this.visit(body);
                this.blockScopeStack.pop();
            }
            else if (body) {
                this.visit(body);
            }
        }
        else {
            for (const child of node.children) {
                this.visit(child);
            }
        }
        // After visiting children, ensure loop variables stay unknown (they may have been overwritten)
        for (const varName of loopVarNames) {
            this.symbols.set(varName, createUnknown(getNodeLine(node)));
        }
    }
    collectLoopVariableNames(node, names) {
        // Find all variable names that are defined/modified in this node
        if (node.type === 'local_variable_declaration') {
            for (const child of node.children) {
                if (child.type === 'variable_declarator') {
                    const nameNode = child.childForFieldName('name');
                    if (nameNode) {
                        names.add(getNodeText(nameNode, this.source));
                    }
                }
            }
        }
        else if (node.type === 'assignment_expression' || node.type === 'update_expression') {
            // Find the variable being assigned/updated
            const leftNode = node.childForFieldName('left') || node.childForFieldName('operand');
            if (leftNode && leftNode.type === 'identifier') {
                names.add(getNodeText(leftNode, this.source));
            }
        }
        // Recurse into children
        for (const child of node.children) {
            if (child)
                this.collectLoopVariableNames(child, names);
        }
    }
    /**
     * cognium-dev#753 — try/catch must not let a catch-arm literal assignment
     * erase taint established on the normal-completion path through the try body
     * (`try { label = format(picked); } catch (…) { label = ""; }` then
     * `exec(tool + label)`).
     */
    handleTryStatement(node) {
        const body = node.childForFieldName('body');
        const catches = node.children.filter((c) => c.type === 'catch_clause');
        const finallyClause = node.children.find((c) => c.type === 'finally_clause');
        const taintedBefore = new Set(this.tainted);
        const symbolsBefore = new Map(this.symbols);
        if (body)
            this.visit(body);
        const taintedAfterTry = new Set(this.tainted);
        const symbolsAfterTry = new Map(this.symbols);
        this.tainted = new Set(taintedBefore);
        this.symbols = new Map(symbolsBefore);
        for (const c of catches)
            this.visit(c);
        const taintedAfterCatch = new Set(this.tainted);
        const symbolsAfterCatch = new Map(this.symbols);
        this.tainted = new Set([...taintedBefore, ...taintedAfterTry, ...taintedAfterCatch]);
        this.symbols = new Map(symbolsBefore);
        const keys = new Set([...symbolsAfterTry.keys(), ...symbolsAfterCatch.keys()]);
        for (const key of keys) {
            const merged = this.mergeTryCatchSymbol(symbolsAfterTry.get(key), symbolsAfterCatch.get(key));
            if (merged)
                this.symbols.set(key, merged);
        }
        if (finallyClause)
            this.visit(finallyClause);
    }
    /** Prefer unknown / non-literal over a definite literal when paths disagree. */
    mergeTryCatchSymbol(tryVal, catchVal) {
        if (!tryVal && !catchVal)
            return undefined;
        if (!tryVal)
            return catchVal;
        if (!catchVal)
            return tryVal;
        if (!isKnown(tryVal) || tryVal.type === 'unknown')
            return tryVal;
        if (!isKnown(catchVal) || catchVal.type === 'unknown')
            return catchVal;
        if (tryVal.type !== catchVal.type) {
            return createUnknown(Math.max(tryVal.sourceLine ?? 0, catchVal.sourceLine ?? 0));
        }
        if (tryVal.type === 'string' && catchVal.type === 'string' && tryVal.value !== catchVal.value) {
            return createUnknown(Math.max(tryVal.sourceLine ?? 0, catchVal.sourceLine ?? 0));
        }
        return tryVal;
    }
    /**
     * Handle synchronized statements.
     * Operations inside synchronized blocks are atomic, so field strong updates are safe.
     */
    handleSynchronizedStatement(node) {
        const wasInSyncBlock = this.inSynchronizedBlock;
        this.inSynchronizedBlock = true;
        // Visit all children and track their lines as synchronized
        for (const child of node.children) {
            this.collectSynchronizedLines(child);
            this.visit(child);
        }
        this.inSynchronizedBlock = wasInSyncBlock;
    }
    /**
     * Recursively collect line numbers that are inside a synchronized block.
     */
    collectSynchronizedLines(node) {
        const line = getNodeLine(node);
        if (line > 0) {
            this.synchronizedLines.add(line);
        }
        for (const child of node.children) {
            if (child) {
                this.collectSynchronizedLines(child);
            }
        }
    }
    markLoopVariables(node) {
        // Find all variable declarations or assignments and mark them as unknown
        if (node.type === 'local_variable_declaration') {
            for (const child of node.children) {
                if (child.type === 'variable_declarator') {
                    const nameNode = child.childForFieldName('name');
                    if (nameNode) {
                        const varName = getNodeText(nameNode, this.source);
                        this.symbols.set(varName, createUnknown(getNodeLine(node)));
                    }
                }
            }
        }
        else if (node.type === 'assignment_expression' || node.type === 'update_expression') {
            // Find the variable being assigned/updated
            const leftNode = node.childForFieldName('left') || node.childForFieldName('operand');
            if (leftNode) {
                const varName = getNodeText(leftNode, this.source);
                this.symbols.set(varName, createUnknown(getNodeLine(node)));
            }
        }
        // Recurse into children
        for (const child of node.children) {
            this.markLoopVariables(child);
        }
    }
    // ===========================================================================
    // Variable Tracking
    // ===========================================================================
    handleVariableDeclaration(node) {
        for (const child of node.children) {
            if (child.type === 'variable_declarator') {
                const nameNode = child.childForFieldName('name');
                const valueNode = child.childForFieldName('value');
                if (nameNode) {
                    const varName = getNodeText(nameNode, this.source);
                    const scopedName = this.getScopedName(varName);
                    const line = getNodeLine(node);
                    // Skip loop variables - they should stay unknown
                    if (this.loopVariables.has(varName) || this.loopVariables.has(scopedName)) {
                        continue;
                    }
                    if (valueNode) {
                        // Track iterator assignments: iter = collection.iterator()
                        this.trackIteratorAssignment(scopedName, valueNode);
                        const isTainted = this.isTaintedExpression(valueNode);
                        if (isTainted) {
                            this.tainted.add(scopedName);
                            this.sanitizedVars.delete(scopedName); // No longer sanitized if receiving tainted value
                            this.sanitizedVarUncovered.delete(scopedName);
                            this.definitionNodes.set(scopedName, valueNode);
                            if (this.isIteratorNextExpression(valueNode)) {
                                this.taintedFromIteratorNext.add(scopedName);
                                this.taintedFromIteratorNext.add(varName);
                            }
                            this.symbols.set(scopedName, createUnknown(line));
                        }
                        else {
                            if (this.inConditionalBranch) {
                                this.symbols.set(scopedName, createUnknown(line));
                                continue;
                            }
                            this.tainted.delete(scopedName);
                            this.definitionNodes.delete(scopedName);
                            const value = this.evaluateExpression(valueNode);
                            this.symbols.set(scopedName, value);
                            // Track if this variable was explicitly assigned from a sanitizer call.
                            // A constant / non-sanitizer overwrite must clear any prior encoder
                            // scope (#589 review: `data = escapeHtml(x); data = "safe"`).
                            if (this.isSanitizerMethodCall(valueNode)) {
                                this.sanitizedVars.add(scopedName);
                                this.recordSanitizerScope(scopedName, valueNode);
                            }
                            else if (this.noteHtmlEncoderHelperAssignment(scopedName, valueNode)) {
                                /* encoder-only helper return: uncovered trust_boundary */
                            }
                            else {
                                this.sanitizedVars.delete(scopedName);
                                this.sanitizedVarUncovered.delete(scopedName);
                            }
                            // Check if this is an anti-sanitizer call that reintroduces taint
                            // e.g., URLDecoder.decode(sanitizedVar) produces tainted output
                            if (this.antiSanitizerReintroducesTaint(valueNode)) {
                                this.tainted.add(scopedName);
                                this.sanitizedVars.delete(scopedName);
                                this.sanitizedVarUncovered.delete(scopedName);
                            }
                        }
                    }
                    else {
                        this.symbols.set(scopedName, createUnknown(line));
                    }
                }
            }
        }
    }
    /**
     * Go `:=` / `=` (cognium-dev#751).
     *
     * Const-prop does not model Go request sources, so a right-hand side it does
     * not see as tainted is usually just *unknown* (`r.URL.Query().Get("f")`,
     * `"SELECT " + f`, `r.FormValue("x")`). Recording such a variable as a clean
     * symbol makes the const-prop veto drop real flows downstream, so only a
     * right-hand side that is provably clean — a constant, or a call to a local
     * helper that always returns a constant — clears the variable. Anything else stops being tracked here, which is what Go
     * assignments got before this handler existed: the DFG decides.
     */
    /** `var x = expr` / `var x T = expr` — same clean/taint rules as `:=` (#783). */
    handleGoVarDeclaration(node) {
        for (let i = 0; i < node.childCount; i++) {
            const spec = node.child(i);
            if (!spec || spec.type !== 'var_spec')
                continue;
            const nameNode = spec.childForFieldName('name');
            let valueNode = spec.childForFieldName('value');
            if (!nameNode || !valueNode)
                continue;
            const names = [];
            if (nameNode.type === 'identifier') {
                names.push(getNodeText(nameNode, this.source));
            }
            else if (nameNode.type === 'identifier_list') {
                for (const c of nameNode.children) {
                    if (c.type === 'identifier')
                        names.push(getNodeText(c, this.source));
                }
            }
            if (valueNode.type === 'expression_list') {
                valueNode =
                    valueNode.children.find((c) => c.type !== ',' && c.type !== 'comment') ?? valueNode;
            }
            if (names.length === 0)
                continue;
            const line = getNodeLine(node);
            for (const varName of names) {
                if (varName === '_')
                    continue;
                const scopedName = this.getScopedName(varName);
                this.goScopedNames.add(scopedName);
                if (this.isTaintedExpression(valueNode)) {
                    this.goUnknownVars.add(scopedName);
                    this.tainted.add(scopedName);
                    this.sanitizedVars.delete(scopedName);
                    this.sanitizedVarUncovered.delete(scopedName);
                    this.definitionNodes.set(scopedName, valueNode);
                    this.symbols.set(scopedName, createUnknown(line));
                    continue;
                }
                if (!this.isGoKnownCleanRhs(valueNode) || this.goUnknownVars.has(scopedName)) {
                    this.goUnknownVars.add(scopedName);
                    this.symbols.delete(scopedName);
                    this.sanitizedVars.delete(scopedName);
                    this.sanitizedVarUncovered.delete(scopedName);
                    if (!this.inConditionalBranch) {
                        this.tainted.delete(scopedName);
                        this.definitionNodes.delete(scopedName);
                    }
                    continue;
                }
                if (this.inConditionalBranch) {
                    this.goUnknownVars.add(scopedName);
                    this.symbols.delete(scopedName);
                    continue;
                }
                this.tainted.delete(scopedName);
                this.definitionNodes.delete(scopedName);
                this.symbols.set(scopedName, this.evaluateExpression(valueNode));
                this.sanitizedVars.delete(scopedName);
                this.sanitizedVarUncovered.delete(scopedName);
            }
        }
    }
    handleGoAssignment(node) {
        const left = node.childForFieldName('left');
        const right = node.childForFieldName('right');
        if (!left || !right)
            return;
        const names = [];
        if (left.type === 'identifier') {
            names.push(getNodeText(left, this.source));
        }
        else if (left.type === 'expression_list') {
            for (const c of left.children) {
                if (c.type === 'identifier')
                    names.push(getNodeText(c, this.source));
            }
        }
        if (names.length === 0)
            return;
        // The Go grammar wraps every right-hand side in an `expression_list`, so
        // pair each name with its own expression (`a, b := x, y`); one expression
        // for several names (`v, err := f()`) applies to all of them.
        const rhs = right.type === 'expression_list'
            ? right.children.filter((c) => c.type !== ',' && c.type !== 'comment')
            : [right];
        const line = getNodeLine(node);
        for (let i = 0; i < names.length; i++) {
            const varName = names[i];
            if (varName === '_')
                continue;
            const value = rhs.length === names.length ? rhs[i] : rhs.length === 1 ? rhs[0] : undefined;
            const scopedName = this.getScopedName(varName);
            this.goScopedNames.add(scopedName);
            if (value && this.isTaintedExpression(value)) {
                this.goUnknownVars.add(scopedName);
                this.tainted.add(scopedName);
                this.sanitizedVars.delete(scopedName);
                this.sanitizedVarUncovered.delete(scopedName);
                this.definitionNodes.set(scopedName, value);
                this.symbols.set(scopedName, createUnknown(line));
                continue;
            }
            if (!value || !this.isGoKnownCleanRhs(value) || this.goUnknownVars.has(scopedName)) {
                // Unknown value: forget what we knew, and do not trust a later clean
                // assignment either, since const-prop's symbols are not flow-sensitive
                // and a sink between the two would be vetoed. In a conditional branch
                // the other path may still carry the old value, so keep any taint.
                this.goUnknownVars.add(scopedName);
                this.symbols.delete(scopedName);
                this.sanitizedVars.delete(scopedName);
                this.sanitizedVarUncovered.delete(scopedName);
                if (!this.inConditionalBranch) {
                    this.tainted.delete(scopedName);
                    this.definitionNodes.delete(scopedName);
                }
                continue;
            }
            // Provably clean, but only on this path: a branch must not clear taint
            // or make an untracked variable look clean at the join.
            if (this.inConditionalBranch) {
                this.goUnknownVars.add(scopedName);
                this.symbols.delete(scopedName);
                continue;
            }
            this.tainted.delete(scopedName);
            this.definitionNodes.delete(scopedName);
            this.symbols.set(scopedName, this.evaluateExpression(value));
            this.sanitizedVars.delete(scopedName);
            this.sanitizedVarUncovered.delete(scopedName);
        }
    }
    /**
     * A Go right-hand side whose value is clean regardless of its inputs: a
     * compile-time constant, or a call to a local helper whose every reachable
     * return is a constant (#751). Sanitizer-style calls are deliberately not
     * included: clearing here vetoes every sink type, and Go sanitizers are
     * sink-specific (`strconv.Atoi` bounds nothing for a `make` size, #349).
     */
    isGoKnownCleanRhs(right) {
        if (isKnown(this.evaluateExpression(right)))
            return true;
        if (right.type !== 'call_expression')
            return false;
        const callee = this.extractCallName(right);
        return callee !== null && this.methodReturnsConstant.has(callee);
    }
    handleAssignment(node) {
        const left = node.childForFieldName('left');
        const right = node.childForFieldName('right');
        if (!left || !right)
            return;
        // Handle chained assignments like o1 = o2 = o3 = value
        // Process the right side first if it's also an assignment
        if (right.type === 'assignment_expression') {
            this.handleAssignment(right);
        }
        // Check if this is an array element assignment: array[index] = value
        if (left.type === 'array_access' || left.type === 'subscript_expression') {
            this.handleArrayElementAssignment(left, right, node);
            return;
        }
        const varName = getNodeText(left, this.source);
        // Only scope simple variable names, not field access like this.field
        const scopedName = varName.includes('.') ? varName : this.getScopedName(varName);
        const line = getNodeLine(node);
        // Track iterator assignments: iter = collection.iterator()
        this.trackIteratorAssignment(scopedName, right);
        if (this.isTaintedExpression(right)) {
            this.tainted.add(scopedName);
            this.sanitizedVars.delete(scopedName); // No longer sanitized if receiving tainted value
            this.sanitizedVarUncovered.delete(scopedName);
            this.definitionNodes.set(scopedName, right);
            if (this.isIteratorNextExpression(right)) {
                this.taintedFromIteratorNext.add(scopedName);
                if (!varName.includes('.')) {
                    this.taintedFromIteratorNext.add(varName);
                }
            }
            this.symbols.set(scopedName, createUnknown(line));
            // Track constructor field assignments: this.field = taintedParam
            if (this.inConstructor && varName.startsWith('this.')) {
                const fieldName = varName.substring(5); // Remove 'this.' prefix
                const rightText = getNodeText(right, this.source);
                // Check if right side is a constructor parameter
                if (this.constructorParamPositions.has(rightText)) {
                    const paramPosition = this.constructorParamPositions.get(rightText);
                    const taintType = this.getTaintTypeForVariable(rightText);
                    this.instanceFieldTaint.set(fieldName, {
                        fieldName,
                        className: this.currentClassName || 'Unknown',
                        sourceParam: rightText,
                        paramPosition,
                        taintType: taintType || 'interprocedural_param',
                        assignmentLine: line,
                    });
                }
            }
        }
        else {
            if (this.inConditionalBranch) {
                this.symbols.set(scopedName, createUnknown(line));
                return;
            }
            // Check if this is a class field assignment outside synchronized block
            // Class fields are shared across threads, so strong updates are unsafe
            // unless we're in a synchronized block
            const baseVarName = varName.includes('.') ? varName.split('.').pop() : varName;
            const isClassField = this.classFields.has(baseVarName);
            if (isClassField && !this.inSynchronizedBlock) {
                // Don't remove taint from class fields outside synchronized blocks
                // Another thread could have set the field to a tainted value
                // Mark as unknown since we can't guarantee the value
                this.symbols.set(scopedName, createUnknown(line));
                // Keep the variable tainted if it was previously tainted
                // (don't call this.tainted.delete)
            }
            else {
                this.tainted.delete(scopedName);
                this.definitionNodes.delete(scopedName);
                const value = this.evaluateExpression(right);
                this.symbols.set(scopedName, value);
                // Track if this variable was explicitly assigned from a sanitizer call.
                // Constant / non-sanitizer overwrite clears prior encoder scope (#589).
                if (this.isSanitizerMethodCall(right)) {
                    this.sanitizedVars.add(scopedName);
                    this.recordSanitizerScope(scopedName, right);
                }
                else if (this.noteHtmlEncoderHelperAssignment(scopedName, right)) {
                    /* encoder-only helper return */
                }
                else {
                    this.sanitizedVars.delete(scopedName);
                    this.sanitizedVarUncovered.delete(scopedName);
                }
            }
            // Check if this is an anti-sanitizer call that reintroduces taint
            // e.g., URLDecoder.decode(sanitizedVar) produces tainted output
            if (this.antiSanitizerReintroducesTaint(right)) {
                this.tainted.add(scopedName);
                this.sanitizedVars.delete(scopedName);
                this.sanitizedVarUncovered.delete(scopedName);
            }
        }
    }
    handleArrayElementAssignment(left, right, _node) {
        const chain = this.parseArrayAccessChain(left);
        if (!chain)
            return;
        const { arrayName, indexKey } = this.arrayElementStorageKey(chain);
        const isTainted = this.isTaintedExpression(right);
        this.setArrayElementTaint(arrayName, indexKey, isTainted);
        this.propagateJavaRowArrayInitializerElementTaint(chain, right);
    }
    /**
     * cognium-dev#476 / SecuriBench Arrays10 — `matrix[0] = new String[] { tainted, "ok" }`
     * stores taint in row cells (`matrix@0` index `0`), not only on the row slot.
     */
    propagateJavaRowArrayInitializerElementTaint(rowChain, right) {
        if (rowChain.indices.length !== 1 || rowChain.indices[0] === '*')
            return;
        const initializer = this.findJavaArrayLiteralInitializer(right);
        if (!initializer)
            return;
        const rowArrayName = `${rowChain.base}@${rowChain.indices[0]}`;
        let position = 0;
        for (const child of initializer.children) {
            if (child.type === ',' || child.type === '{' || child.type === '}')
                continue;
            if (this.isTaintedExpression(child)) {
                this.setArrayElementTaint(rowArrayName, String(position), true);
            }
            position++;
        }
    }
    findJavaArrayLiteralInitializer(node) {
        if (node.type === 'array_initializer')
            return node;
        if (node.type === 'array_creation_expression') {
            for (const child of node.children) {
                if (child.type === 'array_initializer')
                    return child;
            }
        }
        return null;
    }
    /** cognium-dev#476: `grid[0][0]` and deeper element paths. */
    parseArrayAccessChain(node) {
        if (node.type !== 'array_access' && node.type !== 'subscript_expression') {
            return null;
        }
        const indexNode = node.childForFieldName('index') || node.child(2);
        let indexKey = '*';
        if (indexNode) {
            const indexValue = this.evaluateExpression(indexNode);
            if (isKnown(indexValue) && (indexValue.type === 'int' || indexValue.type === 'string')) {
                indexKey = String(indexValue.value);
            }
        }
        const arrayNode = node.childForFieldName('array') || node.child(0);
        if (!arrayNode)
            return null;
        if (arrayNode.type === 'identifier') {
            return { base: getNodeText(arrayNode, this.source), indices: [indexKey] };
        }
        if (arrayNode.type === 'array_access' || arrayNode.type === 'subscript_expression') {
            const inner = this.parseArrayAccessChain(arrayNode);
            if (!inner)
                return null;
            return { base: inner.base, indices: [...inner.indices, indexKey] };
        }
        return null;
    }
    arrayElementStorageKey(chain) {
        return javaArrayElementStorageKey(chain.base, chain.indices);
    }
    setArrayElementTaint(arrayName, indexKey, isTainted) {
        if (isTainted) {
            if (!this.taintedArrayElements.has(arrayName)) {
                this.taintedArrayElements.set(arrayName, new Set());
            }
            this.taintedArrayElements.get(arrayName).add(indexKey);
        }
        else {
            const taintedIndices = this.taintedArrayElements.get(arrayName);
            if (taintedIndices) {
                taintedIndices.delete(indexKey);
            }
        }
    }
    isArrayElementAccessTainted(chain) {
        if (this.tainted.has(chain.base)) {
            return true;
        }
        const { arrayName, indexKey } = this.arrayElementStorageKey(chain);
        const taintedIndices = this.taintedArrayElements.get(arrayName);
        if (!taintedIndices) {
            return false;
        }
        if (taintedIndices.has('*')) {
            return true;
        }
        if (indexKey === '*') {
            return taintedIndices.size > 0;
        }
        return taintedIndices.has(indexKey);
    }
    handleUpdateExpression(node) {
        // Handle x++, ++x, x--, --x
        // The operand is a positional child (identifier), not a named field
        const operand = node.children.find(c => c.type === 'identifier');
        if (!operand) {
            return;
        }
        const varName = getNodeText(operand, this.source);
        const scopedName = this.getScopedName(varName);
        const line = getNodeLine(node);
        // Skip loop variables
        if (this.loopVariables.has(varName) || this.loopVariables.has(scopedName)) {
            return;
        }
        const currentValue = this.symbols.get(scopedName);
        if (!currentValue || !isKnown(currentValue) || currentValue.type !== 'int') {
            // If not a known integer, mark as unknown
            this.symbols.set(scopedName, createUnknown(line));
            return;
        }
        // Determine operator (++ or --)
        const operatorNode = node.children.find(c => c.type === '++' || c.type === '--');
        if (!operatorNode) {
            this.symbols.set(scopedName, createUnknown(line));
            return;
        }
        const op = operatorNode.type;
        const currentInt = currentValue.value;
        const newValue = op === '++' ? currentInt + 1 : currentInt - 1;
        this.symbols.set(scopedName, {
            value: newValue,
            type: 'int',
            sourceLine: line,
        });
    }
    // ===========================================================================
    // Control Flow Analysis (Dead Code Detection)
    // ===========================================================================
    handleIfStatement(node) {
        const condition = node.childForFieldName('condition');
        const consequence = node.childForFieldName('consequence');
        const alternative = node.childForFieldName('alternative');
        if (!condition) {
            for (const child of node.children) {
                this.visit(child);
            }
            return;
        }
        let condValue = this.evaluateExpression(condition);
        if (!(isKnown(condValue) && condValue.type === 'bool')) {
            const literal = this.literalCondition(condition);
            if (literal !== null) {
                condValue = { type: 'bool', value: literal, sourceLine: getNodeLine(condition) };
            }
        }
        if (isKnown(condValue) && condValue.type === 'bool') {
            if (condValue.value === true) {
                if (alternative) {
                    this.markUnreachable(alternative);
                }
                if (consequence) {
                    this.visit(consequence);
                }
            }
            else {
                if (consequence) {
                    this.markUnreachable(consequence);
                }
                if (alternative) {
                    this.visit(alternative);
                }
            }
        }
        else {
            const taintedBefore = new Set(this.tainted);
            const wasInConditional = this.inConditionalBranch;
            this.inConditionalBranch = true;
            // Get the condition expression string for tracking
            const condExpr = getNodeText(condition, this.source);
            const normalizedCond = this.normalizeCondition(condExpr);
            // Check if we're entering a block with a negated condition
            // If so, temporarily remove taints that were added under the positive condition
            const negatedCond = this.getNegatedCondition(normalizedCond);
            const taintsToExclude = this.conditionalTaints.get(negatedCond) || new Set();
            // Visit then branch with condition context
            this.conditionStack.push(normalizedCond);
            if (consequence) {
                this.visit(consequence);
            }
            this.conditionStack.pop();
            const taintedAfterThen = new Set(this.tainted);
            // Track which variables were newly tainted in the then branch
            const newlyTaintedInThen = new Set();
            for (const v of taintedAfterThen) {
                if (!taintedBefore.has(v)) {
                    newlyTaintedInThen.add(v);
                }
            }
            // Record conditional taints for this condition
            if (newlyTaintedInThen.size > 0) {
                if (!this.conditionalTaints.has(normalizedCond)) {
                    this.conditionalTaints.set(normalizedCond, new Set());
                }
                for (const v of newlyTaintedInThen) {
                    this.conditionalTaints.get(normalizedCond).add(v);
                }
            }
            // Visit else branch
            this.tainted = new Set(taintedBefore);
            this.conditionStack.push(negatedCond);
            if (alternative) {
                this.visit(alternative);
            }
            this.conditionStack.pop();
            const taintedAfterElse = new Set(this.tainted);
            // Track which variables were newly tainted in the else branch
            const newlyTaintedInElse = new Set();
            for (const v of taintedAfterElse) {
                if (!taintedBefore.has(v)) {
                    newlyTaintedInElse.add(v);
                }
            }
            // Record conditional taints for the negated condition
            if (newlyTaintedInElse.size > 0) {
                if (!this.conditionalTaints.has(negatedCond)) {
                    this.conditionalTaints.set(negatedCond, new Set());
                }
                for (const v of newlyTaintedInElse) {
                    this.conditionalTaints.get(negatedCond).add(v);
                }
            }
            this.inConditionalBranch = wasInConditional;
            this.tainted = new Set([...taintedBefore, ...taintedAfterThen, ...taintedAfterElse]);
            // Sprint 9 #58.1 — regex-allowlist sanitizer.
            //   if (!SAFE_NAME.matcher(var).matches()) throw ...;
            // After this if, `var` is provably one of the strict-anchored regex's
            // matches. Drop it from `tainted` (and from any scoped variant).
            const guardedVar = this.detectRegexAllowlistGuard(condition, consequence);
            if (guardedVar) {
                this.tainted.delete(guardedVar);
                this.sanitizedVars.add(guardedVar);
                this.sanitizedVarUncovered.delete(guardedVar);
                const scoped = this.getScopedName(guardedVar);
                if (scoped !== guardedVar) {
                    this.tainted.delete(scoped);
                    this.sanitizedVars.add(scoped);
                    this.sanitizedVarUncovered.delete(scoped);
                }
            }
        }
    }
    /**
     * Normalize a condition expression for comparison.
     * Strips parentheses and whitespace for consistent matching.
     */
    normalizeCondition(cond) {
        // Remove outer parentheses from parenthesized expressions
        let normalized = cond.trim();
        while (normalized.startsWith('(') && normalized.endsWith(')')) {
            // Check if the parens are balanced (not something like "(a) && (b)")
            let depth = 0;
            let balanced = true;
            for (let i = 0; i < normalized.length - 1; i++) {
                if (normalized[i] === '(')
                    depth++;
                else if (normalized[i] === ')')
                    depth--;
                if (depth === 0 && i > 0) {
                    balanced = false;
                    break;
                }
            }
            if (balanced) {
                normalized = normalized.slice(1, -1).trim();
            }
            else {
                break;
            }
        }
        return normalized;
    }
    /**
     * Get the negated form of a condition expression.
     * "x" -> "!x"
     * "!x" -> "x"
     */
    getNegatedCondition(cond) {
        const normalized = this.normalizeCondition(cond);
        if (normalized.startsWith('!')) {
            // !x -> x
            return this.normalizeCondition(normalized.slice(1));
        }
        else {
            // x -> !x
            return '!' + normalized;
        }
    }
    /**
     * Check if a variable's taint should be excluded in the current condition context.
     * Returns true if the variable was tainted under a condition that is mutually
     * exclusive with the current condition context.
     */
    isExcludedByCondition(varName) {
        if (this.conditionStack.length === 0) {
            return false;
        }
        // Check if any current condition is the negation of a condition where varName was tainted
        for (const currentCond of this.conditionStack) {
            const negatedCond = this.getNegatedCondition(currentCond);
            const taintsUnderNegated = this.conditionalTaints.get(negatedCond);
            if (taintsUnderNegated && taintsUnderNegated.has(varName)) {
                // The variable was tainted under the negated condition,
                // and we're currently under the opposite condition,
                // so the taint doesn't apply here
                return true;
            }
        }
        return false;
    }
    handleSwitch(node) {
        let switchValue = null;
        for (const child of node.children) {
            if (child.type === 'parenthesized_expression') {
                const inner = child.children.find((c) => c.type !== '(' && c.type !== ')');
                if (inner) {
                    switchValue = this.evaluateExpression(inner);
                }
                break;
            }
        }
        // C# (cognium-dev#513): `switch (6)` carries the value as a `value` field
        // with no parenthesized wrapper, and its literals are `integer_literal`.
        // Read the literal here rather than teaching the shared evaluator a node
        // name other grammars reuse.
        if (!switchValue) {
            const valueNode = node.childForFieldName('value');
            if (valueNode) {
                const literal = this.literalValue(valueNode);
                switchValue = literal !== null
                    ? { type: typeof literal === 'number' ? 'int' : 'string', value: literal, sourceLine: getNodeLine(valueNode) }
                    : this.evaluateExpression(valueNode);
            }
        }
        // Java: switch_block of statement groups / `->` rules. C#: switch_body of sections.
        const switchBlock = node.children.find((c) => c.type === 'switch_block' || c.type === 'switch_body');
        if (!switchBlock) {
            for (const child of node.children) {
                this.visit(child);
            }
            return;
        }
        const caseGroups = switchBlock.children.filter((c) => c.type === 'switch_block_statement_group' || c.type === 'switch_rule' || c.type === 'switch_section'
            || c.type === 'switch_case' || c.type === 'switch_default');
        // A grammar whose arms are none of the above: visit the body in order, as
        // any other block. Skipping it would leave every assignment inside unseen.
        if (caseGroups.length === 0) {
            this.visit(switchBlock);
            return;
        }
        if (switchValue && isKnown(switchValue)) {
            let matchingIdx = -1;
            let defaultIdx = -1;
            for (let i = 0; i < caseGroups.length; i++) {
                const caseGroup = caseGroups[i];
                // JavaScript / TypeScript: the arm itself is the label.
                if (caseGroup.type === 'switch_default') {
                    defaultIdx = i;
                    continue;
                }
                if (caseGroup.type === 'switch_case') {
                    const label = caseGroup.childForFieldName('value');
                    const caseValue = label ? this.literalValue(label) : null;
                    if (caseValue !== null && caseValue === switchValue.value)
                        matchingIdx = i;
                    continue;
                }
                for (const child of caseGroup.children) {
                    if (child.type === 'switch_label') {
                        const labelText = getNodeText(child, this.source);
                        if (labelText.includes('default')) {
                            defaultIdx = i;
                        }
                        else {
                            const caseValue = this.extractCaseValue(child);
                            if (caseValue !== null && caseValue === switchValue.value) {
                                matchingIdx = i;
                            }
                        }
                    }
                    else if (caseGroup.type === 'switch_section') {
                        // C#: bare `default` / `case <constant_pattern>` tokens in the section.
                        if (child.type === 'default') {
                            defaultIdx = i;
                        }
                        else if (child.type === 'constant_pattern') {
                            const inner = child.children.find((c) => c.isNamed);
                            const caseValue = inner ? this.literalValue(inner) : null;
                            if (caseValue !== null && caseValue === switchValue.value) {
                                matchingIdx = i;
                            }
                        }
                    }
                }
            }
            const startIdx = matchingIdx >= 0 ? matchingIdx : defaultIdx;
            // `startIdx >= 0` was redundant: i starts at 0, so `i < startIdx`
            // already yields no iterations for any startIdx <= 0.
            for (let i = 0; i < startIdx; i++) {
                this.markUnreachable(caseGroups[i]);
            }
            if (startIdx >= 0) {
                for (let i = startIdx; i < caseGroups.length; i++) {
                    this.visit(caseGroups[i]);
                    const hasBreak = this.hasBreakStatement(caseGroups[i]);
                    if (hasBreak) {
                        for (let j = i + 1; j < caseGroups.length; j++) {
                            this.markUnreachable(caseGroups[j]);
                        }
                        break;
                    }
                }
            }
        }
        else {
            // The value is unknown, so any one case may run. Visit each as a branch,
            // the way handleIfStatement visits an unknown condition: from the taint
            // state before the switch, with constant assignments weakened to unknown,
            // then union what the cases leave tainted. Visiting them in sequence let
            // the last case (usually `default: bar = "safe"`) overwrite a taint an
            // earlier case assigned, so `case 'A': bar = param;` was lost.
            const taintedBefore = new Set(this.tainted);
            const taintedAfter = new Set(taintedBefore);
            const wasInConditional = this.inConditionalBranch;
            this.inConditionalBranch = true;
            for (const caseGroup of caseGroups) {
                this.tainted = new Set(taintedBefore);
                this.visit(caseGroup);
                for (const v of this.tainted)
                    taintedAfter.add(v);
            }
            this.inConditionalBranch = wasInConditional;
            this.tainted = taintedAfter;
        }
    }
    handleTernary(node) {
        const condition = node.childForFieldName('condition');
        const consequence = node.childForFieldName('consequence');
        const alternative = node.childForFieldName('alternative');
        if (condition) {
            const condValue = this.evaluateExpression(condition);
            if (isKnown(condValue) && condValue.type === 'bool') {
                if (condValue.value === true && alternative) {
                    this.markUnreachable(alternative);
                }
                else if (condValue.value === false && consequence) {
                    this.markUnreachable(consequence);
                }
            }
        }
        for (const child of node.children) {
            if (!this.unreachableLines.has(getNodeLine(child))) {
                this.visit(child);
            }
        }
    }
    handleExpressionStatement(node) {
        for (const child of node.children) {
            if (child.type === 'method_invocation') {
                this.checkCollectionTaint(child);
                this.handleSystemArrayCopy(child);
            }
        }
        for (const child of node.children) {
            this.visit(child);
        }
    }
    markUnreachable(node) {
        const startLine = node.startPosition.row + 1;
        const endLine = node.endPosition.row + 1;
        for (let line = startLine; line <= endLine; line++) {
            this.unreachableLines.add(line);
        }
    }
    hasBreakStatement(node) {
        if (node.type === 'break_statement') {
            return true;
        }
        for (const child of node.children) {
            if (this.hasBreakStatement(child)) {
                return true;
            }
        }
        return false;
    }
    /**
     * A condition written with literals only, in the C# grammar's node names:
     * `true`, `false`, `5 == 5`, `5 != 5`. Null when it is anything else. The
     * shared evaluator does not know `boolean_literal` / `integer_literal`.
     */
    literalCondition(node) {
        if (node.type === 'parenthesized_expression') {
            const inner = node.children.find((c) => c.isNamed);
            return inner ? this.literalCondition(inner) : null;
        }
        if (node.type === 'boolean_literal') {
            const text = getNodeText(node, this.source);
            return text === 'true' ? true : text === 'false' ? false : null;
        }
        if (node.type === 'binary_expression') {
            const left = node.childForFieldName('left');
            const right = node.childForFieldName('right');
            const op = node.childForFieldName('operator');
            const opText = op ? getNodeText(op, this.source) : '';
            if (!left || !right || (opText !== '==' && opText !== '!='))
                return null;
            const l = this.literalValue(left);
            const r = this.literalValue(right);
            if (l === null || r === null)
                return null;
            return opText === '==' ? l === r : l !== r;
        }
        return null;
    }
    /** The value of an integer, character or string literal node; null for anything else. */
    literalValue(node) {
        const text = getNodeText(node, this.source);
        if (node.type === 'integer_literal' || node.type === 'decimal_integer_literal') {
            const n = Number(text.replace(/_/g, '').replace(/[uUlL]+$/, ''));
            return Number.isInteger(n) ? n : null;
        }
        if (node.type === 'character_literal' || node.type === 'string_literal') {
            return text.slice(1, -1);
        }
        return null;
    }
    extractCaseValue(labelNode) {
        for (const child of labelNode.children) {
            if (child.type === 'decimal_integer_literal') {
                return parseInt(getNodeText(child, this.source), 10);
            }
            if (child.type === 'character_literal') {
                const text = getNodeText(child, this.source);
                return text.slice(1, -1);
            }
            if (child.type === 'string_literal') {
                const text = getNodeText(child, this.source);
                return text.slice(1, -1);
            }
        }
        return null;
    }
    // ===========================================================================
    // Taint Analysis Integration
    // ===========================================================================
    /**
     * Check if an expression is a call to a sanitizer method.
     * This includes both built-in sanitizers and @sanitizer annotated methods.
     * Handles Java (`method_invocation`), Go/JS/TS (`call_expression`), and
     * Python (`call`) AST shapes.
     */
    /**
     * #589: remember which sink types the sanitizer behind `scopedName` does NOT
     * clean. Only context-specific HTML/markup encoders carry an entry; any other
     * sanitizer clears a previously recorded one (the variable was reassigned).
     */
    recordSanitizerScope(scopedName, node) {
        const methodName = this.extractCallName(node);
        if (methodName && ((HTML_CONTEXT_ENCODER_METHODS.has(methodName) && !this.methodReturnsSanitized.has(methodName)) ||
            this.methodReturnsHtmlEncoderOnly.has(methodName))) {
            this.sanitizedVarUncovered.set(scopedName, HTML_CONTEXT_ENCODER_UNCOVERED_SINKS);
        }
        else {
            this.sanitizedVarUncovered.delete(scopedName);
        }
    }
    isSanitizerMethodCall(node) {
        const methodName = this.extractCallName(node);
        if (!methodName)
            return false;
        return (SANITIZER_METHODS.has(methodName) && !this.localNonSanitizing.has(methodName))
            || this.methodReturnsSanitized.has(methodName);
    }
    /**
     * Trailing simple name for a Java `method_invocation` (`sink`, `this.sink`, …).
     */
    extractJavaCalleeSimpleName(node) {
        if (node.type !== 'method_invocation')
            return null;
        const nameNode = node.childForFieldName('name');
        if (!nameNode)
            return null;
        if (nameNode.type === 'identifier') {
            return getNodeText(nameNode, this.source);
        }
        if (nameNode.type === 'field_access') {
            const field = nameNode.childForFieldName('name') ?? nameNode.childForFieldName('field');
            return field ? getNodeText(field, this.source) : null;
        }
        return null;
    }
    /**
     * Extract the trailing method/function name from any call node shape:
     *   Java   `method_invocation`        — name field (identifier or field_access)
     *   Go/JS  `call_expression`          — function field (identifier or selector/member)
     *   Python `call`                     — function field (identifier or attribute)
     */
    /** Write-style prepared-statement calls do not echo bound args in the return (#1442). */
    preparedStatementWriteResultIsClean(node, methodName) {
        if (methodName !== 'run' && methodName !== 'exec' && methodName !== 'execute') {
            return false;
        }
        let fn = node.type === 'call_expression' || node.type === 'call'
            ? node.childForFieldName('function')
            : null;
        while (fn) {
            if (fn.type === 'member_expression') {
                const prop = fn.childForFieldName('property');
                if (prop && getNodeText(prop, this.source) === 'prepare') {
                    return true;
                }
                fn = fn.childForFieldName('object');
                continue;
            }
            if (fn.type === 'call_expression' || fn.type === 'call') {
                fn = fn.childForFieldName('function');
                continue;
            }
            if (fn.type === 'await_expression') {
                fn = fn.childForFieldName('argument');
                continue;
            }
            break;
        }
        return false;
    }
    extractCallName(node) {
        if (node.type === 'method_invocation') {
            return this.extractJavaCalleeSimpleName(node);
        }
        let fnNode = null;
        if (node.type === 'call_expression' || node.type === 'call') {
            fnNode = node.childForFieldName('function');
        }
        if (!fnNode)
            return null;
        // For selector_expression (Go), member_expression (JS), attribute (Python),
        // take the trailing identifier.
        if (fnNode.type === 'selector_expression' ||
            fnNode.type === 'member_expression' ||
            fnNode.type === 'attribute') {
            const tail = fnNode.childForFieldName('field') ||
                fnNode.childForFieldName('property') ||
                fnNode.childForFieldName('attribute');
            if (tail)
                return getNodeText(tail, this.source);
        }
        return getNodeText(fnNode, this.source);
    }
    /**
     * Check if an expression is a call to an anti-sanitizer method.
     * Anti-sanitizers reverse the effect of sanitization (e.g., URLDecoder.decode reverses URLEncoder.encode).
     * If an argument to the anti-sanitizer was previously sanitized, the result is tainted again.
     */
    isAntiSanitizerCall(node) {
        if (node.type !== 'method_invocation') {
            return false;
        }
        const methodName = this.extractJavaCalleeSimpleName(node);
        if (!methodName) {
            return false;
        }
        return ANTI_SANITIZER_METHODS.has(methodName);
    }
    /**
     * Check if an anti-sanitizer call has a sanitized argument (which means the result should be tainted).
     * For example: URLDecoder.decode(sanitizedVar) should produce tainted output.
     */
    antiSanitizerReintroducesTaint(node) {
        if (!this.isAntiSanitizerCall(node)) {
            return false;
        }
        const argsNode = node.childForFieldName('arguments');
        if (!argsNode) {
            return false;
        }
        const args = argsNode.children.filter((c) => c.type !== '(' && c.type !== ')' && c.type !== ',');
        // Check if any argument is a sanitized variable
        for (const arg of args) {
            if (arg.type === 'identifier') {
                const varName = getNodeText(arg, this.source);
                const scopedName = this.getScopedName(varName);
                if (this.sanitizedVars.has(scopedName) || this.sanitizedVars.has(varName)) {
                    return true;
                }
            }
            // Also check if any argument was originally tainted (even if currently not in tainted set)
            // This handles cases where taint flows through multiple variables
            if (this.isTaintedExpression(arg)) {
                return true;
            }
        }
        return false;
    }
    /**
     * Recursively track iterator assignments in a node (for handling for-loop init).
     */
    trackIteratorsInNode(node) {
        if (node.type === 'local_variable_declaration') {
            for (const child of node.children) {
                if (child.type === 'variable_declarator') {
                    const nameNode = child.childForFieldName('name');
                    const valueNode = child.childForFieldName('value');
                    if (nameNode && valueNode) {
                        const varName = getNodeText(nameNode, this.source);
                        const scopedName = this.getScopedName(varName);
                        this.trackIteratorAssignment(scopedName, valueNode);
                    }
                }
            }
        }
        // Recurse into children
        for (const child of node.children) {
            if (child)
                this.trackIteratorsInNode(child);
        }
    }
    /**
     * Track iterator assignments: when iter = collection.iterator() is called,
     * record that 'iter' was created from 'collection' so we can propagate taint
     * through iter.next() calls.
     */
    trackIteratorAssignment(varName, valueNode) {
        if (valueNode.type !== 'method_invocation')
            return;
        const nameNode = valueNode.childForFieldName('name');
        const objectNode = valueNode.childForFieldName('object');
        if (!nameNode || !objectNode)
            return;
        const methodName = getNodeText(nameNode, this.source);
        // Track iterator() calls
        if (methodName === 'iterator' || methodName === 'listIterator') {
            const collectionName = getNodeText(objectNode, this.source);
            this.iteratorSources.set(varName, collectionName);
        }
    }
    /** Instance field list/collection names: `arguments` ↔ `this.arguments` (cognium-dev#1199). */
    javaCollectionLookupNames(collectionName) {
        const names = [collectionName];
        if (collectionName.startsWith('this.')) {
            const field = collectionName.slice(5);
            if (this.classFields.has(field))
                names.push(field);
        }
        else if (this.classFields.has(collectionName)) {
            names.push(`this.${collectionName}`);
        }
        return names;
    }
    markJavaCollectionTainted(collectionName) {
        for (const name of this.javaCollectionLookupNames(collectionName)) {
            const scopedCollection = this.currentMethod ? `${this.currentMethod}:${name}` : name;
            this.tainted.add(name);
            this.tainted.add(scopedCollection);
        }
    }
    /**
     * Check if a collection is tainted (has any tainted elements).
     */
    isCollectionTainted(collectionName) {
        for (const lookup of this.javaCollectionLookupNames(collectionName)) {
            const listElems = this.listElements.get(lookup);
            if (listElems) {
                for (const elem of listElems) {
                    if (elem === '__TAINTED__')
                        return true;
                    if (elem !== null) {
                        const scopedElem = this.currentMethod ? `${this.currentMethod}:${elem}` : elem;
                        if (this.tainted.has(elem) || this.tainted.has(scopedElem)) {
                            return true;
                        }
                    }
                }
            }
            const taintedKeys = this.taintedCollections.get(lookup);
            if (taintedKeys && taintedKeys.size > 0) {
                return true;
            }
            const scopedCollection = this.currentMethod ? `${this.currentMethod}:${lookup}` : lookup;
            if (this.tainted.has(lookup) || this.tainted.has(scopedCollection)) {
                return true;
            }
        }
        return false;
    }
    /**
     * Get the taint type for a variable based on how it was tainted.
     * Returns the taint type (e.g., 'http_param', 'io_input') or null if not found.
     */
    getTaintTypeForVariable(varName) {
        // Check if it's a tainted parameter from the list
        for (const tp of this.taintedParametersList) {
            if (tp.paramName === varName) {
                // For now, return a generic type - the actual type would come from source matching
                return 'interprocedural_param';
            }
        }
        // If the variable is tainted but we don't know the type, return generic
        if (this.tainted.has(varName) || this.tainted.has(this.getScopedName(varName))) {
            return 'interprocedural_param';
        }
        return null;
    }
    isTaintedExpression(node) {
        // Iterative wrapper that calls isTaintedExpressionStep per node.
        // The step returns true/false to short-circuit, or undefined to indicate
        // "descend into children". This guards against stack overflow on
        // pathological ASTs (cognium-ai#88). Internal recursive calls inside the
        // step method route back through this wrapper, so each one starts a fresh
        // explicit stack rather than blowing the JS call stack.
        //
        // Sprint 36 #141: top-level calls allocate a per-call memoization cache
        // shared with nested recursive calls (via `isTaintedExpressionImpl`). On
        // deeply nested method-invocation chains the step's explicit recursion on
        // `objectNode` and the wrapper's iterative descent would otherwise revisit
        // the same chain spine repeatedly, producing O(N²)+ blowup.
        const isTopLevel = this.isTaintedExpressionCache === null;
        if (isTopLevel) {
            this.isTaintedExpressionCache = new Map();
        }
        try {
            return this.isTaintedExpressionImpl(node);
        }
        finally {
            if (isTopLevel) {
                this.isTaintedExpressionCache = null;
            }
        }
    }
    isTaintedExpressionImpl(node) {
        const cache = this.isTaintedExpressionCache;
        const rootId = node.id;
        const cachedRoot = cache.get(rootId);
        if (cachedRoot !== undefined) {
            return cachedRoot;
        }
        const stack = [node];
        while (stack.length > 0) {
            const current = stack.pop();
            const currentId = current.id;
            const cached = cache.get(currentId);
            if (cached !== undefined) {
                if (cached) {
                    cache.set(rootId, true);
                    return true;
                }
                continue;
            }
            const result = this.isTaintedExpressionStep(current);
            if (result === true) {
                cache.set(currentId, true);
                cache.set(rootId, true);
                return true;
            }
            if (result === false) {
                cache.set(currentId, false);
                continue;
            }
            // undefined → descend pre-order (children pushed right-to-left)
            for (let i = current.children.length - 1; i >= 0; i--) {
                stack.push(current.children[i]);
            }
        }
        cache.set(rootId, false);
        return false;
    }
    /** Is an argument of `call` an inline sanitizer call over tainted input (itself possibly nested)? */
    argIsSanitizedTaint(call) {
        const argsNode = call.childForFieldName('arguments');
        if (!argsNode)
            return false;
        for (const arg of argsNode.children) {
            if (arg.type !== 'method_invocation')
                continue;
            const name = arg.childForFieldName('name');
            if (!name || !SANITIZER_METHODS.has(getNodeText(name, this.source)))
                continue;
            const inner = arg.childForFieldName('arguments');
            if (!inner)
                continue;
            for (const a of inner.children) {
                if (a.type === '(' || a.type === ')' || a.type === ',')
                    continue;
                if (this.isTaintedExpression(a))
                    return true;
            }
            if (this.argIsSanitizedTaint(arg))
                return true;
        }
        return false;
    }
    isTaintedExpressionStep(node) {
        const text = getNodeText(node, this.source);
        if (node.type === 'method_invocation') {
            const nameNode = node.childForFieldName('name');
            const objectNode = node.childForFieldName('object');
            if (nameNode) {
                const methodName = getNodeText(nameNode, this.source);
                // An anti-sanitizer undoing an inline sanitizer is a round trip
                // (`Base64.getDecoder().decode(Base64.getEncoder().encode(param.getBytes()))`):
                // the result carries the sanitizer's tainted input (#976).
                if (ANTI_SANITIZER_METHODS.has(methodName) && this.argIsSanitizedTaint(node)) {
                    return true;
                }
                if (SANITIZER_METHODS.has(methodName) && !this.localNonSanitizing.has(methodName)) {
                    return false;
                }
                if (this.methodReturnsConstant.has(methodName)) {
                    return false;
                }
                if (this.methodReturnsSanitized.has(methodName)) {
                    return false;
                }
                // Method returns safe value even with tainted input
                if (this.methodReturnsSafeValue.has(methodName)) {
                    return false;
                }
                const returnedParamIdx = this.methodReturnsParameter.get(methodName);
                if (returnedParamIdx !== undefined && returnedParamIdx >= 0) {
                    const argsNode = node.childForFieldName('arguments');
                    if (argsNode) {
                        const args = argsNode.children.filter((c) => c.type !== '(' && c.type !== ')' && c.type !== ',');
                        if (args.length > returnedParamIdx) {
                            const argNode = args[returnedParamIdx];
                            if (this.isTaintedExpression(argNode)) {
                                return true;
                            }
                        }
                    }
                }
                if (PROPAGATOR_METHODS.has(methodName)) {
                    const argsNode = node.childForFieldName('arguments');
                    if (argsNode) {
                        const args = argsNode.children.filter((c) => c.type !== '(' && c.type !== ')' && c.type !== ',');
                        for (const argNode of args) {
                            if (this.isTaintedExpression(argNode)) {
                                return true;
                            }
                        }
                    }
                }
                // IMPORTANT: Handle list.get() BEFORE generic object taint check
                // This allows precise index tracking to work correctly
                if (methodName === 'get') {
                    const argsNode = node.childForFieldName('arguments');
                    if (objectNode && argsNode) {
                        const collectionName = getNodeText(objectNode, this.source);
                        const listElems = this.listElements.get(collectionName);
                        if (listElems) {
                            const args = argsNode.children.filter((c) => c.type !== '(' && c.type !== ')' && c.type !== ',');
                            if (args.length > 0) {
                                // First, check if ANY element in the collection is tainted
                                // This is a conservative approach for safety analysis
                                const hasAnyTainted = listElems.some(e => {
                                    if (e === null)
                                        return false;
                                    if (e === '__TAINTED__')
                                        return true;
                                    const scopedE = this.currentMethod ? `${this.currentMethod}:${e}` : e;
                                    return this.tainted.has(e) || this.tainted.has(scopedE);
                                });
                                const indexValue = this.evaluateExpression(args[0]);
                                if (isKnown(indexValue) && indexValue.type === 'int') {
                                    const index = indexValue.value;
                                    if (index >= 0 && index < listElems.length) {
                                        const elem = listElems[index];
                                        if (elem === null) {
                                            // Literal slot: stay clean unless addAll merged taint into this list
                                            // (Collections8: add("abc") then addAll(tainted) then get(0) → sink).
                                            if (hasAnyTainted && this.listAddAllFromTainted.has(collectionName)) {
                                                return true;
                                            }
                                            return false;
                                        }
                                        if (elem === '__TAINTED__') {
                                            return true;
                                        }
                                        // Check both scoped and unscoped name for taint
                                        const scopedElem = this.currentMethod ? `${this.currentMethod}:${elem}` : elem;
                                        if (this.tainted.has(elem) || this.tainted.has(scopedElem)) {
                                            return true;
                                        }
                                        // Specific element at known index is clean (not tainted variable)
                                        return false;
                                    }
                                }
                                // Unknown index - return true if any element is tainted
                                return hasAnyTainted;
                            }
                        }
                        const taintedKeys = this.taintedCollections.get(collectionName);
                        if (taintedKeys) {
                            const args = argsNode.children.filter((c) => c.type !== '(' && c.type !== ')' && c.type !== ',');
                            if (args.length > 0) {
                                const keyValue = this.evaluateExpression(args[0]);
                                if (isKnown(keyValue) && keyValue.type === 'string') {
                                    const keyStr = String(keyValue.value);
                                    if (!taintedKeys.has(keyStr) && !taintedKeys.has('*')) {
                                        return false;
                                    }
                                    if (taintedKeys.has(keyStr)) {
                                        return true;
                                    }
                                }
                                return true;
                            }
                        }
                        else if (!listElems) {
                            // No key tracking and no list element tracking
                            // Fall back to checking if the collection itself is tainted
                            if (this.isCollectionTainted(collectionName)) {
                                return true;
                            }
                            // Collection is not tainted - safe to return false
                            return false;
                        }
                    }
                }
                // Handle getLast(), getFirst() - return tainted if list has any tainted element
                if (methodName === 'getLast' || methodName === 'getFirst' || methodName === 'peek' ||
                    methodName === 'peekFirst' || methodName === 'peekLast' || methodName === 'poll' ||
                    methodName === 'pollFirst' || methodName === 'pollLast' || methodName === 'element') {
                    if (objectNode) {
                        const collectionName = getNodeText(objectNode, this.source);
                        if (this.isCollectionTainted(collectionName)) {
                            return true;
                        }
                    }
                }
                // Handle toArray() - return tainted if collection is tainted
                if (methodName === 'toArray') {
                    if (objectNode) {
                        const collectionName = getNodeText(objectNode, this.source);
                        if (this.isCollectionTainted(collectionName)) {
                            return true;
                        }
                    }
                }
                // Handle iterator.next() - return tainted if the iterator's source collection is tainted
                if (methodName === 'next') {
                    if (objectNode) {
                        const iteratorName = getNodeText(objectNode, this.source);
                        // Check if this iterator was created from a tainted collection
                        const sourceCollection = this.iteratorSources.get(iteratorName);
                        if (sourceCollection) {
                            // We know this is an iterator.next() call - return based on collection taint
                            return this.isCollectionTainted(sourceCollection);
                        }
                        // Also check with scoped name
                        const scopedIterator = this.currentMethod ? `${this.currentMethod}:${iteratorName}` : iteratorName;
                        const scopedSourceCollection = this.iteratorSources.get(scopedIterator);
                        if (scopedSourceCollection) {
                            // We know this is an iterator.next() call - return based on collection taint
                            return this.isCollectionTainted(scopedSourceCollection);
                        }
                        // If we have no record of this iterator, fall through to other checks
                    }
                }
                // Generic object taint check - applies to methods NOT handled above
                // Skip for 'get' since it has precise index tracking
                if (methodName !== 'get' && objectNode) {
                    const objectText = getNodeText(objectNode, this.source);
                    if (objectNode.type === 'identifier' && this.tainted.has(objectText)) {
                        return true;
                    }
                    if (this.isTaintedExpression(objectNode)) {
                        return true;
                    }
                }
            }
        }
        if (node.type === 'call_expression' || node.type === 'call') {
            const methodName = this.extractCallName(node);
            if (methodName) {
                if (SANITIZER_METHODS.has(methodName) && !this.localNonSanitizing.has(methodName)) {
                    return false;
                }
                if (this.methodReturnsConstant.has(methodName)) {
                    return false;
                }
                if (this.methodReturnsSanitized.has(methodName)) {
                    return false;
                }
                if (this.methodReturnsSafeValue.has(methodName)) {
                    return false;
                }
                const returnedParamIdx = this.methodReturnsParameter.get(methodName);
                if (returnedParamIdx !== undefined && returnedParamIdx >= 0) {
                    const argsNode = node.childForFieldName('arguments');
                    if (argsNode) {
                        const args = argsNode.children.filter((c) => c.type !== '(' && c.type !== ')' && c.type !== ',');
                        if (args.length > returnedParamIdx && this.isTaintedExpression(args[returnedParamIdx])) {
                            return true;
                        }
                    }
                }
                // #1442 — prepared-statement writes (run/exec/execute) return driver metadata,
                // not bound-parameter bytes; D1 `.prepare(...).bind(v).run()` and sqlite peers.
                if (this.preparedStatementWriteResultIsClean(node, methodName)) {
                    return false;
                }
                // JSON.parse — propagate taint from input only (#1149 IL-22).
                if (methodName === 'parse') {
                    const callee = node.childForFieldName('function');
                    const calleeText = callee ? getNodeText(callee, this.source) : '';
                    if (/\bJSON\.parse\b/.test(calleeText)) {
                        const argsNode = node.childForFieldName('arguments');
                        if (argsNode) {
                            const args = argsNode.children.filter((c) => c.type !== '(' && c.type !== ')' && c.type !== ',');
                            if (args.length > 0 && this.isTaintedExpression(args[0])) {
                                return true;
                            }
                        }
                    }
                }
            }
        }
        if (node.type === 'array_access' || node.type === 'subscript_expression') {
            const chain = this.parseArrayAccessChain(node);
            if (chain) {
                if (this.isArrayElementAccessTainted(chain)) {
                    return true;
                }
                if (chain.indices.length === 1 && chain.indices[0] !== '*') {
                    // Known 1-D index with no element taint recorded — not tainted.
                    const taintedIndices = this.taintedArrayElements.get(chain.base);
                    if (taintedIndices && !this.tainted.has(chain.base)) {
                        return false;
                    }
                }
            }
            const arrayNode = node.childForFieldName('array') || node.child(0);
            if (arrayNode && this.isTaintedExpression(arrayNode)) {
                return true;
            }
        }
        if (node.type === 'ternary_expression') {
            const condition = node.childForFieldName('condition');
            const consequence = node.childForFieldName('consequence');
            const alternative = node.childForFieldName('alternative');
            if (condition) {
                const condValue = this.evaluateExpression(condition);
                if (isKnown(condValue) && condValue.type === 'bool') {
                    if (condValue.value === true && consequence) {
                        return this.isTaintedExpression(consequence);
                    }
                    else if (condValue.value === false && alternative) {
                        return this.isTaintedExpression(alternative);
                    }
                }
            }
            return ((consequence ? this.isTaintedExpression(consequence) : false) ||
                (alternative ? this.isTaintedExpression(alternative) : false));
        }
        // Handle cast expressions - evaluate the inner expression, not the full text
        // This prevents false positives from patterns like ".next(" matching "(String) iter.next()"
        if (node.type === 'cast_expression') {
            const value = node.childForFieldName('value');
            if (value) {
                return this.isTaintedExpression(value);
            }
        }
        // Handle object creation expressions - check for collection copy constructors
        // e.g., new ArrayList(taintedList), new HashMap(taintedMap), List.copyOf(tainted)
        if (node.type === 'object_creation_expression') {
            const typeNode = node.childForFieldName('type');
            const argsNode = node.childForFieldName('arguments');
            if (typeNode && argsNode) {
                const typeName = getNodeText(typeNode, this.source);
                // Check if this is a known collection type
                const collectionTypes = ['ArrayList', 'LinkedList', 'HashSet', 'TreeSet', 'HashMap', 'TreeMap', 'LinkedHashMap', 'LinkedHashSet', 'Vector', 'CopyOnWriteArrayList', 'ConcurrentHashMap'];
                const isCollectionType = collectionTypes.some(t => typeName.includes(t));
                if (isCollectionType) {
                    // Check if any argument is a tainted collection (copy constructor)
                    const args = argsNode.children.filter((c) => c.type !== '(' && c.type !== ')' && c.type !== ',');
                    for (const arg of args) {
                        if (arg.type === 'identifier') {
                            const argName = getNodeText(arg, this.source);
                            if (this.isCollectionTainted(argName)) {
                                return true;
                            }
                        }
                        if (this.isTaintedExpression(arg)) {
                            return true;
                        }
                    }
                }
            }
        }
        // Check taint patterns, but exclude known-safe iterator.next() calls
        // The .next( pattern is meant for Scanner.next(), not Iterator.next()
        if (TAINT_PATTERN_REGEX.test(text)) {
            // If this matches .next( but is a known iterator, skip this pattern
            if (text.includes('.next(') && node.type === 'method_invocation') {
                const objectNode = node.childForFieldName('object');
                if (objectNode) {
                    const iteratorName = getNodeText(objectNode, this.source);
                    const scopedIterator = this.currentMethod ? `${this.currentMethod}:${iteratorName}` : iteratorName;
                    // If we've tracked this as an iterator, don't match the .next( pattern
                    if (this.iteratorSources.has(iteratorName) || this.iteratorSources.has(scopedIterator)) {
                        // Fall through to check other patterns and iterator-specific handling
                    }
                    else {
                        return true;
                    }
                }
                else {
                    return true;
                }
            }
            else {
                return true;
            }
        }
        for (const pattern of this.additionalTaintPatterns) {
            if (text.includes(pattern)) {
                return true;
            }
        }
        if (node.type === 'identifier') {
            let isTainted = false;
            let boundName = null;
            for (const candidate of this.getScopedNameCandidates(text)) {
                if (this.tainted.has(candidate)) {
                    isTainted = true;
                    boundName = candidate;
                    break;
                }
            }
            if (isTainted && boundName) {
                // Check if this taint is excluded by correlated predicate analysis
                // If the variable was tainted under condition C, and we're now under !C,
                // the taint doesn't apply in this context
                if (this.isExcludedByCondition(boundName) || this.isExcludedByCondition(text)) {
                    return false;
                }
            }
            return isTainted;
        }
        // No verdict at this node — let the wrapper descend into children.
        return undefined;
    }
    /** cognium-dev#476: copy tainted array element indices across `System.arraycopy`. */
    handleSystemArrayCopy(node) {
        const objectNode = node.childForFieldName('object');
        const nameNode = node.childForFieldName('name');
        const argsNode = node.childForFieldName('arguments');
        if (!nameNode || !argsNode)
            return;
        if (getNodeText(nameNode, this.source) !== 'arraycopy')
            return;
        if (!objectNode || getNodeText(objectNode, this.source) !== 'System')
            return;
        const args = argsNode.children.filter((c) => c.type !== '(' && c.type !== ')' && c.type !== ',');
        if (args.length < 3)
            return;
        const srcName = getNodeText(args[0], this.source);
        const dstName = getNodeText(args[2], this.source);
        const srcTainted = this.taintedArrayElements.get(srcName);
        if (!srcTainted || srcTainted.size === 0)
            return;
        if (!this.taintedArrayElements.has(dstName)) {
            this.taintedArrayElements.set(dstName, new Set());
        }
        const dstSet = this.taintedArrayElements.get(dstName);
        for (const idx of srcTainted) {
            dstSet.add(idx);
        }
    }
    checkCollectionTaint(node) {
        const objectNode = node.childForFieldName('object');
        const nameNode = node.childForFieldName('name');
        const argsNode = node.childForFieldName('arguments');
        if (!objectNode || !nameNode || !argsNode)
            return;
        const methodName = getNodeText(nameNode, this.source);
        const collectionName = getNodeText(objectNode, this.source);
        if (methodName === 'put') {
            const args = argsNode.children.filter((c) => c.type !== '(' && c.type !== ')' && c.type !== ',');
            if (args.length >= 2) {
                const valueArg = args[1];
                if (this.isTaintedExpression(valueArg)) {
                    const keyValue = this.evaluateExpression(args[0]);
                    const keyStr = isKnown(keyValue) && keyValue.type === 'string'
                        ? String(keyValue.value)
                        : '*';
                    if (!this.taintedCollections.has(collectionName)) {
                        this.taintedCollections.set(collectionName, new Set());
                    }
                    this.taintedCollections.get(collectionName).add(keyStr);
                    // Sprint 8 #62: also mark the map variable itself as tainted so that
                    // downstream `map.get(k)` reads at sinks are detected by
                    // detectCollectionFlows (which checks taintedVars by container name).
                    const scopedCollection = this.currentMethod ? `${this.currentMethod}:${collectionName}` : collectionName;
                    this.tainted.add(scopedCollection);
                    this.tainted.add(collectionName);
                }
            }
        }
        // Sprint 8 #62: StringBuilder / StringBuffer append/insert taint propagation.
        // When tainted data is appended to a builder, mark the builder variable as
        // tainted so that `sb.toString()` at sinks is detected by detectCollectionFlows.
        if (methodName === 'append' || methodName === 'insert') {
            const args = argsNode.children.filter((c) => c.type !== '(' && c.type !== ')' && c.type !== ',');
            // For append the value is arg[0]; for insert(int offset, value) the value is arg[1].
            const valueArg = methodName === 'insert' && args.length >= 2 ? args[1] : args[0];
            if (valueArg && this.isTaintedExpression(valueArg)) {
                const scopedCollection = this.currentMethod ? `${this.currentMethod}:${collectionName}` : collectionName;
                this.tainted.add(scopedCollection);
                this.tainted.add(collectionName);
            }
        }
        if (methodName === 'add' || methodName === 'addLast') {
            const args = argsNode.children.filter((c) => c.type !== '(' && c.type !== ')' && c.type !== ',');
            if (args.length >= 1) {
                if (!this.listElements.has(collectionName)) {
                    this.listElements.set(collectionName, []);
                }
                const list = this.listElements.get(collectionName);
                const valueArg = args[0];
                let isTainted = false;
                if (valueArg.type === 'identifier') {
                    const varName = getNodeText(valueArg, this.source);
                    // Check both scoped and unscoped name for taint
                    const scopedName = this.currentMethod ? `${this.currentMethod}:${varName}` : varName;
                    isTainted = this.tainted.has(scopedName) || this.tainted.has(varName);
                    list.push(isTainted ? varName : null);
                }
                else if (this.isTaintedExpression(valueArg)) {
                    list.push('__TAINTED__');
                    isTainted = true;
                }
                else {
                    list.push(null);
                }
                if (isTainted) {
                    this.markJavaCollectionTainted(collectionName);
                }
            }
        }
        // Handle addAll() - copy all elements from source collection to target
        if (methodName === 'addAll') {
            const args = argsNode.children.filter((c) => c.type !== '(' && c.type !== ')' && c.type !== ',');
            if (args.length >= 1) {
                const sourceArg = args[0];
                if (sourceArg.type === 'identifier') {
                    const sourceName = getNodeText(sourceArg, this.source);
                    const sourceList = this.listElements.get(sourceName);
                    if (sourceList && sourceList.length > 0) {
                        if (!this.listElements.has(collectionName)) {
                            this.listElements.set(collectionName, []);
                        }
                        const targetList = this.listElements.get(collectionName);
                        targetList.push(...sourceList);
                        if (sourceList.some(e => {
                            if (e === null)
                                return false;
                            if (e === '__TAINTED__')
                                return true;
                            const scopedE = this.currentMethod ? `${this.currentMethod}:${e}` : e;
                            return this.tainted.has(e) || this.tainted.has(scopedE);
                        })) {
                            this.markJavaCollectionTainted(collectionName);
                            this.listAddAllFromTainted.add(collectionName);
                        }
                    }
                    else if (this.isCollectionTainted(sourceName)) {
                        if (!this.listElements.has(collectionName)) {
                            this.listElements.set(collectionName, []);
                        }
                        this.listElements.get(collectionName).push('__TAINTED__');
                        this.markJavaCollectionTainted(collectionName);
                        this.listAddAllFromTainted.add(collectionName);
                    }
                }
                else if (this.isTaintedExpression(sourceArg)) {
                    if (!this.listElements.has(collectionName)) {
                        this.listElements.set(collectionName, []);
                    }
                    this.listElements.get(collectionName).push('__TAINTED__');
                    this.markJavaCollectionTainted(collectionName);
                    this.listAddAllFromTainted.add(collectionName);
                }
            }
        }
        // Handle putAll() - copy all entries from source map to target
        if (methodName === 'putAll') {
            const args = argsNode.children.filter((c) => c.type !== '(' && c.type !== ')' && c.type !== ',');
            if (args.length >= 1) {
                const sourceArg = args[0];
                if (sourceArg.type === 'identifier') {
                    const sourceName = getNodeText(sourceArg, this.source);
                    // Check if the source map has any tainted keys
                    const sourceTaintedKeys = this.taintedCollections.get(sourceName);
                    if (sourceTaintedKeys && sourceTaintedKeys.size > 0) {
                        if (!this.taintedCollections.has(collectionName)) {
                            this.taintedCollections.set(collectionName, new Set());
                        }
                        // Copy all tainted keys from source to target
                        for (const key of sourceTaintedKeys) {
                            this.taintedCollections.get(collectionName).add(key);
                        }
                    }
                    // Also check if source collection itself is tainted
                    if (this.isCollectionTainted(sourceName)) {
                        const scopedCollection = this.currentMethod ? `${this.currentMethod}:${collectionName}` : collectionName;
                        this.tainted.add(scopedCollection);
                    }
                }
                else if (this.isTaintedExpression(sourceArg)) {
                    if (!this.taintedCollections.has(collectionName)) {
                        this.taintedCollections.set(collectionName, new Set());
                    }
                    this.taintedCollections.get(collectionName).add('*');
                    const scopedCollection = this.currentMethod ? `${this.currentMethod}:${collectionName}` : collectionName;
                    this.tainted.add(scopedCollection);
                }
            }
        }
        if (methodName === 'addFirst') {
            const args = argsNode.children.filter((c) => c.type !== '(' && c.type !== ')' && c.type !== ',');
            if (args.length >= 1) {
                if (!this.listElements.has(collectionName)) {
                    this.listElements.set(collectionName, []);
                }
                const list = this.listElements.get(collectionName);
                const valueArg = args[0];
                if (valueArg.type === 'identifier') {
                    const varName = getNodeText(valueArg, this.source);
                    // Check both scoped and unscoped name for taint
                    const scopedName = this.currentMethod ? `${this.currentMethod}:${varName}` : varName;
                    const isTainted = this.tainted.has(scopedName) || this.tainted.has(varName);
                    list.unshift(isTainted ? varName : null);
                }
                else if (this.isTaintedExpression(valueArg)) {
                    list.unshift('__TAINTED__');
                }
                else {
                    list.unshift(null);
                }
            }
        }
        // retainAll() does NOT transfer taint - it only keeps elements that already exist in the target collection
        // c2.retainAll(c1) keeps only elements in c2 that are in c1 - the values come from c2, not c1
        // So if c2 has "abc" and c1 has tainted_value, c2 either has "abc" or is empty - never tainted
        if (methodName === 'retainAll') {
            // retainAll doesn't introduce taint, so we don't need to do anything
            // The target collection keeps its own (non-tainted) values
        }
        if (methodName === 'remove') {
            const args = argsNode.children.filter((c) => c.type !== '(' && c.type !== ')' && c.type !== ',');
            if (args.length >= 1 && this.listElements.has(collectionName)) {
                const list = this.listElements.get(collectionName);
                const indexValue = this.evaluateExpression(args[0]);
                if (isKnown(indexValue) && indexValue.type === 'int') {
                    const index = indexValue.value;
                    if (index >= 0 && index < list.length) {
                        list.splice(index, 1);
                    }
                }
            }
        }
    }
}
//# sourceMappingURL=propagator.js.map