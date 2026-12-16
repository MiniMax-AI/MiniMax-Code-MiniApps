// @ts-check
/**
 * Guacamole protocol boundary + guacd connection.
 *
 * The handshake is negotiated from what the server advertises instead of being
 * hardcoded to one guacd release:
 *   select(<protocol>) -> args(<ordered parameter names>) -> size(w,h) -> connect(<version> + one value per advertised name)
 *
 * Sending "connect" before "size" makes guacd 1.6.0 divide by a zero optimal
 * resolution (SIGFPE in the RDP plugin), so size always goes first.
 */

import { connect as tcpConnect } from 'node:net';
import { StringDecoder } from 'node:string_decoder';

/**
 * Encode one Guacamole instruction.
 * @param {string} name
 * @param {Array<string|number>} args
 */
export function encodeInstruction(name, args = []) {
  const encodeElement = (value) => {
    const text = String(value);
    return codePointLength(text) + '.' + text;
  };
  let out = encodeElement(name);
  for (const arg of args) out += ',' + encodeElement(arg);
  return out + ';';
}

/** @param {string} text */
function codePointLength(text) {
  let length = 0;
  for (const _ of text) length += 1;
  return length;
}

/**
 * Streaming instruction parser.
 * Lengths in the Guacamole protocol count Unicode code points, and network
 * chunks can split a multi-byte character, so the decoder is kept in streaming
 * mode and the buffer is only consumed when a full element has arrived.
 */
export function createInstructionStream() {
  const decoder = new StringDecoder('utf8');
  let buffer = '';

  return {
    /**
     * @param {Buffer|string} chunk
     * @returns {Array<{ name: string, args: string[] }>}
     */
    push(chunk) {
      buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
      /** @type {Array<{ name: string, args: string[] }>} */
      const out = [];
      for (;;) {
        const parsed = takeOne(buffer);
        if (!parsed) break;
        buffer = buffer.slice(parsed.consumed);
        out.push({ name: parsed.name, args: parsed.args });
      }
      return out;
    },
    reset() {
      buffer = '';
    },
  };
}

/**
 * Read one instruction from the head of the buffer.
 * @param {string} buffer
 * @returns {{ name: string, args: string[], consumed: number } | null}
 */
function takeOne(buffer) {
  /** @type {string[]} */
  const elements = [];
  let index = 0;

  for (;;) {
    const dot = buffer.indexOf('.', index);
    if (dot < 0) return null;
    const lengthText = buffer.slice(index, dot);
    if (!/^[0-9]+$/.test(lengthText)) {
      // Not a length prefix: drop one character and retry from a clean position.
      return null;
    }
    const length = Number(lengthText);
    const start = dot + 1;

    // Advance by code points so surrogate pairs count as one character.
    let cursor = start;
    let consumed = 0;
    while (consumed < length) {
      if (cursor >= buffer.length) return null;
      const code = buffer.codePointAt(cursor) ?? 0;
      cursor += code > 0xffff ? 2 : 1;
      consumed += 1;
    }
    if (cursor > buffer.length) return null;

    elements.push(buffer.slice(start, cursor));

    const terminator = buffer[cursor];
    if (terminator === undefined) return null;
    if (terminator === ';') {
      const name = elements.shift() ?? '';
      return { name, args: elements, consumed: cursor + 1 };
    }
    if (terminator !== ',') return null;
    index = cursor + 1;
  }
}

/**
 * A single guacd connection (one RDP session).
 */
export function createGuacdConnection(options) {
  const {
    host,
    port,
    protocol = 'rdp',
    parameters = {},
    initialSize = { width: 1024, height: 768 },
    onInstruction,
    onError,
    onClose,
    logger = console,
  } = options;

  const stream = createInstructionStream();
  const startedAt = Date.now();
  /** @type {import('node:net').Socket | null} */
  let socket = null;
  let closed = false;
  let ready = false;
  let advertised = /** @type {string[]} */ ([]);

  const stats = {
    connectedAt: null,
    argsAt: null,
    readyAt: null,
    advertisedCount: 0,
    sentInstructions: 0,
    receivedInstructions: 0,
    sentKeyEvents: 0,
    receivedByOpcode: /** @type {Record<string, number>} */ ({}),
    version: null,
  };

  function write(name, args) {
    if (!socket || socket.destroyed) return;
    socket.write(encodeInstruction(name, args));
    stats.sentInstructions += 1;
  }

  return {
    get isReady() {
      return ready;
    },
    get stats() {
      return { ...stats, receivedByOpcode: { ...stats.receivedByOpcode } };
    },

    start() {
      socket = tcpConnect({ host, port });
      socket.setNoDelay(true);
      socket.setKeepAlive(true, 15000);

      socket.on('connect', () => {
        stats.connectedAt = Date.now() - startedAt;
        // The protocol token is the plugin file suffix (libguac-client-<token>.so),
        // so it must stay lowercase.
        write('select', [protocol]);
      });

      socket.on('data', (chunk) => {
        for (const instruction of stream.push(chunk)) {
          stats.receivedInstructions += 1;
          stats.receivedByOpcode[instruction.name] = (stats.receivedByOpcode[instruction.name] ?? 0) + 1;

          if (instruction.name === 'args' && !ready && !stats.argsAt) {
            handleArgs(instruction.args);
            continue;
          }
          if (instruction.name === 'ready') {
            ready = true;
            stats.readyAt = Date.now() - startedAt;
          }
          if (instruction.name === 'error') {
            // Guacamole's error instruction is "error,<message>,<code>" (the
            // message first, numeric status second); verified against guacd
            // 1.5.5 and the guacamole-common client parser.
            onError?.({
              code: instruction.args[1] ?? '',
              message: instruction.args[0] ?? 'guacd error',
              fatal: true,
            });
          }
          onInstruction?.(instruction.name, instruction.args);
        }
      });

      socket.on('error', (error) => {
        onError?.({ code: 'tcp', message: error.message, fatal: true });
      });

      socket.on('close', () => {
        if (closed) return;
        closed = true;
        onClose?.();
      });
      return this;
    },

    /** Send raw instruction text coming from the browser. */
    send(text) {
      if (!socket || socket.destroyed) return false;
      if (text.startsWith('3.key,')) stats.sentKeyEvents += 1;
      socket.write(text);
      stats.sentInstructions += 1;
      return true;
    },

    /** Ask guacd to resize the remote desktop. */
    resize(width, height) {
      write('size', [width, height]);
    },

    close() {
      closed = true;
      if (socket && !socket.destroyed) {
        socket.end();
        // A half-open socket would keep the process alive; make sure it goes away.
        setTimeout(() => socket?.destroy(), 500).unref?.();
      }
      return true;
    },
  };

  /** @param {string[]} names */
  function handleArgs(names) {
    advertised = names;
    stats.advertisedCount = names.length;
    stats.argsAt = Date.now() - startedAt;
    // The first advertised element is the protocol version token.
    stats.version = names[0] ?? null;

    const values = names.map((name, index) => {
      if (index === 0) return name;
      return Object.prototype.hasOwnProperty.call(parameters, name) ? String(parameters[name]) : '';
    });

    // "size" must precede "connect": guacd 1.6.0 derives the RDP geometry from
    // the optimal resolution advertised by this instruction.
    write('size', [initialSize.width, initialSize.height]);
    // Handshake capability declaration for image encodings. guacd expects the
    // client's supported image mimetypes before "connect"; without it
    // user->info.image_mimetypes stays NULL and guacd 1.6.0 segfaults in
    // guac_user_supports_webp when the RDP plugin encodes the first frame
    // (measured against a Windows 11 host over RDPGFX).
    write('image', ['image/png', 'image/jpeg']);
    write('connect', values);
    logger.debug?.('guac.connect', { protocol, args: values.length, version: stats.version });
  }
}
