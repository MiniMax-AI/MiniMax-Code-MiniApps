// 引擎按需下载：只在用户明确点击后发起网络请求；落盘到插件数据目录并校验 SHA-256。
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, statSync, statfsSync, unlinkSync } from 'node:fs';
import { once } from 'node:events';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

// 下载源常量：Release engine-v1.1.3 已发布，以下为真值。
export const ENGINE_DOWNLOAD_CONFIGURED = true;
export const DOWNLOAD = Object.freeze({
  url: 'https://github.com/charlesnty612/live-stream-recorder/releases/download/engine-v1.1.3/engine-windows-x64.exe',
  sha256: '1a4f9ee255b396b84991a9ea3088f66909d6199916bcdbee546fbfdfc1945c20',
  sizeBytes: 100927488,
  version: 'engine-v1.1.3',
});

const RESERVE_BYTES = 500 * 1024 * 1024;

function defaultFreeBytes(dir) {
  try { const s = statfsSync(dir); return Number(s.bavail) * Number(s.bsize); }
  catch { return Infinity; }
}

export function createEngineDownloader({
  dataDir,
  fetchImpl = (...a) => fetch(...a),
  platform = process.platform,
  arch = process.arch,
  freeBytes = defaultFreeBytes,
  restartEngine = async () => {},
  log = () => {},
  unlink = unlinkSync,
  rename = renameSync,
  configured = ENGINE_DOWNLOAD_CONFIGURED,
  download = DOWNLOAD,
} = {}) {
  const binDir = join(dataDir, 'bin');
  const finalPath = join(binDir, platform === 'win32' ? 'biliup.exe' : 'biliup');
  const partPath = finalPath + '.part';
  let state = 'missing';
  let error = '';
  let notice = '';
  let progress = { bytesDownloaded: 0, bytesTotal: download.sizeBytes, speedBps: 0 };
  let controller = null;
  let response = null;
  let lastSampleAt = 0;
  let lastSampleBytes = 0;
  let forceMode = false;

  function supported() { return platform === 'win32' && arch === 'x64'; }
  function binaryExists() { return existsSync(finalPath); }

  function getStatus() {
    const plat = platform + '-' + arch;
    if (!supported()) return { state: 'unsupported', platform: plat, error: '当前系统暂无引擎版本' };
    // force 重新下载期间旧引擎仍在盘上：内部下载状态必须先于 binaryExists() 暴露，
    // 否则 UI 一直显示「已就绪」、进度条不出现，且 proxy 会误判为可再次触发。
    if (state === 'downloading' || state === 'verifying') return { state, platform: plat, ...progress, error, ...(notice ? { notice } : {}) };
    // 二进制仍在盘上时对外保持 ready，但把内部错误/提示一并带出，避免界面只显示「已就绪」。
    if (binaryExists()) return {
      state: 'ready', version: download.version, path: finalPath, platform: plat,
      ...(error ? { error } : {}),
      ...(notice ? { notice } : {}),
    };
    if (state === 'failed') return { state, platform: plat, error, ...(notice ? { notice } : {}) };
    if (!configured) return { state: 'missing', platform: plat, error: '引擎下载尚未配置' };
    return { state: 'missing', platform: plat };
  }

  function hashFile(file) {
    return new Promise((resolve, reject) => {
      const h = createHash('sha256');
      const rs = createReadStream(file);
      rs.on('data', (c) => h.update(c));
      rs.on('error', reject);
      rs.on('end', () => resolve(h.digest('hex')));
    });
  }

  function nextBackupPath() {
    const base = finalPath + '.old';
    const stamp = Date.now();
    let candidate = base + '-' + stamp;
    let n = 1;
    while (existsSync(candidate)) {
      candidate = base + '-' + stamp + '-' + n;
      n += 1;
    }
    return candidate;
  }

  async function verify() {
    state = 'verifying';
    const digest = await hashFile(partPath);
    if (digest.toLowerCase() !== download.sha256.toLowerCase()) {
      try { unlink(partPath); } catch { /* ignore */ }
      state = 'failed';
      error = '校验未通过，未安装';
      forceMode = false;
      return;
    }
    if (forceMode && existsSync(finalPath)) {
      // 备份名唯一化：不删除任何既有备份，因此不依赖数据目录的删除权限。
      const backupPath = nextBackupPath();
      // 关键步骤：仅两次 rename 决定替换成败；清理备份是成功之后的最力而为。
      try {
        rename(finalPath, backupPath);
        rename(partPath, finalPath);
      } catch (e) {
        // 回滚只用 rename：即便删除被拒也能把旧引擎放回原位。
        if (existsSync(backupPath) && !existsSync(finalPath)) {
          try { rename(backupPath, finalPath); } catch { /* ignore */ }
        }
        try { unlink(partPath); } catch { /* ignore */ }
        state = 'failed';
        error = '替换失败：' + (e?.message || String(e));
        notice = '';
        forceMode = false;
        log('warn', 'engine replace failed: ' + error);
        return;
      }
      // 尽力清理旧备份：失败只记日志 + 可见提示，不改 state、不跳过重启。
      notice = '';
      try {
        unlink(backupPath);
      } catch (e) {
        notice = '旧引擎备份未能自动清理，请手动删除：' + backupPath;
        log('warn', 'engine backup cleanup failed: ' + (e?.message || e) + '; backup=' + backupPath);
      }
    } else {
      rename(partPath, finalPath);
      notice = '';
    }
    state = 'ready';
    error = '';
    forceMode = false;
    progress = { bytesDownloaded: 0, bytesTotal: download.sizeBytes, speedBps: 0 };
    try { await restartEngine(); } catch (e) { log('warn', 'engine restart after install failed: ' + (e?.message || e)); }
  }

  async function runDownload() {
    try {
      controller = new AbortController();
      mkdirSync(binDir, { recursive: true });
      const head = await fetchImpl(download.url, { method: 'HEAD', signal: controller.signal });
      const total = Number(head.headers?.get?.('content-length')) || download.sizeBytes;
      progress.bytesTotal = total;
      let resumeFrom = 0;
      if (existsSync(partPath)) {
        const sz = statSync(partPath).size;
        if (sz > 0 && sz < total) resumeFrom = sz;
        else if (sz >= total) { await verify(); return; }
      }
      const headers = resumeFrom > 0 ? { Range: 'bytes=' + resumeFrom + '-' } : {};
      response = await fetchImpl(download.url, { headers, signal: controller.signal });
      if (!response.ok && response.status !== 206) throw new Error('HTTP ' + response.status);
      const append = resumeFrom > 0 && response.status === 206;
      if (!append) resumeFrom = 0;
      progress.bytesDownloaded = resumeFrom;
      lastSampleBytes = resumeFrom;
      lastSampleAt = Date.now();
      const out = createWriteStream(partPath, { flags: append ? 'a' : 'w' });
      const counter = new Transform({ transform(chunk, _enc, cb) {
        progress.bytesDownloaded += chunk.length;
        const t = Date.now();
        if (t - lastSampleAt >= 500) {
          const delta = progress.bytesDownloaded - lastSampleBytes;
          progress.speedBps = Math.max(0, Math.round(delta * 1000 / (t - lastSampleAt)));
          lastSampleAt = t;
          lastSampleBytes = progress.bytesDownloaded;
        }
        cb(null, chunk);
      } });
      if (response.body) await pipeline(Readable.fromWeb(response.body), counter, out);
      else { out.end(); await once(out, 'finish'); }
      if (controller?.signal.aborted) return;
      await verify();
    } catch (e) {
      if (controller?.signal.aborted) return;
      state = 'failed';
      error = '下载失败：' + (e?.message || String(e));
      log('warn', 'engine download failed: ' + error);
    } finally { controller = null; response = null; }
  }

  function start(options = {}) {
    const force = options.force === true;
    if (!supported()) { state = 'unsupported'; error = '当前系统暂无引擎版本'; return { ok: false, state }; }
    if (binaryExists() && !force) { state = 'ready'; return { ok: false, state }; }
    if (state === 'downloading' || state === 'verifying') return { ok: false, state };
    if (!configured) { error = '引擎下载尚未配置'; return { ok: false, state, error }; }
    const avail = freeBytes(dataDir);
    if (avail < download.sizeBytes + RESERVE_BYTES) {
      state = 'failed';
      error = '磁盘空间不足，无法下载引擎';
      return { ok: false, state, error };
    }
    state = 'downloading';
    error = '';
    notice = '';
    forceMode = force;
    progress = { bytesDownloaded: 0, bytesTotal: download.sizeBytes, speedBps: 0 };
    lastSampleAt = 0;
    lastSampleBytes = 0;
    void runDownload();
    return { ok: true, state };
  }

  function cancel() {
    if (state === 'downloading' || state === 'verifying') {
      // 只中止 fetch：pipeline 持有 body 锁，再调 body.cancel() 会抛 ERR_INVALID_STATE。
      try { controller?.abort(); } catch { /* ignore */ }
      state = 'missing';
      error = '';
      notice = '';
      forceMode = false;
      progress = { bytesDownloaded: 0, bytesTotal: download.sizeBytes, speedBps: 0 };
    }
    return { ok: true, state };
  }

  return { getStatus, start, cancel, finalPath, partPath, supported };
}
