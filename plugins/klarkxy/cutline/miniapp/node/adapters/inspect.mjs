import Captions from '../vendor/fablecut/captions.js';
import Speech from '../vendor/fablecut/transcribe.js';
import Comp from '../vendor/fablecut/comp.js';
import Edit from '../vendor/fablecut/edit-ops.js';
import FX from '../vendor/fablecut/audio-fx.js';

const modes = ['overview', 'time', 'range', 'captions', 'dialogue', 'asr', 'audio', 'mix', 'fx', 'shots', 'media', 'clips', 'selection', 'state', 'markers', 'transitions', 'keyframes', 'semantic'];
const seconds = { type: 'number', minimum: 0 };
const string = { type: 'string', minLength: 1, maxLength: 256 };
const list = { type: 'array', items: string, maxItems: 100 };
export const tool = {
  name: 'cutline_inspect',
  description: 'Timeline in seconds. time defaults to playhead ±2s. dialogue combines captions, ASR, sound and picture. shots takes clipId or time. mix lists chains. fx lists SoundCraft and other FX ranges. fields selects keys.',
  inputSchema: { type: 'object', additionalProperties: false, properties: {
    mode: { type: 'string', enum: modes }, time: seconds, before: seconds, after: seconds, from: seconds, to: seconds,
    clipId: string, clipIds: list, mediaId: string, track: string, query: string, role: string, fields: list,
    offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 100 },
    format: { type: 'string', enum: ['text', 'json'] },
  } },
};

function validate(args) {
  for (const [key, value] of Object.entries(args)) {
    const rule = tool.inputSchema.properties[key];
    const validString = s => typeof s === 'string' && s.trim() && s.length <= 256;
    if (!Object.hasOwn(tool.inputSchema.properties, key)) throw new Error(`Unknown inspect argument ${key}`);
    const valid = rule.type === 'array' ? Array.isArray(value) && value.length <= rule.maxItems && value.every(validString)
      : rule.type === 'string' ? validString(value) && (!rule.enum || rule.enum.includes(value))
      : rule.type === 'integer' ? Number.isSafeInteger(value) && value >= rule.minimum && value <= (rule.maximum ?? Infinity)
      : Number.isFinite(value) && value >= rule.minimum;
    if (!valid) throw new Error(`Invalid ${key}`);
  }
  if (args.to <= (args.from ?? 0)) throw new Error('Expected from < to');
}

const round = n => Math.round(n * 10000) / 10000;
const end = c => round(c.start + c.duration);
const chronological = (a, b) => a.start - b.start;
const picture = c => ['image', 'video', 'svg', 'comp'].includes(c.kind);
const short = s => typeof s === 'string' && s.length > 500 ? s.slice(0, 499) + '…' : s;
function byTrack(clips) {
  const lanes = new Map();
  for (const c of clips) {
    if (!lanes.has(c.track)) lanes.set(c.track, []);
    lanes.get(c.track).push(c);
  }
  return lanes;
}

const durationOf = clips => clips.reduce((t, c) => Math.max(t, end(c)), 0);

// A legacy subtitle lane should read as one recurring lower-screen text style.
// Coordinates are relative to canvas centre. Only sort the lane copy from byTrack.
function resemblesCaptions(clips, height, duration) {
  if (clips.length < 3 || !duration) return false;
  clips.sort(chronological);
  const first = clips[0].props;
  let covered = 0;
  for (const [i, c] of clips.entries()) {
    const p = c.props;
    if (!(c.duration > 0 && c.duration <= 10) || p.text.length > 160 || (i && c.start < end(clips[i - 1]) - 0.001)) return false;
    if (p.font !== first.font || p.weight !== first.weight || p.align !== first.align) return false;
    if (p.fontSize != null && (!(p.fontSize > 0 && p.fontSize <= height * 0.09) || Math.abs(p.fontSize - first.fontSize) > first.fontSize * 0.1)) return false;
    if (p.y != null && (p.y < height * 0.15 || p.y > height * 0.5 || Math.abs(p.y - first.y) > height * 0.04)) return false;
    if (Math.abs((p.x || 0) - (first.x || 0)) > height * 0.05) return false;
    covered += c.duration;
  }
  // Missing layout needs stronger temporal evidence than a stable lower third.
  return covered / duration >= (first.y == null || first.fontSize == null ? 0.8 : 0.4);
}

function classify(doc) {
  const tracks = new Map();
  const duration = durationOf(doc.clips || []);
  const names = new Map((doc.tracks || []).map(t => [t.id, t.name]));
  for (const [id, clips] of byTrack(doc.clips || [])) {
    if (!id) continue;
    if (clips.some(Captions.isCaption)) tracks.set(id, clips.every(Captions.isCaption) ? 'caption' : 'mixed');
    else if (clips.every(c => c.kind === 'text' && c.props?.text?.trim() && c.props.caption !== false)) {
      const named = /字幕|台词|\b(?:subtitles?|captions?|srt)\b/i;
      const explicit = named.test(names.get(id) || id) || clips.every(c => named.test(c.name) || c.props.wordTimes?.length);
      if (explicit || resemblesCaptions(clips, doc.height || 1080, duration)) tracks.set(id, 'candidate');
    }
  }
  return tracks;
}

export function captionTracks(doc) {
  return [...classify(doc).keys()];
}

export function legacyCaptionTracks(doc) {
  return [...classify(doc)].filter(([, kind]) => kind === 'candidate').map(([id]) => id);
}

function cue(c) {
  const text = c.props.text || '';
  const tokens = Captions.tokens(text), times = c.props.wordTimes;
  const words = tokens.length && tokens.length === times?.length && times.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite))
    ? tokens.map((token, i) => [token, ...times[i].map(t => round(c.start + t))]) : undefined;
  return { text: short(text), caption: Captions.isCaption(c) ? 'caption' : 'candidate', words };
}

function motion(c) {
  const result = {};
  for (const prop of ['x', 'y', 'rotation', 'scale']) {
    const keys = c.keyframes?.[prop];
    if (keys?.length > 1) result[prop] = [keys[0].v, keys.at(-1).v];
  }
  return Object.keys(result).length ? result : undefined;
}

function respond(meta, rows, args) {
  const offset = args.offset ?? 0, limit = args.limit ?? 25;
  const items = [];
  let size = 0;
  for (const row of rows.slice(offset, offset + limit)) {
    const item = Object.fromEntries(Object.entries(row).filter(([k, v]) => v !== undefined && (!args.fields?.length || args.fields.includes(k))));
    const bytes = Buffer.byteLength(JSON.stringify(item));
    if (items.length && size + bytes > 32000) break;
    if (bytes > 32000) throw new Error('Item too large. Narrow fields or use asr for individual words.');
    items.push(item);
    size += bytes;
  }
  const next = offset + items.length;
  const header = { ...meta, total: rows.length, offset, ...(next < rows.length && { nextOffset: next }) };
  const structured = { ...header, items };
  const line = row => Object.entries(row).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ');
  return { text: args.format === 'json' ? JSON.stringify(structured) : [header, ...items].map(line).join('\n'), structured };
}

function mixRows(doc, args) {
  const rows = [], disabled = new Set(doc.disabledTracks), locked = new Set(doc.lockedTracks);
  const lockedGroups = new Set();
  const directlyLocked = c => c.locked === true || locked.has(c.track);
  for (const c of doc.clips || []) if (c.linkGroup && directlyLocked(c)) lockedGroups.add(c.linkGroup);
  const ids = new Set([...(args.clipIds || []), ...(args.clipId ? [args.clipId] : [])]);
  function add(target, obj, details) {
    const fx = [], keys = [];
    for (const [index, effect] of (obj.fx || []).entries()) {
      const normalized = FX.normalizeFx([effect])[0];
      if (!normalized) { fx.push({ index, type: effect?.type, unsupported: true }); continue; }
      const { type, on = true, keys: curves, ...params } = normalized;
      const automation = curves && Object.fromEntries(Object.entries(curves).map(([k, points]) => [k, points.length]));
      fx.push({ index, type, on, params, automation });
      if (curves) keys.push({ index, curves });
    }
    rows.push({ target, id: obj.id, name: short(obj.name), gain: obj.gain ?? 0, ...details, fx, keys: args.fields?.includes('keys') ? keys : undefined });
  }
  if (!ids.size) {
    if (!args.track || args.track === 'master') add('master', doc.master || {}, {});
    for (const b of doc.buses || []) if (!args.track || args.track === b.id) add('bus', b, { pan: b.pan ?? 0, mute: !!b.mute });
    const tracks = new Map((doc.tracks || []).map(t => [t.id, t]));
    for (const c of doc.clips || []) if (!tracks.has(c.track)) tracks.set(c.track, { id: c.track });
    for (const t of tracks.values()) if (/^A\d+$/.test(t.id) && (!args.track || args.track === t.id)) {
      add('track', t, { pan: t.pan ?? 0, out: t.out || 'master', mute: disabled.has(t.id), locked: locked.has(t.id) });
    }
  }
  for (const c of doc.clips || []) {
    if (c.kind !== 'audio' || (ids.size && !ids.has(c.id)) || (args.track && args.track !== c.track)) continue;
    if (end(c) <= (args.from ?? 0) || c.start >= (args.to ?? Infinity)) continue;
    add('clip', c, { track: c.track, start: c.start, end: end(c), linkGroup: c.linkGroup, locked: directlyLocked(c) || lockedGroups.has(c.linkGroup),
      mute: !!c.disabled || disabled.has(c.track), gain: c.props?.gain ?? 0, volume: c.props?.volume ?? 1, pan: c.props?.pan ?? 0 });
  }
  return rows;
}

export async function run(args = {}, env) {
  validate(args);
  env.signal?.throwIfAborted();
  const { doc, projectId, view = null, annotations = [] } = env;
  const mode = args.mode ?? 'overview';
  const meta = { mode, projectId, revision: doc.revision ?? 0, sequence: doc.sequence ?? null };
  if (mode === 'mix') return respond(meta, mixRows(doc, args), args);
  if (mode === 'fx') {
    const query = args.query?.toLowerCase();
    const rows = Object.entries(FX.FX_DEFS).filter(([type, def]) => !query || `${type} ${def.label}`.toLowerCase().includes(query))
      .map(([type, { label, params }]) => ({ type, label, params }));
    return respond({ ...meta, eases: FX.EASES }, rows, args);
  }
  if (view && (mode === 'state' || mode === 'selection')) {
    meta.selectedTotal = view.selectedTotal ?? view.selected.length;
    meta.selectionTruncated = meta.selectedTotal > view.selected.length;
  }
  if (mode === 'state') return respond({ ...meta, available: !!view }, view ? [view] : [], args);
  const usesView = mode === 'selection' || (mode === 'time' && args.time === undefined);
  if (usesView && !view) throw new Error('Editor state unavailable. Focus the saved editor or use mode:"time" with time in seconds, or mode:"clips" with clipIds.');
  const comp = usesView && view.compPath?.at(-1);
  const timeline = comp ? doc.comps?.find(x => x.id === comp) : doc;
  if (usesView) {
    if (!timeline || (view.sequence && doc.sequence && view.sequence !== doc.sequence)) throw new Error('Editor timeline changed. Refresh the view.');
    Object.assign(meta, { ageMs: view.ageMs, viewRevision: view.revision, compPath: view.compPath });
  }
  const clips = [...(timeline.clips || [])].sort(chronological);
  const media = new Map((doc.media || []).map(m => [m.id, m]));
  const off = new Set(timeline.disabledTracks || []);
  const enabled = c => c._comp ? c._on : !c.disabled && !off.has(c.track);
  const tracks = classify(timeline);
  const instanceTracks = new Map();
  if (['semantic', 'audio', 'asr', 'dialogue', 'captions'].includes(mode) && clips.some(c => c.kind === 'comp')) {
    const nested = Comp.flatten(doc, clips, { renders: enabled });
    const definitions = new Map((doc.comps || []).map(x => [x.id, classify(x)]));
    for (const c of [...clips, ...nested]) if (c.kind === 'comp') instanceTracks.set(c.id, definitions.get(c.compId));
    for (const c of nested) if (c._on) clips.push(c);
    clips.sort(chronological);
  }
  const caption = c => Captions.isCaption(c) || (c._comp ? instanceTracks.get(c._comp) : tracks)?.get(c.track) === 'candidate';
  if (mode === 'overview') {
    const lanes = byTrack(clips);
    const ids = new Set([...(timeline.tracks || []).map(t => t.id), ...lanes.keys()]);
    const used = new Set();
    for (const seq of [doc, ...(doc.comps || []), ...(doc.sequences || []).filter(s => s.id !== doc.sequence)]) {
      for (const c of seq.clips || []) used.add(c.mediaId);
    }
    const shots = clips.filter(c => enabled(c) && picture(c));
    // A crossfade has two edges but only one change of shot. Count it at
    // the incoming clip, and keep stand-alone head/tail effects separate.
    const cutTimes = new Set(), blended = new Set();
    for (const lane of byTrack(shots).values()) {
      lane.forEach((c, i) => {
        if (!i || round(c.start) > end(lane[i - 1])) return;
        cutTimes.add(round(c.start));
        if (c.transitionIn?.duration || lane[i - 1].transitionOut?.duration) blended.add(round(c.start));
      });
    }
    Object.assign(meta, { name: short(doc.name), width: doc.width, height: doc.height, fps: doc.fps,
      duration: durationOf(clips), clips: clips.length, media: media.size, markers: timeline.markers?.length || 0,
      shots: shots.length, cuts: cutTimes.size, transitionCuts: blended.size, hardCuts: cutTimes.size - blended.size, unusedMedia: [...media.keys()].filter(id => !used.has(id)).length,
      transitions: clips.reduce((n, c) => n + Number(!!c.transitionIn?.duration) + Number(!!c.transitionOut?.duration), 0) });
    return respond(meta, [...ids].map(track => ({ track, clips: lanes.get(track)?.length || 0, disabled: off.has(track), caption: tracks.get(track) })), args);
  }

  let from = args.from ?? 0, to = args.to ?? Infinity;
  if (mode === 'range' && (args.from === undefined || args.to === undefined)) throw new Error('range requires from and to');
  const time = args.time ?? (usesView ? view.time : undefined);
  if (mode === 'time' || args.time !== undefined) {
    if (!Number.isFinite(time)) throw new Error('Expected time in seconds');
    const radius = mode === 'time' ? 2 : 0;
    from = Math.max(0, round(time - (args.before ?? radius)));
    to = round(time + (args.after ?? radius));
    meta.time = time;
  }
  if (from || Number.isFinite(to)) Object.assign(meta, { from, to: Number.isFinite(to) ? to : undefined });
  const overlaps = (a, b) => (from === to ? a <= from : a < to) && (a === b ? a >= from : b > from);
  const selected = mode === 'selection' ? new Set(view.selected) : null;
  const ids = new Set(args.clipIds);
  if (args.clipId) ids.add(args.clipId);
  const matches = c => (!args.track || args.track === c.track) && (!args.mediaId || args.mediaId === c.mediaId)
    && (!selected || selected.has(c.id)) && (!ids.size || ids.has(c.id));
  const query = args.query?.toLowerCase();
  const contains = (...values) => !query || values.some(v => typeof v === 'string' && v.toLowerCase().includes(query));
  const notes = new Map();
  for (const a of annotations) {
    if (args.role && args.role !== a.role) continue;
    if (mode === 'semantic' && !contains(a.role, a.text, a.status, ...(a.tags || []))) continue;
    const key = `${a.scope}:${a.target ?? ''}`;
    if (!notes.has(key)) notes.set(key, []);
    notes.get(key).push({ noteId: a.id, scope: a.scope, target: a.target, role: a.role, text: short(a.text), tags: a.tags, status: a.status, from: a.from, to: a.to });
  }
  // Media ranges use source seconds. Other review ranges use sequence seconds.
  const findNotes = c => {
    const found = [...(notes.get(`clip:${c.id}`) || []), ...(notes.get(`caption:${c.id}`) || []),
      ...(notes.get(`track:${c.track}`) || []), ...(notes.get(`media:${c.mediaId}`) || [])].filter(a => {
      if (a.from == null) return true;
      const source = a.scope === 'media';
      if (source && Speech.ramped(c)) return false;
      const speed = c.props?.speed > 0 ? c.props.speed : 1;
      const at = t => source ? c.start + (t - (c.in || 0)) / speed : t;
      const start = Math.max(c.start, at(a.from)), finish = Math.min(end(c), at(a.to));
      return start < finish && (mode !== 'semantic' || overlaps(start, finish));
    });
    return found.length ? found : undefined;
  };
  const base = c => ({ id: c.id, kind: c.kind, track: c.track, start: c.start, end: end(c), mediaId: c.mediaId ?? undefined });
  const describe = c => ({ ...base(c), name: short(c.name || media.get(c.mediaId)?.name), in: c.in, speed: c.props?.speed,
    disabled: enabled(c) ? undefined : true, locked: c.locked || undefined, linkGroup: c.linkGroup, compId: c.compId,
    ...(caption(c) ? cue(c) : { text: short(c.props?.text) }), notes: findNotes(c) });
  const rows = [];
  if (mode === 'semantic' && !ids.size && !args.track && !args.mediaId) {
    for (const group of notes.values()) for (const note of group) {
      if (note.scope === 'range' && overlaps(note.from, note.to)) rows.push({ ...note, start: note.from, end: note.to });
      if (note.scope === 'project' && (note.from == null || overlaps(note.from, note.to))) rows.push({ ...note, start: note.from ?? 0 });
      if (note.scope === 'marker') {
        const marker = timeline.markers?.find(m => m.id === note.target || String(m.t) === note.target);
        if (marker && overlaps(marker.t, marker.t)) rows.push({ ...note, start: marker.t });
      }
    }
  }
  if (mode === 'markers') {
    for (const m of timeline.markers || []) if (overlaps(m.t, m.t) && contains(m.label)) {
      const attached = notes.get(`marker:${m.id}`) || notes.get(`marker:${m.t}`);
      if (!args.role || attached) rows.push({ id: m.id, start: m.t, label: short(m.label), color: m.color, notes: attached });
    }
  } else if (mode === 'media') {
    const refs = new Map();
    const collect = (timeline, location) => {
      for (const c of timeline.clips || []) if (c.mediaId && matches(c) && overlaps(c.start, end(c))) {
        if (!refs.has(c.mediaId)) refs.set(c.mediaId, []);
        refs.get(c.mediaId).push({ ...base(c), ...location, in: c.in });
      }
    };
    collect(doc, { sequence: doc.sequence });
    for (const s of doc.sequences || []) if (s.id !== doc.sequence) collect(s, { sequence: s.id });
    for (const c of doc.comps || []) collect(c, { compId: c.id });
    for (const m of media.values()) {
      if (args.mediaId && m.id !== args.mediaId || !contains(m.id, m.name, ...(m.tags || []))) continue;
      const uses = refs.get(m.id) || [];
      const info = { mediaId: m.id, name: short(m.name), kind: m.kind, duration: m.duration, references: uses.length, notes: notes.get(`media:${m.id}`) };
      if (args.role && !info.notes) continue;
      if (!uses.length && !args.track && !ids.size && !from && !Number.isFinite(to)) rows.push(info);
      for (const ref of uses) rows.push({ ...info, ref });
    }
    return respond(meta, rows, args);
  } else if (mode === 'shots') {
    for (const lane of byTrack(clips.filter(c => enabled(c) && picture(c))).values()) {
      const shot = c => c && ({ ...base(c), motion: motion(c), notes: findNotes(c) });
      lane.forEach((c, i) => {
        if (!matches(c) || !overlaps(c.start, end(c)) || args.role && !findNotes(c)) return;
        rows.push({ ...shot(c), previous: shot(lane[i - 1]), next: shot(lane[i + 1]) });
      });
    }
  } else {
    const stems = new Set(clips.filter(c => c.kind === 'audio' && c.linkGroup).map(c => c.linkGroup));
    const cache = new Map();
    const sound = c => enabled(c) && (c.kind === 'audio' || c.kind === 'video' && !stems.has(c.linkGroup))
      && (c.keyframes?.volume?.length ? c.keyframes.volume.some(k => k.v > 0) : c.props?.volume !== 0)
      && media.get(c.mediaId)?.audioChannels !== 0;
    // mediaTimeAt integrates at 120 Hz and scans the speed keys at each step.
    let rampBudget = 2_000_000;
    const previous = new Map(), layers = new Map();
    if (mode === 'dialogue' || mode === 'audio') {
      const audio = clips.filter(sound), duration = durationOf(clips);
      let last;
      for (const c of audio) {
        const roles = findNotes(c)?.map(a => a.role).join(' ') || '';
        const background = /\b(?:bgm|music|ambience|background|sfx)\b|配乐|背景|环境音|音效/i.test(roles);
        const speech = /\b(?:dialogue|speech|voice|narration)\b|对白|旁白|台词/i.test(roles);
        // A bed is a timing hypothesis, not a speaker attribution. Keep its ASR visible.
        const bed = !speech && c.duration >= duration * 0.6 && audio.some(x => x.track !== c.track &&
          x.duration < c.duration / 2 && x.start >= c.start && end(x) <= end(c));
        if (background || bed) layers.set(c, background ? 'background' : 'possibleBackground');
        else {
          previous.set(c, last);
          last = c;
        }
      }
    }
    for (const c of clips) {
      if (!matches(c) || args.role && !findNotes(c)) continue;
      if (mode === 'keyframes') {
        for (const [property, keys] of Object.entries(c.keyframes || {})) for (const k of keys) {
          const start = round(c.start + k.t);
          if (overlaps(start, start) && contains(property)) rows.push({ id: c.id, track: c.track, property, start, t: k.t, value: k.v, ease: k.ease });
        }
        continue;
      }
      if (!overlaps(c.start, end(c))) continue;
      if (mode === 'transitions') {
        for (const side of ['transitionIn', 'transitionOut']) {
          const t = c[side];
          if (!t?.duration || !contains(t.type)) continue;
          const start = side === 'transitionIn' ? c.start : round(end(c) - t.duration);
          const finish = round(start + t.duration);
          if (overlaps(start, finish)) rows.push({ id: c.id, track: c.track, side, type: t.type, start, end: finish });
        }
      } else if (mode === 'semantic') {
        if (enabled(c)) for (const note of findNotes(c) || []) rows.push({ ...base(c), ...note });
      } else if (['time', 'range', 'clips', 'selection'].includes(mode)) {
        if (contains(c.id, c.name, c.props?.text, media.get(c.mediaId)?.name)) {
          const row = describe(c);
          if (mode === 'time') {
            row.position = end(c) <= time ? 'before' : c.start > time ? 'after' : 'active';
            if (row.position === 'active' && ['audio', 'video', 'comp'].includes(c.kind)) {
              const cost = Speech.ramped(c) ? Math.ceil((time - c.start) * 120) * c.keyframes.speed.length : 0;
              if (cost > rampBudget) row.sourceTimeSkipped = 'speed ramp too long';
              else {
                rampBudget -= cost;
                row.sourceTime = round(Edit.mediaTimeAt({ ...c, in: c.in ?? 0 }, time));
              }
            }
          }
          for (const key of ['props', 'keyframes', 'transitionIn', 'transitionOut', 'fx']) if (args.fields?.includes(key)) row[key] = c[key];
          rows.push(row);
        }
      } else if (enabled(c)) {
        if (c.kind === 'text' && contains(c.props?.text)) {
          if (['captions', 'dialogue'].includes(mode) && caption(c)) rows.push({ ...describe(c), event: 'caption' });
          else if (mode === 'dialogue') rows.push({ ...describe(c), event: 'title' });
        }
        if (mode === 'dialogue' && picture(c)) rows.push({ ...describe(c), event: 'picture', motion: motion(c) });
        if (!sound(c) || mode === 'captions') continue;
        if (mode !== 'asr') {
          const prev = previous.get(c);
          rows.push({ ...describe(c), event: 'sound', layer: layers.get(c), previous: prev?.id, gap: prev && round(c.start - end(prev)),
            fadeIn: c.props?.fadeIn, fadeOut: c.props?.fadeOut, volume: c.props?.volume });
        }
        if (mode === 'audio') continue;
        if (Speech.ramped(c)) { meta.skippedRamps = (meta.skippedRamps || 0) + 1; continue; }
        const src = media.get(c.mediaId)?.src;
        if (src && !cache.has(src)) cache.set(src, env.transcript(src));
        const transcript = cache.get(src);
        if (!transcript) { meta.uncached = (meta.uncached || 0) + 1; continue; }
        for (const { w, s, e } of Speech.clipWords(c, transcript.words)) {
          if (overlaps(s, e) && contains(w)) rows.push({ ...base(c), event: 'asr', start: s, end: e, text: short(w), notes: findNotes(c) });
        }
      }
    }
  }
  return respond(meta, rows.sort(chronological), args);
}
