// @ts-check
/**
 * Host identity fingerprints.
 *
 * Both protocols pin a SHA-256 fingerprint in the OpenSSH spelling
 * ("SHA256:" + unpadded base64), so the string this module returns is the one
 * `ssh-keygen -lf` prints for an SSH host key, and the same bytes OpenSSL shows
 * as hex for an X.509 certificate. One spelling, one comparison, one thing to
 * show the user.
 */

import { createHash } from 'node:crypto';

/**
 * One SSH "string" from the wire format: uint32 big-endian length + bytes.
 *
 * @param {Buffer} buffer
 * @param {number} offset
 * @returns {{ value: Buffer, next: number }}
 */
function readString(buffer, offset) {
  if (offset + 4 > buffer.length) throw new Error('主机密钥数据被截断');
  const length = buffer.readUInt32BE(offset);
  const start = offset + 4;
  const end = start + length;
  if (end > buffer.length) throw new Error('主机密钥数据被截断');
  return { value: buffer.subarray(start, end), next: end };
}

/**
 * "SHA256:" + unpadded base64 of the SHA-256 digest.
 * @param {Buffer} bytes
 */
export function sha256Fingerprint(bytes) {
  return 'SHA256:' + createHash('sha256').update(bytes).digest('base64').replace(/=+$/, '');
}

/**
 * Describe the host key ssh2 hands to hostVerifier.
 *
 * The buffer is the SSH wire encoding (algorithm name, then the key material),
 * so the algorithm comes from the key itself instead of being guessed from the
 * negotiated kex. Hashing the whole blob - not only the key material - is what
 * OpenSSH does, which keeps the two fingerprints comparable.
 *
 * @param {Buffer} key
 * @returns {{ algorithm: string, fingerprint: string }}
 */
export function sshHostKeyInfo(key) {
  if (!Buffer.isBuffer(key) || key.length < 12) throw new Error('主机密钥数据不完整');
  const { value: algorithmBytes } = readString(key, 0);
  const algorithm = algorithmBytes.toString('latin1');
  // The algorithm name is an ASCII token; anything else means this is not a key.
  if (!/^[a-z0-9@.-]{3,64}$/i.test(algorithm)) throw new Error('主机密钥算法名不可识别');
  return { algorithm, fingerprint: sha256Fingerprint(key) };
}

/**
 * Describe a peer certificate.
 *
 * `authorized` is Node's own verdict against the system trust store: it is
 * reported to the user ("CA-signed" vs "self-signed") and decides whether a
 * first connection needs a prompt at all.
 *
 * @param {any} certificate result of TLSSocket#getPeerCertificate()
 * @param {{ authorized?: boolean }} [options]
 * @returns {{ algorithm: string, fingerprint: string, authorized: boolean, subject: string, issuer: string, validTo: string }}
 */
export function certificateInfo(certificate, options = {}) {
  const raw = certificate?.raw;
  if (!Buffer.isBuffer(raw) || raw.length === 0) throw new Error('服务端没有提供证书');

  /** @param {any} name */
  const label = (name) => {
    if (!name) return '';
    if (typeof name === 'string') return name;
    const parts = [name.CN, name.O, name.OU].filter(Boolean);
    return parts.length ? parts.join(' / ') : '';
  };

  return {
    algorithm: 'sha256',
    fingerprint: sha256Fingerprint(raw),
    authorized: Boolean(options.authorized),
    subject: label(certificate.subject) || '(无主题)',
    issuer: label(certificate.issuer) || '(无签发者)',
    validTo: String(certificate.valid_to ?? ''),
  };
}

/**
 * The same description for a live TLS socket.
 * @param {import('node:tls').TLSSocket} socket
 */
export function tlsPeerInfo(socket) {
  return certificateInfo(socket.getPeerCertificate(), { authorized: socket.authorized === true });
}
