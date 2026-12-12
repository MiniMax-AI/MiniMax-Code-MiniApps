// Wall-clock behaviour schedule for the desktop pet (local patch).
//
// Upstream plays one animation per task status, so "eating" showed up whenever any
// task was running and "drinking" whenever one finished. These rules own the clock
// instead: the pet eats, drinks, sleeps and plays with the ball only when written here.

export const DEFAULT_SCHEDULE = Object.freeze({
  enabled: true,
  hoverPlay: false,
  keepCompletionDrink: true,
  eat: { enabled: true, at: '11:58', durationSec: 60 },
  drink: { enabled: true, everyMin: 30, durationSec: 10 },
  sleep: { enabled: true, from: '13:00', to: '13:30' },
  play: { enabled: true, everyMin: 45, durationSec: 60 },
});

const DAY_SECONDS = 86400;

/** The bubble the pet raises when a routine action starts, per action kind. */
export const SCHEDULE_BUBBLE = Object.freeze({
  eat: Object.freeze({ title: 'desk.scheduleEat', text: 'desk.scheduleEatHint' }),
  drink: Object.freeze({ title: 'desk.scheduleDrink', text: 'desk.scheduleDrinkHint' }),
  sleep: Object.freeze({ title: 'desk.scheduleSleep', text: 'desk.scheduleSleepHint' }),
  play: Object.freeze({ title: 'desk.schedulePlay', text: 'desk.schedulePlayHint' }),
});

/** @returns {{ title: string, text: string } | null} */
export function scheduleBubble(kind) {
  return Object.hasOwn(SCHEDULE_BUBBLE, kind) ? SCHEDULE_BUBBLE[kind] : null;
}

const clampInt = (value, min, max, fallback) => {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
};

/** "HH:MM" -> minutes since midnight. Invalid text falls back to the default. */
export function parseClock(text, fallback = 0) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(text ?? '').trim());
  if (!match) return fallback;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours > 23 || minutes > 59) return fallback;
  return hours * 60 + minutes;
}

export function formatClock(minutes) {
  const total = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

const clockText = (value, fallback) => {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^\d{1,2}:\d{2}$/.test(text) ? text : fallback;
};

const boolOf = (value, fallback) => (typeof value === 'boolean' ? value : fallback);

/** Clamps every field so a bad edit can never break the clock. */
export function normalizeSchedule(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const base = DEFAULT_SCHEDULE;
  const eat = source.eat && typeof source.eat === 'object' ? source.eat : {};
  const drink = source.drink && typeof source.drink === 'object' ? source.drink : {};
  const sleep = source.sleep && typeof source.sleep === 'object' ? source.sleep : {};
  const play = source.play && typeof source.play === 'object' ? source.play : {};
  return {
    enabled: boolOf(source.enabled, base.enabled),
    hoverPlay: boolOf(source.hoverPlay, base.hoverPlay),
    keepCompletionDrink: boolOf(source.keepCompletionDrink, base.keepCompletionDrink),
    eat: {
      enabled: boolOf(eat.enabled, base.eat.enabled),
      at: clockText(eat.at, base.eat.at),
      durationSec: clampInt(eat.durationSec, 5, 3600, base.eat.durationSec),
    },
    drink: {
      enabled: boolOf(drink.enabled, base.drink.enabled),
      everyMin: clampInt(drink.everyMin, 1, 1440, base.drink.everyMin),
      durationSec: clampInt(drink.durationSec, 5, 3600, base.drink.durationSec),
    },
    sleep: {
      enabled: boolOf(sleep.enabled, base.sleep.enabled),
      from: clockText(sleep.from, base.sleep.from),
      to: clockText(sleep.to, base.sleep.to),
    },
    play: {
      enabled: boolOf(play.enabled, base.play.enabled),
      everyMin: clampInt(play.everyMin, 1, 1440, base.play.everyMin),
      durationSec: clampInt(play.durationSec, 5, 3600, base.play.durationSec),
    },
  };
}

const secondsOfDay = (date) => date.getHours() * 3600 + date.getMinutes() * 60 + date.getSeconds();
const dayKey = (date) => `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;

/**
 * The action that should play right now, or null when nothing is scheduled.
 * Priority: sleep > eat > ball play > drink.
 */
export function scheduleAnimation(now, config) {
  const cfg = normalizeSchedule(config);
  if (!cfg.enabled) return null;
  const date = now instanceof Date ? now : new Date(now);
  const seconds = secondsOfDay(date);
  const day = dayKey(date);

  if (cfg.sleep.enabled) {
    const from = parseClock(cfg.sleep.from, parseClock(DEFAULT_SCHEDULE.sleep.from));
    const to = parseClock(cfg.sleep.to, parseClock(DEFAULT_SCHEDULE.sleep.to));
    const start = Math.min(from, to) * 60;
    const end = Math.max(from, to) * 60;
    const inside = end > start ? seconds >= start && seconds < end : seconds >= start || seconds < end;
    if (inside) return { kind: 'sleep', state: 'waiting', key: `schedule:sleep:${day}:${start}` };
  }

  if (cfg.eat.enabled) {
    const start = parseClock(cfg.eat.at, parseClock(DEFAULT_SCHEDULE.eat.at)) * 60;
    const offset = (seconds - start + DAY_SECONDS) % DAY_SECONDS;
    if (offset < cfg.eat.durationSec) return { kind: 'eat', state: 'running', key: `schedule:eat:${day}:${start}` };
  }

  if (cfg.play.enabled) {
    const period = cfg.play.everyMin * 60;
    const offset = seconds % period;
    if (offset < cfg.play.durationSec) {
      const index = Math.floor(seconds / period);
      const state = index % 2 === 0 ? 'running-right' : 'running-left';
      return { kind: 'play', state, key: `schedule:play:${day}:${index}` };
    }
  }

  if (cfg.drink.enabled) {
    const period = cfg.drink.everyMin * 60;
    const offset = seconds % period;
    if (offset < cfg.drink.durationSec) return { kind: 'drink', state: 'review', key: `schedule:drink:${day}:${Math.floor(seconds / period)}` };
  }

  return null;
}

/** The next scheduled action, for the settings panel. */
export function scheduleNextEvent(now, config) {
  const cfg = normalizeSchedule(config);
  if (!cfg.enabled) return null;
  const date = now instanceof Date ? now : new Date(now);
  const seconds = secondsOfDay(date);
  const candidates = [];

  if (cfg.sleep.enabled) {
    const from = parseClock(cfg.sleep.from, parseClock(DEFAULT_SCHEDULE.sleep.from)) * 60;
    candidates.push({ kind: 'sleep', delta: (from - seconds + DAY_SECONDS) % DAY_SECONDS || DAY_SECONDS });
  }
  if (cfg.eat.enabled) {
    const start = parseClock(cfg.eat.at, parseClock(DEFAULT_SCHEDULE.eat.at)) * 60;
    candidates.push({ kind: 'eat', delta: (start - seconds + DAY_SECONDS) % DAY_SECONDS || DAY_SECONDS });
  }
  for (const [kind, rule] of [['play', cfg.play], ['drink', cfg.drink]]) {
    if (!rule.enabled) continue;
    const period = rule.everyMin * 60;
    const offset = seconds % period;
    candidates.push({ kind, delta: offset < rule.durationSec ? rule.durationSec - offset : period - offset });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => a.delta - b.delta);
  const best = candidates[0];
  const at = new Date(date.getTime() + best.delta * 1000);
  return { kind: best.kind, atMs: at.getTime(), clock: formatClock(at.getHours() * 60 + at.getMinutes()) };
}

const STORAGE_KEY = 'minimax-pet.schedule.v1';

export function loadSchedule(storage) {
  try {
    const raw = storage?.getItem?.(STORAGE_KEY);
    if (!raw) return normalizeSchedule(null);
    return normalizeSchedule(JSON.parse(raw));
  } catch {
    return normalizeSchedule(null);
  }
}

export function saveSchedule(storage, config) {
  const cfg = normalizeSchedule(config);
  try {
    storage?.setItem?.(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // Private mode or a blocked storage keeps the schedule for this run only.
  }
  return cfg;
}