// context.dataDir 配置持久化（Sidecar / 外部模式切换、令牌脱敏）。
import { readFileSync, writeFileSync, mkdirSync, chmodSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';

const DEFAULT_CONFIG = Object.freeze({
  mode: 'sidecar',
  binaryPath: '',
  ffmpegPath: '',
  renderToolsDir: '',
  desktopToken: '',
  remote: {
    baseUrl: '',
    authMode: 'none', // none | auth | token
    username: '',
    appPassword: '',
    token: '',
  },
});

const SECRET_FIELDS = ['desktopToken', 'remote.appPassword', 'remote.token'];
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// remote.baseUrl 的 SSRF 拦截：链路本地（含云元数据 169.254.0.0/16）一律拒绝。
// 127.0.0.1 是模式 B「本机常驻服务」的合法目标，不拦。
function isForbiddenRemoteBase(base) {
  if (typeof base !== 'string' || !base) return false;
  try {
    const u = new URL(base);
    if (!['http:', 'https:'].includes(u.protocol)) return true;
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (/^169\.254\./.test(h)) return true;
    if (/^metadata\.google\.(internal|com)$/.test(h) || h.endsWith('.metadata.google.internal')) return true;
    if (/^metadata\.azure\.com$/.test(h)) return true;
    return false;
  } catch {
    return true;
  }
}

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

// 只接受 DEFAULT_CONFIG 声明过的字段；拒绝原型污染键与未知字段（BUG-03）。
function merge(base, patch) {
  const out = clone(base);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return out;
  for (const [k, v] of Object.entries(patch)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    if (!Object.prototype.hasOwnProperty.call(base, k)) continue;
    if (v && typeof v === 'object' && !Array.isArray(v) &&
        out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
      out[k] = merge(out[k], v);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

export function createConfigStore(dataDir) {
  const file = join(dataDir, 'miniapp-config.json');
  let cache = clone(DEFAULT_CONFIG);
  try {
    mkdirSync(dataDir, { recursive: true });
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      cache = merge(DEFAULT_CONFIG, parsed);
    }
  } catch {
    cache = clone(DEFAULT_CONFIG);
  }
  cache = merge(DEFAULT_CONFIG, cache);

  function persist() {
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(cache, null, 2), 'utf8');
      try { chmodSync(file, 0o600); } catch { /* no-op on Windows */ }
    } catch {
      return false;
    }
    return true;
  }
  if (!existsSync(file)) persist();

  return {
    file,
    get() {
      const view = clone(cache);
      for (const field of SECRET_FIELDS) {
        const parts = field.split('.');
        const last = parts.pop();
        const parent = parts.reduce((o, k) => (o ? o[k] : undefined), view);
        if (parent && parent[last]) {
          parent['has' + last[0].toUpperCase() + last.slice(1)] = true;
          parent[last] = '';
        }
      }
      return view;
    },
    secrets() {
      return clone(cache);
    },
    update(patch) {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return false;
      if (patch.remote && typeof patch.remote === 'object' &&
          isForbiddenRemoteBase(patch.remote.baseUrl)) return false;
      const safe = { ...patch };
      delete safe.binaryPath;
      delete safe.cliPath;
      cache = merge(cache, safe);
      return persist();
    },
    raw() {
      return clone(cache);
    },
  };
}
