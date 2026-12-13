// @ts-check
/**
 * Consent broker: one pending host-identity question per session.
 *
 * The connection really is paused while the user decides - both protocols can
 * hold their handshake open (ssh2's hostVerifier callback and the gateway-side
 * TLS handshake before the RDCleanPath response), so no credential and no RDP
 * byte is exchanged until the answer arrives. That is the whole point of
 * trust-on-first-use: the decision happens before authentication, not after.
 *
 * A question is dropped after CONSENT_WINDOW_MS so a forgotten dialog cannot
 * hold a socket (and a session slot) open forever.
 */

export const CONSENT_WINDOW_MS = 150_000;

/**
 * @param {{ timeoutMs?: number }} [options]
 */
export function createConsentBroker(options = {}) {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : CONSENT_WINDOW_MS;
  /**
   * @type {Map<string, {
   *   prompt: any,
   *   settle: (result: { accept: boolean, reason: string }) => void,
   *   timer: any,
   * }>}
   */
  const pending = new Map();

  /** @param {string} id */
  function drop(id) {
    const entry = pending.get(id);
    if (!entry) return null;
    pending.delete(id);
    clearTimeout(entry.timer);
    return entry;
  }

  return {
    /**
     * Ask the user about one identity.
     *
     * Registers before returning, so a caller can broadcast the prompt right
     * away without racing a very fast answer.
     *
     * @param {string} id session id
     * @param {any} prompt what the page has to show (kind, host, algorithm, fingerprint, ...)
     * @returns {Promise<{ accept: boolean, reason: string }>}
     */
    ask(id, prompt) {
      drop(id);
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          const entry = drop(id);
          if (entry) entry.settle({ accept: false, reason: 'timeout' });
        }, timeoutMs);
        timer.unref?.();
        pending.set(id, {
          prompt,
          timer,
          settle: (result) => resolve(result),
        });
      });
    },

    /**
     * Answer a pending question.
     * @param {string} id
     * @param {boolean} accept
     * @returns {boolean} false when nothing was waiting (already answered, timed out, or never asked)
     */
    answer(id, accept) {
      const entry = drop(id);
      if (!entry) return false;
      entry.settle({ accept: Boolean(accept), reason: 'user' });
      return true;
    },

    /**
     * Abandon a pending question because its transport went away.
     * @param {string} id
     * @param {string} [reason]
     */
    cancel(id, reason = 'cancelled') {
      const entry = drop(id);
      if (!entry) return false;
      entry.settle({ accept: false, reason });
      return true;
    },

    /** The prompt currently waiting for this session, or null. */
    peek(id) {
      const entry = pending.get(id);
      return entry ? { ...entry.prompt } : null;
    },

    /** Abandon every question (gateway shutdown). */
    cancelAll(reason = 'shutdown') {
      for (const id of [...pending.keys()]) {
        const entry = drop(id);
        if (entry) entry.settle({ accept: false, reason });
      }
    },
  };
}
