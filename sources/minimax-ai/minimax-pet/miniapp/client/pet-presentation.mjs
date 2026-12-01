import { t } from './i18n.mjs';

export function aggregateText(counts, locale) {
  if (!counts) return '';
  // 1,204 in English and 1,204 in Chinese both read fine, but a locale-aware formatter
  // keeps other locales correct if one is added later.
  const number = (value) => new Intl.NumberFormat(locale).format(value ?? 0);
  return t('tasks.summaryText', {
    total: number(counts.total), running: number(counts.running), completed: number(counts.completed),
    error: number(counts.error), aborted: number(counts.aborted), idle: number(counts.idle),
  });
}

export function notificationItems(items) {
  return items.filter((item) => item.needsAnswer === true || ['completed', 'error'].includes(item.displayStatus))
    .sort((a, b) => Number(b.needsAnswer === true) - Number(a.needsAnswer === true));
}

export const noticeKey = (item) => item?.reminderKey || item?.sessionId;

export function visibleNotices(items, options) {
  return (Array.isArray(items) ? items : []).filter((item) => noticeRemaining(item, options) !== 0);
}

/** Milliseconds left before `item` hides, or null when it never does. */
export function noticeRemaining(item, { shownAt = new Map(), now = Date.now(), timeoutSeconds = 0, pausedAt = 0 } = {}) {
  const completed = item?.displayStatus === 'completed';
  const duration = (completed ? 5 : timeoutSeconds) * 1000;
  if (!(duration > 0) || item?.needsAnswer === true) return null;
  const key = noticeKey(item);
  const since = shownAt instanceof Map ? shownAt.get(key) : shownAt?.[key];
  if (!Number.isFinite(since)) return duration;
  const clock = !completed && pausedAt ? Math.max(since, pausedAt) : now;
  return Math.max(0, duration - (clock - since));
}

export function notificationText(item, previews = {}) {
  if (item.needsAnswer === true) return t('status.needsAnswer');
  return previews[item.sessionId] || (item.displayStatus === 'error' ? t('desk.noticeError') : t('desk.noticeCompleted'));
}

// A task snapshot may refresh while its animation has already settled into calm idle.
export function createAnimationGate(player, onError = () => {}) {
  let previous = null;
  return {
    apply(state, key, { loop = false } = {}) {
      const identity = `${key}:${state}:${loop}`;
      if (previous === identity && player.state === state) return false;
      previous = identity;
      void player.play(state, { loop }).catch(onError);
      return true;
    },
    invalidate() { previous = null; },
  };
}
