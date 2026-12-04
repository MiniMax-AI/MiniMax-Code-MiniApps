import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { checkMiniApp } from '../scripts/lib/rules/miniapp.mjs';
import { createReport } from '../scripts/lib/report.mjs';
import { codes, copyExample, makeTmpRoot, readJson } from './helpers.mjs';

async function run(mutate, prepare, options = {}) {
  const root = await makeTmpRoot();
  const { dir } = await copyExample(root);
  const manifest = await readJson(path.join(dir, 'miniapp', 'miniapp.json'));
  const result = mutate(manifest);
  const next = result === undefined ? manifest : result;
  if (prepare) await prepare(dir);
  const report = createReport();
  const resolved = await checkMiniApp(report, { packageDir: dir, manifest: next, mcpServerNames: options.mcpServerNames });
  return { report, resolved };
}

test('miniapp: baseline passes and resolves entry and roots', async () => {
  const { report, resolved } = await run((m) => m);
  assert.deepEqual(report.diagnostics, []);
  assert.deepEqual(resolved, {
    entry: 'miniapp/node/server.mjs',
    nodeRoots: ['miniapp/node'],
    clientRoots: ['miniapp/client'],
    features: [],
    access: { agent: [], session: [], tool: false, device: [], host: [], connector: [] },
  });
});

test('miniapp: lifecycle may be omitted; other values are errors', async () => {
  const omitted = await run((m) => { delete m.runtime.lifecycle; return m; });
  assert.deepEqual(omitted.report.diagnostics, []);
  const other = await run((m) => { m.runtime.lifecycle = 'always'; return m; });
  assert.deepEqual(codes(other.report.diagnostics), ['MINIAPP_RUNTIME_INVALID']);
});

test('miniapp: entry must end in .js/.mjs/.cjs, exist, and sit under a node root', async () => {
  const ts = await run((m) => { m.runtime.entry = './miniapp/node/server.ts'; return m; });
  assert.deepEqual(codes(ts.report.diagnostics), ['MINIAPP_RUNTIME_INVALID']);
  const missing = await run((m) => { m.runtime.entry = './miniapp/node/other.mjs'; return m; });
  assert.deepEqual(codes(missing.report.diagnostics), ['MINIAPP_ENTRY_MISSING']);
  const outside = await run((m) => { m.artifacts.node = ['./miniapp/server']; return m; }, async (dir) => {
    const { mkdir, writeFile } = await import('node:fs/promises');
    await mkdir(path.join(dir, 'miniapp', 'server'));
    await writeFile(path.join(dir, 'miniapp', 'server', 'keep.txt'), '');
  });
  assert.deepEqual(codes(outside.report.diagnostics), ['MINIAPP_ENTRY_NOT_COVERED']);
});

test('miniapp: an artifact root that is not on disk is an error (git drops empty directories)', async () => {
  const { report } = await run((m) => m, async (dir) => rm(path.join(dir, 'miniapp', 'client'), { recursive: true }));
  assert.deepEqual(codes(report.diagnostics), ['MINIAPP_ARTIFACT_MISSING']);
});

test('miniapp: artifact roots must be non-empty, unique, and under miniapp/', async () => {
  const empty = await run((m) => { m.artifacts.client = []; return m; });
  assert.deepEqual(codes(empty.report.diagnostics), ['MINIAPP_ARTIFACTS_INVALID']);
  const dup = await run((m) => { m.artifacts.client = ['./miniapp/client', 'miniapp/client']; return m; });
  assert.deepEqual(codes(dup.report.diagnostics), ['MINIAPP_ARTIFACTS_INVALID']);
  const outside = await run((m) => { m.artifacts.client = ['./client']; return m; });
  assert.deepEqual(codes(outside.report.diagnostics), ['MINIAPP_ARTIFACTS_INVALID']);
});

test('miniapp: surface.path accepts a missing leading slash and rejects transport syntax', async () => {
  const bare = await run((m) => { m.surface.path = 'dashboard'; return m; });
  assert.deepEqual(bare.report.diagnostics, []);
  const url = await run((m) => { m.surface.path = 'https://x/y'; return m; });
  assert.deepEqual(codes(url.report.diagnostics), ['MINIAPP_SURFACE_INVALID']);
});

test('miniapp: mcpEndpoints shape and uniqueness', async () => {
  const ok = await run((m) => { m.mcpEndpoints = [{ server: 'a', path: '/mcp' }]; return m; });
  assert.deepEqual(ok.report.diagnostics, []);
  const dupPath = await run((m) => { m.mcpEndpoints = [{ server: 'a', path: '/mcp' }, { server: 'b', path: '/mcp' }]; return m; });
  assert.deepEqual(codes(dupPath.report.diagnostics), ['MINIAPP_MCP_ENDPOINT_INVALID']);
  const badServer = await run((m) => { m.mcpEndpoints = [{ server: 'has space', path: '/mcp' }]; return m; });
  assert.deepEqual(codes(badServer.report.diagnostics), ['MINIAPP_MCP_ENDPOINT_INVALID']);
});

test('miniapp: an MCP endpoint must name a server the plugin declares', async () => {
  const declared = await run(
    (m) => { m.mcpEndpoints = [{ server: 'a', path: '/mcp/a' }]; return m; },
    undefined,
    { mcpServerNames: ['a'] },
  );
  assert.deepEqual(declared.report.diagnostics, []);
  const ghost = await run(
    (m) => { m.mcpEndpoints = [{ server: 'ghost', path: '/mcp/ghost' }]; return m; },
    undefined,
    { mcpServerNames: ['a'] },
  );
  assert.deepEqual(codes(ghost.report.diagnostics), ['MINIAPP_MCP_ENDPOINT_UNDECLARED']);
  const noneDeclared = await run(
    (m) => { m.mcpEndpoints = [{ server: 'a', path: '/mcp/a' }]; return m; },
    undefined,
    { mcpServerNames: [] },
  );
  assert.deepEqual(codes(noneDeclared.report.diagnostics), ['MINIAPP_MCP_ENDPOINT_UNDECLARED']);
  // The declared names are not known: no verdict, and no false positive either.
  const unknown = await run((m) => { m.mcpEndpoints = [{ server: 'ghost', path: '/mcp/ghost' }]; return m; });
  assert.deepEqual(unknown.report.diagnostics, []);
});

test('miniapp: hostConnectorAccess is validated for shape and reported as unverified when non-empty', async () => {
  const ok = await run((m) => { m.hostConnectorAccess = { providers: ['notion'] }; return m; });
  assert.deepEqual(codes(ok.report.diagnostics), ['HOST_CONNECTOR_UNVERIFIED']);
  assert.equal(ok.report.diagnostics[0].level, 'warning');
  assert.deepEqual(ok.resolved.access.connector, ['notion']);
  const empty = await run((m) => { m.hostConnectorAccess = { providers: [] }; return m; });
  assert.deepEqual(empty.report.diagnostics, []);
  assert.deepEqual(empty.resolved.access.connector, []);
  const bad = await run((m) => { m.hostConnectorAccess = { providers: ['Bad!'] }; return m; });
  assert.deepEqual(codes(bad.report.diagnostics), ['MINIAPP_HOST_CONNECTOR_INVALID']);
});

test('miniapp: surface.window accepts every whitelisted field and reports the feature', async () => {
  const { report, resolved } = await run((m) => {
    m.surface.window = {
      width: 960,
      height: 700,
      minWidth: 480,
      minHeight: 360,
      resizable: true,
      frame: false,
      transparent: true,
      alwaysOnTop: false,
      skipTaskbar: false,
      clickThrough: true,
    };
    return m;
  });
  assert.deepEqual(report.diagnostics, []);
  assert.deepEqual(resolved.features, ['surface.window']);
  const empty = await run((m) => { m.surface.window = {}; return m; });
  assert.deepEqual(empty.report.diagnostics, []);
});

test('miniapp: surface.window dimensions are integers from 200 to 10000', async () => {
  for (const value of [200, 10000]) {
    const ok = await run((m) => { m.surface.window = { width: value }; return m; });
    assert.deepEqual(ok.report.diagnostics, [], `width ${value}`);
  }
  for (const value of [199, 10001, 480.5, '480']) {
    const bad = await run((m) => { m.surface.window = { minHeight: value }; return m; });
    assert.deepEqual(codes(bad.report.diagnostics), ['MINIAPP_SURFACE_INVALID'], `minHeight ${value}`);
  }
});

test('miniapp: surface.window rejects unknown fields, non-booleans, min above size, and framed transparency', async () => {
  const cases = [
    { title: 'Board' },
    { x: 10 },
    { resizable: 'yes' },
    { width: 400, minWidth: 401 },
    { height: 400, minHeight: 401 },
    { transparent: true },
    { transparent: true, frame: true },
  ];
  for (const window of cases) {
    const { report } = await run((m) => { m.surface.window = window; return m; });
    assert.deepEqual(codes(report.diagnostics), ['MINIAPP_SURFACE_INVALID'], JSON.stringify(window));
  }
  const notObject = await run((m) => { m.surface.window = [960, 700]; return m; });
  assert.deepEqual(codes(notObject.report.diagnostics), ['MINIAPP_SURFACE_INVALID']);
  const equal = await run((m) => { m.surface.window = { width: 480, minWidth: 480 }; return m; });
  assert.deepEqual(equal.report.diagnostics, []);
});

test('miniapp: agentAccess allows session.run and session.read and reports the features', async () => {
  const granted = await run((m) => { m.agentAccess = ['session.run']; return m; });
  assert.deepEqual(granted.report.diagnostics, []);
  assert.deepEqual(granted.resolved.features, ['agentAccess']);
  const denied = await run((m) => { m.agentAccess = []; return m; });
  assert.deepEqual(denied.report.diagnostics, []);
  assert.deepEqual(denied.resolved.features, ['agentAccess']);
  const read = await run((m) => { m.agentAccess = ['session.run', 'session.read']; return m; });
  assert.deepEqual(read.report.diagnostics, []);
  assert.deepEqual(read.resolved.features, ['agentAccess', 'agentAccess.session.read']);
  for (const value of [['session.run', 'session.write'], 'session.run', [null]]) {
    const bad = await run((m) => { m.agentAccess = value; return m; });
    assert.deepEqual(codes(bad.report.diagnostics), ['MINIAPP_AGENT_ACCESS_INVALID'], JSON.stringify(value));
  }
});

test('miniapp: agentConcurrency is an integer from 1 to 32 and reports the feature', async () => {
  for (const value of [1, 32]) {
    const ok = await run((m) => { m.agentAccess = ['session.run']; m.agentConcurrency = value; return m; });
    assert.deepEqual(ok.report.diagnostics, [], `agentConcurrency ${value}`);
    assert.deepEqual(ok.resolved.features, ['agentAccess', 'agentConcurrency']);
  }
  for (const value of [0, 33, 1.5, '4']) {
    const bad = await run((m) => { m.agentConcurrency = value; return m; });
    assert.deepEqual(codes(bad.report.diagnostics), ['MINIAPP_AGENT_CONCURRENCY_INVALID'], `agentConcurrency ${value}`);
  }
});

test('miniapp: routes under the Host-reserved /__mavis/ prefix are errors', async () => {
  for (const route of ['/__mavis/health', '__mavis/app', '/__mavis']) {
    const surface = await run((m) => { m.surface.path = route; return m; });
    assert.deepEqual(codes(surface.report.diagnostics), ['MINIAPP_ROUTE_RESERVED'], route);
  }
  const mcp = await run((m) => { m.mcpEndpoints = [{ server: 'a', path: '/__mavis/mcp' }]; return m; });
  assert.deepEqual(codes(mcp.report.diagnostics), ['MINIAPP_ROUTE_RESERVED']);
  const lookalike = await run((m) => { m.surface.path = '/__mavisboard'; return m; });
  assert.deepEqual(lookalike.report.diagnostics, []);
});

test('miniapp: engines.mcode is a ">=MAJOR.MINOR.PATCH" bound and reports the feature', async () => {
  for (const mcode of ['>=3.2.0', '>= 3.1.5', ' >=10.0.12 ']) {
    const { report, resolved } = await run((m) => { m.engines = { mcode }; return m; });
    assert.deepEqual(report.diagnostics, [], mcode);
    assert.deepEqual(resolved.features, ['engines']);
    assert.equal(resolved.engines, mcode.trim().replace(/^>=\s*/u, ''));
  }
  for (const engines of [{ mcode: '3.2.0' }, { mcode: '>3.2.0' }, { mcode: '>=3.2' }, { mcode: '^3.2.0' }, { mcode: '>=3.2.0-beta.1' }, { mcode: '>=3.2.0', node: '>=22' }, {}, '>=3.2.0']) {
    const { report, resolved } = await run((m) => { m.engines = engines; return m; });
    assert.deepEqual(codes(report.diagnostics), ['MINIAPP_ENGINES_INVALID'], JSON.stringify(engines));
    assert.equal(resolved.engines, undefined);
  }
});

test('miniapp: toolAccess allows only "call", reports the feature, and grants tool access', async () => {
  const granted = await run((m) => { m.toolAccess = ['call']; return m; });
  assert.deepEqual(granted.report.diagnostics, []);
  assert.deepEqual(granted.resolved.features, ['toolAccess']);
  assert.equal(granted.resolved.access.tool, true);
  const empty = await run((m) => { m.toolAccess = []; return m; });
  assert.deepEqual(empty.report.diagnostics, []);
  assert.deepEqual(empty.resolved.features, ['toolAccess']);
  assert.equal(empty.resolved.access.tool, false);
  for (const value of [['mcp'], { mcp: ['notes'] }, 'call', [null]]) {
    const bad = await run((m) => { m.toolAccess = value; return m; });
    assert.deepEqual(codes(bad.report.diagnostics), ['MINIAPP_TOOL_ACCESS_INVALID'], JSON.stringify(value));
    assert.equal(bad.resolved.access.tool, false);
  }
});

test('miniapp: deviceAccess allows microphone, camera, and notifications and reports each feature', async () => {
  const mic = await run((m) => { m.deviceAccess = ['microphone']; return m; });
  assert.deepEqual(mic.report.diagnostics, []);
  assert.deepEqual(mic.resolved.features, ['deviceAccess']);
  assert.deepEqual(mic.resolved.access.device, ['microphone']);
  const all = await run((m) => { m.deviceAccess = ['notifications', 'camera', 'microphone', 'camera']; return m; });
  assert.deepEqual(all.report.diagnostics, []);
  assert.deepEqual(all.resolved.features, ['deviceAccess', 'deviceAccess.camera', 'deviceAccess.notifications']);
  assert.deepEqual(all.resolved.access.device, ['camera', 'microphone', 'notifications']);
  const empty = await run((m) => { m.deviceAccess = []; return m; });
  assert.deepEqual(empty.report.diagnostics, []);
  assert.deepEqual(empty.resolved.access.device, []);
  for (const value of [['geolocation'], ['Camera'], ['camera', 'clipboard-read'], 'microphone']) {
    const bad = await run((m) => { m.deviceAccess = value; return m; });
    assert.deepEqual(codes(bad.report.diagnostics), ['MINIAPP_DEVICE_ACCESS_INVALID'], JSON.stringify(value));
    assert.deepEqual(bad.resolved.access.device, []);
  }
});

test('miniapp: hostAccess allows only "navigation.read", reports the feature, and grants navigation reads', async () => {
  const granted = await run((m) => { m.hostAccess = ['navigation.read']; return m; });
  assert.deepEqual(granted.report.diagnostics, []);
  assert.deepEqual(granted.resolved.features, ['hostAccess']);
  assert.deepEqual(granted.resolved.access.host, ['navigation.read']);
  const empty = await run((m) => { m.hostAccess = []; return m; });
  assert.deepEqual(empty.report.diagnostics, []);
  assert.deepEqual(empty.resolved.features, ['hostAccess']);
  assert.deepEqual(empty.resolved.access.host, []);
  for (const value of [['navigation.open'], ['ui.read'], 'navigation.read', [null]]) {
    const bad = await run((m) => { m.hostAccess = value; return m; });
    assert.deepEqual(codes(bad.report.diagnostics), ['MINIAPP_HOST_ACCESS_INVALID'], JSON.stringify(value));
    assert.deepEqual(bad.resolved.access.host, []);
  }
});

test('miniapp: access normalizes valid legacy agentAccess values into agent and session grants', async () => {
  const both = await run((m) => { m.agentAccess = ['session.read', 'session.run']; return m; });
  assert.deepEqual(both.resolved.access.agent, ['run']);
  assert.deepEqual(both.resolved.access.session, ['read']);
  const bad = await run((m) => { m.agentAccess = ['session.run', 'session.write']; return m; });
  assert.deepEqual(bad.resolved.access.agent, []);
  assert.deepEqual(bad.resolved.access.session, []);
});

test('miniapp: permissions accepts all six groups, reports the feature, and normalizes grants', async () => {
  const full = await run((m) => {
    m.permissions = {
      agent: ['run'],
      session: ['read'],
      tool: ['call'],
      device: ['notifications', 'microphone', 'camera'],
      host: ['navigation.read'],
      connector: ['notion', 'slack'],
    };
    return m;
  });
  assert.deepEqual(codes(full.report.diagnostics), ['HOST_CONNECTOR_UNVERIFIED']);
  assert.equal(full.report.diagnostics[0].level, 'warning');
  assert.deepEqual(full.resolved.features, ['permissions']);
  assert.deepEqual(full.resolved.access, {
    agent: ['run'],
    session: ['read'],
    tool: true,
    device: ['camera', 'microphone', 'notifications'],
    host: ['navigation.read'],
    connector: ['notion', 'slack'],
  });

  const emptyGroups = await run((m) => {
    m.permissions = { agent: [], connector: [] };
    return m;
  });
  assert.deepEqual(emptyGroups.report.diagnostics, []);
  assert.deepEqual(emptyGroups.resolved.features, ['permissions']);
  assert.deepEqual(emptyGroups.resolved.access, {
    agent: [],
    session: [],
    tool: false,
    device: [],
    host: [],
    connector: [],
  });
});

test('miniapp: permissions rejects non-objects, unknown groups, foreign items, duplicates, and mixing with legacy fields', async () => {
  const badPermissions = [
    null,
    [],
    'all',
    { filesystem: ['read'] },
    { agent: 'run' },
    { agent: ['session.run'] },
    { session: ['run'] },
    { tool: ['list'] },
    { device: ['camera', 'camera'] },
    { host: ['ui.read'] },
    { connector: { providers: ['notion'] } },
    { connector: ['Bad!'] },
    { connector: ['notion', 'notion'] },
  ];
  for (const permissions of badPermissions) {
    const bad = await run((m) => { m.permissions = permissions; return m; });
    assert.deepEqual(codes(bad.report.diagnostics), ['MINIAPP_PERMISSIONS_INVALID'], JSON.stringify(permissions));
  }

  for (const [legacyField, legacyValue] of [
    ['agentAccess', ['session.run']],
    ['toolAccess', ['call']],
    ['deviceAccess', ['microphone']],
    ['hostAccess', ['navigation.read']],
    ['hostConnectorAccess', { providers: ['notion'] }],
  ]) {
    const mixed = await run((m) => {
      m.permissions = { agent: ['run'] };
      m[legacyField] = legacyValue;
      return m;
    });
    assert.deepEqual(codes(mixed.report.diagnostics), ['MINIAPP_PERMISSIONS_INVALID'], legacyField);
  }
});

test('miniapp: surface.widget accepts valid kind/size pairs and reports the feature', async () => {
  for (const kind of ['display', 'interactive']) {
    for (const size of ['small', 'medium']) {
      const ok = await run((m) => { m.surface.widget = { kind, size }; return m; });
      assert.deepEqual(ok.report.diagnostics, [], `${kind}/${size}`);
      assert.deepEqual(ok.resolved.features, ['surface.widget']);
    }
  }
  for (const widget of [null, [], {}, { kind: 'display' }, { kind: 'display', size: 'large' }, { kind: 'card', size: 'small' }, { kind: 'display', size: 'small', extra: true }]) {
    const bad = await run((m) => { m.surface.widget = widget; return m; });
    assert.deepEqual(codes(bad.report.diagnostics), ['MINIAPP_SURFACE_INVALID'], JSON.stringify(widget));
  }
});

test('miniapp: fileHandlers validates handlers, paths, reserved routes, and extension limits', async () => {
  const ok = await run((m) => {
    m.fileHandlers = [
      { id: 'model-3d', path: 'viewer', extensions: ['.stl', '.step'] },
      { id: 'mesh', path: '/mesh/', extensions: ['.obj'] },
    ];
    return m;
  });
  assert.deepEqual(ok.report.diagnostics, []);
  assert.deepEqual(ok.resolved.features, ['fileHandlers']);

  const badHandlers = [
    [],
    'viewer',
    Array.from({ length: 257 }, (_v, i) => ({ id: `h-${i}`, path: '/v', extensions: [`.e${i}`] })),
    [{ id: 'model', path: '/v', extensions: ['.stl'], extra: true }],
    [{ id: 'Bad_Id', path: '/v', extensions: ['.stl'] }],
    [{ id: 'dup', path: '/v', extensions: ['.stl'] }, { id: 'dup', path: '/w', extensions: ['.obj'] }],
    [{ id: 'empty-ext', path: '/v', extensions: [] }],
    [{ id: 'no-dot', path: '/v', extensions: ['stl'] }],
    [{ id: 'upper', path: '/v', extensions: ['.STL'] }],
    [{ id: 'dup-ext-a', path: '/v', extensions: ['.stl'] }, { id: 'dup-ext-b', path: '/w', extensions: ['.stl'] }],
    [{ id: 'too-many-ext', path: '/v', extensions: Array.from({ length: 257 }, (_v, i) => `.e${i}`) }],
    [
      { id: 'half-a', path: '/v', extensions: Array.from({ length: 256 }, (_v, i) => `.a${i}`) },
      { id: 'half-b', path: '/w', extensions: Array.from({ length: 256 }, (_v, i) => `.b${i}`) },
      { id: 'over', path: '/x', extensions: ['.c0'] },
    ],
  ];
  for (const fileHandlers of badHandlers) {
    const bad = await run((m) => { m.fileHandlers = fileHandlers; return m; });
    assert.deepEqual(codes(bad.report.diagnostics), ['MINIAPP_FILE_HANDLERS_INVALID'], JSON.stringify(fileHandlers).slice(0, 80));
  }

  for (const route of ['https://x/y', '/v?x=1', '/a/../b', `/${'a'.repeat(4096)}`, '/v\u0000']) {
    const badRoute = await run((m) => { m.fileHandlers = [{ id: 'model', path: route, extensions: ['.stl'] }]; return m; });
    assert.deepEqual(codes(badRoute.report.diagnostics), ['MINIAPP_ROUTE_PATH_INVALID'], route.slice(0, 40));
  }

  const reserved = await run((m) => { m.fileHandlers = [{ id: 'model', path: '/__mavis/open', extensions: ['.stl'] }]; return m; });
  assert.deepEqual(codes(reserved.report.diagnostics), ['MINIAPP_ROUTE_RESERVED']);
});

test('miniapp: unknown field and wrong schemaVersion', async () => {
  const { report } = await run((m) => ({ ...m, schemaVersion: 2, extra: true }));
  assert.deepEqual(codes(report.diagnostics), ['MINIAPP_UNKNOWN_FIELD', 'MINIAPP_SCHEMA_VERSION']);
});
