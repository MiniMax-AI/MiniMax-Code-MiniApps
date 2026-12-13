import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { boot, get, post } from './helpers.mjs';

const home = await fs.mkdtemp(path.join(os.tmpdir(), 'bunny-empty-'));
const panel = await boot({ home });

after(async () => {
  await panel.handle.dispose();
  await fs.rm(home, { recursive: true, force: true });
});

test('空态：没有 Bunny 数据时如实报读不到，不假装成空列表', async () => {
  const routes = ['/api/home', '/api/pulse', '/api/needs', '/api/tasks', '/api/calendar', '/api/calendar/day', '/api/spaces'];
  for (const route of routes) {
    const res = await get(panel.port, route);
    assert.equal(res.status, 503, `${route} 应为 503，实际 ${res.status}`);
    assert.equal(res.body.error.code, 'SOURCE_UNAVAILABLE', `${route} 应报 SOURCE_UNAVAILABLE`);
    assert.equal(res.body.sources.bunny.exists, false);
    assert.equal(res.body.sources.runtime.exists, false);
  }
  const search = await post(panel.port, '/api/search', { query: '随便什么' });
  assert.equal(search.status, 503);
});

test('空态：设置页与偏好照常可用，页面照常打开', async () => {
  const runtime = await get(panel.port, '/api/runtime');
  assert.equal(runtime.status, 200);
  assert.equal(runtime.body.sources.bunny.ok, false);
  assert.equal(runtime.body.sources.runtime.ok, false);
  assert.equal(runtime.body.sources.mirror.ok, false);
  assert.equal(runtime.body.counts, null);

  const prefs = await post(panel.port, '/api/prefs', { theme: 'light' });
  assert.equal(prefs.status, 200);
  assert.equal((await get(panel.port, '/api/prefs')).body.theme, 'light');

  const page = await get(panel.port, '/dashboard');
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('Bunny 空间站'));
});
