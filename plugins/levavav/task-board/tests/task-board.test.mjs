import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = join(here, '..');
const { start } = await import(pathToFileURL(join(packageRoot, 'miniapp', 'node', 'server.mjs')).href);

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

describe('storage', () => {
  /** @type {string} */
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
      'create_task',
      'delete_task',
      'list_tags',
      'list_tasks',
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
});
