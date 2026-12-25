/**
 * Shape 1b of the CWE-1287 rule across files (see `js-untyped-query.ts`): a
 * `req.query.x as string` value an Express handler passes to a function of
 * another project file (`userService.findAll({ filter })`), which uses it as a
 * string or passes it on (`repo.findAllAsync({ filter })` →
 * `name.startsWith(filter)`). Calls are resolved with the project's
 * cross-file resolver, the way JS/TS taint follows them; the value is followed
 * as an argument or as a property of an object-literal argument, bound in the
 * callee by a parameter or a destructuring pattern, up to `MAX_HOPS` calls.
 * A `typeof` / `Array.isArray` check of the value in a callee stops it there.
 */
import { compact, paramName, splitParams, typeChecked, uncast } from './js-untyped-query.js';
import { passedOn, stringUse, withoutLogCalls } from './js-untyped-query-cast.js';
import { maskLiterals } from './passes/prototype-pollution-pass.js';
import { functionBodies, lineStarts } from './js-source-text.js';
const MAX_HOPS = 4;
const IDENT_RE = /^[A-Za-z_$][\w$]*$/;
/** How an argument expression carries `value`: as itself, or as the property `prop` of an object literal. */
function carriedBy(expression, value) {
    const e = uncast(compact(expression));
    if (e === value)
        return {};
    if (!e.startsWith('{') || !e.endsWith('}'))
        return undefined;
    for (const part of splitParams(e.slice(1, -1))) {
        const p = part.trim();
        if (p === value && IDENT_RE.test(p))
            return { prop: p };
        const colon = p.indexOf(':');
        if (colon <= 0)
            continue;
        const key = p.slice(0, colon).replace(/^['"]|['"]$/g, '');
        if (IDENT_RE.test(key) && uncast(p.slice(colon + 1)) === value)
            return { prop: key };
    }
    return undefined;
}
/** The name a callee parameter gives the value: `p`, `p.prop`, or the local a destructuring pattern binds `prop` to. */
function boundName(param, prop) {
    if (param === undefined)
        return undefined;
    const p = compact(param);
    if (p.startsWith('{')) {
        if (prop === undefined)
            return undefined;
        let depth = 0;
        let close = -1;
        for (let i = 0; i < p.length; i++) {
            if (p[i] === '{' || p[i] === '[' || p[i] === '(')
                depth++;
            else if ((p[i] === '}' || p[i] === ']' || p[i] === ')') && --depth === 0) {
                close = i;
                break;
            }
        }
        if (close < 0)
            return undefined;
        for (const part of splitParams(p.slice(1, close))) {
            const colon = part.indexOf(':');
            const key = (colon >= 0 ? part.slice(0, colon) : part).split('=')[0].trim();
            if (key !== prop)
                continue;
            const local = (colon >= 0 ? part.slice(colon + 1) : key).split('=')[0].trim();
            return IDENT_RE.test(local) ? local : undefined;
        }
        return undefined;
    }
    if (p.startsWith('[') || p.startsWith('...'))
        return undefined;
    const n = paramName(p);
    if (!IDENT_RE.test(n))
        return undefined;
    return prop === undefined ? n : `${n}.${prop}`;
}
/** The method a resolved FQN (`Type.method`) names in `ir` (as the cross-file resolver reads it). */
function methodByFqn(ir, fqn) {
    const parts = fqn.split('.');
    const name = parts.pop() ?? fqn;
    const owner = parts.pop();
    const typed = owner === undefined ? undefined : ir.types.find(t => t.name === owner && t.methods.some(m => m.name === name));
    return typed?.methods.find(m => m.name === name) ?? ir.types.flatMap(t => t.methods).find(m => m.name === name);
}
/**
 * A `CastReach` for `file`: the steps from a call there that passes the value
 * on to the string check it reaches in another project file.
 */
export function castReachIn(file, irs, sourceLines, resolver) {
    const bodies = new Map();
    const bodiesOf = (f) => {
        let b = bodies.get(f);
        if (!b) {
            const code = (sourceLines.get(f) ?? []).join('\n');
            b = functionBodies(maskLiterals(code), lineStarts(code));
            bodies.set(f, b);
        }
        return b;
    };
    const follow = (from, line, value, hop, seen) => {
        if (hop > MAX_HOPS)
            return undefined;
        const ir = irs.get(from);
        if (!ir)
            return undefined;
        // A call written over several lines is located at its first line.
        const calls = ir.calls.filter((c) => c.location.line <= line && c.location.line >= line - 4);
        for (const call of calls) {
            for (const arg of call.arguments) {
                const carried = carriedBy(arg.expression ?? '', value);
                if (!carried)
                    continue;
                const r = resolver.resolveCall(call, from);
                if (!r)
                    continue;
                const tir = irs.get(r.targetFile);
                const tl = sourceLines.get(r.targetFile);
                if (!tir || !tl || (tir.meta.language !== 'javascript' && tir.meta.language !== 'typescript'))
                    continue;
                const m = methodByFqn(tir, r.targetMethod);
                if (!m)
                    continue;
                const key = `${r.targetFile}:${m.start_line}:${arg.position}:${carried.prop ?? ''}`;
                if (seen.has(key))
                    continue;
                seen.add(key);
                const body = bodiesOf(r.targetFile).filter(b => b.startLine >= m.start_line && b.startLine <= m.end_line).sort((a, b) => a.open - b.open)[0];
                if (!body)
                    continue;
                const name = boundName(splitParams(body.params)[arg.position], carried.prop);
                if (!name)
                    continue;
                const lines = tl.slice(body.startLine - 1, body.endLine).map(compact);
                if (typeChecked(lines.join('\n'), name))
                    continue;
                const step = { file: from, line: call.location.line, note: `passed to ${call.method_name}()` };
                for (let i = 0; i < lines.length; i++) {
                    const use = stringUse(withoutLogCalls(lines[i]), name);
                    if (use)
                        return [step, { file: r.targetFile, line: body.startLine + i, note: `used as a string by ${use}()` }];
                }
                for (let i = 0; i < lines.length; i++) {
                    if (!passedOn(lines[i], name))
                        continue;
                    const rest = follow(r.targetFile, body.startLine + i, name, hop + 1, seen);
                    if (rest)
                        return [step, ...rest];
                }
            }
        }
        return undefined;
    };
    return (line, value) => follow(file, line, value, 1, new Set());
}
//# sourceMappingURL=js-untyped-query-reach.js.map