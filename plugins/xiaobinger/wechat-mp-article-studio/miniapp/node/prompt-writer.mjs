// @ts-check

/**
 * 「让 Agent 重写提示词」 — an Agent turn that proposes a prompt for one image
 * slot.
 *
 * The automatic prompt is derived from the topic, the body and the style, so it
 * carries whatever the article is about; when the image service refuses that,
 * the slot keeps failing and nothing in the page can change it. This turn is
 * asked to rewrite that one prompt, with the reason the last render failed.
 *
 * The turn only *proposes*. Nothing is written to the draft and nothing is
 * rendered: the page puts the text into the slot's editor, and the user saves
 * or renders it. A suggestion that cannot be used — empty, or longer than the
 * limit — is refused rather than offered.
 */

import { createAgentTurns } from './agent-turn.mjs';
import { MAX_PROMPT_LENGTH, normalizePrompt } from './content.mjs';

/**
 * The Agent's answer as a prompt: code fences, a leading 「提示词：」 label and
 * wrapping quotes taken off, then normalised like any other prompt.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function cleanSuggestion(value) {
  let text = String(value ?? '').trim();
  const fenced = /^```[a-zA-Z]*[ \t]*\n([\s\S]*?)\n?```$/.exec(text);
  if (fenced) text = fenced[1].trim();
  text = text.replace(/^(?:改写后的|新的)?提示词(?:如下)?\s*[：:]\s*/u, '');
  const quoted = /^(「[\s\S]*」|“[\s\S]*”|"[\s\S]*")$/.exec(text);
  if (quoted) text = text.slice(1, -1).trim();
  return normalizePrompt(text);
}

/**
 * @param {any} context
 */
export function createPromptWriter(context) {
  const turns = createAgentTurns(context);

  /**
   * @param {{ draft: any, slot: any, currentPrompt: string, failureReason: string }} input
   * @returns {string}
   */
  function buildPrompt(input) {
    const { draft, slot, currentPrompt, failureReason } = input;
    const topic = String(draft.topic ?? '').trim();
    const title = String(draft.title ?? '').trim();
    return [
      '你正在为一张微信公众号配图改写图片生成提示词。请只输出改写后的提示词正文，不要解释、前言、后记、标题或代码块围栏。',
      '',
      `图位：${slot.role}（${slot.ratio}，${slot.pixels}）`,
      `画面用途：${slot.anchor}`,
      `文章主题：${topic || '（未填写）'}`,
      `文章标题：${title || '（未填写）'}`,
      '',
      '--- 当前提示词开始 ---',
      currentPrompt,
      '--- 当前提示词结束 ---',
      '',
      failureReason
        ? `上一次渲染失败的原因：${failureReason}`
        : '这个图位没有记录到失败原因；请按下面的要求把提示词改得更稳妥。',
      '',
      '改写要求：',
      '1. 保留原来的画面比例、视觉风格和用途，不要改成另一张图。',
      '2. 如果失败原因指向内容审核、敏感词、版权或人物/作品名，或者原因并不明确（例如只说没有返回图片），就把可能触发审核的名字（真实人名、电影名、剧名、品牌名、版权角色名）换成不含名字的描述性画面，并把提示词写得更短；如果失败原因是超时或提示词过长，就只做精简。',
      '3. 画面里不要出现文字、水印、logo 或二维码。',
      '4. 不要出现本地文件路径、网址或代码。',
      `5. 总长度不超过 ${MAX_PROMPT_LENGTH} 字。`,
      '6. 只输出提示词正文。',
    ].join('\n');
  }

  /**
   * @param {{ draft: any, slot: any, currentPrompt: string, failureReason: string }} input
   * @returns {{ callId: string }}
   */
  function start(input) {
    return turns.start({
      // A prompt rewrite keeps its own thread, so it never inherits the
      // conversation of a body polish on the same draft.
      sessionKey: `prompt:${String(input.draft.id ?? '')}`,
      draftId: String(input.draft.id ?? ''),
      text: buildPrompt(input),
      finish: async (record, text) => {
        const suggestion = cleanSuggestion(text);
        if (!suggestion) {
          return { ok: false, message: 'Agent 没有给出可用的提示词，原提示词保持不变。' };
        }
        if (suggestion.length > MAX_PROMPT_LENGTH) {
          return {
            ok: false,
            message: `Agent 给出的提示词有 ${suggestion.length} 字，超过 ${MAX_PROMPT_LENGTH} 字上限，未采用。`,
          };
        }
        record.slotId = String(input.slot.id ?? '');
        record.suggestion = suggestion;
        return { ok: true, message: 'Agent 已给出改写，检查后点「保存提示词」或直接渲染' };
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
    return { ...view, suggestion: view.suggestion || '', slotId: view.slotId || '' };
  }

  return {
    start,
    read,
    replyPermission: turns.replyPermission,
    answerQuestion: turns.answerQuestion,
    cancel: turns.cancel,
  };
}
