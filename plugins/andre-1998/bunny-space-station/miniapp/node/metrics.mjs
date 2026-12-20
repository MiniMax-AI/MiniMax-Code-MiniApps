// @ts-check

import { effectiveFacts, effectiveActions, isoWeekRangeOf } from './facts.mjs';

/**
 * 指标埋点。口径写在返回值里，页面按字面展示，不做二次解释。
 * 按时复查率：到期（含逾期）行动项中，在复查日当天或之前完成复查的比例。
 * D7/D30：首次使用后的第 7 / 第 30 个自然日当天是否有记录。
 */
export function computeMetrics(factRows, actionRows, reviewRows, now) {
  const today = now instanceof Date ? now : new Date();
  const day = (x) => {
    if (x instanceof Date) {
      return [x.getFullYear(), String(x.getMonth() + 1).padStart(2, '0'),
        String(x.getDate()).padStart(2, '0')].join('-');
    }
    return String(x).slice(0, 10);
  };
  const facts = effectiveFacts(factRows);
  const actions = effectiveActions(actionRows);

  const due = actions.filter((a) => a.due <= day(today));
  const onTime = due.filter((a) => a.reviewed_at && day(a.reviewed_at) <= a.due);
  const onTimeRate = due.length ? Number((onTime.length / due.length).toFixed(4)) : null;

  const dates = facts.map((f) => f.date).sort();
  const first = dates[0] || null;
  const shifted = (base, days) => {
    const d = new Date(base + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };
  const hasOn = (target) => facts.some((f) => f.date === target);
  const d7 = first ? hasOn(shifted(first, 7)) : null;
  const d30 = first ? hasOn(shifted(first, 30)) : null;

  const voidCount = factRows.filter((r) => r && r.void && r.void_of).length;
  const deleteCount = factRows.filter((r) => r && r.deleted).length;

  const reviews = Array.isArray(reviewRows) ? reviewRows : [];

  return {
    basis: {
      facts: facts.length,
      actions: actions.length,
      reviews: reviews.length,
      first_use_date: first,
      today: day(today),
    },
    review: {
      due_total: due.length,
      on_time: onTime.length,
      overdue_open: actions.filter((a) => a.due < day(today) && a.status === 'open').length,
      on_time_rate: onTimeRate,
      definition: '到期行动项中，在复查日当天或之前完成复查的比例',
    },
    retention: { d7, d30, definition: '首次使用后第 N 个自然日当天是否有记录' },
    reverse: { void_count: voidCount, delete_count: deleteCount },
  };
}

export function weekKeyOf(date) {
  const d = new Date(date);
  const day = d.getDay() || 7;
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - (day - 1));
  const year = monday.getFullYear();
  const jan4 = new Date(year, 0, 4);
  const jan4Dow = jan4.getDay() || 7;
  const firstMonday = new Date(year, 0, 4 - (jan4Dow - 1));
  const week = Math.round((monday - firstMonday) / 604800000) + 1;
  return year + '-W' + String(week).padStart(2, '0');
}

export { isoWeekRangeOf };