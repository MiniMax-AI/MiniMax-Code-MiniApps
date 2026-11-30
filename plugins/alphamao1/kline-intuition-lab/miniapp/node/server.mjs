/**
 * K线价格行为实战台 —— Mini App Node 运行时。
 *
 * 职责：
 *  - 提供页面与静态资源（Vite 构建产物，依赖全部本地打包，无外网 CDN）
 *  - 权威裁决玩家与 PA-LightGBM 的每一根 K 线（同一套 T+1 / 手续费 / 10% 颗粒度规则）
 *  - 落盘战绩、5 大母题能力画像与错题本到宿主分配的 dataDir
 *  - 组装「问 Agent 深度复盘」的提问文本
 *  - 调用同花顺 iFinD 拉取任意新 A 股，实时生成新关卡
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { RULES, MOTIF_ORDER } from './rules.mjs';
import {
  blindLevel, buildBars, buildCurve, decideDay, fastForward, fullLevel,
  legacyWeightFor, newMatch, settleLevel, snapWeight, startLevel, summarize,
} from './engine.mjs';
import { allLevels, builtinLevels, builtinMeta, findLevel, motifs, pickMatchLevels } from './pa_levels.mjs';
import { Store } from './store.mjs';
import { buildLevelReview, buildMatchReview } from './review.mjs';

/** @type {Map<string, object>} */
const matches = new Map();
let matchSeq = 0;
let store = null;
let context = null;

// ------------------------------------------------------------------ 工具
function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (d) => {
      size += d.length;
      if (size > 4 * 1024 * 1024) {
        reject(new Error('payload too large'));
        req.destroy();
        return;
      }
      chunks.push(d);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('invalid json'));
      }
    });
    req.on('error', reject);
  });
}

function currentMatch(id) {
  const m = matches.get(id);
  if (!m) throw new Error('对局不存在或已过期，请重新开局');
  return m;
}

function currentLevel(m) {
  const lv = m.levelData[m.index];
  if (!lv) throw new Error('本局已全部完成');
  return lv;
}

/** 关卡卡片（练习模式）：只给图形缩略与初始持仓类型，不剧透标的与结局 */
function levelCard(level, index, bestRecord) {
  const bars = buildBars(level);
  const visible = bars.slice(0, 60);
  const legacy = legacyWeightFor(level);
  return {
    key: `L${index + 1}`,
    id: level.id,
    motif: level.motif,
    motif_cn: level.motif_cn,
    custom: !!level.custom,
    segment: level.segment,
    bars: visible.map((b) => ({ t: b.idx, o: b.open, h: b.high, l: b.low, c: b.close })),
    initialPosition: legacy > 0 ? 'legacy70' : 'flat',
    initialPositionCn: legacy > 0 ? '开局持有 70% 历史老仓' : '开局空仓，T0 自主建仓',
    atr: level.atr,
    close0: level.close0,
    best: bestRecord
      ? { return: bestRecord.playerReturn, pnl: bestRecord.playerPnl, at: bestRecord.at }
      : null,
  };
}

function bestRecords() {
  const map = new Map();
  for (const r of store.listRecords()) {
    const cur = map.get(r.levelId);
    if (!cur || (r.playerReturn || 0) > (cur.playerReturn || 0)) map.set(r.levelId, r);
  }
  return map;
}

/** 对局状态快照 */
function matchState(m) {
  const lv = m.levelData[m.index];
  const price = lv ? Number(lv.close0) : 0;
  const p = m.player.side;
  const a = m.model.side;
  return {
    player: p ? {
      capital: Math.round(m.player.capital * 100) / 100,
      cash: Math.round(p.cash * 100) / 100,
      shares: p.shares,
      sellable: p.sellable,
      frozen: p.frozen,
      weight: p.weight,
      equity: Math.round((p.cash + p.shares * price) * 100) / 100,
    } : null,
    ai: a ? {
      capital: Math.round(m.model.capital * 100) / 100,
      cash: Math.round(a.cash * 100) / 100,
      shares: a.shares,
      weight: a.weight,
      equity: Math.round((a.cash + a.shares * price) * 100) / 100,
    } : null,
    index: m.index,
    total: m.levelData.length,
    dayIndex: m.dayIndex,
    quiz: m.quiz[m.index] || null,
    finished: m.finished,
  };
}

// ------------------------------------------------------------------ 路由
async function handleApi(req, res, url) {
  const path = url.pathname;
  const method = req.method || 'GET';

  // ---------------------------------------------------------------- 首页数据
  if (path === '/api/bootstrap' && method === 'GET') {
    const all = allLevels(store);
    const meta = builtinMeta();
    return sendJson(res, 200, {
      meta: { ...meta, rules: RULES, motifs: motifs() },
      library: {
        total: all.levels.length,
        builtin: builtinLevels().length,
        custom: all.levels.filter((l) => l.custom).length,
      },
      stocks: meta.stocks || [],
      customStocks: [...new Map(
        all.levels.filter((l) => l.custom).map((l) => [l.code, { code: l.code, name: l.name }]),
      ).values()],
    });
  }

  // ---------------------------------------------------------------- 关卡库（练习模式）
  if (path === '/api/library' && method === 'GET') {
    const all = allLevels(store);
    const motif = url.searchParams.get('motif');
    const list = motif && MOTIF_ORDER.includes(motif)
      ? all.levels.filter((l) => l.motif === motif)
      : all.levels;
    const best = bestRecords();
    const cards = list.map((l, i) => levelCard(l, i, best.get(l.id)));
    return sendJson(res, 200, { motifs: motifs(), cards, records: store.listRecords().length });
  }

  // ---------------------------------------------------------------- 开局
  if (path === '/api/match/start' && method === 'POST') {
    const body = await readBody(req);
    const all = allLevels(store);
    const mode = body.mode === 'practice' ? 'practice' : 'challenge';
    let levels;
    if (mode === 'practice') {
      const lv = findLevel(all.levels, body.levelId);
      if (!lv) return sendJson(res, 400, { error: '关卡不存在或已失效' });
      levels = [lv];
    } else {
      levels = pickMatchLevels(all.levels, RULES.matchLevels);
      if (!levels.length) return sendJson(res, 400, { error: '没有可用关卡' });
    }
    matchSeq += 1;
    const id = `PA${Date.now().toString(36)}-${matchSeq}`;
    const m = newMatch({ mode, motif: body.motif || null }, levels, all.meta, id);
    m.dayIndex = 0;
    m.quiz = [];
    m.levelStart = startLevel(m, levels[0]);
    matches.set(id, m);
    return sendJson(res, 200, {
      matchId: id,
      mode,
      index: 0,
      total: levels.length,
      level: blindLevel(levels[0], { key: 'L1', index: 0, total: levels.length }),
      state: matchState(m),
      rules: RULES,
      motifs: motifs(),
    });
  }

  // ---------------------------------------------------------------- 形态识别打卡
  if (path === '/api/match/quiz' && method === 'POST') {
    const body = await readBody(req);
    const m = currentMatch(body.matchId);
    const motif = String(body.motif || '');
    if (!MOTIF_ORDER.includes(motif)) return sendJson(res, 400, { error: '无效的形态选项' });
    const lv = currentLevel(m);
    m.quiz[m.index] = {
      motif,
      motifCn: (motifs().find((x) => x.key === motif) || {}).cn || motif,
      correct: motif === lv.motif,
      at: new Date().toISOString(),
    };
    return sendJson(res, 200, { ok: true, recorded: true });
  }

  // ---------------------------------------------------------------- 当前关状态
  if (path === '/api/match/state' && method === 'GET') {
    const m = currentMatch(url.searchParams.get('matchId'));
    const lv = currentLevel(m);
    return sendJson(res, 200, {
      index: m.index,
      total: m.levelData.length,
      dayIndex: m.dayIndex,
      level: blindLevel(lv, { key: `L${m.index + 1}`, index: m.index, total: m.levelData.length }),
      state: matchState(m),
      curve: buildCurve(m),
    });
  }

  // ---------------------------------------------------------------- 玩家确认目标仓位 → 同拍亮牌
  if (path === '/api/match/decide' && method === 'POST') {
    const body = await readBody(req);
    const m = currentMatch(body.matchId);
    const lv = currentLevel(m);
    if (m.dayIndex > RULES.decisionDays - 1) {
      return sendJson(res, 400, { error: '本关决策已结束，请结算' });
    }
    const weight = snapWeight(body.weight);
    const out = decideDay(m, lv, m.dayIndex, weight);
    m.dayIndex += 1;
    const bars = buildBars(lv);
    const nextBar = m.dayIndex <= RULES.decisionDays - 1 ? bars[59 + m.dayIndex] : null;
    return sendJson(res, 200, {
      ok: true,
      result: out,
      nextBar: nextBar ? {
        t: nextBar.idx, o: nextBar.open, h: nextBar.high, l: nextBar.low, c: nextBar.close,
        v: nextBar.volume, ema: nextBar.ema20, label: nextBar.label,
      } : null,
      dayIndex: m.dayIndex,
      state: matchState(m),
    });
  }

  // ---------------------------------------------------------------- 快进（玩家保持仓位，AI 照常决策）
  if (path === '/api/match/advance' && method === 'POST') {
    const body = await readBody(req);
    const m = currentMatch(body.matchId);
    const lv = currentLevel(m);
    const from = m.dayIndex;
    const steps = Math.max(1, Math.min(Number(body.steps) || 1, RULES.decisionDays - m.dayIndex));
    const out = fastForward(m, lv, m.dayIndex, steps);
    m.dayIndex += out.steps.length;
    const bars = buildBars(lv);
    // 揭示区间：被快进跳过的每一根 K 线都要补画到主图上，
    // 但结算棒（最后一根 T+15）在 settle 之前不能露出，避免提前剧透。
    const revealTo = Math.min(59 + m.dayIndex, bars.length - 2);
    const revealedBars = bars.slice(60 + from, revealTo + 1).map((b) => ({
      t: b.idx, o: b.open, h: b.high, l: b.low, c: b.close,
      v: b.volume, ema: b.ema20, label: b.label,
    }));
    const nextBar = m.dayIndex <= RULES.decisionDays - 1 ? bars[59 + m.dayIndex] : null;
    return sendJson(res, 200, {
      ok: true,
      steps: out.steps,
      revealedBars,
      nextBar: nextBar ? {
        t: nextBar.idx, o: nextBar.open, h: nextBar.high, l: nextBar.low, c: nextBar.close,
        v: nextBar.volume, ema: nextBar.ema20, label: nextBar.label,
      } : null,
      dayIndex: m.dayIndex,
      state: matchState(m),
    });
  }

  // ---------------------------------------------------------------- 结算本关
  if (path === '/api/match/settle' && method === 'POST') {
    const body = await readBody(req);
    const m = currentMatch(body.matchId);
    const lv = currentLevel(m);
    const result = settleLevel(m, lv);
    const truth = fullLevel(lv);
    // 逐关即刻落盘：不等整局结束，中途退出也不丢这一关的战绩与母题画像
    store.saveLevelRecord(result, m.id);
    // 错题本：亏损或识别错误自动收录
    const mistake = (result.playerPnl || 0) < 0 || result.quizCorrect === false;
    if (mistake) {
      store.addWrongBook({
        levelId: lv.id,
        code: lv.code,
        name: lv.name,
        date: lv.date,
        motif: lv.motif,
        motifCn: lv.motif_cn,
        outcome: lv.outcome,
        outcomeCn: lv.outcome_cn,
        at: result.at,
        playerPnl: result.playerPnl,
        playerReturn: result.playerReturn,
        aiPnl: result.aiPnl,
        quizCorrect: result.quizCorrect,
        reason: result.quizCorrect === false
          ? '形态识别错误'
          : (result.playerPnl < 0 ? '持仓亏损' : '未跑赢机器'),
      });
    }
    const finished = m.index + 1 >= m.levelData.length;
    if (finished) {
      const summary = summarize(m);
      store.saveMatch(summary, summary.levelDetails);
      m.finished = true;
      return sendJson(res, 200, {
        ok: true,
        finished: true,
        result,
        truth,
        summary,
        reviewText: buildLevelReview(truth, result),
      });
    }
    m.index += 1;
    m.dayIndex = 0;
    m.levelStart = startLevel(m, m.levelData[m.index]);
    return sendJson(res, 200, {
      ok: true,
      finished: false,
      result,
      truth,
      nextLevel: blindLevel(m.levelData[m.index], {
        key: `L${m.index + 1}`, index: m.index, total: m.levelData.length,
      }),
      index: m.index,
      total: m.levelData.length,
      state: matchState(m),
    });
  }

  // ---------------------------------------------------------------- 整局战报
  if (path === '/api/match/summary' && method === 'GET') {
    const m = currentMatch(url.searchParams.get('matchId'));
    const summary = summarize(m);
    store.saveMatch(summary, summary.levelDetails);
    const levelMap = new Map(m.levelData.map((l) => [l.id, l]));
    return sendJson(res, 200, { ...summary, reviewText: buildMatchReview(summary, levelMap) });
  }

  // ---------------------------------------------------------------- 复盘提问文本
  if (path === '/api/review' && method === 'GET') {
    const matchId = url.searchParams.get('matchId');
    const levelIndex = Number(url.searchParams.get('levelIndex'));
    const live = matches.get(matchId);
    if (live) {
      const idx = Number.isFinite(levelIndex) ? levelIndex : live.results.length - 1;
      const r = live.results[idx];
      if (r) {
        const lv = live.levelData[idx];
        return sendJson(res, 200, { text: buildLevelReview(fullLevel(lv), r) });
      }
      const summary = summarize(live);
      const levelMap = new Map(live.levelData.map((l) => [l.id, l]));
      return sendJson(res, 200, { text: buildMatchReview(summary, levelMap) });
    }
    const rec = store.getMatch(matchId);
    if (!rec) return sendJson(res, 404, { error: '找不到该对局记录' });
    const all = allLevels(store);
    const byId = new Map(all.levels.map((l) => [l.id, l]));
    const summary = {
      ...rec,
      levelDetails: store.listRecords().filter((r) => r.matchId === matchId),
    };
    return sendJson(res, 200, { text: buildMatchReview(summary, byId) });
  }

  // ---------------------------------------------------------------- 成长档案
  if (path === '/api/stats' && method === 'GET') {
    const prof = store.profile();
    const matchesList = store.listMatches().slice(0, 20).map((m) => ({
      id: m.id, at: m.at, mode: m.cfg?.mode, levels: m.levels,
      playerPnl: m.playerPnl, aiPnl: m.aiPnl, playerReturn: m.playerReturn,
      beatAi: m.beatAi, rank: m.rank, quizRight: m.quizRight, quizTotal: m.quizTotal,
    }));
    return sendJson(res, 200, {
      profile: prof,
      matches: matchesList,
      wrongBook: store.listWrongBook(),
      rules: RULES,
    });
  }

  if (path === '/api/wrongbook' && method === 'GET') {
    return sendJson(res, 200, { items: store.listWrongBook() });
  }

  if (path === '/api/wrongbook/remove' && method === 'POST') {
    const body = await readBody(req);
    const n = store.removeWrongBook(String(body.levelId || ''));
    return sendJson(res, 200, { removed: n });
  }

  if (path === '/api/wrongbook/clear' && method === 'POST') {
    return sendJson(res, 200, { removed: store.clearWrongBook() });
  }

  // ---------------------------------------------------------------- 动态生成关卡（iFinD）
  if (path === '/api/custom/fetch' && method === 'POST') {
    const body = await readBody(req);
    const { fetchCustomLevels } = await import('./custom/ifind.mjs');
    try {
      const out = await fetchCustomLevels(context, store, body);
      return sendJson(res, 200, out);
    } catch (e) {
      return sendJson(res, 400, { error: e && e.message ? e.message : '拉取失败' });
    }
  }

  return sendJson(res, 404, { error: 'not_found' });
}

// ------------------------------------------------------------------ 静态资源
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

async function serveStatic(res, filePath) {
  try {
    const buf = await readFile(filePath);
    const ext = filePath.slice(filePath.lastIndexOf('.'));
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(buf);
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ 启动
export async function start(ctx) {
  context = ctx;
  store = new Store(ctx.dataDir);
  const clientDir = join(ctx.pluginRoot, 'miniapp', 'client');

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://miniapp.local');
    try {
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url);
        return;
      }
      if (url.pathname === '/' || url.pathname === '/dashboard') {
        const ok = await serveStatic(res, join(clientDir, 'index.html'));
        if (ok) return;
      }
      const candidate = join(clientDir, url.pathname.replace(/^\/+/, ''));
      if (candidate.startsWith(clientDir) && existsSync(candidate)) {
        const ok = await serveStatic(res, candidate);
        if (ok) return;
      }
      // SPA 回退
      const ok = await serveStatic(res, join(clientDir, 'index.html'));
      if (ok) return;
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'not_found' }));
    } catch (e) {
      ctx.logger.error('miniapp.request.failed', { message: String((e && e.message) || e) });
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      }
      res.end(JSON.stringify({ error: String((e && e.message) || e) }));
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(ctx.listen.port, ctx.listen.host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  ctx.logger.info('miniapp.runtime.listening', { route: '/dashboard' });

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    ctx.signal.removeEventListener('abort', onAbort);
    await new Promise((resolve) => server.close(() => resolve()));
  };
  const onAbort = () => {
    void dispose();
  };
  ctx.signal.addEventListener('abort', onAbort, { once: true });
  if (ctx.signal.aborted) await dispose();

  return { dispose };
}
