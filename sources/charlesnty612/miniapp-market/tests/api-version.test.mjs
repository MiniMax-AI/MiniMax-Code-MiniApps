import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createServerHandler } from '../miniapp/node/server.mjs';

test('unversioned requests require a new page before reading state or dispatching operations', async t => {
  const calls = [];
  const unused = new Proxy({}, {
    get(_, method) {
      calls.push(method);
      throw new Error('The retired API must not invoke a service');
    },
  });
  const handler = createServerHandler({ pluginRoot: '.', dataDir: '.' }, {
    configStore: unused, catalogService: unused, coordination: unused, installer: unused,
    execFileImpl: () => { calls.push('git'); throw new Error('Unexpected Git probe'); },
  });
  const server = createServer(handler).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/`;
  const reads = ['bootstrap', 'catalog?refresh=1', 'plugin/demo', 'plugin/demo/icon', 'backups'];
  const writes = ['install-preview', 'install', 'uninstall', 'rollback', 'settings', 'cache/clear', 'restart-banner/dismiss'];
  for (const [method, paths] of [
    ['GET', reads], ['HEAD', reads], ['POST', writes], ['DELETE', ['backups/demo/20240101T000000Z-abcdef']],
  ]) {
    for (const path of paths) {
      const response = await fetch(base + path, { method, body: method === 'POST' ? '{invalid' : undefined });
      assert.equal(response.status, 409, `${method} ${path}`);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      if (method === 'HEAD') {
        assert.equal(await response.text(), '');
      } else {
        const body = await response.json();
        assert.equal(body.code, 'CLIENT_UPGRADE_REQUIRED');
        assert.match(body.error, /reopen/i);
      }
    }
  }
  assert.deepEqual(calls, []);
});
