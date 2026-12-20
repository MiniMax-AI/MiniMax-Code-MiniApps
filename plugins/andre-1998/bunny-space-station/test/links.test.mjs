// Bunny 原生链接：格式对不对、引用文案里带不带得上。
// 链接格式是宿主认死的约定，写错一个字符链接就变成点不动的死字符串，所以单独测。

import test from 'node:test';
import assert from 'node:assert/strict';

import { formatLink, markdownLink, quoteTask, quoteSpace, quoteOrigin } from '../miniapp/client/links.js';

test('链接：三种链接都认，其它种类不认', () => {
  assert.equal(formatLink('task', 'mvs_abc'), '#bunny/task/mvs_abc');
  assert.equal(formatLink('space', 'sp-station'), '#bunny/space/sp-station');
  assert.equal(formatLink('cron', 'cron_1'), '#bunny/cron/cron_1');
  assert.equal(formatLink('message', 'mvs_abc'), null, '不认识的种类不给链接');
  assert.equal(formatLink('', 'mvs_abc'), null);
});

test('链接：ID 不合法就返回 null，绝不拼出点不动的链接', () => {
  for (const bad of ['', '   ', '有中文', '有 空格', '有/斜杠', '有#井号', 'a b']) {
    assert.equal(formatLink('task', bad), null, '这个 ID 不该生成链接：' + JSON.stringify(bad));
  }
  assert.equal(formatLink('task', null), null);
  assert.equal(formatLink('task', undefined), null);
  assert.equal(formatLink('task', '11111111-2222-3333-4444-555555555555'), '#bunny/task/11111111-2222-3333-4444-555555555555',
    'UUID 那种带连字符的 ID 是合法的');
});

test('链接：Markdown 形式带标题；链接不成时只留标题，不留半截括号', () => {
  assert.equal(markdownLink('排查站别下拉', 'task', 'mvs_x'), '[排查站别下拉](#bunny/task/mvs_x)');
  const fallback = markdownLink('排查站别下拉', 'task', '有中文');
  assert.equal(fallback, '排查站别下拉');
  assert.equal(fallback.includes('](#bunny/'), false, '不能留下半截残缺的链接');
  assert.equal(markdownLink('', 'task', 'mvs_x'), '[（没有标题）](#bunny/task/mvs_x)');
});

test('引用：任务带原生任务链接与所属事项链接', () => {
  const text = quoteTask({
    title: '排查站别下拉为空',
    sessionId: 'mvs_station_done',
    spaceName: '站别下拉排查',
    spaceId: 'sp-station',
  });
  assert.ok(text.includes('【引用 · Bunny 任务】'), '要说明这是任务引用');
  assert.ok(text.includes('[排查站别下拉为空](#bunny/task/mvs_station_done)'), '任务名要是原生任务链接');
  assert.ok(text.includes('所属事项：[站别下拉排查](#bunny/space/sp-station)'), '所属事项要是原生事项链接');
});

test('引用：任务没有所属事项时不留空行；带目标时写目标', () => {
  const text = quoteTask({ title: '没有事项的任务', sessionId: 'mvs_x', goal: '把火箭造出来' });
  assert.equal(text.includes('所属事项'), false, '没有事项就别留这一行');
  assert.ok(text.includes('目标：把火箭造出来'));
  assert.equal(text.split('\n').length, 2);
});

test('引用：事项引用走原生事项链接', () => {
  const text = quoteSpace({ name: '站别下拉排查', id: 'sp-station', goal: '查清为什么是空的' });
  assert.ok(text.includes('【引用 · Bunny 事项】'));
  assert.ok(text.includes('[站别下拉排查](#bunny/space/sp-station)'));
  assert.ok(text.includes('目标：查清为什么是空的'));
});

test('引用：事项 ID 不合法时不产生残缺链接', () => {
  const text = quoteSpace({ name: '事项', id: '带中文的 id' });
  assert.equal(text.includes('](#bunny/'), false);
  assert.ok(text.includes('【引用 · Bunny 事项】事项'));
});

test('引用：原话带着原文、时间、轮次与消息号', () => {
  const text = quoteOrigin({
    content: '已派[排查站别下拉为空](#bunny/task/mvs_station_done)：先查数据源口径。',
    turnId: 'turn-1',
    msgId: 'msg_3',
    atText: '12-10 09:12',
    taskTitle: '排查站别下拉为空',
    taskSessionId: 'mvs_station_done',
    spaceName: '站别下拉排查',
    spaceId: 'sp-station',
  });
  assert.ok(text.includes('【引用 · Bunny 原话】'));
  assert.ok(text.includes('已派[排查站别下拉为空](#bunny/task/mvs_station_done)：先查数据源口径。'), '原文要一字不差');
  assert.ok(text.includes('轮次 turn-1'));
  assert.ok(text.includes('消息 msg_3'));
  assert.ok(text.includes('12-10 09:12'));
  assert.ok(text.includes('相关任务：[排查站别下拉为空](#bunny/task/mvs_station_done)'));
  assert.ok(text.includes('所属事项：[站别下拉排查](#bunny/space/sp-station)'));
});

test('引用：原话为空时不留空引用行', () => {
  const text = quoteOrigin({ content: '', turnId: 'turn-1' });
  const lines = text.split('\n');
  assert.equal(lines[0], '【引用 · Bunny 原话】');
  // 原话那行整个省掉，而不是留下一个空行；所以每行都有内容。
  assert.equal(lines.filter((line) => line.trim() === '').length, 0, '不该有空行');
  assert.ok(text.includes('轮次 turn-1'), '轮次信息还在');
});
