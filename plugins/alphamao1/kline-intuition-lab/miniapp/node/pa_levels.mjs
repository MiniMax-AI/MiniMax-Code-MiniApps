/**
 * 关卡库：读取随包的 curated_levels.json（精选 24 关：4 大核心课题 × 6 关），
 * 并合并玩家通过同花顺 iFinD 动态生成的本地关卡。
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MOTIF_ORDER } from './rules.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(HERE, 'data');
const BUILTIN_PATH = join(DATA_DIR, 'curated_levels.json');

let builtin = null;

function loadBuiltin() {
  if (builtin) return builtin;
  if (!existsSync(BUILTIN_PATH)) {
    builtin = { meta: { motifs: [] }, levels: [] };
    return builtin;
  }
  const raw = JSON.parse(readFileSync(BUILTIN_PATH, 'utf8'));
  builtin = { meta: raw.meta || {}, levels: raw.levels || [] };
  return builtin;
}

export function motifs() {
  const b = loadBuiltin();
  const list = (b.meta && b.meta.motifs) || [];
  return list.map((m) => ({
    key: m.key,
    cn: m.cn,
    short_cn: m.short_cn || m.cn,
    cycle: m.cycle || '',
    skill: m.skill || '',
    bullets: m.bullets || [],
    count: b.levels.filter((l) => l.motif === m.key).length,
  }));
}

export function builtinLevels() {
  return loadBuiltin().levels;
}

export function builtinMeta() {
  return loadBuiltin().meta;
}

export function allLevels(store) {
  const b = loadBuiltin();
  const custom = store ? store.readCustomLevels() : [];
  const levels = b.levels.concat(custom.map((l) => ({ ...l, custom: true })));
  return { meta: b.meta, levels };
}

export function findLevel(levels, id) {
  return levels.find((l) => l.id === id) || null;
}

/**
 * 闯关模式抽题：4 大核心课题各随机抽 1 关，且保证 2 正 + 2 反随机混排！
 * 每次开新闯关都有新鲜感，不会每次都抽到固定同一组。
 */
export function pickMatchLevels(levels, count = 4) {
  const shuffle = (arr) => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };

  const motifKeys = shuffle(MOTIF_ORDER);
  const outcomes = shuffle(['success', 'failure', 'success', 'failure']);
  const picked = [];

  for (let i = 0; i < Math.min(count, motifKeys.length); i++) {
    const m = motifKeys[i];
    const targetOut = outcomes[i % outcomes.length];
    let pool = shuffle(levels.filter((l) => l.motif === m && l.outcome === targetOut));
    if (!pool.length) pool = shuffle(levels.filter((l) => l.motif === m));
    if (pool.length) picked.push(pool[0]);
  }

  while (picked.length < count) {
    const rest = shuffle(levels.filter((l) => !picked.includes(l)));
    if (!rest.length) break;
    picked.push(rest[0]);
  }
  return shuffle(picked).slice(0, count);
}

export function pickByMotif(levels, motif) {
  return levels.filter((l) => l.motif === motif);
}
