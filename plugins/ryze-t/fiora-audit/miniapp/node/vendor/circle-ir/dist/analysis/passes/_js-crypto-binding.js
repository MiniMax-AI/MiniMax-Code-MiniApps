/**
 * Node `crypto` module bindings for the JS/TS crypto rule family
 * (weak-hash CWE-328, weak-crypto CWE-327, weak-password-hash CWE-916).
 *
 * Those passes match `crypto.<api>(...)` by the receiver text `crypto`.
 * The same API reached any other way was not reported:
 *
 *   import { createHash } from 'crypto';          createHash('md5')
 *   import { createHash as h } from 'node:crypto'; h('md5')
 *   const { createCipheriv } = require('crypto');  createCipheriv('des-cbc', k, iv)
 *   import * as nodeCrypto from 'crypto';          nodeCrypto.createHash('sha1')
 *   const c = require('crypto');                   c.createHash('md5')
 *   require('crypto').createHash('md5')
 *
 * `cryptoCallAsMember` rewrites such a call to the `crypto.<api>` shape the
 * passes already match. A name counts only when this file binds it to the
 * `crypto` / `node:crypto` module; a local function or an import from any
 * other package with the same name (`createHash` from a hashing library)
 * is left alone.
 *
 * Precision first, two exclusions:
 *   - a TypeScript type-only import (`import type { createHash }`,
 *     `import { type createHash }`) binds no value, so it binds nothing here;
 *   - a name the file declares again anywhere — a parameter, a local
 *     `const`/`let`/`var`, an inner function — is dropped for the whole
 *     file. The declaration may shadow the import in the scope the call is
 *     in, and the IR has no scope tree to tell, so the call is not rewritten.
 *     The declaration that comes from the import itself does not count:
 *     `const c = require('crypto')` records its def on the declarator line,
 *     which is the import's line or, when the `require` call wraps onto a
 *     later line, up to IMPORT_DECL_SPAN lines above it. The nearest such
 *     `local` def is skipped, once.
 */
const CRYPTO_MODULES = new Set(['crypto', 'node:crypto']);
/** How far above a `require('crypto')` line its own declarator may start. */
const IMPORT_DECL_SPAN = 3;
const REQUIRE_CRYPTO_RE = /^require\(\s*(['"])(?:node:)?crypto\1\s*\)$/;
export function jsCryptoBindings(imports, declarations) {
    const modules = new Set();
    const named = new Map();
    const importLine = new Map();
    for (const imp of imports ?? []) {
        if (!imp.from_package || !CRYPTO_MODULES.has(imp.from_package))
            continue;
        if (imp.is_type_only)
            continue;
        if (imp.is_wildcard || imp.imported_name === '*' || imp.imported_name === 'default') {
            if (imp.alias) {
                modules.add(imp.alias);
                importLine.set(imp.alias, imp.line_number);
            }
            continue;
        }
        const local = imp.alias ?? imp.imported_name;
        named.set(local, imp.imported_name);
        importLine.set(local, imp.line_number);
    }
    if (declarations && importLine.size > 0) {
        for (const name of redeclaredNames(importLine, declarations)) {
            modules.delete(name);
            named.delete(name);
        }
    }
    return { modules, named };
}
/** Bound names the file declares again, other than by the import itself. */
function redeclaredNames(importLine, decl) {
    const out = new Set();
    const defs = decl.dfg?.defs ?? [];
    // The import's own declarator: the nearest `local` def at or above the
    // import line, within IMPORT_DECL_SPAN lines.
    const ownDef = new Map();
    for (const def of defs) {
        const line = importLine.get(def.variable);
        if (line == null || def.kind !== 'local')
            continue;
        const gap = line - def.line;
        if (gap < 0 || gap > IMPORT_DECL_SPAN)
            continue;
        const prev = ownDef.get(def.variable);
        if (!prev || def.line > prev.line)
            ownDef.set(def.variable, def);
    }
    for (const def of defs) {
        if (!importLine.has(def.variable))
            continue;
        if (ownDef.get(def.variable) === def)
            continue;
        out.add(def.variable);
    }
    for (const type of decl.types ?? []) {
        for (const method of type.methods) {
            // A function declaration (synthetic `<module>` type) binds its name;
            // a class method does not, only its parameters do.
            if (type.name === '<module>' && importLine.has(method.name))
                out.add(method.name);
            for (const param of method.parameters) {
                if (importLine.has(param.name))
                    out.add(param.name);
            }
        }
    }
    return out;
}
/**
 * The call rewritten as `crypto.<api>(...)` when it reaches the crypto
 * module through a binding other than the literal receiver `crypto`;
 * otherwise the call unchanged.
 */
export function cryptoCallAsMember(call, bindings) {
    const receiver = (call.receiver ?? '').trim();
    if (receiver === 'crypto')
        return call;
    if (!receiver) {
        const api = bindings.named.get(call.method_name);
        return api ? { ...call, receiver: 'crypto', method_name: api } : call;
    }
    if (bindings.modules.has(receiver) || REQUIRE_CRYPTO_RE.test(receiver)) {
        return { ...call, receiver: 'crypto' };
    }
    return call;
}
//# sourceMappingURL=_js-crypto-binding.js.map