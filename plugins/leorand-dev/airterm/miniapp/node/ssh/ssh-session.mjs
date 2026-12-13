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
 *
 * Host keys are verified by `verifyHostKey` (see node/trust/). Without that
 * callback ssh2 runs with "_hostVerifier === undefined" and accepts whatever key
 * the peer presents ("Host accepted by default (no verification)"), so the
 * option is mandatory for callers that care - the gateway always passes it.
 */

import ssh2pkg from '../vendor/ssh2.cjs';

const { Client } = ssh2pkg;

const CONNECT_TIMEOUT_MS = 20_000;
const KEEPALIVE_MS = 15_000;
/** Hard stop for a stuck socket, so dispose() always stays inside the 2 s budget. */
const HARD_STOP_MS = 1_200;
/**
 * Time the user gets to confirm a host key.
 *
 * The key exchange is paused while they read the fingerprint (ssh2 waits for the
 * verify callback), and ssh2's own readyTimeout covers the whole handshake, so
 * it is extended by exactly this budget when a verifier is installed.
 */
export const CONSENT_BUDGET_MS = 150_000;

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
 *   verifyHostKey?: (key: Buffer) => Promise<{ ok: boolean, code?: string, message?: string }>,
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
    verifyHostKey,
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
  /**
   * Verdict on the peer's host key, kept only long enough to replace ssh2's
   * generic "Host denied (verification failed)" with the real reason.
   * @type {{ code: string, message: string } | null}
   */
  let hostKeyVerdict = null;
  /** onError must fire once: a timeout and a socket error often arrive together. */
  let errorReported = false;
  /** @type {NodeJS.Timeout | null} */
  let phaseTimer = null;

  /** @param {{ code: string, message: string }} payload */
  function reportError(payload) {
    if (errorReported) return;
    errorReported = true;
    try {
      onError?.(payload);
    } catch {
      // A broken listener must not keep the socket alive.
    }
  }

  function clearPhase() {
    if (!phaseTimer) return;
    clearTimeout(phaseTimer);
    phaseTimer = null;
  }

  /**
   * Budget for one phase of the connection.
   *
   * ssh2's readyTimeout would otherwise be the only limit, and extending it for
   * the consent window would let a silent server hang for minutes. So each
   * phase gets its own deadline and reports why it expired.
   *
   * @param {number} ms
   * @param {{ code: string, message: string }} verdict
   */
  function armPhase(ms, verdict) {
    clearPhase();
    phaseTimer = setTimeout(() => {
      phaseTimer = null;
      hostKeyVerdict = verdict;
      reportError(verdict);
      try {
        conn.end();
      } catch {
        // ignore
      }
      try {
        conn.destroy?.();
      } catch {
        // ignore
      }
    }, ms);
    phaseTimer.unref?.();
  }

  /** End the channel and the connection, then report the close once. */
  function teardown(reason) {
    if (closed) return;
    closed = true;
    clearPhase();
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
    clearPhase();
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
    // A rejected or changed host key surfaces inside ssh2 as
    // "Host denied (verification failed)"; the verdict explains why.
    if (hostKeyVerdict) {
      reportError(hostKeyVerdict);
      return;
    }
    reportError({ code, message });
  });

  conn.on('close', () => teardown({ code: null, signal: 'closed', source: 'tcp' }));
  conn.on('end', () => teardown({ code: null, signal: 'eof', source: 'tcp' }));

  const connectOptions = {
    host,
    port,
    username,
    // The consent window is part of the handshake: kex is paused while the user
    // reads the fingerprint, so readyTimeout has to cover it as well.
    readyTimeout: CONNECT_TIMEOUT_MS + (verifyHostKey ? CONSENT_BUDGET_MS : 0),
    keepaliveInterval: KEEPALIVE_MS,
    keepaliveCountMax: 3,
  };
  if (privateKey) {
    connectOptions.privateKey = Buffer.from(privateKey, 'utf8');
    if (passphrase) connectOptions.passphrase = passphrase;
  } else {
    connectOptions.password = password;
  }

  if (verifyHostKey) {
    /**
     * ssh2 calls this during key exchange, before any authentication packet.
     * Returning undefined keeps the handshake paused until verify() is called,
     * which is what makes "ask the user, then continue or drop" possible.
     *
     * @param {Buffer} key raw host key blob (algorithm name + key material)
     * @param {(permitted: boolean) => void} verify
     */
    connectOptions.hostVerifier = (key, verify) => {
      // Reaching the host key means TCP and kex worked: the peer is an SSH
      // server, so the connect deadline no longer applies.
      clearPhase();
      let decided = false;
      /** @param {boolean} ok */
      const settle = (ok) => {
        if (decided) return;
        decided = true;
        clearPhase();
        if (ok) {
          armPhase(CONNECT_TIMEOUT_MS, {
            code: 'ssh_auth_timeout',
            message: '连接超时：主机密钥已通过校验，但认证阶段没有完成',
          });
        }
        verify(ok);
      };

      Promise.resolve()
        .then(() => verifyHostKey(key))
        .then((result) => {
          if (!result || result.ok !== true) {
            hostKeyVerdict = {
              code: result?.code || 'hostkey_rejected',
              message: result?.message || '主机密钥未通过校验，连接已中止',
            };
            settle(false);
            return;
          }
          settle(true);
        })
        .catch((error) => {
          hostKeyVerdict = {
            code: 'hostkey_error',
            message: '主机密钥校验出错，连接已中止：' + String(/** @type {any} */ (error)?.message ?? error),
          };
          settle(false);
        });

      // Async answer: ssh2 keeps the handshake open (verified in vendor/ssh2.cjs,
      // "if (ret === void 0) { ++this._step; return; }").
      return undefined;
    };
  }

  armPhase(CONNECT_TIMEOUT_MS, {
    code: 'ssh_handshake_timeout',
    message: '连接超时：目标在 20 秒内没有完成 SSH 握手',
  });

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
