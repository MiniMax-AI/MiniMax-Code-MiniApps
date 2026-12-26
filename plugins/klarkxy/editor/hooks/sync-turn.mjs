#!/usr/bin/env node
// @ts-check
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LIVE_DIR = path.join(os.homedir(), '.minimax-editor', 'live-sessions');
const LIVE_FILE = path.join(os.homedir(), '.minimax-editor', 'live-session.json');
const HEARTBEAT_TTL_MS = 35000;
const CHAR_BUDGET = 4000;

function getHookDataDir() {
  for (const dir of [process.env.MINIMAX_PLUGIN_DATA, process.env.PLUGIN_DATA, process.env.CLAUDE_PLUGIN_DATA]) {
    if (!dir) continue;
    try {
      fs.mkdirSync(path.join(dir, 'watermarks'), { recursive: true, mode: 0o700 });
      return dir;
    } catch {
      // try the next candidate
    }
  }
  const fallback = path.join(os.homedir(), '.minimax-editor', 'hook-watermarks');
  fs.mkdirSync(path.join(fallback, 'watermarks'), { recursive: true, mode: 0o700 });
  return fallback;
}

function writeWatermarkAtomic(filePath, data) {
  const tmp = filePath + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

async function readStdinJson() {
  if (process.stdin.isTTY) return {};
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

function formatSyncContext(live, prev) {
  const blocks = Array.isArray(live.blocks) ? live.blocks : [];
  const cursorBlock = blocks.find((b) => b.id === live.activeBlockId) || blocks.at(-1);
  const cursorPreview = cursorBlock ? String(cursorBlock.markdown || '').replace(/\s+/g, ' ').slice(0, 60) : '(empty document)';

  const header = [
    '<editor-live-context>',
    'active_doc: ' + live.docPath,
    'doc_id: ' + live.docId + ' | rev:' + live.rev + ' | total_blocks: ' + blocks.length,
    'cursor_block: ' + (live.activeBlockId || 'NONE') + ' | preview: "' + cursorPreview + '"',
  ];
  if (live.selection && live.selection.text) {
    header.push('selected_text (' + live.selection.blockId + '): "' + String(live.selection.text).slice(0, 300) + '"');
  }

  if (!prev || prev.docId !== live.docId || !prev.hashes) {
    const lines = header.concat(['sync_type: initial_snapshot', 'blocks:']);
    let used = lines.join('\n').length;
    let truncated = false;
    for (const b of blocks) {
      const entry = '[' + b.id + '] ' + b.markdown;
      if (used + entry.length > CHAR_BUDGET && b.id !== live.activeBlockId) {
        truncated = true;
        if (b.type === 'heading') {
          lines.push('[' + b.id + '] ' + String(b.markdown).slice(0, 80));
          used += 90;
        }
        continue;
      }
      lines.push(entry);
      used += entry.length + 1;
    }
    if (truncated) lines.push('(some long non-heading blocks were omitted; call doc_read with short ids when needed)');
    lines.push('</editor-live-context>');
    return lines.join('\n');
  }

  const prevHashes = prev.hashes;
  const curIds = new Set(blocks.map((b) => b.id));
  const addedOrModified = blocks.filter((b) => prevHashes[b.id] !== b.hash);
  const deletedIds = Object.keys(prevHashes).filter((id) => !curIds.has(id));
  if (addedOrModified.length === 0 && deletedIds.length === 0) {
    header.push('changes_since_last_turn: none');
    header.push('</editor-live-context>');
    return header.join('\n');
  }

  const lines = header.concat(['changes_since_last_turn: +' + addedOrModified.length + ' modified, -' + deletedIds.length + ' deleted']);
  if (deletedIds.length > 0) lines.push('deleted_blocks: ' + deletedIds.join(', '));
  let used = lines.join('\n').length;
  let overflow = 0;
  for (const b of addedOrModified) {
    const tag = prevHashes[b.id] ? 'MODIFIED' : 'ADDED';
    const entry = '[' + b.id + ' |' + tag + '] ' + b.markdown;
    if (used + entry.length > CHAR_BUDGET) {
      overflow += 1;
      continue;
    }
    lines.push(entry);
    used += entry.length + 1;
  }
  if (overflow > 0) {
    const omitted = addedOrModified.slice(-overflow).map((b) => b.id).join(', ');
    lines.push('(另有 ' + overflow + ' 个变更块超出长度预算：' + omitted + '，请调 doc_read 读取)');
  }
  lines.push('</editor-live-context>');
  return lines.join('\n');
}

function normPath(value) {
  const abs = path.resolve(String(value));
  let real = abs;
  try {
    real = fs.realpathSync(abs);
  } catch {
    real = abs;
  }
  const trimmed = real.replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed;
}

function sameTree(a, b) {
  const one = normPath(a);
  const two = normPath(b);
  return one === two || one.startsWith(two + path.sep) || two.startsWith(one + path.sep);
}

function loadLiveCandidates() {
  const files = [];
  if (fs.existsSync(LIVE_DIR)) {
    try {
      for (const name of fs.readdirSync(LIVE_DIR)) {
        if (name.endsWith('.json')) files.push(path.join(LIVE_DIR, name));
      }
    } catch {
      // ignore unreadable directory
    }
  }
  // Only fall back to legacy single-file mirror when no per-workspace mirrors exist.
  if (!files.length && fs.existsSync(LIVE_FILE)) files.push(LIVE_FILE);

  const now = Date.now();
  const candidates = [];
  for (const file of files) {
    try {
      const live = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!live || typeof live !== 'object') continue;
      if (live.editorConnected !== true) continue;
      if (typeof live.updatedAt !== 'number' || now - live.updatedAt > HEARTBEAT_TTL_MS) continue;
      if (!live.docId && !live.docPath) continue;
      candidates.push(live);
    } catch {
      // ignore broken or transiently unreadable file
    }
  }
  return candidates;
}

function pickBestLive(candidates, cwd) {
  const trimmedCwd = String(cwd ?? '').trim();
  if (!trimmedCwd) {
    if (!candidates.length) return null;
    return [...candidates].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  }

  const normCwd = normPath(trimmedCwd);
  const scored = [];
  for (const live of candidates) {
    const workspace = String(live.workspaceDir ?? '').trim();
    if (workspace) {
      if (!sameTree(trimmedCwd, workspace)) continue;
      const normWs = normPath(workspace);
      const isExact = normCwd === normWs ? 1 : 0;
      const cwdInsideWs = isExact || normCwd.startsWith(normWs + path.sep) ? 1 : 0;
      scored.push({
        live,
        hasWorkspace: 1,
        isExact,
        cwdInsideWs,
        wsLen: normWs.length,
        updatedAt: live.updatedAt,
      });
    } else {
      scored.push({
        live,
        hasWorkspace: 0,
        isExact: 0,
        cwdInsideWs: 0,
        wsLen: 0,
        updatedAt: live.updatedAt,
      });
    }
  }

  if (!scored.length) return null;
  scored.sort((a, b) =>
    (b.hasWorkspace - a.hasWorkspace) ||
    (b.isExact - a.isExact) ||
    (b.cwdInsideWs - a.cwdInsideWs) ||
    (b.wsLen - a.wsLen) ||
    (b.updatedAt - a.updatedAt),
  );
  return scored[0].live;
}

async function main() {
  let output = '';
  try {
    const input = await readStdinJson();
    const candidates = loadLiveCandidates();
    const live = pickBestLive(candidates, input.cwd);
    if (!live) return;

    const sessionKey = createHash('sha256')
      .update(String(input.session_id || input.cwd || 'default'))
      .digest('hex')
      .slice(0, 24);
    const wmFile = path.join(getHookDataDir(), 'watermarks', sessionKey + '.json');

    let prev = null;
    if (fs.existsSync(wmFile)) {
      try {
        prev = JSON.parse(fs.readFileSync(wmFile, 'utf8'));
      } catch {
        prev = null;
      }
    }

    output = formatSyncContext(live, prev);

    const nextHashes = {};
    for (const b of Array.isArray(live.blocks) ? live.blocks : []) nextHashes[b.id] = b.hash;
    writeWatermarkAtomic(wmFile, { docId: live.docId, rev: live.rev, updatedAt: Date.now(), hashes: nextHashes });
  } catch {
    output = '';
  }

  if (output) process.stdout.write(output);
  process.exitCode = 0;
}

void main();
