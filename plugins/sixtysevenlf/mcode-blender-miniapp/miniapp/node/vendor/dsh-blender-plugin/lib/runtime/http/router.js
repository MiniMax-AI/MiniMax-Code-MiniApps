import { json } from './response.js';
import { errorDetail } from '../core/json.js';
import { callerFromRequest, callerHeaderSnapshot } from './caller.js';
import { createContext } from './context.js';
import { legacyEnvelope } from './legacy-envelope.js';
import { BodyTooLarge, payloadOf, readRequestBody } from './middleware.js';
function matches(spec, req, path) {
    if (spec.method && req.method !== spec.method)
        return false;
    if (spec.paths)
        return spec.paths.includes(path);
    return path === spec.exact || Boolean(spec.prefix && path.startsWith(spec.prefix));
}
function methodAllowed(spec, path) {
    if (spec.paths)
        return spec.paths.includes(path);
    return path === spec.exact || Boolean(spec.prefix && path.startsWith(spec.prefix));
}
export function createRouter(deps) {
    let seq = 0;
    return async function router(req, res) {
        const url = new URL(req.url || '/', 'http://' + deps.HOST + ':' + String(deps.PORT));
        const path = url.pathname;
        deps.state.bump(path);
        let pathMatched = false;
        for (const entry of deps.table) {
            const spec = entry.spec;
            if (!methodAllowed(spec, path))
                continue;
            pathMatched = true;
            if (!matches(spec, req, path))
                continue;
            let body = '';
            try {
                if (req.method !== 'GET' && req.method !== 'HEAD')
                    body = await readRequestBody(req);
            }
            catch (e) {
                if (e instanceof BodyTooLarge) {
                    json(res, 413, legacyEnvelope({ ok: false, error: 'payload too large' }));
                    return;
                }
                json(res, 400, legacyEnvelope({ ok: false, error: errorDetail(e) }));
                return;
            }
            const payload = payloadOf(body);
            seq += 1;
            const ctx = createContext(req, res, {
                id: seq,
                caller: callerFromRequest(req),
                headerSnapshot: callerHeaderSnapshot(req),
                route: spec,
                body,
                payload,
                query: url.searchParams,
                signal: null,
                deadline: Date.now() + 30000,
                url,
                path,
            });
            try {
                const failure = deps.gate(spec, ctx);
                if (failure) {
                    json(res, 409, failure);
                    return;
                }
                await entry.fn(ctx);
            }
            catch (e) {
                json(res, 500, legacyEnvelope({ ok: false, error: errorDetail(e) }));
            }
            return;
        }
        if (pathMatched) {
            json(res, 405, legacyEnvelope({ ok: false, error: 'method not allowed', path }));
            return;
        }
        json(res, 404, legacyEnvelope({ ok: false, error: 'not found', path }));
    };
}
//# sourceMappingURL=router.js.map