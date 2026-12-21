// @ts-check
// AIHOT 全球模型版 Mini App 的 Node 服务：拉 AIHOT 公开接口 → 打线索标签 → 落盘快照 → 给页面供数。

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

const API = 'https://aihot.news/api/v1/items';
const UA = 'aihot-api/2.0.0'; // AIHOT 要求程序同步用这个 User-Agent
const PAGE_SIZE = 30;

/** 区块定义：[键, 显示标题, 查询参数, 最多取几页] */
const SECTIONS = [
  ['selected7d', '精选 · 近 7 天', { mode: 'selected', window: '7d' }, 2],
  ['all24h', '全部动态 · 近 24 小时', { mode: 'all', window: '24h' }, 3],
];
const REGIONS = [['global', '全球'], ['cn', '国产'], ['both', '两者都有'], ['unknown', '未判定']];
const KIND_RULES = [
  ['release', /发布|推出|上线|开源|开放|亮相|面世|首发|登场|开测|公测|内测|问世/],
  ['upgrade', /升级|更新|新版|迭代|改进|换代/],
  ['ability', /实测|评测|跑分|基准|榜单|能力|性能|效果|突破|击败|超越/],
];

// 多词厂商名保持整条（按 | 切），避免拆出 "AI" 这种泛词把所有来源都误判成全球厂商
function wordList(text) {
  // 换行和 | 都是分隔符；多词厂商名整条保留，行首行尾的词也不会被粘成一条匹配不上的正则
  return text.split(String.fromCharCode(10)).join('|').split('|').map((word) => word.trim()).filter(Boolean);
}

const CN_WORDS = wordList(`
字节跳动|字节|豆包|Seedance|Seedream|Seed3D|Seed-World|Seed TTS|Seed-TTS|火山引擎|火山方舟|即梦
阿里|阿里云|通义|千问|Qwen|万相|DashScope|ModelScope|魔搭|百炼|DeepSeek|深度求索|Kimi|月之暗面|Moonshot
MiniMax|海螺|GLM|智谱|混元|腾讯|腾讯元宝|阶跃|StepFun|百川|文心|ERNIE|百度|讯飞|昆仑万维|天工|零一万物
面壁|MiniCPM|商汤|可灵|Kling|快手|书生|InternLM|InternVL|华为|盘古|Pangu|蚂蚁|京东|美团|小米
硅基流动|无问芯穹|生数|Vidu|PixVerse|扣子|Coze|夸克|智谱清言|国产|达摩院|TeleChat|XVERSE|LongCat
`);

const GLOBAL_WORDS = wordList(`
OpenAI|GPT|ChatGPT|Sora|Anthropic|Claude|Google|Gemini|DeepMind|Lyria|Gemma|Veo|Imagen|Meta|Llama|Muse
xAI|Grok|Mistral|Codestral|Magistral|Pixtral|Voxtral|Cohere|AI2|OLMo|Amazon|Nova|AWS|Microsoft|Phi|Copilot
Nvidia|Nemotron|Apple|Black Forest Labs|Runway|Stability AI|Stable Diffusion|Midjourney|ElevenLabs|Suno|Udio
Perplexity|Thinking Machines|Inkling|Base Labs|Databricks|DBRX|AI21|Jamba|Reka|Aleph Alpha|Sakana|Naver
HyperCLOVA|Hugging Face|OpenRouter|Ollama|Together AI|Fireworks AI|Groq|Cerebras|AMD|Intel|TSMC|Broadcom|Samsung
SK Hynix|Micron|Oracle|IBM|Salesforce|Adobe|Tesla|Replit|GitHub|Poolside|Character.AI
`);

const SPECIALS = '.*+?^()|[]' + String.fromCharCode(92);

function escapeRe(text) {
  let out = '';
  for (const ch of text) out += SPECIALS.includes(ch) ? String.fromCharCode(92) + ch : ch;
  return out;
}

function isPrintableAscii(word) {
  for (const ch of word) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

function wordRe(words) {
  const parts = words.map((word) =>
    isPrintableAscii(word) ? '(?<![A-Za-z0-9_])' + escapeRe(word) + '(?![A-Za-z0-9_])' : escapeRe(word),
  );
  return new RegExp(parts.join('|'), 'i');
}

const CN_RE = wordRe(CN_WORDS);
const GLOBAL_RE = wordRe(GLOBAL_WORDS);

/** 厂商归属线索：全球 / 国产 / 两者都有 / 未判定；判不了就是未判定，不硬分。 */
export function regionOf(...texts) {
  const text = texts.filter((t) => typeof t === 'string' && t).join(' ');
  const cn = CN_RE.test(text);
  const global = GLOBAL_RE.test(text);
  return cn && global ? 'both' : cn ? 'cn' : global ? 'global' : 'unknown';
}

/** 事件类型线索：只看标题，按 发布 > 升级 > 能力变化 > 其他 的顺序取第一个命中的。 */
export function kindOf(title) {
  for (const [key, pattern] of KIND_RULES) {
    if (pattern.test(title || '')) return key;
  }
  return 'other';
}

/** 只有 http/https 做成可点；其余返回 null，不回显原文。 */
export function safeHref(url) {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? trimmed : null;
  } catch {
    return null;
  }
}

export function publicItem(item) {
  // 归属只看标题 + 来源名：摘要里常拿竞品做对比（"对标 GPT-Image"），会把归属带偏
  const links = item.links || {};
  return {
    title: String(item.title ?? ''),
    summary: String(item.summary ?? ''),
    reason: String(item.reason ?? ''),
    source: String(item.source?.name ?? ''),
    original: safeHref(links.original),
    aihot: safeHref(links.aihot),
    publishedAt: item.publishedAt ?? null,
    score: item.score ?? null,
    selected: !!item.selected,
    region: regionOf(String(item.title ?? ''), item.source?.name),
    kind: kindOf(String(item.title ?? '')),
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const errorMessage = (error) => String((error && error.message) || error);

async function fetchJson(url, signal) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      });
    } catch (error) {
      if (attempt === 0 && !signal.aborted) {
        await sleep(1000);
        continue;
      }
      throw error;
    }
    if (res.ok) return await res.json();
    if (attempt === 0 && (res.status === 429 || res.status >= 500)) {
      const wait = Number(res.headers.get('retry-after'));
      await sleep(Number.isFinite(wait) && wait > 0 ? Math.min(wait, 30) * 1000 : 2000);
      continue;
    }
    throw new Error('aihot http ' + res.status);
  }
}

async function fetchSection(params, maxPages, signal) {
  const items = [];
  let cursor = null;
  let truncated = false;
  for (let page = 0; page < maxPages; page++) {
    const query = new URLSearchParams({ ...params, category: 'ai-models', lang: 'zh', limit: String(PAGE_SIZE) });
    if (cursor) query.set('cursor', cursor);
    const data = await fetchJson(API + '?' + query.toString(), signal);
    if (!data || !Array.isArray(data.items)) throw new Error('aihot response missing items'); // 解析不了是错误，不当成空数据
    items.push(...data.items);
    const more = !!(data.page && data.page.hasMore);
    cursor = (data.page && data.page.nextCursor) || null;
    truncated = more;
    if (!(more && cursor)) break; // 还有更多却没游标：停下来并保留 truncated 提示
  }
  return { items, truncated };
}

async function pullSnapshot(signal) {
  const sections = {};
  for (const [key, , params, maxPages] of SECTIONS) {
    sections[key] = await fetchSection(params, maxPages, signal);
  }
  return sections;
}

function sendJson(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
}

export async function start(context) {
  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
  const snapshotPath = join(context.dataDir, 'snapshot.json');

  let snapshot = null;
  try {
    const parsed = JSON.parse(await readFile(snapshotPath, 'utf8'));
    if (parsed && parsed.sections && typeof parsed.sections === 'object') snapshot = parsed;
  } catch {
    snapshot = null; // 没有或读不了：开页面时重新拉
  }

  let refreshInFlight = null;

  async function persist(snap) {
    await mkdir(context.dataDir, { recursive: true });
    const tmp = snapshotPath + '.' + randomUUID() + '.tmp';
    await writeFile(tmp, JSON.stringify(snap), 'utf8');
    await rename(tmp, snapshotPath); // 同目录临时文件 + rename：强杀也不会留半截文件
  }

  async function doRefresh() {
    const sections = await pullSnapshot(context.signal);
    const changed = !snapshot || JSON.stringify(snapshot.sections) !== JSON.stringify(sections);
    if (changed) {
      snapshot = { schema: 1, fetchedAt: new Date().toISOString(), sections };
      await persist(snapshot);
      context.logger.info('aihot.snapshot.updated');
    }
    return changed;
  }

  function refresh() {
    if (!refreshInFlight) {
      refreshInFlight = doRefresh().finally(() => {
        refreshInFlight = null;
      });
    }
    return refreshInFlight;
  }

  function payload(changed) {
    const sha256 = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
    const sections = {};
    for (const [key, title] of SECTIONS) {
      const sec = snapshot.sections[key] || { items: [], truncated: false };
      sections[key] = { title, truncated: !!sec.truncated, items: (sec.items || []).map(publicItem) };
    }
    return { ok: true, fetchedAt: snapshot.fetchedAt, sha256, changed, sections };
  }

  async function handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    if (request.method === 'GET' && url.pathname === '/') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      response.end(clientEntry);
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/data') {
      try {
        if (snapshot) {
          sendJson(response, 200, payload(false));
          return;
        }
        await refresh();
        sendJson(response, 200, payload(true));
      } catch (error) {
        context.logger.warn('aihot.data.error', { message: errorMessage(error).slice(0, 160) });
        sendJson(response, 502, { ok: false, error: '拉取 AIHOT 数据失败，请稍后点「刷新」重试' });
      }
      return;
    }
    if (request.method === 'POST' && url.pathname === '/api/refresh') {
      try {
        const changed = await refresh();
        sendJson(response, 200, payload(changed));
      } catch (error) {
        context.logger.warn('aihot.refresh.error', { message: errorMessage(error).slice(0, 160) });
        sendJson(response, 502, {
          ok: false,
          error: snapshot ? '刷新失败，页面仍是上次的快照；请稍后重试' : '拉取 AIHOT 数据失败，请稍后重试',
        });
      }
      return;
    }
    sendJson(response, 404, { ok: false, error: 'not_found' });
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      context.logger.warn('aihot.request.error', { message: errorMessage(error).slice(0, 160) });
      if (!response.headersSent) sendJson(response, 500, { ok: false, error: '服务出了点问题，请稍后重试' });
      else response.end();
    });
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('miniapp.runtime.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    await close(server);
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve();
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  });
}
