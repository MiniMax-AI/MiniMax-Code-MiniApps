import { spawn } from 'node:child_process';

export const PYTHON = 'python3';

/**
 * Run the bundled importer with a fixed argument array (never a shell).
 * stdout carries the final JSON summary; stderr carries progress events.
 */
export function runPython(script, args, { cwd, children, onEvent, timeout } = {}) {
  const child = spawn(PYTHON, ['-B', script, ...args], {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  children?.add(child);
  let stdout = '';
  let stderr = '';
  let pending = '';
  let settled = false;
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-8000);
    pending += chunk;
    let index;
    while ((index = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, index).trim();
      pending = pending.slice(index + 1);
      if (!line) continue;
      try {
        onEvent?.(JSON.parse(line));
      } catch {
        // Not an event line; the summary and errors are read separately.
      }
    }
  });
  const timer = timeout ? setTimeout(() => child.kill('SIGKILL'), timeout) : null;
  return new Promise((resolvePromise, rejectPromise) => {
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      children?.delete(child);
      if (timer) clearTimeout(timer);
      fn(value);
    };
    child.on('error', (error) => finish(rejectPromise, error));
    child.on('close', (code) => {
      let result = null;
      const last = stdout.trim().split('\n').pop() || '';
      try {
        result = JSON.parse(last);
      } catch {
        result = null;
      }
      finish(resolvePromise, { code, result, stderr });
    });
  });
}
