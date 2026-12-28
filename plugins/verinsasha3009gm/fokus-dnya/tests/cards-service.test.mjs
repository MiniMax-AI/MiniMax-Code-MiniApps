import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { CardsService } from '../miniapp/node/cards-service.mjs';

function moscowToday() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function shiftDays(iso, count) {
  const cursor = new Date(iso + 'T00:00:00Z');
  cursor.setUTCDate(cursor.getUTCDate() + count);
  return cursor.toISOString().slice(0, 10);
}

function card(id, deck, extra) {
  return Object.assign(
    { id, deck, front: 'f' + id, back: 'b' + id, due: '', ivl: 0, ease: 2.5, reps: 0, lapses: 0, last: '' },
    extra || {}
  );
}

async function withStore(cards, newPerDay, run) {
  const dir = await mkdtemp(join(tmpdir(), 'fokus-cards-'));
  if (cards) {
    const store = { version: 1, newPerDay: newPerDay || 2, cards, days: {} };
    await writeFile(join(dir, 'fokus-cards.json'), JSON.stringify(store), 'utf8');
  }
  try {
    await run(new CardsService({ dataRoot: dir }), dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function stored(dir) {
  return JSON.parse(await readFile(join(dir, 'fokus-cards.json'), 'utf8'));
}

function throwsInvalid(fn) {
  assert.throws(fn, (error) => error.code === 'invalid');
}

test('очередь: сначала повторения, потом новые по лимиту', async () => {
  const today = moscowToday();
  const cards = [
    card('1', 'A', { due: shiftDays(today, -2), ivl: 3, reps: 1 }),
    card('2', 'A', { due: shiftDays(today, -1), ivl: 3, reps: 1 }),
    card('3', 'A'),
    card('4', 'B'),
    card('5', 'A'),
    card('6', 'A', { due: shiftDays(today, 5), ivl: 5, reps: 1 }),
  ];
  await withStore(cards, 2, async (service) => {
    const queue = await service.getQueue('');
    assert.equal(queue.card.id, '1');
    assert.equal(queue.card.isNew, false);
    assert.equal(queue.counts.due, 2);
    assert.equal(queue.counts.fresh, 3);
    assert.equal(queue.counts.newToday, 2);
    assert.equal(queue.counts.total, 6);
    assert.deepEqual(queue.decks, [
      { name: 'A', total: 5, due: 2, fresh: 2 },
      { name: 'B', total: 1, due: 0, fresh: 1 },
    ]);

    const onlyB = await service.getQueue('B');
    assert.equal(onlyB.card.id, '4');
    assert.equal(onlyB.card.isNew, true);
    assert.equal(onlyB.counts.total, 1);

    const unknown = await service.getQueue('Нет такой');
    assert.equal(unknown.card, null);
    assert.equal(unknown.counts.total, 0);
  });
});

test('новые карточки выдаются по дневному лимиту', async () => {
  const today = moscowToday();
  await withStore([card('1', 'A'), card('2', 'A'), card('3', 'A')], 2, async (service, dir) => {
    const first = await service.getQueue('');
    assert.equal(first.card.id, '1');
    assert.equal(first.card.isNew, true);
    assert.equal(first.counts.newToday, 2);

    const second = await service.rate({ id: '1', rating: 'good' });
    assert.equal(second.card.id, '2');
    assert.equal(second.counts.newDone, 1);
    assert.equal(second.counts.newToday, 1);

    const third = await service.rate({ id: '2', rating: 'good' });
    assert.equal(third.card, null);
    assert.equal(third.counts.newDone, 2);
    assert.equal(third.counts.newToday, 0);
    assert.equal(third.counts.fresh, 1);

    const file = await stored(dir);
    assert.equal(file.days[today].newDone, 2);
    const first1 = file.cards.find((item) => item.id === '1');
    assert.equal(first1.due, shiftDays(today, 1));
    assert.equal(first1.ivl, 1);
    assert.equal(first1.reps, 1);
  });
});

test('«снова» возвращает карточку сегодня и уменьшает лёгкость', async () => {
  const today = moscowToday();
  const yesterday = shiftDays(today, -1);
  const cards = [
    card('1', 'A', { due: yesterday, ivl: 10, reps: 3 }),
    card('2', 'A', { due: yesterday, ivl: 10, reps: 3 }),
  ];
  await withStore(cards, 2, async (service, dir) => {
    assert.equal((await service.getQueue('')).card.id, '1');

    const afterAgain = await service.rate({ id: '1', rating: 'again' });
    assert.equal(afterAgain.card.id, '2');
    assert.equal(afterAgain.counts.reviewsDone, 1);

    const afterGood = await service.rate({ id: '2', rating: 'good' });
    assert.equal(afterGood.card.id, '1');

    const file = await stored(dir);
    const lapsed = file.cards.find((item) => item.id === '1');
    assert.equal(lapsed.lapses, 1);
    assert.equal(lapsed.ease, 2.3);
    assert.equal(lapsed.due, today);
    assert.equal(lapsed.ivl, 0);
    assert.equal(lapsed.reps, 4);

    const passed = file.cards.find((item) => item.id === '2');
    assert.equal(passed.ivl, 25);
    assert.equal(passed.due, shiftDays(today, 25));
    assert.equal(passed.lapses, 0);
  });
});

test('«легко» увеличивает интервал и лёгкость', async () => {
  const today = moscowToday();
  await withStore([card('1', 'A', { due: shiftDays(today, -1), ivl: 10, reps: 2 })], 2, async (service, dir) => {
    const next = await service.rate({ id: '1', rating: 'easy' });
    assert.equal(next.card, null);

    const saved = (await stored(dir)).cards[0];
    assert.equal(saved.ease, 2.65);
    assert.equal(saved.ivl, 34);
    assert.equal(saved.due, shiftDays(today, 34));
  });
});

test('новая карточка с оценкой «снова» остаётся на сегодня', async () => {
  const today = moscowToday();
  await withStore([card('1', 'A')], 2, async (service, dir) => {
    const next = await service.rate({ id: '1', rating: 'again' });
    assert.equal(next.card.id, '1');
    assert.equal(next.card.isNew, false);
    assert.equal(next.counts.newDone, 1);

    const saved = (await stored(dir)).cards[0];
    assert.equal(saved.due, today);
    assert.equal(saved.lapses, 0);
    assert.equal(saved.ease, 2.5);
  });
});

test('оценки проверяются, чужой номер карточки не принимается', async () => {
  await withStore([card('1', 'A')], 2, async (service) => {
    throwsInvalid(() => service.rate({ id: '1', rating: 'отлично' }));
    await assert.rejects(service.rate({ id: 'нет', rating: 'good' }), (error) => error.code === 'invalid');
    throwsInvalid(() => service.rate({}));
  });
});

test('добавление карточки: текст экранируется, пустой вопрос отклоняется', async () => {
  await withStore([], 2, async (service, dir) => {
    const added = await service.add({ deck: '  Мои  ', front: 'Что такое <b>?', back: 'Ответ & всё\nвторая строка' });
    assert.equal(added.card.front, 'Что такое &lt;b&gt;?');
    assert.equal(added.card.back, 'Ответ &amp; всё<br>вторая строка');
    assert.equal(added.card.isNew, true);
    assert.equal(added.counts.total, 1);

    const saved = (await stored(dir)).cards[0];
    assert.equal(saved.deck, 'Мои');
    assert.equal(saved.due, '');
    assert.equal(saved.front, 'Что такое &lt;b&gt;?');

    throwsInvalid(() => service.add({ front: '   ' }));
    throwsInvalid(() => service.add({ front: 'x'.repeat(2001) }));
    throwsInvalid(() => service.add({ front: 'ок', back: 'y'.repeat(8001) }));
    throwsInvalid(() => service.add({ front: 42 }));

    const noDeck = await service.add({ front: 'Без колоды' });
    assert.equal(noDeck.decks[0].name, 'Без колоды');
    assert.equal(noDeck.decks[1].name, 'Мои');
  });
});

test('лимит новых карточек в день сохраняется и проверяется', async () => {
  await withStore([card('1', 'A')], 2, async (service, dir) => {
    throwsInvalid(() => service.setSettings({ newPerDay: 0 }));
    throwsInvalid(() => service.setSettings({ newPerDay: 201 }));
    throwsInvalid(() => service.setSettings({ newPerDay: 'abc' }));
    throwsInvalid(() => service.setSettings({}));

    const updated = await service.setSettings({ newPerDay: 5 });
    assert.equal(updated.newPerDay, 5);
    assert.equal((await stored(dir)).newPerDay, 5);
  });
});

test('из выдачи вырезаются скрипты и обработчики событий', async () => {
  const dirty = card('1', 'A', {
    front: '<img src="x" onerror="alert(1)">Что?',
    back: '<div onclick="alert(1)">ok</div><script>alert(2)</script><span style="color:red">цвет</span>',
  });
  await withStore([dirty], 2, async (service) => {
    const queue = await service.getQueue('');
    assert.equal(queue.card.front, 'Что?');
    assert.equal(queue.card.back, '<div>ok</div><span style="color: red">цвет</span>');
  });
});

test('без файла карточек очередь пустая, без папки — отказ', async () => {
  await withStore(null, 0, async (service) => {
    const queue = await service.getQueue('');
    assert.equal(queue.card, null);
    assert.deepEqual(queue.decks, []);
    assert.equal(queue.newPerDay, 20);
    assert.equal(queue.counts.total, 0);
  });

  const orphan = new CardsService({});
  await assert.rejects(orphan.getQueue(''), (error) => error.code === 'not_configured');
});

test('повреждённый файл карточек не роняет приложение', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fokus-cards-'));
  await writeFile(join(dir, 'fokus-cards.json'), '{ не json', 'utf8');
  try {
    const service = new CardsService({ dataRoot: dir });
    await assert.rejects(service.getQueue(''), (error) => error.code === 'files_unavailable');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
