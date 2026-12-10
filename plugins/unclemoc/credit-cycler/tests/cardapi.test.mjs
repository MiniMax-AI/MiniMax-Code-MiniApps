import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NOW, UPSTREAM_CARD, fakeCardClient, makeConfig, makeLedger, makeWorkspace, quotaPayload } from './helpers.mjs';

const LIVE = makeConfig({ dryRun: false, resetMode: 'auto', cardApiEnabled: true });
const LOW_WATER = quotaPayload({ weekly: 3 });

test('账本里没卡时：先从官方同步，并补齐核销需要的两个字段', async () => {
  const cardClient = fakeCardClient();
  const ws = makeWorkspace({ config: LIVE, ledger: makeLedger(NOW, { cards: [] }), quota: LOW_WATER, cardClient });
  await ws.service.sweep({ source: 'test' });
  const ledger = JSON.parse(readFileSync(ws.files.ledger, 'utf8'));
  assert.equal(ledger.cards.length, 1);
  assert.equal(ledger.cards[0].cardId, '732126');
  assert.equal(ledger.cards[0].sourceType, 'mcode_signin');
  assert.equal(ledger.cards[0].outBizNo, '2129043014943785427:group:1');
});

test('自动模式 + 演练关闭：走内置通道核销最早到期的那张卡', async () => {
  const cardClient = fakeCardClient();
  const ws = makeWorkspace({ config: LIVE, ledger: makeLedger(NOW, { cards: [] }), quota: LOW_WATER, cardClient });
  await ws.service.armAutoSpend();
  const report = await ws.service.sweep({ source: 'test' });
  assert.equal(report.reset.triggered, true);
  assert.equal(report.reset.ok, true);
  assert.equal(report.reset.cardId, '732126');
  assert.equal(cardClient.calls.use.length, 1);
  assert.equal(ws.calls.length, 0, '内置通道可用时不该再走执行器命令');
  const ledger = JSON.parse(readFileSync(ws.files.ledger, 'utf8'));
  assert.ok(ledger.cards[0].usedAtMs, '核销后要把卡标成已用');
});

test('演练模式开着：只写日志，不核销', async () => {
  const cardClient = fakeCardClient();
  const ws = makeWorkspace({
    config: makeConfig({ dryRun: true, resetMode: 'auto', cardApiEnabled: true }),
    ledger: makeLedger(NOW, { cards: [] }),
    quota: LOW_WATER,
    cardClient,
  });
  await ws.service.armAutoSpend();
  await ws.service.setConfig({ dryRun: true });
  const report = await ws.service.sweep({ source: 'test' });
  assert.equal(report.reset.dryRun, true);
  assert.equal(cardClient.calls.use.length, 0);
  assert.equal(ws.calls.length, 0);
});

test('宿主通道未允许：完全不碰官方接口', async () => {
  const cardClient = fakeCardClient();
  const ws = makeWorkspace({
    config: makeConfig({ dryRun: false, resetMode: 'auto', cardApiEnabled: false }),
    ledger: makeLedger(NOW, { cards: [] }),
    quota: LOW_WATER,
    cardClient,
  });
  const report = await ws.service.sweep({ source: 'test' });
  assert.equal(cardClient.calls.list, 0);
  assert.equal(report.reset.triggered, false);
});

test('人工确认：点确认后走内置通道核销', async () => {
  const cardClient = fakeCardClient();
  const ws = makeWorkspace({
    config: makeConfig({ dryRun: false, resetMode: 'manual', cardApiEnabled: true }),
    ledger: makeLedger(NOW, { cards: [] }),
    quota: LOW_WATER,
    cardClient,
  });
  await ws.service.sweep({ source: 'test' });
  assert.ok(ws.service.status().pendingReset, '应该生成待确认单');
  const result = await ws.service.approveReset();
  assert.equal(result.ok, true);
  assert.equal(cardClient.calls.use.length, 1);
});

test('上游说卡早已用掉：记失败，并把卡标成已核销（不再重复挑它）', async () => {
  const cardClient = fakeCardClient({
    use: { ok: false, code: 'CARD_USE_REFUSED', status: 'already-used', outcome: 'REPLAYED', error: '上游判定：REPLAYED' },
  });
  const ws = makeWorkspace({ config: LIVE, ledger: makeLedger(NOW, { cards: [] }), quota: LOW_WATER, cardClient });
  await ws.service.armAutoSpend();
  const report = await ws.service.sweep({ source: 'test' });
  assert.equal(report.reset.ok, false);
  assert.equal(report.reset.code, 'CARD_USE_REFUSED');
  const ledger = JSON.parse(readFileSync(ws.files.ledger, 'utf8'));
  assert.ok(ledger.cards[0].usedAtMs, '上游说用掉了，就别再当它可用');
});

test('宿主通道未允许：面板也读不到官方卡', async () => {
  const cardClient = fakeCardClient();
  const ws = makeWorkspace({ config: makeConfig({ cardApiEnabled: false }), ledger: makeLedger(NOW, { cards: [] }), cardClient });
  const listed = await ws.service.listUpstreamCards();
  assert.equal(listed.ok, false);
  assert.equal(listed.code, 'CARD_API_DISABLED');
  assert.equal(cardClient.calls.list, 0, '没允许就不该去问官方');
});

test('宿主通道已允许：面板能列出官方卡', async () => {
  const cardClient = fakeCardClient();
  const ws = makeWorkspace({ config: makeConfig({ cardApiEnabled: true }), ledger: makeLedger(NOW, { cards: [] }), cardClient });
  const listed = await ws.service.listUpstreamCards();
  assert.equal(listed.ok, true);
  assert.equal(listed.cards.length, 1);
  assert.equal(listed.cards[0].cardId, '732126');
});

test('额度还够：不会去核销', async () => {
  const cardClient = fakeCardClient();
  const ws = makeWorkspace({
    config: LIVE,
    ledger: makeLedger(NOW, { cards: [] }),
    quota: quotaPayload({ weekly: 80 }),
    cardClient,
  });
  const report = await ws.service.sweep({ source: 'test' });
  assert.equal(report.reset.triggered, false);
  assert.equal(cardClient.calls.use.length, 0);
});
