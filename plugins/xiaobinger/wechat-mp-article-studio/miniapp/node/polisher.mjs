// @ts-check

/**
 * 「交给 Agent 润色」 — an Agent turn that rewrites the article body.
 *
 * The turn runs in the Node service (context.agent), because the result has to
 * be committed as a new draft version through the same domain service as every
 * other mutation. The page polls a call record for progress, permission asks
 * and questionnaire steps; `agent-turn.mjs` owns that record.
 *
 * The polished text always becomes a *new version*; the previous version is
 * kept, so nothing the user wrote is destroyed by an Agent turn.
 */

import { createAgentTurns } from './agent-turn.mjs';

export function createPolisher(context) {
  const turns = createAgentTurns(context);

  /**
   * @param {any} draft
   * @param {string} note
   * @returns {string}
   */
  function buildPrompt(draft, note) {
    const topic = String(draft.topic ?? '').trim();
    const title = String(draft.title ?? '').trim();
    const body = String(draft.body ?? '').trim();
    return [
      '你正在为一篇微信公众号文章做文字润色。请只返回润色后的正文，不要任何解释、前言、后记或代码块围栏。',
      '',
      `文章主题：${topic || '（未填写）'}`,
      `文章标题：${title || '（未填写）'}`,
      note ? `额外要求：${note}` : '额外要求：保持原有事实与数据不变，段落更清晰，节奏更适合移动端阅读。',
      '',
      '请保留原有的结构标记：## 为二级标题、### 为三级标题、> 为引用、- 为列表项、**加粗** 保留。',
      '不要新增事实、案例或数据；不要写标题；不要输出除正文以外的内容。',
      '',
      '--- 原正文开始 ---',
      body,
      '--- 原正文结束 ---',
    ].join('\n');
  }

  /**
   * Start one polish run.
   *
   * @param {any} draft
   * @param {string} note
   * @param {(draftId: string, body: string, source: string) => Promise<any>} commit
   * @returns {{ callId: string }}
   */
  function start(draft, note, commit) {
    const articleKey = String(draft.articleId ?? draft.id);
    return turns.start({
      sessionKey: `article:${articleKey}`,
      draftId: String(draft.id ?? ''),
      text: buildPrompt(draft, note),
      // The status is only `done` when the version was really written, so the
      // page never claims a version was saved when nothing was.
      finish: async (record, polished) => {
        try {
          const saved = await commit(record.draftId, polished, 'agent');
          record.committed = true;
          record.committedVersion = Number(saved?.version ?? 0) || 0;
          return {
            ok: true,
            message: record.committedVersion ? `润色完成，已保存为 v${record.committedVersion}` : '润色完成，已保存为新版本',
          };
        } catch (error) {
          record.committed = false;
          record.committedVersion = 0;
          record.failureCode = 'COMMIT_FAILED';
          const message = /** @type {any} */ (error)?.message || '润色内容未能保存为新版本，草稿保持不变。';
          record.failureMessage = message;
          return { ok: false, message };
        }
      },
    });
  }

  /**
   * @param {string} callId
   * @returns {any}
   */
  function read(callId) {
    const view = turns.read(callId);
    if (!view) return null;
    return { ...view, committed: Boolean(view.committed), committedVersion: view.committedVersion || 0 };
  }

  return {
    start,
    read,
    replyPermission: turns.replyPermission,
    answerQuestion: turns.answerQuestion,
    cancel: turns.cancel,
  };
}
