// @ts-check
//
// Regression tests for the plain body.
//
// An interface that builds the article itself takes the images as files and
// the body as text, with each image named on a line of its own. The plain
// body is what the app hands to such an interface and what 「复制正文」 copies.

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildPlan, MAX_PROMPT_LENGTH, preparePromptOverride, toPlainBody } from '../miniapp/node/content.mjs';
import { BUILTIN_STYLES, findStyle } from '../miniapp/node/styles.mjs';

const body = [
  '开篇一段。',
  '',
  '## 第一小节',
  '',
  '第一小节的正文。',
  '',
  '> 一句引用。',
  '',
  '## 第二小节',
  '',
  '- 要点一',
  '- **要点二**',
  '',
  '结尾一段。',
].join('\n');

const draft = { title: '标题', body };

test('the plain body keeps the order of the sections', () => {
  const text = toPlainBody(draft, {});
  const lines = text.split('\n\n');
  assert.equal(lines[0], '开篇一段。');
  assert.equal(lines[1], '第一小节');
  assert.equal(lines[2], '第一小节的正文。');
  assert.equal(lines[3], '一句引用。');
  assert.equal(lines[4], '第二小节');
  assert.equal(lines[5], '要点一');
  assert.equal(lines[6], '要点二');
  assert.equal(lines[7], '结尾一段。');
});

test('the plain body names every illustration by its local path', () => {
  const text = toPlainBody(draft, {
    illustrations: {
      'illustration-1': 'C:\\assets\\one.jpg',
      'illustration-2': 'C:\\assets\\two.jpg',
    },
  });
  const blocks = text.split('\n\n');
  assert.equal(blocks[1], '第一小节');
  assert.equal(blocks[2], '![](C:\\assets\\one.jpg)');
  assert.equal(blocks[5], '第二小节');
  assert.equal(blocks[6], '![](C:\\assets\\two.jpg)');
  // The marker line holds nothing but the image.
  for (const line of text.split('\n')) {
    if (line.startsWith('![](')) assert.match(line, /^!\[\]\(.+\)$/);
  }
});

test('the plain body carries no markdown emphasis', () => {
  const text = toPlainBody(draft, {});
  assert.equal(text.includes('**'), false);
  assert.match(text, /要点二/);
});

test('a body without illustrations has no markers', () => {
  const text = toPlainBody(draft, {});
  assert.equal(text.includes('![]('), false);
});

test('the plain body of an empty draft is empty', () => {
  assert.equal(toPlainBody({ body: '' }, {}), '');
});

test('an image reference in the body is kept only when it is inside the assets directory', () => {
  const root = 'C:\\plugin\\data\\assets';
  const withImages = {
    title: '标题',
    body: [
      '正常一段。',
      '',
      '![](C:\\plugin\\data\\assets\\6f1c.jpg)',
      '',
      '![](file:///C:/Windows/win.ini)',
      '',
      '![](https://example.com/x.png)',
      '',
      '<img src="file:///D:/secret.png" />',
      '',
      '继续。',
      '',
      '[[img:C:\\Windows\\win.ini]]',
      '',
      '结尾。',
    ].join('\n'),
  };

  const text = toPlainBody(withImages, { assetsRoot: root, illustrations: {} });
  assert.match(text, /正常一段/);
  assert.match(text, /!\[\]\(C:\\plugin\\data\\assets\\6f1c\.jpg\)/);
  assert.equal(text.includes('win.ini'), false, 'a path outside the assets directory was named');
  assert.equal(text.includes('example.com'), false);
  assert.equal(text.includes('secret.png'), false);
  assert.match(text, /继续/);
  assert.match(text, /结尾/);
});

test('without a known assets directory no image reference from the body survives', () => {
  const draftWithImage = { body: '一段。\n\n![](file:///C:/Windows/win.ini)\n\n又一段。' };
  const text = toPlainBody(draftWithImage, {});
  assert.equal(text.includes('win.ini'), false);
  assert.equal(text.includes('![]('), false);
  assert.match(text, /一段/);
  assert.match(text, /又一段/);
});

test('an illustration path outside the assets directory is not named either', () => {
  const text = toPlainBody(draft, {
    assetsRoot: 'C:\\plugin\\data\\assets',
    illustrations: {
      'illustration-1': 'C:\\Windows\\win.ini',
      'illustration-2': 'C:\\plugin\\data\\assets\\two.jpg',
    },
  });
  assert.equal(text.includes('win.ini'), false);
  assert.match(text, /!\[\]\(C:\\plugin\\data\\assets\\two\.jpg\)/);
});

/* ------------------------------------------------------------------ *
 * Hand-written prompts
 *
 * The automatic prompt is derived from the topic, the body and the style, so
 * it carries whatever the article is about — a name the image service refuses,
 * for instance. A slot can therefore be given a prompt of its own, and that
 * prompt is the one the renderer sends.
 * ------------------------------------------------------------------ */

const style = findStyle('style-minimal', BUILTIN_STYLES);

const promptDraft = {
  topic: '一个关于钢铁面具的故事',
  title: '一个关于钢铁面具的故事',
  body: ['开篇。', '', '## 第一小节', '', '第一段。', '', '## 第二小节', '', '第二段。'].join('\n'),
  styleId: 'style-minimal',
  coverRatio: 'wide',
  coverWithTitle: false,
  assets: { cover: null, illustrations: {} },
};

test('a slot without an override uses the automatic prompt', () => {
  const plan = buildPlan(promptDraft, style);
  assert.equal(plan.cover.promptSource, 'auto');
  assert.equal(plan.cover.prompt, plan.cover.autoPrompt);
  assert.match(plan.cover.prompt, /文章主题：一个关于钢铁面具的故事/);
});

test('a hand-written prompt replaces the automatic one for that slot only', () => {
  const draft = {
    ...promptDraft,
    promptOverrides: {
      cover: { prompt: '只画一张铁面具的特写，不要出现任何人名。', anchor: '文章首图（公众号列表与正文顶部）', updatedAt: '' },
    },
  };
  const plan = buildPlan(draft, style);
  assert.equal(plan.cover.promptSource, 'manual');
  assert.equal(plan.cover.prompt, '只画一张铁面具的特写，不要出现任何人名。');
  // The automatic prompt is still there, so the page can put it back.
  assert.match(plan.cover.autoPrompt, /文章主题/);
  assert.equal(plan.illustrations[0].promptSource, 'auto');
});

test('an override does not follow its section into another slot', () => {
  const draft = {
    ...promptDraft,
    promptOverrides: {
      'illustration-1': { prompt: '给第一小节画的图', anchor: '小节「旧标题」之后', updatedAt: '' },
    },
  };
  const plan = buildPlan(draft, style);
  assert.equal(plan.illustrations[0].promptSource, 'auto');
  assert.equal(plan.illustrations[0].overrideStale, true);
  assert.equal(plan.illustrations[0].prompt, plan.illustrations[0].autoPrompt);
});

test('an empty or missing override is the automatic prompt', () => {
  const draft = {
    ...promptDraft,
    promptOverrides: { cover: { prompt: '   ', anchor: '', updatedAt: '' }, 'illustration-1': {} },
  };
  const plan = buildPlan(draft, style);
  assert.equal(plan.cover.promptSource, 'auto');
  assert.equal(plan.illustrations[0].promptSource, 'auto');
});

test('a prompt is stored trimmed, with line endings normalised', () => {
  const plan = buildPlan(promptDraft, style);
  const outcome = preparePromptOverride(plan, 'cover', '  第一行  \r\n\r\n\r\n第二行  ');
  assert.ok(outcome.ok);
  assert.equal(outcome.record.prompt, '第一行\n\n第二行');
  assert.equal(outcome.record.anchor, plan.cover.anchor);
});

test('an empty prompt, and the automatic prompt itself, store nothing', () => {
  const plan = buildPlan(promptDraft, style);
  const empty = preparePromptOverride(plan, 'cover', '   ');
  assert.ok(empty.ok);
  assert.equal(empty.record, null);
  const same = preparePromptOverride(plan, 'cover', plan.cover.autoPrompt);
  assert.ok(same.ok);
  assert.equal(same.record, null);
});

test('a prompt for a slot that does not exist is refused', () => {
  const plan = buildPlan(promptDraft, style);
  const outcome = preparePromptOverride(plan, 'illustration-9', 'x');
  assert.equal(outcome.ok, false);
  assert.equal(outcome.code, 'slot_not_found');
});

test('a prompt longer than the limit is refused', () => {
  const plan = buildPlan(promptDraft, style);
  const outcome = preparePromptOverride(plan, 'cover', 'x'.repeat(MAX_PROMPT_LENGTH + 1));
  assert.equal(outcome.ok, false);
  assert.equal(outcome.code, 'prompt_too_long');
});
