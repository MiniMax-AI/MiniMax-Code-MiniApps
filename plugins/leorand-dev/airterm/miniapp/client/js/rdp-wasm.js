/**
 * RDP session view for the built-in engine: IronRDP compiled to wasm.
 *
 * Compared with the guacd view (rdp.js) this one owns the protocol stack in the
 * page, so the division of labour is different:
 *
 *   gateway : TCP + X.224 + TLS to the target (and the certificate decision),
 *             then a raw byte pipe
 *   here    : RDP security negotiation, graphics decode, input encoding
 *
 * No credential is passed in: CredSSP/NLA would need the password in this file,
 * and a password must not reach Client JavaScript. The session therefore lands
 * on the remote logon screen and the user types it there.
 *
 * Two consequences shape this file:
 *  - The wasm module is loaded once per page. Module and glue are vendored
 *    under client/vendor/ironrdp (see NOTICE.md there), so there is no build
 *    step and no network fetch beyond this origin.
 *  - Input is built from DOM events here (scancodes for keys, framebuffer
 *    pixels for the mouse) instead of Guacamole's keysym keyboard, so app.js
 *    must not route keys to this view.
 */

const GLUE_URL = '/vendor/ironrdp/rdp_client.js';

/** @type {Promise<any> | null} */
let wasmPromise = null;

/**
 * Load and instantiate the wasm module. Cached: initialisation is per page and
 * calling it twice throws.
 * @returns {Promise<any>}
 */
function loadWasm() {
  if (!wasmPromise) {
    wasmPromise = (async () => {
      const module = await import(GLUE_URL);
      // The default export instantiates the wasm binary sitting next to the glue.
      await module.default();
      try {
        module.setup('warn');
      } catch {
        // Log level is cosmetic; a failure here must not block RDP.
      }
      return module;
    })().catch((error) => {
      // Do not cache a rejected import: one transient failure would otherwise
      // poison every later attempt in this page.
      wasmPromise = null;
      throw error;
    });
  }
  return wasmPromise;
}

/**
 * PC/AT set-1 scancodes keyed by KeyboardEvent.code. The remote gets scancodes,
 * never characters: IME text and layout differences are then the remote
 * machine's business, which is what RDP expects.
 */
const SCANCODES = {
  Escape: 0x01, Digit1: 0x02, Digit2: 0x03, Digit3: 0x04, Digit4: 0x05,
  Digit5: 0x06, Digit6: 0x07, Digit7: 0x08, Digit8: 0x09, Digit9: 0x0a,
  Digit0: 0x0b, Minus: 0x0c, Equal: 0x0d, Backspace: 0x0e, Tab: 0x0f,
  KeyQ: 0x10, KeyW: 0x11, KeyE: 0x12, KeyR: 0x13, KeyT: 0x14, KeyY: 0x15,
  KeyU: 0x16, KeyI: 0x17, KeyO: 0x18, KeyP: 0x19, BracketLeft: 0x1a,
  BracketRight: 0x1b, Enter: 0x1c, ControlLeft: 0x1d, KeyA: 0x1e, KeyS: 0x1f,
  KeyD: 0x20, KeyF: 0x21, KeyG: 0x22, KeyH: 0x23, KeyJ: 0x24, KeyK: 0x25,
  KeyL: 0x26, Semicolon: 0x27, Quote: 0x28, Backquote: 0x29, ShiftLeft: 0x2a,
  Backslash: 0x2b, KeyZ: 0x2c, KeyX: 0x2d, KeyC: 0x2e, KeyV: 0x2f, KeyB: 0x30,
  KeyN: 0x31, KeyM: 0x32, Comma: 0x33, Period: 0x34, Slash: 0x35,
  ShiftRight: 0x36, NumpadMultiply: 0x37, AltLeft: 0x38, Space: 0x39,
  CapsLock: 0x3a, F1: 0x3b, F2: 0x3c, F3: 0x3d, F4: 0x3e, F5: 0x3f, F6: 0x40,
  F7: 0x41, F8: 0x42, F9: 0x43, F10: 0x44, NumLock: 0x45, ScrollLock: 0x46,
  Numpad7: 0x47, Numpad8: 0x48, Numpad9: 0x49, NumpadSubtract: 0x4a,
  Numpad4: 0x4b, Numpad5: 0x4c, Numpad6: 0x4d, NumpadAdd: 0x4e, Numpad1: 0x4f,
  Numpad2: 0x50, Numpad3: 0x51, Numpad0: 0x52, NumpadDecimal: 0x53, F11: 0x57,
  F12: 0x58,
  // Extended (0xE0-prefixed) keys carry the prefix in the high byte, which is
  // how IronRDP encodes a scancode.
  NumpadEnter: 0xe01c, ControlRight: 0xe01d, NumpadDivide: 0xe035,
  PrintScreen: 0xe037, AltRight: 0xe038, Home: 0xe047, ArrowUp: 0xe048,
  PageUp: 0xe049, ArrowLeft: 0xe04b, ArrowRight: 0xe04d, End: 0xe04f,
  ArrowDown: 0xe050, PageDown: 0xe051, Insert: 0xe052, Delete: 0xe053,
  MetaLeft: 0xe05b, MetaRight: 0xe05c, ContextMenu: 0xe05d, Pause: 0xe11d45,
};

export function createRdpWasmView({ screenEl, statusEl, metaEl, onStatus, onDropped, onSize }) {
  const root = document.createElement('div');
  root.className = 'rdp-wasm-session';
  const canvas = document.createElement('canvas');
  canvas.className = 'rdp-canvas';
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', '远程桌面画面（内建引擎）');
  root.append(canvas);
  screenEl.append(root);

  /** @type {any} */
  let session = null;
  /** @type {any} */
  let wasm = null;
  let disposed = false;
  /**
   * Deadline of the connect attempt in flight, and the settle function it
   * belongs to. Held (cleared) while the gateway asks the user about the server
   * certificate - the dialog must not race a 20 s timer.
   * @type {any}
   */
  let deadlineTimer = null;
  /** @type {(() => void) | null} */
  let deadlineBackstop = null;

  function armDeadline(ms = 20000) {
    if (deadlineTimer) clearTimeout(deadlineTimer);
    deadlineTimer = setTimeout(() => {
      deadlineTimer = null;
      deadlineBackstop?.();
    }, ms);
  }
  let closingOnPurpose = false;
  let connectedOnce = false;
  let lastSize = { width: 0, height: 0 };
  let scale = 1;
  let lastRequested = { width: 0, height: 0 };
  let keyCount = 0;
  let mouseCount = 0;
  let credssp = false;
  const detach = [];

  function setStatus(kind, text) {
    statusEl.dataset.kind = kind;
    statusEl.textContent = text;
    onStatus?.(kind, text);
  }

  function setMeta(text) {
    if (metaEl) metaEl.textContent = text;
  }

  function describe() {
    return lastSize.width && lastSize.height ? lastSize.width + '×' + lastSize.height : '';
  }

  function refreshSize() {
    if (!session) return;
    const size = session.desktopSize();
    if (!size || !size.width || !size.height) return;
    if (size.width === lastSize.width && size.height === lastSize.height) return;
    lastSize = { width: size.width, height: size.height };
    canvas.width = size.width;
    canvas.height = size.height;
    onSize?.({ width: size.width, height: size.height });
    // The canvas keeps remote framebuffer pixels; CSS scales it into the panel,
    // so pointer math and the framebuffer stay in one coordinate space.
    canvas.style.width = Math.round(size.width * scale) + 'px';
    canvas.style.height = Math.round(size.height * scale) + 'px';
    setStatus('ok', '已连接 · 内建引擎 · 远程桌面 ' + describe());
    setMeta('wasm · remote ' + describe() + (scale !== 1 ? ' · ' + Math.round(scale * 100) + '%' : ''));
  }

  /** Map a DOM point to remote framebuffer pixels. */
  function toRemote(event) {
    const box = canvas.getBoundingClientRect();
    if (!box.width || !box.height) return null;
    const x = Math.round(((event.clientX - box.left) / box.width) * canvas.width);
    const y = Math.round(((event.clientY - box.top) / box.height) * canvas.height);
    if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return null;
    return { x, y };
  }

  /** Send one device event in its own transaction. */
  function send(event) {
    if (!session || !wasm) return false;
    try {
      const tx = new wasm.InputTransaction();
      tx.addEvent(event);
      session.applyInputs(tx);
      return true;
    } catch {
      // A closed session throws on applyInputs; the drop handler reports it.
      return false;
    }
  }

  function bindInput() {
    const on = (target, type, handler, options) => {
      target.addEventListener(type, handler, options);
      detach.push(() => target.removeEventListener(type, handler, options));
    };

    on(canvas, 'mousedown', (event) => {
      event.preventDefault();
      // The shell focuses #screen on mousedown so the guacd view can receive
      // keys. For this engine the canvas must keep focus, otherwise every
      // keystroke aimed at the remote desktop lands on the wrapper instead and
      // the remote never sees it (measured: typing produced no picture change
      // until this stop).
      event.stopPropagation();
      canvas.focus();
      const point = toRemote(event);
      if (!point) return;
      send(wasm.DeviceEvent.mouseMove(point.x, point.y));
      if (send(wasm.DeviceEvent.mouseButtonPressed(event.button))) mouseCount += 1;
    });
    on(canvas, 'mouseup', (event) => {
      event.preventDefault();
      const point = toRemote(event);
      if (point) send(wasm.DeviceEvent.mouseMove(point.x, point.y));
      send(wasm.DeviceEvent.mouseButtonReleased(event.button));
    });
    on(canvas, 'mousemove', (event) => {
      const point = toRemote(event);
      if (point) send(wasm.DeviceEvent.mouseMove(point.x, point.y));
    });
    on(
      canvas,
      'wheel',
      (event) => {
        event.preventDefault();
        if (event.deltaY !== 0) send(wasm.DeviceEvent.wheelRotations(true, event.deltaY > 0 ? -1 : 1, 1));
        if (event.deltaX !== 0) send(wasm.DeviceEvent.wheelRotations(false, event.deltaX > 0 ? -1 : 1, 1));
      },
      { passive: false },
    );
    on(canvas, 'contextmenu', (event) => event.preventDefault());

    on(canvas, 'keydown', (event) => {
      const scancode = SCANCODES[event.code];
      if (scancode === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      if (send(wasm.DeviceEvent.keyPressed(scancode))) keyCount += 1;
    });
    on(canvas, 'keyup', (event) => {
      const scancode = SCANCODES[event.code];
      if (scancode === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      send(wasm.DeviceEvent.keyReleased(scancode));
    });
    // Losing focus mid-combo would otherwise leave a modifier stuck remotely.
    on(canvas, 'blur', () => {
      try {
        session?.releaseAllInputs();
      } catch {
        // ignore
      }
    });
  }

  /**
   * A failed RDCleanPath exchange carries no message field, so the reason is
   * read back from the gateway, which recorded it on the session. Without this
   * the page could only say "连接失败".
   */
  async function reasonFromGateway(sessionId, fallback) {
    if (!sessionId) return fallback;
    try {
      const response = await fetch('/api/sessions/' + encodeURIComponent(sessionId), { cache: 'no-store' });
      if (!response.ok) return fallback;
      const payload = await response.json();
      const message = payload?.session?.error?.message;
      return typeof message === 'string' && message ? message : fallback;
    } catch {
      return fallback;
    }
  }

  async function reportFailure(error, sessionId) {
    const raw = String(error?.message ?? error);
    const kind = typeof error?.kind === 'function' ? error.kind() : null;
    const backtrace = typeof error?.backtrace === 'function' ? error.backtrace() : '';
    const localised = await reasonFromGateway(sessionId, '');
    const text = localised || ('内建引擎连接失败：' + raw + (kind !== null ? '（kind ' + kind + '）' : ''));
    setStatus('error', text);
    if (backtrace) console.warn('[rdp-wasm] backtrace: ' + backtrace);
    return text;
  }

  return {
    /** Keys are handled here, so app.js must not route keyboard events here. */
    ownsInput: true,

    get element() {
      return root;
    },

    get isConnected() {
      return Boolean(session) && connectedOnce && !disposed;
    },

    get size() {
      return lastSize;
    },

    get keyCount() {
      return keyCount;
    },

    get mouseCount() {
      return mouseCount;
    },

    /** Counters for acceptance evidence: what this view actually sent. */
    get debug() {
      return { keys: keyCount, mouse: mouseCount, size: lastSize, focused: document.activeElement === canvas };
    },

    /**
     * @param {{ tunnelUrl: string, ticket: string, sessionId?: string, destination?: string, username?: string, width?: number, height?: number, credssp?: boolean }} options
     */
    /**
     * Hold or release the connect deadline while the gateway waits for the user
     * to accept the server certificate. Held, the 20 s clock would fire while the
     * dialog is still on screen.
     * @param {boolean} on
     */
    hold(on) {
      if (on) {
        if (deadlineTimer) clearTimeout(deadlineTimer);
        deadlineTimer = null;
        return;
      }
      if (!deadlineTimer && deadlineBackstop) armDeadline();
    },

    async connect(options) {
      disposed = false;
      connectedOnce = false;
      credssp = Boolean(options.credssp);
      const sessionId = options.sessionId ?? '';
      setStatus('info', '正在加载内建引擎…');

      try {
        wasm = await loadWasm();
      } catch (error) {
        const message = String(error?.message ?? error);
        setStatus('error', '内建引擎无法加载：' + message + '（若宿主禁止 wasm，可把该主机的引擎改成 guacd）');
        throw new Error('内建引擎无法加载：' + message);
      }

      const width = options.width || 1280;
      const height = options.height || 800;
      lastSize = { width, height };
      canvas.width = width;
      canvas.height = height;
      lastRequested = { width, height };

      const url =
        options.tunnelUrl + (options.tunnelUrl.includes('?') ? '&' : '?') + 'ticket=' + encodeURIComponent(options.ticket);

      setStatus('info', '正在连接…');
      const { SessionBuilder, DesktopSize, Extension } = wasm;
      const builder = new SessionBuilder();
      // destination is what the gateway checks against the host record, so it
      // must be exactly this session's host:port.
      builder.destination(options.destination ?? '');
      // Username only pre-fills the remote logon screen; it is inventory data,
      // not a secret. The password field stays empty by construction - there is
      // no code path left that could put one here.
      builder.username(options.username ?? '');
      builder.password('');
      builder.proxyAddress(url);
      builder.authToken('none');
      builder.desktopSize(new DesktopSize(width, height));
      builder.renderCanvas(canvas);
      // CredSSP stays off: it cannot be completed without a credential, and the
      // page has none. A host that requires NLA needs the guacd engine, where
      // the credential is used inside the Node process.
      builder.extension(new Extension('enable_credssp', credssp));
      builder.setCursorStyleCallbackContext(canvas);
      builder.setCursorStyleCallback((style) => {
        canvas.style.cursor = style || 'default';
      });

      return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (error) => {
          if (settled) return;
          settled = true;
          if (error) reject(error);
          else resolve({ width: lastSize.width, height: lastSize.height });
        };

        builder
          .connect()
          .then((created) => {
            session = created;
            connectedOnce = true;
            const size = session.desktopSize();
            if (size && size.width && size.height) {
              lastSize = { width: size.width, height: size.height };
              canvas.width = size.width;
              canvas.height = size.height;
            }
            bindInput();
            refreshSize();
            setStatus('ok', '已连接 · 内建引擎 · 远程桌面 ' + describe());
            setMeta('wasm · remote ' + describe());
            try {
              canvas.focus();
            } catch {
              // ignore
            }
            finish();

            session
              .run()
              .then(() => {
                if (disposed || closingOnPurpose) return;
                setStatus('warn', '内建引擎的连接已结束');
                onDropped?.();
              })
              .catch((error) => {
                if (disposed || closingOnPurpose) return;
                void reportFailure(error, sessionId).then(() => onDropped?.());
              });
          })
          .catch((error) => {
            void reportFailure(error, sessionId).then((text) => finish(new Error(text)));
          });

        // The gateway may still be asking the user to accept the server
        // certificate; hold() clears this while that dialog is open.
        deadlineBackstop = () => {
          if (!settled) finish(new Error('连接超时（20 秒）'));
        };
        armDeadline();
      });
    },

    /**
     * Re-open the tunnel for the same session id. The wasm session object is
     * one-shot, so a reconnect builds a fresh one; panel and tab stay put.
     */
    async reattach(options) {
      this.disconnect({ keepRoot: true });
      return this.connect(options);
    },

    fitToBox(availableWidth, availableHeight) {
      if (!canvas.width || !canvas.height || availableWidth <= 0 || availableHeight <= 0) return 1;
      scale = Math.min(1, availableWidth / canvas.width, availableHeight / canvas.height);
      canvas.style.width = Math.round(canvas.width * scale) + 'px';
      canvas.style.height = Math.round(canvas.height * scale) + 'px';
      setMeta('wasm · remote ' + describe() + (scale !== 1 ? ' · ' + Math.round(scale * 100) + '%' : ''));
      return scale;
    },

    /**
     * Ask the remote desktop to adopt a new size. Servers that do not support
     * dynamic resize ignore it; the canvas then keeps the negotiated size.
     */
    resize(width, height) {
      if (!session) return;
      const w = Math.max(320, Math.round(width));
      const h = Math.max(200, Math.round(height));
      if (w === lastRequested.width && h === lastRequested.height) return;
      lastRequested = { width: w, height: h };
      try {
        session.resize(w, h, 100, w, h);
      } catch {
        // Nothing to do: the picture simply stays as negotiated.
      }
    },

    /** Push text to the remote clipboard over the RDP clipboard channel. */
    sendClipboard(text) {
      if (!session || !text) return false;
      try {
        const data = new wasm.ClipboardData();
        data.addText('text/plain', String(text));
        session.onClipboardPaste(data);
        return true;
      } catch {
        return false;
      }
    },

    get clipboardSupported() {
      return Boolean(session);
    },

    /** Test hook: drop the transport the way a network failure would. */
    simulateDrop() {
      closingOnPurpose = false;
      try {
        session?.shutdown();
      } catch {
        // ignore
      }
    },

    /** Cancel a pending retry without reporting a drop. */
    drop() {
      closingOnPurpose = true;
      try {
        session?.shutdown();
      } catch {
        // ignore
      }
      closingOnPurpose = false;
    },

    disconnect(options = {}) {
      disposed = true;
      closingOnPurpose = true;
      for (const off of detach.splice(0)) {
        try {
          off();
        } catch {
          // ignore
        }
      }
      try {
        session?.shutdown();
      } catch {
        // ignore
      }
      session = null;
      connectedOnce = false;
      lastSize = { width: 0, height: 0 };
      if (!options.keepRoot) root.remove();
    },
  };
}
