import { isDeepStrictEqual as same } from 'node:util';
import Comp from '../vendor/fablecut/comp.js';

const index = rows => new Map((rows || []).map(row => [row.id, row]));
const keys = (a, b) => new Set([...a.keys(), ...b.keys()]);
const unique = values => [...new Set(values.filter(Boolean))];
const duration = doc => (doc.clips || []).reduce((end, c) => Math.max(end, c.start + c.duration), 0);
const span = c => ({ from: c.start, to: c.start + c.duration });

function fields(a, b, prefix = '') {
  if (same(a, b)) return [];
  const record = x => x && typeof x === 'object' && !Array.isArray(x);
  if (record(a) && record(b)) {
    return unique([...Object.keys(a), ...Object.keys(b)]).flatMap(k =>
      fields(a[k], b[k], prefix ? `${prefix}.${k}` : k));
  }
  return [{ field: prefix, before: a ?? null, after: b ?? null }];
}

function merge(ranges) {
  const result = [];
  for (const { from, to } of ranges.sort((a, b) => a.from - b.from)) {
    if (to <= from) continue;
    const last = result.at(-1);
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else result.push({ from, to });
  }
  return result;
}

function complement(ranges, end) {
  const result = [];
  let cursor = 0;
  for (const { from, to } of ranges) {
    if (cursor < Math.min(end, from)) result.push({ from: cursor, to: Math.min(end, from) });
    cursor = to;
  }
  if (cursor < end) result.push({ from: cursor, to: end });
  return result;
}

// Match instances by the same qualified IDs the renderer uses. Trimmed children
// outside their parent's source window don't contribute to review ranges.
function timeline(doc) {
  const disabled = new Set(doc.disabledTracks || []);
  const renders = c => !disabled.has(c.track) && !c.disabled;
  const clips = (doc.clips || []).map(c => ({ ...c, _on: renders(c) }));
  const nested = Comp.flatten(doc, clips, { renders });
  // The editor routes virtual audio clips through the root A-track with this ID.
  for (const c of nested) if (c.kind === 'audio' && disabled.has(c.track)) c._on = false;
  return index([...clips, ...nested]);
}

// Feedback and automated decay have no reliable cutoff at a clip boundary.
// Follow the same track → optional submix → master path in each snapshot.
function audioSpan(doc, end) {
  const tracks = index(doc.tracks), buses = index(doc.buses);
  const tail = node => node?.fx?.some(f => f.on !== false && ['delay', 'reverb'].includes(f.type));
  return c => {
    const track = tracks.get(c.track);
    return [c, track, buses.get(track?.out), doc.master].some(tail) ? { from: c.start, to: end } : span(c);
  };
}

function describe(c) {
  if (!c) return null;
  return { ...span(c), track: c.track, mediaId: c.mediaId, compId: c.compId, kind: c.kind };
}

export function compare(a, b) {
  const before = timeline(a), after = timeline(b);
  const edits = [], audio = [], video = [];
  const endA = duration(a), endB = duration(b), end = Math.max(endA, endB);
  const full = { from: 0, to: end };
  const media = new Set(), comps = new Set(), tracks = new Set();
  const affected = new Set();
  const collect = (scope, left, right, changed, project = x => x) => {
    const old = index(left), next = index(right);
    for (const id of keys(old, next)) {
      const x = old.get(id), y = next.get(id);
      if (same(x, y)) continue;
      const differences = fields(x && project(x), y && project(y));
      if (!differences.length) continue;
      changed.add(id);
      edits.push({ scope, id, action: !x ? 'added' : !y ? 'removed' : 'changed', fields: differences });
    }
  };
  collect('media', a.media, b.media, media);
  collect('track', a.tracks, b.tracks, tracks);
  collect('comp', a.comps, b.comps, comps, ({ clips, ...rest }) => rest);
  // Also expose edits in unused or fully trimmed compositions, in source time.
  const oldComps = index(a.comps), newComps = index(b.comps);
  for (const id of keys(oldComps, newComps)) {
    const x = oldComps.get(id)?.clips ?? [], y = newComps.get(id)?.clips ?? [];
    if (same(x, y)) continue;
    const left = index(x), right = index(y);
    const details = [...keys(left, right)].flatMap(key => fields(left.get(key), right.get(key), `clips.${key}`));
    if (!details.length) details.push(...fields(x.map(c => c.id), y.map(c => c.id), 'order'));
    edits.push({ scope: 'comp', id, fields: details });
  }
  const settings = ({ revision, clips, media, tracks, comps, ...rest }) => rest;
  const global = fields(settings(a), settings(b));
  if (global.length) edits.push({ scope: 'project', fields: global });
  for (const { field } of global) {
    const root = field.split('.')[0];
    if (['name', 'markers', 'folders', 'collections', 'lockedTracks', 'untargetedTracks', 'sequences', 'disabledTracks'].includes(root)) continue;
    if (!['width', 'height', 'background'].includes(root)) audio.push(full);
    if (!['master', 'buses', 'panSchema'].includes(root)) video.push(full);
  }
  if (endA !== endB) {
    const tail = { from: Math.min(endA, endB), to: end };
    video.push(tail);
    audio.push(tail);
  }
  const order = (rows, other) => (rows || []).map(c => c.id).filter(id => other.has(id));
  if (!same(order(a.tracks, index(b.tracks)), order(b.tracks, index(a.tracks)))) {
    edits.push({ scope: 'track', fields: fields(a.tracks.map(t => t.id), b.tracks.map(t => t.id), 'order') });
    video.push(full);
  }
  const ids = keys(before, after);
  const oldOrder = order([...before.values()], after), newOrder = order([...after.values()], before);
  const reordered = new Set(oldOrder.filter((id, i) => newOrder[i] !== id));
  const pictureOnly = new Set(), soundOnly = new Set();
  for (const id of ids) {
    const x = before.get(id), y = after.get(id);
    const pair = [x, y].filter(Boolean);
    const mediaIds = unique(pair.map(c => c.mediaId));
    const trackIds = unique(pair.map(c => c.track));
    const reasons = [];
    if (mediaIds.some(m => media.has(m))) reasons.push('media');
    if (pair.some(c => c.compId && comps.has(c.compId))) reasons.push('comp');
    if (pair.some(c => (!c._comp || c.kind === 'audio') && tracks.has(c.track))) reasons.push('track');
    if (reordered.has(id)) reasons.push('order');
    const differences = fields(x, y);
    if (!differences.length && !reasons.length) continue;
    if (!reasons.length) {
      if (differences.every(f => /^(props|keyframes)\.(x|y|rotation|scale|opacity|blend|crop|fit|anchorX|anchorY)$/.test(f.field))) pictureOnly.add(id);
      if (differences.every(f => /^(props|keyframes)\.(volume|pan|mute|gain)$/.test(f.field))) soundOnly.add(id);
    }
    affected.add(id);
    edits.push({ scope: 'clip', id, action: !x ? 'added' : !y ? 'removed' : 'changed',
      before: describe(x), after: describe(y), tracks: trackIds, mediaIds, reasons, fields: differences });
  }
  // A transform on a null/parent can affect children beyond its own time span.
  for (const [instances, soundSpan] of [[before, audioSpan(a, endA)], [after, audioSpan(b, endB)]]) {
    const children = new Map();
    for (const c of instances.values()) if (c.parent) {
      if (!children.has(c.parent)) children.set(c.parent, []);
      children.get(c.parent).push(c.id);
    }
    for (const id of affected) for (const child of children.get(id) || []) affected.add(child);
    for (const id of affected) {
      const c = instances.get(id);
      if (!c?._on) continue;
      if (c.kind !== 'audio' && !soundOnly.has(id)) video.push(span(c));
      if (['audio', 'comp', 'video'].includes(c.kind) && !pictureOnly.has(id)) audio.push(soundSpan(c));
    }
  }
  const ranges = merge([...video, ...audio]);
  const impact = { video: merge(video), audio: merge(audio), ranges };
  const common = Math.min(endA, endB);
  const reusable = Object.fromEntries(Object.entries(impact).map(([k, v]) => [k, complement(v, common)]));
  const clipEdits = edits.filter(e => e.scope === 'clip');
  return { edits, tracks: unique([...tracks, ...clipEdits.flatMap(e => e.tracks)]),
    mediaIds: unique([...media, ...clipEdits.flatMap(e => e.mediaIds)]),
    impact, acceptance: { invalidated: impact, reusable } };
}
