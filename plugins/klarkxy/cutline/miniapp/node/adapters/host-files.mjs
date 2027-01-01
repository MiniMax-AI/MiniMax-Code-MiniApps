import { open, lstat, realpath, mkdtemp, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import processes from '../vendor/fablecut/processes.js';
import manifest from '../../miniapp.json' with { type: 'json' };

const exec = promisify(processes.execFile);
const extensions = new Set(manifest.fileHandlers.flatMap(h => h.extensions));
const subtitles = new Set(['.srt', '.vtt']);
const fail = message => { throw new Error(message); };

async function regular(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || /[\x00-\x1f]/.test(file) ||
      /^[/\\]{2}/.test(file) || (process.platform === 'win32' && !/^[a-z]:[\\/][^:]*$/i.test(file))) fail('Invalid local path');
  const ext = path.extname(file).toLowerCase();
  if (!extensions.has(ext) || !(await lstat(file)).isFile()) fail('Unsupported file');
  const resolved = await realpath(file);
  if (path.extname(resolved).toLowerCase() !== ext) fail('Unexpected file type');
  return resolved;
}

async function textFile(file, max) {
  const handle = await open(file, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > max) fail('File too large');
    const data = Buffer.alloc(info.size);
    const { bytesRead } = await handle.read(data);
    if (bytesRead !== info.size) fail('File changed');
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } finally { await handle.close(); }
}

export function timedWords(result) {
  if (!Array.isArray(result?.transcription)) fail('Invalid Whisper response');
  return result.transcription.map(({ text, offsets }) => ({
    w: String(text ?? '').trim(), s: offsets?.from / 1000, e: offsets?.to / 1000,
  })).filter(({ w, s, e }) => w && Number.isFinite(s) && Number.isFinite(e) && s >= 0 && e > s);
}

async function transcribe(dataDir, { src, language }, signal) {
  const model = process.env.CUTLINE_WHISPER_MODEL;
  if (!model || !path.isAbsolute(model) || !(await stat(model)).isFile()) fail('Missing model');
  if (typeof src !== 'string' || !/^\/media\/[^/?#]+$/.test(src)) fail('Expected imported media');
  const name = decodeURIComponent(src.slice(7));
  if (!name || /[\\/:]/.test(name) || subtitles.has(path.extname(name).toLowerCase())) fail('Invalid media');
  const root = await realpath(path.join(dataDir, 'media'));
  const file = await regular(path.join(root, name));
  if (path.dirname(file) !== root || !/^(auto|[a-z]{2,3})$/.test(language || 'auto')) fail('Invalid request');
  const st = await stat(file);
  const sourceVersion = `${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  const temporary = await mkdtemp(path.join(dataDir, 'asr-'));
  try {
    const wave = path.join(temporary, 'speech.wav');
    const output = path.join(temporary, 'words');
    const options = { signal, windowsHide: true, timeout: 1800000, maxBuffer: 8388608 };
    await exec('ffmpeg', ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wave], options);
    await exec('whisper-cli', ['-m', model, '-l', language || 'auto', '-ml', '1', '-sow', '-oj', '-of', output, '-np', '-f', wave], options);
    return { words: timedWords(JSON.parse(await textFile(output + '.json', 32 * 1024 * 1024))), sourceVersion };
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

export function hostFiles(context, mcp) {
  let active = false;
  return async (req, res) => {
    const reply = (status, body) => {
      if (res.destroyed) return;
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    const asr = req.url === '/api/cutline/transcribe';
    try {
      const type = String(req.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
      if (req.method !== 'POST' || type !== 'application/json' ||
          (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) return reply(403, {});
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > 65536) return reply(413, {});
        chunks.push(chunk);
      }
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (asr) {
        if (active) return reply(409, { error: 'Transcription already in progress' });
        active = true;
        const controller = new AbortController();
        res.once('close', () => controller.abort());
        try {
          const signal = AbortSignal.any([context.signal, controller.signal]);
          return reply(200, await transcribe(context.dataDir, input, signal));
        } finally { active = false; }
      }
      const file = await regular(input.path);
      if (subtitles.has(path.extname(file).toLowerCase())) return reply(200, { text: await textFile(file, 2097152) });
      const result = await mcp.callTool('fablecut_import_media', { path: file, expectedProject: input.project });
      if (!result || result.isError) fail('Import failed');
      reply(200, { imported: true });
    } catch (error) {
      if (error.code === 'PROJECT_CHANGED') return reply(409, { error: 'Project changed during import' });
      reply(400, { error: asr ? 'Check the imported media, ffmpeg, whisper-cli and CUTLINE_WHISPER_MODEL.' : 'Cannot open this local media or UTF-8 subtitle file.' });
    }
  };
}
