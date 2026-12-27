// HTML → 文本行，以及价格 / 库存 / 日期等关键信号抽取。
// 不依赖任何三方库：只做「去标签 + 实体解码 + 行归一」。

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  mdash: '—', ndash: '–', hellip: '…', middot: '·',
  laquo: '«', raquo: '»', ldquo: '“', rdquo: '”',
  lsquo: '‘', rsquo: '’', copy: '©', reg: '®',
  trade: '™', deg: '°', times: '×', divide: '÷',
  yuan: '¥', pound: '£', euro: '€', dollar: '$',
  bull: '•', dagger: '†', permil: '‰',
};

export function decodeEntities(text) {
  return String(text).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]{1,31});/g, (match, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    const key = body.toLowerCase();
    return Object.prototype.hasOwnProperty.call(ENTITIES, key) ? ENTITIES[key] : match;
  });
}

const BLOCK_END = /<\/(p|div|li|tr|h[1-6]|section|article|header|footer|td|th|dd|dt|blockquote|pre|figure|figcaption|nav|ul|ol|table|thead|tbody|tfoot|form|label|option|aside|main|span|br|hr)\s*>/gi;

/**
 * 把 HTML 压成归一化文本行。
 * 折叠空白、丢弃空行 —— 空行会让每次抓取都产生假差异。
 */
export function htmlToLines(html) {
  let s = String(html ?? '');
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  s = s.replace(/<(script|style|noscript|svg|template|iframe)\b[^>]*>/gi, ' ');
  s = s.replace(/<(br|hr)\b[^>]*>/gi, '\n');
  s = s.replace(BLOCK_END, '\n');
  s = s.replace(/<[^>]+>/g, ' ');
  s = decodeEntities(s);
  const lines = s
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t 　]+/g, ' ').trim())
    .filter((line) => line.length > 0);
  return lines;
}

export function hashText(text) {
  // FNV-1a 32bit，够用的内容指纹。
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

const PRICE_RE = /(?:[¥￥$€£₩])\s?\d[\d,]*(?:\.\d{1,2})?|\d[\d,]*(?:\.\d{1,2})?\s?(?:元|美元|块|CNY|RMB|USD|EUR|JPY)/g;
const STOCK_RE = /(库存|现货|有货|缺货|售罄|补货|到货|上架|下架|stock|in stock|out of stock|available|unavailable|sold out|backorder|pre[- ]?order)/i;
const DATE_RE = /\b(20\d{2}[-/年]\d{1,2}[-/月]\d{1,2}日?|\d{1,2}[-/月]\d{1,2}日)\b/g;

/**
 * 抽取页面里的关键信号。extract 决定重点，但三种都抽，返回结构一致。
 */
export function extractSignals(lines, extract = 'auto') {
  const prices = [];
  const stock = [];
  const dates = [];
  const total = lines.length;

  lines.forEach((text, index) => {
    if (text.length > 400) return;
    if (extract === 'text' || extract === 'auto' || extract === 'price') {
      const found = text.match(PRICE_RE);
      if (found) {
        for (const value of found.slice(0, 4)) {
          prices.push({ value: value.trim(), line: index + 1, text: text.slice(0, 160) });
        }
      }
    }
    if (extract === 'text' || extract === 'auto' || extract === 'stock') {
      if (STOCK_RE.test(text)) {
        const state = /缺货|售罄|unavailable|sold out|out of stock/i.test(text) ? '缺货'
          : /补货|到货|backorder|pre[- ]?order/i.test(text) ? '待补货'
          : /下架/i.test(text) ? '已下架'
          : /现货|有货|in stock|available/i.test(text) ? '有货' : '状态变化';
        stock.push({ state, line: index + 1, text: text.slice(0, 160) });
      }
    }
    if (extract !== 'stock') {
      const found = text.match(DATE_RE);
      if (found) {
        for (const value of found.slice(0, 3)) {
          dates.push({ value: value, line: index + 1 });
        }
      }
    }
  });

  return { prices, stock, dates, lineCount: total };
}

/** 生成一行人类可读的变更摘要。 */
export function describeSignals(signals) {
  const parts = [];
  if (signals.prices.length) {
    const sample = signals.prices.slice(0, 3).map((p) => p.value).join(' / ');
    parts.push(`价格 ${signals.prices.length} 处（${sample}）`);
  }
  if (signals.stock.length) {
    const states = [...new Set(signals.stock.map((s) => s.state))].join('、');
    parts.push(`库存 ${signals.stock.length} 处（${states}）`);
  }
  if (signals.dates.length) {
    parts.push(`日期 ${signals.dates.length} 处`);
  }
  if (!parts.length) parts.push('正文内容变化');
  return parts.join('，');
}
