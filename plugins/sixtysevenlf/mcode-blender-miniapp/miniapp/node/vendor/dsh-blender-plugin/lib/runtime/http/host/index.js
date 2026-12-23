import { handleHost } from './routes.js';
export function createHostRoutes(E) {
    return {
        async host(ctx) {
            await handleHost(E, ctx);
        },
    };
}
//# sourceMappingURL=index.js.map