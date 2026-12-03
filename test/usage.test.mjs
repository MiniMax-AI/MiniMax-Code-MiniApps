import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { checkAccessUsage } from '../scripts/lib/rules/usage.mjs';
import { createReport } from '../scripts/lib/report.mjs';
import { codes, copyExample, makeTmpRoot } from './helpers.mjs';

const NONE = { agent: [], session: [], tool: false, device: [], host: [], connector: [] };
const CLIENT_ROOTS = ['miniapp/client'];
const NODE_ROOTS = ['miniapp/node'];

async function run(files, { access = NONE, minimum } = {}) {
  const root = await makeTmpRoot();
  const { dir } = await copyExample(root);
  for (const [relativePath, source] of Object.entries(files)) {
    const file = path.join(dir, ...relativePath.split('/'));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, source);
  }
  const report = createReport();
  await checkAccessUsage(report, { packageDir: dir, clientRoots: CLIENT_ROOTS, nodeRoots: NODE_ROOTS, access, minimum });
  return report.diagnostics;
}

test('usage: the example declares nothing and calls nothing', async () => {
  assert.deepEqual(await run({}), []);
});

test('usage: Agent calls without permissions.agent ["run"] are errors on the page and in Node', async () => {
  for (const source of [
    'await window.miniapp?.agent?.run({ text });\n',
    'await window.miniapp.agent.list();\n',
    'await window.mcode?.miniapp?.agent?.run({ text });\n',
  ]) {
    const page = await run({ 'miniapp/client/app.js': source }, { minimum: '3.1.20' });
    assert.deepEqual(codes(page, 'error'), ['ACCESS_UNDECLARED'], source);
    assert.match(page[0].message, /permissions\.agent \["run"\]/u);
  }
  const node = await run({ 'miniapp/node/agent.mjs': 'export const go = (context) => context.agent.create({});\n' }, { minimum: '3.1.20' });
  assert.deepEqual(codes(node, 'error'), ['ACCESS_UNDECLARED']);
  assert.deepEqual(
    await run(
      { 'miniapp/node/agent.mjs': 'export const go = async (context) => { await context.agent.list(); return context.agent.run({ text: "x" }); };\n' },
      { access: { ...NONE, agent: ['run'] }, minimum: '3.1.20' },
    ),
    [],
  );
});

test('usage: listing sessions, observing every session, and reading the page chat need permissions.session ["read"]', async () => {
  const runOnly = { ...NONE, agent: ['run'] };
  for (const source of [
    'const { sessions } = await miniapp.session.list();\n',
    'const { sessions } = await context.session.list();\n',
    'miniapp.session.observe({ all: true }, { onEvent });\n',
    'context.session?.observe({all:!0},{onEvent:e});\n',
    'const chat = await window.miniapp.session.get();\n',
    'const { sessions } = await agent.sessions();\n',
    'agent.observe({ all: true }, { onEvent });\n',
    'const chat = await window.mcode.miniapp.agent.session();\n',
  ]) {
    const diagnostics = await run({ 'miniapp/client/app.js': source }, { access: runOnly, minimum: '3.1.20' });
    assert.deepEqual(codes(diagnostics, 'error'), ['ACCESS_UNDECLARED'], source);
    assert.match(diagnostics[0].message, /permissions\.session \["read"\]/u);
    assert.deepEqual(
      await run({ 'miniapp/client/app.js': source }, { access: { ...NONE, agent: ['run'], session: ['read'] }, minimum: '3.1.20' }).then((d) =>
        codes(d, 'error'),
      ),
      [],
      source,
    );
  }
  for (const source of [
    'miniapp.session.observe({ sessionId }, { onEvent });\n',
    'await miniapp.session.get(ownSessionId);\n',
    'await context.session.get(ownSessionId);\n',
    'agent.observe({ sessionId }, { onEvent });\n',
    'await agent.session(ownSessionId);\n',
  ]) {
    assert.deepEqual(await run({ 'miniapp/client/app.js': source }, { access: runOnly, minimum: '3.1.20' }).then((d) => codes(d, 'error')), [], source);
  }
  // Unrelated local `session.get(key)` (e.g. a Map) must never be flagged.
  assert.deepEqual(await run({ 'miniapp/node/cache.mjs': 'const session = new Map();\nexport const read = (id) => session.get(id);\n' }), []);
});

test('usage: agent.cancel needs no agent:run grant so read-only session observers can cancel cleanly', async () => {
  const source = [
    'window.miniapp.session.observe({ all: true, requestId: "obs" }, { onEvent });',
    'window.miniapp.agent.cancel("obs");',
  ].join('\n');
  assert.deepEqual(
    await run({ 'miniapp/client/app.js': `${source}\n` }, { access: { ...NONE, session: ['read'] }, minimum: '3.1.20' }),
    [],
  );
});

test('usage: running turns needs permissions.agent ["run"] even when permissions.session ["read"] is declared', async () => {
  const diagnostics = await run(
    { 'miniapp/node/agent.mjs': 'export const go = (context) => context.agent.run({ text: "x" });\n' },
    { access: { ...NONE, session: ['read'] }, minimum: '3.1.20' },
  );
  assert.deepEqual(codes(diagnostics, 'error'), ['ACCESS_UNDECLARED']);
  assert.match(diagnostics[0].message, /permissions\.agent \["run"\]/u);
});

test('usage: one Agent/session diagnostic per file names every missing grant', async () => {
  const pageChat = await run({ 'miniapp/client/app.js': 'await window.miniapp.session.get();\n' }, { minimum: '3.1.20' });
  assert.equal(pageChat.length, 1);
  assert.match(pageChat[0].message, /permissions\.session \["read"\]/u);
  const both = await run({ 'miniapp/client/app.js': 'await miniapp.agent.run({ text });\nawait miniapp.session.list();\n' }, { minimum: '3.1.20' });
  assert.equal(both.length, 1);
  assert.match(both[0].message, /permissions\.agent \["run"\] and permissions\.session \["read"\]/u);
});

test('usage: reading or observing its own sessions needs either agent ["run"] or session ["read"]', async () => {
  for (const source of ['context.session.observe({ sessionId }, { onEvent });\n', 'context.agent.observe({ sessionId }, { onEvent });\n']) {
    const none = await run({ 'miniapp/node/watch.mjs': source }, { minimum: '3.1.20' });
    assert.deepEqual(codes(none, 'error'), ['ACCESS_UNDECLARED'], source);
    assert.match(none[0].message, /permissions\.agent \["run"\] or permissions\.session \["read"\]/u);
    assert.deepEqual(await run({ 'miniapp/node/watch.mjs': source }, { access: { ...NONE, agent: ['run'] }, minimum: '3.1.20' }).then((d) => codes(d, 'error')), []);
    assert.deepEqual(await run({ 'miniapp/node/watch.mjs': source }, { access: { ...NONE, session: ['read'] }, minimum: '3.1.20' }).then((d) => codes(d, 'error')), []);
  }
});

test('usage: tool and connector calls without their grants are errors', async () => {
  for (const source of ['await context.tool.call(name, {});\n', 'const { tools } = await context.tool?.list();\n', 'await window.miniapp.tool.request([name]);\n']) {
    const diagnostics = await run({ 'miniapp/node/tools.mjs': source }, { minimum: '3.1.20' });
    assert.deepEqual(codes(diagnostics, 'error'), ['ACCESS_UNDECLARED'], source);
    assert.match(diagnostics[0].message, /permissions\.tool/u);
    assert.deepEqual(await run({ 'miniapp/node/tools.mjs': source }, { access: { ...NONE, tool: true }, minimum: '3.1.20' }), [], source);
  }
  for (const source of ['await context.connector.list();\n', 'await context.connector?.call(ref, {});\n', 'await context.hostConnector.list();\n']) {
    const diagnostics = await run({ 'miniapp/node/connector.mjs': source });
    assert.deepEqual(codes(diagnostics, 'error'), ['ACCESS_UNDECLARED'], source);
    assert.match(diagnostics[0].message, /permissions\.connector/u);
    assert.deepEqual(
      await run({ 'miniapp/node/connector.mjs': source }, { access: { ...NONE, connector: ['notion'] } }).then((d) => codes(d, 'error')),
      [],
      source,
    );
  }
});

test('usage: speech.transcribe without the microphone is an error on every version', async () => {
  const diagnostics = await run({ 'miniapp/client/index.html': '<script>speech.transcribe({ audio, format });</script>\n' });
  assert.deepEqual(codes(diagnostics, 'error'), ['ACCESS_UNDECLARED']);
  assert.match(diagnostics[0].message, /permissions\.device/u);
  assert.deepEqual(await run({ 'miniapp/client/index.html': '<script>speech.transcribe({ audio, format });</script>\n' }, { access: { ...NONE, device: ['microphone'] } }), []);
});

test('usage: getUserMedia without its device is an error only when every client that installs the package denies it', async () => {
  const files = { 'miniapp/client/app.js': 'const stream = await navigator.mediaDevices.getUserMedia({ audio: true });\n' };
  const anyVersion = await run(files);
  assert.deepEqual(codes(anyVersion), ['ACCESS_UNDECLARED']);
  assert.equal(anyVersion[0].level, 'warning');
  assert.match(anyVersion[0].message, /"microphone"/u);
  assert.match(anyVersion[0].message, /before 3\.1\.6/u);
  assert.equal((await run(files, { minimum: '3.1.5' }))[0].level, 'warning');
  for (const minimum of ['3.1.6', '3.2.0']) {
    assert.deepEqual(codes(await run(files, { minimum }), 'error'), ['ACCESS_UNDECLARED'], minimum);
  }
  assert.deepEqual(await run(files, { access: { ...NONE, device: ['microphone'] }, minimum: '3.1.6' }), []);
});

test('usage: getUserMedia needs the devices it asks for', async () => {
  const cases = [
    ['getUserMedia({ video: true })', ['microphone'], /"camera"/u],
    ['getUserMedia({audio:!0,video:{width:640}})', ['microphone'], /"camera"/u],
    ['getUserMedia({audio:!0,video:{width:640}})', ['camera'], /"microphone"/u],
    ['getUserMedia(constraints)', [], /"microphone" or "camera"/u],
    ['getUserMedia({ "audio": true })', [], /"microphone"/u],
    ["getUserMedia({ 'video': true })", ['microphone'], /"camera"/u],
    ["getUserMedia({ video: { facingMode: '}' }, audio: true })", ['camera'], /"microphone"/u],
    ['getUserMedia({ ...base })', [], /"microphone" or "camera"/u],
  ];
  for (const [call, device, missing] of cases) {
    const diagnostics = await run({ 'miniapp/client/app.js': `${call};\n` }, { access: { ...NONE, device } });
    assert.deepEqual(codes(diagnostics), ['ACCESS_UNDECLARED'], call);
    assert.match(diagnostics[0].message, missing, call);
  }
  for (const [call, device] of [
    ['getUserMedia({ video: true })', ['camera']],
    ['getUserMedia({ audio: true, video: false })', ['microphone']],
    ['getUserMedia({audio:!1,video:!0})', ['camera']],
    ['getUserMedia(constraints)', ['camera']],
    ['getUserMedia(constraints)', ['microphone']],
  ]) {
    assert.deepEqual(await run({ 'miniapp/client/app.js': `${call};\n` }, { access: { ...NONE, device } }), [], call);
  }
});

test('usage: system notifications need permissions.device "notifications"', async () => {
  for (const source of ["new Notification('Done', { body });\n", 'await Notification.requestPermission();\n']) {
    const anyVersion = await run({ 'miniapp/client/app.js': source });
    assert.deepEqual(codes(anyVersion), ['ACCESS_UNDECLARED'], source);
    assert.equal(anyVersion[0].level, 'warning');
    assert.match(anyVersion[0].message, /"notifications"/u);
    assert.deepEqual(codes(await run({ 'miniapp/client/app.js': source }, { minimum: '3.1.9' }), 'error'), ['ACCESS_UNDECLARED'], source);
    assert.deepEqual(await run({ 'miniapp/client/app.js': source }, { access: { ...NONE, device: ['notifications'] } }), [], source);
  }
  assert.deepEqual(await run({ 'miniapp/client/app.js': 'const n = new NotificationCenter(); notify.showNotification(x);\n' }), []);
});

test('usage: one browser-permission diagnostic per file names every missing device', async () => {
  const diagnostics = await run({
    'miniapp/client/app.js': "getUserMedia({ audio: true });\ngetUserMedia({ video: true });\nnew Notification('x');\n",
  });
  assert.equal(diagnostics.length, 1);
  assert.match(diagnostics[0].message, /"microphone", "camera", and "notifications"/u);
});

test('usage: reading Host navigation needs permissions.host ["navigation.read"]; Host UI state and opening entries need nothing', async () => {
  for (const source of [
    'await window.miniapp?.host?.navigation.getState();\n',
    'host.navigation.subscribe(render, { onError });\n',
    'miniAppHost.navigation.subscribe(render);\n',
    'host?.navigation?.getState?.();\n',
  ]) {
    const diagnostics = await run({ 'miniapp/client/app.js': source }, { minimum: '3.1.20' });
    assert.deepEqual(codes(diagnostics, 'error'), ['ACCESS_UNDECLARED'], source);
    assert.match(diagnostics[0].message, /permissions\.host/u);
    assert.deepEqual(await run({ 'miniapp/client/app.js': source }, { access: { ...NONE, host: ['navigation.read'] }, minimum: '3.1.20' }), [], source);
  }
  for (const source of ["host.navigation.open({ id: 'home' });\n", 'host.ui.subscribe(apply);\nawait host.ui.getState();\n', 'const state = navigation.getState();\n']) {
    assert.deepEqual(await run({ 'miniapp/client/app.js': source }, { minimum: '3.1.20' }), [], source);
  }
});

test('usage: classic scripts declaring a top-level miniapp binding are errors; modules and inner scopes pass', async () => {
  for (const inline of [
    '<script>const miniapp = window.miniapp;</script>\n',
    '<script type="text/javascript">let miniapp;</script>\n',
    '<script>class miniapp {}</script>\n',
    '<script>function miniapp() {}</script>\n',
    '<script>const { miniapp } = window;</script>\n',
  ]) {
    const diagnostics = await run({ 'miniapp/client/index.html': inline }, { minimum: '3.1.20' });
    assert.deepEqual(codes(diagnostics, 'error'), ['CLIENT_GLOBAL_MINIAPP'], inline);
    assert.equal(diagnostics[0].path, 'miniapp/client/index.html');
  }

  const external = await run(
    {
      'miniapp/client/index.html': '<script src="./app.js"></script>\n',
      'miniapp/client/app.js': 'const miniapp = window.miniapp;\n',
    },
    { minimum: '3.1.20' },
  );
  assert.deepEqual(codes(external, 'error'), ['CLIENT_GLOBAL_MINIAPP']);
  assert.equal(external[0].path, 'miniapp/client/app.js');

  for (const valid of [
    '<script type="module">const miniapp = window.miniapp;</script>\n',
    '<script>var miniapp = window.miniapp;</script>\n',
    '<script>"use strict";\nvar miniapp;</script>\n',
    '<script>var miniapp = window.miniapp; const fn = function miniapp() {};</script>\n',
    '<script>(function () { const re = /\\}/; const miniapp = window.miniapp; })();</script>\n',
    '<script>function init() { const miniapp = window.miniapp; }</script>\n',
    '<script type="application/json">{"miniapp": true}</script>\n',
    '<!-- <script>const miniapp = 1;</script> -->\n',
  ]) {
    assert.deepEqual(await run({ 'miniapp/client/index.html': valid }, { minimum: '3.1.20' }), [], valid);
  }

  // An HTML comment marker inside a JS string must not hide a classic-script collision or undeclared call.
  const commentInJsString = await run(
    { 'miniapp/client/index.html': '<script>const marker = "<!-- -->"; const miniapp = window.miniapp;</script>\n' },
    { minimum: '3.1.20' },
  );
  assert.deepEqual(codes(commentInJsString, 'error'), ['CLIENT_GLOBAL_MINIAPP']);
});

test('usage: packages targeting >=3.1.20 warn on deprecated API calls and removed error codes; <3.1.20 packages stay quiet', async () => {
  const deprecatedCases = [
    ['const api = window.mcode?.miniapp;\n', /window\.miniapp/u],
    ['await miniapp.message.append(text);\n', /host\.composer\.append/u],
    ['await context.agent.agents();\n', /agent\.list/u],
    ['await miniapp.agent.sessions();\n', /session\.list/u],
    ['await context.agent.session(id);\n', /session\.get/u],
    ['context.agent.observe({ sessionId }, { onEvent });\n', /session\.observe/u],
    ['await context.hostConnector.list();\n', /context\.connector/u],
  ];
  const fullAccess = { agent: ['run'], session: ['read'], tool: true, device: [], host: [], connector: ['notion'] };
  for (const [source, replacement] of deprecatedCases) {
    const onNew = await run({ 'miniapp/node/legacy.mjs': source }, { access: fullAccess, minimum: '3.1.20' });
    assert.deepEqual(codes(onNew), ['DEPRECATED_API'], source);
    assert.equal(onNew[0].level, 'warning');
    assert.match(onNew[0].message, replacement, source);

    const onOld = await run({ 'miniapp/node/legacy.mjs': source }, { access: fullAccess, minimum: '3.1.6' });
    assert.deepEqual(onOld, [], source);
  }

  for (const code of ['TOOL_NOT_PERMITTED', 'CONNECTOR_NOT_PERMITTED']) {
    const src = `if (err.code === '${code}') return;\n`;
    const onNew = await run({ 'miniapp/node/errors.mjs': src }, { access: fullAccess, minimum: '3.1.20' });
    assert.deepEqual(codes(onNew), ['REMOVED_ERROR_CODE'], code);
    assert.equal(onNew[0].level, 'warning');
    assert.match(onNew[0].message, /PERMISSION_DENIED/u);
    assert.deepEqual(await run({ 'miniapp/node/errors.mjs': src }, { access: fullAccess, minimum: '3.1.6' }), [], code);
  }

  // Comments and regex literals mentioning old/protected names do not trigger false positives,
  // including regexes after control-flow `)` or block `}`, while division after `]` or `fn()` stays code.
  assert.deepEqual(
    await run(
      {
        'miniapp/node/comment.mjs': [
          "const quote = /'/;",
          "// don't flag window.mcode.miniapp or TOOL_NOT_PERMITTED here",
          'if (ready) /context.tool.call()/.test(input);',
          '{ noop(); } /window.mcode.miniapp/.test(input);',
          'const tpl = `${"inner ` backtick" /* window.mcode.miniapp */}`; // window.mcode.miniapp',
          'export const ok = [quote, tpl];',
        ].join('\n'),
      },
      { access: { ...NONE }, minimum: '3.1.20' },
    ),
    [],
  );

  const betweenDivisions = await run(
    { 'miniapp/node/math.mjs': 'const a = items[0] / 2;\ncontext.tool.call(name, {});\nconst b = calc() / 2;\n' },
    { minimum: '3.1.20' },
  );
  assert.deepEqual(codes(betweenDivisions, 'error'), ['ACCESS_UNDECLARED']);
});

test('usage: packages below 3.1.20 using 3.1.20 APIs warn unless they include a compatibility fallback', async () => {
  const unguarded = await run({ 'miniapp/client/app.js': 'await window.miniapp.host.composer.append(text);\n' });
  assert.deepEqual(codes(unguarded), ['ENGINES_MIN_VERSION_MISSING']);
  assert.equal(unguarded[0].level, 'warning');
  assert.match(unguarded[0].message, />=3\.1\.20/u);

  // With engines >=3.1.20 (or permissions), no warning.
  assert.deepEqual(
    await run({ 'miniapp/client/app.js': 'await window.miniapp.host.composer.append(text);\n' }, { minimum: '3.1.20' }),
    [],
  );

  // With dual-version fallback or capabilities.has, no warning even below 3.1.20.
  assert.deepEqual(
    await run({
      'miniapp/client/app.js': 'const api = window.miniapp ?? window.mcode?.miniapp;\nawait (api?.host?.composer?.append ?? api?.message?.append)?.(text);\n',
    }),
    [],
  );
  assert.deepEqual(
    await run(
      {
        'miniapp/node/sessions.mjs': 'export const list = (c) => c.capabilities?.has("session.list") ? c.session.list() : c.agent.sessions();\n',
      },
      { access: { ...NONE, session: ['read'] }, minimum: '3.1.6' },
    ),
    [],
  );
  // A fallback in one file does not silence an unguarded 3.1.20 call in another file.
  const crossFile = await run({
    'miniapp/client/legacy.js': 'const old = window.mcode?.miniapp;\n',
    'miniapp/client/app.js': 'await window.miniapp.host.composer.append(text);\n',
  });
  assert.deepEqual(codes(crossFile), ['ENGINES_MIN_VERSION_MISSING']);
  assert.equal(crossFile[0].path, 'miniapp/client/app.js');
});

test('usage: one diagnostic per rule per file, HTML prose is ignored, unquoted handlers and <!-- in scripts are scanned, and only payload scripts are scanned', async () => {
  const unquoted = await run(
    { 'miniapp/client/index.html': '<button onclick=window.miniapp.agent.list()>Run</button>\n' },
    { minimum: '3.1.20' },
  );
  assert.deepEqual(codes(unquoted, 'error'), ['ACCESS_UNDECLARED']);

  const markerInScript = await run(
    { 'miniapp/client/index.html': '<script>const s = "<!--"; window.miniapp.agent.list(); const e = "-->";</script>\n' },
    { minimum: '3.1.20' },
  );
  assert.deepEqual(codes(markerInScript, 'error'), ['ACCESS_UNDECLARED']);

  const repeated = await run({ 'miniapp/client/app.js': 'context.tool.call(a);\ncontext.tool.call(b);\n' }, { minimum: '3.1.20' });
  assert.equal(repeated.length, 1);
  assert.equal(repeated[0].path, 'miniapp/client/app.js');
  assert.deepEqual(
    await run({
      'miniapp/client/index.html': '<p>Runs inside <code>window.miniapp</code>.</p>\n',
      'miniapp/client/client-api.ts': '// context.tool.call(name)\n',
      'miniapp/node/node_modules/lib/index.js': 'context.tool.call(name);\n',
      'tests/agent.test.mjs': 'context.agent.run({ text });\n',
      'miniapp/client/notes.md': 'speech.transcribe(audio)\n',
    }),
    [],
  );
});
