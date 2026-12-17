// @ts-check

/**
 * One Agent turn, from start to a finished answer.
 *
 * The page polls a call record for progress, permission asks and
 * questionnaire steps; this module owns that record and nothing else. What a
 * turn *does* with its answer is the caller's business, passed in as `finish`,
 * so a body polish that commits a new version and a prompt rewrite that only
 * proposes text share the same plumbing instead of two copies of it.
 *
 * A questionnaire is addressed by its `requestId`. The Host carries that id on
 * the `question.requested` event and on `result.pendingQuestion`, next to the
 * questionnaire itself — never inside it — so the id is kept on its own here.
 * Node names the questionnaire `requestId`; only the page uses `questionId`.
 */

import { randomUUID } from 'node:crypto';

/**
 * @param {any} context
 */
export function createAgentTurns(context) {
  /** @type {Map<string, any>} */
  const calls = new Map();
  /** @type {Map<string, string>} */
  const sessions = new Map();

  /**
   * @param {string} callId
   * @returns {any}
   */
  function read(callId) {
    const record = calls.get(callId);
    if (!record) return null;
    const { controller, finish, text, sessionKey, ...rest } = record;
    return { callId, ...rest };
  }

  /**
   * @param {any} record
   * @param {string} code
   * @param {string} message
   */
  function fail(record, code, message) {
    record.status = 'failed';
    record.failureCode = code;
    record.failureMessage = message;
  }

  /**
   * Start one turn.
   *
   * `sessionKey` decides which earlier session a later turn continues: two
   * kinds of work on the same draft keep their own threads.
   *
   * @param {{
   *   sessionKey: string,
   *   text: string,
   *   draftId?: string,
   *   finish: (record: any, text: string) => Promise<{ ok: boolean, message: string }>,
   * }} options
   * @returns {{ callId: string }}
   */
  function start(options) {
    const callId = randomUUID();
    const record = {
      callId,
      draftId: options.draftId || '',
      status: 'running',
      streamed: '',
      result: null,
      failureCode: '',
      failureMessage: '',
      message: '',
      permission: null,
      question: null,
      /** The questionnaire's id, kept beside the questionnaire and not inside it. */
      questionRequestId: '',
      sessionId: '',
      controller: new AbortController(),
      /** Kept on the record so a continued turn finishes exactly like the first one. */
      finish: options.finish,
    };
    calls.set(callId, record);

    if (!context.agent) {
      fail(record, 'AGENT_UNAVAILABLE', '当前 Mini App 未获得 Agent 调用权限');
      return { callId };
    }

    const previousSession = sessions.get(options.sessionKey);

    const onEvent = (/** @type {any} */ event) => {
      if (event.type === 'turn.started') {
        record.sessionId = event.sessionId;
        sessions.set(options.sessionKey, event.sessionId);
      } else if (event.type === 'text.delta') {
        record.streamed += event.text;
      } else if (event.type === 'permission.requested') {
        record.permission = {
          sessionId: event.sessionId,
          requestId: event.requestId,
          toolName: event.toolName,
          reason: event.reason,
          toolInput: event.toolInput || '',
        };
      } else if (event.type === 'question.requested') {
        record.questionRequestId = String(event.requestId ?? '');
        record.question = event.request;
      }
    };

    void (async () => {
      try {
        const result = await context.agent.run(
          previousSession ? { text: options.text, sessionId: previousSession } : { text: options.text },
          { signal: record.controller.signal, onEvent },
        );
        record.result = result;
        record.sessionId = result.sessionId || record.sessionId;
        sessions.set(options.sessionKey, record.sessionId);
        if (result.pendingQuestion) {
          record.questionRequestId = String(result.pendingQuestion.requestId ?? '');
          record.question = result.pendingQuestion.request;
          record.status = 'waiting_answer';
          return;
        }
        const answer = typeof result.text === 'string' ? result.text.trim() : '';
        if (result.status !== 'finished' || !answer) {
          fail(record, result.error?.code || result.status || 'AGENT_NO_RESULT', 'Agent 未产出可用结果');
          return;
        }
        await applyFinish(record, answer);
      } catch (error) {
        fail(record, /** @type {any} */ (error)?.code || 'AGENT_CALL_FAILED', /** @type {any} */ (error)?.message || '');
      }
    })();

    return { callId };
  }

  /**
   * @param {any} record
   * @param {string} answer
   */
  async function applyFinish(record, answer) {
    try {
      const outcome = await record.finish(record, answer);
      record.message = outcome.message || '';
      if (outcome.ok) {
        record.status = 'done';
      } else {
        record.status = 'failed';
        record.failureMessage = outcome.message || record.failureMessage;
      }
    } catch (error) {
      fail(record, /** @type {any} */ (error)?.code || 'AGENT_FINISH_FAILED', /** @type {any} */ (error)?.message || '');
    }
  }

  /**
   * @param {string} callId
   * @param {'allowOnce'|'deny'} decision
   */
  async function replyPermission(callId, decision) {
    const record = calls.get(callId);
    if (!record || !record.permission) return { ok: false, message: '没有待处理的授权请求' };
    if (!context.agent) return { ok: false, message: 'Agent 不可用' };
    try {
      await context.agent.reply({
        sessionId: record.permission.sessionId,
        requestId: record.permission.requestId,
        decision,
      });
      record.permission = null;
      return { ok: true, message: decision === 'allowOnce' ? '已允许本次调用' : '已拒绝本次调用' };
    } catch (error) {
      return { ok: false, message: `回复授权失败：${/** @type {any} */ (error)?.code || '未知错误'}` };
    }
  }

  /**
   * Answer a questionnaire and continue the turn.
   *
   * The `finish` callback is the one the run was started with, so a turn that
   * asked a question ends exactly like a turn that did not.
   *
   * @param {string} callId
   * @param {any[]} answers
   */
  async function answerQuestion(callId, answers) {
    const record = calls.get(callId);
    if (!record || !record.question) return { ok: false, message: '没有待回答的问题' };
    if (!context.agent) return { ok: false, message: 'Agent 不可用' };
    const sessionId = record.sessionId || record.result?.sessionId;
    const requestId = record.questionRequestId;
    if (!sessionId || !requestId) return { ok: false, message: '问题上下文已失效' };
    record.status = 'running';
    record.question = null;
    try {
      const result = await context.agent.answer({ sessionId, requestId, answers }, {});
      record.result = result;
      const answer = typeof result.text === 'string' ? result.text.trim() : '';
      if (result.pendingQuestion) {
        record.questionRequestId = String(result.pendingQuestion.requestId ?? '');
        record.question = result.pendingQuestion.request;
        record.status = 'waiting_answer';
        return { ok: true, message: 'Agent 继续提问' };
      }
      if (result.status === 'finished' && answer) {
        await applyFinish(record, answer);
        return { ok: record.status === 'done', message: record.message || record.failureMessage || 'Agent 未产出可用结果' };
      }
      fail(record, result.error?.code || result.status || 'AGENT_NO_RESULT', 'Agent 未产出可用结果');
      return { ok: false, message: 'Agent 未产出可用结果' };
    } catch (error) {
      fail(record, /** @type {any} */ (error)?.code || 'AGENT_CALL_FAILED', /** @type {any} */ (error)?.message || '');
      return { ok: false, message: `继续对话失败：${/** @type {any} */ (error)?.code || '未知错误'}` };
    }
  }

  /**
   * @param {string} callId
   */
  function cancel(callId) {
    const record = calls.get(callId);
    if (!record) return { ok: false, message: '任务不存在' };
    record.controller.abort();
    if (record.status === 'running') record.status = 'cancelled';
    return { ok: true, message: '已请求取消' };
  }

  return { start, read, replyPermission, answerQuestion, cancel };
}
