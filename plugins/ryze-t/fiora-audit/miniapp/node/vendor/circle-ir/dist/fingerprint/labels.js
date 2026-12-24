/**
 * Name-free statement labels for the function fingerprint (`fp@0`).
 *
 * A label keeps the operation, library names, small literals and an erased
 * type vocabulary. It never keeps a local, parameter, field, method or type
 * name declared in the file: those become slots (`v0`, `v1`, … in order of
 * first appearance inside the statement) or a fixed marker (`self`, `local`,
 * `type`, `get`, `set`), so renaming them leaves every label unchanged.
 */
const NUMERIC = new Set([
    'int', 'long', 'short', 'byte', 'double', 'float', 'char', 'number', 'bigint',
    'Integer', 'Long', 'Short', 'Byte', 'Double', 'Float', 'BigDecimal', 'BigInteger', 'Number',
]);
const LISTS = new Set(['List', 'ArrayList', 'LinkedList', 'Collection', 'Set', 'HashSet', 'TreeSet', 'Iterable', 'Array', 'ReadonlyArray', 'Deque', 'ArrayDeque', 'Queue', 'Stream']);
const MAPS = new Set(['Map', 'HashMap', 'TreeMap', 'LinkedHashMap', 'Record', 'ConcurrentHashMap', 'WeakMap']);
const ASYNC = new Set(['Promise', 'CompletableFuture', 'Future', 'Mono', 'Flux']);
/** The text before the first `<` (drops type arguments), or all of it when there is none. */
function beforeTypeArgs(text) {
    const i = text.indexOf('<');
    return i < 0 ? text : text.slice(0, i);
}
/**
 * Erase a written type to the fixed vocabulary: `num`, `bool`, `str`,
 * `void`, `list`, `map`, `async`, `fn`, `any` (unwritten) or `obj`.
 */
export function eraseType(text) {
    if (text == null)
        return 'any';
    let t = text.trim().replace(/^:\s*/, '');
    if (t === '')
        return 'any';
    if (t.endsWith('[]') || t.startsWith('['))
        return 'list';
    if (t.includes('=>'))
        return 'fn';
    t = beforeTypeArgs(t).replace(/\?$/, '').trim();
    const last = t.split('.').pop() ?? t;
    if (NUMERIC.has(last))
        return 'num';
    if (last === 'boolean' || last === 'Boolean')
        return 'bool';
    if (last === 'String' || last === 'string' || last === 'Character' || last === 'CharSequence')
        return 'str';
    if (last === 'void' || last === 'undefined' || last === 'Void' || last === 'never')
        return 'void';
    if (LISTS.has(last))
        return 'list';
    if (MAPS.has(last))
        return 'map';
    if (ASYNC.has(last))
        return 'async';
    if (last === 'any' || last === 'unknown' || last === 'Object' || last === 'object')
        return 'any';
    return 'obj';
}
const OPERATOR_ALIASES = { '===': '==', '!==': '!=', '>>>': '>>>' };
/** Small integers and short strings are kept; everything else is bucketed. */
export function literalLabel(node) {
    const t = node.type;
    const text = node.text;
    if (t === 'true' || t === 'false')
        return text;
    if (t === 'null_literal' || t === 'null' || t === 'undefined')
        return 'null';
    if (t === 'string_literal' || t === 'string' || t === 'character_literal' || t === 'text_block') {
        const body = text.length >= 2 ? text.slice(1, -1) : text;
        return body.length <= 24 ? `s:${JSON.stringify(body)}` : `s~${String(body.length).length}`;
    }
    // numbers
    const clean = text.replace(/_/g, '').replace(/[lLfFdDnN]$/, '');
    if (/^-?(0x[0-9a-f]+|0b[01]+|0o?[0-7]+|\d+)$/i.test(clean)) {
        const n = Number(clean.replace(/^0(?=[0-7]+$)/, '0o'));
        if (Number.isFinite(n) && Math.abs(n) <= 256)
            return `n:${n}`;
        return `n~${clean.length}`;
    }
    const f = Number(clean);
    if (Number.isFinite(f) && clean.length <= 8)
        return `n:${f}`;
    return 'n~f';
}
const LITERALS = new Set([
    'decimal_integer_literal', 'hex_integer_literal', 'octal_integer_literal', 'binary_integer_literal',
    'decimal_floating_point_literal', 'hex_floating_point_literal', 'number',
    'string_literal', 'string', 'character_literal', 'text_block',
    'true', 'false', 'null_literal', 'null', 'undefined',
]);
const FUNCTION_NODES = new Set([
    'lambda_expression', 'arrow_function', 'function_expression', 'function', 'generator_function',
]);
const TYPE_ONLY = new Set([
    'type_annotation', 'type_arguments', 'type_parameters', 'type_identifier', 'predefined_type',
    'generic_type', 'scoped_type_identifier', 'comment', 'line_comment', 'block_comment', 'decorator',
    'marker_annotation', 'annotation', 'modifiers',
]);
/** Builds one statement's label; slots are numbered in first-appearance order. */
export class LabelBuilder {
    scope;
    slots = [];
    slotIndex = new Map();
    uses = new Set();
    defs = new Set();
    constructor(scope) {
        this.scope = scope;
    }
    result(label) {
        return { label, slots: this.slots, uses: this.uses, defs: this.defs };
    }
    /** A slot for a variable; `def` records a write, otherwise a read. */
    slot(variable, def, alsoUse = false) {
        let i = this.slotIndex.get(variable);
        if (i === undefined) {
            i = this.slots.length;
            this.slots.push(variable);
            this.slotIndex.set(variable, i);
        }
        if (def)
            this.defs.add(variable);
        if (!def || alsoUse)
            this.uses.add(variable);
        return `v${i}`;
    }
    /** Label of an assignment target (a write). */
    target(node, alsoUse) {
        const n = unwrap(node);
        if (n.type === 'identifier' || n.type === 'shorthand_property_identifier_pattern') {
            const name = n.text;
            if (this.scope.locals.has(name))
                return this.slot(name, true, alsoUse);
            if (this.scope.language === 'java' && !this.scope.captured.has(name)) {
                return `set(${this.slot(`f:${name}`, true, alsoUse)})`;
            }
            return this.scope.captured.has(name) ? 'cap:set' : `g:${name}`;
        }
        if (n.type === 'field_access' || n.type === 'member_expression') {
            const obj = n.childForFieldName('object');
            const prop = n.childForFieldName('field') ?? n.childForFieldName('property');
            if (obj && prop && (obj.type === 'this' || obj.type === 'super')) {
                return `set(${this.slot(`f:${prop.text}`, true, alsoUse)})`;
            }
            return `set(${obj ? this.expr(obj) : '?'},${prop ? this.member(prop.text) : '?'})`;
        }
        if (n.type === 'array_access' || n.type === 'subscript_expression') {
            const arr = n.childForFieldName('array') ?? n.childForFieldName('object');
            const idx = n.childForFieldName('index');
            // An element write reads and writes the whole collection.
            return `iset(${arr ? this.target(arr, true) : '?'},${idx ? this.expr(idx) : '?'})`;
        }
        if (n.type === 'array_pattern' || n.type === 'object_pattern') {
            return `pat(${n.namedChildren.filter(isValue).map(c => this.target(c.childForFieldName('value') ?? c, alsoUse)).join(',')})`;
        }
        return this.expr(n);
    }
    member(name) {
        return this.scope.names.members.has(name) || this.scope.names.methods.has(name) ? 'm' : `.${name}`;
    }
    identifier(name) {
        const s = this.scope;
        if (s.locals.has(name))
            return this.slot(name, false);
        if (s.captured.has(name))
            return 'cap';
        if (s.names.imports.has(name))
            return s.names.imports.get(name);
        if (s.names.types.has(name))
            return 'type';
        if (s.names.functions.has(name))
            return 'local';
        if (s.language === 'java') {
            // An unqualified lower-case name that is not a local is a field of the class.
            if (/^[a-z_$]/.test(name))
                return `get(${this.slot(`f:${name}`, false)})`;
            return `g:${name}`;
        }
        return `g:${name}`;
    }
    callee(fn, name, obj) {
        const s = this.scope;
        if (name && (obj == null || obj.type === 'this' || obj.type === 'super')) {
            const n = name.text;
            if (s.selfName !== null && n === s.selfName)
                return 'self';
            if (s.locals.has(n))
                return `dyn(${this.slot(n, false)})`;
            if (s.captured.has(n))
                return 'dyn(cap)';
            if (s.names.functions.has(n))
                return 'local';
            if (s.names.imports.has(n))
                return s.names.imports.get(n);
            return s.language === 'java' ? 'local' : `lib:${n}`;
        }
        if (name && obj) {
            const n = name.text;
            if (s.names.methods.has(n))
                return `local(${this.expr(obj)})`;
            const o = unwrap(obj);
            if (o.type === 'identifier' && !s.locals.has(o.text) && !s.captured.has(o.text) && !s.names.types.has(o.text) && !s.names.imports.has(o.text)) {
                if (s.language !== 'java' || /^[A-Z]/.test(o.text))
                    return `lib:${o.text}.${n}`;
            }
            return `lib:.${n}(${this.expr(obj)})`;
        }
        return fn ? `dyn(${this.expr(fn)})` : 'dyn';
    }
    /** Label of an expression (a read). */
    expr(node) {
        const n = unwrap(node);
        const t = n.type;
        if (LITERALS.has(t))
            return literalLabel(n);
        if (FUNCTION_NODES.has(t)) {
            const captured = new Set([...this.scope.captured, ...this.scope.locals]);
            for (const name of freeNames(n))
                if (this.scope.locals.has(name))
                    this.slot(name, false);
            return `closure:${this.scope.closure(n, captured)}`;
        }
        switch (t) {
            case 'identifier':
            case 'shorthand_property_identifier':
                return this.identifier(n.text);
            case 'this':
                return 'this';
            case 'super':
                return 'super';
            case 'binary_expression': {
                const op = operatorOf(n);
                const l = n.childForFieldName('left');
                const r = n.childForFieldName('right');
                return `(${l ? this.expr(l) : '?'}${OPERATOR_ALIASES[op] ?? op}${r ? this.expr(r) : '?'})`;
            }
            case 'unary_expression': {
                const op = operatorOf(n);
                const a = n.childForFieldName('operand') ?? n.childForFieldName('argument') ?? n.namedChildren[0];
                return `${op}(${a ? this.expr(a) : '?'})`;
            }
            case 'update_expression': {
                const a = n.childForFieldName('argument') ?? n.namedChildren[0];
                const op = n.text.includes('++') ? '++' : '--';
                return `upd${op}(${a ? this.target(a, true) : '?'})`;
            }
            case 'assignment_expression':
            case 'augmented_assignment_expression': {
                const op = operatorOf(n) || '=';
                const l = n.childForFieldName('left');
                const r = n.childForFieldName('right');
                const rv = r ? this.expr(r) : '?';
                return `asg${op}(${l ? this.target(l, op !== '=') : '?'},${rv})`;
            }
            case 'method_invocation': {
                const obj = n.childForFieldName('object');
                const name = n.childForFieldName('name');
                const args = n.childForFieldName('arguments');
                return `call:${this.callee(null, name, obj)}(${args ? this.args(args) : ''})`;
            }
            case 'call_expression': {
                const fn = n.childForFieldName('function');
                const args = n.childForFieldName('arguments');
                let callee;
                const f = fn ? unwrap(fn) : null;
                if (f && f.type === 'identifier')
                    callee = this.callee(null, f, null);
                else if (f && f.type === 'member_expression')
                    callee = this.callee(null, f.childForFieldName('property'), f.childForFieldName('object'));
                else
                    callee = this.callee(f, null, null);
                return `call:${callee}(${args ? this.args(args) : ''})`;
            }
            case 'object_creation_expression':
            case 'new_expression': {
                const ty = n.childForFieldName('type') ?? n.childForFieldName('constructor');
                const args = n.childForFieldName('arguments');
                const name = ty ? beforeTypeArgs(ty.text) : '?';
                const label = this.scope.names.types.has(name) ? 'type' : eraseType(name) === 'obj' ? name : eraseType(name);
                return `new:${label}(${args ? this.args(args) : ''})`;
            }
            case 'field_access':
            case 'member_expression': {
                const obj = n.childForFieldName('object');
                const prop = n.childForFieldName('field') ?? n.childForFieldName('property');
                if (obj && prop && (obj.type === 'this' || obj.type === 'super'))
                    return `get(${this.slot(`f:${prop.text}`, false)})`;
                if (obj && prop && obj.type === 'identifier' && this.scope.language === 'java' && /^[A-Z]/.test(obj.text) && !this.scope.locals.has(obj.text)) {
                    return this.scope.names.types.has(obj.text) ? `get(${this.slot(`f:${prop.text}`, false)})` : `g:${obj.text}.${prop.text}`;
                }
                return `get(${obj ? this.expr(obj) : '?'},${prop ? this.member(prop.text) : '?'})`;
            }
            case 'array_access':
            case 'subscript_expression': {
                const arr = n.childForFieldName('array') ?? n.childForFieldName('object');
                const idx = n.childForFieldName('index');
                return `idx(${arr ? this.expr(arr) : '?'},${idx ? this.expr(idx) : '?'})`;
            }
            case 'ternary_expression': {
                const c = n.childForFieldName('condition');
                const a = n.childForFieldName('consequence');
                const b = n.childForFieldName('alternative');
                return `?(${c ? this.expr(c) : '?'},${a ? this.expr(a) : '?'},${b ? this.expr(b) : '?'})`;
            }
            case 'cast_expression': {
                const ty = n.childForFieldName('type');
                const v = n.childForFieldName('value');
                return `cast:${eraseType(ty?.text)}(${v ? this.expr(v) : '?'})`;
            }
            case 'as_expression':
            case 'satisfies_expression':
            case 'non_null_expression':
                return n.namedChildren[0] ? this.expr(n.namedChildren[0]) : '?';
            case 'instanceof_expression': {
                const l = n.childForFieldName('left') ?? n.namedChildren[0];
                const r = n.childForFieldName('right') ?? n.namedChildren[1];
                return `instanceof(${l ? this.expr(l) : '?'},${r ? (this.scope.names.types.has(r.text) ? 'type' : eraseType(r.text)) : '?'})`;
            }
            case 'template_string':
                return `tpl(${n.namedChildren.filter(c => c.type === 'template_substitution').map(c => (c.namedChildren[0] ? this.expr(c.namedChildren[0]) : '?')).join(',')})`;
            case 'array':
            case 'array_initializer':
                return `arr(${n.namedChildren.filter(isValue).map(c => this.expr(c)).join(',')})`;
            case 'array_creation_expression':
                return `newarr(${n.namedChildren.filter(c => !TYPE_ONLY.has(c.type) && !/type$/.test(c.type)).map(c => this.expr(c)).join(',')})`;
            case 'object':
                return `obj(${n.namedChildren.filter(isValue).map(c => {
                    if (c.type === 'pair') {
                        const v = c.childForFieldName('value');
                        return v ? this.expr(v) : '?';
                    }
                    return this.expr(c);
                }).join(',')})`;
            case 'await_expression':
                return `await(${n.namedChildren[0] ? this.expr(n.namedChildren[0]) : '?'})`;
            case 'method_reference':
                return 'mref';
            case 'dimensions_expr':
                return n.namedChildren[0] ? this.expr(n.namedChildren[0]) : '?';
            default: {
                const kids = n.namedChildren.filter(isValue);
                return `${t}(${kids.map(c => this.expr(c)).join(',')})`;
            }
        }
    }
    args(argList) {
        return argList.namedChildren.filter(isValue).map(a => this.expr(a)).join(',');
    }
}
function isValue(n) {
    return !TYPE_ONLY.has(n.type) && n.type !== 'comment';
}
export function unwrap(node) {
    let n = node;
    while (n.type === 'parenthesized_expression' && n.namedChildren.length > 0)
        n = n.namedChildren[0];
    return n;
}
function operatorOf(n) {
    const op = n.childForFieldName('operator');
    if (op)
        return op.text;
    for (const c of n.children)
        if (!c.isNamed)
            return c.text;
    return '?';
}
/** Identifiers read anywhere inside `node` (used for a nested function's captures). */
export function freeNames(node) {
    const out = new Set();
    const stack = [node];
    while (stack.length > 0) {
        const n = stack.pop();
        if (n.type === 'identifier')
            out.add(n.text);
        for (const c of n.namedChildren)
            stack.push(c);
    }
    return out;
}
//# sourceMappingURL=labels.js.map