// Processing engine: Real-ESRGAN neural super-resolution plus the FFmpeg
// interpolation/sharpen channel, with an output integrity check that catches a
// corrupted model instead of silently shipping broken frames.

import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { analyzeRgb } from './metrics.mjs';
import { ffmpeg, ffmpegSummary, parseSsim, probeImageSize, run } from './util.mjs';

export const TARGETS = { '720p': 720, '1080p': 1080, '1440p': 1440, '2160p': 2160 };
export const SCALE_ALGOS = ['lanczos', 'bicubic', 'spline', 'epx', 'neighbor'];
export const MODEL_LABELS = {
  'realesr-animevideov3': 'Real-ESRGAN animevideov3（视频专用，2x/3x/4x）',
  'realesrgan-x4plus': 'Real-ESRGAN x4plus（通用写实，固定 4x）',
  'realesrgan-x4plus-anime': 'Real-ESRGAN x4plus-anime（动画/插画，固定 4x）',
};

// A genuine neural reconstruction deviates from a plain interpolation far more
// than a flat 0.9 floor allowed: Real-ESRGAN x4plus scores ~0.87 against a
// lanczos reference, so the old threshold flagged every real super-resolution
// as a "broken model" and silently fell back to the sharpen channel. The
// block-displacement check below is the actual corruption detector, so the
// SSIM gate only has to separate "reconstructed" from "broken".
const MODEL_MIN_SSIM = {
  'realesr-animevideov3': 0.9,
  'realesrgan-x4plus': 0.84,
  'realesrgan-x4plus-anime': 0.82,
  'realesrnet-x4plus': 0.84,
};

export const DEFAULT_PROFILE = {
  id: 'default',
  name: '标准短剧 1080p',
  target: '1080p',
  customTarget: { width: 1920, height: 1080 },
  channel: 'both',
  aiModel: 'realesr-animevideov3',
  aiScale: 'auto',
  fastAlgo: 'lanczos',
  sharpen: { radius: 5, amount: 1.0, threshold: 0 },
  container: 'mp4',
  videoCodec: 'libx264',
  crf: 18,
  preset: 'medium',
  keep: { fps: true, audio: true, metadata: true, subtitles: false },
  audio: { codec: 'aac', bitrate: '192k' },
  autoFallback: true,
  minSsim: 0.9,
  outputRoot: 'D:/超分输出',
};

export function computeTarget(meta, profile) {
  const shortSide = profile.target === 'custom'
    ? Math.min(profile.customTarget.width, profile.customTarget.height)
    : TARGETS[profile.target];
  const srcShort = Math.min(meta.displayWidth, meta.displayHeight);
  const srcLong = Math.max(meta.displayWidth, meta.displayHeight);
  const landscape = meta.displayWidth >= meta.displayHeight;
  const ratio = shortSide / srcShort;
  const width = landscape ? Math.round(srcLong * ratio) : shortSide;
  const height = landscape ? shortSide : Math.round(srcLong * ratio);
  return {
    width: width - (width % 2),
    height: height - (height % 2),
    shortSide,
    ratio: Number(ratio.toFixed(4)),
    needsUpscale: srcShort < shortSide,
  };
}

// The 4x models ship as a single fixed-4x weight set, so they always run at 4x.
const FIXED_SCALE_MODELS = new Set(['realesrgan-x4plus', 'realesrgan-x4plus-anime', 'realesrnet-x4plus']);

export function pickAiScale(meta, target, profile) {
  if (profile.aiScale !== 'auto') return Number(profile.aiScale);
  if (FIXED_SCALE_MODELS.has(profile.aiModel)) return 4;
  const srcShort = Math.min(meta.displayWidth, meta.displayHeight);
  for (const candidate of [2, 3, 4]) {
    if (srcShort * candidate >= target.shortSide) return candidate;
  }
  return 4;
}

export class Engine {
  constructor(pluginRoot, dataDir, tools) {
    this.vendoredDir = join(pluginRoot, 'miniapp/node/engine/realesrgan');
    this.dataDir = dataDir;
    this.tools = tools;
    this.externalDir = null;
    this.lastError = null;
  }

  setExternalEngine(dir) {
    this.externalDir = dir && existsSync(join(dir, 'realesrgan-ncnn-vulkan.exe')) ? dir : null;
  }

  resolveEngine() {
    if (this.externalDir) {
      const models = existsSync(join(this.externalDir, 'models'))
        ? join(this.externalDir, 'models')
        : this.externalDir;
      return { exe: join(this.externalDir, 'realesrgan-ncnn-vulkan.exe'), models, dir: this.externalDir };
    }
    return {
      exe: join(this.vendoredDir, 'realesrgan-ncnn-vulkan.exe'),
      models: join(this.vendoredDir, 'models'),
      dir: this.vendoredDir,
    };
  }

  async status() {
    const resolved = this.resolveEngine();
    const exeOk = existsSync(resolved.exe);
    const modelsOk = existsSync(resolved.models);
    const models = [];
    if (modelsOk) {
      const entries = await readdir(resolved.models).catch(() => []);
      for (const entry of entries) {
        if (!entry.endsWith('.param')) continue;
        const stem = entry.replace(/\.param$/, '');
        if (stem.endsWith('-x2') || stem.endsWith('-x3') || stem.endsWith('-x4')) {
          models.push(stem.replace(/-x[234]$/, ''));
        } else {
          models.push(stem);
        }
      }
    }
    return {
      available: exeOk && modelsOk,
      exeOk,
      modelsOk,
      models: Array.from(new Set(models)).sort(),
      source: this.externalDir ? 'external' : 'bundled',
      dir: resolved.dir,
      lastError: this.lastError,
    };
  }

  async superResolve(inputPng, outputPng, { model, scale, signal }) {
    const resolved = this.resolveEngine();
    if (!existsSync(resolved.exe)) {
      throw new Error('Real-ESRGAN 引擎不可用：未找到可执行文件');
    }
    const args = [
      '-i', inputPng,
      '-o', outputPng,
      '-s', String(scale),
      '-n', model,
      '-m', resolved.models,
      '-f', 'png',
      // Keep the upstream default thread split: with a single processing thread the
      // 4x models die with an access violation on some Intel Vulkan drivers.
      '-j', '1:2:2',
    ];
    try {
      await run(resolved.exe, args, { signal, cwd: resolved.dir });
    } catch (error) {
      this.lastError = error.message;
      throw error;
    }
  }

  // ---- frame helpers -----------------------------------------------------

  async extractFrame(srcPath, timestamp, outPng, tools, signal) {
    await ffmpeg([
      '-y', '-ss', String(Number(timestamp).toFixed(3)),
      '-i', srcPath,
      '-frames:v', '1',
      outPng,
    ], tools, { signal });
  }

  async renderVariant(srcPng, outPng, { width, height, algo, sharpen }, tools, signal) {
    const filters = [`scale=${width}:${height}:flags=${algo}`];
    if (sharpen && sharpen.amount > 0) {
      filters.push(`unsharp=${sharpen.radius}:${sharpen.radius}:${sharpen.amount}:${sharpen.radius}:${sharpen.radius}:${sharpen.threshold}`);
    }
    await ffmpeg(['-y', '-i', srcPng, '-vf', filters.join(','), outPng], tools, { signal });
  }

  async toRaw(pngPath, rawPath, tools, signal) {
    await ffmpeg(['-y', '-i', pngPath, '-f', 'rawvideo', '-pix_fmt', 'rgb24', rawPath], tools, { signal });
    const buffer = await readFile(rawPath);
    return buffer;
  }

  // Detects the block-displacement failure mode of a corrupted model: after
  // averaging 32x32 blocks, genuine detail differences vanish while displaced
  // content stays large.
  static blockDifference(a, b, width, height, blocks = 32) {
    const stepX = Math.max(1, Math.floor(width / blocks));
    const stepY = Math.max(1, Math.floor(height / blocks));
    let total = 0;
    let count = 0;
    for (let by = 0; by + stepY <= height; by += stepY) {
      for (let bx = 0; bx + stepX <= width; bx += stepX) {
        let sa = 0;
        let sb = 0;
        let n = 0;
        for (let y = 0; y < stepY; y += 1) {
          for (let x = 0; x < stepX; x += 1) {
            const i = ((by + y) * width + (bx + x)) * 3;
            sa += 0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2];
            sb += 0.299 * b[i] + 0.587 * b[i + 1] + 0.114 * b[i + 2];
            n += 1;
          }
        }
        total += Math.abs(sa / n - sb / n);
        count += 1;
      }
    }
    return count ? total / count : 0;
  }

  async verifySuperFrame(srcPng, srPng, workDir, tools, signal, options = {}) {
    // The reference must be built at the SR OUTPUT size, otherwise the two
    // streams being compared have different dimensions and the check is void.
    const { width, height } = await probeImageSize(srPng, tools);
    if (!width || !height) return { ok: false, ssim: null, blockDiff: null, reason: '无法读取超分帧尺寸' };

    const refPng = join(workDir, 'verify-ref.png');
    await ffmpeg(['-y', '-i', srcPng, '-vf', `scale=${width}:${height}:flags=lanczos`, refPng], tools, { signal });
    const summary = await ffmpegSummary([
      '-i', refPng, '-i', srPng,
      '-lavfi', '[0:v][1:v]ssim',
      '-f', 'null', 'NUL',
    ], tools, { signal });
    const ssim = parseSsim(summary.stderr);

    const refRaw = await this.toRaw(refPng, join(workDir, 'verify-ref.raw'), tools, signal);
    const srRaw = await this.toRaw(srPng, join(workDir, 'verify-sr.raw'), tools, signal);
    const blockDiff = Engine.blockDifference(refRaw, srRaw, width, height);
    const modelFloor = MODEL_MIN_SSIM[options.model] ?? 0.85;
    const minSsim = Math.min(Number(options.minSsim ?? 0.9), modelFloor);
    const maxBlockDiff = Number(options.maxBlockDiff ?? 12);
    const ok = (ssim !== null && ssim >= minSsim) && blockDiff < maxBlockDiff;
    return {
      ok,
      ssim,
      blockDiff: Number(blockDiff.toFixed(3)),
      minSsim,
      maxBlockDiff,
      reason: ok ? '' : `完整性校验未通过（要求 SSIM ≥ ${minSsim} 且块差 < ${maxBlockDiff}）`,
    };
  }
}
