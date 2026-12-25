/**
 * Pass: jwt-verify-disabled (CWE-347, category: security)
 *
 * Pattern pass — flags places where JWT signature verification is explicitly
 * disabled or set to the `none` algorithm. This is a configuration
 * vulnerability (the bad value is a hard-coded constant), not a taint flow.
 *
 * Detection per language:
 *   Python (PyJWT):
 *     - `jwt.decode(token, ..., options={"verify_signature": False})`
 *     - `jwt.decode(token, ..., verify=False)`         — pre-2.0 PyJWT
 *     - `jwt.decode(token, ..., algorithms=["none"])`  — accepts unsigned tokens
 *   JavaScript / TypeScript (jsonwebtoken):
 *     - `jwt.verify(token, secret, { algorithms: ['none'] })`
 *     - `jwt.verify(token, null, ...)` / `jwt.verify(token, '', ...)` — empty key
 *     - `jwt.verify(token, secret, { verify: false })` (rare)
 *   Java (auth0 java-jwt):
 *     - `JWT.require(Algorithm.none())`               — accepts `alg:none` tokens
 *   Java (jjwt 0.x):
 *     - `Jwts.parser().setSigningKey(...).parse(...)` — `parse` returns Jwt<?,?>
 *       without enforcing the signature; `parseClaimsJws()` is the safe form
 *
 * Aligned with: CWE-347, OWASP API Security Top 10 (API2:2023 broken auth),
 * Bandit B701 (jinja2_autoescape is unrelated — JWT has no direct Bandit rule
 * but PyJWT documents this as misuse).
 *
 * Issue: #86, Sprint 5.
 */
// `verify_signature: False` inside an `options=` dict literal.
const PY_VERIFY_SIGNATURE_FALSE_RE = /["']verify_signature["']\s*:\s*False\b/;
// `verify=False` kwarg (pre-2.0 PyJWT).
const PY_VERIFY_KW_FALSE_RE = /\bverify\s*=\s*False\b/;
// `algorithms=['none', ...]` or `algorithms=("none",)` — case-insensitive.
const PY_ALG_NONE_RE = /\balgorithms\s*=\s*[\[\(][^\]\)]*["']none["']/i;
// JS `algorithms: [..., 'none', ...]` inside an options literal (any position).
const JS_ALG_NONE_RE = /\balgorithms\s*:\s*\[[^\]]*["']none["']/i;
const JSONWEBTOKEN_PACKAGES = new Set(['jsonwebtoken']);
function jwtImportBindings(imports) {
    const m = new Map();
    for (const imp of imports) {
        if (!imp.from_package || !JSONWEBTOKEN_PACKAGES.has(imp.from_package))
            continue;
        const local = imp.alias ?? (imp.imported_name !== 'default' && imp.imported_name !== '*' ? imp.imported_name : null);
        if (local)
            m.set(local, imp.from_package);
    }
    return m;
}
/** True when `call` is a jsonwebtoken `.verify` (any import shape). */
function isJsonWebTokenVerify(call, imports) {
    if (call.method_name !== 'verify')
        return false;
    const receiver = (call.receiver ?? '').trim();
    if (receiver === 'jwt')
        return true;
    const binds = jwtImportBindings(imports);
    if (receiver) {
        const root = receiver.split('.')[0];
        if (binds.has(root))
            return true;
        return false;
    }
    const imp = imports.find((i) => i.from_package &&
        JSONWEBTOKEN_PACKAGES.has(i.from_package) &&
        (i.alias ?? i.imported_name) === 'verify' &&
        (i.imported_name === 'verify' || i.alias === 'verify'));
    return imp !== undefined;
}
// C# (Microsoft.IdentityModel TokenValidationParameters) — signature-bypass
// shapes only. `RequireSignedTokens = false` accepts unsigned (alg=none)
// tokens; a `SignatureValidator` that just wraps the raw token in a
// `JwtSecurityToken` performs no cryptographic check (the canonical bypass).
// `ValidateIssuer/Audience/Lifetime = false` are deliberately NOT matched —
// they weaken claim checks but do not disable signature verification.
const CS_REQUIRE_SIGNED_FALSE_RE = /\bRequireSignedTokens\s*=\s*false\b/;
const CS_SIGNATURE_VALIDATOR_BYPASS_RE = /\bSignatureValidator\s*=\s*[^;]*=>\s*new\s+JwtSecurityToken\b/;
export class JwtVerifyDisabledPass {
    name = 'jwt-verify-disabled';
    category = 'security';
    run(ctx) {
        const { graph, language } = ctx;
        const file = graph.ir.meta.file;
        const findings = [];
        const emit = (line, det) => {
            findings.push({ line, language, ...det });
            ctx.addFinding({
                id: `${this.name}-${file}-${line}-${det.pattern}`,
                pass: this.name,
                category: this.category,
                rule_id: this.name,
                cwe: 'CWE-347',
                severity: 'critical',
                level: 'error',
                message: `JWT signature verification disabled via \`${det.pattern}\` in ` +
                    `\`${det.api}\`. Any attacker can forge a token with arbitrary ` +
                    'claims (user id, roles, expiry) since the signature is not ' +
                    'checked.',
                file,
                line,
                fix: this.fixFor(language),
                evidence: { ...det, language },
            });
        };
        const imports = graph.ir.imports ?? [];
        for (const call of graph.ir.calls) {
            for (const det of this.detect(call, language, imports))
                emit(call.location.line, det);
        }
        // C# TokenValidationParameters signature-bypass is an object-initializer
        // assignment, not a call — scan the source text.
        if (language === 'csharp') {
            const lines = ctx.code.split('\n');
            for (let i = 0; i < lines.length; i++) {
                if (CS_REQUIRE_SIGNED_FALSE_RE.test(lines[i])) {
                    emit(i + 1, { pattern: 'RequireSignedTokens = false', api: 'TokenValidationParameters' });
                }
                else if (CS_SIGNATURE_VALIDATOR_BYPASS_RE.test(lines[i])) {
                    emit(i + 1, { pattern: 'SignatureValidator returns an unvalidated token', api: 'TokenValidationParameters' });
                }
            }
        }
        return { findings };
    }
    detect(call, language, imports) {
        const method = call.method_name;
        const receiver = call.receiver ?? '';
        const out = [];
        if (language === 'python') {
            // PyJWT: jwt.decode(token, key, options={...}, algorithms=[...], verify=...)
            if (receiver === 'jwt' && method === 'decode') {
                for (const arg of call.arguments) {
                    const expr = (arg.expression ?? '').trim();
                    if (!expr)
                        continue;
                    if (PY_VERIFY_SIGNATURE_FALSE_RE.test(expr)) {
                        out.push({ pattern: 'verify_signature: False', api: 'jwt.decode' });
                    }
                    if (PY_VERIFY_KW_FALSE_RE.test(expr)) {
                        out.push({ pattern: 'verify=False', api: 'jwt.decode' });
                    }
                    if (PY_ALG_NONE_RE.test(expr)) {
                        out.push({ pattern: "algorithms=['none']", api: 'jwt.decode' });
                    }
                }
            }
            return out;
        }
        if (language === 'javascript' || language === 'typescript') {
            // jsonwebtoken: jwt.verify(token, secret, options)
            if (isJsonWebTokenVerify(call, imports)) {
                // Inspect option literal for algorithms:['none'] or verify:false.
                for (const arg of call.arguments) {
                    const expr = (arg.expression ?? '').trim();
                    if (!expr)
                        continue;
                    if (JS_ALG_NONE_RE.test(expr)) {
                        out.push({ pattern: "algorithms: ['none']", api: 'jwt.verify' });
                    }
                    if (/\bverify\s*:\s*false\b/i.test(expr)) {
                        out.push({ pattern: 'verify: false', api: 'jwt.verify' });
                    }
                }
                // Empty / null key as 2nd arg.
                const keyArg = call.arguments.find((a) => a.position === 1);
                const keyExpr = (keyArg?.expression ?? keyArg?.literal ?? '').trim();
                if (keyExpr === 'null' || keyExpr === 'undefined' ||
                    keyExpr === '""' || keyExpr === "''" || keyExpr === '``') {
                    out.push({ pattern: `empty key (${keyExpr || 'missing'})`, api: 'jwt.verify' });
                }
            }
            return out;
        }
        if (language === 'java') {
            // auth0 java-jwt: JWT.require(Algorithm.none())
            // The argument expression text contains `Algorithm.none()`.
            if (method === 'require' &&
                (receiver === 'JWT' || receiver.endsWith('.JWT'))) {
                const arg = call.arguments.find((a) => a.position === 0);
                const expr = (arg?.expression ?? '').trim();
                if (/\bAlgorithm\s*\.\s*none\s*\(/.test(expr)) {
                    out.push({ pattern: 'Algorithm.none()', api: 'JWT.require' });
                }
            }
            // jjwt 0.x: Jwts.parser()...parse(token) — unsafe (no signature check)
            // vs parseClaimsJws / parseSignedClaims which do verify.
            //
            // cognium-dev #121: the original check `receiver.includes('parser')`
            // was too loose — it matched any receiver containing the substring
            // `parser`, including local variables literally named `parser`
            // (parser-combinator code), classes whose name ends in `Parser`
            // (ANTLR, FastDateParser, etc.), and any field/getter with the
            // substring `parser`. Across a 12-repo sample of popular Java OSS
            // this produced 20 critical-severity FPs with zero true positives.
            //
            // Anchor the match to the explicit JJWT chain `Jwts.parser(` so the
            // rule only fires on receivers that syntactically reference the
            // JJWT entry point. Handles:
            //   - Jwts.parser().parse(t)
            //   - Jwts.parser().setSigningKey(k).parse(t)
            //   - io.jsonwebtoken.Jwts.parser().parse(t)  (fully-qualified)
            //   - whitespace variants `Jwts . parser ( )`
            // and rejects bare `parser.parse(...)`, `FooParser.parse(...)`, etc.
            if (method === 'parse' && /\bJwts\s*\.\s*parser\s*\(/.test(receiver)) {
                out.push({ pattern: 'parse() instead of parseClaimsJws()', api: 'Jwts.parser().parse' });
            }
            return out;
        }
        return out;
    }
    fixFor(language) {
        if (language === 'python') {
            return ('Always pass `options={"verify_signature": True}` (the default in ' +
                'PyJWT 2.0+) and a concrete `algorithms=["HS256"|"RS256"]` list. ' +
                'Never accept `none`.');
        }
        if (language === 'javascript' || language === 'typescript') {
            return ('Call `jwt.verify(token, secret, { algorithms: ["HS256" | "RS256"] })` ' +
                'with a non-empty key. Never use `algorithms: ["none"]` or pass ' +
                'null/empty as the secret.');
        }
        if (language === 'java') {
            return ('For auth0/java-jwt: use `JWT.require(Algorithm.HMAC256(secret))` or ' +
                'an RSA algorithm. For jjwt: call `parseClaimsJws(token)` (signature ' +
                'enforced) rather than `parse(token)` (signature ignored).');
        }
        if (language === 'csharp') {
            return ('Leave `RequireSignedTokens = true` and do not install a custom ' +
                '`SignatureValidator` that returns the token unverified. Configure ' +
                '`IssuerSigningKey`/`IssuerSigningKeys` and let the handler validate ' +
                'the signature.');
        }
        return ('Enforce JWT signature verification with a concrete algorithm ' +
            '(HS256/RS256/ES256). Never accept `alg: none`.');
    }
}
//# sourceMappingURL=jwt-verify-disabled-pass.js.map