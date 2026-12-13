// 界面契约（自动采集 / 自动补上架）：元素、字段、路由、文案必须对得上。
//
// 静态检查替代不了真浏览器，但能挡住最常见的断裂：按钮没有对应元素、脚本读了
// 服务端没下发的字段、失败分类在界面上根本没有位置、路由漏了一个方法。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, assert, equal, summary } from './_harness.mjs';
import { clientSource } from './_client-source.mjs'; // 取法：前端已拆片，改从拼接源读取，断言不变

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const html = read('miniapp/client/index.html');
const js = clientSource(); // 取法变更：原为 read(app.js)，现按 server 顺序拼接分片
const css = read('miniapp/client/app.css');
const server = read('miniapp/node/server.mjs');
const domainSrc = read('miniapp/node/lib/domain.mjs');

const htmlIds = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
const usedIds = new Set([...js.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]));

test('D 组区块的元素都在页面上，脚本引用的 id 全部存在', () => {
  const need = [
    'collect-card', 'col-account', 'col-kw-text', 'btn-col-kw-add', 'col-kw-list', 'col-kw-meta',
    'col-hours', 'col-preset', 'col-rhythm', 'col-state', 'col-note', 'col-job', 'col-group',
    'btn-col-start', 'btn-col-pause', 'btn-col-resume', 'btn-col-stop',
    'col-fetched', 'col-accepted', 'col-dup', 'col-gate', 'col-invalid', 'col-fail', 'col-fail-kinds',
    'backlog-box', 'bl-state', 'bl-note', 'bl-pending', 'bl-shelved', 'bl-awaiting', 'bl-manual',
    'bl-exhausted', 'bl-kinds', 'btn-bl-start', 'btn-bl-pause', 'btn-bl-resume', 'btn-bl-stop',
  ];
  for (const id of need) assert(htmlIds.has(id), '缺少元素：' + id);
  const missing = [...usedIds].filter((id) => !htmlIds.has(id));
  equal(missing, [], '脚本引用了页面上不存在的 id');
  assert(/自动采集/.test(html) && /自动补上架/.test(html), '缺少区块标题');
});

test('D 组界面展示的是服务端字段：采集计数 / 跳过分类 / 失败分类 / 暂停原因 / 断点', () => {
  for (const key of [
    'totals.fetched', 'totals.accepted', 'totals.duplicate', 'totals.belowMin', 'totals.invalid', 'totals.failed',
    'stats.failKinds', 'statusText', 'pauseReasonText', 'resumeHint',
  ]) {
    assert(js.includes(key), '界面没有展示服务端的 ' + key);
  }
  assert(/跳过·重复/.test(html) && /跳过·不达标/.test(html), '跳过原因必须分两档写清');
  assert(/失败原因分类/.test(html), '失败要给出原因分类');
  assert(/待确认/.test(html), '结果未知要有「待确认」这一档，不能混进失败');
});

test('D 组补上架：积压数、已上架、待确认、需人工、到上限都要可见', () => {
  for (const key of ['buckets.pending', 'buckets.shelved', 'buckets.awaitingConfirm', 'buckets.manual', 'buckets.exhausted']) {
    assert(js.includes(key), '界面没有展示 ' + key);
  }
  assert(/待上架（积压）/.test(html), '积压数必须直接显示');
});

test('D 组路由在服务端都存在（含暂停/恢复/停止）', () => {
  const routes = [
    '/api/collection', '/api/collection/keywords/add', '/api/collection/keywords/remove',
    '/api/collection/start', '/api/collection/pause', '/api/collection/resume', '/api/collection/stop',
    '/api/backlog/start', '/api/backlog/pause', '/api/backlog/resume', '/api/backlog/stop',
  ];
  for (const r of routes) assert(server.includes("'" + r + "'"), '服务端缺少路由：' + r);
});

test('D 组事件推送：采集/补上架各自可增量刷新（不整页重拉）', () => {
  assert(js.includes("msg.type === 'collection'"), '缺少采集事件处理');
  assert(js.includes("msg.type === 'backlog'"), '缺少补上架事件处理');
  assert(domainSrc.includes("this.emit('collection'"), '编排层没有推送采集状态');
  assert(domainSrc.includes("this.emit('backlog'"), '编排层没有推送补上架状态');
  assert(server.includes('data: '), 'SSE 通道要存在（事件才能到达界面）');
});

test('D 组文案如实说明边界：只读平台、去重入库、单账号单任务、随窗口暂停', () => {
  assert(/去重/.test(html), '要说明去重');
  assert(/只写入本地库/.test(html), '采集只写本地库（不写平台）必须写明');
  assert(/同一账号同时只能跑一条任务链/.test(html), '要说明单账号单任务');
  assert(/关窗会暂停/.test(html), '要说明随窗口暂停');
  assert(/结果未知时不会自动重发/.test(html), '未知不重发必须写在页面上');
});

test('D 组样式已就位（关键词条目与窄输入框不会裸奔）', () => {
  for (const cls of ['.kw-list', '.kw-chip', '.input.narrow', '.btn.tiny', '.collect-grid']) {
    assert(css.includes(cls), '缺少样式：' + cls);
  }
});

summary();
