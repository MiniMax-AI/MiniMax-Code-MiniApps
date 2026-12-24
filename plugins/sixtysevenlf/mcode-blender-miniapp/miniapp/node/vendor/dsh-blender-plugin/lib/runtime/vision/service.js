import path from 'node:path';
import { pluginSettingsFromEnv } from '../config/load.js';
import { createRuntimeConfigStore } from './runtime-config.js';
import { createVisionManager } from './manager.js';
import { createVisionDispatch } from './dispatch.js';
import { DEFAULT_INSTALL_TIMEOUTS, createVisionInstaller } from './installer.js';
export function createVisionService(deps) {
    const sharedRoot = deps.sharedRoot ??
        (deps.sharedVisionRoot ? path.dirname(path.resolve(deps.sharedVisionRoot)) : deps.homeDir);
    const store = createRuntimeConfigStore({
        homeDir: deps.homeDir,
        fileConfig: deps.config.fileConfig,
        pluginConfig: pluginSettingsFromEnv(process.env.DSH_BLENDER_PLUGIN_CONFIG).cfg,
    });
    const manager = createVisionManager({
        homeDir: deps.homeDir,
        sharedRoot,
        store,
        supervisor: deps.supervisor,
    });
    const installer = createVisionInstaller({
        homeDir: deps.homeDir,
        sharedRoot,
        supervisor: deps.supervisor,
        timeouts: DEFAULT_INSTALL_TIMEOUTS,
        values: () => {
            const active = store.getState().active?.values;
            return {
                python: active?.python ?? '',
                venv: active?.venv ?? '',
                backend: active?.backend ?? 'opencv',
            };
        },
    });
    const dispatch = createVisionDispatch({
        homeDir: deps.homeDir,
        sharedRoot,
        store,
        manager,
        installStatus: () => installer.status(),
    });
    let disposed = false;
    const dispose = async () => {
        if (disposed)
            return;
        disposed = true;
        installer.dispose();
        await manager.dispose();
    };
    return {
        workerStatus: () => manager.status(),
        dnnStatus: () => manager.dnnStatus(),
        reconcile: () => manager.reconcile(),
        statusReport: () => dispatch.handle('vision_status'),
        ensureInstalled: () => installer.ensureInstalled(),
        installStatus: () => installer.status(),
        dispose,
        op: (op, payload) => dispatch.handle(op, payload),
        status: () => manager.status(),
    };
}
//# sourceMappingURL=service.js.map