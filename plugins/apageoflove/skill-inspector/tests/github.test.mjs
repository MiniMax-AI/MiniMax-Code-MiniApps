import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import {
  GITHUB_MAX_BYTES,
  GITHUB_TIMEOUT_MS,
  assertAllowedDownloadUrl,
  downloadGitHubArchive,
  isGitHubInput,
  isGitHubUrl,
  parseGitHubUrl,
  withGitHubArchive,
} from '../miniapp/node/github.mjs';
import { scanTarget } from '../miniapp/node/scan/scan.mjs';
import { buildZip } from './helpers.mjs';

const dirs = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function dataDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'skill-inspector-github-'));
  dirs.push(dir);
  return dir;
}

function fakeRequest(handler) {
  return (url, options, callback) => {
    const request = new PassThrough();
    request.destroy = (error) => {
      if (error) request.emit('error', error);
      else request.emit('close');
    };
    request.end = () => {
      request.ended = true;
      queueMicrotask(() => handler(url, options, callback, request));
    };
    return request;
  };
}

function respond(callback, statusCode, headers = {}, body = Buffer.from('zip')) {
  const response = PassThrough.from([body]);
  response.statusCode = statusCode;
  response.headers = headers;
  callback(response);
  return response;
}

test('repository and tree URLs are canonicalised, including www and trailing slash', () => {
  const cases = [
    ['https://github.com/anthropics/skills', 'anthropics', 'skills', null, 'HEAD'],
    ['https://github.com/anthropics/skills/', 'anthropics', 'skills', null, 'HEAD'],
    ['https://www.github.com/anthropics/skills/', 'anthropics', 'skills', null, 'HEAD'],
    ['https://github.com/anthropics/skills/tree/feature/a/b', 'anthropics', 'skills', 'feature/a/b', 'feature/a/b'],
    ['https://www.github.com/anthropics/skills/tree/release/v1/', 'anthropics', 'skills', 'release/v1', 'release/v1'],
    ['https://github.com/org/pulls/tree/main', 'org', 'pulls', 'main', 'main'],
  ];
  for (const [raw, owner, repo, ref, encodedRef] of cases) {
    const parsed = parseGitHubUrl(raw);
    assert.equal(parsed.owner, owner);
    assert.equal(parsed.repo, repo);
    assert.equal(parsed.ref, ref);
    assert.equal(parsed.url, `https://github.com/${owner}/${repo}${ref === null ? '' : `/tree/${ref}`}`);
    assert.equal(parsed.downloadUrl, `https://codeload.github.com/${owner}/${repo}/legacy.zip/${encodedRef}`);
  }
  assert.equal(GITHUB_MAX_BYTES, 32 * 1024 * 1024);
  assert.equal(GITHUB_TIMEOUT_MS, 60_000);
});

test('HTTP, other hosts, account pages, incomplete paths, query, fragment, NUL and long URLs are refused', () => {
  const invalid = [
    '', ' ', 'http://github.com/a/b', 'https://gitlab.com/a/b', 'https://github.com',
    'https://github.com/', 'https://github.com/anthropics', 'https://github.com/anthropics/',
    'https://github.com/anthropics/skills?tab=readme', 'https://github.com/anthropics/skills#readme',
    'https://github.com/anthropics/skills/tree', 'https://github.com/anthropics/skills/blob/main/README.md',
    'https://github.com/anthropics/skills/issues', 'https://github.com/anthropics/skills/tree/a/../b',
    'https://github.com/anthropics/skills\0', 'https://github.com/an thropics/skills',
    `https://github.com/a/${'b'.repeat(4100)}`, 'https://user@github.com/a/b',
    'https://github.com:443/a/b', 'https://codeload.github.com/a/b/legacy.zip/HEAD',
  ];
  for (const raw of invalid) {
    assert.equal(isGitHubUrl(raw), false, raw);
    assert.throws(() => parseGitHubUrl(raw), (error) => error.code === 'invalid-github-url', raw);
  }
  assert.equal(isGitHubUrl('https://github.com/a/b'), true);
  assert.equal(isGitHubUrl('https://github.com/a/b?x=1'), false, 'query strings are not supported inputs');
  assert.equal(isGitHubInput('https://github.com/a/b?x=1'), true, 'routing still gives the precise refusal');
  assert.equal(isGitHubInput('http://github.com/a/b'), true, 'HTTP is routed for a precise refusal');
  assert.equal(isGitHubInput('https://gitlab.com/a/b'), true, 'other URL hosts are routed for a precise refusal');
  assert.equal(isGitHubInput('/local/path'), false);
});

test('a fake downloader streams to a unique dataDir directory and is cleaned after a scan', async () => {
  const dir = dataDir();
  const archive = buildZip([{ name: 'pkg/README.md', data: Buffer.from('# public archive\n') }]);
  const calls = [];
  const request = fakeRequest((url, options, callback) => {
    calls.push({ url, options });
    respond(callback, 200, { 'content-length': String(archive.length) }, archive);
  });
  const result = await withGitHubArchive({
    dataDir: dir,
    url: 'https://github.com/anthropics/skills',
    request,
    scan: (file, metadata) => {
      assert.ok(file.startsWith(`${dir}${path.sep}github-`));
      assert.equal(metadata.canonicalUrl, 'https://github.com/anthropics/skills');
      const scanned = scanTarget({ input: file, github: metadata, scanRoot: path.dirname(file) }).report;
      assert.equal(scanned.input.kind, 'github');
      assert.equal(scanned.input.path, 'https://github.com/anthropics/skills');
      assert.equal(scanned.input.root, `github:${metadata.canonicalUrl}`);
      assert.equal(scanned.input.root, scanned.input.compareRoot);
      assert.ok(!JSON.stringify(scanned).includes(path.dirname(file)), 'the report contains no download path');
      assert.equal(scanned.summary.analyzed, 1);
      return { bytes: readFileSync(file).length };
    },
  });
  assert.equal(result.bytes, archive.length);
  assert.deepEqual(readdirSync(dir), [], 'the temporary directory is removed');
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0].url).hostname, 'codeload.github.com');
  const headers = Object.fromEntries(Object.entries(calls[0].options.headers).map(([key, value]) => [key.toLowerCase(), value]));
  assert.deepEqual(headers, { 'user-agent': 'skill-inspector' }, 'no cookies, tokens or Authorization');
});

test('redirects are followed only to allowed HTTPS hosts and the limit is finite', async () => {
  const allowed = ['https://github.com/', 'https://www.github.com/', 'https://codeload.github.com/'];
  for (const url of allowed) assert.equal(new URL(assertAllowedDownloadUrl(url)).protocol, 'https:');
  for (const url of [
    'http://github.com/',
    'https://github.com:8443/',
    'https://codeload.github.com:444/x',
    'https://evil.example/x',
    'https://github.com.evil.example/x',
    'https://user@github.com/x',
  ]) {
    assert.throws(() => assertAllowedDownloadUrl(url), (error) => error.code === 'github-redirect-host');
  }

  const redirectDir = dataDir();
  let redirectCalls = 0;
  const redirecting = fakeRequest((_url, _options, callback) => {
    redirectCalls += 1;
    if (redirectCalls === 1) respond(callback, 302, { location: 'https://evil.example/archive.zip' });
    else respond(callback, 302, { location: 'https://codeload.github.com/a/b/legacy.zip/HEAD' });
  });
  await assert.rejects(
    downloadGitHubArchive({ dataDir: redirectDir, url: 'https://github.com/a/b', request: redirecting }),
    (error) => error.code === 'github-redirect-host',
  );
  assert.equal(redirectCalls, 1, 'the non-allowlisted redirect is never requested');
  assert.deepEqual(readdirSync(redirectDir), []);

  const loopDir = dataDir();
  let loopCalls = 0;
  const looping = fakeRequest((_url, _options, callback) => {
    loopCalls += 1;
    respond(callback, 302, { location: 'https://codeload.github.com/loop' });
  });
  await assert.rejects(
    downloadGitHubArchive({ dataDir: loopDir, url: 'https://github.com/a/b', request: looping }),
    (error) => error.code === 'github-redirect-limit',
  );
  assert.equal(loopCalls, 6);
  assert.deepEqual(readdirSync(loopDir), []);
});

test('Content-Length and streamed bytes over the cap are refused before buffering the archive', async () => {
  const dir = dataDir();
  const tooLong = fakeRequest((_url, _options, callback) => {
    respond(callback, 200, { 'content-length': '33' }, Buffer.alloc(33));
  });
  await assert.rejects(
    downloadGitHubArchive({ dataDir: dir, url: 'https://github.com/a/b', maxBytes: 32, request: tooLong }),
    (error) => error.code === 'github-too-large',
  );
  assert.deepEqual(readdirSync(dir), []);

  const streamedDir = dataDir();
  const noLength = fakeRequest((_url, _options, callback) => {
    respond(callback, 200, {}, Buffer.alloc(33));
  });
  await assert.rejects(
    downloadGitHubArchive({ dataDir: streamedDir, url: 'https://github.com/a/b', maxBytes: 32, request: noLength }),
    (error) => error.code === 'github-too-large',
  );
  assert.deepEqual(readdirSync(streamedDir), []);
});

test('one total timeout aborts a stalled request and removes its temporary directory', async () => {
  const dir = dataDir();
  const stalled = fakeRequest(() => {});
  await assert.rejects(
    downloadGitHubArchive({ dataDir: dir, url: 'https://github.com/a/b', timeoutMs: 20, request: stalled }),
    (error) => error.code === 'github-timeout',
  );
  assert.deepEqual(readdirSync(dir), []);
});

test('a scan failure and an HTTP failure both leave no archive behind', async () => {
  const dir = dataDir();
  const request = fakeRequest((_url, _options, callback) => respond(callback, 200, {}, Buffer.from('zip')));
  await assert.rejects(
    withGitHubArchive({ dataDir: dir, url: 'https://github.com/a/b', request, scan: () => { throw new Error('scan failed'); } }),
    /scan failed/u,
  );
  assert.deepEqual(readdirSync(dir), []);

  const httpDir = dataDir();
  const missing = fakeRequest((_url, _options, callback) => respond(callback, 404));
  await assert.rejects(
    downloadGitHubArchive({ dataDir: httpDir, url: 'https://github.com/a/nope', request: missing }),
    (error) => error.code === 'github-download-failed' && /404/u.test(error.message),
  );
  assert.deepEqual(readdirSync(httpDir), []);
});

test('a non-zip archive is refused by the scanner with a 4xx-style error code', async () => {
  const dir = dataDir();
  const request = fakeRequest((_url, _options, callback) => respond(callback, 200, {}, Buffer.from('not a zip')));
  const downloaded = await downloadGitHubArchive({ dataDir: dir, url: 'https://github.com/a/b', request });
  assert.throws(
    () => scanTarget({ input: downloaded.path, github: downloaded.metadata, scanRoot: downloaded.directory }),
    (error) => error.code === 'zip-invalid',
  );
  rmSync(downloaded.directory, { recursive: true, force: true });
  assert.deepEqual(readdirSync(dir), []);
});
