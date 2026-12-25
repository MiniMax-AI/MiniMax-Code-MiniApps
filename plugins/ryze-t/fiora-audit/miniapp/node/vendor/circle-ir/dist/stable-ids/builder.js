/**
 * Shared id construction for every language's `ids@0.1` extractor: the
 * declaration id from (scheme, language, kind, qualified name, signature),
 * the `#n` suffix and `unstable:duplicate` flag for same-key duplicates, and
 * the body hash.
 */
import { digest128 } from './hash.js';
import { STABLE_ID_SCHEME } from './types.js';
export function placeholder(kind, name, signature) {
    return `⟦${kind} ${name} ${signature}⟧`;
}
export class Builder {
    language;
    keepTokens;
    decls = [];
    first = new Map();
    count = new Map();
    constructor(language, keepTokens) {
        this.language = language;
        this.keepTokens = keepTokens;
    }
    add(kind, name, qualifiedName, signature, at, parent, flags = []) {
        const key = `${kind}\u0000${qualifiedName}\u0000${signature}`;
        const n = (this.count.get(key) ?? 0) + 1;
        this.count.set(key, n);
        let qname = qualifiedName;
        const ownFlags = [...flags];
        if (n > 1) {
            qname = `${qualifiedName}#${n}`;
            ownFlags.push('unstable:duplicate');
            const first = this.first.get(key);
            if (first && !first.flags.includes('unstable:duplicate'))
                first.flags.push('unstable:duplicate');
        }
        const id = digest128([STABLE_ID_SCHEME, this.language, kind, qname, signature]);
        const decl = {
            id,
            body_id: id,
            body_hash: '',
            kind,
            name,
            qualified_name: qname,
            signature,
            parent,
            start_line: at.startPosition.row + 1,
            end_line: at.endPosition.row + 1,
            start_column: at.startPosition.column,
            end_column: at.endPosition.column,
            flags: ownFlags,
            token_count: 0,
        };
        if (n === 1)
            this.first.set(key, decl);
        this.decls.push(decl);
        return decl;
    }
    setBody(decl, tokens) {
        decl.body_hash = digest128([STABLE_ID_SCHEME, ...tokens]);
        decl.body_id = `${decl.id}.${decl.body_hash}`;
        decl.token_count = tokens.length;
        if (this.keepTokens)
            decl.body_tokens = tokens;
    }
}
//# sourceMappingURL=builder.js.map