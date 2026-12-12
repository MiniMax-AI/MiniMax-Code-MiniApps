import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CARD_OUTCOME,
  createResetCardClient,
  mapCardOutcome,
  parseResetCards,
} from '../miniapp/node/lib/resetcard.mjs';

const LIST_BODY = {
  cards: [
    {
      card_id: '732126',
      source_type: 'mcode_signin',
      out_biz_no: '2129043014943785427:group:1',
      expire_time: 1797004800000,
      create_time: 1796918400000,
      extra: '',
    },
    {
      card_id: '984609',
      source_type: 'mcode_inner_privilege',
      out_biz_no: '55eea2f8:group:1',
      expire_time: 1797830629481,
      extra: 'MCode 全员重置卡发放',
    },
  ],
  total: 2,
};

const LEASE = { lease: async () => ({ ok: true, accessToken: 'mmoat_test' }) };

test('parseResetCards：上游的 snake_case 字段归一化成插件自己的形状', () => {
  const parsed = parseResetCards(LIST_BODY, 1796890000000);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.cards.length, 2);
  assert.equal(parsed.cards[0].cardId, '732126');
  assert.equal(parsed.cards[0].sourceType, 'mcode_signin');
  assert.equal(parsed.cards[0].outBizNo, '2129043014943785427:group:1');
  assert.equal(parsed.cards[0].expireTimeMs, 1797004800000);
  assert.equal(parsed.cards[0].usable, true);
  assert.equal(parsed.cards[1].label, 'MCode 全员重置卡发放');
});

test('parseResetCards：base_resp 不为 0 就是失败，不当成「没有卡」', () => {
  const parsed = parseResetCards({ base_resp: { status_code: 1004, status_msg: 'not login' } });
  assert.equal(parsed.ok, false);
  assert.match(parsed.error, /not login/u);
});

test('mapCardOutcome：上游的结果词映射成自己的口径', () => {
  assert.equal(mapCardOutcome('SUCCESS'), CARD_OUTCOME.SPENT);
  assert.equal(mapCardOutcome('REPLAYED'), CARD_OUTCOME.ALREADY_USED);
  assert.equal(mapCardOutcome('EXPIRED'), CARD_OUTCOME.EXPIRED);
  assert.equal(mapCardOutcome('NOT_FOUND'), CARD_OUTCOME.NOT_FOUND);
  assert.equal(mapCardOutcome('LOCK_BUSY'), CARD_OUTCOME.LOCKED);
  assert.equal(mapCardOutcome('RETRYABLE_FAIL'), CARD_OUTCOME.RETRYABLE);
  assert.equal(mapCardOutcome('WHAT_IS_THIS'), CARD_OUTCOME.REFUSED);
  assert.equal(mapCardOutcome(undefined), CARD_OUTCOME.REFUSED);
});

test('listCards：带 Bearer 请求开放平台；第一个站点空列表才换下一个', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    if (url.includes('www.minimaxi.com')) return { ok: true, status: 200, json: async () => ({ cards: [], total: 0 }) };
    return { ok: true, status: 200, json: async () => LIST_BODY };
  };
  const client = createResetCardClient({ leaseClient: LEASE, fetchImpl, nowMs: () => 1796890000000 });
  const listed = await client.listCards();
  assert.equal(listed.ok, true);
  assert.equal(listed.region, 'en');
  assert.equal(listed.cards.length, 2);
  assert.equal(seen[0].init.headers.authorization, 'Bearer mmoat_test');
  assert.match(seen[0].url, /reset_card\/list\?page=1&size=20$/u);
});

test('useCard：请求体就是 (source_type, out_biz_no) 这一对', async () => {
  let captured = null;
  const fetchImpl = async (url, init) => {
    captured = { url, init };
    return { ok: true, status: 200, json: async () => ({ outcome: 'SUCCESS', base_resp: { status_code: 0 } }) };
  };
  const client = createResetCardClient({ leaseClient: LEASE, fetchImpl });
  const result = await client.useCard({ card: { sourceType: 'mcode_signin', outBizNo: 'biz-1' }, region: 'cn' });
  assert.equal(result.ok, true);
  assert.equal(result.status, CARD_OUTCOME.SPENT);
  assert.deepEqual(JSON.parse(captured.init.body), { source_type: 'mcode_signin', out_biz_no: 'biz-1' });
  assert.match(captured.url, /reset_card\/use\?business=Agent&device_platform=desktop$/u);
  assert.equal(captured.init.method, 'POST');
});

test('useCard：上游说卡早已用掉，不算核销成功', async () => {
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ outcome: 'REPLAYED', base_resp: { status_code: 0 } }),
  });
  const client = createResetCardClient({ leaseClient: LEASE, fetchImpl });
  const result = await client.useCard({ card: { sourceType: 'mcode_signin', outBizNo: 'biz-1' }, region: 'cn' });
  assert.equal(result.ok, false);
  assert.equal(result.status, CARD_OUTCOME.ALREADY_USED);
});

test('拿不到令牌：如实报错，不假装账号里没有卡', async () => {
  const client = createResetCardClient({
    leaseClient: { lease: async () => ({ ok: false, code: 'AUTH_REQUIRED', detail: '宿主未登录' }) },
    fetchImpl: async () => {
      throw new Error('不该发请求');
    },
  });
  const listed = await client.listCards();
  assert.equal(listed.ok, false);
  assert.equal(listed.code, 'AUTH_REQUIRED');
});
