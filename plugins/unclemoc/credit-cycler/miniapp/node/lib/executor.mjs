/**
 * 宿主侧执行器：插件只发意图、收结果，自己不碰任何登录凭据。
 *
 * 命令必须是「命令 + 参数」的数组（不走 shell），stdin 收到 JSON 载荷，
 * 退出码判定成败，stdout 若是 JSON 对象则解析。
 */
import { spawn } from 'node:child_process';

const MAX_DETAIL = 500;

export function dryRunResult(payload) {
  return {
    ok: true,
    code: 'DRY_RUN',
    detail: `dryRun 已开启，未真正执行：${payload.action}`,
    payload: { dryRun: true, action: payload.action },
  };
}

export function runCommand(command, payload, { timeoutMs = 60_000 } = {}) {
  return new Promise((resolve) => {
    if (!Array.isArray(command) || command.length === 0) {
      resolve({
        ok: false,
        code: 'NOT_CONFIGURED',
        detail: '未配置执行命令（config.executor.resetCommand / resumeCommand），无法执行',
        payload: null,
      });
      return;
    }

    let child;
    try {
      child = spawn(command[0], command.slice(1), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      resolve({
        ok: false,
        code: 'COMMAND_NOT_FOUND',
        detail: `执行命令无法启动：${command[0]}（${error.code || error.message}）`,
        payload: null,
      });
      return;
    }

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.stdin.on('error', () => {
      /* 子进程提前退出时写 stdin 会 EPIPE，不影响结果判定 */
    });

    const finish = (result) => {
      clearTimeout(timer);
      resolve(result);
    };

    child.on('error', (error) => {
      finish({
        ok: false,
        code: 'COMMAND_NOT_FOUND',
        detail: `执行命令无法启动：${command[0]}（${error.code || error.message}）`,
        payload: null,
      });
    });

    child.on('close', (code) => {
      if (timedOut) {
        finish({ ok: false, code: 'TIMEOUT', detail: `执行超时（${timeoutMs / 1000}s）：${command[0]}`, payload: null });
        return;
      }
      let parsed = null;
      const out = stdout.trim();
      if (out !== '') {
        try {
          const maybe = JSON.parse(out);
          if (maybe && typeof maybe === 'object' && !Array.isArray(maybe)) parsed = maybe;
        } catch {
          parsed = null;
        }
      }
      if (code !== 0) {
        const tail = (stderr.trim() || out).slice(0, MAX_DETAIL);
        finish({
          ok: false,
          code: 'EXIT_NONZERO',
          detail: `退出码 ${code}${tail ? `；${stderr.trim() ? 'stderr' : 'stdout'}: ${tail}` : ''}`,
          payload: parsed,
        });
        return;
      }
      finish({
        ok: true,
        code: 'OK',
        detail: typeof parsed?.detail === 'string' ? parsed.detail : '执行成功',
        payload: parsed,
      });
    });

    try {
      child.stdin.write(JSON.stringify(payload));
      child.stdin.end();
    } catch {
      /* 交给 close/error 分支判定 */
    }
  });
}
