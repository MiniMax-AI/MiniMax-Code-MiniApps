import { randomUUID } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Comp from '../vendor/fablecut/comp.js';
import { compare } from './review-diff.mjs';

const scopes = ['project', 'media', 'clip', 'track', 'caption', 'marker', 'range'];
const statuses = ['note', 'open', 'in_progress', 'resolved', 'verified', 'accepted', 'dismissed', 'reopened'];
const actions = ['list', 'history', 'annotate', 'update', 'compare'];
const integer = { type: 'integer', minimum: 0 };
const version = { anyOf: [{ type: 'integer', minimum: 1 }, { const: 'current' }] };
const seconds = { type: 'number', minimum: 0 };
const string = { type: 'string', minLength: 1 };
const properties = {
  action: { enum: actions }, version, fromVersion: version, toVersion: version,
  offset: integer, limit: { type: 'integer', minimum: 1, maximum: 100 }, detailOffset: integer,
  projectId: string, baseRevision: integer, baseReviewRevision: integer, reviewRevision: integer,
  id: string, scope: { enum: scopes }, target: string, role: string, text: string, from: seconds, to: seconds,
  tags: { type: 'array', items: string, maxItems: 64 }, status: { enum: statuses },
};
export const tool = {
  name: 'cutline_review',
  description: 'List review entries first. For annotate (scope, text) or update (id, changed fields), echo projectId, revision as baseRevision and reviewRevision as baseReviewRevision. Target a media/clip/track ID, caption text clip ID, marker ID or time string, or use range from/to seconds. Use role and tags for script, character, dialogue, intent and constraints. List/history accept version or reviewRevision. Compare fromVersion to toVersion (default current) for edit details, conservative review ranges and preview parameters. Page all arrays together with offset/limit (default 25), follow nextOffset. For oversized rows, concatenate detail chunks using nextDetailOffset as detailOffset at the same offset.',
  inputSchema: { type: 'object', properties, additionalProperties: false },
};

export function changes(fromDoc, toDoc) {
  return compare(fromDoc, toDoc).impact.ranges;
}

function check(env) {
  env.signal?.throwIfAborted();
  env.assertCurrent();
  if (typeof env.projectId !== 'string' || !/^p_[a-z0-9]{4,24}$/.test(env.projectId)) throw new Error('Invalid projectId');
}

// Each committed event is an immutable snapshot of one entry. Only the trusted
// active project ID and server-generated sequence numbers reach file names.
function ledger(env) {
  check(env);
  const dir = join(env.dataDir, `review-${env.projectId}`);
  const info = lstatSync(dir, { throwIfNoEntry: false });
  if (!info) return { dir, events: [] };
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Invalid review directory');
  const count = readdirSync(dir).filter(name => /^\d+\.json$/.test(name)).length;
  const events = [];
  for (let n = 1; n <= count; n++) {
    const file = join(dir, `${n}.json`);
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Invalid review file');
    const entry = JSON.parse(readFileSync(file, 'utf8'));
    if (entry.projectId !== env.projectId || entry.reviewRevision !== n || !entry.id || !Number.isSafeInteger(entry.revision)) {
      throw new Error('Invalid review history');
    }
    events.push(entry);
  }
  return { dir, events };
}

function append(env, dir, entry) {
  try { mkdirSync(dir); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  if (!lstatSync(dir).isDirectory()) throw new Error('Invalid review directory');
  const temp = join(dir, `${randomUUID()}.tmp`);
  writeFileSync(temp, JSON.stringify(entry), { flag: 'wx', mode: 0o600, flush: true });
  try {
    check(env);
    // Publishing by hard link makes the revision claim atomic across processes.
    // A crash can leave an ignored temp file, never a partially written event.
    linkSync(temp, join(dir, `${entry.reviewRevision}.json`));
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('REVIEW_CONFLICT: list and retry');
    throw error;
  } finally { unlinkSync(temp); }
}

function current(entries, doc) {
  const latest = new Map(entries.map(e => [e.id, e]));
  return [...latest.values()].filter(e => ['project', 'media'].includes(e.scope) || e.sequence === (doc.sequence ?? 'main'));
}

export function annotations(env) {
  const { events } = ledger(env);
  return current(events.filter(e => e.revision <= (env.doc.revision ?? 0)), env.doc).map(markTarget(env.doc, env.projectId));
}

function validate(args) {
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(properties, key)) throw new Error(`Unknown review argument ${key}`);
    const spec = properties[key];
    const validString = (s, max) => typeof s === 'string' && s.trim().length > 0 && s.length <= max;
    const valid = spec.enum ? spec.enum.includes(value)
      : spec.type === 'integer' ? Number.isSafeInteger(value) && value >= spec.minimum && value <= (spec.maximum ?? Infinity)
      : spec === version ? value === 'current' || (Number.isSafeInteger(value) && value > 0)
      : spec === seconds ? Number.isFinite(value) && value >= 0
      : spec === string ? validString(value, key === 'text' ? 32000 : 256)
      : Array.isArray(value) && value.length <= 64 && value.every(s => validString(s, 128));
    if (!valid) throw new Error(`Invalid ${key}`);
  }
}

// Target presence belongs to the requested snapshot, not the immutable event.
// Index each referenced sequence once, including when history spans sequences.
function markTarget(doc, projectId) {
  const sequences = new Map(), media = new Set((doc.media || []).map(m => m.id));
  function exists({ scope, target, sequence }) {
    if (scope === 'project') return !target || target === projectId;
    if (scope === 'media') return media.has(target);
    if (scope === 'range') return !target;
    if (!sequences.has(sequence)) {
      const view = sequence === (doc.sequence ?? 'main') ? doc : doc.sequences?.find(s => s.id === sequence);
      if (!view) return false;
      const clips = view.clips ?? [];
      sequences.set(sequence, {
        clips: new Map(clips.map(c => [c.id, c])), list: clips,
        tracks: new Set([...(view.tracks || []).map(t => t.id), ...clips.map(c => c.track)]),
        markers: new Set((view.markers || []).flatMap(m => [m.id, String(m.t)])),
      });
    }
    const refs = sequences.get(sequence);
    if (!target) return false;
    if (scope === 'track') return refs.tracks.has(target);
    if (scope === 'marker') return refs.markers.has(target);
    if (!refs.clips.has(target)) refs.nested ??= new Map(Comp.flatten(doc, refs.list).map(c => [c.id, c]));
    const clip = refs.clips.get(target) ?? refs.nested?.get(target);
    return clip && (scope === 'clip' || clip.kind === 'text');
  }
  return entry => exists(entry) ? entry : { ...entry, missingTarget: true };
}

const response = structured => ({ text: JSON.stringify(structured), structured });

// Use one cursor for parallel arrays. A range and its preview pair always land
// on the same page. Don't let one huge keyframe array or script defeat limit.
function page(args, meta, total, slice) {
  const { offset = 0, limit = 25, detailOffset = 0 } = args;
  let count = Math.min(limit, Math.max(0, total - offset));
  const header = { ...meta, total, offset };
  for (;;) {
    const next = offset + count;
    const rows = slice(offset, next);
    const result = response({ ...header, ...rows, ...(next < total && { nextOffset: next }) });
    if (Buffer.byteLength(result.text) <= 24000) {
      if (detailOffset) throw new Error('Unexpected detailOffset');
      return result;
    }
    if (count > 1) {
      count = Math.floor(count / 2);
      continue;
    }
    // Keep the full row retrievable even when its serialized data exceeds a
    // page. Split by UTF-16 offset so callers can concatenate before parsing.
    const json = JSON.stringify(rows);
    if (detailOffset >= json.length) throw new Error('Invalid detailOffset');
    const detail = json.slice(detailOffset, detailOffset + 4000);
    const cursor = detailOffset + detail.length;
    const row = rows.entries?.[0] ?? rows.edits?.[0];
    const summary = { id: row?.id?.slice(0, 256), scope: row?.scope, status: row?.status,
      missingTarget: row?.missingTarget, action: row?.action, truncated: true };
    const key = rows.entries ? 'entries' : 'edits';
    const chunk = { ...header, [key]: row ? [summary] : [], detailOffset, detail,
      ...(cursor < json.length && { nextDetailOffset: cursor }), ...(next < total && { nextOffset: next }) };
    const withPeers = response({ ...rows, ...chunk });
    if (Buffer.byteLength(withPeers.text) <= 24000) return withPeers;
    return response({ ...chunk, fieldsInDetail: Object.keys(rows).filter(k => k !== key) });
  }
}

export async function run(args, env) {
  validate(args);
  const { action = 'list', fromVersion, toVersion = 'current' } = args;
  const { doc, projectId } = env;
  const revision = doc.revision ?? 0;
  if (args.projectId !== undefined && args.projectId !== projectId) throw new Error('PROJECT_CHANGED');
  const load = v => v === 'current' ? doc : env.loadVersion(v);
  if (action === 'compare') {
    check(env);
    if (!fromVersion) throw new Error('compare requires fromVersion');
    const a = load(fromVersion), b = load(toVersion);
    const diff = compare(a, b);
    const preview = (snapshot, version) => {
      const end = snapshot.clips.reduce((n, c) => Math.max(n, c.start + c.duration), 0);
      return ({ from, to }) => from >= end ? null : {
        version, mode: 'sheet', strategy: 'uniform', from, to: Math.min(to, end),
      };
    };
    const before = preview(a, fromVersion), after = preview(b, toVersion);
    const { edits, tracks, mediaIds, impact, acceptance } = diff;
    const totals = { edits: edits.length, tracks: tracks.length, mediaIds: mediaIds.length,
      ranges: impact.ranges.length, audio: impact.audio.length, video: impact.video.length };
    const total = Math.max(...Object.values(totals), ...Object.values(acceptance.reusable).map(rows => rows.length));
    check(env);
    return page(args, { projectId, revision, fromVersion, toVersion, fromRevision: a.revision ?? 0,
      toRevision: b.revision ?? 0, totals }, total, (start, stop) => {
      const ranges = group => Object.fromEntries(Object.entries(group).map(([k, rows]) => [k, rows.slice(start, stop)]));
      const invalidated = ranges(impact);
      return { edits: edits.slice(start, stop), tracks: tracks.slice(start, stop), mediaIds: mediaIds.slice(start, stop),
        impact: invalidated, acceptance: { invalidated, reusable: ranges(acceptance.reusable) },
        previews: invalidated.ranges.map(range => ({ before: before(range), after: after(range) })) };
    });
  }
  const { dir, events } = ledger(env);
  const reviewRevision = events.length;
  if (action === 'list' || action === 'history') {
    const version = args.version ?? 'current';
    const view = load(version);
    const at = args.reviewRevision ?? reviewRevision;
    if (at > reviewRevision) throw new Error('Unknown reviewRevision');
    const past = events.slice(0, at).filter(e => e.revision <= (view.revision ?? 0));
    const entries = (action === 'history' ? past : current(past, view)).filter(e =>
      ['id', 'scope', 'target', 'role', 'status'].every(k => args[k] === undefined || e[k] === args[k]));
    check(env);
    const mark = markTarget(view, projectId);
    return page(args, { projectId, revision: view.revision ?? 0, version, reviewRevision: at }, entries.length,
      (start, stop) => ({ entries: entries.slice(start, stop).map(mark) }));
  }
  if (args.version !== undefined || args.reviewRevision !== undefined || args.fromVersion !== undefined || args.toVersion !== undefined) {
    throw new Error('Review writes require the current project');
  }
  if (args.projectId !== projectId || args.baseRevision !== revision) throw new Error('PROJECT_CHANGED: list and retry');
  if (args.baseReviewRevision !== reviewRevision) throw new Error('REVIEW_CONFLICT: list and retry');
  let entry;
  if (action === 'annotate') {
    if (args.id || !args.scope || !args.text) throw new Error('annotate requires scope and text, id is generated');
    entry = { id: randomUUID(), projectId, scope: args.scope, target: args.target,
      sequence: doc.sequence ?? 'main', status: 'note', role: 'comment', tags: [] };
  } else {
    entry = current(events, doc).find(e => e.id === args.id);
    if (!entry) throw new Error('Unknown review id');
    if (args.scope || args.target) throw new Error('Review target is immutable');
  }
  const patch = Object.fromEntries(['text', 'role', 'status', 'tags', 'from', 'to'].filter(k => k in args).map(k => [k, args[k]]));
  if (!Object.keys(patch).length) throw new Error('Missing review changes');
  entry = { ...entry, ...patch, revision, reviewRevision: reviewRevision + 1, updatedAt: new Date().toISOString() };
  const { from, to, scope } = entry;
  if (from !== undefined || to !== undefined || scope === 'range') {
    if (!(Number.isFinite(from) && Number.isFinite(to) && from < to)) throw new Error('Expected from < to in seconds');
  }
  const marked = markTarget(doc, projectId)(entry);
  if (action === 'annotate' && marked.missingTarget) throw new Error('Invalid target for review scope');
  append(env, dir, entry);
  const ack = Buffer.byteLength(JSON.stringify(marked)) <= 23000 ? marked : {
    id: marked.id, scope, status: marked.status, missingTarget: marked.missingTarget, truncated: true,
  };
  return response({ projectId, revision, reviewRevision: entry.reviewRevision, entry: ack });
}
