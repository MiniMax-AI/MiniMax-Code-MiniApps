// @ts-check
/**
 * One-time tickets for tunnel upgrades.
 *
 * The page asks the API for a ticket bound to a session id; the WebSocket
 * upgrade then consumes it exactly once within a short window, so a tunnel URL
 * cannot be replayed.
 */

import { randomBytes } from 'node:crypto';

const TTL_MS = 60_000;

/**
 * @param {{ ttlMs?: number }} [options]
 */
export function createTicketStore(options = {}) {
  const ttlMs = options.ttlMs ?? TTL_MS;
  /** @type {Map<string, { sessionId: string, expiresAt: number }>} */
  const tickets = new Map();

  function sweep() {
    const now = Date.now();
    for (const [key, value] of tickets) {
      if (value.expiresAt <= now) tickets.delete(key);
    }
  }

  return {
    /** @param {string} sessionId */
    issue(sessionId) {
      sweep();
      const ticket = randomBytes(24).toString('base64url');
      tickets.set(ticket, { sessionId, expiresAt: Date.now() + ttlMs });
      return ticket;
    },

    /**
     * Consume a ticket for the given session.
     * @param {string} ticket
     * @param {string} sessionId
     */
    consume(ticket, sessionId) {
      sweep();
      const found = tickets.get(ticket);
      if (!found) return false;
      tickets.delete(ticket);
      if (found.expiresAt <= Date.now()) return false;
      return found.sessionId === sessionId;
    },

    get size() {
      return tickets.size;
    },
  };
}

export { TTL_MS as TICKET_TTL_MS };
