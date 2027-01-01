// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { FFMPEG_SKIP, makeClip, mcpSession, mcpTool, startApp } from './helpers.mjs';

const app = await startApp();
const require = createRequire(import.meta.url);
const { projects } = require('../miniapp/node/vendor/fablecut/server.js');
const { callTool } = require('../miniapp/node/vendor/fablecut/mcp-server.js');
const Clips = require('../miniapp/node/vendor/fablecut/clips.js');
const switchToCopy = () => projects.duplicate(projects.activeId(), { open: true });
const { sessionId } = await mcpSession(app.base);
test.after(() => app.dispose());

/** @param {string} name @param {Record<string, unknown>} [args] */
async function call(name, args = {}, error = false) {
  const { reply, text } = await mcpTool(app.base, sessionId, `fablecut_${name}`, args);
  assert.equal(reply.status, 200);
  assert.equal(!!reply.json.result.isError, error, text);
  return text;
}
const read = () => JSON.parse(readFileSync(path.join(app.dataDir, 'project.json'), 'utf8'));
async function seed() {
  const project = { name: 'Demo', fps: 15, width: 320, height: 240,
    media: [{ id: 'm', name: 'test.mp4', src: '/media/test.mp4', kind: 'video', duration: 8, width: 320, height: 240 }],
    clips: [{ id: 'c', mediaId: 'm', kind: 'video', track: 'V1', start: 0, in: 0, duration: 8, props: {} }] };
  await call('set_project', { project, baseRevision: read().revision || 0 });
}

test('workflow steps remain data and validate the supported tools', async () => {
  const workflow = { name: 'Daily', steps: [{ text: 'Review words', call: { tool: 'fablecut_transcribe' } }] };
  await call('workflows', { action: 'save', workflow });
  assert.match(await call('workflows'), /Daily/);
  assert.match(await call('workflows', { action: 'show', id: 'daily' }), /Review words/);
  for (const tool of ['music', 'files']) {
    workflow.steps[0].call.tool = `fablecut_${tool}`;
    await call('workflows', { action: 'save', workflow }, true);
    assert.match(await call(tool, {}, true), /Unknown tool/);
  }
  await call('workflows', { action: 'delete', id: 'daily' });
  assert.doesNotMatch(await call('workflows'), /Daily/);
});

test('import timed words, read the cached transcript, caption, then cut a phrase', async () => {
  writeFileSync(path.join(app.dataDir, 'media', 'test.mp4'), 'placeholder');
  await seed();
  const args = { mediaIds: ['m'], import: { words: [['hello', 1, 1.4], ['world', 1.5, 2]] } };
  assert.match(await call('transcribe', { ...args, where: 'headless' }, true), /open editor tab/);
  assert.match(await call('transcribe', args), /Imported 2 words/);
  assert.match(await call('transcribe', args, true), /exists/);
  assert.match(await call('transcribe', { find: 'hello' }), /1 match/);
  assert.match(await call('captions', { style: 'highlight' }), /Added/);
  assert.ok(read().clips.some(c => c.props?.wordTimes?.length));
  await call('captions', { remove: true });
  assert.match(await call('transcribe', { find: 'hello', cut: true }), /Cut 1 span/);
  assert.ok(read().clips.at(-1).duration < 8);
});

test('a name-only workflow save retains the legacy Chinese workflow id', async () => {
  const workflow = { name: '视频1', steps: ['旧步骤'] };
  const file = path.join(app.dataDir, 'library', 'workflows', '1.json');
  writeFileSync(file, JSON.stringify({ ...workflow, id: '1' }));
  await call('workflows', { action: 'save', workflow: { ...workflow, steps: ['新步骤'] } });
  assert.match(await call('workflows', { action: 'show', id: '1' }), /新步骤/);
  assert.equal((await call('workflows')).match(/视频1/g)?.length, 1);
});

/** @param {ReadableStreamDefaultReader<string>} reader */
async function readTicket(reader) {
  let data = '';
  while (!data.match(/event: export\ndata: (.*)\n\n/)) {
    const { value, done } = await reader.read();
    assert.ok(!done);
    data += value;
  }
  return JSON.parse(data.split('event: export\ndata: ')[1].split('\n')[0]);
}

/** @param {string} tool @param {Record<string, unknown>} args */
async function recognition(tool, args, switchProject = false) {
  await seed();
  const src = '/media/test.mp4';
  writeFileSync(path.join(app.dataDir, 'media', 'test.mp4'), `placeholder ${tool}`);
  const events = await fetch(`${app.base}/api/events`, { signal: AbortSignal.timeout(5000) });
  assert.ok(events.body);
  const reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
  const pending = call(tool, { again: true, language: 'en', timeout: 3, ...args }, switchProject);
  try {
    const ticket = await readTicket(reader);
    assert.equal(ticket.kind, 'transcribe');
    assert.deepEqual(ticket.transcribe.srcs, [src]);
    assert.equal(ticket.transcribe.language, 'en');
    // Claim first: a switch while the ticket is pending may cancel it before
    // the editor can start recognition. This test exercises a running job.
    const claim = await fetch(`${app.base}/api/export/job/claim?id=${ticket.id}`, { method: 'POST' });
    assert.equal(claim.status, 200, await claim.text());
    if (switchProject) switchToCopy();
    const before = read();
    const routes = [
      [`/api/transcript?src=${encodeURIComponent(src)}`, { words: [['received', 0, 1]] }],
      [`/api/export/job/report?id=${ticket.id}`, { status: 'done', result: { done: [src] } }],
    ];
    for (const [route, body] of routes) {
      const response = await fetch(app.base + route, { method: 'POST', body: JSON.stringify(body) });
      assert.equal(response.status, 200, await response.text());
    }
    if (switchProject) {
      assert.match(await pending, /PROJECT_CHANGED/);
      assert.deepEqual(read(), before);
    } else assert.match(await pending, /received/);
    assert.equal(ticket.transcribe.model, 'local');
  } finally {
    await reader.cancel();
    await pending.catch(() => {});
  }
}

test('recognition goes to the open editor and reads its saved result', async () => {
  await seed();
  writeFileSync(path.join(app.dataDir, 'media', 'test.mp4'), 'placeholder');
  assert.match(await call('transcribe', { again: true }, true), /editor tab/);
  await recognition('transcribe', {});
});

test('a duplicate opened during recognition receives neither word cuts nor captions', async () => {
  await recognition('transcribe', { find: 'received', cut: true }, true);
  await recognition('captions', {}, true);
});

test('switching projects during a batch export cancels the running job and skips the next clip', { skip: FFMPEG_SKIP }, async () => {
  await seed();
  const events = await fetch(`${app.base}/api/events`, { signal: AbortSignal.timeout(5000) });
  assert.ok(events.body);
  const reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
  const clips = [{ from: 0, to: 4 }, { from: 4, to: 8 }];
  const pending = call('clips', { clips, reframe: false, captions: false, export: 'web' }, true);
  const ticket = await readTicket(reader);
  const url = `${app.base}/api/export/job`;
  try {
    assert.equal(ticket.kind, 'export');
    const claim = await fetch(`${url}/claim?id=${ticket.id}`, { method: 'POST' });
    assert.equal(claim.status, 200);
    switchToCopy();
    const before = read();
    assert.match(await pending, /PROJECT_CHANGED/);
    assert.deepEqual(read(), before);
    assert.equal((await (await fetch(`${url}?id=${ticket.id}`)).json()).status, 'cancelled');
  } finally {
    await reader.cancel();
    await fetch(`${url}/cancel?id=${ticket.id}`, { method: 'POST' });
    await pending.catch(() => {});
  }
});

test('project switch during import removes only the unchanged copy and preserves the error code', async () => {
  for (const changed of [false, true]) {
    const name = `import-${changed}.png`;
    const source = path.join(app.dataDir, name), copy = path.join(app.dataDir, 'media', name);
    writeFileSync(source, 'source');
    const pending = callTool('fablecut_import_media', { path: source, expectedProject: projects.activeId() });
    assert.ok(existsSync(copy));
    if (changed) writeFileSync(copy, 'edited after copying');
    switchToCopy();
    const before = read();
    await assert.rejects(pending, { code: 'PROJECT_CHANGED' });
    assert.deepEqual(read(), before);
    assert.equal(existsSync(copy), changed);
    if (changed) assert.equal(readFileSync(copy, 'utf8'), 'edited after copying');
    assert.equal(readFileSync(source, 'utf8'), 'source');
  }
});

for (const change of ['project', 'sequence', 'metadata']) {
  test(`clips checks its target before retrying reframe after a ${change} change`, async t => {
    await seed();
    const run = Clips.run;
    let attempts = 0, before, exports = 0;
    t.mock.method(Clips, 'run', (args, env) => run(args, {
      ...env,
      reframe: async () => {
        if (++attempts > 1) return;
        if (change === 'project') switchToCopy();
        if (change === 'sequence') await callTool('fablecut_patch_project', { ops: [{ op: 'openSequence', id: 'main' }] });
        if (change === 'metadata') await callTool('fablecut_patch_project', { ops: [{ op: 'setProject', set: { name: 'Updated' } }] });
        before = read();
        throw new Error('project changed while framing');
      },
      exportClip: async () => { exports++; return 'Export x_1 done exports/result.mp4'; },
    }));
    const clips = [{ from: 0, to: 4, title: 'First' }, { from: 4, to: 8, title: 'Next' }];
    const text = await call('clips', { clips, captions: false, export: 'web' }, change !== 'metadata');
    if (change === 'metadata') {
      assert.match(text, /Made 2 clips/);
      assert.equal(attempts, 3);
      assert.equal(exports, 2);
      assert.equal(read().sequence, 'seq_clip1');
    } else {
      assert.match(text, /PROJECT_CHANGED/);
      assert.equal(attempts, 1);
      assert.equal(exports, 0);
      assert.deepEqual(read(), before);
    }
  });
}

test('subtitle import restricts paths, honors locks and exports unique files', async () => {
  await seed();
  const text = '1\n00:00:01,000 --> 00:00:02,000\nHello\n';
  const file = path.join(app.dataDir, 'test.srt');
  writeFileSync(file, text);
  for (const invalid of ['test.srt', '/media/%2e%2e/test.srt', path.join(app.dataDir, 'project.json')]) {
    await call('captions', { import: invalid }, true);
  }
  await call('captions', { import: file });
  await call('captions', { import: text });
  for (const format of ['srt', 'vtt']) {
    await call('captions', { export: format });
    await call('captions', { export: format });
    assert.match(readFileSync(path.join(app.dataDir, 'exports', `Demo 2.${format}`), 'utf8'), /Hello/);
  }
  const project = read();
  project.clips.find(c => c.kind === 'text').locked = true;
  await call('set_project', { project, baseRevision: project.revision });
  assert.match(await call('captions', { remove: true }, true), /locked/);
  assert.match(await call('captions', { import: text }, true), /locked/);
});

test('beats, subject tracking, clips and highlights run against synthetic media', { skip: FFMPEG_SKIP }, async () => {
  await makeClip(path.join(app.dataDir, 'media', 'test.mp4'), 8);
  await seed();
  const revision = read().revision;
  assert.ok(await call('beats', { clipId: 'c' }));
  assert.equal(read().revision, revision);
  assert.match(await call('reframe', { aspect: '9:16' }), /Reframed 1 shot/);
  assert.ok(read().width < read().height);
  await call('clips', { clips: [{ from: 0, to: 4, name: 'Selected' }], reframe: false, captions: false });
  assert.ok(read().sequences.some(s => s.name === 'Selected'));
  await call('highlights', { mediaIds: ['m'], duration: 5, shot: 1, name: 'Best' });
  assert.ok(read().sequences.some(s => s.name === 'Best'));
});
