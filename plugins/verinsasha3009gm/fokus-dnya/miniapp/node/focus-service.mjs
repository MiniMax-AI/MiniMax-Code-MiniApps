import { readFile, writeFile, rename, stat, chmod } from 'node:fs/promises';
import { join } from 'node:path';

// Данные системы лежат в рабочей папке пользователя. Путь не приходит со страницы.
// Папка не зашита в пакет: она приходит только из переменной окружения.
const DEFAULT_DATA_ROOT = '';
const DATA_DIR_VARIABLE = 'FOKUS_DNYA_DATA_DIR';

function resolveDataRoot() {
  return (process.env[DATA_DIR_VARIABLE] || '').trim() || DEFAULT_DATA_ROOT;
}
const STORE_FILE = 'fokus-data.json';

export const RESULT_VALUES = ['сделано', 'нулевой день', 'нет'];
const MAX_TEXT = 400;
const MAX_NOTE = 200;
const PLAN_HORIZON_DAYS = 14;
const PLAN_KEEP_DAYS = 30;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export class ServiceError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

function cleanText(value, max) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new ServiceError('invalid', 'Ожидался текст');
  const text = value.replace(/\s+/g, ' ').trim();
  if (text.length > (max || MAX_TEXT)) throw new ServiceError('invalid', 'Слишком длинный текст');
  return text;
}

function cleanIndex(value, length) {
  if (!Number.isInteger(value) || value < 0 || value >= length) throw new ServiceError('invalid', 'Неверный номер');
  return value;
}

function normalizeResult(value) {
  const text = String(value || '').toLowerCase().trim();
  if (text === 'сделано' || text === 'нулевой день' || text === 'нет') return text;
  return '';
}

export function todayIso() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function dataPaths(root) {
  if (!root) throw new ServiceError('not_configured', 'Не задана папка с файлами системы');
  return {
    focus: join(root, 'ФОКУС.md'),
    journal: join(root, 'ЖУРНАЛ.md'),
    system: join(root, 'СИСТЕМА.md'),
    store: join(root, STORE_FILE),
  };
}

async function readLines(file) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    throw new ServiceError('files_unavailable', 'Не удалось прочитать файлы системы');
  }
  return { lines: text.split(/\r?\n/), eol: text.includes('\r\n') ? '\r\n' : '\n' };
}

// Файл правил не обязателен: без него приложение работает, но блок правил пуст.
async function readOptionalLines(file) {
  try {
    return await readLines(file);
  } catch {
    return null;
  }
}

// Запись атомарная: временный файл в той же папке, затем переименование.
// Права исходного файла сохраняются.
export async function writeAtomic(file, content) {
  const tmp = file + '.tmp';
  const mode = await stat(file).then((info) => info.mode & 0o777, () => undefined);
  await writeFile(tmp, content, 'utf8');
  if (mode !== undefined) await chmod(tmp, mode);
  await rename(tmp, file);
}

async function writeLines(file, lines, eol) {
  await writeAtomic(file, lines.join(eol));
}

function normalizePlan(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const pick = (key, max) => {
    const value = source[key];
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
  };
  return {
    task: pick('task', MAX_TEXT),
    why: pick('why', MAX_TEXT),
    step: pick('step', MAX_TEXT),
    min: pick('min', MAX_TEXT),
    morning: pick('morning', MAX_NOTE),
    day: pick('day', MAX_NOTE),
    evening: pick('evening', MAX_NOTE),
  };
}

function normalizeStore(raw) {
  const source = raw && Array.isArray(raw.shiftDays) ? raw.shiftDays : [];
  const days = source.filter((day) => typeof day === 'string' && ISO_DATE.test(day));
  const rawPlans = raw && raw.plans && typeof raw.plans === 'object' ? raw.plans : {};
  const plans = {};
  Object.keys(rawPlans).forEach((date) => {
    if (!ISO_DATE.test(date)) return;
    const plan = normalizePlan(rawPlans[date]);
    if (plan.task) plans[date] = plan;
  });
  return { version: 1, shiftDays: Array.from(new Set(days)).sort(), plans };
}

async function readStore(file) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return normalizeStore(null);
    throw new ServiceError('files_unavailable', 'Не удалось прочитать дополнительные данные');
  }
  try {
    return normalizeStore(JSON.parse(text));
  } catch {
    throw new ServiceError('files_unavailable', 'Файл дополнительных данных повреждён');
  }
}

async function writeStore(file, store) {
  await writeAtomic(file, JSON.stringify(store, null, 2) + '\n');
}

function sectionRange(lines, keyword) {
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const heading = /^##\s+(.+?)\s*$/.exec(lines[i]);
    if (!heading) continue;
    if (start === -1) {
      if (heading[1].toLowerCase().includes(keyword)) start = i;
    } else {
      return { start, end: i };
    }
  }
  return start === -1 ? null : { start, end: lines.length };
}

function classifyLabel(label) {
  const text = label.toLowerCase().replace(/ё/g, 'е').replace(/[:\s]+$/, '').trim();
  if (text.includes('минимальн')) return 'min';
  if (text.includes('первый шаг') || text === 'шаг') return 'step';
  if (text.includes('зачем')) return 'why';
  if (text === 'дело' || text.startsWith('дело ')) return 'task';
  return null;
}

function parseFieldLine(line) {
  const match = /^\*\*(.+?)\*\*\s*:?\s*/.exec(line);
  if (!match) return null;
  const key = classifyLabel(match[1]);
  if (!key) return null;
  return { key, prefix: match[0], value: line.slice(match[0].length).trim() };
}

function parseFocusFields(lines, range) {
  const fields = {};
  let draft = false;
  for (let i = range.start + 1; i < range.end; i += 1) {
    if (lines[i].trim().startsWith('>')) draft = true;
    const field = parseFieldLine(lines[i]);
    if (field && !fields[field.key]) fields[field.key] = { index: i, prefix: field.prefix, value: field.value };
  }
  return { fields, draft };
}

const FOCUS_MARK = '**Сейчас в фокусе.**';

function parsePriorities(lines, range) {
  const items = [];
  for (let i = range.start + 1; i < range.end; i += 1) {
    const match = /^\s*(\d+)[.)]\s+(.*)$/.exec(lines[i]);
    if (!match) continue;
    const text = match[2];
    const nameMatch = /^\*\*(.+?)\*\*/.exec(text);
    const name = nameMatch ? nameMatch[1] : text.split('—')[0].trim();
    const description = text
      .replace(/^\*\*(.+?)\*\*\s*/, '')
      .replace(/\s*\*\*\s*Сейчас в фокусе\.?\s*\*\*\s*/gi, ' ')
      .replace(/^[—–-]\s*/, '')
      .trim();
    items.push({ line: i, name, description, current: text.toLowerCase().includes('сейчас в фокусе') });
  }
  return items;
}

function parseInbox(lines, range) {
  const items = [];
  for (let i = range.start + 1; i < range.end; i += 1) {
    const match = /^\s*[-*]\s+(.*)$/.exec(lines[i]);
    if (!match) continue;
    const text = match[1].trim();
    if (!text || text === '(пусто)') continue;
    items.push({ line: i, text });
  }
  return items;
}

function parseJournal(lines) {
  const rows = [];
  for (let i = 0; i < lines.length; i += 1) {
    const text = lines[i].trim();
    if (!text.startsWith('|')) continue;
    const cells = text.replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
    if (!ISO_DATE.test(cells[0] || '')) continue;
    rows.push({
      line: i,
      date: cells[0],
      task: cells[1] || '',
      result: normalizeResult(cells[2]),
      note: cells[3] || '',
    });
  }
  return rows;
}

function cellValue(text) {
  return String(text || '').replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
}

function plainText(text) {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function fold(text) {
  return text.toLowerCase().replace(/ё/g, 'е');
}

const RULE_SECTIONS = ['правила', 'как идет день', 'чего не делаем'];

function parseRules(lines) {
  const groups = [];
  let current = null;
  for (const line of lines) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) {
      const key = fold(heading[1]);
      current = RULE_SECTIONS.some((name) => key.includes(name)) ? { title: heading[1], items: [] } : null;
      if (current) groups.push(current);
      continue;
    }
    if (!current) continue;
    const item = /^\s*(?:\d+[.)]|[-*])\s+(.*)$/.exec(line);
    if (item) {
      current.items.push(plainText(item[1]));
      continue;
    }
    const continuation = /^\s{2,}(\S.*)$/.exec(line);
    if (continuation && current.items.length) {
      current.items[current.items.length - 1] += ' ' + plainText(continuation[1]);
    }
  }
  return groups.filter((group) => group.items.length > 0);
}

export function shiftDays(iso, count) {
  const cursor = new Date(iso + 'T00:00:00Z');
  cursor.setUTCDate(cursor.getUTCDate() - count);
  return cursor.toISOString().slice(0, 10);
}

function computeStats(rows, today) {
  const byDate = new Map(rows.map((row) => [row.date, row]));
  let streak = 0;
  let cursor = today;
  if (!byDate.has(today)) cursor = shiftDays(today, 1);
  for (;;) {
    const row = byDate.get(cursor);
    if (!row || !row.result || row.result === 'нет') break;
    streak += 1;
    cursor = shiftDays(cursor, 1);
  }
  return {
    streak,
    total: rows.length,
    done: rows.filter((row) => row.result === 'сделано').length,
    zero: rows.filter((row) => row.result === 'нулевой день').length,
    missed: rows.filter((row) => row.result === 'нет').length,
    todayResult: byDate.has(today) ? byDate.get(today).result : '',
  };
}

function computeWeek(rows, today) {
  const byDate = new Map(rows.map((row) => [row.date, row]));
  const days = [];
  for (let i = 6; i >= 0; i -= 1) {
    const date = shiftDays(today, i);
    const row = byDate.get(date);
    days.push({ date, result: row ? row.result : '' });
  }
  return {
    days,
    done: days.filter((day) => day.result === 'сделано').length,
    zero: days.filter((day) => day.result === 'нулевой день').length,
    missed: days.filter((day) => day.result === 'нет').length,
    unmarked: days.filter((day) => !day.result).length,
  };
}

export class FocusService {
  constructor(options) {
    this.logger = options && options.logger;
    this.dataRoot = options && options.dataRoot !== undefined ? options.dataRoot : resolveDataRoot();
    this.queue = Promise.resolve();
  }

  run(task) {
    const next = this.queue.then(() => task());
    this.queue = next.then(() => undefined, () => undefined);
    return next;
  }

  async readState() {
    const paths = dataPaths(this.dataRoot);
    const [focus, journal, system, store] = await Promise.all([
      readLines(paths.focus),
      readLines(paths.journal),
      readOptionalLines(paths.system),
      readStore(paths.store),
    ]);
    const today = todayIso();

    const focusRange = sectionRange(focus.lines, 'дело недели') || sectionRange(focus.lines, 'дело');
    const priorityRange = sectionRange(focus.lines, 'приоритет');
    const inboxRange = sectionRange(focus.lines, 'свалка');

    if (!focusRange || !priorityRange || !inboxRange) {
      throw new ServiceError('files_unavailable', 'В файле ФОКУС.md не найдены нужные разделы');
    }

    const parsed = parseFocusFields(focus.lines, focusRange);
    const priorities = parsePriorities(focus.lines, priorityRange);
    const inbox = parseInbox(focus.lines, inboxRange);
    const rows = parseJournal(journal.lines);
    const tomorrowDate = shiftDays(today, -1);

    return {
      today,
      focus: {
        task: parsed.fields.task ? parsed.fields.task.value : '',
        why: parsed.fields.why ? parsed.fields.why.value : '',
        step: parsed.fields.step ? parsed.fields.step.value : '',
        min: parsed.fields.min ? parsed.fields.min.value : '',
        draft: parsed.draft,
      },
      priorities: priorities.map((item, index) => ({
        index,
        name: item.name,
        description: item.description,
        current: item.current,
      })),
      inbox: inbox.map((item) => item.text),
      journal: rows.map((row) => ({ date: row.date, task: row.task, result: row.result, note: row.note })),
      stats: computeStats(rows, today),
      week: computeWeek(rows, today),
      plan: store.plans[today] || null,
      tomorrowDate,
      tomorrow: store.plans[tomorrowDate] || null,
      shift: store.shiftDays.includes(today),
      rules: system ? parseRules(system.lines) : [],
    };
  }

  getState() {
    return this.run(() => this.readState());
  }

  updateFocus(patch) {
    const next = {
      task: cleanText(patch.task),
      why: cleanText(patch.why),
      step: cleanText(patch.step),
      min: cleanText(patch.min),
    };
    if (!next.task) throw new ServiceError('invalid', 'Поле «Дело» не может быть пустым');
    return this.run(async () => {
      const file = await readLines(dataPaths(this.dataRoot).focus);
      const range = sectionRange(file.lines, 'дело недели') || sectionRange(file.lines, 'дело');
      if (!range) throw new ServiceError('files_unavailable', 'Раздел «Дело недели» не найден');
      const lines = file.lines.slice();

      // Черновик перестаёт быть черновиком, когда дело задано руками.
      for (let i = range.end - 1; i > range.start; i -= 1) {
        if (lines[i].trim().startsWith('>')) lines.splice(i, 1);
      }

      const fallbackLabels = {
        task: '**Дело:** ',
        why: '**Зачем:** ',
        step: '**Первый шаг ≤ 10 минут:** ',
        min: '**Минимальная версия на нулевой день:** ',
      };

      const nextRange = sectionRange(lines, 'дело недели') || sectionRange(lines, 'дело') || range;
      const shifted = parseFocusFields(lines, nextRange);
      let lastIndex = range.start;
      Object.keys(shifted.fields).forEach((key) => {
        if (shifted.fields[key].index > lastIndex) lastIndex = shifted.fields[key].index;
      });

      ['task', 'why', 'step', 'min'].forEach((key) => {
        const field = shifted.fields[key];
        if (field) {
          lines[field.index] = field.prefix + next[key];
          lastIndex = Math.max(lastIndex, field.index);
        } else {
          lastIndex += 1;
          lines.splice(lastIndex, 0, fallbackLabels[key] + next[key]);
        }
      });

      await writeLines(dataPaths(this.dataRoot).focus, lines, file.eol);
      return this.readState();
    });
  }

  setPriority(index) {
    return this.run(async () => {
      const file = await readLines(dataPaths(this.dataRoot).focus);
      const range = sectionRange(file.lines, 'приоритет');
      if (!range) throw new ServiceError('files_unavailable', 'Раздел приоритетов не найден');
      const items = parsePriorities(file.lines, range);
      if (!items.length) throw new ServiceError('files_unavailable', 'Список приоритетов пуст');
      const target = cleanIndex(index, items.length);
      const lines = file.lines.slice();
      items.forEach((item, i) => {
        const cleaned = lines[item.line].replace(/\s*\*\*\s*Сейчас в фокусе\.?\s*\*\*\s*/gi, ' ').replace(/\s+$/, '');
        lines[item.line] = i === target ? cleaned + ' ' + FOCUS_MARK : cleaned;
      });
      await writeLines(dataPaths(this.dataRoot).focus, lines, file.eol);
      return this.readState();
    });
  }

  addInbox(text) {
    const value = cleanText(text);
    if (!value) throw new ServiceError('invalid', 'Пустая запись');
    return this.run(async () => {
      const file = await readLines(dataPaths(this.dataRoot).focus);
      const range = sectionRange(file.lines, 'свалка');
      if (!range) throw new ServiceError('files_unavailable', 'Раздел «Свалка» не найден');
      const lines = file.lines.slice();
      const items = parseInbox(lines, range);
      if (items.length) {
        lines.splice(items[items.length - 1].line + 1, 0, '- ' + value);
      } else {
        let insertAt = range.end;
        while (insertAt - 1 > range.start && !lines[insertAt - 1].trim()) insertAt -= 1;
        for (let i = range.start + 1; i < range.end; i += 1) {
          if (/^\s*[-*]\s+\(пусто\)\s*$/.test(lines[i])) {
            lines[i] = '- ' + value;
            await writeLines(dataPaths(this.dataRoot).focus, lines, file.eol);
            return this.readState();
          }
        }
        lines.splice(insertAt, 0, '- ' + value);
      }
      await writeLines(dataPaths(this.dataRoot).focus, lines, file.eol);
      return this.readState();
    });
  }

  removeInbox(index) {
    return this.run(async () => {
      const file = await readLines(dataPaths(this.dataRoot).focus);
      const range = sectionRange(file.lines, 'свалка');
      if (!range) throw new ServiceError('files_unavailable', 'Раздел «Свалка» не найден');
      const items = parseInbox(file.lines, range);
      const target = cleanIndex(index, items.length);
      const lines = file.lines.slice();
      lines.splice(items[target].line, 1);
      if (items.length === 1) lines.splice(items[target].line, 0, '- (пусто)');
      await writeLines(dataPaths(this.dataRoot).focus, lines, file.eol);
      return this.readState();
    });
  }

  setShift(input) {
    const on = Boolean(input && input.on);
    const today = todayIso();
    const date = input && input.date ? String(input.date) : today;
    if (!ISO_DATE.test(date)) throw new ServiceError('invalid', 'Неверная дата');
    if (date > today) throw new ServiceError('invalid', 'Дата в будущем');
    return this.run(async () => {
      const file = dataPaths(this.dataRoot).store;
      const store = await readStore(file);
      const days = new Set(store.shiftDays);
      if (on) days.add(date);
      else days.delete(date);
      store.shiftDays = Array.from(days).sort();
      await writeStore(file, store);
      return this.readState();
    });
  }

  // План на дату: одно дело с его полями и три слота. Прошедшие даты не меняются.
  savePlan(input) {
    const today = todayIso();
    const date = String((input && input.date) || '');
    if (!ISO_DATE.test(date)) throw new ServiceError('invalid', 'Неверная дата');
    if (date < today) throw new ServiceError('invalid', 'Дата в прошлом');
    if (date > shiftDays(today, -PLAN_HORIZON_DAYS)) throw new ServiceError('invalid', 'Слишком далеко');
    const plan = {
      task: cleanText(input.task),
      why: cleanText(input.why),
      step: cleanText(input.step),
      min: cleanText(input.min),
      morning: cleanText(input.morning, MAX_NOTE),
      day: cleanText(input.day, MAX_NOTE),
      evening: cleanText(input.evening, MAX_NOTE),
    };
    if (!plan.task) throw new ServiceError('invalid', 'Поле «Дело» не может быть пустым');
    return this.run(async () => {
      const file = dataPaths(this.dataRoot).store;
      const store = await readStore(file);
      store.plans[date] = plan;
      const cutoff = shiftDays(today, PLAN_KEEP_DAYS);
      Object.keys(store.plans).forEach((key) => {
        if (key < cutoff) delete store.plans[key];
      });
      await writeStore(file, store);
      return this.readState();
    });
  }

  addJournal(entry) {
    const result = normalizeResult(entry.result);
    if (!result) throw new ServiceError('invalid', 'Неизвестный итог');
    const today = todayIso();
    const date = entry.date ? String(entry.date) : today;
    if (!ISO_DATE.test(date)) throw new ServiceError('invalid', 'Неверная дата');
    if (date > today) throw new ServiceError('invalid', 'Дата в будущем');
    const note = cleanText(entry.note, 200);
    const task = entry.task === undefined ? '' : cleanText(entry.task);
    return this.run(async () => {
      const file = await readLines(dataPaths(this.dataRoot).journal);
      const rows = parseJournal(file.lines);
      const lines = file.lines.slice();
      const existing = rows.find((item) => item.date === date);
      let rowTask = task;
      if (existing) {
        rowTask = task || existing.task;
        lines[existing.line] = '| ' + [date, cellValue(rowTask), result, cellValue(note)].join(' | ') + ' |';
      } else {
        if (!rowTask) {
          const [state, store] = await Promise.all([
            this.readState().catch(() => null),
            readStore(dataPaths(this.dataRoot).store),
          ]);
          const planned = store.plans[date];
          rowTask = (planned && planned.task) || (state ? state.focus.task : '');
        }
        const line = '| ' + [date, cellValue(rowTask), result, cellValue(note)].join(' | ') + ' |';
        const last = rows.length ? rows[rows.length - 1].line : lines.length - 1;
        let insertAt = last + 1;
        while (insertAt < lines.length && !lines[insertAt].trim()) insertAt += 1;
        lines.splice(insertAt, 0, line);
      }
      await writeLines(dataPaths(this.dataRoot).journal, lines, file.eol);
      return this.readState();
    });
  }
}
