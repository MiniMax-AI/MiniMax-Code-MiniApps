// Shared process + media helpers. All external tools run through argument arrays
// so no page input is ever interpolated into a shell command.

import { spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const MAX_BUFFER = 32 * 1024 * 1024;

export class ToolError extends Error {
  constructor(message, detail = {}) {
    super(message);
    this.name = 'ToolError';
    Object.assign(this, detail);
  }
}

export function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      windowsHide: true,
      cwd: options.cwd,
      env: options.env ? { ...process.env, ...options.env } : process.env,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };

    child.stdout.on('data', (chunk) => {
      if (stdout.length < MAX_BUFFER) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < MAX_BUFFER) stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      if (error.code === 'ENOENT') {
        finish(reject, new ToolError(`找不到可执行文件: ${command}`, { code: 'ENOENT', command }));
        return;
      }
      finish(reject, error);
    });
    child.on('close', (code) => {
      if (options.signal?.aborted) {
        finish(reject, new ToolError('任务已取消', { code: 'CANCELLED' }));
        return;
      }
      if (code === 0) {
        finish(resolve, { stdout, stderr, code });
        return;
      }
      finish(reject, new ToolError(
        `${command} 退出码 ${code}`,
        { code: 'EXIT', exitCode: code, stderr: stderr.slice(-4000), stdout: stdout.slice(-4000) },
      ));
    });

    if (options.signal) {
      if (options.signal.aborted) {
        child.kill();
        finish(reject, new ToolError('任务已取消', { code: 'CANCELLED' }));
        return;
      }
      options.signal.addEventListener('abort', () => {
        child.kill();
        finish(reject, new ToolError('任务已取消', { code: 'CANCELLED' }));
      }, { once: true });
    }
  });
}

// ---------------------------------------------------------------- tool lookup

const toolCache = new Map();

function wingetSearchDirs() {
  const dirs = [];
  const base = join(homedir(), 'AppData', 'Local', 'Microsoft', 'WinGet', 'Packages');
  if (!existsSync(base)) return dirs;
  let entries = [];
  try {
    entries = readdirSync(base);
  } catch {
    return dirs;
  }
  for (const entry of entries) {
    dirs.push(join(base, entry, 'ffmpeg-8.1.2-full_build', 'bin'));
    dirs.push(join(base, entry, 'ffmpeg-7.1-full_build', 'bin'));
    dirs.push(join(base, entry, 'ffmpeg-full_build', 'bin'));
  }
  return dirs;
}

export async function resolveTool(name, override) {
  const key = override ? `${name}:${override}` : name;
  if (toolCache.has(key)) return toolCache.get(key);
  const promise = (async () => {
    if (override) {
      if (existsSync(override)) return override;
      throw new ToolError(`指定的 ${name} 路径不存在: ${override}`, { code: 'ENOENT' });
    }
    try {
      const { stdout } = await run('where.exe', [name]);
      const first = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)[0];
      if (first) return first;
    } catch {
      // fall through to filesystem search
    }
    for (const dir of wingetSearchDirs()) {
      const candidate = join(dir, `${name}.exe`);
      if (existsSync(candidate)) return candidate;
    }
    return name;
  })();
  toolCache.set(key, promise);
  return promise;
}

export function resetToolCache() {
  toolCache.clear();
}

// ------------------------------------------------------------------- ffprobe

export async function probeVideo(file, tools) {
  const ffprobe = await resolveTool('ffprobe', tools?.ffprobe);
  const { stdout } = await run(ffprobe, [
    '-v', 'error',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    file,
  ]);
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new ToolError('无法解析 ffprobe 输出', { code: 'PARSE' });
  }
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const video = streams.find((s) => s.codec_type === 'video');
  const audios = streams.filter((s) => s.codec_type === 'audio');
  const subtitles = streams.filter((s) => s.codec_type === 'subtitle');
  const format = parsed.format || {};
  if (!video) throw new ToolError('文件中没有视频流', { code: 'NO_VIDEO' });

  const rotation = readRotation(video);
  const { width, height } = video;
  const swap = rotation === 90 || rotation === 270;
  const fps = parseRate(video.avg_frame_rate) || parseRate(video.r_frame_rate) || 0;
  const duration = Number(format.duration || video.duration || 0);
  const frameCount = Number(video.nb_frames || 0)
    || (duration && fps ? Math.round(duration * fps) : 0);

  return {
    width,
    height,
    displayWidth: swap ? height : width,
    displayHeight: swap ? width : height,
    rotation,
    fps: Number(fps.toFixed(4)),
    duration: Number(duration.toFixed(3)),
    frameCount,
    videoCodec: video.codec_name || '',
    pixFmt: video.pix_fmt || '',
    colorSpace: video.color_space || '',
    colorPrimaries: video.color_primaries || '',
    colorTransfer: video.color_transfer || '',
    bitDepth: (video.bits_per_raw_sample || 0) + 0 || pixDepth(video.pix_fmt),
    audioStreams: audios.length,
    audioCodec: audios[0]?.codec_name || '',
    audioChannels: audios[0]?.channels || 0,
    audioSampleRate: Number(audios[0]?.sample_rate || 0),
    subtitleStreams: subtitles.length,
    subtitleCodecs: subtitles.map((s) => s.codec_name || '').filter(Boolean),
    formatName: format.format_name || '',
    bitRate: Number(format.bit_rate || 0),
    size: Number(format.size || 0),
  };
}

function pixDepth(pixFmt) {
  if (!pixFmt) return 8;
  if (pixFmt.includes('16le') || pixFmt.includes('16be')) return 16;
  return 8;
}

function readRotation(video) {
  const side = Array.isArray(video.side_data_list) ? video.side_data_list : [];
  for (const entry of side) {
    if (entry.rotation !== undefined && entry.rotation !== null) {
      const raw = Number(entry.rotation);
      return ((Math.round(raw) % 360) + 360) % 360;
    }
  }
  const tags = video.tags || {};
  if (tags.rotate !== undefined) return ((Math.round(Number(tags.rotate)) % 360) + 360) % 360;
  return 0;
}

function parseRate(rate) {
  if (!rate || typeof rate !== 'string') return 0;
  const [num, den] = rate.split('/').map(Number);
  if (!den) return Number(rate) || 0;
  return num / den;
}

// -------------------------------------------------------------------- ffmpeg

export async function ffmpeg(args, tools, options = {}) {
  const ffmpeg = await resolveTool('ffmpeg', tools?.ffmpeg);
  return run(ffmpeg, ['-hide_banner', '-nostdin', ...args], options);
}

// Runs ffmpeg and returns its stderr instead of throwing, so callers can parse
// the trailing summary line (used for the SSIM score).
export async function ffmpegSummary(args, tools, options = {}) {
  const ffmpeg = await resolveTool('ffmpeg', tools?.ffmpeg);
  try {
    const result = await run(ffmpeg, ['-hide_banner', '-nostdin', ...args], options);
    return { stdout: result.stdout, stderr: result.stderr, code: 0 };
  } catch (error) {
    if (error.code === 'CANCELLED') throw error;
    return { stdout: error.stdout || '', stderr: error.stderr || '', code: error.exitCode ?? -1 };
  }
}

export function parseSsim(stderr) {
  const match = /All:([0-9.]+)/.exec(stderr || '');
  return match ? Number(match[1]) : null;
}

export function parseVmaf(stderr) {
  const match = /VMAF score:\s*([0-9.]+)/.exec(stderr || '');
  return match ? Number(match[1]) : null;
}

export async function probeImageSize(file, tools) {
  const ffprobe = await resolveTool('ffprobe', tools?.ffprobe);
  const { stdout } = await run(ffprobe, [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height',
    '-of', 'csv=p=0',
    file,
  ]);
  const [width, height] = stdout.trim().split(',').map((value) => Number(value.trim()));
  return { width: width || 0, height: height || 0 };
}

export function safeStat(file) {
  try {
    const stats = statSync(file);
    return { size: stats.size, mtimeMs: stats.mtimeMs };
  } catch {
    return null;
  }
}
