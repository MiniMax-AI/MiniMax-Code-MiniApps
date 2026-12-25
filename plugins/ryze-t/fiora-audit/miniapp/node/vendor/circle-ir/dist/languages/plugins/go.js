/**
 * Go Language Plugin
 *
 * Provides Go-specific AST handling, taint patterns, and framework detection.
 */
import { BaseLanguagePlugin } from './base.js';
/** database/sql sinks that share one CWE and severity (#583). */
function sqlSinks(cls, methods) {
    return methods.map(([method, argPositions]) => ({
        method,
        class: cls,
        type: 'sql_injection',
        cwe: 'CWE-89',
        severity: 'critical',
        argPositions,
    }));
}
/**
 * Go language plugin implementation.
 */
export class GoPlugin extends BaseLanguagePlugin {
    id = 'go';
    name = 'Go';
    extensions = ['.go'];
    wasmPath = 'tree-sitter-go.wasm';
    nodeTypes = {
        // Type declarations
        classDeclaration: ['type_declaration'],
        interfaceDeclaration: ['type_declaration'],
        enumDeclaration: [], // Go has no enums (uses iota constants)
        functionDeclaration: ['function_declaration'],
        methodDeclaration: ['method_declaration'],
        // Expressions
        methodCall: ['call_expression'],
        functionCall: ['call_expression'],
        assignment: ['short_var_declaration', 'assignment_statement', 'var_declaration'],
        variableDeclaration: ['short_var_declaration', 'var_declaration'],
        // Parameters and arguments
        parameter: ['parameter_declaration'],
        argument: ['argument_list'],
        // Annotations/decorators
        annotation: [], // Go has no annotations
        decorator: [], // Go has no decorators
        // Imports
        importStatement: ['import_declaration'],
        // Control flow
        ifStatement: ['if_statement'],
        forStatement: ['for_statement'],
        whileStatement: [], // Go uses for with condition
        tryStatement: [], // Go uses defer/recover
        returnStatement: ['return_statement'],
    };
    /**
     * Detect Go web frameworks from imports.
     */
    detectFramework(context) {
        const indicators = [];
        let framework;
        let confidence = 0;
        for (const imp of context.imports) {
            const path = imp.from_package || imp.imported_name;
            // Gin
            if (path.includes('gin-gonic/gin')) {
                framework = 'gin';
                confidence = Math.max(confidence, 0.95);
                indicators.push(`import: ${path}`);
            }
            // Echo
            if (path.includes('labstack/echo')) {
                framework = 'echo';
                confidence = Math.max(confidence, 0.95);
                indicators.push(`import: ${path}`);
            }
            // Fiber
            if (path.includes('gofiber/fiber')) {
                framework = 'fiber';
                confidence = Math.max(confidence, 0.95);
                indicators.push(`import: ${path}`);
            }
            // Chi
            if (path.includes('go-chi/chi')) {
                framework = 'chi';
                confidence = Math.max(confidence, 0.9);
                indicators.push(`import: ${path}`);
            }
            // GORM
            if (path.includes('gorm.io/gorm')) {
                indicators.push(`import: ${path}`);
            }
            // net/http (stdlib)
            if (path === 'net/http') {
                framework = framework || 'net/http';
                confidence = Math.max(confidence, 0.8);
                indicators.push(`import: ${path}`);
            }
        }
        if (framework) {
            return { name: framework, confidence, indicators };
        }
        return undefined;
    }
    /**
     * Go taint source patterns.
     */
    getBuiltinSources() {
        return [
            // net/http request methods
            {
                method: 'FormValue',
                class: 'Request',
                type: 'http_param',
                severity: 'high',
                confidence: 0.95,
                returnTainted: true,
            },
            {
                method: 'PostFormValue',
                class: 'Request',
                type: 'http_param',
                severity: 'high',
                confidence: 0.95,
                returnTainted: true,
            },
            {
                method: 'Query',
                class: 'URL',
                type: 'http_param',
                severity: 'high',
                confidence: 0.95,
                returnTainted: true,
            },
            {
                method: 'Get',
                class: 'Header',
                type: 'http_header',
                severity: 'high',
                confidence: 0.9,
                returnTainted: true,
            },
            {
                method: 'Cookie',
                class: 'Request',
                type: 'http_cookie',
                severity: 'high',
                confidence: 0.9,
                returnTainted: true,
            },
            // #492 — `r.PostForm.Get` / `r.Form.Get`. The extractor rewrites only
            // those selectors on a declared `*http.Request` to these synthetic
            // classes, so `url.Values.Get` stays unmatched.
            {
                method: 'Get',
                class: 'RequestPostForm',
                type: 'http_body',
                severity: 'high',
                confidence: 0.9,
                returnTainted: true,
            },
            {
                method: 'Get',
                class: 'RequestForm',
                type: 'http_param',
                severity: 'high',
                confidence: 0.9,
                returnTainted: true,
            },
            // Gin framework
            // NOTE: `Context.Query` (http_param) and `Context.Param` (http_path) are
            // registered identically in DEFAULT_SOURCES; the duplicates here emitted
            // a second, byte-identical source at every call site (`findSources` has
            // no dedup). Removed in the #4 follow-up consolidation — DEFAULT_SOURCES
            // is the canonical registry (ADR-004). `PostForm` stays because the two
            // `Context.PostForm` is registered in DEFAULT_SOURCES as `http_body`,
            // which is the accurate type — Gin reads it from the POST body, not the
            // query string. The duplicate that used to sit here typed it
            // `http_param`, so one call emitted two sources with different types.
            {
                method: 'GetRawData',
                class: 'Context',
                type: 'http_body',
                severity: 'high',
                confidence: 0.95,
                returnTainted: true,
            },
            // Standard library I/O
            {
                method: 'Getenv',
                class: 'os',
                type: 'env_var',
                severity: 'medium',
                confidence: 0.85,
                returnTainted: true,
            },
            {
                method: 'ReadAll',
                class: 'io',
                type: 'io_input',
                severity: 'medium',
                confidence: 0.8,
                returnTainted: true,
            },
            {
                method: 'ReadFile',
                class: 'os',
                type: 'file_input',
                severity: 'medium',
                confidence: 0.8,
                returnTainted: true,
            },
            {
                method: 'Text',
                class: 'Scanner',
                type: 'io_input',
                severity: 'medium',
                confidence: 0.8,
                returnTainted: true,
            },
        ];
    }
    /**
     * Go taint sink patterns.
     *
     * Only patterns that have NO counterpart in `DEFAULT_SINKS` belong here —
     * `DEFAULT_SINKS` (`analysis/config-loader.ts`) is the canonical registry
     * (ADR-004). See the #4 follow-up consolidation note on the other plugins.
     */
    getBuiltinSinks() {
        return [
            // SQL Injection
            {
                method: 'Query',
                class: 'DB',
                type: 'sql_injection',
                cwe: 'CWE-89',
                severity: 'critical',
                argPositions: [0],
            },
            {
                method: 'QueryRow',
                class: 'DB',
                type: 'sql_injection',
                cwe: 'CWE-89',
                severity: 'critical',
                argPositions: [0],
            },
            {
                method: 'Exec',
                class: 'DB',
                type: 'sql_injection',
                cwe: 'CWE-89',
                severity: 'critical',
                argPositions: [0],
            },
            {
                method: 'Query',
                class: 'Tx',
                type: 'sql_injection',
                cwe: 'CWE-89',
                severity: 'critical',
                argPositions: [0],
            },
            // database/sql context and transaction forms (#583). The query is
            // argument 0 for the plain forms and argument 1 for the *Context
            // forms (argument 0 is the context). Conn is the same shape as DB.
            ...sqlSinks('DB', [
                ['QueryContext', [1]],
                ['QueryRowContext', [1]],
                ['ExecContext', [1]],
                ['Prepare', [0]],
                ['PrepareContext', [1]],
            ]),
            ...sqlSinks('Tx', [
                ['Exec', [0]],
                ['QueryRow', [0]],
                ['QueryContext', [1]],
                ['QueryRowContext', [1]],
                ['ExecContext', [1]],
                ['Prepare', [0]],
                ['PrepareContext', [1]],
            ]),
            ...sqlSinks('Conn', [
                ['Query', [0]],
                ['QueryRow', [0]],
                ['Exec', [0]],
                ['QueryContext', [1]],
                ['QueryRowContext', [1]],
                ['ExecContext', [1]],
                ['Prepare', [0]],
                ['PrepareContext', [1]],
            ]),
            // Command Injection — argPositions intentionally empty so all variadic
            // positions are scanned. `exec.Command("sh", "-c", taintedCmd)` puts the
            // injection at arg[2]; `exec.Command(taintedName, args...)` puts it at
            // arg[0]; `exec.Command("git", taintedFlag)` is argument-injection at
            // arg[1] (CWE-88). All three shapes are dangerous when any positional
            // arg is tainted. (cognium-dev #53)
            {
                method: 'Command',
                class: 'exec',
                type: 'command_injection',
                cwe: 'CWE-78',
                severity: 'critical',
                argPositions: [],
            },
            {
                method: 'CommandContext',
                class: 'exec',
                type: 'command_injection',
                cwe: 'CWE-78',
                severity: 'critical',
                argPositions: [],
            },
            // Path Traversal
            {
                method: 'Open',
                class: 'os',
                type: 'path_traversal',
                cwe: 'CWE-22',
                severity: 'high',
                argPositions: [0],
            },
            {
                method: 'ReadFile',
                class: 'os',
                type: 'path_traversal',
                cwe: 'CWE-22',
                severity: 'high',
                argPositions: [0],
            },
            {
                method: 'WriteFile',
                class: 'os',
                type: 'path_traversal',
                cwe: 'CWE-22',
                severity: 'high',
                argPositions: [0],
            },
            // cognium-dev#374 — the Go CWE-22 sink set was `os.Open` / `os.ReadFile`
            // / `os.WriteFile` only, which misses the ones the Cisco
            // vuln-localization Go corpus actually uses. Counting the file-opening
            // calls across its CWE-22 ground-truth files:
            //
            //   filepath.Join 21 · os.Stat 14 · filepath.Clean 11 · os.Create 9
            //   os.OpenFile 8 · os.Open 6 · os.RemoveAll 4 · os.Remove 3
            //   ioutil.WriteFile 2 · ioutil.ReadFile 2
            //
            // `os.Create` and `os.OpenFile` together outnumber `os.Open` nearly
            // 3:1 and were not sinks at all, so an attacker-controlled path reaching
            // a file CREATE was silent while the same path reaching a file OPEN was
            // reported. Adding them is consistent with the `os.Open` entry that has
            // always been here rather than a new policy.
            {
                method: 'Create',
                class: 'os',
                type: 'path_traversal',
                cwe: 'CWE-22',
                severity: 'high',
                argPositions: [0],
            },
            {
                method: 'OpenFile',
                class: 'os',
                type: 'path_traversal',
                cwe: 'CWE-22',
                severity: 'high',
                argPositions: [0],
            },
            // Destructive path operations: a traversal here deletes outside the
            // intended root, which is strictly worse than reading.
            {
                method: 'Remove',
                class: 'os',
                type: 'path_traversal',
                cwe: 'CWE-22',
                severity: 'high',
                argPositions: [0],
            },
            {
                method: 'RemoveAll',
                class: 'os',
                type: 'path_traversal',
                cwe: 'CWE-22',
                severity: 'high',
                argPositions: [0],
            },
            // Pre-1.16 spellings. Still pervasive in the corpus, and `io/ioutil` is
            // deprecated rather than removed.
            {
                method: 'ReadFile',
                class: 'ioutil',
                type: 'path_traversal',
                cwe: 'CWE-22',
                severity: 'high',
                argPositions: [0],
            },
            {
                method: 'WriteFile',
                class: 'ioutil',
                type: 'path_traversal',
                cwe: 'CWE-22',
                severity: 'high',
                argPositions: [0],
            },
            // NOTE: `os.Stat` is deliberately NOT a sink despite appearing 14 times.
            // It returns metadata only, so a traversal there discloses existence
            // rather than content — a weaker finding that would fire on every
            // path-validation helper that stats before opening, including the
            // correct ones. Left out until there is corpus evidence it pays.
            // XSS (writing to http.ResponseWriter without escaping). The format
            // string AND the varargs — `Fprintf(w, "%s", q)` is the common shape
            // (#456). Gated in taint-matcher on arg[0] resolving to an
            // http.ResponseWriter parameter, so `Fprintf(os.Stderr, …)` is not xss.
            {
                method: 'Fprintf',
                class: 'fmt',
                type: 'xss',
                cwe: 'CWE-79',
                severity: 'high',
                argPositions: [1, 2, 3, 4, 5, 6],
            },
            {
                method: 'Fprint',
                class: 'fmt',
                type: 'xss',
                cwe: 'CWE-79',
                severity: 'high',
                argPositions: [1, 2, 3, 4, 5, 6],
            },
            {
                method: 'Fprintln',
                class: 'fmt',
                type: 'xss',
                cwe: 'CWE-79',
                severity: 'high',
                argPositions: [1, 2, 3, 4, 5, 6],
            },
            {
                method: 'Write',
                class: 'ResponseWriter',
                type: 'xss',
                cwe: 'CWE-79',
                severity: 'high',
                argPositions: [0],
            },
            // text/template XSS — Execute(w, data) and ExecuteTemplate(w, name, data)
            // do not HTML-escape (unlike html/template). cognium-dev#88.
            {
                method: 'Execute',
                class: 'Template',
                type: 'xss',
                cwe: 'CWE-79',
                severity: 'high',
                argPositions: [1],
            },
            {
                method: 'ExecuteTemplate',
                class: 'Template',
                type: 'xss',
                cwe: 'CWE-79',
                severity: 'high',
                argPositions: [2],
            },
            // SSRF
            {
                method: 'Get',
                class: 'http',
                type: 'ssrf',
                cwe: 'CWE-918',
                severity: 'high',
                argPositions: [0],
            },
            {
                method: 'Post',
                class: 'http',
                type: 'ssrf',
                cwe: 'CWE-918',
                severity: 'high',
                argPositions: [0, 2],
            },
            // fasthttp package-level helpers — registered here (plugin sinks
            // iterate after DEFAULT_SINKS) so `net/http.Get` at line 366 wins
            // the sink-map insertion race for receiver 'http' before the fuzzy
            // suffix match in `receiverMightBeClass` ('fasthttp'.endsWith('http'))
            // would otherwise let a `fasthttp` pattern hijack an `http.Get(url)`
            // call site. Real `fasthttp.Get(dst, url)` calls have receiver
            // 'fasthttp' which does not fuzzy-match 'http'. cognium-dev #241
            // non-Java, 3.161.0.
            {
                method: 'Get',
                class: 'fasthttp',
                type: 'ssrf',
                cwe: 'CWE-918',
                severity: 'high',
                argPositions: [1],
            },
            {
                method: 'Post',
                class: 'fasthttp',
                type: 'ssrf',
                cwe: 'CWE-918',
                severity: 'high',
                argPositions: [1],
            },
            {
                method: 'GetTimeout',
                class: 'fasthttp',
                type: 'ssrf',
                cwe: 'CWE-918',
                severity: 'high',
                argPositions: [1],
            },
            // Deserialization
            {
                method: 'Unmarshal',
                class: 'json',
                type: 'deserialization',
                cwe: 'CWE-502',
                severity: 'medium',
                argPositions: [0],
            },
            // NOTE: `Decoder.Decode` (CWE-502) lives in DEFAULT_SINKS at severity
            // `high`, which outranked this duplicate's `medium` in the findSinks
            // dedup — removed in the #4 follow-up consolidation.
            // Log Injection — `log.Printf("event=%s", userInput)` allows
            // CRLF/log forging when the format string interpolates user data.
            // CWE-117. (cognium-dev #107)
            {
                method: 'Print',
                class: 'log',
                type: 'log_injection',
                cwe: 'CWE-117',
                severity: 'medium',
                argPositions: [],
            },
            {
                method: 'Println',
                class: 'log',
                type: 'log_injection',
                cwe: 'CWE-117',
                severity: 'medium',
                argPositions: [],
            },
            {
                method: 'Printf',
                class: 'log',
                type: 'log_injection',
                cwe: 'CWE-117',
                severity: 'medium',
                argPositions: [],
            },
            {
                method: 'Fatal',
                class: 'log',
                type: 'log_injection',
                cwe: 'CWE-117',
                severity: 'medium',
                argPositions: [],
            },
            {
                method: 'Fatalln',
                class: 'log',
                type: 'log_injection',
                cwe: 'CWE-117',
                severity: 'medium',
                argPositions: [],
            },
            {
                method: 'Fatalf',
                class: 'log',
                type: 'log_injection',
                cwe: 'CWE-117',
                severity: 'medium',
                argPositions: [],
            },
            {
                method: 'Panic',
                class: 'log',
                type: 'log_injection',
                cwe: 'CWE-117',
                severity: 'medium',
                argPositions: [],
            },
            {
                method: 'Panicln',
                class: 'log',
                type: 'log_injection',
                cwe: 'CWE-117',
                severity: 'medium',
                argPositions: [],
            },
            {
                method: 'Panicf',
                class: 'log',
                type: 'log_injection',
                cwe: 'CWE-117',
                severity: 'medium',
                argPositions: [],
            },
            // Server-Side Template Injection — `text/template` and `html/template`
            // template parse-time injection. When the *template source itself*
            // is tainted (not the data), the rendered output can execute
            // arbitrary template directives. (cognium-dev #108) CWE-1336, reported
            // as `template_injection` (template-injection.ts).
            {
                method: 'Parse',
                class: 'Template',
                type: 'code_injection',
                cwe: 'CWE-1336',
                severity: 'high',
                argPositions: [0],
            },
            // `ParseFiles(names...)` / `ParseGlob(pattern)` read template files by
            // name or glob: the argument selects files (path traversal), it is not
            // template text. `ParseFS(fsys, patterns...)` reads inside an `fs.FS`,
            // whose paths cannot climb out of it (`io/fs.ValidPath`): no sink.
            {
                method: 'ParseFiles',
                class: 'template',
                type: 'path_traversal',
                cwe: 'CWE-22',
                severity: 'high',
                argPositions: [],
            },
            {
                method: 'ParseGlob',
                class: 'template',
                type: 'path_traversal',
                cwe: 'CWE-22',
                severity: 'high',
                argPositions: [0],
            },
        ];
    }
    /**
     * Get receiver type from a Go call expression.
     */
    getReceiverType(node, _context) {
        if (node.type !== 'call_expression')
            return undefined;
        const func = node.childForFieldName('function');
        if (!func)
            return undefined;
        // selector_expression: obj.Method() or pkg.Function()
        if (func.type === 'selector_expression') {
            const operand = func.childForFieldName('operand');
            if (operand) {
                return operand.text;
            }
        }
        return undefined;
    }
    /**
     * Check if node is a Go string literal.
     */
    isStringLiteral(node) {
        return node.type === 'interpreted_string_literal' ||
            node.type === 'raw_string_literal';
    }
    /**
     * Get string value from Go string literal.
     */
    getStringValue(node) {
        if (!this.isStringLiteral(node))
            return undefined;
        const text = node.text;
        // Handle raw strings `...`
        if (text.startsWith('`') && text.endsWith('`')) {
            return text.slice(1, -1);
        }
        // Handle interpreted strings "..."
        if (text.startsWith('"') && text.endsWith('"')) {
            return text.slice(1, -1);
        }
        return text;
    }
    /**
     * Extract type information from Go source.
     */
    extractTypes(context) {
        const types = [];
        const root = context.tree.rootNode;
        // Find type_declaration nodes (type Foo struct {...} or type Bar interface {...})
        const typeDecls = this.findNodes(root, 'type_declaration');
        for (const decl of typeDecls) {
            // type_declaration contains type_spec children
            for (let i = 0; i < decl.childCount; i++) {
                const spec = decl.child(i);
                if (!spec || spec.type !== 'type_spec')
                    continue;
                const nameNode = spec.childForFieldName('name');
                const typeNode = spec.childForFieldName('type');
                if (!nameNode || !typeNode)
                    continue;
                const name = nameNode.text;
                const isInterface = typeNode.type === 'interface_type';
                const isStruct = typeNode.type === 'struct_type';
                if (isStruct || isInterface) {
                    const fields = [];
                    const methods = [];
                    if (isStruct) {
                        // Extract struct fields
                        const fieldList = typeNode.childForFieldName('fields') ??
                            this.findChildByType(typeNode, 'field_declaration_list');
                        if (fieldList) {
                            for (let j = 0; j < fieldList.childCount; j++) {
                                const field = fieldList.child(j);
                                if (!field || field.type !== 'field_declaration')
                                    continue;
                                const fieldName = field.childForFieldName('name');
                                const fieldType = field.childForFieldName('type');
                                if (fieldName) {
                                    fields.push({
                                        name: fieldName.text,
                                        type: fieldType?.text || null,
                                        modifiers: [],
                                        annotations: [],
                                    });
                                }
                            }
                        }
                    }
                    // Find methods declared for this type (method_declaration with matching receiver)
                    const methodDecls = this.findNodes(root, 'method_declaration');
                    for (const md of methodDecls) {
                        const receiver = md.childForFieldName('receiver');
                        if (!receiver)
                            continue;
                        const receiverText = receiver.text;
                        // Match (t *TypeName) or (t TypeName)
                        if (receiverText.includes(name)) {
                            const methodName = md.childForFieldName('name');
                            const params = md.childForFieldName('parameters');
                            const result = md.childForFieldName('result');
                            if (methodName) {
                                methods.push({
                                    name: methodName.text,
                                    return_type: result?.text || null,
                                    parameters: params ? this.extractGoParams(params) : [],
                                    annotations: [],
                                    modifiers: [],
                                    start_line: md.startPosition.row + 1,
                                    end_line: md.endPosition.row + 1,
                                });
                            }
                        }
                    }
                    types.push({
                        name,
                        kind: isInterface ? 'interface' : 'class',
                        package: context.package || null,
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
        }
        return types;
    }
    /**
     * Extract call information from Go source.
     */
    extractCalls(context) {
        const calls = [];
        const root = context.tree.rootNode;
        const callExprs = this.findNodes(root, 'call_expression');
        for (const call of callExprs) {
            const func = call.childForFieldName('function');
            if (!func)
                continue;
            let methodName;
            let receiver = null;
            if (func.type === 'selector_expression') {
                // pkg.Function() or obj.Method()
                const operand = func.childForFieldName('operand');
                const field = func.childForFieldName('field');
                receiver = operand?.text || null;
                methodName = field?.text || func.text;
            }
            else {
                // Plain function call: funcName()
                methodName = func.text;
            }
            const args = call.childForFieldName('arguments');
            const argInfos = [];
            let argPos = 0;
            if (args) {
                for (let i = 0; i < args.childCount; i++) {
                    const arg = args.child(i);
                    if (arg && arg.type !== '(' && arg.type !== ')' && arg.type !== ',') {
                        argInfos.push({
                            position: argPos++,
                            expression: arg.text,
                            variable: arg.type === 'identifier' ? arg.text : null,
                            literal: (arg.type === 'interpreted_string_literal' || arg.type === 'int_literal') ? arg.text : null,
                        });
                    }
                }
            }
            calls.push({
                method_name: methodName,
                receiver,
                arguments: argInfos,
                location: {
                    line: call.startPosition.row + 1,
                    column: call.startPosition.column,
                },
            });
        }
        return calls;
    }
    /**
     * Extract import information from Go source.
     */
    extractImports(context) {
        const imports = [];
        const root = context.tree.rootNode;
        const importDecls = this.findNodes(root, 'import_declaration');
        for (const decl of importDecls) {
            // Single import: import "fmt"
            const singleSpec = this.findChildByType(decl, 'import_spec');
            if (singleSpec) {
                const parsed = this.parseImportSpec(singleSpec);
                if (parsed)
                    imports.push(parsed);
                continue;
            }
            // Grouped imports: import ( "fmt"; "net/http" )
            const specList = this.findChildByType(decl, 'import_spec_list');
            if (specList) {
                for (let i = 0; i < specList.childCount; i++) {
                    const spec = specList.child(i);
                    if (!spec || spec.type !== 'import_spec')
                        continue;
                    const parsed = this.parseImportSpec(spec);
                    if (parsed)
                        imports.push(parsed);
                }
            }
        }
        return imports;
    }
    /**
     * Extract package name from Go source.
     */
    extractPackage(context) {
        const root = context.tree.rootNode;
        const pkgClause = this.findChildByType(root, 'package_clause');
        if (!pkgClause)
            return undefined;
        // package_clause has a child with the package name
        for (let i = 0; i < pkgClause.childCount; i++) {
            const child = pkgClause.child(i);
            if (child && child.type === 'package_identifier') {
                return child.text;
            }
        }
        return undefined;
    }
    // ── Private helpers ─────────────────────────────────────────────────────
    parseImportSpec(spec) {
        // import_spec: optional alias + path (interpreted_string_literal)
        let alias = null;
        let path;
        for (let i = 0; i < spec.childCount; i++) {
            const child = spec.child(i);
            if (!child)
                continue;
            if (child.type === 'package_identifier' || child.type === 'blank_identifier' || child.type === 'dot') {
                alias = child.text;
            }
            if (child.type === 'interpreted_string_literal') {
                path = child.text.slice(1, -1); // Remove quotes
            }
        }
        if (!path)
            return null;
        // Extract short name from path (e.g., "net/http" → "http")
        const shortName = alias || path.split('/').pop() || path;
        return {
            imported_name: shortName,
            from_package: path,
            alias,
            is_wildcard: alias === '.',
            line_number: spec.startPosition.row + 1,
        };
    }
    extractGoParams(params) {
        const result = [];
        for (let i = 0; i < params.childCount; i++) {
            const param = params.child(i);
            if (!param || param.type !== 'parameter_declaration')
                continue;
            const nameNode = param.childForFieldName('name');
            const typeNode = param.childForFieldName('type');
            if (nameNode) {
                result.push({
                    name: nameNode.text,
                    type: typeNode?.text || null,
                    annotations: [],
                });
            }
        }
        return result;
    }
}
//# sourceMappingURL=go.js.map