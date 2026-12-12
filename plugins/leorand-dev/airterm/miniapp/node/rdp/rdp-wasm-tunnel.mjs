// @ts-check
/**
 * RDP tunnel for the page-side wasm engine (IronRDP).
 *
 * The wasm client runs the whole RDP protocol stack inside the page, so this
 * gateway does only what a browser cannot: open a TCP socket, replay the
 * client's X.224 Connection Request, terminate TLS, and then stay out of the
 * way as a byte pipe. With the guacd engine the gateway still speaks Guacamole;
 * this module is the alternative transport for the same host type.
 *
 * Why TLS is terminated here rather than in the page: a browser cannot open a
 * raw TCP socket, and the RDP server requires TLS before RDP security starts.
 * The consequence is documented in docs/M16: this side accepts self-signed
 * certificates (every Windows/xrdp server ships one), and the certificate chain
 * is handed to the wasm client, which then runs CredSSP on top. Credentials are
 * therefore encrypted to the *server's* key even though the TLS session ends at
 * the gateway.
 */

import { connect as netConnect, isIP } from 'node:net';
import { connect as tlsConnect } from 'node:tls';

import {
  buildRDCleanPathError,
  buildRDCleanPathResponse,
  parseDestination,
  parseRDCleanPathRequest,
} from './rdp-cleanpath.mjs';

const HANDSHAKE_TIMEOUT_MS = 12000;

/**
 * Read one TPKT frame (X.224 lives inside TPKT: 0x03 0x00, big-endian length).
 * A short read is completed instead of assuming the confirm arrives whole: the
 * reference proxy read a single 'data' event, which works on loopback and
 * breaks on a loaded or fragmented link.
 *
 * @param {import('node:net').Socket} socket
 * @param {number} timeoutMs
 * @returns {Promise<{ frame: Buffer, rest: Buffer }>}
 */
function readTpkt(socket, timeoutMs) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer} */
    let buffer = Buffer.alloc(0);
    let settled = false;

    /** @param {Error} error */
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    /** @param {{ frame: Buffer, rest: Buffer }} value */
    const done = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const timer = setTimeout(() => fail(new Error('等待 RDP 服务端应答超时')), timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
    };
    /** @param {Buffer} chunk */
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length < 4) return;
      if (buffer[0] !== 0x03) {
        // Not TPKT: the peer is not an RDP server (an HTTP error page, a VNC
        // banner, ...). Failing here gives a far clearer message than a TLS
        // handshake error would.
        fail(new Error('目标端口没有按 RDP（TPKT）应答'));
        return;
      }
      const length = buffer.readUInt16BE(2);
      if (!length || length > 8192) {
        fail(new Error('RDP 应答长度异常（' + length + '）'));
        return;
      }
      if (buffer.length < length) return;
      done({ frame: Buffer.from(buffer.subarray(0, length)), rest: Buffer.from(buffer.subarray(length)) });
    };
    /** @param {Error} error */
    const onError = (error) => fail(error);
    const onClose = () => fail(new Error('RDP 服务端在握手过程中关闭了连接'));

    socket.on('data', onData);
    socket.on('error', onError);
    socket.on('close', onClose);
  });
}

/**
 * Extract the peer certificate chain as DER buffers. The client needs the chain
 * to validate the server's CredSSP public key, so a missing chain is fatal.
 *
 * @param {import('node:tls').TLSSocket} socket
 * @returns {Buffer[]}
 */
function extractCertChain(socket) {
  /** @type {Buffer[]} */
  const chain = [];
  const seen = new Set();
  let current = socket.getPeerCertificate(true);
  while (current && current.raw && current.raw.length) {
    const key = current.fingerprint256 || current.raw.toString('hex');
    if (seen.has(key)) break;
    seen.add(key);
    chain.push(Buffer.from(current.raw));
    const issuer = /** @type {any} */ (current).issuerCertificate;
    if (!issuer || issuer === current) break;
    current = issuer;
  }
  return chain;
}

/**
 * Open TCP + X.224 + TLS to the RDP server.
 *
 * @param {{ host: string, port: number, x224ConnectionRequest: Buffer, logger?: any, timeoutMs?: number }} input
 * @returns {Promise<{ socket: import('node:tls').TLSSocket, x224Response: Buffer, certChain: Buffer[], address: string }>}
 */
export function openRdpTransport({ host, port, x224ConnectionRequest, logger, timeoutMs = HANDSHAKE_TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    const socket = netConnect({ host, port });
    let settled = false;
    /** @param {Error} error */
    const fail = (error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(error);
    };

    socket.setTimeout(timeoutMs, () => fail(new Error('连接 RDP 服务端超时')));
    socket.once('error', (error) => fail(new Error('TCP 连接失败：' + error.message)));
    socket.once('connect', () => {
      socket.setTimeout(0);
      logger?.info?.('rdp-wasm.tcp.connected', host + ':' + port);
      socket.write(x224ConnectionRequest);
    });

    readTpkt(socket, timeoutMs)
      .then(({ frame, rest }) => {
        socket.setTimeout(0);
        // Any bytes the server sent past the confirm belong to the TLS record
        // layer; push them back so the TLS socket reads them first.
        if (rest.length) socket.unshift(rest);
        socket.pause();
        logger?.info?.('rdp-wasm.x224.confirm', String(frame.length) + 'B');

        // Node refuses a TLS ServerName that is an IP literal
        // (ERR_INVALID_ARG_VALUE). Every user who types an address rather than a
        // DNS name hits this, so SNI is set only for real host names.
        const servername = isIP(host) ? undefined : host;
        const tlsSocket = tlsConnect(
          {
            socket,
            servername,
            // RDP servers use self-signed certificates; the trust decision is
            // made by CredSSP inside the client, not by us.
            rejectUnauthorized: false,
            minVersion: 'TLSv1.2',
            // RDP's TLS profile is 1.2. Windows' auto-generated RDP certificate
            // carries keyUsage = keyEncipherment only, which is invalid for
            // TLS 1.3 and makes the handshake fail with
            // KEY_USAGE_BIT_INCORRECT (measured on this build of Node). Pinning
            // the ceiling keeps such servers reachable.
            maxVersion: 'TLSv1.2',
          },
          () => {
            if (settled) return;
            const certChain = extractCertChain(tlsSocket);
            if (!certChain.length) {
              settled = true;
              tlsSocket.destroy();
              reject(new Error('RDP 服务端没有提供证书，无法完成 CredSSP'));
              return;
            }
            settled = true;
            socket.resume();
            logger?.info?.('rdp-wasm.tls.ready', 'certs=' + certChain.length);
            resolve({ socket: tlsSocket, x224Response: frame, certChain, address: host + ':' + port });
          },
        );
        tlsSocket.once('error', (error) => fail(new Error('TLS 握手失败：' + error.message)));
        tlsSocket.resume();
      })
      .catch((error) => fail(error));
  });
}

/**
 * Run one wasm RDP session over an established WebSocket channel.
 *
 * @param {{
 *   channel: any,
 *   host: string,
 *   port: number,
 *   logger?: any,
 *   onReady?: (info: { width: number, height: number }) => void,
 *   onFail?: (error: { code: string, message: string }) => void,
 *   onClose?: () => void,
 *   timeoutMs?: number,
 * }} input
 */
export function relayRdpWasm({ channel, host, port, logger, onReady, onFail, onClose, timeoutMs = HANDSHAKE_TIMEOUT_MS }) {
  /** @type {import('node:tls').TLSSocket | null} */
  let remote = null;
  let closed = false;
  let started = false;
  const stats = { bytesToRemote: 0, bytesToPage: 0 };

  const finish = () => {
    if (closed) return;
    closed = true;
    try {
      remote?.destroy();
    } catch {
      // ignore
    }
    try {
      channel.close();
    } catch {
      // ignore
    }
    onClose?.();
  };

  // The first frame is the RDCleanPath request; everything after it is RDP
  // bytes for the TLS pipe.
  channel.onBinary(async (first) => {
    if (started) {
      if (remote && !remote.destroyed) {
        stats.bytesToRemote += first.length;
        remote.write(first);
      }
      return;
    }
    started = true;

    /** @param {string} message */
    const fail = (message) => {
      const described = { code: 'rdp_wasm_failed', message };
      try {
        channel.sendBinary(buildRDCleanPathError({ errorCode: 1, httpStatusCode: 502 }));
      } catch {
        // The page may already be gone; the registry error still tells the story.
      }
      onFail?.(described);
      finish();
    };

    try {
      const request = parseRDCleanPathRequest(first);
      const wanted = parseDestination(request.destination);
      // The destination is chosen by the page. It must be the host this session
      // was created for, otherwise a corrupted page could proxy to any address.
      if (wanted.host !== host || wanted.port !== port) {
        fail('会话目标（' + host + ':' + port + '）与请求目标（' + request.destination + '）不一致');
        return;
      }

      const transport = await openRdpTransport({
        host,
        port,
        x224ConnectionRequest: request.x224ConnectionRequest,
        logger,
        timeoutMs,
      });
      remote = transport.socket;

      channel.sendBinary(
        buildRDCleanPathResponse({
          serverAddr: transport.address,
          x224Response: transport.x224Response,
          certChain: transport.certChain,
        }),
      );

      remote.on('data', (chunk) => {
        if (closed) return;
        stats.bytesToPage += chunk.length;
        channel.sendBinary(chunk);
      });
      remote.on('close', () => finish());
      remote.on('error', (error) => {
        logger?.warn?.('rdp-wasm.tls.error', String(error?.message ?? error));
        finish();
      });
      remote.resume();

      logger?.info?.('rdp-wasm.ready', host + ':' + port);
      // The wasm client negotiates the actual desktop size during the RDP
      // handshake, so the requested size is only a hint for the page layout.
      onReady?.({ width: 0, height: 0 });
    } catch (error) {
      fail('内建引擎连接失败：' + String(/** @type {any} */ (error)?.message ?? error));
    }
  });

  channel.onClose(() => {
    if (closed) return;
    closed = true;
    try {
      remote?.destroy();
    } catch {
      // ignore
    }
    onClose?.();
  });

  return {
    close: finish,
    get stats() {
      return { ...stats };
    },
    /** The remote geometry is negotiated by the client; nothing to ask for. */
    resize: () => false,
  };
}
