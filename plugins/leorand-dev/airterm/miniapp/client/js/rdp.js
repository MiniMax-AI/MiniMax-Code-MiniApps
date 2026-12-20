/**
 * RDP session view: Guacamole client binding, input, sizing and teardown.
 *
 * Keyboard note (the bug fixed in M2): Guacamole.Client#sendKeyEvent sends the
 * "pressed" flag straight into the instruction. guacd parses that argument with
 * atoi(), so a JavaScript boolean is serialised as "true"/"false" and atoi()
 * yields 0 - every key arrives as a *release* and the remote never sees a
 * character. The flag must therefore be the number 1 or 0.
 */

import { Guacamole } from './guac.js';

const STATE_LABEL = {
  0: '空闲',
  1: '连接中',
  2: '等待中',
  3: '已连接',
  4: '断开中',
  5: '已断开',
};

export function createRdpView({ screenEl, statusEl, metaEl, onStatus, onClipboard, onResize, onDropped }) {
  let client = null;
  let tunnel = null;
  let display = null;
  let mouse = null;
  let disposed = false;
  let pendingResize = null;
  let lastSize = { width: 0, height: 0 };
  let keyCount = 0;
  const debug = { frames: 0, opcodes: {}, errors: [] };
  const lastRemote = { width: 0, height: 0 };
  const lastRequested = { width: 0, height: 0 };

  function setStatus(kind, text) {
    statusEl.dataset.kind = kind;
    statusEl.textContent = text;
    onStatus?.(kind, text);
  }

  function refreshSizeLabel() {
    if (!display) return;
    const width = display.getWidth();
    const height = display.getHeight();
    if (width > 0 && height > 0) {
      lastSize = { width, height };
      setStatus('ok', '已连接 · 远程桌面 ' + width + '×' + height);
      setMeta('remote ' + width + '×' + height);
      // The first size instruction arrives after connect(), so the panel fit has
      // to be re-applied whenever the remote geometry actually changes.
      if (width !== lastRemote.width || height !== lastRemote.height) {
        lastRemote.width = width;
        lastRemote.height = height;
        onResize?.();
      }
    }
  }

  function setMeta(text) {
    if (metaEl) metaEl.textContent = text;
  }

  return {
    get isConnected() {
      return Boolean(client) && display !== null && !disposed;
    },

    get debug() {
      return { ...debug, width: display ? display.getWidth() : -1, height: display ? display.getHeight() : -1 };
    },

    /** The Guacamole display container, kept alive across tab switches. */
    get displayElement() {
      return display ? display.getElement() : null;
    },

    get size() {
      return lastSize;
    },

    /**
     * @param {{ tunnelUrl: string, ticket: string, width: number, height: number }} options
     */
    async connect(options) {
      disposed = false;
      setStatus('info', '正在连接…');

      // The tunnel URL must use the IP:port form: a ws://localhost URL is refused
      // by the runtime's origin guard (close code 1006).
      tunnel = new Guacamole.WebSocketTunnel(options.tunnelUrl);
      client = new Guacamole.Client(tunnel);
      display = client.getDisplay();
      screenEl.replaceChildren(display.getElement());
      // The Display applies size instructions on its own frame flush, so the
      // authoritative "the remote desktop changed size" signal is this callback,
      // not a requestAnimationFrame scheduled from the instruction handler.
      display.onresize = () => refreshSizeLabel();

      let wasConnected = false;
      // A protocol-level rejection (bad credentials, wrong security type) will
      // fail the same way on every retry, so auto-reconnect skips it.
      let fatal = false;
      const connected = new Promise((resolve) => {
        let settled = false;
        client.onstatechange = (state) => {
          if (settled) {
            // After a successful connect, a transition to DISCONNECTED is a real
            // loss (network, guacd restart) - unless we closed it ourselves.
            if (state === Guacamole.Client.State.DISCONNECTED && wasConnected && !disposed && !fatal) {
              wasConnected = false;
              onDropped?.();
            }
            return;
          }
          if (state === Guacamole.Client.State.CONNECTED) {
            wasConnected = true;
            settled = true;
            resolve({ ok: true });
          } else if (state === Guacamole.Client.State.DISCONNECTED) {
            settled = true;
            resolve({ ok: false, reason: '连接已断开' });
            // Already connected once and then dropped: this is a real loss, not
            // a failed first attempt.
            if (wasConnected && !disposed) onDropped?.();
          }
        };
        setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve({ ok: false, reason: '连接超时（20 秒）' });
          }
        }, 20000);
      });

      client.onerror = (status) => {
        // Only a rejection before the first CONNECTED is permanent (bad
        // credentials, wrong security type). Once the desktop has been up, an
        // error means the link died, so leave fatal clear and let the state
        // change / tunnel close run auto-reconnect.
        if (!wasConnected) {
          fatal = true;
          setStatus('error', 'Guacamole 错误：' + (status?.message || status?.code || '未知'));
          return;
        }
        // guacamole-common-js reports an abnormally closed tunnel (status 512)
        // through client.onerror and never moves the client to DISCONNECTED, so
        // onstatechange alone misses the most common real-world loss. Treat it
        // as a drop exactly once.
        if (!disposed) {
          wasConnected = false;
          onDropped?.();
        }
      };
      tunnel.onerror = (status) => {
        // This assignment replaces the client's own tunnel error handler, which
        // would otherwise abort the client and move it to DISCONNECTED. With it
        // gone, an abnormally closed WebSocket (the normal shape of a real
        // network loss) reached the page as a status line only and auto-reconnect
        // never started, so the drop has to be reported from here.
        if (wasConnected && !disposed) {
          wasConnected = false;
          onDropped?.();
          return;
        }
        setStatus('error', '隧道错误：' + (status?.message || status?.code || '未知'));
      };

      // Remote clipboard arrives as a stream; keep the last text for the toolbar.
      client.onclipboard = (stream, mimetype) => {
        if (!/^text\//.test(String(mimetype ?? ''))) {
          stream.sendAck('只支持文本剪贴板', 0x0303);
          return;
        }
        const reader = new Guacamole.StringReader(stream);
        let text = '';
        reader.ontext = (chunk) => {
          text += chunk;
        };
        reader.onend = () => {
          onClipboard?.(text);
          setStatus('info', '已接收远程剪贴板（' + text.length + ' 字符）');
        };
      };

      // connect() passes a query string; WebSocketTunnel appends it after "?".
      const originalHandler = tunnel.oninstruction;
      tunnel.oninstruction = (opcode, args) => {
        debug.frames += 1;
        debug.opcodes[opcode] = (debug.opcodes[opcode] ?? 0) + 1;

        if (originalHandler) originalHandler(opcode, args);
      };
      client.connect('ticket=' + encodeURIComponent(options.ticket));
      const result = await connected;
      if (!result.ok) {
        setStatus('error', '连接失败：' + result.reason);
        throw new Error(result.reason);
      }

      // Mouse: Guacamole.Mouse works in element coordinates and we ask the client
      // to scale them into remote display units.
      mouse = new Guacamole.Mouse(display.getElement());
      mouse.onmousedown = (state) => client?.sendMouseState(state, true);
      mouse.onmouseup = (state) => client?.sendMouseState(state, true);
      mouse.onmousemove = (state) => client?.sendMouseState(state, true);
      // The wheel state already carries the up/down bits, plus the cursor position.
      mouse.onmousewheel = (state) => client?.sendMouseState(state, true);

      const width = options.width || 1024;
      const height = options.height || 768;
      client.sendSize(width, height);
      lastSize = { width, height };

      setStatus('ok', '已连接 ' + display.getWidth() + '×' + display.getHeight());
      setMeta('remote ' + display.getWidth() + '×' + display.getHeight());
      return { width: display.getWidth(), height: display.getHeight() };
    },

    /**
     * Test hook: tear the tunnel down while leaving "disposed" false, so the
     * state change looks like a network loss and triggers auto-reconnect.
     */
    simulateDrop() {
      try {
        client?.disconnect();
      } catch {
        // ignore
      }
      try {
        tunnel?.disconnect();
      } catch {
        // ignore
      }
    },

    /** Re-open the tunnel for an existing session (auto-reconnect path). */
    async reattach(options) {
      try {
        this.disconnect();
      } catch {
        // A dead client is fine to disconnect twice.
      }
      setStatus('info', '正在重连…');
      return this.connect(options);
    },

    /**
     * Re-mount the display element after a reconnect. Guacamole keeps rendering
     * into the canvas, but the re-inserted canvas can stay unpainted on screen
     * until it is re-attached and re-scaled, so both are forced here.
     */
    remount() {
      if (!display) return;
      const element = display.getElement();
      if (!element) return;
      // Detaching and re-attaching (with a forced reflow in between) is what
      // makes the browser composite the re-created canvas again; just replacing
      // the child leaves it painted black.
      element.remove();
      void element.offsetWidth;
      screenEl.append(element);
      try {
        element.style.transform = '';
      } catch {
        // ignore
      }
      requestAnimationFrame(() => {
        onResize?.();
        setTimeout(() => onResize?.(), 300);
      });
    },

    /** Send one key event. pressed must be numeric (1/0) - see the file header. */
    sendKey(pressed, keysym) {
      if (!client) return false;
      client.sendKeyEvent(pressed ? 1 : 0, keysym);
      keyCount += 1;
      return true;
    },

    get keyCount() {
      return keyCount;
    },

    /**
     * Scale the rendered desktop into the available box.
     * Guacamole tracks the scale, and sendMouseState(state, true) divides by it,
     * so pointer coordinates stay correct at any zoom.
     */
    fitToBox(availableWidth, availableHeight) {
      if (!display) return 1;
      const width = display.getWidth();
      const height = display.getHeight();
      if (!width || !height || availableWidth <= 0 || availableHeight <= 0) return 1;
      const scale = Math.min(1, availableWidth / width, availableHeight / height);
      display.scale(scale);
      return scale;
    },

    /** Ask the remote desktop to adopt the given size. */
    resize(width, height) {
      if (!client) return;
      const w = Math.max(320, Math.round(width));
      const h = Math.max(200, Math.round(height));
      if (w === lastRequested.width && h === lastRequested.height) return;
      lastRequested.width = w;
      lastRequested.height = h;
      if (pendingResize) clearTimeout(pendingResize);
      pendingResize = setTimeout(() => {
        pendingResize = null;
        client?.sendSize(w, h);
        lastSize = { width: w, height: h };
        setMeta('requested ' + w + '×' + h + ' · remote ' + display.getWidth() + '×' + display.getHeight());
      }, 250);
    },

    /** Push text to the remote clipboard (write path of the L1 clipboard tier). */
    sendClipboard(text) {
      if (!client || !text) return false;
      const stream = client.createClipboardStream('text/plain;charset=UTF-8');
      const writer = new Guacamole.StringWriter(stream);
      writer.sendText(text);
      writer.sendEnd();
      return true;
    },

    get clipboardSupported() {
      return Boolean(client);
    },

    /** Tear down in well under the 2 s budget. */
    disconnect() {
      disposed = true;
      if (pendingResize) {
        clearTimeout(pendingResize);
        pendingResize = null;
      }
      try {
        mouse = null;
        client?.disconnect();
      } catch {
        // Disconnecting twice is harmless.
      }
      try {
        tunnel?.disconnect();
      } catch {
        // ignore
      }
      screenEl.replaceChildren();
      client = null;
      tunnel = null;
      display = null;
      lastSize = { width: 0, height: 0 };
    },

    get stateLabel() {
      return STATE_LABEL[client?.getState?.() ?? 0] ?? '未知';
    },
  };
}
