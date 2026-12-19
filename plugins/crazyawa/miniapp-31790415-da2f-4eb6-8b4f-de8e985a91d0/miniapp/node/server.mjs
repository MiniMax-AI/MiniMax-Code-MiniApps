import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

import { createStore } from './store.mjs';
import { parseNumberedText, resolveTargets } from './parse.mjs';
import { findKnowledgeEntry } from './knowledge.mjs';

const SURFACE_PATH = '/dashboard';
const STATUS_VALUES = new Set(['unmarked', 'mastered', 'review']);

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  response.end(body);
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new Error('payload_too_large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('invalid_json');
  }
}

function stripCodeFence(code) {
  let text = String(code ?? '').trim();
  text = text.replace(/^```[a-zA-Z0-9]*\s*\n?/, '');
  text = text.replace(/\n?```\s*$/, '');
  return text.trim();
}

/** Split the agent reply into the confirmed three sections. */
export function parseAgentExplanation(text) {
  const raw = String(text ?? '').trim();
  const iSummary = raw.indexOf('【简明解释】');
  const iCode = raw.indexOf('【示例代码】');
  const iPitfalls = raw.indexOf('【易错点】');

  if (iSummary < 0 || iCode < 0 || iPitfalls < 0 || !(iSummary < iCode && iCode < iPitfalls)) {
    return { summary: raw, code: '', pitfalls: [], formatted: false };
  }

  const summary = raw.slice(iSummary + '【简明解释】'.length, iCode).trim();
  const code = stripCodeFence(raw.slice(iCode + '【示例代码】'.length, iPitfalls));
  const pitfalls = raw
    .slice(iPitfalls + '【易错点】'.length)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.replace(/^[-*•]\s*/, '').replace(/^\d+[.、)]\s*/, ''))
    .filter(Boolean);

  return { summary, code, pitfalls, formatted: true };
}

function buildAgentPrompt(item) {
  const parts = [
    '你是 Java 学习复盘助手。请为下面这条编号学习条目写一份中文讲解，供用户复习使用。',
    '只输出下面三段，不要调用任何工具，不要提问，不要输出任何其它内容。',
    '',
    '【简明解释】',
    '（3 到 6 句：先说它是什么，再说关键机制，最后给出判断标准）',
    '',
    '【示例代码】',
    '（一段可编译的 Java 代码，用 ```java 围栏包裹，不超过 20 行）',
    '',
    '【易错点】',
    '（2 到 4 条，每条单独一行，以 "- " 开头）',
    '',
    `条目编号：${item.number}`,
    `条目标题：${item.title}`,
  ];
  if (item.body) parts.push(`条目内容：\n${item.body}`);
  return parts.join('\n');
}

function describeError(error) {
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'agent_failed';
  if (code === 'NOT_PERMITTED') {
    return { code, message: '当前未授权本 Mini App 使用 Agent，请在插件权限里开启「Agent 运行」后再生成。' };
  }
  if (code === 'PERMISSION_DENIED') {
    return { code, message: '「Agent 运行」权限已被关闭，请在插件设置里重新开启。' };
  }
  if (code === 'BUSY' || code === 'AGENT_UNAVAILABLE') {
    return { code, message: '本机 Agent 正忙，请稍后重试。' };
  }
  return { code, message: '生成失败，请重试。' };
}

export async function start(context) {
  const clientDir = join(context.pluginRoot, 'miniapp/client');
  const clientEntry = await readFile(join(clientDir, 'index.html'));
  const stylesEntry = await readFile(join(clientDir, 'styles.css'));
  const scriptEntry = await readFile(join(clientDir, 'app.js'));

  const store = await createStore(context);
  /** itemId -> { sessionId, requestId, request } for a paused agent questionnaire. */
  const pendingQuestions = new Map();
  const busyItems = new Set();

  async function applyAgentResult(item, result) {
    if (result?.pendingQuestion) {
      const pending = result.pendingQuestion;
      pendingQuestions.set(item.id, {
        sessionId: result.sessionId,
        requestId: pending.requestId,
        request: pending.request,
      });
      return {
        ok: false,
        error: { code: 'questionnaire', message: '助手需要你先确认一个问题才能继续生成。' },
        questionnaire: { requestId: pending.requestId, request: pending.request },
      };
    }

    if (result?.status === 'finished' && typeof result.text === 'string' && result.text.trim()) {
      const explanation = parseAgentExplanation(result.text);
      store.update(item.id, { explanation, source: 'agent', updatedAt: Date.now() });
      await store.persist();
      return { ok: true, explanation };
    }

    if (result?.status === 'aborted') {
      return { ok: false, error: { code: 'aborted', message: '生成被中止，可以再试一次。' } };
    }

    return {
      ok: false,
      error: {
        code: result?.error?.code ?? 'agent_failed',
        message: result?.error?.message ?? '生成失败，请重试。',
      },
    };
  }

  async function generateExplanation(item) {
    if (busyItems.has(item.id)) {
      return { ok: false, error: { code: 'busy', message: '该条目正在生成中，请稍候。' } };
    }
    busyItems.add(item.id);
    try {
      const result = await context.agent.run(
        { text: buildAgentPrompt(item) },
        { signal: context.signal },
      );
      return await applyAgentResult(item, result);
    } catch (error) {
      return { ok: false, error: describeError(error) };
    } finally {
      busyItems.delete(item.id);
    }
  }

  async function answerQuestionnaire(item, answers) {
    const pending = pendingQuestions.get(item.id);
    if (!pending) {
      return { ok: false, error: { code: 'no_pending_question', message: '没有待确认的问题，请重新生成。' } };
    }
    try {
      const result = await context.agent.answer(
        { sessionId: pending.sessionId, requestId: pending.requestId, answers },
        { signal: context.signal },
      );
      if (!result?.pendingQuestion) pendingQuestions.delete(item.id);
      return await applyAgentResult(item, result);
    } catch (error) {
      return { ok: false, error: describeError(error) };
    }
  }

  function buildItems(parsed) {
    const now = Date.now();
    return parsed.map((entry) => {
      const knowledge = findKnowledgeEntry(entry.title, entry.body);
      return {
        id: randomUUID(),
        number: entry.number,
        numeric: entry.numeric,
        title: entry.title,
        body: entry.body,
        status: 'unmarked',
        source: knowledge ? 'kb' : 'none',
        explanation: knowledge
          ? { summary: knowledge.summary, code: knowledge.code, pitfalls: knowledge.pitfalls, formatted: true }
          : null,
        createdAt: now,
        updatedAt: now,
        reviewedAt: null,
        reviewCount: 0,
      };
    });
  }

  async function handleImport(body) {
    const text = String(body.text ?? '');
    const mode = body.mode === 'replace' ? 'replace' : 'append';
    const { items: parsed } = parseNumberedText(text);
    if (!parsed.length) {
      return { ok: false, error: { code: 'empty_input', message: '没有解析到带编号的条目，请检查内容格式。' } };
    }

    const built = buildItems(parsed);
    let added = 0;
    let updated = 0;

    if (mode === 'replace') {
      store.replaceAll(built);
      added = built.length;
    } else {
      for (const item of built) {
        const existing =
          item.numeric === null ? null : store.list().find((entry) => entry.numeric === item.numeric);
        if (existing) {
          store.update(existing.id, {
            number: item.number,
            title: item.title,
            body: item.body,
            explanation: existing.explanation ?? item.explanation,
            source: existing.explanation ? existing.source : item.source,
          });
          updated += 1;
        } else {
          store.add(item);
          added += 1;
        }
      }
    }

    await store.persist();
    return { ok: true, added, updated, total: store.list().length };
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const { pathname } = url;
    const method = request.method ?? 'GET';

    try {
      if (method === 'GET' && (pathname === SURFACE_PATH || pathname === '/' || pathname === '/index.html')) {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(clientEntry);
        return;
      }
      if (method === 'GET' && (pathname === '/styles.css' || pathname === `${SURFACE_PATH}/styles.css`)) {
        response.writeHead(200, { 'content-type': 'text/css; charset=utf-8' });
        response.end(stylesEntry);
        return;
      }
      if (method === 'GET' && (pathname === '/app.js' || pathname === `${SURFACE_PATH}/app.js`)) {
        response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
        response.end(scriptEntry);
        return;
      }

      if (method === 'GET' && pathname === '/api/state') {
        sendJson(response, 200, store.snapshot());
        return;
      }

      if (method === 'POST' && pathname === '/api/parse') {
        const body = await readJsonBody(request);
        const { items } = parseNumberedText(String(body.text ?? ''));
        sendJson(response, 200, {
          ok: true,
          count: items.length,
          items: items.map((entry) => ({
            number: entry.number,
            numeric: entry.numeric,
            title: entry.title,
            body: entry.body,
            matched: Boolean(findKnowledgeEntry(entry.title, entry.body)),
          })),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/import') {
        const body = await readJsonBody(request);
        const result = await handleImport(body);
        sendJson(response, 200, { ...result, state: store.snapshot() });
        return;
      }

      if (method === 'POST' && pathname === '/api/resolve-target') {
        const body = await readJsonBody(request);
        const matches = resolveTargets(store.list(), String(body.target ?? ''));
        sendJson(response, 200, { ok: true, matches });
        return;
      }

      const explanationMatch = /^\/api\/items\/([A-Za-z0-9-]+)\/explanation$/.exec(pathname);
      if (explanationMatch && method === 'PATCH') {
        const item = store.find(explanationMatch[1]);
        if (!item) {
          sendJson(response, 404, { ok: false, error: { code: 'not_found', message: '条目不存在。' } });
          return;
        }
        const body = await readJsonBody(request);
        const pitfalls = Array.isArray(body.pitfalls)
          ? body.pitfalls.map((line) => String(line).trim()).filter(Boolean)
          : String(body.pitfalls ?? '')
              .split('\n')
              .map((line) => line.trim())
              .filter(Boolean);
        const explanation = {
          summary: String(body.summary ?? item.explanation?.summary ?? ''),
          code: String(body.code ?? item.explanation?.code ?? ''),
          pitfalls,
          formatted: true,
        };
        store.update(item.id, { explanation, source: 'manual' });
        await store.persist();
        sendJson(response, 200, { ok: true, state: store.snapshot() });
        return;
      }

      const itemMatch = /^\/api\/items\/([A-Za-z0-9-]+)$/.exec(pathname);
      if (itemMatch) {
        const item = store.find(itemMatch[1]);
        if (!item) {
          sendJson(response, 404, { ok: false, error: { code: 'not_found', message: '条目不存在。' } });
          return;
        }

        if (method === 'PATCH') {
          const body = await readJsonBody(request);
          const status = String(body.status ?? '');
          if (!STATUS_VALUES.has(status)) {
            sendJson(response, 400, { ok: false, error: { code: 'bad_status', message: '状态取值不合法。' } });
            return;
          }
          store.update(item.id, {
            status,
            reviewedAt: Date.now(),
            reviewCount: (item.reviewCount ?? 0) + 1,
          });
          await store.persist();
          sendJson(response, 200, { ok: true, state: store.snapshot() });
          return;
        }

        if (method === 'DELETE') {
          store.remove(item.id);
          pendingQuestions.delete(item.id);
          await store.persist();
          sendJson(response, 200, { ok: true, state: store.snapshot() });
          return;
        }
      }

      const explainMatch = /^\/api\/items\/([A-Za-z0-9-]+)\/(explain|explain\/answer)$/.exec(pathname);
      if (explainMatch && method === 'POST') {
        const item = store.find(explainMatch[1]);
        if (!item) {
          sendJson(response, 404, { ok: false, error: { code: 'not_found', message: '条目不存在。' } });
          return;
        }
        const body = await readJsonBody(request);
        const result = explainMatch[2] === 'explain'
          ? await generateExplanation(item)
          : await answerQuestionnaire(item, Array.isArray(body.answers) ? body.answers : []);
        sendJson(response, 200, { ...result, state: store.snapshot() });
        return;
      }

      sendJson(response, 404, { ok: false, error: { code: 'not_found', message: '接口不存在。' } });
    } catch (error) {
      const code = error?.message === 'invalid_json' ? 'invalid_json' : 'server_error';
      sendJson(response, code === 'invalid_json' ? 400 : 500, {
        ok: false,
        error: { code, message: code === 'invalid_json' ? '请求格式不正确。' : '服务端处理失败。' },
      });
    }
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });
  context.logger.info('miniapp.runtime.listening');

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    return disposal;
  };
  const onAbort = () => {
    void dispose().catch(() => undefined);
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
