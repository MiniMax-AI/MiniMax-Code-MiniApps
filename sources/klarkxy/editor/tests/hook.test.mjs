import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOK = fileURLToPath(new URL('../../../../plugins/klarkxy/editor/hooks/sync-turn.mjs', import.meta.url));

function runHook(home, data, input) {
  return execFileSync(process.execPath, [HOOK], {
    input: JSON.stringify(input),
    env: { ...process.env, USERPROFILE: home, HOME: home, MINIMAX_PLUGIN_DATA: data },
    encoding: 'utf8',
  });
}

test('hook emits an initial snapshot, then only changed blocks', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-hook-'));
  const data = path.join(home, 'plugin-data');
  const liveDir = path.join(home, '.minimax-editor');
  await fs.mkdir(liveDir, { recursive: true });
  const liveFile = path.join(liveDir, 'live-session.json');

  const live = (over = {}) => ({
    schema: 'minimax-editor-live/v1',
    updatedAt: Date.now(),
    editorConnected: true,
    docId: 'doc_test',
    docPath: '/tmp/draft.md',
    rev: 3,
    activeBlockId: 'b2',
    blocks: [
      { id: 'b1', type: 'heading', level: 1, hash: 'h1', markdown: '# 标题' },
      { id: 'b2', type: 'paragraph', level: 0, hash: 'h2', markdown: '第一段。' },
    ],
    ...over,
  });

  await fs.writeFile(liveFile, JSON.stringify(live()));
  const first = runHook(home, data, { session_id: 's1', cwd: home });
  assert.match(first, /sync_type: initial_snapshot/);
  assert.match(first, /\[b1\] # 标题/);

  const second = runHook(home, data, { session_id: 's1', cwd: home });
  assert.match(second, /changes_since_last_turn: none/);

  await fs.writeFile(liveFile, JSON.stringify(live({
    rev: 4,
    blocks: [
      { id: 'b1', type: 'heading', level: 1, hash: 'h1', markdown: '# 标题' },
      { id: 'b2', type: 'paragraph', level: 0, hash: 'h3', markdown: '第一段，改过。' },
    ],
  })));
  const third = runHook(home, data, { session_id: 's1', cwd: home });
  assert.match(third, /\[b2 \|MODIFIED\] 第一段，改过。/);

  await fs.writeFile(liveFile, JSON.stringify(live({ updatedAt: Date.now() - 60000 })));
  const stale = runHook(home, data, { session_id: 's1', cwd: home });
  assert.equal(stale, '');

  await fs.rm(home, { recursive: true, force: true });
});

test('hook skips a live document that belongs to another workspace', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-hook-ws-'));
  const data = path.join(home, 'plugin-data');
  const liveDir = path.join(home, '.minimax-editor');
  await fs.mkdir(liveDir, { recursive: true });
  const liveFile = path.join(liveDir, 'live-session.json');
  const mine = path.join(home, 'mine');
  const other = path.join(home, 'other');
  await fs.mkdir(mine, { recursive: true });
  await fs.mkdir(other, { recursive: true });

  const live = {
    schema: 'minimax-editor-live/v1',
    updatedAt: Date.now(),
    editorConnected: true,
    docId: 'doc_ws',
    docPath: path.join(other, 'draft.md'),
    workspaceDir: other,
    rev: 1,
    activeBlockId: 'b1',
    blocks: [{ id: 'b1', type: 'paragraph', level: 0, hash: 'h', markdown: '外项目。' }],
  };
  await fs.writeFile(liveFile, JSON.stringify(live));
  assert.equal(runHook(home, data, { session_id: 'ws1', cwd: mine }), '', 'another workspace stays out');

  live.workspaceDir = mine;
  await fs.writeFile(liveFile, JSON.stringify(live));
  const same = runHook(home, data, { session_id: 'ws2', cwd: mine });
  assert.match(same, /<editor-live-context>/);

  await fs.rm(home, { recursive: true, force: true });
});

test('hook scans live-sessions/*.json and picks the best matching workspace for cwd', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-hook-multi-'));
  const data = path.join(home, 'plugin-data');
  const sessionsDir = path.join(home, '.minimax-editor', 'live-sessions');
  await fs.mkdir(sessionsDir, { recursive: true });

  const wsA = path.join(home, 'repo-a');
  const wsANested = path.join(wsA, 'packages', 'app');
  const wsB = path.join(home, 'repo-b');
  await fs.mkdir(wsANested, { recursive: true });
  await fs.mkdir(wsB, { recursive: true });

  const now = Date.now();
  const makeLive = (over) => ({
    schema: 'minimax-editor-live/v1',
    updatedAt: now,
    editorConnected: true,
    rev: 1,
    activeBlockId: 'b1',
    ...over,
  });

  // Workspace A root doc
  await fs.writeFile(
    path.join(sessionsDir, 'a-root.json'),
    JSON.stringify(makeLive({
      docId: 'doc_a_root',
      docPath: path.join(wsA, 'README.md'),
      workspaceDir: wsA,
      updatedAt: now - 2000,
      blocks: [{ id: 'b1', type: 'paragraph', level: 0, hash: 'h-a', markdown: 'Workspace A root doc.' }],
    })),
  );
  // Workspace A nested package doc (more specific than wsA)
  await fs.writeFile(
    path.join(sessionsDir, 'a-nested.json'),
    JSON.stringify(makeLive({
      docId: 'doc_a_nested',
      docPath: path.join(wsANested, 'GUIDE.md'),
      workspaceDir: wsANested,
      updatedAt: now - 3000,
      blocks: [{ id: 'b1', type: 'paragraph', level: 0, hash: 'h-an', markdown: 'Workspace A nested doc.' }],
    })),
  );
  // Workspace B doc (newer, also written to legacy live-session.json)
  const liveB = makeLive({
    docId: 'doc_b',
    docPath: path.join(wsB, 'NOTES.md'),
    workspaceDir: wsB,
    updatedAt: now,
    blocks: [{ id: 'b1', type: 'paragraph', level: 0, hash: 'h-b', markdown: 'Workspace B doc.' }],
  });
  await fs.writeFile(path.join(sessionsDir, 'b.json'), JSON.stringify(liveB));
  await fs.writeFile(path.join(home, '.minimax-editor', 'live-session.json'), JSON.stringify(liveB));

  // Disconnected and stale entries for wsA must be ignored
  await fs.writeFile(
    path.join(sessionsDir, 'a-disconnected.json'),
    JSON.stringify(makeLive({
      docId: 'doc_a_disc',
      docPath: path.join(wsANested, 'DEAD.md'),
      workspaceDir: wsANested,
      editorConnected: false,
      updatedAt: now + 5000,
      blocks: [{ id: 'b1', type: 'paragraph', level: 0, hash: 'h-d', markdown: 'Disconnected.' }],
    })),
  );
  await fs.writeFile(
    path.join(sessionsDir, 'a-stale.json'),
    JSON.stringify(makeLive({
      docId: 'doc_a_stale',
      docPath: path.join(wsANested, 'STALE.md'),
      workspaceDir: wsANested,
      updatedAt: now - 60000,
      blocks: [{ id: 'b1', type: 'paragraph', level: 0, hash: 'h-s', markdown: 'Stale.' }],
    })),
  );

  // cwd inside wsA/packages/app matches the most specific workspace (wsANested)
  const nestedSrc = path.join(wsANested, 'src');
  await fs.mkdir(nestedSrc, { recursive: true });
  const outNested = runHook(home, data, { session_id: 'multi-nested', cwd: nestedSrc });
  assert.match(outNested, /doc_id: doc_a_nested/);
  assert.match(outNested, /Workspace A nested doc\./);

  // cwd at wsA root matches wsA root (exact match) rather than wsB or wsANested
  const outRoot = runHook(home, data, { session_id: 'multi-root', cwd: wsA });
  assert.match(outRoot, /doc_id: doc_a_root/);
  assert.match(outRoot, /Workspace A root doc\./);

  // cwd in wsB matches wsB
  const outB = runHook(home, data, { session_id: 'multi-b', cwd: wsB });
  assert.match(outB, /doc_id: doc_b/);
  assert.match(outB, /Workspace B doc\./);

  // Tie-break by latest updatedAt for same workspaceDir
  await fs.writeFile(
    path.join(sessionsDir, 'b-newer.json'),
    JSON.stringify(makeLive({
      docId: 'doc_b_newer',
      docPath: path.join(wsB, 'LATEST.md'),
      workspaceDir: wsB,
      updatedAt: now + 1000,
      blocks: [{ id: 'b1', type: 'paragraph', level: 0, hash: 'h-bn', markdown: 'Workspace B latest.' }],
    })),
  );
  const outBNewer = runHook(home, data, { session_id: 'multi-b-tie', cwd: wsB });
  assert.match(outBNewer, /doc_id: doc_b_newer/);

  // Stale legacy live-session.json must NOT override disconnected workspace mirror once live-sessions/*.json exists
  await fs.writeFile(
    path.join(sessionsDir, 'b.json'),
    JSON.stringify(makeLive({ ...liveB, editorConnected: false, updatedAt: now + 2000 })),
  );
  await fs.writeFile(
    path.join(sessionsDir, 'b-newer.json'),
    JSON.stringify(makeLive({ ...liveB, docId: 'doc_b_newer', editorConnected: false, updatedAt: now + 2000 })),
  );
  await fs.writeFile(
    path.join(home, '.minimax-editor', 'live-session.json'),
    JSON.stringify(makeLive({ ...liveB, docId: 'doc_b_legacy', editorConnected: true, updatedAt: now + 3000 })),
  );
  assert.equal(runHook(home, data, { session_id: 'multi-b-closed', cwd: wsB }), '');

  await fs.rm(home, { recursive: true, force: true });
});
