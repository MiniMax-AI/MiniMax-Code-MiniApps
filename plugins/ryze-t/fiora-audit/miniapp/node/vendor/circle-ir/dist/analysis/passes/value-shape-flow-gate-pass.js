/**
 * ValueShapeFlowGatePass
 *
 * Drops Python `log_injection` (CWE-117) flows whose tainted variable reaches
 * the logging call only through an expression that does not carry the value's
 * text: `len(x)`, `json.dumps(x)`, and, for a `**kwargs` dict, its keys
 * (`kwargs.keys()`, `list(kwargs)`, `sorted(kwargs)`, `for key in kwargs`).
 * See `py-log-value-shape.ts` for the rules and why they hold.
 *
 * Narrow by construction: Python only, `log_injection` only, and only when
 * the whole logging call (read to its matching closing parenthesis, over
 * up to 40 lines; a longer call keeps its flow) uses the variable on the sink step inside a recognised
 * shape and uses no other name as a value, so an alias of the variable or a
 * raw read next to a shape is not dropped with it. Anything else, such as
 * `kwargs['q']`, `kwargs.get('q')`, `list(kwargs.values())`, `kwargs` itself,
 * `json.dumps(kwargs) + kwargs['q']` or a call whose parentheses cannot be
 * matched, leaves the flow in place.
 * Only flows are gated; sources are untouched.
 */
import { pythonCatchAllParams } from '../python-web-params.js';
import { isKeyLoopVariable, logCallUsesOnlyValueShape, readCallText } from '../py-log-value-shape.js';
function enclosingMethod(methods, line) {
    let best;
    for (const m of methods) {
        if (m.start_line <= line && line <= m.end_line) {
            if (!best || m.end_line - m.start_line < best.end_line - best.start_line)
                best = m;
        }
    }
    return best;
}
export class ValueShapeFlowGatePass {
    name = 'value-shape-flow-gate';
    category = 'security';
    run(ctx) {
        const result = { applied: false, dropped: 0 };
        if (ctx.language !== 'python' || !ctx.hasResult('interprocedural'))
            return result;
        const flows = ctx.getResult('interprocedural').additionalFlows;
        result.applied = true;
        if (!flows.some(f => f.sink_type === 'log_injection'))
            return result;
        const methods = ctx.graph.ir.types.flatMap(t => t.methods);
        const lines = ctx.code.split('\n');
        let w = 0;
        for (const f of flows) {
            let keep = true;
            if (f.sink_type === 'log_injection' && f.path.length > 0) {
                const variable = f.path[f.path.length - 1].variable;
                const call = readCallText(lines, f.sink_line);
                const m = enclosingMethod(methods, f.sink_line);
                const dicts = new Set(m ? pythonCatchAllParams(lines, m.start_line) : []);
                const linesAbove = m ? lines.slice(m.start_line, f.sink_line - 1) : [];
                const isKeyVariable = (name) => dicts.size > 0 && isKeyLoopVariable(linesAbove, name, dicts);
                if (variable && call && logCallUsesOnlyValueShape(call, variable, dicts, isKeyVariable))
                    keep = false;
            }
            if (keep)
                flows[w++] = f;
            else
                result.dropped++;
        }
        flows.length = w;
        return result;
    }
}
//# sourceMappingURL=value-shape-flow-gate-pass.js.map