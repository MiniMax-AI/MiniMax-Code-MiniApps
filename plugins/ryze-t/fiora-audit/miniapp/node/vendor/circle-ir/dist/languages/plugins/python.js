/**
 * Python Language Plugin
 *
 * Provides Python-specific AST handling, taint patterns, and framework detection.
 */
import { BaseLanguagePlugin } from './base.js';
/**
 * Python language plugin implementation.
 */
export class PythonPlugin extends BaseLanguagePlugin {
    id = 'python';
    name = 'Python';
    extensions = ['.py', '.pyw'];
    wasmPath = 'tree-sitter-python.wasm';
    nodeTypes = {
        // Type declarations
        classDeclaration: ['class_definition'],
        interfaceDeclaration: [], // Python doesn't have interfaces
        enumDeclaration: [], // Python enums are classes
        functionDeclaration: ['function_definition'],
        methodDeclaration: ['function_definition'], // Methods are function_definition inside class
        // Expressions
        methodCall: ['call'],
        functionCall: ['call'],
        assignment: ['assignment', 'augmented_assignment'],
        variableDeclaration: ['assignment'], // Python doesn't have explicit declarations
        // Parameters and arguments
        parameter: ['parameters', 'typed_parameter', 'default_parameter'],
        argument: ['argument_list'],
        // Annotations/decorators
        annotation: [],
        decorator: ['decorator'],
        // Imports
        importStatement: ['import_statement', 'import_from_statement'],
        // Control flow
        ifStatement: ['if_statement'],
        forStatement: ['for_statement'],
        whileStatement: ['while_statement'],
        tryStatement: ['try_statement'],
        returnStatement: ['return_statement'],
    };
    /**
     * Detect Python frameworks from imports.
     */
    detectFramework(context) {
        const indicators = [];
        let framework;
        let confidence = 0;
        for (const imp of context.imports) {
            const path = imp.from_package || imp.imported_name;
            // Flask
            if (path === 'flask' || path.startsWith('flask.')) {
                framework = 'flask';
                confidence = Math.max(confidence, 0.95);
                indicators.push(`import: ${path}`);
            }
            // Django
            if (path.startsWith('django.') || path === 'django') {
                framework = 'django';
                confidence = Math.max(confidence, 0.95);
                indicators.push(`import: ${path}`);
            }
            // FastAPI
            if (path === 'fastapi' || path.startsWith('fastapi.')) {
                framework = 'fastapi';
                confidence = Math.max(confidence, 0.95);
                indicators.push(`import: ${path}`);
            }
            // Tornado
            if (path.startsWith('tornado.')) {
                framework = 'tornado';
                confidence = Math.max(confidence, 0.9);
                indicators.push(`import: ${path}`);
            }
            // aiohttp
            if (path === 'aiohttp' || path.startsWith('aiohttp.')) {
                framework = 'aiohttp';
                confidence = Math.max(confidence, 0.9);
                indicators.push(`import: ${path}`);
            }
            // Pyramid
            if (path.startsWith('pyramid.')) {
                framework = 'pyramid';
                confidence = Math.max(confidence, 0.9);
                indicators.push(`import: ${path}`);
            }
        }
        if (framework) {
            return { name: framework, confidence, indicators };
        }
        return undefined;
    }
    /**
     * Python taint source patterns.
     */
    getBuiltinSources() {
        return [
            // Flask request object
            {
                method: 'args',
                class: 'request',
                type: 'http_param',
                severity: 'high',
                confidence: 0.95,
                returnTainted: true,
            },
            {
                method: 'form',
                class: 'request',
                type: 'http_body',
                severity: 'high',
                confidence: 0.95,
                returnTainted: true,
            },
            {
                method: 'json',
                class: 'request',
                type: 'http_body',
                severity: 'high',
                confidence: 0.95,
                returnTainted: true,
            },
            {
                method: 'data',
                class: 'request',
                type: 'http_body',
                severity: 'high',
                confidence: 0.95,
                returnTainted: true,
            },
            {
                method: 'headers',
                class: 'request',
                type: 'http_header',
                severity: 'high',
                confidence: 0.9,
                returnTainted: true,
            },
            {
                method: 'cookies',
                class: 'request',
                type: 'http_cookie',
                severity: 'high',
                confidence: 0.9,
                returnTainted: true,
            },
            {
                method: 'files',
                class: 'request',
                type: 'file_upload',
                severity: 'high',
                confidence: 0.9,
                returnTainted: true,
            },
            // Django request object
            {
                method: 'GET',
                class: 'request',
                type: 'http_param',
                severity: 'high',
                confidence: 0.95,
                returnTainted: true,
            },
            {
                method: 'POST',
                class: 'request',
                type: 'http_body',
                severity: 'high',
                confidence: 0.95,
                returnTainted: true,
            },
            {
                method: 'META',
                class: 'request',
                type: 'http_header',
                severity: 'high',
                confidence: 0.9,
                returnTainted: true,
            },
            // Standard library sources
            //
            // `input()` and `os.getenv()` are registered in DEFAULT_SOURCES as
            // `io_input` / `env_input`. The duplicates that used to sit here typed
            // them `user_input` / `env_var` — strings outside the published
            // `SourceType` union, which reach consumers only because the merge in
            // TaintMatcherPass casts `TaintSourcePattern.type` (a bare `string`) to
            // `SourceType`. Both entries fired, so one call emitted two sources with
            // two different type strings. Removed in favour of the canonical
            // registry (ADR-004).
            {
                method: 'argv',
                class: 'sys',
                type: 'cli_arg',
                severity: 'medium',
                confidence: 0.9,
                returnTainted: true,
            },
            {
                method: 'environ',
                class: 'os',
                type: 'env_var',
                severity: 'medium',
                confidence: 0.85,
                returnTainted: true,
            },
            // NOTE: the file-reading sources (`read`, `readline`, `readlines` as
            // file_input) are registered identically in DEFAULT_SOURCES. Since
            // `findSources` pushes one TaintSource per matching pattern with no
            // dedup, these duplicates emitted a second, byte-identical source at
            // every call site. Removed in the #4 follow-up consolidation —
            // DEFAULT_SOURCES is the canonical registry (ADR-004).
        ];
    }
    /**
     * Python taint sink patterns.
     *
     * Only patterns that have NO counterpart in `DEFAULT_SINKS` belong here —
     * `DEFAULT_SINKS` (`analysis/config-loader.ts`) is the canonical registry
     * (ADR-004). Duplicated entries were dead weight: `TaintMatcherPass` merges
     * plugin builtins *after* the config patterns, and `findSinks` dedupes by
     * `location:line:cwe` keeping the higher-confidence match, so the config
     * copy always won the slot. Removed in the #4 follow-up consolidation.
     */
    getBuiltinSinks() {
        return [
            // Path Traversal
            {
                method: 'read',
                class: 'pathlib',
                type: 'path_traversal',
                cwe: 'CWE-22',
                severity: 'high',
                argPositions: [0],
            },
            // XSS (template injection)
            {
                method: 'safe',
                type: 'xss',
                cwe: 'CWE-79',
                severity: 'high',
                argPositions: [0],
            },
            // SSRF
            {
                method: 'urlopen',
                class: 'urllib',
                type: 'ssrf',
                cwe: 'CWE-918',
                severity: 'high',
                argPositions: [0],
            },
            // urllib.request.urlretrieve — dual sink: SSRF on the URL arg,
            // path_traversal on the destination filename arg.
            {
                method: 'urlretrieve',
                class: 'urllib.request',
                type: 'ssrf',
                cwe: 'CWE-918',
                severity: 'high',
                argPositions: [0],
            },
            {
                method: 'urlretrieve',
                class: 'urllib.request',
                type: 'path_traversal',
                cwe: 'CWE-22',
                severity: 'high',
                argPositions: [1],
            },
            // Deserialization
            // NOTE: yaml.safe_load / yaml.SafeLoader are intentionally NOT sinks.
            // safe_load constructs only standard scalar/list/dict types and cannot
            // instantiate arbitrary Python objects, so it is not a CWE-502 sink
            // (unlike yaml.load — registered in DEFAULT_SINKS — and
            // yaml.unsafe_load / yaml.full_load below).
            {
                method: 'unsafe_load',
                class: 'yaml',
                type: 'deserialization',
                cwe: 'CWE-502',
                severity: 'critical',
                argPositions: [0],
            },
            {
                method: 'full_load',
                class: 'yaml',
                type: 'deserialization',
                cwe: 'CWE-502',
                severity: 'critical',
                argPositions: [0],
            },
            // LDAP Injection
            {
                method: 'search_s',
                type: 'ldap_injection',
                cwe: 'CWE-90',
                severity: 'high',
                argPositions: [1, 2],
            },
        ];
    }
    /**
     * Get receiver type from a call expression.
     */
    getReceiverType(node, context) {
        if (node.type !== 'call')
            return undefined;
        const func = node.childForFieldName('function');
        if (!func)
            return undefined;
        // For attribute access like obj.method()
        if (func.type === 'attribute') {
            const object = func.childForFieldName('object');
            if (object) {
                return object.text;
            }
        }
        return undefined;
    }
    /**
     * Check if node is a Python string literal.
     */
    isStringLiteral(node) {
        return node.type === 'string' ||
            node.type === 'concatenated_string';
    }
    /**
     * Get string value from Python string literal.
     */
    getStringValue(node) {
        if (!this.isStringLiteral(node))
            return undefined;
        const text = node.text;
        // Handle various Python string prefixes (f, r, b, etc.)
        const match = text.match(/^[frbFRB]*['"`]{1,3}(.*)['"`]{1,3}$/s);
        if (match) {
            return match[1];
        }
        return text;
    }
    // Extraction methods - delegate to existing extractors for now
    extractTypes(context) {
        return [];
    }
    extractCalls(context) {
        return [];
    }
    extractImports(context) {
        return [];
    }
    extractPackage(context) {
        // Python uses file path as module path
        return undefined;
    }
}
//# sourceMappingURL=python.js.map