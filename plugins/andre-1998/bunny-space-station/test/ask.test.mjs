// 「交给 Bunny」走哪条路：判断是纯逻辑，不碰 DOM，直接测。
// 这里守的是那次真踩到的坑：面板开在独立窗口里没绑定对话，
// 宿主回 target_unavailable —— 面板不该把码甩给人，更不该就此躺平。

import test from 'node:test';
import assert from 'node:assert/strict';

import { describeHostError, isNoDestination, labelOf, modelCandidates, pickRoute, selectionOf } from '../miniapp/client/ask.js';

test('错误码翻译：认得的码给人话，认不出的也不把码甩出去', () => {
  assert.equal(describeHostError({ code: 'TARGET_UNAVAILABLE', message: 'target_unavailable' }), '这个窗口没有绑定对话');
  assert.equal(describeHostError({ code: 'USER_CANCELLED', message: 'user_cancelled' }), '你取消了');
  assert.equal(describeHostError({ code: 'BUSY', message: 'busy' }), 'Bunny 正在忙，等他做完再试');
  // 宿主给了新的码：说清楚出了什么事，但别把码本身弹给人。
  const unknown = describeHostError({ code: 'SOMETHING_NEW', message: 'something_new' });
  assert.equal(unknown, 'something_new');
  assert.equal(/^[A-Z_]+$/.test(unknown), false, '不能把大写错误码当人话弹出去');
});

test('错误码翻译：宿主那句英文兜底要翻成人话', () => {
  // 真实遇到的一次：模型 429，宿主只回 "The Agent turn failed."
  const turn = describeHostError({ code: 'TURN_FAILED', message: 'The Agent turn failed.' });
  assert.ok(turn.includes('没跑成'), '要说清楚这一轮没跑成，实际：' + turn);
  assert.equal(/The Agent turn failed/i.test(turn), false, '别把英文兜底原样甩给人');
  assert.ok(describeHostError({ message: 'error: rate_limit_error usage_limit' }).includes('限流'));
  assert.ok(describeHostError({ message: 'HTTP 429' }).includes('限流'));
});


test('错误码翻译：什么都没有也要有一句人话', () => {
  assert.equal(describeHostError(null), '宿主拒绝了这次操作');
  assert.equal(describeHostError({}), '宿主拒绝了这次操作');
  assert.equal(describeHostError({ message: '连接断了' }), '连接断了');
});

test('没有目的地：只有「没接上对话」这一类才值得换条路', () => {
  assert.equal(isNoDestination({ code: 'TARGET_UNAVAILABLE' }), true);
  assert.equal(isNoDestination({ code: 'NOT_ALLOWED' }), true);
  assert.equal(isNoDestination({ code: 'UNSUPPORTED_TARGET' }), true);
  assert.equal(isNoDestination({ code: 'USER_CANCELLED' }), false, '用户自己取消的，换路也没用');
  assert.equal(isNoDestination({ code: 'BUSY' }), false);
  assert.equal(isNoDestination({ code: 'TEXT_TOO_LARGE' }), false);
  assert.equal(isNoDestination(null), false);
});

test('路由：有对话就放进输入框，那是首选', () => {
  assert.equal(pickRoute({ hasComposer: true, hasAgent: true, composerError: null }), 'composer');
});

test('路由：没绑定对话就退到面板里跑一轮 Agent', () => {
  const error = { code: 'TARGET_UNAVAILABLE', message: 'target_unavailable' };
  assert.equal(pickRoute({ hasComposer: true, hasAgent: true, composerError: error }), 'agent');
  assert.equal(pickRoute({ hasComposer: false, hasAgent: true, composerError: null }), 'agent');
});

test('路由：宿主连 Agent 都不给，就把话摆出来让人复制', () => {
  const error = { code: 'TARGET_UNAVAILABLE', message: 'target_unavailable' };
  assert.equal(pickRoute({ hasComposer: true, hasAgent: false, composerError: error }), 'copy');
  assert.equal(pickRoute({ hasComposer: false, hasAgent: false, composerError: null }), 'copy');
});

test('路由：用户取消、话太长这类错误就地打住，不换路', () => {
  assert.equal(pickRoute({ hasComposer: true, hasAgent: true, composerError: { code: 'USER_CANCELLED' } }), 'stop');
  assert.equal(pickRoute({ hasComposer: true, hasAgent: true, composerError: { code: 'TEXT_TOO_LARGE' } }), 'stop');
  assert.equal(pickRoute({ hasComposer: true, hasAgent: true, composerError: { code: 'BUSY' } }), 'stop');
});

/* ── 模型 ──────────────────────────────────────────
 * 真实踩到的坑：同一个模型名挂在两条 provider 上，一条是套餐额度（429 用量上限），
 * 一条是自带 key 的。独立窗口只能用运行时默认那条 → 面板里一轮都跑不起来。
 * 所以顺序必须是「已证明能用」优先，而不是盲信默认值。
 */

const BYOK = { providerId: 'provider-f7b3cc', modelId: 'DeepSeek-Flash' };
const PLAN = { providerId: 'minimax', modelId: 'DeepSeek-Flash' };

test('模型顺序：上次跑通的排最前，其次对话在用的，最后才是运行时默认', () => {
  const models = {
    host: BYOK,
    default: PLAN,
    models: [
      { providerId: 'minimax', modelId: 'MiniMax-M3' },
      { providerId: 'provider-f7b3cc', modelId: 'DeepSeek-Flash', displayName: 'DeepSeek-Flash（自带 key）' },
    ],
  };
  const list = modelCandidates(models, BYOK);
  assert.equal(list.length, 3, 'BYOK 已经在 host 里出现过，不能重复');
  assert.deepEqual(list[0], { ...BYOK, why: '上次跑通的' });
  assert.deepEqual(list[1], { ...PLAN, why: '运行时默认' });
  assert.equal(list[2].modelId, 'MiniMax-M3');
});

test('模型顺序：没有记忆时对话在用的模型排第一', () => {
  const list = modelCandidates({ host: BYOK, default: PLAN, models: [] }, null);
  assert.deepEqual(list.map((item) => item.providerId), ['provider-f7b3cc', 'minimax']);
});

test('模型顺序：拿不到目录就交回空表，让调用方退化成「不指定模型」', () => {
  assert.deepEqual(modelCandidates(null, null), []);
  assert.deepEqual(modelCandidates({ models: [] }, null), []);
  // 形状不全的条目直接丢掉，不能拿半个模型去调宿主。
  assert.deepEqual(modelCandidates({ models: [{ providerId: 'x' }, { modelId: 'y' }, null] }, null), []);
});

test('模型顺序：最多试四个，variant 的空串要原样保留', () => {
  const catalog = Array.from({ length: 8 }, (_, i) => ({ providerId: 'p', modelId: 'm' + i }));
  assert.equal(modelCandidates({ models: catalog }, null).length, 4);
  const kept = modelCandidates({ default: { providerId: 'p', modelId: 'm', variant: '' } }, null);
  assert.equal(kept[0].variant, '', "'' 表示关掉思考，不能当成没传");
  const withThinking = modelCandidates({ default: { providerId: 'p', modelId: 'm', thinking: { effort: 'high' } } }, null);
  assert.deepEqual(withThinking[0].thinking, { effort: 'high' });
});

test('模型名：目录里有显示名就用它，没有就退回模型 ID', () => {
  const models = { models: [{ providerId: 'p', modelId: 'm', displayName: 'M3 高速' }] };
  assert.equal(labelOf({ providerId: 'p', modelId: 'm' }, models), 'M3 高速');
  assert.equal(labelOf({ providerId: 'p', modelId: 'other' }, models), 'other');
  assert.equal(labelOf(null, models), '默认模型');
});

test('发给宿主的模型选择只带它认的字段，面板自己的注解要摘掉', () => {
  // why 是面板内部用的；原样发过去可能被判 invalid_request。
  assert.deepEqual(selectionOf({ providerId: 'p', modelId: 'm', why: '上次跑通的' }), { providerId: 'p', modelId: 'm' });
  assert.deepEqual(
    selectionOf({ providerId: 'p', modelId: 'm', variant: '', thinking: { effort: 'high' }, why: 'x' }),
    { providerId: 'p', modelId: 'm', variant: '', thinking: { effort: 'high' } },
  );
  assert.equal(selectionOf(null), null);
});

test('套餐额度用完要单独说，别混成「过一会儿再试」', () => {
  // 宿主把服务端那句原样带出来的样子
  const text = describeHostError({ message: '已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)' });
  assert.ok(text.includes('额度用完了'), '要说清楚是额度，实际：' + text);
  assert.ok(text.includes('升级'), '要告诉人能怎么办，实际：' + text);
  assert.equal(/2056/.test(text), false, '别把数字码甩给人');
});

