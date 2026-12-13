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
