import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  WorkoutService,
  CIRCUIT,
  WARMUP,
  WORK_SECONDS,
  REST_SECONDS,
  ROUND_REST_SECONDS,
  MAX_ROUNDS,
  planSeconds,
  warmupSeconds,
  circuitSeconds,
} from '../miniapp/node/workout-service.mjs';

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
  const dir = await mkdtemp(join(tmpdir(), 'fokus-workout-'));
  if (store !== undefined) {
    const text = typeof store === 'string' ? store : JSON.stringify(store);
    await writeFile(join(dir, 'fokus-workout.json'), text, 'utf8');
  }
  try {
    await run(new WorkoutService({ dataRoot: dir }), dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function stored(dir) {
  return JSON.parse(await readFile(join(dir, 'fokus-workout.json'), 'utf8'));
}

function throwsInvalid(fn) {
  assert.throws(fn, (error) => error.code === 'invalid');
}

test('в программе 12 упражнений по 30 секунд и разминка', () => {
  assert.equal(CIRCUIT.length, 12);
  assert.equal(WORK_SECONDS, 30);
  assert.equal(REST_SECONDS, 10);
  assert.equal(MAX_ROUNDS, 3);
  assert.equal(new Set(CIRCUIT.map((item) => item.id)).size, 12);
  assert.ok(CIRCUIT.every((item) => item.name && item.note && item.focus));
  assert.ok(CIRCUIT.some((item) => item.focus === 'руки'));
  assert.ok(CIRCUIT.some((item) => item.focus === 'пресс'));
  assert.ok(WARMUP.length >= 3);
  assert.ok(WARMUP.every((item) => item.seconds > 0 && item.name && item.note));
  assert.equal(circuitSeconds(), 12 * 30 + 11 * 10);
  assert.equal(warmupSeconds(), WARMUP.reduce((sum, item) => sum + item.seconds, 0));
});

test('длительность считается по кругам, разминке и паузам между кругами', () => {
  assert.equal(planSeconds(1, false), 470);
  assert.equal(planSeconds(1, true), 470 + warmupSeconds());
  assert.equal(planSeconds(2, false), 470 * 2 + ROUND_REST_SECONDS);
  assert.equal(planSeconds(3, false), 470 * 3 + ROUND_REST_SECONDS * 2);
  assert.ok(planSeconds(3, true) <= 30 * 60 + 60);
  throwsInvalid(() => planSeconds(0, false));
  throwsInvalid(() => planSeconds(4, false));
  throwsInvalid(() => planSeconds('два', false));
  throwsInvalid(() => planSeconds(1.5, false));
});

test('без файла журнала день пустой, программа приходит целиком', async () => {
  const today = moscowToday();
  await withService(async (service) => {
    const day = await service.getDay('');
    assert.equal(day.date, today);
    assert.equal(day.today, today);
    assert.equal(day.entry, null);
    assert.deepEqual(day.journal, []);
    assert.equal(day.week.length, 7);
    assert.equal(day.week[6].date, today);
    assert.equal(day.week[0].date, shiftDays(today, -6));
    assert.equal(day.week[6].minutes, 0);
    assert.deepEqual(day.stats, { total: 0, totalMinutes: 0, weekCount: 0, weekMinutes: 0 });
    assert.equal(day.program.circuit.length, 12);
    assert.equal(day.program.workSeconds, 30);
    assert.equal(day.program.restSeconds, 10);
    assert.deepEqual(day.program.plans.map((plan) => plan.rounds), [1, 2, 3]);
    assert.equal(day.program.plans[0].seconds, 470);
    assert.equal(day.program.plans[2].withWarmupSeconds, planSeconds(3, true));
  });
});

test('тренировка отмечается, неделя и итоги считаются', async () => {
  const today = moscowToday();
  await withService(async (service, dir) => {
    const done = await service.complete({ rounds: 2, warmup: true });
    assert.equal(done.date, today);
    assert.equal(done.entry.rounds, 2);
    assert.equal(done.entry.warmup, true);
    assert.equal(done.entry.seconds, planSeconds(2, true));
    assert.equal(done.entry.minutes, Math.round(planSeconds(2, true) / 60));
    assert.equal(done.week[6].rounds, 2);
    assert.equal(done.stats.total, 1);
    assert.equal(done.stats.weekCount, 1);
    assert.equal(done.journal.length, 1);
    assert.equal(done.journal[0].date, today);

    const past = shiftDays(today, -3);
    const second = await service.complete({ date: past, rounds: 1, warmup: false });
    assert.equal(second.date, past);
    assert.equal(second.entry.seconds, 470);
    assert.equal(second.stats.total, 2);
    assert.equal(second.stats.weekCount, 2);
    assert.equal(second.week.find((day) => day.date === past).minutes, 8);
    assert.deepEqual(second.journal.map((row) => row.date), [today, past]);

    const file = await stored(dir);
    assert.equal(file.version, 1);
    assert.equal(file.days[today].rounds, 2);
    assert.equal(file.days[past].seconds, 470);

    const again = await service.complete({ rounds: 1, warmup: false });
    assert.equal(again.stats.total, 2);
    assert.equal(again.entry.rounds, 1);
  });
});

test('некорректная отметка отклоняется и файл не создаётся', async () => {
  const today = moscowToday();
  await withService(async (service, dir) => {
    throwsInvalid(() => service.complete({ rounds: 0 }));
    throwsInvalid(() => service.complete({ rounds: 4 }));
    throwsInvalid(() => service.complete({ rounds: 'много' }));
    throwsInvalid(() => service.complete({}));
    throwsInvalid(() => service.complete({ rounds: 1, date: shiftDays(today, 1) }));
    throwsInvalid(() => service.complete({ rounds: 1, date: '19.12.2026' }));
    throwsInvalid(() => service.getDay(shiftDays(today, 1)));

    await assert.rejects(readFile(join(dir, 'fokus-workout.json')), (error) => error.code === 'ENOENT');
  });
});

test('отметка снимается, повторное снятие отклоняется', async () => {
  await withService(async (service) => {
    await service.complete({ rounds: 1, warmup: false });
    const cleared = await service.remove({});
    assert.equal(cleared.entry, null);
    assert.equal(cleared.stats.total, 0);
    await assert.rejects(service.remove({}), (error) => error.code === 'invalid');
  });
});

test('дни старше года подчищаются и не открываются', async () => {
  const today = moscowToday();
  const old = shiftDays(today, -400);
  const store = { version: 1, days: { [old]: { rounds: 1, warmup: false, seconds: 470 } } };
  await withService(async (service, dir) => {
    await service.complete({ rounds: 1, warmup: false });
    const file = await stored(dir);
    assert.equal(file.days[old], undefined);
    assert.equal(file.days[today].rounds, 1);
    throwsInvalid(() => service.getDay(old));
  }, store);
});

test('повреждённые записи выбрасываются, остальные остаются', async () => {
  const today = moscowToday();
  const store = {
    version: 1,
    days: {
      [today]: { rounds: 2, warmup: true, seconds: 1290 },
      [shiftDays(today, -1)]: { rounds: 9, warmup: false, seconds: 470 },
      [shiftDays(today, -2)]: { rounds: 1, warmup: false, seconds: 'долго' },
      [shiftDays(today, -3)]: 'строка',
      'вчера': { rounds: 1, warmup: false, seconds: 470 },
    },
  };
  await withService(async (service) => {
    const day = await service.getDay('');
    assert.equal(day.stats.total, 1);
    assert.equal(day.entry.rounds, 2);
    assert.equal(day.journal.length, 1);
  }, store);
});

test('повреждённый файл и отсутствие папки не роняют приложение', async () => {
  await withService(async (service) => {
    await assert.rejects(service.getDay(''), (error) => error.code === 'files_unavailable');
  }, '{ не json');

  const orphan = new WorkoutService({});
  await assert.rejects(orphan.getDay(''), (error) => error.code === 'not_configured');
});
