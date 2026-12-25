/**
 * The labelled program dependence graph of one function body.
 *
 * Nodes are statements (a `for` header splits into its init, test and update)
 * plus one entry node carrying the erased signature. Edges are data
 * dependences (reaching definitions over the statement control flow graph,
 * labelled by the defining and using slot) and control dependences (from the
 * post-dominator tree, computed with `DominatorGraph` on the reversed graph,
 * labelled by the branch taken). Nothing depends on source order except the
 * control flow itself.
 */
import { DominatorGraph } from '../graph/dominator-graph.js';
import { LabelBuilder, eraseType, unwrap } from './labels.js';
const SKIP = new Set([
    'comment', 'line_comment', 'block_comment', 'empty_statement', ';', '{', '}',
    'class_declaration', 'local_class_declaration', 'interface_declaration', 'enum_declaration',
    'type_alias_declaration', 'import_statement', 'record_declaration',
]);
const FUNCTION_DECLS = new Set(['function_declaration', 'generator_function_declaration']);
/** Builds the PDG for one function. `body` is a block, or an expression for an arrow function. */
export class PdgBuilder {
    scope;
    nodes = [];
    cfg = [];
    exitId;
    loops = [];
    constructor(scope, signature, params) {
        this.scope = scope;
        const entry = { label: `fn(${signature})`, slots: params.map((_p, i) => `p${i}`), uses: new Set(), defs: new Set(params) };
        this.nodes.push(entry);
        this.params = params;
        this.exitId = this.add({ label: 'exit', slots: [], uses: new Set(), defs: new Set() });
    }
    params;
    add(n) {
        this.nodes.push(n);
        return this.nodes.length - 1;
    }
    stmt(label, incoming) {
        const b = new LabelBuilder(this.scope);
        const l = b.result(label(b));
        const id = this.add({ label: l.label, slots: l.slots, uses: l.uses, defs: l.defs });
        this.connect(incoming, id);
        return { id, out: [{ from: id, label: '' }] };
    }
    connect(incoming, to) {
        for (const d of incoming)
            this.cfg.push({ from: d.from, to, label: d.label });
    }
    /** Build the whole body and return the finished graph. */
    build(body) {
        let out = [{ from: 0, label: '' }];
        if (body.type === 'block' || body.type === 'statement_block' || body.type === 'constructor_body') {
            out = this.block(body, out);
        }
        else {
            out = this.stmt(b => `ret(${b.expr(body)})`, out).out;
        }
        this.connect(out, this.exitId);
        return { nodes: this.nodes, edges: [...this.dataEdges(), ...this.controlEdges()] };
    }
    block(node, incoming) {
        let out = incoming;
        for (const c of node.namedChildren)
            out = this.statement(c, out);
        return out;
    }
    statement(node, incoming) {
        const t = node.type;
        if (SKIP.has(t) || FUNCTION_DECLS.has(t))
            return incoming;
        switch (t) {
            case 'block':
            case 'statement_block':
                return this.block(node, incoming);
            case 'expression_statement': {
                const e = node.namedChildren[0];
                return e ? this.stmt(b => b.expr(e), incoming).out : incoming;
            }
            case 'local_variable_declaration':
            case 'lexical_declaration':
            case 'variable_declaration': {
                let out = incoming;
                for (const d of node.namedChildren) {
                    if (d.type !== 'variable_declarator')
                        continue;
                    const name = d.childForFieldName('name');
                    const value = d.childForFieldName('value');
                    if (!name)
                        continue;
                    if (value == null) {
                        out = this.stmt(b => `decl(${b.target(name, false)})`, out).out;
                    }
                    else {
                        out = this.stmt(b => {
                            const v = b.expr(value);
                            return `def(${b.target(name, false)},${v})`;
                        }, out).out;
                    }
                }
                return out;
            }
            case 'return_statement': {
                const e = node.namedChildren[0];
                const r = this.stmt(b => `ret(${e ? b.expr(e) : ''})`, incoming);
                this.connect(r.out, this.exitId);
                return [];
            }
            case 'throw_statement': {
                const e = node.namedChildren[0];
                const r = this.stmt(b => `throw(${e ? b.expr(e) : ''})`, incoming);
                this.connect(r.out, this.exitId);
                return [];
            }
            case 'yield_statement': {
                const e = node.namedChildren[0];
                return this.stmt(b => `yield(${e ? b.expr(e) : ''})`, incoming).out;
            }
            case 'break_statement': {
                const ctx = this.loops[this.loops.length - 1];
                if (ctx)
                    ctx.breaks.push(...incoming);
                return [];
            }
            case 'continue_statement': {
                const ctx = [...this.loops].reverse().find(l => l.continueTo !== null || l.continues !== undefined);
                if (ctx && ctx.continueTo !== null)
                    this.connect(incoming, ctx.continueTo);
                else if (ctx)
                    ctx.continues.push(...incoming);
                return [];
            }
            case 'labeled_statement': {
                const inner = node.namedChildren[node.namedChildren.length - 1];
                return inner ? this.statement(inner, incoming) : incoming;
            }
            case 'if_statement': {
                const cond = node.childForFieldName('condition');
                const cons = node.childForFieldName('consequence');
                let alt = node.childForFieldName('alternative');
                if (alt && alt.type === 'else_clause')
                    alt = alt.namedChildren[0] ?? null;
                const p = this.stmt(b => `if(${cond ? b.expr(cond) : ''})`, incoming);
                const tOut = cons ? this.statement(cons, [{ from: p.id, label: 'T' }]) : [{ from: p.id, label: 'T' }];
                const fOut = alt ? this.statement(alt, [{ from: p.id, label: 'F' }]) : [{ from: p.id, label: 'F' }];
                return [...tOut, ...fOut];
            }
            case 'while_statement': {
                const cond = node.childForFieldName('condition');
                const body = node.childForFieldName('body');
                const p = this.stmt(b => `loop(${cond ? b.expr(cond) : ''})`, incoming);
                return this.loopBody(p.id, body, p.id);
            }
            case 'do_statement': {
                const cond = node.childForFieldName('condition');
                const body = node.childForFieldName('body');
                const ctx = { breaks: [], continueTo: null, continues: [] };
                this.loops.push(ctx);
                // The body runs first; the test node closes the loop.
                const startMarker = this.nodes.length;
                const bodyOut = body ? this.statement(body, incoming) : incoming;
                this.loops.pop();
                const p = this.stmt(b => `doloop(${cond ? b.expr(cond) : ''})`, [...bodyOut, ...ctx.continues]);
                const first = startMarker < p.id ? startMarker : p.id;
                this.cfg.push({ from: p.id, to: first, label: 'T' });
                return [{ from: p.id, label: 'F' }, ...ctx.breaks];
            }
            case 'for_statement': {
                let out = incoming;
                const inits = node.childrenForFieldName('init').length > 0
                    ? node.childrenForFieldName('init')
                    : node.childrenForFieldName('initializer');
                for (const i of inits) {
                    if (i.type === 'local_variable_declaration' || i.type === 'lexical_declaration' || i.type === 'variable_declaration')
                        out = this.statement(i, out);
                    else if (i.type !== ';' && i.type !== 'empty_statement')
                        out = this.stmt(b => b.expr(i.type === 'expression_statement' ? i.namedChildren[0] : i), out).out;
                }
                const cond = node.childForFieldName('condition');
                const condExpr = cond && cond.type === 'expression_statement' ? cond.namedChildren[0] : cond;
                const p = this.stmt(b => `loop(${condExpr && condExpr.type !== 'empty_statement' ? b.expr(condExpr) : ''})`, out);
                const updates = node.childrenForFieldName('update').length > 0
                    ? node.childrenForFieldName('update')
                    : node.childrenForFieldName('increment');
                const body = node.childForFieldName('body');
                const ctx = { breaks: [], continueTo: null, continues: [] };
                this.loops.push(ctx);
                let bodyOut = body ? this.statement(body, [{ from: p.id, label: 'T' }]) : [{ from: p.id, label: 'T' }];
                this.loops.pop();
                bodyOut = [...bodyOut, ...ctx.continues];
                for (const u of updates)
                    bodyOut = this.stmt(b => b.expr(u), bodyOut).out;
                this.connect(bodyOut, p.id);
                return [{ from: p.id, label: 'F' }, ...ctx.breaks];
            }
            case 'enhanced_for_statement':
            case 'for_in_statement': {
                const left = node.childForFieldName('name') ?? node.childForFieldName('left');
                const right = node.childForFieldName('value') ?? node.childForFieldName('right');
                const kind = node.type === 'for_in_statement' && node.children.some(c => c.type === 'in') ? 'keys' : 'each';
                const body = node.childForFieldName('body');
                const p = this.stmt(b => {
                    const r = right ? b.expr(right) : '';
                    return `${kind}(${left ? b.target(left, false) : ''},${r})`;
                }, incoming);
                return this.loopBody(p.id, body, p.id);
            }
            case 'switch_expression':
            case 'switch_statement': {
                const cond = node.childForFieldName('condition') ?? node.childForFieldName('value');
                const body = node.childForFieldName('body');
                const head = this.stmt(b => `switch(${cond ? b.expr(cond) : ''})`, incoming);
                const ctx = { breaks: [], continueTo: null, continues: [] };
                // `continue` inside a switch belongs to the enclosing loop.
                const enclosing = this.loops[this.loops.length - 1];
                if (enclosing) {
                    ctx.continueTo = enclosing.continueTo;
                    ctx.continues = enclosing.continues;
                }
                this.loops.push(ctx);
                let next = [{ from: head.id, label: '' }];
                let fall = [];
                let sawDefault = false;
                for (const c of body ? body.namedChildren : []) {
                    if (c.type !== 'switch_block_statement_group' && c.type !== 'switch_rule' && c.type !== 'switch_case' && c.type !== 'switch_default')
                        continue;
                    const labelNode = c.namedChildren.find(x => x.type === 'switch_label');
                    const isDefault = c.type === 'switch_default' || (labelNode != null && labelNode.namedChildren.length === 0 && labelNode.text.startsWith('default'));
                    const value = c.type === 'switch_case' ? c.childForFieldName('value') : labelNode?.namedChildren[0] ?? null;
                    let entryEdges;
                    if (isDefault) {
                        sawDefault = true;
                        entryEdges = next;
                        next = [];
                    }
                    else {
                        const cp = this.stmt(b => `case(${value ? b.expr(value) : ''})`, next);
                        entryEdges = [{ from: cp.id, label: 'T' }];
                        next = [{ from: cp.id, label: 'F' }];
                    }
                    let out = [...entryEdges, ...fall];
                    const stmts = c.type === 'switch_case' || c.type === 'switch_default'
                        ? c.childrenForFieldName('body')
                        : c.namedChildren.filter(x => x.type !== 'switch_label');
                    for (const s of stmts) {
                        if (s.type === 'expression' || s.type.endsWith('_expression') || s.type === 'identifier' || s.type.endsWith('literal')) {
                            out = this.stmt(b => `yield(${b.expr(s)})`, out).out;
                        }
                        else
                            out = this.statement(s, out);
                    }
                    if (c.type === 'switch_rule') {
                        ctx.breaks.push(...out);
                        fall = [];
                    }
                    else
                        fall = out;
                }
                this.loops.pop();
                return [...next, ...fall, ...ctx.breaks, ...(sawDefault ? [] : [])];
            }
            case 'try_statement':
            case 'try_with_resources_statement': {
                let out = incoming;
                const resources = node.childForFieldName('resources');
                if (resources)
                    for (const r of resources.namedChildren) {
                        const name = r.childForFieldName('name');
                        const value = r.childForFieldName('value');
                        out = this.stmt(b => `res(${name ? b.target(name, false) : ''},${value ? b.expr(value) : b.expr(r)})`, out).out;
                    }
                const p = this.stmt(() => 'try', out);
                const body = node.childForFieldName('body');
                let tOut = body ? this.statement(body, [{ from: p.id, label: 'T' }]) : [{ from: p.id, label: 'T' }];
                const catches = node.namedChildren.filter(c => c.type === 'catch_clause');
                for (const c of catches) {
                    const param = c.childForFieldName('parameter') ?? c.namedChildren.find(x => x.type === 'catch_formal_parameter') ?? null;
                    const pname = param ? (param.childForFieldName('name') ?? (param.type === 'identifier' ? param : null)) : null;
                    const cn = this.stmt(b => `catch(${pname ? b.target(pname, false) : ''})`, [{ from: p.id, label: 'X' }]);
                    const cbody = c.childForFieldName('body');
                    tOut = [...tOut, ...(cbody ? this.statement(cbody, cn.out) : cn.out)];
                }
                const fin = node.namedChildren.find(c => c.type === 'finally_clause');
                if (fin) {
                    const fb = fin.childForFieldName('body') ?? fin.namedChildren[0];
                    if (fb)
                        tOut = this.statement(fb, tOut);
                }
                return tOut;
            }
            case 'synchronized_statement': {
                const body = node.childForFieldName('body') ?? node.namedChildren[node.namedChildren.length - 1];
                return body ? this.statement(body, incoming) : incoming;
            }
            case 'assert_statement':
                return this.stmt(b => `assert(${node.namedChildren.map(c => b.expr(c)).join(',')})`, incoming).out;
            default:
                return this.stmt(b => b.expr(node), incoming).out;
        }
    }
    loopBody(head, body, continueTo) {
        const ctx = { breaks: [], continueTo, continues: [] };
        this.loops.push(ctx);
        const out = body ? this.statement(body, [{ from: head, label: 'T' }]) : [{ from: head, label: 'T' }];
        this.loops.pop();
        this.connect(out, head);
        return [{ from: head, label: 'F' }, ...ctx.breaks];
    }
    /**
     * Reaching definitions over the statement CFG, one edge per (def, use slot).
     * A definition is a (node, variable) pair; the sets are bitsets over those
     * pairs and the transfer function is `gen | (in & ~kill)`.
     */
    dataEdges() {
        const n = this.nodes.length;
        const succ = Array.from({ length: n }, () => []);
        const pred = Array.from({ length: n }, () => []);
        for (const e of this.cfg) {
            succ[e.from].push(e.to);
            pred[e.to].push(e.from);
        }
        // Number the definitions; group them by variable.
        const defNode = [];
        const defsOfVar = new Map();
        const nodeDefs = Array.from({ length: n }, () => []);
        for (let v = 0; v < n; v++) {
            for (const variable of this.nodes[v].defs) {
                const id = defNode.length;
                defNode.push(v);
                nodeDefs[v].push(id);
                const list = defsOfVar.get(variable);
                if (list)
                    list.push(id);
                else
                    defsOfVar.set(variable, [id]);
            }
        }
        const D = defNode.length;
        if (D === 0)
            return [];
        const W = (D + 31) >>> 5;
        const kill = new Array(n);
        const gen = new Array(n);
        for (let v = 0; v < n; v++) {
            const k = new Uint32Array(W);
            const g = new Uint32Array(W);
            for (const variable of this.nodes[v].defs)
                for (const d of defsOfVar.get(variable))
                    k[d >>> 5] |= 1 << (d & 31);
            for (const d of nodeDefs[v])
                g[d >>> 5] |= 1 << (d & 31);
            kill[v] = k;
            gen[v] = g;
        }
        const inSets = Array.from({ length: n }, () => new Uint32Array(W));
        const outSets = Array.from({ length: n }, () => new Uint32Array(W));
        for (let v = 0; v < n; v++)
            outSets[v].set(gen[v]);
        for (let changed = true; changed;) {
            changed = false;
            for (let v = 0; v < n; v++) {
                const inn = inSets[v];
                inn.fill(0);
                for (const p of pred[v]) {
                    const o = outSets[p];
                    for (let w = 0; w < W; w++)
                        inn[w] |= o[w];
                }
                const out = outSets[v];
                const k = kill[v];
                const g = gen[v];
                for (let w = 0; w < W; w++) {
                    const x = (g[w] | (inn[w] & ~k[w])) >>> 0;
                    if (x !== out[w]) {
                        out[w] = x;
                        changed = true;
                    }
                }
            }
        }
        const edges = [];
        for (let v = 0; v < n; v++) {
            const node = this.nodes[v];
            const inn = inSets[v];
            for (const variable of node.uses) {
                const list = defsOfVar.get(variable);
                if (!list)
                    continue;
                const useSlot = node.slots.indexOf(variable);
                for (const d of list) {
                    if ((inn[d >>> 5] & (1 << (d & 31))) === 0)
                        continue;
                    const from = defNode[d];
                    const defSlot = from === 0 ? `p${this.params.indexOf(variable)}` : `v${this.nodes[from].slots.indexOf(variable)}`;
                    edges.push({ from, to: v, label: `d:${defSlot}>v${useSlot}` });
                }
            }
        }
        return edges;
    }
    /** Control dependences from the post-dominator tree (Ferrante, Ottenstein and Warren). */
    controlEdges() {
        const n = this.nodes.length;
        const exit = this.exitId;
        const reversed = {
            blocks: this.nodes.map((_x, i) => ({ id: i, type: i === exit ? 'entry' : 'normal', start_line: 0, end_line: 0 })),
            edges: this.cfg.map(e => ({ from: e.to, to: e.from, type: 'sequential' })),
        };
        // Nodes that cannot reach the exit (an endless loop) get a virtual edge to it.
        const reach = new Set([exit]);
        const stack = [exit];
        const rsucc = Array.from({ length: n }, () => []);
        for (const e of this.cfg)
            rsucc[e.to].push(e.from);
        while (stack.length > 0) {
            const v = stack.pop();
            for (const p of rsucc[v])
                if (!reach.has(p)) {
                    reach.add(p);
                    stack.push(p);
                }
        }
        for (let i = 0; i < n; i++)
            if (!reach.has(i))
                reversed.edges.push({ from: exit, to: i, type: 'sequential' });
        const pdom = new DominatorGraph(reversed, exit);
        const edges = new Map();
        for (const e of this.cfg) {
            if (e.label === '')
                continue;
            const stop = pdom.immediateDominator(e.from);
            let cur = e.to;
            const seen = new Set();
            while (cur !== null && cur !== stop && !seen.has(cur)) {
                seen.add(cur);
                if (cur !== exit) {
                    const ce = { from: e.from, to: cur, label: `c:${e.label}` };
                    edges.set(`${ce.from}>${ce.to}>${ce.label}`, ce);
                }
                cur = pdom.immediateDominator(cur);
            }
        }
        // Statements that run whenever the function runs depend on the entry.
        const dependent = new Set([...edges.values()].map(e => e.to));
        for (let i = 1; i < n; i++) {
            if (i !== exit && !dependent.has(i))
                edges.set(`0>${i}>c:E`, { from: 0, to: i, label: 'c:E' });
        }
        return [...edges.values()];
    }
}
/** The erased signature of a function node: arity, parameter types and return type. */
export function erasedSignature(paramTypes, returnType) {
    return `${paramTypes.length}:${paramTypes.map(eraseType).join(',')}->${eraseType(returnType)}`;
}
export { unwrap };
//# sourceMappingURL=graph.js.map