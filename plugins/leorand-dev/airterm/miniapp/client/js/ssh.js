/**
 * SSH session view: an xterm.js terminal bound to the Node gateway tunnel.
 *
 * Every session owns its own terminal instance and its own DOM subtree, so
 * several SSH sessions can live side by side: switching tabs only changes
 * which one is visible - the other terminals keep their buffer and their
 * connection.
 *
 * The tunnel is a WebSocket to the Mini App runtime. The URL must use the
 * IP:port form (location.host), because ws://localhost is refused by the
 * runtime's origin guard (close code 1006).
 *
 * reconnect: reattach() opens a fresh tunnel for the same session id and keeps
 * the existing terminal, so the scrollback survives an automatic reconnect.
 */

import { Terminal } from '../vendor/xterm.mjs';
import { FitAddon } from '../vendor/addon-fit.mjs';

const encoder = new TextEncoder();

function toBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function fromBase64(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function createSshView({ container, onStatus, onStats, onDropped, onEnded }) {
  const root = document.createElement('div');
  root.className = 'ssh-session';

  const statusEl = document.createElement('div');
  statusEl.className = 'ssh-status';
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');

  const termEl = document.createElement('div');
  termEl.className = 'ssh-term';

  const metaEl = document.createElement('div');
  metaEl.className = 'ssh-meta muted';

  root.append(statusEl, termEl, metaEl);
  container.append(root);

  const terminal = new Terminal({
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Courier New", monospace',
    fontSize: 13,
    lineHeight: 1.2,
    cursorBlink: true,
    scrollback: 5000,
    convertEol: false,
    allowProposedApi: true,
    theme: {
      background: '#0b0e14',
      foreground: '#e4e9f2',
      cursor: '#4c8dff',
      selectionBackground: '#1b2b47',
      black: '#0b0e14',
      red: '#f0687e',
      green: '#34d399',
      yellow: '#f5b544',
      blue: '#4c8dff',
      magenta: '#a78bfa',
      cyan: '#22d3ee',
      white: '#cbd5e1',
    },
  });
  const fitAddon = new FitAddon();
  terminal.loadAddon(fitAddon);
  terminal.open(termEl);

  /** @type {WebSocket | null} */
  let ws = null;
  let active = false;
  let disposed = false;
  // Set while we are the ones closing the socket, so a deliberate close is not
  // reported as a dropped connection.
  let closingOnPurpose = false;
  let statusText = '未连接';
  let resizeTimer = null;
  const stats = { bytesIn: 0, bytesOut: 0, frames: 0 };
  /**
   * The ready deadline of the tunnel that is opening right now. It is held while
   * the gateway waits for the user to confirm the host key: making someone read a
   * fingerprint against a 20 s clock would be a trap.
   * @type {(() => void) | null}
   */
  let releaseTimer = null;
  /** @type {((text: string) => void) | null} */
  let readyDeadlineExpired = null;

  /** @param {number} ms */
  function armReadyDeadline(ms) {
    releaseTimer?.();
    const timer = setTimeout(() => {
      releaseTimer = null;
      readyDeadlineExpired?.('连接超时（20 秒）');
    }, ms);
    releaseTimer = () => {
      clearTimeout(timer);
      releaseTimer = null;
    };
  }

  function setStatus(kind, text) {
    statusEl.dataset.kind = kind;
    statusText = text;
    statusEl.textContent = text;
    onStatus?.(kind, text);
  }

  function setMeta(text) {
    metaEl.textContent = text;
  }

  function send(payload) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(payload));
    return true;
  }

  /** Re-fit the terminal to its box and tell the remote PTY about it. */
  function fit() {
    if (!active || disposed) return false;
    const proposed = fitAddon.proposeDimensions();
    if (!proposed) return false;
    if (proposed.cols === terminal.cols && proposed.rows === terminal.rows) return false;
    terminal.resize(proposed.cols, proposed.rows);
    send({ t: 'resize', rows: terminal.rows, cols: terminal.cols });
    setMeta(terminal.rows + '×' + terminal.cols + ' · ' + stats.bytesIn + ' B in / ' + stats.bytesOut + ' B out');
    if (statusEl.dataset.kind === 'ok') setStatus('ok', '已连接 · ' + terminal.rows + '×' + terminal.cols);
    return true;
  }

  const observer = new ResizeObserver(() => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      fit();
    }, 120);
  });
  observer.observe(termEl);

  terminal.onData((data) => {
    if (disposed) return;
    const bytes = encoder.encode(data);
    stats.bytesOut += bytes.length;
    send({ t: 'in', d: toBase64(bytes) });
  });

  /**
   * Open one tunnel for this view. Resolves once the remote shell is ready;
   * rejects with the reason the gateway reported.
   * @param {{ tunnelUrl: string, ticket: string }} options
   */
  function attach(options) {
    const url =
      options.tunnelUrl + (options.tunnelUrl.includes('?') ? '&' : '?') + 'ticket=' + encodeURIComponent(options.ticket);
    const socket = new WebSocket(url);
    ws = socket;
    closingOnPurpose = false;

    /** @type {(value?: any) => void} */
    let settle = () => {};
    /** @type {(error: Error) => void} */
    let fail = () => {};
    const ready = new Promise((resolve, reject) => {
      settle = resolve;
      fail = reject;
    });
    let settled = false;
    // Set when the gateway reported a definitive failure: those must not be
    // retried by the auto-reconnect loop (a wrong password never fixes itself).
    let fatal = false;
    // The remote shell ended by itself: the session is over, not dropped.
    let endedByRemote = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      if (error) fail(error);
      else settle(true);
    };

    socket.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(typeof event.data === 'string' ? event.data : '');
      } catch {
        return;
      }
      if (message?.t === 'out') {
        const bytes = fromBase64(String(message.d ?? ''));
        stats.bytesIn += bytes.length;
        stats.frames += 1;
        terminal.write(bytes);
        if (stats.frames % 20 === 0) {
          setMeta(terminal.rows + '×' + terminal.cols + ' · ' + stats.bytesIn + ' B in / ' + stats.bytesOut + ' B out');
        }
      } else if (message?.t === 'ready') {
        setStatus('ok', '已连接 · ' + (message.rows ?? terminal.rows) + '×' + (message.cols ?? terminal.cols));
        setMeta(terminal.rows + '×' + terminal.cols);
        fit();
        terminal.focus();
        onStats?.(stats);
        finish();
      } else if (message?.t === 'err') {
        fatal = true;
        // Keep the Chinese explanation in the status line and the raw text in
        // the terminal, so the user can copy it for a bug report.
        setStatus('error', 'SSH 错误：' + (message.message ?? '未知错误'));
        if (message.raw && message.raw !== message.message) {
          terminal.write('\r\n\x1b[31m[SSH] ' + message.message + '\x1b[0m\r\n\x1b[90m[原始] ' + message.raw + '\x1b[0m\r\n');
        } else {
          terminal.write('\r\n\x1b[31m[SSH] ' + (message.message ?? '未知错误') + '\x1b[0m\r\n');
        }
        finish(new Error(message.message ?? 'SSH 错误'));
      } else if (message?.t === 'ended') {
        // Normal end: no reconnect, the app closes the tab for us.
        endedByRemote = true;
        setStatus('ok', '远端已关闭会话');
        onEnded?.(message);
      } else if (message?.t === 'eof') {
        setStatus('warn', '连接已断开');
      }
    });

    socket.addEventListener('close', () => {
      if (disposed) return;
      // A close we caused ourselves is not a drop.
      if (closingOnPurpose) return;
      // A definitive error already put the real reason in the status line; do
      // not replace it with a generic "disconnected".
      if (fatal) return;
      // The remote ended the session on purpose: never treat it as a drop.
      if (endedByRemote) return;
      setStatus('warn', '连接已断开');
      if (!settled) {
        finish(new Error('隧道连接已关闭'));
        return;
      }
      // The tunnel was up and then died: let the app decide to reconnect.
      // A definitive gateway error is not retried.
      if (!fatal) onDropped?.();
    });

    socket.addEventListener('error', () => {
      if (disposed || closingOnPurpose) return;
      if (!settled) finish(new Error('隧道连接失败'));
    });

    readyDeadlineExpired = (text) => {
      if (!settled) finish(new Error(text));
    };
    armReadyDeadline(20000);

    return ready;
  }

  return {
    get element() {
      return root;
    },

    get statusText() {
      return statusText;
    },

    get stats() {
      return { ...stats };
    },

    get isConnected() {
      return Boolean(ws) && ws.readyState === WebSocket.OPEN && !disposed;
    },

    /** First connection of a new session. */
    async connect(options) {
      disposed = false;
      setStatus('info', '正在连接…');
      try {
        await attach(options);
      } catch (error) {
        setStatus('error', '连接失败：' + error.message);
        throw error;
      }
      return { ok: true };
    },

    /** Re-open the tunnel for an existing session, keeping the scrollback. */
    async reattach(options) {
      if (disposed) throw new Error('会话已关闭');
      closingOnPurpose = true;
      try {
        ws?.close();
      } catch {
        // ignore
      }
      ws = null;
      closingOnPurpose = false;
      setStatus('info', '正在重连…');
      try {
        await attach(options);
      } catch (error) {
        setStatus('error', '重连失败：' + error.message);
        throw error;
      }
      return { ok: true };
    },

    /** Show or hide this session; only the visible one is re-fitted. */
    setActive(next) {
      active = Boolean(next);
      root.classList.toggle('active', active);
      if (!active) return;
      requestAnimationFrame(() => {
        fit();
        terminal.refresh(0, Math.max(0, terminal.rows - 1));
        terminal.focus();
      });
    },

    /** Re-fit after the panel itself changed size. */
    fit,

    /**
     * Hold or release the connection deadline while the gateway asks the user
     * about the host key. Releasing gives a fresh 20 s window, which is enough:
     * the answer is already on its way by then.
     * @param {boolean} on
     */
    hold(on) {
      if (on) {
        releaseTimer?.();
        return;
      }
      if (!releaseTimer && readyDeadlineExpired) armReadyDeadline(20000);
    },

    /** Read the whole scrollback (used by the acceptance tests and support). */
    dumpBuffer(maxLines = 300) {
      const buffer = terminal.buffer.active;
      const lines = [];
      const start = Math.max(0, buffer.length - maxLines);
      for (let i = start; i < buffer.length; i += 1) {
        const line = buffer.getLine(i);
        if (line) lines.push(line.translateToString(true));
      }
      return lines.join('\n');
    },

    /**
     * Test hook: kill the socket as if the network died, so the drop handler
     * runs exactly like a real loss (used by the reconnect acceptance test).
     */
    simulateDrop() {
      try {
        ws?.close();
      } catch {
        // ignore
      }
    },

    /** Close the tunnel without disposing (used when the session is cancelled). */
    drop() {
      closingOnPurpose = true;
      try {
        ws?.close();
      } catch {
        // ignore
      }
      ws = null;
      closingOnPurpose = false;
    },

    /** Tear down: the WebSocket closes and the terminal is disposed. */
    dispose() {
      if (disposed) return;
      disposed = true;
      closingOnPurpose = true;
      if (resizeTimer) {
        clearTimeout(resizeTimer);
        resizeTimer = null;
      }
      observer.disconnect();
      try {
        ws?.close();
      } catch {
        // ignore
      }
      try {
        terminal.dispose();
      } catch {
        // ignore
      }
      ws = null;
      root.remove();
    },
  };
}
