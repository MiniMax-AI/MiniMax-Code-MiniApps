/**
 * The first `ERROR` or `MISSING` node for which `ignore` is false, in source
 * order, or `undefined` when there is none.
 */
export function firstParseErrorNode(root, ignore = () => false) {
    if (!root.hasError)
        return undefined;
    const stack = [root];
    while (stack.length > 0) {
        const n = stack.pop();
        // A root the grammar gave up on is itself an ERROR; the useful site is inside it.
        if ((n.type === 'ERROR' || n.isMissing) && n !== root) {
            if (!ignore(n))
                return n;
            continue;
        }
        // Push in reverse so the leftmost child is visited first.
        for (let i = n.childCount - 1; i >= 0; i--) {
            const c = n.child(i);
            if (c && (c.hasError || c.isMissing))
                stack.push(c);
        }
    }
    return root.type === 'ERROR' && !ignore(root) ? root : undefined;
}
/** A tree node as a `ParseErrorSite`. */
export function parseErrorSite(n) {
    return {
        line: n.startPosition.row + 1,
        column: n.startPosition.column + 1,
        nodeKind: n.isMissing ? `MISSING ${n.type}` : 'ERROR',
        // Directly under the root (even a root the grammar gave up on): the program.
        parent: n.parent && n.parent.parent ? n.parent.type : 'program',
    };
}
/** The first parse error in the tree, or `undefined` for a clean parse. */
export function firstParseError(root, ignore) {
    const n = firstParseErrorNode(root, ignore);
    return n ? parseErrorSite(n) : undefined;
}
/** `partial` and, when set, `parseError` for a `StableIdFile`, from any error in the tree. */
export function partialOf(root) {
    const parseError = firstParseError(root);
    return parseError ? { partial: true, parseError } : { partial: false };
}
//# sourceMappingURL=parse-errors.js.map