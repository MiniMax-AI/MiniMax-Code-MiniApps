// 界面契约（长驻任务）：页面元素、脚本字段、窗口卸载钩子、路由必须对得上。
//
// 静态无法替代真实浏览器，但能挡住「界面永远显示运行中」这类最常见断裂：
// 元素不存在、脚本拿了服务端没下发的字段、暂停入口没挂上。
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

const htmlIds = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
const usedIds = new Set([...js.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]));

test('S5 长驻任务区块的元素都在页面上，脚本引用的 id 全部存在', () => {
  for (const id of ['jobs-box', 'jobs-state', 'jobs-note', 'jobs-list']) {
    assert(htmlIds.has(id), '缺少元素：' + id);
  }
  const missing = [...usedIds].filter((id) => !htmlIds.has(id));
  equal(missing, [], '脚本引用了页面上不存在的 id');
  assert(/长驻任务/.test(html), '缺少长驻任务区标题');
});

test('S5 界面展示的是服务端字段：状态、暂停原因、断点、随窗口声明', () => {
  for (const key of ['statusText', 'pauseReasonText', 'resumeHint', 'windowBound', 'cursorSummary']) {
    assert(js.includes('job.' + key), '界面没有展示服务端的 ' + key);
  }
  assert(/暂停原因/.test(js) && /恢复后从哪继续/.test(js), '暂停原因与断点必须同屏可见');
  assert(/Long|长驻/.test(js) || js.includes('renderJobs'), '缺少长驻任务渲染入口');
});

test('S5 窗口卸载时发暂停请求（尽力而为），不靠一次请求成功来保证状态', () => {
  assert(js.includes("addEventListener('pagehide'"), '缺少页面卸载钩子');
  assert(js.includes('/api/jobs/suspend'), '卸载钩子没有调用暂停入口');
  assert(js.includes('keepalive: true'), '卸载阶段需要 keepalive 才有机会发出请求');
  assert(/启动对账|owner/.test(js), '界面应说明有兜底对账（不能只说「关窗会暂停」）');
});

test('S5 长驻任务路由在服务端都存在', () => {
  for (const r of ['/api/jobs', '/api/jobs/suspend']) {
    assert(server.includes("'" + r + "'"), '服务端缺少路由：' + r);
  }
});

test('S5 页面文案如实说明「只读对账」与「不残留幽灵运行态」', () => {
  assert(/只读对账/.test(html), '页面应说明恢复前只读对账');
  assert(/幽灵/.test(html), '页面应说明不会残留幽灵运行态');
  assert(/随窗口暂停/.test(html), '页面应说明随窗口暂停的语义');
});

test('S5 长驻任务样式已就位（状态与字段不会裸奔）', () => {
  for (const cls of ['.job-list', '.job-row', '.job-k', '.job-v', '.job-head']) {
    assert(css.includes(cls), '缺少样式：' + cls);
  }
});

summary();
