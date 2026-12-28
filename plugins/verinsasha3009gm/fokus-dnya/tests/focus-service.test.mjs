import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { FocusService } from '../miniapp/node/focus-service.mjs';

const VARIABLE = 'FOKUS_DNYA_DATA_DIR';

test('without the folder variable the service reads nothing', async () => {
  const previous = process.env[VARIABLE];
  delete process.env[VARIABLE];
  try {
    await assert.rejects(async () => new FocusService().getState(), (error) => error.code === 'not_configured');
  } finally {
    if (previous !== undefined) process.env[VARIABLE] = previous;
  }
});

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

const TODAY = moscowToday();
const TWO_DAYS_AGO = shiftDays(TODAY, -2);
const YESTERDAY = shiftDays(TODAY, -1);
const THREE_DAYS_AGO = shiftDays(TODAY, -3);
const TOMORROW = shiftDays(TODAY, 1);

const FOCUS = [
  '# Фокус',
  '',
  '## Дело недели',
  '',
  '**Дело:** Собрать сайт',
  '**Зачем:** Чтобы заказчик увидел работу',
  '**Первый шаг ≤ 10 минут:** Открыть файл и написать заголовок',
  '**Минимальная версия на нулевой день:** Написать один абзац',
  '',
  '## Приоритеты',
  '',
  '1. **Режим** — лечь до 23:30 **Сейчас в фокусе.**',
  '2. **Сайт** — довести до показа',
  '',
  '## Свалка',
  '',
  '- (пусто)',
  '',
].join('\n');

const SYSTEM = [
  '# Система',
  '',
  '## Диагноз',
  '',
  '1. Энергия — узкое место.',
  '',
  '## Правила',
  '',
  '1. **Одно дело в день.** Не список.',
  '2. **Якорь — 7:00.**',
  '   Подъём в 7:00.',
  '',
  '## Как идёт день',
  '',
  '- Вечер: выбираем дело.',
  '- Утро: 30 минут.',
  '',
  '## Чего не делаем',
  '',
  '- Не держим больше одного фокуса.',
  '',
].join('\n');

const JOURNAL = [
  '# Журнал',
  '',
  '| Дата | Дело | Итог | Заметка |',
  '| --- | --- | --- | --- |',
  '| ' + TWO_DAYS_AGO + ' | Собрать сайт | сделано | без пропусков |',
  '| ' + YESTERDAY + ' | Собрать сайт | нет | смена |',
  '',
].join('\n');

async function withFixture(run) {
  const dir = await mkdtemp(join(tmpdir(), 'fokus-dnya-'));
  await writeFile(join(dir, 'ФОКУС.md'), FOCUS, 'utf8');
  await writeFile(join(dir, 'ЖУРНАЛ.md'), JOURNAL, 'utf8');
  await writeFile(join(dir, 'СИСТЕМА.md'), SYSTEM, 'utf8');
  try {
    await run(dir, new FocusService({ dataRoot: dir }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('reads the task, priorities, inbox, journal, week and rules', async () => {
  await withFixture(async (dir, service) => {
    const state = await service.getState();
    assert.equal(state.focus.task, 'Собрать сайт');
    assert.equal(state.focus.step, 'Открыть файл и написать заголовок');
    assert.equal(state.priorities.length, 2);
    assert.equal(state.priorities[0].current, true);
    assert.deepEqual(state.inbox, []);
    assert.equal(state.journal.length, 2);
    assert.equal(state.stats.done, 1);
    assert.equal(state.shift, false);
    assert.equal(state.plan, null);
    assert.equal(state.tomorrow, null);
    assert.equal(state.tomorrowDate, TOMORROW);

    assert.equal(state.week.days.length, 7);
    assert.equal(state.week.days[6].date, TODAY);
    assert.equal(state.week.done, 1);
    assert.equal(state.week.missed, 1);
    assert.equal(state.week.unmarked, 5);

    assert.deepEqual(state.rules.map((group) => group.title), ['Правила', 'Как идёт день', 'Чего не делаем']);
    assert.deepEqual(state.rules[0].items, ['Одно дело в день. Не список.', 'Якорь — 7:00. Подъём в 7:00.']);
    assert.deepEqual(state.rules[1].items, ['Вечер: выбираем дело.', 'Утро: 30 минут.']);

    assert.deepEqual((await readdir(dir)).sort(), ['ЖУРНАЛ.md', 'СИСТЕМА.md', 'ФОКУС.md']);
  });
});

test('inbox, priority, task and journal edits reach the files and leave no temporary file', async () => {
  await withFixture(async (dir, service) => {
    const afterAdd = await service.addInbox('Купить бумагу');
    assert.deepEqual(afterAdd.inbox, ['Купить бумагу']);

    const afterRemove = await service.removeInbox(0);
    assert.deepEqual(afterRemove.inbox, []);
    assert.match(await readFile(join(dir, 'ФОКУС.md'), 'utf8'), /- \(пусто\)/u);

    const afterPriority = await service.setPriority(1);
    assert.equal(afterPriority.priorities[1].current, true);
    assert.equal(afterPriority.priorities[0].current, false);

    const afterFocus = await service.updateFocus({
      task: 'Показать сайт',
      why: 'Чтобы заказчик увидел работу',
      step: 'Открыть файл и написать заголовок',
      min: 'Написать один абзац',
    });
    assert.equal(afterFocus.focus.task, 'Показать сайт');

    const afterJournal = await service.addJournal({ date: TODAY, result: 'нулевой день', note: 'сил не было' });
    assert.equal(afterJournal.journal.length, 3);
    assert.match(
      await readFile(join(dir, 'ЖУРНАЛ.md'), 'utf8'),
      new RegExp('\\| ' + TODAY + ' \\| Показать сайт \\| нулевой день \\| сил не было \\|', 'u')
    );

    assert.deepEqual((await readdir(dir)).sort(), ['ЖУРНАЛ.md', 'СИСТЕМА.md', 'ФОКУС.md']);
  });
});

test('a past day gets a new row and the same day is updated in place', async () => {
  await withFixture(async (dir, service) => {
    const created = await service.addJournal({ date: THREE_DAYS_AGO, result: 'нулевой день', note: 'сил не было' });
    const row = created.journal.find((item) => item.date === THREE_DAYS_AGO);
    assert.equal(row.task, 'Собрать сайт');
    assert.equal(row.result, 'нулевой день');

    const updated = await service.addJournal({ date: THREE_DAYS_AGO, result: 'сделано', note: '' });
    assert.equal(updated.journal.length, created.journal.length);
    const same = updated.journal.find((item) => item.date === THREE_DAYS_AGO);
    assert.equal(same.result, 'сделано');
    assert.equal(same.note, '');

    const renamed = await service.addJournal({ date: THREE_DAYS_AGO, result: 'сделано', note: '', task: 'Другое дело' });
    assert.equal(renamed.journal.find((item) => item.date === THREE_DAYS_AGO).task, 'Другое дело');

    await assert.rejects(
      async () => service.addJournal({ date: TOMORROW, result: 'сделано' }),
      (error) => error.code === 'invalid'
    );
    await assert.rejects(
      async () => service.addJournal({ date: '19.12.2026', result: 'сделано' }),
      (error) => error.code === 'invalid'
    );
  });
});

test('the shift flag is stored next to the system files and cleared on request', async () => {
  await withFixture(async (dir, service) => {
    const on = await service.setShift({ on: true });
    assert.equal(on.shift, true);
    const stored = JSON.parse(await readFile(join(dir, 'fokus-data.json'), 'utf8'));
    assert.deepEqual(stored.shiftDays, [TODAY]);

    const off = await service.setShift({ on: false });
    assert.equal(off.shift, false);
    const cleared = JSON.parse(await readFile(join(dir, 'fokus-data.json'), 'utf8'));
    assert.deepEqual(cleared.shiftDays, []);

    await assert.rejects(
      async () => service.setShift({ on: true, date: TOMORROW }),
      (error) => error.code === 'invalid'
    );
    assert.deepEqual((await readdir(dir)).sort(), ['fokus-data.json', 'ЖУРНАЛ.md', 'СИСТЕМА.md', 'ФОКУС.md']);
  });
});

test('the rules block is empty when the system file is missing', async () => {
  await withFixture(async (dir, service) => {
    await rm(join(dir, 'СИСТЕМА.md'));
    const state = await service.getState();
    assert.deepEqual(state.rules, []);
    assert.equal(state.focus.task, 'Собрать сайт');
  });
});

test('invalid input is refused before anything is written', async () => {
  await withFixture(async (dir, service) => {
    await assert.rejects(async () => service.updateFocus({ task: '   ' }), (error) => error.code === 'invalid');
    await assert.rejects(async () => service.setPriority(7), (error) => error.code === 'invalid');
    await assert.rejects(async () => service.addJournal({ result: 'как-то' }), (error) => error.code === 'invalid');
    assert.equal(await readFile(join(dir, 'ФОКУС.md'), 'utf8'), FOCUS);
    assert.equal(await readFile(join(dir, 'ЖУРНАЛ.md'), 'utf8'), JOURNAL);
  });
});

test('a plan is stored per date, becomes the task of the day and fills the journal row', async () => {
  await withFixture(async (dir, service) => {
    const saved = await service.savePlan({
      date: TOMORROW,
      task: 'Показать сайт',
      why: 'Чтобы заказчик увидел работу',
      step: 'Открыть файл',
      min: 'Написать абзац',
      morning: 'Подъём в 7:00',
      day: 'Ученики',
      evening: 'План на послезавтра',
    });
    assert.equal(saved.tomorrow.task, 'Показать сайт');
    assert.equal(saved.tomorrow.morning, 'Подъём в 7:00');
    assert.equal(saved.plan, null);

    const todayPlan = await service.savePlan({
      date: TODAY,
      task: 'Позвонить заказчику',
      why: '',
      step: '',
      min: '',
      morning: '',
      day: '',
      evening: '',
    });
    assert.equal(todayPlan.plan.task, 'Позвонить заказчику');

    const marked = await service.addJournal({ date: TODAY, result: 'сделано', note: '' });
    assert.equal(marked.journal.find((row) => row.date === TODAY).task, 'Позвонить заказчику');

    await assert.rejects(async () => service.savePlan({ date: YESTERDAY, task: 'Что-то' }), (error) => error.code === 'invalid');
    await assert.rejects(async () => service.savePlan({ date: shiftDays(TODAY, 15), task: 'Что-то' }), (error) => error.code === 'invalid');
    await assert.rejects(async () => service.savePlan({ date: TODAY, task: '   ' }), (error) => error.code === 'invalid');

    const stored = JSON.parse(await readFile(join(dir, 'fokus-data.json'), 'utf8'));
    assert.deepEqual(Object.keys(stored.plans).sort(), [TODAY, TOMORROW].sort());
  });
});
