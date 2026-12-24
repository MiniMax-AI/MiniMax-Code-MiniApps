/**
 * Bash/Shell Language Plugin
 *
 * Provides Bash-specific AST handling and taint patterns for Shell scripts.
 */
import { BaseLanguagePlugin } from './base.js';
/**
 * Bash/Shell language plugin implementation.
 */
export class BashPlugin extends BaseLanguagePlugin {
    id = 'bash';
    name = 'Bash/Shell';
    extensions = ['.sh', '.bash', '.zsh', '.ksh'];
    wasmPath = 'tree-sitter-bash.wasm';
    nodeTypes = {
        // Type declarations — shell has no OOP types
        classDeclaration: [],
        interfaceDeclaration: [],
        enumDeclaration: [],
        functionDeclaration: ['function_definition'],
        methodDeclaration: ['function_definition'],
        // Expressions — commands are treated as calls
        methodCall: ['command'],
        functionCall: ['command'],
        assignment: ['variable_assignment'],
        variableDeclaration: ['variable_assignment', 'declaration_command'],
        // Parameters and arguments — positional args are child words
        parameter: [],
        argument: [],
        // Annotations/decorators — none in shell
        annotation: [],
        decorator: [],
        // Imports — shell uses `source` / `.` but no formal import system
        importStatement: [],
        // Control flow
        ifStatement: ['if_statement'],
        forStatement: ['for_statement', 'c_style_for_statement'],
        whileStatement: ['while_statement'],
        tryStatement: [],
        returnStatement: [],
    };
    /**
     * Shell scripts don't have a formal framework concept.
     */
    detectFramework(_context) {
        return undefined;
    }
    /**
     * Bash taint source patterns.
     * In shell, tainted data enters via `read` (stdin) and
     * `curl`/`wget` (HTTP responses for supply-chain attack detection).
     */
    getBuiltinSources() {
        return [
            // NOTE: no `read` entry here. The `read` builtin is covered precisely by
            // `findBashTaintSources` (language-sources-pass, #213 slice 3), which
            // emits `io_input` *with the bound variable name* for `read x`,
            // `read -p "…" x`, `read -a arr`, bare `read` → `$REPLY`, etc. This
            // pattern-based duplicate added a second, variable-less source on the
            // same line, and typed it differently from the classless `read`
            // (file_input) entry in DEFAULT_SOURCES that it collided with.
            // curl/wget output as taint sources for supply-chain attack patterns
            // (e.g., curl ... | sh, $(curl ...) piped to eval/bash).
            {
                method: 'curl',
                type: 'http_response',
                severity: 'high',
                confidence: 0.8,
                returnTainted: true,
            },
            {
                method: 'wget',
                type: 'http_response',
                severity: 'high',
                confidence: 0.8,
                returnTainted: true,
            },
        ];
    }
    /**
     * Bash taint sink patterns.
     * Key sinks: eval (CWE-94), bash/sh -c (CWE-78), DB clients (CWE-89),
     * file operations (CWE-22), SSRF via curl/wget (CWE-918).
     */
    getBuiltinSinks() {
        return [
            // NOTE: classless `eval` (CWE-94, critical) is registered unscoped in
            // DEFAULT_SINKS and already covers Bash; the duplicate builtin that used
            // to sit here never won the findSinks dedup slot (equal confidence, the
            // config pattern iterates first). Removed in the #4 follow-up
            // consolidation — DEFAULT_SINKS is the canonical registry (ADR-004).
            // Command injection: spawning a sub-shell with -c flag
            {
                method: 'bash',
                type: 'command_injection',
                cwe: 'CWE-78',
                severity: 'critical',
                argPositions: [1],
            },
            {
                method: 'sh',
                type: 'command_injection',
                cwe: 'CWE-78',
                severity: 'critical',
                argPositions: [1],
            },
            {
                method: 'zsh',
                type: 'command_injection',
                cwe: 'CWE-78',
                severity: 'critical',
                argPositions: [1],
            },
            {
                method: 'ksh',
                type: 'command_injection',
                cwe: 'CWE-78',
                severity: 'critical',
                argPositions: [1],
            },
            // SQL injection via DB CLI clients (first arg is query/expression)
            {
                method: 'mysql',
                type: 'sql_injection',
                cwe: 'CWE-89',
                severity: 'critical',
                argPositions: [1],
            },
            {
                method: 'psql',
                type: 'sql_injection',
                cwe: 'CWE-89',
                severity: 'critical',
                argPositions: [1],
            },
            {
                method: 'sqlite3',
                type: 'sql_injection',
                cwe: 'CWE-89',
                severity: 'critical',
                argPositions: [1],
            },
            // Path traversal via file operations (first arg is path)
            {
                method: 'cat',
                type: 'path_traversal',
                cwe: 'CWE-22',
                severity: 'high',
                argPositions: [0],
            },
            {
                method: 'rm',
                type: 'path_traversal',
                cwe: 'CWE-22',
                severity: 'high',
                argPositions: [0],
            },
            {
                method: 'cp',
                type: 'path_traversal',
                cwe: 'CWE-22',
                severity: 'high',
                argPositions: [0],
            },
            {
                method: 'mv',
                type: 'path_traversal',
                cwe: 'CWE-22',
                severity: 'high',
                argPositions: [0],
            },
            {
                method: 'chmod',
                type: 'path_traversal',
                cwe: 'CWE-22',
                severity: 'medium',
                argPositions: [1],
            },
            {
                method: 'chown',
                type: 'path_traversal',
                cwe: 'CWE-22',
                severity: 'medium',
                argPositions: [1],
            },
            // SSRF — curl/wget with externally-controlled URL.
            // argPositions: [] (scan all args) — curl/wget invocations commonly
            // interleave flags (`-s`, `-fsSL`, `-o file`) before the URL, so the
            // URL position is unpredictable. Sprint 57 #200; mirrors Sprint 23
            // exec.Command widening pattern.
            {
                method: 'curl',
                type: 'ssrf',
                cwe: 'CWE-918',
                severity: 'high',
                argPositions: [],
            },
            {
                method: 'wget',
                type: 'ssrf',
                cwe: 'CWE-918',
                severity: 'high',
                argPositions: [],
            },
            // File inclusion — `source` and POSIX `.` execute arbitrary shell code
            // from the file at the supplied path. With user-controlled input this is
            // an RCE primitive equivalent to eval() on file contents (CWE-98).
            {
                method: 'source',
                type: 'path_traversal',
                cwe: 'CWE-98',
                severity: 'critical',
                argPositions: [0],
            },
            {
                method: '.',
                type: 'path_traversal',
                cwe: 'CWE-98',
                severity: 'critical',
                argPositions: [0],
            },
        ];
    }
    /**
     * Shell has no OOP receiver types.
     */
    getReceiverType(_node, _context) {
        return undefined;
    }
    /**
     * Bash string literals: quoted strings and raw ($'...') strings.
     */
    isStringLiteral(node) {
        return (node.type === 'string' ||
            node.type === 'raw_string' ||
            node.type === 'ansi_c_string');
    }
    /**
     * Extract string value from bash string literal, stripping quotes.
     */
    getStringValue(node) {
        if (!this.isStringLiteral(node))
            return undefined;
        const text = node.text;
        // raw_string: 'content' → strip single quotes
        if (node.type === 'raw_string') {
            return text.slice(1, -1);
        }
        // ansi_c_string: $'content' → strip $' and '
        if (node.type === 'ansi_c_string') {
            return text.slice(2, -1);
        }
        // string: "content" → strip double quotes
        const match = text.match(/^"(.*)"$/s);
        if (match)
            return match[1];
        return text;
    }
    // Extraction methods — delegate to base extractors via generic walker
    extractTypes(_context) {
        return [];
    }
    extractCalls(_context) {
        return [];
    }
    extractImports(_context) {
        return [];
    }
    extractPackage(_context) {
        return undefined;
    }
}
//# sourceMappingURL=bash.js.map