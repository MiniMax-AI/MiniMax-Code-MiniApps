// engine.mjs — 万能提醒：日期工具、节假日避让与提醒实例计算
// 记录 #13：数据表格备注支持按本机文件路径实时读取（readLiveTable/resolveNoteTable），其余逻辑仍为纯函数
import { statSync, readFileSync } from 'node:fs';
import { computeProgress, healthPeriodKey } from './health.mjs';
import { parseTableBuffer, extOf, TABLE_MAX_BYTES } from './table.mjs';

export const STATUTORY_HOLIDAY_NAMES = ['元旦', '春节', '清明节', '劳动节', '端午节', '中秋节', '国庆节'];

export const POLICY_LABELS = {
  none: '不调整',
  advance: '提前到节前最近工作日',
  delay: '顺延到节后最近工作日',
};

export const VALID_POLICIES = ['inherit', 'none', 'advance', 'delay'];
// 到期日避让：法定节假日额外支持「提前/顺延到最近的相同星期」；周末仍只用旧 3 值
export const HOLIDAY_POLICIES = ['inherit', 'none', 'advance', 'delay', 'advanceWeekday', 'delayWeekday'];
export const WEEKEND_POLICIES = ['inherit', 'none', 'advance', 'delay'];
export const DUE_CYCLE_UNITS = ['week', 'month', 'quarter', 'halfYear', 'year'];
// 「周期第 # 天」模式（mode='day'）：不含 week；上限按各周期天数下限取整
export const DUE_CYCLE_DAY_UNITS = ['month', 'quarter', 'halfYear', 'year'];
export const DUE_CYCLE_DAY_CAPS = { month: 28, quarter: 90, halfYear: 181, year: 365 };
export function dueCycleDayCap(unit) {
  return Object.prototype.hasOwnProperty.call(DUE_CYCLE_DAY_CAPS, unit) ? DUE_CYCLE_DAY_CAPS[unit] : null;
}
export const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
// 批次 C35：MCP 英文兜底用的英文星期名（0 = Sunday … 6 = Saturday，与 WEEKDAY_NAMES 同序）
export const WEEKDAY_NAMES_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function isValidYmd(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isValidMonthDay(s) {
  return typeof s === 'string' && /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s);
}

export function isValidTime(s) {
  return typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
}

function utcOf(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function fmtUtc(dt) {
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function addDays(s, n) {
  const dt = utcOf(s);
  dt.setUTCDate(dt.getUTCDate() + n);
  return fmtUtc(dt);
}

// 按年偏移，2 月 29 日落到平年时取 2 月 28 日；始终基于锚点日期计算，避免连续偏移漂移
export function addYears(s, n) {
  const [y, m, d] = s.split('-').map(Number);
  const ny = y + n;
  const lastDay = new Date(Date.UTC(ny, m, 0)).getUTCDate();
  const nd = Math.min(d, lastDay);
  return `${ny}-${pad2(m)}-${pad2(nd)}`;
}

export function diffDays(a, b) {
  return Math.round((utcOf(a).getTime() - utcOf(b).getTime()) / 86400000);
}

export function weekdayOf(s) {
  return utcOf(s).getUTCDay(); // 0 = 周日
}

export function yearOf(s) {
  return Number(s.slice(0, 4));
}

export function localToday(now = new Date()) {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

export function localDateTime(dateStr, timeStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm, 0, 0);
}

// 批次 C24：周末日设置（0=周日 … 6=周六，与 Date.getDay() 一致）；缺省/非数组回落默认 [0,6]
// 空数组合法（表示没有固定周末，每天都算工作日）；选满 7 天无工作日 → 回落默认
export const DEFAULT_WEEKEND_DAYS = [0, 6];
const DEFAULT_WEEKEND_DAYS_SET = new Set(DEFAULT_WEEKEND_DAYS);
export function normalizeWeekendDays(value) {
  if (!Array.isArray(value)) return DEFAULT_WEEKEND_DAYS.slice();
  const out = [];
  for (const item of value) {
    const n = Number(item);
    if (!Number.isInteger(n) || n < 0 || n > 6) continue;
    if (!out.includes(n)) out.push(n);
  }
  out.sort((a, b) => a - b);
  if (out.length >= 7) return DEFAULT_WEEKEND_DAYS.slice();
  return out;
}

// 只有「已确认」的年份才参与避让判断；草稿状态不参与，避免用不完整数据误调日期
// options.weekendDays：自定义周末日（0=周日 … 6=周六）；缺省 [0,6]
export function buildHolidayIndex(holidaysStore, options = {}) {
  const weekendDays = new Set(normalizeWeekendDays(options?.weekendDays));
  const years = holidaysStore?.years || {};
  const confirmedYears = new Set();
  const holidayName = new Map();
  const holidaySet = new Set();
  const workdays = new Set();
  for (const key of Object.keys(years)) {
    const y = years[key];
    if (!y || !y.confirmed) continue;
    const yn = Number(y.year || key);
    if (!Number.isFinite(yn)) continue;
    confirmedYears.add(yn);
    for (const r of y.holidays || []) {
      if (!r || !isValidYmd(r.start) || !isValidYmd(r.end) || r.end < r.start) continue;
      let cur = r.start;
      let guard = 0;
      while (cur <= r.end && guard < 400) {
        if (!holidayName.has(cur)) holidayName.set(cur, r.name || '节假日');
        holidaySet.add(cur);
        cur = addDays(cur, 1);
        guard++;
      }
    }
    for (const d of y.workdays || []) {
      if (isValidYmd(d)) workdays.add(d);
    }
  }
  return { confirmedYears, holidayName, holidaySet, workdays, weekendDays };
}

export function dayKind(dateStr, index) {
  if (index.workdays.has(dateStr)) return { workday: true, reason: 'makeup', holidayName: null };
  if (index.holidaySet.has(dateStr)) {
    return { workday: false, reason: 'holiday', holidayName: index.holidayName.get(dateStr) || '节假日' };
  }
  const wd = weekdayOf(dateStr);
  // index 没带 weekendDays（旧调用方/手工构造的 index）时回落默认周末 [0,6]
  const weekendDays =
    index && index.weekendDays instanceof Set
      ? index.weekendDays
      : Array.isArray(index?.weekendDays)
        ? new Set(index.weekendDays)
        : DEFAULT_WEEKEND_DAYS_SET;
  if (weekendDays.has(wd)) return { workday: false, reason: 'weekend', holidayName: null };
  return { workday: true, reason: 'weekday', holidayName: null };
}

/**
 * 把基准提醒日按避让策略调整到最近工作日。
 * 返回 { date, adjusted, direction?, from?, fromDesc?, missingYear? }
 */
export function adjustDate(baseDate, policy, index, expiryDate) {
  if (!policy || policy === 'none') return { date: baseDate, adjusted: false };
  const y0 = yearOf(baseDate);
  if (!index.confirmedYears.has(y0)) return { date: baseDate, adjusted: false, missingYear: y0 };
  const k0 = dayKind(baseDate, index);
  if (k0.workday) return { date: baseDate, adjusted: false };
  const fromDesc = k0.reason === 'holiday' ? `${k0.holidayName}假期` : '周末';

  const find = (dir) => {
    for (let i = 1; i <= 31; i++) {
      const d = addDays(baseDate, dir * i);
      const y = yearOf(d);
      if (!index.confirmedYears.has(y)) {
        if (y !== y0) return { ok: false, missingYear: y };
        continue;
      }
      const k = dayKind(d, index);
      if (k.workday) return { ok: true, date: d };
    }
    return { ok: false };
  };

  if (policy === 'advance') {
    const a = find(-1);
    if (a.ok) return { date: a.date, adjusted: true, direction: 'advance', from: baseDate, fromDesc };
    return { date: baseDate, adjusted: false, missingYear: a.missingYear };
  }
  if (policy === 'delay') {
    const d = find(1);
    if (!d.ok) return { date: baseDate, adjusted: false, missingYear: d.missingYear };
    if (expiryDate && d.date > expiryDate) {
      // 顺延会超过到期日：改为提前到节前最近工作日
      const a = find(-1);
      if (a.ok) {
        return { date: a.date, adjusted: true, direction: 'advance', from: baseDate, fromDesc };
      }
      return { date: baseDate, adjusted: false, missingYear: a.missingYear };
    }
    return { date: d.date, adjusted: true, direction: 'delay', from: baseDate, fromDesc };
  }
  return { date: baseDate, adjusted: false };
}

/**
 * 到期日避让（仅常规提醒）：周末与法定节假日分别取策略，节假日优先于周末。
 * 与旧 adjustDate 的区别：顺延不设到期日上限；方向查找上限 60 天。
 * 法定节假日额外支持 advanceWeekday / delayWeekday：从到期日按 ±7 天步进，
 * 找到第一个不再是法定节假日的同星期日期（普通周末、调休上班日都接受），最多 24 次（168 天）。
 * 返回 { date, adjusted, direction?, from?, fromDesc?, kind?, sameWeekday?, weekday?, missingYear? }
 */
export function adjustDueDate(baseDate, policies, index) {
  const weekendPolicy = policies?.weekendPolicy || 'none';
  const holidayPolicy = policies?.holidayPolicy || 'none';
  const activeWorkday = (p) => p === 'advance' || p === 'delay';
  const activeWeekday = (p) => p === 'advanceWeekday' || p === 'delayWeekday';
  const y0 = yearOf(baseDate);
  if (!index || !index.confirmedYears.has(y0)) return { date: baseDate, adjusted: false, missingYear: y0 };
  const holidayActive = activeWorkday(holidayPolicy) || activeWeekday(holidayPolicy);
  if (!activeWorkday(weekendPolicy) && !holidayActive) return { date: baseDate, adjusted: false };
  const k = dayKind(baseDate, index);
  if (k.workday) return { date: baseDate, adjusted: false };
  const isHoliday = k.reason === 'holiday';
  const policy = isHoliday ? holidayPolicy : weekendPolicy;
  // 周末不使用同星期策略；对应字段策略未启用则不调整
  if (isHoliday ? !holidayActive : !activeWorkday(policy)) return { date: baseDate, adjusted: false };
  const kind = isHoliday ? 'holiday' : 'weekend';
  const fromDesc = isHoliday ? `${k.holidayName}假期` : '周末';
  if (isHoliday && activeWeekday(policy)) {
    const weekday = weekdayOf(baseDate);
    const dir = policy === 'advanceWeekday' ? -1 : 1;
    for (let i = 1; i <= 24; i++) {
      const d = addDays(baseDate, dir * 7 * i);
      const y = yearOf(d);
      if (!index.confirmedYears.has(y)) return { date: baseDate, adjusted: false, missingYear: y };
      if (dayKind(d, index).reason !== 'holiday') {
        return {
          date: d,
          adjusted: true,
          direction: policy === 'advanceWeekday' ? 'advance' : 'delay',
          from: baseDate,
          fromDesc,
          kind,
          sameWeekday: true,
          weekday,
        };
      }
    }
    return { date: baseDate, adjusted: false };
  }
  const dir = policy === 'advance' ? -1 : 1;
  for (let i = 1; i <= 60; i++) {
    const d = addDays(baseDate, dir * i);
    const y = yearOf(d);
    if (!index.confirmedYears.has(y)) return { date: baseDate, adjusted: false, missingYear: y };
    if (dayKind(d, index).workday) {
      return { date: d, adjusted: true, direction: policy, from: baseDate, fromDesc, kind };
    }
  }
  return { date: baseDate, adjusted: false };
}

// 生效到期日：周期型滚动到 >= today 的最早 occurrence；长期有效返回 null；每年重复时滚动到 >= today 的下一次
export function effectiveDueDate(reminder, today) {
  if (!reminder) return null;
  if (reminder.dueMode === 'cycle' && isValidDueCycle(reminder.dueCycle)) {
    return nextCycleOccurrence(reminder.dueCycle, today);
  }
  if (reminder.longTerm || !isValidYmd(reminder.expiryDate)) return null;
  if (!reminder.repeatYearly) return reminder.expiryDate;
  let due = reminder.expiryDate;
  let k = 0;
  while (due < today && k < 300) {
    k++;
    due = addYears(reminder.expiryDate, k);
  }
  return due;
}

export function resolvePolicy(reminder, settings) {
  const p = reminder?.holidayPolicy;
  if (p && p !== 'inherit' && VALID_POLICIES.includes(p)) return p;
  const d = settings?.defaultPolicy;
  return d === 'none' || d === 'advance' || d === 'delay' ? d : 'advance';
}

const pickSinglePolicy = (v) => (v === 'none' || v === 'advance' || v === 'delay' ? v : null);
const pickHolidayPolicy = (v) => (pickSinglePolicy(v) || v === 'advanceWeekday' || v === 'delayWeekday' ? v : null);

// 常规提醒的到期日避让策略解析：显式策略优先；inherit/缺失回退到默认
// 法定节假日接受 advanceWeekday / delayWeekday；周末只接受 none/advance/delay（其余值忽略回退）
export function resolveGeneralPolicy(reminder, field, settings) {
  const key = field === 'weekendPolicy' ? 'weekendPolicy' : 'holidayPolicy';
  if (key === 'weekendPolicy') {
    const own = pickSinglePolicy(reminder?.[key]);
    if (own) return own;
    return pickSinglePolicy(settings?.defaultWeekendPolicy) || pickSinglePolicy(settings?.defaultPolicy) || 'advance';
  }
  const own = pickHolidayPolicy(reminder?.[key]);
  if (own) return own;
  return pickHolidayPolicy(settings?.defaultHolidayPolicy) || pickSinglePolicy(settings?.defaultPolicy) || 'advance';
}

function hasCycleValue(v) {
  return v !== null && v !== undefined && v !== '' && typeof v !== 'boolean';
}

export function isValidDueCycle(cycle) {
  if (!cycle || typeof cycle !== 'object') return false;
  const unit = cycle.unit;
  if (!DUE_CYCLE_UNITS.includes(unit)) return false;
  // mode 缺失（旧数据）或 'weekday' 走旧校验；'day' 走「周期第 # 天」；其它值无效
  const rawMode = cycle.mode;
  if (rawMode !== undefined && rawMode !== null && rawMode !== 'weekday' && rawMode !== 'day') return false;
  if (rawMode === 'day') {
    const cap = dueCycleDayCap(unit);
    if (!cap) return false;
    if (hasCycleValue(cycle.monthInPeriod)) return false;
    if (hasCycleValue(cycle.nth)) return false;
    if (hasCycleValue(cycle.weekday)) return false;
    if (hasCycleValue(cycle.fallback)) return false;
    if (!hasCycleValue(cycle.day)) return false;
    const day = Number(cycle.day);
    if (!Number.isInteger(day) || day < 1 || day > cap) return false;
    return true;
  }
  if (cycle.fallback !== undefined && cycle.fallback !== null && !['prev', 'nextFirst'].includes(cycle.fallback)) return false;
  if (!hasCycleValue(cycle.weekday)) return false;
  const wd = Number(cycle.weekday);
  if (!Number.isInteger(wd) || wd < 0 || wd > 6) return false;
  if (unit === 'week') {
    if (hasCycleValue(cycle.monthInPeriod)) return false;
    if (hasCycleValue(cycle.nth)) return false;
    return true;
  }
  if (unit === 'month') {
    if (hasCycleValue(cycle.monthInPeriod)) return false;
  } else {
    const maxMonth = unit === 'quarter' ? 3 : unit === 'halfYear' ? 6 : 12;
    if (!hasCycleValue(cycle.monthInPeriod)) return false;
    const mi = Number(cycle.monthInPeriod);
    if (!Number.isInteger(mi) || mi < 1 || mi > maxMonth) return false;
  }
  if (!hasCycleValue(cycle.nth)) return false;
  const nth = Number(cycle.nth);
  if (!Number.isInteger(nth) || nth < 1 || nth > 5) return false;
  return true;
}

function daysInMonthOf(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function monthStartAfter(dateStr, months) {
  const y = yearOf(dateStr);
  const m = Number(dateStr.slice(5, 7));
  const idx = y * 12 + (m - 1) + months;
  return `${Math.floor(idx / 12)}-${pad2((idx % 12) + 1)}-01`;
}

// 该月第 N 个 weekday 的日号（可能 > 当月天数，表示该月没有第 N 个）
function nthWeekdayDay(y, m, nth, weekday) {
  const first = `${y}-${pad2(m)}-01`;
  const offset = (weekday - weekdayOf(first) + 7) % 7;
  return 1 + offset + 7 * (nth - 1);
}

// 周期边界：周=周一至周日；月=自然月；季/半年/年按起始月
export function dueCyclePeriodBounds(cycle, date) {
  if (!isValidYmd(date)) return null;
  const unit = cycle?.unit;
  const y = yearOf(date);
  const m = Number(date.slice(5, 7));
  if (unit === 'week') {
    const offset = (weekdayOf(date) + 6) % 7; // 周一为一周第一天
    const start = addDays(date, -offset);
    return { start, end: addDays(start, 6) };
  }
  let sm = 1;
  let em = 12;
  if (unit === 'month') {
    sm = m;
    em = m;
  } else if (unit === 'quarter') {
    sm = Math.floor((m - 1) / 3) * 3 + 1;
    em = sm + 2;
  } else if (unit === 'halfYear') {
    sm = Math.floor((m - 1) / 6) * 6 + 1;
    em = sm + 5;
  }
  return {
    start: `${y}-${pad2(sm)}-01`,
    end: `${y}-${pad2(em)}-${pad2(daysInMonthOf(y, em))}`,
  };
}

const DAY_CYCLE_UNIT_LABELS = { month: '每月', quarter: '每季度', halfYear: '每半年', year: '每年' };

export function dueCycleLabel(cycle) {
  if (!cycle || typeof cycle !== 'object') return '';
  if (cycle.mode === 'day') {
    const prefix = DAY_CYCLE_UNIT_LABELS[cycle.unit];
    if (!prefix) return '';
    return `${prefix}第${Number(cycle.day)}天`;
  }
  const wd = WEEKDAY_NAMES[Number(cycle.weekday)] || '';
  const nth = Number(cycle.nth) || 1;
  const mi = Number(cycle.monthInPeriod) || 1;
  switch (cycle.unit) {
    case 'week':
      return `每${wd}`;
    case 'month':
      return `每月第${nth}个${wd}`;
    case 'quarter':
      return `每季度第${mi}个月的第${nth}个${wd}`;
    case 'halfYear':
      return `每半年第${mi}个月的第${nth}个${wd}`;
    case 'year':
      return `每年${mi}月的第${nth}个${wd}`;
    default:
      return '';
  }
}

function cycleOccurrenceInPeriod(unit, cycle, periodStart) {
  // 「周期第 # 天」：从周期第一天起算（月=1 号、季/半年/年=周期首日）
  if (cycle.mode === 'day') return addDays(periodStart, Number(cycle.day) - 1);
  const weekday = Number(cycle.weekday);
  if (unit === 'week') return addDays(periodStart, (weekday + 6) % 7);
  const sy = yearOf(periodStart);
  const sm = Number(periodStart.slice(5, 7));
  const monthOffset = unit === 'month' ? 0 : Number(cycle.monthInPeriod) - 1;
  const tIdx = sy * 12 + (sm - 1) + monthOffset;
  const ty = Math.floor(tIdx / 12);
  const tm = (tIdx % 12) + 1;
  const dim = daysInMonthOf(ty, tm);
  const day = nthWeekdayDay(ty, tm, Number(cycle.nth), weekday);
  if (day <= dim) return `${ty}-${pad2(tm)}-${pad2(day)}`;
  const fallback = cycle.fallback === 'nextFirst' ? 'nextFirst' : 'prev';
  if (fallback === 'prev') {
    const prevDay = day - 7;
    return prevDay >= 1 ? `${ty}-${pad2(tm)}-${pad2(prevDay)}` : null;
  }
  const stepMonths = unit === 'quarter' ? 3 : unit === 'halfYear' ? 6 : unit === 'year' ? 12 : 1;
  const nextStart = monthStartAfter(periodStart, stepMonths);
  const nsy = yearOf(nextStart);
  const nsm = Number(nextStart.slice(5, 7));
  const nOff = unit === 'month' ? 0 : Number(cycle.monthInPeriod) - 1;
  const nIdx = nsy * 12 + (nsm - 1) + nOff;
  const ny = Math.floor(nIdx / 12);
  const nm = (nIdx % 12) + 1;
  const nd = nthWeekdayDay(ny, nm, 1, weekday);
  return `${ny}-${pad2(nm)}-${pad2(nd)}`;
}

// 周期型下一次到期日：>= today 的最早 occurrence（含今天）；找不到返回 null
export function nextCycleOccurrence(cycle, today) {
  if (!isValidDueCycle(cycle) || !isValidYmd(today)) return null;
  const unit = cycle.unit;
  const y = yearOf(today);
  const m = Number(today.slice(5, 7));
  let periodStart;
  if (unit === 'week') periodStart = addDays(today, -((weekdayOf(today) + 6) % 7));
  else if (unit === 'month') periodStart = `${y}-${pad2(m)}-01`;
  else if (unit === 'quarter') periodStart = `${y}-${pad2(Math.floor((m - 1) / 3) * 3 + 1)}-01`;
  else if (unit === 'halfYear') periodStart = `${y}-${pad2(Math.floor((m - 1) / 6) * 6 + 1)}-01`;
  else periodStart = `${y}-01-01`;
  const stepMonths = unit === 'month' ? 1 : unit === 'quarter' ? 3 : unit === 'halfYear' ? 6 : unit === 'year' ? 12 : 0;
  for (let k = 0; k < 200; k++) {
    const start = stepMonths > 0 ? monthStartAfter(periodStart, stepMonths * k) : addDays(periodStart, 7 * k);
    const occ = cycleOccurrenceInPeriod(unit, cycle, start);
    if (occ && occ >= today) return occ;
  }
  return null;
}

// 周期型提前天数上限：提醒点不得早于原始到期日所在周期的第一天（不加 1）
// 上限按原始到期日计算（避让后的日期可能被挪出本周期，不能作为上限基准）；adjustedDueDate 参数仅保留签名兼容
export function maxAdvanceDays(dueCycleOrReminder, dueDate, adjustedDueDate) {
  const cycle =
    dueCycleOrReminder && typeof dueCycleOrReminder === 'object' && dueCycleOrReminder.dueCycle
      ? dueCycleOrReminder.dueCycle
      : dueCycleOrReminder;
  if (!isValidDueCycle(cycle) || !isValidYmd(dueDate)) return 0;
  const bounds = dueCyclePeriodBounds(cycle, dueDate);
  if (!bounds) return 0;
  return Math.max(0, diffDays(dueDate, bounds.start));
}

// 供服务端校验/预览：周期型提醒的到期日、避让后到期日与提前天数上限
export function computeCycleLimit(reminderLike, holidaysStore, settings, today) {
  const reminder = reminderLike || {};
  const empty = { dueDate: null, adjustedDueDate: null, dueAdjustment: null, maxDaysBefore: null };
  if (reminder.dueMode !== 'cycle' || !isValidDueCycle(reminder.dueCycle)) return empty;
  const day = isValidYmd(today) ? today : localToday();
  const index = buildHolidayIndex(holidaysStore, { weekendDays: settings?.weekendDays });
  const dueDate = effectiveDueDate(reminder, day);
  if (!dueDate) return empty;
  const weekendPolicy = resolveGeneralPolicy(reminder, 'weekendPolicy', settings);
  const holidayPolicy = resolveGeneralPolicy(reminder, 'holidayPolicy', settings);
  const adj = adjustDueDate(dueDate, { weekendPolicy, holidayPolicy }, index);
  const adjustedDueDate = adj.date;
  const dueAdjustment = adj.adjusted || adj.missingYear ? adj : null;
  const maxDaysBefore = maxAdvanceDays(reminder.dueCycle, dueDate, adjustedDueDate);
  return { dueDate, adjustedDueDate, dueAdjustment, maxDaysBefore };
}

export function generateRuleDates(rule, dueDate) {
  const base = addDays(dueDate, -Math.trunc(Number(rule.daysBefore) || 0));
  const repeat = rule.repeat || 'once';
  if (repeat === 'once') return [base];
  const step = repeat === 'daily' ? 1 : Math.max(1, Math.trunc(Number(rule.intervalDays) || 1));
  const list = [];
  let cur = base;
  let guard = 0;
  while (cur <= dueDate && guard < 5000) {
    list.push(cur);
    cur = addDays(cur, step);
    guard++;
  }
  return list;
}

// 查找 baseDate 之前最近的工作日（上限 60 天）；跨入未确认年份则返回 missingYear
function findPrevWorkday(baseDate, index) {
  const y0 = yearOf(baseDate);
  for (let i = 1; i <= 60; i++) {
    const d = addDays(baseDate, -i);
    const y = yearOf(d);
    if (!index.confirmedYears.has(y)) {
      if (y !== y0) return { ok: false, missingYear: y };
      continue;
    }
    if (dayKind(d, index).workday) return { ok: true, date: d };
  }
  return { ok: false };
}

// 记录 #9：提醒点最终日期晚于「避让后到期日」时的告警（只告警，不改提醒点锚定基准）
export const POINT_AFTER_DUE_CODE = 'reminder_point_after_due_date';
function pointAfterDueWarning(ruleIndex, pointDate, dueDate, originalDueDate) {
  return {
    code: POINT_AFTER_DUE_CODE,
    message: `提醒点 ${pointDate} 晚于避让后的到期日 ${dueDate}，这条提醒会在到期之后才提醒你。原因是：到期日因节假日/周末避让提前了，而提醒点没有跟着避让。建议二选一：①把「提醒点也避让」改成「提前」；②把提前天数调小，让提醒点落在到期日之前。`,
    // 批次 C35：MCP 英文兜底用（中文 message 保持原样，Web UI / 飞书通知仍用中文）
    messageEn: `Reminder point ${pointDate} falls after the adjusted due date ${dueDate}, so this reminder will arrive after the due date. Cause: the due date was moved earlier because of a holiday/weekend, but the reminder point was not adjusted with it. Suggestions (pick one): (1) set "adjust reminder point too" to "advance"; (2) reduce the days before so the reminder point falls on or before the due date.`,
    ruleIndex,
    pointDate,
    dueDate,
    originalDueDate,
  };
}

// 单个实例的告警：同一实例内同一规则（ruleIndex）只留一条（导出供测试/复用）
export function pointAfterDueWarnings(inst, originalDueDate) {
  if (!inst || !inst.adjustedDueDate || !inst.finalDate || !(inst.finalDate > inst.adjustedDueDate)) return [];
  const seen = new Set();
  const out = [];
  for (const h of inst.hits || []) {
    if (seen.has(h.ruleIndex)) continue;
    seen.add(h.ruleIndex);
    out.push(pointAfterDueWarning(h.ruleIndex, inst.finalDate, inst.adjustedDueDate, originalDueDate));
  }
  out.sort((a, b) => a.ruleIndex - b.ruleIndex);
  return out;
}

// 常规提醒实例：到期日先按周末/节假日策略避让；提醒点锚定调整后到期日，可选提前到前一个工作日
function buildGeneralInstances(reminder, ctx) {
  const out = [];
  const { today, holidayIndex } = ctx;
  const settings = { defaultPolicy: ctx.defaultPolicy, ...(ctx.settings || {}) };
  const due = effectiveDueDate(reminder, today);
  if (!due) return out;
  const index = holidayIndex || buildHolidayIndex({ years: {} }, { weekendDays: settings?.weekendDays });
  const weekendPolicy = resolveGeneralPolicy(reminder, 'weekendPolicy', settings);
  const holidayPolicy = resolveGeneralPolicy(reminder, 'holidayPolicy', settings);
  const adjDue = adjustDueDate(due, { weekendPolicy, holidayPolicy }, index);
  const adjustedDue = adjDue.date;
  const dueAdjustment = adjDue.adjusted || adjDue.missingYear ? adjDue : null;
  const isCycle = reminder.dueMode === 'cycle' && isValidDueCycle(reminder.dueCycle);
  const cycleLimit = isCycle ? maxAdvanceDays(reminder.dueCycle, due, adjustedDue) : null;
  const pointPolicy = reminder.pointPolicy === 'advance' ? 'advance' : 'none';
  const merged = new Map(); // `${finalDate}|${time}` -> instance

  (reminder.rules || []).forEach((rule, idx) => {
    if (!rule || rule.enabled === false) return;
    let daysBefore = Math.trunc(Number(rule.daysBefore));
    if (!Number.isFinite(daysBefore) || daysBefore < 0) return;
    const time = isValidTime(rule.time) ? rule.time : '09:00';
    const origDaysBefore = daysBefore;
    let clamped = false;
    if (isCycle && daysBefore > cycleLimit) {
      daysBefore = cycleLimit;
      clamped = true;
    }
    const dates = generateRuleDates({ ...rule, daysBefore }, adjustedDue);
    for (const baseDate of dates) {
      let finalDate = baseDate;
      let pointAdj = { adjusted: false };
      if (pointPolicy === 'advance') {
        const by = yearOf(baseDate);
        if (!index.confirmedYears.has(by)) {
          pointAdj = { adjusted: false, missingYear: by };
        } else {
          const bk = dayKind(baseDate, index);
          if (!bk.workday) {
            const fromDesc = bk.reason === 'holiday' ? `${bk.holidayName}假期` : '周末';
            const prev = findPrevWorkday(baseDate, index);
            if (prev.ok) {
              finalDate = prev.date;
              pointAdj = { adjusted: true, direction: 'advance', from: baseDate, fromDesc };
            } else if (prev.missingYear) {
              pointAdj = { adjusted: false, missingYear: prev.missingYear };
            }
          }
        }
      }
      const mkey = `${finalDate}|${time}`;
      let inst = merged.get(mkey);
      if (!inst) {
        inst = {
          key: `${reminder.id}|${finalDate}|${time}`,
          kind: 'reminder',
          reminderId: reminder.id,
          finalDate,
          time,
          dueDate: due,
          adjustedDueDate: adjustedDue,
          dueAdjustment,
          hits: [],
          adjusted: false,
          missingHolidayYear: null,
        };
        merged.set(mkey, inst);
      }
      inst.hits.push({
        ruleIndex: idx,
        daysBefore,
        origDaysBefore,
        clamped,
        maxDaysBefore: cycleLimit,
        baseDate,
        adjusted: !!pointAdj.adjusted,
        direction: pointAdj.direction || null,
        from: pointAdj.from || null,
        fromDesc: pointAdj.fromDesc || null,
        missingYear: pointAdj.missingYear || null,
        repeat: rule.repeat || 'once',
      });
    }
  });

  for (const inst of merged.values()) {
    inst.adjusted = !!adjDue.adjusted || inst.hits.some((h) => h.adjusted);
    inst.missingHolidayYear = adjDue.missingYear || inst.hits.map((h) => h.missingYear).find(Boolean) || null;
    inst.hits.sort((a, b) => a.daysBefore - b.daysBefore || (a.baseDate < b.baseDate ? -1 : 1));
    inst.warnings = pointAfterDueWarnings(inst, due);
    out.push(inst);
  }
  return out;
}

// 记录 #9：常规提醒「提醒点晚于避让后到期日」告警（与 buildGeneralInstances 同一套逻辑，供 sanitizeReminder / 保存响应 / 弹窗预览复用）
// ctx = { today, holidayIndex, settings, defaultPolicy }；任何异常或无告警场景一律返回 []
export function rulePointWarnings(reminder, ctx = {}) {
  try {
    if (!reminder || reminder.type !== 'general') return [];
    const input = ctx && typeof ctx === 'object' ? ctx : {};
    const settings = input.settings && typeof input.settings === 'object' ? input.settings : {};
    const defaultPolicy = input.defaultPolicy || settings.defaultPolicy || 'advance';
    const insts = buildGeneralInstances(reminder, {
      today: input.today,
      holidayIndex: input.holidayIndex,
      defaultPolicy,
      settings,
    });
    const seen = new Set();
    const out = [];
    for (const inst of insts) {
      for (const w of inst.warnings || []) {
        const key = `${w.ruleIndex}|${w.pointDate}|${w.dueDate}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(w);
      }
    }
    out.sort((a, b) => a.ruleIndex - b.ruleIndex);
    return out;
  } catch {
    return [];
  }
}

// 健康提醒实例（记录 #3 + #4）：只在「今天」生成（只补当天，不跨天、不按 catchupDays）
//  - interval：weekDays 包含今天时，在 startTime–endTime 内每 everyMinutes 分钟一个点（含恰好在步长上的 endTime）
//  - weeklyQuota：weekDays 包含今天时，生成一个实例，时刻 = cadence.time（缺省 09:00）
export function buildHealthInstances(reminder, ctx) {
  const out = [];
  if (!reminder) return out;
  const today = ctx?.today;
  if (!isValidYmd(today)) return out;
  const cad = reminder.cadence && typeof reminder.cadence === 'object' ? reminder.cadence : {};
  const mode = cad.mode === 'weeklyQuota' ? 'weeklyQuota' : 'interval';
  const weekDaysIn = Array.isArray(cad.weekDays)
    ? cad.weekDays.map((n) => Math.trunc(Number(n))).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
    : [];
  const weekDays = weekDaysIn.length ? Array.from(new Set(weekDaysIn)).sort((a, b) => a - b) : [0, 1, 2, 3, 4, 5, 6];
  if (!weekDays.includes(weekdayOf(today))) return out;
  const quota = reminder.quota && typeof reminder.quota === 'object'
    ? { ...reminder.quota }
    : { period: 'day', target: 1, requireDistinctDays: true };
  const mk = (time) => ({
    key: `${reminder.id}|${today}|${time}`,
    kind: 'health',
    reminderId: reminder.id,
    finalDate: today,
    time,
    dueDate: null,
    adjustedDueDate: null,
    dueAdjustment: null,
    hits: [],
    adjusted: false,
    missingHolidayYear: null,
    cadence: { ...cad },
    quota,
  });
  if (mode === 'weeklyQuota') {
    const time = isValidTime(cad.time) ? cad.time : '09:00';
    out.push(mk(time));
    return out;
  }
  const startTime = isValidTime(cad.startTime) ? cad.startTime : '';
  const endTime = isValidTime(cad.endTime) ? cad.endTime : '';
  const step = Math.trunc(Number(cad.everyMinutes));
  if (!startTime || !endTime || !Number.isFinite(step) || step < 1) return out;
  const toMin = (t) => {
    const [h, m] = t.split(':').map(Number);
    return h * 60 + m;
  };
  const start = toMin(startTime);
  const end = toMin(endTime);
  if (start > end) return out;
  for (let t = start, guard = 0; t <= end && guard < 200; t += step, guard++) {
    out.push(mk(`${pad2(Math.floor(t / 60))}:${pad2(t % 60)}`));
  }
  return out;
}

export function buildReminderInstances(reminder, ctx) {
  const out = [];
  if (!reminder || reminder.status === 'archived') return out;
  if (reminder.type === 'health') return buildHealthInstances(reminder, ctx);
  if (reminder.type === 'general') return buildGeneralInstances(reminder, ctx);
  const { today, holidayIndex, defaultPolicy } = ctx;
  const due = effectiveDueDate(reminder, today);
  if (!due) return out;
  const policy = resolvePolicy(reminder, { defaultPolicy });
  const merged = new Map(); // `${finalDate}|${time}` -> instance

  (reminder.rules || []).forEach((rule, idx) => {
    if (!rule || rule.enabled === false) return;
    const daysBefore = Math.trunc(Number(rule.daysBefore));
    if (!Number.isFinite(daysBefore) || daysBefore < 0) return;
    const time = isValidTime(rule.time) ? rule.time : '09:00';
    const dates = generateRuleDates(rule, due);
    for (const baseDate of dates) {
      const adj = adjustDate(baseDate, policy, holidayIndex, due);
      const finalDate = adj.date;
      const mkey = `${finalDate}|${time}`;
      let inst = merged.get(mkey);
      if (!inst) {
        inst = {
          key: `${reminder.id}|${finalDate}|${time}`,
          kind: 'reminder',
          reminderId: reminder.id,
          finalDate,
          time,
          dueDate: due,
          hits: [],
          adjusted: false,
          missingHolidayYear: null,
        };
        merged.set(mkey, inst);
      }
      inst.hits.push({
        ruleIndex: idx,
        daysBefore,
        baseDate,
        adjusted: !!adj.adjusted,
        direction: adj.direction || null,
        from: adj.from || null,
        fromDesc: adj.fromDesc || null,
        missingYear: adj.missingYear || null,
        repeat: rule.repeat || 'once',
      });
    }
  });

  for (const inst of merged.values()) {
    inst.adjusted = inst.hits.some((h) => h.adjusted);
    inst.missingHolidayYear = inst.hits.map((h) => h.missingYear).find(Boolean) || null;
    inst.hits.sort((a, b) => a.daysBefore - b.daysBefore || (a.baseDate < b.baseDate ? -1 : 1));
    out.push(inst);
  }
  return out;
}

// 当年节假日录入监测截止日（MM-DD）：10-08 之后当年已无法定节假日，不再提示/追催当年
export const ANNUAL_MONITOR_END_MD = '10-08';
export function isAnnualMonitorOpen(today) {
  return String(today || '').slice(5) <= ANNUAL_MONITOR_END_MD;
}

/**
 * 年度节假日录入提醒：
 *  - settings.annualPromptDates 中的日期（默认 12-31）提示录入下一年（若未确认）
 *  - 当年未确认时每周一提示录入当年，截止到 10-08（含当天；之后当年已无法定节假日）
 */
export function buildAnnualInstances(settings, index, today) {
  const out = [];
  const time = isValidTime(settings?.annualPromptTime) ? settings.annualPromptTime : '09:00';
  const dates = Array.isArray(settings?.annualPromptDates) && settings.annualPromptDates.length
    ? settings.annualPromptDates
    : ['12-31'];
  const y = yearOf(today);
  const md = today.slice(5);
  const nextY = y + 1;
  const seen = new Set();
  const push = (targetYear) => {
    const key = `annual|${targetYear}|${today}|${time}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      key,
      kind: 'annual',
      reminderId: 'annual',
      targetYear,
      finalDate: today,
      time,
      hits: [],
      adjusted: false,
      missingHolidayYear: null,
    });
  };
  if (dates.includes(md) && !index.confirmedYears.has(nextY)) push(nextY);
  if (weekdayOf(today) === 1 && isAnnualMonitorOpen(today) && !index.confirmedYears.has(y)) push(y);
  return out;
}

// 记录 #6：每周健康执行情况汇总（settings 级、全局一条实例；与 annual 同一通路挂在 buildAllInstances）
//  - 只统计 type=health、未归档、weeklySummary.included !== false 的提醒（缺省视为参与）
//  - 统计口径完全复用 node/health.mjs 的 computeProgress(period='week')，不另起一套
//  - 只在 settings.weeklySummary.day 指定的星期（默认 0=周日）当天生成
export function buildWeeklySummaryInstances(settings, reminders, checkins, today) {
  if (!isValidYmd(today)) return [];
  const wsIn =
    settings && typeof settings === 'object' && settings.weeklySummary && typeof settings.weeklySummary === 'object'
      ? settings.weeklySummary
      : {};
  if (wsIn.enabled === false) return [];
  const dayNum = Number(wsIn.day);
  const day = Number.isInteger(dayNum) && dayNum >= 0 && dayNum <= 6 ? dayNum : 0;
  const time = isValidTime(wsIn.time) ? wsIn.time : '20:00';
  if (weekdayOf(today) !== day) return [];
  const participants = (Array.isArray(reminders) ? reminders : []).filter(
    (r) => r && r.type === 'health' && r.status !== 'archived' && r.weeklySummary?.included !== false,
  );
  if (!participants.length) return [];
  const records = Array.isArray(checkins) ? checkins : [];
  const wd = weekdayOf(today);
  const mondayOffset = (wd + 6) % 7; // 周一=0 … 周日=6
  const monday = addDays(today, -mondayOffset);
  const sunday = addDays(monday, 6);
  const elapsedDays = mondayOffset + 1; // 从周一起到今天（含今天）
  const items = participants.map((r) => {
    const p = computeProgress(r, records, 'week', today);
    const rawName = p.name || r.name || '';
    const name = rawName || '（未命名）';
    // 批次 C35：英文版周报用（中文行仍用 name）
    const nameEn = rawName || '(unnamed)';
    const done = Math.max(0, Number(p.done) || 0);
    const target = Math.max(1, Number(p.target) || 1);
    const streak = Math.max(0, Math.trunc(Number(p.streak) || 0));
    return { name, nameEn, done, target, streak, met: done >= target, gap: Math.max(0, target - done) };
  });
  const metCount = items.filter((it) => it.met).length;
  const unmet = items.filter((it) => !it.met);
  const lines = [];
  lines.push(`本周健康执行情况（${monday} ~ ${sunday}）`);
  lines.push(`本周达标 ${metCount}/${items.length} 条（今天是${WEEKDAY_NAMES[wd]}，本周已过 ${elapsedDays} 天）`);
  lines.push('');
  for (const it of items) {
    if (it.met) {
      lines.push(`✅ ${it.name} 本周 ${it.done}/${it.target}，达标，连续达标 ${it.streak} 天`);
    } else {
      lines.push(`❌ ${it.name} 本周 ${it.done}/${it.target}，还差 ${it.gap} 次，连续达标 ${it.streak} 天`);
    }
  }
  lines.push('');
  if (unmet.length) {
    lines.push('⚠️ 还没达标的：');
    for (const it of unmet) {
      lines.push(`- ${it.name}：本周 ${it.done}/${it.target}，还差 ${it.gap} 次`);
    }
  } else {
    lines.push('✅ 本周全部达标，继续保持。');
  }
  // 批次 C35：英文版周报正文（MCP list_due_reminders 用；中文 summaryText 保持逐字不变）
  const linesEn = [];
  linesEn.push(`Weekly health check-in summary (${monday} ~ ${sunday})`);
  linesEn.push(
    `On target: ${metCount}/${items.length} (today is ${WEEKDAY_NAMES_EN[wd]}, ${elapsedDays} day${elapsedDays === 1 ? '' : 's'} into the week)`,
  );
  linesEn.push('');
  for (const it of items) {
    if (it.met) {
      linesEn.push(`✅ ${it.nameEn}: ${it.done}/${it.target} this week — on target, ${it.streak}-day streak`);
    } else {
      linesEn.push(`❌ ${it.nameEn}: ${it.done}/${it.target} this week — ${it.gap} more needed, ${it.streak}-day streak`);
    }
  }
  linesEn.push('');
  if (unmet.length) {
    linesEn.push('⚠️ Not on target yet:');
    for (const it of unmet) {
      linesEn.push(`- ${it.nameEn}: ${it.done}/${it.target} this week, ${it.gap} more needed`);
    }
  } else {
    linesEn.push('✅ All on target this week — keep it up!');
  }
  const weekKey = healthPeriodKey('week', today);
  return [
    {
      key: `healthSummary|${weekKey}|${time}`,
      kind: 'healthSummary',
      reminderId: 'healthSummary',
      finalDate: today,
      time,
      hits: [],
      adjusted: false,
      missingHolidayYear: null,
      summaryText: lines.join('\n'),
      summaryTextEn: linesEn.join('\n'),
    },
  ];
}

export function buildAllInstances({ reminders, holidays, settings, today, checkins }) {
  const index = buildHolidayIndex(holidays, { weekendDays: settings?.weekendDays });
  const ctx = { today, holidayIndex: index, defaultPolicy: settings?.defaultPolicy || 'advance', settings: settings || {} };
  const all = [];
  for (const r of reminders || []) all.push(...buildReminderInstances(r, ctx));
  all.push(...buildAnnualInstances(settings || {}, index, today));
  all.push(...buildWeeklySummaryInstances(settings || {}, reminders || [], checkins || [], today));
  return all;
}

/**
 * 是否到点应发送：
 *  - 当前时间 >= 计划时刻
 *  - 计划日当天（哪怕时刻已过）都算到点
 *  - 计划日已过：在跨天补发窗口内，或「调整后日期落到过去、但原始提醒点仍在今天或之后」时当天立即补发
 */
export function isInstanceDue(inst, now, catchupDays = 0) {
  const today = localToday(now);
  const planned = localDateTime(inst.finalDate, inst.time);
  if (now.getTime() < planned.getTime()) return false;
  if (inst.finalDate === today) return true;
  if (inst.finalDate > today) return false;
  const late = diffDays(today, inst.finalDate);
  if (late <= catchupDays) return true;
  if ((inst.hits || []).some((h) => h.baseDate >= today)) return true;
  return false;
}

// 批次 C35：describeHit / describeInstance 的英文兜底 —— 避让原因（fromDesc）中文转英文
function fromDescEn(desc) {
  const s = String(desc || '');
  if (!s) return 'a non-working day';
  if (s === '周末') return 'a weekend';
  if (s.endsWith('假期')) return `the ${s.slice(0, -2)} holiday`;
  return s;
}

export function describeHit(hit, inst, lang = 'zh') {
  const en = lang === 'en';
  const labelOf = (n) =>
    en
      ? n === 0
        ? 'on the due date'
        : `${n} day${n === 1 ? '' : 's'} before`
      : n === 0
        ? '到期日当天'
        : `提前 ${n} 天`;
  const label = labelOf(hit.daysBefore);
  let text;
  if (hit.clamped) {
    const maxDays = hit.maxDaysBefore === null || hit.maxDaysBefore === undefined ? hit.daysBefore : hit.maxDaysBefore;
    const orig =
      hit.origDaysBefore === null || hit.origDaysBefore === undefined ? hit.daysBefore : hit.origDaysBefore;
    const outer = hit.daysBefore === 0 ? label : labelOf(orig);
    text = en
      ? `${outer} (max ${maxDays} day${maxDays === 1 ? '' : 's'} before the due date per cycle; clamped to ${label})`
      : `${outer}（本周期最多提前 ${maxDays} 天，已截为${label}）`;
  } else {
    text = label;
  }
  let out;
  if (hit.adjusted) {
    if (en) {
      out = `${text} (originally ${hit.baseDate}, ${fromDescEn(hit.fromDesc)}; moved ${hit.direction === 'advance' ? 'earlier' : 'later'} to ${inst.finalDate})`;
    } else {
      const verb = hit.direction === 'advance' ? '提前' : '顺延';
      out = `${text}（原定 ${hit.baseDate} 遇${hit.fromDesc || '非工作日'}，${verb}至 ${inst.finalDate}）`;
    }
  } else if (hit.missingYear) {
    out = en
      ? `${text} (holidays for ${hit.missingYear} not entered yet; no adjustment applied)`
      : `${text}（${hit.missingYear} 年节假日未录入，暂未避让）`;
  } else {
    out = text;
  }
  // 记录 #9：提醒点最终日期晚于避让后的到期日 → 描述末尾追加告警
  if (inst && inst.adjustedDueDate && inst.finalDate && inst.finalDate > inst.adjustedDueDate) {
    out += en ? ` (⚠️ after the adjusted due date ${inst.adjustedDueDate})` : `（⚠️ 晚于避让后到期日 ${inst.adjustedDueDate}）`;
  }
  return out;
}

export function describeInstance(inst, lang = 'zh') {
  if (!inst) return '';
  const en = lang === 'en';
  if (inst.kind === 'annual') {
    return en ? `Please provide the ${inst.targetYear} holiday schedule` : `请填写 ${inst.targetYear} 年节假日安排`;
  }
  if (inst.kind === 'healthSummary') return en ? 'Weekly health summary' : '本周健康执行情况汇总';
  if (inst.kind === 'health') {
    const cad = inst.cadence || {};
    const daysIn = Array.isArray(cad.weekDays)
      ? cad.weekDays.map((n) => Math.trunc(Number(n))).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
      : [];
    const days = Array.from(new Set(daysIn)).sort((a, b) => a - b);
    const dayLabel =
      !days.length || days.length === 7
        ? en
          ? 'every day'
          : '每天'
        : en
          ? `every ${days.map((d) => WEEKDAY_NAMES_EN[d]).join(', ')}`
          : `每${days.map((d) => WEEKDAY_NAMES[d]).join('、')}`;
    const nowTime = inst.time || '';
    if (cad.mode === 'weeklyQuota') {
      const time = isValidTime(cad.time) ? cad.time : '09:00';
      return en ? `Health reminder: ${dayLabel} ${time} (this time ${nowTime})` : `健康提醒：${dayLabel} ${time}（本次 ${nowTime}）`;
    }
    const startTime = isValidTime(cad.startTime) ? cad.startTime : '';
    const endTime = isValidTime(cad.endTime) ? cad.endTime : '';
    const step = Math.trunc(Number(cad.everyMinutes));
    const range =
      startTime && endTime
        ? en
          ? ` ${startTime}–${endTime} every ${Number.isFinite(step) && step > 0 ? step : 1} min`
          : ` ${startTime}–${endTime} 每 ${Number.isFinite(step) && step > 0 ? step : 1} 分钟`
        : '';
    return en ? `Health reminder: ${dayLabel}${range} (this time ${nowTime})` : `健康提醒：${dayLabel}${range}（本次 ${nowTime}）`;
  }
  const texts = [];
  const adj = inst.dueAdjustment;
  if (adj && adj.adjusted && inst.adjustedDueDate && inst.adjustedDueDate !== inst.dueDate) {
    if (en) {
      const verbEn = adj.direction === 'advance' ? 'earlier' : 'later';
      if (adj.sameWeekday) {
        texts.push(
          `Due date ${inst.dueDate} falls on ${fromDescEn(adj.fromDesc)}; moved ${verbEn} to the nearest ${WEEKDAY_NAMES_EN[Number(adj.weekday)] || ''} ${inst.adjustedDueDate}`,
        );
      } else {
        texts.push(`Due date ${inst.dueDate} falls on ${fromDescEn(adj.fromDesc)}; moved ${verbEn} to ${inst.adjustedDueDate}`);
      }
    } else {
      const verb = adj.direction === 'advance' ? '提前' : '顺延';
      if (adj.sameWeekday) {
        const wdName = WEEKDAY_NAMES[Number(adj.weekday)] || '';
        texts.push(`到期日 ${inst.dueDate} 遇${adj.fromDesc || '非工作日'}，${verb}至最近的${wdName} ${inst.adjustedDueDate}`);
      } else {
        texts.push(`到期日 ${inst.dueDate} 遇${adj.fromDesc || '非工作日'}，${verb}至 ${inst.adjustedDueDate}`);
      }
    }
  } else if (adj && adj.missingYear && !adj.adjusted) {
    texts.push(
      en
        ? `Due date ${inst.dueDate} (holidays for ${adj.missingYear} not entered yet; no adjustment applied)`
        : `到期日 ${inst.dueDate}（${adj.missingYear} 年节假日未录入，暂未避让）`,
    );
  }
  for (const h of inst.hits || []) texts.push(describeHit(h, inst, lang));
  return Array.from(new Set(texts)).join(en ? '; ' : '；');
}

// 批次 C35：把告警对象的 message 换成英文版（默认 en）；zh 原样返回
export function localizeWarnings(warnings, lang = 'en') {
  const list = Array.isArray(warnings) ? warnings : [];
  if (lang !== 'en') return list;
  return list.map((w) => {
    if (!w || typeof w !== 'object') return w;
    const { messageEn, ...rest } = w;
    return { ...rest, message: messageEn || w.message };
  });
}

export function ruleSummary(rule) {
  const label = rule.daysBefore === 0 ? '当天' : `提前 ${rule.daysBefore} 天`;
  let freq = '';
  if (rule.repeat === 'daily') freq = ' · 每天';
  else if (rule.repeat === 'interval') freq = ` · 每 ${Math.max(1, Number(rule.intervalDays) || 1)} 天`;
  return `${label} ${rule.time}${freq}`;
}

// ==================== 数据表格备注模板 ====================

// 列名匹配归一化：去掉所有空白（\s 含全角空格 \u3000），全角括号转半角
export function normalizeColumnName(name) {
  return String(name ?? '')
    .replace(/\s+/g, '')
    .replace(/（/g, '(')
    .replace(/）/g, ')');
}

function roundHalfAway(x, n) {
  const digits = Number(n) || 0;
  const factor = Math.pow(10, digits);
  return (Math.sign(x) * Math.round(Math.abs(x) * factor)) / factor;
}

const NOTE_FUNCTIONS = {
  四舍五入: { minArgs: 1, maxArgs: 2, fn: (x, n = 0) => roundHalfAway(x, n) },
  round: { minArgs: 1, maxArgs: 2, fn: (x, n = 0) => roundHalfAway(x, n) },
  向上取整: { minArgs: 1, maxArgs: 1, fn: (x) => Math.ceil(x) },
  ceil: { minArgs: 1, maxArgs: 1, fn: (x) => Math.ceil(x) },
  向下取整: { minArgs: 1, maxArgs: 1, fn: (x) => Math.floor(x) },
  floor: { minArgs: 1, maxArgs: 1, fn: (x) => Math.floor(x) },
};

function lookupNoteFunction(name) {
  const raw = String(name);
  if (Object.prototype.hasOwnProperty.call(NOTE_FUNCTIONS, raw)) return NOTE_FUNCTIONS[raw];
  const lower = raw.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(NOTE_FUNCTIONS, lower)) return NOTE_FUNCTIONS[lower];
  return null;
}

function preprocessNoteExpr(expr) {
  return String(expr)
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/，/g, ',')
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/＋/g, '+')
    .replace(/[－−]/g, '-')
    .replace(/\u3000/g, ' ')
    .replace(/\s+/g, '');
}

function formatNoteNumber(v) {
  if (!Number.isFinite(v)) throw new Error('结果不是有限数字');
  // 记录 #14：整数则整数、小数保留 2 位（四舍五入与原 roundHalfAway 同口径）
  const r = roundHalfAway(v, 2);
  return Object.is(r, -0) ? '0' : String(r);
}

// 自写递归下降求值：+ - * /、一元 +/-、括号、函数调用；[列名] 取列数值
function evaluateNoteExpression(rawExpr, colMap) {
  const src = preprocessNoteExpr(rawExpr);
  let pos = 0;
  const syntaxError = () => new Error('语法错误');
  const peek = () => (pos < src.length ? src[pos] : '');

  function parseNumber() {
    const m = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(src.slice(pos));
    if (!m) throw syntaxError();
    pos += m[0].length;
    const n = Number(m[0]);
    if (!Number.isFinite(n)) throw new Error('结果不是有限数字');
    return n;
  }

  function parseColumnRef() {
    const close = src.indexOf(']', pos + 1);
    if (close < 0) throw syntaxError();
    const rawName = src.slice(pos + 1, close);
    pos = close + 1;
    const key = normalizeColumnName(rawName);
    if (!key || !colMap.has(key)) throw new Error(`缺少列：${rawName.trim()}`);
    const cleaned = String(colMap.get(key) ?? '').replace(/[,\uFF0C\s]/g, '');
    if (!cleaned) throw new Error(`[${rawName.trim()}] 不是数字`);
    const n = Number(cleaned);
    if (!Number.isFinite(n)) throw new Error(`[${rawName.trim()}] 不是数字`);
    return n;
  }

  function parseArgs() {
    pos++; // '('
    const args = [];
    if (peek() === ')') {
      pos++;
      return args;
    }
    for (;;) {
      args.push(parseExpression());
      const c = peek();
      if (c === ',') {
        pos++;
        continue;
      }
      if (c === ')') {
        pos++;
        return args;
      }
      throw syntaxError();
    }
  }

  function parsePrimary() {
    const c = peek();
    if (!c) throw syntaxError();
    if (c === '(') {
      pos++;
      const v = parseExpression();
      if (peek() !== ')') throw syntaxError();
      pos++;
      return v;
    }
    if (c === '[') return parseColumnRef();
    if (c === '.' || (c >= '0' && c <= '9')) return parseNumber();
    if (/[\p{L}_]/u.test(c)) {
      const m = /^[\p{L}_][\p{L}\p{N}_]*/u.exec(src.slice(pos));
      const name = m[0];
      pos += name.length;
      if (peek() !== '(') throw syntaxError();
      const fnDef = lookupNoteFunction(name);
      if (!fnDef) throw new Error(`未知函数：${name}`);
      const args = parseArgs();
      if (args.length < fnDef.minArgs || args.length > fnDef.maxArgs) {
        throw new Error(`函数 ${name} 参数个数不对`);
      }
      const result = fnDef.fn(...args);
      if (!Number.isFinite(result)) throw new Error('结果不是有限数字');
      return result;
    }
    throw syntaxError();
  }

  function parseUnary() {
    const c = peek();
    if (c === '+') {
      pos++;
      return parseUnary();
    }
    if (c === '-') {
      pos++;
      return -parseUnary();
    }
    return parsePrimary();
  }

  function parseTerm() {
    let v = parseUnary();
    for (;;) {
      const c = peek();
      if (c === '*') {
        pos++;
        v *= parseUnary();
      } else if (c === '/') {
        pos++;
        const rhs = parseUnary();
        if (rhs === 0) throw new Error('除以 0');
        v /= rhs;
      } else {
        return v;
      }
    }
  }

  function parseExpression() {
    let v = parseTerm();
    for (;;) {
      const c = peek();
      if (c === '+') {
        pos++;
        v += parseTerm();
      } else if (c === '-') {
        pos++;
        v -= parseTerm();
      } else {
        return v;
      }
    }
  }

  if (!src) throw syntaxError();
  const value = parseExpression();
  if (pos !== src.length) throw syntaxError();
  if (!Number.isFinite(value)) throw new Error('结果不是有限数字');
  return value;
}

/**
 * 备注模板渲染：`[列名]` 取当前行单元格值；`{算式}` 做四则运算与取整。
 * 找不到列 → 【缺少列：…】；算式出错 → 【计算错误：…】。
 */
export function renderNoteTemplate(template, columns, rowValues) {
  const tpl = String(template ?? '');
  const colMap = new Map();
  const cols = Array.isArray(columns) ? columns : [];
  const vals = Array.isArray(rowValues) ? rowValues : [];
  for (let i = 0; i < cols.length; i++) {
    const key = normalizeColumnName(cols[i]);
    if (!key || colMap.has(key)) continue;
    const v = vals[i];
    colMap.set(key, v === null || v === undefined ? '' : String(v).trim());
  }
  let out = '';
  let i = 0;
  while (i < tpl.length) {
    const ch = tpl[i];
    if (ch === '[') {
      const maxEnd = Math.min(tpl.length, i + 1 + 100);
      let close = -1;
      for (let j = i + 1; j < maxEnd; j++) {
        const c = tpl[j];
        if (c === ']') {
          close = j;
          break;
        }
        if (c === '{' || c === '}' || c === '\n' || c === '\r') break;
      }
      const rawName = close > i + 1 ? tpl.slice(i + 1, close) : '';
      if (close > i + 1 && rawName.trim()) {
        const key = normalizeColumnName(rawName);
        out += colMap.has(key) ? colMap.get(key) : `【缺少列：${rawName.trim()}】`;
        i = close + 1;
        continue;
      }
      out += '[';
      i++;
      continue;
    }
    if (ch === '{') {
      const close = tpl.indexOf('}', i + 1);
      if (close >= 0) {
        const expr = tpl.slice(i + 1, close);
        try {
          out += formatNoteNumber(evaluateNoteExpression(expr, colMap));
        } catch (err) {
          out += `【计算错误：${err?.message || err}】`;
        }
        i = close + 1;
        continue;
      }
      out += '{';
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

// 周期序号（用于计算行偏移）：week 以 1970-01-05（周一）为第 0 周；月/季/半年/年按自然周期
export function cyclePeriodIndex(cycle, dateStr) {
  if (!isValidYmd(dateStr)) return null;
  const unit = typeof cycle === 'string' ? cycle : cycle?.unit;
  if (!DUE_CYCLE_UNITS.includes(unit)) return null;
  const y = yearOf(dateStr);
  const m = Number(dateStr.slice(5, 7));
  if (unit === 'week') return Math.floor(diffDays(dateStr, '1970-01-05') / 7);
  if (unit === 'month') return y * 12 + (m - 1);
  if (unit === 'quarter') return y * 4 + Math.floor((m - 1) / 3);
  if (unit === 'halfYear') return y * 2 + Math.floor((m - 1) / 6);
  if (unit === 'year') return y;
  return null;
}

// 本次实例应取表格第几行（1-based，可能超过总行数）；dataRowAnchor 存的是「下一次到期日」
export function noteRowNumber(reminder, inst) {
  const start = Math.max(1, Math.trunc(Number(reminder?.dataStartRow) || 1));
  const anchor = reminder?.dataRowAnchor;
  const due = inst?.dueDate;
  let offset = 0;
  if (
    reminder?.dueMode === 'cycle' &&
    isValidDueCycle(reminder.dueCycle) &&
    anchor &&
    isValidYmd(anchor) &&
    isValidYmd(due)
  ) {
    offset = cyclePeriodIndex(reminder.dueCycle, due) - cyclePeriodIndex(reminder.dueCycle, anchor);
  } else if (reminder?.repeatYearly && anchor && isValidYmd(anchor) && isValidYmd(due)) {
    offset = yearOf(due) - yearOf(anchor);
  } else {
    offset = 0;
  }
  return Math.max(1, start + offset);
}

// 数据表格行号偏移的锚点差（记录 #10）：口径与 noteRowNumber 的两条分支一致。
// 用于服务端在「锚点前移」同步起始行时计算 delta：周期型按周期差，repeatYearly 按年差，其余（含缺失/非法锚点）为 0。
export function noteRowOffsetDelta(reminder, oldAnchor, newAnchor) {
  if (!reminder || !isValidYmd(oldAnchor) || !isValidYmd(newAnchor)) return 0;
  if (reminder.dueMode === 'cycle' && isValidDueCycle(reminder.dueCycle)) {
    const oldIdx = cyclePeriodIndex(reminder.dueCycle, oldAnchor);
    const newIdx = cyclePeriodIndex(reminder.dueCycle, newAnchor);
    if (oldIdx === null || newIdx === null) return 0;
    return newIdx - oldIdx;
  }
  if (reminder.repeatYearly) return yearOf(newAnchor) - yearOf(oldAnchor);
  return 0;
}

// ==================== 记录 #13：数据源实时读取 ====================

// 规范化实时数据源：仅接受 { type:'file', path, sheet, jsonPath, startRow }
export function normalizeDataSource(src) {
  if (!src || typeof src !== 'object' || Array.isArray(src)) return null;
  if (src.type !== undefined && src.type !== null && src.type !== '' && src.type !== 'file') return null;
  const path = String(src.path ?? '')
    .trim()
    .replace(/\\/g, '/')
    .slice(0, 500);
  if (!path) return null;
  const sheet = String(src.sheet ?? '').trim().slice(0, 100) || null;
  const jsonPath = String(src.jsonPath ?? '').trim().slice(0, 200) || null;
  const n = Number(src.startRow);
  const startRow = Number.isInteger(n) && n >= 1 && n <= 100000 ? n : null;
  return { type: 'file', path, sheet, jsonPath, startRow };
}

// 实时读取缓存：键 = 路径|sheet|jsonPath|mtimeMs|size；上限 20 项
const LIVE_TABLE_CACHE = new Map();
const LIVE_TABLE_CACHE_MAX = 20;

// 按 dataSource 同步读取本机文件并解析成表格；失败抛中文原因
export function readLiveTable(dataSource) {
  const ds = normalizeDataSource(dataSource);
  if (!ds) throw new Error('数据源路径为空');
  const ext = extOf(ds.path);
  if (!ext) throw new Error('不支持的数据文件格式（仅支持 xlsx / csv / json）');
  let st;
  try {
    st = statSync(ds.path);
  } catch {
    throw new Error('文件不存在');
  }
  if (!st.isFile()) throw new Error('文件不存在');
  if (st.size > TABLE_MAX_BYTES) throw new Error('数据文件不能超过 5MB');
  const cacheKey = [ds.path, ds.sheet || '', ds.jsonPath || '', st.mtimeMs, st.size].join('|');
  const cached = LIVE_TABLE_CACHE.get(cacheKey);
  if (cached) {
    return { table: { columns: cached.columns, rows: cached.rows }, meta: { mtimeMs: st.mtimeMs, size: st.size } };
  }
  let buffer;
  try {
    buffer = readFileSync(ds.path);
  } catch {
    throw new Error('文件不存在');
  }
  if (buffer.length > TABLE_MAX_BYTES) throw new Error('数据文件不能超过 5MB');
  const parsed = parseTableBuffer(buffer, {
    ext,
    sheet: ds.sheet || undefined,
    jsonPath: ds.jsonPath || undefined,
  });
  const entry = { columns: parsed.columns || [], rows: parsed.rows || [] };
  LIVE_TABLE_CACHE.set(cacheKey, entry);
  while (LIVE_TABLE_CACHE.size > LIVE_TABLE_CACHE_MAX) {
    LIVE_TABLE_CACHE.delete(LIVE_TABLE_CACHE.keys().next().value);
  }
  return { table: { columns: entry.columns, rows: entry.rows }, meta: { mtimeMs: st.mtimeMs, size: st.size } };
}

function isValidSnapshotTable(t) {
  return !!(t && Array.isArray(t.columns) && Array.isArray(t.rows) && t.rows.length > 0);
}

/**
 * 解析本次渲染用哪张表：
 * - 有合法 dataSource → 实时读盘；失败回退快照并提示，无快照则只给不可用提示
 * - 无 dataSource → 照旧用快照
 */
export function resolveNoteTable(reminder, snapshotTable) {
  const ds = normalizeDataSource(reminder && reminder.dataSource);
  if (ds) {
    try {
      const live = readLiveTable(ds);
      return { table: live.table, source: 'live', notice: '' };
    } catch (err) {
      const reason = String((err && err.message) || err || '未知原因');
      if (isValidSnapshotTable(snapshotTable)) {
        return {
          table: snapshotTable,
          source: 'snapshot',
          notice: `⚠️ 数据源不可用，显示的是导入时的快照（${reason}）`,
        };
      }
      return { table: null, source: 'none', notice: `⚠️ 数据源不可用（${reason}）` };
    }
  }
  if (isValidSnapshotTable(snapshotTable)) return { table: snapshotTable, source: 'snapshot', notice: '' };
  return { table: null, source: 'none', notice: '' };
}

// 扫描模板里所有 [列名] 占位符（含算式内），返回表格里找不到的列名（去重保序）
export function findMissingColumns(template, columns) {
  const tpl = String(template ?? '');
  const have = new Set();
  for (const c of Array.isArray(columns) ? columns : []) {
    const k = normalizeColumnName(c);
    if (k) have.add(k);
  }
  const missing = [];
  const seen = new Set();
  const addRef = (rawName) => {
    const name = String(rawName ?? '').trim();
    if (!name) return;
    const k = normalizeColumnName(name);
    if (!k || have.has(k) || seen.has(k)) return;
    seen.add(k);
    missing.push(name);
  };
  let i = 0;
  while (i < tpl.length) {
    const ch = tpl[i];
    if (ch === '{') {
      const close = tpl.indexOf('}', i + 1);
      if (close >= 0) {
        const expr = tpl.slice(i + 1, close);
        let j = 0;
        while (j < expr.length) {
          if (expr[j] === '[') {
            const c2 = expr.indexOf(']', j + 1);
            if (c2 < 0) break;
            addRef(expr.slice(j + 1, c2));
            j = c2 + 1;
            continue;
          }
          j++;
        }
        i = close + 1;
        continue;
      }
      i++;
      continue;
    }
    if (ch === '[') {
      const maxEnd = Math.min(tpl.length, i + 1 + 100);
      let close = -1;
      for (let j = i + 1; j < maxEnd; j++) {
        const c = tpl[j];
        if (c === ']') {
          close = j;
          break;
        }
        if (c === '{' || c === '}' || c === '\n' || c === '\r') break;
      }
      const rawName = close > i + 1 ? tpl.slice(i + 1, close) : '';
      if (close > i + 1 && rawName.trim()) {
        addRef(rawName);
        i = close + 1;
        continue;
      }
      i++;
      continue;
    }
    i++;
  }
  return missing;
}

// 渲染提醒备注：无数据源/数据文件时原样返回模板；有 dataSource 时实时读盘、失败回退快照并提示；
// 列名缺失 / 行号超末行也给出明确提示
export function renderReminderNote(reminder, inst, table) {
  const template = String(reminder?.note ?? '');
  const ds = normalizeDataSource(reminder?.dataSource);
  if (!ds && !reminder?.dataFile) return template;
  const resolved = resolveNoteTable(reminder, table);
  const t = resolved.table;
  const notice = resolved.notice || '';
  if (resolved.source === 'none' || !t) return notice || template;
  const prefix = resolved.source === 'snapshot' && notice ? `${notice}\n` : '';
  const missing = findMissingColumns(template, t.columns);
  if (missing.length) {
    return `${prefix}⚠️ 表格中找不到列名：${missing.join('、')}（可用列名：${(t.columns || []).join('、')}）`;
  }
  const total = t.rows.length;
  const row = noteRowNumber(reminder, inst);
  if (row > total) {
    return `${prefix}⚠️ 数据已到末行，请更新数据文件（表格共 ${total} 行，本次需要第 ${row} 行）`;
  }
  return prefix + renderNoteTemplate(template, t.columns, t.rows[row - 1] || []);
}

/**
 * 汇总当前到点、且在本通道尚未发送的提醒实例。
 * 供 notify.mjs（飞书推送）与 MCP list_due_reminders（agent 取件）共用，避免两套去重逻辑。
 *
 * 去重键：返回 key 为 `${inst.key}|${channel}`（含通道后缀）；
 * deliveries.json 里的发送记录也按此格式存。旧版不带通道后缀的记录只视作 default 通道已发，
 * 避免历史数据阻塞 agent 等新通道，也不让新通道的发送干扰旧记录判断。
 *
 * @param {object} o
 * @param {Array}  o.reminders     提醒列表
 * @param {object} o.holidays      节假日数据
 * @param {object} o.settings      设置
 * @param {string} o.today         今天 YYYY-MM-DD
 * @param {Date}   o.now           当前时间
 * @param {number} o.catchupDays   跨天补发窗口
 * @param {object} o.deliveries    { records: [...] }
 * @param {string} [o.channel]     通道标识，默认 'default'；去重键按通道隔离
 * @returns {Array<{key,kind,reminderId,inst,description}>}
 */
export function collectDueReminders({
  reminders = [],
  holidays = { years: {} },
  settings = {},
  today,
  now,
  catchupDays = 0,
  deliveries = { records: [] },
  channel = 'default',
  checkins = [],
} = {}) {
  const all = buildAllInstances({ reminders, holidays, settings, today, checkins });
  const dueAll = all.filter((inst) => isInstanceDue(inst, now, catchupDays));
  // 健康提醒（记录 #3）：一天里多个过期提醒点只补最近一个；
  // 在 sent 去重之前就裁掉更早点，保证最新点已发时不会回头补更早点。
  const latestHealth = new Map(); // reminderId -> { t, inst }
  for (const inst of dueAll) {
    if (inst.kind !== 'health') continue;
    const t = localDateTime(inst.finalDate, inst.time).getTime();
    const cur = latestHealth.get(inst.reminderId);
    if (!cur || t > cur.t) latestHealth.set(inst.reminderId, { t, inst });
  }
  const due = dueAll.filter((inst) => inst.kind !== 'health' || latestHealth.get(inst.reminderId)?.inst === inst);
  due.sort((a, b) => {
    const ta = localDateTime(a.finalDate, a.time).getTime();
    const tb = localDateTime(b.finalDate, b.time).getTime();
    return ta - tb;
  });
  const records = Array.isArray(deliveries?.records) ? deliveries.records : [];
  const sent = new Set(records.filter((r) => r && r.status === 'sent').map((r) => r.key));
  const out = [];
  for (const inst of due) {
    const key = `${inst.key}|${channel}`;
    if (sent.has(key)) continue;
    if (channel === 'default' && sent.has(inst.key)) continue;
    out.push({
      key,
      kind: inst.kind,
      reminderId: inst.reminderId,
      inst,
      description: describeInstance(inst),
    });
  }
  return out;
}
