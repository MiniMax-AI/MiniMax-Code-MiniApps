// 自动采集的判定层：去重与条件过滤、拆分采集、节奏与退避上限、失败分类、游标状态机。
//
// 这一层是纯计算，所以每条断言都盯住「界面会不会说谎」：
//   - 去重要在写入前发生，且「已在库」与「本批重复」要分开计数；
//   - 退避必须有上限（否则看起来在跑、实际整晚不会再发一次请求）；
//   - 连续失败到上限必须停或降频，不能把「重试」当进度；
//   - 换词 / 换组的位置必须能从游标原样恢复（关窗重开不从头再来）。
import {
  PRESET, PRESET_META, PRICE_BANDS, COMMISSION_BANDS,
  buildGroups, buildGroupSpec, groupKeyOf, priceBandLabel, commissionBandLabel,
  estimateGroupMs, estimateKeywordMs, trimToBudget,
  partitionPage, classifyCollectionError, errorBackoffMs, zeroDataBackoffMs, fullRoundRetryMs,
  normalizeRhythm, normalizeHours, dwellMsOf,
  createCollectionRun, COLLECTION_STATUS, COLLECTION_STOP,
  RHYTHM_DEFAULTS, ZERO_DATA_MULTIPLIERS, RETRY_MIN_MS, RETRY_MAX_MS,
  PAGES_PER_GROUP, MAX_CONSECUTIVE_ERRORS, MAX_EMPTY_ROUNDS,
} from '../miniapp/node/lib/collection.mjs';
import { cursorSummary, JOB_KINDS } from '../miniapp/node/lib/jobs.mjs';
import { test, assert, equal, summary } from './_harness.mjs';

const fixedClock = (start = 1_700_000_000_000) => {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  now.peek = () => t;
  return now;
};

// ---------------------------------------------------------------------------
// 去重与条件过滤
// ---------------------------------------------------------------------------
test('D2 去重：已在库与本批重复分开计数，同一批里重复的只留一条', () => {
  const items = [
    { relItemId: '1' }, { relItemId: '2' }, { relItemId: '2' }, { relItemId: '3' },
  ];
  const out = partitionPage(items, { existing: new Set(['3']) });
  equal(out.accept.map((x) => x.relItemId), ['1', '2'], '只保留真正新增的');
  equal(out.duplicate, ['3'], '已在库的要单独计一档');
  equal(out.repeated, ['2'], '本批重复单独计一档（口径不同，混起来会看不出是平台重复给还是库里已有）');
});

test('D2 去重：没有 relItemId 的商品不入库（缺 ID 写进库也没法上车/讲解）', () => {
  const out = partitionPage([{ relItemId: '' }, { relItemId: '  ' }, { itemTitle: '没有ID' }, { relItemId: '9' }]);
  equal(out.accept.map((x) => x.relItemId), ['9']);
  equal(out.invalid.length, 3);
});

test('D2 去重：同一批里出现两次的商品不会入库两次', () => {
  const items = [{ relItemId: '5' }, { relItemId: '5' }, { relItemId: '5' }];
  const out = partitionPage(items);
  equal(out.accept.length, 1);
  equal(out.repeated, ['5', '5']);
});

// ---------------------------------------------------------------------------
// D3 拆分采集
// ---------------------------------------------------------------------------
test('D3 拆分预设：不拆 1 组、智能 36 组、深度 51 组（与既有实现同口径）', () => {
  equal(buildGroups({ preset: PRESET.OFF }).length, 1);
  equal(buildGroups({ preset: PRESET.SMART }).length, PRICE_BANDS.length * COMMISSION_BANDS.length);
  equal(buildGroups({ preset: PRESET.SMART }).length, 36);

  const cats = Array.from({ length: 17 }, (_, i) => ({ name: '类目' + (i + 1), channelId: i + 1 }));
  equal(buildGroups({ preset: PRESET.DEEP, categories: cats }).length, 17 * PRICE_BANDS.length);
  equal(buildGroups({ preset: PRESET.DEEP, categories: cats }).length, 51);
});

test('D3 拆分：默认类目（99=全部）不进深度模式，避免同一组搜两遍', () => {
  const cats = [{ name: '全部', channelId: 99 }, { name: '家居', channelId: 9 }];
  const groups = buildGroups({ preset: PRESET.DEEP, categories: cats });
  equal(groups.length, PRICE_BANDS.length, '只剩 1 个具体类目 × 3 档价格');
  assert(groups.every((gr) => gr.spec.channelId !== 99), '深度模式不应包含「全部类目」');
});

test('D3 组 key 稳定：同 spec 得到同一个 key，不同 spec 不撞', () => {
  const a = buildGroupSpec({ channelId: 99, priceMin: 0, priceMax: 30 });
  const b = buildGroupSpec({ channelId: 99, priceMin: 0, priceMax: 30 });
  const c = buildGroupSpec({ channelId: 99, priceMin: 30, priceMax: 100 });
  equal(groupKeyOf(a), groupKeyOf(b));
  assert(groupKeyOf(a) !== groupKeyOf(c));
  assert(/^g_[0-9a-f]{8}$/.test(groupKeyOf(a)), 'key 形态要稳定可比较：' + groupKeyOf(a));
});

test('D3 区间字段：未设置的区间不写键（写 0 会被平台当成真实过滤条件）', () => {
  const spec = buildGroupSpec({ channelId: 99, priceMin: 0, priceMax: null });
  assert('priceMin' in spec);
  assert(!('priceMax' in spec), 'null 上限不能写成 0 或空串');
  const blank = buildGroupSpec({ channelId: 99, priceMin: '', priceMax: undefined });
  assert(!('priceMin' in blank));
});

test('D3 档位标签带单位（佣金必须带 %，否则会被当金额读）', () => {
  equal(priceBandLabel(0, 30), '价<30');
  equal(priceBandLabel(30, 100), '价30-100');
  equal(priceBandLabel(100, null), '价≥100');
  equal(commissionBandLabel(0, 5), '佣金<5%');
  equal(commissionBandLabel(16, 19), '佣金16-19%');
});

test('D3 预算裁剪：保留前缀、报出丢弃数；预算极小时至少留一组', () => {
  const groups = buildGroups({ preset: PRESET.SMART });
  const rhythm = normalizeRhythm({ searchIntervalMs: 1000, groupSwitchMs: 1000 });
  const perGroup = estimateGroupMs({ rhythm, pagesPerGroup: 3 });
  equal(perGroup, 2000, '3 页只等 2 次翻页间隔');

  const kept = trimToBudget({ groups, budgetMs: perGroup * 4 + 1000 * 3, rhythm, pagesPerGroup: 3 });
  equal(kept.groups.length, 4);
  equal(kept.dropped, groups.length - 4);

  const tooSmall = trimToBudget({ groups, budgetMs: 1, rhythm, pagesPerGroup: 3 });
  equal(tooSmall.groups.length, 1, '预算再小也至少跑一组，否则界面看起来「开始了但什么都没做」');
});

test('D3 预估耗时：按组数累加，不含每件入库等待（口径边界写在注释里）', () => {
  const rhythm = normalizeRhythm({ searchIntervalMs: 2000, groupSwitchMs: 12000 });
  equal(estimateKeywordMs({ groupCount: 0, rhythm }), 0);
  equal(estimateKeywordMs({ groupCount: 1, rhythm, pagesPerGroup: 2 }), 2000);
  equal(estimateKeywordMs({ groupCount: 3, rhythm, pagesPerGroup: 2 }), 3 * 2000 + 2 * 12000);
});

// ---------------------------------------------------------------------------
// D4 节奏与退避：必须有上限
// ---------------------------------------------------------------------------
test('D4 节奏归一：非法值回落默认，负值夹到 0，超上界夹到 24 小时', () => {
  const r = normalizeRhythm({ searchIntervalMs: -5, collectIntervalMs: 'abc', zeroDataBackoffMs: 1e12 });
  equal(r.searchIntervalMs, 0);
  equal(r.collectIntervalMs, RHYTHM_DEFAULTS.collectIntervalMs, '非法值不能变成 0（0 等于不限速）');
  equal(r.zeroDataBackoffMs, 86400000);
});

test('D4 每词时长：默认 3 小时、夹在 0.1–168 之间，毫秒换算正确', () => {
  equal(normalizeHours(undefined), 3);
  equal(normalizeHours(0), 3, '0 小时会被当成「立即换词」，按非法处理回落默认');
  equal(normalizeHours(0.05), 0.1);
  equal(normalizeHours(9999), 168);
  equal(dwellMsOf(2), 2 * 3600 * 1000);
});

test('D4 零数据退避：60 → 180 → 600，到最高档不再增长', () => {
  const base = 60000;
  equal(zeroDataBackoffMs({ zeroRounds: 1, baseMs: base }), 60000);
  equal(zeroDataBackoffMs({ zeroRounds: 2, baseMs: base }), 180000);
  equal(zeroDataBackoffMs({ zeroRounds: 3, baseMs: base }), 600000);
  equal(zeroDataBackoffMs({ zeroRounds: 99, baseMs: base }), 600000, '退避必须有上限');
  equal(ZERO_DATA_MULTIPLIERS.length, 3);
});

test('D4 连续异常退避：指数增长但封顶（不会涨到让人以为卡死）', () => {
  const out = [];
  for (let s = 1; s <= 8; s += 1) out.push(errorBackoffMs({ streak: s, baseMs: 30000, capMs: 300000 }));
  equal(out.slice(0, 4), [60000, 120000, 240000, 300000]);
  equal(out[7], 300000, '封顶后不再增长');
});

test('D4 整轮白扫：30 → 60 → 120 → 240 → 300 封顶', () => {
  equal(fullRoundRetryMs({ emptyFullRounds: 0 }), RETRY_MIN_MS);
  equal(fullRoundRetryMs({ emptyFullRounds: 1 }), 60000);
  equal(fullRoundRetryMs({ emptyFullRounds: 2 }), 120000);
  equal(fullRoundRetryMs({ emptyFullRounds: 3 }), 240000);
  equal(fullRoundRetryMs({ emptyFullRounds: 4 }), RETRY_MAX_MS);
  equal(fullRoundRetryMs({ emptyFullRounds: 99 }), RETRY_MAX_MS, '必须有上限');
});

// ---------------------------------------------------------------------------
// 失败分类
// ---------------------------------------------------------------------------
test('D4 失败分类：登录失效必须停线，限流/网络可重试，平台拒绝单独一档', () => {
  equal(classifyCollectionError({ code: 'SESSION_INVALID', message: 'x' }).kind, 'session');
  equal(classifyCollectionError({ code: 'SESSION_INVALID' }).stop, true, '登录失效不能靠重试恢复');
  equal(classifyCollectionError({ code: 'RATE_LIMITED' }).kind, 'rate_limit');
  equal(classifyCollectionError({ code: 'HTTP_ERROR', extra: { status: 429 } }).kind, 'rate_limit');
  equal(classifyCollectionError({ code: 'NETWORK_ERROR' }).kind, 'network');
  equal(classifyCollectionError({ code: 'TIMEOUT' }).kind, 'network');
  equal(classifyCollectionError({ code: 'PLATFORM_ERROR' }).kind, 'platform');
  const unknown = classifyCollectionError({ code: 'WHATEVER' });
  equal(unknown.kind, 'unknown');
  equal(unknown.retryable, true, '未知错误可以重试，但不据此停线（信息不足时不动大杠杆）');
  assert(unknown.detail.length > 0, '失败必须带可读原因');
});

// ---------------------------------------------------------------------------
// 游标状态机
// ---------------------------------------------------------------------------
const makeRun = (over = {}) => {
  const now = fixedClock();
  const run = createCollectionRun({
    now, rhythm: normalizeRhythm({ searchIntervalMs: 0, groupSwitchMs: 0 }), hours: 1, ...over,
  });
  run.loadPlan([
    { keyword: '保温杯', groups: [{ key: 'g1', label: 'A', spec: { channelId: 99 } }, { key: 'g2', label: 'B', spec: { channelId: 9 } }] },
    { keyword: '水杯', groups: [{ key: 'g3', label: 'C', spec: { channelId: 99 } }] },
  ]);
  run.start();
  return { run, now };
};

test('D2 起始位置：第一词第一组，轮次从 0 开始', () => {
  const { run } = makeRun();
  const cur = run.current();
  equal(cur.keyword, '保温杯');
  equal(cur.group.key, 'g1');
  equal(cur.groupIdx, 0, 'current() 里是 0 基下标（界面用的 1 基在 view() 里）');
  equal(cur.round, 0);
  equal(cur.groupCount, 2);
  equal(run.status, COLLECTION_STATUS.RUNNING);
});

test('D2 组推进会绕回本词并累加轮次；换词把所有计数归零', () => {
  const { run } = makeRun();
  run.nextGroup();
  equal(run.current().group.key, 'g2');
  run.nextGroup();
  equal(run.current().group.key, 'g1', '本词最后一组之后回到第一组');
  equal(run.current().round, 1);

  const moved = run.advanceKeyword();
  equal(moved.wrapped, false);
  equal(run.keyword, '水杯');
  equal(run.view().round, 0, '换词后轮次重新计');
  equal(run.current().group.key, 'g3');

  const wrapped = run.advanceKeyword();
  equal(wrapped.wrapped, true, '最后一个词之后绕回第一个');
  equal(run.keyword, '保温杯');
});

test('D2 每词时长到点：due() 为真（到点必须换词，否则一个词会把整场占满）', () => {
  const { run, now } = makeRun();
  equal(run.due(now.peek()), false);
  now.advance(dwellMsOf(1) - 1);
  equal(run.due(), false);
  now.advance(1);
  equal(run.due(), true);
});

test('D2 统计：入库/重复/不达标/无效分别累加，连续成功清零失败计数', () => {
  const { run } = makeRun();
  run.recordError({ detail: '网络抖动', kind: 'network' });
  equal(run.view().errorStreak, 1);
  run.recordGroup({ keyword: '保温杯', groupKey: 'g1', fetched: 20, accepted: 3, duplicate: 2, repeated: 1, belowMin: 4, invalid: 1 });
  run.clearErrors();
  equal(run.view().errorStreak, 0);
  const s = run.view().stats;
  equal([s.fetched, s.accepted, s.duplicate, s.belowMin, s.invalid, s.failed], [20, 3, 3, 4, 1, 1]);
  equal(s.failKinds.network, 1, '失败要按原因分桶');
});

test('D2 空轮 vs 零数据分开计：零数据升退避档，空轮换词', () => {
  const { run } = makeRun();
  run.recordGroup({ keyword: '保温杯', groupKey: 'g1', fetched: 20, accepted: 0 });
  equal(run.view().emptyRounds, 1);
  equal(run.view().zeroRounds, 0, '「搜到了但都见过」不是零数据');
  run.recordGroup({ keyword: '保温杯', groupKey: 'g2', fetched: 0, accepted: 0, zeroData: true });
  equal(run.view().zeroRounds, 1);
  equal(run.view().emptyRounds, 0, '零数据会清零空轮计数，两者不叠加');
  equal(run.emptyExhausted(), false);
  run.recordGroup({ keyword: '保温杯', groupKey: 'g2', fetched: 20, accepted: 0 });
  equal(run.view().emptyRounds, 1);
  equal(run.emptyExhausted(), false);
  run.recordGroup({ keyword: '保温杯', groupKey: 'g2', fetched: 20, accepted: 0 });
  equal(run.emptyExhausted(), true, '连续 ' + MAX_EMPTY_ROUNDS + ' 轮无新品才算饱和');
  equal(MAX_EMPTY_ROUNDS, 2);
});

test('D2 零数据到最高档：zeroExhausted() 为真（此时应换词，不该继续高频撞）', () => {
  const { run } = makeRun();
  for (let i = 0; i < 3; i += 1) run.recordGroup({ keyword: 'k', groupKey: 'g', fetched: 0, zeroData: true });
  equal(run.zeroExhausted(), true);
  equal(run.nextWaitMs(), 600000, '最高档等待 10 分钟');
});

test('D4 连续失败到上限：errorsExhausted() 为真（调用方据此暂停并说清原因）', () => {
  const { run } = makeRun({ maxErrors: MAX_CONSECUTIVE_ERRORS });
  for (let i = 0; i < MAX_CONSECUTIVE_ERRORS - 1; i += 1) run.recordError({ detail: 'x', kind: 'network' });
  equal(run.errorsExhausted(), false);
  run.recordError({ detail: 'x', kind: 'network' });
  equal(run.errorsExhausted(), true);
  equal(run.view().stats.failed, MAX_CONSECUTIVE_ERRORS, '每次失败都要计数');
});

test('D2 游标：整体替换、可序列化，恢复后位置与统计都不丢', () => {
  const { run } = makeRun();
  run.nextGroup();
  run.recordGroup({ keyword: '保温杯', groupKey: 'g2', fetched: 20, accepted: 5, duplicate: 1 });
  const cursor = run.cursor();
  const text = JSON.stringify(cursor);
  assert(text.length > 0);

  const revived = createCollectionRun({ now: () => 0, rhythm: normalizeRhythm({}), hours: 1 });
  const restored = revived.restore(cursor);
  assert(restored, '游标必须能恢复');
  equal(revived.keyword, '保温杯');
  equal(revived.current().group.key, 'g2');
  equal(revived.view().stats.accepted, 5, '统计不能因为重启归零');
  equal(revived.view().stats.failKinds !== undefined, true);
});

test('D2 游标：越界下标被夹紧，空计划返回 null（不假装可恢复）', () => {
  const run = createCollectionRun({ now: () => 0, rhythm: normalizeRhythm({}), hours: 1 });
  equal(run.restore({ plan: [] }), null);
  const ok = run.restore({
    plan: [{ keyword: 'k', groups: [{ key: 'g1', label: 'a', spec: {} }] }],
    planIdx: 99, groupIdx: 99, round: -3,
  });
  assert(ok, '能恢复');
  equal(run.current().group.key, 'g1');
  equal(run.view().round, 0);
});

test('D2 没有计划时不能启动（否则界面会出现一个永远没有下一拍的「运行中」）', () => {
  const run = createCollectionRun({ now: () => 0, rhythm: normalizeRhythm({}), hours: 1 });
  equal(run.start(), false);
  run.loadPlan([{ keyword: 'k', groups: [{ key: 'g', label: 'l', spec: {} }] }]);
  equal(run.start(), true);
});

test('D2 停止是终态：游标保留但不再推进，暂停后可恢复', () => {
  const { run } = makeRun();
  equal(run.pause('用户暂停'), true);
  equal(run.status, COLLECTION_STATUS.PAUSED);
  equal(run.current().keyword, '保温杯', '暂停期间位置不变');
  equal(run.resume(), true);
  equal(run.status, COLLECTION_STATUS.RUNNING);
  run.stop(COLLECTION_STOP.MANUAL, '用户停止');
  equal(run.status, COLLECTION_STATUS.STOPPED);
  equal(run.resume(), false, '停止后不能再恢复');
  equal(run.pause('x'), false);
});

// ---------------------------------------------------------------------------
// 与台账契约对齐：游标摘要要能说清「从哪个词的第几组继续」
// ---------------------------------------------------------------------------
test('D2 台账：采集种类已登记，随窗口暂停；游标摘要给出关键词与组位置', () => {
  equal(JOB_KINDS.collection.windowBound, true);
  equal(JOB_KINDS.collection.label, '自动采集');
  assert(JOB_KINDS.collection.cursorFields.includes('plan'));
  const { run } = makeRun();
  const text = cursorSummary(run.cursor());
  assert(text.includes('保温杯'), '摘要要带关键词：' + text);
  assert(/第 1\/2 组/.test(text), '摘要要带组位置：' + text);
  assert(/已入库 0 条/.test(text), '摘要要带已入库数量：' + text);
  equal(PAGES_PER_GROUP, 30);
});

test('D2 台账：补上架种类的摘要只说「还剩多少件」，不编造顺序', () => {
  equal(JOB_KINDS.backlog.windowBound, true);
  assert(cursorSummary({ pendingCount: 7, done: 3 }).includes('还剩 7 件待上架'));
  assert(cursorSummary({ pendingCount: 0, done: 12 }).includes('积压已清空'));
});

summary();
