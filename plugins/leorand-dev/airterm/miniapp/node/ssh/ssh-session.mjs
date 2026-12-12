// @ts-check
/**
 * One SSH session = one ssh2 connection + one interactive shell channel.
 *
 * The ssh2 package is CommonJS and ships as a bundle inside the payload
 * (miniapp/node/vendor/ssh2.cjs), so it is loaded with a default import - a
 * named import would throw "Named export 'Client' not found".
 *
 * The password never reaches this module as plain text from the client side:
 * the gateway decrypts it from the local vault and passes it in memory only.
 */

import ssh2pkg from '../vendor/ssh2.cjs';

const { Client } = ssh2pkg;

const CONNECT_TIMEOUT_MS = 20_000;
const KEEPALIVE_MS = 15_000;
/** Hard stop for a stuck socket, so dispose() always stays inside the 2 s budget. */
const HARD_STOP_MS = 1_200;

/**
 * @param {{
 *   host: string,
 *   port: number,
 *   username: string,
 *   password?: string,
 *   privateKey?: string,
 *   passphrase?: string,
 *   rows?: number,
 *   cols?: number,
 *   term?: string,
 *   logger?: { info?: Function, warn?: Function, error?: Function },
 *   onData?: (chunk: Buffer) => void,
 *   onError?: (error: { code: string, message: string }) => void,
 *   onReady?: (info: { rows: number, cols: number }) => void,
 *   onClose?: (reason: { code?: number | null, signal?: string }) => void,
 * }} options
 */
export function createSshConnection(options) {
  const {
    host,
    port,
    username,
    password = '',
    privateKey = '',
    passphrase = '',
    rows = 24,
    cols = 80,
    term = 'xterm-256color',
    logger,
    onData,
    onError,
    onReady,
    onClose,
  } = options;

  const conn = new Client();
  /** @type {any} */
  let stream = null;
  // "closed" = the socket was torn down; "notified" = the close callback ran.
  // They are separate on purpose: a remote EOF closes the channel first, and
  // the underlying TCP connection still has to be ended - otherwise the socket
  // would stay established until the whole gateway process dies.
  let closed = false;
  let notified = false;
  /** @type {NodeJS.Timeout | null} */
  let hardStop = null;

  /** End the channel and the connection, then report the close once. */
  function teardown(reason) {
    if (closed) return;
    closed = true;
    try {
      stream?.end();
    } catch {
      // ignore
    }
    try {
      conn.end();
    } catch {
      // ignore
    }
    // Safety net for a wedged socket, so dispose() stays inside the 2 s budget.
    hardStop = setTimeout(() => {
      hardStop = null;
      try {
        stream?.destroy?.();
      } catch {
        // ignore
      }
      try {
        conn.destroy?.();
      } catch {
        // ignore
      }
    }, HARD_STOP_MS);
    hardStop.unref?.();
    if (!notified) {
      notified = true;
      try {
        onClose?.(reason);
      } catch {
        // A broken listener must not keep the socket alive.
      }
    }
  }

  conn.on('ready', () => {
    conn.shell({ term, rows, cols }, (error, channel) => {
      if (error) {
        onError?.({ code: 'shell_failed', message: error.message || String(error) });
        try {
          conn.end();
        } catch {
          // ignore
        }
        return;
      }
      stream = channel;
      channel.on('data', (chunk) => {
        try {
          onData?.(chunk);
        } catch {
          // ignore
        }
      });
      // stderr of the remote command is merged into the terminal stream.
      channel.stderr?.on('data', (chunk) => {
        try {
          onData?.(chunk);
        } catch {
          // ignore
        }
      });
      // The remote shell exited (e.g. Ctrl-D): the channel is gone, and the
      // TCP connection has to go with it.
      // The remote shell ended on its own (exit / Ctrl-D / EOF). This is a
      // normal end of the session, not a network drop, so the origin of the
      // teardown has to survive to the caller.
      channel.on('close', (code, signal) => teardown({ code: code ?? null, signal: signal ?? null, source: 'remote-exit' }));
      onReady?.({ rows, cols });
    });
  });

  conn.on('error', (error) => {
    const code = /** @type {any} */ (error)?.code || 'ssh_error';
    const message = /** @type {any} */ (error)?.message || String(error);
    logger?.warn?.('ssh error ' + code);
    onError?.({ code, message });
  });

  conn.on('close', () => teardown({ code: null, signal: 'closed', source: 'tcp' }));
  conn.on('end', () => teardown({ code: null, signal: 'eof', source: 'tcp' }));

  const connectOptions = {
    host,
    port,
    username,
    readyTimeout: CONNECT_TIMEOUT_MS,
    keepaliveInterval: KEEPALIVE_MS,
    keepaliveCountMax: 3,
  };
  if (privateKey) {
    connectOptions.privateKey = Buffer.from(privateKey, 'utf8');
    if (passphrase) connectOptions.passphrase = passphrase;
  } else {
    connectOptions.password = password;
  }

  conn.connect(connectOptions);

  return {
    get isReady() {
      return !closed && Boolean(stream);
    },

    /** Send user input (or any bytes) to the remote shell. */
    write(data) {
      if (closed || !stream) return false;
      try {
        stream.write(typeof data === 'string' ? Buffer.from(data, 'utf8') : data);
        return true;
      } catch {
        return false;
      }
    },

    /** Propagate the terminal geometry to the remote PTY. */
    resize(newRows, newCols) {
      if (closed || !stream) return false;
      const r = Math.max(1, Math.min(500, Math.round(newRows)));
      const c = Math.max(1, Math.min(1000, Math.round(newCols)));
      try {
        stream.setWindow(r, c, 0, 0);
        return true;
      } catch {
        return false;
      }
    },

    /**
     * Tear down. stream.end() + conn.end() is what the M0 experiment measured
     * as clean; the hard stop is only a safety net for a wedged socket.
     */
    close() {
      teardown({ code: null, signal: 'closed', source: 'local' });
    },
  };
}

export { CONNECT_TIMEOUT_MS };
