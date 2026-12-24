/**
 * The answer shape for the navigation queries.
 *
 * This shape is a contract, not an internal convenience: it is fixed field for
 * field by the evaluation pack that grades these answers, and the controls read
 * nothing else. Three of its fields exist only so that an answer can be judged
 * rather than believed:
 *
 *   - `tier` says how the target was reached, and `exact` is a promise (below).
 *   - `unresolved[].reason` says why a site in range produced no answer, drawn
 *     from a closed vocabulary. An unreasoned non-answer is a deviation.
 *   - `scope` states the denominator. A precision figure without the set it
 *     was measured over is not a result, so every answer carries what was
 *     searched and what was deliberately left out.
 */
export {};
//# sourceMappingURL=types.js.map