// 通过官方 CLI 读取额度。参数固定，页面无法影响执行的程序或参数。
import { spawn } from 'node:child_process';

export const QUOTA_COMMAND = 'mmx';
export const QUOTA_ARGS = ['quota', 'show', '--output', 'json', '--non-interactive', '--no-color'];
const TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 512 * 1024;

/**
 * @param {{logger?: {warn: (code: string, fields?: any) => void} | null}} [deps]
 */
export function createQuotaReader({ logger = null } = {}) {
  /** @type {Set<import('node:child_process').ChildProcess>} */
  const children = new Set();

  /**
   * @param {AbortSignal} [signal]
   * @returns {Promise<{ok: boolean, payload?: unknown, error?: string}>}
   */
  function read(signal) {
    return new Promise((resolve) => {
      let settled = false;
      let stdout = '';
      let stderrBytes = 0;
      let timer = null;
      let child;
      try {
        // Windows 上 mmx 是 .cmd/.ps1 包装脚本，必须经由 shell 才能启动；参数是固定常量。
        child = spawn(QUOTA_COMMAND, QUOTA_ARGS, { shell: true, windowsHide: true });
      } catch {
        resolve({ ok: false, error: '无法启动 mmx 命令' });
        return;
      }
      children.add(child);

      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        children.delete(child);
        resolve(result);
      };
      const onAbort = () => {
        try {
          child.kill();
        } catch {
          /* 已经退出 */
        }
        finish({ ok: false, error: '读取额度被取消' });
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      timer = setTimeout(() => {
        try {
          logger?.warn?.('quota.timeout');
        } catch {
          /* 日志失败不影响结果 */
        }
        try {
          child.kill();
        } catch {
          /* 已经退出 */
        }
        finish({ ok: false, error: '读取额度超时' });
      }, TIMEOUT_MS);

      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk) => {
        if (stdout.length < MAX_OUTPUT_BYTES) stdout += chunk;
      });
      child.stderr?.on('data', (chunk) => {
        stderrBytes += chunk.length;
      });
      child.on('error', (error) => {
        const missing = error && /** @type {any} */ (error).code === 'ENOENT';
        finish({ ok: false, error: missing ? '本机找不到 mmx 命令' : 'mmx 命令启动失败' });
      });
      child.on('close', (code) => {
        if (code !== 0) {
          // 不把 stderr 透给页面：里面可能带凭据或内部路径。
          finish({ ok: false, error: 'mmx 执行失败（退出码 ' + String(code) + '）' });
          return;
        }
        const start = stdout.indexOf('{');
        if (start < 0) {
          finish({ ok: false, error: 'mmx 没有返回额度数据' });
          return;
        }
        try {
          finish({ ok: true, payload: JSON.parse(stdout.slice(start)) });
        } catch {
          finish({ ok: false, error: 'mmx 输出无法解析' });
        }
      });
    });
  }

  function dispose() {
    for (const child of children) {
      try {
        child.kill();
      } catch {
        /* 已经退出 */
      }
    }
    children.clear();
  }

  return { read, dispose };
}
