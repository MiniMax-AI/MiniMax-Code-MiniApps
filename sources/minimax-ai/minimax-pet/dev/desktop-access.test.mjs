import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { createPetQuota } from '../miniapp/client/pet-quota.mjs';
import { start } from '../miniapp/node/server.mjs';

test('direct catalog, asset and quota requests require their own persisted opt-in', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pet-access-test-'));
  const location = join(root, 'v2', 'sqlite');
  await mkdir(location, { recursive: true });
  // A recognizable unavailable database and no auth folder keep the test offline.
  await writeFile(join(location, 'runtime-state.sqlite'), 'synthetic test fixture');
  const keys = ['MINIMAX_DATA_DIR', 'MINIS_MAX_DATA_DIR', 'MAVIS_DATA_DIR', 'DATA_DIR'];
  const previous = keys.map((key) => process.env[key]);
  keys.forEach((key) => { process.env[key] = root; });
  let lifecycle;
  t.after(async () => {
    await lifecycle?.dispose();
    keys.forEach((key, i) => {
      if (previous[i] === undefined) delete process.env[key];
      else process.env[key] = previous[i];
    });
    await rm(root, { recursive: true, force: true });
  });
  const listener = createServer();
  await new Promise((resolve, reject) => listener.listen(0, '127.0.0.1', resolve).on('error', reject));
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  lifecycle = await start({
    pluginRoot: fileURLToPath(new URL('..', import.meta.url)), dataDir: join(root, 'pet'),
    listen: { host: '127.0.0.1', port }, logger: { info() {}, warn() {}, error() {} },
    signal: new AbortController().signal,
  });
  const get = (path, options) => fetch(`http://127.0.0.1:${port}${path}`, {
    ...options, headers: { 'sec-fetch-site': 'same-origin', ...options?.headers },
  });
  const patch = async (preferences) => {
    const response = await get('/api/preferences', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(preferences) });
    assert.equal(response.status, 200);
  };
  const catalog = '/api/desktop-catalog', quota = '/api/minimax-quota';
  async function expectDisabled(path, options) {
    const response = await get(path, options);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error, 'access_disabled');
  }
  await expectDisabled(catalog);
  await expectDisabled(quota);
  await expectDisabled('/api/session-asset?session=desktop&node=123');
  await expectDisabled('/api/delivery-preview', { method: 'POST' });
  const foreign = await get('/api/preferences', {
    method: 'PATCH', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
    body: JSON.stringify({ quotaEnabled: true }),
  });
  assert.equal(foreign.status, 403);
  await expectDisabled(quota);
  await patch({ quotaEnabled: true });
  assert.equal((await (await get(quota)).json()).status, 'signedOut');
  assert.equal((await get(catalog)).status, 403);
  await patch({ quotaEnabled: false, desktopDataEnabled: true });
  assert.equal((await get(catalog)).status, 503, 'enabled request reaches the synthetic database');
  assert.equal((await get(quota)).status, 403);
  await patch({ desktopDataEnabled: false });
  assert.equal((await get(catalog)).status, 403);
  assert.equal((await get('/api/session-asset?session=desktop&node=123')).status, 403);
});

test('the quota view stays offline until enabled and discards any result after revocation', async (t) => {
  const dom = new JSDOM('<button id="quota"><span></span></button>');
  const document = dom.window.document;
  const button = document.getElementById('quota');
  const ring = button.firstElementChild;
  const requests = [];
  t.mock.method(globalThis, 'fetch', (url, { signal }) => new Promise((resolve) => {
    requests.push({ url, signal, resolve });
  }));
  const quota = createPetQuota({ document, button, ring });
  t.after(() => { quota.dispose(); dom.window.close(); });
  quota.setActive(true);
  assert.deepEqual(requests, []);
  quota.setEnabled(true);
  assert.equal(requests.length, 1);
  quota.setEnabled(false);
  assert.equal(requests[0].signal.aborted, true);
  requests[0].resolve({ ok: true, json: async () => ({ windows: [{ id: 'interval', remaining: 95 }] }) });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests.length, 1);
  assert.equal(ring.textContent, '—');
  quota.setEnabled(true);
  assert.equal(requests.length, 2);
  requests[1].resolve({ ok: true, json: async () => ({ windows: [{ id: 'interval', remaining: 87 }] }) });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ring.textContent, '87%');
  quota.setEnabled(false);
  assert.equal(ring.textContent, '—');
});
