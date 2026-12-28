import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

import { packageRoot } from './helpers.mjs';

const readme = readFileSync(path.join(packageRoot, 'README.md'), 'utf8');
const styles = readFileSync(path.join(packageRoot, 'miniapp', 'client', 'styles.css'), 'utf8');
const read = (file) => readFileSync(path.join(packageRoot, file), 'utf8');

// The colour tokens both schemes agree on (TASK-SPEC 1.0.3, section "页面：token 表").
const COLOURS = {
  light: {
    '--bg': '#ffffff',
    '--surface': '#ffffff',
    '--surface-2': '#f4f4f4',
    '--surface-hover': '#f4f4f4',
    '--surface-pressed': '#e8e8e8',
    '--surface-disabled': '#f4f4f4',
    '--text': '#1a1a1a',
    '--muted': '#5c5c5c',
    '--disabled-text': '#767676',
    '--line': '#e0e0e0',
    '--control-line': '#8c8c8c',
    '--control-line-hover': '#5c5c5c',
    '--primary': '#1a1a1a',
    '--on-primary': '#ffffff',
    '--primary-hover': '#000000',
    '--primary-pressed': '#333333',
    '--focus-ring': '#1a1a1a',
    '--review': '#b42318',
    '--watch': '#7f6000',
    '--note': '#5c5c5c',
  },
  dark: {
    '--bg': '#1a1a1a',
    '--surface': '#242424',
    '--surface-2': '#262626',
    '--surface-hover': '#2e2e2e',
    '--surface-pressed': '#383838',
    '--surface-disabled': '#242424',
    '--text': '#ececec',
    '--muted': '#a8a8a8',
    '--disabled-text': '#8c8c8c',
    '--line': '#3a3a3a',
    '--control-line': '#7a7a7a',
    '--control-line-hover': '#a8a8a8',
    '--primary': '#ececec',
    '--on-primary': '#1a1a1a',
    '--primary-hover': '#ffffff',
    '--primary-pressed': '#cfcfcf',
    '--focus-ring': '#ececec',
    '--review': '#ff7b72',
    '--watch': '#d4a72c',
    '--note': '#a8a8a8',
  },
};

function variablesOf(block) {
  return new Map([...block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gu)].map((match) => [match[1], match[2].trim().toLowerCase()]));
}

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

test('the README describes what 1.0.3 added and keeps its wording rules', () => {
  for (const phrase of ['date boxes', '只看收藏', '已选 N 份', '撤销', 'favourite', '覆盖明细', '显示全部 N 条', 'does not call any model']) {
    assert.ok(readme.includes(phrase), `the README mentions ${phrase}`);
  }
  assert.match(readme, /trash icon on a row deletes that report at once[\s\S]{0,500}for 10 seconds/u, 'the README says the delete is immediate and undoable for 10 seconds');
  assert.match(readme, /groups the findings by level and then by rule/u);
  assert.match(readme, /`history\.json`[^\n]*`favorite`/u, 'the README says the favourite mark lives in history.json');
  assert.ok(!readme.includes('bundles that were not analysed'), 'the README no longer describes the two removed panels');
  for (const file of [
    'miniapp/node/undo.mjs',
    'miniapp/client/report-view.js',
    'tests/visual/overview-browser-check.mjs',
    'tests/visual/history-browser-check.mjs',
    'tests/visual/synthetic-sample.mjs',
  ]) {
    assert.ok(readme.includes(file), `the README lists ${file}`);
  }
  for (const banned of ['GPT', 'Claude', 'Gemini', 'DeepSeek', 'GLM', 'Qwen', 'LLM', 'Llama', '大模型']) {
    assert.ok(!readme.includes(banned), `the README names no ${banned}`);
  }
  for (const line of readme.split('\n')) {
    if (/token/iu.test(line)) assert.ok(!/\d/u.test(line), `a line that mentions a token carries no figure: ${line.trim()}`);
  }
});

test('the stylesheet carries the agreed colour tokens for both schemes and nothing else', () => {
  const light = variablesOf(/:root\s*\{([^}]*)\}/u.exec(styles)[1]);
  const dark = variablesOf(/@media \(prefers-color-scheme: dark\)\s*\{\s*:root\s*\{([^}]*)\}/u.exec(styles)[1]);
  for (const [name, value] of Object.entries(COLOURS.light)) assert.equal(light.get(name), value, `light ${name}`);
  for (const [name, value] of Object.entries(COLOURS.dark)) assert.equal(dark.get(name), value, `dark ${name}`);
  const colourNames = (block) => [...block].filter(([, value]) => /^#[0-9a-f]{6}$/u.test(value)).map(([name]) => name).sort();
  assert.deepEqual(colourNames(light), Object.keys(COLOURS.light).sort(), 'the light scheme defines no other colour');
  assert.deepEqual(colourNames(dark), Object.keys(COLOURS.dark).sort(), 'the dark scheme defines no other colour');
});

test('every colour literal in the page and the icon masters is one of the agreed values', () => {
  const allowed = new Set([...Object.values(COLOURS.light), ...Object.values(COLOURS.dark), '#f85149']);
  for (const file of [
    'miniapp/client/styles.css',
    'miniapp/client/index.html',
    'miniapp/client/app.js',
    'icon.svg',
    'icon-dark.svg',
    'ICON-DESIGN.md',
  ]) {
    for (const match of read(file).matchAll(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/gu)) {
      assert.ok(allowed.has(match[0].toLowerCase()), `${file}: ${match[0]}`);
    }
  }
});

test('the font stacks name system families only', () => {
  const light = variablesOf(/:root\s*\{([^}]*)\}/u.exec(styles)[1]);
  const families = (value) => value.split(',').map((family) => family.trim().replace(/^"|"$/gu, '').toLowerCase());
  const system = new Set([
    '-apple-system', 'blinkmacsystemfont', 'segoe ui', 'pingfang sc', 'hiragino sans gb', 'microsoft yahei', 'noto sans cjk sc', 'sans-serif',
    'ui-monospace', 'sfmono-regular', 'cascadia mono', 'segoe ui mono', 'menlo', 'consolas', 'liberation mono', 'monospace',
  ]);
  for (const token of ['--font-sans', '--font-mono']) {
    for (const family of families(light.get(token))) assert.ok(system.has(family), `${token}: ${family}`);
  }
  assert.ok(!styles.includes('@font-face'));
});

test('the icon masters changed colour only and the PNG set was regenerated', () => {
  const shape = (file) => sha256(read(file).replace(/#[0-9A-Fa-f]{6}\b/gu, '#COLOR'));
  assert.equal(shape('icon.svg'), '91bfd6ca3dd071c792420a743d058e87ddeaca705a83bba8c0dd4f80449cf34d', 'the light master kept its geometry');
  assert.equal(shape('icon-dark.svg'), '91bfd6ca3dd071c792420a743d058e87ddeaca705a83bba8c0dd4f80449cf34d', 'the dark master kept its geometry');
  const colours = (file) => [...new Set(read(file).match(/#[0-9A-Fa-f]{6}\b/gu))].map((value) => value.toUpperCase()).sort();
  assert.deepEqual(colours('icon.svg'), ['#1A1A1A', '#B42318', '#F4F4F4']);
  assert.deepEqual(colours('icon-dark.svg'), ['#262626', '#ECECEC', '#F85149']);
  const previous = {
    'icon-128.png': 'bf1f828d7e699387464ce93cf1b89d3962a474af05f063a6a9e0e8302d9098dc',
    'icon-16.png': '8b76248993eb8c3b74f5c1356e4ecc2541c8360974acb9ea68c704258e003c12',
    'icon-256.png': '00fae83e60e887eeede2790ad1b27f3921508fb81a5051b25b16b4feb0cc6cb7',
    'icon-32.png': 'b21ac8adf94581a6b4ebdb61938a1b7c209cd0c222b4a066805ae56bb177b513',
    'icon-48.png': 'fdeab6f8463ff610d74aa9631f3b0a1a8c766f946a8ea5fad5746f1c100ea352',
    'icon-dark-128.png': '80b1eb0c4c5d6e7f5232fbec6d00f268f0b2e1115c63e11567b05b3b3fc0baa4',
    'icon-dark-16.png': '060fd41521360eb74f1e53da85a23198248a46f44cca9c448f58b524c969639b',
    'icon-dark-256.png': 'e921df1dc2ab87ec191d8e4cfa8454f733f03320229c21063572fdc71132ac02',
    'icon-dark-32.png': '1076da42716f6cb1096f1c8aaa3987f01249dbc9c2db4f9bd7d2e5f4df224144',
    'icon-dark-48.png': '8ce3450204d71b560cfa868e100bcefd9f2ac889ccd5d4153fc56ee81b280c10',
    'icon-dark.png': '80b1eb0c4c5d6e7f5232fbec6d00f268f0b2e1115c63e11567b05b3b3fc0baa4',
    'icon.png': 'bf1f828d7e699387464ce93cf1b89d3962a474af05f063a6a9e0e8302d9098dc',
  };
  for (const [file, hash] of Object.entries(previous)) {
    assert.notEqual(sha256(readFileSync(path.join(packageRoot, file))), hash, `${file} was regenerated`);
  }
  const design = read('ICON-DESIGN.md');
  for (const value of ['#F4F4F4', '#1A1A1A', '#B42318', '#262626', '#ECECEC', '#F85149']) assert.ok(design.includes(value), value);
  for (const old of ['#F1F5F9', '#0F172A', '#B45309', '#F8FAFC', '#FBBF24']) assert.ok(!design.includes(old), `no ${old}`);
});

test('the design contract names the same colour tokens as the stylesheet', () => {
  const design = read('UI-DESIGN.md');
  for (const word of ['纸白', '墨蓝', '信号橙', '编辑式']) assert.ok(!design.includes(word), `no ${word}`);
  const split = design.indexOf('### 深色');
  assert.ok(split > 0, 'UI-DESIGN.md has a dark token table');
  const lightPart = design.slice(0, split);
  const darkPart = design.slice(split, design.indexOf('### 禁止项'));
  for (const name of Object.keys(COLOURS.light)) {
    const lightRow = `| \`${name}\` | \`#${COLOURS.light[name].slice(1).toUpperCase()}\` |`;
    const darkRow = `| \`${name}\` | \`#${COLOURS.dark[name].slice(1).toUpperCase()}\``;
    assert.ok(lightPart.includes(lightRow), `UI-DESIGN.md lists ${name} with the light value`);
    assert.ok(darkPart.includes(darkRow), `UI-DESIGN.md lists ${name} with the dark value`);
  }
  for (const topic of ['撤销', '收藏', '只看收藏', '全选', '操作条', '日期', '简介', '覆盖明细', '分组']) {
    assert.ok(design.includes(topic), `UI-DESIGN.md explains ${topic}`);
  }
});

test('the synthetic sample has the shape of the real scan the layout budgets were drawn from', async () => {
  const { SAMPLE, buildSyntheticReport } = await import('./visual/synthetic-sample.mjs');
  const { report, text } = buildSyntheticReport();
  assert.equal(text, buildSyntheticReport().text, 'the sample is deterministic');
  assert.equal(report.scannedAt, '2026-12-20T08:00:00.000Z');
  assert.equal(report.findings.length, 59);
  assert.deepEqual(report.summary.levels, { '需人工判断': 0, '需关注': 3, '提示': 56 });
  assert.equal(report.findings.filter((finding) => finding.rule === 'skipped-binary').length, 56);
  assert.deepEqual(new Set(report.findings.filter((finding) => finding.level === '需关注').map((finding) => finding.rule)), new Set(['install-pipe-shell', 'secret-env']));
  assert.equal(report.skipped.length, 174);
  const reasons = {};
  for (const entry of report.skipped) reasons[entry.reason] = (reasons[entry.reason] ?? 0) + 1;
  assert.deepEqual(reasons, { 'unsupported-type': 117, binary: 56, 'ignored-directory': 1 });
  assert.ok(report.skipped.every((entry) => entry.file.startsWith('skips/')), 'every skipped file is under skips/');
  assert.equal(report.unanalyzable.length, 0);
  assert.equal(report.summary.files, 484);
  assert.equal(report.summary.analyzed, 311);
  assert.equal(report.commands.length, 22);
  assert.equal(report.network.length, 10);
  assert.equal(report.outsidePaths.length, 11);
  assert.deepEqual(
    { files: SAMPLE.files, analyzed: SAMPLE.analyzed, findings: SAMPLE.findings, watch: SAMPLE.watch, notes: SAMPLE.notes, skipped: SAMPLE.skipped, xsd: SAMPLE.xsd, binary: SAMPLE.binary, commands: SAMPLE.commands, network: SAMPLE.network, outsidePaths: SAMPLE.outsidePaths },
    { files: 484, analyzed: 311, findings: 59, watch: 3, notes: 56, skipped: 174, xsd: 117, binary: 56, commands: 22, network: 10, outsidePaths: 11 },
  );
});

test('no test file leans on a sample checkout outside the package', () => {
  const dir = path.join(packageRoot, 'tests');
  const files = [];
  const walk = (current) => {
    for (const name of readdirSync(current)) {
      const full = path.join(current, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(?:mjs|js|json)$/u.test(name)) files.push(full);
    }
  };
  walk(dir);
  for (const file of files) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /evidence[\\/]/u, `${path.relative(packageRoot, file)} references a local evidence path`);
  }
});

test('the browser evidence matches what the two checks recorded', () => {
  const dir = path.join(packageRoot, 'tests', 'visual');
  const overview = JSON.parse(readFileSync(path.join(dir, 'overview-visual-result.json'), 'utf8'));
  const history = JSON.parse(readFileSync(path.join(dir, 'history-visual-result.json'), 'utf8'));
  assert.equal(overview.packageVersion, '1.0.3');
  assert.equal(history.packageVersion, '1.0.3');
  // The height of a view is its bottom edge (getBoundingClientRect().bottom + scrollY);
  // document.documentElement.scrollHeight is never below the viewport, so it is only recorded.
  assert.ok(overview.overviewContentHeight <= 1400, `the overview view ends at ${overview.overviewContentHeight}px`);
  assert.ok(overview.findingsContentHeight <= 750, `the findings view ends at ${overview.findingsContentHeight}px`);
  assert.ok(overview.overviewHeight >= overview.overviewContentHeight);
  assert.ok(overview.findingsHeight >= overview.findingsContentHeight);
  assert.equal(overview.skipRowsBeforeExpand, 'none');
  assert.equal(overview.emptyState.bodyHeight, overview.emptyState.innerHeight, 'an empty page fills the viewport');
  assert.equal(overview.emptyState.barBottom, overview.emptyState.innerHeight, 'a status message sits on the bottom edge');

  const names = readdirSync(dir);
  const union = new Set([...overview.screenshots, ...history.screenshots]);
  const pngs = new Set(names.filter((name) => name.endsWith('.png')));
  assert.deepEqual(pngs, union, 'the screenshots in the folder are exactly the ones the results list');
  for (const name of names) assert.ok(!name.includes('delete-confirm'), `${name} should not exist`);
  assert.deepEqual(history.searchSelection.debounce, { disabled: true, hidden: true, checked: 0 });
  assert.deepEqual(history.searchSelection.pending, history.searchSelection.debounce);
  assert.equal(history.searchSelection.matchingWrites, 2);
  assert.equal(history.searchSelection.previousMatchesKept, 14);
  for (const record of history.records) {
    assert.deepEqual(record.rejectedDate, { page: '2 / 2 页', sameRows: true, rows: 4 });
    for (const flow of ['quick-delete', 'undo', 'favorite', 'bulk-delete', 'date-filter', 'clear', 'retention']) {
      assert.ok(record.flows.includes(flow), `${record.name} covers ${flow}`);
    }
    assert.deepEqual(record.overflow, { first: [], end: [] }, `${record.name}: no horizontal overflow`);
  }
  assert.deepEqual([...new Set(history.records.map((record) => record.viewport.width))].sort((x, y) => x - y), [390, 620, 1280]);
  for (const name of ['wide-light', 'panel-light', 'mobile-light', 'wide-dark', 'panel-dark', 'mobile-dark']) {
    const audit = overview[`${name}Overview`].audit;
    if (name.endsWith('-light')) assert.equal(new Set(overview[`${name}Overview`].coverageKeys).size, 3);
    assert.equal(audit.colourOffenderCount, 0, `${name}: colours`);
    assert.equal(audit.hueOffenderCount, 0, `${name}: hue positions`);
    assert.equal(audit.fontOffenderCount, 0, `${name}: font sizes`);
    assert.deepEqual(audit.controlOffenders, [], `${name}: control heights`);
    assert.ok(audit.controlCount >= 10);
  }
  assert.deepEqual(overview.hostNotes.full, { text: '', shown: false, height: 0, subscribed: true });
});
