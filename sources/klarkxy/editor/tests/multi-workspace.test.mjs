import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createEditorServer } from '../../../../plugins/klarkxy/editor/miniapp/node/server.mjs';
import { liveSessionPath, liveSessionPathFor } from '../../../../plugins/klarkxy/editor/miniapp/node/storage.mjs';
import { resolveWorkspace } from '../../../../plugins/klarkxy/editor/miniapp/node/fs-browser.mjs';

const logger = { info() {}, warn() {}, error() {}, debug() {} };

async function boot(existingRoot = null, existingDataDir = null) {
  const root = existingRoot ?? await fs.mkdtemp(path.join(os.tmpdir(), 'editor-multi-'));
  const client = path.join(root, 'miniapp', 'client');
  await fs.mkdir(client, { recursive: true });
  await fs.writeFile(path.join(client, 'index.html'), '<!doctype html><title>editor-multi-test</title>');
  const dataDir = existingDataDir ?? path.join(root, 'data');
  const app = createEditorServer({ pluginRoot: root, dataDir, logger });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const address = app.server.address();
  return { root, dataDir, app, base: 'http://127.0.0.1:' + address.port };
}

async function postJson(base, pathname, body) {
  const res = await fetch(base + pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

async function rpcTool(base, name, args = {}) {
  const res = await postJson(base, '/mcp/editor', {
    jsonrpc: '2.0',
    id: Math.floor(Math.random() * 100000),
    method: 'tools/call',
    params: { name, arguments: args },
  });
  return JSON.parse(res.json.result.content[0].text);
}

function connectSse(base, workspaceDir) {
  const query = workspaceDir ? '?workspaceDir=' + encodeURIComponent(workspaceDir) : '';
  return new Promise((resolve, reject) => {
    const events = [];
    const waiters = [];
    let closed = false;
    let buffer = '';

    const req = http.get(base + '/api/events' + query, (res) => {
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buffer += chunk;
        let idx;
        while ((idx = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          let type = 'message';
          let dataLine = '';
          for (const line of frame.split('\n')) {
            if (line.startsWith('event:')) type = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
          }
          if (!dataLine) continue;
          const payload = JSON.parse(dataLine);
          const item = { type, payload, consumed: false };
          events.push(item);
          for (let i = waiters.length - 1; i >= 0; i -= 1) {
            if (waiters[i].type === type) {
              item.consumed = true;
              const waiter = waiters.splice(i, 1)[0];
              waiter.resolve(payload);
              break;
            }
          }
        }
      });
      res.on('end', () => {
        closed = true;
      });
      res.on('close', () => {
        closed = true;
      });

      const handle = {
        events,
        isClosed: () => closed,
        waitFor(type, timeoutMs = 2000) {
          const existing = events.find((e) => e.type === type && !e.consumed);
          if (existing) {
            existing.consumed = true;
            return Promise.resolve(existing.payload);
          }
          return new Promise((resWait, rejWait) => {
            const timer = setTimeout(() => rejWait(new Error('SSE timeout waiting for ' + type)), timeoutMs);
            waiters.push({
              type,
              resolve: (payload) => {
                clearTimeout(timer);
                resWait(payload);
              },
            });
          });
        },
        close() {
          req.destroy();
          res.destroy();
        },
      };

      handle.waitFor('hello').then(() => resolve(handle), reject);
    });
    req.on('error', reject);
  });
}

test('doc-relative asset resolution serves docDir and workspaceDir assets while blocking escapes', async () => {
  const { root, app, base } = await boot();
  try {
    const repo = path.join(root, 'repo');
    const docsDir = path.join(repo, 'docs');
    await fs.mkdir(path.join(docsDir, 'assets'), { recursive: true });
    await fs.mkdir(path.join(repo, 'assets'), { recursive: true });

    const docPath = path.join(docsDir, 'README.zh-CN.md');
    await fs.writeFile(docPath, '# Hello\n\n![margo](assets/margo.png)\n');
    const pngA = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);
    const pngB = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x02]);
    const outsidePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x03]);
    await fs.writeFile(path.join(docsDir, 'assets', 'margo.png'), pngA);
    await fs.writeFile(path.join(docsDir, 'assets', 'step #1.png'), pngA);
    await fs.writeFile(path.join(repo, 'assets', 'logo.png'), pngB);
    await fs.writeFile(path.join(root, 'secret.png'), outsidePng);
    await fs.writeFile(path.join(repo, 'config.json'), '{}');

    const opened = await postJson(base, '/api/doc/open', { path: docPath, workspaceDir: repo });
    assert.equal(opened.json.status, 'OPENED');
    const docId = opened.json.docId;

    // 1. Relative to docDir (docs/assets/margo.png) with query & hash stripped
    const res1 = await fetch(base + `/api/doc/asset?docId=${encodeURIComponent(docId)}&rel=${encodeURIComponent('assets/margo.png?v=1#top')}`);
    assert.equal(res1.status, 200);
    assert.equal(res1.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await res1.arrayBuffer()), pngA);

    // 2. Relative via .. to repo root (../assets/logo.png) allowed inside workspaceDir
    const res2 = await fetch(base + `/api/doc/asset?docId=${encodeURIComponent(docId)}&rel=${encodeURIComponent('../assets/logo.png')}`);
    assert.equal(res2.status, 200);
    assert.deepEqual(Buffer.from(await res2.arrayBuffer()), pngB);

    // 3. Escape outside both docDir and workspaceDir is rejected with 403 OUT_OF_WORKSPACE
    const res3 = await fetch(base + `/api/doc/asset?docId=${encodeURIComponent(docId)}&rel=${encodeURIComponent('../../secret.png')}`);
    assert.equal(res3.status, 403);
    assert.equal((await res3.json()).error, 'OUT_OF_WORKSPACE');

    // 4. Non-image inside workspace returns 415 UNSUPPORTED_ASSET
    const res4 = await fetch(base + `/api/doc/asset?docId=${encodeURIComponent(docId)}&rel=${encodeURIComponent('../config.json')}`);
    assert.equal(res4.status, 415);

    // 5. Missing file inside workspace returns 404 FILE_NOT_FOUND
    const res5 = await fetch(base + `/api/doc/asset?docId=${encodeURIComponent(docId)}&rel=${encodeURIComponent('assets/missing.png')}`);
    assert.equal(res5.status, 404);

    // 6. Unknown docId returns 404 DOC_NOT_FOUND
    const res6 = await fetch(base + '/api/doc/asset?docId=doc_missing&rel=assets/margo.png');
    assert.equal(res6.status, 404);

    // 6b. Filenames containing literal '#' resolve without truncation
    const resHash = await fetch(base + `/api/doc/asset?docId=${encodeURIComponent(docId)}&rel=${encodeURIComponent('assets/step #1.png')}`);
    assert.equal(resHash.status, 200);
    assert.deepEqual(Buffer.from(await resHash.arrayBuffer()), pngA);

    // 6c. Root-relative '/assets/logo.png' resolves against workspaceDir, while '/../secret.png' is blocked
    const resRootRel = await fetch(base + `/api/doc/asset?docId=${encodeURIComponent(docId)}&rel=${encodeURIComponent('/assets/logo.png')}`);
    assert.equal(resRootRel.status, 200);
    assert.deepEqual(Buffer.from(await resRootRel.arrayBuffer()), pngB);
    const resRootEscape = await fetch(base + `/api/doc/asset?docId=${encodeURIComponent(docId)}&rel=${encodeURIComponent('/../secret.png')}`);
    assert.equal(resRootEscape.status, 403);
    assert.equal((await resRootEscape.json()).error, 'OUT_OF_WORKSPACE');

    // 7. Missing file inside a junctioned/symlinked docDir returns 404 FILE_NOT_FOUND (not 403)
    const linkRepo = path.join(root, 'repo-link');
    let linkCreated = false;
    try {
      await fs.symlink(repo, linkRepo, process.platform === 'win32' ? 'junction' : 'dir');
      linkCreated = true;
    } catch {
      linkCreated = false;
    }
    if (linkCreated) {
      const linkDocPath = path.join(linkRepo, 'docs', 'README.zh-CN.md');
      const openedLink = await postJson(base, '/api/doc/open', { path: linkDocPath, workspaceDir: linkRepo });
      assert.equal(openedLink.json.status, 'OPENED');
      const res7 = await fetch(
        base + `/api/doc/asset?docId=${encodeURIComponent(openedLink.json.docId)}&rel=${encodeURIComponent('assets/missing-via-link.png')}`,
      );
      assert.equal(res7.status, 404);
      assert.equal((await res7.json()).error, 'FILE_NOT_FOUND');
    }
  } finally {
    await app.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('multi-workspace SSE isolation, no cross-workspace leakage, RECENT restore and AUTO default priority', async () => {
  const { root, dataDir, app, base } = await boot();
  let app2 = null;
  const wsA = path.join(root, 'ws-a');
  const wsB = path.join(root, 'ws-b');
  const wsAuto1 = path.join(root, 'ws-auto-1');
  const wsAuto2 = path.join(root, 'ws-auto-2');
  const wsAuto3 = path.join(root, 'ws-auto-3');
  const wsAuto4 = path.join(root, 'ws-auto-4');
  const wsAutoSingle = path.join(root, 'ws-auto-single');
  const wsAutoMany = path.join(root, 'ws-auto-many');

  try {
    await fs.mkdir(wsA, { recursive: true });
    await fs.mkdir(wsB, { recursive: true });
    const docA = path.join(wsA, 'alpha.md');
    const docB = path.join(wsB, 'beta.md');
    await fs.writeFile(docA, '# Alpha\n\nBody A.\n');
    await fs.writeFile(docB, '# Beta\n\nBody B.\n');

    // Connect two SSE streams for wsA and wsB simultaneously
    const sseA = await connectSse(base, wsA);
    const sseB = await connectSse(base, wsB);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(sseA.isClosed(), false, 'connecting workspace B must not close workspace A SSE');
    assert.equal(sseB.isClosed(), false);

    // Open docA in wsA
    const openA = await postJson(base, '/api/doc/open', { path: docA, workspaceDir: wsA });
    assert.equal(openA.json.status, 'OPENED');
    assert.ok(openA.json.workspaceDir);

    // Querying current for wsA returns OPEN; querying for wsB (which has beta.md as single md) NEVER leaks wsA's doc
    const curA = await (await fetch(base + '/api/doc/current?workspaceDir=' + encodeURIComponent(wsA))).json();
    assert.equal(curA.status, 'OPEN');
    assert.equal(curA.docId, openA.json.docId);

    const curB = await (await fetch(base + '/api/doc/current?workspaceDir=' + encodeURIComponent(wsB))).json();
    assert.equal(curB.status, 'AUTO');
    assert.equal(path.basename(curB.docPath), 'beta.md');
    assert.notEqual(curB.docPath, docA);

    // Open docB in wsB and mirror edited content to both to verify isolated state + dispose flush
    const openB = await postJson(base, '/api/doc/open', { path: docB, workspaceDir: wsB });
    assert.equal(openB.json.status, 'OPENED');

    await postJson(base, '/api/doc/mirror', {
      workspaceDir: wsA,
      docId: openA.json.docId,
      blocks: [
        { bnId: 'a1', type: 'heading', level: 1, markdown: '# Alpha' },
        { bnId: 'a2', type: 'paragraph', level: 0, markdown: 'Edited A.' },
      ],
      documentMarkdown: '# Alpha\n\nEdited A.\n',
      edited: true,
    });
    await postJson(base, '/api/doc/mirror', {
      workspaceDir: wsB,
      docId: openB.json.docId,
      blocks: [
        { bnId: 'b1', type: 'heading', level: 1, markdown: '# Beta' },
        { bnId: 'b2', type: 'paragraph', level: 0, markdown: 'Edited B.' },
      ],
      documentMarkdown: '# Beta\n\nEdited B.\n',
      edited: true,
    });

    // AUTO priority order tests
    // 1. README.zh-CN.md > README.md > docs/README.zh-CN.md > docs/README.md
    await fs.mkdir(path.join(wsAuto1, 'docs'), { recursive: true });
    await fs.writeFile(path.join(wsAuto1, 'README.zh-CN.md'), '# zh\n');
    await fs.writeFile(path.join(wsAuto1, 'README.md'), '# en\n');
    await fs.writeFile(path.join(wsAuto1, 'docs', 'README.zh-CN.md'), '# docs zh\n');
    const auto1 = await (await fetch(base + '/api/doc/current?workspaceDir=' + encodeURIComponent(wsAuto1))).json();
    assert.equal(auto1.status, 'AUTO');
    assert.equal(path.basename(auto1.docPath), 'README.zh-CN.md');

    // 2. README.md > docs/README.zh-CN.md
    await fs.mkdir(path.join(wsAuto2, 'docs'), { recursive: true });
    await fs.writeFile(path.join(wsAuto2, 'README.md'), '# en\n');
    await fs.writeFile(path.join(wsAuto2, 'docs', 'README.zh-CN.md'), '# docs zh\n');
    const auto2 = await (await fetch(base + '/api/doc/current?workspaceDir=' + encodeURIComponent(wsAuto2))).json();
    assert.equal(auto2.status, 'AUTO');
    assert.equal(path.basename(auto2.docPath), 'README.md');

    // 3. docs/README.zh-CN.md > docs/README.md
    await fs.mkdir(path.join(wsAuto3, 'docs'), { recursive: true });
    await fs.writeFile(path.join(wsAuto3, 'docs', 'README.zh-CN.md'), '# docs zh\n');
    await fs.writeFile(path.join(wsAuto3, 'docs', 'README.md'), '# docs en\n');
    const auto3 = await (await fetch(base + '/api/doc/current?workspaceDir=' + encodeURIComponent(wsAuto3))).json();
    assert.equal(auto3.status, 'AUTO');
    assert.ok(auto3.docPath.endsWith(path.join('docs', 'README.zh-CN.md')));

    // 4. docs/README.md > other files
    await fs.mkdir(path.join(wsAuto4, 'docs'), { recursive: true });
    await fs.writeFile(path.join(wsAuto4, 'docs', 'README.md'), '# docs en\n');
    await fs.writeFile(path.join(wsAuto4, 'other.md'), '# other\n');
    const auto4 = await (await fetch(base + '/api/doc/current?workspaceDir=' + encodeURIComponent(wsAuto4))).json();
    assert.equal(auto4.status, 'AUTO');
    assert.ok(auto4.docPath.endsWith(path.join('docs', 'README.md')));

    // 5. Single .md file anywhere in workspace
    await fs.mkdir(path.join(wsAutoSingle, 'notes'), { recursive: true });
    await fs.writeFile(path.join(wsAutoSingle, 'notes', 'only.md'), '# only\n');
    const autoSingle = await (await fetch(base + '/api/doc/current?workspaceDir=' + encodeURIComponent(wsAutoSingle))).json();
    assert.equal(autoSingle.status, 'AUTO');
    assert.ok(autoSingle.docPath.endsWith(path.join('notes', 'only.md')));

    // 6. Multiple non-README .md files -> NO_DOCUMENT
    await fs.mkdir(wsAutoMany, { recursive: true });
    await fs.writeFile(path.join(wsAutoMany, 'one.md'), '# 1\n');
    await fs.writeFile(path.join(wsAutoMany, 'two.md'), '# 2\n');
    const autoMany = await (await fetch(base + '/api/doc/current?workspaceDir=' + encodeURIComponent(wsAutoMany))).json();
    assert.equal(autoMany.status, 'NO_DOCUMENT');

    // Dispose first server: must flush BOTH workspaces and complete well within 2s
    sseA.close();
    sseB.close();
    const startDispose = Date.now();
    await app.dispose();
    assert.ok(Date.now() - startDispose < 2000, 'dispose must finish within 2s');
    assert.equal(await fs.readFile(docA, 'utf8'), '# Alpha\n\nEdited A.\n');
    assert.equal(await fs.readFile(docB, 'utf8'), '# Beta\n\nEdited B.\n');

    // Restart server with same dataDir: wsA and wsB must restore as RECENT from workspace-recent.json
    const restarted = await boot(root, dataDir);
    app2 = restarted.app;
    const recA = await (await fetch(restarted.base + '/api/doc/current?workspaceDir=' + encodeURIComponent(wsA))).json();
    assert.equal(recA.status, 'RECENT');
    assert.equal(recA.docPath, docA);

    const recB = await (await fetch(restarted.base + '/api/doc/current?workspaceDir=' + encodeURIComponent(wsB))).json();
    assert.equal(recB.status, 'RECENT');
    assert.equal(recB.docPath, docB);

    // If recorded recent file is deleted, falls back to NO_DOCUMENT
    await fs.rm(docA);
    const afterDelete = await (await fetch(restarted.base + '/api/doc/current?workspaceDir=' + encodeURIComponent(wsA))).json();
    assert.equal(afterDelete.status, 'NO_DOCUMENT');
  } finally {
    if (app2) await app2.dispose();
    await app.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('per-workspace live-sessions files are written without overwriting each other', async () => {
  const prevHome = process.env.HOME;
  const prevProfile = process.env.USERPROFILE;
  const fakeHome = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-live-home-'));
  process.env.HOME = fakeHome;
  process.env.USERPROFILE = fakeHome;

  const { root, app, base } = await boot();
  try {
    const wsA = path.join(root, 'ws-live-a');
    const wsB = path.join(root, 'ws-live-b');
    await fs.mkdir(wsA, { recursive: true });
    await fs.mkdir(wsB, { recursive: true });
    const docA = path.join(wsA, 'a.md');
    const docB = path.join(wsB, 'b.md');
    await fs.writeFile(docA, '# A\n');
    await fs.writeFile(docB, '# B\n');

    const sseA = await connectSse(base, wsA);
    const sseB = await connectSse(base, wsB);

    const openA = await postJson(base, '/api/doc/open', { path: docA, workspaceDir: wsA });
    const openB = await postJson(base, '/api/doc/open', { path: docB, workspaceDir: wsB });

    const { key: keyA } = await resolveWorkspace(wsA);
    const { key: keyB } = await resolveWorkspace(wsB);

    const liveA = JSON.parse(await fs.readFile(liveSessionPathFor(keyA), 'utf8'));
    const liveB = JSON.parse(await fs.readFile(liveSessionPathFor(keyB), 'utf8'));
    const legacy = JSON.parse(await fs.readFile(liveSessionPath(), 'utf8'));

    assert.equal(liveA.docId, openA.json.docId);
    assert.equal(liveA.editorConnected, true);
    assert.equal(liveB.docId, openB.json.docId);
    assert.equal(liveB.editorConnected, true);
    assert.equal(legacy.docId, openB.json.docId);

    sseA.close();
    sseB.close();
  } finally {
    await app.dispose();
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(fakeHome, { recursive: true, force: true });
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    if (prevProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevProfile;
  }
});

test('multi-workspace MCP routing for doc_status, doc_open, doc_read, doc_replace, and doc_undo', async () => {
  const { root, app, base } = await boot();
  const wsA = path.join(root, 'mcp-a');
  const wsB = path.join(root, 'mcp-b');
  const wsC = path.join(root, 'mcp-c');

  try {
    await fs.mkdir(wsA, { recursive: true });
    await fs.mkdir(wsB, { recursive: true });
    await fs.mkdir(wsC, { recursive: true });
    const docA = path.join(wsA, 'a.md');
    const docB = path.join(wsB, 'b.md');
    const docC = path.join(wsC, 'c.md');
    await fs.writeFile(docA, '# A\n\nAlpha line.\n');
    await fs.writeFile(docB, '# B\n\nBeta line.\n');
    await fs.writeFile(docC, '# C\n\nGamma line.\n');

    const sseA = await connectSse(base, wsA);
    const sseB = await connectSse(base, wsB);

    // 1. doc_open routes to workspace A's SSE with workspaceDir in payload
    const waitOpenA = sseA.waitFor('doc-open');
    const mcpOpenA = rpcTool(base, 'doc_open', { path: 'a.md', workspaceDir: wsA });
    const openEvtA = await waitOpenA;
    assert.equal(openEvtA.request.workspaceDir, wsA);
    assert.equal(path.resolve(openEvtA.request.path), path.resolve(docA));

    // Simulate frontend opening docA and sending open-ack
    const openedA = await postJson(base, '/api/doc/open', { path: openEvtA.request.path, workspaceDir: wsA });
    await postJson(base, '/api/doc/mirror', {
      workspaceDir: wsA,
      docId: openedA.json.docId,
      blocks: [
        { bnId: 'a1', type: 'heading', level: 1, markdown: '# A' },
        { bnId: 'a2', type: 'paragraph', level: 0, markdown: 'Alpha line.' },
      ],
      documentMarkdown: '# A\n\nAlpha line.\n',
    });
    const ackOpenA = await postJson(base, '/api/doc/open-ack', {
      workspaceDir: wsA,
      requestId: openEvtA.request.requestId,
      status: 'OPENED',
      docId: openedA.json.docId,
    });
    assert.equal(ackOpenA.status, 200);
    assert.equal((await mcpOpenA).status, 'OPENED');

    // Open docB in workspace B
    const openedB = await postJson(base, '/api/doc/open', { path: docB, workspaceDir: wsB });
    await postJson(base, '/api/doc/mirror', {
      workspaceDir: wsB,
      docId: openedB.json.docId,
      blocks: [
        { bnId: 'b1', type: 'heading', level: 1, markdown: '# B' },
        { bnId: 'b2', type: 'paragraph', level: 0, markdown: 'Beta line.' },
      ],
      documentMarkdown: '# B\n\nBeta line.\n',
    });

    // 2. doc_status routes accurately and never leaks across workspaces
    const statusA = await rpcTool(base, 'doc_status', { workspaceDir: wsA });
    assert.equal(statusA.status, 'OPEN');
    assert.equal(statusA.docId, openedA.json.docId);

    const statusB = await rpcTool(base, 'doc_status', { workspaceDir: wsB });
    assert.equal(statusB.status, 'OPEN');
    assert.equal(statusB.docId, openedB.json.docId);

    // Workspace C is not open: returns NO_DOCUMENT + wsC's workspaceFiles, never A or B
    const statusC = await rpcTool(base, 'doc_status', { workspaceDir: wsC });
    assert.equal(statusC.status, 'NO_DOCUMENT');
    assert.equal(statusC.docId, null);
    assert.deepEqual(statusC.workspaceFiles, ['c.md']);

    // doc_open for wsC (no connected SSE) returns EDITOR_CLOSED, does NOT hijack wsA or wsB
    const openC = await rpcTool(base, 'doc_open', { path: 'c.md', workspaceDir: wsC });
    assert.equal(openC.status, 'EDITOR_CLOSED');

    // 3. doc_read routes by exact docId first, then workspaceDir
    const readByDocIdA = await rpcTool(base, 'doc_read', { docId: openedA.json.docId, blockIds: ['b2'] });
    assert.equal(readByDocIdA.status, 'OK');
    assert.equal(readByDocIdA.blocks[0].markdown, 'Alpha line.');

    const readByWsB = await rpcTool(base, 'doc_read', { workspaceDir: wsB, blockIds: ['b2'] });
    assert.equal(readByWsB.status, 'OK');
    assert.equal(readByWsB.blocks[0].markdown, 'Beta line.');

    // Unknown docId returns NO_DOCUMENT (never falls back to another workspace)
    const readMissing = await rpcTool(base, 'doc_read', { docId: 'doc_nonexistent' });
    assert.equal(readMissing.status, 'NO_DOCUMENT');

    // 4. doc_replace with docId routes patch ONLY to workspace A's SSE (even though wsB was active later)
    const waitPatchA = sseA.waitFor('patch');
    const replaceA = rpcTool(base, 'doc_replace', {
      docId: openedA.json.docId,
      blockId: 'b2',
      markdown: 'Alpha updated.',
      baseRev: 1,
    });
    const patchEvtA = await waitPatchA;
    assert.equal(patchEvtA.patch.kind, 'replace');
    assert.equal(patchEvtA.patch.markdown, 'Alpha updated.');
    assert.equal(sseB.events.some((e) => e.type === 'patch'), false, 'workspace B must not receive workspace A patch');

    // Acknowledge patch WITHOUT passing workspaceDir (must route by patchId)
    const ackPatch = await postJson(base, '/api/doc/patch-ack', {
      patchId: patchEvtA.patch.patchId,
      status: 'APPLIED',
      blocks: [
        { bnId: 'a1', type: 'heading', level: 1, markdown: '# A' },
        { bnId: 'a2', type: 'paragraph', level: 0, markdown: 'Alpha updated.' },
      ],
    });
    assert.equal(ackPatch.status, 200);
    const replaceRes = await replaceA;
    assert.equal(replaceRes.status, 'APPLIED');

    // Verify wsA updated and wsB untouched
    const readAfterA = await rpcTool(base, 'doc_read', { workspaceDir: wsA });
    assert.equal(readAfterA.blocks[1].markdown, 'Alpha updated.');
    const readAfterB = await rpcTool(base, 'doc_read', { workspaceDir: wsB, blockIds: ['b2'] });
    assert.equal(readAfterB.blocks[0].markdown, 'Beta line.');

    // 5. doc_undo routes to workspace A by patchId (even without workspaceDir/docId)
    const waitUndoA = sseA.waitFor('patch');
    const undoA = rpcTool(base, 'doc_undo', { patchId: replaceRes.patchId });
    const undoEvtA = await waitUndoA;
    assert.equal(undoEvtA.patch.kind, 'restore-window');
    assert.deepEqual(undoEvtA.patch.blocks, ['Alpha line.']);
    const ackUndo = await postJson(base, '/api/doc/patch-ack', {
      patchId: undoEvtA.patch.patchId,
      status: 'APPLIED',
      blocks: [
        { bnId: 'a1', type: 'heading', level: 1, markdown: '# A' },
        { bnId: 'a2', type: 'paragraph', level: 0, markdown: 'Alpha line.' },
      ],
    });
    assert.equal(ackUndo.status, 200);
    assert.equal((await undoA).status, 'APPLIED');

    const readRevertedA = await rpcTool(base, 'doc_read', { workspaceDir: wsA });
    assert.equal(readRevertedA.blocks[1].markdown, 'Alpha line.');

    sseA.close();
    sseB.close();
  } finally {
    await app.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('doc_insert returns NO_DOCUMENT when connected without an open doc, and doc_open fallback to __default__ keeps SSE and state aligned', async () => {
  const { root, app, base } = await boot();
  const ws = path.join(root, 'legacy-ws');
  try {
    await fs.mkdir(ws, { recursive: true });
    const docFile = path.join(ws, 'draft.md');
    await fs.writeFile(docFile, '# Draft\n\nBody.\n');

    // Connect an empty __default__ SSE stream (no workspaceDir)
    const sseDefault = await connectSse(base, '');

    // doc_insert while connected with no open doc must return NO_DOCUMENT and emit no patch event
    const insertNoDoc = await rpcTool(base, 'doc_insert', { markdown: 'orphan' });
    assert.equal(insertNoDoc.status, 'NO_DOCUMENT');
    assert.equal(sseDefault.events.some((e) => e.type === 'patch'), false);

    // doc_open with workspaceDir falls back to empty __default__ SSE, resolving target against ws
    // while omitting workspaceDir in the doc-open payload so /api/doc/open stays in __default__
    const waitOpen = sseDefault.waitFor('doc-open');
    const mcpOpen = rpcTool(base, 'doc_open', { path: 'draft.md', workspaceDir: ws });
    const openEvt = await waitOpen;
    assert.equal(path.resolve(openEvt.request.path), path.resolve(docFile));
    assert.equal(openEvt.request.workspaceDir, undefined);

    const opened = await postJson(base, '/api/doc/open', {
      path: openEvt.request.path,
      workspaceDir: openEvt.request.workspaceDir,
    });
    assert.equal(opened.json.status, 'OPENED');
    await postJson(base, '/api/doc/mirror', {
      docId: opened.json.docId,
      blocks: [
        { bnId: 'd1', type: 'heading', level: 1, markdown: '# Draft' },
        { bnId: 'd2', type: 'paragraph', level: 0, markdown: 'Body.' },
      ],
      documentMarkdown: '# Draft\n\nBody.\n',
    });
    await postJson(base, '/api/doc/open-ack', {
      requestId: openEvt.request.requestId,
      status: 'OPENED',
      docId: opened.json.docId,
    });
    assert.equal((await mcpOpen).status, 'OPENED');

    // Subsequent doc_insert reaches the same __default__ SSE stream without split-brain
    const waitPatch = sseDefault.waitFor('patch');
    const insertOk = rpcTool(base, 'doc_insert', { docId: opened.json.docId, markdown: 'Appended.', position: 'end' });
    const patchEvt = await waitPatch;
    await postJson(base, '/api/doc/patch-ack', {
      patchId: patchEvt.patch.patchId,
      status: 'APPLIED',
      blocks: [
        { bnId: 'd1', type: 'heading', level: 1, markdown: '# Draft' },
        { bnId: 'd2', type: 'paragraph', level: 0, markdown: 'Body.' },
        { bnId: 'd3', type: 'paragraph', level: 0, markdown: 'Appended.' },
      ],
    });
    assert.equal((await insertOk).status, 'APPLIED');

    sseDefault.close();
  } finally {
    await app.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});
