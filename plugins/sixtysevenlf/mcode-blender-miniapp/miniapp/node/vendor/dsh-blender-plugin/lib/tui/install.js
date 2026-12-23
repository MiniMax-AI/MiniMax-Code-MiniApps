// Host-side runner for the /doctor install plans. The plan itself comes from
// the Gateway's capabilities table, so this stays a thin executor: it only runs
// the argv the user was shown, never composes a package-manager command on its
// own. Unsupported plans are displayed by the caller and are never executed.
import { spawn } from 'node:child_process';
const OUTPUT_LIMIT = 4096;
const TIMEOUT_MS = 10 * 60 * 1000;
export function runHostInstall(plan, onLine) {
    return new Promise((resolve) => {
        const argv = plan.oneClick;
        if (!argv || argv.length === 0) {
            resolve({ ok: false, detail: '没有可执行的一键安装命令' });
            return;
        }
        const [command, ...args] = argv;
        let settled = false;
        let stderr = '';
        let stdout = '';
        let timer = null;
        const finish = (result) => {
            if (settled)
                return;
            settled = true;
            if (timer)
                clearTimeout(timer);
            resolve(result);
        };
        let child;
        try {
            child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        }
        catch (e) {
            resolve({ ok: false, detail: e.message });
            return;
        }
        const append = (text, chunk) => {
            const next = text + chunk.toString();
            return next.length > OUTPUT_LIMIT ? next.slice(-OUTPUT_LIMIT) : next;
        };
        child.stdout?.on('data', (chunk) => {
            stdout = append(stdout, chunk);
            onLine?.(chunk.toString());
        });
        child.stderr?.on('data', (chunk) => {
            stderr = append(stderr, chunk);
            onLine?.(chunk.toString());
        });
        child.on('error', (e) => finish({ ok: false, detail: e.message }));
        child.on('exit', (code) => {
            if (code === 0) {
                finish({ ok: true, detail: '安装命令已成功退出' });
                return;
            }
            const tail = (stderr || stdout).trim().split(/\r?\n/).slice(-3).join(' ');
            finish({ ok: false, detail: '安装命令退出码 ' + String(code) + (tail ? '：' + tail : '') });
        });
        timer = setTimeout(() => {
            try {
                child.kill('SIGKILL');
            }
            catch {
                /* already gone */
            }
            finish({ ok: false, detail: '安装命令超时' });
        }, TIMEOUT_MS);
        if (typeof timer.unref === 'function')
            timer.unref();
    });
}
//# sourceMappingURL=install.js.map