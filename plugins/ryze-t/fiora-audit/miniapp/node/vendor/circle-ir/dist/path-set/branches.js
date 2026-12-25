/**
 * Branch facts: for every `if` statement in a file, the calls its condition
 * makes (and whether each is negated), the line ranges of its two branches,
 * and whether each branch leaves the enclosing block (`throw`, `return`,
 * `raise`, `break`, `continue`) on every path through its top level.
 *
 * Read from the syntax tree with circle-ir's own parser. The CFG alone cannot
 * answer "which side of this check does that line run on": it carries no
 * throw edge (a `throw` block falls through to the next block) and does not
 * keep the condition's negation. These facts fill that gap; they decide
 * nothing.
 *
 * Async (parsing is); every consumer takes the facts as plain data, so the
 * analysis that uses them stays synchronous and pure.
 */
import { disposeTree, parse } from '../core/parser.js';
const CALL_TYPES = new Set(['method_invocation', 'call_expression', 'call', 'invocation_expression']);
const EXIT_TYPES = new Set(['throw_statement', 'return_statement', 'raise_statement', 'break_statement', 'continue_statement']);
const BLOCK_TYPES = new Set(['block', 'statement_block', 'compound_statement']);
function calleeName(call) {
    const name = call.childForFieldName('name');
    if (name)
        return name.text;
    const fn = call.childForFieldName('function');
    if (!fn)
        return call.text;
    const prop = fn.childForFieldName('property') ?? fn.childForFieldName('attribute') ?? fn.childForFieldName('field');
    return (prop ?? fn).text;
}
function isNegation(n) {
    if (n.type === 'not_operator')
        return true;
    if (n.type !== 'unary_expression')
        return false;
    const op = n.childForFieldName('operator') ?? n.child(0);
    return op?.text === '!';
}
function conditionCalls(cond) {
    const out = [];
    const walk = (n, negations) => {
        const neg = negations + (isNegation(n) ? 1 : 0);
        if (CALL_TYPES.has(n.type)) {
            out.push({ method: calleeName(n), line: n.startPosition.row + 1, column: n.startPosition.column, negated: neg % 2 === 1 });
        }
        for (const c of n.namedChildren)
            if (c)
                walk(c, neg);
    };
    walk(cond, 0);
    return out;
}
/** Does every path through this statement leave the enclosing block? */
function exits(stmt) {
    if (!stmt)
        return false;
    if (EXIT_TYPES.has(stmt.type))
        return true;
    if (BLOCK_TYPES.has(stmt.type) || stmt.type === 'block' || stmt.type === 'else_clause') {
        return stmt.namedChildren.some(c => c !== null && exits(c));
    }
    if (stmt.type === 'if_statement') {
        const alt = stmt.childForFieldName('alternative');
        return exits(stmt.childForFieldName('consequence')) && alt !== null && exits(alt);
    }
    return false;
}
function range(n) {
    return { start: n.startPosition.row + 1, end: n.endPosition.row + 1, exits: exits(n) };
}
/** Branch facts for every `if` statement in `code`, in source order. */
export async function deriveBranchFacts(code, language) {
    const tree = await parse(code, language);
    try {
        const out = [];
        const walk = (n) => {
            if (n.type === 'if_statement') {
                const cond = n.childForFieldName('condition');
                const cons = n.childForFieldName('consequence');
                const alt = n.childForFieldName('alternative');
                if (cond && cons) {
                    const fact = {
                        line: cond.startPosition.row + 1,
                        endLine: cond.endPosition.row + 1,
                        stmtEnd: n.endPosition.row + 1,
                        calls: conditionCalls(cond),
                        then: range(cons),
                    };
                    if (alt)
                        fact.else = range(alt);
                    out.push(fact);
                }
            }
            for (const c of n.namedChildren)
                if (c)
                    walk(c);
        };
        walk(tree.rootNode);
        return out;
    }
    finally {
        disposeTree(tree);
    }
}
/**
 * The side of `fact`'s condition on which `line` runs: inside a branch, that
 * branch's side; after the statement, the side of the branch that does not
 * leave the block when exactly one of them does; otherwise `both`.
 */
export function sideOf(fact, line) {
    if (line >= fact.then.start && line <= fact.then.end)
        return true;
    if (fact.else && line >= fact.else.start && line <= fact.else.end)
        return false;
    if (line <= fact.stmtEnd)
        return 'both';
    const thenExits = fact.then.exits;
    const elseExits = fact.else?.exits ?? false;
    if (thenExits && !elseExits)
        return false;
    if (elseExits && !thenExits)
        return true;
    return 'both';
}
//# sourceMappingURL=branches.js.map