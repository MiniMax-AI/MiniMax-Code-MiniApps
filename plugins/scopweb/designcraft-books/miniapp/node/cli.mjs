// Ejecutor de procesos hijos: el CLI de DesignCraft (script por stdin, respuesta JSON) y
// Ghostscript (unión de PDF). No acepta programas ni argumentos arbitrarios: el servicio de
// libros fija el ejecutable y los argumentos.

import { spawn } from 'node:child_process';

const DEFAULT_CLI_PATH = 'C:\\Program Files\\ArtCraft\\DesignCraft\\designcraft-cli.exe';
const MAX_STDOUT_BYTES = 4 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;

export class CliError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    Object.assign(this, details);
  }
}

/** @returns {string} ruta del CLI configurado */
export function resolveCliPath() {
  const override = process.env.DESIGNCRAFT_CLI;
  return override && override.trim() ? override.trim() : DEFAULT_CLI_PATH;
}

const DEFAULT_APP_PATH = 'C:\\Program Files\\ArtCraft\\DesignCraft\\designcraft.exe';

/** @returns {string} ruta de la aplicación de escritorio configurada */
export function resolveAppPath() {
  const override = process.env.DESIGNCRAFT_APP;
  return override && override.trim() ? override.trim() : DEFAULT_APP_PATH;
}

/**
 * Abre un documento en la aplicación de escritorio de DesignCraft y la deja abierta.
 * El proceso no se sigue ni se mata al cerrar el servicio: es una ventana del usuario.
 * @param {{ exe: string, args: string[] }} options
 * @returns {Promise<void>}
 */
export function launchApp({ exe, args }) {
  return new Promise((resolve, reject) => {
    const fail = (error) =>
      reject(
        new CliError(
          error?.code === 'ENOENT' ? 'not_found' : 'spawn_failed',
          'No se ha podido abrir la aplicación de DesignCraft.',
          { cause: error?.code },
        ),
      );
    let child;
    try {
      child = spawn(exe, args, { detached: true, stdio: 'ignore' });
    } catch (error) {
      fail(error);
      return;
    }
    child.once('error', fail);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

/**
 * @param {{ logger?: any, signal?: AbortSignal }} options
 */
export function createCliRunner({ logger, signal } = {}) {
  /** @type {Set<import('node:child_process').ChildProcess>} */
  const children = new Set();
  let disposed = false;

  /**
   * @param {{ exe: string, args: string[], input?: string | null, timeoutMs: number, maxOutputBytes?: number, notFound: string, onClose: (result: { code: number | null, stdout: string, stderr: string }) => any }} options
   * @returns {{ promise: Promise<any>, cancel: () => void }}
   */
  function spawnTracked({ exe, args, input = null, timeoutMs, maxOutputBytes = MAX_STDOUT_BYTES, notFound, onClose }) {
    /** @type {import('node:child_process').ChildProcess | null} */
    let child = null;
    let cancelled = false;

    const promise = new Promise((resolve, reject) => {
      if (disposed) {
        reject(new CliError('shutting_down', 'El servicio se está cerrando.'));
        return;
      }
      let stdout = '';
      let stderr = '';
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let settled = false;
      let timedOut = false;
      let overflow = false;

      try {
        child = spawn(exe, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (error) {
        reject(new CliError(error?.code === 'ENOENT' ? 'not_found' : 'spawn_failed', notFound, { cause: error?.code }));
        return;
      }
      children.add(child);

      const timer = setTimeout(() => {
        timedOut = true;
        kill(child);
      }, timeoutMs);
      const onAbort = () => {
        cancelled = true;
        kill(child);
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      const finish = (fn) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        children.delete(child);
        fn();
      };

      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        stdoutBytes += Buffer.byteLength(chunk);
        if (stdoutBytes > maxOutputBytes) {
          overflow = true;
          kill(child);
          return;
        }
        stdout += chunk;
      });
      child.stderr.on('data', (chunk) => {
        stderrBytes += Buffer.byteLength(chunk);
        if (stderrBytes <= MAX_STDERR_BYTES) stderr += chunk;
      });
      child.stdin.on('error', () => undefined);
      child.on('error', (error) => {
        finish(() =>
          reject(
            new CliError(
              error?.code === 'ENOENT' ? 'not_found' : 'spawn_failed',
              notFound,
              { cause: error?.code },
            ),
          ),
        );
      });
      child.on('close', (code) => {
        finish(() => {
          if (timedOut) {
            reject(new CliError('timeout', 'El proceso ha superado el tiempo máximo permitido.'));
            return;
          }
          if (cancelled) {
            reject(new CliError('cancelled', 'Operación cancelada.'));
            return;
          }
          if (overflow) {
            reject(new CliError('output_too_large', 'La salida del proceso supera el tamaño máximo.'));
            return;
          }
          try {
            resolve(onClose({ code, stdout, stderr }));
          } catch (error) {
            reject(error);
          }
        });
      });

      child.stdin.end(input === null ? undefined : input.endsWith('\n') ? input : `${input}\n`);
    });

    return {
      promise,
      cancel: () => {
        cancelled = true;
        if (child) kill(child);
      },
    };
  }

  /**
   * Ejecuta un script del CLI de DesignCraft: `comando {json}` por línea en stdin.
   * @param {string} script
   * @param {{ timeoutMs?: number }} [options]
   * @returns {{ promise: Promise<{ results: any[], completed: unknown }>, cancel: () => void }}
   */
  function start(script, { timeoutMs = 120_000 } = {}) {
    return spawnTracked({
      exe: resolveCliPath(),
      args: ['script', '-'],
      input: script,
      timeoutMs,
      notFound: 'No se encuentra el CLI de DesignCraft en la ruta configurada.',
      onClose: ({ code, stdout, stderr }) => {
        let parsed;
        try {
          parsed = JSON.parse(stdout);
        } catch {
          logger?.warn('miniapp.cli.unparsed', {
            exitCode: code ?? null,
            stderrBytes: Buffer.byteLength(stderr),
          });
          throw new CliError('cli_unparsed', 'El CLI no devolvió una respuesta válida.');
        }
        if (typeof parsed?.error === 'string' && parsed.error) {
          // Los pasos ya completados se conservan: el servicio puede aprovechar lo leído antes del fallo.
          throw new CliError('cli_failed', parsed.error, {
            failedCommand: parsed.failedCommand ?? null,
            failedIndex: Number.isInteger(parsed.failedIndex) ? parsed.failedIndex : null,
            results: Array.isArray(parsed?.results) ? parsed.results : [],
          });
        }
        if (code !== 0) throw new CliError('cli_failed', 'El CLI ha terminado con error.');
        return {
          results: Array.isArray(parsed?.results) ? parsed.results : [],
          completed: parsed?.completed,
        };
      },
    });
  }

  /**
   * Ejecuta otro programa con argumentos fijos (Ghostscript).
   * @param {string} exe
   * @param {string[]} args
   * @param {{ timeoutMs?: number, notFound: string }} options
   * @returns {{ promise: Promise<{ code: number | null, stdout: string, stderr: string }>, cancel: () => void }}
   */
  function runProcess(exe, args, { timeoutMs = 120_000, notFound }) {
    return spawnTracked({
      exe,
      args,
      input: null,
      timeoutMs,
      notFound,
      onClose: ({ code, stdout, stderr }) => ({ code, stdout, stderr }),
    });
  }

  function dispose() {
    disposed = true;
    for (const child of children) kill(child);
    children.clear();
  }

  return { start, runProcess, dispose };
}

/** @param {import('node:child_process').ChildProcess | null} child */
function kill(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill();
  } catch {
    // el proceso ya no existe
  }
}
