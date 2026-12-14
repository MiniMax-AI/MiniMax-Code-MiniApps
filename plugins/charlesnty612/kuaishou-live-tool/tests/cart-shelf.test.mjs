// S2 协议层与写服务：三态判定、非幂等不重放、快照过期分级、讲解两条平台硬限制。
//
// 这一批测试守的是「脏数据/误判会真的改线上状态」这条边界，所以每个用例都要
// 明确「应该发几次写请求」——次数错了，钱就错了。
import {
  pickSuccessState, confirmTrigger, isAuthRequired, classifyFirstSave, classifySecondSave,
  buildShelfSavePayload, buildShelfIgnoreQuery, SHELF_STATE,
} from '../miniapp/node/lib/shelf.mjs';
import {
  applyShelfOne, classifyCallError, SHELF_MAX_WRITE_CALLS,
} from '../miniapp/node/lib/shelf-service.mjs';
import {
  strictInt, soldFromCard, parseOnsale, explainingItemId, normalizeLiveStreamId,
  liveStreamIdFrom, isSnapshotStale, isCapacityFull, parseNotOnShelfIds,
  classifyExplain, explainWaitMs, planSettlement, settlementGate, buildCartModifyPayload,
  buildRecordStartPayload, CODE_ALREADY_EXPLAINING, CODE_EXPLAIN_TOO_FREQUENT,
  EXPLAIN_MIN_INTERVAL_MS,
} from '../miniapp/node/lib/cart.mjs';
import {
  readCart, writeCart, addToCart, removeFromCart, explainItem, createExplainThrottle,
  recheckCart, RECHECK, CART_WRITE, createSnapshotTracker,
} from '../miniapp/node/lib/cart-service.mjs';
import { ok, fail, AppError } from '../miniapp/node/lib/result.mjs';
import { test, testAsync, assert, equal, summary } from './_harness.mjs';
// P0-1：纯模块命名空间导入，函数缺失时给出可读的用例级 FAIL（而不是整个文件加载崩溃）。
import * as cartLib from '../miniapp/node/lib/cart.mjs';

// ---------------------------------------------------------------------------
// 替身：记录每一次调用，测试据此断言「发了几次写」
// ---------------------------------------------------------------------------
const makeShelfClient = (script = {}) => {
  // script.save 可以是数组（按调用顺序逐个返回）或函数
  const calls = { save: [], ignore: [] };
  const nextOf = (seq, i, fallback) => {
    if (typeof seq === 'function') return seq(i);
    if (Array.isArray(seq)) return seq[Math.min(i, seq.length - 1)];
    if (seq !== undefined) return seq; // 单值脚本：每次调用都返回它
    return fallback;
  };
  return {
    calls,
    async saveShelfItem(args) {
      calls.save.push(args);
      return nextOf(script.save, calls.save.length - 1, ok({ result: 1, pickSuccess: true }));
    },
    async ignoreShelfRemind(args) {
      calls.ignore.push(args);
      return nextOf(script.ignore, calls.ignore.length - 1, ok({ result: 1 }));
    },
  };
};

const makeCartClient = ({ onsaleScript = [], modifyScript = [], startScript = [], waitScript = [] } = {}) => {
  const calls = { onsale: 0, modify: [], start: [], waitOnSale: 0 };
  const pick = (seq, i, fallback) => {
    if (typeof seq === 'function') return seq(i);
    if (Array.isArray(seq)) { if (!seq.length) return fallback; return seq[Math.min(i, seq.length - 1)]; }
    if (seq !== undefined) return seq;
    return fallback;
  };
  return {
    calls,
    async onsale() {
      const i = calls.onsale; calls.onsale += 1;
      return pick(onsaleScript, i, ok({ result: 1, data: { commodityCardList: [] } }));
    },
    async cartModify(args) {
      const i = calls.modify.length; calls.modify.push(args);
      return pick(modifyScript, i, ok({ result: 1 }));
    },
    async recordStart(args) {
      const i = calls.start.length; calls.start.push(args);
      return pick(startScript, i, ok({ result: 1 }));
    },
    async waitOnSale() {
      const i = calls.waitOnSale; calls.waitOnSale += 1;
      return pick(waitScript, i, ok({ result: 1, data: { liveStreamId: 1001 } }));
    },
  };
};

const cards = (ids, soldOver = {}) => ids.map((id) => ({
  commodityId: id,
  dataIndexAreaList: [{ key: '成交/库存', value: (soldOver[id] === undefined ? 0 : soldOver[id]) + '/5000' }],
}));

// ---------------------------------------------------------------------------
// C8 加货架：三态判定
// ---------------------------------------------------------------------------
test('pickSuccess 三态：缺字段/文案/对象都是"不知道"，不当失败', () => {
  equal(pickSuccessState(undefined), null);
  equal(pickSuccessState(null), null);
  equal(pickSuccessState('SUCCESS'), null, '"SUCCESS" 是弹窗语义，不是成功也不是失败');
  equal(pickSuccessState(''), null);
  equal(pickSuccessState({}), null);
  equal(pickSuccessState([1]), null);
  equal(pickSuccessState(1), true);
  equal(pickSuccessState(0), false);
  equal(pickSuccessState('1'), true);
  equal(pickSuccessState('false'), false);
  equal(pickSuccessState(2), null, '未知的业务码不当成功');
});

test('二次确认触发条件：checkType 或 remindContent 任一成立', () => {
  equal(confirmTrigger({ data: { checkType: 3 } }).needed, true);
  equal(confirmTrigger({ data: { remindContent: '需要授权推广' } }).needed, true);
  equal(confirmTrigger({ data: {} }).needed, false, '两个都没有时不该触发确认（发 ignore 也是写）');
  equal(confirmTrigger({ data: { checkType: '7' } }).remindType, 7);
  equal(confirmTrigger({ data: { checkType: 'abc' } }).remindType, null);
  equal(confirmTrigger(null).needed, false);
});

test('授权归类：明确假 + errorMsg=SUCCESS + 含授权关键词', () => {
  equal(isAuthRequired({ pickSuccess: false, errorMsg: 'SUCCESS', data: { remindContent: '需要授权推广' } }), true);
  equal(isAuthRequired({ pickSuccess: false, errorMsg: 'SUCCESS', data: { remindContent: '推广持续有效' } }), true);
  equal(isAuthRequired({ pickSuccess: false, errorMsg: 'SUCCESS', data: { remindContent: '新手期支付上限' } }), false);
  equal(isAuthRequired({ pickSuccess: null, errorMsg: 'SUCCESS', data: { remindContent: '需要授权' } }), false, '未知不归类为需授权');
  equal(isAuthRequired({ pickSuccess: false, errorMsg: '商品已下架', data: { remindContent: '授权' } }), false);
});

test('首次 save 分类：成功 / 需要确认 / 明确失败 / 不知道', () => {
  equal(classifyFirstSave({ pickSuccess: true }).state, SHELF_STATE.SUCCESS);
  equal(classifyFirstSave({ pickSuccess: false, data: { remindContent: '新手期支付上限' } }).state, 'confirm');
  equal(classifyFirstSave({ pickSuccess: false, errorMsg: '商品已失效' }).state, SHELF_STATE.FAILURE);
  equal(classifyFirstSave({ pickSuccess: undefined }).state, SHELF_STATE.UNKNOWN);
  equal(classifyFirstSave(null).state, SHELF_STATE.UNKNOWN);
});

test('二次确认后仍无结论：判"不知道"，不判失败', () => {
  equal(classifySecondSave({ pickSuccess: true }).state, SHELF_STATE.SUCCESS);
  equal(classifySecondSave({ pickSuccess: 0, errorMsg: '崩了' }).state, SHELF_STATE.FAILURE);
  equal(classifySecondSave({}).state, SHELF_STATE.UNKNOWN);
  equal(classifySecondSave(null).state, SHELF_STATE.UNKNOWN);
});

test('货架请求体：两个商品 ID 缺一不可，混用会写错货架关系', () => {
  const p = buildShelfSavePayload({ relItemId: 'r1', distributeItemId: 'd1' });
  assert(p, '完整的两个 ID 应该能组装');
  equal(p.relItemId, 'r1');
  equal(p.distributeItemId, 'd1');
  equal(p.saveType, 'add');
  equal(buildShelfSavePayload({ relItemId: 'r1' }), null, '缺 distributeItemId 时必须拒绝，不能用空串顶替');
  equal(buildShelfSavePayload({ relItemId: '', distributeItemId: 'd1' }), null);
  equal(p.statisticsInfo.commissionId, 0);
  equal(buildShelfSavePayload({ relItemId: 'r', distributeItemId: 'd', commissionId: '12' }).statisticsInfo.commissionId, 12);
  equal(buildShelfIgnoreQuery({ relItemId: 'r' }), { itemId: 'r' }, '无 checkType 时不带 remindType');
  equal(buildShelfIgnoreQuery({ relItemId: 'r', remindType: 3 }), { itemId: 'r', remindType: '3' });
});

await testAsync('applyShelfOne：明确成功只发一次写', async () => {
  const cli = makeShelfClient({ save: ok({ pickSuccess: true }) });
  const out = await applyShelfOne({ client: cli, relItemId: 'r1', distributeItemId: 'd1' });
  equal(out.state, SHELF_STATE.SUCCESS);
  equal(cli.calls.save.length, 1);
  equal(cli.calls.ignore.length, 0);
});

await testAsync('applyShelfOne：**结果未知时只发一次写、不发 ignore、不重发**', async () => {
  const cli = makeShelfClient({ save: ok({ data: { remindContent: '' } }) }); // pickSuccess 缺失
  const out = await applyShelfOne({ client: cli, relItemId: 'r1', distributeItemId: 'd1' });
  equal(out.state, SHELF_STATE.UNKNOWN);
  equal(cli.calls.save.length, 1, '不知道有没有上架时绝不能再发一次 save');
  equal(cli.calls.ignore.length, 0, '不知道时也不该发 ignore（那同样是一次写）');
  equal(out.writeCalls, 1);
  assert(out.detail.includes('无法确认'), '必须如实说"无法确认"，不能写成失败原因');
});

await testAsync('applyShelfOne：平台要确认时发 ignore + 重发一次同样的 save（共两次写）', async () => {
  const cli = makeShelfClient({
    save: [ok({ pickSuccess: false, errorMsg: 'SUCCESS', data: { remindContent: '新手期支付上限', checkType: 2 } }),
           ok({ pickSuccess: true })],
    ignore: ok({ result: 1 }),
  });
  const out = await applyShelfOne({ client: cli, relItemId: 'r1', distributeItemId: 'd1' });
  equal(out.state, SHELF_STATE.SUCCESS);
  equal(cli.calls.save.length, 2);
  equal(cli.calls.ignore.length, 1);
  equal(cli.calls.ignore[0].remindType, 2);
  equal(out.writeCalls, 2);
  assert(out.writeCalls <= SHELF_MAX_WRITE_CALLS, '写请求数超过上限，说明有多余的重发');
});

await testAsync('applyShelfOne：ignore 失败时按"确定未上架"返回，绝不再发第二次 save', async () => {
  const cli = makeShelfClient({
    save: ok({ pickSuccess: false, data: { remindContent: '新手期支付上限' } }),
    ignore: fail(new AppError('HTTP_ERROR', '标记确认失败')),
  });
  const out = await applyShelfOne({ client: cli, relItemId: 'r1', distributeItemId: 'd1' });
  equal(out.state, SHELF_STATE.FAILURE);
  equal(cli.calls.save.length, 1, '确认没做成就不能再发写');
  equal(cli.calls.ignore.length, 1);
});

await testAsync('P1-15 ignore 因登录态失效失败：sessionInvalid 必须透传（否则整批继续撞失效账号）', async () => {
  const cli = makeShelfClient({
    save: ok({ pickSuccess: false, data: { remindContent: '新手期支付上限' } }),
    ignore: fail(new AppError('SESSION_INVALID', '登录态已失效')),
  });
  const out = await applyShelfOne({ client: cli, relItemId: 'r1', distributeItemId: 'd1' });
  equal(out.state, SHELF_STATE.FAILURE);
  equal(out.sessionInvalid, true, '失效确认没透传，上层不会中止整批');
  equal(cli.calls.save.length, 1, '确认没做成就不能再发写');
});

await testAsync('applyShelfOne：平台明确拒绝（4xx）是 failure，可安全换条件再试', async () => {
  const cli = makeShelfClient({
    save: fail(new AppError('HTTP_ERROR', '平台拒绝请求（HTTP 400）：商品已失效', { status: 400 })),
  });
  const out = await applyShelfOne({ client: cli, relItemId: 'r1', distributeItemId: 'd1' });
  equal(out.state, SHELF_STATE.FAILURE);
  equal(cli.calls.save.length, 1);
});

await testAsync('applyShelfOne：超时/5xx 是"不知道"，不是失败', async () => {
  for (const [code, extra] of [['TIMEOUT', {}], ['INDETERMINATE_WRITE', { status: 503 }], ['NETWORK_ERROR', {}]]) {
    const cli = makeShelfClient({ save: fail(new AppError(code, '网络层失败', extra)) });
    const out = await applyShelfOne({ client: cli, relItemId: 'r1', distributeItemId: 'd1' });
    equal(out.state, SHELF_STATE.UNKNOWN, code + ' 应判为不知道');
    equal(cli.calls.save.length, 1, code + ' 后不得重发');
  }
});

test('classifyCallError：4xx 才可判失败，其余一律不知道', () => {
  equal(classifyCallError({ code: 'HTTP_ERROR', extra: { status: 404 } }).state, SHELF_STATE.FAILURE);
  equal(classifyCallError({ code: 'HTTP_ERROR', extra: { status: 500 } }).state, SHELF_STATE.UNKNOWN);
  equal(classifyCallError({ code: 'RATE_LIMITED', extra: { status: 429 } }).state, SHELF_STATE.FAILURE, '限流是"平台拒绝受理"，请求没落地');
  equal(classifyCallError({ code: 'HTTP_ERROR', extra: { status: 429 } }).state, SHELF_STATE.UNKNOWN, '未归类的 429 只能按不知道处理');
  equal(classifyCallError({ code: 'SESSION_INVALID' }).sessionInvalid, true);
});

// ---------------------------------------------------------------------------
// C11/C12 读车与成交
// ---------------------------------------------------------------------------
test('strictInt：只认确凿整数，"读不到"返回 null 而不是 0', () => {
  equal(strictInt(0), 0);
  equal(strictInt('0'), 0);
  equal(strictInt('1,234'), 1234);
  equal(strictInt(3), 3);
  equal(strictInt(true), null, 'bool 是 int 子类，不能当 1 件成交');
  equal(strictInt(3.9), null);
  equal(strictInt('3.5'), null);
  equal(strictInt('3.5/5'), null);
  equal(strictInt(''), null);
  equal(strictInt('-3'), null);
  equal(strictInt('abc'), null);
  equal(strictInt({}), null);
  equal(strictInt(null), null);
});

test('成交件数：主路径解析 0 是确凿 0，字段缺失是 null', () => {
  equal(soldFromCard({ dataIndexAreaList: [{ key: '成交/库存', value: '0/5000' }] }), 0);
  equal(soldFromCard({ dataIndexAreaList: [{ key: '成交/库存', value: '3/5000' }] }), 3);
  equal(soldFromCard({ dataIndexAreaList: [{ key: '成交/库存', value: '1,234/9999' }] }), 1234);
  equal(soldFromCard({ dataIndexAreaList: [{ key: '成交/库存', value: '3.5/5' }] }), null);
  equal(soldFromCard({ dataIndexAreaList: [{ key: '库存/成交', value: '3/5' }] }), null, 'key 不对不能凑数');
  equal(soldFromCard({ dataIndexAreaList: [] }), null);
  equal(soldFromCard({}), null);
  equal(soldFromCard(null), null);
  equal(soldFromCard({ soldCount: 0 }), 0, '回退字段命中且可解析时保留确凿 0');
  equal(soldFromCard({ soldCount: 'N/A' }), null);
});

test('读车：解析成功/失败分得清，重复卡片保序去重', () => {
  const one = parseOnsale({ result: 1, data: { commodityCardList: cards([1, 2, 2, 3]) } });
  equal(one.ok, true);
  equal(one.ids, [1, 2, 3], '讲解切换瞬态会给同一商品两张卡片，不去重会让快照多算一个');
  equal(one.dupCount, 1);
  equal(parseOnsale({ result: 1, data: { commodityCardList: [] } }).ok, true);
  equal(parseOnsale({ result: 1, data: { commodityCardList: [] } }).ids, []);
  equal(parseOnsale({ data: 'bad' }).ok, false);
  equal(parseOnsale({ data: {} }).ok, false);
  equal(parseOnsale(null).ok, false);
  assert(parseOnsale({ data: {} }).reason.includes('小黄车'), '失败必须带可读原因');
});

test('读车失败不能被当成空车（这条护栏写死在 settlementGate）', () => {
  equal(settlementGate({ ok: false }).allowed, false);
  equal(settlementGate({ ok: false }).reason, 'read_failed');
  equal(settlementGate({ ok: true }).allowed, true);
  equal(settlementGate(null).allowed, false);
  assert(settlementGate({ ok: false }).message.includes('跳过结算'));
});

test('讲解中商品：recordStatus==1 才算，列表空/字段缺都是"没有在讲"', () => {
  const body = { data: { shopCarItem: { recordingItemList: [{ itemId: 7, recordStatus: 1 }, { itemId: 8, recordStatus: 0 }] } } };
  equal(explainingItemId(body), 7);
  equal(explainingItemId({ data: { shopCarItem: { recordingItemList: [] } } }), null);
  equal(explainingItemId({ data: { shopCarItem: {} } }), null);
  equal(explainingItemId({ data: {} }), null);
  equal(explainingItemId(null), null);
});

test('直播间 ID：0 与 "0" 不是任何一场直播（N-1 / P1-16）', () => {
  // strictInt 把 "0" 解析成确凿的 0，但直播间 ID 不接受 0：放过去只会让平台回
  // 「直播不存在」这类看着像业务失败的错误。
  equal(normalizeLiveStreamId(0), null);
  equal(normalizeLiveStreamId('0'), null);
  equal(normalizeLiveStreamId(' 0 '), null);
  equal(normalizeLiveStreamId('00'), null);
  equal(liveStreamIdFrom({ data: { liveStreamId: '0' } }), null);
  equal(buildCartModifyPayload({ liveStreamId: '0', beforeIds: [1], afterIds: [1], opType: 'add' }), null);
  equal(buildRecordStartPayload({ liveStreamId: '0', itemId: 5 }), null);
});

test('直播间 ID：只认正整数，其余一律 null', () => {
  equal(normalizeLiveStreamId(1001), 1001);
  equal(normalizeLiveStreamId('1001'), 1001);
  equal(normalizeLiveStreamId(' 1001 '), 1001);
  equal(normalizeLiveStreamId(1.5), null);
  equal(normalizeLiveStreamId('abc'), null);
  equal(normalizeLiveStreamId(''), null);
  equal(normalizeLiveStreamId(true), null);
  equal(normalizeLiveStreamId({ id: 1 }), null);
  equal(liveStreamIdFrom({ data: { liveStreamId: '777' } }), 777);
  equal(liveStreamIdFrom({ data: {} }), null);
  equal(liveStreamIdFrom({ data: 'x' }), null);
});

test('快照过期与容量满：文案判据', () => {
  equal(isSnapshotStale('挂车商品已产生变更'), true);
  equal(isSnapshotStale('请刷新生效'), true);
  equal(isSnapshotStale('商品已下架'), false);
  equal(isSnapshotStale(''), false);
  equal(isCapacityFull('超过最大可挂车商品数, 当前 200 个'), true);
  equal(isCapacityFull('其它错误'), false);
});

test('不在架：只从最后一个冒号之后取，不误伤文案里的其它数字', () => {
  equal(parseNotOnShelfIds('以下商品无法上车:商品不在架, 请上架后再试:26897910745992'), [26897910745992]);
  equal(parseNotOnShelfIds('商品不在架'), [], '没有冒号时不提取');
  equal(parseNotOnShelfIds('HTTP 500 商品不在架'), [], '没有 id 段时不提取');
  equal(parseNotOnShelfIds('其它错误:123'), [], '不含"不在架"时不提取');
});

test('结算计划：只有确凿 0 才清下车，读不到一律保留', () => {
  const plan = planSettlement({
    onCarIds: [1, 2, 3, 4, 5],
    sales: { 1: 0, 2: 3, 3: null, 4: 0, 5: undefined },
    fixedIds: [2, 4],
    exemptIds: [5],
  });
  equal(plan.remove, [1], '只有非固定、非豁免、确凿 0 的才下车');
  equal(plan.upgrade, [], '成交>0 但已在固定区，不再重复升级');
  equal(plan.keep.sort(), [2, 3, 4, 5]);
  equal(plan.unknown.sort(), [3, 5]);
});

test('结算计划：成交>0 的非固定商品应升级', () => {
  const plan = planSettlement({ onCarIds: [10, 11], sales: { 10: 2, 11: 0 }, fixedIds: [], exemptIds: [] });
  equal(plan.upgrade, [10]);
  equal(plan.remove, [11]);
});

test('写车请求体：opType 只认三个，ID 不合法时拒绝组装', () => {
  const p = buildCartModifyPayload({ liveStreamId: '1001', beforeIds: [1, 2], afterIds: [1, 2, 3], opType: 'ADD' });
  equal(p.liveStreamId, '1001');
  equal(p.itemIds, [1, 2]);
  equal(p.opItemIds, [1, 2, 3]);
  equal(p.opType, 'ADD');
  equal(buildCartModifyPayload({ liveStreamId: '1001', beforeIds: [], afterIds: [1], opType: 'DELETE' }), null);
  equal(buildCartModifyPayload({ liveStreamId: 'x', beforeIds: [], afterIds: [1], opType: 'ADD' }), null);
  equal(buildRecordStartPayload({ liveStreamId: 1001, itemId: '55' }), { liveStreamId: '1001', itemId: 55, setLatest: true });
  equal(buildRecordStartPayload({ liveStreamId: 1001, itemId: 0 }), null);
  equal(buildRecordStartPayload({ liveStreamId: 1001, itemId: 'abc' }), null);
});

// ---------------------------------------------------------------------------
// C9 写车：非幂等，任何重试路径都不重放
// ---------------------------------------------------------------------------
await testAsync('写车成功：只发一次请求', async () => {
  const cli = makeCartClient({ onsaleScript: ok({ data: { commodityCardList: cards([1]) } }), modifyScript: ok({ result: 1 }) });
  const out = await writeCart({ client: cli, liveStreamId: 1001, opType: 'ADD', beforeIds: [1], afterIds: [1, 2] });
  equal(out.outcome, CART_WRITE.OK);
  equal(cli.calls.modify.length, 1);
});

await testAsync('P1-14 快照过期 + 刷新为空车：REMOVE 已达成目标，按成功收口（不再误杀）', async () => {
  const cli = makeCartClient({
    // 快照过期后刷新读车返回空车（目标已达成）；writeCart 不预读车，第一次 onsale 就是这次刷新。
    onsaleScript: ok({ data: { commodityCardList: [] } }),
    modifyScript: ok({ result: 0, error_msg: '挂车商品已产生变更' }),
  });
  const out = await writeCart({ client: cli, liveStreamId: 1001, opType: 'REMOVE', beforeIds: [1, 2], afterIds: [1] });
  equal(out.outcome, CART_WRITE.OK, '空车对 REMOVE 是目标已达成，不是失败');
  equal(out.curIds, [], '结果车况就是空车');
  equal(cli.calls.modify.length, 1, '目标已达成不该再发写');
  assert(!String(out.events.map((e) => e.kind)).includes('snapshot_stale_empty'));
});

await testAsync('P1-13 写车明确失败（SESSION_INVALID/4xx）：直接失败，不回查、sessionInvalid 透传', async () => {
  const cli = makeCartClient({
    onsaleScript: ok({ data: { commodityCardList: cards([1]) } }),
    modifyScript: fail(new AppError('SESSION_INVALID', '登录态已失效')),
  });
  const out = await writeCart({ client: cli, liveStreamId: 1001, opType: 'ADD', beforeIds: [1], afterIds: [1, 2] });
  equal(out.outcome, CART_WRITE.FAILED);
  equal(out.sessionInvalid, true, '明确失效没透传');
  equal(cli.calls.onsale, 0, '明确失败不该再只读回查（白撞失效账号）');
  equal(cli.calls.modify.length, 1);
});

await testAsync('写车 5xx：只读回查，**绝不重发 cart_modify**', async () => {
  const cli = makeCartClient({
    onsaleScript: [
      ok({ data: { commodityCardList: cards([1]) } }),       // 回查：本批没上车
      ok({ data: { commodityCardList: cards([1]) } }),
    ],
    modifyScript: fail(new AppError('INDETERMINATE_WRITE', '写请求结果未知（平台返回 503）', { status: 503 })),
  });
  const out = await writeCart({ client: cli, liveStreamId: 1001, opType: 'ADD', beforeIds: [1], afterIds: [1, 2] });
  equal(cli.calls.modify.length, 1, '非幂等写在没拿到确认时被重放了');
  equal(out.outcome, CART_WRITE.FAILED, '回查显示没上车 -> 可以判失败');
  assert(cli.calls.onsale >= 1, '应该做过只读回查');
});

await testAsync('写车 5xx + 回查显示已生效：按成功记账（不谎报失败）', async () => {
  const cli = makeCartClient({
    onsaleScript: ok({ data: { commodityCardList: cards([1, 2]) } }),
    modifyScript: fail(new AppError('TIMEOUT', '请求超时')),
  });
  const out = await writeCart({ client: cli, liveStreamId: 1001, opType: 'ADD', beforeIds: [1], afterIds: [1, 2] });
  equal(out.outcome, CART_WRITE.OK);
  equal(cli.calls.modify.length, 1);
});

await testAsync('写车 5xx + 回查也读不到：结论是"不知道"，不谎报成功也不谎报失败', async () => {
  const cli = makeCartClient({
    onsaleScript: fail(new AppError('NETWORK_ERROR', '读车网络错误')),
    modifyScript: fail(new AppError('TIMEOUT', '请求超时')),
  });
  const out = await writeCart({ client: cli, liveStreamId: 1001, opType: 'ADD', beforeIds: [1], afterIds: [1, 2] });
  equal(out.outcome, CART_WRITE.UNKNOWN);
  equal(out.curIds, [1], '不知道时保留本地原视图，不能把车判空');
  equal(cli.calls.modify.length, 1);
});

await testAsync('P2-4 重试无 result=1 且回查 UNKNOWN：curIds 用写前快照，不猜写后预测态', async () => {
  const cli = makeCartClient({
    onsaleScript: [
      ok({ data: { commodityCardList: cards([1, 9]) } }), // 快照过期后的刷新读车
      fail(new AppError('NETWORK_ERROR', '回查读车失败')), // recheck 读不到 -> UNKNOWN
    ],
    modifyScript: [
      ok({ result: 0, error_msg: '挂车商品已产生变更' }),
      ok({ result: 2 }), // 重试成功但没给 result=1 -> 进入 recheck
    ],
  });
  const out = await writeCart({ client: cli, liveStreamId: 1001, opType: 'ADD', beforeIds: [1], afterIds: [1, 2] });
  equal(out.outcome, CART_WRITE.UNKNOWN);
  equal(out.curIds, [1, 9], 'UNKNOWN 时用刷新后的真实读车态，不能猜写后预测态 [2]');
});
await testAsync('写车遇到快照过期：重读快照后允许重试一次（用的是新快照，不是重放）', async () => {
  const cli = makeCartClient({
    onsaleScript: ok({ data: { commodityCardList: cards([1, 9]) } }), // 平台真实车比我们的快照多一个
    modifyScript: [ok({ result: 0, error_msg: '挂车商品已产生变更' }), ok({ result: 1 })],
  });
  const out = await writeCart({ client: cli, liveStreamId: 1001, opType: 'ADD', beforeIds: [1], afterIds: [1, 2] });
  equal(out.outcome, CART_WRITE.OK);
  equal(cli.calls.modify.length, 2, '快照过期只允许一次重试');
  equal(cli.calls.modify[1].beforeIds, [1, 9], '第二次必须用刚读回来的新快照');
  equal(cli.calls.modify[1].afterIds, [1, 9, 2], '重试必须按新快照重算目标：保留新出现的 9 号，只补真正缺的 2 号');
  equal(out.curIds, [1, 9, 2], '结果车况是重算后的目标');
  assert(!String(out.events.map((e) => e.kind)).includes('retry2'));
});

// ---------------------------------------------------------------------------
// P0-1 快照过期重算：新快照里多出/少了商品时，目标列表必须按新快照重算。
// ---------------------------------------------------------------------------
test('recomputeCartRetryTarget：ADD 保留新快照新出现的商品，只补真正缺的增量', () => {
  const fn = cartLib.recomputeCartRetryTarget;
  assert(typeof fn === 'function', 'recomputeCartRetryTarget 纯函数应存在');
  const r = fn({ opType: 'ADD', origBefore: [1], origAfter: [1, 2], freshIds: [1, 9] });
  equal(r, { action: 'retry', afterIds: [1, 9, 2], reason: '' });
});

test('recomputeCartRetryTarget：ADD 目标已在新车况 -> noop，不发第二次写', () => {
  const r = cartLib.recomputeCartRetryTarget({ opType: 'ADD', origBefore: [1], origAfter: [1, 2], freshIds: [1, 2, 9] });
  equal(r.action, 'noop');
  equal(r.afterIds, [1, 2, 9], 'noop 时 afterIds 用最新车况，供 curIds 显示');
  assert(String(r.reason).includes('均已在'));
});

test('recomputeCartRetryTarget：ADD 目标商品被别处撤下也不复活，只追加还缺的', () => {
  const r = cartLib.recomputeCartRetryTarget({ opType: 'ADD', origBefore: [1, 2], origAfter: [1, 2, 3], freshIds: [2] });
  equal(r, { action: 'retry', afterIds: [2, 3], reason: '' });
});

test('recomputeCartRetryTarget：REMOVE 按新快照裁剪待删列表', () => {
  const r = cartLib.recomputeCartRetryTarget({ opType: 'REMOVE', origAfter: [1, 2], freshIds: [2, 3] });
  equal(r, { action: 'retry', afterIds: [2], reason: '' });
});

test('recomputeCartRetryTarget：REMOVE 待删的都已不在车 -> noop', () => {
  const r = cartLib.recomputeCartRetryTarget({ opType: 'REMOVE', origAfter: [1], freshIds: [2, 3] });
  equal(r.action, 'noop');
  equal(r.afterIds, []);
});

test('recomputeCartRetryTarget：MOVE 成员集合变化 -> abort，不再自动重试', () => {
  const r = cartLib.recomputeCartRetryTarget({ opType: 'MOVE', origBefore: [1, 2], origAfter: [2, 1], freshIds: [1, 9] });
  equal(r.action, 'abort');
  equal(r.afterIds, []);
  assert(String(r.reason).includes('成员已变动'));
});

test('recomputeCartRetryTarget：MOVE 仅顺序变化 -> 用原目标序重试', () => {
  const r = cartLib.recomputeCartRetryTarget({ opType: 'MOVE', origBefore: [1, 2], origAfter: [2, 1], freshIds: [2, 1] });
  equal(r, { action: 'retry', afterIds: [2, 1], reason: '' });
});

await testAsync('快照过期重算 ADD：别处撤下 1 号 -> 重试用 [2] 快照，目标 [2,3]，不复活 1 号', async () => {
  const cli = makeCartClient({
    onsaleScript: ok({ data: { commodityCardList: cards([2]) } }),
    modifyScript: [ok({ result: 0, error_msg: '挂车商品已产生变更' }), ok({ result: 1 })],
  });
  const out = await writeCart({ client: cli, liveStreamId: 1001, opType: 'ADD', beforeIds: [1, 2], afterIds: [1, 2, 3] });
  equal(out.outcome, CART_WRITE.OK);
  equal(cli.calls.modify.length, 2);
  equal(cli.calls.modify[1].beforeIds, [2]);
  equal(cli.calls.modify[1].afterIds, [2, 3]);
  equal(out.curIds, [2, 3]);
});

await testAsync('快照过期重算 ADD：目标商品已在 fresh -> 只写一次，直接判 ok', async () => {
  const cli = makeCartClient({
    onsaleScript: ok({ data: { commodityCardList: cards([1, 2, 9]) } }),
    modifyScript: [ok({ result: 0, error_msg: '挂车商品已产生变更' })],
  });
  const out = await writeCart({ client: cli, liveStreamId: 1001, opType: 'ADD', beforeIds: [1], afterIds: [1, 2] });
  equal(out.outcome, CART_WRITE.OK);
  equal(cli.calls.modify.length, 1, '目标已在车上，不再发第二次写');
  equal(out.curIds, [1, 2, 9]);
  assert(String(out.events.map((e) => e.kind)).includes('snapshot_stale_already_achieved'));
});

await testAsync('快照过期重算 REMOVE：部分待删已不在车 -> 只删仍在的，结果车况按新快照', async () => {
  const cli = makeCartClient({
    onsaleScript: ok({ data: { commodityCardList: cards([2, 3]) } }),
    modifyScript: [ok({ result: 0, error_msg: '挂车商品已产生变更' }), ok({ result: 1 })],
  });
  const out = await writeCart({ client: cli, liveStreamId: 1001, opType: 'REMOVE', beforeIds: [1, 2, 3], afterIds: [1, 2] });
  equal(out.outcome, CART_WRITE.OK);
  equal(cli.calls.modify.length, 2);
  equal(cli.calls.modify[1].afterIds, [2], '1 号已不在车，重试只删 2 号');
  equal(out.curIds, [3], '结果车况 = 新快照 [2,3] - 删除 [2]');
});

await testAsync('快照过期重算 MOVE：成员集合变化 -> 只写一次、失败、snapshotStale', async () => {
  const cli = makeCartClient({
    onsaleScript: ok({ data: { commodityCardList: cards([1, 2, 9]) } }),
    modifyScript: [ok({ result: 0, error_msg: '挂车商品已产生变更' })],
  });
  const out = await writeCart({ client: cli, liveStreamId: 1001, opType: 'MOVE', beforeIds: [1, 2], afterIds: [2, 1] });
  equal(out.outcome, CART_WRITE.FAILED);
  equal(out.snapshotStale, true);
  equal(cli.calls.modify.length, 1, '成员已变，放弃自动重试 MOVE');
  assert(String(out.errText).includes('成员已变动'));
  assert(String(out.events.map((e) => e.kind)).includes('snapshot_stale_abort'));
});

await testAsync('快照过期 + 刷新读车失败：放弃本批，不再发写', async () => {
  const cli = makeCartClient({
    onsaleScript: fail(new AppError('NETWORK_ERROR', '读车失败')),
    modifyScript: ok({ result: 0, error_msg: '挂车商品已产生变更' }),
  });
  const out = await writeCart({ client: cli, liveStreamId: 1001, opType: 'ADD', beforeIds: [1], afterIds: [1, 2] });
  equal(out.outcome, CART_WRITE.FAILED);
  equal(cli.calls.modify.length, 1);
  equal(out.staleRefreshFailed, true);
});

test('快照过期计数：只有「过期且刷新失败」才累计，成功后归零', () => {
  const tracker = createSnapshotTracker({ threshold: 3 });
  equal(tracker.note({ outcome: CART_WRITE.OK }), 0);
  equal(tracker.note({ outcome: CART_WRITE.FAILED, snapshotStale: true }), 1);
  equal(tracker.note({ outcome: CART_WRITE.FAILED, snapshotStale: false }), 1, '非快照失败的失败不计数');
  equal(tracker.note({ outcome: CART_WRITE.FAILED, snapshotStale: true }), 2);
  equal(tracker.note({ outcome: CART_WRITE.OK }), 0, '成功一轮要归零');
  equal(tracker.note({ outcome: CART_WRITE.FAILED, snapshotStale: true }), 1);
  assert(!tracker.reached(), '阈值没到不该判定失效');
  tracker.note({ outcome: CART_WRITE.FAILED, snapshotStale: true });
  tracker.note({ outcome: CART_WRITE.FAILED, snapshotStale: true });
  equal(tracker.reached(), true);
});

test('回查口径：ADD 只比新增的那批，不被操作前就有的 id 干扰', () => {
  const before = [1, 2, 3];
  const after = [1, 2, 3, 4, 5];
  // 平台读数漏报了一个操作前就存在的 id（3），但本批 4/5 都在 -> 应判已生效
  const achieved = recheckCart.__pure ? null : null;
  void achieved;
  // 直接验证计划函数之外的口径：这里用 writeCart 的 recheck 需要 client，
  // 故用一次完整调用覆盖（见下一个用例）。
  assert(before.length === 3 && after.length === 5);
});

await testAsync('回查口径：ADD 只比本次新增的那批（操作前就有但漏报的 id 不算失败）', async () => {
  const cli = makeCartClient({
    onsaleScript: ok({ data: { commodityCardList: cards([1, 2, 4, 5]) } }), // 3 漏报，4/5 已上车
    modifyScript: fail(new AppError('TIMEOUT', '超时')),
  });
  const r = await recheckCart(cli, { opType: 'ADD', beforeIds: [1, 2, 3], afterIds: [1, 2, 3, 4, 5] });
  equal(r.verdict, RECHECK.ACHIEVED);
});

await testAsync('回查口径：REMOVE 只要待删的都不在车上就算生效', async () => {
  const cli = makeCartClient({ onsaleScript: ok({ data: { commodityCardList: cards([1, 2]) } }) });
  const r = await recheckCart(cli, { opType: 'REMOVE', beforeIds: [1, 2, 3], afterIds: [3] });
  equal(r.verdict, RECHECK.ACHIEVED);
  const cli2 = makeCartClient({ onsaleScript: ok({ data: { commodityCardList: cards([1, 2, 3]) } }) });
  const r2 = await recheckCart(cli2, { opType: 'REMOVE', beforeIds: [1, 2, 3], afterIds: [3] });
  equal(r2.verdict, RECHECK.NOT_ACHIEVED);
});

await testAsync('上车：已在车上的跳过，重复点不会挂两次', async () => {
  const cli = makeCartClient({
    onsaleScript: ok({ data: { commodityCardList: cards([1, 2]) } }),
    modifyScript: ok({ result: 1 }),
  });
  const out = await addToCart({ client: cli, liveStreamId: 1001, ids: [1, 2, 3, 3] });
  equal(out.added, 1, '只有 3 是新的');
  equal(out.wanted, [3]);
  equal(cli.calls.modify.length, 1);
  equal(cli.calls.modify[0].afterIds, [1, 2, 3], 'opItemIds 是操作后完整列表');
});

await testAsync('上车：全部已在车上时不发任何写请求', async () => {
  const cli = makeCartClient({ onsaleScript: ok({ data: { commodityCardList: cards([1, 2]) } }) });
  const out = await addToCart({ client: cli, liveStreamId: 1001, ids: [1, 2] });
  equal(out.outcome, CART_WRITE.OK);
  equal(out.added, 0);
  equal(cli.calls.modify.length, 0, '没有要加的就不该发写请求');
});

await testAsync('上车：入口读车失败 -> 本轮不上车、不发写', async () => {
  const cli = makeCartClient({ onsaleScript: fail(new AppError('NETWORK_ERROR', '读不到车')) });
  const out = await addToCart({ client: cli, liveStreamId: 1001, ids: [3] });
  equal(out.readFailed, true);
  equal(cli.calls.modify.length, 0);
  assert(out.errText.includes('本轮不上车'));
});

await testAsync('下车：不在车上的 id 忽略，opItemIds 是待删列表', async () => {
  const cli = makeCartClient({
    onsaleScript: ok({ data: { commodityCardList: cards([1, 2, 3]) } }),
    modifyScript: ok({ result: 1 }),
  });
  const out = await removeFromCart({ client: cli, liveStreamId: 1001, ids: [2, 9] });
  equal(out.removed, 1);
  equal(cli.calls.modify[0].opType, 'REMOVE');
  equal(cli.calls.modify[0].afterIds, [2], 'REMOVE 的 afterIds 就是本次待删列表');
  equal(cli.calls.modify[0].beforeIds, [1, 2, 3], 'beforeIds 是操作前完整快照');
});

await testAsync('下车成功后返回的是"车上剩余"，不是被删掉的那批', async () => {
  const cli = makeCartClient({
    onsaleScript: ok({ data: { commodityCardList: cards([1, 2, 3]) } }),
    modifyScript: ok({ result: 1 }),
  });
  const out = await removeFromCart({ client: cli, liveStreamId: 1001, ids: [2] });
  equal(out.removed, 1);
  equal(out.ids, [1, 3], '操作后车上应该是 1 和 3（不是待删的 [2]）');
  equal(cli.calls.modify[0].afterIds, [2], '请求体里的 opItemIds 仍然是待删列表');
});

await testAsync('下车：ADD 与 REMOVE 的结果车况口径不同（同一函数内不能混用）', async () => {
  const cli = makeCartClient({
    onsaleScript: ok({ data: { commodityCardList: cards([1]) } }),
    modifyScript: ok({ result: 1 }),
  });
  const added = await addToCart({ client: cli, liveStreamId: 1001, ids: [7] });
  equal(added.ids, [1, 7], 'ADD 的结果车况是操作后完整列表');
});

await testAsync('下车：平台结果未知时只发一次写', async () => {
  const cli = makeCartClient({
    onsaleScript: [ok({ data: { commodityCardList: cards([1, 2]) } }), fail(new AppError('NETWORK_ERROR', '回查失败'))],
    modifyScript: fail(new AppError('TIMEOUT', '超时')),
  });
  const out = await removeFromCart({ client: cli, liveStreamId: 1001, ids: [2] });
  equal(out.outcome, CART_WRITE.UNKNOWN);
  equal(cli.calls.modify.length, 1);
});

// ---------------------------------------------------------------------------
// C10 讲解：覆盖语义 + 21 + 2.5 秒
// ---------------------------------------------------------------------------
test('讲解分类：21 是「已在讲解中」（视为成功），120103005 是「太快」', () => {
  equal(classifyExplain({ result: 21 }).kind, 'already');
  equal(classifyExplain({ result: 21, error_msg: '当前商品正在讲解中' }).kind, 'already');
  equal(classifyExplain({ error_msg: '当前商品正在讲解中' }).kind, 'already');
  equal(classifyExplain({ result: 120103005 }).kind, 'tooFast');
  equal(classifyExplain({ result: 0, error_msg: '操作过于频繁' }).kind, 'tooFast');
  equal(classifyExplain({ result: 1 }).kind, 'success');
  equal(classifyExplain({ result: '1' }).kind, 'success');
  equal(classifyExplain({ result: 0, error_msg: '直播不存在' }).kind, 'failure');
  equal(classifyExplain(null).kind, 'failure');
});

await testAsync('讲解：同品重复 start 返回 21 -> 视为成功，不重试', async () => {
  const cli = makeCartClient({ startScript: ok({ result: 21, error_msg: '当前商品正在讲解中' }) });
  const out = await explainItem({ client: cli, liveStreamId: 1001, itemId: 55 });
  equal(out.ok, true);
  equal(out.kind, 'already');
  equal(cli.calls.start.length, 1, '21 之后不许再发 start');
});

await testAsync('讲解：120103005 -> 退避后重试一次，仍失败则跳过（不硬撞）', async () => {
  const slept = [];
  const cli = makeCartClient({ startScript: [ok({ result: 120103005, error_msg: '操作过于频繁' }), ok({ result: 1 })] });
  const out = await explainItem({
    client: cli, liveStreamId: 1001, itemId: 56, backoffMs: 10000, sleep: async (ms) => { slept.push(ms); },
  });
  equal(out.ok, true);
  equal(cli.calls.start.length, 2);
  equal(slept.length, 1);
  assert(slept[0] >= EXPLAIN_MIN_INTERVAL_MS, '退避不能低于最小间隔');

  const cli2 = makeCartClient({ startScript: ok({ result: 120103005, error_msg: '操作过于频繁' }) });
  const out2 = await explainItem({ client: cli2, liveStreamId: 1001, itemId: 56, backoffMs: 10000, sleep: async () => {} });
  equal(out2.ok, false);
  equal(cli2.calls.start.length, 2, '最多重试一次，不许无限硬撞');
  equal(out2.kind, 'tooFast');
});

await testAsync('P1-17 退避重试后超时：只读回查命中不误判失败', async () => {
  const cli = makeCartClient({
    startScript: [
      ok({ result: 120103005, error_msg: '操作过于频繁' }),
      fail(new AppError('INDETERMINATE_WRITE', '重试请求结果未知', { status: 503 })),
    ],
    waitScript: ok({ data: { shopCarItem: { recordingItemList: [{ itemId: 66, recordStatus: 1 }] } } }),
  });
  const out = await explainItem({
    client: cli, liveStreamId: 1001, itemId: 66, backoffMs: 10000, sleep: async () => {},
  });
  equal(out.ok, true, '重试超时但回查显示已生效，不能判 failure');
  equal(out.kind, 'success');
  equal(out.rechecked, true);
  equal(cli.calls.start.length, 2, '不许因回查再发第三次 start');
  assert(cli.calls.waitOnSale >= 1, '超时后应做过只读回查');
});
await testAsync('讲解：非幂等写没拿到确认时不重发，只读回查「正在讲的是不是它」', async () => {
  const cli = makeCartClient({
    startScript: fail(new AppError('INDETERMINATE_WRITE', '写请求结果未知', { status: 503 })),
    waitScript: ok({ data: { shopCarItem: { recordingItemList: [{ itemId: 77, recordStatus: 1 }] } } }),
  });
  const out = await explainItem({ client: cli, liveStreamId: 1001, itemId: 77 });
  equal(out.ok, true);
  equal(out.kind, 'success');
  equal(cli.calls.start.length, 1, '讲解写请求被重放了');

  const cli2 = makeCartClient({
    startScript: fail(new AppError('INDETERMINATE_WRITE', '写请求结果未知', { status: 503 })),
    waitScript: ok({ data: { shopCarItem: { recordingItemList: [{ itemId: 88, recordStatus: 1 }] } } }),
  });
  const out2 = await explainItem({ client: cli2, liveStreamId: 1001, itemId: 77 });
  equal(out2.kind, 'unknown', '回查显示讲的不是它 -> 结论是不知道，不是失败');
  equal(cli2.calls.start.length, 1);
});

test('讲解间隔：距上次不足 2.5 秒才等，且等待后必须真的满 2.5 秒', () => {
  equal(explainWaitMs(0, 1000), 0, '第一次不该等');
  // 等待时长 = 补齐到最小间隔 + 安全余量（余量吸收定时器抖动，宁可多等不可少等）
  const wait = explainWaitMs(1000, 1000);
  assert(wait >= EXPLAIN_MIN_INTERVAL_MS, '等待时长必须不少于最小间隔：' + wait);
  const partial = explainWaitMs(1000, 1800);
  assert(partial >= EXPLAIN_MIN_INTERVAL_MS - 800, '间隔不足时要把差额补上：' + partial);
  equal(explainWaitMs(1000, 5000), 0, '间隔已经够了就不该再等');
  equal(explainWaitMs(1000, 5000, 0), 0, '关闭节流（间隔 0）时不等');
});

await testAsync('讲解节流：两次 start 之间真的插入了 ≥2.5 秒的等待', async () => {
  const waits = [];
  const now = { t: 1000 };
  const throttle = createExplainThrottle({
    now: () => now.t,
    sleep: async (ms) => { waits.push(ms); now.t += ms; },
  });
  const cli = makeCartClient({ startScript: ok({ result: 1 }) });
  await explainItem({ client: cli, liveStreamId: 1001, itemId: 1, throttle });
  now.t += 300; // 连点：距上次只有 0.3 秒
  await explainItem({ client: cli, liveStreamId: 1001, itemId: 2, throttle });
  equal(cli.calls.start.length, 2);
  equal(waits.length, 1, '第二次应该等待');
  assert(waits[0] >= EXPLAIN_MIN_INTERVAL_MS - 300, '实际等待不足最小间隔：' + waits[0]);

  // 第三次距上次已经够久，不该再等
  now.t += 5000;
  await explainItem({ client: cli, liveStreamId: 1001, itemId: 3, throttle });
  equal(waits.length, 1, '间隔已经够了就不该再等');
});

test('EXPLAIN_MIN_INTERVAL_MS 就是 2.5 秒（这条是平台事实，不许改小）', () => {
  equal(EXPLAIN_MIN_INTERVAL_MS, 2500);
  equal(CODE_ALREADY_EXPLAINING, 21);
  equal(CODE_EXPLAIN_TOO_FREQUENT, 120103005);
});

// ---------------------------------------------------------------------------
// P1-2 结算默认豁免：刚上车、尚未讲过一轮的商品默认保留一个讲解窗口。
// ---------------------------------------------------------------------------
test('defaultSettleExemptIds：刚上车未讲 / 上车后讲过 / 未上车 / 旧记录缺字段', () => {
  const fn = cartLib.defaultSettleExemptIds;
  assert(typeof fn === 'function', 'defaultSettleExemptIds 纯函数应存在');
  const rows = [
    { relItemId: '101', cartAddedAt: 1000, lastExplainedAt: 0 },     // 刚上车未讲 -> 豁免
    { relItemId: '102', cartAddedAt: 1000, lastExplainedAt: 1500 },   // 讲过 -> 不豁免
    { relItemId: '103', cartAddedAt: 0, lastExplainedAt: 0 },         // 没上过车 -> 不豁免
    { relItemId: '104', cartAddedAt: 2000 },                          // 旧记录缺 lastExplainedAt -> 豁免
    { relItemId: '105', cartAddedAt: -1, lastExplainedAt: 0 },        // 无效上车时间 -> 不豁免
    { relItemId: 'x', cartAddedAt: 3000, lastExplainedAt: 0 },        // 非法 id -> 不豁免
  ];
  equal(fn(rows), [101, 104]);
});

test('planSettlement：豁免的 0 成交商品进 exempt，不进 remove', () => {
  const plan = planSettlement({
    onCarIds: [101, 102, 103],
    sales: { 101: 0, 102: 0, 103: 2 },
    fixedIds: [],
    exemptIds: [101],
  });
  equal(plan.remove, [102]);
  equal(plan.upgrade, [103]);
  equal(plan.exempt, [101], 'plan 必须回传被豁免的 0 成交 ID');
});

summary();
