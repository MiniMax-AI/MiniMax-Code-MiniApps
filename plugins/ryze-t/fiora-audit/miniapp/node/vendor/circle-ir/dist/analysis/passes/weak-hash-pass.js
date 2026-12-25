/**
 * Pass: weak-hash (CWE-328, category: security)
 *
 * Pattern pass — flags use of cryptographically broken hash algorithms
 * (MD2, MD4, MD5, SHA-1) for security purposes. The vulnerability is
 * the *constant algorithm string*, not data flow: `MessageDigest.getInstance("MD5")`
 * is always vulnerable regardless of input. Therefore this is implemented
 * as call-site literal inspection, not as a taint sink.
 *
 * Detection per language:
 *   Java:
 *     - `MessageDigest.getInstance("MD5"|"SHA-1"|"SHA1"|"MD2"|"MD4")`
 *     - `DigestUtils.md5(...)` / `md5Hex(...)` / `sha1(...)` / `sha1Hex(...)`
 *       (Apache Commons Codec — method name encodes the algorithm)
 *   Python:
 *     - `hashlib.md5(...)` / `hashlib.sha1(...)` / `hashlib.md4(...)` / `hashlib.new("md5", ...)`
 *   JavaScript / TypeScript:
 *     - `crypto.createHash('md5'|'sha1'|'md4'|'md2')`
 *     - `crypto.createHmac('md5'|'sha1', key)`
 *   Go:
 *     - `md5.New()` / `md5.Sum(...)` / `sha1.New()` / `sha1.Sum(...)`
 *       (from `crypto/md5` and `crypto/sha1` packages)
 *
 * Aligned with: gosec G401, Bandit B303/B304, OWASP Benchmark `hash` category.
 *
 * Replaces (and supersedes) the broken taint-sink registration
 * `{method:'getInstance', class:'MessageDigest', type:'weak_hash'}` that
 * could never fire on a literal algorithm name.
 */
import { jsCryptoBindings, cryptoCallAsMember } from './_js-crypto-binding.js';
const WEAK_HASH_NAMES = new Set([
    'md2', 'md4', 'md5',
    'sha-1', 'sha1',
]);
// C#/.NET (System.Security.Cryptography). The algorithm *class* used as a
// static-factory receiver: `MD5.Create()`, `SHA1.HashData(x)`. SHA256/384/512
// are strong and intentionally absent.
const CSHARP_WEAK_HASH_CLASSES = new Set(['MD5', 'SHA1']);
// Named-factory receivers: `HashAlgorithm.Create("MD5")`,
// `CryptoConfig.CreateFromName("SHA1")`, `HMAC.Create("HMACSHA1")`. The weak
// algorithm is the literal string argument.
const CSHARP_HASH_FACTORY_RECEIVERS = new Set([
    'HashAlgorithm', 'KeyedHashAlgorithm', 'HMAC', 'CryptoConfig',
]);
// Concrete weak-hash provider constructors: `new MD5CryptoServiceProvider()`,
// `new SHA1Managed()`, `new HMACMD5(key)`. Value = normalized algorithm.
const CSHARP_WEAK_HASH_CTORS = {
    MD5CryptoServiceProvider: 'md5', MD5Cng: 'md5',
    SHA1CryptoServiceProvider: 'sha1', SHA1Managed: 'sha1', SHA1Cng: 'sha1',
    HMACMD5: 'md5', HMACSHA1: 'sha1',
};
// Normalize a .NET algorithm string to a WEAK_HASH_NAMES key, or null if
// strong. Handles the `HMAC`-prefixed forms (`HMACSHA1` → `sha1`), the bare
// `"SHA"` alias (= SHA-1), and fully-qualified type names
// (`System.Security.Cryptography.MD5` → `md5`). Input is already lowercased.
function csharpWeakHashAlgo(cleaned) {
    if (!cleaned)
        return null;
    const base = (cleaned.split('.').pop() ?? cleaned).replace(/^hmac/, '');
    if (base === 'sha')
        return 'sha1';
    return WEAK_HASH_NAMES.has(base) ? base : null;
}
// Apache Commons Codec DigestUtils — method name encodes algorithm.
const COMMONS_DIGEST_METHODS = new Set([
    'md2', 'md2Hex',
    'md5', 'md5Hex',
    'sha1', 'sha1Hex',
    // Apache Commons also has the misnamed `sha(...)` which is SHA-1
    'sha', 'shaHex',
]);
// Apache Commons Codec DigestUtils — getter form returning MessageDigest.
// Used in OWASP Java benchmark; method name encodes algorithm.
// Example: `DigestUtils.getMd5Digest().digest(input)` (cognium-dev #119).
const COMMONS_DIGEST_GETTERS = {
    getMd2Digest: 'md2',
    getMd5Digest: 'md5',
    getSha1Digest: 'sha1',
    getShaDigest: 'sha1',
};
// Apache Commons Codec — `MessageDigestAlgorithms.MD5` / `.SHA_1` constants.
// When `MessageDigest.getInstance(arg)` receives one of these field references
// as its argument, resolve to the corresponding algorithm name.
const COMMONS_ALGO_CONSTANTS = {
    'MessageDigestAlgorithms.MD2': 'md2',
    'MessageDigestAlgorithms.MD5': 'md5',
    'MessageDigestAlgorithms.SHA_1': 'sha1',
};
// Python hashlib direct constructors
const PY_HASHLIB_WEAK = new Set(['md5', 'sha1', 'md4', 'md2', 'new']);
function stripQuotes(s) {
    const trimmed = s.trim();
    if ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
        (trimmed.startsWith('`') && trimmed.endsWith('`'))) {
        return trimmed.slice(1, -1);
    }
    return trimmed;
}
function literalAlgo(call, position) {
    const arg = call.arguments.find((a) => a.position === position);
    if (!arg)
        return null;
    const raw = arg.literal ?? arg.expression ?? '';
    const cleaned = stripQuotes(raw).toLowerCase();
    return cleaned || null;
}
/**
 * Parse the text of a Java `.properties` file: `key=value`, `key:value` or
 * `key value`, `#` / `!` comment lines, trailing-backslash continuation. A later
 * duplicate key wins, as in `Properties.load`.
 */
export function parsePropertiesText(text) {
    const out = new Map();
    const rawLines = text.split(/\r?\n/);
    for (let i = 0; i < rawLines.length; i++) {
        let line = rawLines[i].replace(/^[ \t\f]+/, '');
        if (line === '' || line.startsWith('#') || line.startsWith('!'))
            continue;
        while (/(?:^|[^\\])(?:\\\\)*\\$/.test(line) && i + 1 < rawLines.length) {
            line = line.slice(0, -1) + rawLines[++i].replace(/^[ \t\f]+/, '');
        }
        const m = /^((?:\\.|[^\s=:\\])+)[ \t\f]*(?:[=:][ \t\f]*|[ \t\f]+)?(.*)$/s.exec(line);
        if (!m)
            continue;
        // Decode \uXXXX before the generic one-char escape pass (Java Properties.load).
        const unescape = (v) => v
            .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
            .replace(/\\(.)/g, '$1');
        out.set(unescape(m[1]), unescape(m[2].trimEnd()));
    }
    return out;
}
const lineOfIndex = (code, index) => {
    let n = 1;
    for (let i = 0; i < index; i++)
        if (code.charCodeAt(i) === 10)
            n++;
    return n;
};
const STREAM_NAME = /get(?:System)?ResourceAsStream\s*\(\s*"([^"]+)"\s*\)/;
/** `Class.getResource("name").openStream()` — cognium-dev#591 URL load style. */
const URL_RESOURCE_STREAM = /\bgetResource\s*\(\s*"([^"]+)"\s*\)\s*\.\s*openStream\s*\(\s*\)\s*$/;
const FILE_SOURCE = new RegExp(String.raw `^\s*(?:` +
    // new FileInputStream("p") / new FileReader("p"), optionally through new File("p")
    String.raw `new\s+(?:java\s*\.\s*io\s*\.\s*)?(?:FileInputStream|FileReader)\s*\(\s*` +
    String.raw `(?:new\s+(?:java\s*\.\s*io\s*\.\s*)?File\s*\(\s*"([^"\\]+)"\s*\)|"([^"\\]+)")\s*\)` +
    '|' +
    // Files.newInputStream(Paths.get("p")) / Files.newBufferedReader(Path.of("p"))
    String.raw `(?:java\s*\.\s*nio\s*\.\s*file\s*\.\s*)?Files\s*\.\s*(?:newInputStream|newBufferedReader)\s*\(\s*` +
    String.raw `(?:(?:java\s*\.\s*nio\s*\.\s*file\s*\.\s*)?(?:Paths\s*\.\s*get|Path\s*\.\s*of))\s*\(\s*"([^"\\]+)"\s*\)\s*\)` +
    String.raw `)(?:\s*\))*\s*$`);
/**
 * The resource or file a `Properties.load(...)` argument reads, as a path to match
 * against the supplied resources, or null when it is anything but a single string
 * literal in one of the recognised shapes (concatenation, variables, several path
 * segments, wrappers, `..` segments).
 */
function resourceNameOf(expr) {
    const viaClassLoader = STREAM_NAME.exec(expr)?.[1];
    if (viaClassLoader)
        return viaClassLoader;
    const viaUrl = URL_RESOURCE_STREAM.exec(expr)?.[1];
    if (viaUrl)
        return viaUrl;
    const f = FILE_SOURCE.exec(expr);
    const path = f?.[1] ?? f?.[2] ?? f?.[3];
    if (!path)
        return null;
    const clean = path.replace(/^(?:\.\/)+/, '');
    if (!clean || clean.split('/').includes('..'))
        return null;
    return clean;
}
/**
 * cognium-dev#591: resolve a `Properties.getProperty(key[, default])` algorithm
 * through the resource the `Properties` object was loaded from. Driven by the
 * `load(...)` argument — `p.load(X.getResourceAsStream("<name>"))`, directly or
 * through an `InputStream` local — with no file-name or key-name allowlist.
 *
 * Returns the lowercased algorithm, or null when the chain does not resolve to
 * exactly one supplied resource (the caller then keeps its existing behaviour).
 * A key missing from the resolved resource yields the default literal, which is
 * the value the program gets at run time.
 */
function resolveViaResources(code, expr, variable, callLine, resources, methodRange) {
    if (!resources || resources.size === 0)
        return null;
    const getPropTail = String.raw `(\w+)\s*\.\s*getProperty\s*\(\s*"([^"]*)"\s*(?:,\s*([^;]*?))?\s*\)`;
    let recv;
    let key;
    let dflt;
    let propLine = callLine;
    const methodStart = methodRange?.start ?? 1;
    const methodEnd = methodRange?.end ?? Number.POSITIVE_INFINITY;
    const direct = new RegExp(`^${getPropTail}$`).exec(expr.trim());
    if (direct) {
        [, recv, key, dflt] = direct;
    }
    else if (variable && /^[A-Za-z_]\w*$/.test(variable)) {
        // cognium-dev#591 review: only assignments in the enclosing method, before the call.
        const assign = new RegExp(String.raw `(?:^|[^\w.])${variable}\s*=\s*${getPropTail}\s*;`, 'g');
        let m;
        while ((m = assign.exec(code)) !== null) {
            const line = lineOfIndex(code, m.index);
            if (line < methodStart)
                continue;
            if (line > callLine || line > methodEnd)
                break;
            [, recv, key, dflt] = m;
            propLine = line;
        }
        // If any later assignment to the variable sits between the getProperty and the
        // call, drop the resource value and let the literal / const-prop arms decide.
        if (recv && key !== undefined) {
            const later = new RegExp(String.raw `(?:^|[^\w.])${variable}\s*(?:\+=|=)(?!=)\s*`, 'g');
            let lm;
            while ((lm = later.exec(code)) !== null) {
                const line = lineOfIndex(code, lm.index);
                if (line <= propLine)
                    continue;
                if (line >= callLine || line > methodEnd)
                    break;
                return null;
            }
        }
    }
    if (!recv || key === undefined)
        return null;
    // The last `recv.load(<arg>)` before the lookup, in the same method: a
    // same-named `Properties` loaded in another method says nothing about this one.
    let loadArg;
    let loadLine = propLine;
    const loadRe = new RegExp(String.raw `(?:^|[^\w.])${recv}\s*\.\s*load\s*\(([^;]*)\)\s*;`, 'g');
    let lm;
    while ((lm = loadRe.exec(code)) !== null) {
        const line = lineOfIndex(code, lm.index);
        if (line < methodStart)
            continue;
        if (line > propLine)
            break;
        loadArg = lm[1];
        loadLine = line;
    }
    if (loadArg === undefined)
        return null;
    let name = resourceNameOf(loadArg);
    if (!name && /^\s*[A-Za-z_]\w*\s*$/.test(loadArg)) {
        const stream = loadArg.trim();
        // The last binding of the stream local before the load decides; one that is not a
        // recognised resource or file source leaves the load unresolved.
        const bind = new RegExp(String.raw `(?:^|[^\w.])${stream}\s*=(?!=)\s*([^;{]*)`, 'g');
        let bm;
        while ((bm = bind.exec(code)) !== null) {
            const line = lineOfIndex(code, bm.index);
            if (line < methodStart)
                continue;
            if (line > loadLine)
                break;
            // try-with-resources: `try (InputStream in = EXPR) {` — the bind capture keeps a trailing `)`.
            let bound = bm[1].trim();
            if (bound.endsWith(')') && !resourceNameOf(bound)) {
                bound = bound.slice(0, -1).trimEnd();
            }
            name = resourceNameOf(bound);
        }
    }
    if (!name)
        return null;
    const wanted = name.replace(/^\/+/, '');
    const texts = new Set();
    for (const [path, text] of resources) {
        const p = path.replace(/\\/g, '/');
        if (p === wanted || p.endsWith('/' + wanted))
            texts.add(text);
    }
    if (texts.size !== 1)
        return null;
    const value = parsePropertiesText([...texts][0]).get(key);
    if (value !== undefined)
        return value.trim().toLowerCase() || null;
    const lit = dflt === undefined ? null : /^"([^"]*)"$/.exec(dflt.trim());
    return lit ? lit[1].toLowerCase() || null : null;
}
/**
 * Resolve the algorithm-name argument of a Java `getInstance(...)` call,
 * preferring an inline literal but falling back to:
 *   - `MessageDigestAlgorithms.MD5` / `.SHA_1` etc. (Apache Commons constants)
 *   - constant-propagation result (`arg.variable` → bound string value)
 *   - regex-scanned source bindings (`final String NAME = "MD5"` /
 *     `static final String NAME = "MD5"` / `private String NAME = "MD5"`)
 *
 * Returns the lowercased algorithm name or null when unresolved.
 * cognium-dev #119: OWASP Java benchmark FNs come from these shapes.
 */
function resolveJavaAlgo(call, position, constProp, javaBindings, code = '', resources, methodRange) {
    const arg = call.arguments.find((a) => a.position === position);
    if (!arg)
        return null;
    // 0. A `getProperty` value read from a supplied resource file (#591). Before the
    //    default arm below, which would otherwise hide the file's value.
    //    Scoped to the enclosing method; skipped when the variable is reassigned later.
    const viaResource = resolveViaResources(code, arg.expression ?? '', arg.variable ?? undefined, call.location.line, resources, methodRange);
    if (viaResource)
        return viaResource;
    // 1. Inline literal (existing behaviour)
    if (arg.literal) {
        const cleaned = stripQuotes(arg.literal).toLowerCase();
        if (cleaned)
            return cleaned;
    }
    const expr = (arg.expression ?? '').trim();
    if (expr.startsWith('"') || expr.startsWith('`') || expr.startsWith("'")) {
        const cleaned = stripQuotes(expr).toLowerCase();
        if (cleaned)
            return cleaned;
    }
    // 2. Apache Commons Codec algorithm constants
    if (COMMONS_ALGO_CONSTANTS[expr])
        return COMMONS_ALGO_CONSTANTS[expr];
    // Also handle fully-qualified form: org.apache.commons.codec.digest.MessageDigestAlgorithms.MD5
    const tail = expr.split('.').slice(-2).join('.');
    if (COMMONS_ALGO_CONSTANTS[tail])
        return COMMONS_ALGO_CONSTANTS[tail];
    // 3. Variable resolved via constant propagation
    if (arg.variable && constProp) {
        const sym = constProp.symbols?.get(arg.variable);
        if (sym && sym.type === 'string' && typeof sym.value === 'string') {
            const cleaned = stripQuotes(sym.value).toLowerCase();
            if (cleaned)
                return cleaned;
        }
    }
    // 4. Regex-scanned source bindings (handles fields and locals the
    //    Java constant-propagation pass does not yet track for hash-algo
    //    strings).
    if (arg.variable) {
        const bound = javaBindings.get(arg.variable);
        if (bound) {
            const cleaned = stripQuotes(bound).toLowerCase();
            if (cleaned)
                return cleaned;
        }
    }
    return null;
}
/**
 * One-pass regex scan for Java string-literal bindings:
 *   `[modifiers] String NAME = "literal";`
 *
 * Conservative — only inline string literals on the RHS are recognised.
 * Modifiers (`public`, `private`, `static`, `final`, etc.) are skipped.
 * Used as a fallback for the weak-hash pass when the algorithm argument
 * is an identifier reference. (cognium-dev #119)
 */
function scanJavaStringBindings(code) {
    const out = new Map();
    if (!code)
        return out;
    // `[modifiers] String NAME = "MD5";` — modifiers are any combination
    // of public/private/protected/static/final/volatile.
    const re = /^[ \t]*(?:(?:public|private|protected|static|final|volatile)\s+){0,5}String\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*("[^"]*")\s*;/gm;
    let m;
    while ((m = re.exec(code)) !== null) {
        if (m[1] && m[2])
            out.set(m[1], m[2]);
    }
    return out;
}
export class WeakHashPass {
    name = 'weak-hash';
    category = 'security';
    run(ctx) {
        const { graph, language, code } = ctx;
        const file = graph.ir.meta.file;
        const findings = [];
        // Optional constant-propagation result for resolving variable
        // algorithm names (e.g. `final String algo = "MD5";
        // MessageDigest.getInstance(algo)`). cognium-dev #119.
        const constProp = ctx.hasResult('constant-propagation')
            ? ctx.getResult('constant-propagation')
            : null;
        // Java-only: one-pass regex scan for `String NAME = "literal";` bindings
        // as fallback when const-prop does not track the symbol.
        const javaBindings = language === 'java'
            ? scanJavaStringBindings(code)
            : new Map();
        // JS/TS: `createHash` / `createHmac` reached through a named import,
        // destructured require or module alias count as `crypto.<api>`.
        const isJs = language === 'javascript' || language === 'typescript';
        const cryptoBindings = isJs ? jsCryptoBindings(graph.ir.imports, graph.ir) : null;
        for (const irCall of graph.ir.calls) {
            const call = cryptoBindings ? cryptoCallAsMember(irCall, cryptoBindings) : irCall;
            const enclosing = language === 'java' ? graph.methodAtLine(call.location.line) : null;
            const methodRange = enclosing
                ? { start: enclosing.method.start_line, end: enclosing.method.end_line }
                : null;
            const detection = this.detect(call, language, constProp, javaBindings, code, ctx.resources, methodRange);
            if (!detection)
                continue;
            const { algorithm, api } = detection;
            const line = call.location.line;
            findings.push({ line, language, algorithm, api });
            ctx.addFinding({
                id: `${this.name}-${file}-${line}`,
                pass: this.name,
                category: this.category,
                rule_id: this.name,
                cwe: 'CWE-328',
                severity: 'medium',
                level: 'warning',
                message: `Weak hash algorithm \`${algorithm.toUpperCase()}\` used via \`${api}\`. ` +
                    'MD2/MD4/MD5/SHA-1 are cryptographically broken and must not be used ' +
                    'for passwords, signatures, integrity checks, or anywhere collision ' +
                    'resistance is required.',
                file,
                line,
                fix: 'Use SHA-256 or stronger (SHA-384, SHA-512, SHA-3). For passwords, ' +
                    'use a password-hashing function: bcrypt, scrypt, Argon2, or PBKDF2.',
                evidence: { algorithm, api, language },
            });
        }
        return { findings };
    }
    detect(call, language, constProp, javaBindings, code = '', resources, methodRange) {
        const method = call.method_name;
        const receiver = call.receiver ?? '';
        if (language === 'java') {
            // MessageDigest.getInstance("MD5") — literal or resolved variable.
            if (method === 'getInstance' && (receiver === 'MessageDigest' || receiver.endsWith('.MessageDigest'))) {
                const algo = resolveJavaAlgo(call, 0, constProp, javaBindings, code, resources, methodRange);
                if (algo && WEAK_HASH_NAMES.has(algo)) {
                    return { algorithm: algo, api: 'MessageDigest.getInstance' };
                }
            }
            // Apache Commons Codec — DigestUtils.md5Hex(...), .sha1(...), etc.
            if (COMMONS_DIGEST_METHODS.has(method) && (receiver === 'DigestUtils' || receiver.endsWith('.DigestUtils'))) {
                const algoFromMethod = method.toLowerCase().replace(/hex$/, '');
                const normalized = algoFromMethod === 'sha' ? 'sha1' : algoFromMethod;
                return { algorithm: normalized, api: `DigestUtils.${method}` };
            }
            // Apache Commons Codec getter form — DigestUtils.getMd5Digest() /
            // .getSha1Digest() / .getShaDigest(). cognium-dev #119.
            if (COMMONS_DIGEST_GETTERS[method] && (receiver === 'DigestUtils' || receiver.endsWith('.DigestUtils'))) {
                return { algorithm: COMMONS_DIGEST_GETTERS[method], api: `DigestUtils.${method}` };
            }
            return null;
        }
        if (language === 'python') {
            // hashlib.md5(...), .sha1(...), .md4(...), .md2(...)
            if ((receiver === 'hashlib' || receiver.endsWith('.hashlib')) && PY_HASHLIB_WEAK.has(method)) {
                if (method === 'new') {
                    const algo = literalAlgo(call, 0);
                    if (algo && WEAK_HASH_NAMES.has(algo)) {
                        return { algorithm: algo, api: 'hashlib.new' };
                    }
                    return null;
                }
                return { algorithm: method, api: `hashlib.${method}` };
            }
            return null;
        }
        if (language === 'javascript' || language === 'typescript') {
            // crypto.createHash('md5') / crypto.createHmac('sha1', key)
            if ((method === 'createHash' || method === 'createHmac') && receiver === 'crypto') {
                const algo = literalAlgo(call, 0);
                if (algo && WEAK_HASH_NAMES.has(algo)) {
                    return { algorithm: algo, api: `crypto.${method}` };
                }
            }
            return null;
        }
        if (language === 'go') {
            // md5.New() / md5.Sum(...) / sha1.New() / sha1.Sum(...)
            const isWeakPkg = receiver === 'md5' || receiver === 'sha1';
            if (isWeakPkg && (method === 'New' || method === 'Sum')) {
                return { algorithm: receiver, api: `${receiver}.${method}` };
            }
            return null;
        }
        if (language === 'csharp') {
            // Static factory on the algorithm class: MD5.Create() / SHA1.HashData(x).
            if ((method === 'Create' || method === 'HashData') && CSHARP_WEAK_HASH_CLASSES.has(receiver)) {
                return { algorithm: receiver.toLowerCase(), api: `${receiver}.${method}` };
            }
            // Named factory: HashAlgorithm.Create("MD5") / CryptoConfig.CreateFromName("SHA1").
            if ((method === 'Create' || method === 'CreateFromName') && CSHARP_HASH_FACTORY_RECEIVERS.has(receiver)) {
                const algo = csharpWeakHashAlgo(literalAlgo(call, 0));
                if (algo)
                    return { algorithm: algo, api: `${receiver}.${method}` };
            }
            // Concrete provider constructor: new MD5CryptoServiceProvider() / new HMACSHA1(key).
            if (call.is_constructor && CSHARP_WEAK_HASH_CTORS[method]) {
                return { algorithm: CSHARP_WEAK_HASH_CTORS[method], api: `new ${method}()` };
            }
            return null;
        }
        return null;
    }
}
//# sourceMappingURL=weak-hash-pass.js.map