// Describe the service's calendar without changing the persisted schedule.
// Compare observed wall-clock minutes in chronological order on DST transitions.
// For example, a missing 02:30 is due at 03:00, not 03:30.
export function scheduleTime(config, now, dueNow, completed) {
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const info = { zone, dueNow: !!dueNow, nextAt: null };
  if (!config.enabled || dueNow) return info;
  const [hour, minute] = config.time.split(":").map(Number);
  // A corrected device clock may precede activation or the last completed
  // calendar day by months. Start the bounded search at the first valid day.
  const after = config.through ? new Date(config.through + "T00:00:00") : null;
  if (after) after.setDate(after.getDate() + 1);
  const cursor = new Date(Math.max(now, after?.getTime() || 0,
    config.since ? Date.parse(config.since + "T00:00:00") : 0));
  cursor.setHours(0, 0, 0, 0);
  // More than the longest saved history, even if the clock moved backwards.
  for (let i = 0; i < 16; i++, cursor.setDate(cursor.getDate() + 1)) {
    const day = [cursor.getFullYear(), cursor.getMonth() + 1, cursor.getDate()]
      .map(n => String(n).padStart(2, "0")).join("-");
    if (day < config.since || completed(day)) continue;
    const candidate = new Date(cursor);
    candidate.setHours(hour, minute, 0, 0);
    if (candidate.getHours() === hour && candidate.getMinutes() === minute && candidate.getTime() >= now) {
      info.nextAt = candidate.getTime();
      break;
    }
    const next = new Date(cursor);
    next.setDate(next.getDate() + 1);
    for (let at = Math.max(cursor.getTime(), Math.ceil(now / 60000) * 60000); at < next.getTime(); at += 60000) {
      const date = new Date(at);
      if (date.getHours() * 60 + date.getMinutes() >= hour * 60 + minute) return { ...info, nextAt: at };
    }
  }
  return info;
}
