import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';

export const meterRate = 48000;
const wasm = new URL('../../client/soundcraft/dsp.wasm', import.meta.url);
// SoundCraft returns -144 for silence and gated-out readings.
const reading = n => Number.isFinite(n) && n > -144 ? Math.round(n * 1000) / 1000 : null;

// The native EBU pass supplies the same preview window, converted to stereo after metering.
export async function measurePreview(data, signal) {
  if (!data.length || data.length % 8) return { error:'invalid_preview_pcm' };
  try {
    const pcm = new Float32Array(data.buffer, data.byteOffset, data.length / 4);
    if (!pcm.every(Number.isFinite)) return { error:'invalid_preview_pcm' };
    const { instance } = await WebAssembly.instantiate(await readFile(wasm, { signal }));
    const dsp = instance.exports;
    const handle = dsp.create(meterRate, 3);
    if (!handle) return { error:'meter_creation_failed' };
    try {
      const frames = pcm.length / 2;
      const l = dsp.left(handle), r = dsp.right(handle);
      let left, right;
      for (let start = 0; start < frames; start += 128) {
        if (start % 131072 === 0) await setImmediate(undefined, { signal });
        // Allocations inside the meter can grow WASM memory and detach prior views.
        if (left?.buffer !== dsp.memory.buffer) {
          left = new Float32Array(dsp.memory.buffer, l, 128);
          right = new Float32Array(dsp.memory.buffer, r, 128);
        }
        const count = Math.min(128, frames - start);
        for (let i = 0; i < count; i++) {
          left[i] = pcm[2 * (start + i)];
          right[i] = pcm[2 * (start + i) + 1];
        }
        dsp.process(handle, count, 0, 0, 0, 0);
      }
      return { basis:'preview_soundcraft', sampleRate:meterRate, channels:2, seconds:frames / meterRate,
        integratedLUFS:frames >= .4 * meterRate ? reading(dsp.integrated(handle)) : null,
        shortTermLUFS:frames >= 3 * meterRate ? reading(dsp.short_term(handle)) : null,
        truePeakDbTP:reading(dsp.true_peak(handle)) };
    } finally {
      dsp.destroy(handle);
    }
  } catch (error) {
    signal?.throwIfAborted();
    return { error:error.code === 'ENOENT' ? 'soundcraft_wasm_missing' : 'soundcraft_measurement_failed' };
  }
}
