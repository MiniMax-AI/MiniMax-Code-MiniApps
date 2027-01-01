import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { startApp, mcpSession, mcpTool } from './helpers.mjs';

const require = createRequire(import.meta.url);
const executablePath = require('../miniapp/node/vendor/fablecut/export-jobs.js').findBrowser();

test('SoundCraft runs in the live graph and in the exported PCM, including bypass and automation',
  { skip: !executablePath, timeout: 45000 }, async t => {
    const app = await startApp();
    t.after(() => app.dispose());
    const puppeteer = require('../miniapp/node/vendor/puppeteer/puppeteer-core.cjs');
    const browser = await puppeteer.launch({ executablePath, headless: true, pipe: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.goto(app.base + app.surfacePath, { waitUntil: 'networkidle2' });
    await page.evaluate(() => {
      document.addEventListener('soundcraft-meter', ({ detail }) => { window.lastReading = detail; });
      document.addEventListener('soundcraft-status', ({ detail }) => { window.scStatus = detail; });
    });
    await page.click('[data-ws="audio"]');
    await page.waitForFunction(() => window.scStatus?.state === 'ready' || window.scStatus?.state === 'error');
    assert.equal(await page.evaluate(() => window.scStatus.state), 'ready');
    const { sessionId } = await mcpSession(app.base);
    const call = async (tool, args) => {
      const { reply, text } = await mcpTool(app.base, sessionId, tool, args);
      assert.ok(!reply.json.result.isError, text);
      return reply.json.result.structuredContent;
    };
    await page.click('.audio-rack [data-sc-add="scLimiter"]');
    let saved;
    for (let i = 0; i < 40; i++) {
      saved = await call('cutline_inspect', { mode: 'mix' });
      if (saved.items.some(item => item.target === 'master' && item.fx?.[0]?.type === 'scLimiter')) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(saved.items.find(item => item.target === 'master')?.fx?.[0]?.type, 'scLimiter');
    const { revision } = saved;
    await call('fablecut_patch_project', { baseRevision: revision,
      ops: [{ op: 'setFx', target: 'master', index: 0, type: 'scLimiter', set: { ceiling: -9 } }] });
    await page.waitForFunction(() => document.querySelector('.audio-rack [data-fx-p="ceiling"]')?.value === '-9', { timeout: 8000 });
    await page.evaluate(async () => {
      const audio = ensureAudio();
      await audio.ctx.resume();
      const tone = audio.ctx.createOscillator();
      tone.connect(audio.master);
      tone.start();
      tone.stop(audio.ctx.currentTime + 2);
    });
    await page.waitForFunction(() => Number.isFinite(window.lastReading?.integrated), { timeout: 5000 });
    const reading = await page.evaluate(() => window.lastReading);
    assert.ok(reading.truePeak < -6 && reading.truePeak > -14, JSON.stringify(reading));
    const levels = await page.evaluate(async () => {
      const buffer = new AudioBuffer({ length: 48000, numberOfChannels: 1, sampleRate: 48000 });
      const samples = buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = 0.95 * Math.sin(i * Math.PI / 24);
      const src = 'test:calibration';
      runtime.audioBufs.set(src, Promise.resolve(buffer));
      project.media = [{ id: 'cal', kind: 'audio', src, duration: 1 }];
      project.clips = [{ id: 'tone', kind: 'audio', track: 'A1', mediaId: 'cal', start: 0, in: 0, duration: 1, props: { ...DEFAULT_PROPS, volume: 1 } }];
      const render = async fx => {
        project.master = { fx: normFx(fx) };
        const wav = await renderAudioMix(0, 1);
        const pcm = new Int16Array(await wav.arrayBuffer(), 44);
        const peak = (start, end) => {
          let value = 0;
          for (const sample of pcm.subarray(start * 96000, end * 96000)) value = Math.max(value, Math.abs(sample));
          return value / 32768;
        };
        return [peak(0.2, 0.3), peak(0.8, 0.9)];
      };
      return {
        dry: await render([]), bypass: await render([{ type: 'scLimiter', on: false }]),
        automated: await render([{ type: 'scLimiter', keys: { ceiling: [{ t: 0, v: -1 }, { t: 0.35, v: -1 }, { t: 0.6, v: -12 }] } }]),
        compressed: await render([{ type: 'scCompressor', threshold: -30, ratio: 8 }]),
        wet: await render([{ type: 'scReverb', mix: 1 }]),
      };
    });
    assert.deepEqual(levels.dry, levels.bypass);
    assert.ok(levels.dry[0] > 0.6 && levels.automated[0] > 0.55 && levels.automated[1] < 0.27 && levels.automated[1] > 0.2, JSON.stringify(levels));
    assert.ok(levels.compressed[1] > 0 && levels.compressed[1] < levels.dry[1] / 2);
    assert.ok(levels.wet[1] > 0 && levels.wet[1] !== levels.dry[1]);
    // A missing processor must not create an apparently successful dry or silent export.
    await page.evaluate(() => {
      const base = document.createElement('base');
      base.href = '/missing-processor/';
      document.head.prepend(base);
    });
    await assert.rejects(page.evaluate(() => renderAudioMix(0, 1)), /SoundCraft/);
    assert.equal(await page.evaluate(() => window.scStatus.state), 'ready', 'offline failure must not change live status');
    const bypassed = await page.evaluate(async () => {
      project.master.fx[0].on = false;
      return (await renderAudioMix(0, 1)).size;
    });
    assert.ok(bypassed >= 48000 * 4);
    const recovered = await page.evaluate(async () => {
      const ctx = new AudioContext();
      try {
        const slot = makeFxSlot(ctx, ctx.createGain(), ctx.createGain());
        syncFxSlot(slot, normFx([{ type: 'scLimiter', ceiling: -6 }]));
        const failed = await CutlineSoundCraft.load(ctx).then(() => false, () => true);
        document.querySelector('base').remove();
        await CutlineSoundCraft.load(ctx);
        return failed && slot.chain.units[0].input.parameters.get('ceiling').value === -6;
      } finally { await ctx.close(); }
    });
    assert.ok(recovered);
    assert.deepEqual(errors, []);
  });
