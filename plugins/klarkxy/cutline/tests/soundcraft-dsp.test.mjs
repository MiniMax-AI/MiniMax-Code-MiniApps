import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const module = new WebAssembly.Module(readFileSync(new URL('../miniapp/client/soundcraft/dsp.wasm', import.meta.url)));

function processor(t, kind, rate = 48000) {
  const api = new WebAssembly.Instance(module).exports;
  const h = api.create(rate, kind);
  assert.ok(h);
  const l = new Float32Array(api.memory.buffer, api.left(h), 128);
  const r = new Float32Array(api.memory.buffer, api.right(h), 128);
  assert.notEqual(l.byteOffset, r.byteOffset);
  t.after(() => {
    assert.equal(l.buffer, api.memory.buffer, 'processing must preserve sample views');
    api.destroy(h);
    assert.equal(api.left(h), 0);
  });
  return { api, h, l, r, run: (n, ...p) => api.process(h, n, ...p) };
}

function near(actual, expected, tolerance) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} expected within ${tolerance} of ${expected}`);
}

test('standalone SoundCraft ABI handles partial blocks and independent instances', (t) => {
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  const { api, h, l, r, run } = processor(t, 0);
  assert.equal(api.create(48000, 99), 0);
  const other = api.create(48000, 0);
  assert.notEqual(other, h);
  assert.notEqual(api.left(other), api.left(h));
  l.fill(1);
  r.fill(-0.5);
  run(63, -24, 4, 1, 100);
  assert.ok(l[62] < 1);
  assert.equal(l[63], 1);
  assert.equal(r[63], -0.5);
  api.destroy(other);
  assert.equal(api.right(other), 0);
});

test('compressor applies the expected steady-state linked stereo gain', (t) => {
  const { l, r, run } = processor(t, 0);
  for (let i = 0; i < 40; i++) {
    l.fill(1);
    r.fill(-0.25);
    run(128, -24, 4, 1, 100);
  }
  near(l[127], 10 ** (-18 / 20), 0.0001);
  near(r[127], -0.25 * l[127], 0.00001);
});

test('room mix starts dry at zero and produces a delayed stereo impulse response at one', (t) => {
  const dry = processor(t, 1);
  dry.l[0] = 1;
  dry.run(128, 0, 0.5, 0.5, 0);
  assert.equal(dry.l[0], 1);
  const { l, r, run } = processor(t, 1);
  let energy = 0;
  let spread = 0;
  for (let i = 0; i < 100; i++) {
    l.fill(0);
    r.fill(0);
    if (!i) l[0] = 1;
    run(128, 1, 0.5, 0.5, 0);
    if (!i) assert.ok(l.every(x => x === 0));
    for (let j = 0; j < 128; j++) {
      energy += r[j] ** 2;
      spread += (l[j] - r[j]) ** 2;
    }
  }
  assert.ok(energy > 0.0001 && spread > 0.0001);
});

test('Maximizer limits stereo peaks with the native lookahead', (t) => {
  for (const rate of [44100, 48000, 96000]) {
    const { l, r, run } = processor(t, 2, rate);
    l[0] = 2;
    r[0] = -1;
    const samples = [];
    for (let i = 0; i < 2; i++) {
      run(128, -6, 50, 0, 0);
      samples.push(...l);
      l.fill(0);
      r.fill(0);
    }
    const delay = Math.round(rate * 0.0015) - 1;
    assert.equal(samples.findIndex(x => x !== 0), delay);
    near(samples[delay], 10 ** (-6 / 20), 0.00001);
  }
});

test('stereo meter preserves samples, reports LUFS and dBTP, tracks windows and resets', (t) => {
  const { api, h, l, r, run } = processor(t, 3);
  const readings = () => [api.integrated(h), api.momentary(h), api.short_term(h), api.true_peak(h)];
  for (let i = 0; i < 1125; i++) {
    for (let j = 0; j < 128; j++) {
      l[j] = 0.1 * Math.sin((i * 128 + j) * 2 * Math.PI / 48);
      r[j] = -l[j];
    }
    const before = i === 0 && [l.slice(), r.slice()];
    run(128, 0, 0, 0, 0);
    if (!i) assert.deepEqual([l, r], before);
    if (i === 148) assert.equal(api.integrated(h), -144);
  }
  for (const reading of readings()) near(reading, -20, 0.1);
  l.fill(0);
  r.fill(0);
  for (let i = 0; i < 200; i++) run(128, 0, 0, 0, 0);
  assert.ok(api.momentary(h) < -80);
  assert.ok(api.short_term(h) < api.integrated(h));
  near(api.true_peak(h), -20, 0.1);
  api.reset_meter(h);
  assert.deepEqual(readings(), [-144, -144, -144, -144]);
});
