import { createSupervisor, probePortListener } from '../supervisor.js';
import { createGatewayClient } from '../gateway-client/index.js';
import { createGatewayBinding } from './gateway-binding.js';
import { hostIdentity } from './backend/host-id.js';
import { killGatewayTree, spawnGatewayChild } from './backend/spawn.js';
/** Production dependencies for one port (health comes from the bound client). */
export function productionDeps(port, getClient = () => null, bootGuard) {
    return {
        port,
        spawnGateway: (target) => {
            // Contract/unit tests exercise the unreachable path on a closed port; they
            // must never spawn a real Gateway from inside the suite.
            if (process.env.DSH_BLENDER_TEST_NO_SPAWN === '1') {
                throw new Error('Gateway spawn disabled by DSH_BLENDER_TEST_NO_SPAWN');
            }
            const extra = bootGuard
                ? {
                    DSH_BLENDER_SWITCH_GUARD_ID: bootGuard.id,
                    DSH_BLENDER_SWITCH_STARTED_AT: String(bootGuard.startedAt),
                }
                : undefined;
            return spawnGatewayChild(target, extra);
        },
        probePort: probePortListener,
        healthProbe: (signal) => getClient()?.health(signal) ?? Promise.resolve(null),
        hostId: () => hostIdentity(),
        killTree: (target) => killGatewayTree(target),
        now: () => Date.now(),
        setTimeout: (handler, ms) => setTimeout(handler, ms),
        clearTimeout: (timer) => clearTimeout(timer),
    };
}
/** Build a raw switch/restore target without registering it in the maps yet. */
export function createSwitchTargetSupervisor(port, bootGuard = null) {
    let client = null;
    const supervisor = createSupervisor(productionDeps(port, () => client, bootGuard));
    client = createGatewayClient({ baseUrl: supervisor.endpoint().baseUrl });
    return { supervisor, client };
}
/** Publish a successfully switched/restored target into the per-port maps. */
export function registerSwitchedTarget(oldPort, newPort, binding, target) {
    // Direct createGatewayBinding() callers (unit fakes) do not own the per-port
    // registry; leave them untouched and keep the raw target.
    if (!knownBindings.has(binding))
        return target;
    const supervisor = managedPorts.get(target.supervisor) === newPort
        ? target.supervisor
        : createRegisteredSupervisor(newPort, target.supervisor, target.client, () => binding, Array.from(pendingStops.get(newPort) ?? []));
    for (const port of new Set([oldPort, newPort])) {
        supervisors.delete(port);
        bindings.delete(port);
        clients.delete(port);
    }
    for (const [port, current] of Array.from(bindings.entries())) {
        if (current === binding)
            bindings.delete(port);
    }
    supervisors.set(newPort, supervisor);
    bindings.set(newPort, binding);
    clients.set(newPort, target.client);
    return { supervisor, client: target.client };
}
const supervisors = new Map();
const bindings = new Map();
const clients = new Map();
const stoppingSupervisors = new WeakSet();
const pendingStops = new Map();
const nextSupervisors = new Map();
let knownBindings = new WeakSet();
let managedPorts = new WeakMap();
function createRegisteredSupervisor(port, supervisor, client, getBinding, waits) {
    const registered = {
        ensureReady: async () => {
            // A reload that arrives while older supervisors are still stopping must
            // not spawn a second Gateway in parallel: wait for every old stop first.
            for (const wait of waits)
                await wait;
            return supervisor.ensureReady();
        },
        endpoint: () => supervisor.endpoint(),
        lastFailure: () => supervisor.lastFailure(),
        stop: async () => {
            stoppingSupervisors.add(registered);
            // Keep the registry entry until stop settles: a reload on the same port must
            // wait for the old Gateway, not construct a fresh supervisor that spawns in
            // parallel with the old one's shutdown.
            const stopSet = pendingStops.get(port) ?? new Set();
            pendingStops.set(port, stopSet);
            let stopping = null;
            stopping = (async () => {
                try {
                    await supervisor.stop();
                }
                finally {
                    stoppingSupervisors.delete(registered);
                    if (stopping)
                        stopSet.delete(stopping);
                    if (stopSet.size === 0 && pendingStops.get(port) === stopSet) {
                        pendingStops.delete(port);
                    }
                    const binding = getBinding();
                    const promoted = nextSupervisors.get(port);
                    if (promoted) {
                        const eligible = promoted.supervisor !== registered &&
                            !stoppingSupervisors.has(promoted.supervisor) &&
                            bindings.get(port) === promoted.binding;
                        if (eligible) {
                            nextSupervisors.delete(port);
                            supervisors.set(port, promoted.supervisor);
                        }
                        else if (promoted.supervisor === registered ||
                            stoppingSupervisors.has(promoted.supervisor) ||
                            bindings.get(port) !== promoted.binding) {
                            nextSupervisors.delete(port);
                        }
                    }
                    if (supervisors.get(port) === registered)
                        supervisors.delete(port);
                    if (bindings.get(port) === binding)
                        bindings.delete(port);
                    if (clients.get(port) === client)
                        clients.delete(port);
                }
            })();
            stopSet.add(stopping);
            await stopping;
        },
    };
    managedPorts.set(registered, port);
    return registered;
}
function createRecord(port, waits) {
    let clientRef = null;
    const supervisor = createSupervisor(productionDeps(port, () => clientRef));
    const client = createGatewayClient({ baseUrl: supervisor.endpoint().baseUrl });
    clientRef = client;
    const registered = createRegisteredSupervisor(port, supervisor, client, () => record.binding, waits);
    const record = {
        supervisor: registered,
        client,
        binding: createGatewayBinding(registered, client),
    };
    knownBindings.add(record.binding);
    return record;
}
/**
 * The production construction point: one supervisor per port, recreated after a
 * previous plugin load stopped it. Tools and lifecycle in one plugin load share
 * this instance, so they cannot disagree about whether the Gateway is running.
 */
export function supervisorFor(port) {
    const existing = supervisors.get(port);
    if (existing)
        return existing;
    const record = createRecord(port, Array.from(pendingStops.get(port) ?? []));
    supervisors.set(port, record.supervisor);
    bindings.set(port, record.binding);
    clients.set(port, record.client);
    return record.supervisor;
}
/** The one binding for a port: supervisor + client derived from endpoint().baseUrl. */
export function gatewayBindingFor(port) {
    const existing = bindings.get(port);
    if (existing && !stoppingSupervisors.has(existing.supervisor))
        return existing;
    if (!existing) {
        const current = supervisors.get(port);
        if (current && !stoppingSupervisors.has(current)) {
            // Defensive: a live supervisor without a binding must still yield one
            // rather than letting the next plugin.apply crash on undefined.
            const client = clients.get(port) ?? createGatewayClient({ baseUrl: current.endpoint().baseUrl });
            const binding = createGatewayBinding(current, client);
            clients.set(port, client);
            bindings.set(port, binding);
            return binding;
        }
        const record = createRecord(port, Array.from(pendingStops.get(port) ?? []));
        bindings.set(port, record.binding);
        clients.set(port, record.client);
        if (current) {
            nextSupervisors.set(port, { supervisor: record.supervisor, binding: record.binding });
        }
        else {
            supervisors.set(port, record.supervisor);
        }
        return record.binding;
    }
    const record = createRecord(port, Array.from(pendingStops.get(port) ?? []));
    bindings.set(port, record.binding);
    clients.set(port, record.client);
    nextSupervisors.set(port, { supervisor: record.supervisor, binding: record.binding });
    return record.binding;
}
/** Test seam: forget every cached supervisor without touching live processes. */
export function resetSupervisorsForTest() {
    supervisors.clear();
    bindings.clear();
    clients.clear();
    pendingStops.clear();
    nextSupervisors.clear();
    knownBindings = new WeakSet();
    managedPorts = new WeakMap();
}
//# sourceMappingURL=supervisor-wiring.js.map