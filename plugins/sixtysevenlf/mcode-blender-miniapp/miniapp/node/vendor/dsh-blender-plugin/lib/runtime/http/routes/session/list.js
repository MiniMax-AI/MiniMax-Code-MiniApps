export function createWhoHandler(E) {
    const { PORT, describeConfig, engine, leaseView, reqCounts, sessionRegistry, stats } = E;
    return async function who(ctx) {
        const caller = ctx.caller;
        ctx.json(200, {
            ok: true,
            // No caller header means no identity: never fall back to every session.
            sessions: !sessionRegistry || !caller ? [] : sessionRegistry.listFor(caller),
            lease: leaseView(),
            metrics: engine.metrics(),
            stats: stats,
            config: describeConfig({ httpPort: PORT }),
            requests: Object.fromEntries(reqCounts),
        });
        return;
    };
}
//# sourceMappingURL=list.js.map