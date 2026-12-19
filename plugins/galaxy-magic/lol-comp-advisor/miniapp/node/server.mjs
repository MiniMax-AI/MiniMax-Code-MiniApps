// @ts-check
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import https from 'node:https';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * Champion dataset shape, derived from the verified GamGem 26.23 snapshot.
 * @typedef {object} Champion
 * @property {string} id
 * @property {string} name
 * @property {string} lanes
 * @property {string} classes
 * @property {string} damage
 * @property {string} utility
 * @property {string} tier
 * @property {number} winRate
 * @property {number} pickRate
 * @property {number} banRate
 * @property {number} games
 * @property {string} confidence
 * @property {string} blindSafety
 * @property {number} difficulty
 * @property {Array<{lane:string,winRate:number,pickRate:number,games:number,margin:number}>} laneStats
 * @property {Array<{slug:string,name:string,winRate:number,games:number}>} counters
 * @property {string[]} build
 */

let dataset = null;
let index = null;

/**
 * Load the bundled champion dataset and precompute the lookup tables the
 * recommendation engine needs. Loaded lazily on the first request.
 */
async function ensureDataset() {
  if (dataset) return dataset;
  const raw = await readFile(join(HERE, 'data', 'champions.json'), 'utf8');
  const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
  const champions = parsed.champions;

  // a snapshot written by the on-demand refresh wins over the bundled data
  let snapshot = null;
  try {
    const snapshotRaw = await readFile(snapshotFile, 'utf8');
    snapshot = JSON.parse(snapshotRaw.replace(/^\uFEFF/, ''));
    mergeSnapshot(champions, snapshot);
  } catch {
    // no snapshot yet: the bundled dataset is used as is
  }


  // counters lists who BEATS this champion; invert it so each champion knows
  // the full set of opponents it out-performs.
  /** @type {Map<string, Array<{slug:string,name:string,winRate:number,games:number}>>} */
  const beats = new Map();
  for (const champion of champions) {
    for (const counter of champion.counters) {
      // counter beats champion -> champion counters counter
      const list = beats.get(counter.slug) ?? [];
      list.push({
        slug: champion.id,
        name: champion.name,
        winRate: champion.winRate,
        games: counter.games,
      });
      beats.set(counter.slug, list);
    }
  }

  /** @type {Map<string, Champion>} */
  const byId = new Map();
  for (const champion of champions) byId.set(champion.id, champion);

  /** @type {Map<string, number>} */
  const tierScore = new Map([
    ['S+', 100],
    ['S', 80],
    ['A', 60],
    ['B', 40],
    ['C', 20],
  ]);

  /** @type {Map<number, Champion>} */
  const byRiotId = new Map();
  for (const champion of champions) {
    if (typeof champion.key === 'number') byRiotId.set(champion.key, champion);
  }

  // Multi-source lookup tables.
  //  - beats          GamGem "who beats me" (the enemy's overall win rate)
  //  - matchupBeats   OP.GG real match-up win rates for the picks I out-perform
  //  - matchupLoses   OP.GG real match-up win rates for the picks that out-perform me
  /** @type {Map<string, Array<{slug:string,name:string,myWinRate:number,games:number}>>} */
  const matchupBeats = new Map();
  /** @type {Map<string, Array<{slug:string,name:string,theirWinRate:number,games:number}>>} */
  const matchupLoses = new Map();
  for (const champion of champions) {
    for (const edge of champion.countersOut ?? []) {
      const list = matchupBeats.get(champion.id) ?? [];
      list.push({ slug: edge.slug, name: edge.name, myWinRate: edge.myWinRate, games: edge.games });
      matchupBeats.set(champion.id, list);
    }
    for (const edge of champion.countersIn ?? []) {
      const list = matchupLoses.get(champion.id) ?? [];
      list.push({ slug: edge.slug, name: edge.name, theirWinRate: edge.theirWinRate, games: edge.games });
      matchupLoses.set(champion.id, list);
    }
  }

  /** @type {Map<number, object>} */
  const cnBoard = new Map();
  for (const champion of champions) {
    if (champion.cnBoard) cnBoard.set(champion.key, champion.cnBoard);
  }

  index = { byId, beats, tierScore, byRiotId, matchupBeats, matchupLoses, cnBoard };
  dataset = { meta: parsed.meta, champions };
  return dataset;
}

/**
 * Score a candidate champion against the current draft.
 * @param {Champion} champion
 * @param {object} input
 * @param {string[]} input.enemy
 * @param {string[]} input.ally
 * @param {string[]} input.banned
 * @param {string} input.role
 */
/**
 * Best CN tier of a champion for the requested lane.
 * @param {object} cn
 * @param {string} role
 * @returns {number|null}
 */
function pickCnTier(cn, role) {
  if (!cn || !cn.lanes) return null;
  if (role && cn.lanes[role] && typeof cn.lanes[role].tierNum === "number") return cn.lanes[role].tierNum;
  const values = Object.values(cn.lanes).map((l) => l.tierNum).filter((v) => typeof v === "number");
  return values.length ? Math.min.apply(null, values) : null;
}

/**
 * Look for the CN duo data: which of my allies is a measured partner of this
 * champion, and how well the pair actually performs on the CN server.
 * @param {Champion} champion
 * @param {string[]} ally
 * @param {string} role
 * @returns {{allyName:string, winRate:number, games:number}|null}
 */
function findPartnerHit(champion, ally, role) {
  if (!champion.cnBoard || !champion.cnBoard.partners) return null;
  const lists = [];
  if (role && champion.cnBoard.partners[role]) lists.push(champion.cnBoard.partners[role]);
  for (const key of Object.keys(champion.cnBoard.partners)) {
    if (key !== role) lists.push(champion.cnBoard.partners[key]);
  }
  for (const allyId of ally) {
    const allyChampion = index.byId.get(allyId);
    if (!allyChampion) continue;
    for (const list of lists) {
      const hit = list.find((p) => p.id === champion.key);
      if (hit) {
        return { allyName: allyChampion.cn || allyChampion.name, winRate: hit.winRate, games: hit.games };
      }
    }
  }
  return null;
}

function scoreChampion(champion, input) {
  const { enemy, ally, role } = input;
  const reasons = [];
  let score = 0;

  // Version strength blended across the sources that actually cover this
  // champion: the 101 CN board wins when it is reachable, OP.GG 16.24 is the
  // next signal and GamGem Master+ closes the gap.
  // Version strength blended across the sources that actually cover this
  // champion: the CN board wins, OP.GG 16.24 is the next signal and GamGem
  // Master+ closes the gap.
  const tier = index.tierScore.get(champion.tier) ?? 20;
  const ogTier = champion.og ? (role && champion.og.tier[role] ? champion.og.tier[role] : champion.og.bestTier) : null;
  const ogScore = ogTier ? (6 - ogTier) * 20 : null;
  const cnBaked = champion.cnBoard || null;
  const cnLiveEntry = cnLive.get(champion.key) || null;
  let cnTier = null;
  if (cnLiveEntry) {
    const byLane = cnLiveEntry.tierByLane || {};
    if (role && typeof byLane[role] === "number") cnTier = byLane[role];
    else {
      const values = Object.values(byLane);
      cnTier = values.length ? Math.min.apply(null, values) : null;
    }
  } else {
    cnTier = pickCnTier(cnBaked, role);
  }
  const cnScore = cnTier === null ? null : (4 - cnTier) * 20 + 20;
  let metaScore = tier;
  const metaBits = [];
  if (cnScore !== null) {
    metaScore = cnScore * 0.45 + (ogScore !== null ? ogScore : tier) * 0.3 + tier * 0.25;
    metaBits.push("国服 T" + cnTier);
  } else if (ogScore !== null) {
    metaScore = ogScore * 0.55 + tier * 0.45;
  }
  if (ogTier) metaBits.push("OP.GG T" + ogTier);
  metaBits.push("GamGem " + champion.tier);
  score += metaScore * 0.28;
  reasons.push({ kind: 'meta', text: '版本强度 ' + metaBits.join(' / ') + '（胜率 ' + champion.winRate + '%）', weight: metaScore * 0.28 });
  // lane-specific strength is more relevant than the global number
  const laneStat = (champion.laneStats || []).find((s) => s.lane === role);
  const ogLaneWin = champion.og ? champion.og.winRate[role] : undefined;
  const cnLane = cnBaked && cnBaked.lanes ? cnBaked.lanes[role] : null;
  const cnLaneLive = cnLiveEntry && cnLiveEntry.lanes ? cnLiveEntry.lanes[role] : null;
  const cnLaneWin = cnLaneLive ? cnLaneLive.winRate : (cnLane ? cnLane.winRate : undefined);
  const laneWin =
    cnLaneWin !== undefined
      ? cnLaneWin
      : ogLaneWin !== undefined
        ? ogLaneWin
        : laneStat
          ? laneStat.winRate
          : undefined;
  if (role && laneWin !== undefined) {
    const laneBonus = (laneWin - 50) * 1.2;
    score += laneBonus;
    const laneSource =
      cnLaneWin !== undefined ? "国服 101" : ogLaneWin !== undefined ? "OP.GG 16.24" : "GamGem";
    reasons.push({
      kind: 'lane',
      text: role + " 位胜率 " + laneWin + "%（" + laneSource + "）",
      weight: laneBonus,
    });
  }
  // the CN server tells which lane a champion is actually played on
  const cnLanes = champion.cnOfficial ? champion.cnOfficial.lanes : [];
  if (role && cnLanes.length) {
    const heat = (champion.cnOfficial.laneHeat && champion.cnOfficial.laneHeat[role]) || 0;
    if (cnLanes.indexOf(role) >= 0) {
      const heatBonus = Math.min(6, heat / 250);
      if (heatBonus > 0.5) {
        score += heatBonus;
        reasons.push({ kind: 'cn', text: '国服' + role + '位热度 ' + heat, weight: heatBonus });
      }
    } else {
      score -= 4;
      reasons.push({ kind: 'cn', text: '国服主流分路为 ' + cnLanes.join('/'), weight: -4 });
    }
  }
  // counter value: how well this champion performs against the enemy picks
  const outgoing = index.beats.get(champion.id) ?? [];
  const ogOutgoing = index.matchupBeats.get(champion.id) ?? [];
  const ogIncoming = index.matchupLoses.get(champion.id) ?? [];
  const cnMatches = cnBaked && cnBaked.matchups
    ? cnBaked.matchups[role] || Object.values(cnBaked.matchups)[0]
    : null;
  let counterScore = 0;
  const counterHits = [];
  for (const enemyId of enemy) {
    const enemyChampion = index.byId.get(enemyId);
    if (!enemyChampion) continue;
    const label = enemyChampion.cn || enemyChampion.name;
    // the CN board measures the real match-up, so it leads when present
    const cnBeat = cnMatches ? cnMatches.beats.find((e) => e.id === enemyChampion.key) : null;
    if (cnBeat) {
      const delta = (cnBeat.winRate - 50) * 1.5;
      counterScore += delta;
      counterHits.push({
        enemy: label,
        myWinRate: cnBeat.winRate,
        delta: Number(delta.toFixed(1)),
        source: "国服对位",
      });
      continue;
    }
    const cnLose = cnMatches ? cnMatches.losesTo.find((e) => e.id === enemyChampion.key) : null;
    if (cnLose) {
      const delta = -(cnLose.winRate - 50) * 1.3;
      counterScore += delta;
      counterHits.push({
        enemy: label,
        theirWinRate: cnLose.winRate,
        delta: Number(delta.toFixed(1)),
        source: "国服对位",
      });
      continue;
    }
    const precise = ogOutgoing.find((e) => e.slug === enemyId);
    if (precise) {
      const delta = (precise.myWinRate - 50) * 1.4;
      counterScore += delta;
      counterHits.push({
        enemy: label,
        myWinRate: precise.myWinRate,
        delta: Number(delta.toFixed(1)),
        source: "OP.GG 对位",
      });
      continue;
    }
    const beatenBy = ogIncoming.find((e) => e.slug === enemyId);
    if (beatenBy) {
      const delta = -(beatenBy.theirWinRate - 50) * 1.2;
      counterScore += delta;
      counterHits.push({
        enemy: label,
        theirWinRate: beatenBy.theirWinRate,
        delta: Number(delta.toFixed(1)),
        source: "OP.GG 对位",
      });
      continue;
    }
    const edge = outgoing.find((e) => e.slug === enemyId);
    if (!edge) continue;
    // edge.winRate is the enemy champion overall win rate; the gap to 50
    // plus the matchup margin tells how safe this pick is versus them.
    const matchupDelta = (50 - edge.winRate) * 1.4;
    counterScore += matchupDelta;
    counterHits.push({
      enemy: label,
      enemyWinRate: edge.winRate,
      delta: Number(matchupDelta.toFixed(1)),
      source: "GamGem 克制",
    });
  }
  score += counterScore;
  if (counterHits.length) {
    reasons.push({
      kind: 'counter',
      text: `克制敌方 ${counterHits.map((c) => c.enemy).join('、')}`,
      weight: counterScore,
      details: counterHits,
    });
  }

  // synergy: complement the tags the allied lineup already has
  const allyUtilities = new Set();
  const allyClasses = new Set();
  for (const allyId of ally) {
    const allyChampion = index.byId.get(allyId);
    if (!allyChampion) continue;
    for (const tag of allyChampion.utility.split(',').filter(Boolean)) allyUtilities.add(tag);
    for (const tag of allyChampion.classes.split(',').filter(Boolean)) allyClasses.add(tag);
  }

  const ownUtilities = champion.utility.split(',').filter(Boolean);
  const ownClasses = champion.classes.split(',').filter(Boolean);

  const synergyScore = computeSynergy(ownUtilities, ownClasses, allyUtilities, allyClasses);
  score += synergyScore.score;
  if (synergyScore.texts.length) {
    reasons.push({
      kind: 'synergy',
      text: synergyScore.texts.join('、'),
      weight: synergyScore.score,
    });
  }
  // CN duo data: the measured partner synergy on the CN server
  const partnerHit = findPartnerHit(champion, ally, role);
  if (partnerHit) {
    const partnerBonus = Math.min(14, (partnerHit.winRate - 50) * 1.6);
    score += partnerBonus;
    reasons.push({
      kind: 'partner',
      text:
        "国服最佳搭档 " +
        partnerHit.allyName +
        "（组合胜率 " +
        partnerHit.winRate +
        "%，" +
        partnerHit.games +
        " 场）",
      weight: partnerBonus,
    });
  }


  // team composition gaps
  const comp = computeComposition(ally, enemy, champion);
  score += comp.score;
  if (comp.texts.length) {
    reasons.push({ kind: 'composition', text: comp.texts.join('、'), weight: comp.score });
  }

  // prefer champions that are actually available
  const ogBans = champion.og ? Object.values(champion.og.banRate) : [];
  const ogBan = ogBans.length ? Math.max.apply(null, ogBans) : null;
  const banRate = ogBan !== null ? ogBan : champion.banRate;
  if (banRate > 12) {
    score -= (banRate - 12) * 0.5;
    reasons.push({ kind: 'risk', text: '禁用率较高（' + banRate + '%），可能拿不到', weight: -((banRate - 12) * 0.5) });
  }
  return {
    id: champion.id,
    name: champion.name,
    cn: champion.cn,
    cnTitle: champion.cnTitle,
    tier: champion.tier,
    winRate: champion.winRate,
    pickRate: champion.pickRate,
    banRate: champion.banRate,
    lanes: champion.lanes.split(',').filter(Boolean),
    damage: champion.damage,
    utility: ownUtilities,
    classes: ownClasses,
    difficulty: champion.difficulty,
    blindSafety: champion.blindSafety,
    build: champion.build,
    ogTier: ogTier,
    cnTier: cnTier,
    cnWinRate: cnLaneLive ? cnLaneLive.winRate : cnLane ? cnLane.winRate : null,
    cnPickRate: cnLaneLive ? cnLaneLive.pickRate : cnLane ? cnLane.pickRate : null,
    cnBanRate: cnLaneLive ? cnLaneLive.banRate : cnLane ? cnLane.banRate : null,
    cnRank: cnLaneLive ? cnLaneLive.rank : cnLane ? cnLane.rank : null,
    cnVersion: cnBaked ? cnBaked.version : null,
    rotation: champion.og ? champion.og.rotation : false,
    cnLanes: champion.cnOfficial ? champion.cnOfficial.lanes : [],
    officialDifficulty: champion.cnOfficial ? champion.cnOfficial.difficulty : null,
    officialRoles: champion.cnOfficial ? champion.cnOfficial.roles : [],
    ogTrend: role && champion.og ? (champion.og.trend[role] ?? null) : null,
    ogWinRate: role && champion.og ? (champion.og.winRate[role] ?? null) : null,
    ogBanRate: role && champion.og ? (champion.og.banRate[role] ?? null) : null,

    score: Number(score.toFixed(1)),
    reasons,
  };
}

const SYNERGY_PAIRS = [
  [['Peel'], ['Duelist', 'Burst'], 12, '保护型辅助保护核心输出'],
  [['Engage', 'Pick'], ['Frontline'], 10, '开团后需要前排跟进'],
  [['Frontline', 'Peel'], ['Vision'], 7, '前排与视野协同'],
  [['Waveclear', 'Scales'], ['Peel', 'Vision'], 8, '后期核心需要保护与视野'],
  [['Burst'], ['Duelist'], 9, '爆发与持续输出互补'],
];

/**
 * @param {string[]} ownUtilities
 * @param {string[]} ownClasses
 * @param {Set<string>} allyUtilities
 * @param {Set<string>} allyClasses
 */
function computeSynergy(ownUtilities, ownClasses, allyUtilities, allyClasses) {
  let score = 0;
  const texts = [];
  for (const [need, provide, weight, label] of SYNERGY_PAIRS) {
    const hasNeed = need.some((tag) => allyUtilities.has(tag));
    const hasProvide = provide.some((tag) => ownUtilities.includes(tag));
    if (hasNeed && hasProvide) {
      score += weight;
      texts.push(label);
    }
  }
  // two damage types on the team is more resilient
  if (allyClasses.size && ownClasses.length) {
    const allyHasTank = allyClasses.has('Tank');
    const ownIsTank = ownClasses.includes('Tank');
    if (allyHasTank && ownIsTank) {
      score += 6;
      texts.push('双前排阵容');
    }
  }
  return { score, texts };
}

/**
 * @param {string[]} ally
 * @param {string[]} enemy
 * @param {Champion} champion
 */
function computeComposition(ally, enemy, champion) {
  let score = 0;
  const texts = [];
  const allyDamage = ally.map((id) => index.byId.get(id)?.damage).filter(Boolean);
  const enemyDamage = enemy.map((id) => index.byId.get(id)?.damage).filter(Boolean);

  const allyUtilities = new Set();
  for (const id of ally) {
    const c = index.byId.get(id);
    if (c) for (const tag of c.utility.split(',').filter(Boolean)) allyUtilities.add(tag);
  }

  const needEngage = !allyUtilities.has('Engage') && !allyUtilities.has('Pick');
  if (needEngage && champion.utility.includes('Engage')) {
    score += 16;
    texts.push('我方缺少开团');
  } else if (needEngage && champion.utility.includes('Pick')) {
    score += 10;
    texts.push('我方缺少稳定开团');
  }

  const needPeel = !allyUtilities.has('Peel') && !allyUtilities.has('Protect');
  if (needPeel && (champion.utility.includes('Peel') || champion.utility.includes('Protect'))) {
    score += 14;
    texts.push('我方缺少保护');
  }

  const needDamage = !allyUtilities.has('Burst') && !allyUtilities.has('Duelist');
  if (needDamage && (champion.utility.includes('Burst') || champion.utility.includes('Duelist'))) {
    score += 12;
    texts.push('我方缺少输出');
  }

  // damage-type balance: a tanky front line answers an all-AD enemy
  const enemyAd = enemyDamage.filter((d) => d === 'AD').length;
  const enemyAp = enemyDamage.filter((d) => d === 'AP').length;
  const isTank = champion.classes.includes('Tank') || champion.utility.includes('Frontline');
  if (enemyAd >= 3 && isTank) {
    score += 12;
    texts.push('敌方物理偏多，需要坦克');
  }
  if (enemyAp >= 3 && isTank) {
    score += 12;
    texts.push('敌方法术偏多，需要前排吸收');
  }

  // an all-AD ally lineup wants a mage
  const allyAd = allyDamage.filter((d) => d === 'AD').length;
  if (ally.length >= 2 && allyAd === allyDamage.length && champion.damage === 'AP') {
    score += 10;
    texts.push('我方全物理，补充法术伤害');
  }
  if (ally.length >= 2 && allyDamage.length && allyDamage.every((d) => d === 'AP') && champion.damage === 'AD') {
    score += 10;
    texts.push('我方全法术，补充物理伤害');
  }

  return { score, texts };
}

/**
 * Recommend picks and bans for the current draft state.
 * @param {object} body
 */
function recommend(body) {
  const enemy = Array.isArray(body.enemy) ? body.enemy : [];
  const ally = Array.isArray(body.ally) ? body.ally : [];
  const banned = Array.isArray(body.banned) ? body.banned : [];
  const role = typeof body.role === 'string' ? body.role : '';
  const limit = Math.min(Math.max(Number(body.limit) || 8, 1), 20);

  const picked = new Set([...enemy, ...ally]);
  const unavailable = new Set([...picked, ...banned]);

  const candidates = dataset.champions
    .filter((c) => !unavailable.has(c.id))
    .filter((c) => (role ? c.lanes.includes(role) : true))
    .map((c) => scoreChampion(c, { enemy, ally, banned, role }))
    .sort((a, b) => b.score - a.score);

  // bans: strong champions the enemy might want, weighted by how much they
  // threaten the allied lineup
  const banCandidates = dataset.champions
    .filter((c) => !picked.has(c.id) && !banned.includes(c.id))
    .map((c) => {
      const tier = index.tierScore.get(c.tier) ?? 20;
      const ogTier = c.og ? c.og.bestTier : null;
      const ogScore = ogTier ? (6 - ogTier) * 20 : tier;
      const ogBans = c.og ? Object.values(c.og.banRate) : [];
      const banRate = ogBans.length ? Math.max.apply(null, ogBans) : c.banRate;
      let score = ogScore * 0.5 + banRate * 1.4;
      const texts = [];
      if (banRate >= 12) {
        score += 18;
        texts.push('禁用率 ' + banRate + '%，对方大概率会禁用');
      }
      if (ogTier && ogTier <= 2) {
        score += 20;
        texts.push('版本强势英雄（OP.GG T' + ogTier + '，胜率 ' + c.og.bestWinRate + '%）');
      } else if (c.tier === 'S+' || c.tier === 'S') {
        score += 20;
        texts.push('版本强势英雄（' + c.tier + '，胜率 ' + c.winRate + '%）');
      }
      // an enemy counter-pick against the allied lineup is worth banning
      for (const allyId of ally) {
        const allyChampion = index.byId.get(allyId);
        const allyName = allyChampion ? (allyChampion.cn || allyChampion.name) : '';
        const gmEdges = index.beats.get(allyId) ?? [];
        const ogLosses = index.matchupLoses.get(allyId) ?? [];
        if (ogLosses.some((e) => e.slug === c.id)) {
          score += 12;
          texts.push('对位克制我方 ' + allyName);
          break;
        }
        if (gmEdges.some((e) => e.slug === c.id)) {
          score += 10;
          texts.push('克制我方 ' + allyName);
          break;
        }
      }
      return {
        id: c.id,
        name: c.name,
        cn: c.cn,
        cnTitle: c.cnTitle,
        tier: c.tier,
        winRate: c.winRate,
        banRate: c.banRate,
        pickRate: c.pickRate,
        lanes: c.lanes.split(',').filter(Boolean),
        damage: c.damage,
        classes: c.classes.split(',').filter(Boolean),
        cnTier: c.cnBoard ? pickCnTier(c.cnBoard, '') : null,
        cnBanRate: c.cnBoard && Object.keys(c.cnBoard.lanes).length ? Math.max.apply(null, Object.values(c.cnBoard.lanes).map((l) => l.banRate || 0)) : null,
        score: Number(score.toFixed(1)),
        texts,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  // warn about composition problems in the current draft
  const warnings = [];
  const allyUtilities = new Set();
  const allyDamage = [];
  for (const id of ally) {
    const c = index.byId.get(id);
    if (!c) continue;
    for (const tag of c.utility.split(',').filter(Boolean)) allyUtilities.add(tag);
    allyDamage.push(c.damage);
  }
  if (ally.length >= 2) {
    if (!allyUtilities.has('Engage') && !allyUtilities.has('Pick')) {
      warnings.push({ level: 'warn', text: '我方缺少开团英雄，后期难以先手' });
    }
    if (!allyUtilities.has('Peel') && !allyUtilities.has('Protect')) {
      warnings.push({ level: 'warn', text: '我方缺少保护，对面刺客或开团进场时后排容易直接被打崩' });
    }
    if (allyDamage.length && allyDamage.every((d) => d === 'AD')) {
      warnings.push({ level: 'info', text: '我方全物理伤害，需要补法术输出或坦克应对法术阵容' });
    }
    if (allyDamage.length && allyDamage.every((d) => d === 'AP')) {
      warnings.push({ level: 'info', text: '我方全法术伤害，需要补物理输出，避免被护甲阵容克制' });
    }
  }
  const enemyAd = enemy.map((id) => index.byId.get(id)?.damage).filter((d) => d === 'AD').length;
  const enemyAp = enemy.map((id) => index.byId.get(id)?.damage).filter((d) => d === 'AP').length;
  if (enemy.length >= 2) {
    if (enemyAd >= 3) warnings.push({ level: 'warn', text: '敌方物理伤害集中，注意出装和站位' });
    if (enemyAp >= 3) warnings.push({ level: 'warn', text: '敌方法术伤害集中，需要魔抗和前排' });
  }

  return {
    meta: dataset.meta,
    cn101: cn101Status,
    picks: candidates.slice(0, limit),
    bans: banCandidates,
    warnings,
    counts: { ally: ally.length, enemy: enemy.length, banned: banned.length },
  };
}

/**
 * ---------------------------------------------------------------------------
 * 101 data station (CN server board).
 *
 * 101.qq.com renders its rankings from the Tencent gateway
 *   https://mlol.qt.qq.com/go/battle_info/odp_proxy/lol_101strategy
 * which answers with the CN tier (T0-T4), win / pick / ban rate, the CN rank
 * and the champions that counter each pick. Where the Tencent WAF blocks the
 * gateway the board keeps working on the bundled OP.GG / official snapshots.
 * ---------------------------------------------------------------------------
 */

const CN101_VERSIONS = 'https://mlol.qt.qq.com/go/database/versionlist?zone=lol&from=h5';
const CN101_BOARD =
  'https://mlol.qt.qq.com/go/battle_info/odp_proxy/lol_101strategy?itier=255&lane=ALL&sort_metric=1&sort_order=2&version_id=';
const CN101_FALLBACK_VERSIONS = ["16.24", "16.23", "16.22"];
let cn101KnownVersions = CN101_FALLBACK_VERSIONS.slice();
const CN101_LANE = { TOP: 'Top', JUNGLE: 'Jungle', MIDDLE: 'Mid', BOTTOM: 'Bot', SUPPORT: 'Support' };
const CN101_LANE_API = { Top: 'TOP', Jungle: 'JUNGLE', Mid: 'MIDDLE', Bot: 'BOTTOM', Support: 'SUPPORT' };

/** @type {Map<number, {tierByLane:Object, lanes:Object}>} */
let cnLive = new Map();
let cn101Status = { state: 'pending', checkedAt: 0, message: '尚未探测国服榜接口', url: CN101_BOARD };
let cn101Timer = null;

/**
 * Fetch JSON from the Tencent gateway.
 * @param {string} url
 * @param {AbortSignal} signal
 */
async function fetchCnJson(url, signal) {
  const response = await fetch(url, {
    signal,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Referer: 'https://101.qq.com/',
      Accept: 'application/json, text/plain, */*',
    },
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

/**
 * Turn the compact 101 board format into per-champion lane records.
 * @param {any} result
 * @returns {{board:Map<number,object>, statDate:string}|null}
 */
function parseCnBoard(result) {
  const parsed = typeof result === "string" ? JSON.parse(result) : result;
  if (!parsed || !parsed.datadetails) return null;
  const board = new Map();
  for (const entry of parsed.datadetails.split("#").filter(Boolean)) {
    const a = entry.split("_");
    const id = parseInt(a[1], 10);
    if (!id) continue;
    const lane = CN101_LANE[a[3]] || a[3];
    const tierNum = Number(String(a[2]).replace("T", "")) || 0;
    let e = board.get(id);
    if (!e) {
      e = { tierByLane: {}, lanes: {} };
      board.set(id, e);
    }
    e.tierByLane[lane] = tierNum;
    e.lanes[lane] = {
      winRate: parseFloat(a[4]) || 0,
      pickRate: parseFloat(a[5]) || 0,
      banRate: parseFloat(a[6]) || 0,
      rank: parseInt(a[0], 10) || 0,
      rankChange: parseInt(a[8], 10) || 0,
      isHot: a[10] === "1",
    };
  }
  return { board, statDate: parsed.dtstatdate || "" };
}

/**
 * Pull the CN board once and keep the newest patch that actually has data.
 * The 101 site falls back to the previous patch the same way. The gateway is
 * rate limited now and then, so every step is allowed to fail on its own.
 */
async function refreshCn101() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    let found = null;
    let used = '';
    let lastError = null;
    const tryBoard = async (name) => {
      try {
        const payload = await fetchCnJson(CN101_BOARD + encodeURIComponent(name), controller.signal);
        const result = payload && payload.data ? payload.data.result : null;
        if (!result) return null;
        return parseCnBoard(result);
      } catch (error) {
        lastError = error;
        return null;
      }
    };
    // known patches first: the patch index is blocked more often than the board
    for (const name of cn101KnownVersions) {
      const parsed = await tryBoard(name);
      if (parsed && parsed.board.size) {
        found = parsed;
        used = name;
        break;
      }
    }
    if (!found) {
      try {
        const versions = await fetchCnJson(CN101_VERSIONS, controller.signal);
        const list = Array.isArray(versions && versions.data) ? versions.data : [];
        const fresh = list.map((v) => v && v.name).filter(Boolean);
        if (fresh.length) cn101KnownVersions = fresh.slice(0, 4);
        for (const name of cn101KnownVersions) {
          const parsed = await tryBoard(name);
          if (parsed && parsed.board.size) {
            found = parsed;
            used = name;
            break;
          }
        }
      } catch (error) {
        lastError = error;
      }
    }
    if (!found) throw lastError || new Error('榜单暂无数据');
    cnLive = found.board;
    cn101Status = {
      state: 'ok',
      checkedAt: Date.now(),
      message: "已接入国服实时榜 " + used + "（" + found.board.size + " 名英雄）",
      version: used,
      statDate: found.statDate,
      url: CN101_BOARD,
    };
  } catch (error) {
    cn101Status = {
      state: 'blocked',
      checkedAt: Date.now(),
      message:
        "国服榜接口暂不可达（" +
        String((error && error.message) || error) +
        "），已回退到内置国服快照",
      url: CN101_BOARD,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * ---------------------------------------------------------------------------
 * On demand data refresh.
 *
 * The board can pull the newest numbers straight from the data stations:
 *  - 101 data station (CN server): tier, per-lane win / pick / ban rate, the CN
 *    rank and, on request, the measured match-ups and duo partners;
 *  - OP.GG tier list (16.24, Emerald+): tier and win / pick / ban rate per lane.
 * The result is written to data/snapshot.json, merged into the live dataset
 * and kept for the next boot.
 * ---------------------------------------------------------------------------
 */

/**
 * Runtime state file for the refreshed dataset.
 *
 * It is kept in the Host's private data directory (context.dataDir), not
 * inside the installed package payload, so refreshing never writes into
 * the package files. The packaged path is only a fallback for a runtime
 * that hands over no data directory.
 * @type {string}
 */
let snapshotFile = join(HERE, 'data', 'snapshot.json');
const OPGG_URL = 'https://op.gg/zh-cn/lol/champions';
const UA_BROWSER =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const OG_LANE = { TOP: 'Top', JUNGLE: 'Jungle', MID: 'Mid', ADC: 'Bot', SUPPORT: 'Support' };

let refreshState = {
  state: 'idle',
  phase: '',
  done: 0,
  total: 0,
  message: '数据快照：内置版本',
  startedAt: 0,
  finishedAt: 0,
  result: null,
};
let refreshPromise = null;

/**
 * Merge a stored snapshot into the bundled dataset.
 * @param {any[]} champions
 * @param {any} snapshot
 */
function mergeSnapshot(champions, snapshot) {
  if (!snapshot) return;
  const byId = new Map(champions.map((c) => [c.key, c]));
  const cn = snapshot.cn;
  if (cn && cn.champions) {
    for (const [id, record] of Object.entries(cn.champions)) {
      const champion = byId.get(Number(id));
      if (!champion) continue;
      const previous = champion.cnBoard || {};
      champion.cnBoard = {
        version: cn.version || previous.version,
        statDate: cn.statDate || previous.statDate,
        lanes: record.lanes || previous.lanes || {},
        matchups: record.matchups || previous.matchups || {},
        partners: record.partners || previous.partners || {},
      };
    }
  }
  const og = snapshot.og;
  if (og && og.champions) {
    for (const [key, record] of Object.entries(og.champions)) {
      const champion = champions.find((c) => c.id === key);
      if (!champion) continue;
      const previous = champion.og || {};
      champion.og = Object.assign({}, previous, record, {
        rotation:
          record.rotation !== undefined
            ? record.rotation
            : previous.rotation
            ? previous.rotation
            : false,
      });
    }
  }
}

/**
 * Parse the 101 match-up payload.
 * @param {any} data
 */
function parseCnMatchups(data) {
  const parse = (raw) =>
    String(raw || '')
      .split('#')
      .filter(Boolean)
      .map((entry) => {
        const a = entry.split('_');
        return { id: parseInt(a[1], 10), winRate: parseFloat(a[2]) || 0, delta: parseFloat(a[3]) || 0 };
      })
      .filter((x) => x.id > 0);
  return { beats: parse(data.high_op_details), losesTo: parse(data.low_op_details) };
}

/**
 * Parse the 101 duo data.
 * @param {any} data
 */
function parseCnPartners(data) {
  return String(data.data_details || '')
    .split('#')
    .filter(Boolean)
    .map((entry) => {
      const a = entry.split('_');
      return { id: parseInt(a[1], 10), winRate: parseFloat(a[2]) || 0, games: parseInt(a[3], 10) || 0 };
    })
    .filter((x) => x.id > 0)
    .slice(0, 12);
}

/**
 * Fetch one 101 board patch.
 * @param {string} name
 * @returns {Promise<any|null>}
 */
async function fetchCnBoardPatch(name) {
  try {
    const payload = await fetchCnJson(CN101_BOARD + encodeURIComponent(name));
    const result = payload && payload.data ? payload.data.result : null;
    if (!result) return null;
    const parsed = parseCnBoard(result);
    return parsed && parsed.board.size ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Pull the CN board. With "full" the match-ups and duo partners of every
 * champion / lane pair are fetched as well.
 * @param {boolean} full
 */
async function refreshCnSnapshot(full) {
  let board = null;
  let version = '';
  for (const name of cn101KnownVersions) {
    const parsed = await fetchCnBoardPatch(name);
    if (parsed) {
      board = parsed;
      version = name;
      break;
    }
  }
  if (!board) {
    const versions = await fetchCnJson(CN101_VERSIONS);
    const list = Array.isArray(versions && versions.data) ? versions.data : [];
    const fresh = list.map((v) => v && v.name).filter(Boolean);
    if (fresh.length) cn101KnownVersions = fresh.slice(0, 4);
    for (const name of cn101KnownVersions) {
      const parsed = await fetchCnBoardPatch(name);
      if (parsed) {
        board = parsed;
        version = name;
        break;
      }
    }
  }
  if (!board) throw new Error('国服榜接口不可达');

  const champions = {};
  for (const [id, entry] of board.board) {
    const lanes = {};
    for (const [lane, record] of Object.entries(entry.lanes)) {
      const tierNum = entry.tierByLane && entry.tierByLane[lane] !== undefined ? entry.tierByLane[lane] : 0;
      lanes[lane] = Object.assign({}, record, { tier: 'T' + tierNum, tierNum });
    }
    champions[id] = { lanes };
  }

  let matchups = 0;
  let partners = 0;
  let failedPairs = 0;
  if (full) {
    const pairs = [];
    for (const [id, entry] of board.board) {
      for (const lane of Object.keys(entry.lanes)) pairs.push([id, lane]);
    }
    refreshState.total = pairs.length * 2;
    refreshState.done = 0;
    refreshState.phase = '国服对位与搭档';
    let cursor = 0;
    const worker = async () => {
      while (cursor < pairs.length) {
        const [id, lane] = pairs[cursor++];
        for (const kind of ['confront', 'partner']) {
          const url =
            'https://mlol.qt.qq.com/go/battle_info/odp_proxy/lol_101strategy_' +
            kind +
            '?itier=255&version_id=' +
            encodeURIComponent(version) +
            '&lane=' +
            (CN101_LANE_API[lane] || lane) +
            '&championid=' +
            id;
          try {
            const payload = await fetchCnJson(url);
            const result = payload && payload.data ? payload.data.result : null;
            if (result) {
              const parsed = JSON.parse(result);
              const record = champions[id];
              if (kind === 'confront') {
                const parsedMatchups = parseCnMatchups(parsed);
                record.matchups = record.matchups || {};
                record.matchups[lane] = parsedMatchups;
                matchups += parsedMatchups.beats.length + parsedMatchups.losesTo.length;
              } else {
                const list = parseCnPartners(parsed);
                record.partners = record.partners || {};
                record.partners[lane] = list;
                partners += list.length;
              }
            }
          } catch {
            failedPairs += 1;
          }
          refreshState.done += 1;
        }
        refreshState.message =
          '国服对位与搭档 ' + refreshState.done + '/' + refreshState.total;
      }
    };
    await Promise.all(Array.from({ length: 5 }, worker));
  }

  return {
    version,
    statDate: board.statDate,
    champions,
    matchups,
    partners,
    failedPairs,
  };
}

/**
 * Collect every JSON array that follows a marker inside a string.
 * @param {string} text
 * @param {string} marker
 */
function extractJsonArrays(text, marker) {
  const out = [];
  let index = -1;
  while ((index = text.indexOf(marker, index + 1)) !== -1) {
    const start = text.indexOf('[', index + marker.length - 1);
    if (start === -1) continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') {
        inString = true;
        continue;
      }
      if (c === '[') depth++;
      else if (c === ']') {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end === -1) continue;
    try {
      out.push(JSON.parse(text.slice(start, end + 1)));
    } catch {
      // not a JSON array, keep scanning
    }
    index = end;
  }
  return out;
}

/**
 * Pull the OP.GG tier list. The page ships its numbers inside the React
 * flight payload, so the chunks are decoded and the tier table extracted.
 * @returns {Promise<any>}
 */
async function refreshOpggSnapshot() {
  const response = await fetch(OPGG_URL, {
    headers: { 'User-Agent': UA_BROWSER, 'Accept-Language': 'zh-CN,zh;q=0.9' },
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const html = await response.text();
  const chunks = [];
  const pattern = /self\.__next_f\.push\(\[1,([\"'])([\s\S]*?)\1\]\)/g;
  let match;
  while ((match = pattern.exec(html))) {
    chunks.push(match[2].replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\'));
  }
  const flight = chunks.join('');
  if (!flight) throw new Error('无法解析 OP.GG 页面');

  // the tier rows only carry the slug, so the numeric id is taken from the
  // champion list that ships in the same payload
  const heroByKey = new Map();
  const heroPattern =
    /\{"key":"([a-z0-9]+)","id":(\d+),"name":"([^"]+)","image_url":"[^"]*","is_rotation":(true|false),"is_rip":(true|false),"positions":\[[^\]]*\]\}/g;
  let heroMatch;
  while ((heroMatch = heroPattern.exec(flight))) {
    heroByKey.set(heroMatch[1], {
      id: Number(heroMatch[2]),
      name: heroMatch[3],
      rotation: heroMatch[4] === 'true',
    });
  }

  const rows = extractJsonArrays(flight, '"data":')
    .filter(
      (array) => Array.isArray(array) && array.length && array[0] && array[0].positionWinRate !== undefined,
    )
    .sort((a, b) => b.length - a.length)[0];
  if (!rows) throw new Error('OP.GG 梯队数据缺失');

  const champions = {};
  for (const row of rows) {
    const hero = heroByKey.get(row.key);
    if (!hero) continue;
    const lane = OG_LANE[row.positionName];
    if (!lane) continue;
    const record = champions[row.key] || {
      id: hero.id,
      tier: {},
      rank: {},
      winRate: {},
      pickRate: {},
      banRate: {},
      roleRate: {},
      trend: {},
      rotation: hero.rotation,
    };
    record.tier[lane] = row.positionTier;
    record.rank[lane] = row.positionRank;
    record.winRate[lane] = Number(row.positionWinRate.toFixed(2));
    record.pickRate[lane] = Number(row.positionPickRate.toFixed(3));
    record.banRate[lane] = Number(row.positionBanRate.toFixed(2));
    record.roleRate[lane] = Number(row.positionRoleRate.toFixed(4));
    if (row.positionTierData && typeof row.positionTierData.rank_prev_patch === 'number') {
      record.trend[lane] = row.positionTierData.rank_prev_patch - row.positionRank;
    }
    champions[row.key] = record;
  }
  return { updatedAt: Date.now(), champions };
}

/**
 * Run a refresh: the CN board, the OP.GG tier list and, on request, every
 * measured match-up and duo partner. The result is stored on disk so it
 * survives a restart.
 * @param {boolean} full
 */
async function runRefresh(full) {
  if (refreshPromise) return refreshPromise;
  await ensureDataset();
  refreshState = {
    state: 'running',
    phase: '国服榜单',
    done: 0,
    total: 0,
    message: '正在拉取 101 数据站国服榜…',
    startedAt: Date.now(),
    finishedAt: 0,
    result: null,
  };
  refreshPromise = (async () => {
    const result = { cn: null, og: null, errors: [] };
    try {
      let cn = null;
      try {
        cn = await refreshCnSnapshot(full);
        result.cn = {
          version: cn.version,
          statDate: cn.statDate,
          champions: Object.keys(cn.champions).length,
          matchups: cn.matchups,
          partners: cn.partners,
          failedPairs: cn.failedPairs,
        };
      } catch (error) {
        result.errors.push('101 国服榜: ' + String((error && error.message) || error));
        refreshState.message = '101 国服榜暂不可达，继续更新其它数据源…';
      }
      refreshState.phase = 'OP.GG 梯队';
      refreshState.message = '正在拉取 OP.GG 16.24 梯队…';
      let ogData = null;
      try {
        ogData = await refreshOpggSnapshot();
        result.og = { champions: Object.keys(ogData.champions).length };
      } catch (error) {
        result.errors.push('OP.GG: ' + String((error && error.message) || error));
      }

      const snapshot = {
        updatedAt: Date.now(),
        cn: cn
          ? {
              version: cn.version,
              statDate: cn.statDate,
              champions: cn.champions,
            }
          : null,
        og: ogData,
      };
      try {
        const tempFile = snapshotFile + '.tmp';
        await writeFile(tempFile, JSON.stringify(snapshot));
        await rename(tempFile, snapshotFile);
      } catch (error) {
        result.errors.push('本地快照写入失败: ' + String((error && error.message) || error));
      }
      mergeSnapshot(dataset.champions, snapshot);
      if (dataset.meta && cn) {
        dataset.meta.refreshed = cn.statDate || dataset.meta.refreshed;
        dataset.meta.counts = Object.assign({}, dataset.meta.counts, {
          cnChampions: Object.keys(cn.champions).length,
          cnLanes: Object.values(cn.champions).reduce(
            (sum, c) => sum + Object.keys(c.lanes || {}).length,
            0,
          ),
        });
        const cnSource = (dataset.meta.sources || []).find((s) => s.id === 'cn101');
        if (cnSource) {
          cnSource.scope =
            '国服 ' +
            Object.keys(cn.champions).length +
            ' 英雄 · 版本 ' +
            cn.version +
            ' · 统计日期 ' +
            cn.statDate;
        }
      }
      if (cn) {
        cn101Status = {
          state: 'ok',
          checkedAt: Date.now(),
          message: '已接入国服实时榜 ' + cn.version + '（' + Object.keys(cn.champions).length + ' 名英雄）',
          version: cn.version,
          statDate: cn.statDate,
          url: CN101_BOARD,
        };
      }
      refreshState.state = 'done';
      const parts = [];
      if (cn) parts.push('国服 ' + cn.version + '（' + Object.keys(cn.champions).length + ' 英雄）');
      if (result.og) parts.push('OP.GG ' + result.og.champions + ' 英雄');
      refreshState.message = '更新完成：' + (parts.join(' · ') || '无可用更新');
      if (!parts.length && result.errors.length) refreshState.state = 'error';
    } catch (error) {
      refreshState.state = 'error';
      refreshState.message = '更新失败：' + String((error && error.message) || error);
      result.errors.push(String((error && error.stack) || error));
    } finally {
      refreshState.finishedAt = Date.now();
      refreshState.phase = '';
      refreshPromise = null;
    }
    refreshState.result = result;
    return result;
  })();
  return refreshPromise;
}
function startCn101Watch() {
  if (cn101Timer) clearInterval(cn101Timer);
  void refreshCn101();
  cn101Timer = setInterval(() => {
    void refreshCn101();
  }, 15 * 60 * 1000);
  if (typeof cn101Timer.unref === 'function') cn101Timer.unref();
}

/**
 * ---------------------------------------------------------------------------
 * Live client integration.
 *
 * The League Client exposes a local REST API (the "LCU") that reports the
 * current game flow and the live champion-select session. It is reachable only
 * from this machine and needs the per-launch credentials of the running
 * client:
 *   - the international client writes them to LeagueClient/lockfile;
 *   - the Tencent/WeGame build leaves that file empty and instead passes
 *     them on the LeagueClientUx command line, which it records in its own
 *     log file.
 * Both are probed, so the same build works on either client.
 * ---------------------------------------------------------------------------
 */

/**
 * @typedef {object} LiveCredentials
 * @property {number} port
 * @property {string} token
 * @property {string} source
 */

/** @type {LiveCredentials | null} */
let liveCredentials = null;
/** @type {number} */
let liveCredentialsCheckedAt = 0;
/** @type {object | null} last champion-select state seen by the service */
let lastChampSelect = null;
/** @type {NodeJS.Timeout | null} */
let liveWatcher = null;

const INSTALL_ROOTS = [
  'D:\\WeGameApps',
  'C:\\Riot Games\\League of Legends',
  'C:\\Program Files\\Riot Games\\League of Legends',
];

/**
 * Locate the installed League Client directories on this machine.
 * @returns {Promise<string[]>}
 */
async function findInstallRoots() {
  const roots = [];
  for (const base of INSTALL_ROOTS) {
    let entries = [];
    try {
      entries = await readdir(base);
    } catch {
      continue;
    }
    for (const name of entries) {
      const dir = join(base, name);
      try {
        const info = await stat(dir);
        if (!info.isDirectory()) continue;
        await stat(join(dir, 'LeagueClient'));
        roots.push(dir);
      } catch {
        // not an install directory
      }
    }
  }
  return roots;
}

/**
 * Read the API credentials of the running League Client.
 * @param {string} root
 * @returns {Promise<LiveCredentials | null>}
 */
async function readLiveCredentials(root) {
  // 1. standard lockfile
  try {
    const raw = (await readFile(join(root, 'LeagueClient', 'lockfile'), 'utf8')).trim();
    const parts = raw.split(':');
    if (parts.length >= 4 && parts[2] && parts[3]) {
      return { port: Number(parts[2]), token: parts[3], source: 'lockfile' };
    }
  } catch {
    // missing or empty
  }

  // 2. LeagueClientUx log, which records the client's own command line
  try {
    const dir = join(root, 'LeagueClient');
    const names = await readdir(dir);
    const logs = [];
    for (const name of names) {
      if (!name.endsWith('LeagueClientUx.log')) continue;
      const info = await stat(join(dir, name));
      logs.push({ name, mtime: info.mtimeMs });
    }
    logs.sort((a, b) => b.mtime - a.mtime);
    for (const log of logs.slice(0, 3)) {
      const text = await readFile(join(dir, log.name), 'utf8');
      const port = text.match(/--app-port=(\d+)/);
      const token = text.match(/--remoting-auth-token=([^\s"]+)/);
      if (port && token) {
        return { port: Number(port[1]), token: token[1], source: 'ux-log' };
      }
    }
  } catch {
    // no logs
  }

  return null;
}

/**
 * Call the local client API.
 * @param {LiveCredentials} credentials
 * @param {string} urlPath
 * @returns {Promise<{status:number, json:any}>}
 */
function lcuGet(credentials, urlPath) {
  return new Promise((resolve, reject) => {
    const request = https.request(
      {
        host: '127.0.0.1',
        port: credentials.port,
        path: urlPath,
        method: 'GET',
        rejectUnauthorized: false,
        headers: {
          Authorization: 'Basic ' + Buffer.from('riot:' + credentials.token).toString('base64'),
        },
      },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(body);
          } catch {
            json = null;
          }
          resolve({ status: response.statusCode ?? 0, json });
        });
      },
    );
    request.on('error', reject);
    request.setTimeout(4000, () => request.destroy(new Error('client_timeout')));
    request.end();
  });
}

/**
 * Look up a bundled champion by its numeric Riot id.
 * @param {number} championId
 * @returns {{id:string,name:string,cn:string}|null}
 */
function championByRiotId(championId) {
  if (!index?.byRiotId) return null;
  const champion = index.byRiotId.get(championId);
  if (!champion) return null;
  return { id: champion.id, name: champion.name, cn: champion.cnBoard || champion.name };
}

/**
 * Read the live game state from the local League Client.
 * @returns {Promise<object>}
 */
async function readLiveSession() {
  await ensureDataset();
  const roots = await findInstallRoots();
  if (!roots.length) {
    return { available: false, reason: 'client_not_found', message: '未找到英雄联盟客户端' };
  }

  let lastError = 'unknown';
  for (const root of roots) {
    // The credentials only change when the client restarts, so they are read
    // from the client log at most once per TTL instead of on every poll.
    let credentials = null;
    if (liveCredentials && Date.now() - liveCredentialsCheckedAt < 30000) {
      credentials = liveCredentials;
    } else {
      credentials = await readLiveCredentials(root);
      if (credentials) {
        liveCredentials = credentials;
        liveCredentialsCheckedAt = Date.now();
      }
    }
    if (!credentials) {
      lastError = 'no_credentials';
      continue;
    }

    let gameflow = null;
    try {
      gameflow = await lcuGet(credentials, '/lol-gameflow/v1/session');
    } catch (error) {
      lastError = String(error?.message ?? error);
      liveCredentials = null;
      continue;
    }
    if (gameflow.status !== 200) {
      lastError = 'http_' + gameflow.status;
      liveCredentials = null;
      continue;
    }

    liveCredentials = credentials;
    liveCredentialsCheckedAt = Date.now();
    const phase = gameflow.json?.phase ?? null;

    let session = null;
    try {
      const result = await lcuGet(credentials, '/lol-champ-select/v1/session');
      if (result.status === 200 && result.json) session = result.json;
    } catch {
      // champ select is not active
    }

    if (!session) {
      // The session ends as soon as the pick phase closes. Keep the last
      // known line-up so the board still shows the finished draft.
      if (lastChampSelect) {
        return { ...lastChampSelect, inChampSelect: false, finished: true, phase, source: credentials.source };
      }
      return {
        available: true,
        inChampSelect: false,
        finished: false,
        phase,
        draft: { enemy: [], ally: [], banned: [] },
        queue: gameflow.json?.gameData?.queue?.description ?? null,
        source: credentials.source,
      };
    }

    // Team slots give the role and (for allies) the summoner name of each cell.
    const cells = new Map();
    for (const member of [...(session.myTeam ?? []), ...(session.theirTeam ?? [])]) {
      cells.set(member.cellId, {
        position: member.assignedPosition || '',
        playerName: member.gameName || '',
        isAlly: Number(member.team) === 2 || (session.myTeam ?? []).includes(member),
      });
    }

    // The current champion select records every ban and pick as an action.
    // The `bans` object of the session stays empty on this client, so the
    // action log is the only complete source.
    const actions = Array.isArray(session.actions) ? session.actions.flat() : [];
    const picks = [];
    const bans = [];
    const pending = [];

    for (const action of actions) {
      if (action.type !== 'pick' && action.type !== 'ban') continue;
      const champion = championByRiotId(action.championId ?? 0);
      const cell = cells.get(action.actorCellId);
      const entry = {
        championId: action.championId ?? 0,
        champion,
        ally: Boolean(action.isAllyAction),
        completed: Boolean(action.completed),
        inProgress: Boolean(action.isInProgress),
        actorCellId: action.actorCellId ?? null,
        position: cell?.position ?? '',
        playerName: cell?.playerName ?? '',
      };
      if (action.type === 'ban') {
        if (entry.completed && champion) bans.push(entry);
        else if (entry.inProgress) pending.push(entry);
      } else {
        if (entry.completed && champion) picks.push(entry);
        else if (entry.inProgress) pending.push(entry);
      }
    }

    // Legacy sessions expose picks on the team slots instead of the actions.
    if (!picks.length && !bans.length) {
      for (const member of session.myTeam ?? []) {
        const champion = championByRiotId(member.championId ?? 0);
        if (champion) picks.push({ championId: member.championId, champion, ally: true, completed: true, inProgress: false, actorCellId: member.cellId ?? null, position: member.assignedPosition || '', playerName: member.gameName || '' });
      }
      for (const member of session.theirTeam ?? []) {
        const champion = championByRiotId(member.championId ?? 0);
        if (champion) picks.push({ championId: member.championId, champion, ally: false, completed: true, inProgress: false, actorCellId: member.cellId ?? null, position: member.assignedPosition || '', playerName: '' });
      }
    }

    const localCell = cells.get(session.localPlayerCellId);

    const draft = {
      enemy: picks.filter((entry) => !entry.ally).map((entry) => entry.champion),
      ally: picks.filter((entry) => entry.ally).map((entry) => ({
        ...entry.champion,
        position: entry.position,
        playerName: entry.playerName,
      })),
      banned: bans.map((entry) => entry.champion),
    };

    const result = {
      available: true,
      inChampSelect: true,
      finished: false,
      phase,
      selectPhase: session.phase ?? null,
      localPosition: localCell?.position ?? '',
      localPlayerName: localCell?.playerName ?? '',
      slotId: session.slotId ?? null,
      myTeamId: session.myTeamId ?? null,
      localPlayerCellId: session.localPlayerCellId ?? null,
      timer: session.timer ?? null,
      myPicks: picks.filter((entry) => entry.ally),
      theirPicks: picks.filter((entry) => !entry.ally),
      myBans: bans.filter((entry) => entry.ally),
      theirBans: bans.filter((entry) => !entry.ally),
      draft,
      pending,
      source: credentials.source,
    };

    lastChampSelect = result;
    return result;
  }

  return { available: false, reason: lastError, message: '无法读取客户端状态' };
}

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  // The refreshed dataset is runtime state: keep it in the Host's private
  // data directory instead of the installed package payload.
  if (context.dataDir) {
    try {
      await mkdir(context.dataDir, { recursive: true });
      snapshotFile = join(context.dataDir, 'lol-comp-advisor-snapshot.json');
    } catch (error) {
      context.logger.warn(
        'miniapp.dataDir.unavailable: ' + String((error && error.message) || error),
      );
    }
  }
  const clientEntry = await readFile(join(HERE, '..', 'client', 'index.html'));
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');

    const isClientRoute =
      request.method === 'GET' &&
      (url.pathname === '/comp' || url.pathname === '/dashboard' || url.pathname === '/');

    if (isClientRoute) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(clientEntry);
      return;
    }

    // locally bundled champion portraits, served from the package payload
    if (request.method === 'GET' && url.pathname.startsWith('/img/')) {
      const fileName = url.pathname.slice('/img/'.length);
      if (!/^[a-z0-9-]+\.png$/.test(fileName)) {
        response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        response.end('not_found');
        return;
      }
      readFile(join(HERE, 'data', 'img', fileName))
        .then((buffer) => {
          response.writeHead(200, {
            'content-type': 'image/png',
            'content-length': buffer.length,
            'cache-control': 'public, max-age=604800',
          });
          response.end(buffer);
        })
        .catch(() => {
          response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          response.end('not_found');
        });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/live') {
      readLiveSession()
        .then((payload) => {
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify(payload));
        })
        .catch((error) => {
          response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify({ available: false, message: String(error?.message ?? error) }));
        });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/champions') {
      ensureDataset()
        .then(() => {
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify({ meta: dataset.meta, champions: dataset.champions, cn101: cn101Status }));
        })
        .catch((error) => {
          response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify({ error: 'dataset_unavailable', message: String(error?.message ?? error) }));
        });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/refresh/status') {
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(refreshState));
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/refresh') {
      const chunks = [];
      request.on('data', (chunk) => {
        if (chunks.length < 200) chunks.push(chunk);
      });
      request.on('end', () => {
        let full = false;
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          full = Boolean(body.full);
        } catch {
          full = false;
        }
        runRefresh(full)
          .then((result) => {
            response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
            response.end(
              JSON.stringify({
                ok: refreshState.state === 'done',
                state: refreshState,
                result,
                meta: dataset ? dataset.meta : null,
                cn101: cn101Status,
              }),
            );
          })
          .catch((error) => {
            response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
            response.end(JSON.stringify({ error: 'refresh_failed', message: String((error && error.message) || error) }));
          });
      });
      return;
    }
    if (request.method === 'POST' && url.pathname === '/api/recommend') {
      const chunks = [];
      request.on('data', (chunk) => {
        if (chunks.length < 200) chunks.push(chunk);
      });
      request.on('end', () => {
        ensureDataset()
          .then(() => {
            let body = {};
            try {
              body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
            } catch {
              response.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
              response.end(JSON.stringify({ error: 'invalid_json' }));
              return;
            }
            const payload = JSON.stringify(recommend(body));
            response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
            response.end(payload);
          })
          .catch((error) => {
            context.logger.error('miniapp.recommend.failed: ' + String(error?.stack ?? error));
            if (response.headersSent) {
              response.end();
              return;
            }
            response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
            response.end(JSON.stringify({ error: 'recommend_failed', message: String(error?.message ?? error) }));
          });
      });
      return;
    }

    response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ error: 'not_found' }));
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });

  context.logger.info('miniapp.runtime.listening');
  startCn101Watch();

  // Watch the game client in the background so the board keeps the finished
  // line-up even while its page is hidden.
  if (liveWatcher) clearInterval(liveWatcher);
  liveWatcher = setInterval(() => {
    readLiveSession().catch(() => {});
  }, 2000);
  if (typeof liveWatcher.unref === 'function') liveWatcher.unref();

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    if (liveWatcher) {
      clearInterval(liveWatcher);
      liveWatcher = null;
    }
    if (cn101Timer) {
      clearInterval(cn101Timer);
      cn101Timer = null;
    }
    context.signal.removeEventListener('abort', onAbort);
    await new Promise((resolve) => server.close(() => resolve(undefined)));
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
