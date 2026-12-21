import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeTextAtomic } from '../lib/atomic-write.mjs';
import { itemLockKey, withScopedLock } from '../lib/locks.mjs';
import { ensureWorkspace } from './items.mjs';

export const VIDEO_ARTIFACT_LIMIT = 50_000_000;

export const DEFAULT_RENDER_CODE = `// 每一帧由分镜数据驱动。修改此代码后点击“保存脚本”，再生成视频。
export function drawFrame(ctx, plan, seconds, width, height) {
  const scene = plan.scenes.find((entry) => seconds >= entry.startSeconds && seconds < entry.endSeconds) || plan.scenes[plan.scenes.length - 1];
  ctx.fillStyle = '#FFF9F7';
  ctx.fillRect(0, 0, width, height);
  if (!scene) return;
  const progress = (seconds - scene.startSeconds) / (scene.endSeconds - scene.startSeconds);
  ctx.fillStyle = '#FF2442';
  ctx.fillRect(0, 0, Math.max(8, width * progress), 14);
  ctx.fillStyle = '#262626';
  ctx.font = '600 64px "Microsoft YaHei", sans-serif';
  wrapText(ctx, scene.onScreenText || scene.pointTitle, 80, 220, width - 160, 88);
  ctx.fillStyle = '#6F6A67';
  ctx.font = '36px "Microsoft YaHei", sans-serif';
  wrapText(ctx, scene.visual, 80, 520, width - 160, 60);
  ctx.fillStyle = '#FF2442';
  ctx.font = '32px "Microsoft YaHei", sans-serif';
  ctx.fillText(scene.startSeconds + 's — ' + scene.endSeconds + 's', 80, height - 120);
}

function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
  let line = '';
  let lineY = y;
  for (const character of String(text)) {
    const test = line + character;
    if (ctx.measureText(test).width > maxWidth && line) {
      ctx.fillText(line, x, lineY);
      line = character;
      lineY += lineHeight;
    } else {
      line = test;
    }
  }
  if (line) ctx.fillText(line, x, lineY);
}
`;

export function extractCorePoints(content, limit = 8) {
  const lines = String(content || '').replace(/\r\n?/g, '\n').split('\n');
  const points = [];
  let fence = null;
  for (let index = 0; index < lines.length; index += 1) {
    const fenceMatch = lines[index].match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1][0];
      else if (fenceMatch[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const heading = lines[index].match(/^##\s+(.+?)\s*#*\s*$/);
    if (!heading) continue;
    const description = [];
    for (let next = index + 1; next < lines.length; next += 1) {
      const line = lines[next].trim();
      if (/^#{1,6}\s+/.test(line) || /^\s*(`{3,}|~{3,})/.test(lines[next])) break;
      if (line) description.push(line);
    }
    points.push({ title: heading[1].trim(), description: description.join(' ').trim() });
    if (points.length >= limit) break;
  }
  return points;
}

export function defaultVideoPlan(item) {
  const points = extractCorePoints(item.content);
  const usablePoints = points.length ? points : [{ title: item.title, description: item.summary || '围绕主题补充一个具体场景。' }];
  return {
    version: 1,
    title: item.title,
    durationSeconds: Math.max(15, usablePoints.length * 6),
    fps: 30,
    width: 1080,
    height: 1920,
    style: 'minimal',
    points: usablePoints,
    scenes: usablePoints.map((point, index) => ({
      id: `scene-${index + 1}`,
      startSeconds: index * 6,
      endSeconds: (index + 1) * 6,
      pointTitle: point.title,
      visual: point.description || point.title,
      narration: point.description || point.title,
      onScreenText: point.title,
    })),
    renderStatus: 'idle',
    artifactPath: '',
  };
}

export function normalizeVideoPlan(input, item) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_video_plan');
  if (!Array.isArray(input.points) || input.points.length > 30) throw new Error('invalid_video_plan');
  if (!Array.isArray(input.scenes) || input.scenes.length > 60) throw new Error('invalid_video_plan');
  const points = input.points.map((point) => {
    if (!point || typeof point.title !== 'string' || typeof point.description !== 'string') throw new Error('invalid_video_plan');
    return { title: point.title.slice(0, 200), description: point.description.slice(0, 20_000) };
  });
  const scenes = input.scenes.map((scene, index) => {
    if (!scene || typeof scene !== 'object') throw new Error('invalid_video_plan');
    const startSeconds = Number(scene.startSeconds);
    const endSeconds = Number(scene.endSeconds);
    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || startSeconds < 0 || endSeconds <= startSeconds) throw new Error('invalid_video_plan');
    return {
      id: typeof scene.id === 'string' && scene.id ? scene.id.slice(0, 100) : `scene-${index + 1}`,
      startSeconds,
      endSeconds,
      pointTitle: String(scene.pointTitle || '').slice(0, 200),
      visual: String(scene.visual || '').slice(0, 20_000),
      narration: String(scene.narration || '').slice(0, 20_000),
      onScreenText: String(scene.onScreenText || '').slice(0, 500),
    };
  });
  const chronologicalScenes = [...scenes].sort((left, right) => left.startSeconds - right.startSeconds);
  for (let index = 1; index < chronologicalScenes.length; index += 1) {
    if (chronologicalScenes[index].startSeconds < chronologicalScenes[index - 1].endSeconds) throw new Error('invalid_video_plan');
  }
  const width = Number(input.width);
  const height = Number(input.height);
  const fps = Number(input.fps);
  if (!Number.isInteger(width) || width < 320 || width > 1920) throw new Error('invalid_video_plan');
  if (!Number.isInteger(height) || height < 320 || height > 1920) throw new Error('invalid_video_plan');
  if (!Number.isInteger(fps) || fps < 12 || fps > 60) throw new Error('invalid_video_plan');
  return {
    version: 1,
    title: String(input.title || item.title).slice(0, 200),
    durationSeconds: scenes.length ? Math.max(...scenes.map((scene) => scene.endSeconds)) : Number(input.durationSeconds) || 15,
    fps,
    width,
    height,
    style: input.style === 'bold' ? 'bold' : 'minimal',
    points,
    scenes,
    renderStatus: ['idle', 'rendering', 'ready', 'error'].includes(input.renderStatus) ? input.renderStatus : 'idle',
    artifactPath: typeof input.artifactPath === 'string' ? input.artifactPath.slice(0, 500) : '',
    renderError: typeof input.renderError === 'string' ? input.renderError.slice(0, 2000) : '',
  };
}

export async function readVideo(projectRoot, itemId, item) {
  const workspaceDir = join(projectRoot, itemId);
  const planPath = join(workspaceDir, 'video-plan.json');
  const codePath = join(workspaceDir, 'render.js');
  const artifactPath = join(workspaceDir, 'assets/video.webm');
  let plan = defaultVideoPlan(item);
  if (existsSync(planPath)) {
    const saved = JSON.parse(await readFile(planPath, 'utf8'));
    plan = normalizeVideoPlan(saved, item);
  }
  const code = existsSync(codePath) ? await readFile(codePath, 'utf8') : DEFAULT_RENDER_CODE;
  const artifactExists = existsSync(artifactPath);
  if (artifactExists) {
    plan.artifactPath = `20_Projects/${itemId}/assets/video.webm`;
    if (!['ready', 'rendering'].includes(plan.renderStatus)) plan.renderStatus = 'ready';
  }
  return { item_id: itemId, plan, code, artifact_url: artifactExists ? `/api/items/${itemId}/video/artifact` : '', artifact_exists: artifactExists };
}

export async function saveVideo(projectRoot, itemId, item, input) {
  return withScopedLock(itemLockKey(projectRoot, itemId), async () => {
    const workspaceDir = await ensureWorkspace(projectRoot, itemId, item);
    const plan = normalizeVideoPlan(input.plan, item);
    if (typeof input.code !== 'string' || input.code.length > 500_000) throw new Error('invalid_video_code');
    await writeTextAtomic(join(workspaceDir, 'video-plan.json'), `${JSON.stringify(plan, null, 2)}\n`);
    await writeTextAtomic(join(workspaceDir, 'render.js'), input.code);
    return readVideo(projectRoot, itemId, item);
  });
}

export async function updateVideoStatus(projectRoot, itemId, item, input) {
  return withScopedLock(itemLockKey(projectRoot, itemId), async () => {
    const renderStatus = input?.renderStatus;
    const artifactPath = typeof input?.artifactPath === 'string' ? input.artifactPath : '';
    if (!['idle', 'rendering', 'ready', 'error'].includes(renderStatus)) throw new Error('invalid_video_plan');
    const workspaceDir = join(projectRoot, itemId);
    const planPath = join(workspaceDir, 'video-plan.json');
    const current = existsSync(planPath) ? JSON.parse(await readFile(planPath, 'utf8')) : defaultVideoPlan(item);
    const plan = normalizeVideoPlan({ ...current, renderStatus, artifactPath }, item);
    await mkdir(workspaceDir, { recursive: true });
    await writeTextAtomic(planPath, `${JSON.stringify(plan, null, 2)}\n`);
    return plan;
  });
}
