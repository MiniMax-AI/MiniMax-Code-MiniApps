// SKLOCK1 is a self-contained authenticated envelope around a complete SKPACK1.
// A scheduled writer has a public key, never a persisted decryption secret.
import { createCipheriv, createDecipheriv, generateKeyPair, publicEncrypt, privateDecrypt,
  randomBytes, scrypt, constants } from "node:crypto";
import { promisify } from "node:util";
import { badRequest, isStorageFull } from "./http.mjs";
import { t } from "./i18n.mjs";

export const LOCK_MAGIC = "SKLOCK1\n";
const binary = value => Buffer.from(value, "base64");
const salt = () => randomBytes(16).toString("base64");
const nonce = () => randomBytes(12).toString("base64");
const seal = (key, iv) => createCipheriv("aes-256-gcm", key, binary(iv));
const open = (key, iv) => createDecipheriv("aes-256-gcm", key, binary(iv), { authTagLength: 16 });
const oaep = { format: "der", padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" };
const failed = () => badRequest(t("无法解锁。请检查口令和文件完整性。"));
const matches = (v, n) => typeof v === "string" && binary(v).length === n && binary(v).toString("base64") === v;

async function derive(password, value) {
  if (typeof password !== "string" || password.trim().length < 12 || password.length > 128)
    throw badRequest(t("请使用 12 至 128 位的备份口令。"));
  if (!matches(value, 16)) throw failed();
  return promisify(scrypt)(password, binary(value), 32, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 ** 2 });
}

export async function setupWriter(password) {
  const config = { salt: salt(), iv: nonce() };
  const key = await derive(password, config.salt);
  try {
    const { publicKey, privateKey } = await promisify(generateKeyPair)("rsa", {
      modulusLength: 3072, publicKeyEncoding: { type: "spki", format: "der" },
      privateKeyEncoding: { type: "pkcs8", format: "der" },
    });
    try {
      const cipher = seal(key, config.iv);
      cipher.setAAD(publicKey);
      return { ...config, publicKey: publicKey.toString("base64"),
        encrypted: Buffer.concat([cipher.update(privateKey), cipher.final()]).toString("base64"),
        tag: cipher.getAuthTag().toString("base64") };
    } finally { privateKey.fill(0); }
  } finally { key.fill(0); }
}

export function validWriter(writer) {
  return matches(writer?.salt, 16) && matches(writer.iv, 12) && matches(writer.tag, 16) &&
    matches(writer.publicKey, 422) && typeof writer.encrypted === "string" &&
    binary(writer.encrypted).length > 1600 && binary(writer.encrypted).length < 2100;
}

export async function manualKey(password) {
  const value = salt();
  return { salt: value, key: await derive(password, value) };
}

export function encryptPackage({ writer, manual, chunks, put }) {
  const key = manual?.key || randomBytes(32);
  try {
    const iv = nonce();
    const header = Buffer.from(JSON.stringify(writer ? { iv, writer,
      wrapped: publicEncrypt({ ...oaep, key: binary(writer.publicKey), type: "spki" }, key).toString("base64") }
      : { iv, salt: manual.salt }));
    const prefix = Buffer.alloc(12);
    prefix.write(LOCK_MAGIC);
    prefix.writeUInt32BE(header.length, 8);
    const aad = Buffer.concat([prefix, header]);
    const cipher = seal(key, iv);
    cipher.setAAD(aad);
    put(aad);
    for (const data of chunks) put(cipher.update(data));
    put(cipher.final());
    put(cipher.getAuthTag());
  } finally { key.fill(0); }
}

async function recover(header, password) {
  const w = header.writer;
  if (!w) return derive(password, header.salt);
  if (!validWriter(w) || !matches(header.wrapped, 384)) throw failed();
  const secret = await derive(password, w.salt);
  try {
    const decipher = open(secret, w.iv);
    decipher.setAAD(binary(w.publicKey));
    decipher.setAuthTag(binary(w.tag));
    const key = Buffer.concat([decipher.update(binary(w.encrypted)), decipher.final()]);
    try { return privateDecrypt({ ...oaep, key, type: "pkcs8" }, binary(header.wrapped)); }
    finally { key.fill(0); }
  } finally { secret.fill(0); }
}

export async function decryptPackage({ password, size, read, put }) {
  let key;
  try {
    const length = read(0, 12).readUInt32BE(8);
    if (length > 8192 || size < 12 + length + 48 + 16) throw failed();
    const aad = read(0, 12 + length);
    const header = JSON.parse(aad.toString("utf8", 12));
    if (!matches(header.iv, 12)) throw failed();
    key = await recover(header, password);
    const decipher = open(key, header.iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(read(size - 16, 16));
    // put only writes an unpublished private temporary file. No parsing or
    // exposure to the application before final() verifies the entire tag.
    for (let i = aad.length; i < size - 16; i += 262144)
      put(decipher.update(read(i, Math.min(262144, size - 16 - i))));
    put(decipher.final());
  } catch (error) {
    if (isStorageFull(error)) throw error;
    throw failed();
  }
  finally { key?.fill(0); }
}
