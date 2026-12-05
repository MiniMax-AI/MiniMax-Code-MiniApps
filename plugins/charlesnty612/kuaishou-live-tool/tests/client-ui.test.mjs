// 前端契约：页面元素与脚本引用必须对得上，选品区不能只在服务端有实现。
//
// 这类静态检查抓的是"界面点了没反应"的最常见原因：脚本拿了一个页面上不存在的 id，
// 或者新增接口只写了服务端、忘了挂路由。它替代不了真实浏览器验证，但能在每次
// 回归里零成本地挡住整类断裂。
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

test('脚本引用的每个元素 id 都存在于页面', () => {
  const missing = [...usedIds].filter((id) => !htmlIds.has(id));
  equal(missing, [], '脚本引用了页面上不存在的 id');
});

test('选品区五个板块都在页面上', () => {
  for (const id of ['cat-keyword', 'cat-result-table', 'import-text', 'fixed-table', 'local-table']) {
    assert(htmlIds.has(id), '缺少元素：' + id);
  }
  assert(html.includes('选品 · 搜索商品池'), '缺少搜索区标题');
  assert(html.includes('固定商品区'), '缺少固定商品区');
  assert(html.includes('本地库'), '缺少本地库区');
});

test('本地库三档过滤的档位文案齐全', () => {
  assert(html.includes('>全部<'), '缺少"全部"档');
  assert(html.includes('只看待上货架'), '缺少"待上货架"档');
  assert(html.includes('只看待手动授权'), '缺少"待手动授权"档');
});

test('清空按钮走二次确认，且文案写明不可撤销', () => {
  assert(htmlIds.has('btn-local-clear'), '缺少清空按钮');
  assert(js.includes('此操作不可撤销'), '清空确认文案缺少"不可撤销"');
  assert(js.includes('confirm: true'), '清空请求没有带确认标记');
  // 必须问两次：一次说清后果，一次防手滑
  const roundTrips = (js.match(/window\.confirm\('清空本地库会删除全部/g) || []).length
    + (js.match(/window\.confirm\('再确认一次/g) || []).length;
  equal(roundTrips, 2, '清空的确认次数不是两次');
});

test('重试授权的前端文案不许出现"已上架"', () => {
  const idx = js.indexOf('retry-auth');
  assert(idx > 0, '找不到重试授权请求');
  assert(!js.includes('已上架'), '前端文案出现了"已上架"这类美化措辞');
  assert(js.includes('并没有上架') || js.includes('retry-note'), '缺少如实反馈的落点');
});

test('选品相关接口在服务端都有路由', () => {
  const routes = [
    '/api/catalog', '/api/catalog/search', '/api/catalog/refine', '/api/catalog/add-local',
    '/api/catalog/import', '/api/catalog/fixed/add', '/api/catalog/fixed/delete',
    '/api/catalog/local/delete', '/api/catalog/local/clear', '/api/catalog/retry-auth',
    '/api/catalog/mark-auth',
  ];
  const missing = routes.filter((r) => !server.includes("'" + r + "'"));
  equal(missing, [], '服务端缺少路由');
});

test('前端只调用本机相对路径，不直连外部域', () => {
  const urls = js.match(/https?:\/\//g) || [];
  equal(urls, [], '前端脚本里出现了外部地址');
  assert(js.includes("'/api/"), '前端没有走本机接口');
});

test('页面没有内联事件处理器（统一走 addEventListener）', () => {
  const inline = html.match(/\son(click|change|input|submit)=/g) || [];
  equal(inline, [], '页面里出现了内联事件处理器');
});

test('选品样式已就位（表格与提示不会裸奔）', () => {
  for (const cls of ['.form-grid', '.compact-table', '.tag-warn', '.note', '.result-list']) {
    assert(css.includes(cls), '缺少样式：' + cls);
  }
});


// ---------------------------------------------------------------------------
// S2 中控区契约：界面必须能真的走完「加货架 → 上车/下车 → 讲解 → 读车 → 结算」
// ---------------------------------------------------------------------------
test('中控区六个动作的按钮都在页面上', () => {
  const ids = ['btn-live-probe', 'btn-shelf-add', 'btn-cart-read', 'btn-cart-add',
    'btn-cart-remove', 'btn-cart-explain', 'btn-cart-settle', 'btn-cart-settle-run'];
  const missing = ids.filter((id) => !htmlIds.has(id));
  equal(missing, [], '缺少中控按钮');
  assert(html.includes('直播中控'), '缺少中控区标题');
});

test('中控区把货架三态如实展示（"待确认"不许写成失败）', () => {
  assert(js.includes('待确认（未重发）'), '缺少"待确认（未重发）"这一档文案');
  assert(js.includes("success: '已上货架'"), '缺少成功档');
  assert(js.includes("failure: '上货架失败'"), '缺少失败档');
  // 待确认不能被归到失败分支：把它写在 failure 文案里就是美化口径
  assert(!js.includes("unknown: '上货架失败'"), '"待确认"被写成了失败');
});

test('写操作前有二次确认（上车、下车、执行结算）', () => {
  assert(js.includes('挂到小黄车'), '上车缺少确认文案');
  assert(js.includes('从小黄车取下'), '下车缺少确认文案');
  assert(js.includes('执行结算会做两件真实的写操作'), '结算缺少确认文案');
  // 试运行不许要确认（它不发写）
  assert(js.includes('settleCart(true)') && js.includes('settleCart(false)'), '试运行与执行结算没有分开');
});

test('中控接口在服务端都有路由', () => {
  const routes = ['/api/live/probe', '/api/live/clear', '/api/cart/shelve', '/api/cart',
    '/api/cart/add', '/api/cart/remove', '/api/cart/explain', '/api/cart/explaining', '/api/cart/settle'];
  const missing = routes.filter((r) => !server.includes("'" + r + "'"));
  equal(missing, [], '服务端缺少中控路由');
});

test('读车失败时界面明确说"读不到"，不渲染成空车', () => {
  assert(js.includes('读车失败：'), '读车失败缺少提示');
  assert(js.includes('件成交读不到（已保留）'), '成交读不到时必须说"已保留"');
});

test('中控样式已就位（三态标签与两栏布局）', () => {
  for (const cls of ['.tag-bad', '.live-grid', '.live-box']) {
    assert(css.includes(cls), '缺少样式：' + cls);
  }
});


// ---------------------------------------------------------------------------
// 讲解轮换（E1/E3/E4/E6）：界面要能开始/暂停/停止，并看见当前与下一个
// ---------------------------------------------------------------------------
test('轮换区四个按钮与六个状态格都在页面上', () => {
  const ids = ['btn-rot-start', 'btn-rot-pause', 'btn-rot-resume', 'btn-rot-stop',
    'rot-state', 'rot-current', 'rot-next', 'rot-remaining', 'rot-round', 'rot-pace', 'rot-pinned'];
  const missing = ids.filter((id) => !htmlIds.has(id));
  equal(missing, [], '缺少轮换控件');
  assert(html.includes('讲解轮换'), '缺少轮换区标题');
});

test('轮换的状态、当前/下一个、剩余与已升级都在界面上取服务端值', () => {
  for (const key of ['currentId', 'nextId', 'remaining', 'roundNo', 'pinned', 'tooFastStreak', 'holdMs']) {
    assert(js.includes('view.' + key), '界面没有展示服务端的 ' + key);
  }
  // 按钮可用性必须跟着真实状态走，不能只靠本地猜测
  assert(js.includes("status !== 'running'") || js.includes("status === 'running'"), '按钮可用性未跟状态联动');
});

test('轮换接口在服务端都有路由', () => {
  const routes = ['/api/rotation', '/api/rotation/start', '/api/rotation/pause', '/api/rotation/resume', '/api/rotation/stop'];
  const missing = routes.filter((r) => !server.includes("'" + r + "'"));
  equal(missing, [], '服务端缺少轮换路由');
});

test('开始轮换前有二次确认，且说明是真实写操作', () => {
  assert(js.includes('开始讲解轮换？'), '缺少开始轮换的确认文案');
  assert(js.includes('真实的平台写操作'), '确认文案没说清这是真实写操作');
});

test('退避与停线原因如实显示（不把"停下"画成"在跑"）', () => {
  assert(js.includes('退避到'), '缺少退避说明');
  assert(js.includes('view.reason'), '停线原因没有展示落点');
});

test('轮换样式已就位', () => {
  for (const cls of ['.rot-grid', '.rot-cell', '.rot-v']) {
    assert(css.includes(cls), '缺少样式：' + cls);
  }
});

summary();
