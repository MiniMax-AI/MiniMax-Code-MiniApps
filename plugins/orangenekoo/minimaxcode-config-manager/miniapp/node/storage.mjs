// Diff, merge, transactional writes, preference gate, and encrypted rollback vault.
import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { FILES, MAX, Invalid, need, parse, readfile, rows, choose, validate, encode, decode, dump, scan, deepEqual } from './core.mjs';

const require = createRequire(import.meta.url);
const YAML = require('./vendor/yaml/dist/index.js');

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const AAD_ROLLBACK = Buffer.from('rollback-v1', 'utf8');
const VAULT_SERVICE = 'org.orangenekoo.minimaxcode-config-manager';

export function target(group) {
  return group === 'rules' ? FILES[2] : group === 'servers' ? FILES[1] : FILES[0];
}

export function route(p) {
  return [p.api, p.kind, p.options?.baseURL, p.options?.authMode];
}

function sameRoute(a, b) {
  return JSON.stringify(route(a)) === JSON.stringify(route(b));
}

export function portable(server) {
  return ![server.command ?? '', ...(server.args ?? []), ...Object.values(server.env ?? {})]
    .some(v => /(?:^|[=;\s])(?:[a-zA-Z]:[\\/]|\/|\\\\|~[/\\])/.test(v));
}

export function preview(s, data) {
  const result = [];
  const local = s.data;
  const providers = local.providers ?? {};
  for (const [meta, pair] of rows(data)) {
    const [group, k] = pair;
    const name = target(group);
    let before = null;
    let after;
    let blocked = s.bad.has(name);
    if (group === 'rules') {
      before = local.rules ?? null;
      after = data.rules;
    } else if (group === 'models') {
      const [owner, mid] = k;
      before = providers[owner]?.models?.[mid] ?? null;
      after = data.providers[owner].models[mid];
      if (!has(providers, owner) && has(s.docs[name]?.custom_provider ?? {}, owner)) blocked = true;
    } else if (group === 'keys') {
      const old = providers[k] ?? {};
      before = old.options?.apiKey ?? null;
      after = data.providers[k].options.apiKey;
      if (before && !sameRoute(old, data.providers[k])) before = true;
    } else if (group === 'providers') {
      before = has(providers, k) ? structuredClone(providers[k]) : null;
      after = structuredClone(data.providers[k]);
      if (before) {
        delete before.options.apiKey;
        delete before.models;
      }
      delete after.options.apiKey;
      delete after.models;
      if (before && !sameRoute(providers[k], data.providers[k])) meta.detail = { key: 'detail.routeChanged' };
    } else if (group === 'servers') {
      before = local.servers?.[k] ?? null;
      after = { ...data.servers[k], enabled: false };
      if (!portable(after)) {
        blocked = true;
        meta.detail = { key: 'detail.absolutePath' };
      }
    } else if (group === 'prefs') {
      before = local.prefs?.[k] ?? null;
      after = data.prefs[k];
    }
    let state;
    if (before === null || before === undefined) state = 'new';
    else if (deepEqual(before, after)) state = 'unchanged';
    else state = 'conflict';
    if ((before === null || before === undefined) && (group === 'providers' || group === 'servers')) {
      const parent = group === 'providers' ? 'custom_provider' : 'mcpServers';
      if (has(s.docs[name]?.[parent] ?? {}, k)) blocked = true;
    }
    meta.status = blocked ? 'unavailable' : state;
    result.push(meta);
  }
  return result;
}

export function lineEnd(raw, text) {
  const style = raw.includes('\r\n') ? '\r\n' : '\n';
  const bom = raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0);
  const normalized = text.replace(/\r\n/g, '\n').replace(/\n/g, style);
  return Buffer.concat([bom, Buffer.from(normalized, 'utf8')]);
}

export function overlay(old, next) {
  if (!(old && typeof old === 'object' && !Array.isArray(old)) || !(next && typeof next === 'object' && !Array.isArray(next))) {
    return structuredClone(next);
  }
  const out = { ...old };
  for (const [k, v] of Object.entries(next)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = overlay(old[k], v);
  }
  return out;
}

export function yamlDump(val) {
  return YAML.stringify(val, { schema: 'yaml-1.1', sortMapEntries: false, lineWidth: 1000, aliasDuplicateObjects: false });
}

export function merge(s, data, ids) {
  validate(data, true);
  const choices = ids !== null && ids !== undefined ? choose(data, ids) : rows(data).map(([, p]) => p);
  const hasChoice = (group, k) => choices.some(([g, kk]) => g === group && JSON.stringify(kk) === JSON.stringify(k));
  const docs = structuredClone(s.docs);
  const dirty = new Set();
  const cfg = docs[FILES[0]] ?? (docs[FILES[0]] = {});
  let available = cfg.custom_provider ?? {};
  for (const [k, p] of Object.entries(data.providers ?? {})) {
    const meta = hasChoice('providers', k);
    const key = hasChoice('keys', k);
    const chosen = Object.keys(p.models).filter(mid => hasChoice('models', [k, mid]));
    if (!(chosen.length || meta || key)) continue;
    need(!s.bad.has(FILES[0]) && (!has(available, k) || has(s.data.providers ?? {}, k)));
    const old = available[k] ?? {};
    const same = sameRoute(old, p);
    need(meta || same, 'err.providerRequired');
    if (Object.keys(old).length && !same) {
      need(Object.keys(old.models ?? {}).every(m => has(p.models, m)), 'err.routeConflict');
    }
    let next = structuredClone(old);
    if (meta) {
      const settings = {};
      for (const [field, val] of Object.entries(p)) if (field !== 'models') settings[field] = structuredClone(val);
      delete settings.options.apiKey;
      if (!same) delete next.options;
      next = overlay(next, settings);
    }
    const models = next.models ?? (next.models = {});
    for (const mid of chosen) models[mid] = overlay(models[mid], p.models[mid]);
    need(Object.keys(models).length > 0, 'err.providerNeedsModel');
    if (key) {
      next.options ??= {};
      next.options.apiKey = p.options.apiKey;
    }
    cfg.custom_provider ??= {};
    cfg.custom_provider[k] = next;
    available = cfg.custom_provider;
    dirty.add(FILES[0]);
  }
  for (const [group, k] of choices) {
    if (group === 'keys' || group === 'models' || group === 'providers') continue;
    const name = target(group);
    need(!s.bad.has(name), 'err.unreadableTarget');
    dirty.add(name);
    if (group === 'rules') docs[name] = data.rules;
    else if (group === 'servers') {
      docs[name] ??= { mcpServers: {} };
      docs[name].mcpServers ??= {};
      const servers = docs[name].mcpServers;
      need(!has(servers, k) || has(s.data.servers ?? {}, k));
      need(portable(data.servers[k]), 'err.serverPath');
      servers[k] = { ...data.servers[k], enabled: false };
    } else if (group === 'prefs') {
      const value = data.prefs[k];
      if (k === 'defaultModel' && value !== cfg.defaultModel) {
        const slash = value.indexOf('/');
        const provider = slash > 0 ? value.slice(0, slash) : '';
        const model = slash > 0 ? value.slice(slash + 1) : '';
        const resolved = provider.split(':').at(-1);
        need(slash > 0 && model && [provider, resolved].some(n => has(available[n]?.models ?? {}, model)), 'err.defaultModelMissing');
      }
      if (k === 'defaultModelThinking') {
        const existing = cfg[k] && typeof cfg[k] === 'object' && !Array.isArray(cfg[k]) ? cfg[k] : {};
        cfg[k] = { ...existing, ...value };
      } else cfg[k] = value;
    }
  }
  const changes = {};
  for (const name of FILES) {
    if (!dirty.has(name)) continue;
    const old = s.raw[name] ?? Buffer.alloc(0);
    const val = docs[name];
    let text;
    if (name === FILES[0]) text = yamlDump(val);
    else if (name === FILES[1]) text = JSON.stringify(val, null, 2) + '\n';
    else text = val;
    const raw = lineEnd(old, text);
    if (name !== FILES[2]) {
      need(raw.length <= MAX && deepEqual(parse(raw, name), val), 'err.writeVerify');
    } else {
      need(raw.length <= MAX, 'err.writeVerify');
    }
    changes[name] = raw;
  }
  return changes;
}

export async function atomic(path, raw) {
  let prior = null;
  try {
    prior = await lstat(path);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  if (prior) need(prior.isFile() && !prior.isSymbolicLink() && prior.nlink === 1, 'err.atomicTarget');
  const tmp = join(dirname(path), '.' + basename(path) + '.' + randomBytes(8).toString('hex') + '.tmp');
  const handle = await open(tmp, 'wx', 0o600);
  try {
    if (prior && process.platform !== 'win32') await handle.chmod(prior.mode & 0o777 & 0o600);
    await handle.writeFile(raw);
    await handle.sync();
    await handle.close();
    await rename(tmp, path);
  } catch (e) {
    try { await handle.close(); } catch {}
    try { await unlink(tmp); } catch {}
    throw e;
  }
}

// --- Platform credential protection for the rollback key ---

function runCapture(file, args, input, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks = [];
    let size = 0;
    const timer = setTimeout(() => { child.kill(); reject(new Error('timeout')); }, timeout);
    child.stdout.on('data', d => {
      size += d.length;
      if (size > 65536) { child.kill(); return; }
      chunks.push(d);
    });
    child.stderr.on('data', () => {});
    child.once('error', e => { clearTimeout(timer); reject(e); });
    child.once('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error('exit ' + code));
    });
    child.stdin.end(input ?? undefined);
  });
}

const PS_PROTECT = "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$s=[Console]::In.ReadToEnd().Trim();$b=[Convert]::FromBase64String($s);$o=[System.Security.Cryptography.ProtectedData]::Protect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Out.Write([Convert]::ToBase64String($o))";
const PS_UNPROTECT = "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$s=[Console]::In.ReadToEnd().Trim();$b=[Convert]::FromBase64String($s);$o=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Out.Write([Convert]::ToBase64String($o))";

function encodePowerShell(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

function windowsPowerShell() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const full = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return existsSync(full) ? full : 'powershell.exe';
}

async function protectSecret(secret, account) {
  if (process.platform === 'win32') {
    const out = await runCapture(windowsPowerShell(),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShell(PS_PROTECT)],
      Buffer.from(secret.toString('base64'), 'utf8'));
    return { kind: 'win-dpapi', value: out.toString('utf8').trim() };
  }
  if (process.platform === 'darwin') {
    const command = 'add-generic-password -U -a ' + account + ' -s ' + VAULT_SERVICE +
      ' -w "' + secret.toString('base64') + '"\n';
    await runCapture('/usr/bin/security', ['-i'], Buffer.from(command, 'utf8'));
    return { kind: 'mac-keychain', account };
  }
  if (process.platform === 'linux') {
    await runCapture('secret-tool',
      ['store', '--label', VAULT_SERVICE, 'service', VAULT_SERVICE, 'account', account],
      Buffer.from(secret.toString('base64') + '\n', 'utf8'));
    return { kind: 'linux-secret', account };
  }
  throw new Invalid('err.credentialService');
}

async function unprotectSecret(blob, account) {
  if (process.platform === 'win32') {
    need(blob && blob.kind === 'win-dpapi' && typeof blob.value === 'string', 'err.credentialService');
    const out = await runCapture(windowsPowerShell(),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShell(PS_UNPROTECT)],
      Buffer.from(blob.value, 'utf8'));
    return Buffer.from(out.toString('utf8').trim(), 'base64');
  }
  if (process.platform === 'darwin') {
    need(blob && blob.kind === 'mac-keychain' && blob.account === account, 'err.credentialService');
    const out = await runCapture('/usr/bin/security',
      ['find-generic-password', '-a', account, '-s', VAULT_SERVICE, '-w']);
    return Buffer.from(out.toString('utf8').trim(), 'base64');
  }
  if (process.platform === 'linux') {
    need(blob && blob.kind === 'linux-secret' && blob.account === account, 'err.credentialService');
    const out = await runCapture('secret-tool',
      ['lookup', 'service', VAULT_SERVICE, 'account', account]);
    return Buffer.from(out.toString('utf8').trim(), 'base64');
  }
  throw new Invalid('err.credentialService');
}

async function removeSecret(account) {
  if (process.platform === 'darwin') {
    await runCapture('/usr/bin/security', ['delete-generic-password', '-a', account, '-s', VAULT_SERVICE]);
  } else if (process.platform === 'linux') {
    await runCapture('secret-tool', ['clear', 'service', VAULT_SERVICE, 'account', account]);
  }
}

export function createPlatformProtector() {
  let account = '';
  return {
    configure(acc) { account = acc; },
    protect(secret) { return protectSecret(secret, account); },
    unprotect(blob) { return unprotectSecret(blob, account); },
    async clear() {
      if (process.platform === 'win32') return;
      await removeSecret(account);
    },
  };
}

export class WritePreference {
  constructor(folder) {
    this.folder = folder;
    this.file = join(folder, 'config-manager-preferences.json');
  }

  async enabled() {
    try {
      const value = parse(await readfile(this.file, 4096), 'json');
      const keys = Object.keys(value);
      return keys.length === 1 && keys[0] === 'allow_config_writes' && value.allow_config_writes === true;
    } catch {
      return false;
    }
  }

  async set(enabled) {
    need(typeof enabled === 'boolean', 'err.invalidSetting');
    await mkdir(this.folder, { recursive: true, mode: 0o700 });
    await atomic(this.file, Buffer.from(JSON.stringify({ allow_config_writes: enabled }), 'utf8'));
    return this.enabled();
  }
}

export class Vault {
  constructor(folder, protector = null) {
    this.folder = folder;
    this.file = join(folder, 'pending.cmrollback');
    this.account = createHash('sha256').update(String(folder)).digest('hex');
    this.protector = protector ?? createPlatformProtector();
    this.protector.configure?.(this.account);
  }

  async pending() {
    try { await lstat(this.file); return true; } catch { return false; }
  }

  async save(root, s, next) {
    await mkdir(this.folder, { recursive: true, mode: 0o700 });
    need(!(await this.pending()), 'err.pendingRollback');
    const payload = {
      root: String(root),
      old: Object.fromEntries(Object.keys(next).map(n => [n, has(s.raw, n) ? encode(s.raw[n]) : null])),
      after: Object.fromEntries(Object.entries(next).map(([n, v]) => [n, createHash('sha256').update(v).digest('hex')])),
    };
    const key = randomBytes(32);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(AAD_ROLLBACK);
    const sealed = Buffer.concat([cipher.update(dump(payload)), cipher.final()]);
    const tag = cipher.getAuthTag();
    let wrapped;
    try {
      wrapped = await this.protector.protect(key);
    } catch (e) {
      if (e instanceof Invalid) throw e;
      throw new Invalid('err.credentialService');
    }
    const blob = { n: encode(nonce), c: encode(Buffer.concat([sealed, tag])), k: wrapped };
    await atomic(this.file, Buffer.from(JSON.stringify(blob), 'utf8'));
    const loaded = await this.load(root);
    need(JSON.stringify(loaded) === JSON.stringify(payload), 'err.vaultVerify');
  }

  async load(root) {
    const blob = parse(await readfile(this.file, MAX * 8), 'json');
    let wrapped = blob.k;
    // Compatibility with the earlier Python vault: k was a base64url string holding the DPAPI blob.
    if (typeof wrapped === 'string' && process.platform === 'win32') {
      wrapped = { kind: 'win-dpapi', value: decode(wrapped).toString('base64') };
    }
    let key;
    try {
      key = await this.protector.unprotect(wrapped);
      if (!Buffer.isBuffer(key) || key.length !== 32) throw new Invalid('err.credentialService');
    } catch (e) {
      if (e instanceof Invalid) throw e;
      throw new Invalid('err.credentialService');
    }
    const nonce = decode(blob.n);
    const sealed = decode(blob.c);
    need(sealed.length > 16, 'err.vaultVerify');
    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(AAD_ROLLBACK);
    decipher.setAuthTag(sealed.subarray(sealed.length - 16));
    let payload;
    try {
      payload = parse(Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]), 'json');
    } catch {
      throw new Invalid('err.vaultVerify');
    }
    need(payload.root === String(root) && Object.keys(payload.old ?? {}).every(n => FILES.includes(n)), 'err.vaultVerify');
    return payload;
  }

  async clear() {
    try { await unlink(this.file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    try { await this.protector.clear?.(); } catch {}
  }

  async restore(root, { enabled = false } = {}) {
    need(enabled === true, 'err.writesDisabledRollback');
    const payload = await this.load(root);
    for (const [n, prior] of Object.entries(payload.old)) {
      const path = join(root, n);
      let current = null;
      try { current = await readfile(path); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      const orig = prior === null ? null : decode(prior);
      const same = (a, b) => (a === null && b === null) || (a !== null && b !== null && a.equals(b));
      if (same(current, orig)) continue;
      need(current !== null && createHash('sha256').update(current).digest('hex') === payload.after[n], 'err.rollbackConflict');
      if (orig === null) await unlink(path);
      else await atomic(path, orig);
    }
    await this.clear();
  }
}

export async function commit(root, s, changes, vault, { writesEnabled = false } = {}) {
  need(writesEnabled === true, 'err.writesDisabled');
  need(Object.keys(changes).length > 0 && Object.keys(changes).every(n => FILES.includes(n)) &&
    !Object.keys(changes).some(n => s.bad.has(n)), 'err.commitInvalid');
  const again = await scan(root);
  need(again.revision === s.revision, 'err.configChanged');
  try {
    await vault.save(root, s, changes);
  } catch (e) {
    if (e instanceof Invalid) throw e;
    throw new Invalid('err.credentialService');
  }
  try {
    // A fresh profile may not have a directory yet. Scans and previews stay read-only.
    await mkdir(root, { recursive: true, mode: 0o700 });
    for (const [n, raw] of Object.entries(changes)) {
      const path = join(root, n);
      let current = null;
      try { current = await readfile(path); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      const prior = s.raw[n] ?? null;
      need((current === null && prior === null) || (current !== null && prior !== null && current.equals(prior)), 'err.targetChanged');
      await atomic(path, raw);
      const back = await readfile(path);
      need(back.equals(raw), 'err.writeVerify');
    }
    await vault.clear();
  } catch (e) {
    try { await vault.restore(root, { enabled: writesEnabled }); }
    catch { throw new Invalid('err.rollbackFailed'); }
    throw new Invalid('err.writeRolledBack');
  }
}
