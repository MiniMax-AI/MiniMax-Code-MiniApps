// @ts-check
/**
 * Gateway: HTTP API + WebSocket tunnel + SSE.
 *
 * The page never talks to guacd directly. It opens a WebSocket to this process,
 * which keeps the TCP connection to guacd, performs the handshake and relays
 * Guacamole instructions in both directions.
 */

import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { brotliCompressSync, gzipSync, constants as zlibConstants } from 'node:zlib';
import { join, extname, normalize } from 'node:path';
import { createHash } from 'node:crypto';
import { connect as netConnect } from 'node:net';

import { createStore } from './store.mjs';
import { createVault } from './vault/credentials.mjs';
import { createConfig } from './config.mjs';
import { createRegistry, MAX_CONCURRENT } from './session/registry.mjs';
import { createTicketStore } from './auth/ticket.mjs';
import { createGuacdConnection } from './rdp/guac-tunnel.mjs';
import { relayRdpWasm } from './rdp/rdp-wasm-tunnel.mjs';
import { createSshConnection } from './ssh/ssh-session.mjs';
import { relayVnc } from './vnc/rfb-relay.mjs';
import { describeError } from './errors.mjs';
import { buildAskContext, MAX_TOTAL_BYTES } from './ask/context.mjs';
import { createKnownHosts, endpointOf } from './trust/known-hosts.mjs';
import { createConsentBroker, CONSENT_WINDOW_MS } from './trust/consent.mjs';
import { sshHostKeyInfo } from './trust/fingerprint.mjs';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const APP_VERSION = '1.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
};

const CSP = [
  "default-src 'self'",
  // 'wasm-unsafe-eval' is what lets WebAssembly instantiate under a strict
  // script-src; without it the RDP engine (IronRDP wasm) fails to compile with
  // "neither 'unsafe-eval' nor 'wasm-unsafe-eval' is an allowed source". It
  // grants nothing else: no eval, no inline script. Measured in M13/M16 -
  // SharedArrayBuffer and COOP/COEP are NOT needed and are not set here.
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  // The tunnel is a same-origin WebSocket; "ws:" keeps it working when the
  // runtime serves the page from a loopback IP literal.
  "connect-src 'self' ws: wss:",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/**
 * @param {any} context
 */
export async function start(context) {
  const dataDir = context.dataDir;
  const store = createStore({ dataDir });
  const vault = createVault({ dataDir });
  // There is one vault state: ready. It creates its key file on first use, so
  // this call is what makes credentials available from the first request on.
  const vaultState = await vault.init();
  if (!vaultState.ready) {
    // A vault this build cannot open (an old master-password file, a missing or
    // mismatched key file) is reported and never rewritten. The UI shows the
    // same message, and credential operations fail with vault_unavailable.
    try { context.logger?.warn?.('airterm vault: ' + vaultState.message); } catch { /* ignore */ }
  }
  const config = createConfig({ dataDir });
  const registry = createRegistry({ dataDir, maxConcurrent: MAX_CONCURRENT });
  const tickets = createTicketStore();
  // Pinned server identities (SSH host keys, RDP certificates) and the questions
  // waiting for the user about them.
  const knownHosts = createKnownHosts({ dataDir });
  const consents = createConsentBroker({ timeoutMs: CONSENT_WINDOW_MS });

  /** @type {Set<import('node:http').ServerResponse>} */
  const sseClients = new Set();
  /** @type {Set<any>} */
  const liveTunnels = new Set();
  let disposed = false;

  registry.onEvent((event) => broadcast(event));

  /**
   * @param {string} name SSE event name
   * @param {any} payload JSON-serialisable body
   */
  function broadcastEvent(name, payload) {
    const frame = 'event: ' + name + '\ndata: ' + JSON.stringify(payload) + '\n\n';
    for (const response of sseClients) {
      try {
        response.write(frame);
      } catch {
        sseClients.delete(response);
      }
    }
  }

  function broadcast(event) {
    broadcastEvent('session', event);
  }

  /**
   * Tell the page that a connection is waiting for a decision about the peer's
   * identity.
   *
   * It goes over SSE rather than the session's own tunnel because the tunnel
   * belongs to the client library: the SSH view could read a JSON frame there,
   * but the wasm RDP client owns its socket and would treat anything we injected
   * as RDP protocol data. One channel for both keeps the page's handling
   * identical.
   * @param {any} prompt
   */
  function broadcastTrust(prompt) {
    broadcastEvent('trust', prompt);
  }

  const server = createServer((request, response) => {
    handleRequest(request, response).catch((error) => {
      if (!response.headersSent) sendJson(response, 500, { error: 'internal', message: String(error?.message ?? error) });
      else response.end();
    });
  });

  // ---------------------------------------------------------------- HTTP API

  /**
   * Quick reachability probe for guacd. Without it an unreachable guacd only
   * shows up as a 20 s client timeout, which tells the user nothing.
   * @param {string} host
   * @param {number} port
   * @param {number} timeoutMs
   */
  function probeTcp(host, port, timeoutMs = 3000) {
    return new Promise((resolve) => {
      const socket = netConnect({ host, port });
      let settled = false;
      const done = (ok, reason) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve(ok ? { ok: true } : { ok: false, reason });
      };
      socket.setTimeout(timeoutMs);
      socket.once('connect', () => done(true));
      socket.once('timeout', () => done(false, 'timeout'));
      socket.once('error', (error) => done(false, error.code || error.message));
    });
  }

  /**
   * Resolve the credentials for a host into an in-memory connection request.
   * The secret exists only in this object; it is dropped as soon as the tunnel
   * upgrade consumes it.
   * @param {any} host
   */
  async function readCredential(host) {
    if (!host.credentialRef) return { kind: 'password', secret: '' };
    try {
      const credential = await vault.get(host.credentialRef);
      return { kind: credential?.kind ?? 'password', secret: credential?.secret ?? '' };
    } catch (error) {
      return {
        error: {
          status: 409,
          body: {
            error: 'vault_unavailable',
            message: String(/** @type {any} */ (error)?.message ?? error),
          },
        },
      };
    }
  }

  /**
   * A private-key credential is stored as { privateKey, passphrase } JSON; a
   * plain string is accepted too, for keys without a passphrase.
   * @param {string} secret
   */
  function parsePrivateKeySecret(secret) {
    const text = String(secret ?? '');
    if (text.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(text);
        return { privateKey: String(parsed.privateKey ?? ''), passphrase: String(parsed.passphrase ?? '') };
      } catch {
        // Not JSON: treat the whole value as the key.
      }
    }
    return { privateKey: text, passphrase: '' };
  }

  /** @param {any} session @param {any} body */
  async function buildSshRequest(session, body) {
    const host = await store.get(session.hostId);
    if (!host) return { status: 404, error: { error: 'host_missing', message: '主机已被删除' } };
    if (host.type !== 'ssh') return { status: 400, error: { error: 'wrong_type', message: '该主机不是 SSH 主机' } };

    const credential = await readCredential(host);
    if (credential.error) return credential.error;
    const key = credential.kind === 'privateKey' ? parsePrivateKeySecret(credential.secret) : null;

    return {
      request: {
        host: host.host,
        port: host.port,
        username: host.username ?? '',
        password: key ? '' : credential.secret,
        privateKey: key ? key.privateKey : '',
        passphrase: key ? key.passphrase : '',
        // Rows/cols come from the page on connect; on reconnect keep the size
        // the page reports, else fall back to the stored session defaults.
        rows: clampSize(body?.rows ?? session.rows, 1, 500, 24),
        cols: clampSize(body?.cols ?? session.cols, 1, 1000, 80),
      },
    };
  }

  /**
   * VNC has no external daemon: the gateway dials the host itself, so the
   * request is just the target plus the password taken from the vault.
   *
   * The password stays in this object. It is dropped from the session record as
   * soon as the tunnel upgrade consumes it, and it is never sent to the page:
   * the page gets an already-authenticated stream (see vnc/rfb-relay.mjs).
   * @param {any} session
   */
  async function buildVncRequest(session) {
    const host = await store.get(session.hostId);
    if (!host) return { status: 404, error: { error: 'host_missing', message: '主机已被删除' } };
    if (host.type !== 'vnc') return { status: 400, error: { error: 'wrong_type', message: '该主机不是 VNC 主机' } };

    const credential = await readCredential(host);
    if (credential.error) return credential.error;
    if (credential.kind === 'privateKey') {
      return {
        status: 400,
        error: { error: 'wrong_credential', message: '该主机的凭据是私钥，VNC 需要口令（或是不设口令的服务端）' },
      };
    }

    return { request: { host: host.host, port: host.port, password: credential.secret ?? '' } };
  }

  // ----------------------------------------------------------- peer identities

  /**
   * Decide whether the identity a connection just presented may be used.
   *
   * Exactly three outcomes:
   *   - a pin exists and matches   -> continue, nothing to ask
   *   - a pin exists and differs   -> refuse, and never overwrite the pin
   *   - no pin yet                 -> ask the user, and remember only if accepted
   *
   * The refusal case never asks, on purpose: a changed identity is the signal
   * TOFU exists for, and offering "accept anyway" in the same dialog would make
   * the pin advisory. Resetting the pin is a separate, deliberate action in the
   * host editor (DELETE /api/hosts/:id/trust).
   *
   * @param {{ kind: 'ssh'|'rdp', session: any, host: string, port: number, info: any }} input
   * @returns {Promise<{ ok: boolean, code?: string, message?: string }>}
   */
  async function decideIdentity({ kind, session, host, port, info }) {
    const endpoint = endpointOf(host, port);
    const label = kind === 'ssh' ? 'SSH 主机密钥' : 'RDP 服务端证书';
    const mismatchCode = kind === 'ssh' ? 'hostkey_mismatch' : 'rdp_cert_mismatch';
    const rejectedCode = kind === 'ssh' ? 'hostkey_rejected' : 'rdp_cert_rejected';

    /** @type {any} */
    let pinned = null;
    try {
      pinned = await knownHosts.get(kind, host, port);
    } catch (error) {
      // A trust store that cannot be read must never degrade to "no pin".
      return {
        ok: false,
        code: 'trust_store_unavailable',
        message: '信任记录不可读，为安全起见已拒绝连接：' + String(/** @type {any} */ (error)?.message ?? error),
      };
    }

    if (pinned) {
      if (pinned.fingerprint === info.fingerprint) return { ok: true };
      const message =
        label +
        '已变更，连接被拒绝。记录：' +
        pinned.algorithm +
        ' ' +
        pinned.fingerprint +
        '；本次：' +
        info.algorithm +
        ' ' +
        info.fingerprint +
        '。这可能是中间人攻击，也可能是服务器重装或换了证书；确认是后者后，可在主机编辑里重置该主机的指纹再连。';
      broadcastTrust({
        kind: 'mismatch',
        identity: kind,
        sessionId: session.id,
        host: session.hostSnapshot?.name || endpoint,
        endpoint,
        algorithm: info.algorithm,
        fingerprint: info.fingerprint,
        previous: pinned,
        message,
      });
      return { ok: false, code: mismatchCode, message };
    }

    // A certificate chain Node itself trusts against the system store needs no
    // prompt: the CA already vetted the name. The key is still pinned, so a later
    // swap is caught the same way. (SSH host keys have no such path.)
    if (kind === 'rdp' && info.authorized === true) {
      await knownHosts
        .pin({ kind, host, port, hostId: session.hostId, ...info })
        .catch((error) => context.logger?.warn?.('airterm pin write failed ' + String(error?.message ?? error)));
      return { ok: true };
    }

    /** @type {any} */
    const prompt = {
      kind: 'first-use',
      identity: kind,
      sessionId: session.id,
      host: session.hostSnapshot?.name || endpoint,
      endpoint,
      label,
      algorithm: info.algorithm,
      fingerprint: info.fingerprint,
      subject: info.subject ?? null,
      issuer: info.issuer ?? null,
      validTo: info.validTo ?? null,
      authorized: info.authorized === true,
    };

    // ask() registers synchronously, so the announcement below cannot race the
    // answer the page sends back.
    const waiting = consents.ask(session.id, prompt);
    broadcastTrust(prompt);
    const answer = await waiting;

    if (!answer.accept) {
      const message =
        answer.reason === 'timeout'
          ? '等待确认超时（' + Math.round(CONSENT_WINDOW_MS / 1000) + ' 秒），连接已中止，指纹未保存'
          : '你拒绝了该主机的' + label + '，连接已中止，指纹未保存';
      return { ok: false, code: rejectedCode, message };
    }

    try {
      await knownHosts.pin({ kind, host, port, hostId: session.hostId, ...info });
    } catch (error) {
      // The user said yes: connect anyway, but say that the pin did not stick,
      // so the next connection asks again instead of failing mysteriously.
      context.logger?.warn?.('airterm pin write failed ' + String(/** @type {any} */ (error)?.message ?? error));
    }
    return { ok: true };
  }

  /**
   * Verify an SSH host key against the pins, asking the user on first use.
   * @param {any} session
   * @param {{ host: string, port: number }} request
   * @param {Buffer} key
   */
  async function decideSshIdentity(session, request, key) {
    /** @type {any} */
    let info;
    try {
      info = sshHostKeyInfo(key);
    } catch (error) {
      return {
        ok: false,
        code: 'hostkey_unreadable',
        message: '无法解析主机密钥，连接已中止：' + String(/** @type {any} */ (error)?.message ?? error),
      };
    }
    return decideIdentity({ kind: 'ssh', session, host: request.host, port: request.port, info });
  }

  // ------------------------------------------------------- RDP guacd parameters

  /**
   * Guacamole parameters for one RDP host.
   *
   * `ignore-cert` is the security-relevant one: guacd performs the TLS handshake
   * with the RDP server, so this parameter is the whole certificate policy for
   * that engine. It follows the host record and is false by default, which means
   * guacd validates the certificate and fails a self-signed one instead of
   * accepting it quietly.
   *
   * @param {{ host: any, width: number, height: number, settings: any, secret: string }} input
   */
  function buildGuacdParameters({ host, width, height, settings, secret }) {
    /** @type {Record<string, string>} */
    const parameters = {
      hostname: host.host,
      port: String(host.port),
      username: host.username ?? '',
      width: String(width),
      height: String(height),
      dpi: '96',
      'color-depth': String(settings.rdpColorDepth),
      'resize-method': settings.rdpResizeMethod,
      'ignore-cert': host.allowUntrustedCert ? 'true' : 'false',
      'disable-audio': 'true',
      'enable-clipboard': 'true',
      'disable-printing': 'true',
      'disable-download': 'true',
      'disable-upload': 'true',
    };
    if (secret) parameters.password = secret;
    return parameters;
  }

  /** @param {any} session @param {any} body */
  async function buildRdpRequest(session, body) {
    const host = await store.get(session.hostId);
    if (!host) return { status: 404, error: { error: 'host_missing', message: '主机已被删除' } };
    if (host.type !== 'rdp') return { status: 400, error: { error: 'wrong_type', message: '该主机不是 RDP 主机' } };

    const settings = await config.get();
    const width = clampSize(body?.width ?? session.width, 320, 4096, settings.rdpWidth);
    const height = clampSize(body?.height ?? session.height, 200, 4096, settings.rdpHeight);
    const engine = resolveRdpEngine(host, settings, body?.engine);

    // Only the guacd engine needs the secret: guacd authenticates to the RDP
    // server itself, over the local guacd socket. The built-in engine never
    // receives it (see the note in /api/rdp/connect).
    let secret = '';
    if (engine === 'guacd') {
      const credential = await readCredential(host);
      if (credential.error) return credential.error;
      if (credential.kind !== 'privateKey') secret = credential.secret ?? '';
    }

    return {
      request: {
        engine,
        guacdHost: settings.guacdHost,
        guacdPort: settings.guacdPort,
        width,
        height,
        // Where the gateway itself must dial, for the wasm engine. Taken from
        // the host record, never from the page: the tunnel refuses a
        // RDCleanPath request that names a different target.
        target: { host: host.host, port: host.port },
        allowUntrustedCert: Boolean(host.allowUntrustedCert),
        parameters: buildGuacdParameters({ host, width, height, settings, secret }),
      },
    };
  }

  async function handleRequest(request, response) {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const path = url.pathname;
    const method = request.method ?? 'GET';

    // ---- static payload
    if (method === 'GET' && !path.startsWith('/api')) {
      const file = await readStatic(path);
      if (file) {
        const encoding = pickEncoding(request.headers['accept-encoding'], file.ext);
        const body = encoding ? encodeStatic(file, encoding) : file.body;
        response.writeHead(200, {
          'content-type': file.type,
          'content-security-policy': CSP,
          // The RDP engine is a 5.1 MB wasm file; caching it by path is safe
          // because a new build ships a new plugin payload (new server, new
          // headers), and re-downloading 5 MB on every tab switch is not.
          'cache-control': STATIC_CACHE_CONTROL[file.ext] ?? 'no-cache',
          'x-content-type-options': 'nosniff',
          ...(encoding ? { 'content-encoding': encoding } : {}),
          // Caches must not hand a brotli body to a client that asked for gzip.
          vary: 'accept-encoding',
        });
        response.end(body);
        return;
      }
    }

    if (path === '/api/health') {
      const settings = await config.get();
      return sendJson(response, 200, {
        ok: true,
        app: APP_VERSION,
        currentSessions: registry.list().length,
        maxSessions: MAX_CONCURRENT,
        guacd: { host: settings.guacdHost, port: settings.guacdPort },
        rdpEngine: settings.rdpEngine,
      });
    }

    // Runtime cost of this gateway, for capacity checks: heap/external memory,
    // live handle count and (on POSIX) open file descriptors. Read-only and
    // free of any credential or session-identifying data.
    if (path === '/api/diagnostics') {
      const usage = process.memoryUsage();
      let handles = null;
      try {
        const api = /** @type {any} */ (process);
        if (typeof api.getActiveResourcesInfo === 'function') handles = api.getActiveResourcesInfo().length;
        else if (typeof api._getActiveHandles === 'function') handles = api._getActiveHandles().length;
      } catch {
        handles = null;
      }
      let fds = null;
      if (process.platform !== 'win32') {
        try {
          fds = (await readdir('/proc/self/fd')).length;
        } catch {
          fds = null;
        }
      }
      return sendJson(response, 200, {
        ok: true,
        app: APP_VERSION,
        uptimeSec: Math.round(process.uptime()),
        sessions: registry.list().length,
        liveTunnels: liveTunnels.size,
        memory: {
          heapUsed: usage.heapUsed,
          heapTotal: usage.heapTotal,
          external: usage.external,
          arrayBuffers: usage.arrayBuffers,
          rss: usage.rss,
        },
        handles,
        fds,
        platform: process.platform,
      });
    }

    // ---- settings (guacd endpoint is application level, not a host field)
    if (path === '/api/settings') {
      if (method === 'GET') return sendJson(response, 200, { settings: await config.get() });
      if (method === 'PATCH' || method === 'POST') {
        const body = await readJson(request);
        try {
          return sendJson(response, 200, { settings: await config.update(body) });
        } catch (error) {
          return sendJson(response, 400, { error: 'invalid_settings', details: error?.errors ?? [String(error?.message)] });
        }
      }
    }

    // ---- hosts
    if (path === '/api/hosts' && method === 'GET') {
      const filter = {
        q: url.searchParams.get('q') ?? undefined,
        group: url.searchParams.get('group') ?? undefined,
        tag: url.searchParams.get('tag') ?? undefined,
        type: url.searchParams.get('type') ?? undefined,
        favorite: url.searchParams.get('favorite') === 'true' ? true : undefined,
        sort: url.searchParams.get('sort') ?? undefined,
        limit: url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : undefined,
        offset: url.searchParams.has('offset') ? Number(url.searchParams.get('offset')) : undefined,
      };
      const result = await store.list(filter);
      return sendJson(response, 200, result);
    }

    if (path === '/api/hosts' && method === 'POST') {
      const body = await readJson(request);
      try {
        return sendJson(response, 201, { host: await store.create(body) });
      } catch (error) {
        return sendJson(response, 400, { error: 'invalid_host', details: error?.errors ?? [String(error?.message)] });
      }
    }

    if (path === '/api/hosts/batch-delete' && method === 'POST') {
      const body = await readJson(request);
      const ids = Array.isArray(body?.ids) ? body.ids : [];
      return sendJson(response, 200, { deleted: await store.removeMany(ids) });
    }

    if (path === '/api/hosts/export' && method === 'GET') {
      const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean);
      const payload = await store.exportData(ids);
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': 'attachment; filename="hosts-export.json"',
      });
      response.end(JSON.stringify(payload, null, 2));
      return;
    }

    // Import refuses any credential-looking field instead of storing it.
    if (path === '/api/hosts/import' && method === 'POST') {
      const body = await readJson(request);
      try {
        return sendJson(response, 200, await store.importData(body));
      } catch (error) {
        return sendJson(response, 400, { error: 'invalid_import', details: error?.errors ?? [String(error?.message)] });
      }
    }

    if (path === '/api/groups' && method === 'GET') return sendJson(response, 200, { groups: await store.groups() });
    if (path === '/api/tags' && method === 'GET') return sendJson(response, 200, { tags: await store.tags() });

    const hostMatch = path.match(/^\/api\/hosts\/([^/]+)$/);
    if (hostMatch) {
      const id = decodeURIComponent(hostMatch[1]);
      if (method === 'GET') {
        const host = await store.get(id);
        return host ? sendJson(response, 200, { host }) : sendJson(response, 404, { error: 'not_found' });
      }
      if (method === 'PATCH') {
        const body = await readJson(request);
        try {
          return sendJson(response, 200, { host: await store.update(id, body) });
        } catch (error) {
          return sendJson(response, 400, { error: 'invalid_host', details: error?.errors ?? [String(error?.message)] });
        }
      }
      if (method === 'DELETE') {
        const ok = await store.remove(id);
        return sendJson(response, ok ? 200 : 404, { ok });
      }
    }

    // ---- vault
    if (path === '/api/vault/status' && method === 'GET') return sendJson(response, 200, await vault.status());
    // Unlocking, master passwords and protection switching were removed by user
    // decision (2026-12-12): the vault is always ready and has no lock state, so
    // there is nothing to unlock and no password policy to configure.

    if (path === '/api/credentials') {
      if (method === 'GET') return sendJson(response, 200, { credentials: await vault.list() });
      if (method === 'POST') {
        const body = await readJson(request);
        if (/password|secret|token/i.test(String(body?.hostId ?? ''))) {
          return sendJson(response, 400, { error: 'invalid_request' });
        }
        try {
          const stored = await vault.set({
            kind: body?.kind,
            label: body?.label ?? '',
            secret: body?.secret,
            ref: body?.ref,
          });
          return sendJson(response, 201, stored);
        } catch (error) {
          return sendJson(response, 400, { error: 'credential_failed', message: String(error?.message ?? error) });
        }
      }
    }

    const credMatch = path.match(/^\/api\/credentials\/([^/]+)$/);
    if (credMatch && method === 'DELETE') {
      const ref = decodeURIComponent(credMatch[1]);
      return sendJson(response, 200, { ok: await vault.remove(ref) });
    }

    // ---- sessions
    // Clear the persisted tab list (used after the user discards restored tabs).
    if (path === '/api/sessions/clear-restored' && method === 'POST') {
      return sendJson(response, 200, { ok: await registry.clearPersisted() });
    }

    if (path === '/api/sessions' && method === 'GET') {
      return sendJson(response, 200, { sessions: registry.list(), max: MAX_CONCURRENT, restored: await registry.restore() });
    }

    // ---- host identity: what is pinned for this host, and how to forget it
    //
    // Reset is deliberately a separate action from connecting: a changed
    // identity is refused first, and only an explicit "I know, the box was
    // reinstalled" removes the pin so the next connection asks again.
    const hostTrustMatch = path.match(/^\/api\/hosts\/([^/]+)\/trust$/);
    if (hostTrustMatch) {
      const id = decodeURIComponent(hostTrustMatch[1]);
      const host = await store.get(id);
      if (!host) return sendJson(response, 404, { error: 'not_found' });
      /** @type {string[]} */
      const kinds = host.type === 'ssh' ? ['ssh'] : host.type === 'rdp' ? ['rdp'] : [];
      if (method === 'GET') {
        /** @type {Record<string, any>} */
        const pins = {};
        for (const kind of kinds) pins[kind] = await knownHosts.get(kind, host.host, host.port);
        return sendJson(response, 200, { endpoint: endpointOf(host.host, host.port), pins });
      }
      if (method === 'DELETE') {
        let removed = 0;
        for (const kind of kinds) {
          if (await knownHosts.forget(kind, host.host, host.port)) removed += 1;
        }
        return sendJson(response, 200, { ok: true, removed });
      }
    }

    // ---- answer a pending host-identity question
    //
    // One route for both protocols: the page only knows "this session is asking",
    // and the gateway decides what the answer means (pin an SSH host key, pin an
    // RDP certificate, or drop the connection).
    const trustMatch = path.match(/^\/api\/sessions\/([^/]+)\/trust$/);
    if (trustMatch && method === 'POST') {
      const id = decodeURIComponent(trustMatch[1]);
      if (!registry.get(id)) return sendJson(response, 404, { error: 'not_found' });
      const body = await readJson(request);
      const accept = body?.accept === true;
      if (!consents.answer(id, accept)) {
        return sendJson(response, 409, {
          error: 'no_pending_prompt',
          message: '这次确认已经失效（等待超时或已处理），请重新连接',
        });
      }
      return sendJson(response, 200, { ok: true, accepted: accept });
    }

    const sessionMatch = path.match(/^\/api\/sessions\/([^/]+)(\/[a-z]+)?$/);
    if (sessionMatch) {
      const id = decodeURIComponent(sessionMatch[1]);
      const action = sessionMatch[2] ?? '';
      // One session's current state, including the error the gateway recorded.
      // The wasm view has no side channel for that (RDCleanPath carries no
      // message field), so it reads it here after a failure instead of showing
      // a generic "连接失败".
      if (method === 'GET' && !action) {
        const session = registry.get(id);
        if (!session) return sendJson(response, 404, { error: 'not_found' });
        return sendJson(response, 200, {
          session: {
            id: session.id,
            type: session.type,
            status: session.status,
            engine: session.rdpRequest?.engine ?? null,
            width: session.width,
            height: session.height,
            error: session.error ?? null,
            // A page that reloaded mid-question can re-open the dialog from here
            // instead of waiting for a timeout it cannot see.
            trust: consents.peek(session.id),
          },
        });
      }
      if (method === 'PATCH' && !action) {
        const body = await readJson(request);
        const session = await registry.rename(id, body?.label);
        return session ? sendJson(response, 200, { session }) : sendJson(response, 404, { error: 'not_found' });
      }
      if (method === 'POST' && action === '/close') {
        return sendJson(response, 200, { ok: await registry.close(id) });
      }
      if (method === 'POST' && action === '/resize') {
        const body = await readJson(request);
        const session = registry.get(id);
        if (!session?.transport) return sendJson(response, 409, { error: 'not_connected' });
        const width = clampSize(body?.width, 320, 4096);
        const height = clampSize(body?.height, 200, 4096);
        session.transport.resize(width, height);
        return sendJson(response, 200, { ok: true, width, height });
      }

      // Same session, new tunnel: the page re-establishes a connection that
      // dropped. The session id survives, so tabs and their buffers stay put.
      if (method === 'POST' && action === '/reconnect') {
        const body = await readJson(request);
        const session = registry.get(id);
        if (!session) return sendJson(response, 404, { error: 'host_missing', message: '会话已不存在' });

        // Drop a half-dead transport before building the new one.
        try {
          session.transport?.close?.();
        } catch {
          // ignore
        }
        session.transport = null;

        const built =
          session.type === 'ssh'
            ? await buildSshRequest(session, body)
            : session.type === 'vnc'
              ? await buildVncRequest(session)
              : await buildRdpRequest(session, body);
        if (built.error) return sendJson(response, built.status, built.error);
        if (session.type === 'ssh') session.sshRequest = built.request;
        else if (session.type === 'vnc') session.vncRequest = built.request;
        else session.rdpRequest = built.request;

        const builtEngine = session.type === 'rdp' ? built.request.engine : null;
        const tunnelPrefix =
          session.type === 'ssh'
            ? '/ws/ssh/'
            : session.type === 'vnc'
              ? '/ws/vnc/'
              : builtEngine === 'wasm'
                ? '/ws/rdp-wasm/'
                : '/ws/rdp/';
        const ticket = tickets.issue(session.id);
        registry.setStatus(session.id, 'connecting');
        return sendJson(response, 200, {
          sessionId: session.id,
          ticket,
          tunnelPath: tunnelPrefix + session.id,
          ...(session.type === 'rdp' ? { engine: builtEngine, width: built.request.width, height: built.request.height } : {}),
        });
      }
    }

    // ---- VNC connect: creates the session, returns a one-time tunnel ticket
    if (path === '/api/vnc/connect' && method === 'POST') {
      const body = await readJson(request);
      const host = await store.get(body?.hostId);
      if (!host) return sendJson(response, 404, { error: 'host_not_found', message: '该主机已不存在，请刷新列表' });
      if (host.type !== 'vnc') return sendJson(response, 400, { error: 'wrong_type', message: '该主机不是 VNC 主机' });

      // Decrypted here, used by the tunnel, then dropped. The page never sees it.
      let secret = '';
      let credentialKind = 'password';
      if (host.credentialRef) {
        try {
          const credential = await vault.get(host.credentialRef);
          secret = credential?.secret ?? '';
          credentialKind = credential?.kind ?? 'password';
        } catch {
          return sendJson(response, 409, { error: 'vault_unavailable', message: '凭据库不可用，无法解密该主机的凭据（见设置里的凭据库说明）' });
        }
      }
      if (credentialKind === 'privateKey') {
        return sendJson(response, 400, { error: 'wrong_credential', message: '该主机的凭据是私钥，VNC 需要口令（或是不设口令的服务端）' });
      }

      let session;
      try {
        session = await registry.create({
          hostId: host.id,
          type: 'vnc',
          label: host.name,
          hostSnapshot: { name: host.name, host: host.host, port: host.port, username: host.username ?? '' },
        });
      } catch (error) {
        return sendJson(response, 429, { error: 'session_limit', message: '已达到并发会话上限（' + MAX_CONCURRENT + '），请先关闭一个会话' });
      }

      session.vncRequest = { host: host.host, port: host.port, password: secret };
      secret = '';

      const ticket = tickets.issue(session.id);
      await store.markConnected(host.id);
      return sendJson(response, 201, {
        sessionId: session.id,
        ticket,
        // Relative path: the page builds the absolute ws:// URL from location.host
        // so the Host header stays the IP:port form the runtime guard requires.
        tunnelPath: '/ws/vnc/' + session.id,
      });
    }

    // ---- RDP connect: creates the session, returns a one-time tunnel ticket
    if (path === '/api/rdp/connect' && method === 'POST') {
      const body = await readJson(request);
      const host = await store.get(body?.hostId);
      if (!host) return sendJson(response, 404, { error: 'host_not_found', message: '该主机已不存在，请刷新列表' });
      if (host.type !== 'rdp') return sendJson(response, 400, { error: 'wrong_type', message: '该主机不是 RDP 主机' });

      const settings = await config.get();
      // Engine: the host record wins when it names one, otherwise the app
      // setting decides. wasm is the default so a fresh install needs no guacd.
      const engine = resolveRdpEngine(host, settings, body?.engine);

      // guacd is an external process on some other machine, so its
      // reachability is worth checking before the page waits 20 s for a
      // timeout. The wasm engine has no shared infrastructure to probe: it
      // dials the host directly, so a failure there is reported by the tunnel.
      if (engine === 'guacd') {
        const reach = await probeTcp(settings.guacdHost, settings.guacdPort);
        if (!reach.ok) {
          return sendJson(response, 409, {
            error: 'guacd_unreachable',
            message:
              'guacd 不可达（' +
              settings.guacdHost +
              ':' +
              settings.guacdPort +
              '，' +
              reach.reason +
              '）。这是回退引擎，可在主机里把引擎改回「内建 wasm」',
          });
        }
      }

      // The credential is read only for the guacd engine, which authenticates to
      // the RDP server inside the Node process. The built-in engine completes
      // NLA inside the page, and handing it the password would put a secret into
      // Client JavaScript - forbidden by docs/security.md. So it connects with
      // no credential at all and the user types the password into the remote
      // logon screen; a host that insists on NLA needs the guacd engine.
      let secret = '';
      if (engine === 'guacd' && host.credentialRef) {
        try {
          const credential = await vault.get(host.credentialRef);
          if (credential?.kind !== 'privateKey') secret = credential?.secret ?? '';
        } catch {
          return sendJson(response, 409, { error: 'vault_unavailable', message: '凭据库不可用，无法解密该主机的凭据（见设置里的凭据库说明）' });
        }
      }

      let session;
      try {
        session = await registry.create({
          hostId: host.id,
          type: 'rdp',
          label: host.name,
          hostSnapshot: { name: host.name, host: host.host, port: host.port, username: host.username ?? '' },
        });
      } catch (error) {
        return sendJson(response, 429, { error: 'session_limit', message: '已达到并发会话上限（' + MAX_CONCURRENT + '），请先关闭一个会话' });
      }

      const width = clampSize(body?.width, 320, 4096, settings.rdpWidth);
      const height = clampSize(body?.height, 200, 4096, settings.rdpHeight);

      session.rdpRequest = {
        engine,
        guacdHost: settings.guacdHost,
        guacdPort: settings.guacdPort,
        width,
        height,
        // Where the gateway itself must dial, for the wasm engine. Taken from
        // the host record, never from the page: the tunnel refuses a
        // RDCleanPath request that names a different target.
        target: { host: host.host, port: host.port },
        allowUntrustedCert: Boolean(host.allowUntrustedCert),
        parameters: buildGuacdParameters({ host, width, height, settings, secret }),
      };
      secret = '';

      session.engine = engine;
      session.width = width;
      session.height = height;

      const ticket = tickets.issue(session.id);
      await store.markConnected(host.id);
      return sendJson(response, 201, {
        sessionId: session.id,
        ticket,
        // Relative path: the page builds the absolute ws:// URL from location.host
        // so the Host header stays the IP:port form the runtime guard requires.
        tunnelPath: (engine === 'wasm' ? '/ws/rdp-wasm/' : '/ws/rdp/') + session.id,
        engine,
        width,
        height,
        // The page states these two facts instead of guessing them: the built-in
        // engine does not fill in a credential, and a host that allows an
        // untrusted certificate has to say so on screen.
        fillsCredential: false,
        allowUntrustedCert: Boolean(host.allowUntrustedCert),
      });
    }

    // ---- SSH connect: creates the session, returns a one-time tunnel ticket
    if (path === '/api/ssh/connect' && method === 'POST') {
      const body = await readJson(request);
      const host = await store.get(body?.hostId);
      if (!host) return sendJson(response, 404, { error: 'host_not_found', message: '该主机已不存在，请刷新列表' });
      if (host.type !== 'ssh') return sendJson(response, 400, { error: 'wrong_type', message: '该主机不是 SSH 主机' });

      // The password is decrypted from the local vault and kept in memory only.
      let secret = '';
      let credentialKind = 'password';
      if (host.credentialRef) {
        try {
          const credential = await vault.get(host.credentialRef);
          secret = credential?.secret ?? '';
          credentialKind = credential?.kind ?? 'password';
        } catch {
          return sendJson(response, 409, { error: 'vault_unavailable', message: '凭据库不可用，无法解密该主机的凭据（见设置里的凭据库说明）' });
        }
      }

      let session;
      try {
        session = await registry.create({
          hostId: host.id,
          type: 'ssh',
          label: host.name,
          hostSnapshot: { name: host.name, host: host.host, port: host.port, username: host.username ?? '' },
        });
      } catch (error) {
        return sendJson(response, 429, { error: 'session_limit', message: '已达到并发会话上限（' + MAX_CONCURRENT + '），请先关闭一个会话' });
      }

      const rows = clampSize(body?.rows, 1, 500, 24);
      const cols = clampSize(body?.cols, 1, 1000, 80);

      const inlineKey = credentialKind === 'privateKey' ? parsePrivateKeySecret(secret) : null;
      session.sshRequest = {
        host: host.host,
        port: host.port,
        username: host.username ?? '',
        password: inlineKey ? '' : secret,
        privateKey: inlineKey ? inlineKey.privateKey : '',
        passphrase: inlineKey ? inlineKey.passphrase : '',
        rows,
        cols,
      };
      secret = '';

      session.rows = rows;
      session.cols = cols;

      const ticket = tickets.issue(session.id);
      return sendJson(response, 201, {
        sessionId: session.id,
        ticket,
        // Relative path: the page builds the absolute ws:// URL from location.host
        // so the Host header stays the IP:port form the runtime guard requires.
        tunnelPath: '/ws/ssh/' + session.id,
        rows,
        cols,
      });
    }

    // The one-shot credential hand-over that used to live here
    // (POST /api/rdp/auth/:id) is gone: it put the vault password into Client
    // JavaScript, which docs/security.md forbids. The built-in engine now
    // connects without a credential. See the note in /api/rdp/connect.

    // ---- Ask-Agent: server-side tail snapshot and context assembly
    const tailMatch = path.match(/^\/api\/ssh\/([^/]+)\/tail$/);
    if (tailMatch && method === 'GET') {
      const session = registry.get(decodeURIComponent(tailMatch[1]));
      if (!session) return sendJson(response, 404, { error: 'host_missing', message: '会话已不存在' });
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('lines')) || 50));
      const raw = String(session.tailText ?? '');
      const all = raw.split(/\r?\n/);
      const tail = all.slice(-limit);
      return sendJson(response, 200, { lines: tail, total: all.length, bytes: Buffer.byteLength(raw, 'utf8') });
    }

    // The page posts what it knows (host id, session id, its own error text) and
    // the server assembles + scrubs the final text. The client never builds the
    // payload itself, so a bug in the page cannot add a field that should not
    // leave the app.
    if (path === '/api/ask/context' && method === 'POST') {
      const body = await readJson(request);
      const host = body?.hostId ? await store.get(body.hostId) : null;
      const session = body?.sessionId ? registry.get(body.sessionId) : null;

      /** @type {any} */
      let tail = Array.isArray(body?.tail) ? body.tail : null;
      if (!tail && session?.type === 'ssh' && session.tailText) {
        tail = String(session.tailText).split(/\r?\n/);
      }

      const result = buildAskContext({
        host: host
          ? { type: host.type, name: host.name, host: host.host, port: host.port, username: host.username }
          : {
              type: session?.type,
              name: session?.label,
              host: session?.hostSnapshot?.host,
              port: session?.hostSnapshot?.port,
              username: session?.hostSnapshot?.username,
            },
        error: body?.error ?? (session?.error ? { code: session.error.code, message: session.error.message } : null),
        tail,
        tailLines: Number(body?.tailLines) || 50,
        question: body?.question,
        rdp:
          session?.type === 'rdp' || body?.rdp
            ? {
                // Prefer what the page reports (the live display size) over the
                // size the session was created with.
                width: Number(body?.rdp?.width) || session?.width,
                height: Number(body?.rdp?.height) || session?.height,
                state: body?.rdpState ?? session?.status,
              }
            : null,
      });

      // Defensive: never let a request echo anything larger than the budget.
      if (Buffer.byteLength(result.text, 'utf8') > MAX_TOTAL_BYTES + 2048) {
        return sendJson(response, 413, { error: 'context_too_large' });
      }
      return sendJson(response, 200, result);
    }

    // ---- evidence hook: lets the page persist acceptance artifacts
    if (path === '/api/diagnostics' && method === 'POST') {
      const body = await readJson(request);
      context.logger.info?.('miniapp.diagnostics', body?.kind ?? 'unknown');
      return sendJson(response, 200, { ok: true });
    }

    if (path === '/api/events' && method === 'GET') {
      response.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      response.write('retry: 3000\n\n');
      sseClients.add(response);
      request.on('close', () => sseClients.delete(response));
      return;
    }

    return sendJson(response, 404, { error: 'not_found' });
  }

  // ------------------------------------------------------------ static files

  const staticCache = new Map();
  async function readStatic(path) {
    let relative = path === '/' ? '/index.html' : path;
    if (!extname(relative)) relative = '/index.html';
    const safe = normalize(relative).replace(/^(\.\.[/\\])+/, '');
    if (safe.includes('..')) return null;
    if (staticCache.has(safe)) return staticCache.get(safe);
    try {
      const file = join(context.pluginRoot, 'miniapp/client', safe);
      const body = await readFile(file);
      const ext = extname(safe).toLowerCase();
      const entry = { body, type: MIME[ext] ?? 'application/octet-stream', ext, path: safe };
      staticCache.set(safe, entry);
      return entry;
    } catch {
      return null;
    }
  }

  // --------------------------------------------------------- WebSocket tunnel

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const match = url.pathname.match(/^\/ws\/(rdp|rdp-wasm|ssh|vnc)\/([^/]+)$/);
    const key = request.headers['sec-websocket-key'];

    if (!match || !key) {
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    const kind = match[1];
    const sessionId = decodeURIComponent(match[2]);
    const ticket = url.searchParams.get('ticket') ?? '';
    if (!tickets.consume(ticket, sessionId)) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const session = registry.get(sessionId);
    if (!session) {
      socket.end('HTTP/1.1 409 Conflict\r\n\r\n');
      return;
    }
    if (kind === 'ssh') {
      handleSshUpgrade(socket, head, session, key);
      return;
    }
    if (kind === 'vnc') {
      if (!session.vncRequest) {
        socket.end('HTTP/1.1 409 Conflict\r\n\r\n');
        return;
      }
      handleVncUpgrade(socket, head, session, key);
      return;
    }
    if (!session.rdpRequest) {
      socket.end('HTTP/1.1 409 Conflict\r\n\r\n');
      return;
    }
    // The wasm engine speaks RDCleanPath + raw RDP bytes over binary frames,
    // which is a different handshake from guacd's instruction stream.
    if (kind === 'rdp-wasm' || session.rdpRequest.engine === 'wasm') {
      handleRdpWasmUpgrade(socket, head, session, key);
      return;
    }

    const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
    const lines = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      'Sec-WebSocket-Accept: ' + accept,
    ];
    // guacamole-common-js opens the socket with the "guacamole" subprotocol and
    // fails the handshake unless the server echoes it back.
    if (/guacamole/i.test(String(request.headers['sec-websocket-protocol'] ?? ''))) {
      lines.push('Sec-WebSocket-Protocol: guacamole');
    }
    socket.write(lines.join('\r\n') + '\r\n\r\n');

    const request$ = session.rdpRequest;
    session.rdpRequest = null;

    const ws = createWsChannel(socket, head);
    const tunnel = { closed: false };

    const connection = createGuacdConnection({
      host: request$.guacdHost,
      port: request$.guacdPort,
      protocol: 'rdp',
      parameters: request$.parameters,
      initialSize: { width: request$.width, height: request$.height },
      logger: context.logger,
      onInstruction: (name, args) => {
        if (ws.closed) return;
        ws.send(encodeFromParts(name, args));
        if (name === 'ready') {
          registry.setStatus(sessionId, 'connected', { stats: connection.stats });
        }
      },
      onError: (error) => {
        // guacd connection failures arrive as code "tcp"; describe them as an
        // unreachable guacd instead of showing a bare socket error.
        const described =
          error.code === 'tcp'
            ? describeError({ code: 'guacd_unreachable', message: 'guacd connect: ' + error.message, scope: 'rdp' })
            : describeError({ code: error.code, message: error.message, scope: 'rdp' });
        registry.setStatus(sessionId, error.fatal ? 'failed' : 'connecting', { error: described });
        if (ws.closed) return;
        // Guacamole error instructions carry the message first and the code
        // second (guacamole-common reads r[0] as the message, r[1] as the code).
        ws.send(encodeFromParts('error', [described.message, described.code]));
        // guacamole-common-js does not act on an inbound error instruction, so a
        // dead guacd link would otherwise leave the page waiting on an open
        // socket forever. Closing the channel is the signal the page can see,
        // and it is what starts auto-reconnect for RDP.
        if (error.fatal) ws.close();
      },
      onClose: () => {
        if (ws.closed) return;
        const current = registry.get(sessionId);
        if (current && current.status === 'connected') registry.setStatus(sessionId, 'failed', { error: { code: 'closed', message: '与 guacd 的连接已断开' } });
        ws.close();
      },
    });

    tunnel.close = () => {
      connection.close();
      ws.close();
    };
    // Exposed so POST /api/sessions/:id/resize can drive the remote geometry.
    tunnel.resize = (width, height) => connection.resize(width, height);
    session.transport = tunnel;
    liveTunnels.add(tunnel);

    ws.onMessage((text) => {
      // Browsers send one instruction per frame; guacd wants the raw bytes.
      connection.send(text);
      if (text.startsWith('3.key,')) {
        registry.setStatus(sessionId, registry.get(sessionId)?.status ?? 'connected', { stats: connection.stats });
      }
    });
    ws.onClose(() => {
      liveTunnels.delete(tunnel);
      connection.close();
      const current = registry.get(sessionId);
      if (current && current.status !== 'failed') registry.setStatus(sessionId, 'failed', { error: { code: 'closed', message: '会话已断开' } });
    });

    connection.start();
  });

  /**
   * RDP tunnel for the page-side wasm engine.
   *
   * Wire shape: the IronRDP wasm client opens this WebSocket itself and speaks
   * RDCleanPath (one DER request, then raw RDP bytes). Everything the gateway
   * does here is in rdp/rdp-wasm-tunnel.mjs; this function only owns the socket,
   * the ticket and the session bookkeeping.
   */
  function handleRdpWasmUpgrade(socket, head, session, wsKey) {
    const request$ = session.rdpRequest;
    if (!request$) {
      socket.end('HTTP/1.1 409 Conflict\r\n\r\n');
      return;
    }
    // Consumed once, like every other tunnel: a replayed ticket cannot reopen it.
    session.rdpRequest = null;

    const accept = createHash('sha1').update((wsKey ?? '') + WS_GUID).digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        'Sec-WebSocket-Accept: ' + accept,
      ].join('\r\n') + '\r\n\r\n',
    );

    const channel = createWsChannel(socket, head);
    /** @type {any} */
    let relay = null;
    const tunnel = {
      closed: false,
      close: () => {
        tunnel.closed = true;
        relay?.close();
        channel.close();
      },
      // The client negotiates the desktop size inside the RDP handshake, so
      // there is no server-side resize to drive. Present so the HTTP resize
      // route answers instead of throwing.
      resize: () => false,
    };
    session.transport = tunnel;
    liveTunnels.add(tunnel);

    const done = () => {
      liveTunnels.delete(tunnel);
      const current = registry.get(session.id);
      if (current && current.status !== 'failed') {
        registry.setStatus(session.id, 'failed', {
          error: describeError({ code: 'closed', message: '内建引擎的连接已断开', scope: 'rdp' }),
        });
      }
    };

    relay = relayRdpWasm({
      channel,
      host: request$.target?.host ?? '',
      port: request$.target?.port ?? 3389,
      logger: context.logger,
      // The certificate is checked before the RDCleanPath response is sent, i.e.
      // before the page can start any RDP exchange with that server.
      trustCert: (info) =>
        decideIdentity({
          kind: 'rdp',
          session,
          host: request$.target?.host ?? '',
          port: request$.target?.port ?? 3389,
          info,
        }),
      onReady: () => {
        // The wasm side repaints as soon as RDP graphics arrive; the gateway
        // cannot know the negotiated size, so the page reports it instead.
        registry.setStatus(session.id, 'connected');
      },
      onFail: (error) => {
        registry.setStatus(session.id, 'failed', {
          error: describeError({ code: error.code, message: error.message, scope: 'rdp' }),
        });
      },
      onClose: done,
    });

    channel.onClose(() => {
      done();
      // A question left hanging by a closed tab must not keep the session pinned
      // to "waiting for consent" until it times out.
      consents.cancel(session.id, 'tunnel closed');
    });
  }

  /**
   * VNC tunnel: raw RFB bytes over binary WebSocket frames.
   *
   * The page talks RFB to this function and nothing else: the relay completes
   * the real handshake (including the DES challenge) against the server, then
   * presents the page a "SecurityType: None" handshake followed by the raw
   * stream. The password therefore never crosses into the page.
   */
  function handleVncUpgrade(socket, head, session, wsKey) {
    const request$ = session.vncRequest;
    if (!request$) {
      socket.end('HTTP/1.1 409 Conflict\r\n\r\n');
      return;
    }
    // Consumed exactly once: the secret lives only inside this relay call.
    session.vncRequest = null;

    const accept = createHash('sha1').update((wsKey ?? '') + WS_GUID).digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        'Sec-WebSocket-Accept: ' + accept,
      ].join('\r\n') + '\r\n\r\n',
    );

    const channel = createWsChannel(socket, head);
    const tunnel = {
      closed: false,
      close: () => {
        tunnel.closed = true;
        channel.close();
      },
      // noVNC scales the picture locally; the remote geometry is never changed,
      // so there is nothing for this to do. Present so the HTTP resize route
      // answers instead of throwing.
      resize: () => false,
    };
    session.transport = tunnel;
    liveTunnels.add(tunnel);

    const fail = (message) => {
      registry.setStatus(session.id, 'failed', { error: describeError({ code: 'vnc_failed', message, scope: 'vnc' }) });
    };

    relayVnc({
      host: request$.host,
      port: request$.port,
      password: request$.password,
      channel,
      logger: context.logger,
      onReady: (info) => {
        registry.setStatus(session.id, 'connected', { stats: { width: info.width, height: info.height } });
      },
      onFail: (message) => fail(message),
      onClose: () => {
        liveTunnels.delete(tunnel);
        const current = registry.get(session.id);
        if (current && current.status !== 'failed') {
          registry.setStatus(session.id, 'failed', { error: { code: 'closed', message: 'VNC 连接已断开' } });
        }
      },
    }).catch((error) => {
      fail(String(error?.message ?? error));
      channel.close();
    });

    channel.onClose(() => {
      liveTunnels.delete(tunnel);
      const current = registry.get(session.id);
      if (current && current.status !== 'failed') {
        registry.setStatus(session.id, 'failed', { error: { code: 'closed', message: 'VNC 连接已断开' } });
      }
    });
  }

  /**
   * SSH tunnel: the page speaks small JSON frames over the same WebSocket
   * channel that carries RDP instructions.
   *   page -> node : {t:'in', d:base64} {t:'resize', rows, cols} {t:'ping'}
   *   node -> page : {t:'out', d:base64} {t:'ready'} {t:'err'} {t:'eof'} {t:'pong'}
   */
  function handleSshUpgrade(socket, head, session, wsKey) {
    const request$ = session.sshRequest;
    if (!request$) {
      socket.end('HTTP/1.1 409 Conflict\r\n\r\n');
      return;
    }
    // The secret is used once and dropped from the session record.
    session.sshRequest = null;

    const accept = createHash('sha1').update((wsKey ?? '') + WS_GUID).digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        'Sec-WebSocket-Accept: ' + accept,
      ].join('\r\n') + '\r\n\r\n',
    );

    const ws = createWsChannel(socket, head);
    const send = (payload) => {
      if (ws.closed) return;
      ws.send(JSON.stringify(payload));
    };

    // Bounded tail kept for the Ask-Agent snapshot. Kept as *characters* (not
    // bytes) so a cut never lands inside a multi-byte character; still capped in
    // size because the slice is applied per chunk.
    let tailText = '';
    const TAIL_CHARS = 16 * 1024;

    const ssh = createSshConnection({
      host: request$.host,
      port: request$.port,
      username: request$.username,
      password: request$.password,
      privateKey: request$.privateKey,
      passphrase: request$.passphrase,
      rows: request$.rows,
      cols: request$.cols,
      // Verify the host key before any authentication packet: ssh2 pauses the
      // key exchange until this resolves, so no password or key material is
      // offered to an unverified peer.
      verifyHostKey: (key) => decideSshIdentity(session, request$, key),
      logger: context.logger,
      onData: (chunk) => {
        send({ t: 'out', d: chunk.toString('base64') });
        // Decode per chunk but trim by characters, so the snapshot never starts
        // with half a character.
        tailText = (tailText + chunk.toString('utf8')).slice(-TAIL_CHARS);
        session.tailText = tailText;
      },
      onReady: async () => {
        registry.setStatus(session.id, 'connected');
        send({ t: 'ready', rows: request$.rows, cols: request$.cols });
        try {
          await store.markConnected(session.hostId);
        } catch {
          // The "recent connection" hint is not worth failing the session for.
        }
      },
      onError: (error) => {
        const described = describeError({ code: error.code, message: error.message, scope: 'ssh' });
        registry.setStatus(session.id, 'failed', { error: described });
        send({ t: 'err', code: described.code, message: described.message, hint: described.hint, raw: described.raw });
      },
      onClose: (reason) => {
        const current = registry.get(session.id);
        // A remote shell that ends by itself (exit / Ctrl-D / EOF) is a normal
        // end of the session. Reporting it as a dead connection made the page
        // auto-reconnect and open a brand-new tab, so the two cases are told
        // apart here.
        if (reason?.source === 'remote-exit') {
          if (current && current.status !== 'failed') {
            registry.setStatus(session.id, 'closed', { error: { code: 'remote_exit', message: '远端已关闭会话' } });
          }
          send({ t: 'ended', reason: 'remote-exit', code: reason.code ?? null });
          ws.close();
          return;
        }
        // Keep the original error (e.g. "authentication failed") if there was one.
        if (current && current.status !== 'failed') {
          registry.setStatus(session.id, 'failed', { error: { code: 'closed', message: 'SSH 连接已断开' } });
        }
        send({ t: 'eof' });
        ws.close();
      },
    });

    const tunnel = {
      closed: false,
      close: () => {
        tunnel.closed = true;
        ssh.close();
        ws.close();
      },
      // The HTTP resize route calls transport.resize(width, height); without
      // this the endpoint answered 500 "resize is not a function" for SSH while
      // the WebSocket 'resize' message path kept working, so the two disagreed.
      resize: (width, height) => {
        const cols = Number(width);
        const rows = Number(height);
        if (!Number.isFinite(cols) || !Number.isFinite(rows)) return false;
        return ssh.resize(rows, cols);
      },
    };
    session.transport = tunnel;
    liveTunnels.add(tunnel);

    ws.onMessage((text) => {
      let message;
      try {
        message = JSON.parse(text);
      } catch {
        return;
      }
      if (message?.t === 'in') {
        const buffer = Buffer.from(String(message.d ?? ''), 'base64');
        ssh.write(buffer);
      } else if (message?.t === 'resize') {
        ssh.resize(Number(message.rows), Number(message.cols));
      } else if (message?.t === 'ping') {
        send({ t: 'pong' });
      }
    });

    ws.onClose(() => {
      liveTunnels.delete(tunnel);
      consents.cancel(session.id, 'tunnel closed');
      ssh.close();
      const current = registry.get(session.id);
      if (current && current.status !== 'failed') {
        registry.setStatus(session.id, 'failed', { error: { code: 'closed', message: 'SSH 连接已断开' } });
      }
    });
  }

  function encodeFromParts(name, args) {
    let out = name.length + '.' + name;
    for (const arg of args) {
      const text = String(arg);
      out += ',' + [...text].length + '.' + text;
    }
    return out + ';';
  }

  // --------------------------------------------------------------- lifecycle

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });
  context.logger.info('miniapp.runtime.listening');

  let disposal = null;
  const dispose = () => {
    if (disposal) return disposal;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    disposal = (async () => {
      consents.cancelAll();
      // Close live tunnels and SSE first so nothing holds the listener open.
      for (const tunnel of [...liveTunnels]) {
        try {
          tunnel.close();
        } catch {
          // ignore
        }
      }
      liveTunnels.clear();
      for (const response of [...sseClients]) {
        try {
          response.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      await Promise.allSettled([registry.closeAll()]);
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          // Do not let lingering keep-alive sockets hold the close past the budget.
          server.closeAllConnections?.();
          resolve(undefined);
        }, 800);
        timer.unref?.();
        server.close(() => {
          clearTimeout(timer);
          resolve(undefined);
        });
        server.closeIdleConnections?.();
      });
    })();
    return disposal;
  };
  const onAbort = () => {
    void dispose().catch(() => undefined);
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

// ------------------------------------------------------------------ utilities

/**
 * Decide which RDP engine a session uses.
 *
 * Precedence: an explicit request (the "switch engine and retry" button on the
 * page) > the host record > the application setting. The host record matters
 * because a machine that cannot be reached by the built-in engine should keep
 * its fallback without changing the default for every other host.
 *
 * @param {{ rdpEngine?: string }} host
 * @param {{ rdpEngine?: string }} settings
 * @param {string | undefined} requested
 * @returns {'wasm' | 'guacd'}
 */
function resolveRdpEngine(host, settings, requested) {
  for (const candidate of [requested, host?.rdpEngine, settings?.rdpEngine]) {
    if (candidate === 'wasm' || candidate === 'guacd') return candidate;
  }
  return 'wasm';
}

/**
 * Compressed variants of the static payload, keyed by path + encoding. Without
 * this the RDP engine would ship 5.1 MB uncompressed on every load (measured:
 * 1.26 MB brotli). Module scope because the compression helpers below are
 * module-level functions.
 * @type {Map<string, Buffer>}
 */
const encodedCache = new Map();

/** File types worth compressing: text-shaped payloads plus the wasm binary. */
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.wasm']);

/**
 * Long-lived caching is only safe for the vendored binaries; everything else
 * stays revalidated so a redeploy is picked up without a hard reload.
 */
const STATIC_CACHE_CONTROL = {
  '.wasm': 'public, max-age=604800',
};

/**
 * Negotiate a content-encoding from the request's Accept-Encoding.
 * Only br and gzip are considered: an identity body is always correct, so an
 * unknown or missing header simply gets the raw bytes.
 * @param {string | string[] | undefined} header
 * @param {string} ext
 * @returns {'br' | 'gzip' | null}
 */
function pickEncoding(header, ext) {
  if (!COMPRESSIBLE.has(ext)) return null;
  const value = Array.isArray(header) ? header.join(',') : String(header ?? '');
  if (!value) return null;
  const quality = {};
  for (const part of value.split(',')) {
    const [name, ...params] = part.trim().split(';');
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    quality[name.trim().toLowerCase()] = q ? Number(q.slice(2)) : 1;
  }
  if (quality.br > 0) return 'br';
  if (quality.gzip > 0) return 'gzip';
  return null;
}

/**
 * Compress one cached static entry (once per path+encoding).
 * Brotli quality 5 on a 5 MB wasm keeps the first request fast; quality 11
 * saves ~30 KB more but takes seconds of blocking CPU, which would stall every
 * other request in this single-process gateway.
 * @param {{ body: Buffer, ext: string }} file
 * @param {'br' | 'gzip'} encoding
 */
function encodeStatic(file, encoding) {
  const key = encoding + ':' + (/** @type {any} */ (file).path ?? file.body.length);
  const cached = encodedCache.get(key);
  if (cached) return cached;
  const body =
    encoding === 'br'
      ? brotliCompressSync(file.body, {
          params: {
            [zlibConstants.BROTLI_PARAM_QUALITY]: file.body.length > 262144 ? 5 : 9,
            [zlibConstants.BROTLI_PARAM_SIZE_HINT]: file.body.length,
          },
        })
      : gzipSync(file.body, { level: 6 });
  encodedCache.set(key, body);
  return body;
}

function clampSize(value, min, max, fallback = min) {
  const number = Number(value);
  // 0/negative/absent means "the caller has no preference": use the default,
  // otherwise a page that has not measured itself yet would shrink the desktop.
  if (!Number.isFinite(number) || number <= 0) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  response.end(body);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 5 * 1024 * 1024) throw new Error('payload too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('invalid JSON body');
  }
}

/**
 * Minimal RFC 6455 server channel: text frames out, masked frames in,
 * ping/pong, and a close handshake.
 */
function createWsChannel(socket, head) {
  let buffer = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
  let closed = false;
  /** @type {((text: string) => void) | null} */
  let messageHandler = null;
  /** @type {((chunk: Buffer) => void) | null} */
  let binaryHandler = null;
  /** @type {(() => void) | null} */
  let closeHandler = null;

  /**
   * Write one unmasked server frame.
   *
   * Both opcodes live here because the tunnel carries two very different
   * payloads: SSH/RDP speak text (0x1, UTF-8 JSON / Guacamole instructions),
   * while RFB is a binary protocol (0x2). Decoding either one as UTF-8 corrupts
   * it silently - VNC shows that corruption as a garbled picture, not an error.
   * @param {number} opcode
   * @param {Buffer} payload
   */
  function frame(opcode, payload) {
    if (closed || socket.destroyed) return;
    const length = payload.length;
    /** @type {Buffer} */
    let header;
    if (length < 126) header = Buffer.from([0x80 | opcode, length]);
    else if (length < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(length), 2);
    }
    socket.write(Buffer.concat([header, payload]));
  }

  /** @param {string} text */
  function send(text) {
    frame(0x1, Buffer.from(text, 'utf8'));
  }

  /** @param {Buffer} payload */
  function sendBinary(payload) {
    frame(0x2, payload);
  }

  function close() {
    if (closed) return;
    closed = true;
    try {
      socket.end(Buffer.from([0x88, 0x00]));
    } catch {
      // ignore
    }
    setTimeout(() => socket.destroy(), 250).unref?.();
  }

  function decode() {
    for (;;) {
      if (buffer.length < 2) return;
      const opcode = buffer[0] & 0x0f;
      const masked = (buffer[1] & 0x80) === 0x80;
      let length = buffer[1] & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        length = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }
      let mask = null;
      if (masked) {
        if (buffer.length < offset + 4) return;
        mask = buffer.subarray(offset, offset + 4);
        offset += 4;
      }
      if (buffer.length < offset + length) return;
      const payload = Buffer.from(buffer.subarray(offset, offset + length));
      buffer = buffer.subarray(offset + length);
      if (mask) for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];

      if (opcode === 0x8) {
        closeHandler?.();
        close();
        return;
      }
      if (opcode === 0x9) {
        if (!closed && !socket.destroyed) socket.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload]));
        continue;
      }
      if (opcode === 0xa) continue;
      if (opcode === 0x1) messageHandler?.(payload.toString('utf8'));
      else if (opcode === 0x2) binaryHandler?.(payload);
    }
  }

  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    decode();
  });
  socket.on('close', () => {
    closed = true;
    closeHandler?.();
  });
  socket.on('error', () => {
    closed = true;
    closeHandler?.();
  });

  if (buffer.length) decode();

  return {
    send,
    sendBinary,
    close,
    get closed() {
      return closed;
    },
    onMessage(handler) {
      messageHandler = handler;
    },
    onBinary(handler) {
      binaryHandler = handler;
    },
    onClose(handler) {
      closeHandler = handler;
    },
  };
}
