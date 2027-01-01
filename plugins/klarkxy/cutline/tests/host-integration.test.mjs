import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { startApp, fixtureDir, PACKAGE_ROOT } from './helpers.mjs';
import captions from '../miniapp/client/captions.js';
import { createRequire } from 'node:module';
import merge from '../miniapp/client/doc-merge.js';
import { timedWords } from '../miniapp/node/adapters/host-files.mjs';

import transcript from '../miniapp/client/transcribe.js';
const require = createRequire(import.meta.url);

test('phrase deletion and manual selection preserve unrelated footage between utterances', () => {
  const words = transcript.layout([1, 60].map((start, i) => ({
    clip: { id: `clip${i}`, start, duration: 2 }, words: [[i ? 'world' : 'hello', 0, 1]],
  })));
  for (const list of [words, transcript.clipWords({ id: 'long', start: 0, duration: 65 }, [['hello',1,2],['world',60,61]])]) {
    assert.deepEqual(transcript.find(list, 'hello world'), []);
    const spans = transcript.cutSpans(list, [{ i: 0, j: 1 }]);
    assert.equal(spans.length, 2);
    assert.ok(spans[0].to < 3 && spans[1].from > 59);
  }
  const speech = transcript.clipWords({ id: 'continuous', start: 0, duration: 2 }, [['hello',0,.5], ['world',.6,1]]);
  assert.deepEqual(transcript.find(speech, 'hello world'), [{ i: 0, j: 1 }]);
});
const sample = 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n你好，世界！\n\n00:00:02.000 --> 00:00:04.000\nA &amp; B &lt; C\n';

test('timed captions preserve Chinese text, word timing and escaped WebVTT', async () => {
  const cues = captions.parse(sample);
  assert.equal(cues[1].text, 'A & B < C');
  assert.deepEqual(captions.parse(captions.toVTT(cues)), cues);
  assert.equal(captions.fit(cues, 6, 2)[0].text, '你好，\n世界！');
  const text = '字幕测试'.repeat(9), metrics = captions.metrics('subtitle', 1080, 1920);
  for (const cue of [captions.fit([{ text }], metrics.chars, 2)[0], captions.cues([[text, 0, 3]], metrics)[0]]) {
    assert.equal(cue.text.replaceAll('\n', ''), text);
    assert.deepEqual(cue.text.split('\n').map(s => s.length), [18, 18]);
  }
  const words = timedWords({ transcription: [
    { text: '你好', offsets: { from: 0, to: 400 } }, { text: '世界', offsets: { from: 500, to: 1200 } },
  ] });
  assert.equal(captions.cues([{ w: 'end', s: 4.8, e: 5, r: [0, 5] }], { fps: 24 })[0].end, 5);
  const [cue] = captions.cues(words);
  assert.equal(cue.text, '你好世界');
  assert.deepEqual(captions.wordTimes(cue), [[0,.2],[.2,.4],[.5,.85],[.85,1.2]]);
});

test('the editor and Node use identical shared algorithms', async () => {
  const client = await readdir(path.join(PACKAGE_ROOT, 'miniapp/client'));
  const vendor = await readdir(path.join(PACKAGE_ROOT, 'miniapp/node/vendor/fablecut'));
  const shared = client.filter(file => file.endsWith('.js') && vendor.includes(file));
  assert.ok(shared.includes('clips.js') && shared.includes('captions.js'));
  for (const file of shared) {
    assert.deepEqual(await readFile(path.join(PACKAGE_ROOT, 'miniapp/client', file)), await readFile(path.join(PACKAGE_ROOT, 'miniapp/node/vendor/fablecut', file)));
  }
});

test('an unsaved local title and a remote adjustment merge, with local precedence on conflicts', () => {
  const doc = (text, opacity) => ({ clips: [{ id: 't', props: { text, opacity } }] });
  const { doc: result, clashes } = merge.merge(doc('old', 1), doc('mine', 1), doc('theirs', .5));
  assert.equal(clashes, 1);
  assert.deepEqual(result.clips[0].props, { text: 'mine', opacity: .5 });
});

test('host file routing limits extension, body, and origin and imports subtitles through the editor', async t => {
  const app = await startApp();
  t.after(() => app.dispose());
  const file = path.join(fixtureDir('host-open'), 'sample.vtt');
  await writeFile(file, sample);
  const open = (p, site = 'same-origin') => fetch(app.base + '/api/cutline/open', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'sec-fetch-site': site }, body: JSON.stringify({ path: p }),
  });
  assert.equal((await open(file, 'cross-site')).status, 403);
  assert.equal((await open(path.join(PACKAGE_ROOT, 'package.json'))).status, 400);
  assert.equal((await open('x'.repeat(70000))).status, 413);
  assert.deepEqual(await (await open(file)).json(), { text: sample });
  for (const type of ['Application/JSON', 'application/json; charset=utf-8', 'text/plain; charset=utf-8']) {
    const response = await fetch(app.base + '/api/cutline/open', { method: 'POST',
      headers: { 'Content-Type': type, 'sec-fetch-site': 'same-origin' }, body: JSON.stringify({ path: file }) });
    assert.equal(response.status, type.startsWith('text/') ? 403 : 200);
  }
  await t.test('replayed file and host preferences reach the real page', async t => {
    const executablePath = require('../miniapp/node/vendor/fablecut/export-jobs.js').findBrowser();
    if (!executablePath) return t.skip('Chromium unavailable');
    const puppeteer = require('../miniapp/node/vendor/puppeteer/puppeteer-core.cjs');
    const browser = await puppeteer.launch({ executablePath, headless: true, pipe: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.setViewport({ width: 1280, height: 820 });
    await page.evaluateOnNewDocument(file => {
      window.miniapp = {
        host: { ui: { subscribe(cb) { cb({ theme: 'dark', language: 'zh-Hans' }); } } },
        files: { subscribe(cb) { cb({ handlerId: 'cutline-subtitles', files: [{ path: file, name: 'sample.vtt' }] }); } },
      };
    }, file);
    await page.goto(app.base + '/editor');
    await page.waitForFunction(() => typeof project !== 'undefined' && project.clips.some(c => c.props?.text === '你好，世界！'), { timeout: 15000 });
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'zh-CN');
    assert.equal(await page.evaluate(() => flushSave()), true);
    const saved = await (await fetch(app.base + '/api/project')).json();
    assert.ok(saved.clips.some(c => c.props?.text === 'A & B < C'));
    // Resolve the real file-input callback after a different timeline has become active.
    const beforeAndAfter = await page.evaluate(async () => {
      setSideTab('transcript');
      const input = document.querySelector('[data-tr-cap-input]');
      let finish;
      const deferred = new Promise(resolve => { finish = resolve; });
      Object.defineProperty(input, 'files', { value: [{ name: 'late.srt', text: () => deferred }] });
      input.dispatchEvent(new Event('change'));
      const before = JSON.stringify(project.clips);
      runtime.projectId = 'p_other';
      finish('1\n00:00:00,000 --> 00:00:02,000\nlate import\n');
      await new Promise(resolve => setTimeout(resolve, 50));
      return [before, JSON.stringify(project.clips)];
    });
    assert.equal(beforeAndAfter[1], beforeAndAfter[0]);
    assert.deepEqual(errors, []);
  });
});
