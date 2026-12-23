// 运行台账（内存 runs + 磁盘 JSONL + 可写性自证）
import path from 'node:path';
import { legacyWorkDirs } from '../../config/probe.js';
import { wslToWin } from '../../config/platform.js';
import { getHomeResolution, homePath, migrateLegacyFile } from '../../home.js';
import fs from 'node:fs';
import { errorCode, errorMessage } from '../../core/json.js';
/** 3.2：jobs 台账属于持久数据，固定落在 home；旧 workDir 台账仅在目标缺失时复制。 */
export function migrateLegacyLedger(target, dirs = legacyWorkDirs()) {
    // 3.4: profile homes must not inherit legacy workDir queue/jobs copies.
    if (getHomeResolution().source === 'profile')
        return;
    if (fs.existsSync(target))
        return;
    for (const dir of dirs) {
        const from = path.join(dir, 'jobs', 'index.jsonl');
        if (path.resolve(from) === path.resolve(target))
            continue;
        const migrated = migrateLegacyFile(from, target);
        if (migrated.result === 'copied')
            return;
    }
}
export function createLedgerStore() {
    const runs = new Map();
    const LEDGER = homePath('jobs', 'index.jsonl');
    migrateLegacyLedger(LEDGER);
    const LEDGER_DIR = path.dirname(LEDGER);
    // ---- v0.9.3（同源）：持久目录可写性 —— 旧版台账/日志写失败是**静默**的
    // （实测：目录落在只读挂载上时，磁盘台账一条都写不进去，而 op=list/status 只会说"没有记录"）。
    const ledgerWarn = null;
    let workdirProbeCache = null;
    function workdirProbe() {
        if (workdirProbeCache)
            return workdirProbeCache;
        const out = {
            wsl: LEDGER_DIR,
            win: wslToWin(LEDGER_DIR),
            writable: false,
            error: null,
        };
        try {
            fs.mkdirSync(LEDGER_DIR, { recursive: true });
            const probe = path.join(LEDGER_DIR, '.dsh_write_probe_' + process.pid);
            fs.writeFileSync(probe, 'ok', 'utf8');
            fs.unlinkSync(probe);
            out.writable = true;
        }
        catch (e) {
            out.error = errorCode(e) || errorMessage(e).slice(0, 200);
        }
        workdirProbeCache = out;
        return out;
    }
    function ledgerAppend(_rec) {
        // The legacy ledger is read-only: the JobStore snapshot owns all writes.
        void _rec;
    }
    function ledgerState() {
        const p = workdirProbe();
        return {
            path: LEDGER,
            writable: !!p.writable && !ledgerWarn,
            workDir: p,
            lastError: ledgerWarn ? ledgerWarn.error : p.writable ? null : p.error,
            hint: ledgerWarn
                ? ledgerWarn.hint
                : p.writable
                    ? null
                    : 'workDir 不可写（' +
                        String(p.error) +
                        '）：台账/日志会静默失败 —— 换一个可写 workDir（WSL 路径也行）。',
        };
    }
    function ledgerList(limit = 40) {
        try {
            const lines = fs
                .readFileSync(LEDGER, 'utf8')
                .trim()
                .split(String.fromCharCode(10))
                .filter(Boolean)
                .slice(-limit * 4);
            const by = new Map();
            for (const l of lines) {
                try {
                    const o = JSON.parse(l);
                    const id = String(o.id);
                    by.set(id, Object.assign(by.get(id) || {}, o));
                }
                catch (e) {
                    /* skip */
                }
            }
            return Array.from(by.values())
                .sort((a, b) => (Number(b.startedAt) || 0) - (Number(a.startedAt) || 0))
                .slice(0, limit);
        }
        catch (e) {
            return [];
        }
    }
    return { runs, LEDGER, ledgerAppend, ledgerState, ledgerList };
}
//# sourceMappingURL=state.js.map