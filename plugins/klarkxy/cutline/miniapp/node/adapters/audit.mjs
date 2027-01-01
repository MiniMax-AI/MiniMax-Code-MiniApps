import path from 'node:path';
import { realpathSync, statSync } from 'node:fs';
import edit from '../vendor/fablecut/edit-ops.js';
import comp from '../vendor/fablecut/comp.js';
import speech from '../vendor/fablecut/transcribe.js';
import captionsLib from '../vendor/fablecut/captions.js';
import { audioStats, decode, rate, round, videoStats } from './audit-media.mjs';

const seconds = { type: 'number', minimum: 0 };
export const tool = {
  name: 'cutline_audit',
  description: 'Timeline, caption, motion and audio QC in [from,to) seconds. Use a current video/audio previewJob for rendered measurements over its range, otherwise source estimates. Repeat with returned next arguments until null.',
  inputSchema: { type: 'object', additionalProperties: false, properties: {
    from: seconds, to: seconds, previewJob: { type: 'string' }, cursor: { type: 'string', maxLength: 1024 },
  } },
};

function previewFile(dir, name) {
  const inside = (root, file) => {
    const rel = path.relative(root, file);
    return rel && !path.isAbsolute(rel) && !rel.split(path.sep).includes('..') && !rel.includes(':');
  };
  const error = new Error('previewPath must be a local media file inside dataDir');
  if (typeof name !== 'string' || !name || name.length > 4096 || name.includes('\0') || /^[\\/]{2}/.test(name)) throw error;
  const file = path.resolve(dir, name);
  if (!inside(dir, file)) throw error;
  try {
    const real = realpathSync(file);
    if (inside(realpathSync(dir), real) && /\.(mp4|mov|m4v|webm|mkv|avi|wav|mp3|m4a|flac|ogg)$/i.test(real) && statSync(real).isFile()) return real;
  } catch {}
  throw error;
}

const end = c => c.start + c.duration;

// Mirror app.js clipAudioGain, trackOut and applyMixLevels. Nested clips feed
// the main mixer by their inner track ID. Video audio goes straight to master.
function mixer(doc) {
  const gain = (db, max = 12) => db <= -60 ? 0 : 10 ** (Math.min(+db || 0,max)/20);
  const master = gain(doc.master?.gain);
  const buses = new Map((doc.buses || []).map(b => [b.id,b.mute ? 0 : gain(b.gain)]));
  const tracks = new Map((doc.tracks || []).filter(t => t.kind === 'audio').map(t =>
    [t.id,gain(t.gain) * (buses.get(t.out) ?? 1)]));
  const off = new Set(doc.disabledTracks || []);
  return c => {
    const p = c.props || {};
    if (c.kind === 'audio' && off.has(c.track)) return 0;
    const volume = Math.min(4,Math.max(0,+(p.volume ?? 1) || 0));
    return volume * gain(p.gain,24) * (p.duck < 0 ? gain(p.duck) : 1) * (tracks.get(c.track) ?? 1) * master;
  };
}

// Only entrance animations hide later words. Karaoke and highlight paint
// the complete cue immediately. Match the renderer's wordClock fallback.
function numberTimes(c) {
  const p = c.props || {}, times = new Map();
  const wordRate = Math.min(2,Math.max(.03,+p.wordRate || .15));
  if (p.textAnim === 'typewriter') {
    const segmenter = new Intl.Segmenter(undefined,{granularity:'grapheme'});
    let count = 0;
    for (const line of String(p.text || '').split(/\r?\n/)) {
      let text = '';
      const starts = new Map();
      for (const {segment} of segmenter.segment(line)) {
        starts.set(text.length,++count);
        text += segment.normalize('NFKC');
      }
      for (const match of text.matchAll(/\d+(?:[.,]\d+)*/g)) {
        const token = match[0], first = starts.get(match.index);
        times.set(token,times.has(token) || !first ? null : round(c.start+first*wordRate/4));
      }
    }
    return times;
  }
  const timed = ['word-appear','word-pop','word-slide'].includes(p.textAnim);
  if (!timed && !['none','highlight','karaoke','bounce','shake'].includes(p.textAnim || 'none')) return times;
  const words = captionsLib.tokens(p.text || '');
  const wt = Array.isArray(p.wordTimes) ? p.wordTimes : null;
  const rate = wt ? Math.max(.05,c.duration/words.length) : wordRate;
  words.forEach((word,i) => {
    const delay = !timed ? 0 : wt?.length === words.length ? +wt[i]?.[0] || 0 : i*rate;
    for (const token of word.normalize('NFKC').match(/\d+(?:[.,]\d+)*/g) || []) {
      times.set(token,times.has(token) ? null : c.start+delay);
    }
  });
  return times;
}
function timeline(env, from, to, add, notes) {
  const { doc } = env;
  const media = new Map((doc.media || []).map(m => [m.id, m]));
  const comps = new Map((doc.comps || []).map(c => [c.id, c]));
  const captions = [], titles = [], sources = [], visuals = [], lanes = new Map();
  const gainFor = mixer(doc), skipped = [];
  let visited = 0;
  function walk(seq, offset, lo, hi, chain, prefix) {
    const off = new Set(seq.disabledTracks || []);
    const tracks = new Set((seq.tracks || []).map(t => t.id));
    const captionTracks = new Set((env.legacyCaptionTracks || env.captionTracks)(seq));
    for (const raw of seq.clips || []) {
      if (visited > 5000) return;
      if (raw.disabled || off.has(raw.track)) continue;
      const c = { ...raw, id: prefix + raw.id, start: raw.start + offset, in: raw.in ?? 0 };
      const at = Math.max(lo,c.start), until = Math.min(hi,end(c));
      const p = c.props || {}, lane = prefix + c.track;
      const issue = (code, extra) => {
        if (['missing_media','speed_ramp_source_skipped','invalid_clip_time','missing_composition','composition_cycle','composition_depth'].includes(code)) skipped.push(c.id);
        add(code, { clip: c.id, at: round(at), ...extra });
      };
      if (![raw.start,c.in,c.duration,end(c)].every(Number.isFinite) || !(c.duration > 0) || raw.start < 0 || c.in < 0) {
        issue('invalid_clip_time'); continue;
      }
      if (!(until > at)) continue;
      if (++visited > 5000) { notes.add('More than 5000 clips in range. Retry smaller windows for full coverage.'); return; }
      if (tracks.size && !tracks.has(c.track)) issue('missing_track');
      if (prefix && end(raw) > seq.duration + .001) issue('outside_composition');
      const isCaption = c.kind === 'text' && (p.caption || captionTracks.has(c.track));
      if (!lanes.has(lane)) lanes.set(lane, []);
      lanes.get(lane).push({ id:c.id, at, until, isCaption });
      if (c.kind === 'comp') {
        const nested = comps.get(c.compId);
        if (!nested) issue('missing_composition');
        else if (chain.includes(c.compId)) issue('composition_cycle');
        else if (chain.length >= comp.MAX_DEPTH) issue('composition_depth');
        else {
          if (c.in + c.duration > nested.duration + .001) issue('composition_overrun');
          walk(nested, c.start-c.in, at, Math.min(until,c.start-c.in+nested.duration), [...chain,c.compId], c.id+'>');
        }
        continue;
      }
      if (isCaption) {
        const text = String(p.text || '').trim(), lines = text.split('\n');
        const w = p.boxW || Math.max(...lines.slice(0,100).map(s => [...s].reduce((n,ch) => n + (ch.charCodeAt(0)>255 ? 1 : .56),0))) * (p.fontSize || 0);
        const h = p.boxH || lines.length * (p.fontSize || 0) * 1.2;
        if (Math.abs(p.x || 0)*2 + w > seq.width || Math.abs(p.y || 0)*2 + h > seq.height) issue('caption_bounds_estimate');
        if (!text) issue('empty_caption');
        if (p.wordTimes != null && (!Array.isArray(p.wordTimes) || p.wordTimes.some(pair => !Array.isArray(pair) || pair.length !== 2 || !pair.every(Number.isFinite) || pair[0] < 0 || pair[1] < pair[0] || pair[1] > c.duration + .001))) issue('caption_word_outside');
        captions.push({ id:c.id, at, until, start:c.start, text, lane, numbers:numberTimes(c) });
      } else if (c.kind === 'text') {
        const token = String(p.text || '').normalize('NFKC').trim().match(/^[¥$€£]?\s*(\d+(?:\.\d+)?)\s*(?:%|元|块|万|亿|折|分|秒|倍)?$/)?.[1];
        const shown = token && numberTimes(c).get(token);
        if (shown != null && shown < until) titles.push({ id:c.id, at:Math.max(at,shown), until, token, lane });
      } else if (['video','image','svg','shape'].includes(c.kind)) visuals.push([at,until]);
      if (!['audio','video','image','svg'].includes(c.kind)) continue;
      const m = media.get(c.mediaId);
      let file;
      try {
        file = typeof m?.src === 'string' && env.mediaFile(m.src);
        if (!file || !path.isAbsolute(file) || /^[\\/]{2}/.test(file) || !statSync(file).isFile()) { issue('missing_media'); continue; }
      } catch { issue('missing_media'); continue; }
      if (c.kind !== 'audio' && c.kind !== 'video') continue;
      const gain = gainFor(c);
      if (c.kind === 'audio' && gain === 0) continue;
      if (edit.hasSpeedRamp(c)) { issue('speed_ramp_source_skipped'); continue; }
      const speed = edit.clipSpeed(c), seek = edit.mediaTimeAt(c,at);
      if (m.duration > 0 && edit.mediaTimeAt(c,until) > m.duration+.05) issue('source_overrun');
      if (seek >= 0) sources.push({ file, src:m.src, c, lane:c.track, at, until, seek, speed, gain });
    }
  }
  walk(doc,0,from,to,[],'');
  for (const clips of lanes.values()) {
    let last;
    for (const item of clips.sort((a,b) => a.at-b.at)) {
      if (last && item.at < last.until-.001) add(item.isCaption && last.isCaption ? 'caption_overlap' : 'track_overlap', { at:item.at, clips:[last.id,item.id] });
      if (!last || item.until > last.until) last = item;
    }
  }
  let cursor = from;
  for (const [a,b] of visuals.sort((a,b) => a[0]-b[0])) {
    if (a > cursor+.04) add('picture_gap', { from:cursor,to:a });
    cursor = Math.max(cursor,b);
  }
  if (visuals.length && to > cursor+.04) add('picture_gap', { from:cursor,to });
  titleLeads(captions,titles,doc.fps,add);
  return { captions, sources, skipped, truncated:visited > 5000 };
}

// Require a unique temporal match in both directions. A simultaneous title
// already reveals the value, so a later copy must not trigger a warning.
function titleLeads(captions, titles, fps, add) {
  const index = new Map();
  for (const t of titles) {
    if (!index.has(t.token)) index.set(t.token,[]);
    index.get(t.token).push(t);
  }
  const matches = new Map();
  for (const cue of captions) {
    for (const [token,shown] of cue.numbers) {
      const nearby = index.get(token)?.filter(t => t.lane !== cue.lane && t.until > cue.at && t.at < cue.until && t.at <= (shown ?? cue.at)+2);
      if (nearby?.length !== 1) continue;
      const t = nearby[0];
      matches.set(t,matches.has(t) || shown == null || shown < cue.at ? null : { id:cue.id, at:shown });
    }
  }
  for (const [t,cue] of matches) {
    if (!cue || t.at-cue.at < (fps > 0 ? 1.5/fps : .05)) continue;
    add('early_number_title',{ clip:cue.id, title:t.id, token:t.token, at:cue.at, titleAt:t.at,
      deltaSeconds:round(t.at-cue.at), deltaFrames:fps > 0 ? Math.round((t.at-cue.at)*fps) : null });
  }
}

function align({ sources, captions }, env, add, notes, speechSpans, from, stop) {
  const words = [], transcripts = new Map();
  let missing = 0, uncovered = 0, previous;
  const handoffs = [];
  for (const s of sources) {
    if (s.gain <= 0) continue;
    if (words.length >= 20000) break;
    if (!transcripts.has(s.src)) transcripts.set(s.src,env.transcript(s.src));
    const doc = transcripts.get(s.src);
    if (!doc?.words?.length) { missing++; continue; }
    for (const word of speech.clipWords(s.c,doc.words)) {
      const mid = (word.s+word.e)/2;
      if (mid < s.at || mid >= Math.min(stop,s.until)) continue;
      words.push(word);
      if (word.s < stop) {
        if (!speechSpans.has(s.lane)) speechSpans.set(s.lane,new Set());
        for (let j = Math.floor((Math.max(s.at,word.s)-from)*10); j < (Math.min(stop,s.until,word.e)-from)*10; j++) speechSpans.get(s.lane).add(j);
      }
      if (words.length >= 20000) { notes.add('Transcript word limit'); break; }
    }
  }
  if (!words.length) notes.add('No usable cached speech in range. Caption alignment unavailable');
  captions.sort((a,b) => a.at-b.at);
  let i = 0, active = [];
  for (const w of words.sort((a,b) => a.s-b.s)) {
    if (previous && previous.clip !== w.clip && handoffs.length < 20) handoffs.push({ at:w.s, clips:[previous.clip,w.clip], gap:round(w.s-previous.e) });
    previous = w;
    while (i < captions.length && captions[i].at <= w.e+.25) active.push(captions[i++]);
    active = active.filter(c => c.until > w.s-.25);
    const visible = active.find(c => c.at < w.e && c.until > w.s);
    if (!visible) { uncovered++; add('uncovered_speech',{ clip:w.clip, at:w.s, to:w.e }); }
    const token = w.w.normalize('NFKC').match(/\d+(?:[.,]\d+)*/)?.[0];
    const shown = visible?.numbers.get(token);
    if (shown != null && shown >= visible.at && shown < w.s-.35) {
      add('early_number',{ clip:visible.id, at:shown, spoken:w.s, token });
    }
    const cue = visible || active.find(c => c.at <= w.e+.25 && c.until >= w.s-.25);
    // A carry-over cue's first word may have been counted on the previous page.
    if (cue && cue.start >= cue.at && !cue.matched && cue.text.includes(w.w.trim())) {
      cue.matched = true;
      if (Math.abs(cue.start-w.s) > .25) add('caption_offset',{ clip:cue.id, at:cue.start, delta:round(cue.start-w.s) });
    }
  }
  // A translated cue can be linked to its actual spoken phrase in a review
  // note. Compare only unique matches nearby, never guess a translation.
  const links = [];
  const byCue = new Map(captions.map(c => [c.id, c]));
  const byVoice = new Map();
  for (const w of words) {
    if (!byVoice.has(w.clip)) byVoice.set(w.clip, []);
    byVoice.get(w.clip).push(w);
  }
  for (const note of env.annotations || []) {
    if (note.scope !== 'caption' || note.role !== 'spoken' || note.status === 'dismissed') continue;
    const cue = byCue.get(note.target);
    if (!cue) continue;
    if (links.length >= 100) { notes.add('Spoken phrase links capped at 100'); break; }
    const voice = note.tags?.find(t => t.startsWith('voice:'))?.slice(6);
    const hits = [];
    for (const [clip, list] of byVoice) {
      if (voice && clip !== voice) continue;
      const nearby = list.filter(w => w.s < cue.until + 2 && w.e > cue.start - 2);
      for (const { i, j } of speech.find(nearby, note.text, { limit: 2 })) {
        hits.push({ clip, from:nearby[i].s, to:nearby[j].e });
      }
      if (hits.length > 1) break;
    }
    const result = { caption:cue.id, note:note.id, match:hits.length === 1 ? 'unique' : hits.length ? 'ambiguous' : 'unmatched' };
    if (hits.length === 1) {
      const hit = hits[0];
      result.voice = hit;
      result.startDelta = round(cue.start - hit.from);
      if (Math.abs(result.startDelta) > .25) add('spoken_caption_offset', { ...result, at:cue.start });
    }
    links.push(result);
  }
  return { captions:captions.length, words:words.length, clipsWithoutTranscript:missing, uncovered, handoffs, links };
}

// Compare concurrent track energy only where a cached transcript places speech.
function masking(tracks, speechSpans, from) {
  const out = [];
  for (const [lane, pcm] of tracks) {
    const spans = speechSpans.get(lane);
    if (!spans) continue;
    for (const [other, background] of tracks) {
      if (lane === other) continue;
      for (let i = 0; i < pcm.length; i += rate/5) {
        const at = round(from + i/(2*rate));
        if (!spans.has(Math.floor(i/(rate/5)))) continue;
        let a = 0, b = 0;
        const n = Math.min(pcm.length-i, rate/5);
        for (let j = i; j < i+n; j++) { a += pcm[j]**2; b += background[j]**2; }
        if (a/n < .00003 || b < a*.25) continue;
        const last = out.at(-1);
        if (last?.track === lane && last.other === other && last.to === at) last.to = round(at+.1);
        else out.push({ track:lane, other, from:at, to:round(at+.1) });
        if (out.length === 20) return out;
      }
    }
  }
  return out;
}

let active = 0;
export async function run(args = {}, env) {
  if (active >= 2) throw new Error('Audit busy. Retry when a scan finishes.');
  active++;
  try { return await audit(args,env); } finally { active--; }
}

async function audit(args, env) {
  const { doc } = env;
  const timeout = AbortSignal.timeout(45000);
  const signal = env.signal ? AbortSignal.any([env.signal,timeout]) : timeout;
  const check = () => { env.signal?.throwIfAborted(); env.assertCurrent(); };
  check();
  const length = (doc.clips || []).reduce((n,c) => Number.isFinite(end(c)) ? Math.max(n,end(c)) : n,0);
  if (!args || Array.isArray(args) || typeof args !== 'object' || Object.keys(args).some(k => !Object.hasOwn(tool.inputSchema.properties,k))) throw new Error('Expected from, to, previewJob or cursor');
  let job;
  if (args.previewJob !== undefined) {
    if (typeof args.previewJob !== 'string' || !args.previewJob) throw new Error('Invalid previewJob');
    job = env.resolvePreview(args.previewJob);
    if (!job || !['audio','video'].includes(job.mode) || job.revision !== (doc.revision ?? 0) ||
        (job.projectId != null && job.projectId !== env.projectId) || !(job.from >= 0 && job.to > job.from && Number.isFinite(job.to))) {
      throw new Error('Expected a current video or audio previewJob');
    }
  }
  const previewStart = job?.from ?? 0;
  const { from = previewStart, to = job?.to ?? length } = args;
  if (![from,to,previewStart].every(t => Number.isFinite(t) && t >= 0) || to < from || (to === from && (length || args.to !== undefined)) || previewStart > from || to > length + .001 || (job && to > job.to)) throw new Error('Invalid timeline or preview range');
  const preview = job ? previewFile(env.dataDir,job.path) : null;
  const notes = new Set(), findings = [], video = [], tracks = new Map();
  const cursorFor = (index, start = from) => JSON.stringify([env.projectId,doc.revision ?? 0,args.previewJob,start,to,index]);
  let offset = 0;
  if (args.cursor !== undefined) {
    if (typeof args.cursor !== 'string' || args.cursor.length > 1024) throw new Error('Invalid audit cursor');
    try { offset = JSON.parse(args.cursor).at(-1); } catch { throw new Error('Invalid audit cursor'); }
    if (!Number.isInteger(offset) || offset < 0 || cursorFor(offset) !== args.cursor) throw new Error('Stale or invalid audit cursor');
  }
  const structural = [];
  const collect = list => (code, fields) => { if (list.length < 100) list.push({ code, ...fields }); else notes.add('Findings capped at 100'); };
  const add = collect(findings), report = offset ? () => {} : collect(structural);
  const horizon = Math.min(to,from+60);
  let plan = timeline(env,from,horizon,report,notes);
  // Never allow one fast clip to exceed a fresh page's source budget.
  const fastest = plan.sources.reduce((max,s) => s.at < from+60 ? Math.max(max,s.speed) : max,1);
  const stop = Math.min(to,from+Math.floor(60/fastest));
  if (stop < horizon) {
    // Discard lookahead diagnostics and recompute gaps and overlaps for this window only.
    structural.length = 0;
    notes.clear();
    plan = timeline(env,from,stop,report,notes);
  }
  const speechSpans = new Map();
  if (!length) notes.add('Empty timeline');
  if (stop < to) notes.add('Media window limited to 60 source seconds per input. Follow next until null.');
  notes.add('64x36 luma. Mean adjacent change <=0.5 counts as repeat, >=35 as possible cut. Freezes are holds >=0.5 s, including deliberate stills. Review motion and PTS gaps before diagnosing stalls. Repeat buckets use source seconds. Up to 20 events per kind.');
  notes.add('16 kHz stereo PCM, 100 ms windows. Activity > -45 dBFS. Floor, pitch, timbre and transcript handoffs are candidates, not speaker identification. Null dB means silence or below gate.');
  notes.add('Source tracks use constant speed and volume only. Effects, automation, pan and transitions omitted. Caption boxes estimated.');
  const size = Math.round((stop-from)*rate)*2;
  const mix = new Float32Array(size);
  let remaining = 180, previewAudio = false, renderedLoudness = null, soundcraftLoudness = null;
  const incompleteSources = new Set();
  let incompletePreview = false;
  async function inspect(s, rendered) {
    const { file, seek, speed, at, lane, gain, c } = s;
    const duration = Math.min(s.until,stop)-at;
    const info = await decode(file,0,0,'probe',signal);
    check();
    const v = info.streams.find(t => t.codec_type === 'video'), a = info.streams.find(t => t.codec_type === 'audio');
    const meta = { clip:c.id, at };
    function incomplete(code) {
      if (rendered) incompletePreview = true;
      else incompleteSources.add(c.id);
      add(code,meta);
    }
    if (+info.format?.duration + .05 < seek+duration*speed) incomplete('short_media');
    if (c.kind === 'video' && !v) incomplete('missing_video');
    if ((rendered || c.kind === 'audio') && !a) incomplete('missing_audio');
    if (v && c.kind === 'video' && (rendered || !preview)) {
      const frames = await decode(file,seek,duration*speed,'video',signal);
      const stats = videoStats(frames,at,speed,duration);
      if (stats.partial) incomplete('partial_video');
      video.push({ ...meta, width:v.width,height:v.height, ...stats });
      check();
    }
    if (!a || !(gain > 0)) return;
    if (rendered) {
      try {
        const { native, soundcraft } = await decode(file,seek,duration,'ebu',signal);
        soundcraftLoudness = soundcraft;
        if (soundcraft.error) add('soundcraft_loudness_unavailable',{ ...meta, reason:soundcraft.error });
        else notes.add('soundcraftLoudness measures decoded 48 kHz stereo preview audio. Short-term LUFS covers the last 3 s. Integrated LUFS requires 400 ms.');
        renderedLoudness = { basis:'preview_ebur128', sampleRate:+a.sample_rate, channels:a.channels, ...native,
          shortTermLUFS:native.shortTermLUFS.map(p => ({ at:round(at+p.at), value:p.value })) };
        notes.add('renderedLoudness uses native preview audio and true peak. Short-term LUFS uses complete 3 s windows ending at the listed timeline times. Mix and tracks use 16 kHz PCM estimates.');
      } catch {
        check();
        add('native_loudness_unavailable',meta);
        soundcraftLoudness = { error:'preview_ebu_pass_failed' };
      }
    }
    const pcm = await decode(file,seek,duration*speed,'audio',signal);
    if (!pcm.length) { incomplete('empty_pcm'); return; }
    if (pcm.length/(2*rate) < duration*speed-.05) incomplete('short_audio');
    if (rendered) { previewAudio = pcm.subarray(0,size); return; }
    if (!tracks.has(lane)) tracks.set(lane,new Float32Array(size));
    const dest = tracks.get(lane), offset = Math.round((at-from)*rate)*2;
    for (let i=0; i<Math.round(duration*rate) && offset+i*2<size; i++) {
      const j = Math.floor(i*speed)*2;
      if (j+1 >= pcm.length) break;
      dest[offset+i*2] += pcm[j]*gain;
      dest[offset+i*2+1] += pcm[j+1]*gain;
    }
  }
  const audioOnly = job?.mode === 'audio';
  if (preview) notes.add('Track and caption checks use the current timeline. Preview may isolate tracks or override the mix.');
  if (audioOnly) notes.add('Audio-only preview. Rendered frames unavailable.');
  const inputs = plan.sources.filter(s => s.at < stop).sort((a,b) => a.at-b.at);
  if (preview) inputs.unshift({file:preview,at:from,until:stop,seek:from-previewStart,speed:1,gain:1,c:{id:'preview',kind:audioOnly ? 'audio' : 'video'}});
  if (offset > 0 && offset >= inputs.length) throw new Error('Invalid audit cursor offset');
  const attempted = [], failed = [];
  let index = offset;
  for (; index < inputs.length; index++) {
    const s = inputs[index];
    check();
    const duration = (Math.min(stop,s.until)-s.at)*s.speed;
    if (attempted.length >= 24 || duration > remaining+1e-6 || timeout.aborted ||
        (s.gain > 0 && !tracks.has(s.lane) && tracks.size >= 8)) break;
    remaining -= duration;
    attempted.push(s.c.id);
    try { await inspect(s,preview && index === 0); }
    catch (e) {
      check();
      if (timeout.aborted) { attempted.pop(); remaining += duration; break; }
      if (preview && index === 0) incompletePreview = true;
      else incompleteSources.add(s.c.id);
      failed.push(s.c.id);
      add('analysis_unavailable',{ clip:s.c.id, reason:/^(ffmpeg|ffprobe|frame timestamps)/.test(e.message) ? e.message : 'media unavailable' });
    }
  }
  const split = offset > 0 || index < inputs.length;
  const next = index < inputs.length ? { from,to,cursor:cursorFor(index) } : stop < to ? { from:stop,to,cursor:cursorFor(0,stop) } : null;
  if (next && preview) next.previewJob = args.previewJob;
  if (split) notes.add('Source tracks, masking and estimated mix cover only this input page. Follow next for remaining inputs before advancing time. Use a video/audio preview for a complete mix.');
  // Only align this page's sources. An input page is at most 24 clips, so
  // reusing a transcript after a large batch cannot exhaust a file quota.
  const page = inputs.slice(offset,index).filter(s => s.src);
  const alignment = align({ sources:page, captions:plan.captions.filter(c => c.at < stop) },env,add,notes,speechSpans,from,stop);
  const sourcePartial = split || plan.truncated || plan.skipped.length > 0 || incompleteSources.size > 0;
  const coverage = { offset, inputs:inputs.length, attempted, failed, skipped:plan.skipped, sourceSeconds:round(180-remaining),
    timelineComplete:!plan.truncated, sourceComplete:!sourcePartial,
    transcriptComplete:!plan.truncated && !plan.skipped.length && !alignment.clipsWithoutTranscript && alignment.words < 20000,
    previewComplete:null, partialMix:sourcePartial };
  if (split) notes.add('Transcript counts, dialogue handoffs and spoken phrase matches are page-local. Compare all pages before inferring a unique speaker.');
  const audio = { renderedLoudness, soundcraftLoudness, tracks:[], mix:null, maskingCandidates:masking(tracks,speechSpans,from) };
  if (audio.maskingCandidates.length) notes.add('Masking candidates are source tracks within 6 dB of or louder than a transcript-bearing track during speech.');
  for (const [lane,pcm] of tracks) {
    if (!preview) for (let i=0;i<size;i++) mix[i] += pcm[i];
    try { audio.tracks.push({ track:lane, ...await audioStats(pcm,from,signal) }); }
    catch { check(); notes.add('Track PCM analysis unavailable'); }
  }
  if (preview ? previewAudio : tracks.size) {
    try { audio.mix = await audioStats(previewAudio || mix,from,signal); }
    catch { check(); notes.add('Mix PCM analysis unavailable'); }
  }
  check();
  if (tracks.size !== audio.tracks.length || (!preview && tracks.size && !audio.mix)) coverage.sourceComplete = false;
  coverage.partialSourceMix = !coverage.sourceComplete;
  const previewPage = preview && offset === 0;
  if (preview && offset) notes.add('Preview measurements are on the first input page of this window. This page covers sources only.');
  if (previewPage) {
    coverage.previewComplete = !incompletePreview && !!audio.mix && !!renderedLoudness && audio.mix.seconds >= stop-from-.05 &&
      (audioOnly || (video.length === 1 && !video[0].partial));
  }
  coverage.partialMix = preview ? !coverage.previewComplete : coverage.partialSourceMix;
  if (timeout.aborted) notes.add('45 s deadline reached. Retry incomplete analysis over a shorter time range.');
  // Reserve half the page for media and alignment, sharing unused slots in either direction.
  if (structural.length + findings.length > 100) {
    notes.add('Findings capped at 100');
    structural.length = Math.min(structural.length,Math.max(50,100-findings.length));
    findings.length = 100-structural.length;
  }
  findings.unshift(...structural);
  const structured = { projectId:env.projectId, revision:doc.revision, from,to,mediaTo:stop, coverage,next, basis:previewPage ? 'preview' : 'source_estimate', alignment,video,audio,findings,notes:[...notes] };
  return { text:JSON.stringify(structured), structured };
}
