/**
 * Base Language Plugin
 *
 * Provides common functionality for all language plugins.
 */
/**
 * Abstract base class for language plugins.
 * Provides default implementations for common methods.
 */
export class BaseLanguagePlugin {
    parser = null;
    async initialize(parser) {
        this.parser = parser;
    }
    canHandle(filePath) {
        const lowerPath = filePath.toLowerCase();
        return this.extensions.some(ext => {
            const normalizedExt = ext.startsWith('.') ? ext : `.${ext}`;
            return lowerPath.endsWith(normalizedExt);
        });
    }
    // Default implementations for optional methods
    detectFramework(context) {
        return undefined;
    }
    getReceiverType(node, context) {
        return undefined;
    }
    isStringLiteral(node) {
        return node.type === 'string_literal' || node.type === 'string';
    }
    getStringValue(node) {
        if (!this.isStringLiteral(node))
            return undefined;
        const text = node.text;
        // Remove quotes
        if ((text.startsWith('"') && text.endsWith('"')) ||
            (text.startsWith("'") && text.endsWith("'"))) {
            return text.slice(1, -1);
        }
        return text;
    }
    /**
     * Helper to get text from a node
     */
    getNodeText(node) {
        return node.text;
    }
    /**
     * Helper to find all nodes of a given type
     */
    findNodes(root, type) {
        // Iterative DFS — guards against stack overflow on deeply nested AST
        // shapes such as `"a" + "b" + "c" + ...` chains in generated Java
        // sources (cognium-ai#88). Walks the tree directly rather than via a
        // TreeCursor because the recursive cursor pattern blew the stack on
        // 4500+-segment string concatenations.
        const nodes = [];
        const stack = [root];
        while (stack.length > 0) {
            const node = stack.pop();
            if (node.type === type) {
                nodes.push(node);
            }
            for (let i = node.childCount - 1; i >= 0; i--) {
                const child = node.child(i);
                if (child)
                    stack.push(child);
            }
        }
        return nodes;
    }
    /**
     * Helper to find first child of given type
     */
    findChildByType(node, type) {
        for (let i = 0; i < node.childCount; i++) {
            const child = node.child(i);
            if (child?.type === type) {
                return child;
            }
        }
        return null;
    }
}
//# sourceMappingURL=base.js.map