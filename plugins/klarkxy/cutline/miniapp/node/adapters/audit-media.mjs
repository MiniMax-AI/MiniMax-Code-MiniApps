import { statSync } from 'node:fs';
import path from 'node:path';
import processes from '../vendor/fablecut/processes.js';
import { measurePreview, meterRate } from './audit-soundcraft.mjs';

export const rate = 16000;
export const round = n => Math.round(n * 1000) / 1000;
const db = x => x > 0 ? round(20 * Math.log10(x)) : null;
const cache = new Map();
let bytes = 0;
const input = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm,avi,flv,wav,mp3,flac,ogg,aac,aiff,mpeg,mpegts,asf,ac3'];

// Cache only successful decodes, keyed by the file version and exact seek window.
export async function decode(file, seek, duration, type, signal) {
  signal?.throwIfAborted();
  if (!path.isAbsolute(file) || /^[\\/]{2}/.test(file) || !Number.isFinite(seek) || seek < 0 || !Number.isFinite(duration) || duration < 0 || duration > 180) throw new Error('Invalid local media window');
  const st = statSync(file);
  if (!st.isFile()) throw new Error('Expected a media file');
  const key = JSON.stringify([file, st.size, st.mtimeMs, st.ctimeMs, seek, duration, type]);
  if (cache.has(key)) return cache.get(key).value;
  const probe = type === 'probe', video = type === 'video', native = type === 'ebu';
  const args = probe ? ['-v', 'error', ...input, '-show_entries', 'stream=codec_type,channels,sample_rate,width,height,duration,avg_frame_rate:format=duration', '-of', 'json', file] :
    ['-hide_banner', '-nostdin', '-nostats', '-xerror', '-v', video || native ? 'info' : 'error', '-threads', '2', ...input, '-ss', String(seek), '-t', String(duration), '-i', file, '-map_metadata', '-1',
      ...(video ? ['-map', '0:v:0', '-vf', 'scale=64:36:flags=area,format=gray,showinfo', '-vsync', '0', '-frames:v', '7200', '-f', 'rawvideo'] :
        native ? ['-map', '0:a:0', '-af', 'asetpts=PTS-STARTPTS,ebur128=peak=true:framelog=info', '-ar', String(meterRate), '-ac', '2', '-f', 'f32le'] :
        ['-map', '0:a:0', '-ar', String(rate), '-ac', '2', '-f', 'f32le']), 'pipe:1'];
  const { data, log } = await command(probe ? 'ffprobe' : 'ffmpeg', args, signal, probe ? 65536 : 24 * 1024 * 1024);
  const value = probe ? JSON.parse(data) : video ? frames(data, log) : native ?
    { native:loudness(log), soundcraft:await measurePreview(data,signal) } : new Float32Array(data.buffer, data.byteOffset, data.length / 4);
  if (native && value.soundcraft.error) return value;
  if (!probe && !video && !native && !value.every(Number.isFinite)) throw new Error('Non-finite PCM');
  const size = video ? 256 * 1024 : native ? 65536 : data.length;
  while (cache.size && (cache.size >= 48 || bytes + size > 24 * 1024 * 1024)) {
    const first = cache.keys().next().value;
    bytes -= cache.get(first).size;
    cache.delete(first);
  }
  cache.set(key, { value, size });
  bytes += size;
  return value;
}

// EBU R128 short-term loudness uses a full rolling 3 s window. Preserve the
// maximum of the 100 ms readings and report one value per second plus the tail.
function loudness(log) {
  const summary = log.slice(log.lastIndexOf('Summary:'));
  const peak = /True peak:\s+Peak:\s+(-?inf|-?[\d.]+) dBFS/.exec(summary);
  const integrated = Number(/I:\s*(-?[\d.]+) LUFS/.exec(summary)?.[1]);
  if (!peak || !Number.isFinite(integrated)) throw new Error('ffmpeg EBU summary unavailable');
  const shortTermLUFS = [];
  let last, maxShortTermLUFS = null;
  for (const line of log.split('\n')) {
    const m = /^\[Parsed_ebur128_\d+ @ [^\]]+\]\s+t:\s*([\d.]+)\s+TARGET:.*? S:\s*(-?[\d.]+)\s+I:/.exec(line);
    if (!m || +m[1] < 2.999) continue;
    const at = round(+m[1]), value = +m[2] > -120 ? +m[2] : null;
    if (value !== null && (maxShortTermLUFS === null || value > maxShortTermLUFS)) maxShortTermLUFS = value;
    last = { at, value };
    if (Number.isInteger(at)) shortTermLUFS.push(last);
  }
  if (last && last !== shortTermLUFS.at(-1)) shortTermLUFS.push(last);
  return { truePeakDbTP:Number.isFinite(+peak[1]) ? +peak[1] : null, integratedLUFS:integrated > -70 ? integrated : null, maxShortTermLUFS, shortTermLUFS };
}

function command(bin, args, signal, limit, stdin) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = processes.spawn(bin, args, { windowsHide: true, stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    let length = 0, log = '', failure;
    const chunks = [];
    function stop(reason) { failure = reason; child.kill('SIGKILL'); }
    const abort = () => stop('aborted');
    const timer = setTimeout(() => stop('timeout'), 15000);
    signal?.addEventListener('abort', abort, { once: true });
    child.once('error', e => { failure = e.code || 'spawn failed'; });
    child.stdout.on('data', chunk => {
      length += chunk.length;
      if (length > limit) stop('decode limit'); else chunks.push(chunk);
    });
    child.stderr.setEncoding('utf8').on('data', chunk => {
      if (log.length + chunk.length > 5 * 1024 * 1024) stop('log limit'); else log += chunk;
    });
    if (stdin) {
      child.stdin.on('error', () => { failure = 'PCM pipe failed'; });
      child.stdin.end(stdin);
    }
    child.once('close', code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (failure || code !== 0) reject(new Error(`${bin} ${failure || 'decode failed'}`));
      else resolve({ data: Buffer.concat(chunks), log });
    });
  });
}

// PTS survive variable cadence. Classify reduced luma frames before any FPS conversion.
function frames(data, log) {
  const pts = [...log.matchAll(/Parsed_showinfo_\d+[^\n]*?\bn:\s*\d+\s+pts:\s*-?\d+\s+pts_time:([\de.+-]+)/g)].map(m => Number(m[1]));
  const pixels = 64 * 36, count = data.length / pixels;
  if (!count || pts.length !== count || !pts.every(Number.isFinite)) throw new Error('frame timestamps unavailable');
  const black = [], holds = [], repeatsBySecond = {}, gaps = [], differences = [];
  let duplicates = 0, dark = -1, held = -1, blackFrames = 0;
  const deltas = pts.slice(1).map((t, i) => t - pts[i]).sort((a,b) => a-b);
  const step = deltas[Math.floor(deltas.length / 2)] || 0;
  for (let i = 0; i <= count; i++) {
    let bright = 0, diff = 0;
    if (i < count) for (let j = i * pixels; j < (i + 1) * pixels; j++) {
      if (data[j] > 20) bright++;
      if (i) diff += Math.abs(data[j] - data[j - pixels]);
    }
    const t = i < count ? pts[i] : pts[i-1] + step;
    if (i < count && bright < pixels * .02) {
      blackFrames++;
      if (dark < 0) dark = t;
    } else if (dark >= 0) {
      if (black.length < 20) black.push([dark, t]);
      dark = -1;
    }
    if (i < count) differences.push(diff / pixels);
    if (i && i < count && diff / pixels <= .5) {
      duplicates++;
      const bucket = Math.floor(t);
      repeatsBySecond[bucket] = (repeatsBySecond[bucket] || 0) + 1;
      if (held < 0) held = pts[i-1];
    } else if (held >= 0) {
      holds.push([held, t]);
      held = -1;
    }
    if (i && i < count && (t <= pts[i-1] || t - pts[i-1] > Math.max(.1, step * 2.5)) && gaps.length < 20) gaps.push([pts[i-1], t]);
  }
  return { count, duplicates, blackFrames, black, holds, gaps, repeatsBySecond, pts, differences, start: pts[0], end: pts.at(-1) + step };
}

export function videoStats(raw, from, speed, duration) {
  const time = t => round(from + t / speed);
  const spans = list => list.map(([a,b]) => [time(a),time(b)]);
  const seconds = (raw.end - raw.start) / speed;
  const sceneChanges = [], intervals = [];
  const span = Math.min(duration,raw.end/speed);
  for (let s = 0; s < span-1e-6; s++) {
    intervals.push({ from:round(from+s), to:round(from+Math.min(span,s+1)), frames:0, updates:0, motionFrames:0, cuts:0, meanLumaDelta:0 });
  }
  for (let i=0; i<raw.count; i++) {
    const bin = intervals[Math.floor(raw.pts[i]/speed+1e-7)];
    if (!bin) continue;
    const delta = raw.differences[i];
    bin.frames++;
    bin.meanLumaDelta += delta;
    if (!i || delta > .5) bin.updates++;
    if (delta >= 35) {
      bin.cuts++;
      if (sceneChanges.length < 20) sceneChanges.push({ at:time(raw.pts[i]), meanLumaDelta:round(delta) });
    } else if (delta > .5) bin.motionFrames++;
  }
  for (const bin of intervals) {
    bin.meanLumaDelta = bin.frames ? round(bin.meanLumaDelta/bin.frames) : null;
    bin.updatesPerSecond = bin.to > bin.from ? round(bin.updates/(bin.to-bin.from)) : null;
    bin.motion = !bin.frames ? 'no_frames' : bin.motionFrames ? 'moving' : bin.cuts ? 'cut_only' : 'static';
  }
  return { intervals, sceneChanges, frames: raw.count, first: time(raw.start), estimatedEnd: time(raw.end), blackFrames: raw.blackFrames,
    black: spans(raw.black), freezes: spans(raw.holds.filter(([a,b]) => (b-a)/speed >= .5-1e-6).slice(0,20)), timingGaps: spans(raw.gaps),
    duplicates: raw.duplicates, repeatsBySourceSecond: raw.repeatsBySecond,
    updatesPerSecond: seconds > 0 ? round((raw.count - raw.duplicates) / seconds) : null,
    partial: raw.count === 7200 || seconds < duration - .12 };
}

// Normalized autocorrelation on a 40 ms excerpt, downsampled to 8 kHz.
function pitch(pcm, at, channel) {
  let best = .65, lag = 0;
  for (let d = 20; d <= 114; d++) {
    let xy = 0, xx = 0, yy = 0;
    for (let j = at + channel; j < at + 800; j += 4) {
      const x = pcm[j], y = pcm[j + d * 4];
      xy += x*y; xx += x*x; yy += y*y;
    }
    const score = xy / Math.sqrt(xx * yy) - d * .0005;
    if (score > best) { best = score; lag = d; }
  }
  return lag ? round(8000 / lag) : null;
}

export async function audioStats(pcm, from, signal) {
  const windows = [], changes = [], activity = [];
  let peak = 0, left = 0, right = 0, cross = 0, clipped = 0;
  const block = rate / 5; // 100 ms interleaved stereo
  for (let i = 0; i < pcm.length; i += block) {
    const end = Math.min(i + block, pcm.length);
    let l = 0, r = 0, delta = 0;
    for (let j = i; j < end; j += 2) {
      const x = pcm[j], y = pcm[j+1];
      l += x*x; r += y*y; cross += x*y;
      peak = Math.max(peak, Math.abs(x), Math.abs(y));
      if (Math.abs(x) >= 1 || Math.abs(y) >= 1) clipped++;
      if (j) delta += (x-pcm[j-2])**2 + (y-pcm[j-1])**2;
    }
    left += l; right += r;
    const rms = Math.sqrt((l+r)/(end-i));
    const at = round(from + i/(2*rate)), level = db(rms) ?? -120;
    const f0 = level > -45 && end-i >= 1280 ? pitch(pcm, i, +(r>l)) : null;
    const brightness = rms ? Math.sqrt(delta/(l+r)) : 0;
    const prev = windows.at(-1);
    if (prev && changes.length < 16) {
      if (Math.abs(level-prev.level) > 14) changes.push({ at, type: 'level', db: round(level-prev.level) });
      else if (f0 && prev.f0 && Math.abs(Math.log2(f0/prev.f0)) > .35) changes.push({ at, type: 'pitch', hz: [prev.f0, f0] });
      else if (level > -45 && Math.abs(brightness-prev.brightness) > .3) changes.push({ at, type: 'timbre', brightness: round(brightness) });
    }
    if (level > -45) {
      if (activity.at(-1)?.[1] === at) activity.at(-1)[1] = round(from + end/(2*rate));
      else if (activity.length < 20) activity.push([at, round(from + end/(2*rate))]);
    }
    windows.push({ level, f0, brightness });
  }
  const levels = windows.map(w => w.level).sort((a,b) => a-b);
  const hz = windows.map(w => w.f0).filter(Boolean).sort((a,b) => a-b);
  const { log } = await command('ffmpeg', ['-hide_banner','-nostdin','-f','f32le','-ar',String(rate),'-ac','2','-i','pipe:0','-af','ebur128=framelog=verbose','-f','null','-'], signal, 1024, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
  const integrated = Number(/I:\s*(-?[\d.]+) LUFS/.exec(log)?.[1]);
  const channel = sum => db(Math.sqrt(2 * sum / pcm.length));
  const flags = [];
  if (!peak) flags.push('silent');
  if (peak >= 1) flags.push('clipping');
  if (Math.min(left,right) < Math.max(left,right) / 100) flags.push('channel_imbalance');
  if (cross < -.7 * Math.sqrt(left*right)) flags.push('phase_cancellation');
  const noisy = windows.filter(w => !w.f0 && w.level > -45 && w.brightness > .85);
  if (noisy.length >= 5 && noisy.length > windows.length * .25) flags.push('sustained_broadband_noise_candidate');
  return { basis:'resampled_pcm_estimate', sampleRate:rate, flags, seconds:round(pcm.length/(2*rate)), integratedLUFS: integrated > -70 ? integrated : null, rmsDbFS: db(Math.sqrt((left+right)/pcm.length)), peakDbFS: db(peak), clippedSamples: clipped,
    channelRmsDbFS: [channel(left), channel(right)], correlation: left && right ? round(cross/Math.sqrt(left*right)) : null,
    floorP10DbFS: levels[Math.floor(levels.length*.1)], medianPitchHz: hz[Math.floor(hz.length/2)] ?? null, activity, changes };
}
