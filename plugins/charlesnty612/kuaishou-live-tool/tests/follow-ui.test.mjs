// F 组 UI 对齐契约：四条判据（分区布局 / 信息层级 / 术语按钮 / 状态呈现）逐条可验。
// 静态检查抓「界面点了没反应」「术语自创」「状态缺失」这类断裂；真实浏览器行为另标待验证。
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

// —— 判据1：分区与布局（桌面版：弹幕区 + 右侧两个 Tab）——
test('布局：跟播独立分区，左侧弹幕 + 右侧关键词/场控两个 Tab', () => {
  assert(html.includes('id="follow-card"'), '缺少跟播分区');
  assert(html.includes('follow-grid'), '缺少左右分栏容器');
  assert(htmlIds.has('danmaku-list'), '缺少弹幕列表');
  assert(html.includes('data-tab="replies"'), '缺少关键词自动回复 Tab');
  assert(html.includes('data-tab="field"'), '缺少定时场控 Tab');
  assert(css.includes('.follow-grid') && css.includes('.follow-tabs'), '缺少跟播布局样式');
});

// —— 判据2：首屏信息层级（必看：监听状态与启停；折叠：规则明细在 Tab）——
test('信息层级：监听状态与启停按钮首屏可见，规则明细在 Tab 内', () => {
  assert(htmlIds.has('dm-state'), '首屏缺少监听状态');
  for (const id of ['btn-dm-start', 'btn-dm-pause', 'btn-dm-resume', 'btn-dm-stop']) {
    assert(htmlIds.has(id), '首屏缺少按钮：' + id);
  }
  const replyTabIdx = html.indexOf('id="follow-tab-replies"');
  const replyTableIdx = html.indexOf('id="reply-table"');
  assert(replyTabIdx > 0 && replyTableIdx > replyTabIdx, '关键词表格应折叠在 Tab 内');
  const fieldTabIdx = html.indexOf('id="follow-tab-field"');
  assert(fieldTabIdx > 0 && html.indexOf('id="field-msgs"') > fieldTabIdx, '场控文案应折叠在 Tab 内');
});

// —— 判据3：术语与按钮位置（逐字照搬桌面版）——
test('术语：关键词 Tab 的按钮文案与桌面版一致', () => {
  for (const term of ['关键词自动回复', '添加', '删除选中', '切换选中 (启用⇄停用)', '全部启用', '全部停用', '一键导入']) {
    assert(html.includes(term), '缺少桌面版术语：' + term);
  }
});
test('术语：场控 Tab 与弹幕区的按钮文案与桌面版一致', () => {
  for (const term of ['定时场控', '场控文案 (一条一行)', '保存文案', '开启场控', '停止场控', '手动 @ 回复']) {
    assert(html.includes(term), '缺少桌面版术语：' + term);
  }
});
test('手填 ID 校验入口与提示就位', () => {
  assert(htmlIds.has('follow-live-id'), '缺少手填直播间 ID 输入框');
  assert(htmlIds.has('btn-follow-ensure'), '缺少校验按钮');
  assert(js.includes('纯数字'), '非法输入提示缺少「纯数字」口径');
});

// —— 判据4：状态呈现（三态 / 暂停原因 / 进度）——
test('状态呈现：监听三态 + 暂停原因 + 进度都取服务端值', () => {
  assert(js.includes("st === 'running' ? '监听中'"), '缺少运行中三态文案');
  assert(js.includes("st === 'paused' ? '已暂停'"), '缺少暂停三态文案');
  assert(js.includes('dm-progress'), '缺少进度落点');
  assert(js.includes('pauseReasonText'), '暂停原因没有读服务端字段');
  assert(htmlIds.has('dm-note'), '暂停原因提示缺落点');
});
test('状态呈现：场控有状态/暂停原因/进度六格', () => {
  assert(js.includes("st === 'running' ? '场控中'"), '缺少场控运行三态');
  for (const id of ['field-idx', 'field-total', 'field-round', 'field-sent', 'field-resume']) {
    assert(htmlIds.has(id), '缺少场控进度格：' + id);
  }
  assert(js.includes('field-resume'), '场控进度没有渲染');
});

// —— 接口与安全边界 ——
test('F 组所有接口在服务端都有路由', () => {
  const routes = [
    '/api/follow/replies', '/api/follow/replies/add', '/api/follow/replies/import',
    '/api/follow/replies/update', '/api/follow/replies/delete', '/api/follow/replies/toggle',
    '/api/follow/field-msgs', '/api/follow/field-msgs/save', '/api/follow/live/ensure',
    '/api/follow/reply/manual', '/api/follow/danmaku', '/api/follow/danmaku/start',
    '/api/follow/danmaku/pause', '/api/follow/danmaku/resume', '/api/follow/danmaku/stop',
    '/api/follow/field-control', '/api/follow/field-control/start', '/api/follow/field-control/pause',
    '/api/follow/field-control/resume', '/api/follow/field-control/stop',
  ];
  const missing = routes.filter((r) => !server.includes("'" + r + "'"));
  equal(missing, [], '服务端缺少 F 组路由：' + JSON.stringify(missing));
});
test('前端只调用本机相对路径，无内联事件处理器', () => {
  equal(js.match(/https?:\/\//g) || [], [], '前端出现外部地址');
  equal(html.match(/\son(click|change|input|submit)=/g) || [], [], '出现内联事件处理器');
});

summary();
