// 监控分类。页面侧与 Node 侧共用同一份定义。

export const CATEGORIES = [
  { key: 'price', label: '价格页', hint: '售价、折扣、套餐价格' },
  { key: 'stock', label: '库存页', hint: '库存数量、现货与缺货状态' },
  { key: 'notice', label: '公告页', hint: '服务公告、价格与安全通告' },
  { key: 'competitor', label: '竞品页', hint: '竞品定价与功能对比' },
  { key: 'jobs', label: '招聘页', hint: '岗位发布与薪资区间' },
];

export const CATEGORY_KEYS = CATEGORIES.map((c) => c.key);

export function categoryLabel(key) {
  return CATEGORIES.find((c) => c.key === key)?.label ?? key ?? '未分类';
}

export function isCategory(key) {
  return CATEGORY_KEYS.includes(key);
}

export const EXTRACT_MODES = [
  { key: 'auto', label: '自动识别（价格 + 库存 + 正文）' },
  { key: 'price', label: '只看价格' },
  { key: 'stock', label: '只看库存' },
  { key: 'text', label: '只看正文变化' },
];

export function isExtractMode(key) {
  return EXTRACT_MODES.some((m) => m.key === key);
}
