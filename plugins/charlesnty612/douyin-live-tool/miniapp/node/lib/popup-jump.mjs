// 点名（manual jump）：把「用户选择的队列序号」映射到具体商品，并执行现有真实弹窗链路。
// 抽成独立模块：生产代码直接调用，测试可用替身复刻同一时序（不接触真实页面）。
import { ok, fail, isOk } from './result.mjs';

// 纯函数：序号 → 队列项。越界/非整数必须明确失败，绝不静默回退到第 1 个。
export function pickJumpTarget(queue, position) {
  const total = Array.isArray(queue) ? queue.length : 0;
  if (!total) return fail(new Error('商品队列为空，请先读取商品列表并开始讲解'));
  const pos = Number(position);
  if (!Number.isInteger(pos) || pos < 1) return fail(new Error('点名序号必须是正整数'));
  if (pos > total) return fail(new Error(`点名序号超出范围（当前队列 ${total} 个商品）`));
  const item = queue[pos - 1];
  if (!item || !Number.isInteger(item.id) || item.id <= 0) return fail(new Error(`第 ${pos} 个商品缺少有效商品 ID，无法点名`));
  return ok({ index: pos - 1, item, total });
}

// 编排：取消当前讲解（若与目标不同）→ 对目标执行真实讲解 → 汇报结果
export async function performJump({
  queue, position, currentIndex, page, signal, identity,
  performPopup, cancelPopup, emit, accountId, logger,
}) {
  const picked = pickJumpTarget(queue, position);
  if (!isOk(picked)) return picked;
  const { index, item, total } = picked.value;

  const prev = Number.isInteger(currentIndex) && currentIndex >= 0 ? queue[currentIndex] : null;
  if (prev && prev.id !== item.id) {
    const c = await cancelPopup(page, prev.id, signal);
    // 取消当前讲解失败时必须停下：平台可能把紧接着的点击当成「取消/切换」，
    // 点名目标未必真正生效，继续点会给出「已点名」的假结论。
    if (!isOk(c)) {
      return fail(new Error(`点名前取消当前讲解失败（${c.error.message}）：已停止，请到中控台确认当前讲解状态后重试`));
    }
  }

  const r = await performPopup(page, item.id, signal);
  if (!isOk(r)) return r;

  emit?.('popup', { identity, accountId, goodsId: item.id, goodsName: item.name, index: index + 1, total, phase: 'named' });
  return ok({ goodsId: item.id, name: item.name, position: index + 1, total });
}
