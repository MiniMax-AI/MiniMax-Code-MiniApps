// @ts-check
//
// Regression tests for 「让 Agent 重写提示词」.
//
// The turn only proposes a text: nothing is written to the draft and nothing is
// rendered. An answer that cannot be used as a prompt is refused rather than
// offered.

import test from 'node:test';
import assert from 'node:assert/strict';

import { cleanSuggestion, createPromptWriter } from '../miniapp/node/prompt-writer.mjs';
import { MAX_PROMPT_LENGTH } from '../miniapp/node/content.mjs';

const slot = {
  id: 'cover',
  role: '封面主图',
  ratio: '47:20',
  pixels: '900×383',
  anchor: '文章首图（公众号列表与正文顶部）',
  prompt: '公众号文章封面主视觉。文章主题：某位演员与某个角色。',
};

const draft = { id: 'd1', topic: '某位演员与某个角色', title: '同一标题' };

/**
 * @param {string} text
 * @param {{ status?: string, pendingQuestion?: any }} [options]
 */
function fakeAgent(text, options = {}) {
  /** @type {any[]} */
  const runCalls = [];
  return {
    runCalls,
    agent: {
      run: async (/** @type {any} */ input) => {
        runCalls.push(input);
        return {
          sessionId: 'sess-1',
          status: options.status || 'finished',
          text,
          ...(options.pendingQuestion ? { pendingQuestion: options.pendingQuestion } : {}),
        };
      },
      answer: async () => ({ sessionId: 'sess-1', status: 'finished', text }),
      reply: async () => {},
    },
  };
}

/**
 * @returns {Promise<void>}
 */
async function tick() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

test('the turn is told the current prompt and why the slot failed', async () => {
  const { agent, runCalls } = fakeAgent('改写后的提示词');
  const writer = createPromptWriter({ agent });
  writer.start({
    draft,
    slot,
    currentPrompt: slot.prompt,
    failureReason: '图片生成失败：内容审核未通过',
  });
  await tick();

  assert.equal(runCalls.length, 1);
  const text = runCalls[0].text;
  assert.match(text, /当前提示词开始/);
  assert.match(text, /某位演员与某个角色/);
  assert.match(text, /上一次渲染失败的原因：图片生成失败：内容审核未通过/);
  assert.match(text, /不要出现文字、水印、logo 或二维码/);
  assert.match(text, new RegExp(`不超过 ${MAX_PROMPT_LENGTH} 字`));
});

test('a slot without a recorded failure says so instead of inventing one', async () => {
  const { agent, runCalls } = fakeAgent('改写后的提示词');
  const writer = createPromptWriter({ agent });
  writer.start({ draft, slot, currentPrompt: slot.prompt, failureReason: '' });
  await tick();

  assert.match(runCalls[0].text, /没有记录到失败原因/);
});

test('a finished turn offers the cleaned suggestion and writes nothing', async () => {
  const { agent } = fakeAgent('```\n提示词：改写后的提示词\n```');
  const writer = createPromptWriter({ agent });
  const { callId } = writer.start({ draft, slot, currentPrompt: slot.prompt, failureReason: '' });
  await tick();

  const record = writer.read(callId);
  assert.equal(record.status, 'done');
  assert.equal(record.suggestion, '改写后的提示词');
  assert.equal(record.slotId, 'cover');
});

test('an answer that is not a usable prompt is refused', async () => {
  for (const answer of ['', '   ', '\n\n']) {
    const { agent } = fakeAgent(answer);
    const writer = createPromptWriter({ agent });
    const { callId } = writer.start({ draft, slot, currentPrompt: slot.prompt, failureReason: '' });
    await tick();

    const record = writer.read(callId);
    assert.equal(record.status, 'failed', `answer ${JSON.stringify(answer)} must be refused`);
    assert.equal(record.suggestion, '');
  }
});

test('an answer longer than the limit is refused, not truncated', async () => {
  const { agent } = fakeAgent('x'.repeat(MAX_PROMPT_LENGTH + 1));
  const writer = createPromptWriter({ agent });
  const { callId } = writer.start({ draft, slot, currentPrompt: slot.prompt, failureReason: '' });
  await tick();

  const record = writer.read(callId);
  assert.equal(record.status, 'failed');
  assert.equal(record.suggestion, '');
  assert.match(record.failureMessage, /超过/);
});

test('a turn that asks a question is answered and then offers its suggestion', async () => {
  const questionnaire = {
    schemaVersion: 2,
    id: 'q-1',
    title: '确认',
    mode: 'questionnaire',
    steps: [{ id: 's1', question: '保留原构图吗？', selectionMode: 'single', options: [{ id: 'yes', label: '保留' }] }],
  };
  const { agent } = fakeAgent('pending', {
    status: 'waiting_answer',
    pendingQuestion: { requestId: 'req-1', mode: 'questionnaire', request: questionnaire },
  });
  const writer = createPromptWriter({ agent });
  const { callId } = writer.start({ draft, slot, currentPrompt: slot.prompt, failureReason: '' });
  await tick();

  assert.equal(writer.read(callId).status, 'waiting_answer');
  const outcome = await writer.answerQuestion(callId, [{ stepId: 's1', selectedOptionIds: ['yes'] }]);
  assert.equal(outcome.ok, true);
  assert.equal(writer.read(callId).suggestion, 'pending');
});

test('an unknown call id reads as nothing', () => {
  const writer = createPromptWriter({ agent: undefined });
  assert.equal(writer.read('nope'), null);
});

test('cleanSuggestion takes off fences, a label and wrapping quotes', () => {
  assert.equal(cleanSuggestion('```text\n只画一张面具\n```'), '只画一张面具');
  assert.equal(cleanSuggestion('提示词：只画一张面具'), '只画一张面具');
  assert.equal(cleanSuggestion('改写后的提示词：只画一张面具'), '只画一张面具');
  assert.equal(cleanSuggestion('「只画一张面具」'), '只画一张面具');
  assert.equal(cleanSuggestion('  第一行  \r\n\r\n\r\n第二行  '), '第一行\n\n第二行');
  assert.equal(cleanSuggestion(undefined), '');
});
