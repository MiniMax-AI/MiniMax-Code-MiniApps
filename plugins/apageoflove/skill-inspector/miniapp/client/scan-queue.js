// A queue for scan requests that arrive while a scan is already running: a file the Host opens, or
// a second click on the scan button, waits for the current scan instead of being dropped.
//
// It lives in its own module so the test suite can drive it in Node, without a page.

export function createScanQueue() {
  const waiting = [];
  let running = false;
  return {
    /**
     * @param {string} value
     * @returns {{ started: true, value: string } | { started: false, queued: number }}
     */
    submit(value) {
      if (running) {
        waiting.push(value);
        return { started: false, queued: waiting.length };
      }
      running = true;
      return { started: true, value };
    },

    /**
     * Ends the running scan and hands back the next queued request, if there is one.
     *
     * @returns {string | undefined}
     */
    done() {
      running = false;
      if (waiting.length === 0) return undefined;
      running = true;
      return waiting.shift();
    },

    /** How many requests are waiting. */
    get size() {
      return waiting.length;
    },

    /** Whether a scan is running right now. */
    get running() {
      return running;
    },
  };
}
