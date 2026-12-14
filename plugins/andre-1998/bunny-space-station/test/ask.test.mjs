// 「交给 Bunny」走哪条路：判断是纯逻辑，不碰 DOM，直接测。
// 这里守的是那次真踩到的坑：面板开在独立窗口里没绑定对话，
// 宿主回 target_unavailable —— 面板不该把码甩给人，更不该就此躺平。

import test from 'node:test';
import assert from 'node:assert/strict';

import { describeHostError, isNoDestination, pickRoute } from '../miniapp/client/ask.js';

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
