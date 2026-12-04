// A5 契约：账号行的"CPS 后台 / ZS 后台"走服务端注入登录态 + 自带浏览器打开。
// 实测依据见 docs/a5-backend-browser-evidence.md。
// 这里守住：入口调用正确的 API、不外泄 cookie、界面如实写明形态与登录态。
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
const server = read('miniapp/node/server.mjs');
const backend = read('miniapp/node/lib/backend.mjs');

test('账号行有两个后台入口按钮，带账号 id', () => {
  assert(js.includes('data-act="cps"'), '缺少 CPS 后台按钮');
  assert(js.includes('data-act="zs"'), '缺少 ZS 后台按钮');
  const cps = js.match(/data-act="cps" data-id="[^"]*"/g) || [];
  const zs = js.match(/data-act="zs" data-id="[^"]*"/g) || [];
  assert(cps.length >= 1 && zs.length >= 1, '入口按钮未带 data-id');
});

test('后台入口走本机 API，不硬编码外域、不 window.open、不 iframe', () => {
  assert(js.includes("'/api/backend/open'"), '前端没调 /api/backend/open');
  const urls = js.match(/https?:\/\//g) || [];
  equal(urls, [], '前端脚本出现外域地址');
  const area = js.slice(js.indexOf('function openBackend'), js.indexOf('function bind()'));
  assert(!area.includes('window.open('), '后台入口用了 window.open');
  assert(!/<iframe/i.test(html), '页面出现 iframe');
});

test('服务端有 /api/backend/open 路由并传 which', () => {
  assert(server.includes("p === '/api/backend/open'"), '服务端缺少路由');
  assert(server.includes('services.accounts.openBackend('), '路由未调 openBackend');
  assert(server.includes('which: String(body.which'), '路由未传 which');
});

test('目标 URL 只在服务端 backend.mjs，且是官方域与路径', () => {
  const cps = (backend.match(/cps: '([^']+)'/) || [])[1];
  const zs = (backend.match(/zs: '([^']+)'/) || [])[1];
  assert(cps && cps.startsWith('https://cps.kwaixiaodian.com/'), 'CPS 域不对');
  assert(zs && zs.startsWith('https://zs.kwaixiaodian.com/'), 'ZS 域不对');
  assert(cps.includes('/pc/promoter/'), 'CPS 路径不对');
  assert(zs.includes('/page/helper'), 'ZS 路径不对');
});

test('界面如实写明：可见浏览器窗口 + 复用该账号登录态', () => {
  assert(html.includes('backend-hint'), '缺少说明区');
  assert(html.includes('可见的浏览器窗口'), '没写明是可见窗口');
  assert(html.includes('复用该账号扫码保存的那一份'), '没写明登录态来源');
  assert(html.includes('重新授权'), '没写明登录失效怎么办');
  assert(html.includes('关闭 Mini App 时这些后台窗口会一起关闭'), '没写明窗口生命周期');
});

test('前端区分登录态有效与失效的提示', () => {
  assert(js.includes('data.atLogin'), '没用 atLogin 判断落点');
  assert(js.includes('登录态已失效'), '失效提示缺失');
  assert(js.includes('复用该账号登录态'), '成功提示缺失');
});

summary();
