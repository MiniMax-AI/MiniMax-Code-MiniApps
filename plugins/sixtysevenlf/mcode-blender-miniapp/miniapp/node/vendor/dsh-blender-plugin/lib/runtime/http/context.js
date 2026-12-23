import { json, streamJson } from './response.js';
/** Bind the response helpers to this request's response; req/res stay private. */
export function createContext(req, res, init) {
    const origin = req.headers.origin;
    return {
        ...init,
        method: req.method || '',
        origin: typeof origin === 'string' ? origin : null,
        json: (code, obj) => json(res, code, obj),
        stream: (producer, hbMs) => streamJson(res, producer, hbMs),
        raw: (code, headers, body) => {
            res.writeHead(code, headers);
            res.end(body);
        },
    };
}
//# sourceMappingURL=context.js.map