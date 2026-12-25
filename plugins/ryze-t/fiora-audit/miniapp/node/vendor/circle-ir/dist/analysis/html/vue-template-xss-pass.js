/**
 * Vue template HTML sinks
 *
 * A Vue Single-File Component's `<template>` writes raw HTML through the
 * attribute bindings `v-html`, `v-bind:innerHTML` / `:innerHTML` and
 * `v-bind:outerHTML` / `:outerHTML` (CWE-79). `v-text` and `{{ … }}` write
 * text, which the browser escapes, so they are not sinks.
 *
 * The bound expression is evaluated against the component's script: the
 * top-level bindings of `<script setup>`, or the `data()`, `computed`,
 * `methods` and `setup()` members of an Options API component. Rather than
 * guess which names carry taint, this module builds a probe copy of a script
 * block in which each binding becomes an ordinary DOM sink
 * (`<marker>.innerHTML = (<expr>)`). `analyzeMarkupFile()` runs the normal
 * JS/TS analysis on the probe, and the flows that end at a probe sink are
 * mapped back to the template line. Sanitisers, `ref()` / `computed()`
 * wrappers and reassignments are then decided by the same engine that
 * decides them for plain JS.
 *
 * The probe keeps the script's line numbers. Template expressions are
 * appended after the script's last line (one per line), and Options API
 * member values are wrapped where they stand, without adding a line. The
 * returned values of a `<script setup>` `computed()` getter are wrapped the
 * same way, so a value the getter builds from `location.href` (split, indexed,
 * parsed with `URLSearchParams`) is reported from the line that reads it.
 */
import { findChildByType, stripQuotes } from './html-extractor.js';
/**
 * Template attribute bindings that write raw HTML. `v-text` is excluded:
 * it writes `textContent`, which the browser escapes.
 */
const DANGEROUS_BINDINGS = new Set([
    'v-html',
    'v-bind:innerhtml',
    ':innerhtml',
    'v-bind:outerhtml',
    ':outerhtml',
]);
/** Receiver of every probe sink; never a name a component would use. */
export const VUE_PROBE_SINK = '__vueTemplateHtml__';
/** Most bindings probed in one file; past it the rest are skipped. */
const MAX_BINDINGS = 16;
const ID_RE = /(?<![\w$.])([A-Za-z_$][\w$]*)/g;
/** Words that never name a component member. */
const RESERVED = new Set([
    'true', 'false', 'null', 'undefined', 'this', 'new', 'typeof',
    'void', 'delete', 'instanceof', 'in', 'of', 'NaN', 'Infinity',
    'Math', 'Number', 'String', 'Boolean', 'Array', 'Object', 'JSON',
]);
/**
 * Every raw-HTML binding in the template whose expression could name script
 * data (a literal such as `v-html="'<b>x</b>'"` is skipped).
 */
export function collectVueHtmlBindings(rootNode) {
    const out = [];
    const stack = [rootNode];
    while (stack.length > 0) {
        const node = stack.pop();
        if (node.type === 'script_element' || node.type === 'style_element')
            continue;
        if (node.type === 'start_tag' || node.type === 'self_closing_tag') {
            for (let i = 0; i < node.childCount; i++) {
                const attr = node.child(i);
                if (!attr || attr.type !== 'attribute')
                    continue;
                const nameNode = findChildByType(attr, 'attribute_name');
                if (!nameNode || !DANGEROUS_BINDINGS.has(nameNode.text.toLowerCase()))
                    continue;
                const valueNode = findChildByType(attr, 'quoted_attribute_value') ?? findChildByType(attr, 'attribute_value');
                if (!valueNode)
                    continue;
                const expression = stripQuotes(valueNode.text).trim();
                if (!expression || referencedNames(expression).length === 0)
                    continue;
                out.push({ attribute: nameNode.text, expression, line: nameNode.startPosition.row + 1 });
            }
        }
        for (let i = node.childCount - 1; i >= 0; i--) {
            const c = node.child(i);
            if (c)
                stack.push(c);
        }
    }
    out.sort((a, b) => a.line - b.line);
    return out.slice(0, MAX_BINDINGS);
}
/**
 * The `.vue` file's text outside its `<script>` and `<style>` blocks (blanked
 * in place): what the template can name.
 */
export function vueTemplateText(rootNode, code) {
    let out = code;
    const stack = [rootNode];
    while (stack.length > 0) {
        const node = stack.pop();
        if (node.type === 'script_element' || node.type === 'style_element') {
            if (code.slice(node.startIndex, node.endIndex) === node.text) {
                out = out.slice(0, node.startIndex) + ' '.repeat(node.endIndex - node.startIndex) + out.slice(node.endIndex);
            }
            continue;
        }
        for (let i = 0; i < node.childCount; i++) {
            const c = node.child(i);
            if (c)
                stack.push(c);
        }
    }
    return out;
}
/** Free identifiers an expression reads (not property names, not keywords, not inside strings). */
function referencedNames(expression) {
    const code = expression.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, '""');
    const names = [];
    ID_RE.lastIndex = 0;
    let m;
    while ((m = ID_RE.exec(code)) !== null) {
        if (!RESERVED.has(m[1]) && !names.includes(m[1]))
            names.push(m[1]);
    }
    return names;
}
/**
 * The member an expression reads when it is a plain reference (`note`,
 * `state.text`, `render()`, `render(id)`), or null. Only such expressions are
 * followed into Options API members; anything else (`sanitize(note)`) is
 * probed as written, so a wrapping call is never skipped over.
 */
function memberRoot(expression) {
    const m = /^([A-Za-z_$][\w$]*)(?:\??\.[A-Za-z_$][\w$]*)*(?:\([^()]*\))?$/.exec(expression.replace(/\s+/g, ''));
    return m && !RESERVED.has(m[1]) ? m[1] : null;
}
/**
 * Value expressions of the Options API members of `export default { … }` /
 * `export default defineComponent({ … })`, by member name: `computed` and
 * `methods` functions (their `return` values), and the keys of the objects
 * returned by `data()` and `setup()`.
 */
function optionsApiMembers(root, code) {
    const members = new Map();
    const add = (name, node) => {
        if (!node || code.slice(node.startIndex, node.endIndex) !== node.text)
            return;
        const list = members.get(name) ?? [];
        list.push({ start: node.startIndex, end: node.endIndex, line: node.startPosition.row + 1 });
        members.set(name, list);
    };
    for (let i = 0; i < root.childCount; i++) {
        const stmt = root.child(i);
        if (!stmt || stmt.type !== 'export_statement' || !findChildByType(stmt, 'default'))
            continue;
        let value = stmt.childForFieldName('value');
        if (value?.type === 'call_expression') {
            value = value.childForFieldName('arguments')?.namedChild(0) ?? null;
        }
        if (!value || value.type !== 'object')
            continue;
        for (const [key, member] of objectMembers(value)) {
            if (key === 'computed' || key === 'methods') {
                if (member.type !== 'pair')
                    continue;
                const group = member.childForFieldName('value');
                if (group?.type !== 'object')
                    continue;
                for (const [name, fn] of objectMembers(group)) {
                    for (const ret of functionReturns(fn))
                        add(name, ret);
                }
            }
            else if (key === 'data' || key === 'setup') {
                for (const ret of functionReturns(member)) {
                    const obj = unwrapParens(ret);
                    if (obj.type !== 'object')
                        continue;
                    for (const [name, prop] of objectMembers(obj)) {
                        if (prop.type === 'pair')
                            add(name, prop.childForFieldName('value'));
                        else if (prop.type === 'shorthand_property_identifier')
                            add(name, prop);
                    }
                }
            }
        }
    }
    return members;
}
/**
 * The top-level `computed()` bindings of a script block (`<script setup>`):
 * `const name = computed(() => …)`, `computed(function () { … })` and
 * `computed({ get() { … } })`. Each returned expression of the getter is a
 * member value, so the value is decided inside the getter, where its source is
 * read, and not at the `computed(` line. A returned value built from literals
 * alone (`ok ? '<b>yes</b>' : 'UNKNOWN'`) carries no input and is not wrapped.
 *
 * @returns the line of each binding's `computed(` call, by binding name
 */
function setupComputedMembers(root, code, members) {
    const decls = new Map();
    for (let i = 0; i < root.childCount; i++) {
        let stmt = root.child(i);
        if (stmt?.type === 'export_statement')
            stmt = stmt.childForFieldName('declaration');
        if (!stmt || (stmt.type !== 'lexical_declaration' && stmt.type !== 'variable_declaration'))
            continue;
        for (let j = 0; j < stmt.namedChildCount; j++) {
            const decl = stmt.namedChild(j);
            if (decl?.type !== 'variable_declarator')
                continue;
            const name = decl.childForFieldName('name');
            const value = decl.childForFieldName('value');
            if (name?.type !== 'identifier' || value?.type !== 'call_expression')
                continue;
            const callee = value.childForFieldName('function')?.text.replace(/\s+/g, '') ?? '';
            if (callee !== 'computed' && !/^[A-Za-z_$][\w$]*\.computed$/.test(callee))
                continue;
            const getter = value.childForFieldName('arguments')?.namedChild(0);
            if (!getter)
                continue;
            // `computed({ get() { … }, set(v) { … } })` reads through its getter.
            const fn = getter.type === 'object' ? objectMembers(getter).find(([k]) => k === 'get')?.[1] : getter;
            if (!fn)
                continue;
            const returns = fn.type === 'pair' || fn.type === 'method_definition' ? functionReturns(fn) : functionReturnsOf(fn);
            if (returns.length === 0)
                continue;
            const declLine = value.startPosition.row + 1;
            decls.set(name.text, declLine);
            for (const ret of returns) {
                if (literalValued(ret) || code.slice(ret.startIndex, ret.endIndex) !== ret.text)
                    continue;
                const list = members.get(name.text) ?? [];
                list.push({ start: ret.startIndex, end: ret.endIndex, line: ret.startPosition.row + 1 });
                members.set(name.text, list);
            }
        }
    }
    return decls;
}
/**
 * True when the expression's value is made of literals only: a string without
 * substitutions, a number, `true` / `false` / `null`, or a conditional or
 * concatenation of such values (the condition picks a literal; it is not part
 * of the value).
 */
function literalValued(node) {
    switch (node.type) {
        case 'string':
        case 'number':
        case 'true':
        case 'false':
        case 'null':
            return true;
        case 'template_string':
            return !node.namedChildren.some((c) => c?.type === 'template_substitution');
        case 'parenthesized_expression':
            return node.namedChildCount === 1 && literalValued(node.namedChild(0));
        case 'ternary_expression': {
            const a = node.childForFieldName('consequence');
            const b = node.childForFieldName('alternative');
            return !!a && !!b && literalValued(a) && literalValued(b);
        }
        case 'binary_expression': {
            if (node.childForFieldName('operator')?.text !== '+')
                return false;
            const l = node.childForFieldName('left');
            const r = node.childForFieldName('right');
            return !!l && !!r && literalValued(l) && literalValued(r);
        }
        default:
            return false;
    }
}
/** The returned expressions of a function or arrow function node. */
function functionReturnsOf(fn) {
    if (!['function_expression', 'function', 'arrow_function'].includes(fn.type))
        return [];
    const body = fn.childForFieldName('body');
    if (!body)
        return [];
    if (body.type !== 'statement_block')
        return [body];
    return returnsIn(body);
}
/** `return` arguments in a function body, not counting nested functions. */
function returnsIn(body) {
    const out = [];
    const stack = [body];
    while (stack.length > 0) {
        const n = stack.pop();
        if (n !== body && /function|arrow_function|method_definition|class/.test(n.type))
            continue;
        if (n.type === 'return_statement') {
            const arg = n.namedChild(0);
            if (arg)
                out.push(arg);
            continue;
        }
        for (let i = n.childCount - 1; i >= 0; i--) {
            const c = n.child(i);
            if (c)
                stack.push(c);
        }
    }
    return out;
}
/** `key → member node` for the pairs, methods and shorthand keys of an object literal. */
function objectMembers(obj) {
    const out = [];
    for (let i = 0; i < obj.namedChildCount; i++) {
        const m = obj.namedChild(i);
        if (!m)
            continue;
        if (m.type === 'shorthand_property_identifier') {
            out.push([m.text, m]);
            continue;
        }
        if (m.type !== 'pair' && m.type !== 'method_definition')
            continue;
        const keyNode = m.childForFieldName(m.type === 'pair' ? 'key' : 'name');
        if (!keyNode)
            continue;
        out.push([stripQuotes(keyNode.text), m]);
    }
    return out;
}
function unwrapParens(node) {
    let n = node;
    while (n.type === 'parenthesized_expression' && n.namedChild(0))
        n = n.namedChild(0);
    return n;
}
/**
 * The returned expressions of a member that is a function: a method
 * (`name() { … }`), a `name: function () { … }` / arrow pair, or a computed
 * `{ get() { … } }`. Returns inside nested functions are not the member's.
 */
function functionReturns(member) {
    let fn = member;
    if (member.type === 'pair') {
        fn = member.childForFieldName('value');
        if (fn?.type === 'object') {
            const getter = objectMembers(fn).find(([k]) => k === 'get');
            fn = getter ? getter[1] : null;
            if (fn?.type === 'pair')
                fn = fn.childForFieldName('value');
        }
    }
    if (!fn)
        return [];
    if (!['method_definition', 'function_expression', 'function', 'arrow_function'].includes(fn.type))
        return [];
    const body = fn.childForFieldName('body');
    if (!body)
        return [];
    if (body.type !== 'statement_block')
        return [body];
    return returnsIn(body);
}
/**
 * Probe copies of one script block covering every binding. Each binding's
 * expression is appended as a sink statement; when the expression is a plain
 * reference to an Options API member, that member's value expressions are
 * wrapped as sinks too. Two bindings never share a probe line: a binding
 * whose wrapped lines collide with an earlier one goes to another probe.
 *
 * @param code - the script block's text
 * @param scriptRoot - its JS/TS syntax tree, or null when it did not parse
 */
export function buildVueTemplateProbes(code, scriptRoot, bindings) {
    if (bindings.length === 0)
        return [];
    const scriptLineCount = code.split('\n').length;
    const members = scriptRoot ? optionsApiMembers(scriptRoot, code) : new Map();
    const computedDecls = scriptRoot ? setupComputedMembers(scriptRoot, code, members) : new Map();
    const groups = [];
    for (const binding of bindings) {
        const root = memberRoot(binding.expression);
        const wraps = root ? members.get(root) ?? [] : [];
        let group = groups.find((g) => wraps.every((w) => !g.wraps.has(w.line)));
        if (!group) {
            group = { bindings: [], wraps: new Map(), getterDeclLines: new Set() };
            groups.push(group);
        }
        group.bindings.push(binding);
        for (const w of wraps)
            group.wraps.set(w.line, { wrap: w, binding });
        const declLine = root ? computedDecls.get(root) : undefined;
        if (declLine !== undefined)
            group.getterDeclLines.add(declLine);
    }
    return groups.map((g) => {
        const sinkLines = new Map();
        let body = code;
        const edits = [...g.wraps.values()].sort((a, b) => b.wrap.start - a.wrap.start);
        for (const { wrap, binding } of edits) {
            const value = body.slice(wrap.start, wrap.end);
            // A shorthand key (`{ msg }`) becomes `msg: <sink> = (msg)`.
            const isShorthand = /^[A-Za-z_$][\w$]*$/.test(value) && body[wrap.end] !== '(' &&
                /[{,]\s*$/.test(body.slice(Math.max(0, wrap.start - 64), wrap.start));
            const replacement = `${isShorthand ? `${value}: ` : ''}${VUE_PROBE_SINK}.innerHTML = (${value})`;
            body = body.slice(0, wrap.start) + replacement + body.slice(wrap.end);
            sinkLines.set(wrap.line, binding);
        }
        const appended = g.bindings.map((b, i) => {
            sinkLines.set(scriptLineCount + 1 + i, b);
            const oneLine = b.expression.split('\n').map((part) => part.trim()).join(' ');
            return `;${VUE_PROBE_SINK}.innerHTML = (${oneLine});`;
        });
        return { code: `${body}\n${appended.join('\n')}`, sinkLines, scriptLineCount, getterDeclLines: g.getterDeclLines };
    });
}
/**
 * The template flows found by one probe, with their sinks and sources, in
 * `.vue` file lines.
 * Script lines move by `lineOffset - 1`; appended lines and probe sinks map
 * to the binding's template line. A flow the unmodified script already has is
 * not a template flow and is skipped.
 */
export function mapVueProbeFlows(probeIr, probe, lineOffset, scriptIr) {
    const shift = lineOffset - 1;
    const probeSinkLines = new Set(probeIr.taint.sinks.filter((s) => s.location.includes(VUE_PROBE_SINK)).map((s) => s.line));
    const own = new Set((scriptIr?.taint.flows ?? []).map((f) => `${f.source_line}:${f.sink_line}:${f.sink_type}`));
    const toFileLine = (line, binding) => line > probe.scriptLineCount ? binding.line : line + shift;
    const templateFlows = (probeIr.taint.flows ?? []).filter((flow) => flow.sink_type === 'xss' &&
        probe.sinkLines.has(flow.sink_line) &&
        probeSinkLines.has(flow.sink_line) &&
        !own.has(`${flow.source_line}:${flow.sink_line}:${flow.sink_type}`));
    // A `computed()` binding's value is decided at its getter's wrapped return
    // values. A source matched at the `computed(` line stands for a read inside
    // the getter: it is not followed to the template reference of the binding,
    // and a binding reached from a read in the getter is reported from that read.
    const fromGetterDecl = (f) => probe.getterDeclLines.has(f.source_line);
    const readInGetter = new Set(templateFlows.filter((f) => !fromGetterDecl(f)).map((f) => probe.sinkLines.get(f.sink_line)));
    const flows = [];
    const sinks = new Map();
    const sources = new Map();
    const seen = new Set();
    for (const flow of templateFlows) {
        const binding = probe.sinkLines.get(flow.sink_line);
        if (fromGetterDecl(flow) && (flow.sink_line > probe.scriptLineCount || readInGetter.has(binding)))
            continue;
        const sourceLine = toFileLine(flow.source_line, binding);
        const key = `${sourceLine}:${binding.line}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        const path = flow.path.map((step) => ({
            ...step,
            line: step.type === 'sink' ? binding.line : toFileLine(step.line, binding),
        }));
        flows.push({ ...flow, source_line: sourceLine, sink_line: binding.line, path });
        for (const src of probeIr.taint.sources) {
            if (src.line !== flow.source_line || src.type !== flow.source_type)
                continue;
            const mapped = { ...src, line: sourceLine };
            if (flow.source_line > probe.scriptLineCount)
                mapped.code = `${binding.attribute}="${binding.expression}"`;
            sources.set(`${sourceLine}:${src.type}:${src.location}`, mapped);
        }
        if (!sinks.has(binding.line)) {
            sinks.set(binding.line, {
                type: 'xss',
                cwe: 'CWE-79',
                location: `${binding.attribute}="${binding.expression}"`,
                line: binding.line,
                confidence: flow.confidence,
                method: binding.attribute,
                argPositions: [0],
                code: `${binding.attribute}="${binding.expression}"`,
            });
        }
    }
    return { flows, sinks: [...sinks.values()], sources: [...sources.values()] };
}
//# sourceMappingURL=vue-template-xss-pass.js.map