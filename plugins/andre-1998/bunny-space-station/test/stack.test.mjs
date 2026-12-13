// 视图栈规则：同一个视图不在栈里叠两层，点到已经在栈里的视图就回到那一层。
// 这是「多次点设置叠出好几层设置」那个 bug 的防线，纯函数，直接测。

import test from 'node:test';
import assert from 'node:assert/strict';

import { viewKey, planPush, planTab } from '../miniapp/client/stack.js';

const TAB_OF = {
  home: 'home', needs: 'needs', tasks: 'tasks', task: 'tasks', steps: 'tasks', turn: 'tasks', message: 'tasks',
  spaces: 'spaces', space: 'spaces', calendar: 'calendar', day: 'calendar',
  search: 'search', settings: 'settings', file: null,
};

test('视图栈：身份按参数算，同一视图不同参数算不同层', () => {
  assert.equal(viewKey('settings'), 'settings');
  assert.equal(viewKey('task', { id: 'A' }), 'task:A');
  assert.notEqual(viewKey('task', { id: 'A' }), viewKey('task', { id: 'B' }));
  assert.equal(viewKey('tasks', {}), 'tasks:active', '没给状态时按在办算');
  assert.equal(viewKey('tasks', { state: 'blocked' }), 'tasks:blocked');
  assert.equal(viewKey('file', { scope: 'task', id: 'T1', path: 'a.md' }), 'file:task:T1:a.md');
  assert.equal(viewKey('day', { day: '2026-12-13' }), 'day:2026-12-13');
  assert.equal(viewKey('没这个类型', { id: 'X' }), '没这个类型', '不认识的类型退化成类型名');
});

test('视图栈：同一视图连点不叠层，在下面就跳回去', () => {
  const stack = [{ type: 'home', params: {} }];
  const first = planPush(stack, 'settings', {});
  assert.equal(first.action, 'push', '没进过的视图正常压一层');
  assert.equal(first.index, 1);

  stack.push({ type: 'settings', params: {} });
  const again = planPush(stack, 'settings', {});
  assert.equal(again.action, 'noop', '已经在最上面就不动');
  assert.equal(again.index, 1);

  const deeper = [...stack, { type: 'task', params: { id: 'T1' } }];
  const back = planPush(deeper, 'settings', {});
  assert.equal(back.action, 'jump', '在下面某一层就跳回去，不新开');
  assert.equal(back.index, 1);

  const other = planPush(deeper, 'task', { id: 'T2' });
  assert.equal(other.action, 'push', '另一个任务是另一个视图，照样压一层');
  assert.equal(planPush(deeper, 'settings', { other: 1 }).action, 'jump', '设置不认参数，认的是同一个视图');
});

test('视图栈：任务与轮次按参数分层，互不覆盖', () => {
  const stack = [{ type: 'task', params: { id: 'T1' } }];
  assert.equal(planPush(stack, 'steps', { task: 'T1' }).action, 'push');
  assert.equal(planPush(stack, 'steps', { task: 'T2' }).action, 'push');
  const withSteps = [...stack, { type: 'steps', params: { task: 'T1' } }];
  assert.equal(planPush(withSteps, 'steps', { task: 'T1' }).action, 'noop');
  assert.equal(planPush(withSteps, 'steps', { task: 'T2' }).action, 'push');
});

test('页签：站在这一页的根上再点是空的，进去过了再点就整栈换掉', () => {
  const root = [{ type: 'settings', params: {} }];
  assert.equal(planTab(root, 'settings', TAB_OF).action, 'noop', '已经在设置页，再点设置不叠层');

  const deep = [{ type: 'home', params: {} }, { type: 'settings', params: {} }, { type: 'task', params: { id: 'T1' } }];
  assert.equal(planTab(deep, 'settings', TAB_OF).action, 'reset', '不在这一页的根上，整栈换掉');

  const onHome = [{ type: 'home', params: {} }];
  assert.equal(planTab(onHome, 'home', TAB_OF).action, 'noop');
  assert.equal(planTab(onHome, 'tasks', TAB_OF).action, 'reset');
});
