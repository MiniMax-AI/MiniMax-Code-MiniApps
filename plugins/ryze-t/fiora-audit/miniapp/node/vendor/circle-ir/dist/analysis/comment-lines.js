export function makeCommentOnlyLineTest(root, code) {
    const lines = code.split('\n');
    const cache = new Map();
    return (line) => {
        const hit = cache.get(line);
        if (hit !== undefined)
            return hit;
        let result = false;
        const text = lines[line - 1];
        if (text !== undefined) {
            const first = text.search(/\S/);
            if (first >= 0) {
                const end = text.trimEnd().length;
                const node = root.descendantForPosition({ row: line - 1, column: first });
                let n = node;
                // Climb to the comment node itself (some grammars nest a content child).
                while (n && !/comment/.test(n.type) && n.startPosition.row === line - 1 &&
                    n.startPosition.column === first && n.parent) {
                    n = n.parent;
                }
                if (n && /comment/.test(n.type)) {
                    const startsBefore = n.startPosition.row < line - 1 ||
                        (n.startPosition.row === line - 1 && n.startPosition.column <= first);
                    const endsAfter = n.endPosition.row > line - 1 ||
                        (n.endPosition.row === line - 1 && n.endPosition.column >= end);
                    result = startsBefore && endsAfter;
                }
            }
        }
        cache.set(line, result);
        return result;
    };
}
//# sourceMappingURL=comment-lines.js.map