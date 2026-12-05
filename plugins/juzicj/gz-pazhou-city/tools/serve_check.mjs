import assert from 'node:assert/strict';
import { request } from 'node:http';
import { createConnection, createServer } from 'node:net';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { start } from '../miniapp/node/server.mjs';

const host = '127.0.0.1';
async function freePort() {
  const probe = createServer();
  probe.listen(0, host);
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  return port;
}
function get(port, path, method = 'GET') {
  // A raw HTTP path preserves /../; fetch() would normalize it before sending.
  return new Promise((resolve, reject) => {
    const req = request({ host, port, path, method, agent: false }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers,
        body: Buffer.concat(chunks).toString('utf8') }));
      response.on('error', reject);
    });
    req.setTimeout(1500, () => req.destroy(new Error(`request timeout: ${path}`)));
    req.on('error', reject);
    req.end();
  });
}
async function withinTwoSeconds(operation) {
  let timer;
  const started = performance.now();
  try {
    await Promise.race([operation, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('dispose exceeded 2 seconds')), 2000);
    })]);
    assert(performance.now() - started < 2000);
  } finally {
    clearTimeout(timer);
  }
  return performance.now() - started;
}
async function assertClosed(port) {
  await assert.rejects(get(port, '/dashboard'), error => error.code === 'ECONNREFUSED');
}
const port = await freePort();
const controller = new AbortController();
const context = { pluginRoot: fileURLToPath(new URL('../', import.meta.url)),
  listen: { host, port }, logger: console, signal: controller.signal };
const running = await start(context);
let partial;
try {
  for (const [path, type] of [['/dashboard', 'text/html'], ['/src/world.js', 'text/javascript'],
    ['/src/collision.js', 'text/javascript'], ['/src/main.js', 'text/javascript'],
    ['/src/city-life.js', 'text/javascript'], ['/src/time-of-day.js', 'text/javascript'], ['/vendor/three.module.js', 'text/javascript'],
    ['/vendor/three.core.js', 'text/javascript'], ['/data/scene.json', 'application/json']]) {
    const response = await get(port, path);
    assert.equal(response.status, 200, path);
    assert(response.headers['content-type'].includes(type), path);
    assert(response.headers['content-type'].includes('charset=utf-8'), path);
    assert(response.body.length > 0, path);
    console.log(`GET ${path} -> ${response.status} ${response.headers['content-type']}`);
  }
  for (const path of ['/../package.json', '/..%2fpackage.json', '/%2e%2e/package.json',
    '//package.json', '/C:/Windows/win.ini', '/%5c..%5cpackage.json', '/%ZZ',
    '/__mavis/test', '/missing-file']) {
    const response = await get(port, path);
    assert.equal(response.status, 404, path);
    assert(response.headers['content-type'].includes('application/json'), path);
    assert.equal(JSON.parse(response.body).error, 'not_found', path);
    console.log(`GET ${path} -> ${response.status}`);
  }
  assert.equal((await get(port, '/dashboard', 'POST')).status, 404);
  // A partially sent request must not delay disposal until HTTP idle timeouts.
  partial = createConnection({ host, port });
  partial.on('error', () => undefined);
  await once(partial, 'connect');
  partial.write('GET /dashboard HTTP/1.1\r\nHost: localhost\r\n');
  const elapsed = await withinTwoSeconds(running.dispose());
  await withinTwoSeconds(running.dispose());
  await assertClosed(port);
  console.log(`dispose: ${elapsed.toFixed(1)} ms; listener closed; repeated dispose OK`);
} finally {
  partial?.destroy();
  await running.dispose();
}

const abortPort = await freePort();
const abortController = new AbortController();
const abortRunning = await start({ ...context, listen: { host, port: abortPort }, signal: abortController.signal });
try {
  assert.equal((await get(abortPort, '/dashboard')).status, 200);
  abortController.abort();
  await withinTwoSeconds(abortRunning.dispose());
  await assertClosed(abortPort);
  console.log('AbortSignal -> listener closed');
} finally {
  await abortRunning.dispose();
}
console.log('SERVE OK');
