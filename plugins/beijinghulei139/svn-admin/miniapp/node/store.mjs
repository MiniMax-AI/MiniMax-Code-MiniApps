import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const CONFIG_FILE = 'config.json';
const DRAFT_FILE = 'draft.json';
const SECRET_FILE = 'secret.key';
const HISTORY_FILE = 'capacity-history.json';
const PASSWORD_AAD = Buffer.from('svn-admin:password:v1', 'utf8');

let dataDir = null;

export function initStore(dir) {
  dataDir = dir;
  fs.mkdirSync(dataDir, { recursive: true });
}

function dataPath(name) {
  if (!dataDir) throw new Error('store not initialized');
  return path.join(dataDir, name);
}

function atomicWriteJson(file, value) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

function loadSecret() {
  const file = dataPath(SECRET_FILE);
  try {
    const buf = fs.readFileSync(file);
    if (buf.length === 32) return buf;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const key = crypto.randomBytes(32);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, key, { mode: 0o600 });
  try {
    fs.renameSync(tmp, file);
  } catch (error) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw error;
  }
  return key;
}

export function encryptPassword(plain) {
  const key = loadSecret();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(PASSWORD_AAD);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${Buffer.concat([iv, tag, enc]).toString('base64')}`;
}

export function decryptPassword(payload) {
  if (typeof payload !== 'string' || !payload.startsWith('v1:')) {
    throw new Error('unsupported password payload');
  }
  const raw = Buffer.from(payload.slice(3), 'base64');
  if (raw.length < 28) throw new Error('corrupt password payload');
  const key = loadSecret();
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const enc = raw.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(PASSWORD_AAD);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

export function readConfig() {
  const file = dataPath(CONFIG_FILE);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    !parsed ||
    typeof parsed.host !== 'string' ||
    typeof parsed.port !== 'number' ||
    typeof parsed.username !== 'string' ||
    typeof parsed.passwordEnc !== 'string' ||
    typeof parsed.hostKeyFingerprint !== 'string'
  ) {
    return null;
  }
  return parsed;
}

export function saveConfig(config) {
  atomicWriteJson(dataPath(CONFIG_FILE), {
    version: 1,
    host: config.host,
    port: config.port,
    username: config.username,
    passwordEnc: config.passwordEnc,
    hostKeyFingerprint: config.hostKeyFingerprint,
    updatedAt: new Date().toISOString(),
  });
}

export function publicConnection(config) {
  if (!config) return null;
  return {
    host: config.host,
    port: config.port,
    username: config.username,
    hasPassword: true,
    hostKeyFingerprint: config.hostKeyFingerprint,
  };
}

export function saveDraft(draft) {
  atomicWriteJson(dataPath(DRAFT_FILE), {
    version: 1,
    host: draft.host,
    port: draft.port,
    username: draft.username,
    passwordEnc: draft.passwordEnc || null,
    updatedAt: new Date().toISOString(),
  });
}

export function readDraft() {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(dataPath(DRAFT_FILE), 'utf8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  return {
    host: typeof parsed.host === 'string' ? parsed.host : '',
    port: Number.isInteger(parsed.port) ? parsed.port : null,
    username: typeof parsed.username === 'string' ? parsed.username : '',
    passwordEnc: typeof parsed.passwordEnc === 'string' ? parsed.passwordEnc : null,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
  };
}

export function publicDraft(draft) {
  if (!draft) return null;
  return {
    host: draft.host,
    port: draft.port,
    username: draft.username,
    hasPassword: Boolean(draft.passwordEnc),
    updatedAt: draft.updatedAt,
  };
}

export function readHistory() {
  try {
    const parsed = JSON.parse(fs.readFileSync(dataPath(HISTORY_FILE), 'utf8'));
    if (Array.isArray(parsed.samples)) return parsed.samples;
  } catch {
    /* missing or corrupt history starts over */
  }
  return [];
}

export function appendHistorySample(sample) {
  const samples = readHistory();
  const last = samples[samples.length - 1];
  const tenMinutes = 10 * 60 * 1000;
  const shouldAppend =
    !last ||
    Date.parse(sample.at) - Date.parse(last.at) >= tenMinutes ||
    Math.abs((last.diskUsedBytes ?? 0) - (sample.diskUsedBytes ?? 0)) > 0;
  if (shouldAppend) {
    samples.push(sample);
    while (samples.length > 180) samples.shift();
    atomicWriteJson(dataPath(HISTORY_FILE), { version: 1, samples });
  }
  return samples;
}
