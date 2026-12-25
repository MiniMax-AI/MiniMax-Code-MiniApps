/**
 * Java Language Plugin
 *
 * Provides Java-specific AST handling, taint patterns, and framework detection.
 */
import { BaseLanguagePlugin } from './base.js';
/**
 * Java language plugin implementation.
 */
export class JavaPlugin extends BaseLanguagePlugin {
    id = 'java';
    name = 'Java';
    extensions = ['.java'];
    wasmPath = 'tree-sitter-java.wasm';
    nodeTypes = {
        // Type declarations
        classDeclaration: ['class_declaration'],
        interfaceDeclaration: ['interface_declaration'],
        enumDeclaration: ['enum_declaration'],
        functionDeclaration: [],
        methodDeclaration: ['method_declaration', 'constructor_declaration'],
        // Expressions
        methodCall: ['method_invocation'],
        functionCall: [],
        assignment: ['assignment_expression'],
        variableDeclaration: ['local_variable_declaration', 'field_declaration'],
        // Parameters and arguments
        parameter: ['formal_parameter', 'spread_parameter'],
        argument: ['argument_list'],
        // Annotations/decorators
        annotation: ['marker_annotation', 'annotation'],
        decorator: [],
        // Imports
        importStatement: ['import_declaration'],
        // Control flow
        ifStatement: ['if_statement'],
        forStatement: ['for_statement', 'enhanced_for_statement'],
        whileStatement: ['while_statement'],
        tryStatement: ['try_statement', 'try_with_resources_statement'],
        returnStatement: ['return_statement'],
    };
    /** Cache: maps a parse Tree to its var-name → simple-type map. */
    _typeMapCache = new WeakMap();
    /**
     * Detect Java frameworks from imports and annotations.
     */
    detectFramework(context) {
        const indicators = [];
        let framework;
        let confidence = 0;
        // Check imports for framework patterns
        for (const imp of context.imports) {
            const path = imp.from_package || imp.imported_name;
            // Spring Framework
            if (path.startsWith('org.springframework')) {
                framework = 'spring';
                confidence = Math.max(confidence, 0.9);
                indicators.push(`import: ${path}`);
            }
            // Jakarta EE / Java EE
            if (path.startsWith('jakarta.') || path.startsWith('javax.')) {
                if (path.includes('servlet')) {
                    framework = framework || 'servlet';
                    confidence = Math.max(confidence, 0.8);
                    indicators.push(`import: ${path}`);
                }
                if (path.includes('ws.rs')) {
                    framework = 'jax-rs';
                    confidence = Math.max(confidence, 0.85);
                    indicators.push(`import: ${path}`);
                }
            }
            // Struts
            if (path.startsWith('org.apache.struts')) {
                framework = 'struts';
                confidence = Math.max(confidence, 0.85);
                indicators.push(`import: ${path}`);
            }
            // Quarkus
            if (path.startsWith('io.quarkus')) {
                framework = 'quarkus';
                confidence = Math.max(confidence, 0.85);
                indicators.push(`import: ${path}`);
            }
        }
        if (framework) {
            return { name: framework, confidence, indicators };
        }
        return undefined;
    }
    /**
     * Java-specific taint source patterns.
     * These supplement the YAML configuration.
     */
    getBuiltinSources() {
        return [
            // Spring MVC annotations
            {
                annotation: 'RequestParam',
                type: 'http_param',
                severity: 'high',
                confidence: 0.95,
                returnTainted: true,
            },
            {
                annotation: 'RequestBody',
                type: 'http_body',
                severity: 'high',
                confidence: 0.95,
                returnTainted: true,
            },
            {
                annotation: 'PathVariable',
                type: 'http_path',
                severity: 'high',
                confidence: 0.95,
                returnTainted: true,
            },
            {
                annotation: 'RequestHeader',
                type: 'http_header',
                severity: 'high',
                confidence: 0.9,
                returnTainted: true,
            },
            {
                annotation: 'CookieValue',
                type: 'http_cookie',
                severity: 'high',
                confidence: 0.9,
                returnTainted: true,
            },
            {
                annotation: 'MatrixVariable',
                type: 'http_param',
                severity: 'high',
                confidence: 0.85,
                returnTainted: true,
            },
            // JAX-RS annotations
            {
                annotation: 'QueryParam',
                type: 'http_param',
                severity: 'high',
                confidence: 0.95,
                returnTainted: true,
            },
            {
                annotation: 'PathParam',
                type: 'http_path',
                severity: 'high',
                confidence: 0.95,
                returnTainted: true,
            },
            {
                annotation: 'FormParam',
                type: 'http_body',
                severity: 'high',
                confidence: 0.95,
                returnTainted: true,
            },
            {
                annotation: 'HeaderParam',
                type: 'http_header',
                severity: 'high',
                confidence: 0.9,
                returnTainted: true,
            },
            // NOTE: the Servlet API call sources (`HttpServletRequest.getParameter`,
            // `getParameterValues`, `getHeader`, `getCookies`, `getInputStream`,
            // `getReader`) are registered identically in DEFAULT_SOURCES. Because
            // `findSources` pushes one TaintSource per matching pattern with no
            // dedup, the duplicates emitted a second, byte-identical source at every
            // call site. Removed in the #4 follow-up consolidation — DEFAULT_SOURCES
            // is the canonical registry (ADR-004).
        ];
    }
    /**
     * Java-specific taint sink patterns.
     *
     * Only patterns that have NO counterpart in `DEFAULT_SINKS` belong here —
     * `DEFAULT_SINKS` (`analysis/config-loader.ts`) is the canonical registry
     * (ADR-004). Duplicated entries were dead weight: `TaintMatcherPass` merges
     * plugin builtins *after* the config patterns, and `findSinks` dedupes by
     * `location:line:cwe` keeping the higher-confidence match, so the config
     * copy always won the slot. Removed in the #4 follow-up consolidation
     * (`Statement.execute*`, `Runtime.exec`, `ProcessBuilder.start`,
     * `PrintWriter.write/println`, `DirContext.search`, `XPath.evaluate`).
     */
    getBuiltinSinks() {
        return [
            // Path Traversal
            {
                method: 'FileInputStream',
                type: 'path_traversal',
                cwe: 'CWE-22',
                severity: 'high',
                argPositions: [0],
            },
            {
                method: 'FileOutputStream',
                type: 'path_traversal',
                cwe: 'CWE-22',
                severity: 'high',
                argPositions: [0],
            },
            // Deserialization
            {
                method: 'readObject',
                class: 'ObjectInputStream',
                type: 'deserialization',
                cwe: 'CWE-502',
                severity: 'critical',
                argPositions: [],
            },
        ];
    }
    /**
     * Walk `tree` once and build a map of { variableName → simpleTypeName }.
     * Covers both field declarations and local variable declarations.
     * Generics and array brackets are stripped: `List<String>` → `List`, `int[]` → `int`.
     * Result is cached per Tree instance so subsequent calls are O(1).
     */
    buildVarTypeMap(tree) {
        const cached = this._typeMapCache.get(tree);
        if (cached)
            return cached;
        const map = new Map();
        const collectDecl = (declNode) => {
            const typeNode = declNode.childForFieldName('type');
            if (!typeNode)
                return;
            const raw = typeNode.text;
            const baseType = raw.includes('<')
                ? raw.substring(0, raw.indexOf('<')).trim()
                : raw.replace(/\[\]/g, '').trim();
            for (let i = 0; i < declNode.childCount; i++) {
                const child = declNode.child(i);
                if (child?.type === 'variable_declarator') {
                    const nameNode = child.childForFieldName('name');
                    if (nameNode)
                        map.set(nameNode.text, baseType);
                }
            }
        };
        // Iterative DFS — guards against stack overflow on deeply nested AST
        // shapes such as `"a" + "b" + "c" + ...` chains in generated Java
        // sources (cognium-ai#88).
        const stack = [tree.rootNode];
        while (stack.length > 0) {
            const node = stack.pop();
            if (node.type === 'field_declaration' || node.type === 'local_variable_declaration') {
                collectDecl(node);
            }
            for (let i = 0; i < node.childCount; i++) {
                const child = node.child(i);
                if (child)
                    stack.push(child);
            }
        }
        this._typeMapCache.set(tree, map);
        return map;
    }
    /**
     * Get receiver type from a method invocation node.
     */
    getReceiverType(node, context) {
        if (node.type !== 'method_invocation')
            return undefined;
        const receiver = node.childForFieldName('object');
        if (!receiver)
            return undefined;
        // If receiver is an identifier, resolve its declared type from the parse tree
        if (receiver.type === 'identifier') {
            const typeMap = this.buildVarTypeMap(context.tree);
            return typeMap.get(receiver.text);
        }
        // If receiver is a field access, return the field text (class or qualified name)
        if (receiver.type === 'field_access') {
            return receiver.text;
        }
        return undefined;
    }
    /**
     * Check if node is a Java string literal.
     */
    isStringLiteral(node) {
        return node.type === 'string_literal';
    }
    /**
     * Get string value from Java string literal.
     */
    getStringValue(node) {
        if (node.type !== 'string_literal')
            return undefined;
        const text = node.text;
        // Remove surrounding quotes
        if (text.startsWith('"') && text.endsWith('"')) {
            return text.slice(1, -1);
        }
        return text;
    }
    // Extraction methods - delegate to existing extractors for now
    // These will be migrated into the plugin in future iterations
    extractTypes(context) {
        // Delegated to existing extractor
        return [];
    }
    extractCalls(context) {
        // Delegated to existing extractor
        return [];
    }
    extractImports(context) {
        // Delegated to existing extractor
        return [];
    }
    extractPackage(context) {
        // Find package declaration in tree
        const packages = this.findNodes(context.tree.rootNode, 'package_declaration');
        if (packages.length === 0)
            return undefined;
        const pkgDecl = packages[0];
        const nameNode = pkgDecl.childForFieldName('name');
        if (nameNode) {
            return this.getNodeText(nameNode);
        }
        // Fallback: find scoped_identifier or identifier
        for (let i = 0; i < pkgDecl.childCount; i++) {
            const child = pkgDecl.child(i);
            if (child && (child.type === 'scoped_identifier' || child.type === 'identifier')) {
                return this.getNodeText(child);
            }
        }
        return undefined;
    }
}
//# sourceMappingURL=java.js.map