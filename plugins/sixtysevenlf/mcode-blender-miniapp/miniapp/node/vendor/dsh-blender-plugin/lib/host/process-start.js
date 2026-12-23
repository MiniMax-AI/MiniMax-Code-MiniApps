/**
 * Process start time helper shared by host identity and profile locks.
 *
 * The value is normalized to whole epoch milliseconds (floored to a second) so
 * Windows, Linux and macOS comparisons agree. Any query failure returns null
 * and callers must fail closed instead of guessing.
 */
import { execFileSync as realExecFileSync } from 'node:child_process';
import fs from 'node:fs';
const EXEC_TIMEOUT_MS = 5000;
function defaultAdapter() {
    return {
        platform: process.platform,
        readFileSync: (file, encoding) => fs.readFileSync(file, encoding),
        execFileSync: (file, args, options) => realExecFileSync(file, args, options),
    };
}
function floorSecond(ms) {
    if (!Number.isFinite(ms))
        return null;
    return Math.floor(ms / 1000) * 1000;
}
function parseDateToSecond(text) {
    const trimmed = text.trim();
    if (!trimmed)
        return null;
    // PowerShell's "o" format may carry 7 fractional digits; normalize to ms.
    const normalized = trimmed.replace(/\.(\d{3})\d+/, '.$1');
    const ms = Date.parse(normalized);
    return floorSecond(ms);
}
function readLinux(pid, adapter) {
    const read = adapter.readFileSync || ((file, encoding) => fs.readFileSync(file, encoding));
    const stat = read('/proc/' + String(pid) + '/stat', 'utf8');
    const closeParen = stat.lastIndexOf(')');
    if (closeParen < 0)
        return null;
    const fields = stat
        .slice(closeParen + 1)
        .trim()
        .split(/\s+/);
    // fields[0] is field 3 (state); starttime is field 22 -> index 19.
    const ticks = Number(fields[19]);
    if (!Number.isFinite(ticks) || ticks < 0)
        return null;
    const procStat = read('/proc/stat', 'utf8');
    const match = /^btime\s+(\d+)/m.exec(procStat);
    if (!match)
        return null;
    const btime = Number(match[1]);
    if (!Number.isFinite(btime) || btime <= 0)
        return null;
    const hz = adapter.clockTicksPerSecond || 100;
    if (!Number.isFinite(hz) || hz <= 0)
        return null;
    return floorSecond((btime + ticks / hz) * 1000);
}
function readPosixPs(pid, adapter) {
    const exec = adapter.execFileSync ||
        ((file, args, options) => realExecFileSync(file, args, options));
    const out = exec('ps', ['-p', String(pid), '-o', 'lstart='], {
        encoding: 'utf8',
        timeout: EXEC_TIMEOUT_MS,
    });
    return parseDateToSecond(String(out));
}
function readWindows(pid, adapter) {
    const exec = adapter.execFileSync ||
        ((file, args, options) => realExecFileSync(file, args, options));
    const command = '(Get-Process -Id ' +
        String(pid) +
        " -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')";
    const out = exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
        encoding: 'utf8',
        timeout: EXEC_TIMEOUT_MS,
        windowsHide: true,
    });
    return parseDateToSecond(String(out));
}
const productionStartCache = new Map();
export function readProcessStartedAt(pid, adapter) {
    if (!Number.isInteger(pid) || pid <= 0)
        return null;
    const custom = adapter !== undefined;
    if (!custom) {
        const cached = productionStartCache.get(pid);
        if (cached !== undefined)
            return cached;
    }
    const active = adapter || defaultAdapter();
    try {
        let value;
        switch (active.platform) {
            case 'linux':
                value = readLinux(pid, active);
                break;
            case 'darwin':
            case 'freebsd':
            case 'openbsd':
            case 'sunos':
                value = readPosixPs(pid, active);
                break;
            case 'win32':
                value = readWindows(pid, active);
                break;
            default:
                value = readPosixPs(pid, active);
                break;
        }
        if (value !== null && !custom)
            productionStartCache.set(pid, value);
        return value;
    }
    catch {
        return null;
    }
}
/** Current host process start time; throws with a stable code if unreadable. */
export function selfProcessStartedAt(pid = process.pid) {
    const value = readProcessStartedAt(pid);
    if (value === null) {
        throw new Error('process_start_unavailable: cannot read start time for pid ' + String(pid));
    }
    return value;
}
//# sourceMappingURL=process-start.js.map