// @ts-check

import { createServer } from 'node:http';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */
/** @typedef {import('./miniapp-api.js').MiniAppAgentRunEvent} MiniAppAgentRunEvent */
/** @typedef {import('./miniapp-api.js').MiniAppAgentQuestionAnswer} MiniAppAgentQuestionAnswer */

/** The Host accepts at most 100,000 UTF-16 code units per agent text. */
const MAX_TEXT_LENGTH = 100000;
/** Keep the durable transcript bounded; older turns fall off the front. */
const MAX_MESSAGES_PER_CONVERSATION = 300;
/** How long a cached model/agent catalog stays fresh. */
const CATALOG_TTL_MS = 30000;
/** How long a cached desktop-session list stays fresh. */
const BOARD_TTL_MS = 2500;
/** How many recent conversations get their detail read for the board. */
const BOARD_DETAIL_LIMIT = 8;
/** Minimum gap between two durable writes while a reply is streaming. */
const STREAM_PERSIST_INTERVAL_MS = 250;

const CLIENT_FILES = new Map([
  ['/console', ['index.html', 'text/html; charset=utf-8']],
  ['/console/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/console/styles.css', ['styles.css', 'text/css; charset=utf-8']],
]);

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  await mkdir(context.dataDir, { recursive: true });
  const statePath = join(context.dataDir, 'console-state.json');

  /** @type {{ conversations: any[], activeConversationId: string | null }} */
  let store = { conversations: [], activeConversationId: null };

  try {
    const parsed = JSON.parse(await readFile(statePath, 'utf8'));
    if (parsed && typeof parsed === 'object') {
      store = {
        conversations: Array.isArray(parsed.conversations) ? parsed.conversations : [],
        activeConversationId:
          typeof parsed.activeConversationId === 'string' ? parsed.activeConversationId : null,
      };
    }
  } catch {
    // No readable state yet: start from an empty console.
  }

  // A turn that was streaming when the process was replaced can never finish.
  for (const conversation of store.conversations) {
    for (const message of conversation.messages ?? []) {
      if (message.status === 'streaming') {
        message.status = 'aborted';
        message.error = '运行已中断：服务重启';
      }
      // Earlier builds recorded `turn.finished` twice for one turn; keep one.
      const activity = message.activity ?? [];
      const seenFinish = new Set();
      message.activity = activity.filter((item) => {
        if (item.kind !== 'turn.finished') return true;
        const key = `${item.status}`;
        if (seenFinish.has(key)) return false;
        seenFinish.add(key);
        return true;
      });
    }
  }

  /** @type {Map<string, any>} */
  const calls = new Map();
  /** @type {Map<string, any>} */
  const observed = new Map();
  /** @type {Map<string, any>} */
  const boardDetails = new Map();
  /** @type {Map<string, any>} */
  const messageIndex = new Map();
  let observerAbort = null;
  let observerStopped = false;
  let boardError = /** @type {string | null} */ (null);
  let boardList = /** @type {any[]} */ ([]);
  let boardFetchedAt = 0;
  let catalog = {
    agents: /** @type {any[]} */ ([]),
    models: /** @type {any[]} */ ([]),
    defaultModel: /** @type {any} */ (null),
    fetchedAt: 0,
  };
  let persistChain = Promise.resolve();

  function reindexMessages() {
    messageIndex.clear();
    for (const conversation of store.conversations) {
      for (const message of conversation.messages ?? []) {
        messageIndex.set(message.id, message);
      }
    }
  }
  reindexMessages();

  /**
   * Durable state is committed before it is observable, so a reconnecting page
   * always reads a state that includes what it already saw.
   */
  function persist() {
    persistChain = persistChain
      .then(async () => {
        const temporary = `${statePath}.tmp`;
        await writeFile(temporary, JSON.stringify(store, null, 2), 'utf8');
        await rename(temporary, statePath);
      })
      .catch((error) => {
        context.logger.error('miniapp.state.persist_failed', {
          message: error instanceof Error ? error.message : 'unknown',
        });
      });
    return persistChain;
  }

  function now() {
    return Date.now();
  }

  function newId(prefix) {
    return `${prefix}_${randomUUID()}`;
  }

  /** @param {string} conversationId */
  function findConversation(conversationId) {
    return store.conversations.find((item) => item.id === conversationId) ?? null;
  }

  /** @param {string} messageId */
  function findMessage(messageId) {
    return messageIndex.get(messageId) ?? null;
  }

  function titleFrom(text) {
    const trimmed = text.replace(/\s+/g, ' ').trim();
    return trimmed.length > 24 ? `${trimmed.slice(0, 24)}…` : trimmed || '新对话';
  }

  function pushMessage(conversation, message) {
    conversation.messages.push(message);
    messageIndex.set(message.id, message);
    if (conversation.messages.length > MAX_MESSAGES_PER_CONVERSATION) {
      const dropped = conversation.messages.splice(
        0,
        conversation.messages.length - MAX_MESSAGES_PER_CONVERSATION,
      );
      for (const item of dropped) messageIndex.delete(item.id);
    }
    conversation.updatedAt = now();
    return message;
  }

  function errorCode(error) {
    if (error && typeof error === 'object' && 'code' in error) return String(error.code);
    if (error && typeof error === 'object' && 'message' in error) return String(error.message);
    return 'UNKNOWN';
  }

  // ---------------------------------------------------------------- catalogs

  async function loadCatalog(force) {
    if (!context.agent) return catalog;
    if (!force && now() - catalog.fetchedAt < CATALOG_TTL_MS) return catalog;
    try {
      const [agents, models] = await Promise.all([
        context.agent.agents(),
        context.agent.models(),
      ]);
      catalog = {
        agents: agents?.agents ?? [],
        models: models?.models ?? [],
        defaultModel: models?.default ?? null,
        fetchedAt: now(),
      };
    } catch (error) {
      context.logger.warn('miniapp.catalog.failed', { code: errorCode(error) });
    }
    return catalog;
  }

  async function loadBoard(force) {
    if (!context.agent) return boardList;
    if (!force && now() - boardFetchedAt < BOARD_TTL_MS) return boardList;
    try {
      const result = await context.agent.sessions();
      boardList = result?.sessions ?? [];
      boardFetchedAt = now();
      boardError = null;
      await loadBoardDetails();
    } catch (error) {
      boardError = errorCode(error);
    }
    return boardList;
  }

  /**
   * `sessions()` carries no reply text, so read the detail of the most recent
   * conversations to fill in the board's last-reply column.
   */
  async function loadBoardDetails() {
    const recent = boardList.slice(0, BOARD_DETAIL_LIMIT);
    const results = await Promise.allSettled(
      recent.map(async (session) => {
        const detail = await context.agent.session(session.sessionId);
        return { sessionId: session.sessionId, detail };
      }),
    );
    for (const result of results) {
      if (result.status !== 'fulfilled') continue;
      const { sessionId, detail } = result.value;
      if (!detail) continue;
      boardDetails.set(sessionId, {
        lastReply: detail.lastAssistantText ?? '',
        model: detail.model ? `${detail.model.providerId}/${detail.model.modelId}` : '',
        status: detail.status ?? '',
      });
    }
  }

  function mergeBoard() {
    const merged = new Map();
    for (const session of boardList) {
      const detail = boardDetails.get(session.sessionId);
      merged.set(session.sessionId, {
        sessionId: session.sessionId,
        title: session.title ?? '',
        agent: session.agent ?? '',
        status: session.status ?? 'idle',
        model: detail?.model ?? '',
        workspaceName: basename(session.workspaceDir ?? ''),
        isDefaultWorkspace: Boolean(session.isDefaultWorkspace),
        updatedAtMs: session.updatedAtMs ?? 0,
        lastReply: detail?.lastReply ?? '',
      });
    }
    for (const [sessionId, live] of observed) {
      const existing = merged.get(sessionId);
      merged.set(sessionId, {
        sessionId,
        title: live.title || existing?.title || '',
        agent: existing?.agent ?? '',
        status: live.status ?? existing?.status ?? 'idle',
        model: live.model || existing?.model || '',
        workspaceName: existing?.workspaceName ?? '',
        isDefaultWorkspace: existing?.isDefaultWorkspace ?? false,
        updatedAtMs: live.updatedAtMs || existing?.updatedAtMs || 0,
        lastReply: live.lastReply || existing?.lastReply || '',
      });
    }
    return [...merged.values()].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }

  function startObserver() {
    if (!context.agent || observerStopped) return;
    if (context.capabilities && !context.capabilities.has('agent.observe')) return;
    if (observerAbort) return;
    const controller = new AbortController();
    observerAbort = controller;
    void context.agent
      .observe({ all: true }, { onEvent: onObservedEvent, signal: controller.signal })
      .then(() => {
        observerAbort = null;
        // The subscription ended on its own (session.read switched off, or the
        // session was deleted): resume unless the Mini App is shutting down.
        if (!observerStopped) setTimeout(startObserver, 1000);
      })
      .catch((error) => {
        observerAbort = null;
        const code = errorCode(error);
        if (code === 'NOT_PERMITTED') {
          observerStopped = true;
          boardError = 'NOT_PERMITTED';
          return;
        }
        context.logger.warn('miniapp.observe.failed', { code });
      });
  }

  /**
   * @param {import('./miniapp-api.js').MiniAppAgentObservedEvent} event
   */
  function onObservedEvent(event) {
    const sessionId = event.sessionId;
    if (!sessionId) return;
    const previous = observed.get(sessionId) ?? { lastReply: '', updatedAtMs: 0 };
    const next = { ...previous, updatedAtMs: now() };
    if (event.type === 'turn.started') {
      next.status = 'running';
      next.model = event.model ? `${event.model.providerId}/${event.model.modelId}` : previous.model ?? '';
      if (event.title) next.title = event.title;
    } else if (event.type === 'message.committed') {
      next.lastReply = event.text ?? previous.lastReply;
      next.status = 'running';
      if (event.title) next.title = event.title;
    } else if (event.type === 'turn.finished') {
      next.status = event.status === 'error' ? 'error' : 'idle';
      if (event.title) next.title = event.title;
    }
    observed.set(sessionId, next);
  }

  // ------------------------------------------------------------------- calls

  /**
   * @param {any} conversation
   * @param {string} text
   */
  function startRun(conversation, text) {
    const agent = context.agent;
    if (!agent) throw new Error('AGENT_UNAVAILABLE');

    const instruction =
      typeof conversation.instruction === 'string' ? conversation.instruction.trim() : '';
    const sentText = instruction ? `${instruction}\n\n${text}` : text;
    if (sentText.length > MAX_TEXT_LENGTH) {
      throw new Error('TEXT_TOO_LONG');
    }

    const userMessage = pushMessage(conversation, {
      id: newId('msg'),
      role: 'user',
      text,
      sentText,
      hasInstruction: Boolean(instruction),
      at: now(),
      status: 'done',
      activity: [],
    });
    if (conversation.title === '新对话') conversation.title = titleFrom(text);

    const assistantMessage = pushMessage(conversation, {
      id: newId('msg'),
      role: 'assistant',
      text: '',
      at: now(),
      status: 'streaming',
      activity: [],
      model: null,
      turnId: null,
    });

    const call = {
      id: newId('call'),
      conversationId: conversation.id,
      messageId: assistantMessage.id,
      requestId: newId('req'),
      status: 'running',
      startedAt: now(),
      endedAt: null,
      error: null,
      pendingPermission: null,
      pendingQuestion: null,
      answerable: false,
      controller: new AbortController(),
    };
    calls.set(call.id, call);

    void runCall(call, conversation, sentText, false);
    return call;
  }

  /**
   * @param {any} call
   * @param {any} conversation
   * @param {string} text
   * @param {boolean} isAnswer
   */
  async function runCall(call, conversation, text, isAnswer) {
    const agent = context.agent;
    if (!agent) return;
    let lastPersist = 0;
    let dirty = false;

    const flush = async (force) => {
      const stamp = now();
      if (!force && stamp - lastPersist < STREAM_PERSIST_INTERVAL_MS) return;
      lastPersist = stamp;
      if (dirty) {
        dirty = false;
        await persist();
      }
    };

    /** @param {MiniAppAgentRunEvent} event */
    const onEvent = (event) => {
      const message = findMessage(call.messageId);
      if (!message) return;
      if (event.type === 'turn.started') {
        message.turnId = event.turnId;
        message.model = event.model
          ? `${event.model.providerId}/${event.model.modelId}`
          : message.model;
        message.activity.push({ kind: 'turn.started', at: now() });
      } else if (event.type === 'text.delta') {
        message.text += event.text;
        dirty = true;
      } else if (event.type === 'message.committed') {
        // A turn can commit several complete messages. Keep each one, and let
        // the next deltas accumulate into a fresh buffer.
        message.parts = [...(message.parts ?? []), event.text ?? ''];
        message.text = '';
        dirty = true;
      } else if (event.type === 'tool.started') {
        message.activity.push({ kind: 'tool.started', name: event.name, at: now() });
        dirty = true;
      } else if (event.type === 'tool.finished') {
        message.activity.push({ kind: 'tool.finished', name: event.name, ok: event.ok, at: now() });
        dirty = true;
      } else if (event.type === 'permission.requested') {
        message.pendingPermission = {
          requestId: event.requestId,
          sessionId: event.sessionId,
          toolName: event.toolName,
          reason: event.reason,
          toolInput: event.toolInput ?? '',
          at: now(),
        };
        dirty = true;
      } else if (event.type === 'question.requested') {
        // The questionnaire is only answerable once the paused run settles:
        // until then the run still holds the session's single run slot, so an
        // earlier answer would be rejected as BUSY. Record it as observed and
        // promote it to answerable below.
        message.observedQuestion = {
          requestId: event.requestId,
          mode: event.mode,
          request: event.request,
          at: now(),
        };
        dirty = true;
      } else if (event.type === 'turn.finished') {
        message.activity.push({ kind: 'turn.finished', status: event.status, at: now() });
        message.turnFinishedLogged = true;
        dirty = true;
      } else if (event.type === 'run.queued') {
        message.activity.push({ kind: 'run.queued', position: event.position, at: now() });
        dirty = true;
      }
      void flush(false);
    };

    const options = { signal: call.controller.signal, onEvent };

    try {
      let result;
      if (isAnswer) {
        result = await agent.answer(
          {
            sessionId: call.answerSessionId,
            requestId: call.answerRequestId,
            answers: call.answers ?? [],
          },
          options,
        );
      } else {
        const model = conversation.model ?? undefined;
        try {
          result = await agent.run(
            { text, sessionId: conversation.sessionId, model, whenBusy: 'queue' },
            options,
          );
        } catch (error) {
          // A model the Host rejects is a validation failure: retry the turn
          // once on the session's own model instead of failing the message.
          if (errorCode(error) === 'INVALID_ARGUMENTS' && model) {
            conversation.model = null;
            result = await agent.run(
              { text, sessionId: conversation.sessionId, whenBusy: 'queue' },
              options,
            );
          } else {
            throw error;
          }
        }
      }

      const message = findMessage(call.messageId);
      if (message) {
        message.status = result.status === 'steered' ? 'done' : result.status;
        // Only fall back to the final text when nothing was streamed or
        // committed; otherwise the committed parts are the reply.
        if (!(message.parts ?? []).length && result.text && !message.text) {
          message.text = result.text;
        }
        if (result.error) message.error = result.error.message ?? result.error.code;
        // The real `turn.finished` event was already recorded when it arrived.
        if (!message.turnFinishedLogged) {
          message.activity.push({ kind: 'turn.finished', status: result.status, at: now() });
        }
        message.turnFinishedLogged = false;
        if (result.pendingQuestion) {
          message.pendingQuestion = {
            requestId: result.pendingQuestion.requestId,
            mode: result.pendingQuestion.mode,
            request: result.pendingQuestion.request,
            at: now(),
          };
        } else if (message.observedQuestion && !message.pendingQuestion) {
          // The turn paused on a questionnaire that the Host did not repeat in
          // the result: the observed request stays answerable.
          message.pendingQuestion = message.observedQuestion;
        }
      }
      call.status = result.status === 'steered' ? 'steered' : result.status;
      call.endedAt = now();
      call.pendingQuestion = result.pendingQuestion
        ? {
            requestId: result.pendingQuestion.requestId,
            mode: result.pendingQuestion.mode,
            request: result.pendingQuestion.request,
          }
        : null;
      call.answerable = Boolean(result.pendingQuestion);
      await flush(true);
    } catch (error) {
      const code = errorCode(error);
      const message = findMessage(call.messageId);
      if (message) {
        message.status = code === 'REQUEST_CANCELLED' ? 'aborted' : 'error';
        message.error = describeError(code);
      }
      call.status = code === 'REQUEST_CANCELLED' ? 'aborted' : 'error';
      call.error = describeError(code);
      call.endedAt = now();
      await flush(true);
    } finally {
      call.controller = null;
      await persist();
    }
  }

  function describeError(code) {
    switch (code) {
      case 'NOT_PERMITTED':
        return '未授权：请在插件详情中开启该权限';
      case 'BUSY':
        return '会话忙，请稍后再试';
      case 'SESSION_NOT_FOUND':
        return '会话不存在';
      case 'INVALID_ARGUMENTS':
        return '请求参数不被接受';
      case 'AGENT_UNAVAILABLE':
        return '智能体运行时暂不可用';
      case 'REQUEST_CANCELLED':
        return '已停止';
      case 'AGENT_OUTCOME_UNKNOWN':
        return '结果未知，请先核对会话状态再重试';
      case 'TEXT_TOO_LONG':
        return '内容过长';
      default:
        return `运行失败（${code}）`;
    }
  }

  /**
   * @param {any} conversation
   * @param {any} message
   * @param {MiniAppAgentQuestionAnswer[]} answers
   */
  function startAnswer(conversation, message, answers) {
    const agent = context.agent;
    if (!agent) throw new Error('AGENT_UNAVAILABLE');
    const pending = message.pendingQuestion;
    if (!pending) throw new Error('NO_PENDING_QUESTION');

    const assistantMessage = pushMessage(conversation, {
      id: newId('msg'),
      role: 'assistant',
      text: '',
      at: now(),
      status: 'streaming',
      activity: [],
      model: message.model ?? null,
      turnId: null,
    });
    message.pendingQuestion = null;
    message.observedQuestion = null;
    message.status = 'done';

    const call = {
      id: newId('call'),
      conversationId: conversation.id,
      messageId: assistantMessage.id,
      requestId: newId('req'),
      status: 'running',
      startedAt: now(),
      endedAt: null,
      error: null,
      pendingPermission: null,
      pendingQuestion: null,
      answerable: false,
      answerSessionId: conversation.sessionId,
      answerRequestId: pending.requestId,
      answers,
      controller: new AbortController(),
    };
    calls.set(call.id, call);
    void runCall(call, conversation, '', true);
    return call;
  }

  // ------------------------------------------------------------------- http

  function sendJson(response, status, payload) {
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end(JSON.stringify(payload));
  }

  async function readJsonBody(request) {
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) throw new Error('BODY_TOO_LARGE');
      chunks.push(chunk);
    }
    if (!chunks.length) return {};
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new Error('INVALID_JSON');
    }
  }

  function publicCall(call) {
    const message = findMessage(call.messageId);
    return {
      id: call.id,
      conversationId: call.conversationId,
      messageId: call.messageId,
      status: call.status,
      startedAt: call.startedAt,
      endedAt: call.endedAt,
      error: call.error,
      answerable: Boolean(call.answerable && call.pendingQuestion),
      pendingQuestion: call.pendingQuestion ?? null,
      permission: message?.pendingPermission ?? null,
    };
  }

  function publicConversation(conversation) {
    return {
      id: conversation.id,
      title: conversation.title,
      sessionId: conversation.sessionId,
      agentName: conversation.agentName ?? '',
      agentDisplayName: conversation.agentDisplayName ?? '',
      model: conversation.model ?? null,
      instruction: conversation.instruction ?? '',
      sessionError: conversation.sessionError ?? null,
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
      messages: (conversation.messages ?? []).map((message) => ({
        id: message.id,
        role: message.role,
        text: composeText(message),
        sentText: message.sentText ?? null,
        hasInstruction: Boolean(message.hasInstruction),
        at: message.at,
        status: message.status,
        error: message.error ?? null,
        model: message.model ?? null,
        turnId: message.turnId ?? null,
        activity: message.activity ?? [],
        pendingPermission: message.pendingPermission ?? null,
        pendingQuestion: message.pendingQuestion ?? null,
      })),
    };
  }

  /**
   * The visible text of one message: every committed part, then the part that
   * is still streaming.
   */
  function composeText(message) {
    const parts = message.parts ?? [];
    const buffer = message.text ?? '';
    if (!parts.length) return buffer;
    return buffer ? `${parts.join('\n\n')}\n\n${buffer}` : parts.join('\n\n');
  }

  async function handleApi(request, response, url) {
    const path = url.pathname;
    const method = request.method ?? 'GET';

    if (method === 'GET' && path === '/api/state') {
      await loadCatalog(false);
      await loadBoard(false);
      startObserver();
      return sendJson(response, 200, {
        ok: true,
        conversations: store.conversations
          .slice()
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .map(publicConversation),
        activeConversationId: store.activeConversationId,
        calls: [...calls.values()].map(publicCall),
        agents: catalog.agents,
        models: catalog.models,
        defaultModel: catalog.defaultModel,
        board: { sessions: mergeBoard(), error: boardError },
      });
    }

    if (method === 'POST' && path === '/api/conversations') {
      const body = await readJsonBody(request);
      await loadCatalog(false);
      const agentName = typeof body.agent === 'string' ? body.agent : '';
      const allowed = catalog.agents.some((item) => item.name === agentName);
      let sessionId = '';
      let sessionError = null;
      if (context.agent) {
        try {
          const created = await context.agent.create(allowed ? { agent: agentName } : {});
          sessionId = created.sessionId;
        } catch (error) {
          // The Host may have created the session before its deadline without
          // returning the id. Keep the conversation so the console still works
          // and report the real reason on the first message.
          sessionError = describeError(errorCode(error));
        }
      }
      const conversation = {
        id: newId('conv'),
        title: '新对话',
        sessionId,
        sessionError,
        agentName: allowed ? agentName : '',
        agentDisplayName:
          catalog.agents.find((item) => item.name === agentName)?.displayName ?? '',
        model: null,
        instruction: typeof body.instruction === 'string' ? body.instruction : '',
        createdAt: now(),
        updatedAt: now(),
        messages: [],
      };
      store.conversations.push(conversation);
      store.activeConversationId = conversation.id;
      await persist();
      return sendJson(response, 200, { ok: true, conversation: publicConversation(conversation) });
    }

    const conversationMatch = path.match(/^\/api\/conversations\/([^/]+)$/);
    if (conversationMatch && method === 'PATCH') {
      const conversation = findConversation(conversationMatch[1]);
      if (!conversation) return sendJson(response, 404, { ok: false, error: 'NOT_FOUND' });
      const body = await readJsonBody(request);
      if (typeof body.instruction === 'string') {
        conversation.instruction = body.instruction.slice(0, MAX_TEXT_LENGTH);
      }
      if (body.model === null) {
        conversation.model = null;
      } else if (body.model && typeof body.model === 'object') {
        conversation.model = body.model;
      }
      conversation.updatedAt = now();
      await persist();
      return sendJson(response, 200, { ok: true, conversation: publicConversation(conversation) });
    }

    if (conversationMatch && method === 'DELETE') {
      const conversation = findConversation(conversationMatch[1]);
      if (!conversation) return sendJson(response, 404, { ok: false, error: 'NOT_FOUND' });
      store.conversations = store.conversations.filter((item) => item.id !== conversation.id);
      for (const [callId, call] of calls) {
        if (call.conversationId === conversation.id) calls.delete(callId);
      }
      if (store.activeConversationId === conversation.id) {
        store.activeConversationId = store.conversations[0]?.id ?? null;
      }
      await persist();
      return sendJson(response, 200, { ok: true });
    }

    const messageMatch = path.match(/^\/api\/conversations\/([^/]+)\/messages$/);
    if (messageMatch && method === 'POST') {
      const conversation = findConversation(messageMatch[1]);
      if (!conversation) return sendJson(response, 404, { ok: false, error: 'NOT_FOUND' });
      const body = await readJsonBody(request);
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text) return sendJson(response, 400, { ok: false, error: 'EMPTY_MESSAGE' });
      if (text.length > MAX_TEXT_LENGTH) {
        return sendJson(response, 400, { ok: false, error: 'TEXT_TOO_LONG' });
      }
      if (body.model && typeof body.model === 'object') conversation.model = body.model;
      try {
        const call = startRun(conversation, text);
        return sendJson(response, 200, { ok: true, callId: call.id });
      } catch (error) {
        return sendJson(response, 503, { ok: false, error: errorCode(error) });
      }
    }

    const cancelMatch = path.match(/^\/api\/calls\/([^/]+)\/cancel$/);
    if (cancelMatch && method === 'POST') {
      const call = calls.get(cancelMatch[1]);
      if (!call) return sendJson(response, 404, { ok: false, error: 'NOT_FOUND' });
      call.controller?.abort();
      return sendJson(response, 200, { ok: true });
    }

    const permissionMatch = path.match(/^\/api\/messages\/([^/]+)\/permission$/);
    if (permissionMatch && method === 'POST') {
      const message = findMessage(permissionMatch[1]);
      if (!message?.pendingPermission) {
        return sendJson(response, 404, { ok: false, error: 'NO_PENDING_PERMISSION' });
      }
      const body = await readJsonBody(request);
      const decision = body.decision === 'allowOnce' ? 'allowOnce' : 'deny';
      const pending = message.pendingPermission;
      try {
        await context.agent?.reply({
          sessionId: pending.sessionId,
          requestId: pending.requestId,
          decision,
        });
        message.pendingPermission = null;
        message.activity.push({ kind: 'permission.decided', decision, at: now() });
        await persist();
        return sendJson(response, 200, { ok: true });
      } catch (error) {
        const code = errorCode(error);
        if (code !== 'REQUEST_NOT_FOUND') {
          return sendJson(response, 409, { ok: false, error: code });
        }
        message.pendingPermission = null;
        await persist();
        return sendJson(response, 200, { ok: true });
      }
    }

    const answerMatch = path.match(/^\/api\/messages\/([^/]+)\/answer$/);
    if (answerMatch && method === 'POST') {
      const message = findMessage(answerMatch[1]);
      if (!message) return sendJson(response, 404, { ok: false, error: 'NOT_FOUND' });
      const conversation = store.conversations.find((item) =>
        (item.messages ?? []).some((entry) => entry.id === message.id),
      );
      if (!conversation) return sendJson(response, 404, { ok: false, error: 'NOT_FOUND' });
      const body = await readJsonBody(request);
      const answers = Array.isArray(body.answers) ? body.answers : [];
      try {
        const call = startAnswer(conversation, message, answers);
        return sendJson(response, 200, { ok: true, callId: call.id });
      } catch (error) {
        return sendJson(response, 409, { ok: false, error: errorCode(error) });
      }
    }

    const activeMatch = path.match(/^\/api\/active\/([^/]+)$/);
    if (activeMatch && method === 'POST') {
      const conversation = findConversation(activeMatch[1]);
      if (!conversation) return sendJson(response, 404, { ok: false, error: 'NOT_FOUND' });
      store.activeConversationId = conversation.id;
      await persist();
      return sendJson(response, 200, { ok: true });
    }

    return sendJson(response, 404, { ok: false, error: 'NOT_FOUND' });
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    void (async () => {
      try {
        if (url.pathname.startsWith('/api/')) {
          await handleApi(request, response, url);
          return;
        }
        const entry = CLIENT_FILES.get(url.pathname);
        if (entry && (request.method === 'GET' || request.method === 'HEAD')) {
          const [file, contentType] = entry;
          const content = await readFile(join(context.pluginRoot, 'miniapp', 'client', file));
          response.writeHead(200, {
            'content-type': contentType,
            'cache-control': 'no-store',
          });
          response.end(request.method === 'HEAD' ? undefined : content);
          return;
        }
        if (url.pathname === '/') {
          response.writeHead(302, { location: '/console' });
          response.end();
          return;
        }
        sendJson(response, 404, { ok: false, error: 'NOT_FOUND' });
      } catch (error) {
        const code = errorCode(error);
        if (!response.headersSent) {
          sendJson(response, code === 'NOT_FOUND' ? 404 : 400, { ok: false, error: code });
        } else {
          response.end();
        }
      }
    })();
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('miniapp.runtime.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    observerStopped = true;
    observerAbort?.abort();
    for (const call of calls.values()) call.controller?.abort();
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
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve();
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections?.();
  });
}
