// 抓取与归一化。
// - fixture://<kind>：内置示例站点，离线可用
// - http(s)://：真实网页，带超时、UA、重定向与体积上限

import { renderFixture, fixtureGeneration, FIXTURE_EVERY_MS } from './fixtures.mjs';
import { htmlToLines, extractSignals, hashText } from './extract.mjs';

const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36 MiniMaxCode-WebWatch/1.0';
const MAX_BYTES = 4 * 1024 * 1024;

export function isFixtureUrl(url) {
  return typeof url === 'string' && url.startsWith('fixture://');
}

export function fixtureKindOf(url) {
  return String(url).slice('fixture://'.length).split('?')[0].trim();
}

/**
 * 抓一个目标，返回归一化后的正文与信号。
 * 失败时抛错，由调度器记录到目标状态，不中断整轮。
 */
export async function fetchTarget(target, options = {}) {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const externalSignal = options.signal ?? null;
  const startedAt = Date.now();

  if (isFixtureUrl(target.url)) {
    const kind = fixtureKindOf(target.url);
    const everyMs = Number(target.fixtureEveryMs) || FIXTURE_EVERY_MS;
    const generation = fixtureGeneration(kind, everyMs);
    const html = renderFixture(kind, generation);
    const lines = htmlToLines(html);
    return {
      ok: true,
      status: 200,
      finalUrl: target.url,
      html,
      lines,
      signals: extractSignals(lines, target.extract ?? 'auto'),
      hash: hashText(lines.join('\n')),
      fetchedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      source: 'fixture',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  // 宿主关闭插件时，外部 signal 会把在途抓取一起取消。
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  try {
    const response = await fetch(target.url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': USER_AGENT,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
    });
    const contentType = String(response.headers.get('content-type') ?? '');
    const text = await readBounded(response);
    const lines = htmlToLines(text);
    return {
      ok: response.ok,
      status: response.status,
      finalUrl: response.url || target.url,
      html: text,
      contentType,
      lines,
      signals: extractSignals(lines, target.extract ?? 'auto'),
      hash: hashText(lines.join('\n')),
      fetchedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      source: 'http',
    };
  } catch (error) {
    if (externalSignal?.aborted) {
      const failure = new Error('抓取已取消');
      failure.code = 'cancelled';
      throw failure;
    }
    const message = error?.name === 'AbortError'
      ? `抓取超时（${timeoutMs}ms）`
      : String(error?.message ?? error);
    const failure = new Error(message);
    failure.code = error?.name === 'AbortError' ? 'timeout' : 'fetch_failed';
    throw failure;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

async function readBounded(response) {
  const reader = response.body?.getReader?.();
  if (!reader) return await response.text();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
  }
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(merged);
}
