import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

export function createDesktopDrag(pluginRoot) {
  let worker;
  let pending;
  let requests = Promise.resolve();
  let stopped = false;

  function disconnect(child, error) {
    if (worker !== child) return;
    worker = undefined;
    pending?.finish(error);
  }

  async function connect() {
    const script = await readFile(join(pluginRoot, 'miniapp/node/desktop-drag.ps1'), 'utf8');
    if (stopped) throw new Error('desktop_drag_stopped');
    const shell = join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const child = spawn(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    worker = child;
    child.once('error', (error) => disconnect(child, error));
    child.once('close', () => disconnect(child, new Error('desktop_drag_closed')));
    child.stdin.on('error', (error) => disconnect(child, error));
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (worker !== child) return;
      if (line === 'ok') pending?.finish(undefined, true);
      else if (line === 'ignored') pending?.finish(undefined, false);
      else if (line === 'error') pending?.finish(new Error('desktop_drag_failed'));
    });
    return child;
  }

  return {
    send(command) {
      const task = requests.then(async () => {
        if (stopped) throw new Error('desktop_drag_stopped');
        const child = worker ?? await connect();
        if (worker !== child) throw new Error('desktop_drag_closed');
        return new Promise((resolve, reject) => {
          const timeout = setTimeout(() => {
            disconnect(child, new Error('desktop_drag_timeout'));
            child.kill();
          }, 6_000);
          pending = {
            finish(error, result) {
              clearTimeout(timeout);
              pending = undefined;
              if (error) reject(error);
              else resolve(result);
            },
          };
          child.stdin.write(command + '\n');
        });
      });
      requests = task.catch(() => {});
      return task;
    },
    async dispose() {
      stopped = true;
      if (worker) {
        const child = worker;
        disconnect(child, new Error('desktop_drag_stopped'));
        child.kill();
      }
      await requests;
    },
  };
}
