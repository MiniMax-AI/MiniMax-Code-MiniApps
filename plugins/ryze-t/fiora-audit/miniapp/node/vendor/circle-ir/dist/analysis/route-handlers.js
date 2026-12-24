/**
 * HTTP route handler facts for an access-control audit (RealVuln study fix 1).
 *
 * Lists the HTTP handlers in a source file (Express/Fastify/Nest, Next.js
 * route handlers and server actions, Spring/JAX-RS/servlets,
 * Flask/FastAPI/Django) with the lines around each one (decorators,
 * annotations, guards), plus the project-wide auth configuration lines
 * (Spring Security, interceptors, `app.use(auth)`, Nest `APP_GUARD`, Django
 * permission classes, `before_request`, web.xml constraints).
 *
 * No verdict here: a downstream caller judges missing authentication (CWE-862)
 * and object access by a caller-supplied id without an ownership check
 * (CWE-639) from the batches.
 */
const ROUTE_EXT_RE = /\.(?:py|js|ts|tsx|jsx|mjs|java|kt)$/i;
const SKIP_DIR_RE = /(?:^|\/)(?:node_modules|dist|build|target|\.git|\.cognium|vendor|static|test|tests|__tests__|spec|e2e|migrations|examples?|samples?|demo)(?:\/|$)/;
const HANDLER_RES = [
    /^\s*@(app|router|bp|blueprint|api|\w+_bp|\w+_router|\w+)\.(get|post|put|delete|patch|route|api_route)\(/,
    /^\s*@(api_view|action)\b/,
    /^\s*def \w+\(\s*request\b/,
    /\b(router|app|server|fastify|api|r|routes)\.(get|post|put|delete|patch|all)\(\s*['"`/]/,
    /^\s*@(Get|Post|Put|Delete|Patch|All)\(\s*['"]?/,
    /^\s*export\s+(async\s+)?function\s+(GET|POST|PUT|DELETE|PATCH|loader|action)\b/,
    /^\s*export\s+const\s+(GET|POST|PUT|DELETE|PATCH|loader|action)\s*=/,
    /@(Get|Post|Put|Delete|Patch|Request)Mapping\b/,
    /^\s*@(GET|POST|PUT|DELETE|PATCH)\s*$/,
    /\b(protected|public)\s+void\s+do(Get|Post|Put|Delete)\s*\(/,
];
const CLASS_LEVEL_RE = /^\s*@RequestMapping\b/;
const SERVER_ACTION_RE = /^\s*export\s+(async\s+)?function\s+\w+/;
const DECORATION_RE = /^\s*(@|#\[|\/\/|\*|\/\*)/;
const HEADER_RE = /^(?:\s*(?:import|from|@|const .*require|class |export class|public class|router =|app =|bp =)|.*Blueprint\()/;
const MUTATING_RE = /post|put|delete|patch|Post|Put|Delete|Patch|\{\w*id\}|:\w*id\b|<\w*id>|PathVariable|params\./;
const AUTH_CONFIG_RE = /authorizeHttpRequests|authorizeRequests|antMatchers|requestMatchers|permitAll|\.authenticated\(|hasRole|hasAuthority|SecurityFilterChain|@EnableWebSecurity|addInterceptors|HandlerInterceptor|SaInterceptor|filterChainDefinition|shiro|APP_GUARD|useGlobalGuards|app\.use\([^)]*(auth|jwt|passport|session|protect|login)|router\.use\([^)]*(auth|jwt|protect|login|require)|fastify\.addHook\(|onRequest|preHandler|DEFAULT_PERMISSION_CLASSES|DEFAULT_AUTHENTICATION_CLASSES|LoginRequiredMiddleware|before_request|@login_manager|middleware\.(ts|js)|matcher:|security-constraint|auth-constraint|<url-pattern>/i;
/** Largest file (lines) worth listing handlers for. */
export const MAX_ROUTE_FILE_LINES = 20_000;
/** Lines of handler body shown after the handler line. */
const BODY_LINES = 40;
/** True when a project-relative path is outside the route audit (tests, vendored, generated, samples). */
export function isRouteAuditSkippedPath(relPath) {
    const p = relPath.split('\\').join('/');
    const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '';
    return SKIP_DIR_RE.test(dir);
}
/** True for a source file the route audit reads. */
export function isRouteSourceFile(relPath) {
    return ROUTE_EXT_RE.test(relPath) && !isRouteAuditSkippedPath(relPath);
}
/** True for a file whose auth configuration lines matter but that holds no handlers (web.xml). */
export function isRouteConfigFile(relPath) {
    return /(?:^|\/)web\.xml$/.test(relPath.split('\\').join('/')) && !isRouteAuditSkippedPath(relPath);
}
const numbered = (lines, n) => `${n}: ${lines[n - 1].slice(0, 200)}`;
/** The HTTP handlers of one source file, or null when it has none. */
export function findRouteHandlers(file, source) {
    const L = source.split('\n');
    if (L.length > MAX_ROUTE_FILE_LINES)
        return null;
    const useServer = L.slice(0, 5).some((l) => l.includes('"use server"') || l.includes("'use server'"));
    const hs = [];
    for (let i = 1; i <= L.length; i++) {
        const l = L[i - 1];
        if (HANDLER_RES.some((re) => re.test(l))) {
            if (CLASS_LEVEL_RE.test(l) && L.slice(i, i + 3).some((x) => /\bclass\b/.test(x)))
                continue;
            hs.push(i);
        }
        else if (useServer && SERVER_ACTION_RE.test(l)) {
            hs.push(i);
        }
    }
    if (hs.length === 0)
        return null;
    const handlers = hs.map((s, k) => {
        let a = s;
        while (a > 1 && a > s - 8 && DECORATION_RE.test(L[a - 2]))
            a--;
        const e = Math.min(L.length, k + 1 < hs.length ? hs[k + 1] - 1 : s + BODY_LINES, s + BODY_LINES);
        const out = [];
        for (let n = a; n <= e; n++)
            out.push(numbered(L, n));
        const snippet = out.join('\n');
        return { line: s, snippet, mutating: MUTATING_RE.test(`${out[0]}${snippet.slice(0, 400)}`) };
    });
    const header = [];
    for (let n = 1; n < Math.min(hs[0], 60); n++) {
        if (HEADER_RE.test(L[n - 1]))
            header.push(numbered(L, n));
    }
    return { file: file.split('\\').join('/'), header: header.slice(-25).join('\n'), handlers };
}
/** The project-wide auth configuration lines of one file (`file:line: text`). */
export function findAuthConfigLines(file, source, max = 40) {
    const out = [];
    const L = source.split('\n');
    if (L.length > MAX_ROUTE_FILE_LINES)
        return out;
    const f = file.split('\\').join('/');
    for (let i = 1; i <= L.length && out.length < max; i++) {
        const l = L[i - 1];
        if (l.length < 300 && AUTH_CONFIG_RE.test(l))
            out.push(`${f}:${i}: ${l.trim().slice(0, 160)}`);
    }
    return out;
}
/**
 * Per-file batches of at most `maxHandlers` handlers / `maxChars` snippet
 * characters, batches with the most mutating or id-taking handlers first,
 * capped at `maxBatches`. `total` is the batch count before the cap.
 */
export function buildRouteAuditBatches(files, opts = {}) {
    const maxHandlers = opts.maxHandlers ?? 6;
    const maxChars = opts.maxChars ?? 7000;
    const maxBatches = opts.maxBatches ?? 30;
    const items = [];
    for (const f of files) {
        let cur = [];
        let size = 0;
        const flush = () => {
            if (cur.length === 0)
                return;
            items.push({ score: cur.filter((h) => h.mutating).length, order: items.length, batch: { file: f.file, header: f.header, handlers: cur } });
            cur = [];
            size = 0;
        };
        for (const h of f.handlers) {
            if (cur.length > 0 && (cur.length >= maxHandlers || size + h.snippet.length > maxChars))
                flush();
            cur.push(h);
            size += h.snippet.length;
        }
        flush();
    }
    items.sort((a, b) => b.score - a.score || a.order - b.order);
    return { batches: items.slice(0, maxBatches).map((x) => x.batch), total: items.length };
}
//# sourceMappingURL=route-handlers.js.map