// @ts-check
// What a Bot says when the Bot it handed work to is busy.
//
// The reply the plugin produced was a restatement of the tool description: 「这个 Bot 正在忙别的
// 任务，已排队，轮到后自动发送」. That sentence is in no string file of this plugin — the model
// wrote it because the brief said "busy Bots queue the work" and nothing else.
//
// The tools to answer the question were there the whole time, but what the brief asks for has to
// match what the tools can actually do. get_tasks takes exactly one of task_id or batch_id and
// reports the work in the caller's own hands. There is no call that lists what the other Bot is
// busy with — list_helpers covers background helpers, not delegated work. So a brief that says
// "look up what he is busy with" asks for a call that does not exist, and the model answers with
// the one thing it can see: the piece of work it just handed over, still queued.
//
// These tests hold the wording to the contract: what the brief tells the Bot to do has to be
// doable with the tools as they are, and the state it points at has to be the state that exists.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Store } from '../miniapp/node/store.mjs';
import { MemoryStore } from '../miniapp/node/memory.mjs';
import { Engine } from '../miniapp/node/engine.mjs';
import { Team } from '../miniapp/node/team.mjs';
import { createMcpHandler } from '../miniapp/node/mcp.mjs';
import { setLocale } from '../miniapp/node/i18n.mjs';
import strings from '../miniapp/node/strings.mjs';

const TOOL_NAMES = [
  'list_team', 'message_bot', 'dispatch_tasks', 'get_tasks', 'cancel_tasks', 'post_group',
  'start_helper', 'list_helpers', 'stop_helper',
];

// The wording has to say what to do, and it has to stay inside what the tools can do.
for (const lang of ['zh', 'en']) {
  test(`the brief says what to do when the other Bot is busy (${lang})`, () => {
    const tasks = strings[lang]['brief.tool.tasks'];
    const message = strings[lang]['brief.tool.message'];
    for (const text of [tasks, message]) {
      assert.match(text, /cancel_tasks/u, 'the Bot is told how to stop the work');
      assert.match(text, /bot_id/u, 'the receipt is named as the source of who took the work');
    }
    // The receipt is where the answer comes from, not a query about the other Bot.
    assert.match(tasks, lang === 'zh' ? /回执/u : /receipt/u);
  });

  test(`the brief names the Bot by the receipt, not by a fixed name (${lang})`, () => {
    const texts = ['brief.tool.tasks', 'brief.tool.message', 'mcp.t.message_bot']
      .map((key) => strings[lang][key]);
    for (const text of texts) {
      // The name to say out loud is the receipt's own `from`. A fixed name in the wording is
      // wrong twice over: it names a Bot that may not be the one, and it is a name the receipt
      // never carried.
      assert.match(text, /from/u, 'the wording points at the receipt\'s own name field');
      assert.doesNotMatch(text, /\bWorker\b/u, 'the wording does not name a Bot by a fixed name');
      assert.doesNotMatch(text, /\bPiek\b/u, 'the wording does not name a Bot by a fixed name');
    }
  });

  test(`the brief does not ask for a call that does not exist (${lang})`, () => {
    const tasks = strings[lang]['brief.tool.tasks'];
    const message = strings[lang]['brief.tool.message'];
    // "what he is busy with" and "how long he has been busy" need a listing that is not there:
    // get_tasks reports one known id, and nothing lists the other Bot's work.
    const forbidden = lang === 'zh'
      ? [/他在忙什么/u, /忙了多久/u]
      : [/what it is busy with/u, /for how long/u];
    for (const text of [tasks, message]) {
      for (const pattern of forbidden) {
        // The brief may name the limit — it may not promise the lookup.
        assert.doesNotMatch(text, pattern, `the brief must not promise a lookup that does not exist: ${pattern}`);
      }
    }
  });

  test(`the ids stay for the tools, and the state is told to the user (${lang})`, () => {
    const tasks = strings[lang]['brief.tool.tasks'];
    assert.match(tasks, lang === 'zh' ? /不要向用户暴露任务编号/u : /Do not expose task IDs/u);
    assert.match(tasks, lang === 'zh' ? /编号是给工具用的/u : /The ids are for the tools/u);
  });

  test(`a question about a schedule is answered from list_schedules (${lang})`, () => {
    const schedule = strings[lang]['brief.tool.schedule'];
    assert.match(schedule, /list_schedules/u);
    assert.match(schedule, /delete_schedule/u);
    assert.match(schedule, lang === 'zh' ? /宿主别处的定时任务不在这里/u : /a schedule the Host runs elsewhere is neither here/u);
  });

  test(`both languages name the same tools (${lang})`, () => {
    for (const key of ['brief.tool.tasks', 'brief.tool.message', 'mcp.t.message_bot', 'brief.tool.schedule']) {
      const text = strings[lang][key];
      assert.equal(typeof text, 'string', `${key} missing in ${lang}`);
      assert.ok(text.length > 0, `${key} empty in ${lang}`);
      assert.ok(!text.includes('undefined'), `${key} has an empty placeholder in ${lang}`);
    }
  });
}

// The tools the brief points at have to exist and be reachable.
test('the tools the brief points at are on the surface', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bot-brief-tools-'));
  const store = new Store(dir);
  const memory = new MemoryStore(dir);
  await store.init();
  await memory.init();
  setLocale('en');
  const engine = new Engine({ store, memory, logger: { warn() {} }, broadcast: () => {}, retryDelaysMs: [] });
  const team = new Team({ store, memory, engine, broadcast() {} });
  const handle = createMcpHandler({ team, engine });
  const listed = await new Promise((resolve) => {
    let body = '';
    handle({ method: 'POST' }, { writeHead() { return this; }, end(chunk) { body = chunk; } },
      { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    setTimeout(() => resolve(JSON.parse(body)), 100);
  });
  const names = (listed.result?.tools ?? []).map((tool) => tool.name);
  for (const name of TOOL_NAMES) {
    assert.ok(names.includes(name), `the tool ${name} is not on the surface`);
  }
  await engine.dispose?.();
  await memory.dispose?.();
  await rm(dir, { recursive: true, force: true });
});

// The state the brief points at has to be the state that exists: the receipt names the Bot that
// took the work, and the status of that piece of work — not the state of the other Bot's work.
test('the receipt names the Bot that took the work and the state of that work', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bot-brief-receipt-'));
  const store = new Store(dir);
  const memory = new MemoryStore(dir);
  await store.init();
  await memory.init();
  setLocale('en');
  const engine = new Engine({ store, memory, logger: { warn() {} }, broadcast: () => {}, retryDelaysMs: [] });
  const team = new Team({ store, memory, engine, broadcast() {} });
  const handle = createMcpHandler({ team, engine });
  const rpc = async (name, args) => {
    let response;
    await handle({ method: 'POST' }, { writeHead() { return this; }, end(body) { response = JSON.parse(body); } },
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    const text = response.result?.content?.find((c) => c.type === 'text')?.text;
    return JSON.parse(text);
  };

  const chief = store.state.bots[0];
  const worker = { id: 'bot_worker', name: 'Piek', role: 'Coder', instructions: 'w', main: false };
  store.state.bots.push(worker);
  await store.save();

  // The worker is occupied, so the hand-off queues behind it.
  let release;
  const held = new Promise((done) => { release = done; });
  engine.agent = {
    async run(input, options) {
      options.onEvent?.({ type: 'turn.started', sessionId: 's', turnId: 't' });
      if (String(input.text).includes('OCCUPY')) { await held; return { status: 'finished', text: 'done' }; }
      return { status: 'finished', text: 'ok', sessionId: 's', turnId: 't' };
    },
  };
  engine.runBotTurn({ bot: worker, chatId: `bot:${worker.id}`, text: 'OCCUPY', kind: 'private' });
  await new Promise((done) => setTimeout(done, 120));

  const receipt = await rpc('message_bot', { to: 'Piek', message: 'do this thing', request_id: 'req_1' });
  const task = receipt.tasks?.[0];
  assert.ok(task, 'the receipt carries the work');
  // What the brief says the model can read off the receipt:
  assert.equal(task.bot_id, worker.id, 'the receipt names the Bot that took the work');
  // The name to say out loud is the receipt's own `from`, not the id and not a fixed name.
  assert.equal(receipt.from, worker.name, 'the receipt carries the display name of that Bot');
  assert.equal(task.status, 'queued', 'the receipt carries the state of this piece of work');
  // And what it must not claim: the state of the other Bot's work is not in there.
  assert.equal(task.started_at, undefined, 'the receipt carries no start time of the other work');

  // get_tasks reports the work in the caller's hands, by the id from the receipt.
  const queried = await rpc('get_tasks', { task_id: task.task_id });
  assert.equal(queried.tasks?.[0]?.status, 'queued');
  assert.equal(queried.tasks?.[0]?.bot_id, worker.id);

  // list_helpers does not list delegated work — so the brief may not promise that lookup.
  const helpers = await rpc('list_helpers', {});
  assert.deepEqual(helpers, [], 'delegated work is not in list_helpers');

  release();
  await new Promise((done) => setTimeout(done, 150));
  await engine.dispose?.();
  await memory.dispose?.();
  // The turn the release ended is still writing its state, so the directory is not empty yet.
  await store.writeChain;
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});
