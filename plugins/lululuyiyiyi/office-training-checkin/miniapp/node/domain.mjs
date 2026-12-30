import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EX, GOAL, ITEMS, PLUS, byId, key } from '../client/plan.mjs';

const STATE_VERSION = 1;
const STATE_FILE = 'state.json';
const NOTE_MAX = 200;
const BREAK_SECONDS = 45 * 60;
const IDS = new Set(EX.map((exercise) => exercise.id));
const FEEL_KEYS = new Set(['neck', 'back']);
const PREF_VALUES = { sound: [true, false], anim: [true, false], theme: ['auto', 'light', 'dark'] };
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

function emptyState() {
  return {
    version: STATE_VERSION,
    revision: 0,
    days: {},
    prefs: { sound: true, anim: true, theme: 'auto' },
    view: { scrollY: 0, breakLeft: BREAK_SECONDS, breakRunning: false },
  };
}

function fail(code, message, status = 400) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

function feelValue(value) {
  return Number.isInteger(value) && value >= 1 && value <= 5 ? value : null;
}

/** 文件结构不对就整体判为损坏；单个字段里的脏值只做规范化，不动其它记录。 */
function sanitize(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw fail('STATE_SHAPE', 'state shape');
  if (Number.isInteger(raw.version) && raw.version > STATE_VERSION) {
    throw fail('STATE_TOO_NEW', '记录由更高版本写入');
  }
  if (!raw.days || typeof raw.days !== 'object' || Array.isArray(raw.days)) throw fail('STATE_SHAPE', 'days shape');
  const state = emptyState();
  state.revision = Number.isInteger(raw.revision) && raw.revision >= 0 ? raw.revision : 0;
  for (const [day, record] of Object.entries(raw.days)) {
    if (!DATE_KEY.test(day) || !record || typeof record !== 'object' || Array.isArray(record)) {
      throw fail('STATE_SHAPE', 'day record shape');
    }
    const done = {};
    if (record.done && typeof record.done === 'object' && !Array.isArray(record.done)) {
      for (const id of Object.keys(record.done)) if (IDS.has(id) && record.done[id] === true) done[id] = true;
    }
    state.days[day] = {
      done,
      neck: feelValue(record.neck),
      back: feelValue(record.back),
      note: typeof record.note === 'string' ? record.note.slice(0, NOTE_MAX) : '',
    };
  }
  const prefs = raw.prefs && typeof raw.prefs === 'object' ? raw.prefs : {};
  for (const [name, allowed] of Object.entries(PREF_VALUES)) {
    if (allowed.includes(prefs[name])) state.prefs[name] = prefs[name];
  }
  const view = raw.view && typeof raw.view === 'object' ? raw.view : {};
  if (Number.isFinite(view.scrollY) && view.scrollY >= 0) state.view.scrollY = Math.round(view.scrollY);
  if (Number.isFinite(view.breakLeft)) {
    state.view.breakLeft = Math.max(0, Math.min(BREAK_SECONDS, Math.round(view.breakLeft)));
  }
  if (typeof view.breakRunning === 'boolean') state.view.breakRunning = view.breakRunning;
  return state;
}

function countDone(record, ids) {
  if (!record) return 0;
  let total = 0;
  for (const id of ids) if (record.done[id]) total += 1;
  return total;
}

function pruneDay(state, day) {
  const record = state.days[day];
  if (!record) return;
  if (!Object.keys(record.done).length && record.neck === null && record.back === null && !record.note) {
    delete state.days[day];
  }
}

const OPS = {
  setDone(state, today, args) {
    if (typeof args.id !== 'string' || !IDS.has(args.id)) throw fail('UNKNOWN_ID', '未知的动作');
    if (typeof args.on !== 'boolean') throw fail('BAD_VALUE', '参数不正确');
    const record = state.days[today] || (state.days[today] = { done: {}, neck: null, back: null, note: '' });
    if (args.on) record.done[args.id] = true;
    else delete record.done[args.id];
    pruneDay(state, today);
  },
  setFeel(state, today, args) {
    if (!FEEL_KEYS.has(args.key)) throw fail('BAD_KEY', '未知的感受项');
    if (args.value !== null && feelValue(args.value) === null) throw fail('BAD_VALUE', '感受分值只能是 1 到 5');
    const record = state.days[today] || (state.days[today] = { done: {}, neck: null, back: null, note: '' });
    record[args.key] = args.value;
    pruneDay(state, today);
  },
  setNote(state, today, args) {
    if (typeof args.text !== 'string') throw fail('BAD_VALUE', '备注必须是文字');
    const record = state.days[today] || (state.days[today] = { done: {}, neck: null, back: null, note: '' });
    record.note = args.text.slice(0, NOTE_MAX);
    pruneDay(state, today);
  },
  resetToday(state, today) {
    delete state.days[today];
  },
  setPref(state, today, args) {
    const allowed = PREF_VALUES[args.key];
    if (!allowed) throw fail('BAD_KEY', '未知的偏好');
    if (!allowed.includes(args.value)) throw fail('BAD_VALUE', '偏好取值不正确');
    state.prefs[args.key] = args.value;
  },
  setView(state, today, args) {
    if (args.scrollY !== undefined) {
      if (!Number.isFinite(args.scrollY) || args.scrollY < 0) throw fail('BAD_VALUE', '滚动位置不正确');
      state.view.scrollY = Math.round(args.scrollY);
    }
    if (args.breakLeft !== undefined) {
      if (!Number.isFinite(args.breakLeft)) throw fail('BAD_VALUE', '提醒剩余时间不正确');
      state.view.breakLeft = Math.max(0, Math.min(BREAK_SECONDS, Math.round(args.breakLeft)));
    }
    if (args.breakRunning !== undefined) {
      if (typeof args.breakRunning !== 'boolean') throw fail('BAD_VALUE', '提醒开关不正确');
      state.view.breakRunning = args.breakRunning;
    }
  },
};

function csvCell(value) {
  const text = String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

export function createStore(dataDir, logger) {
  const file = join(dataDir, STATE_FILE);
  let state = emptyState();
  let notice = null;
  let queue = Promise.resolve();

  async function persist(next) {
    const temporary = join(dataDir, STATE_FILE + '.tmp-' + process.pid);
    await writeFile(temporary, JSON.stringify(next), 'utf8');
    await rename(temporary, file);
  }

  async function load() {
    await mkdir(dataDir, { recursive: true });
    let text;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    try {
      state = sanitize(JSON.parse(text));
      return;
    } catch (error) {
      if (error.code === 'STATE_TOO_NEW') throw error;
      const backup = STATE_FILE.replace('.json', '.corrupt-' + Date.now() + '.json');
      await rename(file, join(dataDir, backup));
      state = emptyState();
      notice = '原有记录无法读取，已改名为 ' + backup + ' 保留，没有删除。';
      logger?.warn('miniapp.state.recovered', { backup });
    }
  }

  function today() {
    return key(new Date());
  }

  function snapshot() {
    const day = today();
    return { version: STATE_VERSION, revision: state.revision, today: day, days: state.days, prefs: state.prefs, view: state.view, notice };
  }

  function mutate(op, args) {
    const apply = OPS[op];
    if (!apply) return Promise.reject(fail('UNKNOWN_OP', '未知的操作'));
    const run = queue.then(async () => {
      const next = structuredClone(state);
      apply(next, today(), args || {});
      next.revision += 1;
      await persist(next);
      state = next;
      const day = today();
      return { revision: next.revision, today: day, day: next.days[day] || null, prefs: next.prefs, view: next.view };
    });
    queue = run.catch(() => undefined);
    return run;
  }

  function csv() {
    const head = ['日期', '基础完成数', '是否打卡']
      .concat(ITEMS.map((id) => byId[id].name))
      .concat(['加强完成数'])
      .concat(PLUS.map((id) => byId[id].name))
      .concat(['颈椎僵硬1-5', '腰背酸胀1-5', '备注']);
    const rows = [head];
    for (const day of Object.keys(state.days).sort()) {
      const record = state.days[day];
      const base = countDone(record, ITEMS);
      rows.push(
        [day, base, base >= GOAL ? '是' : '否']
          .concat(ITEMS.map((id) => (record.done[id] ? 1 : 0)))
          .concat([countDone(record, PLUS)])
          .concat(PLUS.map((id) => (record.done[id] ? 1 : 0)))
          .concat([record.neck ?? '', record.back ?? '', record.note]),
      );
    }
    return '\ufeff' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  return { load, snapshot, mutate, csv };
}
