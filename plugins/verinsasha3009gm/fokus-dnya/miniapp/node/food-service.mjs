import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ServiceError, todayIso, shiftDays, writeAtomic } from './focus-service.mjs';

// Учёт калорий лежит в отдельном файле: он меняется при каждой записи и не связан с планами дня.
const FOOD_FILE = 'fokus-food.json';
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_NAME = 200;
const MAX_KCAL = 5000;
const MAX_NORM = 10000;
const DAYS_KEEP = 365;

export const MEALS = ['завтрак', 'обед', 'ужин', 'перекус'];
const SOURCES = ['photo', 'manual'];

function toInt(value, min, max) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) return null;
  return number;
}

function normalizeItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id === undefined || raw.id === null ? '' : raw.id);
  const name = typeof raw.name === 'string' ? raw.name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME) : '';
  const kcal = toInt(raw.kcal, 0, MAX_KCAL);
  if (!id || !name || kcal === null) return null;
  return {
    id,
    name,
    kcal,
    meal: MEALS.includes(raw.meal) ? raw.meal : '',
    source: SOURCES.includes(raw.source) ? raw.source : 'manual',
  };
}

function normalizeStore(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const days = {};
  const rawDays = source.days && typeof source.days === 'object' ? source.days : {};
  Object.keys(rawDays).forEach((date) => {
    if (!ISO_DATE.test(date)) return;
    const day = rawDays[date];
    const items = day && Array.isArray(day.items) ? day.items.map(normalizeItem).filter(Boolean) : [];
    if (items.length) days[date] = { items };
  });
  return { version: 1, norm: toInt(source.norm, 0, MAX_NORM) || 0, days };
}

function cleanDate(value, today) {
  const date = String(value || '');
  if (!ISO_DATE.test(date)) throw new ServiceError('invalid', 'Неверная дата');
  if (date > today) throw new ServiceError('invalid', 'Дата в будущем');
  if (date < shiftDays(today, DAYS_KEEP)) throw new ServiceError('invalid', 'Слишком старая дата');
  return date;
}

function cleanName(value) {
  if (typeof value !== 'string') throw new ServiceError('invalid', 'Ожидался текст');
  const name = value.replace(/\s+/g, ' ').trim();
  if (!name) throw new ServiceError('invalid', 'Название не может быть пустым');
  if (name.length > MAX_NAME) throw new ServiceError('invalid', 'Слишком длинное название');
  return name;
}

function cleanKcal(value) {
  const kcal = toInt(value, 0, MAX_KCAL);
  if (kcal === null) throw new ServiceError('invalid', 'Ккал должно быть целым числом от 0 до 5000');
  return kcal;
}

function total(day) {
  return day ? day.items.reduce((sum, item) => sum + item.kcal, 0) : 0;
}

// Неделя заканчивается выбранным днём; будущие дни в полосе отмечаются, чтобы их не показывать как нули.
function summary(store, date, today) {
  const day = store.days[date];
  const week = [];
  for (let i = 6; i >= 0; i -= 1) {
    const iso = shiftDays(date, i);
    week.push({ date: iso, total: total(store.days[iso]), isFuture: iso > today });
  }
  const sum = total(day);
  return {
    today,
    date,
    norm: store.norm,
    total: sum,
    left: store.norm ? store.norm - sum : null,
    items: day ? day.items : [],
    week,
    meals: MEALS,
  };
}

function pruneDays(store, today) {
  const cutoff = shiftDays(today, DAYS_KEEP);
  Object.keys(store.days).forEach((date) => {
    if (date < cutoff) delete store.days[date];
  });
}

export class FoodService {
  constructor(options) {
    const config = options || {};
    this.logger = config.logger;
    this.dataRoot = config.dataRoot;
    this.queue = Promise.resolve();
  }

  run(task) {
    const next = this.queue.then(() => task());
    this.queue = next.then(() => undefined, () => undefined);
    return next;
  }

  file() {
    if (!this.dataRoot) throw new ServiceError('not_configured', 'Не задана папка с файлами системы');
    return join(this.dataRoot, FOOD_FILE);
  }

  async readStore() {
    let text;
    try {
      text = await readFile(this.file(), 'utf8');
    } catch (error) {
      if (error && error.code === 'ENOENT') return normalizeStore(null);
      if (error instanceof ServiceError) throw error;
      throw new ServiceError('files_unavailable', 'Не удалось прочитать файл калорий');
    }
    try {
      return normalizeStore(JSON.parse(text));
    } catch {
      throw new ServiceError('files_unavailable', 'Файл калорий повреждён');
    }
  }

  writeStore(store) {
    return writeAtomic(this.file(), JSON.stringify(store) + '\n');
  }

  getDay(date) {
    const today = todayIso();
    const selected = date ? cleanDate(date, today) : today;
    return this.run(async () => summary(await this.readStore(), selected, today));
  }

  add(input) {
    const today = todayIso();
    const date = input && input.date ? cleanDate(input.date, today) : today;
    const name = cleanName(input && input.name);
    const kcal = cleanKcal(input && input.kcal);
    const meal = MEALS.includes(input && input.meal) ? input.meal : '';
    const source = SOURCES.includes(input && input.source) ? input.source : 'manual';
    return this.run(async () => {
      const store = await this.readStore();
      const day = store.days[date] || { items: [] };
      let id = String(Date.now());
      let bump = 1;
      while (day.items.some((item) => item.id === id)) {
        id = String(Date.now()) + '-' + bump;
        bump += 1;
      }
      day.items.push({ id, name, kcal, meal, source });
      store.days[date] = day;
      pruneDays(store, today);
      await this.writeStore(store);
      return summary(store, date, today);
    });
  }

  remove(input) {
    const today = todayIso();
    const date = input && input.date ? cleanDate(input.date, today) : today;
    const id = String((input && input.id) || '');
    return this.run(async () => {
      const store = await this.readStore();
      const day = store.days[date];
      const index = day ? day.items.findIndex((item) => item.id === id) : -1;
      if (index === -1) throw new ServiceError('invalid', 'Запись не найдена');
      day.items.splice(index, 1);
      if (day.items.length) store.days[date] = day;
      else delete store.days[date];
      await this.writeStore(store);
      return summary(store, date, today);
    });
  }

  setNorm(input) {
    const norm = toInt(input && input.norm, 0, MAX_NORM);
    if (norm === null) throw new ServiceError('invalid', 'Норма должна быть целым числом от 0 до 10000');
    return this.run(async () => {
      const store = await this.readStore();
      store.norm = norm;
      await this.writeStore(store);
      const today = todayIso();
      return summary(store, today, today);
    });
  }
}
