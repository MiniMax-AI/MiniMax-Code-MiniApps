import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, unlink } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { writeTextAtomic } from '../lib/atomic-write.mjs';
import { itemLockKey, withScopedLock } from '../lib/locks.mjs';
import { readCase } from './cases.mjs';
import { recordAudioExperience } from './library.mjs';

export const CASE_VIDEO_PLAN_LIMITS = Object.freeze({
  points: 30,
  chapters: 20,
  scenes: 60,
  text: 20000,
  title: 200,
});

export const DEFAULT_CASE_RENDER_CODE = `// 案例渲染入口：按全片秒数取当前镜头。后续静态样片与成片阶段复用同一计划。\n// drawFrame(ctx, plan, seconds, width, height)\nfunction sceneAt(plan, seconds) {\n  const scenes = Array.isArray(plan?.scenes) ? plan.scenes : [];\n  return scenes.find((scene) => seconds >= scene.startSeconds && seconds < scene.endSeconds) || scenes[scenes.length - 1];\n}\n\nexport function drawFrame(ctx, plan, seconds, width, height) {\n  const scene = sceneAt(plan, seconds);\n  ctx.fillStyle = '#FFF9F7';\n  ctx.fillRect(0, 0, width, height);\n  if (!scene) return;\n  const progress = Math.max(0, Math.min(1, (seconds - scene.startSeconds) / Math.max(0.001, scene.endSeconds - scene.startSeconds)));\n  ctx.fillStyle = '#F3E2DC';\n  ctx.fillRect(80, 150, Math.max(10, (width - 160) * progress), 14);\n  ctx.fillStyle = '#FF2442';\n  ctx.fillRect(80, 150, Math.max(8, (width - 160) * progress), 14);\n  ctx.fillStyle = '#262626';\n  ctx.font = '600 64px "Microsoft YaHei", sans-serif';\n  wrapText(ctx, scene.onScreenText || scene.pointTitle || '', 80, 250, width - 160, 88);\n  ctx.fillStyle = '#6F6A67';\n  ctx.font = '36px "Microsoft YaHei", sans-serif';\n  wrapText(ctx, scene.visual || scene.narration || '', 80, 520, width - 160, 60);\n  ctx.fillStyle = '#FF2442';\n  ctx.font = '32px "Microsoft YaHei", sans-serif';\n  ctx.fillText(String(scene.startSeconds) + 's - ' + String(scene.endSeconds) + 's', 80, height - 120);\n}\n\nfunction wrapText(ctx, text, x, y, maxWidth, lineHeight) {\n  let line = '';\n  let lineY = y;\n  for (const character of String(text || '')) {\n    const test = line + character;\n    if (ctx.measureText(test).width > maxWidth && line) { ctx.fillText(line, x, lineY); line = character; lineY += lineHeight; } else line = test;\n  }\n  if (line) ctx.fillText(line, x, lineY);\n}\n`;

function cleanText(value, limit) { return typeof value === 'string' ? value.slice(0, limit) : ''; }
function cleanId(value, fallback) { return typeof value === 'string' && value.trim() ? value.trim().slice(0, 100) : fallback; }
function round3(value) { return Math.round(Number(value) * 1000) / 1000; }

export const NARRATION_EMOTIONS = ['neutral', 'calm', 'warm', 'energetic', 'serious'];

// 音色设置分三层：项目默认（settings）→ 本案例（plan.audio.voice）→ 单段覆盖（narration segment）。
// 空 voiceId / emotion 与 speed=null 都表示沿用上一层，不在这里解析，因为宿主侧可能没有音色目录。
function normalizeNarrationVoice(input) {
  const voice = input && typeof input === 'object' ? input : {};
  const voiceId = cleanText(voice.voiceId, 80).trim();
  const emotion = cleanText(voice.emotion, 30).trim();
  if (emotion && !NARRATION_EMOTIONS.includes(emotion)) throw new Error('invalid_case_video_plan');
  let speed = null;
  if (voice.speed !== undefined && voice.speed !== null && voice.speed !== '') {
    speed = Number(voice.speed);
    if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) throw new Error('invalid_case_video_plan');
    speed = Math.round(speed * 100) / 100;
  }
  return { voiceId, speed, emotion };
}

function normalizeNarrationSegments(input, scenes) {
  if (!Array.isArray(input)) return [];
  const sceneById = new Map(scenes.map((scene) => [scene.id, scene]));
  const sceneOrder = new Map(scenes.map((scene, index) => [scene.id, index]));
  const seen = new Set();
  const segments = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const scene = sceneById.get(raw.sceneId);
    if (!scene || seen.has(scene.id)) continue;
    seen.add(scene.id);
    const voice = normalizeNarrationVoice(raw);
    let measuredSeconds = null;
    if (raw.measuredSeconds !== undefined && raw.measuredSeconds !== null) {
      measuredSeconds = Number(raw.measuredSeconds);
      if (!Number.isFinite(measuredSeconds) || measuredSeconds <= 0 || measuredSeconds > 3600) throw new Error('invalid_case_video_plan');
      measuredSeconds = round3(measuredSeconds);
    }
    segments.push({
      id: 'narration-' + scene.id,
      sceneId: scene.id,
      text: cleanText(raw.text, 2000) || scene.narration || '',
      voiceId: voice.voiceId,
      speed: voice.speed,
      emotion: voice.emotion,
      status: ['pending', 'voiced', 'calibrated'].includes(raw.status) ? raw.status : 'pending',
      estimatedSeconds: Number.isFinite(Number(raw.estimatedSeconds)) ? round3(Number(raw.estimatedSeconds)) : null,
      measuredSeconds,
      calibratedAt: typeof raw.calibratedAt === 'string' ? raw.calibratedAt : '',
      file: typeof raw.file === 'string' ? raw.file : '',
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    });
  }
  return segments.sort((a, b) => sceneOrder.get(a.sceneId) - sceneOrder.get(b.sceneId));
}

export const MUSIC_CUE_ACTIONS = ['kept', 'replaced', 'enabled', 'disabled'];
export const AUDIO_EFFECT_KINDS = ['keys', 'countdown', 'result', 'click', 'custom'];

function normalizeCueVolume(value) {
  if (value === undefined || value === null || value === '') return 0.8;
  const volume = Number(value);
  if (!Number.isFinite(volume) || volume < 0 || volume > 1) throw new Error('invalid_case_video_plan');
  return Math.round(volume * 100) / 100;
}

function normalizeMusicCues(input, scenes, chapters) {
  if (!Array.isArray(input)) return [];
  const sceneIds = new Set(scenes.map((scene) => scene.id));
  const chapterIds = new Set(chapters.map((chapter) => chapter.id));
  const durationSeconds = scenes.reduce((max, scene) => Math.max(max, scene.endSeconds), 0);
  const seen = new Set();
  const cues = [];
  for (let index = 0; index < input.length; index += 1) {
    const raw = input[index];
    if (!raw || typeof raw !== 'object') throw new Error('invalid_case_video_plan');
    const id = cleanText(raw.id, 100).trim() || ('music-' + (index + 1));
    if (seen.has(id)) throw new Error('invalid_case_video_plan');
    seen.add(id);
    const trackId = cleanText(raw.trackId, 80).trim();
    if (!trackId) throw new Error('invalid_case_video_plan');
    const sceneId = cleanText(raw.sceneId, 100).trim();
    const chapterId = cleanText(raw.chapterId, 100).trim();
    if (sceneId && !sceneIds.has(sceneId)) throw new Error('invalid_case_video_plan');
    if (chapterId && !chapterIds.has(chapterId)) throw new Error('invalid_case_video_plan');
    let startSeconds = null;
    let endSeconds = null;
    if (raw.startSeconds !== undefined && raw.startSeconds !== null) {
      startSeconds = Number(raw.startSeconds);
      if (!Number.isFinite(startSeconds) || startSeconds < 0 || startSeconds > durationSeconds) throw new Error('invalid_case_video_plan');
      startSeconds = round3(startSeconds);
    }
    if (raw.endSeconds !== undefined && raw.endSeconds !== null) {
      endSeconds = Number(raw.endSeconds);
      if (!Number.isFinite(endSeconds) || endSeconds < 0 || endSeconds > durationSeconds) throw new Error('invalid_case_video_plan');
      endSeconds = round3(endSeconds);
    }
    if (startSeconds !== null && endSeconds !== null && endSeconds <= startSeconds) throw new Error('invalid_case_video_plan');
    const enabled = raw.enabled !== false;
    cues.push({
      id, trackId,
      label: cleanText(raw.label, 200).trim(),
      source: cleanText(raw.source, 2000).trim(),
      sceneId, chapterId,
      context: cleanText(raw.context, 40).trim(),
      startSeconds, endSeconds,
      volume: normalizeCueVolume(raw.volume),
      enabled,
      action: MUSIC_CUE_ACTIONS.includes(raw.action) ? raw.action : (enabled ? 'enabled' : 'disabled'),
      reason: cleanText(raw.reason, 500).trim(),
      feedback: cleanText(raw.feedback, 500).trim(),
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    });
  }
  return cues;
}

function normalizeEffectCues(input, scenes) {
  if (!Array.isArray(input)) return [];
  const sceneIds = new Set(scenes.map((scene) => scene.id));
  const seen = new Set();
  const cues = [];
  for (let index = 0; index < input.length; index += 1) {
    const raw = input[index];
    if (!raw || typeof raw !== 'object') throw new Error('invalid_case_video_plan');
    const id = cleanText(raw.id, 100).trim() || ('effect-' + (index + 1));
    if (seen.has(id)) throw new Error('invalid_case_video_plan');
    seen.add(id);
    const sceneId = cleanText(raw.sceneId, 100).trim();
    if (!sceneId || !sceneIds.has(sceneId)) throw new Error('invalid_case_video_plan');
    const kind = cleanText(raw.kind, 30).trim();
    if (!AUDIO_EFFECT_KINDS.includes(kind)) throw new Error('invalid_case_video_plan');
    cues.push({
      id, sceneId, kind,
      label: cleanText(raw.label, 200).trim(),
      volume: normalizeCueVolume(raw.volume),
      enabled: raw.enabled !== false,
      context: cleanText(raw.context, 40).trim(),
      reason: cleanText(raw.reason, 500).trim(),
      feedback: cleanText(raw.feedback, 500).trim(),
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    });
  }
  return cues;
}

function normalizeCaseAudio(input, scenes, chapters) {
  const audio = input && typeof input === 'object' ? input : {};
  return {
    voice: normalizeNarrationVoice(audio.voice),
    narration: normalizeNarrationSegments(audio.narration, scenes),
    music: normalizeMusicCues(audio.music, scenes, chapters),
    effects: normalizeEffectCues(audio.effects, scenes),
  };
}

export function deriveCasePoints(caseData) {
  const points = [];
  for (const idea of caseData.ideas || []) {
    points.push({ id: 'point-' + idea.ideaId, title: idea.title || '未命名观点', description: idea.summary || '' });
  }
  if (!points.length) points.push({ id: 'point-1', title: caseData.title || '核心观点', description: caseData.intent || '' });
  return points;
}

export function defaultCaseVideoPlan(caseData) {
  const points = deriveCasePoints(caseData);
  const chapters = [{ id: 'chapter-1', title: points[0].title, pointIds: points.map((point) => point.id), startSeconds: 0, endSeconds: points.length * 6 }];
  return {
    version: 1,
    caseId: caseData.caseId,
    title: caseData.title,
    width: 1080, height: 1920, fps: 30,
    points, chapters,
    scenes: points.map((point, index) => ({
      id: 'scene-' + (index + 1), pointId: point.id, chapterId: 'chapter-1',
      startSeconds: index * 6, endSeconds: (index + 1) * 6,
      pointTitle: point.title, visual: point.description || point.title,
      narration: '', onScreenText: point.title, silentMeaning: point.description || point.title,
    })),
    durationSeconds: Math.max(1, points.length * 6),
    style: '',
    audio: { voice: { voiceId: '', speed: null, emotion: '' }, narration: [], music: [], effects: [] },
    renders: [], selectedRenderId: '',
    updatedAt: new Date().toISOString(),
  };
}

export function normalizeCaseVideoPlan(input, caseData) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_case_video_plan');
  if (!Array.isArray(input.points) || input.points.length > CASE_VIDEO_PLAN_LIMITS.points) throw new Error('invalid_case_video_plan');
  if (!Array.isArray(input.chapters) || input.chapters.length > CASE_VIDEO_PLAN_LIMITS.chapters) throw new Error('invalid_case_video_plan');
  if (!Array.isArray(input.scenes) || input.scenes.length > CASE_VIDEO_PLAN_LIMITS.scenes) throw new Error('invalid_case_video_plan');
  const points = input.points.map((point, index) => {
    if (!point || typeof point !== 'object') throw new Error('invalid_case_video_plan');
    return { id: cleanId(point.id, 'point-' + (index + 1)), title: cleanText(point.title, CASE_VIDEO_PLAN_LIMITS.title).trim(), description: cleanText(point.description, CASE_VIDEO_PLAN_LIMITS.text) };
  });
  if (!points.length || points.some((point) => !point.title)) throw new Error('invalid_case_video_plan');
  if (new Set(points.map((point) => point.id)).size !== points.length) throw new Error('invalid_case_video_plan');
  const pointIds = new Set(points.map((point) => point.id));
  const chapters = input.chapters.map((chapter, index) => {
    if (!chapter || typeof chapter !== 'object' || !Array.isArray(chapter.pointIds)) throw new Error('invalid_case_video_plan');
    const ids = chapter.pointIds.map((id) => String(id).trim()).filter(Boolean);
    if (!ids.length || ids.some((id) => !pointIds.has(id))) throw new Error('invalid_case_video_plan');
    const startSeconds = Number(chapter.startSeconds);
    const endSeconds = Number(chapter.endSeconds);
    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || startSeconds < 0 || endSeconds <= startSeconds) throw new Error('invalid_case_video_plan');
    return { id: cleanId(chapter.id, 'chapter-' + (index + 1)), title: cleanText(chapter.title, CASE_VIDEO_PLAN_LIMITS.title).trim(), pointIds: ids, startSeconds: round3(startSeconds), endSeconds: round3(endSeconds) };
  });
  if (!chapters.length || chapters.some((chapter) => !chapter.title)) throw new Error('invalid_case_video_plan');
  if (new Set(chapters.map((chapter) => chapter.id)).size !== chapters.length) throw new Error('invalid_case_video_plan');
  const chapterIds = new Set(chapters.map((chapter) => chapter.id));
  const scenes = input.scenes.map((scene, index) => {
    if (!scene || typeof scene !== 'object') throw new Error('invalid_case_video_plan');
    const startSeconds = Number(scene.startSeconds); const endSeconds = Number(scene.endSeconds);
    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || startSeconds < 0 || endSeconds <= startSeconds) throw new Error('invalid_case_video_plan');
    const pointId = String(scene.pointId || '').trim();
    const chapterId = String(scene.chapterId || '').trim();
    if (!pointIds.has(pointId) || !chapterIds.has(chapterId)) throw new Error('invalid_case_video_plan');
    const chapter = chapters.find((entry) => entry.id === chapterId);
    if (!chapter.pointIds.includes(pointId)) throw new Error('invalid_case_video_plan');
    if (startSeconds < chapter.startSeconds || endSeconds > chapter.endSeconds) throw new Error('invalid_case_video_plan');
    const point = points.find((entry) => entry.id === pointId);
    return {
      id: cleanId(scene.id, 'scene-' + (index + 1)), pointId, chapterId,
      startSeconds: round3(startSeconds), endSeconds: round3(endSeconds),
      pointTitle: cleanText(scene.pointTitle, CASE_VIDEO_PLAN_LIMITS.title) || point.title,
      visual: cleanText(scene.visual, CASE_VIDEO_PLAN_LIMITS.text),
      narration: cleanText(scene.narration, CASE_VIDEO_PLAN_LIMITS.text),
      onScreenText: cleanText(scene.onScreenText, 500),
      silentMeaning: cleanText(scene.silentMeaning, CASE_VIDEO_PLAN_LIMITS.text),
    };
  });
  if (!scenes.length || new Set(scenes.map((scene) => scene.id)).size !== scenes.length) throw new Error('invalid_case_video_plan');
  const sortedScenes = [...scenes].sort((a, b) => a.startSeconds - b.startSeconds || a.id.localeCompare(b.id));
  for (let i = 1; i < sortedScenes.length; i += 1) {
    if (sortedScenes[i].startSeconds < sortedScenes[i - 1].endSeconds) throw new Error('invalid_case_video_plan');
  }
  const sortedChapters = [...chapters].sort((a, b) => a.startSeconds - b.startSeconds || a.id.localeCompare(b.id));
  for (let i = 1; i < sortedChapters.length; i += 1) {
    if (sortedChapters[i].startSeconds < sortedChapters[i - 1].endSeconds) throw new Error('invalid_case_video_plan');
  }
  const width = Number(input.width); const height = Number(input.height); const fps = Number(input.fps);
  if (!Number.isInteger(width) || width < 320 || width > 1920) throw new Error('invalid_case_video_plan');
  if (!Number.isInteger(height) || height < 320 || height > 1920) throw new Error('invalid_case_video_plan');
  if (!Number.isInteger(fps) || fps < 12 || fps > 60) throw new Error('invalid_case_video_plan');
  const durationSeconds = round3(Math.max(...sortedScenes.map((scene) => scene.endSeconds), ...sortedChapters.map((chapter) => chapter.endSeconds)));
  return {
    version: 1, caseId: caseData.caseId, title: cleanText(input.title, CASE_VIDEO_PLAN_LIMITS.title).trim() || caseData.title,
    width, height, fps, points, chapters: sortedChapters, scenes: sortedScenes, durationSeconds,
    style: cleanText(input.style, 100).trim(), styleComparison: input.styleComparison && typeof input.styleComparison === 'object' ? input.styleComparison : null, sampleGroup: input.sampleGroup && typeof input.sampleGroup === 'object' ? input.sampleGroup : null, previews: Array.isArray(input.previews) ? input.previews : [], renders: Array.isArray(input.renders) ? input.renders : [], selectedRenderId: typeof input.selectedRenderId === 'string' ? input.selectedRenderId : '', audio: normalizeCaseAudio(input.audio, sortedScenes, sortedChapters),
    updatedAt: new Date().toISOString(),
  };
}

export function summarizeCaseVideoPlan(plan) {
  const chapters = (plan.chapters || []).map((chapter) => ({ ...chapter, durationSeconds: round3(chapter.endSeconds - chapter.startSeconds) }));
  return {
    totalSeconds: round3(plan.durationSeconds || 0),
    chapters,
    silentChecks: (plan.scenes || []).map((scene) => ({ sceneId: scene.id, pointId: scene.pointId, readableWithoutAudio: Boolean((scene.visual || '').trim() && (scene.silentMeaning || scene.onScreenText || scene.pointTitle || '').trim()) })),
    warnings: [
      ...(plan.durationSeconds > 300 ? ['全片超过 5 分钟建议，请检查可删减内容。'] : []),
      ...((plan.scenes || []).some((scene) => !(scene.visual || '').trim()) ? ['有镜头缺少画面描述，静音时可能看不懂。'] : []),
    ],
  };
}

function caseVideoDir(projectRoot, caseId) { return join(projectRoot, caseId); }

export async function readCaseVideoPlan(projectRoot, caseId) {
  const caseData = await readCase(projectRoot, caseId);
  if (caseData.format !== 'video') throw new Error('invalid_case_video_plan');
  const dir = caseVideoDir(projectRoot, caseId);
  const planPath = join(dir, 'video-plan.json');
  const codePath = join(dir, 'render.js');
  const plan = existsSync(planPath) ? normalizeCaseVideoPlan(JSON.parse(await readFile(planPath, 'utf8')), caseData) : defaultCaseVideoPlan(caseData);
  const code = existsSync(codePath) ? await readFile(codePath, 'utf8') : DEFAULT_CASE_RENDER_CODE;
  return { caseId, plan, code, summary: summarizeCaseVideoPlan(plan), exists: existsSync(planPath) };
}

export async function saveCaseVideoPlan(projectRoot, caseId, input) {
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const caseData = await readCase(projectRoot, caseId);
    if (caseData.format !== 'video') throw new Error('invalid_case_video_plan');
    if (typeof input?.code !== 'string' || input.code.length > 500000) throw new Error('invalid_case_video_code');
    const plan = normalizeCaseVideoPlan(input.plan, caseData);
    const dir = caseVideoDir(projectRoot, caseId);
    await mkdir(join(dir, 'assets'), { recursive: true });
    await writeTextAtomic(join(dir, 'video-plan.json'), JSON.stringify(plan, null, 2) + '\n');
    await writeTextAtomic(join(dir, 'render.js'), input.code);
    return readCaseVideoPlan(projectRoot, caseId);
  });
}

export async function prepareStyleComparison(projectRoot, caseId, input) {
  if (!input || !Array.isArray(input.styleIds) || input.styleIds.length !== 3 || new Set(input.styleIds).size !== 3) throw new Error('invalid_style_comparison');
  if (typeof input.sceneId !== 'string' || !input.sceneId) throw new Error('invalid_style_comparison');
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCaseVideoPlan(projectRoot, caseId);
    const plan = current.plan;
    const scene = plan.scenes.find((entry) => entry.id === input.sceneId);
    if (!scene) throw new Error('invalid_style_comparison');
    const comparisonId = 'compare-' + Date.now().toString(36);
    const baselines = input.styleIds.map((styleId, index) => ({
      styleId: String(styleId), index, status: 'pending', file: '', checksum: '', error: '',
    }));
    const comparison = {
      id: comparisonId, sceneId: scene.id, chapterId: scene.chapterId, pointId: scene.pointId,
      width: plan.width, height: plan.height,
      sceneSnapshot: { visual: scene.visual, onScreenText: scene.onScreenText, pointTitle: scene.pointTitle },
      baselines, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    const nextPlan = { ...plan, styleComparison: comparison, updatedAt: new Date().toISOString() };
    const dir = caseVideoDir(projectRoot, caseId);
    await writeTextAtomic(join(dir, 'video-plan.json'), JSON.stringify(nextPlan, null, 2) + '\n');
    return { plan: nextPlan, comparison };
  });
}

export async function recordStyleComparisonImage(projectRoot, caseId, input) {
  if (!input || typeof input.styleId !== 'string' || !input.styleId) throw new Error('invalid_style_comparison');
  if (!Buffer.isBuffer(input.image) || !input.image.length || input.image.length > 10_000_000) throw new Error('invalid_style_comparison_image');
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCaseVideoPlan(projectRoot, caseId);
    const plan = current.plan;
    const comparison = plan.styleComparison;
    if (!comparison) throw new Error('style_comparison_not_found');
    const baseline = comparison.baselines.find((entry) => entry.styleId === input.styleId);
    if (!baseline) throw new Error('invalid_style_comparison');
    const checksum = createHash('sha256').update(input.image).digest('hex');
    const filename = 'compare-' + comparison.id + '-' + baseline.index + '.png';
    const dir = join(caseVideoDir(projectRoot, caseId), 'assets', 'comparisons');
    await mkdir(dir, { recursive: true });
    await writeTextAtomic(join(dir, filename), input.image);
    baseline.status = 'ready';
    baseline.file = '/api/cases/' + caseId + '/video/assets/comparisons/' + filename;
    baseline.checksum = checksum;
    baseline.error = '';
    comparison.updatedAt = new Date().toISOString();
    plan.updatedAt = comparison.updatedAt;
    await writeTextAtomic(join(caseVideoDir(projectRoot, caseId), 'video-plan.json'), JSON.stringify(plan, null, 2) + '\n');
    return { plan, comparison };
  });
}

export async function retryStyleComparisonImage(projectRoot, caseId, styleId, image) {
  return recordStyleComparisonImage(projectRoot, caseId, { styleId, image });
}

function sampleDigest(plan, group) {
  const payload = JSON.stringify({
    style: group?.styleId || plan.style || '',
    chapterId: group?.chapterId || '',
    width: plan.width, height: plan.height,
    scenes: (plan.scenes || []).filter((scene) => scene.chapterId === group?.chapterId).map((scene) => ({ id: scene.id, startSeconds: scene.startSeconds, endSeconds: scene.endSeconds, visual: scene.visual, onScreenText: scene.onScreenText })),
    nodes: (group?.nodes || []).map((node) => ({ sceneId: node.sceneId, checksum: node.checksum || '' })),
  });
  return createHash('sha256').update(payload).digest('hex');
}

export async function prepareSampleGroup(projectRoot, caseId, input) {
  if (!input || typeof input.styleId !== 'string' || !input.styleId.trim() || typeof input.chapterId !== 'string' || !input.chapterId) throw new Error('invalid_sample_group');
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCaseVideoPlan(projectRoot, caseId);
    const plan = current.plan;
    const chapter = plan.chapters.find((entry) => entry.id === input.chapterId);
    if (!chapter) throw new Error('invalid_sample_group');
    const scenes = plan.scenes.filter((scene) => scene.chapterId === chapter.id);
    if (!scenes.length) throw new Error('invalid_sample_group');
    const revision = (plan.sampleGroup?.revision || 0) + 1;
    const group = {
      id: 'sample-' + Date.now().toString(36) + '-' + revision,
      revision, chapterId: chapter.id, styleId: input.styleId.trim(),
      status: 'pending', approval: null,
      nodes: scenes.map((scene, index) => ({ sceneId: scene.id, index, status: 'pending', file: '', checksum: '', error: '' })),
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    group.digest = sampleDigest(plan, group);
    const nextPlan = { ...plan, style: group.styleId, sampleGroup: group, updatedAt: group.updatedAt };
    await writeTextAtomic(join(caseVideoDir(projectRoot, caseId), 'video-plan.json'), JSON.stringify(nextPlan, null, 2) + '\n');
    return { plan: nextPlan, sampleGroup: group };
  });
}

export async function recordSampleImage(projectRoot, caseId, input) {
  if (!input || typeof input.sceneId !== 'string' || !input.sceneId) throw new Error('invalid_sample_group');
  if (!Buffer.isBuffer(input.image) || !input.image.length || input.image.length > 10_000_000) throw new Error('invalid_sample_image');
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCaseVideoPlan(projectRoot, caseId);
    const plan = current.plan;
    const group = plan.sampleGroup;
    if (!group) throw new Error('sample_group_not_found');
    const node = group.nodes.find((entry) => entry.sceneId === input.sceneId);
    if (!node) throw new Error('invalid_sample_group');
    const checksum = createHash('sha256').update(input.image).digest('hex');
    const filename = 'sample-' + group.id + '-' + node.index + '-' + checksum.slice(0, 8) + '.png';
    const dir = join(caseVideoDir(projectRoot, caseId), 'assets', 'samples');
    await mkdir(dir, { recursive: true });
    await writeTextAtomic(join(dir, filename), input.image);
    node.status = 'ready'; node.file = '/api/cases/' + caseId + '/video/assets/samples/' + filename; node.checksum = checksum; node.error = '';
    group.status = group.nodes.every((entry) => entry.status === 'ready') ? 'ready' : 'pending';
    group.updatedAt = new Date().toISOString(); group.digest = sampleDigest(plan, group); plan.updatedAt = group.updatedAt;
    await writeTextAtomic(join(caseVideoDir(projectRoot, caseId), 'video-plan.json'), JSON.stringify(plan, null, 2) + '\n');
    return { plan, sampleGroup: group };
  });
}

export async function redoSampleImage(projectRoot, caseId, sceneId, image) {
  if (typeof sceneId !== 'string' || !sceneId) throw new Error('invalid_sample_group');
  if (!Buffer.isBuffer(image) || !image.length || image.length > 10_000_000) throw new Error('invalid_sample_image');
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCaseVideoPlan(projectRoot, caseId);
    const plan = current.plan;
    const oldGroup = plan.sampleGroup;
    if (!oldGroup) throw new Error('sample_group_not_found');
    const chapter = plan.chapters.find((entry) => entry.id === oldGroup.chapterId);
    if (!chapter) throw new Error('invalid_sample_group');
    const scenes = plan.scenes.filter((scene) => scene.chapterId === chapter.id);
    const revision = (oldGroup.revision || 0) + 1;
    const group = {
      id: 'sample-' + Date.now().toString(36) + '-' + revision,
      revision, chapterId: chapter.id, styleId: oldGroup.styleId, status: 'pending', approval: null,
      nodes: scenes.map((scene, index) => {
        const carried = oldGroup.nodes.find((entry) => entry.sceneId === scene.id);
        return scene.id === sceneId || !carried?.file
          ? { sceneId: scene.id, index, status: 'pending', file: '', checksum: '', error: '' }
          : { sceneId: scene.id, index, status: carried.status, file: carried.file, checksum: carried.checksum, error: '' };
      }),
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    const node = group.nodes.find((entry) => entry.sceneId === sceneId);
    if (!node) throw new Error('invalid_sample_group');
    const checksum = createHash('sha256').update(image).digest('hex');
    const filename = 'sample-' + group.id + '-' + node.index + '-' + checksum.slice(0, 8) + '.png';
    const dir = join(caseVideoDir(projectRoot, caseId), 'assets', 'samples');
    await mkdir(dir, { recursive: true });
    await writeTextAtomic(join(dir, filename), image);
    node.status = 'ready'; node.file = '/api/cases/' + caseId + '/video/assets/samples/' + filename; node.checksum = checksum; node.error = '';
    group.status = group.nodes.every((entry) => entry.status === 'ready') ? 'ready' : 'pending';
    group.digest = sampleDigest(plan, group);
    plan.sampleGroup = group; plan.updatedAt = group.updatedAt;
    await writeTextAtomic(join(caseVideoDir(projectRoot, caseId), 'video-plan.json'), JSON.stringify(plan, null, 2) + '\n');
    return { plan, sampleGroup: group };
  });
}

export async function approveSampleGroup(projectRoot, caseId, input) {
  if (!input || typeof input.sampleGroupId !== 'string' || !input.sampleGroupId) throw new Error('invalid_sample_group');
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCaseVideoPlan(projectRoot, caseId);
    const plan = current.plan;
    const group = plan.sampleGroup;
    if (!group || group.id !== input.sampleGroupId) throw new Error('sample_group_not_found');
    if (!group.nodes.length || group.nodes.some((node) => node.status !== 'ready')) throw new Error('sample_group_incomplete');
    const digest = sampleDigest(plan, group);
    if (!group.digest || group.digest !== digest) throw new Error('sample_group_stale');
    group.digest = digest;
    group.status = 'approved';
    group.approval = { sampleGroupId: group.id, revision: group.revision, digest, approvedAt: new Date().toISOString() };
    group.updatedAt = group.approval.approvedAt; plan.updatedAt = group.updatedAt;
    await writeTextAtomic(join(caseVideoDir(projectRoot, caseId), 'video-plan.json'), JSON.stringify(plan, null, 2) + '\n');
    return { plan, sampleGroup: group };
  });
}


function assertApprovedSampleGroup(plan) {
  const group = plan.sampleGroup;
  if (!group || group.status !== 'approved' || !group.approval) throw new Error('sample_group_not_approved');
  if (group.id !== group.approval.sampleGroupId || group.digest !== group.approval.digest) throw new Error('sample_group_stale');
  const digest = sampleDigest(plan, group);
  if (digest !== group.approval.digest) throw new Error('sample_group_stale');
  return group;
}

export async function prepareCasePreview(projectRoot, caseId, input) {
  if (!input || typeof input !== 'object') throw new Error('invalid_preview_range');
  const range = input.range && typeof input.range === 'object' ? input.range : null;
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCaseVideoPlan(projectRoot, caseId);
    const plan = current.plan;
    const group = assertApprovedSampleGroup(plan);
    let startSeconds; let endSeconds; let chapterId = '';
    if (range) {
      startSeconds = Number(range.startSeconds); endSeconds = Number(range.endSeconds);
    } else if (typeof input.chapterId === 'string' && input.chapterId) {
      const chapter = plan.chapters.find((entry) => entry.id === input.chapterId);
      if (!chapter) throw new Error('invalid_preview_range');
      chapterId = chapter.id; startSeconds = chapter.startSeconds; endSeconds = chapter.endSeconds;
    } else throw new Error('invalid_preview_range');
    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || startSeconds < 0 || endSeconds <= startSeconds || endSeconds > plan.durationSeconds) throw new Error('invalid_preview_range');
    const preview = {
      id: 'preview-' + Date.now().toString(36),
      sampleGroupId: group.id, sampleGroupRevision: group.revision, sampleDigest: group.approval.digest,
      sourceRange: { startSeconds: round3(startSeconds), endSeconds: round3(endSeconds) },
      outputDurationSeconds: round3(endSeconds - startSeconds),
      chapterId, status: 'prepared', file: '', checksum: '', error: '', createdAt: new Date().toISOString(),
    };
    plan.previews = [preview, ...(Array.isArray(plan.previews) ? plan.previews : [])].slice(0, 20);
    plan.updatedAt = preview.createdAt;
    await writeTextAtomic(join(caseVideoDir(projectRoot, caseId), 'video-plan.json'), JSON.stringify(plan, null, 2) + '\n');
    return { plan, preview };
  });
}

export async function recordCasePreview(projectRoot, caseId, input) {
  if (!input || typeof input.previewId !== 'string' || !input.previewId || !Buffer.isBuffer(input.video) || !input.video.length || input.video.length > 50_000_000) throw new Error('invalid_preview_video');
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCaseVideoPlan(projectRoot, caseId);
    const plan = current.plan;
    assertApprovedSampleGroup(plan);
    const preview = (plan.previews || []).find((entry) => entry.id === input.previewId);
    if (!preview) throw new Error('preview_not_found');
    if (preview.sampleGroupId !== plan.sampleGroup.id || preview.sampleDigest !== plan.sampleGroup.approval.digest) throw new Error('sample_group_stale');
    const checksum = createHash('sha256').update(input.video).digest('hex');
    const filename = preview.id + '-' + checksum.slice(0, 8) + '.webm';
    const dir = join(caseVideoDir(projectRoot, caseId), 'assets', 'renders');
    await mkdir(dir, { recursive: true });
    await writeTextAtomic(join(dir, filename), input.video);
    preview.status = 'ready'; preview.file = '/api/cases/' + caseId + '/video/assets/renders/' + filename; preview.checksum = checksum; preview.error = '';
    preview.recordedAt = new Date().toISOString(); plan.updatedAt = preview.recordedAt;
    await writeTextAtomic(join(caseVideoDir(projectRoot, caseId), 'video-plan.json'), JSON.stringify(plan, null, 2) + '\n');
    return { plan, preview };
  });
}


function findOrCreateNarrationSegment(plan, scene) {
  if (!plan.audio || typeof plan.audio !== 'object') plan.audio = { voice: { voiceId: '', speed: null, emotion: '' }, narration: [], music: [], effects: [] };
  if (!Array.isArray(plan.audio.narration)) plan.audio.narration = [];
  let segment = plan.audio.narration.find((entry) => entry.sceneId === scene.id);
  if (!segment) {
    segment = {
      id: 'narration-' + scene.id, sceneId: scene.id, text: scene.narration || '',
      voiceId: '', speed: null, emotion: '', status: 'pending',
      estimatedSeconds: null, measuredSeconds: null, calibratedAt: '', file: '', updatedAt: '',
    };
    plan.audio.narration.push(segment);
  }
  return segment;
}

async function writeCaseVideoPlanWithLock(projectRoot, caseId, plan) {
  await writeTextAtomic(join(caseVideoDir(projectRoot, caseId), 'video-plan.json'), JSON.stringify(plan, null, 2) + '\n');
}

// 只改一段的音色/语速/情绪。空值表示沿用本案例或项目默认音色，不写回项目设置。
export async function updateCaseNarration(projectRoot, caseId, input) {
  if (!input || typeof input !== 'object' || typeof input.sceneId !== 'string' || !input.sceneId) throw new Error('invalid_narration_segment');
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCaseVideoPlan(projectRoot, caseId);
    const plan = current.plan;
    const scene = plan.scenes.find((entry) => entry.id === input.sceneId);
    if (!scene) throw new Error('scene_not_found');
    const segment = findOrCreateNarrationSegment(plan, scene);
    if ('text' in input) {
      if (typeof input.text !== 'string') throw new Error('invalid_narration_segment');
      segment.text = input.text.slice(0, 2000);
    }
    if ('voiceId' in input) {
      if (typeof input.voiceId !== 'string' || input.voiceId.length > 80) throw new Error('invalid_narration_segment');
      segment.voiceId = input.voiceId.trim();
    }
    if ('speed' in input) {
      if (input.speed === null || input.speed === '') segment.speed = null;
      else {
        const speed = Number(input.speed);
        if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) throw new Error('invalid_narration_segment');
        segment.speed = Math.round(speed * 100) / 100;
      }
    }
    if ('emotion' in input) {
      const emotion = typeof input.emotion === 'string' ? input.emotion.trim() : null;
      if (emotion === null || (emotion && !NARRATION_EMOTIONS.includes(emotion))) throw new Error('invalid_narration_segment');
      segment.emotion = emotion;
    }
    segment.updatedAt = new Date().toISOString();
    plan.updatedAt = segment.updatedAt;
    await writeCaseVideoPlanWithLock(projectRoot, caseId, plan);
    return { plan, segment, summary: summarizeCaseVideoPlan(plan) };
  });
}

// 用真实配音时长重排时间码：只动这一镜的结束秒，后续镜头与章节边界整体平移delta。
// 画面内容不变，所以已批准的静态样片与动态预览记录不作废；重新预览时按新时间码取帧。
export async function calibrateCaseNarrationTiming(projectRoot, caseId, input) {
  if (!input || typeof input !== 'object' || typeof input.sceneId !== 'string' || !input.sceneId) throw new Error('invalid_narration_timing');
  const measured = Number(input.measuredSeconds);
  if (!Number.isFinite(measured) || measured <= 0 || measured > 3600) throw new Error('invalid_narration_timing');
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCaseVideoPlan(projectRoot, caseId);
    const plan = current.plan;
    const sceneIndex = plan.scenes.findIndex((entry) => entry.id === input.sceneId);
    if (sceneIndex < 0) throw new Error('scene_not_found');
    const scene = plan.scenes[sceneIndex];
    const segment = findOrCreateNarrationSegment(plan, scene);
    if (!segment.text.trim() && !(scene.narration || '').trim()) throw new Error('scene_has_no_narration');
    const estimatedSeconds = round3(scene.endSeconds - scene.startSeconds);
    const measuredSeconds = round3(measured);
    const delta = round3(measuredSeconds - estimatedSeconds);
    if (delta !== 0) {
      scene.endSeconds = round3(scene.endSeconds + delta);
      for (let index = sceneIndex + 1; index < plan.scenes.length; index += 1) {
        plan.scenes[index].startSeconds = round3(plan.scenes[index].startSeconds + delta);
        plan.scenes[index].endSeconds = round3(plan.scenes[index].endSeconds + delta);
      }
      for (const chapter of plan.chapters) {
        const own = plan.scenes.filter((entry) => entry.chapterId === chapter.id);
        if (own.length) {
          chapter.startSeconds = round3(Math.min(...own.map((entry) => entry.startSeconds)));
          chapter.endSeconds = round3(Math.max(...own.map((entry) => entry.endSeconds)));
        }
      }
      plan.durationSeconds = round3(Math.max(...plan.scenes.map((entry) => entry.endSeconds)));
    }
    segment.estimatedSeconds = estimatedSeconds;
    segment.measuredSeconds = measuredSeconds;
    segment.status = 'calibrated';
    segment.calibratedAt = new Date().toISOString();
    segment.updatedAt = segment.calibratedAt;
    plan.updatedAt = segment.calibratedAt;
    await writeCaseVideoPlanWithLock(projectRoot, caseId, plan);
    return { plan, segment, summary: summarizeCaseVideoPlan(plan) };
  });
}

function cueVolumeOrThrow(value, errorCode) {
  if (value === undefined || value === null || value === '') return 0.8;
  const volume = Number(value);
  if (!Number.isFinite(volume) || volume < 0 || volume > 1) throw new Error(errorCode);
  return Math.round(volume * 100) / 100;
}

function cueRangeOrThrow(value, durationSeconds, errorCode) {
  if (value === undefined || value === null || value === '') return null;
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > durationSeconds) throw new Error(errorCode);
  return round3(seconds);
}

// 音乐 cue 保存到案例计划；写了原因/反馈、替换或停用时，才把这条选择记为项目经验。
// 经验只是供下个案例检索参考，不自动改任何案例的配置。
export async function updateCaseMusicCue(workspaceRoot, projectRoot, caseId, input) {
  if (!input || typeof input !== 'object' || typeof input.trackId !== 'string' || !input.trackId.trim() || input.trackId.length > 80) throw new Error('invalid_music_cue');
  let saved = null;
  await withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCaseVideoPlan(projectRoot, caseId);
    const plan = current.plan;
    if (!plan.audio || typeof plan.audio !== 'object') plan.audio = { voice: { voiceId: '', speed: null, emotion: '' }, narration: [], music: [], effects: [] };
    if (!Array.isArray(plan.audio.music)) plan.audio.music = [];
    const sceneId = typeof input.sceneId === 'string' ? input.sceneId.trim() : '';
    const chapterId = typeof input.chapterId === 'string' ? input.chapterId.trim() : '';
    if (sceneId && !plan.scenes.some((scene) => scene.id === sceneId)) throw new Error('scene_not_found');
    if (chapterId && !plan.chapters.some((chapter) => chapter.id === chapterId)) throw new Error('chapter_not_found');
    const startSeconds = cueRangeOrThrow(input.startSeconds, plan.durationSeconds, 'invalid_music_cue');
    const endSeconds = cueRangeOrThrow(input.endSeconds, plan.durationSeconds, 'invalid_music_cue');
    if (startSeconds !== null && endSeconds !== null && endSeconds <= startSeconds) throw new Error('invalid_music_cue');
    const action = MUSIC_CUE_ACTIONS.includes(input.action) ? input.action : (input.enabled === false ? 'disabled' : 'enabled');
    let cue = null;
    if (typeof input.id === 'string' && input.id) {
      cue = plan.audio.music.find((entry) => entry.id === input.id) || null;
      if (!cue) throw new Error('music_cue_not_found');
    }
    if (!cue) {
      cue = {
        id: 'music-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
        trackId: input.trackId.trim(), label: '', source: '', sceneId, chapterId, context: '',
        startSeconds, endSeconds, volume: 0.8, enabled: true, action,
        reason: '', feedback: '', updatedAt: '',
      };
      plan.audio.music.push(cue);
    } else {
      cue.trackId = input.trackId.trim();
      cue.sceneId = sceneId; cue.chapterId = chapterId;
      cue.startSeconds = startSeconds; cue.endSeconds = endSeconds;
      cue.action = action;
    }
    if ('label' in input) cue.label = typeof input.label === 'string' ? input.label.trim().slice(0, 200) : '';
    if ('source' in input) cue.source = typeof input.source === 'string' ? input.source.trim().slice(0, 2000) : '';
    if ('context' in input) cue.context = typeof input.context === 'string' ? input.context.trim().slice(0, 40) : cue.context;
    if ('volume' in input) cue.volume = cueVolumeOrThrow(input.volume, 'invalid_music_cue');
    if ('enabled' in input) cue.enabled = input.enabled !== false;
    if ('reason' in input) cue.reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 500) : '';
    if ('feedback' in input) cue.feedback = typeof input.feedback === 'string' ? input.feedback.trim().slice(0, 500) : '';
    cue.updatedAt = new Date().toISOString();
    plan.updatedAt = cue.updatedAt;
    await writeCaseVideoPlanWithLock(projectRoot, caseId, plan);
    saved = { plan, cue: { ...cue } };
  });
  let experience = null;
  const cue = saved.cue;
  if (cue.reason || cue.feedback || cue.action === 'replaced' || cue.action === 'disabled' || !cue.enabled) {
    experience = await recordAudioExperience(workspaceRoot, {
      scope: 'music', trackId: cue.trackId, context: cue.context, action: cue.action,
      reason: cue.reason, feedback: cue.feedback, enabled: cue.enabled,
      caseId, sceneId: cue.sceneId, chapterId: cue.chapterId,
    });
  }
  return { plan: saved.plan, cue, experience };
}

// 音效按「镜头 + 类型」一条。停用连续按键声只影响这一镜这一类，普通按钮点击声是独立的 click 类型。
export async function updateCaseEffectCue(workspaceRoot, projectRoot, caseId, input) {
  if (!input || typeof input !== 'object' || typeof input.sceneId !== 'string' || !input.sceneId) throw new Error('invalid_effect_cue');
  const kind = typeof input.kind === 'string' ? input.kind.trim() : '';
  if (!AUDIO_EFFECT_KINDS.includes(kind)) throw new Error('invalid_effect_cue');
  let saved = null;
  await withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCaseVideoPlan(projectRoot, caseId);
    const plan = current.plan;
    const scene = plan.scenes.find((entry) => entry.id === input.sceneId);
    if (!scene) throw new Error('scene_not_found');
    if (!plan.audio || typeof plan.audio !== 'object') plan.audio = { voice: { voiceId: '', speed: null, emotion: '' }, narration: [], music: [], effects: [] };
    if (!Array.isArray(plan.audio.effects)) plan.audio.effects = [];
    let cue = null;
    if (typeof input.id === 'string' && input.id) {
      cue = plan.audio.effects.find((entry) => entry.id === input.id) || null;
      if (!cue) throw new Error('effect_cue_not_found');
    }
    if (!cue) cue = plan.audio.effects.find((entry) => entry.sceneId === scene.id && entry.kind === kind) || null;
    if (!cue) {
      cue = {
        id: 'effect-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
        sceneId: scene.id, kind, label: '', volume: 0.8, enabled: true, context: '',
        reason: '', feedback: '', updatedAt: '',
      };
      plan.audio.effects.push(cue);
    }
    cue.sceneId = scene.id; cue.kind = kind;
    if ('label' in input) cue.label = typeof input.label === 'string' ? input.label.trim().slice(0, 200) : cue.label;
    if ('volume' in input) cue.volume = cueVolumeOrThrow(input.volume, 'invalid_effect_cue');
    if ('enabled' in input) cue.enabled = input.enabled !== false;
    if ('context' in input) cue.context = typeof input.context === 'string' ? input.context.trim().slice(0, 40) : cue.context;
    if ('reason' in input) cue.reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 500) : '';
    if ('feedback' in input) cue.feedback = typeof input.feedback === 'string' ? input.feedback.trim().slice(0, 500) : '';
    cue.updatedAt = new Date().toISOString();
    plan.updatedAt = cue.updatedAt;
    await writeCaseVideoPlanWithLock(projectRoot, caseId, plan);
    saved = { plan, cue: { ...cue } };
  });
  let experience = null;
  const cue = saved.cue;
  if (cue.reason || cue.feedback || !cue.enabled) {
    experience = await recordAudioExperience(workspaceRoot, {
      scope: 'effect', effectKind: cue.kind, context: cue.context,
      action: cue.enabled ? 'enabled' : 'disabled',
      reason: cue.reason, feedback: cue.feedback, enabled: cue.enabled,
      caseId, sceneId: cue.sceneId,
    });
  }
  return { plan: saved.plan, cue, experience };
}

export const CASE_RENDER_VERSIONS = ['silent', 'background', 'full'];

function renderPartPath(projectRoot, caseId, renderId, index) {
  return join(caseVideoDir(projectRoot, caseId), 'assets', 'renders', renderId + '.part-' + index);
}

function findCaseRender(plan, renderId) {
  const render = (plan.renders || []).find((entry) => entry.id === renderId);
  if (!render) throw new Error('render_not_found');
  return render;
}

function assertRenderBinding(plan, render) {
  const group = assertApprovedSampleGroup(plan);
  if (render.sampleGroupId !== group.id || render.sampleDigest !== group.approval.digest) throw new Error('render_stale');
  return group;
}

// 全片三版共用同一画面时间轴，只差声音内容。准备时绑当前批准样片组；没批准不能开始。
export async function prepareCaseRender(projectRoot, caseId, input) {
  const version = input && typeof input === 'object' ? input.version : '';
  if (!CASE_RENDER_VERSIONS.includes(version)) throw new Error('invalid_render_version');
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCaseVideoPlan(projectRoot, caseId);
    const plan = current.plan;
    const group = assertApprovedSampleGroup(plan);
    const music = Array.isArray(plan.audio?.music) ? plan.audio.music : [];
    const narration = Array.isArray(plan.audio?.narration) ? plan.audio.narration : [];
    const render = {
      id: 'render-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
      version, status: 'prepared',
      sampleGroupId: group.id, sampleGroupRevision: group.revision, sampleDigest: group.approval.digest,
      sourceRange: { startSeconds: 0, endSeconds: plan.durationSeconds },
      outputDurationSeconds: plan.durationSeconds,
      hasBackgroundAudio: music.some((cue) => cue.enabled && cue.source),
      hasNarrationAudio: narration.some((segment) => segment.file),
      chunkIndexes: [], totalChunks: null, bytesReceived: 0,
      file: '', checksum: '', audioStatus: '', audioNote: '', error: '',
      createdAt: new Date().toISOString(),
    };
    if (!Array.isArray(plan.renders)) plan.renders = [];
    plan.renders = [render, ...plan.renders].slice(0, 20);
    plan.updatedAt = render.createdAt;
    await writeCaseVideoPlanWithLock(projectRoot, caseId, plan);
    return { plan, render };
  });
}

// 分片边录边传：每片落盘为 .part-<index>，计划里只记已收到的序号。断点或取消清理都不会把残片当成片。
export async function recordCaseRenderChunk(projectRoot, caseId, renderId, input) {
  const index = Number(input?.index);
  const chunk = input?.chunk;
  if (!Number.isInteger(index) || index < 0 || index > 100000 || !Buffer.isBuffer(chunk) || !chunk.length || chunk.length > 8_000_000) throw new Error('invalid_render_chunk');
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCaseVideoPlan(projectRoot, caseId);
    const plan = current.plan;
    const render = findCaseRender(plan, renderId);
    assertRenderBinding(plan, render);
    if (render.status !== 'prepared' && render.status !== 'recording') throw new Error('render_not_ready');
    await mkdir(join(caseVideoDir(projectRoot, caseId), 'assets', 'renders'), { recursive: true });
    await writeTextAtomic(renderPartPath(projectRoot, caseId, renderId, index), chunk);
    if (!Array.isArray(render.chunkIndexes)) render.chunkIndexes = [];
    if (!render.chunkIndexes.includes(index)) render.chunkIndexes.push(index);
    render.chunkIndexes.sort((a, b) => a - b);
    render.bytesReceived = render.chunkIndexes.length;
    render.status = 'recording';
    plan.updatedAt = new Date().toISOString();
    await writeCaseVideoPlanWithLock(projectRoot, caseId, plan);
    return { plan, render };
  });
}

export async function finalizeCaseRender(projectRoot, caseId, renderId, input) {
  const totalChunks = Number(input?.totalChunks);
  if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > 100001) throw new Error('invalid_render_chunk');
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCaseVideoPlan(projectRoot, caseId);
    const plan = current.plan;
    const render = findCaseRender(plan, renderId);
    assertRenderBinding(plan, render);
    if (render.status !== 'prepared' && render.status !== 'recording') throw new Error('render_not_ready');
    const received = new Set(Array.isArray(render.chunkIndexes) ? render.chunkIndexes : []);
    for (let index = 0; index < totalChunks; index += 1) {
      if (!received.has(index)) throw new Error('render_incomplete');
    }
    const parts = [];
    for (let index = 0; index < totalChunks; index += 1) {
      parts.push(await readFile(renderPartPath(projectRoot, caseId, renderId, index)));
    }
    const video = Buffer.concat(parts);
    const checksum = createHash('sha256').update(video).digest('hex');
    const filename = renderId + '-' + checksum.slice(0, 8) + '.webm';
    await writeTextAtomic(join(caseVideoDir(projectRoot, caseId), 'assets', 'renders', filename), video);
    for (let index = 0; index < totalChunks; index += 1) {
      await unlink(renderPartPath(projectRoot, caseId, renderId, index)).catch(() => {});
    }
    render.status = 'ready';
    render.file = '/api/cases/' + caseId + '/video/assets/renders/' + filename;
    render.checksum = checksum;
    render.totalChunks = totalChunks;
    render.bytesReceived = video.length;
    render.audioStatus = input?.audioMixed === true ? 'mixed' : (input?.audioMixed === false ? 'unavailable' : '');
    render.audioNote = typeof input?.audioNote === 'string' ? input.audioNote.trim().slice(0, 500) : '';
    render.error = '';
    render.recordedAt = new Date().toISOString();
    plan.updatedAt = render.recordedAt;
    await writeCaseVideoPlanWithLock(projectRoot, caseId, plan);
    return { plan, render };
  });
}

export async function cancelCaseRender(projectRoot, caseId, renderId) {
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCaseVideoPlan(projectRoot, caseId);
    const plan = current.plan;
    const render = findCaseRender(plan, renderId);
    if (render.status === 'ready') throw new Error('render_not_ready');
    for (const index of Array.isArray(render.chunkIndexes) ? render.chunkIndexes : []) {
      await unlink(renderPartPath(projectRoot, caseId, renderId, index)).catch(() => {});
    }
    render.status = 'cancelled';
    render.error = '用户取消';
    render.updatedAt = new Date().toISOString();
    plan.updatedAt = render.updatedAt;
    await writeCaseVideoPlanWithLock(projectRoot, caseId, plan);
    return { plan, render };
  });
}

export async function selectCaseRender(projectRoot, caseId, renderId) {
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCaseVideoPlan(projectRoot, caseId);
    const plan = current.plan;
    const render = findCaseRender(plan, renderId);
    if (render.status !== 'ready') throw new Error('render_not_ready');
    plan.selectedRenderId = render.id;
    plan.selectedRenderAt = new Date().toISOString();
    plan.updatedAt = plan.selectedRenderAt;
    await writeCaseVideoPlanWithLock(projectRoot, caseId, plan);
    return { plan, render };
  });
}

export async function readCaseVideoAsset(projectRoot, caseId, kind, filename) {
  if (!['comparisons', 'samples', 'renders'].includes(kind)) throw new Error('invalid_case_video_asset');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(filename || '') || String(filename).includes('..')) throw new Error('invalid_case_video_asset');
  await readCase(projectRoot, caseId);
  const dir = resolve(join(caseVideoDir(projectRoot, caseId), 'assets', kind));
  const target = resolve(join(dir, filename));
  const rel = relative(dir, target);
  if (!rel || rel.startsWith('..') || rel.includes(':')) throw new Error('invalid_case_video_asset');
  if (!existsSync(target)) throw new Error('case_video_asset_not_found');
  const buffer = await readFile(target);
  const ext = filename.slice(filename.lastIndexOf('.')).toLowerCase();
  const contentType = ext === '.png' ? 'image/png' : ext === '.webm' ? 'video/webm' : ext === '.mp4' ? 'video/mp4' : ext === '.wav' ? 'audio/wav' : ext === '.mp3' ? 'audio/mpeg' : 'application/octet-stream';
  return { buffer, contentType, filename };
}
