#!/usr/bin/env node
// @ts-check
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

function sameTree(a, b) {
  const norm = (value) => {
    const abs = path.resolve(String(value));
    try {
      return fs.realpathSync(abs).toLowerCase().replace(/[\\/]+$/, '');
    } catch {
      return abs.toLowerCase().replace(/[\\/]+$/, '');
    }
  };
  const one = norm(a);
  const two = norm(b);
  return one === two || one.startsWith(two + path.sep) || two.startsWith(one + path.sep);
}

async function main() {
  let output = '';
  try {
    const input = await readStdinJson();
    if (!fs.existsSync(LIVE_FILE)) return;
    const live = JSON.parse(fs.readFileSync(LIVE_FILE, 'utf8'));
    if (!live || live.editorConnected !== true) return;
    if (typeof live.updatedAt !== 'number' || Date.now() - live.updatedAt > HEARTBEAT_TTL_MS) return;
    const cwd = String(input.cwd ?? '');
    const workspace = String(live.workspaceDir ?? '');
    if (cwd && workspace && !sameTree(cwd, workspace)) return;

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
