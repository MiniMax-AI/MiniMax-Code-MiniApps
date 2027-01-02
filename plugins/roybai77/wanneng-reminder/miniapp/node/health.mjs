// health.mjs — 万能提醒：健康提醒统计共享层（REST 路由 / UI / MCP 工具共用同一口径）
// 口径（记录 #5 定稿）：
//  - 统计统一到 quota：quota.period 定周期（day/week）、quota.target 定目标次数
//  - completion 只负责「什么算完成」，不再参与进度目标
//  - streak = 连续达标自然日（达标日 = 该日打卡数 >= 日阈值）
// 本文件不依赖 engine.mjs（engine.mjs 反过来要 import 本文件做周汇总，避免循环依赖）

function pad2(n) {
  return String(n).padStart(2, '0');
}

// 本地日期 YYYY-MM-DD（与 engine.mjs 的 localToday 口径一致；本层自带实现避免依赖 engine）
export function localToday(now = new Date()) {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

function addDaysStr(s, n) {
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(y, m - 1, d + n);
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

// 配额口径：读 health.quota，缺失回退 day / 1 / true
export function healthQuota(health) {
  const q = health && typeof health === 'object' && health.quota && typeof health.quota === 'object' ? health.quota : {};
  const period = q.period === 'week' ? 'week' : 'day';
  const n = Math.trunc(Number(q.target));
  const target = Number.isFinite(n) && n >= 1 ? Math.min(99, n) : 1;
  return { period, target, requireDistinctDays: q.requireDistinctDays !== false };
}

// 目标次数：只看 quota.target（默认 1）；不再看 completion.targetCount
export function healthTargetCount(health) {
  return healthQuota(health).target;
}

// 周目标换算值：周配额直接取 quota.target；日配额 = 日目标 × 7（保留，是换算值不是配置值）
export function weekTarget(health) {
  const quota = healthQuota(health);
  return quota.period === 'week' ? quota.target : quota.target * 7;
}

// 周期键：day → YYYY-MM-DD；week → W:<周一日期>（按本地日历算周一，避免 UTC 偏移把周一算成周日）
export function healthPeriodKey(period, dateStr) {
  if (period !== 'week') return dateStr;
  const d = new Date(`${dateStr}T00:00:00`);
  const day = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - day);
  return `W:${localToday(d)}`;
}

// 按周期取键统计：day 比 periodKey、week 比 weekKey；老记录缺 weekKey 时用 date 现算兜底
export function countInPeriod(records, healthId, period, periodKey) {
  const list = Array.isArray(records) ? records : [];
  const isWeek = period === 'week';
  let sum = 0;
  for (const r of list) {
    if (!r || r.healthId !== healthId) continue;
    let key;
    if (isWeek) {
      key = r.weekKey || (r.date ? healthPeriodKey('week', r.date) : '');
    } else {
      key = r.periodKey || r.date || '';
    }
    if (key === periodKey) sum += Number(r.count) || 0;
  }
  return sum;
}

// 追加一条打卡记录并落盘
export async function recordCheckin(store, { healthId, count = 1, note = '', source = 'ui', now = new Date() } = {}) {
  const data = await store.readJson('checkins.json', { version: 1, records: [] });
  const records = Array.isArray(data?.records) ? data.records : [];
  const date = localToday(now);
  const c = Math.max(1, Math.trunc(Number(count)) || 1);
  const record = {
    id: `c_${now.getTime().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    healthId,
    count: c,
    note: String(note ?? ''),
    at: now.toISOString(),
    date,
    periodKey: healthPeriodKey('day', date),
    weekKey: healthPeriodKey('week', date),
    source,
  };
  records.push(record);
  await store.writeJson('checkins.json', { version: 1, records });
  return { record, records };
}

// 最近一条打卡记录（C12 撤销打卡用）：按 at（ISO UTC 字符串）取最大；at 缺失/相同则取数组里靠后的那条
export function lastCheckinOf(records, healthId) {
  const list = Array.isArray(records) ? records : [];
  let last = null;
  let lastAt = '';
  for (const r of list) {
    if (!r || r.healthId !== healthId) continue;
    const at = typeof r.at === 'string' ? r.at : '';
    if (!last || at >= lastAt) {
      last = r;
      lastAt = at;
    }
  }
  return last;
}

// 撤销一次打卡（C12）：给了 checkinId 删指定那条，否则删该健康提醒最近一条
// 返回 { removed, records }：removed 为被删记录（找不到为 null，此时不写盘）
export async function undoCheckin(store, { healthId, checkinId } = {}) {
  const data = await store.readJson('checkins.json', { version: 1, records: [] });
  const records = Array.isArray(data?.records) ? data.records : [];
  const cid = typeof checkinId === 'string' ? checkinId.trim() : '';
  const hid = typeof healthId === 'string' ? healthId.trim() : '';
  let idx = -1;
  if (cid) {
    // 指定撤销：如同时给了 healthId，还要求记录归属该健康提醒
    idx = records.findIndex((r) => r && r.id === cid && (!hid || r.healthId === hid));
  } else if (hid) {
    const last = lastCheckinOf(records, hid);
    if (last) idx = records.indexOf(last);
  }
  if (idx < 0) return { removed: null, records };
  const [removed] = records.splice(idx, 1);
  await store.writeJson('checkins.json', { version: 1, records });
  return { removed, records };
}

// 连续达标自然日：从今天起往前逐日；今天还没达标时从昨天起算（不把今天算断）
// 日阈值 = quota.period === 'day' ? quota.target : 1（周配额提醒只要当天打过卡就算当日达标）
function computeStreak(records, healthId, today, dayThreshold) {
  const byDate = new Map();
  for (const r of Array.isArray(records) ? records : []) {
    if (!r || r.healthId !== healthId) continue;
    let d = typeof r.date === 'string' && r.date ? r.date : '';
    if (!d && typeof r.periodKey === 'string' && !r.periodKey.startsWith('W:')) d = r.periodKey;
    if (!d) continue;
    byDate.set(d, (byDate.get(d) || 0) + (Number(r.count) || 0));
  }
  const reached = (d) => (byDate.get(d) || 0) >= dayThreshold;
  let cur = today;
  if (!reached(cur)) cur = addDaysStr(cur, -1);
  let streak = 0;
  while (reached(cur) && streak < 3660) {
    streak++;
    cur = addDaysStr(cur, -1);
  }
  return streak;
}

// 进度计算：period 缺省用 quota.period
export function computeProgress(health, records, period, today) {
  const quota = healthQuota(health);
  const id = health?.id ?? health?.healthId ?? '';
  const p = period === 'week' || period === 'day' ? period : quota.period;
  const day = today || localToday();
  const target = p === 'week' ? weekTarget(health) : healthTargetCount(health);
  const done = countInPeriod(records, id, p, healthPeriodKey(p, day));
  const pct = target > 0 ? Math.min(100, Math.round((done / target) * 100)) : 0;
  const todayDone = countInPeriod(records, id, 'day', healthPeriodKey('day', day));
  const weekDone = countInPeriod(records, id, 'week', healthPeriodKey('week', day));
  const dayThreshold = quota.period === 'day' ? quota.target : 1;
  const streak = computeStreak(records, id, day, dayThreshold);
  return {
    healthId: id,
    name: health?.name || '',
    period: p,
    done,
    target,
    pct,
    streak,
    today: { done: todayDone, target: healthTargetCount(health) },
    week: { done: weekDone, target: weekTarget(health) },
  };
}

export function progressList(healthList, records, period, today) {
  const day = today || localToday();
  return (Array.isArray(healthList) ? healthList : []).map((h) => computeProgress(h, records, period, day));
}
