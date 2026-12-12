// @ts-check
/**
 * Application level settings. The guacd endpoint lives here, never in the host
 * inventory: it is infrastructure shared by every RDP host.
 */

import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

const SCHEMA_VERSION = 1;
const HOST_PATTERN = /^(?:(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*)$/;
const DEFAULTS = {
  // Which RDP engine new sessions use. 'wasm' runs the RDP stack inside the
  // page (no external process, works on a fresh machine); 'guacd' is the
  // fallback for hosts the built-in engine cannot reach.
  rdpEngine: 'wasm',
  // guacd is the FALLBACK engine only. Its default is the conventional local
  // endpoint (guacd listens on 127.0.0.1:4822 when it runs on this machine)
  // rather than a hard-coded address on somebody else's LAN: a default that
  // points at another host makes a fresh install look broken on any other
  // network.
  guacdHost: '127.0.0.1',
  guacdPort: 4822,
  // RDP geometry requested for new sessions; the page overrides it with its own size.
  rdpWidth: 1280,
  rdpHeight: 800,
  rdpColorDepth: 24,
  // Measured against the real guacd 1.6.0 + FreeRDP 2.11 + xrdp chain: "display-update"
  // accepts the size instruction and never resizes, while "reconnect" re-negotiates
  // and really changes the desktop geometry. Default to the one that works.
  rdpResizeMethod: 'reconnect',
  // Auto-reconnect backoff. Tunable because the right cadence depends on the
  // link: a flaky Wi-Fi wants patience, a local network wants quick retries.
  reconnectBaseDelayMs: 1000,
  reconnectMaxDelayMs: 30000,
  reconnectMaxAttempts: 6,
};

/**
 * @param {{ dataDir: string }} options
 */
export function createConfig({ dataDir }) {
  const file = join(dataDir, 'settings.json');
  /** @type {any} */
  let settings = null;
  let chain = Promise.resolve();

  async function load() {
    if (settings) return settings;
    try {
      const raw = await readFile(file, 'utf8');
      settings = { ...DEFAULTS, ...JSON.parse(raw) };
    } catch (error) {
      if (error && /** @type {any} */ (error).code === 'ENOENT') settings = { ...DEFAULTS };
      else throw error;
    }
    return settings;
  }

  async function flush(next) {
    await mkdir(dataDir, { recursive: true });
    const temp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
    await writeFile(temp, JSON.stringify(next, null, 2), 'utf8');
    await rename(temp, file);
    settings = next;
  }

  return {
    async get() {
      return { ...(await load()) };
    },

    async update(patch) {
      const current = await load();
      /** @type {string[]} */
      const errors = [];
      const next = { ...current };

      if (patch.rdpEngine !== undefined) {
        const engine = String(patch.rdpEngine);
        if (!['wasm', 'guacd'].includes(engine)) errors.push('rdpEngine 必须是 wasm 或 guacd');
        else next.rdpEngine = engine;
      }
      if (patch.guacdHost !== undefined) {
        const host = String(patch.guacdHost).trim();
        if (!HOST_PATTERN.test(host) || host.length > 253) errors.push('guacdHost 必须是主机名或 IP');
        else next.guacdHost = host;
      }
      if (patch.guacdPort !== undefined) {
        const port = Number(patch.guacdPort);
        if (!Number.isInteger(port) || port < 1 || port > 65535) errors.push('guacdPort 必须是 1-65535 的整数');
        else next.guacdPort = port;
      }
      for (const key of ['rdpWidth', 'rdpHeight']) {
        if (patch[key] !== undefined) {
          const value = Number(patch[key]);
          if (!Number.isInteger(value) || value < 320 || value > 4096) errors.push(key + ' 必须在 320-4096 之间');
          else next[key] = value;
        }
      }
      if (patch.rdpColorDepth !== undefined) {
        const depth = Number(patch.rdpColorDepth);
        if (![8, 16, 24, 32].includes(depth)) errors.push('rdpColorDepth 必须是 8/16/24/32');
        else next.rdpColorDepth = depth;
      }
      if (patch.reconnectBaseDelayMs !== undefined) {
        const value = Number(patch.reconnectBaseDelayMs);
        if (!Number.isInteger(value) || value < 200 || value > 60000) errors.push('reconnectBaseDelayMs 必须在 200-60000 之间');
        else next.reconnectBaseDelayMs = value;
      }
      if (patch.reconnectMaxDelayMs !== undefined) {
        const value = Number(patch.reconnectMaxDelayMs);
        if (!Number.isInteger(value) || value < 1000 || value > 600000) errors.push('reconnectMaxDelayMs 必须在 1000-600000 之间');
        else next.reconnectMaxDelayMs = value;
      }
      if (patch.reconnectMaxAttempts !== undefined) {
        const value = Number(patch.reconnectMaxAttempts);
        if (!Number.isInteger(value) || value < 1 || value > 20) errors.push('reconnectMaxAttempts 必须在 1-20 之间');
        else next.reconnectMaxAttempts = value;
      }
      if (patch.rdpResizeMethod !== undefined) {
        const method = String(patch.rdpResizeMethod);
        if (!['display-update', 'reconnect'].includes(method)) errors.push('rdpResizeMethod 必须是 display-update 或 reconnect');
        else next.rdpResizeMethod = method;
      }

      if (errors.length) {
        const error = new Error('invalid settings');
        /** @type {any} */ (error).errors = errors;
        throw error;
      }

      const next2 = next;
      const run = chain.then(() => flush(next2), () => flush(next2));
      chain = run.then(() => undefined, () => undefined);
      await run;
      return { ...next2 };
    },
  };
}

export { DEFAULTS as CONFIG_DEFAULTS };
