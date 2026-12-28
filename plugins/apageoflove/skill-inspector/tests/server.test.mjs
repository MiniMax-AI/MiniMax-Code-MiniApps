import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

import { filterHistory } from '../miniapp/client/history-view.js';

import { buildZip, cleanupTempDirs, fakeContext, fixture, freePort, packageRoot, request, tempDir } from './helpers.mjs';
import { parseGitHubUrl } from '../miniapp/node/github.mjs';
import { start } from '../miniapp/node/server.mjs';
import { createStore } from '../miniapp/node/store.mjs';
import { createUndoBuffer } from '../miniapp/node/undo.mjs';
import { readFileSync as readPackageFile } from 'node:fs';

let app;

async function boot(dataDir, options = {}) {
  const port = await freePort();
  const lifecycle = await start(fakeContext(dataDir, port), options);
  return { port, base: `http://127.0.0.1:${port}`, dataDir, lifecycle };
}

// An offline stand-in for the real downloader: same public contract, same unique temporary root,
// but no network. It lets the HTTP diff route prove that compareRoot survives different temp dirs.
function injectedGitHubArchive({ dataDir, url, scan }) {
  const parsed = parseGitHubUrl(url);
  const directory = mkdtempSync(path.join(dataDir, 'github-injected-'));
  const file = path.join(directory, 'archive.zip');
  writeFileSync(file, buildZip([{ name: 'repo/README.md', data: Buffer.from('# public archive\n') }]));
  return Promise.resolve()
    .then(() => scan(file, { originalUrl: url, canonicalUrl: parsed.url, downloadUrl: parsed.downloadUrl }))
    .finally(() => rmSync(directory, { recursive: true, force: true }));
}

before(async () => {
  app = await boot(tempDir('skill-inspector-data-'));
});

after(async () => {
  await app?.lifecycle.dispose();
  cleanupTempDirs();
});

test('the page, its assets and the error routes answer', async () => {
  const page = await request(app.base, '/inspector');
  assert.equal(page.status, 200);
  assert.match(page.text, /<title>Skill Inspector<\/title>/u);

  const script = await request(app.base, '/assets/app.js');
  assert.equal(script.status, 200);
  assert.match(script.text, /skill-inspector/u);

  const queue = await request(app.base, '/assets/scan-queue.js');
  assert.equal(queue.status, 200);
  assert.match(queue.text, /createScanQueue/u);

  const diffView = await request(app.base, '/assets/diff-view.js');
  assert.equal(diffView.status, 200);
  assert.match(diffView.text, /validateDiffSelection/u);

  const historyView = await request(app.base, '/assets/history-view.js');
  assert.equal(historyView.status, 200);
  assert.match(historyView.text, /filterHistory/u);

  const styles = await request(app.base, '/assets/styles.css');
  assert.equal(styles.status, 200);
  assert.match(styles.text, /\.finding/u);

  const trailing = await request(app.base, '/inspector/');
  assert.equal(trailing.status, 200);

  const missing = await request(app.base, '/api/nothing');
  assert.equal(missing.status, 404);
  assert.equal(missing.payload.error, 'not_found');

  const wrongMethod = await request(app.base, '/api/rules', { method: 'POST', body: '{}' });
  assert.equal(wrongMethod.status, 405);

  const unknownAsset = await request(app.base, '/assets/../miniapp.json');
  assert.ok(unknownAsset.status === 404 || unknownAsset.status === 400);
});

// Both page entries must load the whole page: the references in the HTML are resolved the way a
// browser resolves them from that entry, and every one of them has to answer.
test('the page loads from /inspector and from /inspector/ alike', async () => {
  const references = [];
  for (const entry of ['/inspector', '/inspector/']) {
    const page = await request(app.base, entry);
    assert.equal(page.status, 200, entry);
    const refs = [...page.text.matchAll(/(?:href|src)="([^"]+)"/gu)].map((match) => match[1]);
    assert.ok(refs.length >= 2, `${entry}: the page references its assets`);
    references.push({ entry, refs });
  }
  assert.deepEqual(references[0].refs, references[1].refs, 'both entries serve the same page');
  for (const { entry, refs } of references) {
    for (const ref of refs) {
      const resolved = new URL(ref, `${app.base}${entry}`);
      assert.equal(resolved.origin, new URL(app.base).origin, `${ref} stays same-origin from ${entry}`);
      const asset = await request(app.base, `${resolved.pathname}${resolved.search}`);
      assert.equal(asset.status, 200, `${ref} from ${entry} resolves to ${resolved.pathname}`);
    }
  }
});

test('a report and its history are written to a temporary file and renamed over the target', () => {
  const dataDir = tempDir('skill-inspector-atomic-');
  const store = createStore(dataDir);
  const report = {
    scannedAt: '2026-01-01T00:00:00.000Z',
    input: { path: '/pkg', kind: 'directory', root: '/pkg' },
    summary: { levels: { '需人工判断': 0, '需关注': 0, '提示': 0 }, findings: 0 },
  };
  const writes = [];
  const renames = [];
  const settingsWrites = [];
  const realWrite = fs.writeFileSync;
  const realRename = fs.renameSync;
  fs.writeFileSync = (file, data) => {
    writes.push(String(file));
    return realWrite(file, data);
  };
  fs.renameSync = (from, to) => {
    renames.push([String(from), String(to)]);
    return realRename(from, to);
  };
  try {
    const id = store.saveReport(report, '{"ok":true}\n');
    const reportTarget = path.join(dataDir, 'reports', `${id}.json`);
    const reportWrites = writes.filter((file) => file.startsWith(`${path.join(dataDir, 'reports')}${path.sep}`));
    assert.equal(reportWrites.length, 1, 'the report is written once');
    assert.notEqual(reportWrites[0], reportTarget, 'not straight to its target');
    assert.ok(path.basename(reportWrites[0]).includes('.tmp-'), 'but to a temporary file');
    assert.equal(path.dirname(reportWrites[0]), path.dirname(reportTarget), 'in the same directory');
    const reportRename = renames.find(([, to]) => to === reportTarget);
    assert.ok(reportRename, 'the temporary file is renamed over the target');
    assert.equal(reportRename[0], reportWrites[0]);
    assert.equal(readFileSync(reportTarget, 'utf8'), '{"ok":true}\n');

    const historyTarget = path.join(dataDir, 'history.json');
    const historyRename = renames.find(([, to]) => to === historyTarget);
    assert.ok(historyRename, 'history.json is renamed over its target as well');
    assert.equal(path.dirname(historyRename[0]), path.dirname(historyTarget));
    assert.deepEqual(
      readdirSync(path.join(dataDir, 'reports')).filter((name) => name.includes('.tmp-')),
      [],
      'no temporary file is left behind',
    );
  } finally {
    fs.writeFileSync = realWrite;
    fs.renameSync = realRename;
  }

  const settingsStore = createStore(dataDir);
  const realSettingsWrite = fs.writeFileSync;
  const realSettingsRename = fs.renameSync;
  renames.length = 0;
  fs.writeFileSync = (file, data) => {
    settingsWrites.push(String(file));
    return realSettingsWrite(file, data);
  };
  fs.renameSync = (from, to) => {
    renames.push([String(from), String(to)]);
    return realSettingsRename(from, to);
  };
  try {
    settingsStore.setRetention(10);
    const settingsTarget = path.join(dataDir, 'settings.json');
    assert.equal(settingsWrites.length, 2, 'the setting and the trimmed history each write atomically');
    const settingsWrite = settingsWrites.find((file) => file.startsWith(`${settingsTarget}.tmp-`));
    assert.ok(settingsWrite);
    assert.notEqual(settingsWrite, settingsTarget);
    assert.ok(path.basename(settingsWrite).includes('.tmp-'));
    const settingsRename = renames.find(([, to]) => to === settingsTarget);
    assert.ok(settingsRename);
    assert.equal(settingsRename[0], settingsWrites.find((file) => file.startsWith(`${settingsTarget}.tmp-`)));
    assert.deepEqual(JSON.parse(readFileSync(settingsTarget, 'utf8')), { retention: 10 });
    assert.deepEqual(
      readdirSync(dataDir).filter((name) => name.includes('.tmp-')),
      [],
      'no settings or history temporary file is left behind',
    );
  } finally {
    fs.writeFileSync = realSettingsWrite;
    fs.renameSync = realSettingsRename;
  }
});

test('a scan of a directory returns a report, and the stored JSON is what an export returns', async () => {
  const scan = await request(app.base, '/api/scan', {
    method: 'POST',
    body: JSON.stringify({ path: fixture('secrets') }),
  });
  assert.equal(scan.status, 200);
  assert.ok(scan.payload.id);
  assert.equal(scan.payload.report.summary.findings, 6);
  assert.equal(scan.payload.report.input.kind, 'directory');

  const stored = readFileSync(path.join(app.dataDir, 'reports', `${scan.payload.id}.json`), 'utf8');
  const exported = await request(app.base, `/api/reports/${scan.payload.id}`);
  assert.equal(exported.status, 200);
  assert.equal(exported.text, stored, 'the export is the stored report, byte for byte');

  const markdown = await request(app.base, `/api/reports/${scan.payload.id}/markdown`);
  assert.equal(markdown.status, 200);
  assert.match(markdown.text, /## 发现列表/u);
  assert.match(markdown.text, /硬编码密钥/u);
  for (const word of ['恶意', '安全']) assert.ok(!markdown.text.includes(word));

  const missing = await request(app.base, '/api/reports/does-not-exist');
  assert.equal(missing.status, 404);
});

test('a scan of a .zip path returns a report too', async () => {
  const dir = tempDir('skill-inspector-zipscan-');
  const file = path.join(dir, 'plugin.zip');
  writeFileSync(
    file,
    buildZip([
      { name: 'pkg/miniapp/node/usage.mjs', data: Buffer.from("const root = join(homedir(), '.minimax/v2');\n") },
      { name: 'pkg/README.md', data: Buffer.from('# pkg\n') },
    ]),
  );
  const scan = await request(app.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: file }) });
  assert.equal(scan.status, 200);
  assert.equal(scan.payload.report.input.kind, 'zip');
  assert.equal(scan.payload.report.summary.entries, 2);
  assert.ok(scan.payload.report.findings.some((entry) => entry.rule === 'host-data'));
  rmSync(dir, { recursive: true, force: true });
});

test('an invalid GitHub input is a 4xx response and creates no temporary files', async () => {
  const before = readdirSync(app.dataDir).sort();
  for (const pathValue of ['http://github.com/a/b', 'https://gitlab.com/a/b', 'https://github.com/a', 'https://github.com/a/b?x=1']) {
    const response = await request(app.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: pathValue }) });
    assert.equal(response.status, 400, `${pathValue} must be refused`);
    assert.equal(response.payload.error, 'invalid-github-url');
    assert.ok(response.payload.message.length > 0);
  }
  assert.deepEqual(readdirSync(app.dataDir).sort(), before);
});

test('the diff route refuses reports from different real roots', async () => {
  const first = await request(app.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: fixture('host-data') }) });
  const second = await request(app.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: fixture('secrets') }) });
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const response = await request(app.base, `/api/diff?base=${first.payload.id}&head=${second.payload.id}`);
  assert.equal(response.status, 400);
  assert.equal(response.payload.error, 'different-roots');
});

test('an invalid path is refused with an explanation', async () => {
  for (const pathValue of ['/tmp/skill-inspector/../secrets', 'plugins/x', '']) {
    const response = await request(app.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: pathValue }) });
    assert.equal(response.status, 400, `${pathValue} must be refused`);
    assert.equal(response.payload.error, 'invalid-path');
    assert.ok(response.payload.message.length > 0);
  }
  const missing = await request(app.base, '/api/scan', {
    method: 'POST',
    body: JSON.stringify({ path: path.join(tempDir('skill-inspector-none-'), 'nope') }),
  });
  assert.equal(missing.status, 400);
  assert.equal(missing.payload.error, 'not-found');
  const broken = await request(app.base, '/api/scan', { method: 'POST', body: '{not json' });
  assert.equal(broken.status, 400);
});

test('identical GitHub archives have stable report bytes apart from scannedAt', async (t) => {
  const { base, get } = await historyFixture(t, { githubArchive: injectedGitHubArchive });
  for (const url of ['https://github.com/acme/widgets', 'https://github.com/acme/widgets/tree/main']) {
    const scan = async () => {
      const result = await request(base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: url }) });
      assert.equal(result.status, 200);
      const { id, report } = result.payload;
      assert.equal(report.input.path, url);
      assert.equal(report.input.root, `github:${url}`);
      assert.equal(report.input.compareRoot, report.input.root);
      const { text } = await get(`/api/reports/${id}`);
      assert.ok(!text.includes('github-injected-'));
      return text.replace(`"scannedAt": "${report.scannedAt}"`, '"scannedAt": ""');
    };
    assert.equal(await scan(), await scan());
  }
});

test('two scans of the same GitHub URL compare across different temporary roots', async () => {
  const dataDir = tempDir('skill-inspector-github-diff-');
  const githubApp = await boot(dataDir, { githubArchive: injectedGitHubArchive });
  const url = 'https://github.com/acme/widgets';
  try {
    const first = await request(githubApp.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: url }) });
    const second = await request(githubApp.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: `${url}/` }) });
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(first.payload.report.input.root, `github:${url}`);
    assert.equal(second.payload.report.input.root, first.payload.report.input.root, 'the temporary directory stays out of the report');
    assert.equal(first.payload.report.input.compareRoot, 'github:https://github.com/acme/widgets');
    assert.equal(second.payload.report.input.compareRoot, first.payload.report.input.compareRoot);
    const history = await request(githubApp.base, '/api/history');
    const group = history.payload.entries.filter((entry) => entry.compareRoot === first.payload.report.input.compareRoot);
    assert.equal(group.length, 2);
    assert.deepEqual(new Set(group.map((entry) => entry.root)), new Set([first.payload.report.input.root, second.payload.report.input.root]));
    const diff = await request(
      githubApp.base,
      `/api/diff?base=${encodeURIComponent(first.payload.id)}&head=${encodeURIComponent(second.payload.id)}`,
    );
    assert.equal(diff.status, 200);
    assert.equal(diff.payload.sameRoot, true);
    assert.equal(diff.payload.counts.added + diff.payload.counts.removed + diff.payload.counts.changed, 0);

    const sameRefUrl = `${url}/tree/main`;
    const refFirst = await request(githubApp.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: sameRefUrl }) });
    const refSecond = await request(githubApp.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: `${sameRefUrl}/` }) });
    assert.equal(refFirst.payload.report.input.compareRoot, 'github:https://github.com/acme/widgets/tree/main');
    assert.equal(refFirst.payload.report.input.root, `github:${sameRefUrl}`);
    assert.equal(refSecond.payload.report.input.root, refFirst.payload.report.input.root);
    const sameRefDiff = await request(
      githubApp.base,
      `/api/diff?base=${encodeURIComponent(refFirst.payload.id)}&head=${encodeURIComponent(refSecond.payload.id)}`,
    );
    assert.equal(sameRefDiff.status, 200);
    assert.equal(sameRefDiff.payload.sameRoot, true);
    assert.equal(sameRefDiff.payload.counts.added + sameRefDiff.payload.counts.removed + sameRefDiff.payload.counts.changed, 0);

    const otherRepo = await request(githubApp.base, '/api/scan', {
      method: 'POST',
      body: JSON.stringify({ path: 'https://github.com/acme/other' }),
    });
    const crossRepo = await request(
      githubApp.base,
      `/api/diff?base=${encodeURIComponent(first.payload.id)}&head=${encodeURIComponent(otherRepo.payload.id)}`,
    );
    assert.equal(crossRepo.status, 400);
    assert.equal(crossRepo.payload.error, 'different-roots');
    const crossRef = await request(
      githubApp.base,
      `/api/diff?base=${encodeURIComponent(first.payload.id)}&head=${encodeURIComponent(refFirst.payload.id)}`,
    );
    assert.equal(crossRef.status, 400);
    assert.equal(crossRef.payload.error, 'different-roots');
    assert.deepEqual(readdirSync(dataDir).filter((name) => name.startsWith('github-')), []);
  } finally {
    await githubApp.lifecycle.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('two scans of the same path compare by realpath, and moving the directory starts a new identity', async () => {
  const dir = tempDir('skill-inspector-diff-');
  mkdirSync(path.join(dir, 'miniapp', 'node'), { recursive: true });
  writeFileSync(path.join(dir, 'miniapp', 'node', 'a.mjs'), "const root = process.env.MAVIS_HOME;\n");
  const first = await request(app.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: dir }) });
  assert.equal(first.status, 200);

  writeFileSync(path.join(dir, 'miniapp', 'node', 'b.mjs'), "const key = process.env.OPENAI_API_KEY;\n");
  writeFileSync(path.join(dir, 'miniapp', 'node', 'a.mjs'), "const root = process.env.MAVIS_HOME; // changed\n");
  const second = await request(app.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: dir }) });
  assert.equal(second.status, 200);

  const diff = await request(
    app.base,
    `/api/diff?base=${encodeURIComponent(first.payload.id)}&head=${encodeURIComponent(second.payload.id)}`,
  );
  assert.equal(diff.status, 200);
  assert.equal(diff.payload.sameRoot, true);
  assert.ok(diff.payload.counts.added >= 1, 'a new file adds a finding');
  assert.ok(diff.payload.counts.changed >= 1, 'a changed line changes its finding');
  assert.ok(diff.payload.added.some((entry) => entry.file === 'miniapp/node/b.mjs'));

  rmSync(path.join(dir, 'miniapp', 'node', 'b.mjs'));
  const third = await request(app.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: dir }) });
  const gone = await request(
    app.base,
    `/api/diff?base=${encodeURIComponent(second.payload.id)}&head=${encodeURIComponent(third.payload.id)}`,
  );
  assert.ok(gone.payload.counts.removed >= 1);
  assert.ok(gone.payload.removed.some((entry) => entry.file === 'miniapp/node/b.mjs'));

  const movedParent = tempDir('skill-inspector-moved-parent-');
  const moved = path.join(movedParent, 'package');
  renameSync(dir, moved);
  const movedScan = await request(app.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: moved }) });
  assert.equal(movedScan.status, 200);
  assert.notEqual(movedScan.payload.report.input.root, third.payload.report.input.root);
  const movedDiff = await request(
    app.base,
    `/api/diff?base=${encodeURIComponent(third.payload.id)}&head=${encodeURIComponent(movedScan.payload.id)}`,
  );
  assert.equal(movedDiff.status, 400);
  assert.equal(movedDiff.payload.error, 'different-roots');
  rmSync(moved, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
});

test('history entries without compareRoot keep the legacy root-based comparison', async () => {
  const dataDir = tempDir('skill-inspector-legacy-diff-');
  const store = createStore(dataDir);
  const root = path.join(dataDir, 'legacy-package');
  mkdirSync(root);
  const scanned = await request(app.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: fixture('secrets') }) });
  const legacy = scanned.payload.report;
  legacy.input = { path: root, kind: 'directory', root };
  const id = store.saveReport(legacy, `${JSON.stringify(legacy, null, 2)}\n`);
  const entries = store.listHistory().entries;
  assert.equal(entries.length, 1);
  assert.equal(entries[0].compareRoot, undefined, 'old history records have no compareRoot field');
  const legacyApp = await boot(dataDir);
  try {
    const history = await request(legacyApp.base, '/api/history');
    assert.equal(history.payload.entries.length, 1);
    const samePath = await request(legacyApp.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: root }) });
    const diff = await request(
      legacyApp.base,
      `/api/diff?base=${encodeURIComponent(id)}&head=${encodeURIComponent(samePath.payload.id)}`,
    );
    assert.equal(diff.status, 200);
    assert.equal(diff.payload.sameRoot, true);
  } finally {
    await legacyApp.lifecycle.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('reports and history survive a stop and a restart', async () => {
  const dataDir = tempDir('skill-inspector-keep-');
  const first = await boot(dataDir);
  const scan = await request(first.base, '/api/scan', {
    method: 'POST',
    body: JSON.stringify({ path: fixture('host-data') }),
  });
  const history = await request(first.base, '/api/history');
  assert.equal(history.payload.entries.length, 1);
  await first.lifecycle.dispose();

  const second = await boot(dataDir);
  try {
    const again = await request(second.base, '/api/history');
    assert.equal(again.payload.entries.length, 1);
    assert.equal(again.payload.entries[0].id, scan.payload.id);
    const report = await request(second.base, `/api/reports/${scan.payload.id}`);
    assert.equal(report.status, 200);
    assert.equal(report.payload.summary.findings, scan.payload.report.summary.findings);
  } finally {
    await second.lifecycle.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a direct GitHub repository home URL scans offline through an injected downloader', async () => {
  const dataDir = tempDir('skill-inspector-github-home-');
  const githubApp = await boot(dataDir, { githubArchive: injectedGitHubArchive });
  const url = 'https://github.com/acme/direct-home';
  try {
    const first = await request(githubApp.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: url }) });
    assert.equal(first.status, 200);
    assert.equal(first.payload.report.input.kind, 'github');
    assert.equal(first.payload.report.input.path, url);
    assert.equal(first.payload.report.input.compareRoot, `github:${url}`);
    assert.equal(first.payload.report.summary.analyzed, 1);
    const history = await request(githubApp.base, '/api/history');
    assert.equal(history.payload.entries[0].canonicalUrl, url);
    const second = await request(githubApp.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: url }) });
    assert.equal(second.status, 200);
    const diff = await request(
      githubApp.base,
      `/api/diff?base=${first.payload.id}&head=${second.payload.id}`,
    );
    assert.equal(diff.status, 200);
    assert.equal(diff.payload.sameRoot, true);
    assert.deepEqual(readdirSync(dataDir).filter((name) => name.startsWith('github-')), []);
  } finally {
    await githubApp.lifecycle.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('history defaults to page one, filters, searches and clamps pages', async () => {
  const dataDir = tempDir('skill-inspector-history-query-');
  const githubApp = await boot(dataDir, { githubArchive: injectedGitHubArchive });
  try {
    for (let index = 0; index < 12; index += 1) {
      const kind = index % 3;
      const target = kind === 0
        ? fixture('secrets')
        : kind === 1
          ? path.join(dataDir, `archive-${index}.zip`)
          : `https://github.com/acme/repo-${index}`;
      if (kind === 1) writeFileSync(target, buildZip([{ name: 'pkg/README.md', data: Buffer.from('# zip\n') }]));
      await new Promise((resolve) => setTimeout(resolve, 2));
      const scan = await request(githubApp.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: target }) });
      assert.equal(scan.status, 200, target);
    }
    const first = await request(githubApp.base, '/api/history');
    assert.equal(first.status, 200);
    assert.equal(first.payload.entries.length, 10);
    assert.equal(first.payload.total, 12);
    assert.equal(first.payload.page, 1);
    assert.equal(first.payload.pageSize, 10);
    assert.equal(first.payload.totalPages, 2);
    assert.equal(first.payload.retention, 30);
    assert.equal(first.payload.allEntries.length, 12);
    const second = await request(githubApp.base, '/api/history?page=2');
    assert.equal(second.payload.entries.length, 2);
    assert.deepEqual(
      new Set([...first.payload.entries, ...second.payload.entries].map((entry) => entry.id)),
      new Set(first.payload.allEntries.map((entry) => entry.id)),
      'the two pages partition the stable history');
    assert.ok(second.payload.entries.every((entry) => !first.payload.entries.some((firstEntry) => firstEntry.id === entry.id)));
    const times = second.payload.entries.map((entry) => entry.scannedAt);
    assert.deepEqual(times, [...times].sort().reverse(), 'entries stay newest first');
    const overflow = await request(githubApp.base, '/api/history?page=99');
    assert.equal(overflow.payload.page, 2);
    assert.equal(overflow.payload.entries.length, 2);
    const directories = await request(githubApp.base, '/api/history?source=directory');
    assert.equal(directories.payload.total, 4);
    assert.ok(directories.payload.entries.every((entry) => entry.kind === 'directory'));
    assert.equal(directories.payload.allEntries.length, 12);
    const github = await request(githubApp.base, '/api/history?source=github&q=repo-1');
    assert.equal(github.payload.total, 1);
    assert.ok(github.payload.entries.every((entry) => entry.canonicalUrl.includes('repo-1')));
    const root = await request(githubApp.base, `/api/history?q=${encodeURIComponent(fixture('secrets'))}`);
    assert.equal(root.payload.total, 4);
    assert.ok(root.payload.entries.every((entry) => entry.inputPath.includes('secrets')));
    const missing = await request(githubApp.base, '/api/history?q=no-such-input&page=9');
    assert.equal(missing.payload.total, 0);
    assert.equal(missing.payload.page, 1);
    assert.equal(missing.payload.totalPages, 1);
    assert.deepEqual(missing.payload.entries, []);
    const fixedSize = await request(githubApp.base, '/api/history?page=1&pageSize=100');
    assert.equal(fixedSize.payload.pageSize, 10, 'the history page size stays fixed at 10');
    assert.equal(fixedSize.payload.entries.length, 10);
    assert.deepEqual(JSON.parse(readFileSync(path.join(dataDir, 'settings.json'), 'utf8')), { retention: 30 });
  } finally {
    await githubApp.lifecycle.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('single deletion removes the report and index entry and a missing id is 404', async () => {
  const dataDir = tempDir('skill-inspector-history-delete-');
  const historyApp = await boot(dataDir);
  try {
    const ids = [];
    for (let index = 0; index < 3; index += 1) {
      const scan = await request(historyApp.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: fixture('secrets') }) });
      assert.equal(scan.status, 200);
      ids.push(scan.payload.id);
    }
    const removed = await request(historyApp.base, `/api/reports/${ids[1]}`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.payload, { id: ids[1], undoMs: 60_000 });
    const history = await request(historyApp.base, '/api/history');
    assert.equal(history.payload.total, 2);
    assert.ok(!history.payload.entries.some((entry) => entry.id === ids[1]));
    assert.equal(await request(historyApp.base, `/api/reports/${ids[1]}`).then((response) => response.status), 404);
    assert.ok(!readdirSync(path.join(dataDir, 'reports')).includes(`${ids[1]}.json`));
    assert.ok(readdirSync(path.join(dataDir, 'reports')).includes(`${ids[0]}.json`));
    assert.ok(readdirSync(path.join(dataDir, 'reports')).includes(`${ids[2]}.json`));
    const missing = await request(historyApp.base, '/api/reports/does-not-exist', { method: 'DELETE' });
    assert.equal(missing.status, 404);
    assert.equal(missing.payload.error, 'report_not_found');
  } finally {
    await historyApp.lifecycle.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('clearing history removes all reports and resets the index but preserves settings', async () => {
  const dataDir = tempDir('skill-inspector-history-clear-');
  const historyApp = await boot(dataDir);
  try {
    const setting = await request(historyApp.base, '/api/history/retention', {
      method: 'POST', body: JSON.stringify({ limit: 100 }),
    });
    assert.equal(setting.status, 200);
    assert.equal(setting.payload.retention, 100);
    for (let index = 0; index < 3; index += 1) {
      const scan = await request(historyApp.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: fixture('secrets') }) });
      assert.equal(scan.status, 200);
    }
    const cleared = await request(historyApp.base, '/api/history', { method: 'DELETE' });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.payload.total, 0);
    assert.deepEqual(cleared.payload.entries, []);
    assert.deepEqual(cleared.payload.allEntries, []);
    assert.equal(cleared.payload.retention, 100);
    assert.deepEqual(readdirSync(path.join(dataDir, 'reports')), []);
    assert.deepEqual(JSON.parse(readFileSync(path.join(dataDir, 'history.json'), 'utf8')).entries, []);
    assert.deepEqual(JSON.parse(readFileSync(path.join(dataDir, 'settings.json'), 'utf8')), { retention: 100 });
    const secondClear = await request(historyApp.base, '/api/history', { method: 'DELETE' });
    assert.equal(secondClear.status, 200, 'clearing an already empty history is idempotent');
    assert.equal(secondClear.payload.total, 0);
  } finally {
    await historyApp.lifecycle.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('retention validates the setting, prunes immediately and persists across restart', async () => {
  const dataDir = tempDir('skill-inspector-retention-');
  let historyApp = await boot(dataDir);
  try {
    for (const limit of [0, 11, 31, '10', null]) {
      const invalid = await request(historyApp.base, '/api/history/retention', {
        method: 'POST', body: JSON.stringify({ limit }),
      });
      assert.equal(invalid.status, 400, String(limit));
      assert.equal(invalid.payload.error, 'invalid-retention');
    }
    const ids = [];
    for (let index = 0; index < 12; index += 1) {
      const scan = await request(historyApp.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: fixture('secrets') }) });
      assert.equal(scan.status, 200);
      ids.push(scan.payload.id);
    }
    const lowered = await request(historyApp.base, '/api/history/retention', {
      method: 'POST', body: JSON.stringify({ limit: 10 }),
    });
    assert.equal(lowered.status, 200);
    assert.equal(lowered.payload.retention, 10);
    assert.equal(lowered.payload.total, 10);
    assert.deepEqual(new Set(lowered.payload.removed), new Set(ids.slice(0, 2)));
    assert.deepEqual(new Set(readdirSync(path.join(dataDir, 'reports'))), new Set(ids.slice(2).map((id) => `${id}.json`)));
    assert.equal((await request(historyApp.base, `/api/reports/${ids[0]}`)).status, 404);
    assert.equal((await request(historyApp.base, `/api/reports/${ids.at(-1)}`)).status, 200);
    const raised = await request(historyApp.base, '/api/history/retention', {
      method: 'POST', body: JSON.stringify({ limit: 100 }),
    });
    assert.equal(raised.status, 200);
    assert.equal(raised.payload.total, 10);
    await historyApp.lifecycle.dispose();
    historyApp = await boot(dataDir);
    const restarted = await request(historyApp.base, '/api/history');
    assert.equal(restarted.payload.retention, 100);
    assert.equal(restarted.payload.total, 10);
  } finally {
    await historyApp.lifecycle.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('new scans prune the oldest reports under the persisted retention', async () => {
  const dataDir = tempDir('skill-inspector-retention-save-');
  const store = createStore(dataDir);
  store.setRetention(10);
  const ids = [];
  for (let index = 0; index < 11; index += 1) {
    ids.push(store.saveReport({
      scannedAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
      input: { path: `/pkg-${index}`, kind: 'directory', root: `/pkg-${index}` },
      summary: { levels: {}, findings: index },
    }, `{"index":${index}}\n`));
  }
  assert.equal(store.listHistory().entries.length, 10);
  assert.equal(store.readReportText(ids[0]), undefined);
  assert.ok(store.readReportText(ids.at(-1)));
  assert.equal(JSON.parse(readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).retention, 10);
});

test('retention prunes a legacy oversized history and keeps the legacy report readable', async () => {
  const dataDir = tempDir('skill-inspector-legacy-retention-');
  mkdirSync(path.join(dataDir, 'reports'));
  const ids = Array.from({ length: 12 }, (_, index) => `legacy-${index}`);
  const entries = ids.map((id, index) => ({
    id,
    root: `/pkg-${index}`,
    inputPath: `/pkg-${index}`,
    kind: 'directory',
    scannedAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
    levels: {},
    findings: index,
  }));
  for (const entry of entries) {
    writeFileSync(path.join(dataDir, 'reports', `${entry.id}.json`), JSON.stringify({
      input: { path: entry.inputPath, root: entry.root, kind: entry.kind },
      summary: { findings: entry.findings, levels: {} },
    }));
  }
  writeFileSync(path.join(dataDir, 'history.json'), JSON.stringify({ version: 1, entries: [...entries].reverse() }));
  const historyApp = await boot(dataDir);
  try {
    const legacy = await request(historyApp.base, '/api/history');
    assert.equal(legacy.payload.total, 12);
    assert.equal(legacy.payload.entries.length, 10);
    assert.equal(legacy.payload.retention, 30);
    assert.equal((await request(historyApp.base, '/api/reports/legacy-0')).status, 200);
    const trimmed = await request(historyApp.base, '/api/history/retention', {
      method: 'POST', body: JSON.stringify({ limit: 10 }),
    });
    assert.equal(trimmed.status, 200);
    assert.equal(trimmed.payload.total, 10);
    assert.deepEqual(new Set(trimmed.payload.removed), new Set(ids.slice(0, 2)));
    assert.equal((await request(historyApp.base, '/api/reports/legacy-0')).status, 404);
    assert.equal((await request(historyApp.base, '/api/reports/legacy-11')).status, 200);
  } finally {
    await historyApp.lifecycle.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('the page and history module keep the required workbench and history controls', () => {
  const page = readPackageFile(path.join(packageRoot, 'miniapp', 'client', 'index.html'), 'utf8');
  for (const id of [
    'history-toolbar', 'history-search', 'history-source', 'history-retention', 'history-count',
    'history-page', 'history-prev', 'history-next', 'history-clear', 'history-list', 'history-empty',
    'history-confirm', 'history-confirm-text', 'history-confirm-ok', 'history-confirm-cancel',
    'intro-button', 'intro-panel', 'coverage-toggle', 'coverage-detail', 'status-action',
    'history-from', 'history-to', 'history-date-clear', 'history-favorite', 'history-select-all',
    'history-actions-bar', 'history-selected-count', 'history-bulk-favorite', 'history-bulk-delete', 'history-selection-clear',
  ]) {
    assert.ok(page.includes(`id="${id}"`), `the page has ${id}`);
  }
  assert.match(page, /placeholder="本地路径、\.zip 或 GitHub 仓库地址"/u, 'the box names what it accepts');
  assert.ok(!page.includes('github.com/') && !page.includes('/tree/'), 'the page carries no address example');
  for (const phrase of ['赋能', '一站式', '智能引擎', '无缝', '极致']) assert.ok(!page.includes(phrase));
  assert.ok(!/<img\b|<link[^>]+fonts\./u.test(page), 'the page loads no remote image or font');
  const app = readPackageFile(path.join(packageRoot, 'miniapp', 'client', 'app.js'), 'utf8');
  for (const className of ['history-row', 'history-meta', 'history-open', 'history-delete', 'history-check', 'history-favorite']) {
    assert.ok(app.includes(`'${className}'`), `the page renders ${className}`);
  }
  assert.match(app, /filterHistory\(state\.allHistory/u, 'history rendering never uses the current page as all history');
  assert.match(app, /allEntries/u, 'difference candidates come from allEntries');
  assert.match(app, /historyConfirm/u, 'destructive actions use the inline confirmation');
  const plugin = JSON.parse(readPackageFile(path.join(packageRoot, '.minimax-plugin', 'plugin.json'), 'utf8'));
  assert.equal(plugin.version, '1.0.3');
});

test('the text handed to the Agent is cut at 100,000 UTF-16 code units', async () => {
  const small = await request(app.base, `/api/reports/${(await request(app.base, '/api/history')).payload.entries.at(-1).id}/handoff`);
  assert.equal(small.status, 200);
  assert.equal(small.payload.truncated, false);
  assert.ok(small.payload.text.length <= 100_000);

  const dir = tempDir('skill-inspector-big-');
  mkdirSync(path.join(dir, 'miniapp', 'node'), { recursive: true });
  const filler = 'x'.repeat(260);
  for (let index = 0; index < 220; index += 1) {
    writeFileSync(path.join(dir, 'miniapp', 'node', `f${index}.mjs`), `const root = process.env.MAVIS_HOME; // ${filler}\n`);
  }
  const scan = await request(app.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: dir }) });
  const handoff = await request(app.base, `/api/reports/${scan.payload.id}/handoff`);
  assert.equal(handoff.status, 200);
  assert.equal(handoff.payload.truncated, true);
  assert.equal(handoff.payload.units, 100_000);
  assert.equal(handoff.payload.text.length, 100_000);
  assert.ok(handoff.payload.totalUnits > 100_000);
  rmSync(dir, { recursive: true, force: true });
});

/* ---------------- 1.0.3: quick delete, undo, batch routes, dates, favourites ---------------- */

function snapshot(dir) {
  const files = {};
  const walk = (current) => {
    for (const name of readdirSync(current)) {
      const full = path.join(current, name);
      if (statSync(full).isDirectory()) walk(full);
      else files[path.relative(dir, full)] = createHash('sha256').update(readFileSync(full)).digest('hex');
    }
  };
  walk(dir);
  return files;
}

async function scanMany(base, target, count) {
  const ids = [];
  for (let index = 0; index < count; index += 1) {
    const scan = await request(base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: target }) });
    assert.equal(scan.status, 200, target);
    ids.push(scan.payload.id);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  return ids;
}

function reportFile(dataDir, id) {
  return path.join(dataDir, 'reports', `${id}.json`);
}

async function historyFixture(t, options) {
  const dir = tempDir('skill-inspector-history-');
  const { base, lifecycle } = await boot(dir, options);
  t.after(() => lifecycle.dispose());
  const store = createStore(dir);
  const save = (root, findings, flags) => {
    const report = {
      scannedAt: '2026-12-12T12:00:00.000Z',
      input: { path: root, root, kind: 'directory' },
      summary: { levels: {}, findings },
    };
    return store.saveReport(report, `${JSON.stringify(report)}\n`, flags);
  };
  const get = (route) => request(base, route);
  const remove = (id) => request(base, `/api/reports/${id}`, { method: 'DELETE' });
  const post = (action, ids) => request(base, `/api/history/${action}`, { method: 'POST', body: JSON.stringify({ ids }) });
  return { base, dir, store, save, get, remove, post };
}

test('a batch restore reads the undo clock once and never writes a partial batch', async (t) => {
  let restoring = false;
  let reads = 0;
  const undoBuffer = createUndoBuffer({ now: () => restoring ? 59_999 + reads++ : 0 });
  t.after(() => undoBuffer.dispose());
  const { save, post, store } = await historyFixture(t, { undoBuffer });
  const ids = [save('/a', 1), save('/b', 2)];
  assert.deepEqual((await post('delete', ids)).payload.deleted, ids);
  restoring = true;
  const result = await post('restore', ids);
  assert.equal(reads, 1);
  assert.equal(result.status, 200);
  assert.deepEqual(result.payload.restored, ids);
  assert.deepEqual(ids.map((id) => store.readReport(id).summary.findings), [1, 2]);
});

test('one expired report leaves the other undo entry and all files unchanged', async (t) => {
  let time = 0;
  const undoBuffer = createUndoBuffer({ now: () => time });
  t.after(() => undoBuffer.dispose());
  const { save, remove, post, dir } = await historyFixture(t, { undoBuffer });
  const first = save('/first', 0);
  const second = save('/second', 1);
  await remove(first);
  time = 1_000;
  await remove(second);
  time = 60_000;
  const before = snapshot(dir);
  const refused = await post('restore', [second, first]);
  assert.equal(refused.status, 404);
  assert.equal(refused.payload.error, 'undo_expired');
  assert.deepEqual(snapshot(dir), before);
  assert.deepEqual((await post('restore', [second])).payload, { restored: [second] });
});

test('undo preserves ids, bytes and stars for two reports saved in the same millisecond', async (t) => {
  const { save, get, remove, post, store } = await historyFixture(t);
  const a = save('/same', 1, { favorite: true, favoritedAt: '2026-12-12T12:10:00.000Z' });
  const b = save('/same', 2, { favorite: true, favoritedAt: '2026-12-12T12:20:00.000Z' });
  assert.equal(b, `${a}-2`);
  const before = store.listHistory().allEntries;
  const original = new Map([a, b].map((id) => [id, store.readReportText(id)]));
  assert.equal((await remove(a)).status, 200);
  assert.equal((await remove(b)).status, 200);
  assert.deepEqual((await post('restore', [b])).payload, { restored: [b] });
  assert.deepEqual(store.listHistory().matchedIds, [b]);
  assert.equal((await get(`/api/reports/${a}`)).status, 404);
  assert.equal((await get(`/api/reports/${b}`)).text, original.get(b));
  assert.deepEqual((await post('restore', [a])).payload, { restored: [a] });
  assert.deepEqual((await post('delete', [b, a])).payload.deleted, [b, a]);
  assert.deepEqual((await post('restore', [b, a])).payload, { restored: [b, a] });
  for (const id of [a, b]) assert.equal((await get(`/api/reports/${id}`)).text, original.get(id));
  assert.deepEqual(store.listHistory().allEntries, before);
});

test('an id collision on disk or in the index refuses the entire restore without losing undo', async (t) => {
  const { save, post, dir } = await historyFixture(t);
  const ids = [save('/a', 1), save('/b', 2)];
  await post('delete', ids);
  const file = reportFile(dir, ids[1]);
  const index = path.join(dir, 'history.json');
  const empty = readFileSync(index);
  for (const target of ['file', 'index']) {
    if (target === 'file') writeFileSync(file, 'unchanged');
    else writeFileSync(index, JSON.stringify({ version: 1, entries: [{ id: ids[1] }] }));
    const before = snapshot(dir);
    const response = await post('restore', ids);
    assert.equal(response.status, 409, target);
    assert.equal(response.payload.error, 'id_conflict');
    assert.deepEqual(snapshot(dir), before);
    if (target === 'file') rmSync(file);
    else writeFileSync(index, empty);
  }
  assert.deepEqual((await post('restore', ids)).payload, { restored: ids });
});

test('single and batch deletion leave unindexed reports untouched', async (t) => {
  const { save, remove, post, dir } = await historyFixture(t);
  const ids = [save('/a', 1), save('/b', 2), save('/c', 3)];
  const orphan = reportFile(dir, 'orphan');
  writeFileSync(orphan, '{"keep":true}\n');
  assert.equal((await remove(ids[0])).status, 200);
  assert.equal(readFileSync(orphan, 'utf8'), '{"keep":true}\n');
  assert.deepEqual((await post('delete', ids.slice(1))).payload.deleted, ids.slice(1));
  assert.deepEqual(readdirSync(path.dirname(orphan)), ['orphan.json']);
  assert.equal(readFileSync(orphan, 'utf8'), '{"keep":true}\n');
});

test('history matches form-encoded spaces and literal plus signs across pages', async (t) => {
  const { get, save, store } = await historyFixture(t);
  for (let i = 0; i < 14; i += 1) save(`/test folder/${i}`, i);
  const plus = save('/a+b', 0);
  const { allEntries } = store.listHistory();
  const matches = filterHistory(allEntries, { q: 'test folder', from: '2026-12-11', to: '2026-12-13' }).map(({ id }) => id);
  assert.equal(matches.length, 14);
  for (const query of ['q=test+folder', 'q=test%20folder', '%71=test+folder']) {
    const { payload } = await get(`/api/history?${query}&from=2026-12-11&to=2026-12-13&page=2`);
    assert.deepEqual(payload.matchedIds, matches);
    assert.deepEqual([payload.total, payload.page, payload.totalPages], [14, 2, 2]);
    assert.deepEqual(payload.entries.map(({ id }) => id), matches.slice(10));
  }
  assert.deepEqual((await get('/api/history?q=a%2Bb')).payload.matchedIds, [plus]);
  assert.deepEqual((await get('/api/history?q=a+b')).payload.matchedIds, []);
});

test('a quick delete answers with the undo window and a restore brings the report back unchanged', async () => {
  const dataDir = tempDir('skill-inspector-undo-');
  const undoApp = await boot(dataDir);
  try {
    const [first, second] = await scanMany(undoApp.base, fixture('secrets'), 2);
    assert.equal((await request(undoApp.base, '/api/history/favorite', { method: 'POST', body: JSON.stringify({ ids: [first], favorite: true }) })).status, 200);
    const stored = readFileSync(reportFile(dataDir, first), 'utf8');
    const entryBefore = (await request(undoApp.base, '/api/history')).payload.allEntries.find((entry) => entry.id === first);
    const before = snapshot(dataDir);

    const removed = await request(undoApp.base, `/api/reports/${first}`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.payload, { id: first, undoMs: 60_000 });
    assert.ok(!existsSync(reportFile(dataDir, first)), 'the report file is gone at once');
    assert.equal((await request(undoApp.base, `/api/reports/${first}`)).status, 404);
    assert.equal((await request(undoApp.base, '/api/history')).payload.total, 1);

    // Only the report file and the index changed: the undo buffer is in memory.
    const after = snapshot(dataDir);
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((file) => before[file] !== after[file]);
    assert.deepEqual(new Set(changed), new Set([path.relative(dataDir, reportFile(dataDir, first)), 'history.json']));
    assert.deepEqual(readdirSync(dataDir).filter((name) => name.includes('.tmp-')), []);

    const restored = await request(undoApp.base, '/api/history/restore', { method: 'POST', body: JSON.stringify({ ids: [first] }) });
    assert.equal(restored.status, 200);
    assert.deepEqual(restored.payload, { restored: [first] });
    assert.equal((await request(undoApp.base, `/api/reports/${first}`)).text, stored, 'the report comes back byte for byte');
    const entryAfter = (await request(undoApp.base, '/api/history')).payload.allEntries.find((entry) => entry.id === first);
    assert.equal(entryAfter.favorite, entryBefore.favorite);
    assert.equal(entryAfter.favoritedAt, entryBefore.favoritedAt);

    // The record was taken: a second restore of the same id is not possible.
    const again = await request(undoApp.base, '/api/history/restore', { method: 'POST', body: JSON.stringify({ ids: [first] }) });
    assert.equal(again.status, 404);
    assert.equal(again.payload.error, 'undo_expired');

    // There is no single-report restore route.
    const singleRoute = await request(undoApp.base, `/api/reports/${second}/restore`, { method: 'POST', body: '{}' });
    assert.ok(singleRoute.status === 404 || singleRoute.status === 405, `status ${singleRoute.status}`);
  } finally {
    await undoApp.lifecycle.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a held report stops being restorable once the undo window has passed', async () => {
  const dataDir = tempDir('skill-inspector-undo-window-');
  const shortApp = await boot(dataDir, { undoWindowMs: 50 });
  try {
    const [only] = await scanMany(shortApp.base, fixture('secrets'), 1);
    const removed = await request(shortApp.base, `/api/reports/${only}`, { method: 'DELETE' });
    assert.deepEqual(removed.payload, { id: only, undoMs: 50 });
    await new Promise((resolve) => setTimeout(resolve, 150));
    const late = await request(shortApp.base, '/api/history/restore', { method: 'POST', body: JSON.stringify({ ids: [only] }) });
    assert.equal(late.status, 404);
    assert.ok(late.payload.error === 'undo_expired' || late.payload.error === 'report_not_found');
  } finally {
    await shortApp.lifecycle.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a restore that would push past the retention limit writes nothing', async () => {
  const dataDir = tempDir('skill-inspector-undo-limit-');
  const limitApp = await boot(dataDir);
  try {
    assert.equal((await request(limitApp.base, '/api/history/retention', { method: 'POST', body: JSON.stringify({ limit: 10 }) })).status, 200);
    await scanMany(limitApp.base, fixture('secrets'), 10);
    const oldest = (await request(limitApp.base, '/api/history')).payload.allEntries.at(-1).id;
    assert.equal((await request(limitApp.base, `/api/reports/${oldest}`, { method: 'DELETE' })).status, 200);
    await scanMany(limitApp.base, fixture('secrets'), 2);
    assert.equal((await request(limitApp.base, '/api/history')).payload.total, 10);

    const before = snapshot(dataDir);
    const refused = await request(limitApp.base, '/api/history/restore', { method: 'POST', body: JSON.stringify({ ids: [oldest] }) });
    assert.equal(refused.status, 409);
    assert.equal(refused.payload.error, 'retention_limit');
    assert.deepEqual(snapshot(dataDir), before, 'nothing was written');
    assert.equal((await request(limitApp.base, `/api/reports/${oldest}`)).status, 404);

    // Once there is room the same held report is restored.
    assert.equal((await request(limitApp.base, '/api/history')).payload.total, 10);
    const newest = (await request(limitApp.base, '/api/history')).payload.allEntries[0].id;
    assert.equal((await request(limitApp.base, `/api/reports/${newest}`, { method: 'DELETE' })).status, 200);
    const allowed = await request(limitApp.base, '/api/history/restore', { method: 'POST', body: JSON.stringify({ ids: [oldest] }) });
    assert.equal(allowed.status, 200);
    assert.deepEqual(allowed.payload, { restored: [oldest] });
  } finally {
    await limitApp.lifecycle.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a restored favourite does not count against the retention limit', async () => {
  const dataDir = tempDir('skill-inspector-undo-favourite-');
  const limitApp = await boot(dataDir);
  try {
    assert.equal((await request(limitApp.base, '/api/history/retention', { method: 'POST', body: JSON.stringify({ limit: 10 }) })).status, 200);
    await scanMany(limitApp.base, fixture('secrets'), 11);
    const oldest = (await request(limitApp.base, '/api/history')).payload.allEntries.at(-1).id;
    assert.equal((await request(limitApp.base, '/api/history/favorite', { method: 'POST', body: JSON.stringify({ ids: [oldest], favorite: true }) })).status, 200);
    assert.equal((await request(limitApp.base, `/api/reports/${oldest}`, { method: 'DELETE' })).status, 200);
    await scanMany(limitApp.base, fixture('secrets'), 1);
    const restored = await request(limitApp.base, '/api/history/restore', { method: 'POST', body: JSON.stringify({ ids: [oldest] }) });
    assert.equal(restored.status, 200);
    const history = (await request(limitApp.base, '/api/history')).payload;
    assert.equal(history.total, 11, 'ten plain reports plus the favourite');
    assert.equal(history.allEntries.find((entry) => entry.id === oldest).favorite, true);
  } finally {
    await limitApp.lifecycle.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('clearing history also drops every held report', async () => {
  const dataDir = tempDir('skill-inspector-undo-clear-');
  const clearApp = await boot(dataDir);
  try {
    const [only] = await scanMany(clearApp.base, fixture('secrets'), 1);
    assert.equal((await request(clearApp.base, `/api/reports/${only}`, { method: 'DELETE' })).status, 200);
    assert.equal((await request(clearApp.base, '/api/history', { method: 'DELETE' })).status, 200);
    const late = await request(clearApp.base, '/api/history/restore', { method: 'POST', body: JSON.stringify({ ids: [only] }) });
    assert.equal(late.status, 404);
    assert.equal(late.payload.error, 'undo_expired');
  } finally {
    await clearApp.lifecycle.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('batch delete, restore and favourite take a list of ids', async () => {
  const dataDir = tempDir('skill-inspector-batch-');
  const batchApp = await boot(dataDir);
  try {
    const [first, second, third] = await scanMany(batchApp.base, fixture('secrets'), 3);
    const texts = new Map([first, second].map((id) => [id, readFileSync(reportFile(dataDir, id), 'utf8')]));

    const result = await request(batchApp.base, '/api/history/delete', {
      method: 'POST', body: JSON.stringify({ ids: [first, second, 'zz-missing'] }),
    });
    assert.equal(result.status, 200);
    assert.deepEqual(result.payload, { deleted: [first, second], missing: ['zz-missing'], undoMs: 60_000 });
    for (const id of [first, second]) assert.ok(!existsSync(reportFile(dataDir, id)));
    const gone = (await request(batchApp.base, '/api/history')).payload;
    assert.deepEqual(gone.matchedIds, [third]);

    const restored = await request(batchApp.base, '/api/history/restore', { method: 'POST', body: JSON.stringify({ ids: [first, second] }) });
    assert.deepEqual(restored.payload, { restored: [first, second] });
    for (const [id, text] of texts) assert.equal(readFileSync(reportFile(dataDir, id), 'utf8'), text);

    // A batch restore is all or nothing: one unknown id and nothing is written.
    await request(batchApp.base, '/api/history/delete', { method: 'POST', body: JSON.stringify({ ids: [first, second] }) });
    const before = snapshot(dataDir);
    const refused = await request(batchApp.base, '/api/history/restore', { method: 'POST', body: JSON.stringify({ ids: [first, 'zz-missing'] }) });
    assert.equal(refused.status, 404);
    assert.equal(refused.payload.error, 'undo_expired');
    assert.deepEqual(snapshot(dataDir), before);
    // The refused call took nothing: the same two reports are still restorable.
    const back = await request(batchApp.base, '/api/history/restore', { method: 'POST', body: JSON.stringify({ ids: [first, second] }) });
    assert.deepEqual(back.payload, { restored: [first, second] });

    // Favourites: both directions, in request order, with the unknown ids reported.
    const marked = await request(batchApp.base, '/api/history/favorite', {
      method: 'POST', body: JSON.stringify({ ids: [third, 'zz-missing', first], favorite: true }),
    });
    assert.deepEqual(marked.payload, { updated: [third, first], missing: ['zz-missing'] });
    const history = JSON.parse(readFileSync(path.join(dataDir, 'history.json'), 'utf8'));
    assert.equal(history.version, 1);
    for (const id of [third, first]) {
      const entry = history.entries.find((item) => item.id === id);
      assert.equal(entry.favorite, true);
      assert.ok(Number.isFinite(Date.parse(entry.favoritedAt)));
    }
    const unmarked = await request(batchApp.base, '/api/history/favorite', {
      method: 'POST', body: JSON.stringify({ ids: [third], favorite: false }),
    });
    assert.deepEqual(unmarked.payload, { updated: [third], missing: [] });
    const cleared = JSON.parse(readFileSync(path.join(dataDir, 'history.json'), 'utf8')).entries.find((item) => item.id === third);
    assert.equal(cleared.favorite, false);
    assert.equal(cleared.favoritedAt, null);

    const beforeInvalid = readFileSync(path.join(dataDir, 'history.json'), 'utf8');
    const invalidFlag = await request(batchApp.base, '/api/history/favorite', {
      method: 'POST', body: JSON.stringify({ ids: [third], favorite: 'yes' }),
    });
    assert.equal(invalidFlag.status, 400);
    assert.equal(invalidFlag.payload.error, 'invalid_favorite');
    assert.equal(readFileSync(path.join(dataDir, 'history.json'), 'utf8'), beforeInvalid);
  } finally {
    await batchApp.lifecycle.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a batch restore that would push past the retention limit writes nothing', async () => {
  const dataDir = tempDir('skill-inspector-batch-limit-');
  const limitApp = await boot(dataDir);
  try {
    assert.equal((await request(limitApp.base, '/api/history/retention', { method: 'POST', body: JSON.stringify({ limit: 10 }) })).status, 200);
    await scanMany(limitApp.base, fixture('secrets'), 10);
    const oldestTwo = (await request(limitApp.base, '/api/history')).payload.allEntries.slice(-2).map((entry) => entry.id);
    const result = await request(limitApp.base, '/api/history/delete', { method: 'POST', body: JSON.stringify({ ids: oldestTwo }) });
    assert.deepEqual(result.payload.deleted, oldestTwo);
    await scanMany(limitApp.base, fixture('secrets'), 4);
    assert.equal((await request(limitApp.base, '/api/history')).payload.total, 10);
    const before = snapshot(dataDir);
    const refused = await request(limitApp.base, '/api/history/restore', { method: 'POST', body: JSON.stringify({ ids: oldestTwo }) });
    assert.equal(refused.status, 409);
    assert.equal(refused.payload.error, 'retention_limit');
    assert.deepEqual(snapshot(dataDir), before);
  } finally {
    await limitApp.lifecycle.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('the batch routes validate the id list', async () => {
  const dataDir = tempDir('skill-inspector-batch-validation-');
  const batchApp = await boot(dataDir);
  try {
    const [only] = await scanMany(batchApp.base, fixture('secrets'), 1);
    const post = (route, body) => request(batchApp.base, route, { method: 'POST', body: JSON.stringify(body) });
    for (const ids of [[], Array.from({ length: 201 }, (_, index) => `id-${index}`), [1], ['not an id'], 'abc']) {
      for (const route of ['/api/history/delete', '/api/history/favorite', '/api/history/restore']) {
        const response = await post(route, { ids, favorite: true });
        assert.equal(response.status, 400, `${route} ${JSON.stringify(ids).slice(0, 30)}`);
        assert.equal(response.payload.error, 'invalid_ids');
      }
    }
    for (const body of [{}, null]) {
      const response = await post('/api/history/delete', body);
      assert.equal(response.status, 400);
    }
    // Duplicates count once.
    const duplicated = await post('/api/history/favorite', { ids: [only, only], favorite: true });
    assert.equal(duplicated.status, 200);
    assert.deepEqual(duplicated.payload, { updated: [only], missing: [] });
    const deleted = await post('/api/history/delete', { ids: [only, only] });
    assert.equal(deleted.status, 200);
    assert.deepEqual(deleted.payload.deleted, [only]);
    assert.deepEqual(deleted.payload.missing, []);
  } finally {
    await batchApp.lifecycle.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('history narrows by day in the machine time zone and by favourite', async () => {
  const previousTz = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
  let dateApp;
  try {
    const dataDir = tempDir('skill-inspector-dates-');
    const store = createStore(dataDir);
    const save = (iso, label) => store.saveReport(
      { scannedAt: iso, input: { path: `/pkg/${label}`, kind: 'directory', root: `/pkg/${label}` }, summary: { levels: {}, findings: 1 } },
      `{"label":"${label}"}\n`,
    );
    // 23:59:59 and 00:00:00 on either side of midnight in Shanghai, which is afternoon in UTC.
    const lateNight = save('2026-12-26T15:59:59.000Z', 'late-night');
    const nextMorning = save('2026-12-26T16:00:00.000Z', 'next-morning');
    const farFuture = save('2999-01-01T00:00:00.000Z', 'far-future');
    const farPast = save('2000-01-01T00:00:00.000Z', 'far-past');
    const githubUrl = 'https://github.com/acme/dated';
    store.saveReport(
      { scannedAt: '2026-12-20T02:00:00.000Z', input: { path: githubUrl, kind: 'github', root: '/tmp/dated', compareRoot: `github:${githubUrl}`, github: { canonicalUrl: githubUrl } }, summary: { levels: {}, findings: 0 } },
      '{"label":"dated-github"}\n',
    );
    store.setFavorites([nextMorning, farFuture], true);
    dateApp = await boot(dataDir);
    const list = async (query) => (await request(dateApp.base, `/api/history?${query}`)).payload;
    const ids = async (query) => (await list(query)).matchedIds;

    assert.deepEqual(await ids('from=2026-12-27&to=2026-12-27'), [nextMorning]);
    const earlier = await list('from=2026-12-26&to=2026-12-26');
    assert.deepEqual(earlier.matchedIds, [lateNight]);
    assert.equal(earlier.total, 1);
    assert.equal(earlier.totalPages, 1);
    assert.equal(earlier.page, 1);
    assert.ok((await ids('from=2026-01-01')).includes(farFuture), 'a start date alone has no upper bound');
    assert.ok((await ids('to=2026-01-01')).includes(farPast), 'an end date alone has no lower bound');

    const range = await request(dateApp.base, '/api/history?from=2026-03-02&to=2026-03-01');
    assert.equal(range.status, 400);
    assert.equal(range.payload.error, 'invalid-date-range');
    for (const bad of ['2026-13-45', '20260101', 'abc', '2026-02-30', '']) {
      for (const key of ['from', 'to']) {
        const response = await request(dateApp.base, `/api/history?${key}=${bad}`);
        assert.equal(response.status, 400, `${key}=${bad}`);
        assert.equal(response.payload.error, 'invalid-date', `${key}=${bad}`);
      }
    }

    assert.deepEqual(await ids('favorite=1'), [farFuture, nextMorning]);
    const everyone = await list('favorite=0');
    assert.equal(everyone.total, 5, 'any other favourite value means all');

    // The page filter and the server agree on the same eight filters and more.
    const combos = [
      { q: '', source: 'all' },
      { q: 'pkg', source: 'all' },
      { q: 'acme', source: 'all' },
      { source: 'github' },
      { source: 'directory', q: 'night' },
      { favorite: true },
      { from: '2026-12-27' },
      { to: '2026-12-26' },
      { from: '2026-12-26', to: '2026-12-27' },
      { from: '2000-01-01', to: '2000-01-01' },
      { from: '2999-01-01', to: '2999-12-31' },
      { favorite: true, from: '2026-01-01', to: '2026-12-31', q: 'pkg', source: 'directory' },
      { favorite: true, from: '2026-12-27', to: '2026-12-27' },
    ];
    const all = everyone.allEntries;
    assert.equal(all.length, 5);
    for (const combo of combos) {
      const query = new URLSearchParams();
      if (combo.q) query.set('q', combo.q);
      if (combo.source && combo.source !== 'all') query.set('source', combo.source);
      if (combo.favorite) query.set('favorite', '1');
      if (combo.from) query.set('from', combo.from);
      if (combo.to) query.set('to', combo.to);
      const server = await ids(query.toString());
      const page = filterHistory(all, combo).map((entry) => entry.id);
      assert.deepEqual(page, server, query.toString());
    }
    assert.deepEqual(await ids('favorite=1&from=2026-12-27&to=2026-12-27'), [nextMorning]);

    // With several pages the counts follow the filtered set.
    await dateApp.lifecycle.dispose();
    for (let index = 0; index < 14; index += 1) save(`2026-12-2${index % 8}T0${index % 9}:00:00.000Z`, `bulk-${index}`);
    dateApp = await boot(dataDir);
    const paged = await request(dateApp.base, '/api/history?from=2026-12-20&to=2026-12-31&page=99');
    assert.equal(paged.payload.page, paged.payload.totalPages);
    assert.equal(paged.payload.totalPages, Math.max(1, Math.ceil(paged.payload.total / 10)));
    assert.equal(paged.payload.entries.length, paged.payload.total - (paged.payload.totalPages - 1) * 10);
    assert.equal(paged.payload.matchedIds.length, paged.payload.total);
  } finally {
    await dateApp?.lifecycle.dispose();
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }
});

test('favourites are kept when the retention limit removes older reports', () => {
  const dataDir = tempDir('skill-inspector-favourite-retention-');
  const store = createStore(dataDir);
  const save = (minute, tag, options) => store.saveReport(
    { scannedAt: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(), input: { path: `/pkg-${tag}`, kind: 'directory', root: `/pkg-${tag}` }, summary: { levels: {}, findings: 1 } },
    `{"tag":"${tag}"}\n`,
    options,
  );
  store.setRetention(10);
  // Marked as the scan is saved, the way a report saved while restoring a favourite is.
  const favourites = Array.from({ length: 12 }, (_, index) => save(index, `fav-${index}`, { favorite: true, favoritedAt: '2026-01-02T00:00:00.000Z' }));
  assert.equal(store.listHistory().allEntries.find((entry) => entry.id === favourites[0]).favoritedAt, '2026-01-02T00:00:00.000Z');
  const plain = Array.from({ length: 3 }, (_, index) => save(100 + index, `plain-${index}`));
  save(200, 'newest');
  for (const id of [...favourites, ...plain]) assert.ok(store.readReportText(id) !== undefined, `${id} is kept`);
  const history = store.listHistory();
  assert.equal(history.allEntries.length, 16);
  assert.equal(history.allEntries.filter((entry) => entry.favorite).length, 12);

  const second = createStore(tempDir('skill-inspector-favourite-lower-'));
  const stars = Array.from({ length: 5 }, (_, index) => second.saveReport(
    { scannedAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(), input: { path: `/star-${index}`, kind: 'directory', root: `/star-${index}` }, summary: { levels: {}, findings: 1 } },
    `{"index":${index}}\n`,
  ));
  second.setFavorites(stars, true);
  const plainIds = Array.from({ length: 20 }, (_, index) => second.saveReport(
    { scannedAt: new Date(Date.UTC(2026, 0, 1, 1, index)).toISOString(), input: { path: `/plain-${index}`, kind: 'directory', root: `/plain-${index}` }, summary: { levels: {}, findings: 1 } },
    `{"index":${index}}\n`,
  ));
  const lowered = second.setRetention(10);
  assert.deepEqual(new Set(lowered.removed), new Set(plainIds.slice(0, 10)));
  for (const id of [...stars, ...plainIds.slice(10)]) assert.ok(second.readReportText(id) !== undefined);
  for (const id of plainIds.slice(0, 10)) assert.equal(second.readReportText(id), undefined);
  assert.equal(second.listHistory().allEntries.length, 15);
});

test('index entries carry the favourite fields and a legacy entry counts as plain', () => {
  const dataDir = tempDir('skill-inspector-favourite-index-');
  const store = createStore(dataDir);
  store.saveReport(
    { scannedAt: '2026-01-01T00:00:00.000Z', input: { path: '/pkg', kind: 'directory', root: '/pkg' }, summary: { levels: {}, findings: 0 } },
    '{"ok":true}\n',
  );
  const written = JSON.parse(readFileSync(path.join(dataDir, 'history.json'), 'utf8'));
  assert.equal(written.version, 1);
  assert.deepEqual(
    { favorite: written.entries[0].favorite, favoritedAt: written.entries[0].favoritedAt },
    { favorite: false, favoritedAt: null },
  );

  const legacyDir = tempDir('skill-inspector-favourite-legacy-');
  mkdirSync(path.join(legacyDir, 'reports'));
  writeFileSync(
    path.join(legacyDir, 'reports', 'legacy-0.json'),
    '{"input":{"path":"/old","root":"/old","kind":"directory"},"summary":{"findings":0,"levels":{}}}\n',
  );
  writeFileSync(path.join(legacyDir, 'history.json'), JSON.stringify({
    version: 1,
    entries: [{ id: 'legacy-0', root: '/old', inputPath: '/old', kind: 'directory', scannedAt: '2026-01-02T00:00:00.000Z', levels: {}, findings: 0 }],
  }));
  const legacy = createStore(legacyDir);
  assert.deepEqual(legacy.listHistory({ favorite: true }).matchedIds, [], 'an entry written before favourites existed is not one');
  const entry = legacy.listHistory().allEntries[0];
  assert.equal(entry.favorite, false);
  assert.equal(entry.favoritedAt, null);
});

test('deleting or clearing history removes favourite reports as well', async () => {
  const dataDir = tempDir('skill-inspector-favourite-delete-');
  const favouriteApp = await boot(dataDir);
  try {
    const [first, second, third] = await scanMany(favouriteApp.base, fixture('secrets'), 3);
    const marked = await request(favouriteApp.base, '/api/history/favorite', {
      method: 'POST', body: JSON.stringify({ ids: [first, second], favorite: true }),
    });
    assert.deepEqual(marked.payload.updated, [first, second]);
    assert.equal((await request(favouriteApp.base, `/api/reports/${first}`, { method: 'DELETE' })).status, 200);
    assert.ok(!existsSync(reportFile(dataDir, first)), 'a single delete removes a favourite');
    const batch = await request(favouriteApp.base, '/api/history/delete', { method: 'POST', body: JSON.stringify({ ids: [second] }) });
    assert.deepEqual(batch.payload.deleted, [second]);
    assert.ok(!existsSync(reportFile(dataDir, second)), 'a batch delete removes a favourite');
    let history = (await request(favouriteApp.base, '/api/history')).payload;
    assert.deepEqual(history.allEntries.map((entry) => entry.id), [third]);
    assert.equal((await request(favouriteApp.base, '/api/history/favorite', { method: 'POST', body: JSON.stringify({ ids: [third], favorite: true }) })).status, 200);
    assert.equal((await request(favouriteApp.base, '/api/history', { method: 'DELETE' })).status, 200);
    assert.ok(!existsSync(reportFile(dataDir, third)), 'clearing removes a favourite');
    history = (await request(favouriteApp.base, '/api/history')).payload;
    assert.deepEqual(history.allEntries, []);
  } finally {
    await favouriteApp.lifecycle.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('the stored report carries no key about duration, cost, token or model', async () => {
  const scan = await request(app.base, '/api/scan', { method: 'POST', body: JSON.stringify({ path: fixture('secrets') }) });
  assert.equal(scan.status, 200);
  const keys = [];
  const visit = (value) => {
    if (value === null || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      keys.push(key);
      visit(child);
    }
  };
  visit(scan.payload.report);
  assert.deepEqual(keys.filter((key) => /duration|elapsed|took|cost|token|model/iu.test(key)), []);
});
