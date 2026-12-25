/**
 * Call extractor - extracts method invocations
 */
import { findNodes, findAncestor, getNodeText, getNodesFromCache } from '../parser.js';
import { jsxElementRendersAnchor } from './jsx-link-components.js';
/**
 * Detect if the tree is JavaScript/TypeScript based on specific node patterns.
 * We check for the presence of call_expression nodes (JS) vs method_invocation (Java).
 */
function detectLanguageFromTree(tree, cache) {
    // Check for Rust-specific nodes
    const rustStructs = getNodesFromCache(tree.rootNode, 'struct_item', cache);
    const rustImpls = getNodesFromCache(tree.rootNode, 'impl_item', cache);
    const rustFunctions = getNodesFromCache(tree.rootNode, 'function_item', cache);
    const rustUseDecls = getNodesFromCache(tree.rootNode, 'use_declaration', cache);
    // Check for Python-specific nodes
    const pythonCalls = getNodesFromCache(tree.rootNode, 'call', cache);
    const pythonClasses = getNodesFromCache(tree.rootNode, 'class_definition', cache);
    const pythonFunctions = getNodesFromCache(tree.rootNode, 'function_definition', cache);
    // Check for JavaScript-specific nodes
    const callExpressions = getNodesFromCache(tree.rootNode, 'call_expression', cache);
    const arrowFunctions = getNodesFromCache(tree.rootNode, 'arrow_function', cache);
    // Check for Java-specific nodes
    const methodInvocations = getNodesFromCache(tree.rootNode, 'method_invocation', cache);
    const classDeclarations = getNodesFromCache(tree.rootNode, 'class_declaration', cache);
    // Count indicators for each language
    const rustIndicators = rustStructs.length + rustImpls.length + rustFunctions.length + rustUseDecls.length;
    const pythonIndicators = pythonCalls.length + pythonClasses.length + pythonFunctions.length;
    const jsIndicators = callExpressions.length + arrowFunctions.length;
    const javaIndicators = methodInvocations.length + classDeclarations.length;
    // Rust detection: has Rust-specific nodes
    if (rustIndicators > 0 && (rustStructs.length > 0 || rustImpls.length > 0 || rustFunctions.length > 0)) {
        return 'rust';
    }
    // Python detection: has 'call' nodes (not 'call_expression') and python class/function defs
    if (pythonCalls.length > 0 && (pythonClasses.length > 0 || pythonFunctions.length > 0) && methodInvocations.length === 0 && callExpressions.length === 0) {
        return 'python';
    }
    // If we have Java indicators and no/fewer JS indicators, it's Java
    // Java class declarations are a strong indicator
    if (classDeclarations.length > 0 && methodInvocations.length > 0) {
        return 'java';
    }
    // If we have call_expression but no method_invocation, it's JavaScript
    if (callExpressions.length > 0 && methodInvocations.length === 0) {
        return 'javascript';
    }
    // Default to Java for backwards compatibility
    return javaIndicators >= jsIndicators ? 'java' : 'javascript';
}
export function extractCalls(tree, cache, language, options = {}) {
    const calls = [];
    // Use language hint if provided, otherwise detect from tree
    const detectedLanguage = language ?? detectLanguageFromTree(tree, cache);
    const isJavaScript = detectedLanguage === 'javascript' || detectedLanguage === 'typescript' || detectedLanguage === 'tsx';
    const isPython = detectedLanguage === 'python';
    const isRust = detectedLanguage === 'rust';
    if (detectedLanguage === 'go') {
        return extractGoCalls(tree, cache);
    }
    if (detectedLanguage === 'bash') {
        return extractBashCalls(tree, cache);
    }
    if (isRust) {
        return extractRustCalls(tree, cache);
    }
    if (isPython) {
        return extractPythonCalls(tree, cache);
    }
    if (isJavaScript) {
        return extractJavaScriptCalls(tree, cache);
    }
    if (detectedLanguage === 'csharp') {
        return extractCSharpCalls(tree, cache);
    }
    // Build resolution context for Java
    const context = buildResolutionContext(tree, cache);
    // Find all method invocations
    const invocations = getNodesFromCache(tree.rootNode, 'method_invocation', cache);
    const typed = options.navigationTypes === true;
    const overloaded = options.overloadedMethodNames;
    for (const inv of invocations) {
        const info = extractCallInfo(inv, context, typed);
        if (!typed && overloaded?.has(info.method_name)) {
            const argsNode = inv.childForFieldName('arguments');
            if (argsNode)
                addArgumentTypes(argsNode, info.arguments);
        }
        calls.push(info);
    }
    // Find object creation expressions (constructor calls)
    const objectCreations = getNodesFromCache(tree.rootNode, 'object_creation_expression', cache);
    for (const creation of objectCreations) {
        const callInfo = extractObjectCreation(creation, context, typed);
        if (callInfo) {
            calls.push(callInfo);
        }
    }
    // Method references (`Foo::bar`, `this::f`, `Box::new`) are call sites too.
    for (const ref of getNodesFromCache(tree.rootNode, 'method_reference', cache)) {
        const callInfo = extractMethodReference(ref, context);
        if (callInfo)
            calls.push(callInfo);
    }
    // Explicit constructor invocations (`super(…)`, `this(…)`): navigation
    // only, so the default IR the SAST passes read is unchanged.
    if (typed) {
        for (const inv of getNodesFromCache(tree.rootNode, 'explicit_constructor_invocation', cache)) {
            const callInfo = extractExplicitConstructorInvocation(inv, context);
            if (callInfo)
                calls.push(callInfo);
        }
    }
    return calls;
}
/**
 * Extract all function/method calls from a JavaScript/TypeScript tree.
 */
/**
 * C# call extraction (Phase-0 spike — cognium-dev C#/.NET epic).
 *
 * Handles `invocation_expression` (`cmd.ExecuteReader()`) and
 * `object_creation_expression` (`new SqlCommand(q, conn)`). C# node/field shapes
 * differ from Java (invocation_expression.function → member_access_expression
 * with `name`/`expression` fields; argument_list wraps each arg in an `argument`
 * node), so this cannot reuse `extractCallInfo`. Resolution/type inference is
 * left null for the spike — sink matching keys on method name + receiver text.
 */
/**
 * Map local/field variable names → their simple type (cognium-dev C#/.NET
 * Phase-1). Enables class-scoped C# sinks (`BinaryFormatter.Deserialize`) to
 * match an instance receiver (`bf.Deserialize(s)`), which the receiver-text
 * match only covers for static calls. Type comes from the declaration
 * (`HttpClient c = …`) or, for `var`, from the `new T(…)` initializer.
 */
function buildCSharpReceiverTypeMap(tree, cache, scope) {
    const map = new Map();
    const nodesOf = (type) => scope ? scope.descendantsOfType(type).filter((n) => n !== null) : getNodesFromCache(tree.rootNode, type, cache);
    const simple = (t) => t.replace(/<[^>]*>/g, '').split('.').pop()?.trim() ?? t;
    // cognium-dev#542 — method/constructor parameters. A receiver is just as often a parameter as a
    // local — `void Bad(HttpRequest req, HttpResponse resp)` is the canonical
    // ASP.NET handler shape — and omitting them meant every receiver gate keyed on
    // a declared type silently failed for parameters. Locals below win on a name
    // clash, since an inner declaration shadows the parameter.
    for (const prm of nodesOf('parameter')) {
        const nameNode = prm.childForFieldName('name');
        const typeNode = prm.childForFieldName('type');
        if (nameNode?.type !== 'identifier' || !typeNode)
            continue;
        const t = getNodeText(typeNode);
        if (t && t !== 'var')
            map.set(getNodeText(nameNode), simple(t));
    }
    for (const vd of nodesOf('variable_declaration')) {
        const typeNode = vd.childForFieldName('type');
        const declaredType = typeNode ? getNodeText(typeNode) : null;
        for (let i = 0; i < vd.childCount; i++) {
            const decl = vd.child(i);
            if (!decl || decl.type !== 'variable_declarator')
                continue;
            const nameNode = decl.childForFieldName('name');
            if (nameNode?.type !== 'identifier')
                continue;
            let t = declaredType && declaredType !== 'var' ? declaredType : null;
            if (!t) {
                const oce = findFirstDescendant(decl, 'object_creation_expression');
                const oceType = oce?.childForFieldName('type');
                if (oceType)
                    t = getNodeText(oceType);
            }
            if (t && t !== 'var')
                map.set(getNodeText(nameNode), simple(t));
        }
    }
    return map;
}
/** First descendant of `node` with the given type (pre-order). */
function findFirstDescendant(node, type) {
    for (let i = 0; i < node.childCount; i++) {
        const c = node.child(i);
        if (!c)
            continue;
        if (c.type === type)
            return c;
        const found = findFirstDescendant(c, type);
        if (found)
            return found;
    }
    return null;
}
/**
 * Declared types that make a receiver an HTTP response. `HttpResponse` is
 * classic ASP.NET and ASP.NET Core; `HttpResponseBase` is the testable
 * abstraction MVC hands controllers.
 */
const CSHARP_RESPONSE_TYPES = new Set(['HttpResponse', 'HttpResponseBase']);
/** ADO.NET command-execution methods whose taint rides the receiver object. */
const CSHARP_COMMAND_EXECUTE_METHODS = new Set([
    'ExecuteScalar', 'ExecuteReader', 'ExecuteNonQuery',
    'ExecuteScalarAsync', 'ExecuteReaderAsync', 'ExecuteNonQueryAsync',
]);
/**
 * Flurl fluent HTTP methods (cognium-dev#275). Flurl extends `string`/`Url`, so
 * the request target is the RECEIVER — `userUrl.GetStringAsync()` — which the
 * arg-position sink model cannot address.
 *
 * These names collide with `HttpClient`'s (`client.GetStringAsync(url)`), where
 * the URL is already arg 0 and the receiver is an untainted client. Prepending
 * the receiver unconditionally would shift that URL to index 1 and silently
 * break every existing HttpClient SSRF detection. The two are disambiguated by
 * arity instead: the Flurl fluent form passes no URL argument, HttpClient always
 * does — so the receiver is only surfaced as arg 0 for a ZERO-argument call.
 *
 * Consequence: body-carrying Flurl verbs (`url.PostJsonAsync(dto)`,
 * `url.DownloadFileAsync(dir)`) are NOT covered — they pass an argument, so the
 * guard skips them. Covering those needs real receiver-type resolution to tell a
 * `Url`/`string` receiver from an `HttpClient` one; listing their names here
 * without it would only add entries the guard can never reach.
 */
const CSHARP_RECEIVER_URL_METHODS = new Set([
    'GetAsync', 'PostAsync', 'PutAsync', 'PatchAsync', 'DeleteAsync', 'HeadAsync',
    'GetStringAsync', 'GetByteArrayAsync', 'GetStreamAsync', 'GetJsonAsync',
]);
/**
 * Receiver expressions that denote an ASP.NET header dictionary —
 * `Response.Headers`, `ctx.Response.Headers`, `req.Headers`. Used to normalize
 * `.Headers.Add(k, v)` / `.Headers[k] = v` onto the registered `AddHeader`
 * CRLF sink without registering the ubiquitous bare `Add`. (cognium-dev#275)
 */
const CSHARP_HEADER_RECEIVER_RE = /(^|\.)Headers$/;
/**
 * Bare method/type name for a C# node, with any generic type-argument list
 * stripped (cognium-dev#275).
 *
 * tree-sitter-c-sharp represents `conn.Query<User>(sql)` with a `generic_name`
 * in the `name` field, so `getNodeText` yields `"Query<User>"` — which matches
 * no registry entry, making EVERY generic C# call invisible to the sink matcher
 * (Dapper's `Query<T>`/`QueryAsync<T>`, `Deserialize<T>`, `GetService<T>`, …).
 * Taking the identifier child restores the bare name the registry keys on.
 */
function csharpBareName(node) {
    if (node.type === 'generic_name') {
        const id = node.childForFieldName('name') ?? node.namedChild(0);
        if (id)
            return getNodeText(id);
    }
    return getNodeText(node);
}
/**
 * Simple type of `new T(...)`. `new BinaryFormatter().Deserialize(s)` has no
 * variable for the receiver-type map, so the creation expression itself is
 * the type (#630).
 */
function csharpCreatedSimpleType(creation) {
    const typeNode = creation.childForFieldName('type');
    if (!typeNode)
        return null;
    const bare = csharpBareName(typeNode).replace(/<[^>]*>/g, '');
    const simple = bare.split('.').pop()?.trim() ?? '';
    return simple && simple !== 'var' ? simple : null;
}
function extractCSharpCalls(tree, cache) {
    const calls = [];
    const typeMap = buildCSharpReceiverTypeMap(tree, cache);
    // The file-wide map keeps one type per name, so `ProcessStartInfo proc` in one
    // method hides `Process proc` in another. For a receiver check, look at the
    // declarations of the method that holds the call first, then the file-wide map
    // (fields, members declared outside any method).
    const methodTypeMaps = new Map();
    const csharpReceiverTypeAt = (inv, name) => {
        let n = inv.parent;
        while (n && n.type !== 'method_declaration' && n.type !== 'constructor_declaration' &&
            n.type !== 'local_function_statement' && n.type !== 'accessor_declaration')
            n = n.parent;
        if (!n)
            return typeMap.get(name);
        let scoped = methodTypeMaps.get(n.id);
        if (!scoped) {
            scoped = buildCSharpReceiverTypeMap(tree, cache, n);
            methodTypeMaps.set(n.id, scoped);
        }
        return scoped.get(name) ?? typeMap.get(name);
    };
    const invocations = getNodesFromCache(tree.rootNode, 'invocation_expression', cache);
    for (const inv of invocations) {
        const fn = inv.childForFieldName('function');
        let methodName = 'unknown';
        let receiver = null;
        let receiverTypeFromCreation = null;
        if (fn?.type === 'member_access_expression') {
            const nameNode = fn.childForFieldName('name');
            const exprNode = fn.childForFieldName('expression');
            methodName = nameNode ? csharpBareName(nameNode) : 'unknown';
            receiver = exprNode ? getNodeText(exprNode) : null;
            if (exprNode?.type === 'object_creation_expression') {
                receiverTypeFromCreation = csharpCreatedSimpleType(exprNode);
            }
        }
        else if (fn) {
            methodName = csharpBareName(fn);
        }
        const argsNode = inv.childForFieldName('arguments');
        let args = argsNode ? extractCSharpArguments(argsNode) : [];
        // ADO.NET `Execute*()` carries taint via the RECEIVER (a SqlCommand whose
        // CommandText was set from tainted data), not an argument. Surface the
        // receiver as arg[0] so the arg-based flow scan can match a tainted command
        // object (cognium-dev#271 — the canonical `cmd.CommandText=…; cmd.Execute*()`
        // Juliet shape). The command-object taint is seeded in taint-propagation.
        if (receiver && CSHARP_COMMAND_EXECUTE_METHODS.has(methodName)) {
            args = [{ position: 0, expression: receiver, variable: receiver, literal: null, value: null }, ...args];
        }
        // cognium-dev#594: `proc.Start()` takes no argument; the executable rides the
        // `Process` object (`proc.StartInfo.FileName = tainted`, seeded in
        // taint-propagation). Surface the receiver as arg[0], as for `Execute*()`
        // above. Gated on the receiver being a declared `Process` so `Stopwatch`,
        // `Timer` and `Thread` `Start()` calls are untouched.
        if (receiver && methodName === 'Start' && args.length === 0 && csharpReceiverTypeAt(inv, receiver) === 'Process') {
            args = [{ position: 0, expression: receiver, variable: receiver, literal: null, value: null }];
        }
        // `Response.Headers.Add(name, value)` is the ASP.NET Core response-header
        // writer, but a bare `Add` is far too common to register as a CRLF sink
        // (List.Add, Dictionary.Add, …). Normalize the header-dictionary form to the
        // already-registered `AddHeader` name instead, gated on the receiver
        // expression ending in `.Headers`, so the existing arg-1 crlf sink matches
        // and nothing else named `Add` is touched. (cognium-dev#275)
        if (methodName === 'Add' && receiver && CSHARP_HEADER_RECEIVER_RE.test(receiver)) {
            methodName = 'AddHeader';
        }
        // Flurl fluent form only — see CSHARP_RECEIVER_URL_METHODS. The arity guard
        // is what keeps `client.GetStringAsync(url)` (HttpClient) untouched.
        if (receiver && args.length === 0 && CSHARP_RECEIVER_URL_METHODS.has(methodName)) {
            args = [{ position: 0, expression: receiver, variable: receiver, literal: null, value: null }];
        }
        calls.push({
            method_name: methodName,
            receiver,
            receiver_type: receiverTypeFromCreation ?? (receiver ? (csharpReceiverTypeAt(inv, receiver) ?? null) : null),
            receiver_type_fqn: null,
            arguments: args,
            location: { line: inv.startPosition.row + 1, column: inv.startPosition.column },
            in_method: findEnclosingMethod(inv),
        });
    }
    const objectCreations = getNodesFromCache(tree.rootNode, 'object_creation_expression', cache);
    for (const creation of objectCreations) {
        const typeNode = creation.childForFieldName('type');
        const argsNode = creation.childForFieldName('arguments');
        calls.push({
            method_name: typeNode ? csharpBareName(typeNode) : 'unknown',
            receiver: null,
            receiver_type: null,
            receiver_type_fqn: null,
            arguments: argsNode ? extractCSharpArguments(argsNode) : [],
            location: { line: creation.startPosition.row + 1, column: creation.startPosition.column },
            in_method: findEnclosingMethod(creation),
            is_constructor: true,
        });
    }
    // C# property-assignment sinks emitted as synthetic calls (mirrors the JS
    // `extractDomPropertyAssignmentSink` approach). ADO.NET builds a query via
    // `cmd.CommandText = "…" + tainted`, which the constructor-arg sink misses.
    // Emit `{ method_name: 'CommandText', receiver: cmd, arguments: [rhs] }` so
    // the registered `CommandText` sink matches and the taint var-scan connects a
    // tainted variable in the RHS. Config-loader registers CommandText (csharp).
    const assignments = getNodesFromCache(tree.rootNode, 'assignment_expression', cache);
    for (const asn of assignments) {
        const left = asn.childForFieldName('left');
        // `Response.Headers["X-Foo"] = tainted` — the indexer form of the header
        // write above. Emitted as `AddHeader(name, value)` so the same arg-1 crlf
        // sink matches. (cognium-dev#275)
        if (left?.type === 'element_access_expression') {
            const target = left.childForFieldName('expression');
            const right = asn.childForFieldName('right');
            if (!target || !right)
                continue;
            if (!CSHARP_HEADER_RECEIVER_RE.test(getNodeText(target)))
                continue;
            const subscript = left.childForFieldName('subscript') ?? left.namedChild(1);
            const rhsText = getNodeText(right);
            calls.push({
                method_name: 'AddHeader',
                receiver: getNodeText(target),
                receiver_type: null,
                receiver_type_fqn: null,
                arguments: [
                    {
                        position: 0,
                        expression: subscript ? getNodeText(subscript) : '',
                        variable: null,
                        literal: subscript ? getNodeText(subscript) : null,
                        value: null,
                    },
                    {
                        position: 1,
                        expression: rhsText,
                        variable: right.type === 'identifier' ? rhsText : null,
                        literal: right.type === 'string_literal' ? rhsText : null,
                        value: null,
                    },
                ],
                location: { line: asn.startPosition.row + 1, column: asn.startPosition.column },
                in_method: findEnclosingMethod(asn),
            });
            continue;
        }
        // cognium-dev#336 — inside an OBJECT INITIALIZER the assignment's left side
        // is a bare identifier, not a member access:
        //
        //   new HttpClient { BaseAddress = new Uri(input) }
        //     object_creation_expression
        //       initializer_expression
        //         assignment_expression   left = identifier 'BaseAddress'
        //
        // so the member-access branch below skipped it entirely. Surface it with
        // the CONSTRUCTED TYPE as the receiver, which is what the class-scoped
        // registry row needs to match.
        if (left?.type === 'identifier' && asn.parent?.type === 'initializer_expression') {
            const creation = asn.parent.parent;
            if (creation?.type !== 'object_creation_expression')
                continue;
            const ctorType = creation.childForFieldName('type');
            const right = asn.childForFieldName('right');
            if (!ctorType || !right)
                continue;
            const typeName = csharpBareName(ctorType);
            const rhsText = getNodeText(right);
            calls.push({
                method_name: getNodeText(left),
                receiver: typeName,
                receiver_type: typeName,
                receiver_type_fqn: null,
                arguments: [{
                        position: 0,
                        expression: rhsText,
                        variable: right.type === 'identifier' ? rhsText : null,
                        literal: CSHARP_LITERAL_NODE_TYPES.has(right.type) ? rhsText : null,
                        value: null,
                    }],
                location: { line: asn.startPosition.row + 1, column: asn.startPosition.column },
                in_method: findEnclosingMethod(asn),
            });
            continue;
        }
        if (left?.type !== 'member_access_expression')
            continue;
        const nameNode = left.childForFieldName('name');
        if (!nameNode)
            continue;
        const propName = getNodeText(nameNode);
        const exprNode = left.childForFieldName('expression');
        // `CommandText` is distinctive to ADO.NET commands, so it fires classless.
        // `Filter` is a common property name, so it is class-gated to a resolved
        // `DirectorySearcher` receiver (cognium-ai#272 LDAP injection) — this keeps
        // the classless registry sink from over-matching unrelated `.Filter =`.
        if (propName === 'Filter') {
            const recv = exprNode ? getNodeText(exprNode) : null;
            const recvType = recv ? typeMap.get(recv) : undefined;
            if (recvType !== 'DirectorySearcher')
                continue;
        }
        else if (propName === 'StatusDescription') {
            // cognium-dev#503 (part 1) — `Response.StatusDescription = "Bad " + data`
            // writes attacker text into the status line (CWE-81). Receiver-gated to
            // a Response-shaped name so an unrelated `.StatusDescription =` on some
            // other type is not surfaced.
            const recv = exprNode ? getNodeText(exprNode) : '';
            const recvType = recv ? typeMap.get(recv) : undefined;
            // cognium-dev#542 — two ways to be a response: named like the ASP.NET
            // intrinsic (`Response`, `Context.Response`), which has no declaration to
            // resolve, or *declared* as one. Juliet names the parameter `resp`, so the
            // name test alone scored CWE-81 at 0/9 — the same defect #501 fixed on the
            // source side, where `HttpRequest req` was missed because it was not
            // spelled `Request`.
            if (!/(^|\.)(Response|HttpResponse|Context\.Response)$/.test(recv)
                && !(recvType && CSHARP_RESPONSE_TYPES.has(recvType)))
                continue;
        }
        else if (propName === 'BaseAddress') {
            // cognium-dev#336 — `new HttpClient { BaseAddress = new Uri(input) }`
            // hands the attacker the scheme, host and port of every relative request
            // on that client (CWE-918). Class-gated to a resolved HttpClient so an
            // unrelated `.BaseAddress =` is not surfaced.
            const recv = exprNode ? getNodeText(exprNode) : null;
            const recvType = recv ? typeMap.get(recv) : undefined;
            if (recvType !== 'HttpClient')
                continue;
        }
        else if (propName !== 'CommandText') {
            continue;
        }
        const right = asn.childForFieldName('right');
        if (!right)
            continue;
        const rhsText = getNodeText(right);
        calls.push({
            method_name: propName,
            receiver: exprNode ? getNodeText(exprNode) : null,
            receiver_type: null,
            receiver_type_fqn: null,
            arguments: [{
                    position: 0,
                    expression: rhsText,
                    variable: right.type === 'identifier' ? rhsText : null,
                    literal: right.type === 'string_literal' ? rhsText : null,
                    value: null,
                }],
            location: { line: asn.startPosition.row + 1, column: asn.startPosition.column },
            in_method: findEnclosingMethod(asn),
        });
    }
    // cognium-dev#340 — a C# CAST is not a call node, so `(MarkupString)html`
    // could not be reached by any registry row while `new MarkupString(html)`
    // could. The two are interchangeable in Blazor and the cast is the more
    // common of the pair, since `@((MarkupString)html)` in a `.razor` component
    // compiles from it. Emitted as a constructor-shaped call so the EXISTING
    // `{ method: 'MarkupString', class: 'constructor' }` row matches, which keeps
    // the taint engine in charge: a constant operand carries no taint and so
    // still reports nothing.
    //
    // Restricted to an allowlist rather than surfacing every cast: `(string)x`,
    // `(int)x` and friends are ubiquitous and must not become synthetic calls.
    const casts = getNodesFromCache(tree.rootNode, 'cast_expression', cache);
    for (const cast of casts) {
        const typeNode = cast.childForFieldName('type');
        const valueNode = cast.childForFieldName('value');
        if (!typeNode || !valueNode)
            continue;
        const typeName = csharpBareName(typeNode);
        if (!CSHARP_RAW_MARKUP_CAST_TYPES.has(typeName))
            continue;
        const valueText = getNodeText(valueNode);
        calls.push({
            method_name: typeName,
            receiver: null,
            receiver_type: null,
            receiver_type_fqn: null,
            arguments: [{
                    position: 0,
                    expression: valueText,
                    variable: valueNode.type === 'identifier' ? valueText : null,
                    literal: CSHARP_LITERAL_NODE_TYPES.has(valueNode.type) ? valueText : null,
                    value: null,
                }],
            location: { line: cast.startPosition.row + 1, column: cast.startPosition.column },
            in_method: findEnclosingMethod(cast),
            is_constructor: true,
        });
    }
    return calls;
}
/**
 * Cast target types whose cast renders its operand as raw markup, so the cast
 * is exactly as dangerous as the constructor. Deliberately tiny — see #340.
 */
const CSHARP_RAW_MARKUP_CAST_TYPES = new Set(['MarkupString']);
/** Extract args from a C# `argument_list` (each child is an `argument` wrapper). */
function extractCSharpArguments(argsNode) {
    const args = [];
    let position = 0;
    for (let i = 0; i < argsNode.childCount; i++) {
        const child = argsNode.child(i);
        if (!child || child.type !== 'argument')
            continue;
        // The argument's payload is its last named child (skips `ref`/`out`/`in` kws).
        let expr = null;
        for (let j = child.childCount - 1; j >= 0; j--) {
            const c = child.child(j);
            if (c && c.isNamed) {
                expr = c;
                break;
            }
        }
        const text = expr ? getNodeText(expr) : getNodeText(child);
        args.push({
            position: position++,
            expression: text,
            variable: expr?.type === 'identifier' ? text : null,
            literal: expr && CSHARP_LITERAL_NODE_TYPES.has(expr.type) ? text : null,
            value: null,
        });
    }
    return args;
}
/**
 * C# compile-time literal node types — cognium-dev#502.
 *
 * Only `string_literal` was recognised, so `null`, `true`, `42` and `'c'` all
 * came back with `literal: null` and were indistinguishable from a variable.
 * A sink taint-gated on that argument therefore registered: the measured case
 * is Juliet's `new SqlCommand(null, connection)` DB-setup helper, reported as
 * CWE-89 with a SQL argument that is literally `null` — 1,523 signatures over
 * the 10 scored CWE families once #502 gave those files a source.
 *
 * A compile-time constant cannot carry taint, so registering a sink on one is
 * always wrong; widening this removes false positives only.
 *
 * `interpolated_string_expression` is deliberately ABSENT: `$"SELECT {input}"`
 * interpolates and is the genuine C# injection shape.
 */
const CSHARP_LITERAL_NODE_TYPES = new Set([
    'string_literal',
    'verbatim_string_literal',
    'raw_string_literal',
    'character_literal',
    'integer_literal',
    'real_literal',
    'boolean_literal',
    'null_literal',
]);
function extractJavaScriptCalls(tree, cache) {
    const calls = [];
    // Build JS resolution context
    const context = buildJSResolutionContext(tree, cache);
    // Find all call expressions (function/method calls)
    const callExpressions = getNodesFromCache(tree.rootNode, 'call_expression', cache);
    for (const call of callExpressions) {
        const callInfo = extractJSCallInfo(call, context);
        if (callInfo) {
            calls.push(callInfo);
        }
    }
    // Find new expressions (constructor calls)
    const newExpressions = getNodesFromCache(tree.rootNode, 'new_expression', cache);
    for (const newExpr of newExpressions) {
        const callInfo = extractJSNewExpression(newExpr, context);
        if (callInfo) {
            calls.push(callInfo);
        }
    }
    // Find JSX attributes that act as XSS sinks (e.g. dangerouslySetInnerHTML).
    // The TSX/JSX grammar represents these as `jsx_attribute` nodes, not
    // `call_expression`. To let the taint matcher reuse the standard method-
    // call sink path, we emit a synthetic CallInfo per matching attribute.
    // (cognium-dev #68 — Phase D.1)
    const jsxAttributes = getNodesFromCache(tree.rootNode, 'jsx_attribute', cache);
    for (const attr of jsxAttributes) {
        const callInfo = extractJSXAttributeSink(attr) ?? extractJSXUrlAttributeSink(attr);
        if (callInfo) {
            calls.push(callInfo);
        }
    }
    // The same React prop written as an object key, outside JSX:
    // `React.createElement('div', { dangerouslySetInnerHTML: { __html: x } })`,
    // `jsx('div', { … })`, or a props object spread onto an element.
    if (tree.rootNode.text.includes('dangerouslySetInnerHTML')) {
        for (const pair of findNodes(tree.rootNode, 'pair')) {
            const callInfo = extractDangerouslySetInnerHTMLPropSink(pair);
            if (callInfo) {
                calls.push(callInfo);
            }
        }
    }
    // Find DOM property assignments that act as XSS sinks
    // (e.g. `el.innerHTML = userInput`). Same rationale as JSX attributes:
    // emit a synthetic CallInfo so the standard taint matcher path picks them
    // up via property-named sink entries. (cognium-dev #68 — Phase D.3)
    const assignments = getNodesFromCache(tree.rootNode, 'assignment_expression', cache);
    for (const assign of assignments) {
        const callInfo = extractDomPropertyAssignmentSink(assign);
        if (callInfo) {
            calls.push(callInfo);
        }
    }
    return calls;
}
/**
 * DOM properties whose assignment is an XSS sink. Keeping this list small
 * and explicit so we don't over-flag (the YAML config in
 * `configs/sinks/javascript_dom_xss.yaml` lists more, but most of those are
 * element-conditional and would need DOM-type tracking to flag without FPs).
 */
const DOM_XSS_ASSIGNMENT_PROPERTIES = new Set([
    'innerHTML',
    'outerHTML',
]);
/**
 * Emit a synthetic CallInfo for DOM property assignments that are XSS sinks.
 *
 * Matches `<obj>.<prop> = <expr>` where `<prop>` is in
 * `DOM_XSS_ASSIGNMENT_PROPERTIES`. The synthetic call has method=`<prop>`,
 * receiver=`<obj>` text, single argument=`<expr>`.
 */
function extractDomPropertyAssignmentSink(node) {
    const leftNode = node.childForFieldName('left');
    const rightNode = node.childForFieldName('right');
    if (!leftNode || !rightNode)
        return null;
    if (leftNode.type !== 'member_expression')
        return null;
    const propertyNode = leftNode.childForFieldName('property');
    const objectNode = leftNode.childForFieldName('object');
    if (!propertyNode)
        return null;
    const propertyName = getNodeText(propertyNode);
    if (!DOM_XSS_ASSIGNMENT_PROPERTIES.has(propertyName))
        return null;
    const receiver = objectNode ? getNodeText(objectNode) : null;
    const expression = getNodeText(rightNode);
    const { variable, literal } = analyzeJSArgument(rightNode);
    const enclosingFunc = findJSEnclosingFunction(node);
    return {
        method_name: propertyName,
        receiver,
        arguments: [
            {
                position: 0,
                expression,
                variable,
                literal,
            },
        ],
        location: {
            line: node.startPosition.row + 1,
            column: node.startPosition.column,
        },
        in_method: enclosingFunc,
        resolved: true,
        resolution: {
            status: 'resolved',
            target: `DOM.${propertyName}`,
        },
    };
}
/**
 * Emit a synthetic CallInfo for JSX attributes that are known XSS sinks.
 *
 * Currently handles `dangerouslySetInnerHTML={{ __html: expr }}` on any JSX
 * element. The synthetic call has method `dangerouslySetInnerHTML`, no
 * receiver, and a single argument carrying the `__html` value expression.
 * The call sits where that value is written, which is a later line than the
 * attribute name when the object literal spans lines. The taint matcher then
 * catches the call via the `dangerouslySetInnerHTML` sink entry of the
 * JavaScript plugin.
 */
function extractJSXAttributeSink(attr) {
    // `jsx_attribute` has children: property_identifier '=' jsx_expression
    // Get the attribute name (first property_identifier child).
    let nameNode = null;
    for (let i = 0; i < attr.childCount; i++) {
        const child = attr.child(i);
        if (child && child.type === 'property_identifier') {
            nameNode = child;
            break;
        }
    }
    if (!nameNode)
        return null;
    const attrName = getNodeText(nameNode);
    if (attrName !== 'dangerouslySetInnerHTML')
        return null;
    // Find the `jsx_expression` value child (the `{{__html: x}}` part).
    let valueExpr = null;
    for (let i = 0; i < attr.childCount; i++) {
        const child = attr.child(i);
        if (child && child.type === 'jsx_expression') {
            valueExpr = child;
            break;
        }
    }
    if (!valueExpr)
        return null;
    // Inside the jsx_expression, find the inner `object` literal, then the
    // `pair` whose key is `__html`, then that pair's `value`.
    let htmlValue = null;
    for (let i = 0; i < valueExpr.childCount; i++) {
        const inner = valueExpr.child(i);
        if (!inner || inner.type !== 'object')
            continue;
        for (let j = 0; j < inner.childCount; j++) {
            const pair = inner.child(j);
            if (!pair || pair.type !== 'pair')
                continue;
            const keyNode = pair.childForFieldName('key');
            if (!keyNode)
                continue;
            const keyText = getNodeText(keyNode).replace(/^["']|["']$/g, '');
            if (keyText === '__html') {
                htmlValue = pair.childForFieldName('value');
                break;
            }
        }
        if (htmlValue)
            break;
    }
    // If the `__html` field wasn't found (or the prop was passed a spread/var
    // like `{...props}`), fall back to using the entire jsx_expression body
    // so the matcher still sees the data dependency.
    if (!htmlValue) {
        for (let i = 0; i < valueExpr.childCount; i++) {
            const inner = valueExpr.child(i);
            if (inner && inner.type !== '{' && inner.type !== '}') {
                htmlValue = inner;
                break;
            }
        }
    }
    if (!htmlValue)
        return null;
    return dangerouslySetInnerHTMLCall(attr, htmlValue);
}
/** The synthetic `dangerouslySetInnerHTML` sink call for the `__html` value `htmlValue`. */
function dangerouslySetInnerHTMLCall(owner, htmlValue) {
    const expression = getNodeText(htmlValue);
    const { variable, literal } = analyzeJSArgument(htmlValue);
    const enclosingFunc = findJSEnclosingFunction(owner);
    return {
        method_name: 'dangerouslySetInnerHTML',
        receiver: null,
        arguments: [
            {
                position: 0,
                expression,
                variable,
                literal,
            },
        ],
        location: {
            line: htmlValue.startPosition.row + 1,
            column: htmlValue.startPosition.column,
        },
        in_method: enclosingFunc,
        resolved: true,
        resolution: {
            status: 'resolved',
            target: 'react.dangerouslySetInnerHTML',
        },
    };
}
/**
 * `dangerouslySetInnerHTML: { __html: expr }` as a key of an object literal
 * (React props built without JSX). The `__html` value is the sink argument.
 */
function extractDangerouslySetInnerHTMLPropSink(pair) {
    const keyNode = pair.childForFieldName('key');
    if (!keyNode || getNodeText(keyNode).replace(/^["']|["']$/g, '') !== 'dangerouslySetInnerHTML')
        return null;
    const value = pair.childForFieldName('value');
    if (!value || value.type !== 'object')
        return null;
    for (let i = 0; i < value.namedChildCount; i++) {
        const inner = value.namedChild(i);
        if (!inner || inner.type !== 'pair')
            continue;
        const innerKey = inner.childForFieldName('key');
        if (!innerKey || getNodeText(innerKey).replace(/^["']|["']$/g, '') !== '__html')
            continue;
        const htmlValue = inner.childForFieldName('value');
        return htmlValue ? dangerouslySetInnerHTMLCall(pair, htmlValue) : null;
    }
    return null;
}
/**
 * JSX URL attributes that load or navigate to their value: an attacker who
 * controls it can supply a `javascript:` URL (CWE-79). Keyed by attribute,
 * then by the intrinsic (lower-case) element names it is a sink on.
 */
const JSX_URL_ATTRIBUTES = {
    href: new Set(['a']),
    src: new Set(['iframe', 'script']),
};
/**
 * Receiver type of the synthetic call for a JSX URL attribute; the `href` /
 * `src` sinks are registered on it so that no real `src()` / `href()` call
 * (`gulp.src(glob)`) matches them.
 */
export const JSX_URL_ATTRIBUTE_RECEIVER = 'JSXUrlAttribute';
/**
 * Emit a synthetic CallInfo for `href={expr}` on `<a>` (or a UI-library
 * component that renders one, jsx-link-components.ts) and `src={expr}` on
 * `<iframe>` / `<script>`. A quoted value (`href="/home"`) is a constant and
 * is skipped. The call sits on the line of the value expression.
 */
function extractJSXUrlAttributeSink(attr) {
    const nameNode = attr.namedChild(0);
    if (!nameNode || nameNode.type !== 'property_identifier')
        return null;
    const attrName = getNodeText(nameNode);
    const elements = JSX_URL_ATTRIBUTES[attrName];
    if (!elements)
        return null;
    const element = attr.parent;
    if (!element || (element.type !== 'jsx_opening_element' && element.type !== 'jsx_self_closing_element'))
        return null;
    const elementName = element.childForFieldName('name');
    if (!elementName)
        return null;
    // `<Button href={x}>` from reactstrap, MUI, react-bootstrap or `next/link` renders an `<a>`.
    if (!elements.has(getNodeText(elementName)) && !(attrName === 'href' && jsxElementRendersAnchor(element)))
        return null;
    let valueExpr = null;
    for (let i = 0; i < attr.childCount; i++) {
        const child = attr.child(i);
        if (child && child.type === 'jsx_expression') {
            valueExpr = child.namedChild(0);
            break;
        }
    }
    if (!valueExpr)
        return null;
    const { variable, literal } = analyzeJSArgument(valueExpr);
    if (literal !== null)
        return null;
    return {
        method_name: attrName,
        receiver: null,
        receiver_type: JSX_URL_ATTRIBUTE_RECEIVER,
        arguments: [
            {
                position: 0,
                expression: getNodeText(valueExpr),
                variable,
                literal,
            },
        ],
        location: {
            line: valueExpr.startPosition.row + 1,
            column: valueExpr.startPosition.column,
        },
        in_method: findJSEnclosingFunction(attr),
        resolved: true,
        resolution: {
            status: 'resolved',
            target: `react.${getNodeText(elementName)}.${attrName}`,
        },
    };
}
function buildJSResolutionContext(tree, cache) {
    const context = {
        functionNames: new Set(),
        variableTypes: new Map(),
        imports: new Map(),
    };
    // Collect function names
    const functions = getNodesFromCache(tree.rootNode, 'function_declaration', cache);
    for (const func of functions) {
        const nameNode = func.childForFieldName('name');
        if (nameNode) {
            context.functionNames.add(getNodeText(nameNode));
        }
    }
    // Collect arrow functions assigned to variables
    const varDecls = getNodesFromCache(tree.rootNode, 'variable_declaration', cache);
    const lexDecls = getNodesFromCache(tree.rootNode, 'lexical_declaration', cache);
    for (const decl of [...varDecls, ...lexDecls]) {
        const declarators = findNodes(decl, 'variable_declarator');
        for (const declarator of declarators) {
            const nameNode = declarator.childForFieldName('name');
            const valueNode = declarator.childForFieldName('value');
            if (nameNode && valueNode) {
                const name = getNodeText(nameNode);
                if (valueNode.type === 'arrow_function' || valueNode.type === 'function_expression') {
                    context.functionNames.add(name);
                }
            }
        }
    }
    // Collect imports
    const imports = getNodesFromCache(tree.rootNode, 'import_statement', cache);
    for (const imp of imports) {
        const text = getNodeText(imp);
        // Simple pattern matching for common import formats
        // import x from 'module' or const x = require('module')
        const fromMatch = text.match(/import\s+(\w+)\s+from\s+['"]([^'"]+)['"]/);
        if (fromMatch) {
            context.imports.set(fromMatch[1], fromMatch[2]);
        }
        const destructMatch = text.match(/import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"]/);
        if (destructMatch) {
            const names = destructMatch[1].split(',').map(n => n.trim().split(/\s+as\s+/).pop().trim());
            for (const name of names) {
                context.imports.set(name, destructMatch[2]);
            }
        }
        const namespaceMatch = text.match(/import\s+\*\s+as\s+(\w+)\s+from\s+['"]([^'"]+)['"]/);
        if (namespaceMatch && JS_FS_MODULES.has(namespaceMatch[2])) {
            context.imports.set(namespaceMatch[1], namespaceMatch[2]);
        }
    }
    // CommonJS bindings of the Node file-system module (`const fsp =
    // require('fs/promises')`, `const { readFile } = require('node:fs/promises')`,
    // `const fsp = require('fs').promises`), so their calls resolve like the
    // ES imports above.
    for (const decl of [...varDecls, ...lexDecls]) {
        for (const declarator of findNodes(decl, 'variable_declarator')) {
            const nameNode = declarator.childForFieldName('name');
            const valueNode = declarator.childForFieldName('value');
            if (!nameNode || !valueNode)
                continue;
            const req = /^require\(\s*['"]([^'"]+)['"]\s*\)(\.promises)?$/.exec(getNodeText(valueNode).replace(/\s+/g, ''));
            if (!req || !JS_FS_MODULES.has(req[1]))
                continue;
            if (nameNode.type === 'identifier') {
                context.imports.set(getNodeText(nameNode), req[1]);
            }
            else if (nameNode.type === 'object_pattern') {
                for (const m of getNodeText(nameNode).slice(1, -1).split(',')) {
                    const local = m.split(':').pop().split('=')[0].trim();
                    if (/^[A-Za-z_$][\w$]*$/.test(local))
                        context.imports.set(local, req[1]);
                }
            }
        }
    }
    return context;
}
/**
 * The Node file-system module specifiers. A call on (or imported from) any of
 * them resolves to `fs.<method>`, the class the `fs` sink rows are keyed on.
 */
const JS_FS_MODULES = new Set(['fs', 'node:fs', 'fs/promises', 'node:fs/promises']);
/**
 * Extract call information from a JS call_expression node.
 */
function extractJSCallInfo(node, context) {
    const functionNode = node.childForFieldName('function');
    if (!functionNode)
        return null;
    let methodName;
    let receiver = null;
    if (functionNode.type === 'member_expression') {
        // Method call: obj.method() or obj.prop.method()
        const objectNode = functionNode.childForFieldName('object');
        const propertyNode = functionNode.childForFieldName('property');
        if (!propertyNode)
            return null;
        methodName = getNodeText(propertyNode);
        receiver = objectNode ? getNodeText(objectNode) : null;
    }
    else if (functionNode.type === 'identifier') {
        // Direct function call: func()
        methodName = getNodeText(functionNode);
    }
    else {
        // Complex expression like (getFunc())()
        methodName = getNodeText(functionNode);
    }
    // Get arguments
    const argsNode = node.childForFieldName('arguments');
    const args = argsNode ? extractJSArguments(argsNode) : [];
    // Find enclosing function
    const enclosingFunc = findJSEnclosingFunction(node);
    // Resolve the call
    const { resolved, resolution } = resolveJSCall(methodName, receiver, context);
    return {
        method_name: methodName,
        receiver,
        arguments: args,
        location: {
            line: node.startPosition.row + 1,
            column: node.startPosition.column,
        },
        in_method: enclosingFunc,
        resolved,
        resolution,
    };
}
/**
 * Extract call information from a JS new_expression (constructor call).
 */
function extractJSNewExpression(node, context) {
    const constructorNode = node.childForFieldName('constructor');
    if (!constructorNode)
        return null;
    const typeName = getNodeText(constructorNode);
    // Get arguments
    const argsNode = node.childForFieldName('arguments');
    const args = argsNode ? extractJSArguments(argsNode) : [];
    // Find enclosing function
    const enclosingFunc = findJSEnclosingFunction(node);
    return {
        method_name: typeName,
        receiver: null,
        arguments: args,
        location: {
            line: node.startPosition.row + 1,
            column: node.startPosition.column,
        },
        in_method: enclosingFunc,
        resolved: true,
        resolution: {
            status: 'resolved',
            target: `${typeName}.<init>`,
        },
    };
}
/**
 * Extract arguments from a JS arguments node.
 */
function extractJSArguments(argsNode) {
    const args = [];
    let position = 0;
    for (let i = 0; i < argsNode.childCount; i++) {
        const child = argsNode.child(i);
        if (!child)
            continue;
        // Skip parentheses and commas
        if (child.type === '(' || child.type === ')' || child.type === ',') {
            continue;
        }
        const expression = getNodeText(child);
        const { variable, literal } = analyzeJSArgument(child);
        args.push({
            position,
            expression,
            variable,
            literal,
        });
        position++;
    }
    return args;
}
/**
 * Analyze a JS argument to extract variable name or literal value.
 */
function analyzeJSArgument(node) {
    // Check if it's a simple identifier (variable reference)
    if (node.type === 'identifier') {
        return { variable: getNodeText(node), literal: null };
    }
    // Check if it's a member expression (e.g., req.params.id)
    if (node.type === 'member_expression') {
        return { variable: getNodeText(node), literal: null };
    }
    // Check if it's a template string with interpolations (e.g., `hello ${name}`)
    // These are NOT safe literals — the interpolated expression may carry tainted data.
    if (node.type === 'template_string') {
        for (let i = 0; i < node.childCount; i++) {
            const child = node.child(i);
            if (child && child.type === 'template_substitution') {
                // Find the primary variable in the interpolation
                const identifier = findPrimaryIdentifier(child);
                if (identifier) {
                    return { variable: identifier, literal: null };
                }
                return { variable: null, literal: null };
            }
        }
        // Plain template string with no interpolations — treat as literal
        return { variable: null, literal: extractJSLiteralValue(node) };
    }
    // Check if it's a literal
    if (isJSLiteral(node)) {
        return { variable: null, literal: extractJSLiteralValue(node) };
    }
    // For complex expressions, try to find the primary variable
    const identifier = findPrimaryIdentifier(node);
    if (identifier) {
        return { variable: identifier, literal: null };
    }
    return { variable: null, literal: null };
}
/**
 * Check if a node represents a JS literal value.
 */
function isJSLiteral(node) {
    const literalTypes = new Set([
        'string',
        'template_string',
        'number',
        'true',
        'false',
        'null',
        'undefined',
    ]);
    return literalTypes.has(node.type);
}
/**
 * Extract the value from a JS literal node.
 */
function extractJSLiteralValue(node) {
    const text = getNodeText(node);
    // Remove quotes from string literals
    if (node.type === 'string') {
        return text.slice(1, -1);
    }
    return text;
}
/**
 * Find the name of the enclosing function in JS.
 */
function findJSEnclosingFunction(node) {
    let current = node.parent;
    while (current) {
        if (current.type === 'function_declaration') {
            const nameNode = current.childForFieldName('name');
            if (nameNode) {
                return getNodeText(nameNode);
            }
        }
        if (current.type === 'method_definition') {
            const nameNode = current.childForFieldName('name');
            if (nameNode) {
                return getNodeText(nameNode);
            }
        }
        if (current.type === 'variable_declarator') {
            // Arrow function assigned to variable
            const valueNode = current.childForFieldName('value');
            if (valueNode && (valueNode.type === 'arrow_function' || valueNode.type === 'function_expression')) {
                const nameNode = current.childForFieldName('name');
                if (nameNode) {
                    return getNodeText(nameNode);
                }
            }
        }
        // A function a module exports under a key (`exports.fn = …`,
        // `module.exports = { fn: … }`, `export default function …`): the
        // types extractor records it as a `<module>` method of that name.
        if (current.type === 'arrow_function' || current.type === 'function_expression') {
            const exported = jsExportedFunctionName(current);
            if (exported)
                return exported;
        }
        // Express route handler pattern: app.get('/path', (req, res) => { ... })
        if (current.type === 'arrow_function' || current.type === 'function_expression') {
            const parent = current.parent;
            if (parent?.type === 'arguments') {
                const callExpr = parent.parent;
                if (callExpr?.type === 'call_expression') {
                    const funcNode = callExpr.childForFieldName('function');
                    if (funcNode?.type === 'member_expression') {
                        const propNode = funcNode.childForFieldName('property');
                        if (propNode) {
                            // Return route handler name like "get" or "post"
                            return getNodeText(propNode) + '_handler';
                        }
                    }
                }
            }
        }
        current = current.parent;
    }
    return null;
}
/** `exports` or `module.exports`. */
function isJSExportsObject(node) {
    if (!node)
        return false;
    if (node.type === 'identifier')
        return getNodeText(node) === 'exports';
    return node.type === 'member_expression' && getNodeText(node).replace(/\s+/g, '') === 'module.exports';
}
/** True when `node` is a statement directly in the program. */
function isTopLevelStatement(node) {
    return node?.parent?.type === 'program';
}
/**
 * The name a module exports the function `fn` under, matching the
 * `<module>` methods the types extractor records for exported functions;
 * null when `fn` is not exported that way.
 */
function jsExportedFunctionName(fn) {
    const ownName = () => {
        const n = fn.childForFieldName('name');
        return n ? getNodeText(n) : 'default';
    };
    const keyName = (key) => {
        if (!key)
            return null;
        if (key.type === 'property_identifier' || key.type === 'identifier')
            return getNodeText(key);
        const m = key.type === 'string' ? /^(['"])([A-Za-z_$][\w$]*)\1$/.exec(getNodeText(key)) : null;
        return m ? m[2] : null;
    };
    /** The object is `module.exports = { … }` or `export default { … }` at the top level. */
    const exportedObject = (obj) => {
        const p = obj?.parent;
        if (!p)
            return false;
        if (p.type === 'export_statement')
            return isTopLevelStatement(p);
        return p.type === 'assignment_expression'
            && p.childForFieldName('right')?.id === obj?.id
            && isJSExportsObject(p.childForFieldName('left'))
            && getNodeText(p.childForFieldName('left')).replace(/\s+/g, '') === 'module.exports'
            && p.parent?.type === 'expression_statement' && isTopLevelStatement(p.parent);
    };
    const parent = fn.parent;
    if (!parent)
        return null;
    if (parent.type === 'export_statement')
        return isTopLevelStatement(parent) ? ownName() : null;
    if (parent.type === 'pair') {
        return parent.childForFieldName('value')?.id === fn.id && exportedObject(parent.parent)
            ? keyName(parent.childForFieldName('key'))
            : null;
    }
    if (parent.type !== 'assignment_expression' || parent.childForFieldName('right')?.id !== fn.id)
        return null;
    if (parent.parent?.type !== 'expression_statement' || !isTopLevelStatement(parent.parent))
        return null;
    const left = parent.childForFieldName('left');
    if (left?.type !== 'member_expression')
        return null;
    if (getNodeText(left).replace(/\s+/g, '') === 'module.exports')
        return ownName();
    return isJSExportsObject(left.childForFieldName('object')) ? keyName(left.childForFieldName('property')) : null;
}
/**
 * Resolve a JS function/method call to determine its target.
 */
function resolveJSCall(methodName, receiver, context) {
    // No receiver - might be a local function or global
    if (!receiver) {
        if (context.functionNames.has(methodName)) {
            return {
                resolved: true,
                resolution: {
                    status: 'resolved',
                    target: methodName,
                },
            };
        }
        // `import { readFile } from 'fs/promises'; readFile(p)`
        if (JS_FS_MODULES.has(context.imports.get(methodName) ?? '')) {
            return { resolved: true, resolution: { status: 'resolved', target: `fs.${methodName}` } };
        }
        // Built-in globals
        const builtins = new Set(['eval', 'setTimeout', 'setInterval', 'fetch', 'require']);
        if (builtins.has(methodName)) {
            return {
                resolved: true,
                resolution: {
                    status: 'resolved',
                    target: methodName,
                },
            };
        }
        return {
            resolved: false,
            resolution: {
                status: 'external_method',
            },
        };
    }
    // Check common JS/Node.js patterns
    const jsTypeMappings = inferJSTypeFromReceiver(receiver);
    if (jsTypeMappings) {
        return {
            resolved: true,
            resolution: {
                status: 'resolved',
                target: `${jsTypeMappings}.${methodName}`,
            },
        };
    }
    // Check if receiver is an imported module
    const baseReceiver = receiver.split('.')[0];
    const moduleName = context.imports.get(baseReceiver);
    if (moduleName) {
        return {
            resolved: true,
            resolution: {
                status: 'resolved',
                target: `${JS_FS_MODULES.has(moduleName) ? 'fs' : moduleName}.${methodName}`,
            },
        };
    }
    return {
        resolved: false,
        resolution: {
            status: 'external_method',
        },
    };
}
/**
 * Infer type from JS receiver name patterns.
 */
function inferJSTypeFromReceiver(receiver) {
    const patterns = {
        // Express
        req: 'Request',
        request: 'Request',
        res: 'Response',
        response: 'Response',
        app: 'Express',
        router: 'Router',
        // Node.js built-ins
        fs: 'fs',
        path: 'path',
        http: 'http',
        https: 'https',
        child_process: 'child_process',
        crypto: 'crypto',
        os: 'os',
        // Database
        db: 'Connection',
        connection: 'Connection',
        pool: 'Pool',
        client: 'Client',
        // Common patterns
        console: 'console',
        process: 'process',
        Buffer: 'Buffer',
        JSON: 'JSON',
        Math: 'Math',
        Object: 'Object',
        Array: 'Array',
        String: 'String',
        Promise: 'Promise',
    };
    // Check exact match first
    if (patterns[receiver]) {
        return patterns[receiver];
    }
    // Check base of member expression (e.g., req.params -> req)
    const base = receiver.split('.')[0];
    if (patterns[base]) {
        return patterns[base];
    }
    return null;
}
/**
 * Build context for method resolution.
 */
function buildResolutionContext(tree, cache) {
    const context = {
        className: null,
        packageName: null,
        methodNames: new Set(),
        fieldTypes: new Map(),
        localVarTypes: new Map(),
        paramTypes: new Map(),
        imports: new Map(),
        wildcardImports: [],
    };
    // Find package declaration (java grammar: `package_declaration`)
    const packages = getNodesFromCache(tree.rootNode, 'package_declaration', cache);
    if (packages.length > 0) {
        const text = getNodeText(packages[0]);
        const match = text.match(/package\s+([a-zA-Z0-9_.]+)/);
        if (match) {
            context.packageName = match[1];
        }
    }
    // Find class name
    const classes = getNodesFromCache(tree.rootNode, 'class_declaration', cache);
    if (classes.length > 0) {
        const nameNode = classes[0].childForFieldName('name');
        if (nameNode) {
            context.className = getNodeText(nameNode);
        }
    }
    // Collect method names + parameter types from the class
    const methods = getNodesFromCache(tree.rootNode, 'method_declaration', cache);
    for (const method of methods) {
        const nameNode = method.childForFieldName('name');
        if (nameNode) {
            context.methodNames.add(getNodeText(nameNode));
        }
        const paramsNode = method.childForFieldName('parameters');
        if (paramsNode) {
            collectParameterTypes(paramsNode, context.paramTypes);
        }
    }
    // Also collect parameters from constructors
    const constructors = getNodesFromCache(tree.rootNode, 'constructor_declaration', cache);
    for (const ctor of constructors) {
        const paramsNode = ctor.childForFieldName('parameters');
        if (paramsNode) {
            collectParameterTypes(paramsNode, context.paramTypes);
        }
    }
    // Collect field types
    const fields = getNodesFromCache(tree.rootNode, 'field_declaration', cache);
    for (const field of fields) {
        const typeNode = field.childForFieldName('type');
        const declarators = findNodes(field, 'variable_declarator');
        if (typeNode) {
            const typeName = getNodeText(typeNode);
            for (const decl of declarators) {
                const nameNode = decl.childForFieldName('name');
                if (nameNode) {
                    context.fieldTypes.set(getNodeText(nameNode), typeName);
                }
            }
        }
    }
    // Collect local variable types from all method bodies
    const localVarDecls = getNodesFromCache(tree.rootNode, 'local_variable_declaration', cache);
    for (const decl of localVarDecls) {
        const typeNode = decl.childForFieldName('type');
        const declarators = findNodes(decl, 'variable_declarator');
        if (typeNode) {
            const typeName = getNodeText(typeNode);
            for (const declarator of declarators) {
                const nameNode = declarator.childForFieldName('name');
                if (nameNode) {
                    let stored = typeName;
                    if (typeName === 'var') {
                        const valueNode = declarator.childForFieldName('value');
                        const inferred = valueNode ? javaStaticType(valueNode) : null;
                        if (inferred)
                            stored = stripGenerics(inferred);
                    }
                    context.localVarTypes.set(getNodeText(nameNode), stored);
                }
            }
        }
    }
    // cognium-dev#350 — try-with-resources declarations are ALSO local variables.
    //
    //   try (Connection c = …; Statement s = c.createStatement()) { s.executeQuery(q); }
    //
    // A resource is a `resource` node under `resource_specification`, and it holds
    // its type and name directly — there is no `variable_declarator` child — so
    // the loop above never sees it. Without an entry here the receiver type stays
    // `null`, the class-scoped `Statement.executeQuery` sink cannot match, and the
    // call degrades to the generic `external_taint_escape` fallback: the sink is
    // still reported, but as CWE-668 instead of CWE-89. That is the idiomatic JDBC
    // form and the shape most real Spring code uses.
    const resourceDecls = getNodesFromCache(tree.rootNode, 'resource', cache);
    for (const res of resourceDecls) {
        const typeNode = res.childForFieldName('type');
        const nameNode = res.childForFieldName('name');
        if (typeNode && nameNode) {
            context.localVarTypes.set(getNodeText(nameNode), getNodeText(typeNode));
        }
    }
    // Collect imports — map simple class name to FQN
    const imports = getNodesFromCache(tree.rootNode, 'import_declaration', cache);
    for (const imp of imports) {
        const text = getNodeText(imp);
        // Match `import [static] some.qualified.Name;` (with optional trailing `.*`)
        const match = text.match(/import\s+(?:static\s+)?([a-zA-Z0-9_.]+)(\.\*)?/);
        if (!match)
            continue;
        const fqn = match[1];
        const isWildcard = match[2] === '.*';
        if (isWildcard) {
            context.wildcardImports.push(fqn);
        }
        else {
            const parts = fqn.split('.');
            const simple = parts[parts.length - 1];
            context.imports.set(simple, fqn);
        }
    }
    return context;
}
/**
 * Collect `paramName → typeName` from a `formal_parameters` node.
 * Handles formal_parameter and spread_parameter; receiver_parameter (Java
 * inner-class `this` reference) is skipped because it has no `name`.
 */
function collectParameterTypes(paramsNode, out) {
    for (let i = 0; i < paramsNode.childCount; i++) {
        const child = paramsNode.child(i);
        if (!child)
            continue;
        if (child.type !== 'formal_parameter' && child.type !== 'spread_parameter') {
            continue;
        }
        const typeNode = child.childForFieldName('type');
        const nameNode = child.childForFieldName('name');
        if (typeNode && nameNode) {
            out.set(getNodeText(nameNode), getNodeText(typeNode));
        }
    }
}
/**
 * Strip generic parameters from a Java type expression.
 * `List<String>` → `List`, `Map<String, User>` → `Map`, `User` → `User`.
 */
function stripGenerics(type) {
    const ltIdx = type.indexOf('<');
    return ltIdx === -1 ? type : type.substring(0, ltIdx);
}
/**
 * Resolve a declared type from a field, local, or parameter. When the
 * declaration uses a fully-qualified name (no import for `Logger`), keep the
 * FQN so class-scoped sink patterns (e.g. Log4j `Logger.info`) match.
 */
function resolveDeclaredJavaType(rawType, context) {
    const bare = stripGenerics(rawType.trim());
    if (bare.includes('.')) {
        const simple = bare.substring(bare.lastIndexOf('.') + 1);
        if (/^[A-Z][A-Za-z0-9_]*$/.test(simple)) {
            return { simpleName: simple, fqn: bare };
        }
    }
    return resolveFqn(bare, context);
}
/**
 * Resolve the receiver expression to its declared simple type and (if
 * available) fully-qualified name. Returns `{ simpleName: null, fqn: null }`
 * for receivers that cannot be statically resolved — dynamic dispatch,
 * complex chained expressions, and missing declarations all fall back to
 * the conservative null result so downstream consumers can choose their
 * own heuristic (substring matching, hierarchy walk, etc.).
 */
function resolveReceiverType(receiver, context) {
    if (!receiver)
        return { simpleName: null, fqn: null };
    // `this` and `this.field` — current class methods/fields
    if (receiver === 'this') {
        return resolveFqn(context.className, context);
    }
    if (receiver.startsWith('this.')) {
        const fieldName = receiver.substring('this.'.length);
        const fieldType = context.fieldTypes.get(fieldName);
        if (fieldType)
            return resolveDeclaredJavaType(fieldType, context);
        return { simpleName: null, fqn: null };
    }
    // `super` — defer; cannot determine parent class without hierarchy
    if (receiver === 'super')
        return { simpleName: null, fqn: null };
    // Constructor receiver: `new X(...)` or `new pkg.X(...)` — resolves to the
    // constructed class. Enables sink matching on inline receivers built via
    // `new Yaml().load(taint)` (#189 Sprint 92 SnakeYAML) or
    // `new ObjectMapper().readValue(taint)` (#189 Sprint 92 Jackson). Nested
    // constructor arguments are ignored — only the outer class name matters
    // for method-receiver resolution.
    const ctorMatch = receiver.match(/^new\s+([A-Za-z_$][\w$.]*)\s*[<(]/);
    if (ctorMatch) {
        const ctorClass = ctorMatch[1];
        if (ctorClass.includes('.')) {
            return resolveDeclaredJavaType(ctorClass, context);
        }
        const simple = ctorClass;
        return resolveFqn(simple, context);
    }
    // Local variable, parameter, or field declared in this file
    const declaredType = context.localVarTypes.get(receiver) ??
        context.paramTypes.get(receiver) ??
        context.fieldTypes.get(receiver);
    if (declaredType) {
        return resolveDeclaredJavaType(declaredType, context);
    }
    // Receiver starts with uppercase letter — likely a static class reference.
    // Strip dotted prefix (`com.example.Foo` → `Foo`) and look up imports.
    if (/^[A-Z]/.test(receiver)) {
        const simple = receiver.includes('.')
            ? receiver.substring(receiver.lastIndexOf('.') + 1)
            : receiver;
        if (/^[A-Z][A-Za-z0-9_]*$/.test(simple)) {
            return resolveFqn(simple, context);
        }
    }
    // Chained receiver: `<prefix>.<method>(...)` — resolve the return type via
    // the servlet/JAXP factory map so sink patterns keyed on the returned class
    // (e.g. `HttpSession.setAttribute` for trust_boundary, `DocumentBuilder.parse`
    // for xxe) match receivers built from chained factory calls like
    // `req.getSession().setAttribute(...)` (#117 Sprint 91) or
    // `DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(...)`
    // (#189 Sprint 92 JAXP factory chains).
    //
    // The prefix can itself be a chained call: recursion terminates on a bare
    // identifier (local var / param / field) or a static class reference. Each
    // step's return type is looked up in JAVA_CHAINED_FACTORY_RETURN_TYPES so
    // multi-level factory chains like `X.newInstance().newY()` resolve to Y.
    const chain = splitChainedReceiver(receiver);
    if (chain) {
        const prefixType = resolveReceiverType(chain.prefix, context);
        if (prefixType.simpleName) {
            const returnType = JAVA_CHAINED_FACTORY_RETURN_TYPES[prefixType.simpleName]?.[chain.methodName];
            if (returnType)
                return resolveFqn(returnType, context);
        }
    }
    return { simpleName: null, fqn: null };
}
/**
 * Split a chained receiver expression into `<prefix>.<methodName>(...)`.
 * Walks the string from the right to find the matching open-paren of the
 * outer call, then finds the last `.` before it to isolate the method name
 * and prefix expression. Returns `null` when the receiver is not a method
 * invocation shape (bare identifier, dotted class name, `this.field`, etc.).
 */
function splitChainedReceiver(receiver) {
    if (!receiver.endsWith(')'))
        return null;
    let depth = 0;
    let openIdx = -1;
    for (let i = receiver.length - 1; i >= 0; i--) {
        const c = receiver[i];
        if (c === ')')
            depth++;
        else if (c === '(') {
            depth--;
            if (depth === 0) {
                openIdx = i;
                break;
            }
        }
    }
    if (openIdx <= 0)
        return null;
    const beforeParen = receiver.substring(0, openIdx);
    const dotIdx = beforeParen.lastIndexOf('.');
    if (dotIdx <= 0)
        return null;
    const methodName = beforeParen.substring(dotIdx + 1).trim();
    if (!/^[A-Za-z_$][\w$]*$/.test(methodName))
        return null;
    const prefix = beforeParen.substring(0, dotIdx).trim();
    if (!prefix)
        return null;
    return { prefix, methodName };
}
/**
 * Chained factory-method return types for Java servlet / JAXP / JSP APIs.
 *
 * Keyed as `receiverType -> methodName -> returnType`. Used by
 * `resolveReceiverType` to pin the type of a receiver written as
 * `req.getSession().setAttribute(...)` so downstream sink matchers can
 * recognise `getSession()` as producing `HttpSession` and thus fire the
 * class-scoped `HttpSession.setAttribute` trust_boundary sink pattern.
 *
 * The `resolveReceiverType` walker is recursive (via `splitChainedReceiver`),
 * so multi-level chains like
 * `DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(...)`
 * resolve to `DocumentBuilder` and fire the class-scoped
 * `DocumentBuilder.parse` xxe sink pattern (#189 Sprint 92).
 *
 * Deliberately narrow: only well-known JDK factory APIs where the return
 * type is defined by the interface contract are listed. Application-level
 * factories (`someService.getFoo()`) are still unresolved.
 */
const JAVA_CHAINED_FACTORY_RETURN_TYPES = {
    // Servlet API (Sprint 91 / #117)
    HttpServletRequest: {
        getSession: 'HttpSession',
        getServletContext: 'ServletContext',
        getRequestDispatcher: 'RequestDispatcher',
    },
    HttpSession: {
        getServletContext: 'ServletContext',
    },
    ServletContext: {
        getRequestDispatcher: 'RequestDispatcher',
    },
    // JAXP DOM / SAX / XPath / Transformer / StAX factories (Sprint 92 / #189)
    DocumentBuilderFactory: {
        newInstance: 'DocumentBuilderFactory',
        newDocumentBuilder: 'DocumentBuilder',
    },
    SAXParserFactory: {
        newInstance: 'SAXParserFactory',
        newSAXParser: 'SAXParser',
    },
    SAXParser: {
        getXMLReader: 'XMLReader',
    },
    XPathFactory: {
        newInstance: 'XPathFactory',
        newXPath: 'XPath',
    },
    TransformerFactory: {
        newInstance: 'TransformerFactory',
        newTransformer: 'Transformer',
    },
    XMLInputFactory: {
        newInstance: 'XMLInputFactory',
        newFactory: 'XMLInputFactory',
        createXMLStreamReader: 'XMLStreamReader',
        createXMLEventReader: 'XMLEventReader',
    },
};
/**
 * Look up the FQN of a simple type name in the file's imports map.
 * Falls back to same-package resolution when the type was declared in
 * the file's package, or `null` when only wildcards / external types
 * exist (the simple name is still surfaced).
 */
function resolveFqn(simpleName, context) {
    if (!simpleName)
        return { simpleName: null, fqn: null };
    // Explicit import wins
    const importedFqn = context.imports.get(simpleName);
    if (importedFqn) {
        return { simpleName, fqn: importedFqn };
    }
    // Type declared in this file → use the file's package
    if (context.className === simpleName && context.packageName) {
        return { simpleName, fqn: `${context.packageName}.${simpleName}` };
    }
    // java.lang.* is implicitly imported
    if (JAVA_LANG_TYPES.has(simpleName)) {
        return { simpleName, fqn: `java.lang.${simpleName}` };
    }
    // Wildcard imports — cannot disambiguate, return simple name only
    return { simpleName, fqn: null };
}
/**
 * Common types from `java.lang` that are implicitly imported in every
 * compilation unit. Not exhaustive; kept to the subset most likely to
 * appear as call receivers (String, Object, Class, Thread, …) so we
 * can answer the FQN for the common cases without false-positive risk.
 */
const JAVA_LANG_TYPES = new Set([
    'String', 'StringBuilder', 'StringBuffer', 'Object', 'Class',
    'Integer', 'Long', 'Double', 'Float', 'Boolean', 'Character', 'Byte', 'Short',
    'Number', 'Math', 'System', 'Thread', 'Runnable', 'Throwable', 'Exception',
    'RuntimeException', 'Error', 'Process', 'ProcessBuilder',
    'Iterable', 'Comparable', 'CharSequence', 'Enum',
]);
/**
 * Extract call information from a method_invocation node.
 */
function extractCallInfo(node, context, typed = false) {
    // Get method name
    const nameNode = node.childForFieldName('name');
    const methodName = nameNode ? getNodeText(nameNode) : 'unknown';
    // Get receiver (object the method is called on)
    const objectNode = node.childForFieldName('object');
    const receiver = objectNode ? getNodeText(objectNode) : null;
    // Get arguments
    const argsNode = node.childForFieldName('arguments');
    const args = argsNode ? extractArguments(argsNode, typed) : [];
    // Find enclosing method
    const enclosingMethod = findEnclosingMethod(node);
    // Resolve the call
    const { resolved, resolution } = resolveMethodCall(methodName, receiver, context);
    // Resolve the receiver's declared type and FQN. For navigation, a plain
    // variable is looked up where it is used, so a lambda parameter or a name
    // two methods declare differently gets its own type, or none; the
    // file-wide table is the fallback for what no enclosing scope declares.
    let { simpleName, fqn } = resolveReceiverType(receiver, context);
    if (typed && objectNode?.type === 'identifier') {
        const scoped = lookupInScope(objectNode, getNodeText(objectNode));
        if (scoped === null)
            ({ simpleName, fqn } = { simpleName: null, fqn: null });
        else if (scoped !== undefined)
            ({ simpleName, fqn } = resolveFqn(stripGenerics(scoped), context));
    }
    return {
        method_name: methodName,
        receiver,
        receiver_type: simpleName,
        receiver_type_fqn: fqn,
        arguments: args,
        location: {
            line: node.startPosition.row + 1,
            column: node.startPosition.column,
        },
        in_method: enclosingMethod,
        resolved,
        resolution,
    };
}
/**
 * Extract call information from an object_creation_expression (new ...).
 */
function extractObjectCreation(node, context, typed = false) {
    // Get the type being instantiated
    const typeNode = node.childForFieldName('type');
    if (!typeNode)
        return null;
    const typeName = getNodeText(typeNode);
    // Get arguments
    const argsNode = node.childForFieldName('arguments');
    const args = argsNode ? extractArguments(argsNode, typed) : [];
    // Find enclosing method
    const enclosingMethod = findEnclosingMethod(node);
    // Constructor calls are always resolved (we know the class)
    const resolution = {
        status: 'resolved',
        target: `${typeName}.<init>`,
    };
    // For a constructor `new Foo(...)`, the call site already names the class —
    // surface that as receiver_type/receiver_type_fqn so downstream consumers
    // see consistent type info regardless of dispatch shape.
    const simpleType = stripGenerics(typeName);
    const { simpleName, fqn } = resolveFqn(simpleType, context);
    return {
        method_name: typeName, // Constructor name is the class name
        receiver: null,
        receiver_type: simpleName,
        receiver_type_fqn: fqn,
        arguments: args,
        location: {
            line: node.startPosition.row + 1,
            column: node.startPosition.column,
        },
        in_method: enclosingMethod,
        resolved: true,
        resolution,
    };
}
/**
 * A method reference as a call site, with its form (`CallInfo.reference_form`).
 * `X::m` and `super::m` are named and resolved like `X.m()` and `super.m()`;
 * `T::new` like `new T()`. Null for `T[]::new`, which creates an array.
 */
function extractMethodReference(node, context) {
    const target = node.namedChildren[0];
    if (!target)
        return null;
    const isNew = node.children.some(c => c?.type === 'new');
    if (isNew && target.type === 'array_type')
        return null;
    const location = { line: node.startPosition.row + 1, column: node.startPosition.column };
    const inMethod = findEnclosingMethod(node);
    const written = getNodeText(target);
    if (isNew) {
        const { simpleName, fqn } = resolveFqn(stripGenerics(written), context);
        return {
            method_name: written,
            receiver: null,
            receiver_type: simpleName,
            receiver_type_fqn: fqn,
            arguments: [],
            location,
            in_method: inMethod,
            reference_form: 'constructor',
            resolved: true,
            resolution: { status: 'resolved', target: `${written}.<init>` },
        };
    }
    const nameNode = node.namedChildren[node.namedChildCount - 1];
    if (!nameNode || nameNode.type !== 'identifier' || nameNode === target)
        return null;
    const methodName = getNodeText(nameNode);
    const { resolved, resolution } = resolveMethodCall(methodName, written, context);
    const { simpleName, fqn } = resolveReceiverType(stripGenerics(written), context);
    return {
        method_name: methodName,
        receiver: written,
        receiver_type: simpleName,
        receiver_type_fqn: fqn,
        arguments: [],
        location,
        in_method: inMethod,
        reference_form: target.type === 'super' ? 'super' : 'method',
        resolved,
        resolution,
    };
}
/** The Java declarations that name a type; the nesting path counts each one, as the type extractor's does. */
const JAVA_TYPE_DECLARATIONS = new Set(['class_declaration', 'interface_declaration', 'enum_declaration', 'record_declaration']);
/**
 * An explicit constructor invocation (`super(…)`, `this(…)`, `outer.super(…)`)
 * as a constructor call named as written, `super` or `this`, so the
 * navigation index binds it like `new T(…)`, choosing the overload from the
 * arguments. `receiver_type` is the class whose constructor runs: for
 * `super`, the enclosing class's superclass as written (`Object` when it names
 * none); for `this`, the enclosing type's nesting path (`Outer.Inner`), which
 * with the package is its `receiver_type_fqn`. `in_type` is that nesting path
 * in both cases: the navigation index resolves a superclass name from that
 * scope (a member type of an enclosing type comes first). Null outside a
 * constructor of a named type, and for `super(…)` in an enum or a record,
 * which cannot have one.
 *
 * An implicit `super()` is not extracted: it is written nowhere, so it has no
 * site and no name.
 */
function extractExplicitConstructorInvocation(node, context) {
    const kind = node.childForFieldName('constructor')?.type;
    if (kind !== 'super' && kind !== 'this')
        return null;
    const ctor = findAncestor(node, 'constructor_declaration');
    let decl = ctor?.parent ?? null;
    while (decl && !JAVA_TYPE_DECLARATIONS.has(decl.type))
        decl = decl.parent;
    if (!decl)
        return null;
    const path = [];
    for (let p = decl; p; p = p.parent) {
        if (!JAVA_TYPE_DECLARATIONS.has(p.type))
            continue;
        const n = p.childForFieldName('name');
        if (n)
            path.unshift(getNodeText(n));
    }
    if (path.length === 0)
        return null;
    let simpleName;
    let fqn;
    if (kind === 'this') {
        simpleName = path.join('.');
        fqn = context.packageName ? `${context.packageName}.${simpleName}` : simpleName;
    }
    else {
        if (decl.type !== 'class_declaration')
            return null;
        const written = decl.childForFieldName('superclass')?.namedChildren.find(c => c !== null && c.type !== 'annotation' && c.type !== 'marker_annotation');
        simpleName = written ? writtenTypeName(getNodeText(written)) : 'Object';
        fqn = writtenTypeFqn(simpleName, context);
    }
    const argsNode = node.childForFieldName('arguments');
    return {
        method_name: kind,
        receiver: null,
        receiver_type: simpleName,
        receiver_type_fqn: fqn,
        arguments: argsNode ? extractArguments(argsNode, true) : [],
        location: {
            line: node.startPosition.row + 1,
            column: node.startPosition.column,
        },
        in_method: findEnclosingMethod(node),
        in_type: path.join('.'),
        is_constructor: true,
        resolved: true,
        resolution: { status: 'resolved', target: `${simpleName}.<init>` },
    };
}
/** A type as written, without type arguments, annotations or spaces: `a.Outer<T>.Inner<U>` → `a.Outer.Inner`. */
function writtenTypeName(text) {
    let out = text.replace(/@[\w$.]+(?:\([^()]*\))?/g, '');
    for (let prev = ''; prev !== out;) {
        prev = out;
        out = out.replace(/<[^<>]*>/g, '');
    }
    return out.replace(/\s+/g, '');
}
/**
 * The qualified name of a type as written, when the file says it: a simple
 * name through `resolveFqn`; a dotted name whose first part is lower case as
 * written (a package); a dotted name whose first part `resolveFqn` qualifies
 * (`Map.Entry` with `import java.util.Map`). Null otherwise.
 */
function writtenTypeFqn(name, context) {
    const dot = name.indexOf('.');
    if (dot < 0)
        return resolveFqn(name, context).fqn;
    const head = name.slice(0, dot);
    if (/^[a-z_]/.test(head))
        return name;
    const outer = resolveFqn(head, context).fqn;
    return outer ? `${outer}${name.slice(dot)}` : null;
}
/**
 * Extract arguments from an argument_list node.
 */
function extractArguments(argsNode, typed = false) {
    const args = [];
    let position = 0;
    for (let i = 0; i < argsNode.childCount; i++) {
        const child = argsNode.child(i);
        if (!child)
            continue;
        // Skip parentheses and commas
        if (child.type === '(' || child.type === ')' || child.type === ',') {
            continue;
        }
        const expression = getNodeText(child);
        const { variable, literal } = analyzeArgument(child);
        const arg = {
            position,
            expression,
            variable,
            literal,
        };
        if (typed) {
            arg.type = javaStaticType(child);
            arg.location = { line: child.startPosition.row + 1, column: child.startPosition.column };
        }
        args.push(arg);
        position++;
    }
    return args;
}
/**
 * Give each argument its static type (`ArgumentInfo.type`) and nothing else:
 * the overload-selection input for a call to a same-file overloaded method
 * when `navigationTypes` is off.
 */
function addArgumentTypes(argsNode, args) {
    let position = 0;
    for (let i = 0; i < argsNode.childCount; i++) {
        const child = argsNode.child(i);
        if (!child || child.type === '(' || child.type === ')' || child.type === ',')
            continue;
        const arg = args[position++];
        if (arg)
            arg.type = javaStaticType(child);
    }
}
const NUMERIC_RANK = { byte: 1, short: 2, char: 2, int: 3, long: 4, float: 5, double: 6 };
const BOOLEAN_OPERATORS = new Set(['==', '!=', '<', '>', '<=', '>=', '&&', '||', 'instanceof']);
/**
 * The static type of a Java expression, as far as the syntax and the
 * declarations in scope say it — and `null` past that.
 *
 * Read for overload selection, so it errs one way only: a type it cannot be
 * sure of is `null` ("could be anything"), never a guess. A method call's
 * result is not typed here; the navigation index types it by binding that
 * call, which needs the whole tree.
 */
function javaStaticType(node) {
    const text = getNodeText(node);
    switch (node.type) {
        case 'string_literal':
        case 'text_block':
            return 'String';
        case 'character_literal':
            return 'char';
        case 'decimal_integer_literal':
        case 'hex_integer_literal':
        case 'octal_integer_literal':
        case 'binary_integer_literal':
            return /[lL]$/.test(text) ? 'long' : 'int';
        case 'decimal_floating_point_literal':
        case 'hex_floating_point_literal':
            return /[fF]$/.test(text) ? 'float' : 'double';
        case 'true':
        case 'false':
        case 'instanceof_expression':
            return 'boolean';
        case 'null_literal':
            return 'null';
        case 'class_literal':
            return 'Class';
        case 'parenthesized_expression': {
            const inner = node.namedChild(0);
            return inner ? javaStaticType(inner) : null;
        }
        case 'cast_expression': {
            const t = node.childForFieldName('type');
            return t ? getNodeText(t) : null;
        }
        case 'object_creation_expression': {
            const t = node.childForFieldName('type');
            return t ? getNodeText(t) : null;
        }
        case 'array_creation_expression': {
            const t = node.childForFieldName('type');
            if (!t)
                return null;
            const dims = (text.match(/\[/g) ?? []).length - (getNodeText(t).match(/\[/g) ?? []).length;
            return `${getNodeText(t)}${'[]'.repeat(Math.max(dims, 1))}`;
        }
        case 'unary_expression': {
            const op = node.childForFieldName('operator');
            const operand = node.childForFieldName('operand');
            if (op && getNodeText(op) === '!')
                return 'boolean';
            const t = operand ? javaStaticType(operand) : null;
            return t && t in NUMERIC_RANK ? (NUMERIC_RANK[t] < 3 ? 'int' : t) : null;
        }
        case 'binary_expression': {
            const op = node.childForFieldName('operator');
            const opText = op ? getNodeText(op) : '';
            if (BOOLEAN_OPERATORS.has(opText))
                return 'boolean';
            const left = node.childForFieldName('left');
            const right = node.childForFieldName('right');
            const lt = left ? javaStaticType(left) : null;
            const rt = right ? javaStaticType(right) : null;
            if (opText === '+' && (lt === 'String' || rt === 'String'))
                return 'String';
            // Binary numeric promotion, only when both sides are known primitives.
            if (lt && rt && lt in NUMERIC_RANK && rt in NUMERIC_RANK) {
                const wider = NUMERIC_RANK[lt] >= NUMERIC_RANK[rt] ? lt : rt;
                return NUMERIC_RANK[wider] < 3 ? 'int' : wider;
            }
            return null;
        }
        case 'ternary_expression': {
            const a = node.childForFieldName('consequence');
            const b = node.childForFieldName('alternative');
            const at = a ? javaStaticType(a) : null;
            const bt = b ? javaStaticType(b) : null;
            return at !== null && at === bt ? at : null;
        }
        case 'identifier':
            return declaredTypeInScope(node, text);
        case 'field_access': {
            const obj = node.childForFieldName('object');
            const field = node.childForFieldName('field');
            if (obj?.type !== 'this' || !field)
                return null;
            const body = findAncestor(node, 'class_body') ?? findAncestor(node, 'enum_body_declarations');
            return body ? fieldTypeIn(body, getNodeText(field)) : null;
        }
        default:
            return null;
    }
}
/**
 * The declared type of the variable `name` as seen from `node`: the nearest
 * enclosing local, parameter, resource, loop or catch variable, then a field
 * of an enclosing type. `null` when the nearest declaration has no written
 * type (a lambda's inferred parameter, `var` without a readable initializer)
 * or when nothing in the file declares it — an inherited field, say.
 */
function declaredTypeInScope(node, name) {
    return lookupInScope(node, name) ?? null;
}
/** `declaredTypeInScope`, telling "declared without a written type" (`null`) from "not declared here" (`undefined`). */
function lookupInScope(node, name) {
    const typeOf = (typeNode, value) => {
        if (!typeNode)
            return null;
        const t = getNodeText(typeNode);
        if (t !== 'var')
            return t;
        return value ? javaStaticType(value) : null;
    };
    const fromDeclaration = (decl) => {
        for (const d of decl.namedChildren) {
            if (d?.type !== 'variable_declarator')
                continue;
            const n = d.childForFieldName('name');
            if (n && getNodeText(n) === name)
                return typeOf(decl.childForFieldName('type'), d.childForFieldName('value'));
        }
        return undefined;
    };
    const fromParameters = (params) => {
        for (const p of params.namedChildren) {
            if (!p)
                continue;
            if (p.type === 'formal_parameter') {
                const n = p.childForFieldName('name');
                if (n && getNodeText(n) === name)
                    return typeOf(p.childForFieldName('type'), null);
            }
            else if (p.type === 'spread_parameter') {
                const d = p.namedChildren.find(c => c?.type === 'variable_declarator');
                const n = d?.childForFieldName('name');
                const t = p.namedChildren.find(c => c !== null && /type/.test(c.type));
                if (n && getNodeText(n) === name)
                    return t ? `${getNodeText(t)}[]` : null;
            }
            else if (p.type === 'identifier' && getNodeText(p) === name) {
                return null; // an inferred lambda parameter
            }
        }
        return undefined;
    };
    let child = node;
    for (let scope = node.parent; scope; child = scope, scope = scope.parent) {
        let found;
        switch (scope.type) {
            case 'block':
            case 'constructor_body':
            case 'switch_block_statement_group':
                for (const stmt of scope.namedChildren) {
                    if (!stmt || stmt.startIndex >= child.startIndex)
                        break;
                    if (stmt.type === 'local_variable_declaration')
                        found = fromDeclaration(stmt) ?? found;
                }
                break;
            case 'for_statement':
                for (const init of scope.childrenForFieldName('init')) {
                    if (init?.type === 'local_variable_declaration')
                        found = fromDeclaration(init) ?? found;
                }
                break;
            case 'enhanced_for_statement': {
                const n = scope.childForFieldName('name');
                if (n && getNodeText(n) === name)
                    found = typeOf(scope.childForFieldName('type'), null);
                break;
            }
            case 'catch_clause': {
                const p = scope.namedChildren.find(c => c?.type === 'catch_formal_parameter');
                const n = p?.childForFieldName('name');
                if (p && n && getNodeText(n) === name) {
                    const ct = p.namedChildren.find(c => c?.type === 'catch_type');
                    // A multi-catch has no single static type that names a class here.
                    found = ct && ct.namedChildCount === 1 ? getNodeText(ct) : null;
                }
                break;
            }
            case 'try_with_resources_statement': {
                const spec = scope.childForFieldName('resources');
                for (const r of spec?.namedChildren ?? []) {
                    const n = r?.childForFieldName('name');
                    if (r && n && getNodeText(n) === name)
                        found = typeOf(r.childForFieldName('type'), r.childForFieldName('value'));
                }
                break;
            }
            case 'lambda_expression': {
                const params = scope.childForFieldName('parameters');
                if (params?.type === 'identifier')
                    found = getNodeText(params) === name ? forEachElementType(scope) : undefined;
                else if (params?.type === 'inferred_parameters') {
                    found = params.namedChildren.some(c => c && getNodeText(c) === name) ? null : undefined;
                }
                else if (params)
                    found = fromParameters(params);
                break;
            }
            case 'method_declaration':
            case 'constructor_declaration':
            case 'record_declaration': {
                const params = scope.childForFieldName('parameters');
                if (params)
                    found = fromParameters(params);
                break;
            }
            case 'class_body':
            case 'interface_body':
            case 'enum_body_declarations': {
                const t = fieldTypeIn(scope, name);
                if (t !== null)
                    found = t;
                break;
            }
            default:
                break;
        }
        if (found !== undefined)
            return found;
    }
    return undefined;
}
const ITERABLE_TYPES = new Set([
    'Iterable', 'Collection', 'List', 'Set', 'SortedSet', 'NavigableSet', 'Queue', 'Deque',
    'ArrayList', 'LinkedList', 'HashSet', 'LinkedHashSet', 'TreeSet', 'ArrayDeque',
]);
/**
 * The parameter type of `xs.forEach(x -> …)`, where `xs` is declared as a JDK
 * collection of one element type: `List<Loan> xs` gives `Loan`. Anything
 * else — another method, a wildcard, a map, an untyped receiver — is `null`.
 */
function forEachElementType(lambda) {
    const args = lambda.parent;
    const inv = args?.parent;
    if (args?.type !== 'argument_list' || inv?.type !== 'method_invocation' || args.namedChildCount !== 1)
        return null;
    const name = inv.childForFieldName('name');
    const obj = inv.childForFieldName('object');
    if (!name || getNodeText(name) !== 'forEach' || obj?.type !== 'identifier')
        return null;
    const declared = declaredTypeInScope(obj, getNodeText(obj));
    const m = declared ? /^(?:java\.util\.|java\.lang\.)?(\w+)\s*<\s*([\w.]+)\s*>$/.exec(declared.trim()) : null;
    return m && ITERABLE_TYPES.has(m[1]) ? m[2] : null;
}
/** The written type of field `name` declared directly in a type body, or `null`. */
function fieldTypeIn(body, name) {
    for (const f of body.namedChildren) {
        if (f?.type !== 'field_declaration' && f?.type !== 'constant_declaration')
            continue;
        for (const d of f.namedChildren) {
            if (d?.type !== 'variable_declarator')
                continue;
            const n = d.childForFieldName('name');
            if (n && getNodeText(n) === name) {
                const t = f.childForFieldName('type');
                return t ? getNodeText(t) : null;
            }
        }
    }
    return null;
}
/**
 * Analyze an argument to extract variable name or literal value.
 */
function analyzeArgument(node) {
    // Check if it's a simple identifier (variable reference)
    if (node.type === 'identifier') {
        return { variable: getNodeText(node), literal: null };
    }
    // Check if it's a literal
    if (isLiteral(node)) {
        return { variable: null, literal: extractLiteralValue(node) };
    }
    // Check for field access (e.g., this.field or obj.field)
    if (node.type === 'field_access') {
        const field = node.childForFieldName('field');
        if (field) {
            return { variable: getNodeText(field), literal: null };
        }
    }
    // For complex expressions, try to find the primary variable
    const identifier = findPrimaryIdentifier(node);
    if (identifier) {
        return { variable: identifier, literal: null };
    }
    return { variable: null, literal: null };
}
/**
 * Check if a node represents a literal value.
 */
function isLiteral(node) {
    const literalTypes = new Set([
        'string_literal',
        'character_literal',
        'decimal_integer_literal',
        'hex_integer_literal',
        'octal_integer_literal',
        'binary_integer_literal',
        'decimal_floating_point_literal',
        'hex_floating_point_literal',
        'true',
        'false',
        'null_literal',
    ]);
    return literalTypes.has(node.type);
}
/**
 * Extract the value from a literal node.
 */
function extractLiteralValue(node) {
    const text = getNodeText(node);
    // Remove quotes from string literals
    if (node.type === 'string_literal') {
        return text.slice(1, -1);
    }
    // Remove quotes from character literals
    if (node.type === 'character_literal') {
        return text.slice(1, -1);
    }
    return text;
}
/**
 * Find the primary identifier in a complex expression.
 */
function findPrimaryIdentifier(node) {
    // Direct identifier
    if (node.type === 'identifier') {
        return getNodeText(node);
    }
    // Search children
    for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (child?.type === 'identifier') {
            return getNodeText(child);
        }
    }
    // Recursive search for first identifier
    for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (child) {
            const result = findPrimaryIdentifier(child);
            if (result)
                return result;
        }
    }
    return null;
}
/**
 * Find the name of the enclosing method.
 */
function findEnclosingMethod(node) {
    const methodDecl = findAncestor(node, 'method_declaration');
    if (methodDecl) {
        const nameNode = methodDecl.childForFieldName('name');
        if (nameNode) {
            return getNodeText(nameNode);
        }
    }
    const constructorDecl = findAncestor(node, 'constructor_declaration');
    if (constructorDecl) {
        const nameNode = constructorDecl.childForFieldName('name');
        if (nameNode) {
            return getNodeText(nameNode);
        }
        return '<init>';
    }
    return findEnclosingInitializer(node) ?? findEnclosingFieldInitializer(node);
}
/**
 * `<clinit>` for a node inside a `static { … }` block, `<init>` for one inside
 * an instance initializer `{ … }` (a block directly in a class or enum body),
 * else `null`. Code there runs at class load or construction, so its calls
 * belong to that pseudo-method rather than to no method at all.
 */
function findEnclosingInitializer(node) {
    for (let cur = node.parent; cur; cur = cur.parent) {
        if (cur.type === 'static_initializer')
            return '<clinit>';
        if (cur.type === 'block' && (cur.parent?.type === 'class_body' || cur.parent?.type === 'enum_body_declarations')) {
            return '<init>';
        }
    }
    return null;
}
/**
 * `<clinit>` for a node inside a Java static field's initializer, an
 * interface constant's, or an enum constant's arguments; `<init>` for one
 * inside an instance field's initializer; else `null`. That code runs at class
 * load or construction, so its calls belong to that pseudo-method rather than
 * to no method at all. Only a field directly in a Java type body counts, so
 * C# fields (in a `declaration_list`) keep `null`.
 */
function findEnclosingFieldInitializer(node) {
    for (let cur = node, parent = node.parent; parent; cur = parent, parent = parent.parent) {
        if (parent.type === 'constant_declaration')
            return '<clinit>';
        if (parent.type === 'enum_constant') {
            return cur.type === 'argument_list' ? '<clinit>' : null;
        }
        if (parent.type === 'field_declaration') {
            const body = parent.parent?.type;
            if (body !== 'class_body' && body !== 'enum_body_declarations')
                return null;
            const modifiers = parent.namedChildren.find(c => c?.type === 'modifiers');
            return modifiers?.children.some(c => c?.type === 'static') ? '<clinit>' : '<init>';
        }
    }
    return null;
}
/**
 * Resolve a method call to determine its target.
 */
function resolveMethodCall(methodName, receiver, context) {
    // No receiver - might be this.method() or static import
    if (!receiver) {
        // Check if it's a method in the current class
        if (context.methodNames.has(methodName)) {
            return {
                resolved: true,
                resolution: {
                    status: 'resolved',
                    target: context.className ? `${context.className}.${methodName}` : methodName,
                },
            };
        }
        // Unresolved - could be a static import or inherited method
        return {
            resolved: false,
            resolution: {
                status: 'external_method',
            },
        };
    }
    // 'this' receiver - definitely in current class
    if (receiver === 'this') {
        return {
            resolved: true,
            resolution: {
                status: 'resolved',
                target: context.className ? `${context.className}.${methodName}` : methodName,
            },
        };
    }
    // 'super' receiver - parent class method
    if (receiver === 'super') {
        return {
            resolved: false,
            resolution: {
                status: 'external_method',
            },
        };
    }
    // Check if receiver is a field with known type
    const fieldType = context.fieldTypes.get(receiver);
    if (fieldType) {
        // Check if it's likely an interface (common patterns)
        if (isLikelyInterface(fieldType)) {
            return {
                resolved: false,
                resolution: {
                    status: 'interface_method',
                    candidates: [`${fieldType}.${methodName}`],
                },
            };
        }
        return {
            resolved: true,
            resolution: {
                status: 'resolved',
                target: `${fieldType}.${methodName}`,
            },
        };
    }
    // Check if receiver is a local variable with known type
    const localVarType = context.localVarTypes.get(receiver);
    if (localVarType) {
        // Check if it's likely an interface (common patterns)
        if (isLikelyInterface(localVarType)) {
            return {
                resolved: false,
                resolution: {
                    status: 'interface_method',
                    candidates: [`${localVarType}.${methodName}`],
                },
            };
        }
        return {
            resolved: true,
            resolution: {
                status: 'resolved',
                target: `${localVarType}.${methodName}`,
            },
        };
    }
    // Check if receiver looks like a class name (starts with uppercase)
    if (receiver[0] === receiver[0].toUpperCase() && /^[A-Z]/.test(receiver)) {
        // Static method call
        return {
            resolved: true,
            resolution: {
                status: 'resolved',
                target: `${receiver}.${methodName}`,
            },
        };
    }
    // Check common external types by receiver name patterns
    const externalType = inferTypeFromReceiverName(receiver);
    if (externalType) {
        return {
            resolved: true,
            resolution: {
                status: 'resolved',
                target: `${externalType}.${methodName}`,
            },
        };
    }
    // Can't resolve - unknown receiver
    return {
        resolved: false,
        resolution: {
            status: 'external_method',
        },
    };
}
/**
 * Check if a type name is likely an interface.
 */
function isLikelyInterface(typeName) {
    const interfacePatterns = [
        /^I[A-Z]/, // IService, IRepository
        /Service$/,
        /Repository$/,
        /Dao$/,
        /Manager$/,
        /Handler$/,
        /Listener$/,
        /Callback$/,
        /Provider$/,
        /Factory$/,
    ];
    return interfacePatterns.some(pattern => pattern.test(typeName));
}
/**
 * Infer type from common receiver naming patterns.
 */
function inferTypeFromReceiverName(receiver) {
    const patterns = {
        request: 'HttpServletRequest',
        req: 'HttpServletRequest',
        response: 'HttpServletResponse',
        resp: 'HttpServletResponse',
        session: 'HttpSession',
        stmt: 'Statement',
        ps: 'PreparedStatement',
        conn: 'Connection',
        connection: 'Connection',
        em: 'EntityManager',
        rs: 'ResultSet',
        runtime: 'Runtime',
        out: 'PrintStream',
        err: 'PrintStream',
        writer: 'PrintWriter',
        pw: 'PrintWriter',
        bw: 'BufferedWriter',
    };
    const lowerReceiver = receiver.toLowerCase();
    return patterns[lowerReceiver] ?? null;
}
// =============================================================================
// Bash Call Extraction
// =============================================================================
/**
 * Extract all commands (treated as calls) from a Bash tree.
 * In Bash, every command invocation is a `command` node in the AST.
 */
function extractBashCalls(tree, cache) {
    const calls = [];
    const commands = getNodesFromCache(tree.rootNode, 'command', cache);
    for (const cmd of commands) {
        const callInfo = extractBashCommandInfo(cmd);
        if (callInfo) {
            calls.push(callInfo);
        }
    }
    return calls;
}
/**
 * Extract call information from a Bash `command` AST node.
 * The `name` field holds the command name; remaining children are arguments.
 */
function extractBashCommandInfo(node) {
    // tree-sitter-bash: command has a 'name' field for the command word
    const nameNode = node.childForFieldName('name');
    if (!nameNode)
        return null;
    const commandName = getNodeText(nameNode);
    if (!commandName)
        return null;
    // Collect arguments: all non-name, non-redirect children
    const args = [];
    let position = 0;
    for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (!child)
            continue;
        if (child === nameNode || child.id === nameNode.id)
            continue;
        // Skip I/O redirects and heredoc operators
        if (child.type.includes('redirect') ||
            child.type === 'heredoc_body' ||
            child.type === 'file_descriptor') {
            continue;
        }
        const expression = getNodeText(child);
        if (!expression.trim())
            continue;
        // Extract variable reference if argument is/contains a variable expansion
        const variable = extractBashVariableRef(child);
        // Detect string literals: quoted strings without variable expansions
        const literal = variable === null ? extractBashLiteral(child) : null;
        args.push({
            position: position++,
            expression,
            variable,
            literal,
        });
    }
    // Find enclosing function_definition (if any)
    const inMethod = findBashEnclosingFunction(node);
    return {
        method_name: commandName,
        receiver: null,
        arguments: args,
        location: {
            line: node.startPosition.row + 1,
            column: node.startPosition.column,
        },
        in_method: inMethod,
        resolved: false,
        resolution: { status: 'external_method' },
    };
}
/**
 * Try to extract the primary variable name from a Bash argument node.
 * Handles `$VAR`, `${VAR}`, `"$VAR"`, and concatenations.
 */
function extractBashVariableRef(node) {
    const type = node.type;
    // Direct expansion: $VAR or ${VAR}
    if (type === 'simple_expansion' || type === 'expansion') {
        return getNodeText(node).replace(/^\$\{?/, '').replace(/\}$/, '');
    }
    // String that wraps expansions: "$VAR"
    if (type === 'string' || type === 'concatenation') {
        for (let i = 0; i < node.childCount; i++) {
            const child = node.child(i);
            if (!child)
                continue;
            if (child.type === 'simple_expansion' || child.type === 'expansion') {
                return getNodeText(child).replace(/^\$\{?/, '').replace(/\}$/, '');
            }
        }
    }
    // Plain word that starts with $
    if (type === 'word') {
        const text = getNodeText(node);
        if (text.startsWith('$')) {
            return text.slice(1).replace(/^\{/, '').replace(/\}$/, '');
        }
    }
    return null;
}
/**
 * Extract a string literal value from a Bash argument node.
 * Returns the unquoted string for pure literals (no variable expansions),
 * or null if the argument contains variables or is not a literal.
 */
function extractBashLiteral(node) {
    const type = node.type;
    const text = getNodeText(node);
    // raw_string: 'content' — no interpolation possible
    if (type === 'raw_string')
        return text.slice(1, -1);
    // ansi_c_string: $'content'
    if (type === 'ansi_c_string')
        return text.slice(2, -1);
    // Double-quoted string: "content" — only literal if no expansions inside
    if (type === 'string') {
        for (let i = 0; i < node.childCount; i++) {
            const child = node.child(i);
            if (!child)
                continue;
            if (child.type === 'simple_expansion' || child.type === 'expansion' ||
                child.type === 'command_substitution') {
                return null; // Has variable/command interpolation
            }
        }
        // Strip surrounding quotes
        if (text.startsWith('"') && text.endsWith('"'))
            return text.slice(1, -1);
        return text;
    }
    // Plain word without any $ signs — treat as literal
    if (type === 'word' && !text.startsWith('$') && !text.includes('$')) {
        return text;
    }
    return null;
}
/**
 * Walk up the AST to find the enclosing function_definition, if any.
 */
function findBashEnclosingFunction(node) {
    let current = node.parent;
    while (current) {
        if (current.type === 'function_definition') {
            const nameNode = current.childForFieldName('name');
            return nameNode ? getNodeText(nameNode) : null;
        }
        current = current.parent;
    }
    return null;
}
// =============================================================================
// Python Call Extraction
// =============================================================================
/**
 * Extract all function/method calls from a Python tree.
 */
function extractPythonCalls(tree, cache) {
    const calls = [];
    // Build Python resolution context
    const context = buildPythonResolutionContext(tree, cache);
    // Find all call nodes
    const callNodes = getNodesFromCache(tree.rootNode, 'call', cache);
    for (const callNode of callNodes) {
        const callInfo = extractPythonCallInfo(callNode, context);
        if (callInfo) {
            calls.push(callInfo);
        }
    }
    return calls;
}
/**
 * Build context for Python method resolution.
 */
function buildPythonResolutionContext(tree, cache) {
    const context = {
        functionNames: new Set(),
        classNames: new Set(),
        imports: new Map(),
        variableTypes: new Map(),
    };
    // Collect function names
    const functions = getNodesFromCache(tree.rootNode, 'function_definition', cache);
    for (const func of functions) {
        const nameNode = func.childForFieldName('name');
        if (nameNode) {
            context.functionNames.add(getNodeText(nameNode));
        }
    }
    // Collect class names
    const classes = getNodesFromCache(tree.rootNode, 'class_definition', cache);
    for (const cls of classes) {
        const nameNode = cls.childForFieldName('name');
        if (nameNode) {
            context.classNames.add(getNodeText(nameNode));
        }
    }
    // Collect imports
    const importStatements = getNodesFromCache(tree.rootNode, 'import_statement', cache);
    for (const stmt of importStatements) {
        // import os, sys
        for (let i = 0; i < stmt.childCount; i++) {
            const child = stmt.child(i);
            if (child?.type === 'dotted_name') {
                const name = getNodeText(child);
                const parts = name.split('.');
                context.imports.set(parts[parts.length - 1], name);
            }
            else if (child?.type === 'aliased_import') {
                const nameNode = child.childForFieldName('name');
                const aliasNode = child.childForFieldName('alias');
                if (nameNode && aliasNode) {
                    context.imports.set(getNodeText(aliasNode), getNodeText(nameNode));
                }
            }
        }
    }
    const importFromStatements = getNodesFromCache(tree.rootNode, 'import_from_statement', cache);
    for (const stmt of importFromStatements) {
        const moduleNode = stmt.childForFieldName('module_name');
        const moduleName = moduleNode ? getNodeText(moduleNode) : '';
        // from module import name1, name2
        for (let i = 0; i < stmt.childCount; i++) {
            const child = stmt.child(i);
            if (child?.type === 'dotted_name' && child !== moduleNode) {
                context.imports.set(getNodeText(child), moduleName);
            }
            else if (child?.type === 'aliased_import') {
                const nameNode = child.childForFieldName('name');
                const aliasNode = child.childForFieldName('alias');
                if (nameNode) {
                    const alias = aliasNode ? getNodeText(aliasNode) : getNodeText(nameNode);
                    context.imports.set(alias, moduleName);
                }
            }
        }
    }
    return context;
}
/**
 * Extract call information from a Python call node.
 */
function extractPythonCallInfo(node, context) {
    const funcNode = node.childForFieldName('function');
    if (!funcNode)
        return null;
    let methodName;
    let receiver = null;
    if (funcNode.type === 'attribute') {
        // Method call: obj.method()
        const objNode = funcNode.childForFieldName('object');
        const attrNode = funcNode.childForFieldName('attribute');
        receiver = objNode ? getNodeText(objNode) : null;
        methodName = attrNode ? getNodeText(attrNode) : 'unknown';
    }
    else if (funcNode.type === 'identifier') {
        // Function call: func()
        methodName = getNodeText(funcNode);
    }
    else {
        // Complex expression: (get_func())()
        methodName = getNodeText(funcNode);
    }
    // Extract arguments
    const argsNode = node.childForFieldName('arguments');
    const args = argsNode ? extractPythonArguments(argsNode) : [];
    // Find enclosing method
    const inMethod = findPythonEnclosingMethod(node);
    // Resolve the call
    const resolution = resolvePythonCall(methodName, receiver, context);
    return {
        method_name: methodName,
        receiver,
        arguments: args,
        location: {
            line: node.startPosition.row + 1,
            column: node.startPosition.column,
        },
        in_method: inMethod,
        resolved: resolution.status === 'resolved',
        resolution,
    };
}
/**
 * Extract Python call arguments.
 */
function extractPythonArguments(node) {
    const args = [];
    let position = 0;
    for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (!child)
            continue;
        // Skip punctuation
        if (child.type === ',' || child.type === '(' || child.type === ')')
            continue;
        if (child.type === 'keyword_argument') {
            // Named argument: key=value
            const keyNode = child.childForFieldName('name');
            const valueNode = child.childForFieldName('value');
            const key = keyNode ? getNodeText(keyNode) : null;
            const value = valueNode ? getNodeText(valueNode) : '';
            const literal = valueNode ? extractPythonLiteral(valueNode) : null;
            const variable = valueNode?.type === 'identifier' ? getNodeText(valueNode) : null;
            args.push({
                position: position++,
                expression: key ? `${key}=${value}` : value,
                variable,
                literal,
            });
        }
        else {
            // Positional argument
            const expression = getNodeText(child);
            const literal = extractPythonLiteral(child);
            const variable = child.type === 'identifier' ? expression : null;
            args.push({
                position: position++,
                expression,
                variable,
                literal,
            });
        }
    }
    return args;
}
/**
 * Extract literal value from a Python node.
 *
 * f-strings with interpolations (e.g. `f"hello {name}"`) are NOT literals —
 * the interpolated expression may carry tainted data. Return null in that
 * case so the taint-matcher treats the argument as a potentially tainted
 * expression rather than a safe literal. Plain f-strings without `{}`
 * interpolations (e.g. `f"hello world"`) are still treated as literals.
 */
function extractPythonLiteral(node) {
    const literalTypes = ['string', 'integer', 'float', 'true', 'false', 'none'];
    if (literalTypes.includes(node.type)) {
        const text = getNodeText(node);
        // Remove quotes from strings
        if (node.type === 'string') {
            // tree-sitter-python produces an `interpolation` child node for each
            // `{expr}` block inside an f-string. If any are present, the string
            // cannot be treated as a safe literal.
            for (let i = 0; i < node.childCount; i++) {
                const child = node.child(i);
                if (child && child.type === 'interpolation') {
                    return null;
                }
            }
            // Drop the prefix (`r`, `b`, `f`, `rb`, …) and the quotes, single or triple.
            const m = /^[rRbBuUfF]{0,2}("""|'''|"|')([\s\S]*)\1$/.exec(text);
            return m ? m[2] : text;
        }
        return text;
    }
    return null;
}
/**
 * Find the enclosing method/function for a Python call.
 */
function findPythonEnclosingMethod(node) {
    let current = node.parent;
    while (current) {
        if (current.type === 'function_definition') {
            const nameNode = current.childForFieldName('name');
            return nameNode ? getNodeText(nameNode) : null;
        }
        current = current.parent;
    }
    return null;
}
/**
 * Resolve a Python call to its target.
 */
function resolvePythonCall(methodName, receiver, context) {
    // Check if it's a known function in the current module
    if (!receiver && context.functionNames.has(methodName)) {
        return {
            status: 'resolved',
            target: methodName,
        };
    }
    // Check if it's a class constructor
    if (!receiver && context.classNames.has(methodName)) {
        return {
            status: 'resolved',
            target: `${methodName}.__init__`,
        };
    }
    // Check if the receiver is an imported module
    if (receiver && context.imports.has(receiver)) {
        return {
            status: 'resolved',
            target: `${context.imports.get(receiver)}.${methodName}`,
        };
    }
    // Check if it's a direct import
    if (!receiver && context.imports.has(methodName)) {
        return {
            status: 'resolved',
            target: `${context.imports.get(methodName)}.${methodName}`,
        };
    }
    // Common Python built-ins
    const builtins = new Set([
        'print', 'len', 'range', 'str', 'int', 'float', 'list', 'dict', 'set', 'tuple',
        'open', 'input', 'type', 'isinstance', 'hasattr', 'getattr', 'setattr',
        'enumerate', 'zip', 'map', 'filter', 'sorted', 'reversed', 'sum', 'min', 'max',
    ]);
    if (!receiver && builtins.has(methodName)) {
        return {
            status: 'resolved',
            target: `builtins.${methodName}`,
        };
    }
    // If we have a receiver but can't resolve, it's likely an external method
    if (receiver) {
        return {
            status: 'external_method',
        };
    }
    return {
        status: 'external_method',
    };
}
// =============================================================================
// Rust Call Extraction
// =============================================================================
/**
 * Extract all function/method calls from a Rust tree.
 */
function extractRustCalls(tree, cache) {
    const calls = [];
    // Build Rust resolution context
    const context = buildRustResolutionContext(tree, cache);
    // Find all call expressions (function/method calls)
    const callExpressions = getNodesFromCache(tree.rootNode, 'call_expression', cache);
    for (const call of callExpressions) {
        const callInfo = extractRustCallInfo(call, context);
        if (callInfo) {
            calls.push(callInfo);
        }
    }
    // Find macro invocations (println!, format!, etc.)
    const macroInvocations = getNodesFromCache(tree.rootNode, 'macro_invocation', cache);
    for (const macro of macroInvocations) {
        const callInfo = extractRustMacroInfo(macro);
        if (callInfo) {
            calls.push(callInfo);
        }
    }
    return calls;
}
/**
 * Build context for Rust method resolution.
 */
function buildRustResolutionContext(tree, cache) {
    const context = {
        functionNames: new Set(),
        structNames: new Set(),
        imports: new Map(),
    };
    // Collect function names
    const functions = getNodesFromCache(tree.rootNode, 'function_item', cache);
    for (const func of functions) {
        const nameNode = func.childForFieldName('name');
        if (nameNode) {
            context.functionNames.add(getNodeText(nameNode));
        }
    }
    // Collect struct names
    const structs = getNodesFromCache(tree.rootNode, 'struct_item', cache);
    for (const s of structs) {
        const nameNode = s.childForFieldName('name');
        if (nameNode) {
            context.structNames.add(getNodeText(nameNode));
        }
    }
    // Collect use declarations
    const useDecls = getNodesFromCache(tree.rootNode, 'use_declaration', cache);
    for (const useDecl of useDecls) {
        const text = getNodeText(useDecl);
        // Parse: use std::io; or use actix_web::{web, App}; or use foo::bar::Baz;
        const simpleMatch = text.match(/use\s+([\w:]+);/);
        if (simpleMatch) {
            const path = simpleMatch[1];
            const parts = path.split('::');
            const name = parts[parts.length - 1];
            context.imports.set(name, path);
        }
        // Parse grouped imports: use foo::{Bar, Baz};
        const groupMatch = text.match(/use\s+([\w:]+)::\{([^}]+)\}/);
        if (groupMatch) {
            const basePath = groupMatch[1];
            const items = groupMatch[2].split(',').map(s => s.trim());
            for (const item of items) {
                // Handle aliasing: Foo as F
                const [name, alias] = item.split(/\s+as\s+/);
                const importName = alias || name;
                context.imports.set(importName.trim(), `${basePath}::${name.trim()}`);
            }
        }
    }
    return context;
}
/**
 * Extract call information from a Rust call_expression node.
 */
function extractRustCallInfo(node, context) {
    const funcNode = node.childForFieldName('function');
    if (!funcNode)
        return null;
    let methodName = '';
    let receiver = null;
    let receiverType = null;
    if (funcNode.type === 'identifier') {
        // Simple function call: foo()
        methodName = getNodeText(funcNode);
    }
    else if (funcNode.type === 'field_expression') {
        // Method call: obj.method()
        const objectNode = funcNode.childForFieldName('value');
        const fieldNode = funcNode.childForFieldName('field');
        if (objectNode && fieldNode) {
            receiver = getNodeText(objectNode);
            methodName = getNodeText(fieldNode);
        }
    }
    else if (funcNode.type === 'scoped_identifier') {
        // Scoped call: Foo::bar() or std::io::read()
        const text = getNodeText(funcNode);
        const parts = text.split('::');
        methodName = parts.pop() || '';
        receiver = parts.join('::');
        receiverType = receiver;
    }
    else {
        // Other expression
        methodName = getNodeText(funcNode);
    }
    // Extract arguments
    const argsNode = node.childForFieldName('arguments');
    const args = argsNode ? extractRustArguments(argsNode) : [];
    // Resolve the call
    const resolution = resolveRustCall(methodName, receiver, context);
    return {
        method_name: methodName,
        receiver: receiver,
        receiver_type: receiverType,
        arguments: args,
        location: {
            line: node.startPosition.row + 1,
            column: node.startPosition.column,
        },
        resolution,
        is_constructor: false,
    };
}
/**
 * Extract macro invocation information.
 */
function extractRustMacroInfo(node) {
    // Macro: println!("hello") or format!("foo {}", bar)
    const macroNode = node.childForFieldName('macro');
    if (!macroNode) {
        // Try first child
        const firstChild = node.child(0);
        if (!firstChild)
            return null;
        const text = getNodeText(firstChild);
        const methodName = text.replace(/!$/, '') + '!';
        // Extract arguments from token_tree
        const args = [];
        for (let i = 1; i < node.childCount; i++) {
            const child = node.child(i);
            if (child?.type === 'token_tree') {
                const tokenText = getNodeText(child);
                args.push({
                    position: 0,
                    value: null,
                    expression: tokenText,
                });
                break;
            }
        }
        return {
            method_name: methodName,
            receiver: null,
            receiver_type: null,
            arguments: args,
            location: {
                line: node.startPosition.row + 1,
                column: node.startPosition.column,
            },
            resolution: {
                status: 'resolved',
                target: `std::macros::${methodName}`,
            },
            is_constructor: false,
        };
    }
    const methodName = getNodeText(macroNode) + '!';
    return {
        method_name: methodName,
        receiver: null,
        receiver_type: null,
        arguments: [],
        location: {
            line: node.startPosition.row + 1,
            column: node.startPosition.column,
        },
        resolution: {
            status: 'resolved',
            target: `std::macros::${methodName}`,
        },
        is_constructor: false,
    };
}
/**
 * Extract arguments from Rust function call.
 */
function extractRustArguments(argsNode) {
    const args = [];
    for (let i = 0; i < argsNode.childCount; i++) {
        const child = argsNode.child(i);
        if (!child)
            continue;
        // Skip punctuation
        if (child.type === '(' || child.type === ')' || child.type === ',')
            continue;
        const text = getNodeText(child);
        // Check for literal value
        let value = null;
        if (child.type === 'string_literal') {
            // Remove quotes
            value = text.replace(/^["']|["']$/g, '');
        }
        else if (child.type === 'integer_literal' || child.type === 'float_literal' || child.type === 'boolean_literal') {
            value = text;
        }
        args.push({
            position: args.length,
            value,
            expression: text,
        });
    }
    return args;
}
/**
 * Resolve a Rust function/method call.
 */
function resolveRustCall(methodName, receiver, context) {
    // Check if it's a local function
    if (!receiver && context.functionNames.has(methodName)) {
        return {
            status: 'resolved',
            target: methodName,
        };
    }
    // Check if receiver is a known struct
    if (receiver && context.structNames.has(receiver)) {
        return {
            status: 'resolved',
            target: `${receiver}::${methodName}`,
        };
    }
    // Check imports
    if (receiver && context.imports.has(receiver)) {
        return {
            status: 'resolved',
            target: `${context.imports.get(receiver)}::${methodName}`,
        };
    }
    // Check if method name is imported
    if (!receiver && context.imports.has(methodName)) {
        return {
            status: 'resolved',
            target: context.imports.get(methodName),
        };
    }
    // Common Rust standard library methods
    const stdMethods = new Set([
        'unwrap', 'unwrap_or', 'expect', 'ok', 'err', 'map', 'and_then', 'or_else',
        'clone', 'to_string', 'to_owned', 'into', 'from', 'as_ref', 'as_mut',
        'push', 'pop', 'insert', 'remove', 'get', 'contains', 'len', 'is_empty',
        'iter', 'into_iter', 'collect', 'filter', 'map', 'fold', 'for_each',
        'read', 'write', 'read_to_string', 'read_to_end',
    ]);
    if (stdMethods.has(methodName)) {
        return {
            status: 'resolved',
            target: receiver ? `${receiver}.${methodName}` : methodName,
        };
    }
    // External method
    return {
        status: 'external_method',
    };
}
// =============================================================================
// Go Call Extraction
// =============================================================================
/**
 * Extract all function/method calls from a Go tree.
 */
function extractGoCalls(tree, cache) {
    const calls = [];
    const callExpressions = getNodesFromCache(tree.rootNode, 'call_expression', cache);
    for (const call of callExpressions) {
        const callInfo = extractGoCallInfo(call);
        if (callInfo) {
            calls.push(callInfo);
        }
    }
    return calls;
}
/**
 * Extract call information from a Go call_expression node.
 */
function extractGoCallInfo(node) {
    const funcNode = node.childForFieldName('function');
    if (!funcNode)
        return null;
    let methodName;
    let receiver = null;
    if (funcNode.type === 'selector_expression') {
        // pkg.Function() or obj.Method()
        const operand = funcNode.childForFieldName('operand');
        const field = funcNode.childForFieldName('field');
        methodName = field ? getNodeText(field) : getNodeText(funcNode);
        // cognium-dev #240 ship 2 — Go local-receiver type resolution.
        // When the operand is a bare identifier and matches a method
        // receiver or function parameter in the enclosing declaration,
        // rewrite receiver to the type's last identifier segment. This
        // unblocks sinks defined with `class: 'Context'` (gin/echo/fiber),
        // `class: 'Ctx'` (fiber), and `class: 'Collection'` (mongo-driver)
        // when the source shape is `c.Redirect(...)` / `c.SetCookie(...)` /
        // `col.Find(...)`. Package-qualified calls like `fmt.Sprintf(...)`
        // fall through to the original operand text (fmt is not a
        // parameter / receiver, resolver returns null).
        if (operand) {
            const opText = getNodeText(operand);
            if (operand.type === 'identifier') {
                const resolved = resolveGoLocalReceiverType(opText, node);
                receiver = resolved !== null ? resolved : opText;
            }
            else if (operand.type === 'selector_expression' && methodName === 'Get') {
                // cognium-dev #492 — `r.PostForm.Get` / `r.Form.Get` on a declared
                // `*http.Request`. The operand is `url.Values`, so a type-resolved
                // receiver would be `Values` and would also match a plain
                // `url.Values.Get`. Rewrite only this shape to a synthetic class
                // the Go plugin registers. Index form `r.Form[k][0]` is not a call;
                // LanguageSourcesPass covers it.
                const fieldNode = operand.childForFieldName('field');
                const inner = operand.childForFieldName('operand');
                const fieldName = fieldNode ? getNodeText(fieldNode) : '';
                const innerName = inner && inner.type === 'identifier' ? getNodeText(inner) : null;
                const innerType = innerName !== null ? resolveGoLocalReceiverType(innerName, node) : null;
                if (innerType === 'Request' && (fieldName === 'PostForm' || fieldName === 'Form')) {
                    receiver = fieldName === 'PostForm' ? 'RequestPostForm' : 'RequestForm';
                }
                else {
                    receiver = opText;
                }
            }
            else {
                receiver = opText;
            }
        }
    }
    else if (funcNode.type === 'identifier') {
        // Plain function call: funcName()
        methodName = getNodeText(funcNode);
    }
    else {
        // Other expression
        methodName = getNodeText(funcNode);
    }
    // Extract arguments
    const argsNode = node.childForFieldName('arguments');
    const args = argsNode ? extractGoArguments(argsNode) : [];
    // Find enclosing function/method
    const inMethod = findGoEnclosingFunction(node);
    return {
        method_name: methodName,
        receiver,
        arguments: args,
        location: {
            line: node.startPosition.row + 1,
            column: node.startPosition.column,
        },
        in_method: inMethod,
        resolved: false,
        resolution: { status: 'external_method' },
    };
}
/**
 * Extract arguments from a Go argument_list node.
 */
function extractGoArguments(argsNode) {
    const args = [];
    let position = 0;
    for (let i = 0; i < argsNode.childCount; i++) {
        const child = argsNode.child(i);
        if (!child)
            continue;
        // Skip punctuation
        if (child.type === '(' || child.type === ')' || child.type === ',')
            continue;
        const expression = getNodeText(child);
        const variable = child.type === 'identifier' ? expression : null;
        const literal = isGoLiteral(child) ? extractGoLiteralValue(child) : null;
        args.push({
            position: position++,
            expression,
            variable,
            literal,
        });
    }
    return args;
}
/**
 * Check if a node is a Go literal.
 */
function isGoLiteral(node) {
    const literalTypes = new Set([
        'interpreted_string_literal',
        'raw_string_literal',
        'int_literal',
        'float_literal',
        'true',
        'false',
        'nil',
    ]);
    return literalTypes.has(node.type);
}
/**
 * Extract value from a Go literal node.
 */
function extractGoLiteralValue(node) {
    const text = getNodeText(node);
    if (node.type === 'interpreted_string_literal') {
        return text.slice(1, -1); // Remove quotes
    }
    if (node.type === 'raw_string_literal') {
        return text.slice(1, -1); // Remove backticks
    }
    return text;
}
/**
 * Find the enclosing function/method for a Go call expression.
 */
function findGoEnclosingFunction(node) {
    let current = node.parent;
    while (current) {
        if (current.type === 'function_declaration') {
            const nameNode = current.childForFieldName('name');
            return nameNode ? getNodeText(nameNode) : null;
        }
        if (current.type === 'method_declaration') {
            const nameNode = current.childForFieldName('name');
            return nameNode ? getNodeText(nameNode) : null;
        }
        current = current.parent;
    }
    return null;
}
/**
 * Resolve a Go local-variable operand (bare identifier receiver in a
 * `selector_expression`) to its declared type's last identifier segment.
 *
 * Handles three enclosing-declaration shapes:
 *   1. Method receiver:   `func (c *gin.Context) H() { c.Redirect(...) }`
 *   2. Function param:    `func H(c *gin.Context, url string) { c.Redirect(...) }`
 *   3. Multi-name param:  `func H(a, b *Foo) { a.Bar() }`  (identifier_list)
 *
 * Returns `null` when the operand does not match any receiver or
 * parameter in the nearest enclosing `method_declaration` /
 * `function_declaration` / `func_literal` — the caller then falls back
 * to the operand text so package-qualified calls like `fmt.Sprintf(...)`
 * continue to work.
 *
 * cognium-dev #240 ship 2.
 */
function resolveGoLocalReceiverType(operandName, callNode) {
    let cur = callNode.parent;
    while (cur) {
        if (cur.type === 'method_declaration') {
            const receiver = cur.childForFieldName('receiver');
            if (receiver) {
                const t = extractGoParamTypeForName(receiver, operandName);
                if (t !== null)
                    return t;
            }
            const params = cur.childForFieldName('parameters');
            if (params) {
                const t = extractGoParamTypeForName(params, operandName);
                if (t !== null)
                    return t;
            }
            return null;
        }
        if (cur.type === 'function_declaration' || cur.type === 'func_literal') {
            const params = cur.childForFieldName('parameters');
            if (params) {
                const t = extractGoParamTypeForName(params, operandName);
                if (t !== null)
                    return t;
            }
            return null;
        }
        cur = cur.parent;
    }
    return null;
}
/**
 * Scan a Go `parameter_list` for a `parameter_declaration` naming
 * `operandName` (directly or inside an `identifier_list`) and return
 * its type's last identifier segment. Returns `null` on miss.
 */
function extractGoParamTypeForName(list, operandName) {
    for (let i = 0; i < list.namedChildCount; i++) {
        const child = list.namedChild(i);
        if (!child || child.type !== 'parameter_declaration')
            continue;
        const typeNode = child.childForFieldName('type');
        if (!typeNode)
            continue;
        let matched = false;
        for (let j = 0; j < child.namedChildCount; j++) {
            const c = child.namedChild(j);
            if (!c)
                continue;
            if (c.type === 'identifier' && getNodeText(c) === operandName) {
                matched = true;
                break;
            }
            if (c.type === 'identifier_list') {
                for (let k = 0; k < c.namedChildCount; k++) {
                    const id = c.namedChild(k);
                    if (id && id.type === 'identifier' && getNodeText(id) === operandName) {
                        matched = true;
                        break;
                    }
                }
                if (matched)
                    break;
            }
        }
        if (!matched)
            continue;
        return extractGoTypeLastSegment(typeNode);
    }
    return null;
}
/**
 * Return the last identifier segment of a Go type expression:
 *   `*gin.Context` → `"Context"`;  `gin.Context` → `"Context"`;
 *   `*Context`     → `"Context"`;  `Context`     → `"Context"`;
 *   `[]byte`       → `null`  (structured types not yet handled).
 */
function extractGoTypeLastSegment(typeNode) {
    if (typeNode.type === 'pointer_type') {
        const inner = typeNode.namedChild(0);
        return inner ? extractGoTypeLastSegment(inner) : null;
    }
    if (typeNode.type === 'qualified_type') {
        const name = typeNode.childForFieldName('name');
        if (name)
            return getNodeText(name);
        const last = typeNode.namedChild(typeNode.namedChildCount - 1);
        return last ? getNodeText(last) : null;
    }
    if (typeNode.type === 'type_identifier' || typeNode.type === 'identifier') {
        return getNodeText(typeNode);
    }
    return null;
}
//# sourceMappingURL=calls.js.map