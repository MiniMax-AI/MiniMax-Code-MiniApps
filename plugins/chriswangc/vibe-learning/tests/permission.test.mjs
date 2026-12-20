// @ts-check
// 权限提示的两种归宿：一直没人回答（超时按拒绝回宿主一次、这一轮接着走完），
// 以及学习者在超时前点了「允许一次／拒绝」（也回宿主一次，之后计时器不再补发拒绝）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SLUG = 'perm-test';
const realSetTimeout = globalThis.setTimeout;
// 服务里的权限超时是 15 分钟；测试里把它缩到 120ms，其他短延时保持原样
globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, typeof ms === 'number' && ms >= 60000 ? 120 : ms, ...args);
after(() => {
  globalThis.setTimeout = realSetTimeout;
});

const sleep = (ms) => new Promise((r) => realSetTimeout(r, ms));

async function startHarness(perm) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-perm-'));
  const dir = path.join(dataDir, 'projects', SLUG);
  fs.mkdirSync(path.join(dir, 'data', 'qa'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data', 'lesson'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'topic.json'),
    JSON.stringify({ schema: 2, slug: SLUG, title: '权限测试', scope: '', learner: '', sources: [], brief: '', starters: [] }),
  );
  const port = 54000 + Math.floor(Math.random() * 4000);
  const base = `http://127.0.0.1:${port}`;
  const replies = [];
  const errors = [];
  let runDone = false;
  let releaseRun = null;
  const context = {
    dataDir,
    pluginRoot: PKG,
    listen: { host: '127.0.0.1', port },
    logger: {
      info() {},
      warn() {},
      error(...args) {
        errors.push(args);
      },
    },
    signal: Object.assign(new EventTarget(), { aborted: false }),
    agent: {
      async reply(args) {
        replies.push(args);
        if (releaseRun) releaseRun();
        return { ok: true };
      },
      async run(_input, opts) {
        opts.onEvent({
          type: 'permission.requested',
          requestId: perm.requestId,
          sessionId: perm.sessionId,
          toolName: 'read_file',
          reason: '读一下资料',
          toolInput: 'notes.txt',
        });
        return await new Promise((resolve) => {
          releaseRun = () => {
            runDone = true;
            resolve({ status: 'finished', text: '做完了', model: { modelId: 'stub' } });
          };
          opts.signal.addEventListener('abort', () => resolve({ status: 'aborted' }), { once: true });
        });
      },
    },
  };
  const mod = await import(pathToFileURL(path.join(PKG, 'miniapp', 'node', 'server.mjs')).href);
  const svc = await mod.start(context);
  return { dataDir, base, replies, errors, svc, isRunDone: () => runDone };
}

async function revPerms(base) {
  const r = await fetch(`${base}/${SLUG}/api/rev`, { cache: 'no-store' });
  assert.equal(r.status, 200);
  const j = await r.json();
  return (j.perms || []).map((p) => p.id);
}

async function waitPerm(base, id) {
  for (let i = 0; i < 50; i++) {
    if ((await revPerms(base)).includes(id)) return true;
    await sleep(10);
  }
  return false;
}

function askRequest(base) {
  return fetch(`${base}/${SLUG}/api/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ turns: [{ role: 'user', content: '帮我看看这份笔记' }] }),
  });
}

test('没人回答的权限提示：超时回宿主一次拒绝，并让这一轮结束', { timeout: 5000 }, async () => {
  const h = await startHarness({ requestId: 'req-timeout', sessionId: 'sess-timeout' });
  try {
    const resP = askRequest(h.base);
    assert.ok(await waitPerm(h.base, 'req-timeout'), '权限提示应该出现在等待列表里');
    assert.equal(h.replies.length, 0, '没人点之前不能回宿主');
    const res = await resP;
    assert.equal(res.status, 200);
    const body = await res.text();
    const end = JSON.parse(body.trim().split('\n').pop() || '{}');
    assert.equal(end.done, true, '这一轮应该结束');
    assert.equal(end.text, '做完了');
    assert.equal(h.isRunDone(), true);
    assert.deepEqual(h.replies, [{ sessionId: 'sess-timeout', requestId: 'req-timeout', decision: 'deny' }]);
    assert.deepEqual(await revPerms(h.base), [], '等待列表要清掉，页面上的提示才会消失');
    const late = await fetch(`${h.base}/${SLUG}/api/permission`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'req-timeout', decision: 'deny' }),
    });
    assert.equal(late.status, 404, '超时之后再点，不能重复回宿主');
    await sleep(60);
    assert.equal(h.replies.length, 1, '一次询问只回宿主一次');
    assert.equal(h.errors.length, 0);
  } finally {
    await h.svc.dispose();
    fs.rmSync(h.dataDir, { recursive: true, force: true });
  }
});

test('超时前点了「允许一次」：只回一次，计时器到点后不再补发拒绝', { timeout: 5000 }, async () => {
  const h = await startHarness({ requestId: 'req-allow', sessionId: 'sess-allow' });
  try {
    const resP = askRequest(h.base);
    assert.ok(await waitPerm(h.base, 'req-allow'));
    const decide = await fetch(`${h.base}/${SLUG}/api/permission`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'req-allow', decision: 'allowOnce' }),
    });
    assert.equal(decide.status, 200);
    const res = await resP;
    assert.equal(res.status, 200);
    const body = await res.text();
    const end = JSON.parse(body.trim().split('\n').pop() || '{}');
    assert.equal(end.done, true);
    assert.deepEqual(h.replies, [{ sessionId: 'sess-allow', requestId: 'req-allow', decision: 'allowOnce' }]);
    // 超过缩短后的超时时间，计时器已经被清掉，不该再补发一次拒绝
    await sleep(220);
    assert.equal(h.replies.length, 1);
    assert.deepEqual(h.replies[0], { sessionId: 'sess-allow', requestId: 'req-allow', decision: 'allowOnce' });
    assert.deepEqual(await revPerms(h.base), []);
    assert.equal(h.errors.length, 0);
  } finally {
    await h.svc.dispose();
    fs.rmSync(h.dataDir, { recursive: true, force: true });
  }
});
