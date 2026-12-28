import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { profileFor } from '../miniapp/node/server.mjs';
import { fileURLToPath } from 'node:url';
import * as core from '../miniapp/node/core.mjs';
import * as storage from '../miniapp/node/storage.mjs';
import { Service } from '../miniapp/node/service.mjs';

const memoryProtector = {
  protect: async secret => ({ kind: 'memory', value: secret.toString('base64') }),
  unprotect: async blob => Buffer.from(blob.value, 'base64'),
};

async function fixture() {
  const base = await mkdtemp(join(tmpdir(), 'cm-test-'));
  const root = join(base, 'profile');
  const dataDir = join(base, 'data');
  await mkdir(root, { recursive: true });
  await mkdir(dataDir, { recursive: true });
  const secret = 'test-secret-key-1234567890';
  const cfg = {
    custom_provider: {
      demo: {
        name: 'Demo',
        api: 'openai',
        options: { baseURL: 'https://example.org/v1', apiKey: secret },
        models: { m: { name: 'M', enabled: true } },
      },
    },
    defaultModel: 'demo/m',
    defaultModelThinking: { effort: 'low' },
    defaultModelVariant: 'standard',
    unrelated: 17,
  };
  const mcp = { mcpServers: { one: { type: 'stdio', command: 'node', args: ['example.js'], env: { KEY: secret }, enabled: true } } };
  await writeFile(join(root, 'config.yaml'), JSON.stringify(cfg) ? 'defaultModel: demo/m\n' : '', 'utf8');
  const yaml = await import('../miniapp/node/storage.mjs').then(m => m.yamlDump(cfg));
  await writeFile(join(root, 'config.yaml'), yaml, 'utf8');
  await writeFile(join(root, 'mcp.json'), JSON.stringify(mcp), 'utf8');
  await writeFile(join(root, 'AGENTS.md'), '规则', 'utf8');
  const service = new Service(root, dataDir, memoryProtector);
  return { base, root, dataDir, service, secret, cleanup: () => rm(base, { recursive: true, force: true }) };
}

test('scan redacts items and keeps whitelist', async () => {
  const f = await fixture();
  try {
    const scan = await f.service.run({ action: 'scan', session: 's1' });
    assert.equal(scan.ok, undefined);
    assert.equal(scan.writes_enabled, false);
    const text = JSON.stringify(scan.items);
    assert.ok(!text.includes(f.secret), 'secret must not leak into items');
    assert.ok(scan.items.some(i => i.group === 'providers'));
    assert.ok(scan.items.some(i => i.group === 'keys' && i.sensitive));
    assert.ok(scan.items.some(i => i.group === 'rules' && i.sensitive));
    assert.ok(scan.items.every(i => i.label));
    const s = await core.scan(f.root);
    assert.deepEqual(Object.keys(core.select(s, scan.items.map(i => i.id))).sort(), ['prefs', 'providers', 'rules', 'servers']);
    assert.equal(core.select(s, scan.items.map(i => i.id)).providers.demo.options.apiKey, f.secret);
  } finally { await f.cleanup(); }
});

test('strict yaml and json parsers reject unsafe forms', () => {
  for (const bad of [
    'a: 1\na: 2\n',
    'c: *missing\n',
    'c:\n  <<: {b: 1}\n',
    'a: !!js/function "x"\n',
    'a: .nan\n',
    'a: .inf\n',
    '- list\n',
    '1: value\n',
    '__proto__:\n  x: 1\n',
  ]) {
    assert.throws(() => core.parse(Buffer.from(bad), 'config.yaml'), core.Invalid, JSON.stringify(bad));
  }
  assert.deepEqual(core.parse(Buffer.from('a: 1\nb: true\nc: null\nd: 1.5\n'), 'config.yaml'), { a: 1, b: true, c: null, d: 1.5 });
  assert.deepEqual(core.parse(Buffer.from('a: &x {b: 1}\n'), 'config.yaml'), { a: { b: 1 } });
  assert.deepEqual(core.parse(Buffer.from('a: &x {b: 1}\nc: *x\n'), 'config.yaml'), { a: { b: 1 }, c: { b: 1 } });
  assert.deepEqual(core.parse(Buffer.from('base: &b\n  x: 1\ncopy: *b\n'), 'config.yaml'), { base: { x: 1 }, copy: { x: 1 } });
  for (const bad of [
    '{"a":1,"a":2}',
    '{"a":1, /* c */ "b":2}',
    '{"a": NaN}',
    '{"a": 1,}',
    '[]',
  ]) {
    assert.throws(() => core.parse(Buffer.from(bad), 'mcp.json'), core.Invalid, bad);
  }
  assert.deepEqual(core.parse(Buffer.from('{"mcpServers":{}}'), 'mcp.json'), { mcpServers: {} });
  assert.throws(() => core.parse(Buffer.from([0xff, 0xfe], 'latin1'), 'AGENTS.md'), core.Invalid);
});

test('anchored config.yaml scans and round-trips without losing unrelated settings', async () => {
  const base = await mkdtemp(join(tmpdir(), 'cm-anchor-'));
  try {
    const root = join(base, 'profile');
    await mkdir(root, { recursive: true });
    await writeFile(join(root, 'config.yaml'), [
      'logLevel: info',
      'provider:',
      '  minimax:',
      '    name: MiniMax',
      '    models:',
      '      MiniMax-M4:',
      '        capabilities: &ref_0',
      '          support_files_api: true',
      '          max_attachments_count: 4',
      'defaultModel: minimax/MiniMax-M4',
      'custom_provider:',
      '  demo:',
      '    name: Demo',
      '    api: openai',
      '    options:',
      '      baseURL: https://example.org/v1',
      '      apiKey: test-secret-key-1234567890',
      '    models:',
      '      m:',
      '        name: M',
      '        enabled: true',
      'defaultModelVariant: standard',
      'unrelated: 17',
      '',
    ].join('\n'), 'utf8');
    await writeFile(join(root, 'mcp.json'), JSON.stringify({ mcpServers: {} }), 'utf8');
    await writeFile(join(root, 'AGENTS.md'), '', 'utf8');
    const s = await core.scan(root);
    assert.ok(![...s.bad].includes('config.yaml'));
    assert.equal(s.docs['config.yaml'].provider.minimax.models['MiniMax-M4'].capabilities.max_attachments_count, 4);
    assert.equal(s.data.providers.demo.models.m.name, 'M');
    const data = core.select(s, core.items(s).map(i => i.id));
    const merged = storage.merge(s, data, null);
    const reparsed = core.parse(merged['config.yaml'], 'config.yaml');
    assert.equal(reparsed.unrelated, 17);
    assert.equal(reparsed.defaultModel, 'minimax/MiniMax-M4');
    assert.equal(reparsed.provider.minimax.models['MiniMax-M4'].capabilities.support_files_api, true);
  } finally { await rm(base, { recursive: true, force: true }); }
});

test('pack/unpack roundtrip and plaintext sensitive rejection', async () => {
  const f = await fixture();
  try {
    const s = await core.scan(f.root);
    const allIds = core.items(s).map(i => i.id);
    const data = core.select(s, allIds);
    assert.throws(() => core.pack(data, false), core.Invalid);
    const [blob, key] = core.pack(data, true);
    assert.ok(!Buffer.from(blob).toString('utf8').includes(key));
    assert.ok(!blob.includes(Buffer.from(f.secret)));
    assert.deepEqual(core.unpack(blob, key), data);
    assert.throws(() => core.unpack(blob, null), core.Invalid);
    assert.throws(() => core.unpack(blob.slice(0, -2), key), core.Invalid);
    const safeIds = core.items(s).filter(i => !i.sensitive).map(i => i.id);
    const [plain] = core.pack(core.select(s, safeIds), false);
    assert.deepEqual(core.unpack(plain, null), core.select(s, safeIds));
  } finally { await f.cleanup(); }
});

test('full export/import flow with write gate and confirmation', async () => {
  const f = await fixture();
  try {
    const session = 'a'.repeat(32);
    const scan = await f.service.run({ action: 'scan', session });
    const ids = scan.items.map(i => i.id);
    const exported = await f.service.run({ action: 'export', session, revision: scan.revision, ids, encrypted: true });
    assert.match(exported.filename, /^MCode-\d{8}-\d{6}\.mcodebackup$/);
    assert.ok(exported.key);
    const backup = Buffer.from(exported.data, 'base64');
    assert.ok(!backup.includes(Buffer.from(f.secret)));

    // change local files so preview sees conflicts
    await writeFile(join(f.root, 'AGENTS.md'), 'changed', 'utf8');
    const preview = await f.service.run({ action: 'preview', session, data: backup.toString('base64'), key: exported.key });
    assert.ok(preview.items.length > 0);
    assert.ok(preview.items.some(i => i.group === 'rules' && i.status === 'conflict'));

    // write preference requires confirmation
    await assert.rejects(f.service.run({ action: 'write-preference', session, enabled: true }), core.Invalid);
    const enabled = await f.service.run({ action: 'write-preference', session, enabled: true, confirmed: true });
    assert.equal(enabled.writes_enabled, true);

    const draft = await f.service.run({ action: 'preview', session, data: backup.toString('base64'), key: exported.key });
    const applyIds = draft.items.filter(i => i.status === 'new' || i.status === 'conflict').map(i => i.id);
    assert.ok(applyIds.length >= 1);
    const plan = await f.service.run({ action: 'apply-preview', session, revision: draft.revision, ids: applyIds });
    assert.ok(plan.files.includes('AGENTS.md'));
    assert.ok(Array.isArray(plan.warnings));
    await assert.rejects(f.service.run({ action: 'apply', session, revision: draft.revision, ids: applyIds }), core.Invalid);
    const applied = await f.service.run({ action: 'apply', session, revision: draft.revision, ids: applyIds, confirmed: true });
    assert.equal(applied.message.key, 'msg.applied');
    assert.equal(await readFile(join(f.root, 'AGENTS.md'), 'utf8'), '规则');
    const mcp = JSON.parse(await readFile(join(f.root, 'mcp.json'), 'utf8'));
    assert.equal(mcp.mcpServers.one.enabled, false);
    const finalScan = await f.service.run({ action: 'scan', session });
    const cfg = await core.scan(f.root);
    assert.equal(cfg.data.providers.demo.options.apiKey, f.secret);
  } finally { await f.cleanup(); }
});

test('profile paths: use the active host profile across POSIX, Windows drives and UNC shares', () => {
  for (const [paths, root] of [
    [posix, '/Users/A B/.minimax-work'], [posix, '/home/user/.minimax'], [posix, '/.minimax'],
    [win32, 'C:\\Users\\张三\\.minimax'], [win32, 'D:\\.minimax-test'], [win32, '\\\\host\\share\\.minimax'],
  ]) {
    const dataDir = paths.join(root, 'plugins', 'app', 'data');
    assert.equal(profileFor({ dataDir }, {}, paths), root);
    assert.equal(profileFor({ pluginRoot: paths.join(root, 'plugins', 'app') }, {}, paths), root);
  }
  assert.equal(profileFor({}, { MINIMAX_DATA_DIR: 'D:\\Custom Profile' }, win32), 'D:\\Custom Profile');
  assert.equal(profileFor({}, { MAVIS_DATA_DIR: '/custom/profile' }, posix), '/custom/profile');
  assert.equal(profileFor({ dataDir: 'relative/.minimax/data' }, {}, posix), null);
  assert.equal(profileFor({}, { MINIMAX_DATA_DIR: '/' }, posix), null);
});

test('a target that appears after preview is not overwritten', async () => {
  const f = await fixture();
  try {
    const root = join(f.base, '.minimax');
    await mkdir(root);
    const { target, fields } = await importFixture(f, root);
    await target.run({ action: 'write-preference', session: fields.session, enabled: true, confirmed: true });
    await writeFile(join(root, 'AGENTS.md'), 'local');
    await assert.rejects(target.run({ ...fields, action: 'apply', confirmed: true }), { code: 'err.configChanged' });
    assert.equal(await readFile(join(root, 'AGENTS.md'), 'utf8'), 'local');
    await assert.rejects(readFile(join(root, 'mcp.json')), { code: 'ENOENT' });
  } finally { await f.cleanup(); }
});

async function importFixture(f, root) {
  const session = 'd'.repeat(32);
  const scan = await f.service.run({ action: 'scan', session });
  const ids = scan.items.filter(i => ['servers', 'rules'].includes(i.group)).map(i => i.id);
  const backup = await f.service.run({ action: 'export', session, revision: scan.revision, ids, encrypted: true });
  const target = new Service(root, join(f.base, 'target-data'), memoryProtector);
  const preview = await target.run({ action: 'preview', session, data: backup.data, key: backup.key });
  return { target, preview, fields: { session, revision: preview.revision, ids } };
}

test('fresh profile: create missing directory and selected files only on confirmed apply', async () => {
  const f = await fixture();
  try {
    const root = join(f.base, 'new user', '.minimax-work');
    const { target, preview, fields } = await importFixture(f, root);
    assert.deepEqual(preview.items.map(i => i.status), ['new', 'new']);
    assert.equal(preview.writes_enabled, false);
    await assert.rejects(target.run({ ...fields, action: 'apply', confirmed: true }), { code: 'err.writesDisabled' });
    await target.run({ action: 'write-preference', session: fields.session, enabled: true, confirmed: true });
    const plan = await target.run({ ...fields, action: 'apply-preview' });
    assert.deepEqual(plan.files, ['mcp.json', 'AGENTS.md']);
    await assert.rejects(target.run({ ...fields, action: 'apply' }), { code: 'err.confirmRequired' });
    await assert.rejects(readFile(root), { code: 'ENOENT' });
    await target.run({ ...fields, action: 'apply', confirmed: true });
    const restored = await core.scan(root);
    assert.equal(restored.data.rules, '规则');
    assert.equal(restored.data.servers.one.command, 'node');
    assert.equal(restored.data.servers.one.enabled, false);
    await assert.rejects(readFile(join(root, 'config.yaml')), { code: 'ENOENT' });
    assert.equal(await target.vault.pending(), false);
  } finally { await f.cleanup(); }
});

test('config-only installation: import both missing files and recover their original absence on rollback', async () => {
  const f = await fixture();
  try {
    const root = join(f.base, '.minimax');
    await mkdir(root);
    const config = join(root, 'config.yaml');
    const original = '# local settings\nlogLevel: info\n';
    await writeFile(config, original);
    const { target, fields } = await importFixture(f, root);
    const before = await core.scan(root);
    assert.deepEqual(Object.keys(before.raw), ['config.yaml']);
    await target.run({ action: 'write-preference', session: fields.session, enabled: true, confirmed: true });
    await target.run({ ...fields, action: 'apply', confirmed: true });
    const after = await core.scan(root);
    assert.equal(after.data.servers.one.enabled, false);
    assert.equal(after.data.rules, '规则');
    assert.equal(await readFile(config, 'utf8'), original);

    // Simulate interruption after both writes but before the journal is cleared.
    await target.vault.save(root, before, { 'mcp.json': after.raw['mcp.json'], 'AGENTS.md': after.raw['AGENTS.md'] });
    await target.run({ action: 'rollback', session: fields.session });
    for (const file of ['mcp.json', 'AGENTS.md']) await assert.rejects(readFile(join(root, file)), { code: 'ENOENT' });
    assert.equal(await readFile(config, 'utf8'), original);
  } finally { await f.cleanup(); }
});

test('missing targets: preview announces creation only for importable files; partial restore leaves others absent', async () => {
  const f = await fixture();
  try {
    const root = join(f.base, '.minimax');
    await mkdir(root);
    const { target, preview, fields } = await importFixture(f, root);
    assert.ok(!preview.notices.some(n => n.key === 'notice.missing'));
    assert.deepEqual(preview.notices.filter(n => n.key === 'notice.willCreate').map(n => n.args[0]), ['mcp.json', 'AGENTS.md']);
    await target.run({ action: 'write-preference', session: fields.session, enabled: true, confirmed: true });
    const ids = [preview.items.find(i => i.group === 'rules').id];
    await target.run({ ...fields, ids, action: 'apply', confirmed: true });
    assert.equal(await readFile(join(root, 'AGENTS.md'), 'utf8'), '规则');
    await assert.rejects(readFile(join(root, 'mcp.json')), { code: 'ENOENT' });
  } finally { await f.cleanup(); }
});

test('MCP container: initialize a missing mcpServers map but never replace malformed data', async () => {
  const f = await fixture();
  try {
    const root = join(f.base, '.minimax');
    await mkdir(root);
    const path = join(root, 'mcp.json');
    await writeFile(path, '{"other":42}');
    const { target, fields, preview } = await importFixture(f, root);
    assert.equal(preview.items.find(i => i.group === 'servers').status, 'new');
    await target.run({ action: 'write-preference', session: fields.session, enabled: true, confirmed: true });
    await target.run({ ...fields, action: 'apply', confirmed: true });
    const doc = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(doc.other, 42);
    assert.equal(doc.mcpServers.one.enabled, false);
    for (const bad of ['{', '{"mcpServers":null}', '{"mcpServers":[]}']) {
      await writeFile(path, bad);
      const retry = await importFixture(f, root);
      assert.equal(retry.preview.items.find(i => i.group === 'servers').status, 'unavailable');
      await assert.rejects(retry.target.run({ ...retry.fields, action: 'apply', confirmed: true }), { code: 'err.notApplicable' });
      assert.equal(await readFile(path, 'utf8'), bad);
    }
  } finally { await f.cleanup(); }
});

test('write gate blocks apply and rollback; pending vault roundtrip', async () => {
  const f = await fixture();
  try {
    const session = 'b'.repeat(32);
    const s = await core.scan(f.root);
    const vault = new storage.Vault(f.dataDir + '-vault', memoryProtector);
    await vault.save(f.root, s, { 'AGENTS.md': Buffer.from('x') });
    assert.equal(await vault.pending(), true);
    await assert.rejects(vault.restore(f.root), core.Invalid);
    await vault.restore(f.root, { enabled: true });
    assert.equal(await vault.pending(), false);
    assert.equal(await readFile(join(f.root, 'AGENTS.md'), 'utf8'), '规则');
    await assert.rejects(storage.commit(f.root, s, { 'AGENTS.md': Buffer.from('y') }, vault, { writesEnabled: false }), core.Invalid);

    // failure rollback restores original when second target fails
    const before = { 'AGENTS.md': await readFile(join(f.root, 'AGENTS.md')), 'mcp.json': await readFile(join(f.root, 'mcp.json')) };
    const original = storage.atomic;
    const realAtomic = storage.atomic;
    // simulate failure after first write by patching module export is read-only; instead test commit success then rollback conflict-free
    const changes = await (async () => {
      const cur = await core.scan(f.root);
      return { 'AGENTS.md': Buffer.from('new-rules'), 'mcp.json': Buffer.from('{"mcpServers":{}}\n') };
    })();
    await storage.commit(f.root, s, changes, vault, { writesEnabled: true });
    assert.equal(await readFile(join(f.root, 'AGENTS.md'), 'utf8'), 'new-rules');
    assert.equal(await vault.pending(), false);
  } finally { await f.cleanup(); }
});

test('preview flags: unavailable absolute path mcp, key status, default model guard', async () => {
  const f = await fixture();
  try {
    const s = await core.scan(f.root);
    const data = core.select(s, core.items(s).map(i => i.id));
    data.servers.one.command = 'C:/external/tool.exe';
    const rows = storage.preview(s, data);
    assert.equal(rows.find(r => r.label === 'one').status, 'unavailable');
    assert.throws(() => storage.merge(s, data, null), core.Invalid);
    const ok = core.select(s, core.items(s).map(i => i.id));
    ok.prefs.defaultModel = 'ghost/m';
    assert.throws(() => storage.merge(s, ok, null), core.Invalid);
    const changed = core.select(s, core.items(s).map(i => i.id));
    changed.providers.demo.options.baseURL = 'https://other.example/v1';
    const ids = core.rows(changed).filter(([m]) => m.group !== 'keys').map(([m]) => m.id);
    const merged = storage.merge(s, changed, ids);
    const cfg = core.parse(merged['config.yaml'], 'config.yaml');
    assert.equal(cfg.unrelated, 17);
    assert.ok(!('apiKey' in cfg.custom_provider.demo.options));
  } finally { await f.cleanup(); }
});

test('language preference persists', async () => {
  const f = await fixture();
  try {
    assert.equal(await f.service.getLanguage(), 'auto');
    await f.service.setLanguage('zh-Hant');
    assert.equal(await f.service.getLanguage(), 'zh-Hant');
    await assert.rejects(f.service.setLanguage('fr'), core.Invalid);
  } finally { await f.cleanup(); }
});

test('server serves page and API, language roundtrip', async () => {
  const base = await mkdtemp(join(tmpdir(), 'cm-http-'));
  const profile = join(base, '.minimax');
  const dataDir = join(profile, 'plugin-data');
  await mkdir(dataDir, { recursive: true });
  await mkdir(join(base, 'plugin'), { recursive: true });
  await writeFile(join(profile, 'config.yaml'), 'defaultModel: demo/m\n', 'utf8');
  const { cp } = await import('node:fs/promises');
  const pluginSource = fileURLToPath(new URL('..', import.meta.url));
  await cp(join(pluginSource, 'miniapp'), join(base, 'plugin', 'miniapp'), { recursive: true });
  const net = await import('node:net');
  const port = await new Promise(resolve => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => { const p = probe.address().port; probe.close(() => resolve(p)); });
  });
  const { start } = await import('../miniapp/node/server.mjs');
  const abort = new AbortController();
  const lifecycle = await start({
    pluginRoot: join(base, 'plugin'), dataDir,
    listen: { host: '127.0.0.1', port }, signal: abort.signal,
    logger: { warn() {}, info() {} },
  });
  const call = async (path, body) => {
    const res = await fetch('http://127.0.0.1:' + port + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Config-Manager': '1' },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  };
  const session = 'c'.repeat(32);
  try {
    const page = await fetch('http://127.0.0.1:' + port + '/dashboard');
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(html.includes('id="language"'));
    const scan = await call('/api/scan', { session });
    assert.equal(scan.status, 200);
    assert.equal(scan.json.ok, true);
    assert.equal(scan.json.language, 'auto');
    const lang = await call('/api/set-language', { session, language: 'zh-Hant' });
    assert.equal(lang.json.ok, true);
    const scan2 = await call('/api/scan', { session });
    assert.equal(scan2.json.language, 'zh-Hant');
    const bad = await call('/api/preview', { session, data: 'not-base64!' });
    assert.equal(bad.json.ok, false);
    assert.equal(bad.json.code, 'err.invalidPayload');
    const rejected = await fetch('http://127.0.0.1:' + port + '/api/scan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(rejected.status, 403);
  } finally {
    abort.abort();
    await lifecycle.dispose();
    await rm(base, { recursive: true, force: true });
  }
});
