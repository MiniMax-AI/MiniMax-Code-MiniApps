import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ServiceError, todayIso, shiftDays, writeAtomic } from './focus-service.mjs';

// Журнал тренировок лежит в отдельном файле: он пополняется после каждой тренировки и не связан с планами дня.
const WORKOUT_FILE = 'fokus-workout.json';
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAYS_KEEP = 365;
const JOURNAL_LIMIT = 30;

// Схема «7-минутной тренировки»: 12 упражнений по 30 секунд, между ними отдых 10 секунд.
// Источник: Klika B., Jordan C. High-intensity circuit training using body weight. ACSM's Health & Fitness Journal, 2013.
export const WORK_SECONDS = 30;
export const REST_SECONDS = 10;
// Пауза между кругами добавлена в приложении: в исходной схеме её нет.
export const ROUND_REST_SECONDS = 30;
export const MAX_ROUNDS = 3;

export const CIRCUIT = [
  { id: 'jumping-jacks', name: 'Прыжки «звёздочка»', focus: 'всё тело', note: 'Ноги врозь, руки вверх, затем ноги вместе, руки вниз. Можно шагать без прыжков.' },
  { id: 'wall-sit', name: 'Присед у стены', focus: 'ноги', note: 'Спина прижата к стене, колени согнуты под прямым углом, стопы на ширине плеч.' },
  { id: 'push-up', name: 'Отжимания', focus: 'руки', note: 'Тело прямое, ладони чуть шире плеч. Облегчённо: с колен или от стены.' },
  { id: 'crunch', name: 'Скручивания на пресс', focus: 'пресс', note: 'Лёжа на спине, колени согнуты. Поднимайте лопатки, поясница прижата к полу.' },
  { id: 'step-up', name: 'Зашагивание на стул', focus: 'всё тело', note: 'Стул стоит у стены. Шагайте на него поочерёдно и спускайтесь.' },
  { id: 'squat', name: 'Приседания', focus: 'ноги', note: 'Стопы на ширине плеч, колени не выходят за носки, спина прямая.' },
  { id: 'triceps-dip', name: 'Обратные отжимания от стула', focus: 'руки', note: 'Руки на краю стула, ноги вперёд. Сгибайте локти, опуская корпус.' },
  { id: 'plank', name: 'Планка', focus: 'пресс', note: 'На предплечьях, тело прямое от головы до пяток, живот напряжён.' },
  { id: 'high-knees', name: 'Бег на месте с высоким подъёмом колен', focus: 'всё тело', note: 'Бегите на месте, поднимая колени к уровню пояса. Можно шагать.' },
  { id: 'lunge', name: 'Выпады', focus: 'ноги', note: 'Шаг вперёд, колено под прямым углом, затем вернитесь. Чередуйте ноги.' },
  { id: 'push-up-rotation', name: 'Отжимание с поворотом корпуса', focus: 'руки', note: 'После отжимания поверните корпус в сторону, подняв руку вверх. Облегчённо: с колен.' },
  { id: 'side-plank', name: 'Боковая планка', focus: 'пресс', note: 'На одном предплечье, тело прямое. По половине времени на каждую сторону.' },
];

// Разминка перед тренировкой: NHS, «How to warm up before exercising».
export const WARMUP = [
  { id: 'march', name: 'Марш на месте', seconds: 180, note: 'Шагайте на месте, затем вперёд и назад. Руки согнуты в локтях.' },
  { id: 'heel-digs', name: 'Пятки вперёд', seconds: 60, note: 'Поочерёдно выставляйте пятку вперёд и делайте выпад рукой.' },
  { id: 'knee-lifts', name: 'Подъёмы коленей', seconds: 30, note: 'Поднимайте колено к противоположной руке, спина прямая.' },
  { id: 'shoulder-rolls', name: 'Круги плечами', seconds: 40, note: '5 раз вперёд и 5 раз назад, руки свободно висят.' },
  { id: 'knee-bends', name: 'Мягкие приседания', seconds: 40, note: 'Ноги на ширине плеч, опускайтесь не больше чем на 10 см.' },
];

function toInt(value, min, max) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) return null;
  return number;
}

export function warmupSeconds() {
  return WARMUP.reduce((sum, item) => sum + item.seconds, 0);
}

export function circuitSeconds() {
  return CIRCUIT.length * WORK_SECONDS + (CIRCUIT.length - 1) * REST_SECONDS;
}

// Длительность тренировки: разминка по желанию, круги по 7 минут и паузы между ними.
export function planSeconds(rounds, warmup) {
  const count = toInt(rounds, 1, MAX_ROUNDS);
  if (count === null) throw new ServiceError('invalid', 'Кругов должно быть от 1 до ' + MAX_ROUNDS);
  const between = count > 1 ? (count - 1) * ROUND_REST_SECONDS : 0;
  return count * circuitSeconds() + between + (warmup ? warmupSeconds() : 0);
}

function normalizeEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rounds = toInt(raw.rounds, 1, MAX_ROUNDS);
  const seconds = toInt(raw.seconds, 0, 3600);
  if (rounds === null || seconds === null) return null;
  return { rounds, warmup: Boolean(raw.warmup), seconds };
}

function normalizeStore(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const days = {};
  const rawDays = source.days && typeof source.days === 'object' ? source.days : {};
  Object.keys(rawDays).forEach((date) => {
    if (!ISO_DATE.test(date)) return;
    const entry = normalizeEntry(rawDays[date]);
    if (entry) days[date] = entry;
  });
  return { version: 1, days };
}

function cleanDate(value, today) {
  const date = String(value || '');
  if (!ISO_DATE.test(date)) throw new ServiceError('invalid', 'Неверная дата');
  if (date > today) throw new ServiceError('invalid', 'Дата в будущем');
  if (date < shiftDays(today, DAYS_KEEP)) throw new ServiceError('invalid', 'Слишком старая дата');
  return date;
}

function minutes(seconds) {
  return Math.round(seconds / 60);
}

// Неделя всегда заканчивается сегодняшним днём: журнал показывает текущую неделю, а не окно вокруг выбранной даты.
function summary(store, date, today) {
  const week = [];
  for (let i = 6; i >= 0; i -= 1) {
    const iso = shiftDays(today, i);
    const entry = store.days[iso];
    week.push({ date: iso, rounds: entry ? entry.rounds : 0, seconds: entry ? entry.seconds : 0, minutes: entry ? minutes(entry.seconds) : 0 });
  }
  const dates = Object.keys(store.days).sort();
  const journal = dates.slice(-JOURNAL_LIMIT).reverse().map((iso) => {
    const entry = store.days[iso];
    return { date: iso, rounds: entry.rounds, warmup: entry.warmup, seconds: entry.seconds, minutes: minutes(entry.seconds) };
  });
  const totalSeconds = dates.reduce((sum, iso) => sum + store.days[iso].seconds, 0);
  const weekSeconds = week.reduce((sum, day) => sum + day.seconds, 0);
  return {
    today,
    date,
    entry: store.days[date] ? { ...store.days[date], minutes: minutes(store.days[date].seconds) } : null,
    week,
    journal,
    stats: {
      total: dates.length,
      totalMinutes: minutes(totalSeconds),
      weekCount: week.filter((day) => day.seconds > 0).length,
      weekMinutes: minutes(weekSeconds),
    },
    program: {
      workSeconds: WORK_SECONDS,
      restSeconds: REST_SECONDS,
      roundRestSeconds: ROUND_REST_SECONDS,
      maxRounds: MAX_ROUNDS,
      warmup: WARMUP,
      circuit: CIRCUIT,
      warmupSeconds: warmupSeconds(),
      circuitSeconds: circuitSeconds(),
      // Готовые длительности по числу кругов, чтобы страница не считала схему заново.
      plans: [1, 2, 3].map((count) => ({
        rounds: count,
        seconds: planSeconds(count, false),
        withWarmupSeconds: planSeconds(count, true),
      })),
    },
  };
}

function pruneDays(store, today) {
  const cutoff = shiftDays(today, DAYS_KEEP);
  Object.keys(store.days).forEach((date) => {
    if (date < cutoff) delete store.days[date];
  });
}

export class WorkoutService {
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
    return join(this.dataRoot, WORKOUT_FILE);
  }

  async readStore() {
    let text;
    try {
      text = await readFile(this.file(), 'utf8');
    } catch (error) {
      if (error && error.code === 'ENOENT') return normalizeStore(null);
      if (error instanceof ServiceError) throw error;
      throw new ServiceError('files_unavailable', 'Не удалось прочитать журнал тренировок');
    }
    try {
      return normalizeStore(JSON.parse(text));
    } catch {
      throw new ServiceError('files_unavailable', 'Журнал тренировок повреждён');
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

  complete(input) {
    const today = todayIso();
    const date = input && input.date ? cleanDate(input.date, today) : today;
    const seconds = planSeconds(input && input.rounds, Boolean(input && input.warmup));
    const rounds = Number(input && input.rounds);
    return this.run(async () => {
      const store = await this.readStore();
      store.days[date] = { rounds, warmup: Boolean(input && input.warmup), seconds };
      pruneDays(store, today);
      await this.writeStore(store);
      return summary(store, date, today);
    });
  }

  remove(input) {
    const today = todayIso();
    const date = input && input.date ? cleanDate(input.date, today) : today;
    return this.run(async () => {
      const store = await this.readStore();
      if (!store.days[date]) throw new ServiceError('invalid', 'Запись не найдена');
      delete store.days[date];
      await this.writeStore(store);
      return summary(store, date, today);
    });
  }
}
