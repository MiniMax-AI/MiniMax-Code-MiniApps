import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  canonicalDir,
  createLeaseClient,
  decodeLeaseFrames,
  discoverLeaseEndpoints,
  encodeLeaseFrame,
  leasePipeName,
} from '../miniapp/node/lib/authlease.mjs';

const CAP = 'a'.repeat(43);
const BS = String.fromCharCode(92);

function fakeDataDir() {
  const dir = mkdtempSync(join(tmpdir(), 'lease-test-'));
  mkdirSync(join(dir, 'run', 'mt-old'), { recursive: true });
  mkdirSync(join(dir, 'run', 'mt-new'), { recursive: true });
  writeFileSync(join(dir, 'run', 'mt-old', 'mcode-auth-lease-v1.cap'), CAP);
  writeFileSync(join(dir, 'run', 'mt-new', 'mcode-auth-lease-v1.cap'), CAP);
  const old = new Date(1000);
  const fresh = new Date(2000);
  utimesSync(join(dir, 'run', 'mt-old'), old, old);
  utimesSync(join(dir, 'run', 'mt-new'), fresh, fresh);
  return dir;
}

test('目录规范化与管道名：跟宿主同一套算法', () => {
  assert.equal(canonicalDir('C:\\Users\\Moc\\.minimax\\run\\mt-abc', 'win32'), 'c:\\users\\moc\\.minimax\\run\\mt-abc');
  const name = leasePipeName('C:\\Users\\Moc\\.minimax\\run\\mt-abc', 'win32');
  assert.match(name, /^mcode-auth-lease-[0-9a-f]{16}$/u);
  // 同一个目录永远得到同一个名字：大小写不同也算同一个
  assert.equal(
    leasePipeName('C:\\Users\\Moc\\.minimax\\run\\mt-abc', 'win32'),
    leasePipeName('c:\\users\\moc\\.minimax\\run\\mt-abc', 'win32'),
  );
});

test('帧编解码：4 字节大端长度前缀 + JSON', () => {
  const frame = encodeLeaseFrame({ version: 1, requestId: 'r1', capability: 'x', method: 'status' });
  assert.equal(frame.readUInt32BE(0), frame.length - 4);
  const decoded = decodeLeaseFrames(frame);
  assert.equal(decoded.invalid, false);
  assert.equal(decoded.frames.length, 1);
  assert.equal(decoded.frames[0].method, 'status');
  assert.equal(decoded.rest.length, 0);
});

test('端点发现：默认实例在前，隔离实例按修改时间从新到旧', () => {
  const dir = fakeDataDir();
  const endpoints = discoverLeaseEndpoints({ dataDir: dir, platform: 'win32' });
  assert.equal(endpoints.length, 3);
  assert.equal(endpoints[0].kind, 'default');
  assert.equal(endpoints[0].transport, 'pipe');
  assert.equal(endpoints[1].kind, 'isolated');
  assert.ok(endpoints[1].capabilityFile.endsWith(join('mt-new', 'mcode-auth-lease-v1.cap')));
  assert.ok(endpoints[2].capabilityFile.endsWith(join('mt-old', 'mcode-auth-lease-v1.cap')));
  const prefix = BS + BS + '.' + BS + 'pipe' + BS + 'mcode-auth-lease-';
  for (const endpoint of endpoints) {
    assert.ok(endpoint.endpoint.startsWith(prefix), endpoint.endpoint);
    assert.match(endpoint.endpoint.slice(prefix.length), /^[0-9a-f]{16}$/u);
  }
});

/**
 * 假代理：严格的双向通道 —— 客户端写进去的请求只有代理读得到，
 * 代理回的响应只有客户端读得到（真实 socket 就是这样，不会回显）。
 */
function fakeProxy(handler) {
  return () => {
    const handlers = { connect: [], data: [], error: [] };
    const socket = {
      on(event, fn) {
        handlers[event].push(fn);
        return socket;
      },
      write(chunk) {
        const frame = decodeLeaseFrames(chunk).frames[0];
        if (frame) {
          const response = encodeLeaseFrame(handler(frame));
          setImmediate(() => {
            for (const fn of handlers.data) fn(response);
          });
        }
        return true;
      },
      destroy() {},
    };
    setImmediate(() => {
      for (const fn of handlers.connect) fn();
    });
    return socket;
  };
}

test('租约客户端：向代理借到一枚短期令牌', async () => {
  const dir = fakeDataDir();
  const seen = [];
  const client = createLeaseClient({
    dataDir: dir,
    platform: 'win32',
    connect: fakeProxy((frame) => {
      seen.push(frame);
      return {
        version: 1,
        requestId: frame.requestId,
        ok: true,
        result: {
          method: 'lease',
          accessToken: 'mmoat_test',
          expiresAtMs: 111,
          generation: 7,
          audience: 'agent-backend',
          scopes: ['agent.default'],
        },
      };
    }),
  });
  const leased = await client.lease();
  assert.equal(leased.ok, true);
  assert.equal(leased.accessToken, 'mmoat_test');
  assert.equal(leased.generation, 7);
  assert.equal(leased.audience, 'agent-backend');
  assert.ok(seen.length >= 1);
  assert.equal(seen[0].method, 'lease');
  assert.equal(seen[0].version, 1);
  assert.equal(seen[0].capability, CAP, '能力文件的内容要原样带过去');
});

test('宿主没登录：明确报 AUTH_REQUIRED，不当成「没有卡」', async () => {
  const dir = fakeDataDir();
  const client = createLeaseClient({
    dataDir: dir,
    platform: 'win32',
    connect: fakeProxy((frame) => ({
      version: 1,
      requestId: frame.requestId,
      ok: false,
      error: { code: 'AUTH_REQUIRED', message: 'Desktop authentication is required.' },
    })),
  });
  const leased = await client.lease();
  assert.equal(leased.ok, false);
  assert.equal(leased.code, 'AUTH_REQUIRED');
});

test('找不到代理：如实报 BROKER_UNAVAILABLE', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lease-empty-'));
  const client = createLeaseClient({ dataDir: dir, platform: 'win32' });
  const leased = await client.lease();
  assert.equal(leased.ok, false);
  assert.equal(leased.code, 'BROKER_UNAVAILABLE');
});
