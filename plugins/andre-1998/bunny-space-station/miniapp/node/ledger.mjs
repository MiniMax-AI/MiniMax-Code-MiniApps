// @ts-check

import fs from 'node:fs/promises';
import path from 'node:path';
import { stationReadAllowed } from './paths.mjs';

/**
 * 工作空间台账只读解析。
 * 零写：不建目录、不改文件、不跟随符号链接；路径必须过 stationReadAllowed 白名单。
 * 解析失败一律降级为「面板只显示原始行」，不做结构化 —— 台账是人的资产，猜错比不猜更糟。
 */

const LEDGER_CAP_BYTES = 4 * 1024 * 1024;

/** 拆一行 Markdown 表格。缺行尾竖线也认，不整行丢弃。 */
export function splitRow(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed.startsWith('|')) return null;
  const body = trimmed.endsWith('|') ? trimmed.slice(1, -1) : trimmed.slice(1);
  return body.split('|').map((cell) => cell.trim());
}

function isSeparator(cells) {
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

export function parseLedgerTable(text, options = {}) {
  const expected = Number.isInteger(options.columns) && options.columns > 0 ? options.columns : null;
  const statusColumn = Number.isInteger(options.status_column) && options.status_column > 0
    ? options.status_column
    : null;
  const rows = [];
  const warnings = [];
  let header = null;
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const cells = splitRow(lines[i]);
    if (!cells) continue;
    if (!header) {
      if (isSeparator(cells)) {
        warnings.push({ code: 'separator_before_header', line: i + 1 });
        continue;
      }
      header = cells;
      if (expected && cells.length !== expected) {
        warnings.push({ code: 'header_column_mismatch', line: i + 1, got: cells.length, expected });
      }
      continue;
    }
    if (isSeparator(cells)) continue;
    if (expected && cells.length !== expected) {
      warnings.push({ code: 'row_column_mismatch', line: i + 1, got: cells.length, expected });
    }
    rows.push({
      line: i + 1,
      cells,
      id: cells[0] || null,
      status: statusColumn ? cells[statusColumn - 1] || null : null,
      raw: lines[i],
    });
  }
  return { header, rows, warnings };
}

/** 读工作空间台账。任何一环不满足都回 available:false + 人话原因，不抛。 */
export async function readLedger(stationRoot, prefs) {
  const spec = prefs && prefs.station_ledger ? prefs.station_ledger : null;
  const rel = spec && typeof spec.path === 'string' ? spec.path.trim() : '';
  const base = { available: false, reason: null, path: null, mtime: null, header: null, rows: [], warnings: [], by_id: {} };
  if (!stationRoot) return { ...base, reason: '工作空间未绑定' };
  if (!rel) return { ...base, reason: '台账路径没配' };
  const file = path.resolve(stationRoot, rel);
  if (!stationReadAllowed(stationRoot, file)) {
    return { ...base, reason: '台账路径不在工作空间只读白名单内' };
  }
  let stat;
  try {
    stat = await fs.lstat(file);
  } catch {
    return { ...base, reason: '台账文件读不到' };
  }
  if (!stat.isFile()) return { ...base, reason: '台账路径不是普通文件' };
  if (stat.size > LEDGER_CAP_BYTES) return { ...base, reason: '台账文件超过 4 MiB，不解析' };
  const parsed = parseLedgerTable(await fs.readFile(file, 'utf8'), {
    columns: spec.columns,
    status_column: spec.status_column,
  });
  const byId = {};
  for (const row of parsed.rows) {
    if (row.id) byId[row.id] = { status: row.status, line: row.line, cells: row.cells };
  }
  return {
    available: true,
    reason: null,
    path: path.relative(stationRoot, file).split(path.sep).join('/'),
    mtime: stat.mtime.toISOString(),
    header: parsed.header,
    rows: parsed.rows,
    warnings: parsed.warnings,
    by_id: byId,
  };
}

/** 面板要的轻量形状：不给全表，只给按 id 查状态的能力。 */
export function ledgerPayload(ledger) {
  return {
    available: ledger.available,
    reason: ledger.reason,
    path: ledger.path,
    mtime: ledger.mtime,
    header: ledger.header,
    rows_count: ledger.rows.length,
    warnings: ledger.warnings,
    by_id: ledger.by_id,
  };
}
