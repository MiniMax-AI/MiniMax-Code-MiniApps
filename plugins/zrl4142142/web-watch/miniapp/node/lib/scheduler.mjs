// 定时抓取调度：按目标自己的间隔轮询，带并发上限与去重。
// 变化判定基于正文指纹（hash），相同即视为无变化。

import { fetchTarget } from './fetcher.mjs';
import { diffLines } from './differ.mjs';
import { describeSignals } from './extract.mjs';
import { nowIso, nextSeq, clamp } from './util.mjs';

const MAX_DIFF_OPS = 400;

export class Scheduler {
  constructor({ store, logger, onChange, onStatus, concurrency = 3, tickMs = 5000 }) {
    this.store = store;
    this.logger = logger;
    this.onChange = onChange ?? (() => {});
    this.onStatus = onStatus ?? (() => {});
    this.concurrency = concurrency;
    this.tickMs = tickMs;
    this.timer = null;
    this.controller = new AbortController();
    this.inFlight = new Set();
    this.running = 0;
    this.stopped = false;
    this.stats = { checks: 0, changes: 0, errors: 0, lastCheckAt: null };
  }

  start() {
    if (this.timer) return;
    this.stopped = false;
    this.controller = new AbortController();
    this.timer = setInterval(() => { void this.tick(); }, this.tickMs);
    setTimeout(() => { void this.tick(); }, 1500).unref?.();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    // 取消在途抓取：插件关闭后不再落盘、也不再推送。
    this.controller.abort();
  }

  async tick() {
    if (this.stopped) return;
    const now = Date.now();
    const due = this.store.listTargets().filter((target) => {
      if (!target.enabled) return false;
      if (this.inFlight.has(target.id)) return false;
      const intervalMs = clamp(Number(target.intervalSec) || 60, 15, 86400) * 1000;
      const last = target.lastCheckedAt ? Date.parse(target.lastCheckedAt) : 0;
      return now - last >= intervalMs;
    });
    // 错峰：按目标顺序排队，避免同一秒全打出去。
    for (const target of due.slice(0, this.concurrency * 2)) {
      if (this.running >= this.concurrency) break;
      void this.run(target);
    }
  }

  async scanAll() {
    const targets = this.store.listTargets().filter((t) => t.enabled);
    const results = [];
    for (const target of targets) {
      results.push(await this.run(target));
    }
    return results;
  }

  async run(target) {
    if (this.inFlight.has(target.id)) return { skipped: true, reason: 'in_flight' };
    this.inFlight.add(target.id);
    this.running += 1;
    const started = Date.now();
    try {
      const result = await fetchTarget(target, { timeoutMs: 25_000, signal: this.controller.signal });
      // 关闭期间拿到的结果直接丢弃，避免关掉插件后还写入变更或推送。
      if (this.stopped) return { targetId: target.id, changed: false, reason: 'stopped' };
      this.stats.checks += 1;
      this.stats.lastCheckAt = nowIso();

      // 失败响应不是页面内容：保留上一份快照与指纹，不记变更、不推送。
      // 否则一次 5xx 会把错误页当成「页面变了」，站点恢复时还会再报一次。
      if (!result.ok) {
        this.store.updateTarget(target.id, {
          lastCheckedAt: result.fetchedAt,
          lastStatus: 'http_error',
          lastError: `HTTP ${result.status}`,
          lastDurationMs: result.durationMs,
        });
        this.onStatus(target);
        return { targetId: target.id, changed: false, error: `http_${result.status}` };
      }

      const previousHash = target.lastHash ?? null;
      const previousSnapshotId = target.lastSnapshotId ?? null;
      const changed = previousHash !== null && previousHash !== result.hash;

      let newSnapshotId = previousSnapshotId;
      if (previousHash === null || changed) {
        const snapshot = await this.store.saveSnapshot(target.id, {
          url: target.url,
          finalUrl: result.finalUrl,
          status: result.status,
          fetchedAt: result.fetchedAt,
          hash: result.hash,
          lines: result.lines,
          html: result.html,
        });
        newSnapshotId = snapshot.id;
      }

      let change = null;
      if (changed && previousSnapshotId && newSnapshotId) {
        const prev = await this.store.readSnapshot(target.id, previousSnapshotId);
        const next = await this.store.readSnapshot(target.id, newSnapshotId);
        const diff = diffLines(prev?.text ? prev.text.split('\n') : [], next?.text ? next.text.split('\n') : []);
        change = {
          id: `c-${nowIso().replace(/[:.]/g, '-')}-${nextSeq()}`,
          targetId: target.id,
          targetName: target.name,
          category: target.category,
          detectedAt: result.fetchedAt,
          prevSnapshotId: previousSnapshotId,
          newSnapshotId,
          added: diff.added,
          removed: diff.removed,
          changed: diff.changed,
          diffSummary: diff.summary,
          headline: describeSignals(result.signals),
          diff: diff.ops.slice(0, MAX_DIFF_OPS),
          diffTruncated: diff.ops.length > MAX_DIFF_OPS,
          url: result.finalUrl ?? target.url,
        };
        this.store.addChange(change);
        this.stats.changes += 1;
      }

      this.store.updateTarget(target.id, {
        lastCheckedAt: result.fetchedAt,
        lastStatus: 'ok',
        lastError: null,
        lastHash: result.hash,
        lastSnapshotId: newSnapshotId,
        lastDurationMs: result.durationMs,
        lastChangeAt: change ? change.detectedAt : target.lastChangeAt ?? null,
        changeCount: (target.changeCount ?? 0) + (change ? 1 : 0),
      });

      await this.store.pruneSnapshots(target.id);

      if (change) {
        this.logger?.info?.('web-watch.change.detected', { target: target.id, category: target.category });
        await this.onChange(change, target);
      } else {
        this.onStatus(target);
      }
      return { targetId: target.id, changed: Boolean(change), change };
    } catch (error) {
      // 关闭导致的取消不算错误状态。
      if (error?.code === 'cancelled' || this.stopped) {
        return { targetId: target.id, changed: false, reason: 'cancelled' };
      }
      this.stats.errors += 1;
      this.store.updateTarget(target.id, {
        lastCheckedAt: nowIso(),
        lastStatus: 'error',
        lastError: String(error?.message ?? error).slice(0, 200),
      });
      this.logger?.warn?.('web-watch.check.failed', { target: target.id });
      this.onStatus(target);
      return { targetId: target.id, error: String(error?.message ?? error) };
    } finally {
      this.inFlight.delete(target.id);
      this.running -= 1;
      void started;
    }
  }
}
