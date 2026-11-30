/**
 * 「问 Agent 深度复盘本局」提问文本组装。
 *
 * 把以下素材拼成一段结构化中文提问，经宿主桥接送到 MiniMax Code 对话框：
 *  - 本关真实标的 / 精确历史区间 / 所属价格行为母题
 *  - 关键棒演变（T0 起手定性 + 确认/证伪棒 + 演化总结 + 确认规则/证伪规则 + 教学点睛）
 *  - 玩家逐日仓位操作路径 与 PA-LightGBM 逐日胜算分 / 目标仓位
 *  - 人机最大分歧日的 TreeSHAP 归因
 */
import { RULES } from './rules.mjs';

const pct = (v) => `${(Number(v) * 100).toFixed(1)}%`;
const money = (v) => `${Number(v) >= 0 ? '+' : ''}${Math.round(Number(v)).toLocaleString('zh-CN')} 元`;

function pathLine(day, playerWeight, aiWeight, score, suggested) {
  const p = Number.isFinite(playerWeight) ? `${Math.round(playerWeight * 100)}%` : '—';
  const a = Number.isFinite(aiWeight) ? `${Math.round(aiWeight * 100)}%` : '—';
  const s = Number.isFinite(score) ? score : '—';
  const g = Number.isFinite(suggested) ? `${suggested}%` : '—';
  return `  - ${day}：玩家仓位 ${p}｜机器胜算分 ${s}、目标仓位 ${g}、实际仓位 ${a}`;
}

/**
 * 单关复盘提问
 * @param {object} level 关卡完整数据（含 daily / key_bars / setup）
 * @param {object} result 本关结算结果
 */
export function buildLevelReview(level, result) {
  const lines = [];
  lines.push(`【K线价格行为实战台 · 单关深度复盘】`);
  lines.push('');
  lines.push('我是用真实前复权历史行情做价格行为训练的玩家。请以 Al Brooks 价格行为学（Price Action）与蜡烛线微观结构为理论框架，帮我做一次赛后复盘。');
  lines.push('');
  lines.push('■ 本关真相');
  lines.push(`  - 标的：${level.name}（${level.code}），历史区间 ${level.date} 起 15 个交易日（数据段：${level.segment}）`);
  lines.push(`  - 价格行为母题：${level.motif_cn}`);
  lines.push(`  - 形态结局：${level.outcome_cn}`);
  lines.push(`  - 我的交易假设：${level.thesis}`);
  lines.push(`  - T0 ATR：${level.atr}，T0 收盘：${level.close0}`);
  if (level.levels) {
    lines.push(`  - 关键价位：箱体 ${level.levels.box_low}~${level.levels.box_high}，20 日支撑 ${level.levels.support_20d} / 阻力 ${level.levels.resistance_20d}，60 日支撑 ${level.levels.support_60d} / 阻力 ${level.levels.resistance_60d}`);
  }
  lines.push('');
  lines.push('■ 盘前形态识别');
  const quiz = result.quiz;
  if (quiz) {
    lines.push(`  - 我盘前判断的形态：${quiz.motifCn || quiz.motif}`);
    lines.push(`  - 实际形态：${level.motif_cn} → ${result.quizCorrect ? '✅ 识别正确' : '❌ 识别错误'}`);
  } else {
    lines.push('  - 本关未做形态识别打卡');
  }
  lines.push('');
  lines.push('■ 价格行为关键棒演变');
  if (level.setup) {
    lines.push(`  - 起手结构：${level.setup.text}`);
    lines.push(`  - 确认规则（Follow-through）：${level.setup.confirm_rule}`);
    lines.push(`  - 证伪规则（形态失效/假突破）：${level.setup.invalidate_rule}`);
  }
  for (const p of (level.key_bars && level.key_bars.pivots) || []) {
    lines.push(`  - ${p.day}（${p.date}）${p.verdict}：${p.candle}｜信号：${p.signal}｜相对 T0 收盘 ${pct(p.change_from_t0_pct)}｜当日胜算分 ${p.bullish_edge_score}、建议仓位 ${p.ai_position_pct}%`);
  }
  if (level.key_bars && level.key_bars.summary) {
    lines.push(`  - 整段演化：${level.key_bars.summary}`);
  }
  if (level.teaching_note) {
    lines.push(`  - 教学点睛：${level.teaching_note}`);
  }
  lines.push('');
  lines.push('■ 我的逐日操作路径（与机器决策对照）');
  const pc = new Map((result.playerCurve || []).map((p) => [p.day, p]));
  const ac = new Map((result.aiCurve || []).map((p) => [p.day, p]));
  const days = [...new Set([...pc.keys(), ...ac.keys()])].sort((a, b) => a - b);
  for (const d of days) {
    const daily = (level.daily || [])[d] || {};
    lines.push(pathLine(d === -1 ? 'T-1(开局)' : `T${d >= 0 ? `+${d}` : d}`,
      pc.get(d) ? pc.get(d).weight : null,
      ac.get(d) ? ac.get(d).weight : null,
      daily.bullish_edge_score,
      daily.ai_position_pct));
  }
  lines.push('');
  lines.push(`■ 结果`);
  lines.push(`  - 玩家：${money(result.playerPnl)}（${pct(result.playerReturn)}），AI：${money(result.aiPnl)}（${pct(result.aiReturn)}）→ ${result.playerPnl > result.aiPnl ? '玩家跑赢机器' : '机器跑赢玩家'}`);
  if (result.divergence) {
    lines.push(`  - 人机最大分歧在 T${result.divergence.dayIndex >= 0 ? `+${result.divergence.dayIndex}` : result.divergence.dayIndex}：玩家仓位 ${pct(result.divergence.playerWeight)} vs 机器仓位 ${pct(result.divergence.aiWeight)}，差 ${pct(result.divergence.diff)}；当日机器胜算分 ${result.divergence.score}`);
    if ((result.divergence.top3 || []).length) {
      lines.push('  - 该日机器的 TreeSHAP 归因（Top 3）：');
      for (const t of result.divergence.top3) {
        lines.push(`      · ${t.name_cn}（${t.feature}）SHAP ${t.shap} → ${t.push ? '推高' : '压低'}胜算：${t.text}`);
      }
    }
  }
  lines.push('');
  lines.push('■ 请你回答（结合价格行为学，不要泛泛而谈）');
  lines.push('  1. 起手出现了什么形态？我的盘前形态判断是否正确？如果错了，错在没看出哪一个价格行为细节？');
  lines.push('  2. 后续 15 天里，原形态是被跟随确认成真了，还是无跟随/跌破结构导致形态失效（假突破陷阱）？关键棒是哪一根？');
  lines.push('  3. 结合我的逐日仓位路径做操作诊断：我是否在证伪棒出现后未能识别失效而死扛亏损？是否被正常缩量回调吓跑卖飞？是否在确认棒果断顺势加仓？');
  lines.push('  4. 用价格行为学给我一句可执行的下次改进原则（针对这个母题）。');
  return lines.join('\n');
}

/**
 * 整局战报复盘提问
 */
export function buildMatchReview(summary, levelMap) {
  const lines = [];
  lines.push('【K线价格行为实战台 · 整局深度复盘】');
  lines.push('');
  lines.push(`我刚打完一局 ${summary.levels} 关的价格行为实战挑战（PA-LightGBM 人机同规则对决，手续费单边 0.075%，T+1 锁定，最小 10% 调仓）。请做一次总复盘。`);
  lines.push('');
  lines.push('■ 战绩');
  lines.push(`  - 最终段位：${summary.rank}`);
  lines.push(`  - 玩家：${money(summary.playerPnl)}（${pct(summary.playerReturn)}），AI：${money(summary.aiPnl)}（${pct(summary.aiReturn)}）`);
  lines.push(`  - 形态识别：${summary.quizRight}/${summary.quizTotal} 关识别正确`);
  lines.push('');
  lines.push('■ 逐关');
  for (const r of summary.levelDetails || []) {
    const lv = levelMap.get(r.levelId);
    const name = lv ? `${lv.name}（${lv.code}）` : r.levelId;
    lines.push(`  - 第 ${r.levelIndex + 1} 关 ${r.motifCn || r.motif}｜${name}｜${r.outcomeCn}`);
    lines.push(`      玩家 ${money(r.playerPnl)}（${pct(r.playerReturn)}）vs AI ${money(r.aiPnl)}（${pct(r.aiReturn)}）；识别 ${r.quizCorrect ? '正确' : '错误'}`);
  }
  lines.push('');
  lines.push('■ 请你回答');
  lines.push('  1. 从 Al Brooks 价格行为学看，我这一局最系统性的失误是什么（识别问题 / 确认棒不信任 / 证伪棒不认亏 / 仓位过重）？');
  lines.push('  2. 按 5 大母题拆解，我的短板在哪一类形态？下一阶段应该重点练哪一类，给出 3 条针对性训练原则。');
  lines.push('  3. 结合 PA-LightGBM 的胜算分与 SHAP 归因，我应该怎样用它来校准自己的盘感（什么时候该信机器、什么时候该信图形）？');
  return lines.join('\n');
}

export { RULES };
