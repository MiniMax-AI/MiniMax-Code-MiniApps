// Five-field cron expression utilities: validation, Chinese description and
// future-run forecasting in an IANA timezone. No third-party dependencies.

const MONTH_NAMES = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
  JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
};
const DOW_NAMES = { SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6 };
const DOW_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

const FIELD_DEFS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'dom', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: MONTH_NAMES },
  { name: 'dow', min: 0, max: 7, names: DOW_NAMES },
];

function parseValueToken(token, def) {
  const upper = token.toUpperCase();
  if (def.names && Object.prototype.hasOwnProperty.call(def.names, upper)) {
    return def.names[upper];
  }
  if (!/^\d+$/.test(token)) return null;
  const n = Number(token);
  if (n < def.min || n > def.max) return null;
  return n;
}

function parseField(raw, def, label) {
  const values = new Set();
  const parts = raw.split(',');
  if (parts.length === 0) return { error: `“${label}”为空` };
  for (const part of parts) {
    if (part === '') return { error: `“${label}”含空的取值` };
    const [rangePart, stepPart, extra] = part.split('/');
    if (extra !== undefined) return { error: `“${label}”的步长写法无效` };
    let step = 1;
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart) || Number(stepPart) < 1) {
        return { error: `“${label}”的步长必须是正整数` };
      }
      step = Number(stepPart);
    }
    let start;
    let end;
    if (rangePart === '*') {
      start = def.min;
      end = def.max;
    } else if (rangePart.includes('-')) {
      const pieces = rangePart.split('-');
      if (pieces.length !== 2) return { error: `“${label}”的范围写法无效` };
      const a = parseValueToken(pieces[0], def);
      const b = parseValueToken(pieces[1], def);
      if (a === null || b === null) return { error: `“${label}”的取值超出范围` };
      if (a > b) return { error: `“${label}”的范围起点大于终点` };
      start = a;
      end = b;
    } else {
      const v = parseValueToken(rangePart, def);
      if (v === null) return { error: `“${label}”的取值无效：${rangePart}` };
      if (stepPart !== undefined) {
        start = v;
        end = def.max;
      } else {
        start = v;
        end = v;
      }
    }
    for (let v = start; v <= end; v += step) {
      // Day-of-week: 7 is an alias for Sunday.
      values.add(def.name === 'dow' && v === 7 ? 0 : v);
    }
  }
  if (values.size === 0) return { error: `“${label}”没有匹配的取值` };
  return { values };
}

/**
 * Parse and validate a five-field cron expression.
 * @param {string} expression
 */
export function parseCron(expression) {
  const text = String(expression ?? '').trim();
  if (!text) return { ok: false, error: 'cron 表达式不能为空' };
  const fields = text.split(/\s+/);
  if (fields.length !== 5) {
    return { ok: false, error: '需要 5 个字段：分 时 日 月 周（例如 0 9 * * *）' };
  }
  const labels = ['分钟', '小时', '日', '月', '星期'];
  const parsed = {};
  for (let i = 0; i < 5; i += 1) {
    const result = parseField(fields[i], FIELD_DEFS[i], labels[i]);
    if (result.error) return { ok: false, error: result.error };
    parsed[FIELD_DEFS[i].name] = result.values;
  }
  const domStar = fields[2] === '*';
  const dowStar = fields[4] === '*';
  return { ok: true, expression: text, fields: parsed, domStar, dowStar };
}

function sorted(set) {
  return [...set].sort((a, b) => a - b);
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * Build a short Chinese description of a cron expression. Returns null when the
 * shape is too irregular to describe compactly.
 * @param {string} expression
 */
export function describeCron(expression) {
  const parsed = parseCron(expression);
  if (!parsed.ok) return null;
  const { fields, domStar, dowStar } = parsed;
  const mins = sorted(fields.minute);
  const hours = sorted(fields.hour);
  const doms = sorted(fields.dom);
  const months = sorted(fields.month);
  const dows = sorted(fields.dow);

  const minuteAll = mins.length === 60 && mins[0] === 0 && mins[59] === 59;
  const hourAll = hours.length === 24;

  // Time-of-day part.
  let timeText = null;
  if (minuteAll && hourAll) {
    timeText = '';
  } else if (hourAll) {
    const stepMatch = fields.minute.size > 1 && isArithmetic(mins);
    if (mins.length === 1) {
      const m = mins[0];
      timeText = m === 0 ? '每小时整点' : `每小时第 ${m} 分`;
    } else if (stepMatch) {
      timeText = `每 ${mins[1] - mins[0]} 分钟`;
    } else {
      return null;
    }
  } else if (isArithmetic(hours) && hours.length > 1 && mins.length === 1) {
    timeText = `每 ${hours[1] - hours[0]} 小时（第 ${mins[0]} 分）`;
  } else if (mins.length * hours.length <= 8) {
    const times = [];
    for (const h of hours) {
      for (const m of mins) times.push(`${pad2(h)}:${pad2(m)}`);
    }
    timeText = times.join('、');
  } else {
    return null;
  }

  // Day part.
  let dayPrefix = '每天';
  if (!domStar && dowStar) {
    if (months.length === 12 && months[0] === 1 && months[11] === 12) dayPrefix = `每月 ${doms.join('、')} 日`;
    else dayPrefix = `每年 ${months.join('、')} 月的 ${doms.join('、')} 日`;
  } else if (domStar && !dowStar) {
    if (dows.length === 5 && dows[0] === 1 && dows[4] === 5) dayPrefix = '每个工作日';
    else if (dows.length === 2 && dows[0] === 0 && dows[1] === 6) dayPrefix = '每个周末';
    else if (months.length === 12 && months[0] === 1 && months[11] === 12) {
      dayPrefix = `每${dows.map((d) => DOW_ZH[d].replace('周', '周')).join('、')}`;
    } else dayPrefix = `每年 ${months.join('、')} 月` ;
  } else if (!domStar && !dowStar) {
    dayPrefix = `每月 ${doms.join('、')} 日或每${dows.map((d) => DOW_ZH[d]).join('、')}`;
  } else if (!(months.length === 12 && months[0] === 1 && months[11] === 12)) {
    dayPrefix = `每年 ${months.join('、')} 月`;
  }

  if (timeText === '') return domStar && dowStar && months.length === 12 ? '每分钟' : `${dayPrefix}每分钟`;
  if (mins.length === 1 && hours.length === 1 && mins[0] === 0 && hours[0] === 0 && dayPrefix === '每天') {
    return '每天 00:00';
  }
  if (dayPrefix === '每天' && timeText.startsWith('每')) return timeText;
  if (dayPrefix === '每天' && !timeText.includes(':')) return timeText;
  return `${dayPrefix} ${timeText}`;
}

function isArithmetic(values) {
  if (values.length < 2) return false;
  const step = values[1] - values[0];
  for (let i = 2; i < values.length; i += 1) {
    if (values[i] - values[i - 1] !== step) return false;
  }
  return true;
}

// ---- Timezone helpers -------------------------------------------------------

const formatterCache = new Map();

function zonedFormatter(timeZone) {
  let fmt = formatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatterCache.set(timeZone, fmt);
  }
  return fmt;
}

/** Validate an IANA timezone name. */
export function isValidTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone.trim()) return false;
  try {
    zonedFormatter(timeZone).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

/** Wall-clock parts of an instant in the given timezone. */
export function zonedParts(ms, timeZone) {
  const parts = zonedFormatter(timeZone).formatToParts(new Date(ms));
  const out = {};
  for (const part of parts) {
    if (part.type !== 'literal') out[part.type] = part.value;
  }
  return {
    year: Number(out.year),
    month: Number(out.month),
    day: Number(out.day),
    hour: Number(out.hour) % 24,
    minute: Number(out.minute),
  };
}

function offsetMs(instantMs, timeZone) {
  const p = zonedParts(instantMs, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, Math.floor(((instantMs % 60000) + 60000) % 60000 / 1000) * 1000);
  return asUtc - instantMs;
}

/**
 * Convert a wall-clock date/time in a timezone to a UTC instant (ms).
 * Returns null when the local time does not exist (DST gap).
 */
function wallToInstant(year, month, day, hour, minute, timeZone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let offset = offsetMs(guess, timeZone);
  let instant = guess - offset;
  const offset2 = offsetMs(instant, timeZone);
  if (offset2 !== offset) {
    instant = guess - offset2;
  }
  const back = zonedParts(instant, timeZone);
  if (
    back.year !== year || back.month !== month || back.day !== day ||
    back.hour !== hour || back.minute !== minute
  ) {
    // DST gap or overlap: nudge forward and check once more.
    const retry = instant + (offset2 - offset) * 2 + 0;
    const back2 = zonedParts(retry, timeZone);
    if (
      back2.year === year && back2.month === month && back2.day === day &&
      back2.hour === hour && back2.minute === minute
    ) {
      return retry;
    }
    return null;
  }
  return instant;
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Compute the next `count` run instants (ms) strictly after `fromMs` for a cron
 * expression interpreted in `timeZone`. Returns [] when nothing matches within
 * four years (e.g. 0 0 31 2 *).
 */
export function nextRuns(expression, timeZone, fromMs, count = 8) {
  const parsed = parseCron(expression);
  if (!parsed.ok) return [];
  if (!isValidTimeZone(timeZone)) return [];
  const { fields, domStar, dowStar } = parsed;
  const mins = sorted(fields.minute);
  const hours = sorted(fields.hour);
  const doms = fields.dom;
  const months = fields.month;
  const dows = fields.dow;

  const startWall = zonedParts(fromMs, timeZone);
  const results = [];
  let year = startWall.year;
  let month = startWall.month;
  let day = startWall.day;

  for (let guard = 0; guard < 1500 && results.length < count; guard += 1) {
    if (!months.has(month)) {
      // Skip to the first day of the next valid month.
      month += 1;
      if (month > 12) { month = 1; year += 1; }
      day = 1;
      continue;
    }
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    const domOk = doms.has(day);
    const dowOk = dows.has(weekday);
    let dayMatches;
    if (domStar && dowStar) dayMatches = true;
    else if (domStar) dayMatches = dowOk;
    else if (dowStar) dayMatches = domOk;
    else dayMatches = domOk || dowOk;

    if (dayMatches) {
      for (const hour of hours) {
        for (const minute of mins) {
          const instant = wallToInstant(year, month, day, hour, minute, timeZone);
          if (instant === null || instant <= fromMs) continue;
          results.push(instant);
          if (results.length >= count) break;
        }
        if (results.length >= count) break;
      }
    }
    day += 1;
    if (day > daysInMonth(year, month)) {
      day = 1;
      month += 1;
      if (month > 12) { month = 1; year += 1; }
    }
  }
  return results.sort((a, b) => a - b).slice(0, count);
}
