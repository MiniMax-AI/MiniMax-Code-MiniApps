// crypto.mjs — 万能提醒：本机密钥加载 + AES-256-GCM 加解密（无第三方依赖）
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const MAGIC = Buffer.from('WNR1', 'ascii');
const IV_LEN = 12;
const TAG_LEN = 16;

export function encryptBuffer(key, plain) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('密钥长度无效');
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([MAGIC, iv, tag, ct]);
}

export function decryptBuffer(key, blob) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('密钥长度无效');
  if (!Buffer.isBuffer(blob) || blob.length < MAGIC.length + IV_LEN + TAG_LEN) {
    throw new Error('密文格式无效');
  }
  if (!blob.subarray(0, 4).equals(MAGIC)) throw new Error('密文格式无效');
  const iv = blob.subarray(4, 4 + IV_LEN);
  const tag = blob.subarray(4 + IV_LEN, 4 + IV_LEN + TAG_LEN);
  const ct = blob.subarray(4 + IV_LEN + TAG_LEN);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

export function encryptString(key, text) {
  return encryptBuffer(key, Buffer.from(String(text), 'utf8')).toString('base64');
}

export function decryptString(key, b64) {
  return decryptBuffer(key, Buffer.from(String(b64 || ''), 'base64')).toString('utf8');
}

export function generateKey() {
  return randomBytes(32);
}

// 读取本机密钥文件；不存在时生成新的随机 32 字节密钥并写入（仅本机目录，不进 WPS 目录）
export function loadOrCreateKey(file) {
  if (existsSync(file)) return loadKey(file);
  const key = generateKey();
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, key.toString('base64') + '\n', { encoding: 'utf8', mode: 0o600 });
  return key;
}

export function loadKey(file) {
  const text = readFileSync(file, 'utf8').trim();
  const key = Buffer.from(text, 'base64');
  if (key.length !== 32) throw new Error('密钥文件无效');
  return key;
}

export function tryLoadKey(file) {
  try {
    return loadKey(file);
  } catch {
    return null;
  }
}
