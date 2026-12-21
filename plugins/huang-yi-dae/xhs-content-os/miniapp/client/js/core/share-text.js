// 平台分享文本的拆分与清洗。独立成纯函数模块，便于 Node 直接验证，不依赖 DOM。
const SHARE_NOISE_PATTERNS = [
  /复制(?:打开|这段|此)[^，,。；;!！?？\n]*?(?:小红书|抖音|快手|APP|应用|查看|打开)[^，,。；;!！?？\n]*/gi,
  /(?:打开|看看|查看)(?:小红书|抖音|快手)(?:查看|看看|打开|APP|应用)?/gi,
  /长按复制[^，,。；;!！?？\n]*/gi,
  /点击链接直接打开[^，,。；;!！?？\n]*/gi,
  /(?:打开|下载)(?:APP|应用)(?:查看)?/gi,
];
const SHARE_NOISE_WORDS = [
  '小红书', '抖音', '快手', '看看TA的主页', '分享至', '复制口令',
  '看看这篇笔记', '看看这篇', '这篇笔记', '看看这条', '笔记详情',
];

export function extractUrls(text) {
  const matches = String(text || '').match(/https?:\/\/[^\s<>"'）)】」。，、；！？]+/gi) || [];
  const cleaned = [];
  for (const match of matches) {
    const url = match.replace(/[.,;:!?]+$/, '');
    if (url && !cleaned.includes(url)) cleaned.push(url);
  }
  return cleaned;
}

export function stripShareText(text) {
  let rest = String(text || '');
  let sawNoise = false;
  for (const pattern of SHARE_NOISE_PATTERNS) {
    const before = rest;
    rest = rest.replace(pattern, ' ');
    if (rest !== before) sawNoise = true;
  }
  // 只有在已经出现分享噪声时才清理固定文案和口令残留，真实想法里的词汇与数字不动。
  if (!sawNoise) return rest.replace(/\s+/g, ' ').trim();
  for (const word of SHARE_NOISE_WORDS) rest = rest.split(word).join(' ');
  rest = rest.replace(/[a-z]{2,8}:\/+/gi, ' ');
  rest = rest.replace(/\b\d+(?:\.\d+)?\b/g, ' ');
  rest = rest.replace(/[，,。.；;：:!！?？、/\\|·~]+/g, ' ');
  return rest.replace(/\s+/g, ' ').trim();
}

export function splitShareText(raw) {
  const text = String(raw || '').replace(/\r\n?/g, '\n').trim();
  const urls = extractUrls(text);
  let remainder = text;
  for (const url of urls) remainder = remainder.split(url).join('\n');
  const ownWords = remainder.split('\n').map(stripShareText).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  return { text, urls, ownWords };
}
