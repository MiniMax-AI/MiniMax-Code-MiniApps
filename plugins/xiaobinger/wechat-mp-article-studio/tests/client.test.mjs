// @ts-check
//
// Regression tests for the page.
//
// The page renders the board's own notice and states what the polish run
// really did. Both are checked here with a small DOM stub, so a null state
// can never take the detail view down again.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const clientDir = join(here, '..', 'miniapp', 'client');

/**
 * A DOM stub with just enough of the API for the client script.
 *
 * @param {any} snapshot
 * @param {any} tools
 * @param {any} [exportPayload]
 */
function makeDom(
  snapshot,
  tools = { tools: [], partial: false, error: '' },
  exportPayload = {
    title: '标题',
    digest: '摘要',
    html: '<p>styled html</p>',
    text: 'plain text\n\n![](C:\\assets\\one.jpg)',
  },
  suggestPayload = { call: { status: 'done', suggestion: 'Agent 改写后的提示词', message: '' } },
) {
  /** @type {Map<string, any>} */
  const elements = new Map();
  /** @type {Record<string, any>} */
  const listeners = {};

  /**
   * @returns {any}
   */
  const createElement = () => ({
    innerHTML: '',
    textContent: '',
    className: '',
    hidden: false,
    srcdoc: '',
    value: '',
    dataset: {},
    style: {},
    setAttribute() {},
    removeAttribute() {},
    appendChild() {},
    focus() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
  });

  const document = {
    getElementById(id) {
      if (!elements.has(id)) {
        const element = createElement();
        element.id = id;
        if (String(id).startsWith('prompt-')) {
          // Every write into a prompt editor is recorded, so a test can tell
          // "left alone" from "put back".
          let current = '';
          Object.defineProperty(element, 'value', {
            get: () => current,
            set: (next) => {
              writes.push({ id: String(id), value: String(next) });
              current = String(next);
            },
            enumerable: true,
          });
        }
        elements.set(id, element);
      }
      return elements.get(id);
    },
    querySelectorAll(selector) {
      // Only the prompt editors are looked up by the page; a real DOM would
      // return the rendered ones, and the stub keeps the ones a test created.
      if (selector !== 'textarea.prompt-editor') return [];
      return [...elements.values()].filter((element) => String(element.id || '').startsWith('prompt-'));
    },
    createElement,
    addEventListener(type, handler) {
      listeners[type] = handler;
    },
    body: createElement(),
    documentElement: createElement(),
  };

  /** @type {string[]} */
  const confirms = [];
  /** @type {{ path: string, method: string, body: string }[]} */
  const requests = [];
  /** @type {string[]} */
  const copied = [];
  /** @type {{ id: string, value: string }[]} */
  const writes = [];

  const window = {
    addEventListener() {},
    confirm: (/** @type {string} */ message) => {
      confirms.push(String(message));
      return true;
    },
    mcode: undefined,
  };

  const context = {
    document,
    window,
    navigator: { language: 'zh-CN', clipboard: { writeText: async (/** @type {string} */ text) => { copied.push(String(text)); } } },
    console,
    fetch: async (/** @type {string} */ path, /** @type {any} */ options = {}) => {
      requests.push({ path: String(path), method: String(options.method || 'GET'), body: String(options.body || '') });
      let payload = snapshot;
      if (String(path).startsWith('/api/tools')) payload = tools;
      else if (String(path).startsWith('/api/export/')) payload = exportPayload;
      else if (String(path).endsWith('/prompt-suggest')) payload = { callId: 'call-1', slot: 'cover' };
      else if (String(path).startsWith('/api/prompt-suggest/')) payload = suggestPayload;
      return { ok: true, status: 200, json: async () => payload };
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    AbortController,
    URL,
    JSON,
    Date,
    Math,
    Promise,
    Error,
    String,
    Number,
    Boolean,
    Object,
    Array,
    Map,
    Set,
  };
  context.globalThis = context;

  return { context, elements, listeners, document, window, confirms, requests, copied, writes };
}

/**
 * @param {any} snapshot
 * @param {any} [tools]
 * @param {any} [exportPayload]
 * @param {any} [suggestPayload]
 */
async function bootClient(snapshot, tools, exportPayload, suggestPayload) {
  const source = await readFile(join(clientDir, 'app.js'), 'utf8');
  const dom = makeDom(snapshot, tools, exportPayload, suggestPayload);
  vm.createContext(dom.context);
  vm.runInContext(source, dom.context, { filename: 'app.js' });
  // Let boot() finish its awaits.
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  return dom;
}

/**
 * @param {any} snapshot
 * @returns {any}
 */
function draftFixture(snapshot) {
  return {
    ...snapshot,
    drafts: [
      {
        id: 'draft-1',
        articleId: 'article-1',
        version: 1,
        title: '测试文章',
        topic: '测试文章',
        body: '## 小节\n\n正文',
        styleId: 'style-minimal',
        coverRatio: 'wide',
        coverWithTitle: false,
        status: 'draft',
        publish: null,
        assets: { cover: null, illustrations: {} },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        versionSource: 'manual',
        derived: { digest: '摘要', titleCandidates: ['测试文章'], outline: ['小节'], keyPoints: ['正文'] },
        plan: { cover: null, illustrations: [] },
        duplicate: { score: 0, verdict: '没有和往期文章重复', tone: 'ok', compared: [] },
        plan: {
          cover: {
            id: 'cover',
            role: '封面主图',
            ratio: '47:20',
            pixels: '900×383',
            anchor: '文章首图（公众号列表与正文顶部）',
            prompt: '封面提示词',
            checklist: ['比例 47:20'],
            status: 'pending',
          },
          illustrations: [
            {
              id: 'illustration-1',
              role: '插图 1',
              ratio: '16:9',
              pixels: '1080×608',
              anchor: '小节「小节」之后',
              prompt: '插图提示词',
              checklist: ['比例 16:9'],
              status: 'pending',
            },
          ],
        },
      },
    ],
  };
}

test('the board notice is rendered on the page', async () => {
  const snapshot = draftFixture({
    drafts: [],
    styles: [],
    statusLabels: { draft: '草稿' },
    notice: '本地状态文件不是有效的 JSON，原文件已完整保留为 state.corrupt-x.json，工作台已重置为空白。',
    updatedAt: '',
  });
  const dom = await bootClient(snapshot);
  const main = dom.elements.get('app-main');
  assert.match(main.innerHTML, /原文件已完整保留为 state\.corrupt-x\.json/);
  assert.match(main.innerHTML, /data-action="dismiss-notice"/);
});

test('no notice means no banner', async () => {
  const snapshot = draftFixture({
    drafts: [],
    styles: [],
    statusLabels: { draft: '草稿' },
    notice: '',
    updatedAt: '',
  });
  const dom = await bootClient(snapshot);
  const main = dom.elements.get('app-main');
  assert.doesNotMatch(main.innerHTML, /dismiss-notice/);
});

test('the detail view renders when no polish run happened', async () => {
  const snapshot = draftFixture({
    drafts: [],
    styles: [],
    statusLabels: { draft: '草稿' },
    notice: '',
    updatedAt: '',
  });
  const dom = await bootClient(snapshot);

  const action = { dataset: { action: 'open-draft', id: 'draft-1' } };
  await dom.listeners.click({
    target: {
      closest: (/** @type {string} */ selector) => (selector === '[data-action]' ? action : null),
    },
  });

  const main = dom.elements.get('app-main');
  assert.match(main.innerHTML, /测试文章/);
  assert.match(main.innerHTML, /发布前检查/);
});

test('the page does not claim a version was saved when none was', async () => {
  const snapshot = draftFixture({
    drafts: [],
    styles: [],
    statusLabels: { draft: '草稿' },
    notice: '',
    updatedAt: '',
  });
  const dom = await bootClient(snapshot);

  const action = { dataset: { action: 'open-draft', id: 'draft-1' } };
  await dom.listeners.click({
    target: {
      closest: (/** @type {string} */ selector) => (selector === '[data-action]' ? action : null),
    },
  });
  const main = dom.elements.get('app-main');
  assert.doesNotMatch(main.innerHTML, /润色完成，已保存为新版本/);
});

/* ------------------------------------------------------------------ *
 * Several publish interfaces: the page asks, the confirmation names.
 * ------------------------------------------------------------------ */

/**
 * @param {string} [chosen]
 * @returns {any}
 */
function interfaceFixture(chosen = '') {
  const snapshot = draftFixture({
    drafts: [],
    styles: [],
    statusLabels: { draft: '草稿' },
    notice: '',
    updatedAt: '',
  });
  const check = (key, label, detected, names) => ({
    key,
    label,
    status: 'confirmed',
    detected,
    detectedNames: names,
    chosen: '',
    note: '',
    confirmedBy: 'interface',
    confirmedAt: '2026-01-01T00:00:00.000Z',
  });
  snapshot.drafts[0].publishChecks = {
    account: check('account', '公众号账号授权', ['wechat / get_account_info'], ['mcp__wechat__get_account_info']),
    material: check('material', '素材访问范围', ['wechat / add_material'], ['mcp__wechat__add_material']),
    interface: {
      ...check(
        'interface',
        '可用发布接口',
        ['wechat / publish_article', 'wechat / freepublish'],
        ['mcp__wechat__publish_article', 'mcp__wechat__freepublish'],
      ),
      chosen,
    },
  };
  return snapshot;
}

/**
 * @param {any} dom
 * @param {any} dataset
 */
async function clickAction(dom, dataset) {
  const action = { dataset };
  await dom.listeners.click({
    target: {
      closest: (/** @type {string} */ selector) => (selector === '[data-action]' ? action : null),
    },
  });
}

test('the page offers a picker when several publish interfaces exist', async () => {
  const dom = await bootClient(interfaceFixture());
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });

  const main = dom.elements.get('app-main');
  assert.match(main.innerHTML, /id="interface-picker"/);
  assert.match(main.innerHTML, /检测到 2 个发布接口/);
  assert.match(main.innerHTML, /data-action="choose-interface"/);
});

test('publishing through the interface stays disabled until one is chosen', async () => {
  const dom = await bootClient(interfaceFixture());
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });

  const main = dom.elements.get('app-main');
  const button = /data-action="publish" data-mode="api"[^>]*?>/.exec(main.innerHTML);
  assert.ok(button, 'the publish button is rendered');
  assert.match(button[0], /disabled/);
});

test('the publish confirmation names the chosen interface', async () => {
  const dom = await bootClient(interfaceFixture('mcp__wechat__freepublish'));
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });
  await clickAction(dom, { action: 'publish', mode: 'api', id: 'draft-1' });

  assert.ok(dom.confirms.length, 'the publish asked for a confirmation');
  assert.match(dom.confirms[0], /wechat \/ freepublish/);
});

test('choosing an interface sends the name to the server', async () => {
  const dom = await bootClient(interfaceFixture());
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });

  dom.document.getElementById('interface-picker').value = 'mcp__wechat__freepublish';
  await clickAction(dom, { action: 'choose-interface', id: 'draft-1' });

  const posted = dom.requests.find(
    (request) => request.path === '/api/drafts/draft-1/choose-interface' && request.method === 'POST',
  );
  assert.ok(posted, 'the chosen interface is sent to the server');
});

test('a manual publish never claims to have called an interface', async () => {
  const dom = await bootClient(interfaceFixture('mcp__wechat__freepublish'));
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });
  await clickAction(dom, { action: 'publish', mode: 'manual', id: 'draft-1' });

  assert.ok(dom.confirms.length, 'the manual publish asked for a confirmation');
  assert.doesNotMatch(dom.confirms[0], /freepublish/);
});

test('the copy button copies the plain body, not the styled html', async () => {
  const dom = await bootClient(interfaceFixture());
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });
  await clickAction(dom, { action: 'copy-export', id: 'draft-1' });

  assert.equal(dom.copied.length, 1);
  assert.equal(dom.copied[0], 'plain text\n\n![](C:\\assets\\one.jpg)');
  assert.equal(dom.copied[0].includes('<p>'), false);
});

test('the preview still shows the styled html', async () => {
  const dom = await bootClient(interfaceFixture());
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });
  await clickAction(dom, { action: 'preview-export', id: 'draft-1' });

  const frame = dom.elements.get('export-frame');
  assert.match(frame.srcdoc, /<p>styled html<\/p>/);
});

test('every image slot can be re-rendered on its own', async () => {
  const dom = await bootClient(interfaceFixture());
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });

  const main = dom.elements.get('app-main');
  assert.match(main.innerHTML, /data-action="render" data-slot="cover"/);
});

test('re-rendering one slot asks the server for that slot only', async () => {
  const dom = await bootClient(interfaceFixture());
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });
  await clickAction(dom, { action: 'render', slot: 'cover', id: 'draft-1' });

  const posted = dom.requests.find((request) => request.path.endsWith('/render') && request.method === 'POST');
  assert.ok(posted, 'the slot is sent to the server');
});

/* ------------------------------------------------------------------ *
 * Hand-written image prompts
 * ------------------------------------------------------------------ */

test('every image slot shows a prompt that can be edited', async () => {
  const dom = await bootClient(interfaceFixture());
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });

  const main = dom.elements.get('app-main');
  assert.match(main.innerHTML, /<textarea id="prompt-cover"/);
  assert.match(main.innerHTML, /<textarea id="prompt-illustration-1"/);
  assert.match(main.innerHTML, /封面提示词/);
  assert.match(main.innerHTML, /data-action="save-prompt" data-slot="cover"/);
});

test('saving a prompt sends the typed text to the server', async () => {
  const dom = await bootClient(interfaceFixture());
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });

  dom.document.getElementById('prompt-cover').value = '只画一张铁面具的特写，不要出现人名';
  await clickAction(dom, { action: 'save-prompt', slot: 'cover', id: 'draft-1' });

  const posted = dom.requests.find(
    (request) => request.path === '/api/drafts/draft-1/prompt' && request.method === 'POST',
  );
  assert.ok(posted, 'the prompt is sent to the server');
  assert.match(posted.body, /只画一张铁面具的特写/);
  assert.match(posted.body, /"slot":"cover"/);
});

test('resetting a prompt sends an empty prompt', async () => {
  const dom = await bootClient(interfaceFixture());
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });
  await clickAction(dom, { action: 'reset-prompt', slot: 'cover', id: 'draft-1' });

  const posted = dom.requests.find(
    (request) => request.path === '/api/drafts/draft-1/prompt' && request.method === 'POST',
  );
  assert.ok(posted);
  assert.match(posted.body, /"prompt":""/);
});

test('a prompt typed but not saved is saved before the slot is rendered', async () => {
  const dom = await bootClient(interfaceFixture());
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });

  dom.document.getElementById('prompt-cover').value = '改过但没保存的提示词';
  await clickAction(dom, { action: 'render', slot: 'cover', id: 'draft-1' });

  const savedAt = dom.requests.findIndex((request) => request.path === '/api/drafts/draft-1/prompt');
  const renderedAt = dom.requests.findIndex((request) => request.path.endsWith('/render'));
  assert.ok(savedAt >= 0, 'the unsaved prompt is saved');
  assert.ok(renderedAt >= 0, 'the slot is rendered');
  assert.ok(savedAt < renderedAt, 'the prompt is saved before the render starts');
});

test('an untouched prompt is not sent again before a render', async () => {
  const dom = await bootClient(interfaceFixture());
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });
  await clickAction(dom, { action: 'render', slot: 'cover', id: 'draft-1' });

  assert.equal(
    dom.requests.some((request) => request.path === '/api/drafts/draft-1/prompt'),
    false,
  );
});

test('a slot shows why it last failed to render', async () => {
  const snapshot = interfaceFixture();
  snapshot.drafts[0].renderFailures = {
    cover: { reason: '图片生成失败：内容审核未通过', code: 'IMAGE_GENERATION_FAILED', at: '' },
  };
  const dom = await bootClient(snapshot);
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });

  const main = dom.elements.get('app-main');
  assert.match(main.innerHTML, /上一次渲染失败：图片生成失败：内容审核未通过/);
});

/* ------------------------------------------------------------------ *
 * 「让 Agent 重写提示词」
 * ------------------------------------------------------------------ */

/** The polling interval is 1.2 s; a terminal status stops it. */
async function settleSuggest() {
  await new Promise((resolve) => setTimeout(resolve, 1500));
}

test('every image slot can ask the Agent to rewrite its prompt', async () => {
  const dom = await bootClient(interfaceFixture());
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });

  const main = dom.elements.get('app-main');
  assert.match(main.innerHTML, /data-action="suggest-prompt" data-slot="cover"/);
  assert.match(main.innerHTML, /让 Agent 重写提示词/);
});

test('asking for a rewrite starts a turn for that slot', async () => {
  const dom = await bootClient(interfaceFixture());
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });
  await clickAction(dom, { action: 'suggest-prompt', slot: 'cover', id: 'draft-1' });
  await settleSuggest();

  const posted = dom.requests.find(
    (request) => request.path === '/api/drafts/draft-1/prompt-suggest' && request.method === 'POST',
  );
  assert.ok(posted, 'the rewrite is started for the slot');
  assert.match(posted.body, /"slot":"cover"/);
});

test('a finished rewrite is put into the editor and left unsaved', async () => {
  const dom = await bootClient(interfaceFixture());
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });
  await clickAction(dom, { action: 'suggest-prompt', slot: 'cover', id: 'draft-1' });
  await settleSuggest();

  assert.equal(dom.document.getElementById('prompt-cover').value, 'Agent 改写后的提示词');
  assert.equal(
    dom.requests.some((request) => request.path === '/api/drafts/draft-1/prompt'),
    false,
    'a suggestion is never saved on its own',
  );
});

test('a failed rewrite says so on the slot and saves nothing', async () => {
  const dom = await bootClient(interfaceFixture(), undefined, undefined, {
    call: { status: 'failed', failureCode: 'AGENT_NO_RESULT', failureMessage: 'Agent 未产出可用结果', suggestion: '' },
  });
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });
  await clickAction(dom, { action: 'suggest-prompt', slot: 'cover', id: 'draft-1' });
  await settleSuggest();

  const main = dom.elements.get('app-main');
  assert.match(main.innerHTML, /改写失败（AGENT_NO_RESULT）/);
  assert.match(main.innerHTML, /原提示词保持不变/);
  assert.equal(
    dom.requests.some((request) => request.path === '/api/drafts/draft-1/prompt'),
    false,
  );
});

test('a prompt typed into one slot survives saving another slot', async () => {
  const dom = await bootClient(interfaceFixture());
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });

  // What the browser shows for an untouched editor is the rendered prompt.
  dom.document.getElementById('prompt-cover').value = '封面提示词';
  dom.document.getElementById('prompt-illustration-1').value = '我刚改的插图提示词';
  await clickAction(dom, { action: 'save-prompt', slot: 'cover', id: 'draft-1' });

  assert.equal(dom.document.getElementById('prompt-illustration-1').value, '我刚改的插图提示词');
});

test('an untouched editor is left to follow the server after a re-render', async () => {
  const snapshot = interfaceFixture();
  const dom = await bootClient(snapshot);
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });

  // What the browser shows for an untouched editor is the rendered prompt.
  dom.document.getElementById('prompt-cover').value = '封面提示词';
  const before = dom.writes.length;
  // The server now holds another prompt for this slot, and nothing was typed.
  snapshot.drafts[0].plan.cover.prompt = '服务端换过的封面提示词';
  await clickAction(dom, { action: 'save-prompt', slot: 'illustration-1', id: 'draft-1' });

  const writesToCover = dom.writes.slice(before).filter((write) => write.id === 'prompt-cover');
  assert.deepEqual(writesToCover, [], 'an untouched editor must not be written back');
});

test('resetting a slot shows the automatic prompt again even when it was edited', async () => {
  const dom = await bootClient(interfaceFixture());
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });

  dom.document.getElementById('prompt-cover').value = '我手改过的封面提示词';
  await clickAction(dom, { action: 'reset-prompt', slot: 'cover', id: 'draft-1' });

  assert.equal(dom.document.getElementById('prompt-cover').value, '封面提示词');
});

test('clearing a hand-written prompt and rendering puts the automatic one back first', async () => {
  const snapshot = interfaceFixture();
  snapshot.drafts[0].plan.cover.promptSource = 'manual';
  const dom = await bootClient(snapshot);
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });

  // The box is emptied and Render is pressed without Save or Reset.
  dom.document.getElementById('prompt-cover').value = '';
  await clickAction(dom, { action: 'render', slot: 'cover', id: 'draft-1' });

  const savedAt = dom.requests.findIndex(
    (request) => request.path === '/api/drafts/draft-1/prompt' && request.method === 'POST',
  );
  const renderedAt = dom.requests.findIndex((request) => request.path.endsWith('/render'));
  assert.ok(savedAt >= 0, 'the cleared prompt is sent');
  assert.ok(renderedAt > savedAt, 'and it is sent before the render starts');
  assert.match(dom.requests[savedAt].body, /"prompt":""/);
});

test('clearing an automatic prompt sends nothing before a render', async () => {
  const dom = await bootClient(interfaceFixture());
  await clickAction(dom, { action: 'open-draft', id: 'draft-1' });

  dom.document.getElementById('prompt-cover').value = '';
  await clickAction(dom, { action: 'render', slot: 'cover', id: 'draft-1' });

  assert.equal(
    dom.requests.some((request) => request.path === '/api/drafts/draft-1/prompt'),
    false,
    'there is no hand-written prompt to clear',
  );
});
