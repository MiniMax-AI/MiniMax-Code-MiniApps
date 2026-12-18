import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { start } from '../miniapp/node/server.mjs';

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VARIABLE = 'FOKUS_DNYA_DATA_DIR';
const PORT = 47311;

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
  '',
  '## Свалка',
  '',
  '- (пусто)',
  '',
].join('\n');

const JOURNAL = ['# Журнал', '', '| Дата | Дело | Итог | Заметка |', '| --- | --- | --- | --- |', ''].join('\n');

async function withServer(run) {
  const dir = await mkdtemp(join(tmpdir(), 'fokus-dnya-http-'));
  await writeFile(join(dir, 'ФОКУС.md'), FOCUS, 'utf8');
  await writeFile(join(dir, 'ЖУРНАЛ.md'), JOURNAL, 'utf8');
  const previous = process.env[VARIABLE];
  process.env[VARIABLE] = dir;
  const controller = new AbortController();
  const runtime = await start({
    pluginId: 'fokus-dnya',
    pluginRoot: PACKAGE_ROOT,
    dataDir: dir,
    listen: { host: '127.0.0.1', port: PORT },
    signal: controller.signal,
    logger: { info() {}, warn() {} },
  });
  const base = 'http://127.0.0.1:' + PORT;
  try {
    await run(base, dir);
  } finally {
    controller.abort();
    await runtime.dispose();
    if (previous === undefined) delete process.env[VARIABLE];
    else process.env[VARIABLE] = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

test('the page and its routes answer over HTTP', async () => {
  await withServer(async (base) => {
    const page = await fetch(base + '/');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Фокус дня/u);

    const state = await (await fetch(base + '/api/state')).json();
    assert.equal(state.focus.task, 'Собрать сайт');
    assert.equal(state.plan, null);

    const tomorrow = shiftDays(moscowToday(), 1);
    const saved = await fetch(base + '/api/plan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        date: tomorrow,
        task: 'Показать сайт',
        why: 'Чтобы заказчик увидел работу',
        step: 'Открыть файл',
        min: 'Написать абзац',
        morning: 'Подъём в 7:00',
        day: 'Ученики',
        evening: 'План на послезавтра',
      }),
    });
    assert.equal(saved.status, 200);
    const afterPlan = await saved.json();
    assert.equal(afterPlan.tomorrow.task, 'Показать сайт');
    assert.equal(afterPlan.tomorrow.evening, 'План на послезавтра');

    const marked = await fetch(base + '/api/journal', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ date: tomorrow, result: 'сделано' }),
    });
    assert.equal(marked.status, 400);

    const shift = await fetch(base + '/api/shift', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ on: true }),
    });
    assert.equal((await shift.json()).shift, true);

    const bad = await fetch(base + '/api/plan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ date: tomorrow, task: '   ' }),
    });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error, 'invalid');

    const missing = await fetch(base + '/api/nothing', { method: 'POST' });
    assert.equal(missing.status, 404);
  });
});
