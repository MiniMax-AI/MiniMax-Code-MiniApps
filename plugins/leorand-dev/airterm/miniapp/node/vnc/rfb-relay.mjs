// @ts-check
/**
 * VNC (RFB) relay: the gateway terminates the VNC security handshake so the
 * vault password never reaches the page.
 *
 *   page  <-- WebSocket (binary, already authenticated) -->  this module  <-- TCP -->  VNC server
 *
 * The page is shown a plain "SecurityType: None" handshake and then a raw RFB
 * stream. The real handshake (version -> security types -> DES challenge/response
 * -> SecurityResult -> **ClientInit** -> ServerInit) happens here.
 *
 * Two measured traps are encoded below and must not be "simplified" away:
 *   1. ClientInit (1 byte, shared=1) must be sent before ServerInit arrives;
 *      omitting it leaves x11vnc in rfbProcessClientInitMessage with no error at
 *      all, which looks like "authenticated but the picture never comes".
 *   2. The ClientInit the *page* sends is swallowed here, because the server
 *      already received ours. Forwarding it would be read as the first pixel
 *      data.
 */

import { connect as netConnect } from 'node:net';

// noVNC's core modules are browser ESM: importing one pulls in util/logging.js,
// which runs initLogging() at module scope and touches window.console/window.Error.
// A two-field shim is enough to reuse the library's DES implementation in Node.
/** @type {any} */ (globalThis).window = { console, Error };
const LegacyCrypto = (await import('../../client/vendor/novnc/core/crypto/crypto.js')).default;

const CLIENT_VERSION = 'RFB 003.008\n';

/** Security types this relay understands. */
const SEC_NONE = 1;
const SEC_VNC_AUTH = 2;

/**
 * A FIFO byte queue whose reads resolve as soon as enough bytes arrived.
 * Used for the page side, whose bytes arrive in WebSocket frames.
 */
export function createByteQueue() {
  let buffer = Buffer.alloc(0);
  /** @type {Array<{ need: number, resolve: (b: Buffer) => void }>} */
  const waiters = [];
  let closed = false;

  function settle() {
    while (waiters.length && buffer.length >= waiters[0].need) {
      const waiter = /** @type {any} */ (waiters.shift());
      const out = Buffer.from(buffer.subarray(0, waiter.need));
      buffer = buffer.subarray(waiter.need);
      waiter.resolve(out);
    }
    if (closed && waiters.length) {
      // Resolve with what is left so callers time out instead of hanging on a
      // promise that can never settle.
      while (waiters.length) /** @type {any} */ (waiters.shift()).resolve(Buffer.alloc(0));
    }
  }

  return {
    /** @param {Buffer} chunk */
    push(chunk) {
      buffer = Buffer.concat([buffer, chunk]);
      settle();
    },
    /** @param {number} n */
    need(n) {
      return new Promise((resolve) => {
        waiters.push({ need: n, resolve });
        settle();
      });
    },
    /** Take whatever is buffered and leave the queue empty. */
    drain() {
      const out = buffer;
      buffer = Buffer.alloc(0);
      return out;
    },
    markClosed() {
      closed = true;
      settle();
    },
  };
}

/**
 * Buffered reader over the TCP socket that can be switched into pass-through
 * mode once the handshake is finished (the same socket keeps flowing).
 * @param {import('node:net').Socket} socket
 */
function makeReader(socket) {
  let buffer = Buffer.alloc(0);
  /** @type {Array<{ need: number, resolve: (b: Buffer) => void, reject: (e: Error) => void }>} */
  const waiters = [];
  /** @type {((chunk: Buffer) => void) | null} */
  let passthrough = null;
  let closed = false;
  /** @type {Error | null} */
  let failure = null;

  function settle() {
    while (waiters.length && buffer.length >= waiters[0].need) {
      const waiter = /** @type {any} */ (waiters.shift());
      const out = Buffer.from(buffer.subarray(0, waiter.need));
      buffer = buffer.subarray(waiter.need);
      waiter.resolve(out);
    }
    if ((closed || failure) && waiters.length) {
      const error = failure ?? new Error('VNC 服务端在握手过程中关闭了连接');
      while (waiters.length) /** @type {any} */ (waiters.shift()).reject(error);
    }
  }

  socket.on('data', (chunk) => {
    if (passthrough) {
      passthrough(chunk);
      return;
    }
    buffer = Buffer.concat([buffer, chunk]);
    settle();
  });
  socket.on('error', (error) => {
    failure = error;
    settle();
  });
  socket.on('close', () => {
    closed = true;
    settle();
  });

  return {
    /** @param {number} n */
    need(n) {
      return new Promise((resolve, reject) => {
        waiters.push({ need: n, resolve, reject });
        settle();
      });
    },
    drain() {
      const out = buffer;
      buffer = Buffer.alloc(0);
      return out;
    },
    /** @param {(chunk: Buffer) => void} fn */
    setPassthrough(fn) {
      passthrough = fn;
    },
  };
}

/**
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @param {string} what
 * @returns {Promise<T>}
 */
function withTimeout(promise, ms, what) {
  return Promise.race([
    promise,
    new Promise((_resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('VNC 握手超时：等待 ' + what)), ms);
      timer.unref?.();
    }),
  ]);
}

/**
 * DES-ECB over the 16-byte challenge with the password as the key.
 *
 * RFB fixes the key at 8 bytes: the password is truncated, and a shorter one is
 * zero-padded. Doing that here (instead of passing the raw string through) keeps
 * behaviour identical to a real VNC client for passwords shorter or longer than
 * 8 characters.
 * @param {string} password
 * @param {number[]} challenge
 */
function genDES(password, challenge) {
  const bytes = Buffer.from(password, 'utf8').subarray(0, 8);
  const key = new Array(8).fill(0);
  for (let i = 0; i < bytes.length; i += 1) key[i] = bytes[i];
  const imported = LegacyCrypto.importKey('raw', key, { name: 'DES-ECB' }, false, ['encrypt']);
  return LegacyCrypto.encrypt({ name: 'DES-ECB' }, imported, challenge);
}

/**
 * Client side of the RFB handshake. Resolves with the server's ServerInit bytes
 * (forwarded verbatim to the page) and the reader positioned at the raw stream.
 * @param {import('node:net').Socket} socket
 * @param {{ password: string }} options
 */
async function handshakeAsClient(socket, { password }) {
  const reader = makeReader(socket);
  /** @type {any[]} */
  const steps = [];

  const banner = await withTimeout(reader.need(12), 8000, '协议版本');
  const serverVersion = banner.toString('latin1').trim();
  steps.push({ step: 'version', server: serverVersion });
  if (!/^RFB 003\.\d{3}$/.test(serverVersion)) {
    throw new Error('目标不是 VNC 服务（协议版本应答异常：' + JSON.stringify(serverVersion) + '）');
  }
  // 3.8 is what current servers speak; echoing 3.3 back is the standard
  // downgrade path for older ones.
  const clientVersion = serverVersion === 'RFB 003.003' ? 'RFB 003.003\n' : CLIENT_VERSION;
  socket.write(clientVersion);
  const is38 = clientVersion === CLIENT_VERSION;

  /** @type {number} */
  let chosen;
  if (is38) {
    const count = (await withTimeout(reader.need(1), 5000, '安全类型数量'))[0];
    if (count === 0) {
      const reasonLength = (await reader.need(4)).readUInt32BE(0);
      const reason = reasonLength ? (await reader.need(reasonLength)).toString('utf8') : '';
      throw new Error('VNC 服务端拒绝连接' + (reason ? '：' + reason : ''));
    }
    const offered = [...(await withTimeout(reader.need(count), 5000, '安全类型列表'))];
    steps.push({ step: 'securityTypes', offered });

    if (password && offered.includes(SEC_VNC_AUTH)) chosen = SEC_VNC_AUTH;
    else if (offered.includes(SEC_NONE)) chosen = SEC_NONE;
    else if (offered.includes(SEC_VNC_AUTH)) {
      // The server wants a password and none is configured for this host.
      throw new Error('该 VNC 服务端要求口令，但主机没有绑定凭据');
    } else {
      throw new Error('VNC 服务端提供的安全类型不受支持（' + offered.join(', ') + '）');
    }
    socket.write(Buffer.from([chosen]));
  } else {
    // 3.3: the server dictates the type in a 4-byte word.
    chosen = (await withTimeout(reader.need(4), 5000, '安全类型')).readUInt32BE(0);
  }
  return finishHandshake(socket, reader, steps, chosen, is38, password);
}

/**
 * @param {import('node:net').Socket} socket
 * @param {ReturnType<typeof makeReader>} reader
 * @param {any[]} steps
 * @param {number} chosen
 * @param {boolean} is38
 * @param {string} password
 */
async function finishHandshake(socket, reader, steps, chosen, is38, password) {
  if (chosen === SEC_VNC_AUTH) {
    if (!password) throw new Error('该 VNC 服务端要求口令，但主机没有绑定凭据');
    const challenge = await withTimeout(reader.need(16), 5000, '认证质询');
    socket.write(Buffer.from(genDES(password, [...challenge])));
    const result = await withTimeout(reader.need(4), 5000, '认证结果');
    const status = result.readUInt32BE(0);
    steps.push({ step: 'auth', scheme: 'VNC auth', status });
    if (status !== 0) {
      let reason = '';
      if (is38) {
        try {
          const length = (await withTimeout(reader.need(4), 1500, '失败原因长度')).readUInt32BE(0);
          if (length > 0 && length < 512) reason = (await reader.need(length)).toString('utf8');
        } catch {
          reason = '';
        }
      }
      throw new Error('VNC 认证失败：口令不正确' + (reason ? '（' + reason + '）' : ''));
    }
  } else if (is38) {
    const result = await withTimeout(reader.need(4), 5000, '认证结果');
    steps.push({ step: 'auth', scheme: 'None', status: result.readUInt32BE(0) });
  }

  // ★ ClientInit: without this byte the server never sends ServerInit.
  socket.write(Buffer.from([1])); // shared = 1
  steps.push({ step: 'clientInit', shared: 1 });

  const head = await withTimeout(reader.need(24), 5000, 'ServerInit');
  const nameLength = head.readUInt32BE(20);
  const name = nameLength ? await withTimeout(reader.need(nameLength), 5000, '桌面名') : Buffer.alloc(0);
  steps.push({
    step: 'serverInit',
    width: head.readUInt16BE(0),
    height: head.readUInt16BE(2),
    bpp: head[4],
    depth: head[5],
    name: name.toString('utf8'),
  });
  return { steps, serverInit: Buffer.concat([head, name]), reader, width: head.readUInt16BE(0), height: head.readUInt16BE(2), name: name.toString('utf8') };
}


/**
 * Present the page a "None" handshake and forward the real ServerInit.
 *
 * SecurityResult(0) is sent unconditionally because this relay always presents
 * version 3.8, where a successful None handshake carries one. The page's own
 * ClientInit is swallowed (the server already got ours), so nothing extra
 * reaches the pixel stream.
 * @param {{ sendBinary: (b: Buffer) => void }} channel
 * @param {ReturnType<typeof createByteQueue>} page
 * @param {Buffer} serverInit
 */
async function presentToPage(channel, page, serverInit) {
  channel.sendBinary(Buffer.from(CLIENT_VERSION, 'latin1'));
  const version = await withTimeout(page.need(12), 5000, '页面版本');
  if (version.length < 12) throw new Error('页面在握手过程中断开');
  channel.sendBinary(Buffer.from([1, SEC_NONE]));           // one type: None
  const choice = await withTimeout(page.need(1), 5000, '页面安全类型选择');
  if (!choice.length) throw new Error('页面在握手过程中断开');
  channel.sendBinary(Buffer.alloc(4));                      // SecurityResult = 0
  const clientInit = await withTimeout(page.need(1), 5000, '页面 ClientInit');
  if (!clientInit.length) throw new Error('页面在握手过程中断开');
  channel.sendBinary(serverInit);
}

/**
 * Tell the page why the connection failed, using RFB's own failure frame
 * ("0 security types" + 4-byte length + reason) so noVNC reports a real reason
 * instead of a generic disconnect.
 * @param {{ sendBinary: (b: Buffer) => void }} channel
 * @param {ReturnType<typeof createByteQueue>} page
 * @param {string} message
 */
async function failToPage(channel, page, message) {
  try {
    channel.sendBinary(Buffer.from(CLIENT_VERSION, 'latin1'));
    await withTimeout(page.need(12), 3000, '页面版本');
    const reason = Buffer.from(String(message), 'utf8').subarray(0, 480);
    const head = Buffer.alloc(5);
    head[0] = 0;
    head.writeUInt32BE(reason.length, 1);
    channel.sendBinary(Buffer.concat([head, reason]));
  } catch {
    // The page went away first: nothing left to explain.
  }
}

/**
 * Run one VNC relay session.
 *
 * @param {{
 *   host: string,
 *   port: number,
 *   password: string,
 *   channel: { sendBinary: (b: Buffer) => void, onBinary: (fn: (b: Buffer) => void) => void, close: () => void, readonly closed: boolean },
 *   logger?: any,
 *   onReady?: (info: { width: number, height: number, name: string }) => void,
 *   onFail?: (message: string) => void,
 *   onClose?: () => void,
 * }} options
 * @returns {Promise<{ close: () => void }>}
 */
export async function relayVnc(options) {
  const { host, port, password, channel, logger } = options;
  const page = createByteQueue();
  let pageClosed = false;
  channel.onBinary((chunk) => {
    if (pageClosed) return;
    page.push(chunk);
  });

  const socket = netConnect({ host, port });
  socket.setNoDelay(true);
  let finished = false;

  const closeAll = () => {
    if (finished) return;
    finished = true;
    pageClosed = true;
    page.markClosed();
    try {
      socket.destroy();
    } catch {
      // ignore
    }
    try {
      channel.close();
    } catch {
      // ignore
    }
    options.onClose?.();
  };

  const connected = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('连接 ' + host + ':' + port + ' 超时')), 8000);
    timer.unref?.();
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });

  try {
    await connected;
    const outcome = await handshakeAsClient(socket, { password });
    await presentToPage(channel, page, outcome.serverInit);
    // Anything the page queued while we were finishing (SetPixelFormat /
    // SetEncodings / first pointer event) goes up before the raw stream starts.
    const pending = page.drain();
    if (pending.length) socket.write(pending);

    outcome.reader.setPassthrough((chunk) => {
      if (finished) return;
      channel.sendBinary(chunk);
    });
    channel.onBinary((chunk) => {
      if (finished || socket.destroyed) return;
      socket.write(chunk);
    });

    socket.once('close', () => closeAll());
    socket.once('error', () => closeAll());

    try {
      logger?.info?.('airterm.vnc.ready', { width: outcome.width, height: outcome.height });
    } catch {
      // logging must never break a session
    }
    options.onReady?.({ width: outcome.width, height: outcome.height, name: outcome.name });
  } catch (error) {
    const message = String(/** @type {any} */ (error)?.message ?? error);
    try {
      logger?.warn?.('airterm.vnc.handshake_failed', { message });
    } catch {
      // ignore
    }
    options.onFail?.(message);
    await failToPage(channel, page, message);
    // Give the frame a moment to leave before tearing the socket down.
    setTimeout(() => closeAll(), 60).unref?.();
  }

  return { close: closeAll };
}

export { SEC_NONE, SEC_VNC_AUTH };
