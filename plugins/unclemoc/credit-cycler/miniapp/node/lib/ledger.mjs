/**
 * 账本（自持）：重置卡与赠送额度。
 *
 * 额度水位不在账本里：它来自 mmx 读到的真实额度。账本只记「有什么卡、有什么赠送额度」，
 * 由人在面板里维护。schema 与 expiry-guardian 的账本兼容：旧文件里的 quota 块会被忽略
 * （保存时不再写回）。
 *
 * 口径：
 *   - 重置卡必须同时有 outBizNo 与 sourceType、未被核销、未过期，才算可用；
 *   - 赠送额度 balance > 0 且未过期才算可用；
 *   - 字段缺失 ≠ 「没有」：缺 cards / credits / updatedAtMs 一律记成 issues，调用方必须保守。
 */
export const LEDGER_SCHEMA_VERSION = 1;

export class LedgerError extends Error {
  constructor(message) {
    super(message);
    // 没有 name 的话，HTTP 层按 error.name 判不出这是「账本问题」，会误报 500
    this.name = 'LedgerError';
  }
}

function num(raw, field, issues, fallback = 0) {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    issues.push(`${field} 不是数字：${JSON.stringify(raw)}`);
    return fallback;
  }
  return raw;
}

function msOrNull(raw) {
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.trunc(raw) : null;
}

function parseCards(raw, issues) {
  if (raw === undefined || raw === null) {
    issues.push('账本缺少 cards 字段，视为数据不完整（不据此判断「没有卡」）');
    return [];
  }
  if (!Array.isArray(raw)) {
    issues.push('cards 不是数组');
    return [];
  }
  return raw.flatMap((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      issues.push(`cards[${index}] 不是对象，已跳过`);
      return [];
    }
    return [
      {
        cardId: String(item.cardId ?? item.id ?? `card_${index}`),
        label: String(item.label ?? ''),
        sourceType: String(item.sourceType ?? ''),
        outBizNo: String(item.outBizNo ?? ''),
        expireTimeMs: msOrNull(item.expireTimeMs),
        usedAtMs: msOrNull(item.usedAtMs),
      },
    ];
  });
}

function parseCredits(raw, issues) {
  if (raw === undefined || raw === null) {
    issues.push('账本缺少 credits 字段，视为数据不完整（不据此判断「没有赠送额度」）');
    return [];
  }
  if (!Array.isArray(raw)) {
    issues.push('credits 不是数组');
    return [];
  }
  return raw.flatMap((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      issues.push(`credits[${index}] 不是对象，已跳过`);
      return [];
    }
    return [
      {
        label: String(item.label ?? `credit_${index}`),
        source: String(item.source ?? ''),
        granted: num(item.granted, `credits[${index}].granted`, issues),
        used: num(item.used, `credits[${index}].used`, issues),
        balance: num(item.balance, `credits[${index}].balance`, issues),
        expireTimeMs: msOrNull(item.expireTimeMs),
      },
    ];
  });
}

/** 卡片为什么不可用；可用时返回 null。 */
export function cardBlocker(card, nowMs) {
  if (!card.outBizNo || !card.sourceType) return '缺少 outBizNo 或 sourceType';
  if (card.usedAtMs != null) return '已核销';
  if (card.expireTimeMs != null && card.expireTimeMs <= nowMs) return '已过期';
  return null;
}

export function creditUsable(credit, nowMs) {
  if (!(credit.balance > 0)) return false;
  if (credit.expireTimeMs == null) return true;
  return credit.expireTimeMs > nowMs;
}

/**
 * 把磁盘上的 JSON 归一化成快照。根节点不可用时抛 LedgerError（绝不返回空账本）。
 */
export function normalizeLedger(raw, { nowMs = Date.now(), path = '' } = {}) {
  if (raw === null || raw === undefined) throw new LedgerError(`账本不存在：${path || '(未提供)'}`);
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new LedgerError(`账本根节点不是对象：${path}`);
  }
  const issues = [];
  const schemaVersion = Number.isInteger(raw.schemaVersion) ? raw.schemaVersion : 0;
  if (!Number.isInteger(raw.schemaVersion)) {
    issues.push(`schemaVersion 异常：${JSON.stringify(raw.schemaVersion)}（期望 ${LEDGER_SCHEMA_VERSION}）`);
  }
  const updatedAtMs = msOrNull(raw.updatedAtMs);
  if (updatedAtMs == null) issues.push('账本缺少 updatedAtMs，无法判断数据新鲜度');

  const cards = parseCards(raw.cards, issues);
  const credits = parseCredits(raw.credits, issues);
  const snapshot = {
    path,
    schemaVersion,
    updatedAtMs: updatedAtMs ?? 0,
    readAtMs: nowMs,
    cards: cards.map((card) => ({ ...card, blocker: cardBlocker(card, nowMs) })),
    credits: credits.map((credit) => ({ ...credit, usable: creditUsable(credit, nowMs) })),
    issues,
  };
  snapshot.usableCardCount = snapshot.cards.filter((card) => card.blocker === null).length;
  snapshot.usableCreditCount = snapshot.credits.filter((credit) => credit.usable).length;
  return snapshot;
}

/** 按「最快过期优先」挑卡；没有过期时间的排最后。 */
export function pickCard(snapshot) {
  const usable = snapshot.cards.filter((card) => card.blocker === null);
  if (usable.length === 0) return null;
  usable.sort((a, b) => {
    const ax = a.expireTimeMs ?? Number.MAX_SAFE_INTEGER;
    const bx = b.expireTimeMs ?? Number.MAX_SAFE_INTEGER;
    return ax === bx ? a.cardId.localeCompare(b.cardId) : ax - bx;
  });
  return usable[0];
}

export function emptyLedger(nowMs = Date.now()) {
  return { schemaVersion: LEDGER_SCHEMA_VERSION, updatedAtMs: nowMs, cards: [], credits: [] };
}

/** 面板 / MCP 写入账本前先过一遍，非法直接报错，不静默改值。 */
export function validateLedgerInput(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new LedgerError('账本必须是 JSON 对象');
  }
  if (raw.cards != null && !Array.isArray(raw.cards)) throw new LedgerError('cards 必须是数组');
  if (raw.credits != null && !Array.isArray(raw.credits)) throw new LedgerError('credits 必须是数组');
  for (const [index, card] of (raw.cards ?? []).entries()) {
    if (!card || typeof card !== 'object' || Array.isArray(card)) throw new LedgerError(`cards[${index}] 必须是对象`);
  }
  for (const [index, credit] of (raw.credits ?? []).entries()) {
    if (!credit || typeof credit !== 'object' || Array.isArray(credit)) throw new LedgerError(`credits[${index}] 必须是对象`);
  }
  return true;
}

/** 只保留账本自己的字段：旧账本里的 quota 块在这里被丢掉。 */
export function sanitizeLedger(raw, nowMs = Date.now()) {
  return {
    schemaVersion: LEDGER_SCHEMA_VERSION,
    updatedAtMs: Number.isFinite(Number(raw.updatedAtMs)) ? Number(raw.updatedAtMs) : nowMs,
    cards: (raw.cards ?? []).map((card, index) => ({
      cardId: String(card.cardId ?? card.id ?? `card_${index}`),
      label: String(card.label ?? ''),
      sourceType: String(card.sourceType ?? ''),
      outBizNo: String(card.outBizNo ?? ''),
      expireTimeMs: card.expireTimeMs == null ? null : Number(card.expireTimeMs),
      usedAtMs: card.usedAtMs == null ? null : Number(card.usedAtMs),
    })),
    credits: (raw.credits ?? []).map((credit, index) => ({
      label: String(credit.label ?? `credit_${index}`),
      source: String(credit.source ?? ''),
      granted: Number(credit.granted ?? 0),
      used: Number(credit.used ?? 0),
      balance: Number(credit.balance ?? 0),
      expireTimeMs: credit.expireTimeMs == null ? null : Number(credit.expireTimeMs),
    })),
  };
}
