import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LEDGER_SCHEMA_VERSION,
  LedgerError,
  cardBlocker,
  creditUsable,
  emptyLedger,
  normalizeLedger,
  pickCard,
  sanitizeLedger,
  validateLedgerInput,
} from '../miniapp/node/lib/ledger.mjs';
import { DAY, HOUR, NOW, makeLedger, usableCard } from './helpers.mjs';

test('normalizeLedger：可用卡、赠送额度与计数', () => {
  const snapshot = normalizeLedger(
    makeLedger(NOW, {
      credits: [{ label: '赠送', source: '活动', granted: 100, used: 40, balance: 60, expireTimeMs: NOW + DAY }],
    }),
    { nowMs: NOW, path: '/tmp/ledger.json' },
  );
  assert.deepEqual(snapshot.issues, []);
  assert.equal(snapshot.usableCardCount, 1);
  assert.equal(snapshot.cards[0].blocker, null);
  assert.equal(snapshot.usableCreditCount, 1);
  assert.equal(snapshot.credits[0].usable, true);
  assert.equal(snapshot.path, '/tmp/ledger.json');
});

test('normalizeLedger：卡为什么不可用', () => {
  const snapshot = normalizeLedger(
    makeLedger(NOW, {
      cards: [
        usableCard(NOW, { cardId: 'used', usedAtMs: NOW - HOUR }),
        usableCard(NOW, { cardId: 'expired', expireTimeMs: NOW - 1 }),
        usableCard(NOW, { cardId: 'no_biz', outBizNo: '' }),
        usableCard(NOW, { cardId: 'no_type', sourceType: '' }),
        usableCard(NOW, { cardId: 'ok' }),
      ],
    }),
    { nowMs: NOW },
  );
  const byId = Object.fromEntries(snapshot.cards.map((card) => [card.cardId, card.blocker]));
  assert.equal(byId.used, '已核销');
  assert.equal(byId.expired, '已过期');
  assert.equal(byId.no_biz, '缺少 outBizNo 或 sourceType');
  assert.equal(byId.no_type, '缺少 outBizNo 或 sourceType');
  assert.equal(byId.ok, null);
  assert.equal(snapshot.usableCardCount, 1);
});

test('normalizeLedger：字段缺失是「数据不完整」，不是「没有」', () => {
  const snapshot = normalizeLedger({ schemaVersion: 1, updatedAtMs: NOW }, { nowMs: NOW });
  assert.equal(snapshot.issues.length, 2);
  assert.equal(snapshot.cards.length, 0);
  assert.match(snapshot.issues.join(' '), /cards/u);
  assert.match(snapshot.issues.join(' '), /credits/u);

  const noVersion = normalizeLedger({ updatedAtMs: NOW, cards: [], credits: [] }, { nowMs: NOW });
  assert.match(noVersion.issues.join(' '), /schemaVersion/u);

  const noTime = normalizeLedger({ schemaVersion: 1, cards: [], credits: [] }, { nowMs: NOW });
  assert.match(noTime.issues.join(' '), /updatedAtMs/u);
});

test('normalizeLedger：根节点不可用时抛 LedgerError，绝不返回空账本', () => {
  assert.throws(() => normalizeLedger(null, { nowMs: NOW }), LedgerError);
  assert.throws(() => normalizeLedger([1], { nowMs: NOW }), LedgerError);
  assert.throws(() => normalizeLedger('x', { nowMs: NOW }), LedgerError);
});

test('pickCard：最快过期优先，没有过期时间的排最后，同期按卡号', () => {
  const snapshot = normalizeLedger(
    makeLedger(NOW, {
      cards: [
        usableCard(NOW, { cardId: 'b', expireTimeMs: null }),
        usableCard(NOW, { cardId: 'z', expireTimeMs: NOW + 5 * DAY }),
        usableCard(NOW, { cardId: 'a', expireTimeMs: NOW + 5 * DAY }),
        usableCard(NOW, { cardId: 'used', usedAtMs: NOW }),
      ],
    }),
    { nowMs: NOW },
  );
  assert.equal(pickCard(snapshot).cardId, 'a');
  const onlyNoExpiry = normalizeLedger(makeLedger(NOW, { cards: [usableCard(NOW, { cardId: 'b', expireTimeMs: null })] }), { nowMs: NOW });
  assert.equal(pickCard(onlyNoExpiry).cardId, 'b');
  const none = normalizeLedger(makeLedger(NOW, { cards: [] }), { nowMs: NOW });
  assert.equal(pickCard(none), null);
});

test('sanitizeLedger：丢掉旧的 quota 块与未知字段，类型归一', () => {
  const next = sanitizeLedger(
    {
      schemaVersion: 99,
      updatedAtMs: 'not-a-number',
      quota: { fiveHour: { usedPercent: 10 } },
      cards: [{ id: 'legacy', label: 1, sourceType: 'RESET_CARD', outBizNo: 'BIZ', expireTimeMs: '123', usedAtMs: null }],
      credits: [{ source: '活动', granted: '10', used: 2, balance: 8 }],
      extra: true,
    },
    NOW,
  );
  assert.equal(next.schemaVersion, LEDGER_SCHEMA_VERSION);
  assert.equal(next.updatedAtMs, NOW);
  assert.equal('quota' in next, false);
  assert.equal('extra' in next, false);
  assert.equal(next.cards[0].cardId, 'legacy');
  assert.equal(next.cards[0].label, '1');
  assert.equal(next.cards[0].expireTimeMs, 123);
  assert.equal(next.credits[0].label, 'credit_0');
  assert.equal(next.credits[0].granted, 10);
});

test('validateLedgerInput：形状不对直接报错', () => {
  assert.equal(validateLedgerInput({ cards: [], credits: [] }), true);
  assert.throws(() => validateLedgerInput(null), LedgerError);
  assert.throws(() => validateLedgerInput([]), LedgerError);
  assert.throws(() => validateLedgerInput({ cards: {} }), LedgerError);
  assert.throws(() => validateLedgerInput({ credits: [1] }), LedgerError);
});

test('emptyLedger / cardBlocker / creditUsable 的口径', () => {
  assert.deepEqual(emptyLedger(NOW), { schemaVersion: 1, updatedAtMs: NOW, cards: [], credits: [] });
  assert.equal(cardBlocker({ outBizNo: 'B', sourceType: 'T', usedAtMs: null, expireTimeMs: null }, NOW), null);
  assert.equal(creditUsable({ balance: 0, expireTimeMs: null }, NOW), false);
  assert.equal(creditUsable({ balance: 5, expireTimeMs: null }, NOW), true);
  assert.equal(creditUsable({ balance: 5, expireTimeMs: NOW - 1 }, NOW), false);
});
