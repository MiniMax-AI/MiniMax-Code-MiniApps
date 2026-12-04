// @ts-check

/**
 * The failure codes the Host vouches for: the turn certainly did not happen, so the chat may go
 * on and the request stays the user's to send again.
 *
 * The live path and the restart recovery read the same list, so a failure one of them calls
 * clean is clean for the other as well.
 */
export const CLEAN_FAILURE_CODES = new Set([
  'BUSY', 'NOT_PERMITTED', 'INVALID_ARGUMENTS', 'AGENT_UNAVAILABLE', 'SESSION_NOT_FOUND',
]);

/**
 * A reply nobody can vouch for.
 *
 * The Host may have taken the turn before it failed, so nobody can say whether the request was
 * answered. A reply that never finished is such a reply, and so is a failure the Host does not
 * vouch for: a timeout says the turn may have run, while the codes in `CLEAN_FAILURE_CODES` say
 * it did not.
 *
 * @param {any} reply
 * @returns {boolean}
 */
export function replyOutcomeUnknown(reply) {
  return replyDeliveryState(reply) === 'uncertain';
}

/**
 * A reply that answers the request: the turn finished and it produced an answer.
 *
 * A reply that failed is not one — the Host may have taken the turn before the failure, so the
 * outcome is unknown and the request must not be declared delivered. A pass is one: the Bot
 * finished the turn and had nothing to add, which is what the live path records as delivered.
 *
 * @param {any} reply
 * @returns {boolean}
 */
export function replyDelivered(reply) {
  return reply?.status === 'done' || reply?.status === 'pass';
}

/**
 * A reply that failed before the Host ever took the turn: the work was never done, so the
 * request is still the user's to send again.
 *
 * The reply carries the words to resend only when the Host never took the turn, so its presence
 * is the proof. A reply that never reached a session says the same thing: a thrown failure has
 * no session unless the Host had already started the turn.
 *
 * @param {any} reply
 * @returns {boolean}
 */
export function replyNeverReachedHost(reply) {
  if (reply?.status !== 'error') return false;
  if (!CLEAN_FAILURE_CODES.has(reply?.errorCode)) return false;
  if (typeof reply?.retryInput === 'string' && reply.retryInput.length > 0) return true;
  return !reply?.sessionId;
}

/**
 * The state a user's line carries after a turn.
 *
 * The live path writes this onto the line; the restart recovery arrives at the same state by
 * reading the replies of that turn.
 *
 * @param {{errorCode?: string, safeToContinue?: boolean, pendingQuestion?: boolean, skipped?: boolean, accepted?: boolean} | undefined} result
 * @returns {'uncertain' | 'cancelled' | 'delivered' | 'failed'}
 */
export function deliveryState(result) {
  if (result?.errorCode === 'AGENT_OUTCOME_UNKNOWN' || (result?.safeToContinue === false && !result?.pendingQuestion)) {
    return 'uncertain';
  }
  if (result?.skipped) return 'cancelled';
  if (result?.accepted) return 'delivered';
  return 'failed';
}

/**
 * What one reply says about the request it answers.
 *
 * The live path writes the same states onto the user's line when the turn ends; the restart
 * recovery reads them off the reply, because the reply is written before that verdict lands and
 * a process that stops in between leaves the request in flight.
 *
 * @param {any} reply
 * @returns {'delivered' | 'uncertain' | 'failed' | 'cancelled'}
 */
export function replyDeliveryState(reply) {
  // The Host answered with an error of its own: the turn happened and the answer was a failure.
  // The request was delivered, which is what the live path records for it.
  if (reply?.status === 'error' && reply?.errorReason !== undefined) return 'delivered';
  if (replyDelivered(reply)) return 'delivered';
  // The turn was dropped before it reached the Agent: nobody was asked anything.
  if (reply?.status === 'aborted') return 'cancelled';
  if (replyNeverReachedHost(reply)) return 'failed';
  return 'uncertain';
}

/**
 * What several replies say about one request.
 *
 * An unknown outcome outranks the rest: one reply nobody can vouch for is enough to hold the
 * request back, even when another reply says the turn finished.
 *
 * @param {Array<'delivered' | 'uncertain' | 'failed' | 'cancelled'>} states
 * @returns {'delivered' | 'uncertain' | 'failed' | 'cancelled' | 'pending'}
 */
export function mergeDeliveryStates(states) {
  if (states.includes('uncertain')) return 'uncertain';
  if (states.includes('delivered')) return 'delivered';
  if (states.includes('failed')) return 'failed';
  if (states.includes('cancelled')) return 'cancelled';
  return 'pending';
}
