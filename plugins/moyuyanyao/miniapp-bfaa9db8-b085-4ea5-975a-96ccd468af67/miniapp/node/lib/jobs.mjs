// Batch scheduler, profile (scheme) storage, and the run history log.

import { mkdir, rm } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';

import { runAiChannel, runFastChannel } from './channels.mjs';
import { computeTarget, DEFAULT_PROFILE, pickAiScale } from './engine.mjs';

let counter = 0;
function nextId(prefix) {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}_${counter.toString(36)}`;
}

export class Jobs extends EventEmitter {
  constructor(store, library, engine, tools) {
    super();
    this.store = store;
    this.library = library;
    this.engine = engine;
    this.tools = tools;
    this.profiles = [];
    this.jobs = [];
    this.active = null;
    this.pending = [];
    this.cancelled = new Set();
  }

  async init() {
    const saved = await this.store.readJson('profiles.json', null);
    this.profiles = saved?.profiles?.length ? saved.profiles : [{ ...DEFAULT_PROFILE }];
    await this.store.writeJson('profiles.json', { profiles: this.profiles });
  }

  listProfiles() {
    return this.profiles;
  }

  async saveProfile(profile) {
    const id = profile.id || nextId('profile');
    const stored = { ...DEFAULT_PROFILE, ...profile, id };
    stored.keep = { ...DEFAULT_PROFILE.keep, ...(profile.keep || {}) };
    stored.sharpen = { ...DEFAULT_PROFILE.sharpen, ...(profile.sharpen || {}) };
    stored.audio = { ...DEFAULT_PROFILE.audio, ...(profile.audio || {}) };
    const index = this.profiles.findIndex((p) => p.id === id);
    if (index >= 0) this.profiles[index] = stored;
    else this.profiles.push(stored);
    await this.store.writeJson('profiles.json', { profiles: this.profiles });
    this.emit('update', { type: 'profiles', profiles: this.profiles });
    return stored;
  }

  async deleteProfile(id) {
    this.profiles = this.profiles.filter((p) => p.id !== id);
    await this.store.writeJson('profiles.json', { profiles: this.profiles });
    this.emit('update', { type: 'profiles', profiles: this.profiles });
  }

  listJobs() {
    return this.jobs;
  }

  async createJob({ fileIds, profile, outputRoot }) {
    const resolvedProfile = profile?.id
      ? this.profiles.find((p) => p.id === profile.id) || profile
      : { ...DEFAULT_PROFILE, ...(profile || {}) };
    const root = outputRoot || resolvedProfile.outputRoot || join(this.store.dir, 'outputs');
    const items = fileIds.map((fileId) => {
      const file = this.library.getFile(fileId);
      return {
        id: nextId('item'),
        fileId,
        name: file?.name || fileId,
        path: file?.path || '',
        relPath: file?.relPath || '',
        rootId: file?.rootId || '',
        status: 'queued',
        progress: null,
        output: null,
        outputs: [],
        error: null,
        startedAt: null,
        endedAt: null,
        verification: null,
      };
    });
    const job = {
      id: nextId('job'),
      name: resolvedProfile.name,
      createdAt: Date.now(),
      status: 'queued',
      profile: resolvedProfile,
      outputRoot: root,
      items,
      log: [],
      startedAt: null,
      endedAt: null,
    };
    this.jobs.unshift(job);
    if (this.jobs.length > 60) this.jobs.length = 60;
    this.pending.push(job);
    this.emit('update', { type: 'job', job });
    queueMicrotask(() => { void this.pump(); });
    return job;
  }

  cancelJob(id) {
    this.cancelled.add(id);
    const job = this.jobs.find((j) => j.id === id);
    if (job && job.status === 'queued') {
      const index = this.pending.findIndex((pending) => pending.id === id);
      if (index >= 0) this.pending.splice(index, 1);
      job.status = 'cancelled';
      job.endedAt = Date.now();
      this.emit('update', { type: 'job', job });
    }
  }

  // Drains the queue: starts the next job whenever the GPU slot frees up.
  async pump() {
    if (this.active) return;
    const job = this.pending.shift();
    if (!job) return;
    if (this.cancelled.has(job.id)) {
      job.status = 'cancelled';
      job.endedAt = Date.now();
      this.emit('update', { type: 'job', job });
      void this.pump();
      return;
    }
    this.active = job;
    job.status = 'running';
    job.startedAt = Date.now();
    this.emit('update', { type: 'job', job });
    try {
      await this.execute(job);
    } finally {
      this.active = null;
      this.cancelled.delete(job.id);
      void this.pump();
    }
  }

  async execute(job) {

    const profile = { ...job.profile, keep: { ...job.profile.keep } };
    await mkdir(job.outputRoot, { recursive: true }).catch(() => {});

    for (const item of job.items) {
      if (this.cancelled.has(job.id)) {
        item.status = 'cancelled';
        continue;
      }
      item.status = 'running';
      item.startedAt = Date.now();
      this.emit('update', { type: 'job', job, item });

      try {
        await this.processItem(job, item, profile);
        item.status = 'done';
      } catch (error) {
        item.status = 'failed';
        item.error = error.message || String(error);
        job.log.push(`${item.name}: ${item.error}`);
      }
      item.endedAt = Date.now();
      this.emit('update', { type: 'job', job, item });
    }

    job.status = this.cancelled.has(job.id) ? 'cancelled'
      : job.items.every((i) => i.status === 'done') ? 'done'
        : job.items.some((i) => i.status === 'failed') ? 'failed' : 'cancelled';
    job.endedAt = Date.now();
    this.emit('update', { type: 'job', job });

    await this.store.appendRecord('history.jsonl', {
      id: job.id,
      name: job.name,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      endedAt: job.endedAt,
      status: job.status,
      outputRoot: job.outputRoot,
      profile: profile,
      items: job.items.map((i) => ({
        name: i.name,
        path: i.path,
        status: i.status,
        outputs: i.outputs,
        error: i.error,
        verification: i.verification,
        durationMs: i.endedAt && i.startedAt ? i.endedAt - i.startedAt : null,
      })),
      log: job.log,
    });
    this.emit('update', { type: 'history' });
  }

  async processItem(job, item, profile) {
    const meta = await this.library.refreshMeta(item.fileId, this.tools);
    if (meta.error) throw new Error(`无法读取视频信息：${meta.error}`);
    const target = computeTarget(meta, profile);
    item.target = target;

    const root = this.library.listRoots().find((r) => r.id === item.rootId);
    const sepIndex = Math.max(item.relPath.lastIndexOf('/'), item.relPath.lastIndexOf('\\'));
    const relDir = sepIndex > 0 ? item.relPath.slice(0, sepIndex) : '';
    const stem = item.name.replace(/\.[^.]+$/, '');
    const baseDir = join(job.outputRoot, root?.label || 'misc', relDir);
    await mkdir(baseDir, { recursive: true });

    const extension = profile.container;
    const fastOut = join(baseDir, `${stem}.SR-fast.${extension}`);
    const aiOut = join(baseDir, `${stem}.SR-ai.${extension}`);

    const wantsFast = profile.channel === 'fast' || profile.channel === 'both';
    const wantsAi = profile.channel === 'ai' || profile.channel === 'both';

    if (!target.needsUpscale) {
      item.note = `原片已达 ${profile.target}，未做放大`;
      if (!wantsFast && !wantsAi) {
        item.status = 'skipped';
        return;
      }
    }

    if (wantsFast) {
      item.progress = { phase: 'fast', done: 0, total: 1 };
      this.emit('update', { type: 'job', job, item });
      await runFastChannel({
        srcPath: item.path,
        outPath: fastOut,
        profile,
        target,
        meta,
        tools: this.tools,
        signal: undefined,
      });
      item.outputs.push(fastOut);
      item.progress = { phase: 'fast', done: 1, total: 1 };
      this.emit('update', { type: 'job', job, item });
    }

    if (wantsAi) {
      const workDir = join(this.store.workDir, job.id, item.id);
      await mkdir(workDir, { recursive: true });
      this.engine.aiScale = pickAiScale(meta, target, profile);
      try {
        const result = await runAiChannel({
          srcPath: item.path,
          outPath: aiOut,
          profile,
          target,
          meta,
          engine: this.engine,
          workDir,
          tools: this.tools,
          signal: undefined,
          onProgress: (progress) => {
            item.progress = progress;
            this.emit('update', { type: 'job', job, item });
          },
        });
        item.outputs.push(result.output);
        item.verification = result.verification;
        item.aiFrames = result.frames;
      } catch (error) {
        if (error.code === 'SR_INVALID') {
          item.verification = error.verification || null;
          job.log.push(`${item.name}: AI 输出未通过完整性校验${profile.autoFallback ? '，已回退到传统通道' : ''}`);
          if (!profile.autoFallback) throw error;
          if (!wantsFast) {
            const fallbackOut = join(baseDir, `${stem}.SR-fast.${extension}`);
            await runFastChannel({
              srcPath: item.path, outPath: fallbackOut, profile, target, meta, tools: this.tools,
            });
            item.outputs.push(fallbackOut);
            item.note = 'AI 输出异常，已自动回退到传统通道';
          } else {
            item.note = 'AI 输出异常，传统通道结果可用';
          }
        } else {
          throw error;
        }
      } finally {
        await rm(join(this.store.workDir, job.id, item.id), { recursive: true, force: true }).catch(() => {});
      }
    }

    item.progress = null;
  }
}
