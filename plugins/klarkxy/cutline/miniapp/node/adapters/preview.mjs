import fs from 'node:fs';
import path from 'node:path';
import { execFile, fork } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import Comp from '../vendor/fablecut/comp.js';
import { childEnvironment } from '../export/runner.mjs';
import { newJobId, readJob, writeJob } from '../export/job-state.mjs';

const modes = ['frame', 'sheet', 'video', 'audio'];
const strategies = ['shots', 'uniform', 'cuts', 'captions', 'markers', 'changes', 'custom'];
const seconds = { type: 'number', minimum: 0 };
const version = { type: ['string', 'integer'] };
const actions = ['render', 'prepare', 'status', 'cancel'];
export const tool = {
  name: 'cutline_preview',
  description: 'Preview a read-only timeline snapshot. frame or sheet returns a composited JPEG and clip/transition map. video (MP4) and audio (WAV) use the editor mix, up to 60 seconds (default 10). Times are seconds, to is exclusive. Set tracks to isolate lanes, captions:false to hide caption lanes and mix:false for silent video or mix:{A1:-6} for track faders in dB. For changes supply fromVersion, optionally toVersion. Use action:prepare to start asynchronously, then status or cancel with jobId.',
  inputSchema: {
    type: 'object', additionalProperties: false,
    properties: {
      action: { type: 'string', enum: actions }, jobId: { type: 'string' },
      mode: { type: 'string', enum: modes }, strategy: { type: 'string', enum: strategies },
      time: seconds, times: { type: 'array', items: seconds, minItems: 1, maxItems: 24 }, from: seconds, to: seconds,
      count: { type: 'integer', minimum: 1, maximum: 24 }, width: { type: 'integer', minimum: 128, maximum: 1920 },
      tracks: { type: 'array', minItems: 1, items: { type: 'string' } }, captions: { type: 'boolean' },
      vision: { type: 'boolean', description: 'Local subject, composition and motion cues for frames or sheets.' },
      mix: { oneOf: [{ type: 'boolean' }, { type: 'object', additionalProperties: { type: 'number', minimum: -60, maximum: 12 } }] },
      version, fromVersion: version, toVersion: version,
    },
  },
};

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function select(items, count) {
  if (items.length <= count) return items;
  return Array.from({ length: count }, (_, i) => items[Math.floor((i + 0.5) * items.length / count)]);
}

function isCaption(clip, tracks) {
  return clip.kind === 'text' && (clip.props?.caption === true || tracks.includes(clip.track));
}

function samples(args, env, original, doc, captionTracks, { mode, from, to, strategy }) {
  const count = args.count ?? 12;
  check(Number.isInteger(count) && count > 0 && count <= 24, 'count must be 1–24');
  const step = 1 / (doc.fps || 30);
  const clips = doc.clips.filter(c => !c.disabled && !doc.disabledTracks.includes(c.track) && c.kind !== 'audio')
    .sort((a, b) => a.start - b.start);
  const shots = clips.filter(c => ['video', 'image', 'comp', 'svg'].includes(c.kind));
  const inside = t => Number.isFinite(t) && t >= from && t < to;
  const midpoint = (a, b) => (Math.max(a, from) + Math.min(b, to)) / 2;
  const centers = list => list.filter(c => c.start < to && c.start + c.duration > from)
    .map(c => ({ time: midpoint(c.start, c.start + c.duration) }));
  let points;
  if (mode === 'frame') points = [{ time: args.time ?? from }];
  else if (strategy === 'custom') {
    check(Array.isArray(args.times) && args.times.length > 0 && args.times.length <= 24, 'custom needs 1–24 times');
    points = args.times.map(time => ({ time }));
  } else if (strategy === 'uniform') {
    points = Array.from({ length: count }, (_, i) => ({ time: from + (i + 0.5) * (to - from) / count }));
  } else if (strategy === 'cuts') {
    check(count >= 2, 'cuts needs at least two frames');
    const ends = new Map(), boundaries = new Set();
    for (const c of shots) {
      const end = ends.get(c.track) ?? 0;
      if (end < c.start - 1e-8) boundaries.add(end);
      boundaries.add(c.start);
      ends.set(c.track, Math.max(end, c.start + c.duration));
    }
    for (const end of ends.values()) boundaries.add(end);
    const cuts = [...boundaries].filter(t => t > from && t < to - 1e-8).sort((a, b) => a - b);
    points = select(cuts, Math.floor(count / 2)).flatMap(cut => [
      { time: Math.max(from, cut - step), cut, side: 'before' }, { time: cut, cut, side: 'after' },
    ]);
  } else if (strategy === 'markers') {
    points = (doc.markers ?? []).filter(m => inside(m.t)).map(m => ({ time: m.t, marker: m.label ?? '' }));
  } else if (strategy === 'changes') {
    check(args.fromVersion != null, 'changes needs fromVersion');
    points = env.changes(env.loadVersion(args.fromVersion), original).filter(r => r.from < to && r.to > from)
      .map(r => ({ time: midpoint(r.from, r.to), change: r }));
  } else if (strategy === 'captions') points = centers(clips.filter(c => isCaption(c, captionTracks)));
  else points = centers(shots.length ? shots : clips);
  check(points.length, `No ${strategy} samples in this range`);
  return select(points, strategy === 'custom' ? 24 : count).map(point => {
    const t = point.time;
    check(inside(t), 'Sample time outside the preview range');
    const visible = clips.filter(c => t >= c.start && t < c.start + c.duration);
    const transitions = [];
    for (const c of visible) {
      for (const edge of ['transitionIn', 'transitionOut']) {
        const tr = c[edge];
        if (!(tr?.duration > 0)) continue;
        const start = edge === 'transitionIn' ? c.start : c.start + c.duration - tr.duration;
        if (t >= start && t < start + tr.duration) transitions.push({ clipId: c.id, edge, type: tr.type, start, duration: tr.duration });
      }
    }
    const ms = Math.round(t * 1000);
    const timecode = [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
      .map(n => String(n).padStart(2, '0')).join(':') + '.' + String(ms % 1000).padStart(3, '0');
    return { ...point, timecode, clipIds: visible.map(c => c.id), transitions };
  });
}

// Keep original clip times and handles so seeks, transitions, keyframes and
// audio envelopes remain relative to the same timeline as a full export.
function trimSnapshot(doc, { mode, frames, from, to }, mix) {
  const audio = !frames && mix !== false;
  const visual = mode !== 'audio';
  const needed = c => {
    if (c.kind === 'audio' && (!audio || doc.disabledTracks.includes(c.track))) return false;
    if (!visual && !['comp', 'video', 'audio'].includes(c.kind)) return false;
    const end = c.start + c.duration;
    return frames ? frames.some(f => f.time >= c.start && f.time < end) : c.start < to && end > from;
  };
  const media = new Set();
  function retain(clips, keep) {
    const byId = new Map(clips.map(c => [c.id, c]));
    const parents = new Set();
    for (const c of clips) {
      if (!keep.has(c.id)) continue;
      if (c.mediaId) media.add(c.mediaId);
      let parent = byId.get(c.parent);
      while (parent && !parents.has(parent.id)) {
        parents.add(parent.id);
        parent = byId.get(parent.parent);
      }
    }
    return clips.filter(c => keep.has(c.id) || parents.has(c.id)).map(c => keep.has(c.id) ? c :
      { ...c, kind: 'null', mediaId: null, disabled: true });
  }
  const selected = doc.clips.filter(c => !c.disabled && !doc.disabledTracks.includes(c.track) && needed(c));
  const instances = new Map(), used = new Map();
  function instance(c) {
    if (c.kind !== 'comp') return;
    if (!used.has(c.compId)) used.set(c.compId, new Set());
    instances.set(c.id, used.get(c.compId));
  }
  selected.forEach(instance);
  // flatten accounts for every instance's in-point, clipping and nested track switches.
  for (const c of Comp.flatten(doc, selected)) {
    if (!c._on || !needed(c)) continue;
    instances.get(c._comp)?.add(c._src);
    instance(c);
  }
  doc.clips = retain(doc.clips, new Set(selected.map(c => c.id)));
  doc.comps = (doc.comps ?? []).filter(c => used.has(c.id));
  for (const comp of doc.comps) comp.clips = retain(comp.clips, used.get(comp.id));
  doc.media = (doc.media ?? []).filter(m => media.has(m.id));
  delete doc.sequences;
  delete doc.sequence;
  // The export window is clamped to project duration, even when the isolated
  // lanes end early or the request falls entirely inside a gap.
  if (!doc.clips.length || (mode === 'video' && !doc.clips.some(c => c.start + c.duration >= to))) {
    let id = 'preview_span';
    while (doc.clips.some(c => c.id === id)) id += '_';
    doc.clips.push({ id, kind: 'null', track: 'V1', start: 0, duration: to, disabled: true });
  }
}

export function snapshot(args, env) {
  const mode = args.mode ?? (args.strategy || args.times ? 'sheet' : 'frame');
  const strategy = args.strategy ?? (args.times ? 'custom' : 'shots');
  check(modes.includes(mode) && strategies.includes(strategy), 'Unknown mode or strategy');
  const target = args.version ?? args.toVersion;
  check(args.toVersion == null || args.version == null || args.version === args.toVersion, 'Conflicting target versions');
  const original = target == null ? env.doc : env.loadVersion(target);
  const doc = structuredClone(original);
  const end = doc.clips.reduce((n, c) => Math.max(n, c.start + c.duration), 0);
  const media = mode === 'video' || mode === 'audio';
  const from = args.from ?? 0, to = args.to ?? (media ? Math.min(from + 10, end) : end);
  check(Number.isFinite(from) && Number.isFinite(to) && from >= 0 && from < to && to <= end + 1e-8, 'Invalid preview range');
  check(!media || to - from <= 60, 'Preview length exceeds 60 seconds');
  const width = args.width ?? (mode === 'sheet' ? 320 : 960);
  check(Number.isInteger(width) && width >= 128 && width <= 1920, 'width must be 128–1920');
  const captionTracks = (env.legacyCaptionTracks ?? env.captionTracks)(doc);
  const ids = new Set([...doc.clips.map(c => c.track), ...(doc.tracks ?? []).map(t => t.id)]);
  check(args.tracks === undefined || (Array.isArray(args.tracks) && args.tracks.length && args.tracks.every(id => ids.has(id))), 'Unknown or empty tracks');
  check(args.captions === undefined || typeof args.captions === 'boolean', 'captions must be boolean');
  doc.disabledTracks = [...ids].filter(id => args.tracks ? !args.tracks.includes(id) : doc.disabledTracks?.includes(id));
  if (args.captions === false) {
    for (const timeline of [doc, ...(doc.comps ?? [])]) {
      const legacy = timeline === doc ? captionTracks : (env.legacyCaptionTracks ?? env.captionTracks)(timeline);
      for (const clip of timeline.clips ?? []) if (isCaption(clip, legacy)) clip.disabled = true;
    }
  }
  const mix = args.mix ?? true;
  check(typeof mix === 'boolean' || (typeof mix === 'object' && !Array.isArray(mix)), 'Invalid mix');
  check(mode !== 'audio' || mix !== false, 'Audio preview requires a mix');
  if (typeof mix === 'object') {
    doc.tracks ??= [...ids].map(id => ({ id, kind: id.startsWith('A') ? 'audio' : 'video' }));
    for (const [id, gain] of Object.entries(mix)) {
      const track = doc.tracks.find(t => t.id === id && t.kind === 'audio');
      check(track && Number.isFinite(gain) && gain >= -60 && gain <= 12, `Invalid audio fader ${id}`);
      track.gain = gain;
    }
  }
  doc.inPoint = from;
  doc.outPoint = to;
  const preview = { mode, from, to, width, version: target ?? null, revision: doc.revision, projectId: env.projectId };
  if (args.vision !== undefined) {
    check(typeof args.vision === 'boolean' && (!media || !args.vision), 'vision requires a frame or sheet');
    preview.vision = args.vision;
  }
  if (mode === 'sheet') preview.strategy = strategy;
  if (!media) preview.frames = samples(args, env, original, doc, captionTracks, preview);
  trimSnapshot(doc, preview, mix);
  const ratio = doc.exportFrame ? doc.exportFrame.h / doc.exportFrame.w : doc.height / doc.width;
  const w = Math.floor(Math.min(width, 3840 / ratio) / 2) * 2;
  const delivery = mode === 'video' ? { preset: 'custom', width: w, height: Math.round(w * ratio / 2) * 2,
    container: 'mp4', video: { codec: 'h264', speed: 'fast', crf: 24 }, audio: { codec: mix ? 'aac' : 'none' } } : null;
  return { doc, preview, delivery };
}

const active = new Map();
const outputNames = { frame: 'preview.jpg', sheet: 'preview.jpg', audio: 'preview.wav', video: 'preview.mp4' };

// Only descend through real directories. Reject junctions, file links and hard links,
// including in a job left by an earlier process. A persisted path is never authority.
function checked(base, relative, file = false) {
  let dir = fs.realpathSync(base);
  const parts = relative.split('/');
  for (const [i, part] of parts.entries()) {
    check(part && part !== '.' && part !== '..' && !/[\\:]/.test(part), 'Invalid preview path');
    const entry = path.join(dir, part);
    const stat = fs.lstatSync(entry);
    const valid = file && i === parts.length - 1 ? stat.isFile() && stat.nlink === 1 : stat.isDirectory();
    check(valid && !stat.isSymbolicLink() && fs.realpathSync(entry) === entry, 'Unsafe preview path');
    dir = entry;
  }
  return dir;
}

export function resolvePreview(dataDir, jobId, projectId, revision) {
  check(typeof jobId === 'string' && /^job_[0-9a-f]{16}$/.test(jobId), 'Invalid preview jobId');
  const meta = checked(dataDir, `previews/${jobId}/job.json`, true);
  const job = readJob(path.dirname(meta));
  check(job?.jobId === jobId && job.status === 'succeeded' && job.projectId === projectId && job.revision === revision &&
    ['audio', 'video'].includes(job.mode) && Number.isFinite(job.from) && Number.isFinite(job.to) && job.from < job.to,
    'Expected a completed audio or video preview of the current project revision');
  return { ...job, path: checked(dataDir, `previews/${jobId}/${outputNames[job.mode]}`, true) };
}

function response(state, dataDir) {
  delete state.path;
  let content;
  if (state.status === 'succeeded') {
    check(modes.includes(state.mode), 'Invalid preview mode');
    state.path = checked(dataDir, `previews/${state.jobId}/${outputNames[state.mode]}`, true);
    if (state.mode === 'frame' || state.mode === 'sheet') {
      const fd = fs.openSync(state.path, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      try {
        const stat = fs.fstatSync(fd);
        check(stat.isFile() && stat.nlink === 1 && stat.size <= 24 * 1024 * 1024, 'Unsafe preview image');
        content = [{ type: 'image', mimeType: 'image/jpeg', data: fs.readFileSync(fd, 'base64') }];
      } finally { fs.closeSync(fd); }
    }
  }
  return { text: JSON.stringify(state), structured: state, content };
}

async function removeWork(dataDir, folder, until) {
  for (let delay = 15; ; delay = Math.min(delay * 2, 100)) {
    const dir = checked(dataDir, folder);
    try {
      await fs.promises.rm(path.join(dir, 'work'), { recursive: true, force: true });
      return;
    } catch (error) {
      if (!['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(error.code) || Date.now() + delay >= until()) {
        throw new Error(`Preview cleanup failed (${error.code ?? error.message}, ${error.path ? path.relative(dir, error.path) : 'work'})`);
      }
      await sleep(delay);
    }
  }
}

// Only target a currently owned child, never a pid from a persisted job.
function terminateWorker(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform !== 'win32') {
    child.kill('SIGKILL');
    return;
  }
  const root = process.env.SystemRoot || process.env.WINDIR;
  if (!root || !path.isAbsolute(root)) {
    child.kill('SIGKILL');
    return;
  }
  const taskkill = path.join(root, 'System32', 'taskkill.exe');
  execFile(taskkill, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 400, env: childEnvironment() }, error => {
    if (error && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
}

export async function disposePreviews(dataDir) {
  const jobs = [...active.values()].filter(j => j.dataDir === dataDir);
  for (const job of jobs) job.cancel();
  await Promise.all(jobs.map(j => j.done));
}

export async function run(args, env) {
  const { dataDir, pluginRoot, signal } = env;
  const action = args.action ?? 'render';
  check(actions.includes(action), 'Invalid preview action');
  const existing = action === 'status' || action === 'cancel';
  const jobId = existing ? args.jobId : newJobId();
  check(typeof jobId === 'string' && /^job_[0-9a-f]{16}$/.test(jobId), 'Invalid preview jobId');
  const folder = `previews/${jobId}`;
  const dir = path.join(dataDir, 'previews', jobId), work = path.join(dir, 'work');
  function workerState() {
    if (!fs.existsSync(path.join(work, 'job.json'))) return null;
    checked(dataDir, `${folder}/work/job.json`, true);
    return readJob(work);
  }
  if (existing) {
    const job = active.get(dir);
    if (job) {
      check(job.state.projectId === env.projectId, 'Unknown preview job');
      if (action === 'cancel') { job.cancel(); return response(await job.done, dataDir); }
      return response({ ...job.state }, dataDir);
    }
    checked(dataDir, `${folder}/job.json`, true);
    const state = readJob(dir);
    check(state?.jobId === jobId && state.projectId === env.projectId, 'Unknown preview job');
    if (state.status === 'running') state.status = 'interrupted';
    if (action === 'cancel' && state.cleanupError) {
      const until = Date.now() + 1500;
      await removeWork(dataDir, folder, () => until);
      delete state.cleanupError;
      writeJob(dir, state);
    }
    return response(state, dataDir);
  }
  signal?.throwIfAborted();
  env.assertCurrent();
  check(![...active.values()].some(j => j.dataDir === dataDir), 'A preview is already running');
  const input = snapshot(args, env);
  const state = { jobId, ...input.preview, status: 'running', progress: 0 };
  fs.mkdirSync(path.join(dataDir, 'previews'), { recursive: true });
  checked(dataDir, 'previews');
  fs.mkdirSync(dir);
  checked(dataDir, folder);
  writeJob(dir, state);
  const childEnv = childEnvironment();
  if (process.env.FABLECUT_CHROME) childEnv.FABLECUT_CHROME = process.env.FABLECUT_CHROME;
  const child = fork(new URL('../export/preview-worker.mjs', import.meta.url), ['--job', work, '--timeout-seconds', '180'], {
    env: childEnv, execPath: process.versions.electron ? 'node' : process.execPath, execArgv: [], windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  let cancelled = false, timer, failure, cleanupUntil = Infinity;
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    cleanupUntil = Date.now() + 1850;
    if (child.connected) child.disconnect();
    timer = setTimeout(() => terminateWorker(child), 850);
  };
  const deadline = setTimeout(cancel, 210_000);
  const done = new Promise(resolve => {
    child.on('error', error => {
      failure = error.message;
      if (!child.pid) resolve(-1);
    });
    child.on('message', message => {
      if (message.error) failure = message.error;
      if (Number.isFinite(message.progress)) state.progress = message.progress;
      if (state.vision && Array.isArray(message.analysis)) state.analysis = message.analysis;
    });
    // IPC may have been disconnected by cancel before Node delivers close.
    child.once('exit', resolve);
  }).then(async code => {
    clearTimeout(timer);
    cleanupUntil = Math.min(cleanupUntil, Date.now() + 1800);
    checked(dataDir, folder);
    const result = { ...state };
    try {
      if (cancelled) result.status = 'cancelled';
      else {
        const job = workerState();
        check(code === 0 && job?.status === 'succeeded', failure || job?.error || `Preview worker exited (${code})`);
        env.assertCurrent();
        const file = outputNames[state.mode];
        const source = state.mode === 'video' ? `exports/${path.basename(job.outputs[0].file)}` : file;
        fs.renameSync(checked(dataDir, `${folder}/work/${source}`, true), path.join(dir, file));
        result.status = 'succeeded';
        result.progress = 1;
        result.warnings = job.warnings ?? [];
      }
    } catch (error) {
      result.status = 'failed';
      result.error = error.message;
    }
    try {
      await removeWork(dataDir, folder, () => cleanupUntil);
    } catch (error) {
      checked(dataDir, folder);
      writeJob(dir, { ...result, cleanupError: error.message });
      throw error;
    }
    writeJob(dir, result);
    return result;
  }).finally(() => {
    clearTimeout(timer);
    clearTimeout(deadline);
    signal?.removeEventListener('abort', cancel);
    active.delete(dir);
  });
  active.set(dir, { dataDir, state, done, cancel });
  signal?.addEventListener('abort', cancel, { once: true });
  child.send({ ...input, dataDir, pluginRoot }, error => { if (error) failure = error.message; });
  if (action === 'prepare') {
    done.catch(error => env.context?.logger?.warn?.(`Preview cleanup failed: ${error.message}`));
    return response(state, dataDir);
  }
  const result = await done;
  check(result.status === 'succeeded', result.error || 'Preview cancelled');
  return response(result, dataDir);
}
