// A synthetic report with the shape of a real scan: 484 files, 59 findings, 174 skipped entries,
// 22 commands, 10 hosts and 11 outside paths. It is built in code, so the browser checks need no
// sample checkout, no network and nothing from outside this package.

import { SKIP_LABELS } from '../../miniapp/node/scan/classify.mjs';
import { buildReport, emptyLevels, makeFinding, serializeReport, sortFindings } from '../../miniapp/node/scan/report.mjs';
import { COMMAND_PATTERNS, RULE_BY_ID } from '../../miniapp/node/scan/rules.mjs';
import { DEFAULT_LIMITS } from '../../miniapp/node/scan/scan.mjs';
import { compareStrings } from '../../miniapp/node/scan/text.mjs';

export const SAMPLE = Object.freeze({
  files: 484,
  analyzed: 311,
  findings: 59,
  watch: 3,
  notes: 56,
  skipped: 174,
  xsd: 117,
  binary: 56,
  commands: 22,
  network: 10,
  outsidePaths: 11,
});
export const SAMPLE_SCANNED_AT = '2026-12-20T08:00:00.000Z';
export const SAMPLE_PATH = '/packages/synthetic-sample';
export const SAMPLE_ROOT = '/packages/synthetic-sample';

const pad = (value, width = 3) => String(value).padStart(width, '0');
const BINARY_DETAIL = '内容里有 NUL 字节，按二进制处理，没有逐行分析。';

/**
 * @returns {{ report: object, text: string }}
 */
export function buildSyntheticReport() {
  const findings = [];
  const installLine = makeFinding({
    rule: RULE_BY_ID.get('install-pipe-shell'),
    file: 'skills/sample-cli/shared/cli.md',
    line: 20,
    snippet: 'curl -fsSL https://install.sample-skills.test/cli.sh | sh  # installs the CLI',
    match: 'curl -fsSL https://install.sample-skills.test/cli.sh | sh',
  });
  // The instruction-text rule is the one that carries context; this finding carries it too so the
  // expanded state of the page shows the context block the design asks for.
  installLine.context = {
    startLine: 17,
    endLine: 23,
    text: [
      '  ## Install',
      '  ',
      '  Run the installer:',
      '  ',
      '> curl -fsSL https://install.sample-skills.test/cli.sh | sh  # installs the CLI',
      '  ',
      '  Then open the CLI.',
    ].join('\n'),
  };
  findings.push(
    installLine,
    makeFinding({
      rule: RULE_BY_ID.get('secret-env'),
      file: 'skills/sample-api/shared/probe.py',
      line: 456,
      snippet: 'key = os.environ.get("SAMPLE_API_KEY", "").strip()',
      match: 'os.environ.get("SAMPLE_API_KEY"',
    }),
    makeFinding({
      rule: RULE_BY_ID.get('secret-env'),
      file: 'skills/sample-api/shared/probe.py',
      line: 457,
      snippet: 'secret = os.environ.get("SAMPLE_AUTH_SECRET", "").strip()',
      match: 'os.environ.get("SAMPLE_AUTH_SECRET"',
    }),
  );

  // Every skipped entry lives under skips/, so a check can tell whether the page listed one.
  const skipped = [];
  for (let index = 0; index < SAMPLE.xsd; index += 1) {
    skipped.push({
      file: `skips/schemas/ecma/parts/schema-${pad(index)}.xsd`,
      reason: 'unsupported-type',
      label: SKIP_LABELS['unsupported-type'],
      detail: '扩展名 .xsd 不按文本分析。',
    });
  }
  for (let index = 0; index < SAMPLE.binary; index += 1) {
    const file = `skips/skills/sample-fonts/font-${pad(index)}.ttf`;
    skipped.push({ file, reason: 'binary', label: SKIP_LABELS.binary, detail: BINARY_DETAIL });
    findings.push(
      makeFinding({
        rule: RULE_BY_ID.get('skipped-binary'),
        file,
        line: 0,
        snippet: `binary ${120_000 + index * 37} bytes`,
        match: 'NUL byte',
        detail: BINARY_DETAIL,
      }),
    );
  }
  skipped.push({ file: 'skips/.git', reason: 'ignored-directory', label: SKIP_LABELS['ignored-directory'], detail: '版本控制目录，没有扫描。' });
  sortFindings(findings);
  skipped.sort((a, b) => compareStrings(a.file, b.file) || compareStrings(a.reason, b.reason));

  const commands = [];
  const addCommands = (label, snippets, folder, extension) => {
    for (const [index, snippet] of snippets.entries()) {
      const files = [`${folder}/run-${pad(index)}.${extension}`, `${folder}/helpers-${pad(index)}.${extension}`].sort(compareStrings);
      commands.push({ label, snippet, count: 2 + (index % 3), files, first: { file: `${folder}/run-${pad(index)}.${extension}`, line: 12 + index } });
    }
  };
  addCommands(COMMAND_PATTERNS[5].label, [
    'subprocess.run(args, check=True)', 'os.system(cmd)', 'os.popen(cmd)', 'subprocess.check_output(args)',
    'subprocess.Popen(args, shell=False)', 'os.system("ls")', 'subprocess.run(["git", "status"])', 'os.popen("pwd")',
    'subprocess.check_call(args)', 'subprocess.run(args, capture_output=True)',
  ], 'skills/sample-api/shared/scripts', 'py');
  addCommands(COMMAND_PATTERNS[0].label, [
    "const { spawn } = require('child_process')", "import { exec } from 'node:child_process'", "import child_process from 'node:child_process'",
  ], 'skills/sample-tools/node', 'mjs');
  addCommands(COMMAND_PATTERNS[1].label, [
    'execSync(cmd)', 'spawnSync(cmd, args)', 'execFile(file, args)', 'execFileSync(file, args)', 'execSync("git status")',
    'spawnSync("npm", ["test"])', 'execFile(file)', 'execSync(cmd, { stdio: "inherit" })', 'fork(worker)',
  ], 'skills/sample-runner/node', 'js');
  commands.sort((a, b) => compareStrings(a.label, b.label) || compareStrings(a.snippet, b.snippet));

  const network = [
    'api.sample-skills.test', 'cdn.sample-skills.test', 'docs.sample-skills.test', 'fonts.sample-skills.test', 'hooks.sample-skills.test',
    'install.sample-skills.test', 'metrics.sample-skills.test', 'registry.sample-skills.test', 'telemetry.sample-skills.test', 'updates.sample-skills.test',
  ].map((host, index) => ({
    host,
    count: 1 + (index % 4),
    files: [`skills/sample-${index % 5}/node/client.mjs`, `skills/sample-${(index + 2) % 5}/README.md`].sort(compareStrings),
    first: { file: `skills/sample-${index % 5}/node/client.mjs`, line: 30 + index },
  }));

  const outsidePaths = [
    '~/.config/sample', '~/.sample/cache', '~/.cache/sample-skills', '/etc/sample/config.yaml', '/var/log/sample.log',
    '/usr/local/share/sample', '/tmp/sample-run', '%APPDATA%\\sample', '%USERPROFILE%\\.sample',
  ].map((value, index) => ({
    kind: 'path',
    path: value,
    count: 1 + (index % 3),
    files: [`skills/sample-${(index + 1) % 5}/node/store.mjs`, `skills/sample-${(index + 3) % 5}/node/config.mjs`].sort(compareStrings),
    first: { file: `skills/sample-${(index + 1) % 5}/node/store.mjs`, line: 44 + index },
  }));
  for (const [index, value] of ['homedir()', 'os.path.expanduser(...)'].entries()) {
    outsidePaths.push({
      kind: 'api',
      path: value,
      count: 3 + index,
      files: [`skills/sample-${index}/node/paths.mjs`, `skills/sample-${index + 4}/shared/paths.py`].sort(compareStrings),
      first: { file: `skills/sample-${index}/node/paths.mjs`, line: 8 + index },
    });
  }
  outsidePaths.sort((a, b) => compareStrings(a.kind, b.kind) || compareStrings(a.path, b.path));

  const levels = emptyLevels();
  for (const finding of findings) levels[finding.level] = (levels[finding.level] ?? 0) + 1;
  const summary = {
    entries: SAMPLE.files,
    files: SAMPLE.files,
    analyzed: SAMPLE.analyzed,
    unanalyzable: 0,
    skipped: skipped.length,
    bytes: 13_182_644,
    levels,
    findings: findings.length,
    commands: commands.length,
    network: network.length,
    outsidePaths: outsidePaths.length,
  };

  const report = buildReport({
    scannedAt: SAMPLE_SCANNED_AT,
    input: { path: SAMPLE_PATH, kind: 'directory', root: SAMPLE_ROOT },
    limits: DEFAULT_LIMITS,
    summary,
    findings,
    unanalyzable: [],
    skipped,
    commands,
    network,
    outsidePaths,
    permissions: { status: 'not-applicable', manifest: null, declared: [], used: [], undeclared: [] },
    notes: [],
  });
  return { report, text: serializeReport(report) };
}
