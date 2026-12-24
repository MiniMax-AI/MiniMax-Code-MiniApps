import { firstParseError } from './parse-errors.js';
const TYPE_CONTEXTS = new Set([
    'type_annotation',
    'type_arguments',
    // Conditional / infer recoveries (cognium-dev#1585): tree-sitter can leave ERROR
    // inside `I extends Box<infer U> ? U : never` while every declaration stays visible.
    'conditional_type',
    'extends_type',
    'infer_type',
    'parenthesized_type',
    'union_type',
    'intersection_type',
    'mapped_type',
    'tuple_type',
    'array_type',
    'type_query',
    'object_type',
]);
const DECLARATIONS = new Set(['lexical_declaration', 'variable_declaration', 'type_alias_declaration']);
/** `import('m').T` as the grammar reads it: a member expression on an `import(...)` call. */
function isImportTypeExpression(n) {
    if (!n || n.type !== 'member_expression')
        return false;
    const obj = n.childForFieldName('object');
    return !!obj && obj.type === 'call_expression' && obj.childForFieldName('function')?.type === 'import';
}
function insideTypeContext(n) {
    for (let p = n.parent; p; p = p.parent) {
        if (TYPE_CONTEXTS.has(p.type))
            return true;
        if (p.type === 'statement_block' || p.type === 'program' || p.type === 'class_body')
            return false;
    }
    return false;
}
/** The `[]` the parser split off: `[]` or `[] = <initializer>` as an expression statement. */
function isSplitArraySuffix(n) {
    if (!n || n.type !== 'expression_statement')
        return false;
    let e = n.namedChild(0);
    // `import('m').T[] | undefined` / `… & B`: the rest of a union or
    // intersection type is read as `[] | undefined`, a bitwise expression whose
    // leftmost operand is the split-off `[]` (cognium-dev#1004).
    while (e && e.type === 'binary_expression' && /^[|&]$/.test(e.child(1)?.type ?? '')) {
        e = e.childForFieldName('left');
    }
    if (!e)
        return false;
    if (e.type === 'array')
        return e.namedChildCount === 0;
    if (e.type === 'assignment_expression') {
        const left = e.childForFieldName('left');
        return !!left && left.type === 'array_pattern' && left.namedChildCount === 0;
    }
    return false;
}
function isSplitImportArrayDeclaration(missing) {
    const decl = missing.parent;
    if (!decl || !DECLARATIONS.has(decl.type))
        return false;
    let typed;
    if (decl.type === 'type_alias_declaration') {
        typed = decl.childForFieldName('value');
    }
    else {
        const declarators = decl.namedChildren.filter((c) => !!c && c.type === 'variable_declarator');
        const last = declarators[declarators.length - 1];
        const ann = last?.childForFieldName('type');
        if (last?.childForFieldName('value'))
            return false;
        typed = ann?.namedChild(0) ?? null;
    }
    if (!isImportTypeExpression(typed))
        return false;
    const holder = decl.parent?.type === 'export_statement' ? decl.parent : decl;
    return isSplitArraySuffix(holder.nextNamedSibling);
}
/**
 * `const actual = await importOriginal<typeof import('m')>();` (the vitest
 * mock idiom): the grammar reads `<` as a comparison against
 * `typeof import('m')`, and the leftover `>()` becomes an `ERROR` holding `>`
 * and an empty parameter list, right after the declarator. The declaration is
 * still in the tree and nothing follows inside the error (cognium-dev#1004).
 * When the recovery instead swallows the next statement (a `class` read as an
 * expression), the error sits elsewhere and still counts.
 */
/**
 * Generic call signatures with conditional type-parameter defaults (zx `Shell`)
 * leave an `ERROR` inside `interface_body` while the interface and the first
 * call signature are still present (cognium-dev#1193).
 */
function isBenignInterfaceMemberRecoveryError(n) {
    if (n.type !== 'ERROR')
        return false;
    for (let p = n.parent; p; p = p.parent) {
        if (p.type === 'interface_body') {
            const iface = p.parent;
            return iface?.type === 'interface_declaration' && iface.childForFieldName('name') != null;
        }
        if (p.type === 'program' || p.type === 'class_body' || p.type === 'statement_block')
            return false;
    }
    return false;
}
function isSplitTypeofImportCall(n) {
    if (n.parent?.type !== 'lexical_declaration' || n.childCount !== 2)
        return false;
    const [gt, params] = [n.child(0), n.child(1)];
    if (gt?.type !== '>' || params?.type !== 'formal_parameters' || params.namedChildCount !== 0)
        return false;
    const declarator = n.previousNamedSibling;
    if (declarator?.type !== 'variable_declarator')
        return false;
    const value = declarator.childForFieldName('value');
    if (value?.type !== 'binary_expression' || value.child(1)?.type !== '<')
        return false;
    const right = value.childForFieldName('right');
    if (right?.type !== 'unary_expression' || right.child(0)?.type !== 'typeof')
        return false;
    const arg = right.namedChild(0);
    return arg?.type === 'call_expression' && arg.childForFieldName('function')?.type === 'import';
}
/** Leftover `>()` after `g<typeof import('m')>()` / `g<import('m').T>()` (cognium-dev#1312). */
function isEmptyGenericCallTail(n) {
    if (n.type !== 'ERROR' || n.childCount !== 2)
        return false;
    const [gt, params] = [n.child(0), n.child(1)];
    return gt?.type === '>' && params?.type === 'formal_parameters' && params.namedChildCount === 0;
}
function isLessThanImportTypeArg(right) {
    if (!right)
        return false;
    if (isImportTypeExpression(right))
        return true;
    if (right.type === 'unary_expression' && right.child(0)?.type === 'typeof') {
        const arg = right.namedChild(0);
        return arg?.type === 'call_expression' && arg.childForFieldName('function')?.type === 'import';
    }
    return false;
}
function isImportTypeGenericComparison(bin) {
    return bin.type === 'binary_expression' && bin.child(1)?.type === '<' && isLessThanImportTypeArg(bin.childForFieldName('right'));
}
function isSplitImportTypeGenericCall(n) {
    if (!isEmptyGenericCallTail(n))
        return false;
    const parent = n.parent;
    if (!parent)
        return false;
    if (parent.type === 'binary_expression')
        return isImportTypeGenericComparison(parent);
    if (parent.type === 'return_statement') {
        const expr = parent.childForFieldName('argument') ?? parent.namedChild(0);
        return !!expr && isImportTypeGenericComparison(expr);
    }
    if (parent.type === 'expression_statement') {
        const expr = parent.namedChild(0);
        return !!expr && isImportTypeGenericComparison(expr);
    }
    return false;
}
/** `jsx_text` + `ERROR` tail when tree-sitter splits on `&` in element text (#1585). */
function isBenignJsxTextAmpersandError(n) {
    if (n.type !== 'ERROR' || n.parent?.type !== 'jsx_element')
        return false;
    const text = n.text ?? '';
    return text.startsWith('&');
}
/**
 * `await tx.$queryRaw<Row[]>\`…\``: grammar inserts `MISSING !` on a
 * `non_null_expression` wrapping the generic callee; the template is the real
 * tagged-template argument (#1585 S3).
 */
function isBenignTaggedTemplateTypeArgMissingBang(n) {
    if (!n.isMissing || n.type !== '!')
        return false;
    const nn = n.parent;
    if (!nn || nn.type !== 'non_null_expression')
        return false;
    const call = nn.parent;
    if (call?.type !== 'call_expression' || nn.nextNamedSibling?.type !== 'template_string')
        return false;
    const inst = nn.namedChild(0);
    return inst?.type === 'instantiation_expression';
}
function isBenign(n) {
    if (n.type === 'ERROR') {
        return (insideTypeContext(n) ||
            isSplitTypeofImportCall(n) ||
            isSplitImportTypeGenericCall(n) ||
            isBenignInterfaceMemberRecoveryError(n) ||
            isBenignJsxTextAmpersandError(n));
    }
    if (n.isMissing) {
        return ((n.type === ';' && isSplitImportArrayDeclaration(n)) ||
            isBenignTaggedTemplateTypeArgMissingBang(n));
    }
    return false;
}
/**
 * True when the tree has a parse error that could hide a declaration, which
 * is what `StableIdFile.partial` means. False for a clean tree and for the
 * import-type-array recoveries described above.
 */
export function hasDeclarationHidingError(root) {
    return firstDeclarationHidingError(root) !== undefined;
}
/** The first error, in source order, that could hide a declaration. */
export function firstDeclarationHidingError(root) {
    return firstParseError(root, isBenign);
}
//# sourceMappingURL=ts-parse-errors.js.map