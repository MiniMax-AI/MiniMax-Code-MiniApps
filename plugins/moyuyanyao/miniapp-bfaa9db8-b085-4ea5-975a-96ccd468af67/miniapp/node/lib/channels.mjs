// Channel implementations: the fast interpolation path (single ffmpeg pass)
// and the neural path (chunked per-frame Real-ESRGAN).

import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { ffmpeg, ffmpegSummary, parseSsim } from './util.mjs';

export function buildVideoArgs({ profile, target, srcPath, outPath, meta }) {
  const args = ['-y', '-i', srcPath];
  const filters = [];
  filters.push(`scale=${target.width}:${target.height}:flags=${profile.fastAlgo}`);
  if (profile.sharpen.amount > 0) {
    filters.push(
      `unsharp=${profile.sharpen.radius}:${profile.sharpen.radius}:${profile.sharpen.amount}:${profile.sharpen.radius}:${profile.sharpen.radius}:${profile.sharpen.threshold}`,
    );
  }
  args.push('-vf', filters.join(','));
  // An explicit video map is required: any -map option replaces the default
  // stream selection, so without it the video stream is silently dropped.
  args.push('-map', '0:v:0');
  args.push('-c:v', profile.videoCodec);
  args.push('-crf', String(profile.crf));
  args.push('-preset', profile.preset);
  args.push('-pix_fmt', profile.pix_fmt || 'yuv420p');
  if (profile.keep.fps) args.push('-fps_mode', 'passthrough');
  if (profile.keep.audio) {
    args.push('-map', '0:a?', '-c:a', profile.audio.codec, '-b:a', profile.audio.bitrate);
  }
  if (profile.keep.metadata) {
    args.push('-map_metadata', '0');
    if (meta?.rotation) args.push('-metadata:s:v:0', 'rotate=0');
  }
  if (profile.keep.subtitles) {
    args.push('-map', '0:s?');
    args.push('-c:s', profile.container === 'mp4' ? 'mov_text' : 'copy');
  }
  args.push('-y', outPath);
  return args;
}

export async function runFastChannel({ srcPath, outPath, profile, target, meta, tools, signal }) {
  const args = buildVideoArgs({ profile, target, srcPath, outPath, meta });
  if (profile.container !== 'mkv') args.splice(args.length - 1, 0, '-movflags', '+faststart');
  await ffmpeg(args, tools, { signal });
  return { channel: 'fast', output: outPath };
}

export async function runAiChannel({
  srcPath, outPath, profile, target, meta, engine, workDir, tools, signal, onProgress,
}) {
  const fps = meta.fps && meta.fps > 0 ? meta.fps : 25;
  const total = meta.frameCount > 0 ? meta.frameCount : Math.max(1, Math.round(meta.duration * fps));
  const scale = engine.aiScale;
  const model = profile.aiModel;

  const framesDir = join(workDir, 'frames');
  const srDir = join(workDir, 'sr');
  const partsDir = join(workDir, 'parts');
  await mkdir(partsDir, { recursive: true });

  const parts = [];
  let processed = 0;
  let verification = null;
  let framesWritten = 0;

  try {
    const chunkSize = 48;
    for (let start = 0; start < total; start += chunkSize) {
      const count = Math.min(chunkSize, total - start);
      const timestamp = start / fps;

      await rm(framesDir, { recursive: true, force: true });
      await rm(srDir, { recursive: true, force: true });
      await mkdir(framesDir, { recursive: true });
      await mkdir(srDir, { recursive: true });

      await ffmpeg([
        '-y', '-ss', timestamp.toFixed(6), '-i', srcPath,
        '-frames:v', String(count), '-start_number', '0',
        join(framesDir, '%06d.png'),
      ], tools, { signal });

      const frames = (await readdir(framesDir).catch(() => []))
        .filter((name) => name.endsWith('.png'))
        .sort();
      if (!frames.length) break;

      for (const frame of frames) {
        await engine.superResolve(join(framesDir, frame), join(srDir, frame), {
          model, scale, signal,
        });
        processed += 1;
        onProgress?.({ phase: 'super', done: processed, total, model, scale });

        if (!verification) {
          verification = await engine.verifySuperFrame(
            join(framesDir, frame), join(srDir, frame), workDir, tools, signal,
            { minSsim: profile.minSsim, model },
          );
          if (!verification.ok) {
            const error = new Error(
              `AI 超分输出未通过完整性校验（SSIM ${verification.ssim ?? 'n/a'}，块差 ${verification.blockDiff}），已中止该通道`,
            );
            error.code = 'SR_INVALID';
            error.verification = verification;
            throw error;
          }
        }
      }

      const partFile = join(partsDir, `part_${String(parts.length).padStart(4, '0')}.ts`);
      await ffmpeg([
        '-y', '-framerate', String(fps),
        '-i', join(srDir, '%06d.png'),
        '-vf', `scale=${target.width}:${target.height}:flags=lanczos`,
        '-c:v', profile.videoCodec,
        '-crf', String(profile.crf),
        '-preset', profile.preset,
        '-pix_fmt', profile.pix_fmt || 'yuv420p',
        '-f', 'mpegts',
        partFile,
      ], tools, { signal });
      parts.push(partFile);
      framesWritten += frames.length;
      onProgress?.({ phase: 'encode', done: processed, total, model, scale });
    }

    if (!parts.length) throw new Error('未能提取到任何视频帧');

    const listFile = join(workDir, 'parts.txt');
    await writeFile(listFile, parts.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'), 'utf8');
    const videoTs = join(workDir, 'video.ts');
    await ffmpeg([
      '-y', '-f', 'concat', '-safe', '0', '-i', listFile,
      '-c', 'copy', videoTs,
    ], tools, { signal });

    const muxArgs = ['-y', '-i', videoTs, '-i', srcPath, '-map', '0:v:0'];
    if (profile.keep.audio) {
      muxArgs.push('-map', '1:a?', '-c:a', profile.audio.codec, '-b:a', profile.audio.bitrate);
    }
    if (profile.keep.metadata) {
      muxArgs.push('-map_metadata', '1');
      if (meta.rotation) muxArgs.push('-metadata:s:v:0', 'rotate=0');
    }
    if (profile.keep.subtitles) {
      muxArgs.push('-map', '1:s?', '-c:s', profile.container === 'mp4' ? 'mov_text' : 'copy');
    }
    muxArgs.push('-c:v', 'copy');
    if (profile.container !== 'mkv') muxArgs.push('-movflags', '+faststart');
    muxArgs.push(outPath);
    await ffmpeg(muxArgs, tools, { signal });

    return {
      channel: 'ai',
      output: outPath,
      model,
      scale,
      frames: framesWritten,
      verification,
    };
  } finally {
    await rm(framesDir, { recursive: true, force: true });
    await rm(srDir, { recursive: true, force: true });
    await rm(partsDir, { recursive: true, force: true });
    await rm(join(workDir, 'video.ts'), { force: true });
    await rm(join(workDir, 'parts.txt'), { force: true });
  }
}

export async function measureConsistency(referencePng, candidatePng, tools, signal) {
  const summary = await ffmpegSummary([
    '-i', referencePng, '-i', candidatePng,
    '-lavfi', '[0:v][1:v]ssim',
    '-f', 'null', 'NUL',
  ], tools, { signal });
  return parseSsim(summary.stderr);
}
