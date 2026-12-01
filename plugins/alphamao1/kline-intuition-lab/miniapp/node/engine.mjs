/**
 * 价格行为实战台 · 游戏引擎（玩学分离架构 + 四维基本功量化评估）
 */
import { RULES } from './rules.mjs';

export const BUY = 'buy';
export const SELL = 'sell';
export const HOLD = 'hold';

export function snapWeight(w) {
  const n = Number(w);
  if (!Number.isFinite(n)) return 0;
  const steps = Math.round(n / RULES.step) * RULES.step;
  return Math.min(1, Math.max(0, Math.round(steps * 1000) / 1000));
}

function pivotDayIndex(keyBars) {
  const out = [];
  for (const p of (keyBars && keyBars.pivots) || []) {
    const m = /^T\+(\d+)$/.exec(p.day || '');
    if (m) out.push(Number(m[1]));
  }
  return out;
}

export function createSide(capital, price, legacyWeight) {
  const shares = legacyWeight > 0 ? Math.floor((capital * legacyWeight) / price) : 0;
  const cost = shares * price;
  return {
    capital,
    cash: capital - cost,
    shares,
    sellable: shares,
    frozen: 0,
    weight: legacyWeight,
    equity: capital,
    curve: [{ day: -1, equity: capital, weight: legacyWeight, cash: capital - cost }],
    trades: [],
  };
}

export function tradeToWeight(side, targetWeight, price, dayIndex, label) {
  const equity = side.cash + side.shares * price;
  const desired = targetWeight * equity;
  const current = side.shares * price;
  const delta = desired - current;
  const before = { weight: side.weight, shares: side.shares, cash: side.cash };

  if (Math.abs(delta) < Math.max(1, equity * 0.04)) {
    return { side: HOLD, weightBefore: before.weight, weightAfter: before.weight, qty: 0, price };
  }
  if (delta > 0) {
    const maxAfford = side.cash / (price * (1 + RULES.fee));
    const qty = Math.min(Math.floor(delta / price), Math.floor(maxAfford));
    if (qty <= 0) {
      return { side: HOLD, weightBefore: before.weight, weightAfter: before.weight, qty: 0, price, note: '现金不足，无法加仓' };
    }
    const gross = qty * price;
    const fee = gross * RULES.fee;
    side.cash -= gross + fee;
    side.shares += qty;
    side.frozen += qty;
    side.weight = (side.shares * price) / Math.max(equity, 1e-9);
    side.trades.push({ day: dayIndex, label, side: BUY, qty, price, fee, weightBefore: before.weight, weightAfter: side.weight });
    return { side: BUY, weightBefore: before.weight, weightAfter: side.weight, qty, price, fee };
  }
  const qty = Math.min(Math.floor(-delta / price), side.sellable);
  if (qty <= 0) {
    return {
      side: HOLD,
      weightBefore: before.weight,
      weightAfter: before.weight,
      qty: 0,
      price,
      note: side.sellable <= 0 ? 'T+1 锁定：当日新买份额次日才能卖出' : '无足够可卖份额',
    };
  }
  const gross = qty * price;
  const fee = gross * RULES.fee;
  side.cash += gross - fee;
  side.shares -= qty;
  side.sellable -= qty;
  side.weight = (side.shares * price) / Math.max(equity, 1e-9);
  side.trades.push({ day: dayIndex, label, side: SELL, qty, price, fee, weightBefore: before.weight, weightAfter: side.weight });
  return { side: SELL, weightBefore: before.weight, weightAfter: side.weight, qty, price, fee };
}

export function unlockT1(side) {
  if (side.frozen > 0) {
    side.sellable += side.frozen;
    side.frozen = 0;
  }
}

export function aiDecision(dailyEntry, aiWeight) {
  const score = Number(dailyEntry.bullish_edge_score);
  const modelTarget = Number(dailyEntry.ai_position_pct) / 100;
  const diff = Math.abs(modelTarget - aiWeight);

  if (score < RULES.aiClearScore) {
    if (Math.abs(aiWeight) < 1e-9) {
      return { target: 0, action: HOLD, reason: `多头温度 ${score} 低于风控阈值，机器保持空仓观望` };
    }
    return { target: 0, action: SELL, reason: `多头温度跌至 ${score}，机器触发风控清仓离场` };
  }
  if (diff < RULES.aiMinTradeDelta) {
    return { target: aiWeight, action: HOLD, reason: `多头温度 ${score}，机器维持 ${Math.round(aiWeight * 100)}% 仓位不变` };
  }
  return {
    target: modelTarget,
    action: modelTarget > aiWeight ? BUY : SELL,
    reason: modelTarget > aiWeight
      ? `多头温度升至 ${score}，机器加仓至 ${(modelTarget * 100).toFixed(0)}%`
      : `多头温度回落至 ${score}，机器减仓至 ${(modelTarget * 100).toFixed(0)}%`,
  };
}

export function legacyWeightFor(level) {
  if (level.motif === 'climax_wedge_top') return RULES.legacyWeight;
  return 0;
}

export function buildBars(level) {
  const bars = [];
  const past = level.past || {};
  const fut = level.future || {};
  const n = (past.dates || []).length;
  for (let i = 0; i < n; i++) {
    bars.push({
      idx: i,
      date: past.dates[i],
      open: past.o[i], high: past.h[i], low: past.l[i], close: past.c[i],
      volume: past.v[i], ema20: past.ema20 ? past.ema20[i] : null,
      label: i === n - 1 ? 'T0' : `T${i - (n - 1)}`,
    });
  }
  const m = (fut.dates || []).length;
  for (let i = 0; i < m; i++) {
    bars.push({
      idx: n + i,
      date: fut.dates[i],
      open: fut.o[i], high: fut.h[i], low: fut.l[i], close: fut.c[i],
      volume: fut.v[i], ema20: fut.ema20 ? fut.ema20[i] : null,
      label: `T+${i + 1}`,
    });
  }
  return bars;
}

/** 盘中纯粹实战视图：只给裸 K + 20EMA + 量能，不提前剧透画线与文案 */
export function blindLevel(level, opts = {}) {
  const bars = buildBars(level);
  const legacy = legacyWeightFor(level);
  const visible = bars.slice(0, 60);
  return {
    key: opts.key,
    index: opts.index,
    total: opts.total,
    bars: visible.map((b) => ({
      t: b.idx, o: b.open, h: b.high, l: b.low, c: b.close, v: b.volume,
      ema: b.ema20, label: b.label,
    })),
    atr: level.atr,
    close0: level.close0,
    levels: level.levels,
    initialPosition: legacy > 0
      ? {
          type: 'legacy',
          weight: legacy,
          cash: RULES.capital * (1 - legacy),
          note: '高位持仓特训：开局持有 70% 获利老仓，T0 当日即可随时减仓或清仓',
        }
      : {
          type: 'flat',
          weight: 0,
          cash: RULES.capital,
          note: '空仓实战开局：由你在 T0 信号棒收盘处自主决定首笔仓位',
        },
    rules: RULES,
  };
}

/** 结算后的完整教学真相视图（含几何画线 drawings 与 4 帧带教讲稿 walkthrough） */
export function fullLevel(level) {
  return {
    id: level.id, code: level.code, name: level.name, date: level.date,
    year: level.year, segment: level.segment,
    motif: level.motif, motif_cn: level.motif_cn,
    outcome: level.outcome, outcome_cn: level.outcome_cn, thesis: level.thesis,
    teaching_note: level.teaching_note,
    setup: level.setup,
    drawings: level.drawings || { lines: [], markers: [] },
    walkthrough: level.walkthrough || null,
    key_bars: level.key_bars,
    forward: level.forward,
    levels: level.levels,
    atr: level.atr, close0: level.close0,
    quality: level.quality,
    daily: level.daily,
  };
}

export function newMatch(cfg, levels, meta, id) {
  return {
    id,
    cfg,
    createdAt: Date.now(),
    index: 0,
    levelIds: levels.map((l) => l.id),
    levelData: levels,
    meta,
    player: { capital: RULES.capital, side: null },
    model: { capital: RULES.capital, side: null },
    quiz: [],
    results: [],
    curve: [],
    finished: false,
  };
}

export function startLevel(m, level) {
  const price = Number(level.close0);
  const legacy = legacyWeightFor(level);
  m.player.side = createSide(m.player.capital, price, legacy);
  m.model.side = createSide(m.model.capital, price, legacy);
  m.levelStart = {
    playerCapital: m.player.capital,
    modelCapital: m.model.capital,
    legacy,
  };
  return m.levelStart;
}

export function decideDay(m, level, dayIndex, targetWeight) {
  const bars = buildBars(level);
  const bar = bars[59 + dayIndex];
  const price = Number(bar.close);
  const snap = snapWeight(targetWeight);

  if (dayIndex > 0) {
    unlockT1(m.player.side);
    unlockT1(m.model.side);
  }

  const playerTrade = tradeToWeight(m.player.side, snap, price, dayIndex, '你');

  const dailyEntry = level.daily[dayIndex] || {};
  const aiSide = m.model.side;
  const decision = aiDecision(dailyEntry, aiSide.weight);
  const aiTrade = decision.action === HOLD
    ? { side: HOLD, weightBefore: aiSide.weight, weightAfter: aiSide.weight, qty: 0, price }
    : tradeToWeight(aiSide, decision.target, price, dayIndex, 'AI');

  const playerEquity = m.player.side.cash + m.player.side.shares * price;
  const aiEquity = m.model.side.cash + m.model.side.shares * price;
  m.player.side.equity = playerEquity;
  m.model.side.equity = aiEquity;
  m.player.side.curve.push({ day: dayIndex, equity: playerEquity, weight: m.player.side.weight, cash: m.player.side.cash });
  m.model.side.curve.push({ day: dayIndex, equity: aiEquity, weight: m.model.side.weight, cash: m.model.side.cash });

  return {
    dayIndex,
    day: bar.label,
    barIndex: 59 + dayIndex,
    price,
    player: {
      targetWeight: snap,
      trade: playerTrade,
      weight: m.player.side.weight,
      shares: m.player.side.shares,
      sellable: m.player.side.sellable,
      frozen: m.player.side.frozen,
      cash: m.player.side.cash,
      equity: playerEquity,
      sellableValue: m.player.side.sellable * price,
    },
    ai: {
      score: dailyEntry.bullish_edge_score,
      winRate: dailyEntry.hist_win_rate,
      baseWinRate: dailyEntry.base_win_rate ?? 0.47,
      suggested: dailyEntry.ai_position_pct,
      action: aiTrade.side,
      reason: decision.reason,
      trade: aiTrade,
      weight: m.model.side.weight,
      shares: m.model.side.shares,
      cash: m.model.side.cash,
      equity: aiEquity,
      candle: dailyEntry.candle,
      top3: dailyEntry.top3_shap || [],
    },
    curve: buildCurve(m),
  };
}

export function fastForward(m, level, dayIndex, steps) {
  const out = [];
  for (let i = 0; i < steps; i++) {
    const t = dayIndex + i;
    if (t > RULES.decisionDays - 1) break;
    const bars = buildBars(level);
    const price = Number(bars[59 + t].close);
    if (t > 0) {
      unlockT1(m.player.side);
      unlockT1(m.model.side);
    }
    const playerBefore = m.player.side.weight;
    const dailyEntry = level.daily[t] || {};
    const decision = aiDecision(dailyEntry, m.model.side.weight);
    const aiTrade = decision.action === HOLD
      ? { side: HOLD, weightBefore: m.model.side.weight, weightAfter: m.model.side.weight, qty: 0, price }
      : tradeToWeight(m.model.side, decision.target, price, t, 'AI');
    const playerEquity = m.player.side.cash + m.player.side.shares * price;
    const aiEquity = m.model.side.cash + m.model.side.shares * price;
    m.player.side.equity = playerEquity;
    m.model.side.equity = aiEquity;
    m.player.side.curve.push({ day: t, equity: playerEquity, weight: m.player.side.weight, cash: m.player.side.cash });
    m.model.side.curve.push({ day: t, equity: aiEquity, weight: m.model.side.weight, cash: m.model.side.cash });
    out.push({
      dayIndex: t,
      day: bars[59 + t].label,
      barIndex: 59 + t,
      price,
      player: {
        weight: m.player.side.weight,
        equity: playerEquity,
        cash: m.player.side.cash,
        held: true,
        trade: { side: HOLD, weightBefore: playerBefore, weightAfter: m.player.side.weight, qty: 0, price },
      },
      ai: {
        score: dailyEntry.bullish_edge_score,
        winRate: dailyEntry.hist_win_rate,
        baseWinRate: dailyEntry.base_win_rate ?? 0.47,
        suggested: dailyEntry.ai_position_pct,
        action: aiTrade.side,
        trade: aiTrade,
        reason: decision.reason,
        weight: m.model.side.weight,
        equity: aiEquity,
        candle: dailyEntry.candle,
        top3: dailyEntry.top3_shap || [],
      },
    });
  }
  return { steps: out, curve: buildCurve(m) };
}

/** 计算本关的四维基本功表现评分（0~100） */
function evaluateSkills(level, curve, playerReturn, quizCorrect) {
  const m = level.motif;
  const o = level.outcome;
  const pts = curve.filter((p) => p.day >= 0);
  const wAt = (d) => {
    const found = pts.find((p) => p.day === d);
    return found ? found.weight : (pts.length ? pts[pts.length - 1].weight : 0);
  };
  const trigDay = level.walkthrough?.frame2?.key_day_index ?? (pivotDayIndex(level.key_bars)[0] || 2);
  const w0 = wAt(0);
  const wAfterTrig = Math.min(wAt(trigDay), wAt(Math.min(14, trigDay + 1)));
  const avgAfterTrig = (() => {
    const tail = pts.filter((p) => p.day >= trigDay);
    if (!tail.length) return w0;
    return tail.reduce((s, x) => s + x.weight, 0) / tail.length;
  })();

  const scores = {};

  // 1. 周期与位置辨识力：盘前识别 + T0 起手不过度赌命
  let cycleScore = 65;
  if (quizCorrect === true) cycleScore += 22;
  else if (quizCorrect === false) cycleScore -= 18;
  if (m === 'breakout_follow' || m === 'wedge_climax_low') {
    // 区间突破首日或左侧摸底不宜 90%+ 盲目梭哈
    if (w0 <= 0.6) cycleScore += 13;
    else if (w0 >= 0.9) cycleScore -= 15;
  } else if (m === 'climax_wedge_top') {
    if (w0 <= 0.7) cycleScore += 10;
    else cycleScore -= 15;
  }
  scores.cycle_read = Math.max(15, Math.min(100, Math.round(cycleScore)));

  // 2. 右侧跟随力（仅在多头成真或强势续涨局重点考核）
  if ((m !== 'climax_wedge_top' && o === 'success') || (m === 'climax_wedge_top' && o === 'failure')) {
    const base = 35 + avgAfterTrig * 55 + (playerReturn > 0.04 ? 12 : playerReturn < 0 ? -15 : 0);
    scores.follow_add = Math.max(15, Math.min(100, Math.round(base)));
  }

  // 3. 前提证伪止损力（仅在多头证伪杀跌局重点考核）
  if (m !== 'climax_wedge_top' && o === 'failure') {
    const cutBonus = (1 - wAfterTrig) * 65 + (1 - avgAfterTrig) * 25 + (playerReturn > -0.03 ? 10 : -10);
    scores.invalid_cut = Math.max(10, Math.min(100, Math.round(cutBonus)));
  }

  // 4. 高潮派发锁利力（仅在高位高潮局考核）
  if (m === 'climax_wedge_top') {
    if (o === 'success') {
      // 真见顶：破位后越快减至低仓分数越高
      const protect = (1 - avgAfterTrig) * 75 + (playerReturn > -0.025 ? 20 : 0);
      scores.climax_protect = Math.max(15, Math.min(100, Math.round(protect)));
    } else {
      // 强势旗形洗盘：未被震出局拿住主升
      const hold = avgAfterTrig * 70 + (playerReturn > 0.05 ? 25 : 0);
      scores.climax_protect = Math.max(20, Math.min(100, Math.round(hold)));
    }
  }

  return { trigDay, w0, wAfterTrig, avgAfterTrig, scores };
}

export function settleLevel(m, level) {
  const bars = buildBars(level);
  const price = Number(bars[bars.length - 1].close);
  unlockT1(m.player.side);
  unlockT1(m.model.side);

  // 计算截至 T+15 收盘的真实终值后再平仓结算（不额外收清盘强平虚拟费以免扭曲空仓/持仓对比，或保持同等规则）
  const playerTrade = tradeToWeight(m.player.side, 0, price, RULES.horizon, '结算平仓');
  const aiTrade = tradeToWeight(m.model.side, 0, price, RULES.horizon, 'AI结算平仓');

  const playerEquity = m.player.side.cash;
  const aiEquity = m.model.side.cash;
  const start = m.levelStart || { playerCapital: RULES.capital, modelCapital: RULES.capital };
  const playerPnl = playerEquity - start.playerCapital;
  const aiPnl = aiEquity - start.modelCapital;
  const playerReturn = start.playerCapital ? playerPnl / start.playerCapital : 0;

  const pc = m.player.side.curve.filter((x) => x.day >= 0);
  const mc = m.model.side.curve.filter((x) => x.day >= 0);
  let divergence = null;
  for (let i = 0; i < Math.min(pc.length, mc.length); i++) {
    const diff = Math.abs((pc[i].weight || 0) - (mc[i].weight || 0));
    if (!divergence || diff > divergence.diff) {
      divergence = { dayIndex: pc[i].day, diff, playerWeight: pc[i].weight, aiWeight: mc[i].weight };
    }
  }
  const divDay = divergence ? divergence.dayIndex : (level.walkthrough?.frame2?.key_day_index ?? 0);
  const divEntry = level.daily[divDay] || level.daily[0] || {};

  const quiz = m.quiz[m.index] || null;
  const quizCorrect = quiz ? quiz.motif === level.motif : null;
  const skillEval = evaluateSkills(level, m.player.side.curve, playerReturn, quizCorrect);

  const result = {
    levelId: level.id,
    motif: level.motif,
    motifCn: level.motif_cn,
    outcome: level.outcome,
    outcomeCn: level.outcome_cn,
    startCapital: start.playerCapital,
    playerEquity,
    playerPnl,
    playerReturn,
    playerTrades: m.player.side.trades.filter((t) => t.day < RULES.horizon),
    playerCurve: m.player.side.curve,
    aiEquity,
    aiPnl,
    aiReturn: start.modelCapital ? aiPnl / start.modelCapital : 0,
    aiTrades: m.model.side.trades.filter((t) => t.day < RULES.horizon),
    aiCurve: m.model.side.curve,
    finalTrade: { player: playerTrade, ai: aiTrade },
    divergence: divergence
      ? {
          ...divergence,
          day: divEntry.day || `T+${divDay}`,
          candle: divEntry.candle || '',
          score: divEntry.bullish_edge_score,
          winRate: divEntry.hist_win_rate,
          baseWinRate: divEntry.base_win_rate ?? 0.47,
          top3: divEntry.top3_shap || [],
        }
      : null,
    skillEval,
    quiz,
    quizCorrect,
    at: new Date().toISOString(),
  };

  m.player.capital = playerEquity;
  m.model.capital = aiEquity;
  m.results.push(result);
  m.curve.push({
    levelIndex: m.index,
    playerEquity,
    aiEquity,
    playerPnl,
    aiPnl,
  });
  return result;
}

export function buildCurve(m) {
  return {
    levels: m.curve.map((c) => ({
      levelIndex: c.levelIndex,
      playerEquity: Math.round(c.playerEquity * 100) / 100,
      aiEquity: Math.round(c.aiEquity * 100) / 100,
    })),
    player: (m.player.side ? m.player.side.curve : []).map((p) => ({
      day: p.day, equity: Math.round(p.equity * 100) / 100, weight: p.weight,
    })),
    ai: (m.model.side ? m.model.side.curve : []).map((p) => ({
      day: p.day, equity: Math.round(p.equity * 100) / 100, weight: p.weight,
    })),
  };
}

export function summarize(m) {
  const playerEquity = m.player.capital;
  const aiEquity = m.model.capital;
  const playerPnl = playerEquity - RULES.capital;
  const aiPnl = aiEquity - RULES.capital;
  const ret = playerPnl / RULES.capital;
  const beatAi = playerPnl > aiPnl;
  const won = playerPnl > 0;
  const quizRight = m.quiz.filter((q) => q && q.correct).length;
  const quizTotal = m.quiz.filter(Boolean).length;

  let rank = '见习读图员';
  if (ret >= 0.18 && beatAi) rank = '价格行为宗师';
  else if (ret >= 0.10) rank = '资深盘感交易员';
  else if (ret >= 0.03) rank = '顺势纪律猎手';
  else if (ret >= -0.03) rank = '稳健控仓学徒';
  else rank = '逆势扛单新手';

  return {
    id: m.id,
    at: new Date().toISOString(),
    cfg: m.cfg,
    levels: m.results.length,
    playerEquity: Math.round(playerEquity * 100) / 100,
    aiEquity: Math.round(aiEquity * 100) / 100,
    playerPnl: Math.round(playerPnl * 100) / 100,
    aiPnl: Math.round(aiPnl * 100) / 100,
    playerReturn: ret,
    aiReturn: aiPnl / RULES.capital,
    beatAi,
    won,
    rank,
    quizRight,
    quizTotal,
    curve: m.curve.map((c) => ({
      levelIndex: c.levelIndex,
      playerEquity: Math.round(c.playerEquity * 100) / 100,
      aiEquity: Math.round(c.aiEquity * 100) / 100,
    })),
    levelDetails: m.results,
  };
}

export function keyBarDays(level) {
  return pivotDayIndex(level.key_bars);
}
