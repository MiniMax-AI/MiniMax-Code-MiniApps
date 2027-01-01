/**
 * minds-api.mjs — transport to the operator's own HelloMinds platform.
 *
 * Two transports are supported and resolved at runtime:
 *   operator — the operator key read from the platform's own environment file,
 *              sent as `x-operator-key` against /operator/v1;
 *   builder  — a Builder API key held only in the Mini App's dataDir, sent as
 *              `X-Api-Key` against /v1.
 *
 * Credentials never leave this module: the Client only ever sees a transport
 * description and a key fingerprint.
 */

import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const OPERATOR_DEFAULT_BASE = 'http://127.0.0.1:3099';
const BUILDER_DEFAULT_BASE = 'https://api.build.hellominds.ai';
const REQUEST_TIMEOUT_MS = 20000;

export function fingerprint(secret) {
  if (!secret) return null;
  return createHash('sha256').update(secret).digest('hex').slice(0, 12);
}

export function validateBase(raw) {
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(String(raw));
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.search || parsed.hash) return null;
  const path = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${path}`;
}

/** Read HELLOMINDS_OPERATOR_KEY out of a .env file. The value is never logged. */
export async function readOperatorKey(envPath) {
  if (typeof envPath !== 'string' || !envPath.trim()) return null;
  try {
    const text = await readFile(envPath.trim(), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq < 1) continue;
      if (trimmed.slice(0, eq).trim() !== 'HELLOMINDS_OPERATOR_KEY') continue;
      let value = trimmed.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (value) return value;
    }
  } catch {
    return null;
  }
  return null;
}

export function createMindsApi({ getSettings }) {
  let active = null;

  async function candidates() {
    const settings = await getSettings();
    const mode = settings.mode || 'auto';
    const explicitBase = validateBase(settings.baseUrl);
    const list = [];
    if (mode === 'operator' || mode === 'auto') {
      const key = await readOperatorKey(settings.operatorEnvPath);
      if (key) {
        list.push({
          mode: 'operator',
          base: explicitBase || OPERATOR_DEFAULT_BASE,
          prefix: '/operator/v1',
          headers: { 'x-operator-key': key },
          source: 'operator key from platform environment file',
          key,
        });
      }
    }
    if (mode === 'builder' || mode === 'auto') {
      if (settings.builderKey) {
        list.push({
          mode: 'builder',
          base: explicitBase || BUILDER_DEFAULT_BASE,
          prefix: '/v1',
          headers: { 'X-Api-Key': settings.builderKey },
          source: 'Builder API key stored in the Mini App data directory',
          key: settings.builderKey,
        });
      }
    }
    return list;
  }

  async function resolve() {
    if (active) return active;
    const options = await candidates();
    if (!options.length) {
      return { mode: 'none', base: null, prefix: null, headers: {}, source: 'no credential configured', key: null };
    }
    for (const option of options) {
      const probe = await rawRequest(option, 'GET', `${option.prefix}/status`, null).catch(() => null);
      if (probe && probe.status < 500) {
        active = option;
        return option;
      }
    }
    active = options[0];
    return active;
  }

  async function rawRequest(transport, method, path, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const url = `${transport.base}${path}`;
      const init = {
        method,
        headers: { accept: 'application/json', ...transport.headers },
        signal: controller.signal,
      };
      if (body !== undefined && body !== null) {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      const response = await fetch(url, init);
      const text = await response.text();
      let json;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = undefined;
      }
      return { status: response.status, ok: response.ok, json, text };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Request against the resolved transport; `path` is relative to its prefix. */
  async function request(method, path, { body, query } = {}) {
    const transport = await resolve();
    if (!transport.base) {
      const error = new Error('no credential configured');
      error.code = 'no_credential';
      throw error;
    }
    let fullPath = `${transport.prefix}${path}`;
    if (query && Object.keys(query).length) {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null || value === '') continue;
        params.set(key, String(value));
      }
      const qs = params.toString();
      if (qs) fullPath += `?${qs}`;
    }
    return rawRequest(transport, method, fullPath, body);
  }

  /** Raw console path: restricted to the active transport prefix and safe methods. */
  async function raw(method, path, body) {
    const transport = await resolve();
    if (!transport.base) {
      const error = new Error('no credential configured');
      error.code = 'no_credential';
      throw error;
    }
    const clean = String(path || '').trim();
    if (!clean.startsWith('/')) {
      const error = new Error('path must start with /');
      error.code = 'invalid_path';
      throw error;
    }
    if (!clean.startsWith(`${transport.prefix}/`) && clean !== transport.prefix) {
      const error = new Error(`path must start with ${transport.prefix}`);
      error.code = 'invalid_path';
      throw error;
    }
    if (/\s/.test(clean) || clean.includes('..')) {
      const error = new Error('path contains unsupported characters');
      error.code = 'invalid_path';
      throw error;
    }
    return rawRequest(transport, method, clean, body);
  }

  function describe() {
    if (!active) {
      return { mode: 'none', base: null, configured: false, source: 'no credential configured', fingerprint: null };
    }
    return {
      mode: active.mode,
      base: active.base,
      prefix: active.prefix,
      configured: true,
      source: active.source,
      fingerprint: fingerprint(active.key),
    };
  }

  function invalidate() {
    active = null;
  }

  return { request, raw, resolve, describe, invalidate };
}
