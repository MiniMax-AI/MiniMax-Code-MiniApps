// Browser check of the overview and the findings list, run against a synthetic report with the
// shape of a real scan. It measures the page instead of trusting it: the height of each view at
// 620px, the colours and font sizes that are actually computed, and the control heights.
//
//   node overview-browser-check.mjs <package root> <output directory> <playwright module> <chromium>

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { start } from '../../miniapp/node/server.mjs';
import { createStore } from '../../miniapp/node/store.mjs';
import { freePort } from '../helpers.mjs';
import { formatScanTime } from '../../miniapp/client/history-view.js';
import { groupCoverage, mergeCommands } from '../../miniapp/client/report-view.js';
import { SAMPLE, SAMPLE_PATH, SAMPLE_SCANNED_AT, buildSyntheticReport } from './synthetic-sample.mjs';

const root = process.argv[2];
const out = process.argv[3];
const playwrightPath = process.argv[4];
const { chromium } = await import(playwrightPath);
const packageVersion = JSON.parse(fs.readFileSync(path.join(root, '.minimax-plugin', 'plugin.json'), 'utf8')).version;
fs.mkdirSync(out, { recursive: true });

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-inspector-overview-'));
const context = {
  pluginRoot: root,
  dataDir,
  listen: { host: '127.0.0.1', port: await freePort() },
  signal: new AbortController().signal,
  logger: { debug() {}, info() {}, warn() {}, error() {} },
};

// The sample is stored the way a scan stores it, so the page opens it from its history row.
const sample = buildSyntheticReport();
createStore(dataDir).saveReport(sample.report, sample.text);
const firstCommand = mergeCommands(sample.report.commands)[0];
const lifecycle = await start(context);
const base = `http://127.0.0.1:${context.listen.port}`;
const screenshots = [];
const evidence = { packageVersion, sample: SAMPLE, screenshots };

const LIGHT = ['#ffffff', '#f4f4f4', '#e8e8e8', '#1a1a1a', '#5c5c5c', '#767676', '#e0e0e0', '#8c8c8c', '#000000', '#333333', '#b42318', '#7f6000', 'transparent'];
const DARK = ['#1a1a1a', '#242424', '#262626', '#2e2e2e', '#383838', '#ececec', '#a8a8a8', '#8c8c8c', '#3a3a3a', '#7a7a7a', '#ffffff', '#cfcfcf', '#ff7b72', '#d4a72c', 'transparent'];
const HUED = { light: ['#b42318', '#7f6000'], dark: ['#ff7b72', '#d4a72c'] };

function watchPage(page) {
  const errors = [];
  const remoteRequests = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (!request.url().startsWith(base) && !request.url().startsWith('data:') && !request.url().startsWith('blob:')) {
      remoteRequests.push(request.url());
    }
  });
  return { errors, remoteRequests };
}

// Everything the stylesheet decides, read back from the rendered page.
function auditPage(options) {
  const allowed = options.allowed;
  const hued = options.hued;
  const toHex = (value) => {
    const match = /^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\s*\)$/u.exec(value);
    if (match === null) return value;
    if (match[4] !== undefined && Number(match[4]) === 0) return 'transparent';
    return `#${[match[1], match[2], match[3]].map((part) => Number(part).toString(16).padStart(2, '0')).join('')}`;
  };
  const describe = (element) => `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${[...element.classList].map((name) => `.${name}`).join('')}`;
  const visible = (element) => {
    if (['OPTION', 'OPTGROUP', 'SCRIPT', 'STYLE', 'TEMPLATE'].includes(element.tagName)) return false;
    if (typeof element.checkVisibility === 'function') return element.checkVisibility({ visibilityProperty: true, opacityProperty: false });
    return element.getClientRects().length > 0;
  };
  const colourOffenders = [];
  const hueOffenders = [];
  const fontOffenders = [];
  const controls = [];
  const sizes = new Set();
  let checked = 0;
  for (const element of document.querySelectorAll('body *')) {
    if (!visible(element)) continue;
    checked += 1;
    const style = getComputedStyle(element);
    const values = {
      color: toHex(style.color),
      background: toHex(style.backgroundColor),
      borderTop: toHex(style.borderTopColor),
      borderRight: toHex(style.borderRightColor),
      borderBottom: toHex(style.borderBottomColor),
      borderLeft: toHex(style.borderLeftColor),
      outline: toHex(style.outlineColor),
      decoration: toHex(style.textDecorationColor),
    };
    for (const [property, value] of Object.entries(values)) {
      if (!allowed.includes(value)) colourOffenders.push({ element: describe(element), property, value });
      if (!hued.includes(value)) continue;
      const levelText = property === 'color' && (element.classList.contains('tile-label') || element.classList.contains('level-name') || element.matches('[data-state="error"]'));
      const levelDot = property === 'background' && element.classList.contains('level-dot');
      const invalidInput = property.startsWith('border') && element.matches('input[aria-invalid="true"]');
      const confirmEdge = property === 'borderLeft' && element.id === 'history-confirm';
      if (!levelText && !levelDot && !invalidInput && !confirmEdge) hueOffenders.push({ element: describe(element), property, value });
    }
    const directText = [...element.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent.trim() !== '');
    if (directText) {
      sizes.add(style.fontSize);
      if (!['13px', '14px', '24px'].includes(style.fontSize)) fontOffenders.push({ element: describe(element), fontSize: style.fontSize });
    }
    if (element.matches('button, input:not([type="checkbox"]), select')) {
      controls.push({ element: describe(element), height: Number(element.getBoundingClientRect().height.toFixed(2)) });
    }
  }
  const tabs = getComputedStyle(document.querySelector('.tabs'));
  const statusBar = getComputedStyle(document.querySelector('.status-bar'));
  return {
    checked,
    colourOffenders: colourOffenders.slice(0, 20),
    colourOffenderCount: colourOffenders.length,
    hueOffenders: hueOffenders.slice(0, 20),
    hueOffenderCount: hueOffenders.length,
    fontSizes: [...sizes].sort(),
    fontOffenders: fontOffenders.slice(0, 20),
    fontOffenderCount: fontOffenders.length,
    controlCount: controls.length,
    controlHeights: [...new Set(controls.map((control) => control.height))].sort(),
    controlOffenders: controls.filter((control) => control.height < 35.5 || control.height > 36.5).slice(0, 10),
    tabs: { position: tabs.position, top: tabs.top, backgroundColor: toHex(tabs.backgroundColor) },
    statusBar: { position: statusBar.position, bottom: statusBar.bottom },
    status: {
      text: document.querySelector('#status').textContent,
      height: document.querySelector('#status').getBoundingClientRect().height,
      role: document.querySelector('#status').getAttribute('role'),
      live: document.querySelector('#status').getAttribute('aria-live'),
    },
    bodyLineHeight: getComputedStyle(document.body).lineHeight,
    bodyFontSize: getComputedStyle(document.body).fontSize,
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  };
}

function assertAudit(audit, name, scheme) {
  assert.deepEqual(audit.colourOffenders, [], `${name}: every computed colour is on the ${scheme} list`);
  assert.deepEqual(audit.hueOffenders, [], `${name}: hue appears only on level markers and error text`);
  assert.deepEqual(audit.fontOffenders, [], `${name}: every text is 13, 14 or 24px`);
  assert.deepEqual(audit.fontSizes.sort(), (audit.fontSizes.includes('24px') ? ['13px', '14px', '24px'] : ['13px', '14px']).sort(), `${name}: font sizes`);
  assert.deepEqual(audit.controlOffenders, [], `${name}: every control is ${audit.controlHeights.join('/')}px high`);
  assert.ok(audit.controlCount >= 10, `${name}: the audit saw the controls (${audit.controlCount})`);
  assert.equal(audit.tabs.position, 'sticky');
  assert.equal(audit.tabs.top, '0px');
  assert.equal(audit.statusBar.position, 'sticky');
  assert.equal(audit.statusBar.bottom, '0px');
  assert.ok(audit.scrollWidth <= audit.clientWidth + 1, `${name}: no horizontal overflow`);
}

async function shot(page, name, fullPage = false) {
  const file = path.join(out, `${name}.png`);
  await page.mouse.move(0, 0);
  await page.evaluate(() => window.scrollTo(0, 0));
  assert.equal(await page.evaluate(() => window.scrollY), 0, `${name}: capture starts at the top of the page`);
  await page.screenshot({ path: file, fullPage });
  screenshots.push(path.basename(file));
}

async function openSample(page) {
  await page.locator('[data-tab="history"]').click();
  await page.locator('.history-open').first().click();
  await page.locator('#view-findings').waitFor({ state: 'visible' });
  await page.locator('#findings-list .finding-group').first().waitFor();
}

// document.documentElement.scrollHeight is never below the viewport height, so the height of a
// view is read from its bottom edge: the active view's bottom plus the scroll offset.
async function heights(page, selector) {
  await page.evaluate(() => document.fonts.ready);
  return page.evaluate((viewSelector) => ({
    scrollHeight: document.documentElement.scrollHeight,
    contentHeight: Math.round(document.querySelector(viewSelector).getBoundingClientRect().bottom + window.scrollY),
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
  }), selector);
}

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], executablePath: process.argv[5] });
try {
  for (const [name, viewport, colorScheme] of [
    ['wide-light', { width: 1280, height: 900 }, 'light'],
    ['panel-light', { width: 620, height: 900 }, 'light'],
    ['mobile-light', { width: 390, height: 844 }, 'light'],
    ['wide-dark', { width: 1280, height: 900 }, 'dark'],
    ['panel-dark', { width: 620, height: 900 }, 'dark'],
    ['mobile-dark', { width: 390, height: 844 }, 'dark'],
  ]) {
    const page = await browser.newPage({ viewport, colorScheme, reducedMotion: 'reduce' });
    const { errors, remoteRequests } = watchPage(page);
    const scheme = colorScheme;
    await page.goto(`${base}/inspector`, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    // The empty page has one message, three zero tiles, no export buttons and no status bar.
    const empty = await page.evaluate(() => {
      const form = ['path-input', 'scan-button'].map((id) => document.getElementById(id).getBoundingClientRect());
      const overview = document.getElementById('view-overview');
      return {
        scannedLineCount: document.body.innerText.split('还没有扫描').length - 1,
        tileValues: [...document.querySelectorAll('.tile-value')].map((tile) => tile.textContent),
        tileLevels: [...document.querySelectorAll('.tile')].map((tile) => tile.dataset.level),
        reportShown: document.querySelector('.report-body').hidden === false,
        filtersShown: document.querySelector('.filters').hidden === false,
        overviewButtons: [...overview.querySelectorAll('button')].filter((button) => button.offsetParent !== null).map((button) => button.textContent),
        overviewText: overview.innerText,
        statusHeight: document.getElementById('status').getBoundingClientRect().height,
        placeholder: document.getElementById('path-input').getAttribute('placeholder'),
        bodyChildren: [...document.body.children].map((child) => `${child.tagName.toLowerCase()}.${child.className}`),
        formInFirstScreen: form.every((rect) => rect.bottom <= window.innerHeight && rect.top >= 0),
        hostNote: document.getElementById('host-note').textContent,
        reducedMotion: getComputedStyle(document.querySelector('#scan-button')).transitionDuration,
      };
    });
    assert.equal(empty.scannedLineCount, 1, `${name}: the empty state is said once`);
    assert.deepEqual(empty.tileValues, ['0', '0', '0']);
    assert.deepEqual(empty.tileLevels, ['需人工判断', '需关注', '提示']);
    assert.equal(empty.reportShown, false);
    assert.equal(empty.filtersShown, false);
    assert.deepEqual(empty.overviewButtons, [], `${name}: no export button before a report exists`);
    assert.equal(
      empty.overviewText,
      '0\n需人工判断\n0\n需关注\n0\n提示\n\n还没有扫描',
      `${name}: the tiles and one empty-state line are all that is in the overview`,
    );
    assert.equal(empty.statusHeight, 0, `${name}: an empty status takes no height`);
    assert.equal(empty.placeholder, '本地路径、.zip 或 GitHub 仓库地址');
    assert.deepEqual(empty.bodyChildren, ['main.app', 'div.status-bar is-empty'], `${name}: the status bar is the last child of body`);
    assert.ok(empty.formInFirstScreen, `${name}: the scan form is in the first screen`);
    assert.ok(empty.hostNote.length > 0 && empty.hostNote.length <= 40, `${name}: one host note outside the Host (${empty.hostNote})`);
    assert.ok(empty.reducedMotion.split(',').every((value) => parseFloat(value) < 0.001), `${name}: reduced motion removes transitions`);
    if (name === 'wide-light') await shot(page, 'overview-wide-light-empty');

    // AC 237: the page column fills the viewport, and a status message sits on the bottom edge.
    const emptyBody = await page.evaluate(() => ({
      bodyHeight: Math.round(document.body.getBoundingClientRect().height),
      innerHeight: window.innerHeight,
    }));
    assert.equal(emptyBody.bodyHeight, emptyBody.innerHeight, `${name}: an empty page still fills the viewport`);
    await page.locator('#scan-button').click();
    const messageShown = await page.evaluate(() => ({
      barBottom: Math.round(document.querySelector('.status-bar').getBoundingClientRect().bottom),
      innerHeight: window.innerHeight,
      bodyHeight: Math.round(document.body.getBoundingClientRect().height),
      text: document.getElementById('status').textContent,
    }));
    assert.equal(messageShown.barBottom, messageShown.innerHeight, `${name}: a status message sits on the bottom edge`);
    assert.equal(messageShown.text, '请先填本地路径、.zip 或 GitHub 仓库地址');
    const emptyState = { ...messageShown, ...emptyBody, viewport, bodyChildren: empty.bodyChildren };
    evidence.emptyStates = { ...(evidence.emptyStates ?? {}), [name]: emptyState };
    if (name === 'panel-light') evidence.emptyState = emptyState;
    await page.goto(`${base}/inspector`, { waitUntil: 'networkidle' });

    await openSample(page);
    assert.equal(await page.locator('#host-note').textContent(), empty.hostNote);

    // Findings first: the report opens on them.
    const findings = await page.evaluate(() => ({
      count: document.getElementById('findings-count').textContent,
      groups: [...document.querySelectorAll('#findings-list .finding-group')].map((group) => ({
        level: group.dataset.level,
        levelColor: getComputedStyle(group.querySelector('.level-name')).color,
        rule: group.dataset.rule,
        expanded: group.querySelector('.group-toggle').getAttribute('aria-expanded'),
        text: group.querySelector('.group-toggle').textContent,
        rows: group.querySelectorAll('.finding-row').length,
      })),
      rows: [...document.querySelectorAll('#findings-list .finding-row')].map((row) => ({
        level: row.dataset.level,
        expanded: row.getAttribute('aria-expanded'),
        code: row.querySelector('code').textContent,
        title: row.querySelector('code').title,
        match: row.querySelector('.finding-match').textContent,
        fonts: ['.finding-loc', '.finding-match'].map((selector) => {
          const style = getComputedStyle(row.querySelector(selector));
          return { selector, family: style.fontFamily, size: style.fontSize };
        }),
        pre: row.querySelectorAll('pre').length,
        text: row.textContent,
      })),
      listText: document.getElementById('findings-list').innerText,
    }));
    assert.equal(findings.count, '59 / 59 条');
    assert.deepEqual(findings.groups.map((group) => [group.level, group.rule, group.expanded, group.rows]), [
      ['需关注', 'secret-env', 'true', 2],
      ['需关注', 'install-pipe-shell', 'true', 1],
      ['提示', 'skipped-binary', 'false', 0],
    ], `${name}: grouped by level, then by rule, notes closed`);
    const levelColors = scheme === 'light'
      ? { 需人工判断: 'rgb(180, 35, 24)', 需关注: 'rgb(127, 96, 0)', 提示: 'rgb(92, 92, 92)' }
      : { 需人工判断: 'rgb(255, 123, 114)', 需关注: 'rgb(212, 167, 44)', 提示: 'rgb(168, 168, 168)' };
    for (const group of findings.groups) {
      assert.equal(group.levelColor, levelColors[group.level], `${name}: ${group.level} uses its level colour`);
    }
    assert.equal(findings.rows.length, 3, `${name}: the three findings that are not notes are one line each`);
    for (const row of findings.rows) {
      for (const { selector, family, size } of row.fonts) {
        assert.match(family, /monospace/u, `${name}: ${selector} uses a monospace font`);
        assert.equal(size, '13px', `${name}: ${selector} uses the code size`);
      }
      assert.equal(row.expanded, 'false');
      assert.equal(row.title, row.code);
      assert.equal(row.pre, 0, `${name}: a folded row shows no source line`);
      assert.equal(row.text, `${row.code}${row.match}`);
      assert.ok(!/规则 |来自测试目录/u.test(row.text), `${name}: a folded row names no rule id`);
    }
    assert.ok(!findings.listText.includes('skips/'), `${name}: the closed note group lists no file`);
    // Every group header is one row: chevron, dot, level, rule title, count, none on top of another.
    const headers = await page.evaluate(() => [...document.querySelectorAll('#findings-list .finding-group > .group-toggle')].map((toggle) => {
      const box = (element) => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, middle: (rect.top + rect.bottom) / 2 };
      };
      const own = toggle.getBoundingClientRect();
      return {
        toggle: box(toggle),
        chevron: box(toggle.querySelector('.chevron')),
        dot: box(toggle.querySelector('.level-dot')),
        level: box(toggle.querySelector('.level-name')),
        title: box(toggle.querySelector('.finding-group-title')),
        count: box(toggle.querySelector('.count')),
        centre: (own.top + own.bottom) / 2,
        innerWidth: window.innerWidth,
      };
    }));
    assert.equal(headers.length, 3, `${name}: three group headers`);
    for (const header of headers) {
      assert.ok(header.toggle.right <= header.innerWidth + 0.5, `${name}: the group header stays inside the viewport`);
      assert.ok(header.dot.right <= header.level.left + 0.5, `${name}: the dot sits left of the level text`);
      assert.ok(header.level.right <= header.title.left + 0.5, `${name}: the level text sits left of the rule title`);
      assert.ok(header.title.right <= header.count.left + 0.5, `${name}: the rule title sits left of the count`);
      assert.ok(header.chevron.right <= header.dot.left + 0.5, `${name}: the chevron sits left of the dot`);
      for (const part of ['chevron', 'dot', 'level', 'title', 'count']) {
        assert.ok(Math.abs(header[part].middle - header.centre) < 2, `${name}: ${part} is on the header row (centre ${header[part].middle} vs ${header.centre})`);
        assert.ok(header[part].width > 0, `${name}: ${part} has a width`);
      }
    }
    const findingsHeaders = headers.map((header) => ({ level: [Math.round(header.level.left), Math.round(header.level.right)], title: [Math.round(header.title.left), Math.round(header.title.right)], count: [Math.round(header.count.left), Math.round(header.count.right)], innerWidth: header.innerWidth }));
    if (name === 'panel-light') {
      const measured = await heights(page, '#view-findings');
      evidence.findingsHeight = measured.scrollHeight;
      evidence.findingsContentHeight = measured.contentHeight;
      assert.ok(measured.contentHeight <= 750, `the findings view ends at ${measured.contentHeight}px at 620px (limit 750)`);
    }
    const findingsAudit = await page.evaluate(auditPage, { allowed: scheme === 'light' ? LIGHT : DARK, hued: HUED[scheme] });
    assertAudit(findingsAudit, `${name}: findings`, scheme);
    const findingsHeights = await heights(page, '#view-findings');
    evidence[`${name}Findings`] = {
      audit: findingsAudit,
      groups: findings.groups,
      headers: findingsHeaders,
      fonts: findings.rows[0].fonts,
      height: findingsHeights.scrollHeight,
      contentHeight: findingsHeights.contentHeight,
    };
    await shot(page, `overview-${name}-findings`);

    // Open the finding that carries context: reason, source line, context block and rule id.
    const firstFinding = sample.report.findings.find((finding) => finding.rule === 'secret-env');
    const contextFinding = sample.report.findings.find((finding) => finding.rule === 'install-pipe-shell');
    await page.locator('#findings-list .finding-group[data-rule="install-pipe-shell"] .finding-row').click();
    const expanded = await page.evaluate(() => {
      const group = document.querySelector('#findings-list .finding-group[data-rule="install-pipe-shell"]');
      const row = group.querySelector('.finding-row');
      const detail = group.querySelector('.finding-detail');
      return {
        expanded: row.getAttribute('aria-expanded'),
        detail: detail.innerText,
        pre: detail.querySelectorAll('pre').length,
        preBackground: getComputedStyle(detail.querySelector('pre')).backgroundColor,
        snippet: detail.querySelector('pre')?.textContent ?? null,
        contextText: [...detail.querySelectorAll('pre')].at(-1)?.textContent ?? null,
      };
    });
    assert.equal(expanded.expanded, 'true');
    assert.match(expanded.detail, /规则 install-pipe-shell/u);
    assert.ok(expanded.detail.includes(contextFinding.detail), `${name}: the reason is shown`);
    assert.ok(expanded.detail.includes(`上下文 第 ${contextFinding.context.startLine}–${contextFinding.context.endLine} 行，> 为命中行`), `${name}: the context label is shown`);
    assert.deepEqual([expanded.pre, expanded.snippet, expanded.contextText], [2, contextFinding.snippet, contextFinding.context.text], `${name}: source line and context block`);
    assert.equal(expanded.preBackground, colorScheme === 'light' ? 'rgb(244, 244, 244)' : 'rgb(38, 38, 38)', `${name}: the code block background`);
    if (name === 'wide-light') await shot(page, 'overview-wide-light-finding-open');
    if (name === 'wide-dark') await shot(page, 'overview-wide-dark-finding-open');
    // A finding without context shows only its source line.
    await page.locator('#findings-list .finding-group[data-rule="secret-env"] .finding-row').first().click();
    const plainExpanded = await page.evaluate(() => {
      const detail = document.querySelector('#findings-list .finding-group[data-rule="secret-env"] .finding-detail');
      return { pre: detail.querySelectorAll('pre').length, snippet: detail.querySelector('pre').textContent, text: detail.innerText };
    });
    assert.deepEqual([plainExpanded.pre, plainExpanded.snippet], [1, firstFinding.snippet], 'a finding without context shows one source line');
    assert.match(plainExpanded.text, /规则 secret-env/u);
    // Filters act on the findings: the note level shows one open group of 56.
    await page.selectOption('#level-filter', '提示');
    const noted = await page.evaluate(() => ({
      count: document.getElementById('findings-count').textContent,
      groups: [...document.querySelectorAll('#findings-list .finding-group')].map((group) => [group.dataset.level, group.dataset.rule, group.querySelector('.group-toggle').getAttribute('aria-expanded')]),
      rows: document.querySelectorAll('#findings-list .finding-row').length,
    }));
    assert.deepEqual(noted, { count: '56 / 59 条', groups: [['提示', 'skipped-binary', 'false']], rows: 0 });
    await page.locator('#findings-list .group-toggle').first().click();
    assert.equal(await page.locator('#findings-list .finding-row').count(), 56);
    // With 56 rows on screen the page scrolls at every width: the tabs stay on top of it.
    const stuckFindings = await page.evaluate(() => {
      window.scrollTo(0, 600);
      const result = { scrollY: window.scrollY, top: document.querySelector('.tabs').getBoundingClientRect().top };
      window.scrollTo(0, 0);
      return result;
    });
    assert.ok(stuckFindings.scrollY > 0, `${name}: the open list scrolls`);
    assert.equal(stuckFindings.top, 0, `${name}: the tabs stay at the top`);
    evidence[`${name}Findings`].tabsWhenScrolled = stuckFindings;
    await page.selectOption('#rule-filter', 'install-pipe-shell');
    const missing = await page.evaluate(() => ({ count: document.getElementById('findings-count').textContent, text: document.getElementById('findings-list').innerText }));
    assert.deepEqual(missing, { count: '0 / 59 条', text: '这个筛选条件下没有发现' });
    await page.selectOption('#level-filter', '');
    await page.selectOption('#rule-filter', '');
    assert.equal(await page.locator('#findings-list .finding-row').count(), 3 + 56, 'a group the reader opened stays open until it is closed');
    await page.locator('#findings-list .group-toggle').last().click();

    // The overview.
    await page.locator('[data-tab="overview"]').click();
    const overview = await page.evaluate(() => {
      const lists = {};
      for (const key of ['commands', 'network', 'outside']) {
        const panel = document.getElementById(`${key}-list`).closest('.list-panel');
        lists[key] = {
          heading: panel.querySelector('h2').textContent,
          count: panel.querySelector('h2 .count').textContent,
          rows: [...panel.querySelectorAll('.row-toggle')].map((row) => ({ expanded: row.getAttribute('aria-expanded'), name: row.querySelector('.row-name').textContent, meta: row.querySelector('.row-meta').textContent.trim(), text: row.textContent })),
          moreHidden: panel.querySelector('.row-more').hidden,
          more: panel.querySelector('.row-more').textContent,
          details: panel.querySelectorAll('.row-detail').length,
        };
      }
      return {
        tiles: [...document.querySelectorAll('.tile')].map((tile) => ({ level: tile.dataset.level, value: tile.querySelector('.tile-value').textContent, label: tile.querySelector('.tile-label').textContent })),
        report: document.querySelector('.report-line').textContent,
        reportTitle: document.querySelector('.report-path').title,
        coverage: document.querySelector('.coverage-text').textContent,
        coverageExpanded: document.getElementById('coverage-toggle').getAttribute('aria-expanded'),
        coverageHidden: document.getElementById('coverage-detail').hidden,
        permissions: document.getElementById('permissions-line').textContent,
        permissionsHeading: document.getElementById('permissions-line').parentElement.querySelector('h2').textContent,
        exportButtons: [...document.querySelectorAll('.actions button')].map((button) => button.textContent),
        actionsText: document.querySelector('.actions').innerText,
        text: document.getElementById('view-overview').innerText,
        lists,
      };
    });
    assert.deepEqual(overview.tiles.map((tile) => [tile.level, tile.value]), [['需人工判断', '0'], ['需关注', '3'], ['提示', '56']]);
    assert.equal(overview.report, `${SAMPLE_PATH} · 目录 · ${formatScanTime(SAMPLE_SCANNED_AT)}`);
    assert.equal(overview.reportTitle, SAMPLE_PATH);
    assert.equal(overview.coverage, '484 个文件：逐行分析 311，未逐行分析 173');
    assert.equal(overview.coverageExpanded, 'false');
    assert.equal(overview.coverageHidden, true);
    assert.equal(overview.permissions, '不适用：被扫包里没有 miniapp/miniapp.json。');
    assert.equal(overview.permissionsHeading, '权限');
    assert.deepEqual(overview.exportButtons, ['导出 Markdown', '导出 JSON', '交给 Agent']);
    assert.equal(overview.actionsText, overview.exportButtons.join('\n'), `${name}: nothing follows the export buttons`);
    for (const key of ['commands', 'network', 'outside']) {
      assert.ok(overview.lists[key].rows.length <= 5, `${name}: ${key} shows five rows at most`);
      for (const row of overview.lists[key].rows) assert.equal(row.expanded, 'false');
    }
    assert.deepEqual([overview.lists.commands.heading, overview.lists.commands.rows.length, overview.lists.commands.moreHidden], ['命令执行 3', 3, true], 'commands are merged by label');
    assert.deepEqual([overview.lists.network.heading, overview.lists.network.rows.length, overview.lists.network.more], ['外部域名 10', 5, '显示全部 10 条']);
    assert.deepEqual([overview.lists.outside.heading, overview.lists.outside.rows.length, overview.lists.outside.more], ['包外路径 11', 5, '显示全部 11 条']);
    assert.equal(overview.lists.commands.rows[0].name, 'Python 子进程');
    assert.equal(overview.lists.commands.rows[0].meta, `${firstCommand.count} 处 · ${firstCommand.files.length} 个文件`);
    assert.equal(firstCommand.count, 29);
    for (const key of ['commands', 'network', 'outside']) {
      for (const row of overview.lists[key].rows) assert.equal(row.text, `${row.name} ${row.meta}`, `${name}: ${key} row text`);
    }
    assert.equal(overview.lists.network.rows[0].name, 'api.sample-skills.test');
    assert.equal(overview.lists.network.rows[0].meta, '1 处 · 2 个文件');
    assert.ok(!overview.text.includes('skips/'), `${name}: no skipped file is listed before a group is opened`);
    assert.ok(!/没有命中|没有这类文件|没有跳过的条目/u.test(overview.text), `${name}: no placeholder rows`);
    evidence.skipRowsBeforeExpand = overview.text.includes('skips/') ? 'listed' : 'none';
    const overviewAudit = await page.evaluate(auditPage, { allowed: scheme === 'light' ? LIGHT : DARK, hued: HUED[scheme] });
    assertAudit(overviewAudit, `${name}: overview`, scheme);
    const measured = await heights(page, '#view-overview');
    evidence[`${name}Overview`] = { audit: overviewAudit, height: measured.scrollHeight, contentHeight: measured.contentHeight, viewport };
    if (name === 'panel-light') {
      evidence.overviewHeight = measured.scrollHeight;
      evidence.overviewContentHeight = measured.contentHeight;
      assert.ok(measured.contentHeight <= 1400, `the overview view ends at ${measured.contentHeight}px at 620px (limit 1400)`);
      assert.ok(measured.scrollHeight >= measured.contentHeight);
    }
    await shot(page, `overview-${name}-default`);

    // Wherever the page scrolls, the tabs stay on top.
    const stuck = await page.evaluate(() => {
      window.scrollTo(0, 600);
      const result = { scrollY: window.scrollY, top: document.querySelector('.tabs').getBoundingClientRect().top };
      window.scrollTo(0, 0);
      return result;
    });
    if (stuck.scrollY > 0) assert.equal(stuck.top, 0, `${name}: the tabs stay at the top of the overview`);
    evidence[`${name}Overview`].tabsWhenScrolled = stuck;

    if (colorScheme === 'light') {
      // Coverage detail: three groups, closed until one is opened, then fifty names and a count.
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#coverage-toggle .chevron')).transform), 'none', `${name}: the closed coverage toggle points right`);
      await page.locator('#coverage-toggle').click();
      const coverage = await page.evaluate(() => ({
        expanded: document.getElementById('coverage-toggle').getAttribute('aria-expanded'),
        hidden: document.getElementById('coverage-detail').hidden,
        chevron: getComputedStyle(document.querySelector('#coverage-toggle .chevron')).transform,
        keys: [...document.querySelectorAll('#coverage-detail .group-toggle[data-key]')].map((row) => row.dataset.key),
        rows: [...document.querySelectorAll('#coverage-detail .group-toggle')].map((row) => row.textContent),
        files: document.querySelectorAll('#coverage-detail .file-list li').length,
        layout: [...document.querySelectorAll('#coverage-detail .group-toggle')].map((row) => {
          const count = row.querySelector('.count').getBoundingClientRect();
          const own = row.getBoundingClientRect();
          const text = row.querySelector('.coverage-text').getBoundingClientRect();
          return { right: own.right, countRight: count.right, countWidth: count.width, textRight: text.right, textWidth: text.width, height: own.height, innerWidth: window.innerWidth };
        }),
      }));
      assert.deepEqual({
        expanded: coverage.expanded,
        hidden: coverage.hidden,
        rows: coverage.rows,
        files: coverage.files,
      }, {
        expanded: 'true',
        hidden: false,
        rows: ['扩展名 .xsd 不按文本分析 117', '内容里有 NUL 字节，按二进制处理，没有逐行分析 56', '版本控制目录，没有扫描 1'],
        files: 0,
      });
      const expectedKeys = groupCoverage(sample.report).map((group) => group.key);
      assert.deepEqual(coverage.keys, expectedKeys, `${name}: all three coverage buttons expose their grouping keys`);
      evidence[`${name}Overview`].coverageKeys = coverage.keys;
      assert.notEqual(coverage.chevron, 'none', `${name}: the open coverage toggle points down`);
      for (const row of coverage.layout) {
        assert.ok(row.right <= row.innerWidth + 0.5, `${name}: a coverage group stays inside the viewport (${row.right} > ${row.innerWidth})`);
        assert.ok(row.countRight <= row.innerWidth + 0.5, `${name}: its count stays inside the viewport`);
        assert.ok(row.countWidth > 0, `${name}: its count has a width`);
        assert.ok(row.textRight <= row.countRight || row.textRight <= row.innerWidth, `${name}: its text wraps inside the row`);
        assert.ok(row.height >= 36, `${name}: a wrapped group row keeps its height`);
      }
      await shot(page, `overview-${name}-coverage`);
      await page.locator('#coverage-detail .group-toggle').first().click();
      const opened = await page.evaluate(() => {
        const list = document.querySelector('#coverage-detail .file-list');
        return { rows: list.querySelectorAll('li').length, files: list.querySelectorAll('li code').length, last: list.lastElementChild.textContent };
      });
      assert.deepEqual([opened.files, opened.last], [50, '还有 67 个']);
      if (name === 'wide-light') {
        // A sticky status bar otherwise covers the middle of a full-page capture in Chromium.
        const height = await page.evaluate(() => document.documentElement.scrollHeight);
        await page.setViewportSize({ ...viewport, height });
        try {
          const visible = await page.evaluate(() => {
            const last = document.querySelector('#coverage-detail .file-list').getBoundingClientRect().bottom;
            return last <= document.querySelector('.status-bar').getBoundingClientRect().top;
          });
          assert.ok(visible, 'all fifty files and the remaining count are above the status bar');
          await shot(page, 'overview-wide-light-coverage-files', true);
        } finally {
          await page.setViewportSize(viewport);
        }
      }
      await page.locator('#coverage-detail .group-toggle').first().click();
      await page.locator('#coverage-toggle').click();
      assert.equal(await page.evaluate(() => document.getElementById('coverage-detail').hidden), true);

      // A list row opens onto its files and matching lines; "show all" and back.
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('[data-more="network"] .chevron')).transform), 'none', `${name}: the closed show-all toggle points right`);
      await page.locator('[data-more="network"]').click();
      assert.equal(await page.locator('#network-list .row-toggle').count(), 10);
      assert.equal(await page.locator('[data-more="network"]').textContent(), '只显示前 5 条');
      assert.equal(await page.locator('[data-more="network"] svg.chevron').count(), 1, `${name}: the show-all toggle carries a chevron`);
      assert.notEqual(await page.evaluate(() => getComputedStyle(document.querySelector('[data-more="network"] .chevron')).transform), 'none', `${name}: the open show-all toggle points down`);
      await page.locator('[data-more="network"]').click();
      assert.equal(await page.locator('#network-list .row-toggle').count(), 5);
      await page.locator('#commands-list .row-toggle').first().click();
      const commandRow = await page.evaluate(() => {
        const item = document.querySelector('#commands-list .list-row');
        return {
          expanded: item.querySelector('.row-toggle').getAttribute('aria-expanded'),
          pre: item.querySelectorAll('.row-detail pre').length,
          files: item.querySelectorAll('.file-list li').length,
          firstLine: item.querySelector('.row-detail .row-note').textContent,
        };
      });
      assert.deepEqual(
        [commandRow.expanded, commandRow.pre, commandRow.files, commandRow.firstLine],
        ['true', firstCommand.entries.length, 20, `${firstCommand.entries[0].first.file}:${firstCommand.entries[0].first.line}`],
      );
      await page.locator('#outside-list .row-toggle').first().click();
      const apiRow = await page.evaluate(() => document.querySelector('#outside-list .row-detail').innerText.split('\n')[0]);
      assert.equal(apiRow, '运行时解析');
      if (name === 'wide-light') await shot(page, 'overview-wide-light-list-expanded');

      // The intro panel opens from an icon-only button.
      const beforeIntro = await page.evaluate(() => {
        const button = document.getElementById('intro-button');
        const rect = button.getBoundingClientRect();
        return {
          text: button.textContent,
          label: button.getAttribute('aria-label'),
          title: button.title,
          svgs: button.querySelectorAll('svg').length,
          svgHidden: button.querySelector('svg').getAttribute('aria-hidden'),
          svgFocusable: button.querySelector('svg').getAttribute('focusable'),
          size: [Math.round(rect.width), Math.round(rect.height)],
          color: getComputedStyle(button).color,
          background: getComputedStyle(button).backgroundColor,
          visibleText: document.body.innerText.includes('简介'),
        };
      });
      assert.deepEqual(
        [beforeIntro.text.trim(), beforeIntro.label, beforeIntro.title, beforeIntro.svgs, beforeIntro.svgHidden, beforeIntro.svgFocusable, beforeIntro.size, beforeIntro.visibleText],
        ['', '简介', '简介', 1, 'true', 'false', [36, 36], false],
        `${name}: an icon-only intro button with no visible label`,
      );
      assert.equal(beforeIntro.color, 'rgb(92, 92, 92)', `${name}: the icon is muted until hovered`);
      assert.equal(beforeIntro.background, 'rgba(0, 0, 0, 0)');
      await page.locator('#intro-button').click();
      const intro = await page.evaluate(() => ({
        expanded: document.getElementById('intro-button').getAttribute('aria-expanded'),
        hidden: document.getElementById('intro-panel').hidden,
        buttonBackground: getComputedStyle(document.getElementById('intro-button')).backgroundColor,
        buttonColor: getComputedStyle(document.getElementById('intro-button')).color,
        rows: [...document.querySelectorAll('#intro-panel .intro-row')].map((row) => `${row.querySelector('dt').textContent}：${row.querySelector('dd').textContent}`),
        sameLine: (() => {
          const title = document.querySelector('h1').getBoundingClientRect();
          const button = document.getElementById('intro-button').getBoundingClientRect();
          return title.top < button.bottom && button.top < title.bottom && button.left >= title.right;
        })(),
      }));
      assert.equal(intro.expanded, 'true');
      assert.equal(intro.hidden, false);
      assert.equal(intro.sameLine, true, `${name}: the intro button sits on the title line`);
      assert.deepEqual([intro.buttonBackground, intro.buttonColor], ['rgb(244, 244, 244)', 'rgb(26, 26, 26)'], `${name}: the open button keeps the hover look`);
      assert.deepEqual(intro.rows, [
        '做什么：安装前读一遍技能包、插件包、.zip 或 GitHub 仓库，列出会执行的命令、会连的域名、会读的包外路径和要求对用户隐瞒内容的文字，每条带文件和行号',
        `分析方式：本地静态规则，不调用模型，不运行被检查的包；只有 GitHub 链接会联网下载公开仓库`,
        '报告：只存在本机',
        `版本：${packageVersion}`,
      ]);
      await shot(page, `overview-${name}-intro`);
      await page.locator('#intro-button').click();
      assert.equal(await page.evaluate(() => document.getElementById('intro-panel').hidden), true);
      assert.equal(await page.evaluate(() => document.getElementById('intro-button').getAttribute('aria-expanded')), 'false');

      // An empty submit marks the box and says why in the status bar.
      await page.fill('#path-input', '');
      await page.locator('#scan-button').click();
      const invalid = await page.evaluate(() => ({
        invalid: document.getElementById('path-input').getAttribute('aria-invalid'),
        border: getComputedStyle(document.getElementById('path-input')).borderTopColor,
        text: document.getElementById('status').textContent,
        state: document.getElementById('status').dataset.state,
        barShown: document.querySelector('.status-bar').classList.contains('is-empty') === false,
      }));
      assert.equal(invalid.invalid, 'true');
      assert.equal(invalid.border, scheme === 'light' ? 'rgb(180, 35, 24)' : 'rgb(255, 123, 114)');
      assert.equal(invalid.text, '请先填本地路径、.zip 或 GitHub 仓库地址');
      assert.equal(invalid.state, 'error');
      assert.equal(invalid.barShown, true);
      if (name === 'wide-light') await shot(page, 'overview-wide-light-input-error');
    }

    assert.deepEqual(errors, [], `${name}: browser errors`);
    assert.deepEqual(remoteRequests, [], `${name}: no remote resources`);
    evidence[`${name}FirstScreen`] = { formInFirstScreen: empty.formInFirstScreen, viewport };
    await page.close();
  }

  // Reopen in the same profile, including one saved by a version that remembered the scan target.
  const profile = await browser.newContext({
    storageState: { cookies: [], origins: [{ origin: base, localStorage: [{
      name: 'skill-inspector:view',
      value: JSON.stringify({ input: '/old/project.zip', tab: 'history', historySource: 'directory' }),
    }] }] },
  });
  try {
    const page = await profile.newPage();
    await page.goto(`${base}/inspector`, { waitUntil: 'networkidle' });
    const field = page.locator('#path-input');
    assert.equal(await field.inputValue(), '', 'never prefill a target saved by an older version');
    assert.equal(await page.inputValue('#history-source'), 'directory');
    await openSample(page);
    assert.equal(await field.inputValue(), SAMPLE_PATH, 'opening a report explicitly still works');
    await page.click('[data-tab="overview"]');
    assert.equal(await field.inputValue(), SAMPLE_PATH, 'switching internal tabs does not clear the field');
    assert.equal(await page.evaluate(() => Object.hasOwn(JSON.parse(localStorage.getItem('skill-inspector:view')), 'input')), false);

    const showAgain = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await showAgain();
    assert.equal(await field.inputValue(), '', 'a reused page drops the previous report address');
    await field.fill('/draft/next.zip');
    await showAgain();
    assert.equal(await field.inputValue(), '/draft/next.zip', 'keep an edit in progress');
    await page.close();
    const reopened = await profile.newPage();
    await reopened.goto(`${base}/inspector`, { waitUntil: 'networkidle' });
    assert.equal(await reopened.inputValue('#path-input'), '', 'a new page starts empty');
    await openSample(reopened);
    assert.equal(await reopened.inputValue('#path-input'), SAMPLE_PATH, 'history survives reopening');
  } finally {
    await profile.close();
  }

  // The host note depends on what the Host provides: nothing at all when every bridge call exists.
  evidence.hostNotes = {};
  for (const [label, init] of [
    ['full', () => {
      window.miniapp = {
        host: { composer: { append: async () => {} } },
        files: { subscribe: () => { window.__subscribed = true; return { dispose() {} }; } },
      };
    }],
    ['no-composer', () => {
      window.miniapp = { files: { subscribe: () => ({ dispose() {} }) } };
    }],
    ['no-files', () => {
      window.miniapp = { host: { composer: { append: async () => {} } } };
    }],
    ['none', null],
  ]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'light', reducedMotion: 'reduce' });
    if (init) await page.addInitScript(init);
    await page.goto(`${base}/inspector`, { waitUntil: 'networkidle' });
    const note = await page.evaluate(() => {
      const element = document.getElementById('host-note');
      return {
        text: element.textContent,
        shown: getComputedStyle(element).display !== 'none',
        height: element.getBoundingClientRect().height,
        subscribed: window.__subscribed === true,
      };
    });
    evidence.hostNotes[label] = note;
    if (label === 'full') {
      assert.deepEqual([note.text, note.shown, note.height, note.subscribed], ['', false, 0, true], 'a complete Host gets no note and its file events are subscribed');
    } else {
      assert.ok(note.text.length >= 1 && note.text.length <= 40, `${label}: one note of at most 40 characters`);
    }
    await page.close();
  }
} finally {
  await browser.close();
  await lifecycle.dispose();
  fs.rmSync(dataDir, { recursive: true, force: true });
}

fs.writeFileSync(path.join(out, 'overview-visual-result.json'), `${JSON.stringify(evidence, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({
  packageVersion: evidence.packageVersion,
  overviewHeight: evidence.overviewHeight,
  overviewContentHeight: evidence.overviewContentHeight,
  findingsHeight: evidence.findingsHeight,
  findingsContentHeight: evidence.findingsContentHeight,
  skipRowsBeforeExpand: evidence.skipRowsBeforeExpand,
  screenshots: screenshots.length,
}, null, 2)}\n`);
