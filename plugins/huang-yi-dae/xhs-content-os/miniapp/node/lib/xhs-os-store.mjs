import { existsSync } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { readJsonFile, writeTextAtomic } from './atomic-write.mjs';

export const XHS_OS_DIR = '.xhs-os';
export const WORKSPACE_INDEX_FILE = 'workspace-index.json';
export const LEGACY_WORKSPACE_ROOT_FILE = 'workspace-root.json';
export const MAX_RECENT_WORKSPACES = 5;

export const DEFAULT_PROJECT_SETTINGS = Object.freeze({
  version: 1,
  materialExtractMode: 'auto',
  materialExtractRateLimitPerMin: 10,
  narrationVoiceId: '',
  narrationSpeed: 1,
  narrationEmotion: 'neutral',
});

export const NARRATION_EMOTIONS = Object.freeze(['neutral', 'calm', 'warm', 'energetic', 'serious']);

export function xhsOsPaths(workspaceRoot) {
  const root = join(workspaceRoot, XHS_OS_DIR);
  return {
    root,
    settingsPath: join(root, 'settings.json'),
    sessionsDir: join(root, 'sessions'),
    historyDir: join(root, 'history'),
    libraryDir: join(root, 'library'),
  };
}

function normalizeRecentRoots(roots, currentRoot) {
  const ordered = [];
  const seen = new Set();
  for (const raw of [currentRoot, ...(Array.isArray(roots) ? roots : [])]) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const normalized = resolve(raw.trim());
    const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
    if (seen.has(key)) continue;
    seen.add(key);
    ordered.push(normalized);
    if (ordered.length >= MAX_RECENT_WORKSPACES) break;
  }
  return ordered;
}

export async function readWorkspaceIndex(dataDir, fallbackRoot) {
  const indexPath = join(dataDir, WORKSPACE_INDEX_FILE);
  const indexData = await readJsonFile(indexPath, null);
  if (indexData && typeof indexData.currentRoot === 'string' && indexData.currentRoot.trim()) {
    const candidate = resolve(indexData.currentRoot.trim());
    const currentRoot = existsSync(join(candidate, '10_Items')) ? candidate : fallbackRoot;
    return {
      version: 1,
      currentRoot,
      recentRoots: normalizeRecentRoots(indexData.recentRoots, currentRoot),
      migratedLegacyCopilot: Boolean(indexData.migratedLegacyCopilot),
    };
  }

  const legacyPath = join(dataDir, LEGACY_WORKSPACE_ROOT_FILE);
  const legacyData = await readJsonFile(legacyPath, null);
  if (legacyData && typeof legacyData.workspaceRoot === 'string' && legacyData.workspaceRoot.trim()) {
    const candidate = resolve(legacyData.workspaceRoot.trim());
    const currentRoot = existsSync(join(candidate, '10_Items')) ? candidate : fallbackRoot;
    return {
      version: 1,
      currentRoot,
      recentRoots: normalizeRecentRoots([], currentRoot),
      migratedLegacyCopilot: false,
    };
  }

  return {
    version: 1,
    currentRoot: fallbackRoot,
    recentRoots: normalizeRecentRoots([], fallbackRoot),
    migratedLegacyCopilot: false,
  };
}

export async function saveWorkspaceIndex(dataDir, workspaceRoot) {
  const normalized = resolve(workspaceRoot);
  const previous = await readWorkspaceIndex(dataDir, normalized).catch(() => ({
    version: 1,
    currentRoot: normalized,
    recentRoots: [],
    migratedLegacyCopilot: false,
  }));
  const next = {
    version: 1,
    currentRoot: normalized,
    recentRoots: normalizeRecentRoots(previous.recentRoots, normalized),
    migratedLegacyCopilot: Boolean(previous.migratedLegacyCopilot),
  };
  await mkdir(dataDir, { recursive: true });
  await writeTextAtomic(join(dataDir, WORKSPACE_INDEX_FILE), `${JSON.stringify(next, null, 2)}\n`);
  await writeTextAtomic(join(dataDir, LEGACY_WORKSPACE_ROOT_FILE), `${JSON.stringify({ workspaceRoot: normalized }, null, 2)}\n`);
  return next;
}

export function normalizeProjectSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const mode = source.materialExtractMode;
  if (mode !== undefined && mode !== 'auto' && mode !== 'manual') {
    throw new Error('invalid_project_settings');
  }
  const narrationVoiceId = source.narrationVoiceId === undefined ? DEFAULT_PROJECT_SETTINGS.narrationVoiceId : source.narrationVoiceId;
  if (typeof narrationVoiceId !== 'string' || narrationVoiceId.length > 80) {
    throw new Error('invalid_project_settings');
  }
  const narrationSpeed = source.narrationSpeed === undefined ? DEFAULT_PROJECT_SETTINGS.narrationSpeed : Number(source.narrationSpeed);
  if (!Number.isFinite(narrationSpeed) || narrationSpeed < 0.5 || narrationSpeed > 2) {
    throw new Error('invalid_project_settings');
  }
  const narrationEmotion = source.narrationEmotion === undefined ? DEFAULT_PROJECT_SETTINGS.narrationEmotion : source.narrationEmotion;
  if (!NARRATION_EMOTIONS.includes(narrationEmotion)) {
    throw new Error('invalid_project_settings');
  }
  return {
    version: 1,
    materialExtractMode: mode ?? DEFAULT_PROJECT_SETTINGS.materialExtractMode,
    materialExtractRateLimitPerMin: DEFAULT_PROJECT_SETTINGS.materialExtractRateLimitPerMin,
    narrationVoiceId: narrationVoiceId.trim(),
    narrationSpeed: Math.round(narrationSpeed * 100) / 100,
    narrationEmotion,
  };
}

export async function readProjectSettings(workspaceRoot) {
  const { settingsPath } = xhsOsPaths(workspaceRoot);
  const raw = await readJsonFile(settingsPath, null);
  if (!raw) return { ...DEFAULT_PROJECT_SETTINGS };
  try {
    return normalizeProjectSettings(raw);
  } catch {
    return { ...DEFAULT_PROJECT_SETTINGS };
  }
}

export async function saveProjectSettings(workspaceRoot, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('invalid_project_settings');
  }
  const current = await readProjectSettings(workspaceRoot);
  const next = normalizeProjectSettings({ ...current, ...patch });
  const { settingsPath } = xhsOsPaths(workspaceRoot);
  await writeTextAtomic(settingsPath, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

// 只读当前正式 SOP 版本号，供案例创建时盖章；文件不存在或损坏时按 0（尚未采纳任何版本）。
export async function readSopCurrentRevision(workspaceRoot) {
  try {
    const { settingsPath } = xhsOsPaths(workspaceRoot);
    const sopPath = join(settingsPath, '..', 'library', 'sop.json');
    const raw = await readJsonFile(sopPath, null);
    const revision = Number(raw?.currentRevision);
    return Number.isInteger(revision) && revision > 0 ? revision : 0;
  } catch {
    return 0;
  }
}

export async function ensureProjectDirs(workspaceRoot) {
  const paths = xhsOsPaths(workspaceRoot);
  await mkdir(paths.sessionsDir, { recursive: true });
  await mkdir(paths.historyDir, { recursive: true });
  return paths;
}

export function templateWorkspaceRoot(dataDir) {
  return join(dataDir, 'workspace');
}

// 首启模板工作区：陌生用户安装后没有既有目录时，在注入的 dataDir 下建好标准骨架，
// 避免因找不到 10_Items 而空库/报错，也避免把作者本机路径写进分发包。
export async function ensureTemplateWorkspace(workspaceRoot) {
  const paths = xhsOsPaths(workspaceRoot);
  const dirs = [
    join(workspaceRoot, '10_Items'),
    join(workspaceRoot, '15_Materials'),
    join(workspaceRoot, '20_Projects'),
    paths.root,
    paths.sessionsDir,
    paths.historyDir,
    paths.libraryDir,
  ];
  for (const dir of dirs) {
    await mkdir(dir, { recursive: true });
  }
  return workspaceRoot;
}

// 首次启动时，在用户选定目录之前，只使用 dataDir 下的模板工作区。
// 不再探测 pluginRoot/../.. 或 process.cwd()：按 README 的安装路径
// ~/.minimax/plugins/xhs-content-os/，上两级就是 ~/.minimax，
// 那样保存的笔记与 .xhs-os 设置、日志都会落到用户没有选择过的目录。
export function defaultWorkspaceRoot(context) {
  const dataDir = typeof context?.dataDir === 'string' ? context.dataDir.trim() : '';
  if (!dataDir) {
    // dataDir 由宿主注入，是唯一被允许的默认落点。缺失时直接报错，
    // 不猜测任何目录，避免把内容写进用户未选择的位置。
    throw new Error('data_dir_required');
  }
  return templateWorkspaceRoot(dataDir);
}

export function rootsFromWorkspaceRoot(workspaceRoot) {
  return {
    workspaceRoot,
    itemRoot: join(workspaceRoot, '10_Items'),
    materialRoot: join(workspaceRoot, '15_Materials'),
    projectRoot: join(workspaceRoot, '20_Projects'),
    skillRoot: join(workspaceRoot, '.minimax/skills'),
    xhsOs: xhsOsPaths(workspaceRoot),
  };
}

export async function validateWorkspaceRoot(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('invalid_workspace_root');
  const workspaceRoot = resolve(value.trim());
  const info = await stat(workspaceRoot);
  if (!info.isDirectory()) throw new Error('invalid_workspace_root');
  const itemInfo = await stat(join(workspaceRoot, '10_Items'));
  if (!itemInfo.isDirectory()) throw new Error('workspace_items_missing');
  return workspaceRoot;
}
