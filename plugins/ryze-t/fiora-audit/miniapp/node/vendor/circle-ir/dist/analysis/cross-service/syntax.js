/** 1-based line of `n`, shifted by `offset` lines (inline scripts in a page). */
export function lineOf(n, offset = 0) {
    return n.startPosition.row + 1 + offset;
}
/** Every node under `root` (inclusive), in source order. Iterative: deep trees do not overflow the stack. */
export function allNodes(root) {
    const out = [];
    const stack = [root];
    while (stack.length > 0) {
        const n = stack.pop();
        out.push(n);
        const kids = n.namedChildren;
        for (let i = kids.length - 1; i >= 0; i--)
            stack.push(kids[i]);
    }
    return out;
}
/** Nodes under `root` in source order, not descending into nodes `stop` accepts (other than `root`). */
export function nodesWithin(root, stop) {
    const out = [];
    const stack = [root];
    while (stack.length > 0) {
        const n = stack.pop();
        out.push(n);
        if (n !== root && stop(n))
            continue;
        const kids = n.namedChildren;
        for (let i = kids.length - 1; i >= 0; i--)
            stack.push(kids[i]);
    }
    return out;
}
const STRING_TYPES = new Set([
    'string_literal', 'string', 'interpreted_string_literal', 'raw_string_literal', 'template_string',
    'character_literal', 'rune_literal',
]);
/**
 * The value of a plain string literal (Java, JS/TS, Go, Python), or `null`
 * when `n` is not one or has interpolation.
 */
export function literalString(n) {
    if (!n || !STRING_TYPES.has(n.type))
        return null;
    if (n.type === 'template_string') {
        if (n.namedChildren.some(c => c.type === 'template_substitution'))
            return null;
        return unescape(n.text.slice(1, -1));
    }
    if (n.type === 'string' && n.namedChildren.some(c => c.type === 'interpolation'))
        return null;
    let t = n.text;
    if (n.type === 'string')
        t = t.replace(/^[rRbBuUfF]{0,2}/, '');
    if (t.startsWith('"""') || t.startsWith("'''"))
        return unescape(t.slice(3, -3));
    if (t.length >= 2)
        return unescape(t.slice(1, -1));
    return null;
}
function unescape(s) {
    return s.replace(/\\(["'\\/`])/g, '$1');
}
/** The decapitalised bean property name of a getter or setter (`getTitle` → `title`), or `null`. */
export function beanProperty(method, kind) {
    const m = kind === 'set' ? /^set([A-Z]\w*)$/.exec(method) : /^(?:get|is)([A-Z]\w*)$/.exec(method);
    if (!m)
        return null;
    return m[1].charAt(0).toLowerCase() + m[1].slice(1);
}
//# sourceMappingURL=syntax.js.map