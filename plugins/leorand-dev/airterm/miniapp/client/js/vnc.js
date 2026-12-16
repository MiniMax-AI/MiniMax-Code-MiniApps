/**
 * VNC session view: noVNC's RFB client bound to the gateway tunnel.
 *
 * The gateway has already authenticated to the VNC server, so this view speaks
 * a plain "SecurityType: None" RFB stream. Two consequences that shape the code
 * here:
 *
 *  - No password ever exists on this side. `credentialsrequired` firing at all
 *    would mean the gateway did not eat the handshake, so it is treated as an
 *    error instead of being forwarded to a password prompt.
 *  - An RFB instance is one-shot: after a disconnect it can never be reused, so
 *    reconnecting always builds a fresh WebSocket + RFB pair (the tab, the
 *    label and the panel stay).
 *
 * The WebSocket is created here and passed as a channel object, which is what
 * noVNC expects (`new RFB(target, channel)`); the receive path is bound by
 * assigning `ws.onmessage`, so nothing in this file may redefine that property.
 * Traffic statistics, if ever needed, must use `addEventListener`.
 */

import RFB from '../vendor/novnc/core/rfb.js';

export function createVncView({ screenEl, statusEl, metaEl, onStatus, onClipboard, onDropped, onSize }) {
  const root = document.createElement('div');
  root.className = 'vnc-session';
  const surface = document.createElement('div');
  surface.className = 'vnc-surface';
  surface.tabIndex = 0;
  root.append(surface);
  screenEl.append(root);

  /** @type {any} */
  let rfb = null;
  /** @type {WebSocket | null} */
  let ws = null;
  let disposed = false;
  let closingOnPurpose = false;
  // A failure the page cannot recover from (bad password, unsupported server):
  // auto-reconnect must not spin on it.
  let fatal = false;
  let safeContext = false;
  let lastSize = { width: 0, height: 0 };
  let connectedOnce = false;
  let scaleToFit = true;
  const stats = { bytesIn: 0, bytesOut: 0, framesIn: 0 };

  function setStatus(kind, text) {
    statusEl.dataset.kind = kind;
    statusEl.textContent = text;
    onStatus?.(kind, text);
  }

  function setMeta(text) {
    if (metaEl) metaEl.textContent = text;
  }

  /**
   * Framebuffer size for the status line. The canvas noVNC creates is sized to
   * the framebuffer, so it is the public source; the private fields are only a
   * fallback for the moment before the first paint.
   */
  function describeSize() {
    const canvas = surface.querySelector('canvas');
    const width = (canvas && canvas.width) || Number(rfb?._fbWidth) || lastSize.width || 0;
    const height = (canvas && canvas.height) || Number(rfb?._fbHeight) || lastSize.height || 0;
    return width && height ? width + '×' + height : '';
  }

  /**
   * Tear the current client down. noVNC removes its own DOM subtree in
   * `disconnect()`, so the surface element stays empty and reusable.
   */
  function teardown() {
    try {
      rfb?.disconnect();
    } catch {
      // A dead client is fine to disconnect twice.
    }
    rfb = null;
    try {
      ws?.close();
    } catch {
      // ignore
    }
    ws = null;
    safeContext = false;
  }

  /**
   * @param {{ tunnelUrl: string, ticket: string }} options
   * @returns {Promise<{ width: number, height: number }>}
   */
  function attach(options) {
    const url =
      options.tunnelUrl + (options.tunnelUrl.includes('?') ? '&' : '?') + 'ticket=' + encodeURIComponent(options.ticket);

    const surfaceBox = surface.getBoundingClientRect();
    if (surfaceBox.width < 50 || surfaceBox.height < 50) {
      // The panel is hidden (another tab is active). noVNC measures itself on
      // connect, so this is only a hint for the first paint.
      setMeta('等待面板可见');
    }

    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    ws = socket;
    closingOnPurpose = false;
    fatal = false;
    safeContext = false;

    // Receive-path statistics use addEventListener, never ws.onmessage:
    // noVNC's Websock.attach() assigns that property, and shadowing it breaks
    // the receive path (measured in M14).
    socket.addEventListener('message', (event) => {
      stats.framesIn += 1;
      const data = event.data;
      stats.bytesIn += typeof data?.byteLength === 'number' ? data.byteLength : 0;
    });

    const ready = new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        if (error) reject(error);
        else resolve({ width: lastSize.width, height: lastSize.height });
      };

      // The RFB instance is created immediately: it attaches to the channel and
      // starts the handshake as soon as the socket opens.
      let client;
      try {
        client = new RFB(surface, socket, { shared: true, wsProtocols: [] });
      } catch (error) {
        finish(new Error(String(error?.message ?? error)));
        return;
      }
      rfb = client;
      client.scaleViewport = true;
      client.clipViewport = false;
      // x11vnc and friends do not implement SetDesktopSize, so the page never
      // asks the server to resize; it only scales the picture.
      client.resizeSession = false;
      client.qualityLevel = 6;
      client.compressionLevel = 2;

      client.addEventListener('connect', () => {
        connectedOnce = true;
        safeContext = true;
        const size = describeSize();
        if (size) {
          const [width, height] = size.split('×').map(Number);
          lastSize = { width, height };
          onSize?.({ width, height });
        }
        setStatus('ok', '已连接' + (size ? ' · VNC ' + size : ''));
        setMeta(safeContext ? 'VNC · ' + size : 'VNC');
        try {
          surface.focus();
        } catch {
          // ignore
        }
        finish();
      });

      client.addEventListener('desktopname', (event) => {
        setMeta('VNC · ' + (event.detail?.name ?? '') + ' · ' + describeSize());
      });

      // A gateway-side handshake failure arrives as an empty security-type list
      // plus a reason, so noVNC reports the real cause here.
      client.addEventListener('securityfailure', (event) => {
        fatal = true;
        const reason = event.detail?.reason || '安全协商失败';
        setStatus('error', String(reason));
        finish(new Error(String(reason)));
      });

      // The gateway never asks the page for credentials. If this fires, the
      // relay did not swallow the handshake - report it instead of prompting.
      client.addEventListener('credentialsrequired', () => {
        fatal = true;
        setStatus('error', '网关没有代为完成 VNC 认证（内部错误）');
        finish(new Error('网关没有代为完成 VNC 认证'));
      });

      client.addEventListener('clipboard', (event) => {
        const text = event.detail?.text ?? '';
        if (text) onClipboard?.(text);
      });

      client.addEventListener('disconnect', (event) => {
        if (disposed || closingOnPurpose) return;
        if (fatal) return;
        if (!connectedOnce) {
          finish(new Error(event.detail?.clean ? '连接已断开' : '连接失败'));
          return;
        }
        // The tunnel was up and then died: let the app decide to reconnect.
        setStatus('warn', 'VNC 连接已断开');
        onDropped?.();
      });

      setTimeout(() => {
        if (!settled && !fatal) finish(new Error('连接超时（20 秒）'));
      }, 20000);

      // A socket that never upgrades to a WebSocket (403/409 from the gateway)
      // leaves noVNC waiting for a handshake that cannot start.
      socket.addEventListener('close', (event) => {
        if (disposed || closingOnPurpose || fatal) return;
        if (!settled) {
          finish(new Error('隧道连接被拒绝（code ' + event.code + '）'));
          return;
        }
        if (!connectedOnce) return;
        onDropped?.();
      });
      socket.addEventListener('error', () => {
        if (disposed || closingOnPurpose || fatal) return;
        if (!settled) finish(new Error('隧道连接失败'));
      });
    });

    return ready;
  }

  return {
    get element() {
      return root;
    },

    get isConnected() {
      return Boolean(rfb) && connectedOnce && !disposed;
    },

    get size() {
      return lastSize;
    },

    get stats() {
      return { ...stats };
    },

    /** First connection of a new session. */
    async connect(options) {
      disposed = false;
      connectedOnce = false;
      setStatus('info', '正在连接…');
      try {
        return await attach(options);
      } catch (error) {
        setStatus('error', '连接失败：' + error.message);
        throw error;
      }
    },

    /**
     * Re-open the tunnel for the same session. noVNC cannot be reused, so the
     * instance is rebuilt; the panel, the tab and its label stay put.
     */
    async reattach(options) {
      if (disposed) throw new Error('会话已关闭');
      closingOnPurpose = true;
      teardown();
      closingOnPurpose = false;
      connectedOnce = false;
      setStatus('info', '正在重连…');
      try {
        return await attach(options);
      } catch (error) {
        setStatus('error', '重连失败：' + error.message);
        throw error;
      }
    },

    /** Show or hide this session's surface. */
    setActive(active) {
      root.hidden = !active;
      if (active) {
        requestAnimationFrame(() => {
          try {
            surface.focus();
          } catch {
            // ignore
          }
        });
      }
    },

    /** Scale the remote picture into the panel (the default). */
    fit() {
      scaleToFit = true;
      if (rfb) {
        rfb.scaleViewport = true;
        rfb.clipViewport = false;
      }
    },

    /** 1:1 pixels, with the panel scrolling/clipping instead of scaling. */
    originalSize() {
      scaleToFit = false;
      if (rfb) {
        rfb.scaleViewport = false;
        rfb.clipViewport = true;
      }
    },

    get scaleToFit() {
      return scaleToFit;
    },

    /** Push text to the remote clipboard (ClientCutText). */
    sendClipboard(text) {
      if (!rfb || !text) return false;
      try {
        rfb.clipboardPasteFrom(String(text));
        stats.bytesOut += String(text).length;
        return true;
      } catch {
        return false;
      }
    },

    sendCtrlAltDel() {
      if (!rfb) return false;
      try {
        rfb.sendCtrlAltDel();
        return true;
      } catch {
        return false;
      }
    },

    /** Test hook: drop the tunnel the way a network failure would. */
    simulateDrop() {
      closingOnPurpose = false;
      try {
        ws?.close();
      } catch {
        // ignore
      }
    },

    /** Cancel a pending retry: close the socket, keep the view alive. */
    drop() {
      closingOnPurpose = true;
      try {
        ws?.close();
      } catch {
        // ignore
      }
      closingOnPurpose = false;
    },

    /** Tear down for good. */
    disconnect() {
      disposed = true;
      closingOnPurpose = true;
      teardown();
      connectedOnce = false;
      lastSize = { width: 0, height: 0 };
      root.remove();
    },
  };
}
