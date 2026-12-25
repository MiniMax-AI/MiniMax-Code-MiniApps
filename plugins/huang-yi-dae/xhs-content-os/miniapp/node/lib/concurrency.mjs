// 有界并发映射：保留原始数组顺序，同时限制文件描述符并发量，避免 Windows 上大目录触发 EMFILE。
export const DEFAULT_IO_CONCURRENCY = 16;

export async function mapConcurrent(items, worker, limit = DEFAULT_IO_CONCURRENCY) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const workerCount = Math.max(1, Math.min(Number(limit) || DEFAULT_IO_CONCURRENCY, list.length));
  const results = new Array(list.length);
  let cursor = 0;

  async function runWorker() {
    while (cursor < list.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(list[index], index);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}
