/**
 * 本地持久化（成长档案：4 大课题战绩 + 四维价格行为基本功雷达 + 错题本）
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MOTIF_ORDER, SKILL_META } from './rules.mjs';

const FILES = {
  matches: 'pa_matches.json',
  records: 'pa_records.json',
  wrongbook: 'pa_wrongbook.json',
  custom: 'custom_levels.json',
};

function atomicWrite(path, text) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, path);
}

function readJson(path, fallback) {
  try {
    if (!existsSync(path)) return fallback;
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return fallback;
  }
}

export class Store {
  constructor(dataDir) {
    this.dir = dataDir;
    if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true });
    this.paths = Object.fromEntries(
      Object.entries(FILES).map(([k, v]) => [k, join(this.dir, v)]),
    );
    this.matches = readJson(this.paths.matches, []);
    this.records = readJson(this.paths.records, []);
    this.wrongBook = readJson(this.paths.wrongbook, []);
    this.custom = readJson(this.paths.custom, []);
    if (!Array.isArray(this.matches)) this.matches = [];
    if (!Array.isArray(this.records)) this.records = [];
    if (!Array.isArray(this.wrongBook)) this.wrongBook = [];
    if (!Array.isArray(this.custom)) this.custom = [];
  }

  #flushMatches() { atomicWrite(this.paths.matches, JSON.stringify(this.matches)); }
  #flushRecords() { atomicWrite(this.paths.records, JSON.stringify(this.records)); }
  #flushWrongBook() { atomicWrite(this.paths.wrongbook, JSON.stringify(this.wrongBook)); }

  saveMatch(summary, levelDetails) {
    const record = {
      id: summary.id,
      at: summary.at,
      cfg: summary.cfg,
      levels: summary.levels,
      playerEquity: summary.playerEquity,
      aiEquity: summary.aiEquity,
      playerPnl: summary.playerPnl,
      aiPnl: summary.aiPnl,
      playerReturn: summary.playerReturn,
      aiReturn: summary.aiReturn,
      beatAi: summary.beatAi,
      rank: summary.rank,
      quizRight: summary.quizRight,
      quizTotal: summary.quizTotal,
      curve: summary.curve,
    };
    const idx = this.matches.findIndex((m) => m.id === summary.id);
    if (idx >= 0) this.matches[idx] = record;
    else this.matches.unshift(record);
    if (this.matches.length > 300) this.matches.length = 300;
    this.#flushMatches();

    for (const d of levelDetails || []) this.saveLevelRecord(d, summary.id);
    return record;
  }

  saveLevelRecord(detail, matchId) {
    const i = this.records.findIndex((r) => r.levelId === detail.levelId && r.matchId === matchId);
    const item = { ...detail, matchId };
    if (i >= 0) this.records[i] = item;
    else this.records.unshift(item);
    if (this.records.length > 4000) this.records.length = 4000;
    this.#flushRecords();
    return item;
  }

  listMatches() { return this.matches; }
  getMatch(id) { return this.matches.find((m) => m.id === id) || null; }
  listRecords() { return this.records.filter((r) => MOTIF_ORDER.includes(r.motif)); }

  profile() {
    const validRecords = this.listRecords();
    const byMotif = {};
    const ensure = (m, motifCn) => {
      if (!byMotif[m]) {
        byMotif[m] = {
          motif: m, motifCn: motifCn || m, played: 0, wins: 0, losses: 0, pnl: 0, aiPnl: 0,
          beatAi: 0, quizTotal: 0, quizRight: 0, sumReturn: 0, sumAiReturn: 0,
        };
      }
      return byMotif[m];
    };
    const totals = {
      played: 0, wins: 0, losses: 0, pnl: 0, aiPnl: 0, beatAi: 0,
      quizTotal: 0, quizRight: 0, matches: this.matches.length,
    };

    const skillBuckets = Object.fromEntries(SKILL_META.map((s) => [s.key, []]));

    for (const r of validRecords) {
      const b = ensure(r.motif, r.motifCn);
      b.played += 1;
      totals.played += 1;
      b.pnl += r.playerPnl || 0;
      b.aiPnl += r.aiPnl || 0;
      b.sumReturn += r.playerReturn || 0;
      b.sumAiReturn += r.aiReturn || 0;
      totals.pnl += r.playerPnl || 0;
      totals.aiPnl += r.aiPnl || 0;
      if ((r.playerPnl || 0) > 0) { b.wins += 1; totals.wins += 1; }
      else { b.losses += 1; totals.losses += 1; }
      if ((r.playerPnl || 0) > (r.aiPnl || 0)) { b.beatAi += 1; totals.beatAi += 1; }
      if (r.quiz && r.quiz.motif) {
        b.quizTotal += 1;
        totals.quizTotal += 1;
        if (r.quizCorrect) { b.quizRight += 1; totals.quizRight += 1; }
      }
      const sc = r.skillEval && r.skillEval.scores;
      if (sc) {
        for (const [k, v] of Object.entries(sc)) {
          if (skillBuckets[k] && Number.isFinite(v)) skillBuckets[k].push(Number(v));
        }
      }
    }

    const finalize = (b) => ({
      ...b,
      pnl: Math.round(b.pnl * 100) / 100,
      aiPnl: Math.round(b.aiPnl * 100) / 100,
      winRate: b.played ? Math.round((b.wins / b.played) * 1000) / 1000 : null,
      beatAiRate: b.played ? Math.round((b.beatAi / b.played) * 1000) / 1000 : null,
      avgReturn: b.played ? Math.round((b.sumReturn / b.played) * 10000) / 10000 : null,
      avgAiReturn: b.played ? Math.round((b.sumAiReturn / b.played) * 10000) / 10000 : null,
      recognitionAccuracy: b.quizTotal ? Math.round((b.quizRight / b.quizTotal) * 1000) / 1000 : null,
    });

    const out = {};
    for (const [k, v] of Object.entries(byMotif)) out[k] = finalize(v);
    const totalsOut = finalize({
      motif: 'total', played: totals.played, wins: totals.wins, losses: totals.losses,
      pnl: totals.pnl, aiPnl: totals.aiPnl, beatAi: totals.beatAi,
      quizTotal: totals.quizTotal, quizRight: totals.quizRight,
      sumReturn: 0, sumAiReturn: 0,
    });
    totalsOut.matches = totals.matches;

    const skills = SKILL_META.map((s) => {
      const arr = skillBuckets[s.key] || [];
      const avg = arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : null;
      return { ...s, samples: arr.length, score: avg };
    });

    const activeSkills = skills.filter((s) => s.score !== null);
    activeSkills.sort((a, b) => (a.score ?? 100) - (b.score ?? 100));
    const weakestSkill = activeSkills.length ? activeSkills[0] : null;

    const list = Object.values(out).filter((x) => x.played >= 1);
    let weakest = null;
    for (const x of list) {
      const score = (x.recognitionAccuracy ?? 0.7) * 0.4 + (x.avgReturn ?? 0) * 2.5;
      if (!weakest || score < weakest.score) weakest = { ...x, score };
    }

    return {
      byMotif: out,
      totals: totalsOut,
      skills,
      weakestSkill,
      weakest: weakest ? { motif: weakest.motif, motifCn: weakest.motifCn } : null,
    };
  }

  addWrongBook(entry) {
    const i = this.wrongBook.findIndex((w) => w.levelId === entry.levelId);
    if (i >= 0) this.wrongBook[i] = { ...this.wrongBook[i], ...entry };
    else this.wrongBook.unshift(entry);
    if (this.wrongBook.length > 500) this.wrongBook.length = 500;
    this.#flushWrongBook();
    return this.wrongBook.length;
  }

  removeWrongBook(levelId) {
    const before = this.wrongBook.length;
    this.wrongBook = this.wrongBook.filter((w) => w.levelId !== levelId);
    this.#flushWrongBook();
    return before - this.wrongBook.length;
  }

  listWrongBook() { return this.wrongBook.filter((w) => MOTIF_ORDER.includes(w.motif)); }

  clearWrongBook() {
    const n = this.wrongBook.length;
    this.wrongBook = [];
    this.#flushWrongBook();
    return n;
  }

  readCustomLevels() { return this.custom.filter((c) => MOTIF_ORDER.includes(c.motif)); }

  writeCustomLevels(levels) {
    this.custom = levels;
    atomicWrite(this.paths.custom, JSON.stringify(levels));
  }
}
