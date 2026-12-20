// @ts-check
/**
 * RDCleanPath: the small ASN.1 DER protocol the IronRDP wasm client speaks to
 * its WebSocket proxy.
 *
 * The page-side RDP stack (wasm) opens a WebSocket to the gateway and sends one
 * DER-encoded request carrying:
 *   [0] version                - must be 3390 (3389 + 1)
 *   [2] destination            - "host:port" the client wants to reach
 *   [3] proxy_auth             - optional shared secret (unused here)
 *   [5] preconnection_blob     - optional RDP "pcookie"
 *   [6] x224_connection_pdu    - the client's raw X.224 Connection Request
 *
 * The gateway connects to the RDP server, forwards that X.224 request, reads the
 * confirm, terminates TLS, and answers with:
 *   [0] version, [6] x224 confirm, [7] server certificate chain, [9] server_addr
 *
 * From then on the connection is a raw byte pipe: the wasm client runs the RDP
 * security layer (CredSSP/TLS inner negotiation) over it, so the gateway never
 * sees credentials - it only relays bytes.
 *
 * Deliberately dependency-free and side-effect-free, so the codec can be tested
 * without a socket (see experiments/m16/).
 */

export const RDCLEANPATH_VERSION = 3390;

const TAG_SEQUENCE = 0x30;
const TAG_INTEGER = 0x02;
const TAG_OCTET_STRING = 0x04;
const TAG_UTF8_STRING = 0x0c;
/** Context-specific EXPLICIT tag [n] is 0xa0 + n. */
const tagContext = (n) => 0xa0 + n;

/** Field numbers in the RDCleanPath PDUs (context tag numbers). */
const FIELD = {
  version: 0,
  error: 1,
  destination: 2,
  proxyAuth: 3,
  preconnectionBlob: 5,
  x224ConnectionPdu: 6,
  serverCertChain: 7,
  serverAddr: 9,
};

// ------------------------------------------------------------------ encoding

/** @param {number} length */
function encodeLength(length) {
  if (length < 0x80) return Buffer.from([length]);
  /** @type {number[]} */
  const bytes = [];
  let temp = length;
  while (temp > 0) {
    bytes.unshift(temp & 0xff);
    temp = Math.floor(temp / 256);
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

/** @param {number} tag @param {Buffer} content */
function wrap(tag, content) {
  return Buffer.concat([Buffer.from([tag]), encodeLength(content.length), content]);
}

/** @param {number} value */
function encodeInteger(value) {
  /** @type {number[]} */
  const bytes = [];
  let temp = value;
  while (temp > 0) {
    bytes.unshift(temp & 0xff);
    temp = Math.floor(temp / 256);
  }
  if (!bytes.length) bytes.push(0);
  // Keep the value unsigned: a leading 0x80+ byte would read as negative.
  if (bytes[0] & 0x80) bytes.unshift(0);
  return wrap(TAG_INTEGER, Buffer.from(bytes));
}

/** @param {string} text */
function encodeUtf8(text) {
  return wrap(TAG_UTF8_STRING, Buffer.from(text, 'utf8'));
}

/** @param {Buffer} bytes */
function encodeOctetString(bytes) {
  return wrap(TAG_OCTET_STRING, bytes);
}

/** @param {number} field @param {Buffer} content */
function wrapField(field, content) {
  return wrap(tagContext(field), content);
}

// ------------------------------------------------------------------ decoding

/**
 * @param {Buffer} buffer
 * @param {number} offset
 */
function decodeLength(buffer, offset) {
  const first = buffer[offset] ?? 0;
  if (first < 0x80) return { length: first, bytesRead: 1 };
  const count = first & 0x7f;
  // Indefinite length and >4 byte lengths are not used by RDCleanPath.
  if (count === 0 || count > 4) throw new Error('RDCleanPath: invalid DER length');
  let length = 0;
  for (let i = 0; i < count; i += 1) {
    if (offset + 1 + i >= buffer.length) throw new Error('RDCleanPath: truncated DER length');
    length = length * 256 + buffer[offset + 1 + i];
  }
  return { length, bytesRead: 1 + count };
}

/**
 * @param {Buffer} buffer
 * @param {number} offset
 */
function decodeTlv(buffer, offset) {
  if (offset + 2 > buffer.length) throw new Error('RDCleanPath: truncated TLV');
  const tag = buffer[offset];
  const { length, bytesRead } = decodeLength(buffer, offset + 1);
  const start = offset + 1 + bytesRead;
  const end = start + length;
  if (end > buffer.length) throw new Error('RDCleanPath: TLV value runs past the buffer');
  return { tag, value: buffer.subarray(start, end), end };
}

/** @param {Buffer} buffer */
function decodeChildren(buffer) {
  /** @type {Array<{ tag: number, value: Buffer, end: number }>} */
  const children = [];
  let offset = 0;
  while (offset < buffer.length) {
    const tlv = decodeTlv(buffer, offset);
    children.push(tlv);
    offset = tlv.end;
  }
  return children;
}

/** @param {Buffer} buffer */
function decodeInteger(buffer) {
  let value = 0;
  for (const byte of buffer) value = value * 256 + byte;
  return value;
}

// -------------------------------------------------------------- public API

/**
 * Parse an RDCleanPath request PDU.
 * @param {Buffer} input
 * @returns {{ version: number, destination: string, proxyAuth: string, x224ConnectionRequest: Buffer, preconnectionBlob: string }}
 */
export function parseRDCleanPathRequest(input) {
  const outer = decodeTlv(input, 0);
  if (outer.tag !== TAG_SEQUENCE) {
    throw new Error('RDCleanPath: expected a SEQUENCE, got 0x' + outer.tag.toString(16));
  }

  let version = null;
  let destination = '';
  let proxyAuth = '';
  let preconnectionBlob = '';
  /** @type {Buffer | null} */
  let x224ConnectionRequest = null;

  for (const child of decodeChildren(outer.value)) {
    const field = child.tag & 0x1f;
    const inner = decodeTlv(child.value, 0);
    if (field === FIELD.version) version = decodeInteger(inner.value);
    else if (field === FIELD.destination) destination = inner.value.toString('utf8');
    else if (field === FIELD.proxyAuth) proxyAuth = inner.value.toString('utf8');
    else if (field === FIELD.preconnectionBlob) preconnectionBlob = inner.value.toString('utf8');
    else if (field === FIELD.x224ConnectionPdu) x224ConnectionRequest = Buffer.from(inner.value);
    // Unknown fields are skipped: the protocol is versioned, not closed.
  }

  if (version !== RDCLEANPATH_VERSION) {
    throw new Error('RDCleanPath: unsupported version ' + version + ' (expected ' + RDCLEANPATH_VERSION + ')');
  }
  if (!destination) throw new Error('RDCleanPath: request has no destination');
  if (!x224ConnectionRequest || !x224ConnectionRequest.length) {
    throw new Error('RDCleanPath: request has no x224_connection_pdu');
  }

  return { version, destination, proxyAuth, x224ConnectionRequest, preconnectionBlob };
}

/**
 * Build the success response: version, the server's X.224 confirm, its
 * certificate chain (which the client needs for CredSSP) and the address we
 * actually reached.
 *
 * @param {{ serverAddr: string, x224Response: Buffer, certChain: Buffer[] }} input
 * @returns {Buffer}
 */
export function buildRDCleanPathResponse({ serverAddr, x224Response, certChain }) {
  const chain = wrap(TAG_SEQUENCE, Buffer.concat((certChain ?? []).map(encodeOctetString)));
  return wrap(
    TAG_SEQUENCE,
    Buffer.concat([
      wrapField(FIELD.version, encodeInteger(RDCLEANPATH_VERSION)),
      wrapField(FIELD.x224ConnectionPdu, encodeOctetString(x224Response)),
      wrapField(FIELD.serverCertChain, chain),
      wrapField(FIELD.serverAddr, encodeUtf8(serverAddr)),
    ]),
  );
}

/**
 * Build the failure response. errorCode 1 = general (connection/TLS), 2 =
 * negotiation; the client turns this into an IronError the page can read.
 *
 * @param {{ errorCode?: number, httpStatusCode?: number }} [input]
 * @returns {Buffer}
 */
export function buildRDCleanPathError(input = {}) {
  const errorCode = Number(input.errorCode) || 1;
  /** @type {Buffer[]} */
  const errorFields = [wrapField(0, encodeInteger(errorCode))];
  if (input.httpStatusCode) errorFields.push(wrapField(1, encodeInteger(input.httpStatusCode)));
  return wrap(
    TAG_SEQUENCE,
    Buffer.concat([
      wrapField(FIELD.version, encodeInteger(RDCLEANPATH_VERSION)),
      wrapField(FIELD.error, wrap(TAG_SEQUENCE, Buffer.concat(errorFields))),
    ]),
  );
}

/**
 * Split "host:port", "[v6]:port" or a bare host (default port 3389).
 * @param {string} destination
 * @returns {{ host: string, port: number }}
 */
export function parseDestination(destination) {
  const text = String(destination ?? '').trim();
  if (text.startsWith('[')) {
    const close = text.indexOf(']');
    if (close < 0) throw new Error('RDCleanPath: malformed IPv6 destination ' + text);
    const host = text.slice(1, close);
    const rest = text.slice(close + 1);
    const port = rest.startsWith(':') ? Number(rest.slice(1)) : 3389;
    return { host, port: Number.isInteger(port) && port > 0 ? port : 3389 };
  }
  const lastColon = text.lastIndexOf(':');
  if (lastColon < 0) return { host: text, port: 3389 };
  const host = text.slice(0, lastColon);
  const port = Number(text.slice(lastColon + 1));
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return { host: text, port: 3389 };
  return { host, port };
}
