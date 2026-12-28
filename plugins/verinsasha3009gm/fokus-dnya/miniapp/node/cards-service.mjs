import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ServiceError, todayIso, shiftDays, writeAtomic } from './focus-service.mjs';
import { plainToHtml, sanitizeHtml } from './html-safe.mjs';

// Карточки для повторения лежат в отдельном файле: он большой и переписывается только при оценке.
const CARDS_FILE = 'fokus-cards.json';
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_NEW_PER_DAY = 20;
const MIN_NEW_PER_DAY = 1;
const MAX_NEW_PER_DAY = 200;
const MAX_DECK = 100;
const MAX_FRONT = 2000;
const MAX_BACK = 8000;
const MAX_INTERVAL = 3650;
const MIN_EASE = 1.3;
const MAX_EASE = 3.5;
const DEFAULT_EASE = 2.5;
const DEFAULT_DECK = 'Без колоды';
const DAYS_KEEP = 60;

export const RATINGS = ['again', 'good', 'easy'];

function clampInt(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isInteger(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function isoDate(value) {
  return typeof value === 'string' && ISO_DATE.test(value) ? value : '';
}

function cleanDeck(value) {
  if (typeof value !== 'string') return DEFAULT_DECK;
  const text = value.replace(/\s+/g, ' ').trim().slice(0, MAX_DECK);
  return text || DEFAULT_DECK;
}

function cleanCardText(value, max) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new ServiceError('invalid', 'Ожидался текст');
  const text = value.replace(/\r\n?/g, '\n').trim();
  if (text.length > max) throw new ServiceError('invalid', 'Слишком длинный текст');
  return text;
}

// Пустая дата означает, что карточка ещё не вводилась; дата в прошлом или сегодня — что пора повторять.
function normalizeCard(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id === undefined || raw.id === null ? '' : raw.id);
  const front = typeof raw.front === 'string' ? raw.front : '';
  const back = typeof raw.back === 'string' ? raw.back : '';
  if (!id || (!front && !back)) return null;
  const ease = Number(raw.ease);
  return {
    id,
    deck: cleanDeck(raw.deck),
    front,
    back,
    due: isoDate(raw.due),
    ivl: clampInt(raw.ivl, 0, MAX_INTERVAL, 0),
    ease: Number.isFinite(ease) ? round2(Math.min(MAX_EASE, Math.max(MIN_EASE, ease))) : DEFAULT_EASE,
    reps: clampInt(raw.reps, 0, 1000000, 0),
    lapses: clampInt(raw.lapses, 0, 1000000, 0),
    last: isoDate(raw.last),
  };
}

function normalizeStore(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const cards = Array.isArray(source.cards) ? source.cards.map(normalizeCard).filter(Boolean) : [];
  const days = {};
  const rawDays = source.days && typeof source.days === 'object' ? source.days : {};
  Object.keys(rawDays).forEach((date) => {
    if (!ISO_DATE.test(date)) return;
    const day = rawDays[date] && typeof rawDays[date] === 'object' ? rawDays[date] : {};
    days[date] = {
      newDone: clampInt(day.newDone, 0, 1000000, 0),
      reviews: clampInt(day.reviews, 0, 1000000, 0),
    };
  });
  return {
    version: 1,
    newPerDay: clampInt(source.newPerDay, MIN_NEW_PER_DAY, MAX_NEW_PER_DAY, DEFAULT_NEW_PER_DAY),
    cards,
    days,
  };
}

function byId(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

// Сначала карточки, которые пора повторить; среди них сегодняшние «снова» уходят в конец.
// Новые выдаются по одной, пока не исчерпан дневной лимит.
function pickNext(store, today, deck) {
  const due = [];
  const fresh = [];
  store.cards.forEach((card) => {
    if (deck && card.deck !== deck) return;
    if (card.due) {
      if (card.due <= today) due.push(card);
    } else {
      fresh.push(card);
    }
  });
  if (due.length) {
    due.sort((a, b) => {
      if (a.due !== b.due) return a.due < b.due ? -1 : 1;
      const aSeen = a.last === today ? 1 : 0;
      const bSeen = b.last === today ? 1 : 0;
      if (aSeen !== bSeen) return aSeen - bSeen;
      return byId(a, b);
    });
    return due[0];
  }
  const day = store.days[today];
  const left = store.newPerDay - (day ? day.newDone : 0);
  if (left <= 0 || !fresh.length) return null;
  fresh.sort(byId);
  return fresh[0];
}

function summary(store, today, deck) {
  const day = store.days[today] || { newDone: 0, reviews: 0 };
  const decks = new Map();
  const counts = { total: 0, due: 0, fresh: 0, newToday: 0, newDone: day.newDone, reviewsDone: day.reviews };
  store.cards.forEach((card) => {
    let entry = decks.get(card.deck);
    if (!entry) {
      entry = { name: card.deck, total: 0, due: 0, fresh: 0 };
      decks.set(card.deck, entry);
    }
    const isDue = Boolean(card.due) && card.due <= today;
    entry.total += 1;
    if (card.due) {
      if (isDue) entry.due += 1;
    } else {
      entry.fresh += 1;
    }
    if (deck && card.deck !== deck) return;
    counts.total += 1;
    if (card.due) {
      if (isDue) counts.due += 1;
    } else {
      counts.fresh += 1;
    }
  });
  counts.newToday = Math.max(0, Math.min(store.newPerDay - day.newDone, counts.fresh));

  const next = pickNext(store, today, deck);
  return {
    today,
    deck,
    newPerDay: store.newPerDay,
    decks: Array.from(decks.values()).sort((a, b) => a.name.localeCompare(b.name, 'ru')),
    counts,
    card: next
      ? {
          id: next.id,
          deck: next.deck,
          front: sanitizeHtml(next.front),
          back: sanitizeHtml(next.back),
          isNew: !next.due,
        }
      : null,
  };
}

// Интервалы считаются по упрощённому SM-2: «снова» возвращает карточку сегодня,
// «хорошо» умножает интервал на лёгкость, «легко» ещё и повышает её.
function applyRating(card, rating, today) {
  const wasNew = !card.due;
  card.reps += 1;
  card.last = today;
  if (rating === 'again') {
    if (!wasNew) {
      card.lapses += 1;
      card.ease = round2(Math.max(MIN_EASE, card.ease - 0.2));
    }
    card.ivl = 0;
    card.due = today;
    return;
  }
  if (wasNew) {
    card.ivl = rating === 'easy' ? 4 : 1;
  } else if (rating === 'good') {
    card.ivl = Math.max(1, Math.round(card.ivl * card.ease));
  } else {
    card.ease = round2(Math.min(MAX_EASE, card.ease + 0.15));
    card.ivl = Math.max(2, Math.round(card.ivl * card.ease * 1.3));
  }
  card.ivl = Math.min(card.ivl, MAX_INTERVAL);
  card.due = shiftDays(today, -card.ivl);
}

function pruneDays(store, today) {
  const cutoff = shiftDays(today, DAYS_KEEP);
  Object.keys(store.days).forEach((date) => {
    if (date < cutoff) delete store.days[date];
  });
}

export class CardsService {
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
    return join(this.dataRoot, CARDS_FILE);
  }

  async readStore() {
    let text;
    try {
      text = await readFile(this.file(), 'utf8');
    } catch (error) {
      if (error && error.code === 'ENOENT') return normalizeStore(null);
      if (error instanceof ServiceError) throw error;
      throw new ServiceError('files_unavailable', 'Не удалось прочитать файл карточек');
    }
    try {
      return normalizeStore(JSON.parse(text));
    } catch {
      throw new ServiceError('files_unavailable', 'Файл карточек повреждён');
    }
  }

  writeStore(store) {
    return writeAtomic(this.file(), JSON.stringify(store) + '\n');
  }

  getQueue(deck) {
    const selected = typeof deck === 'string' ? deck : '';
    return this.run(async () => {
      const store = await this.readStore();
      return summary(store, todayIso(), selected);
    });
  }

  rate(input) {
    const id = String((input && input.id) || '');
    const rating = String((input && input.rating) || '');
    const deck = typeof (input && input.deck) === 'string' ? input.deck : '';
    if (!RATINGS.includes(rating)) throw new ServiceError('invalid', 'Неизвестная оценка');
    return this.run(async () => {
      const store = await this.readStore();
      const card = store.cards.find((item) => item.id === id);
      if (!card) throw new ServiceError('invalid', 'Карточка не найдена');
      const today = todayIso();
      const wasNew = !card.due;
      applyRating(card, rating, today);
      const day = store.days[today] || { newDone: 0, reviews: 0 };
      if (wasNew) day.newDone += 1;
      else day.reviews += 1;
      store.days[today] = day;
      pruneDays(store, today);
      await this.writeStore(store);
      return summary(store, today, deck);
    });
  }

  add(input) {
    const deck = cleanDeck(input && input.deck);
    const front = cleanCardText(input && input.front, MAX_FRONT);
    const back = cleanCardText(input && input.back, MAX_BACK);
    if (!front) throw new ServiceError('invalid', 'Вопрос не может быть пустым');
    return this.run(async () => {
      const store = await this.readStore();
      const today = todayIso();
      let id = String(Date.now());
      let bump = 1;
      while (store.cards.some((card) => card.id === id)) {
        id = String(Date.now()) + '-' + bump;
        bump += 1;
      }
      store.cards.push({
        id,
        deck,
        front: plainToHtml(front),
        back: plainToHtml(back),
        due: '',
        ivl: 0,
        ease: DEFAULT_EASE,
        reps: 0,
        lapses: 0,
        last: '',
      });
      await this.writeStore(store);
      return summary(store, today, '');
    });
  }

  setSettings(input) {
    const value = Number(input && input.newPerDay);
    if (!Number.isInteger(value) || value < MIN_NEW_PER_DAY || value > MAX_NEW_PER_DAY) {
      throw new ServiceError('invalid', 'Лимит должен быть целым числом от 1 до 200');
    }
    const deck = typeof (input && input.deck) === 'string' ? input.deck : '';
    return this.run(async () => {
      const store = await this.readStore();
      store.newPerDay = value;
      await this.writeStore(store);
      return summary(store, todayIso(), deck);
    });
  }
}
