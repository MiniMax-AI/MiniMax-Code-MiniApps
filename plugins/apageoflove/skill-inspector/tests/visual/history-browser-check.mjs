// Browser check of the history flows: paging, search, source and date filters, favourites,
// select-all and bulk actions, the quick delete with undo, clear and retention. It runs at
// 1280×900, 620×900 and 390×844 in the light scheme and once more at 620×900 in the dark scheme.
//
//   node history-browser-check.mjs <package root> <output directory> <playwright module> <chromium>

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { start } from '../../miniapp/node/server.mjs';
import { createStore } from '../../miniapp/node/store.mjs';
import { parseGitHubUrl } from '../../miniapp/node/github.mjs';
import { filterHistory } from '../../miniapp/client/history-view.js';
import { buildZip, freePort } from '../helpers.mjs';

const root = process.argv[2];
const out = process.argv[3];
const playwrightPath = process.argv[4];
const { chromium } = await import(playwrightPath);
const packageVersion = JSON.parse(fs.readFileSync(path.join(root, '.minimax-plugin', 'plugin.json'), 'utf8')).version;
fs.mkdirSync(out, { recursive: true });

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-inspector-history-'));
const context = {
  pluginRoot: root,
  dataDir,
  listen: { host: '127.0.0.1', port: await freePort() },
  signal: new AbortController().signal,
  logger: { debug() {}, info() {}, warn() {}, error() {} },
};

// An offline stand-in for the GitHub downloader: same public contract, no network.
function injectedGitHubArchive({ dataDir: targetDir, url, scan }) {
  const parsed = parseGitHubUrl(url);
  const directory = fs.mkdtempSync(path.join(targetDir, 'github-injected-'));
  const file = path.join(directory, 'archive.zip');
  fs.writeFileSync(file, buildZip([{ name: 'repo/README.md', data: Buffer.from('# synthetic archive\n') }]));
  return Promise.resolve()
    .then(() => scan(file, { originalUrl: url, canonicalUrl: parsed.url, downloadUrl: parsed.downloadUrl }))
    .finally(() => fs.rmSync(directory, { recursive: true, force: true }));
}

const lifecycle = await start(context, { githubArchive: injectedGitHubArchive });
const base = `http://127.0.0.1:${context.listen.port}`;
const screenshots = [];

const pad = (value) => String(value).padStart(2, '0');
// A fixed instant in the middle of a UTC day, so the local calendar day is the same in most zones.
const localDay = (iso) => {
  const date = new Date(iso);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

// Fourteen reports: two scans of one folder (so the difference view has a pair), folders, GitHub
// URLs with a long name, and ZIP files. The index timestamps are then spread over seven days.
async function seedHistory() {
  const cleared = await fetch(`${base}/api/history`, { method: 'DELETE' });
  assert.equal(cleared.status, 200);
  const reset = await fetch(`${base}/api/history/retention`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ limit: 30 }),
  });
  assert.equal(reset.status, 200);
  const longSegment = 'long-segment-'.repeat(5);
  const sharedFolder = path.join(dataDir, 'shared-package');
  fs.mkdirSync(path.join(sharedFolder, 'miniapp', 'node'), { recursive: true });
  fs.writeFileSync(path.join(sharedFolder, 'miniapp', 'node', 'sample.mjs'), 'const root = process.env.MAVIS_HOME;\n');
  for (let index = 0; index < 14; index += 1) {
    let target;
    if (index < 2) {
      target = sharedFolder;
    } else if (index % 3 === 0) {
      const dir = path.join(dataDir, `synthetic-package-${index}`);
      fs.mkdirSync(path.join(dir, 'miniapp', 'node'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'miniapp', 'node', 'sample.mjs'), 'const root = process.env.MAVIS_HOME;\n');
      target = dir;
    } else if (index % 3 === 1) {
      target = `https://github.com/synthetic-owner/synthetic-repo-${index}-${longSegment}/tree/main`;
    } else {
      target = path.join(dataDir, `synthetic-${index}.zip`);
      fs.writeFileSync(target, buildZip([{ name: 'synthetic/README.md', data: Buffer.from('# synthetic zip\n') }]));
    }
    const response = await fetch(`${base}/api/scan`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: target }),
    });
    assert.equal(response.status, 200, await response.text());
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  const historyFile = path.join(dataDir, 'history.json');
  const history = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
  // history.json is kept oldest-last; stamp each report with a day two apart.
  const oldestFirst = [...history.entries].sort((a, b) => (a.scannedAt < b.scannedAt ? -1 : a.scannedAt > b.scannedAt ? 1 : 0));
  oldestFirst.forEach((entry, index) => {
    entry.scannedAt = `2026-12-${10 + Math.floor(index / 2)}T12:00:00.000Z`;
  });
  fs.writeFileSync(historyFile, `${JSON.stringify(history, null, 2)}\n`);
  const list = await (await fetch(`${base}/api/history`)).json();
  assert.equal(list.total, 14);
  return list;
}

function watchPage(page) {
  const errors = [];
  const remoteRequests = [];
  const historyRequests = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (!request.url().startsWith(base) && !request.url().startsWith('data:') && !request.url().startsWith('blob:')) {
      remoteRequests.push(request.url());
    }
    if (request.url().includes('/api/history?')) historyRequests.push(request.url());
  });
  return { errors, remoteRequests, historyRequests };
}

async function overflowEvidence(page, name) {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    offenders: [...document.querySelectorAll('body *')].filter((element) => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && (rect.right > document.documentElement.clientWidth + 1 || rect.left < -1);
    }).slice(0, 10).map((element) => `${element.tagName}.${element.className}`),
  }));
  assert.ok(overflow.scrollWidth <= overflow.clientWidth + 1, `${name}: horizontal overflow ${JSON.stringify(overflow)}`);
  return overflow;
}

async function shot(page, name) {
  const file = path.join(out, `${name}.png`);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: file });
  screenshots.push(path.basename(file));
}

async function waitForHistory(page) {
  const response = page.waitForResponse((item) => item.url().includes('/api/history?'));
  await page.goto(`${base}/inspector`, { waitUntil: 'networkidle' });
  return (await response).json();
}

async function rows(page) {
  return page.evaluate(() => [...document.querySelectorAll('.history-row')].map((row) => ({
    id: row.dataset.id,
    selected: row.dataset.selected,
    favorite: row.dataset.favorite,
    checked: row.querySelector('.history-check').checked,
    starPressed: row.querySelector('.history-favorite').getAttribute('aria-pressed'),
    starLabel: row.querySelector('.history-favorite').getAttribute('aria-label'),
    deleteLabel: row.querySelector('.history-delete').getAttribute('aria-label'),
    deleteHasText: [...row.querySelector('.history-delete').childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim() !== ''),
    deleteSvgs: row.querySelectorAll('.history-delete svg').length,
    path: row.querySelector('.history-open').textContent,
    title: row.querySelector('.history-open').title,
    meta: row.querySelector('.history-meta').textContent,
    columns: getComputedStyle(row).gridTemplateColumns.replace(/\([^)]*\)/gu, 'x').split(' ').filter(Boolean).length, columnText: getComputedStyle(row).gridTemplateColumns,
  })));
}

async function waitForRows(page, count) {
  await page.waitForFunction(
    (expected) => document.querySelectorAll('.history-row').length === expected && document.getElementById('history-toolbar').getAttribute('aria-busy') === 'false',
    count,
  );
}

async function statusNow(page) {
  return page.evaluate(() => ({
    text: document.getElementById('status').textContent,
    state: document.getElementById('status').dataset.state,
    actionShown: document.getElementById('status-action').hidden === false,
    actionText: document.getElementById('status-action').textContent,
    barEmpty: document.querySelector('.status-bar').classList.contains('is-empty'),
  }));
}

async function run(viewport, name, colorScheme) {
  const seeded = await seedHistory();
  const all = seeded.allEntries;
  const page = await browser.newPage({ viewport, colorScheme, reducedMotion: 'reduce' });
  const { errors, remoteRequests, historyRequests } = watchPage(page);
  const flows = [];
  const evidence = { name, viewport, colorScheme, flows, screenshots: [] };
  const before = screenshots.length;
  await waitForHistory(page);
  await page.locator('[data-tab="history"]').click();

  // The first page: ten rows in the agreed column order, each with the four controls.
  assert.equal(await page.locator('.history-row').count(), 10);
  const first = await rows(page);
  const offsets = await page.locator('.history-row').evaluateAll((items) => items.map((row) => {
    const path = row.querySelector('.history-path').getBoundingClientRect();
    const source = row.querySelector('.history-meta > span').getBoundingClientRect();
    return Math.abs(path.left - source.left);
  }));
  evidence.maxMetadataOffset = Math.max(...offsets);
  assert.ok(evidence.maxMetadataOffset <= 1, `${name}: path and metadata differ by ${evidence.maxMetadataOffset}px`);
  assert.equal(first[0].deleteSvgs, 1, `${name}: the trash button is one inline icon`);
  assert.equal(first[0].deleteHasText, false, `${name}: the trash button has no text`);
  assert.equal(first[0].deleteLabel, '删除这份报告');
  assert.equal(first[0].starLabel, '收藏这份报告');
  assert.equal(first[0].starPressed, 'false');
  assert.equal(first[0].title, first[0].path);
  assert.equal(first[0].columns, 4, `${name}: the row has four columns (${first[0].columnText})`);
  assert.deepEqual(await page.evaluate(() => [...document.querySelector('.history-row').children].map((child) => child.className)), ['history-check-cell', 'history-open', 'history-favorite', 'history-delete', 'history-meta']);
  for (const row of first) {
    assert.equal(row.meta.split(' · ').length, 3, `${name}: source, time and level counts (${row.meta})`);
    assert.match(row.meta, /^(目录|zip|GitHub) · \d{2}-\d{2} \d{2}:\d{2} · /u);
  }
  assert.equal(await page.locator('#history-count').textContent(), '14 / 14 份');
  assert.equal(await page.locator('#history-page').textContent(), '1 / 2 页');
  assert.equal(await page.locator('#history-prev').isDisabled(), true);
  assert.equal(await page.locator('#history-next').isDisabled(), false);
  const overflowFirst = await overflowEvidence(page, `${name} first page`);
  await shot(page, `history-${name}-first`);
  flows.push('paging');

  // Page two, then back.
  await page.locator('#history-next').click();
  await waitForRows(page, 4);
  assert.equal(await page.locator('#history-page').textContent(), '2 / 2 页');
  assert.equal(await page.locator('#history-next').isDisabled(), true);
  assert.equal(await page.locator('#history-prev').isDisabled(), false);
  await shot(page, `history-${name}-second`);
  await page.locator('#history-prev').click();
  await waitForRows(page, 10);

  // Search by keyword.
  const searchWait = page.waitForResponse((item) => item.url().includes('/api/history?') && item.url().includes('q=zip'));
  await page.fill('#history-search', 'zip');
  await searchWait;
  await page.waitForFunction(() => document.querySelectorAll('.history-row').length === 4);
  assert.ok((await rows(page)).every((row) => row.path.includes('zip')));
  assert.equal(await page.locator('#history-count').textContent(), '4 / 14 份');
  const clearWait = page.waitForResponse((item) => item.url().includes('/api/history?') && !item.url().includes('q=zip'));
  await page.fill('#history-search', '');
  await clearWait;
  await waitForRows(page, 10);
  flows.push('search');

  // Source filter.
  const zipWait = page.waitForResponse((item) => item.url().includes('/api/history?') && item.url().includes('source=zip'));
  await page.selectOption('#history-source', 'zip');
  await zipWait;
  await page.waitForFunction(() => document.querySelectorAll('.history-row').length === 4);
  assert.ok((await rows(page)).every((row) => row.meta.startsWith('zip · ')));
  const allWait = page.waitForResponse((item) => item.url().includes('/api/history?') && item.url().includes('source=all'));
  await page.selectOption('#history-source', 'all');
  await allWait;
  await waitForRows(page, 10);
  flows.push('source');

  // Date filter: a day with exactly two reports.
  const days = [...new Set(all.map((entry) => localDay(entry.scannedAt)))].sort();
  const day = days[2];
  const expected = filterHistory(all, { from: day, to: day }).map((entry) => entry.id);
  assert.equal(expected.length, 2, `the chosen day ${day} has two reports`);
  const dateWait = page.waitForResponse((item) => item.url().includes('/api/history?') && item.url().includes(`from=${day}`) && item.url().includes(`to=${day}`));
  await page.fill('#history-from', day);
  await page.fill('#history-to', day);
  await dateWait;
  await waitForRows(page, expected.length);
  assert.deepEqual((await rows(page)).map((row) => row.id), expected);
  assert.equal(await page.locator('#history-count').textContent(), `2 / 14 份`);
  await shot(page, `history-${name}-date-filter`);
  // Only the start date: everything from that day on.
  const fromWait = page.waitForResponse((item) => item.url().includes('/api/history?') && item.url().includes(`from=${day}`) && !item.url().includes('to='));
  await page.fill('#history-to', '');
  await fromWait;
  await page.waitForFunction((count) => document.querySelectorAll('.history-row').length === Math.min(10, count), filterHistory(all, { from: day }).length);
  // Start after end: no request, both boxes marked, the list stays.
  await page.check('#history-select-all');
  const beforeInvalid = (await rows(page)).map((row) => row.id);
  const requestsBeforeInvalid = historyRequests.length;
  await page.fill('#history-to', days[0]);
  assert.equal(await page.locator('#history-actions-bar').isVisible(), false);
  assert.equal(await page.locator('#history-select-all').isDisabled(), true);
  assert.equal(await page.locator('.history-check:checked').count(), 0);
  const invalid = await page.evaluate(() => ({
    fromInvalid: document.getElementById('history-from').getAttribute('aria-invalid'),
    toInvalid: document.getElementById('history-to').getAttribute('aria-invalid'),
    status: document.getElementById('status').textContent,
    state: document.getElementById('status').dataset.state,
    rowIds: [...document.querySelectorAll('.history-row')].map((row) => row.dataset.id),
  }));
  assert.equal(historyRequests.length, requestsBeforeInvalid, `${name}: a reversed range sends nothing`);
  assert.deepEqual([invalid.fromInvalid, invalid.toInvalid, invalid.status, invalid.state], ['true', 'true', '起始日期晚于结束日期', 'error']);
  assert.deepEqual(invalid.rowIds, beforeInvalid);
  await shot(page, `history-${name}-date-error`);
  // A 400 from the server keeps the list and shows its message.
  const dayWait = page.waitForResponse((item) => item.url().includes('/api/history?') && !item.url().includes('from=') && !item.url().includes('to='));
  await page.locator('#history-date-clear').click();
  await dayWait;
  assert.equal(await page.inputValue('#history-from'), '');
  assert.equal(await page.inputValue('#history-to'), '');
  assert.ok(!historyRequests.at(-1).includes('from=') && !historyRequests.at(-1).includes('to='), `${name}: the cleared request carries no dates`);
  await waitForRows(page, 10);
  assert.equal(await page.evaluate(() => document.getElementById('history-from').getAttribute('aria-invalid')), null);
  await page.locator('#history-next').click();
  await waitForRows(page, 4);
  const beforeReject = (await rows(page)).map((row) => row.id);
  const rejectWait = page.waitForResponse((item) => item.url().includes('/api/history?') && item.status() === 400);
  const rejectRoute = /\/api\/history\?/u;
  await page.route(rejectRoute, (route) => route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'invalid-date', message: '日期格式不对，请用 YYYY-MM-DD。' }) }), { times: 1 });
  await page.fill('#history-from', day);
  await rejectWait;
  await page.unroute(rejectRoute);
  await page.waitForFunction(() => document.querySelector('#history-toolbar').getAttribute('aria-busy') === 'false');
  const rejected = await page.evaluate(() => ({
    status: document.getElementById('status').textContent,
    state: document.getElementById('status').dataset.state,
    page: document.getElementById('history-page').textContent,
    ids: [...document.querySelectorAll('.history-row')].map((row) => row.dataset.id),
    from: document.getElementById('history-from').value,
  }));
  assert.deepEqual(rejected, {
    status: '日期格式不对，请用 YYYY-MM-DD。', state: 'error', page: '2 / 2 页', ids: beforeReject, from: '',
  }, `${name}: a refused date leaves the same four rows on page two and restores the date field`);
  evidence.rejectedDate = { page: rejected.page, sameRows: true, rows: rejected.ids.length };
  flows.push('date-filter');

  // Open a report from history: the difference pickers fill with the two scans of the shared folder.
  const shared = all.filter((entry) => entry.root === all.find((item) => item.kind === 'directory' && item.root.endsWith('shared-package'))?.root);
  assert.equal(shared.length, 2, 'two scans of one folder');
  const sharedRow = page.locator(`.history-row[data-id="${shared[0].id}"] .history-open`);
  if ((await sharedRow.count()) === 0) {
    await page.locator('#history-next').click();
    await page.waitForFunction(() => document.getElementById('history-page').textContent === '2 / 2 页');
  }
  await page.locator(`.history-row[data-id="${shared[0].id}"] .history-open`).click();
  await page.locator('#view-findings').waitFor({ state: 'visible' });
  await page.locator('[data-tab="history"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#diff-base option').length === 3);
  const diffOptions = await page.evaluate(() => [...document.querySelectorAll('#diff-base option')].map((option) => option.value));
  assert.deepEqual(diffOptions.slice(1).sort(), shared.map((entry) => entry.id).sort());
  await page.selectOption('#diff-base', shared[0].id);
  await page.locator('#history-prev').click();
  await waitForRows(page, 10);

  // Favourite: the star toggles in place, with no history request and no change to the difference picker.
  const historyCallsBefore = historyRequests.length;
  const targetRow = (await rows(page)).find((row) => row.id !== shared[0].id);
  const favouriteWait = page.waitForResponse((item) => item.url().endsWith('/api/history/favorite'));
  await page.locator(`.history-row[data-id="${targetRow.id}"] .history-favorite`).click();
  assert.equal((await favouriteWait).status(), 200);
  await page.waitForFunction((id) => document.querySelector(`.history-row[data-id="${id}"] .history-favorite`).getAttribute('aria-pressed') === 'true', targetRow.id);
  const toggled = (await rows(page)).find((row) => row.id === targetRow.id);
  assert.deepEqual([toggled.starPressed, toggled.starLabel, toggled.favorite], ['true', '取消收藏', 'true']);
  const starColor = await page.evaluate((id) => getComputedStyle(document.querySelector(`.history-row[data-id="${id}"] .history-favorite`)).color, targetRow.id);
  assert.equal(starColor, colorScheme === 'light' ? 'rgb(26, 26, 26)' : 'rgb(236, 236, 236)', `${name}: a favourite star is drawn in the body colour`);
  const starFill = await page.evaluate((id) => getComputedStyle(document.querySelector(`.history-row[data-id="${id}"] .history-favorite svg path`)).fill, targetRow.id);
  assert.equal(starFill, colorScheme === 'light' ? 'rgb(26, 26, 26)' : 'rgb(236, 236, 236)', `${name}: the favourite star is filled`);
  assert.equal(historyRequests.length, historyCallsBefore, `${name}: a favourite toggle does not reload the history`);
  assert.equal(await page.inputValue('#diff-base'), shared[0].id, `${name}: the difference picker keeps its value`);
  assert.equal(await page.locator('#history-confirm').isVisible(), false);
  await page.locator(`.history-row[data-id="${targetRow.id}"] .history-favorite`).click();
  await page.waitForFunction((id) => document.querySelector(`.history-row[data-id="${id}"] .history-favorite`).getAttribute('aria-pressed') === 'false', targetRow.id);
  assert.equal((await rows(page)).find((row) => row.id === targetRow.id).starLabel, '收藏这份报告');
  flows.push('favorite');

  // Only favourites.
  const favWait = page.waitForResponse((item) => item.url().includes('favorite=1'));
  await page.check('#history-favorite');
  await favWait;
  assert.equal(await page.locator('.history-row').count(), 0);
  assert.equal(await page.locator('#history-empty').textContent(), '这个筛选条件下没有报告');
  await page.uncheck('#history-favorite');
  await waitForRows(page, 10);
  // Mark one, then the filter shows it alone.
  const markWait = page.waitForResponse((item) => item.url().endsWith('/api/history/favorite'));
  await page.locator(`.history-row[data-id="${targetRow.id}"] .history-favorite`).click();
  await markWait;
  await page.waitForFunction((id) => document.querySelector(`.history-row[data-id="${id}"] .history-favorite`).getAttribute('aria-pressed') === 'true', targetRow.id);
  const onlyWait = page.waitForResponse((item) => item.url().includes('favorite=1'));
  await page.check('#history-favorite');
  await onlyWait;
  await waitForRows(page, 1);
  assert.equal((await rows(page))[0].id, targetRow.id);
  await shot(page, `history-${name}-favourites`);
  const uncheckWait = page.waitForResponse((item) => item.url().includes('/api/history?') && !item.url().includes('favorite=1'));
  await page.uncheck('#history-favorite');
  await uncheckWait;
  await waitForRows(page, 10);

  // Select all across pages: the bar appears, the checkboxes of both pages are ticked.
  await page.check('#history-select-all');
  assert.equal(await page.locator('#history-actions-bar').isVisible(), true);
  assert.equal(await page.locator('#history-selected-count').textContent(), '已选 14 份');
  assert.equal(await page.locator('#history-bulk-favorite').textContent(), '收藏');
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.history-row')].map((row) => row.dataset.selected)), Array(10).fill('true'));
  assert.equal(await page.evaluate(() => document.getElementById('history-select-all').indeterminate), false);
  // One row unticked: the select-all box turns indeterminate.
  await page.locator(`.history-row[data-id="${targetRow.id}"] .history-check`).uncheck();
  assert.equal(await page.locator('#history-selected-count').textContent(), '已选 13 份');
  assert.deepEqual(await page.evaluate(() => [document.getElementById('history-select-all').checked, document.getElementById('history-select-all').indeterminate]), [false, true]);
  await page.locator(`.history-row[data-id="${targetRow.id}"] .history-check`).check();
  assert.equal(await page.locator('#history-selected-count').textContent(), '已选 14 份');
  await page.locator('#history-next').click();
  await waitForRows(page, 4);
  assert.ok((await rows(page)).every((row) => row.checked === true), `${name}: page two is selected too`);
  await page.locator('#history-prev').click();
  await waitForRows(page, 10);
  assert.equal(await page.locator('#history-selected-count').textContent(), '已选 14 份');
  await shot(page, `history-${name}-selected`);
  // Scrolled to the last row the selection bar stays pinned under the tabs.
  const stickyBar = await page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    const bar = document.getElementById('history-actions-bar').getBoundingClientRect();
    const tabs = document.querySelector('.tabs').getBoundingClientRect();
    const last = document.querySelector('.history-row:last-child').getBoundingClientRect();
    return { scrollY: window.scrollY, barTop: Math.round(bar.top), barBottom: Math.round(bar.bottom), tabsBottom: Math.round(tabs.bottom), lastTop: Math.round(last.top), innerHeight: window.innerHeight };
  });
  assert.ok(stickyBar.scrollY > 0, `${name}: the history list scrolls`);
  assert.ok(Math.abs(stickyBar.barTop - stickyBar.tabsBottom) <= 1, `${name}: the selection bar stays pinned under the tabs (${stickyBar.barTop} vs ${stickyBar.tabsBottom})`);
  assert.ok(stickyBar.lastTop >= stickyBar.barBottom - 1, `${name}: the last row is below the selection bar`);
  await shot(page, `history-${name}-selected-scrolled`);
  await page.evaluate(() => window.scrollTo(0, 0));
  // Bulk favourite: the button becomes "取消收藏" once every selected report is a favourite.
  const bulkFavWait = page.waitForResponse((item) => item.url().endsWith('/api/history/favorite'));
  await page.locator('#history-bulk-favorite').click();
  assert.equal((await bulkFavWait).status(), 200);
  await page.waitForFunction(() => document.getElementById('history-bulk-favorite').textContent === '取消收藏');
  assert.equal(await page.locator('#history-selected-count').textContent(), '已选 14 份', `${name}: the selection stays after a bulk favourite`);
  assert.ok((await rows(page)).every((row) => row.starPressed === 'true'));
  const bulkUnfavWait = page.waitForResponse((item) => item.url().endsWith('/api/history/favorite'));
  await page.locator('#history-bulk-favorite').click();
  assert.equal((await bulkUnfavWait).status(), 200);
  await page.waitForFunction(() => document.getElementById('history-bulk-favorite').textContent === '收藏');
  await page.locator('#history-selection-clear').click();
  assert.equal(await page.locator('#history-actions-bar').isVisible(), false);
  assert.ok((await rows(page)).every((row) => row.checked === false && row.selected === 'false'));
  // Changing a filter clears the selection.
  await page.check('#history-select-all');
  assert.equal(await page.locator('#history-selected-count').textContent(), '已选 14 份');
  const sourceWait = page.waitForResponse((item) => item.url().includes('source=directory'));
  await page.selectOption('#history-source', 'directory');
  await sourceWait;
  assert.equal(await page.locator('#history-actions-bar').isVisible(), false);
  const sourceBack = page.waitForResponse((item) => item.url().includes('source=all'));
  await page.selectOption('#history-source', 'all');
  await sourceBack;
  await waitForRows(page, 10);
  flows.push('select-all');

  // Single quick delete: no confirmation, the row is gone, the status bar offers undo.
  const victim = (await rows(page)).find((row) => row.id !== shared[0].id);
  const deleteWait = page.waitForResponse((item) => item.url().endsWith(`/api/reports/${victim.id}`) && item.request().method() === 'DELETE');
  await page.locator(`.history-row[data-id="${victim.id}"] .history-delete`).click();
  assert.equal((await deleteWait).status(), 200);
  await page.waitForFunction(() => document.getElementById('history-count').textContent === '13 / 13 份');
  assert.equal(await page.locator('#history-confirm').isVisible(), false, `${name}: the quick delete opens no confirmation`);
  assert.equal(await page.locator(`.history-row[data-id="${victim.id}"]`).count(), 0);
  const afterDelete = await statusNow(page);
  assert.deepEqual([afterDelete.text, afterDelete.actionShown, afterDelete.actionText, afterDelete.barEmpty], ['已删除', true, '撤销', false]);
  await shot(page, `history-${name}-undo`);
  flows.push('quick-delete');
  const restoreWait = page.waitForResponse((item) => item.url().endsWith('/api/history/restore'));
  await page.locator('#status-action').click();
  const restored = await restoreWait;
  assert.deepEqual(await restored.json(), { restored: [victim.id] });
  await page.waitForFunction(() => document.getElementById('history-count').textContent === '14 / 14 份');
  await page.waitForFunction(() => document.getElementById('status').textContent === '已恢复');
  assert.equal(await page.locator(`.history-row[data-id="${victim.id}"]`).count(), 1);
  assert.equal((await statusNow(page)).actionShown, false);
  flows.push('undo');

  // Bulk delete of the whole list, then one undo brings all fourteen back.
  await page.check('#history-select-all');
  const bulkDeleteWait = page.waitForResponse((item) => item.url().endsWith('/api/history/delete'));
  await page.locator('#history-bulk-delete').click();
  const bulkResult = await (await bulkDeleteWait).json();
  assert.equal(bulkResult.deleted.length, 14);
  assert.deepEqual(bulkResult.missing, []);
  await page.waitForFunction(() => document.getElementById('history-count').textContent === '0 / 0 份');
  assert.equal(await page.locator('#history-empty').isVisible(), true);
  assert.equal(await page.locator('#history-empty').textContent(), '还没有历史');
  const afterBulk = await statusNow(page);
  assert.deepEqual([afterBulk.text, afterBulk.actionShown, afterBulk.actionText], ['已删除 14 份', true, '撤销']);
  assert.equal(await page.locator('#history-actions-bar').isVisible(), false);
  await shot(page, `history-${name}-bulk-delete-undo`);
  const restoreAllWait = page.waitForResponse((item) => item.url().endsWith('/api/history/restore'));
  await page.locator('#status-action').click();
  const restoreAll = await (await restoreAllWait).json();
  assert.equal(restoreAll.restored.length, 14);
  await waitForRows(page, 10);
  assert.equal(await page.locator('#history-count').textContent(), '14 / 14 份');
  await page.locator('#view-findings').waitFor({ state: 'visible' });
  assert.equal(await page.inputValue('#path-input'), shared[0].inputPath, 'undo reopens the report that was on screen');
  await page.locator('[data-tab="history"]').click();
  flows.push('bulk-delete');

  // Clear all: the confirmation names the count, cancel does nothing, confirm empties the list.
  await page.locator('#history-clear').click();
  assert.equal(await page.locator('#history-confirm').isVisible(), true);
  assert.match(await page.locator('#history-confirm-text').textContent(), /清空全部报告（14 份）？/u);
  assert.doesNotMatch(await page.textContent('#history-confirm-text'), /其中/u, 'no favourite count at zero');
  const confirmBorder = await page.locator('#history-confirm').evaluate((box) => getComputedStyle(box).borderLeftColor);
  assert.equal(confirmBorder, colorScheme === 'light' ? 'rgb(180, 35, 24)' : 'rgb(255, 123, 114)');
  await shot(page, `history-${name}-clear-confirm`);
  const requestsBeforeCancel = historyRequests.length;
  await page.locator('#history-confirm-cancel').click();
  assert.equal(await page.locator('#history-confirm').isVisible(), false);
  assert.equal(historyRequests.length, requestsBeforeCancel);
  assert.equal(await page.locator('.history-row').count(), 10);
  const clearAllWait = page.waitForResponse((item) => item.url().endsWith('/api/history') && item.request().method() === 'DELETE');
  await page.locator('#history-clear').click();
  await page.locator('#history-confirm-ok').click();
  assert.equal((await clearAllWait).status(), 200);
  await page.waitForFunction(() => document.getElementById('history-count').textContent === '0 / 0 份');
  assert.equal(await page.locator('#history-empty').textContent(), '还没有历史');
  assert.equal(await page.locator('#diff-base').inputValue(), '');
  assert.equal(await page.locator('#diff-head').inputValue(), '');
  assert.equal((await statusNow(page)).text, '全部报告已清空');
  flows.push('clear');

  // Retention: lowering it asks first and names how many reports go.
  await seedHistory();
  await waitForHistory(page);
  await page.locator('[data-tab="history"]').click();
  await page.locator('#history-next').click();
  await waitForRows(page, 4);
  await page.locator('#history-prev').click();
  await waitForRows(page, 10);
  await page.selectOption('#history-retention', '10');
  assert.equal(await page.locator('#history-confirm').isVisible(), true);
  assert.match(await page.locator('#history-confirm-text').textContent(), /把保留上限降到 10 份？超出的 4 份最旧报告及文件会立即删除，无法恢复$/u);
  assert.equal(await page.locator('#history-confirm-ok').textContent(), '按此上限保留');
  await shot(page, `history-${name}-retention-confirm`);
  await page.locator('#history-confirm-cancel').click();
  assert.equal(await page.inputValue('#history-retention'), '30', `${name}: cancelling puts the limit back`);
  const retentionWait = page.waitForResponse((item) => item.url().endsWith('/api/history/retention'));
  await page.selectOption('#history-retention', '10');
  await page.locator('#history-confirm-ok').click();
  const retentionResult = await (await retentionWait).json();
  assert.equal(retentionResult.removed.length, 4);
  await page.waitForFunction(() => document.getElementById('history-count').textContent === '10 / 10 份');
  assert.equal(await page.locator('#history-page').textContent(), '1 / 1 页');
  assert.equal((await statusNow(page)).text, '保留上限已改为 10 份');
  flows.push('retention');

  // At 1280 the undo button goes away after ten seconds and takes the message with it.
  if (name === 'wide') {
    const victimRow = (await rows(page))[0];
    const deleteWait2 = page.waitForResponse((item) => item.url().endsWith(`/api/reports/${victimRow.id}`) && item.request().method() === 'DELETE');
    await page.locator(`.history-row[data-id="${victimRow.id}"] .history-delete`).click();
    await deleteWait2;
    await page.waitForFunction(() => document.getElementById('status-action').hidden === false);
    await page.waitForFunction(() => document.getElementById('status-action').hidden === true, null, { timeout: 12_000 });
    const expired = await page.evaluate(() => ({
      text: document.getElementById('status').textContent,
      height: document.getElementById('status').getBoundingClientRect().height,
      barEmpty: document.querySelector('.status-bar').classList.contains('is-empty'),
    }));
    assert.deepEqual(expired, { text: '', height: 0, barEmpty: true }, 'the undo offer ends after ten seconds');
    evidence.undoExpiry = expired;
  }

  const overflow = await overflowEvidence(page, `${name} end`);
  assert.deepEqual(errors, [], `${name}: browser errors`);
  assert.deepEqual(remoteRequests, [], `${name}: no remote resources`);
  evidence.screenshots = screenshots.slice(before);
  evidence.overflow = { first: overflowFirst.offenders, end: overflow.offenders };
  await page.close();
  return evidence;
}

// Hold the next search response so even a fast loopback request has an observable pending state.
async function checkSearchSelection(browser) {
  const store = createStore(dataDir);
  const save = (root, minute) => {
    const report = {
      scannedAt: new Date(Date.UTC(2026, 11, 12, 12, minute)).toISOString(),
      input: { kind: 'directory', path: root, root },
      summary: { findings: 0, levels: {} },
    };
    return store.saveReport(report, JSON.stringify(report));
  };
  const alpha = Array.from({ length: 14 }, (_, i) => save(`/alpha test folder/${i}`, i));
  const beta = save('/beta', 14);
  const page = await browser.newPage({ viewport: { width: 620, height: 900 } });
  const { errors, remoteRequests } = watchPage(page);
  const writes = [];
  page.on('request', (request) => {
    if (request.method() === 'POST') writes.push([new URL(request.url()).pathname, request.postDataJSON().ids]);
  });
  await waitForHistory(page);
  await page.click('[data-tab="history"]');
  await page.fill('#history-search', 'alpha test folder');
  await page.waitForFunction(() => document.querySelector('#history-count').textContent === '14 / 15 份');
  await page.check('#history-select-all');
  await page.click('#history-next');
  await waitForRows(page, 4);
  assert.ok((await rows(page)).every((row) => row.checked && alpha.includes(row.id)));

  const gate = Promise.withResolvers();
  const waiting = page.waitForRequest(/\/api\/history\?q=beta&/u);
  await page.route(/\/api\/history\?q=beta&/u, async (route) => {
    await gate.promise;
    await route.continue();
  }, { times: 1 });
  const trySelect = () => page.evaluate(() => {
    const all = document.querySelector('#history-select-all');
    const hidden = document.querySelector('#history-actions-bar').hidden;
    all.click();
    return {
      disabled: all.disabled,
      hidden: hidden && document.querySelector('#history-actions-bar').hidden,
      checked: document.querySelectorAll('.history-check:checked').length,
    };
  });
  let debounce;
  let pending;
  try {
    await page.fill('#history-search', 'beta');
    debounce = await trySelect();
    await waiting;
    pending = await trySelect();
  } finally {
    gate.resolve();
  }
  const blocked = { disabled: true, hidden: true, checked: 0 };
  assert.deepEqual(debounce, blocked, 'selection clears immediately, before the search debounce');
  assert.deepEqual(pending, blocked, 'a pending search cannot select the preceding page');
  await waitForRows(page, 1);
  assert.equal((await rows(page))[0].id, beta);
  await page.check('#history-select-all');
  await page.click('#history-bulk-favorite');
  await page.waitForFunction(() => document.querySelector('#history-bulk-favorite').textContent === '取消收藏');
  await page.click('#history-clear');
  assert.match(await page.textContent('#history-confirm-text'), /其中 1 份收藏/u);
  await page.click('#history-confirm-cancel');
  await page.click('#history-bulk-delete');
  await waitForRows(page, 0);
  assert.deepEqual(writes, [['/api/history/favorite', [beta]], ['/api/history/delete', [beta]]]);
  assert.deepEqual(store.listHistory().matchedIds, alpha.reverse(), 'all fourteen previous matches remain');
  assert.deepEqual(errors, []);
  assert.deepEqual(remoteRequests, []);
  await page.close();
  return { debounce, pending, matchingWrites: writes.length, previousMatchesKept: alpha.length };
}

const records = [];
let searchSelection;
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], executablePath: process.argv[5] });
try {
  searchSelection = await checkSearchSelection(browser);
  records.push(await run({ width: 1280, height: 900 }, 'wide', 'light'));
  records.push(await run({ width: 620, height: 900 }, 'panel', 'light'));
  records.push(await run({ width: 390, height: 844 }, 'mobile', 'light'));
  records.push(await run({ width: 620, height: 900 }, 'panel-dark', 'dark'));
} finally {
  await browser.close();
  await lifecycle.dispose();
  fs.rmSync(dataDir, { recursive: true, force: true });
}

const result = { packageVersion, records, screenshots, searchSelection };
fs.writeFileSync(path.join(out, 'history-visual-result.json'), `${JSON.stringify(result, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(records.map((record) => ({ name: record.name, viewport: record.viewport.width, flows: record.flows.length, screenshots: record.screenshots.length })), null, 2)}\n`);
