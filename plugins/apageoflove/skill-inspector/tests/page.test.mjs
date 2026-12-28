import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { packageRoot } from './helpers.mjs';
import { createScanQueue } from '../miniapp/client/scan-queue.js';
import { DIFF_EMPTY_MESSAGE, DIFF_ONE_REPORT_MESSAGE, diffViewState, validateDiffSelection } from '../miniapp/client/diff-view.js';

test('scan failures mark the input invalid only for path and GitHub URL validation errors', () => {
  const app = readFileSync(`${packageRoot}/miniapp/client/app.js`, 'utf8');
  assert.match(app, /failure\.code = payload\.error/u, 'the HTTP error code reaches the page');
  assert.match(app, /setInputInvalid\(error\?\.code === 'invalid-path' \|\| error\?\.code === 'invalid-github-url'\)/u);
  assert.match(app, /setInputInvalid\(false\)/u, 'a new scan clears the previous invalid mark');
  assert.match(readFileSync(`${packageRoot}/miniapp/client/styles.css`, 'utf8'), /\.scan-form input\[aria-invalid="true"\]/u);
});

test('a request that arrives during a scan waits and runs next', () => {
  const queue = createScanQueue();
  const first = queue.submit('/first');
  assert.equal(first.started, true);
  assert.equal(first.value, '/first');
  assert.equal(queue.running, true);

  const second = queue.submit('/second');
  assert.equal(second.started, false);
  assert.equal(second.queued, 1);
  assert.equal(queue.size, 1);

  const third = queue.submit('/third');
  assert.equal(third.started, false);
  assert.equal(third.queued, 2);

  assert.equal(queue.done(), '/second', 'the first request in the queue runs next');
  assert.equal(queue.running, true);
  assert.equal(queue.size, 1);
  assert.equal(queue.done(), '/third');
  assert.equal(queue.done(), undefined, 'nothing left to run');
  assert.equal(queue.running, false);
  assert.equal(queue.size, 0);
});

test('an idle queue starts the request at once', () => {
  const queue = createScanQueue();
  assert.equal(queue.running, false);
  const accepted = queue.submit('/only');
  assert.equal(accepted.started, true);
  assert.equal(queue.done(), undefined);
  const again = queue.submit('/next');
  assert.equal(again.started, true);
});

test('the difference state has two labelled fields and keeps only same-root reports', () => {
  const entries = [
    { id: 'a1', root: '/a' },
    { id: 'a2', root: '/a' },
    { id: 'b1', root: '/b' },
  ];
  const empty = diffViewState(entries, '/a');
  assert.deepEqual(empty.fields, [
    { name: 'base', label: '旧报告', id: 'diff-base', value: '' },
    { name: 'head', label: '新报告', id: 'diff-head', value: '' },
  ]);
  assert.deepEqual(empty.available.map((entry) => entry.id), ['a1', 'a2']);
  assert.equal(empty.canCompare, false);
  assert.equal(empty.message, '请先选旧报告和新报告');

  const one = diffViewState(entries, '/missing');
  assert.equal(one.message, DIFF_ONE_REPORT_MESSAGE);
  const stale = diffViewState(entries, '/a', { baseId: 'b1', headId: 'a2' });
  assert.equal(stale.baseId, '');
  assert.equal(stale.headId, 'a2');
  const ready = diffViewState(entries, '/a', { baseId: 'a1', headId: 'a2' });
  assert.equal(ready.canCompare, true);
  assert.equal(ready.message, DIFF_EMPTY_MESSAGE);
  assert.equal(diffViewState(entries, undefined).available.length, 0);

  const githubEntries = [
    { id: 'g1', root: '/tmp/one', compareRoot: 'github:https://github.com/a/b' },
    { id: 'g2', root: '/tmp/two', compareRoot: 'github:https://github.com/a/b' },
    { id: 'g3', root: '/tmp/three', compareRoot: 'github:https://github.com/a/b/tree/main' },
    { id: 'g4', root: '/tmp/four', compareRoot: 'github:https://github.com/other/b' },
  ];
  const grouped = diffViewState(githubEntries, 'github:https://github.com/a/b');
  assert.deepEqual(grouped.available.map((entry) => entry.id), ['g1', 'g2']);
  assert.equal(grouped.canCompare, false);
  const staleGithub = diffViewState(githubEntries, 'github:https://github.com/a/b', { baseId: 'g3', headId: 'g1' });
  assert.equal(staleGithub.baseId, '');
  assert.equal(staleGithub.headId, 'g1');
});

test('missing selections do not request a diff, while the same report is allowed', () => {
  for (const selection of [{}, { baseId: 'a1' }, { headId: 'a2' }, { baseId: '', headId: 'a2' }]) {
    const result = validateDiffSelection(selection);
    assert.equal(result.ok, false);
    assert.equal(result.message, '请先选旧报告和新报告');
  }
  assert.deepEqual(validateDiffSelection({ baseId: 'a1', headId: 'a1' }), { ok: true, baseId: 'a1', headId: 'a1' });
});

test('the difference view has semantic fields and explicit empty and one-report messages', async () => {
  const { readFileSync } = await import('node:fs');
  const { packageRoot } = await import('./helpers.mjs');
  const html = readFileSync(`${packageRoot}/miniapp/client/index.html`, 'utf8');
  assert.match(html, /<div class="diff-field">\s*<label for="diff-base">旧报告<\/label>\s*<select id="diff-base"><\/select>\s*<\/div>/u);
  assert.match(html, /<div class="diff-field">\s*<label for="diff-head">新报告<\/label>\s*<select id="diff-head"><\/select>\s*<\/div>/u);
  const app = readFileSync(`${packageRoot}/miniapp/client/app.js`, 'utf8');
  assert.ok(app.includes('validateDiffSelection'), 'the request guard calls the tested state function');
  assert.ok(app.includes('view.message') && app.includes('selection.message'), 'the tested state supplies both messages');
  assert.ok(!app.includes('await runDiff()'), 'history loading never starts a comparison automatically');
  assert.equal(DIFF_EMPTY_MESSAGE, '还没有对比过');
  assert.equal(DIFF_ONE_REPORT_MESSAGE, '至少需要同一路径的两次扫描才能对比');
});

/* ---------------- 1.0.3: page skeleton, copy rules and hooks ---------------- */

const pageSource = (file) => readFileSync(`${packageRoot}/${file}`, 'utf8');

test('the page has no helper paragraphs, no bracket quotes and no address example', () => {
  const html = pageSource('miniapp/client/index.html');
  const app = pageSource('miniapp/client/app.js');
  const css = pageSource('miniapp/client/styles.css');
  for (const source of [html, css]) {
    assert.ok(!source.includes('subtitle'), 'no subtitle class');
    assert.ok(!source.includes('input-hint'), 'no hint under the scan box');
    assert.ok(!/(?<![\w-])hint(?![\w-])/u.test(source), 'no hint class');
  }
  for (const source of [html, app]) {
    assert.ok(!/[「」『』]/u.test(source), 'no corner brackets');
    assert.ok(!source.includes('github.com/') && !source.includes('/tree/'), 'no address example');
    for (const title of ['第三方打包代码，无法逐行分析', '已跳过的条目', '声明权限与实际调用', '打开报告']) {
      assert.ok(!source.includes(title), `no ${title}`);
    }
    for (const phrase of ['赋能', '一站式', '智能引擎', '无缝', '极致']) assert.ok(!source.includes(phrase), phrase);
  }
  assert.match(html, /<input\s+id="path-input"[\s\S]*?placeholder="本地路径、\.zip 或 GitHub 仓库地址"/u);
});

test('the page names no model, token or timing figure outside the one sentence about models', () => {
  const html = pageSource('miniapp/client/index.html');
  const app = pageSource('miniapp/client/app.js');
  const count = (source, word) => source.split(word).length - 1;
  for (const source of [html, app]) {
    assert.equal(count(source, 'Token') + count(source, 'token'), 0);
    assert.equal(count(source, '耗时'), 0);
    assert.ok(!source.includes('performance.now('));
    for (const call of ['alert(', 'confirm(', 'prompt(', 'showModal(', 'window.open(']) {
      assert.ok(!source.includes(call), `no ${call}`);
    }
  }
  assert.equal(count(html, '模型') + count(app, '模型'), 1);
  assert.ok(html.includes('不调用模型'));
  assert.ok(app.includes('Math.min(windowMs, UNDO_VISIBLE_MS)'), 'the undo button stays for the shorter of the two windows');
});

test('the intro panel is a four-row list that ends with the plugin version', () => {
  const html = pageSource('miniapp/client/index.html');
  const panel = /<dl id="intro-panel" class="intro-panel" hidden>([\s\S]*?)<\/dl>/u.exec(html)?.[1];
  assert.ok(panel);
  const rows = [...panel.matchAll(/<div class="intro-row">\s*<dt>([^<]*)<\/dt>\s*<dd>([^<]*)<\/dd>\s*<\/div>/gu)].map((match) => [match[1], match[2]]);
  assert.deepEqual(rows, [
    ['做什么', '安装前读一遍技能包、插件包、.zip 或 GitHub 仓库，列出会执行的命令、会连的域名、会读的包外路径和要求对用户隐瞒内容的文字，每条带文件和行号'],
    ['分析方式', '本地静态规则，不调用模型，不运行被检查的包；只有 GitHub 链接会联网下载公开仓库'],
    ['报告', '只存在本机'],
    ['版本', JSON.parse(pageSource('.minimax-plugin/plugin.json')).version],
  ]);
  const button = /<button type="button" id="intro-button"[^>]*>([\s\S]*?)<\/button>/u.exec(html);
  assert.ok(button, 'the intro button exists');
  assert.match(button[0], /aria-label="简介"/u);
  assert.match(button[0], /title="简介"/u);
  assert.match(button[0], /aria-expanded="false"/u);
  assert.match(button[0], /aria-controls="intro-panel"/u);
  assert.equal(button[1].replace(/<[^>]*>/gu, '').trim(), '', 'the button holds no visible text');
  assert.equal((button[1].match(/<svg\b/gu) ?? []).length, 1, 'the button holds one inline icon');
  assert.match(button[1], /<svg[^>]*aria-hidden="true"[^>]*focusable="false"[^>]*>/u);
  assert.match(button[1], /viewBox="0 0 16 16" width="16" height="16"/u);
  assert.match(button[1], /<circle cx="8" cy="8" r="6\.25"/u);
  assert.match(button[1], /<path d="M8 7\.4v3\.4"/u);
  assert.ok(!/[\u4e00-\u9fffA-Za-z\u{1F000}-\u{1FAFF}\u2600-\u27BF]/u.test(button[1].replace(/<[^>]*>/gu, '')), 'no letters, Han characters or emoji in the button');
  assert.ok(!html.replace(/<[^>]*>/gu, '').includes('简介'), 'the word is not shown anywhere on the page');
  const app = pageSource('miniapp/client/app.js');
  assert.match(app, /introButton\.setAttribute\('aria-expanded', String\(open\)\)/u);
});

test('the status bar is the last element of the page and holds the status and one action', () => {
  const html = pageSource('miniapp/client/index.html');
  const head = /<head>([\s\S]*?)<\/head>/u.exec(html)?.[1];
  assert.match(head, /<script type="module" src="\/assets\/app\.js"><\/script>/u);
  assert.match(
    html,
    /<\/main>\s*<div class="status-bar is-empty">\s*<div class="status-inner">\s*<p id="status" class="status" role="status" aria-live="polite"><\/p>\s*<button type="button" id="status-action" class="status-action" hidden>撤销<\/button>\s*<\/div>\s*<\/div>\s*<\/body>/u,
  );
  const main = /<main class="app">([\s\S]*?)<\/main>/u.exec(html)?.[1];
  const order = ['<header class="topbar">', '<h1>Skill Inspector</h1>', '<dl id="intro-panel"', '<form id="scan-form"', '<p id="host-note"', '</header>', '<nav class="tabs"', 'id="view-overview"', 'id="view-findings"', 'id="view-history"'];
  const positions = order.map((marker) => main.indexOf(marker));
  assert.ok(positions.every((position) => position >= 0), order.filter((marker, index) => positions[index] < 0).join(', '));
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b), 'head, tabs and the three views come in this order');
});

test('the page keeps the agreed hooks and drops the ones 1.0.2 had', () => {
  const html = pageSource('miniapp/client/index.html');
  const app = pageSource('miniapp/client/app.js');
  const css = pageSource('miniapp/client/styles.css');
  const kept = [
    'scan-form', 'path-input', 'scan-button', 'status', 'host-note', 'view-overview', 'view-findings', 'view-history', 'level-tiles',
    'commands-list', 'network-list', 'outside-list', 'permissions-line', 'export-markdown', 'export-json', 'hand-off',
    'level-filter', 'rule-filter', 'findings-count', 'findings-list', 'diff-base', 'diff-head', 'diff-button', 'diff-summary', 'diff-list',
    'history-toolbar', 'history-search', 'history-source', 'history-retention', 'history-count', 'history-page', 'history-prev', 'history-next',
    'history-clear', 'history-list', 'history-empty', 'history-confirm', 'history-confirm-text', 'history-confirm-ok', 'history-confirm-cancel',
  ];
  const added = [
    'intro-button', 'intro-panel', 'coverage-toggle', 'coverage-detail', 'status-action', 'history-from', 'history-to', 'history-date-clear',
    'history-favorite', 'history-select-all', 'history-actions-bar', 'history-selected-count', 'history-bulk-favorite', 'history-bulk-delete', 'history-selection-clear',
  ];
  for (const id of [...kept, ...added]) assert.ok(html.includes(`id="${id}"`), `the page has ${id}`);
  for (const id of ['summary-line', 'commands-count', 'network-count', 'outside-count', 'unanalyzable-list', 'unanalyzable-count', 'skipped-list', 'skipped-count', 'undo']) {
    assert.ok(!html.includes(`id="${id}"`), `${id} is gone`);
  }
  for (const className of ['badge', 'tag', 'button-danger', 'history-kind', 'history-stats', 'history-actions', 'history-main']) {
    assert.ok(!app.includes(`'${className}'`) && !html.includes(`class="${className}"`), `${className} is gone`);
  }
  for (const className of ['status-bar', 'level-dot', 'level-name', 'tile-label', 'finding-group', 'group-toggle', 'finding-group-title', 'finding-items', 'finding-row', 'finding-detail', 'row-toggle', 'row-detail', 'row-more', 'file-list', 'history-check', 'history-open', 'history-favorite', 'history-delete', 'history-meta']) {
    assert.ok(app.includes(`'${className}'`) || html.includes(className), `the page renders ${className}`);
    assert.ok(css.includes(`.${className}`), `the stylesheet styles ${className}`);
  }
  assert.match(html, /<input id="history-from" type="date" aria-label="起始日期" \/>/u);
  assert.match(html, /<input id="history-to" type="date" aria-label="结束日期" \/>/u);
  assert.match(html, /<button type="button" id="history-date-clear" disabled>清除日期<\/button>/u);
  for (const [id, label] of [['history-favorite', '只看收藏'], ['history-select-all', '全选']]) {
    assert.match(html, new RegExp(`<label class="check-field" for="${id}"><input id="${id}" type="checkbox" />${label}</label>`, 'u'));
  }
  assert.match(html, /<span id="history-selected-count" class="selected-count"><\/span>/u);
  assert.match(html, /<button type="button" id="history-bulk-favorite">收藏<\/button>\s*<button type="button" id="history-bulk-delete">删除<\/button>\s*<button type="button" id="history-selection-clear">取消选择<\/button>/u);
  // A quick delete never opens the confirmation, which stays for clear and retention only.
  assert.match(app, /request\(`\/reports\/\$\{encodeURIComponent\(id\)\}`, \{ method: 'DELETE' \}\)/u);
  assert.match(app, /request\('\/history\/delete', \{ method: 'POST', body: JSON\.stringify\(\{ ids \}\) \}\)/u);
  assert.match(app, /request\('\/history\/restore', \{ method: 'POST', body: JSON\.stringify\(\{ ids: pending\.ids \}\) \}\)/u);
  assert.match(app, /request\('\/history\/favorite', \{ method: 'POST', body: JSON\.stringify\(\{ ids, favorite \}\) \}\)/u);
  assert.match(app, /undo_expired/u);
  assert.match(app, /retention_limit/u);
});

test('the stylesheet uses no gradient, shadow or filter and raises the control height on coarse pointers', () => {
  const css = pageSource('miniapp/client/styles.css');
  for (const banned of ['gradient(', 'box-shadow', 'text-shadow', 'drop-shadow', 'filter:']) {
    assert.ok(!css.includes(banned), `no ${banned}`);
  }
  assert.ok(!css.includes('transition: all'), 'transitions name their properties');
  assert.match(css, /@media \(pointer: coarse\)\s*\{\s*:root\s*\{\s*--control-height:\s*44px;/u);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/u);
  assert.match(css, /\.scan-form input\[aria-invalid="true"\]/u);
  assert.match(css, /\.tabs\s*\{\s*position:\s*sticky;\s*top:\s*0;/u);
  assert.match(css, /\.status-bar\s*\{\s*position:\s*sticky;\s*bottom:\s*0;/u);
  assert.ok(!css.includes('@font-face'), 'no font is loaded');
});
