// 首次启动写入的默认监控目标。
// 5 个「示例站点」用 fixture:// 协议，保证离线也能跑通整条链路；
// 再加一个真实公开页面，验证真实抓取路径。

export function defaultTargets() {
  return [
    {
      id: 'seed-price',
      name: '示例 · 订阅价格页',
      category: 'price',
      url: 'fixture://price',
      extract: 'price',
      intervalSec: 30,
      enabled: true,
      fixture: true,
    },
    {
      id: 'seed-stock',
      name: '示例 · 实时库存页',
      category: 'stock',
      url: 'fixture://stock',
      extract: 'stock',
      intervalSec: 30,
      enabled: true,
      fixture: true,
    },
    {
      id: 'seed-notice',
      name: '示例 · 服务公告页',
      category: 'notice',
      url: 'fixture://notice',
      extract: 'auto',
      intervalSec: 45,
      enabled: true,
      fixture: true,
    },
    {
      id: 'seed-competitor',
      name: '示例 · 竞品定价页',
      category: 'competitor',
      url: 'fixture://competitor',
      extract: 'price',
      intervalSec: 60,
      enabled: true,
      fixture: true,
    },
    {
      id: 'seed-jobs',
      name: '示例 · 招聘岗位页',
      category: 'jobs',
      url: 'fixture://jobs',
      extract: 'auto',
      intervalSec: 60,
      enabled: true,
      fixture: true,
    },
    {
      id: 'seed-books',
      name: 'Books to Scrape · 真实价格页',
      category: 'price',
      url: 'https://books.toscrape.com/',
      extract: 'price',
      intervalSec: 300,
      enabled: true,
      fixture: false,
    },
  ];
}
