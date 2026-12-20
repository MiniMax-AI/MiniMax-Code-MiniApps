// @ts-check
/**
 * Local encrypted credential vault.
 *
 * There is exactly one state: ready. The vault encrypts every entry with
 * AES-256-GCM under a random 256 bit key that lives in "vault.key" inside the
 * host data directory, so a running process can always read the credentials and
 * no human input is ever needed. On first use the key file and an empty vault
 * file are created silently.
 *
 * Anyone who can read that data directory can decrypt the credentials; the UI
 * states this permanently instead of pretending otherwise.
 *
 * A vault created by an older build with a master password ("protection":
 * "password") cannot be opened any more, because this build has no password
 * input. Such a file is never rewritten or deleted: it is reported through
 * status() and the startup log so a human can move or remove it.
 */

import { readFile, writeFile, rename, mkdir, unlink, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { execFile } from 'node:child_process';

const SCHEMA_VERSION = 2;
const CANARY_REF = '__canary__';
const CANARY_LABEL = '__canary__';
const CANARY_PLAINTEXT = 'vault-canary-v1';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const REF_PATTERN = /^[a-z0-9:_-]{1,64}$/;
const PROTECTION_LOCAL_KEY = 'local-key';
const PROTECTION_PASSWORD = 'password';

/** @param {string} message @param {string} code */
function vaultError(message, code) {
  return Object.assign(new Error(message), { code });
}

/**
 * @param {{ dataDir: string }} options
 */
export function createVault({ dataDir }) {
  const file = join(dataDir, 'credentials.enc.json');
  const keyFile = join(dataDir, 'vault.key');
  /** @type {Buffer | null} */
  let key = null;
  /** @type {any} */
  let doc = null;
  /** Sticky failure: once the vault cannot be opened it stays that way. */
  /** @type {{ code: string, message: string, path: string } | null} */
  let blocked = null;
  let writeChain = Promise.resolve();

  function enqueue(operation) {
    const next = writeChain.then(operation, operation);
    writeChain = next.then(() => undefined, () => undefined);
    return next;
  }

  function protectionOf(current) {
    if (!current) return null;
    return current.protection === PROTECTION_LOCAL_KEY ? PROTECTION_LOCAL_KEY : PROTECTION_PASSWORD;
  }

  /** @returns {Promise<any | null>} */
  async function readDoc() {
    try {
      const raw = await readFile(file, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || typeof parsed.entries !== 'object') {
        throw vaultError('凭据文件结构异常，未做任何改动', 'vault_corrupt');
      }
      return parsed;
    } catch (error) {
      if (error && /** @type {any} */ (error).code === 'ENOENT') return null;
      throw error;
    }
  }

  /**
   * Atomic write: temp file in the same directory, read it back and parse it,
   * and only then rename it over the real file. A failure at any step leaves the
   * previous vault file untouched.
   */
  async function persist(next) {
    await mkdir(dataDir, { recursive: true });
    next.updatedAt = Date.now();
    const payload = JSON.stringify(next, null, 2);
    const temp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
    await writeFile(temp, payload, { encoding: 'utf8', mode: 0o600 });
    const back = await readFile(temp, 'utf8');
    const parsed = JSON.parse(back);
    if (!parsed || parsed.schemaVersion !== next.schemaVersion || typeof parsed.entries !== 'object') {
      await unlink(temp).catch(() => undefined);
      throw new Error('写入后校验失败，原凭据库未改动');
    }
    if (Object.keys(parsed.entries ?? {}).length !== Object.keys(next.entries ?? {}).length) {
      await unlink(temp).catch(() => undefined);
      throw new Error('写入后条目数量不一致，原凭据库未改动');
    }
    try { await chmod(temp, 0o600); } catch { /* best effort on this platform */ }
    await rename(temp, file);
    doc = next;
    return next;
  }

  function encrypt(plaintext, material) {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', material, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return { iv, authTag: cipher.getAuthTag(), ciphertext };
  }

  function decrypt(entry, material) {
    const decipher = createDecipheriv('aes-256-gcm', material, Buffer.from(entry.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(entry.authTag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(entry.ciphertext, 'base64')), decipher.final()]);
  }

  function sealEntry(entry, plaintext, material) {
    const sealed = encrypt(plaintext, material);
    return {
      ...entry,
      iv: sealed.iv.toString('base64'),
      authTag: sealed.authTag.toString('base64'),
      ciphertext: sealed.ciphertext.toString('base64'),
    };
  }

  function canaryOk(current, material) {
    const canary = current?.entries?.[CANARY_REF];
    if (!canary) return false;
    try {
      const plaintext = decrypt(canary, material);
      const ok = plaintext.toString('utf8') === CANARY_PLAINTEXT;
      plaintext.fill(0);
      return ok;
    } catch {
      return false;
    }
  }

  /**
   * Tighten permissions on the key file. POSIX mode bits work directly; on
   * Windows they are advisory, so remove inheritance and grant the current user
   * only. Failures stay silent: the file is still inside the host's per-plugin
   * data directory, which is the effective boundary there.
   */
  async function restrictKeyFile(target) {
    try { await chmod(target, 0o600); } catch { /* best effort */ }
    if (process.platform !== 'win32') return;
    const user = process.env.USERNAME || process.env.USER;
    if (!user) return;
    await new Promise((resolve) => {
      try {
        execFile(
          'icacls',
          [target, '/inheritance:r', '/grant:r', user + ':F'],
          { timeout: 4000, windowsHide: true },
          () => resolve(undefined),
        );
      } catch {
        resolve(undefined);
      }
    });
  }

  async function writeKeyFile() {
    const material = randomBytes(KEY_BYTES);
    const temp = keyFile + '.' + process.pid + '.' + Date.now() + '.tmp';
    await writeFile(temp, material.toString('hex') + '\n', { encoding: 'utf8', mode: 0o600 });
    const back = (await readFile(temp, 'utf8')).trim();
    if (back.length !== KEY_BYTES * 2) {
      await unlink(temp).catch(() => undefined);
      throw new Error('密钥文件写入校验失败');
    }
    await restrictKeyFile(temp);
    await rename(temp, keyFile);
    await restrictKeyFile(keyFile);
    return material;
  }

  /** Create an empty vault plus its key file. */
  async function createEmpty() {
    const material = await writeKeyFile();
    const sealed = encrypt(CANARY_PLAINTEXT, material);
    const created = {
      schemaVersion: SCHEMA_VERSION,
      protection: PROTECTION_LOCAL_KEY,
      kdf: { name: 'local-key' },
      entries: {
        [CANARY_REF]: {
          iv: sealed.iv.toString('base64'),
          authTag: sealed.authTag.toString('base64'),
          ciphertext: sealed.ciphertext.toString('base64'),
          kind: 'password',
          label: CANARY_LABEL,
          createdAt: Date.now(),
        },
      },
      updatedAt: Date.now(),
    };
    await enqueue(() => persist(created));
    key = material;
    doc = created;
  }

  /**
   * Bring the vault to its only state (ready), creating files on first use.
   * Safe to call on every request; later calls return immediately.
   */
  async function ensureReady() {
    if (key && doc) return;
    if (blocked) throw vaultError(blocked.message, blocked.code);

    let current;
    try {
      current = await readDoc();
    } catch (error) {
      const message = '凭据库文件无法解析（' + file + '）：' + String(/** @type {any} */ (error)?.message ?? error) + '。该文件未做任何改动，请人工检查或移走后重试。';
      blocked = { code: 'vault_corrupt', message, path: file };
      throw vaultError(message, 'vault_corrupt');
    }

    if (!current) {
      await createEmpty();
      return;
    }

    if (protectionOf(current) === PROTECTION_PASSWORD) {
      const message = '检测到旧的密码库（' + file + '）。本版本不再支持输入主密码，因此无法打开它；文件未被修改或删除。请人工处理：如需保留其中的凭据，请用旧版本导出后重建，或把该文件移出数据目录后重启。';
      blocked = { code: 'vault_legacy_password', message, path: file };
      throw vaultError(message, 'vault_legacy_password');
    }

    let raw;
    try {
      raw = (await readFile(keyFile, 'utf8')).trim();
    } catch {
      const message = '缺少本机密钥文件（' + keyFile + '），无法解密现有凭据。文件未被修改；请恢复该密钥文件，或移走凭据文件后重启以重新开始。';
      blocked = { code: 'vault_key_missing', message, path: keyFile };
      throw vaultError(message, 'vault_key_missing');
    }
    if (raw.length !== KEY_BYTES * 2) {
      const message = '本机密钥文件格式异常（' + keyFile + '），无法解密现有凭据。文件未被修改；请人工检查。';
      blocked = { code: 'vault_key_invalid', message, path: keyFile };
      throw vaultError(message, 'vault_key_invalid');
    }

    const material = Buffer.from(raw, 'hex');
    if (!canaryOk(current, material)) {
      const message = '本机密钥文件与凭据文件不匹配（' + keyFile + '），无法解密现有凭据。文件未被修改；请人工检查。';
      blocked = { code: 'vault_key_mismatch', message, path: keyFile };
      throw vaultError(message, 'vault_key_mismatch');
    }

    key = material;
    doc = current;
  }

  return {
    /** Startup hook. Never throws: a failure is reported by status(). */
    async init() {
      try {
        await ensureReady();
        return { ready: true };
      } catch (error) {
        return { ready: false, message: String(/** @type {any} */ (error)?.message ?? error) };
      }
    },

    isReady() {
      return Boolean(key && doc);
    },

    /**
     * Ready state and, when the vault cannot be opened, the reason plus the
     * file a human has to look at. No lock semantics: there is nothing to unlock.
     */
    async status() {
      let current = null;
      try {
        current = await readDoc();
      } catch {
        current = null;
      }
      const entries = current?.entries ?? {};
      const credentialCount = Object.keys(entries).filter((ref) => ref !== CANARY_REF).length;
      const ready = Boolean(key && doc);
      /** @type {Record<string, unknown>} */
      const result = {
        ready,
        protection: PROTECTION_LOCAL_KEY,
        credentialCount: ready ? Object.keys(doc?.entries ?? {}).filter((ref) => ref !== CANARY_REF).length : credentialCount,
        keyfilePresent: false,
      };
      try {
        await readFile(keyFile, 'utf8');
        result.keyfilePresent = true;
      } catch {
        result.keyfilePresent = false;
      }
      if (!ready) {
        result.ready = false;
        result.protection = current ? protectionOf(current) : null;
        if (blocked) {
          result.code = blocked.code;
          result.message = blocked.message;
          result.path = blocked.path;
        }
      }
      return result;
    },

    async set({ kind, label, secret, ref }) {
      await ensureReady();
      const material = /** @type {Buffer} */ (key);
      const current = /** @type {any} */ (doc);
      if (kind !== 'password' && kind !== 'privateKey') throw new Error('kind 必须是 password 或 privateKey');
      if (typeof secret !== 'string') throw new Error('secret 必须是字符串');

      const credentialRef = ref && REF_PATTERN.test(ref) ? ref : 'c_' + randomBytes(8).toString('hex');
      if (credentialRef === CANARY_REF) throw new Error('该引用名是保留的');

      const sealed = encrypt(secret, material);
      const next = {
        ...current,
        entries: {
          ...current.entries,
          [credentialRef]: {
            iv: sealed.iv.toString('base64'),
            authTag: sealed.authTag.toString('base64'),
            ciphertext: sealed.ciphertext.toString('base64'),
            kind,
            label: String(label ?? '').slice(0, 128),
            createdAt: Date.now(),
          },
        },
      };
      delete next.updatedAt;
      await enqueue(() => persist(next));
      return { credentialRef };
    },

    async get(ref) {
      await ensureReady();
      const current = /** @type {any} */ (doc);
      const entry = current?.entries?.[ref];
      if (!entry) return null;
      const plaintext = decrypt(entry, /** @type {Buffer} */ (key));
      const secret = plaintext.toString('utf8');
      plaintext.fill(0);
      return { kind: entry.kind, label: entry.label, createdAt: entry.createdAt, secret };
    },

    async remove(ref) {
      if (ref === CANARY_REF) return false;
      await ensureReady();
      const current = /** @type {any} */ (doc);
      if (!current?.entries?.[ref]) return false;
      const entries = { ...current.entries };
      delete entries[ref];
      const next = { ...current, entries };
      delete next.updatedAt;
      await enqueue(() => persist(next));
      return true;
    },

    async list() {
      await ensureReady();
      const entries = /** @type {any} */ (doc)?.entries ?? {};
      return Object.entries(entries)
        .filter(([ref]) => ref !== CANARY_REF)
        .map(([ref, entry]) => ({
          ref,
          kind: /** @type {any} */ (entry).kind,
          label: /** @type {any} */ (entry).label,
          createdAt: /** @type {any} */ (entry).createdAt,
        }));
    },
  };
}
