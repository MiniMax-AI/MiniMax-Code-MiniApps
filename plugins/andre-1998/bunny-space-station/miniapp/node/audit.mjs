// @ts-check

import path from 'node:path';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';

/**
 * 业务审计：哈希链。每行含 seq 与 prev_hash，删中间行或末行都能被检出。
 * 审计只存 id 与计数，不存正文。
 */

export const GENESIS = 'GENESIS';

export function hashLine(row) {
  const payload = [
    row.seq,
    row.ts,
    row.op,
    row.target,
    row.result,
    JSON.stringify(row.detail ?? {}),
    row.prev_hash,
  ].join('|');
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

export async function readAuditRows(file) {
  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return [];
    throw error;
  }
  const rows = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      const isLast = lines.slice(i + 1).every((rest) => !rest.trim());
      if (isLast) break;
      throw new Error('审计文件存在中间损坏行');
    }
  }
  return rows;
}

export async function appendAudit(file, tailFile, entry) {
  const rows = await readAuditRows(file);
  const previous = rows[rows.length - 1];
  const row = {
    v: 1,
    seq: previous ? previous.seq + 1 : 1,
    ts: entry.ts ?? new Date().toISOString(),
    op: entry.op,
    tier: entry.tier ?? 'L0',
    target: entry.target,
    actor: entry.actor ?? 'user',
    result: entry.result ?? 'ok',
    detail: entry.detail ?? {},
    prev_hash: previous ? previous.hash : GENESIS,
  };
  row.hash = hashLine(row);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const handle = await fs.open(file, 'a');
  try {
    await handle.write(JSON.stringify(row) + '\n', null, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  if (tailFile) {
    await writeJsonAtomic(tailFile, { seq: row.seq, hash: row.hash });
  }
  return row;
}

export async function verifyAudit(file, tailFile) {
  const rows = await readAuditRows(file);
  const issues = [];
  let prev = GENESIS;
  let expectedSeq = 1;
  for (const row of rows) {
    if (row.seq !== expectedSeq) {
      issues.push({ code: 'seq_gap', at: row.seq, expected: expectedSeq });
    }
    expectedSeq = row.seq + 1;
    if (row.prev_hash !== prev) {
      issues.push({ code: 'chain_broken', at: row.seq });
    }
    const recomputed = hashLine(row);
    if (recomputed !== row.hash) {
      issues.push({ code: 'hash_mismatch', at: row.seq });
    }
    prev = row.hash;
  }
  let tailMatch = null;
  if (tailFile) {
    let tail = null;
    try {
      tail = JSON.parse(await fs.readFile(tailFile, 'utf8'));
    } catch {
      tail = null;
    }
    if (tail) {
      const last = rows[rows.length - 1];
      tailMatch = Boolean(last) && last.seq === tail.seq && last.hash === tail.hash;
      if (!tailMatch) issues.push({ code: 'tail_mismatch', at: tail.seq });
    }
  }
  return {
    chain_ok: issues.length === 0,
    count: rows.length,
    last_seq: rows.length ? rows[rows.length - 1].seq : 0,
    last_hash: rows.length ? rows[rows.length - 1].hash : GENESIS,
    tail_match: tailMatch,
    issues,
  };
}

export async function writeJsonAtomic(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + '.tmp-' + process.pid + '-' + Date.now();
  const handle = await fs.open(temp, 'w');
  try {
    await handle.write(JSON.stringify(value, null, 2) + '\n', null, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(temp, file);
}

export async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}