/**
 * Shared read-only session rules for the Mini App Node service.
 *
 * The service refuses every write unless the request carries the deployment
 * owner key, so a shared link stays read-only even when the reader drops the
 * `mode=view` parameter or calls the API by hand. The browser hides the
 * management UI on top of that; this module is the part that actually
 * enforces the rule.
 *
 * The key is optional: a local install runs unlocked unless the host sets
 * `PANORAMA_OWNER_KEY` in the environment.
 */

export const OWNER_KEY_HEADER = 'x-panorama-key';
export const READ_ONLY_CODE = 'read_only';
export const READ_ONLY_MESSAGE = '当前为只读分享模式，无法修改内容';

/**
 * @param {string} method
 * @returns {boolean}
 */
export function isWriteMethod(method) {
  const normalized = String(method ?? '').toUpperCase();
  return normalized === 'POST' || normalized === 'PATCH' || normalized === 'PUT' || normalized === 'DELETE';
}

/**
 * Read the owner key from the environment. An empty value means the
 * deployment runs unlocked, which keeps the local install usable.
 * @returns {string}
 */
export function readOwnerKey() {
  try {
    const value = globalThis.process?.env?.PANORAMA_OWNER_KEY;
    return typeof value === 'string' ? value.trim() : '';
  } catch {
    return '';
  }
}

/**
 * Compare two secrets without leaking the position of the first difference.
 * @param {string} expected
 * @param {string} provided
 * @returns {boolean}
 */
export function keysMatch(expected, provided) {
  if (!expected || !provided) return false;
  const length = Math.max(expected.length, provided.length);
  let diff = expected.length === provided.length ? 0 : 1;
  for (let index = 0; index < length; index += 1) {
    const left = index < expected.length ? expected.charCodeAt(index) : 0;
    const right = index < provided.length ? provided.charCodeAt(index) : 0;
    diff |= left ^ right;
  }
  return diff === 0;
}

/**
 * Decide whether a request may perform a write.
 * @param {{ ownerKey: string, provided: string }} options
 * @returns {boolean}
 */
export function canWrite(options) {
  if (!options.ownerKey) return true;
  return keysMatch(options.ownerKey, options.provided);
}

/**
 * Read the public address that shared links should point at. A deployment
 * behind a blocked or hijacked address publishes its own hostname here, so
 * every shared link is reachable for the recipients. A local install has no
 * public address and keeps using the address it is served from.
 * @returns {string}
 */
export function readShareBase() {
  try {
    const value = globalThis.process?.env?.PANORAMA_SHARE_BASE;
    return typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '';
  } catch {
    return '';
  }
}

/**
 * Describe the session of the caller.
 * @param {{ ownerKey: string, provided: string, shareBase?: string }} options
 * @returns {{ canWrite: boolean, locked: boolean, shareBase: string }}
 */
export function describeSession(options) {
  return {
    canWrite: canWrite(options),
    locked: Boolean(options.ownerKey),
    shareBase: typeof options.shareBase === 'string' ? options.shareBase.replace(/\/+$/, '') : '',
  };
}
