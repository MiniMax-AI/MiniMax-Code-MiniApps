import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { FoodService } from '../miniapp/node/food-service.mjs';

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

async function withService(run, store) {
  const dir = await mkdtemp(join(tmpdir(), 'fokus-food-'));
  if (store !== undefined) {
    const text = typeof store === 'string' ? store : JSON.stringify(store);
    await writeFile(join(dir, 'fokus-food.json'), text, 'utf8');
  }
  try {
    await run(new FoodService({ dataRoot: dir }), dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function stored(dir) {
  return JSON.parse(await readFile(join(dir, 'fokus-food.json'), 'utf8'));
}

function throwsInvalid(fn) {
  assert.throws(fn, (error) => error.code === 'invalid');
}

test('без файла калорий день пустой', async () => {
  const today = moscowToday();
  await withService(async (service) => {
    const day = await service.getDay('');
    assert.equal(day.date, today);
    assert.equal(day.today, today);
    assert.equal(day.total, 0);
    assert.equal(day.norm, 0);
    assert.equal(day.left, null);
    assert.deepEqual(day.items, []);
    assert.equal(day.week.length, 7);
    assert.equal(day.week[6].date, today);
    assert.equal(day.week[0].date, shiftDays(today, -6));
    assert.equal(day.week[6].total, 0);
    assert.equal(day.week[6].isFuture, false);
  });
});

test('запись добавляется, сумма и неделя считаются', async () => {
  const today = moscowToday();
  await withService(async (service, dir) => {
    const first = await service.add({ name: 'Гречка, 200 г', kcal: 220, meal: 'обед' });
    assert.equal(first.total, 220);
    assert.equal(first.items.length, 1);
    assert.equal(first.items[0].name, 'Гречка, 200 г');
    assert.equal(first.items[0].meal, 'обед');
    assert.equal(first.items[0].source, 'manual');

    const second = await service.add({ name: 'Чай', kcal: 5 });
    assert.equal(second.total, 225);
    assert.equal(second.items.length, 2);
    assert.equal(second.items[1].meal, '');
    assert.equal(new Set(second.items.map((item) => item.id)).size, 2);
    assert.equal(second.week[6].total, 225);

    const file = await stored(dir);
    assert.equal(file.days[today].items.length, 2);
    assert.equal(file.version, 1);
  });
});

test('некорректная запись отклоняется и файл не создаётся', async () => {
  const today = moscowToday();
  await withService(async (service, dir) => {
    throwsInvalid(() => service.add({ name: '   ', kcal: 100 }));
    throwsInvalid(() => service.add({ name: 'Хлеб', kcal: 'много' }));
    throwsInvalid(() => service.add({ name: 'Хлеб', kcal: 5001 }));
    throwsInvalid(() => service.add({ name: 'Хлеб', kcal: 100, date: shiftDays(today, 1) }));
    throwsInvalid(() => service.add({ name: 'Хлеб', kcal: 100, date: '19.12.2026' }));
    throwsInvalid(() => service.add({ name: 'x'.repeat(201), kcal: 100 }));
    throwsInvalid(() => service.add({ name: 42, kcal: 100 }));
    throwsInvalid(() => service.getDay(shiftDays(today, 1)));

    await assert.rejects(readFile(join(dir, 'fokus-food.json')), (error) => error.code === 'ENOENT');
  });
});

test('запись в прошедший день не попадает в сегодня', async () => {
  const today = moscowToday();
  const past = shiftDays(today, -3);
  await withService(async (service) => {
    const added = await service.add({ date: past, name: 'Яблоко', kcal: 80, meal: 'перекус', source: 'photo' });
    assert.equal(added.date, past);
    assert.equal(added.total, 80);
    assert.equal(added.items[0].source, 'photo');
    assert.equal(added.week[6].date, past);

    const todayDay = await service.getDay('');
    assert.equal(todayDay.total, 0);
    assert.equal(todayDay.week.find((day) => day.date === past).total, 80);
    assert.equal((await service.getDay(past)).total, 80);
  });
});

test('запись удаляется, чужой номер отклоняется', async () => {
  await withService(async (service) => {
    const added = await service.add({ name: 'Суп', kcal: 300 });
    const id = added.items[0].id;
    const after = await service.remove({ id });
    assert.equal(after.total, 0);
    assert.deepEqual(after.items, []);
    await assert.rejects(service.remove({ id }), (error) => error.code === 'invalid');
  });
});

test('норма: 0 — без нормы, иначе остаток; границы проверяются', async () => {
  await withService(async (service, dir) => {
    throwsInvalid(() => service.setNorm({ norm: -1 }));
    throwsInvalid(() => service.setNorm({ norm: 10001 }));
    throwsInvalid(() => service.setNorm({ norm: 'abc' }));
    throwsInvalid(() => service.setNorm({}));

    const withNorm = await service.setNorm({ norm: 2000 });
    assert.equal(withNorm.norm, 2000);
    assert.equal(withNorm.left, 2000);

    await service.add({ name: 'Пицца', kcal: 2500 });
    const over = await service.getDay('');
    assert.equal(over.left, -500);

    const off = await service.setNorm({ norm: 0 });
    assert.equal(off.left, null);
    assert.equal(off.total, 2500);
    assert.equal((await stored(dir)).norm, 0);
  });
});

test('дни старше года подчищаются и не открываются', async () => {
  const today = moscowToday();
  const old = shiftDays(today, -400);
  const store = { version: 1, norm: 0, days: { [old]: { items: [{ id: '1', name: 'Старое', kcal: 100 }] } } };
  await withService(async (service, dir) => {
    await service.add({ name: 'Новое', kcal: 50 });
    const file = await stored(dir);
    assert.equal(file.days[old], undefined);
    assert.equal(file.days[today].items.length, 1);
    throwsInvalid(() => service.getDay(old));
  }, store);
});

test('повреждённые записи выбрасываются, остальные остаются', async () => {
  const today = moscowToday();
  const store = {
    version: 1,
    norm: 0,
    days: {
      [today]: {
        items: [
          { id: '1', name: 'Ок', kcal: 100 },
          { id: '2', name: '', kcal: 100 },
          { id: '3', name: 'Плохо', kcal: 'x' },
          { name: 'Без номера', kcal: 10 },
          'строка',
        ],
      },
    },
  };
  await withService(async (service) => {
    const day = await service.getDay('');
    assert.equal(day.items.length, 1);
    assert.equal(day.total, 100);
  }, store);
});

test('повреждённый файл и отсутствие папки не роняют приложение', async () => {
  await withService(async (service) => {
    await assert.rejects(service.getDay(''), (error) => error.code === 'files_unavailable');
  }, '{ не json');

  const orphan = new FoodService({});
  await assert.rejects(orphan.getDay(''), (error) => error.code === 'not_configured');
});
