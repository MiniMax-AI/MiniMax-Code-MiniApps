/**
 * 把累计值的变化摊到分钟桶上。
 *
 * 计数器只在累计值变化时才新增采样：一段长空档说明它这段时间根本没有上报，
 * 空档中间的分钟并不存在可归因的消耗。把整段增量摊到空档里的每一分钟上，
 * 「长时间没用模型」会被画成一条满负荷曲线。
 * 所以增量只归到空档末尾 capMs 之内，其余分钟按 0 计。
 *
 * @param {{ t: number, date: string, value: number }[]} samples
 * @param {number} now
 * @param {number} minutes
 * @param {number} capMs
 * @returns {{ buckets: number[], moved: boolean }}
 */
export function attributeBuckets(samples, now, minutes, capMs) {
  const buckets = new Array(minutes).fill(0);
  let moved = false;
  for (let index = 1; index < samples.length; index += 1) {
    const from = samples[index - 1];
    const to = samples[index];
    if (from.date !== to.date) continue;
    const delta = to.value - from.value;
    const span = to.t - from.t;
    if (delta <= 0 || span <= 0) continue;
    const effectiveFrom = Math.max(from.t, to.t - capMs);
    const effectiveSpan = to.t - effectiveFrom;
    if (effectiveSpan <= 0) continue;
    moved = true;
    for (let bucket = 0; bucket < minutes; bucket += 1) {
      const bucketStart = now - (minutes - bucket) * 60000;
      const overlap = Math.min(to.t, bucketStart + 60000) - Math.max(effectiveFrom, bucketStart);
      if (overlap > 0) buckets[bucket] += delta * (overlap / effectiveSpan);
    }
  }
  return { buckets, moved };
}
