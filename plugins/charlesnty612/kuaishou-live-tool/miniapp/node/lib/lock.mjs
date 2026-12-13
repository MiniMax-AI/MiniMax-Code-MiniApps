// 账号级单例：同一账号同时只允许一条任务链。
//
// 为什么不用文件锁：文件锁解决的是"两个进程/两个实例抢同一个账号"，代价是
// 崩溃后残留锁文件、需要 PID 校验与人工清理。本应用的运行形态是单进程随窗口
// 存活，真正需要防的是"同一进程里两条任务链抢同一个账号"（典型：两个 worker
// 同时改车，一个砍一个加，最后车上的商品数与预期不符且无报错）。
//
// 因此实现为内存单例 + 启动对账：
//   - 占用只存在于本次进程生命周期，进程退出即消失，不存在幽灵锁文件；
//   - 上次运行残留的 running 任务在启动时统一标记为 interrupted（见 domain.init），
//     界面不会显示一个永远"进行中"的任务；
//   - 冲突必须给出可读原因（谁在跑、跑了多久），而不是一句"操作失败"。
import { ok, fail } from './result.mjs';
import { AppError } from './result.mjs';

export class AccountLocks {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.held = new Map(); // accountId -> { taskId, label, startedAt }
  }

  get(accountId) {
    return this.held.get(String(accountId)) || null;
  }

  /** 尝试占用。已占用时返回 ACCOUNT_BUSY + 可读原因（含已运行时长）。 */
  acquire(accountId, { label = '任务', taskId } = {}) {
    const id = String(accountId ?? '');
    if (!id) return fail(new AppError('BAD_REQUEST', '缺少账号标识'));
    const existing = this.held.get(id);
    if (existing) {
      const runningSec = Math.max(0, Math.round((this.now() - existing.startedAt) / 1000));
      return fail(new AppError('ACCOUNT_BUSY',
        '账号「' + id + '」正在执行「' + existing.label + '」（已运行 ' + runningSec + ' 秒）。'
        + '同一账号同时只允许一条任务链，请等它结束后再试；如果它卡住了，先停止该任务。',
        { accountId: id, running: { ...existing, runningSec } }));
    }
    const entry = { taskId: String(taskId || ('t' + this.now())), label: String(label), startedAt: this.now() };
    this.held.set(id, entry);
    return ok(entry);
  }

  /** 只有持有者能释放，避免"别人的任务结束时把当前任务放掉"。 */
  release(accountId, taskId) {
    const id = String(accountId ?? '');
    const existing = this.held.get(id);
    if (!existing) return false;
    if (taskId !== undefined && existing.taskId !== String(taskId)) return false;
    this.held.delete(id);
    return true;
  }

  snapshot() {
    return [...this.held.entries()].map(([accountId, v]) => ({
      accountId,
      label: v.label,
      taskId: v.taskId,
      startedAt: v.startedAt,
      runningSec: Math.max(0, Math.round((this.now() - v.startedAt) / 1000)),
    }));
  }

  clear() { this.held.clear(); }
}
