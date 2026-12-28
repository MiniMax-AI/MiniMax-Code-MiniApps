// Strict local profile reader, backup validation, and versioned authenticated transport.
import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const YAML = require('./vendor/yaml/dist/index.js');

export const FILES = ['config.yaml', 'mcp.json', 'AGENTS.md'];
export const MAX = 4 * 1024 * 1024;
const AAD = Buffer.from('OrangeNekoo/config-manager/1/AES-256-GCM', 'utf8');
const MODEL_FIELDS = new Set(['name', 'enabled', 'limit', 'modalities', 'attachment', 'reasoning', 'thinking',
  'contextWindowOptions', 'options', 'contextWindowOptionHints', 'contextWindowOptionBadges']);
const PREFS = {
  defaultModel: 'pref.defaultModel',
  defaultModelThinking: 'pref.defaultModelThinking',
  defaultModelVariant: 'pref.defaultModelVariant',
};
const SERVICE_FIELDS = new Set(['command', 'type', 'args', 'enabled', 'env', 'headers', 'url', 'description', 'timeout']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor', '<<']);
const SENSITIVE_HEADER = /cookie|oauth|refresh.?token|session.?token/i;
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

export class Invalid extends Error {
  constructor(code = 'err.invalidConfig', args = []) {
    super(code);
    this.name = 'Invalid';
    this.code = code;
    this.args = args;
  }
}

export function need(ok, code = 'err.invalidConfig', args = []) {
  if (!ok) throw new Invalid(code, args);
}

function isPlain(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function strictJson(text) {
  let i = 0;
  const n = text.length;
  const bad = () => { throw new Invalid(); };
  const ws = () => { while (i < n && (text[i] === ' ' || text[i] === '\t' || text[i] === '\n' || text[i] === '\r')) i += 1; };
  function str() {
    if (text[i] !== '"') bad();
    i += 1;
    let out = '';
    while (i < n) {
      const c = text[i];
      i += 1;
      if (c === '"') return out;
      if (c === '\\') {
        if (i >= n) bad();
        const e = text[i];
        i += 1;
        if (e === '"' || e === '\\' || e === '/') out += e;
        else if (e === 'b') out += '\b';
        else if (e === 'f') out += '\f';
        else if (e === 'n') out += '\n';
        else if (e === 'r') out += '\r';
        else if (e === 't') out += '\t';
        else if (e === 'u') {
          const hex = text.slice(i, i + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) bad();
          i += 4;
          out += String.fromCharCode(parseInt(hex, 16));
        } else bad();
      } else {
        if (c < ' ') bad();
        out += c;
      }
    }
    return bad();
  }
  function num() {
    const start = i;
    if (text[i] === '-') i += 1;
    if (text[i] === '0') i += 1;
    else if (text[i] >= '1' && text[i] <= '9') {
      while (text[i] >= '0' && text[i] <= '9') i += 1;
    } else bad();
    if (text[i] === '.') {
      i += 1;
      if (!(text[i] >= '0' && text[i] <= '9')) bad();
      while (text[i] >= '0' && text[i] <= '9') i += 1;
    }
    if (text[i] === 'e' || text[i] === 'E') {
      i += 1;
      if (text[i] === '+' || text[i] === '-') i += 1;
      if (!(text[i] >= '0' && text[i] <= '9')) bad();
      while (text[i] >= '0' && text[i] <= '9') i += 1;
    }
    const v = Number(text.slice(start, i));
    if (!Number.isFinite(v)) bad();
    return v;
  }
  function value(depth) {
    if (depth > 200) bad();
    ws();
    const c = text[i];
    if (c === '"') return str();
    if (c === '{') {
      i += 1; ws();
      const obj = {};
      if (text[i] === '}') { i += 1; return obj; }
      for (;;) {
        ws();
        const k = str();
        if (has(obj, k) || FORBIDDEN_KEYS.has(k)) bad();
        ws();
        if (text[i] !== ':') bad();
        i += 1;
        obj[k] = value(depth + 1);
        ws();
        if (text[i] === ',') { i += 1; continue; }
        if (text[i] === '}') { i += 1; return obj; }
        bad();
      }
    }
    if (c === '[') {
      i += 1; ws();
      const arr = [];
      if (text[i] === ']') { i += 1; return arr; }
      for (;;) {
        arr.push(value(depth + 1));
        ws();
        if (text[i] === ',') { i += 1; continue; }
        if (text[i] === ']') { i += 1; return arr; }
        bad();
      }
    }
    if (text.slice(i, i + 4) === 'true') { i += 4; return true; }
    if (text.slice(i, i + 5) === 'false') { i += 5; return false; }
    if (text.slice(i, i + 4) === 'null') { i += 4; return null; }
    return num();
  }
  const out = value(0);
  ws();
  if (i !== n) bad();
  return out;
}

function decodeText(raw, stripBom = true) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(raw); }
  catch { throw new Invalid(); }
  if (stripBom && text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text;
}

function strictYaml(raw) {
  const text = decodeText(raw);
  need(!text.includes('\u0000'));
  let doc;
  try {
    doc = YAML.parseDocument(text, { schema: 'core', merge: false, uniqueKeys: true, prettyErrors: false });
  } catch { throw new Invalid(); }
  need(doc.errors.length === 0 && doc.warnings.length === 0);
  let aliasCount = 0;
  let nodeBudget = 100000;
  const active = new Set();
  function convert(node, depth = 0) {
    if (!node || depth > 200 || --nodeBudget < 0) throw new Invalid();
    if (YAML.isAlias(node)) {
      aliasCount += 1;
      need(aliasCount <= 200);
      let target;
      try { target = node.resolve(doc); } catch { throw new Invalid(); }
      if (!target || active.has(target)) throw new Invalid();
      active.add(target);
      try { return convert(target, depth + 1); } finally { active.delete(target); }
    }
    if (YAML.isMap(node)) {
      const out = {};
      for (const pair of node.items) {
        if (!pair || !pair.key || !YAML.isScalar(pair.key)) throw new Invalid();
        if (pair.key.tag && pair.key.tag !== 'tag:yaml.org,2002:str') throw new Invalid();
        if (typeof pair.key.value !== 'string') throw new Invalid();
        const key = pair.key.value;
        need(!has(out, key) && !FORBIDDEN_KEYS.has(key));
        out[key] = convert(pair.value, depth + 1);
      }
      return out;
    }
    if (YAML.isSeq(node)) return node.items.map(item => convert(item, depth + 1));
    if (YAML.isScalar(node)) {
      if (node.tag && !/^tag:yaml\.org,2002:(str|int|float|bool|null)$/.test(node.tag)) throw new Invalid();
      const v = node.value;
      if (typeof v === 'number') need(Number.isFinite(v));
      if (v !== null && typeof v === 'object') throw new Invalid();
      return v;
    }
    throw new Invalid();
  }
  const value = convert(doc.contents);
  need(isPlain(value));
  return value;
}

export function parse(raw, kind) {
  const text = decodeText(raw);
  if (kind === FILES[2]) return text;
  if (kind === FILES[0]) return strictYaml(raw);
  let val;
  try { val = strictJson(text); } catch { throw new Invalid(); }
  need(isPlain(val));
  return val;
}

export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  if (typeof a === 'object') {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every(k => has(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

export async function readfile(path, limit = MAX) {
  const st = await lstat(path);
  need(st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && st.size <= limit, 'err.unreadableFile');
  const fh = await open(path, 'r');
  try {
    const fst = await fh.stat();
    need(fst.ino === st.ino && fst.dev === st.dev, 'err.unreadableFile');
    const buf = Buffer.alloc(limit + 1);
    const { bytesRead } = await fh.read(buf, 0, limit + 1, 0);
    need(bytesRead <= limit, 'err.unreadableFile');
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

export function short(s, n = 240) {
  return typeof s === 'string' && s.length > 0 && s.length <= n && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s);
}

export function ident(s) {
  return short(s) && !/[:?&#@\\=]/.test(s) && !/(?:sk-|bearer |token=)/i.test(s);
}

export function endpoint(s) {
  need(short(s, 2048));
  let u;
  try { u = new URL(s); } catch { throw new Invalid(); }
  need((u.protocol === 'http:' || u.protocol === 'https:') && u.hostname && !u.username && !u.password && !u.hash && !u.search && !s.includes('\\'));
  return u;
}

export function safeUrl(s) {
  const u = endpoint(s);
  return /^(?:\/(?:v[0-9]+(?:beta)?|api|openai|compatible-mode|anthropic|api\/v[0-9]+|openai\/v[0-9]+)\/?|\/?)$/.test(u.pathname);
}

function subset(d, fields) {
  need(isPlain(d));
  const out = {};
  for (const [k, v] of Object.entries(d)) if (fields.has(k)) out[k] = v;
  return out;
}

export function modelInfo(m) {
  const out = subset(m, MODEL_FIELDS);
  for (const [k, v0] of Object.entries({ ...out })) {
    let v = v0;
    if (k === 'name') need(short(v));
    else if (k === 'enabled' || k === 'attachment' || k === 'reasoning') need(typeof v === 'boolean');
    else if (k === 'limit') {
      v = subset(v, new Set(['context', 'output']));
      need(Object.values(v).every(i => Number.isInteger(i) && i > 0 && i <= 100000000));
      out[k] = v;
    } else if (k === 'modalities') {
      v = subset(v, new Set(['input', 'output']));
      need(Object.values(v).every(a => Array.isArray(a) && a.every(ident)));
      out[k] = v;
    } else if (k === 'thinking') {
      out[k] = subset(v, new Set(['effortOptions', 'defaultEffort', 'mode', 'default_value']));
    } else if (k === 'options') {
      out[k] = subset(v, new Set(['reasoningSummary']));
    } else if (k === 'contextWindowOptions') {
      if (!(Array.isArray(v) && v.every(x => Number.isInteger(x)))) delete out[k];
    } else delete out[k];
  }
  for (const k of ['thinking', 'options']) {
    if (!(k in out)) continue;
    for (const [field, v] of Object.entries({ ...out[k] })) {
      if (field === 'effortOptions') {
        if (!(Array.isArray(v) && v.every(ident))) delete out[k][field];
      } else if (!(ident(v) || typeof v === 'boolean')) delete out[k][field];
    }
  }
  return out;
}

export function provider(p) {
  const out = subset(p, new Set(['kind', 'name', 'enabled', 'api', 'models', 'options']));
  need(short(out.api) && isPlain(out.models) && Object.keys(out.models).length > 0);
  for (const k of ['kind', 'name']) if (k in out) need(short(out[k]));
  if ('enabled' in out) need(typeof out.enabled === 'boolean');
  const opt = subset(out.options, new Set(['apiKey', 'baseURL', 'authMode']));
  endpoint(opt.baseURL);
  if ('apiKey' in opt && !short(opt.apiKey, 16384)) delete opt.apiKey;
  if ('authMode' in opt) need(ident(opt.authMode));
  out.options = opt;
  need(Object.keys(out.models).every(ident));
  const models = {};
  for (const [k, v] of Object.entries(out.models)) models[k] = modelInfo(v);
  out.models = models;
  return out;
}

export function service(p) {
  need(isPlain(p) && !p.builtin);
  const out = subset(p, SERVICE_FIELDS);
  if (out.type === 'stdio') {
    need(short(out.command, 4096) && !('url' in out) && !('headers' in out));
    need((out.args === undefined || Array.isArray(out.args)) && (out.args ?? []).every(x => typeof x === 'string' && x.length < 65536));
  } else {
    need(['sse', 'http', 'streamable-http'].includes(out.type) && !('command' in out) && !('args' in out) && !('env' in out));
    endpoint(out.url);
  }
  for (const k of ['headers', 'env']) {
    const obj = out[k] ?? {};
    need(isPlain(obj) && Object.entries(obj).every(([n, v]) => short(n) && typeof v === 'string' && v.length < 65536));
    need(!Object.keys(obj).some(n => SENSITIVE_HEADER.test(n)));
  }
  if ('enabled' in out) need(typeof out.enabled === 'boolean');
  if ('description' in out) need(typeof out.description === 'string');
  if ('timeout' in out) need(Number.isInteger(out.timeout) && out.timeout > 0);
  return out;
}

export function pref(k, v) {
  need(k in PREFS);
  if (k === 'defaultModelThinking') {
    need(isPlain(v) && ident(v.effort));
    return { effort: v.effort };
  }
  if (k === 'defaultModel') need(short(v) && !v.includes('://') && v.split(':').every(ident));
  else need(ident(v));
  return v;
}

export async function scan(root) {
  need(typeof root === 'string' && root.length > 0, 'err.profileUnknown');
  const s = { root, raw: {}, docs: {}, bad: new Set(), notices: [], data: {} };
  const digest = createHash('sha256');
  for (const name of FILES) {
    digest.update(name);
    try {
      const raw = await readfile(join(root, name));
      digest.update(createHash('sha256').update(raw).digest());
      const doc = parse(raw, name);
      if (name === FILES[1] && has(doc, 'mcpServers')) need(isPlain(doc.mcpServers));
      if (name === FILES[0]) need(isPlain(doc.custom_provider ?? {}));
      s.raw[name] = raw;
      s.docs[name] = doc;
    } catch (e) {
      if (e && e.code === 'ENOENT') s.notices.push({ key: 'notice.missing', args: [name] });
      else {
        digest.update('!');
        s.bad.add(name);
        s.notices.push({ key: 'notice.unreadable', args: [name] });
      }
    }
  }
  s.revision = digest.digest('hex');
  const cfg = s.docs[FILES[0]] ?? {};
  const sources = [
    ['providers', cfg.custom_provider ?? {}, provider],
    ['servers', (s.docs[FILES[1]] ?? {}).mcpServers ?? {}, service],
  ];
  for (const [group, source, fn] of sources) {
    let count = 0;
    for (const [k, v] of Object.entries(source)) {
      try {
        need(ident(k));
        s.data[group] ??= {};
        s.data[group][k] = fn(v);
      } catch { count += 1; }
    }
    if (count) s.notices.push({ key: group === 'providers' ? 'notice.providersSkipped' : 'notice.serversSkipped', args: [String(count)] });
  }
  for (const k of Object.keys(PREFS)) {
    if (!has(cfg, k)) continue;
    try {
      s.data.prefs ??= {};
      s.data.prefs[k] = pref(k, cfg[k]);
    } catch { s.notices.push({ key: 'notice.prefBad', args: [{ key: PREFS[k] }] }); }
  }
  const rules = s.docs[FILES[2]] ?? '';
  if (rules.trim()) s.data.rules = rules;
  else if (FILES[2] in s.docs) s.notices.push({ key: 'notice.rulesEmpty' });
  return s;
}

export function secretsIn(data) {
  const vals = [];
  for (const p of Object.values(data.providers ?? {})) vals.push(p.options?.apiKey ?? '');
  for (const srv of Object.values(data.servers ?? {})) {
    for (const field of ['headers', 'env']) {
      for (const [name, value] of Object.entries(srv[field] ?? {})) {
        if (/token|auth|key|password|secret/i.test(name)) vals.push(value, value.split(' ').at(-1));
      }
    }
  }
  return [...new Set(vals.filter(Boolean))];
}

export function contains(value, hidden) {
  if (!hidden.length) return false;
  if (isPlain(value)) return Object.entries(value).some(([k, v]) => contains(k, hidden) || contains(v, hidden));
  if (Array.isArray(value)) return value.some(x => contains(x, hidden));
  return typeof value === 'string' && hidden.some(secret => value.includes(secret));
}

export function dump(x) {
  return Buffer.from(JSON.stringify(x), 'utf8');
}

export function rows(data) {
  const out = [];
  const hidden = secretsIn(data);
  const add = (pair, group, label, detail, secret = false, parent = null) => {
    const id = createHash('sha256').update(dump(pair)).digest('hex').slice(0, 24);
    if (contains(label, hidden)) label = { key: 'detail.hiddenName' };
    if (contains(detail, hidden)) detail = { key: 'detail.hiddenInfo' };
    const meta = { id, group, label, detail, sensitive: secret };
    if (parent) meta.requires = parent;
    out.push([meta, pair]);
    return id;
  };
  for (const [k, p] of Object.entries(data.providers ?? {})) {
    const opt = p.options;
    const pub = structuredClone(p); delete pub.options.apiKey;
    const priv = !safeUrl(opt.baseURL) || contains([k, pub], hidden);
    const parent = add(['providers', k], 'providers',
      k, { key: 'detail.models', args: [String(Object.keys(p.models).length)] }, priv);
    for (const mid of Object.keys(p.models)) {
      add(['models', [k, mid]], 'models', mid, k, priv, parent);
    }
    if (opt.apiKey) add(['keys', k], 'keys', k, { key: 'detail.key' }, true, parent);
  }
  for (const [k, v] of Object.entries(data.prefs ?? {})) {
    add(['prefs', k], 'prefs', { key: PREFS[k] }, { key: 'detail.pref' }, contains(v, hidden));
  }
  for (const [k, v] of Object.entries(data.servers ?? {})) {
    add(['servers', k], 'servers', k, { key: 'detail.server', args: [v.type] }, true);
  }
  if ('rules' in data) add(['rules', null], 'rules', 'AGENTS.md', { key: 'detail.rules' }, true);
  return out;
}

export function items(snapshot) {
  return rows(snapshot.data).map(([m]) => m);
}

function samePair(a, b) {
  return a[0] === b[0] && JSON.stringify(a[1]) === JSON.stringify(b[1]);
}

export function choose(data, ids) {
  const table = rows(data);
  need(Array.isArray(ids) && ids.length > 0 && ids.every(i => typeof i === 'string') && new Set(ids).size === ids.length,
    'err.selectValid');
  const chosen = table.filter(([m]) => ids.includes(m.id)).map(([, p]) => p);
  need(chosen.length === ids.length, 'err.selectionStale');
  return chosen;
}

export function select(snapshot, ids) {
  const data = snapshot.data;
  const chosen = choose(data, ids);
  const out = {};
  for (const [m, pair] of rows(data)) {
    if (!chosen.some(p => samePair(p, pair))) continue;
    const [group, k] = pair;
    if (group === 'keys' || group === 'models') {
      const prov = group === 'keys' ? k : k[0];
      need(chosen.some(p => p[0] === 'providers' && p[1] === prov), 'err.selectProvider');
      continue;
    }
    if (group === 'rules') { out.rules = data.rules; continue; }
    const obj = structuredClone(data[group][k]);
    if (group === 'providers') {
      const models = {};
      for (const [mid, v] of Object.entries(obj.models)) {
        if (chosen.some(([g, kk]) => g === 'models' && kk[0] === k && kk[1] === mid)) models[mid] = v;
      }
      need(Object.keys(models).length > 0, 'err.providerNeedsModel');
      obj.models = models;
      if (!chosen.some(([g, kk]) => g === 'keys' && kk === k)) delete obj.options.apiKey;
    }
    out[group] ??= {};
    out[group][k] = obj;
  }
  return out;
}

export function validate(data, encrypted) {
  need(isPlain(data) && Object.keys(data).length > 0 &&
    Object.keys(data).every(g => ['providers', 'prefs', 'servers', 'rules'].includes(g)));
  for (const [g, v] of Object.entries(data)) {
    if (g === 'rules') {
      need(typeof v === 'string' && v.trim().length > 0 && !v.includes('\u0000') && Buffer.byteLength(v) <= MAX);
      continue;
    }
    need(isPlain(v) && Object.keys(v).length > 0 && Object.keys(v).length <= 2048);
    for (const [k, obj] of Object.entries(v)) {
      need(ident(k));
      const result = g === 'prefs' ? pref(k, obj) : g === 'providers' ? provider(obj) : service(obj);
      need(deepEqual(obj, result));
    }
  }
  need(encrypted || !rows(data).some(([m]) => m.sensitive), 'err.encryptRequired');
}

export function encode(b) {
  return Buffer.from(b).toString('base64url');
}

export function decode(text) {
  need(typeof text === 'string' && /^[A-Za-z0-9_-]*$/.test(text) && text.length % 4 !== 1);
  const b = Buffer.from(text, 'base64url');
  need(encode(b) === text);
  return b;
}

export function pack(data, encrypted) {
  need(typeof encrypted === 'boolean');
  validate(data, encrypted);
  const raw = dump(data);
  need(raw.length <= MAX * 3, 'err.tooLarge');
  const envelope = { format: 'mcode-config', v: 1, mode: encrypted ? 'AES-256-GCM' : 'plain' };
  if (!encrypted) return [dump({ ...envelope, data }), null];
  const key = randomBytes(32);
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(AAD);
  const sealed = Buffer.concat([cipher.update(raw), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [dump({ ...envelope, nonce: encode(nonce), ciphertext: encode(sealed), tag: encode(tag) }), encode(key)];
}

export function envelope(blob) {
  need(blob.length > 0 && blob.length <= MAX * 5, 'err.unpack');
  const x = parse(blob, 'json');
  need(x.format === 'mcode-config' && Number.isInteger(x.v) && x.v === 1 &&
    (x.mode === 'plain' || x.mode === 'AES-256-GCM'), 'err.unpack');
  const keys = new Set(Object.keys(x));
  const plain = ['format', 'v', 'mode', 'data'].every(k => keys.has(k)) && keys.size === 4;
  const locked = ['format', 'v', 'mode', 'nonce', 'ciphertext', 'tag'].every(k => keys.has(k)) && keys.size === 6;
  need(x.mode === 'plain' ? plain : locked, 'err.unpack');
  return x;
}

export function unpack(blob, key) {
  try {
    const x = envelope(blob);
    const encrypted = x.mode !== 'plain';
    let data;
    if (encrypted) {
      const k = decode(key);
      const nonce = decode(x.nonce);
      const tag = decode(x.tag);
      need(k.length === 32 && nonce.length === 12 && tag.length === 16);
      const decipher = createDecipheriv('aes-256-gcm', k, nonce);
      decipher.setAAD(AAD);
      decipher.setAuthTag(tag);
      data = parse(Buffer.concat([decipher.update(decode(x.ciphertext)), decipher.final()]), 'json');
    } else data = x.data;
    validate(data, encrypted);
    return data;
  } catch {
    throw new Invalid('err.unpack');
  }
}
