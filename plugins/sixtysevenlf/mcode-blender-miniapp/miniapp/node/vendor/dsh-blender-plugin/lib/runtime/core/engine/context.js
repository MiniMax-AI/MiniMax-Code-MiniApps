// Explicit engine context: the composition root builds every dependency here and
// hands the same object to the assembler and factories. No shared mutable bag.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { winToWsl } from '../../config/platform.js';
import { createRuntimeEnv } from '../../app-context.js';
import { createPySource, createPythonInvoker } from '../../kernel/python-source.js';
import { isWsl } from '../../config/platform.js';
import { createRenderState } from '../render-state.js';
import { createEngineMetrics, installAddonSend } from './lifecycle.js';
const RUNTIME_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export function createEngineContext(input = {}) {
    const addon = input.addonClient;
    if (!addon) {
        throw new Error('createEngine requires a Gateway addon client (3.1): no direct addon TCP path');
    }
    const runtime = input.runtime || createRuntimeEnv();
    const { paths, config } = runtime;
    const { RENDER_FLAG_WSL, RENDER_FLAG_WIN, RENDER_STALE_MS, readRenderFlag, clearRenderFlag } = createRenderState(paths);
    const injected = new Set();
    const metrics = createEngineMetrics();
    installAddonSend(addon, metrics, readRenderFlag);
    const SESSION_NAME = String(process.env.DSH_SESSION || 'plugin-pid-' + process.pid);
    const RESULTS_DIR = path.join(winToWsl(paths.WIN_TMP), 'results');
    const pythonInvoker = createPythonInvoker({
        pyRoot: paths.PY_ROOT,
        blenderExe: config.blenderExe,
        isWsl: isWsl(),
    });
    const bootPayload = {
        runtime_dir: pythonInvoker.runtimeDir,
        win_tmp: paths.WIN_TMP,
        env: paths.ENV_SETTINGS,
    };
    const kernel = pythonInvoker.boot(bootPayload);
    const pySource = createPySource({
        pyRoot: paths.PY_ROOT,
        blenderExe: config.blenderExe,
        isWsl: isWsl(),
    });
    const supervisor = input.supervisor;
    const vision = input.vision;
    if (!supervisor)
        throw new Error('createEngine requires the App ProcessSupervisor');
    if (!vision)
        throw new Error('createEngine requires the App VisionService');
    return {
        addon,
        runtime,
        paths,
        config,
        metrics,
        readRenderFlag,
        supervisor,
        vision,
        injected,
        SESSION_NAME,
        RESULTS_DIR,
        HERE: RUNTIME_DIR,
        blenderExe: config.blenderExe,
        winTmp: paths.WIN_TMP,
        envSettings: paths.ENV_SETTINGS,
        pyImportExpr: pySource.pyImportExpr,
        pyPreloadExpr: pySource.pyPreloadExpr,
        RENDER_FLAG_WSL,
        RENDER_FLAG_WIN,
        RENDER_STALE_MS,
        clearRenderFlag,
        flags: { RENDER_FLAG_WSL, RENDER_FLAG_WIN, RENDER_STALE_MS, clearRenderFlag },
        kernelBootstrap: kernel,
        pythonInvoker,
        bootPayload,
        pySource,
        ledger: input.ledger,
        jobs: input.jobs,
        jobStore: input.jobStore,
        jobQueue: input.jobQueue,
        jobStart: input.jobStart,
        workers: input.workers,
        txn: input.txn,
        preset: input.preset,
        engineApi: input.engineApi,
        dispatch: input.dispatch,
        planDispatch: input.planDispatch,
        perfCall: input.perfCall,
        headless: input.headless,
    };
}
//# sourceMappingURL=context.js.map