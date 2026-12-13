// @ts-check

import path from 'node:path';
import fs from 'node:fs/promises';

const LEVELS = ['公开', '内部', '机密'];
const DEFAULT_LEVEL = '内部';
const REVIEW_RESULTS = ['有效', '部分有效', '无效', '未执行'];

export class ValidationError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.status = 400;
  }
}

export const FACT_ID_RE = /^F-(\d{8})-(\d{4})$/;
export const ACTION_ID_RE = /^A-(\d{8})-(\d{4})$/;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 读 JSONL：末行解析失败视为上次写入被中断（丢弃并告警）；中间行损坏则整份标异常。
 */
export async function readJsonl(file) {
  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return { rows: [], warnings: [], corrupt: false };
    throw error;
  }
  const rows = [];
  const warnings = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      const isLast = lines.slice(i + 1).every((rest) => !rest.trim());
      if (isLast) {
        warnings.push({ code: 'trailing_partial_line', line: i + 1 });
        break;
      }
      return { rows, warnings, corrupt: true, corruptAt: i + 1 };
    }
  }
  return { rows, warnings, corrupt: false };
}

/**
 * 追加一行并 fsync。EPERM/EBUSY 重试三次（100/300/900ms），仍失败则抛错，
 * 由调用方撤销界面上的「已记录」。
 */
export async function appendJsonl(file, row) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const line = JSON.stringify(row) + '\n';
  const delays = [100, 300, 900];
  let lastError;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    let handle;
    try {
      handle = await fs.open(file, 'a');
      await handle.write(line, null, 'utf8');
      await handle.sync();
      await handle.close();
      return row;
    } catch (error) {
      lastError = error;
      if (handle) {
        try { await handle.close(); } catch { /* ignore */ }
      }
      const code = error && error.code;
      if ((code === 'EPERM' || code === 'EBUSY') && attempt < delays.length) {
        await sleep(delays[attempt]);
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

/** 序号只从完整行续号，半行不参与，避免 id 复用。 */
export function nextSeq(rows, pattern) {
  let max = 0;
  for (const row of rows) {
    if (!row || typeof row.id !== 'string') continue;
    const match = pattern.exec(row.id);
    if (!match) continue;
    const seq = Number(match[2]);
    if (Number.isFinite(seq) && seq > max) max = seq;
  }
  return max + 1;
}

/**
 * 日期一律按本地日历解析。'YYYY-MM-DD' 走 new Date() 会被当成 UTC 午夜，
 * 在负时区会退到前一天，事实日期与编号日期就会错一天。
 */
export function parseLocalDate(value) {
  if (value instanceof Date) return new Date(value.getFullYear(), value.getMonth(), value.getDate());
  const text = String(value || '');
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (match) return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) throw new ValidationError('DATE_INVALID', '日期格式必须是 YYYY-MM-DD');
  return new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
}

export function monthKey(date) {
  const d = parseLocalDate(date);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  return year + month;
}

export function dayKey(date) {
  const d = parseLocalDate(date);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('');
}

/** ISO 周：周一为一周之始。 */
export function isoWeek(date) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const year = d.getUTCFullYear();
  const yearStart = new Date(Date.UTC(year, 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return { year: String(year), week: String(week).padStart(2, '0') };
}

export function isoWeekRange(date) {
  const d = new Date(date);
  const dow = d.getDay() || 7;
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - (dow - 1));
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
  const fmt = (x) =>
    [x.getFullYear(), String(x.getMonth() + 1).padStart(2, '0'), String(x.getDate()).padStart(2, '0')].join('-');
  return { from: fmt(monday), to: fmt(sunday) };
}

export function normalizeLevel(level) {
  return LEVELS.includes(level) ? level : DEFAULT_LEVEL;
}

export function normalizeReviewResult(value) {
  return REVIEW_RESULTS.includes(value) ? value : null;
}

export function isBlank(value) {
  return typeof value !== 'string' || value.trim().length === 0;
}

