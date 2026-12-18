import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { FocusService } from '../miniapp/node/focus-service.mjs';

const VARIABLE = 'FOKUS_DNYA_DATA_DIR';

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

const JOURNAL = [
  '# Журнал',
  '',
  '| Дата | Дело | Итог | Заметка |',
  '| --- | --- | --- | --- |',
  '| 2026-12-17 | Собрать сайт | сделано | без пропусков |',
  '',
].join('\n');

async function withFixture(run) {
  const dir = await mkdtemp(join(tmpdir(), 'fokus-dnya-'));
  const previous = process.env[VARIABLE];
  await writeFile(join(dir, 'ФОКУС.md'), FOCUS, 'utf8');
  await writeFile(join(dir, 'ЖУРНАЛ.md'), JOURNAL, 'utf8');
  process.env[VARIABLE] = dir;
  try {
    await run(dir, new FocusService());
  } finally {
    if (previous === undefined) delete process.env[VARIABLE];
    else process.env[VARIABLE] = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

test('without the folder variable the service reads nothing', async () => {
  const previous = process.env[VARIABLE];
  delete process.env[VARIABLE];
  try {
    await assert.rejects(async () => new FocusService().getState(), (error) => error.code === 'not_configured');
  } finally {
    if (previous !== undefined) process.env[VARIABLE] = previous;
  }
});

test('reads the task, priorities, inbox and journal from the configured folder', async () => {
  await withFixture(async (dir, service) => {
    const state = await service.getState();
    assert.equal(state.focus.task, 'Собрать сайт');
    assert.equal(state.focus.step, 'Открыть файл и написать заголовок');
    assert.equal(state.priorities.length, 2);
    assert.equal(state.priorities[0].current, true);
    assert.equal(state.priorities[1].current, false);
    assert.deepEqual(state.inbox, []);
    assert.equal(state.journal.length, 1);
    assert.equal(state.stats.done, 1);
    assert.equal((await readdir(dir)).sort().join(','), 'ЖУРНАЛ.md,ФОКУС.md');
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

    const afterJournal = await service.addJournal({ date: '2026-12-18', result: 'нулевой день', note: 'сил не было' });
    assert.equal(afterJournal.journal.length, 2);
    assert.equal(afterJournal.journal[1].result, 'нулевой день');
    assert.match(await readFile(join(dir, 'ЖУРНАЛ.md'), 'utf8'), /\| 2026-12-18 \| Показать сайт \| нулевой день \| сил не было \|/u);

    assert.equal((await readdir(dir)).sort().join(','), 'ЖУРНАЛ.md,ФОКУС.md');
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
