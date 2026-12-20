/*
 * Helpers for the motion on the board.
 *
 * The page loads this file before app.js. The Node tests load it as well, so
 * every helper here stays free of DOM access: the page decides what to do with
 * the numbers, this file only does the maths.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.TaskBoardMotion = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /**
   * @param {number} value
   * @returns {number}
   */
  function clamp01(value) {
    if (!Number.isFinite(value)) return 0;
    if (value < 0) return 0;
    if (value > 1) return 1;
    return value;
  }

  /**
   * A soft overshoot: the card arrives a bit too fast and settles back.
   * @param {number} progress
   * @returns {number}
   */
  function easeSpring(progress) {
    const t = clamp01(progress);
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    const c1 = 1.2;
    const c3 = c1 + 1;
    const p = t - 1;
    return 1 + c3 * p * p * p + c1 * p * p;
  }

  /**
   * The number a counter shows at a given moment. The counter never shows a
   * value that lies beyond the start or the target.
   * @param {number} from
   * @param {number} to
   * @param {number} progress
   * @returns {number}
   */
  function counterAt(from, to, progress) {
    if (!Number.isFinite(from) || !Number.isFinite(to)) return to;
    if (from === to) return to;
    const eased = 1 - Math.pow(1 - clamp01(progress), 3);
    const value = from + (to - from) * eased;
    if (to > from) return Math.min(to, Math.floor(value));
    return Math.max(to, Math.ceil(value));
  }

  /**
   * How far a card has to travel to reach its new place.
   * @param {{ left: number, top: number } | null} previous
   * @param {{ left: number, top: number } | null} next
   * @returns {{ dx: number, dy: number }}
   */
  function flipDelta(previous, next) {
    if (!previous || !next) return { dx: 0, dy: 0 };
    const dx = Number(previous.left) - Number(next.left);
    const dy = Number(previous.top) - Number(next.top);
    return { dx: Number.isFinite(dx) ? dx : 0, dy: Number.isFinite(dy) ? dy : 0 };
  }

  /**
   * A card that barely moved should not be animated at all.
   * @param {number} dx
   * @param {number} dy
   * @returns {boolean}
   */
  function shouldFlip(dx, dy) {
    return Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5;
  }

  /**
   * New cards arrive one after another, but the queue never gets long.
   * @param {number} index
   * @param {number} step
   * @param {number} limit
   * @returns {number}
   */
  function cascadeDelay(index, step, limit) {
    const s = Number.isFinite(step) && step > 0 ? step : 0;
    const max = Number.isFinite(limit) && limit >= 0 ? limit : Infinity;
    const position = Number.isFinite(index) && index > 0 ? index : 0;
    return Math.min(position, max) * s;
  }

  /**
   * @returns {boolean}
   */
  function prefersReducedMotion() {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    try {
      return Boolean(window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch {
      return false;
    }
  }

  /**
   * @returns {boolean}
   */
  function supportsViewTransitions() {
    if (typeof document === 'undefined') return false;
    return typeof document.startViewTransition === 'function';
  }

  return {
    clamp01,
    easeSpring,
    counterAt,
    flipDelta,
    shouldFlip,
    cascadeDelay,
    prefersReducedMotion,
    supportsViewTransitions,
  };
});
