import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';

export function previewWindowBounds(area) {
  if (!area || ![area.x, area.y, area.width, area.height].every(Number.isFinite) ||
      Math.abs(area.x) > 100_000 || Math.abs(area.y) > 100_000 ||
      area.width < 200 || area.height < 180 || area.width > 16_000 || area.height > 16_000) {
    return { width: 840, height: 480 };
  }
  const width = Math.round(Math.min(area.width, Math.max(360, area.width / 2)));
  const height = Math.round(Math.min(area.height, Math.max(260, area.height / 2)));
  return { width, height, x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2) };
}

export function createPreviewLauncher(dataDir, spawnProcess = spawn) {
  const profile = join(dataDir, 'delivery-preview-browser');
  let edge;
  return async ({ url, bounds }) => {
    if (process.platform !== 'win32') throw new Error('preview_window_unavailable');
    if (!edge) {
      for (const root of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]) {
        if (!root) continue;
        const candidate = join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
        if ((await stat(candidate).catch(() => null))?.isFile()) { edge = candidate; break; }
      }
    }
    if (!edge) throw new Error('preview_window_unavailable');
    const position = Number.isFinite(bounds.x) && Number.isFinite(bounds.y)
      ? [`--window-position=${bounds.x},${bounds.y}`] : [];
    const child = spawnProcess(edge, [
      `--app=${url}`, `--user-data-dir=${profile}`, `--window-size=${bounds.width},${bounds.height}`, ...position,
      '--no-first-run', '--no-default-browser-check', '--disable-background-mode',
    ], { stdio: 'ignore', windowsHide: false });
    await once(child, 'spawn');
    child.unref();
  };
}
