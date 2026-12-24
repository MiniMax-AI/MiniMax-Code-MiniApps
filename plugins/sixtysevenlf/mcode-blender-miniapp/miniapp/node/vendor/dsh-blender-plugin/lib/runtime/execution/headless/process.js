import fs from 'node:fs';
import path from 'node:path';
import { headlessLogNames } from '#shared/platform/file-guard.js';
import { wslToWin } from '../../config/platform.js';
import { makeStageScanner } from '../../core/progress.js';
import { processChildShim } from '../../capabilities/process-supervisor.js';
/**
 * Open the per-run stdout/stderr logs. Returning null streams is intentional: a read-only
 * outdir must not fail the run, it only loses live logging (the caller has a fallback).
 */
export function createHeadlessLogStreams(logDirWsl, t0, runId) {
    const stamp = new Date(t0).toISOString().replace(/[:.]/g, '-');
    let logs;
    let soStream = null;
    let seStream = null;
    try {
        fs.mkdirSync(logDirWsl, { recursive: true });
        const logNames = headlessLogNames(stamp, runId); // F-09：同毫秒两个 run 不再互写同一个 log
        const soPath = path.join(logDirWsl, logNames.stdout);
        const sePath = path.join(logDirWsl, logNames.stderr);
        soStream = fs.createWriteStream(soPath);
        seStream = fs.createWriteStream(sePath);
        logs = {
            stdout: wslToWin(soPath),
            stderr: wslToWin(sePath),
            stdoutWsl: soPath,
            stderrWsl: sePath,
        };
    }
    catch (e) {
        logs = null;
    }
    return { logs, soStream, seStream, stamp };
}
/**
 * Spawn Blender and capture its streams until close. The function never rejects for a
 * spawn error: it returns spawnErr so the caller can classify it into a receipt.
 */
export async function spawnHeadless(args, childEnv, timeoutMs, runRec, streams, blenderExe, supervisorArg, onHandle) {
    let so = '', se = '';
    const CAP = 262144;
    const { soStream, seStream } = streams;
    // v0.9.3：stage 心跳扫描 + 增量落盘（run 运行期间 op=status.stage / 日志就有内容）
    const scanOut = makeStageScanner(runRec), scanErr = makeStageScanner(runRec);
    const push = (text, which) => {
        if (which === 'o') {
            so = (so + text).slice(-CAP);
            scanOut(text);
            try {
                if (soStream)
                    soStream.write(text);
            }
            catch (e) {
                /* ignore */
            }
        }
        else {
            se = (se + text).slice(-CAP);
            scanErr(text);
            try {
                if (seStream)
                    seStream.write(text);
            }
            catch (e) {
                /* ignore */
            }
        }
    };
    const supervisor = supervisorArg;
    if (!supervisor)
        throw new Error('headless spawn requires the App ProcessSupervisor');
    const handle = supervisor.start({
        command: blenderExe,
        args,
        env: childEnv,
        timeoutMs,
        logCap: CAP,
        onStdout: (text) => push(text, 'o'),
        onStderr: (text) => push(text, 'e'),
    });
    runRec.child = processChildShim(handle);
    runRec.pid = handle.pid;
    onHandle?.({ pid: handle.pid, cancel: () => handle.cancel() });
    const result = await handle.done;
    let spawnErr = null;
    if (result.failure) {
        spawnErr = new Error(result.failure.root_cause);
        const code = result.failure.evidence.code;
        if (typeof code === 'string')
            spawnErr.code = code;
    }
    return {
        so,
        se,
        exitCode: result.code,
        signal: result.signal,
        spawnErr,
        timedOut: result.timedOut,
        canceled: result.canceled,
    };
}
//# sourceMappingURL=process.js.map