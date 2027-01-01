// @ts-check
import { readFile, writeFile, rename } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  MAX_ROUNDS,
  MAX_EXCHANGES,
  prompts,
  normalizeClarifyQuestion,
  normalizeClarifyResult,
  normalizeOpenings,
  normalizeReply,
  normalizeClose,
  fallbackClarify,
  fallbackConverge,
  fallbackOpenings,
  fallbackReply,
  fallbackClose,
} from './coach.mjs';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

/** @type {{ cards: any[], drafts: Record<string, any> }} */
let library = { cards: [], drafts: {} };
let statePath = '';

// ------------------------------------------------------------- persistence

async function loadLibrary(dir) {
  statePath = join(dir, 'library.json');
  try {
    const raw = await readFile(statePath, 'utf8');
    const parsed = JSON.parse(raw);
    library = {
      cards: Array.isArray(parsed.cards) ? parsed.cards : [],
      drafts:
        parsed.drafts && typeof parsed.drafts === 'object' ? parsed.drafts : {},
    };
  } catch {
    library = { cards: [], drafts: {} };
  }
}

let pendingWrite = Promise.resolve();
function persist() {
  pendingWrite = pendingWrite
    .then(async () => {
      const tmp = statePath + '.tmp';
      await writeFile(tmp, JSON.stringify(library, null, 2), 'utf8');
      await rename(tmp, statePath);
    })
    .catch(() => undefined);
  return pendingWrite;
}

function touch(draft) {
  draft.updatedAt = new Date().toISOString();
  library.drafts[draft.id] = draft;
  void persist();
}

// ------------------------------------------------------------- model calls

class CoachError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

async function askModel(context, sessionId, prompt) {
  /** @type {{ text: string, sessionId?: string }} */
  const input = { text: prompt };
  if (sessionId) input.sessionId = sessionId;
  const result = await context.agent.run(input);
  if (!result || result.status !== 'finished') {
    const code = result && result.error ? result.error.code : 'agent_failed';
    throw new CoachError(code, '模型没有返回结果');
  }
  if (!result.text) throw new CoachError('empty_result', '模型没有返回内容');
  return { text: result.text, sessionId: result.sessionId };
}

function useRules(context, draft, error) {
  context.logger.warn('chendi.agent.fallback');
  draft.engine = 'rules';
  var code = error && error.code ? error.code : 'unknown';
  if (code === 'APPROVAL_REQUIRED') {
    draft.notice = '还没授权模型。在插件详情里允许后会自动接着用；眼下先用内置追问规则继续。';
  } else if (code === 'PERMISSION_DENIED') {
    draft.notice = '模型权限被关掉了，眼下先用内置追问规则继续。';
  } else if (code === 'NOT_PERMITTED') {
    draft.notice = '这个插件没有模型授权，眼下先用内置追问规则继续。';
  } else if (code === 'bad_json') {
    draft.notice = '模型这次没按格式回答，先用内置追问规则继续。';
  } else {
    draft.notice = '模型没接上，先用内置追问规则继续。';
  }
}

// ------------------------------------------------------------ clarify flow

async function clarifyStep(context, draft) {
  const prompt = prompts.clarifyQuestion(draft.rawText, draft.history.length + 1, draft.history);
  let run = null;
  try {
    run = await askModel(context, draft.agentSessionId, prompt);
    draft.agentSessionId = run.sessionId;
  } catch (error) {
    useRules(context, draft, error);
    return fallbackClarify(draft.rawText, draft.history.length);
  }
  const parsed = normalizeClarifyQuestion(run.text);
  if (parsed) return parsed;
  useRules(context, draft, { code: 'bad_json' });
  return fallbackClarify(draft.rawText, draft.history.length);
}

async function clarifyConverge(context, draft) {
  const prompt = prompts.clarifyConverge(draft.rawText, draft.history);
  let run = null;
  try {
    run = await askModel(context, draft.agentSessionId, prompt);
    draft.agentSessionId = run.sessionId;
  } catch (error) {
    useRules(context, draft, error);
    return fallbackConverge(draft.rawText, draft.history);
  }
  const parsed = normalizeClarifyResult(run.text);
  if (parsed) return parsed;
  useRules(context, draft, { code: 'bad_json' });
  return fallbackConverge(draft.rawText, draft.history);
}

// ----------------------------------------------------------- rehearse flow

async function rehearseOpenings(context, draft) {
  const prompt = prompts.rehearseOpenings(draft.scene);
  let run = null;
  try {
    run = await askModel(context, draft.agentSessionId, prompt);
    draft.agentSessionId = run.sessionId;
  } catch (error) {
    useRules(context, draft, error);
    return fallbackOpenings(draft.scene);
  }
  const parsed = normalizeOpenings(run.text);
  if (parsed) return parsed;
  useRules(context, draft, { code: 'bad_json' });
  return fallbackOpenings(draft.scene);
}

async function rehearseReply(context, draft, reaction) {
  const prompt = prompts.rehearseReply(draft.scene, reaction, draft.opening);
  let run = null;
  try {
    run = await askModel(context, draft.agentSessionId, prompt);
    draft.agentSessionId = run.sessionId;
  } catch (error) {
    useRules(context, draft, error);
    return fallbackReply(reaction, draft.opening);
  }
  const parsed = normalizeReply(run.text);
  if (parsed) return parsed;
  useRules(context, draft, { code: 'bad_json' });
  return fallbackReply(reaction, draft.opening);
}

async function rehearseClose(context, draft) {
  const prompt = prompts.rehearseClose(draft.scene, draft.exchanges);
  let run = null;
  try {
    run = await askModel(context, draft.agentSessionId, prompt);
    draft.agentSessionId = run.sessionId;
  } catch (error) {
    useRules(context, draft, error);
    return fallbackClose(draft.scene);
  }
  const parsed = normalizeClose(run.text);
  if (parsed) return parsed;
  useRules(context, draft, { code: 'bad_json' });
  return fallbackClose(draft.scene);
}

// ----------------------------------------------------------------- actions

async function startClarify(context, text) {
  const draft = {
    id: randomUUID(),
    mode: 'clarify',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    rawText: text,
    history: [],
    exchanges: [],
    opening: '',
    openings: [],
    reactions: [],
    question: null,
    result: null,
    status: 'question',
    engine: 'model',
    notice: '',
    agentSessionId: '',
  };
  draft.question = await clarifyStep(context, draft);
  touch(draft);
  return draft;
}

async function startRehearse(context, scene) {
  const draft = {
    id: randomUUID(),
    mode: 'rehearse',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    rawText: scene,
    scene,
    history: [],
    exchanges: [],
    opening: '',
    openings: [],
    reactions: [],
    question: null,
    result: null,
    status: 'pick-opening',
    engine: 'model',
    notice: '',
    agentSessionId: '',
  };
  const plan = await rehearseOpenings(context, draft);
  draft.openings = plan.openings;
  draft.reactions = plan.reactions;
  touch(draft);
  return draft;
}

async function actOnDraft(context, draft, action, value) {
  if (draft.mode === 'clarify') {
    if (action === 'answer') {
      const answer = String(value || '').trim();
      if (!answer) throw new CoachError('empty_answer', '这一栏还没写');
      if (draft.question) {
        draft.history.push({
          question: draft.question.question,
          axis: draft.question.axis,
          answer,
        });
      }
      if (draft.history.length >= MAX_ROUNDS) {
        draft.result = await clarifyConverge(context, draft);
        draft.question = null;
        draft.status = 'done';
      } else {
        draft.question = await clarifyStep(context, draft);
        draft.status = 'question';
      }
      touch(draft);
      return draft;
    }
    if (action === 'skip') {
      draft.result = await clarifyConverge(context, draft);
      draft.question = null;
      draft.status = 'done';
      touch(draft);
      return draft;
    }
    throw new CoachError('bad_action', '不认识的动作');
  }

  if (action === 'opening') {
    const index = Number(value);
    const picked = draft.openings[index];
    if (!picked) throw new CoachError('bad_choice', '没有这个选项');
    draft.opening = picked.text;
    draft.status = 'react';
    touch(draft);
    return draft;
  }
  if (action === 'reaction') {
    const index = Number(value);
    const picked = draft.reactions[index];
    if (!picked) throw new CoachError('bad_choice', '没有这个选项');
    if (!draft.opening) throw new CoachError('need_opening', '先选一句开口的');
    const reply = await rehearseReply(context, draft, picked.tone);
    draft.exchanges.push({
      reaction: picked.tone,
      theirLine: reply.theirLine,
      yourReply: reply.yourReply,
      pitfall: reply.pitfall,
    });
    if (draft.exchanges.length >= MAX_EXCHANGES) {
      draft.result = await rehearseClose(context, draft);
      draft.status = 'done';
    } else {
      draft.status = 'react';
    }
    touch(draft);
    return draft;
  }
  if (action === 'finish') {
    draft.result = await rehearseClose(context, draft);
    draft.status = 'done';
    touch(draft);
    return draft;
  }
  throw new CoachError('bad_action', '不认识的动作');
}

function saveCard(draft, proposition) {
  const isClarify = draft.mode === 'clarify';
  const title = isClarify
    ? String(proposition || '').slice(0, 30) || '一句没命名的话'
    : String(draft.scene || '').slice(0, 30) || '一次预演';
  const card = {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    mode: draft.mode,
    title,
    rawText: draft.rawText,
    scene: draft.scene || '',
    proposition: isClarify ? String(proposition || '') : '',
    core: isClarify && draft.result ? draft.result.core : '',
    nextMove: isClarify && draft.result ? draft.result.nextMove : '',
    opening: draft.opening || (isClarify && draft.result ? draft.result.opening : ''),
    counterLine: isClarify && draft.result ? draft.result.counterLine : '',
    line2: !isClarify && draft.result ? draft.result.line2 : '',
    line3: !isClarify && draft.result ? draft.result.line3 : '',
    pitfalls: !isClarify && draft.result ? draft.result.pitfalls : [],
    checklist: !isClarify && draft.result ? draft.result.checklist : [],
    exchanges: draft.exchanges || [],
  };
  library.cards.unshift(card);
  delete library.drafts[draft.id];
  void persist();
  return card;
}

// -------------------------------------------------------------- http layer

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 262144) throw new CoachError('body_too_large', '内容太长了');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new CoachError('bad_json', '请求体不是合法 JSON');
  }
}

function clampText(value, limit) {
  const text = String(value == null ? '' : value).trim();
  return text.slice(0, limit);
}

/**
 * @param {MiniAppContext} context
 */
export async function start(context) {
  await loadLibrary(context.dataDir);

  const server = createServer((request, response) => {
    void handle(request, response, context).catch((error) => {
      const code = error && error.code ? error.code : 'internal_error';
      sendJson(response, 400, { error: code, message: '请求没能处理' });
    });
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });

  context.logger.info('chendi.runtime.listening');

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

/**
 * @param {import('node:http').IncomingMessage} request
 * @param {import('node:http').ServerResponse} response
 * @param {MiniAppContext} context
 */
async function handle(request, response, context) {
  const url = new URL(request.url || '/', 'http://miniapp.local');
  const path = url.pathname;

  if (request.method === 'GET' && path === '/dashboard') {
    const html = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end(html);
    return;
  }

  if (request.method === 'GET' && path === '/api/library') {
    sendJson(response, 200, { cards: library.cards, maxRounds: MAX_ROUNDS });
    return;
  }

  if (request.method === 'GET' && path === '/api/draft/active') {
    const drafts = Object.values(library.drafts);
    drafts.sort(function (a, b) {
      return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
    });
    sendJson(response, 200, { draft: drafts.length ? drafts[0] : null });
    return;
  }

  if (request.method === 'POST' && path === '/api/draft/start') {
    const body = await readBody(request);
    const mode = body.mode === 'rehearse' ? 'rehearse' : 'clarify';
    const text = clampText(body.text, 2000);
    if (!text) {
      sendJson(response, 400, { error: 'empty_text', message: '先说点什么' });
      return;
    }
    const draft =
      mode === 'rehearse'
        ? await startRehearse(context, text)
        : await startClarify(context, text);
    sendJson(response, 200, { draft });
    return;
  }

  if (request.method === 'POST' && path === '/api/draft/act') {
    const body = await readBody(request);
    const draft = library.drafts[String(body.draftId || '')];
    if (!draft) {
      sendJson(response, 404, { error: 'draft_gone', message: '这次草稿已经不在了' });
      return;
    }
    const updated = await actOnDraft(context, draft, String(body.action || ''), body.value);
    sendJson(response, 200, { draft: updated });
    return;
  }

  if (request.method === 'POST' && path === '/api/draft/save') {
    const body = await readBody(request);
    const draft = library.drafts[String(body.draftId || '')];
    if (!draft) {
      sendJson(response, 404, { error: 'draft_gone', message: '这次草稿已经不在了' });
      return;
    }
    const card = saveCard(draft, clampText(body.proposition, 120));
    sendJson(response, 200, { card });
    return;
  }

  if (request.method === 'POST' && path === '/api/draft/discard') {
    const body = await readBody(request);
    delete library.drafts[String(body.draftId || '')];
    void persist();
    sendJson(response, 200, { ok: true });
    return;
  }

  if (request.method === 'DELETE' && path.startsWith('/api/card/')) {
    const id = path.slice('/api/card/'.length);
    const before = library.cards.length;
    library.cards = library.cards.filter((card) => card.id !== id);
    void persist();
    sendJson(response, 200, { ok: true, removed: before - library.cards.length });
    return;
  }

  sendJson(response, 404, { error: 'not_found', message: '没有这个地址' });
}
