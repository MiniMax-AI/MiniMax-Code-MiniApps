// Local CLI discovery and the Codex account and rate-limit reader.

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

const IS_WINDOWS = process.platform === 'win32';

/** Directories that may hold a globally installed CLI. */
export function searchDirs() {
  const dirs = [];
  const raw = process.env.PATH ?? process.env.Path ?? '';
  for (const entry of raw.split(delimiter)) {
    if (entry) dirs.push(entry);
  }
  const home = process.env.USERPROFILE ?? homedir();
  if (IS_WINDOWS) {
    if (process.env.APPDATA) dirs.push(join(process.env.APPDATA, 'npm'));
    dirs.push(join(home, 'AppData', 'Roaming', 'npm'));
  } else {
    dirs.push(join(home, '.local', 'bin'), join(home, '.npm-global', 'bin'), '/usr/local/bin', '/usr/bin');
  }
  return [...new Set(dirs)];
}

/** Find a native launcher or the npm entry without invoking a shell. */
export function findCli(name, packageName) {
  const override = process.env[`MINIMAX_AGENT_CLI_${name.toUpperCase().replace(/-/g, '_')}`];
  if (override) return { file: override, args: [] };

  for (const dir of searchDirs()) {
    const executable = join(dir, name + (IS_WINDOWS ? '.exe' : ''));
    if (existsSync(executable)) return { file: executable, args: [] };
    const entry = join(dir, 'node_modules', packageName, 'bin', name + '.js');
    if (existsSync(entry)) return { file: process.execPath, args: [entry] };
  }
  return undefined;
}

/**
 * The Codex app server speaks JSON-RPC over stdio: initialize, then the account
 * methods. One short-lived process per query, killed as soon as the answer is in.
 */
export function codexQuery(spec, methods, timeoutMs) {
  return new Promise((resolve) => {
    let stdout = '';
    let settled = false;
    const pending = new Map();
    let nextId = 1;

    const child = spawn(spec.file, [...spec.args, '--disable', 'plugins', 'app-server'], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill();
      } catch {
        // The child is already gone.
      }
      resolve(result);
    };
    const timer = setTimeout(
      () => finish({ ok: false, error: 'codex-timeout' }),
      timeoutMs,
    );

    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString();
      let index = stdout.indexOf('\n');
      while (index >= 0) {
        const line = stdout.slice(0, index).trim();
        stdout = stdout.slice(index + 1);
        if (line) {
          let message;
          try {
            message = JSON.parse(line);
          } catch {
            message = undefined;
          }
          const waiter = message && pending.get(message.id);
          if (waiter) {
            pending.delete(message.id);
            waiter(message);
          }
        }
        index = stdout.indexOf('\n');
      }
    });
    child.on('error', (error) => finish({ ok: false, error: error.message }));
    child.on('close', () => {
      for (const waiter of pending.values()) waiter(undefined);
      finish({ ok: false, error: 'codex-closed' });
    });

    const request = (method, params) =>
      new Promise((resolveRequest) => {
        const id = nextId++;
        const timerRequest = setTimeout(() => {
          pending.delete(id);
          resolveRequest(undefined);
        }, timeoutMs - 1000);
        pending.set(id, (message) => {
          clearTimeout(timerRequest);
          resolveRequest(message);
        });
        try {
          child.stdin.write(
            JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n',
          );
        } catch {
          resolveRequest(undefined);
        }
      });

    const notify = (method, params) => {
      try {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
      } catch {
        // The server is gone; the request below reports the failure.
      }
    };

    (async () => {
      const init = await request('initialize', {
        clientInfo: { name: 'agent-quota-bar', title: 'Agent Quota Bar', version: '1.0.0' },
        capabilities: {},
      });
      if (!init || init.error) {
        finish({ ok: false, error: 'codex-initialize-failed' });
        return;
      }
      notify('initialized', {});
      const answers = {};
      for (const method of methods) {
        const answer = await request(method, {});
        answers[method] = answer && answer.result ? answer.result : undefined;
        if (!answer || answer.error) break;
      }
      finish({ ok: true, answers });
    })();
  });
}

/** The plain shape every provider adapter returns. */
export function providerShell(id, name, source) {
  return {
    id,
    name,
    status: 'error',
    plan: '',
    note: '',
    source,
    windows: [],
    updatedAt: new Date().toISOString(),
  };
}

/** Read a JSON file, returning undefined when it is missing or malformed. */
export function readJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

/** Seconds until an ISO timestamp, or 0 when it is missing or in the past. */
export function secondsUntil(iso) {
  const stamp = Date.parse(String(iso ?? ''));
  if (!Number.isFinite(stamp)) return 0;
  return Math.max(0, Math.floor((stamp - Date.now()) / 1000));
}

/** A percentage clamped into 0..100. */
export function clampPercent(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(100, number));
}
