import assert from 'node:assert/strict';
import { test } from 'node:test';

import { groupCoverage, groupFindings, inputKindLabel, levelSummary, mergeCommands, visibleRows } from '../miniapp/client/report-view.js';

const LEVELS = ['需人工判断', '需关注', '提示'];

function finding(rule, level, file, line) {
  const titles = {
    'secret-env': '读取密钥环境变量',
    'install-pipe-shell': '指令文件把远端脚本直接交给 shell',
    'skipped-binary': '二进制文件已跳过',
  };
  return { id: `${rule}-${file}-${line}`, rule, level, title: titles[rule], file, line, snippet: 'x', match: 'x' };
}

test('findings are grouped by level in the fixed order and by rule in first-seen order', () => {
  const findings = [
    finding('skipped-binary', '提示', 'a.ttf', 0),
    finding('install-pipe-shell', '需关注', 'cli.md', 20),
    finding('secret-env', '需关注', 'probe.py', 456),
    finding('secret-env', '需关注', 'probe.py', 457),
    finding('skipped-binary', '提示', 'b.ttf', 0),
  ];
  const groups = groupFindings(findings, LEVELS);
  assert.deepEqual(
    groups.map((group) => [group.level, group.rule, group.findings.length]),
    [['需关注', 'install-pipe-shell', 1], ['需关注', 'secret-env', 2], ['提示', 'skipped-binary', 2]],
  );
  assert.deepEqual(groups[1].findings.map((entry) => entry.line), [456, 457], 'the order inside a group is the report order');
  assert.equal(groups[1].title, '读取密钥环境变量');
  assert.deepEqual(groupFindings([], LEVELS), []);
});

test('entries that were not read line by line are grouped by their reason text, largest group first', () => {
  const skipped = [
    ...Array.from({ length: 117 }, (_, index) => ({ file: `skips/schema-${index}.xsd`, reason: 'unsupported-type', label: '不按文本分析的文件已跳过', detail: '扩展名 .xsd 不按文本分析。' })),
    ...Array.from({ length: 56 }, (_, index) => ({ file: `skips/font-${index}.ttf`, reason: 'binary', label: '二进制文件已跳过', detail: '内容里有 NUL 字节，按二进制处理，没有逐行分析。' })),
    { file: '.git', reason: 'ignored-directory', label: '未扫描的目录', detail: '版本控制目录，没有扫描。' },
  ];
  const groups = groupCoverage({ skipped, unanalyzable: [] });
  assert.deepEqual(
    groups.map((group) => `${group.text} ${group.count}`),
    ['扩展名 .xsd 不按文本分析 117', '内容里有 NUL 字节，按二进制处理，没有逐行分析 56', '版本控制目录，没有扫描 1'],
  );
  assert.deepEqual(groups[2].files.map((item) => item.file), ['.git']);
  assert.equal(new Set(groups.map((group) => group.key)).size, 3);

  const bundles = groupCoverage({
    skipped: [{ file: 'x', reason: 'unreadable', label: '读不出来的条目已跳过', detail: '' }],
    unanalyzable: [
      { file: 'vendor/a.js', kind: 'vendor', bytes: 10 },
      { file: 'dist/app.js', kind: 'minified', bytes: 20 },
    ],
  });
  assert.deepEqual(
    bundles.map((group) => [group.text, group.count]),
    [['打包产物', 1], ['第三方目录', 1], ['读不出来的条目已跳过', 1]],
    'equal counts fall back to the code-point order of the text',
  );
  assert.equal(bundles[1].files[0].suffix, '（10 字节）');
  assert.deepEqual(groupCoverage({}).map((group) => group.text), []);
});

test('commands are merged by label with the counts summed and the files united', () => {
  const rows = mergeCommands([
    { label: 'Python 子进程', snippet: 'subprocess.run(', count: 3, files: ['b.py', 'a.py'] },
    { label: '直接调用进程 API', snippet: 'exec(', count: 1, files: ['c.js'] },
    { label: 'Python 子进程', snippet: 'os.system(', count: 2, files: ['c.js', 'a.py'] },
  ]);
  assert.deepEqual(
    rows.map((row) => [row.label, row.count, row.files]),
    [
      ['Python 子进程', 5, ['a.py', 'b.py', 'c.js']],
      ['直接调用进程 API', 1, ['c.js']],
    ],
  );
  assert.deepEqual(rows[0].entries.map((entry) => entry.snippet), ['subprocess.run(', 'os.system('], 'every original entry is kept for the expanded view');
  assert.deepEqual(mergeCommands([]), []);
});

test('the level summary lists what is above zero and says so when nothing is', () => {
  assert.equal(levelSummary({ 需人工判断: 0, 需关注: 3, 提示: 56 }, LEVELS), '需关注 3 · 提示 56');
  assert.equal(levelSummary({ 需人工判断: 1, 需关注: 0, 提示: 2 }, LEVELS), '需人工判断 1 · 提示 2');
  assert.equal(levelSummary({ 需人工判断: 0, 需关注: 0, 提示: 0 }, LEVELS), '0 条发现');
  assert.equal(levelSummary(undefined, LEVELS), '0 条发现');
});

test('lists show five rows until asked for the rest', () => {
  const rows = Array.from({ length: 11 }, (_, index) => index);
  assert.deepEqual(visibleRows(rows, false), [0, 1, 2, 3, 4]);
  assert.deepEqual(visibleRows(rows, true), rows);
  assert.deepEqual(visibleRows([1, 2], false), [1, 2]);
  assert.equal(inputKindLabel('github'), 'GitHub');
  assert.equal(inputKindLabel('zip'), 'zip');
  assert.equal(inputKindLabel('directory'), '目录');
});
