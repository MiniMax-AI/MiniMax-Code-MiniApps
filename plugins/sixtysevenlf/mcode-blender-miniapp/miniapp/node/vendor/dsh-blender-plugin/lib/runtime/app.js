// Pure composition root: createApp builds the HTTP server, per-App state and
// the route table. It never listens, attaches, writes files or starts timers;
// start() performs those steps in order and rolls back on failure.
import http from 'node:http';
import { createRouter } from './http/router.js';
import { createRouteTable } from './http/route-handlers.js';
import { createRouteGate } from './http/middleware.js';
import { CONTRACT_PATHS } from './http/routes.generated.js';
import { isReadOnlyRouteOp } from '#shared/protocol/op-policy.generated.js';
import { createHttpState } from './http/state.js';
import { LeaseStore } from './http/lease-store.js';
import { SessionRegistry } from './core/sessions/registry.js';
import { createSelectionStore } from './selectionstore.js';
import { gatewayInstances } from './transport/addon-handshake.js';
import { json, streamJson, readBody, hostErrText } from './http/response.js';
import { trimJob, clampIntParam } from './http/jobs.js';
import { describeConfig } from './config/load.js';
import { engineProvenance } from './engine.js';
import { createPresencePublisher } from './gateway/presence-push.js';
import { conflictError } from './gateway/lifecycle.js';
import { gatewayHostId, readGatewayOwner, removeGatewayOwner, writeGatewayOwner, } from './gateway/owner.js';
function routeDeps(deps, state, leases, sessions, selectionStore, portRef, ownerRef) {
    const { runtimeEnv, engine, jobQueue, host } = deps;
    return {
        sessionRegistry: sessions,
        jobQueue,
        gatewayOwner: () => ownerRef.current,
        engine,
        selectionStore,
        get PORT() {
            return portRef.value;
        },
        HOST: host,
        stats: state.stats,
        json,
        streamJson,
        readBody,
        pushRtt: state.pushRtt,
        rttView: state.rttView,
        reqCounts: state.reqCounts,
        bump: state.bump,
        leaseRelease: (holder) => leases.release(holder),
        leaseView: () => leases.view(),
        releaseStaleLease: (why) => leases.releaseStale(why),
        leaseAcquire: (holder, ttl, force, scope) => leases.acquire(holder, ttl, force, scope),
        isReadOnly: (path, op) => isReadOnlyRouteOp(String(path).replace(/^\//, ''), String(op)),
        trimJob,
        clampIntParam,
        describeConfig: (over) => describeConfig(runtimeEnv.config, over),
        engineProvenance,
        hostErrText,
    };
}
async function startApp(app, context, addonGateway, server, portRef, ownerRef, markStarted) {
    await app.supervisorReady;
    addonGateway.attach(server);
    const presence = createPresencePublisher(context.addonClient);
    context.presence = presence;
    context.sessions.bindPresence(presence);
    const result = await new Promise((resolve) => {
        server.once('error', (e) => {
            resolve({
                ok: false,
                port: context.port,
                error: e && e.code === 'EADDRINUSE'
                    ? conflictError(context.port, readGatewayOwner(context.port), {
                        port: context.port,
                        pid: null,
                        process: null,
                    })
                    : { code: 'listen_failed', error: String(e) },
            });
        });
        server.listen(context.port, context.host, () => {
            const address = server.address();
            if (address && typeof address === 'object' && address.port) {
                context.port = address.port;
                portRef.value = address.port;
            }
            app.port = context.port;
            // port priority: the actual listening port is the effective runtime port.
            context.config.gatewayPort = context.port;
            context.config.httpPort = context.port;
            const owner = {
                gatewayId: context.addonGateway.gatewayId,
                hostId: gatewayHostId(),
                pid: process.pid,
                endpoint: 'ws://' + context.host + ':' + String(context.port) + '/addon',
                startedAt: Date.now(),
                port: context.port,
            };
            app.owner = owner;
            ownerRef.current = owner;
            // A port-switch target starts under a boot guard; the host publishes the
            // shared endpoint only after it commits the profile config (port-switch step 6).
            if (!process.env.DSH_BLENDER_SWITCH_GUARD_ID)
                writeGatewayOwner(owner);
            markStarted();
            resolve({ ok: true, port: context.port });
        });
    });
    if (!result.ok) {
        context.presence = null;
        context.sessions.bindPresence(null);
        try {
            addonGateway.close();
        }
        catch (e) {
            /* rollback */
        }
        try {
            server.close();
        }
        catch (e) {
            /* rollback */
        }
    }
    return result;
}
async function stopApp(stopped, port, ownerRef, jobQueue, engine, addonGateway, server, vision, supervisor) {
    if (stopped.value)
        return;
    stopped.value = true;
    removeGatewayOwner(port);
    ownerRef.current = null;
    // Vision first: its worker must stop before the shared supervisor is disposed.
    try {
        await vision?.dispose();
    }
    catch (e) {
        /* shutdown is best effort */
    }
    try {
        await supervisor?.dispose();
    }
    catch (e) {
        /* shutdown is best effort */
    }
    try {
        await jobQueue.close();
    }
    catch (e) {
        /* shutdown is best effort */
    }
    for (const close of [() => engine.stop(), () => addonGateway.close()]) {
        try {
            close();
        }
        catch (e) {
            /* ignore */
        }
    }
    await new Promise((resolve) => {
        try {
            server.close(() => resolve());
            // An idle keep-alive or upgraded connection otherwise keeps the TCP
            // handle (and this process) alive after stop() resolves.
            server.closeAllConnections();
        }
        catch (e) {
            resolve();
        }
    });
}
export function createApp(deps) {
    const { runtimeEnv, engine, jobQueue, addonGateway, addonClient, port, host } = deps;
    const httpState = createHttpState();
    const leases = new LeaseStore(runtimeEnv.config.leaseTtlMs, httpState.stats);
    const selectionStore = deps.selectionStore ?? createSelectionStore();
    const sessions = deps.sessions ??
        new SessionRegistry(() => (gatewayInstances(addonClient) || []).map((x) => ({
            instanceId: x.instanceId,
            kind: x.kind,
            ready: x.ready,
            project: x.project,
        })), { config: runtimeEnv.config });
    const portRef = { value: port };
    const ownerRef = { current: null };
    const E = routeDeps(deps, httpState, leases, sessions, selectionStore, portRef, ownerRef);
    const table = createRouteTable(E);
    const gate = createRouteGate({ leases, sessions });
    const server = http.createServer(createRouter({ HOST: host, PORT: port, table, state: httpState, gate }));
    const context = {
        ...runtimeEnv,
        engine,
        jobQueue,
        addonGateway,
        addonClient,
        sessions,
        leases,
        httpState,
        selectionStore,
        presence: null,
        clock: deps.clock ?? Date.now,
        logger: deps.logger ?? ((line) => console.log(line)),
        port,
        host,
        homeLayout: deps.homeLayout,
    };
    const stoppedRef = { value: false };
    const app = {
        server,
        context,
        routes: CONTRACT_PATHS,
        owner: null,
        homeLayout: deps.homeLayout,
        port: context.port,
        host: context.host,
        engine,
        sessionRegistry: sessions,
        jobQueue,
        supervisor: deps.supervisor,
        supervisorReady: deps.supervisorReady,
        vision: deps.vision,
        addonGateway,
        addonClient,
        start: () => startApp(app, context, addonGateway, server, portRef, ownerRef, () => { }),
        stop: () => {
            context.presence = null;
            sessions.bindPresence(null);
            return stopApp(stoppedRef, context.port, ownerRef, jobQueue, engine, addonGateway, server, deps.vision, deps.supervisor);
        },
        close: () => app.stop(),
    };
    return app;
}
//# sourceMappingURL=app.js.map