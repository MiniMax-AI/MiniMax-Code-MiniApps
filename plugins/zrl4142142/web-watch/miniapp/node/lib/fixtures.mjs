// 内置「示例站点」：保证离线也能跑通整条链路（抓取 → 差异 → 快照 → 推送）。
// fixture://<kind> 由 fetcher 直接渲染，不经过 HTTP，因此不受端口鉴权守卫影响。

const offsets = new Map();

export const FIXTURE_KINDS = ['price', 'stock', 'notice', 'competitor', 'jobs'];

export const FIXTURE_EVERY_MS = 30_000;

export function fixtureLabel(kind) {
  return {
    price: '示例价格页',
    stock: '示例库存页',
    notice: '示例公告页',
    competitor: '示例竞品页',
    jobs: '示例招聘页',
  }[kind] ?? `示例 ${kind}`;
}

export function bumpFixture(kind, delta = 1) {
  offsets.set(kind, (offsets.get(kind) ?? 0) + delta);
  return offsets.get(kind);
}

export function fixtureOffset(kind) {
  return offsets.get(kind) ?? 0;
}

/** 当前代次：时间片 + 手动偏移。同代次内容完全一致，便于验证「无变化」。 */
export function fixtureGeneration(kind, everyMs = FIXTURE_EVERY_MS) {
  return Math.floor(Date.now() / everyMs) + (offsets.get(kind) ?? 0);
}

function page(title, body, generation) {
  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>${title}</title></head>
<body>
<h1>${title}</h1>
${body}
<hr>
<footer>页面版本 generation=${generation}</footer>
</body>
</html>`;
}

function priceFixture(generation) {
  const drift = (generation % 9) - 4;
  const pro = 199 + drift * 10;
  const team = 1299 + drift * 50;
  const stock = generation % 3 === 0 ? '缺货' : '现货';
  const body = `
<table>
<tr><th>商品</th><th>价格</th><th>状态</th></tr>
<tr><td>智能体 Pro 月度订阅</td><td>¥${pro.toFixed(2)}</td><td>在售</td></tr>
<tr><td>智能体 Team 月度订阅</td><td>¥${team.toFixed(2)}</td><td>在售</td></tr>
<tr><td>企业版年度授权</td><td>¥${(8999 + drift * 200).toFixed(2)}</td><td>${stock}</td></tr>
</table>
<p>促销：年付立减 ${100 + Math.abs(drift) * 20} 元，优惠截止 2026-12-31。</p>`;
  return page('示例价格页 · 订阅定价', body, generation);
}

function stockFixture(generation) {
  const items = [
    ['SKU-1001', 'MiniMax-M3 订阅年卡', 120 - (generation % 17)],
    ['SKU-1002', '智能体 Pro 月卡', 500 - (generation % 41)],
    ['SKU-1003', '企业版授权席位', 60 - (generation % 11)],
    ['SKU-1004', 'API 充值包 100 万 token', 300 - (generation % 29)],
  ];
  const rows = items.map(([sku, name, qty]) => {
    const state = qty <= 0 ? '缺货' : qty < 20 ? '库存紧张' : '现货充足';
    return `<tr><td>${sku}</td><td>${name}</td><td>${Math.max(0, qty)}</td><td>${state}</td></tr>`;
  }).join('\n');
  const body = `
<table>
<tr><th>SKU</th><th>商品</th><th>库存数量</th><th>库存状态</th></tr>
${rows}
</table>
<p>仓库：华东主仓，库存同步时间 ${new Date().toISOString().slice(0, 10)}。</p>`;
  return page('示例库存页 · 实时库存', body, generation);
}

function noticeFixture(generation) {
  const pool = [
    '【服务公告】智能体调度集群将于 12-26 02:00 进行滚动升级，期间可能短暂不可用。',
    '【价格公告】月度订阅套餐价格调整，新价格自 2027-01-01 起生效。',
    '【安全公告】已修复一个权限校验边界问题，建议尽快升级到最新版本。',
    '【功能公告】新增「常驻型应用」能力，支持后台定时任务与页面常驻。',
    '【维护公告】企业版 API 网关将于 12-28 凌晨进行证书轮换。',
  ];
  const offset = generation % pool.length;
  const items = [0, 1, 2].map((i) => pool[(offset + i) % pool.length]);
  const body = `
<h2>最新公告</h2>
<ul>
${items.map((t) => `<li>${t}</li>`).join('\n')}
</ul>
<p>共 ${3 + (generation % 4)} 条公告，最新一条发布于 ${new Date(Date.now() - generation * 60000).toISOString().replace('T', ' ').slice(0, 16)}。</p>`;
  return page('示例公告页 · 服务与价格公告', body, generation);
}

function competitorFixture(generation) {
  const drift = (generation % 7) - 3;
  const body = `
<table>
<tr><th>竞品</th><th>月付价格</th><th>年付价格</th><th>模型</th></tr>
<tr><td>竞品 A</td><td>¥${(219 + drift * 5).toFixed(2)}</td><td>¥${(2099 + drift * 50).toFixed(2)}</td><td>自研 M3</td></tr>
<tr><td>竞品 B</td><td>¥${(188 + drift * 8).toFixed(2)}</td><td>¥${(1799 + drift * 40).toFixed(2)}</td><td>外部模型</td></tr>
<tr><td>竞品 C</td><td>¥${(268 - drift * 4).toFixed(2)}</td><td>¥${(2599 - drift * 60).toFixed(2)}</td><td>混合路由</td></tr>
</table>
<p>竞品 A 本${generation % 2 === 0 ? '周' : '月'}发布新定价页，标题为「Pro 套餐全面升级」。</p>`;
  return page('示例竞品页 · 竞品定价追踪', body, generation);
}

function jobsFixture(generation) {
  const pool = [
    ['高级前端工程师', '上海', '45K-70K', '常驻应用 / 前端'],
    ['Node 服务端工程师', '北京', '40K-65K', '常驻应用 / Node'],
    ['Agent 平台产品经理', '杭州', '35K-55K', 'Mini App'],
    ['MCP 工具链工程师', '深圳', '38K-60K', '工具生态'],
    ['数据可视化设计师', '远程', '30K-45K', '监控台'],
  ];
  const count = 3 + (generation % 3);
  const items = pool.slice(0, count);
  const body = `
<h2>在招岗位（${count}）</h2>
<ul>
${items.map(([title, city, salary, tag]) => `<li>${title} · ${city} · ${salary} · ${tag}</li>`).join('\n')}
</ul>
<p>最新发布：${pool[generation % pool.length][0]}，发布于 ${new Date(Date.now() - generation * 120000).toISOString().replace('T', ' ').slice(0, 16)}。</p>`;
  return page('示例招聘页 · 技术岗位', body, generation);
}

const RENDERERS = {
  price: priceFixture,
  stock: stockFixture,
  notice: noticeFixture,
  competitor: competitorFixture,
  jobs: jobsFixture,
};

export function renderFixture(kind, generation) {
  const render = RENDERERS[kind];
  if (!render) throw new Error(`unknown_fixture:${kind}`);
  return render(generation);
}
