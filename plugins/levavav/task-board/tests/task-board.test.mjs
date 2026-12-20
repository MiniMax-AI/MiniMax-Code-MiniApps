import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = join(here, '..');
const { start } = await import(pathToFileURL(join(packageRoot, 'miniapp', 'node', 'server.mjs')).href);

const motionSource = readFileSync(join(packageRoot, 'miniapp', 'client', 'motion.js'), 'utf8');
const dictionarySource = readFileSync(join(packageRoot, 'miniapp', 'client', 'i18n.js'), 'utf8');
const clientSource = readFileSync(join(packageRoot, 'miniapp', 'client', 'app.js'), 'utf8');
const pageSource = readFileSync(join(packageRoot, 'miniapp', 'client', 'index.html'), 'utf8');
const stylesSource = readFileSync(join(packageRoot, 'miniapp', 'client', 'styles.css'), 'utf8');

/**
 * Loads the motion helpers the way the browser does.
 * @param {Record<string, unknown>} [globals]
 * @returns {Record<string, (...args: any[]) => any>}
 */
function loadMotion(globals) {
  const sandbox = { module: { exports: {} }, ...(globals || {}) };
  vm.createContext(sandbox);
  vm.runInContext(motionSource, sandbox);
  return sandbox.module.exports;
}

const motion = loadMotion();

/**
 * Loads the dictionary the way the browser does.
 * @returns {{ t: (key: string, params?: Record<string, string | number>) => string, setLocale: (next: string) => void }}
 */
function loadDictionary() {
  const sandbox = {
    window: { localStorage: { getItem: () => null, setItem() {} } },
    document: { documentElement: { lang: 'ru' } },
    navigator: { languages: ['ru-RU'], language: 'ru-RU' },
  };
  vm.createContext(sandbox);
  vm.runInContext(dictionarySource, sandbox);
  return sandbox.window.TaskBoardI18n;
}

/**
 * The keys of one table of the dictionary, read from the source of the file.
 * @param {'ru' | 'en'} locale
 * @returns {Set<string>}
 */
function dictionaryKeys(locale) {
  const keys = new Set();
  let inside = false;
  for (const line of dictionarySource.split('\n')) {
    const table = line.match(/^\s{4}(ru|en): \{\s*$/);
    if (table) {
      inside = table[1] === locale;
      continue;
    }
    if (inside && /^\s{4}\},?\s*$/.test(line)) {
      inside = false;
      continue;
    }
    const key = inside ? line.match(/^\s*'([\w.]+)':/) : null;
    if (key) keys.add(key[1]);
  }
  return keys;
}

/**
 * Every key the board asks for, in the script and in the page.
 * @returns {Set<string>}
 */
function usedKeys() {
  const keys = new Set();
  for (const match of clientSource.matchAll(/\bt\('([\w.]+)'/g)) keys.add(match[1]);
  for (const match of pageSource.matchAll(/data-i18n(?:-aria|-placeholder)?="([\w.]+)"/g)) keys.add(match[1]);
  return keys;
}

const PORT = 39791;
const HOST = '127.0.0.1';
const base = `http://${HOST}:${PORT}`;
const STORAGE_PORT = 39792;
const storageBase = `http://${HOST}:${STORAGE_PORT}`;

let dataDir = '';
let lifecycle = null;

/**
 * @param {string} origin
 * @param {string} path
 * @param {RequestInit} [options]
 */
async function request(origin, path, options) {
  const response = await fetch(`${origin}${path}`, {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body, headers: response.headers };
}

/**
 * @param {string} path
 * @param {RequestInit} [options]
 */
async function http(path, options) {
  return request(base, path, options);
}

/**
 * @param {string} dir
 * @param {number} port
 */
async function startServer(dir, port) {
  const controller = new AbortController();
  return start({
    pluginId: 'task-board',
    pluginRoot: packageRoot,
    dataDir: dir,
    listen: { host: HOST, port },
    signal: controller.signal,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    capabilities: { has: () => true },
  });
}

/**
 * @param {string} method
 * @param {any} params
 */
async function rpc(method, params) {
  const response = await fetch(`${base}/mcp/task-board`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Math.random(), method, params }),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

/**
 * @param {string} name
 * @param {any} args
 */
async function callTool(name, args) {
  const answer = await rpc('tools/call', { name, arguments: args });
  return answer.body?.result;
}

/**
 * A fake Agent, so the run flow can be tested without a Host.
 */
function createFakeAgent() {
  /** @type {{ runs: any[], replies: any[], pending: (() => void) | null, askForPermission: boolean, waitForAbort: boolean, throwOnAbort: boolean }} */
  const state = { runs: [], replies: [], pending: null, askForPermission: false, waitForAbort: false, throwOnAbort: false };
  const client = {
    /**
     * @param {any} input
     * @param {any} options
     */
    async run(input, options) {
      const sessionId = input.sessionId || `session-${state.runs.length + 1}`;
      state.runs.push({ input, sessionId });
      const onEvent = options && options.onEvent;
      const signal = options && options.signal;
      if (onEvent) {
        onEvent({
          type: 'turn.started',
          sessionId,
          turnId: 'turn-1',
          model: { providerId: 'test', modelId: 'test' },
        });
        onEvent({ type: 'tool.started', sessionId, turnId: 'turn-1', name: 'read_file' });
        onEvent({ type: 'text.delta', sessionId, turnId: 'turn-1', text: 'Working on it' });
      }

      if (state.waitForAbort) {
        await new Promise((resolve) => {
          const done = () => resolve(undefined);
          if (!signal) return;
          if (signal.aborted) done();
          else signal.addEventListener('abort', done, { once: true });
        });
        if (state.throwOnAbort) {
          // The real Host throws a cancel error instead of returning a result.
          const error = new Error('Mini App Agent run was cancelled');
          error.code = 'REQUEST_CANCELLED';
          throw error;
        }
        return { sessionId, turnId: 'turn-1', status: 'aborted' };
      }

      if (state.askForPermission && onEvent) {
        const requestId = `request-${state.runs.length}`;
        onEvent({
          type: 'permission.requested',
          sessionId,
          requestId,
          toolName: 'bash',
          reason: 'The Agent wants to run a command.',
        });
        await new Promise((resolve) => {
          state.pending = () => resolve(undefined);
        });
      }

      if (onEvent) {
        onEvent({ type: 'turn.finished', sessionId, turnId: 'turn-1', status: 'finished', text: 'The task is done.' });
      }
      return { sessionId, turnId: 'turn-1', status: 'finished', text: 'The task is done.' };
    },
    /**
     * @param {any} input
     */
    async reply(input) {
      state.replies.push(input);
      if (state.pending) {
        const resolve = state.pending;
        state.pending = null;
        resolve();
      }
    },
  };
  return { state, client };
}

/**
 * Waits until a check returns something true.
 *
 * @param {() => Promise<any>} check
 * @param {number} [timeoutMs]
 * @returns {Promise<any>}
 */
async function waitFor(check, timeoutMs = 4000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return null;
}

const fakeAgent = createFakeAgent();

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'task-board-test-'));
  const controller = new AbortController();
  lifecycle = await start({
    pluginId: 'task-board',
    pluginRoot: packageRoot,
    dataDir,
    listen: { host: HOST, port: PORT },
    signal: controller.signal,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    capabilities: { has: () => true },
    agent: fakeAgent.client,
  });
});

after(async () => {
  await lifecycle?.dispose?.();
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

describe('assets', () => {
  it('serves the board page', async () => {
    const response = await http('/dashboard');
    assert.equal(response.status, 200);
    assert.match(String(response.body), /<title>Tasks<\/title>/);
  });

  it('serves the client script and the dictionary', async () => {
    const script = await http('/assets/app.js');
    const dictionary = await http('/assets/i18n.js');
    const styles = await http('/assets/styles.css');
    assert.equal(script.status, 200);
    assert.equal(dictionary.status, 200);
    assert.equal(styles.status, 200);
    assert.match(String(script.body), /TaskBoardI18n|task-board/);
  });

  it('serves the motion helpers and loads them before the board', async () => {
    const motion = await http('/assets/motion.js');
    const page = await http('/dashboard');
    assert.equal(motion.status, 200);
    assert.match(String(motion.body), /TaskBoardMotion/);
    const html = String(page.body);
    assert.ok(html.indexOf('assets/motion.js') > -1);
    assert.ok(html.indexOf('assets/motion.js') < html.indexOf('assets/app.js'));
  });

  it('has the worklog styles and the button that hands a task to the chat', async () => {
    const page = await http('/dashboard');
    assert.match(String(page.body), /id="task-to-chat"/);
    assert.match(stylesSource, /\.worklog__list/);
    assert.match(stylesSource, /\.task__run/);
  });
});

describe('live effects', () => {
  it('marks the card the Agent works on and the card that waits for an answer', () => {
    assert.match(clientSource, /task--beaming/);
    assert.match(clientSource, /task--awaiting/);
    assert.match(clientSource, /task__beam/);
    assert.match(clientSource, /task__shimmer/);
    assert.match(stylesSource, /\.task__beam/);
    assert.match(stylesSource, /\.task--beaming/);
    assert.match(stylesSource, /\.task--awaiting/);
  });

  it('uses the blue of the MiniMax icon', () => {
    assert.match(stylesSource, /--mcode-neon-1: #017cff/);
    assert.match(stylesSource, /--mcode-neon-2: #02aeff/);
    assert.match(stylesSource, /--mcode-neon-3: #76b9ed/);
  });

  it('moves only when the system allows movement', () => {
    const block = stylesSource.indexOf('@media (prefers-reduced-motion: no-preference)');
    assert.ok(block > -1, 'the new motion has its own block');
    for (const name of ['beam-spin', 'shimmer-sweep', 'gradient-shift', 'donut-breathe', 'dot-pulse']) {
      const use = stylesSource.indexOf(`animation: ${name}`);
      assert.ok(use > -1, `${name} is used`);
      assert.ok(use > block, `${name} only moves inside the block`);
    }
    // The old rule stays, so the board also stays calm when the system asks for it.
    assert.match(stylesSource, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('keeps the light on the cards out of the way of the text', () => {
    assert.match(stylesSource, /\.task__beam \{[^}]*pointer-events: none/);
    assert.match(stylesSource, /\.task__shimmer \{[^}]*pointer-events: none/);
    assert.match(clientSource, /beam\.setAttribute\('aria-hidden', 'true'\)/);
  });

  it('lets the shine pass behind the words of the card', () => {
    // The card keeps its own layers, so the light of the glass stays behind the text.
    assert.match(stylesSource, /\.task \{[^}]*isolation: isolate/);
    assert.match(stylesSource, /\.task__shimmer \{[^}]*z-index: -1/);
  });

  it('shows the beam even where the browser does not know the angle', () => {
    assert.match(stylesSource, /from var\(--beam-angle, 0deg\)/);
    assert.match(stylesSource, /@property --beam-angle/);
  });

  it('lets the pointer light the counters up', () => {
    assert.match(clientSource, /initSpotlight/);
    assert.match(clientSource, /--spot-x/);
    assert.match(stylesSource, /radial-gradient\(\s*240px circle at var\(--spot-x/);
  });

  it('gives the main button a soft blue glow', () => {
    assert.match(stylesSource, /\.btn--primary:hover:not\(:disabled\) \{[^}]*--mcode-neon-soft/);
  });
});

describe('dictionary', () => {
  const ru = dictionaryKeys('ru');
  const en = dictionaryKeys('en');

  it('has the same keys in both languages', () => {
    const onlyRu = [...ru].filter((key) => !en.has(key));
    const onlyEn = [...en].filter((key) => !ru.has(key));
    assert.deepEqual(onlyRu, [], `only in Russian: ${onlyRu.join(', ')}`);
    assert.deepEqual(onlyEn, [], `only in English: ${onlyEn.join(', ')}`);
  });

  it('answers every key the board asks for', () => {
    const missing = [...usedKeys()].filter((key) => !ru.has(key) || !en.has(key));
    assert.deepEqual(missing, [], `missing in the dictionary: ${missing.join(', ')}`);
  });

  it('has the strings of the Agent run', () => {
    const keys = [
      'btn.run',
      'btn.stop',
      'btn.toChat',
      'chat.prompt',
      'chat.prompt.note',
      'chat.prompt.due',
      'chat.prompt.tail',
      'worklog.title',
      'worklog.ask',
      'worklog.live',
    ];
    for (const key of keys) assert.ok(ru.has(key) && en.has(key), `${key} is missing`);
  });

  it('answers a key it does not know with the key itself', () => {
    const dictionary = loadDictionary();
    assert.equal(dictionary.t('nope.missing'), 'nope.missing');
    assert.equal(dictionary.t('worklog.title'), 'Журнал агента');
    dictionary.setLocale('en');
    assert.equal(dictionary.t('worklog.title'), 'Agent worklog');
    assert.equal(
      dictionary.t('chat.prompt', { title: 'Call the bank' }),
      'Take the task "Call the bank" from the board and complete it.',
    );
  });
});

describe('motion helpers', () => {
  it('counts a number up without leaving the range', () => {
    assert.equal(motion.counterAt(0, 10, 0), 0);
    assert.equal(motion.counterAt(0, 10, 1), 10);
    assert.equal(motion.counterAt(4, 4, 0.3), 4);

    let previous = 0;
    for (let step = 0; step <= 20; step += 1) {
      const value = motion.counterAt(0, 10, step / 20);
      assert.ok(value >= 0 && value <= 10, `${value} is outside of the range`);
      assert.ok(value >= previous, 'the counter must not go back');
      previous = value;
    }
  });

  it('counts a number down without going past the target', () => {
    assert.equal(motion.counterAt(10, 0, 0), 10);
    assert.equal(motion.counterAt(10, 0, 1), 0);
    for (let step = 0; step <= 20; step += 1) {
      const value = motion.counterAt(10, 0, step / 20);
      assert.ok(value >= 0 && value <= 10);
    }
  });

  it('starts and ends a spring on the target', () => {
    assert.equal(Math.round(motion.easeSpring(0) * 1000) / 1000, 0);
    assert.equal(Math.round(motion.easeSpring(1) * 1000) / 1000, 1);
    let highest = 0;
    for (let step = 0; step <= 20; step += 1) {
      highest = Math.max(highest, motion.easeSpring(step / 20));
    }
    assert.ok(highest > 1, 'the spring has to overshoot a little');
  });

  it('measures how far a card has to travel', () => {
    const delta = motion.flipDelta({ left: 100, top: 50 }, { left: 40, top: 90 });
    assert.equal(delta.dx, 60);
    assert.equal(delta.dy, -40);
    const empty = motion.flipDelta(null, { left: 10, top: 10 });
    assert.equal(empty.dx, 0);
    assert.equal(empty.dy, 0);
  });

  it('does not animate a card that barely moved', () => {
    assert.equal(motion.shouldFlip(0.2, 0.3), false);
    assert.equal(motion.shouldFlip(12, 0), true);
    assert.equal(motion.shouldFlip(0, -8), true);
  });

  it('lets new cards arrive one after another, but not forever', () => {
    assert.equal(motion.cascadeDelay(0, 24, 6), 0);
    assert.equal(motion.cascadeDelay(3, 24, 6), 72);
    assert.equal(motion.cascadeDelay(30, 24, 6), 144);
    assert.equal(motion.cascadeDelay(3, 0, 6), 0);
  });

  it('respects the reduced motion setting of the system', () => {
    const quiet = loadMotion({ window: { matchMedia: () => ({ matches: true }) } });
    assert.equal(quiet.prefersReducedMotion(), true);
    const normal = loadMotion({ window: { matchMedia: () => ({ matches: false }) } });
    assert.equal(normal.prefersReducedMotion(), false);
    assert.equal(motion.prefersReducedMotion(), false);
  });

  it('checks whether the browser knows the View Transitions API', () => {
    assert.equal(motion.supportsViewTransitions(), false);
    const modern = loadMotion({ document: { startViewTransition: () => ({}) } });
    assert.equal(modern.supportsViewTransitions(), true);
  });
});

describe('tasks API', () => {
  it('seeds the board on the first request', async () => {
    const response = await http('/api/tasks');
    assert.equal(response.status, 200);
    assert.ok(Array.isArray(response.body.tasks));
    assert.ok(response.body.tasks.length > 0);
  });

  it('creates a task with tags and subtasks', async () => {
    const response = await http('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Test task',
        note: 'from the test',
        priority: 'high',
        status: 'in_progress',
        due: '2026-12-31',
        tags: ['work', 'urgent'],
        subtasks: [{ title: 'step one', done: true }, { title: 'step two' }],
        pinned: true,
      }),
    });
    assert.equal(response.status, 201);
    const task = response.body.task;
    assert.equal(task.title, 'Test task');
    assert.equal(task.priority, 'high');
    assert.deepEqual(task.tags, ['work', 'urgent']);
    assert.equal(task.subtasks.length, 2);
    assert.equal(task.subtasks[0].done, true);
    assert.equal(task.pinned, true);
    assert.equal(typeof task.order, 'number');
  });

  it('rejects an empty title', async () => {
    const response = await http('/api/tasks', { method: 'POST', body: JSON.stringify({ title: '   ' }) });
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'invalid_title');
  });

  it('rejects a malformed due date', async () => {
    const response = await http('/api/tasks', { method: 'POST', body: JSON.stringify({ title: 'x', due: '31.12.2026' }) });
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'invalid_due');
  });

  it('rejects more tags than allowed', async () => {
    const response = await http('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({ title: 'x', tags: Array.from({ length: 9 }, (_, index) => `tag${index}`) }),
    });
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'invalid_tags');
  });

  it('updates a task', async () => {
    const created = await http('/api/tasks', { method: 'POST', body: JSON.stringify({ title: 'to update' }) });
    const id = created.body.task.id;
    const updated = await http(`/api/tasks/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: 'updated', status: 'done', tags: ['x'] }),
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.task.title, 'updated');
    assert.equal(updated.body.task.status, 'done');
    assert.deepEqual(updated.body.task.tags, ['x']);
  });

  it('reports a missing task as 404', async () => {
    const response = await http('/api/tasks/does-not-exist', { method: 'PATCH', body: JSON.stringify({ title: 'x' }) });
    assert.equal(response.status, 404);
  });

  it('toggles a single subtask', async () => {
    const created = await http('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({ title: 'with subtasks', subtasks: [{ title: 'only step' }] }),
    });
    const task = created.body.task;
    const updated = await http(`/api/tasks/${task.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ subtask_id: task.subtasks[0].id, subtask_done: true }),
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.task.subtasks[0].done, true);
  });

  it('reorders the board', async () => {
    const list = await http('/api/tasks');
    const ids = list.body.tasks.map((task) => task.id).reverse();
    const response = await http('/api/tasks/reorder', { method: 'POST', body: JSON.stringify({ ids }) });
    assert.equal(response.status, 200);
    const byOrder = [...response.body.tasks].sort((a, b) => a.order - b.order);
    assert.deepEqual(byOrder.map((task) => task.id), ids);
    assert.deepEqual(byOrder.map((task) => task.order), byOrder.map((_, index) => index));
  });

  it('applies a bulk change', async () => {
    const list = await http('/api/tasks');
    const ids = list.body.tasks.slice(0, 2).map((task) => task.id);
    const response = await http('/api/tasks/bulk', {
      method: 'POST',
      body: JSON.stringify({ ids, patch: { priority: 'low' } }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.tasks.length, 2);
    for (const task of response.body.tasks) assert.equal(task.priority, 'low');
  });

  it('undoes the last change', async () => {
    const before = await http('/api/tasks');
    const target = before.body.tasks[0];
    await http(`/api/tasks/${target.id}`, { method: 'PATCH', body: JSON.stringify({ title: 'will be undone' }) });
    const undone = await http('/api/undo', { method: 'POST' });
    assert.equal(undone.status, 200);
    const restored = undone.body.tasks.find((task) => task.id === target.id);
    assert.equal(restored.title, target.title);
  });

  it('reports that there is nothing left to undo', async () => {
    let response = { status: 200, body: null };
    for (let attempt = 0; attempt < 40 && response.status === 200; attempt += 1) {
      response = await http('/api/undo', { method: 'POST' });
    }
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'nothing_to_undo');
  });

  it('deletes several tasks at once', async () => {
    const list = await http('/api/tasks');
    const ids = list.body.tasks.slice(0, 2).map((task) => task.id);
    const response = await http('/api/tasks/bulk-delete', { method: 'POST', body: JSON.stringify({ ids }) });
    assert.equal(response.status, 200);
    assert.equal(response.body.tasks.length, 2);
    const after = await http('/api/tasks');
    for (const id of ids) assert.equal(after.body.tasks.find((task) => task.id === id), undefined);
  });

  it('deletes a task', async () => {
    const created = await http('/api/tasks', { method: 'POST', body: JSON.stringify({ title: 'to delete' }) });
    const id = created.body.task.id;
    const removed = await http(`/api/tasks/${id}`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    const again = await http(`/api/tasks/${id}`, { method: 'DELETE' });
    assert.equal(again.status, 404);
  });

  it('answers an unknown route with 404', async () => {
    const response = await http('/api/nope');
    assert.equal(response.status, 404);
  });

  it('archives a task and brings it back', async () => {
    const created = await http('/api/tasks', { method: 'POST', body: JSON.stringify({ title: 'to archive' }) });
    const id = created.body.task.id;
    const archived = await http(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ archived: true }) });
    assert.equal(archived.status, 200);
    assert.equal(archived.body.task.archived, true);
    const restored = await http(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ archived: false }) });
    assert.equal(restored.status, 200);
    assert.equal(restored.body.task.archived, false);
  });

  it('creates the next occurrence of a repeating task', async () => {
    const start = new Date();
    start.setDate(start.getDate() + 7);
    const due = start.toISOString().slice(0, 10);
    const created = await http('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({ title: 'daily update', repeat: 'daily', due }),
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.task.repeat, 'daily');

    const id = created.body.task.id;
    const done = await http(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'done' }) });
    assert.equal(done.status, 200);
    assert.ok(done.body.spawned, 'the next occurrence was created');
    assert.equal(done.body.spawned.status, 'todo');
    assert.equal(done.body.spawned.repeat, 'daily');
    assert.equal(done.body.task.archived, true, 'the finished copy moves to the archive');

    const expected = new Date(start.getTime());
    expected.setDate(expected.getDate() + 1);
    assert.equal(done.body.spawned.due, expected.toISOString().slice(0, 10));

    const list = await http('/api/tasks');
    assert.ok(list.body.tasks.some((task) => task.id === done.body.spawned.id));
  });

  it('does not repeat a task that is already finished', async () => {
    const created = await http('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({ title: 'weekly report', repeat: 'weekly', status: 'done' }),
    });
    const id = created.body.task.id;
    const again = await http(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'done' }) });
    assert.equal(again.status, 200);
    assert.equal(again.body.spawned, null);
  });

  it('rejects an unknown repeat rule', async () => {
    const response = await http('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({ title: 'x', repeat: 'hourly' }),
    });
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'invalid_repeat');
  });
});

  it('keeps the mark "start now" next to the deadline', async () => {
    const created = await http('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({ title: 'Start now', due: '2026-12-31', startsNow: true }),
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.task.startsNow, true);
    assert.equal(created.body.task.due, '2026-12-31');
    const id = created.body.task.id;
    const patched = await http(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ startsNow: false }) });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.task.startsNow, false);
    assert.equal(patched.body.task.due, '2026-12-31');
  });

describe('folders', () => {
  it('creates a folder, puts a task into it and removes it again', async () => {
    const created = await http('/api/folders', { method: 'POST', body: JSON.stringify({ name: 'игра' }) });
    assert.equal(created.status, 201);
    assert.ok(created.body.folders.includes('игра'));
    const list = await http('/api/folders');
    assert.equal(list.status, 200);
    assert.ok(list.body.folders.some((item) => item.name === 'игра' && item.count === 0));

    const task = await http('/api/tasks', { method: 'POST', body: JSON.stringify({ title: 'Игра: механика', folder: 'игра' }) });
    assert.equal(task.status, 201);
    assert.equal(task.body.task.folder, 'игра');
    const withTask = await http('/api/folders');
    assert.ok(withTask.body.folders.some((item) => item.name === 'игра' && item.count === 1));

    const renamed = await http(`/api/folders/${encodeURIComponent('игра')}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: 'вебсайт' }),
    });
    assert.equal(renamed.status, 200);
    const afterRename = await http('/api/tasks');
    assert.equal(afterRename.body.tasks.find((item) => item.id === task.body.task.id).folder, 'вебсайт');

    const removed = await http(`/api/folders/${encodeURIComponent('вебсайт')}`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    const afterRemove = await http('/api/tasks');
    assert.equal(afterRemove.body.tasks.find((item) => item.id === task.body.task.id).folder, '');
  });

  it('rejects an empty folder name and a duplicate', async () => {
    const empty = await http('/api/folders', { method: 'POST', body: JSON.stringify({ name: '  ' }) });
    assert.equal(empty.status, 400);
    await http('/api/folders', { method: 'POST', body: JSON.stringify({ name: 'сайт' }) });
    const again = await http('/api/folders', { method: 'POST', body: JSON.stringify({ name: 'сайт' }) });
    assert.equal(again.status, 400);
  });

  it('finds a folder no matter how the case is written', async () => {
    const created = await http('/api/folders', { method: 'POST', body: JSON.stringify({ name: 'Кокос' }) });
    assert.equal(created.status, 201);
    assert.ok(created.body.folders.includes('кокос'));

    const task = await http('/api/tasks', { method: 'POST', body: JSON.stringify({ title: 'Механика', folder: 'КОКОС' }) });
    assert.equal(task.body.task.folder, 'кокос');

    const list = await http('/api/folders');
    const game = list.body.folders.filter((item) => item.name === 'кокос');
    assert.equal(game.length, 1);
    assert.equal(game[0].count, 1);

    const filtered = await callTool('list_tasks', { folder: 'Кокос' });
    assert.ok(filtered.structuredContent.tasks.some((item) => item.id === task.body.task.id));
  });

  it('gives the Agent the folders of the board', async () => {
    const created = await callTool('create_folder', { name: 'игра' });
    assert.equal(created.isError, false);
    const folders = await callTool('list_folders', {});
    assert.ok(folders.structuredContent.folders.some((item) => item.name === 'игра'));
    const task = await callTool('create_task', { title: 'Механика', folder: 'игра' });
    const id = task.structuredContent.task.id;
    const listed = await callTool('list_tasks', { folder: 'игра' });
    assert.ok(listed.structuredContent.tasks.some((item) => item.id === id));
    const other = await callTool('list_tasks', { folder: 'сайт' });
    assert.equal(other.structuredContent.tasks.some((item) => item.id === id), false);
  });
});

describe('storage', () => {  /** @type {string} */
  let dir = '';
  /** @type {any} */
  let server = null;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'task-board-storage-'));
  });

  afterEach(async () => {
    await server?.dispose?.();
    server = null;
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('restores the saved tasks instead of the demo rows when the file is damaged', async () => {
    server = await startServer(dir, STORAGE_PORT);
    await request(storageBase, '/api/tasks');
    await request(storageBase, '/api/tasks', {
      method: 'POST',
      body: JSON.stringify({ title: 'important one' }),
    });
    await request(storageBase, '/api/tasks', {
      method: 'POST',
      body: JSON.stringify({ title: 'newest one' }),
    });
    await server.dispose();
    server = null;

    await writeFile(join(dir, 'tasks.json'), '{ this is not json', 'utf8');

    server = await startServer(dir, STORAGE_PORT);
    const response = await request(storageBase, '/api/tasks');
    assert.equal(response.status, 200);
    assert.equal(response.body.notice.kind, 'backup');
    const titles = response.body.tasks.map((task) => task.title);
    assert.ok(titles.includes('important one'), 'the saved task survives the damage');
    assert.ok(!titles.includes('newest one'), 'only the most recent change is lost');
    const damaged = await readFile(join(dir, 'tasks.json.corrupt'), 'utf8');
    assert.equal(damaged, '{ this is not json', 'the damaged file is kept as it is');
  });

  it('keeps the demo rows and their edits across a restart', async () => {
    server = await startServer(dir, STORAGE_PORT);
    const first = await request(storageBase, '/api/tasks');
    const demo = first.body.tasks[0];
    assert.ok(demo.id.startsWith('seed-'), 'the demo rows are written on the first launch');
    await request(storageBase, `/api/tasks/${demo.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: 'Renamed demo row' }),
    });
    await server.dispose();
    server = null;

    server = await startServer(dir, STORAGE_PORT);
    const second = await request(storageBase, '/api/tasks');
    const same = second.body.tasks.find((task) => task.id === demo.id);
    assert.ok(same, 'the demo row is still there after the restart');
    assert.equal(same.title, 'Renamed demo row');
    assert.equal(second.body.tasks.length, first.body.tasks.length);
  });

  it('does not write the demo rows over a damaged file when there is no backup', async () => {
    await writeFile(join(dir, 'tasks.json'), 'not json at all', 'utf8');
    server = await startServer(dir, STORAGE_PORT);
    const response = await request(storageBase, '/api/tasks');
    assert.equal(response.status, 200);
    assert.equal(response.body.tasks.length, 0);
    assert.equal(response.body.notice.kind, 'empty');
    const onDisk = await readFile(join(dir, 'tasks.json'), 'utf8');
    assert.equal(onDisk, 'not json at all', 'the damaged file is not overwritten');
  });

  it('keeps the undo history across a restart', async () => {
    server = await startServer(dir, STORAGE_PORT);
    const first = await request(storageBase, '/api/tasks');
    const before = first.body.tasks.length;
    await request(storageBase, '/api/tasks', {
      method: 'POST',
      body: JSON.stringify({ title: 'undo me after the restart' }),
    });
    const changed = await request(storageBase, '/api/tasks');
    assert.equal(changed.body.tasks.length, before + 1, 'the task was created');

    // The history is written to disk a moment after the change.
    await new Promise((resolve) => setTimeout(resolve, 900));
    const saved = await readFile(join(dir, 'undo.json'), 'utf8');
    assert.ok(
      !saved.includes('undo me after the restart'),
      'the saved history holds the state from before the change',
    );

    await server.dispose();
    server = null;

    server = await startServer(dir, STORAGE_PORT);
    const undone = await request(storageBase, '/api/undo', { method: 'POST' });
    assert.equal(undone.status, 200);
    assert.equal(undone.body.tasks.length, before, 'the change from before the restart is undone');
  });

  it('ignores a damaged undo file', async () => {
    await writeFile(join(dir, 'undo.json'), '{ not json', 'utf8');
    server = await startServer(dir, STORAGE_PORT);
    const response = await request(storageBase, '/api/tasks');
    assert.equal(response.status, 200);
    assert.ok(response.body.tasks.length > 0, 'the board still loads');
    const undone = await request(storageBase, '/api/undo', { method: 'POST' });
    assert.equal(undone.status, 400);
    assert.equal(undone.body.error, 'nothing_to_undo');
  });

  it('pushes a change to an open board', async () => {
    server = await startServer(dir, STORAGE_PORT);
    const controller = new AbortController();
    const response = await fetch(`${storageBase}/api/events`, {
      headers: { accept: 'text/event-stream' },
      signal: controller.signal,
    });
    assert.equal(response.status, 200);
    assert.ok(
      String(response.headers.get('content-type')).includes('text/event-stream'),
      'the endpoint answers with an event stream',
    );

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    /**
     * @param {string} needle
     * @param {number} timeoutMs
     * @returns {Promise<boolean>}
     */
    const readUntil = async (needle, timeoutMs) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (buffer.includes(needle)) return true;
        const chunk = await Promise.race([
          reader.read(),
          new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 200)),
        ]);
        if (chunk.timeout) continue;
        if (chunk.done) return false;
        buffer += decoder.decode(chunk.value, { stream: true });
      }
      return false;
    };

    try {
      assert.ok(await readUntil(': connected', 3000), 'the stream opens');

      await request(storageBase, '/api/tasks', {
        method: 'POST',
        body: JSON.stringify({ title: 'live update for the open board' }),
      });

      assert.ok(await readUntil('event: tasks', 3000), 'the change is pushed to the open board');
      assert.ok(
        buffer.includes('live update for the open board'),
        'the pushed payload carries the new task',
      );
    } finally {
      controller.abort();
    }
  });
});

describe('MCP endpoint', () => {
  it('initializes', async () => {
    const response = await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.result.serverInfo.name, 'task-board');
    assert.ok(response.body.result.capabilities.tools);
  });

  it('lists the tools', async () => {
    const response = await rpc('tools/list', {});
    const names = response.body.result.tools.map((tool) => tool.name);
    assert.deepEqual(names.sort(), [
      'add_subtask',
      'archive_task',
      'board_stats',
      'complete_subtask',
      'create_folder',
      'create_task',
      'delete_task',
      'list_folders',
      'list_tags',
      'list_tasks',
      'log_work',
      'update_task',
    ]);
  });

  it('lists tasks as text and as structured content', async () => {
    const result = await callTool('list_tasks', {});
    assert.equal(result.isError, false);
    assert.match(result.content[0].text, /Tasks matching the filter/);
    assert.ok(Array.isArray(result.structuredContent.tasks));
  });

  it('filters tasks by status', async () => {
    const result = await callTool('list_tasks', { status: 'done' });
    assert.equal(result.isError, false);
    for (const task of result.structuredContent.tasks) assert.equal(task.status, 'done');
  });

  it('creates a task', async () => {
    const result = await callTool('create_task', { title: 'From the agent', priority: 'high', tags: ['agent'] });
    assert.equal(result.isError, false);
    assert.match(result.content[0].text, /Task created/);
    assert.equal(result.structuredContent.task.priority, 'high');
    assert.deepEqual(result.structuredContent.task.tags, ['agent']);
  });

  it('rejects an empty title', async () => {
    const result = await callTool('create_task', { title: '  ' });
    assert.equal(result.isError, true);
  });

  it('updates a task', async () => {
    const created = await callTool('create_task', { title: 'Update me' });
    const id = created.structuredContent.task.id;
    const result = await callTool('update_task', { id, status: 'done' });
    assert.equal(result.isError, false);
    assert.equal(result.structuredContent.task.status, 'done');
  });

  it('reports a missing id', async () => {
    const result = await callTool('update_task', {});
    assert.equal(result.isError, true);
  });

  it('deletes a task', async () => {
    const created = await callTool('create_task', { title: 'Delete me' });
    const id = created.structuredContent.task.id;
    const result = await callTool('delete_task', { id });
    assert.equal(result.isError, false);
    const missing = await callTool('delete_task', { id });
    assert.equal(missing.isError, true);
  });

  it('reports an unknown tool', async () => {
    const result = await callTool('nope', {});
    assert.equal(result.isError, true);
  });

  it('adds a checklist item', async () => {
    const created = await callTool('create_task', { title: 'With steps' });
    const id = created.structuredContent.task.id;
    const result = await callTool('add_subtask', { id, title: 'write the code' });
    assert.equal(result.isError, false);
    assert.equal(result.structuredContent.task.subtasks.length, 1);
    assert.equal(result.structuredContent.task.subtasks[0].done, false);
  });

  it('ticks off a checklist item named by its text', async () => {
    const created = await callTool('create_task', { title: 'Steps by name' });
    const id = created.structuredContent.task.id;
    await callTool('add_subtask', { id, title: 'write the code' });
    const result = await callTool('complete_subtask', { id, step: 'write the code' });
    assert.equal(result.isError, false);
    assert.equal(result.structuredContent.task.subtasks[0].done, true);
  });

  it('reports a missing checklist item', async () => {
    const created = await callTool('create_task', { title: 'No steps here' });
    const result = await callTool('complete_subtask', { id: created.structuredContent.task.id, step: 'nothing' });
    assert.equal(result.isError, true);
  });

  it('lists the tags of the board', async () => {
    const result = await callTool('list_tags', {});
    assert.equal(result.isError, false);
    assert.ok(Array.isArray(result.structuredContent.tags));
  });

  it('archives a task', async () => {
    const created = await callTool('create_task', { title: 'Archive me' });
    const id = created.structuredContent.task.id;
    const result = await callTool('archive_task', { id });
    assert.equal(result.isError, false);
    assert.equal(result.structuredContent.task.archived, true);
  });

  it('summarises the board', async () => {
    const result = await callTool('board_stats', {});
    assert.equal(result.isError, false);
    assert.ok(result.structuredContent.total > 0);
    assert.ok(result.structuredContent.by_status);
  });

  it('answers an unknown method with -32601', async () => {
    const response = await rpc('nope', {});
    assert.equal(response.body.error.code, -32601);
  });

  it('accepts a notification with 202', async () => {
    const response = await fetch(`${base}/mcp/task-board`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    assert.equal(response.status, 202);
  });

  it('rejects a GET with 405', async () => {
    const response = await fetch(`${base}/mcp/task-board`, { method: 'GET' });
    assert.equal(response.status, 405);
  });

  it('marks a task as "start now" through the MCP tool', async () => {
    const created = await callTool('create_task', { title: 'Now', due: '2026-12-31', starts_now: true });
    assert.equal(created.structuredContent.task.startsNow, true);
    assert.equal(created.structuredContent.task.due, '2026-12-31');
    const id = created.structuredContent.task.id;
    const updated = await callTool('update_task', { id, starts_now: false });
    assert.equal(updated.structuredContent.task.startsNow, false);
  });
});

describe('worklog and the Agent', () => {
  /**
   * @param {string} title
   * @returns {Promise<string>}
   */
  async function makeTask(title) {
    const created = await http('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({ title, note: 'the note', priority: 'high', due: '2026-12-31' }),
    });
    assert.equal(created.status, 201);
    return created.body.task.id;
  }

  /**
   * @param {string} id
   * @returns {Promise<any>}
   */
  async function readTask(id) {
    const list = await http('/api/tasks');
    return list.body.tasks.find((item) => item.id === id);
  }

  it('writes the change of the Agent into the worklog by itself', async () => {
    const id = await makeTask('Journal by default');
    await callTool('update_task', { id, status: 'in_progress' });
    const task = await readTask(id);
    const line = task.worklog.find((entry) => entry.kind === 'tool' && entry.text === 'update_task');
    assert.ok(line, 'the change of the Agent is written into the worklog');
    await callTool('archive_task', { id, archived: true });
    const archived = await readTask(id);
    assert.ok(
      archived.worklog.some((entry) => entry.kind === 'tool' && entry.text === 'archive_task'),
      'the archive is written into the worklog too',
    );
  });

  it('gives a board that connects the current state', async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const response = await fetch(`${base}/api/events`, { signal: controller.signal });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    try {
      while (!text.includes('event: tasks')) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
    } catch {
      /* the abort ends the read */
    }
    clearTimeout(timer);
    controller.abort();
    assert.match(text, /event: tasks/);
    assert.match(text, /"sync":true/);
  });

  it('writes a line to the worklog of a task', async () => {
    const id = await makeTask('With a worklog');
    const written = await http(`/api/tasks/${id}/log`, {
      method: 'POST',
      body: JSON.stringify({ kind: 'note', text: 'The Agent read the file' }),
    });
    assert.equal(written.status, 200);
    assert.equal(written.body.entry.text, 'The Agent read the file');
    assert.equal(written.body.entry.kind, 'note');
    const task = await readTask(id);
    assert.equal(task.worklog.length, 1);
    assert.equal(task.worklog[0].text, 'The Agent read the file');
  });

  it('rejects an empty worklog line and an unknown task', async () => {
    const id = await makeTask('Nothing to say');
    const empty = await http(`/api/tasks/${id}/log`, { method: 'POST', body: JSON.stringify({ text: '  ' }) });
    assert.equal(empty.status, 400);
    const missing = await http('/api/tasks/not-a-task/log', {
      method: 'POST',
      body: JSON.stringify({ text: 'hello' }),
    });
    assert.equal(missing.status, 404);
  });

  it('writes to the worklog through the MCP tool', async () => {
    const id = await makeTask('Written by the Agent');
    const result = await callTool('log_work', { id, text: 'Step one is done' });
    assert.equal(result.isError, false);
    assert.match(result.content[0].text, /Written to the worklog/);
    const task = await readTask(id);
    assert.equal(task.worklog.length, 1);
    assert.equal(task.worklog[0].kind, 'note');
    assert.equal(task.worklog[0].text, 'Step one is done');
  });

  it('reports a missing task to the MCP tool', async () => {
    const result = await callTool('log_work', { id: 'not-a-task', text: 'hello' });
    assert.equal(result.isError, true);
    const empty = await callTool('log_work', { id: 'x', text: '' });
    assert.equal(empty.isError, true);
  });

  it('runs the Agent on a task and writes the work into the worklog', async () => {
    const id = await makeTask('Let the Agent work');
    fakeAgent.state.askForPermission = false;
    fakeAgent.state.waitForAbort = false;
    const response = await http(`/api/tasks/${id}/run`, { method: 'POST' });
    assert.equal(response.status, 202);

    const finished = await waitFor(async () => {
      const task = await readTask(id);
      return task.worklog.some((entry) => entry.kind === 'run' && entry.text === 'finish') ? task : null;
    });
    assert.ok(finished, 'the run should have finished');

    const kinds = finished.worklog.map((entry) => entry.kind);
    assert.ok(kinds.includes('run'), 'the start and the finish are in the log');
    assert.ok(kinds.includes('tool'), 'the tool call is in the log');
    assert.ok(kinds.includes('text'), 'the answer of the Agent is in the log');
    const answer = finished.worklog.find((entry) => entry.kind === 'text');
    assert.equal(answer.text, 'The task is done.');

    // The Agent got the task details and the id of the task.
    const run = fakeAgent.state.runs[fakeAgent.state.runs.length - 1];
    assert.match(run.input.text, /Let the Agent work/);
    assert.match(run.input.text, /the note/);
    assert.ok(run.input.text.includes(id));
  });

  it('remembers the session of a task, so the next run continues it', async () => {
    const id = await makeTask('One conversation');
    await http(`/api/tasks/${id}/run`, { method: 'POST' });
    await waitFor(async () => {
      const task = await readTask(id);
      return task.worklog.some((entry) => entry.kind === 'run' && entry.text === 'finish');
    });
    await http(`/api/tasks/${id}/run`, { method: 'POST' });
    await waitFor(async () => fakeAgent.state.runs.length >= 2);
    const last = fakeAgent.state.runs[fakeAgent.state.runs.length - 1];
    assert.ok(last.input.sessionId, 'the second run continues the same session');
  });

  it('stops a running Agent', async () => {
    const id = await makeTask('Stop me');
    fakeAgent.state.waitForAbort = true;
    const response = await http(`/api/tasks/${id}/run`, { method: 'POST' });
    assert.equal(response.status, 202);
    await waitFor(async () => fakeAgent.state.runs.length > 0);
    const stopped = await http(`/api/tasks/${id}/stop`, { method: 'POST' });
    assert.equal(stopped.status, 200);
    assert.equal(stopped.body.ok, true);
    const task = await waitFor(async () => {
      const current = await readTask(id);
      return current.worklog.some((entry) => entry.kind === 'run' && entry.text === 'stop') ? current : null;
    });
    assert.ok(task, 'the stop is written to the worklog');
    fakeAgent.state.waitForAbort = false;
  });

  it('writes a plain stop line when the Host cancels the run', async () => {
    const id = await makeTask('Cancel me');
    fakeAgent.state.waitForAbort = true;
    fakeAgent.state.throwOnAbort = true;
    const response = await http(`/api/tasks/${id}/run`, { method: 'POST' });
    assert.equal(response.status, 202);
    await waitFor(async () => fakeAgent.state.runs.length > 0);
    await http(`/api/tasks/${id}/stop`, { method: 'POST' });
    const task = await waitFor(async () => {
      const current = await readTask(id);
      return current.worklog.some((entry) => entry.kind === 'run' && entry.text === 'stop') ? current : null;
    });
    assert.ok(task, 'the stop is written to the worklog');
    assert.equal(
      task.worklog.some((entry) => entry.kind === 'error'),
      false,
      'a cancelled run is not a failure of the task',
    );
    fakeAgent.state.waitForAbort = false;
    fakeAgent.state.throwOnAbort = false;
  });

  it('answers a permission request of the Agent', async () => {
    const id = await makeTask('Ask me');
    fakeAgent.state.askForPermission = true;
    const response = await http(`/api/tasks/${id}/run`, { method: 'POST' });
    assert.equal(response.status, 202);

    const asked = await waitFor(async () => {
      const task = await readTask(id);
      return task.worklog.find((entry) => entry.kind === 'ask') || null;
    });
    assert.ok(asked, 'the Agent asks for a permission');
    assert.equal(asked.text, 'bash');
    assert.ok(asked.requestId, 'the request id travels with the line');

    const answer = await http(`/api/tasks/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify({ requestId: asked.requestId, decision: 'allow' }),
    });
    assert.equal(answer.status, 200);
    assert.equal(fakeAgent.state.replies.length, 1);
    assert.equal(fakeAgent.state.replies[0].decision, 'allowOnce');
    assert.equal(fakeAgent.state.replies[0].requestId, asked.requestId);
    fakeAgent.state.askForPermission = false;
  });

  it('tells the board which task waits for an answer', async () => {
    const id = await makeTask('Waiting for an answer');
    fakeAgent.state.askForPermission = true;
    const controller = new AbortController();
    const stream = await fetch(`${base}/api/events`, {
      headers: { accept: 'text/event-stream' },
      signal: controller.signal,
    });
    const reader = stream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    /**
     * @param {string} needle
     * @param {number} timeoutMs
     * @returns {Promise<boolean>}
     */
    const readUntil = async (needle, timeoutMs) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (buffer.includes(needle)) return true;
        const chunk = await Promise.race([
          reader.read(),
          new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 200)),
        ]);
        if (chunk.timeout) continue;
        if (chunk.done) return false;
        buffer += decoder.decode(chunk.value, { stream: true });
      }
      return false;
    };

    /**
     * @param {string} needle
     * @returns {string}
     */
    const lineWith = (needle) => buffer.split('\n').find((line) => line.includes(needle)) || '';

    try {
      const run = await http(`/api/tasks/${id}/run`, { method: 'POST' });
      assert.equal(run.status, 202);

      assert.ok(await readUntil('"kind":"ask"', 4000), 'the board hears that the Agent asks');
      assert.ok(lineWith('"kind":"ask"').includes(id), 'the event names the task that waits');

      // A board that opens now sees the waiting task in the list.
      const second = new AbortController();
      const later = await fetch(`${base}/api/events`, {
        headers: { accept: 'text/event-stream' },
        signal: second.signal,
      });
      const laterReader = later.body.getReader();
      const laterDecoder = new TextDecoder();
      let laterBuffer = '';
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && !laterBuffer.includes('event: agent')) {
        const chunk = await Promise.race([
          laterReader.read(),
          new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 200)),
        ]);
        if (chunk.timeout) continue;
        if (chunk.done) break;
        laterBuffer += laterDecoder.decode(chunk.value, { stream: true });
      }
      second.abort();
      const start = laterBuffer.split('\n').find((line) => line.includes('"awaiting"')) || '';
      assert.ok(start, 'the stream tells what waits for an answer');
      assert.ok(start.includes(id), 'the waiting task is named');

      const task = await readTask(id);
      const request = (task.worklog || []).find((entry) => entry.kind === 'ask');
      assert.ok(request, 'the request is in the worklog');
      const answer = await http(`/api/tasks/${id}/approve`, {
        method: 'POST',
        body: JSON.stringify({ requestId: request.requestId, decision: 'allow' }),
      });
      assert.equal(answer.status, 200);
      assert.ok(await readUntil('"kind":"ask-done"', 4000), 'the board hears that the answer is given');
      assert.ok(lineWith('"kind":"ask-done"').includes(id), 'the event names the task again');
    } finally {
      controller.abort();
      fakeAgent.state.askForPermission = false;
    }
  });

  it('reports an unknown permission request', async () => {
    const response = await http('/api/tasks/any/approve', {
      method: 'POST',
      body: JSON.stringify({ requestId: 'nope', decision: 'allow' }),
    });
    assert.equal(response.status, 404);
    const broken = await http('/api/tasks/any/approve', { method: 'POST', body: JSON.stringify({}) });
    assert.equal(broken.status, 400);
  });

  it('does not start a second run while the Agent is working', async () => {
    const id = await makeTask('Only once');
    fakeAgent.state.waitForAbort = true;
    await http(`/api/tasks/${id}/run`, { method: 'POST' });
    await waitFor(async () => fakeAgent.state.runs.length > 0);
    const second = await http(`/api/tasks/${id}/run`, { method: 'POST' });
    assert.equal(second.status, 409);
    await http(`/api/tasks/${id}/stop`, { method: 'POST' });
    await waitFor(async () => {
      const task = await readTask(id);
      return task.worklog.some((entry) => entry.text === 'stop');
    });
    fakeAgent.state.waitForAbort = false;
  });

  it('keeps the worklog short', async () => {
    const id = await makeTask('A long diary');
    for (let index = 0; index < 45; index += 1) {
      await http(`/api/tasks/${id}/log`, { method: 'POST', body: JSON.stringify({ text: `line ${index}` }) });
    }
    const task = await readTask(id);
    assert.ok(task.worklog.length <= 40, `the worklog holds ${task.worklog.length} lines`);
    assert.equal(task.worklog[task.worklog.length - 1].text, 'line 44');
  });
});
