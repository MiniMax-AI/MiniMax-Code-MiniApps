/**
 * Vue Language Plugin
 *
 * Provides routing for Vue Single-File Components (.vue files). Vue SFCs
 * are HTML-syntax-wrapped: `<template>` / `<script>` / `<style>` blocks
 * are valid HTML elements, so tree-sitter-html parses them correctly.
 * The plugin therefore reuses the html grammar (no new WASM dependency)
 * and acts as a thin preprocessor — `<script>` and `<script setup>`
 * blocks are extracted by the same machinery as HTML inline scripts and
 * routed to the JS / TS pipeline.
 *
 * Template bindings that write raw HTML (`v-html`, `:innerHTML`, …) are
 * sinks too; `analysis/html/vue-template-xss-pass.ts` turns them into DOM
 * sinks of the script block they read from.
 */
import { BaseLanguagePlugin } from './base.js';
/**
 * Vue SFC plugin. Reuses the tree-sitter-html grammar at parse time;
 * the analyzer routes .vue extraction through `analyzeMarkupFile()`
 * which performs script-block extraction and delegates each block to
 * the JS/TS pipeline.
 */
export class VuePlugin extends BaseLanguagePlugin {
    id = 'vue';
    name = 'Vue';
    extensions = ['.vue'];
    // Reuse the HTML grammar — Vue SFCs are HTML-syntax-wrapped and parse
    // identically. Avoids shipping an extra tree-sitter-vue WASM.
    wasmPath = 'tree-sitter-html.wasm';
    nodeTypes = {
        // Vue SFC root has no OOP constructs — those live inside <script> blocks
        // and are extracted via the JS/TS pipeline post-extraction.
        classDeclaration: [],
        interfaceDeclaration: [],
        enumDeclaration: [],
        functionDeclaration: [],
        methodDeclaration: [],
        methodCall: [],
        functionCall: [],
        assignment: [],
        variableDeclaration: [],
        parameter: [],
        argument: [],
        annotation: [],
        decorator: [],
        importStatement: [],
        ifStatement: [],
        forStatement: [],
        whileStatement: [],
        tryStatement: [],
        returnStatement: [],
    };
    detectFramework(_context) {
        return undefined;
    }
    getBuiltinSources() {
        return [];
    }
    getBuiltinSinks() {
        return [];
    }
    getReceiverType(_node, _context) {
        return undefined;
    }
    isStringLiteral(node) {
        return node.type === 'attribute_value' || node.type === 'quoted_attribute_value';
    }
    getStringValue(node) {
        if (!this.isStringLiteral(node))
            return undefined;
        const text = node.text;
        if ((text.startsWith('"') && text.endsWith('"')) ||
            (text.startsWith("'") && text.endsWith("'"))) {
            return text.slice(1, -1);
        }
        return text;
    }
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
//# sourceMappingURL=vue.js.map